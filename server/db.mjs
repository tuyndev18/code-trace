// SQLite (module node:sqlite có sẵn trong Node) + migration theo PRAGMA user_version.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.mjs';

fs.mkdirSync(path.dirname(config.databasePath), { recursive: true });

export const db = new DatabaseSync(config.databasePath);
db.exec(`
  PRAGMA journal_mode = WAL;      -- đọc không chặn ghi
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
`);

/** Mỗi phần tử là một bước nâng cấp schema; chỉ thêm vào cuối, không sửa bước cũ. */
const MIGRATIONS = [
  `
  CREATE TABLE users (
    id            INTEGER PRIMARY KEY,
    github_id     INTEGER NOT NULL UNIQUE,
    login         TEXT    NOT NULL,
    name          TEXT,
    avatar_url    TEXT,
    last_lesson   TEXT,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    last_login_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  -- Chỉ lưu mã băm SHA-256 của token phiên, không lưu token gốc
  CREATE TABLE sessions (
    token_hash  TEXT    PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    expires_at  TEXT    NOT NULL,
    user_agent  TEXT
  );
  CREATE INDEX sessions_user ON sessions(user_id);

  -- state của OAuth (chống CSRF ở bước callback), sống tối đa 10 phút
  CREATE TABLE oauth_states (
    state       TEXT PRIMARY KEY,
    return_to   TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE progress (
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lesson_id    TEXT    NOT NULL,
    completed_at TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, lesson_id)
  );
  `,
  // v2: tính năng cho người học đã đăng nhập
  `
  -- Nhật ký hoạt động: mở bài (visit) và hoàn thành (done); dùng cho streak, lịch học, hoạt động gần đây.
  -- day = ngày theo giờ máy chủ; mỗi (user, loại, bài, ngày) chỉ ghi một lần.
  CREATE TABLE activity (
    user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind      TEXT    NOT NULL CHECK (kind IN ('visit', 'done')),
    lesson_id TEXT    NOT NULL,
    day       TEXT    NOT NULL DEFAULT (date('now', 'localtime')),
    at        TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, kind, lesson_id, day)
  );
  CREATE INDEX activity_user_day ON activity(user_id, day);

  CREATE TABLE bookmarks (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lesson_id  TEXT    NOT NULL,
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, lesson_id)
  );

  CREATE TABLE notes (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lesson_id  TEXT    NOT NULL,
    body       TEXT    NOT NULL,
    updated_at TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, lesson_id)
  );

  -- Tự đánh giá câu hỏi tự kiểm tra của từng chặng: 0 chưa nắm, 1 tạm, 2 tự tin
  CREATE TABLE self_checks (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    phase_key  TEXT    NOT NULL,
    q_index    INTEGER NOT NULL,
    confidence INTEGER NOT NULL CHECK (confidence BETWEEN 0 AND 2),
    updated_at TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, phase_key, q_index)
  );
  `,
];

// v3: nhiều cách đăng nhập (GitHub, Google) cho một tài khoản.
// users không còn gắn cứng với github_id; danh tính chuyển sang bảng identities.
// Phải dựng lại bảng users, nên chạy với foreign_keys tắt (nếu không DROP sẽ xoá dây chuyền dữ liệu con).
MIGRATIONS.push({
  foreignKeysOff: true,
  sql: `
  CREATE TABLE users_v3 (
    id            INTEGER PRIMARY KEY,
    login         TEXT    NOT NULL,
    name          TEXT,
    email         TEXT,
    avatar_url    TEXT,
    last_lesson   TEXT,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    last_login_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );
  INSERT INTO users_v3 (id, login, name, avatar_url, last_lesson, created_at, last_login_at)
    SELECT id, login, name, avatar_url, last_lesson, created_at, last_login_at FROM users;

  CREATE TABLE identities (
    provider   TEXT    NOT NULL CHECK (provider IN ('github', 'google')),
    subject    TEXT    NOT NULL,            -- id người dùng phía nhà cung cấp (GitHub id, Google sub)
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email      TEXT,
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (provider, subject)
  );
  INSERT INTO identities (provider, subject, user_id) SELECT 'github', CAST(github_id AS TEXT), id FROM users;
  CREATE INDEX identities_user ON identities(user_id);

  DROP TABLE users;
  ALTER TABLE users_v3 RENAME TO users;

  -- OAuth: biết state thuộc nhà cung cấp nào, PKCE verifier, nonce (OIDC) và có phải đang liên kết thêm tài khoản không
  ALTER TABLE oauth_states ADD COLUMN provider TEXT NOT NULL DEFAULT 'github';
  ALTER TABLE oauth_states ADD COLUMN code_verifier TEXT;
  ALTER TABLE oauth_states ADD COLUMN nonce TEXT;
  ALTER TABLE oauth_states ADD COLUMN link_user_id INTEGER;
  `,
});

// v4: lộ trình chia lại 4 cấp độ (Fresher/Junior/Middle/Senior, 18 chặng) + tính năng học tập mới.
// Tự đánh giá lưu theo (chặng, vị trí câu hỏi) nên phải ánh xạ câu hỏi cũ sang chặng/vị trí mới (xem src/lessons/track.ts).
const PHASE_REMAP = [
  // [key cũ, vị trí cũ, key mới, vị trí mới]; câu không có trong danh sách giữ nguyên
  ['foundation', 1, 'net-transport', 3],
  ['foundation', 2, 'foundation', 1],
  ['foundation', 3, 'foundation', 2],
  ['foundation', 4, 'net-transport', 4],
  ['net-transport', 0, 'web-basics', 1],
  ['net-transport', 1, 'net-transport', 0],
  ['net-transport', 2, 'net-transport', 1],
  ['net-transport', 3, 'net-transport', 2],
  ['api', 3, 'api-advanced', 0],
  ['api', 4, 'api-advanced', 1],
  ['data', 1, 'data-advanced', 0],
  ['data', 2, 'data', 1],
  ['data', 3, 'data', 2],
  ['container', 0, 'docker', 0],
  ['container', 1, 'docker', 1],
  ['container', 2, 'container', 0],
  ['container', 3, 'container', 1],
  ['scale', 3, 'data-scale', 0],
  ['async', 0, 'reliability', 3],
  ['async', 1, 'async', 0],
  ['async', 2, 'async', 1],
  ['async', 3, 'async', 2],
  ['reliability', 3, 'container', 3],
  ['observability', 3, 'platform', 0],
];
MIGRATIONS.push(`
  -- 1) Ánh xạ tự đánh giá sang lộ trình mới (dựng bảng mới để tránh đụng khoá chính khi đổi chỗ)
  CREATE TEMP TABLE phase_remap (old_key TEXT, old_q INTEGER, new_key TEXT, new_q INTEGER);
  INSERT INTO phase_remap VALUES ${PHASE_REMAP.map(([a, b, c, d]) => `('${a}', ${b}, '${c}', ${d})`).join(', ')};

  -- Ôn tập ngắt quãng: interval_days = khoảng cách tới lần ôn sau, due_day = ngày đến hạn,
  -- prev_interval = khoảng cách trước lần chấm gần nhất (để chấm lại trong cùng ngày không cộng dồn), reviews = số lần đã chấm
  CREATE TABLE self_checks_v4 (
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    phase_key     TEXT    NOT NULL,
    q_index       INTEGER NOT NULL,
    confidence    INTEGER NOT NULL CHECK (confidence BETWEEN 0 AND 2),
    updated_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    interval_days INTEGER NOT NULL DEFAULT 1,
    prev_interval INTEGER NOT NULL DEFAULT 0,
    due_day       TEXT    NOT NULL DEFAULT (date('now', 'localtime', '+1 day')),
    reviews       INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (user_id, phase_key, q_index)
  );
  INSERT INTO self_checks_v4 (user_id, phase_key, q_index, confidence, updated_at, interval_days, due_day)
    SELECT s.user_id, COALESCE(m.new_key, s.phase_key), COALESCE(m.new_q, s.q_index), s.confidence, s.updated_at,
           CASE s.confidence WHEN 0 THEN 1 WHEN 1 THEN 3 ELSE 7 END,
           date(s.updated_at, 'localtime', '+' || (CASE s.confidence WHEN 0 THEN 1 WHEN 1 THEN 3 ELSE 7 END) || ' days')
      FROM self_checks s LEFT JOIN phase_remap m ON m.old_key = s.phase_key AND m.old_q = s.q_index;
  DROP TABLE self_checks;
  ALTER TABLE self_checks_v4 RENAME TO self_checks;
  CREATE INDEX self_checks_due ON self_checks(user_id, due_day);
  DROP TABLE phase_remap;

  -- 2) Câu trả lời của chính người học cho từng câu hỏi tự kiểm tra (mặt sau của thẻ ôn tập)
  CREATE TABLE answers (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    phase_key  TEXT    NOT NULL,
    q_index    INTEGER NOT NULL,
    body       TEXT    NOT NULL,
    updated_at TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, phase_key, q_index)
  );

  -- 3) Nhật ký hoạt động thêm loại 'review' (ôn tập; lesson_id = key của chặng). Phải dựng lại bảng để đổi CHECK.
  CREATE TABLE activity_v4 (
    user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind      TEXT    NOT NULL CHECK (kind IN ('visit', 'done', 'review')),
    lesson_id TEXT    NOT NULL,
    day       TEXT    NOT NULL DEFAULT (date('now', 'localtime')),
    at        TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, kind, lesson_id, day)
  );
  INSERT INTO activity_v4 SELECT user_id, kind, lesson_id, day, at FROM activity;
  DROP TABLE activity;
  ALTER TABLE activity_v4 RENAME TO activity;
  CREATE INDEX activity_user_day ON activity(user_id, day);

  -- 4) Thời gian học thực tế (giây) theo ngày và bài
  CREATE TABLE study_time (
    user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day       TEXT    NOT NULL,
    lesson_id TEXT    NOT NULL,
    seconds   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day, lesson_id)
  );

  -- 5) Mục tiêu: số bài mỗi tuần (0 = chưa đặt) và ngày muốn hoàn thành lộ trình
  ALTER TABLE users ADD COLUMN weekly_goal INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN goal_date TEXT;

  -- 6) Thiết bị đăng nhập: lần cuối phiên được dùng
  ALTER TABLE sessions ADD COLUMN last_seen_at TEXT;
`);

// v5: Luyện tập có đáp án (thay cho tự chấm mức tự tin). Bảng self_checks/answers cũ giữ nguyên để xuất dữ liệu, không dùng nữa.
MIGRATIONS.push(`
  -- Mỗi dòng = kết quả gần nhất của người học với một mục luyện tập (id ổn định trong src/practice/*.ts).
  -- result: 0 sai / 1 đúng một phần / 2 đúng. score: tỉ lệ ý chính đã nêu (câu mở), NULL với trắc nghiệm.
  -- choice: lựa chọn gần nhất (trắc nghiệm). answer: câu trả lời tự viết gần nhất (câu mở).
  -- attempts/correct: số lần làm / số lần đúng hoàn toàn. Lịch ôn như self_checks (interval_days, prev_interval, due_day).
  CREATE TABLE practice (
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_id       TEXT    NOT NULL,
    phase_key     TEXT    NOT NULL,
    result        INTEGER NOT NULL CHECK (result BETWEEN 0 AND 2),
    score         REAL,
    choice        INTEGER,
    answer        TEXT,
    attempts      INTEGER NOT NULL DEFAULT 1,
    correct       INTEGER NOT NULL DEFAULT 0,
    interval_days INTEGER NOT NULL DEFAULT 1,
    prev_interval INTEGER NOT NULL DEFAULT 0,
    due_day       TEXT    NOT NULL,
    updated_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, item_id)
  );
  CREATE INDEX practice_due ON practice(user_id, due_day);
`);

// v6: Experiments are immutable observations; reflection completes a successful challenge.
MIGRATIONS.push(`
  CREATE TABLE challenge_attempts (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    attempt_id TEXT NOT NULL,
    challenge_id TEXT NOT NULL,
    variant TEXT NOT NULL CHECK (variant IN ('base', 'transfer')),
    config TEXT NOT NULL,
    hypothesis TEXT NOT NULL,
    prediction TEXT NOT NULL,
    hints INTEGER NOT NULL DEFAULT 0,
    result TEXT NOT NULL,
    passed INTEGER NOT NULL,
    reflection TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at TEXT,
    PRIMARY KEY (user_id, attempt_id)
  );
  CREATE INDEX challenge_history ON challenge_attempts(user_id, challenge_id, created_at);
`);

MIGRATIONS.push(`
  CREATE TABLE lesson_challenges (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lesson_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    before_config TEXT NOT NULL,
    after_config TEXT NOT NULL,
    hypothesis TEXT NOT NULL,
    reflection TEXT NOT NULL,
    verified_ids TEXT NOT NULL,
    completed_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, lesson_id)
  );
`);

MIGRATIONS.push(`
  CREATE TABLE incident_runs (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    run_id TEXT NOT NULL,
    incident_id TEXT NOT NULL,
    state TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at TEXT,
    PRIMARY KEY (user_id, run_id)
  );
  CREATE INDEX incident_history ON incident_runs(user_id, incident_id, updated_at);
`);

// v9: authenticated workbench runs, story selection and personal learning preferences.
MIGRATIONS.push(`
  CREATE TABLE IF NOT EXISTS workshop_runs (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lab_id TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    completed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS workshop_runs_user ON workshop_runs(user_id, updated_at);
  CREATE TABLE IF NOT EXISTS learning_preferences (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    timezone TEXT NOT NULL DEFAULT 'Asia/Bangkok',
    weekly_minutes INTEGER NOT NULL DEFAULT 90,
    selected_story TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS learning_story_selections (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    story_id TEXT NOT NULL,
    started_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, story_id)
  );
`);

function migrate() {
  const current = Number(db.prepare('PRAGMA user_version').get().user_version);
  for (let v = current; v < MIGRATIONS.length; v++) {
    const m = typeof MIGRATIONS[v] === 'string' ? { sql: MIGRATIONS[v] } : MIGRATIONS[v];
    // PRAGMA foreign_keys không đổi được bên trong transaction
    if (m.foreignKeysOff) db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      if (m.foreignKeysOff) {
        const broken = db.prepare('PRAGMA foreign_key_check').all();
        if (broken.length) throw new Error(`migration v${v + 1}: vi phạm khoá ngoại ${JSON.stringify(broken.slice(0, 3))}`);
      }
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    } finally {
      if (m.foreignKeysOff) db.exec('PRAGMA foreign_keys = ON');
    }
  }
}
migrate();

/** Chạy fn trong một transaction. */
export function tx(fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** Dọn phiên hết hạn và state OAuth cũ. */
export function cleanup() {
  db.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')").run();
  db.prepare("DELETE FROM sessions WHERE COALESCE(last_seen_at, created_at) < datetime('now', ?)").run(`-${config.session.idleDays} days`);
  db.prepare("DELETE FROM oauth_states WHERE created_at < datetime('now', '-10 minutes')").run();
}
