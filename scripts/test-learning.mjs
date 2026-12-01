// Isolated authenticated API checks: never opens or changes the user's database.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-learning-'));
process.env.DATABASE_PATH = path.join(directory, 'learning.db');
process.env.AUTO_BUILD = 'false';
process.env.SERVE_STATIC = 'false';
const { db } = await import('../server/db.mjs');
const { learningRouter, learningOverview, exportLearning } = await import('../server/learning.mjs');
const { loadUser } = await import('../server/auth.mjs');
const { getCatalog, verificationIds } = await import('../server/lesson-challenges.mjs');
const app = express();
app.use(express.json());
app.use(loadUser);
app.use('/api', (req, res, next) => req.method !== 'GET' && req.get('X-CodeTrace') !== '1' ? res.status(403).json({ error: 'missing header' }) : next());
app.use('/api/me/learning', learningRouter);
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}/api/me/learning`;

function user(login) {
  const id = Number(db.prepare('INSERT INTO users(login) VALUES(?)').run(login).lastInsertRowid);
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,datetime('now','+1 day'))")
    .run(crypto.createHash('sha256').update(token).digest('hex'), id);
  return { id, headers: { Cookie: `ct_session=${token}`, 'Content-Type': 'application/json', 'X-CodeTrace': '1' } };
}
const a = user('learning-a'), b = user('learning-b');
async function request(route, { method = 'GET', body, who = a, status = 200 } = {}) {
  const response = await fetch(base + route, { method, headers: who?.headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const value = await response.json();
  assert.equal(response.status, status, `${method} ${route}: ${JSON.stringify(value)}`);
  return value;
}
function practice(uid, question, result, interval = 4, due = '2099-01-01') {
  db.prepare(`INSERT INTO practice(user_id,item_id,phase_key,result,interval_days,due_day,updated_at)
    VALUES(?,?,?,?,?,?,'2026-12-01 10:00:00') ON CONFLICT(user_id,item_id) DO UPDATE SET
    result=excluded.result,interval_days=excluded.interval_days,due_day=excluded.due_day`).run(uid, question.id, question.id.split('.')[0], result, interval, due);
}
function workshop(uid, lab, completedAt = '2026-12-01 10:00:00') {
  const id = crypto.randomUUID();
  db.prepare(`INSERT INTO workshop_runs(id,user_id,lab_id,revision,state,created_at,updated_at,completed_at)
    VALUES(?,?,?,0,?,'2026-11-20 10:00:00',?,?)`).run(id, uid, lab, JSON.stringify({ passed: true, completed: true }), completedAt ?? '2026-12-01 10:00:00', completedAt);
  return id;
}

try {
  await request('/overview', { who: null, status: 401 });
  const csrf = await fetch(base + '/preferences', { method: 'PUT', headers: { Cookie: a.headers.Cookie, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(csrf.status, 403);
  const empty = await request('/overview');
  assert.ok(empty.skills.length >= 8);
  assert.ok(empty.skills.every((s) => s.state === 'unknown'));
  assert.equal(empty.comeback.active, false);
  assert.equal(empty.comeback.inactivityDays, null);
  assert.equal(empty.preferences.weeklyMinutes, 90);
  await request('/preferences', { method: 'PUT', body: { timezone: 'not/a/timezone' }, status: 400 });
  await request('/preferences', { method: 'PUT', body: { weeklyMinutes: 0 }, status: 400 });
  await request('/preferences', { method: 'PUT', body: { weeklyMinutes: 90.5 }, status: 400 });
  await request('/preferences', { method: 'PUT', body: { selectedStory: 'design-review' }, status: 400 });
  await request('/preferences', { method: 'PUT', body: { timezone: 'America/Los_Angeles', weeklyMinutes: 120 } });
  assert.equal((await request('/overview')).preferences.timezone, 'America/Los_Angeles');
  assert.equal((await request('/overview', { who: b })).preferences.timezone, 'Asia/Bangkok');
  console.log('✓ Authentication, CSRF, honest unknown states and account-scoped preference validation/persistence');

  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workshop_runs'").get()) db.exec(`CREATE TABLE workshop_runs (
    id TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lab_id TEXT NOT NULL,revision INTEGER NOT NULL,state TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,completed_at TEXT
  )`);
  await request('/stories/design-review/start', { method: 'POST', body: {}, status: 409 });
  await request('/stories/safe-orders/start', { method: 'POST', body: { completed: true }, status: 400 });
  const selected = await request('/stories/safe-orders/start', { method: 'POST', body: {} });
  assert.ok(selected.startedAt);
  assert.equal(selected.chapters[0].state, 'ready');
  assert.equal(selected.chapters[1].state, 'locked');
  assert.equal((await request('/stories')).selectedStory, 'safe-orders');
  assert.equal((await request('/stories', { who: b })).selectedStory, null);
  workshop(a.id, 'sql', null);
  assert.equal((await request('/stories')).stories.find((s) => s.id === 'safe-orders').chapters[1].state, 'locked');
  workshop(b.id, 'sql');
  assert.equal((await request('/stories')).stories.find((s) => s.id === 'safe-orders').chapters[0].state, 'ready');
  workshop(a.id, 'sql');
  let story = (await request('/stories')).stories.find((s) => s.id === 'safe-orders');
  assert.equal(story.chapters[0].state, 'complete'); assert.equal(story.chapters[1].state, 'ready'); assert.equal(story.chapters[2].state, 'locked');
  workshop(a.id, 'security');
  assert.equal((await request('/stories')).stories.find((s) => s.id === 'design-review').locked, false);
  await request('/stories/design-review/start', { method: 'POST', body: {} });
  assert.equal((await request('/stories')).selectedStory, 'design-review');
  assert.equal((await request('/stories', { who: b })).stories.find((s) => s.id === 'design-review').locked, true);
  console.log('✓ Story prerequisites, chapter order, private selection and server completion evidence (forged state is insufficient)');

  const dbLesson = getCatalog().find((l) => l.section === 'db' && l.questions.length >= 2);
  assert.ok(dbLesson);
  const questions = dbLesson.questions.slice(0, 2);
  questions.forEach((q) => practice(a.id, q, 2));
  const dataSkill = () => learningOverview(a.id, new Date('2026-12-02T12:00:00Z')).skills.find((s) => s.id === 'data');
  assert.equal(dataSkill().state, 'learning', 'fresh correct answers and one lab cannot establish a broad skill');
  questions.forEach((q) => practice(a.id, q, 2, 10));
  assert.equal(dataSkill().state, 'learning', 'all mapped labs must be complete');
  workshop(a.id, 'migration');
  assert.equal(dataSkill().state, 'strong');
  practice(a.id, questions[0], 2, 10, '2026-12-01');
  assert.equal(dataSkill().state, 'learning', 'overdue evidence must be revisited');
  practice(a.id, questions[0], 0, 1);
  assert.equal(dataSkill().state, 'needs-review');
  assert.equal(learningOverview(b.id).skills.find((s) => s.id === 'data').state, 'learning');
  console.log('✓ Conservative skill thresholds, spaced recall, overdue evidence and wrong-answer remediation');

  const foundationUser = user('learning-foundations');
  const foundationLessons = getCatalog().filter((l) => ['net', 'os', 'arch', 'runtime', 'dsa'].includes(l.section) && verificationIds(l).length && l.questions.length >= 2).slice(0, 2);
  assert.equal(foundationLessons.length, 2);
  foundationLessons[0].questions.slice(0, 2).forEach((q) => practice(foundationUser.id, q, 2, 10));
  const foundations = () => learningOverview(foundationUser.id, new Date('2026-12-02T12:00:00Z')).skills.find((s) => s.id === 'foundations');
  const native = (lesson, verified) => db.prepare(`INSERT INTO lesson_challenges(user_id,lesson_id,run_id,before_config,after_config,hypothesis,reflection,verified_ids)
    VALUES(?,?,?,'{}','{}','Giả thuyết đã được đối chiếu với mô phỏng.','Kết luận dựa trên tham số, bằng chứng và kết quả luyện tập.',?)`).run(foundationUser.id, lesson.id, crypto.randomUUID(), JSON.stringify(verified));
  assert.equal(foundations().state, 'learning');
  native(foundationLessons[0], verificationIds(foundationLessons[0]));
  assert.equal(foundations().state, 'learning', 'one native challenge does not establish the foundation group');
  native(foundationLessons[1], []);
  assert.equal(foundations().state, 'learning', 'outdated or missing verification cannot count as application evidence');
  db.prepare('UPDATE lesson_challenges SET verified_ids=? WHERE user_id=? AND lesson_id=?').run(JSON.stringify(verificationIds(foundationLessons[1])), foundationUser.id, foundationLessons[1].id);
  assert.equal(foundations().state, 'strong', 'foundations are attainable through two verified native challenges and spaced practice');
  assert.equal(foundations().evidence.nativeVerified, 2);
  assert.equal(foundations().evidence.verifiedLabs, 0);
  practice(foundationUser.id, foundationLessons[0].questions[0], 0, 1);
  assert.equal(foundations().state, 'needs-review');
  console.log('✓ Foundations can become strong through two current native challenge verifications and spaced recall');

  const c = user('learning-week');
  for (const [lesson, at] of [['indexing', '2026-12-01 10:00:00'], ['http-basics', '2026-11-25 10:00:00']]) db.prepare('INSERT INTO progress(user_id,lesson_id,completed_at) VALUES(?,?,?)').run(c.id, lesson, at);
  for (const [day, at] of [['2026-12-01', '2026-12-01 10:00:00'], ['2026-11-24', '2026-11-24 10:00:00']]) db.prepare("INSERT INTO activity(user_id,kind,lesson_id,day,at) VALUES(?,'review','data',?,?)").run(c.id, day, at);
  workshop(c.id, 'sql', '2026-12-01 10:00:00'); workshop(c.id, 'benchmark', '2026-11-24 10:00:00');
  const recap = learningOverview(c.id, new Date('2026-12-02T12:00:00Z'));
  for (const key of ['lessons', 'reviewActivities', 'verifiedLabs', 'activeDays']) { assert.equal(recap.week.current[key], 1); assert.equal(recap.week.previous[key], 1); }
  assert.equal(recap.week.current.start, '2026-11-30');
  assert.equal(recap.week.previous.start, '2026-11-23');
  assert.equal('accuracy' in recap.week.current, false);
  const localMonday = learningOverview(c.id, new Date('2026-11-30T00:30:00Z'));
  assert.equal(localMonday.week.today, '2026-11-30');
  db.prepare("INSERT INTO learning_preferences(user_id,timezone) VALUES(?,'America/Los_Angeles')").run(c.id);
  const localSunday = learningOverview(c.id, new Date('2026-11-30T00:30:00Z'));
  assert.equal(localSunday.week.today, '2026-11-29'); assert.equal(localSunday.week.current.start, '2026-11-23');
  const d = user('learning-return');
  db.prepare("INSERT INTO activity(user_id,kind,lesson_id,day,at) VALUES(?,'visit','indexing','2026-11-20','2026-11-20 10:00:00')").run(d.id);
  const comeback = learningOverview(d.id, new Date('2026-12-02T12:00:00Z')).comeback;
  assert.equal(comeback.active, true); assert.equal(comeback.inactivityDays, 12);
  assert.ok(comeback.minutes <= 6); assert.equal(comeback.session.some((s) => s.kind === 'workshop'), false);
  assert.match(comeback.session[0].href, /^\/practice\?lesson=.+&quick=3$/);
  assert.equal(learningOverview(d.id, new Date('2026-12-02T12:00:00Z')).comeback.inactivityDays, 12, 'opening the dashboard does not reset inactivity');
  console.log('✓ Factual week comparisons, timezone boundaries and a genuinely short comeback linked to three real questions');

  const lesson = getCatalog().find((l) => l.id === 'indexing');
  const failed = lesson.questions[0]; practice(a.id, failed, 0, 1);
  const explain = await request('/tutor', { method: 'POST', body: { lessonId: lesson.id, frameIndex: 2, inputs: lesson.defaults, mode: 'explain' } });
  assert.equal(explain.explanation, lesson.summary); assert.equal(explain.source, 'lesson-catalog');
  assert.equal(explain.question.id, failed.id); assert.equal(explain.question.needsReview, true);
  const hint = await request('/tutor', { method: 'POST', body: { lessonId: lesson.id, frameIndex: 2, inputs: lesson.defaults, mode: 'hint' } });
  const check = await request('/tutor', { method: 'POST', body: { lessonId: lesson.id, frameIndex: 2, inputs: lesson.defaults, mode: 'check' } });
  const tradeoff = await request('/tutor', { method: 'POST', body: { lessonId: lesson.id, frameIndex: 2, inputs: lesson.defaults, mode: 'tradeoff' } });
  assert.equal(new Set([explain.explanation, hint.explanation, check.explanation, tradeoff.explanation]).size, 4);
  await request('/tutor', { method: 'POST', body: { lessonId: 'invented', inputs: {} }, status: 404 });
  await request('/tutor', { method: 'POST', body: { lessonId: lesson.id, frameIndex: -1 }, status: 400 });
  await request('/tutor', { method: 'POST', body: { lessonId: lesson.id, inputs: { arbitrary: 'invented content' } }, status: 400 });
  const other = await request('/tutor', { method: 'POST', body: { lessonId: lesson.id }, who: b });
  assert.equal(other.question.needsReview, false);
  assert.equal(exportLearning(a.id).preferences.selectedStory, 'design-review');
  assert.equal(exportLearning(b.id).stories.length, 0);
  db.prepare('DELETE FROM users WHERE id=?').run(a.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM learning_preferences WHERE user_id=?').get(a.id).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM learning_story_selections WHERE user_id=?').get(a.id).n, 0);
  console.log('✓ Grounded tutor modes, contextual parameter validation, private learner evidence/export and deletion cascade');
} finally {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  const resolved = path.resolve(directory), tempRoot = path.resolve(os.tmpdir()) + path.sep;
  assert.ok(resolved.startsWith(tempRoot) && path.basename(resolved).startsWith('ct-learning-'), 'cleanup stays inside its temporary test directory');
  fs.rmSync(resolved, { recursive: true, force: true });
}
