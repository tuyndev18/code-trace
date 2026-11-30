import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Ver = 'v1' | 'v2' | 'v3' | 'v4' | 'v2n';
type PodSt = 'ok' | 'err' | 'wait';

interface Pod {
  name: string;
  ver: Ver;
  st: PodSt;
}

interface URow {
  id: number;
  full: string | null;
  disp: string | null;
}

interface Lk {
  who: string;
  mode: string;
  st: 'hold' | 'wait' | 'fail';
}

interface S {
  pods: Pod[];
  rows: URow[];
  /** Trạng thái các cột */
  full: 'notnull' | 'nullable' | 'dropped';
  disp: 'none' | 'nullable' | 'notnull';
  /** Cách ngây thơ: cột fullname bị đổi tên tại chỗ */
  renamed: boolean;
  locks: Lk[];
  ok: number;
  err: number;
  rate: number;
  lastReq: { text: string; tone: Tone } | null;
  backfill: number | null;
  lag: number;
  phase: number;
  hlRows: number[];
  idx: 'none' | 'building' | 'valid';
  msg: { text: string; tone: Tone };
}

const TOTAL = 1_000_000;

const SQL = `-- Mục tiêu: users.fullname -> users.display_name (1 triệu hàng)

-- ✗ Cách ngây thơ: một lệnh, chạy ngay trước khi deploy
ALTER TABLE users RENAME COLUMN fullname TO display_name;

-- ✓ Expand / contract
SET lock_timeout = '3s';            -- chờ khoá quá 3s thì bỏ, thử lại sau
-- 1. Expand: thêm cột mới, cho phép NULL (chỉ sửa catalog)
ALTER TABLE users ADD COLUMN display_name text;
-- 2. Deploy v2: ghi cả hai cột        (user_repo)
-- 3. Backfill theo lô                  (backfill)
-- 4. Deploy v3: đọc display_name
-- 5. Cho phép cột cũ NULL, deploy v4: chỉ ghi cột mới
ALTER TABLE users ALTER COLUMN fullname DROP NOT NULL;
ALTER TABLE users ADD CONSTRAINT display_name_nn
  CHECK (display_name IS NOT NULL) NOT VALID;           -- không quét bảng
ALTER TABLE users VALIDATE CONSTRAINT display_name_nn;   -- quét, không chặn ghi
ALTER TABLE users ALTER COLUMN display_name SET NOT NULL; -- PG12+: bỏ qua quét
ALTER TABLE users DROP CONSTRAINT display_name_nn;
CREATE INDEX CONCURRENTLY idx_users_display_name ON users (display_name);
-- 6. Contract: khi không còn code nào đụng tới cột cũ
ALTER TABLE users DROP COLUMN fullname;
`;

const REPO: CodeFile['variants'] = {
  go: {
    file: 'user_repo.go',
    source: `// user_repo.go (sqlx trên database/sql)
// v1: chỉ biết fullname «v1»
func getV1(id int) (u User, err error) { err = db.Get(&u, "SELECT id, fullname FROM users WHERE id=$1", id); return } «v1,get-v1»
func saveV1(u User) error { _, err := db.Exec("UPDATE users SET fullname=$1 WHERE id=$2", u.Name, u.ID); return err } «v1,save-v1»

// v2: ĐỌC cột cũ, GHI cả hai «v2»
func getV2(id int) (u User, err error) { err = db.Get(&u, "SELECT id, fullname FROM users WHERE id=$1", id); return } «v2»
func saveV2(u User) error { «v2»
	_, err := db.Exec("UPDATE users SET fullname=$1, display_name=$2 WHERE id=$3", u.Name, u.Name, u.ID); return err «v2»
} «v2»

// v3: ĐỌC cột mới, vẫn GHI cả hai (rollback về v2 vẫn an toàn) «v3»
func getV3(id int) (u User, err error) { err = db.Get(&u, "SELECT id, display_name FROM users WHERE id=$1", id); return } «v3»
func saveV3(u User) error { return saveV2(u) } «v3»

// v4: chỉ dùng cột mới «v4»
func getV4(id int) (u User, err error) { err = db.Get(&u, "SELECT id, display_name FROM users WHERE id=$1", id); return } «v4»
func saveV4(u User) error { _, err := db.Exec("UPDATE users SET display_name=$1 WHERE id=$2", u.Name, u.ID); return err } «v4»

// v2 của cách ngây thơ: giả định cột đã đổi tên
func getNaive(id int) (u User, err error) { err = db.Get(&u, "SELECT id, display_name FROM users WHERE id=$1", id); return } «naive»
`,
  },
  node: {
    file: 'user_repo.ts',
    source: `// user_repo.ts (pg-promise)
// v1: chỉ biết fullname «v1»
const getV1 = (id: number) => db.one("SELECT id, fullname FROM users WHERE id=$1", [id]); «v1,get-v1»
const saveV1 = (u: User) => db.none("UPDATE users SET fullname=$1 WHERE id=$2", [u.name, u.id]); «v1,save-v1»

// v2: ĐỌC cột cũ, GHI cả hai «v2»
const getV2 = (id: number) => db.one("SELECT id, fullname FROM users WHERE id=$1", [id]); «v2»
const saveV2 = (u: User) => db.none("UPDATE users SET fullname=$1, display_name=$2 WHERE id=$3", «v2»
                                    [u.name, u.name, u.id]); «v2»

// v3: ĐỌC cột mới, vẫn GHI cả hai (rollback về v2 vẫn an toàn) «v3»
const getV3 = (id: number) => db.one("SELECT id, display_name FROM users WHERE id=$1", [id]); «v3»
const saveV3 = (u: User) => saveV2(u); «v3»

// v4: chỉ dùng cột mới «v4»
const getV4 = (id: number) => db.one("SELECT id, display_name FROM users WHERE id=$1", [id]); «v4»
const saveV4 = (u: User) => db.none("UPDATE users SET display_name=$1 WHERE id=$2", [u.name, u.id]); «v4»

// v2 của cách ngây thơ: giả định cột đã đổi tên
const getNaive = (id: number) => db.one("SELECT id, display_name FROM users WHERE id=$1", [id]); «naive»
`,
  },
  java: {
    file: 'UserRepo.java',
    source: `// UserRepo.java (Spring JdbcTemplate)
// v1: chỉ biết fullname «v1»
User getV1(long id) { return jdbc.queryForObject("SELECT id, fullname FROM users WHERE id=?", USER, id); } «v1,get-v1»
void saveV1(User u) { jdbc.update("UPDATE users SET fullname=? WHERE id=?", u.name(), u.id()); } «v1,save-v1»

// v2: ĐỌC cột cũ, GHI cả hai «v2»
User getV2(long id) { return jdbc.queryForObject("SELECT id, fullname FROM users WHERE id=?", USER, id); } «v2»
void saveV2(User u) { jdbc.update("UPDATE users SET fullname=?, display_name=? WHERE id=?", «v2»
                                  u.name(), u.name(), u.id()); } «v2»

// v3: ĐỌC cột mới, vẫn GHI cả hai (rollback về v2 vẫn an toàn) «v3»
User getV3(long id) { return jdbc.queryForObject("SELECT id, display_name FROM users WHERE id=?", USER, id); } «v3»
void saveV3(User u) { saveV2(u); } «v3»

// v4: chỉ dùng cột mới «v4»
User getV4(long id) { return jdbc.queryForObject("SELECT id, display_name FROM users WHERE id=?", USER, id); } «v4»
void saveV4(User u) { jdbc.update("UPDATE users SET display_name=? WHERE id=?", u.name(), u.id()); } «v4»

// v2 của cách ngây thơ: giả định cột đã đổi tên
User getNaive(long id) { return jdbc.queryForObject("SELECT id, display_name FROM users WHERE id=?", USER, id); } «naive»
`,
  },
  csharp: {
    file: 'UserRepo.cs',
    source: `// UserRepo.cs (Dapper + Npgsql)
// v1: chỉ biết fullname «v1»
Task<User> GetV1(int id) => db.QuerySingleAsync<User>("SELECT id, fullname FROM users WHERE id=@id", new { id }); «v1,get-v1»
Task SaveV1(User u) => db.ExecuteAsync("UPDATE users SET fullname=@Name WHERE id=@Id", u); «v1,save-v1»

// v2: ĐỌC cột cũ, GHI cả hai «v2»
Task<User> GetV2(int id) => db.QuerySingleAsync<User>("SELECT id, fullname FROM users WHERE id=@id", new { id }); «v2»
Task SaveV2(User u) => db.ExecuteAsync( «v2»
    "UPDATE users SET fullname=@Name, display_name=@Name WHERE id=@Id", u); «v2»

// v3: ĐỌC cột mới, vẫn GHI cả hai (rollback về v2 vẫn an toàn) «v3»
Task<User> GetV3(int id) => db.QuerySingleAsync<User>("SELECT id, display_name FROM users WHERE id=@id", new { id }); «v3»
Task SaveV3(User u) => SaveV2(u); «v3»

// v4: chỉ dùng cột mới «v4»
Task<User> GetV4(int id) => db.QuerySingleAsync<User>("SELECT id, display_name FROM users WHERE id=@id", new { id }); «v4»
Task SaveV4(User u) => db.ExecuteAsync("UPDATE users SET display_name=@Name WHERE id=@Id", u); «v4»

// v2 của cách ngây thơ: giả định cột đã đổi tên
Task<User> GetNaive(int id) => db.QuerySingleAsync<User>("SELECT id, display_name FROM users WHERE id=@id", new { id }); «naive»
`,
  },
  rust: {
    file: 'user_repo.rs',
    source: `// user_repo.rs (sqlx)
// v1: chỉ biết fullname «v1»
async fn get_v1(db: &PgPool, id: i64) -> sqlx::Result<User> { «v1,get-v1»
    sqlx::query_as("SELECT id, fullname FROM users WHERE id=$1").bind(id).fetch_one(db).await } «v1,get-v1»
async fn save_v1(db: &PgPool, u: &User) -> sqlx::Result<PgQueryResult> { «v1,save-v1»
    sqlx::query("UPDATE users SET fullname=$1 WHERE id=$2").bind(&u.name).bind(u.id).execute(db).await } «v1,save-v1»

// v2: ĐỌC cột cũ, GHI cả hai (get_v2 giống get_v1) «v2»
async fn save_v2(db: &PgPool, u: &User) -> sqlx::Result<PgQueryResult> { «v2»
    sqlx::query("UPDATE users SET fullname=$1, display_name=$2 WHERE id=$3") «v2»
        .bind(&u.name).bind(&u.name).bind(u.id).execute(db).await } «v2»

// v3: ĐỌC cột mới, vẫn GHI cả hai (rollback về v2 vẫn an toàn) «v3»
async fn get_v3(db: &PgPool, id: i64) -> sqlx::Result<User> { «v3»
    sqlx::query_as("SELECT id, display_name FROM users WHERE id=$1").bind(id).fetch_one(db).await } «v3»
async fn save_v3(db: &PgPool, u: &User) -> sqlx::Result<PgQueryResult> { save_v2(db, u).await } «v3»

// v4: chỉ dùng cột mới (get_v4 giống get_v3) «v4»
async fn save_v4(db: &PgPool, u: &User) -> sqlx::Result<PgQueryResult> { «v4»
    sqlx::query("UPDATE users SET display_name=$1 WHERE id=$2").bind(&u.name).bind(u.id).execute(db).await } «v4»

// v2 của cách ngây thơ: giả định cột đã đổi tên
async fn get_naive(db: &PgPool, id: i64) -> sqlx::Result<User> { «naive»
    sqlx::query_as("SELECT id, display_name FROM users WHERE id=$1").bind(id).fetch_one(db).await } «naive»
`,
  },
};

const BF: CodeFile['variants'] = {
  go: {
    file: 'backfill.go',
    source: `const batch = 10_000

func backfill(ctx context.Context) error {
	for last := int64(0); last < maxID(ctx); {
		_, err := db.Exec(ctx, \`UPDATE users SET display_name = fullname «batch»
			WHERE id > $1 AND id <= $2 «batch»
			  AND display_name IS NULL\`, last, last+batch) «batch»
		if err != nil { return err } «batch»
		last += batch // mỗi lô = 1 transaction ngắn «batch»
		for replicaLagSeconds(ctx) > 2 { «throttle»
			time.Sleep(time.Second) // đừng để replica tụt lại «throttle»
		} «throttle»
		time.Sleep(50 * time.Millisecond) // nhường I/O cho traffic thật
	}
	var left int
	db.QueryRow(ctx, "SELECT count(*) FROM users WHERE display_name IS NULL").Scan(&left) «verify»
	if left != 0 { return fmt.Errorf("còn %d hàng chưa backfill", left) } «verify»
	return nil
}
`,
  },
  node: {
    file: 'backfill.ts',
    source: `const BATCH = 10_000;

async function backfill() {
  let last = 0;
  while (last < (await maxId())) {
    await db.none( «batch»
      \`UPDATE users SET display_name = fullname «batch»
         WHERE id > $1 AND id <= $2 «batch»
           AND display_name IS NULL\`, [last, last + BATCH]); «batch»
    last += BATCH;                          // mỗi lô = 1 transaction ngắn «batch»
    while ((await replicaLagSeconds()) > 2) «throttle»
      await sleep(1000);                    // đừng để replica tụt lại «throttle»
    await sleep(50);                        // nhường I/O cho traffic thật
  }
  const { n } = await db.one("SELECT count(*)::int AS n FROM users WHERE display_name IS NULL"); «verify»
  assert.equal(n, 0); «verify»
}
`,
  },
  java: {
    file: 'Backfill.java',
    source: `static final int BATCH = 10_000;

void backfill() throws InterruptedException {
  long last = 0;
  while (last < maxId()) {
    jdbc.update(""" «batch»
        UPDATE users SET display_name = fullname «batch»
         WHERE id > ? AND id <= ? «batch»
           AND display_name IS NULL""", last, last + BATCH); «batch»
    last += BATCH;                          // mỗi lô = 1 transaction ngắn «batch»
    while (replicaLagSeconds() > 2) «throttle»
      Thread.sleep(1000);                   // đừng để replica tụt lại «throttle»
    Thread.sleep(50);                       // nhường I/O cho traffic thật
  }
  long left = jdbc.queryForObject("SELECT count(*) FROM users WHERE display_name IS NULL", Long.class); «verify»
  Assert.state(left == 0, "backfill chưa xong"); «verify»
}
`,
  },
  csharp: {
    file: 'Backfill.cs',
    source: `const int Batch = 10_000;

async Task Backfill() {
    long last = 0;
    while (last < await MaxId()) {
        await db.ExecuteAsync(@"UPDATE users SET display_name = fullname «batch»
             WHERE id > @lo AND id <= @hi «batch»
               AND display_name IS NULL", new { lo = last, hi = last + Batch }); «batch»
        last += Batch;                          // mỗi lô = 1 transaction ngắn «batch»
        while (await ReplicaLagSeconds() > 2) «throttle»
            await Task.Delay(1000);             // đừng để replica tụt lại «throttle»
        await Task.Delay(50);                   // nhường I/O cho traffic thật
    }
    var left = await db.ExecuteScalarAsync<long>("SELECT count(*) FROM users WHERE display_name IS NULL"); «verify»
    if (left != 0) throw new InvalidOperationException($"còn {left} hàng chưa backfill"); «verify»
}
`,
  },
  rust: {
    file: 'backfill.rs',
    source: `const BATCH: i64 = 10_000;

async fn backfill(db: &PgPool) -> anyhow::Result<()> {
    let mut last = 0;
    while last < max_id(db).await? {
        sqlx::query("UPDATE users SET display_name = fullname «batch»
                      WHERE id > $1 AND id <= $2 «batch»
                        AND display_name IS NULL") «batch»
            .bind(last).bind(last + BATCH).execute(db).await?; «batch»
        last += BATCH;                          // mỗi lô = 1 transaction ngắn «batch»
        while replica_lag_seconds(db).await? > 2.0 { «throttle»
            sleep(Duration::from_secs(1)).await; // đừng để replica tụt lại «throttle»
        } «throttle»
        sleep(Duration::from_millis(50)).await; // nhường I/O cho traffic thật
    }
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM users WHERE display_name IS NULL").fetch_one(db).await?; «verify»
    anyhow::ensure!(left == 0, "còn {left} hàng chưa backfill"); «verify»
    Ok(())
}
`,
  },
};

function lineIn(src: string, needle: string, from = 1): number {
  const lines = src.split('\n');
  for (let i = from - 1; i < lines.length; i++) if (lines[i].includes(needle)) return i + 1;
  return 1;
}
const sql = (a: string, b?: string) => (b ? `migration.sql:${lineIn(SQL, a)}-${lineIn(SQL, b, lineIn(SQL, a))}` : `migration.sql:${lineIn(SQL, a)}`);

const PHASES_EXPAND = ['Expand: ADD COLUMN', 'Deploy v2: ghi kép', 'Backfill theo lô', 'Deploy v3: đọc cột mới', 'v4: ngừng ghi cột cũ', 'Contract: DROP cột cũ'];
const PHASES_NAIVE = ['RENAME COLUMN', 'Rolling deploy v2', 'Rollback về v1'];

const parseStrategy = (v: unknown) => (v === 'naive' ? 'naive' : 'expand');

function build(inputs: Record<string, unknown>) {
  const strat = parseStrategy(inputs.strategy);
  const lt = inputs.longTx === true;

  const r = recorder<S>({
    pods: ['pod-a', 'pod-b', 'pod-c'].map((name) => ({ name, ver: 'v1' as Ver, st: 'ok' as PodSt })),
    rows: [
      { id: 1, full: 'Lan Anh', disp: null },
      { id: 2, full: 'Minh Quân', disp: null },
      { id: 3, full: 'Hà Vy', disp: null },
      { id: 4, full: 'Tuấn', disp: null },
      { id: 5, full: 'Bảo Ngọc', disp: null },
    ],
    full: 'notnull',
    disp: 'none',
    renamed: false,
    locks: [],
    ok: 0,
    err: 0,
    rate: 0,
    lastReq: null,
    backfill: null,
    lag: 0.1,
    phase: -1,
    hlRows: [],
    idx: 'none',
    msg: { text: 'Bấm ▶ để bắt đầu.', tone: 'muted' },
  });
  const s = r.state;
  const traffic = (okN: number, errN = 0) => {
    s.ok += okN;
    s.err += errN;
    s.rate = okN + errN ? Math.round((errN / (okN + errN)) * 100) : 0;
  };
  const allPods = (ver: Ver, st: PodSt = 'ok') => s.pods.forEach((p) => ((p.ver = ver), (p.st = st)));
  const row = (id: number) => s.rows.find((x) => x.id === id)!;

  /* 0 */
  traffic(1200);
  s.lastReq = { text: 'pod-a (v1): SELECT id, fullname → 200', tone: 'ok' };
  s.msg = { text: 'Cần đổi tên cột fullname thành display_name mà không ngừng dịch vụ.', tone: 'muted' };
  r.step({
    title: 'Bảng users 1 triệu hàng, 3 pod v1 đang phục vụ',
    note: (
      <>
        <p>
          Bảng <code>users</code> có cột <code>fullname</code> (NOT NULL). Ba pod chạy phiên bản <b>v1</b> của API, đọc và ghi{' '}
          <code>fullname</code>. Sản phẩm muốn đổi tên thành <code>display_name</code>. Nghe như một dòng SQL.
        </p>
        <p>
          Chiến lược đang chọn: <b>{strat === 'naive' ? 'cách ngây thơ (RENAME rồi deploy)' : 'expand / contract'}</b>
          {lt ? ', và có một transaction báo cáo chạy dài trên bảng users' : ''}.
        </p>
      </>
    ),
    code: sql('Mục tiêu'),
    log: log.app('3 pod v1 · users: 1.000.000 hàng'),
  });

  /* 1 */
  traffic(1200);
  r.step({
    title: 'Rolling deploy: code cũ và code mới chạy cùng lúc',
    note: (
      <>
        <p>
          Kubernetes deploy kiểu <b>rolling update</b> (bài <a href="#/lesson/k8s-deployment">Deployment</a>): thay từng pod một, mỗi pod phải
          qua readiness probe mới thay pod tiếp theo. Trong vài phút, <b>v1 và v2 cùng nhận request</b>. Rollback cũng là một lần rolling deploy
          ngược lại.
        </p>
        <p>
          Hệ quả: ở mọi thời điểm, schema trong database phải chạy được với <b>cả code cũ lẫn code mới</b>. Migration và deploy là hai sự kiện
          tách rời, không bao giờ xảy ra "cùng một lúc".
        </p>
      </>
    ),
    code: 'user_repo:@v1',
    log: log.app('rolling update: maxUnavailable=0, maxSurge=1'),
  });

  /* Khoá chờ khi có transaction dài */
  const lockQueue = (alterText: string, mode: string, withTimeout: boolean) => {
    s.locks = [{ who: 'report-job (SELECT 10 phút)', mode: 'ACCESS SHARE', st: 'hold' }];
    traffic(1200);
    s.lastReq = { text: 'report-job: SELECT … FROM users (đang chạy 7 phút)', tone: 'kernel' };
    s.msg = { text: 'Một job báo cáo đang giữ ACCESS SHARE trên users. Bình thường không sao.', tone: 'kernel' };
    r.step({
      title: 'Một job báo cáo đang đọc users rất lâu',
      note: (
        <p>
          Job báo cáo chạy <code>SELECT</code> nặng trên <code>users</code> đã 7 phút. Nó giữ khoá <b>ACCESS SHARE</b> trên bảng (mọi SELECT
          đều lấy khoá này). ACCESS SHARE không xung đột với SELECT/INSERT/UPDATE khác, nên API vẫn chạy bình thường.
        </p>
      ),
      code: sql(alterText),
      log: log.os('report-job: ACCESS SHARE on users (7 phút)'),
    });

    s.locks = [
      { who: 'report-job', mode: 'ACCESS SHARE', st: 'hold' },
      { who: 'migration: ALTER', mode: 'ACCESS EXCLUSIVE', st: 'wait' },
      { who: 'pod-a: SELECT', mode: 'ACCESS SHARE', st: 'wait' },
      { who: 'pod-b: UPDATE', mode: 'ROW EXCLUSIVE', st: 'wait' },
      { who: 'pod-c: SELECT …', mode: '+ 200 query', st: 'wait' },
    ];
    s.pods.forEach((p) => (p.st = 'wait'));
    traffic(0);
    s.lastReq = { text: 'pod-a: SELECT … chờ khoá sau ALTER', tone: 'danger' };
    s.msg = { text: 'ALTER chờ report-job; mọi query mới xếp hàng SAU ALTER → API đứng hình.', tone: 'danger' };
    r.step({
      title: 'ALTER xin ACCESS EXCLUSIVE: phải chờ, và chặn mọi người phía sau',
      note: (
        <>
          <p>
            Hầu hết lệnh <code>ALTER TABLE</code> cần khoá <b>ACCESS EXCLUSIVE</b>, xung đột với mọi khoá khác, kể cả ACCESS SHARE của SELECT.
            Lệnh ALTER chỉ mất 1 ms để chạy, nhưng phải <b>chờ</b> job báo cáo xong.
          </p>
          <p>
            Tệ hơn: hàng đợi khoá của PostgreSQL là FIFO. Các SELECT mới từ API tuy chỉ cần ACCESS SHARE (tương thích với report-job) nhưng
            xung đột với ALTER đang đứng chờ phía trước, nên phải <b>xếp sau ALTER</b>. Cả bảng users bị "đóng băng" chừng nào report còn
            chạy.
          </p>
        </>
      ),
      code: sql(alterText),
      log: log.warn(`ALTER chờ ${mode}; 200+ query xếp hàng phía sau`),
    });

    if (withTimeout) {
      s.locks = [
        { who: 'report-job', mode: 'ACCESS SHARE', st: 'hold' },
        { who: 'migration: ALTER', mode: 'lock timeout 3s', st: 'fail' },
      ];
      s.pods.forEach((p) => (p.st = 'ok'));
      traffic(1100, 0);
      s.lastReq = { text: 'pod-a (v1): SELECT id, fullname → 200 (trễ 3s)', tone: 'kernel' };
      s.msg = { text: 'ERROR: canceling statement due to lock timeout → hàng đợi được giải phóng.', tone: 'kernel' };
      r.step({
        title: 'lock_timeout = 3s: ALTER tự bỏ cuộc, API sống lại',
        note: (
          <>
            <p>
              Nhờ <code>SET lock_timeout = '3s'</code>, sau 3 giây chờ ALTER bị huỷ với{' '}
              <code>ERROR: canceling statement due to lock timeout</code>. Các query đứng sau nó chạy tiếp. Người dùng chỉ thấy vài request chậm
              3 giây, không có sự cố.
            </p>
            <p>
              Công cụ migration bắt lỗi này và <b>thử lại sau</b> (backoff vài giây, giới hạn số lần). Đồng thời nên đặt{' '}
              <code>statement_timeout</code> cho các job báo cáo, hoặc chạy chúng trên replica.
            </p>
          </>
        ),
        code: sql("SET lock_timeout = '3s'"),
        log: log.warn('ALTER: canceling statement due to lock timeout → retry sau'),
      });
      s.locks = [];
    } else {
      s.locks = [
        { who: 'report-job', mode: 'ACCESS SHARE', st: 'hold' },
        { who: 'migration: ALTER', mode: 'ACCESS EXCLUSIVE', st: 'wait' },
        { who: 'pool: 10/10 conn bận', mode: 'timeout', st: 'fail' },
      ];
      s.pods.forEach((p) => (p.st = 'err'));
      traffic(0, 3400);
      s.lastReq = { text: 'pod-b: pool timeout sau 5s → 503', tone: 'danger' };
      s.msg = { text: 'Connection pool cạn, health check fail, pod bị restart: sự cố toàn hệ thống.', tone: 'danger' };
      r.step({
        title: 'Không có lock_timeout: pool cạn, API trả 503',
        note: (
          <p>
            Mọi kết nối trong pool của các pod đang kẹt chờ khoá. Request mới không lấy được kết nối, timeout, trả 503 (bài{' '}
            <a href="#/lesson/connection-pool">Connection pool</a>). Liveness probe có thể fail khiến pod bị restart, làm mọi thứ tệ hơn. Một lệnh
            "chỉ mất 1 ms" gây sự cố nhiều phút. Đây là nguyên nhân phổ biến nhất của downtime khi migrate trên PostgreSQL.
          </p>
        ),
        code: sql(alterText),
        log: log.warn('pool exhausted, 503 tăng vọt'),
      });
      s.locks = [];
    }
  };

  if (strat === 'naive') {
    s.phase = 0;
    if (lt) lockQueue('RENAME COLUMN', 'ACCESS EXCLUSIVE', false);
    /* RENAME */
    s.renamed = true;
    s.full = 'dropped';
    s.disp = 'notnull';
    s.rows.forEach((x) => ((x.disp = x.full), (x.full = null)));
    s.locks = [{ who: 'migration: RENAME', mode: 'ACCESS EXCLUSIVE', st: 'hold' }];
    s.pods.forEach((p) => (p.st = 'ok'));
    traffic(1200);
    s.lastReq = { text: 'migration: ALTER TABLE … RENAME → 2 ms', tone: 'ok' };
    s.msg = { text: lt ? 'Report xong, RENAME chạy trong 2 ms. Hàng đợi giải phóng.' : 'RENAME chạy trong 2 ms, chỉ sửa catalog.', tone: 'ok' };
    r.step({
      title: 'RENAME COLUMN: 2 ms, không viết lại bảng',
      note: (
        <>
          <p>
            <code>ALTER TABLE users RENAME COLUMN fullname TO display_name</code> chỉ sửa tên trong catalog (<code>pg_attribute</code>), không
            động tới 1 triệu hàng. Nó vẫn cần ACCESS EXCLUSIVE, nhưng giữ trong vài ms{lt ? ' (sau khi report-job kết thúc)' : ''}.
          </p>
          <p>Về mặt database, migration "thành công". Vấn đề nằm ở phía code.</p>
        </>
      ),
      code: sql('RENAME COLUMN'),
      log: log.ok('ALTER TABLE users RENAME COLUMN … (2 ms)'),
    });

    /* v1 vỡ */
    s.locks = [];
    allPods('v1', 'err');
    traffic(0, 3600);
    s.lastReq = { text: 'pod-a (v1): ERROR: column "fullname" does not exist → 500', tone: 'danger' };
    s.msg = { text: '100% request đụng tới users lỗi 500.', tone: 'danger' };
    r.step({
      title: 'Ngay lập tức: mọi pod v1 lỗi "column fullname does not exist"',
      note: (
        <>
          <p>
            Cả ba pod vẫn chạy v1, câu <code>SELECT id, fullname …</code> giờ trả{' '}
            <code>ERROR: column "fullname" does not exist</code> (MySQL: <code>1054 Unknown column 'fullname'</code>). Mọi API đọc/ghi user trả
            500: đăng nhập, xem hồ sơ, đặt hàng.
          </p>
          <p>Migration chạy trước deploy, nhưng deploy còn chưa bắt đầu.</p>
        </>
      ),
      code: 'user_repo:@get-v1',
      log: log.warn('v1: column "fullname" does not exist (500)'),
    });

    s.phase = 1;
    s.pods[0].ver = 'v2n';
    s.pods[0].st = 'ok';
    traffic(1200, 2400);
    s.lastReq = { text: 'pod-a (v2): SELECT id, display_name → 200', tone: 'ok' };
    s.msg = { text: 'pod-a lên v2. pod-b, pod-c vẫn v1: 2/3 request lỗi.', tone: 'danger' };
    r.step({
      title: 'Rolling deploy: pod-a lên v2, hai pod còn lại vẫn lỗi',
      note: (
        <p>
          Pod mới v2 đọc <code>display_name</code>, chạy tốt. Nhưng load balancer vẫn chia đều request cho pod-b và pod-c (v1): khoảng 2/3 request
          vẫn lỗi. Mỗi pod cần thời gian kéo image, khởi động, qua readiness probe.
        </p>
      ),
      code: 'user_repo:@naive',
      log: log.warn('error rate 66%'),
    });

    s.pods[1].ver = 'v2n';
    s.pods[1].st = 'ok';
    traffic(2400, 1200);
    s.lastReq = { text: 'pod-c (v1): ERROR column "fullname" … → 500', tone: 'danger' };
    s.msg = { text: '1/3 request còn lỗi.', tone: 'danger' };
    r.step({
      title: 'pod-b lên v2: còn 1/3 request lỗi',
      note: <p>Từng pod một, tỉ lệ lỗi giảm dần. Toàn bộ khoảng thời gian rollout (thường 2–10 phút) là thời gian sự cố.</p>,
      code: 'user_repo:@naive',
      log: log.warn('error rate 33%'),
    });

    s.pods[2].ver = 'v2n';
    s.pods[2].st = 'ok';
    traffic(3600, 0);
    s.lastReq = { text: 'pod-c (v2): SELECT id, display_name → 200', tone: 'ok' };
    s.msg = { text: `Hết lỗi. Tổng cộng ~${(s.err).toLocaleString('vi-VN')} request lỗi trong lúc rollout.`, tone: 'kernel' };
    r.step({
      title: 'Cả 3 pod lên v2: hết lỗi, sau vài phút sự cố',
      note: (
        <>
          <p>
            Lỗi dừng khi pod v1 cuối cùng biến mất. Tổng cộng hàng nghìn request thất bại. Trong log, người ta sẽ thấy "migration OK", "deploy
            OK", nhưng biểu đồ 5xx có một cột đỏ đúng bằng thời gian rollout.
          </p>
          <p>
            Đảo thứ tự cũng không cứu được: deploy v2 trước thì v2 lỗi <code>column "display_name" does not exist</code> cho tới khi migration
            chạy. Hai thay đổi không tương thích ngược không thể "cùng lúc" trong hệ thống phân tán.
          </p>
        </>
      ),
      code: 'user_repo:@naive',
      log: log.ok('error rate 0%'),
    });

    s.phase = 2;
    allPods('v1', 'err');
    traffic(0, 3600);
    s.lastReq = { text: 'pod-a (v1, rollback): column "fullname" does not exist', tone: 'danger' };
    s.msg = { text: 'v2 có bug → rollback về v1 → v1 không chạy được với schema mới.', tone: 'danger' };
    r.step({
      title: 'v2 có bug, rollback về v1: lại sập toàn bộ',
      note: (
        <>
          <p>
            Một giờ sau phát hiện v2 có bug nghiêm trọng ở chỗ khác. Phản xạ: rollback về v1. Nhưng v1 cần <code>fullname</code>, cột này không
            còn. Rollback code mà không rollback schema là sập; rollback schema (RENAME ngược) thì v2 đang chạy lại sập.
          </p>
          <p>
            Nguyên tắc: migration phải giữ cho <b>phiên bản code trước đó vẫn chạy được</b>, để luôn có đường lui.
          </p>
        </>
      ),
      code: 'user_repo:@get-v1',
      log: log.warn('rollback v1: 100% lỗi'),
    });

    allPods('v2n', 'wait');
    s.locks = [
      { who: 'ALTER … TYPE bigint', mode: 'ACCESS EXCLUSIVE', st: 'hold' },
      { who: 'mọi query vào users', mode: '(chờ ~6 phút)', st: 'wait' },
    ];
    traffic(0, 0);
    s.lastReq = { text: 'ALTER TABLE users ALTER COLUMN id TYPE bigint → viết lại bảng', tone: 'danger' };
    s.msg = { text: 'Lệnh viết lại bảng giữ ACCESS EXCLUSIVE suốt thời gian rewrite.', tone: 'danger' };
    r.step({
      title: 'Bẫy thứ hai: lệnh ALTER viết lại cả bảng',
      note: (
        <>
          <p>
            Có những ALTER không chỉ sửa catalog mà <b>viết lại toàn bộ bảng</b> (và rebuild mọi index) trong khi giữ ACCESS EXCLUSIVE:
          </p>
          <ul>
            <li>
              <code>ALTER COLUMN … TYPE</code> sang kiểu không tương thích nhị phân (<code>int → bigint</code>, <code>text → int</code>).
            </li>
            <li>
              <code>ADD COLUMN … DEFAULT</code> với giá trị <b>volatile</b> (<code>clock_timestamp()</code>, <code>gen_random_uuid()</code>).
              Với hằng số (<code>DEFAULT 0</code>, <code>DEFAULT now()</code> tính một lần) thì PG 11+ chỉ ghi vào catalog, rất nhanh.
            </li>
            <li>
              <code>SET NOT NULL</code> không viết lại nhưng phải <b>quét cả bảng</b> dưới ACCESS EXCLUSIVE.
            </li>
          </ul>
          <p>Với bảng lớn, mỗi lệnh như vậy = vài phút bảng bị khoá hoàn toàn.</p>
        </>
      ),
      code: sql('RENAME COLUMN'),
      log: log.warn('table rewrite under ACCESS EXCLUSIVE'),
    });

    s.locks = [];
    allPods('v2n', 'ok');
    traffic(3600);
    s.msg = { text: 'Chọn "Expand / contract" trong Inputs để xem cách làm an toàn.', tone: 'ok' };
    r.step({
      title: 'Tổng kết',
      note: (
        <p>
          Cách ngây thơ vỡ vì nó là một thay đổi <b>không tương thích ngược</b> áp vào một hệ thống mà code cũ và mới luôn chạy chồng lên nhau.
          Lệnh nhanh vẫn có thể gây sự cố nếu phải chờ khoá. Đổi Inputs sang <b>Expand / contract</b> để xem quy trình 6 pha, và bật/tắt{' '}
          <b>transaction dài</b> để thấy vai trò của <code>lock_timeout</code>.
        </p>
      ),
      log: log.ok('→ thử expand / contract'),
    });
    return r.frames;
  }

  /* ================= Expand / contract ================= */
  s.phase = 0;
  if (lt) {
    lockQueue('ADD COLUMN display_name', 'ACCESS EXCLUSIVE', true);
  }
  s.disp = 'nullable';
  s.locks = [{ who: 'migration: ADD COLUMN', mode: 'ACCESS EXCLUSIVE · 3 ms', st: 'hold' }];
  s.pods.forEach((p) => (p.st = 'ok'));
  traffic(1200);
  s.lastReq = { text: 'migration: ADD COLUMN display_name text → 3 ms', tone: 'ok' };
  s.msg = { text: 'Cột mới, cho phép NULL: chỉ sửa catalog, hàng cũ không bị viết lại.', tone: 'ok' };
  r.step({
    title: lt ? 'Report xong, thử lại: ADD COLUMN thành công trong 3 ms' : 'Pha 1 · Expand: ADD COLUMN display_name (nullable)',
    note: (
      <>
        <p>
          Thêm cột mới, <b>cho phép NULL, không DEFAULT</b>: PostgreSQL chỉ ghi vào catalog, hàng cũ được hiểu là NULL ở cột này, không viết
          lại bảng. Vẫn cần ACCESS EXCLUSIVE nhưng chỉ vài ms, nên luôn chạy kèm <code>lock_timeout</code>
          {lt ? ' (vừa cứu chúng ta ở lần thử đầu)' : ' để không bao giờ đứng chờ và chặn cả bảng'}.
        </p>
        <p>
          Thay đổi này <b>tương thích ngược</b>: v1 không biết cột mới, không sao cả.
        </p>
      </>
    ),
    code: sql('ADD COLUMN display_name'),
    log: log.ok('ALTER TABLE users ADD COLUMN display_name text (3 ms)'),
  });

  s.locks = [];
  traffic(1200);
  s.lastReq = { text: 'pod-b (v1): SELECT id, fullname → 200', tone: 'ok' };
  s.msg = { text: 'v1 vẫn chạy bình thường với schema mới.', tone: 'ok' };
  r.step({
    title: 'v1 không bị ảnh hưởng',
    note: (
      <>
        <p>
          v1 liệt kê cột tường minh (<code>SELECT id, fullname</code>, <code>INSERT … (cols) VALUES</code>) nên cột thừa không ảnh hưởng. Đây là
          trạng thái "schema mới + code cũ" phải luôn chạy được.
        </p>
        <p className="muted">
          Ngoại lệ hay gặp: code dùng <code>INSERT INTO users VALUES (…)</code> không ghi tên cột, hoặc map <code>SELECT *</code> theo vị trí
          cột. Những code đó vỡ ngay cả khi chỉ thêm cột.
        </p>
      </>
    ),
    code: 'user_repo:@get-v1,@save-v1',
    log: log.ok('v1: 200'),
  });

  /* Pha 2: ghi kép */
  s.phase = 1;
  s.pods[0].ver = 'v2';
  row(2).full = 'Minh Quân Lê';
  row(2).disp = 'Minh Quân Lê';
  s.hlRows = [2];
  traffic(1200);
  s.lastReq = { text: 'pod-a (v2): UPDATE … fullname=…, display_name=… → 200', tone: 'ok' };
  s.msg = { text: 'v2 ghi cả hai cột nhưng vẫn ĐỌC fullname (cột mới chưa đủ dữ liệu).', tone: 'net' };
  r.step({
    title: 'Pha 2 · Deploy v2: ghi cả hai cột, vẫn đọc cột cũ',
    note: (
      <>
        <p>
          v2 <b>ghi kép</b>: mỗi lần lưu user thì ghi cùng một giá trị vào <code>fullname</code> và <code>display_name</code>. Nhưng v2 vẫn{' '}
          <b>đọc</b> <code>fullname</code>, vì phần lớn hàng còn NULL ở cột mới.
        </p>
        <p>Rolling deploy đang diễn ra: pod-a là v2, pod-b và pod-c vẫn v1. Cả hai phiên bản đều chạy đúng với schema hiện tại.</p>
      </>
    ),
    code: 'user_repo:@v2',
    log: log.app('pod-a → v2 (dual-write)'),
  });

  row(4).full = 'Tuấn Ngô';
  s.hlRows = [4];
  traffic(1200);
  s.lastReq = { text: 'pod-b (v1): UPDATE users SET fullname=… (id 4) → 200', tone: 'kernel' };
  s.msg = { text: 'v1 sửa hàng 4: chỉ fullname đổi, display_name vẫn NULL.', tone: 'kernel' };
  r.step({
    title: 'Trong lúc rollout, v1 vẫn ghi: chỉ cột cũ được cập nhật',
    note: (
      <>
        <p>
          pod-b (v1) cập nhật user 4. v1 không biết cột mới, nên <code>display_name</code> của hàng 4 vẫn NULL. Không sao, miễn là backfill chạy{' '}
          <b>sau khi mọi pod đã là v2</b>.
        </p>
        <p>
          Nếu backfill chạy sớm, hàng đã backfill có thể bị v1 sửa lại <code>fullname</code> mà <code>display_name</code> giữ giá trị cũ: hai cột
          lệch nhau âm thầm. Phương án khác: dùng <b>trigger</b> trong database giữ hai cột đồng bộ, khi đó không phụ thuộc thứ tự deploy (đổi
          lại là logic ẩn trong DB và thêm chi phí mỗi lần ghi).
        </p>
      </>
    ),
    code: 'user_repo:@save-v1',
    log: log.warn('v1 ghi id=4: display_name vẫn NULL'),
  });

  allPods('v2');
  s.rows.push({ id: 6, full: 'Khoa', disp: 'Khoa' });
  s.hlRows = [6];
  traffic(1200);
  s.lastReq = { text: 'pod-c (v2): INSERT (fullname, display_name) id 6 → 201', tone: 'ok' };
  s.msg = { text: 'Cả 3 pod là v2: từ giờ mọi lần ghi đều ghi cả hai cột.', tone: 'ok' };
  r.step({
    title: 'Rollout xong: mọi pod ghi kép',
    note: (
      <p>
        Từ thời điểm này, mọi hàng mới và mọi hàng được sửa đều có <code>display_name</code> đúng. Chỉ còn các hàng cũ chưa ai đụng tới là NULL.
        Đây là việc của backfill. Kiểm tra trước: không còn pod v1 nào (<code>kubectl rollout status</code>), không còn job/cron/worker nào chạy
        code cũ.
      </p>
    ),
    code: 'user_repo:@v2',
    log: log.ok('rollout v2 hoàn tất'),
  });

  /* Pha 3: backfill */
  s.phase = 2;
  s.backfill = 10_000;
  s.rows.forEach((x) => {
    if (x.disp === null) x.disp = x.full;
  });
  s.hlRows = [1, 3, 4, 5];
  s.lag = 0.2;
  traffic(1200);
  s.lastReq = { text: 'backfill: UPDATE … WHERE id > 0 AND id <= 10000 → 10.000 hàng, 180 ms', tone: 'net' };
  s.msg = { text: 'Lô 1/100: 10.000 hàng trong một transaction ngắn.', tone: 'net' };
  r.step({
    title: 'Pha 3 · Backfill lô đầu tiên: id 1 → 10.000',
    note: (
      <>
        <p>
          Chép <code>fullname</code> sang <code>display_name</code> theo <b>lô nhỏ</b>, mỗi lô một transaction ngắn, theo khoảng khoá chính.
          Điều kiện <code>display_name IS NULL</code> làm cho script <b>chạy lại được</b> (idempotent): dừng giữa chừng, chạy lại, không ghi đè
          dữ liệu v2 đã ghi.
        </p>
        <p className="muted">Mô phỏng chỉ vẽ 6 hàng đầu; các hàng 1, 3, 4, 5 thuộc lô đầu tiên.</p>
      </>
    ),
    code: 'backfill:@batch',
    log: log.os('batch 1: 10.000 rows, 180 ms'),
  });

  s.backfill = 420_000;
  s.lag = 2.6;
  s.hlRows = [];
  traffic(1150);
  s.lastReq = { text: 'backfill: replica lag 2.6s > 2s → tạm dừng', tone: 'kernel' };
  s.msg = { text: 'Replica tụt 2.6 giây → backfill tạm nghỉ cho replica đuổi kịp.', tone: 'kernel' };
  r.step({
    title: 'Vì sao không UPDATE cả bảng một lần? Theo dõi replica lag',
    note: (
      <>
        <p>
          Một câu <code>UPDATE users SET display_name = fullname</code> cho 1 triệu hàng sẽ: khoá 1 triệu hàng tới khi xong (mọi request sửa user
          bị chờ), sinh hàng GB WAL một lúc, làm replica tụt lại nhiều phút (đọc từ replica ra dữ liệu cũ), tạo 1 triệu dead tuple (bài{' '}
          <a href="#/lesson/mvcc">MVCC</a>), và nếu lỗi ở 99% thì rollback toàn bộ.
        </p>
        <p>
          Chạy theo lô cho phép <b>tự điều tốc</b>: kiểm tra replica lag sau mỗi lô, vượt ngưỡng thì nghỉ (bài{' '}
          <a href="#/lesson/replication">Replication</a>). Ngủ ngắn giữa các lô để nhường I/O cho traffic thật.
        </p>
      </>
    ),
    code: 'backfill:@throttle',
    log: log.warn('replica lag 2.6s → sleep'),
  });

  s.backfill = TOTAL;
  s.lag = 0.1;
  traffic(1200);
  s.lastReq = { text: 'SELECT count(*) WHERE display_name IS NULL → 0', tone: 'ok' };
  s.msg = { text: 'Backfill xong: 100 lô, ~4 phút, không request nào bị ảnh hưởng.', tone: 'ok' };
  r.step({
    title: 'Backfill xong, kiểm chứng: 0 hàng NULL',
    note: (
      <p>
        Đừng tin script, hãy đếm: <code>SELECT count(*) FROM users WHERE display_name IS NULL</code> phải là 0. Với bảng rất lớn có thể đếm theo
        từng khoảng id. Nên so thêm vài mẫu <code>fullname = display_name</code> để chắc hai cột khớp.
      </p>
    ),
    code: 'backfill:@verify',
    log: log.ok('NULL còn lại: 0'),
  });

  /* Pha 4: đọc cột mới */
  s.phase = 3;
  allPods('v3');
  traffic(1200);
  s.lastReq = { text: 'pod-a (v3): SELECT id, display_name → 200', tone: 'ok' };
  s.msg = { text: 'v3 đọc display_name, vẫn ghi cả hai cột: rollback về v2 vẫn an toàn.', tone: 'dns' };
  r.step({
    title: 'Pha 4 · Deploy v3: chuyển ĐỌC sang cột mới',
    note: (
      <>
        <p>
          v3 đọc <code>display_name</code>. Nhưng v3 <b>vẫn ghi cả hai cột</b>. Lý do: nếu v3 có bug và phải rollback về v2, v2 đọc{' '}
          <code>fullname</code>, nên <code>fullname</code> phải luôn đúng. Mỗi bước chỉ thay đổi một thứ, và mỗi bước đều lùi được.
        </p>
        <p className="muted">
          Với hệ thống lớn có thể chuyển đọc dần bằng feature flag (1% → 10% → 100%) và so sánh kết quả hai cột ("shadow read") trước khi tin
          hẳn.
        </p>
      </>
    ),
    code: 'user_repo:@v3',
    log: log.app('rollout v3: read display_name'),
  });

  /* Pha 5: ngừng ghi cột cũ */
  s.phase = 4;
  s.full = 'nullable';
  s.locks = [{ who: 'ALTER … DROP NOT NULL', mode: 'ACCESS EXCLUSIVE · 2 ms', st: 'hold' }];
  traffic(1200);
  s.lastReq = { text: 'migration: ALTER COLUMN fullname DROP NOT NULL → 2 ms', tone: 'ok' };
  s.msg = { text: 'Trước khi ngừng ghi fullname, phải bỏ NOT NULL của nó.', tone: 'kernel' };
  r.step({
    title: 'Pha 5 · Chuẩn bị: bỏ NOT NULL ở cột cũ',
    note: (
      <p>
        Bẫy dễ quên: <code>fullname</code> đang NOT NULL. Nếu v4 ngừng ghi nó, mọi INSERT của v4 sẽ lỗi{' '}
        <code>null value in column "fullname" violates not-null constraint</code>. Nên phải <code>DROP NOT NULL</code> trước (chỉ sửa catalog,
        nhanh, vẫn kèm lock_timeout).
      </p>
    ),
    code: sql('DROP NOT NULL'),
    log: log.os('fullname: DROP NOT NULL'),
  });

  s.locks = [];
  allPods('v4');
  s.rows.push({ id: 7, full: null, disp: 'Phúc' });
  s.hlRows = [7];
  traffic(1200);
  s.lastReq = { text: 'pod-b (v4): INSERT (display_name) id 7 → 201', tone: 'ok' };
  s.msg = { text: 'v4 chỉ dùng display_name. fullname của hàng mới là NULL.', tone: 'ok' };
  r.step({
    title: 'Deploy v4: chỉ đọc và ghi display_name',
    note: (
      <p>
        Hàng mới (id 7) có <code>fullname = NULL</code>. Từ đây, rollback về v3 vẫn được (v3 đọc cột mới), nhưng rollback về v2 thì không, vì{' '}
        <code>fullname</code> bắt đầu thiếu dữ liệu. Đây là "điểm không quay lại" của cột cũ; chỉ đi qua khi v3 đã chạy ổn định đủ lâu.
      </p>
    ),
    code: 'user_repo:@v4',
    log: log.app('rollout v4: display_name only'),
  });

  s.disp = 'notnull';
  s.locks = [{ who: 'VALIDATE CONSTRAINT', mode: 'SHARE UPDATE EXCLUSIVE', st: 'hold' }];
  s.hlRows = [];
  traffic(1200);
  s.lastReq = { text: 'pod-c (v4): UPDATE display_name … → 200 (không bị chặn)', tone: 'ok' };
  s.msg = { text: 'CHECK NOT VALID → VALIDATE (không chặn ghi) → SET NOT NULL bỏ qua quét.', tone: 'ok' };
  r.step({
    title: 'Thêm NOT NULL cho display_name mà không khoá bảng lâu',
    note: (
      <>
        <p>
          <code>SET NOT NULL</code> trực tiếp sẽ quét 1 triệu hàng dưới ACCESS EXCLUSIVE. Cách an toàn trong PostgreSQL:
        </p>
        <ol>
          <li>
            <code>ADD CONSTRAINT … CHECK (display_name IS NOT NULL) NOT VALID</code>: chỉ áp dụng cho ghi mới, không quét, khoá rất ngắn.
          </li>
          <li>
            <code>VALIDATE CONSTRAINT</code>: quét bảng nhưng chỉ giữ <b>SHARE UPDATE EXCLUSIVE</b>, đọc và ghi vẫn chạy bình thường.
          </li>
          <li>
            <code>SET NOT NULL</code>: PostgreSQL 12+ thấy đã có CHECK hợp lệ chứng minh không có NULL nên <b>bỏ qua bước quét</b>. Sau đó xoá
            CHECK thừa.
          </li>
        </ol>
        <p className="muted">Cùng mẹo NOT VALID + VALIDATE dùng cho FOREIGN KEY mới trên bảng lớn.</p>
      </>
    ),
    code: sql('ADD CONSTRAINT display_name_nn', 'DROP CONSTRAINT display_name_nn'),
    log: log.ok('VALIDATE CONSTRAINT (writes not blocked) → SET NOT NULL'),
  });

  s.idx = 'building';
  s.locks = [{ who: 'CREATE INDEX CONCURRENTLY', mode: 'SHARE UPDATE EXCLUSIVE', st: 'hold' }];
  traffic(1200);
  s.lastReq = { text: 'pod-a (v4): UPDATE … → 200 (index đang build, không chặn)', tone: 'ok' };
  s.msg = { text: 'CREATE INDEX CONCURRENTLY: build trong nền, ghi vẫn chạy.', tone: 'dns' };
  r.step({
    title: 'Index cho cột mới: CREATE INDEX CONCURRENTLY',
    note: (
      <>
        <p>
          <code>CREATE INDEX</code> thường giữ khoá SHARE: <b>chặn mọi INSERT/UPDATE/DELETE</b> suốt thời gian build. Bản{' '}
          <code>CONCURRENTLY</code> chỉ giữ SHARE UPDATE EXCLUSIVE, quét bảng hai lần và chờ các transaction cũ kết thúc: chậm hơn, nhưng ghi vẫn
          chạy.
        </p>
        <p>
          Lưu ý: không chạy được trong transaction block (nhiều tool migration bọc mỗi file trong BEGIN/COMMIT, phải tắt cho file này). Nếu
          thất bại giữa chừng (vd vi phạm UNIQUE), nó để lại index <b>INVALID</b>: vẫn tốn chi phí ghi mà không được dùng để đọc. Phải{' '}
          <code>DROP INDEX CONCURRENTLY</code> rồi tạo lại.
        </p>
      </>
    ),
    code: sql('CREATE INDEX CONCURRENTLY'),
    log: log.os('CREATE INDEX CONCURRENTLY idx_users_display_name'),
  });

  /* Pha 6: contract */
  s.phase = 5;
  s.idx = 'valid';
  s.full = 'dropped';
  s.locks = [{ who: 'DROP COLUMN fullname', mode: 'ACCESS EXCLUSIVE · 2 ms', st: 'hold' }];
  traffic(1200);
  s.lastReq = { text: 'migration: ALTER TABLE users DROP COLUMN fullname → 2 ms', tone: 'ok' };
  s.msg = { text: 'Contract: cột cũ biến mất. Không request nào lỗi trong suốt quá trình.', tone: 'ok' };
  r.step({
    title: 'Pha 6 · Contract: DROP COLUMN fullname',
    note: (
      <>
        <p>
          Khi chắc chắn không còn gì đọc/ghi <code>fullname</code> (mọi service, job, báo cáo BI, view, trigger, CDC consumer) và đã qua cửa sổ
          rollback, mới xoá cột. Trong PostgreSQL, <code>DROP COLUMN</code> chỉ đánh dấu cột là đã xoá trong catalog, rất nhanh; dung lượng được
          thu hồi dần khi hàng được ghi lại.
        </p>
        <p>
          Nhiều đội để pha contract ở một release <b>sau đó vài ngày/tuần</b>. Một số ORM (Rails) cache danh sách cột, nên phải đánh dấu "bỏ qua
          cột" trong code trước khi drop.
        </p>
      </>
    ),
    code: sql('DROP COLUMN fullname'),
    log: log.ok('DROP COLUMN fullname · 0 lỗi suốt quá trình'),
  });

  s.locks = [];
  traffic(1200);
  s.msg = { text: `Tổng: ${s.ok.toLocaleString('vi-VN')} request thành công, ${s.err} lỗi.`, tone: 'ok' };
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Expand / contract biến một thay đổi phá vỡ thành chuỗi thay đổi nhỏ, <b>mỗi bước tương thích với code trước và sau nó</b>: thêm cột →
          ghi kép → backfill → chuyển đọc → ngừng ghi cũ → xoá. Đổi lại: 4 lần deploy, nhiều ngày, và kỷ luật dọn dẹp. Mọi lệnh DDL đều chạy với{' '}
          <code>lock_timeout</code>.
        </p>
        <p>
          Thử chọn <b>Cách ngây thơ</b> để so sánh, và bật <b>transaction dài</b> để thấy một lệnh "1 ms" có thể chặn cả bảng thế nào.
        </p>
      </>
    ),
    log: log.ok('expand/contract hoàn tất'),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const VER_TONE: Record<Ver, Tone> = { v1: 'app', v2: 'net', v3: 'dns', v4: 'ok', v2n: 'net' };
const VER_SUB: Record<Ver, string> = {
  v1: 'dùng fullname',
  v2: 'ghi kép',
  v3: 'đọc cột mới',
  v4: 'chỉ cột mới',
  v2n: 'đọc display_name',
};

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const strat = parseStrategy(inputs.strategy);
  const phases = strat === 'naive' ? PHASES_NAIVE : PHASES_EXPAND;

  const head = ['id'];
  if (s.full !== 'dropped') head.push(s.full === 'notnull' ? 'fullname (NOT NULL)' : 'fullname');
  if (s.disp !== 'none') head.push(s.disp === 'notnull' ? 'display_name (NN)' : 'display_name');
  const nul = <span style={{ color: 'var(--muted)', fontStyle: 'italic' }}>NULL</span>;
  const rows: ReactNode[][] = s.rows.map((x) => {
    const c: ReactNode[] = [x.id];
    if (s.full !== 'dropped') c.push(x.full ?? nul);
    if (s.disp !== 'none') c.push(x.disp ?? nul);
    return c;
  });

  const lockColor = (st: Lk['st']) => (st === 'hold' ? 'var(--c-kernel)' : st === 'wait' ? 'var(--c-danger)' : 'var(--muted)');

  return (
    <Stage label="Mô phỏng migration không downtime">
      <Label x={20} y={30} size={17} weight={700}>
        {strat === 'naive' ? 'Cách ngây thơ: RENAME rồi deploy' : 'Expand / contract: fullname → display_name'}
      </Label>
      <Label x={940} y={30} size={14} anchor="end" tone={s.rate > 0 ? 'danger' : 'ok'} mono>
        lỗi: {s.rate}%
      </Label>

      {/* Pods */}
      {s.pods.map((p, i) => {
        const x = 20 + i * 112;
        const tone: Tone = p.st === 'err' ? 'danger' : VER_TONE[p.ver];
        const pill = p.st === 'ok' ? '✓ 200' : p.st === 'err' ? '✗ 500' : '⏳ chờ';
        return (
          <g key={p.name}>
            <Box x={x} y={48} w={104} h={86} title={`${p.name} · ${p.ver === 'v2n' ? 'v2' : p.ver}`} sub={VER_SUB[p.ver]} tone={tone} active={p.st !== 'ok'} />
            <Pill x={x + 52} y={104} text={pill} tone={p.st === 'ok' ? 'ok' : p.st === 'err' ? 'danger' : 'kernel'} anchor="middle" solid={p.st !== 'ok'} />
          </g>
        );
      })}

      {/* Traffic */}
      <Html x={20} y={146} w={330} h={104}>
        <div className="minitable tone-muted" style={{ padding: '6px 10px', fontSize: 13.5, lineHeight: 1.45 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span>
              Thành công: <b className="mono">{s.ok.toLocaleString('vi-VN')}</b>
            </span>
            <span style={{ color: s.err ? 'var(--c-danger)' : undefined }}>
              Lỗi: <b className="mono">{s.err.toLocaleString('vi-VN')}</b>
            </span>
          </div>
          <div style={{ height: 8, background: 'var(--line-2)', borderRadius: 4, margin: '4px 0 6px', overflow: 'hidden' }}>
            <div style={{ width: `${s.rate}%`, height: '100%', background: 'var(--c-danger)' }} />
          </div>
          {s.lastReq && (
            <div className="mono" style={{ fontFamily: 'var(--mono)', fontSize: 11.5, color: `var(--c-${s.lastReq.tone})`, lineHeight: 1.35 }}>
              {s.lastReq.text}
            </div>
          )}
        </div>
      </Html>

      {/* Lock queue */}
      <Box x={20} y={262} w={330} h={182} title="Khoá trên bảng users" sub="hàng đợi khoá (FIFO)" tone="kernel" active={s.locks.some((l) => l.st === 'wait')} />
      <Html x={30} y={310} w={310} h={128}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: '21px' }}>
          {s.locks.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 14 }}>(chỉ khoá nhẹ của query thường)</div>
          ) : (
            s.locks.map((l, i) => (
              <div key={i} style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 6, color: lockColor(l.st) }}>
                <span style={{ whiteSpace: 'nowrap' }}>
                  {l.st === 'hold' ? '🔒' : l.st === 'wait' ? '⏳' : '✗'} {l.who}
                </span>
                <span style={{ whiteSpace: 'nowrap', marginLeft: 'auto' }}>{l.mode}</span>
              </div>
            ))
          )}
        </div>
      </Html>

      {/* Bảng users */}
      <Html x={370} y={48} w={290} h={250}>
        <MiniTable
          title={`users · ${TOTAL.toLocaleString('vi-VN')} hàng (vẽ ${s.rows.length})`}
          tone="hw"
          head={head}
          rows={rows}
          highlight={s.hlRows.map((id) => s.rows.findIndex((x) => x.id === id)).filter((i) => i >= 0)}
        />
      </Html>

      {/* Backfill / index */}
      <Html x={370} y={310} w={290} h={134}>
        <div className="minitable tone-net" style={{ padding: '6px 12px', fontSize: 13.5, lineHeight: 1.45 }}>
          <div style={{ fontSize: 15, marginBottom: 2 }}>Backfill & index</div>
          {s.backfill === null ? (
            <div style={{ color: 'var(--muted)' }}>{strat === 'naive' ? 'Cách ngây thơ không cần backfill (RENAME).' : 'Chưa chạy.'}</div>
          ) : (
            <>
              <div>
                Đã chép: <b className="mono">{s.backfill.toLocaleString('vi-VN')}</b> / {TOTAL.toLocaleString('vi-VN')}
              </div>
              <div style={{ height: 8, background: 'var(--line-2)', borderRadius: 4, margin: '3px 0', overflow: 'hidden' }}>
                <div style={{ width: `${(s.backfill / TOTAL) * 100}%`, height: '100%', background: 'var(--c-net)' }} />
              </div>
              <div style={{ color: s.lag > 2 ? 'var(--c-kernel)' : 'var(--muted)' }}>
                Replica lag: <b className="mono">{s.lag}s</b> {s.lag > 2 ? '(tạm dừng)' : ''}
              </div>
            </>
          )}
          <div style={{ color: s.idx === 'none' ? 'var(--muted)' : 'var(--c-dns)' }}>
            Index display_name: {s.idx === 'none' ? 'chưa có' : s.idx === 'building' ? 'đang build (CONCURRENTLY)' : 'VALID ✓'}
          </div>
        </div>
      </Html>

      {/* Phases */}
      <Box x={680} y={48} w={260} h={396} title={strat === 'naive' ? 'Các bước (ngây thơ)' : 'Sáu pha expand / contract'} tone="dns" />
      <Html x={692} y={84} w={238} h={352}>
        <div style={{ fontSize: 14.5, lineHeight: 1.3 }}>
          {phases.map((p, i) => {
            const done = i < s.phase;
            const cur = i === s.phase;
            return (
              <div
                key={p}
                style={{
                  display: 'flex',
                  gap: 8,
                  alignItems: 'center',
                  padding: '7px 8px',
                  marginBottom: 6,
                  borderRadius: 8,
                  border: `2px solid ${cur ? (strat === 'naive' ? 'var(--c-danger)' : 'var(--c-dns)') : done ? 'var(--c-ok)' : 'var(--line-2)'}`,
                  background: cur ? 'color-mix(in srgb, var(--c-dns) 12%, transparent)' : 'transparent',
                  opacity: !done && !cur ? 0.6 : 1,
                }}
              >
                <b className="mono" style={{ fontFamily: 'var(--mono)', width: 18 }}>
                  {done ? '✓' : cur ? '▶' : i + 1}
                </b>
                <span>{p}</span>
              </div>
            );
          })}
          <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 8 }}>
            {strat === 'naive'
              ? 'Schema và code đổi không tương thích → luôn có cửa sổ lỗi.'
              : 'Mỗi pha tương thích với code trước và sau nó → luôn rollback được một bước.'}
          </div>
        </div>
      </Html>

      <Html x={20} y={456} w={920} h={64}>
        <div className={`minitable tone-${s.msg.tone}`} style={{ padding: '8px 14px', fontSize: 16 }}>
          {s.msg.text}
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao migration lại gây downtime?</h2>
      <p>
        Trên laptop, đổi schema là chạy một file SQL rồi khởi động lại app. Trên production có hai khác biệt lớn: (1) code cũ và code mới{' '}
        <b>chạy chồng lên nhau</b> trong lúc rolling deploy, và có thể phải rollback; (2) bảng đang nhận hàng nghìn query mỗi giây, nên mọi lệnh
        DDL phải tranh khoá với chúng. Downtime khi migrate gần như luôn đến từ một trong hai: <b>thay đổi không tương thích</b> với code đang
        chạy, hoặc <b>khoá</b> giữ quá lâu (hoặc chờ quá lâu).
      </p>

      <h2>Expand / contract (parallel change)</h2>
      <table>
        <thead>
          <tr>
            <th>Pha</th>
            <th>Schema</th>
            <th>Code</th>
            <th>Rollback được về</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>1. Expand</td>
            <td>ADD COLUMN mới, nullable</td>
            <td>v1 (không đổi)</td>
            <td>v1</td>
          </tr>
          <tr>
            <td>2. Ghi kép</td>
            <td>—</td>
            <td>v2: ghi cả hai, đọc cũ</td>
            <td>v1</td>
          </tr>
          <tr>
            <td>3. Backfill</td>
            <td>chép dữ liệu theo lô</td>
            <td>v2</td>
            <td>v1</td>
          </tr>
          <tr>
            <td>4. Chuyển đọc</td>
            <td>—</td>
            <td>v3: đọc mới, ghi cả hai</td>
            <td>v2</td>
          </tr>
          <tr>
            <td>5. Ngừng ghi cũ</td>
            <td>DROP NOT NULL cột cũ; NOT NULL cột mới</td>
            <td>v4: chỉ cột mới</td>
            <td>v3</td>
          </tr>
          <tr>
            <td>6. Contract</td>
            <td>DROP COLUMN cũ</td>
            <td>v4</td>
            <td>v4 (cột cũ đã mất)</td>
          </tr>
        </tbody>
      </table>
      <p>
        Cùng khuôn mẫu cho: đổi kiểu cột (thêm cột kiểu mới, ghi kép, backfill), tách bảng, đổi khoá chính sang bigint, chuyển dữ liệu sang
        service khác. Quy tắc: <b>không bao giờ</b> đổi tên/xoá/đổi nghĩa thứ mà code đang chạy còn dùng.
      </p>

      <h2>Khoá của các lệnh DDL trong PostgreSQL</h2>
      <table>
        <thead>
          <tr>
            <th>Lệnh</th>
            <th>Khoá</th>
            <th>Chặn gì</th>
            <th>An toàn trên bảng lớn?</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>ADD COLUMN nullable / DEFAULT hằng (PG 11+)</td>
            <td>ACCESS EXCLUSIVE (vài ms)</td>
            <td>Mọi thứ, trong vài ms</td>
            <td>Có, kèm lock_timeout</td>
          </tr>
          <tr>
            <td>ADD COLUMN DEFAULT volatile, ALTER TYPE (đa số)</td>
            <td>ACCESS EXCLUSIVE + viết lại bảng</td>
            <td>Mọi thứ, nhiều phút</td>
            <td>Không: dùng expand/contract</td>
          </tr>
          <tr>
            <td>SET NOT NULL</td>
            <td>ACCESS EXCLUSIVE + quét bảng</td>
            <td>Mọi thứ trong lúc quét</td>
            <td>Dùng CHECK NOT VALID → VALIDATE trước (PG 12+)</td>
          </tr>
          <tr>
            <td>ADD FOREIGN KEY / CHECK</td>
            <td>SHARE ROW EXCLUSIVE + quét</td>
            <td>Ghi</td>
            <td>Thêm NOT VALID, rồi VALIDATE CONSTRAINT</td>
          </tr>
          <tr>
            <td>CREATE INDEX</td>
            <td>SHARE</td>
            <td>Mọi INSERT/UPDATE/DELETE</td>
            <td>Không: dùng CONCURRENTLY</td>
          </tr>
          <tr>
            <td>CREATE INDEX CONCURRENTLY, VALIDATE CONSTRAINT</td>
            <td>SHARE UPDATE EXCLUSIVE</td>
            <td>DDL khác, VACUUM</td>
            <td>Có</td>
          </tr>
          <tr>
            <td>RENAME COLUMN, DROP COLUMN</td>
            <td>ACCESS EXCLUSIVE (vài ms)</td>
            <td>Mọi thứ, vài ms</td>
            <td>Nhanh, nhưng phá code đang chạy</td>
          </tr>
        </tbody>
      </table>
      <p>
        Hàng đợi khoá là FIFO: một ALTER đang <i>chờ</i> ACCESS EXCLUSIVE sẽ chặn mọi query đến sau nó, kể cả SELECT. Vì vậy câu đầu tiên của mọi
        migration nên là <code>SET lock_timeout = '3s'</code> (hoặc nhỏ hơn), và tool migration phải retry khi gặp lỗi lock timeout.
      </p>

      <h2>MySQL khác thế nào</h2>
      <ul>
        <li>
          <b>Online DDL</b>: <code>ALTER TABLE … ALGORITHM=INSTANT</code> (8.0.12+: thêm cột; 8.0.29+: thêm/xoá cột ở mọi vị trí),{' '}
          <code>ALGORITHM=INPLACE, LOCK=NONE</code> (tạo index, nhiều thay đổi khác) cho phép ghi đồng thời. Ghi rõ ALGORITHM/LOCK để MySQL{' '}
          <b>báo lỗi</b> thay vì lặng lẽ chọn cách copy bảng.
        </li>
        <li>
          <b>Metadata lock (MDL)</b> đóng vai trò như ACCESS EXCLUSIVE: ALTER chờ MDL sau một transaction dài và chặn mọi query phía sau, y như
          PostgreSQL. Đặt <code>SET SESSION lock_wait_timeout = 5</code> trước DDL.
        </li>
        <li>
          Với bảng lớn hoặc thay đổi không online được: <b>gh-ost</b> (đọc binlog) hoặc <b>pt-online-schema-change</b> (dùng trigger) tạo bảng
          bóng, chép dữ liệu theo lô có điều tốc, rồi đổi tên nguyên tử.
        </li>
        <li>INPLACE vẫn có thể làm replica tụt lại lâu vì replica áp DDL tuần tự sau khi primary xong.</li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Tách migration khỏi deploy.</b> Migration "expand" chạy trước deploy (job riêng trong pipeline, không phải lúc app khởi động: 10 pod
          cùng khởi động = 10 lần chạy migration tranh nhau). Migration "contract" là một release riêng, sau khi mọi code cũ đã biến mất.
        </li>
        <li>
          <b>Lint migration trong CI.</b> Các công cụ như strong_migrations (Rails), squawk (PostgreSQL), hoặc quy tắc review nội bộ chặn những lệnh
          nguy hiểm: CREATE INDEX không CONCURRENTLY, ADD COLUMN DEFAULT volatile, SET NOT NULL trực tiếp, RENAME/DROP cột còn được dùng.
        </li>
        <li>
          <b>Flyway/Liquibase/Alembic/Prisma</b> mặc định bọc mỗi migration trong transaction. CREATE INDEX CONCURRENTLY phải chạy ngoài
          transaction (Flyway: tách file và cấu hình không bọc; Alembic: <code>autocommit_block()</code>).
        </li>
        <li>
          <b>Backfill là một job vận hành</b>, không phải một câu SQL: có điều tốc, chạy lại được, có metric tiến độ, dừng được, và tôn trọng
          replica lag. Bảng hàng tỉ hàng có thể backfill nhiều ngày.
        </li>
        <li>
          <b>Đếm người dùng của cột</b> trước khi contract: <code>pg_stat_statements</code> có còn câu nào nhắc tới cột cũ? Service khác, job ETL,
          dashboard BI, CDC pipeline (bài <a href="#/lesson/cdc">CDC</a>) có đọc nó không?
        </li>
        <li>
          <b>Expand/contract cũng áp dụng cho API</b>: thêm field mới, client chuyển dần, rồi mới bỏ field cũ. Cùng tư duy với Kafka schema
          evolution.
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>RENAME/DROP cột trong cùng release với code mới: sập trong suốt thời gian rolling deploy, và không rollback được.</li>
        <li>
          Quên <code>lock_timeout</code>: một ALTER chờ sau transaction dài làm đứng cả bảng (thường gặp nhất với session "idle in transaction"
          hoặc job báo cáo).
        </li>
        <li>
          <code>CREATE INDEX</code> (không CONCURRENTLY) trên bảng lớn: chặn ghi nhiều phút. Hoặc CONCURRENTLY thất bại để lại index INVALID mà không
          ai biết. Kiểm tra: <code>SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid</code>.
        </li>
        <li>Backfill bằng một câu UPDATE khổng lồ: khoá hàng lâu, replica tụt, WAL bùng nổ, bloat.</li>
        <li>Backfill trước khi mọi pod ghi kép: hàng do code cũ sửa sau backfill bị lệch giữa hai cột.</li>
        <li>Ngừng ghi cột cũ khi nó còn NOT NULL: INSERT lỗi hàng loạt.</li>
        <li>
          Thêm cột NOT NULL không DEFAULT vào bảng có dữ liệu: lỗi ngay; thêm NOT NULL DEFAULT trên PostgreSQL &lt; 11 hoặc với default volatile:
          viết lại bảng.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>
          <b>Đổi tên một cột trên bảng 500 triệu hàng mà không downtime?</b> Expand/contract 6 pha như trên; mọi DDL kèm lock_timeout; backfill
          theo lô có điều tốc; contract ở release sau.
        </li>
        <li>
          <b>Vì sao một ALTER chỉ mất 1 ms lại làm sập API?</b> Nó chờ ACCESS EXCLUSIVE sau một transaction dài; hàng đợi khoá FIFO làm mọi query
          mới xếp sau nó; pool kết nối cạn.
        </li>
        <li>
          <b>CREATE INDEX CONCURRENTLY đánh đổi gì?</b> Chậm hơn (2 lần quét, chờ transaction cũ), không chạy trong transaction, có thể để lại
          index INVALID; đổi lại không chặn ghi.
        </li>
        <li>
          <b>Thêm FK vào bảng lớn?</b> <code>ADD CONSTRAINT … FOREIGN KEY … NOT VALID</code> rồi <code>VALIDATE CONSTRAINT</code>; nhớ tạo index
          cho cột FK (CONCURRENTLY).
        </li>
        <li>
          <b>Migration chạy lúc app khởi động có vấn đề gì?</b> Nhiều pod chạy song song, deploy bị chặn bởi migration chậm, rollback code không
          rollback schema; nên chạy như một bước riêng trong pipeline (bài <a href="#/lesson/cicd-deploy">CI/CD</a>).
        </li>
      </ol>

      <h2>Lệnh thực tế</h2>
      <pre>
        <code>{`-- Đầu mỗi migration (PostgreSQL)
SET lock_timeout = '3s';
SET statement_timeout = '15min';      -- cho backfill/validate

-- Có transaction dài nào sẽ chặn DDL không?
SELECT pid, state, now() - xact_start AS tx_age, left(query, 60)
FROM pg_stat_activity
WHERE xact_start < now() - interval '1 minute' ORDER BY xact_start;

-- Ai đang chờ ai (chạy trong lúc migrate)
SELECT pid, pg_blocking_pids(pid) AS blocked_by, wait_event_type, left(query, 60)
FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0;
SELECT relation::regclass, mode, granted, pid FROM pg_locks WHERE relation = 'users'::regclass;

-- Tiến độ CREATE INDEX CONCURRENTLY (PG 12+)
SELECT phase, blocks_done, blocks_total FROM pg_stat_progress_create_index;
-- Index INVALID còn sót
SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;

-- Replica lag (trên primary)
SELECT client_addr, replay_lag FROM pg_stat_replication;

-- MySQL
SET SESSION lock_wait_timeout = 5;
ALTER TABLE users ADD COLUMN display_name VARCHAR(255) NULL, ALGORITHM=INSTANT;
ALTER TABLE users ADD INDEX idx_dn (display_name), ALGORITHM=INPLACE, LOCK=NONE;
gh-ost --alter="ADD COLUMN display_name VARCHAR(255)" --table=users --execute ...`}</code>
      </pre>
      <p className="muted">
        Đơn giản hoá trong mô phỏng: số request, thời gian và replica lag là minh hoạ; bảng chỉ vẽ vài hàng; mỗi lần deploy được vẽ gọn trong 1–3
        bước. Số phiên bản PostgreSQL nêu trong bài: DEFAULT hằng không viết lại bảng từ PG 11, SET NOT NULL dùng CHECK hợp lệ từ PG 12.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'zero-downtime-migration',
  section: 'db',
  order: 520,
  level: 'Middle',
  title: 'Migration không downtime: expand & contract',
  short: 'Migration an toàn',
  summary: 'Đổi schema khi hệ thống vẫn chạy: thêm cột trước, ghi kép, backfill, chuyển đọc, rồi mới xoá cột cũ.',
  code: [
    { name: 'migration.sql', lang: 'sql', source: SQL, caption: 'Cách ngây thơ và 6 pha expand / contract' },
    { name: 'user_repo', lang: 'go', source: '', variants: REPO, caption: 'Code truy cập users qua các phiên bản' },
    { name: 'backfill', lang: 'go', source: '', variants: BF, caption: 'Backfill theo lô, có điều tốc' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Chiến lược',
      type: 'select',
      options: [
        { value: 'naive', label: 'Cách ngây thơ: RENAME COLUMN rồi deploy' },
        { value: 'expand', label: 'Expand / contract (6 pha)' },
      ],
    },
    { key: 'longTx', label: 'Có transaction dài đang đọc users', type: 'toggle', hint: 'Xem lệnh ALTER bị kẹt trong hàng đợi khoá' },
  ],
  defaults: { strategy: 'expand', longTx: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Pod v1 (code cũ)' },
    { tone: 'net', label: 'Pod v2 / backfill' },
    { tone: 'dns', label: 'Pod v3 / các pha' },
    { tone: 'ok', label: 'Pod v4 / thành công' },
    { tone: 'kernel', label: 'Khoá' },
    { tone: 'danger', label: 'Lỗi / đang bị chặn' },
    { tone: 'hw', label: 'Dữ liệu bảng' },
  ],
};

export default lesson;
