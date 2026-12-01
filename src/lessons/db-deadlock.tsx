import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type TxId = 'T1' | 'T2';
type TxSt = 'idle' | 'running' | 'waiting' | 'aborted' | 'committed';
type Eng = 'pg' | 'mysql';

interface Stmt {
  text: string;
  res?: string;
  tone?: Tone;
}

interface Tx {
  st: TxSt;
  stmts: Stmt[];
  /** Hàng đang chờ khoá (null = không chờ). */
  want: number | null;
  /** Thời điểm (ms) bắt đầu chờ. */
  waitSince: number | null;
  attempt: number;
}

interface Row {
  id: number;
  name: string;
  bal: number;
  /** Giá trị mới chưa commit (null = không có). */
  pending: number | null;
  holder: TxId | null;
}

interface S {
  rows: Row[];
  tx: Record<TxId, Tx>;
  clock: number;
  cfg: string[];
  det: { text: string; tone?: Tone }[];
  detecting: boolean;
  app: { code: string; msg: string; action: string; tone: Tone } | null;
  banner: { text: string; tone: Tone } | null;
  focus: TxId | 'det' | null;
}

const SQL = `-- accounts(id, name, balance): 1 = An, 2 = Bình
-- Hai request chuyển tiền chạy cùng lúc, mỗi bên một kết nối

-- T1: An chuyển 10 cho Bình (khoá hàng 1 rồi hàng 2)
BEGIN;
UPDATE accounts SET balance = balance - 10 WHERE id = 1;
UPDATE accounts SET balance = balance + 10 WHERE id = 2;
COMMIT;

-- T2: Bình chuyển 20 cho An (khoá hàng 2 rồi hàng 1: NGƯỢC)
BEGIN;
UPDATE accounts SET balance = balance - 20 WHERE id = 2;
UPDATE accounts SET balance = balance + 20 WHERE id = 1;
COMMIT;

-- Cách sửa: mọi transaction khoá theo id tăng dần ($1 = src, $2 = dst, $3 = amt)
BEGIN;
SELECT id FROM accounts WHERE id IN ($1, $2)
  ORDER BY id FOR UPDATE;
UPDATE accounts SET balance = balance - $3 WHERE id = $1;
UPDATE accounts SET balance = balance + $3 WHERE id = $2;
COMMIT;

-- Giới hạn thời gian chờ khoá cho phiên (PostgreSQL)
SET lock_timeout = '2s';
-- MySQL: SET innodb_lock_wait_timeout = 5;  (mặc định 50 giây)
`;

const DETECTOR: CodeFile['variants'] = {
  go: {
    file: 'lockmgr.go',
    source: `// lockmgr.go: database cấp khoá và tìm chu trình thế nào (đơn giản hoá)
const deadlockTimeout = time.Second // PostgreSQL: deadlock_timeout, mặc định 1s

func acquire(tx *Tx, row *Row) error {
	if row.holder == nil || row.holder == tx {
		row.holder = tx // khoá được ngay
		return nil
	}
	tx.waitingFor = row // thêm cạnh tx -> row.holder «wait-edge»
	if engine == MySQL { // innodb_deadlock_detect = ON «mysql-check»
		checkDeadlock(tx) // kiểm tra NGAY lúc bắt đầu chờ «mysql-check»
	} «mysql-check»
	for row.holder != nil && row.holder != tx { «wait-loop»
		if engine == Postgres && tx.waited() > deadlockTimeout { «pg-check»
			checkDeadlock(tx) // Postgres: chờ đủ lâu mới kiểm tra «pg-check»
		} «pg-check»
		if lockTimeout > 0 && tx.waited() > lockTimeout {
			return ErrLockNotAvailable // 55P03 / 1205: chờ quá lâu
		}
		sleepUntilWoken(tx)
	}
	row.holder = tx // người giữ đã nhả: tới lượt mình «granted»
	tx.waitingFor = nil «granted»
	return nil
}

func checkDeadlock(start *Tx) bool { «check»
	path, tx := []*Tx{start}, start «check»
	for tx.waitingFor != nil { // đi theo cạnh "tx chờ ai" «check»
		tx = tx.waitingFor.holder «check»
		if tx == start { // quay về chỗ xuất phát: chu trình «check»
			victim := pickVictim(path) // pg: chính start; mysql: bên "nhẹ" hơn «check,victim»
			abort(victim) // 40P01 / 1213, nhả MỌI khoá «check,victim»
			return true «check»
		}
		if slices.Contains(path, tx) {
			return false // vòng không chứa start
		}
		path = append(path, tx)
	}
	return false // không có chu trình: chỉ là chờ
}

func releaseAll(tx *Tx) { // COMMIT hoặc ROLLBACK «release»
	for _, row := range tx.lockedRows { «release»
		row.holder = nil «release»
		wakeUpWaiters(row) «release»
	} «release»
} «release»
`,
  },
  node: {
    file: 'lockmgr.ts',
    source: `// lockmgr.ts: database cấp khoá và tìm chu trình thế nào (đơn giản hoá)
const DEADLOCK_TIMEOUT = 1000; // ms; PostgreSQL: deadlock_timeout, mặc định 1s

async function acquire(tx: Tx, row: Row) {
  if (row.holder === null || row.holder === tx) {
    row.holder = tx; // khoá được ngay
    return;
  }
  tx.waitingFor = row; // thêm cạnh tx -> row.holder «wait-edge»
  if (ENGINE === "mysql") // innodb_deadlock_detect = ON «mysql-check»
    checkDeadlock(tx); // kiểm tra NGAY lúc bắt đầu chờ «mysql-check»
  while (row.holder !== null && row.holder !== tx) { «wait-loop»
    if (ENGINE === "pg" && waited(tx) > DEADLOCK_TIMEOUT) «pg-check»
      checkDeadlock(tx); // Postgres: chờ đủ lâu mới kiểm tra «pg-check»
    if (LOCK_TIMEOUT && waited(tx) > LOCK_TIMEOUT)
      throw new LockNotAvailable(); // 55P03 / 1205: chờ quá lâu
    await sleepUntilWoken(tx);
  }
  row.holder = tx; // người giữ đã nhả: tới lượt mình «granted»
  tx.waitingFor = null; «granted»
}

function checkDeadlock(start: Tx): boolean { «check»
  const path = [start]; «check»
  let tx = start; «check»
  while (tx.waitingFor !== null) { // đi theo cạnh "tx chờ ai" «check»
    tx = tx.waitingFor.holder!; «check»
    if (tx === start) { // quay về chỗ xuất phát: chu trình «check»
      const victim = pickVictim(path); // pg: chính start; mysql: bên "nhẹ" hơn «check,victim»
      abort(victim); // 40P01 / 1213, nhả MỌI khoá «check,victim»
      return true; «check»
    }
    if (path.includes(tx)) return false; // vòng không chứa start
    path.push(tx);
  }
  return false; // không có chu trình: chỉ là chờ
}

function releaseAll(tx: Tx) { // COMMIT hoặc ROLLBACK «release»
  for (const row of tx.lockedRows) { «release»
    row.holder = null; «release»
    wakeUpWaiters(row); «release»
  } «release»
} «release»
`,
  },
  java: {
    file: 'LockManager.java',
    source: `// LockManager.java: database cấp khoá và tìm chu trình thế nào (đơn giản hoá)
static final Duration DEADLOCK_TIMEOUT = Duration.ofSeconds(1); // PostgreSQL: deadlock_timeout

synchronized void acquire(Tx tx, Row row) throws InterruptedException {
  if (row.holder == null || row.holder == tx) {
    row.holder = tx; // khoá được ngay
    return;
  }
  tx.waitingFor = row; // thêm cạnh tx -> row.holder «wait-edge»
  if (ENGINE == Engine.MYSQL) // innodb_deadlock_detect = ON «mysql-check»
    checkDeadlock(tx); // kiểm tra NGAY lúc bắt đầu chờ «mysql-check»
  while (row.holder != null && row.holder != tx) { «wait-loop»
    if (ENGINE == Engine.PG && tx.waited().compareTo(DEADLOCK_TIMEOUT) > 0) «pg-check»
      checkDeadlock(tx); // Postgres: chờ đủ lâu mới kiểm tra «pg-check»
    if (lockTimeout != null && tx.waited().compareTo(lockTimeout) > 0)
      throw new LockNotAvailableException(); // 55P03 / 1205: chờ quá lâu
    wait(100); // ngủ tới khi được đánh thức
  }
  row.holder = tx; // người giữ đã nhả: tới lượt mình «granted»
  tx.waitingFor = null; «granted»
}

boolean checkDeadlock(Tx start) { «check»
  List<Tx> path = new ArrayList<>(List.of(start)); «check»
  Tx tx = start; «check»
  while (tx.waitingFor != null) { // đi theo cạnh "tx chờ ai" «check»
    tx = tx.waitingFor.holder; «check»
    if (tx == start) { // quay về chỗ xuất phát: chu trình «check»
      Tx victim = pickVictim(path); // pg: chính start; mysql: bên "nhẹ" hơn «check,victim»
      abort(victim); // 40P01 / 1213, nhả MỌI khoá «check,victim»
      return true; «check»
    }
    if (path.contains(tx)) return false; // vòng không chứa start
    path.add(tx);
  }
  return false; // không có chu trình: chỉ là chờ
}

synchronized void releaseAll(Tx tx) { // COMMIT hoặc ROLLBACK «release»
  for (Row row : tx.lockedRows) row.holder = null; «release»
  notifyAll(); // đánh thức mọi tx đang chờ «release»
} «release»
`,
  },
  csharp: {
    file: 'LockManager.cs',
    source: `// LockManager.cs: database cấp khoá và tìm chu trình thế nào (đơn giản hoá)
static readonly TimeSpan DeadlockTimeout = TimeSpan.FromSeconds(1); // PostgreSQL: deadlock_timeout

void Acquire(Tx tx, Row row) {
    lock (gate) {
        if (row.Holder is null || row.Holder == tx) {
            row.Holder = tx; // khoá được ngay
            return;
        }
        tx.WaitingFor = row; // thêm cạnh tx -> row.Holder «wait-edge»
        if (engine == DbEngine.MySql) // innodb_deadlock_detect = ON «mysql-check»
            CheckDeadlock(tx); // kiểm tra NGAY lúc bắt đầu chờ «mysql-check»
        while (row.Holder is not null && row.Holder != tx) { «wait-loop»
            if (engine == DbEngine.Postgres && tx.Waited > DeadlockTimeout) «pg-check»
                CheckDeadlock(tx); // Postgres: chờ đủ lâu mới kiểm tra «pg-check»
            if (lockTimeout is { } lt && tx.Waited > lt)
                throw new LockNotAvailableException(); // 55P03 / 1205: chờ quá lâu
            Monitor.Wait(gate, 100); // ngủ tới khi được đánh thức
        }
        row.Holder = tx; // người giữ đã nhả: tới lượt mình «granted»
        tx.WaitingFor = null; «granted»
    }
}

bool CheckDeadlock(Tx start) { «check»
    var path = new List<Tx> { start }; «check»
    var tx = start; «check»
    while (tx.WaitingFor is not null) { // đi theo cạnh "tx chờ ai" «check»
        tx = tx.WaitingFor.Holder!; «check»
        if (tx == start) { // quay về chỗ xuất phát: chu trình «check»
            var victim = PickVictim(path); // pg: chính start; mysql: bên "nhẹ" hơn «check,victim»
            Abort(victim); // 40P01 / 1213, nhả MỌI khoá «check,victim»
            return true; «check»
        }
        if (path.Contains(tx)) return false; // vòng không chứa start
        path.Add(tx);
    }
    return false; // không có chu trình: chỉ là chờ
}

void ReleaseAll(Tx tx) { // COMMIT hoặc ROLLBACK «release»
    lock (gate) { «release»
        foreach (var row in tx.LockedRows) row.Holder = null; «release»
        Monitor.PulseAll(gate); // đánh thức mọi tx đang chờ «release»
    } «release»
} «release»
`,
  },
  rust: {
    file: 'lock_manager.rs',
    source: `// lock_manager.rs: database cấp khoá và tìm chu trình thế nào (đơn giản hoá)
const DEADLOCK_TIMEOUT: Duration = Duration::from_secs(1); // PostgreSQL: deadlock_timeout

impl LockManager {
    async fn acquire(&self, tx: TxId, row: RowId) -> Result<(), DbError> {
        let mut st = self.state.lock().await;
        if st.holder(row).is_none_or(|h| h == tx) {
            st.holders.insert(row, tx); // khoá được ngay
            return Ok(());
        }
        st.waiting_for.insert(tx, row); // thêm cạnh tx -> holder(row) «wait-edge»
        if self.engine == Engine::MySql { // innodb_deadlock_detect = ON «mysql-check»
            st.check_deadlock(tx); // kiểm tra NGAY lúc bắt đầu chờ «mysql-check»
        } «mysql-check»
        while st.holder(row).is_some_and(|h| h != tx) { «wait-loop»
            if self.engine == Engine::Pg && st.waited(tx) > DEADLOCK_TIMEOUT { «pg-check»
                st.check_deadlock(tx); // Postgres: chờ đủ lâu mới kiểm tra «pg-check»
            } «pg-check»
            if self.lock_timeout.is_some_and(|t| st.waited(tx) > t) {
                return Err(DbError::LockNotAvailable); // 55P03 / 1205: chờ quá lâu
            }
            st = self.sleep_until_woken(st).await; // nhả mutex, ngủ, lấy lại
        }
        st.holders.insert(row, tx); // người giữ đã nhả: tới lượt mình «granted»
        st.waiting_for.remove(&tx); «granted»
        Ok(())
    }
}

impl State {
    fn check_deadlock(&mut self, start: TxId) -> bool { «check»
        let (mut path, mut tx) = (vec![start], start); «check»
        while let Some(&row) = self.waiting_for.get(&tx) { // đi theo cạnh "tx chờ ai" «check»
            tx = self.holders[&row]; «check»
            if tx == start { // quay về chỗ xuất phát: chu trình «check»
                let victim = pick_victim(&path); // pg: chính start; mysql: bên "nhẹ" hơn «check,victim»
                self.abort(victim); // 40P01 / 1213, nhả MỌI khoá «check,victim»
                return true; «check»
            }
            if path.contains(&tx) { return false; } // vòng không chứa start
            path.push(tx);
        }
        false // không có chu trình: chỉ là chờ
    }

    fn release_all(&mut self, tx: TxId) { // COMMIT hoặc ROLLBACK «release»
        self.holders.retain(|_, h| *h != tx); «release»
        self.notify.notify_waiters(); // đánh thức mọi tx đang chờ «release»
    } «release»
}
`,
  },
};

const TRANSFER: CodeFile['variants'] = {
  go: {
    file: 'transfer.go',
    source: `// transfer.go: thứ tự khoá + vòng retry (pgx)
func transfer(ctx context.Context, src, dst int64, amount int) error { «transfer»
	for attempt := 1; attempt <= 5; attempt++ { «transfer»
		err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error { // BEGIN ... COMMIT / ROLLBACK «transfer»
			if lockOrdering { «transfer,lock-order»
				_, err := tx.Exec(ctx, "SELECT id FROM accounts WHERE id IN ($1, $2) "+ «transfer,lock-order»
					"ORDER BY id FOR UPDATE", src, dst) «transfer,lock-order»
				if err != nil { «transfer,lock-order»
					return err «transfer,lock-order»
				} «transfer,lock-order»
			} «transfer,lock-order»
			if _, err := tx.Exec(ctx, "UPDATE accounts SET balance = balance - $1 WHERE id = $2", amount, src); err != nil { «transfer»
				return err «transfer»
			} «transfer»
			_, err := tx.Exec(ctx, "UPDATE accounts SET balance = balance + $1 WHERE id = $2", amount, dst) «transfer»
			return err «transfer»
		}) «transfer»
		var pgErr *pgconn.PgError «transfer,retry»
		if !errors.As(err, &pgErr) || !strings.HasPrefix(pgErr.Code, "40") { // SQLSTATE lớp 40: 40P01, 40001 «transfer,retry»
			return err // nil = đã COMMIT; lỗi khác thì không thử lại «transfer,retry»
		} «transfer,retry»
		time.Sleep(time.Duration(rand.Int64N(int64(20*time.Millisecond) << attempt))) // backoff + jitter «transfer,retry»
	} «transfer»
	return ErrTooManyRetries «transfer»
} «transfer»
`,
  },
  node: {
    file: 'transfer.ts',
    source: `// transfer.ts: thứ tự khoá + vòng retry (node-postgres)
export async function transfer(src: number, dst: number, amount: number, maxAttempts = 5) { «transfer»
  for (let attempt = 1; attempt <= maxAttempts; attempt++) { «transfer»
    const c = await pool.connect(); «transfer»
    try { «transfer»
      await c.query("BEGIN"); «transfer»
      if (LOCK_ORDERING) «transfer,lock-order»
        await c.query("SELECT id FROM accounts WHERE id IN ($1, $2) ORDER BY id FOR UPDATE", [src, dst]); «transfer,lock-order»
      await c.query("UPDATE accounts SET balance = balance - $1 WHERE id = $2", [amount, src]); «transfer»
      await c.query("UPDATE accounts SET balance = balance + $1 WHERE id = $2", [amount, dst]); «transfer»
      await c.query("COMMIT"); «transfer»
      return "ok"; «transfer»
    } catch (e: any) { «transfer,retry»
      await c.query("ROLLBACK"); «transfer,retry»
      if (!String(e.code).startsWith("40")) throw e; // SQLSTATE lớp 40: 40P01, 40001 «transfer,retry»
      await sleep(Math.random() * 20 * 2 ** attempt); // backoff + jitter (ms) «transfer,retry»
    } finally { «transfer»
      c.release(); «transfer»
    } «transfer»
  } «transfer»
  throw new TooManyRetries(src, dst); «transfer»
} «transfer»
`,
  },
  java: {
    file: 'TransferService.java',
    source: `// TransferService.java: thứ tự khoá + vòng retry (Spring JdbcTemplate)
public String transfer(long src, long dst, int amount) throws InterruptedException { «transfer»
  for (int attempt = 1; attempt <= 5; attempt++) { «transfer»
    try { «transfer»
      txTemplate.executeWithoutResult(status -> { // BEGIN ... COMMIT / ROLLBACK «transfer»
        if (LOCK_ORDERING) «transfer,lock-order»
          jdbc.queryForList("SELECT id FROM accounts WHERE id IN (?, ?) ORDER BY id FOR UPDATE", «transfer,lock-order»
              Long.class, src, dst); «transfer,lock-order»
        jdbc.update("UPDATE accounts SET balance = balance - ? WHERE id = ?", amount, src); «transfer»
        jdbc.update("UPDATE accounts SET balance = balance + ? WHERE id = ?", amount, dst); «transfer»
      }); «transfer»
      return "ok"; // đã COMMIT «transfer»
    } catch (ConcurrencyFailureException e) { // Spring dịch SQLSTATE 40P01, 40001 thành lỗi này «transfer,retry»
      // (MySQL 1213 cũng mang SQLSTATE 40001) «transfer,retry»
      Thread.sleep(ThreadLocalRandom.current().nextLong(20L << attempt)); // backoff + jitter (ms) «transfer,retry»
    } «transfer,retry»
  } «transfer»
  throw new TooManyRetriesException(src, dst); «transfer»
} «transfer»
`,
  },
  csharp: {
    file: 'TransferService.cs',
    source: `// TransferService.cs: thứ tự khoá + vòng retry (Npgsql)
async Task<string> Transfer(long src, long dst, decimal amount, int maxAttempts = 5) { «transfer»
    for (var attempt = 1; attempt <= maxAttempts; attempt++) { «transfer»
        try { «transfer»
            await using var conn = await db.OpenConnectionAsync(); «transfer»
            await using var tx = await conn.BeginTransactionAsync(); // BEGIN ... COMMIT / ROLLBACK «transfer»
            if (LockOrdering) «transfer,lock-order»
                await Exec(conn, "SELECT id FROM accounts WHERE id IN ($1, $2) ORDER BY id FOR UPDATE", src, dst); «transfer,lock-order»
            await Exec(conn, "UPDATE accounts SET balance = balance - $1 WHERE id = $2", amount, src); «transfer»
            await Exec(conn, "UPDATE accounts SET balance = balance + $1 WHERE id = $2", amount, dst); «transfer»
            await tx.CommitAsync(); «transfer»
            return "ok"; // đã COMMIT (lỗi giữa chừng: Dispose tự ROLLBACK) «transfer»
        } catch (PostgresException e) when (e.SqlState.StartsWith("40")) { // SQLSTATE lớp 40: 40P01, 40001 «transfer,retry»
            await Task.Delay(Random.Shared.Next(20 << attempt)); // backoff + jitter (ms) «transfer,retry»
        } «transfer,retry»
    } «transfer»
    throw new TooManyRetriesException(src, dst); «transfer»
} «transfer»
`,
  },
  rust: {
    file: 'transfer.rs',
    source: `// transfer.rs: thứ tự khoá + vòng retry (sqlx)
async fn transfer(pool: &PgPool, src: i64, dst: i64, amount: i64) -> Result<(), AppError> { «transfer»
    for attempt in 1..=5u32 { «transfer»
        match try_transfer(pool, src, dst, amount).await { «transfer»
            Ok(()) => return Ok(()), // đã COMMIT «transfer»
            Err(sqlx::Error::Database(e)) if e.code().is_some_and(|c| c.starts_with("40")) => { // 40P01, 40001 «transfer,retry»
                let jitter = rand::random_range(0..20u64 << attempt); «transfer,retry»
                tokio::time::sleep(Duration::from_millis(jitter)).await; // backoff + jitter «transfer,retry»
            } «transfer,retry»
            Err(e) => return Err(e.into()), «transfer»
        } «transfer»
    } «transfer»
    Err(AppError::TooManyRetries(src, dst)) «transfer»
} «transfer»

async fn try_transfer(pool: &PgPool, src: i64, dst: i64, amount: i64) -> sqlx::Result<()> { «transfer»
    let mut tx = pool.begin().await?; // BEGIN; drop mà chưa commit = ROLLBACK «transfer»
    if LOCK_ORDERING { «transfer,lock-order»
        sqlx::query("SELECT id FROM accounts WHERE id IN ($1, $2) ORDER BY id FOR UPDATE") «transfer,lock-order»
            .bind(src).bind(dst).execute(&mut *tx).await?; «transfer,lock-order»
    } «transfer,lock-order»
    sqlx::query("UPDATE accounts SET balance = balance - $1 WHERE id = $2") «transfer»
        .bind(amount).bind(src).execute(&mut *tx).await?; «transfer»
    sqlx::query("UPDATE accounts SET balance = balance + $1 WHERE id = $2") «transfer»
        .bind(amount).bind(dst).execute(&mut *tx).await?; «transfer»
    tx.commit().await «transfer»
} «transfer»
`,
  },
};

function lineIn(src: string, needle: string, from = 1): number {
  const lines = src.split('\n');
  for (let i = from - 1; i < lines.length; i++) if (lines[i].includes(needle)) return i + 1;
  return 1;
}
const sql = (a: string, b?: string) => (b ? `sessions.sql:${lineIn(SQL, a)}-${lineIn(SQL, b, lineIn(SQL, a))}` : `sessions.sql:${lineIn(SQL, a)}`);
const sqlNth = (needle: string, nth: number) => {
  let at = 0;
  for (let i = 0; i < nth; i++) at = lineIn(SQL, needle, at + 1);
  return `sessions.sql:${at}`;
};
/** Dòng code lúc bắt đầu chờ: Postgres hẹn giờ, MySQL kiểm tra ngay. */
const waitRef = (pg: boolean) =>
  pg ? 'detector:@wait-edge,@wait-loop,@pg-check' : 'detector:@wait-edge,@mysql-check';

const ENG_NAME: Record<Eng, string> = { pg: 'PostgreSQL', mysql: 'MySQL InnoDB' };

const parse = (inputs: Record<string, unknown>) => {
  const ordered = inputs.ordering === true || inputs.ordering === 'true';
  const eng: Eng = String(inputs.engine ?? 'pg') === 'mysql' ? 'mysql' : 'pg';
  return { ordered, eng };
};

function build(inputs: Record<string, unknown>) {
  const { ordered, eng } = parse(inputs);
  const PG = eng === 'pg';
  const ERR = PG ? 'ERROR 40P01' : 'ERROR 1213';
  const CFG_BASE = PG
    ? ['deadlock_timeout = 1s', 'lock_timeout = 0 (chờ mãi)']
    : ['innodb_deadlock_detect = ON', 'innodb_lock_wait_timeout = 50s'];

  const r = recorder<S>({
    rows: [
      { id: 1, name: 'An', bal: 100, pending: null, holder: null },
      { id: 2, name: 'Bình', bal: 100, pending: null, holder: null },
    ],
    tx: {
      T1: { st: 'idle', stmts: [], want: null, waitSince: null, attempt: 1 },
      T2: { st: 'idle', stmts: [], want: null, waitSince: null, attempt: 1 },
    },
    clock: 0,
    cfg: CFG_BASE,
    det: [],
    detecting: false,
    app: null,
    banner: null,
    focus: null,
  });
  const s = r.state;
  const row = (id: number) => s.rows.find((x) => x.id === id)!;
  const last = (t: TxId) => s.tx[t].stmts[s.tx[t].stmts.length - 1];
  const lock = (t: TxId, id: number) => {
    row(id).holder = t;
    s.tx[t].want = null;
    s.tx[t].waitSince = null;
    s.tx[t].st = 'running';
  };
  const wait = (t: TxId, id: number) => {
    s.tx[t].want = id;
    s.tx[t].waitSince = s.clock;
    s.tx[t].st = 'waiting';
  };
  const write = (id: number, delta: number) => {
    const rw = row(id);
    rw.pending = (rw.pending ?? rw.bal) + delta;
  };
  const release = (t: TxId, commit: boolean) => {
    for (const rw of s.rows)
      if (rw.holder === t) {
        if (commit && rw.pending !== null) rw.bal = rw.pending;
        rw.pending = null;
        rw.holder = null;
      }
    s.tx[t].want = null;
    s.tx[t].waitSince = null;
    s.tx[t].st = commit ? 'committed' : 'aborted';
  };
  const clean = () => {
    s.det = [];
    s.detecting = false;
  };

  /* 0 */
  r.step({
    title: 'Hai lệnh chuyển tiền chạy cùng lúc',
    note: (
      <>
        <p>
          Bảng <code>accounts</code> có hai hàng: <b>#1 An</b> và <b>#2 Bình</b>, mỗi người 100. Cùng một lúc có hai request:{' '}
          <b>T1</b> chuyển 10 từ An sang Bình, <b>T2</b> chuyển 20 từ Bình sang An. Mỗi request chạy trên một kết nối riêng, trong một
          transaction riêng.
        </p>
        <p>
          Mỗi <code>UPDATE</code> phải <b>khoá ghi</b> hàng nó sửa, và giữ khoá đó tới khi COMMIT hoặc ROLLBACK. Người đọc thường không bị
          chặn (nhờ <a href="#/lesson/mvcc">MVCC</a>), nhưng người <i>ghi</i> cùng hàng thì phải xếp hàng chờ.
        </p>
        <p className="muted">
          Chế độ: <b>{ENG_NAME[eng]}</b>, {ordered ? 'mọi transaction khoá theo id tăng dần' : 'mỗi transaction khoá theo thứ tự nó tự nghĩ ra'}.
        </p>
      </>
    ),
    code: sql('accounts(id, name', 'Hai request'),
    log: log.app(`engine=${ENG_NAME[eng]}, lock ordering=${ordered ? 'on' : 'off'}`),
  });

  /* 1 */
  s.tx.T1.st = 'running';
  s.tx.T2.st = 'running';
  s.tx.T1.stmts.push({ text: 'BEGIN' });
  s.tx.T2.stmts.push({ text: 'BEGIN' });
  r.step({
    title: 'T1 và T2 cùng BEGIN',
    note: (
      <p>
        Cả hai mở transaction. Chưa ai giữ khoá nào. Từ đây, mọi khoá một transaction lấy được sẽ nằm trong tay nó cho tới lúc kết thúc: đó
        là quy tắc <b>khoá hai pha</b> (two-phase locking): pha "chỉ lấy thêm khoá" kéo dài tới COMMIT, rồi nhả hết một lượt. Chính việc{' '}
        <i>giữ khoá cũ trong lúc chờ khoá mới</i> là điều kiện để deadlock xảy ra.
      </p>
    ),
    code: ordered ? sqlNth('BEGIN;', 3) : `sessions.sql:${lineIn(SQL, 'BEGIN;')},${lineIn(SQL, 'BEGIN;', lineIn(SQL, 'BEGIN;') + 1)}`,
    log: log.app('T1: BEGIN · T2: BEGIN'),
  });

  if (!ordered) {
    /* 2 */
    s.clock = 1;
    s.focus = 'T1';
    lock('T1', 1);
    write(1, -10);
    s.tx.T1.stmts.push({ text: 'UPDATE id=1 (−10)', res: 'khoá hàng 1', tone: 'ok' });
    r.step({
      title: 'T1 UPDATE hàng 1: lấy khoá ngay',
      note: (
        <p>
          Hàng 1 đang trống khoá, T1 lấy được ngay và ghi An = 90 (chưa commit). Khoá này là <b>khoá ghi độc quyền</b> trên đúng một hàng:
          T2 hoàn toàn có thể sửa hàng khác.
        </p>
      ),
      code: sql('balance - 10 WHERE id = 1'),
      log: log.os('T1 lock row 1 (granted)'),
    });

    /* 3 */
    s.clock = 2;
    s.focus = 'T2';
    lock('T2', 2);
    write(2, -20);
    s.tx.T2.stmts.push({ text: 'UPDATE id=2 (−20)', res: 'khoá hàng 2', tone: 'ok' });
    r.step({
      title: 'T2 UPDATE hàng 2: cũng lấy được ngay',
      note: (
        <p>
          T2 bắt đầu từ phía <b>người gửi</b> của nó là Bình, tức hàng 2. Hàng 2 trống nên T2 khoá được, ghi Bình = 80. Đến đây mọi thứ vẫn
          bình thường: mỗi bên giữ một hàng, không ai chờ ai. Nhưng hai bên đã đi theo <b>hai thứ tự ngược nhau</b>.
        </p>
      ),
      code: sql('balance - 20 WHERE id = 2'),
      log: log.os('T2 lock row 2 (granted)'),
    });

    /* 4 */
    s.clock = 3;
    s.focus = 'T1';
    wait('T1', 2);
    s.tx.T1.stmts.push({ text: 'UPDATE id=2 (+10)', res: '⏳ chờ hàng 2', tone: 'kernel' });
    if (!PG) s.det = [{ text: 'check_deadlock(T1):' }, { text: 'T1 chờ hàng 2 → giữ bởi T2' }, { text: 'T2 không chờ ai: không có vòng', tone: 'ok' }];
    r.step({
      title: 'T1 cần hàng 2, đang bị T2 giữ: T1 phải chờ',
      note: (
        <>
          <p>
            T1 muốn cộng 10 cho Bình nhưng hàng 2 thuộc về T2. T1 đứng chờ <b>trong khi vẫn giữ hàng 1</b>. Wait-for graph có cạnh đầu tiên:{' '}
            <code>T1 → T2</code> ("T1 chờ T2"). Một cạnh thì chưa sao: khi T2 xong, T1 chạy tiếp. Đây là <i>chờ khoá</i> thông thường.
          </p>
          <p>
            {PG ? (
              <>
                PostgreSQL <b>chưa kiểm tra</b> gì cả: nó chỉ hẹn giờ <code>deadlock_timeout</code> (mặc định 1 giây). Đa số lần chờ khoá kết
                thúc rất nhanh, nên kiểm tra ngay mỗi lần chờ là phí công.
              </>
            ) : (
              <>
                InnoDB (với <code>innodb_deadlock_detect = ON</code>, mặc định) kiểm tra <b>ngay</b> lúc T1 bắt đầu chờ: đi theo cạnh từ T1 tới
                T2, T2 không chờ ai, nên không có vòng.
              </>
            )}
          </p>
          <p className="muted">
            Chi tiết Postgres: khoá hàng được ghi ngay trong tuple, nên T1 thực ra chờ trên khoá <i>transaction id</i> của T2 (trong{' '}
            <code>pg_locks</code> thấy <code>ShareLock</code> trên <code>transactionid</code>).
          </p>
        </>
      ),
      code: waitRef(PG),
      log: PG ? log.os('T1 waits for row 2 (held by T2), timer 1s') : log.os('T1 waits for row 2; deadlock check: no cycle'),
    });

    /* 5 */
    clean();
    s.clock = 4;
    s.focus = 'T2';
    wait('T2', 1);
    s.tx.T2.stmts.push({ text: 'UPDATE id=1 (+20)', res: '⏳ chờ hàng 1', tone: 'kernel' });
    s.banner = { text: 'T1 chờ T2, T2 chờ T1: kẹt vĩnh viễn', tone: 'danger' };
    r.step({
      title: 'T2 cần hàng 1, đang bị T1 giữ: vòng tròn khép kín',
      note: (
        <>
          <p>
            T2 muốn cộng 20 cho An, nhưng hàng 1 thuộc về T1. Thêm cạnh <code>T2 → T1</code>. Giờ đồ thị có <b>chu trình</b>{' '}
            <code>T1 → T2 → T1</code>: T1 chỉ chạy tiếp khi T2 nhả hàng 2, mà T2 chỉ nhả khi chạy xong, tức là khi lấy được hàng 1 từ T1.
          </p>
          <p>
            Không ai sai một mình. Mỗi transaction đều hợp lệ khi chạy riêng. Deadlock sinh ra từ việc <b>hai bên khoá cùng một nhóm tài nguyên
            theo thứ tự ngược nhau</b>, cộng với giữ khoá trong lúc chờ. Nếu không có ai can thiệp, cả hai đứng chờ mãi mãi.
          </p>
        </>
      ),
      code: sql('balance + 20 WHERE id = 1'),
      log: log.warn('T2 waits for row 1 (held by T1) → cycle T1→T2→T1'),
    });

    /* 6: phát hiện */
    const victim: TxId = PG ? 'T1' : 'T2';
    const survivor: TxId = PG ? 'T2' : 'T1';
    if (PG) s.clock = 1003;
    s.focus = 'det';
    s.detecting = true;
    s.det = PG
      ? [
          { text: 'T1 chờ đủ 1000 ms → kiểm tra:' },
          { text: 'T1 chờ hàng 2 → giữ bởi T2' },
          { text: 'T2 chờ hàng 1 → giữ bởi T1' },
          { text: 'quay về T1: CÓ CHU TRÌNH', tone: 'danger' },
        ]
      : [
          { text: 'T2 vừa phải chờ → kiểm tra:' },
          { text: 'T2 chờ hàng 1 → giữ bởi T1' },
          { text: 'T1 chờ hàng 2 → giữ bởi T2' },
          { text: 'quay về T2: CÓ CHU TRÌNH', tone: 'danger' },
        ];
    r.step({
      title: PG ? '1 giây sau: hẹn giờ của T1 hết, detector chạy' : 'InnoDB kiểm tra ngay khi T2 bắt đầu chờ',
      note: PG ? (
        <>
          <p>
            Suốt 1 giây, cả hai kết nối đứng im, request của người dùng treo theo. Khi T1 đã chờ quá <code>deadlock_timeout</code>, chính
            backend của T1 chạy <b>deadlock detector</b>: đi theo cạnh "chờ ai" từ T1 sang T2, rồi từ T2 về lại T1. Quay về chỗ xuất phát
            nghĩa là có chu trình.
          </p>
          <p className="muted">
            Vì sao không kiểm tra ngay? Duyệt đồ thị khoá cần khoá các bảng khoá dùng chung, tốn kém khi có hàng nghìn kết nối. Postgres đặt cược
            rằng deadlock hiếm, và chấp nhận trễ 1 giây cho trường hợp hiếm đó.
          </p>
        </>
      ) : (
        <>
          <p>
            Ngay khi T2 phải chờ, InnoDB duyệt wait-for graph bắt đầu từ T2: T2 chờ T1, T1 chờ T2, quay về T2. Chu trình bị phát hiện trong
            micro giây, không ai phải treo 1 giây như Postgres.
          </p>
          <p className="muted">
            Cái giá: kiểm tra chạy ở <i>mọi</i> lần chờ khoá. Khi hàng trăm transaction cùng tranh một hàng nóng, việc kiểm tra liên tục có thể
            tốn CPU đáng kể; vài hệ thống tắt <code>innodb_deadlock_detect</code> và dựa vào <code>innodb_lock_wait_timeout</code> thay thế.
          </p>
        </>
      ),
      code: 'detector:@check',
      log: log.warn(PG ? 'deadlock_timeout elapsed for T1: cycle found' : 'deadlock check from T2: cycle found'),
    });

    /* 7: huỷ nạn nhân */
    clean();
    s.focus = victim;
    const vStmt = last(victim);
    vStmt.res = ERR;
    vStmt.tone = 'danger';
    release(victim, false);
    if (PG) s.tx[victim].stmts.push({ text: 'ROLLBACK', res: 'do ứng dụng gửi', tone: 'muted' });
    s.app = PG
      ? { code: 'ERROR 40P01', msg: 'deadlock detected (gửi cho T1)', action: 'ROLLBACK, chờ ngẫu nhiên, chạy lại', tone: 'danger' }
      : { code: 'ERROR 1213 (40001)', msg: 'Deadlock found… (gửi cho T2)', action: 'đã tự rollback; chạy lại cả transaction', tone: 'danger' };
    s.banner = { text: `${victim} bị huỷ để phá vòng`, tone: 'danger' };
    s.det = [{ text: `nạn nhân: ${victim}`, tone: 'danger' }, { text: `nhả khoá hàng ${PG ? 1 : 2}` }];
    r.step({
      title: `${victim} bị huỷ (${ERR}), khoá của nó được nhả`,
      note: PG ? (
        <>
          <p>
            Cách duy nhất phá vòng là <b>bắt một bên bỏ cuộc</b>. Backend phát hiện ra chu trình (T1) tự huỷ transaction của mình:{' '}
            <code>ERROR: deadlock detected</code>, SQLSTATE <code>40P01</code>. Phần <code>DETAIL</code> cho biết process nào chờ khoá
            transaction nào. Mọi thay đổi của T1 (An = 90) bị bỏ, khoá hàng 1 được nhả ngay.
          </p>
          <p>
            Transaction của T1 giờ ở trạng thái <i>aborted</i>: câu lệnh nào gửi tiếp cũng nhận lỗi <code>25P02</code> (current transaction is
            aborted) cho tới khi ứng dụng gửi <code>ROLLBACK</code>. Khối transaction trong code lo việc này (Go <code>pgx.BeginFunc</code>, Spring{' '}
            <code>TransactionTemplate</code>, C# <code>await using</code>, Rust drop <code>Transaction</code>: lỗi giữa chừng là ROLLBACK).
          </p>
          <p className="muted">Postgres không hứa bên nào bị huỷ. Thường là bên chờ đủ deadlock_timeout trước. Đừng viết code dựa vào điều đó.</p>
        </>
      ) : (
        <>
          <p>
            InnoDB chọn nạn nhân là transaction "nhỏ" hơn, đo bằng số hàng đã insert/update/delete. Hai bên ở đây đều đã sửa 1 hàng; mô phỏng
            cho T2 (bên vừa yêu cầu khoá và khép vòng) bị chọn. T2 nhận <code>ERROR 1213 (40001): Deadlock found when trying to get lock; try
            restarting transaction</code>.
          </p>
          <p>
            Khác Postgres: InnoDB <b>rollback toàn bộ transaction</b> ngay lập tức. Bình trở lại 100, khoá hàng 2 được nhả. Nếu code nuốt lỗi
            và gửi tiếp câu lệnh, các câu đó chạy trong một transaction <i>mới</i>: nửa sau của lệnh chuyển tiền được ghi mà nửa đầu đã mất.
          </p>
        </>
      ),
      code: 'detector:@victim',
      log: log.warn(PG ? 'T1: ERROR 40P01 deadlock detected' : 'T2: ERROR 1213 Deadlock found when trying to get lock'),
    });

    /* 8: bên sống sót được khoá */
    const sid = PG ? 1 : 2;
    s.focus = survivor;
    lock(survivor, sid);
    write(sid, PG ? 20 : 10);
    const sStmt = last(survivor);
    sStmt.res = `✓ khoá hàng ${sid}`;
    sStmt.tone = 'ok';
    s.banner = { text: `${survivor} chạy tiếp`, tone: 'ok' };
    s.det = [];
    s.clock += 1;
    r.step({
      title: `${survivor} được đánh thức, lấy được hàng ${sid}`,
      note: (
        <p>
          Hàng {sid} vừa được nhả, {survivor} đang đứng đầu hàng đợi nên lấy được khoá và hoàn tất câu UPDATE đang dở (
          {PG ? 'An = 100 + 20 = 120' : 'Bình = 100 + 10 = 110'}). Wait-for graph không còn cạnh nào. Từ góc nhìn của {survivor}, nó chỉ thấy
          một câu UPDATE chạy chậm{PG ? ' khoảng 1 giây' : ' vài micro giây'}.
        </p>
      ),
      code: 'detector:@granted',
      log: log.os(`${survivor} lock row ${sid} (granted after wait)`),
    });

    /* 9: commit */
    s.clock += 1;
    s.tx[survivor].stmts.push({ text: 'COMMIT', res: '✓', tone: 'ok' });
    release(survivor, true);
    s.banner = { text: `${survivor} commit xong`, tone: 'ok' };
    r.step({
      title: `${survivor} COMMIT`,
      note: (
        <p>
          {survivor} commit: {PG ? 'An = 120, Bình = 80' : 'An = 90, Bình = 110'}. Mọi khoá của nó được nhả. Còn lệnh chuyển tiền của{' '}
          {victim} thì chưa hề xảy ra. Nếu ứng dụng chỉ trả lỗi 500 cho người dùng, khách phải bấm lại. Cách tốt hơn: tự thử lại.
        </p>
      ),
      code: PG ? sqlNth('COMMIT;', 2) : sqlNth('COMMIT;', 1),
      log: log.ok(`${survivor} COMMIT`),
    });

    /* 10: backoff + retry */
    s.clock += 37;
    s.focus = victim;
    s.tx[victim] = { st: 'running', stmts: [{ text: 'BEGIN', res: 'lần thử 2' }], want: null, waitSince: null, attempt: 2 };
    s.app = { code: 'retry #2', msg: 'đã ngủ 37 ms (ngẫu nhiên)', action: `chạy lại toàn bộ transfer() của ${victim}`, tone: 'kernel' };
    s.banner = { text: `${victim} thử lại sau backoff`, tone: 'kernel' };
    r.step({
      title: `Ứng dụng bắt lỗi, chờ ngẫu nhiên rồi chạy lại ${victim}`,
      note: (
        <>
          <p>
            Deadlock là lỗi <b>tạm thời</b>: chạy lại sau một chút gần như chắc chắn thành công. Vòng lặp trong <code>transfer</code> bắt mọi
            lỗi SQLSTATE lớp <code>40</code> (40P01 deadlock, 40001 serialization failure; MySQL 1213 cũng báo SQLSTATE 40001), ngủ một khoảng{' '}
            <b>ngẫu nhiên</b> rồi chạy lại <b>cả transaction</b> từ BEGIN.
          </p>
          <p className="muted">
            Ngẫu nhiên (jitter) để hai bên không cùng thử lại đúng một thời điểm và đâm vào nhau lần nữa. Xem bài{' '}
            <a href="#/lesson/retry-backoff">Retry & backoff</a>. Chỉ thử lại trong giới hạn số lần, và chỉ khi transaction an toàn để chạy lại
            (không gửi email, không gọi API thanh toán bên trong nó).
          </p>
        </>
      ),
      code: 'transfer:@retry',
      log: log.app(`${victim}: retry #2 after 37ms`),
    });

    /* 11 */
    const [a, b] = PG ? [1, 2] : [2, 1];
    s.clock += 1;
    lock(victim, a);
    write(a, PG ? -10 : -20);
    s.tx[victim].stmts.push({ text: `UPDATE id=${a} (${PG ? '−10' : '−20'})`, res: `khoá hàng ${a}`, tone: 'ok' });
    s.app = null;
    s.banner = null;
    r.step({
      title: `${victim} lần 2: hàng ${a} trống, khoá ngay`,
      note: (
        <p>
          Lần này không còn ai tranh chấp: {survivor} đã commit. {victim} khoá hàng {a} và đọc giá trị <b>mới nhất</b>{' '}
          ({PG ? 'An = 120 → 110' : 'Bình = 110 → 90'}). Vì UPDATE dùng biểu thức <code>balance = balance ± x</code>, kết quả tự đúng mà không
          cần đọc trước.
        </p>
      ),
      code: PG ? sql('balance - 10 WHERE id = 1') : sql('balance - 20 WHERE id = 2'),
      log: log.os(`${victim} lock row ${a} (granted)`),
    });

    /* 12 */
    s.clock += 1;
    lock(victim, b);
    write(b, PG ? 10 : 20);
    s.tx[victim].stmts.push({ text: `UPDATE id=${b} (${PG ? '+10' : '+20'})`, res: `khoá hàng ${b}`, tone: 'ok' });
    s.tx[victim].stmts.push({ text: 'COMMIT', res: '✓', tone: 'ok' });
    release(victim, true);
    s.banner = { text: 'Cả hai lệnh chuyển đều xong', tone: 'ok' };
    r.step({
      title: `${victim} khoá hàng ${b}, COMMIT: An 110, Bình 90`,
      note: (
        <p>
          Kết quả cuối giống hệt như khi hai lệnh chạy lần lượt: An = 100 − 10 + 20 = <b>110</b>, Bình = 100 + 10 − 20 = <b>90</b>. Deadlock
          không làm hỏng dữ liệu; database đã đảm bảo điều đó bằng cách huỷ một bên. Cái mất là <b>thời gian</b> và một lần chạy lại.
        </p>
      ),
      code: PG ? sqlNth('COMMIT;', 1) : sqlNth('COMMIT;', 2),
      log: log.ok(`${victim} COMMIT (attempt 2): An=110, Bình=90`),
    });

    /* 13: cái giá */
    s.focus = null;
    s.banner = { text: PG ? 'Tốn: ~1 s treo + 1 lần chạy lại' : 'Tốn: 1 lần chạy lại + CPU kiểm tra', tone: 'kernel' };
    r.step({
      title: 'Cái giá thật của deadlock',
      note: (
        <>
          <p>
            {PG ? (
              <>
                Với Postgres, mỗi deadlock nghĩa là ít nhất <b>1 giây</b> hai kết nối đứng im. Trong lúc đó mọi transaction khác cần hàng 1 hoặc
                hàng 2 cũng xếp hàng sau chúng. Ở 500 request/giây, 1 giây kẹt có thể làm cạn{' '}
                <a href="#/lesson/connection-pool">connection pool</a> và kéo p99 của cả API lên.
              </>
            ) : (
              <>
                InnoDB phát hiện gần như tức thì, nhưng nạn nhân vẫn phải chạy lại toàn bộ, và bị rollback cả những việc đã làm. Khi tải cao, tỷ
                lệ deadlock tăng theo bình phương số transaction đồng thời tranh cùng nhóm hàng.
              </>
            )}
          </p>
          <p>
            Retry chữa triệu chứng. Theo dõi số deadlock (<code>pg_stat_database.deadlocks</code>, hoặc{' '}
            <code>Innodb_deadlocks</code> trong <code>SHOW GLOBAL STATUS</code> ở MySQL 8.0.18+). Nếu nó tăng đều, hãy sửa nguyên nhân: thứ tự khoá.
          </p>
        </>
      ),
      log: log.warn(PG ? 'cost: 1s stall + retry' : 'cost: retry + detection CPU'),
    });
  } else {
    /* ----- Có sắp thứ tự khoá ----- */
    /* 2 */
    s.clock = 1;
    s.focus = 'T1';
    lock('T1', 1);
    s.tx.T1.stmts.push({ text: 'SELECT … FOR UPDATE', res: 'khoá hàng 1…', tone: 'ok' });
    r.step({
      title: 'T1: SELECT … ORDER BY id FOR UPDATE, khoá hàng 1 trước',
      note: (
        <>
          <p>
            Thay vì khoá dần theo từng câu UPDATE, mỗi transaction <b>khoá trước mọi hàng nó cần</b>, bằng một câu{' '}
            <code>SELECT … WHERE id IN (src, dst) ORDER BY id FOR UPDATE</code>. Thứ tự luôn là id tăng dần, bất kể ai chuyển cho ai.
          </p>
          <p>T1 khoá hàng 1 trước. Hàng 1 trống, lấy được ngay.</p>
          <p className="muted">
            Postgres đặt bước khoá (LockRows) <i>sau</i> bước sắp xếp nên hàng được khoá đúng theo ORDER BY. MySQL khoá theo thứ tự đi trên
            index, với khoá chính và IN-list là tăng dần.
          </p>
        </>
      ),
      code: sql('SELECT id FROM accounts WHERE id IN', 'ORDER BY id FOR UPDATE'),
      log: log.os('T1 lock row 1 (granted)'),
    });

    /* 3 */
    s.clock = 2;
    s.focus = 'T2';
    wait('T2', 1);
    s.tx.T2.stmts.push({ text: 'SELECT … FOR UPDATE', res: '⏳ chờ hàng 1', tone: 'kernel' });
    if (!PG) s.det = [{ text: 'check_deadlock(T2):' }, { text: 'T2 chờ hàng 1 → giữ bởi T1' }, { text: 'T1 không chờ ai: không có vòng', tone: 'ok' }];
    r.step({
      title: 'T2 cũng phải bắt đầu từ hàng 1: chờ, tay không',
      note: (
        <>
          <p>
            Giả sử T2 chen vào đúng lúc tệ nhất. T2 là lệnh "Bình → An", lẽ ra sẽ đụng hàng 2 trước. Nhưng với thứ tự cố định, nó cũng phải
            khoá <b>hàng 1 trước</b>. Hàng 1 đang thuộc T1 nên T2 chờ, và quan trọng nhất: T2 <b>chưa giữ khoá nào</b>.
          </p>
          <p>
            Wait-for graph có cạnh <code>T2 → T1</code>. {PG ? 'Postgres hẹn giờ 1 giây như thường.' : 'InnoDB kiểm tra ngay: T1 không chờ ai, không có vòng.'}
          </p>
        </>
      ),
      code: waitRef(PG),
      log: log.os('T2 waits for row 1 (held by T1), holds nothing'),
    });

    /* 4 */
    clean();
    s.clock = 2;
    s.focus = 'T1';
    lock('T1', 2);
    last('T1').res = 'khoá hàng 1, 2';
    r.step({
      title: 'T1 khoá tiếp hàng 2: không ai giữ, lấy ngay',
      note: (
        <p>
          Đây chính là chỗ kịch bản cũ bị kẹt. Ở kịch bản không sắp thứ tự, lúc này T2 đã ôm hàng 2. Giờ T2 còn đang đứng ở cửa hàng 1, nên hàng
          2 trống và T1 lấy được. T1 có đủ hai khoá, không bao giờ phải chờ ai nữa.
        </p>
      ),
      code: sql('ORDER BY id FOR UPDATE'),
      log: log.os('T1 lock row 2 (granted)'),
    });

    /* 5 */
    s.clock = 3;
    write(1, -10);
    write(2, 10);
    s.tx.T1.stmts.push({ text: '2× UPDATE', res: 'An 90, Bình 110' });
    r.step({
      title: 'T1 chạy hai câu UPDATE trên hàng đã khoá',
      note: (
        <p>
          Hai câu UPDATE chạy trên hàng T1 đã giữ sẵn khoá, nên không chờ gì. Lấy hết khoá ở đầu transaction còn có lợi phụ: nếu có chờ thì
          chờ <i>trước</i> khi làm việc, không phải chờ giữa chừng khi đang ôm một nửa thay đổi.
        </p>
      ),
      code: sql('balance - $3 WHERE id = $1', 'balance + $3 WHERE id = $2'),
      log: log.app('T1: An=90, Bình=110 (chưa commit)'),
    });

    /* 6 */
    s.clock = 4;
    s.tx.T1.stmts.push({ text: 'COMMIT', res: '✓', tone: 'ok' });
    release('T1', true);
    const waited = s.clock - (s.tx.T2.waitSince ?? 0);
    r.step({
      title: 'T1 COMMIT, nhả cả hai khoá',
      note: (
        <p>
          T1 xong, nhả hàng 1 và 2, đánh thức người đang chờ. T2 mới chờ {waited} ms.{' '}
          {PG
            ? 'Hẹn giờ 1 giây của Postgres chưa kịp hết, nên detector không hề chạy.'
            : 'InnoDB đã kiểm tra một lần lúc T2 bắt đầu chờ và không thấy vòng.'}
        </p>
      ),
      code: 'detector:@release',
      log: log.ok('T1 COMMIT: An=90, Bình=110'),
    });

    /* 7 */
    s.focus = 'T2';
    lock('T2', 1);
    lock('T2', 2);
    last('T2').res = '✓ khoá hàng 1, 2';
    last('T2').tone = 'ok';
    r.step({
      title: 'T2 được đánh thức, khoá hàng 1 rồi hàng 2',
      note: (
        <p>
          T2 lấy hàng 1, rồi hàng 2, đều trống. Ở READ COMMITTED, Postgres đọc lại phiên bản mới nhất của hàng sau khi chờ, nên T2 thấy số dư T1
          vừa commit. Không ai bị huỷ, không ai phải chạy lại.
        </p>
      ),
      code: 'detector:@granted',
      log: log.os('T2 lock rows 1, 2 (granted after 2ms)'),
    });

    /* 8 */
    s.clock = 5;
    write(2, -20);
    write(1, 20);
    s.tx.T2.stmts.push({ text: '2× UPDATE', res: 'Bình 90, An 110' });
    r.step({
      title: 'T2 chạy hai câu UPDATE',
      note: (
        <p>
          Bình = 110 − 20 = 90, An = 90 + 20 = 110. Thứ tự <i>sửa</i> vẫn là theo nghiệp vụ (trừ người gửi trước, cộng người nhận sau). Chỉ có
          thứ tự <i>khoá</i> là cố định. Hai việc này tách rời nhau.
        </p>
      ),
      code: sql('balance - $3 WHERE id = $1', 'balance + $3 WHERE id = $2'),
      log: log.app('T2: Bình=90, An=110 (chưa commit)'),
    });

    /* 9 */
    s.clock = 6;
    s.tx.T2.stmts.push({ text: 'COMMIT', res: '✓', tone: 'ok' });
    release('T2', true);
    s.focus = null;
    s.banner = { text: 'Xong cả hai, 0 deadlock', tone: 'ok' };
    r.step({
      title: 'T2 COMMIT: An 110, Bình 90',
      note: (
        <p>
          Kết quả giống hệt kịch bản có deadlock, nhưng không có lỗi, không có retry, không có 1 giây treo. T2 chỉ chờ vài mili giây sau T1.
        </p>
      ),
      code: sqlNth('COMMIT;', 3),
      log: log.ok('T2 COMMIT: An=110, Bình=90'),
    });

    /* 10: vì sao không thể có vòng */
    s.banner = { text: 'Cạnh luôn hướng tới id lớn hơn', tone: 'ok' };
    r.step({
      title: 'Vì sao sắp thứ tự khoá thì không thể có chu trình',
      note: (
        <>
          <p>
            Giả sử mọi transaction chỉ khoá theo id tăng dần. Một transaction đang chờ hàng <i>k</i> thì mọi hàng nó đang giữ đều có id{' '}
            <b>nhỏ hơn</b> <i>k</i>. Đi theo một chuỗi "A chờ B chờ C…", id của hàng bị chờ chỉ có thể <b>tăng</b>. Muốn quay về A để thành
            vòng, id phải giảm lại: không thể. Vậy chu trình, tức deadlock, không thể xảy ra giữa các transaction tuân thủ quy tắc.
          </p>
          <p className="muted">
            Đây là cách phá điều kiện "chờ vòng tròn" trong bốn điều kiện Coffman (độc quyền, giữ và chờ, không cưỡng đoạt, chờ vòng tròn). Cùng
            ý tưởng với việc luôn lấy mutex theo cùng thứ tự ở bài <a href="#/lesson/threads-sync">Đồng bộ luồng</a>.
          </p>
        </>
      ),
      code: 'transfer:@lock-order',
      log: log.ok('total order on locks ⇒ no cycle'),
    });

    /* 11: hot row */
    s.banner = { text: 'Hết deadlock, vẫn còn chờ', tone: 'kernel' };
    r.step({
      title: 'Sắp thứ tự không xoá được việc chờ',
      note: (
        <>
          <p>
            Thứ tự khoá chặn được <b>vòng</b>, không chặn được <b>hàng đợi</b>. Nếu 1.000 request/giây cùng chuyển tiền vào một tài khoản (ví
            dụ ví của sàn), chúng vẫn xếp hàng trên một hàng duy nhất. Throughput bị giới hạn bởi 1 / (thời gian giữ khoá).
          </p>
          <p>
            Khi đó cách sửa là <b>giữ khoá ngắn hơn</b> (đừng gọi API ngoài trong transaction), hoặc đổi thiết kế: chia hàng nóng thành nhiều
            hàng con (sharded counter), hay ghi vào bảng sổ cái (ledger) chỉ INSERT rồi tổng hợp sau.
          </p>
        </>
      ),
      log: log.os('hot row → contention, không phải deadlock'),
    });
  }

  /* lock_timeout */
  clean();
  s.focus = 'det';
  s.cfg = PG ? ['deadlock_timeout = 1s', "lock_timeout = '2s'"] : ['innodb_deadlock_detect = ON', 'innodb_lock_wait_timeout = 5s'];
  s.det = PG
    ? [{ text: 'chờ > 2s → ERROR 55P03' }, { text: 'lock_not_available' }]
    : [{ text: 'chờ > 5s → ERROR 1205' }, { text: 'chỉ rollback câu lệnh (mặc định)', tone: 'danger' }];
  s.app = null;
  s.banner = { text: 'Chờ quá lâu ≠ deadlock', tone: 'kernel' };
  r.step({
    title: PG ? 'lock_timeout: giới hạn thời gian chờ khoá' : 'innodb_lock_wait_timeout: giới hạn thời gian chờ khoá',
    note: PG ? (
      <>
        <p>
          <code>deadlock_timeout</code> chỉ là "chờ bao lâu thì <i>kiểm tra</i> chu trình". Nếu không có chu trình (người giữ khoá chỉ đang chạy
          chậm, hoặc là một session "idle in transaction" bị bỏ quên), Postgres mặc định cho bạn <b>chờ mãi</b>.
        </p>
        <p>
          <code>SET lock_timeout = '2s'</code> đặt giới hạn: chờ một khoá quá 2 giây thì nhận <code>ERROR 55P03 lock_not_available</code>, dù có
          vòng hay không. Rất nên dùng cho migration (<code>ALTER TABLE</code> đứng chờ khoá sẽ chặn mọi query xếp sau nó) và cho API cần đáp ứng
          nhanh. Kết hợp với <code>statement_timeout</code> và <code>idle_in_transaction_session_timeout</code>.
        </p>
      </>
    ) : (
      <>
        <p>
          <code>innodb_lock_wait_timeout</code> (mặc định 50 giây) là thời gian tối đa một câu lệnh chờ khoá hàng. Quá hạn thì nhận{' '}
          <code>ERROR 1205 Lock wait timeout exceeded</code>, dù có vòng hay không. Khi tắt <code>innodb_deadlock_detect</code>, đây là thứ duy
          nhất phá deadlock, nên phải đặt nhỏ (vài giây).
        </p>
        <p>
          Bẫy: mặc định (<code>innodb_rollback_on_timeout = OFF</code>) InnoDB chỉ rollback <b>câu lệnh bị timeout</b>, không rollback cả
          transaction. Code bắt lỗi 1205 rồi COMMIT sẽ commit nửa transaction. Khi gặp 1205, hãy chủ động ROLLBACK.
        </p>
      </>
    ),
    code: sql("SET lock_timeout = '2s'", 'innodb_lock_wait_timeout'),
    log: log.os(PG ? "SET lock_timeout = '2s'" : 'SET innodb_lock_wait_timeout = 5'),
  });

  /* Cách sửa */
  s.cfg = CFG_BASE;
  clean();
  s.focus = null;
  s.banner = { text: 'Thứ tự khoá · ngắn · retry', tone: 'ok' };
  r.step({
    title: 'Ba cách xử lý deadlock trong code backend',
    note: (
      <>
        <p>
          <b>1. Khoá theo thứ tự cố định</b> (id tăng dần, hoặc theo tên bảng rồi theo id). Sắp xếp danh sách id trước khi UPDATE hàng loạt.
          Đây là cách chữa tận gốc. {ordered ? 'Bạn đang xem chế độ này.' : 'Bật "Khoá theo thứ tự id" ở tab Thử nghiệm để xem.'}
        </p>
        <p>
          <b>2. Transaction ngắn</b>: khoá càng ít, giữ càng ngắn thì cơ hội đan chéo càng nhỏ. Không gọi HTTP, không chờ người dùng bên trong
          transaction. Có index cho điều kiện WHERE để UPDATE chỉ khoá đúng hàng cần (MySQL không có index phù hợp sẽ khoá rất nhiều hàng).
        </p>
        <p>
          <b>3. Luôn có vòng retry</b> cho lỗi lớp 40 (40P01, 40001, MySQL 1213): deadlock không thể loại bỏ hoàn toàn (khoá ngầm từ foreign
          key, gap lock của MySQL…). Retry cả transaction, có backoff + jitter, có giới hạn số lần, và đếm metric.
        </p>
      </>
    ),
    code: 'transfer:@transfer',
    log: log.ok('fix: lock ordering + short tx + retry'),
  });

  /* Tổng kết */
  s.banner = null;
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Deadlock = chu trình trong wait-for graph: mỗi transaction giữ một khoá và chờ khoá bên kia đang giữ. Database không thể tự gỡ mà không
          hy sinh: nó huỷ một bên ({PG ? 'Postgres: sau deadlock_timeout, lỗi 40P01' : 'InnoDB: ngay lập tức, lỗi 1213'}), bên kia chạy tiếp.
          Ứng dụng phải chạy lại transaction bị huỷ.
        </p>
        <p>
          Thử đổi <b>Khoá theo thứ tự id</b> và <b>Database</b> ở tab Thử nghiệm để so sánh: số bước, ai bị huỷ, mất bao lâu. Bài liên quan:{' '}
          <a href="#/lesson/isolation-levels">Các mức cô lập</a>, <a href="#/lesson/write-skew">Write skew</a>.
        </p>
      </>
    ),
    log: log.ok(ordered ? 'ordered: 0 deadlock' : PG ? 'unordered: 40P01 sau 1s, retry OK' : 'unordered: 1213 ngay, retry OK'),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TX_TONE: Record<TxId, Tone> = { T1: 'app', T2: 'net' };

function Lane({ x, y, w, h, title, sub, tone, stmts, active }: { x: number; y: number; w: number; h: number; title: string; sub: string; tone: Tone; stmts: Stmt[]; active: boolean }) {
  return (
    <>
      <Box x={x} y={y} w={w} h={h} title={title} sub={sub} tone={tone} active={active} />
      <Html x={x + 10} y={y + 48} w={w - 20} h={h - 56}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>
          {stmts.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 14 }}>(chưa chạy)</div>
          ) : (
            stmts.map((st, i) => (
              <div
                key={i}
                className={`tone-${tone}`}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: 8,
                  lineHeight: '22px',
                  padding: '0 6px',
                  borderRadius: 5,
                  background: i === stmts.length - 1 && active ? 'color-mix(in srgb, var(--tone, var(--c-app)) 22%, transparent)' : 'transparent',
                  fontWeight: i === stmts.length - 1 && active ? 700 : 400,
                }}
              >
                <span style={{ whiteSpace: 'nowrap' }}>{st.text}</span>
                {st.res && <span style={{ whiteSpace: 'nowrap', color: st.tone ? `var(--c-${st.tone})` : 'var(--muted)' }}>→ {st.res}</span>}
              </div>
            ))
          )}
        </div>
      </Html>
    </>
  );
}

const ST_TEXT: Record<TxSt, string> = {
  idle: 'chưa chạy',
  running: 'đang chạy',
  waiting: 'đang chờ',
  aborted: 'bị huỷ',
  committed: 'commit ✓',
};

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const { ordered, eng } = parse(inputs);
  const PG = eng === 'pg';

  const holderOf = (id: number) => s.rows.find((x) => x.id === id)?.holder ?? null;
  const edge = (t: TxId) => {
    const w = s.tx[t].want;
    if (w === null) return null;
    const h = holderOf(w);
    return h && h !== t ? { to: h, row: w } : null;
  };
  const e1 = edge('T1');
  const e2 = edge('T2');
  const cycle = !!e1 && !!e2;
  const eTone: Tone = cycle ? 'danger' : 'kernel';

  const sub = (t: TxId) => {
    const tx = s.tx[t];
    const what = t === 'T1' ? 'An → Bình 10' : 'Bình → An 20';
    return `${what} · ${tx.attempt > 1 ? `lần thử ${tx.attempt} · ` : ''}${ST_TEXT[tx.st]}`;
  };

  const waiters = (id: number) => (['T1', 'T2'] as TxId[]).filter((t) => s.tx[t].want === id);

  // Đồ thị: T1 ở trái, T2 ở phải
  const N1 = { x: 420, y: 395 };
  const N2 = { x: 590, y: 395 };
  const node = (t: TxId, p: { x: number; y: number }) => {
    const st = s.tx[t].st;
    const tone: Tone = st === 'aborted' ? 'danger' : st === 'committed' ? 'ok' : TX_TONE[t];
    return (
      <g key={t}>
        <circle
          cx={p.x}
          cy={p.y}
          r={26}
          className={`tone-${tone}`}
          style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: st === 'waiting' ? 3 : 1.8, strokeDasharray: st === 'aborted' ? '5 4' : undefined }}
        />
        <Label x={p.x} y={p.y + 6} anchor="middle" size={17} weight={700} tone={tone}>
          {t}
        </Label>
        <Label x={p.x} y={p.y + 46} anchor="middle" size={13} tone={st === 'waiting' ? 'kernel' : 'muted'}>
          {ST_TEXT[st]}
        </Label>
      </g>
    );
  };

  const waitMs = (t: TxId) => (s.tx[t].waitSince === null ? null : s.clock - (s.tx[t].waitSince as number));

  return (
    <Stage label="Mô phỏng deadlock trong database">
      <Label x={20} y={30} size={18} weight={700}>
        Deadlock · {ENG_NAME[eng]} · {ordered ? 'khoá theo thứ tự id' : 'khoá ngược thứ tự'}
      </Label>
      <Label x={940} y={30} size={14} anchor="end" tone="muted" mono>
        t = {s.clock} ms
      </Label>

      <Lane x={20} y={48} w={330} h={200} title="T1 · request A" sub={sub('T1')} tone="app" stmts={s.tx.T1.stmts} active={s.focus === 'T1'} />
      <Lane x={20} y={262} w={330} h={170} title="T2 · request B" sub={sub('T2')} tone="net" stmts={s.tx.T2.stmts} active={s.focus === 'T2'} />

      {s.banner && (
        <Html x={20} y={446} w={330} h={84}>
          <div
            className={`minitable tone-${s.banner.tone}`}
            style={{ padding: '10px 12px', fontSize: 19, fontWeight: 700, textAlign: 'center', height: '100%', boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          >
            {s.banner.text}
          </div>
        </Html>
      )}

      {/* Bảng khoá hàng */}
      <Box x={370} y={48} w={270} h={200} title="Khoá hàng (row lock)" sub="giữ tới COMMIT / ROLLBACK" tone="hw" />
      <Html x={382} y={96} w={246} h={146}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {s.rows.map((rw) => {
            const ws = waiters(rw.id);
            const ht = rw.holder;
            return (
              <div
                key={rw.id}
                style={{
                  border: `2px solid ${ht ? `var(--c-${TX_TONE[ht]})` : 'var(--line-2)'}`,
                  borderRadius: 8,
                  padding: '3px 8px',
                  background: 'var(--panel-2)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, lineHeight: '21px' }}>
                  <b>
                    #{rw.id} {rw.name}
                  </b>
                  <span style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>
                    {rw.bal}
                    {rw.pending !== null && <span style={{ color: 'var(--c-kernel)' }}> → {rw.pending}</span>}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, lineHeight: '20px' }}>
                  <span>
                    khoá:{' '}
                    {ht ? <b style={{ color: `var(--c-${TX_TONE[ht]})` }}>{ht}</b> : <span style={{ color: 'var(--muted)' }}>trống</span>}
                  </span>
                  <span>
                    chờ:{' '}
                    {ws.length ? (
                      <b style={{ color: 'var(--c-kernel)' }}>{ws.join(', ')}</b>
                    ) : (
                      <span style={{ color: 'var(--muted)' }}>—</span>
                    )}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </Html>

      {/* Wait-for graph */}
      <Box x={370} y={262} w={270} h={268} title="Wait-for graph" sub="mũi tên: ai đang chờ ai" tone={cycle ? 'danger' : 'muted'} active={s.detecting} />
      {e1 && (
        <>
          <Wire from={[444, 385]} to={[566, 385]} bend={-30} arrow="end" tone={eTone} active />
          <Label x={505} y={358} anchor="middle" size={13} tone={eTone}>
            T1 chờ hàng {e1.row}
          </Label>
        </>
      )}
      {e2 && (
        <>
          <Wire from={[566, 405]} to={[444, 405]} bend={-30} arrow="end" tone={eTone} active />
          <Label x={505} y={446} anchor="middle" size={13} tone={eTone}>
            T2 chờ hàng {e2.row}
          </Label>
        </>
      )}
      {node('T1', N1)}
      {node('T2', N2)}
      <Label x={505} y={492} anchor="middle" size={14} weight={700} tone={cycle ? 'danger' : e1 || e2 ? 'kernel' : 'muted'}>
        {cycle ? 'Chu trình T1 → T2 → T1: deadlock' : e1 || e2 ? 'Có chờ, không có chu trình' : 'Không ai chờ ai'}
      </Label>
      <Label x={505} y={514} anchor="middle" size={12} tone="muted">
        {ordered ? 'khoá theo id tăng dần: cạnh không thể quay vòng' : 'mỗi bên giữ 1 hàng, chờ hàng kia'}
      </Label>

      {/* Detector */}
      <Box x={660} y={48} w={280} h={300} title="Deadlock detector" sub={ENG_NAME[eng]} tone="kernel" active={s.focus === 'det'} />
      <Html x={672} y={96} w={256} h={246}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: '19px' }}>
          {s.cfg.map((c) => (
            <div key={c} style={{ color: 'var(--muted)' }}>
              {c}
            </div>
          ))}
          <div style={{ marginTop: 6 }}>
            {(['T1', 'T2'] as TxId[]).map((t) => {
              const ms = waitMs(t);
              if (ms === null) return null;
              const frac = PG ? Math.min(1, ms / 1000) : 0;
              return (
                <div key={t} style={{ marginBottom: 4 }}>
                  <div>
                    {t} chờ hàng {s.tx[t].want}: {ms} ms{PG && ms >= 1000 ? ' ⏰' : ''}
                  </div>
                  {PG && (
                    <div style={{ height: 6, borderRadius: 3, background: 'var(--line-2)', overflow: 'hidden' }}>
                      <div style={{ width: `${Math.max(2, frac * 100)}%`, height: '100%', background: frac >= 1 ? 'var(--c-danger)' : 'var(--c-kernel)' }} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div style={{ marginTop: 6 }}>
            {s.det.length === 0 ? (
              <div style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 14 }}>
                {PG ? '(chỉ chạy khi ai đó chờ ≥ 1 s)' : '(chạy mỗi khi có ai phải chờ)'}
              </div>
            ) : (
              s.det.map((d, i) => (
                <div key={i} style={{ color: d.tone ? `var(--c-${d.tone})` : undefined, fontWeight: d.tone ? 700 : 400 }}>
                  {d.text}
                </div>
              ))
            )}
          </div>
        </div>
      </Html>

      {/* Ứng dụng */}
      <Box x={660} y={362} w={280} h={168} title="Ứng dụng nhận được" tone={s.app?.tone ?? 'muted'} active={!!s.app} />
      <Html x={672} y={404} w={256} h={120}>
        {s.app ? (
          <div style={{ fontSize: 13.5, lineHeight: 1.35 }}>
            <div style={{ fontFamily: 'var(--mono)', fontSize: 15, fontWeight: 700, color: `var(--c-${s.app.tone})` }}>{s.app.code}</div>
            <div style={{ fontFamily: 'var(--mono)', fontSize: 12, margin: '3px 0' }}>{s.app.msg}</div>
            <div style={{ color: 'var(--muted)' }}>→ {s.app.action}</div>
          </div>
        ) : (
          <div style={{ color: 'var(--muted)', fontSize: 14 }}>(không có lỗi)</div>
        )}
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Deadlock là gì, vì sao xảy ra?</h2>
      <p>
        Deadlock là tình huống hai (hoặc nhiều) transaction chờ nhau thành vòng tròn: T1 giữ khoá X và chờ khoá Y, T2 giữ Y và chờ X. Không ai
        nhả khoá vì chưa chạy xong, không ai chạy xong vì chưa có khoá. Bốn điều kiện cổ điển (Coffman) phải cùng đúng:
      </p>
      <ul>
        <li>
          <b>Độc quyền</b>: khoá ghi trên một hàng chỉ một transaction giữ được.
        </li>
        <li>
          <b>Giữ và chờ</b>: transaction giữ khoá đã có trong lúc chờ khoá mới (khoá hai pha giữ mọi khoá tới COMMIT).
        </li>
        <li>
          <b>Không cưỡng đoạt</b>: không ai giật được khoá của người khác.
        </li>
        <li>
          <b>Chờ vòng tròn</b>: có chu trình trong wait-for graph.
        </li>
      </ul>
      <p>
        Database phá điều kiện thứ ba bằng cách <b>huỷ một transaction</b> (cưỡng đoạt toàn bộ khoá của nó). Ứng dụng phá điều kiện thứ tư bằng{' '}
        <b>thứ tự khoá cố định</b>.
      </p>

      <h2>Database phát hiện thế nào</h2>
      <p>
        Database giữ một đồ thị "ai chờ ai" (wait-for graph): đỉnh là transaction, cạnh T1 → T2 nghĩa là T1 đang chờ một khoá T2 giữ. Deadlock
        = đồ thị có chu trình. Hai cách chọn <i>khi nào</i> đi tìm chu trình:
      </p>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>PostgreSQL</th>
            <th>MySQL InnoDB</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Khi nào kiểm tra</td>
            <td>
              Khi một transaction đã chờ quá <code>deadlock_timeout</code> (mặc định 1s)
            </td>
            <td>
              Ngay khi bắt đầu chờ (<code>innodb_deadlock_detect = ON</code>)
            </td>
          </tr>
          <tr>
            <td>Ai bị huỷ</td>
            <td>Thường là bên chạy detector; không được đảm bảo</td>
            <td>Transaction "nhỏ" hơn (ít hàng insert/update/delete hơn)</td>
          </tr>
          <tr>
            <td>Lỗi</td>
            <td>
              <code>40P01 deadlock_detected</code>
            </td>
            <td>
              <code>1213 ER_LOCK_DEADLOCK</code>, SQLSTATE <code>40001</code>
            </td>
          </tr>
          <tr>
            <td>Sau lỗi</td>
            <td>Transaction ở trạng thái aborted, phải gửi ROLLBACK (lỗi 25P02 nếu gửi tiếp câu khác)</td>
            <td>InnoDB đã rollback cả transaction; câu tiếp theo chạy trong transaction mới</td>
          </tr>
          <tr>
            <td>Chờ khoá quá lâu (không vòng)</td>
            <td>
              <code>lock_timeout</code> (mặc định 0 = chờ mãi), lỗi <code>55P03</code>, huỷ cả transaction
            </td>
            <td>
              <code>innodb_lock_wait_timeout</code> (mặc định 50s), lỗi <code>1205</code>, mặc định chỉ rollback câu lệnh
            </td>
          </tr>
          <tr>
            <td>Ghi log</td>
            <td>
              Deadlock luôn vào server log; <code>log_lock_waits = on</code> ghi thêm mọi lần chờ quá deadlock_timeout
            </td>
            <td>
              <code>SHOW ENGINE INNODB STATUS</code> (chỉ deadlock gần nhất), <code>innodb_print_all_deadlocks = ON</code> để ghi tất cả
            </td>
          </tr>
        </tbody>
      </table>
      <p className="muted">
        Đơn giản hoá trong mô phỏng: mỗi transaction chỉ chờ một khoá, nạn nhân MySQL được chọn cố định khi hai bên ngang nhau. Postgres thật
        còn có "soft edge" (sắp lại hàng đợi khoá thay vì huỷ) trong vài trường hợp khoá bảng; với khoá hàng như ví dụ thì luôn phải huỷ một
        bên.
      </p>

      <h2>Các kiểu deadlock hay gặp trong backend</h2>
      <ul>
        <li>
          <b>Hai thực thể, hai chiều</b>: chuyển tiền A → B và B → A, đổi chỗ hai sản phẩm, kết bạn hai chiều. Đúng ví dụ trong mô phỏng.
        </li>
        <li>
          <b>Cập nhật hàng loạt không sắp xếp</b>: job 1 UPDATE các id theo thứ tự [5, 3, 9], job 2 theo [9, 5]. Sắp xếp id trước khi gửi, hoặc
          khoá bằng <code>SELECT … WHERE id = ANY($1) ORDER BY id FOR UPDATE</code>.
        </li>
        <li>
          <b>Khoá ngầm từ foreign key</b>: INSERT vào <code>order_items</code> khoá chia sẻ hàng <code>orders</code> cha (Postgres{' '}
          <code>FOR KEY SHARE</code>, InnoDB shared lock). Ở PostgreSQL, KEY SHARE tương thích với UPDATE cột không đổi khoá
          (FOR NO KEY UPDATE), nên hai lệnh cập nhật kiểu đó không tự tạo vòng. Deadlock có thể xuất hiện khi sau đó xin FOR UPDATE,
          xoá/đổi khoá cha, hoặc có thêm khoá theo thứ tự ngược.
        </li>
        <li>
          <b>Gap lock / next-key lock của MySQL</b> (ở REPEATABLE READ, mặc định): hai transaction cùng{' '}
          <code>SELECT … FOR UPDATE</code> một id <i>chưa tồn tại</i> (cả hai lấy được gap lock, vì gap lock không xung đột nhau), rồi cùng
          INSERT vào khoảng đó: mỗi bên chờ gap lock của bên kia. Mẫu "kiểm tra rồi chèn" này rất phổ biến. Dùng <code>INSERT … ON DUPLICATE
          KEY UPDATE</code> / unique constraint, hoặc READ COMMITTED (tắt phần lớn gap lock).
        </li>
        <li>
          <b>UPDATE không có index (MySQL)</b>: InnoDB khoá mọi bản ghi index nó quét qua, không chỉ hàng khớp. Thiếu index = khoá cả bảng =
          deadlock với mọi thứ.
        </li>
        <li>
          <b>Deadlock ngoài database</b>: request giữ một khoá hàng rồi chờ mutex trong app, hoặc giữ một kết nối rồi xin thêm kết nối thứ hai
          từ pool đã cạn (<a href="#/lesson/connection-pool">Connection pool</a>). Database không nhìn thấy nửa vòng nằm ngoài nó nên không bao
          giờ phát hiện; chỉ timeout mới gỡ được.
        </li>
      </ul>

      <h2>Cách phòng và chữa</h2>
      <ol>
        <li>
          <b>Thứ tự khoá toàn cục</b>: mọi code path khoá theo cùng một thứ tự (bảng cha trước bảng con, id tăng dần). Cách này loại vòng chờ
          do khoá ngược thứ tự nếu bao quát cả khoá ngầm từ FK/index; vẫn cần retry vì database có thể phát sinh thêm loại xung đột.
        </li>
        <li>
          <b>Khoá hết ở đầu transaction</b> bằng một câu <code>SELECT … ORDER BY id FOR UPDATE</code>, sau đó mới tính toán và ghi.
        </li>
        <li>
          <b>Transaction ngắn và nhỏ</b>: không gọi API ngoài, không upload file, không chờ người dùng bên trong. Chia job lớn thành lô vài
          trăm hàng, mỗi lô một transaction.
        </li>
        <li>
          <b>Giảm số khoá</b>: UPDATE một câu với biểu thức (<code>SET stock = stock - 1 WHERE id = ? AND stock &gt; 0</code>) thay vì đọc rồi
          ghi; có index cho mọi WHERE của UPDATE/DELETE.
        </li>
        <li>
          <b>Retry đúng cách</b>: bắt SQLSTATE lớp <code>40</code>, rollback, backoff có jitter, chạy lại <i>cả transaction</i>, giới hạn số lần,
          đếm metric. Xem <a href="#/lesson/retry-backoff">Retry & backoff</a>.
        </li>
        <li>
          <b>Đặt giới hạn chờ</b>: <code>lock_timeout</code> / <code>innodb_lock_wait_timeout</code> vài giây cho request online; nhỏ hơn
          nữa cho migration.
        </li>
      </ol>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Deadlock là tín hiệu thiết kế, không phải sự cố ngẫu nhiên.</b> Một vài deadlock mỗi ngày với retry là chấp nhận được. Tăng dần theo
          traffic nghĩa là có hai code path khoá ngược thứ tự: đọc log để biết hai câu SQL nào, rồi sửa thứ tự.
        </li>
        <li>
          <b>Retry ở đúng tầng.</b> Retry quanh <i>cả</i> unit of work, không quanh từng câu SQL. Retry ở nhiều tầng (ORM, service, client) nhân
          số lần thử lên và gây bão request. Mọi side effect (gửi email, publish event) phải nằm ngoài transaction hoặc qua{' '}
          <a href="#/lesson/transactional-outbox">outbox</a> để chạy lại không bị lặp.
        </li>
        <li>
          <b>Chỉnh deadlock_timeout?</b> Giảm xuống (200ms) thì phát hiện nhanh hơn nhưng detector chạy cả cho những lần chờ bình thường, tốn
          CPU. Thường để mặc định và sửa nguyên nhân. Ngược lại, ở MySQL với hàng nóng cực cao, cân nhắc tắt <code>innodb_deadlock_detect</code>{' '}
          và đặt <code>innodb_lock_wait_timeout</code> thấp.
        </li>
        <li>
          <b>Hàng nóng</b> (ví tổng, tồn kho flash sale, counter): thứ tự khoá không giúp, vì vấn đề là hàng đợi chứ không phải vòng. Đổi mô hình:
          sổ cái chỉ INSERT, counter chia nhỏ, hoặc gom update qua queue một consumer.
        </li>
        <li>
          <b>Mức cô lập cao hơn không chữa deadlock</b>: SERIALIZABLE ở Postgres còn thêm lỗi 40001 cần retry. Xem{' '}
          <a href="#/lesson/isolation-levels">Các mức cô lập</a> và <a href="#/lesson/write-skew">Write skew</a>.
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Không retry</b>: trả 500 cho người dùng mỗi lần deadlock. Ngược lại: retry vô hạn không backoff, làm tình hình tệ hơn.
        </li>
        <li>
          <b>Chỉ retry câu lệnh bị lỗi</b> thay vì cả transaction. Ở Postgres, transaction đã aborted, câu nào cũng lỗi 25P02. Ở MySQL, các câu
          trước đã bị rollback, chạy lại riêng câu cuối là mất nửa dữ liệu.
        </li>
        <li>
          <b>Bắt lỗi 1205 (lock wait timeout) của MySQL rồi COMMIT</b>: chỉ câu lệnh bị rollback, các câu trước vẫn còn, commit nửa vời.
        </li>
        <li>
          <b>Giữ transaction trong lúc gọi mạng</b>: khoá bị giữ hàng trăm ms tới vài giây, xác suất đan chéo tăng vọt.
        </li>
        <li>
          <b>Nhầm deadlock với chờ khoá lâu</b>: query treo 30 giây do một session "idle in transaction" giữ khoá không phải deadlock; detector sẽ
          không cứu. Tìm và kill session đó, đặt <code>idle_in_transaction_session_timeout</code>.
        </li>
        <li>
          <b>ORM tự sinh thứ tự UPDATE</b> theo thứ tự object bị sửa trong bộ nhớ. Hai request sửa cùng tập object theo thứ tự khác nhau sẽ
          deadlock. Sắp xếp trước khi flush, hoặc khoá tường minh.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>
          <b>Deadlock khác lock wait timeout thế nào?</b> Deadlock là chu trình, không bao giờ tự hết, database chủ động phát hiện và huỷ một
          bên. Lock wait timeout là chờ quá lâu một khoá, có thể người giữ chỉ chạy chậm.
        </li>
        <li>
          <b>Vì sao Postgres chờ 1 giây mới kiểm tra?</b> Đa số lần chờ khoá kết thúc nhanh; duyệt đồ thị khoá cho mọi lần chờ tốn kém. Chỉ kiểm
          tra khi có dấu hiệu bất thường.
        </li>
        <li>
          <b>Làm sao để hai transaction chuyển tiền ngược chiều không deadlock?</b> Khoá hai hàng theo id tăng dần
          (<code>ORDER BY id FOR UPDATE</code>), bất kể chiều chuyển. Vẫn giữ vòng retry cho các trường hợp còn lại.
        </li>
        <li>
          <b>Ứng dụng nên làm gì khi nhận 40P01 / 1213?</b> Rollback, chờ ngẫu nhiên, chạy lại toàn bộ transaction, giới hạn số lần, ghi metric.
        </li>
        <li>
          <b>Chỉ có INSERT mà vẫn deadlock được không?</b> Được: ở MySQL qua gap lock / insert intention lock, hoặc khi hai transaction chèn
          cùng giá trị unique theo thứ tự ngược nhau (bên chèn sau phải chờ xem bên trước commit hay rollback).
        </li>
      </ol>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`-- PostgreSQL: tái hiện bằng 2 cửa sổ psql
-- [A] BEGIN; UPDATE accounts SET balance = balance - 10 WHERE id = 1;
-- [B] BEGIN; UPDATE accounts SET balance = balance - 20 WHERE id = 2;
-- [A] UPDATE accounts SET balance = balance + 10 WHERE id = 2;   -- treo
-- [B] UPDATE accounts SET balance = balance + 20 WHERE id = 1;   -- ~1s sau: một bên nhận
-- ERROR:  deadlock detected
-- DETAIL:  Process 4711 waits for ShareLock on transaction 9002; blocked by process 4712.
--          Process 4712 waits for ShareLock on transaction 9001; blocked by process 4711.

SHOW deadlock_timeout;                 -- 1s
SET lock_timeout = '2s';               -- cho phiên hiện tại
ALTER SYSTEM SET log_lock_waits = on;  -- log mọi lần chờ khoá > deadlock_timeout
SELECT pg_reload_conf();

-- Ai đang chặn ai, ngay bây giờ
SELECT pid, pg_blocking_pids(pid) AS blocked_by, wait_event_type, wait_event,
       now() - xact_start AS tx_age, left(query, 60) AS query
FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0;

SELECT locktype, relation::regclass, transactionid, mode, granted, pid
FROM pg_locks WHERE NOT granted;

-- Đếm deadlock theo database
SELECT datname, deadlocks FROM pg_stat_database;

-- MySQL InnoDB
SHOW ENGINE INNODB STATUS\\G           -- mục "LATEST DETECTED DEADLOCK"
SET GLOBAL innodb_print_all_deadlocks = ON;   -- ghi mọi deadlock vào error log
SELECT * FROM performance_schema.data_lock_waits;   -- 8.0+
SELECT * FROM sys.innodb_lock_waits;
SHOW GLOBAL STATUS LIKE 'Innodb_deadlocks';`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'db-deadlock',
  section: 'db',
  order: 516,
  level: 'Middle',
  title: 'Deadlock trong database',
  short: 'DB deadlock',
  summary: 'Hai transaction khoá chéo nhau, database phát hiện và huỷ một bên. Cách sắp thứ tự khoá và retry.',
  code: [
    { name: 'sessions.sql', lang: 'sql', source: SQL, caption: 'Hai lệnh chuyển tiền ngược chiều, và cách sửa' },
    { name: 'detector', lang: 'go', source: '', variants: DETECTOR, caption: 'Database cấp khoá và tìm chu trình thế nào (đơn giản hoá)' },
    { name: 'transfer', lang: 'go', source: '', variants: TRANSFER, caption: 'Code ứng dụng: thứ tự khoá + vòng retry' },
  ],
  inputs: [
    {
      key: 'ordering',
      label: 'Khoá theo thứ tự id (ORDER BY id FOR UPDATE)',
      type: 'toggle',
      hint: 'Bật: mọi transaction khoá hàng có id nhỏ trước. Tắt: mỗi bên khoá theo chiều chuyển tiền của mình.',
    },
    {
      key: 'engine',
      label: 'Database',
      type: 'select',
      options: [
        { value: 'pg', label: 'PostgreSQL: kiểm tra sau deadlock_timeout (1s)' },
        { value: 'mysql', label: 'MySQL InnoDB: kiểm tra ngay khi phải chờ' },
      ],
    },
  ],
  defaults: { ordering: false, engine: 'pg' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'T1 (An → Bình)' },
    { tone: 'net', label: 'T2 (Bình → An)' },
    { tone: 'kernel', label: 'Đang chờ khoá / detector' },
    { tone: 'danger', label: 'Chu trình / bị huỷ' },
    { tone: 'ok', label: 'Lấy được khoá / commit' },
  ],
};

export default lesson;
