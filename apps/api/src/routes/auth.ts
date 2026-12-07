import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { hash, verify } from '@node-rs/argon2';
import { z } from 'zod';
import { defaultOrderTypes, layoutFor } from '@platform/shared';
import { audit } from '../audit.js';
import { REFRESH_COOKIE, clearSessionCookie, hashToken, limit, requireAuth, signAccess, startSession } from '../auth.js';
import { config } from '../config.js';
import { stores, type Store, type User } from '../db.js';
import { sendEmail } from '../email.js';
import { AppError, parse } from '../errors.js';
import { checkSecondFactor, encryptSecret, decryptSecret, newSecret, recoveryCodes, verifyTotp } from '../totp.js';

export const publicUser = (u: User) => ({ id: u.id, name: u.name, email: u.email, role: u.role, two_factor: !!u.totp_enabled_at });
export const ownStore = (s: Store) => ({
  id: s.id, name: s.name, subdomain: s.subdomain, status: s.status, trial_ends_at: s.trial_ends_at, currency: s.currency,
  timezone: s.timezone, default_locale: s.default_locale, about: s.about, contact: s.contact,
  business_type: s.business_type, storefront_layout: s.storefront_layout ?? null, layout: layoutFor(s),
  order_types: s.order_types ?? defaultOrderTypes(s.business_type),
});

// Verified against when the email is unknown, so response time does not reveal which emails exist.
const dummyHash = hash('not-a-real-password-' + Math.random());

export const authRouter = Router();

authRouter.post('/login', async (req, res) => {
  const { email, password, code } = parse(z.object({ email: z.string().trim().toLowerCase().max(200), password: z.string().max(200), code: z.string().max(20).optional() }), req.body);
  const r = req.repos!;
  await limit(`login:ip:${req.ip}`, 30, 900);
  await limit(`login:acct:${req.store!.id}:${email}`, 10, 900); // per account too: credential stuffing rotates IPs
  const user = await r.users.byEmail(email);
  const ok = await verify(user?.password_hash ?? (await dummyHash), password);
  if (!user || !ok || user.status !== 'active') {
    req.log.info({ store_id: req.store!.id, outcome: 'login_failed' }, 'auth');
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
  }
  if (user.totp_enabled_at) {
    const second = await checkSecondFactor(user, code, (s) => r.users.claimTotpStep(user.id, s), (h) => r.users.useRecoveryCode(user.id, h));
    if (second === 'required') throw new AppError(401, 'TWO_FACTOR_REQUIRED', 'Enter the 6-digit code from your authenticator app');
    if (second === 'invalid') {
      req.log.info({ store_id: req.store!.id, user_id: user.id, outcome: 'login_2fa_failed' }, 'auth');
      throw new AppError(401, 'TWO_FACTOR_INVALID', 'That code is not right. Check the time on your phone and try a new code.');
    }
    req.user = user;
    if (second === 'recovery') await audit(req, 'security.recovery_code_used', `${user.name} logged in with a recovery code`, { target_type: 'user', target_id: user.id });
  }
  await startSession(r, res, user.id);
  await stores.touch(req.store!.id);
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
  await stores.touch(req.store!.id);
  res.json({ access_token: signAccess(user), user: publicUser(user), store: ownStore(req.store!) });
});

/** An invited person sets their password and is logged in. The token works once and expires after 7 days. */
authRouter.post('/accept-invite', async (req, res) => {
  const { token, password } = parse(z.object({ token: z.string().min(20).max(200), password: z.string().min(10, 'Use at least 10 characters').max(200) }), req.body);
  await limit(`invite:ip:${req.ip}`, 20, 900);
  const user = await req.repos!.users.acceptInvite(hashToken(token), await hash(password));
  if (!user) throw new AppError(400, 'INVITE_INVALID', 'This invite link is not valid or has expired. Ask the store owner for a new one.');
  await startSession(req.repos!, res, user.id);
  req.log.info({ store_id: req.store!.id, user_id: user.id }, 'invite accepted');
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

// ---------- Password reset ----------
const RESET_TTL_MS = 3600e3;

/** Always answers 204, so the response never reveals whether an email has an account here. */
authRouter.post('/forgot-password', async (req, res) => {
  const { email } = parse(z.object({ email: z.string().trim().toLowerCase().email().max(200) }), req.body);
  await limit(`forgot:ip:${req.ip}`, 10, 900);
  await limit(`forgot:acct:${req.store!.id}:${email}`, 3, 3600);
  const user = await req.repos!.users.byEmail(email);
  if (user?.status === 'active') {
    const token = randomBytes(32).toString('base64url');
    await req.repos!.users.update(user.id, { reset_token_hash: hashToken(token), reset_expires_at: new Date(Date.now() + RESET_TTL_MS) });
    const url = `${req.protocol}://${req.get('host')}/admin/reset-password?token=${token}`;
    // shortcut: sent directly, not queued, so the one-time link is never stored in Redis.
    await sendEmail({ to: user.email, subject: `Reset your ${req.store!.name} password`, text: `Someone asked to reset the password for ${user.email} at ${req.store!.name}. If it was you, choose a new password here (the link works for 1 hour):\n\n${url}\n\nIf it was not you, ignore this email: your password stays the same.` })
      .catch((err) => req.log.warn({ err }, 'reset email failed'));
  }
  res.status(204).end();
});

/** Sets a new password from a reset link (once, within the hour) and signs the account out everywhere. */
authRouter.post('/reset-password', async (req, res) => {
  const { token, password } = parse(z.object({ token: z.string().min(20).max(200), password: z.string().min(10, 'Use at least 10 characters').max(200) }), req.body);
  await limit(`reset:ip:${req.ip}`, 20, 900);
  const user = await req.repos!.users.consumeReset(hashToken(token), await hash(password));
  if (!user) throw new AppError(400, 'RESET_INVALID', 'This reset link is not valid or has expired. Ask for a new one.');
  await req.repos!.sessions.revokeAllForUser(user.id);
  req.user = user;
  await audit(req, 'security.password_reset', `${user.name} reset their password`, { target_type: 'user', target_id: user.id });
  res.status(204).end();
});

// ---------- Two-factor login (optional, any role; the dashboard offers it to owners first) ----------
authRouter.post('/2fa/setup', requireAuth, async (req, res) => {
  const u = req.user!;
  if (u.totp_enabled_at) throw new AppError(409, 'TWO_FACTOR_ON', 'Two-factor login is already on');
  const s = await newSecret(u.email, `${config.PLATFORM_NAME} (${req.store!.name})`);
  await req.repos!.users.update(u.id, { totp_secret_enc: encryptSecret(s.secret) }); // pending until a code confirms it
  res.json(s);
});

authRouter.post('/2fa/enable', requireAuth, async (req, res) => {
  const { code } = parse(z.object({ code: z.string().trim().max(10) }), req.body);
  const u = req.user!;
  if (u.totp_enabled_at) throw new AppError(409, 'TWO_FACTOR_ON', 'Two-factor login is already on');
  if (!u.totp_secret_enc) throw new AppError(400, 'TWO_FACTOR_NOT_SET_UP', 'Start the setup first');
  await limit(`2fa:${u.id}`, 10, 900);
  const s = verifyTotp(decryptSecret(u.totp_secret_enc), code);
  if (s === null) throw new AppError(400, 'TWO_FACTOR_INVALID', 'That code is not right. Check the time on your phone and try a new code.');
  const rc = recoveryCodes();
  await req.repos!.users.update(u.id, { totp_enabled_at: new Date(), totp_last_step: s, recovery_code_hashes: rc.hashes });
  await audit(req, 'security.two_factor_enabled', `${u.name} turned on two-factor login`, { target_type: 'user', target_id: u.id });
  res.json({ recovery_codes: rc.codes });
});

/** Needs the password and a current code (or a recovery code), so a stolen session alone cannot turn it off. */
authRouter.post('/2fa/disable', requireAuth, async (req, res) => {
  const { password, code } = parse(z.object({ password: z.string().max(200), code: z.string().trim().max(20) }), req.body);
  const u = req.user!;
  if (!u.totp_enabled_at) throw new AppError(409, 'TWO_FACTOR_OFF', 'Two-factor login is already off');
  await limit(`2fa:${u.id}`, 10, 900);
  if (!(await verify(u.password_hash!, password))) throw new AppError(400, 'INVALID_CREDENTIALS', 'Password is incorrect');
  const r = req.repos!;
  const second = await checkSecondFactor(u, code, (s) => r.users.claimTotpStep(u.id, s), (h) => r.users.useRecoveryCode(u.id, h));
  if (second === 'invalid' || second === 'required') throw new AppError(400, 'TWO_FACTOR_INVALID', 'That code is not right');
  await r.users.update(u.id, { totp_secret_enc: undefined, totp_enabled_at: undefined, recovery_code_hashes: undefined, totp_last_step: undefined });
  await audit(req, 'security.two_factor_disabled', `${u.name} turned off two-factor login`, { target_type: 'user', target_id: u.id });
  res.status(204).end();
});
