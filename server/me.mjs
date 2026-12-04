// API cho người học đã đăng nhập: hồ sơ học tập, bookmark, ghi chú, luyện tập có đáp án + ôn tập ngắt quãng,
// mục tiêu, thời gian học, thiết bị đăng nhập, xuất/xoá dữ liệu.
import { Router } from 'express';
import { db, tx } from './db.mjs';
import { requireUser, clearSessionCookies } from './auth.mjs';
import { securityLog } from './seclog.mjs';
import { config } from './config.mjs';
import { PROVIDERS, isPlainObject, param } from './validate.mjs';
import { exportIncidentRuns } from './incidents.mjs';
import { exportWorkshopRuns } from './workshop-feature.mjs';
import { exportLearning } from './learning.mjs';

export const meRouter = Router();
meRouter.use(requireUser);

const LESSON_ID = /^[a-z0-9-]{1,64}$/;
const lessonParam = param('lessonId', LESSON_ID, 'invalid lessonId');
// Body của request ghi phải là object JSON (không nhận mảng/chuỗi)
meRouter.use((req, res, next) => {
  if (['PUT', 'POST'].includes(req.method) && req.body !== undefined && !isPlainObject(req.body)) return res.status(400).json({ error: 'body must be a JSON object' });
  next();
});
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const NOTE_MAX = 20_000;
const ANSWER_MAX = 5_000;
/** Mỗi lần gửi thời gian học tối đa 5 phút; mỗi bài mỗi ngày tối đa 4 giờ (chống số liệu ảo). */
const TIME_PER_CALL_MAX = 300;
const TIME_PER_DAY_MAX = 4 * 3600;

/** Ngày hôm nay theo giờ máy chủ (cùng quy ước với bảng activity). */
const today = () => db.prepare("SELECT date('now', 'localtime') AS d").get().d;
/** Thứ Hai của tuần hiện tại (theo giờ máy chủ). */
const SQL_WEEK_START = "date('now', 'localtime', '-6 days', 'weekday 1')";

/** Ghi một hoạt động; trùng (user, loại, bài, ngày) thì bỏ qua. */
export function logActivity(userId, kind, lessonId) {
  db.prepare('INSERT INTO activity (user_id, kind, lesson_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(userId, kind, lessonId);
}

/**
 * Ôn tập ngắt quãng (kiểu Leitner): khoảng cách tới lần ôn sau theo kết quả làm bài.
 *   Sai → 1 ngày; Đúng một phần → ×1.2 (2–30 ngày); Đúng → ×2.5 (4–120 ngày).
 * Phải giữ khớp với nextInterval trong src/engine/me.ts (dùng để hiện "ôn lại sau N ngày" trên nút).
 */
export function nextInterval(prev, result) {
  if (result === 0) return 1;
  if (result === 1) return Math.min(30, Math.max(2, Math.round(prev * 1.2)));
  return Math.min(120, Math.max(4, Math.round(prev * 2.5)));
}

/** Chuỗi ngày học liên tiếp: hiện tại (tính tới hôm nay hoặc hôm qua) và dài nhất. */
function streaks(days) {
  // days: mảng 'YYYY-MM-DD' giảm dần, không trùng
  const toNum = (d) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
  const t = toNum(today());
  const nums = days.map(toNum);
  let best = 0;
  let run = 0;
  for (let i = 0; i < nums.length; i++) {
    run = i > 0 && nums[i - 1] - nums[i] === 1 ? run + 1 : 1;
    best = Math.max(best, run);
  }
  let current = 0;
  if (nums.length && t - nums[0] <= 1) {
    current = 1;
    for (let i = 1; i < nums.length && nums[i - 1] - nums[i] === 1; i++) current++;
  }
  return { current, best };
}

const PRACTICE_COLS =
  'item_id AS id, phase_key AS phase, result, score, choice, attempts, correct, interval_days AS interval, due_day AS dueDay, updated_at AS updatedAt';

// Tổng hợp cho trang Hồ sơ học tập
meRouter.get('/summary', (req, res) => {
  const uid = req.user.id;
  const one = (sql, ...args) => db.prepare(sql).get(uid, ...args);
  const all = (sql, ...args) => db.prepare(sql).all(uid, ...args);
  const done = all('SELECT lesson_id AS lessonId, completed_at AS completedAt FROM progress WHERE user_id = ? ORDER BY completed_at DESC');
  const days = all(
    `SELECT day, COUNT(*) AS count FROM activity
      WHERE user_id = ? AND day >= date('now', 'localtime', '-120 days')
      GROUP BY day ORDER BY day DESC`,
  );
  const allDays = all('SELECT DISTINCT day FROM activity WHERE user_id = ? ORDER BY day DESC').map((r) => r.day);
  const recent = all('SELECT kind, lesson_id AS lessonId, at FROM activity WHERE user_id = ? ORDER BY at DESC LIMIT 15');
  const bookmarks = all('SELECT lesson_id AS lessonId, created_at AS createdAt FROM bookmarks WHERE user_id = ? ORDER BY created_at DESC');
  const notes = all(
    `SELECT lesson_id AS lessonId, substr(body, 1, 160) AS snippet, length(body) AS size, updated_at AS updatedAt
       FROM notes WHERE user_id = ? ORDER BY updated_at DESC`,
  );
  const practice = all(`SELECT ${PRACTICE_COLS} FROM practice WHERE user_id = ?`);
  const user = one(
    `SELECT login, name, avatar_url AS avatarUrl, created_at AS createdAt, last_lesson AS lastLesson,
            weekly_goal AS weeklyGoal, goal_date AS goalDate
       FROM users WHERE id = ?`,
  );
  const week = {
    done: one(`SELECT COUNT(*) AS n FROM progress WHERE user_id = ? AND completed_at >= datetime(${SQL_WEEK_START}, 'utc')`).n,
    days: one(`SELECT COUNT(DISTINCT day) AS n FROM activity WHERE user_id = ? AND day >= ${SQL_WEEK_START}`).n,
    seconds: one(`SELECT COALESCE(SUM(seconds), 0) AS n FROM study_time WHERE user_id = ? AND day >= ${SQL_WEEK_START}`).n,
    start: db.prepare(`SELECT ${SQL_WEEK_START} AS d`).get().d,
  };
  const studyDays = all(
    `SELECT day, SUM(seconds) AS seconds FROM study_time
      WHERE user_id = ? AND day >= date('now', 'localtime', '-13 days') GROUP BY day ORDER BY day`,
  );
  const topLessons = all(
    'SELECT lesson_id AS lessonId, SUM(seconds) AS seconds FROM study_time WHERE user_id = ? GROUP BY lesson_id ORDER BY seconds DESC LIMIT 5',
  );
  const t = today();
  res.json({
    today: t,
    user,
    done,
    activityDays: days,
    streak: streaks(allDays),
    activeDays: allDays.length,
    recent,
    bookmarks,
    notes,
    practice,
    review: {
      due: practice.filter((p) => p.dueDay <= t).length,
      tried: practice.length,
      attempts: practice.reduce((n, p) => n + p.attempts, 0),
      correct: practice.reduce((n, p) => n + p.correct, 0),
    },
    week,
    studyDays,
    topLessons,
    totalSeconds: one('SELECT COALESCE(SUM(seconds), 0) AS n FROM study_time WHERE user_id = ?').n,
  });
});

// ---- Bookmark ----
meRouter.get('/bookmarks', (req, res) => {
  res.json(db.prepare('SELECT lesson_id AS lessonId FROM bookmarks WHERE user_id = ?').all(req.user.id).map((r) => r.lessonId));
});
meRouter.put('/bookmarks/:lessonId', lessonParam, (req, res) => {
  db.prepare('INSERT INTO bookmarks (user_id, lesson_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(req.user.id, req.params.lessonId);
  res.status(204).end();
});
meRouter.delete('/bookmarks/:lessonId', lessonParam, (req, res) => {
  db.prepare('DELETE FROM bookmarks WHERE user_id = ? AND lesson_id = ?').run(req.user.id, req.params.lessonId);
  res.status(204).end();
});

// ---- Ghi chú ----
// Toàn bộ ghi chú (đầy đủ nội dung): dùng cho Sổ ghi chú (tìm kiếm, tải Markdown)
meRouter.get('/notes', (req, res) => {
  res.json(db.prepare('SELECT lesson_id AS lessonId, body, updated_at AS updatedAt FROM notes WHERE user_id = ? ORDER BY updated_at DESC').all(req.user.id));
});
meRouter.get('/notes/:lessonId', lessonParam, (req, res) => {
  const row = db.prepare('SELECT body, updated_at AS updatedAt FROM notes WHERE user_id = ? AND lesson_id = ?').get(req.user.id, req.params.lessonId);
  res.json(row ?? { body: '', updatedAt: null });
});
meRouter.put('/notes/:lessonId', (req, res) => {
  const { lessonId } = req.params;
  const body = typeof req.body?.body === 'string' ? req.body.body : null;
  if (!LESSON_ID.test(lessonId) || body === null) return res.status(400).json({ error: 'invalid input' });
  if (body.length > NOTE_MAX) return res.status(413).json({ error: `note longer than ${NOTE_MAX} characters` });
  if (body.trim() === '') {
    db.prepare('DELETE FROM notes WHERE user_id = ? AND lesson_id = ?').run(req.user.id, lessonId);
    return res.json({ updatedAt: null });
  }
  db.prepare(
    `INSERT INTO notes (user_id, lesson_id, body) VALUES (?, ?, ?)
     ON CONFLICT(user_id, lesson_id) DO UPDATE SET body = excluded.body, updated_at = datetime('now')`,
  ).run(req.user.id, lessonId, body);
  res.json({ updatedAt: db.prepare("SELECT datetime('now') AS t").get().t });
});

// ---- Luyện tập có đáp án + ôn tập ngắt quãng ----
// id mục = '<key chặng>.<slug>' (xem src/practice/types.ts); chặng lấy luôn từ id.
const ITEM_ID = /^([a-z0-9-]{1,32})\.[a-z0-9-]{1,64}$/;

meRouter.get('/practice', (req, res) => {
  res.json({ today: today(), items: db.prepare(`SELECT ${PRACTICE_COLS}, answer FROM practice WHERE user_id = ?`).all(req.user.id) });
});

// Ghi kết quả một lần làm → lên lịch lần ôn sau. Làm lại trong cùng ngày thì tính từ khoảng cách trước đó (không cộng dồn).
meRouter.put('/practice/:id', (req, res) => {
  const m = ITEM_ID.exec(req.params.id);
  const { result, score = null, choice = null, answer = null } = req.body ?? {};
  if (
    !m ||
    ![0, 1, 2].includes(result) ||
    (score !== null && !(typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 1)) ||
    (choice !== null && !(Number.isInteger(choice) && choice >= 0 && choice <= 9)) ||
    (answer !== null && typeof answer !== 'string')
  ) {
    return res.status(400).json({ error: 'invalid input' });
  }
  if (answer && answer.length > ANSWER_MAX) return res.status(413).json({ error: `answer longer than ${ANSWER_MAX} characters` });
  const uid = req.user.id;
  const id = req.params.id;
  const row = tx(() => {
    const t = today();
    const old = db
      .prepare("SELECT interval_days AS interval, prev_interval AS prev, date(updated_at, 'localtime') AS lastDay FROM practice WHERE user_id = ? AND item_id = ?")
      .get(uid, id);
    const sameDay = old?.lastDay === t;
    const base = old ? (sameDay ? old.prev : old.interval) : 0;
    const interval = nextInterval(base, result);
    db.prepare(
      `INSERT INTO practice (user_id, item_id, phase_key, result, score, choice, answer, correct, interval_days, prev_interval, due_day)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, date('now', 'localtime', ?))
       ON CONFLICT(user_id, item_id) DO UPDATE SET
         result = excluded.result, score = excluded.score, choice = excluded.choice,
         answer = COALESCE(NULLIF(excluded.answer, ''), answer),
         attempts = attempts + 1, correct = correct + excluded.correct,
         interval_days = excluded.interval_days, prev_interval = excluded.prev_interval,
         due_day = excluded.due_day, updated_at = datetime('now')`,
    ).run(uid, id, m[1], result, score, choice, answer || null, result === 2 ? 1 : 0, interval, base, `+${interval} days`);
    logActivity(uid, 'review', m[1]);
    return db.prepare(`SELECT ${PRACTICE_COLS}, answer FROM practice WHERE user_id = ? AND item_id = ?`).get(uid, id);
  });
  res.json(row);
});

// ---- Thời gian học ----
// Trình duyệt gửi số giây thực sự học (tab đang mở và có thao tác) theo từng đợt
meRouter.post('/time', (req, res) => {
  const { lessonId, seconds } = req.body ?? {};
  if (typeof lessonId !== 'string' || !LESSON_ID.test(lessonId) || !Number.isInteger(seconds) || seconds < 1 || seconds > TIME_PER_CALL_MAX) {
    return res.status(400).json({ error: 'invalid input' });
  }
  db.prepare(
    `INSERT INTO study_time (user_id, day, lesson_id, seconds) VALUES (?, date('now', 'localtime'), ?, ?)
     ON CONFLICT(user_id, day, lesson_id) DO UPDATE SET seconds = MIN(?, seconds + excluded.seconds)`,
  ).run(req.user.id, lessonId, seconds, TIME_PER_DAY_MAX);
  res.status(204).end();
});

// ---- Mục tiêu ----
meRouter.put('/goal', (req, res) => {
  const { weeklyGoal, goalDate } = req.body ?? {};
  if (!Number.isInteger(weeklyGoal) || weeklyGoal < 0 || weeklyGoal > 50) return res.status(400).json({ error: 'weeklyGoal must be 0..50' });
  if (goalDate !== null && goalDate !== undefined) {
    const ok = typeof goalDate === 'string' && DAY.test(goalDate) && !Number.isNaN(Date.parse(goalDate));
    const years = ok ? (Date.parse(goalDate) - Date.now()) / (365 * 86_400_000) : 99;
    if (!ok || years > 5) return res.status(400).json({ error: 'goalDate must be YYYY-MM-DD within 5 years' });
  }
  db.prepare('UPDATE users SET weekly_goal = ?, goal_date = ? WHERE id = ?').run(weeklyGoal, goalDate ?? null, req.user.id);
  res.status(204).end();
});

// ---- Thiết bị đăng nhập (phiên) ----
// id công khai = 16 ký tự đầu của mã băm token: đủ để phân biệt, không dùng được để đăng nhập
meRouter.get('/sessions', (req, res) => {
  const rows = db
    .prepare(
      `SELECT token_hash, created_at AS createdAt, COALESCE(last_seen_at, created_at) AS lastSeenAt, user_agent AS userAgent
         FROM sessions WHERE user_id = ? AND expires_at > datetime('now')
          AND COALESCE(last_seen_at, created_at) > datetime('now', ?) ORDER BY lastSeenAt DESC`,
    )
    .all(req.user.id, `-${config.session.idleDays} days`);
  res.json(rows.map(({ token_hash, ...r }) => ({ id: token_hash.slice(0, 16), current: token_hash === req.sessionHash, ...r })));
});
// Đăng xuất mọi thiết bị khác (giữ phiên hiện tại)
meRouter.delete('/sessions', (req, res) => {
  const r = db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(req.user.id, req.sessionHash);
  res.json({ removed: Number(r.changes) });
});
meRouter.delete('/sessions/:id', (req, res) => {
  if (!/^[0-9a-f]{16}$/.test(req.params.id)) return res.status(400).json({ error: 'invalid id' });
  if (req.sessionHash.startsWith(req.params.id)) return res.status(409).json({ error: 'use /auth/logout for the current session' });
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND substr(token_hash, 1, 16) = ?').run(req.user.id, req.params.id);
  res.status(204).end();
});

// ---- Cách đăng nhập đã liên kết ----
// Gỡ một cách đăng nhập; phải còn ít nhất một cách để không bị khoá ngoài tài khoản
meRouter.delete('/identities/:provider', (req, res) => {
  if (!PROVIDERS.includes(req.params.provider)) return res.status(400).json({ error: 'invalid provider' });
  const n = db.prepare('SELECT COUNT(*) AS n FROM identities WHERE user_id = ?').get(req.user.id).n;
  if (n <= 1) return res.status(409).json({ error: 'cannot remove the last sign-in method' });
  db.prepare('DELETE FROM identities WHERE user_id = ? AND provider = ?').run(req.user.id, req.params.provider);
  res.status(204).end();
});

// ---- Quyền riêng tư: xuất và xoá dữ liệu ----
meRouter.get('/export', async (req, res) => {
  const uid = req.user.id;
  const pick = (sql) => db.prepare(sql).all(uid);
  res.setHeader('Content-Disposition', 'attachment; filename="codetrace-du-lieu-cua-toi.json"');
  res.json({
    exportedAt: new Date().toISOString(),
    user: db.prepare('SELECT login, name, email, avatar_url, created_at, last_login_at, last_lesson, weekly_goal, goal_date FROM users WHERE id = ?').get(uid),
    identities: pick('SELECT provider, subject, email, created_at FROM identities WHERE user_id = ?'),
    progress: pick('SELECT lesson_id, completed_at FROM progress WHERE user_id = ?'),
    activity: pick('SELECT kind, lesson_id, day, at FROM activity WHERE user_id = ?'),
    bookmarks: pick('SELECT lesson_id, created_at FROM bookmarks WHERE user_id = ?'),
    notes: pick('SELECT lesson_id, body, updated_at FROM notes WHERE user_id = ?'),
    selfChecks: pick('SELECT phase_key, q_index, confidence, interval_days, due_day, reviews, updated_at FROM self_checks WHERE user_id = ?'),
    answers: pick('SELECT phase_key, q_index, body, updated_at FROM answers WHERE user_id = ?'),
    practice: pick('SELECT item_id, result, score, choice, answer, attempts, correct, interval_days, due_day, updated_at FROM practice WHERE user_id = ?'),
    studyTime: pick('SELECT day, lesson_id, seconds FROM study_time WHERE user_id = ?'),
    challengeAttempts: pick('SELECT attempt_id, challenge_id, variant, config, hypothesis, prediction, hints, result, reflection, created_at, completed_at FROM challenge_attempts WHERE user_id = ?'),
    lessonChallenges: pick('SELECT lesson_id, run_id, before_config, after_config, hypothesis, reflection, verified_ids, completed_at FROM lesson_challenges WHERE user_id = ?'),
    incidentRuns: exportIncidentRuns(uid),
    workshopRuns: await exportWorkshopRuns(uid),
    learning: exportLearning(uid),
  });
});

// Xoá tài khoản: mọi bảng con xoá theo nhờ ON DELETE CASCADE (gồm cả phiên đăng nhập)
meRouter.delete('/account', (req, res) => {
  if (typeof req.body?.confirm !== 'string' || req.body.confirm !== req.user.login) return res.status(400).json({ error: 'confirm must equal your login' });
  tx(() => db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id));
  securityLog('account_deleted', req);
  clearSessionCookies(res);
  res.status(204).end();
});
