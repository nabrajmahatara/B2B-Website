import { z } from 'zod';

// ---------- Subdomains ----------
export const RESERVED_SUBDOMAINS = ['www', 'admin', 'app', 'api', 'mail', 'support', 'billing', 'static', 'assets', 'cdn', 'status'];

export const subdomainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9-]{1,30})[a-z0-9]$/, '3–32 characters: lowercase letters, numbers and hyphens, not starting or ending with a hyphen')
  .refine((s) => !RESERVED_SUBDOMAINS.includes(s), 'This name is reserved');

/** "demo.example.com" + root "example.com" -> "demo". Root domain itself or foreign hosts -> null. */
export function subdomainFromHost(hostname: string, rootDomain: string): string | null {
  const host = hostname.toLowerCase().replace(/:\d+$/, '');
  const suffix = '.' + rootDomain.toLowerCase();
  if (!host.endsWith(suffix)) return null;
  const sub = host.slice(0, -suffix.length);
  return sub && !sub.includes('.') ? sub : null;
}

// ---------- Money (integer minor units) ----------
/** "12.5" -> 1250. Returns null for anything that is not a non-negative amount with at most 2 decimals. */
export function parseMoney(input: string): number | null {
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}
export function formatMoney(minor: number, currency = 'NPR'): string {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(minor / 100);
}

// ---------- Themes ----------
export const FONTS = ['Inter', 'Poppins', 'Mukta', 'Martel', 'Noto Sans Devanagari', 'Playfair Display', 'Lora', 'Merriweather', 'Roboto Slab', 'Fraunces'] as const;
export const EFFECTS = ['none', 'confetti', 'snow', 'petals', 'leaves'] as const;
export const COLOR_KEYS = [
  'background', 'card', 'text', 'soft_text', 'accent', 'on_accent', 'border',
  'header_bg', 'header_text', 'footer_bg', 'footer_text',
] as const;
export type ColorKey = (typeof COLOR_KEYS)[number];

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a 6-digit hex colour like #1a2b3c');
const monthDay = z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Use MM-DD');
const text = (max: number, min = 0) => z.string().trim().min(min).max(max);

// Every theme value is constrained (hex colours, allow-listed fonts, enum effects, plain text),
// so a saved theme can never carry CSS or script into the storefront.
export const themeInputSchema = z.object({
  name: text(60, 1),
  text: z.object({ banner: text(140), headline: text(120), subtext: text(300), button: text(40, 1) }),
  colors: z.object(Object.fromEntries(COLOR_KEYS.map((k) => [k, hex])) as Record<ColorKey, typeof hex>),
  fonts: z.object({ heading: z.enum(FONTS), body: z.enum(FONTS) }),
  radius: z.number().int().min(0).max(32),
  effect: z.enum(EFFECTS),
  schedule: z.object({ start: monthDay, end: monthDay }).nullable(),
});
export type ThemeInput = z.infer<typeof themeInputSchema>;
export type Theme = ThemeInput & { id: string; store_id: string; created_at: string; updated_at: string };

const DAYS_BEFORE = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
const ordinal = (md: string) => DAYS_BEFORE[Number(md.slice(0, 2)) - 1] + Number(md.slice(3, 5));
export function inSchedule(today: string, s: { start: string; end: string }): boolean {
  return s.start <= s.end ? today >= s.start && today <= s.end : today >= s.start || today <= s.end; // wraps over New Year
}
const scheduleLength = (s: { start: string; end: string }) =>
  s.start <= s.end ? ordinal(s.end) - ordinal(s.start) : 365 - ordinal(s.start) + ordinal(s.end);

/** Today's "MM-DD" in a given IANA time zone. */
export function monthDayIn(timeZone: string, date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, month: '2-digit', day: '2-digit' }).formatToParts(date);
  return `${parts.find((p) => p.type === 'month')!.value}-${parts.find((p) => p.type === 'day')!.value}`;
}

/**
 * Which theme is live. Manual mode: the selected theme. Automatic mode: the scheduled theme covering today
 * (the shortest window wins, so Tihar beats Autumn), otherwise the selected theme comes back.
 */
export function resolveLiveTheme<T extends { id: string; schedule: ThemeInput['schedule'] }>(
  themes: T[],
  store: { theme_mode: 'manual' | 'automatic'; active_theme_id: string },
  today: string,
): T | undefined {
  const selected = themes.find((t) => t.id === store.active_theme_id) ?? themes[0];
  if (store.theme_mode === 'manual') return selected;
  const scheduled = themes
    .filter((t) => t.schedule && inSchedule(today, t.schedule))
    .sort((a, b) => scheduleLength(a.schedule!) - scheduleLength(b.schedule!));
  return scheduled[0] ?? selected;
}

export function themeToCssVars(t: Pick<ThemeInput, 'colors' | 'fonts' | 'radius'>): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const k of COLOR_KEYS) vars[`--t-${k.replace('_', '-')}`] = t.colors[k];
  vars['--t-font-heading'] = `"${t.fonts.heading}", system-ui, sans-serif`;
  vars['--t-font-body'] = `"${t.fonts.body}", system-ui, sans-serif`;
  vars['--t-radius'] = `${t.radius}px`;
  return vars;
}
export function googleFontsHref(t: Pick<ThemeInput, 'fonts'>): string {
  const fams = [...new Set([t.fonts.heading, t.fonts.body])].map((f) => `family=${f.replace(/ /g, '+')}:wght@400;600;700`);
  return `https://fonts.googleapis.com/css2?${fams.join('&')}&display=swap`;
}

// WCAG 2 contrast ratio between two hex colours (1–21).
export function contrastRatio(a: string, b: string): number {
  const lum = (h: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(h.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
/** Text/background pairs a visitor actually reads; anything under 4.5:1 gets a warning. */
export const CONTRAST_PAIRS: [ColorKey, ColorKey, string][] = [
  ['text', 'background', 'Main text on page background'],
  ['soft_text', 'background', 'Soft text on page background'],
  ['text', 'card', 'Main text on cards'],
  ['on_accent', 'accent', 'Button text on buttons'],
  ['header_text', 'header_bg', 'Header text'],
  ['footer_text', 'footer_bg', 'Footer text'],
];
export function contrastWarnings(colors: ThemeInput['colors']): string[] {
  return CONTRAST_PAIRS.filter(([fg, bg]) => contrastRatio(colors[fg], colors[bg]) < 4.5).map(
    ([fg, bg, label]) => `${label} is hard to read (${contrastRatio(colors[fg], colors[bg]).toFixed(1)}:1, aim for 4.5:1)`,
  );
}

type Palette = Record<ColorKey, string>;
const palette = (p: Partial<Palette> & Pick<Palette, 'background' | 'text' | 'accent'>): Palette => ({
  card: '#ffffff', soft_text: '#5b5b66', on_accent: '#ffffff', border: '#e4e4e7',
  header_bg: p.background, header_text: p.text, footer_bg: p.text, footer_text: p.background, ...p,
});
const starter = (name: string, colors: Palette, t: Partial<ThemeInput> & Pick<ThemeInput, 'text'>): ThemeInput => ({
  name, colors, fonts: { heading: 'Poppins', body: 'Inter' }, radius: 10, effect: 'none', schedule: null, ...t,
});

/**
 * Two colours that get along and one that pops, used on buttons only. Offered in the theme editor
 * ("Start from a palette"). Not seeded into new stores, so they stay within the plan's theme limit.
 */
export function paletteThemes(storeName: string): ThemeInput[] {
  const text = { headline: storeName, subtext: 'Quality products, friendly service.', banner: '', button: 'Shop now' };
  return [
    starter('Cream and orange', palette({ background: '#f6f0e4', card: '#fffaf1', text: '#1b1814', soft_text: '#5e564b', accent: '#c2410c', border: '#e2d8c6' }),
      { text, fonts: { heading: 'Fraunces', body: 'Mukta' }, radius: 6 }),
    starter('Navy and pink', palette({ background: '#ffffff', text: '#14213d', soft_text: '#4a5570', accent: '#be185d', border: '#dfe3ec', header_bg: '#14213d', header_text: '#ffffff' }),
      { text, fonts: { heading: 'Poppins', body: 'Inter' }, radius: 12 }),
    starter('Sand and blue', palette({ background: '#ece4d4', card: '#f7f2e8', text: '#2b2b2b', soft_text: '#5c5850', accent: '#1d4ed8', border: '#d6cbb5', header_bg: '#2b2b2b', header_text: '#ece4d4' }),
      { text, fonts: { heading: 'Roboto Slab', body: 'Mukta' }, radius: 2 }),
  ];
}

/** Every new store gets these. Dashain/Tihar follow the lunar calendar, so they ship unscheduled. */
export function starterThemes(storeName: string): ThemeInput[] {
  const welcome = { headline: storeName, subtext: 'Quality products, friendly service.', banner: '', button: 'Shop now' };
  return [
    // Martel and Mukta both carry Devanagari, so the Nepali storefront keeps one typeface instead of falling back.
    starter('Default', palette({ background: '#fbfbf9', text: '#1d1f1c', soft_text: '#5a5d57', accent: '#8e1b2c', border: '#e2e1dc', footer_text: '#f1f0ec' }),
      { text: welcome, fonts: { heading: 'Martel', body: 'Mukta' }, radius: 4 }),
    starter('Birthday', palette({ background: '#fff7fb', text: '#2a1630', accent: '#c026d3' }), {
      text: { ...welcome, banner: "It's our birthday! Thank you for celebrating with us.", headline: 'Celebrate with us' }, effect: 'confetti' }),
    starter('Christmas', palette({ background: '#fbf8f3', text: '#1f2a1f', accent: '#b91c1c', header_bg: '#14532d', header_text: '#ffffff' }), {
      text: { ...welcome, banner: 'Merry Christmas! Festive picks inside.', headline: 'Season’s greetings' }, effect: 'snow', schedule: { start: '12-20', end: '12-26' } }),
    starter('Winter', palette({ background: '#f4f7fb', text: '#14213d', accent: '#1d4ed8' }), {
      text: { ...welcome, banner: 'Warm up with our winter collection.' }, effect: 'snow', schedule: { start: '12-01', end: '02-28' } }),
    starter('Spring', palette({ background: '#f7fbf4', text: '#1d2b1a', accent: '#15803d' }), {
      text: { ...welcome, banner: 'Fresh arrivals for spring.' }, effect: 'petals', schedule: { start: '03-01', end: '05-31' } }),
    starter('Summer', palette({ background: '#fffaf0', text: '#2b1d0e', accent: '#c2410c' }), {
      text: { ...welcome, banner: 'Summer deals are here.' }, schedule: { start: '06-01', end: '08-31' } }),
    starter('Autumn', palette({ background: '#fbf6f0', text: '#2d1a0f', accent: '#9a3412' }), {
      text: { ...welcome, banner: 'Cosy autumn favourites.' }, effect: 'leaves', schedule: { start: '09-01', end: '11-30' } }),
    starter('Dashain', palette({ background: '#fff8ef', text: '#2b1405', accent: '#b45309', header_bg: '#7c2d12', header_text: '#fff7ed' }), {
      text: { ...welcome, banner: 'Happy Dashain! Festival offers inside.', headline: 'Dashain offers' }, fonts: { heading: 'Mukta', body: 'Mukta' } }),
    starter('Tihar', palette({ background: '#fffbeb', text: '#27170a', accent: '#c2410c', header_bg: '#451a03', header_text: '#fef3c7' }), {
      text: { ...welcome, banner: 'Happy Tihar! Light up your home.', headline: 'Festival of lights' }, effect: 'confetti', fonts: { heading: 'Mukta', body: 'Mukta' } }),
  ];
}

// ---------- Inventory ----------
export const STOCK_REASONS = ['initial', 'received', 'sold', 'damaged', 'returned', 'recount', 'correction'] as const;
export const ADJUST_REASONS = ['received', 'damaged', 'returned', 'recount', 'correction'] as const;

const money = z.number().int().min(0).max(1e11);
export const variantInputSchema = z.object({
  sku: text(64, 1),
  barcode: text(64).optional().transform((v) => v || undefined),
  size: text(40).optional(),
  color: text(40).optional(),
  cost_price: money,
  selling_price: money,
  low_stock_level: z.number().int().min(0).max(1e6).default(5),
});
/** A web image address, or one of this platform's own uploads (POST /uploads). */
export const imageUrl = z.union([z.url({ protocol: /^https?$/ }), z.string().regex(/^\/uploads\/stores\/[\w-]+\/[\w-]+\.webp$/)]);

export const productInputSchema = z.object({
  name: text(160, 1),
  description: text(5000).default(''),
  category: text(80).default(''),
  // A web address, or a path to an image uploaded to this platform's own disk storage.
  images: z.array(imageUrl).max(8).default([]),
  online: z.boolean().default(true),
});
export const createProductSchema = productInputSchema.extend({
  variants: z.array(variantInputSchema.extend({ quantity: z.number().int().min(0).max(1e7).default(0) })).min(1).max(50),
});
export const stockAdjustmentSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('delta'), amount: z.number().int().refine((n) => n !== 0, 'Cannot be 0'), reason: z.enum(ADJUST_REASONS), note: text(300).default('') }),
  z.object({ type: z.literal('set'), amount: z.number().int().min(0), reason: z.literal('recount'), note: text(300).default('') }),
]);

// ---------- Signup ----------
export const BUSINESS_TYPES = ['clothing', 'grocery', 'electronics', 'beauty', 'books', 'hardware', 'gifts', 'cafe', 'other'] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

/**
 * How the storefront lays out products. Separate from the theme (colours, fonts): the theme is the look, the layout is
 * how people shop. gallery: photo-led, option chips (clothing). shelf: dense quick-add list (grocery). catalogue: rows
 * with details and a spec table (electronics, books). menu: one page of sections with notes per item (cafe).
 */
export const STOREFRONT_LAYOUTS = ['gallery', 'shelf', 'catalogue', 'menu'] as const;
export type StorefrontLayout = (typeof STOREFRONT_LAYOUTS)[number];
const LAYOUT_FOR: Record<BusinessType, StorefrontLayout> = {
  clothing: 'gallery', beauty: 'gallery', gifts: 'gallery', other: 'gallery',
  grocery: 'shelf', hardware: 'shelf', electronics: 'catalogue', books: 'catalogue', cafe: 'menu',
};
/** The store's chosen layout, or the one that suits its business type. */
export const layoutFor = (s: { business_type: string; storefront_layout?: string | null }): StorefrontLayout =>
  (STOREFRONT_LAYOUTS as readonly string[]).includes(s.storefront_layout ?? '') ? s.storefront_layout as StorefrontLayout : LAYOUT_FOR[s.business_type as BusinessType] ?? 'gallery';

/** How a website order reaches the customer. Each store offers one or more. */
export const ORDER_TYPES = ['delivery', 'takeaway', 'dine_in'] as const;
export type OrderType = (typeof ORDER_TYPES)[number];
export const defaultOrderTypes = (businessType: string): OrderType[] => (businessType === 'cafe' ? ['takeaway'] : ['delivery']);
export const signupSchema = z.object({
  store_name: text(80, 2),
  owner_name: text(80, 1),
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(10, 'Use at least 10 characters').max(200),
  subdomain: subdomainSchema,
  business_type: z.enum(BUSINESS_TYPES),
  plan_id: z.string().min(1).optional(), // omitted: the cheapest active plan
  interval: z.enum(['monthly', 'annual']).default('monthly'),
});

// ---------- CSV ----------
/** RFC 4180 parser: quoted fields, escaped quotes, commas/newlines inside quotes, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}
/** Leading = + - @ are prefixed with ' so spreadsheet apps don't run them as formulas. */
export function toCsv(rows: (string | number | boolean | null | undefined)[][]): string {
  const cell = (v: unknown) => {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
export const PRODUCT_CSV_COLUMNS = [
  'name', 'category', 'description', 'sku', 'barcode', 'size', 'color', 'cost_price', 'selling_price', 'quantity', 'low_stock_level', 'online', 'image_url',
] as const;

// ---------- Suppliers & purchasing ----------
export const supplierInputSchema = z.object({
  name: text(120, 1),
  contact_name: text(120).default(''),
  phone: text(40).default(''),
  email: z.union([z.literal(''), z.string().trim().toLowerCase().email()]).default(''),
  notes: text(2000).default(''),
});
export const PO_STATUSES = ['draft', 'ordered', 'partially_received', 'received', 'cancelled'] as const;
export const purchaseOrderInputSchema = z.object({
  supplier_id: z.string().min(1),
  notes: text(2000).default(''),
  items: z.array(z.object({ variant_id: z.string().min(1), quantity: z.number().int().min(1).max(1e6), unit_cost: money })).min(1).max(200),
});
export const receiveSchema = z.object({
  lines: z.array(z.object({ item_id: z.string().min(1), quantity: z.number().int().min(1).max(1e6) })).min(1).max(200),
});

// ---------- Customers ----------
export const customerInputSchema = z.object({
  name: text(120, 1),
  phone: text(40).default(''),
  email: z.union([z.literal(''), z.string().trim().toLowerCase().email()]).default(''),
  date_of_birth: z.union([z.literal(''), z.iso.date()]).default(''),
  notes: text(2000).default(''),
});

// ---------- Orders ----------
// pending_payment: an online or bank-transfer order holding stock until its payment is confirmed. Cash on delivery starts at new.
export const ORDER_STATUSES = ['pending_payment', 'new', 'paid', 'packed', 'delivered', 'cancelled', 'refunded'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
/** Forward-only. Cancelled and refunded put the stock back. */
export const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending_payment: ['paid', 'cancelled'],
  new: ['paid', 'cancelled'],
  paid: ['packed', 'delivered', 'refunded'],
  packed: ['delivered', 'refunded'],
  delivered: ['refunded'],
  cancelled: [],
  refunded: [],
};
export const PAYMENT_METHODS = ['cash', 'card', 'esewa', 'khalti', 'bank_transfer', 'cod'] as const;
const orderLines = z.array(z.object({ variant_id: z.string().min(1), quantity: z.number().int().min(1).max(1000) })).min(1).max(100);
export const posOrderSchema = z.object({
  items: orderLines,
  customer_id: z.string().optional(),
  payment_method: z.enum(PAYMENT_METHODS).default('cash'),
  notes: text(500).default(''),
});
/** How a customer can pay on the website. Online ones are confirmed with the gateway; bank transfer by staff. */
export const CHECKOUT_METHODS = ['cod', 'esewa', 'khalti', 'bank_transfer'] as const;
export type CheckoutMethod = (typeof CHECKOUT_METHODS)[number];
export const webOrderSchema = z.object({
  items: z.array(z.object({ variant_id: z.string().min(1), quantity: z.number().int().min(1).max(20), note: text(140).default('') })).min(1).max(50),
  customer: z.object({ name: text(120, 1), phone: text(40, 6), email: z.union([z.literal(''), z.string().trim().toLowerCase().email()]).default(''), address: text(300).default('') }),
  order_type: z.enum(ORDER_TYPES).default('delivery'),
  table: text(20).default(''),
  payment_method: z.enum(CHECKOUT_METHODS).default('cod'),
  bank_reference: text(80).default(''), // bank transfer or scanned-QR payment: the reference the customer wrote
  paid_by_qr: z.boolean().default(false), // eSewa/Khalti paid by scanning the store's QR instead of the gateway page
  discount_code: z.string().trim().toUpperCase().max(20).default(''),
  notes: text(500).default(''),
}).superRefine((o, ctx) => {
  if (o.order_type === 'delivery' && o.customer.address.length < 5) ctx.addIssue({ code: 'custom', path: ['customer', 'address'], message: 'Enter the delivery address' });
  if (o.order_type === 'dine_in' && !o.table) ctx.addIssue({ code: 'custom', path: ['table'], message: 'Enter your table number' });
});

/** The store's own merchant or account QR, shown at checkout so customers can scan and pay; '' = none. */
const qrImage = z.union([z.literal(''), imageUrl]).default('');

// What a store offers at checkout. Secrets are write-only: the API stores them encrypted and never returns them.
export const checkoutSettingsSchema = z.object({
  cod: z.boolean(),
  esewa: z.object({ enabled: z.boolean(), product_code: text(60), secret_key: text(200).optional(), qr: qrImage }), // secret omitted = keep the saved one
  khalti: z.object({ enabled: z.boolean(), secret_key: text(200).optional(), qr: qrImage }),
  bank: z.object({ enabled: z.boolean(), bank_name: text(80), account_name: text(120), account_number: text(40), note: text(300).default(''), qr: qrImage }),
}).superRefine((c, ctx) => {
  if (c.bank.enabled && (!c.bank.bank_name || !c.bank.account_name || !c.bank.account_number)) ctx.addIssue({ code: 'custom', path: ['bank', 'account_number'], message: 'Enter the bank, account name and account number' });
});
export type CheckoutSettingsInput = z.infer<typeof checkoutSettingsSchema>;

// ---------- Customer accounts and the birthday offer ----------
const pastDate = z.union([z.literal(''), z.iso.date().refine((d) => d <= new Date().toISOString().slice(0, 10), 'Date of birth cannot be in the future')]);
export const customerSignupSchema = z.object({
  name: text(120, 1),
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(10, 'Use at least 10 characters').max(200),
  date_of_birth: pastDate.default(''),
});
/** A store's birthday offer: the code works only for a logged-in customer on their birthday (checked by the API). */
export const birthdayOfferSchema = z.object({
  enabled: z.boolean(),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{3,20}$/, 'Use 3 to 20 letters, numbers or dashes'),
  percent: z.number().int().min(1, 'At least 1%').max(50, 'At most 50%'),
});
export type BirthdayOffer = z.infer<typeof birthdayOfferSchema>;

/** Is today (in the store's time zone) the birthday for a YYYY-MM-DD date of birth? 29 Feb counts on 28 Feb in other years. */
export function isBirthday(dateOfBirth: string | undefined, timeZone: string, now = new Date()): boolean {
  if (!dateOfBirth) return false;
  const born = dateOfBirth.slice(5, 10);
  const today = monthDayIn(timeZone, now);
  if (born === today) return true;
  const year = Number(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric' }).format(now));
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return born === '02-29' && today === '02-28' && !leap;
}

/** The UTC instant of local midnight on `date` (YYYY-MM-DD) in an IANA time zone. */
export function startOfDayIn(date: string, timeZone: string): Date {
  const guess = new Date(`${date}T00:00:00Z`);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(guess).map((x) => [x.type, Number(x.value)]));
  const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - guess.getTime();
  return new Date(guess.getTime() - offset);
}

// ---------- Plans and billing ----------
export const FEATURES = ['purchasing', 'reports', 'custom_domain'] as const;
export type Feature = (typeof FEATURES)[number];
export const LIMIT_KEYS = ['products', 'staff', 'themes', 'storage_mb'] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];
export const BILLING_INTERVALS = ['monthly', 'annual'] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];
const limitValue = z.number().int().min(0).nullable(); // null = unlimited
export const planInputSchema = z.object({
  code: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{2,30}$/, 'Lowercase letters, numbers and hyphens'),
  name: text(60, 1),
  description: text(300).default(''),
  monthly_price: z.number().int().min(100, 'At least Rs 1'), // paisa
  annual_price: z.number().int().min(100, 'At least Rs 1'), // paisa, for the whole year (set lower than 12 x monthly for the discount)
  limits: z.object({ products: limitValue, staff: limitValue, themes: limitValue, storage_mb: limitValue }),
  features: z.array(z.enum(FEATURES)).max(FEATURES.length).default([]),
  status: z.enum(['active', 'archived']).default('active'),
  sort: z.number().int().min(0).max(1000).default(0),
});
export type PlanInput = z.infer<typeof planInputSchema>;
export type Plan = PlanInput & { id: string; created_at: string; updated_at: string };

/** The same moment `n` months later, clamped to the month's last day (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(d: Date, n: number): Date {
  const r = new Date(d);
  const day = r.getUTCDate();
  r.setUTCDate(1);
  r.setUTCMonth(r.getUTCMonth() + n);
  r.setUTCDate(Math.min(day, new Date(Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, 0)).getUTCDate()));
  return r;
}
export const addInterval = (d: Date, interval: BillingInterval) => addMonths(d, interval === 'annual' ? 12 : 1);
export const planPrice = (p: Pick<PlanInput, 'monthly_price' | 'annual_price'>, interval: BillingInterval) => (interval === 'annual' ? p.annual_price : p.monthly_price);

export const staffInviteSchema = z.object({
  name: text(80, 1),
  email: z.string().trim().toLowerCase().email(),
  role: z.enum(['manager', 'staff']),
});
export const supportRequestSchema = z.object({ subject: text(120, 3), message: text(4000, 10) });
