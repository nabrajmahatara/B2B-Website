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
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment:', z.prettifyError(parsed.error));
  process.exit(1);
}
export const config = parsed.data;
export const isProd = config.NODE_ENV === 'production';
