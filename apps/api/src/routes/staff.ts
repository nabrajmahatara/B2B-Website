import { audit, diff } from '../audit.js';
import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { staffInviteSchema } from '@platform/shared';
import { hashToken, requireRole } from '../auth.js';
import { assertWithinLimit } from '../billing.js';
import { transaction, type User } from '../db.js';
import { sendEmail } from '../email.js';
import { AppError, notFound, parse } from '../errors.js';

const INVITE_TTL_MS = 7 * 864e5;
const staffView = (u: User) => ({ id: u.id, name: u.name, email: u.email, role: u.role, status: u.status, invite_expires_at: u.invite_expires_at ?? null, created_at: u.created_at });

/** The owner manages staff. Every non-owner account that is not disabled counts against the plan. */
export const staffRouter = Router();
staffRouter.use(requireRole('owner'));

staffRouter.get('/', async (req, res) => {
  res.json({ items: (await req.repos!.users.all()).map(staffView) });
});

/** Invites by email. The link is also returned so the owner can send it another way (WhatsApp, SMS). */
staffRouter.post('/', async (req, res) => {
  const input = parse(staffInviteSchema, req.body);
  const r = req.repos!;
  const token = randomBytes(32).toString('base64url');
  const user = await transaction(async (tx) => {
    await assertWithinLimit(req.store!.id, 'staff', tx);
    const u = await r.users.insert({ ...input, status: 'invited', invite_token_hash: hashToken(token), invite_expires_at: new Date(Date.now() + INVITE_TTL_MS) }, tx);
    await audit(req, 'staff.invited', `Invited ${u.name} (${u.email}) as ${u.role}`, { target_type: 'user', target_id: u.id }, tx);
    return u;
  });
  const url = `${req.protocol}://${req.get('host')}/admin/accept-invite?token=${token}`;
  // shortcut: sent directly, not through the queue, so the one-time link is never stored in Redis; a failure is logged and the owner still has the link.
  sendEmail({ to: input.email, subject: `You're invited to ${req.store!.name}`, text: `${req.user!.name} invited you to help run ${req.store!.name}. Set your password here (the link works for 7 days):\n\n${url}` })
    .catch((err) => req.log.warn({ err }, 'invite email failed'));
  req.log.info({ store_id: req.store!.id, user_id: user.id, role: input.role }, 'staff invited');
  res.status(201).json({ ...staffView(user), invite_url: url });
});

staffRouter.patch('/:id', async (req, res) => {
  const input = parse(z.object({ role: z.enum(['manager', 'staff']).optional(), status: z.enum(['active', 'disabled']).optional() }), req.body);
  const r = req.repos!;
  const id = String(req.params.id);
  const user = await transaction(async (tx) => {
    const current = await r.users.findById(id, tx);
    if (!current) throw notFound('User');
    if (current.role === 'owner') throw new AppError(400, 'OWNER_LOCKED', "The owner's account cannot be changed here");
    if (input.status === 'active' && current.status === 'disabled') {
      if (!current.password_hash) throw new AppError(400, 'INVITE_PENDING', 'This person has not accepted their invite yet');
      await assertWithinLimit(req.store!.id, 'staff', tx);
    }
    const after = (await r.users.update(id, input, tx))!;
    const changes = diff(current, input, ['role', 'status']);
    if (changes) {
      const what = input.status === 'disabled' ? `Removed access for ${current.name}` : input.status === 'active' && current.status === 'disabled' ? `Gave ${current.name} access again` : `Changed ${current.name}'s role to ${input.role}`;
      await audit(req, input.status ? (input.status === 'disabled' ? 'staff.removed' : 'staff.restored') : 'staff.role_changed', what, { target_type: 'user', target_id: id, changes }, tx);
    }
    return after;
  });
  if (input.status === 'disabled') await r.sessions.revokeAllForUser(id); // signed out at once
  req.log.info({ store_id: req.store!.id, user_id: id, ...input }, 'staff changed');
  res.json(staffView(user));
});
