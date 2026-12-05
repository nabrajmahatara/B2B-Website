import { Router } from 'express';
import { hash } from '@node-rs/argon2';
import { v7 as uuidv7 } from 'uuid';
import { signupSchema, starterThemes, subdomainSchema } from '@platform/shared';
import type { z } from 'zod';
import { limit } from '../auth.js';
import { repos, stores, transaction } from '../db.js';
import { parse } from '../errors.js';

const TRIAL_DAYS = 14;

/** Store + owner + starter themes, all or nothing. A replay fails on the unique subdomain (409), never duplicates. */
export async function createStore(input: z.infer<typeof signupSchema>) {
  const passwordHash = await hash(input.password); // outside the transaction: CPU-heavy, and it must not run twice on retry
  const storeId = uuidv7();
  const themes = starterThemes(input.store_name).map((t) => ({ ...t, id: uuidv7() }));
  return transaction(async (tx) => {
    const store = await stores.insert({
      id: storeId, name: input.store_name, subdomain: input.subdomain, business_type: input.business_type,
      trial_ends_at: new Date(Date.now() + TRIAL_DAYS * 864e5), active_theme_id: themes[0].id,
      contact: { email: input.email, phone: '', address: '' },
    }, tx);
    const r = repos(storeId);
    const owner = await r.users.insert({ email: input.email, name: input.owner_name, password_hash: passwordHash, role: 'owner' }, tx);
    await r.themes.insertMany(themes, tx);
    return { store, owner };
  });
}

export const signupRouter = Router();

signupRouter.get('/subdomains/:name/availability', async (req, res) => {
  const p = subdomainSchema.safeParse(req.params.name);
  if (!p.success) return void res.json({ available: false, reason: p.error.issues[0].message });
  res.json({ available: !(await stores.bySubdomain(p.data)), subdomain: p.data });
});

signupRouter.post('/signup', async (req, res) => {
  await limit(`signup:${req.ip}`, 5, 3600);
  const { store } = await createStore(parse(signupSchema, req.body));
  req.log.info({ store_id: store.id, subdomain: store.subdomain }, 'store created');
  res.status(201).json({ store: { id: store.id, name: store.name, subdomain: store.subdomain } });
});
