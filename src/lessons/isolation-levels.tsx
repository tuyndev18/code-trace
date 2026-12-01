import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Level = 'ru' | 'rc' | 'rr' | 'ser';
type Anom = 'dirty' | 'nonrepeat' | 'phantom' | 'lost';
type Engine = 'pg' | 'mysql';
type Cell = 'ok' | 'bad' | 'part';

const LEVELS: Level[] = ['ru', 'rc', 'rr', 'ser'];
const ANOMS: Anom[] = ['dirty', 'nonrepeat', 'phantom', 'lost'];

const LV_NAME: Record<Level, string> = {
  ru: 'READ UNCOMMITTED',
  rc: 'READ COMMITTED',
  rr: 'REPEATABLE READ',
  ser: 'SERIALIZABLE',
};
const LV_SHORT: Record<Level, string> = { ru: 'RU', rc: 'RC', rr: 'RR', ser: 'SER' };
const AN_NAME: Record<Anom, string> = {
  dirty: 'Dirty read',
  nonrepeat: 'Non-repeatable read',
  phantom: 'Phantom read',
  lost: 'Lost update',
};
const ENG_NAME: Record<Engine, string> = { pg: 'PostgreSQL', mysql: 'MySQL InnoDB' };

/** Mức nào chặn được hiện tượng nào. ok = chặn, bad = có thể xảy ra, part = chặn một phần. */
const MATRIX: Record<'std' | Engine, Record<Level, Record<Anom, Cell>>> = {
  std: {
    ru: { dirty: 'bad', nonrepeat: 'bad', phantom: 'bad', lost: 'bad' },
    rc: { dirty: 'ok', nonrepeat: 'bad', phantom: 'bad', lost: 'bad' },
    rr: { dirty: 'ok', nonrepeat: 'ok', phantom: 'bad', lost: 'ok' },
    ser: { dirty: 'ok', nonrepeat: 'ok', phantom: 'ok', lost: 'ok' },
  },
  pg: {
    ru: { dirty: 'ok', nonrepeat: 'bad', phantom: 'bad', lost: 'bad' },
    rc: { dirty: 'ok', nonrepeat: 'bad', phantom: 'bad', lost: 'bad' },
    rr: { dirty: 'ok', nonrepeat: 'ok', phantom: 'ok', lost: 'ok' },
    ser: { dirty: 'ok', nonrepeat: 'ok', phantom: 'ok', lost: 'ok' },
  },
  mysql: {
    ru: { dirty: 'bad', nonrepeat: 'bad', phantom: 'bad', lost: 'bad' },
    rc: { dirty: 'ok', nonrepeat: 'bad', phantom: 'bad', lost: 'bad' },
    rr: { dirty: 'ok', nonrepeat: 'ok', phantom: 'part', lost: 'bad' },
    ser: { dirty: 'ok', nonrepeat: 'ok', phantom: 'ok', lost: 'ok' },
  },
};

interface Row {
  name: string;
  bal: number;
  /** Giá trị đang sửa dở (chưa commit) và ai sửa. */
  pend: number | null;
  pendBy: 'T1' | 'T2' | null;
  /** Hàng vừa INSERT, chưa commit. */
  ins: boolean;
}

interface Stmt {
  text: string;
  res?: string;
  tone?: Tone;
}

type TxState = 'idle' | 'open' | 'wait' | 'done' | 'error';

interface S {
  rows: Row[];
  t1: Stmt[];
  t2: Stmt[];
  t1s: TxState;
  t2s: TxState;
  focus: 't1' | 't2' | null;
  locks: { text: string; tone: Tone }[];
  result: { text: string; tone: Tone } | null;
  hlRows: string[];
  verdict: Cell | null;
  phase: string;
}

const SQL = `-- accounts(name, balance): An=100, Bình=50, Chi=120
-- T1, T2: BEGIN; SET TRANSACTION ISOLATION LEVEL <mức>;

-- A. Dirty read
T2> UPDATE accounts SET balance = balance - 70 WHERE name = 'An';
T1> SELECT balance FROM accounts WHERE name = 'An';   -- A1
T2> ROLLBACK;
T1> SELECT balance FROM accounts WHERE name = 'An';   -- A2

-- B. Non-repeatable read
T1> SELECT balance FROM accounts WHERE name = 'An';   -- B1
T2> UPDATE accounts SET balance = 30 WHERE name = 'An';  COMMIT;
T1> SELECT balance FROM accounts WHERE name = 'An';   -- B2

-- C. Phantom read
T1> SELECT count(*), sum(balance) FROM accounts WHERE balance >= 100; -- C1
T2> INSERT INTO accounts VALUES ('Dũng', 150);  COMMIT;
T1> SELECT count(*), sum(balance) FROM accounts WHERE balance >= 100; -- C2

-- D. Lost update (đọc ở app, tính, rồi ghi đè)
T1> SELECT balance FROM accounts WHERE name = 'An';   -- D1: 100, rút 30
T2> SELECT balance FROM accounts WHERE name = 'An';   -- D2: 100, nạp 50
T1> UPDATE accounts SET balance = 70 WHERE name = 'An';
T2> UPDATE accounts SET balance = 150 WHERE name = 'An';
T1> COMMIT;
T2> COMMIT;                                           -- An = 150 ?!

-- Cách sửa D: khoá hàng trước khi đọc
T1> SELECT balance FROM accounts WHERE name = 'An' FOR UPDATE;
T2> SELECT balance FROM accounts WHERE name = 'An' FOR UPDATE; -- chờ
`;

const ENG = `PostgreSQL (MVCC, đọc theo snapshot)
  READ UNCOMMITTED  = chạy y như READ COMMITTED
  READ COMMITTED    : snapshot mới cho MỖI câu lệnh
  REPEATABLE READ   : 1 snapshot cho cả transaction;
     ghi vào hàng bị sửa sau snapshot -> ERROR 40001
  SERIALIZABLE      : như RR + SSI theo dõi đọc/ghi chéo -> 40001

MySQL InnoDB (MVCC + khoá)
  READ UNCOMMITTED  : SELECT đọc bản mới nhất, kể cả chưa commit
  READ COMMITTED    : snapshot mới cho mỗi câu lệnh
  REPEATABLE READ   : snapshot từ lần đọc đầu tiên;
     UPDATE/DELETE/FOR UPDATE đọc bản MỚI NHẤT + next-key lock
     không có lỗi 40001 khi ghi đè
  SERIALIZABLE      : SELECT thường -> SELECT ... FOR SHARE
     (khoá S, khoá cả khe) -> người ghi phải chờ, dễ deadlock 1213

Mọi engine, mọi mức: ghi-ghi cùng hàng luôn phải chờ khoá X
`;

const TRANSFER: CodeFile['variants'] = {
  go: {
    file: 'withdraw.go',
    source: `// withdraw.go: code ứng dụng, sai và đúng (pgx)

// Sai: đọc ở app, tính, ghi đè (mất cập nhật ở RC)
func withdrawBad(ctx context.Context, name string, amount int) error { «bad»
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error { «bad»
		var bal int «bad»
		if err := tx.QueryRow(ctx, "SELECT balance FROM accounts WHERE name = $1", name).Scan(&bal); err != nil { «bad»
			return err «bad»
		} «bad»
		_, err := tx.Exec(ctx, "UPDATE accounts SET balance = $1 WHERE name = $2", bal-amount, name) «bad»
		return err «bad»
	}) «bad»
} «bad»

// Đúng 1: khoá hàng ngay lúc đọc
func withdrawLock(ctx context.Context, name string, amount int) error { «lock»
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error { «lock»
		var bal int «lock»
		if err := tx.QueryRow(ctx, "SELECT balance FROM accounts WHERE name = $1 FOR UPDATE", name).Scan(&bal); err != nil { «lock»
			return err
		}
		if bal < amount {
			return ErrInsufficientFunds
		}
		_, err := tx.Exec(ctx, "UPDATE accounts SET balance = $1 WHERE name = $2", bal-amount, name)
		return err
	})
}

// Đúng 2: một câu UPDATE nguyên tử, điều kiện nằm trong WHERE
func withdrawAtomic(ctx context.Context, name string, amount int) error { «atomic»
	tag, err := pool.Exec(ctx, "UPDATE accounts SET balance = balance - $1 "+ «atomic»
		"WHERE name = $2 AND balance >= $1", amount, name) «atomic»
	if err == nil && tag.RowsAffected() == 0 { «atomic»
		return ErrInsufficientFunds «atomic»
	} «atomic»
	return err
}

// RR / SERIALIZABLE: lỗi 40001 / 1213 là chuyện bình thường -> chạy lại
func runWithRetry(fn func() error) error { «retry»
	for i := range 5 { «retry»
		err := fn() «retry»
		var pgErr *pgconn.PgError «retry»
		if !errors.As(err, &pgErr) || (pgErr.Code != "40001" && pgErr.Code != "40P01") { «retry»
			return err // nil = thành công; lỗi khác: không thử lại «retry»
		} «retry»
		time.Sleep(backoff(i)) «retry»
	} «retry»
	return ErrTooManyRetries «retry»
} «retry»
`,
  },
  node: {
    file: 'withdraw.ts',
    source: `// withdraw.ts: code ứng dụng, sai và đúng (node-postgres)
// inTx(fn): BEGIN, chạy fn(client), COMMIT; lỗi thì ROLLBACK

// Sai: đọc ở app, tính, ghi đè (mất cập nhật ở RC)
async function withdrawBad(name: string, amount: number) { «bad»
  await inTx(async (c) => { «bad»
    const { rows } = await c.query("SELECT balance FROM accounts WHERE name = $1", [name]); «bad»
    await c.query("UPDATE accounts SET balance = $1 WHERE name = $2", [rows[0].balance - amount, name]); «bad»
  }); «bad»
} «bad»

// Đúng 1: khoá hàng ngay lúc đọc
async function withdrawLock(name: string, amount: number) { «lock»
  await inTx(async (c) => { «lock»
    const { rows } = await c.query("SELECT balance FROM accounts WHERE name = $1 FOR UPDATE", [name]); «lock»
    if (rows[0].balance < amount) throw new InsufficientFunds();
    await c.query("UPDATE accounts SET balance = $1 WHERE name = $2", [rows[0].balance - amount, name]);
  });
}

// Đúng 2: một câu UPDATE nguyên tử, điều kiện nằm trong WHERE
async function withdrawAtomic(name: string, amount: number) { «atomic»
  const r = await pool.query( «atomic»
    "UPDATE accounts SET balance = balance - $1 WHERE name = $2 AND balance >= $1", [amount, name]); «atomic»
  if (r.rowCount === 0) throw new InsufficientFunds(); «atomic»
} «atomic»

// RR / SERIALIZABLE: lỗi 40001 / 1213 là chuyện bình thường -> chạy lại
async function runWithRetry<T>(fn: () => Promise<T>, tries = 5): Promise<T> { «retry»
  for (let i = 0; i < tries; i++) { «retry»
    try { return await fn(); } «retry»
    catch (e: any) { «retry»
      if (e.code !== "40001" && e.code !== "40P01") throw e; // SQLSTATE 40001, 40P01 «retry»
      await sleep(backoff(i)); «retry»
    } «retry»
  } «retry»
  throw new TooManyRetries(); «retry»
} «retry»
`,
  },
  java: {
    file: 'AccountService.java',
    source: `// AccountService.java: code ứng dụng, sai và đúng (Spring JdbcTemplate)

// Sai: đọc ở app, tính, ghi đè (mất cập nhật ở RC)
@Transactional «bad»
public void withdrawBad(String name, int amount) { «bad»
  int bal = jdbc.queryForObject("SELECT balance FROM accounts WHERE name = ?", Integer.class, name); «bad»
  jdbc.update("UPDATE accounts SET balance = ? WHERE name = ?", bal - amount, name); «bad»
} «bad»

// Đúng 1: khoá hàng ngay lúc đọc
@Transactional «lock»
public void withdrawLock(String name, int amount) { «lock»
  int bal = jdbc.queryForObject("SELECT balance FROM accounts WHERE name = ? FOR UPDATE", Integer.class, name); «lock»
  if (bal < amount) throw new InsufficientFundsException();
  jdbc.update("UPDATE accounts SET balance = ? WHERE name = ?", bal - amount, name);
}

// Đúng 2: một câu UPDATE nguyên tử, điều kiện nằm trong WHERE
public void withdrawAtomic(String name, int amount) { «atomic»
  int n = jdbc.update("UPDATE accounts SET balance = balance - ? " + «atomic»
      "WHERE name = ? AND balance >= ?", amount, name, amount); «atomic»
  if (n == 0) throw new InsufficientFundsException(); «atomic»
} «atomic»

// RR / SERIALIZABLE: lỗi 40001 / 1213 là chuyện bình thường -> chạy lại
// (gọi từ BÊN NGOÀI method @Transactional để mỗi lần thử là một transaction mới)
<T> T runWithRetry(Supplier<T> fn) throws InterruptedException { «retry»
  for (int i = 0; i < 5; i++) { «retry»
    try { return fn.get(); } «retry»
    catch (ConcurrencyFailureException e) { // Spring dịch SQLSTATE 40001, 40P01 thành lỗi này «retry»
      Thread.sleep(backoff(i)); «retry»
    } «retry»
  } «retry»
  throw new TooManyRetriesException(); «retry»
} «retry»
`,
  },
  csharp: {
    file: 'AccountService.cs',
    source: `// AccountService.cs: code ứng dụng, sai và đúng (Npgsql + Dapper)

// Sai: đọc ở app, tính, ghi đè (mất cập nhật ở RC)
async Task WithdrawBad(string name, int amount) { «bad»
    await using var conn = await db.OpenConnectionAsync(); «bad»
    await using var tx = await conn.BeginTransactionAsync(); «bad»
    var bal = await conn.QuerySingleAsync<int>("SELECT balance FROM accounts WHERE name = @name", new { name }, tx); «bad»
    await conn.ExecuteAsync("UPDATE accounts SET balance = @b WHERE name = @name", new { b = bal - amount, name }, tx); «bad»
    await tx.CommitAsync(); «bad»
} «bad»

// Đúng 1: khoá hàng ngay lúc đọc
async Task WithdrawLock(string name, int amount) { «lock»
    await using var conn = await db.OpenConnectionAsync(); «lock»
    await using var tx = await conn.BeginTransactionAsync(); «lock»
    var bal = await conn.QuerySingleAsync<int>("SELECT balance FROM accounts WHERE name = @name FOR UPDATE", new { name }, tx); «lock»
    if (bal < amount) throw new InsufficientFundsException();
    await conn.ExecuteAsync("UPDATE accounts SET balance = @b WHERE name = @name", new { b = bal - amount, name }, tx);
    await tx.CommitAsync();
}

// Đúng 2: một câu UPDATE nguyên tử, điều kiện nằm trong WHERE
async Task WithdrawAtomic(string name, int amount) { «atomic»
    await using var conn = await db.OpenConnectionAsync(); «atomic»
    var n = await conn.ExecuteAsync("UPDATE accounts SET balance = balance - @amount " + «atomic»
        "WHERE name = @name AND balance >= @amount", new { amount, name }); «atomic»
    if (n == 0) throw new InsufficientFundsException(); «atomic»
} «atomic»

// RR / SERIALIZABLE: lỗi 40001 / 1213 là chuyện bình thường -> chạy lại
async Task<T> RunWithRetry<T>(Func<Task<T>> fn, int tries = 5) { «retry»
    for (var i = 0; i < tries; i++) { «retry»
        try { return await fn(); } «retry»
        catch (PostgresException e) when (e.SqlState is "40001" or "40P01") { «retry»
            await Task.Delay(Backoff(i)); «retry»
        } «retry»
    } «retry»
    throw new TooManyRetriesException(); «retry»
} «retry»
`,
  },
  rust: {
    file: 'withdraw.rs',
    source: `// withdraw.rs: code ứng dụng, sai và đúng (sqlx)

// Sai: đọc ở app, tính, ghi đè (mất cập nhật ở RC)
async fn withdraw_bad(pool: &PgPool, name: &str, amount: i64) -> sqlx::Result<()> { «bad»
    let mut tx = pool.begin().await?; «bad»
    let bal: i64 = sqlx::query_scalar("SELECT balance FROM accounts WHERE name = $1") «bad»
        .bind(name).fetch_one(&mut *tx).await?; «bad»
    sqlx::query("UPDATE accounts SET balance = $1 WHERE name = $2") «bad»
        .bind(bal - amount).bind(name).execute(&mut *tx).await?; «bad»
    tx.commit().await «bad»
} «bad»

// Đúng 1: khoá hàng ngay lúc đọc
async fn withdraw_lock(pool: &PgPool, name: &str, amount: i64) -> Result<(), AppError> { «lock»
    let mut tx = pool.begin().await?; «lock»
    let bal: i64 = sqlx::query_scalar("SELECT balance FROM accounts WHERE name = $1 FOR UPDATE") «lock»
        .bind(name).fetch_one(&mut *tx).await?; «lock»
    if bal < amount { return Err(AppError::InsufficientFunds); }
    sqlx::query("UPDATE accounts SET balance = $1 WHERE name = $2")
        .bind(bal - amount).bind(name).execute(&mut *tx).await?;
    Ok(tx.commit().await?)
}

// Đúng 2: một câu UPDATE nguyên tử, điều kiện nằm trong WHERE
async fn withdraw_atomic(pool: &PgPool, name: &str, amount: i64) -> Result<(), AppError> { «atomic»
    let r = sqlx::query("UPDATE accounts SET balance = balance - $1 WHERE name = $2 AND balance >= $1") «atomic»
        .bind(amount).bind(name).execute(pool).await?; «atomic»
    if r.rows_affected() == 0 { return Err(AppError::InsufficientFunds); } «atomic»
    Ok(())
}

// RR / SERIALIZABLE: lỗi 40001 / 1213 là chuyện bình thường -> chạy lại
async fn run_with_retry<T, F, Fut>(mut f: F) -> Result<T, AppError> «retry»
where F: FnMut() -> Fut, Fut: Future<Output = sqlx::Result<T>> { «retry»
    for i in 0..5 { «retry»
        match f().await { «retry»
            Err(sqlx::Error::Database(e)) if matches!(e.code().as_deref(), Some("40001" | "40P01")) => { «retry»
                tokio::time::sleep(backoff(i)).await; «retry»
            } «retry»
            other => return Ok(other?), «retry»
        } «retry»
    } «retry»
    Err(AppError::TooManyRetries) «retry»
} «retry»
`,
  },
};

function lineIn(src: string, needle: string, from = 1): number {
  const lines = src.split('\n');
  for (let i = from - 1; i < lines.length; i++) if (lines[i].includes(needle)) return i + 1;
  return 1;
}
const sql = (...needles: string[]) => `session.sql:${needles.map((n) => lineIn(SQL, n)).join(',')}`;
const eng = (...needles: string[]) => `engine.txt:${needles.map((n) => lineIn(ENG, n)).join(',')}`;

const parseLevel = (v: unknown): Level => (LEVELS.includes(v as Level) ? (v as Level) : 'rc');
const parseAnom = (v: unknown): Anom => (ANOMS.includes(v as Anom) ? (v as Anom) : 'lost');
const parseEngine = (v: unknown): Engine => (v === 'mysql' ? 'mysql' : 'pg');

const INITIAL: Row[] = [
  { name: 'An', bal: 100, pend: null, pendBy: null, ins: false },
  { name: 'Bình', bal: 50, pend: null, pendBy: null, ins: false },
  { name: 'Chi', bal: 120, pend: null, pendBy: null, ins: false },
];

function build(inputs: Record<string, unknown>) {
  const en = parseEngine(inputs.engine);
  const lv = parseLevel(inputs.level);
  const an = parseAnom(inputs.anomaly);
  const eff: Level = en === 'pg' && lv === 'ru' ? 'rc' : lv;
  const myser = en === 'mysql' && lv === 'ser';
  const snapshotTx = eff === 'rr' || eff === 'ser'; // đọc thường theo snapshot cả transaction
  const cell = MATRIX[en][lv][an];
  const LV = LV_NAME[lv];
  const EN = ENG_NAME[en];

  const r = recorder<S>({
    rows: INITIAL.map((x) => ({ ...x })),
    t1: [],
    t2: [],
    t1s: 'idle',
    t2s: 'idle',
    focus: null,
    locks: [],
    result: null,
    hlRows: [],
    verdict: null,
    phase: 'Chuẩn bị',
  });
  const s = r.state;
  const row = (n: string) => s.rows.find((x) => x.name === n)!;
  const t1 = (text: string, res?: string, tone?: Tone) => s.t1.push({ text, res, tone });
  const t2 = (text: string, res?: string, tone?: Tone) => s.t2.push({ text, res, tone });
  const last1 = () => s.t1[s.t1.length - 1];
  const sumRange = (visible: Row[]) => visible.filter((x) => x.bal >= 100);

  /* ---------- Mở đầu ---------- */
  r.step({
    title: 'Bảng accounts và hai transaction chạy xen kẽ',
    note: (
      <>
        <p>
          Bảng <code>accounts</code> có ba hàng: An 100, Bình 50, Chi 120. Hai request đồng thời mở hai transaction T1 và T2. Mức cô lập
          (isolation level) quyết định <b>T1 được nhìn thấy bao nhiêu phần việc dở dang hoặc vừa xong của T2</b>, và ngược lại.
        </p>
        <p>
          Kịch bản đang chọn: <b>{AN_NAME[an]}</b> trên <b>{EN}</b> ở mức <b>{LV}</b>. Bảng bên phải là "ma trận" của mức này: hiện tượng
          nào chuẩn SQL cho phép, và PostgreSQL / MySQL thực tế làm gì.
        </p>
      </>
    ),
    code: sql('accounts(name, balance)'),
    log: log.app(`${en} · ${LV} · ${an}`),
  });

  s.t1s = 'open';
  s.t2s = 'open';
  t1(`BEGIN ${LV_SHORT[lv]}`);
  t2(`BEGIN ${LV_SHORT[lv]}`);
  r.step({
    title: `Cả hai BEGIN ở mức ${LV}`,
    note: (
      <>
        <p>
          {en === 'pg' ? (
            <>
              PostgreSQL: <code>BEGIN ISOLATION LEVEL {LV};</code> hoặc <code>SET TRANSACTION ISOLATION LEVEL …</code> ngay sau BEGIN, trước
              câu lệnh đầu tiên. Mặc định của PostgreSQL là READ COMMITTED.
            </>
          ) : (
            <>
              MySQL: <code>SET TRANSACTION ISOLATION LEVEL {LV};</code> chạy <i>trước</i> <code>START TRANSACTION</code> (áp dụng cho
              transaction kế tiếp), hoặc đặt cho cả session bằng <code>SET SESSION transaction_isolation = …</code>. Mặc định của InnoDB là
              REPEATABLE READ.
            </>
          )}
        </p>
        {en === 'pg' && lv === 'ru' && (
          <p>
            <b>Lưu ý:</b> PostgreSQL chấp nhận cú pháp READ UNCOMMITTED nhưng <b>chạy y như READ COMMITTED</b>. MVCC của nó không có cách nào
            đọc phiên bản chưa commit của người khác, và chuẩn SQL chỉ quy định mức tối <i>thiểu</i>, nên chặn nhiều hơn vẫn hợp lệ.
          </p>
        )}
        <p className="muted">Mô phỏng cho cả T1 và T2 cùng một mức. Thực tế mỗi transaction có mức riêng.</p>
      </>
    ),
    code: sql('SET TRANSACTION ISOLATION'),
    log: log.app(`T1, T2: BEGIN ${LV}${en === 'pg' && lv === 'ru' ? ' (PG coi như RC)' : ''}`),
  });
  s.phase = 'Kịch bản';

  /* ---------- A. Dirty read ---------- */
  if (an === 'dirty') {
    const an_ = row('An');
    an_.pend = 30;
    an_.pendBy = 'T2';
    s.focus = 't2';
    s.hlRows = ['An'];
    t2('UPDATE An -= 70', '30 (dở)');
    s.locks = [{ text: 'An: X · T2', tone: 'net' }];
    r.step({
      title: 'T2 trừ 70 của An nhưng chưa commit',
      note: (
        <p>
          T2 sửa An thành 30. Thay đổi này mới nằm trong transaction của T2: có thể commit, cũng có thể rollback. T2 giữ <b>khoá ghi (X)</b>{' '}
          trên hàng An cho tới khi kết thúc. Ở mọi mức cô lập, ghi-ghi cùng hàng luôn phải chờ nhau; khác biệt nằm ở chuyện <i>đọc</i>.
        </p>
      ),
      code: sql('balance - 70'),
      log: log.os('T2: UPDATE An → 30 (chưa commit), giữ khoá X'),
    });

    const dirty = en === 'mysql' && lv === 'ru';
    s.focus = 't1';
    if (myser) {
      t1('SELECT An', '⏳ chờ khoá');
      s.t1s = 'wait';
      s.locks = [
        { text: 'An: X · T2', tone: 'net' },
        { text: 'T1 chờ S trên An', tone: 'danger' },
      ];
      s.result = { text: 'T1 đứng chờ T2', tone: 'kernel' };
    } else {
      t1('SELECT An', dirty ? '30' : '100', dirty ? 'danger' : 'ok');
      s.result = dirty ? { text: 'T1 đọc An = 30 (chưa commit!)', tone: 'danger' } : { text: 'T1 đọc An = 100', tone: 'ok' };
    }
    r.step({
      title: myser ? 'T1 đọc An: SELECT biến thành khoá S, phải chờ T2' : dirty ? 'T1 đọc An: thấy 30, giá trị chưa commit' : 'T1 đọc An: vẫn thấy 100',
      note: myser ? (
        <p>
          InnoDB ở SERIALIZABLE (khi autocommit tắt) ngầm đổi mọi <code>SELECT</code> thường thành <code>SELECT … FOR SHARE</code>: phải lấy
          khoá chia sẻ (S) trên hàng. Khoá S xung đột với khoá X của T2 nên T1 <b>đứng chờ</b>. Không đọc bẩn được, cái giá là chờ.
        </p>
      ) : dirty ? (
        <>
          <p>
            Ở READ UNCOMMITTED, InnoDB cho SELECT đọc <b>bản mới nhất trong trang dữ liệu</b>, kể cả bản T2 chưa commit. T1 thấy 30. Đây là{' '}
            <b>dirty read</b>: đọc dữ liệu có thể không bao giờ tồn tại.
          </p>
          <p>Giả sử T1 là luồng duyệt khoản vay: "số dư 30, từ chối". Quyết định đó dựa trên một con số sắp bị huỷ.</p>
        </>
      ) : (
        <p>
          {en === 'pg' ? 'PostgreSQL' : 'InnoDB'} đọc theo <b>snapshot</b> (MVCC): chỉ thấy phiên bản đã commit trước lúc chụp. Bản 30 của T2
          bị ẩn, T1 thấy bản cũ 100 và <b>không phải chờ</b> khoá X của T2. Xem cơ chế chi tiết ở bài <a href="#/lesson/mvcc">MVCC</a>.
        </p>
      ),
      code: myser ? eng('SELECT thường -> SELECT ... FOR SHARE') : dirty ? eng('SELECT đọc bản mới nhất') : sql('-- A1'),
      log: myser ? log.warn('T1: SELECT … FOR SHARE chờ khoá X của T2') : dirty ? log.warn('T1: đọc An = 30 (dirty)') : log.ok('T1: An = 100 (snapshot)'),
    });

    an_.pend = null;
    an_.pendBy = null;
    s.t2s = 'done';
    t2('ROLLBACK', 'huỷ', 'danger');
    s.focus = 't2';
    s.locks = [];
    if (myser) {
      last1().res = '100';
      last1().tone = 'ok';
      s.t1s = 'open';
      s.result = { text: 'T1 hết chờ, đọc An = 100', tone: 'ok' };
    }
    r.step({
      title: 'T2 ROLLBACK: giá trị 30 biến mất',
      note: (
        <p>
          T2 gặp lỗi và huỷ. Bản 30 bị bỏ, An vẫn là 100 như chưa từng có gì.{' '}
          {myser
            ? 'Khoá X được nhả, T1 lấy được khoá S và đọc 100.'
            : dirty
              ? 'Nhưng T1 đã đọc 30 và có thể đã hành động dựa trên nó.'
              : 'T1 chưa bao giờ thấy số 30, nên không bị ảnh hưởng.'}
        </p>
      ),
      code: sql('ROLLBACK;'),
      log: log.warn('T2: ROLLBACK'),
    });

    s.focus = 't1';
    t1('SELECT An', '100', dirty ? 'kernel' : 'ok');
    s.result = dirty ? { text: 'Lần 1: 30, lần 2: 100', tone: 'danger' } : { text: 'Hai lần đọc: 100, 100', tone: 'ok' };
    r.step({
      title: dirty ? 'T1 đọc lại: 100. Số 30 chưa bao giờ tồn tại' : 'T1 đọc lại: vẫn 100',
      note: dirty ? (
        <p>
          Cùng một transaction đọc 30 rồi 100. Bản 30 chưa từng được commit, không ai khác thấy nó, không có trong backup hay replica. Nếu T1
          đã gửi email "tài khoản không đủ tiền" thì không có cách nào giải thích được. Đó là lý do gần như không ai dùng READ UNCOMMITTED
          cho logic nghiệp vụ.
        </p>
      ) : (
        <p>Hai lần đọc nhất quán. Mọi mức từ READ COMMITTED trở lên đều chặn dirty read.</p>
      ),
      code: sql('-- A2'),
      log: dirty ? log.warn('T1: An = 100 (khác lần trước)') : log.ok('T1: An = 100'),
    });

    s.t1s = 'done';
    t1('COMMIT', '✓', 'ok');
    r.step({
      title: 'T1 COMMIT',
      note: <p>T1 kết thúc. Bây giờ xem kết luận cho tổ hợp đang chọn.</p>,
      code: sql('-- A2'),
      log: log.ok('T1: COMMIT'),
    });
  }

  /* ---------- B. Non-repeatable read ---------- */
  if (an === 'nonrepeat') {
    const an_ = row('An');
    s.focus = 't1';
    s.hlRows = ['An'];
    t1('SELECT An', '100', 'ok');
    s.result = { text: 'T1 đọc lần 1: An = 100', tone: 'app' };
    if (myser) s.locks = [{ text: 'An: S · T1', tone: 'app' }];
    r.step({
      title: 'T1 (báo cáo) đọc An lần 1: 100',
      note: (
        <p>
          T1 là một báo cáo đọc số dư An, làm vài việc khác, rồi đọc lại để in tổng.{' '}
          {myser
            ? 'Ở SERIALIZABLE, InnoDB biến SELECT này thành SELECT … FOR SHARE: T1 giữ khoá S trên An tới hết transaction.'
            : snapshotTx
              ? `Ở ${LV}, câu đọc đầu tiên chụp một snapshot và T1 dùng nó tới hết transaction.`
              : `Ở ${LV}, mỗi câu lệnh tự chụp snapshot riêng${en === 'mysql' && lv === 'ru' ? ' (RU thậm chí còn không cần snapshot: đọc bản mới nhất)' : ''}.`}
        </p>
      ),
      code: sql('-- B1'),
      log: log.app('T1: An = 100'),
    });

    s.focus = 't2';
    if (myser) {
      t2('UPDATE An = 30', '⏳ chờ khoá');
      s.t2s = 'wait';
      s.locks = [
        { text: 'An: S · T1', tone: 'app' },
        { text: 'T2 chờ X trên An', tone: 'danger' },
      ];
      s.result = { text: 'T2 phải chờ T1', tone: 'kernel' };
    } else {
      an_.pend = 30;
      an_.pendBy = 'T2';
      t2('UPDATE An = 30', 'dở');
      s.locks = [{ text: 'An: X · T2', tone: 'net' }];
    }
    r.step({
      title: myser ? 'T2 muốn sửa An: bị khoá S của T1 chặn' : 'T2 sửa An = 30',
      note: myser ? (
        <p>
          T2 cần khoá X để sửa, nhưng T1 đang giữ khoá S. T2 phải <b>đứng chờ</b> cho tới khi T1 kết thúc. Đây là cách InnoDB SERIALIZABLE
          đảm bảo: không ai sửa được thứ T1 đã đọc. An toàn tuyệt đối, đổi lại các request ghi bị xếp hàng sau các request đọc.
        </p>
      ) : (
        <p>
          Một request khác điều chỉnh số dư An về 30. T2 giữ khoá X trên hàng An.{' '}
          {en === 'mysql' && lv === 'ru' ? 'Ở RU, nếu T1 đọc ngay lúc này nó đã thấy 30 (dirty read).' : 'T1 không bị chặn: nó đọc bằng snapshot.'}
        </p>
      ),
      code: sql('balance = 30'),
      log: myser ? log.warn('T2: chờ khoá X (T1 giữ S)') : log.os('T2: UPDATE An → 30 (chưa commit)'),
    });

    if (myser) {
      s.focus = 't1';
      t1('SELECT An', '100', 'ok');
      s.result = { text: 'T1 đọc lần 2: An = 100', tone: 'ok' };
      r.step({
        title: 'T1 đọc lại: vẫn 100, vì không ai sửa được',
        note: <p>T2 còn đang chờ nên An không đổi. Hai lần đọc giống nhau, nhưng được bảo đảm bằng khoá chứ không bằng snapshot.</p>,
        code: sql('-- B2'),
        log: log.ok('T1: An = 100'),
      });
      s.t1s = 'done';
      t1('COMMIT', '✓', 'ok');
      s.t2s = 'open';
      s.t2[s.t2.length - 1].res = 'xong';
      an_.pend = 30;
      an_.pendBy = 'T2';
      s.locks = [{ text: 'An: X · T2', tone: 'net' }];
      r.step({
        title: 'T1 COMMIT: nhả khoá S, T2 được chạy tiếp',
        note: <p>T1 kết thúc, khoá S được nhả. T2 lấy khoá X và thực hiện UPDATE. Hai transaction bị ép chạy nối tiếp ở đoạn xung đột.</p>,
        code: sql('-- B2'),
        log: log.ok('T1: COMMIT → T2 hết chờ'),
      });
      s.focus = 't2';
      an_.bal = 30;
      an_.pend = null;
      an_.pendBy = null;
      s.t2s = 'done';
      s.locks = [];
      t2('COMMIT', '✓', 'ok');
      r.step({
        title: 'T2 COMMIT: An = 30',
        note: <p>Kết quả cuối giống hệt chạy T1 xong rồi mới chạy T2: đúng định nghĩa "serializable".</p>,
        code: sql('balance = 30'),
        log: log.ok('T2: COMMIT, An = 30'),
      });
    } else {
      s.focus = 't2';
      an_.bal = 30;
      an_.pend = null;
      an_.pendBy = null;
      s.t2s = 'done';
      s.locks = [];
      t2('COMMIT', '✓', 'ok');
      r.step({
        title: 'T2 COMMIT: An = 30 đã chính thức',
        note: <p>Bản 30 đã commit. Mọi snapshot chụp từ giờ trở đi đều thấy 30. Câu hỏi là: snapshot T1 dùng cho lần đọc tiếp theo là cái nào?</p>,
        code: sql('balance = 30'),
        log: log.ok('T2: COMMIT'),
      });

      s.focus = 't1';
      const v = snapshotTx ? 100 : 30;
      t1('SELECT An', String(v), v === 30 ? 'danger' : 'ok');
      s.result = v === 30 ? { text: 'Lần 1: 100, lần 2: 30', tone: 'danger' } : { text: 'Lần 1: 100, lần 2: 100', tone: 'ok' };
      r.step({
        title: v === 30 ? 'T1 đọc lại: 30. Cùng câu lệnh, kết quả khác' : 'T1 đọc lại: vẫn 100',
        note:
          v === 30 ? (
            <>
              <p>
                {LV} chụp snapshot <b>mới</b> cho câu lệnh này, và T2 đã commit trước đó, nên T1 thấy 30. Cùng một hàng, đọc hai lần trong một
                transaction, ra hai giá trị: <b>non-repeatable read</b>.
              </p>
              <p>Báo cáo in "An: 100" ở trang 1 và "tổng có An = 30" ở trang 2. Không ai sai, nhưng báo cáo tự mâu thuẫn.</p>
            </>
          ) : (
            <p>
              {LV} dùng lại snapshot chụp ở lần đọc đầu. Với snapshot đó, T2 "chưa xảy ra", nên T1 tiếp tục thấy 100 dù 30 đã commit. Báo cáo
              nhất quán mà không cần khoá ai.
            </p>
          ),
        code: v === 30 ? eng(en === 'pg' ? 'snapshot mới cho MỖI câu lệnh' : en === 'mysql' && lv === 'ru' ? 'SELECT đọc bản mới nhất' : 'snapshot mới cho mỗi câu lệnh') : eng(en === 'pg' ? '1 snapshot cho cả transaction' : 'snapshot từ lần đọc đầu tiên'),
        log: v === 30 ? log.warn('T1: An = 30 (khác lần 1)') : log.ok('T1: An = 100 (snapshot cũ)'),
      });

      s.t1s = 'done';
      t1('COMMIT', '✓', 'ok');
      r.step({
        title: 'T1 COMMIT',
        note: <p>T1 kết thúc. Xem kết luận cho tổ hợp đang chọn.</p>,
        code: sql('-- B2'),
        log: log.ok('T1: COMMIT'),
      });
    }
  }

  /* ---------- C. Phantom ---------- */
  if (an === 'phantom') {
    s.focus = 't1';
    s.hlRows = ['An', 'Chi'];
    t1('SELECT count, sum ≥100', '2 · 220', 'ok');
    s.result = { text: 'T1: 2 tài khoản, tổng 220', tone: 'app' };
    if (myser) s.locks = [{ text: 'mọi hàng + khe: S · T1', tone: 'app' }];
    r.step({
      title: 'T1 đếm tài khoản có số dư ≥ 100: 2 hàng, tổng 220',
      note: (
        <>
          <p>
            Lần này T1 không đọc <i>một hàng</i> mà đọc <b>một tập hàng thoả điều kiện</b> (<code>balance &gt;= 100</code>): An và Chi.
            Phantom là khi tập này thay đổi vì có hàng <b>mới</b> chen vào (hoặc hàng bị xoá đi), chứ không phải hàng cũ đổi giá trị.
          </p>
          {myser && (
            <p>
              InnoDB SERIALIZABLE lấy <b>next-key lock</b> loại S trên mọi bản ghi đã quét và cả các "khe" giữa chúng. Không có index trên{' '}
              <code>balance</code> nên phải quét cả bảng: thực chất khoá luôn cả bảng.
            </p>
          )}
        </>
      ),
      code: sql('-- C1'),
      log: log.app('T1: count=2, sum=220'),
    });

    s.focus = 't2';
    if (myser) {
      t2("INSERT ('Dũng',150)", '⏳ chờ khoá');
      s.t2s = 'wait';
      s.locks = [
        { text: 'mọi hàng + khe: S · T1', tone: 'app' },
        { text: 'T2 chờ chèn vào khe', tone: 'danger' },
      ];
      s.result = { text: 'T2 phải chờ T1', tone: 'kernel' };
    } else {
      s.rows.push({ name: 'Dũng', bal: 150, pend: 150, pendBy: 'T2', ins: true });
      t2("INSERT ('Dũng',150)", 'dở');
      s.hlRows = ['Dũng'];
    }
    r.step({
      title: myser ? 'T2 muốn thêm Dũng: bị gap lock của T1 chặn' : 'T2 mở tài khoản mới: Dũng 150',
      note: myser ? (
        <p>
          INSERT cần "insert intention lock" vào khe giữa các bản ghi; khe đó đang bị T1 khoá S. T2 phải chờ. Đây là cách duy nhất một hệ thống
          dựa trên khoá chặn được phantom: khoá cả những hàng <i>chưa tồn tại</i>.
        </p>
      ) : (
        <p>
          T2 chèn hàng mới (Dũng, 150). Hàng này thoả điều kiện <code>balance &gt;= 100</code> của T1. Khoá hàng không giúp gì ở đây: lúc T1
          đọc, hàng Dũng chưa tồn tại nên không có gì để khoá.
        </p>
      ),
      code: sql("VALUES ('Dũng'"),
      log: myser ? log.warn('T2: INSERT chờ gap lock của T1') : log.os('T2: INSERT Dũng (chưa commit)'),
    });

    if (myser) {
      s.focus = 't1';
      t1('SELECT count, sum ≥100', '2 · 220', 'ok');
      s.result = { text: 'T1: vẫn 2 tài khoản, 220', tone: 'ok' };
      r.step({
        title: 'T1 đếm lại: vẫn 2 hàng',
        note: <p>Không hàng nào chen vào được vì T2 còn đang chờ. Kết quả lặp lại được.</p>,
        code: sql('-- C2'),
        log: log.ok('T1: count=2, sum=220'),
      });
      s.t1s = 'done';
      t1('COMMIT', '✓', 'ok');
      s.t2s = 'open';
      s.t2[s.t2.length - 1].res = 'xong';
      s.rows.push({ name: 'Dũng', bal: 150, pend: 150, pendBy: 'T2', ins: true });
      s.locks = [{ text: 'Dũng: X · T2', tone: 'net' }];
      s.hlRows = ['Dũng'];
      r.step({
        title: 'T1 COMMIT: nhả khoá, INSERT của T2 chạy tiếp',
        note: <p>Khoá S và gap lock được nhả. T2 chèn được hàng Dũng.</p>,
        code: sql('-- C2'),
        log: log.ok('T1: COMMIT → T2 hết chờ'),
      });
      s.focus = 't2';
      const d = row('Dũng');
      d.pend = null;
      d.pendBy = null;
      d.ins = false;
      s.t2s = 'done';
      s.locks = [];
      t2('COMMIT', '✓', 'ok');
      r.step({
        title: 'T2 COMMIT',
        note: <p>Kết quả như thể T1 chạy xong hẳn rồi T2 mới chạy.</p>,
        code: sql("VALUES ('Dũng'"),
        log: log.ok('T2: COMMIT'),
      });
    } else {
      const d = row('Dũng');
      d.pend = null;
      d.pendBy = null;
      d.ins = false;
      s.t2s = 'done';
      s.focus = 't2';
      t2('COMMIT', '✓', 'ok');
      r.step({
        title: 'T2 COMMIT: hàng Dũng chính thức tồn tại',
        note: <p>Dũng đã commit. Snapshot nào chụp từ giờ cũng thấy hàng này.</p>,
        code: sql("VALUES ('Dũng'"),
        log: log.ok('T2: COMMIT'),
      });

      s.focus = 't1';
      const visible = snapshotTx ? s.rows.filter((x) => x.name !== 'Dũng') : s.rows;
      const m = sumRange(visible);
      const sum = m.reduce((a, b) => a + b.bal, 0);
      const phantom = m.length === 3;
      s.hlRows = m.map((x) => x.name);
      t1('SELECT count, sum ≥100', `${m.length} · ${sum}`, phantom ? 'danger' : 'ok');
      s.result = phantom ? { text: 'Lần 1: 2 hàng · lần 2: 3 hàng', tone: 'danger' } : { text: 'Hai lần: 2 hàng, 220', tone: 'ok' };
      r.step({
        title: phantom ? 'T1 đếm lại: 3 hàng. Một "bóng ma" xuất hiện' : 'T1 đếm lại: vẫn 2 hàng',
        note: phantom ? (
          <p>
            {LV} chụp snapshot mới, thấy Dũng. Cùng điều kiện WHERE, lần đầu 2 hàng, lần sau 3 hàng: <b>phantom read</b>. An và Chi không đổi
            nên khoá hàng (kiểu chuẩn RR cổ điển) cũng không chặn được: hàng mới không thuộc tập đã khoá.
          </p>
        ) : (
          <>
            <p>
              Snapshot của T1 chụp trước khi Dũng được chèn, nên Dũng vô hình với T1. {en === 'pg' ? 'PostgreSQL' : 'InnoDB'} ở {LV} chặn
              phantom <b>cho đọc thường</b>, chặt hơn chuẩn SQL (chuẩn cho phép phantom ở REPEATABLE READ).
            </p>
            {en === 'mysql' && <p className="muted">Nhưng InnoDB có một ngoại lệ, xem bước tiếp theo.</p>}
          </>
        ),
        code: phantom ? sql('-- C2') : eng(en === 'pg' ? '1 snapshot cho cả transaction' : 'snapshot từ lần đọc đầu tiên'),
        log: phantom ? log.warn(`T1: count=${m.length}, sum=${sum} (phantom)`) : log.ok('T1: count=2, sum=220'),
      });

      if (en === 'mysql' && lv === 'rr') {
        s.hlRows = ['An', 'Chi', 'Dũng'];
        t1('UPDATE … ≥100', '3 hàng!', 'danger');
        r.step({
          title: 'Bẫy của InnoDB RR: UPDATE thấy hàng mà SELECT không thấy',
          note: (
            <>
              <p>
                T1 chạy <code>UPDATE accounts SET bonus = 1 WHERE balance &gt;= 100</code>. Ghi trong InnoDB <b>không đọc theo snapshot</b> mà
                đọc bản mới nhất đã commit (kèm next-key lock), nên UPDATE sửa <b>3 hàng</b>, kể cả Dũng mà SELECT vừa báo là không có.
              </p>
              <p>
                Sau đó, nếu T1 SELECT lại, Dũng sẽ hiện ra (vì giờ T1 đã sửa nó). Vì vậy ma trận ghi InnoDB RR là "chặn một phần": đọc thường thì
                không có phantom, trộn đọc thường với ghi thì có.
              </p>
            </>
          ),
          code: eng('UPDATE/DELETE/FOR UPDATE đọc bản MỚI NHẤT'),
          log: log.warn('T1: UPDATE affected 3 rows (SELECT thấy 2)'),
        });
      }

      s.t1s = 'done';
      t1('COMMIT', '✓', 'ok');
      r.step({
        title: 'T1 COMMIT',
        note: <p>T1 kết thúc. Xem kết luận cho tổ hợp đang chọn.</p>,
        code: sql('-- C2'),
        log: log.ok('T1: COMMIT'),
      });
    }
  }

  /* ---------- D. Lost update ---------- */
  if (an === 'lost') {
    const an_ = row('An');
    s.hlRows = ['An'];
    s.focus = 't1';
    t1('SELECT An', '100');
    if (myser) s.locks = [{ text: 'An: S · T1', tone: 'app' }];
    s.result = { text: 'T1 thấy 100, định rút 30', tone: 'app' };
    r.step({
      title: 'T1 (rút 30) đọc An: 100',
      note: (
        <>
          <p>
            Code ứng dụng kiểu rất phổ biến: đọc số dư lên app, tính <code>100 − 30 = 70</code>, rồi ghi <code>SET balance = 70</code>. Giữa
            lúc đọc và lúc ghi, giá trị trong database có thể đã đổi.
          </p>
          {myser && <p>InnoDB SERIALIZABLE: SELECT này lấy khoá S trên An.</p>}
        </>
      ),
      code: 'transfer:@bad',
      log: log.app('T1: An = 100 → sẽ ghi 70'),
    });

    s.focus = 't2';
    t2('SELECT An', '100');
    if (myser)
      s.locks = [
        { text: 'An: S · T1', tone: 'app' },
        { text: 'An: S · T2', tone: 'net' },
      ];
    s.result = { text: 'T2 cũng thấy 100, định nạp 50', tone: 'net' };
    r.step({
      title: 'T2 (nạp 50) cũng đọc An: 100',
      note: (
        <p>
          Cùng lúc, T2 nạp 50: đọc 100, sẽ ghi 150. Đúng ra kết quả cuối phải là <code>100 − 30 + 50 = 120</code>.{' '}
          {myser ? 'Khoá S chia sẻ được, nên T2 cũng lấy được khoá S. Giờ cả hai cùng giữ S trên An.' : 'Đọc không chặn đọc, cả hai cùng thấy 100.'}
        </p>
      ),
      code: sql('-- D2'),
      log: log.app('T2: An = 100 → sẽ ghi 150'),
    });

    s.focus = 't1';
    if (myser) {
      t1('UPDATE An = 70', '⏳ chờ khoá');
      s.t1s = 'wait';
      s.locks = [
        { text: 'An: S · T1', tone: 'app' },
        { text: 'An: S · T2', tone: 'net' },
        { text: 'T1 chờ X (T2 giữ S)', tone: 'danger' },
      ];
    } else {
      an_.pend = 70;
      an_.pendBy = 'T1';
      t1('UPDATE An = 70', 'dở');
      s.locks = [{ text: 'An: X · T1', tone: 'app' }];
    }
    r.step({
      title: myser ? 'T1 UPDATE: cần nâng S lên X, phải chờ T2 nhả S' : 'T1 ghi An = 70 (chưa commit)',
      note: myser ? (
        <p>
          Để ghi, T1 cần khoá X, mà X xung đột với khoá S của T2. T1 chờ. Chú ý: T1 vẫn giữ khoá S của nó trong lúc chờ.
        </p>
      ) : (
        <p>T1 ghi 70 và giữ khoá X trên An. Đây là giá trị T1 tự tính ở app, không phải một biểu thức trên dữ liệu hiện tại.</p>
      ),
      code: sql('balance = 70'),
      log: myser ? log.warn('T1: chờ X trên An') : log.os('T1: UPDATE An = 70, giữ X'),
    });

    s.focus = 't2';
    if (myser) {
      t2('UPDATE An = 150', '⏳ chờ khoá');
      s.t2s = 'wait';
      s.locks = [
        { text: 'An: S · T1, S · T2', tone: 'muted' },
        { text: 'T1 chờ T2 · T2 chờ T1', tone: 'danger' },
      ];
      s.result = { text: 'Vòng chờ: deadlock', tone: 'danger' };
      r.step({
        title: 'T2 UPDATE: cũng chờ T1 nhả S. Hai bên chờ nhau',
        note: (
          <p>
            T2 cần X, T1 đang giữ S. T1 chờ T2, T2 chờ T1: <b>deadlock</b>. Không ai tự thoát được. Xem bài{' '}
            <a href="#/lesson/db-deadlock">Deadlock trong database</a>.
          </p>
        ),
        code: sql('balance = 150'),
        log: log.warn('T2: chờ X trên An → vòng chờ'),
      });

      s.t2s = 'error';
      s.t2[s.t2.length - 1].res = 'ERROR 1213';
      s.t2[s.t2.length - 1].tone = 'danger';
      s.t1s = 'open';
      last1().res = 'xong';
      an_.pend = 70;
      an_.pendBy = 'T1';
      s.locks = [{ text: 'An: X · T1', tone: 'app' }];
      s.result = { text: 'T2 bị huỷ (1213), T1 ghi 70', tone: 'kernel' };
      r.step({
        title: 'InnoDB phát hiện deadlock, huỷ T2 (ERROR 1213)',
        note: (
          <p>
            Bộ phát hiện deadlock của InnoDB chạy ngay khi có người bắt đầu chờ. Nó chọn transaction "nhẹ" hơn (ít hàng đã sửa hơn) để huỷ; mô
            phỏng chọn T2. T2 nhận <code>ERROR 1213 (40001): Deadlock found when trying to get lock; try restarting transaction</code>, bị
            rollback toàn bộ và nhả khoá S. T1 lấy được X và ghi 70.
          </p>
        ),
        code: eng('dễ deadlock 1213'),
        log: log.warn('T2: ERROR 1213 deadlock → rollback'),
      });

      s.focus = 't1';
      an_.bal = 70;
      an_.pend = null;
      an_.pendBy = null;
      s.t1s = 'done';
      s.locks = [];
      t1('COMMIT', '✓', 'ok');
      r.step({
        title: 'T1 COMMIT: An = 70',
        note: <p>Việc rút 30 đã xong. Không cập nhật nào bị mất, nhưng T2 phải chạy lại.</p>,
        code: sql('T1> COMMIT;'),
        log: log.ok('T1: COMMIT, An = 70'),
      });

      s.focus = 't2';
      an_.bal = 120;
      s.t2s = 'done';
      t2('retry: đọc 70 → 120', '✓', 'ok');
      s.result = { text: 'An = 120 (đúng)', tone: 'ok' };
      r.step({
        title: 'T2 chạy lại từ đầu: đọc 70, ghi 120',
        note: (
          <p>
            Ứng dụng bắt lỗi 1213, mở transaction mới và làm lại: đọc 70, ghi 120. Kết quả đúng. Đây là lý do code chạy ở mức cao phải có vòng
            retry.
          </p>
        ),
        code: 'transfer:@retry',
        log: log.ok('T2 retry: An = 120'),
      });
    } else {
      t2('UPDATE An = 150', '⏳ chờ khoá');
      s.t2s = 'wait';
      s.locks = [
        { text: 'An: X · T1', tone: 'app' },
        { text: 'T2 chờ X trên An', tone: 'danger' },
      ];
      s.result = { text: 'T2 chờ T1', tone: 'kernel' };
      r.step({
        title: 'T2 ghi An = 150: phải chờ khoá X của T1',
        note: (
          <p>
            Ghi-ghi cùng hàng luôn phải xếp hàng, ở mọi mức cô lập. T2 đứng chờ T1 kết thúc. Chuyện gì xảy ra khi T1 commit mới là chỗ các mức
            cô lập khác nhau.
          </p>
        ),
        code: eng('ghi-ghi cùng hàng luôn phải chờ'),
        log: log.warn('T2: chờ khoá X (T1 giữ)'),
      });

      s.focus = 't1';
      an_.bal = 70;
      an_.pend = null;
      an_.pendBy = null;
      s.t1s = 'done';
      t1('COMMIT', '✓', 'ok');
      s.locks = [{ text: 'An: X → T2', tone: 'net' }];
      r.step({
        title: 'T1 COMMIT: An = 70, khoá chuyển cho T2',
        note: <p>An = 70 đã commit. Khoá X được nhả, T2 thức dậy và tiếp tục câu UPDATE của nó.</p>,
        code: sql('T1> COMMIT;'),
        log: log.ok('T1: COMMIT, An = 70'),
      });

      const err = en === 'pg' && (lv === 'rr' || lv === 'ser');
      s.focus = 't2';
      if (err) {
        s.t2s = 'error';
        s.t2[s.t2.length - 1].res = 'ERROR 40001';
        s.t2[s.t2.length - 1].tone = 'danger';
        s.locks = [];
        s.result = { text: 'T2: could not serialize access', tone: 'kernel' };
        r.step({
          title: 'PostgreSQL từ chối: ERROR 40001',
          note: (
            <>
              <p>
                T2 ở {LV} đang dùng snapshot cũ, trong đó An = 100. Hàng An đã bị T1 sửa và commit <i>sau</i> snapshot của T2. Ghi đè lên đó
                là mất cập nhật, nên PostgreSQL báo{' '}
                <code>ERROR: could not serialize access due to concurrent update</code> (SQLSTATE 40001).
              </p>
              <p>T2 phải ROLLBACK và chạy lại cả transaction (không phải chỉ câu UPDATE).</p>
            </>
          ),
          code: eng('ghi vào hàng bị sửa sau snapshot'),
          log: log.warn('T2: ERROR 40001 could not serialize access'),
        });
        an_.bal = 120;
        s.t2s = 'done';
        t2('retry: đọc 70 → 120', '✓', 'ok');
        s.result = { text: 'An = 120 (đúng)', tone: 'ok' };
        r.step({
          title: 'T2 chạy lại: đọc 70, ghi 120',
          note: <p>Transaction mới chụp snapshot mới, thấy 70, ghi 120. Kết quả đúng, đổi lại một lần retry.</p>,
          code: 'transfer:@retry',
          log: log.ok('T2 retry: An = 120'),
        });
      } else {
        an_.pend = 150;
        an_.pendBy = 'T2';
        s.t2s = 'open';
        s.t2[s.t2.length - 1].res = 'ghi 150';
        s.locks = [{ text: 'An: X · T2', tone: 'net' }];
        s.result = { text: 'T2 ghi đè 150 lên 70', tone: 'danger' };
        r.step({
          title: 'T2 ghi đè: An = 150',
          note: (
            <>
              <p>
                {en === 'pg'
                  ? 'PostgreSQL ở READ COMMITTED kiểm tra lại điều kiện WHERE trên bản mới nhất (An = 70), vẫn khớp, rồi áp dụng SET.'
                  : `InnoDB ${LV}: câu UPDATE luôn làm việc trên bản mới nhất đã commit (An = 70) và không có kiểm tra "bị sửa sau snapshot".`}{' '}
                Nhưng SET là hằng số 150 do app tính từ số 100 cũ. Kết quả: 70 bị ghi đè thành 150.
              </p>
              {en === 'mysql' && lv === 'rr' && (
                <p>Đây là khác biệt lớn với PostgreSQL: cùng tên REPEATABLE READ, PostgreSQL báo 40001 còn InnoDB lặng lẽ ghi đè.</p>
              )}
            </>
          ),
          code: sql('balance = 150'),
          log: log.warn('T2: UPDATE An = 150 (ghi đè)'),
        });
        an_.bal = 150;
        an_.pend = null;
        an_.pendBy = null;
        s.t2s = 'done';
        s.locks = [];
        t2('COMMIT', 'An=150', 'danger');
        s.result = { text: 'An = 150, đúng ra 120: mất 30', tone: 'danger' };
        r.step({
          title: 'T2 COMMIT: An = 150. Khoản rút 30 biến mất',
          note: (
            <p>
              Database không báo lỗi gì, cả hai transaction đều "thành công". Nhưng tiền đã rút 30 (T1 đã trả tiền mặt cho khách) mà số dư lại
              cộng thêm như chưa rút: <b>lost update</b>. Lỗi kiểu này chỉ lộ ra khi đối soát.
            </p>
          ),
          code: sql('An = 150 ?!'),
          log: log.warn('An = 150 (mong đợi 120)'),
        });
      }
    }
  }

  /* ---------- Kết luận ---------- */
  s.verdict = cell;
  s.focus = null;
  const verdictText =
    cell === 'bad'
      ? `${AN_NAME[an]} XẢY RA ở ${EN} ${LV_SHORT[lv]}`
      : cell === 'part'
        ? `${AN_NAME[an]} bị chặn một phần`
        : `${AN_NAME[an]} được chặn`;
  s.result = { text: verdictText, tone: cell === 'bad' ? 'danger' : cell === 'part' ? 'kernel' : 'ok' };
  const howBlocked: ReactNode =
    cell === 'bad' ? (
      <>
        Mức {LV} trên {EN} không bảo vệ khỏi hiện tượng này. Muốn chặn: tăng mức cô lập, hoặc dùng khoá tường minh / câu lệnh nguyên tử (xem
        bước tiếp theo).
      </>
    ) : cell === 'part' ? (
      <>Đọc thường được bảo vệ bằng snapshot, nhưng câu ghi trong InnoDB đọc bản mới nhất, nên phantom vẫn lọt qua ở đó.</>
    ) : myser ? (
      <>InnoDB chặn bằng <b>khoá</b>: người đến sau phải chờ, có lúc thành deadlock và phải retry.</>
    ) : en === 'pg' && an === 'lost' ? (
      <>PostgreSQL chặn bằng cách <b>báo lỗi 40001</b> cho transaction đến sau; ứng dụng retry.</>
    ) : (
      <>
        {en === 'pg' ? 'PostgreSQL' : 'InnoDB'} chặn bằng <b>snapshot MVCC</b>: người đọc không phải chờ, người ghi không bị chặn.
      </>
    );
  r.step({
    title: `Kết luận: ${verdictText}`,
    note: (
      <>
        <p>{howBlocked}</p>
        <p>
          Ô sáng trong ma trận bên phải là tổ hợp vừa chạy. So với chuẩn SQL ở cùng mức: chuẩn{' '}
          {MATRIX.std[lv][an] === 'ok' ? 'yêu cầu chặn' : 'cho phép xảy ra'} hiện tượng này.
        </p>
      </>
    ),
    log: cell === 'bad' ? log.warn(verdictText) : log.ok(verdictText),
  });

  /* ---------- Cách sửa ---------- */
  if (an === 'lost') {
    s.phase = 'Cách sửa';
    s.rows = INITIAL.map((x) => ({ ...x }));
    s.t1 = [{ text: 'BEGIN' }];
    s.t2 = [{ text: 'BEGIN' }];
    s.t1s = 'open';
    s.t2s = 'open';
    s.verdict = null;
    s.hlRows = ['An'];
    s.locks = [{ text: 'An: X · T1', tone: 'app' }];
    s.focus = 't1';
    t1('SELECT An FOR UPDATE', '100');
    s.result = { text: 'T1 khoá An ngay lúc đọc', tone: 'app' };
    const a = row('An');
    r.step({
      title: 'Cách sửa: SELECT … FOR UPDATE khoá hàng ngay lúc đọc',
      note: (
        <>
          <p>
            Chạy lại từ đầu (An = 100), lần này T1 đọc bằng <code>SELECT … FOR UPDATE</code>. Câu này đọc bản mới nhất đã commit và lấy luôn{' '}
            <b>khoá X</b>, giữ tới khi T1 kết thúc. Khoảng hở giữa "đọc" và "ghi" không còn.
          </p>
          <p className="muted">
            <code>FOR SHARE</code> (MySQL cũ: <code>LOCK IN SHARE MODE</code>) lấy khoá S: chặn người khác sửa nhưng cho họ cùng đọc khoá S. Đọc
            để sửa thì dùng FOR UPDATE; dùng FOR SHARE rồi UPDATE sẽ dẫn tới deadlock như InnoDB SERIALIZABLE ở trên.
          </p>
        </>
      ),
      code: 'transfer:@lock',
      log: log.os('T1: SELECT … FOR UPDATE → khoá X An'),
    });

    s.focus = 't2';
    t2('SELECT An FOR UPDATE', '⏳ chờ');
    s.t2s = 'wait';
    s.locks = [
      { text: 'An: X · T1', tone: 'app' },
      { text: 'T2 chờ X trên An', tone: 'danger' },
    ];
    s.result = { text: 'T2 phải chờ ngay từ lúc đọc', tone: 'kernel' };
    r.step({
      title: 'T2 cũng SELECT … FOR UPDATE: phải chờ từ lúc đọc',
      note: <p>T2 không đọc được 100 cũ nữa: nó bị chặn ngay ở câu đọc. Hai luồng đọc-sửa-ghi bị ép chạy nối tiếp nhau trên hàng An.</p>,
      code: sql('FOR UPDATE; -- chờ'),
      log: log.warn('T2: chờ khoá X'),
    });

    s.focus = 't1';
    a.bal = 70;
    t1('UPDATE An = 70', '✓');
    t1('COMMIT', '✓', 'ok');
    s.t1s = 'done';
    const pgSnap = en === 'pg' && (lv === 'rr' || lv === 'ser');
    s.locks = pgSnap ? [] : [{ text: 'An: X · T2', tone: 'net' }];
    if (pgSnap) {
      s.t2s = 'error';
      s.t2[s.t2.length - 1].res = 'ERROR 40001';
      s.t2[s.t2.length - 1].tone = 'danger';
      s.result = { text: 'T2: 40001, cần retry', tone: 'kernel' };
    } else {
      s.t2s = 'open';
      s.t2[s.t2.length - 1].res = '70';
      s.t2[s.t2.length - 1].tone = 'ok';
      s.result = { text: 'T2 nhận An = 70 (mới nhất)', tone: 'ok' };
    }
    r.step({
      title: pgSnap ? 'T1 ghi 70, COMMIT. T2 ở RR/SER nhận 40001' : 'T1 ghi 70, COMMIT. T2 nhận khoá và đọc 70',
      note: pgSnap ? (
        <p>
          Ở REPEATABLE READ/SERIALIZABLE, PostgreSQL thấy hàng An đã bị sửa sau snapshot của T2 nên FOR UPDATE cũng báo 40001. FOR UPDATE ở mức
          này không thay được vòng retry; nó chỉ hữu ích để chặn sớm. Ở READ COMMITTED, T2 sẽ nhận 70 và chạy tiếp.
        </p>
      ) : (
        <p>
          T1 xong, khoá chuyển cho T2. Locking read luôn đọc <b>bản mới nhất đã commit</b>, nên T2 nhận 70 chứ không phải 100.
          {en === 'mysql' && lv === 'rr'
            ? ' (Ở InnoDB RR, đây chính là lý do FOR UPDATE sửa được lost update: nó bỏ qua snapshot.)'
            : ''}
        </p>
      ),
      code: sql('T1> COMMIT;'),
      log: pgSnap ? log.warn('T2: ERROR 40001') : log.ok('T2: An = 70'),
    });

    s.focus = 't2';
    a.bal = 120;
    if (pgSnap) t2('retry FOR UPDATE → 70', '120', 'ok');
    else t2('UPDATE An = 120', '✓', 'ok');
    t2('COMMIT', '✓', 'ok');
    s.t2s = 'done';
    s.locks = [];
    s.result = { text: 'An = 120 (đúng)', tone: 'ok' };
    r.step({
      title: 'T2 ghi 120. Đúng kết quả',
      note: (
        <>
          <p>
            100 − 30 + 50 = 120. Cách còn gọn hơn: không đọc lên app nữa, để database tự tính trong một câu nguyên tử{' '}
            <code>UPDATE accounts SET balance = balance - 30 WHERE name = 'An' AND balance &gt;= 30</code>. Câu này đúng ở mọi mức cô lập và mọi
            engine, vì phép đọc và ghi nằm trong cùng một câu lệnh trên bản mới nhất.
          </p>
          <p className="muted">
            Cách thứ ba: optimistic locking với cột <code>version</code>: <code>UPDATE … SET balance = 150, version = 8 WHERE id = … AND version = 7</code>
            , 0 hàng bị ảnh hưởng nghĩa là có người sửa trước, đọc lại rồi thử lại. Hợp với luồng có "người dùng sửa form" kéo dài nhiều giây.
          </p>
        </>
      ),
      code: 'transfer:@atomic',
      log: log.ok('An = 120'),
    });
  } else {
    s.phase = 'Cách xử lý';
    const fix: Record<Exclude<Anom, 'lost'>, ReactNode> = {
      dirty: (
        <p>
          Dirty read gần như chỉ còn ở MySQL READ UNCOMMITTED (và SQL Server với <code>NOLOCK</code>). Cách xử lý đơn giản: <b>đừng dùng RU</b>{' '}
          cho logic nghiệp vụ. Một số người dùng RU cho báo cáo "đọc nhanh không chờ khoá", nhưng với MVCC thì READ COMMITTED đã không chờ khoá
          rồi, nên RU hầu như không còn lợi ích.
        </p>
      ),
      nonrepeat: (
        <>
          <p>
            Nếu transaction đọc cùng dữ liệu nhiều lần và cần nhất quán (báo cáo, export, tính tổng nhiều bước): dùng{' '}
            <code>REPEATABLE READ</code> (PostgreSQL: thêm <code>READ ONLY</code>; có thể thêm <code>DEFERRABLE</code> ở SERIALIZABLE để không bao
            giờ bị huỷ).
          </p>
          <p>
            Nếu đọc để rồi <b>sửa dựa trên giá trị đó</b>: dùng <code>SELECT … FOR UPDATE</code> ở READ COMMITTED, khoá hàng ngay lúc đọc.
          </p>
        </>
      ),
      phantom: (
        <>
          <p>
            Phantom nguy hiểm khi bạn kiểm tra "chưa có hàng nào thoả X" rồi chèn dựa trên đó (đặt phòng trùng giờ, username trùng). Hai
            transaction cùng kiểm tra, cùng thấy trống, cùng chèn.
          </p>
          <ul>
            <li>
              Tốt nhất: để <b>ràng buộc</b> làm việc: <code>UNIQUE</code>, hoặc exclusion constraint trong PostgreSQL (
              <code>EXCLUDE USING gist</code> cho khoảng thời gian chồng nhau).
            </li>
            <li>
              Dùng <code>SERIALIZABLE</code> + retry (PostgreSQL SSI phát hiện được mẫu "đọc tập, chèn vào tập").
            </li>
            <li>
              InnoDB: <code>SELECT … FOR UPDATE</code> với điều kiện có index sẽ lấy gap lock, chặn INSERT vào khoảng đó.
            </li>
          </ul>
        </>
      ),
    };
    r.step({
      title: 'Khi cần chặn hiện tượng này thì làm gì',
      note: fix[an],
      code: an === 'dirty' ? eng('SELECT đọc bản mới nhất') : an === 'nonrepeat' ? 'transfer:@lock' : eng('UPDATE/DELETE/FOR UPDATE'),
      log: log.app('cách xử lý'),
    });
  }

  if (an !== 'lost') {
    r.step({
      title: `Cùng kịch bản, bốn mức cô lập trên ${EN}`,
      note: (
        <>
          <p>Nếu chạy lại đúng kịch bản này với từng mức trên {EN}:</p>
          <ul>
            {LEVELS.map((l) => {
              const c = MATRIX[en][l][an];
              return (
                <li key={l}>
                  <b>{LV_NAME[l]}</b>: {c === 'bad' ? 'xảy ra' : c === 'part' ? 'chặn một phần' : 'được chặn'}
                  {l === lv ? ' (đang xem)' : ''}
                  {en === 'mysql' && l === 'ser' && c === 'ok' ? ', bằng khoá S: người ghi phải chờ' : ''}
                  {en === 'pg' && l === 'ru' ? ', vì PostgreSQL chạy RU như RC' : ''}
                </li>
              );
            })}
          </ul>
          <p className="muted">Đổi "Mức cô lập" trong Inputs để chạy từng trường hợp.</p>
        </>
      ),
      code: eng(en === 'pg' ? 'PostgreSQL (MVCC' : 'MySQL InnoDB (MVCC'),
      log: log.app(LEVELS.map((l) => `${LV_SHORT[l]}:${MATRIX[en][l][an]}`).join(' ')),
    });
  }

  s.verdict = cell;
  s.focus = null;
  r.step({
    title: `Ma trận mức ${LV_SHORT[lv]}: chuẩn SQL so với PostgreSQL và MySQL`,
    note: (
      <>
        <p>
          Chuẩn SQL định nghĩa các mức bằng cách liệt kê hiện tượng <b>bị cấm</b>: RC cấm dirty read, RR cấm thêm non-repeatable read,
          SERIALIZABLE cấm thêm phantom. Engine được phép chặn nhiều hơn mức tối thiểu.
        </p>
        <ul>
          <li>PostgreSQL: RU = RC; RR dùng snapshot nên chặn cả phantom và báo 40001 khi có lost update.</li>
          <li>InnoDB: RU đọc bẩn thật; RR chặn phantom cho đọc thường nhưng không chặn lost update; SERIALIZABLE dựa trên khoá S.</li>
          <li>
            Chưa có trong bảng: <a href="#/lesson/write-skew">write skew</a>. RR của PostgreSQL vẫn để lọt, chỉ SERIALIZABLE chặn được.
          </li>
        </ul>
        <p className="muted">Đổi Inputs sang mức khác để xem cột tương ứng; bảng đầy đủ 4 mức nằm ở tab Giải thích.</p>
      </>
    ),
    code: eng(en === 'pg' ? 'PostgreSQL (MVCC' : 'MySQL InnoDB (MVCC'),
    log: log.app(`matrix ${LV_SHORT[lv]}`),
  });

  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Mức cô lập trả lời câu hỏi "transaction này nhìn thấy bao nhiêu việc của transaction khác". Dirty read: thấy việc chưa xong.
          Non-repeatable read: một hàng đổi giữa hai lần đọc. Phantom: tập hàng thoả điều kiện thay đổi. Lost update: hai luồng đọc-sửa-ghi
          đè lên nhau.
        </p>
        <p>
          Cùng tên mức nhưng PostgreSQL và MySQL hành xử khác nhau, nhất là ở REPEATABLE READ. Thử đổi <b>engine</b>, <b>mức</b> và{' '}
          <b>hiện tượng</b> trong Inputs. Gợi ý: lost update với MySQL RR rồi PostgreSQL RR; phantom với MySQL RR; mọi thứ ở MySQL SERIALIZABLE.
        </p>
      </>
    ),
    log: log.ok('xong'),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TX_SUB: Record<TxState, string> = {
  idle: 'chưa bắt đầu',
  open: 'đang chạy',
  wait: '⏳ đang chờ khoá',
  done: 'đã kết thúc',
  error: 'lỗi → rollback',
};

function Lane({ x, y, w, h, title, sub, tone, stmts, active }: { x: number; y: number; w: number; h: number; title: string; sub: string; tone: Tone; stmts: Stmt[]; active: boolean }) {
  return (
    <>
      <Box x={x} y={y} w={w} h={h} title={title} sub={sub} tone={tone} active={active} />
      <Html x={x + 10} y={y + 48} w={w - 20} h={h - 54}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>
          {stmts.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 14 }}>(chưa chạy)</div>
          ) : (
            stmts.map((st0, i) => {
              const committed = stmts.some((x, j) => j > i && x.text === 'COMMIT');
              const st = committed && st0.res === 'dở' ? { ...st0, res: 'đã ghi' } : st0;
              return (
              <div
                key={i}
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
                className={`tone-${tone}`}
              >
                <span style={{ whiteSpace: 'nowrap' }}>{st.text}</span>
                {st.res && <span style={{ whiteSpace: 'nowrap', color: st.tone ? `var(--c-${st.tone})` : 'var(--muted)' }}>→ {st.res}</span>}
              </div>
              );
            })
          )}
        </div>
      </Html>
    </>
  );
}

const LANE_T: Record<Anom, [string, string]> = {
  dirty: ['T1 · kiểm tra số dư', 'T2 · trừ tiền (sẽ huỷ)'],
  nonrepeat: ['T1 · báo cáo', 'T2 · chỉnh số dư'],
  phantom: ['T1 · thống kê', 'T2 · mở tài khoản'],
  lost: ['T1 · rút 30', 'T2 · nạp 50'],
};

const CELL_STYLE: Record<Cell, { t: string; c: string }> = {
  ok: { t: 'chặn', c: 'var(--c-ok)' },
  bad: { t: 'có', c: 'var(--c-danger)' },
  part: { t: 'một phần', c: 'var(--c-kernel)' },
};

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const en = parseEngine(inputs.engine);
  const lv = parseLevel(inputs.level);
  const an = parseAnom(inputs.anomaly);
  const [l1, l2] = LANE_T[an];
  const cols: ('std' | Engine)[] = ['std', 'pg', 'mysql'];
  const colName = { std: 'Chuẩn', pg: 'PG', mysql: 'MySQL' };

  return (
    <Stage label="Mô phỏng mức cô lập">
      <Label x={20} y={30} size={17} weight={700}>
        {AN_NAME[an]} · {ENG_NAME[en]} · {LV_NAME[lv]}
      </Label>
      <Pill x={940 - (s.phase.length * 6.7 + 14)} y={14} text={s.phase} tone={s.phase === 'Kịch bản' ? 'dns' : s.phase === 'Chuẩn bị' ? 'muted' : 'ok'} />

      <Lane x={20} y={48} w={330} h={200} title={l1} sub={`${LV_SHORT[lv]} · ${TX_SUB[s.t1s]}`} tone="app" stmts={s.t1} active={s.focus === 't1'} />
      <Lane x={20} y={262} w={330} h={180} title={l2} sub={`${LV_SHORT[lv]} · ${TX_SUB[s.t2s]}`} tone="net" stmts={s.t2} active={s.focus === 't2'} />

      {s.result && (
        <Html x={20} y={456} w={330} h={74}>
          <div
            className={`minitable tone-${s.result.tone}`}
            style={{ padding: '8px 10px', fontSize: 18, fontWeight: 700, textAlign: 'center', height: '100%', boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          >
            {s.result.text}
          </div>
        </Html>
      )}

      {/* Bảng accounts */}
      <Html x={370} y={48} w={270} h={200}>
        <MiniTable
          title="accounts"
          tone="hw"
          head={['name', 'đã commit', 'chưa commit']}
          rows={s.rows.map((r) => [
            r.name,
            r.ins ? <span style={{ color: 'var(--muted)' }}>(chưa có)</span> : r.bal,
            r.pend !== null ? (
              <b style={{ color: r.pendBy === 'T1' ? 'var(--c-app)' : 'var(--c-net)' }}>
                {r.pend} · {r.pendBy}
              </b>
            ) : (
              ''
            ),
          ])}
          highlight={s.hlRows.map((n) => s.rows.findIndex((r) => r.name === n)).filter((i) => i >= 0)}
        />
      </Html>

      {/* Khoá */}
      <Box x={370} y={262} w={270} h={268} title="Khoá đang giữ / đang chờ" sub="X = ghi · S = chia sẻ" tone="kernel" />
      <Html x={382} y={312} w={246} h={210}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 12.5, lineHeight: '24px' }}>
          {s.locks.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 14 }}>(không có khoá nào)</div>
          ) : (
            s.locks.map((l, i) => (
              <div key={i} style={{ color: `var(--c-${l.tone})`, fontWeight: l.tone === 'danger' ? 700 : 500 }}>
                {l.tone === 'danger' ? '⏳ ' : '🔒 '}
                {l.text}
              </div>
            ))
          )}
          <div style={{ marginTop: 10, fontFamily: 'var(--hand)', fontSize: 13.5, color: 'var(--muted)', lineHeight: 1.35 }}>
            {en === 'pg'
              ? 'PostgreSQL: SELECT thường không lấy khoá hàng, ở mọi mức.'
              : lv === 'ser'
                ? 'InnoDB SERIALIZABLE: SELECT thường lấy khoá S.'
                : 'InnoDB: SELECT thường không khoá; FOR UPDATE/UPDATE thì có.'}
          </div>
        </div>
      </Html>

      {/* Ma trận */}
      <Html x={660} y={48} w={280} h={230}>
        <div className="minitable tone-dns" style={{ padding: '6px 10px' }}>
          <div style={{ fontSize: 15, marginBottom: 4 }}>
            Mức {LV_SHORT[lv]}: hiện tượng có xảy ra?
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr>
                <th style={{ textAlign: 'left' }}></th>
                {cols.map((c) => (
                  <th
                    key={c}
                    style={{
                      textAlign: 'center',
                      color: c === en ? 'var(--c-dns)' : undefined,
                      textDecoration: c === en ? 'underline' : undefined,
                    }}
                  >
                    {colName[c]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ANOMS.map((a) => (
                <tr key={a} style={{ background: a === an ? 'color-mix(in srgb, var(--c-dns) 14%, transparent)' : undefined }}>
                  <td style={{ padding: '4px 2px', fontWeight: a === an ? 700 : 400, whiteSpace: 'nowrap' }}>
                    {AN_NAME[a].replace(' read', '').replace('Non-repeatable', 'Non-repeat.')}
                  </td>
                  {cols.map((c) => {
                    const v = MATRIX[c][lv][a];
                    const hit = a === an && c === en && s.verdict !== null;
                    return (
                      <td
                        key={c}
                        style={{
                          textAlign: 'center',
                          color: CELL_STYLE[v].c,
                          fontWeight: hit ? 800 : 600,
                          outline: hit ? `2px solid ${CELL_STYLE[v].c}` : undefined,
                          borderRadius: 4,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {CELL_STYLE[v].t}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 4 }}>"có" = có thể xảy ra · "chặn" = mức này ngăn được</div>
        </div>
      </Html>

      <Html x={660} y={292} w={280} h={238}>
        <div className="minitable tone-muted" style={{ padding: '8px 12px', fontSize: 13.5, lineHeight: 1.4 }}>
          <div style={{ fontSize: 15, marginBottom: 4 }}>{ENG_NAME[en]} làm gì ở {LV_SHORT[lv]}</div>
          {ENGINE_NOTE[en][lv]}
        </div>
      </Html>
    </Stage>
  );
}

const ENGINE_NOTE: Record<Engine, Record<Level, ReactNode>> = {
  pg: {
    ru: (
      <>
        Không có RU thật: chạy <b>như READ COMMITTED</b>. Mỗi câu lệnh chụp snapshot mới, chỉ thấy dữ liệu đã commit.
      </>
    ),
    rc: (
      <>
        Mặc định của PostgreSQL. <b>Snapshot mới cho mỗi câu lệnh.</b> UPDATE gặp hàng đang bị khoá thì chờ, rồi làm trên bản mới nhất.
      </>
    ),
    rr: (
      <>
        <b>Một snapshot cho cả transaction</b> (snapshot isolation). Ghi đè hàng bị sửa sau snapshot → <code>40001</code>, phải retry. Vẫn có
        write skew.
      </>
    ),
    ser: (
      <>
        Như RR + <b>SSI</b>: theo dõi phụ thuộc đọc-ghi giữa các transaction, phát hiện vòng nguy hiểm thì huỷ một bên bằng <code>40001</code>.
        Không khoá chặn người đọc.
      </>
    ),
  },
  mysql: {
    ru: (
      <>
        SELECT đọc <b>bản mới nhất</b> trong trang dữ liệu, kể cả bản chưa commit. Hầu như không có lý do dùng.
      </>
    ),
    rc: (
      <>
        Snapshot mới cho mỗi câu đọc. Locking read chỉ khoá hàng, <b>không gap lock</b> (trừ kiểm tra FK/unique).
      </>
    ),
    rr: (
      <>
        Mặc định của InnoDB. Đọc thường dùng snapshot từ lần đọc đầu. UPDATE/DELETE/FOR UPDATE đọc <b>bản mới nhất</b> + next-key lock, không có
        lỗi kiểu 40001.
      </>
    ),
    ser: (
      <>
        SELECT thường thành <code>SELECT … FOR SHARE</code> (khi autocommit tắt): khoá S + gap lock. An toàn bằng cách <b>bắt chờ</b>; dễ
        deadlock (1213).
      </>
    ),
  },
};

/* ---------------- Giải thích ---------------- */

function MatrixRow({ lv }: { lv: Level }) {
  const fmt = (c: Cell) => (c === 'ok' ? '✓' : c === 'bad' ? '✗' : '~');
  return (
    <tr>
      <td>{LV_NAME[lv]}</td>
      {ANOMS.map((a) => (
        <td key={a}>
          {fmt(MATRIX.std[lv][a])} / {fmt(MATRIX.pg[lv][a])} / {fmt(MATRIX.mysql[lv][a])}
        </td>
      ))}
    </tr>
  );
}

function Explain() {
  return (
    <>
      <h2>Vì sao cần mức cô lập?</h2>
      <p>
        Chữ I trong ACID là Isolation: lý tưởng nhất, các transaction chạy đồng thời cho ra kết quả như thể chúng chạy lần lượt từng cái một.
        Đảm bảo điều đó tốn kém (phải khoá nhiều, hoặc huỷ và retry nhiều), nên database cho bạn chọn <b>mức cô lập</b>: chấp nhận một số hiện
        tượng bất thường để đổi lấy hiệu năng. Muốn chọn đúng, phải biết rõ mỗi mức cho phép hiện tượng nào, và <i>engine của bạn thực sự</i>{' '}
        làm gì, vì tên mức giống nhau giữa các database nhưng hành vi thì không.
      </p>

      <h2>Bốn hiện tượng</h2>
      <table>
        <thead>
          <tr>
            <th>Hiện tượng</th>
            <th>Chuyện gì xảy ra</th>
            <th>Ví dụ thực tế</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Dirty read</td>
            <td>Đọc được thay đổi chưa commit của transaction khác (có thể bị rollback)</td>
            <td>Hiển thị đơn "đã thanh toán" trong khi giao dịch thanh toán sau đó bị huỷ</td>
          </tr>
          <tr>
            <td>Non-repeatable read</td>
            <td>Đọc cùng một hàng hai lần trong một transaction, ra hai giá trị khác nhau</td>
            <td>Báo cáo cuối ngày: tổng từng phòng ban không khớp tổng công ty</td>
          </tr>
          <tr>
            <td>Phantom read</td>
            <td>Chạy cùng điều kiện WHERE hai lần, tập hàng trả về khác nhau (có hàng mới chen vào/bị xoá)</td>
            <td>Kiểm tra "phòng 101 trống lúc 9h" rồi đặt, trong khi người khác vừa đặt xong</td>
          </tr>
          <tr>
            <td>Lost update</td>
            <td>Hai transaction đọc cùng giá trị, cùng tính, ghi sau đè mất ghi trước</td>
            <td>Hai lần cộng điểm thưởng đồng thời, chỉ một lần được ghi nhận</td>
          </tr>
        </tbody>
      </table>
      <p>
        Ngoài ra còn <b>write skew</b> (hai transaction đọc cùng tập, mỗi bên sửa một hàng <i>khác nhau</i>, cùng phá một bất biến chung), xem
        bài <a href="#/lesson/write-skew">Write skew</a>. Đây là hiện tượng mà snapshot isolation (RR của PostgreSQL) không chặn được.
      </p>

      <h2>Ma trận đầy đủ</h2>
      <p>
        Mỗi ô ghi <b>chuẩn SQL / PostgreSQL / MySQL InnoDB</b>. ✓ = chặn được, ✗ = có thể xảy ra, ~ = chặn một phần.
      </p>
      <table>
        <thead>
          <tr>
            <th>Mức</th>
            <th>Dirty read</th>
            <th>Non-repeatable</th>
            <th>Phantom</th>
            <th>Lost update</th>
          </tr>
        </thead>
        <tbody>
          {LEVELS.map((l) => (
            <MatrixRow key={l} lv={l} />
          ))}
        </tbody>
      </table>
      <ul>
        <li>
          Chuẩn SQL không nêu tên lost update; cột "chuẩn" theo cách hiểu kinh điển với hệ thống khoá (bài báo "A Critique of ANSI SQL Isolation
          Levels", 1995): RR giữ khoá đọc tới cuối transaction nên chặn được.
        </li>
        <li>PostgreSQL READ UNCOMMITTED được chấp nhận về cú pháp nhưng chạy như READ COMMITTED.</li>
        <li>
          PostgreSQL REPEATABLE READ thực chất là <b>snapshot isolation</b>: chặn phantom khi đọc, chặn lost update bằng lỗi 40001, nhưng không
          chặn write skew.
        </li>
        <li>
          InnoDB REPEATABLE READ: đọc thường không thấy phantom (snapshot), locking read dùng next-key lock nên cũng chặn chèn vào khoảng đã khoá,
          nhưng trộn đọc thường với UPDATE thì "thấy" hàng mới. Lost update qua mẫu SELECT-rồi-UPDATE <b>không</b> bị phát hiện.
        </li>
        <li>InnoDB SERIALIZABLE: biến SELECT thường thành FOR SHARE. Đúng, nhưng ghi phải chờ đọc, nhiều deadlock.</li>
      </ul>

      <h2>Hai cách hiện thực: khoá và snapshot</h2>
      <ul>
        <li>
          <b>Dựa trên khoá (2PL)</b>: đọc lấy khoá S, ghi lấy khoá X, giữ tới cuối transaction. Người đến sau phải chờ. Chặn phantom bằng khoá cả
          "khe" (gap/predicate lock). Đây là cách khoá ở SERIALIZABLE của InnoDB/SQL Server. SQL Server READ COMMITTED dùng khoá đọc ngắn hơn
          khi không bật READ_COMMITTED_SNAPSHOT; cấu hình snapshot thay đổi hành vi đọc, nên không gán cùng quy tắc giữ khoá cho mọi mức.
        </li>
        <li>
          <b>Dựa trên snapshot (MVCC)</b>: mỗi transaction đọc một bức ảnh dữ liệu đã commit. Đọc không chặn ghi. Xung đột chỉ được phát hiện lúc
          ghi (40001) hoặc lúc commit (SSI). Xem bài <a href="#/lesson/mvcc">MVCC</a>.
        </li>
      </ul>
      <p>
        Ghi-ghi trên cùng một hàng thì ở <b>mọi mức</b> đều phải chờ khoá X. Không mức nào cho hai transaction cùng sửa một hàng một lúc (không
        có "dirty write").
      </p>

      <h2>SELECT … FOR UPDATE và các cách chống lost update</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Khi nào dùng</th>
            <th>Lưu ý</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>UPDATE … SET x = x + 1</code>
            </td>
            <td>Phép tính đơn giản, làm được trong SQL</td>
            <td>Đúng ở mọi mức. Thêm điều kiện vào WHERE (<code>AND balance &gt;= 30</code>) và kiểm tra số hàng bị ảnh hưởng</td>
          </tr>
          <tr>
            <td>
              <code>SELECT … FOR UPDATE</code>
            </td>
            <td>Logic phức tạp ở app giữa đọc và ghi, transaction ngắn</td>
            <td>Khoá nhiều hàng thì khoá theo thứ tự cố định (ORDER BY id) để tránh deadlock</td>
          </tr>
          <tr>
            <td>Optimistic (cột version)</td>
            <td>Khoảng thời gian dài giữa đọc và ghi (người dùng sửa form)</td>
            <td>Ghi 0 hàng = xung đột → báo người dùng hoặc thử lại</td>
          </tr>
          <tr>
            <td>REPEATABLE READ / SERIALIZABLE (PostgreSQL)</td>
            <td>Không muốn rải khoá khắp code</td>
            <td>Bắt buộc có vòng retry cho 40001</td>
          </tr>
        </tbody>
      </table>
      <p>
        Biến thể: <code>FOR UPDATE NOWAIT</code> (báo lỗi ngay nếu hàng đang bị khoá), <code>FOR UPDATE SKIP LOCKED</code> (bỏ qua hàng đang bị
        khoá, dùng cho hàng đợi công việc: nhiều worker cùng lấy job mà không giẫm chân nhau). PostgreSQL còn có <code>FOR NO KEY UPDATE</code>{' '}
        (khoá nhẹ hơn, không chặn INSERT ở bảng con có FK trỏ tới).
      </p>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Đừng tin tên mức, hãy tin hành vi.</b> Code viết cho MySQL RR (không có 40001, dựa vào gap lock) chuyển sang PostgreSQL RR sẽ gặp
          lỗi serialization; code viết cho PostgreSQL RR chuyển sang MySQL có thể mất cập nhật lặng lẽ. Khi migrate engine, rà lại mọi luồng
          đọc-rồi-ghi.
        </li>
        <li>
          <b>Mức cao hơn = cần retry.</b> PostgreSQL RR/SERIALIZABLE trả 40001, InnoDB trả 1213 (deadlock). Retry phải bao <i>cả transaction</i>{' '}
          (đọc lại dữ liệu), có giới hạn số lần và backoff có jitter (bài <a href="#/lesson/retry-backoff">Retry &amp; backoff</a>). Đừng retry
          khi transaction đã gây hiệu ứng ra ngoài (gửi email, gọi API thanh toán): dùng <a href="#/lesson/transactional-outbox">outbox</a>.
        </li>
        <li>
          <b>Chọn mức theo từng transaction</b>, không đổi mặc định toàn DB. Phần lớn API chạy READ COMMITTED + câu lệnh nguyên tử + ràng buộc;
          vài luồng nhạy cảm (chuyển tiền, đặt chỗ) dùng FOR UPDATE hoặc SERIALIZABLE.
        </li>
        <li>
          <b>Ràng buộc là tuyến phòng thủ cuối.</b> UNIQUE, CHECK (<code>balance &gt;= 0</code>), FK, exclusion constraint đúng ở mọi mức cô lập
          và mọi đường ghi (kể cả script tay). Logic kiểm tra ở app thì không.
        </li>
        <li>
          <b>SERIALIZABLE của PostgreSQL rẻ hơn bạn nghĩ</b> với transaction ngắn: không khoá chặn người đọc, chỉ theo dõi phụ thuộc. Chi phí là
          tỉ lệ huỷ khi tải cao; giữ transaction ngắn và có index để predicate lock không phình thành khoá cả trang/bảng.
        </li>
        <li>
          <b>Replica đọc</b> cũng là một dạng "đọc cũ": đọc từ replica ngay sau khi ghi vào primary có thể không thấy dữ liệu của chính mình,
          bất kể mức cô lập (bài <a href="#/lesson/replication">Replication</a>).
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Đọc lên app, cộng trừ, ghi lại</b> ở READ COMMITTED (hoặc MySQL RR). Đây là nguồn lost update số một: counter, tồn kho, số dư, điểm
          thưởng.
        </li>
        <li>
          <b>Kiểm tra rồi chèn</b> ("SELECT xem email đã có chưa, chưa thì INSERT") mà không có UNIQUE. Hai request đồng thời tạo hai user cùng
          email.
        </li>
        <li>
          <b>Nghĩ ORM/transaction decorator là đủ.</b> <code>@Transactional</code> chỉ mở transaction ở mức mặc định; nó không tự thêm FOR UPDATE.
        </li>
        <li>
          <b>Bật SERIALIZABLE mà không retry.</b> Người dùng thấy lỗi 500 ngẫu nhiên khi tải cao.
        </li>
        <li>
          <b>Giữ transaction mở trong lúc gọi API ngoài</b> với FOR UPDATE: khoá bị giữ hàng giây, mọi request khác cùng hàng xếp hàng, pool kết
          nối cạn (bài <a href="#/lesson/connection-pool">Connection pool</a>).
        </li>
        <li>
          <b>Đặt mức sai chỗ.</b> MySQL: <code>SET TRANSACTION …</code> sau <code>START TRANSACTION</code> không có tác dụng cho transaction đang
          chạy. PostgreSQL: đặt sau câu SELECT đầu tiên sẽ lỗi.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>
          <b>Repeatable Read có chặn được write skew không?</b> Không, ở PostgreSQL (snapshot isolation) hai transaction đọc cùng snapshot và sửa
          hai hàng khác nhau, không ai ghi đè ai nên không có lỗi. Cần SERIALIZABLE, hoặc khoá tường minh các hàng được đọc (FOR UPDATE), hoặc
          ràng buộc.
        </li>
        <li>
          <b>Phantom read khác non-repeatable read thế nào?</b> Non-repeatable: một hàng đã đọc đổi giá trị. Phantom: tập hàng thoả điều kiện
          thay đổi do INSERT/DELETE. Khoá hàng chặn được cái đầu, không chặn được cái sau (cần khoá khoảng/predicate).
        </li>
        <li>
          <b>Hai request cùng trừ tồn kho, làm sao không bán quá số lượng?</b>{' '}
          <code>UPDATE products SET stock = stock - 1 WHERE id = ? AND stock &gt; 0</code> và kiểm tra số hàng bị ảnh hưởng; hoặc FOR UPDATE;
          cộng thêm <code>CHECK (stock &gt;= 0)</code>.
        </li>
        <li>
          <b>Vì sao PostgreSQL không có READ UNCOMMITTED thật?</b> MVCC luôn có sẵn phiên bản đã commit để đọc, đọc bản chưa commit không nhanh
          hơn, và chuẩn cho phép chặn chặt hơn mức tối thiểu.
        </li>
        <li>
          <b>MySQL RR và PostgreSQL RR khác nhau thế nào?</b> PostgreSQL báo 40001 khi ghi đè hàng đã bị sửa sau snapshot; InnoDB ghi lên bản
          mới nhất và dùng next-key lock cho locking read. Cùng code SELECT-rồi-UPDATE: PostgreSQL lỗi, MySQL mất cập nhật.
        </li>
        <li>
          <b>Khi nào dùng SKIP LOCKED?</b> Hàng đợi job trong bảng: nhiều worker <code>SELECT … FOR UPDATE SKIP LOCKED LIMIT 10</code>, mỗi
          worker lấy một nhóm job khác nhau mà không chờ nhau.
        </li>
      </ol>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`-- PostgreSQL: mở 2 cửa sổ psql
SHOW default_transaction_isolation;            -- read committed
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT balance FROM accounts WHERE name = 'An';
-- (cửa sổ 2: UPDATE accounts SET balance = 30 WHERE name='An'; COMMIT)
UPDATE accounts SET balance = 70 WHERE name = 'An';
-- ERROR:  could not serialize access due to concurrent update

-- Ai đang chờ khoá của ai
SELECT pid, pg_blocking_pids(pid) AS blocked_by, state, left(query, 60)
FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0;

-- Đếm lỗi serialization / deadlock theo database
SELECT datname, conflicts, deadlocks FROM pg_stat_database;

-- MySQL
SELECT @@transaction_isolation;                -- REPEATABLE-READ
SET SESSION transaction_isolation = 'READ-COMMITTED';
SELECT * FROM performance_schema.data_locks;   -- khoá hàng, gap lock (LOCK_MODE: X,GAP ...)
SELECT * FROM performance_schema.data_lock_waits;
SHOW ENGINE INNODB STATUS\\G                    -- LATEST DETECTED DEADLOCK`}</code>
      </pre>
      <p className="muted">
        Đơn giản hoá trong mô phỏng: hai transaction luôn cùng một mức; khoá của PostgreSQL chỉ vẽ ở mức hàng; lựa chọn nạn nhân deadlock của
        InnoDB được cố định là T2. Bảng chỉ có 3–4 hàng và không có index trên <code>balance</code>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'isolation-levels',
  section: 'db',
  order: 515,
  level: 'Junior',
  title: 'Các mức cô lập & hiện tượng đọc bất thường',
  short: 'Isolation levels',
  summary: 'Dirty read, non-repeatable read, phantom read, lost update: mỗi mức cô lập chặn được gì.',
  code: [
    { name: 'session.sql', lang: 'sql', source: SQL, caption: 'Bốn kịch bản, T1 và T2 chạy xen kẽ' },
    { name: 'engine.txt', lang: 'text', source: ENG, caption: 'PostgreSQL và InnoDB làm gì ở từng mức' },
    { name: 'transfer', lang: 'go', source: '', variants: TRANSFER, caption: 'Code ứng dụng: sai và đúng' },
  ],
  inputs: [
    {
      key: 'anomaly',
      label: 'Hiện tượng',
      type: 'select',
      options: [
        { value: 'dirty', label: 'Dirty read: đọc dữ liệu chưa commit' },
        { value: 'nonrepeat', label: 'Non-repeatable read: một hàng đổi giá trị' },
        { value: 'phantom', label: 'Phantom read: hàng mới chen vào' },
        { value: 'lost', label: 'Lost update: ghi đè mất cập nhật' },
      ],
    },
    {
      key: 'level',
      label: 'Mức cô lập',
      type: 'select',
      options: [
        { value: 'ru', label: 'READ UNCOMMITTED' },
        { value: 'rc', label: 'READ COMMITTED' },
        { value: 'rr', label: 'REPEATABLE READ' },
        { value: 'ser', label: 'SERIALIZABLE' },
      ],
    },
    {
      key: 'engine',
      label: 'Database',
      type: 'select',
      options: [
        { value: 'pg', label: 'PostgreSQL' },
        { value: 'mysql', label: 'MySQL InnoDB' },
      ],
    },
  ],
  defaults: { anomaly: 'lost', level: 'rc', engine: 'pg' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'T1' },
    { tone: 'net', label: 'T2' },
    { tone: 'hw', label: 'Dữ liệu bảng' },
    { tone: 'kernel', label: 'Khoá' },
    { tone: 'danger', label: 'Hiện tượng bất thường / đang chờ' },
    { tone: 'ok', label: 'Được chặn / kết quả đúng' },
    { tone: 'dns', label: 'Ma trận mức cô lập' },
  ],
};

export default lesson;
