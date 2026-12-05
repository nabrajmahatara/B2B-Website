import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    env: { NODE_ENV: 'test', MONGO_URL: 'set-by-setup', STORE_JWT_SECRET: 'test-secret-test-secret-test-secret-42', ROOT_DOMAIN: 'shop.test' },
    hookTimeout: 120_000,
    testTimeout: 30_000,
    fileParallelism: false,
  },
});
