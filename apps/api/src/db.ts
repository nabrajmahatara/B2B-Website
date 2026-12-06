// Data-access layer. Everything Mongo/Mongoose-specific lives in this file: routes only see the repositories
// and plain objects with an `id`. Moving to MySQL means re-implementing this file, not the routes.
import mongoose, { Schema, type ClientSession, type Model } from 'mongoose';
import { v7 as uuidv7 } from 'uuid';
import { COLOR_KEYS, EFFECTS, FONTS, ORDER_STATUSES, PAYMENT_METHODS, PO_STATUSES, STOCK_REASONS, type OrderStatus, type ThemeInput } from '@platform/shared';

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
}, schemaOpts);

const userSchema = tenantScoped(new Schema({
  _id: id,
  email: req(String),
  name: req(String),
  password_hash: req(String),
  role: { type: String, enum: ROLES, required: true },
  status: { type: String, enum: ['active', 'disabled'], default: 'active' },
}, schemaOpts)).index({ store_id: 1, email: 1 }, { unique: true });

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
}, schemaOpts))
  .index({ store_id: 1, phone: 1 }, { unique: true, partialFilterExpression: { phone: { $type: 'string' } } })
  .index({ store_id: 1, email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } } })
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
  total: { type: Number, required: true, min: 0 },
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
  voided: { type: Boolean, default: false },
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
};

export async function connect(url: string) {
  await mongoose.connect(url);
  await Promise.all(Object.values(models).map((m) => (m as unknown as Model<unknown>).init())); // create collections + indexes
}
export const disconnect = () => mongoose.disconnect();
export const ping = () => mongoose.connection.db!.admin().ping();

// ---------- Transactions ----------
export type Tx = ClientSession;
/** Runs fn in a transaction, retrying on transient write conflicts. fn must not have side effects outside the DB. */
export const transaction = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => mongoose.connection.transaction(fn);

// ---------- Entity types (what the rest of the app sees) ----------
type Stamps = { id: string; created_at: Date; updated_at: Date };
export type Store = Stamps & {
  name: string; subdomain: string; business_type: string; status: (typeof STORE_STATUSES)[number]; trial_ends_at: Date;
  timezone: string; currency: string; default_locale: 'en' | 'ne'; theme_mode: 'manual' | 'automatic';
  active_theme_id: string; theme_version: number; about: string; contact: { email: string; phone: string; address: string };
};
export type Role = (typeof ROLES)[number];
export type User = Stamps & { store_id: string; email: string; name: string; password_hash: string; role: Role; status: 'active' | 'disabled' };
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
export type Customer = Stamps & { store_id: string; name: string; phone?: string; email?: string; date_of_birth?: string; notes: string };
export type Order = Stamps & {
  store_id: string; number: number; channel: 'web' | 'pos'; status: OrderStatus; customer_id?: string;
  contact?: { name?: string; phone?: string; email?: string; address?: string }; payment_method: string; total: number; notes: string;
  created_by?: string; idempotency_key?: string; history: { status: string; at: Date; user_id?: string }[];
};
export type OrderItem = Stamps & {
  store_id: string; order_id: string; variant_id: string; product_id: string; name: string; sku: string;
  quantity: number; unit_price: number; unit_cost: number; line_total: number; voided: boolean;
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
  async insertMany(docs: (ThemeInput & { id?: string })[], tx?: Tx) {
    await this.m.insertMany(docs.map(({ id: _id, ...d }) => ({ ...d, ...(_id ? { _id } : {}), store_id: this.storeId })), { session: tx });
  }
  async delete(id: string, tx?: Tx) { return (await this.m.deleteOne(this.s({ _id: id }), { session: tx })).deletedCount === 1; }
}

/** Platform-level: stores are the tenants themselves, so this one is not tenant-scoped. */
export const stores = {
  byId: async (id: string) => out<Store>(await models.Store.findById(id).lean()),
  bySubdomain: async (subdomain: string) => out<Store>(await models.Store.findOne({ subdomain }).lean()),
  insert: async (doc: Partial<Store>, tx?: Tx) => {
    const { id: _id, ...rest } = doc;
    const [d] = await models.Store.create([{ ...rest, _id }], { session: tx });
    return out<Store>(d);
  },
  update: async (id: string, set: Partial<Store>, tx?: Tx) =>
    out<Store>(await models.Store.findOneAndUpdate({ _id: id }, { $set: set, $inc: { theme_version: 1 } }, { returnDocument: 'after', session: tx }).lean()),
  /**
   * Bumps theme_version only if themeId is not the selected theme. Called inside the delete transaction:
   * it write-conflicts with a concurrent activation, so the selected theme can never be deleted.
   */
  lockForThemeDelete: async (id: string, themeId: string, tx: Tx) =>
    (await models.Store.updateOne({ _id: id, active_theme_id: { $ne: themeId } }, { $inc: { theme_version: 1 } }, { session: tx })).modifiedCount === 1,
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
}

class OrderRepo extends TenantRepo<Order> {
  async list(f: { status?: string; customer_id?: string; channel?: string; search?: number }, page: Page) {
    const filter: Record<string, unknown> = Object.fromEntries(Object.entries(f).filter(([k, v]) => v !== undefined && k !== 'search'));
    if (f.search !== undefined) filter.number = f.search;
    const [items, total] = await Promise.all([this.findMany(filter, { page }), this.count(filter)]);
    return { items, total };
  }
  byIdempotencyKey(key: string) { return this.findOne({ idempotency_key: key }); }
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
