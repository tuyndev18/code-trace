import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { seo } from './scripts/vite-plugin-seo';

// Dev: chuyển tiếp /api và /auth sang server (npm run server, cổng 8787) để cookie phiên cùng origin với app.
const API = process.env.API_URL ?? 'http://localhost:8787';

export default defineConfig({
  plugins: [react(), seo()],
  // Đường dẫn tuyệt đối: app dùng History API nên trang sâu (/courses/x/y) vẫn tải đúng asset
  base: '/',
  server: {
    proxy: {
      '/api': { target: API, changeOrigin: false },
      '/auth': { target: API, changeOrigin: false },
    },
  },
});
