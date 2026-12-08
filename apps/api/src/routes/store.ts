import { audit, diff } from '../audit.js';
import { Router } from 'express';
import { z } from 'zod';
import { birthdayOfferSchema, BUSINESS_TYPES, checkoutSettingsSchema, ORDER_TYPES, STOREFRONT_LAYOUTS } from '@platform/shared';
import { invalidateStore, requireRole } from '../auth.js';
import { planFor, usage } from '../billing.js';
import { auditLogs, stores, type Store } from '../db.js';
import { checkoutOptions } from '../checkout.js';
import { encryptSecret } from '../totp.js';
import { AppError, parse } from '../errors.js';
import { ownStore } from './auth.js';
import { assertOwnImages } from './uploads.js';

export const storeRouter = Router();

storeRouter.get('/', async (req, res) => {
  res.json(ownStore((await stores.byId(req.store!.id))!));
});

/** Plan name, features and limits with current usage: every role sees this, so the dashboard can show upgrade prompts. */
storeRouter.get('/plan', async (req, res) => {
  const [{ plan, sub }, used] = await Promise.all([planFor(req.store!.id), usage(req.store!.id)]);
  res.json({ plan: { code: plan.code, name: plan.name, features: plan.features, limits: plan.limits }, usage: used, current_period_end: sub.current_period_end });
});

storeRouter.get('/overview', async (req, res) => {
  const r = req.repos!;
  const [stock, products] = await Promise.all([r.variants.summary(), r.products.list({ status: 'active' }, { page: 1, limit: 1 })]);
  res.json({ products: products.total, ...stock });
});

const str = (max: number) => z.string().trim().max(max);
const settingsSchema = z.object({
  name: str(80).min(2),
  about: str(3000),
  default_locale: z.enum(['en', 'ne']),
  contact: z.object({ email: z.union([z.literal(''), z.string().trim().email()]), phone: str(40), address: str(300) }),
  business_type: z.enum(BUSINESS_TYPES),
  storefront_layout: z.enum(STOREFRONT_LAYOUTS).nullable(), // null: follow the business type
  order_types: z.array(z.enum(ORDER_TYPES)).min(1, 'Offer at least one way to get orders').transform((a) => [...new Set(a)]),
}).partial();

storeRouter.patch('/', requireRole('owner'), async (req, res) => {
  const input = parse(settingsSchema, req.body);
  const { storefront_layout, ...rest } = input;
  const store = storefront_layout === null
    ? await stores.update(req.store!.id, rest, undefined, ['storefront_layout'])
    : await stores.update(req.store!.id, input as Partial<Store>);
  const changes = diff(req.store! as Record<string, unknown>, input, Object.keys(input) as (keyof typeof input)[]);
  if (changes) await audit(req, 'store.settings_changed', `Changed store settings (${Object.keys(changes).join(', ')})`, { target_type: 'store', target_id: store.id, changes });
  await invalidateStore(req.store!);
  res.json(ownStore(store));
});

/** The store's activity: price and stock changes, staff, themes, settings, security, and anything the platform did. */
storeRouter.get('/audit', requireRole('owner'), async (req, res) => {
  const q = parse(z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(50) }), req.query);
  const { items, total } = await auditLogs.forStore(req.store!.id, q);
  res.json({ items: items.map(({ ip: _ip, ...e }) => e), total, page: q.page, limit: q.limit });
});

// ---------- Website payment options ----------
// Secrets are write-only: the response says whether one is saved, never what it is.
function checkoutView(s: Store) {
  const c = s.checkout;
  return {
    cod: c?.cod ?? true,
    esewa: { enabled: !!c?.esewa.enabled, product_code: c?.esewa.product_code ?? '', has_secret: !!c?.esewa.secret_enc, qr: c?.esewa.qr ?? '' },
    khalti: { enabled: !!c?.khalti.enabled, has_secret: !!c?.khalti.secret_enc, qr: c?.khalti.qr ?? '' },
    bank: { enabled: !!c?.bank.enabled, bank_name: c?.bank.bank_name ?? '', account_name: c?.bank.account_name ?? '', account_number: c?.bank.account_number ?? '', note: c?.bank.note ?? '', qr: c?.bank.qr ?? '' },
    offered: checkoutOptions(s).methods, // what customers actually see, e.g. eSewa switched on but not set up is not offered
  };
}

storeRouter.get('/checkout', requireRole('owner'), async (req, res) => {
  res.json(checkoutView((await stores.byId(req.store!.id))!));
});

storeRouter.put('/checkout', requireRole('owner'), async (req, res) => {
  const input = parse(checkoutSettingsSchema, req.body);
  assertOwnImages(req, [input.esewa.qr, input.khalti.qr, input.bank.qr]);
  const before = (await stores.byId(req.store!.id))!;
  const old = before.checkout;
  const checkout: NonNullable<Store['checkout']> = {
    cod: input.cod,
    // shortcut: a replaced QR image stays in storage (it is small); release it like product photos if that ever matters.
    esewa: { enabled: input.esewa.enabled, product_code: input.esewa.product_code, secret_enc: input.esewa.secret_key ? encryptSecret(input.esewa.secret_key) : old?.esewa.secret_enc, qr: input.esewa.qr },
    khalti: { enabled: input.khalti.enabled, secret_enc: input.khalti.secret_key ? encryptSecret(input.khalti.secret_key) : old?.khalti.secret_enc, qr: input.khalti.qr },
    bank: input.bank,
  };
  if (input.khalti.enabled && !checkout.khalti.secret_enc) throw new AppError(400, 'VALIDATION_ERROR', 'Enter your Khalti live secret key', { fields: { 'khalti.secret_key': 'Required to turn on Khalti' } });
  if (checkoutOptions({ ...before, checkout }).methods.length === 0) throw new AppError(400, 'VALIDATION_ERROR', 'Keep at least one way for customers to pay');
  const store = await stores.update(req.store!.id, { checkout });
  const on = (c?: Store['checkout']) => c ? [c.cod && 'cod', c.esewa.enabled && 'esewa', c.khalti.enabled && 'khalti', c.bank.enabled && 'bank transfer'].filter(Boolean).join(', ') : 'cod';
  const keys = [input.esewa.secret_key && 'eSewa key', input.khalti.secret_key && 'Khalti key'].filter(Boolean);
  await audit(req, 'store.checkout_changed', `Website payment options: ${on(checkout) || 'none'}${keys.length ? ` (new ${keys.join(' and ')})` : ''}`, { target_type: 'store', target_id: store.id, changes: { methods: [on(old), on(checkout)] } });
  await invalidateStore(req.store!);
  res.json(checkoutView(store));
});

// ---------- Birthday offer (owner) ----------
const birthdayView = (s: Store) => s.birthday ?? { enabled: false, code: 'BIRTHDAY', percent: 10 };

storeRouter.get('/birthday', requireRole('owner'), async (req, res) => {
  res.json(birthdayView((await stores.byId(req.store!.id))!));
});

storeRouter.put('/birthday', requireRole('owner'), async (req, res) => {
  const birthday = parse(birthdayOfferSchema, req.body);
  const before = birthdayView((await stores.byId(req.store!.id))!);
  const store = await stores.update(req.store!.id, { birthday });
  const label = (b: typeof birthday) => b.enabled ? `${b.code}, ${b.percent}% off` : 'off';
  await audit(req, 'store.birthday_changed', `Birthday offer: ${label(birthday)}`, { target_type: 'store', target_id: store.id, changes: { offer: [label(before), label(birthday)] } });
  await invalidateStore(req.store!);
  res.json(birthdayView(store));
});
