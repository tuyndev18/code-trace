// Cấu hình server, đọc từ biến môi trường (file .env ở thư mục gốc nếu có).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ENV_FILE chọn file cấu hình: dev dùng .env, pm2 (production) đặt ENV_FILE=.env.production.
// Biến đã có sẵn trong môi trường thắng giá trị trong file (process.loadEnvFile không ghi đè).
const envFile = path.resolve(ROOT, process.env.ENV_FILE ?? '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
else if (process.env.ENV_FILE) console.warn(`⚠ Không thấy ENV_FILE=${envFile}`);

const appUrl = (process.env.APP_URL ?? 'http://localhost:5173').replace(/\/+$/, '');

export const config = {
  port: Number(process.env.PORT ?? 8787),
  /** URL người dùng mở trên trình duyệt (dev: Vite; production: chính server này). */
  appUrl,
  databasePath: path.resolve(ROOT, process.env.DATABASE_PATH ?? 'data/codetrace.db'),
  github: {
    clientId: process.env.GITHUB_CLIENT_ID ?? '',
    clientSecret: process.env.GITHUB_CLIENT_SECRET ?? '',
    /** Phải trùng "Authorization callback URL" khai báo trong GitHub OAuth App. */
    callbackUrl: `${appUrl}/auth/github/callback`,
  },
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID ?? '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '',
    /** Phải trùng "Authorized redirect URI" khai báo trong Google Cloud Console. */
    callbackUrl: `${appUrl}/auth/google/callback`,
  },
  session: {
    cookieName: 'ct_session',
    maxAgeDays: Number(process.env.SESSION_DAYS ?? 30),
  },
  /** Cookie chỉ gửi qua HTTPS. Bật khi chạy production sau TLS. */
  cookieSecure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : appUrl.startsWith('https://'),
  /** Tự build lại frontend khi khởi động nếu mã nguồn mới hơn bản build (xem server/autobuild.mjs). Mặc định bật khi NODE_ENV=production. */
  autoBuild: process.env.AUTO_BUILD ? process.env.AUTO_BUILD === 'true' : process.env.NODE_ENV === 'production',
};
/** Phục vụ bản build frontend (dist/) nếu đã build hoặc sẽ tự build. Đặt SERVE_STATIC=false để tắt. */
config.serveStatic = process.env.SERVE_STATIC !== 'false' && (config.autoBuild || fs.existsSync(path.join(ROOT, 'dist', 'index.html')));

export const githubConfigured = () => Boolean(config.github.clientId && config.github.clientSecret);
export const googleConfigured = () => Boolean(config.google.clientId && config.google.clientSecret);
/** Các cách đăng nhập đang bật. */
export const providers = () => ({ github: githubConfigured(), google: googleConfigured() });
