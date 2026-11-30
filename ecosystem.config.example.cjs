/**
 * Cấu hình PM2 mẫu. Sao chép thành ecosystem.config.cjs (đã gitignore) rồi chỉnh theo máy của bạn:
 *
 *   cp ecosystem.config.example.cjs ecosystem.config.cjs
 *   pm2 start ecosystem.config.cjs && pm2 save      (lần đầu)
 *   pm2 restart trace                               (cập nhật: server tự build lại giao diện nếu src/ đổi, xem server/autobuild.mjs)
 *
 * Cấu hình production (PORT, APP_URL, SITE_URL, OAuth…) đặt trong .env.production (đã gitignore), xem .env.example.
 * Dùng đuôi .cjs vì package.json khai "type": "module", còn PM2 nạp file này bằng require().
 */
const path = require('node:path');

const root = __dirname;

module.exports = {
  apps: [
    {
      name: 'trace',
      script: 'server/index.mjs',
      cwd: root,
      // Trỏ thẳng node thật: trên Windows, shim 'node' của nvm có thể làm kênh IPC của pm2 lỗi EPIPE.
      interpreter: process.execPath,
      watch: false,
      autorestart: true,
      max_restarts: 10,
      min_uptime: '10s',
      restart_delay: 3000,
      max_memory_restart: '300M',
      out_file: path.join(root, 'logs', 'pm2-out.log'),
      error_file: path.join(root, 'logs', 'pm2-error.log'),
      merge_logs: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
      env: {
        NODE_ENV: 'production',
        ENV_FILE: '.env.production',
      },
    },
  ],
};
