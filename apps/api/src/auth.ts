import { createHash, randomBytes } from 'node:crypto';
import type { RequestHandler, Response } from 'express';
import jwt from 'jsonwebtoken';
import { subdomainFromHost } from '@platform/shared';
import { cache } from './cache.js';
import { config, isProd } from './config.js';
import { repos, stores, type Repos, type Role, type Store, type User } from './db.js';
import { AppError } from './errors.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { store?: Store; repos?: Repos; user?: User } }
}

// ---------- Tenant resolution ----------
const STORE_TTL = 60;
export const storeCacheKey = (subdomain: string) => `store:${subdomain}`;
const domainCacheKey = (domain: string) => `store-domain:${domain}`;
export const themeCacheKey = (storeId: string) => `theme:${storeId}`;
export const invalidateStore = (s: Pick<Store, 'id' | 'subdomain' | 'custom_domain'>) =>
  cache.del(storeCacheKey(s.subdomain), themeCacheKey(s.id), ...(s.custom_domain ? [domainCacheKey(s.custom_domain)] : []));

/** The tenant always comes from the Host header, never from the request body or a client-chosen parameter. */
export const resolveTenant: RequestHandler = async (req, _res, next) => {
  const sub = subdomainFromHost(req.hostname, config.ROOT_DOMAIN);
  // Not <store>.<root domain>: it may be a store's own verified domain (shop.example.com).
  const host = req.hostname.toLowerCase();
  const custom = !sub && host !== config.ROOT_DOMAIN && !host.endsWith(`.${config.ROOT_DOMAIN}`) ? host : null;
  if (!sub && !custom) throw new AppError(404, 'STORE_NOT_FOUND', 'No store at this address');
  const key = sub ? storeCacheKey(sub) : domainCacheKey(custom!);
  const hit = await cache.get(key);
  let store: Store | null = hit ? JSON.parse(hit) : null;
  if (!store) {
    store = sub ? await stores.bySubdomain(sub) : await stores.byVerifiedDomain(custom!);
    if (!store) throw new AppError(404, 'STORE_NOT_FOUND', 'No store at this address');
    await cache.set(key, JSON.stringify(store), STORE_TTL);
  }
  req.store = store;
  req.repos = repos(store.id);
  next();
};

// ---------- Access tokens (store realm) ----------
// The platform admin (Phase 3) gets its own secret and issuer, so these tokens can never authorize there.
const ISSUER = 'store-api';
const ACCESS_TTL = '15m';
export const signAccess = (u: Pick<User, 'id' | 'store_id'>) =>
  jwt.sign({}, config.STORE_JWT_SECRET, { subject: u.id, audience: `store:${u.store_id}`, issuer: ISSUER, expiresIn: ACCESS_TTL, algorithm: 'HS256' });

/** Verifies the bearer token for *this* store (audience), then reloads the user so disabled users and role changes apply at once. */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  const token = /^Bearer (.+)$/.exec(req.get('authorization') ?? '')?.[1];
  if (!token) throw new AppError(401, 'UNAUTHENTICATED', 'Please log in');
  let sub: string;
  try {
    sub = (jwt.verify(token, config.STORE_JWT_SECRET, { algorithms: ['HS256'], issuer: ISSUER, audience: `store:${req.store!.id}` }) as jwt.JwtPayload).sub!;
  } catch {
    throw new AppError(401, 'UNAUTHENTICATED', 'Your session has expired. Please log in again.');
  }
  const user = await req.repos!.users.findById(sub);
  if (!user || user.status !== 'active') throw new AppError(401, 'UNAUTHENTICATED', 'Please log in');
  req.user = user;
  next();
};

// Staff sell and view stock: cost and margin figures are for owners and managers only. Stripped from every JSON
// response in one place, so a new endpoint cannot leak them by forgetting.
const COST_KEYS = new Set(['cost_price', 'unit_cost', 'stock_value']);
export const stripCost = (v: unknown): unknown => (Array.isArray(v) ? v.map(stripCost)
  : v && typeof v === 'object' && !(v instanceof Date)
    ? Object.fromEntries(Object.entries(v).filter(([k]) => !COST_KEYS.has(k)).map(([k, x]) => [k, stripCost(x)]))
    : v);
export const hideCostFromStaff: RequestHandler = (req, res, next) => {
  if (req.user?.role === 'staff') {
    const json = res.json.bind(res);
    res.json = (body) => json(stripCost(body));
  }
  next();
};

export const requireRole = (...roles: Role[]): RequestHandler => (req, _res, next) => {
  if (!roles.includes(req.user!.role)) throw new AppError(403, 'FORBIDDEN', 'Your role does not allow this action');
  next();
};

// ---------- Refresh tokens (rotating, httpOnly cookie) ----------
export const REFRESH_COOKIE = 'rt';
export const SESSION_TTL_MS = 30 * 24 * 3600 * 1000; // absolute lifetime; rotation does not extend it
export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

export async function startSession(r: Repos, res: Response, userId: string, expiresAt = new Date(Date.now() + SESSION_TTL_MS)) {
  const token = randomBytes(32).toString('base64url');
  await r.sessions.insert({ user_id: userId, token_hash: hashToken(token), expires_at: expiresAt });
  // Host-only cookie: one store's session never travels to another subdomain.
  res.cookie(REFRESH_COOKIE, token, { httpOnly: true, secure: isProd, sameSite: 'strict', path: '/api/v1/auth', expires: expiresAt });
}
export const clearSessionCookie = (res: Response) => res.clearCookie(REFRESH_COOKIE, { path: '/api/v1/auth' });

// ---------- Rate limiting ----------
/** Fixed-window counter in Redis. Throws 429 once `max` hits land within `windowSec`. */
export async function limit(key: string, max: number, windowSec: number) {
  if ((await cache.incr(`rl:${key}`, windowSec)) > max) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many attempts. Please wait a few minutes and try again.');
  }
}
