import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Slots, Stage, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Mode = 'auto' | 'tx';
type Fault = 'none' | 'crash' | 'constraint' | 'slowapi';
type StmtSt = 'wait' | 'run' | 'done' | 'fail' | 'skip';
type Acid = 'A' | 'C' | 'I' | 'D';
type AcidSt = 'idle' | 'ok' | 'bad';

interface Acct {
  /** Giá trị đã COMMIT (mọi phiên khác thấy). */
  c: number;
  /** Giá trị mới trong transaction chưa COMMIT (chỉ phiên này thấy). */
  p: number | null;
  lock: boolean;
}

interface S {
  /** 0 BEGIN, 1 INSERT, 2 UPDATE An, 3 API, 4 UPDATE Bình, 5 COMMIT */
  st: StmtSt[];
  conn: string;
  connTone: Tone;
  appDown: boolean;
  a: Acct;
  b: Acct;
  tr: 'none' | 'pending' | 'committed' | 'gone';
  wal: { id: string; text: string; tone: Tone }[];
  other: { sub: string; lines: string[]; tone: Tone } | null;
  /** Thời gian đã chờ API (giây), null = không gọi. */
  api: number | null;
  acid: Record<Acid, AcidSt>;
  pool: number;
  /** Thông báo của PostgreSQL ở đáy hộp DB. */
  msg: { text: string; tone: Tone } | null;
  xid: string | null;
}

const A0 = 1_000_000;
const B0 = 200_000;
const fmt = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

const SESSION_SQL = `-- schema
CREATE TABLE accounts (
  id      bigint PRIMARY KEY,
  owner   text   NOT NULL,
  balance bigint NOT NULL CHECK (balance >= 0)  -- VND, không có xu
);
CREATE TABLE transfers (
  id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  from_id bigint NOT NULL REFERENCES accounts (id),
  to_id   bigint NOT NULL REFERENCES accounts (id),
  amount  bigint NOT NULL CHECK (amount > 0)
);
-- một nghiệp vụ = một transaction
BEGIN;
INSERT INTO transfers (from_id, to_id, amount) VALUES (1, 2, 500000);
UPDATE accounts SET balance = balance - 500000 WHERE id = 1;
UPDATE accounts SET balance = balance + 500000 WHERE id = 2;
COMMIT;   -- hoặc ROLLBACK; để huỷ tất cả
-- phiên khác: báo cáo tổng tiền
SELECT sum(balance) FROM accounts;
-- transaction nào đang mở quá lâu?
SELECT pid, state, now() - xact_start AS tuoi, query
FROM pg_stat_activity WHERE state LIKE 'idle in transaction%';
`;

const TX: CodeFile['variants'] = {
  go: {
    file: 'transfer.go',
    source: `// transfer.go: một nghiệp vụ = một transaction (database/sql + pgx)
func Transfer(ctx context.Context, db *sql.DB, from, to, amount int64) error {
	tx, err := db.BeginTx(ctx, nil) // mượn 1 connection, gửi BEGIN «begin»
	if err != nil {
		return err
	}
	defer tx.Rollback() // lỗi ở đâu cũng ROLLBACK; sau Commit thì vô hại «rollback»

	if _, err := tx.ExecContext(ctx, "INSERT INTO transfers (from_id, to_id, amount) VALUES ($1, $2, $3)",
		from, to, amount); err != nil { «insert»
		return err
	}
	if _, err := tx.ExecContext(ctx, "UPDATE accounts SET balance = balance - $1 WHERE id = $2",
		amount, from); err != nil { «debit»
		return err // 23514: vi phạm CHECK (balance >= 0)
	}
	if err := fraud.Check(ctx, from, amount); err != nil { // gọi HTTP: nên đặt TRƯỚC BeginTx «api»
		return err
	}
	if _, err := tx.ExecContext(ctx, "UPDATE accounts SET balance = balance + $1 WHERE id = $2",
		amount, to); err != nil { «credit»
		return err
	}
	return tx.Commit() // chờ WAL xuống đĩa rồi mới trả về; trả connection về pool «commit»
}
`,
  },
  node: {
    file: 'transfer.ts',
    source: `// transfer.ts: node-postgres (pg)
export async function transfer(pool: Pool, from: number, to: number, amount: number) {
  const client = await pool.connect(); // cả transaction phải dùng CÙNG một client
  try {
    await client.query("BEGIN"); «begin»
    await client.query("INSERT INTO transfers (from_id, to_id, amount) VALUES ($1, $2, $3)",
      [from, to, amount]); «insert»
    await client.query("UPDATE accounts SET balance = balance - $1 WHERE id = $2",
      [amount, from]); // 23514 nếu số dư âm «debit»
    await fraud.check(from, amount); // gọi HTTP: nên đặt TRƯỚC BEGIN «api»
    await client.query("UPDATE accounts SET balance = balance + $1 WHERE id = $2",
      [amount, to]); «credit»
    await client.query("COMMIT"); «commit»
  } catch (e) {
    await client.query("ROLLBACK"); // quên dòng này: client về pool ở trạng thái aborted «rollback»
    throw e;
  } finally {
    client.release();
  }
}
`,
  },
  java: {
    file: 'TransferService.java',
    source: `// TransferService.java: Spring Boot + JdbcTemplate
@Service
public class TransferService {
  private final JdbcTemplate jdbc;
  private final FraudClient fraud;

  public TransferService(JdbcTemplate jdbc, FraudClient fraud) {
    this.jdbc = jdbc;
    this.fraud = fraud;
  }

  @Transactional // proxy mượn connection, setAutoCommit(false) = BEGIN «begin»
  public void transfer(long from, long to, long amount) {
    jdbc.update("INSERT INTO transfers (from_id, to_id, amount) VALUES (?, ?, ?)",
        from, to, amount); «insert»
    jdbc.update("UPDATE accounts SET balance = balance - ? WHERE id = ?",
        amount, from); // 23514 → DataIntegrityViolationException «debit»
    fraud.check(from, amount); // gọi HTTP: nên gọi TRƯỚC hàm @Transactional «api»
    jdbc.update("UPDATE accounts SET balance = balance + ? WHERE id = ?",
        amount, to); «credit»
  } // ra khỏi hàm bình thường → COMMIT; RuntimeException → ROLLBACK «commit,rollback»
}
`,
  },
  csharp: {
    file: 'TransferService.cs',
    source: `// TransferService.cs: Npgsql + Dapper
public async Task TransferAsync(long fromId, long toId, long amount)
{
    await using var conn = await _db.OpenConnectionAsync();      // mượn từ pool
    await using var tx = await conn.BeginTransactionAsync(); «begin»
    try
    {
        await conn.ExecuteAsync("INSERT INTO transfers (from_id, to_id, amount) VALUES (@fromId, @toId, @amount)",
            new { fromId, toId, amount }, tx); «insert»
        await conn.ExecuteAsync("UPDATE accounts SET balance = balance - @amount WHERE id = @fromId",
            new { amount, fromId }, tx); // 23514 → PostgresException «debit»
        await _fraud.CheckAsync(fromId, amount); // gọi HTTP: nên đặt TRƯỚC BeginTransaction «api»
        await conn.ExecuteAsync("UPDATE accounts SET balance = balance + @amount WHERE id = @toId",
            new { amount, toId }, tx); «credit»
        await tx.CommitAsync(); «commit»
    }
    catch
    {
        await tx.RollbackAsync(); «rollback»
        throw;
    }
}
`,
  },
  rust: {
    file: 'transfer.rs',
    source: `// transfer.rs: sqlx + PostgreSQL
pub async fn transfer(pool: &PgPool, from: i64, to: i64, amount: i64) -> anyhow::Result<()> {
    let mut tx = pool.begin().await?; // mượn connection + BEGIN «begin»
    sqlx::query("INSERT INTO transfers (from_id, to_id, amount) VALUES ($1, $2, $3)")
        .bind(from).bind(to).bind(amount)
        .execute(&mut *tx).await?; «insert»
    sqlx::query("UPDATE accounts SET balance = balance - $1 WHERE id = $2")
        .bind(amount).bind(from)
        .execute(&mut *tx).await?; // 23514 → dấu ? trả về sớm «debit»
    fraud::check(from, amount).await?; // gọi HTTP: nên đặt TRƯỚC begin() «api»
    sqlx::query("UPDATE accounts SET balance = balance + $1 WHERE id = $2")
        .bind(amount).bind(to)
        .execute(&mut *tx).await?; «credit»
    tx.commit().await?; «commit»
    Ok(())
} // trả về sớm: tx bị drop khi chưa commit → sqlx tự ROLLBACK «rollback»
`,
  },
};

const NAIVE: CodeFile['variants'] = {
  go: {
    file: 'transfer_naive.go',
    source: `// transfer_naive.go: KHÔNG transaction, mỗi ExecContext tự COMMIT ngay
func TransferNaive(ctx context.Context, db *sql.DB, from, to, amount int64) error {
	// mỗi câu có thể chạy trên một connection khác nhau trong pool
	if _, err := db.ExecContext(ctx, "INSERT INTO transfers (from_id, to_id, amount) VALUES ($1, $2, $3)",
		from, to, amount); err != nil { «insert»
		return err
	}
	if _, err := db.ExecContext(ctx, "UPDATE accounts SET balance = balance - $1 WHERE id = $2",
		amount, from); err != nil { «debit»
		return err // dòng transfers ở trên đã COMMIT, không rút lại được
	}
	if err := fraud.Check(ctx, from, amount); err != nil { «api»
		return err // tiền đã trừ mà chưa cộng
	}
	_, err := db.ExecContext(ctx, "UPDATE accounts SET balance = balance + $1 WHERE id = $2",
		amount, to) «credit»
	return err «done»
}
`,
  },
  node: {
    file: 'transfer-naive.ts',
    source: `// transfer-naive.ts: pool.query mỗi lần mượn một connection và tự COMMIT
export async function transferNaive(pool: Pool, from: number, to: number, amount: number) {
  await pool.query("INSERT INTO transfers (from_id, to_id, amount) VALUES ($1, $2, $3)",
    [from, to, amount]); «insert»
  await pool.query("UPDATE accounts SET balance = balance - $1 WHERE id = $2",
    [amount, from]); «debit»
  await fraud.check(from, amount); «api»
  await pool.query("UPDATE accounts SET balance = balance + $1 WHERE id = $2",
    [amount, to]); «credit»
} «done»
`,
  },
  java: {
    file: 'TransferNaive.java',
    source: `// TransferNaive.java: không @Transactional, mỗi jdbc.update tự COMMIT
@Service
public class TransferNaive {
  private final JdbcTemplate jdbc;
  private final FraudClient fraud;

  public TransferNaive(JdbcTemplate jdbc, FraudClient fraud) {
    this.jdbc = jdbc;
    this.fraud = fraud;
  }

  public void transfer(long from, long to, long amount) {
    jdbc.update("INSERT INTO transfers (from_id, to_id, amount) VALUES (?, ?, ?)",
        from, to, amount); «insert»
    jdbc.update("UPDATE accounts SET balance = balance - ? WHERE id = ?",
        amount, from); «debit»
    fraud.check(from, amount); «api»
    jdbc.update("UPDATE accounts SET balance = balance + ? WHERE id = ?",
        amount, to); «credit»
  } «done»
}
`,
  },
  csharp: {
    file: 'TransferNaive.cs',
    source: `// TransferNaive.cs: không transaction, mỗi lệnh tự COMMIT
public async Task TransferNaiveAsync(long fromId, long toId, long amount)
{
    await using var conn = await _db.OpenConnectionAsync();
    await conn.ExecuteAsync("INSERT INTO transfers (from_id, to_id, amount) VALUES (@fromId, @toId, @amount)",
        new { fromId, toId, amount }); «insert»
    await conn.ExecuteAsync("UPDATE accounts SET balance = balance - @amount WHERE id = @fromId",
        new { amount, fromId }); «debit»
    await _fraud.CheckAsync(fromId, amount); «api»
    await conn.ExecuteAsync("UPDATE accounts SET balance = balance + @amount WHERE id = @toId",
        new { amount, toId }); «credit»
} «done»
`,
  },
  rust: {
    file: 'transfer_naive.rs',
    source: `// transfer_naive.rs: execute(pool) mượn connection rồi tự COMMIT từng câu
pub async fn transfer_naive(pool: &PgPool, from: i64, to: i64, amount: i64) -> anyhow::Result<()> {
    sqlx::query("INSERT INTO transfers (from_id, to_id, amount) VALUES ($1, $2, $3)")
        .bind(from).bind(to).bind(amount)
        .execute(pool).await?; «insert»
    sqlx::query("UPDATE accounts SET balance = balance - $1 WHERE id = $2")
        .bind(amount).bind(from)
        .execute(pool).await?; «debit»
    fraud::check(from, amount).await?; «api»
    sqlx::query("UPDATE accounts SET balance = balance + $1 WHERE id = $2")
        .bind(amount).bind(to)
        .execute(pool).await?; «credit»
    Ok(()) «done»
}
`,
  },
};

const MODE_LABEL: Record<Mode, string> = { auto: 'AUTOCOMMIT', tx: 'BEGIN … COMMIT' };
const FAULT_LABEL: Record<Fault, string> = {
  none: 'không sự cố',
  crash: 'app sập giữa chừng',
  constraint: 'vi phạm CHECK',
  slowapi: 'API chậm 5 s',
};

function pick<T extends string>(v: unknown, all: readonly T[], d: T): T {
  return all.includes(v as T) ? (v as T) : d;
}

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const mode = pick<Mode>(inputs.mode, ['auto', 'tx'], 'tx');
  const fault = pick<Fault>(inputs.fault, ['none', 'crash', 'constraint', 'slowapi'], 'none');
  const tx = mode === 'tx';
  const amt = fault === 'constraint' ? 1_200_000 : 500_000;
  const F = tx ? 'transfer' : 'naive';
  const apiMs = fault === 'slowapi' ? '5 s' : '80 ms';

  const r = recorder<S>({
    st: ['wait', 'wait', 'wait', 'wait', 'wait', 'wait'],
    conn: 'chưa mượn connection',
    connTone: 'muted',
    appDown: false,
    a: { c: A0, p: null, lock: false },
    b: { c: B0, p: null, lock: false },
    tr: 'none',
    wal: [],
    other: null,
    api: null,
    acid: { A: 'idle', C: 'idle', I: 'idle', D: 'idle' },
    pool: 0,
    msg: null,
    xid: null,
  });
  const s = r.state;
  let walN = 0;
  const wal = (text: string, tone: Tone) => s.wal.push({ id: `w${++walN}`, text, tone });
  const flushAll = () => s.wal.forEach((w) => w.tone === 'muted' && (w.tone = 'ok'));

  /* ===== Mở đầu ===== */
  r.step(
    {
      title: `Bài toán: An chuyển ${fmt(amt)} cho Bình`,
      note: (
        <>
          <p>
            Ví của An có {fmt(A0)}, ví của Bình có {fmt(B0)}. Tổng tiền trong hệ thống là <b>{fmt(A0 + B0)}</b>. Chuyển tiền không tạo ra hay
            làm mất tiền, nên sau mọi lần chuyển, tổng này phải giữ nguyên.
          </p>
          {fault === 'constraint' ? (
            <p>
              Lần này An nhập nhầm {fmt(amt)}, nhiều hơn số dư. Cột <code>balance</code> có <code>CHECK (balance &gt;= 0)</code>, nên câu trừ tiền
              sẽ bị database từ chối. Câu hỏi là: các câu <i>đã chạy trước đó</i> thì sao?
            </p>
          ) : (
            <p className="muted">Bảng accounts có ràng buộc CHECK (balance &gt;= 0): số dư không bao giờ âm.</p>
          )}
        </>
      ),
      code: 'session.sql:2-6',
      log: log.app(`transfer: An → Bình, ${fmt(amt)} đ`),
    },
    () => {},
  );

  r.step(
    {
      title: 'Một nghiệp vụ, ba câu SQL',
      note: (
        <>
          <p>
            Chuyển tiền gồm 3 câu: ghi lịch sử vào <code>transfers</code>, trừ tiền An, cộng tiền Bình. Giữa hai câu UPDATE, app còn gọi API chống
            gian lận ({apiMs}). Với database, đó là 3 câu riêng biệt; chỉ <b>bạn</b> biết chúng thuộc cùng một nghiệp vụ.
          </p>
          <p className="muted">Ba câu chạy lần lượt, mỗi câu mất 1–2 ms. Giữa các câu luôn có những khoảnh khắc dữ liệu "dở dang".</p>
        </>
      ),
      code: 'session.sql:15-17',
      log: log.app('INSERT transfers → UPDATE An → API → UPDATE Bình'),
    },
    () => {},
  );

  r.step(
    {
      title: 'Hai bất biến phải giữ',
      note: (
        <>
          <p>
            <b>(1)</b> Tổng số dư luôn là {fmt(A0 + B0)}. <b>(2)</b> Có dòng trong <code>transfers</code> thì số dư phải đã đổi tương ứng, và
            ngược lại. Hộp "Bất biến" bên phải kiểm tra hai điều này trên dữ liệu <i>đã COMMIT</i> ở mọi bước.
          </p>
          <p className="muted">
            Database không biết hai luật này. Nó chỉ đảm bảo được: nhóm câu nào bạn gói vào một transaction thì hoặc thành công cả, hoặc không gì
            cả.
          </p>
        </>
      ),
      code: 'session.sql:20',
      log: log.os(`sum(balance) = ${fmt(A0 + B0)} ✓`),
    },
    () => {},
  );

  if (tx) {
    r.step(
      {
        title: 'Chế độ transaction: BEGIN … COMMIT',
        note: (
          <>
            <p>
              Gói cả ba câu giữa <code>BEGIN</code> và <code>COMMIT</code>. Mọi thay đổi bên trong là <b>tạm</b>: chỉ chính phiên này thấy. COMMIT
              công bố tất cả cùng một lúc; ROLLBACK (hoặc lỗi, hoặc mất kết nối) huỷ tất cả.
            </p>
            <p className="muted">
              Điều kiện bắt buộc: mọi câu phải chạy trên <b>cùng một connection</b>. Vì vậy code mượn một connection (hoặc đối tượng tx) và dùng
              nó cho đến hết.
            </p>
          </>
        ),
        code: 'session.sql:14-18',
        log: log.app('mode = transaction'),
      },
      () => {},
    );
    r.step(
      {
        title: 'BEGIN: mượn một connection, mở transaction',
        note: (
          <p>
            Connection rời pool, trạng thái trong <code>pg_stat_activity</code> là <code>idle in transaction</code> giữa các câu. PostgreSQL chưa cấp
            mã transaction (xid) ngay: xid chỉ được cấp khi có câu ghi đầu tiên, để transaction chỉ đọc khỏi tốn xid.
          </p>
        ),
        code: `${F}:@begin`,
        log: log.os('BEGIN · pool 1/10 bận'),
      },
      () => {
        s.st[0] = 'done';
        s.conn = 'idle in transaction';
        s.connTone = 'app';
        s.pool = 1;
      },
    );
  } else {
    r.step(
      {
        title: 'Chế độ autocommit: mỗi câu là một transaction riêng',
        note: (
          <>
            <p>
              Không gửi BEGIN thì PostgreSQL bọc <b>từng câu</b> trong một transaction ngầm và COMMIT ngay khi câu xong. Đây là mặc định của mọi
              driver: <code>db.Exec</code>, <code>pool.query</code>, <code>jdbc.update</code> khi không có <code>@Transactional</code>.
            </p>
            <p className="muted">
              Mỗi câu còn có thể chạy trên một connection khác nhau của pool. Ba câu, ba transaction, ba lần COMMIT không liên quan gì nhau.
            </p>
          </>
        ),
        code: 'naive:@insert',
        log: log.app('mode = autocommit'),
      },
      () => {
        s.st[0] = 'skip';
        s.st[5] = 'skip';
        s.conn = 'mượn/trả theo từng câu';
        s.connTone = 'muted';
      },
    );
  }

  /* ===== Câu 1: INSERT transfers ===== */
  r.step(
    {
      title: tx ? 'Câu 1: INSERT transfers (chưa ai thấy)' : 'Câu 1: INSERT transfers → tự COMMIT',
      note: tx ? (
        <p>
          Dòng lịch sử được ghi vào bảng nhưng mang xid 1001 chưa COMMIT, nên mọi phiên khác coi như nó không tồn tại. Bản ghi WAL của câu này
          nằm trong WAL buffer (RAM), chưa cần ghi xuống đĩa.
        </p>
      ) : (
        <p>
          Câu INSERT chạy xong là COMMIT ngay. Từ giây phút này, mọi phiên khác đã thấy dòng "An chuyển {fmt(amt)} cho Bình", dù tiền chưa đi đâu
          cả.
        </p>
      ),
      code: `${F}:@insert`,
      log: tx ? log.os('INSERT 0 1 (xid 1001, chưa commit)') : log.os('INSERT 0 1 · COMMIT'),
    },
    () => {
      s.st[1] = 'done';
      s.tr = tx ? 'pending' : 'committed';
      s.xid = tx ? '1001' : null;
      if (tx) {
        s.conn = 'idle in transaction';
        wal('INS tr', 'muted');
      } else {
        wal('INS tr', 'ok');
        wal('COMMIT', 'ok');
      }
    },
  );

  if (!tx) {
    r.step(
      {
        title: 'COMMIT ngầm: chờ WAL xuống đĩa',
        note: (
          <>
            <p>
              Mỗi COMMIT (kể cả COMMIT ngầm của autocommit) phải chờ bản ghi WAL được <code>fsync</code> xuống đĩa rồi mới trả lời app: khoảng
              0,5–2 ms trên SSD. Nhờ vậy dữ liệu đã COMMIT sống sót qua mất điện.
            </p>
            <p className="muted">
              Ba câu autocommit = ba lần chờ fsync. Một transaction gói ba câu chỉ chờ một lần ở COMMIT cuối, nên còn nhanh hơn.
            </p>
          </>
        ),
        code: 'naive:@insert',
        log: log.os('WAL flush: INS + COMMIT (fsync)'),
      },
      () => {},
    );
  }

  /* ===== Câu 2: UPDATE An ===== */
  if (fault === 'constraint') {
    r.step(
      {
        title: 'Câu 2: trừ tiền An → CHECK từ chối (23514)',
        note: (
          <p>
            {fmt(A0)} − {fmt(amt)} = −{fmt(amt - A0)} vi phạm <code>CHECK (balance &gt;= 0)</code>. PostgreSQL từ chối cả câu UPDATE, số dư của An
            không đổi. Đây là chữ <b>C</b> (Consistency) ở mức database: không trạng thái nào vi phạm ràng buộc được lưu lại.
          </p>
        ),
        code: `${F}:@debit`,
        log: log.warn('ERROR 23514: new row for relation "accounts" violates check constraint "accounts_balance_check"'),
      },
      () => {
        s.st[2] = 'fail';
        s.msg = { text: 'ERROR 23514: new row violates check constraint "accounts_balance_check"', tone: 'danger' };
        s.acid.C = 'ok';
        if (tx) {
          s.conn = 'idle in transaction (aborted)';
          s.connTone = 'danger';
        }
      },
    );

    r.step(
      {
        title: 'Sao không kiểm số dư trong code trước?',
        note: (
          <>
            <p>
              Có thể <code>SELECT balance</code> rồi <code>if balance &lt; amount</code> để báo lỗi đẹp hơn, và nên làm. Nhưng đó không phải hàng rào:
              hai request cùng lúc đều đọc thấy {fmt(A0)}, cùng qua được <code>if</code>, rồi cùng trừ. CHECK trong database là tuyến cuối, chạy cho
              mọi đường ghi và mọi lúc.
            </p>
            <p className="muted">
              Chuyện hai request cùng trừ một ví là chủ đề của bài <a href="#/lesson/wallet-transfer">Chuyển tiền trong ví</a>; ở đây chỉ cần nhớ:
              lỗi có thể đến từ <i>giữa</i> nghiệp vụ, sau khi vài câu đã chạy.
            </p>
          </>
        ),
        code: 'session.sql:5',
        log: log.os('CHECK (balance >= 0): tuyến phòng thủ cuối'),
      },
      () => {},
    );

    if (tx) {
      r.step(
        {
          title: 'Transaction đã hỏng: mọi câu sau đều bị từ chối',
          note: (
            <>
              <p>
                Sau một lỗi, PostgreSQL đánh dấu cả transaction là <b>aborted</b>. Nếu code cố chạy tiếp câu UPDATE Bình, nó nhận{' '}
                <code>25P02: current transaction is aborted, commands ignored until end of transaction block</code>. Không có chuyện "bỏ qua câu lỗi,
                chạy tiếp phần còn lại".
              </p>
              <p className="muted">Lối ra duy nhất là ROLLBACK (hoặc ROLLBACK TO SAVEPOINT nếu đã đặt savepoint trước đó).</p>
            </>
          ),
          code: `${F}:@debit`,
          log: log.warn('25P02 current transaction is aborted'),
        },
        () => {
          s.st[3] = 'skip';
          s.st[4] = 'skip';
          s.msg = { text: '25P02: current transaction is aborted, commands ignored until end of transaction block', tone: 'danger' };
        },
      );
      r.step(
        {
          title: 'ROLLBACK: dòng transfers biến mất như chưa từng có',
          note: (
            <p>
              Hàm trả lỗi, <code>defer tx.Rollback()</code> (hoặc khối catch, hoặc Spring) gửi ROLLBACK. Dòng transfers do xid 1001 tạo ra bị đánh
              dấu là của transaction đã huỷ: không phiên nào thấy nó, VACUUM sẽ dọn sau. Đây là chữ <b>A</b> (Atomicity): hoặc tất cả, hoặc
              không gì cả.
            </p>
          ),
          code: `${F}:@rollback`,
          log: log.ok('ROLLBACK · xid 1001 aborted'),
        },
        () => {
          s.st[5] = 'fail';
          s.tr = 'gone';
          s.xid = null;
          s.conn = 'idle';
          s.connTone = 'muted';
          s.acid.A = 'ok';
          wal('ABORT', 'danger');
          s.wal.forEach((w) => (w.tone = 'danger'));
          s.msg = { text: 'ROLLBACK: mọi thay đổi của xid 1001 bị huỷ', tone: 'ok' };
        },
      );
      r.step(
        {
          title: 'Phiên khác chưa từng thấy gì',
          note: (
            <p>
              Suốt quá trình, phiên báo cáo chỉ thấy dữ liệu đã COMMIT: An {fmt(A0)}, Bình {fmt(B0)}, không có dòng transfers nào. Lịch sử giao
              dịch của Bình không hiện một khoản "+{fmt(amt)}" ma. Đây là chữ <b>I</b> (Isolation).
            </p>
          ),
          code: 'session.sql:20',
          log: log.ok(`phiên khác: sum = ${fmt(A0 + B0)}, transfers = 0 dòng`),
        },
        () => {
          s.acid.I = 'ok';
          s.other = { sub: 'báo cáo, đọc đã COMMIT', lines: [`An ${fmt(A0)} · Bình ${fmt(B0)}`, `tổng ${fmt(A0 + B0)} ✓`, 'transfers: 0 dòng'], tone: 'ok' };
        },
      );
      r.step(
        {
          title: 'App trả 422, connection sạch về pool',
          note: (
            <p>
              App bắt lỗi 23514 và trả <code>422 Số dư không đủ</code>. Connection đã ROLLBACK nên về pool ở trạng thái <code>idle</code>, request
              sau mượn lại dùng bình thường. Nếu quên ROLLBACK, connection về pool vẫn ở trạng thái aborted, và request <i>khác</i> mượn nó sẽ
              nhận 25P02 cho mọi câu lệnh.
            </p>
          ),
          code: `${F}:@rollback`,
          log: log.app('HTTP 422 · pool 0/10 bận'),
        },
        () => {
          s.pool = 0;
          s.msg = null;
        },
      );
    } else {
      r.step(
        {
          title: 'App trả 422 "Số dư không đủ"',
          note: (
            <p>
              Hàm thấy lỗi ở câu 2 và trả về ngay; câu cộng tiền Bình không chạy. Người dùng thấy thông báo lỗi và nghĩ: "không sao, giao dịch
              không thành công".
            </p>
          ),
          code: 'naive:@debit',
          log: log.app('HTTP 422 Số dư không đủ'),
        },
        () => {
          s.st[3] = 'skip';
          s.st[4] = 'skip';
        },
      );
      r.step(
        {
          title: 'Nhưng câu 1 đã COMMIT từ trước',
          note: (
            <p>
              Dòng <code>transfers (An → Bình, {fmt(amt)})</code> đã COMMIT ở câu 1, xuống đĩa rồi. Không có gì để rút lại: autocommit không có
              ROLLBACK cho câu đã xong. Database giờ ghi nhận một giao dịch <b>chưa bao giờ xảy ra</b>.
            </p>
          ),
          code: 'naive:@insert',
          log: log.warn(`transfers có dòng ${fmt(amt)} nhưng số dư không đổi`),
        },
        () => {
          s.acid.A = 'bad';
          s.msg = { text: 'transfers: 1 dòng đã COMMIT, số dư không đổi', tone: 'danger' };
        },
      );
      r.step(
        {
          title: `Lịch sử của Bình hiện "+${fmt(amt)}"`,
          note: (
            <p>
              Màn hình lịch sử giao dịch đọc bảng transfers: Bình thấy mình nhận {fmt(amt)}, nhưng số dư vẫn {fmt(B0)}. Bình gọi tổng đài, đội
              đối soát cuối ngày thấy sổ cái lệch đúng {fmt(amt)}.
            </p>
          ),
          code: 'session.sql:20',
          log: log.warn(`phiên khác: Bình +${fmt(amt)} trong lịch sử, số dư ${fmt(B0)}`),
        },
        () => {
          s.other = { sub: 'màn hình lịch sử', lines: [`Bình: nhận +${fmt(amt)}`, `nhưng số dư: ${fmt(B0)}`, 'sổ cái lệch ✗'], tone: 'danger' };
          s.acid.C = 'bad';
        },
      );
      r.step(
        {
          title: 'Đổi thứ tự câu lệnh cũng không cứu được',
          note: (
            <>
              <p>
                Ý tưởng hay gặp: "đưa INSERT xuống cuối là xong". Lỗi chỉ dời chỗ: nếu INSERT cuối cùng lỗi (mất kết nối, vi phạm ràng buộc khác),
                tiền đã chuyển mà <b>không có lịch sử</b>. Còn "xoá bù bằng tay khi lỗi" thì chính câu xoá bù cũng có thể lỗi hoặc app sập trước khi
                chạy nó.
              </p>
              <p className="muted">Với nhiều câu ghi liên quan, không có thứ tự nào an toàn nếu không có transaction.</p>
            </>
          ),
          code: 'naive:@insert,@debit',
          log: log.warn('không thứ tự nào an toàn khi thiếu transaction'),
        },
        () => {},
      );
    }
  } else {
    r.step(
      {
        title: tx ? `Câu 2: trừ An ${fmt(amt)} (bản tạm, khoá dòng)` : `Câu 2: trừ An ${fmt(amt)} → tự COMMIT`,
        note: tx ? (
          <>
            <p>
              PostgreSQL không sửa đè: nó tạo <b>phiên bản mới</b> của dòng An (500.000) gắn xid 1001, giữ phiên bản cũ (1.000.000) cho các phiên
              khác (MVCC). Dòng An bị khoá ghi đến khi transaction kết thúc: ai muốn sửa dòng này phải chờ.
            </p>
            <p className="muted">Cột "trong tx" là thứ chỉ phiên này thấy; cột "đã commit" là thứ cả thế giới thấy.</p>
          </>
        ) : (
          <p>
            Trừ xong là COMMIT ngay, nhả khoá ngay. An còn {fmt(A0 - amt)} trên đĩa. Tiền chưa tới Bình: tổng tiền đã COMMIT trong hệ thống giờ là{' '}
            <b>{fmt(A0 + B0 - amt)}</b>, bất biến (1) đang bị vi phạm.
          </p>
        ),
        code: `${F}:@debit`,
        log: tx ? log.os(`UPDATE 1 · An: ${fmt(A0 - amt)} (xid 1001, khoá dòng)`) : log.warn(`UPDATE 1 · COMMIT · tổng còn ${fmt(A0 + B0 - amt)}`),
      },
      () => {
        s.st[2] = 'done';
        if (tx) {
          s.a.p = A0 - amt;
          s.a.lock = true;
          wal('UPD An', 'muted');
        } else {
          s.a.c = A0 - amt;
          wal('UPD An', 'ok');
          wal('COMMIT', 'ok');
        }
      },
    );

    // Gọi API
    r.step(
      {
        title: fault === 'slowapi' ? 'Gọi API chống gian lận: 5 giây' : 'Gọi API chống gian lận: 80 ms',
        note:
          fault === 'slowapi' ? (
            tx ? (
              <p>
                Dịch vụ chống gian lận đang chậm, mỗi lần gọi mất 5 giây. Trong 5 giây đó transaction vẫn mở: dòng An vẫn bị khoá, connection vẫn bị
                giữ ở trạng thái <code>idle in transaction</code>, dù database chẳng làm gì cả.
              </p>
            ) : (
              <p>
                Dịch vụ chống gian lận đang chậm, mỗi lần gọi mất 5 giây. Không có transaction nên không giữ khoá, không giữ connection. Nhưng
                tiền của An đã trừ và đã COMMIT, còn Bình chưa nhận: 5 giây tiền "bốc hơi" khỏi hệ thống.
              </p>
            )
          ) : tx ? (
            <p>
              App gọi HTTP sang dịch vụ chống gian lận, 80 ms. Transaction vẫn mở trong lúc chờ: dòng An vẫn khoá. 80 ms thì chấp nhận được, nhưng
              đây là thói quen nguy hiểm (thử Inputs "API chậm 5 s").
            </p>
          ) : (
            <p>
              App gọi HTTP sang dịch vụ chống gian lận, 80 ms. Trong 80 ms đó, dữ liệu đã COMMIT đang ở trạng thái dở dang: An đã bị trừ, Bình chưa
              được cộng.
            </p>
          ),
        code: `${F}:@api`,
        log: log.app(`POST fraud/check … ${apiMs}`),
      },
      () => {
        s.st[3] = 'run';
        s.api = 0;
      },
    );

    if (fault === 'crash') {
      r.step(
        {
          title: 'Phiên khác đọc đúng lúc này',
          note: tx ? (
            <p>
              Một job báo cáo chạy <code>SELECT sum(balance)</code>. Nó thấy An {fmt(A0)}, Bình {fmt(B0)}: dữ liệu đã COMMIT, không thấy bản tạm
              của xid 1001. Tổng vẫn đúng {fmt(A0 + B0)}.
            </p>
          ) : (
            <p>
              Job báo cáo chạy <code>SELECT sum(balance)</code> và thấy {fmt(A0 + B0 - amt)}: thiếu {fmt(amt)}. Không phải lỗi của báo cáo, mà
              dữ liệu đã COMMIT thật sự đang dở dang.
            </p>
          ),
          code: 'session.sql:20',
          log: tx ? log.ok(`phiên khác: sum = ${fmt(A0 + B0)}`) : log.warn(`phiên khác: sum = ${fmt(A0 + B0 - amt)}`),
        },
        () => {
          s.api = 0.04;
          s.acid.I = tx ? 'ok' : 'bad';
          s.other = tx
            ? { sub: 'báo cáo, đọc đã COMMIT', lines: [`An ${fmt(A0)} · Bình ${fmt(B0)}`, `tổng ${fmt(A0 + B0)} ✓`], tone: 'ok' }
            : { sub: 'báo cáo, đọc đã COMMIT', lines: [`An ${fmt(A0 - amt)} · Bình ${fmt(B0)}`, `tổng ${fmt(A0 + B0 - amt)} ✗`], tone: 'danger' };
        },
      );
      r.step(
        {
          title: 'App server sập (OOM kill / deploy)',
          note: (
            <p>
              Đúng lúc chờ API, tiến trình app bị kill: OOM killer, <code>kill -9</code> khi deploy, hoặc node mất điện. Câu UPDATE Bình không bao
              giờ được gửi. Hàm Transfer không có cơ hội chạy dòng nào nữa: không catch, không defer.
            </p>
          ),
          code: `${F}:@api`,
          log: log.warn('app: killed (SIGKILL)'),
        },
        () => {
          s.appDown = true;
          s.st[3] = 'fail';
          s.st[4] = 'skip';
          if (tx) s.st[5] = 'skip';
          s.api = null;
        },
      );
      r.step(
        {
          title: tx ? 'PostgreSQL thấy connection đứt → tự ROLLBACK' : 'PostgreSQL: không có gì để huỷ',
          note: tx ? (
            <p>
              Tiến trình app chết thì kernel đóng socket, PostgreSQL đọc được EOF và huỷ transaction xid 1001: bản tạm của An bị bỏ, khoá được nhả,
              dòng transfers biến mất. Database tự làm, không cần app sống lại.
            </p>
          ) : (
            <p>
              Hai câu đã chạy đều đã COMMIT riêng lẻ. Với PostgreSQL, đó là hai transaction thành công, hoàn toàn hợp lệ. Nó không biết chúng là
              "một nửa" của một nghiệp vụ, nên không có gì để huỷ.
            </p>
          ),
          code: tx ? `${F}:@rollback` : 'naive:@debit',
          log: tx ? log.ok('FATAL: connection lost · xid 1001 aborted') : log.warn('2 transaction đã COMMIT, 1 câu chưa chạy'),
        },
        () => {
          if (tx) {
            s.a.p = null;
            s.a.lock = false;
            s.tr = 'gone';
            s.xid = null;
            s.pool = 0;
            s.conn = 'đứt, transaction bị huỷ';
            s.connTone = 'danger';
            s.wal.forEach((w) => (w.tone = 'danger'));
            s.msg = { text: 'client gone → ROLLBACK xid 1001', tone: 'ok' };
          } else {
            s.conn = 'đứt';
            s.connTone = 'danger';
            s.msg = { text: 'không có transaction dở dang nào', tone: 'muted' };
          }
        },
      );
      r.step(
        {
          title: tx ? 'Nếu chính PostgreSQL mất điện thì sao?' : 'Khởi động lại: dữ liệu vẫn y như vậy',
          note: tx ? (
            <p>
              Khi khởi động lại, PostgreSQL đọc WAL từ checkpoint gần nhất và làm lại các thay đổi. Bản ghi của xid 1001 có thể đã nằm trên đĩa,
              nhưng không có bản ghi COMMIT nào cho nó, nên xid 1001 bị coi là đã huỷ và các phiên bản dòng của nó vô hình. Xem bài{' '}
              <a href="#/lesson/wal-recovery">WAL &amp; khôi phục</a>.
            </p>
          ) : (
            <p>
              App lên lại sau 10 giây. Dữ liệu trên đĩa đúng như lúc sập: An {fmt(A0 - amt)}, Bình {fmt(B0)}, transfers có 1 dòng. WAL và crash
              recovery giữ đúng những gì đã COMMIT, mà phần đã COMMIT chính là trạng thái sai.
            </p>
          ),
          code: tx ? 'session.sql:18' : 'naive:@debit',
          log: tx ? log.ok('redo: không có COMMIT cho xid 1001 → bỏ') : log.warn(`An ${fmt(A0 - amt)} · Bình ${fmt(B0)} · mất ${fmt(amt)}`),
        },
        () => {
          s.appDown = false;
          s.conn = 'chưa mượn connection';
          s.connTone = 'muted';
          s.acid.A = tx ? 'ok' : 'bad';
          s.acid.D = tx ? 'ok' : 'idle';
          s.msg = tx ? { text: 'recovery: xid 1001 không có COMMIT → coi như huỷ', tone: 'ok' } : { text: `đã COMMIT: An ${fmt(A0 - amt)}, Bình ${fmt(B0)}`, tone: 'danger' };
        },
      );
      r.step(
        {
          title: 'Người dùng bấm thử lại?',
          note: tx ? (
            <p>
              App trả lỗi (hoặc timeout), An bấm "thử lại". Vì lần trước bị huỷ trọn vẹn, chạy lại từ đầu là an toàn: tiền chỉ đi một lần. Để chống
              trường hợp COMMIT thành công nhưng response bị mất, dùng thêm idempotency key (bài{' '}
              <a href="#/lesson/idempotency-key">Idempotency key</a>).
            </p>
          ) : (
            <p>
              App không biết lần trước dừng ở câu nào. Chạy lại từ đầu thì An bị trừ thêm {fmt(amt)} lần nữa (còn {fmt(A0 - 2 * amt)}) và có hai
              dòng transfers. Không chạy lại thì Bình không bao giờ nhận tiền. Cả hai lựa chọn đều sai; chỉ còn cách đối soát bằng tay.
            </p>
          ),
          code: `${F}:@insert`,
          log: tx ? log.ok('retry an toàn: lần trước không để lại gì') : log.warn('retry → trừ An 2 lần'),
        },
        () => {
          s.other = null;
        },
      );
    } else {
      // none | slowapi
      if (fault === 'slowapi' && tx) {
        r.step(
          {
            title: 'Giây thứ 2: một giao dịch khác của An phải chờ',
            note: (
              <p>
                An đồng thời thanh toán hoá đơn điện, app chạy <code>UPDATE accounts … WHERE id = 1</code>. Dòng An đang bị xid 1001 khoá, nên câu
                này đứng chờ. Không phải chờ database tính toán gì: chờ một lời gọi HTTP ở tận dịch vụ khác.
              </p>
            ),
            code: 'session.sql:16',
            log: log.warn('pid 4821: Lock: transactionid · chờ 2 s'),
          },
          () => {
            s.api = 2;
            s.other = { sub: 'thanh toán hoá đơn của An', lines: ['UPDATE … WHERE id = 1', 'chờ khoá dòng An… 2 s', 'wait_event: transactionid'], tone: 'danger' };
          },
        );
        r.step(
          {
            title: 'Giây thứ 4: pool cạn connection',
            note: (
              <>
                <p>
                  Giờ cao điểm có 50 lượt chuyển/giây, mỗi lượt giữ một connection 5 giây: cần 50 × 5 = <b>250</b> connection cùng lúc. Pool chỉ có
                  10. Sau 0,2 giây pool cạn, mọi request khác (cả request chỉ đọc) xếp hàng chờ mượn connection rồi timeout.
                </p>
                <p className="muted">
                  Transaction mở lâu còn giữ "chân trời" xmin: VACUUM không dọn được các phiên bản dòng cũ phát sinh sau nó, bảng phình dần.
                </p>
              </>
            ),
            code: `${F}:@api`,
            log: log.warn('pool 10/10 bận · 37 request đang chờ connection'),
          },
          () => {
            s.api = 4;
            s.pool = 10;
            s.msg = { text: 'pg_stat_activity: 10 phiên "idle in transaction" > 4 s', tone: 'danger' };
          },
        );
      }
      if (fault === 'slowapi' && !tx) {
        r.step(
          {
            title: 'Giây thứ 2: không ai bị chặn…',
            note: (
              <p>
                Không có transaction mở, không có khoá giữ lâu: hoá đơn điện của An trừ tiền ngay, pool vẫn rảnh. Trông có vẻ autocommit "khoẻ" hơn.
                Nhưng hãy nhìn hộp Bất biến.
              </p>
            ),
            code: 'naive:@api',
            log: log.os('pool 0/10 bận · không ai chờ khoá'),
          },
          () => {
            s.api = 2;
            s.other = { sub: 'thanh toán hoá đơn của An', lines: ['UPDATE … WHERE id = 1', 'chạy ngay, không chờ khoá', 'pool vẫn rảnh'], tone: 'ok' };
          },
        );
      }

      r.step(
        {
          title: 'Phiên khác đọc đúng lúc này',
          note: tx ? (
            <p>
              Job báo cáo chạy <code>SELECT sum(balance)</code>. Đọc không bị khoá ghi chặn (MVCC), và nó chỉ thấy dữ liệu đã COMMIT: An{' '}
              {fmt(A0)}, Bình {fmt(B0)}, tổng {fmt(A0 + B0)}. Trạng thái dở dang của xid 1001 vô hình với thế giới: đó là chữ <b>I</b> (Isolation).
              Muốn hiểu sâu các mức cô lập, xem bài <a href="#/lesson/isolation-levels">Isolation levels</a>.
            </p>
          ) : (
            <p>
              Job báo cáo chạy <code>SELECT sum(balance)</code> và thấy <b>{fmt(A0 + B0 - amt)}</b>. Báo cáo cuối ngày chạy đúng khoảnh khắc này sẽ
              ghi nhận hệ thống thiếu {fmt(amt)}. Không có cô lập: mọi phiên đều thấy trạng thái nửa vời.
            </p>
          ),
          code: 'session.sql:20',
          log: tx ? log.ok(`phiên khác: sum = ${fmt(A0 + B0)}`) : log.warn(`phiên khác: sum = ${fmt(A0 + B0 - amt)}`),
        },
        () => {
          if (fault === 'slowapi') s.api = tx ? 4.5 : 3;
          else s.api = 0.04;
          s.acid.I = tx ? 'ok' : 'bad';
          s.other = tx
            ? { sub: 'báo cáo, đọc đã COMMIT', lines: [`An ${fmt(A0)} · Bình ${fmt(B0)}`, `tổng ${fmt(A0 + B0)} ✓`], tone: 'ok' }
            : { sub: 'báo cáo, đọc đã COMMIT', lines: [`An ${fmt(A0 - amt)} · Bình ${fmt(B0)}`, `tổng ${fmt(A0 + B0 - amt)} ✗`], tone: 'danger' };
        },
      );

      if (!tx) {
        r.step(
          {
            title: fault === 'slowapi' ? 'Cửa sổ 5 giây: chỉ cần một lần sập' : 'Cửa sổ 80 ms: nhỏ nhưng không bằng 0',
            note: (
              <p>
                Mỗi lượt chuyển có một khe {apiMs} mà dữ liệu đã COMMIT ở trạng thái sai. Với 200.000 lượt chuyển/ngày, mỗi lần deploy rolling (kill
                pod đang chạy) hay OOM kill gần như chắc chắn trúng vài lượt đang nằm trong khe. Thử Inputs "app sập giữa chừng" để xem hậu quả.
              </p>
            ),
            code: 'naive:@api',
            log: log.warn(`khe dở dang ${apiMs} / lượt chuyển`),
          },
          () => {
            if (fault === 'slowapi') s.api = 5;
          },
        );
      }

      r.step(
        {
          title: tx ? `Câu 3: cộng Bình ${fmt(amt)} (vẫn là bản tạm)` : `Câu 3: cộng Bình ${fmt(amt)} → tự COMMIT`,
          note: tx ? (
            <p>
              API trả "OK" sau {apiMs}. App cộng tiền Bình, cũng là phiên bản tạm của xid 1001 và khoá dòng Bình. Trong phiên này, tổng đã đúng; với
              thế giới bên ngoài, chưa có gì xảy ra.
            </p>
          ) : (
            <p>
              API trả "OK" sau {apiMs}. Câu cộng tiền Bình COMMIT, tổng tiền trở lại {fmt(A0 + B0)}. Lần này kết quả cuối đúng, nhưng chỉ vì không có
              gì hỏng trong khoảng giữa.
            </p>
          ),
          code: `${F}:@credit`,
          log: tx ? log.os(`UPDATE 1 · Bình: ${fmt(B0 + amt)} (xid 1001)`) : log.os('UPDATE 1 · COMMIT'),
        },
        () => {
          s.st[3] = 'done';
          s.st[4] = 'done';
          s.api = null;
          if (tx) {
            s.b.p = B0 + amt;
            s.b.lock = true;
            wal('UPD Bình', 'muted');
          } else {
            s.b.c = B0 + amt;
            wal('UPD Bình', 'ok');
            wal('COMMIT', 'ok');
          }
          s.other = null;
        },
      );

      if (tx) {
        r.step(
          {
            title: 'COMMIT: ghi WAL xuống đĩa rồi mới trả lời',
            note: (
              <>
                <p>
                  PostgreSQL ghi bản ghi COMMIT vào WAL và <code>fsync</code> xuống đĩa (khoảng 1 ms trên SSD), rồi mới trả <code>COMMIT</code> cho
                  app. Đúng khoảnh khắc đó, cả ba thay đổi cùng trở nên "thật" và khoá được nhả.
                </p>
                <p className="muted">
                  Trang dữ liệu (heap) có thể vẫn chỉ nằm trong shared buffers; không sao, vì WAL đủ để dựng lại chúng. Đây là chữ <b>D</b>{' '}
                  (Durability).
                </p>
              </>
            ),
            code: `${F}:@commit`,
            log: log.ok('COMMIT · WAL fsync 0.9 ms'),
          },
          () => {
            s.st[5] = 'done';
            s.a = { c: A0 - amt, p: null, lock: false };
            s.b = { c: B0 + amt, p: null, lock: false };
            s.tr = 'committed';
            s.xid = null;
            wal('COMMIT', 'muted');
            flushAll();
            s.acid.A = 'ok';
            s.acid.D = 'ok';
            s.conn = 'idle';
            s.connTone = 'ok';
            s.msg = { text: 'COMMIT xid 1001 · WAL đã fsync', tone: 'ok' };
          },
        );
        r.step(
          {
            title: fault === 'slowapi' ? 'Khoá nhả: giao dịch hoá đơn chạy tiếp sau 5 s' : 'Mọi phiên thấy cả ba thay đổi cùng lúc',
            note:
              fault === 'slowapi' ? (
                <p>
                  Giao dịch thanh toán hoá đơn của An được chạy tiếp, nhưng đã chờ gần 5 giây; nhiều request ngoài kia đã timeout. Không có gì sai
                  về dữ liệu, chỉ là hệ thống chậm và nghẽn vì một transaction giữ khoá trong lúc chờ mạng.
                </p>
              ) : (
                <p>
                  Phiên báo cáo chạy lại: An {fmt(A0 - amt)}, Bình {fmt(B0 + amt)}, transfers 1 dòng, tổng {fmt(A0 + B0)}. Không có thời điểm nào nó
                  thấy "đã trừ mà chưa cộng": trước COMMIT thấy toàn cũ, sau COMMIT thấy toàn mới.
                </p>
              ),
            code: 'session.sql:20',
            log: log.ok(`sum = ${fmt(A0 + B0)} · transfers 1 dòng`),
          },
          () => {
            s.other =
              fault === 'slowapi'
                ? { sub: 'thanh toán hoá đơn của An', lines: ['khoá được nhả sau 4,9 s', 'UPDATE 1 · COMMIT', 'trễ: ~5 s'], tone: 'kernel' }
                : { sub: 'báo cáo, đọc đã COMMIT', lines: [`An ${fmt(A0 - amt)} · Bình ${fmt(B0 + amt)}`, `tổng ${fmt(A0 + B0)} ✓`, 'transfers: 1 dòng'], tone: 'ok' };
          },
        );
        r.step(
          {
            title: 'Mất điện ngay sau COMMIT? Vẫn còn',
            note: (
              <p>
                Giả sử máy chủ database mất điện 1 ms sau khi trả COMMIT. Khi khởi động lại, PostgreSQL đọc WAL, thấy bản ghi COMMIT của xid 1001 và
                làm lại (redo) cả ba thay đổi. App đã báo "thành công" cho An thì dữ liệu chắc chắn còn. Chi tiết: bài{' '}
                <a href="#/lesson/wal-recovery">WAL &amp; khôi phục</a>.
              </p>
            ),
            code: 'session.sql:18',
            log: log.ok('redo xid 1001: INS, UPD An, UPD Bình'),
          },
          () => {
            s.msg = { text: 'crash recovery: redo xid 1001 (có COMMIT)', tone: 'ok' };
          },
        );
        r.step(
          {
            title: 'Trả connection về pool',
            note: (
              <p>
                Connection trở lại pool ở trạng thái <code>idle</code>, sạch sẽ. Tổng thời gian giữ connection: khoảng 5 ms cho SQL
                {fault === 'slowapi' ? ' cộng 5.000 ms chờ API' : ' cộng 80 ms chờ API'}. Thời gian giữ connection càng ngắn, pool nhỏ càng phục vụ
                được nhiều request (bài <a href="#/lesson/connection-pool">Connection pool</a>).
              </p>
            ),
            code: `${F}:@commit`,
            log: log.os('pool 0/10 bận'),
          },
          () => {
            s.pool = 0;
            s.msg = null;
            s.other = null;
          },
        );
      } else {
        r.step(
          {
            title: 'Xong: 3 câu, 3 lần COMMIT, 3 lần fsync',
            note: (
              <p>
                Kết quả cuối đúng: An {fmt(A0 - amt)}, Bình {fmt(B0 + amt)}. Nhưng hệ thống đã đi qua hai trạng thái trung gian sai mà ai cũng thấy được,
                và mỗi câu tự chờ fsync riêng. Code này "chạy đúng" trên máy dev hàng nghìn lần, rồi sai đúng vào ngày có sự cố.
              </p>
            ),
            code: 'naive:@done',
            log: log.ok(`An ${fmt(A0 - amt)} · Bình ${fmt(B0 + amt)} · 3 lần fsync`),
          },
          () => {
            s.acid.D = 'ok';
          },
        );
      }
    }
  }

  /* ===== Kiểm tra bất biến ===== */
  {
    const total = s.a.c + s.b.c;
    const trOk = s.tr === 'committed' ? s.a.c === A0 - amt && s.b.c === B0 + amt : s.a.c === A0 && s.b.c === B0;
    const good = total === A0 + B0 && trOk;
    r.step(
      {
        title: good ? 'Kiểm tra bất biến: đúng' : 'Kiểm tra bất biến: SAI',
        note: good ? (
          <p>
            Trên dữ liệu đã COMMIT: tổng {fmt(total)} (giữ nguyên), và{' '}
            {s.tr === 'committed' ? 'dòng transfers khớp đúng với số dư đã đổi' : 'không có dòng transfers nào, số dư cũng không đổi'}.{' '}
            {tx ? 'Transaction đảm bảo điều này kể cả khi có sự cố.' : 'Lần này đúng, nhưng chỉ vì không có sự cố.'}
          </p>
        ) : (
          <p>
            Trên dữ liệu đã COMMIT: tổng là {fmt(total)}
            {total !== A0 + B0 ? `, lệch ${fmt(Math.abs(A0 + B0 - total))}` : ''}; dòng transfers{' '}
            {s.tr === 'committed' ? 'nói tiền đã chuyển' : 'không có'} nhưng số dư {s.a.c === A0 ? 'không đổi' : 'chỉ đổi một nửa'}. Không có công cụ
            nào trong database tự sửa được: cần người đối soát và chạy SQL sửa tay.
          </p>
        ),
        code: 'session.sql:20',
        log: good ? log.ok(`sum = ${fmt(total)} ✓ · transfers khớp ✓`) : log.warn(`sum = ${fmt(total)} · transfers khớp: ${trOk ? '✓' : '✗'}`),
      },
      () => {
        s.st = s.st.map((x) => (x === 'run' ? 'wait' : x));
        s.api = null;
        s.acid.C = good ? (s.acid.C === 'idle' ? 'ok' : s.acid.C) : 'bad';
        if (good && s.acid.A === 'idle') s.acid.A = tx ? 'ok' : 'idle';
        s.other = { sub: 'kiểm tra cuối', lines: [`An ${fmt(s.a.c)} · Bình ${fmt(s.b.c)}`, `tổng ${fmt(total)} ${total === A0 + B0 ? '✓' : '✗'}`, `transfers khớp ${trOk ? '✓' : '✗'}`], tone: good ? 'ok' : 'danger' };
      },
    );
  }

  r.step(
    {
      title: 'ACID: bốn lời hứa của transaction',
      note: (
        <ul>
          <li>
            <b>A</b>tomicity: cả nhóm câu thành công, hoặc không câu nào để lại dấu vết (ROLLBACK, mất kết nối, crash đều huỷ trọn).
          </li>
          <li>
            <b>C</b>onsistency: từ trạng thái hợp lệ sang trạng thái hợp lệ. Database giữ ràng buộc (CHECK, FK, UNIQUE); bất biến nghiệp vụ là do{' '}
            <i>bạn</i> gói đúng các câu vào một transaction.
          </li>
          <li>
            <b>I</b>solation: phiên khác không thấy trạng thái nửa vời. Mức mặc định của PostgreSQL là Read Committed.
          </li>
          <li>
            <b>D</b>urability: COMMIT đã trả về thì sống qua crash, nhờ WAL được fsync trước.
          </li>
        </ul>
      ),
      code: 'session.sql:14-18',
      log: log.os(
        `ACID: ${(['A', 'C', 'I', 'D'] as Acid[]).map((k) => `${k} ${s.acid[k] === 'ok' ? '✓' : s.acid[k] === 'bad' ? '✗' : '·'}`).join(' · ')}`,
      ),
    },
    () => {
      s.other = null;
      s.msg = null;
    },
  );

  r.step(
    {
      title: 'Lỗi hay gặp 1: giữ transaction trong lúc chờ thứ khác',
      note: (
        <>
          <p>
            Gọi HTTP, gửi email, đọc file, chờ người dùng xác nhận… bên trong transaction là giữ khoá và giữ connection trong lúc database ngồi chơi.
            Hậu quả: request khác chờ khoá, pool cạn, VACUUM bị chặn, bảng phình.
          </p>
          <p>
            Cách sửa: gọi API <b>trước</b> BEGIN (kiểm tra gian lận xong mới mở transaction), giữ transaction chỉ vài ms. Đặt{' '}
            <code>idle_in_transaction_session_timeout</code> (vd 30 s) để PostgreSQL tự cắt phiên bỏ quên, và theo dõi{' '}
            <code>pg_stat_activity</code>.
          </p>
        </>
      ),
      code: 'session.sql:22-23',
      log: log.warn('idle in transaction > 5 s → cảnh báo'),
    },
    () => {
      s.msg = { text: "SELECT … FROM pg_stat_activity WHERE state LIKE 'idle in transaction%'", tone: 'muted' };
    },
  );

  r.step(
    {
      title: 'Lỗi hay gặp 2: bắt lỗi mà không ROLLBACK',
      note: (
        <>
          <p>
            Node: <code>catch (e) {'{'} log(e) {'}'}</code> rồi <code>client.release()</code>, connection về pool ở trạng thái aborted, request kế
            tiếp mượn nó nhận 25P02 cho mọi câu. Go: quên <code>Commit</code>/<code>Rollback</code> thì connection không bao giờ về pool (rò rỉ).
            Spring: mặc định chỉ ROLLBACK khi gặp <code>RuntimeException</code>; checked exception sẽ COMMIT phần đã chạy.
          </p>
          <p className="muted">Mẫu an toàn: defer/finally/using luôn ROLLBACK nếu chưa COMMIT, như code bên phải.</p>
        </>
      ),
      code: tx ? `${F}:@rollback` : 'naive:@done',
      log: log.warn('25P02 current transaction is aborted, commands ignored'),
    },
    () => {
      s.msg = null;
    },
  );

  r.step(
    {
      title: 'Lỗi hay gặp 3: BEGIN trên một connection, UPDATE trên connection khác',
      note: (
        <p>
          <code>pool.query("BEGIN")</code> rồi <code>pool.query("UPDATE …")</code> trông như transaction, nhưng mỗi lần <code>pool.query</code> có thể
          mượn một connection khác: BEGIN nằm ở connection #1, các UPDATE chạy autocommit ở #2, #3. Không có gì nguyên tử, còn #1 bị bỏ lại ở trạng
          thái <code>idle in transaction</code>. Luôn dùng đối tượng transaction/client của driver (<code>tx</code>, <code>client</code>,{' '}
          <code>@Transactional</code>).
        </p>
      ),
      code: tx ? `${F}:@begin` : 'naive:@insert',
      log: log.warn('BEGIN ở conn #1, UPDATE ở conn #2 → không có transaction'),
    },
    () => {},
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Bạn vừa chạy chế độ <b>{MODE_LABEL[mode]}</b> với sự cố <b>{FAULT_LABEL[fault]}</b>.{' '}
            {tx
              ? 'Transaction biến ba câu thành một đơn vị: sự cố ở đâu cũng không để lại trạng thái nửa vời, và COMMIT đã trả về thì không mất.'
              : 'Không có transaction, mỗi câu tự COMMIT: chỉ cần một sự cố giữa chừng là dữ liệu đã COMMIT sai vĩnh viễn.'}
          </p>
          <p>
            Thử đổi Inputs: <b>Chế độ</b> giữa autocommit và transaction với cùng một <b>Sự cố</b> để so sánh hộp Bất biến; chọn "API chậm 5 s" với
            transaction để thấy cái giá của transaction dài. Đọc tiếp: <a href="#/lesson/isolation-levels">Isolation levels</a> (khi hai transaction
            cùng chạy), <a href="#/lesson/wallet-transfer">Chuyển tiền trong ví</a> (lost update, deadlock).
          </p>
        </>
      ),
      code: tx ? `${F}:@begin,@commit` : 'naive:@insert,@credit',
      log: log.ok(`${MODE_LABEL[mode]} · ${FAULT_LABEL[fault]}`),
    },
    () => {},
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const ST_ICON: Record<StmtSt, string> = { wait: '○', run: '▶', done: '✓', fail: '✗', skip: '–' };
const ST_COLOR: Record<StmtSt, string> = {
  wait: 'var(--muted)',
  run: 'var(--c-app)',
  done: 'var(--c-ok)',
  fail: 'var(--c-danger)',
  skip: 'var(--muted)',
};

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const mode = pick<Mode>(inputs.mode, ['auto', 'tx'], 'tx');
  const fault = pick<Fault>(inputs.fault, ['none', 'crash', 'constraint', 'slowapi'], 'none');
  const tx = mode === 'tx';
  const amt = fault === 'constraint' ? 1_200_000 : 500_000;
  const ac = tx ? '' : ' → COMMIT';
  const labels = [
    tx ? 'BEGIN' : '(không có BEGIN)',
    `INSERT transfers${ac}`,
    `UPDATE An −${fmt(amt)}${ac}`,
    `gọi API (${fault === 'slowapi' ? '5 s' : '80 ms'})`,
    `UPDATE Bình +${fmt(amt)}${ac}`,
    tx ? (s.st[5] === 'fail' ? 'ROLLBACK (huỷ cả nhóm)' : 'COMMIT') : '(không có COMMIT chung)',
  ];
  const total = s.a.c + s.b.c;
  const trOk = s.tr === 'committed' ? s.a.c === A0 - amt && s.b.c === B0 + amt : s.a.c === A0 && s.b.c === B0;
  const lockCell = (x: Acct) => (x.lock ? <b style={{ color: 'var(--c-danger)' }}>khoá</b> : <span style={{ color: 'var(--muted)' }}>·</span>);
  const pend = (x: Acct) => (x.p === null ? <span style={{ color: 'var(--muted)' }}>·</span> : <b style={{ color: 'var(--c-app)' }}>{fmt(x.p)}</b>);
  const trState: Record<S['tr'], string> = {
    none: '',
    pending: 'chưa COMMIT (vô hình)',
    committed: 'đã COMMIT',
    gone: 'đã huỷ',
  };
  const acidName: Record<Acid, string> = { A: 'Atomicity', C: 'Consistency', I: 'Isolation', D: 'Durability' };
  let ax = 132;

  return (
    <Stage label="Transaction và ACID: chuyển tiền">
      <Label x={20} y={34} size={20} weight={700}>
        Chuyển {fmt(amt)}: An → Bình
      </Label>
      <Pill x={940 - textWidth(MODE_LABEL[mode]) - 14} y={20} text={MODE_LABEL[mode]} tone={tx ? 'ok' : 'kernel'} solid />
      <Pill
        x={940 - textWidth(MODE_LABEL[mode]) - 14 - 10 - textWidth(FAULT_LABEL[fault]) - 14}
        y={20}
        text={FAULT_LABEL[fault]}
        tone={fault === 'none' ? 'muted' : 'danger'}
      />

      {/* App */}
      <Box x={20} y={56} w={270} h={250} title="App server" sub={s.conn} tone={s.appDown ? 'danger' : 'app'} active={!s.appDown} dim={s.appDown}>
        <Html x={10} y={48} w={250} h={160}>
          <div style={{ fontSize: 14, lineHeight: 1.55 }}>
            {labels.map((t, i) => (
              <div key={i} style={{ color: s.st[i] === 'wait' || s.st[i] === 'skip' ? 'var(--muted)' : 'var(--text)', whiteSpace: 'nowrap' }}>
                <span style={{ color: ST_COLOR[s.st[i]], fontWeight: 700, display: 'inline-block', width: 18 }}>{ST_ICON[s.st[i]]}</span>
                {t}
              </div>
            ))}
          </div>
        </Html>
        <Pill x={12} y={218} text={`pool: ${s.pool}/10 bận`} tone={s.pool >= 10 ? 'danger' : s.pool > 0 ? 'app' : 'muted'} solid={s.pool >= 10} />
      </Box>
      {s.appDown && (
        <g>
          <rect x={150} y={266} width={130} height={32} rx={9} className="tone-danger" style={{ fill: 'var(--tone)', opacity: 0.92 }} />
          <text x={215} y={287} textAnchor="middle" className="label" fontSize={15} fontWeight={700} style={{ fill: 'var(--bg)' }}>
            SẬP · SIGKILL
          </text>
        </g>
      )}

      {/* API */}
      <Box
        x={20}
        y={320}
        w={270}
        h={72}
        title="API chống gian lận"
        sub={s.api === null ? (fault === 'slowapi' ? 'mỗi lần gọi: 5 s' : 'mỗi lần gọi: 80 ms') : 'đang chờ phản hồi…'}
        tone={s.api !== null ? (fault === 'slowapi' ? 'danger' : 'dns') : 'muted'}
        active={s.api !== null}
      >
        {s.api !== null && (
          <g>
            <rect x={12} y={50} width={246} height={10} rx={5} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)' }} />
            <rect
              x={12}
              y={50}
              width={Math.max(6, 246 * Math.min(1, s.api / (fault === 'slowapi' ? 5 : 0.08)))}
              height={10}
              rx={5}
              className={fault === 'slowapi' ? 'tone-danger' : 'tone-dns'}
              style={{ fill: 'var(--tone)' }}
            />
          </g>
        )}
      </Box>

      {/* PostgreSQL */}
      <Box x={310} y={56} w={390} h={336} title="PostgreSQL" sub={s.xid ? `xid ${s.xid} đang mở (chưa COMMIT)` : 'không có transaction dở dang'} tone="kernel">
        <Html x={12} y={48} w={366} h={112}>
          <MiniTable
            title="accounts"
            tone="kernel"
            head={['id', 'chủ', 'đã commit', 'trong tx', 'khoá']}
            rows={[
              [1, 'An', <b key="a" style={{ color: s.a.c !== A0 ? 'var(--c-danger)' : undefined }}>{fmt(s.a.c)}</b>, pend(s.a), lockCell(s.a)],
              [2, 'Bình', <b key="b" style={{ color: s.b.c !== B0 ? 'var(--c-ok)' : undefined }}>{fmt(s.b.c)}</b>, pend(s.b), lockCell(s.b)],
            ]}
            highlight={[s.a.lock || s.a.p !== null ? 0 : -1, s.b.lock || s.b.p !== null ? 1 : -1].filter((i) => i >= 0)}
          />
        </Html>
        <Html x={12} y={168} w={366} h={86}>
          <MiniTable
            title="transfers"
            tone="kernel"
            head={['id', 'từ → tới', 'amount', 'trạng thái']}
            rows={
              s.tr === 'none'
                ? []
                : [
                    [
                      <span key="i" style={{ textDecoration: s.tr === 'gone' ? 'line-through' : undefined }}>1</span>,
                      <span key="f" style={{ textDecoration: s.tr === 'gone' ? 'line-through' : undefined }}>An → Bình</span>,
                      <span key="m" style={{ textDecoration: s.tr === 'gone' ? 'line-through' : undefined }}>{fmt(amt)}</span>,
                      <b
                        key="s"
                        style={{
                          color: s.tr === 'pending' ? 'var(--c-app)' : s.tr === 'gone' ? 'var(--muted)' : trOk ? 'var(--c-ok)' : 'var(--c-danger)',
                        }}
                      >
                        {trState[s.tr]}
                      </b>,
                    ],
                  ]
            }
            empty="(trống)"
          />
        </Html>
        <Html x={12} y={264} w={366} h={62}>
          <div
            style={{
              height: '100%',
              border: '1.5px dashed var(--line-2)',
              borderRadius: 8,
              padding: '4px 8px',
              fontFamily: 'var(--mono)',
              fontSize: 11.5,
              lineHeight: 1.35,
              color: s.msg ? `var(--c-${s.msg.tone === 'muted' ? 'muted' : s.msg.tone})` : 'var(--muted)',
            }}
          >
            {s.msg ? s.msg.text : 'CHECK (balance >= 0) · isolation: read committed'}
          </div>
        </Html>
      </Box>

      {/* Phiên khác */}
      <Box x={720} y={56} w={220} h={190} title="Phiên khác" sub={s.other ? s.other.sub : 'chưa làm gì'} tone={s.other ? s.other.tone : 'muted'} active={!!s.other}>
        {(s.other?.lines ?? []).map((l, i) => (
          <text key={i} x={12} y={70 + i * 26} className="label" fontSize={14.5}>
            {l}
          </text>
        ))}
      </Box>

      {/* Bất biến */}
      <Box x={720} y={260} w={220} h={132} title="Bất biến (đã COMMIT)" sub={`tổng phải = ${fmt(A0 + B0)}`} tone={total === A0 + B0 && trOk ? 'ok' : 'danger'}>
        <text x={12} y={70} className="label" fontSize={15} style={{ fill: total === A0 + B0 ? 'var(--c-ok)' : 'var(--c-danger)' }}>
          tổng: {fmt(total)} {total === A0 + B0 ? '✓' : '✗'}
        </text>
        <text x={12} y={98} className="label" fontSize={15} style={{ fill: trOk ? 'var(--c-ok)' : 'var(--c-danger)' }}>
          transfers khớp số dư {trOk ? '✓' : '✗'}
        </text>
      </Box>

      {/* WAL */}
      <Label x={20} y={430} size={15} weight={600}>
        WAL
      </Label>
      <Slots x={64} y={410} items={s.wal} capacity={6} slotW={96} slotH={30} tone="muted" />
      <Label x={668} y={423} size={13} tone="muted">
        xám: RAM (WAL buffer)
      </Label>
      <Label x={668} y={441} size={13} tone="ok">
        xanh: đã fsync xuống đĩa
      </Label>
      <Label x={668} y={459} size={13} tone="danger">
        đỏ: không COMMIT → bỏ
      </Label>

      {/* ACID */}
      <Label x={20} y={512} size={15} weight={600}>
        ACID:
      </Label>
      {(['A', 'C', 'I', 'D'] as Acid[]).map((k) => {
        const st = s.acid[k];
        const text = `${st === 'ok' ? '✓' : st === 'bad' ? '✗' : '·'} ${k} ${acidName[k]}`;
        const x = ax - 60;
        ax += textWidth(text) + 14 + 12;
        return <Pill key={k} x={x} y={497} text={text} tone={st === 'ok' ? 'ok' : st === 'bad' ? 'danger' : 'muted'} solid={st !== 'idle'} />;
      })}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần transaction?</h2>
      <p>
        Gần như mọi nghiệp vụ backend ghi nhiều hơn một dòng: tạo đơn (orders + order_items + trừ tồn kho), chuyển tiền (hai số dư + một dòng lịch
        sử), đăng ký (users + profiles). Giữa các câu lệnh, dữ liệu luôn có những khoảnh khắc dở dang. Nếu app sập, mất kết nối, hay một câu bị
        ràng buộc từ chối đúng lúc đó, phần đã chạy nằm lại vĩnh viễn. Transaction cho phép bạn nói với database: "nhóm câu này là một đơn vị".
      </p>

      <h2>Cách hoạt động trong PostgreSQL</h2>
      <ol>
        <li>
          <code>BEGIN</code> mở transaction trên <b>một connection</b>. Không có BEGIN thì mỗi câu tự là một transaction (autocommit).
        </li>
        <li>
          Mỗi câu ghi tạo phiên bản dòng mới gắn mã transaction (xid), giữ phiên bản cũ cho người khác đọc (MVCC, bài{' '}
          <a href="#/lesson/mvcc">MVCC</a>). Dòng bị sửa được khoá ghi tới khi transaction kết thúc.
        </li>
        <li>Thay đổi được ghi vào WAL (nhật ký ghi trước). Lúc này chưa cần xuống đĩa.</li>
        <li>
          <code>COMMIT</code>: ghi bản ghi COMMIT vào WAL, fsync, rồi trả lời. Từ đây mọi phiên mới thấy cả nhóm thay đổi; khoá được nhả.
        </li>
        <li>
          <code>ROLLBACK</code>, lỗi, mất kết nối hay crash trước COMMIT: transaction bị coi là huỷ, các phiên bản dòng của nó vô hình mãi mãi và
          được VACUUM dọn sau.
        </li>
      </ol>

      <h2>So sánh: autocommit và transaction</h2>
      <table>
        <thead>
          <tr>
            <th>Tình huống</th>
            <th>Autocommit (3 câu rời)</th>
            <th>BEGIN … COMMIT</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Không sự cố</td>
            <td>Đúng, nhưng có 2 trạng thái trung gian sai ai cũng thấy</td>
            <td>Đúng, không ai thấy trạng thái trung gian</td>
          </tr>
          <tr>
            <td>App sập giữa chừng</td>
            <td>Mất tiền: đã trừ, chưa cộng</td>
            <td>PostgreSQL tự ROLLBACK, không mất gì</td>
          </tr>
          <tr>
            <td>Vi phạm CHECK ở câu 2</td>
            <td>Câu 1 đã COMMIT: sổ cái có giao dịch ma</td>
            <td>ROLLBACK cả nhóm</td>
          </tr>
          <tr>
            <td>Gọi API chậm ở giữa</td>
            <td>Không giữ khoá, nhưng dữ liệu sai suốt thời gian chờ</td>
            <td>Dữ liệu đúng, nhưng giữ khoá và connection: phải đưa API ra ngoài</td>
          </tr>
          <tr>
            <td>Số lần fsync</td>
            <td>3</td>
            <td>1</td>
          </tr>
        </tbody>
      </table>

      <h2>ACID, nói cho chính xác</h2>
      <ul>
        <li>
          <b>Atomicity</b> không liên quan tới đồng thời; nó là "huỷ được trọn vẹn". Đây là chữ quan trọng nhất của bài này.
        </li>
        <li>
          <b>Consistency</b> một nửa là của database (ràng buộc: CHECK, FK, UNIQUE, NOT NULL; xem bài{' '}
          <a href="#/lesson/schema-design">Thiết kế schema</a>), một nửa là của app (gói đúng các câu vào một transaction để giữ bất biến nghiệp vụ).
        </li>
        <li>
          <b>Isolation</b> có nhiều mức. Read Committed (mặc định của PostgreSQL) chặn đọc dữ liệu chưa COMMIT, nhưng hai transaction đọc-rồi-ghi
          cùng lúc vẫn có thể ghi đè nhau (lost update). Xem <a href="#/lesson/isolation-levels">Isolation levels</a> và{' '}
          <a href="#/lesson/wallet-transfer">Chuyển tiền trong ví</a>.
        </li>
        <li>
          <b>Durability</b> nhờ WAL + fsync khi COMMIT (<code>synchronous_commit = on</code>, mặc định). Đặt <code>off</code> thì COMMIT nhanh hơn
          nhưng có thể mất vài trăm ms giao dịch cuối khi crash (không hỏng dữ liệu, chỉ mất). Xem <a href="#/lesson/wal-recovery">WAL &amp; khôi
          phục</a>.
        </li>
      </ul>

      <h2>Lỗi hay gặp &amp; hiểu nhầm</h2>
      <ul>
        <li>
          <b>Quên transaction</b> vì "trên máy dev chạy đúng". Sự cố giữa chừng hiếm trên máy dev, nhưng với hàng trăm nghìn request/ngày và deploy
          liên tục thì chắc chắn xảy ra.
        </li>
        <li>
          <b>Gọi mạng trong transaction</b> (HTTP, Kafka, email). Vừa giữ khoá/connection lâu, vừa không nguyên tử thật: email đã gửi thì
          ROLLBACK không thu hồi được. Muốn ghi DB và gửi message nhất quán, dùng <a href="#/lesson/transactional-outbox">Transactional outbox</a>.
        </li>
        <li>
          <b>Bắt lỗi mà không ROLLBACK</b>: connection về pool ở trạng thái aborted (25P02), hoặc bị rò rỉ không về pool.
        </li>
        <li>
          <b>BEGIN qua pool</b>: <code>pool.query("BEGIN")</code> rồi <code>pool.query(...)</code> chạy trên các connection khác nhau.
        </li>
        <li>
          <b>Spring <code>@Transactional</code> không có tác dụng</b> khi gọi từ chính class đó (self-invocation bỏ qua proxy); còn khi ném checked
          exception thì mặc định vẫn COMMIT (cần <code>rollbackFor</code>).
        </li>
        <li>
          <b>Transaction quá dài</b> (job batch cập nhật 10 triệu dòng trong một transaction): giữ khoá lâu, chặn VACUUM, replica lag. Chia lô
          1.000–10.000 dòng, mỗi lô một transaction.
        </li>
        <li>
          <b>Retry mù</b>: COMMIT thành công nhưng response mất, client gửi lại → chuyển hai lần. Cần{' '}
          <a href="#/lesson/idempotency-key">idempotency key</a>.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`-- Hai cửa sổ psql. Cửa sổ 1:
BEGIN;
UPDATE accounts SET balance = balance - 500000 WHERE id = 1;
SELECT txid_current_if_assigned();     -- đã có xid

-- Cửa sổ 2: không thấy thay đổi chưa COMMIT, và UPDATE cùng dòng thì chờ
SELECT balance FROM accounts WHERE id = 1;           -- vẫn 1000000
UPDATE accounts SET balance = balance - 1 WHERE id = 1;   -- treo...

-- Cửa sổ 3: ai đang giữ, ai đang chờ
SELECT pid, state, wait_event_type, wait_event, now() - xact_start AS tuoi
FROM pg_stat_activity WHERE datname = current_database();
SELECT pid, pg_blocking_pids(pid) FROM pg_stat_activity
WHERE cardinality(pg_blocking_pids(pid)) > 0;

-- Phòng thủ
ALTER DATABASE shop SET idle_in_transaction_session_timeout = '30s';
ALTER DATABASE shop SET lock_timeout = '3s';`}</code>
      </pre>
      <p>
        Ở cửa sổ 1, cố chạy một câu sai (<code>SELECT 1/0;</code>) rồi một câu đúng bất kỳ: bạn sẽ thấy lỗi 25P02. Chỉ <code>ROLLBACK</code> mới
        đưa phiên về trạng thái bình thường.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'transactions-acid',
  section: 'db',
  order: 522,
  level: 'Fresher',
  title: 'Transaction & ACID: COMMIT, ROLLBACK',
  short: 'Transaction & ACID',
  summary:
    'Chuyển tiền gồm hai câu UPDATE, sập giữa chừng thì sao? BEGIN, COMMIT, ROLLBACK, bốn tính chất ACID, và lỗi hay gặp khi quên transaction hoặc giữ transaction quá lâu.',
  code: [
    { name: 'transfer', lang: 'go', source: '', variants: TX, caption: 'Đúng: một nghiệp vụ trong một transaction' },
    { name: 'naive', lang: 'go', source: '', variants: NAIVE, caption: 'Ngây thơ: autocommit từng câu' },
    { name: 'session.sql', lang: 'sql', source: SESSION_SQL, caption: 'Schema và phiên SQL tương đương' },
  ],
  inputs: [
    {
      key: 'mode',
      label: 'Chế độ',
      type: 'select',
      options: [
        { value: 'auto', label: 'Autocommit: mỗi câu tự COMMIT' },
        { value: 'tx', label: 'Transaction: BEGIN … COMMIT' },
      ],
    },
    {
      key: 'fault',
      label: 'Sự cố',
      type: 'select',
      options: [
        { value: 'none', label: 'Không có sự cố' },
        { value: 'crash', label: 'App sập giữa hai UPDATE' },
        { value: 'constraint', label: 'Vi phạm CHECK (chuyển quá số dư)' },
        { value: 'slowapi', label: 'Gọi API chậm 5 s giữa transaction' },
      ],
    },
  ],
  defaults: { mode: 'tx', fault: 'none' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'App / bản tạm trong transaction' },
    { tone: 'kernel', label: 'PostgreSQL' },
    { tone: 'ok', label: 'Đã COMMIT / đúng' },
    { tone: 'danger', label: 'Lỗi / bị huỷ / bất biến sai' },
    { tone: 'muted', label: 'Chưa xảy ra / trong RAM' },
  ],
};

export default lesson;
