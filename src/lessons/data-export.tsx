import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Pill, Stage, Label, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Method = 'offset' | 'keyset' | 'cursor';
type Mode = 'sync' | 'async';
type PodSt = 'ok' | 'hot' | 'dead' | 'boot';

interface Pod {
  name: string;
  mem: number;
  st: PodSt;
}
interface Stat {
  v: string;
  tone: Tone;
}
interface Series {
  label: string;
  tone: Tone;
  pts: [number, number][];
  dashed?: boolean;
}
interface Chart {
  title: string;
  xMax: number;
  yMax: number;
  xUnit: string;
  yTop: string;
  series: Series[];
  hline?: { y: number; label: string; tone: Tone };
  vline?: { x: number; label: string; tone: Tone };
  dot?: { x: number; y: number; tone: Tone };
}
interface Cell {
  t: string;
  tone?: Tone;
}
interface Side {
  title: string;
  head: string[];
  rows: Cell[][];
  tone: Tone;
  hl?: number;
}
interface S {
  phase: string;
  mode: 'sim' | 'compare' | 'choose';
  pods: Pod[];
  admin: string;
  lb: string;
  pg: { sub: string; tone: Tone };
  rep: { sub: string; tone: Tone };
  async: boolean;
  queue: string;
  worker: string;
  s3: string;
  flow: string[];
  chart: Chart | null;
  tl: { t: string; e: string; tone?: Tone }[];
  side: Side | null;
  stats: { rows: Stat; mem: Stat; time: Stat; db: Stat; err: Stat; extra: Stat };
}

const B = 10_000; // dòng mỗi lô
const ROW_BYTES = 180; // byte CSV mỗi dòng
const OBJ_KB = 1.1; // KB RAM mỗi dòng khi nạp hết (object + chuỗi CSV)
const POD_MB = 1024;
const BASE_MB = 280;
const NAIVE_RATE = 120_000; // dòng/giây đổ vào RAM
const WRITE_RATE = 150_000; // dòng/giây encode CSV + gzip
const GW_TIMEOUT = 60; // route timeout ở ingress
const STANDBY_DELAY = 30; // max_standby_streaming_delay
const CONFLICT_AT = 4; // giây thứ 4: vacuum trên primary tạo xung đột
const OOM_ROWS = Math.floor(((POD_MB - BASE_MB) * 1000) / OBJ_KB / 1000) * 1000;
const T_OOM = OOM_ROWS / NAIVE_RATE;

const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const dec = (n: number, d = 1) => n.toFixed(d).replace('.', ',');
const big = (n: number) => (n >= 1e9 ? `${dec(n / 1e9, 2)} tỉ` : fmt(n));
const mil = (n: number) => (n >= 1e6 ? `${dec(n / 1e6, n % 1e6 === 0 ? 0 : 1)} triệu` : fmt(n));
function dur(sec: number) {
  if (sec < 90) return `${Math.round(sec)} s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return s ? `${m} phút ${s} s` : `${m} phút`;
}
function clock(base: number, plus: number) {
  const t = Math.round(base + plus);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
const T10_30 = 10 * 3600 + 30 * 60;

/** ms cho lô thứ k (0-based) */
function batchMs(m: Method, k: number) {
  if (m === 'offset') return 8 + 5 * (k + 1);
  return m === 'keyset' ? 13 : 6;
}
function timeOf(m: Method, n: number) {
  const nb = Math.ceil(n / B);
  let ms = 0;
  for (let k = 0; k < nb; k++) ms += batchMs(m, k);
  return ms / 1000 + n / WRITE_RATE;
}
/** số dòng đã ghi ra sau t giây */
function rowsAt(m: Method, n: number, t: number) {
  const nb = Math.ceil(n / B);
  let acc = 0;
  for (let k = 0; k < nb; k++) {
    const d = batchMs(m, k) / 1000 + B / WRITE_RATE;
    if (acc + d > t) return Math.min(n, k * B + Math.floor(((t - acc) / d) * B));
    acc += d;
  }
  return n;
}
function dbRows(m: Method, n: number) {
  if (m !== 'offset') return n;
  const nb = Math.ceil(n / B);
  return (B * nb * (nb + 1)) / 2;
}

/* ---------------- Code ---------------- */

const EXPORT: CodeFile['variants'] = {
  go: {
    file: 'export.go',
    source: `// export.go: xuất đơn hàng ra CSV (net/http + pgx v5 + encoding/csv)

// ❌ Ngây thơ: nạp hết vào RAM rồi mới ghi
func exportNaive(w http.ResponseWriter, r *http.Request) {
	rows, _ := primary.Query(r.Context(), "SELECT id, created_at, customer, total, status FROM orders WHERE tenant_id = $1 ORDER BY id", tenantOf(r)) «nQuery»
	orders, _ := pgx.CollectRows(rows, pgx.RowToStructByName[Order]) // 5 triệu struct trong heap «nQuery»
	var sb strings.Builder // thêm ~900 MB chuỗi CSV «nBuild»
	for _, o := range orders { sb.WriteString(o.CSVLine()) } «nBuild»
	w.Header().Set("Content-Type", "text/csv") «nSend»
	io.WriteString(w, sb.String()) «nSend»
}

// Lô bằng OFFSET: RAM ổn, nhưng lô sau chậm hơn lô trước
func exportOffset(ctx context.Context, tenant int64, out *csv.Writer) error {
	for off := 0; ; off += 10000 {
		rows, _ := replica.Query(ctx, "SELECT id, created_at, customer, total, status FROM orders WHERE tenant_id = $1 ORDER BY id LIMIT 10000 OFFSET $2", tenant, off) «offQuery»
		batch, err := pgx.CollectRows(rows, pgx.RowToStructByName[Order]) «offQuery»
		if err != nil || len(batch) == 0 { return err }
		for _, o := range batch { out.Write(o.Record()) }
		out.Flush()
	}
}

// Keyset: nhớ id cuối, mỗi lô là một Index Scan ngắn
func exportKeyset(ctx context.Context, tenant, maxID int64, out *csv.Writer) error {
	var last int64 «ksQuery»
	for {
		rows, _ := replica.Query(ctx, "SELECT id, created_at, customer, total, status FROM orders WHERE tenant_id = $1 AND id > $2 AND id <= $3 ORDER BY id LIMIT 10000", tenant, last, maxID) «ksQuery»
		batch, err := pgx.CollectRows(rows, pgx.RowToStructByName[Order]) «ksQuery»
		if err != nil || len(batch) == 0 { return err }
		for _, o := range batch { out.Write(o.Record()) } «ksWrite»
		out.Flush() // đẩy xuống socket / S3; RAM chỉ giữ một lô «ksWrite»
		last = batch[len(batch)-1].ID «ksLoop»
	}
}

// Cursor / stream: một câu SELECT, pgx đọc tới đâu nhận tới đó
func exportCursor(ctx context.Context, tenant int64, out *csv.Writer) error {
	tx, _ := replica.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}) // 1 snapshot, 1 kết nối suốt lượt «curTx»
	defer tx.Rollback(ctx)
	rows, _ := tx.Query(ctx, "SELECT id, created_at, customer, total, status FROM orders WHERE tenant_id = $1 ORDER BY id", tenant) «curFetch»
	defer rows.Close()
	for n := 1; rows.Next(); n++ { // không gom: TCP tự hãm khi mình đọc chậm «curFetch»
		var o Order
		rows.Scan(&o.ID, &o.CreatedAt, &o.Customer, &o.Total, &o.Status)
		out.Write(o.Record())
		if n%10000 == 0 { out.Flush() } «curFetch»
	}
	out.Flush()
	return rows.Err()
}

// Đồng bộ: stream thẳng về trình duyệt
func exportSync(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/csv") «syncHead»
	w.Header().Set("Content-Disposition", "attachment; filename=orders.csv") // 200 + chunked gửi ngay «syncHead»
	out := csv.NewWriter(w) «syncHead»
	if err := exportKeyset(r.Context(), tenantOf(r), maxOrderID(r.Context(), tenantOf(r)), out); err != nil {
		panic(http.ErrAbortHandler) // đã gửi 200: chỉ còn cách cắt kết nối để trình duyệt báo lỗi «syncAbort»
	}
}
`,
  },
  node: {
    file: 'export.ts',
    source: `// export.ts: xuất đơn hàng ra CSV (express + pg + pg-query-stream + csv-stringify)

// ❌ Ngây thơ: nạp hết vào RAM rồi mới ghi
app.get("/orders/export-naive", async (req, res) => {
  const { rows } = await primary.query( // node-pg gom TOÀN BỘ kết quả vào một mảng «nQuery»
    "SELECT id, created_at, customer, total, status FROM orders WHERE tenant_id = $1 ORDER BY id", [req.tenantId]); «nQuery»
  const csv = rows.map(toCsvLine).join("\\n"); // thêm ~900 MB chuỗi «nBuild»
  res.type("text/csv").send(csv); «nSend»
});

// Lô bằng OFFSET: RAM ổn, nhưng lô sau chậm hơn lô trước
async function* byOffset(tenant: number) {
  for (let off = 0; ; off += 10_000) {
    const { rows } = await replica.query( «offQuery»
      "SELECT id, created_at, customer, total, status FROM orders WHERE tenant_id = $1 ORDER BY id LIMIT 10000 OFFSET $2", [tenant, off]); «offQuery»
    if (rows.length === 0) return;
    yield* rows;
  }
}

// Keyset: nhớ id cuối, mỗi lô là một Index Scan ngắn
async function* byKeyset(tenant: number, maxId: number) {
  let last = 0; «ksQuery»
  for (;;) {
    const { rows } = await replica.query( «ksQuery»
      "SELECT id, created_at, customer, total, status FROM orders WHERE tenant_id = $1 AND id > $2 AND id <= $3 ORDER BY id LIMIT 10000", «ksQuery»
      [tenant, last, maxId]); «ksQuery»
    if (rows.length === 0) return;
    yield* rows; // pipeline tự dừng generator khi socket / S3 chưa nhận kịp (backpressure) «ksWrite»
    last = rows[rows.length - 1].id; «ksLoop»
  }
}

// Cursor phía server: một câu SELECT, FETCH 10.000 dòng mỗi lần
async function* byCursor(tenant: number) {
  const client = await replica.connect(); // giữ 1 kết nối suốt cả lượt xuất «curTx»
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"); «curTx»
    const sql = "SELECT id, created_at, customer, total, status FROM orders WHERE tenant_id = $1 ORDER BY id";
    yield* client.query(new QueryStream(sql, [tenant], { batchSize: 10_000 })); // DECLARE CURSOR + FETCH bên dưới «curFetch»
    await client.query("COMMIT");
  } finally {
    client.release();
  }
}

// Đồng bộ: stream thẳng về trình duyệt
app.get("/orders/export", async (req, res) => {
  res.setHeader("Content-Type", "text/csv"); «syncHead»
  res.setHeader("Content-Disposition", "attachment; filename=orders.csv"); // 200 + chunked gửi ngay «syncHead»
  try {
    const maxId = await maxOrderId(req.tenantId);
    await pipeline(Readable.from(byKeyset(req.tenantId, maxId)), stringify({ columns: COLS }), res); «ksWrite»
  } catch (e) {
    res.destroy(e as Error); // đã gửi 200: chỉ còn cách cắt kết nối để trình duyệt báo lỗi «syncAbort»
  }
});
`,
  },
  java: {
    file: 'ExportController.java',
    source: `// ExportController.java: xuất đơn hàng ra CSV (Spring Boot + JdbcTemplate)
@RestController
@RequiredArgsConstructor
class ExportController {
  private final JdbcTemplate primary, replica;
  private final JdbcTemplate replicaStreaming; // fetchSize = 10_000
  private final TransactionTemplate readOnlyRepeatable; // REPEATABLE_READ, readOnly
  static final String COLS = "SELECT id, created_at, customer, total, status FROM orders ";

  // ❌ Ngây thơ: nạp hết vào RAM rồi mới ghi
  @GetMapping("/orders/export-naive")
  String exportNaive(@RequestAttribute long tenantId) {
    List<Order> all = primary.query(COLS + "WHERE tenant_id = ? ORDER BY id", ORDER_ROW, tenantId); // PgJDBC gom cả 5 triệu dòng «nQuery»
    var sb = new StringBuilder(); «nBuild»
    for (Order o : all) sb.append(o.toCsvLine()).append('\\n'); // thêm một bản CSV trong heap «nBuild»
    return sb.toString(); «nSend»
  }

  // Lô bằng OFFSET: RAM ổn, nhưng lô sau chậm hơn lô trước
  void byOffset(long tenant, Consumer<Order> sink) {
    for (int off = 0; ; off += 10_000) {
      var batch = replica.query(COLS + "WHERE tenant_id = ? ORDER BY id LIMIT 10000 OFFSET ?", ORDER_ROW, tenant, off); «offQuery»
      if (batch.isEmpty()) return;
      batch.forEach(sink);
    }
  }

  // Keyset: nhớ id cuối, mỗi lô là một Index Scan ngắn
  void byKeyset(long tenant, long maxId, Consumer<Order> sink) {
    long last = 0; «ksQuery»
    while (true) {
      var batch = replica.query(COLS + "WHERE tenant_id = ? AND id > ? AND id <= ? ORDER BY id LIMIT 10000", «ksQuery»
          ORDER_ROW, tenant, last, maxId); «ksQuery»
      if (batch.isEmpty()) return;
      batch.forEach(sink); // ghi ra stream, flush theo lô «ksWrite»
      last = batch.get(batch.size() - 1).id(); «ksLoop»
    }
  }

  // Cursor phía server: PgJDBC chỉ FETCH dần khi autocommit = false VÀ fetchSize > 0
  void byCursor(long tenant, Consumer<Order> sink) {
    readOnlyRepeatable.executeWithoutResult(st -> { // 1 transaction, 1 kết nối suốt lượt xuất «curTx»
      try (Stream<Order> s = replicaStreaming.queryForStream(COLS + "WHERE tenant_id = ? ORDER BY id", ORDER_ROW, tenant)) { «curFetch»
        s.forEach(sink); // FETCH 10000 mỗi lần bên dưới «curFetch»
      }
    });
  }

  // Đồng bộ: stream thẳng về trình duyệt
  @GetMapping("/orders/export")
  ResponseEntity<StreamingResponseBody> export(@RequestAttribute long tenantId) {
    StreamingResponseBody body = out -> { «syncHead»
      var w = new CsvWriter(new BufferedWriter(new OutputStreamWriter(out, UTF_8), 1 << 16)); «ksWrite»
      byKeyset(tenantId, maxOrderId(tenantId), w::write); // exception giữa chừng → container cắt kết nối «syncAbort»
      w.flush();
    };
    return ResponseEntity.ok().header("Content-Disposition", "attachment; filename=orders.csv") «syncHead»
        .contentType(MediaType.parseMediaType("text/csv")).body(body); // 200 gửi ngay «syncHead»
  }
}
`,
  },
  csharp: {
    file: 'ExportEndpoints.cs',
    source: `// ExportEndpoints.cs: xuất đơn hàng ra CSV (ASP.NET Core minimal API + Npgsql + Dapper)
const string Cols = "SELECT id, created_at, customer, total, status FROM orders ";

// ❌ Ngây thơ: nạp hết vào RAM rồi mới ghi
app.MapGet("/orders/export-naive", async (HttpContext ctx, PrimaryDb primary) => {
    await using var db = await primary.OpenConnectionAsync();
    var all = (await db.QueryAsync<Order>(Cols + "WHERE tenant_id = @t ORDER BY id", new { t = ctx.TenantId() })).ToList(); // Dapper mặc định buffered «nQuery»
    var sb = new StringBuilder(); «nBuild»
    foreach (var o in all) sb.AppendLine(o.ToCsvLine()); // thêm một bản CSV trong heap «nBuild»
    return Results.Text(sb.ToString(), "text/csv"); «nSend»
});

// Lô bằng OFFSET: RAM ổn, nhưng lô sau chậm hơn lô trước
async IAsyncEnumerable<Order> ByOffset(NpgsqlConnection db, long tenant) {
    for (var off = 0; ; off += 10_000) {
        var batch = (await db.QueryAsync<Order>(Cols + "WHERE tenant_id = @tenant ORDER BY id LIMIT 10000 OFFSET @off", new { tenant, off })).AsList(); «offQuery»
        if (batch.Count == 0) yield break;
        foreach (var o in batch) yield return o;
    }
}

// Keyset: nhớ id cuối, mỗi lô là một Index Scan ngắn
async IAsyncEnumerable<Order> ByKeyset(NpgsqlConnection db, long tenant, long maxId) {
    long last = 0; «ksQuery»
    while (true) {
        var batch = (await db.QueryAsync<Order>( «ksQuery»
            Cols + "WHERE tenant_id = @tenant AND id > @last AND id <= @maxId ORDER BY id LIMIT 10000", new { tenant, last, maxId })).AsList(); «ksQuery»
        if (batch.Count == 0) yield break;
        foreach (var o in batch) yield return o; // người gọi ghi ra stream, flush theo lô «ksWrite»
        last = batch[^1].Id; «ksLoop»
    }
}

// Cursor / stream: một câu SELECT, NpgsqlDataReader đọc dần từng dòng
async IAsyncEnumerable<Order> ByCursor(NpgsqlConnection db, long tenant) {
    await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead); // 1 snapshot, 1 kết nối suốt lượt «curTx»
    await using var reader = await db.ExecuteReaderAsync(Cols + "WHERE tenant_id = @tenant ORDER BY id", new { tenant }, tx); «curFetch»
    var parse = reader.GetRowParser<Order>();
    while (await reader.ReadAsync()) yield return parse(reader); // không gom «curFetch»
}

// Đồng bộ: stream thẳng về trình duyệt
app.MapGet("/orders/export", async (HttpContext ctx, ReplicaDb replica) => {
    ctx.Response.ContentType = "text/csv"; «syncHead»
    ctx.Response.Headers.ContentDisposition = "attachment; filename=orders.csv"; // 200 + chunked gửi ngay «syncHead»
    await using var db = await replica.OpenConnectionAsync();
    await using var w = new StreamWriter(ctx.Response.Body, bufferSize: 1 << 16);
    try {
        var n = 0;
        await foreach (var o in ByKeyset(db, ctx.TenantId(), await MaxOrderId(db, ctx.TenantId()))) { «ksWrite»
            await w.WriteLineAsync(o.ToCsvLine());
            if (++n % 10_000 == 0) await w.FlushAsync(); «ksWrite»
        }
    } catch { ctx.Abort(); } // đã gửi 200: chỉ còn cách cắt kết nối để trình duyệt báo lỗi «syncAbort»
});
`,
  },
  rust: {
    file: 'export.rs',
    source: `// export.rs: xuất đơn hàng ra CSV (axum + sqlx + csv)

// ❌ Ngây thơ: nạp hết vào RAM rồi mới ghi
async fn export_naive(State(app): State<App>, Tenant(t): Tenant) -> impl IntoResponse {
    let all: Vec<Order> = sqlx::query_as("SELECT id, created_at, customer, total, status FROM orders WHERE tenant_id = $1 ORDER BY id") «nQuery»
        .bind(t).fetch_all(&app.primary).await.unwrap(); // 5 triệu struct trong heap «nQuery»
    let mut w = csv::Writer::from_writer(vec![]); // thêm một bản CSV trong RAM «nBuild»
    for o in &all { w.serialize(o).unwrap(); } «nBuild»
    ([(CONTENT_TYPE, "text/csv")], w.into_inner().unwrap()) «nSend»
}

// Lô bằng OFFSET: RAM ổn, nhưng lô sau chậm hơn lô trước
async fn by_offset(db: &PgPool, t: i64, tx: Sender<Vec<Order>>) -> sqlx::Result<()> {
    for off in (0i64..).step_by(10_000) {
        let batch: Vec<Order> = sqlx::query_as("SELECT id, created_at, customer, total, status FROM orders WHERE tenant_id = $1 ORDER BY id LIMIT 10000 OFFSET $2") «offQuery»
            .bind(t).bind(off).fetch_all(db).await?; «offQuery»
        if batch.is_empty() || tx.send(batch).await.is_err() { return Ok(()); }
    }
    Ok(())
}

// Keyset: nhớ id cuối, mỗi lô là một Index Scan ngắn
async fn by_keyset(db: &PgPool, t: i64, max_id: i64, tx: Sender<Vec<Order>>) -> sqlx::Result<()> {
    let mut last = 0i64; «ksQuery»
    loop {
        let batch: Vec<Order> = sqlx::query_as( «ksQuery»
            "SELECT id, created_at, customer, total, status FROM orders WHERE tenant_id = $1 AND id > $2 AND id <= $3 ORDER BY id LIMIT 10000") «ksQuery»
            .bind(t).bind(last).bind(max_id).fetch_all(db).await?; «ksQuery»
        let Some(l) = batch.last() else { return Ok(()) };
        last = l.id; «ksLoop»
        if tx.send(batch).await.is_err() { return Ok(()); } // kênh đầy = phía nhận chưa kịp → chờ (backpressure) «ksWrite»
    }
}

// Cursor / stream: một câu SELECT, sqlx trả về Stream, không gom
async fn by_cursor(db: &PgPool, t: i64, tx: Sender<Vec<Order>>) -> sqlx::Result<()> {
    let mut conn = db.begin().await?; // 1 kết nối + 1 transaction suốt lượt xuất «curTx»
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY").execute(&mut *conn).await?; «curTx»
    let mut rows = sqlx::query_as::<_, Order>("SELECT id, created_at, customer, total, status FROM orders WHERE tenant_id = $1 ORDER BY id") «curFetch»
        .bind(t).fetch(&mut *conn); «curFetch»
    let mut buf = Vec::with_capacity(10_000);
    while let Some(o) = rows.try_next().await? { «curFetch»
        buf.push(o);
        if buf.len() == 10_000 && tx.send(std::mem::take(&mut buf)).await.is_err() { return Ok(()); }
    }
    let _ = tx.send(buf).await;
    Ok(())
}

// Đồng bộ: stream thẳng về trình duyệt
async fn export(State(app): State<App>, Tenant(t): Tenant) -> impl IntoResponse {
    let (tx, rx) = tokio::sync::mpsc::channel::<Vec<Order>>(2); // tối đa 2 lô nằm trong RAM «ksWrite»
    let max_id = max_order_id(&app.replica, t).await;
    tokio::spawn(async move { let _ = by_keyset(&app.replica, t, max_id, tx).await; }); // lỗi → kênh đóng sớm → file CỤT mà vẫn 200 «syncAbort»
    let body = Body::from_stream(ReceiverStream::new(rx).map(|b| Ok::<_, io::Error>(to_csv(&b)))); «syncHead»
    ([(CONTENT_TYPE, "text/csv"), (CONTENT_DISPOSITION, "attachment; filename=orders.csv")], body) «syncHead»
}
`,
  },
};

const JOB: CodeFile['variants'] = {
  go: {
    file: 'job.go',
    source: `// job.go: xuất bằng job nền (pgx + amqp091-go + aws-sdk-go-v2)

// API: tạo job, trả 202 ngay
func createExport(w http.ResponseWriter, r *http.Request) {
	var id int64
	err := primary.QueryRow(r.Context(), "INSERT INTO exports (tenant_id, requested_by, kind) VALUES ($1, $2, 'orders') RETURNING id", tenantOf(r), userOf(r)).Scan(&id) «jobCreate»
	if isUniqueViolation(err) { // exports_one_active: mỗi tenant 1 job đang chờ/chạy «jobLimit»
		primary.QueryRow(r.Context(), "SELECT id FROM exports WHERE tenant_id = $1 AND status IN ('queued','running')", tenantOf(r)).Scan(&id) «jobLimit»
		writeJSON(w, http.StatusConflict, map[string]any{"id": id}) // trả lại job đang chạy, không tạo thêm «jobLimit»
		return
	}
	ch.PublishWithContext(r.Context(), "", "exports", false, false, amqp.Publishing{DeliveryMode: amqp.Persistent, Body: []byte(strconv.FormatInt(id, 10))}) «jobEnqueue»
	writeJSON(w, http.StatusAccepted, map[string]any{"id": id, "status": "queued"}) «jobEnqueue»
}

// GET /exports/{id}: tiến độ, hoặc link tải ký sẵn 15 phút
func getExport(w http.ResponseWriter, r *http.Request) {
	job := loadExport(r.Context(), r.PathValue("id"), tenantOf(r)) // kiểm tra job thuộc tenant này
	if job.Status == "done" {
		req, _ := presigner.PresignGetObject(r.Context(), &s3.GetObjectInput{Bucket: &bucket, Key: &job.FileKey}, s3.WithPresignExpires(15*time.Minute)) «wkPresign»
		job.URL = req.URL «wkPresign»
	}
	writeJSON(w, http.StatusOK, job) // {status, rows_done, rows_est, url}
}

// Worker: prefetch 1, ack SAU khi xong
func runWorker(ctx context.Context) {
	ch.Qos(1, 0, false) «wkConsume»
	msgs, _ := ch.Consume("exports", "", false, false, false, false, nil) // autoAck = false «wkConsume»
	for m := range msgs {
		if err := runExport(ctx, parseID(m.Body)); err != nil { m.Nack(false, false); continue } // → DLQ, job = failed «wkAck»
		m.Ack(false) «wkAck»
	}
}

func runExport(ctx context.Context, id int64) error {
	job := startJob(ctx, id) // status = running; rows_est, max_id từ count(*), max(id) trên replica
	pr, pw := io.Pipe()
	go func() { // CSV → gzip → pipe; RAM chỉ giữ một lô + một part «wkStream»
		gz := gzip.NewWriter(pw)
		out := csv.NewWriter(gz)
		err := exportKeysetProgress(ctx, job.TenantID, job.MaxID, out, func(done int64) { «wkProgress»
			primary.Exec(ctx, "UPDATE exports SET rows_done = $2 WHERE id = $1", id, done) // mỗi 50.000 dòng «wkProgress»
		})
		out.Flush(); gz.Close(); pw.CloseWithError(err) «wkStream»
	}()
	key := fmt.Sprintf("exports/%d/%d/orders.csv.gz", job.TenantID, id)
	up := manager.NewUploader(s3c, func(u *manager.Uploader) { u.PartSize = 16 << 20; u.Concurrency = 2 }) // multipart «wkUpload»
	if _, err := up.Upload(ctx, &s3.PutObjectInput{Bucket: &bucket, Key: &key, Body: pr}); err != nil { «wkUpload»
		return failJob(ctx, id, err) // Uploader tự AbortMultipartUpload «wkUpload»
	}
	_, err := primary.Exec(ctx, "UPDATE exports SET status = 'done', file_key = $2, finished_at = now() WHERE id = $1", id, key) «wkDone»
	notify(job.RequestedBy, "File xuất đơn hàng đã sẵn sàng", appURL("/exports/", id)) «wkDone»
	return err
}
`,
  },
  node: {
    file: 'job.ts',
    source: `// job.ts: xuất bằng job nền (pg + amqplib + @aws-sdk/lib-storage)

// API: tạo job, trả 202 ngay
app.post("/exports", async (req, res) => {
  try {
    const { rows: [job] } = await primary.query( «jobCreate»
      "INSERT INTO exports (tenant_id, requested_by, kind) VALUES ($1, $2, 'orders') RETURNING id", [req.tenantId, req.userId]); «jobCreate»
    ch.sendToQueue("exports", Buffer.from(String(job.id)), { persistent: true }); «jobEnqueue»
    res.status(202).json({ id: job.id, status: "queued" }); «jobEnqueue»
  } catch (e: any) {
    if (e.code !== "23505") throw e; // exports_one_active: mỗi tenant 1 job đang chờ/chạy «jobLimit»
    const { rows: [cur] } = await primary.query( «jobLimit»
      "SELECT id FROM exports WHERE tenant_id = $1 AND status IN ('queued','running')", [req.tenantId]); «jobLimit»
    res.status(409).json({ id: cur.id }); // trả lại job đang chạy, không tạo thêm «jobLimit»
  }
});

// GET /exports/:id: tiến độ, hoặc link tải ký sẵn 15 phút
app.get("/exports/:id", async (req, res) => {
  const job = await loadExport(req.params.id, req.tenantId); // kiểm tra job thuộc tenant này
  const url = job.status === "done" «wkPresign»
    ? await getSignedUrl(s3, new GetObjectCommand({ Bucket, Key: job.file_key }), { expiresIn: 900 }) : null; «wkPresign»
  res.json({ ...job, url });
});

// Worker: prefetch 1, ack SAU khi xong
await ch.prefetch(1); «wkConsume»
await ch.consume("exports", async (m) => { «wkConsume»
  try { await runExport(Number(m!.content)); ch.ack(m!); } «wkAck»
  catch { ch.nack(m!, false, false); } // → DLQ, job = failed «wkAck»
}, { noAck: false }); «wkConsume»

async function runExport(id: number) {
  const job = await startJob(id); // status = running; rows_est, max_id từ count(*), max(id) trên replica
  let done = 0;
  const rows = Readable.from(byKeyset(job.tenant_id, job.max_id)).on("data", () => { «wkProgress»
    if (++done % 50_000 === 0) primary.query("UPDATE exports SET rows_done = $2 WHERE id = $1", [id, done]); «wkProgress»
  });
  const body = rows.pipe(stringify({ columns: COLS })).pipe(createGzip()); // CSV → gzip, chảy dần «wkStream»
  const Key = \`exports/\${job.tenant_id}/\${id}/orders.csv.gz\`;
  await new Upload({ client: s3, params: { Bucket, Key, Body: body }, partSize: 16 * 1024 * 1024, queueSize: 2 }).done(); // multipart «wkUpload»
  await primary.query("UPDATE exports SET status = 'done', file_key = $2, finished_at = now() WHERE id = $1", [id, Key]); «wkDone»
  await notify(job.requested_by, "File xuất đơn hàng đã sẵn sàng", appUrl(\`/exports/\${id}\`)); «wkDone»
}
`,
  },
  java: {
    file: 'ExportJobs.java',
    source: `// ExportJobs.java: xuất bằng job nền (Spring Boot + spring-amqp + AWS SDK v2)
@RestController
@RequiredArgsConstructor
class ExportJobs {
  private final JdbcTemplate primary;
  private final RabbitTemplate rabbit;
  private final S3Presigner presigner;
  private final S3TransferManager transfer;

  @PostMapping("/exports")
  ResponseEntity<?> create(@RequestAttribute long tenantId, @RequestAttribute long userId) {
    try {
      Long id = primary.queryForObject("INSERT INTO exports (tenant_id, requested_by, kind) VALUES (?, ?, 'orders') RETURNING id", «jobCreate»
          Long.class, tenantId, userId); «jobCreate»
      rabbit.convertAndSend("exports", id); // persistent theo mặc định «jobEnqueue»
      return ResponseEntity.accepted().body(Map.of("id", id, "status", "queued")); «jobEnqueue»
    } catch (DuplicateKeyException e) { // exports_one_active: mỗi tenant 1 job đang chờ/chạy «jobLimit»
      Long cur = primary.queryForObject("SELECT id FROM exports WHERE tenant_id = ? AND status IN ('queued','running')", Long.class, tenantId); «jobLimit»
      return ResponseEntity.status(409).body(Map.of("id", cur)); «jobLimit»
    }
  }

  @GetMapping("/exports/{id}") // tiến độ, hoặc link tải ký sẵn 15 phút
  ExportView get(@PathVariable long id, @RequestAttribute long tenantId) {
    var job = load(id, tenantId);
    if (!"done".equals(job.status())) return job.view(null);
    var req = presigner.presignGetObject(b -> b.signatureDuration(Duration.ofMinutes(15)) «wkPresign»
        .getObjectRequest(g -> g.bucket(BUCKET).key(job.fileKey()))); «wkPresign»
    return job.view(req.url().toString());
  }

  // Worker: prefetch 1 (spring.rabbitmq.listener.simple.prefetch=1), ack SAU khi method trả về
  @RabbitListener(queues = "exports", concurrency = "2") «wkConsume»
  void run(long id) throws IOException { // ném lỗi → reject, không requeue → DLQ «wkAck»
    var job = startJob(id); // status = running; rows_est, max_id
    Path tmp = Files.createTempFile("export-", ".csv.gz"); // ghi ra đĩa tạm (emptyDir), RAM vẫn O(1) «wkStream»
    try (var w = new CsvWriter(new OutputStreamWriter(new GZIPOutputStream(Files.newOutputStream(tmp)), UTF_8))) { «wkStream»
      var done = new long[1];
      exports.byKeyset(job.tenantId(), job.maxId(), o -> { «wkProgress»
        w.write(o);
        if (++done[0] % 50_000 == 0) primary.update("UPDATE exports SET rows_done = ? WHERE id = ?", done[0], id); «wkProgress»
      });
    }
    String key = "exports/%d/%d/orders.csv.gz".formatted(job.tenantId(), id);
    transfer.uploadFile(u -> u.source(tmp).putObjectRequest(p -> p.bucket(BUCKET).key(key))).completionFuture().join(); // multipart «wkUpload»
    Files.delete(tmp);
    primary.update("UPDATE exports SET status = 'done', file_key = ?, finished_at = now() WHERE id = ?", key, id); «wkDone»
    notifier.send(job.requestedBy(), "File xuất đơn hàng đã sẵn sàng", appUrl("/exports/" + id)); «wkDone»
  }
}
`,
  },
  csharp: {
    file: 'ExportJobs.cs',
    source: `// ExportJobs.cs: xuất bằng job nền (Npgsql + Dapper + RabbitMQ.Client + AWSSDK.S3)

// API: tạo job, trả 202 ngay
app.MapPost("/exports", async (HttpContext ctx, PrimaryDb primary, IChannel ch) => {
    await using var db = await primary.OpenConnectionAsync();
    try {
        var id = await db.ExecuteScalarAsync<long>( «jobCreate»
            "INSERT INTO exports (tenant_id, requested_by, kind) VALUES (@t, @u, 'orders') RETURNING id", new { t = ctx.TenantId(), u = ctx.UserId() }); «jobCreate»
        await ch.BasicPublishAsync("", "exports", true, new BasicProperties { Persistent = true }, BitConverter.GetBytes(id)); «jobEnqueue»
        return Results.Accepted($"/exports/{id}", new { id, status = "queued" }); «jobEnqueue»
    } catch (PostgresException e) when (e.SqlState == "23505") { // exports_one_active «jobLimit»
        var cur = await db.ExecuteScalarAsync<long>("SELECT id FROM exports WHERE tenant_id = @t AND status IN ('queued','running')", new { t = ctx.TenantId() }); «jobLimit»
        return Results.Conflict(new { id = cur }); // trả lại job đang chạy, không tạo thêm «jobLimit»
    }
});

// GET /exports/{id}: tiến độ, hoặc link tải ký sẵn 15 phút
app.MapGet("/exports/{id:long}", async (long id, HttpContext ctx, IAmazonS3 s3) => {
    var job = await LoadExport(id, ctx.TenantId());
    var url = job.Status != "done" ? null : await s3.GetPreSignedURLAsync(new GetPreSignedUrlRequest { «wkPresign»
        BucketName = Bucket, Key = job.FileKey, Expires = DateTime.UtcNow.AddMinutes(15) }); «wkPresign»
    return Results.Ok(job with { Url = url });
});

// Worker (BackgroundService): prefetch 1, ack SAU khi xong
await ch.BasicQosAsync(0, 1, false); «wkConsume»
consumer.ReceivedAsync += async (_, ea) => { «wkConsume»
    try { await RunExport(BitConverter.ToInt64(ea.Body.Span)); await ch.BasicAckAsync(ea.DeliveryTag, false); } «wkAck»
    catch { await ch.BasicNackAsync(ea.DeliveryTag, false, requeue: false); } // → DLQ, job = failed «wkAck»
};

async Task RunExport(long id) {
    var job = await StartJob(id); // status = running; rows_est, max_id
    var tmp = Path.GetTempFileName(); // ghi ra đĩa tạm (emptyDir), RAM vẫn O(1) «wkStream»
    await using (var w = new StreamWriter(new GZipStream(File.Create(tmp), CompressionLevel.Fastest))) { «wkStream»
        long done = 0;
        await foreach (var o in ByKeyset(replicaConn, job.TenantId, job.MaxId)) { «wkProgress»
            await w.WriteLineAsync(o.ToCsvLine());
            if (++done % 50_000 == 0) await primaryConn.ExecuteAsync("UPDATE exports SET rows_done = @done WHERE id = @id", new { done, id }); «wkProgress»
        }
    }
    var key = $"exports/{job.TenantId}/{id}/orders.csv.gz";
    await new TransferUtility(s3).UploadAsync(new TransferUtilityUploadRequest { FilePath = tmp, BucketName = Bucket, Key = key, PartSize = 16 << 20 }); // multipart «wkUpload»
    File.Delete(tmp);
    await primaryConn.ExecuteAsync("UPDATE exports SET status = 'done', file_key = @key, finished_at = now() WHERE id = @id", new { key, id }); «wkDone»
    await notifier.Send(job.RequestedBy, "File xuất đơn hàng đã sẵn sàng", AppUrl($"/exports/{id}")); «wkDone»
}
`,
  },
  rust: {
    file: 'job.rs',
    source: `// job.rs: xuất bằng job nền (sqlx + lapin + aws-sdk-s3 + flate2)

// API: tạo job, trả 202 ngay
async fn create_export(State(app): State<App>, Tenant(t): Tenant, User(u): User) -> Response {
    let res = sqlx::query_scalar::<_, i64>("INSERT INTO exports (tenant_id, requested_by, kind) VALUES ($1, $2, 'orders') RETURNING id") «jobCreate»
        .bind(t).bind(u).fetch_one(&app.primary).await; «jobCreate»
    match res {
        Ok(id) => {
            app.ch.basic_publish("", "exports", BasicPublishOptions::default(), &id.to_be_bytes(), BasicProperties::default().with_delivery_mode(2)).await.ok(); «jobEnqueue»
            (StatusCode::ACCEPTED, Json(json!({ "id": id, "status": "queued" }))).into_response() «jobEnqueue»
        }
        Err(e) if is_unique_violation(&e) => { // exports_one_active: mỗi tenant 1 job đang chờ/chạy «jobLimit»
            let cur: i64 = sqlx::query_scalar("SELECT id FROM exports WHERE tenant_id = $1 AND status IN ('queued','running')").bind(t).fetch_one(&app.primary).await.unwrap(); «jobLimit»
            (StatusCode::CONFLICT, Json(json!({ "id": cur }))).into_response() «jobLimit»
        }
        Err(e) => internal(e),
    }
}

// GET /exports/{id}: link tải ký sẵn 15 phút
async fn presigned(app: &App, key: &str) -> String {
    app.s3.get_object().bucket(BUCKET).key(key) «wkPresign»
        .presigned(PresigningConfig::expires_in(Duration::from_secs(900)).unwrap()).await.unwrap().uri().to_string() «wkPresign»
}

// Worker: prefetch 1, ack SAU khi xong
async fn run_worker(app: App) {
    app.ch.basic_qos(1, BasicQosOptions::default()).await.unwrap(); «wkConsume»
    let mut c = app.ch.basic_consume("exports", "w", BasicConsumeOptions::default(), FieldTable::default()).await.unwrap(); «wkConsume»
    while let Some(Ok(d)) = c.next().await {
        match run_export(&app, i64::from_be_bytes(d.data[..8].try_into().unwrap())).await {
            Ok(_) => d.ack(BasicAckOptions::default()).await.unwrap(), «wkAck»
            Err(_) => d.nack(BasicNackOptions { requeue: false, ..Default::default() }).await.unwrap(), // → DLQ «wkAck»
        }
    }
}

async fn run_export(app: &App, id: i64) -> anyhow::Result<()> {
    let job = start_job(app, id).await?; // status = running; rows_est, max_id
    let key = format!("exports/{}/{}/orders.csv.gz", job.tenant_id, id);
    let up = app.s3.create_multipart_upload().bucket(BUCKET).key(&key).send().await?; «wkUpload»
    let (tx, mut rx) = tokio::sync::mpsc::channel(2);
    tokio::spawn(by_keyset(app.replica.clone(), job.tenant_id, job.max_id, tx));
    let mut gz = GzEncoder::new(Vec::new(), Compression::fast()); // CSV → gzip vào buffer, đủ 16 MB thì gửi một part «wkStream»
    let (mut parts, mut done) = (Vec::new(), 0i64);
    while let Some(batch) = rx.recv().await {
        gz.write_all(&to_csv(&batch))?; done += batch.len() as i64; «wkStream»
        if done % 50_000 == 0 { sqlx::query("UPDATE exports SET rows_done = $2 WHERE id = $1").bind(id).bind(done).execute(&app.primary).await?; } «wkProgress»
        if gz.get_ref().len() >= 16 << 20 { parts.push(upload_part(app, &key, &up, parts.len() + 1, std::mem::take(gz.get_mut())).await?); } «wkUpload»
    }
    parts.push(upload_part(app, &key, &up, parts.len() + 1, gz.finish()?).await?);
    complete_multipart(app, &key, &up, parts).await?; // lỗi ở trên: abort_multipart_upload «wkUpload»
    sqlx::query("UPDATE exports SET status = 'done', file_key = $2, finished_at = now() WHERE id = $1").bind(id).bind(&key).execute(&app.primary).await?; «wkDone»
    notify(app, job.requested_by, "File xuất đơn hàng đã sẵn sàng", &format!("/exports/{id}")).await «wkDone»
}
`,
  },
};

const SQL = `-- export.sql (PostgreSQL)
-- Bảng đơn hàng: tenant 42 có 5 triệu dòng, cả bảng ~60 triệu
CREATE TABLE orders (
  id          bigserial     PRIMARY KEY,
  tenant_id   bigint        NOT NULL,
  created_at  timestamptz   NOT NULL DEFAULT now(),
  customer    text          NOT NULL,
  total       numeric(12,2) NOT NULL,
  status      text          NOT NULL
);
CREATE INDEX orders_tenant_id ON orders (tenant_id, id);   -- keyset đi theo index này

-- ❌ Nạp hết: 5 triệu dòng về một process
SELECT id, created_at, customer, total, status FROM orders WHERE tenant_id = 42 ORDER BY id;

-- ❌ OFFSET: lô thứ k phải đi qua k × 10.000 dòng rồi vứt đi
SELECT id, created_at, customer, total, status FROM orders
 WHERE tenant_id = 42 ORDER BY id LIMIT 10000 OFFSET 4990000;

-- ✅ Keyset: bắt đầu ngay sau id cuối của lô trước (Index Scan ~13 ms)
SELECT id, created_at, customer, total, status FROM orders
 WHERE tenant_id = 42 AND id > 81234567      -- id cuối của lô trước
   AND id <= 99000000                        -- chặn trên = max(id) lúc bắt đầu
 ORDER BY id LIMIT 10000;

-- ✅ Cursor phía server: một transaction, một snapshot, lấy dần
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
DECLARE c NO SCROLL CURSOR FOR
  SELECT id, created_at, customer, total, status FROM orders WHERE tenant_id = 42 ORDER BY id;
FETCH 10000 FROM c;                          -- lặp tới khi trả về 0 dòng
COMMIT;

-- Job xuất: mỗi tenant tối đa 1 job đang chờ/chạy
CREATE TABLE exports (
  id            bigserial   PRIMARY KEY,
  tenant_id     bigint      NOT NULL,
  requested_by  bigint      NOT NULL,
  kind          text        NOT NULL,
  status        text        NOT NULL DEFAULT 'queued',  -- queued | running | done | failed
  rows_done     bigint      NOT NULL DEFAULT 0,
  rows_est      bigint,
  file_key      text,
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz
);
CREATE UNIQUE INDEX exports_one_active ON exports (tenant_id)
  WHERE status IN ('queued', 'running');

-- Tổng ước lượng cho thanh tiến độ: Index Only Scan, một lần mỗi job (trên replica)
SELECT count(*), max(id) FROM orders WHERE tenant_id = 42;

-- Replica: vì sao query dài bị huỷ
SHOW max_standby_streaming_delay;   -- 30s: WAL replay bị chặn quá 30 s thì huỷ query
SHOW hot_standby_feedback;          -- on: primary giữ lại dòng cũ cho replica (đổi lại: bloat)
SELECT datname, confl_snapshot FROM pg_stat_database_conflicts;
SELECT now() - pg_last_xact_replay_timestamp() AS replica_lag;

-- Primary: transaction chạy lâu, độ trễ của replica
SELECT pid, now() - xact_start AS tx_age, state, left(query, 60) FROM pg_stat_activity
 WHERE xact_start < now() - interval '1 minute' ORDER BY xact_start;
SELECT application_name, replay_lag FROM pg_stat_replication;

-- Dọn job cũ (file trên S3 tự xoá bằng lifecycle rule sau 7 ngày)
DELETE FROM exports WHERE finished_at < now() - interval '30 days';
`;

/* ---------------- Kịch bản ---------------- */

const METHOD_NAME: Record<Method, string> = {
  offset: 'Lô OFFSET',
  keyset: 'Keyset + stream',
  cursor: 'Cursor phía server',
};
const parseMethod = (v: unknown): Method => (v === 'offset' || v === 'cursor' ? v : 'keyset');
const parseMode = (v: unknown): Mode => (v === 'sync' ? 'sync' : 'async');
const parseRows = (v: unknown) => Math.max(1, Math.min(10, Math.round(Number(v ?? 5) || 5)));
const st = (v: string, tone: Tone = 'muted'): Stat => ({ v, tone });
const C = (t: string, tone?: Tone): Cell => ({ t, tone });
const POD_NAMES = ['api-1', 'api-2', 'api-3', 'api-4', 'api-5', 'api-6'];
const basePods = (): Pod[] => POD_NAMES.map((name, i) => ({ name, mem: BASE_MB + i * 6, st: 'ok' as PodSt }));

function build(inputs: Record<string, unknown>) {
  const method = parseMethod(inputs.method);
  const mode = parseMode(inputs.mode);
  const M = parseRows(inputs.rows);
  const N = M * 1_000_000;
  const replica = inputs.replica !== false;

  const T = timeOf(method, N);
  const csvMB = (N * ROW_BYTES) / 1e6;
  const gzMB = csvMB / 5;
  const parts = Math.ceil(gzMB / 16);
  const naiveGB = (N * OBJ_KB) / 1e6;
  const nb = Math.ceil(N / B);
  const lastOffMs = batchMs('offset', nb - 1);
  const streamMB = method === 'cursor' ? 26 : 32;
  const conflict = method === 'cursor' && replica && T > CONFLICT_AT + STANDBY_DELAY;
  const tConflict = CONFLICT_AT + STANDBY_DELAY;
  const syncCut = mode === 'sync' && T > GW_TIMEOUT;
  const src = replica ? 'replica' : 'primary';

  const r = recorder<S>({
    phase: '① Bài toán',
    mode: 'sim',
    pods: basePods(),
    admin: 'tenant 42',
    lb: '60 s',
    pg: { sub: 'CPU 35%', tone: 'kernel' },
    rep: { sub: 'lag 0,3 s', tone: 'kernel' },
    async: false,
    queue: 'exports: 0',
    worker: '(chưa dùng)',
    s3: '(chưa dùng)',
    flow: [],
    chart: null,
    tl: [],
    side: null,
    stats: {
      rows: st('0'),
      mem: st(`${BASE_MB} MB`),
      time: st('–'),
      db: st('0'),
      err: st('0'),
      extra: st('1.200 rps', 'app'),
    },
  });
  const ev = (t: string, e: string, tone?: Tone) => r.state.tl.push({ t, e, tone });

  /* ---------- ① Bài toán ---------- */
  r.step(
    {
      title: `Tenant lớn bấm "Xuất CSV": ${mil(N)} đơn hàng`,
      note: (
        <>
          <p>
            Sản phẩm SaaS quản lý bán lẻ. Một khách hàng lớn (tenant 42, chuỗi 300 cửa hàng) có <b>{mil(N)} đơn hàng</b> và muốn tải hết về
            dạng CSV để đối soát cuối tháng. Hệ thống đang chạy: <b>6 pod API</b> (mỗi pod giới hạn 1 GiB RAM, pool 20 kết nối DB) sau load
            balancer, Postgres primary + 1 replica, Redis, RabbitMQ, S3, Prometheus/Grafana. Bình thường API phục vụ khoảng 1.200 request/giây.
          </p>
          <p>
            Yêu cầu: file <b>đủ và đúng</b>, việc xuất <b>không làm chậm</b> các API khác, người dùng <b>biết tiến độ</b> và tải được file khi xong.
          </p>
        </>
      ),
      log: log.app(`tenant 42: ${fmt(N)} orders · 6 pod × 1 GiB · primary + replica`),
    },
    (s) => {
      s.side = {
        title: 'Hạ tầng',
        head: ['thành phần', 'cấu hình'],
        rows: [
          [C('API'), C('6 pod · limit 1 GiB · pool 20')],
          [C('Postgres'), C('primary + 1 replica (streaming)')],
          [C('Ingress'), C('route timeout 60 s')],
          [C('Hàng đợi'), C('RabbitMQ · S3 cho file')],
          [C('Giám sát'), C('Prometheus · Grafana · trace')],
        ],
        tone: 'muted',
      };
    },
  );

  r.step(
    {
      title: 'Ước lượng trước khi viết code',
      note: (
        <>
          <p>
            Mỗi dòng CSV khoảng {ROW_BYTES} byte, nên file khoảng <b>{fmt(csvMB)} MB</b> (nén gzip còn khoảng {fmt(gzMB)} MB). Nhưng trong RAM,
            một dòng không phải 180 byte: driver tạo object, mỗi cột là một chuỗi/number có header riêng, rồi ta còn dựng chuỗi CSV. Thực tế đo
            được khoảng <b>{dec(OBJ_KB)} KB mỗi dòng</b>, tức khoảng <b>{dec(naiveGB)} GB</b> nếu giữ hết cùng lúc.
          </p>
          <p>
            Pod có 1 GiB, đã dùng sẵn khoảng {BASE_MB} MB. Phép tính này đã đủ biết kết cục của "nạp hết rồi ghi". Nhưng hãy xem nó hỏng{' '}
            <b>thế nào</b> trong production, vì cách nó hỏng mới là bài học.
          </p>
        </>
      ),
      code: 'export.sql:3-11',
      log: log.app(`CSV ~${fmt(csvMB)} MB · gzip ~${fmt(gzMB)} MB · RAM nếu nạp hết ~${dec(naiveGB)} GB`),
    },
    (s) => {
      s.side = {
        title: 'Ước lượng',
        head: ['đại lượng', 'giá trị'],
        rows: [
          [C('Số dòng'), C(fmt(N))],
          [C('File CSV'), C(`~${fmt(csvMB)} MB`)],
          [C('Nén gzip'), C(`~${fmt(gzMB)} MB`)],
          [C('RAM nếu nạp hết'), C(`~${dec(naiveGB)} GB`, 'danger')],
          [C('RAM còn trống / pod'), C(`~${POD_MB - BASE_MB} MB`, 'kernel')],
        ],
        tone: 'kernel',
        hl: 3,
      };
      s.stats.rows = st(`0 / ${mil(N)}`);
    },
  );

  /* ---------- ② Ngây thơ ---------- */
  const memSeries = (upTo: number): Series => {
    const pts: [number, number][] = [[0, BASE_MB]];
    const top = Math.min(upTo, T_OOM);
    pts.push([top, BASE_MB + ((POD_MB - BASE_MB) * top) / T_OOM]);
    if (upTo > T_OOM) pts.push([T_OOM, 0], [8, 0]);
    return { label: 'api-3 (nạp hết)', tone: 'danger', pts };
  };
  const memChart = (upTo: number, extra?: Series): Chart => ({
    title: 'RAM của pod đang xuất (MB)',
    xMax: 8,
    yMax: 1200,
    xUnit: 'giây',
    yTop: '1.200',
    series: extra ? [memSeries(upTo), extra] : [memSeries(upTo)],
    hline: { y: POD_MB, label: 'limit 1 GiB', tone: 'danger' },
  });

  r.step(
    {
      title: 'Code ngây thơ: SELECT tất cả, dựng chuỗi, trả về',
      note: (
        <>
          <p>
            Handler đọc mọi đơn của tenant vào một danh sách, nối thành một chuỗi CSV lớn, rồi trả về. Với 2.000 dòng trên máy dev: chạy trong
            0,1 giây, test xanh. Nó chạy trên <b>primary</b> vì chẳng ai nghĩ tới replica cho một nút bấm.
          </p>
          <p>
            Chú ý: không chỉ code của bạn gom. <b>node-pg</b>, <b>PgJDBC</b> (mặc định, autocommit bật) và <b>Dapper</b> (mặc định buffered) đều
            nhận hết kết quả vào RAM trước khi trả cho bạn. pgx và sqlx thì stream, nhưng <code>CollectRows</code> / <code>fetch_all</code> lại gom.
          </p>
        </>
      ),
      code: 'export:@nQuery,@nBuild,@nSend',
      log: log.app('GET /orders/export-naive → SELECT … WHERE tenant_id = 42'),
    },
    (s) => {
      s.phase = '② Code ngây thơ: nạp hết vào RAM';
      s.side = null;
    },
  );

  r.step(
    {
      title: '10:02:00: request vào api-3, RAM bắt đầu leo',
      note: (
        <>
          <p>
            Admin bấm nút. Load balancer đưa request tới <b>api-3</b>. Postgres bắt đầu gửi dòng về khoảng {fmt(NAIVE_RATE)} dòng/giây, và mỗi
            dòng nằm lại trong heap. Sau 2 giây RAM pod đã tăng thêm khoảng {fmt(((POD_MB - BASE_MB) * 2) / T_OOM)} MB.
          </p>
          <p>Nhìn vào biểu đồ: đường thẳng đi lên, không có điểm dừng. Bộ nhớ dùng tỉ lệ với số dòng: O(N).</p>
        </>
      ),
      code: 'export:@nQuery',
      log: [log.app('10:02:00 api-3 ← GET /orders/export-naive'), log.os('api-3 RSS 280 MB → 545 MB')],
    },
    (s) => {
      ev('10:02:00', 'admin bấm Xuất CSV → api-3', 'app');
      s.admin = 'chờ…';
      s.flow = ['a-lb', 'lb-api', 'api-pg'];
      s.pods[2] = { name: 'api-3', mem: Math.round(BASE_MB + ((POD_MB - BASE_MB) * 2) / T_OOM), st: 'hot' };
      s.pg = { sub: 'CPU 58% · gửi 5 tr dòng', tone: 'kernel' };
      s.chart = memChart(2);
      s.stats.mem = st(`${fmt(s.pods[2].mem)} MB`, 'kernel');
      s.stats.rows = st(`0 / ${mil(N)}`);
      s.stats.db = st(fmt(2 * NAIVE_RATE), 'kernel');
      s.side = {
        title: 'Grafana: api-3',
        head: ['metric', 'giá trị'],
        rows: [
          [C('memory_working_set'), C('545 MB', 'kernel')],
          [C('GC time / s'), C('40 ms')],
          [C('p99 latency'), C('85 ms')],
          [C('5xx / s'), C('0')],
        ],
        tone: 'muted',
      };
    },
  );

  r.step(
    {
      title: '10:02:04: GC chạy không nghỉ, cả pod chậm theo',
      note: (
        <>
          <p>
            Heap gần chạm trần. Garbage collector (V8, JVM, .NET) chạy liên tục để tìm chỗ trống nhưng chẳng dọn được gì, vì mọi object vẫn đang
            được tham chiếu. CPU của pod lên 100%.
          </p>
          <p>
            Hậu quả lan sang người khác: api-3 vẫn đang nhận khoảng 200 request/giây của các khách hàng khác. p99 của pod này nhảy từ 85 ms lên{' '}
            <b>2,1 s</b>. Request xếp hàng trong pod ngày càng nhiều.
          </p>
        </>
      ),
      code: 'export:@nQuery,@nBuild',
      log: [log.warn('10:02:04 api-3 GC 780 ms/s · CPU 100%'), log.warn('api-3 p99 85 ms → 2,1 s')],
    },
    (s) => {
      ev('10:02:04', 'api-3: GC liên tục, CPU 100%', 'kernel');
      s.pods[2].mem = Math.round(BASE_MB + ((POD_MB - BASE_MB) * 4.5) / T_OOM);
      s.chart = memChart(4.5);
      s.stats.mem = st(`${fmt(s.pods[2].mem)} MB`, 'danger');
      s.stats.db = st(fmt(4.5 * NAIVE_RATE), 'kernel');
      s.side!.rows = [
        [C('memory_working_set'), C(`${fmt(s.pods[2].mem)} MB`, 'danger')],
        [C('GC time / s'), C('780 ms', 'danger')],
        [C('p99 latency'), C('2,1 s', 'danger')],
        [C('5xx / s'), C('0')],
      ];
    },
  );

  r.step(
    {
      title: `10:02:06: api-3 bị OOMKilled (exit 137)`,
      note: (
        <>
          <p>
            Ở khoảng {fmt(OOM_ROWS)} dòng (mới {Math.round((OOM_ROWS / N) * 100)}% công việc), RAM chạm 1 GiB. Kernel cgroup giết process ngay
            lập tức: <code>OOMKilled</code>, exit code 137. Không có exception, không có log ứng dụng, không có <code>finally</code>.
          </p>
          <p>
            Cùng lúc đó khoảng <b>150 request</b> của khách hàng khác đang nằm trong api-3 bị cắt ngang: load balancer trả <b>502</b>. Kubernetes
            khởi động lại pod (khoảng 20 giây), 5 pod còn lại gánh thêm tải. Admin nhận một trang lỗi.
          </p>
        </>
      ),
      log: [log.warn('10:02:06 api-3 OOMKilled (exit 137)'), log.warn('150 request đang xử lý → 502 Bad Gateway')],
    },
    (s) => {
      ev('10:02:06', 'api-3 OOMKilled · 150 request 502', 'danger');
      s.pods[2] = { name: 'api-3', mem: 0, st: 'dead' };
      s.admin = 'lỗi 502';
      s.flow = [];
      s.pg = { sub: 'CPU 35%', tone: 'kernel' };
      s.chart = memChart(8);
      s.stats.mem = st('1.024 MB → OOM', 'danger');
      s.stats.err = st('150', 'danger');
      s.stats.rows = st(`0 / ${mil(N)}`, 'danger');
      s.side!.rows = [
        [C('memory_working_set'), C('— (pod chết)', 'danger')],
        [C('restarts_total'), C('+1 (OOMKilled)', 'danger')],
        [C('p99 latency (cụm)'), C('640 ms', 'danger')],
        [C('5xx / s'), C('150', 'danger')],
      ];
    },
  );

  r.step(
    {
      title: '10:02:30: admin bấm lại, api-5 chết tiếp',
      note: (
        <>
          <p>
            Người dùng thấy lỗi thì làm điều tự nhiên nhất: <b>bấm lại</b>. Request mới rơi vào api-5, và lặp lại đúng kịch bản: RAM leo, GC, OOM,
            thêm khoảng 150 request lỗi. Trong lúc đó api-3 vẫn đang khởi động lại, cụm chỉ còn 4 pod khoẻ, p99 toàn hệ thống tăng vọt.
          </p>
          <p>
            <b>Một người dùng, một nút bấm, hai pod chết.</b> Nếu vài tenant cùng xuất cuối tháng, cả cụm có thể rơi vào vòng chết-khởi động lại.
            Đây là lý do một tính năng "phụ" như xuất file có thể gây sự cố toàn hệ thống.
          </p>
        </>
      ),
      log: [log.warn('10:02:30 api-5 ← GET /orders/export-naive (retry)'), log.warn('10:02:36 api-5 OOMKilled · +150 request 502')],
    },
    (s) => {
      ev('10:02:30', 'admin bấm lại → api-5', 'app');
      ev('10:02:36', 'api-5 OOMKilled · +150 request 502', 'danger');
      s.pods[2] = { name: 'api-3', mem: BASE_MB, st: 'boot' };
      s.pods[4] = { name: 'api-5', mem: 0, st: 'dead' };
      s.admin = 'lỗi lần 2';
      s.stats.err = st('300', 'danger');
      s.stats.extra = st('4/6 pod sống', 'danger');
      s.side!.rows = [
        [C('pod sẵn sàng'), C('4 / 6', 'danger')],
        [C('restarts_total'), C('+2 (OOMKilled)', 'danger')],
        [C('p99 latency (cụm)'), C('1,4 s', 'danger')],
        [C('5xx trong 1 phút'), C('300', 'danger')],
      ];
    },
  );

  r.step(
    {
      title: 'Gốc rễ: bộ nhớ tỉ lệ với số dòng, và việc dài nằm trong request',
      note: (
        <>
          <p>Có hai lỗi chồng lên nhau, và ta sẽ sửa từng cái:</p>
          <ul>
            <li>
              <b>RAM O(N)</b>: phải chuyển sang O(1), tức là đọc một ít, ghi ra, quên đi, đọc tiếp (streaming). Có ba cách đọc theo lô: OFFSET,
              keyset, cursor. Không phải cách nào cũng tốt.
            </li>
            <li>
              <b>Việc dài trong request HTTP</b>: cột mốc là vài giây. Việc chạy hàng phút nên thành job nền, có tiến độ và link tải.
            </li>
          </ul>
          <p>
            Bạn đang xem: <b>{METHOD_NAME[method]}</b>, {mode === 'async' ? 'chạy bằng job nền' : 'stream đồng bộ trong request'}, đọc từ{' '}
            <b>{src}</b>. Đổi ở tab Thử nghiệm để xem các nhánh khác.
          </p>
        </>
      ),
      log: log.app('cần: RAM O(1) + việc dài ra khỏi request'),
    },
    (s) => {
      s.pods = basePods();
      s.admin = 'tenant 42';
      s.stats.extra = st('6/6 pod sống', 'ok');
    },
  );

  /* ---------- ③ Đọc theo lô ---------- */
  const batchChart = (show: Method[], dot?: number): Chart => {
    const mk = (m: Method): Series => ({
      label: m === 'offset' ? 'OFFSET' : m === 'keyset' ? 'keyset' : 'cursor',
      tone: m === 'offset' ? 'danger' : m === 'keyset' ? 'ok' : 'net',
      pts: [
        [0, batchMs(m, 0)],
        [M, batchMs(m, nb - 1)],
      ],
      dashed: m !== method,
    });
    return {
      title: 'Thời gian mỗi lô 10.000 dòng (ms)',
      xMax: M,
      yMax: Math.ceil(lastOffMs / 500) * 500,
      xUnit: 'triệu dòng đã đọc',
      yTop: fmt(Math.ceil(lastOffMs / 500) * 500),
      series: show.map(mk),
      dot: dot !== undefined ? { x: dot, y: batchMs(method, Math.min(nb - 1, Math.round((dot * 1e6) / B))), tone: method === 'offset' ? 'danger' : 'ok' } : undefined,
    };
  };
  const reset3 = (s: S) => {
    s.phase = `③ Đọc theo lô: ${METHOD_NAME[method]}`;
    s.tl = [];
    s.flow = [replica ? 'api-rep' : 'api-pg'];
    s.stats = { rows: st(`0 / ${mil(N)}`), mem: st(`${BASE_MB} MB`), time: st('–'), db: st('0'), err: st('0', 'ok'), extra: st('6/6 pod sống', 'ok') };
  };

  if (method === 'offset') {
    r.step(
      {
        title: 'Vá lần 1: chia lô bằng LIMIT 10.000 OFFSET k',
        note: (
          <>
            <p>
              Cách vá đầu tiên ai cũng nghĩ tới: lấy 10.000 dòng một lần, ghi ra, rồi <code>OFFSET</code> thêm 10.000. RAM giờ chỉ giữ một lô:
              khoảng <b>{streamMB} MB</b> thay vì vài GB. Không còn OOM.
            </p>
            <p>
              Lô đầu tiên mất {batchMs('offset', 0)} ms. Mọi thứ trông ổn. Nhưng hãy xem lô thứ 100, lô thứ {fmt(nb)}…
            </p>
          </>
        ),
        code: 'export:@offQuery',
        log: log.ok(`lô 1: ${batchMs('offset', 0)} ms · RAM pod ${BASE_MB + streamMB} MB`),
      },
      (s) => {
        reset3(s);
        ev('10:30:00', 'xuất theo lô OFFSET, 10.000 dòng/lô', 'app');
        s.chart = memChart(8, { label: 'theo lô', tone: 'ok', pts: [[0, BASE_MB], [0.5, BASE_MB + streamMB], [8, BASE_MB + streamMB]] });
        s.pods[1] = { name: 'api-2', mem: BASE_MB + streamMB, st: 'hot' };
        s.stats.mem = st(`${BASE_MB + streamMB} MB`, 'ok');
        s.stats.rows = st(`10.000 / ${mil(N)}`, 'app');
        s.stats.db = st('10.000');
        s.side = {
          title: 'EXPLAIN lô đầu (OFFSET 0)',
          head: ['node', 'rows'],
          rows: [
            [C('Limit'), C('10.000')],
            [C('→ Index Scan orders_tenant_id'), C('10.000')],
            [C('Execution Time'), C(`${batchMs('offset', 0)} ms`, 'ok')],
          ],
          tone: 'kernel',
        };
      },
    );
    r.step(
      {
        title: `Lô sau chậm hơn lô trước: lô cuối mất ${dec(lastOffMs / 1000)} s`,
        note: (
          <>
            <p>
              <code>OFFSET 4.990.000</code> không có nghĩa là "nhảy tới dòng 4.990.000". Postgres phải <b>đi qua</b> 4.990.000 dòng theo index,
              đọc từng dòng, rồi vứt đi, mới tới 10.000 dòng cần lấy. Lô thứ k tốn công tỉ lệ với k.
            </p>
            <p>
              Biểu đồ: thời gian mỗi lô tăng tuyến tính, từ {batchMs('offset', 0)} ms tới <b>{fmt(lastOffMs)} ms</b>. Đây là cùng bệnh với
              "trang 50.000 của danh sách chậm" trong bài phân trang sâu.
            </p>
          </>
        ),
        code: 'export.sql:16-18',
        log: log.warn(`lô ${fmt(nb)}: OFFSET ${fmt(N - B)} → ${fmt(lastOffMs)} ms`),
      },
      (s) => {
        ev(clock(T10_30, T / 2), `lô ${fmt(nb / 2)}: ${fmt(batchMs('offset', nb / 2))} ms`, 'kernel');
        ev(clock(T10_30, T - 2), `lô ${fmt(nb)}: ${fmt(lastOffMs)} ms`, 'danger');
        s.chart = batchChart(['offset'], M);
        s.side = {
          title: `EXPLAIN lô cuối (OFFSET ${fmt(N - B)})`,
          head: ['node', 'rows'],
          rows: [
            [C('Limit'), C('10.000')],
            [C('→ Index Scan orders_tenant_id'), C(fmt(N), 'danger')],
            [C('Execution Time'), C(`${fmt(lastOffMs)} ms`, 'danger')],
          ],
          tone: 'danger',
        };
        s.stats.db = st(big(dbRows('offset', N)), 'danger');
      },
    );
    r.step(
      {
        title: `Tổng: ${dur(T)} và ${dec(dbRows('offset', N) / 1e9, 2)} tỉ dòng phải đọc`,
        note: (
          <>
            <p>
              Cộng lại: {fmt(nb)} lô, lô k đọc k × 10.000 dòng, tổng khoảng <b>{fmt(dbRows('offset', N))} dòng</b> phải đi qua, gấp{' '}
              {fmt(dbRows('offset', N) / N)} lần số dòng thật sự cần. Thời gian là <b>{dur(T)}</b>.
            </p>
            <p>
              Và nó tăng theo <b>bình phương</b>: gấp đôi số dòng thì gấp bốn thời gian. Thử kéo "Số dòng" lên 10 triệu: {dur(timeOf('offset', 1e7))}
              . Trong suốt thời gian đó {src} phải quét liên tục, đẩy dữ liệu nóng của các truy vấn khác ra khỏi cache.
            </p>
          </>
        ),
        log: log.warn(`${fmt(nb)} lô · ${fmt(dbRows('offset', N))} dòng đọc · ${dur(T)}`),
      },
      (s) => {
        s.stats.time = st(dur(T), 'danger');
        s.stats.rows = st(`${mil(N)} / ${mil(N)}`, 'app');
        (replica ? s.rep : s.pg).sub = 'CPU 85% · quét liên tục';
        (replica ? s.rep : s.pg).tone = 'danger';
      },
    );
    r.step(
      {
        title: 'Lỗi thầm lặng: dòng mới chen vào làm lệch OFFSET',
        note: (
          <>
            <p>
              Trong {dur(T)}, tenant vẫn bán hàng. Mỗi đơn mới có id lớn nhất nên nằm cuối danh sách: may mắn, không làm lệch. Nhưng nếu một đơn
              cũ bị <b>xoá</b> (huỷ, gộp đơn) ở phần đã xuất, mọi dòng phía sau dịch lên một vị trí, và lô tiếp theo <b>bỏ sót</b> một dòng. Nếu
              sắp xếp theo cột khác id (ví dụ <code>created_at DESC</code>), dòng mới chen vào đầu và lô sau <b>lặp lại</b> dòng đã xuất.
            </p>
            <p>OFFSET đếm vị trí, không nhớ "mình đã tới đâu". Đó chính là thứ keyset làm.</p>
          </>
        ),
        code: 'export:@offQuery',
        log: log.warn('đơn #81.234.000 bị xoá giữa chừng → lô sau bỏ sót 1 dòng'),
      },
      (s) => {
        ev(clock(T10_30, T / 3), 'đơn cũ bị xoá → lô sau bỏ sót 1 dòng', 'danger');
      },
    );
  } else {
    r.step(
      {
        title: 'Cách hay gặp trước: chia lô bằng OFFSET (và vì sao không dùng)',
        note: (
          <>
            <p>
              Cách vá đầu tiên ai cũng nghĩ tới: <code>LIMIT 10000 OFFSET k</code>. RAM ổn, nhưng <code>OFFSET 4.990.000</code> buộc Postgres đi
              qua 4.990.000 dòng rồi vứt đi. Lô thứ k chậm tỉ lệ với k, lô cuối mất <b>{fmt(lastOffMs)} ms</b>, tổng {dur(timeOf('offset', N))}{' '}
              và {fmt(dbRows('offset', N))} dòng phải đọc. Thời gian tăng theo bình phương số dòng.
            </p>
            <p>
              Đường đứt đỏ trên biểu đồ là OFFSET. Chọn "Lô OFFSET" ở tab Thử nghiệm để xem kỹ, kể cả lỗi bỏ sót dòng khi dữ liệu thay đổi giữa
              chừng.
            </p>
          </>
        ),
        code: 'export.sql:16-18',
        log: log.warn(`OFFSET: lô cuối ${fmt(lastOffMs)} ms · tổng ${dur(timeOf('offset', N))}`),
      },
      (s) => {
        reset3(s);
        s.chart = batchChart(['offset']);
        s.side = {
          title: `EXPLAIN lô cuối (OFFSET ${fmt(N - B)})`,
          head: ['node', 'rows'],
          rows: [
            [C('Limit'), C('10.000')],
            [C('→ Index Scan orders_tenant_id'), C(fmt(N), 'danger')],
            [C('Execution Time'), C(`${fmt(lastOffMs)} ms`, 'danger')],
          ],
          tone: 'danger',
        };
      },
    );
    if (method === 'keyset') {
      r.step(
        {
          title: 'Keyset: nhớ id cuối, lô nào cũng 13 ms',
          note: (
            <>
              <p>
                Thay vì "bỏ qua k dòng", ta nói "<b>lấy tiếp sau id cuối</b>": <code>WHERE tenant_id = 42 AND id &gt; $last ORDER BY id LIMIT 10000</code>.
                Với index <code>(tenant_id, id)</code>, Postgres nhảy thẳng tới vị trí <code>$last</code> trong B-tree (vài trang) rồi đọc đúng
                10.000 dòng. Lô đầu hay lô cuối đều khoảng <b>13 ms</b>.
              </p>
              <p>
                Tổng {fmt(nb)} lô × 13 ms ≈ {dec((nb * 13) / 1000)} s cho phần đọc. Phần còn lại là encode CSV + gzip:{' '}
                <b>{dur(T)}</b> cho {mil(N)} dòng. Tuyến tính: gấp đôi dòng, gấp đôi thời gian.
              </p>
            </>
          ),
          code: 'export:@ksQuery,@ksLoop',
          log: log.ok(`keyset: ${fmt(nb)} lô × 13 ms · tổng ${dur(T)}`),
        },
        (s) => {
          ev('10:30:00', 'xuất bằng keyset, 10.000 dòng/lô', 'app');
          s.chart = batchChart(['offset', 'keyset'], M / 2);
          s.side = {
            title: 'EXPLAIN một lô bất kỳ',
            head: ['node', 'rows'],
            rows: [
              [C('Limit'), C('10.000')],
              [C('→ Index Scan orders_tenant_id'), C('10.000', 'ok')],
              [C('  Index Cond: id > 81234567'), C('')],
              [C('Execution Time'), C('13 ms', 'ok')],
            ],
            tone: 'ok',
          };
          s.stats.db = st(fmt(N), 'ok');
          s.stats.time = st(dur(T), 'ok');
        },
      );
    } else {
      r.step(
        {
          title: 'Cursor phía server: một câu SELECT, lấy dần từng 10.000 dòng',
          note: (
            <>
              <p>
                Cursor chạy <b>một</b> câu SELECT duy nhất. Postgres giữ vị trí đọc ở phía server; client gọi <code>FETCH 10000</code> mỗi lần
                cần thêm. Không có chuyện đọc lại từ đầu, mỗi lần lấy chỉ khoảng <b>6 ms</b>.
              </p>
              <p>
                Mỗi driver bật nó một kiểu: pg-query-stream (Node), PgJDBC cần <code>autocommit=false</code> <b>và</b>{' '}
                <code>fetchSize</code>, pgx và Npgsql vốn đọc dần (TCP tự hãm khi bạn đọc chậm), sqlx dùng <code>.fetch()</code>. Tổng{' '}
                <b>{dur(T)}</b>.
              </p>
            </>
          ),
          code: 'export:@curTx,@curFetch',
          log: log.ok(`cursor: FETCH 10000 × ${fmt(nb)} · tổng ${dur(T)}`),
        },
        (s) => {
          ev('10:30:00', 'xuất bằng cursor, FETCH 10.000', 'app');
          s.chart = batchChart(['offset', 'cursor'], M / 2);
          s.side = {
            title: 'pg_stat_activity (replica)',
            head: ['pid', 'trạng thái', 'đã chạy'],
            rows: [[C('48213'), C('active · FETCH 10000', 'net'), C('12 s')]],
            tone: 'net',
          };
          s.stats.db = st(fmt(N), 'ok');
          s.stats.time = st(dur(T), 'ok');
        },
      );
    }
    r.step(
      {
        title: `Stream ra ngoài: RAM đứng yên ở ~${BASE_MB + streamMB} MB`,
        note: (
          <>
            <p>
              Đọc theo lô chỉ là một nửa. Nửa còn lại: <b>ghi ra ngay</b> và <b>flush</b> sau mỗi lô, không dựng chuỗi CSV lớn. Writer CSV ghi
              thẳng vào response (hoặc vào upload S3). Khi phía nhận chậm, buffer đầy, lời gọi ghi phải chờ, và vòng lặp đọc cũng dừng theo. Đó
              là <b>backpressure</b>: tốc độ đọc DB tự khớp với tốc độ phía nhận.
            </p>
            <p>
              RAM giờ là O(1): một lô (khoảng 11 MB object) cộng vài buffer. Xuất 1 triệu hay 10 triệu dòng đều tốn khoảng {streamMB} MB thêm.
            </p>
          </>
        ),
        code: method === 'keyset' ? 'export:@ksWrite' : 'export:@curFetch,@ksWrite',
        log: log.ok(`RAM pod ${BASE_MB + streamMB} MB, không phụ thuộc số dòng`),
      },
      (s) => {
        s.chart = memChart(8, { label: 'stream theo lô', tone: 'ok', pts: [[0, BASE_MB], [0.5, BASE_MB + streamMB], [8, BASE_MB + streamMB]] });
        s.pods[1] = { name: 'api-2', mem: BASE_MB + streamMB, st: 'hot' };
        s.stats.mem = st(`${BASE_MB + streamMB} MB`, 'ok');
      },
    );
    r.step(
      method === 'keyset'
        ? {
            title: 'Cái giá của keyset: không có một snapshot chung',
            note: (
              <>
                <p>
                  Mỗi lô là một câu query riêng, một transaction ngắn riêng. Ưu điểm: không giữ kết nối hay snapshot lâu, xuất xong lô nào trả
                  kết nối lô đó, và <b>tiếp tục được</b> từ <code>last_id</code> nếu bị ngắt.
                </p>
                <p>
                  Nhược điểm: các lô nhìn dữ liệu ở các thời điểm khác nhau. Đơn #1 xuất lúc 10:30:00, đơn #4.000.000 xuất lúc 10:30:30 với trạng
                  thái mới hơn. Đơn mới tạo trong lúc xuất có thể lọt vào cuối file. Ta chặn trên bằng{' '}
                  <code>id &lt;= max(id) lúc bắt đầu</code> để file có ranh giới rõ. Với file đối soát, thường chấp nhận được; cần ảnh chụp chính
                  xác thì dùng cursor trong REPEATABLE READ.
                </p>
              </>
            ),
            code: 'export.sql:20-24',
            log: log.app('id <= 99000000: đơn tạo sau 10:30:00 không vào file'),
          }
        : {
            title: 'Cái giá của cursor: giữ 1 kết nối và 1 snapshot suốt lượt xuất',
            note: (
              <>
                <p>
                  Ưu điểm lớn: cả file là <b>một snapshot</b> (REPEATABLE READ), đúng tuyệt đối tại một thời điểm. Nhược điểm: transaction mở
                  suốt {dur(T)} (lâu hơn nhiều nếu phía nhận chậm), giữ <b>một kết nối</b> khỏi pool, và giữ <b>xmin</b>: VACUUM không được dọn
                  các phiên bản dòng cũ mà snapshot này có thể còn cần.
                </p>
                <p>
                  Bị ngắt giữa chừng thì cursor mất, phải làm lại từ đầu (không có "tiếp từ dòng X" như keyset). Phần sau sẽ cho thấy giữ query
                  dài trên replica nguy hiểm thế nào.
                </p>
              </>
            ),
            code: 'export.sql:26-31',
            log: log.app(`transaction mở ${dur(T)} · 1 kết nối bị giữ`),
          },
      (s) => {
        s.stats.extra = method === 'cursor' ? st('1 conn giữ suốt', 'kernel') : st('conn trả sau mỗi lô', 'ok');
      },
    );
  }

  /* ---------- ④ Chạy ở đâu ---------- */
  r.step(
    {
      title: replica ? 'Đọc từ replica: tách tải xuất khỏi primary' : 'Đọc từ primary: xuất tranh tài nguyên với checkout',
      note: replica ? (
        <>
          <p>
            Việc xuất chỉ đọc, nên trỏ nó sang <b>replica</b> (một DSN riêng, user chỉ có quyền đọc). Primary tiếp tục phục vụ ghi và đọc nóng
            như cũ, cache của primary không bị quét bẩn.
          </p>
          <p>
            Replica trễ sau primary khoảng <b>0,3 s</b> (replication lag). Với file xuất, trễ vài giây là chấp nhận được. Nhưng đừng đọc từ
            replica ngay sau khi ghi ("tạo đơn rồi xuất ngay") mà không tính tới lag. Và theo dõi lag: replica quá tải thì lag tăng, ảnh hưởng mọi
            tính năng đọc từ nó.
          </p>
        </>
      ) : (
        <>
          <p>
            Không có replica (hoặc quên trỏ sang): việc xuất chạy trên <b>primary</b>.{' '}
            {method === 'offset'
              ? `OFFSET quét ${fmt(dbRows('offset', N))} dòng, đẩy dữ liệu nóng ra khỏi shared_buffers. p99 của checkout tăng từ 40 ms lên 180 ms trong suốt ${dur(T)}.`
              : `CPU primary tăng thêm khoảng 15% trong ${dur(T)}; p99 checkout tăng nhẹ từ 40 ms lên 55 ms.`}
          </p>
          <p>
            {method === 'cursor'
              ? 'Tệ hơn với cursor: transaction mở lâu trên primary giữ xmin horizon của CẢ database. Autovacuum không dọn được dòng chết ở mọi bảng có update nhiều trong suốt thời gian đó: bảng phình (bloat), index phình.'
              : 'Bật "Đọc từ replica" để xem việc xuất tách khỏi primary, và vấn đề riêng của query dài trên replica.'}
          </p>
        </>
      ),
      code: replica ? 'export.sql:53-57' : 'export.sql:59-62',
      log: replica ? log.ok('export → replica · lag 0,3 s · primary không đổi') : log.warn(`export → primary · CPU +${method === 'offset' ? 50 : 15}%`),
    },
    (s) => {
      s.phase = `④ Chạy ở đâu: ${src}`;
      s.flow = [replica ? 'api-rep' : 'api-pg'];
      if (replica) {
        s.rep = { sub: 'lag 0,3 s · đang xuất', tone: 'kernel' };
        s.pg = { sub: 'CPU 35% · không đổi', tone: 'ok' };
      } else {
        s.pg = { sub: method === 'offset' ? 'CPU 85% · cache bẩn' : 'CPU 50% · đang xuất', tone: method === 'offset' ? 'danger' : 'kernel' };
        s.rep = { sub: '(không dùng)', tone: 'muted' };
      }
      s.side = replica
        ? {
            title: 'Replica',
            head: ['thông số', 'giá trị'],
            rows: [
              [C('replay lag'), C('0,3 s', 'ok')],
              [C('max_standby_streaming_delay'), C('30s')],
              [C('hot_standby_feedback'), C('off')],
              [C('confl_snapshot'), C('0')],
            ],
            tone: 'kernel',
          }
        : {
            title: 'Primary',
            head: ['thông số', 'giá trị'],
            rows: [
              [C('CPU'), C(method === 'offset' ? '85%' : '50%', method === 'offset' ? 'danger' : 'kernel')],
              [C('p99 checkout'), C(method === 'offset' ? '180 ms' : '55 ms', method === 'offset' ? 'danger' : 'kernel')],
              [C('xmin giữ bởi export'), C(method === 'cursor' ? dur(T) : 'không', method === 'cursor' ? 'danger' : 'ok')],
            ],
            tone: method === 'offset' ? 'danger' : 'kernel',
          };
    },
  );

  r.step(
    {
      title: conflict
        ? `Giây ${tConflict}: replica huỷ query, export hỏng ở ${Math.round((rowsAt(method, N, tConflict) / N) * 100)}%`
        : replica
          ? method === 'cursor'
            ? 'Query dài trên replica: lần này kịp xong'
            : 'Query ngắn trên replica: không xung đột'
          : 'Đọc primary: khi nào chấp nhận được',
      note: conflict ? (
        <>
          <p>
            Replica liên tục áp WAL từ primary. Ở giây {CONFLICT_AT}, primary VACUUM bảng orders (đơn vừa đổi trạng thái), xoá các phiên bản dòng
            cũ. Nhưng snapshot của cursor trên replica <b>vẫn cần</b> chúng. Replica phải chọn: dừng áp WAL để chờ query, hay huỷ query.
          </p>
          <p>
            Nó chờ tối đa <code>max_standby_streaming_delay = 30s</code>, rồi huỷ:{' '}
            <code>ERROR: canceling statement due to conflict with recovery</code>. Export đã chạy {tConflict} s, {fmt(rowsAt(method, N, tConflict))}{' '}
            dòng, mất trắng. Cách chữa: <code>hot_standby_feedback = on</code> (primary giữ dòng cũ, đổi lại bloat), tăng delay (lag tăng cho mọi
            người), một replica riêng cho analytics, hoặc chuyển sang keyset: mỗi query 13 ms, không bao giờ chạm ngưỡng.
          </p>
        </>
      ) : replica ? (
        method === 'cursor' ? (
          <>
            <p>
              Cursor chạy {dur(T)}, dưới ngưỡng xung đột (khoảng {tConflict} s trong mô phỏng: vacuum ở giây {CONFLICT_AT} + chờ 30 s). Lần này
              thoát. Nhưng chỉ cần tenant lớn hơn, hoặc phía nhận chậm (stream đồng bộ qua mạng yếu), query sẽ vượt ngưỡng và bị replica huỷ với{' '}
              <code>canceling statement due to conflict with recovery</code>.
            </p>
            <p>Kéo "Số dòng" lên 10 triệu để thấy cursor bị huỷ giữa chừng.</p>
          </>
        ) : (
          <>
            <p>
              Một query dài trên replica có thể xung đột với WAL replay: primary VACUUM xoá phiên bản dòng cũ mà query còn cần, replica chờ tối
              đa <code>max_standby_streaming_delay</code> (30 s) rồi <b>huỷ query</b>.
            </p>
            <p>
              {method === 'keyset'
                ? 'Keyset tránh hẳn chuyện này: mỗi lô là một query 13 ms, snapshot sống 13 ms. Không bao giờ chạm ngưỡng 30 s. pg_stat_database_conflicts đứng yên.'
                : `OFFSET: mỗi lô là một query riêng, lô cuối ${dec(lastOffMs / 1000)} s, vẫn dưới 30 s nên không bị huỷ. Nhưng CPU replica 85% trong ${dur(T)} làm replica áp WAL chậm, lag của mọi tính năng đọc replica tăng.`}
            </p>
          </>
        )
      ) : (
        <>
          <p>
            Đọc primary chấp nhận được khi tenant nhỏ và việc xuất ngắn. Với vài triệu dòng, việc xuất nên có <b>nơi chạy riêng</b>: replica,
            hoặc replica riêng cho báo cáo. Luôn đặt <code>statement_timeout</code> cho user xuất để một query lạc không chạy mãi.
          </p>
          <p>Bật "Đọc từ replica" để xem tác động lên primary biến mất, và cái bẫy xung đột trên replica với query dài.</p>
        </>
      ),
      code: replica ? 'export.sql:53-57' : 'export.sql:59-62',
      log: conflict
        ? log.warn(`${clock(T10_30, tConflict)} ERROR: canceling statement due to conflict with recovery`)
        : replica
          ? log.ok('pg_stat_database_conflicts: confl_snapshot = 0')
          : log.app('SET statement_timeout = 15min cho role exporter'),
    },
    (s) => {
      if (conflict) {
        ev(clock(T10_30, CONFLICT_AT), 'primary VACUUM orders → WAL', 'kernel');
        ev(clock(T10_30, tConflict), 'replica huỷ query (conflict)', 'danger');
        s.rep = { sub: 'huỷ query · conflict', tone: 'danger' };
        s.side = {
          title: 'Replica',
          head: ['thông số', 'giá trị'],
          rows: [
            [C('replay đã chờ'), C('30 s', 'danger')],
            [C('max_standby_streaming_delay'), C('30s')],
            [C('hot_standby_feedback'), C('off')],
            [C('confl_snapshot'), C('+1', 'danger')],
          ],
          tone: 'danger',
          hl: 3,
        };
        s.stats.rows = st(`${mil(rowsAt(method, N, tConflict))} rồi hỏng`, 'danger');
        s.stats.err = st('1 export hỏng', 'danger');
      }
    },
  );

  /* ---------- ⑤ Đồng bộ hay job nền ---------- */
  const progressChart = (until: number, mark?: { x: number; label: string; tone: Tone }): Chart => {
    const xMax = Math.max(10, Math.ceil(Math.min(T, mark ? Math.max(mark.x * 1.25, until) : T) / 10) * 10);
    const pts: [number, number][] = [];
    const end = Math.min(until, T);
    for (let i = 0; i <= 24; i++) {
      const t = (end * i) / 24;
      pts.push([t, rowsAt(method, N, t) / 1e6]);
    }
    return {
      title: 'Dòng đã xuất (triệu) theo thời gian',
      xMax,
      yMax: M,
      xUnit: 'giây',
      yTop: String(M),
      series: [{ label: METHOD_NAME[method], tone: method === 'offset' ? 'danger' : method === 'keyset' ? 'ok' : 'net', pts }],
      vline: mark,
      dot: { x: end, y: rowsAt(method, N, end) / 1e6, tone: 'app' },
    };
  };
  const effT = conflict ? tConflict : T;

  if (mode === 'sync') {
    r.step(
      {
        title: 'Stream đồng bộ: trình duyệt tải ngay khi bấm',
        note: (
          <>
            <p>
              Handler gửi <code>200 OK</code>, <code>Content-Disposition: attachment</code>, rồi ghi từng lô vào body (chunked). Trình duyệt hiện
              thanh tải xuống ngay giây đầu. Đơn giản, không cần hàng đợi hay S3.
            </p>
            <p>
              Nhưng request này sống <b>{dur(effT)}</b>. Ingress (Envoy) có <code>route timeout 60s</code> cho toàn bộ response, để bảo vệ hệ thống
              khỏi request treo.{' '}
              {syncCut ? 'Và việc xuất này dài hơn 60 giây.' : 'Lần này vừa kịp. Tháng sau tenant lớn hơn thì sao?'}
            </p>
          </>
        ),
        code: 'export:@syncHead,@ksWrite',
        log: log.app('HTTP/1.1 200 OK · Transfer-Encoding: chunked · attachment'),
      },
      (s) => {
        s.phase = '⑤ Giao file: stream đồng bộ';
        s.tl = [];
        ev('10:30:00', '200 OK, bắt đầu gửi chunk', 'app');
        s.flow = ['a-lb', 'lb-api', replica ? 'api-rep' : 'api-pg'];
        s.admin = 'đang tải…';
        s.chart = progressChart(Math.min(effT, GW_TIMEOUT) / 2, syncCut ? { x: GW_TIMEOUT, label: 'cắt 60 s', tone: 'danger' } : undefined);
        s.stats.rows = st(`${mil(rowsAt(method, N, Math.min(effT, GW_TIMEOUT) / 2))} / ${mil(N)}`, 'app');
        s.side = {
          title: 'Pool kết nối api-2 (replica)',
          head: ['đang dùng', 'tối đa', 'chờ'],
          rows: [[C(method === 'cursor' ? '6 (1 giữ suốt)' : '5', 'kernel'), C('20'), C('0')]],
          tone: 'kernel',
        };
      },
    );
    r.step(
      {
        title: syncCut
          ? `Giây 60: ingress cắt, file cụt mà vẫn là 200`
          : conflict
            ? `Giây ${tConflict}: query bị huỷ, file cụt mà vẫn là 200`
            : `Xong sau ${dur(T)}: chạy được, nhưng mong manh`,
        note:
          syncCut || conflict ? (
            <>
              <p>
                {syncCut
                  ? `Ở giây 60, ingress đóng kết nối. Mới được ${fmt(rowsAt(method, N, Math.min(GW_TIMEOUT, effT)))} dòng.`
                  : `Ở giây ${tConflict}, replica huỷ query. Mới được ${fmt(rowsAt(method, N, tConflict))} dòng.`}{' '}
                Nguy hiểm nhất: status <b>200 đã gửi từ giây đầu</b>, không đổi được nữa. Nếu server kết thúc response "êm" (đóng chunk cuối),
                trình duyệt báo tải thành công, và người dùng có một file CSV <b>thiếu dòng mà trông hoàn toàn hợp lệ</b>.
              </p>
              <p>
                Tối thiểu phải <b>cắt kết nối</b> khi lỗi (abort, không gửi chunk kết thúc) để trình duyệt báo "Failed - Network error". Tốt hơn:
                không làm việc dài trong request.
              </p>
            </>
          ) : (
            <>
              <p>
                {mil(N)} dòng xong trong {dur(T)}, dưới 60 s. Nhưng kết quả phụ thuộc vào thứ bạn không kiểm soát: mạng của người dùng (tải chậm
                thì backpressure kéo dài request), deploy giữa chừng (pod bị SIGTERM, grace period 30 s, mất file), người dùng đóng tab (công
                sức đổ sông).
              </p>
              <p>Nếu có lỗi giữa chừng, status 200 đã gửi rồi: phải cắt kết nối để trình duyệt biết file hỏng, đừng kết thúc response "êm".</p>
            </>
          ),
        code: 'export:@syncAbort',
        log:
          syncCut || conflict
            ? log.warn(`${syncCut ? 'ingress: upstream timeout 60s' : 'conflict with recovery'} · file cụt ${fmt(rowsAt(method, N, Math.min(GW_TIMEOUT, effT)))} dòng`)
            : log.ok(`200 OK · ${fmt(N)} dòng · ${dur(T)}`),
      },
      (s) => {
        const stop = syncCut ? Math.min(GW_TIMEOUT, effT) : effT;
        if (syncCut) ev(clock(T10_30, GW_TIMEOUT), 'ingress: route timeout 60 s → cắt', 'danger');
        else if (conflict) ev(clock(T10_30, tConflict), 'replica huỷ query → cắt', 'danger');
        else ev(clock(T10_30, T), `xong ${fmt(N)} dòng`, 'ok');
        s.admin = syncCut || conflict ? 'file cụt!' : 'đã tải';
        s.flow = [];
        s.chart = progressChart(stop, syncCut ? { x: GW_TIMEOUT, label: 'cắt 60 s', tone: 'danger' } : conflict ? { x: tConflict, label: 'huỷ', tone: 'danger' } : undefined);
        s.stats.rows = st(`${mil(rowsAt(method, N, stop))} / ${mil(N)}`, syncCut || conflict ? 'danger' : 'ok');
        s.stats.time = st(dur(stop), syncCut || conflict ? 'danger' : 'ok');
      },
    );
    r.step(
      {
        title: 'Cuối tháng: 10 tenant cùng xuất, pool cạn',
        note: (
          <>
            <p>
              Ngày 1 hằng tháng, 10 tenant lớn cùng bấm xuất trong vài phút. Mười request dài nằm rải trên các pod.{' '}
              {method === 'cursor'
                ? 'Với cursor, mỗi request giữ một kết nối suốt lượt. Pod nào nhận 4 export thì 4/20 kết nối bị chiếm hàng phút.'
                : 'Mỗi lô mượn kết nối một lúc rồi trả, nhưng 10 luồng xuất liên tục vẫn chiếm phần lớn thời gian của pool.'}{' '}
              Thêm một đợt tải bình thường là request khác phải <b>chờ kết nối</b>: p99 tăng, rồi timeout lấy kết nối.
            </p>
            <p>
              Và không có giới hạn nào: không ai ngăn 10 (hay 50) export chạy cùng lúc, đè lên {src}. Ta cần: chạy ở nơi riêng, xếp hàng, giới
              hạn đồng thời, có tiến độ. Đó là job nền. Chọn "Job nền + S3" để xem.
            </p>
          </>
        ),
        log: log.warn('api-2 pool: 20/20 đang dùng · 37 request chờ kết nối'),
      },
      (s) => {
        ev('01/12 09:00', '10 tenant cùng bấm Xuất CSV', 'kernel');
        ev('01/12 09:01', 'api-2 pool 20/20 · chờ kết nối', 'danger');
        s.pods = basePods().map((p) => ({ ...p, mem: p.mem + streamMB * 2, st: 'hot' as PodSt }));
        s.side = {
          title: 'Pool kết nối api-2 (replica)',
          head: ['đang dùng', 'tối đa', 'chờ'],
          rows: [[C('20', 'danger'), C('20'), C('37', 'danger')]],
          tone: 'danger',
        };
        s.stats.extra = st('10 export song song', 'danger');
        s.stats.err = st('timeout lấy conn', 'danger');
        if (replica) s.rep = { sub: 'CPU 95% · lag 8 s', tone: 'danger' };
        else s.pg = { sub: 'CPU 95% · checkout chậm', tone: 'danger' };
      },
    );
  } else {
    r.step(
      {
        title: 'Job nền: POST /exports trả 202 trong 15 ms',
        note: (
          <>
            <p>
              API không xuất gì cả. Nó chỉ <code>INSERT INTO exports</code> (status <code>queued</code>), đẩy id vào hàng đợi RabbitMQ (persistent),
              rồi trả <b>202 Accepted</b> kèm id job. Toàn bộ request mất khoảng 15 ms. API pod không bao giờ chạm vào 5 triệu dòng nữa.
            </p>
            <p>
              Một <b>partial unique index</b> <code>ON exports (tenant_id) WHERE status IN ('queued','running')</code> đảm bảo mỗi tenant chỉ có
              một job đang chờ/chạy. Admin bấm lại? INSERT vi phạm unique, API trả <b>409</b> kèm id job đang chạy. Không còn "bấm lại, chết thêm
              pod".
            </p>
          </>
        ),
        code: 'job:@jobCreate,@jobLimit,@jobEnqueue',
        log: [log.app('POST /exports → 202 {id: 9001, status: queued}'), log.ok('bấm lại → 409 {id: 9001}')],
      },
      (s) => {
        s.phase = '⑤ Giao file: job nền + S3';
        s.tl = [];
        s.async = true;
        ev('10:30:00', 'POST /exports → 202, job 9001', 'app');
        ev('10:30:02', 'bấm lại → 409, trả job 9001', 'ok');
        s.flow = ['a-lb', 'lb-api', 'api-q'];
        s.admin = 'job 9001';
        s.queue = 'exports: 1';
        s.worker = 'rảnh';
        s.s3 = 'chưa có file';
        s.pods = basePods();
        s.chart = null;
        s.side = {
          title: 'Bảng exports',
          head: ['id', 'tenant', 'status', 'tiến độ'],
          rows: [[C('9001'), C('42'), C('queued', 'kernel'), C('0%')]],
          tone: 'kernel',
        };
        s.stats.rows = st(`0 / ${mil(N)}`);
        s.stats.mem = st(`${BASE_MB} MB (API)`, 'ok');
        s.stats.extra = st('1 job / tenant', 'ok');
      },
    );
    r.step(
      {
        title: `Worker stream từ ${src} → gzip → S3 multipart`,
        note: (
          <>
            <p>
              Deployment <b>export-worker</b> riêng (2 pod × 512 MB, mỗi pod xử lý 2 job cùng lúc, prefetch 1). Worker đọc theo{' '}
              {METHOD_NAME[method].toLowerCase()} từ {src}, ghi CSV qua gzip, và đẩy lên S3 bằng <b>multipart upload</b>: mỗi part 16 MB, file
              khoảng {fmt(gzMB)} MB nên khoảng <b>{parts} part</b>. Không cần biết trước kích thước file, không cần giữ cả file trong RAM.
            </p>
            <p>
              API sập hay deploy cũng không ảnh hưởng job. Nếu chính worker chết, message chưa ack sẽ được giao lại cho worker khác (ack <b>sau</b>{' '}
              khi xong), và upload dở được dọn bằng <code>AbortMultipartUpload</code> hoặc lifecycle rule "xoá multipart chưa hoàn tất sau 1 ngày".
            </p>
          </>
        ),
        code: 'job:@wkConsume,@wkStream,@wkUpload',
        log: log.app(`worker-1: job 9001 → ${src} → gzip → S3 part 1/${parts}`),
      },
      (s) => {
        ev('10:30:00', 'worker-1 nhận job 9001', 'app');
        s.flow = ['q-w', 'w-rep', 'w-s3'];
        s.queue = 'exports: 0 (1 unacked)';
        s.worker = `RAM ${180 + streamMB} MB`;
        s.s3 = `part 3/${parts}`;
        s.chart = progressChart(effT * 0.25);
        s.side!.rows = [[C('9001'), C('42'), C('running', 'app'), C('25%')]];
        s.stats.rows = st(`${mil(rowsAt(method, N, effT * 0.25))} / ${mil(N)}`, 'app');
        if (replica) s.rep = { sub: 'lag 0,3 s · worker đọc', tone: 'kernel' };
      },
    );
    r.step(
      {
        title: 'Tiến độ: người dùng thấy "còn khoảng 25 giây"',
        note: (
          <>
            <p>
              Lúc bắt đầu job, worker chạy <code>SELECT count(*), max(id)</code> (Index Only Scan trên replica, một lần) để có tổng ước lượng và
              chặn trên. Sau mỗi 50.000 dòng, nó cập nhật <code>rows_done</code>. UI gọi <code>GET /exports/9001</code> mỗi 2 giây và vẽ thanh tiến
              độ, ước lượng thời gian còn lại theo tốc độ trung bình.
            </p>
            <p>
              Cập nhật mỗi 50.000 dòng chứ không phải mỗi dòng: {fmt(N / 50_000)} lần UPDATE thay vì {fmt(N)}. Có thể ghi tiến độ vào Redis cho đỡ
              tải DB, nhưng bảng exports đã đủ nhẹ ở mức này.
            </p>
          </>
        ),
        code: 'job:@wkProgress',
        log: log.app(`UPDATE exports SET rows_done = ${fmt(Math.round((N * 0.6) / 50_000) * 50_000)} WHERE id = 9001`),
      },
      (s) => {
        s.chart = progressChart(effT * 0.6);
        s.s3 = `part ${Math.max(1, Math.round(parts * 0.6))}/${parts}`;
        s.admin = '60% …';
        s.side!.rows = [[C('9001'), C('42'), C('running', 'app'), C(`${fmt(N * 0.6)} / ${mil(N)}`)]];
        s.stats.rows = st(`${mil(rowsAt(method, N, effT * 0.6))} / ${mil(N)}`, 'app');
        s.stats.time = st(`còn ~${dur(Math.max(1, effT * 0.4))}`, 'app');
      },
    );
    r.step(
      conflict
        ? {
            title: 'Job hỏng vì conflict: retry cũng chạy lại từ đầu',
            note: (
              <>
                <p>
                  Ở giây {tConflict}, replica huỷ query của cursor. Job vào trạng thái <code>failed</code> với lỗi ghi rõ, multipart upload bị
                  abort. Có thể retry, nhưng cursor không tiếp tục được: lần sau lại chạy {dur(T)}, lại có thể bị huỷ.
                </p>
                <p>
                  Đây là lý do job xuất dài nên dùng <b>keyset</b>: mỗi query ngắn, và nếu cần làm lại thì biết <code>last_id</code>. Hoặc dành cho
                  export một replica riêng bật <code>hot_standby_feedback</code>, chấp nhận bloat có kiểm soát.
                </p>
              </>
            ),
            code: 'export.sql:53-57',
            log: log.warn('job 9001 failed: canceling statement due to conflict with recovery'),
          }
        : {
            title: `Xong sau ${dur(T)}: file trên S3, link ký sẵn 15 phút`,
            note: (
              <>
                <p>
                  Worker hoàn tất multipart (S3 ghép {parts} part thành một object), cập nhật <code>status = 'done'</code>, ack message, gửi email
                  "file đã sẵn sàng" kèm link tới trang của app (không phải link S3 trực tiếp).
                </p>
                <p>
                  Khi người dùng mở trang, API kiểm tra quyền rồi tạo <b>presigned URL</b> sống 15 phút. Trình duyệt tải thẳng từ S3, không đi qua
                  pod nào. Lifecycle rule xoá file sau 7 ngày: file đối soát chứa dữ liệu khách hàng, đừng giữ mãi.
                </p>
              </>
            ),
            code: 'job:@wkDone,@wkPresign,@wkAck',
            log: [log.ok(`S3 CompleteMultipartUpload · ${parts} part · ${fmt(gzMB)} MB`), log.ok('GET /exports/9001 → presigned URL (15 phút)')],
          },
      (s) => {
        if (conflict) {
          ev(clock(T10_30, tConflict), 'job 9001 failed (conflict)', 'danger');
          s.chart = progressChart(tConflict, { x: tConflict, label: 'huỷ', tone: 'danger' });
          s.side!.rows = [[C('9001'), C('42'), C('failed', 'danger'), C(`${fmt(rowsAt(method, N, tConflict))}`)]];
          s.s3 = 'abort multipart';
          s.admin = 'lỗi, thử lại?';
          s.stats.time = st(dur(tConflict), 'danger');
        } else {
          ev(clock(T10_30, T), `job 9001 done · ${parts} part · email`, 'ok');
          s.chart = progressChart(T);
          s.side!.rows = [[C('9001'), C('42'), C('done', 'ok'), C(`${mil(N)} / ${mil(N)}`)]];
          s.s3 = `${fmt(gzMB)} MB · ${parts} part`;
          s.admin = 'tải từ S3';
          s.flow = ['w-s3'];
          s.stats.rows = st(`${mil(N)} / ${mil(N)}`, 'ok');
          s.stats.time = st(dur(T), 'ok');
        }
        s.worker = 'rảnh';
        s.queue = 'exports: 0';
      },
    );
    r.step(
      {
        title: 'Cuối tháng: 30 tenant cùng bấm, hàng đợi gánh hộ',
        note: (
          <>
            <p>
              Ngày 1 hằng tháng, 30 tenant bấm xuất trong 5 phút. Không sao: 30 message nằm trong hàng đợi, 2 worker × 2 slot = <b>tối đa 4 export
              cùng lúc</b>. {src === 'replica' ? 'Replica' : 'Primary'} chỉ phải chịu 4 luồng đọc, không phải 30. UI hiện "đang xếp hàng, vị trí
              12".
            </p>
            <p>
              Đây là <b>giới hạn đồng thời ở hai tầng</b>: mỗi tenant 1 job (unique index), cả hệ thống 4 job (số worker × concurrency). Muốn
              nhanh hơn thì tăng worker có chủ đích, nhìn lag của replica, chứ không phải để người dùng tự quyết bằng số lần bấm.
            </p>
          </>
        ),
        log: log.app('queue exports: 26 ready, 4 unacked · replica lag 0,6 s'),
      },
      (s) => {
        ev('01/12 09:00', '30 tenant bấm xuất', 'kernel');
        ev('01/12 09:00', '4 chạy · 26 xếp hàng', 'ok');
        s.flow = ['api-q', 'q-w', 'w-rep', 'w-s3'];
        s.queue = 'exports: 26';
        s.worker = '4/4 slot';
        s.s3 = '4 upload';
        s.admin = 'xếp hàng #12';
        s.side = {
          title: 'Bảng exports',
          head: ['id', 'tenant', 'status', 'tiến độ'],
          rows: [
            [C('9101'), C('7'), C('running', 'app'), C('64%')],
            [C('9102'), C('42'), C('running', 'app'), C('31%')],
            [C('9103'), C('15'), C('running', 'app'), C('12%')],
            [C('9104'), C('88'), C('running', 'app'), C('3%')],
            [C('9105…'), C('…'), C('queued ×26', 'kernel'), C('0%')],
          ],
          tone: 'kernel',
        };
        s.stats.extra = st('4 chạy · 26 chờ', 'ok');
        if (replica) s.rep = { sub: 'lag 0,6 s · 4 luồng đọc', tone: 'kernel' };
        else s.pg = { sub: 'CPU 55% · 4 luồng đọc', tone: 'kernel' };
      },
    );
  }

  /* ---------- ⑥ Vận hành, so sánh ---------- */
  r.step(
    {
      title: 'Vận hành: nhìn gì, báo động khi nào',
      note: (
        <>
          <p>
            Sự cố 10:02 lẽ ra được phát hiện bằng metric, không phải bằng khách gọi. Những thứ cần có trên dashboard và alert:{' '}
            <code>container_memory_working_set_bytes</code> so với limit, số lần restart với lý do <code>OOMKilled</code>, transaction chạy lâu trong{' '}
            <code>pg_stat_activity</code>, replication lag, <code>pg_stat_database_conflicts</code>, và metric riêng của export: thời lượng job,
            số job đang xếp hàng, số job failed.
          </p>
          <p>
            Runbook khi export làm chậm hệ thống: (1) xem job nào đang chạy trong bảng exports, (2) <code>pg_cancel_backend(pid)</code> query đó nếu
            cần, (3) giảm concurrency của worker về 1, (4) nếu replica lag cao thì tạm dừng consumer, (5) viết postmortem với con số.
          </p>
        </>
      ),
      code: 'export.sql:59-62',
      log: log.app('alert: ExportQueueBacklog, ReplicaLagHigh, PodOOMKilled, LongTransaction'),
    },
    (s) => {
      s.phase = '⑥ Vận hành và so sánh';
      s.tl = [];
      ev('cảnh báo', 'RAM pod > 85% limit trong 2 phút', 'kernel');
      ev('cảnh báo', 'OOMKilled > 0 trong 10 phút', 'danger');
      ev('cảnh báo', 'replica lag > 10 s', 'kernel');
      ev('cảnh báo', 'transaction > 10 phút trên primary', 'kernel');
      ev('cảnh báo', 'export queued > 15 phút / failed > 3', 'kernel');
      s.side = {
        title: 'Dashboard export',
        head: ['metric', 'bình thường'],
        rows: [
          [C('export_duration_seconds p95'), C(`< ${dur(timeOf('keyset', 1e7))}`)],
          [C('exports_queued'), C('< 20')],
          [C('exports_failed_total (1h)'), C('0')],
          [C('pg replica lag'), C('< 1 s')],
          [C('confl_snapshot (rate)'), C('0')],
        ],
        tone: 'muted',
      };
      s.flow = [];
    },
  );

  r.step(
    {
      title: 'So sánh các cách',
      note: (
        <>
          <p>
            Bảng tính cho {mil(N)} dòng, lô 10.000, ghi CSV + gzip {fmt(WRITE_RATE)} dòng/giây. Hai phần độc lập: <b>cách đọc</b> quyết định RAM,
            thời gian và tải DB; <b>cách giao file</b> quyết định độ bền trước timeout, deploy, mạng yếu và tải đồng thời.
          </p>
          <p>
            Thử kéo "Số dòng" lên 10 triệu: OFFSET từ {dur(timeOf('offset', N))} lên {dur(timeOf('offset', 1e7))}, keyset chỉ gấp đôi.
          </p>
        </>
      ),
      log: log.app('so sánh: nạp hết, OFFSET, keyset, cursor · đồng bộ vs job nền'),
    },
    (s) => {
      s.mode = 'compare';
    },
  );

  r.step(
    {
      title: 'Chọn cái nào khi nào?',
      note: (
        <ul>
          <li>
            <b>Vài nghìn dòng</b> (export một trang báo cáo): stream đồng bộ là đủ, nhưng vẫn stream, đừng dựng chuỗi lớn.
          </li>
          <li>
            <b>Hàng trăm nghìn tới hàng triệu dòng</b>: job nền + keyset + gzip + S3 multipart + presigned link. Giới hạn 1 job mỗi tenant, vài job
            toàn hệ thống. Đọc từ replica.
          </li>
          <li>
            <b>Cần ảnh chụp chính xác tại một thời điểm</b> (số liệu kế toán): cursor trong REPEATABLE READ, trên replica dành riêng có{' '}
            <code>hot_standby_feedback</code>, hoặc dùng <code>pg_export_snapshot()</code> để nhiều worker chia việc trên cùng snapshot.
          </li>
          <li>
            <b>Hàng chục triệu dòng, xuất thường xuyên</b>: đừng đọc OLTP nữa. Đẩy dữ liệu sang kho phân tích (CDC → ClickHouse/BigQuery) hoặc{' '}
            <code>COPY … TO STDOUT</code> từ replica riêng ra Parquet.
          </li>
          <li>
            <b>Không bao giờ</b>: nạp hết vào RAM, OFFSET cho lô lớn, export không giới hạn đồng thời.
          </li>
        </ul>
      ),
      log: log.ok(`đã chọn: ${METHOD_NAME[method]} · ${mode === 'async' ? 'job nền + S3' : 'stream đồng bộ'} · ${src}`),
    },
    (s) => {
      s.mode = 'choose';
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TL_MAX = 5;

function Tile({ label, s }: { label: string; s: Stat }) {
  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        border: `1.5px solid var(--c-${s.tone})`,
        background: `color-mix(in srgb, var(--c-${s.tone}) 10%, transparent)`,
        borderRadius: 10,
        padding: '4px 8px',
      }}
    >
      <div style={{ fontSize: 12.5, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</div>
      <div style={{ fontSize: 16, fontWeight: 700, color: `var(--c-${s.tone})`, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {s.v}
      </div>
    </div>
  );
}

function PodTile({ p, x, y }: { p: Pod; x: number; y: number }) {
  const tone: Tone = p.st === 'dead' ? 'danger' : p.st === 'boot' ? 'muted' : p.mem > 900 ? 'danger' : p.st === 'hot' ? 'app' : 'ok';
  const w = 54;
  const frac = Math.min(1, p.mem / POD_MB);
  return (
    <g className={`fit-box tone-${tone}`}>
      <rect className="fit-frame" x={x} y={y} width={w} height={52} rx={7} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.4 }} />
      <text x={x + w / 2} y={y + 15} textAnchor="middle" fontSize={12.5}>
        {p.name}
      </text>
      <rect x={x + 6} y={y + 22} width={w - 12} height={7} rx={3} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
      {p.st !== 'dead' && <rect x={x + 6} y={y + 22} width={(w - 12) * frac} height={7} rx={3} style={{ fill: 'var(--tone)' }} />}
      <text x={x + w / 2} y={y + 44} textAnchor="middle" className="mono" fontSize={10}>
        {p.st === 'dead' ? 'OOM ✗' : p.st === 'boot' ? 'khởi động' : `${fmt(p.mem)} MB`}
      </text>
    </g>
  );
}

function Arch({ s }: { s: S }) {
  const on = (k: string) => s.flow.includes(k);
  const wire = (k: string, from: [number, number], to: [number, number], tone: Tone) => (
    <Wire key={k} from={from} to={to} tone={on(k) ? tone : 'muted'} active={on(k)} arrow="end" dashed={!on(k)} />
  );
  return (
    <g>
      <Box x={20} y={66} w={76} h={52} title="Admin" sub={s.admin} tone="app" active={on('a-lb')} />
      <Box x={112} y={66} w={60} h={52} title="LB" sub={s.lb} tone="net" />
      {s.pods.map((p, i) => (
        <PodTile key={p.name} p={p} x={192 + (i % 3) * 60} y={52 + Math.floor(i / 3) * 58} />
      ))}
      <Box x={400} y={52} w={160} h={52} title="Postgres primary" sub={s.pg.sub} tone={s.pg.tone} active={on('api-pg')} />
      <Box x={400} y={110} w={160} h={52} title="Replica" sub={s.rep.sub} tone={s.rep.tone} active={on('api-rep') || on('w-rep')} />
      <Box x={192} y={176} w={92} h={56} title="RabbitMQ" sub={s.queue} tone="hw" dim={!s.async} />
      <Box x={296} y={176} w={92} h={56} title="worker ×2" sub={s.worker} tone="dns" dim={!s.async} />
      <Box x={400} y={176} w={160} h={56} title="S3 (file xuất)" sub={s.s3} tone="hw" dim={!s.async} />
      {wire('a-lb', [96, 92], [112, 92], 'app')}
      {wire('lb-api', [172, 92], [192, 92], 'app')}
      {wire('api-pg', [372, 78], [400, 78], 'kernel')}
      {wire('api-rep', [372, 136], [400, 136], 'kernel')}
      {wire('api-q', [238, 162], [238, 176], 'hw')}
      {wire('q-w', [284, 204], [296, 204], 'hw')}
      {wire('w-rep', [376, 176], [412, 162], 'kernel')}
      {wire('w-s3', [388, 214], [400, 214], 'hw')}
    </g>
  );
}

function LineChart({ c, x, y, w, h }: { c: Chart; x: number; y: number; w: number; h: number }) {
  const px0 = x + 52;
  const px1 = x + w - 18;
  const py0 = y + h - 26;
  const py1 = y + 52;
  const sx = (v: number) => px0 + (Math.min(v, c.xMax) / c.xMax) * (px1 - px0);
  const sy = (v: number) => py0 - (Math.min(v, c.yMax) / c.yMax) * (py0 - py1);
  let lx = x + 12;
  return (
    <g>
      <Box x={x} y={y} w={w} h={h} title={c.title} tone="muted">
        {c.series.map((s) => {
          const el = (
            <g key={s.label} className={`tone-${s.tone}`}>
              <line x1={lx - x} y1={34} x2={lx - x + 16} y2={34} style={{ stroke: 'var(--tone)', strokeWidth: 2.5, strokeDasharray: s.dashed ? '5 4' : undefined }} />
              <text x={lx - x + 21} y={38} fontSize={12.5} style={{ fill: 'var(--tone)' }}>
                {s.label}
              </text>
            </g>
          );
          lx += 30 + s.label.length * 6.6;
          return el;
        })}
      </Box>
      <line x1={px0} y1={py0} x2={px1} y2={py0} style={{ stroke: 'var(--line-2)' }} />
      <line x1={px0} y1={py0} x2={px0} y2={py1} style={{ stroke: 'var(--line-2)' }} />
      <text x={px0 - 6} y={py1 + 4} textAnchor="end" className="mono" fontSize={10} style={{ fill: 'var(--muted)' }}>
        {c.yTop}
      </text>
      <text x={px0 - 6} y={py0 + 4} textAnchor="end" className="mono" fontSize={10} style={{ fill: 'var(--muted)' }}>
        0
      </text>
      <text x={px1} y={py0 + 16} textAnchor="end" fontSize={12} style={{ fill: 'var(--muted)' }}>
        {c.xUnit} → {fmt(c.xMax)}
      </text>
      {c.hline && (
        <g className={`tone-${c.hline.tone}`}>
          <line x1={px0} y1={sy(c.hline.y)} x2={px1} y2={sy(c.hline.y)} style={{ stroke: 'var(--tone)', strokeDasharray: '6 4' }} />
          <text x={px1} y={sy(c.hline.y) - 5} textAnchor="end" fontSize={12} style={{ fill: 'var(--tone)' }}>
            {c.hline.label}
          </text>
        </g>
      )}
      {c.vline && (
        <g className={`tone-${c.vline.tone}`}>
          <line x1={sx(c.vline.x)} y1={py0} x2={sx(c.vline.x)} y2={py1} style={{ stroke: 'var(--tone)', strokeDasharray: '6 4' }} />
          <text x={sx(c.vline.x) - 5} y={py1 + 12} textAnchor="end" fontSize={12} style={{ fill: 'var(--tone)' }}>
            {c.vline.label}
          </text>
        </g>
      )}
      {c.series.map((s) => (
        <polyline
          key={s.label}
          className={`tone-${s.tone}`}
          points={s.pts.map(([a, b]) => `${sx(a)},${sy(b)}`).join(' ')}
          style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: s.dashed ? 1.6 : 2.6, strokeDasharray: s.dashed ? '6 4' : undefined, opacity: s.dashed ? 0.75 : 1 }}
        />
      ))}
      {c.dot && <circle cx={sx(c.dot.x)} cy={sy(c.dot.y)} r={5} className={`tone-${c.dot.tone}`} style={{ fill: 'var(--tone)' }} />}
    </g>
  );
}

function Compare({ n }: { n: number }) {
  const th = { textAlign: 'left' as const, padding: '4px 6px', fontWeight: 400, color: 'var(--muted)', fontSize: 13.5, whiteSpace: 'nowrap' as const };
  const td = { padding: '5px 6px', borderTop: '1px solid color-mix(in srgb, var(--c-dns) 25%, transparent)' };
  const rows: { name: string; tone: Tone; c: string[] }[] = [
    { name: 'Nạp hết vào RAM', tone: 'danger', c: [`~${dec((n * OBJ_KB) / 1e6)} GB → OOM`, `chết ở ~${dec(T_OOM)} s`, fmt(n), '1 snapshot', 'luôn, khi > 0,7 tr dòng'] },
    { name: 'Lô OFFSET', tone: 'danger', c: ['~30 MB', dur(timeOf('offset', n)), big(dbRows('offset', n)), 'lệch khi xoá/chèn', 'tăng theo N²'] },
    { name: 'Keyset + stream', tone: 'ok', c: ['~30 MB', dur(timeOf('keyset', n)), fmt(n), 'mỗi lô 1 thời điểm', 'tiếp tục được từ last_id'] },
    { name: 'Cursor phía server', tone: 'net', c: ['~25 MB', dur(timeOf('cursor', n)), fmt(n), '1 snapshot', 'giữ conn + xmin; conflict trên replica'] },
  ];
  const rows2: { name: string; tone: Tone; c: string[] }[] = [
    { name: 'Stream đồng bộ', tone: 'kernel', c: ['timeout 60 s, file cụt mà vẫn 200', 'deploy / đóng tab là mất', 'không giới hạn đồng thời', 'thấp'] },
    { name: 'Job nền + S3', tone: 'ok', c: ['không timeout, có tiến độ', 'worker chết → giao lại', '1 job/tenant, 4 job toàn hệ thống', 'vừa (queue, S3, bảng exports)'] },
  ];
  return (
    <div className="minitable tone-dns" style={{ padding: '4px 8px 8px' }}>
      <div style={{ fontSize: 15.5, padding: '2px 2px 4px' }}>Cách đọc · {mil(n)} dòng, lô 10.000</div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
        <thead>
          <tr>
            <th style={th}>Cách</th>
            <th style={th}>RAM thêm</th>
            <th style={th}>Thời gian</th>
            <th style={th}>Dòng DB đọc</th>
            <th style={th}>Nhất quán</th>
            <th style={th}>Lưu ý</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <td style={{ ...td, fontWeight: 700, color: `var(--c-${r.tone})`, whiteSpace: 'nowrap' }}>{r.name}</td>
              {r.c.map((x, i) => (
                <td key={i} style={i < 3 ? { ...td, whiteSpace: 'nowrap' } : td}>
                  {x}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ fontSize: 15.5, padding: '10px 2px 4px' }}>Cách giao file</div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
        <thead>
          <tr>
            <th style={th}>Cách</th>
            <th style={th}>Việc dài</th>
            <th style={th}>Sự cố giữa chừng</th>
            <th style={th}>Đồng thời</th>
            <th style={th}>Phức tạp</th>
          </tr>
        </thead>
        <tbody>
          {rows2.map((r) => (
            <tr key={r.name}>
              <td style={{ ...td, fontWeight: 700, color: `var(--c-${r.tone})`, whiteSpace: 'nowrap' }}>{r.name}</td>
              {r.c.map((x, i) => (
                <td key={i} style={td}>
                  {x}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Choose() {
  const cards: { tone: Tone; title: string; lines: string[] }[] = [
    { tone: 'kernel', title: '< 100 nghìn dòng', lines: ['stream đồng bộ', 'keyset hoặc cursor', 'vẫn flush theo lô'] },
    { tone: 'ok', title: 'Hàng triệu dòng', lines: ['job nền + keyset', 'gzip → S3 multipart', 'presigned link 15 phút'] },
    { tone: 'net', title: 'Cần 1 snapshot', lines: ['cursor REPEATABLE READ', 'replica riêng cho export', 'hot_standby_feedback'] },
  ];
  return (
    <>
      {cards.map((c, i) => (
        <Box key={c.title} x={20 + i * 310} y={50} w={296} h={160} title={c.title} tone={c.tone}>
          {c.lines.map((l, j) => (
            <text key={j} x={14} y={64 + j * 30} fontSize={15}>
              {l}
            </text>
          ))}
        </Box>
      ))}
      <Box x={20} y={226} w={916} h={210} title="Con số để nhớ" tone="muted">
        {[
          'RAM khi nạp hết ≈ 1 KB × số dòng, không phải kích thước file. 1 GiB pod chết ở khoảng 0,7 triệu dòng.',
          'OFFSET: lô k đọc k × 10.000 dòng; tổng tăng theo N². Keyset: mỗi lô ~13 ms, tổng tăng theo N.',
          'Replica huỷ query dài hơn max_standby_streaming_delay (30 s) khi xung đột với WAL replay.',
          'Status 200 gửi rồi thì không đổi được: lỗi giữa chừng phải cắt kết nối, không kết thúc "êm".',
        ].map((l, j) => (
          <text key={j} x={14} y={66 + j * 36} fontSize={14.5}>
            • {l}
          </text>
        ))}
      </Box>
    </>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const method = parseMethod(inputs.method);
  const mode = parseMode(inputs.mode);
  const n = parseRows(inputs.rows) * 1_000_000;
  const tag = `${METHOD_NAME[method]} · ${mode === 'async' ? 'job nền' : 'đồng bộ'} · ${inputs.replica !== false ? 'replica' : 'primary'}`;
  const tl = s.tl.slice(-TL_MAX);

  const tiles = (
    <Html x={20} y={452} w={920} h={76}>
      <div style={{ display: 'flex', gap: 8, height: '100%' }}>
        <Tile label="Dòng đã xuất" s={s.stats.rows} />
        <Tile label="RAM pod cao nhất" s={s.stats.mem} />
        <Tile label="Thời gian" s={s.stats.time} />
        <Tile label="Dòng DB phải đọc" s={s.stats.db} />
        <Tile label="Lỗi" s={s.stats.err} />
        <Tile label="Tải / đồng thời" s={s.stats.extra} />
      </div>
    </Html>
  );

  if (s.mode !== 'sim') {
    return (
      <Stage label="So sánh các cách xuất dữ liệu lớn">
        <Label x={20} y={30} size={18} weight={700}>
          {s.phase}
        </Label>
        <Pill x={940 - (tag.length * 6.7 + 14)} y={14} text={tag} tone="dns" />
        {s.mode === 'compare' ? (
          <Html x={20} y={44} w={920} h={396}>
            <Compare n={n} />
          </Html>
        ) : (
          <Choose />
        )}
        {tiles}
      </Stage>
    );
  }

  return (
    <Stage label="Xuất 5 triệu dòng ra CSV">
      <Label x={20} y={30} size={18} weight={700}>
        {s.phase}
      </Label>
      <Pill x={940 - (tag.length * 6.7 + 14)} y={14} text={tag} tone="dns" />
      <Arch s={s} />
      {s.chart ? (
        <LineChart c={s.chart} x={20} y={246} w={540} h={194} />
      ) : (
        <Box x={20} y={246} w={540} h={194} title="Biểu đồ" sub="(chưa có số liệu)" tone="muted" />
      )}
      <Html x={576} y={44} w={364} h={200}>
        <MiniTable
          title="Dòng thời gian"
          head={['giờ', 'sự kiện']}
          rows={tl.map((e) => [e.t, <span style={{ color: e.tone ? `var(--c-${e.tone})` : undefined, fontFamily: 'var(--hand)', fontSize: 13.5 }}>{e.e}</span>])}
          highlight={tl.length ? [tl.length - 1] : []}
          tone="app"
          empty="(chưa có sự kiện)"
        />
      </Html>
      <Html x={576} y={252} w={364} h={188}>
        {s.side ? (
          <MiniTable
            title={s.side.title}
            head={s.side.head}
            rows={s.side.rows.map((row) => row.map((c) => <span style={{ color: c.tone ? `var(--c-${c.tone})` : undefined }}>{c.t}</span>))}
            highlight={s.side.hl !== undefined ? [s.side.hl] : []}
            tone={s.side.tone}
          />
        ) : (
          <MiniTable title="Grafana" head={['metric', 'giá trị']} rows={[]} tone="muted" empty="(chưa có số liệu)" />
        )}
      </Html>
      {tiles}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Bài toán &amp; con số</h2>
      <p>
        SaaS quản lý bán lẻ, một tenant lớn có 5 triệu đơn hàng muốn tải về CSV để đối soát cuối tháng. Hạ tầng đang chạy: 6 pod API (limit 1 GiB,
        pool 20 kết nối), Postgres primary + 1 replica, Redis, RabbitMQ, S3, Prometheus/Grafana, ingress có route timeout 60 giây. API bình
        thường phục vụ 1.200 request/giây.
      </p>
      <ul>
        <li>CSV khoảng 180 byte/dòng → ~900 MB; gzip còn ~180 MB.</li>
        <li>Trong RAM, một dòng tốn ~1,1 KB (object của driver + chuỗi CSV) → 5,5 GB nếu giữ hết. Pod còn trống ~744 MB.</li>
        <li>Yêu cầu: file đủ và đúng, không làm chậm API khác, có tiến độ, tải được khi xong.</li>
      </ul>

      <h2>Vì sao code ngây thơ hỏng</h2>
      <ul>
        <li>
          <b>RAM O(N)</b>: SELECT tất cả vào một danh sách rồi dựng chuỗi. Không chỉ code của bạn: node-pg, PgJDBC (autocommit bật), Dapper
          (buffered) đều gom cả kết quả trước khi trả về.
        </li>
        <li>
          <b>OOMKilled không để lại dấu vết trong app</b>: cgroup giết process, exit 137, không exception, không log. Phải nhìn{' '}
          <code>kubectl describe pod</code> hoặc metric restart.
        </li>
        <li>
          <b>Vùng ảnh hưởng rộng</b>: trước khi chết, GC chạy liên tục làm cả pod chậm; khi chết, mọi request khác đang trong pod nhận 502. Người
          dùng bấm lại giết thêm một pod nữa.
        </li>
        <li>
          <b>Việc dài trong request</b>: dù đã stream, request hàng phút vẫn đụng timeout của ingress, deploy, mạng yếu, đóng tab.
        </li>
      </ul>

      <h2>Các cách giải</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Đúng</th>
            <th>Thông lượng (5 tr dòng)</th>
            <th>Độ phức tạp</th>
            <th>Khi nào dùng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Lô OFFSET</td>
            <td>bỏ sót/lặp dòng khi dữ liệu đổi giữa chừng</td>
            <td>~11 phút, đọc 1,25 tỉ dòng; tăng theo N²</td>
            <td>thấp</td>
            <td>không dùng cho lô lớn</td>
          </tr>
          <tr>
            <td>Keyset + stream</td>
            <td>mỗi lô một thời điểm; chặn trên bằng max(id)</td>
            <td>~40 s; tăng tuyến tính</td>
            <td>thấp</td>
            <td>mặc định cho export lớn, tiếp tục được</td>
          </tr>
          <tr>
            <td>Cursor phía server</td>
            <td>một snapshot chính xác</td>
            <td>~36 s; giữ 1 kết nối + xmin suốt lượt</td>
            <td>thấp–vừa (driver mỗi nơi một kiểu)</td>
            <td>cần ảnh chụp chính xác, có replica riêng</td>
          </tr>
          <tr>
            <td>Job nền + S3 multipart + presigned URL</td>
            <td>không file cụt; có tiến độ; worker chết thì giao lại</td>
            <td>giới hạn bởi số worker; không tranh với API</td>
            <td>vừa (queue, bảng exports, S3)</td>
            <td>mọi export có thể dài hơn vài giây</td>
          </tr>
        </tbody>
      </table>
      <p>
        <b>Keyset hoạt động thế nào?</b> Với index <code>(tenant_id, id)</code>, điều kiện <code>tenant_id = 42 AND id &gt; $last</code> cho phép
        Postgres đi thẳng xuống B-tree tới vị trí <code>$last</code> rồi đọc tiếp 10.000 entry. Chi phí mỗi lô không phụ thuộc lô đó nằm ở đâu.
        OFFSET thì ngược lại: Postgres không biết dòng thứ 4.990.000 nằm đâu nếu không đếm qua từng dòng.
      </p>
      <p>
        <b>Cursor trên replica</b>: replica áp WAL từ primary. Khi primary VACUUM xoá phiên bản dòng cũ mà snapshot của query trên replica còn cần,
        replica chờ tối đa <code>max_standby_streaming_delay</code> (mặc định 30 s) rồi huỷ query với lỗi{' '}
        <code>canceling statement due to conflict with recovery</code>. <code>hot_standby_feedback = on</code> báo xmin của replica về primary để
        primary không xoá, đổi lại bảng trên primary phình trong lúc query chạy.
      </p>
      <p>
        Đơn giản hoá trong mô phỏng: tốc độ cố định (DB gửi 120.000 dòng/giây khi nạp hết, encode CSV + gzip 150.000 dòng/giây, lô OFFSET thứ k tốn
        8 + 5k ms), xung đột replica xảy ra ở giây 4, mỗi job một worker slot, không tính thời gian mạng giữa worker và S3.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          Tưởng đã stream nhưng driver vẫn gom: PgJDBC cần <code>autocommit=false</code> <b>và</b> <code>fetchSize</code>; Dapper cần{' '}
          <code>buffered: false</code> hoặc đọc bằng reader; node-pg cần pg-cursor / pg-query-stream.
        </li>
        <li>Stream đọc nhưng vẫn dựng một chuỗi/byte[] lớn trước khi ghi (hoặc gzip toàn bộ trong RAM).</li>
        <li>Lỗi giữa chừng mà vẫn kết thúc response bình thường: người dùng nhận file thiếu dòng, status 200.</li>
        <li>Keyset trên cột không duy nhất (ví dụ chỉ <code>created_at</code>): dòng trùng giá trị ở ranh giới lô bị bỏ sót. Dùng cặp (created_at, id).</li>
        <li>Không có index phù hợp cho keyset: mỗi lô thành Seq Scan.</li>
        <li>Cập nhật tiến độ mỗi dòng: hàng triệu câu UPDATE, bảng exports phình vì MVCC.</li>
        <li>Gửi link S3 không hết hạn qua email, hoặc presigned URL sống 7 ngày: file chứa dữ liệu khách hàng bị lan truyền.</li>
        <li>Không giới hạn export đồng thời: cuối tháng 30 tenant cùng bấm, replica quá tải, lag tăng cho mọi tính năng.</li>
        <li>Quên dọn multipart upload dở: S3 tính tiền cho các part không bao giờ được ghép.</li>
      </ul>

      <h2>Vận hành</h2>
      <p>Metric và cảnh báo:</p>
      <ul>
        <li>
          <code>container_memory_working_set_bytes / limit &gt; 0,85</code> trong 2 phút; <code>kube_pod_container_status_last_terminated_reason{'{reason="OOMKilled"}'}</code>.
        </li>
        <li>
          Transaction mở lâu: <code>max(now() - xact_start)</code> từ <code>pg_stat_activity</code> &gt; 10 phút trên primary.
        </li>
        <li>
          Replica: <code>replay_lag</code> &gt; 10 s; <code>pg_stat_database_conflicts.confl_snapshot</code> tăng.
        </li>
        <li>
          Export: histogram <code>export_duration_seconds</code>, gauge <code>exports_queued</code>, counter <code>exports_failed_total</code>, độ sâu
          hàng đợi và số message unacked trong RabbitMQ.
        </li>
        <li>Trace mỗi job: span cho count, từng 50 lô, upload part, complete; gắn tenant_id và export_id.</li>
      </ul>
      <p>Runbook "export làm chậm hệ thống":</p>
      <ol>
        <li>Xem bảng exports: job nào running, tenant nào, chạy bao lâu, tiến độ.</li>
        <li>
          Tìm query tương ứng trong <code>pg_stat_activity</code> (đặt <code>application_name = 'exporter'</code> để lọc nhanh);{' '}
          <code>pg_cancel_backend(pid)</code> nếu cần.
        </li>
        <li>Giảm concurrency của export-worker về 1 (hoặc scale về 0) để hàng đợi giữ việc lại.</li>
        <li>Theo dõi replica lag về bình thường rồi mới mở lại.</li>
        <li>Postmortem: con số (số dòng, RAM, thời gian), vì sao giới hạn không chặn được, việc cần làm.</li>
      </ol>

      <h2>Kiểm tra bằng tay</h2>
      <pre>
        <code>{`-- Tạo 5 triệu đơn cho tenant 42
INSERT INTO orders (tenant_id, created_at, customer, total, status)
SELECT 42, now() - (g || ' seconds')::interval, 'khach-' || g, (random() * 1000)::numeric(12,2), 'paid'
FROM generate_series(1, 5000000) g;
ANALYZE orders;

-- So sánh OFFSET và keyset ở cuối bảng
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM orders WHERE tenant_id = 42 ORDER BY id LIMIT 10000 OFFSET 4990000;
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM orders WHERE tenant_id = 42 AND id > 4990000 ORDER BY id LIMIT 10000;

-- Trên replica: xem query bị huỷ vì xung đột
SELECT datname, confl_snapshot, confl_lock FROM pg_stat_database_conflicts;`}</code>
      </pre>
      <pre>
        <code>{`# Chạy pod với limit 512Mi rồi gọi bản ngây thơ, xem OOMKilled
kubectl set resources deploy/api --limits=memory=512Mi
curl -s -o /dev/null -w "%{http_code}\\n" "https://api.local/orders/export-naive"
kubectl get pod -l app=api -o jsonpath='{range .items[*]}{.metadata.name} {.status.containerStatuses[0].lastState.terminated.reason}{"\\n"}{end}'

# Đo RAM khi stream: phải đứng yên
watch -n1 "kubectl top pod -l app=api"

# Tải đồng thời: 10 người cùng xuất + tải nền
hey -z 60s -c 50 https://api.local/products &
for i in $(seq 1 10); do curl -s -o /dev/null https://api.local/orders/export & done

# Tạo job và theo dõi tiến độ
curl -X POST https://api.local/exports -H "Authorization: Bearer $TOKEN"
watch -n2 "curl -s https://api.local/exports/9001 -H 'Authorization: Bearer $TOKEN'"
rabbitmqctl list_queues name messages_ready messages_unacknowledged`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>Xuất 5 triệu dòng ra CSV: thiết kế của bạn thế nào, từ query tới lúc người dùng tải được file?</li>
        <li>Vì sao OFFSET lớn chậm? Keyset pagination giải quyết thế nào, và mất gì?</li>
        <li>Pod bị OOMKilled mà log app không có lỗi gì. Bạn điều tra thế nào?</li>
        <li>Chạy query 10 phút trên replica có vấn đề gì? <code>hot_standby_feedback</code> đánh đổi gì?</li>
        <li>Đang stream CSV thì DB lỗi, nhưng status 200 đã gửi. Bạn làm gì để người dùng không nhận file thiếu?</li>
        <li>Làm sao để 30 tenant cùng xuất cuối tháng mà không làm chậm API?</li>
      </ol>

      <h2>Bài tập tự làm</h2>
      <ol>
        <li>Dựng Postgres + bảng orders 5 triệu dòng bằng <code>generate_series</code>. Viết bản ngây thơ, chạy trong container limit 512 MB, quan sát OOM.</li>
        <li>Viết bản OFFSET và keyset; đo thời gian mỗi lô bằng log, vẽ biểu đồ; thử 1, 2, 4 triệu dòng để thấy N² và N.</li>
        <li>Thêm endpoint stream đồng bộ; giả lập lỗi DB ở lô thứ 50 và kiểm tra trình duyệt có báo lỗi hay nhận file cụt.</li>
        <li>Thêm bảng exports, partial unique index, RabbitMQ (hoặc bảng jobs + SKIP LOCKED), worker upload lên MinIO bằng multipart, presigned URL.</li>
        <li>Dựng replica (docker compose với streaming replication), chạy cursor dài trên replica trong lúc UPDATE + VACUUM trên primary; bắt lỗi conflict.</li>
        <li>Gắn metric export_duration_seconds, exports_queued; tạo alert trong Prometheus và một dashboard Grafana.</li>
      </ol>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/capstone/deep-pagination">Phân trang sâu</a>: cùng bệnh OFFSET, góc nhìn API danh sách.
        </li>
        <li>
          <a href="/courses/database/indexing">Index</a> và <a href="/courses/database/btree">B-tree</a>: vì sao keyset nhảy thẳng được tới vị trí.
        </li>
        <li>
          <a href="/courses/database/replication">Replication</a>: replication lag, WAL replay, xung đột trên replica.
        </li>
        <li>
          <a href="/courses/database/mvcc">MVCC</a>: snapshot, xmin, vì sao transaction dài làm VACUUM không dọn được.
        </li>
        <li>
          <a href="/courses/database/connection-pool">Connection pool</a>: vì sao giữ kết nối lâu làm request khác phải chờ.
        </li>
        <li>
          <a href="/courses/distributed-systems/message-queue">Message queue</a>: ack sau khi xong, prefetch, giao lại khi worker chết.
        </li>
        <li>
          <a href="/courses/networking/backpressure">Backpressure</a>: tốc độ đọc tự khớp tốc độ ghi.
        </li>
        <li>
          <a href="/courses/operating-systems/memory-leak">Rò rỉ bộ nhớ</a> và <a href="/courses/operating-systems/garbage-collection">Garbage
          collection</a>: GC thrash trước khi OOM.
        </li>
        <li>
          <a href="/courses/api-security/file-upload">Upload file</a>: presigned URL, multipart.
        </li>
        <li>
          <a href="/courses/infrastructure-devops/prometheus-grafana">Prometheus &amp; Grafana</a>: metric và alert cho phần vận hành.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'data-export',
  section: 'capstone',
  order: 922,
  level: 'Middle',
  title: 'Xuất 5 triệu dòng ra CSV mà không làm sập API',
  short: 'OOM, OFFSET chậm dần, khoá replica: streaming, keyset, job nền',
  summary:
    'Code ngây thơ nạp hết vào RAM rồi OOM; chuyển sang stream với cursor/keyset, chạy trên replica, job nền + link tải S3, giới hạn đồng thời và tiến độ cho người dùng.',
  code: [
    { name: 'export', lang: 'go', source: '', variants: EXPORT, caption: 'Nạp hết, OFFSET, keyset, cursor, stream đồng bộ' },
    { name: 'job', lang: 'go', source: '', variants: JOB, caption: 'Job nền: tạo job, worker → gzip → S3 multipart, presigned link' },
    { name: 'export.sql', lang: 'sql', source: SQL, caption: 'Index, các câu đọc theo lô, bảng exports, giám sát replica' },
  ],
  inputs: [
    {
      key: 'method',
      label: 'Cách đọc dữ liệu',
      type: 'select',
      options: [
        { value: 'offset', label: 'Lô LIMIT/OFFSET' },
        { value: 'keyset', label: 'Keyset (id > last) + stream' },
        { value: 'cursor', label: 'Cursor phía server (1 query)' },
      ],
    },
    { key: 'rows', label: 'Số dòng (triệu)', type: 'range', min: 1, max: 10, step: 1, hint: 'Pod 1 GiB chết khi nạp hết từ ~0,7 triệu dòng' },
    {
      key: 'mode',
      label: 'Cách giao file',
      type: 'select',
      options: [
        { value: 'sync', label: 'Stream đồng bộ trong request' },
        { value: 'async', label: 'Job nền + S3 + link tải' },
      ],
    },
    { key: 'replica', label: 'Đọc từ replica', type: 'toggle', hint: 'Tắt: việc xuất chạy trên primary' },
  ],
  defaults: { method: 'keyset', rows: 5, mode: 'async', replica: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Request, người dùng' },
    { tone: 'kernel', label: 'Postgres' },
    { tone: 'ok', label: 'Ổn, cách đang dùng' },
    { tone: 'danger', label: 'OOM, lỗi, OFFSET' },
    { tone: 'hw', label: 'RabbitMQ, S3' },
    { tone: 'dns', label: 'Worker' },
    { tone: 'net', label: 'Cursor, LB' },
  ],
};

export default lesson;
