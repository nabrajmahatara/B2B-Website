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
  // Website orders still 'new' after this long are cancelled and their stock released.
  ORDER_EXPIRY_MINUTES: z.coerce.number().int().min(1).max(10080).default(60),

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
}).refine((c) => c.PLATFORM_JWT_SECRET !== c.STORE_JWT_SECRET, { message: 'PLATFORM_JWT_SECRET must differ from STORE_JWT_SECRET', path: ['PLATFORM_JWT_SECRET'] })
  .refine((c) => c.BILLING_SUSPEND_DAYS > c.BILLING_READ_ONLY_DAYS, { message: 'BILLING_SUSPEND_DAYS must be greater than BILLING_READ_ONLY_DAYS', path: ['BILLING_SUSPEND_DAYS'] });

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment:', z.prettifyError(parsed.error));
  process.exit(1);
}
export const config = parsed.data;
export const isProd = config.NODE_ENV === 'production';
