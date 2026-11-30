// Kiểm thử server không cần tài khoản GitHub: tạo phiên giả trực tiếp trong DB tạm rồi gọi các API.
//   node scripts/test-server.mjs
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ct-test-')), 'test.db');
const PORT = 8799;
const env = {
  ...process.env,
  PORT: String(PORT),
  DATABASE_PATH: dbPath,
  GITHUB_CLIENT_ID: 'test-client',
  GITHUB_CLIENT_SECRET: 'test-secret',
  GOOGLE_CLIENT_ID: 'test-google.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'test-google-secret',
  APP_URL: 'http://localhost:5173',
  SERVE_STATIC: 'false',
};
const proc = spawn(process.execPath, ['server/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
proc.stderr.on('data', (d) => process.stderr.write(d));
await new Promise((ok) => proc.stdout.on('data', (d) => String(d).includes('CodeTrace server') && ok()));

const base = `http://localhost:${PORT}`;
let failed = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${extra ? ` (${extra})` : ''}`);
  if (!cond) failed++;
};

try {
  let r = await fetch(`${base}/api/health`);
  check('GET /api/health', r.ok);

  r = await fetch(`${base}/api/me`);
  check('GET /api/me khi chưa đăng nhập → 401', r.status === 401);

  r = await fetch(`${base}/auth/github?return=/path`, { redirect: 'manual' });
  const loc = r.headers.get('location') ?? '';
  check('GET /auth/github → chuyển sang GitHub kèm state', r.status === 302 && loc.startsWith('https://github.com/login/oauth/authorize') && loc.includes('state='));
  check('… có cookie ct_oauth_state HttpOnly', /ct_oauth_state=.*HttpOnly/i.test(r.headers.get('set-cookie') ?? ''));

  r = await fetch(`${base}/auth/github/callback?code=x&state=sai`, { redirect: 'manual' });
  check('Callback với state sai → 400', r.status === 400);

  r = await fetch(`${base}/auth/github?return=https://evil.example`, { redirect: 'manual' });
  const db = new DatabaseSync(dbPath);
  const lastState = db.prepare('SELECT return_to FROM oauth_states ORDER BY rowid DESC LIMIT 1').get();
  check('return_to ngoài site bị thay bằng "/" (chống open redirect)', lastState?.return_to === '/');

  // Tạo người dùng + phiên giả
  db.prepare("INSERT INTO users (login, name) VALUES ('tester', 'Tester')").run();
  db.prepare("INSERT INTO identities (provider, subject, user_id) VALUES ('github', '42', 1)").run();
  const token = crypto.randomBytes(32).toString('base64url');
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, 1, datetime('now', '+1 day'))").run(hash);
  const cookie = { Cookie: `ct_session=${token}` };

  r = await fetch(`${base}/api/me`, { headers: cookie });
  const me = await r.json();
  check('GET /api/me với phiên hợp lệ', r.ok && me.user?.login === 'tester');

  r = await fetch(`${base}/api/progress/tcp-udp`, { method: 'PUT', headers: cookie });
  check('PUT thiếu header X-CodeTrace → 403 (chống CSRF)', r.status === 403);

  const h = { ...cookie, 'X-CodeTrace': '1', 'Content-Type': 'application/json' };
  r = await fetch(`${base}/api/progress/tcp-udp`, { method: 'PUT', headers: h });
  check('PUT /api/progress/tcp-udp → 204', r.status === 204);
  r = await fetch(`${base}/api/progress/tcp-udp`, { method: 'PUT', headers: h });
  check('PUT lặp lại vẫn 204 (idempotent)', r.status === 204);

  r = await fetch(`${base}/api/progress/sync`, { method: 'POST', headers: h, body: JSON.stringify({ done: ['dns', 'nat', 'tcp-udp', '../bad'], lastLesson: 'nat' }) });
  const synced = await r.json();
  const ids = synced.done?.map((d) => d.lessonId).sort().join(',');
  check('POST /api/progress/sync gộp và bỏ id không hợp lệ', ids === 'dns,nat,tcp-udp', ids);
  check('… lưu bài đang học', synced.lastLesson === 'nat');

  r = await fetch(`${base}/api/last-lesson`, { method: 'PUT', headers: h, body: JSON.stringify({ lessonId: 'kafka' }) });
  r = await fetch(`${base}/api/progress`, { headers: cookie });
  const prog = await r.json();
  check('PUT /api/last-lesson rồi GET /api/progress', prog.lastLesson === 'kafka' && prog.done.length === 3);

  // ---- Đăng nhập Google (OIDC + PKCE) ----
  r = await fetch(`${base}/api/health`);
  const hp = (await r.json()).providers;
  check('Health báo cả GitHub và Google đang bật', hp?.github === true && hp?.google === true);
  r = await fetch(`${base}/auth/google?return=/path`, { redirect: 'manual' });
  const gloc = new URL(r.headers.get('location') ?? 'http://x');
  check(
    'GET /auth/google → Google, có state, nonce và PKCE S256',
    r.status === 302 &&
      gloc.host === 'accounts.google.com' &&
      gloc.searchParams.get('scope') === 'openid email profile' &&
      gloc.searchParams.get('code_challenge_method') === 'S256' &&
      Boolean(gloc.searchParams.get('code_challenge')) &&
      Boolean(gloc.searchParams.get('nonce')) &&
      Boolean(gloc.searchParams.get('state')),
  );
  const gState = db.prepare("SELECT code_verifier, nonce FROM oauth_states WHERE provider = 'google' ORDER BY rowid DESC LIMIT 1").get();
  const expectChallenge = crypto.createHash('sha256').update(gState.code_verifier).digest('base64url');
  check('code_challenge = SHA-256(code_verifier) lưu ở server', gloc.searchParams.get('code_challenge') === expectChallenge);
  r = await fetch(`${base}/auth/google/callback?code=x&state=sai`, { redirect: 'manual' });
  check('Google callback với state sai → 400', r.status === 400);
  r = await fetch(`${base}/auth/google?link=1`, { redirect: 'manual', headers: cookie });
  const linkRow = db.prepare("SELECT link_user_id FROM oauth_states WHERE provider = 'google' ORDER BY rowid DESC LIMIT 1").get();
  check('Liên kết Google khi đang đăng nhập: ghi nhớ tài khoản cần liên kết', linkRow?.link_user_id === 1);
  r = await fetch(`${base}/api/me`, { headers: cookie });
  check('GET /api/me liệt kê cách đăng nhập đã liên kết', JSON.stringify((await r.json()).user?.linked) === '["github"]');
  r = await fetch(`${base}/api/me/identities/github`, { method: 'DELETE', headers: { ...cookie, 'X-CodeTrace': '1' } });
  check('Không cho gỡ cách đăng nhập cuối cùng → 409', r.status === 409);

  // ---- Tính năng cho người đã đăng nhập ----
  r = await fetch(`${base}/api/me/bookmarks/dns`, { method: 'PUT', headers: h });
  r = await fetch(`${base}/api/me/bookmarks`, { headers: cookie });
  check('Bookmark: lưu rồi đọc lại', JSON.stringify(await r.json()) === '["dns"]');

  r = await fetch(`${base}/api/me/notes/dns`, { method: 'PUT', headers: h, body: JSON.stringify({ body: 'Ghi chú: resolver hỏi root trước' }) });
  r = await fetch(`${base}/api/me/notes/dns`, { headers: cookie });
  check('Ghi chú: lưu rồi đọc lại', (await r.json()).body.includes('resolver'));
  r = await fetch(`${base}/api/me/notes/dns`, { method: 'PUT', headers: h, body: JSON.stringify({ body: 'x'.repeat(20_001) }) });
  check('Ghi chú quá dài → 413', r.status === 413);

  // ---- Luyện tập có đáp án ----
  const P = `${base}/api/me/practice/data.lost-update`;
  r = await fetch(P, { method: 'PUT', headers: h, body: JSON.stringify({ result: 2, choice: 1 }) });
  let pr = await r.json();
  check('Luyện tập: đúng lần đầu → ôn lại sau 4 ngày', r.ok && pr.result === 2 && pr.phase === 'data' && pr.interval === 4 && pr.attempts === 1 && pr.correct === 1, JSON.stringify(pr));
  r = await fetch(P, { method: 'PUT', headers: h, body: JSON.stringify({ result: 2, choice: 1 }) });
  pr = await r.json();
  check('Làm lại trong cùng ngày không cộng dồn khoảng cách', pr.interval === 4 && pr.attempts === 2, JSON.stringify(pr));
  // Giả lập lần làm trước là 5 ngày trước: lần này phải giãn ×2.5
  db.prepare("UPDATE practice SET updated_at = datetime('now', '-5 days'), due_day = date('now', 'localtime', '-1 day')").run();
  r = await fetch(`${base}/api/me/practice`, { headers: cookie });
  const prList = await r.json();
  check('GET practice có "today" và mục đến hạn', typeof prList.today === 'string' && prList.items[0]?.dueDay < prList.today);
  r = await fetch(P, { method: 'PUT', headers: h, body: JSON.stringify({ result: 2, choice: 1 }) });
  pr = await r.json();
  check('Ôn đúng hạn và vẫn đúng → khoảng cách ×2.5 (10 ngày)', pr.interval === 10 && pr.dueDay > prList.today, JSON.stringify(pr));
  r = await fetch(P, { method: 'PUT', headers: h, body: JSON.stringify({ result: 0, choice: 2 }) });
  pr = await r.json();
  check('Làm sai → ôn lại ngày mai', pr.interval === 1 && pr.result === 0 && pr.correct === 3, JSON.stringify(pr));
  r = await fetch(`${base}/api/me/practice/data.open-q`, { method: 'PUT', headers: h, body: JSON.stringify({ result: 1, score: 0.6, answer: 'Cần SERIALIZABLE hoặc khoá' }) });
  pr = await r.json();
  check('Câu mở: lưu điểm và câu trả lời', pr.score === 0.6 && pr.answer.includes('SERIALIZABLE') && pr.interval === 2, JSON.stringify(pr));
  r = await fetch(`${base}/api/me/practice/data.open-q`, { method: 'PUT', headers: h, body: JSON.stringify({ result: 2, score: 1 }) });
  pr = await r.json();
  check('Làm lại câu mở không gửi câu trả lời thì giữ câu cũ', pr.answer?.includes('SERIALIZABLE'), JSON.stringify(pr));
  for (const [body, name] of [
    [{ result: 7 }, 'kết quả sai'],
    [{ result: 1, score: 2 }, 'điểm > 1'],
    [{ result: 1, choice: -1 }, 'lựa chọn âm'],
  ]) {
    r = await fetch(P, { method: 'PUT', headers: h, body: JSON.stringify(body) });
    check(`Luyện tập: ${name} → 400`, r.status === 400);
  }
  r = await fetch(`${base}/api/me/practice/khong-co-cham`, { method: 'PUT', headers: h, body: JSON.stringify({ result: 1 }) });
  check('Luyện tập: id sai dạng → 400', r.status === 400);
  r = await fetch(`${base}/api/me/practice/data.open-q`, { method: 'PUT', headers: h, body: JSON.stringify({ result: 1, answer: 'x'.repeat(5001) }) });
  check('Luyện tập: câu trả lời quá dài → 413', r.status === 413);
  check(
    'Luyện tập được ghi vào nhật ký hoạt động',
    db.prepare("SELECT COUNT(*) AS n FROM activity WHERE kind = 'review' AND lesson_id = 'data'").get().n === 1,
  );

  // ---- Thời gian học ----
  r = await fetch(`${base}/api/me/time`, { method: 'POST', headers: h, body: JSON.stringify({ lessonId: 'dns', seconds: 60 }) });
  check('Ghi thời gian học → 204', r.status === 204);
  await fetch(`${base}/api/me/time`, { method: 'POST', headers: h, body: JSON.stringify({ lessonId: 'dns', seconds: 45 }) });
  r = await fetch(`${base}/api/me/time`, { method: 'POST', headers: h, body: JSON.stringify({ lessonId: 'dns', seconds: 9999 }) });
  check('Thời gian một lần gửi quá lớn → 400', r.status === 400);
  db.prepare("UPDATE study_time SET seconds = 14390 WHERE lesson_id = 'dns'").run();
  await fetch(`${base}/api/me/time`, { method: 'POST', headers: h, body: JSON.stringify({ lessonId: 'dns', seconds: 60 }) });
  check('Mỗi bài mỗi ngày tối đa 4 giờ', db.prepare("SELECT seconds FROM study_time WHERE lesson_id = 'dns'").get().seconds === 14400);
  db.prepare("UPDATE study_time SET seconds = 105 WHERE lesson_id = 'dns'").run();

  // ---- Mục tiêu ----
  r = await fetch(`${base}/api/me/goal`, { method: 'PUT', headers: h, body: JSON.stringify({ weeklyGoal: 5, goalDate: '2027-06-30' }) });
  check('Đặt mục tiêu → 204', r.status === 204);
  r = await fetch(`${base}/api/me/goal`, { method: 'PUT', headers: h, body: JSON.stringify({ weeklyGoal: 99, goalDate: null }) });
  check('Mục tiêu tuần ngoài khoảng → 400', r.status === 400);
  r = await fetch(`${base}/api/me/goal`, { method: 'PUT', headers: h, body: JSON.stringify({ weeklyGoal: 2, goalDate: 'mai' }) });
  check('Ngày mục tiêu sai định dạng → 400', r.status === 400);

  // ---- Thiết bị đăng nhập ----
  const tokenB = crypto.randomBytes(32).toString('base64url');
  const hashB = crypto.createHash('sha256').update(tokenB).digest('hex');
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, user_agent) VALUES (?, 1, datetime('now', '+1 day'), 'Mozilla/5.0 (iPhone) Safari/604.1')").run(hashB);
  r = await fetch(`${base}/api/me/sessions`, { headers: cookie });
  let sess = await r.json();
  check('Danh sách thiết bị: 2 phiên, đánh dấu phiên hiện tại', sess.length === 2 && sess.filter((s) => s.current).length === 1);
  check('… không lộ mã băm đầy đủ của token', sess.every((s) => s.id.length === 16 && !('token_hash' in s)));
  const cur = sess.find((s) => s.current);
  r = await fetch(`${base}/api/me/sessions/${cur.id}`, { method: 'DELETE', headers: h });
  check('Không tự xoá phiên hiện tại qua API thiết bị → 409', r.status === 409);
  r = await fetch(`${base}/api/me/sessions`, { method: 'DELETE', headers: h });
  check('Đăng xuất mọi thiết bị khác', (await r.json()).removed === 1);
  r = await fetch(`${base}/api/me`, { headers: { Cookie: `ct_session=${tokenB}` } });
  check('… phiên của thiết bị kia hết hiệu lực', r.status === 401);
  r = await fetch(`${base}/api/me`, { headers: cookie });
  check('… phiên hiện tại vẫn dùng được', r.ok);

  r = await fetch(`${base}/api/me/summary`, { headers: cookie });
  const sum = await r.json();
  check('Hồ sơ: có streak ≥ 1 sau khi học hôm nay', sum.streak?.current >= 1, JSON.stringify(sum.streak));
  check('Hồ sơ: có bookmark, ghi chú, luyện tập', sum.bookmarks.length === 1 && sum.notes.length === 1 && sum.practice.length === 2);
  check('Hồ sơ: mục tiêu và tuần này', sum.user.weeklyGoal === 5 && sum.user.goalDate === '2027-06-30' && sum.week.done === 3, JSON.stringify(sum.week));
  check('Hồ sơ: thời gian học', sum.totalSeconds === 105 && sum.week.seconds === 105 && sum.topLessons[0]?.lessonId === 'dns');
  check('Hồ sơ: thống kê luyện tập', sum.review.tried === 2 && sum.review.attempts === 6 && sum.review.correct === 4, JSON.stringify(sum.review));

  r = await fetch(`${base}/api/me/notes`, { headers: cookie });
  const allNotes = await r.json();
  check('Sổ ghi chú: lấy toàn bộ nội dung', allNotes.length === 1 && allNotes[0].body.includes('resolver'));

  r = await fetch(`${base}/api/me/export`, { headers: cookie });
  const exp = await r.json();
  check(
    'Xuất dữ liệu: có đủ các phần',
    exp.user?.login === 'tester' && exp.notes.length === 1 && Array.isArray(exp.activity) && exp.practice.length === 2 && exp.studyTime.length === 1,
  );

  r = await fetch(`${base}/api/me/summary`);
  check('API hồ sơ khi chưa đăng nhập → 401', r.status === 401);

  const stored = db.prepare('SELECT token_hash FROM sessions').get();
  check('DB chỉ lưu mã băm của token, không lưu token gốc', stored.token_hash === hash && stored.token_hash !== token);

  r = await fetch(`${base}/auth/logout`, { method: 'POST', headers: cookie });
  r = await fetch(`${base}/api/me`, { headers: cookie });
  check('Sau khi đăng xuất, phiên cũ hết hiệu lực', r.status === 401);

  // Xoá tài khoản (đăng nhập lại bằng phiên mới)
  const token2 = crypto.randomBytes(32).toString('base64url');
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, 1, datetime('now', '+1 day'))").run(
    crypto.createHash('sha256').update(token2).digest('hex'),
  );
  const h2 = { Cookie: `ct_session=${token2}`, 'X-CodeTrace': '1', 'Content-Type': 'application/json' };
  r = await fetch(`${base}/api/me/account`, { method: 'DELETE', headers: h2, body: JSON.stringify({ confirm: 'sai-ten' }) });
  check('Xoá tài khoản khi xác nhận sai → 400', r.status === 400);
  r = await fetch(`${base}/api/me/account`, { method: 'DELETE', headers: h2, body: JSON.stringify({ confirm: 'tester' }) });
  const left = ['users', 'identities', 'sessions', 'progress', 'activity', 'bookmarks', 'notes', 'self_checks', 'answers', 'practice', 'study_time'].map(
    (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n,
  );
  check('Xoá tài khoản xoá sạch mọi dữ liệu liên quan', r.status === 204 && left.every((n) => n === 0), left.join(','));
  db.close();
} finally {
  proc.kill();
}
console.log(failed ? `\n${failed} kiểm thử thất bại` : '\nTất cả kiểm thử đều qua');
process.exit(failed ? 1 : 0);
