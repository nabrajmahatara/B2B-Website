import { Router } from 'express';
import { hash, verify } from '@node-rs/argon2';
import { z } from 'zod';
import { REFRESH_COOKIE, clearSessionCookie, hashToken, limit, requireAuth, signAccess, startSession } from '../auth.js';
import type { Store, User } from '../db.js';
import { AppError, parse } from '../errors.js';

export const publicUser = (u: User) => ({ id: u.id, name: u.name, email: u.email, role: u.role });
export const ownStore = (s: Store) => ({
  id: s.id, name: s.name, subdomain: s.subdomain, status: s.status, trial_ends_at: s.trial_ends_at, currency: s.currency,
  timezone: s.timezone, default_locale: s.default_locale, about: s.about, contact: s.contact,
});

// Verified against when the email is unknown, so response time does not reveal which emails exist.
const dummyHash = hash('not-a-real-password-' + Math.random());

export const authRouter = Router();

authRouter.post('/login', async (req, res) => {
  const { email, password } = parse(z.object({ email: z.string().trim().toLowerCase().max(200), password: z.string().max(200) }), req.body);
  const r = req.repos!;
  await limit(`login:ip:${req.ip}`, 30, 900);
  await limit(`login:acct:${req.store!.id}:${email}`, 10, 900); // per account too: credential stuffing rotates IPs
  const user = await r.users.byEmail(email);
  const ok = await verify(user?.password_hash ?? (await dummyHash), password);
  if (!user || !ok || user.status !== 'active') {
    req.log.info({ store_id: req.store!.id, outcome: 'login_failed' }, 'auth');
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
  }
  await startSession(r, res, user.id);
  req.log.info({ store_id: req.store!.id, user_id: user.id, outcome: 'login_ok' }, 'auth');
  res.json({ access_token: signAccess(user), user: publicUser(user), store: ownStore(req.store!) });
});

authRouter.post('/refresh', async (req, res) => {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (!token) throw new AppError(401, 'UNAUTHENTICATED', 'Please log in');
  const r = req.repos!;
  const session = await r.sessions.consume(hashToken(token));
  if (!session) {
    // A known but already-used token means it was copied: end every session of that user.
    const reused = await r.sessions.byHash(hashToken(token));
    if (reused?.revoked_at) {
      await r.sessions.revokeAllForUser(reused.user_id);
      req.log.warn({ store_id: req.store!.id, user_id: reused.user_id, outcome: 'refresh_reuse' }, 'auth');
    }
    clearSessionCookie(res);
    throw new AppError(401, 'UNAUTHENTICATED', 'Please log in');
  }
  const user = await r.users.findById(session.user_id);
  if (!user || user.status !== 'active') {
    clearSessionCookie(res);
    throw new AppError(401, 'UNAUTHENTICATED', 'Please log in');
  }
  await startSession(r, res, user.id, session.expires_at);
  res.json({ access_token: signAccess(user), user: publicUser(user), store: ownStore(req.store!) });
});

authRouter.post('/logout', async (req, res) => {
  const token = req.cookies?.[REFRESH_COOKIE];
  if (token) await req.repos!.sessions.consume(hashToken(token));
  clearSessionCookie(res);
  res.status(204).end();
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user!), store: ownStore(req.store!) });
});
