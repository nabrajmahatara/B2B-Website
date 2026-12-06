import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Platform admin, served at admin.<domain>. In development: http://admin.localhost:5175
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5175,
    strictPort: true,
    host: true,
    allowedHosts: ['.localhost'],
    proxy: { '/api/admin': { target: 'http://127.0.0.1:4000' } }, // keeps the Host header: the API serves admin only on admin.<domain>
  },
});
