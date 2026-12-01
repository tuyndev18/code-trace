import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Claim = 'naive' | 'forupdate' | 'skip';
type Fault = 'none' | 'transient' | 'crash';
type RunKind = 'ok' | 'dup' | 'fail' | 'dead' | 'crash' | 'idem' | 'wait';
type JobStatus = 'pending' | 'running' | 'done' | 'dead';

interface Run {
  w: number;
  job: number;
  from: number;
  to: number;
  kind: RunKind;
}
interface Snap {
  t: number;
  status: JobStatus;
  attempts: number;
  runAt: number;
  owner: number | null;
  lease: number | null;
  lock: boolean;
}
interface Sim {
  n: number;
  runs: Run[];
  hist: Snap[][];
  deaths: { w: number; t: number }[];
  records: { job: number; t: number }[];
  end: number;
}

interface JobRow {
  id: number;
  user: string;
  status: string;
  att: number;
  runAt: string;
  by: string;
  tone: Tone;
  hl?: boolean;
}
interface WRow {
  label: string;
  tone: Tone;
  dead: boolean;
}
interface S {
  api: { sub: string; segs: { ms: number; tone: Tone }[]; scale: number; l1: string; l2: string; tone: Tone; active: boolean };
  smtp: { l1: string; l2: string; tone: Tone; active: boolean };
  users: number;
  sentRows: number;
  dbActive: boolean;
  jobs: JobRow[] | null;
  sql: string[];
  sqlTone: Tone;
  workers: WRow[];
  inbox: number[] | null;
  gantt: { bars: Run[]; T: number; axis: number; n: number } | null;
  stat: { text: string; tone: Tone };
}

const NAMES = ['an', 'binh', 'chi', 'dung', 'em', 'giang'];
const BASE = [2.0, 1.8, 2.2, 1.9, 2.1, 2.0]; // giây SMTP cho từng job
const SPEED = [1, 1.1, 0.9, 1.05]; // mỗi worker nhanh chậm khác nhau một chút
const START = [0, 0.001, 0.004, 0.0075]; // thời điểm worker bắt đầu vòng lặp
const LEASE = 30;
const BACKOFF = 5;
const CLAIM = 0.003; // một câu claim: ~3 ms

const fx = (t: number) => t.toFixed(1).replace('.', ',');
const clock = (t: number) => {
  const sec = Math.floor(t + 1e-9);
  return `10:${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
};

function simulate(claim: Claim, fault: Fault, n: number): Sim {
  const J = BASE.map((_, i) => ({
    id: i + 1,
    status: 'pending' as JobStatus,
    attempts: 0,
    tries: 0,
    runAt: 0,
    owner: null as number | null,
    lease: null as number | null,
    visibleAt: 0,
    lockEnd: 0,
    recorded: false,
  }));
  type J0 = (typeof J)[number];
  const hist: Snap[][] = J.map(() => [{ t: 0, status: 'pending', attempts: 0, runAt: 0, owner: null, lease: null, lock: false }]);
  const snap = (j: J0, t: number, lock = false) =>
    hist[j.id - 1].push({ t, status: j.status, attempts: j.attempts, runAt: j.runAt, owner: j.owner, lease: j.lease, lock });
  const W = Array.from({ length: n }, (_, i) => ({ i, free: START[i], alive: true, cur: null as null | { j: J0; kind: RunKind } }));
  const runs: Run[] = [];
  const deaths: { w: number; t: number }[] = [];
  const records: { job: number; t: number }[] = [];
  let eps = 0;

  for (let guard = 0; guard < 3000; guard++) {
    const live = W.filter((w) => w.alive && w.free < Infinity);
    if (!live.length) break;
    const w = live.reduce((a, b) => (b.free < a.free ? b : a));
    const t = w.free;

    // 1. Kết thúc việc đang làm
    if (w.cur) {
      const { j, kind } = w.cur;
      w.cur = null;
      if (kind === 'ok' || kind === 'idem') {
        if (kind === 'ok' && !j.recorded) {
          j.recorded = true;
          records.push({ job: j.id, t });
        }
        if (j.status !== 'done') {
          j.status = 'done';
          j.owner = null;
          j.lease = null;
          j.lockEnd = t;
          snap(j, t);
        }
      } else if (kind === 'fail') {
        if (claim === 'forupdate') j.attempts++;
        j.status = 'pending';
        j.runAt = t + BACKOFF * 2 ** (j.attempts - 1);
        j.owner = null;
        j.lease = null;
        j.lockEnd = t;
        snap(j, t);
      } else if (kind === 'dead') {
        if (claim === 'forupdate') j.attempts++;
        j.status = 'dead';
        j.owner = null;
        j.lease = null;
        j.lockEnd = t;
        snap(j, t);
      } else if (kind === 'crash') {
        w.alive = false;
        deaths.push({ w: w.i, t });
        if (claim === 'forupdate') {
          // kết nối đứt → Postgres rollback: job về pending, dấu "đã gửi" cũng mất
          j.status = 'pending';
          j.owner = null;
          j.lockEnd = t;
          snap(j, t);
        } else {
          j.recorded = true; // đã ghi sent_emails rồi mới chết, chưa kịp đánh dấu done
          records.push({ job: j.id, t });
        }
        continue;
      }
      w.free = t + 0.002; // COMMIT + câu claim mới: một vòng mạng
      continue;
    }

    if (t > 60 || J.every((j) => j.status === 'done' || j.status === 'dead')) {
      w.free = Infinity;
      continue;
    }

    // 2. Tìm việc
    let picked: J0 | null = null;
    let blocked: J0 | null = null;
    for (const j of J) {
      if (claim === 'forupdate') {
        if (j.status !== 'pending' || j.runAt > t) continue;
        if (j.owner !== null && j.lockEnd > t) blocked = j; // hàng đầu tiên khớp đang bị khoá → đứng chờ
        else picked = j;
        break;
      }
      const ready = (j.status === 'pending' && j.runAt <= t) || (j.status === 'running' && j.lease !== null && j.lease <= t);
      const racing = claim === 'naive' && j.status === 'running' && j.visibleAt > t; // UPDATE của người khác chưa commit
      if (ready || racing) {
        picked = j;
        break;
      }
    }
    if (blocked) {
      eps += 1e-5;
      runs.push({ w: w.i, job: blocked.id, from: t, to: blocked.lockEnd, kind: 'wait' });
      w.free = blocked.lockEnd + eps;
      continue;
    }
    if (!picked) {
      w.free = t + 1; // hết việc: nghỉ 1 s rồi hỏi lại
      continue;
    }

    // 3. Nhận việc
    const j = picked;
    j.tries++;
    let kind: RunKind = 'ok';
    let dur = BASE[j.id - 1] * SPEED[w.i];
    if (j.recorded) {
      kind = 'idem';
      dur = 0.05;
    } else if (fault === 'transient' && j.id === 2 && j.tries === 1) {
      kind = 'fail';
      dur = 1.0;
    } else if (fault === 'transient' && j.id === 5) {
      kind = 'dead';
      dur = 0.6;
    } else if (fault === 'crash' && j.id === 2 && j.tries === 1) kind = 'crash';
    if (claim === 'forupdate') {
      j.owner = w.i;
      j.lockEnd = t + dur;
      snap(j, t, true);
    } else {
      j.attempts++;
      j.status = 'running';
      j.owner = w.i;
      j.lease = t + LEASE;
      j.visibleAt = t + CLAIM;
      snap(j, claim === 'naive' ? t + CLAIM : t);
    }
    runs.push({ w: w.i, job: j.id, from: t, to: t + dur, kind });
    w.cur = { j, kind };
    w.free = t + dur;
  }

  // Lần gửi thứ hai trở đi của cùng một job là email trùng
  for (let id = 1; id <= 6; id++) {
    const sends = runs.filter((r) => r.job === id && (r.kind === 'ok' || r.kind === 'crash')).sort((a, b) => a.from - b.from);
    sends.slice(1).forEach((r) => r.kind === 'ok' && (r.kind = 'dup'));
  }
  const end = Math.max(...runs.map((r) => r.to), ...deaths.map((d) => d.t), 0);
  return { n, runs, hist, deaths, records, end };
}

const SENDS: RunKind[] = ['ok', 'dup', 'crash'];
const emailsOf = (sim: Sim, T: number) => NAMES.map((_, i) => sim.runs.filter((r) => r.job === i + 1 && SENDS.includes(r.kind) && r.to <= T + 1e-9).length);

/** Đổ trạng thái mô phỏng tại thời điểm T vào state hiển thị. */
function applyAt(s: S, sim: Sim, T: number, opt: { hl?: number[]; wl?: (string | null)[] } = {}) {
  s.jobs = sim.hist.map((h, i) => {
    let cur = h[0];
    for (const x of h) if (x.t <= T + 1e-9) cur = x;
    const locked = cur.lock && cur.status === 'pending' && cur.owner !== null;
    const expired = cur.status === 'running' && cur.lease !== null && cur.lease <= T;
    const by =
      cur.owner === null || cur.status === 'done' || cur.status === 'dead'
        ? ''
        : locked
          ? `W${cur.owner + 1} (khoá)`
          : cur.lease !== null
            ? `W${cur.owner + 1} đến ${clock(cur.lease).slice(3)}`
            : `W${cur.owner + 1}`;
    const tone: Tone =
      cur.status === 'done' ? 'ok' : cur.status === 'dead' ? 'danger' : expired ? 'danger' : cur.status === 'running' || locked ? 'kernel' : 'muted';
    return { id: i + 1, user: NAMES[i], status: cur.status, att: cur.attempts, runAt: clock(cur.runAt).slice(3), by, tone, hl: opt.hl?.includes(i + 1) };
  });
  const allDone = s.jobs.every((j) => j.status === 'done' || j.status === 'dead');
  s.workers = Array.from({ length: sim.n }, (_, w) => {
    if (sim.deaths.some((d) => d.w === w && d.t <= T + 1e-9)) return { label: `W${w + 1} ✗ chết (SIGKILL)`, tone: 'danger' as Tone, dead: true };
    const ov = opt.wl?.[w];
    if (ov) return { label: `W${w + 1} · ${ov}`, tone: 'app' as Tone, dead: false };
    if (T < START[w]) return { label: `W${w + 1} · khởi động`, tone: 'muted' as Tone, dead: false };
    const run = sim.runs.find((r) => r.w === w && r.from <= T + 1e-9 && T < r.to);
    if (run) {
      const k = run.kind;
      const label =
        k === 'wait' ? `chờ khoá #${run.job}` : k === 'idem' ? `#${run.job}: kiểm tra đã gửi` : k === 'dup' ? `gửi #${run.job} (trùng!)` : `gửi #${run.job}`;
      const tone: Tone = k === 'wait' ? 'muted' : k === 'dup' ? 'danger' : 'app';
      return { label: `W${w + 1} · ${label}`, tone, dead: false };
    }
    const last = sim.runs.filter((r) => r.w === w && r.to <= T + 1e-9 && r.kind !== 'wait').sort((a, b) => b.to - a.to)[0];
    if (last && T - last.to < 0.4) {
      const m: Record<string, [string, Tone]> = {
        ok: [`#${last.job} xong ✓`, 'ok'],
        dup: [`#${last.job} xong (trùng)`, 'danger'],
        fail: [`#${last.job}: 421 → thử lại`, 'dns'],
        dead: [`#${last.job}: 550 → dead`, 'danger'],
        idem: [`#${last.job}: đã gửi → bỏ qua`, 'ok'],
        crash: [`#${last.job}`, 'danger'],
      };
      const [label, tone] = m[last.kind];
      return { label: `W${w + 1} · ${label}`, tone, dead: false };
    }
    return { label: `W${w + 1} · ${allDone ? 'hết việc' : 'rảnh, 1 s hỏi lại'}`, tone: 'muted' as Tone, dead: false };
  });
  const mails = emailsOf(sim, T);
  s.inbox = mails;
  s.users = 6;
  s.sentRows = sim.records.filter((r) => r.t <= T + 1e-9).length;
  s.gantt = { bars: sim.runs, T, axis: Math.max(4, Math.ceil(sim.end + 0.6)), n: sim.n };
  const total = mails.reduce((a, b) => a + b, 0);
  const dups = total - mails.filter((x) => x > 0).length;
  s.stat = { text: `t=${fx(T)} s · email đã gửi ${total} · trùng ${dups}`, tone: dups > 0 ? 'danger' : 'ok' };
  const sending = sim.runs.filter((r) => r.from <= T && T < r.to && r.kind !== 'wait' && r.kind !== 'idem').length;
  const lastSmtp = sim.runs.filter((r) => r.to <= T + 1e-9 && r.kind !== 'wait' && r.kind !== 'idem').sort((a, b) => b.to - a.to)[0];
  s.smtp = {
    l1: `đang gửi: ${sending} email`,
    l2: !lastSmtp ? '' : lastSmtp.kind === 'fail' ? '← 421 Try again later' : lastSmtp.kind === 'dead' ? '← 550 User unknown' : '← 250 OK',
    tone: lastSmtp?.kind === 'fail' ? 'dns' : lastSmtp?.kind === 'dead' ? 'danger' : 'net',
    active: sending > 0,
  };
  s.dbActive = true;
}

/* ---------------- Code ---------------- */

const SQL = `-- jobs.sql: hàng đợi việc ngay trong PostgreSQL
CREATE TABLE jobs (
  id           bigserial   PRIMARY KEY,
  type         text        NOT NULL,                  -- 'welcome_email'
  payload      jsonb       NOT NULL,                  -- {"user_id": 42}
  status       text        NOT NULL DEFAULT 'pending', -- pending | running | done | dead
  attempts     int         NOT NULL DEFAULT 0,
  run_at       timestamptz NOT NULL DEFAULT now(),    -- chưa tới giờ thì chưa chạy
  locked_by    text,
  locked_until timestamptz,                           -- lease: quá giờ này coi như worker đã chết
  last_error   text
);
CREATE INDEX jobs_ready ON jobs (id) WHERE status IN ('pending', 'running');
CREATE TABLE sent_emails (user_id bigint, kind text, PRIMARY KEY (user_id, kind));

-- Đăng ký: user và job trong CÙNG một transaction
BEGIN;
INSERT INTO users (email) VALUES ('an@example.com') RETURNING id;   -- 42
INSERT INTO jobs (type, payload) VALUES ('welcome_email', '{"user_id": 42}');
NOTIFY jobs;                                        -- tuỳ chọn: đánh thức worker lúc COMMIT
COMMIT;

-- ❌ Cách 1: đọc rồi sửa, không khoá → hai worker cùng thấy một job
SELECT id FROM jobs WHERE status = 'pending' AND run_at <= now() ORDER BY id LIMIT 1;
UPDATE jobs SET status = 'running', attempts = attempts + 1, locked_by = 'W2',
       locked_until = now() + interval '30 seconds' WHERE id = 1;

-- Cách 2: FOR UPDATE, cả việc gửi nằm trong transaction → worker sau đứng chờ
BEGIN;
SELECT id, payload FROM jobs WHERE status = 'pending' AND run_at <= now() ORDER BY id LIMIT 1 FOR UPDATE;
-- … gửi email ~2 s, khoá vẫn giữ …
UPDATE jobs SET status = 'done' WHERE id = 1;
COMMIT;

-- Cách 3: SKIP LOCKED + lease, transaction chỉ vài ms (worker dùng câu này)
UPDATE jobs SET status = 'running', attempts = attempts + 1,
       locked_by = $1, locked_until = now() + interval '30 seconds'
WHERE id = (SELECT id FROM jobs
            WHERE (status = 'pending' AND run_at <= now())
               OR (status = 'running' AND locked_until < now())   -- lease hết hạn: nhặt lại
            ORDER BY id LIMIT 1
            FOR UPDATE SKIP LOCKED)
RETURNING id, payload, attempts;

-- Xong: chỉ worker đang giữ lease mới được đánh dấu
UPDATE jobs SET status = 'done', locked_by = NULL WHERE id = $1 AND locked_by = $2;
-- Lỗi tạm thời: thử lại sau 5 s × 2^(attempts-1); lần thứ 5 vẫn lỗi → dead
UPDATE jobs SET status = CASE WHEN attempts >= 5 THEN 'dead' ELSE 'pending' END,
       run_at = now() + interval '5 seconds' * power(2, attempts - 1),
       locked_by = NULL, last_error = $3
WHERE id = $1 AND locked_by = $2;
-- Lỗi vĩnh viễn (địa chỉ không tồn tại): dead ngay, không thử lại
UPDATE jobs SET status = 'dead', last_error = $3 WHERE id = $1 AND locked_by = $2;

-- Giám sát
SELECT status, count(*), now() - min(run_at) AS oldest FROM jobs WHERE status <> 'done' GROUP BY status;
SELECT pid, wait_event_type, wait_event, state, query FROM pg_stat_activity WHERE query LIKE '%FROM jobs%';
-- Dọn job đã xong theo lô nhỏ (bảng gọn, autovacuum theo kịp)
DELETE FROM jobs WHERE id IN (SELECT id FROM jobs WHERE status = 'done' AND run_at < now() - interval '7 days' LIMIT 5000);
`;

function ref(file: string, src: string, ...frags: string[]) {
  const lines = src.split('\n');
  const nums: number[] = [];
  for (const raw of frags) {
    const [head, cnt] = raw.split('#+');
    const m = /^([\s\S]*?)@(\d+)$/.exec(head);
    const f = m ? m[1] : head;
    let occ = m ? Number(m[2]) : 1;
    const i = lines.findIndex((l) => l.includes(f) && --occ === 0);
    if (i < 0) throw new Error(`${file}: không thấy "${raw}"`);
    const k = cnt ? Number(cnt) : 0;
    for (let d = 0; d <= k; d++) nums.push(i + 1 + d);
  }
  return `${file}:${nums.join(',')}`;
}
/** sql('đoạn') · sql('đoạn@2') = lần xuất hiện thứ 2 · sql('đoạn#+3') = dòng đó và 3 dòng tiếp theo. */
const sql = (...f: string[]) => ref('jobs.sql', SQL, ...f);

const SIGNUP: CodeFile['variants'] = {
  go: {
    file: 'signup.go',
    source: `// signup.go: POST /signup (net/http + pgx v5)
// ❌ Gửi ngay trong request: người dùng chờ SMTP ~2 s, SMTP lỗi là đăng ký lỗi
func signupSync(w http.ResponseWriter, r *http.Request) { «syncSend»
	id := insertUser(r.Context(), r.FormValue("email")) // đã COMMIT «syncSend»
	if err := mailer.SendWelcome(r.Context(), id); err != nil { http.Error(w, "email lỗi", 500); return } «syncSend»
	w.WriteHeader(http.StatusCreated)
}

// ✓ Ghi user và job trong CÙNG transaction, trả 201 ngay
func signup(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	tx, err := db.Begin(ctx) «tx»
	if err != nil { http.Error(w, "db", 500); return }
	defer tx.Rollback(ctx) // chưa COMMIT mà thoát hàm = huỷ cả hai «tx»
	var id int64
	tx.QueryRow(ctx, "INSERT INTO users (email) VALUES ($1) RETURNING id", r.FormValue("email")).Scan(&id) «insUser»
	tx.Exec(ctx, \`INSERT INTO jobs (type, payload) «insJob»
		VALUES ('welcome_email', jsonb_build_object('user_id', $1::bigint))\`, id) «insJob»
	if err := tx.Commit(ctx); err != nil { http.Error(w, "db", 500); return } // cùng có, hoặc cùng không «commit»
	w.WriteHeader(http.StatusCreated) // ~6 ms, không chờ SMTP «reply»
}
`,
  },
  node: {
    file: 'signup.ts',
    source: `// signup.ts: POST /signup (express + pg)
// ❌ Gửi ngay trong request: người dùng chờ SMTP ~2 s, SMTP lỗi là đăng ký lỗi
app.post("/signup-sync", async (req, res) => { «syncSend»
  const id = await insertUser(req.body.email); // đã COMMIT «syncSend»
  await mailer.sendWelcome(id); // ném lỗi → 500, dù user đã được tạo «syncSend»
  res.sendStatus(201);
});

// ✓ Ghi user và job trong CÙNG transaction, trả 201 ngay
app.post("/signup", async (req, res) => {
  const c = await pool.connect();
  try {
    await c.query("BEGIN"); «tx»
    const { rows: [u] } = await c.query("INSERT INTO users (email) VALUES ($1) RETURNING id", [req.body.email]); «insUser»
    await c.query(\`INSERT INTO jobs (type, payload) «insJob»
      VALUES ('welcome_email', jsonb_build_object('user_id', $1::bigint))\`, [u.id]); «insJob»
    await c.query("COMMIT"); // cùng có, hoặc cùng không «commit»
    res.sendStatus(201); // ~6 ms, không chờ SMTP «reply»
  } catch (e) {
    await c.query("ROLLBACK"); // huỷ cả user lẫn job «tx»
    throw e;
  } finally {
    c.release();
  }
});
`,
  },
  java: {
    file: 'SignupController.java',
    source: `// SignupController.java: POST /signup (Spring Boot + JdbcTemplate)
// ❌ Gửi ngay trong request: người dùng chờ SMTP ~2 s, SMTP lỗi là đăng ký lỗi
@PostMapping("/signup-sync") «syncSend»
ResponseEntity<Void> signupSync(@RequestParam String email) { «syncSend»
  long id = users.insert(email); // đã COMMIT
  mailer.sendWelcome(id); // ném MailException → 500, dù user đã được tạo «syncSend»
  return ResponseEntity.status(201).build();
}

// ✓ Ghi user và job trong CÙNG transaction, trả 201 ngay
@PostMapping("/signup")
@Transactional // BEGIN trước khi vào hàm, COMMIT khi trả về, ROLLBACK khi ném lỗi «tx»
public ResponseEntity<Void> signup(@RequestParam String email) {
  Long id = jdbc.queryForObject("INSERT INTO users (email) VALUES (?) RETURNING id", Long.class, email); «insUser»
  jdbc.update("INSERT INTO jobs (type, payload) " + «insJob»
      "VALUES ('welcome_email', jsonb_build_object('user_id', ?::bigint))", id); «insJob»
  // proxy COMMIT ngay khi hàm trả về: cùng có, hoặc cùng không «commit»
  return ResponseEntity.status(201).build(); // ~6 ms, không chờ SMTP «reply»
}
`,
  },
  csharp: {
    file: 'Signup.cs',
    source: `// Signup.cs: POST /signup (ASP.NET Core minimal API + Npgsql)
// ❌ Gửi ngay trong request: người dùng chờ SMTP ~2 s, SMTP lỗi là đăng ký lỗi
app.MapPost("/signup-sync", async (SignupDto d) => { «syncSend»
    var id = await InsertUser(d.Email); // đã COMMIT «syncSend»
    await mailer.SendWelcome(id); // ném SmtpException → 500, dù user đã được tạo «syncSend»
    return Results.StatusCode(201);
});

// ✓ Ghi user và job trong CÙNG transaction, trả 201 ngay
app.MapPost("/signup", async (SignupDto d, NpgsqlDataSource ds) => {
    await using var conn = await ds.OpenConnectionAsync();
    await using var tx = await conn.BeginTransactionAsync(); // dispose khi chưa COMMIT = rollback «tx»
    await using var u = new NpgsqlCommand("INSERT INTO users (email) VALUES ($1) RETURNING id", conn, tx); «insUser»
    u.Parameters.AddWithValue(d.Email);
    var id = (long)(await u.ExecuteScalarAsync())!; «insUser»
    await using var j = new NpgsqlCommand("INSERT INTO jobs (type, payload) " + «insJob»
        "VALUES ('welcome_email', jsonb_build_object('user_id', $1::bigint))", conn, tx); «insJob»
    j.Parameters.AddWithValue(id);
    await j.ExecuteNonQueryAsync(); «insJob»
    await tx.CommitAsync(); // cùng có, hoặc cùng không «commit»
    return Results.StatusCode(201); // ~6 ms, không chờ SMTP «reply»
});
`,
  },
  rust: {
    file: 'signup.rs',
    source: `// signup.rs: POST /signup (axum + sqlx)
// ❌ Gửi ngay trong request: người dùng chờ SMTP ~2 s, SMTP lỗi là đăng ký lỗi
async fn signup_sync(State(app): State<App>, Form(f): Form<SignupForm>) -> Result<StatusCode, AppError> { «syncSend»
    let id = insert_user(&app.db, &f.email).await?; // đã COMMIT «syncSend»
    app.mailer.send_welcome(id).await?; // lỗi → 500, dù user đã được tạo «syncSend»
    Ok(StatusCode::CREATED)
}

// ✓ Ghi user và job trong CÙNG transaction, trả 201 ngay
async fn signup(State(app): State<App>, Form(f): Form<SignupForm>) -> Result<StatusCode, AppError> {
    let mut tx = app.db.begin().await?; // drop khi chưa COMMIT = rollback «tx»
    let id: i64 = sqlx::query_scalar("INSERT INTO users (email) VALUES ($1) RETURNING id") «insUser»
        .bind(&f.email).fetch_one(&mut *tx).await?; «insUser»
    sqlx::query("INSERT INTO jobs (type, payload) \\ «insJob»
                 VALUES ('welcome_email', jsonb_build_object('user_id', $1::bigint))") «insJob»
        .bind(id).execute(&mut *tx).await?; «insJob»
    tx.commit().await?; // cùng có, hoặc cùng không «commit»
    Ok(StatusCode::CREATED) // ~6 ms, không chờ SMTP «reply»
}
`,
  },
};

const WORKER: CodeFile['variants'] = {
  go: {
    file: 'worker.go',
    source: `// worker.go: lấy việc bằng SKIP LOCKED, gửi NGOÀI transaction (pgx v5)
func runWorker(ctx context.Context, me string) { «loop»
	for ctx.Err() == nil { «loop»
		var j Job
		var payload []byte
		err := db.QueryRow(ctx, claimSQL, me).Scan(&j.ID, &payload, &j.Attempts) // RETURNING id,payload,attempts «claim»
		if errors.Is(err, pgx.ErrNoRows) { time.Sleep(time.Second); continue } // hết việc: nghỉ 1 s «loop»
		if err != nil { return }
		var data map[string]int64
		if json.Unmarshal(payload, &data) != nil { return }; j.UserID = data["user_id"]
		var sent bool
		err = db.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM sent_emails WHERE user_id = $1 AND kind = 'welcome')", j.UserID).Scan(&sent) «idem»
		if err != nil { return } // không gửi nếu không kiểm được dấu đã gửi
		if !sent {
			err = mailer.SendWelcome(ctx, j.UserID) // SMTP ~2 s, không giữ khoá, không giữ transaction «send»
			if err == nil {
				_, err = db.Exec(ctx, "INSERT INTO sent_emails (user_id, kind) VALUES ($1, 'welcome') ON CONFLICT DO NOTHING", j.UserID) «record»
			}
		}
		switch {
		case err == nil:
			db.Exec(ctx, "UPDATE jobs SET status = 'done', locked_by = NULL WHERE id = $1 AND locked_by = $2", j.ID, me) «done»
		case isPermanent(err): // 5xx: địa chỉ sai, thử lại cũng vô ích «dead»
			db.Exec(ctx, "UPDATE jobs SET status = 'dead', last_error = $3 WHERE id = $1 AND locked_by = $2", j.ID, me, err.Error()) «dead»
		default: // 4xx, timeout: thử lại sau, có giới hạn «retry»
			db.Exec(ctx, retrySQL, j.ID, me, err.Error()) // jobs.sql: backoff, lần 5 → dead «retry»
		}
	}
}
`,
  },
  node: {
    file: 'worker.ts',
    source: `// worker.ts: lấy việc bằng SKIP LOCKED, gửi NGOÀI transaction (pg)
export async function runWorker(me: string) { «loop»
  for (;;) { «loop»
    const { rows: [job] } = await pool.query(CLAIM_SQL, [me]); // jobs.sql: Cách 3 «claim»
    if (!job) { await sleep(1000); continue; } // hết việc: nghỉ 1 s «loop»
    const uid = job.payload.user_id;
    const { rowCount } = await pool.query("SELECT 1 FROM sent_emails WHERE user_id = $1 AND kind = 'welcome'", [uid]); «idem»
    try {
      if (!rowCount) {
        await mailer.sendWelcome(uid); // SMTP ~2 s, không giữ khoá, không giữ transaction «send»
        await pool.query("INSERT INTO sent_emails (user_id, kind) VALUES ($1, 'welcome') ON CONFLICT DO NOTHING", [uid]); «record»
      }
      await pool.query("UPDATE jobs SET status = 'done', locked_by = NULL WHERE id = $1 AND locked_by = $2", [job.id, me]); «done»
    } catch (e) {
      if (isPermanent(e)) // 5xx: địa chỉ sai, thử lại cũng vô ích «dead»
        await pool.query("UPDATE jobs SET status = 'dead', last_error = $3 WHERE id = $1 AND locked_by = $2", [job.id, me, String(e)]); «dead»
      else // 4xx, timeout: backoff, lần 5 → dead «retry»
        await pool.query(RETRY_SQL, [job.id, me, String(e)]); «retry»
    }
  }
}
`,
  },
  java: {
    file: 'JobWorker.java',
    source: `// JobWorker.java: lấy việc bằng SKIP LOCKED, gửi NGOÀI transaction (JdbcTemplate)
void run(String me) throws InterruptedException { «loop»
  while (!Thread.currentThread().isInterrupted()) { «loop»
    List<Job> got = jdbc.query(CLAIM_SQL, JOB_MAPPER, me); // jobs.sql: Cách 3, tự COMMIT ngay «claim»
    if (got.isEmpty()) { Thread.sleep(1000); continue; } // hết việc: nghỉ 1 s «loop»
    Job job = got.get(0);
    boolean sent = !jdbc.queryForList("SELECT 1 FROM sent_emails WHERE user_id = ? AND kind = 'welcome'", job.userId()).isEmpty(); «idem»
    try {
      if (!sent) {
        mailer.sendWelcome(job.userId()); // SMTP ~2 s, không giữ khoá, không giữ transaction «send»
        jdbc.update("INSERT INTO sent_emails (user_id, kind) VALUES (?, 'welcome') ON CONFLICT DO NOTHING", job.userId()); «record»
      }
      jdbc.update("UPDATE jobs SET status = 'done', locked_by = NULL WHERE id = ? AND locked_by = ?", job.id(), me); «done»
    } catch (MailException e) {
      if (isPermanent(e)) // 5xx: địa chỉ sai, thử lại cũng vô ích «dead»
        jdbc.update("UPDATE jobs SET status = 'dead', last_error = ? WHERE id = ? AND locked_by = ?", e.getMessage(), job.id(), me); «dead»
      else // 4xx, timeout: backoff, lần 5 → dead «retry»
        jdbc.update(RETRY_SQL, job.id(), me, e.getMessage()); «retry»
    }
  }
}
`,
  },
  csharp: {
    file: 'JobWorker.cs',
    source: `// JobWorker.cs: lấy việc bằng SKIP LOCKED, gửi NGOÀI transaction (Npgsql + Dapper)
async Task RunWorker(string me, CancellationToken ct) { «loop»
    while (!ct.IsCancellationRequested) { «loop»
        var job = await db.QueryFirstOrDefaultAsync<Job>(ClaimSql, new { me }); // jobs.sql: Cách 3 «claim»
        if (job is null) { await Task.Delay(1000, ct); continue; } // hết việc: nghỉ 1 s «loop»
        var sent = await db.ExecuteScalarAsync<bool>( «idem»
            "SELECT EXISTS (SELECT 1 FROM sent_emails WHERE user_id = @UserId AND kind = 'welcome')", job); «idem»
        try {
            if (!sent) {
                await mailer.SendWelcome(job.UserId, ct); // SMTP ~2 s, không giữ khoá, không giữ transaction «send»
                await db.ExecuteAsync("INSERT INTO sent_emails (user_id, kind) VALUES (@UserId, 'welcome') ON CONFLICT DO NOTHING", job); «record»
            }
            await db.ExecuteAsync("UPDATE jobs SET status = 'done', locked_by = NULL WHERE id = @Id AND locked_by = @me", new { job.Id, me }); «done»
        } catch (SmtpException e) when (IsPermanent(e)) { // 5xx: địa chỉ sai, thử lại cũng vô ích «dead»
            await db.ExecuteAsync("UPDATE jobs SET status = 'dead', last_error = @err WHERE id = @Id AND locked_by = @me", new { job.Id, me, err = e.Message }); «dead»
        } catch (SmtpException e) { // 4xx, timeout: backoff, lần 5 → dead «retry»
            await db.ExecuteAsync(RetrySql, new { job.Id, me, err = e.Message }); «retry»
        }
    }
}
`,
  },
  rust: {
    file: 'worker.rs',
    source: `// worker.rs: lấy việc bằng SKIP LOCKED, gửi NGOÀI transaction (sqlx)
async fn run_worker(db: PgPool, me: String) -> sqlx::Result<()> { «loop»
    loop { «loop»
        let job: Option<Job> = sqlx::query_as(CLAIM_SQL).bind(&me).fetch_optional(&db).await?; // jobs.sql: Cách 3 «claim»
        let Some(job) = job else { sleep(Duration::from_secs(1)).await; continue }; // hết việc: nghỉ 1 s «loop»
        let sent: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM sent_emails WHERE user_id = $1 AND kind = 'welcome')") «idem»
            .bind(job.user_id).fetch_one(&db).await?; «idem»
        // SMTP ~2 s, không giữ khoá, không giữ transaction
        let res = if sent { Ok(()) } else { mailer::send_welcome(job.user_id).await }; «send»
        match res {
            Ok(()) => {
                if !sent { sqlx::query("INSERT INTO sent_emails (user_id, kind) VALUES ($1, 'welcome') ON CONFLICT DO NOTHING").bind(job.user_id).execute(&db).await?; } «record»
                sqlx::query("UPDATE jobs SET status = 'done', locked_by = NULL WHERE id = $1 AND locked_by = $2").bind(job.id).bind(&me).execute(&db).await?; «done»
            }
            Err(e) if e.is_permanent() => { // 5xx: địa chỉ sai, thử lại cũng vô ích «dead»
                sqlx::query("UPDATE jobs SET status = 'dead', last_error = $3 WHERE id = $1 AND locked_by = $2").bind(job.id).bind(&me).bind(e.to_string()).execute(&db).await?; «dead»
            }
            Err(e) => { // 4xx, timeout: backoff, lần 5 → dead «retry»
                sqlx::query(RETRY_SQL).bind(job.id).bind(&me).bind(e.to_string()).execute(&db).await?; «retry»
            }
        }
    }
}
`,
  },
};

/* ---------------- Mô phỏng ---------------- */

const CLAIM_NAME: Record<Claim, string> = { naive: 'SELECT rồi UPDATE', forupdate: 'FOR UPDATE', skip: 'FOR UPDATE SKIP LOCKED' };

function build(inputs: Record<string, unknown>) {
  const cv = String(inputs.claim ?? 'skip');
  const claim: Claim = cv === 'naive' || cv === 'forupdate' ? cv : 'skip';
  const fv = String(inputs.fault ?? 'crash');
  const fault: Fault = fv === 'none' || fv === 'transient' ? fv : 'crash';
  const n = Math.max(2, Math.min(4, Math.round(Number(inputs.workers ?? 3)) || 3));

  const base = simulate(claim, 'none', n);
  const sim = fault === 'none' ? base : simulate(claim, fault, n);
  const Wn = (w: number) => `W${w + 1}`;

  const r = recorder<S>({
    api: { sub: '', segs: [], scale: 2100, l1: '', l2: '', tone: 'app', active: false },
    smtp: { l1: '', l2: '', tone: 'net', active: false },
    users: 0,
    sentRows: 0,
    dbActive: false,
    jobs: null,
    sql: [],
    sqlTone: 'muted',
    workers: [],
    inbox: null,
    gantt: null,
    stat: { text: '', tone: 'muted' },
  });
  const s = r.state;
  const setSql = (tone: Tone, ...lines: string[]) => {
    s.sql = lines;
    s.sqlTone = tone;
  };

  /* ---------- A. Vì sao cần tác vụ nền ---------- */
  r.step(
    {
      title: 'Đăng ký tài khoản: gửi email ngay trong request',
      note: (
        <>
          <p>
            Người dùng bấm "Đăng ký". API ghi user vào database (~5 ms) rồi gọi SMTP gửi email chào mừng. Máy chủ email thường mất{' '}
            <b>1–3 giây</b> (bắt tay TLS, xác thực, máy chủ bên kia kiểm tra spam), ở đây lấy ~2 giây. Người dùng nhìn nút quay vòng{' '}
            <b>2.050 ms</b>, trong đó 2.000 ms là chờ một việc họ không cần chờ.
          </p>
          <p>
            Lúc cao điểm có 50 lượt đăng ký mỗi giây thì luôn có ~100 request đang treo chờ SMTP, mỗi request giữ một goroutine/thread và có khi cả
            một kết nối database (xem <a href="#/lesson/connection-pool">connection pool</a>).
          </p>
        </>
      ),
      code: 'signup:@syncSend',
      log: [log.app('POST /signup an@example.com'), log.net('SMTP: 250 OK sau 2.000 ms'), log.warn('201 Created sau 2.050 ms')],
    },
    () => {
      s.api = {
        sub: '201 sau 2.050 ms',
        segs: [
          { ms: 50, tone: 'hw' },
          { ms: 2000, tone: 'net' },
        ],
        scale: 2200,
        l1: 'INSERT users ~50 ms · SMTP 2.000 ms',
        l2: 'người dùng chờ cả hai',
        tone: 'danger',
        active: true,
      };
      s.smtp = { l1: 'gửi email chào mừng', l2: '~2.000 ms', tone: 'net', active: true };
      s.users = 1;
      s.dbActive = true;
      setSql('muted', "INSERT INTO users (email) VALUES ('an@example.com');");
    },
  );

  r.step(
    {
      title: 'SMTP chậm hoặc lỗi: đăng ký lỗi theo',
      note: (
        <>
          <p>
            Máy chủ email đang quá tải: kết nối treo tới khi timeout 10 giây rồi lỗi. Request trả <b>500</b> sau 10 giây. Nhưng dòng user{' '}
            <b>đã được COMMIT</b> từ trước, nên người dùng bấm lại thì nhận "email đã tồn tại". Họ có tài khoản mà không có email, và nghĩ là đăng ký
            hỏng.
          </p>
          <p>
            Nếu ngược lại, bọc cả INSERT lẫn gửi email trong một transaction để lỗi thì rollback: một máy chủ email bên ngoài trục trặc làm{' '}
            <b>không ai đăng ký được</b>, và mỗi request giữ transaction mở 10 giây. Việc chính (tạo tài khoản) đang phụ thuộc vào việc phụ (gửi
            email).
          </p>
        </>
      ),
      code: 'signup:@syncSend',
      log: [log.warn('SMTP: dial tcp smtp:587: i/o timeout (10 s)'), log.warn('500 Internal Server Error sau 10.005 ms'), log.warn('bấm lại: 409 email đã tồn tại')],
    },
    () => {
      s.api = {
        sub: '500 sau 10.005 ms',
        segs: [
          { ms: 50, tone: 'hw' },
          { ms: 10000, tone: 'danger' },
        ],
        scale: 10500,
        l1: 'SMTP timeout 10 s → 500',
        l2: 'bấm lại → 409 đã tồn tại',
        tone: 'danger',
        active: true,
      };
      s.smtp = { l1: 'quá tải, không trả lời', l2: 'i/o timeout sau 10 s', tone: 'danger', active: true };
    },
  );

  r.step(
    {
      title: 'Bảng jobs: một hàng đợi việc ngay trong PostgreSQL',
      note: (
        <>
          <p>
            Ý tưởng: request chỉ <b>ghi lại việc cần làm</b>, một tiến trình khác (worker) làm sau. Ta đã có PostgreSQL, nên hàng đợi đơn giản nhất là
            một bảng <code>jobs</code>: mỗi dòng là một việc, có <code>status</code> (pending → running → done / dead), số lần đã thử{' '}
            <code>attempts</code>, giờ được phép chạy <code>run_at</code> (để hẹn giờ và thử lại sau), và <code>locked_until</code> (lease, dùng khi
            worker chết).
          </p>
          <p>
            Partial index <code>WHERE status IN ('pending','running')</code> chỉ chứa việc chưa xong, nên câu lấy việc luôn nhanh dù bảng có hàng
            triệu job đã done. Bảng <code>sent_emails</code> với khoá chính <code>(user_id, kind)</code> sẽ dùng để chống gửi trùng.
          </p>
        </>
      ),
      code: sql('CREATE TABLE jobs#+11', 'CREATE INDEX jobs_ready', 'CREATE TABLE sent_emails'),
      log: log.os('CREATE TABLE jobs · CREATE INDEX jobs_ready · CREATE TABLE sent_emails'),
    },
    () => {
      s.api = { sub: '', segs: [], scale: 2100, l1: '', l2: '', tone: 'app', active: false };
      s.smtp = { l1: '', l2: '', tone: 'net', active: false };
      s.users = 0;
      s.jobs = [];
      setSql('kernel', 'CREATE TABLE jobs (id, type, payload, status, attempts,', '  run_at, locked_by, locked_until, last_error);', "CREATE INDEX jobs_ready ON jobs (id) WHERE status IN (…);");
    },
  );

  r.step(
    {
      title: 'INSERT user và INSERT job trong cùng một transaction',
      note: (
        <>
          <p>
            Handler mới: <code>BEGIN</code>, thêm user, thêm một dòng <code>jobs(type='welcome_email', payload={'{"user_id":1}'})</code>,{' '}
            <code>COMMIT</code>, trả <b>201</b>. Ba câu SQL ngắn tốn tổng cộng ~6 ms. Không có lời gọi mạng nào ra ngoài nằm trên đường đi của
            request, nên SMTP chậm hay sập cũng không làm đăng ký chậm hay lỗi.
          </p>
          <p>
            Job mới có <code>status='pending'</code>, <code>run_at=now()</code>: sẵn sàng cho worker. Tuỳ chọn thêm <code>NOTIFY jobs</code> trong
            cùng transaction: Postgres chỉ phát thông báo lúc COMMIT, worker đang <code>LISTEN jobs</code> thức dậy ngay.
          </p>
        </>
      ),
      code: 'signup:@tx,@insUser,@insJob,@commit,@reply',
      log: [log.app('BEGIN · INSERT users → id 1 · INSERT jobs → id 1 · COMMIT'), log.ok('201 Created sau 6 ms')],
    },
    () => {
      s.api = {
        sub: '201 sau 6 ms',
        segs: [{ ms: 6, tone: 'ok' }],
        scale: 2200,
        l1: 'BEGIN · 2 INSERT · COMMIT = 6 ms',
        l2: 'không chờ SMTP (thanh cũ: 2.050 ms)',
        tone: 'ok',
        active: true,
      };
      s.users = 1;
      s.jobs = [{ id: 1, user: 'an', status: 'pending', att: 0, runAt: '00:00', by: '', tone: 'muted', hl: true }];
      setSql('ok', "BEGIN; INSERT INTO users … RETURNING id;", "INSERT INTO jobs (type, payload) VALUES ('welcome_email', …);", 'COMMIT;');
    },
  );

  r.step(
    {
      title: 'Vì sao phải cùng transaction',
      note: (
        <>
          <p>
            Thử các cách "gần đúng": COMMIT user rồi mới INSERT job (hoặc đẩy job sang Redis) bằng một câu riêng. Tiến trình API bị kill (deploy, hết
            RAM) đúng giữa hai câu: user tồn tại mà <b>không có job</b>, email không bao giờ được gửi, không ai biết. Hoặc ngược lại: đẩy job trước,
            transaction user rollback sau → worker gửi email cho một người không tồn tại.
          </p>
          <p>
            Khi job nằm trong <b>cùng database và cùng transaction</b> với dữ liệu nghiệp vụ, tính nguyên tử của transaction (xem{' '}
            <a href="#/lesson/transactions-acid">ACID</a>) đảm bảo: có user thì có job, rollback thì mất cả hai. Đây là lợi thế lớn nhất của hàng đợi
            trong Postgres so với broker riêng; với broker thì phải dùng thêm{' '}
            <a href="#/lesson/transactional-outbox">transactional outbox</a> mới có được điều này.
          </p>
        </>
      ),
      code: 'signup:@tx,@commit',
      log: log.ok('COMMIT: users và jobs cùng hiện ra, hoặc cùng không'),
    },
    () => {
      s.api.l1 = 'chết giữa 2 câu riêng = mất job';
      s.api.l2 = 'cùng transaction = cùng có/cùng không';
      setSql('ok', 'BEGIN;', '  INSERT INTO users …;  INSERT INTO jobs …;', 'COMMIT;  -- cả hai, hoặc không gì cả');
    },
  );

  r.step(
    {
      title: '6 người đăng ký trong 1 giây: 6 job pending',
      note: (
        <>
          <p>
            Lúc 10:00:00 có 6 người đăng ký: an, binh, chi, dung, em, giang. Cả 6 request trả 201 trong vài ms. Bảng <code>jobs</code> giờ có 6 dòng
            pending, chờ gửi email. Hàng đợi hấp thụ đợt tăng đột biến: API không quan tâm SMTP đang nhanh hay chậm.
          </p>
          <p>
            Bên phải là hộp thư của 6 khách. Mục tiêu: <b>mỗi người nhận đúng một email</b>, càng sớm càng tốt, và không mất email nào kể cả khi có sự
            cố.
          </p>
        </>
      ),
      code: sql("INSERT INTO jobs (type, payload) VALUES ('welcome_email'"),
      log: log.app('6 × POST /signup → 201 (≤ 8 ms) · 6 job pending'),
    },
    () => {
      s.api = { sub: '6 × 201 trong ≤ 8 ms', segs: [{ ms: 8, tone: 'ok' }], scale: 2200, l1: 'an, binh, chi, dung, em, giang', l2: 'không ai chờ SMTP', tone: 'ok', active: true };
      applyAt(s, base, -1);
      s.workers = [];
      s.gantt = null;
      s.smtp = { l1: '', l2: '', tone: 'net', active: false };
      s.sentRows = 0;
      s.stat = { text: 'email đã gửi 0', tone: 'muted' };
      s.jobs?.forEach((j) => (j.hl = true));
      setSql('muted', "SELECT id, status, attempts FROM jobs;  -- 6 dòng pending");
    },
  );

  r.step(
    {
      title: `${n} worker: vòng lặp lấy việc, làm, đánh dấu`,
      note: (
        <>
          <p>
            Worker là một tiến trình riêng (hoặc goroutine/thread nền) chạy vòng lặp: <b>lấy một job</b> → làm → đánh dấu done → lặp lại; hết việc thì
            nghỉ 1 giây rồi hỏi lại (hoặc chờ <code>NOTIFY</code>). Ta chạy {n} worker để gửi song song: một worker chỉ gửi được ~0,5 email mỗi giây.
          </p>
          <p>
            Câu hỏi khó nhất của cả bài nằm ở bước "lấy một job": khi {n} worker cùng hỏi một lúc, làm sao <b>mỗi job vào tay đúng một worker</b>,
            và các worker không phải chờ nhau? Cách đang chọn: <b>{CLAIM_NAME[claim]}</b>.
          </p>
        </>
      ),
      code: 'worker:@loop',
      log: log.os(`${n} worker khởi động lúc 10:00:00`),
    },
    () => {
      s.api.active = false;
      s.workers = Array.from({ length: n }, (_, w) => ({ label: `${Wn(w)} · khởi động`, tone: 'app', dead: false }));
      s.gantt = { bars: [], T: 0, axis: Math.max(4, Math.ceil(base.end + 0.6)), n };
    },
  );

  /* ---------- B. Lấy việc ---------- */
  const wl0 = Array.from({ length: n }, () => null as string | null);
  const firstRun = [...base.runs].filter((x) => x.kind !== 'wait').sort((a, b) => a.to - b.to)[0];
  const firstEnd = firstRun.to;
  const others = Array.from({ length: n - 1 }, (_, i) => Wn(i + 1)).join(', ');
  const baseMails = emailsOf(base, base.end + 1);
  const baseTotal = baseMails.reduce((a, b) => a + b, 0);
  const baseDups = baseTotal - 6;

  if (claim === 'naive') {
    r.step(
      {
        title: 'SELECT rồi UPDATE: W1 và W2 cùng thấy job #1',
        note: (
          <>
            <p>
              Cách ai cũng nghĩ ra đầu tiên: <code>SELECT id FROM jobs WHERE status='pending' ORDER BY id LIMIT 1</code>, rồi{' '}
              <code>UPDATE jobs SET status='running' WHERE id=…</code>. W1 chạy SELECT lúc 10:00:00.000, W2 lúc 10:00:00.001.
            </p>
            <p>
              <code>SELECT</code> thường <b>không khoá gì</b>: nó đọc bản đã commit (MVCC, xem <a href="#/lesson/mvcc">MVCC</a>). UPDATE của W1 chưa
              commit, nên W2 vẫn thấy job #1 đang pending. Cả hai cùng chọn #1. Khe hở chỉ ~3 ms, nhưng các worker thường thức dậy cùng nhịp (cùng
              sleep 1 s, cùng nhận NOTIFY) nên va nhau rất thường xuyên.
            </p>
          </>
        ),
        code: sql("SELECT id FROM jobs WHERE status = 'pending' AND run_at <= now() ORDER BY id LIMIT 1;"),
        log: [log.net('W1: SELECT … LIMIT 1 → id=1'), log.warn('W2: SELECT … LIMIT 1 → id=1 (cùng job!)')],
      },
      () => {
        const wl = [...wl0];
        wl[0] = 'SELECT → #1';
        wl[1] = 'SELECT → #1';
        applyAt(s, base, 0.002, { hl: [1], wl });
        setSql('danger', "W1: SELECT id … WHERE status='pending' LIMIT 1 → 1", "W2: SELECT id … WHERE status='pending' LIMIT 1 → 1");
      },
    );
    r.step(
      {
        title: 'Cả hai UPDATE thành công và cùng gửi email cho an',
        note: (
          <>
            <p>
              W1 <code>UPDATE … WHERE id=1</code> → 1 dòng. W2 cũng <code>UPDATE … WHERE id=1</code>: nó chờ khoá hàng của W1 vài ms, rồi{' '}
              <b>ghi đè</b> (điều kiện chỉ có <code>id=1</code>, vẫn đúng) → cũng 1 dòng. Cả hai tin mình đã giành được job, cả hai gọi SMTP gửi email
              cho an.
            </p>
            <p>
              {n > 2 ? `${Wn(2)} chạy SELECT lúc 0,004 s, khi UPDATE của W1 đã commit, nên thấy #1 là running và lấy job kế tiếp.` : 'Job kế tiếp sẽ do worker nào rảnh trước lấy.'}{' '}
              Bảng cũng lộ dấu vết: #1 có <code>attempts = 2</code> dù chưa lỗi lần nào. Lỗi chỉ xảy ra khi hai SELECT rơi vào cùng một khe vài ms: đủ hiếm để lọt qua test, đủ thường để khách phàn nàn.
            </p>
          </>
        ),
        code: sql("locked_by = 'W2',#+1"),
        log: [log.net('W1: UPDATE jobs SET status=running WHERE id=1 → UPDATE 1'), log.warn('W2: UPDATE … WHERE id=1 → UPDATE 1 (ghi đè)')],
      },
      () => {
        applyAt(s, base, 1.0, { hl: [1] });
        setSql('danger', "W1: UPDATE jobs SET status='running' WHERE id=1 → UPDATE 1", "W2: UPDATE jobs SET status='running' WHERE id=1 → UPDATE 1");
      },
    );
    r.step(
      {
        title: `Kết quả: ${baseTotal} email cho 6 người, an nhận ${baseMails[0]}`,
        note: (
          <>
            <p>
              Sau {fx(base.end)} giây, cả 6 job done nhưng SMTP đã gửi <b>{baseTotal} email</b>: {baseDups} bản trùng. Hộp thư của an có{' '}
              {baseMails[0]} email chào mừng giống hệt nhau. Với email chào mừng thì chỉ hơi kỳ; với "trừ tiền", "giao hàng", "cộng điểm" thì là sự cố
              thật.
            </p>
            <p>
              Bảng sent_emails có khoá chính cũng không cứu được: hai worker cùng kiểm tra "đã gửi chưa" khi chưa ai gửi xong, cả hai gửi, rồi INSERT
              thứ hai mới bị <code>ON CONFLICT</code> chặn. UNIQUE chặn được <b>bản ghi</b> trùng, không thu hồi được <b>email</b> đã gửi.
            </p>
          </>
        ),
        code: 'worker:@idem,@send,@record',
        log: log.warn(`${baseTotal} email gửi đi · ${baseDups} trùng · xong sau ${fx(base.end)} s`),
      },
      () => {
        applyAt(s, base, base.end + 0.05, { hl: [1] });
        setSql('danger', `log SMTP: an@example.com ← ${baseMails[0]} × "Chào mừng bạn"`, 'sent_emails: (1, welcome) chỉ 1 dòng, INSERT sau bị ON CONFLICT bỏ qua');
      },
    );
    r.step(
      {
        title: 'Vá bằng điều kiện trong UPDATE? Được, nhưng…',
        note: (
          <>
            <p>
              Sửa nhanh: <code>UPDATE jobs SET status='running' WHERE id=$1 AND status='pending'</code> rồi kiểm tra số dòng bị ảnh hưởng. W2 chờ khoá
              hàng, thấy W1 đã đổi thành running, điều kiện không còn đúng → <code>UPDATE 0</code> → W2 biết mình thua và đi tìm job khác. Không còn
              trùng (cùng ý tưởng với <a href="#/lesson/optimistic-locking">optimistic locking</a>).
            </p>
            <p>
              Nhưng với nhiều worker, cả đám vẫn SELECT ra cùng một id, một người thắng, những người còn lại tốn một vòng SELECT + UPDATE vô ích rồi
              làm lại, và lại va nhau ở job kế tiếp. Postgres có sẵn cách gọn hơn: khoá hàng ngay lúc chọn và <b>bỏ qua hàng người khác đang khoá</b>.
              Đổi input <b>Cách nhận việc</b> sang FOR UPDATE rồi SKIP LOCKED để so sánh.
            </p>
          </>
        ),
        code: sql("locked_by = 'W2',#+1"),
        log: log.app("UPDATE … WHERE id=1 AND status='pending' → UPDATE 0: thua, tìm job khác"),
      },
      () => {
        setSql('kernel', "UPDATE jobs SET status='running'", "WHERE id = 1 AND status = 'pending';   -- W2: UPDATE 0 → thử job khác");
      },
    );
  } else if (claim === 'forupdate') {
    const w1 = base.runs.find((x) => x.w === 0 && x.kind === 'ok')!;
    const t3 = w1.to + 0.01;
    r.step(
      {
        title: 'FOR UPDATE: W1 khoá job #1, gửi email bên trong transaction',
        note: (
          <>
            <p>
              Cách sửa phổ biến tiếp theo: <code>BEGIN; SELECT … ORDER BY id LIMIT 1 FOR UPDATE;</code> gửi email; <code>UPDATE … SET status='done'</code>;{' '}
              <code>COMMIT</code>. <code>FOR UPDATE</code> đặt <b>khoá hàng</b> lên job #1, giữ tới khi transaction kết thúc. Lợi ích: worker chết
              giữa chừng thì kết nối đứt, Postgres rollback, khoá tự nhả, job tự quay về pending.
            </p>
            <p>Cái giá: khoá bị giữ suốt thời gian gửi email, ~2 giây.</p>
          </>
        ),
        code: sql('BEGIN;@2', 'ORDER BY id LIMIT 1 FOR UPDATE;'),
        log: log.net('W1: BEGIN; SELECT … LIMIT 1 FOR UPDATE → id=1 (giữ khoá)'),
      },
      () => {
        applyAt(s, base, 0.0005, { hl: [1] });
        setSql('kernel', 'W1: BEGIN;', "    SELECT id, payload FROM jobs WHERE status='pending'", '    ORDER BY id LIMIT 1 FOR UPDATE;   → 1 (khoá hàng #1)');
      },
    );
    r.step(
      {
        title: `${others} đứng chờ khoá của job #1`,
        note: (
          <>
            <p>
              {others} chạy đúng câu đó. Hàng đầu tiên khớp điều kiện vẫn là #1 (status vẫn pending, chỉ bị khoá), và{' '}
              <code>FOR UPDATE</code> gặp hàng đang bị khoá thì <b>đứng chờ</b>. Không job nào bị lấy trùng, nhưng {n - 1} worker ngồi không, mỗi cái
              còn giữ một kết nối database đang mở transaction.
            </p>
            <p>
              Nhìn từ Postgres: <code>pg_stat_activity</code> thấy các session này ở <code>wait_event_type = Lock</code>,{' '}
              <code>wait_event = transactionid</code>; còn W1 ở trạng thái <code>idle in transaction</code> trong lúc chờ SMTP.
            </p>
          </>
        ),
        code: sql('SELECT pid, wait_event_type'),
        log: [log.warn('W2: SELECT … FOR UPDATE → chờ khoá (Lock: transactionid)'), log.os('W1: idle in transaction (đang chờ SMTP)')],
      },
      () => {
        applyAt(s, base, 1.0, { hl: [1] });
        setSql('danger', 'pid  | wait_event_type | wait_event    | state', 'W1   |                 |               | idle in transaction', `W2.. | Lock            | transactionid | active (chờ)`);
      },
    );
    r.step(
      {
        title: 'W1 COMMIT: W2 kiểm tra lại #1, đi tiếp tới #2',
        note: (
          <>
            <p>
              Sau {fx(w1.to)} giây W1 gửi xong, <code>UPDATE … done</code>, <code>COMMIT</code>, khoá nhả. W2 thức dậy và Postgres (mức READ COMMITTED){' '}
              <b>kiểm tra lại</b> hàng #1 theo bản mới nhất: status đã là done, không còn khớp WHERE → bỏ qua, quét tiếp tới #2 và khoá nó.
              {n > 2 ? ' W3 lại đụng đúng hàng #2 vừa bị W2 khoá → chờ tiếp. ' : ' '}W1 quay lại hỏi việc và cũng phải xếp hàng sau #2.
            </p>
            <p>Mọi worker luôn cùng nhắm vào "job pending đầu tiên", nên tại mỗi thời điểm chỉ có một worker thật sự làm việc.</p>
          </>
        ),
        code: sql("UPDATE jobs SET status = 'done' WHERE id = 1;", 'COMMIT;@2'),
        log: [log.ok(`W1: COMMIT sau ${fx(w1.to)} s · #1 done`), log.net('W2: được khoá → kiểm tra lại #1 (done) → khoá #2')],
      },
      () => {
        applyAt(s, base, t3, { hl: [1, 2] });
        setSql('kernel', "W1: UPDATE jobs SET status='done' WHERE id=1; COMMIT;", 'W2: (thức dậy) #1 không còn pending → khoá #2', `${Array.from({ length: n }, (_, i) => i).filter((i) => i !== 1).map(Wn).join(', ')}: chờ khoá #2`);
      },
    );
    r.step(
      {
        title: `Kết quả: đúng, nhưng ${n} worker chạy như 1 (${fx(base.end)} s)`,
        note: (
          <>
            <p>
              6 email, không trùng, nhưng mất <b>{fx(base.end)} giây</b>: gần bằng tổng thời gian gửi từng cái một. Thêm worker không nhanh hơn, chỉ
              thêm người xếp hàng và thêm kết nối bị giữ. Nhìn dòng thời gian: các đoạn "chờ" xám dài hơn đoạn làm việc.
            </p>
            <p>
              Giữ khoá (và transaction) trong lúc gọi dịch vụ bên ngoài còn hại database: transaction mở lâu cản autovacuum dọn dòng cũ, và nếu SMTP
              treo 10 phút thì khoá cũng bị giữ 10 phút. Đổi <b>Cách nhận việc</b> sang SKIP LOCKED để thấy khác biệt.
            </p>
          </>
        ),
        code: sql('ORDER BY id LIMIT 1 FOR UPDATE;'),
        log: log.warn(`6 email · 0 trùng · xong sau ${fx(base.end)} s (chỉ 1 worker làm tại một thời điểm)`),
      },
      () => {
        applyAt(s, base, base.end + 0.05);
        setSql('danger', `6 job × ~2 s nối đuôi nhau = ${fx(base.end)} s`, `thêm worker: chỉ thêm người chờ khoá`);
      },
    );
  } else {
    r.step(
      {
        title: 'SKIP LOCKED: W1 khoá và nhận job #1 trong một câu',
        note: (
          <>
            <p>
              Câu claim gộp chọn và đánh dấu làm một: subquery <code>SELECT id … ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED</code> khoá hàng đầu tiên{' '}
              <b>chưa ai khoá</b>, rồi <code>UPDATE</code> ngay hàng đó thành running, <code>attempts+1</code>, <code>locked_by='W1'</code>,{' '}
              <code>locked_until = now()+30s</code> (lease), <code>RETURNING</code> trả job về. Tự commit: transaction chỉ sống ~3 ms.
            </p>
            <p>
              (Cách ngây thơ SELECT rồi UPDATE sẽ để hai worker cùng lấy #1; FOR UPDATE thường thì worker sau phải đứng chờ. Đổi input{' '}
              <b>Cách nhận việc</b> để xem.)
            </p>
          </>
        ),
        code: sql('Cách 3: SKIP LOCKED#+8'),
        log: log.net('W1: UPDATE jobs … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED) → id=1'),
      },
      () => {
        const wl = [...wl0];
        wl[0] = 'claim → #1';
        applyAt(s, base, 0.0005, { hl: [1], wl });
        setSql('ok', "W1: UPDATE jobs SET status='running', attempts=attempts+1, …", '    WHERE id = (SELECT id … LIMIT 1 FOR UPDATE SKIP LOCKED)', '    RETURNING id;  → 1');
      },
    );
    r.step(
      {
        title: `${others} bỏ qua hàng đang khoá: mỗi người một job`,
        note: (
          <>
            <p>
              W2 chạy cùng câu đó 1 ms sau. Hàng #1 đang bị W1 khoá: <code>SKIP LOCKED</code> nghĩa là <b>không chờ, coi như không thấy</b>, quét tiếp
              và khoá #2. {n > 2 ? `${Array.from({ length: n - 2 }, (_, i) => `${Wn(i + 2)} → #${i + 3}`).join(', ')}. ` : ''}Không ai chờ ai, không ai lấy trùng. Kể cả khi hai câu chạy cùng một micro giây,
              khoá hàng đảm bảo mỗi hàng chỉ một người giành được.
            </p>
            <p>
              <code>SKIP LOCKED</code> có từ PostgreSQL 9.5 (MySQL 8.0 cũng có). Nó cố ý cho kết quả "không nhất quán" (bỏ qua dữ liệu đang bị khoá), nên
              hợp với hàng đợi, không dùng cho truy vấn nghiệp vụ thông thường.
            </p>
          </>
        ),
        code: sql('ORDER BY id LIMIT 1@2', 'FOR UPDATE SKIP LOCKED)'),
        log: Array.from({ length: n - 1 }, (_, i) => log.net(`${Wn(i + 1)}: SKIP LOCKED → id=${i + 2}`)),
      },
      () => {
        applyAt(s, base, 0.01, { hl: Array.from({ length: n }, (_, i) => i + 1) });
        setSql('ok', ...Array.from({ length: n }, (_, i) => `${Wn(i)}: … FOR UPDATE SKIP LOCKED → ${i + 1}`));
      },
    );
    r.step(
      {
        title: 'Gửi email NGOÀI transaction, xong thì đánh dấu done',
        note: (
          <>
            <p>
              Claim đã commit, nên trong ~2 giây gửi email worker <b>không giữ khoá, không giữ transaction</b>; dấu hiệu "job này của tôi" là{' '}
              <code>status='running'</code> + <code>locked_by</code> + <code>locked_until</code>. Gửi xong: <code>UPDATE … SET status='done' WHERE id=$1
              AND locked_by=$me</code>.
            </p>
            <p>
              Điều kiện <code>locked_by=$me</code> quan trọng: nếu worker này chậm quá lease và job đã bị người khác nhặt lại, câu UPDATE trả 0 dòng
              thay vì ghi đè trạng thái của người kia.
            </p>
          </>
        ),
        code: 'worker:@send,@done',
        log: log.ok(`${Wn(firstRun.w)}: #${firstRun.job} SMTP 250 OK → UPDATE … done WHERE locked_by = me → UPDATE 1`),
      },
      () => {
        applyAt(s, base, firstEnd + 0.001, { hl: [firstRun.job] });
        setSql('ok', "UPDATE jobs SET status='done', locked_by=NULL", 'WHERE id = $1 AND locked_by = $me;   → UPDATE 1');
      },
    );
    r.step(
      {
        title: `Kết quả: ${n} worker song song, 6 email trong ${fx(base.end)} s`,
        note: (
          <>
            <p>
              6 email, không trùng, xong sau <b>{fx(base.end)} giây</b> (FOR UPDATE thường: ~12 giây; gửi tuần tự một worker: ~12 giây). Thêm worker
              thì nhanh gần tỉ lệ thuận, tới khi SMTP hoặc database thành nút cổ chai.
            </p>
            <p>
              Mỗi lần claim chỉ là một câu UPDATE dùng partial index, cỡ 1–3 ms. Một Postgres bình thường claim được hàng nghìn job mỗi giây theo
              cách này. Giờ thêm sự cố vào: chọn ở input <b>Sự cố</b>.
            </p>
          </>
        ),
        code: 'worker:@claim',
        log: log.ok(`6 email · 0 trùng · xong sau ${fx(base.end)} s`),
      },
      () => {
        applyAt(s, base, base.end + 0.05);
        setSql('ok', 'SELECT status, count(*) FROM jobs GROUP BY status;', '→ done | 6');
      },
    );
  }

  /* ---------- C. Sự cố ---------- */
  if (fault === 'none') {
    r.step(
      {
        title: 'Không có sự cố: mọi job done',
        note: (
          <>
            <p>
              Kịch bản đẹp: SMTP luôn trả 250, không worker nào chết. Mọi dòng <code>jobs</code> thành done
              {baseDups > 0 ? `, nhưng cách nhận việc đang chọn vẫn gửi ${baseDups} email trùng` : ', mỗi khách đúng một email'}.
            </p>
            <p>Production thì khác: máy chủ email từ chối tạm thời, địa chỉ sai, worker bị kill khi deploy. Bước sau xem bảng jobs xử lý chúng thế nào.</p>
          </>
        ),
        code: 'worker:@done',
        log: log.ok('6/6 job done'),
      },
      () => {
        applyAt(s, sim, sim.end + 0.05);
      },
    );
    r.step(
      {
        title: 'Production luôn có sự cố: retry và lease',
        note: (
          <>
            <p>
              <b>Lỗi tạm thời</b> (SMTP 421, timeout): đặt lại <code>status='pending'</code>, <code>run_at = now() + 5 s × 2^(attempts-1)</code> (5 s, 10
              s, 20 s…), quá 5 lần thì <code>dead</code>. <b>Lỗi vĩnh viễn</b> (550 địa chỉ không tồn tại): dead ngay. <b>Worker chết</b> giữa chừng:
              job kẹt ở running tới khi <code>locked_until</code> qua, rồi worker khác nhặt lại, nên handler phải chịu được việc chạy hai lần.
            </p>
            <p>
              Đổi input <b>Sự cố</b> sang "job lỗi tạm thời" hoặc "worker chết giữa chừng" để xem từng trường hợp chạy trên dòng thời gian.
            </p>
          </>
        ),
        code: sql('Lỗi tạm thời: thử lại#+4'),
        log: log.app('retry: run_at = now() + 5s · 2^(attempts-1) · max 5 lần · lease 30 s'),
      },
      () => {
        setSql('kernel', "UPDATE jobs SET status = CASE WHEN attempts >= 5 THEN 'dead' ELSE 'pending' END,", "       run_at = now() + interval '5 seconds' * power(2, attempts - 1)", 'WHERE id = $1 AND locked_by = $2;');
      },
    );
  } else if (fault === 'transient') {
    const fr = sim.runs.find((x) => x.kind === 'fail')!;
    const dr = sim.runs.find((x) => x.kind === 'dead')!;
    const rr = sim.runs.find((x) => x.job === 2 && x.from > fr.to && (x.kind === 'ok' || x.kind === 'dup'));
    const retryAt = fr.to + BACKOFF;
    r.step(
      {
        title: `Job #2: SMTP trả 421, thử lại lúc ${clock(retryAt)}`,
        note: (
          <>
            <p>
              Cùng buổi sáng, nhưng lần này máy chủ email của binh đang bận: lúc {fx(fr.to)} s nó trả <code>421 4.3.2 Try again later</code>. Mã 4xx
              trong SMTP nghĩa là <b>lỗi tạm thời</b>: thử lại sau có thể được. {Wn(fr.w)} không vứt job, cũng không thử lại ngay (đang quá tải mà
              dồn thêm thì càng tệ, xem <a href="#/lesson/retry-backoff">retry &amp; backoff</a>).
            </p>
            <p>
              Nó đặt lại <code>status='pending'</code>, <code>run_at = now() + 5 s</code>, ghi <code>last_error</code>, nhả <code>locked_by</code>.
              Job #2 nằm im trong bảng, không worker nào lấy được trước {clock(retryAt)}, trong khi các job khác vẫn chạy bình thường.
            </p>
          </>
        ),
        code: 'worker:@retry',
        log: [log.warn(`${Wn(fr.w)}: job #2 → 421 Try again later`), log.app(`UPDATE jobs SET status=pending, run_at=${clock(retryAt)} WHERE id=2`)],
      },
      () => {
        applyAt(s, sim, fr.to + 0.01, { hl: [2] });
        setSql('dns', "UPDATE jobs SET status='pending', locked_by=NULL,", `       run_at = now() + 5 s   -- = ${clock(retryAt)}`, "       last_error = '421 Try again later' WHERE id = 2;");
      },
    );
    r.step(
      {
        title: 'Job #5: 550 địa chỉ không tồn tại → dead ngay',
        note: (
          <>
            <p>
              Em gõ nhầm email lúc đăng ký. Lúc {fx(dr.to)} s máy chủ trả <code>550 5.1.1 User unknown</code>: mã 5xx là <b>lỗi vĩnh viễn</b>, thử
              lại 100 lần vẫn vậy. Worker đặt <code>status='dead'</code> ngay, kèm <code>last_error</code>.
            </p>
            <p>
              Job dead không bị xoá: nó nằm đó để người vận hành xem, sửa dữ liệu rồi "hồi sinh" bằng{' '}
              <code>UPDATE jobs SET status='pending', attempts=0 WHERE id=5</code>. Đây chính là <b>dead-letter queue</b> của hàng đợi trong database. Có
              job dead mới thì nên cảnh báo.
            </p>
          </>
        ),
        code: 'worker:@dead',
        log: [log.warn(`${Wn(dr.w)}: job #5 → 550 5.1.1 User unknown`), log.warn("UPDATE jobs SET status='dead' WHERE id=5")],
      },
      () => {
        applyAt(s, sim, Math.max(dr.to, fr.to) + 0.01, { hl: [5] });
        setSql('danger', "UPDATE jobs SET status = 'dead',", "       last_error = '550 5.1.1 User unknown'", 'WHERE id = 5 AND locked_by = $me;');
      },
    );
    r.step(
      {
        title: rr ? `${clock(rr.from)}: tới run_at, ${Wn(rr.w)} nhặt lại job #2` : 'Job #2 chờ tới run_at',
        note: (
          <>
            <p>
              Câu claim có điều kiện <code>run_at &lt;= now()</code>, nên tới {clock(retryAt)} job #2 mới "hiện ra" lại. {rr ? Wn(rr.w) : 'Một worker'}{' '}
              hỏi việc ở nhịp kế tiếp, nhận #2 với <code>attempts = 2</code>, lần này SMTP trả 250.
            </p>
            <p>
              Lịch thử lại kiểu <b>exponential backoff</b>: 5 s, 10 s, 20 s, 40 s… (thực tế hay dùng 30 s → vài giờ, cộng thêm <b>jitter</b> ngẫu
              nhiên để hàng nghìn job lỗi cùng lúc không cùng thử lại một giây). Lần thứ 5 vẫn lỗi thì dead: thử mãi một việc không thể thành chỉ tốn
              tài nguyên và che mất lỗi thật.
            </p>
          </>
        ),
        code: sql('Lỗi tạm thời: thử lại#+4'),
        log: rr ? log.ok(`${Wn(rr.w)}: claim #2 (attempts=2) → 250 OK`) : log.app('job #2 chờ run_at'),
      },
      () => {
        applyAt(s, sim, (rr ? rr.from : retryAt) + 0.01, { hl: [2] });
        setSql('ok', '… WHERE (status = \'pending\' AND run_at <= now()) …', `→ #2 lại khớp lúc ${clock(retryAt)}, attempts 1 → 2`);
      },
    );
    r.step(
      {
        title: `Kết quả: 5 done, 1 dead, xong sau ${fx(sim.end)} s`,
        note: (
          <>
            <p>
              binh nhận email trễ ~{fx(rr ? rr.to - BASE[1] : 5)} s, không ai phải bấm lại, API không hề biết có sự cố. em không nhận email nào, nhưng
              job #5 nằm ở trạng thái dead với lý do rõ ràng, chờ người xử lý.
            </p>
            <p>
              Phân biệt lỗi tạm thời / vĩnh viễn là việc của handler: timeout, 4xx, mất kết nối → thử lại; 5xx, dữ liệu sai, lỗi validate → dead. Thử
              lại lỗi vĩnh viễn chỉ làm đầy log và có khi bị nhà cung cấp email chặn vì gửi tới địa chỉ không tồn tại quá nhiều.
            </p>
          </>
        ),
        code: 'worker:@retry,@dead',
        log: log.ok('done 5 · dead 1 · pending 0'),
      },
      () => {
        applyAt(s, sim, sim.end + 0.05, { hl: [2, 5] });
        setSql('kernel', 'SELECT status, count(*) FROM jobs GROUP BY status;', '→ done | 5   ·   dead | 1');
      },
    );
  } else {
    const cr = sim.runs.find((x) => x.kind === 'crash')!;
    const rr = sim.runs.find((x) => x.job === 2 && x.from > cr.to - 1e-6 && x.kind !== 'wait' && x.kind !== 'crash');
    const mails = emailsOf(sim, sim.end + 1);
    if (claim === 'forupdate') {
      r.step(
        {
          title: `${Wn(cr.w)} bị kill ngay sau khi gửi email #2`,
          note: (
            <>
              <p>
                Chạy lại cùng buổi sáng, lần này có sự cố. Lúc {fx(cr.to)} s, đúng khi SMTP vừa trả 250 cho email của binh, {Wn(cr.w)} bị kill (deploy, OOM). Nó chưa kịp{' '}
                <code>UPDATE … done</code> và <code>COMMIT</code>. Kết nối TCP tới Postgres đóng lại, Postgres thấy ngay và <b>rollback</b>{' '}
                transaction: khoá hàng #2 nhả, job #2 vẫn là pending như chưa ai đụng tới.
              </p>
              <p>
                Đây là điểm mạnh của "làm cả việc trong transaction": không cần lease, không cần dọn dẹp. Nhưng rollback xoá <b>mọi thứ</b> transaction
                đã ghi, kể cả dòng <code>sent_emails</code> ghi rằng email đã đi.
              </p>
            </>
          ),
          code: sql('BEGIN;@2', '-- … gửi email ~2 s'),
          log: [log.warn(`${Wn(cr.w)}: SIGKILL sau SMTP 250, trước COMMIT`), log.os('postgres: connection lost → ROLLBACK, khoá #2 nhả')],
        },
        () => {
          const wl = Array.from({ length: n }, () => null as string | null);
          if (rr) wl[rr.w] = 'khoá #2 vừa được nhả';
          applyAt(s, sim, cr.to + 1e-6, { hl: [2], wl });
          setSql('danger', `${Wn(cr.w)}: BEGIN; SELECT … FOR UPDATE → 2; (gửi xong) ✗ chết`, '→ ROLLBACK: #2 về pending, INSERT sent_emails cũng mất');
        },
      );
      r.step(
        {
          title: rr ? `${Wn(rr.w)} đang chờ khoá #2: nhận ngay, gửi lại` : 'Job #2 quay lại hàng đợi',
          note: (
            <>
              <p>
                {rr ? Wn(rr.w) : 'Một worker'} đang đứng chờ khoá của #2 được thả ra ngay khi rollback xong, kiểm tra lại: #2 vẫn pending → khoá nó.
                Handler hỏi <code>sent_emails</code>: không có dòng nào (đã bị rollback) → gửi email chào mừng cho binh <b>lần thứ hai</b>.
              </p>
              <p>
                Ngoài ra còn một hiểm hoạ: nếu worker <b>treo</b> (SMTP không trả lời, GC dừng lâu) thay vì chết, kết nối không đóng, khoá giữ mãi và cả
                đội worker đứng chờ theo. Nếu máy chết hẳn (mất điện), Postgres chỉ biết khi TCP keepalive báo, mặc định trên Linux là sau 2 giờ.
              </p>
            </>
          ),
          code: 'worker:@idem,@send',
          log: rr ? [log.net(`${Wn(rr.w)}: được khoá #2 → sent_emails trống → gửi lại`)] : [log.app('#2 pending')],
        },
        () => {
          applyAt(s, sim, (rr ? rr.from : cr.to) + 0.01, { hl: [2] });
          setSql('danger', `${rr ? Wn(rr.w) : 'W?'}: SELECT 1 FROM sent_emails WHERE user_id = 2  → 0 dòng`, '→ gửi lại cho binh');
        },
      );
      r.step(
        {
          title: `binh nhận ${mails[1]} email: rollback xoá luôn dấu "đã gửi"`,
          note: (
            <>
              <p>
                Email là <b>tác dụng phụ ra bên ngoài</b>: transaction rollback được dòng trong database, không rollback được email đã nằm trong hộp thư
                người ta. Nên dù hàng đợi đảm bảo "không mất job", nó chỉ có thể đảm bảo <b>ít nhất một lần</b> (at-least-once), không bao giờ "đúng một
                lần" với thế giới bên ngoài.
              </p>
              <p>
                Muốn ghi nhận "đã gửi" sống sót qua sự cố thì phải <b>commit nó ngay sau khi gửi</b>, tách khỏi transaction giữ khoá. Đó là thiết kế
                SKIP LOCKED + lease: chọn lại input <b>Cách nhận việc</b> để so sánh.
              </p>
            </>
          ),
          code: 'worker:@record',
          log: log.warn(`binh: ${mails[1]} email chào mừng`),
        },
        () => {
          applyAt(s, sim, (rr ? rr.to : cr.to) + 0.01, { hl: [2] });
          setSql('danger', 'sent_emails: (2, welcome) chỉ được ghi ở lần gửi thứ hai', 'lần đầu: đã gửi, nhưng dấu vết bị rollback');
        },
      );
      r.step(
        {
          title: `Kết quả: 6 job done, ${mails.reduce((a, b) => a + b, 0)} email, xong sau ${fx(sim.end)} s`,
          note: (
            <>
              <p>
                Không job nào mất, một email trùng, và vẫn chậm như cũ vì worker xếp hàng chờ khoá. "Làm việc trong transaction" đổi được sự đơn giản khi
                worker chết lấy ba cái giá: worker chờ nhau, giữ kết nối và transaction trong lúc gọi ra ngoài, và mất dấu những gì đã làm khi rollback.
              </p>
            </>
          ),
          code: sql('ORDER BY id LIMIT 1 FOR UPDATE;'),
          log: log.warn(`done 6 · email ${mails.reduce((a, b) => a + b, 0)} · xong sau ${fx(sim.end)} s`),
        },
        () => {
          applyAt(s, sim, sim.end + 0.05, { hl: [2] });
          setSql('kernel', 'SELECT status, count(*) FROM jobs GROUP BY status;', '→ done | 6');
        },
      );
    } else {
      const others = Math.max(...sim.runs.filter((x) => x.job !== 2 && x.kind !== 'wait').map((x) => x.to));
      const lease = cr.from + LEASE;
      r.step(
        {
          title: `${Wn(cr.w)} bị kill ngay sau khi gửi email #2`,
          note: (
            <>
              <p>
                Chạy lại cùng buổi sáng, lần này có sự cố. Lúc {fx(cr.to)} s, {Wn(cr.w)} vừa gửi email cho binh (SMTP 250) và ghi <code>sent_emails</code>, thì bị kill vì deploy, trước khi kịp{' '}
                <code>UPDATE … done</code>. Claim đã commit từ lâu, nên Postgres không rollback gì cả: job #2 nằm ở <code>status='running'</code>,{' '}
                <code>locked_by='{Wn(cr.w)}'</code>, <code>locked_until={clock(lease)}</code>.
              </p>
              <p>Không ai còn sống để hoàn tất nó. Nếu bảng không có lease, job #2 sẽ kẹt ở running mãi mãi.</p>
            </>
          ),
          code: 'worker:@record,@done',
          log: [log.net(`${Wn(cr.w)}: #2 → 250 OK · INSERT sent_emails (2, welcome)`), log.warn(`${Wn(cr.w)}: SIGKILL trước UPDATE … done`)],
        },
        () => {
          applyAt(s, sim, cr.to + 0.01, { hl: [2] });
          setSql('danger', `jobs #2: status='running', locked_by='${Wn(cr.w)}', locked_until=${clock(lease)}`, `${Wn(cr.w)}: ✗ chết, không ai đánh dấu done`);
        },
      );
      r.step(
        {
          title: 'Các worker khác làm tiếp, job #2 kẹt ở running',
          note: (
            <>
              <p>
                Những worker còn lại bỏ qua #2 (nó không pending, lease còn hạn) và làm xong các job khác lúc {fx(others)} s. Hệ thống vẫn chạy, chỉ
                thiếu một worker. Câu claim sẽ coi một job running là "bị bỏ rơi" khi <code>locked_until &lt; now()</code>.
              </p>
              <p>
                Chọn lease thế nào: phải <b>dài hơn hẳn</b> thời gian xử lý tối đa (ở đây SMTP timeout 10 s, lease 30 s), nếu không job đang chạy bình
                thường sẽ bị người khác nhặt và chạy song song. Lease càng dài thì job của worker chết càng phải chờ lâu. Job dài vài phút thì worker
                định kỳ gia hạn <code>locked_until</code> (heartbeat).
              </p>
            </>
          ),
          code: sql('OR (status = \'running\' AND locked_until < now())'),
          log: log.app(`#2 running · lease còn tới ${clock(lease)} · ${n - 1} worker còn sống`),
        },
        () => {
          applyAt(s, sim, Math.min(others + 0.3, lease - 1), { hl: [2] });
          setSql('kernel', "WHERE (status = 'pending' AND run_at <= now())", "   OR (status = 'running' AND locked_until < now())   -- chưa tới", `→ #2 bị bỏ qua tới ${clock(lease)}`);
        },
      );
      r.step(
        {
          title: rr ? `${clock(rr.from)}: lease hết hạn, ${Wn(rr.w)} nhặt lại #2` : 'Lease hết hạn',
          note: (
            <>
              <p>
                Sau {clock(lease)}, điều kiện <code>status='running' AND locked_until &lt; now()</code> đúng. {rr ? Wn(rr.w) : 'Một worker'} ở nhịp hỏi
                kế tiếp nhận job #2 với <code>attempts = 2</code>, <code>locked_by</code> đổi sang chính nó. Job không bị mất.
              </p>
              <p>
                Nhưng worker mới <b>không biết</b> lần trước đã làm tới đâu: có thể chết trước khi gửi, có thể đã gửi rồi. Hàng đợi chỉ đảm bảo{' '}
                <b>ít nhất một lần</b> (at-least-once). Phần còn lại là việc của handler.
              </p>
            </>
          ),
          code: 'worker:@claim',
          log: rr ? log.net(`${Wn(rr.w)}: claim → #2 (lease hết hạn, attempts=2)`) : log.app('#2 chờ lease'),
        },
        () => {
          applyAt(s, sim, (rr ? rr.from : lease) + 0.01, { hl: [2] });
          setSql('kernel', `${rr ? Wn(rr.w) : 'W?'}: … OR (status='running' AND locked_until < now())`, '→ 2   (attempts 1 → 2)');
        },
      );
      r.step(
        {
          title: 'Handler idempotent: đã có trong sent_emails → bỏ qua',
          note: (
            <>
              <p>
                Handler hỏi trước khi gửi: <code>SELECT 1 FROM sent_emails WHERE user_id=2 AND kind='welcome'</code>. Có rồi → không gửi, chỉ đánh dấu
                done. binh nhận đúng <b>{mails[1]}</b> email. Chạy một việc hai lần mà kết quả như chạy một lần: đó là <b>idempotent</b> (xem{' '}
                <a href="#/lesson/idempotency-key">idempotency key</a>).
              </p>
              <p>
                Thành thật về giới hạn: nếu {Wn(cr.w)} chết sớm hơn một nhịp, sau SMTP 250 nhưng trước INSERT sent_emails, lần chạy lại vẫn gửi trùng.
                Khe đó không bịt được từ phía database; nhà cung cấp email nào nhận <code>Idempotency-Key</code> thì gửi kèm job id để họ tự bỏ bản trùng.
                Với email chào mừng, thỉnh thoảng trùng một cái là chấp nhận được; với tiền thì phải thiết kế để phía bên kia chống trùng.
              </p>
            </>
          ),
          code: 'worker:@idem,@done',
          log: [log.ok(`${rr ? Wn(rr.w) : 'W?'}: sent_emails (2, welcome) đã có → bỏ qua gửi`), log.ok('UPDATE jobs SET status=done WHERE id=2')],
        },
        () => {
          applyAt(s, sim, sim.end + 0.05, { hl: [2] });
          setSql('ok', 'SELECT 1 FROM sent_emails WHERE user_id = 2 AND kind = \'welcome\';  → 1', "UPDATE jobs SET status='done' WHERE id = 2 AND locked_by = $me;");
        },
      );
    }
  }

  /* ---------- D. Vận hành ---------- */
  const fin = (fn?: () => void) => () => {
    applyAt(s, sim, sim.end + 0.05);
    fn?.();
  };
  r.step(
    {
      title: 'Poll mỗi giây hay LISTEN/NOTIFY',
      note: (
        <>
          <p>
            Worker rảnh thì cứ 1 giây hỏi một lần: job mới chờ tối đa 1 giây, và 10 worker tạo ~10 câu query/giây lên database. Nhờ partial index,
            mỗi câu chỉ tốn vài trăm micro giây, nên mức này rẻ.
          </p>
          <p>
            Muốn nhanh hơn: thêm <code>NOTIFY jobs</code> trong transaction đăng ký, worker giữ một kết nối <code>LISTEN jobs</code> và thức dậy ngay
            khi COMMIT. Vẫn giữ vòng poll làm lưới an toàn: thông báo gửi lúc worker đang mất kết nối sẽ không được gửi lại, và job hẹn giờ (
            <code>run_at</code> trong tương lai) không có ai NOTIFY.
          </p>
        </>
      ),
      code: sql('NOTIFY jobs;'),
      log: log.app('LISTEN jobs · poll dự phòng mỗi 1 s'),
    },
    fin(() => setSql('kernel', 'BEGIN; INSERT INTO users …; INSERT INTO jobs …;', 'NOTIFY jobs;   -- phát lúc COMMIT', 'COMMIT;   → worker LISTEN jobs thức dậy ngay')),
  );
  r.step(
    {
      title: 'Giám sát hàng đợi: đếm theo status, tuổi job cũ nhất',
      note: (
        <>
          <p>
            Hai con số đáng vẽ biểu đồ và đặt cảnh báo: <b>số job theo status</b> (pending tăng mãi = worker không theo kịp hoặc đã chết hết; dead
            tăng = có lỗi cần người xem) và <b>tuổi của job pending cũ nhất</b> (<code>now() - min(run_at)</code>; ví dụ cảnh báo khi quá 1 phút).
            Số pending cao chưa chắc xấu, tuổi cao thì chắc chắn xấu.
          </p>
          <p>
            Khi nghi worker chờ nhau, xem <code>pg_stat_activity</code>: session nào <code>wait_event_type = Lock</code>, session nào{' '}
            <code>idle in transaction</code> quá lâu.
          </p>
        </>
      ),
      code: sql('SELECT status, count(*)', 'SELECT pid, wait_event_type'),
      log: log.app('metric: jobs_pending, jobs_dead, oldest_pending_seconds'),
    },
    fin(() => {
      const c = { done: 0, dead: 0, pending: 0, running: 0 } as Record<string, number>;
      s.jobs?.forEach((j) => (c[j.status] = (c[j.status] ?? 0) + 1));
      setSql('kernel', "SELECT status, count(*), now() - min(run_at) FROM jobs WHERE status <> 'done' …", `→ done ${c.done} · dead ${c.dead} · pending ${c.pending} · running ${c.running}`);
    }),
  );
  r.step(
    {
      title: 'Dọn bảng: job done tích lại và VACUUM',
      note: (
        <>
          <p>
            Mỗi job sinh ra ít nhất 3 phiên bản dòng (INSERT, claim, done): Postgres không sửa tại chỗ mà ghi bản mới, bản cũ thành "dead tuple" chờ
            autovacuum dọn (xem <a href="#/lesson/mvcc">MVCC</a>). 100.000 email mỗi ngày là vài trăm nghìn dead tuple mỗi ngày trên một bảng nhỏ,
            UPDATE liên tục: bảng hàng đợi là bảng cần autovacuum chạy thường xuyên nhất.
          </p>
          <p>
            Xoá job done cũ theo lô nhỏ (<code>LIMIT 5000</code> mỗi lần, đừng một câu DELETE hàng triệu dòng), hoặc chia partition theo ngày rồi DROP
            partition cũ. Transaction mở lâu (như cách FOR UPDATE giữ khoá khi gửi) cản vacuum dọn bất kỳ dòng nào mới hơn nó.
          </p>
        </>
      ),
      code: sql('DELETE FROM jobs WHERE id IN'),
      log: log.os('autovacuum: table "jobs": removed dead tuples'),
    },
    fin(() => setSql('kernel', 'DELETE FROM jobs WHERE id IN (SELECT id FROM jobs', "  WHERE status = 'done' AND run_at < now() - interval '7 days'", '  LIMIT 5000);   -- lặp tới khi hết')),
  );
  r.step(
    {
      title: 'Khi nào chuyển sang RabbitMQ hay Kafka',
      note: (
        <>
          <p>
            Hàng đợi trong Postgres rất hợp khi: đã có Postgres, cần enqueue <b>cùng transaction</b> với dữ liệu, tải từ vài job tới vài trăm (cùng lắm
            vài nghìn) job mỗi giây. Không thêm hạ tầng, backup cùng database, truy vấn trạng thái bằng SQL.
          </p>
          <p>
            Cân nhắc broker riêng khi: hàng nghìn job/giây trở lên làm database nặng thêm đáng kể; nhiều dịch vụ cần nhận cùng một sự kiện (fan-out);
            cần routing, priority phức tạp (<a href="#/lesson/rabbitmq">RabbitMQ</a>) hay lưu lại để đọc lại/stream (
            <a href="#/lesson/kafka">Kafka</a>). Khi đó vẫn giữ được "cùng transaction" bằng{' '}
            <a href="#/lesson/transactional-outbox">transactional outbox</a>. Ack, retry, DLQ ở broker xem{' '}
            <a href="#/lesson/message-queue">Message queue</a>.
          </p>
        </>
      ),
      code: 'worker:@claim',
      log: log.app('Postgres queue: đủ tới ~vài trăm–vài nghìn job/s'),
    },
    fin(() => setSql('muted', 'Postgres queue: cùng transaction, không thêm hạ tầng', 'Broker: throughput lớn, fan-out, routing, replay')),
  );

  const finMails = emailsOf(sim, sim.end + 1);
  const finTotal = finMails.reduce((a, b) => a + b, 0);
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Việc chậm và phụ (gửi email) ra khỏi request: API ghi <b>user + job trong cùng transaction</b> rồi trả 201 sau vài ms. Worker lấy việc bằng{' '}
            <code>FOR UPDATE SKIP LOCKED</code> trong một transaction ngắn, gửi ngoài transaction, đánh dấu done có kiểm tra <code>locked_by</code>.
            Lỗi tạm thời → <code>run_at</code> lùi theo backoff, có giới hạn số lần; lỗi vĩnh viễn → dead. Worker chết → lease hết hạn → chạy lại, nên
            handler phải idempotent.
          </p>
          <p>
            Lần chạy này ({CLAIM_NAME[claim]}, {n} worker): <b>{finTotal} email</b> cho 6 người, xong sau {fx(sim.end)} s. Thử đổi Inputs: Cách nhận
            việc (trùng / chờ nhau / song song), Sự cố (không / lỗi tạm thời / worker chết), Số worker 2 → 4 (SKIP LOCKED nhanh lên, FOR UPDATE thì
            không).
          </p>
        </>
      ),
      code: 'worker:@claim,@idem,@done,@retry',
      log: log.ok(`kết thúc: ${finTotal} email · ${finTotal - finMails.filter((x) => x > 0).length} trùng · ${fx(sim.end)} s`),
    },
    fin(() => setSql('ok', 'enqueue cùng transaction · claim SKIP LOCKED · lease 30 s', 'retry có backoff + dead · handler idempotent')),
  );

  return r.frames;
}

/* ---------------- Hình ---------------- */

const KIND_TONE: Record<RunKind, Tone> = { ok: 'ok', dup: 'danger', fail: 'dns', dead: 'danger', crash: 'danger', idem: 'ok', wait: 'muted' };

function Gantt({ g }: { g: NonNullable<S['gantt']> }) {
  const L = 46;
  const W = 856;
  const x = (t: number) => L + (W * Math.min(t, g.axis)) / g.axis;
  const step = g.axis <= 14 ? 1 : g.axis <= 24 ? 2 : 5;
  const ticks: number[] = [];
  for (let t = 0; t <= g.axis + 1e-9; t += step) ticks.push(t);
  return (
    <g>
      {Array.from({ length: g.n }).map((_, i) => (
        <g key={i}>
          <text x={12} y={63 + i * 21} className="label mono" fontSize={11} style={{ fill: 'var(--muted)' }}>
            W{i + 1}
          </text>
          <line x1={L} y1={68 + i * 21} x2={L + W} y2={68 + i * 21} style={{ stroke: 'var(--line-2)', strokeDasharray: '2 4' }} />
        </g>
      ))}
      {g.bars
        .filter((b) => b.from < g.T)
        .map((b, k) => {
          const x1 = x(b.from);
          const x2 = x(Math.min(b.to, g.T));
          const w = Math.max(1.5, x2 - x1);
          const y = 50 + b.w * 21;
          const tone = KIND_TONE[b.kind];
          const wait = b.kind === 'wait';
          const label =
            b.kind === 'wait' ? `chờ #${b.job}` : b.kind === 'fail' ? `#${b.job} 421` : b.kind === 'dead' ? `#${b.job} 550` : b.kind === 'crash' ? `#${b.job} ✗` : `#${b.job}`;
          const need = label.length * 6.7 + 6;
          return (
            <g key={k} className={`tone-${tone}`}>
              <rect
                x={x1}
                y={y}
                width={w}
                height={16}
                rx={3}
                style={{
                  fill: wait ? 'none' : 'var(--tone-bg)',
                  stroke: 'var(--tone)',
                  strokeWidth: 1.3,
                  strokeDasharray: wait || b.kind === 'crash' ? '4 3' : undefined,
                  transition: 'width .4s',
                }}
              />
              {w >= need && (
                <text x={x1 + w / 2} y={y + 12} textAnchor="middle" className="label mono" fontSize={11}>
                  {label}
                </text>
              )}
            </g>
          );
        })}
      <line x1={L} y1={138} x2={L + W} y2={138} style={{ stroke: 'var(--line-2)' }} />
      {ticks.map((t) => (
        <text key={t} x={x(t)} y={154} textAnchor="middle" className="label mono" fontSize={10} style={{ fill: 'var(--muted)' }}>
          {t}s
        </text>
      ))}
      {g.T > 0 && (
        <g className="tone-kernel">
          <line x1={x(g.T)} y1={46} x2={x(g.T)} y2={140} style={{ stroke: 'var(--tone)', strokeWidth: 1.5, strokeDasharray: '5 3' }} />
        </g>
      )}
    </g>
  );
}

function Envelope({ x, y, tone }: { x: number; y: number; tone: Tone }) {
  return (
    <g className={`tone-${tone}`}>
      <rect x={x} y={y} width={17} height={12} rx={2} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.3 }} />
      <path d={`M${x},${y} L${x + 8.5},${y + 7} L${x + 17},${y}`} style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 1.2 }} />
    </g>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const a = s.api;
  const statusCell = (j: JobRow): ReactNode => <span style={{ color: `var(--c-${j.tone === 'muted' ? 'muted' : j.tone})`, fontWeight: 700 }}>{j.status}</span>;
  const rows = (s.jobs ?? []).map((j) => [`#${j.id}`, j.user, statusCell(j), String(j.att), j.runAt, j.by]);
  const hl = (s.jobs ?? []).map((j, i) => (j.hl ? i : -1)).filter((i) => i >= 0);
  let segX = 12;
  return (
    <Stage label="Hàng đợi việc bằng bảng jobs trong PostgreSQL">
      <Label x={20} y={30} size={16} weight={700}>
        Tác vụ nền: bảng jobs trong PostgreSQL
      </Label>
      {s.stat.text && (
        <Label x={940} y={30} size={12} mono anchor="end" tone={s.stat.tone}>
          {s.stat.text}
        </Label>
      )}

      {/* API */}
      <Box x={20} y={44} w={220} h={150} title="API · POST /signup" sub={a.sub || 'chưa có request'} tone="app" active={a.active} dim={!a.sub}>
        <rect x={12} y={52} width={196} height={16} rx={4} style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '3 3' }} />
        {a.segs.map((g, i) => {
          const w = Math.max(2, Math.min(196 - (segX - 12), (196 * g.ms) / a.scale));
          const el = (
            <g key={i} className={`tone-${g.tone}`}>
              <rect x={segX} y={52} width={w} height={16} rx={3} style={{ fill: 'var(--tone)', opacity: 0.7 }} />
            </g>
          );
          segX += w;
          return el;
        })}
        <text x={12} y={96} className="label" fontSize={13}>
          {a.l1}
        </text>
        <text x={12} y={120} className={`label tone-${a.tone} tone-text`} fontSize={13}>
          {a.l2}
        </text>
      </Box>
      <Wire from={[240, 120]} to={[260, 120]} tone="app" arrow="end" active={a.active} dashed={!a.active} />

      {/* Hộp thư */}
      <Box x={20} y={206} w={220} h={148} title="Hộp thư của khách" sub="email chào mừng nhận được" tone="ok" dim={!s.inbox}>
        {s.inbox &&
          s.inbox.map((c, i) => {
            const cx = 12 + (i % 2) * 104;
            const cy = 66 + Math.floor(i / 2) * 26;
            return (
              <g key={i}>
                <text x={cx} y={cy} className="label" fontSize={14}>
                  {NAMES[i]}
                </text>
                {Array.from({ length: Math.min(c, 3) }).map((_, k) => (
                  <Envelope key={k} x={cx + 44 + k * 19} y={cy - 11} tone={k === 0 ? 'ok' : 'danger'} />
                ))}
                {c === 0 && (
                  <text x={cx + 44} y={cy} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
                    –
                  </text>
                )}
              </g>
            );
          })}
      </Box>

      {/* Postgres */}
      <Box x={260} y={44} w={480} h={310} title="PostgreSQL" sub={`users: ${s.users} · sent_emails: ${s.sentRows}`} tone="hw" active={s.dbActive}>
        {s.jobs === null && (
          <text x={240} y={150} textAnchor="middle" className="label" fontSize={14} style={{ fill: 'var(--muted)' }}>
            (chưa có bảng jobs)
          </text>
        )}
        {s.sql.map((l, i) => (
          <text key={i} x={12} y={262 + i * 17} className={`label mono tone-${s.sqlTone} tone-text`} fontSize={11}>
            {l}
          </text>
        ))}
      </Box>
      {s.jobs !== null && (
        <Html x={272} y={92} w={456} h={196}>
          <MiniTable tone="hw" head={['id', 'user', 'status', 'att', 'run_at', 'locked_by']} rows={rows} highlight={hl} empty="(bảng jobs trống)" />
        </Html>
      )}
      <Wire from={[740, 230]} to={[760, 230]} tone="app" arrow="start" active={s.workers.length > 0} dashed={!s.workers.length} />

      {/* SMTP */}
      <Box x={760} y={44} w={180} h={150} title="SMTP" sub="~2 s mỗi email" tone={s.smtp.tone === 'danger' ? 'danger' : 'net'} active={s.smtp.active}>
        <text x={12} y={74} className="label" fontSize={13}>
          {s.smtp.l1}
        </text>
        <text x={12} y={98} className={`label mono tone-${s.smtp.tone} tone-text`} fontSize={11}>
          {s.smtp.l2}
        </text>
      </Box>

      {/* Workers */}
      {s.workers.map((w, i) => (
        <Box key={i} x={760} y={206 + i * 37} w={180} h={33} tone={w.dead ? 'danger' : w.tone === 'muted' ? 'muted' : 'app'} dashed={w.dead} active={!w.dead && w.tone !== 'muted'}>
          <text x={12} y={21} className={`label tone-${w.tone} tone-text`} fontSize={14}>
            {w.label}
          </text>
        </Box>
      ))}
      {s.workers.length === 0 && (
        <Box x={760} y={206} w={180} h={148} title="Worker" sub="chưa chạy" tone="muted" dim />
      )}

      {/* Dòng thời gian */}
      <Box x={20} y={366} w={920} h={162} title="Dòng thời gian của worker" sub={s.gantt ? 'xanh: gửi xong · đỏ: trùng / chết / dead · tím: lỗi tạm thời · nét đứt xám: chờ khoá' : 'chưa có worker'} tone="muted">
        {s.gantt && <Gantt g={s.gantt} />}
      </Box>
      {s.gantt && s.gantt.T > 0 && <Pill x={940 - 12 - (`t = ${fx(s.gantt.T)} s`.length * 6.7 + 14)} y={372} text={`t = ${fx(s.gantt.T)} s`} tone="kernel" />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần tác vụ nền</h2>
      <p>
        Một request web nên chỉ làm những gì người dùng <b>phải</b> chờ. Gửi email (1–3 s), tạo ảnh thumbnail, gọi webhook, xuất báo cáo… là việc chậm,
        phụ thuộc hệ thống bên ngoài, và lỗi của chúng không nên làm hỏng việc chính. Đẩy chúng ra hàng đợi: request ghi lại "cần làm gì" rồi trả lời
        ngay, worker làm sau, có thử lại khi lỗi. Đợt tăng đột biến cũng được hàng đợi hấp thụ thay vì đè lên API.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          <b>Enqueue cùng transaction</b>: <code>INSERT INTO jobs</code> chung transaction với dữ liệu nghiệp vụ, nên có user thì chắc chắn có job.
        </li>
        <li>
          <b>Claim</b>: <code>UPDATE jobs SET status='running', attempts=attempts+1, locked_by=$me, locked_until=now()+30s WHERE id = (SELECT id …
          ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING …</code>: một câu, transaction vài ms.
        </li>
        <li>
          <b>Làm việc ngoài transaction</b>, rồi <code>UPDATE … done WHERE id=$1 AND locked_by=$me</code>.
        </li>
        <li>
          <b>Lỗi</b>: tạm thời → <code>pending</code> + <code>run_at</code> lùi theo backoff, quá N lần → <code>dead</code>; vĩnh viễn → dead ngay.
        </li>
        <li>
          <b>Worker chết</b>: job kẹt ở running tới khi <code>locked_until</code> qua, câu claim nhặt lại. Vì vậy handler phải idempotent.
        </li>
      </ol>

      <h2>So sánh ba cách nhận việc</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Trùng?</th>
            <th>Song song?</th>
            <th>Worker chết</th>
            <th>Ghi chú</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>SELECT rồi UPDATE</td>
            <td>Có, khi hai SELECT cùng khe vài ms</td>
            <td>Có</td>
            <td>Cần lease</td>
            <td>Thêm <code>AND status='pending'</code> + kiểm tra số dòng thì hết trùng, nhưng va nhau nhiều</td>
          </tr>
          <tr>
            <td>FOR UPDATE, làm việc trong transaction</td>
            <td>Không</td>
            <td>Không: mọi worker chờ khoá của job đầu</td>
            <td>Rollback tự động (nhưng mất cả dấu "đã gửi")</td>
            <td>Giữ kết nối và transaction suốt lúc gọi ra ngoài, cản vacuum</td>
          </tr>
          <tr>
            <td>FOR UPDATE SKIP LOCKED + lease</td>
            <td>Không</td>
            <td>Có</td>
            <td>Nhặt lại sau khi lease hết hạn</td>
            <td>Cách chuẩn; dùng trong nhiều thư viện queue trên Postgres</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp và hiểu nhầm</h2>
      <ul>
        <li>Gọi dịch vụ bên ngoài (SMTP, HTTP) bên trong transaction đang giữ khoá: khoá bị giữ bằng đúng thời gian chậm nhất của dịch vụ đó.</li>
        <li>
          Enqueue sau COMMIT, hoặc đẩy job sang Redis/RabbitMQ ngoài transaction: chết giữa hai bước là mất job hoặc job "ma" (xem{' '}
          <a href="#/lesson/transactional-outbox">transactional outbox</a>).
        </li>
        <li>Retry vô hạn, không backoff: một job hỏng chạy lại mãi, dồn tải vào đúng hệ thống đang lỗi.</li>
        <li>Không phân biệt lỗi tạm thời và vĩnh viễn: thử lại email sai địa chỉ 5 lần là 5 lần bị nhà cung cấp chấm điểm xấu.</li>
        <li>
          Lease ngắn hơn thời gian xử lý tối đa: job đang chạy bình thường bị worker khác nhặt, chạy song song hai bản. Đánh dấu done không có{' '}
          <code>AND locked_by=$me</code> thì còn ghi đè trạng thái của nhau.
        </li>
        <li>Tin rằng hàng đợi "exactly-once": với tác dụng phụ ra bên ngoài, chỉ có at-least-once + handler idempotent.</li>
        <li>Không bao giờ xoá job done: bảng phình to, autovacuum chạy mãi, index lớn dần (partial index giúp câu claim, không giúp dung lượng).</li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`-- Mở 2 cửa sổ psql. Cửa sổ 1:
BEGIN; SELECT id FROM jobs WHERE status='pending' ORDER BY id LIMIT 1 FOR UPDATE;
-- Cửa sổ 2 (đứng chờ):
SELECT id FROM jobs WHERE status='pending' ORDER BY id LIMIT 1 FOR UPDATE;
-- Cửa sổ 2, thêm SKIP LOCKED (trả ngay id kế tiếp):
SELECT id FROM jobs WHERE status='pending' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED;
-- Ai đang chờ ai:
SELECT pid, wait_event_type, wait_event, state, now() - xact_start AS tx_age, query FROM pg_stat_activity;
SELECT pid, pg_blocking_pids(pid) FROM pg_stat_activity WHERE wait_event_type = 'Lock';
-- Câu claim có dùng partial index không:
EXPLAIN ANALYZE UPDATE jobs SET status='running' WHERE id = (SELECT id FROM jobs
  WHERE status='pending' AND run_at <= now() ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING id;
-- Bảng có bị phình không:
SELECT n_live_tup, n_dead_tup, last_autovacuum FROM pg_stat_user_tables WHERE relname = 'jobs';`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/transactions-acid">Transaction &amp; ACID</a>, <a href="#/lesson/mvcc">MVCC</a>,{' '}
        <a href="#/lesson/retry-backoff">Retry &amp; backoff</a>, <a href="#/lesson/idempotency-key">Idempotency key</a>,{' '}
        <a href="#/lesson/transactional-outbox">Transactional outbox</a>, <a href="#/lesson/scheduled-jobs">Nhắc lịch khi chạy 3 server</a> (job
        hẹn giờ, cron chạy trùng), <a href="#/lesson/message-queue">Message queue</a>, <a href="#/lesson/rabbitmq">RabbitMQ</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'job-queue-db',
  section: 'scale',
  order: 732,
  level: 'Junior',
  title: 'Tác vụ nền: hàng đợi việc bằng PostgreSQL',
  short: 'Job queue',
  summary:
    'Gửi email sau khi đăng ký mà không bắt người dùng chờ: bảng jobs, nhiều worker cùng lấy việc bằng FOR UPDATE SKIP LOCKED, retry có giới hạn, job treo và việc chạy lại phải idempotent.',
  code: [
    { name: 'signup', lang: 'go', source: '', variants: SIGNUP, caption: 'API đăng ký: gửi ngay vs ghi job cùng transaction' },
    { name: 'worker', lang: 'go', source: '', variants: WORKER, caption: 'Worker: claim SKIP LOCKED, idempotent, retry/dead' },
    { name: 'jobs.sql', lang: 'sql', source: SQL, caption: 'Bảng jobs, 3 cách nhận việc, retry, giám sát' },
  ],
  inputs: [
    {
      key: 'claim',
      label: 'Cách nhận việc',
      type: 'select',
      options: [
        { value: 'naive', label: 'SELECT rồi UPDATE (ngây thơ)' },
        { value: 'forupdate', label: 'FOR UPDATE (giữ khoá khi gửi)' },
        { value: 'skip', label: 'FOR UPDATE SKIP LOCKED + lease' },
      ],
    },
    {
      key: 'fault',
      label: 'Sự cố',
      type: 'select',
      options: [
        { value: 'none', label: 'Không' },
        { value: 'transient', label: 'Job lỗi tạm thời (421) + địa chỉ sai (550)' },
        { value: 'crash', label: 'Worker chết giữa chừng' },
      ],
    },
    { key: 'workers', label: 'Số worker', type: 'range', min: 2, max: 4, step: 1 },
  ],
  defaults: { claim: 'skip', fault: 'crash', workers: 3 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'API, worker đang làm' },
    { tone: 'hw', label: 'PostgreSQL' },
    { tone: 'net', label: 'SMTP' },
    { tone: 'kernel', label: 'Job đang chạy / bị khoá' },
    { tone: 'ok', label: 'Done, đúng một email' },
    { tone: 'dns', label: 'Lỗi tạm thời, chờ thử lại' },
    { tone: 'danger', label: 'Trùng, chết, dead' },
  ],
};

export default lesson;
