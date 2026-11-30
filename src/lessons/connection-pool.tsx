import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Packet, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type CState = 'opening' | 'idle' | 'busy' | 'bad' | 'leak';

interface Conn {
  id: number;
  pid: number;
  st: CState;
  by: string;
  /** tick (25 ms) mà kết nối được trả lại */
  until: number;
  /** thời điểm (ms) bắt đầu bị giữ */
  since: number;
}

interface Waiter {
  name: string;
  arrive: number;
}

interface S {
  phase: 'cost' | 'pool' | 'size';
  t: number;
  conns: Conn[];
  arrivals: string[];
  queue: Waiter[];
  done: number;
  timeouts: number;
  bad: number;
  served: number;
  sumWait: number;
  maxWait: number;
  cost: string[][];
  pk: { key: string; out: string; back: string } | null;
  hl: number[];
  appNote: string;
  sizeStep: number;
}

const TICK = 25;
const HOLD = 2; // 50 ms
const TIMEOUT = 4; // 100 ms
const ARR_TICKS = 6;
const PODS = 20;
const MAX_CONN = 100;

const POOL: CodeFile['variants'] = {
  go: {
    file: 'pool.go',
    source: `// pool.go: tạo MỘT pool cho cả tiến trình, lúc khởi động (pgxpool)
func newPool(ctx context.Context) (*pgxpool.Pool, error) { «pool»
	cfg, err := pgxpool.ParseConfig("postgres://app@db.internal/shop?sslmode=require") «pool»
	if err != nil {
		return nil, err
	}
	cfg.MaxConns = int32(envInt("PG_POOL_MAX", 4)) // N kết nối tối đa «pool,max»
	cfg.MaxConnIdleTime = 30 * time.Second // rảnh 30 s thì đóng bớt «pool,idle»
	return pgxpool.NewWithConfig(ctx, cfg) «pool»
}

// chờ mượn quá 100 ms → lỗi (pgx dùng deadline của context) «timeout»
func acquire(ctx context.Context) (*pgxpool.Conn, error) { «timeout»
	ctx, cancel := context.WithTimeout(ctx, 100*time.Millisecond) «timeout»
	defer cancel()
	return pool.Acquire(ctx) «timeout»
}

// Làm ấm: mở sẵn N kết nối trước khi nhận traffic
func warmUp(ctx context.Context, n int) { «warmup»
	conns := make([]*pgxpool.Conn, 0, n) «warmup»
	for range n { «warmup»
		if c, err := pool.Acquire(ctx); err == nil { «warmup»
			conns = append(conns, c) «warmup»
		} «warmup»
	} «warmup»
	for _, c := range conns { «warmup»
		c.Release() «warmup»
	} «warmup»
} «warmup»

// Theo dõi: tổng / rảnh / số lần phải chờ «metrics»
go func() { «metrics»
	for range time.Tick(5 * time.Second) { «metrics»
		st := pool.Stat() «metrics»
		metrics.Gauge("pg_pool", st.TotalConns(), st.IdleConns(), st.EmptyAcquireCount()) «metrics»
	} «metrics»
}() «metrics»
`,
  },
  node: {
    file: 'pool.ts',
    source: `// pool.ts: tạo MỘT pool cho cả tiến trình, lúc khởi động (node-postgres)
import { Pool, type PoolClient } from "pg";

export const pool = new Pool({ «pool»
  host: "db.internal", database: "shop", ssl: true, «pool»
  max: Number(process.env.PG_POOL_MAX ?? 4), // N kết nối tối đa «pool,max»
  connectionTimeoutMillis: 100, // chờ mượn quá 100 ms → lỗi «pool,timeout»
  idleTimeoutMillis: 30_000, // rảnh 30 s thì đóng bớt «pool,idle»
}); «pool»

// Làm ấm: mở sẵn N kết nối trước khi nhận traffic
export async function warmUp(n: number) { «warmup»
  const cs: PoolClient[] = await Promise.all(Array.from({ length: n }, () => pool.connect())); «warmup»
  cs.forEach((c) => c.release()); «warmup»
} «warmup»

// Theo dõi: tổng / rảnh / đang chờ
setInterval(() => metrics.gauge("pg_pool", { «metrics»
  total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount, «metrics»
}), 5000); «metrics»
`,
  },
  java: {
    file: 'PoolConfig.java',
    source: `// PoolConfig.java: tạo MỘT pool cho cả tiến trình, lúc khởi động (HikariCP)
@Bean
HikariDataSource dataSource(MeterRegistry registry) { «pool»
  int max = Integer.parseInt(System.getenv().getOrDefault("PG_POOL_MAX", "4")); «pool»
  HikariConfig cfg = new HikariConfig(); «pool»
  cfg.setJdbcUrl("jdbc:postgresql://db.internal/shop?sslmode=require"); «pool»
  cfg.setMaximumPoolSize(max); // N kết nối tối đa «pool,max»
  cfg.setConnectionTimeout(250); // chờ mượn quá hạn → lỗi (HikariCP tối thiểu 250 ms) «pool,timeout»
  cfg.setMinimumIdle(1); «pool,idle»
  cfg.setIdleTimeout(30_000); // rảnh 30 s thì đóng bớt «pool,idle»
  cfg.setMetricRegistry(registry); // Theo dõi: hikaricp_connections / _idle / _pending «metrics»
  return new HikariDataSource(cfg); «pool»
}

// Làm ấm: mở sẵn N kết nối trước khi nhận traffic
void warmUp(DataSource ds, int n) throws SQLException { «warmup»
  List<Connection> cs = new ArrayList<>(); «warmup»
  for (int i = 0; i < n; i++) cs.add(ds.getConnection()); «warmup»
  for (Connection c : cs) c.close(); // close() = trả về pool, không đóng thật «warmup»
} «warmup»
`,
  },
  csharp: {
    file: 'Pool.cs',
    source: `// Pool.cs: tạo MỘT pool cho cả tiến trình, lúc khởi động (Npgsql: pool nằm trong NpgsqlDataSource)
var max = int.Parse(Environment.GetEnvironmentVariable("PG_POOL_MAX") ?? "4");
var db = NpgsqlDataSource.Create(new NpgsqlConnectionStringBuilder { «pool»
    Host = "db.internal", Database = "shop", SslMode = SslMode.Require, «pool»
    MaxPoolSize = max, // N kết nối tối đa «pool,max»
    ConnectionIdleLifetime = 30, // rảnh 30 s thì đóng bớt «pool,idle»
}.ConnectionString); «pool»

// chờ mượn quá 100 ms → lỗi «timeout»
async Task<NpgsqlConnection> AcquireAsync() { «timeout»
    using var cts = new CancellationTokenSource(TimeSpan.FromMilliseconds(100)); «timeout»
    return await db.OpenConnectionAsync(cts.Token); «timeout»
}

// Làm ấm: mở sẵn N kết nối trước khi nhận traffic
async Task WarmUp(int n) { «warmup»
    var conns = await Task.WhenAll(Enumerable.Range(0, n) «warmup»
        .Select(_ => db.OpenConnectionAsync().AsTask())); «warmup»
    foreach (var c in conns) await c.DisposeAsync(); // Dispose = trả về pool «warmup»
} «warmup»

// Theo dõi: Npgsql phát metric db.client.connections.usage (idle/used) và .pending_requests «metrics»
builder.Services.AddOpenTelemetry().WithMetrics(m => m.AddMeter("Npgsql")); «metrics»
`,
  },
  rust: {
    file: 'pool.rs',
    source: `// pool.rs: tạo MỘT pool cho cả tiến trình, lúc khởi động (sqlx)
let max: u32 = std::env::var("PG_POOL_MAX").ok().and_then(|v| v.parse().ok()).unwrap_or(4);
let pool = PgPoolOptions::new() «pool»
    .max_connections(max) // N kết nối tối đa «pool,max»
    .acquire_timeout(Duration::from_millis(100)) // chờ mượn quá 100 ms → lỗi «pool,timeout»
    .idle_timeout(Duration::from_secs(30)) // rảnh 30 s thì đóng bớt «pool,idle»
    .connect("postgres://app@db.internal/shop?sslmode=require").await?; «pool»

// Làm ấm: mở sẵn N kết nối trước khi nhận traffic
async fn warm_up(pool: &PgPool, n: u32) -> sqlx::Result<()> { «warmup»
    let conns = try_join_all((0..n).map(|_| pool.acquire())).await?; «warmup»
    drop(conns); // drop = trả cả N kết nối về pool «warmup»
    Ok(())
} «warmup»

// Theo dõi: tổng / rảnh (sqlx không đếm người chờ: đo thêm thời gian acquire) «metrics»
let p = pool.clone(); «metrics»
tokio::spawn(async move { «metrics»
    let mut tick = tokio::time::interval(Duration::from_secs(5)); «metrics»
    loop { «metrics»
        tick.tick().await; «metrics»
        gauge!("pg_pool_total").set(p.size() as f64); «metrics»
        gauge!("pg_pool_idle").set(p.num_idle() as f64); «metrics»
    } «metrics»
}); «metrics»
`,
  },
};

const HANDLER: CodeFile['variants'] = {
  go: {
    file: 'handler.go',
    source: `// handler.go: mỗi request mượn 1 kết nối, xong việc trả lại
func getOrder(w http.ResponseWriter, r *http.Request) {
	conn, err := acquire(r.Context()) // mượn (hoặc xếp hàng chờ) «acquire»
	if err != nil {
		http.Error(w, err.Error(), http.StatusServiceUnavailable)
		return
	}
	defer conn.Release() // LUÔN trả lại khi hàm kết thúc, kể cả khi lỗi «release»
	if err := validate(r); err != nil { // R2, R6, R10… lỗi ở đây
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	rows, _ := conn.Query(r.Context(), «query»
		"SELECT * FROM orders WHERE id = $1", r.PathValue("id")) // ~50 ms «query»
	order, err := pgx.CollectOneRow(rows, pgx.RowToStructByName[Order]) «query»
	writeJSON(w, order, err)
}

// Bản rò rỉ (leak = bật): quên defer conn.Release()
func getOrderLeaky(w http.ResponseWriter, r *http.Request) { «leaky»
	conn, _ := acquire(r.Context()) «leaky»
	if err := validate(r); err != nil { // lỗi → return sớm… «leaky»
		http.Error(w, err.Error(), http.StatusBadRequest) «leaky»
		return «leaky»
	} «leaky»
	order, err := queryOrder(r.Context(), conn, r.PathValue("id")) «leaky»
	conn.Release() // …dòng này không bao giờ chạy «leaky,leak-release»
	writeJSON(w, order, err)
}
`,
  },
  node: {
    file: 'handler.ts',
    source: `// handler.ts: mỗi request mượn 1 kết nối, xong việc trả lại
export async function getOrder(req: Request, res: Response) {
  const client = await pool.connect(); // mượn (hoặc xếp hàng chờ) «acquire»
  try {
    validate(req); // R2, R6, R10… throw ở đây
    const r = await client.query( «query»
      "SELECT * FROM orders WHERE id = $1", [req.params.id]); // ~50 ms «query»
    res.json(r.rows[0]);
  } finally { «release»
    client.release(); // LUÔN trả lại, kể cả khi lỗi «release»
  }
}

// Bản rò rỉ (leak = bật): quên try/finally
export async function getOrderLeaky(req: Request, res: Response) { «leaky»
  const client = await pool.connect(); «leaky»
  validate(req); // throw → nhảy thẳng ra ngoài… «leaky»
  const r = await client.query(SQL, [req.params.id]); «leaky»
  client.release(); // …dòng này không bao giờ chạy «leaky,leak-release»
  res.json(r.rows[0]);
}
`,
  },
  java: {
    file: 'OrderController.java',
    source: `// OrderController.java: mỗi request mượn 1 kết nối, xong việc trả lại
@GetMapping("/orders/{id}")
Order getOrder(@PathVariable long id, HttpServletRequest req) throws SQLException {
  try (Connection c = dataSource.getConnection()) { // mượn (hoặc xếp hàng chờ) «acquire»
    validate(req); // R2, R6, R10… throw ở đây
    try (var ps = c.prepareStatement("SELECT * FROM orders WHERE id = ?")) { «query»
      ps.setLong(1, id); «query»
      return mapOrder(ps.executeQuery()); // ~50 ms «query»
    }
  } // try-with-resources: c.close() LUÔN trả kết nối về pool, kể cả khi lỗi «release»
}
// (JdbcTemplate cũng mượn/trả đúng như vậy bên trong mỗi lệnh)

// Bản rò rỉ (leak = bật): quên try-with-resources
Order getOrderLeaky(long id, HttpServletRequest req) throws SQLException { «leaky»
  Connection c = dataSource.getConnection(); «leaky»
  validate(req); // throw → nhảy thẳng ra ngoài… «leaky»
  Order o = queryOrder(c, id); «leaky»
  c.close(); // …dòng này không bao giờ chạy «leaky,leak-release»
  return o;
}
`,
  },
  csharp: {
    file: 'OrderEndpoints.cs',
    source: `// OrderEndpoints.cs: mỗi request mượn 1 kết nối, xong việc trả lại
app.MapGet("/orders/{id}", async (long id, HttpRequest req) => {
    await using var conn = await AcquireAsync(); // mượn (hoặc xếp hàng chờ) «acquire»
    Validate(req); // R2, R6, R10… throw ở đây
    await using var cmd = new NpgsqlCommand("SELECT * FROM orders WHERE id = $1", conn); «query»
    cmd.Parameters.AddWithValue(id); «query»
    await using var r = await cmd.ExecuteReaderAsync(); // ~50 ms «query»
    return Results.Ok(ReadOrder(r));
}); // hết scope: await using LUÔN Dispose → trả kết nối về pool, kể cả khi lỗi «release»

// Bản rò rỉ (leak = bật): quên using
async Task<IResult> GetOrderLeaky(long id, HttpRequest req) { «leaky»
    var conn = await AcquireAsync(); «leaky»
    Validate(req); // throw → nhảy thẳng ra ngoài… «leaky»
    var order = await QueryOrder(conn, id); «leaky»
    await conn.CloseAsync(); // …dòng này không bao giờ chạy «leaky,leak-release»
    return Results.Ok(order);
}
`,
  },
  rust: {
    file: 'handlers.rs',
    source: `// handlers.rs: mỗi request mượn 1 kết nối, xong việc trả lại (axum + sqlx)
async fn get_order(State(pool): State<PgPool>, Path(id): Path<i64>, headers: HeaderMap)
    -> Result<Json<Order>, AppError> {
    let mut conn = pool.acquire().await?; // mượn (hoặc xếp hàng chờ) «acquire»
    validate(&headers)?; // R2, R6, R10… lỗi ở đây
    let order = sqlx::query_as::<_, Order>("SELECT * FROM orders WHERE id = $1") «query»
        .bind(id).fetch_one(&mut *conn).await?; // ~50 ms «query»
    Ok(Json(order))
} // conn bị drop ở mọi lối ra (kể cả ?) → LUÔN tự trả về pool «release»

// Bản rò rỉ (leak = bật): tắt Drop của guard rồi định trả bằng tay
async fn get_order_leaky(pool: &PgPool, id: i64, headers: &HeaderMap) -> Result<Order, AppError> { «leaky»
    let mut conn = ManuallyDrop::new(pool.acquire().await?); // không còn tự trả «leaky»
    validate(headers)?; // lỗi → return sớm… «leaky»
    let order = fetch_order(&mut conn, id).await?; «leaky»
    drop(ManuallyDrop::into_inner(conn)); // …dòng này không bao giờ chạy «leaky,leak-release»
    Ok(order)
}
`,
  },
};

const CONNECT_TXT = `# Mở MỘT kết nối Postgres mới (cùng DC: RTT ≈ 1 ms)
TCP   SYN → SYN-ACK → ACK                         1 RTT
TLS   SSLRequest → 'S'                            1 RTT
TLS   ClientHello → ServerHello … Finished        1 RTT (TLS 1.3)
PG    StartupMessage(user=app, database=shop)
PG    ← AuthenticationSASL (SCRAM-SHA-256)        1 RTT
PG    SASLInitialResponse → SASLContinue          1 RTT
PG    SASLResponse → AuthenticationOk    (PBKDF2 4096 vòng)
PG    postmaster fork() một backend process mới  ~2 ms, 5–10 MB RAM
PG    ← ParameterStatus…, BackendKeyData, ReadyForQuery
      Tổng: 5 RTT + CPU ≈ 8.5 ms   (khác region RTT 30 ms: ~150 ms)

QUERY SELECT * FROM orders WHERE id = $1 (có index)   1 RTT + 0.3 ms
`;

function lineIn(src: string, needle: string, from = 1): number {
  const lines = src.split('\n');
  for (let i = from - 1; i < lines.length; i++) if (lines[i].includes(needle)) return i + 1;
  return 1;
}
const ref = (file: string, src: string) => (a: string, b?: string) =>
  b ? `${file}:${lineIn(src, a)}-${lineIn(src, b, lineIn(src, a))}` : `${file}:${lineIn(src, a)}`;
const ct = ref('connect.txt', CONNECT_TXT);

function num(v: unknown, def: number, lo: number, hi: number) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.max(lo, Math.min(hi, Math.round(n)));
}

function build(inputs: Record<string, unknown>) {
  const N = num(inputs.pool, 4, 2, 8);
  const rate = [40, 80, 120].includes(Number(inputs.rate)) ? Number(inputs.rate) : 80;
  const perTick = rate / 40;
  const leak = inputs.leak === true || inputs.leak === 'true';
  const L = (rate * HOLD * TICK) / 1000;

  const r = recorder<S>({
    phase: 'cost',
    t: 0,
    conns: [],
    arrivals: ['R1'],
    queue: [],
    done: 0,
    timeouts: 0,
    bad: 0,
    served: 0,
    sumWait: 0,
    maxWait: 0,
    cost: [],
    pk: null,
    hl: [],
    appNote: 'R1 cần nói chuyện với DB, chưa có kết nối nào',
    sizeStep: 0,
  });
  const s = r.state;

  /* ---------- Phần 1: giá của MỘT kết nối ---------- */
  r.step({
    title: 'Không có pool: mỗi request tự mở kết nối DB',
    note: (
      <>
        <p>
          Request <b>R1</b> tới API <code>GET /orders/:id</code>. Code cần chạy một câu SELECT rất nhanh (có index, ~0.3 ms trên DB). Nếu app
          không có pool, cách "ngây thơ" là mở kết nối mới, chạy query, rồi đóng.
        </p>
        <p>
          Nghe thì đơn giản. Nhưng một kết nối Postgres không chỉ là một socket: nó là cả một chuỗi bắt tay qua mạng, kèm một tiến trình mới trên
          server DB. Hãy đếm xem tốn bao nhiêu.
        </p>
      </>
    ),
    code: ct('Mở MỘT kết nối'),
    log: log.app('R1: GET /orders/42 → cần 1 kết nối DB'),
  });

  s.conns = [{ id: 1, pid: 4101, st: 'opening', by: 'R1', until: 0, since: 0 }];
  s.pk = { key: 'tcp', out: 'TCP SYN', back: 'SYN-ACK' };
  s.cost.push(['TCP handshake', '1', '1.0', '30']);
  s.appNote = 'R1 đang chờ kết nối được mở';
  r.step({
    title: 'Bắt tay TCP: 1 round-trip',
    note: (
      <p>
        Kernel gửi SYN, chờ SYN-ACK, rồi gửi ACK (xem bài <a href="#/lesson/tcp-handshake">TCP handshake</a>). Chưa có byte dữ liệu nào: chỉ để
        hai bên đồng ý mở kết nối. Trong cùng data center RTT khoảng 1 ms; app ở region khác DB thì 30 ms trở lên.
      </p>
    ),
    code: ct('TCP   SYN'),
    log: log.net('SYN → SYN-ACK → ACK (1 RTT)'),
  });

  s.pk = { key: 'tls', out: 'SSLRequest · ClientHello', back: 'ServerHello…Finished' };
  s.cost.push(['TLS (SSLRequest + 1.3)', '2', '2.5', '60.5']);
  r.step({
    title: 'TLS: thêm 2 round-trip và mã hoá',
    note: (
      <>
        <p>
          Postgres hỏi trước "có dùng SSL không?" (<code>SSLRequest</code>, 1 RTT), rồi mới bắt tay TLS 1.3 (1 RTT) với trao đổi khoá và kiểm
          tra chứng chỉ, tốn thêm CPU cho cả hai bên. Bài <a href="#/lesson/tls-handshake">TLS handshake</a> đi sâu phần này.
        </p>
        <p className="muted">Postgres 17 có <code>sslnegotiation=direct</code> để bỏ bớt round-trip SSLRequest.</p>
      </>
    ),
    code: ct('TLS   SSLRequest', 'TLS   ClientHello'),
    log: log.net('SSLRequest → S, TLS 1.3 handshake (2 RTT)'),
  });

  s.pk = { key: 'auth', out: 'Startup · SCRAM', back: 'AuthenticationOk' };
  s.cost.push(['Startup + SCRAM auth', '2', '3.0', '61']);
  r.step({
    title: 'Xác thực SCRAM-SHA-256: thêm 2 round-trip',
    note: (
      <p>
        App gửi tên user và database. Server trả lời "hãy xác thực bằng SCRAM", hai bên trao đổi nonce và bằng chứng mật khẩu qua 2 RTT. SCRAM
        cố tình chậm: mật khẩu được băm PBKDF2 4096 vòng để chống dò mật khẩu, mỗi lần đăng nhập tốn CPU thật.
      </p>
    ),
    code: ct('PG    StartupMessage', 'PG    SASLResponse'),
    log: log.net('StartupMessage, SASL x2 → AuthenticationOk (2 RTT)'),
  });

  s.pk = null;
  s.cost.push(['fork() backend + init', '0', '2.0', '2']);
  s.cost.push(['Tổng để có 1 kết nối', '5', '8.5', '153.5']);
  r.step({
    title: 'Postgres fork() một tiến trình riêng cho kết nối này',
    note: (
      <>
        <p>
          Mỗi kết nối Postgres = <b>một backend process</b> trên máy DB (pid 4101). Postmaster phải <code>fork()</code>, tiến trình mới nạp
          catalog cache, cấp bộ nhớ riêng (thường 5–10 MB, nhiều hơn nếu query dùng <code>work_mem</code>). Xong xuôi mới gửi{' '}
          <code>ReadyForQuery</code>.
        </p>
        <p>
          Cộng lại: khoảng <b>5 RTT + CPU ≈ 8.5 ms</b> trong cùng DC, khoảng <b>150 ms</b> nếu khác region. Chưa chạy được câu SQL nào.
        </p>
      </>
    ),
    code: ct('postmaster fork', 'Tổng: 5 RTT'),
    log: log.os('postmaster: fork() → backend pid 4101, ReadyForQuery'),
  });

  s.pk = { key: 'q', out: 'Query SELECT …', back: 'DataRow · Ready' };
  s.conns[0].st = 'busy';
  s.cost.push(['Câu query thật sự', '1', '1.3', '30.3']);
  s.appNote = 'R1 chạy query xong rồi đóng kết nối';
  r.step({
    title: 'Query chỉ tốn 1.3 ms, phần mở kết nối tốn 8.5 ms',
    note: (
      <>
        <p>
          Câu SELECT có index: 1 RTT + 0.3 ms. Vậy request này dành <b>~87% thời gian</b> để mở kết nối, rồi lại đóng nó đi (thêm Terminate,
          FIN, tiến trình backend thoát). Request sau lặp lại y hệt.
        </p>
        <p>
          Ở 500 request/giây, DB phải <code>fork()</code> 500 tiến trình mỗi giây và làm 500 lần SCRAM, CPU DB bận "chào hỏi" thay vì chạy
          query. Cách sửa hiển nhiên: <b>mở sẵn vài kết nối và dùng lại</b>.
        </p>
      </>
    ),
    code: ct('QUERY SELECT'),
    log: [log.app('R1: query 1.3 ms, tổng 9.8 ms'), log.warn('87% thời gian là mở kết nối')],
  });

  /* ---------- Phần 2: pool ---------- */
  s.pk = null;
  s.phase = 'pool';
  s.arrivals = [];
  s.appNote = '';
  s.conns = Array.from({ length: N }, (_, i) => ({ id: i + 1, pid: 4101 + i, st: 'opening' as CState, by: '', until: 0, since: 0 }));
  s.hl = s.conns.map((c) => c.id);
  r.step({
    title: `Tạo pool: tối đa ${N} kết nối, làm ấm lúc khởi động`,
    note: (
      <>
        <p>
          Pool được tạo <b>một lần</b> khi tiến trình khởi động (không phải mỗi request!). Pool giữ tối đa{' '}
          <b>N = {N}</b> kết nối. Hàm <code>warmUp</code> mở sẵn cả {N} kết nối, mỗi cái trả giá 8.5 ms như vừa thấy, nhưng chỉ trả{' '}
          <b>một lần</b> cho cả đời tiến trình.
        </p>
        <p>
          Hai tham số quan trọng: <b>acquire timeout</b> = 100 ms (chờ mượn quá lâu thì báo lỗi; node-postgres{' '}
          <code>connectionTimeoutMillis</code>, HikariCP <code>connectionTimeout</code>, sqlx <code>acquire_timeout</code>, Go/C# dùng deadline
          của context / CancellationToken) và <b>idle timeout</b> (đóng bớt kết nối rảnh lâu).
        </p>
      </>
    ),
    code: 'pool:@pool,@max,@timeout,@idle',
    log: log.app(`pool: max=${N}, connectionTimeout=100ms`),
  });

  for (const c of s.conns) c.st = 'idle';
  r.step({
    title: `${N} kết nối sẵn sàng: ${N} backend chờ trên DB`,
    note: (
      <p>
        Bên DB giờ có {N} backend process ở trạng thái <code>idle</code> (xem bằng <code>pg_stat_activity</code>). Bên app, mỗi kết nối nằm
        trong pool như một "chìa khoá": request nào cần DB thì <b>mượn</b> một chìa, xong thì <b>trả</b>. Mượn một kết nối rảnh gần như không
        tốn gì (vài micro giây), không có bắt tay nào nữa.
      </p>
    ),
    code: 'pool:@warmup',
    log: log.ok(`warmUp: ${N}/${N} kết nối idle`),
  });

  /* ---------- Phần 3: chạy tải ---------- */
  interface Req {
    id: number;
    name: string;
    arrive: number;
    bad: boolean;
  }
  const reqs: Req[] = [];
  const waiting: Req[] = [];
  let nextId = 1;
  let firstQueue = true;
  let firstTimeout = true;
  let firstLeak = true;
  let firstHand = true;
  let firstBad = true;
  const MAX_T = 16;

  for (let tk = 0; tk < MAX_T; tk++) {
    const t = tk * TICK;
    s.t = t;
    s.hl = [];
    const evRel: string[] = [];
    const evTo: string[] = [];
    const evArr: string[] = [];
    const evGot: { req: string; conn: number; wait: number }[] = [];
    const evLeak: { req: string; conn: number }[] = [];
    const evBad: string[] = [];

    // 1. trả kết nối
    for (const c of s.conns) {
      if ((c.st === 'busy' || c.st === 'bad') && c.until === tk) {
        if (c.st === 'busy') s.done++;
        evRel.push(`${c.by}→C${c.id}`);
        c.st = 'idle';
        c.by = '';
        s.hl.push(c.id);
      }
    }
    // 2. timeout
    for (let i = waiting.length - 1; i >= 0; i--) {
      if (tk - waiting[i].arrive >= TIMEOUT) {
        evTo.unshift(waiting[i].name);
        waiting.splice(i, 1);
        s.timeouts++;
      }
    }
    // 3. đến
    if (tk < ARR_TICKS) {
      for (let k = 0; k < perTick; k++) {
        const id = nextId++;
        const rq: Req = { id, name: `R${id}`, arrive: tk, bad: id % 4 === 2 };
        reqs.push(rq);
        waiting.push(rq);
        evArr.push(rq.name);
      }
    }
    // 4. cấp kết nối
    while (waiting.length) {
      const c = s.conns.find((x) => x.st === 'idle');
      if (!c) break;
      const rq = waiting.shift()!;
      const wait = (tk - rq.arrive) * TICK;
      s.served++;
      s.sumWait += wait;
      s.maxWait = Math.max(s.maxWait, wait);
      c.by = rq.name;
      c.since = t;
      s.hl.push(c.id);
      if (rq.bad) {
        s.bad++;
        evBad.push(rq.name);
        if (leak) {
          c.st = 'leak';
          c.until = -1;
          evLeak.push({ req: rq.name, conn: c.id });
        } else {
          c.st = 'bad';
          c.until = tk + 1;
        }
      } else {
        c.st = 'busy';
        c.until = tk + HOLD;
      }
      evGot.push({ req: rq.name, conn: c.id, wait });
    }
    s.arrivals = evArr;
    s.queue = waiting.map((w) => ({ name: w.name, arrive: w.arrive * TICK }));

    const busy = s.conns.filter((c) => c.st === 'busy' || c.st === 'bad').length;
    const leaked = s.conns.filter((c) => c.st === 'leak').length;
    const handed = evGot.filter((g) => g.wait > 0);

    // Tiêu đề
    const parts: string[] = [];
    if (evArr.length) parts.push(`${evArr.length} request mới`);
    if (evTo.length) parts.push(`${evTo.length} timeout`);
    if (evLeak.length) parts.push(`C${evLeak.map((l) => l.conn).join(', C')} bị rò`);
    if (waiting.length) parts.push(`${waiting.length} đang chờ`);
    else if (!evArr.length && evRel.length) parts.push(`trả ${evRel.length} kết nối`);
    if (!parts.length) parts.push(busy ? `${busy} kết nối đang bận` : 'pool rảnh');
    const title = `t = ${t} ms: ${parts.join(', ')}`;

    // Giải thích
    const paras: ReactNode[] = [];
    if (evArr.length)
      paras.push(
        <>
          Đến lúc này: <b>{evArr.join(', ')}</b>.{' '}
          {evGot.length ? (
            <>
              Được cấp ngay: {evGot.filter((g) => g.wait === 0).map((g) => `${g.req}→C${g.conn}`).join(', ') || 'không ai'}.
            </>
          ) : (
            <>Không còn kết nối rảnh nào.</>
          )}
        </>,
      );
    if (evRel.length)
      paras.push(
        <>
          Trả lại pool: {evRel.join(', ')} (lệnh trả chạy trong <code>finally</code> / <code>defer</code> / <code>using</code>). Kết nối không bị đóng, chỉ quay về trạng
          thái rảnh.
        </>,
      );
    if (handed.length) {
      paras.push(
        <>
          Kết nối vừa trả được giao ngay cho người đứng đầu hàng đợi: {handed.map((g) => `${g.req}→C${g.conn} (đã chờ ${g.wait} ms)`).join(', ')}.
          {firstHand && <> Thời gian chờ này cộng thẳng vào latency của request, dù DB không hề chậm.</>}
        </>,
      );
      firstHand = false;
    }
    if (waiting.length && firstQueue) {
      paras.push(
        <>
          <b>Pool cạn.</b> Cả {N - leaked} kết nối dùng được đều đang bận, nên lệnh mượn (acquire) không lỗi ngay mà đưa request vào{' '}
          <b>hàng đợi FIFO</b> bên trong pool. Request vẫn giữ socket HTTP của client, chỉ là chưa làm gì được.
        </>,
      );
      firstQueue = false;
    }
    if (evTo.length) {
      paras.push(
        <>
          <b>{evTo.join(', ')}</b> đã chờ đủ 100 ms mà chưa mượn được: lỗi <b>acquire timeout</b> (node-postgres:{' '}
          <code>timeout exceeded when trying to connect</code>).{' '}
          {firstTimeout && (
            <>
              Client nhận 503/500. Đây là cơ chế tự vệ: thà báo lỗi nhanh còn hơn để hàng đợi phình mãi, request chờ vài giây rồi client cũng
              bỏ đi (xem bài <a href="#/lesson/backpressure">Backpressure</a>).
            </>
          )}
        </>,
      );
      firstTimeout = false;
    }
    if (evBad.length && firstBad && !evLeak.length) {
      paras.push(
        <>
          {evBad.join(', ')} gửi dữ liệu sai, <code>validate()</code> báo lỗi. Nhờ <code>finally</code> (Go: <code>defer</code>, C#:{' '}
          <code>using</code>, Rust: drop), kết nối vẫn được trả ở tick sau.
        </>,
      );
      firstBad = false;
    }
    if (evLeak.length) {
      paras.push(
        <>
          <b>Rò rỉ!</b> {evLeak.map((l) => `${l.req} (C${l.conn})`).join(', ')} lỗi ở <code>validate()</code>. Bản code không trả kết nối ở nhánh lỗi
          (thiếu <code>finally</code> / <code>defer</code> / <code>using</code>) nên lệnh trả không bao giờ chạy: kết nối bị đánh dấu "đang
          mượn" <b>mãi mãi</b>.
          {firstLeak && <> Pool không biết request đã chết; nó chỉ thấy mình còn ít kết nối hơn.</>}
        </>,
      );
      firstLeak = false;
    }
    if (!paras.length) paras.push(<>Các query đang chạy, chưa có gì thay đổi trong pool.</>);

    let code = 'handler:@acquire';
    if (evTo.length) code = 'pool:@timeout';
    else if (evLeak.length) code = 'handler:@leaky';
    else if (handed.length || evRel.length) code = 'handler:@release';
    else if (evGot.length) code = 'handler:@query';

    const logs = [];
    if (evArr.length) logs.push(log.app(`t=${t}: đến ${evArr.join(' ')}`));
    for (const g of evGot) logs.push(log.os(`${g.req} mượn C${g.conn}${g.wait ? ` sau ${g.wait} ms chờ` : ''}`));
    for (const l of evLeak) logs.push(log.warn(`${l.req} throw, C${l.conn} không được trả`));
    for (const x of evTo) logs.push(log.warn(`${x}: timeout exceeded when trying to connect`));
    if (waiting.length) logs.push(log.app(`hàng đợi: ${waiting.length}`));

    r.step(
      {
        title,
        note: (
          <>
            {paras.map((p, i) => (
              <p key={i}>{p}</p>
            ))}
          </>
        ),
        code,
        log: logs,
      },
    );

    const anyBusy = s.conns.some((c) => c.st === 'busy' || c.st === 'bad');
    if (tk >= ARR_TICKS - 1 && !waiting.length && !anyBusy) break;
  }

  /* ---------- Sau đợt tải ---------- */
  s.arrivals = [];
  s.queue = [];
  const leaked = s.conns.filter((c) => c.st === 'leak');
  s.hl = leaked.map((c) => c.id);
  const avgWait = s.served ? Math.round(s.sumWait / s.served) : 0;
  r.step({
    title: leaked.length
      ? `Sau đợt tải: ${leaked.length}/${N} kết nối bị rò, không bao giờ quay lại`
      : `Sau đợt tải: ${s.done} xong, ${s.timeouts} timeout, pool về rảnh`,
    note: leaked.length ? (
      <>
        <p>
          Tải đã hết nhưng {leaked.map((c) => `C${c.id}`).join(', ')} vẫn "đang được mượn". Pool chỉ còn{' '}
          <b>
            {N - leaked.length}/{N}
          </b>{' '}
          kết nối dùng được. Bên DB, các backend tương ứng ở trạng thái <code>idle</code> với <code>state_change</code> ngày càng cũ. Cứ mỗi
          request lỗi lại mất thêm một kết nối; sau vài giờ pool về 0 và <b>mọi</b> request đều timeout, dù DB hoàn toàn khoẻ.
        </p>
        <p>
          Dấu hiệu: số request chờ mượn tăng dần, số kết nối rảnh = 0 lúc tải thấp. Khởi động lại app "chữa" được (vì vậy lỗi này hay bị bỏ
          qua). HikariCP có <code>leakDetectionThreshold</code> in stack trace chỗ mượn kết nối quá lâu. Ở mọi ngôn ngữ, luôn trả bằng{' '}
          <code>finally</code> / <code>defer</code> / <code>using</code> / try-with-resources, hoặc dùng API tự mượn-trả (<code>pool.query()</code>,
          JdbcTemplate, <code>fetch_one(&amp;pool)</code>).
        </p>
      </>
    ) : (
      <>
        <p>
          Kết quả: <b>{s.done}</b> request thành công, <b>{s.bad}</b> lỗi validate (đã trả kết nối đúng cách), <b>{s.timeouts}</b> timeout. Chờ
          trung bình {avgWait} ms, lâu nhất {s.maxWait} ms. Mọi kết nối quay về rảnh, sẵn sàng cho đợt sau.
        </p>
        <p>
          {s.timeouts
            ? `Timeout xảy ra vì tải vượt sức pool: ${rate} req/s × 50 ms cần khoảng ${L} kết nối, pool chỉ có ${N}.`
            : 'Không có timeout: pool đủ cho mức tải này.'}{' '}
          Bật <b>leak</b> trong Inputs để xem điều gì xảy ra khi quên <code>finally</code>.
        </p>
      </>
    ),
    code: leaked.length ? 'handler:@leak-release' : 'pool:@metrics',
    log: leaked.length
      ? log.warn(`pool: total=${N} idle=0..${N - leaked.length} leaked=${leaked.length}`)
      : log.ok(`done=${s.done} bad=${s.bad} timeout=${s.timeouts} avgWait=${avgWait}ms`),
  });

  /* ---------- Phần 4: định cỡ ---------- */
  s.phase = 'size';
  s.sizeStep = 1;
  s.hl = [];
  r.step({
    title: `Cần bao nhiêu kết nối? Little's law: ${rate} × 0.05 s = ${L}`,
    note: (
      <>
        <p>
          <b>Little's law</b>: số việc đang xử lý trung bình L = tốc độ đến λ × thời gian mỗi việc W. Ở đây λ = {rate} req/s, mỗi request giữ
          kết nối W = 50 ms → trung bình <b>{L} kết nối bận</b> cùng lúc.
        </p>
        <p>
          Pool N = {N}:{' '}
          {N < L
            ? 'nhỏ hơn L, nên hàng đợi chắc chắn tăng và timeout là không tránh khỏi.'
            : N === L
              ? 'vừa khít L. Tải dao động một chút là phải xếp hàng.'
              : 'lớn hơn L, có dư cho lúc tải dao động.'}{' '}
          Câu hỏi kinh điển: <i>pool 10, 100 request đồng thời, mỗi cái giữ 50 ms</i> → chạy thành 10 lượt, request cuối chờ ~450 ms. Nếu
          timeout 100 ms thì ~80 request bị lỗi.
        </p>
        <p className="muted">
          Mẹo lớn nhất không phải tăng N mà là giảm W: query nhanh hơn (index, bỏ <a href="#/lesson/n-plus-one">N+1</a>), không giữ kết nối
          trong lúc gọi HTTP sang service khác.
        </p>
      </>
    ),
    code: 'pool:@max',
    log: log.app(`L = ${rate} req/s × 50 ms = ${L} kết nối; pool = ${N}`),
  });

  s.sizeStep = 2;
  r.step({
    title: 'Pool to hơn không phải lúc nào cũng nhanh hơn',
    note: (
      <>
        <p>
          DB có 4 vCPU. 4 query thực sự chạy song song được; query thứ 5 trở đi chỉ là các tiến trình <b>tranh nhau</b> CPU, đĩa, khoá và
          bộ đệm. Biểu đồ (minh hoạ) cho thấy throughput tăng tới khoảng 8–10 kết nối rồi <b>giảm</b>: context switch, cache CPU bị xáo trộn,
          tranh chấp lock, mỗi backend lại ăn thêm RAM.
        </p>
        <p>
          Quy tắc kinh nghiệm (từ tài liệu HikariCP / Postgres wiki): <code>kết nối ≈ số core × 2 + số đĩa</code>. Với DB 4 core SSD: khoảng
          9–10 kết nối <b>cho toàn bộ cụm</b>, không phải cho mỗi instance. Đo bằng load test rồi chỉnh.
        </p>
      </>
    ),
    code: 'pool:@max',
    log: log.app('DB 4 vCPU: throughput đỉnh ở ~9 kết nối'),
  });

  s.sizeStep = 3;
  const total = PODS * N;
  r.step({
    title: `${PODS} pod × ${N} = ${total} kết nối ${total > MAX_CONN ? `> max_connections ${MAX_CONN}` : `/ ${MAX_CONN}`}`,
    note: (
      <>
        <p>
          Pool nằm trong <b>mỗi</b> tiến trình. Scale app lên {PODS} pod (xem <a href="#/lesson/stateless-scaling">scale ngang</a>), mỗi pod{' '}
          {N} kết nối = <b>{total}</b> backend trên DB.{' '}
          {total > MAX_CONN ? (
            <>
              Vượt <code>max_connections = {MAX_CONN}</code>: pod mới khởi động nhận{' '}
              <code>FATAL: sorry, too many clients already</code>.
            </>
          ) : (
            <>Còn dưới <code>max_connections = {MAX_CONN}</code>, nhưng đã gấp nhiều lần con số tối ưu ~10 ở trên.</>
          )}
        </p>
        <p>
          Lời giải phổ biến: đặt <b>PgBouncer</b> (hoặc RDS Proxy, pgcat) giữa app và DB ở chế độ <i>transaction pooling</i>: hàng nghìn kết
          nối phía app được dồn vào vài chục kết nối thật tới DB, mỗi kết nối thật chỉ bị giữ trong lúc một transaction chạy.
        </p>
      </>
    ),
    code: 'pool:@max',
    log: total > MAX_CONN ? log.warn(`FATAL: sorry, too many clients already (${total}>${MAX_CONN})`) : log.app(`${total}/${MAX_CONN} kết nối`),
  });

  s.sizeStep = 4;
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Mở kết nối DB tốn 5 RTT + fork tiến trình, nên app giữ một <b>pool</b>: mượn khi cần, <b>luôn</b> trả trong <code>finally</code>. Pool
          cạn thì request xếp hàng; chờ quá <code>connectionTimeout</code> thì lỗi nhanh. Kết nối rò rỉ làm pool chết dần. Kích thước pool tính
          theo Little's law và theo số core của DB, nhân với số instance app.
        </p>
        <p>
          Thử đổi <b>pool size</b>, <b>tốc độ request</b> và bật <b>leak</b> trong Inputs. Bài tiếp theo: <a href="#/lesson/n-plus-one">N+1
          query</a>, thủ phạm hay gặp làm mỗi request giữ kết nối quá lâu.
        </p>
      </>
    ),
    log: log.ok('pool = tái sử dụng kết nối đắt tiền'),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CONN_TONE: Record<CState, Tone> = { opening: 'kernel', idle: 'ok', busy: 'app', bad: 'dns', leak: 'danger' };

function Chip({ text, tone }: { text: string; tone: Tone }) {
  return (
    <span
      className={`tone-${tone}`}
      style={{
        display: 'inline-block',
        fontFamily: 'var(--mono)',
        fontSize: 11,
        lineHeight: '18px',
        padding: '0 6px',
        margin: '0 4px 4px 0',
        borderRadius: 9,
        border: '1.3px solid var(--tone)',
        background: 'var(--tone-bg)',
        whiteSpace: 'nowrap',
      }}
    >
      {text}
    </span>
  );
}

function Row({ x, y, w, tone, text, active }: { x: number; y: number; w: number; tone: Tone; text: string; active?: boolean }) {
  return (
    <g className={`fit-box tone-${tone}`} transform={`translate(${x},${y})`}>
      <rect className="fit-frame" width={w} height={27} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: active ? 2.6 : 1.3 }} />
      <text x={9} y={18} className="mono" fontSize={11.5}>
        {text}
      </text>
    </g>
  );
}

const CHART = [
  [1, 900],
  [2, 1750],
  [4, 3300],
  [8, 4300],
  [10, 4350],
  [16, 4100],
  [32, 3500],
  [64, 2700],
  [128, 1800],
];

function tpsAt(n: number) {
  for (let i = 0; i < CHART.length - 1; i++) {
    const [a, b] = CHART[i];
    const [c, d] = CHART[i + 1];
    if (n >= a && n <= c) return b + ((n - a) / (c - a)) * (d - b);
  }
  return CHART[CHART.length - 1][1];
}

function SizeChart({ n }: { n: number }) {
  const x0 = 540;
  const x1 = 920;
  const y0 = 500;
  const y1 = 418;
  const X = (v: number) => x0 + (Math.log2(v) / 7) * (x1 - x0);
  const Y = (v: number) => y0 - (v / 4500) * (y0 - y1);
  const d = CHART.map(([a, b], i) => `${i ? 'L' : 'M'}${X(a).toFixed(1)},${Y(b).toFixed(1)}`).join(' ');
  return (
    <g>
      <rect x={490} y={382} width={450} height={150} rx={10} className="tone-muted" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.3 }} />
      <text x={502} y={402} fontSize={14}>
        Throughput DB 4 vCPU theo số kết nối (minh hoạ)
      </text>
      <line x1={x0} y1={y0} x2={x1} y2={y0} style={{ stroke: 'var(--line-2)' }} />
      <line x1={x0} y1={y0} x2={x0} y2={y1 - 4} style={{ stroke: 'var(--line-2)' }} />
      <text x={x0 - 6} y={y1 + 4} fontSize={11} textAnchor="end" className="mono">
        tps
      </text>
      <path d={d} className="tone-app" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.2 }} />
      <rect x={X(8)} y={y1 - 4} width={X(10) - X(8)} height={y0 - y1 + 4} className="tone-ok" style={{ fill: 'var(--tone)', opacity: 0.18 }} />
      {[1, 4, 10, 32, 128].map((v) => (
        <text key={v} x={X(v)} y={y0 + 14} fontSize={11} textAnchor="middle" className="mono">
          {v}
        </text>
      ))}
      <circle cx={X(n)} cy={Y(tpsAt(n))} r={5} className="tone-danger" style={{ fill: 'var(--tone)' }} />
      <text x={X(10) + 6} y={y0 - 8} fontSize={12} className="tone-ok" style={{ fill: 'var(--tone)' }}>
        đỉnh ≈ core × 2
      </text>
      <text x={x1} y={y0 + 27} fontSize={11.5} textAnchor="end" style={{ fill: 'var(--muted)' }}>
        số kết nối (log₂) · chấm đỏ = pool của bạn
      </text>
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const N = num(inputs.pool, 4, 2, 8);
  const rate = [40, 80, 120].includes(Number(inputs.rate)) ? Number(inputs.rate) : 80;
  const leakOn = inputs.leak === true || inputs.leak === 'true';
  const L = (rate * HOLD * TICK) / 1000;
  const pool = s.phase !== 'cost';
  const idle = s.conns.filter((c) => c.st === 'idle').length;
  const busy = s.conns.filter((c) => c.st === 'busy' || c.st === 'bad').length;
  const leaked = s.conns.filter((c) => c.st === 'leak').length;
  const rowY = (i: number) => 96 + i * 33;

  const poolText = (c: Conn) => {
    switch (c.st) {
      case 'opening':
        return `C${c.id} · đang mở (TCP+TLS+auth)`;
      case 'idle':
        return `C${c.id} · rảnh`;
      case 'busy':
        return `C${c.id} · ${c.by} đang query · còn ${(c.until * TICK - s.t)} ms`;
      case 'bad':
        return `C${c.id} · ${c.by} lỗi validate → trả`;
      case 'leak':
        return `C${c.id} · ${c.by} giữ mãi (rò rỉ!)`;
    }
  };
  const dbText = (c: Conn) => {
    switch (c.st) {
      case 'opening':
        return `pid ${c.pid} · fork, xác thực…`;
      case 'idle':
        return `pid ${c.pid} · idle`;
      case 'busy':
        return `pid ${c.pid} · active: SELECT`;
      case 'bad':
        return `pid ${c.pid} · idle`;
      case 'leak':
        return `pid ${c.pid} · idle ${Math.max(0, s.t - c.since)} ms, không ai dùng`;
    }
  };

  return (
    <Stage label="Mô phỏng connection pool">
      <Label x={20} y={30} size={18} weight={700}>
        {pool ? `Connection pool · max ${N} · ${rate} req/s · leak ${leakOn ? 'bật' : 'tắt'}` : 'Không có pool: mở kết nối cho từng request'}
      </Label>
      {pool && (
        <Label x={940} y={30} size={14} anchor="end" tone="muted" mono>
          t = {s.t} ms
        </Label>
      )}

      {/* App */}
      <Box
        x={20}
        y={48}
        w={270}
        h={320}
        title={pool ? 'App server (Node.js)' : 'App (không pool)'}
        sub={pool ? `${rate} req/s · giữ kết nối 50 ms` : 'mở → query → đóng'}
        tone="app"
        active={s.arrivals.length > 0 || s.queue.length > 0}
      />
      <Html x={30} y={94} w={250} h={266}>
        <div style={{ fontSize: 13.5, lineHeight: 1.3 }}>
          {pool ? (
            <>
              <div style={{ color: 'var(--muted)' }}>Mới đến</div>
              <div style={{ minHeight: 24 }}>
                {s.arrivals.length ? s.arrivals.map((a) => <Chip key={a} text={a} tone="app" />) : <span style={{ color: 'var(--muted)' }}>—</span>}
              </div>
              <div style={{ color: 'var(--muted)', marginTop: 4 }}>Chờ kết nối (hàng đợi FIFO)</div>
              <div style={{ minHeight: 70 }}>
                {s.queue.length ? (
                  s.queue.map((q) => <Chip key={q.name} text={`${q.name} ${s.t - q.arrive}ms`} tone={s.t - q.arrive >= 75 ? 'danger' : 'kernel'} />)
                ) : (
                  <span style={{ color: 'var(--muted)' }}>(trống)</span>
                )}
              </div>
              <div style={{ marginTop: 6, fontFamily: 'var(--mono)', fontSize: 12, lineHeight: '20px' }}>
                <div style={{ color: 'var(--c-ok)' }}>✓ xong: {s.done}</div>
                <div style={{ color: 'var(--c-dns)' }}>⚠ lỗi validate: {s.bad}</div>
                <div style={{ color: 'var(--c-danger)' }}>✗ timeout chờ pool: {s.timeouts}</div>
                <div style={{ color: 'var(--muted)' }}>
                  chờ tb {s.served ? Math.round(s.sumWait / s.served) : 0} ms · max {s.maxWait} ms
                </div>
              </div>
            </>
          ) : (
            <>
              <div style={{ marginBottom: 6 }}>
                <Chip text="R1 GET /orders/42" tone="app" />
              </div>
              <div>{s.appNote}</div>
              <div style={{ marginTop: 10, color: 'var(--muted)' }}>Mỗi request sau đó lặp lại toàn bộ quá trình này.</div>
            </>
          )}
        </div>
      </Html>

      {/* Pool */}
      {pool ? (
        <>
          <Wire from={[290, 210]} to={[310, 210]} tone="app" active={s.arrivals.length > 0} />
          <Box
            x={310}
            y={48}
            w={300}
            h={320}
            title={`Pool · max ${N}`}
            sub={`rảnh ${idle} · bận ${busy}${leaked ? ` · rò ${leaked}` : ''} · chờ ${s.queue.length}`}
            tone="kernel"
            active={s.queue.length > 0}
          />
          {s.conns.map((c, i) => (
            <g key={c.id}>
              <Row x={322} y={rowY(i)} w={276} tone={CONN_TONE[c.st]} text={poolText(c)} active={s.hl.includes(c.id)} />
              <Wire from={[598, rowY(i) + 13]} to={[642, rowY(i) + 13]} tone={c.st === 'leak' ? 'danger' : 'kernel'} active={c.st === 'busy'} dashed={c.st === 'opening'} />
            </g>
          ))}
        </>
      ) : (
        <>
          <Wire from={[290, 210]} to={[630, 210]} tone="net" active={!!s.pk} />
          {s.pk && (
            <>
              <Packet key={`${s.pk.key}-o`} x={470} y={180} layers={[{ text: `→ ${s.pk.out}`, tone: 'net' }]} />
              <Packet key={`${s.pk.key}-b`} x={450} y={246} layers={[{ text: `← ${s.pk.back}`, tone: 'kernel' }]} />
            </>
          )}
        </>
      )}

      {/* DB */}
      <Box
        x={630}
        y={48}
        w={310}
        h={320}
        title="PostgreSQL"
        sub={s.phase === 'size' ? '4 vCPU · max_connections = 100' : `${s.conns.length} backend process · 4 vCPU`}
        tone="hw"
        active={busy > 0 || (!pool && !!s.pk)}
      />
      {s.conns.map((c, i) => (
        <Row key={c.id} x={642} y={rowY(i)} w={286} tone={c.st === 'busy' ? 'app' : c.st === 'leak' ? 'danger' : c.st === 'opening' ? 'kernel' : 'hw'} text={dbText(c)} />
      ))}

      {/* Dưới */}
      {!pool ? (
        <Html x={20} y={382} w={920} h={150}>
          <div className="minitable tone-net" style={{ padding: '4px 10px', height: '100%' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 70px 110px 110px', fontSize: 13, color: 'var(--muted)', borderBottom: '1px solid var(--line-2)' }}>
              <span>Chi phí của 1 kết nối mới</span>
              <span>RTT</span>
              <span>RTT = 1 ms</span>
              <span>RTT = 30 ms</span>
            </div>
            {s.cost.length === 0 && <div style={{ color: 'var(--muted)', marginTop: 6 }}>(chưa gửi gói nào)</div>}
            {s.cost.map((row, i) => {
              const tot = row[0].startsWith('Tổng');
              const q = row[0].startsWith('Câu');
              return (
                <div
                  key={i}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 70px 110px 110px',
                    fontFamily: 'var(--mono)',
                    fontSize: 12,
                    lineHeight: '19px',
                    fontWeight: tot || i === s.cost.length - 1 ? 700 : 400,
                    color: tot ? 'var(--c-danger)' : q ? 'var(--c-ok)' : undefined,
                  }}
                >
                  <span>{row[0]}</span>
                  <span>{row[1]}</span>
                  <span>{row[2]} ms</span>
                  <span>{row[3]} ms</span>
                </div>
              );
            })}
          </div>
        </Html>
      ) : (
        <>
          <Html x={20} y={382} w={450} h={150}>
            <div className="minitable tone-app" style={{ padding: '6px 10px', height: '100%', fontSize: 13.5, lineHeight: 1.35 }}>
              {s.phase === 'size' && s.sizeStep >= 3 ? (
                <>
                  <div style={{ fontWeight: 700 }}>Tổng kết nối tới DB = số pod × pool</div>
                  <div style={{ fontFamily: 'var(--mono)', fontSize: 13, margin: '4px 0' }}>
                    {PODS} × {N} = <b style={{ color: PODS * N > MAX_CONN ? 'var(--c-danger)' : 'var(--c-ok)' }}>{PODS * N}</b> / max_connections {MAX_CONN}
                  </div>
                  <div>
                    Có PgBouncer (transaction pooling): app mở {PODS * N} kết nối tới PgBouncer, PgBouncer chỉ giữ ~10 kết nối thật tới DB.
                  </div>
                </>
              ) : (
                <>
                  <div style={{ fontWeight: 700 }}>Little's law: L = λ × W</div>
                  <div style={{ fontFamily: 'var(--mono)', fontSize: 12.5, margin: '4px 0' }}>
                    {rate} req/s × 0.05 s = {L} kết nối bận (trung bình)
                  </div>
                  <div>
                    Pool {N}{leaked ? ` (còn ${N - leaked} dùng được)` : ''}:{' '}
                    <b style={{ color: N - leaked < L ? 'var(--c-danger)' : N - leaked === L ? 'var(--c-kernel)' : 'var(--c-ok)' }}>
                      {N - leaked < L ? 'thiếu → hàng đợi dài, timeout' : N - leaked === L ? 'vừa khít, dễ phải chờ' : 'đủ, còn dư'}
                    </b>
                  </div>
                  <div style={{ color: 'var(--muted)', fontSize: 12.5, marginTop: 2 }}>
                    connectionTimeout = 100 ms · mỗi tick = 25 ms · R2, R6, R10… gửi dữ liệu sai
                  </div>
                </>
              )}
            </div>
          </Html>
          {s.phase === 'size' && s.sizeStep >= 2 ? (
            <SizeChart n={N} />
          ) : (
            <Html x={490} y={382} w={450} h={150}>
              <div className="minitable tone-kernel" style={{ padding: '6px 10px', height: '100%', fontSize: 13.5, lineHeight: 1.35 }}>
                <div style={{ fontWeight: 700, marginBottom: 4 }}>Vòng đời một lần mượn</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                  <Pill2 tone="app" text="connect()" />→<Pill2 tone="ok" text="có kết nối rảnh?" />→<Pill2 tone="app" text="query" />→
                  <Pill2 tone="kernel" text="release()" />
                </div>
                <div style={{ marginTop: 6 }}>
                  Không có kết nối rảnh → <b>xếp hàng</b>. Chờ quá 100 ms → <b style={{ color: 'var(--c-danger)' }}>lỗi timeout</b>. Quên{' '}
                  <code>release()</code> → kết nối <b style={{ color: 'var(--c-danger)' }}>rò rỉ</b>.
                </div>
              </div>
            </Html>
          )}
        </>
      )}
    </Stage>
  );
}

function Pill2({ text, tone }: { text: string; tone: Tone }) {
  return <Chip text={text} tone={tone} />;
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần connection pool?</h2>
      <p>
        Một kết nối database là thứ đắt: bắt tay TCP, TLS, xác thực (SCRAM), và với Postgres là cả một <b>tiến trình</b> mới trên máy DB. Trong
        cùng data center mất vài ms, khác region mất hàng trăm ms, trong khi một query có index chỉ tốn chưa tới 1 ms. Mở rồi đóng cho mỗi
        request nghĩa là phần lớn thời gian và CPU của DB dành cho việc "chào hỏi".
      </p>
      <p>
        Pool mở sẵn một số kết nối và cho request <b>mượn</b>. Chi phí mở được chia cho hàng triệu request. Đồng thời pool còn là một{' '}
        <b>giới hạn đồng thời</b>: dù app nhận 10.000 request cùng lúc, DB chỉ thấy tối đa N query.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>acquire / connect()</b>: có kết nối rảnh thì lấy ngay; chưa đủ max thì mở thêm; đủ max thì xếp hàng chờ.
        </li>
        <li>
          <b>release()</b>: trả kết nối về pool (không đóng). Nếu có người đang chờ, giao ngay cho người đầu hàng.
        </li>
        <li>
          <b>acquire timeout</b> (<code>connectionTimeoutMillis</code>, HikariCP <code>connectionTimeout</code>): chờ quá lâu thì báo lỗi, để
          request thất bại nhanh thay vì treo.
        </li>
        <li>
          <b>idle timeout / max lifetime</b>: đóng kết nối rảnh lâu, thay kết nối sống quá lâu (tránh bị firewall/NAT cắt ngầm, cân bằng lại sau
          failover).
        </li>
        <li>
          <b>validation</b>: kiểm tra kết nối còn sống trước khi giao (ping, <code>SELECT 1</code>) hoặc dựa vào lỗi để loại bỏ.
        </li>
      </ul>

      <h2>Định cỡ pool</h2>
      <p>
        <b>Little's law</b>: kết nối bận trung bình = tốc độ request × thời gian giữ kết nối. 200 req/s × 20 ms = 4 kết nối. Pool nên lớn hơn
        con số này một chút để hấp thụ dao động, nhưng không cần lớn hơn nhiều.
      </p>
      <p>
        <b>Trả lời câu hỏi tự kiểm tra:</b> pool 10, 100 request đồng thời, mỗi request giữ kết nối 50 ms. 10 request đầu chạy ngay, 90 request
        còn lại xếp hàng; chúng được phục vụ theo 9 lượt nữa, request cuối chờ ~450 ms rồi mới bắt đầu query. Với acquire timeout 100 ms, chỉ
        khoảng 20–30 request thành công, phần còn lại nhận lỗi. Tăng pool lên 100 không giải quyết được nếu DB chỉ có 8 core: 100 query sẽ
        tranh nhau CPU và mỗi query chậm hơn. Cách đúng: giảm thời gian giữ kết nối, giới hạn đồng thời ở tầng trên (rate limit, queue), hoặc
        tăng sức DB.
      </p>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Không pool</th>
            <th>Pool trong app</th>
            <th>PgBouncer (transaction mode)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Chi phí mỗi request</td>
            <td>5 RTT + fork</td>
            <td>~0 (mượn từ RAM)</td>
            <td>~0 + 1 hop mạng tới proxy</td>
          </tr>
          <tr>
            <td>Số kết nối tới DB</td>
            <td>= số request đồng thời</td>
            <td>số instance × max</td>
            <td>cố định, nhỏ (vd 20)</td>
          </tr>
          <tr>
            <td>Hợp với</td>
            <td>script chạy một lần</td>
            <td>ít instance, tải ổn định</td>
            <td>nhiều pod, serverless, autoscale</td>
          </tr>
          <tr>
            <td>Lưu ý</td>
            <td>DB quá tải vì fork</td>
            <td>nhân với số pod khi scale</td>
            <td>không dùng được session state: SET, advisory lock, prepared statement kiểu cũ</td>
          </tr>
        </tbody>
      </table>
      <p>
        Quy tắc kinh nghiệm của HikariCP: <code>connections = (core_count × 2) + effective_spindle_count</code>. Đó là con số cho{' '}
        <b>toàn bộ</b> lượng kết nối tới DB, sau đó chia cho số instance app.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Rò rỉ kết nối</b>: quên <code>release()</code> ở nhánh lỗi. Luôn dùng <code>try/finally</code>, hoặc API tự trả như{' '}
          <code>pool.query()</code>, <code>using</code> trong C#, try-with-resources trong Java.
        </li>
        <li>
          <b>Giữ kết nối trong lúc làm việc khác</b>: mở transaction, gọi HTTP sang service thanh toán 2 giây, rồi mới commit. Kết nối bị khoá 2
          giây, và Postgres thấy session <code>idle in transaction</code> (chặn VACUUM, xem bài <a href="#/lesson/mvcc">MVCC</a>).
        </li>
        <li>
          <b>Tạo pool trong handler</b>: <code>new Pool()</code> mỗi request = không có pool, còn tệ hơn vì không đóng.
        </li>
        <li>
          <b>Pool quá to</b> để "chắc ăn": dời điểm nghẽn từ app sang DB, mọi query đều chậm, khó chẩn đoán hơn.
        </li>
        <li>
          <b>Acquire timeout quá dài</b> (30 s mặc định ở nhiều thư viện): khi DB chậm, request treo hàng loạt, thread/memory app cạn kiệt. Đặt
          ngắn và kết hợp <a href="#/lesson/circuit-breaker">circuit breaker</a>.
        </li>
        <li>
          <b>Retry ngay khi timeout</b>: càng làm hàng đợi dài thêm; dùng <a href="#/lesson/retry-backoff">backoff + jitter</a>.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`-- Postgres: các kết nối hiện có và trạng thái
SELECT pid, usename, application_name, state, now() - state_change AS since, query
FROM pg_stat_activity WHERE datname = 'shop' ORDER BY since DESC;

SHOW max_connections;
SELECT count(*) FROM pg_stat_activity;          -- đang dùng bao nhiêu

-- Đo chi phí mở kết nối (mỗi lần pgbench tạo kết nối mới: -C)
pgbench -c 10 -T 30 -S shop        # dùng lại kết nối
pgbench -c 10 -T 30 -S -C shop     # mở kết nối mới cho mỗi transaction

-- PgBouncer
psql -p 6432 pgbouncer -c "SHOW POOLS;"   -- cl_waiting > 0 nghĩa là đang xếp hàng`}</code>
      </pre>
      <p>
        Ở phía app, đưa <code>totalCount</code>, <code>idleCount</code>, <code>waitingCount</code> (node-postgres) hoặc{' '}
        <code>hikaricp_connections_pending</code>, <code>hikaricp_connections_acquire_seconds</code> (Java) lên dashboard (bài{' '}
        <a href="#/lesson/prometheus-grafana">Prometheus &amp; Grafana</a>). Thời gian chờ pool tăng mà latency query trên DB không đổi: pool
        là điểm nghẽn hoặc đang rò rỉ.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'connection-pool',
  section: 'db',
  order: 511,
  level: 'Junior',
  title: 'Connection pool',
  short: 'Connection pool',
  summary: 'Mở kết nối DB rất đắt. Pool giữ sẵn kết nối, request mượn rồi trả; pool cạn thì request phải xếp hàng và timeout.',
  code: [
    { name: 'handler', lang: 'go', source: '', variants: HANDLER, caption: 'Mượn và trả kết nối trong mỗi request' },
    { name: 'pool', lang: 'go', source: '', variants: POOL, caption: 'Cấu hình pool, làm ấm và theo dõi' },
    { name: 'connect.txt', lang: 'text', source: CONNECT_TXT, caption: 'Những gì xảy ra khi mở 1 kết nối mới' },
  ],
  inputs: [
    { key: 'pool', label: 'Pool size (max)', type: 'range', min: 2, max: 8, step: 1 },
    {
      key: 'rate',
      label: 'Tốc độ request',
      type: 'select',
      options: [
        { value: '40', label: '40 req/s (1 mỗi 25 ms)' },
        { value: '80', label: '80 req/s (2 mỗi 25 ms)' },
        { value: '120', label: '120 req/s (3 mỗi 25 ms)' },
      ],
    },
    { key: 'leak', label: 'Rò rỉ kết nối (quên finally)', type: 'toggle', hint: 'R2, R6, R10… throw và không trả kết nối' },
  ],
  defaults: { pool: 4, rate: '80', leak: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Request / kết nối đang chạy query' },
    { tone: 'ok', label: 'Kết nối rảnh trong pool' },
    { tone: 'kernel', label: 'Đang mở kết nối / hàng đợi' },
    { tone: 'net', label: 'Gói tin bắt tay' },
    { tone: 'dns', label: 'Request lỗi validate' },
    { tone: 'danger', label: 'Rò rỉ / timeout' },
    { tone: 'hw', label: 'Backend process trên DB' },
  ],
};

export default lesson;
