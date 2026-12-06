import { audit } from '../audit.js';
import { Router } from 'express';
import { z } from 'zod';
import { monthDayIn, resolveLiveTheme, themeInputSchema } from '@platform/shared';
import { invalidateStore, requireRole } from '../auth.js';
import { assertWithinLimit } from '../billing.js';
import { stores, transaction } from '../db.js';
import { AppError, notFound, parse } from '../errors.js';

export const themesRouter = Router();
themesRouter.use(requireRole('owner'));

const withoutMeta = <T extends { id: string; store_id: string; created_at: unknown; updated_at: unknown }>({ id: _i, store_id: _s, created_at: _c, updated_at: _u, ...rest }: T) => rest;

themesRouter.get('/', async (req, res) => {
  const store = (await stores.byId(req.store!.id))!; // fresh, not the 60s tenant cache: the editor must show the truth
  const themes = await req.repos!.themes.all();
  res.json({
    themes, mode: store.theme_mode, selected_theme_id: store.active_theme_id,
    live_theme_id: resolveLiveTheme(themes, store, monthDayIn(store.timezone))?.id,
  });
});

themesRouter.post('/', async (req, res) => {
  const input = parse(themeInputSchema, req.body);
  const theme = await transaction(async (tx) => {
    await assertWithinLimit(req.store!.id, 'themes', tx);
    const t = await req.repos!.themes.insert(input, tx);
    await audit(req, 'theme.created', `Created theme ${t.name}`, { target_type: 'theme', target_id: t.id }, tx);
    return t;
  });
  await invalidateStore(req.store!);
  res.status(201).json(theme);
});

themesRouter.patch('/:id', async (req, res) => {
  const input = parse(themeInputSchema.partial(), req.body);
  const theme = await req.repos!.themes.update(req.params.id, input);
  if (!theme) throw notFound('Theme');
  await audit(req, 'theme.updated', `Edited theme ${theme.name} (${Object.keys(input).join(', ')})`, { target_type: 'theme', target_id: theme.id });
  await invalidateStore(req.store!);
  res.json(theme);
});

themesRouter.post('/:id/duplicate', async (req, res) => {
  const r = req.repos!;
  const src = await r.themes.findById(req.params.id);
  if (!src) throw notFound('Theme');
  const names = new Set(await r.themes.names());
  let name = `${src.name} copy`.slice(0, 55);
  for (let n = 2; names.has(name); n++) name = `${src.name.slice(0, 50)} copy ${n}`;
  res.status(201).json(await transaction(async (tx) => {
    await assertWithinLimit(req.store!.id, 'themes', tx);
    const t = await r.themes.insert({ ...withoutMeta(src), name }, tx);
    await audit(req, 'theme.created', `Duplicated theme ${src.name} as ${t.name}`, { target_type: 'theme', target_id: t.id }, tx);
    return t;
  }));
});

themesRouter.post('/:id/activate', async (req, res) => {
  const r = req.repos!;
  await transaction(async (tx) => {
    const t = await r.themes.findById(req.params.id, tx);
    if (!t) throw notFound('Theme');
    await stores.update(req.store!.id, { active_theme_id: req.params.id }, tx);
    await audit(req, 'theme.activated', `Made theme ${t.name} live`, { target_type: 'theme', target_id: t.id }, tx);
  });
  await invalidateStore(req.store!);
  req.log.info({ store_id: req.store!.id, theme_id: req.params.id }, 'theme selected');
  res.status(204).end();
});

themesRouter.put('/mode', async (req, res) => {
  const { mode } = parse(z.object({ mode: z.enum(['manual', 'automatic']) }), req.body);
  await stores.update(req.store!.id, { theme_mode: mode });
  await audit(req, 'theme.mode_changed', mode === 'automatic' ? 'Themes now change automatically by date' : 'Themes now change only by hand');
  await invalidateStore(req.store!);
  res.status(204).end();
});

themesRouter.delete('/:id', async (req, res) => {
  const r = req.repos!;
  // The selected theme always exists, which also guarantees the store keeps at least one theme.
  await transaction(async (tx) => {
    if (!(await stores.lockForThemeDelete(req.store!.id, req.params.id, tx))) {
      throw new AppError(409, 'THEME_IS_SELECTED', 'Make another theme live before deleting this one');
    }
    const t = await r.themes.findById(req.params.id, tx);
    if (!t || !(await r.themes.delete(req.params.id, tx))) throw notFound('Theme');
    await audit(req, 'theme.deleted', `Deleted theme ${t.name}`, { target_type: 'theme', target_id: t.id }, tx);
  });
  await invalidateStore(req.store!);
  res.status(204).end();
});
