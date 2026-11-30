import type { ReactNode } from 'react';
import type { CodeFile, InputValues, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strat = 'naive' | 'atomic' | 'ordered' | 'ledger';
type Scen = 'double' | 'cross';
type Lane = 0 | 1 | 2; // 2 = Postgres / sự kiện chung, vẽ ngang cả hai làn

interface Ev {
  id: string;
  lane: Lane;
  row: number;
  t: string;
  text: string;
  res?: string;
  tone: Tone;
  wait?: boolean;
}
interface Wallet {
  id: number;
  owner: string;
  balance: number;
  lock: string;
  hl: boolean;
}
interface S {
  mode: 'intro' | 'run' | 'compare' | 'choose';
  evs: Ev[];
  wallets: Wallet[];
  ghost: { a: number; b: number; label: string } | null;
  rows: string[][];
  rowsHl: number[];
  lanes: [{ text: string; tone: Tone }, { text: string; tone: Tone }];
  stats: { ok: number; rej: number; err: number; replay: number; dead: number; wait: number };
  expect: string;
  recon: { text: string; tone: Tone };
  verdict: { text: string; tone: Tone } | null;
}

const A0 = 1_000_000;
const B0 = 500_000;
const TOTAL = A0 + B0;
const vnd = (n: number) => (n < 0 ? '−' : '') + String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

const STRAT_LABEL: Record<Strat, string> = {
  naive: 'Cách 1: ngây thơ',
  atomic: 'Cách 2: UPDATE có điều kiện',
  ordered: 'Cách 3: khoá theo thứ tự id',
  ledger: 'Cách 4: sổ cái + key',
};

/* ---------------- Code ---------------- */

const WALLET: CodeFile['variants'] = {
  go: {
    file: 'wallet.go',
    source: `// wallet.go: POST /transfers, 4 phiên bản từ ngây thơ tới sổ cái (net/http + pgx v5)
func handleTransfer(w http.ResponseWriter, r *http.Request) {
	key := r.Header.Get("Idempotency-Key") // client sinh MỘT lần khi mở form «ledKey»
	var req TransferReq; json.NewDecoder(r.Body).Decode(&req)
	id, err := transferLedger(r.Context(), key, req.From, req.To, req.Amount)
	var pgErr *pgconn.PgError
	switch {
	case errors.Is(err, ErrInsufficient):
		http.Error(w, "insufficient_funds", 422) «reject»
	case errors.As(err, &pgErr) && pgErr.Code == "40P01": // deadlock_detected «fail»
		http.Error(w, "deadlock_detected", 500) «fail»
	default:
		json.NewEncoder(w).Encode(map[string]int64{"transfer_id": id})
	}
}

// ❌ 1) Ngây thơ: đọc → kiểm → ghi, không transaction
func transferNaive(ctx context.Context, from, to, amt int64) error { «naive»
	var bal int64
	db.QueryRow(ctx, "SELECT balance FROM wallets WHERE id = $1", from).Scan(&bal) «naiveRead»
	if bal < amt { return ErrInsufficient } // kiểm trên con số có thể ĐÃ CŨ «naiveCheck»
	db.Exec(ctx, "UPDATE wallets SET balance = $2 WHERE id = $1", from, bal-amt) «naiveWrite»
	var toBal int64
	db.QueryRow(ctx, "SELECT balance FROM wallets WHERE id = $1", to).Scan(&toBal) «naiveCredit»
	db.Exec(ctx, "UPDATE wallets SET balance = $2 WHERE id = $1", to, toBal+amt) «naiveCredit»
	_, err := db.Exec(ctx, "INSERT INTO transfers (from_id, to_id, amount) VALUES ($1, $2, $3)", from, to, amt) «naiveInsert»
	return err
}

// 2) Kiểm và trừ trong MỘT câu UPDATE, cả lệnh chuyển trong MỘT transaction
func transferAtomic(ctx context.Context, from, to, amt int64) error { «atomic»
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { // lỗi → ROLLBACK, nil → COMMIT «atBegin»
		tag, err := tx.Exec(ctx, \`UPDATE wallets SET balance = balance - $2 «atDebit»
			WHERE id = $1 AND balance >= $2\`, from, amt) «atDebit»
		if err != nil { return err }
		if tag.RowsAffected() == 0 { return ErrInsufficient } // không đủ tiền «atCheckRows»
		if _, err := tx.Exec(ctx, "UPDATE wallets SET balance = balance + $2 WHERE id = $1", to, amt); err != nil { «atCredit»
			return err // 40P01 deadlock rơi vào đây «atCredit»
		}
		_, err = tx.Exec(ctx, "INSERT INTO transfers (from_id, to_id, amount) VALUES ($1, $2, $3)", from, to, amt) «atCommit»
		return err // nil → COMMIT, nhả mọi khoá dòng «atCommit»
	})
}

// 3) Khoá CẢ HAI ví theo thứ tự id trước khi làm gì → không thể có vòng chờ
func transferOrdered(ctx context.Context, from, to, amt int64) error { «ordered»
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		rows, _ := tx.Query(ctx, \`SELECT id, balance FROM wallets «ordLock»
			WHERE id IN ($1, $2) ORDER BY id FOR UPDATE\`, from, to) «ordLock»
		ws, _ := pgx.CollectRows(rows, pgx.RowToStructByPos[Wallet]) «ordLock»
		if byID(ws, from).Balance < amt { return ErrInsufficient } // an toàn: đang giữ khoá «ordCheck»
		tx.Exec(ctx, "UPDATE wallets SET balance = balance - $2 WHERE id = $1", from, amt) «ordUpdate»
		tx.Exec(ctx, "UPDATE wallets SET balance = balance + $2 WHERE id = $1", to, amt) «ordUpdate»
		_, err := tx.Exec(ctx, "INSERT INTO transfers (from_id, to_id, amount) VALUES ($1, $2, $3)", from, to, amt) «ordCommit»
		return err «ordCommit»
	})
}

// 4) Sổ cái hai bút toán + idempotency key (vẫn khoá theo thứ tự như cách 3)
func transferLedger(ctx context.Context, key string, from, to, amt int64) (int64, error) { «ledger»
	var id int64
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, \`INSERT INTO transfers (idem_key, from_id, to_id, amount) «ledClaim»
			VALUES ($1, $2, $3, $4) ON CONFLICT (idem_key) DO NOTHING RETURNING id\`, key, from, to, amt).Scan(&id) «ledClaim»
		if errors.Is(err, pgx.ErrNoRows) { // key đã có: lần bấm trước đã chuyển rồi «ledReplay»
			return tx.QueryRow(ctx, "SELECT id FROM transfers WHERE idem_key = $1", key).Scan(&id) «ledReplay»
		}
		if err := lockInOrder(ctx, tx, from, to, amt); err != nil { return err } // y như cách 3 «ledLock»
		tx.Exec(ctx, "UPDATE wallets SET balance = balance - $2 WHERE id = $1", from, amt) «ledEntries»
		tx.Exec(ctx, "UPDATE wallets SET balance = balance + $2 WHERE id = $1", to, amt) «ledEntries»
		_, err = tx.Exec(ctx, \`INSERT INTO ledger_entries (transfer_id, wallet_id, amount) «ledEntries»
			VALUES ($1, $2, -$4::bigint), ($1, $3, $4)\`, id, from, to, amt) «ledEntries»
		return err // COMMIT: số dư + 2 bút toán cùng lúc, hoặc không gì cả «ledCommit»
	})
	return id, err
}
`,
  },
  node: {
    file: 'wallet.ts',
    source: `// wallet.ts: POST /transfers, 4 phiên bản từ ngây thơ tới sổ cái (express + pg)
import { Pool, PoolClient } from "pg";
const pool = new Pool({ max: 20 });

app.post("/transfers", async (req, res) => {
  const key = req.get("Idempotency-Key")!;        // client sinh MỘT lần khi mở form «ledKey»
  const { from, to, amount } = req.body;
  try {
    res.json({ transfer_id: await transferLedger(key, from, to, amount) });
  } catch (e: any) {
    if (e === INSUFFICIENT) return res.status(422).json({ error: "insufficient_funds" }); «reject»
    if (e.code === "40P01") return res.status(500).json({ error: "deadlock_detected" }); «fail»
    res.status(500).json({ error: "internal" });
  }
});

// ❌ 1) Ngây thơ: đọc → kiểm → ghi, không transaction
async function transferNaive(from: number, to: number, amt: number) { «naive»
  const { rows: [a] } = await pool.query("SELECT balance FROM wallets WHERE id = $1", [from]); «naiveRead»
  if (Number(a.balance) < amt) throw INSUFFICIENT;   // kiểm trên con số có thể ĐÃ CŨ «naiveCheck»
  await pool.query("UPDATE wallets SET balance = $2 WHERE id = $1", [from, Number(a.balance) - amt]); «naiveWrite»
  const { rows: [b] } = await pool.query("SELECT balance FROM wallets WHERE id = $1", [to]); «naiveCredit»
  await pool.query("UPDATE wallets SET balance = $2 WHERE id = $1", [to, Number(b.balance) + amt]); «naiveCredit»
  await pool.query("INSERT INTO transfers (from_id, to_id, amount) VALUES ($1, $2, $3)", [from, to, amt]); «naiveInsert»
}

// Chạy fn trong MỘT transaction trên MỘT connection (pool.query mỗi lần có thể là connection khác)
async function inTx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");                        // nhả mọi khoá dòng
    return r;
  } catch (e) { await c.query("ROLLBACK"); throw e; }
  finally { c.release(); }
}

// 2) Kiểm và trừ trong MỘT câu UPDATE, cả lệnh chuyển trong MỘT transaction
async function transferAtomic(from: number, to: number, amt: number) { «atomic»
  return inTx(async (c) => { «atBegin»
    const r = await c.query( «atDebit»
      "UPDATE wallets SET balance = balance - $2 WHERE id = $1 AND balance >= $2", [from, amt]); «atDebit»
    if (r.rowCount === 0) throw INSUFFICIENT;        // không đủ tiền → ROLLBACK «atCheckRows»
    await c.query("UPDATE wallets SET balance = balance + $2 WHERE id = $1", [to, amt]); // 40P01 có thể ở đây «atCredit»
    await c.query("INSERT INTO transfers (from_id, to_id, amount) VALUES ($1, $2, $3)", [from, to, amt]); «atCommit»
  });                                                // xong → COMMIT «atCommit»
}

// 3) Khoá CẢ HAI ví theo thứ tự id trước khi làm gì → không thể có vòng chờ
async function transferOrdered(from: number, to: number, amt: number) { «ordered»
  return inTx(async (c) => {
    const { rows } = await c.query( «ordLock»
      "SELECT id, balance FROM wallets WHERE id = ANY($1) ORDER BY id FOR UPDATE", [[from, to]]); «ordLock»
    if (Number(rows.find((w) => w.id == from).balance) < amt) throw INSUFFICIENT; // đang giữ khoá «ordCheck»
    await c.query("UPDATE wallets SET balance = balance - $2 WHERE id = $1", [from, amt]); «ordUpdate»
    await c.query("UPDATE wallets SET balance = balance + $2 WHERE id = $1", [to, amt]); «ordUpdate»
    await c.query("INSERT INTO transfers (from_id, to_id, amount) VALUES ($1, $2, $3)", [from, to, amt]); «ordCommit»
  }); «ordCommit»
}

// 4) Sổ cái hai bút toán + idempotency key (vẫn khoá theo thứ tự như cách 3)
async function transferLedger(key: string, from: number, to: number, amt: number) { «ledger»
  return inTx(async (c) => {
    const ins = await c.query( «ledClaim»
      \`INSERT INTO transfers (idem_key, from_id, to_id, amount) VALUES ($1, $2, $3, $4) «ledClaim»
       ON CONFLICT (idem_key) DO NOTHING RETURNING id\`, [key, from, to, amt]); «ledClaim»
    if (ins.rowCount === 0) {                        // key đã có: lần bấm trước đã chuyển rồi «ledReplay»
      const { rows: [t] } = await c.query("SELECT id FROM transfers WHERE idem_key = $1", [key]); «ledReplay»
      return t.id; «ledReplay»
    }
    const id = ins.rows[0].id;
    await lockInOrder(c, from, to, amt);             // y như cách 3 «ledLock»
    await c.query("UPDATE wallets SET balance = balance - $2 WHERE id = $1", [from, amt]); «ledEntries»
    await c.query("UPDATE wallets SET balance = balance + $2 WHERE id = $1", [to, amt]); «ledEntries»
    await c.query("INSERT INTO ledger_entries (transfer_id, wallet_id, amount) VALUES ($1, $2, -$4::bigint), ($1, $3, $4)", «ledEntries»
      [id, from, to, amt]); «ledEntries»
    return id;                                       // COMMIT: số dư + 2 bút toán cùng lúc «ledCommit»
  });
}
`,
  },
  java: {
    file: 'WalletService.java',
    source: `// WalletService.java: POST /transfers, 4 phiên bản (Spring Boot + JdbcTemplate + @Transactional)
@PostMapping("/transfers")
ResponseEntity<?> transfer(@RequestHeader("Idempotency-Key") String key, @RequestBody TransferReq r) { «ledKey»
  try {
    return ResponseEntity.ok(Map.of("transfer_id", wallet.transferLedger(key, r.from(), r.to(), r.amount())));
  } catch (InsufficientFunds e) {
    return ResponseEntity.status(422).body(Map.of("error", "insufficient_funds")); «reject»
  } catch (PessimisticLockingFailureException e) {   // SQLState 40P01 deadlock_detected «fail»
    return ResponseEntity.status(500).body(Map.of("error", "deadlock_detected")); «fail»
  }
}

// ❌ 1) Ngây thơ: đọc → kiểm → ghi, không transaction
void transferNaive(long from, long to, long amt) { «naive»
  long bal = jdbc.queryForObject("SELECT balance FROM wallets WHERE id = ?", Long.class, from); «naiveRead»
  if (bal < amt) throw new InsufficientFunds();     // kiểm trên con số có thể ĐÃ CŨ «naiveCheck»
  jdbc.update("UPDATE wallets SET balance = ? WHERE id = ?", bal - amt, from); «naiveWrite»
  long toBal = jdbc.queryForObject("SELECT balance FROM wallets WHERE id = ?", Long.class, to); «naiveCredit»
  jdbc.update("UPDATE wallets SET balance = ? WHERE id = ?", toBal + amt, to); «naiveCredit»
  jdbc.update("INSERT INTO transfers (from_id, to_id, amount) VALUES (?, ?, ?)", from, to, amt); «naiveInsert»
}

// 2) Kiểm và trừ trong MỘT câu UPDATE, cả lệnh chuyển trong MỘT transaction
@Transactional                                       // RuntimeException → ROLLBACK «atomic,atBegin»
public void transferAtomic(long from, long to, long amt) {
  int n = jdbc.update("UPDATE wallets SET balance = balance - ? WHERE id = ? AND balance >= ?", amt, from, amt); «atDebit»
  if (n == 0) throw new InsufficientFunds();        // không đủ tiền «atCheckRows»
  jdbc.update("UPDATE wallets SET balance = balance + ? WHERE id = ?", amt, to); // 40P01 có thể ở đây «atCredit»
  jdbc.update("INSERT INTO transfers (from_id, to_id, amount) VALUES (?, ?, ?)", from, to, amt); «atCommit»
}                                                    // return → COMMIT, nhả khoá «atCommit»

// 3) Khoá CẢ HAI ví theo thứ tự id trước khi làm gì → không thể có vòng chờ
@Transactional
public void transferOrdered(long from, long to, long amt) { «ordered»
  Map<Long, Long> bal = new HashMap<>(); «ordLock»
  jdbc.query("SELECT id, balance FROM wallets WHERE id IN (?, ?) ORDER BY id FOR UPDATE", «ordLock»
      rs -> { bal.put(rs.getLong(1), rs.getLong(2)); }, from, to); «ordLock»
  if (bal.get(from) < amt) throw new InsufficientFunds(); // an toàn: đang giữ khoá «ordCheck»
  jdbc.update("UPDATE wallets SET balance = balance - ? WHERE id = ?", amt, from); «ordUpdate»
  jdbc.update("UPDATE wallets SET balance = balance + ? WHERE id = ?", amt, to); «ordUpdate»
  jdbc.update("INSERT INTO transfers (from_id, to_id, amount) VALUES (?, ?, ?)", from, to, amt); «ordCommit»
} «ordCommit»

// 4) Sổ cái hai bút toán + idempotency key (vẫn khoá theo thứ tự như cách 3)
@Transactional
public long transferLedger(String key, long from, long to, long amt) { «ledger»
  List<Long> ins = jdbc.queryForList(""" «ledClaim»
      INSERT INTO transfers (idem_key, from_id, to_id, amount) VALUES (?, ?, ?, ?) «ledClaim»
      ON CONFLICT (idem_key) DO NOTHING RETURNING id""", Long.class, key, from, to, amt); «ledClaim»
  if (ins.isEmpty())                                 // key đã có: lần bấm trước đã chuyển rồi «ledReplay»
    return jdbc.queryForObject("SELECT id FROM transfers WHERE idem_key = ?", Long.class, key); «ledReplay»
  long id = ins.get(0);
  lockInOrder(from, to, amt);                        // y như cách 3 «ledLock»
  jdbc.update("UPDATE wallets SET balance = balance - ? WHERE id = ?", amt, from); «ledEntries»
  jdbc.update("UPDATE wallets SET balance = balance + ? WHERE id = ?", amt, to); «ledEntries»
  jdbc.update("INSERT INTO ledger_entries (transfer_id, wallet_id, amount) VALUES (?, ?, ?), (?, ?, ?)", «ledEntries»
      id, from, -amt, id, to, amt); «ledEntries»
  return id;                                         // COMMIT: số dư + 2 bút toán cùng lúc «ledCommit»
}
`,
  },
  csharp: {
    file: 'Wallet.cs',
    source: `// Wallet.cs: POST /transfers, 4 phiên bản (ASP.NET Core minimal API + Dapper/Npgsql)
app.MapPost("/transfers", async ([FromHeader(Name = "Idempotency-Key")] string key, TransferReq r, NpgsqlDataSource ds) => { «ledKey»
    try { return Results.Ok(new { transfer_id = await TransferLedger(ds, key, r.From, r.To, r.Amount) }); }
    catch (InsufficientFunds) { return Results.Json(new { error = "insufficient_funds" }, statusCode: 422); } «reject»
    catch (PostgresException e) when (e.SqlState == PostgresErrorCodes.DeadlockDetected) // 40P01 «fail»
    { return Results.Json(new { error = "deadlock_detected" }, statusCode: 500); } «fail»
});

// ❌ 1) Ngây thơ: đọc → kiểm → ghi, không transaction
static async Task TransferNaive(NpgsqlConnection db, long from, long to, long amt) { «naive»
    var bal = await db.ExecuteScalarAsync<long>("SELECT balance FROM wallets WHERE id = @from", new { from }); «naiveRead»
    if (bal < amt) throw new InsufficientFunds();    // kiểm trên con số có thể ĐÃ CŨ «naiveCheck»
    await db.ExecuteAsync("UPDATE wallets SET balance = @v WHERE id = @from", new { from, v = bal - amt }); «naiveWrite»
    var toBal = await db.ExecuteScalarAsync<long>("SELECT balance FROM wallets WHERE id = @to", new { to }); «naiveCredit»
    await db.ExecuteAsync("UPDATE wallets SET balance = @v WHERE id = @to", new { to, v = toBal + amt }); «naiveCredit»
    await db.ExecuteAsync("INSERT INTO transfers (from_id, to_id, amount) VALUES (@from, @to, @amt)", new { from, to, amt }); «naiveInsert»
}

// 2) Kiểm và trừ trong MỘT câu UPDATE, cả lệnh chuyển trong MỘT transaction
static async Task TransferAtomic(NpgsqlConnection db, long from, long to, long amt) { «atomic»
    await using var tx = await db.BeginTransactionAsync(); // READ COMMITTED; dispose không commit → ROLLBACK «atBegin»
    var n = await db.ExecuteAsync("UPDATE wallets SET balance = balance - @amt WHERE id = @from AND balance >= @amt", new { from, amt }, tx); «atDebit»
    if (n == 0) throw new InsufficientFunds();       // không đủ tiền «atCheckRows»
    await db.ExecuteAsync("UPDATE wallets SET balance = balance + @amt WHERE id = @to", new { to, amt }, tx); // 40P01 có thể ở đây «atCredit»
    await db.ExecuteAsync("INSERT INTO transfers (from_id, to_id, amount) VALUES (@from, @to, @amt)", new { from, to, amt }, tx); «atCommit»
    await tx.CommitAsync();                           // nhả mọi khoá dòng «atCommit»
}

// 3) Khoá CẢ HAI ví theo thứ tự id trước khi làm gì → không thể có vòng chờ
static async Task TransferOrdered(NpgsqlConnection db, long from, long to, long amt) { «ordered»
    await using var tx = await db.BeginTransactionAsync();
    var ws = (await db.QueryAsync<(long Id, long Balance)>( «ordLock»
        "SELECT id, balance FROM wallets WHERE id = ANY(@ids) ORDER BY id FOR UPDATE", new { ids = new[] { from, to } }, tx)).ToList(); «ordLock»
    if (ws.First(w => w.Id == from).Balance < amt) throw new InsufficientFunds(); // đang giữ khoá «ordCheck»
    await db.ExecuteAsync("UPDATE wallets SET balance = balance - @amt WHERE id = @from", new { from, amt }, tx); «ordUpdate»
    await db.ExecuteAsync("UPDATE wallets SET balance = balance + @amt WHERE id = @to", new { to, amt }, tx); «ordUpdate»
    await db.ExecuteAsync("INSERT INTO transfers (from_id, to_id, amount) VALUES (@from, @to, @amt)", new { from, to, amt }, tx); «ordCommit»
    await tx.CommitAsync(); «ordCommit»
}

// 4) Sổ cái hai bút toán + idempotency key (vẫn khoá theo thứ tự như cách 3)
static async Task<long> TransferLedger(NpgsqlDataSource ds, string key, long from, long to, long amt) { «ledger»
    await using var db = await ds.OpenConnectionAsync();
    await using var tx = await db.BeginTransactionAsync();
    var id = await db.QuerySingleOrDefaultAsync<long?>(""" «ledClaim»
        INSERT INTO transfers (idem_key, from_id, to_id, amount) VALUES (@key, @from, @to, @amt) «ledClaim»
        ON CONFLICT (idem_key) DO NOTHING RETURNING id """, new { key, from, to, amt }, tx); «ledClaim»
    if (id is null)                                   // key đã có: lần bấm trước đã chuyển rồi «ledReplay»
        return await db.ExecuteScalarAsync<long>("SELECT id FROM transfers WHERE idem_key = @key", new { key }, tx); «ledReplay»
    await LockInOrder(db, tx, from, to, amt);         // y như cách 3 «ledLock»
    await db.ExecuteAsync("UPDATE wallets SET balance = balance - @amt WHERE id = @from", new { from, amt }, tx); «ledEntries»
    await db.ExecuteAsync("UPDATE wallets SET balance = balance + @amt WHERE id = @to", new { to, amt }, tx); «ledEntries»
    await db.ExecuteAsync("INSERT INTO ledger_entries (transfer_id, wallet_id, amount) VALUES (@id, @from, -@amt), (@id, @to, @amt)", «ledEntries»
        new { id, from, to, amt }, tx); «ledEntries»
    await tx.CommitAsync();                           // số dư + 2 bút toán cùng lúc «ledCommit»
    return id.Value;
}
`,
  },
  rust: {
    file: 'wallet.rs',
    source: `// wallet.rs: POST /transfers, 4 phiên bản (axum + sqlx)
async fn transfer(State(db): State<PgPool>, headers: HeaderMap, Json(r): Json<TransferReq>) -> Response {
    let key = headers["Idempotency-Key"].to_str().unwrap_or_default(); // client sinh MỘT lần «ledKey»
    match transfer_ledger(&db, key, r.from, r.to, r.amount).await {
        Ok(id) => Json(json!({ "transfer_id": id })).into_response(),
        Err(AppErr::Insufficient) => (StatusCode::UNPROCESSABLE_ENTITY, "insufficient_funds").into_response(), «reject»
        Err(AppErr::Db(e)) if pg_code(&e) == Some("40P01") => // deadlock_detected «fail»
            (StatusCode::INTERNAL_SERVER_ERROR, "deadlock_detected").into_response(), «fail»
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

// ❌ 1) Ngây thơ: đọc → kiểm → ghi, không transaction
async fn transfer_naive(db: &PgPool, from: i64, to: i64, amt: i64) -> Result<(), AppErr> { «naive»
    let bal: i64 = sqlx::query_scalar("SELECT balance FROM wallets WHERE id = $1").bind(from).fetch_one(db).await?; «naiveRead»
    if bal < amt { return Err(AppErr::Insufficient); } // kiểm trên con số có thể ĐÃ CŨ «naiveCheck»
    sqlx::query("UPDATE wallets SET balance = $2 WHERE id = $1").bind(from).bind(bal - amt).execute(db).await?; «naiveWrite»
    let to_bal: i64 = sqlx::query_scalar("SELECT balance FROM wallets WHERE id = $1").bind(to).fetch_one(db).await?; «naiveCredit»
    sqlx::query("UPDATE wallets SET balance = $2 WHERE id = $1").bind(to).bind(to_bal + amt).execute(db).await?; «naiveCredit»
    sqlx::query("INSERT INTO transfers (from_id, to_id, amount) VALUES ($1, $2, $3)") «naiveInsert»
        .bind(from).bind(to).bind(amt).execute(db).await?; «naiveInsert»
    Ok(())
}

// 2) Kiểm và trừ trong MỘT câu UPDATE, cả lệnh chuyển trong MỘT transaction
async fn transfer_atomic(db: &PgPool, from: i64, to: i64, amt: i64) -> Result<(), AppErr> { «atomic»
    let mut tx = db.begin().await?;                  // drop mà chưa commit → ROLLBACK «atBegin»
    let n = sqlx::query("UPDATE wallets SET balance = balance - $2 WHERE id = $1 AND balance >= $2") «atDebit»
        .bind(from).bind(amt).execute(&mut *tx).await?.rows_affected(); «atDebit»
    if n == 0 { return Err(AppErr::Insufficient); }   // không đủ tiền «atCheckRows»
    sqlx::query("UPDATE wallets SET balance = balance + $2 WHERE id = $1") // 40P01 có thể ở đây «atCredit»
        .bind(to).bind(amt).execute(&mut *tx).await?; «atCredit»
    sqlx::query("INSERT INTO transfers (from_id, to_id, amount) VALUES ($1, $2, $3)") «atCommit»
        .bind(from).bind(to).bind(amt).execute(&mut *tx).await?; «atCommit»
    tx.commit().await?; Ok(())                       // nhả mọi khoá dòng «atCommit»
}

// 3) Khoá CẢ HAI ví theo thứ tự id trước khi làm gì → không thể có vòng chờ
async fn transfer_ordered(db: &PgPool, from: i64, to: i64, amt: i64) -> Result<(), AppErr> { «ordered»
    let mut tx = db.begin().await?;
    let ws: Vec<(i64, i64)> = sqlx::query_as( «ordLock»
        "SELECT id, balance FROM wallets WHERE id = ANY($1) ORDER BY id FOR UPDATE") «ordLock»
        .bind(vec![from, to]).fetch_all(&mut *tx).await?; «ordLock»
    let bal = ws.iter().find(|w| w.0 == from).map(|w| w.1).unwrap_or(0);
    if bal < amt { return Err(AppErr::Insufficient); } // an toàn: đang giữ khoá «ordCheck»
    sqlx::query("UPDATE wallets SET balance = balance - $2 WHERE id = $1").bind(from).bind(amt).execute(&mut *tx).await?; «ordUpdate»
    sqlx::query("UPDATE wallets SET balance = balance + $2 WHERE id = $1").bind(to).bind(amt).execute(&mut *tx).await?; «ordUpdate»
    sqlx::query("INSERT INTO transfers (from_id, to_id, amount) VALUES ($1, $2, $3)") «ordCommit»
        .bind(from).bind(to).bind(amt).execute(&mut *tx).await?; «ordCommit»
    tx.commit().await?; Ok(()) «ordCommit»
}

// 4) Sổ cái hai bút toán + idempotency key (vẫn khoá theo thứ tự như cách 3)
async fn transfer_ledger(db: &PgPool, key: &str, from: i64, to: i64, amt: i64) -> Result<i64, AppErr> { «ledger»
    let mut tx = db.begin().await?;
    let ins: Option<i64> = sqlx::query_scalar( «ledClaim»
        "INSERT INTO transfers (idem_key, from_id, to_id, amount) VALUES ($1, $2, $3, $4) \\ «ledClaim»
         ON CONFLICT (idem_key) DO NOTHING RETURNING id") «ledClaim»
        .bind(key).bind(from).bind(to).bind(amt).fetch_optional(&mut *tx).await?; «ledClaim»
    let Some(id) = ins else {                        // key đã có: lần bấm trước đã chuyển rồi «ledReplay»
        return Ok(sqlx::query_scalar("SELECT id FROM transfers WHERE idem_key = $1").bind(key).fetch_one(&mut *tx).await?); «ledReplay»
    };
    lock_in_order(&mut tx, from, to, amt).await?;    // y như cách 3 «ledLock»
    sqlx::query("UPDATE wallets SET balance = balance - $2 WHERE id = $1").bind(from).bind(amt).execute(&mut *tx).await?; «ledEntries»
    sqlx::query("UPDATE wallets SET balance = balance + $2 WHERE id = $1").bind(to).bind(amt).execute(&mut *tx).await?; «ledEntries»
    sqlx::query("INSERT INTO ledger_entries (transfer_id, wallet_id, amount) VALUES ($1, $2, -$4::bigint), ($1, $3, $4)") «ledEntries»
        .bind(id).bind(from).bind(to).bind(amt).execute(&mut *tx).await?; «ledEntries»
    tx.commit().await?;                              // số dư + 2 bút toán cùng lúc «ledCommit»
    Ok(id)
}
`,
  },
};

const SQL = `-- schema.sql: ví, lệnh chuyển, sổ cái (PostgreSQL)
CREATE TABLE wallets (
  id      bigint PRIMARY KEY,
  owner   text   NOT NULL,
  balance bigint NOT NULL           -- VND, số nguyên: không dùng float cho tiền
);
INSERT INTO wallets VALUES (1, 'Alice', 1000000), (2, 'Bình', 500000);

CREATE TABLE transfers (
  id         bigserial PRIMARY KEY,
  idem_key   text UNIQUE,           -- chống bấm đúp / retry (cách 4)
  from_id    bigint NOT NULL REFERENCES wallets(id),
  to_id      bigint NOT NULL REFERENCES wallets(id),
  amount     bigint NOT NULL CHECK (amount > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Sổ cái: chỉ INSERT, không bao giờ UPDATE/DELETE
CREATE TABLE ledger_entries (
  id          bigserial PRIMARY KEY,
  transfer_id bigint REFERENCES transfers(id),  -- NULL = số dư đầu kỳ (đơn giản hoá)
  wallet_id   bigint NOT NULL REFERENCES wallets(id),
  amount      bigint NOT NULL                   -- âm: ghi nợ, dương: ghi có
);
CREATE INDEX ON ledger_entries (wallet_id);
INSERT INTO ledger_entries (wallet_id, amount) VALUES (1, 1000000), (2, 500000);

-- Lưới an toàn cuối: số dư không bao giờ âm (lỗi 23514 thay vì âm)
ALTER TABLE wallets ADD CONSTRAINT balance_non_negative CHECK (balance >= 0);

-- Đối soát 1: mỗi lệnh chuyển có tổng bút toán = 0
SELECT transfer_id, SUM(amount) FROM ledger_entries
WHERE transfer_id IS NOT NULL
GROUP BY transfer_id HAVING SUM(amount) <> 0;          -- phải ra 0 dòng

-- Đối soát 2: số dư = tổng bút toán của ví (chạy hằng đêm, có alert)
SELECT w.id, w.balance, COALESCE(SUM(l.amount), 0) AS ledger_sum
FROM wallets w LEFT JOIN ledger_entries l ON l.wallet_id = w.id
GROUP BY w.id, w.balance
HAVING w.balance <> COALESCE(SUM(l.amount), 0);          -- phải ra 0 dòng

-- Deadlock: Postgres chờ deadlock_timeout rồi mới dò vòng chờ
SHOW deadlock_timeout;                                   -- mặc định 1s
SELECT pid, wait_event_type, state, left(query, 60)
FROM pg_stat_activity WHERE wait_event_type = 'Lock';
SELECT locktype, relation::regclass, transactionid, mode, granted, pid
FROM pg_locks WHERE NOT granted;
`;

const sqlLine = (needle: string) => SQL.split('\n').findIndex((l) => l.includes(needle)) + 1;
const sq = (from: string, to?: string) => `schema.sql:${sqlLine(from)}${to ? `-${sqlLine(to)}` : ''}`;

/* ---------------- Kịch bản ---------------- */

function build(inputs: InputValues) {
  const strat = (['naive', 'atomic', 'ordered', 'ledger'].includes(String(inputs.strategy)) ? inputs.strategy : 'naive') as Strat;
  const scen = (inputs.scenario === 'cross' ? 'cross' : 'double') as Scen;
  const crash = inputs.crash === true;
  const dbl = scen === 'double';

  const r = recorder<S>({
    mode: 'intro',
    evs: [],
    wallets: [
      { id: 1, owner: 'Alice', balance: A0, lock: '', hl: false },
      { id: 2, owner: 'Bình', balance: B0, lock: '', hl: false },
    ],
    ghost: null,
    rows: strat === 'ledger' ? [['đầu kỳ', '1 Alice', '+1.000.000'], ['đầu kỳ', '2 Bình', '+500.000']] : [],
    rowsHl: [],
    lanes: [
      { text: 'chưa chạy', tone: 'muted' },
      { text: 'chưa chạy', tone: 'muted' },
    ],
    stats: { ok: 0, rej: 0, err: 0, replay: 0, dead: 0, wait: 0 },
    expect: dbl ? 'Đúng ra: Alice 300.000 · Bình 1.200.000' : 'Đúng ra: Alice 900.000 · Bình 600.000',
    recon: strat === 'ledger' ? { text: 'Đối soát sổ cái: chưa chạy', tone: 'muted' } : { text: 'Không có sổ cái: không đối soát được', tone: 'muted' },
    verdict: null,
  });
  const s = r.state;
  let nid = 0;
  let row = -1;
  // same = true: đặt cùng hàng với sự kiện trước (hai request làm cùng lúc)
  const ev = (lane: Lane, t: string, text: string, res: string | undefined, tone: Tone, opt: { same?: boolean; wait?: boolean } = {}) => {
    if (!opt.same) row++;
    s.evs.push({ id: `e${nid++}`, lane, row, t, text, res, tone, wait: opt.wait });
  };
  const W = (id: number) => s.wallets[id - 1];
  const setBal = (id: number, v: number) => {
    W(id).balance = v;
    W(id).hl = true;
  };
  const lock = (id: number, text: string) => {
    W(id).lock = text;
  };
  const lane = (i: 0 | 1, text: string, tone: Tone) => {
    s.lanes[i] = { text, tone };
  };
  const step = (opts: Parameters<typeof r.step>[0], fn?: (s: S) => void) =>
    r.step(opts, (st) => {
      st.wallets.forEach((w) => (w.hl = false));
      st.rowsHl = [];
      fn?.(st);
    });
  const addRow = (cells: string[]) => {
    s.rows.push(cells);
    s.rowsHl.push(s.rows.length - 1);
  };

  /* ---------- 1. Bài toán ---------- */
  step({
    title: 'Bài toán: chuyển tiền trong ví điện tử',
    note: (
      <>
        <p>
          Bạn là backend dev của một ví điện tử nhỏ: <b>200.000 người dùng</b>, giờ cao điểm khoảng <b>300 lệnh chuyển/giây</b>. Hệ thống gồm{' '}
          <b>3 instance API</b> sau load balancer và <b>1 PostgreSQL</b>. Không có gì cao siêu.
        </p>
        <p>
          Hai ví để theo dõi: <b>Alice (id 1) có 1.000.000 ₫</b>, <b>Bình (id 2) có 500.000 ₫</b>. Tổng tiền trong hệ thống là 1.500.000 ₫.
          Chuyển qua chuyển lại bao nhiêu lần thì con số này cũng <b>không được đổi</b>. Đó là bất biến số 1.
        </p>
        <p>
          Sếp giao ba yêu cầu: tiền <b>không mất</b>, số dư <b>không âm</b>, và một lần bấm <b>không bị trừ hai lần</b>.
        </p>
      </>
    ),
    code: sq('CREATE TABLE wallets', "INSERT INTO wallets"),
    log: log.app('wallets: Alice=1.000.000, Bình=500.000 (tổng 1.500.000)'),
  });

  /* ---------- 2. Tình huống ---------- */
  step(
    {
      title: dbl ? 'Tình huống: Alice bấm "Chuyển 700.000" hai lần' : 'Tình huống: A→B và B→A cùng một lúc',
      note: dbl ? (
        <>
          <p>
            Alice chuyển <b>700.000 ₫</b> cho Bình. Mạng 4G chậm, nút "Chuyển" quay mãi, cô bấm thêm lần nữa. App không khoá nút, nên có{' '}
            <b>hai request y hệt</b>. Load balancer chia đều: request 1 (R1) vào <code>api-1</code>, request 2 (R2) vào <code>api-2</code>, cách
            nhau 3 ms.
          </p>
          <p>
            Kết quả đúng: chỉ <b>một</b> lệnh chuyển xảy ra. Alice còn 300.000 ₫, Bình có 1.200.000 ₫. Lần bấm thứ hai phải bị từ chối, hoặc
            tốt hơn: được nhận ra là cùng một lệnh.
          </p>
        </>
      ) : (
        <>
          <p>
            Cùng một giây: Alice chuyển <b>300.000 ₫</b> cho Bình (T1, vào <code>api-1</code>), còn Bình chuyển <b>200.000 ₫</b> cho Alice (T2,
            vào <code>api-2</code>). Hai lệnh hợp lệ, cả hai đều đủ tiền.
          </p>
          <p>
            Kết quả đúng: Alice = 1.000.000 − 300.000 + 200.000 = <b>900.000 ₫</b>, Bình = 500.000 + 300.000 − 200.000 = <b>600.000 ₫</b>.
            Tổng vẫn 1.500.000 ₫. Hai lệnh chạm vào <b>cùng hai dòng</b> nhưng theo thứ tự ngược nhau: chuyện này sẽ quan trọng.
          </p>
        </>
      ),
      log: dbl
        ? [log.net('api-1 ← POST /transfers {from:1,to:2,amount:700000}'), log.net('api-2 ← POST /transfers {from:1,to:2,amount:700000} (+3 ms)')]
        : [log.net('api-1 ← POST /transfers {from:1,to:2,amount:300000}'), log.net('api-2 ← POST /transfers {from:2,to:1,amount:200000}')],
    },
    (st) => {
      st.mode = 'run';
      lane(0, dbl ? 'bấm lần 1' : 'Alice gửi', 'app');
      lane(1, dbl ? 'bấm lần 2' : 'Bình gửi', 'app');
    },
  );

  /* ---------- 3. Code đang chạy ---------- */
  const codeIntro: Record<Strat, { title: string; note: ReactNode; code: string }> = {
    naive: {
      title: 'Code ngây thơ: đọc số dư → kiểm → ghi',
      code: 'wallet:@naive,@naiveRead,@naiveCheck,@naiveWrite',
      note: (
        <>
          <p>
            Đây là phiên bản mà gần như ai cũng viết lần đầu, vì nó giống hệt cách ta nghĩ: đọc số dư, nếu đủ thì trừ bên gửi, cộng bên nhận,
            ghi lại lịch sử. Chạy thử bằng Postman: đúng. Viết unit test: xanh.
          </p>
          <p>
            Hai vấn đề nằm im trong code: (1) giữa lúc <b>đọc</b> và lúc <b>ghi</b> có một khoảng trống, ai khác cũng có thể đọc trong khoảng đó;
            (2) bốn câu lệnh chạy <b>riêng lẻ</b> (autocommit), không có transaction bọc lại.
          </p>
        </>
      ),
    },
    atomic: {
      title: 'Cách 2: kiểm và trừ trong MỘT câu UPDATE',
      code: 'wallet:@atomic,@atBegin,@atDebit',
      note: (
        <>
          <p>
            Bản ngây thơ hỏng vì "kiểm" và "ghi" là hai bước tách rời. Sửa: gộp chúng vào <b>một câu lệnh</b>:{' '}
            <code>UPDATE wallets SET balance = balance - $amt WHERE id = $1 AND balance &gt;= $amt</code>. Postgres khoá dòng khi cập nhật, nên
            không ai chen vào giữa được. Nếu không đủ tiền, câu lệnh cập nhật <b>0 dòng</b> và ta biết ngay.
          </p>
          <p>
            Thêm nữa, trừ và cộng nằm trong <b>một transaction</b>: hoặc cả hai cùng xảy ra, hoặc không gì cả.
          </p>
        </>
      ),
    },
    ordered: {
      title: 'Cách 3: khoá cả hai ví theo thứ tự id',
      code: 'wallet:@ordered,@ordLock,@ordCheck',
      note: (
        <>
          <p>
            Cách 2 đúng về tiền nhưng có thể <b>deadlock</b> khi A→B và B→A chạy cùng lúc (mỗi bên khoá ví của mình trước). Sửa: đầu transaction,
            khoá <b>cả hai</b> dòng bằng <code>SELECT … WHERE id IN (from, to) ORDER BY id FOR UPDATE</code>. Ai cũng xin khoá theo cùng một
            thứ tự (id nhỏ trước), nên không bao giờ có vòng chờ.
          </p>
          <p>Khi đã giữ khoá, kiểm số dư trong code là an toàn: không ai đổi được hai dòng này cho tới khi ta COMMIT.</p>
        </>
      ),
    },
    ledger: {
      title: 'Cách 4: sổ cái hai bút toán + idempotency key',
      code: 'wallet:@ledger,@ledKey,@ledClaim',
      note: (
        <>
          <p>
            Cách 3 đúng về khoá, nhưng còn hai lỗ hổng: bấm đúp với số tiền nhỏ vẫn chuyển <b>hai lần</b>, và nếu số dư bị sai vì một bug nào đó
            thì không có gì để đối chiếu. Cách 4 thêm hai thứ:
          </p>
          <ul>
            <li>
              <b>Idempotency key</b>: client sinh một key khi mở form, gửi kèm mọi lần bấm. Cột <code>transfers.idem_key</code> có{' '}
              <code>UNIQUE</code>, nên cùng một key chỉ tạo được một lệnh.
            </li>
            <li>
              <b>Sổ cái kép</b>: mỗi lệnh ghi hai bút toán, −amount cho bên gửi, +amount cho bên nhận. Tổng luôn bằng 0, và số dư của ví phải
              bằng tổng bút toán của nó.
            </li>
          </ul>
        </>
      ),
    },
  };
  const recap =
    strat === 'naive' ? null : dbl ? (
      <p className="muted">
        Nhắc lại bản ngây thơ (cách 1) ở tình huống này: cả hai request đều đọc 1.000.000, cả hai "thành công", bảng transfers ghi 1.400.000 nhưng
        tiền chỉ đi 700.000 (lost update). Viết <code>balance = balance - $amt</code> mà vẫn kiểm ở app thì Alice còn −400.000.
      </p>
    ) : (
      <p className="muted">
        Nhắc lại bản ngây thơ (cách 1) ở tình huống này: hai request ghi đè số dư của nhau, cuối cùng Alice 900.000, Bình 800.000: hệ thống tự sinh
        ra 200.000 ₫.
      </p>
    );
  step(
    {
      title: codeIntro[strat].title,
      note: (
        <>
          {codeIntro[strat].note}
          {recap}
        </>
      ),
      code: codeIntro[strat].code,
      log: log.app(`chiến lược: ${STRAT_LABEL[strat]}`),
    },
    (st) => {
      if (strat === 'ledger') st.recon = { text: 'Đối soát sổ cái: chưa chạy', tone: 'dns' };
    },
  );

  /* ---------- 4. Chạy ---------- */
  const ghostThenRestore = (title: string, note: ReactNode, ghost: { a: number; b: number; label: string }, logs: ReturnType<typeof log.app>[], code: string) => {
    step({ title, note, code, log: logs }, (st) => {
      st.ghost = ghost;
    });
  };

  if (strat === 'naive' && dbl) {
    step(
      {
        title: 't=0 ms · R1 đọc số dư Alice: 1.000.000',
        note: (
          <p>
            R1 chạy <code>SELECT balance FROM wallets WHERE id = 1</code>. Câu SELECT thường <b>không khoá</b> gì cả. R1 mang con số
            1.000.000 về RAM của <code>api-1</code>. Từ giây phút này, con số đó có thể trở nên cũ bất cứ lúc nào.
          </p>
        ),
        code: 'wallet:@naiveRead',
        log: log.app('R1: SELECT balance WHERE id=1 → 1000000'),
      },
      () => {
        ev(0, '0ms', 'SELECT balance … id=1', '→ 1.000.000', 'kernel');
        lane(0, 'đã đọc A', 'kernel');
      },
    );
    step(
      {
        title: 't=3 ms · R2 cũng đọc: vẫn 1.000.000',
        note: (
          <p>
            R2 ở <code>api-2</code> chạy đúng câu đó. R1 chưa ghi gì, nên R2 cũng thấy <b>1.000.000</b>. Đây chính là <b>cửa sổ race</b>: khoảng
            thời gian từ lúc một request đọc tới lúc nó ghi. Request nào đọc trong cửa sổ đó đều thấy số cũ.
          </p>
        ),
        code: 'wallet:@naiveRead',
        log: log.app('R2: SELECT balance WHERE id=1 → 1000000 (R1 chưa ghi)'),
      },
      () => {
        ev(1, '3ms', 'SELECT balance … id=1', '→ 1.000.000 (số sắp cũ)', 'kernel');
        lane(1, 'đã đọc A', 'kernel');
      },
    );
    step(
      {
        title: 't=4 ms · Cả hai kiểm: 1.000.000 ≥ 700.000, đủ tiền',
        note: (
          <p>
            Cả hai đều so <code>1.000.000 &gt;= 700.000</code> trong RAM của mình và kết luận "đủ tiền". Phép kiểm đúng, nhưng nó kiểm trên một
            bản sao. Database không hề biết có phép kiểm này.
          </p>
        ),
        code: 'wallet:@naiveCheck',
        log: log.app('R1, R2: 1000000 >= 700000 → đủ'),
      },
      () => {
        ev(0, '4ms', 'if 1.000.000 >= 700.000', '✓ đủ (kiểm trong RAM)', 'app');
        ev(1, '4ms', 'if 1.000.000 >= 700.000', '✓ đủ (kiểm trong RAM)', 'app', { same: true });
      },
    );
    step(
      {
        title: 't=6 ms · R1 ghi Alice = 300.000',
        note: (
          <p>
            R1 tính <code>1.000.000 − 700.000 = 300.000</code> trong code rồi ghi thẳng con số đó: <code>UPDATE wallets SET balance = 300000</code>.
            Câu lệnh chạy autocommit: ghi xong là commit ngay.
          </p>
        ),
        code: 'wallet:@naiveWrite',
        log: log.app('R1: UPDATE wallets SET balance=300000 WHERE id=1'),
      },
      () => {
        ev(0, '6ms', 'UPDATE … SET balance=300000', 'Alice = 300.000', 'kernel');
        setBal(1, 300_000);
      },
    );
    step(
      {
        title: 't=8 ms · R2 ghi Alice = 300.000: lost update',
        note: (
          <>
            <p>
              R2 cũng tính từ 1.000.000 nên cũng ghi <b>300.000</b>. Postgres chạy câu lệnh không lỗi gì: nó chỉ làm đúng điều được bảo. Lần trừ
              của R1 bị <b>ghi đè</b> mất. Hiện tượng này tên là <b>lost update</b>.
            </p>
            <p>Alice đã "chi" 700.000 hai lần, nhưng số dư chỉ giảm một lần.</p>
          </>
        ),
        code: 'wallet:@naiveWrite',
        log: log.warn('R2: UPDATE SET balance=300000 → ghi đè lần trừ của R1'),
      },
      () => {
        ev(1, '8ms', 'UPDATE … SET balance=300000', 'ghi đè R1: lost update!', 'danger');
        setBal(1, 300_000);
        lane(1, 'ghi đè!', 'danger');
      },
    );
    step(
      {
        title: 't=9 ms · Cả hai đọc ví Bình: 500.000',
        note: <p>Đến phần cộng tiền cho Bình. Lại đọc rồi tính trong code. Hai request đọc gần như cùng lúc, cùng thấy 500.000.</p>,
        code: 'wallet:@naiveCredit',
        log: log.app('R1, R2: SELECT balance WHERE id=2 → 500000'),
      },
      () => {
        ev(0, '9ms', 'SELECT balance … id=2', '→ 500.000', 'kernel');
        ev(1, '9ms', 'SELECT balance … id=2', '→ 500.000', 'kernel', { same: true });
      },
    );
    step(
      {
        title: 't=11 ms · Cả hai ghi Bình = 1.200.000: lost update lần 2',
        note: (
          <p>
            R1 ghi <code>500.000 + 700.000 = 1.200.000</code>. Một ms sau R2 ghi đúng con số đó. Lần cộng thứ hai cũng biến mất. Nhìn riêng số dư
            thì có vẻ "ổn", vì cả hai lần trừ và cộng đều bị nuốt bớt một lần.
          </p>
        ),
        code: 'wallet:@naiveCredit',
        log: [log.app('R1: UPDATE SET balance=1200000 WHERE id=2'), log.warn('R2: UPDATE SET balance=1200000 WHERE id=2 (ghi đè)')],
      },
      () => {
        ev(0, '11ms', 'UPDATE … SET balance=1200000', 'Bình = 1.200.000', 'kernel');
        ev(1, '12ms', 'UPDATE … SET balance=1200000', 'ghi đè lần 2', 'danger', { same: true });
        setBal(2, 1_200_000);
      },
    );
    step(
      {
        title: 't=14 ms · Hai INSERT transfers, hai lần "200 OK"',
        note: (
          <p>
            Mỗi request ghi một dòng lịch sử vào <code>transfers</code> rồi trả <code>200 OK</code>. Alice thấy hai biên lai chuyển 700.000. Bình
            nhận hai thông báo "+700.000".
          </p>
        ),
        code: 'wallet:@naiveInsert',
        log: [log.app('R1: INSERT transfers #501 → 200'), log.app('R2: INSERT transfers #502 → 200')],
      },
      (st) => {
        ev(0, '14ms', 'INSERT INTO transfers …', '200 OK · #501', 'ok');
        ev(1, '15ms', 'INSERT INTO transfers …', '200 OK · #502', 'ok', { same: true });
        addRow(['#501', '1 → 2', '700.000']);
        addRow(['#502', '1 → 2', '700.000']);
        st.stats.ok = 2;
        lane(0, '200 OK', 'ok');
        lane(1, '200 OK', 'ok');
      },
    );
    step(
      {
        title: 'Kết quả: 2 lệnh "thành công", tiền chỉ đi 1 lần',
        note: (
          <>
            <p>
              Bảng <code>transfers</code> nói Alice đã chuyển <b>1.400.000 ₫</b> từ một ví chỉ có 1.000.000. Số dư thì nói cô mới chuyển 700.000.
              Hai nguồn sự thật <b>lệch nhau 700.000 ₫</b>. Tổng tiền vẫn 1.500.000 nên không ai phát hiện, cho tới khi kế toán đối chiếu cuối
              tháng.
            </p>
            <p>Lỗi thật sự: lệnh thứ hai lẽ ra phải bị từ chối (hết tiền) hoặc được nhận ra là bấm đúp. Nó lại "thành công".</p>
          </>
        ),
        log: log.warn('transfers: 1.400.000 · số dư giảm: 700.000 → lệch 700.000'),
      },
      (st) => {
        ev(2, '15ms', 'Kết quả: 2 lệnh "OK", số dư chỉ trừ 1 lần', 'sổ sách lệch 700.000 ₫', 'danger');
        st.verdict = { text: 'sổ sách lệch 700.000 ₫ ✗', tone: 'danger' };
      },
    );
    ghostThenRestore(
      'Sửa nửa vời: balance = balance − $amt',
      <>
        <p>
          Junior thường sửa: thay vì ghi con số tính sẵn, ghi <code>SET balance = balance - 700000</code>. Postgres tự cộng trừ trên giá trị mới
          nhất nên không còn lost update. Nhưng phép kiểm "đủ tiền" vẫn nằm ở app, dựa trên số 1.000.000 đọc từ trước.
        </p>
        <p>
          Kết quả: cả hai lần trừ đều được áp dụng. Alice còn <b>−400.000 ₫</b>. Cô vừa tiêu 1.400.000 từ ví 1.000.000. Đây là{' '}
          <b>double-spend</b>, tệ hơn lost update vì tiền thật đã ra khỏi hệ thống.
        </p>
      </>,
      { a: A0 - 1_400_000, b: B0 + 1_400_000, label: 'giả sử SET balance = balance − $amt' },
      [log.warn('giả sử: 1000000 − 700000 − 700000 = −400000')],
      'wallet:@naiveCheck,@naiveWrite',
    );
  } else if (strat === 'naive') {
    step(
      {
        title: 't=0 ms · T1 đọc Alice, T2 đọc Bình: đều đủ tiền',
        note: (
          <p>
            T1 đọc ví Alice (1.000.000, đủ để chuyển 300.000). T2 đọc ví Bình (500.000, đủ để chuyển 200.000). Hai phép kiểm đều đúng. Không
            ai khoá gì.
          </p>
        ),
        code: 'wallet:@naiveRead,@naiveCheck',
        log: [log.app('T1: SELECT id=1 → 1000000 ≥ 300000'), log.app('T2: SELECT id=2 → 500000 ≥ 200000')],
      },
      () => {
        ev(0, '0ms', 'SELECT balance … id=1', '→ 1.000.000 ✓ đủ', 'kernel');
        ev(1, '0ms', 'SELECT balance … id=2', '→ 500.000 ✓ đủ', 'kernel', { same: true });
        lane(0, 'đã đọc A', 'kernel');
        lane(1, 'đã đọc B', 'kernel');
      },
    );
    step(
      {
        title: 't=3 ms · T1 ghi Alice = 700.000',
        note: <p>T1 tính 1.000.000 − 300.000 = 700.000 và ghi thẳng con số đó. Autocommit: có hiệu lực ngay.</p>,
        code: 'wallet:@naiveWrite',
        log: log.app('T1: UPDATE SET balance=700000 WHERE id=1'),
      },
      () => {
        ev(0, '3ms', 'UPDATE … SET balance=700000', 'Alice = 700.000', 'kernel');
        setBal(1, 700_000);
      },
    );
    step(
      {
        title: 't=4 ms · T1 đọc Bình: 500.000 (sắp cũ)',
        note: (
          <p>
            T1 chuyển sang phần cộng tiền: đọc ví Bình, thấy 500.000. Nhưng T2 đang chuẩn bị trừ 200.000 từ chính ví này. Con số T1 vừa đọc sắp
            hết đúng.
          </p>
        ),
        code: 'wallet:@naiveCredit',
        log: log.app('T1: SELECT id=2 → 500000'),
      },
      () => {
        ev(0, '4ms', 'SELECT balance … id=2', '→ 500.000 (sắp cũ!)', 'kernel');
      },
    );
    step(
      {
        title: 't=5 ms · T2 ghi Bình = 300.000',
        note: <p>T2 ghi 500.000 − 200.000 = 300.000 vào ví Bình. Đúng với T2, nhưng T1 đang cầm con số 500.000 trong RAM.</p>,
        code: 'wallet:@naiveWrite',
        log: log.app('T2: UPDATE SET balance=300000 WHERE id=2'),
      },
      () => {
        ev(1, '5ms', 'UPDATE … SET balance=300000', 'Bình = 300.000', 'kernel');
        setBal(2, 300_000);
      },
    );
    step(
      {
        title: 't=6 ms · T2 đọc Alice: 700.000',
        note: <p>T2 đọc ví Alice để cộng tiền. T1 đã ghi xong nên T2 thấy 700.000. Phía này may mắn đọc đúng.</p>,
        code: 'wallet:@naiveCredit',
        log: log.app('T2: SELECT id=1 → 700000'),
      },
      () => {
        ev(1, '6ms', 'SELECT balance … id=1', '→ 700.000', 'kernel');
      },
    );
    step(
      {
        title: 't=7 ms · T1 ghi Bình = 800.000: ghi đè lần trừ của T2',
        note: (
          <p>
            T1 ghi <code>500.000 + 300.000 = 800.000</code> vào ví Bình. Lần trừ 200.000 của T2 vừa <b>biến mất</b>. Postgres không báo lỗi: hai
            câu UPDATE riêng lẻ, mỗi câu đều hợp lệ.
          </p>
        ),
        code: 'wallet:@naiveCredit',
        log: log.warn('T1: UPDATE SET balance=800000 WHERE id=2 → ghi đè 300000 của T2'),
      },
      () => {
        ev(0, '7ms', 'UPDATE … SET balance=800000', 'ghi đè lần trừ của T2!', 'danger');
        setBal(2, 800_000);
        lane(0, 'ghi đè!', 'danger');
      },
    );
    step(
      {
        title: 't=8 ms · T2 ghi Alice = 900.000, hai lần "200 OK"',
        note: <p>T2 ghi 700.000 + 200.000 = 900.000 vào ví Alice, rồi cả hai INSERT lịch sử và trả 200. Hai người dùng đều vui.</p>,
        code: 'wallet:@naiveCredit,@naiveInsert',
        log: [log.app('T2: UPDATE SET balance=900000 WHERE id=1'), log.app('T1, T2: INSERT transfers → 200')],
      },
      (st) => {
        ev(1, '8ms', 'UPDATE … SET balance=900000', 'Alice = 900.000', 'kernel');
        ev(0, '9ms', 'INSERT INTO transfers …', '200 OK · #501', 'ok');
        ev(1, '9ms', 'INSERT INTO transfers …', '200 OK · #502', 'ok', { same: true });
        setBal(1, 900_000);
        addRow(['#501', '1 → 2', '300.000']);
        addRow(['#502', '2 → 1', '200.000']);
        st.stats.ok = 2;
        lane(0, '200 OK', 'ok');
        lane(1, '200 OK', 'ok');
      },
    );
    step(
      {
        title: 'Kết quả: hệ thống tự sinh ra 200.000 ₫',
        note: (
          <>
            <p>
              Alice 900.000 (đúng). Bình <b>800.000</b> (đúng ra 600.000). Tổng tiền <b>1.700.000 ₫</b>, nhiều hơn lúc đầu 200.000. Bình vừa có
              200.000 ₫ từ hư không, và có thể rút ra ngân hàng.
            </p>
            <p>Không có exception, không có log lỗi. Chỉ phát hiện được nếu có ai cộng tổng số dư lại và so với tổng tiền nạp vào.</p>
          </>
        ),
        log: log.warn('tổng tiền = 1.700.000 ≠ 1.500.000 → sinh ra 200.000'),
      },
      (st) => {
        ev(2, '9ms', 'Kết quả: Alice 900.000 · Bình 800.000', 'tổng 1.700.000: sinh ra 200.000 ₫', 'danger');
        st.verdict = { text: 'tiền tự sinh 200.000 ₫ ✗', tone: 'danger' };
      },
    );
    ghostThenRestore(
      'Sửa nửa vời: balance = balance ± $amt',
      <>
        <p>
          Nếu ghi <code>SET balance = balance - $amt</code> và <code>balance + $amt</code>, Postgres cộng trừ trên giá trị mới nhất. Ở tình huống
          này kết quả đúng: 900.000 / 600.000.
        </p>
        <p>
          Nhưng phép kiểm "đủ tiền" vẫn dựa trên số đọc từ trước, và vẫn không có transaction. Bình gửi hai lệnh 400.000 song song khi có 500.000:
          cả hai qua kiểm, ví còn −300.000. Và nếu <code>api-1</code> chết giữa lúc trừ và lúc cộng, tiền biến mất. Sửa một nửa thì lỗi chỉ hiếm
          hơn, không hết.
        </p>
      </>,
      { a: 900_000, b: 600_000, label: 'giả sử SET balance = balance ± $amt' },
      [log.app('giả sử: Alice 900000, Bình 600000 (đúng ở kịch bản này)')],
      'wallet:@naiveWrite,@naiveCredit',
    );
  } else if (strat === 'atomic' && dbl) {
    step(
      {
        title: 't=0 ms · R1: UPDATE … WHERE balance ≥ 700.000 → 1 dòng',
        note: (
          <>
            <p>
              R1 mở transaction và chạy <code>UPDATE wallets SET balance = balance - 700000 WHERE id = 1 AND balance &gt;= 700000</code>. Postgres
              tìm dòng, <b>khoá dòng</b> (row lock), kiểm điều kiện và ghi, tất cả trong một câu lệnh. Kết quả <code>UPDATE 1</code>.
            </p>
            <p>Khoá này giữ tới khi R1 COMMIT hoặc ROLLBACK, không phải tới hết câu lệnh.</p>
          </>
        ),
        code: 'wallet:@atBegin,@atDebit',
        log: log.app('R1: BEGIN; UPDATE … WHERE id=1 AND balance>=700000 → UPDATE 1'),
      },
      () => {
        ev(0, '0ms', 'UPDATE id=1 SET bal=bal-700k', 'UPDATE 1 · Alice 300.000 · khoá A', 'kernel');
        setBal(1, 300_000);
        lock(1, 'R1 giữ');
        lane(0, 'giữ khoá A', 'kernel');
      },
    );
    step(
      {
        title: 't=3 ms · R2: cùng câu UPDATE → phải chờ khoá',
        note: (
          <p>
            R2 chạy đúng câu đó. Dòng Alice đang bị R1 khoá, nên R2 <b>đứng chờ</b>. Không ai đọc được "số cũ" để ra quyết định nữa: phép kiểm
            nằm trong câu UPDATE, và câu UPDATE phải xếp hàng.
          </p>
        ),
        code: 'wallet:@atDebit',
        log: log.os('R2: UPDATE id=1 … → chờ row lock (R1 giữ)'),
      },
      () => {
        ev(1, '3ms', 'UPDATE id=1 SET bal=bal-700k', '⏳ chờ khoá dòng A (R1 giữ)', 'dns', { wait: true });
        lock(1, 'R1 giữ · R2 chờ');
        lane(1, 'chờ khoá A', 'dns');
      },
    );
    step(
      {
        title: 't=5 ms · R1 cộng tiền cho Bình',
        note: (
          <p>
            Vẫn trong transaction, R1 chạy <code>UPDATE wallets SET balance = balance + 700000 WHERE id = 2</code>. Bình 1.200.000. R1 giờ giữ khoá
            cả hai dòng.
          </p>
        ),
        code: 'wallet:@atCredit',
        log: log.app('R1: UPDATE id=2 SET balance=balance+700000'),
      },
      () => {
        ev(0, '5ms', 'UPDATE id=2 SET bal=bal+700k', 'Bình 1.200.000 · khoá B', 'kernel');
        setBal(2, 1_200_000);
        lock(2, 'R1 giữ');
      },
    );
    step(
      {
        title: 't=6 ms · R1: INSERT transfers, COMMIT, nhả khoá',
        note: <p>R1 ghi lịch sử và COMMIT. Ba thay đổi có hiệu lực cùng lúc. Khoá trên hai dòng được nhả, R2 được đánh thức.</p>,
        code: 'wallet:@atCommit',
        log: log.ok('R1: INSERT transfers #501; COMMIT → 200'),
      },
      (st) => {
        ev(0, '6ms', 'INSERT transfers; COMMIT', '200 OK · #501 · nhả khoá', 'ok');
        addRow(['#501', '1 → 2', '700.000']);
        lock(1, 'R2 giữ');
        lock(2, '');
        st.stats.ok = 1;
        lane(0, '200 OK', 'ok');
      },
    );
    step(
      {
        title: 'R2 tỉnh dậy: Postgres đánh giá lại WHERE trên bản mới',
        note: (
          <>
            <p>
              Đây là chi tiết quan trọng của <b>READ COMMITTED</b> trong Postgres: khi một UPDATE phải chờ dòng bị khoá, và dòng đó vừa được
              transaction khác cập nhật, Postgres lấy <b>phiên bản mới nhất</b> của dòng và <b>kiểm lại điều kiện WHERE</b> trên đó.
            </p>
            <p>
              Bản mới: balance = 300.000. <code>300.000 &gt;= 700.000</code>? Sai. Dòng không còn khớp: <code>UPDATE 0</code>.
            </p>
          </>
        ),
        code: 'wallet:@atDebit,@atCheckRows',
        log: log.app('R2: kiểm lại WHERE trên bản mới (300000 >= 700000? sai) → UPDATE 0'),
      },
      () => {
        ev(1, '6ms', 'kiểm lại WHERE trên bản mới', '300.000 >= 700.000? ✗ → UPDATE 0', 'dns');
      },
    );
    step(
      {
        title: 'R2: 0 dòng → ROLLBACK → 422 "Số dư không đủ"',
        note: (
          <p>
            Code thấy <code>rowsAffected == 0</code>, ROLLBACK và trả <code>422</code>. Alice thấy lần bấm thứ hai báo "Số dư không đủ". Kết quả
            đúng: một lệnh, Alice 300.000, Bình 1.200.000. R2 chỉ phải chờ khoảng 3 ms.
          </p>
        ),
        code: 'wallet:@atCheckRows,@reject',
        log: log.ok('R2: ROLLBACK → 422 insufficient_funds'),
      },
      (st) => {
        ev(1, '7ms', 'rowCount = 0 → ROLLBACK', '422 Số dư không đủ', 'dns');
        lock(1, '');
        st.stats.rej = 1;
        st.stats.wait = 3;
        lane(1, '422', 'dns');
        st.verdict = { text: 'đúng: 1 lệnh, không âm ✓', tone: 'ok' };
      },
    );
    ghostThenRestore(
      'Nhưng nếu Alice bấm đúp lệnh 300.000?',
      <>
        <p>
          Cách 2 chặn được ở trên chỉ vì <b>tình cờ</b> lần thứ hai không đủ tiền. Đổi số: Alice bấm đúp lệnh <b>300.000</b>. Lần 1 trừ còn
          700.000, lần 2 kiểm lại thấy 700.000 ≥ 300.000, vẫn đủ: <b>trừ hai lần</b>, tổng 600.000.
        </p>
        <p>
          Database hoàn toàn nhất quán, không âm, không mất tiền. Nhưng sai về nghiệp vụ: Alice chỉ muốn chuyển một lần. Database không thể phân
          biệt "bấm đúp" với "hai lệnh thật". Cần thông tin từ client: idempotency key (cách 4).
        </p>
      </>,
      { a: A0 - 600_000, b: B0 + 600_000, label: 'giả sử bấm đúp lệnh 300.000' },
      [log.warn('giả sử 2 × 300000: cả hai UPDATE 1 → trừ 2 lần')],
      'wallet:@atDebit',
    );
  } else if (strat === 'atomic') {
    step(
      {
        title: 't=0 ms · T1 khoá Alice, T2 khoá Bình',
        note: (
          <p>
            T1 trừ ví Alice: <code>UPDATE … WHERE id = 1 AND balance &gt;= 300000</code>, khoá dòng 1. Cùng lúc T2 trừ ví Bình: khoá dòng 2. Mỗi
            transaction đang giữ <b>một</b> khoá. Chưa có gì sai.
          </p>
        ),
        code: 'wallet:@atBegin,@atDebit',
        log: [log.app('T1: UPDATE id=1 bal-300000 → UPDATE 1 (khoá A)'), log.app('T2: UPDATE id=2 bal-200000 → UPDATE 1 (khoá B)')],
      },
      () => {
        ev(0, '0ms', 'UPDATE id=1 SET bal=bal-300k', 'UPDATE 1 · khoá A', 'kernel');
        ev(1, '0ms', 'UPDATE id=2 SET bal=bal-200k', 'UPDATE 1 · khoá B', 'kernel', { same: true });
        setBal(1, 700_000);
        setBal(2, 300_000);
        lock(1, 'T1 giữ (chưa commit)');
        lock(2, 'T2 giữ (chưa commit)');
        lane(0, 'giữ A', 'kernel');
        lane(1, 'giữ B', 'kernel');
      },
    );
    step(
      {
        title: 't=2 ms · T1 cần khoá Bình → chờ T2',
        note: <p>T1 chuyển sang cộng tiền cho Bình: UPDATE dòng 2. Dòng 2 đang bị T2 khoá. T1 đứng chờ, vẫn giữ khoá dòng 1.</p>,
        code: 'wallet:@atCredit',
        log: log.os('T1: UPDATE id=2 → chờ khoá (T2 giữ)'),
      },
      () => {
        ev(0, '2ms', 'UPDATE id=2 SET bal=bal+300k', '⏳ chờ khoá B (T2 giữ)', 'dns', { wait: true });
        lock(2, 'T2 giữ · T1 chờ');
        lane(0, 'giữ A, chờ B', 'dns');
      },
    );
    step(
      {
        title: 't=3 ms · T2 cần khoá Alice → chờ T1: vòng chờ!',
        note: (
          <>
            <p>
              T2 cộng tiền cho Alice: UPDATE dòng 1, đang bị T1 khoá. T2 chờ T1, mà T1 lại đang chờ T2. Đây là <b>deadlock</b>: một vòng chờ khép
              kín, không bên nào tự thoát ra được.
            </p>
            <p>Nguyên nhân gốc: hai transaction xin khoá <b>theo thứ tự ngược nhau</b> (T1: 1 rồi 2; T2: 2 rồi 1).</p>
          </>
        ),
        code: 'wallet:@atCredit',
        log: log.warn('T2: UPDATE id=1 → chờ khoá (T1 giữ) → vòng chờ T1 ⇄ T2'),
      },
      () => {
        ev(1, '3ms', 'UPDATE id=1 SET bal=bal+200k', '⏳ chờ khoá A (T1 giữ)', 'danger', { wait: true });
        lock(1, 'T1 giữ · T2 chờ');
        lane(1, 'giữ B, chờ A', 'danger');
      },
    );
    step(
      {
        title: 't=1002 ms · Postgres phát hiện deadlock, huỷ T1 (40P01)',
        note: (
          <>
            <p>
              Postgres không dò deadlock liên tục (tốn kém). Một transaction chờ khoá quá <code>deadlock_timeout</code> (mặc định <b>1 giây</b>) thì
              nó mới chạy bộ dò vòng chờ. T1 chờ trước nên hết giờ trước: Postgres thấy vòng T1 → T2 → T1 và <b>huỷ chính T1</b> với lỗi{' '}
              <code>ERROR: deadlock detected</code>, SQLSTATE <code>40P01</code>.
            </p>
            <p>T1 bị rollback: lần trừ 300.000 của Alice được hoàn lại, khoá dòng 1 được nhả.</p>
          </>
        ),
        code: sq('SHOW deadlock_timeout'),
        log: [
          log.warn('ERROR: deadlock detected (SQLSTATE 40P01)'),
          log.os('DETAIL: Process 4121 waits for ShareLock on transaction 9002; blocked by process 4122.'),
        ],
      },
      (st) => {
        ev(2, '1002ms', 'Postgres: chờ quá deadlock_timeout (1s) → dò vòng chờ', 'ERROR 40P01 deadlock detected → huỷ T1', 'danger');
        setBal(1, A0);
        lock(1, 'T2 giữ');
        lock(2, 'T2 giữ');
        st.stats.dead = 1;
        st.stats.wait = 1000;
      },
    );
    step(
      {
        title: 'T1 nhận lỗi: 500 cho Alice',
        note: (
          <>
            <p>
              Code của cách 2 không xử lý 40P01, nên Alice nhận <code>500 deadlock_detected</code>. Lệnh của cô bị huỷ hoàn toàn (rollback), nên
              tiền vẫn đúng, nhưng một người dùng thấy lỗi và phải bấm lại.
            </p>
            <p>
              Ở 300 lệnh/giây, giả sử 1% là các cặp chéo nhau: 3 deadlock mỗi giây. Mỗi cái giữ 2 connection trong 1 giây. Pool 20 connection
              sẽ cạn rất nhanh.
            </p>
          </>
        ),
        code: 'wallet:@fail',
        log: log.warn('T1 → 500 deadlock_detected'),
      },
      (st) => {
        ev(0, '1002ms', 'ROLLBACK (bị Postgres huỷ)', '500 deadlock_detected', 'danger');
        st.stats.err = 1;
        lane(0, '500 lỗi', 'danger');
      },
    );
    step(
      {
        title: 'T2 nhận khoá Alice, COMMIT sau 1 giây',
        note: (
          <p>
            T2 có khoá dòng 1, cộng 200.000 cho Alice (1.200.000), ghi lịch sử và COMMIT. Bình nhận 200 OK, nhưng phải chờ <b>hơn 1 giây</b> cho
            một thao tác bình thường mất 5 ms. Tổng vẫn 1.500.000 (Alice 1.200.000, Bình 300.000) vì lệnh của Alice chưa hề xảy ra.
          </p>
        ),
        code: 'wallet:@atCredit,@atCommit',
        log: log.ok('T2: UPDATE id=1 → 1200000; COMMIT → 200 (sau 1003 ms)'),
      },
      (st) => {
        ev(1, '1003ms', 'UPDATE A +200k; INSERT; COMMIT', '200 OK · #502 (chờ 1.000 ms)', 'ok');
        setBal(1, 1_200_000);
        lock(1, '');
        lock(2, '');
        addRow(['#502', '2 → 1', '200.000']);
        st.stats.ok = 1;
        lane(1, '200 OK (1 s)', 'ok');
        st.expect = 'Đúng ra (cả 2 lệnh): Alice 900.000 · Bình 600.000';
        st.verdict = { text: 'tiền đúng, nhưng 1 lệnh lỗi + chờ 1 s', tone: 'dns' };
      },
    );
    step(
      {
        title: 'Retry khi gặp 40P01? Chỉ là băng dán',
        note: (
          <>
            <p>
              Cách chữa cháy phổ biến: bắt lỗi <code>40P01</code> và chạy lại <b>cả transaction</b> từ BEGIN (không phải chỉ câu lệnh lỗi). Lần
              chạy lại gần như chắc chắn thành công, Alice không thấy lỗi.
            </p>
            <p>
              Nhưng mỗi deadlock vẫn tốn <b>1 giây chờ</b> và giữ khoá suốt thời gian đó, chặn luôn các lệnh khác chạm vào hai ví này. Retry là
              lưới an toàn nên có. Cách chữa gốc là <b>đừng tạo vòng chờ</b>: cách 3.
            </p>
          </>
        ),
        code: 'wallet:@fail',
        log: log.app('gợi ý: retry toàn bộ transaction khi SQLSTATE 40P01 / 40001'),
      },
      () => {
        ev(2, '', 'Băng dán: retry cả transaction khi 40P01', 'vẫn mất 1 s chờ mỗi lần deadlock', 'dns');
      },
    );
  } else if (strat === 'ordered' && dbl) {
    step(
      {
        title: 't=0 ms · R1 khoá Alice rồi Bình (ORDER BY id FOR UPDATE)',
        note: (
          <>
            <p>
              R1 mở transaction và chạy <code>SELECT id, balance FROM wallets WHERE id IN (1, 2) ORDER BY id FOR UPDATE</code>. Postgres trả về
              các dòng theo thứ tự id và <b>khoá từng dòng</b> khi trả về: dòng 1 trước, dòng 2 sau.
            </p>
            <p>R1 thấy Alice 1.000.000, và từ giờ không ai sửa được hai dòng này cho tới khi R1 kết thúc.</p>
          </>
        ),
        code: 'wallet:@ordLock',
        log: log.app('R1: SELECT … WHERE id IN (1,2) ORDER BY id FOR UPDATE → khoá 1, 2'),
      },
      () => {
        ev(0, '0ms', 'SELECT … ORDER BY id FOR UPDATE', 'khoá A rồi B · A = 1.000.000', 'kernel');
        lock(1, 'R1 giữ');
        lock(2, 'R1 giữ');
        lane(0, 'giữ A, B', 'kernel');
      },
    );
    step(
      {
        title: 't=3 ms · R2 cùng câu FOR UPDATE → chờ',
        note: (
          <p>
            R2 xin khoá dòng 1 trước tiên. R1 đang giữ: R2 chờ. Quan trọng là R2 <b>chưa đọc được gì</b>: <code>SELECT … FOR UPDATE</code> chỉ
            trả kết quả sau khi lấy được khoá, nên R2 không thể ra quyết định trên số cũ.
          </p>
        ),
        code: 'wallet:@ordLock',
        log: log.os('R2: SELECT … FOR UPDATE → chờ khoá dòng 1 (R1 giữ)'),
      },
      () => {
        ev(1, '3ms', 'SELECT … ORDER BY id FOR UPDATE', '⏳ chờ khoá A (R1 giữ)', 'dns', { wait: true });
        lock(1, 'R1 giữ · R2 chờ');
        lane(1, 'chờ khoá A', 'dns');
      },
    );
    step(
      {
        title: 't=4 ms · R1 kiểm số dư trong code: an toàn',
        note: (
          <p>
            <code>1.000.000 &gt;= 700.000</code>: đủ. Phép kiểm này giống hệt bản ngây thơ, nhưng giờ nó <b>an toàn</b> vì R1 đang giữ khoá. Con
            số 1.000.000 không thể bị ai đổi trước khi R1 ghi. Lợi thế so với cách 2: ta đọc được số dư thật, có thể kiểm logic phức tạp hơn
            (hạn mức ngày, ví bị khoá…).
          </p>
        ),
        code: 'wallet:@ordCheck',
        log: log.app('R1: 1000000 >= 700000 → đủ (đang giữ khoá)'),
      },
      () => {
        ev(0, '4ms', 'if 1.000.000 >= 700.000', '✓ an toàn: đang giữ khoá', 'app');
      },
    );
    step(
      {
        title: 't=5 ms · R1 trừ Alice, cộng Bình',
        note: <p>Hai câu UPDATE tương đối (<code>balance - $amt</code>, <code>balance + $amt</code>) trên hai dòng R1 đã khoá.</p>,
        code: 'wallet:@ordUpdate',
        log: log.app('R1: UPDATE id=1 −700000; UPDATE id=2 +700000'),
      },
      () => {
        ev(0, '5ms', 'UPDATE A −700k; UPDATE B +700k', 'Alice 300.000 · Bình 1.200.000', 'kernel');
        setBal(1, 300_000);
        setBal(2, 1_200_000);
      },
    );
    step(
      {
        title: 't=7 ms · R1 COMMIT, nhả khoá',
        note: <p>INSERT lịch sử, COMMIT, trả 200. Khoá trên hai dòng được nhả, R2 được đánh thức.</p>,
        code: 'wallet:@ordCommit',
        log: log.ok('R1: INSERT transfers #501; COMMIT → 200'),
      },
      (st) => {
        ev(0, '7ms', 'INSERT transfers; COMMIT', '200 OK · #501 · nhả khoá', 'ok');
        addRow(['#501', '1 → 2', '700.000']);
        lock(1, 'R2 giữ');
        lock(2, 'R2 giữ');
        st.stats.ok = 1;
        lane(0, '200 OK', 'ok');
        lane(1, 'giữ A, B', 'kernel');
      },
    );
    step(
      {
        title: 'R2 nhận khoá, đọc bản mới nhất: Alice 300.000',
        note: (
          <p>
            Ở READ COMMITTED, khi <code>FOR UPDATE</code> phải chờ một dòng vừa bị sửa, Postgres trả về <b>phiên bản mới nhất đã commit</b> của
            dòng đó. R2 thấy Alice 300.000, không phải 1.000.000.
          </p>
        ),
        code: 'wallet:@ordLock',
        log: log.app('R2: FOR UPDATE xong → id=1 balance=300000'),
      },
      () => {
        ev(1, '7ms', '(nhận khoá) đọc bản mới nhất', 'A = 300.000', 'kernel');
      },
    );
    step(
      {
        title: 'R2: 300.000 < 700.000 → ROLLBACK → 422',
        note: (
          <p>
            Kiểm thất bại, R2 ROLLBACK và trả <code>422</code>. Đúng một lệnh chuyển. R2 chờ khoảng 4 ms (thời gian transaction của R1).
          </p>
        ),
        code: 'wallet:@ordCheck,@reject',
        log: log.ok('R2: 300000 < 700000 → ROLLBACK → 422'),
      },
      (st) => {
        ev(1, '8ms', 'if 300.000 >= 700.000 → ROLLBACK', '422 Số dư không đủ', 'dns');
        lock(1, '');
        lock(2, '');
        st.stats.rej = 1;
        st.stats.wait = 4;
        lane(1, '422', 'dns');
        st.verdict = { text: 'đúng: 1 lệnh, không âm ✓', tone: 'ok' };
      },
    );
    ghostThenRestore(
      'Vẫn còn: bấm đúp lệnh 300.000 bị trừ hai lần',
      <>
        <p>
          Giống cách 2: hai request 300.000 lần lượt lấy khoá, mỗi cái đều thấy đủ tiền, cả hai chạy. Khoá theo thứ tự giải quyết <b>đồng thời</b>,
          không giải quyết <b>trùng lặp</b>. Với database, đó là hai lệnh hợp lệ.
        </p>
        <p>Muốn phân biệt "bấm đúp" với "chuyển hai lần thật", client phải gửi kèm một định danh cho thao tác: idempotency key (cách 4).</p>
      </>,
      { a: A0 - 600_000, b: B0 + 600_000, label: 'giả sử bấm đúp lệnh 300.000' },
      [log.warn('giả sử 2 × 300000: R2 chờ R1 xong rồi vẫn đủ tiền → trừ 2 lần')],
      'wallet:@ordLock,@ordCheck',
    );
  } else if (strat === 'ordered') {
    step(
      {
        title: 't=0 ms · T1 khoá dòng 1 rồi dòng 2',
        note: (
          <p>
            T1 (Alice → Bình) chạy <code>SELECT … WHERE id IN (1, 2) ORDER BY id FOR UPDATE</code>: khoá dòng 1, rồi dòng 2. Thứ tự khoá phụ
            thuộc vào <b>id</b>, không phụ thuộc vào ai gửi ai nhận.
          </p>
        ),
        code: 'wallet:@ordLock',
        log: log.app('T1: FOR UPDATE ORDER BY id → khoá 1, 2'),
      },
      () => {
        ev(0, '0ms', 'SELECT … ORDER BY id FOR UPDATE', 'khoá A rồi B', 'kernel');
        lock(1, 'T1 giữ');
        lock(2, 'T1 giữ');
        lane(0, 'giữ A, B', 'kernel');
      },
    );
    step(
      {
        title: 't=1 ms · T2 (B→A) cũng xin dòng 1 trước → chờ',
        note: (
          <>
            <p>
              T2 trừ tiền ví Bình (dòng 2), nhưng vẫn xin khoá <b>dòng 1 trước</b> vì <code>ORDER BY id</code>. Dòng 1 đang bị T1 giữ: T2 chờ,
              và T2 <b>chưa giữ gì cả</b>.
            </p>
            <p>
              Đó là toàn bộ bí quyết: nếu mọi transaction xin khoá theo cùng một thứ tự toàn cục, không thể có chuyện "A giữ 1 chờ 2, B giữ 2 chờ
              1". Vòng chờ không hình thành được.
            </p>
          </>
        ),
        code: 'wallet:@ordLock',
        log: log.os('T2: FOR UPDATE → chờ khoá dòng 1 (không giữ dòng 2)'),
      },
      () => {
        ev(1, '1ms', 'SELECT … ORDER BY id FOR UPDATE', '⏳ chờ khoá A · chưa giữ gì', 'dns', { wait: true });
        lock(1, 'T1 giữ · T2 chờ');
        lane(1, 'chờ A (không giữ B)', 'dns');
      },
    );
    step(
      {
        title: 't=2 ms · T1 kiểm, trừ Alice, cộng Bình',
        note: <p>T1 thấy Alice 1.000.000 ≥ 300.000, rồi chạy hai UPDATE. Alice 700.000, Bình 800.000.</p>,
        code: 'wallet:@ordCheck,@ordUpdate',
        log: log.app('T1: 1000000 >= 300000; UPDATE id=1 −300000; UPDATE id=2 +300000'),
      },
      () => {
        ev(0, '2ms', 'kiểm ✓ · UPDATE A −300k, B +300k', 'Alice 700.000 · Bình 800.000', 'kernel');
        setBal(1, 700_000);
        setBal(2, 800_000);
      },
    );
    step(
      {
        title: 't=5 ms · T1 COMMIT, nhả khoá',
        note: <p>T1 ghi lịch sử, COMMIT, trả 200 cho Alice sau 5 ms. Khoá được nhả, T2 tỉnh dậy.</p>,
        code: 'wallet:@ordCommit',
        log: log.ok('T1: INSERT #501; COMMIT → 200'),
      },
      (st) => {
        ev(0, '5ms', 'INSERT transfers; COMMIT', '200 OK · #501', 'ok');
        addRow(['#501', '1 → 2', '300.000']);
        lock(1, 'T2 giữ');
        lock(2, 'T2 giữ');
        st.stats.ok = 1;
        lane(0, '200 OK', 'ok');
        lane(1, 'giữ A, B', 'kernel');
      },
    );
    step(
      {
        title: 'T2 nhận khoá, đọc số mới: Bình 800.000',
        note: <p>T2 lấy được khoá dòng 1 rồi dòng 2, đọc phiên bản mới nhất: Alice 700.000, Bình 800.000. Kiểm: 800.000 ≥ 200.000, đủ.</p>,
        code: 'wallet:@ordLock,@ordCheck',
        log: log.app('T2: khoá 1, 2 → Bình 800000 >= 200000'),
      },
      () => {
        ev(1, '5ms', '(nhận khoá A, B) đọc lại', 'Bình 800.000 ✓ đủ', 'kernel');
      },
    );
    step(
      {
        title: 't=9 ms · T2 trừ Bình, cộng Alice, COMMIT',
        note: (
          <p>
            Bình 600.000, Alice 900.000. Đúng như kết quả mong đợi. T2 chờ khoảng <b>4 ms</b>, so với 1.000 ms và một lỗi 500 ở cách 2. Không
            deadlock, không retry.
          </p>
        ),
        code: 'wallet:@ordUpdate,@ordCommit',
        log: log.ok('T2: UPDATE id=2 −200000; UPDATE id=1 +200000; COMMIT → 200 (chờ 4 ms)'),
      },
      (st) => {
        ev(1, '9ms', 'UPDATE B −200k, A +200k; COMMIT', '200 OK · #502 (chờ 4 ms)', 'ok');
        setBal(1, 900_000);
        setBal(2, 600_000);
        lock(1, '');
        lock(2, '');
        addRow(['#502', '2 → 1', '200.000']);
        st.stats.ok = 2;
        st.stats.wait = 4;
        lane(1, '200 OK', 'ok');
        st.verdict = { text: 'đúng, không deadlock ✓', tone: 'ok' };
      },
    );
    step(
      {
        title: 'Cái giá: các lệnh chạm cùng ví phải xếp hàng',
        note: (
          <>
            <p>
              Khoá theo thứ tự biến chờ vòng thành <b>chờ thẳng hàng</b>. Một transaction chuyển tiền giữ khoá khoảng 4–5 ms (vài round-trip tới
              DB). Vậy <b>một ví</b> xử lý tối đa khoảng 200–250 lệnh/giây.
            </p>
            <p>
              Với 200.000 ví thường thì không sao: 300 lệnh/giây rải đều, hiếm khi đụng nhau. Nhưng ví của một <b>merchant lớn</b> nhận 1.000 lệnh/giây
              sẽ thành <b>hot row</b>: hàng đợi khoá dài ra, latency tăng vọt. Đó là bài toán của cấp Middle/Senior (chia ví con, ghi sổ cái trước
              rồi cộng dồn sau).
            </p>
          </>
        ),
        log: log.app('1 ví: ~1 tx / 4–5 ms → trần ~200–250 lệnh/giây'),
      },
      () => {
        ev(2, '', 'Mỗi ví: 1 transaction giữ khoá ~4–5 ms', 'trần ~200–250 lệnh/giây cho MỘT ví nóng', 'dns');
      },
    );
  } else if (dbl) {
    // ledger + double
    step(
      {
        title: 'Hai lần bấm, CÙNG một Idempotency-Key',
        note: (
          <>
            <p>
              Khi Alice mở màn hình chuyển tiền, app sinh một UUID (ở đây rút gọn: <code>k-7f3a</code>) và gắn vào header{' '}
              <code>Idempotency-Key</code>. Bấm bao nhiêu lần, retry bao nhiêu lần cũng gửi <b>cùng key</b>. Chỉ khi Alice bắt đầu một lệnh mới
              (đóng form, mở lại) mới có key mới.
            </p>
          </>
        ),
        code: 'wallet:@ledKey',
        log: [log.net('R1 ← POST /transfers (Idempotency-Key: k-7f3a)'), log.net('R2 ← POST /transfers (Idempotency-Key: k-7f3a)')],
      },
      () => {
        ev(0, '0ms', 'POST /transfers · key k-7f3a', 'bấm lần 1', 'app');
        ev(1, '0ms', 'POST /transfers · key k-7f3a', 'bấm lần 2: CÙNG key', 'app', { same: true });
      },
    );
    step(
      {
        title: 't=0 ms · R1: INSERT transfers (key) ON CONFLICT DO NOTHING',
        note: (
          <p>
            Việc đầu tiên trong transaction: chèn dòng <code>transfers</code> với <code>idem_key = 'k-7f3a'</code>. Cột có <code>UNIQUE</code>.
            Chèn được, nhận <code>id = 501</code>. Dòng này <b>chưa commit</b>: chưa ai khác nhìn thấy nó.
          </p>
        ),
        code: 'wallet:@ledClaim',
        log: log.app("R1: INSERT transfers (idem_key='k-7f3a') → id 501"),
      },
      () => {
        ev(0, '0ms', 'INSERT transfers key=k-7f3a', '→ id 501 (chưa commit)', 'kernel');
        lane(0, 'giữ key k-7f3a', 'kernel');
      },
    );
    step(
      {
        title: 't=3 ms · R2 chèn cùng key → chờ R1',
        note: (
          <>
            <p>
              R2 chạy đúng câu INSERT đó. Unique index thấy đã có một dòng <code>k-7f3a</code> do transaction <b>chưa kết thúc</b> chèn vào.
              Postgres không thể biết R1 sẽ commit hay rollback, nên bắt R2 <b>chờ</b>.
            </p>
            <p>Đây là hành vi chuẩn của unique index trong Postgres, và chính nó khiến idempotency key an toàn kể cả khi hai request tới cùng lúc.</p>
          </>
        ),
        code: 'wallet:@ledClaim',
        log: log.os('R2: INSERT k-7f3a → chờ transaction của R1 kết thúc'),
      },
      () => {
        ev(1, '3ms', 'INSERT transfers key=k-7f3a', '⏳ chờ: R1 đang chèn cùng key', 'dns', { wait: true });
        lane(1, 'chờ key', 'dns');
      },
    );
    step(
      {
        title: 't=4 ms · R1 khoá hai ví theo thứ tự id',
        note: <p>Giống cách 3: <code>SELECT … ORDER BY id FOR UPDATE</code>, khoá dòng 1 rồi 2. Alice 1.000.000 ≥ 700.000: đủ.</p>,
        code: 'wallet:@ledLock',
        log: log.app('R1: FOR UPDATE ORDER BY id → khoá 1, 2; 1000000 >= 700000'),
      },
      () => {
        ev(0, '4ms', 'SELECT … ORDER BY id FOR UPDATE', 'khoá A, B · A 1.000.000 ✓', 'kernel');
        lock(1, 'R1 giữ');
        lock(2, 'R1 giữ');
      },
    );
    step(
      {
        title: 't=5 ms · R1 cập nhật số dư + ghi 2 bút toán',
        note: (
          <>
            <p>
              Hai UPDATE số dư như cũ, cộng thêm một INSERT vào <code>ledger_entries</code> với hai dòng: <code>(501, ví 1, −700.000)</code> và{' '}
              <code>(501, ví 2, +700.000)</code>.
            </p>
            <p>
              Sổ cái chỉ được <b>INSERT</b>, không bao giờ UPDATE hay DELETE. Muốn hoàn tiền thì ghi một lệnh đảo ngược mới. Nhờ vậy lịch sử không
              bao giờ bị sửa lén.
            </p>
          </>
        ),
        code: 'wallet:@ledEntries',
        log: log.app('R1: UPDATE số dư; INSERT ledger (501,1,−700000), (501,2,+700000)'),
      },
      () => {
        ev(0, '5ms', 'UPDATE số dư + INSERT 2 bút toán', '−700.000 / +700.000', 'kernel');
        setBal(1, 300_000);
        setBal(2, 1_200_000);
        addRow(['501 · k-7f3a', '1 Alice', '−700.000']);
        addRow(['501 · k-7f3a', '2 Bình', '+700.000']);
      },
    );
    step(
      {
        title: 't=7 ms · R1 COMMIT → 200 {transfer_id: 501}',
        note: <p>Một COMMIT: dòng transfers, hai số dư, hai bút toán cùng có hiệu lực. Không có trạng thái "trừ rồi mà chưa ghi sổ".</p>,
        code: 'wallet:@ledCommit',
        log: log.ok('R1: COMMIT → 200 {transfer_id: 501}'),
      },
      (st) => {
        ev(0, '7ms', 'COMMIT', '200 {transfer_id: 501}', 'ok');
        lock(1, '');
        lock(2, '');
        st.stats.ok = 1;
        lane(0, '200 OK', 'ok');
      },
    );
    step(
      {
        title: 'R2 tỉnh dậy: key đã có → ON CONFLICT → 0 dòng',
        note: (
          <p>
            R1 đã commit, nên dòng <code>k-7f3a</code> thật sự tồn tại. INSERT của R2 rơi vào <code>ON CONFLICT DO NOTHING</code>: 0 dòng, không
            lỗi. Code biết ngay đây là <b>lần bấm lặp</b>.
          </p>
        ),
        code: 'wallet:@ledClaim,@ledReplay',
        log: log.app('R2: INSERT k-7f3a → ON CONFLICT DO NOTHING (0 dòng)'),
      },
      () => {
        ev(1, '7ms', '(tỉnh dậy) key đã commit', 'ON CONFLICT → 0 dòng', 'dns');
      },
    );
    step(
      {
        title: 'R2 trả lại kết quả cũ: 200 {transfer_id: 501}',
        note: (
          <>
            <p>
              R2 đọc lệnh đã có theo key và trả lại <b>đúng kết quả đó</b>. App của Alice nhận hai response giống hệt nhau, hiển thị một biên lai.
              Không trừ lần hai, và lần này đúng với <b>mọi số tiền</b>, không phải nhờ may mắn hết tiền.
            </p>
            <p>
              Nếu R1 rollback (ví dụ không đủ tiền), dòng key cũng biến mất theo, R2 sẽ chèn được và tự chạy lại từ đầu. Key chỉ "bị chiếm" khi lệnh
              thật sự thành công.
            </p>
          </>
        ),
        code: 'wallet:@ledReplay',
        log: log.ok('R2: SELECT id WHERE idem_key=k-7f3a → 200 {transfer_id: 501} (replay)'),
      },
      (st) => {
        ev(1, '8ms', 'SELECT id … WHERE idem_key', '200 {transfer_id: 501} (replay)', 'ok');
        st.stats.replay = 1;
        st.stats.wait = 4;
        lane(1, 'replay 200', 'ok');
        st.verdict = { text: 'đúng 1 lệnh với mọi số tiền ✓', tone: 'ok' };
      },
    );
  } else {
    // ledger + cross
    step(
      {
        title: 'Hai lệnh khác nhau, hai key khác nhau',
        note: (
          <p>
            Alice gửi với key <code>k-a1</code>, Bình gửi với key <code>k-b2</code>. Hai thao tác khác nhau nên key khác nhau, và cả hai đều phải
            được thực hiện.
          </p>
        ),
        code: 'wallet:@ledKey',
        log: [log.net('T1 ← POST /transfers (Idempotency-Key: k-a1)'), log.net('T2 ← POST /transfers (Idempotency-Key: k-b2)')],
      },
      () => {
        ev(0, '0ms', 'POST /transfers · key k-a1', 'Alice → Bình 300.000', 'app');
        ev(1, '0ms', 'POST /transfers · key k-b2', 'Bình → Alice 200.000', 'app', { same: true });
      },
    );
    step(
      {
        title: 't=0 ms · Cả hai chèn transfers: key khác nhau, không chờ',
        note: <p>Hai key khác nhau nên unique index không chặn ai. T1 nhận id 501, T2 nhận id 502 (đều chưa commit).</p>,
        code: 'wallet:@ledClaim',
        log: [log.app('T1: INSERT k-a1 → 501'), log.app('T2: INSERT k-b2 → 502')],
      },
      () => {
        ev(0, '0ms', 'INSERT transfers key=k-a1', '→ id 501', 'kernel');
        ev(1, '0ms', 'INSERT transfers key=k-b2', '→ id 502 (khác key: không chờ)', 'kernel', { same: true });
      },
    );
    step(
      {
        title: 't=1 ms · T1 khoá 1, 2; T2 chờ dòng 1',
        note: (
          <p>
            Phần khoá giống hệt cách 3. T1 khoá dòng 1 rồi 2. T2 cũng xin dòng 1 trước và phải chờ, trong khi <b>không giữ</b> dòng 2. Không có
            vòng chờ.
          </p>
        ),
        code: 'wallet:@ledLock',
        log: [log.app('T1: FOR UPDATE ORDER BY id → khoá 1, 2'), log.os('T2: FOR UPDATE → chờ dòng 1')],
      },
      () => {
        ev(0, '1ms', 'SELECT … ORDER BY id FOR UPDATE', 'khoá A, B · A 1.000.000 ✓', 'kernel');
        ev(1, '2ms', 'SELECT … ORDER BY id FOR UPDATE', '⏳ chờ khoá A · chưa giữ gì', 'dns', { wait: true });
        lock(1, 'T1 giữ · T2 chờ');
        lock(2, 'T1 giữ');
        lane(0, 'giữ A, B', 'kernel');
        lane(1, 'chờ A', 'dns');
      },
    );
    step(
      {
        title: 't=3 ms · T1 cập nhật số dư + 2 bút toán, COMMIT',
        note: <p>T1 trừ Alice 300.000, cộng Bình 300.000, ghi (501, 1, −300.000) và (501, 2, +300.000), rồi COMMIT.</p>,
        code: 'wallet:@ledEntries,@ledCommit',
        log: log.ok('T1: UPDATE ×2; INSERT ledger ×2; COMMIT → 200 {501}'),
      },
      (st) => {
        ev(0, '3ms', 'UPDATE số dư + 2 bút toán; COMMIT', '200 {transfer_id: 501}', 'ok');
        setBal(1, 700_000);
        setBal(2, 800_000);
        addRow(['501 · k-a1', '1 Alice', '−300.000']);
        addRow(['501 · k-a1', '2 Bình', '+300.000']);
        lock(1, 'T2 giữ');
        lock(2, 'T2 giữ');
        st.stats.ok = 1;
        lane(0, '200 OK', 'ok');
        lane(1, 'giữ A, B', 'kernel');
      },
    );
    step(
      {
        title: 'T2 nhận khoá, Bình 800.000 ≥ 200.000',
        note: <p>T2 đọc phiên bản mới nhất sau khi T1 commit: Bình 800.000, đủ để chuyển 200.000.</p>,
        code: 'wallet:@ledLock',
        log: log.app('T2: khoá 1, 2 → Bình 800000 >= 200000'),
      },
      () => {
        ev(1, '5ms', '(nhận khoá A, B) đọc lại', 'Bình 800.000 ✓ đủ', 'kernel');
      },
    );
    step(
      {
        title: 't=8 ms · T2 cập nhật + 2 bút toán, COMMIT',
        note: <p>Alice 900.000, Bình 600.000. Bốn bút toán mới, tổng của chúng bằng 0. T2 chờ 4 ms.</p>,
        code: 'wallet:@ledEntries,@ledCommit',
        log: log.ok('T2: UPDATE ×2; INSERT ledger ×2; COMMIT → 200 {502}'),
      },
      (st) => {
        ev(1, '8ms', 'UPDATE số dư + 2 bút toán; COMMIT', '200 {transfer_id: 502} (chờ 4 ms)', 'ok');
        setBal(1, 900_000);
        setBal(2, 600_000);
        addRow(['502 · k-b2', '2 Bình', '−200.000']);
        addRow(['502 · k-b2', '1 Alice', '+200.000']);
        lock(1, '');
        lock(2, '');
        st.stats.ok = 2;
        st.stats.wait = 4;
        lane(1, '200 OK', 'ok');
        st.verdict = { text: 'đúng, không deadlock ✓', tone: 'ok' };
      },
    );
  }

  /* ---------- 5. Đối soát (ledger) ---------- */
  if (strat === 'ledger') {
    step(
      {
        title: 'Đối soát: số dư = tổng bút toán?',
        note: (
          <>
            <p>
              Hằng đêm (hoặc mỗi giờ), một job chạy hai câu kiểm. Một: mỗi lệnh chuyển có tổng bút toán bằng 0. Hai: số dư mỗi ví bằng tổng bút
              toán của ví đó. Cả hai phải ra <b>0 dòng</b>.
            </p>
            <p>
              Nếu ra dòng nào, nghĩa là có ai đó sửa <code>wallets.balance</code> mà không qua sổ cái (một script tay, một bug, một migration lỗi).
              Bản ngây thơ không có cách nào phát hiện điều này. Ở đây, alert bắn ra trước khi khách hàng phát hiện.
            </p>
          </>
        ),
        code: sq('Đối soát 2', 'HAVING w.balance'),
        log: log.ok('reconcile: 0 dòng lệch ✓'),
      },
      (st) => {
        const a = st.wallets[0].balance;
        const b = st.wallets[1].balance;
        ev(2, '', 'Đối soát: SUM(ledger) theo ví = wallets.balance?', `Alice ${vnd(a)} = ${vnd(a)} ✓ · Bình ${vnd(b)} = ${vnd(b)} ✓`, 'ok');
        st.recon = { text: 'Đối soát sổ cái: khớp, 0 dòng lệch ✓', tone: 'ok' };
      },
    );
  }

  /* ---------- 6. Naive: BEGIN/COMMIT và test local ---------- */
  if (strat === 'naive') {
    step(
      {
        title: 'Bọc BEGIN … COMMIT có cứu được không? Không',
        note: (
          <>
            <p>
              Phản xạ tiếp theo: bọc cả hàm trong transaction. Postgres mặc định là <b>READ COMMITTED</b>, và ở mức này câu{' '}
              <code>SELECT</code> thường <b>không khoá</b> gì. Hai request vẫn cùng đọc số cũ. Câu UPDATE thứ hai sẽ chờ câu thứ nhất commit, rồi{' '}
              <b>vẫn ghi đè</b> con số tính sẵn của nó.
            </p>
            <p>
              Transaction cho ta tính <b>nguyên tử</b> (không còn cảnh trừ rồi mà chưa cộng khi crash), chứ không tự động cho ta{' '}
              <b>cô lập</b>. Muốn chặn race phải: dồn kiểm vào câu UPDATE (cách 2), khoá dòng khi đọc bằng <code>FOR UPDATE</code> (cách 3), hoặc
              nâng lên <code>REPEATABLE READ</code>/<code>SERIALIZABLE</code> và retry khi gặp lỗi <code>40001</code>.
            </p>
          </>
        ),
        code: 'wallet:@naiveRead,@naiveWrite',
        log: log.app('READ COMMITTED: SELECT không khoá → vẫn lost update'),
      },
      (st) => {
        st.ghost = null;
        ev(2, '', 'BEGIN … COMMIT ở READ COMMITTED', 'SELECT không khoá dòng → vẫn race', 'dns');
      },
    );
    step(
      {
        title: 'Vì sao "trên máy tôi chạy ngon"?',
        note: (
          <>
            <p>
              Cửa sổ race chỉ khoảng <b>5–10 ms</b>. Test bằng tay, mỗi lần bấm một request: không bao giờ chồng nhau. Unit test chạy tuần tự: xanh.
            </p>
            <p>
              Production thì khác. 300 lệnh/giây, giả sử 1% là bấm đúp hoặc retry: <b>3 cặp request trùng mỗi giây</b>, hầu hết cách nhau dưới 10
              ms. Tức là khoảng <b>250.000 lần mỗi ngày</b> có cơ hội dính race. Muốn thấy lỗi ở local, phải bắn song song có chủ đích (xem phần
              "Kiểm tra bằng tay" ở tab Giải thích).
            </p>
          </>
        ),
        log: log.app('300 lệnh/s × 1% trùng × 86.400 s ≈ 260.000 cặp/ngày'),
      },
      () => {
        ev(2, '', 'Local: 1 request mỗi lần · Prod: 3 cặp trùng/giây', 'race chỉ lộ ra khi có tải thật', 'dns');
      },
    );
  }

  /* ---------- 7. Crash giữa chừng ---------- */
  if (crash) {
    const tx = strat !== 'naive';
    step(
      {
        title: 'Thêm sự cố: api-3 chết giữa lúc trừ và lúc cộng',
        note: tx ? (
          <>
            <p>
              Một lệnh mới: Alice → Bình 100.000 vào <code>api-3</code>. Transaction đã chạy UPDATE trừ Alice thì process bị <code>kill -9</code>{' '}
              (OOM, deploy, máy chết). Chưa có COMMIT.
            </p>
            <p>
              Kết nối TCP tới Postgres đứt. Postgres thấy client biến mất, <b>tự ROLLBACK</b> transaction dở dang và nhả khoá. Số dư không đổi gì
              cả. Đây là lợi ích "nguyên tử" của transaction.
            </p>
          </>
        ) : (
          <>
            <p>
              Một lệnh mới: Alice → Bình 100.000 vào <code>api-3</code>. Câu UPDATE trừ Alice chạy xong (autocommit: <b>đã commit</b>), thì
              process bị <code>kill -9</code> trước khi tới câu cộng cho Bình.
            </p>
            <p>100.000 ₫ của Alice đã đi, nhưng không tới đâu cả. Không có dòng transfers nào, không có log lỗi nào ghi lại chuyện này.</p>
          </>
        ),
        code: tx ? 'wallet:@atBegin' : 'wallet:@naiveWrite',
        log: tx
          ? [log.warn('api-3: kill -9 giữa transaction'), log.os('postgres: connection lost → ROLLBACK, nhả khoá')]
          : [log.app('api-3: UPDATE wallets SET balance=… WHERE id=1 (đã commit)'), log.warn('api-3: kill -9 trước UPDATE id=2')],
      },
      (st) => {
        st.ghost = null;
        ev(2, 'sau', tx ? 'api-3: BEGIN; UPDATE Alice −100.000 …' : 'api-3: UPDATE Alice −100.000 (autocommit)', tx ? '(chưa commit)' : 'đã commit ngay', 'kernel');
        ev(2, 'sau', '💥 api-3 bị kill trước khi cộng cho Bình', tx ? 'Postgres tự ROLLBACK: số dư không đổi' : 'Alice mất 100.000, Bình không nhận', tx ? 'ok' : 'danger');
        if (!tx) setBal(1, st.wallets[0].balance - 100_000);
        st.lanes = [
          { text: 'api-3 chết', tone: 'danger' },
          { text: 'đã xong', tone: 'muted' },
        ];
      },
    );
    step(
      {
        title: tx ? 'Client retry sau timeout' : 'Client retry: trừ thêm lần nữa',
        note: tx ? (
          strat === 'ledger' ? (
            <p>
              App của Alice timeout và gửi lại <b>cùng key</b> <code>k-c3</code>. Lần đầu đã rollback nên key chưa tồn tại: lệnh chạy lại từ đầu, thành
              công. Nếu lần đầu đã kịp COMMIT mà chỉ response bị mất, cùng key đó sẽ được replay. Retry an toàn trong <b>cả hai</b> trường hợp.
            </p>
          ) : (
            <p>
              App timeout và gửi lại. Lần đầu đã rollback nên retry chạy đúng. Nhưng chú ý: nếu lần đầu đã <b>kịp COMMIT</b> và chỉ response bị mất,
              retry này sẽ chuyển <b>lần thứ hai</b>. Không có key, server không phân biệt được hai trường hợp. Chỉ cách 4 retry an toàn tuyệt đối.
            </p>
          )
        ) : (
          <>
            <p>
              App timeout và gửi lại. Request mới chạy trọn vẹn ở <code>api-1</code>: trừ Alice thêm 100.000, cộng Bình 100.000. Alice mất tổng cộng
              200.000 cho một lệnh 100.000. Tổng tiền hệ thống giảm 100.000 vĩnh viễn.
            </p>
            <p>Không có transaction, không có sổ cái: không ai biết 100.000 đã đi đâu.</p>
          </>
        ),
        code: strat === 'ledger' ? 'wallet:@ledClaim,@ledCommit' : tx ? 'wallet:@atCommit' : 'wallet:@naiveCredit',
        log: tx ? log.ok('retry → 200 (A −100.000, B +100.000)') : log.warn('retry → A −100.000 lần nữa, B +100.000 → mất 100.000'),
      },
      (st) => {
        ev(2, 'sau', strat === 'ledger' ? 'retry cùng key k-c3 → chạy lại từ đầu' : 'client retry → api-1 chạy lại', '200 OK · Alice −100.000 · Bình +100.000', tx ? 'ok' : 'danger');
        setBal(1, st.wallets[0].balance - 100_000);
        setBal(2, st.wallets[1].balance + 100_000);
        if (strat === 'ledger') {
          addRow(['503 · k-c3', '1 Alice', '−100.000']);
          addRow(['503 · k-c3', '2 Bình', '+100.000']);
        } else addRow(['#50' + (st.rows.length + 1), '1 → 2', '100.000']);
        st.stats.ok += 1;
        const [ea, eb] = dbl ? [300_000, 1_200_000] : [900_000, 600_000];
        st.expect = `Đúng ra: Alice ${vnd(ea - 100_000)} · Bình ${vnd(eb + 100_000)}`;
        if (!tx) st.verdict = { text: 'mất 100.000 ₫ khi crash ✗', tone: 'danger' };
        if (strat === 'ledger') st.recon = { text: 'Đối soát sổ cái: khớp, 0 dòng lệch ✓', tone: 'ok' };
      },
    );
  }

  /* ---------- 8. Còn hỏng ở đâu ---------- */
  const still: Record<Strat, ReactNode> = {
    naive: null,
    atomic: (
      <>
        <p>
          Cách 2 là một bước tiến lớn: không lost update, không âm tiền, crash giữa chừng thì rollback. Nhưng còn hai lỗ:
        </p>
        <ul>
          <li>
            <b>Deadlock</b> khi A→B và B→A chạy cùng lúc (thử kịch bản "A→B và B→A"): 1 giây chờ và một lỗi 500.
          </li>
          <li>
            <b>Bấm đúp số nhỏ</b> vẫn trừ hai lần (thử kịch bản "bấm đúp"). Database không phân biệt được bấm đúp với hai lệnh thật.
          </li>
        </ul>
      </>
    ),
    ordered: (
      <>
        <p>Cách 3 sửa deadlock tận gốc. Còn lại:</p>
        <ul>
          <li>
            <b>Bấm đúp số nhỏ</b> vẫn trừ hai lần: cần idempotency key.
          </li>
          <li>
            <b>Retry sau timeout</b> không an toàn: nếu lần đầu đã commit mà mất response, retry chuyển lần hai.
          </li>
          <li>
            Không có gì để <b>đối soát</b>: nếu ai đó sửa tay <code>balance</code>, không ai biết.
          </li>
        </ul>
      </>
    ),
    ledger: (
      <>
        <p>Cách 4 đúng ở mọi kịch bản trong bài. Cái giá và giới hạn còn lại:</p>
        <ul>
          <li>
            Mỗi lệnh thêm 1 dòng transfers + 2 dòng ledger. 300 lệnh/giây × 3 dòng × 86.400 giây ≈ <b>78 triệu dòng/ngày</b>: cần partition theo
            tháng và kế hoạch lưu trữ.
          </li>
          <li>
            Ví nóng (merchant) vẫn là hot row vì vẫn khoá dòng <code>wallets</code>: trần khoảng 200 lệnh/giây cho một ví.
          </li>
          <li>Key phải được client sinh đúng (một key cho một thao tác) và giữ đủ lâu; xoá key cũ quá sớm thì retry muộn lại thành lệnh mới.</li>
        </ul>
      </>
    ),
  };
  if (strat !== 'naive') {
    step(
      {
        title: strat === 'ledger' ? 'Cách 4 còn giới hạn gì?' : 'Cách này còn hỏng ở đâu?',
        note: still[strat],
        code: strat === 'ledger' ? sq('Đối soát 1', 'GROUP BY transfer_id') : undefined,
        log: log.app(`giới hạn của ${STRAT_LABEL[strat]}`),
      },
      (st) => {
        st.ghost = null;
        ev(
          2,
          '',
          strat === 'atomic' ? 'Còn lỗ: deadlock khi chéo · bấm đúp số nhỏ' : strat === 'ordered' ? 'Còn lỗ: bấm đúp số nhỏ · retry · không đối soát' : 'Giới hạn: 78 triệu dòng ledger/ngày · ví nóng',
          strat === 'ledger' ? 'partition theo tháng · chia ví con (cấp Middle)' : 'xem cách tiếp theo',
          'dns',
        );
      },
    );
  }

  /* ---------- 9. So sánh ---------- */
  step(
    {
      title: 'So sánh 4 cách bằng con số',
      note: (
        <>
          <p>
            Bảng tổng hợp kết quả chạy cả hai kịch bản với mỗi cách (đổi Inputs để tự xem từng ô). "Chờ khoá" là thời gian request thứ hai phải
            đứng chờ trong mô phỏng.
          </p>
          <p>
            Để ý: từ cách 2 trở đi, <b>số dư luôn đúng</b>. Khác biệt nằm ở deadlock, ở bấm đúp, và ở khả năng phát hiện sai sót về sau.
          </p>
        </>
      ),
      log: log.app('so sánh: đúng tiền / bấm đúp / chéo / crash / chờ khoá'),
    },
    (st) => {
      st.mode = 'compare';
      st.ghost = null;
    },
  );
  step(
    {
      title: 'Chọn cách nào, khi nào?',
      note: (
        <>
          <p>
            <b>Đụng tới tiền thật: luôn cách 4.</b> Idempotency key + sổ cái + khoá theo thứ tự. Thêm 2–3 câu INSERT mỗi lệnh (khoảng +1 ms) là cái
            giá rất rẻ cho khả năng đối soát và retry an toàn.
          </p>
          <p>
            Cách 2 vẫn rất hữu ích cho thao tác <b>một dòng</b>: trừ tồn kho, trừ lượt dùng voucher, trừ quota. Cách 3 là quy tắc chung cho mọi
            transaction chạm <b>từ hai dòng trở lên</b>. Thêm <code>CHECK (balance &gt;= 0)</code> làm lưới an toàn cuối: code có sai thì DB báo lỗi
            thay vì âm tiền.
          </p>
        </>
      ),
      code: sq('Lưới an toàn cuối', 'ALTER TABLE wallets'),
      log: log.ok('tiền thật → cách 4; 1 dòng → cách 2; ≥ 2 dòng → khoá theo thứ tự'),
    },
    (st) => {
      st.mode = 'choose';
    },
  );
  step(
    {
      title: 'Tổng kết',
      note: (
        <p>
          Lỗi tiền bạc hiếm khi đến từ thuật toán khó. Nó đến từ khoảng trống giữa đọc và ghi, từ hai câu lệnh không nằm chung transaction, từ hai
          transaction khoá ngược chiều nhau, và từ người dùng bấm hai lần. Thử đổi <b>Cách làm</b>, <b>Tình huống</b> và bật{' '}
          <b>Instance chết giữa chừng</b> để xem từng ô trong bảng so sánh xảy ra thế nào.
        </p>
      ),
      log: log.ok('không mất · không âm · không trùng'),
    },
    (st) => {
      st.mode = 'run';
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const LANE_X = [66, 318];
const LANE_W = 246;
const ROW0 = 98;
const ROW_H = 40;
const WIN = 8;

function EvCard({ ev }: { ev: Ev }) {
  const x = ev.lane === 2 ? LANE_X[0] : LANE_X[ev.lane];
  const w = ev.lane === 2 ? LANE_X[1] + LANE_W - LANE_X[0] : LANE_W;
  const h = ev.res ? 34 : 22;
  return (
    <g className={`fit-box tone-${ev.tone}`}>
      <rect
        className="fit-frame"
        x={x}
        y={0}
        width={w}
        height={h}
        rx={6}
        style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.3, strokeDasharray: ev.wait ? '5 4' : undefined }}
      />
      <text x={x + 8} y={14} className="mono" fontSize={11}>
        {ev.text}
      </text>
      {ev.res && (
        <text x={x + 8} y={29} fontSize={13} style={{ fill: 'var(--tone)' }}>
          {ev.res}
        </text>
      )}
    </g>
  );
}

function CompareTable() {
  const head = ['Cách', 'Bấm đúp 700.000', 'A→B + B→A cùng lúc', 'Crash giữa chừng', 'Chờ khoá', 'Độ phức tạp'];
  const rows: [string, string, string, string, string, string, Tone][] = [
    ['1. Ngây thơ', '2 lệnh "OK", sổ lệch 700.000 (hoặc âm −400.000)', 'sinh ra 200.000 ₫', 'mất 100.000 ₫', '0 ms', 'thấp', 'danger'],
    ['2. UPDATE … WHERE balance ≥', '✓ 422 (nhưng 2 × 300.000 trừ 2 lần)', 'deadlock 40P01: 1 lệnh lỗi 500', '✓ rollback', '3 ms · 1.000 ms khi deadlock', 'thấp', 'dns'],
    ['3. Khoá theo thứ tự id', '✓ 422 (2 × 300.000 vẫn trừ 2 lần)', '✓ cả hai OK', '✓ rollback (retry chưa an toàn)', '4 ms', 'vừa', 'kernel'],
    ['4. Sổ cái + idempotency key', '✓ replay, mọi số tiền', '✓ cả hai OK', '✓ rollback, retry an toàn', '4 ms (+1 ms INSERT)', 'cao hơn', 'ok'],
  ];
  return (
    <Html x={16} y={12} w={928} h={420}>
      <div className="minitable tone-muted" style={{ height: '100%' }}>
        <div className="minitable-title">So sánh trên cùng hai ví (Alice 1.000.000 · Bình 500.000), 3 instance, 1 Postgres</div>
        <table style={{ fontFamily: 'var(--hand)', fontSize: 15 }}>
          <thead>
            <tr>
              {head.map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r[0]}>
                {r.slice(0, 6).map((c, j) => (
                  <td key={j} style={{ padding: '14px 8px', color: j === 0 ? `var(--c-${r[6]})` : undefined, fontWeight: j === 0 ? 700 : 400 }}>
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Html>
  );
}

function ChooseCards() {
  const cards: { tone: Tone; title: string; lines: string[] }[] = [
    { tone: 'dns', title: 'Thao tác 1 dòng', lines: ['trừ tồn kho, lượt voucher, quota', '→ cách 2: UPDATE … WHERE còn đủ', '1 câu lệnh, không cần FOR UPDATE'] },
    { tone: 'kernel', title: 'Transaction chạm ≥ 2 dòng', lines: ['chuyển khoản, đặt chỗ nhiều ghế', '→ cách 3: khoá theo thứ tự id', '+ retry khi 40P01 / 40001 phòng hờ'] },
    { tone: 'ok', title: 'Tiền thật', lines: ['ví, thanh toán, hoàn tiền', '→ cách 4: key + sổ cái + khoá thứ tự', '+ CHECK (balance >= 0) + đối soát đêm'] },
  ];
  return (
    <>
      {cards.map((c, i) => (
        <Box key={c.title} x={16 + i * 312} y={20} w={300} h={170} title={c.title} tone={c.tone}>
          {c.lines.map((l, j) => (
            <text key={j} x={14} y={62 + j * 30} fontSize={14.5}>
              {l}
            </text>
          ))}
        </Box>
      ))}
      <Box x={16} y={214} w={924} h={210} title="Con số để nhớ" tone="muted">
        {[
          '300 lệnh/giây, 1% trùng → ~3 cặp race mỗi giây: lỗi chắc chắn xảy ra mỗi ngày nếu code ngây thơ.',
          'deadlock_timeout = 1 s: mỗi deadlock giữ 2 connection ít nhất 1 giây; pool 20 connection cạn rất nhanh.',
          'Một transaction chuyển tiền giữ khoá ~4–5 ms → một ví nóng chịu tối đa ~200–250 lệnh/giây.',
          'Sổ cái: 3 dòng mỗi lệnh → ~78 triệu dòng/ngày ở 300 lệnh/s: partition theo tháng.',
        ].map((l, j) => (
          <text key={j} x={14} y={66 + j * 36} fontSize={15}>
            • {l}
          </text>
        ))}
      </Box>
    </>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const strat = (inputs.strategy as Strat) ?? 'naive';
  const dbl = inputs.scenario !== 'cross';
  const lastRow = s.evs.length ? s.evs[s.evs.length - 1].row : -1;
  const first = Math.max(0, lastRow - WIN + 1);
  const vis = s.evs.filter((e) => e.row >= first);
  const wal = s.ghost ? [s.ghost.a, s.ghost.b] : s.wallets.map((w) => w.balance);
  const total = s.wallets[0].balance + s.wallets[1].balance;
  const okTotal = total === TOTAL;
  const midway = !okTotal && !s.verdict;
  const ledger = strat === 'ledger';
  const st = s.stats;

  const bottom = (
    <>
      <Pill x={16} y={448} text={`thành công: ${st.ok}`} tone={st.ok ? 'ok' : 'muted'} />
      <Pill x={130} y={448} text={`từ chối 422: ${st.rej}`} tone={st.rej ? 'dns' : 'muted'} />
      <Pill x={252} y={448} text={`lỗi 500: ${st.err}`} tone={st.err ? 'danger' : 'muted'} />
      <Pill x={345} y={448} text={`replay: ${st.replay}`} tone={st.replay ? 'ok' : 'muted'} />
      <Pill x={431} y={448} text={`deadlock: ${st.dead}`} tone={st.dead ? 'danger' : 'muted'} />
      <Pill x={531} y={448} text={`chờ khoá max: ${st.wait} ms`} tone={st.wait >= 1000 ? 'danger' : st.wait ? 'dns' : 'muted'} />
      <Pill x={16} y={484} text={STRAT_LABEL[strat]} tone="app" solid />
      <Pill x={16 + STRAT_LABEL[strat].length * 6.7 + 24} y={484} text={dbl ? 'bấm đúp 700.000' : 'A→B 300k + B→A 200k'} tone="muted" />
      {s.verdict && <Pill x={944 - (s.verdict.text.length * 6.7 + 14)} y={484} text={s.verdict.text} tone={s.verdict.tone} solid />}
    </>
  );

  if (s.mode === 'compare' || s.mode === 'choose') {
    return (
      <Stage label="So sánh các cách chuyển tiền">
        {s.mode === 'compare' ? <CompareTable /> : <ChooseCards />}
        {bottom}
      </Stage>
    );
  }

  const heads = dbl
    ? [
        { t: 'R1 · api-1', sub: 'Alice → Bình 700.000' },
        { t: 'R2 · api-2', sub: 'bấm lần 2: y hệt' },
      ]
    : [
        { t: 'T1 · api-1', sub: 'Alice → Bình 300.000' },
        { t: 'T2 · api-2', sub: 'Bình → Alice 200.000' },
      ];

  return (
    <Stage label="Chuyển tiền đồng thời giữa hai ví">
      {heads.map((h, i) => (
        <g key={i}>
          <Box x={LANE_X[i]} y={8} w={LANE_W} h={50} title={h.t} sub={h.sub} tone="app" />
          <Pill x={LANE_X[i] + LANE_W / 2} y={64} anchor="middle" text={s.lanes[i].text} tone={s.lanes[i].tone} solid={s.lanes[i].tone === 'ok' || s.lanes[i].tone === 'danger'} />
        </g>
      ))}
      <Label x={16} y={30} size={13} tone="muted">
        thời
      </Label>
      <Label x={16} y={46} size={13} tone="muted">
        gian
      </Label>

      {s.mode === 'intro' && (
        <Html x={66} y={98} w={498} h={330}>
          <div className="minitable tone-app" style={{ height: '100%' }}>
            <div className="minitable-title">Yêu cầu của sếp</div>
            <div style={{ padding: '8px 12px', fontSize: 16, lineHeight: 1.6 }}>
              <div>• 200.000 người dùng · 300 lệnh chuyển/giây giờ cao điểm</div>
              <div>• 3 instance API sau load balancer · 1 PostgreSQL</div>
              <div>
                • <b>Không mất</b>: tổng tiền luôn = 1.500.000 ₫
              </div>
              <div>
                • <b>Không âm</b>: không ví nào tiêu quá số mình có
              </div>
              <div>
                • <b>Không trùng</b>: bấm một lần, chuyển đúng một lần
              </div>
              <div style={{ color: 'var(--muted)', marginTop: 8 }}>Mỗi dòng bên trái sẽ là một bước của một request, theo thời gian.</div>
            </div>
          </div>
        </Html>
      )}

      {vis.map((e) => (
        <Mover key={e.id} x={0} y={ROW0 + (e.row - first) * ROW_H}>
          <text x={16} y={14} className="mono" fontSize={10.5} style={{ fill: 'var(--muted)' }}>
            {e.t}
          </text>
          <EvCard ev={e} />
        </Mover>
      ))}

      {/* Bảng wallets */}
      <Html x={580} y={8} w={364} h={108}>
        <MiniTable
          title={s.ghost ? `wallets (${s.ghost.label})` : 'wallets'}
          head={['id', 'chủ ví', 'balance', 'khoá dòng']}
          rows={s.wallets.map((w, i) => [
            String(w.id),
            w.owner,
            <b key="b" style={{ color: wal[i] < 0 ? 'var(--c-danger)' : s.ghost ? 'var(--c-dns)' : undefined }}>
              {vnd(wal[i])}
            </b>,
            w.lock || '–',
          ])}
          highlight={s.ghost ? [0, 1] : s.wallets.map((w, i) => (w.hl ? i : -1)).filter((i) => i >= 0)}
          tone={s.ghost ? 'dns' : 'kernel'}
        />
      </Html>

      {/* transfers / ledger */}
      <Html x={580} y={122} w={364} h={202}>
        <MiniTable
          title={ledger ? 'ledger_entries (chỉ INSERT)' : 'transfers (lịch sử)'}
          head={ledger ? ['transfer · key', 'ví', 'amount'] : ['id', 'từ → tới', 'amount']}
          rows={s.rows.slice(-6)}
          highlight={s.rowsHl.map((i) => i - Math.max(0, s.rows.length - 6)).filter((i) => i >= 0)}
          tone={ledger ? 'ok' : 'muted'}
          empty="(chưa có lệnh nào)"
        />
      </Html>

      {/* Bất biến */}
      <Html x={580} y={330} w={364} h={102}>
        <div className={`minitable tone-${okTotal ? 'ok' : midway ? 'dns' : 'danger'}`} style={{ height: '100%' }}>
          <div className="minitable-title">Bất biến</div>
          <div style={{ padding: '3px 10px', fontSize: 14.5, lineHeight: 1.45 }}>
            <div>
              Tổng 2 ví: <b>{vnd(total)} ₫</b> {okTotal ? '✓' : midway ? '(đang giữa trừ và cộng)' : `✗ (phải = ${vnd(TOTAL)})`}
            </div>
            <div style={{ color: 'var(--muted)' }}>{s.expect}</div>
            <div style={{ color: `var(--c-${s.recon.tone})` }}>{s.recon.text}</div>
          </div>
        </div>
      </Html>

      {bottom}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Bài toán &amp; con số</h2>
      <p>
        Một ví điện tử nhỏ: 200.000 người dùng, giờ cao điểm khoảng 300 lệnh chuyển mỗi giây. Ba instance API (stateless) sau load balancer, một
        PostgreSQL. Ba yêu cầu nghe đơn giản: tiền <b>không mất</b> (tổng số dư không đổi khi chuyển qua lại), số dư <b>không âm</b>, và một lần
        bấm <b>không bị trừ hai lần</b>.
      </p>
      <p>
        Hai tình huống trong bài: Alice (1.000.000 ₫) bấm đúp lệnh chuyển 700.000 ₫ cho Bình (500.000 ₫); và Alice chuyển 300.000 ₫ cho Bình đúng lúc
        Bình chuyển 200.000 ₫ cho Alice. Đơn giản hoá: thời gian tính bằng ms trong mô phỏng là ước lượng cho một DB cùng datacenter (mỗi câu lệnh
        ~1 ms).
      </p>

      <h2>Vì sao code ngây thơ hỏng</h2>
      <ul>
        <li>
          <b>Đọc → kiểm → ghi</b> là ba bước rời. Giữa lúc đọc và lúc ghi, request khác cũng đọc được con số cũ. Ghi một giá trị tính sẵn (
          <code>SET balance = 300000</code>) thì ghi đè lẫn nhau: <b>lost update</b>.
        </li>
        <li>
          Đổi thành <code>SET balance = balance - $amt</code> hết lost update, nhưng phép kiểm vẫn dựa trên số cũ: <b>âm tiền / double-spend</b>.
        </li>
        <li>
          Không có transaction: crash giữa lúc trừ và lúc cộng là tiền <b>biến mất</b>.
        </li>
        <li>
          Bọc <code>BEGIN … COMMIT</code> chưa đủ: ở READ COMMITTED (mặc định của Postgres), <code>SELECT</code> thường không khoá dòng. Transaction cho
          tính nguyên tử, không tự cho tính cô lập.
        </li>
        <li>
          Hai transaction khoá <b>cùng hai dòng theo thứ tự ngược nhau</b> tạo vòng chờ. Postgres chờ <code>deadlock_timeout</code> (1 s) rồi huỷ một
          bên với lỗi <code>40P01</code>.
        </li>
        <li>
          Database không thể biết hai request giống hệt nhau là "bấm đúp" hay "hai lệnh thật". Thông tin đó chỉ client có: <b>idempotency key</b>.
        </li>
      </ul>

      <h2>Các cách giải</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Đúng số dư</th>
            <th>Bấm đúp</th>
            <th>Deadlock</th>
            <th>Throughput</th>
            <th>Độ phức tạp</th>
            <th>Khi nào dùng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>1. Đọc → kiểm → ghi</td>
            <td>✗</td>
            <td>✗</td>
            <td>không (vì không khoá gì)</td>
            <td>cao nhưng sai</td>
            <td>thấp</td>
            <td>không bao giờ với tiền</td>
          </tr>
          <tr>
            <td>2. UPDATE … WHERE balance ≥ amt + transaction</td>
            <td>✓</td>
            <td>chỉ chặn khi hết tiền</td>
            <td>có, khi khoá ngược chiều</td>
            <td>tốt; mỗi dòng nóng ~ vài trăm tx/s</td>
            <td>thấp</td>
            <td>thao tác 1 dòng: tồn kho, quota, voucher</td>
          </tr>
          <tr>
            <td>3. SELECT … ORDER BY id FOR UPDATE</td>
            <td>✓</td>
            <td>chỉ chặn khi hết tiền</td>
            <td>không</td>
            <td>~200–250 tx/s cho một ví nóng</td>
            <td>vừa</td>
            <td>mọi transaction chạm ≥ 2 dòng</td>
          </tr>
          <tr>
            <td>4. Sổ cái + idempotency key + khoá theo thứ tự</td>
            <td>✓ + đối soát được</td>
            <td>✓ replay</td>
            <td>không</td>
            <td>như cách 3, thêm ~1 ms</td>
            <td>cao hơn</td>
            <td>tiền thật</td>
          </tr>
        </tbody>
      </table>
      <p>
        Một lựa chọn khác không có trong mô phỏng: chạy ở <code>SERIALIZABLE</code> và retry khi gặp <code>40001</code>. Đúng, ít phải nghĩ về khoá,
        nhưng retry nhiều khi tải cao và vẫn không giải quyết bấm đúp.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Dùng <code>float</code>/<code>double</code> cho tiền. Dùng <code>bigint</code> (đồng) hoặc <code>numeric</code>.</li>
        <li>
          Node.js: gọi <code>pool.query("BEGIN")</code> rồi <code>pool.query(...)</code>: mỗi lần có thể là một connection khác, transaction vô nghĩa.
          Phải <code>pool.connect()</code> và dùng cùng một client.
        </li>
        <li>
          Spring: <code>@Transactional</code> trên method gọi nội bộ trong cùng class (self-invocation) không đi qua proxy, nên không có transaction.
        </li>
        <li>Gọi API bên ngoài (gửi SMS, gọi ngân hàng) bên trong transaction đang giữ khoá: khoá bị giữ hàng giây.</li>
        <li>Retry 40P01 chỉ câu lệnh lỗi thay vì cả transaction. Sau lỗi, transaction đã bị huỷ; phải làm lại từ BEGIN.</li>
        <li>Sinh idempotency key mới mỗi lần retry (key phải gắn với thao tác, không gắn với lần gửi).</li>
        <li>Quên <code>CHECK (balance &gt;= 0)</code>: lưới an toàn rẻ nhất, biến bug thành lỗi rõ ràng thay vì âm tiền âm thầm.</li>
      </ul>

      <h2>Kiểm tra bằng tay</h2>
      <p>Tái hiện lost update bằng hai cửa sổ psql (A và B):</p>
      <pre>
        <code>{`-- A                                         -- B
BEGIN;
SELECT balance FROM wallets WHERE id = 1;  -- 1000000
                                           BEGIN;
                                           SELECT balance FROM wallets WHERE id = 1;  -- 1000000
UPDATE wallets SET balance = 300000 WHERE id = 1;
COMMIT;
                                           UPDATE wallets SET balance = 300000 WHERE id = 1;
                                           COMMIT;   -- không lỗi gì: lost update`}</code>
      </pre>
      <p>Tái hiện deadlock:</p>
      <pre>
        <code>{`-- A: BEGIN; UPDATE wallets SET balance = balance - 300000 WHERE id = 1;
-- B: BEGIN; UPDATE wallets SET balance = balance - 200000 WHERE id = 2;
-- A: UPDATE wallets SET balance = balance + 300000 WHERE id = 2;   -- chờ
-- B: UPDATE wallets SET balance = balance + 200000 WHERE id = 1;   -- sau ~1 s:
--    ERROR:  deadlock detected  (SQLSTATE 40P01)

-- Trong lúc chờ, ở cửa sổ thứ ba:
SELECT pid, wait_event_type, left(query, 50) FROM pg_stat_activity WHERE wait_event_type = 'Lock';
SELECT pid, mode, granted, relation::regclass FROM pg_locks WHERE NOT granted;`}</code>
      </pre>
      <p>Bắn tải song song vào API để lộ race (hey hoặc k6), rồi kiểm bất biến:</p>
      <pre>
        <code>{`# 200 request, 50 song song, cùng chuyển 1.000 từ ví 1 sang ví 2
hey -n 200 -c 50 -m POST -H 'Content-Type: application/json' \\
    -d '{"from":1,"to":2,"amount":1000}' http://localhost:8080/transfers

# k6: mỗi VU gửi CÙNG một key hai lần liên tiếp (giả lập bấm đúp)
#   http.post(url, body, { headers: { 'Idempotency-Key': \`k-\${__VU}-\${__ITER}\` } }) × 2

psql -c "SELECT SUM(balance) FROM wallets;"                   -- phải không đổi
psql -c "SELECT COUNT(*), SUM(amount) FROM transfers;"        -- so với số dư đã giảm
psql -f reconcile.sql                                          -- 2 câu đối soát: 0 dòng`}</code>
      </pre>
      <p>
        Mẹo để race lộ ra ở local: thêm <code>time.Sleep(50 * time.Millisecond)</code> (hoặc <code>await sleep(50)</code>) giữa bước đọc và bước
        ghi của bản ngây thơ. Cửa sổ race rộng ra 10 lần, chỉ cần 2 request song song là dính.
      </p>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>Hai request cùng trừ tiền một ví. Vì sao <code>SELECT</code> rồi <code>UPDATE</code> trong cùng transaction vẫn có thể sai ở READ COMMITTED?</li>
        <li>
          <code>UPDATE … WHERE balance &gt;= $amt</code> khi phải chờ khoá: Postgres làm gì với điều kiện WHERE sau khi transaction kia commit?
        </li>
        <li>Deadlock xảy ra khi nào? Postgres phát hiện nó thế nào, mất bao lâu? Bạn sửa tận gốc bằng cách nào?</li>
        <li>Idempotency key khác gì UNIQUE(from_id, to_id, amount)? Vì sao cái sau là ý tồi?</li>
        <li>Sổ cái kép giúp gì khi số dư đã có trong bảng wallets? Viết câu SQL đối soát.</li>
        <li>Một ví merchant nhận 2.000 lệnh/giây. Điều gì xảy ra với cách 3? Bạn sẽ hướng tới thiết kế gì?</li>
      </ol>

      <h2>Bài tập tự làm</h2>
      <ol>
        <li>Dựng Postgres bằng Docker, tạo schema trong tab Code, viết API <code>POST /transfers</code> theo cách 1.</li>
        <li>Viết script bắn 100 request song song A→B và 100 request B→A. Ghi lại tổng số dư trước/sau và số lỗi.</li>
        <li>Chuyển sang cách 2, chạy lại, đếm số lỗi <code>40P01</code> trong log Postgres.</li>
        <li>Chuyển sang cách 3, xác nhận không còn 40P01. Đo p99 latency bằng hey.</li>
        <li>
          Làm cách 4: thêm <code>idem_key</code>, bảng <code>ledger_entries</code>, và một job đối soát chạy mỗi phút, in ra dòng lệch. Thử sửa tay{' '}
          <code>UPDATE wallets SET balance = balance + 1</code> và xem job có bắt được không.
        </li>
        <li>Nâng cao: thêm API hoàn tiền bằng cách ghi lệnh đảo ngược (không xoá, không sửa bút toán cũ).</li>
      </ol>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/database/isolation-levels">Isolation levels</a> và <a href="/courses/database/mvcc">MVCC</a>: vì sao SELECT thường không
          khoá.
        </li>
        <li>
          <a href="/courses/database/db-deadlock">Deadlock trong database</a>: đồ thị chờ, deadlock_timeout, khoá theo thứ tự.
        </li>
        <li>
          <a href="/courses/database/write-skew">Write skew</a>: khi kiểm một điều kiện trên nhiều dòng.
        </li>
        <li>
          <a href="/courses/api-security/idempotency-key">Idempotency key</a>: retry an toàn cho API thanh toán.
        </li>
        <li>
          <a href="/courses/database/connection-pool">Connection pool</a>: vì sao deadlock 1 giây làm cạn pool.
        </li>
        <li>
          <a href="/courses/system-design/payment-system">Hệ thống thanh toán</a> và{' '}
          <a href="/courses/distributed-systems/transactional-outbox">Transactional outbox</a>: bước tiếp theo khi ví phải gọi ra ngoài.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'wallet-transfer',
  section: 'capstone',
  order: 913,
  level: 'Junior',
  title: 'Ví điện tử: chuyển tiền không mất, không âm, không trùng',
  short: 'Transaction, khoá theo thứ tự, deadlock và sổ cái hai bút toán',
  summary:
    'Chuyển tiền A→B đồng thời B→A, double-spend khi bấm đúp, deadlock và cách khoá theo thứ tự, ledger kép và đối soát số dư.',
  code: [
    { name: 'wallet', lang: 'go', source: '', variants: WALLET, caption: '4 phiên bản transfer: ngây thơ → UPDATE có điều kiện → khoá theo thứ tự → sổ cái' },
    { name: 'schema.sql', lang: 'sql', source: SQL, caption: 'Bảng wallets, transfers, ledger_entries, câu đối soát, xem khoá' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Cách làm',
      type: 'select',
      options: [
        { value: 'naive', label: '1. Ngây thơ: đọc → kiểm → ghi' },
        { value: 'atomic', label: '2. UPDATE … WHERE balance ≥ amt + transaction' },
        { value: 'ordered', label: '3. Khoá cả hai ví theo thứ tự id' },
        { value: 'ledger', label: '4. Sổ cái hai bút toán + idempotency key' },
      ],
    },
    {
      key: 'scenario',
      label: 'Tình huống',
      type: 'select',
      options: [
        { value: 'double', label: 'Alice bấm đúp lệnh 700.000' },
        { value: 'cross', label: 'A→B 300.000 và B→A 200.000 cùng lúc' },
      ],
    },
    { key: 'crash', label: 'Instance chết giữa trừ và cộng', type: 'toggle', hint: 'Thêm một lệnh 100.000 bị kill -9 giữa chừng, rồi client retry' },
  ],
  defaults: { strategy: 'naive', scenario: 'double', crash: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Request / kiểm tra trong code' },
    { tone: 'kernel', label: 'Câu lệnh SQL, khoá dòng' },
    { tone: 'dns', label: 'Chờ khoá, 422, giả định' },
    { tone: 'ok', label: 'COMMIT, đúng' },
    { tone: 'danger', label: 'Lost update, deadlock, mất tiền' },
  ],
};

export default lesson;
