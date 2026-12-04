import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { seo } from './scripts/vite-plugin-seo';

// Dev: chuyển tiếp /api và /auth sang server (npm run server, cổng 8787) để cookie phiên cùng origin với app.
const API = process.env.API_URL ?? 'http://127.0.0.1:8787';

export default defineConfig({
  plugins: [react(), seo()],
  // Đường dẫn tuyệt đối: app dùng History API nên trang sâu (/courses/x/y) vẫn tải đúng asset
  base: '/',
  server: {
    // Khai báo tường minh (= mặc định, vì không có workspace bên trên) để Vite không dò ngược lên thư mục cha:
    // autobuild chạy dưới Node --permission chỉ được đọc thư mục dự án.
    fs: { allow: [fileURLToPath(new URL('.', import.meta.url))] },
    proxy: {
      '/api': { target: API, changeOrigin: false },
      '/auth': { target: API, changeOrigin: false },
    },
  },
});
