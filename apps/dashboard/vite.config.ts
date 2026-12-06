import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Served under /admin on each store's subdomain (the web-store dev server proxies /admin here).
export default defineConfig({
  base: '/admin/',
  plugins: [react(), tailwindcss()],
  server: {
    port: 5174,
    strictPort: true,
    host: true,
    allowedHosts: ['.localhost'],
    hmr: { clientPort: 5174 }, // HMR connects straight here, not through the storefront proxy
    proxy: { '/api': { target: 'http://127.0.0.1:4000' }, '/uploads': { target: 'http://127.0.0.1:4000' } },
  },
});
