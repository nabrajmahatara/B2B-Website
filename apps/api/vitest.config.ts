import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    env: { NODE_ENV: 'test', MONGO_URL: 'set-by-setup', STORE_JWT_SECRET: 'test-secret-test-secret-test-secret-42', PLATFORM_JWT_SECRET: 'admin-secret-admin-secret-admin-secret-7', ROOT_DOMAIN: 'shop.test', UPLOAD_DIR: './data/test-uploads', BACKUP_DIR: './data/test-backups' },
    hookTimeout: 120_000,
    testTimeout: 30_000,
    fileParallelism: false,
  },
});
