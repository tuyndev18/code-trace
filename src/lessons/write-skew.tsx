import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Tx = 't1' | 't2';
type Mode = 'rc' | 'rr' | 'ser' | 'lock';

interface Stmt {
  text: string;
  res?: string;
  tone?: Tone;
}

interface S {
  committed: Record<string, boolean>;
  /** Ghi chưa commit của từng transaction. */
  pending: Record<Tx, Record<string, boolean>>;
  /** Snapshot (hoặc giá trị mới nhất) mà từng transaction nhìn thấy. */
  sees: Record<Tx, Record<string, boolean> | null>;
  stmts: Record<Tx, Stmt[]>;
  state: Record<Tx, 'idle' | 'open' | 'wait' | 'done' | 'abort'>;
  focus: Tx | null;
  locks: { row: string; owner: Tx }[];
  waiting: string | null;
  siread: Record<Tx, string[]>;
  edges: { from: Tx; to: Tx; row: string }[];
  decisions: Record<Tx, string>;
  attempt: number;
  verdict: 'ok' | 'broken' | null;
}

const DOCTORS = ['Alice', 'Bob', 'Carol'];
const WHO: Record<Tx, string> = { t1: 'Alice', t2: 'Bob' };
const TNAME: Record<Tx, string> = { t1: 'T1', t2: 'T2' };

const MODE_NAME: Record<Mode, string> = {
  rc: 'READ COMMITTED',
  rr: 'REPEATABLE READ (snapshot isolation)',
  ser: 'SERIALIZABLE (SSI)',
  lock: 'READ COMMITTED + SELECT … FOR UPDATE',
};

const CODE: CodeFile['variants'] = {
  go: {
    file: 'oncall.go',
    source: `func goOffCall(ctx context.Context, db *pgxpool.Pool, me string, level pgx.TxIsoLevel, lockRows bool) error { «fn»
	return pgx.BeginTxFunc(ctx, db, pgx.TxOptions{IsoLevel: level}, func(tx pgx.Tx) error { // BEGIN «fn,begin»
		q := "SELECT name FROM doctors WHERE shift_id = 1234 AND on_call" «fn,select»
		if lockRows { «fn,select,lock»
			q += " FOR UPDATE" «fn,select,lock»
		} «fn,select»
		rows, _ := tx.Query(ctx, q) «fn,select,query»
		names, _ := pgx.CollectRows(rows, pgx.RowTo[string]) «fn,select»
		if len(names) >= 2 { // còn người khác trực «fn,check»
			_, err := tx.Exec(ctx, "UPDATE doctors SET on_call = false "+ «fn,update»
				"WHERE shift_id = 1234 AND name = $1", me) «fn,update»
			return err «fn,update»
		}
		return nil «fn»
	}) // callback trả nil → COMMIT, trả lỗi → ROLLBACK «fn,commit»
}

func withRetry(fn func() error) error {
	for attempt := 0; attempt < 5; attempt++ { «retry»
		err := fn() «retry»
		var pg *pgconn.PgError
		if !errors.As(err, &pg) || (pg.Code != "40001" && pg.Code != "40P01") { return err } «retry,catch»
		time.Sleep(time.Duration(rand.Float64()*50*float64(int(1)<<attempt)) * time.Millisecond) // backoff ngắn, có jitter «catch»
		// rồi chạy lại từ đầu «catch»
	}
	return errors.New("thử lại quá nhiều lần")
}

// Hai request tới gần như cùng lúc: «callers»
//   Alice bấm "xin nghỉ": withRetry(func() error { return goOffCall(ctx, db, "Alice", LEVEL, LOCK) }) «callers»
//   Bob bấm "xin nghỉ":   withRetry(func() error { return goOffCall(ctx, db, "Bob", LEVEL, LOCK) }) «callers»
`,
  },
  node: {
    file: 'oncall.ts',
    source: `async function goOffCall(pool: Pool, me: string, level: string, lockRows: boolean) { «fn»
  const tx = await pool.connect(); «fn»
  try { «fn»
    await tx.query("BEGIN ISOLATION LEVEL " + level);           // BEGIN «fn,begin»
    const { rows } = await tx.query( «fn,select,query»
      "SELECT name FROM doctors" + «fn,select»
      " WHERE shift_id = 1234 AND on_call" + «fn,select»
      (lockRows ? " FOR UPDATE" : "")); «fn,select,lock»
    if (rows.length >= 2)                                       // còn người khác trực «fn,check»
      await tx.query( «fn,update»
        "UPDATE doctors SET on_call = false" + «fn,update»
        " WHERE shift_id = 1234 AND name = $1", [me]); «fn,update»
    await tx.query("COMMIT");                                   // COMMIT «fn,commit»
  } catch (e) { await tx.query("ROLLBACK"); throw e; } finally { tx.release(); } «fn»
}

async function withRetry(fn: () => Promise<void>) {
  for (let attempt = 0; attempt < 5; attempt++) { «retry»
    try { «retry»
      return await fn(); «retry»
    } catch (e: any) {
      if (e.code !== "40001" && e.code !== "40P01") throw e;   // serialization / deadlock «catch»
      await sleep(Math.random() * 50 * 2 ** attempt);           // backoff ngắn, có jitter «catch»
    }                                                           // rồi chạy lại từ đầu «catch»
  }
  throw new Error("thử lại quá nhiều lần");
}

// Hai request tới gần như cùng lúc: «callers»
//   Alice bấm "xin nghỉ": withRetry(() => goOffCall(pool, "Alice", LEVEL, LOCK)) «callers»
//   Bob bấm "xin nghỉ":   withRetry(() => goOffCall(pool, "Bob",   LEVEL, LOCK)) «callers»
`,
  },
  java: {
    file: 'OnCallService.java',
    source: `void goOffCall(String me, int isolation, boolean lockRows) { «fn»
  TransactionTemplate tx = new TransactionTemplate(txManager); «fn»
  tx.setIsolationLevel(isolation);           // ISOLATION_SERIALIZABLE, _REPEATABLE_READ… «fn»
  tx.executeWithoutResult(status -> {        // BEGIN «fn,begin»
    List<String> rows = jdbc.queryForList( «fn,select,query»
        "SELECT name FROM doctors" + «fn,select»
        " WHERE shift_id = 1234 AND on_call" + «fn,select»
        (lockRows ? " FOR UPDATE" : ""), String.class); «fn,select,lock»
    if (rows.size() >= 2)                    // còn người khác trực «fn,check»
      jdbc.update( «fn,update»
          "UPDATE doctors SET on_call = false" + «fn,update»
          " WHERE shift_id = 1234 AND name = ?", me); «fn,update»
  });                                        // lambda chạy xong → COMMIT «fn,commit»
}

void withRetry(Runnable fn) {                // hoặc @Retryable của Spring Retry
  for (int attempt = 0; attempt < 5; attempt++) { «retry»
    try { «retry»
      fn.run(); return; «retry»
    } catch (ConcurrencyFailureException e) {                  // Spring dịch 40001, 40P01 «catch»
      sleep((long) (Math.random() * 50 * (1 << attempt)));     // backoff ngắn, có jitter «catch»
    }                                                           // rồi chạy lại từ đầu «catch»
  }
  throw new IllegalStateException("thử lại quá nhiều lần");
}

// Hai request tới gần như cùng lúc: «callers»
//   Alice bấm "xin nghỉ": withRetry(() -> goOffCall("Alice", LEVEL, LOCK)) «callers»
//   Bob bấm "xin nghỉ":   withRetry(() -> goOffCall("Bob",   LEVEL, LOCK)) «callers»
`,
  },
  csharp: {
    file: 'OnCall.cs',
    source: `async Task GoOffCall(NpgsqlDataSource db, string me, IsolationLevel level, bool lockRows) { «fn»
    await using var conn = await db.OpenConnectionAsync(); «fn»
    await using var tx = await conn.BeginTransactionAsync(level);   // BEGIN «fn,begin»
    var rows = (await conn.QueryAsync<string>( «fn,select,query»
        "SELECT name FROM doctors" + «fn,select»
        " WHERE shift_id = 1234 AND on_call" + «fn,select»
        (lockRows ? " FOR UPDATE" : ""), transaction: tx)).ToList(); «fn,select,lock»
    if (rows.Count >= 2)                                            // còn người khác trực «fn,check»
        await conn.ExecuteAsync( «fn,update»
            "UPDATE doctors SET on_call = false" + «fn,update»
            " WHERE shift_id = 1234 AND name = @me", new { me }, tx); «fn,update»
    await tx.CommitAsync();                                         // COMMIT «fn,commit»
}

async Task WithRetry(Func<Task> fn) {                               // hoặc Polly
    for (var attempt = 0; attempt < 5; attempt++) { «retry»
        try { «retry»
            await fn(); return; «retry»
        } catch (PostgresException e) when (e.SqlState is "40001" or "40P01") { «catch»
            await Task.Delay((int)(Random.Shared.NextDouble() * 50 * (1 << attempt))); // backoff ngắn, có jitter «catch»
        }                                                            // rồi chạy lại từ đầu «catch»
    }
    throw new InvalidOperationException("thử lại quá nhiều lần");
}

// Hai request tới gần như cùng lúc: «callers»
//   Alice bấm "xin nghỉ": await WithRetry(() => GoOffCall(db, "Alice", LEVEL, LOCK)); «callers»
//   Bob bấm "xin nghỉ":   await WithRetry(() => GoOffCall(db, "Bob",   LEVEL, LOCK)); «callers»
`,
  },
  rust: {
    file: 'oncall.rs',
    source: `async fn go_off_call(db: &PgPool, me: &str, level: &str, lock_rows: bool) -> sqlx::Result<()> { «fn»
    let mut tx = db.begin().await?;                                  // BEGIN «fn,begin»
    sqlx::query(&format!("SET TRANSACTION ISOLATION LEVEL {level}")).execute(&mut *tx).await?; «fn,begin»
    let rows: Vec<(String,)> = sqlx::query_as(&format!( «fn,select,query»
        "SELECT name FROM doctors WHERE shift_id = 1234 AND on_call{}", «fn,select»
        if lock_rows { " FOR UPDATE" } else { "" })) «fn,select,lock»
        .fetch_all(&mut *tx).await?; «fn,select»
    if rows.len() >= 2 {                                             // còn người khác trực «fn,check»
        sqlx::query("UPDATE doctors SET on_call = false WHERE shift_id = 1234 AND name = $1") «fn,update»
            .bind(me).execute(&mut *tx).await?; «fn,update»
    }
    tx.commit().await                                                // COMMIT «fn,commit»
}

async fn with_retry<F: Fn() -> Fut, Fut: Future<Output = sqlx::Result<()>>>(f: F) -> anyhow::Result<()> {
    for attempt in 0..5 { «retry»
        match f().await { «retry»
            Ok(()) => return Ok(()), «retry»
            Err(sqlx::Error::Database(e)) if matches!(e.code().as_deref(), Some("40001" | "40P01")) => { «catch»
                sleep(Duration::from_millis((rand::random::<f64>() * 50.0 * 2f64.powi(attempt)) as u64)).await; // backoff, jitter «catch»
            }                                                         // rồi chạy lại từ đầu «catch»
            Err(e) => return Err(e.into()),
        }
    }
    anyhow::bail!("thử lại quá nhiều lần")
}

// Hai request tới gần như cùng lúc: «callers»
//   Alice bấm "xin nghỉ": with_retry(|| go_off_call(&db, "Alice", LEVEL, LOCK)).await «callers»
//   Bob bấm "xin nghỉ":   with_retry(|| go_off_call(&db, "Bob",   LEVEL, LOCK)).await «callers»
`,
  },
};


const onCount = (m: Record<string, boolean>) => DOCTORS.filter((d) => m[d]).length;

function build(inputs: Record<string, unknown>) {
  const raw = String(inputs.mode ?? 'rr');
  const mode: Mode = raw === 'rc' || raw === 'ser' || raw === 'lock' ? raw : 'rr';
  const MN = MODE_NAME[mode];
  const lockRows = mode === 'lock';
  const selText = lockRows ? 'SELECT … FOR UPDATE' : 'SELECT ai đang trực';

  const r = recorder<S>({
    committed: { Alice: true, Bob: true, Carol: false },
    pending: { t1: {}, t2: {} },
    sees: { t1: null, t2: null },
    stmts: { t1: [], t2: [] },
    state: { t1: 'idle', t2: 'idle' },
    focus: null,
    locks: [],
    waiting: null,
    siread: { t1: [], t2: [] },
    edges: [],
    decisions: { t1: '', t2: '' },
    attempt: 1,
    verdict: null,
  });
  const s = r.state;
  const onRows = (m: Record<string, boolean>) => DOCTORS.filter((d) => m[d]);

  /* 0 */
  r.step({
    title: 'Ca trực 1234: luật "luôn có ít nhất 1 bác sĩ trực"',
    note: (
      <>
        <p>
          Bảng <code>doctors</code>: Alice và Bob đang trực ca 1234, Carol nghỉ. Bệnh viện có luật: <b>lúc nào cũng phải có ≥ 1 người trực</b>.
          Ứng dụng cho bác sĩ bấm "xin nghỉ", và code kiểm tra: nếu hiện có ≥ 2 người trực (tức còn người khác) thì cho nghỉ.
        </p>
        <p>
          Luật này nằm ở <b>ứng dụng</b>, trải trên nhiều hàng. Database không có ràng buộc nào tự bảo vệ nó (CHECK chỉ nhìn được một hàng).
          Chế độ đang mô phỏng: <b>{MN}</b>.
        </p>
      </>
    ),
    code: 'oncall:@check',
    log: log.app(`mode=${MN}`),
  });

  r.step({
    title: 'Code: kiểm tra trước, ghi sau',
    note: (
      <>
        <p>
          Hàm xin nghỉ trực (<code>goOffCall</code>) làm ba việc trong một transaction: <b>đọc</b> danh sách người đang trực, <b>quyết định</b> ở phía ứng
          dụng (còn ≥ 2 người trực?), rồi <b>ghi</b> hàng của chính mình. Mẫu "check-then-act" này xuất hiện khắp nơi: đặt phòng,
          rút tiền, nhận mã giảm giá.
        </p>
        <p>
          Câu hỏi: transaction có đảm bảo rằng lúc ghi, điều kiện vừa kiểm tra <i>vẫn còn đúng</i> không?
          {lockRows ? ' Ở chế độ này, câu SELECT có thêm FOR UPDATE.' : ''}
        </p>
      </>
    ),
    code: 'oncall:@fn',
  });

  r.step({
    title: 'Nếu chạy lần lượt thì luôn đúng',
    note: (
      <p>
        Thử tưởng tượng Alice bấm trước, xong hẳn, rồi Bob mới bấm. Alice thấy 2 người, được nghỉ, còn 1. Bob thấy 1 người (chính mình), bị
        từ chối. Ngược lại cũng vậy. Mọi thứ tự <b>tuần tự</b> đều giữ luật. "Serializable" nghĩa là: chạy song song nhưng kết quả phải giống
        <i> một</i> thứ tự tuần tự nào đó. Giờ hãy xem khi hai request chạy <b>xen kẽ</b>.
      </p>
    ),
    code: 'oncall:@callers',
    log: log.app('tuần tự: Alice→Bob hoặc Bob→Alice đều còn 1 người trực'),
  });

  /* 1-2: BEGIN */
  for (const t of ['t1', 't2'] as Tx[]) {
    s.state[t] = 'open';
    s.focus = t;
    s.stmts[t].push({ text: mode === 'ser' ? 'BEGIN SERIALIZABLE' : mode === 'rr' ? 'BEGIN REPEATABLE READ' : 'BEGIN' });
    r.step({
      title: `${WHO[t]} bấm "xin nghỉ": ${TNAME[t]} BEGIN`,
      note:
        t === 't1' ? (
          <p>
            Alice và Bob cùng thấy mệt và bấm nút gần như cùng lúc. Server xử lý hai request song song, mỗi request một transaction. Alice
            là <b>T1</b>.
          </p>
        ) : (
          <p>
            Bob là <b>T2</b>, bắt đầu trước khi T1 kịp làm gì. Hai transaction chạy xen kẽ nhau; thứ tự từng câu lệnh bên dưới là một lịch
            chạy hoàn toàn có thể xảy ra trên server thật.
          </p>
        ),
      code: 'oncall:@begin',
      log: log.app(`${TNAME[t]} (${WHO[t]}): BEGIN`),
    });
  }

  /* 3: T1 SELECT */
  const doSelect = (t: Tx) => {
    const view = { ...s.committed };
    s.sees[t] = view;
    const rows = onRows(view);
    s.focus = t;
    s.stmts[t].push({ text: selText, res: `${rows.length}: ${rows.join(',')}` });
    if (lockRows) for (const row of rows) s.locks.push({ row, owner: t });
    if (mode === 'ser') s.siread[t] = [...rows];
    return rows;
  };
  const rows1 = doSelect('t1');
  r.step({
    title: `T1 đọc: đang có ${rows1.length} người trực`,
    note: (
      <>
        <p>
          T1 hỏi ai đang trực: <b>{rows1.join(', ')}</b>, tổng {rows1.length}.
          {mode === 'rr' || mode === 'ser' ? ' Câu lệnh đầu tiên cũng chụp snapshot cho T1.' : ''}
        </p>
        {lockRows && (
          <p>
            <code>FOR UPDATE</code> khóa luôn các hàng vừa đọc (Alice, Bob) như thể sắp sửa chúng. Ai khác muốn khóa hoặc sửa các hàng này
            phải chờ T1 kết thúc.
          </p>
        )}
        {mode === 'ser' && (
          <p>
            SERIALIZABLE (SSI) ghi nhận một <b>SIREAD lock</b>: "T1 đã đọc các hàng này". Đây không phải khóa chặn ai cả, chỉ là dấu vết
            để sau này phát hiện xung đột.
          </p>
        )}
      </>
    ),
    code: 'oncall:@select',
    log: log.app(`T1: ${rows1.length} người trực (${rows1.join(',')})${lockRows ? ' + khóa hàng' : ''}`),
  });

  /* 4: T2 SELECT */
  if (lockRows) {
    s.focus = 't2';
    s.state.t2 = 'wait';
    s.waiting = 'T2 chờ khóa hàng Alice (T1 giữ)';
    s.stmts.t2.push({ text: selText, res: '⏳ chờ', tone: 'kernel' });
    r.step({
      title: 'T2 đọc FOR UPDATE: bị chặn, phải chờ T1',
      note: (
        <p>
          T2 cũng muốn khóa các hàng đang trực, nhưng hàng Alice và Bob đã bị T1 khóa. T2 <b>đứng chờ</b>. Hai lần "đọc rồi quyết định"
          giờ không thể chồng lên nhau nữa: chúng bị ép chạy lần lượt.
        </p>
      ),
      code: 'oncall:@lock',
      log: log.os('T2: chờ row lock (Alice) của T1'),
    });
  } else {
    const rows2 = doSelect('t2');
    r.step({
      title: `T2 đọc: cũng thấy ${rows2.length} người trực`,
      note: (
        <>
          <p>
            T1 chưa ghi gì, nên T2 cũng thấy <b>{rows2.join(', ')}</b>. Đến đây cả hai đều đúng: tại thời điểm đọc, thực sự có 2 người
            trực.
          </p>
          {mode === 'ser' && <p>SSI ghi nhận thêm: T2 cũng đã đọc Alice và Bob.</p>}
          {mode !== 'ser' && <p className="muted">Không có khóa nào được giữ: SELECT thường trong MVCC không khóa gì cả.</p>}
        </>
      ),
      code: 'oncall:@query',
      log: log.app(`T2: ${rows2.length} người trực (${rows2.join(',')})`),
    });
  }

  /* 5: T1 UPDATE */
  s.waiting = lockRows ? s.waiting : null;
  s.focus = 't1';
  s.decisions.t1 = `thấy ${rows1.length} ≥ 2 → cho nghỉ`;
  s.pending.t1.Alice = false;
  s.sees.t1 = { ...s.sees.t1!, Alice: false };
  s.stmts.t1.push({ text: 'UPDATE Alice nghỉ', res: 'chưa commit' });
  if (mode === 'ser' && s.siread.t2.includes('Alice')) s.edges.push({ from: 't2', to: 't1', row: 'Alice' });
  r.step({
    title: `T1: ${rows1.length} ≥ 2 nên cho Alice nghỉ`,
    note: (
      <>
        <p>
          Điều kiện "còn ≥ 2 người trực" đúng, T1 cập nhật hàng <b>Alice</b>: <code>on_call = false</code>. Bản ghi mới chưa commit nên
          người khác chưa thấy.
        </p>
        {mode === 'ser' && (
          <p>
            SSI thấy: T1 đang <b>ghi</b> hàng Alice mà T2 đã <b>đọc</b> (bản cũ). Tức là T2 đã đọc thứ mà T1 sắp thay đổi, nên trong mọi thứ
            tự tuần tự tương đương, T2 phải đứng <i>trước</i> T1. SSI vẽ cạnh <b>rw: T2 → T1</b>.
          </p>
        )}
      </>
    ),
    code: 'oncall:@check,@update',
    log: log.app(`T1: UPDATE Alice on_call=false${mode === 'ser' ? ' · rw T2→T1' : ''}`),
  });

  if (lockRows) {
    r.step({
      title: 'T2 vẫn chờ: khóa giữ tới khi T1 kết thúc',
      note: (
        <p>
          Khóa hàng không được nhả ngay sau câu UPDATE mà giữ tới COMMIT hoặc ROLLBACK (two-phase locking). Nhờ vậy T2 không thể chen vào
          giữa lúc T1 "đã đọc" và "đã ghi xong". Cái giá: T2 tốn thời gian đứng chờ, và nếu T1 chậm thì mọi request khác vào ca này cũng chậm
          theo.
        </p>
      ),
      code: 'oncall:@lock',
      log: log.os('T2 vẫn BLOCKED trên row lock'),
    });
  }

  if (!lockRows) {
    /* 6: T2 UPDATE */
    s.focus = 't2';
    s.decisions.t2 = `thấy 2 ≥ 2 → cho nghỉ`;
    s.pending.t2.Bob = false;
    s.sees.t2 = { ...s.sees.t2!, Bob: false };
    s.stmts.t2.push({ text: 'UPDATE Bob nghỉ', res: 'chưa commit' });
    if (mode === 'ser') s.edges.push({ from: 't1', to: 't2', row: 'Bob' });
    else s.edges = [];
    r.step({
      title: 'T2: cũng thấy 2 ≥ 2 nên cho Bob nghỉ',
      note: (
        <>
          <p>
            T2 dựa trên lần đọc của nó (2 người) nên cập nhật hàng <b>Bob</b>. Chú ý: T1 sửa hàng Alice, T2 sửa hàng Bob, <b>hai hàng khác
            nhau</b>. Không ai giẫm lên hàng của ai, nên không có khóa ghi nào va chạm.
          </p>
          {mode === 'ser' ? (
            <p>
              Nhưng SSI thấy cạnh thứ hai: T2 ghi hàng Bob mà T1 đã đọc, nên T1 phải đứng trước T2 (<b>rw: T1 → T2</b>). Giờ có vòng
              T1 → T2 → T1: không tồn tại thứ tự tuần tự nào cho ra kết quả này. Một trong hai sẽ phải hủy.
            </p>
          ) : mode === 'rr' ? (
            <p className="muted">
              REPEATABLE READ chỉ báo lỗi khi hai transaction cùng sửa <i>một hàng</i> (first-updater-wins). Ở đây không có hàng chung.
            </p>
          ) : (
            <p className="muted">READ COMMITTED chỉ bắt người ghi sau chờ người ghi trước trên cùng một hàng. Ở đây không có hàng chung.</p>
          )}
        </>
      ),
      code: 'oncall:@check,@update',
      log: mode === 'ser' ? log.warn('T2: UPDATE Bob · rw T1→T2 → vòng!') : log.app('T2: UPDATE Bob on_call=false (không xung đột)'),
    });

    if (mode !== 'ser') {
      r.step({
        title: 'Hai thế giới song song',
        note: (
          <p>
            Nhìn bảng ở giữa: T1 thấy "Alice nghỉ, Bob trực", T2 thấy "Alice trực, Bob nghỉ". Trong thế giới riêng của mỗi bên, luật vẫn đúng:
            còn 1 người trực. Không ai thấy thế giới thứ ba sắp thành sự thật khi cả hai cùng commit.
          </p>
        ),
        log: log.app('T1 thấy: Bob trực · T2 thấy: Alice trực'),
      });
    }

    /* 7: T1 COMMIT */
    s.focus = 't1';
    s.committed.Alice = false;
    s.pending.t1 = {};
    s.state.t1 = 'done';
    s.stmts.t1.push({ text: 'COMMIT', res: '✓', tone: 'ok' });
    s.siread.t1 = mode === 'ser' ? s.siread.t1 : [];
    r.step({
      title: 'T1 COMMIT thành công',
      note: (
        <p>
          Alice chính thức nghỉ. Lúc này DB còn 1 người trực (Bob): vẫn đúng luật.
          {mode === 'ser'
            ? ' Với SSI, PostgreSQL chưa huỷ ai lúc này: T1 là bên commit trước nên được giữ, và Postgres không bao giờ huỷ transaction đã commit. Bên còn lại sẽ phải trả giá.'
            : ' Nhưng T2 vẫn đang cầm quyết định dựa trên thông tin cũ: "có 2 người trực".'}
        </p>
      ),
      code: 'oncall:@commit',
      log: log.ok('T1 COMMIT'),
    });

    /* 8: T2 COMMIT */
    s.focus = 't2';
    if (mode === 'ser') {
      s.state.t2 = 'abort';
      s.pending.t2 = {};
      s.stmts.t2.push({ text: 'COMMIT', res: 'ERROR 40001', tone: 'danger' });
      r.step({
        title: 'T2 COMMIT: lỗi serialization, bị hủy',
        note: (
          <>
            <p>
              <code>ERROR: could not serialize access due to read/write dependencies among transactions</code>. Postgres hủy T2 vì nếu cho nó
              commit, kết quả không giống bất kỳ cách chạy lần lượt nào (T1 rồi T2, hoặc T2 rồi T1, đều chỉ cho đúng một người nghỉ).
            </p>
            <p className="muted">
              Tùy thời điểm, lỗi có thể xuất hiện ngay ở câu SELECT/UPDATE hoặc ở COMMIT. Cách xử lý như nhau: chạy lại. SSI còn có{' '}
              <i>dương tính giả</i>: khoá SIREAD có thể bị gộp lên mức trang hoặc cả bảng (nhất là khi truy vấn không dùng index và phải quét
              bảng), nên đôi khi huỷ cả transaction không thực sự xung đột. Index tốt trên cột trong WHERE giúp giảm điều này.
            </p>
          </>
        ),
        code: 'oncall:@catch',
        log: log.warn('T2: ERROR 40001 → rollback'),
      });

      /* retry */
      s.attempt = 2;
      s.state.t2 = 'open';
      s.edges = [];
      s.siread = { t1: [], t2: [] };
      s.decisions.t2 = '';
      s.sees.t2 = null;
      s.stmts.t2.push({ text: '— thử lại (lần 2) —', tone: 'muted' });
      s.stmts.t2.push({ text: 'BEGIN SERIALIZABLE' });
      const rows2b = doSelect('t2');
      r.step({
        title: `T2 chạy lại: giờ chỉ thấy ${rows2b.length} người trực`,
        note: (
          <p>
            Hàm bọc retry (<code>withRetry</code>) bắt lỗi 40001 và chạy lại <b>toàn bộ</b> hàm từ đầu, với snapshot mới. Lần này T2 thấy thay đổi đã commit
            của T1: chỉ còn <b>{rows2b.join(', ')}</b> trực.
          </p>
        ),
        code: 'oncall:@retry',
        log: log.app(`T2 retry: ${rows2b.length} người trực`),
      });
      s.decisions.t2 = `thấy ${rows2b.length} < 2 → từ chối`;
      s.state.t2 = 'done';
      s.stmts.t2.push({ text: 'không UPDATE; COMMIT', res: '✓', tone: 'ok' });
      r.step({
        title: `T2: ${rows2b.length} < 2, Bob không được nghỉ`,
        note: (
          <p>
            Điều kiện sai nên không có UPDATE. T2 commit (không đổi gì) và ứng dụng báo cho Bob: "Bạn là người trực duy nhất, chưa thể nghỉ".
            Đúng như khi hai yêu cầu đến lần lượt.
          </p>
        ),
        code: 'oncall:@check',
        log: log.ok('T2 COMMIT (không thay đổi)'),
      });
    } else {
      s.committed.Bob = false;
      s.pending.t2 = {};
      s.state.t2 = 'done';
      s.stmts.t2.push({ text: 'COMMIT', res: '✓', tone: 'ok' });
      r.step({
        title: 'T2 COMMIT cũng thành công',
        note: (
          <p>
            Không có xung đột ghi-ghi nào để từ chối, nên T2 commit bình thường. Database đã làm đúng mọi điều nó hứa ở mức {MN}. Vấn đề nằm
            ở chỗ khác.
          </p>
        ),
        code: 'oncall:@commit',
        log: log.ok('T2 COMMIT'),
      });
    }
  } else {
    /* FOR UPDATE: T1 COMMIT, T2 thức dậy */
    s.focus = 't1';
    s.committed.Alice = false;
    s.pending.t1 = {};
    s.state.t1 = 'done';
    s.locks = [];
    s.stmts.t1.push({ text: 'COMMIT', res: '✓', tone: 'ok' });
    r.step({
      title: 'T1 COMMIT, nhả khóa hàng',
      note: (
        <p>
          Alice chính thức nghỉ. T1 kết thúc nên các khóa hàng được nhả, và T2 đang đứng chờ được đánh thức.
        </p>
      ),
      code: 'oncall:@commit',
      log: log.ok('T1 COMMIT, release row locks'),
    });
    s.focus = 't2';
    s.state.t2 = 'open';
    s.waiting = null;
    const rows2 = onRows(s.committed);
    s.sees.t2 = { ...s.committed };
    for (const row of rows2) s.locks.push({ row, owner: 't2' });
    s.stmts.t2[s.stmts.t2.length - 1] = { text: selText, res: `${rows2.length}: ${rows2.join(',')}` };
    r.step({
      title: `T2 được chạy tiếp: giờ chỉ thấy ${rows2.length} người trực`,
      note: (
        <>
          <p>
            Ở READ COMMITTED, sau khi chờ khóa xong, Postgres đọc lại <b>phiên bản mới nhất</b> của hàng và kiểm tra lại điều kiện WHERE.
            Hàng Alice giờ có <code>on_call = false</code> nên bị loại. T2 chỉ nhận được <b>{rows2.join(', ')}</b> và khóa hàng đó.
          </p>
          <p className="muted">
            Ở REPEATABLE READ, cùng tình huống này sẽ báo lỗi 40001 thay vì đọc lại: cũng an toàn, nhưng phải retry.
          </p>
        </>
      ),
      code: 'oncall:@select',
      log: log.app(`T2: thức dậy, ${rows2.length} người trực (${rows2.join(',')})`),
    });
    s.decisions.t2 = `thấy ${rows2.length} < 2 → từ chối`;
    s.state.t2 = 'done';
    s.locks = [];
    s.stmts.t2.push({ text: 'không UPDATE; COMMIT', res: '✓', tone: 'ok' });
    r.step({
      title: `T2: ${rows2.length} < 2, Bob không được nghỉ`,
      note: (
        <p>
          Điều kiện sai nên T2 không cập nhật gì, commit và nhả khóa. Bob nhận thông báo: chưa thể nghỉ. Khóa đã biến hai transaction
          song song thành <b>lần lượt</b> đúng ở đoạn "đọc rồi quyết định".
        </p>
      ),
      code: 'oncall:@check',
      log: log.ok('T2 COMMIT (không thay đổi)'),
    });
  }

  /* Kết quả */
  const n = onCount(s.committed);
  s.focus = null;
  s.sees = { t1: null, t2: null };
  s.verdict = n >= 1 ? 'ok' : 'broken';
  if (n === 0 && mode !== 'ser') {
    s.edges = [
      { from: 't2', to: 't1', row: 'Alice' },
      { from: 't1', to: 't2', row: 'Bob' },
    ];
  }
  r.step({
    title: n === 0 ? 'Kết quả: 0 người trực. Luật bị phá vỡ!' : `Kết quả: còn ${n} người trực, luật được giữ`,
    note:
      n === 0 ? (
        <>
          <p>
            Không còn ai trực ca 1234. Mỗi transaction <b>một mình</b> đều đúng: đọc thấy 2, cho 1 người nghỉ, còn 1. Ghép lại thì sai. Đây là{' '}
            <b>write skew</b>: hai transaction đọc cùng một tập dữ liệu, rồi mỗi bên ghi vào một phần <i>khác nhau</i> của tập đó, và mỗi lần
            ghi làm sai tiền đề mà bên kia đã dựa vào.
          </p>
          <p>
            Hình giữa vẽ hai cạnh "đọc-ghi" tạo thành vòng T1 → T2 → T1. Ở {MN}, không ai theo dõi các cạnh này nên vòng lọt qua.
          </p>
        </>
      ) : (
        <p>
          DB còn <b>{DOCTORS.filter((d) => s.committed[d]).join(', ')}</b> trực. {mode === 'ser'
            ? 'SERIALIZABLE phát hiện vòng phụ thuộc và hủy một bên; retry cho kết quả giống chạy tuần tự.'
            : 'FOR UPDATE biến tập hàng đọc được thành tập hàng bị khóa, nên bên thứ hai phải đợi và đọc lại.'}
        </p>
      ),
    code: 'oncall:@callers',
    log: n === 0 ? log.warn('INVARIANT BROKEN: 0 bác sĩ trực') : log.ok(`invariant ok: ${n} bác sĩ trực`),
  });

  /* Vì sao */
  s.edges = s.edges.length ? s.edges : [];
  r.step({
    title: n === 0 ? 'Vì sao snapshot không cứu được?' : 'Cái giá của cách sửa này',
    note:
      n === 0 ? (
        <>
          <p>
            Snapshot isolation chỉ đảm bảo: (1) mỗi transaction đọc một snapshot nhất quán, (2) hai transaction không cùng sửa một hàng. Cả
            hai điều đều được giữ. Nhưng không có quy tắc nào nói "thứ tôi đã <i>đọc</i> không được bị người khác <i>ghi</i> trước khi tôi
            commit".
          </p>
          <p>
            Sửa bằng: <b>SERIALIZABLE</b> (theo dõi đọc-ghi, hủy bên vi phạm), hoặc <b>SELECT … FOR UPDATE</b> (khóa đúng các hàng làm tiền
            đề), hoặc đưa luật vào một hàng chung (vd bảng <code>shifts</code> có cột <code>on_call_count</code> với CHECK ≥ 1).
          </p>
        </>
      ) : mode === 'ser' ? (
        <p>
          SSI không chặn ai, nên vẫn nhanh khi ít xung đột, nhưng ứng dụng <b>bắt buộc</b> phải retry lỗi 40001, và việc theo dõi SIREAD tốn
          RAM/CPU. Transaction chỉ đọc nên khai báo <code>READ ONLY</code> để giảm phí.
        </p>
      ) : (
        <>
          <p>
            FOR UPDATE chỉ khóa được <b>hàng đang tồn tại</b>. Nếu luật là "không được có hai lịch đặt phòng chồng giờ", tiền đề là{' '}
            <i>không có hàng nào</i> khớp: chẳng có gì để khóa (phantom). Khi đó dùng SERIALIZABLE, exclusion constraint, hoặc khóa một hàng
            đại diện.
          </p>
          <p className="muted">
            Khóa cũng có thể gây deadlock nếu hai transaction khóa theo thứ tự khác nhau. Postgres phát hiện sau <code>deadlock_timeout</code>{' '}
            (mặc định 1 giây), huỷ một bên với lỗi 40P01. Phòng tránh: khóa theo thứ tự cố định (ví dụ <code>ORDER BY id</code> trong câu FOR
            UPDATE), giữ transaction ngắn, đặt <code>lock_timeout</code> để không chờ vô hạn.
          </p>
        </>
      ),
    log: log.app(n === 0 ? 'fix: SERIALIZABLE | FOR UPDATE | materialize conflict' : 'trade-off ghi nhận'),
  });

  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Write skew = đọc chung, ghi riêng, tiền đề bị phá. READ COMMITTED và REPEATABLE READ (snapshot isolation) đều để lọt. SERIALIZABLE
          hủy một bên (cần retry). <code>SELECT … FOR UPDATE</code> ép hai bên chạy lần lượt.
        </p>
        <p>
          Đổi <b>chế độ</b> trong Inputs để xem cả bốn cách. Ôn lại snapshot hoạt động thế nào ở bài <a href="#/lesson/mvcc">MVCC</a>.
        </p>
      </>
    ),
    log: log.ok(`kết thúc: ${n} bác sĩ trực`),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function Lane({ x, t, s, sub }: { x: number; t: Tx; s: S; sub: string }) {
  const tone: Tone = t === 't1' ? 'app' : 'net';
  const active = s.focus === t;
  const stmts = s.stmts[t];
  return (
    <>
      <Box x={x} y={48} w={300} h={300} title={`${TNAME[t]} · ${WHO[t]} xin nghỉ`} sub={sub} tone={tone} active={active} />
      <Html x={x + 10} y={96} w={280} h={244}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>
          {stmts.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 14 }}>(chưa chạy)</div>
          ) : (
            stmts.map((st, i) => {
              const last = i === stmts.length - 1 && active;
              return (
                <div
                  key={i}
                  className={`tone-${tone}`}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 6,
                    lineHeight: '22px',
                    padding: '0 6px',
                    borderRadius: 5,
                    background: last ? 'color-mix(in srgb, var(--tone) 22%, transparent)' : 'transparent',
                    fontWeight: last ? 700 : 400,
                    color: st.tone === 'muted' ? 'var(--muted)' : undefined,
                  }}
                >
                  <span style={{ whiteSpace: 'nowrap' }}>{st.text}</span>
                  {st.res && <span style={{ whiteSpace: 'nowrap', color: st.tone ? `var(--c-${st.tone})` : 'var(--muted)' }}>→ {st.res}</span>}
                </div>
              );
            })
          )}
          {s.decisions[t] && (
            <div style={{ marginTop: 8, fontFamily: 'var(--hand)', fontSize: 14, color: 'var(--muted)' }}>Ứng dụng: {s.decisions[t]}</div>
          )}
        </div>
      </Html>
    </>
  );
}

const STATE_TEXT: Record<S['state']['t1'], string> = {
  idle: 'chưa bắt đầu',
  open: 'đang chạy',
  wait: 'đang chờ khóa',
  done: 'đã kết thúc',
  abort: 'bị hủy (40001)',
};

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const raw = String(inputs.mode ?? 'rr');
  const mode: Mode = raw === 'rc' || raw === 'ser' || raw === 'lock' ? raw : 'rr';
  const n = onCount(s.committed);
  const cell = (v: boolean | undefined) =>
    v === undefined ? (
      <span style={{ color: 'var(--muted)' }}>·</span>
    ) : (
      <span style={{ color: v ? 'var(--c-ok)' : 'var(--muted)' }}>{v ? 'trực' : 'nghỉ'}</span>
    );

  const panelTitle = mode === 'lock' ? 'Khóa hàng' : mode === 'ser' ? 'SSI: phụ thuộc đọc → ghi' : 'Phụ thuộc đọc → ghi';
  const panelSub = mode === 'lock' ? 'FOR UPDATE' : mode === 'ser' ? 'được theo dõi' : 'không ai theo dõi';
  const t1c: [number, number] = [412, 306];
  const t2c: [number, number] = [548, 306];

  return (
    <Stage label="Mô phỏng write skew">
      <Label x={20} y={30} size={18} weight={700}>
        Write skew · {MODE_NAME[mode]}
      </Label>
      {s.attempt > 1 && <Pill x={940 - 108} y={14} text="T2: lần thử 2" tone="kernel" solid />}

      <Lane x={20} t="t1" s={s} sub={STATE_TEXT[s.state.t1]} />
      <Lane x={640} t="t2" s={s} sub={STATE_TEXT[s.state.t2]} />

      {/* Bảng doctors */}
      <Html x={336} y={48} w={288} h={150}>
        <div className="minitable tone-hw">
          <div className="minitable-title">doctors · ca 1234</div>
          <table>
            <thead>
              <tr>
                <th>bác sĩ</th>
                <th>DB</th>
                <th>T1 thấy</th>
                <th>T2 thấy</th>
              </tr>
            </thead>
            <tbody>
              {DOCTORS.map((d) => (
                <tr key={d} className={s.pending.t1[d] !== undefined || s.pending.t2[d] !== undefined ? 'is-hl' : undefined}>
                  <td>{d}</td>
                  <td>{cell(s.committed[d])}</td>
                  <td>{cell(s.sees.t1?.[d])}</td>
                  <td>{cell(s.sees.t2?.[d])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Html>

      {/* Panel kiểm soát */}
      <Box x={336} y={212} w={288} h={136} title={panelTitle} sub={panelSub} tone={mode === 'lock' ? 'kernel' : mode === 'ser' ? 'dns' : 'muted'} />
      {mode === 'lock' ? (
        <Html x={348} y={262} w={264} h={80}>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 12, lineHeight: '20px' }}>
            {s.locks.length === 0 && !s.waiting && <div style={{ color: 'var(--muted)' }}>(không có khóa)</div>}
            {s.locks.map((l, i) => (
              <div key={i}>
                🔒 {l.row} ← {TNAME[l.owner]}
              </div>
            ))}
            {s.waiting && <div style={{ color: 'var(--c-kernel)', fontWeight: 700 }}>⏳ {s.waiting}</div>}
          </div>
        </Html>
      ) : (
        <>
          {[
            { t: 't1' as Tx, c: t1c },
            { t: 't2' as Tx, c: t2c },
          ].map(({ t, c }) => (
            <g key={t} className={`tone-${t === 't1' ? 'app' : 'net'}`}>
              <circle cx={c[0]} cy={c[1]} r={20} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 2 }} />
              <text x={c[0]} y={c[1] + 5} textAnchor="middle" fontSize={13} fontWeight={700} className="mono">
                {TNAME[t]}
              </text>
            </g>
          ))}
          {s.edges.map((e) => {
            const tone: Tone = mode === 'ser' ? 'danger' : 'muted';
            return e.from === 't2' ? (
              <Wire key="e21" from={[t2c[0] - 18, t2c[1] - 10]} to={[t1c[0] + 18, t1c[1] - 10]} bend={22} arrow="end" tone={tone} dashed={mode !== 'ser'} label={`rw (${e.row})`} />
            ) : (
              <Wire key="e12" from={[t1c[0] + 18, t1c[1] + 10]} to={[t2c[0] - 18, t2c[1] + 10]} bend={22} arrow="end" tone={tone} dashed={mode !== 'ser'} />
            );
          })}
          {s.edges.some((e) => e.from === 't1') && (
            <Label x={480} y={343} anchor="middle" size={12} tone="muted" mono>
              rw (Bob)
            </Label>
          )}
          {mode === 'ser' && s.edges.length === 0 && (s.siread.t1.length > 0 || s.siread.t2.length > 0) && (
            <Label x={480} y={343} anchor="middle" size={12} tone="muted">
              SIREAD: T1 {s.siread.t1.join(',') || '-'} · T2 {s.siread.t2.join(',') || '-'}
            </Label>
          )}
        </>
      )}

      {/* Bất biến */}
      <Box
        x={20}
        y={364}
        w={920}
        h={166}
        title="Bất biến: luôn ≥ 1 bác sĩ trực ca 1234 (theo dữ liệu đã commit)"
        tone={s.verdict === 'broken' ? 'danger' : s.verdict === 'ok' ? 'ok' : 'muted'}
        active={s.verdict !== null}
      />
      {DOCTORS.map((d, i) => {
        const on = s.committed[d];
        const x = 44 + i * 150;
        return (
          <g key={d} className={`tone-${on ? 'ok' : 'muted'}`}>
            <rect x={x} y={410} width={130} height={92} rx={12} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 2 }} />
            <text x={x + 65} y={448} textAnchor="middle" fontSize={20} fontWeight={700}>
              {d}
            </text>
            <text x={x + 65} y={478} textAnchor="middle" fontSize={14} className="mono" style={{ fill: 'var(--tone)' }}>
              {on ? 'đang trực' : 'nghỉ'}
            </text>
          </g>
        );
      })}
      <Label x={520} y={448} size={26} weight={700} tone={n === 0 ? 'danger' : 'ok'}>
        Đang trực: {n}
      </Label>
      <Label x={520} y={480} size={14} tone="muted">
        (chỉ tính thay đổi đã commit)
      </Label>
      {s.verdict && (
        <Pill
          x={520}
          y={492}
          text={s.verdict === 'broken' ? 'VI PHẠM: không ai trực' : 'ĐÚNG LUẬT'}
          tone={s.verdict === 'broken' ? 'danger' : 'ok'}
          solid
        />
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần quan tâm?</h2>
      <p>
        Nhiều đội tin rằng "dùng transaction là an toàn". Nhưng mức cô lập mặc định của Postgres là READ COMMITTED, và kể cả REPEATABLE READ
        (snapshot isolation) cũng không ngăn được write skew. Lỗi chỉ xuất hiện khi hai request đến đúng lúc, không tái hiện được trên máy
        dev, và để lại dữ liệu sai lặng lẽ: ca trực không người, phòng bị đặt trùng, số dư âm, username trùng.
      </p>

      <h2>Hình dạng của write skew</h2>
      <ol>
        <li>Đọc một tập hàng để kiểm tra điều kiện (tiền đề).</li>
        <li>Dựa vào kết quả, ghi vào một hàng (thường không nằm trong phần bên kia ghi).</li>
        <li>Transaction khác làm y hệt, song song. Ghi của bên này làm sai tiền đề của bên kia.</li>
      </ol>
      <p>Ví dụ khác: đặt phòng họp không trùng giờ, rút tiền từ hai tài khoản chung hạn mức, nhận username chưa ai dùng, game: hai người mua cùng món đồ giới hạn.</p>

      <h2>So sánh các mức cô lập</h2>
      <table>
        <thead>
          <tr>
            <th>Mức</th>
            <th>Dirty read</th>
            <th>Non-repeatable read</th>
            <th>Phantom</th>
            <th>Lost update</th>
            <th>Write skew</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>READ COMMITTED</td>
            <td>chặn</td>
            <td>xảy ra</td>
            <td>xảy ra</td>
            <td>có thể</td>
            <td>xảy ra</td>
          </tr>
          <tr>
            <td>REPEATABLE READ (snapshot)</td>
            <td>chặn</td>
            <td>chặn</td>
            <td>chặn khi đọc</td>
            <td>chặn (lỗi 40001)</td>
            <td>xảy ra</td>
          </tr>
          <tr>
            <td>SERIALIZABLE (SSI)</td>
            <td>chặn</td>
            <td>chặn</td>
            <td>chặn</td>
            <td>chặn</td>
            <td>chặn (lỗi 40001)</td>
          </tr>
        </tbody>
      </table>
      <p>
        Bảng trên là của <b>PostgreSQL</b>. Chuẩn SQL cho phép REPEATABLE READ có phantom; Postgres chặt hơn nhờ snapshot. MySQL InnoDB khác:
        REPEATABLE READ không báo 40001 nên lost update ở tầng ứng dụng vẫn xảy ra, và write skew trong ví dụ này cũng lọt. SERIALIZABLE của
        InnoDB dùng <i>khóa</i> (mọi SELECT thành <code>FOR SHARE</code>), nên cùng kịch bản này hai bên giữ khóa đọc rồi cùng xin khóa ghi:
        deadlock, một bên bị huỷ với lỗi 1213.
      </p>

      <h2>Trả lời câu hỏi của chặng</h2>
      <p>
        <b>Repeatable Read có chặn được write skew không?</b> Không. REPEATABLE READ (snapshot isolation) chỉ phát hiện hai transaction cùng
        sửa <i>một hàng</i>. Write skew sửa hai hàng khác nhau dựa trên cùng một tiền đề, nên lọt qua. Muốn chặn: SERIALIZABLE (Postgres SSI,
        kèm retry), khóa đúng tiền đề bằng <code>SELECT … FOR UPDATE</code>, hoặc biến luật thành ràng buộc/xung đột trên một hàng chung.
      </p>

      <h2>Các cách sửa</h2>
      <ul>
        <li>
          <b>SERIALIZABLE + retry</b>: đơn giản nhất về mặt tư duy, đúng cho mọi tình huống. Bắt buộc bọc transaction trong vòng retry.
        </li>
        <li>
          <b>SELECT … FOR UPDATE</b>: khóa các hàng làm tiền đề. Không giúp được khi tiền đề là "không tồn tại hàng nào" (phantom).
        </li>
        <li>
          <b>Khóa một hàng cha</b>: <code>SELECT … FROM shifts WHERE id = 1234 FOR UPDATE</code> trước khi đọc danh sách bác sĩ. Mọi request
          cùng ca xếp hàng ở đúng một chỗ; dùng được cả khi tiền đề là "chưa có hàng nào". Không có hàng cha thì dùng{' '}
          <code>pg_advisory_xact_lock(1234)</code>.
        </li>
        <li>
          <b>Biến xung đột thành cụ thể</b> (materializing conflicts): mọi transaction cùng sửa một hàng chung (vd bảng <code>shifts</code>),
          để cơ chế ghi-ghi tự xử lý.
        </li>
        <li>
          <b>Ràng buộc trong DB</b>: UNIQUE, exclusion constraint (<code>EXCLUDE USING gist</code> cho khoảng thời gian), CHECK trên cột tổng.
        </li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"REPEATABLE READ là serializable."</b> Không. Ở Postgres nó là snapshot isolation. (Ở MySQL InnoDB, REPEATABLE READ còn khác nữa:
          đọc thường dùng snapshot, nhưng UPDATE đọc bản mới nhất.)
        </li>
        <li>
          <b>"Lỗi 40001 là bug."</b> Không, đó là cơ chế bảo vệ. Code phải retry, thường 2–5 lần với backoff nhỏ.
        </li>
        <li>
          <b>"Kiểm tra ở ứng dụng rồi thì yên tâm."</b> Kiểm tra rồi ghi trong hai bước riêng luôn có khe hở thời gian giữa chúng.
        </li>
      </ul>

      <h2>Tự thử trong Postgres</h2>
      <pre>
        <code>{`-- Mở 2 cửa sổ psql, chạy xen kẽ:
BEGIN ISOLATION LEVEL REPEATABLE READ;
SELECT name FROM doctors WHERE shift_id = 1234 AND on_call;
UPDATE doctors SET on_call = false WHERE shift_id = 1234 AND name = 'Alice';  -- cửa sổ 2: 'Bob'
COMMIT;
-- Đổi thành SERIALIZABLE: một trong hai COMMIT sẽ báo lỗi 40001.

SHOW transaction_isolation;            -- trong transaction hiện tại
SHOW default_transaction_isolation;    -- mặc định của DB/session

-- Thử chế độ FOR UPDATE, rồi ở cửa sổ thứ 3 xem ai chờ ai:
SELECT pid, pg_blocking_pids(pid) AS blocked_by, now() - xact_start AS tx_age,
       left(query, 60) AS query
FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0;
SELECT locktype, relation::regclass, mode, granted, pid
FROM pg_locks WHERE NOT granted;

-- Số deadlock đã xảy ra theo database (lỗi 40001 thì đếm ở metrics/log của ứng dụng)
SELECT datname, deadlocks FROM pg_stat_database;`}</code>
      </pre>
      <h2>Chọn cách nào trong thực tế?</h2>
      <ul>
        <li>
          Bất biến đơn giản, ít chỗ: <b>READ COMMITTED + khóa hàng cha / FOR UPDATE</b> hoặc ràng buộc DB. Dễ hiểu, không cần retry, nhưng
          phải nhớ khóa ở <i>mọi</i> code path.
        </li>
        <li>
          Nhiều luật nghiệp vụ đan xen, khó liệt kê chỗ cần khóa: <b>SERIALIZABLE</b> cho cả nhóm transaction đó, kèm retry, giám sát tỉ lệ
          40001. Transaction phải ngắn: càng dài càng dễ bị huỷ.
        </li>
        <li>
          Đừng log lỗi 40001/40P01 như lỗi nghiêm trọng nếu retry thành công; nhưng hãy cảnh báo khi tỉ lệ retry tăng vọt.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'write-skew',
  section: 'db',
  order: 509,
  level: 'Middle',
  title: 'Write skew & mức cô lập',
  short: 'Write skew',
  summary:
    'Hai transaction cùng đọc rồi cùng ghi, mỗi cái đúng một mình nhưng ghép lại thì sai. Snapshot isolation không chặn được.',
  code: [{ name: 'oncall', lang: 'go', source: '', variants: CODE, caption: 'Endpoint "xin nghỉ trực", gọi đồng thời bởi Alice và Bob' }],
  inputs: [
    {
      key: 'mode',
      label: 'Mức cô lập / cách sửa',
      type: 'select',
      options: [
        { value: 'rc', label: 'READ COMMITTED (mặc định của Postgres)' },
        { value: 'rr', label: 'REPEATABLE READ = snapshot isolation' },
        { value: 'ser', label: 'SERIALIZABLE (SSI) + retry' },
        { value: 'lock', label: 'READ COMMITTED + SELECT … FOR UPDATE' },
      ],
    },
  ],
  defaults: { mode: 'rr' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'T1 (Alice)' },
    { tone: 'net', label: 'T2 (Bob)' },
    { tone: 'kernel', label: 'Khóa / chờ' },
    { tone: 'dns', label: 'SSI theo dõi phụ thuộc' },
    { tone: 'ok', label: 'Đang trực / đúng luật' },
    { tone: 'danger', label: 'Vi phạm / bị hủy' },
  ],
};

export default lesson;
