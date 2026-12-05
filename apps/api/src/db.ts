// Data-access layer. Everything Mongo/Mongoose-specific lives in this file: routes only see the repositories
// and plain objects with an `id`. Moving to MySQL means re-implementing this file, not the routes.
import mongoose, { Schema, type ClientSession, type Model } from 'mongoose';
import { v7 as uuidv7 } from 'uuid';
import { COLOR_KEYS, EFFECTS, FONTS, STOCK_REASONS, type ThemeInput } from '@platform/shared';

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

export const models = {
  Store: mongoose.model('Store', storeSchema, 'stores'),
  User: mongoose.model('User', userSchema, 'users'),
  Session: mongoose.model('Session', sessionSchema, 'sessions'),
  Product: mongoose.model('Product', productSchema, 'products'),
  Variant: mongoose.model('Variant', variantSchema, 'variants'),
  StockMovement: mongoose.model('StockMovement', movementSchema, 'stock_movements'),
  Theme: mongoose.model('Theme', themeSchema, 'themes'),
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
  async update(id: string, set: Partial<T>, tx?: Tx) {
    return out<T>(await this.m.findOneAndUpdate(this.s({ _id: id }), { $set: set }, { returnDocument: 'after', session: tx }).lean());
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

export function repos(storeId: string) {
  return {
    users: new UserRepo(models.User, storeId),
    sessions: new SessionRepo(models.Session, storeId),
    products: new ProductRepo(models.Product, storeId),
    variants: new VariantRepo(models.Variant, storeId),
    movements: new MovementRepo(models.StockMovement, storeId),
    themes: new ThemeRepo(models.Theme, storeId),
  };
}
export type Repos = ReturnType<typeof repos>;
