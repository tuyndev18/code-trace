// Server CodeTrace: đăng nhập GitHub + lưu tiến độ học vào SQLite.
//   Dev:        npm run server   (Vite dev server chuyển tiếp /api và /auth sang đây)
//   Production: pm2 restart trace   (server phục vụ dist/; giao diện tự build lại nếu mã nguồn đổi, xem autobuild.mjs)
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

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');
app.use(express.json({ limit: '64kb' }));
app.use(loadUser);

// Chống CSRF cho request ghi: trình duyệt không thể gửi header tuỳ chỉnh sang site khác mà không qua CORS preflight
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET' && req.get('X-CodeTrace') !== '1') return res.status(403).json({ error: 'missing X-CodeTrace header' });
  next();
});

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
  app.use(express.static(dist, { index: false, maxAge: '1h' }));
  // SPA fallback: mọi đường dẫn của app (/path, /courses/x/y…) đều trả index.html (đã chèn meta SEO của trang đó)
  // để router phía trình duyệt xử lý
  app.get(/^\/(?!api\/|auth\/).*/, spaHandler(dist));
}

app.use((err, _req, res, _next) => {
  console.error('[server]', err);
  res.status(500).json({ error: 'internal error' });
});

cleanup();
setInterval(cleanup, 60 * 60 * 1000).unref();

const server = app.listen(config.port, () => {
  console.log(`CodeTrace server: http://localhost:${config.port}  (app: ${config.appUrl})`);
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
