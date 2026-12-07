import { z } from 'zod';

// Tests get their environment from vitest.config.ts only, never from a developer's .env (e.g. a real Redis).
if (process.env.NODE_ENV !== 'test') {
  try { process.loadEnvFile(); } catch { /* no .env file: rely on the real environment */ }
}

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  MONGO_URL: z.string().min(1),
  REDIS_URL: z.string().optional(),
  ROOT_DOMAIN: z.string().default('localhost'),
  PLATFORM_NAME: z.string().default('Platform'),
  STORE_JWT_SECRET: z.string().min(32, 'STORE_JWT_SECRET must be at least 32 characters'),
  TRUST_PROXY: z.coerce.number().default(0),
  LOG_LEVEL: z.string().default('info'),
  // Unpaid website orders are cancelled and their stock released after this long: eSewa/Khalti after ORDER_EXPIRY_MINUTES,
  // bank transfer after BANK_TRANSFER_EXPIRY_HOURS. Cash-on-delivery orders never expire.
  ORDER_EXPIRY_MINUTES: z.coerce.number().int().min(1).max(10080).default(60),
  BANK_TRANSFER_EXPIRY_HOURS: z.coerce.number().int().min(1).max(720).default(48),

  // Platform admin: its own realm, so a store token can never be replayed against the admin API.
  PLATFORM_JWT_SECRET: z.string().min(32, 'PLATFORM_JWT_SECRET must be at least 32 characters'),

  // Membership billing (stores paying the platform). Sandbox defaults apply outside production only.
  ESEWA_PRODUCT_CODE: z.string().optional(),
  ESEWA_SECRET_KEY: z.string().optional(),
  ESEWA_FORM_URL: z.string().url().default('https://rc-epay.esewa.com.np/api/epay/main/v2/form'),
  ESEWA_STATUS_URL: z.string().url().default('https://rc.esewa.com.np/api/epay/transaction/status/'),
  KHALTI_SECRET_KEY: z.string().optional(),
  KHALTI_BASE_URL: z.string().url().default('https://dev.khalti.com/api/v2'),
  BILLING_REMINDER_DAYS: z.coerce.number().int().min(1).max(30).default(3),
  BILLING_READ_ONLY_DAYS: z.coerce.number().int().min(1).max(60).default(7), // past due this long -> read-only
  BILLING_SUSPEND_DAYS: z.coerce.number().int().min(2).max(90).default(14), // past due this long -> suspended
  DATA_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30), // suspended/cancelled data kept this long

  // Email (Resend). Unset: emails are written to the log instead of sent.
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().default('Platform <billing@localhost>'),

  // Encrypts two-factor secrets at rest. Required in production; development derives one from STORE_JWT_SECRET.
  TWO_FACTOR_KEY: z.string().min(32, 'TWO_FACTOR_KEY must be at least 32 characters').optional(),

  // Product images. With S3_BUCKET set they go to S3-compatible storage (S3, R2, MinIO); otherwise to UPLOAD_DIR on disk.
  UPLOAD_DIR: z.string().default('./data/uploads'),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().default('auto'),
  S3_ENDPOINT: z.string().url().optional(), // e.g. https://<account>.r2.cloudflarestorage.com or http://minio:9000
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_PUBLIC_URL: z.string().url().optional(), // public base URL for the bucket (CDN); images link here
  MAX_UPLOAD_MB: z.coerce.number().min(1).max(20).default(5),

  // Daily backups: one compressed file per store plus one for platform data, kept BACKUP_KEEP_DAYS days.
  BACKUP_DIR: z.string().default('./data/backups'),
  BACKUP_KEEP_DAYS: z.coerce.number().int().min(1).max(365).default(14),
  BACKUP_HOUR_UTC: z.coerce.number().int().min(0).max(23).default(21), // 21:00 UTC = 02:45 in Nepal

  // Custom domains: owners point a CNAME here and add a TXT record to prove they own the domain.
  CUSTOM_DOMAIN_TARGET: z.string().optional(), // default: stores.<ROOT_DOMAIN>

  // The seller on membership invoices (Nepal: PAN, and VAT at 13% when VAT-registered; prices include VAT).
  PLATFORM_LEGAL_NAME: z.string().default(''),
  PLATFORM_ADDRESS: z.string().default(''),
  PLATFORM_PAN: z.string().regex(/^\d{9}$/, 'PLATFORM_PAN is a 9-digit number').optional(),
  PLATFORM_VAT_REGISTERED: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  VAT_RATE: z.coerce.number().min(0).max(50).default(13),

  // Error tracking. Unset: errors are only logged.
  SENTRY_DSN: z.string().url().optional(),
}).refine((c) => c.PLATFORM_JWT_SECRET !== c.STORE_JWT_SECRET, { message: 'PLATFORM_JWT_SECRET must differ from STORE_JWT_SECRET', path: ['PLATFORM_JWT_SECRET'] })
  .refine((c) => c.NODE_ENV !== 'production' || c.TWO_FACTOR_KEY, { message: 'TWO_FACTOR_KEY is required in production', path: ['TWO_FACTOR_KEY'] })
  .refine((c) => c.BILLING_SUSPEND_DAYS > c.BILLING_READ_ONLY_DAYS, { message: 'BILLING_SUSPEND_DAYS must be greater than BILLING_READ_ONLY_DAYS', path: ['BILLING_SUSPEND_DAYS'] });

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment:', z.prettifyError(parsed.error));
  process.exit(1);
}
export const config = parsed.data;
export const isProd = config.NODE_ENV === 'production';
