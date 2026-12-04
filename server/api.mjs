// API cho người học: thông tin tài khoản và tiến độ học.
import { Router } from 'express';
import { providers } from './config.mjs';
import { db, tx } from './db.mjs';
import { requireUser } from './auth.mjs';
import { logActivity } from './me.mjs';

export const apiRouter = Router();

const LESSON_ID = /^[a-z0-9-]{1,64}$/;

apiRouter.get('/health', (_req, res) => {
  const p = providers();
  res.json({ ok: true, auth: p.github || p.google, providers: p });
});

apiRouter.get('/me', (req, res) => {
  const p = providers();
  if (!req.user) return res.status(401).json({ error: 'unauthenticated', authAvailable: p.github || p.google, providers: p });
  const { id, login, name, email, avatar_url } = req.user;
  const linked = db.prepare('SELECT provider FROM identities WHERE user_id = ? ORDER BY created_at').all(id).map((r) => r.provider);
  res.json({ user: { id, login, name, email, avatarUrl: avatar_url, linked }, providers: p });
});

function progressOf(userId) {
  const done = db
    .prepare('SELECT lesson_id, completed_at FROM progress WHERE user_id = ? ORDER BY completed_at')
    .all(userId)
    .map((r) => ({ lessonId: r.lesson_id, completedAt: r.completed_at }));
  const last = db.prepare('SELECT last_lesson FROM users WHERE id = ?').get(userId)?.last_lesson ?? null;
  return { done, lastLesson: last };
}

apiRouter.get('/progress', requireUser, (req, res) => res.json(progressOf(req.user.id)));

// Đánh dấu một bài đã học (idempotent: gọi lại không tạo bản ghi trùng)
apiRouter.put('/progress/:lessonId', requireUser, (req, res) => {
  const { lessonId } = req.params;
  if (!LESSON_ID.test(lessonId)) return res.status(400).json({ error: 'invalid lessonId' });
  db.prepare('INSERT INTO progress (user_id, lesson_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(req.user.id, lessonId);
  logActivity(req.user.id, 'done', lessonId);
  res.status(204).end();
});

apiRouter.delete('/progress/:lessonId', requireUser, (req, res) => {
  if (!LESSON_ID.test(req.params.lessonId)) return res.status(400).json({ error: 'invalid lessonId' });
  db.prepare('DELETE FROM progress WHERE user_id = ? AND lesson_id = ?').run(req.user.id, req.params.lessonId);
  res.status(204).end();
});

apiRouter.put('/last-lesson', requireUser, (req, res) => {
  const id = req.body?.lessonId;
  if (typeof id !== 'string' || !LESSON_ID.test(id)) return res.status(400).json({ error: 'invalid lessonId' });
  db.prepare('UPDATE users SET last_lesson = ? WHERE id = ?').run(id, req.user.id);
  logActivity(req.user.id, 'visit', id);
  res.status(204).end();
});

// Gộp tiến độ đang lưu trong trình duyệt (học trước khi đăng nhập) vào tài khoản
apiRouter.post('/progress/sync', requireUser, (req, res) => {
  // Tối đa 2000 mục; mục không hợp lệ bị bỏ qua (dữ liệu cũ trong trình duyệt), sai kiểu → 400
  if (req.body?.done !== undefined && (!Array.isArray(req.body.done) || req.body.done.length > 2000)) return res.status(400).json({ error: 'done must be an array of at most 2000 lesson ids' });
  const done = Array.isArray(req.body?.done) ? req.body.done.filter((x) => typeof x === 'string' && LESSON_ID.test(x)).slice(0, 1000) : [];
  const last = typeof req.body?.lastLesson === 'string' && LESSON_ID.test(req.body.lastLesson) ? req.body.lastLesson : null;
  tx(() => {
    const ins = db.prepare('INSERT INTO progress (user_id, lesson_id) VALUES (?, ?) ON CONFLICT DO NOTHING');
    for (const id of done) ins.run(req.user.id, id);
    if (last) db.prepare('UPDATE users SET last_lesson = COALESCE(last_lesson, ?) WHERE id = ?').run(last, req.user.id);
  });
  res.json(progressOf(req.user.id));
});
