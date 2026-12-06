import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// One dev entry point per store: http://<store>.localhost:5173 serves the storefront, /admin is proxied
// to the dashboard dev server and /api to the API. The Host header is kept so the API can resolve the tenant.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    host: true,
    allowedHosts: ['.localhost'],
    proxy: {
      '/api': { target: 'http://127.0.0.1:4000' },
      '/uploads': { target: 'http://127.0.0.1:4000' },
      '/admin': { target: 'http://127.0.0.1:5174' },
    },
  },
});
