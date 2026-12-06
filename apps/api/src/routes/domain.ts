// A store's own domain (plan feature). The owner adds it, creates a DNS TXT record to prove control, and points the
// domain at the platform with a CNAME. Only verified domains route to the store or get a TLS certificate.
import { randomBytes } from 'node:crypto';
import { resolveTxt } from 'node:dns/promises';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { audit } from '../audit.js';
import { invalidateStore, limit, requireRole } from '../auth.js';
import { requireFeature } from '../billing.js';
import { config } from '../config.js';
import { stores, type Store } from '../db.js';
import { AppError, parse } from '../errors.js';

export const domainRouter = Router();
domainRouter.use(requireRole('owner'));

/** Replaceable in tests. */
export const dns = { txt: (name: string) => resolveTxt(name) };
const target = () => config.CUSTOM_DOMAIN_TARGET ?? `stores.${config.ROOT_DOMAIN}`;
const txtName = (domain: string) => `_platform-verify.${domain}`;

const view = (s: Store) => s.custom_domain
  ? { domain: s.custom_domain, verified: !!s.custom_domain_verified_at, verified_at: s.custom_domain_verified_at ?? null,
    dns: [{ type: 'TXT', name: txtName(s.custom_domain), value: s.custom_domain_token }, { type: 'CNAME', name: s.custom_domain, value: target() }] }
  : { domain: null, verified: false, verified_at: null, dns: [] };

domainRouter.get('/', async (req, res) => { res.json(view((await stores.byId(req.store!.id))!)); });

// A hostname with at least two labels, not the platform's own domain, not an IP address.
const hostname = z.string().trim().toLowerCase().max(253)
  .transform((s) => s.replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, ''))
  .refine((s) => /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(s), 'Enter a domain like shop.example.com')
  .refine((s) => s !== config.ROOT_DOMAIN && !s.endsWith(`.${config.ROOT_DOMAIN}`), 'That is a platform address, not your own domain');

domainRouter.put('/', requireFeature('custom_domain'), async (req, res) => {
  const { domain } = parse(z.object({ domain: hostname }), req.body);
  const before = req.store!;
  if (before.custom_domain === domain) return void res.json(view((await stores.byId(before.id))!));
  if (await stores.byVerifiedDomain(domain)) throw new AppError(409, 'DOMAIN_TAKEN', 'That domain is already connected to another store');
  const s = await stores.setDomain(before.id, { custom_domain: domain, custom_domain_token: randomBytes(16).toString('hex'), custom_domain_verified_at: undefined });
  await invalidateStore(before);
  await audit(req, 'store.domain_set', `Set the store's own domain to ${domain}`, { target_type: 'store', target_id: before.id });
  res.json(view(s));
});

domainRouter.post('/verify', requireFeature('custom_domain'), async (req, res) => {
  const s = (await stores.byId(req.store!.id))!;
  if (!s.custom_domain) throw new AppError(400, 'NO_DOMAIN', 'Add a domain first');
  if (s.custom_domain_verified_at) return void res.json(view(s));
  await limit(`domain-verify:${s.id}`, 20, 3600);
  const records = await dns.txt(txtName(s.custom_domain)).catch(() => [] as string[][]);
  if (!records.some((chunks) => chunks.join('') === s.custom_domain_token)) {
    throw new AppError(400, 'DOMAIN_NOT_VERIFIED', `We could not find the TXT record at ${txtName(s.custom_domain)} yet. DNS changes can take up to an hour; try again later.`);
  }
  const verified = await stores.setDomain(s.id, { custom_domain_verified_at: new Date() }); // unique index: a second store cannot verify the same domain
  await invalidateStore(verified);
  await audit(req, 'store.domain_verified', `Connected the domain ${s.custom_domain}`, { target_type: 'store', target_id: s.id });
  res.json(view(verified));
});

domainRouter.delete('/', async (req: Request, res) => {
  const s = (await stores.byId(req.store!.id))!;
  if (!s.custom_domain) return void res.status(204).end();
  await stores.setDomain(s.id, { custom_domain: undefined, custom_domain_token: undefined, custom_domain_verified_at: undefined });
  await invalidateStore(s);
  await audit(req, 'store.domain_removed', `Removed the domain ${s.custom_domain}`, { target_type: 'store', target_id: s.id });
  res.status(204).end();
});

/**
 * Caddy's on-demand TLS "ask" check: answers 200 only for hosts we serve, so nobody can make the server request
 * certificates for arbitrary domains pointed at it.
 */
export const tlsAsk = Router().get('/', async (req, res) => {
  const domain = String(req.query.domain ?? '').toLowerCase();
  const root = config.ROOT_DOMAIN;
  const sub = domain.endsWith(`.${root}`) ? domain.slice(0, -root.length - 1) : null;
  const ok = domain === root || domain === `admin.${root}` || domain === `www.${root}`
    || (sub && !sub.includes('.') ? !!(await stores.bySubdomain(sub)) : !!(await stores.byVerifiedDomain(domain)));
  res.status(ok ? 200 : 404).end();
});
