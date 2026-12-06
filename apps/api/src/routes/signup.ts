import { Router } from 'express';
import { hash } from '@node-rs/argon2';
import { v7 as uuidv7 } from 'uuid';
import { signupSchema, starterThemes, subdomainSchema, type ThemeInput } from '@platform/shared';
import type { z } from 'zod';
import { limit } from '../auth.js';
import { ensurePlans } from '../billing.js';
import { plans, repos, stores, subscriptions, themeTemplates, transaction } from '../db.js';
import { AppError, parse } from '../errors.js';
import { publicPlan } from './billing.js';

const TRIAL_DAYS = 14;

/** The platform admin's starter templates ("{store}" becomes the store name), or the built-in set if there are none. */
async function starterThemesFor(storeName: string): Promise<ThemeInput[]> {
  const templates = await themeTemplates.all();
  if (!templates.length) return starterThemes(storeName);
  const fill = (t: string) => t.replaceAll('{store}', storeName).slice(0, 120);
  return templates.map(({ name, text, colors, fonts, radius, effect, schedule }) => ({
    name, colors, fonts, radius, effect, schedule: schedule ?? null,
    text: { banner: fill(text.banner), headline: fill(text.headline), subtext: fill(text.subtext), button: fill(text.button) },
  }));
}

/** Store + owner + subscription (trial) + starter themes, all or nothing. A replay fails on the unique subdomain (409). */
export async function createStore(input: z.input<typeof signupSchema>) {
  const passwordHash = await hash(input.password); // outside the transaction: CPU-heavy, and it must not run twice on retry
  await ensurePlans();
  const active = await plans.all(true);
  const plan = input.plan_id ? active.find((p) => p.id === input.plan_id) : active[0];
  if (!plan) throw new AppError(400, 'VALIDATION_ERROR', 'Choose a plan', { fields: { plan_id: 'Choose one of the listed plans' } });
  const storeId = uuidv7();
  const themes = (await starterThemesFor(input.store_name)).map((t) => ({ ...t, id: uuidv7() }));
  const trialEnds = new Date(Date.now() + TRIAL_DAYS * 864e5);
  return transaction(async (tx) => {
    const store = await stores.insert({
      id: storeId, name: input.store_name, subdomain: input.subdomain, business_type: input.business_type,
      trial_ends_at: trialEnds, active_theme_id: themes[0].id, contact: { email: input.email, phone: '', address: '' },
    }, tx);
    const r = repos(storeId);
    const owner = await r.users.insert({ email: input.email, name: input.owner_name, password_hash: passwordHash, role: 'owner' }, tx);
    await r.themes.insertMany(themes, tx);
    await subscriptions.insert({ store_id: storeId, plan_id: plan.id, interval: input.interval ?? 'monthly', current_period_end: trialEnds }, tx);
    return { store, owner };
  });
}

export const signupRouter = Router();

signupRouter.get('/plans', async (_req, res) => {
  await ensurePlans();
  res.json({ items: (await plans.all(true)).map(publicPlan), trial_days: TRIAL_DAYS });
});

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
