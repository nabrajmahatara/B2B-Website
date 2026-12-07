// Website customer accounts: sign up, log in, past orders, wishlist, and the birthday offer.
// Separate from staff login: an opaque session cookie scoped to the storefront API, never a staff token.
import { randomBytes } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { hash, verify } from '@node-rs/argon2';
import { z } from 'zod';
import { customerSignupSchema, isBirthday } from '@platform/shared';
import { hashToken, limit, SESSION_TTL_MS } from '../auth.js';
import { isProd } from '../config.js';
import type { Customer, Store } from '../db.js';
import { sendEmail } from '../email.js';
import { AppError, parse } from '../errors.js';

const COOKIE = 'cs';
const COOKIE_PATH = '/api/v1/storefront';
const RESET_TTL_MS = 24 * 3600e3;
/** A new account waits this long for its birthday code, so a made-up birthday on a fresh account gets nothing. */
export const BIRTHDAY_MIN_ACCOUNT_DAYS = 30;
/** One page of the storefront product list, so the whole wishlist loads in one request. */
export const WISHLIST_MAX = 48;
const dummyHash = hash('not-a-real-password-' + Math.random());

async function startSession(req: Request, res: Response, customerId: string) {
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_TTL_MS);
  await req.repos!.sessions.insert({ user_id: customerId, token_hash: hashToken(token), expires_at: expires });
  // Lax, not Strict: coming back from eSewa or an email link keeps the customer logged in. Cross-site writes are
  // already refused by the Origin check in app.ts.
  res.cookie(COOKIE, token, { httpOnly: true, secure: isProd, sameSite: 'lax', path: COOKIE_PATH, expires });
}

/** The logged-in customer of this store, or null. */
export async function currentCustomer(req: Request): Promise<Customer | null> {
  const token = req.cookies?.[COOKIE];
  if (!token) return null;
  const s = await req.repos!.sessions.byHash(hashToken(token));
  if (!s || s.revoked_at || s.expires_at < new Date()) return null;
  return req.repos!.customers.findById(s.user_id);
}

const yearIn = (timeZone: string) => Number(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric' }).format(new Date()));

/** Today's birthday offer for this customer: null when it is not their birthday; offer null when no code applies. */
export function birthdayFor(store: Store, c: Customer) {
  if (!isBirthday(c.date_of_birth, store.timezone)) return null;
  const b = store.birthday;
  const oldEnough = new Date(c.created_at).getTime() <= Date.now() - BIRTHDAY_MIN_ACCOUNT_DAYS * 86400e3;
  const year = yearIn(store.timezone);
  const offer = b?.enabled && oldEnough && c.birthday_used_year !== year ? { code: b.code, percent: b.percent } : null;
  return { offer, year };
}

const publicCustomer = (c: Customer) => ({ name: c.name, email: c.email ?? '', date_of_birth: c.date_of_birth ?? '' });

async function sendSetPasswordLink(req: Request, c: Customer, why: 'reset' | 'claim') {
  const token = randomBytes(32).toString('base64url');
  await req.repos!.customers.update(c.id, { reset_token_hash: hashToken(token), reset_expires_at: new Date(Date.now() + RESET_TTL_MS) });
  const url = `${req.protocol}://${req.get('host')}/account/reset?token=${token}`;
  const store = req.store!.name;
  const text = why === 'claim'
    ? `Someone asked to create an account at ${store} with ${c.email}. You have shopped with ${store} before, so your account is ready: choose a password here (the link works for 24 hours):\n\n${url}\n\nIf it was not you, ignore this email.`
    : `Someone asked to reset the password for ${c.email} at ${store}. If it was you, choose a new password here (the link works for 24 hours):\n\n${url}\n\nIf it was not you, ignore this email: your password stays the same.`;
  // shortcut: sent directly, not queued, so the one-time link is never stored in Redis.
  await sendEmail({ to: c.email!, subject: `Your ${store} account`, text }).catch((err) => req.log.warn({ err }, 'customer email failed'));
}

export const accountRouter = Router();

/**
 * A new account. If this email already belongs to a customer without a password (staff added them, or they checked
 * out before), the account is not handed over here: a set-password link goes to that email, so nobody can claim
 * someone else's order history by typing their address.
 */
accountRouter.post('/signup', async (req, res) => {
  await limit(`csignup:ip:${req.ip}`, 10, 3600);
  const input = parse(customerSignupSchema, req.body);
  const r = req.repos!;
  const existing = await r.customers.withPassword(input.email);
  if (existing?.password_hash) throw new AppError(409, 'ACCOUNT_EXISTS', 'You already have an account with this email. Log in instead.');
  if (existing) {
    await limit(`cforgot:acct:${req.store!.id}:${input.email}`, 3, 3600);
    await sendSetPasswordLink(req, existing, 'claim');
    return void res.status(202).json({ status: 'check_email' });
  }
  let c: Customer;
  try {
    c = await r.customers.insert({ name: input.name, email: input.email, date_of_birth: input.date_of_birth || undefined, password_hash: await hash(input.password) });
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw new AppError(409, 'ACCOUNT_EXISTS', 'You already have an account with this email. Log in instead.');
    throw e;
  }
  await startSession(req, res, c.id);
  res.status(201).json({ customer: publicCustomer(c) });
});

accountRouter.post('/login', async (req, res) => {
  const { email, password } = parse(z.object({ email: z.string().trim().toLowerCase().max(200), password: z.string().max(200) }), req.body);
  await limit(`clogin:ip:${req.ip}`, 30, 900);
  await limit(`clogin:acct:${req.store!.id}:${email}`, 10, 900);
  const c = await req.repos!.customers.withPassword(email);
  const ok = await verify(c?.password_hash ?? (await dummyHash), password);
  if (!c?.password_hash || !ok) throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
  await startSession(req, res, c.id);
  res.json({ customer: publicCustomer(c) });
});

accountRouter.post('/logout', async (req, res) => {
  const token = req.cookies?.[COOKIE];
  if (token) await req.repos!.sessions.consume(hashToken(token));
  res.clearCookie(COOKIE, { path: COOKIE_PATH });
  res.status(204).end();
});

/** The customer's account: who they are, today's birthday greeting (if any) and their recent orders. 204 when logged out. */
accountRouter.get('/', async (req, res) => {
  const c = await currentCustomer(req);
  if (!c) return void res.status(204).end();
  const { items } = await req.repos!.orders.list({ customer_id: c.id }, { page: 1, limit: 20 });
  const birthday = birthdayFor(req.store!, c);
  res.json({
    customer: publicCustomer(c),
    birthday: birthday && { offer: birthday.offer },
    orders: items.map((o) => ({ id: o.id, number: o.number, created_at: o.created_at, status: o.status, total: o.total, channel: o.channel })),
    wishlist: c.wishlist ?? [], // product ids; the products come from GET /storefront/products?ids=
  });
});

async function loggedIn(req: Request) {
  const c = await currentCustomer(req);
  if (!c) throw new AppError(401, 'NOT_LOGGED_IN', 'Log in to use your wishlist');
  return c;
}

accountRouter.put('/wishlist/:productId', async (req, res) => {
  const c = await loggedIn(req);
  const p = await req.repos!.products.findById(String(req.params.productId));
  if (!p || !p.online || p.status !== 'active') throw new AppError(404, 'NOT_FOUND', 'Product not found');
  if (!(await req.repos!.customers.addToWishlist(c.id, p.id, WISHLIST_MAX))) {
    throw new AppError(409, 'WISHLIST_FULL', `Your wishlist holds up to ${WISHLIST_MAX} products. Remove one to save this.`);
  }
  res.status(204).end();
});

accountRouter.delete('/wishlist/:productId', async (req, res) => {
  const c = await loggedIn(req);
  await req.repos!.customers.removeFromWishlist(c.id, String(req.params.productId));
  res.status(204).end();
});

/** Always 204, so the answer never reveals whether an email has an account here. */
accountRouter.post('/forgot-password', async (req, res) => {
  const { email } = parse(z.object({ email: z.string().trim().toLowerCase().email().max(200) }), req.body);
  await limit(`cforgot:ip:${req.ip}`, 10, 900);
  await limit(`cforgot:acct:${req.store!.id}:${email}`, 3, 3600);
  const c = await req.repos!.customers.byEmail(email);
  if (c) await sendSetPasswordLink(req, c, 'reset');
  res.status(204).end();
});

/** Sets the password from an emailed link (once, within 24 hours), ends other sessions and logs this one in. */
accountRouter.post('/reset-password', async (req, res) => {
  const { token, password } = parse(z.object({ token: z.string().min(20).max(200), password: z.string().min(10, 'Use at least 10 characters').max(200) }), req.body);
  await limit(`creset:ip:${req.ip}`, 20, 900);
  const c = await req.repos!.customers.consumeReset(hashToken(token), await hash(password));
  if (!c) throw new AppError(400, 'RESET_INVALID', 'This link is not valid or has expired. Ask for a new one.');
  await req.repos!.sessions.revokeAllForUser(c.id);
  await startSession(req, res, c.id);
  res.json({ customer: publicCustomer(c) });
});
