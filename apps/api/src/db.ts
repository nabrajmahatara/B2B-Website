// Data-access layer. Everything Mongo/Mongoose-specific lives in this file: routes only see the repositories
// and plain objects with an `id`. Moving to MySQL means re-implementing this file, not the routes.
import { AppError } from './errors.js';
import mongoose, { Schema, type ClientSession, type Model } from 'mongoose';
import { v7 as uuidv7 } from 'uuid';
import { BILLING_INTERVALS, COLOR_KEYS, EFFECTS, FEATURES, FONTS, ORDER_STATUSES, ORDER_TYPES, PAYMENT_METHODS, PO_STATUSES, STOCK_REASONS, STOREFRONT_LAYOUTS, type BillingInterval, type BirthdayOffer, type OrderStatus, type OrderType, type PlanInput, type StorefrontLayout, type ThemeInput } from '@platform/shared';

mongoose.set('runValidators', true);
mongoose.set('strictQuery', true);

const schemaOpts = { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, versionKey: false } as const;
const id = { type: String, default: () => uuidv7() };
const req = <T>(type: T) => ({ type, required: true });

const TENANT_QUERY_OPS = ['find', 'findOne', 'countDocuments', 'distinct', 'updateOne', 'updateMany', 'findOneAndUpdate', 'findOneAndDelete', 'deleteOne', 'deleteMany', 'replaceOne'] as const;

/**
 * Tenant guard: every tenant-owned collection gets a required, immutable store_id, and any query or
 * aggregation that does not filter on store_id throws. Isolation does not depend on remembering a WHERE.
 */
function tenantScoped(schema: Schema) {
  schema.add({ store_id: { type: String, required: true, immutable: true } });
  for (const op of TENANT_QUERY_OPS) {
    schema.pre(op as 'find', function (this: mongoose.Query<unknown, unknown>) {
      if (typeof this.getFilter().store_id !== 'string') throw new Error(`Tenant guard: ${this.model.modelName}.${op} without store_id`);
    });
  }
  schema.pre('aggregate', function (this: mongoose.Aggregate<unknown>) {
    const first = this.pipeline()[0] as { $match?: { store_id?: unknown } } | undefined;
    if (typeof first?.$match?.store_id !== 'string') throw new Error('Tenant guard: aggregate must start with $match on store_id');
  });
  return schema;
}

// ---------- Schemas ----------
export const STORE_STATUSES = ['trialing', 'active', 'past_due', 'read_only', 'suspended', 'cancelled'] as const;
export const ROLES = ['owner', 'manager', 'staff'] as const;

const storeSchema = new Schema({
  _id: id,
  name: req(String),
  subdomain: { ...req(String), unique: true },
  business_type: req(String),
  status: { type: String, enum: STORE_STATUSES, default: 'trialing' },
  trial_ends_at: req(Date),
  timezone: { type: String, default: 'Asia/Kathmandu' },
  currency: { type: String, default: 'NPR' },
  default_locale: { type: String, enum: ['en', 'ne'], default: 'en' },
  theme_mode: { type: String, enum: ['manual', 'automatic'], default: 'manual' },
  active_theme_id: req(String),
  theme_version: { type: Number, default: 0 },
  about: { type: String, default: '' },
  contact: { email: { type: String, default: '' }, phone: { type: String, default: '' }, address: { type: String, default: '' } },
  last_active_at: { type: Date },
  suspended_by_admin: { type: Boolean, default: false }, // payment alone does not lift an admin suspension
  status_reason: { type: String, default: '' },
  status_changed_at: { type: Date },
  delete_after: { type: Date }, // set when a store is suspended for non-payment or cancelled; data is purged after it
  // Custom domain (plan feature): live only once the owner proves control with a DNS TXT record.
  custom_domain: { type: String, lowercase: true, trim: true },
  custom_domain_token: { type: String },
  custom_domain_verified_at: { type: Date },
  // Who the membership invoice is made out to (Nepal: buyer PAN on tax invoices).
  billing: { legal_name: { type: String, default: '' }, pan: { type: String, default: '' }, address: { type: String, default: '' } },
  storage_bytes: { type: Number, default: 0, min: 0 }, // uploaded images, counted against the plan's storage_mb
  storefront_layout: { type: String, enum: STOREFRONT_LAYOUTS }, // unset: chosen from business_type (layoutFor)
  order_types: { type: [String], enum: ORDER_TYPES, default: undefined }, // unset: defaultOrderTypes(business_type)
  // How website customers can pay. Gateway secrets are encrypted (encryptSecret) and never leave the API.
  checkout: {
    cod: { type: Boolean, default: true },
    esewa: { enabled: { type: Boolean, default: false }, product_code: { type: String, default: '' }, secret_enc: { type: String }, qr: { type: String, default: '' } },
    khalti: { enabled: { type: Boolean, default: false }, secret_enc: { type: String }, qr: { type: String, default: '' } },
    bank: { enabled: { type: Boolean, default: false }, bank_name: { type: String, default: '' }, account_name: { type: String, default: '' }, account_number: { type: String, default: '' }, note: { type: String, default: '' }, qr: { type: String, default: '' } },
  },
  // Birthday offer for logged-in website customers (see account.ts).
  birthday: { enabled: { type: Boolean, default: false }, code: { type: String, default: 'BIRTHDAY' }, percent: { type: Number, default: 10, min: 1, max: 50 } },
}, schemaOpts).index({ status: 1, created_at: -1 }).index({ delete_after: 1 }, { partialFilterExpression: { delete_after: { $type: 'date' } } })
  // Unique among verified domains only: an unverified claim cannot block the real owner of a domain.
  .index({ custom_domain: 1 }, { unique: true, name: 'custom_domain_verified_unique', partialFilterExpression: { custom_domain_verified_at: { $type: 'date' } } });

// Optional TOTP two-factor login. The secret is stored encrypted; recovery codes are stored hashed and used once.
const twoFactorFields = {
  totp_secret_enc: { type: String },
  totp_enabled_at: { type: Date },
  recovery_code_hashes: { type: [String], default: undefined },
  totp_last_step: { type: Number }, // a code is accepted once: its time step must be newer than the last one used
};

const userSchema = tenantScoped(new Schema({
  _id: id,
  email: req(String),
  name: req(String),
  password_hash: { type: String }, // absent until an invited user sets a password
  role: { type: String, enum: ROLES, required: true },
  status: { type: String, enum: ['active', 'invited', 'disabled'], default: 'active' },
  invite_token_hash: { type: String },
  invite_expires_at: { type: Date },
  reset_token_hash: { type: String },
  reset_expires_at: { type: Date },
  ...twoFactorFields,
}, schemaOpts))
  .index({ store_id: 1, email: 1 }, { unique: true })
  .index({ invite_token_hash: 1 }, { unique: true, partialFilterExpression: { invite_token_hash: { $type: 'string' } } })
  .index({ reset_token_hash: 1 }, { unique: true, partialFilterExpression: { reset_token_hash: { $type: 'string' } } });

const sessionSchema = tenantScoped(new Schema({
  _id: id,
  user_id: req(String),
  token_hash: { ...req(String), unique: true },
  expires_at: req(Date),
  revoked_at: { type: Date, default: null },
}, schemaOpts))
  .index({ store_id: 1, user_id: 1 })
  .index({ expires_at: 1 }, { expireAfterSeconds: 0 });

const productSchema = tenantScoped(new Schema({
  _id: id,
  name: req(String),
  description: { type: String, default: '' },
  category: { type: String, default: '' },
  images: { type: [String], default: [] },
  online: { type: Boolean, default: true },
  status: { type: String, enum: ['active', 'archived'], default: 'active' },
}, schemaOpts))
  .index({ store_id: 1, status: 1, created_at: -1 })
  .index({ store_id: 1, online: 1, status: 1, created_at: -1 })
  .index({ store_id: 1, category: 1 });

const variantSchema = tenantScoped(new Schema({
  _id: id,
  product_id: req(String),
  sku: req(String),
  barcode: { type: String },
  size: { type: String },
  color: { type: String },
  cost_price: { type: Number, required: true, min: 0 },
  selling_price: { type: Number, required: true, min: 0 },
  quantity: { type: Number, required: true, min: 0, default: 0 },
  low_stock_level: { type: Number, default: 5, min: 0 },
}, schemaOpts))
  .index({ store_id: 1, sku: 1 }, { unique: true })
  .index({ store_id: 1, barcode: 1 }, { unique: true, partialFilterExpression: { barcode: { $type: 'string' } } })
  .index({ store_id: 1, product_id: 1 });

// Append-only: the repository exposes insert and read, nothing else.
const movementSchema = tenantScoped(new Schema({
  _id: id,
  variant_id: req(String),
  product_id: req(String),
  delta: req(Number),
  quantity_before: req(Number),
  quantity_after: req(Number),
  reason: { type: String, enum: STOCK_REASONS, required: true },
  note: { type: String, default: '' },
  user_id: req(String),
  idempotency_key: { type: String },
  ref_type: { type: String, enum: ['order', 'purchase_order', 'import'] }, // what caused the change, if not a manual adjustment
  ref_id: { type: String },
}, { ...schemaOpts, timestamps: { createdAt: 'created_at', updatedAt: false } }))
  .index({ store_id: 1, variant_id: 1, created_at: -1 })
  .index({ store_id: 1, idempotency_key: 1 }, { unique: true, partialFilterExpression: { idempotency_key: { $type: 'string' } } });

const themeSchema = tenantScoped(new Schema({
  _id: id,
  name: req(String),
  text: { banner: { type: String, default: '' }, headline: { type: String, default: '' }, subtext: { type: String, default: '' }, button: req(String) },
  colors: Object.fromEntries(COLOR_KEYS.map((k) => [k, req(String)])),
  fonts: { heading: { type: String, enum: FONTS, required: true }, body: { type: String, enum: FONTS, required: true } },
  radius: { type: Number, min: 0, max: 32, required: true },
  effect: { type: String, enum: EFFECTS, default: 'none' },
  schedule: { type: new Schema({ start: req(String), end: req(String) }, { _id: false }), default: null },
}, schemaOpts)).index({ store_id: 1, name: 1 }, { unique: true });

// ---------- Phase 2: purchasing, sales, customers, jobs ----------
const supplierSchema = tenantScoped(new Schema({
  _id: id,
  name: req(String),
  contact_name: { type: String, default: '' },
  phone: { type: String, default: '' },
  email: { type: String, default: '' },
  notes: { type: String, default: '' },
}, schemaOpts)).index({ store_id: 1, name: 1 }, { unique: true });

const poSchema = tenantScoped(new Schema({
  _id: id,
  number: req(Number),
  supplier_id: req(String),
  status: { type: String, enum: PO_STATUSES, default: 'draft' },
  notes: { type: String, default: '' },
  total_cost: { type: Number, required: true, min: 0 },
  created_by: req(String),
}, schemaOpts))
  .index({ store_id: 1, number: 1 }, { unique: true })
  .index({ store_id: 1, status: 1, created_at: -1 })
  .index({ store_id: 1, supplier_id: 1, created_at: -1 });

const poItemSchema = tenantScoped(new Schema({
  _id: id,
  purchase_order_id: req(String),
  variant_id: req(String),
  product_id: req(String),
  name: req(String), // snapshot: what was ordered, even if the product is renamed later
  sku: req(String),
  quantity_ordered: { type: Number, required: true, min: 1 },
  quantity_received: { type: Number, default: 0, min: 0 },
  unit_cost: { type: Number, required: true, min: 0 },
}, schemaOpts)).index({ store_id: 1, purchase_order_id: 1 });

const customerSchema = tenantScoped(new Schema({
  _id: id,
  name: req(String),
  phone: { type: String },
  email: { type: String },
  date_of_birth: { type: String }, // YYYY-MM-DD; a calendar date, not a moment in time
  notes: { type: String, default: '' },
  // Website account. Never read unless asked for (select: false), so customer lists cannot leak them.
  password_hash: { type: String, select: false },
  reset_token_hash: { type: String, select: false },
  reset_expires_at: { type: Date },
  birthday_used_year: { type: Number }, // the birthday code works once a year
  wishlist: { type: [String], default: undefined }, // product ids the customer saved on the website, at most WISHLIST_MAX
}, schemaOpts))
  .index({ store_id: 1, phone: 1 }, { unique: true, partialFilterExpression: { phone: { $type: 'string' } } })
  .index({ store_id: 1, email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } } })
  .index({ reset_token_hash: 1 }, { unique: true, partialFilterExpression: { reset_token_hash: { $type: 'string' } } })
  .index({ store_id: 1, created_at: -1 });

const orderSchema = tenantScoped(new Schema({
  _id: id,
  number: req(Number),
  channel: { type: String, enum: ['web', 'pos'], required: true },
  status: { type: String, enum: ORDER_STATUSES, required: true },
  customer_id: { type: String },
  // Delivery details as given at checkout; the customer record may change later.
  contact: { name: String, phone: String, email: String, address: String },
  payment_method: { type: String, enum: PAYMENT_METHODS, required: true },
  order_type: { type: String, enum: ORDER_TYPES, default: 'delivery' },
  table: { type: String },
  payment_ref: { type: String }, // the gateway's reference for the latest online payment attempt
  bank_reference: { type: String }, // what the customer says they wrote on their bank transfer (or QR payment)
  qr_payment: { type: Boolean }, // eSewa/Khalti paid by scanning the store's QR: staff confirm it, like a bank transfer
  total: { type: Number, required: true, min: 0 }, // after the discount
  discount: { type: Number, default: 0, min: 0 },
  discount_code: { type: String },
  notes: { type: String, default: '' },
  created_by: { type: String }, // staff user for POS; empty for website orders
  idempotency_key: { type: String },
  history: [{ _id: false, status: String, at: Date, user_id: String }],
}, schemaOpts))
  .index({ store_id: 1, number: 1 }, { unique: true })
  .index({ store_id: 1, status: 1, created_at: -1 })
  .index({ store_id: 1, created_at: -1 })
  .index({ store_id: 1, customer_id: 1, created_at: -1 })
  .index({ store_id: 1, idempotency_key: 1 }, { unique: true, partialFilterExpression: { idempotency_key: { $type: 'string' } } });

// Line items carry price/cost snapshots and a voided flag, so reports read one collection.
const orderItemSchema = tenantScoped(new Schema({
  _id: id,
  order_id: req(String),
  variant_id: req(String),
  product_id: req(String),
  name: req(String),
  sku: req(String),
  quantity: { type: Number, required: true, min: 1 },
  unit_price: { type: Number, required: true, min: 0 },
  unit_cost: { type: Number, required: true, min: 0 },
  line_total: { type: Number, required: true, min: 0 },
  note: { type: String }, // customer's note for this item, e.g. "less sugar"
  voided: { type: Boolean, default: false }, // cancelled, or not paid yet: reports skip it
}, schemaOpts))
  .index({ store_id: 1, order_id: 1 })
  .index({ store_id: 1, voided: 1, created_at: -1 });

const counterSchema = tenantScoped(new Schema({ _id: id, name: req(String), seq: { type: Number, default: 0 } }, { versionKey: false }))
  .index({ store_id: 1, name: 1 }, { unique: true });

export const JOB_TYPES = ['product_import', 'report_export'] as const;
const jobSchema = tenantScoped(new Schema({
  _id: id,
  type: { type: String, enum: JOB_TYPES, required: true },
  status: { type: String, enum: ['queued', 'running', 'done', 'failed'], default: 'queued' },
  params: { type: Schema.Types.Mixed, default: {} }, // job-specific input; validated by the job's own schema
  // shortcut: CSV input/output kept on the job document (16 MB cap); move to object storage with the S3 work.
  input: { type: String },
  output: { type: String },
  summary: { type: Schema.Types.Mixed },
  error: { type: String },
  user_id: req(String),
}, schemaOpts)).index({ store_id: 1, created_at: -1 });

// ---------- Platform-level schemas (billing and platform admin) ----------
// Membership billing is the platform's own money, kept apart from each store's data: these collections are
// not tenant-scoped, and their repositories always take the store id explicitly.
const limitsDef = Object.fromEntries(['products', 'staff', 'themes', 'storage_mb'].map((k) => [k, { type: Number, default: null, min: 0 }]));
const planSchema = new Schema({
  _id: id,
  code: { ...req(String), unique: true },
  name: req(String),
  description: { type: String, default: '' },
  monthly_price: { type: Number, required: true, min: 0 },
  annual_price: { type: Number, required: true, min: 0 },
  limits: limitsDef,
  features: { type: [{ type: String, enum: FEATURES }], default: [] },
  status: { type: String, enum: ['active', 'archived'], default: 'active' },
  sort: { type: Number, default: 0 },
}, schemaOpts);

const subscriptionSchema = new Schema({
  _id: id,
  store_id: { ...req(String), unique: true, immutable: true },
  plan_id: req(String),
  interval: { type: String, enum: BILLING_INTERVALS, default: 'monthly' },
  current_period_end: req(Date), // the trial end while trialing
  past_due_since: { type: Date },
  cancel_at_period_end: { type: Boolean, default: false },
}, schemaOpts).index({ current_period_end: 1 }).index({ past_due_since: 1 }, { partialFilterExpression: { past_due_since: { $type: 'date' } } });

const invoiceSchema = new Schema({
  _id: id,
  store_id: { ...req(String), immutable: true },
  number: req(Number),
  plan_id: req(String),
  plan_name: req(String),
  interval: { type: String, enum: BILLING_INTERVALS, required: true },
  amount: { type: Number, required: true, min: 0 },
  currency: { type: String, default: 'NPR' },
  period_start: req(Date),
  period_end: req(Date),
  status: { type: String, enum: ['open', 'paid', 'void'], default: 'open' },
  paid_at: { type: Date },
  payment_id: { type: String },
  // Tax details as they were when the invoice was made, so later edits never change an issued invoice.
  seller: { legal_name: String, address: String, pan: String, vat_registered: Boolean },
  buyer: { legal_name: String, address: String, pan: String },
  vat_rate: { type: Number, default: 0 }, // percent; prices include VAT
  taxable_amount: { type: Number }, // amount excluding VAT, paisa
  vat_amount: { type: Number, default: 0 },
}, schemaOpts)
  .index({ store_id: 1, created_at: -1 })
  .index({ store_id: 1, number: 1 }, { unique: true })
  // One open invoice per store and period: a sweep that runs twice cannot bill twice.
  .index({ store_id: 1, period_start: 1 }, { unique: true, partialFilterExpression: { status: 'open' } });

export const PAYMENT_PROVIDERS = ['esewa', 'khalti', 'fake'] as const;
const paymentSchema = new Schema({
  _id: id,
  store_id: { ...req(String), immutable: true },
  invoice_id: req(String),
  provider: { type: String, enum: PAYMENT_PROVIDERS, required: true },
  provider_ref: { type: String }, // eSewa transaction_uuid / Khalti pidx
  amount: { type: Number, required: true, min: 0 },
  status: { type: String, enum: ['pending', 'paid', 'failed'], default: 'pending' },
  failure_reason: { type: String },
  raw: { type: Schema.Types.Mixed }, // the provider's verification response, for disputes
}, schemaOpts)
  .index({ store_id: 1, created_at: -1 })
  .index({ provider: 1, provider_ref: 1 }, { unique: true, partialFilterExpression: { provider_ref: { $type: 'string' } } })
  .index({ status: 1, created_at: -1 });

const platformAdminSchema = new Schema({
  _id: id,
  email: { ...req(String), unique: true },
  name: req(String),
  password_hash: req(String),
  status: { type: String, enum: ['active', 'disabled'], default: 'active' },
  ...twoFactorFields,
}, schemaOpts);

const adminSessionSchema = new Schema({
  _id: id,
  admin_id: req(String),
  token_hash: { ...req(String), unique: true },
  expires_at: req(Date),
  revoked_at: { type: Date, default: null },
}, schemaOpts).index({ admin_id: 1 }).index({ expires_at: 1 }, { expireAfterSeconds: 0 });

const supportRequestSchema = new Schema({
  _id: id,
  store_id: { ...req(String), immutable: true },
  user_id: req(String),
  subject: req(String),
  message: req(String),
  status: { type: String, enum: ['open', 'closed'], default: 'open' },
}, schemaOpts).index({ status: 1, created_at: -1 }).index({ store_id: 1, created_at: -1 });

// Starter themes copied into every new store. "{store}" in a text field becomes the store's name.
const themeTemplateSchema = new Schema({
  _id: id,
  name: { ...req(String), unique: true },
  text: { banner: String, headline: String, subtext: String, button: String },
  colors: Schema.Types.Mixed,
  fonts: { heading: { type: String, enum: FONTS }, body: { type: String, enum: FONTS } },
  radius: Number,
  effect: { type: String, enum: EFFECTS },
  schedule: { type: { start: String, end: String }, default: null },
  sort: { type: Number, default: 0 },
}, schemaOpts);

// Audit log of important actions (prices, stock, staff, themes, settings, security, platform admin). Platform-level so
// admin actions on a store and platform-wide changes (plans, templates) share one trail; append-only.
const auditLogSchema = new Schema({
  _id: id,
  store_id: { type: String, immutable: true },
  actor_type: { type: String, enum: ['user', 'admin', 'system'], required: true },
  actor_id: { type: String },
  actor_name: { type: String, default: '' },
  action: req(String), // e.g. variant.price_changed, staff.role_changed, admin.store_suspended
  target_type: { type: String },
  target_id: { type: String },
  summary: req(String), // one readable line, shown as-is in the dashboard and admin
  changes: { type: Schema.Types.Mixed }, // { field: [before, after] }
  ip: { type: String },
}, { ...schemaOpts, timestamps: { createdAt: 'created_at', updatedAt: false } })
  .index({ store_id: 1, created_at: -1 })
  .index({ created_at: -1 });

export const models = {
  Store: mongoose.model('Store', storeSchema, 'stores'),
  User: mongoose.model('User', userSchema, 'users'),
  Session: mongoose.model('Session', sessionSchema, 'sessions'),
  Product: mongoose.model('Product', productSchema, 'products'),
  Variant: mongoose.model('Variant', variantSchema, 'variants'),
  StockMovement: mongoose.model('StockMovement', movementSchema, 'stock_movements'),
  Theme: mongoose.model('Theme', themeSchema, 'themes'),
  Supplier: mongoose.model('Supplier', supplierSchema, 'suppliers'),
  PurchaseOrder: mongoose.model('PurchaseOrder', poSchema, 'purchase_orders'),
  PurchaseOrderItem: mongoose.model('PurchaseOrderItem', poItemSchema, 'purchase_order_items'),
  Customer: mongoose.model('Customer', customerSchema, 'customers'),
  Order: mongoose.model('Order', orderSchema, 'orders'),
  OrderItem: mongoose.model('OrderItem', orderItemSchema, 'order_items'),
  Counter: mongoose.model('Counter', counterSchema, 'counters'),
  Job: mongoose.model('Job', jobSchema, 'jobs'),
  Plan: mongoose.model('Plan', planSchema, 'plans'),
  Subscription: mongoose.model('Subscription', subscriptionSchema, 'subscriptions'),
  Invoice: mongoose.model('Invoice', invoiceSchema, 'invoices'),
  Payment: mongoose.model('Payment', paymentSchema, 'payments'),
  PlatformAdmin: mongoose.model('PlatformAdmin', platformAdminSchema, 'platform_admins'),
  AdminSession: mongoose.model('AdminSession', adminSessionSchema, 'admin_sessions'),
  SupportRequest: mongoose.model('SupportRequest', supportRequestSchema, 'support_requests'),
  ThemeTemplate: mongoose.model('ThemeTemplate', themeTemplateSchema, 'theme_templates'),
  AuditLog: mongoose.model('AuditLog', auditLogSchema, 'audit_logs'),
};

export async function connect(url: string) {
  await mongoose.connect(url);
  await Promise.all(Object.values(models).map((m) => (m as unknown as Model<unknown>).init())); // create collections + indexes
}
export const disconnect = () => mongoose.disconnect();
export const ping = () => mongoose.connection.db!.admin().ping();

// ---------- Transactions ----------
export type Tx = ClientSession;
const TX_BUDGET_MS = 8_000;
type MongoErr = { hasErrorLabel?: (l: string) => boolean; errorResponse?: { errorLabels?: string[] }; code?: number };
// The driver does not always copy the server's labels into its label set (seen with WriteConflict), so read both.
const hasLabel = (e: unknown, label: string) => {
  const m = e as MongoErr | undefined;
  return !!(m?.hasErrorLabel?.(label) || m?.errorResponse?.errorLabels?.includes(label) || (label === 'TransientTransactionError' && m?.code === 112));
};
/**
 * Runs fn in a transaction, retrying on transient write conflicts. fn must not have side effects outside the DB.
 * Retries back off with jitter: when many requests write the same document at once (a popular item's stock, the
 * store's order counter), retrying immediately makes them collide again and again; spreading them out lets each finish.
 */
export async function transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();
  const started = Date.now();
  try {
    for (let attempt = 1; ; attempt++) {
      session.startTransaction();
      try {
        const result = await fn(session);
        for (let c = 1; ; c++) {
          try { await session.commitTransaction(); break; } catch (e) {
            if (!hasLabel(e, 'UnknownTransactionCommitResult') || c >= 3) throw e;
          }
        }
        return result;
      } catch (e) {
        if (session.inTransaction()) await session.abortTransaction().catch(() => {});
        if (!hasLabel(e, 'TransientTransactionError')) throw e;
        // Still colliding after the time budget: tell the person to try again rather than showing a server error.
        if (Date.now() - started > TX_BUDGET_MS) throw new AppError(503, 'BUSY', 'The store is very busy right now. Please try again.');
        await new Promise((r) => setTimeout(r, Math.random() * Math.min(250, 4 * 2 ** attempt)));
      }
    }
  } finally {
    await session.endSession();
  }
}

// ---------- Entity types (what the rest of the app sees) ----------
type Stamps = { id: string; created_at: Date; updated_at: Date };
export type Store = Stamps & {
  name: string; subdomain: string; business_type: string; status: (typeof STORE_STATUSES)[number]; trial_ends_at: Date;
  timezone: string; currency: string; default_locale: 'en' | 'ne'; theme_mode: 'manual' | 'automatic';
  active_theme_id: string; theme_version: number; about: string; contact: { email: string; phone: string; address: string };
  last_active_at?: Date; suspended_by_admin: boolean; status_reason: string; status_changed_at?: Date; delete_after?: Date;
  custom_domain?: string; custom_domain_token?: string; custom_domain_verified_at?: Date;
  billing: { legal_name: string; pan: string; address: string }; storage_bytes: number;
  storefront_layout?: StorefrontLayout; order_types?: OrderType[];
  checkout?: {
    cod: boolean; esewa: { enabled: boolean; product_code: string; secret_enc?: string; qr?: string }; khalti: { enabled: boolean; secret_enc?: string; qr?: string };
    bank: { enabled: boolean; bank_name: string; account_name: string; account_number: string; note: string; qr?: string };
  };
  birthday?: BirthdayOffer;
};
export type StoreStatus = (typeof STORE_STATUSES)[number];
export type PlanRow = Omit<Stamps, 'id'> & PlanInput & { id: string };
export type Subscription = Stamps & {
  store_id: string; plan_id: string; interval: BillingInterval; current_period_end: Date; past_due_since?: Date; cancel_at_period_end: boolean;
};
export type Invoice = Stamps & {
  store_id: string; number: number; plan_id: string; plan_name: string; interval: BillingInterval; amount: number; currency: string;
  period_start: Date; period_end: Date; status: 'open' | 'paid' | 'void'; paid_at?: Date; payment_id?: string;
  seller?: { legal_name: string; address: string; pan: string; vat_registered: boolean }; buyer?: { legal_name: string; address: string; pan: string };
  vat_rate: number; taxable_amount?: number; vat_amount: number;
};
export type PaymentProviderId = (typeof PAYMENT_PROVIDERS)[number];
export type Payment = Stamps & {
  store_id: string; invoice_id: string; provider: PaymentProviderId; provider_ref?: string; amount: number;
  status: 'pending' | 'paid' | 'failed'; failure_reason?: string; raw?: unknown;
};
export type TwoFactor = { totp_secret_enc?: string; totp_enabled_at?: Date; recovery_code_hashes?: string[]; totp_last_step?: number };
export type PlatformAdmin = Stamps & TwoFactor & { email: string; name: string; password_hash: string; status: 'active' | 'disabled' };
export type AuditEntry = Omit<Stamps, 'updated_at'> & {
  store_id?: string; actor_type: 'user' | 'admin' | 'system'; actor_id?: string; actor_name: string; action: string;
  target_type?: string; target_id?: string; summary: string; changes?: Record<string, [unknown, unknown]>; ip?: string;
};
export type AdminSession = Stamps & { admin_id: string; token_hash: string; expires_at: Date; revoked_at: Date | null };
export type SupportRequest = Stamps & { store_id: string; user_id: string; subject: string; message: string; status: 'open' | 'closed' };
export type ThemeTemplate = Stamps & ThemeInput & { sort: number };
export type Role = (typeof ROLES)[number];
export type User = Stamps & {
  store_id: string; email: string; name: string; password_hash?: string; role: Role; status: 'active' | 'invited' | 'disabled';
  invite_token_hash?: string; invite_expires_at?: Date; reset_token_hash?: string; reset_expires_at?: Date;
} & TwoFactor;
export type Session = Stamps & { store_id: string; user_id: string; token_hash: string; expires_at: Date; revoked_at: Date | null };
export type Product = Stamps & { store_id: string; name: string; description: string; category: string; images: string[]; online: boolean; status: 'active' | 'archived' };
export type Variant = Stamps & {
  store_id: string; product_id: string; sku: string; barcode?: string; size?: string; color?: string;
  cost_price: number; selling_price: number; quantity: number; low_stock_level: number;
};
export type StockMovement = Omit<Stamps, 'updated_at'> & {
  store_id: string; variant_id: string; product_id: string; delta: number; quantity_before: number; quantity_after: number;
  reason: string; note: string; user_id: string; idempotency_key?: string;
};
export type ThemeRow = Stamps & ThemeInput & { store_id: string };
export type Supplier = Stamps & { store_id: string; name: string; contact_name: string; phone: string; email: string; notes: string };
export type PurchaseOrder = Stamps & {
  store_id: string; number: number; supplier_id: string; status: (typeof PO_STATUSES)[number]; notes: string; total_cost: number; created_by: string;
};
export type PurchaseOrderItem = Stamps & {
  store_id: string; purchase_order_id: string; variant_id: string; product_id: string; name: string; sku: string;
  quantity_ordered: number; quantity_received: number; unit_cost: number;
};
export type Customer = Stamps & {
  store_id: string; name: string; phone?: string; email?: string; date_of_birth?: string; notes: string;
  password_hash?: string; reset_token_hash?: string; reset_expires_at?: Date; birthday_used_year?: number; wishlist?: string[];
};
export type Order = Stamps & {
  store_id: string; number: number; channel: 'web' | 'pos'; status: OrderStatus; customer_id?: string;
  contact?: { name?: string; phone?: string; email?: string; address?: string }; payment_method: string; total: number; notes: string;
  order_type?: OrderType; table?: string; payment_ref?: string; bank_reference?: string; qr_payment?: boolean; discount?: number; discount_code?: string;
  created_by?: string; idempotency_key?: string; history: { status: string; at: Date; user_id?: string }[];
};
export type OrderItem = Stamps & {
  store_id: string; order_id: string; variant_id: string; product_id: string; name: string; sku: string;
  quantity: number; unit_price: number; unit_cost: number; line_total: number; voided: boolean; note?: string;
};
export type Job = Stamps & {
  store_id: string; type: (typeof JOB_TYPES)[number]; status: 'queued' | 'running' | 'done' | 'failed';
  params: Record<string, unknown>; input?: string; output?: string; summary?: unknown; error?: string; user_id: string;
};

// ---------- Repositories ----------
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = any;
const out = <T>(d: Doc): T => {
  if (!d) return d;
  const { _id, ...rest } = typeof d.toObject === 'function' ? d.toObject() : d;
  return { id: _id, ...rest } as T;
};
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export type Page = { page: number; limit: number };

/** Base for tenant-owned data: store_id is injected into every filter and insert and cannot be overridden. */
class TenantRepo<T> {
  constructor(protected m: Model<Doc>, readonly storeId: string) {}
  protected s(filter: object = {}) { return { ...filter, store_id: this.storeId }; }
  async findById(id: string, tx?: Tx) { return out<T>(await this.m.findOne(this.s({ _id: id })).session(tx ?? null).lean()); }
  protected async findOne(filter: object, tx?: Tx) { return out<T>(await this.m.findOne(this.s(filter)).session(tx ?? null).lean()); }
  protected async findMany(filter: object, opts: { sort?: Record<string, 1 | -1>; page?: Page } = {}, tx?: Tx) {
    let q = this.m.find(this.s(filter)).sort(opts.sort ?? { created_at: -1 }).session(tx ?? null);
    if (opts.page) q = q.skip((opts.page.page - 1) * opts.page.limit).limit(opts.page.limit);
    return (await q.lean()).map((d: Doc) => out<T>(d));
  }
  protected count(filter: object) { return this.m.countDocuments(this.s(filter)); }
  async insert(doc: Partial<T> & Record<string, unknown>, tx?: Tx) {
    const { id: _id, ...rest } = doc as Record<string, unknown>;
    const [d] = await this.m.create([{ ...rest, ...(_id ? { _id } : {}), store_id: this.storeId }], { session: tx });
    return out<T>(d);
  }
  /** Keys present with value undefined are removed from the document. */
  async update(id: string, set: Partial<T>, tx?: Tx) {
    const entries = Object.entries(set);
    const $set = Object.fromEntries(entries.filter(([, v]) => v !== undefined));
    const $unset = Object.fromEntries(entries.filter(([, v]) => v === undefined).map(([k]) => [k, 1]));
    return out<T>(await this.m.findOneAndUpdate(this.s({ _id: id }), { $set, ...(Object.keys($unset).length && { $unset }) }, { returnDocument: 'after', session: tx }).lean());
  }
}

class UserRepo extends TenantRepo<User> {
  byEmail(email: string) { return this.findOne({ email }); }
  all() { return this.findMany({}, { sort: { created_at: 1 } }); }
  /** Staff accounts that count against the plan: everyone but the owner who is not disabled. */
  countStaff(tx?: Tx) { return this.m.countDocuments(this.s({ role: { $ne: 'owner' }, status: { $ne: 'disabled' } })).session(tx ?? null); }
  /** Claims a live invite once: the token is cleared in the same update that sets the password. */
  async acceptInvite(tokenHash: string, passwordHash: string) {
    return out<User>(await this.m.findOneAndUpdate(
      this.s({ invite_token_hash: tokenHash, status: 'invited', invite_expires_at: { $gt: new Date() } }),
      { $set: { password_hash: passwordHash, status: 'active' }, $unset: { invite_token_hash: 1, invite_expires_at: 1 } },
      { returnDocument: 'after' },
    ).lean());
  }
  /** Claims a live password-reset token once, setting the new password in the same update. */
  async consumeReset(tokenHash: string, passwordHash: string) {
    return out<User>(await this.m.findOneAndUpdate(
      this.s({ reset_token_hash: tokenHash, status: 'active', reset_expires_at: { $gt: new Date() } }),
      { $set: { password_hash: passwordHash }, $unset: { reset_token_hash: 1, reset_expires_at: 1 } },
      { returnDocument: 'after' },
    ).lean());
  }
  /** Records a used TOTP step; false if that step (or a later one) was already used, i.e. the code is a replay. */
  async claimTotpStep(id: string, step: number) {
    return (await this.m.updateOne(this.s({ _id: id, $or: [{ totp_last_step: { $lt: step } }, { totp_last_step: { $exists: false } }] }), { $set: { totp_last_step: step } })).modifiedCount === 1;
  }
  /** Removes one unused recovery code; false if it was not there (wrong or already used). */
  async useRecoveryCode(id: string, codeHash: string) {
    return (await this.m.updateOne(this.s({ _id: id, recovery_code_hashes: codeHash }), { $pull: { recovery_code_hashes: codeHash } })).modifiedCount === 1;
  }
}

class SessionRepo extends TenantRepo<Session> {
  /** Atomically revoke a live session by token hash and return it; null if it is unknown, expired or already used. */
  async consume(tokenHash: string) {
    return out<Session>(await this.m.findOneAndUpdate(
      this.s({ token_hash: tokenHash, revoked_at: null, expires_at: { $gt: new Date() } }),
      { $set: { revoked_at: new Date() } }, { returnDocument: 'before' },
    ).lean());
  }
  byHash(tokenHash: string) { return this.findOne({ token_hash: tokenHash }); }
  revokeAllForUser(userId: string) { return this.m.updateMany(this.s({ user_id: userId, revoked_at: null }), { $set: { revoked_at: new Date() } }); }
}

class ProductRepo extends TenantRepo<Product> {
  countActive(tx?: Tx) { return this.m.countDocuments(this.s({ status: 'active' })).session(tx ?? null); }
  async usesImage(url: string) { return !!(await this.m.exists(this.s({ images: url }))); }
  async list(f: { search?: string; category?: string; status?: string; online?: boolean; ids?: string[] }, page: Page) {
    const filter: Record<string, unknown> = {};
    if (f.status) filter.status = f.status;
    if (f.online !== undefined) filter.online = f.online;
    if (f.category) filter.category = f.category;
    if (f.ids) filter._id = { $in: f.ids };
    // shortcut: unanchored regex scans the store's products; fine for thousands, add a text/search index beyond that.
    if (f.search) filter.name = { $regex: escapeRegex(f.search), $options: 'i' };
    const [items, total] = await Promise.all([this.findMany(filter, { page }), this.count(filter)]);
    return { items, total };
  }
  byName(name: string, tx?: Tx) { return this.findOne({ name }, tx); }
  async categories(publicOnly: boolean) {
    const filter = publicOnly ? { online: true, status: 'active' } : {};
    return ((await this.m.distinct('category', this.s(filter))) as string[]).filter(Boolean).sort();
  }
}

class VariantRepo extends TenantRepo<Variant> {
  forProducts(productIds: string[], tx?: Tx) { return this.findMany({ product_id: { $in: productIds } }, { sort: { created_at: 1 } }, tx); }
  async insertMany(docs: Partial<Variant>[], tx?: Tx) {
    const created = await this.m.insertMany(docs.map((d) => ({ ...d, store_id: this.storeId })), { session: tx });
    return created.map((d: Doc) => out<Variant>(d));
  }
  /** quantity += delta, refused (null) when it would go below zero. Safe under concurrency: one atomic update. */
  async increment(id: string, delta: number, tx?: Tx) {
    return out<Variant>(await this.m.findOneAndUpdate(
      this.s({ _id: id, quantity: { $gte: -delta } }), { $inc: { quantity: delta } }, { returnDocument: 'after', session: tx },
    ).lean());
  }
  /** Sets the quantity and returns the variant as it was before. */
  async setQuantity(id: string, quantity: number, tx?: Tx) {
    return out<Variant>(await this.m.findOneAndUpdate(this.s({ _id: id }), { $set: { quantity } }, { returnDocument: 'before', session: tx }).lean());
  }
  byIds(ids: string[], tx?: Tx) { return this.findMany({ _id: { $in: ids } }, {}, tx); }
  bySku(sku: string, tx?: Tx) { return this.findOne({ sku }, tx); }
  /** Exact barcode or SKU, for the POS scanner. */
  byCode(code: string) { return this.findOne({ $or: [{ barcode: code }, { sku: code }] }); }
  searchBySku(q: string, limit: number) { return this.findMany({ sku: { $regex: '^' + escapeRegex(q), $options: 'i' } }, { page: { page: 1, limit } }); }
  async lowStock(limit: number) {
    return this.findMany({ $expr: { $lte: ['$quantity', '$low_stock_level'] } }, { sort: { quantity: 1 }, page: { page: 1, limit } });
  }
  async lowStockProductIds() {
    return (await this.m.distinct('product_id', this.s({ $expr: { $lte: ['$quantity', '$low_stock_level'] } }))) as string[];
  }
  async summary() {
    const [r] = await this.m.aggregate([
      { $match: { store_id: this.storeId } },
      { $group: {
        _id: null, variants: { $sum: 1 }, units: { $sum: '$quantity' },
        stock_value: { $sum: { $multiply: ['$quantity', '$cost_price'] } },
        low_stock: { $sum: { $cond: [{ $lte: ['$quantity', '$low_stock_level'] }, 1, 0] } },
      } },
    ]);
    return { variants: r?.variants ?? 0, units: r?.units ?? 0, stock_value: r?.stock_value ?? 0, low_stock: r?.low_stock ?? 0 };
  }
}

class MovementRepo extends TenantRepo<StockMovement> {
  byIdempotencyKey(key: string) { return this.findOne({ idempotency_key: key }); }
  async insertMany(docs: Partial<StockMovement>[], tx?: Tx) {
    if (docs.length) await this.m.insertMany(docs.map((d) => ({ ...d, store_id: this.storeId })), { session: tx });
  }
  async forVariant(variantId: string, page: Page) {
    const filter = { variant_id: variantId };
    const [items, total] = await Promise.all([this.findMany(filter, { page }), this.count(filter)]);
    return { items, total };
  }
  override update(): never { throw new Error('Stock movements are append-only'); }
}

class ThemeRepo extends TenantRepo<ThemeRow> {
  all() { return this.findMany({}, { sort: { created_at: 1 } }); }
  names() { return this.findMany({}, { sort: { created_at: 1 } }).then((t) => t.map((x) => x.name)); }
  countAll(tx?: Tx) { return this.m.countDocuments(this.s({})).session(tx ?? null); }
  async insertMany(docs: (ThemeInput & { id?: string })[], tx?: Tx) {
    await this.m.insertMany(docs.map(({ id: _id, ...d }) => ({ ...d, ...(_id ? { _id } : {}), store_id: this.storeId })), { session: tx });
  }
  async delete(id: string, tx?: Tx) { return (await this.m.deleteOne(this.s({ _id: id }), { session: tx })).deletedCount === 1; }
}

/** Platform-level: stores are the tenants themselves, so this one is not tenant-scoped. */
export const stores = {
  byId: async (id: string) => out<Store>(await models.Store.findById(id).lean()),
  bySubdomain: async (subdomain: string) => out<Store>(await models.Store.findOne({ subdomain }).lean()),
  byVerifiedDomain: async (domain: string) => out<Store>(await models.Store.findOne({ custom_domain: domain, custom_domain_verified_at: { $type: 'date' } }).lean()),
  /** Changes custom-domain fields without touching theme_version (unlike update). */
  setDomain: async (id: string, set: { custom_domain?: string; custom_domain_token?: string; custom_domain_verified_at?: Date }) => {
    const entries = Object.entries(set);
    const $set = Object.fromEntries(entries.filter(([, v]) => v !== undefined));
    const $unset = Object.fromEntries(entries.filter(([, v]) => v === undefined).map(([k]) => [k, 1]));
    return out<Store>(await models.Store.findOneAndUpdate({ _id: id }, { ...(Object.keys($set).length && { $set }), ...(Object.keys($unset).length && { $unset }) }, { returnDocument: 'after' }).lean());
  },
  /** storage_bytes += delta, refused (null) if it would pass maxBytes. One atomic update, so concurrent uploads cannot overshoot. */
  addStorage: async (id: string, delta: number, maxBytes: number | null) => out<Store>(await models.Store.findOneAndUpdate(
    // A store created before uploads existed has no storage_bytes yet: treat it as 0.
    { _id: id, ...(delta > 0 && maxBytes !== null && { $or: [{ storage_bytes: { $lte: maxBytes - delta } }, { storage_bytes: { $exists: false } }] }) },
    { $inc: { storage_bytes: delta } }, { returnDocument: 'after' },
  ).lean()),
  insert: async (doc: Partial<Store>, tx?: Tx) => {
    const { id: _id, ...rest } = doc;
    const [d] = await models.Store.create([{ ...rest, _id }], { session: tx });
    return out<Store>(d);
  },
  /** Who membership invoices are made out to (no theme_version bump). */
  setBilling: async (id: string, billing: NonNullable<Store['billing']>) => out<Store>(await models.Store.findOneAndUpdate({ _id: id }, { $set: { billing } }, { returnDocument: 'after' }).lean()),
  update: async (id: string, set: Partial<Store>, tx?: Tx, unset: (keyof Store)[] = []) =>
    out<Store>(await models.Store.findOneAndUpdate({ _id: id }, { $set: set, ...(unset.length && { $unset: Object.fromEntries(unset.map((k) => [k, 1])) }), $inc: { theme_version: 1 } }, { returnDocument: 'after', session: tx }).lean()),
  /**
   * Bumps theme_version only if themeId is not the selected theme. Called inside the delete transaction:
   * it write-conflicts with a concurrent activation, so the selected theme can never be deleted.
   */
  lockForThemeDelete: async (id: string, themeId: string, tx: Tx) =>
    (await models.Store.updateOne({ _id: id, active_theme_id: { $ne: themeId } }, { $inc: { theme_version: 1 } }, { session: tx })).modifiedCount === 1,
  /**
   * Writes the store row inside a transaction so two concurrent creates that check the same plan limit
   * write-conflict: one retries and then sees the other's row in its count.
   */
  lockForLimit: async (id: string, tx: Tx) => { await models.Store.updateOne({ _id: id }, { $inc: { theme_version: 0 }, $set: { updated_at: new Date() } }, { session: tx }); },
  /** Status change only from one of `from`, so concurrent sweeps or admin clicks apply it once. Returns the updated store or null. */
  setStatus: async (id: string, from: readonly StoreStatus[], set: Partial<Store> & { status: StoreStatus }, tx?: Tx) => {
    const entries = Object.entries({ ...set, status_changed_at: new Date() });
    const $set = Object.fromEntries(entries.filter(([, v]) => v !== undefined));
    const $unset = Object.fromEntries(entries.filter(([, v]) => v === undefined).map(([k]) => [k, 1]));
    return out<Store>(await models.Store.findOneAndUpdate({ _id: id, status: { $in: from } }, { $set, ...(Object.keys($unset).length && { $unset }) }, { returnDocument: 'after', session: tx }).lean());
  },
  touch: (id: string) => models.Store.updateOne({ _id: id }, { $set: { last_active_at: new Date() } }, { timestamps: false }),
  list: async (f: { status?: string; search?: string }, page: Page) => {
    const filter: Record<string, unknown> = {};
    if (f.status) filter.status = f.status;
    if (f.search) filter.$or = [{ name: { $regex: escapeRegex(f.search), $options: 'i' } }, { subdomain: { $regex: '^' + escapeRegex(f.search.toLowerCase()) } }];
    const [items, total] = await Promise.all([
      models.Store.find(filter).sort({ created_at: -1 }).skip((page.page - 1) * page.limit).limit(page.limit).lean(),
      models.Store.countDocuments(filter),
    ]);
    return { items: items.map((d: Doc) => out<Store>(d)), total };
  },
  countByStatus: async () => Object.fromEntries((await models.Store.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }])).map((r: Doc) => [r._id, r.n])) as Record<string, number>,
  createdBetween: (from: Date, to: Date) => models.Store.countDocuments({ created_at: { $gte: from, $lt: to } }),
  cancelledSince: (from: Date) => models.Store.countDocuments({ status: 'cancelled', status_changed_at: { $gte: from } }),
  byIds: async (ids: string[]) => (await models.Store.find({ _id: { $in: ids } }).select('name subdomain status').lean()).map((d: Doc) => out<Pick<Store, 'id' | 'name' | 'subdomain' | 'status'>>(d)),
  withoutSubscription: async () => (await models.Store.aggregate([
    { $lookup: { from: 'subscriptions', localField: '_id', foreignField: 'store_id', as: 'sub' } }, // one-time migration helper
    { $match: { sub: { $size: 0 } } }, { $project: { _id: 1 } },
  ])).map((d: Doc) => d._id as string),
  dueForPurge: async (now: Date, limit: number) => (await models.Store.find({ delete_after: { $lte: now } }).limit(limit).lean()).map((d: Doc) => out<Store>(d)),
};

/**
 * Deletes every row a store owns, then the store. Only the retention sweep calls this. Invoices and payments are
 * the platform's own accounting records and are kept.
 */
export async function purgeStore(storeId: string) {
  const keep = new Set<unknown>([models.Store, models.Invoice, models.Payment]);
  for (const m of Object.values(models)) {
    if (m.schema.path('store_id') && !keep.has(m)) await (m as Model<Doc>).deleteMany({ store_id: storeId });
  }
  await models.Store.deleteOne({ _id: storeId });
}

// ---------- Platform-level repositories ----------
const toPlan = (d: Doc) => out<PlanRow>(d);
export const plans = {
  all: async (onlyActive = false) => (await models.Plan.find(onlyActive ? { status: 'active' } : {}).sort({ sort: 1, monthly_price: 1 }).lean()).map(toPlan),
  byId: async (id: string, tx?: Tx) => toPlan(await models.Plan.findById(id).session(tx ?? null).lean()),
  insert: async (doc: PlanInput) => toPlan(await models.Plan.create(doc)),
  update: async (id: string, set: Partial<PlanInput>) => toPlan(await models.Plan.findOneAndUpdate({ _id: id }, { $set: set }, { returnDocument: 'after' }).lean()),
  count: () => models.Plan.countDocuments(),
};

export const subscriptions = {
  forStore: async (storeId: string, tx?: Tx) => out<Subscription>(await models.Subscription.findOne({ store_id: storeId }).session(tx ?? null).lean()),
  insert: async (doc: Partial<Subscription>, tx?: Tx) => out<Subscription>((await models.Subscription.create([doc], { session: tx }))[0]),
  update: async (storeId: string, set: Partial<Subscription>, tx?: Tx) => {
    const entries = Object.entries(set);
    const $set = Object.fromEntries(entries.filter(([, v]) => v !== undefined));
    const $unset = Object.fromEntries(entries.filter(([, v]) => v === undefined).map(([k]) => [k, 1]));
    return out<Subscription>(await models.Subscription.findOneAndUpdate({ store_id: storeId }, { $set, ...(Object.keys($unset).length && { $unset }) }, { returnDocument: 'after', session: tx }).lean());
  },
  /** Subscriptions not yet past due whose period ends in [from, to), soonest first. */
  endingBetween: async (from: Date, to: Date, limit: number) => (await models.Subscription.find({
    current_period_end: { $gte: from, $lt: to }, past_due_since: { $exists: false },
  }).sort({ current_period_end: 1 }).limit(limit).lean()).map((d: Doc) => out<Subscription>(d)),
  pastDueBefore: async (before: Date, limit: number) => (await models.Subscription.find({ past_due_since: { $lte: before } }).limit(limit).lean()).map((d: Doc) => out<Subscription>(d)),
  countByPlan: async (planId: string) => models.Subscription.countDocuments({ plan_id: planId }),
  /** Monthly recurring revenue from stores that are paying (active), in paisa. */
  mrr: async () => {
    const paying = await models.Store.find({ status: 'active' }).select('_id').lean();
    const [r] = await models.Subscription.aggregate([
      { $match: { store_id: { $in: paying.map((s: Doc) => s._id) } } },
      { $lookup: { from: 'plans', localField: 'plan_id', foreignField: '_id', as: 'plan' } }, // shortcut: one small lookup; plans is tiny
      { $unwind: '$plan' },
      { $group: { _id: null, mrr: { $sum: { $cond: [{ $eq: ['$interval', 'annual'] }, { $divide: ['$plan.annual_price', 12] }, '$plan.monthly_price'] } } } },
    ]);
    return Math.round(r?.mrr ?? 0);
  },
};

export const invoices = {
  forStore: async (storeId: string, limit = 50) => (await models.Invoice.find({ store_id: storeId }).sort({ created_at: -1 }).limit(limit).lean()).map((d: Doc) => out<Invoice>(d)),
  byId: async (storeId: string, id: string, tx?: Tx) => out<Invoice>(await models.Invoice.findOne({ _id: id, store_id: storeId }).session(tx ?? null).lean()),
  openForStore: async (storeId: string, tx?: Tx) => (await models.Invoice.find({ store_id: storeId, status: 'open' }).sort({ period_start: 1 }).session(tx ?? null).lean()).map((d: Doc) => out<Invoice>(d)),
  insert: async (doc: Partial<Invoice>, tx?: Tx) => out<Invoice>((await models.Invoice.create([doc], { session: tx }))[0]),
  /** open -> paid, once. */
  markPaid: async (storeId: string, id: string, paymentId: string, tx: Tx) => out<Invoice>(await models.Invoice.findOneAndUpdate(
    { _id: id, store_id: storeId, status: 'open' }, { $set: { status: 'paid', paid_at: new Date(), payment_id: paymentId } }, { returnDocument: 'after', session: tx },
  ).lean()),
  paidSince: async (from: Date) => {
    const [r] = await models.Invoice.aggregate([{ $match: { status: 'paid', paid_at: { $gte: from } } }, { $group: { _id: null, total: { $sum: '$amount' }, n: { $sum: 1 } } }]);
    return { total: r?.total ?? 0, count: r?.n ?? 0 };
  },
  voidOpen: (storeId: string, tx?: Tx) => models.Invoice.updateMany({ store_id: storeId, status: 'open' }, { $set: { status: 'void' } }, { session: tx }),
  /** An unpaid invoice is not final yet: it follows the store's latest billing details. */
  setBuyerOnOpen: (storeId: string, buyer: NonNullable<Invoice['buyer']>) => models.Invoice.updateMany({ store_id: storeId, status: 'open' }, { $set: { buyer } }),
};

export const payments = {
  byId: async (storeId: string, id: string) => out<Payment>(await models.Payment.findOne({ _id: id, store_id: storeId }).lean()),
  forStore: async (storeId: string, limit = 50) => (await models.Payment.find({ store_id: storeId }).select('-raw').sort({ created_at: -1 }).limit(limit).lean()).map((d: Doc) => out<Payment>(d)),
  insert: async (doc: Partial<Payment>) => out<Payment>(await models.Payment.create(doc)),
  setRef: (id: string, ref: string) => models.Payment.updateOne({ _id: id, status: 'pending' }, { $set: { provider_ref: ref } }),
  /** pending -> paid|failed, once: a duplicate callback or a concurrent reconcile finds nothing to change. */
  settle: async (id: string, status: 'paid' | 'failed', extra: { raw?: unknown; failure_reason?: string }, tx?: Tx) => out<Payment>(await models.Payment.findOneAndUpdate(
    { _id: id, status: 'pending' }, { $set: { status, ...extra } }, { returnDocument: 'after', session: tx },
  ).lean()),
  pendingBetween: async (from: Date, to: Date, limit: number) => (await models.Payment.find({ status: 'pending', created_at: { $gte: from, $lt: to } }).limit(limit).lean()).map((d: Doc) => out<Payment>(d)),
  recentFailed: async (since: Date, limit: number) => (await models.Payment.find({ status: 'failed', created_at: { $gte: since } }).select('-raw').sort({ created_at: -1 }).limit(limit).lean()).map((d: Doc) => out<Payment>(d)),
};

export const platformAdmins = {
  byEmail: async (email: string) => out<PlatformAdmin>(await models.PlatformAdmin.findOne({ email }).lean()),
  byId: async (id: string) => out<PlatformAdmin>(await models.PlatformAdmin.findById(id).lean()),
  insert: async (doc: Partial<PlatformAdmin>) => out<PlatformAdmin>(await models.PlatformAdmin.create(doc)),
  setPassword: (email: string, passwordHash: string) => models.PlatformAdmin.updateOne({ email }, { $set: { password_hash: passwordHash, status: 'active' } }),
  update: async (id: string, set: Partial<PlatformAdmin>) => {
    const entries = Object.entries(set);
    const $set = Object.fromEntries(entries.filter(([, v]) => v !== undefined));
    const $unset = Object.fromEntries(entries.filter(([, v]) => v === undefined).map(([k]) => [k, 1]));
    return out<PlatformAdmin>(await models.PlatformAdmin.findOneAndUpdate({ _id: id }, { ...(Object.keys($set).length && { $set }), ...(Object.keys($unset).length && { $unset }) }, { returnDocument: 'after' }).lean());
  },
  claimTotpStep: async (id: string, step: number) =>
    (await models.PlatformAdmin.updateOne({ _id: id, $or: [{ totp_last_step: { $lt: step } }, { totp_last_step: { $exists: false } }] }, { $set: { totp_last_step: step } })).modifiedCount === 1,
  useRecoveryCode: async (id: string, codeHash: string) =>
    (await models.PlatformAdmin.updateOne({ _id: id, recovery_code_hashes: codeHash }, { $pull: { recovery_code_hashes: codeHash } })).modifiedCount === 1,
};

export const auditLogs = {
  record: async (e: Omit<AuditEntry, "id" | "created_at">, tx?: Tx) => { await (models.AuditLog as Model<Doc>).create([e], { session: tx }); },
  forStore: async (storeId: string, page: Page) => {
    const [items, total] = await Promise.all([
      models.AuditLog.find({ store_id: storeId }).sort({ created_at: -1 }).skip((page.page - 1) * page.limit).limit(page.limit).lean(),
      models.AuditLog.countDocuments({ store_id: storeId }),
    ]);
    return { items: items.map((d: Doc) => out<AuditEntry>(d)), total };
  },
  /** Everything platform admins did, across stores and platform-wide settings. */
  byAdmins: async (page: Page) => {
    const filter = { actor_type: 'admin' };
    const [items, total] = await Promise.all([
      models.AuditLog.find(filter).sort({ created_at: -1 }).skip((page.page - 1) * page.limit).limit(page.limit).lean(),
      models.AuditLog.countDocuments(filter),
    ]);
    return { items: items.map((d: Doc) => out<AuditEntry>(d)), total };
  },
};

export const adminSessions = {
  insert: (doc: Partial<AdminSession>) => models.AdminSession.create(doc),
  consume: async (tokenHash: string) => out<AdminSession>(await models.AdminSession.findOneAndUpdate(
    { token_hash: tokenHash, revoked_at: null, expires_at: { $gt: new Date() } }, { $set: { revoked_at: new Date() } }, { returnDocument: 'before' },
  ).lean()),
  byHash: async (tokenHash: string) => out<AdminSession>(await models.AdminSession.findOne({ token_hash: tokenHash }).lean()),
  revokeAll: (adminId: string) => models.AdminSession.updateMany({ admin_id: adminId, revoked_at: null }, { $set: { revoked_at: new Date() } }),
};

export const supportRequests = {
  insert: async (doc: Partial<SupportRequest>) => out<SupportRequest>(await models.SupportRequest.create(doc)),
  forStore: async (storeId: string) => (await models.SupportRequest.find({ store_id: storeId }).sort({ created_at: -1 }).limit(50).lean()).map((d: Doc) => out<SupportRequest>(d)),
  list: async (status: 'open' | 'closed' | undefined, page: Page) => {
    const filter: Record<string, unknown> = status ? { status } : {};
    const [items, total] = await Promise.all([
      models.SupportRequest.find(filter).sort({ created_at: -1 }).skip((page.page - 1) * page.limit).limit(page.limit).lean(),
      models.SupportRequest.countDocuments(filter),
    ]);
    return { items: items.map((d: Doc) => out<SupportRequest>(d)), total };
  },
  setStatus: async (id: string, status: 'open' | 'closed') => out<SupportRequest>(await models.SupportRequest.findOneAndUpdate({ _id: id }, { $set: { status } }, { returnDocument: 'after' }).lean()),
  countOpen: () => models.SupportRequest.countDocuments({ status: 'open' }),
};

export const themeTemplates = {
  all: async () => (await models.ThemeTemplate.find().sort({ sort: 1, created_at: 1 }).lean()).map((d: Doc) => out<ThemeTemplate>(d)),
  count: () => models.ThemeTemplate.countDocuments(),
  insertMany: (docs: (ThemeInput & { sort: number })[]) => models.ThemeTemplate.insertMany(docs),
  insert: async (doc: ThemeInput & { sort?: number }) => out<ThemeTemplate>(await models.ThemeTemplate.create(doc)),
  update: async (id: string, set: Partial<ThemeInput>) => out<ThemeTemplate>(await models.ThemeTemplate.findOneAndUpdate({ _id: id }, { $set: set }, { returnDocument: 'after' }).lean()),
  delete: async (id: string) => (await models.ThemeTemplate.deleteOne({ _id: id })).deletedCount === 1,
};

class SupplierRepo extends TenantRepo<Supplier> {
  all() { return this.findMany({}, { sort: { name: 1 } }); }
}

class PurchaseOrderRepo extends TenantRepo<PurchaseOrder> {
  async list(f: { status?: string; supplier_id?: string }, page: Page) {
    const filter = Object.fromEntries(Object.entries(f).filter(([, v]) => v));
    const [items, total] = await Promise.all([this.findMany(filter, { page }), this.count(filter)]);
    return { items, total };
  }
  /** Status change only from the expected current status; null if someone else changed it first. */
  /** Claims the PO for a receipt: concurrent receipts on the same PO write-conflict and run one after the other. */
  lockForReceiving(id: string, tx: Tx) {
    return this.m.findOneAndUpdate(this.s({ _id: id, status: { $in: ['ordered', 'partially_received'] } }), { $set: { updated_at: new Date() } }, { returnDocument: 'after', session: tx }).lean().then((d) => out<PurchaseOrder>(d));
  }
  setStatus(id: string, from: string[], status: string, tx?: Tx) {
    return this.m.findOneAndUpdate(this.s({ _id: id, status: { $in: from } }), { $set: { status } }, { returnDocument: 'after', session: tx }).lean().then((d) => out<PurchaseOrder>(d));
  }
}

class PurchaseOrderItemRepo extends TenantRepo<PurchaseOrderItem> {
  forOrder(poId: string, tx?: Tx) { return this.findMany({ purchase_order_id: poId }, { sort: { created_at: 1 } }, tx); }
  async insertMany(docs: Partial<PurchaseOrderItem>[], tx?: Tx) {
    await this.m.insertMany(docs.map((d) => ({ ...d, store_id: this.storeId })), { session: tx });
  }
  /** quantity_received += qty, refused (null) if that would exceed what was ordered. */
  receive(itemId: string, poId: string, qty: number, tx: Tx) {
    return this.m.findOneAndUpdate(
      this.s({ _id: itemId, purchase_order_id: poId, $expr: { $lte: [{ $add: ['$quantity_received', qty] }, '$quantity_ordered'] } }),
      { $inc: { quantity_received: qty } }, { returnDocument: 'after', session: tx },
    ).lean().then((d) => out<PurchaseOrderItem>(d));
  }
}

class CustomerRepo extends TenantRepo<Customer> {
  async list(search: string | undefined, page: Page) {
    const re = search && { $regex: escapeRegex(search), $options: 'i' };
    const filter = re ? { $or: [{ name: re }, { phone: re }, { email: re }] } : {};
    const [items, total] = await Promise.all([this.findMany(filter, { page }), this.count(filter)]);
    return { items, total };
  }
  byPhone(phone: string, tx?: Tx) { return this.findOne({ phone }, tx); }
  byEmail(email: string) { return this.findOne({ email }); }
  /** For login only: the one read that includes the password hash. */
  async withPassword(email: string) { return out<Customer>(await this.m.findOne(this.s({ email })).select('+password_hash').lean()); }
  /** Claims a live reset (or set-password) token once, setting the password in the same update. */
  async consumeReset(tokenHash: string, passwordHash: string) {
    return out<Customer>(await this.m.findOneAndUpdate(
      this.s({ reset_token_hash: tokenHash, reset_expires_at: { $gt: new Date() } }),
      { $set: { password_hash: passwordHash }, $unset: { reset_token_hash: 1, reset_expires_at: 1 } },
      { returnDocument: 'after' },
    ).lean());
  }
  /** Uses this year's birthday code; false if it was already used. */
  async claimBirthday(id: string, year: number, tx?: Tx) {
    return (await this.m.updateOne(this.s({ _id: id, birthday_used_year: { $ne: year } }), { $set: { birthday_used_year: year } }, { session: tx })).modifiedCount === 1;
  }
  /** Saves a product to the wishlist; false when the list is full (saving one already there is fine). */
  async addToWishlist(id: string, productId: string, max: number) {
    const r = await this.m.updateOne(this.s({ _id: id, $or: [{ wishlist: productId }, { [`wishlist.${max - 1}`]: { $exists: false } }] }), { $addToSet: { wishlist: productId } });
    return r.matchedCount === 1;
  }
  removeFromWishlist(id: string, productId: string) {
    return this.m.updateOne(this.s({ _id: id }), { $pull: { wishlist: productId } });
  }
  /** A cancelled birthday order gives the code back. */
  releaseBirthday(id: string, tx?: Tx) {
    return this.m.updateOne(this.s({ _id: id }), { $unset: { birthday_used_year: 1 } }, { session: tx });
  }
}

class OrderRepo extends TenantRepo<Order> {
  async list(f: { status?: string; customer_id?: string; channel?: string; search?: number }, page: Page) {
    const filter: Record<string, unknown> = Object.fromEntries(Object.entries(f).filter(([k, v]) => v !== undefined && k !== 'search'));
    if (f.search !== undefined) filter.number = f.search;
    const [items, total] = await Promise.all([this.findMany(filter, { page }), this.count(filter)]);
    return { items, total };
  }
  byIdempotencyKey(key: string) { return this.findOne({ idempotency_key: key }); }
  setPaymentRef(id: string, ref: string) {
    return this.m.findOneAndUpdate(this.s({ _id: id, status: 'pending_payment' }), { $set: { payment_ref: ref } }, { returnDocument: 'after' }).lean().then((d) => out<Order>(d));
  }
  /** Status change only from an allowed current status, so a cancel/refund (and its restock) happens once. */
  transition(id: string, from: OrderStatus[], to: OrderStatus, userId: string, tx: Tx) {
    return this.m.findOneAndUpdate(
      this.s({ _id: id, status: { $in: from } }),
      { $set: { status: to }, $push: { history: { status: to, at: new Date(), user_id: userId } } },
      { returnDocument: 'after', session: tx },
    ).lean().then((d) => out<Order>(d));
  }
  async customerTotals(customerId: string) {
    const [r] = await this.m.aggregate([
      { $match: { store_id: this.storeId, customer_id: customerId, status: { $nin: ['cancelled', 'refunded'] } } },
      { $group: { _id: null, orders: { $sum: 1 }, spent: { $sum: '$total' }, last_order_at: { $max: '$created_at' } } },
    ]);
    return { orders: r?.orders ?? 0, spent: r?.spent ?? 0, last_order_at: r?.last_order_at ?? null };
  }
}

export type ReportPeriod = 'day' | 'week' | 'month';
class OrderItemRepo extends TenantRepo<OrderItem> {
  forOrders(orderIds: string[], tx?: Tx) { return this.findMany({ order_id: { $in: orderIds } }, { sort: { created_at: 1 } }, tx); }
  async insertMany(docs: Partial<OrderItem>[], tx?: Tx) {
    await this.m.insertMany(docs.map((d) => ({ ...d, store_id: this.storeId })), { session: tx });
  }
  voidForOrder(orderId: string, tx: Tx) { return this.m.updateMany(this.s({ order_id: orderId }), { $set: { voided: true } }, { session: tx }); }
  /** An unpaid order's items start voided; payment makes them count as sales. */
  unvoidForOrder(orderId: string, tx: Tx) { return this.m.updateMany(this.s({ order_id: orderId }), { $set: { voided: false } }, { session: tx }); }
  private range(from: Date, to: Date) { return { store_id: this.storeId, voided: false, created_at: { $gte: from, $lt: to } }; }
  /** Revenue, cost, profit and order count per day/week/month, bucketed in the store's time zone. */
  async salesByPeriod(from: Date, to: Date, unit: ReportPeriod, timezone: string) {
    const rows = await this.m.aggregate([
      { $match: this.range(from, to) },
      { $group: {
        _id: { $dateTrunc: { date: '$created_at', unit, timezone, startOfWeek: 'sunday' } },
        revenue: { $sum: '$line_total' }, cost: { $sum: { $multiply: ['$unit_cost', '$quantity'] } },
        units: { $sum: '$quantity' }, orders: { $addToSet: '$order_id' },
      } },
      { $sort: { _id: 1 } },
    ]);
    return rows.map((r: Doc) => ({ period_start: r._id as Date, revenue: r.revenue, cost: r.cost, profit: r.revenue - r.cost, units: r.units, orders: r.orders.length }));
  }
  async bestSellers(from: Date, to: Date, limit: number) {
    const rows = await this.m.aggregate([
      { $match: this.range(from, to) },
      { $group: { _id: '$variant_id', name: { $last: '$name' }, sku: { $last: '$sku' }, units: { $sum: '$quantity' }, revenue: { $sum: '$line_total' },
        cost: { $sum: { $multiply: ['$unit_cost', '$quantity'] } } } },
      { $sort: { units: -1, revenue: -1 } },
      { $limit: limit },
    ]);
    return rows.map((r: Doc) => ({ variant_id: r._id, name: r.name, sku: r.sku, units: r.units, revenue: r.revenue, profit: r.revenue - r.cost }));
  }
}

class CounterRepo extends TenantRepo<{ id: string; name: string; seq: number }> {
  /** Next number in a per-store sequence (order #, PO #). Atomic; inside a transaction it rolls back with it. */
  async next(name: string, tx?: Tx): Promise<number> {
    const d = await this.m.findOneAndUpdate(this.s({ name }), { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after', session: tx }).lean();
    return (d as Doc).seq;
  }
}

class JobRepo extends TenantRepo<Job> {
  recent(limit: number) { return this.m.find(this.s({})).select('-input -output').sort({ created_at: -1 }).limit(limit).lean().then((r: Doc[]) => r.map((d) => out<Job>(d))); }
}

export function repos(storeId: string) {
  return {
    users: new UserRepo(models.User, storeId),
    sessions: new SessionRepo(models.Session, storeId),
    products: new ProductRepo(models.Product, storeId),
    variants: new VariantRepo(models.Variant, storeId),
    movements: new MovementRepo(models.StockMovement, storeId),
    themes: new ThemeRepo(models.Theme, storeId),
    suppliers: new SupplierRepo(models.Supplier, storeId),
    purchaseOrders: new PurchaseOrderRepo(models.PurchaseOrder, storeId),
    purchaseOrderItems: new PurchaseOrderItemRepo(models.PurchaseOrderItem, storeId),
    customers: new CustomerRepo(models.Customer, storeId),
    orders: new OrderRepo(models.Order, storeId),
    orderItems: new OrderItemRepo(models.OrderItem, storeId),
    counters: new CounterRepo(models.Counter, storeId),
    jobs: new JobRepo(models.Job, storeId),
  };
}
export type Repos = ReturnType<typeof repos>;
