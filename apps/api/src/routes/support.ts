import { Router } from 'express';
import { supportRequestSchema } from '@platform/shared';
import { requireRole } from '../auth.js';
import { supportRequests } from '../db.js';
import { parse } from '../errors.js';

export const supportRouter = Router();
supportRouter.use(requireRole('owner', 'manager'));

supportRouter.get('/', async (req, res) => {
  res.json({ items: await supportRequests.forStore(req.store!.id) });
});
supportRouter.post('/', async (req, res) => {
  const input = parse(supportRequestSchema, req.body);
  res.status(201).json(await supportRequests.insert({ ...input, store_id: req.store!.id, user_id: req.user!.id }));
});
