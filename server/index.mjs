// Server CodeTrace: đăng nhập GitHub + lưu tiến độ học vào SQLite.
//   Dev:        npm run server   (Vite dev server chuyển tiếp /api và /auth sang đây)
//   Production: pm2 restart trace   (server phục vụ dist/; giao diện tự build lại nếu mã nguồn đổi, xem autobuild.mjs)
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { ROOT, config, githubConfigured } from './config.mjs';
import { cleanup } from './db.mjs';
import { authRouter, loadUser } from './auth.mjs';
import { apiRouter } from './api.mjs';
import { meRouter } from './me.mjs';
import { challengeRouter } from './challenges.mjs';
import { lessonChallengeRouter } from './lesson-challenges.mjs';
import { incidentRouter } from './incidents.mjs';
import { workshopRouter } from './workshop-feature.mjs';
import { learningRouter } from './learning.mjs';
import { autoBuild } from './autobuild.mjs';
import { spaHandler } from './seo.mjs';
import { securityHeaders, rateLimit, errorHandler, identifyClient, geoGuard, urlGuard, noStore, blockSourceMaps, auditResponses } from './security.mjs';
import { checkConfig } from './config-check.mjs';

checkConfig();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');
app.use(identifyClient);
app.use(securityHeaders);
app.use(geoGuard); // chỉ cho người dùng ở các nước trong GEO_ALLOW (mặc định VN)
app.use(urlGuard);
app.use(auditResponses);
app.use(['/api', '/auth'], noStore);
app.use(express.json({ limit: '100kb' }));
app.use(loadUser);

// Chống CSRF cho request ghi: trình duyệt không thể gửi header tuỳ chỉnh sang site khác mà không qua CORS preflight
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET' && req.get('X-CodeTrace') !== '1') return res.status(403).json({ error: 'missing X-CodeTrace header' });
  next();
});

// Giới hạn tần suất (bộ nhớ trong tiến trình; đủ cho một instance pm2).
// OAuth: theo IP. API: theo tài khoản (chưa đăng nhập thì theo IP). Endpoint nặng có giới hạn riêng.
const MIN = 60_000;
const WRITE = ['POST', 'PUT', 'PATCH', 'DELETE'];
app.use('/auth', rateLimit({ name: 'auth', windowMs: 10 * MIN, max: 60, html: true }));
app.use('/api', rateLimit({ name: 'api-read', windowMs: MIN, max: 600, by: 'user', methods: ['GET', 'HEAD'] }));
app.use('/api', rateLimit({ name: 'api-write', windowMs: MIN, max: 240, by: 'user', methods: WRITE }));
app.use('/api/me/export', rateLimit({ name: 'export', windowMs: MIN, max: 6, by: 'user' }));
app.use('/api/me/workshop', rateLimit({ name: 'workshop-write', windowMs: MIN, max: 90, by: 'user', methods: WRITE }));
app.use('/api/me/incidents', rateLimit({ name: 'incident-write', windowMs: MIN, max: 120, by: 'user', methods: WRITE }));
app.use('/api/me/learning/tutor', rateLimit({ name: 'tutor', windowMs: MIN, max: 60, by: 'user' }));

app.use('/auth', authRouter);
app.use('/api', apiRouter);
app.use('/api/me', meRouter); // sau apiRouter để GET /api/me (thông tin người dùng) vẫn do apiRouter trả
app.use('/api/me/challenges', challengeRouter);
app.use('/api/me/lesson-challenges', lessonChallengeRouter);
app.use('/api/me/incidents', incidentRouter);
app.use('/api/me/workshop', workshopRouter);
app.use('/api/me/learning', learningRouter);
app.use('/api', (_req, res) => res.status(404).json({ error: 'not found' }));

if (config.serveStatic) {
  const dist = path.join(ROOT, 'dist');
  app.use(blockSourceMaps);
  app.use(express.static(dist, { index: false, maxAge: '1h', dotfiles: 'ignore', redirect: false }));
  // SPA fallback: mọi đường dẫn của app (/path, /courses/x/y…) đều trả index.html (đã chèn meta SEO của trang đó)
  // để router phía trình duyệt xử lý
  app.get(/^\/(?!api\/|auth\/).*/, spaHandler(dist));
}

app.use(errorHandler);

cleanup();
setInterval(cleanup, 60 * 60 * 1000).unref();

// Giới hạn ở tầng HTTP: header tối đa 16KB, phải gửi xong header trong 15s, cả request trong 60s
// (không có route upload), giữ kết nối rảnh 5s, tối đa 1000 kết nối đồng thời.
const server = http.createServer({ maxHeaderSize: 16 * 1024, headersTimeout: 15_000, requestTimeout: 60_000, keepAliveTimeout: 5_000, connectionsCheckingInterval: 5_000 }, app);
server.maxConnections = Number(process.env.MAX_CONNECTIONS) || 1000;
server.listen(config.port, config.host, () => {
  console.log(`CodeTrace server: http://${config.host}:${config.port}  (app: ${config.appUrl})`);
  if (config.serveStatic && config.autoBuild) void autoBuild();
  if (!githubConfigured()) console.warn('⚠ Chưa có GITHUB_CLIENT_ID/GITHUB_CLIENT_SECRET: nút đăng nhập sẽ bị ẩn. Xem .env.example');
});

// Graceful shutdown: ngừng nhận kết nối mới, chờ request đang chạy xong rồi thoát
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
