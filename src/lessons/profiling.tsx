import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Kind = 'json' | 'regex' | 'crypto' | 'db';

interface S {
  /** Số percentile đã hiện: 0 không, 1 p50, 2 +p95/p99, 3 +trung bình. */
  pct: number;
  after: boolean;
  cpu: number;
  lag: number;
  measuring: string;
  sample: null | { n: number; stack: string[] };
  samples: number;
  hot: string;
  trace: boolean;
  hl: string[];
}

const BUCKETS = ['≤10', '≤25', '≤50', '≤100', '≤250', '≤500', '≤1s', '≤2.5s', '>2.5s'];
const EDGES = [0, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000];
const BEFORE = [120, 380, 300, 110, 50, 20, 8, 10, 2];
const AFTER = [130, 400, 330, 120, 15, 4, 1, 0, 0];

/** Percentile theo kiểu histogram_quantile: nội suy tuyến tính trong bucket. */
function quantile(counts: number[], q: number) {
  const total = counts.reduce((a, b) => a + b, 0);
  const rank = q * total;
  let cum = 0;
  for (let i = 0; i < counts.length; i++) {
    if (cum + counts[i] >= rank) {
      const frac = counts[i] ? (rank - cum) / counts[i] : 0;
      return { i, frac, cumBefore: cum, cumAfter: cum + counts[i], value: Math.round(EDGES[i] + frac * (EDGES[i + 1] - EDGES[i])) };
    }
    cum += counts[i];
  }
  return { i: counts.length - 1, frac: 1, cumBefore: total, cumAfter: total, value: EDGES[counts.length] };
}
function mean(counts: number[]) {
  const mids = [5, 17.5, 37.5, 75, 175, 375, 750, 1750, 3000];
  const total = counts.reduce((a, b) => a + b, 0);
  return Math.round(counts.reduce((a, c, i) => a + c * mids[i], 0) / total);
}

/* Các stack mẫu (từ gốc lên lá, bỏ (root)) */
const STK: Record<string, string[]> = {
  A: ['exportOrders', 'Array.map', 'toDto', 'JSON.stringify'],
  B: ['exportOrders', 'Array.map', 'toDto', 'JSON.parse'],
  C: ['exportOrders', 'res.json', 'JSON.stringify'],
  G: ['(garbage collector)'],
  R: ['exportOrders', 'Array.filter', 'isValid', 'RegExp.test'],
  K: ['exportOrders', 'Array.map', 'toDto', 'sign', 'pbkdf2Sync'],
  I: ['(idle)'],
  P: ['Socket.onData', 'pg.parseDataRow'],
};
const SEQ: Record<Kind, string> = {
  json: 'RABABGAKBAGBABAGCCCI',
  regex: 'RRRRRRRGRRRRRRRRAACI',
  crypto: 'RKBKKKKKKBKKKKKKKKCI',
  db: 'IIIIIIIIIIIIIIPPBCII',
};
const TOTAL = 20;

const HOT: Record<Kind, string> = { json: 'JSON.parse / JSON.stringify', regex: 'RegExp.test', crypto: 'pbkdf2Sync', db: '(idle): chờ DB' };
const KIND_NAME: Record<Kind, string> = {
  json: 'deep clone bằng JSON',
  regex: 'regex backtracking',
  crypto: 'crypto đồng bộ',
  db: 'chờ DB (off-CPU)',
};
const CPU: Record<Kind, number> = { json: 99, regex: 100, crypto: 100, db: 3 };
const LAG: Record<Kind, number> = { json: 310, regex: 940, crypto: 1180, db: 1 };

function frameTone(name: string): Tone {
  if (name === '(root)' || name === '(idle)' || name === '(garbage collector)') return 'muted';
  if (['exportOrders', 'toDto', 'isValid', 'sign', 'loadOrders'].includes(name)) return 'app';
  if (name === 'pbkdf2Sync' || name.startsWith('pg.') || name.startsWith('Socket')) return 'hw';
  return 'kernel';
}

const ORDERS: CodeFile['variants'] = {
  go: {
    file: 'orders.go',
    source: `// orders.go: GET /orders/export (4 "nghi phạm"; Inputs chọn thủ phạm thật)
// regexp chuẩn của Go (RE2) không backtracking; regexp2 thì có, giống PCRE/Java/.NET «regex»
var emailRe = regexp2.MustCompile(\`^([a-z0-9]+\\.?)+@shop\\.vn$\`, regexp2.IgnoreCase) // lượng từ lồng nhau «regex»

func exportOrders(w http.ResponseWriter, r *http.Request) { «handler»
	timer := prometheus.NewTimer(latency.WithLabelValues("/orders/export")) // histogram Prometheus «handler,timer»
	defer timer.ObserveDuration() «handler,timer»
	rows, _ := loadOrders(r.Context(), r.URL.Query().Get("email")) «handler,load»
	out := []map[string]any{} «handler,process»
	for _, row := range rows { if isValid(row) { out = append(out, toDto(row)) } } «handler,process»
	json.NewEncoder(w).Encode(out) // encoding/json: reflection trên mọi field «handler,respond»
} «handler»

func loadOrders(ctx context.Context, email string) ([]Order, error) {
	rows, _ := db.Query(ctx, "SELECT * FROM orders WHERE customer_email = $1", email) «query»
	return pgx.CollectRows(rows, pgx.RowToStructByName[Order]) «query»
}
func isValid(o Order) bool {
	ok, _ := emailRe.MatchString(o.Contact) «regex»
	return ok
}
func toDto(o Order) map[string]any {
	b, _ := json.Marshal(o) // deep clone cả cột Items (JSONB) «json»
	var dto map[string]any; json.Unmarshal(b, &dto) «json»
	dto["sig"] = sign(o.ID)
	return dto
}
func sign(id int64) string {
	key := pbkdf2.Key([]byte(strconv.FormatInt(id, 10)), salt, 20000, 32, sha256.New) «crypto»
	return hex.EncodeToString(key) «crypto»
}
`,
  },
  node: {
    file: 'orders.ts',
    source: `// orders.ts: GET /orders/export (4 "nghi phạm"; Inputs chọn thủ phạm thật)
const EMAIL = /^([a-z0-9]+\\.?)+@shop\\.vn$/i;              // lượng từ lồng nhau «regex»

app.get("/orders/export", async (req, res) => { «handler»
  const end = latency.startTimer();                     // histogram Prometheus «handler,timer»
  const rows = await loadOrders(String(req.query.email)); «handler,load»
  const out = rows.filter(isValid).map(toDto); «handler,process»
  res.json(out);                                        // JSON.stringify bên trong «handler,respond»
  end(); «handler,timer»
}); «handler»

async function loadOrders(email: string) {
  return (await db.query("SELECT * FROM orders WHERE customer_email = $1", [email])).rows; «query»
}
function isValid(row: Order) {
  return EMAIL.test(row.contact); «regex»
}
function toDto(row: Order) {
  const dto = JSON.parse(JSON.stringify(row));          // deep clone cả cột items (JSONB) «json»
  dto.sig = sign(row.id);
  return dto;
}
function sign(id: number) {
  return crypto.pbkdf2Sync(String(id), SALT, 20000, 32, "sha256").toString("hex"); // chặn event loop «crypto»
}
`,
  },
  java: {
    file: 'OrderExportController.java',
    source: `// OrderExportController.java: GET /orders/export (4 "nghi phạm"; Inputs chọn thủ phạm thật)
@RestController
class OrderExportController {
  static final Pattern EMAIL = Pattern.compile("^([a-z0-9]+\\\\.?)+@shop\\\\.vn$", CASE_INSENSITIVE); // lượng từ lồng nhau «regex»
  private final JdbcTemplate jdbc; private final JsonMapper json;

  @Timed("http.server.duration") // Micrometer histogram → Prometheus «handler,timer»
  @GetMapping("/orders/export") «handler»
  List<Map<String, Object>> export(@RequestParam String email) { «handler»
    var rows = loadOrders(email); «handler,load»
    return rows.stream().filter(this::isValid).map(this::toDto).toList(); «handler,process»
  } // Jackson serialize kết quả sau khi return «handler,respond»

  List<Map<String, Object>> loadOrders(String email) {
    return jdbc.queryForList("SELECT * FROM orders WHERE customer_email = ?", email); «query»
  }
  boolean isValid(Map<String, Object> row) {
    return EMAIL.matcher((String) row.get("contact")).matches(); «regex»
  }
  Map<String, Object> toDto(Map<String, Object> row) {
    Map<String, Object> dto = json.readValue(json.writeValueAsString(row), Map.class); // deep clone cả cột items «json»
    dto.put("sig", sign((Long) row.get("id")));
    return dto;
  }
  @SneakyThrows String sign(long id) {
    var spec = new PBEKeySpec(String.valueOf(id).toCharArray(), SALT, 20000, 256); «crypto»
    return HexFormat.of().formatHex(SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded()); «crypto»
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: GET /orders/export (4 "nghi phạm"; Inputs chọn thủ phạm thật)
var emailRe = new Regex(@"^([a-z0-9]+\\.?)+@shop\\.vn$", RegexOptions.IgnoreCase); // lượng từ lồng nhau «regex»

app.MapGet("/orders/export", async (string email, NpgsqlDataSource db) => { «handler»
    using var timer = Latency.WithLabels("/orders/export").NewTimer(); // histogram Prometheus «handler,timer»
    var rows = await LoadOrders(db, email); «handler,load»
    var output = rows.Where(IsValid).Select(ToDto).ToList(); «handler,process»
    return Results.Json(output); // System.Text.Json serialize «handler,respond»
}); «handler»

async Task<List<Order>> LoadOrders(NpgsqlDataSource db, string mail) {
    await using var conn = await db.OpenConnectionAsync();
    var sql = "SELECT * FROM orders WHERE customer_email = @mail"; «query»
    return (await conn.QueryAsync<Order>(sql, new { mail })).ToList(); «query»
}
bool IsValid(Order o) => emailRe.IsMatch(o.Contact); «regex»
JsonNode ToDto(Order o) {
    var dto = JsonNode.Parse(JsonSerializer.Serialize(o))!; // deep clone cả cột Items (JSONB) «json»
    dto["sig"] = Sign(o.Id);
    return dto;
}
string Sign(long id) => Convert.ToHexString( «crypto»
    Rfc2898DeriveBytes.Pbkdf2(id.ToString(), Salt, 20000, HashAlgorithmName.SHA256, 32)); «crypto»
`,
  },
  rust: {
    file: 'orders.rs',
    source: `// orders.rs: GET /orders/export (4 "nghi phạm"; Inputs chọn thủ phạm thật)
// crate regex không backtracking; pcre2 (hay fancy-regex) thì có, giống PCRE/Java/.NET «regex»
static EMAIL: LazyLock<pcre2::bytes::Regex> = LazyLock::new(|| pcre2::bytes::RegexBuilder::new() «regex»
    .caseless(true).build(r"^([a-z0-9]+\\.?)+@shop\\.vn$").unwrap()); // lượng từ lồng nhau «regex»

async fn export_orders(State(db): State<PgPool>, Query(q): Query<ExportQuery>) -> Json<Vec<Value>> { «handler»
    let _timer = LATENCY.with_label_values(&["/orders/export"]).start_timer(); // histogram Prometheus «handler,timer»
    let rows = load_orders(&db, &q.email).await; «handler,load»
    let out = rows.iter().filter(|o| is_valid(o)).map(to_dto).collect(); «handler,process»
    Json(out) // serde_json serialize; _timer drop → ghi histogram «handler,respond,timer»
} «handler»

async fn load_orders(db: &PgPool, email: &str) -> Vec<Order> {
    sqlx::query_as("SELECT * FROM orders WHERE customer_email = $1") «query»
        .bind(email).fetch_all(db).await.unwrap() «query»
}
fn is_valid(o: &Order) -> bool {
    EMAIL.is_match(o.contact.as_bytes()).unwrap_or(false) «regex»
}
fn to_dto(o: &Order) -> Value {
    let mut dto: Value = serde_json::from_str(&serde_json::to_string(o).unwrap()).unwrap(); // deep clone cả cột items «json»
    dto["sig"] = sign(o.id).into();
    dto
}
fn sign(id: i64) -> String {
    let mut key = [0u8; 32];
    pbkdf2_hmac::<Sha256>(id.to_string().as_bytes(), SALT, 20_000, &mut key); // chạy ngay trên worker thread của tokio «crypto»
    hex::encode(key) «crypto»
}
`,
  },
};

const PROFILE_SH = `# 1. Đo: phân bố latency từ histogram Prometheus
histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket{route="/orders/export"}[5m])))

# 2. Tạo tải lặp lại được (cùng input gây chậm)
$ npx autocannon -c 50 -d 30 "http://localhost:3000/orders/export?email=vip@shop.vn"  # hoặc k6, wrk, hey
Latency  p50 25ms   p97.5 410ms   p99 1312ms   max 2480ms

# 3. On-CPU hay off-CPU?
$ pidstat -u -p $(pgrep -f orders-api) 1
%usr 97.0  %system 2.0  %CPU 99.0      # ≈ 1 core: on-CPU (chờ DB thì chỉ ~3%)

# 4. CPU profile: lấy mẫu stack định kỳ, xem bằng flame graph (chọn theo ngôn ngữ)
$ go tool pprof -http=:8081 "http://localhost:6060/debug/pprof/profile?seconds=30"  # Go: net/http/pprof
$ node --cpu-prof --cpu-prof-interval 10000 api.js     # Node, 10ms; hoặc: npx clinic flame -- node api.js
$ jcmd $(pgrep -f orders-api) JFR.start duration=30s filename=api.jfr   # Java: JFR (hoặc async-profiler)
$ dotnet-trace collect -p $(pgrep -f OrdersApi) --profile cpu-sampling  # .NET: mở bằng speedscope/PerfView
$ cargo flamegraph --pid $(pgrep -f orders-api)        # Rust (dùng perf); trong app: crate pprof (pprof-rs)
$ perf record -F 99 -g -p $(pgrep -f orders-api) -- sleep 30  # mọi ngôn ngữ (Node cần --perf-basic-prof)

# 5. Off-CPU: chờ DB thì xem trace và EXPLAIN
EXPLAIN ANALYZE SELECT * FROM orders WHERE customer_email = 'vip@shop.vn';
Seq Scan on orders  (cost=0.00..48210.00 rows=12) (actual time=0.03..861.2 rows=9 loops=1)
  Filter: (customer_email = 'vip@shop.vn')  Rows Removed by Filter: 1999991
`;

const FIXED: CodeFile['variants'] = {
  go: {
    file: 'fixed.go',
    source: `// fixed.go: sửa đúng chỗ profile chỉ ra, rồi ĐO LẠI
// (db) thêm index, chỉ lấy cột cần dùng «fixdb»
// CREATE INDEX CONCURRENTLY idx_orders_email ON orders (customer_email); «fixdb»
rows, _ := db.Query(ctx, «fixdb»
	"SELECT id, total, status, contact FROM orders WHERE customer_email = $1", email) «fixdb»

// (regex) dùng regexp chuẩn (RE2): thời gian tuyến tính; vẫn giới hạn độ dài «fixregex»
var emailRe = regexp.MustCompile(\`(?i)^[a-z0-9]+(?:\\.[a-z0-9]+)*@shop\\.vn$\`) «fixregex»
func isValid(o Order) bool { return len(o.Contact) <= 254 && emailRe.MatchString(o.Contact) } «fixregex»

// (json) không deep clone; chỉ chọn field cần trả về «fixjson»
func toDto(o Order) OrderDto { return OrderDto{ID: o.ID, Total: o.Total, Status: o.Status, Sig: sign(o.ID)} } «fixjson»

// (crypto) ký bằng HMAC (micro giây) thay cho PBKDF2 «fixcrypto»
func sign(id int64) string { «fixcrypto»
	m := hmac.New(sha256.New, secret); m.Write([]byte(strconv.FormatInt(id, 10))) «fixcrypto»
	return hex.EncodeToString(m.Sum(nil)) «fixcrypto»
}
`,
  },
  node: {
    file: 'fixed.ts',
    source: `// fixed.ts: sửa đúng chỗ profile chỉ ra, rồi ĐO LẠI
// (db) thêm index, chỉ lấy cột cần dùng «fixdb»
// CREATE INDEX CONCURRENTLY idx_orders_email ON orders (customer_email); «fixdb»
const { rows } = await db.query( «fixdb»
  "SELECT id, total, status, contact FROM orders WHERE customer_email = $1", [email]); «fixdb»

// (regex) không lồng lượng từ, giới hạn độ dài trước khi test «fixregex»
const EMAIL = /^[a-z0-9]+(?:\\.[a-z0-9]+)*@shop\\.vn$/i; «fixregex»
const isValid = (row: Order) => row.contact.length <= 254 && EMAIL.test(row.contact); «fixregex»

// (json) không deep clone; chỉ chọn field cần trả về «fixjson»
const toDto = (row: Order) => ({ id: row.id, total: row.total, status: row.status, sig: sign(row.id) }); «fixjson»

// (crypto) ký bằng HMAC (micro giây); hàm chậm thật sự thì dùng bản async (threadpool) «fixcrypto»
const sign = (id: number) => crypto.createHmac("sha256", SECRET).update(String(id)).digest("hex"); «fixcrypto»
// const key = await promisify(crypto.pbkdf2)(pw, salt, 600000, 32, "sha256"); «fixcrypto»
`,
  },
  java: {
    file: 'Fixed.java',
    source: `// Fixed.java: sửa đúng chỗ profile chỉ ra, rồi ĐO LẠI
// (db) thêm index, chỉ lấy cột cần dùng «fixdb»
// CREATE INDEX CONCURRENTLY idx_orders_email ON orders (customer_email); «fixdb»
var rows = jdbc.query( «fixdb»
    "SELECT id, total, status, contact FROM orders WHERE customer_email = ?", ORDER_ROW, email); «fixdb»

// (regex) không lồng lượng từ, giới hạn độ dài trước khi test «fixregex»
static final Pattern EMAIL = Pattern.compile("^[a-z0-9]+(?:\\\\.[a-z0-9]+)*@shop\\\\.vn$", CASE_INSENSITIVE); «fixregex»
boolean isValid(Order o) { return o.contact().length() <= 254 && EMAIL.matcher(o.contact()).matches(); } «fixregex»

// (json) không deep clone; chỉ chọn field cần trả về «fixjson»
OrderDto toDto(Order o) { return new OrderDto(o.id(), o.total(), o.status(), sign(o.id())); } «fixjson»

// (crypto) ký bằng HMAC (micro giây) thay cho PBKDF2 (commons-codec) «fixcrypto»
String sign(long id) { «fixcrypto»
  return new HmacUtils(HmacAlgorithms.HMAC_SHA_256, SECRET).hmacHex(String.valueOf(id)); «fixcrypto»
}
`,
  },
  csharp: {
    file: 'Fixed.cs',
    source: `// Fixed.cs: sửa đúng chỗ profile chỉ ra, rồi ĐO LẠI
// (db) thêm index, chỉ lấy cột cần dùng «fixdb»
// CREATE INDEX CONCURRENTLY idx_orders_email ON orders (customer_email); «fixdb»
var rows = await conn.QueryAsync<Order>( «fixdb»
    "SELECT id, total, status, contact FROM orders WHERE customer_email = @mail", new { mail }); «fixdb»

// (regex) không lồng lượng từ; .NET 7+ còn có NonBacktracking: thời gian tuyến tính «fixregex»
var emailRe = new Regex(@"^[a-z0-9]+(?:\\.[a-z0-9]+)*@shop\\.vn$", «fixregex»
    RegexOptions.IgnoreCase | RegexOptions.NonBacktracking); «fixregex»
bool IsValid(Order o) => o.Contact.Length <= 254 && emailRe.IsMatch(o.Contact); «fixregex»

// (json) không deep clone; chỉ chọn field cần trả về «fixjson»
OrderDto ToDto(Order o) => new(o.Id, o.Total, o.Status, Sign(o.Id)); «fixjson»

// (crypto) ký bằng HMAC (micro giây) thay cho PBKDF2 «fixcrypto»
string Sign(long id) => «fixcrypto»
    Convert.ToHexString(HMACSHA256.HashData(Secret, Encoding.UTF8.GetBytes(id.ToString()))); «fixcrypto»
`,
  },
  rust: {
    file: 'fixed.rs',
    source: `// fixed.rs: sửa đúng chỗ profile chỉ ra, rồi ĐO LẠI
// (db) thêm index, chỉ lấy cột cần dùng «fixdb»
// CREATE INDEX CONCURRENTLY idx_orders_email ON orders (customer_email); «fixdb»
let rows: Vec<Order> = sqlx::query_as( «fixdb»
    "SELECT id, total, status, contact FROM orders WHERE customer_email = $1").bind(email).fetch_all(&db).await?; «fixdb»

// (regex) crate regex: automata, thời gian tuyến tính, không backtracking «fixregex»
static EMAIL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^[a-z0-9]+(?:\\.[a-z0-9]+)*@shop\\.vn$").unwrap()); «fixregex»
fn is_valid(o: &Order) -> bool { o.contact.len() <= 254 && EMAIL.is_match(&o.contact) } «fixregex»

// (json) không deep clone; chỉ chọn field cần trả về «fixjson»
fn to_dto(o: &Order) -> OrderDto { OrderDto { id: o.id, total: o.total, status: o.status.clone(), sig: sign(o.id) } } «fixjson»

// (crypto) ký bằng HMAC (micro giây); hàm chậm thật sự thì đưa vào spawn_blocking «fixcrypto»
fn sign(id: i64) -> String { «fixcrypto»
    let mut mac = Hmac::<Sha256>::new_from_slice(SECRET).unwrap(); «fixcrypto»
    mac.update(id.to_string().as_bytes()); «fixcrypto»
    hex::encode(mac.finalize().into_bytes()) «fixcrypto»
}
`,
  },
};

const HOT_LINE: Record<Kind, string> = { json: 'orders:@json', regex: 'orders:@regex', crypto: 'orders:@crypto', db: 'orders:@query' };
const FIX_LINE: Record<Kind, string> = { json: 'fixed:@fixjson', regex: 'fixed:@fixregex', crypto: 'fixed:@fixcrypto', db: 'fixed:@fixdb' };

function build(inputs: Record<string, unknown>) {
  const kRaw = String(inputs.kind ?? 'json');
  const kind: Kind = kRaw in SEQ ? (kRaw as Kind) : 'json';
  const seq = SEQ[kind];
  const offCpu = kind === 'db';

  const r = recorder<S>({
    pct: 0,
    after: false,
    cpu: 12,
    lag: 2,
    measuring: 'chưa đo gì',
    sample: null,
    samples: 0,
    hot: '',
    trace: false,
    hl: [],
  });
  const s = r.state;

  const q50 = quantile(BEFORE, 0.5);
  const q95 = quantile(BEFORE, 0.95);
  const q99 = quantile(BEFORE, 0.99);
  const avg = mean(BEFORE);
  const a50 = quantile(AFTER, 0.5);
  const a95 = quantile(AFTER, 0.95);
  const a99 = quantile(AFTER, 0.99);

  /* ---------- 1. Triệu chứng ---------- */
  r.step(
    {
      title: 'Cảnh báo: p99 của /orders/export vượt 1 giây',
      note: (
        <>
          <p>
            Grafana báo: p99 latency của <code>GET /orders/export</code> lên quá 1 giây, trong khi p50 vẫn khoảng 25ms. Đa số người dùng thấy
            nhanh, một số ít thấy rất chậm. Cả team bắt đầu đoán: "chắc tại DB", "chắc tại GC", "thêm cache đi".
          </p>
          <p>
            Quy tắc số một của tối ưu hiệu năng: <b>đo trước, đoán sau</b>. Đoán sai thì mất một tuần tối ưu thứ chỉ chiếm 2% thời gian. Ta sẽ đi
            theo thứ tự: đo phân bố latency → xác định on-CPU hay off-CPU → profile → sửa → đo lại.
          </p>
        </>
      ),
      code: 'orders:@handler',
      log: log.warn('alert: p99(/orders/export) = 1.3s > 1s trong 5 phút'),
    },
    () => {
      s.hl = ['hist'];
    },
  );

  r.step(
    {
      title: 'Histogram: 1000 request được xếp vào các "xô"',
      note: (
        <>
          <p>
            Endpoint dùng một <b>histogram</b> của Prometheus: mỗi request xong thì tăng bộ đếm của xô chứa thời gian của nó (≤10ms, ≤25ms,
            ≤50ms…). Không lưu từng giá trị, chỉ lưu số đếm, nên rẻ và cộng gộp được qua nhiều pod.
          </p>
          <p>
            Hình bên trái là 1000 request gần nhất. Phần lớn nằm ở 10–50ms, nhưng có một "đuôi dài" kéo tới vài giây. Trung bình không thấy được
            cái đuôi đó; percentile thì thấy.
          </p>
        </>
      ),
      code: 'orders:@timer',
      log: log.app('http_request_duration_seconds_bucket{route="/orders/export"}'),
    },
    () => {
      s.measuring = 'histogram latency';
    },
  );

  r.step(
    {
      title: `p50: request thứ 500 nằm ở đâu? ≈ ${q50.value}ms`,
      note: (
        <>
          <p>
            Percentile thứ 50 (median) là giá trị mà 50% request nhanh hơn. Xếp 1000 request từ nhanh tới chậm, lấy request hạng <b>500</b>. Cộng
            dồn: xô ≤10ms có {BEFORE[0]} request, tới xô ≤25ms là {q50.cumAfter}. Hạng 500 nằm trong xô 10–25ms.
          </p>
          <p>
            Prometheus nội suy tuyến tính trong xô: 10 + (500 − {q50.cumBefore}) / {BEFORE[q50.i]} × 15 ≈ <b>{q50.value}ms</b>. Nhanh. Nhưng một
            nửa request còn lại thì sao?
          </p>
        </>
      ),
      code: 'profile.sh:1-2',
      log: log.app(`p50 = ${q50.value}ms`),
    },
    () => {
      s.pct = 1;
    },
  );

  r.step(
    {
      title: `p95 ≈ ${q95.value}ms, p99 ≈ ${q99.value}ms, trung bình ≈ ${avg}ms`,
      note: (
        <>
          <p>
            Hạng 950 (p95) rơi vào xô 100–250ms → ≈ {q95.value}ms. Hạng 990 (p99) rơi vào xô 1–2,5 giây (từ hạng {q99.cumBefore + 1} tới{' '}
            {q99.cumAfter}) → 1000 + (990 − {q99.cumBefore}) / {BEFORE[q99.i]} × 1500 ≈ <b>{q99.value}ms</b>.
          </p>
          <p>
            Trung bình chỉ khoảng <b>{avg}ms</b>, trông hoàn toàn ổn. Vì sao p99 quan trọng hơn: một trang web gọi 20 API, xác suất cả 20 đều
            nhanh hơn p99 chỉ là 0,99<sup>20</sup> ≈ 82%, tức gần 1/5 lượt tải trang gặp ít nhất một request chậm. Và người dùng chậm nhất
            thường là khách hàng lớn nhất (nhiều đơn hàng nhất).
          </p>
        </>
      ),
      code: 'profile.sh:1-2',
      log: [log.app(`p95 = ${q95.value}ms, p99 = ${q99.value}ms`), log.warn(`mean = ${avg}ms che mất đuôi dài`)],
    },
    () => {
      s.pct = 3;
    },
  );

  const who: Record<Kind, ReactNode> = {
    json: (
      <>
        request chậm đều là của <b>khách hàng có nhiều đơn</b>: cột <code>items</code> (JSONB) của họ to hàng trăm KB
      </>
    ),
    regex: (
      <>
        request chậm đều có đơn với <b>trường contact lạ</b>, kiểu <code>aaaaaaaaaaaaaaaaaaaaaaaaaaaa@shop.com</code>
      </>
    ),
    crypto: (
      <>
        request chậm <b>không có điểm chung</b>: kể cả <code>/health</code> cũng chậm theo, đúng lúc có ai đó export nhiều đơn
      </>
    ),
    db: (
      <>
        request chậm đều là của <b>email có nhiều lịch sử</b>, và thời gian tăng theo kích thước bảng <code>orders</code>
      </>
    ),
  };
  r.step(
    {
      title: 'Tái hiện, rồi hỏi: CPU đang bận hay đang chờ?',
      note: (
        <>
          <p>
            Lọc log/trace của các request chậm: {who[kind]}. Ta tái hiện bằng <code>autocannon</code> với đúng input đó, để có một bài test lặp lại
            được (đo trước và sau khi sửa phải cùng điều kiện).
          </p>
          <p>
            Trong lúc chạy tải, nhìn CPU của tiến trình: <b>{CPU[kind]}%</b> một core, event loop lag <b>{LAG[kind]}ms</b>.{' '}
            {offCpu ? (
              <>
                CPU gần như rảnh mà request vẫn chậm: thời gian đang trôi ở chỗ <b>chờ</b> (off-CPU): chờ DB, chờ mạng, chờ lock. CPU profiler
                sẽ không thấy gì nhiều. Cứ thử để thấy.
              </>
            ) : (
              <>
                Một core chạy hết công suất và event loop bị chặn: thời gian nằm ở <b>code đang chạy trên CPU</b> (on-CPU). Đây đúng là việc của
                CPU profiler.
              </>
            )}
          </p>
        </>
      ),
      code: 'profile.sh:4-10',
      log: [log.app('autocannon -c 50 -d 30 …'), log.os(`pidstat: %CPU ${CPU[kind]} · event loop lag ${LAG[kind]}ms`)],
    },
    () => {
      s.cpu = CPU[kind];
      s.lag = LAG[kind];
      s.measuring = 'tải lặp lại: autocannon -c 50';
      s.hl = ['proc'];
    },
  );

  /* ---------- 2. CPU profile ---------- */
  r.step(
    {
      title: 'Bật CPU profiler: chụp stack mỗi 10ms',
      note: (
        <>
          <p>
            CPU profiler kiểu <b>lấy mẫu</b> (sampling) không đo từng hàm. Cứ mỗi 10ms một bộ đếm giờ ngắt luồng đang chạy và ghi lại{' '}
            <b>call stack</b> lúc đó: hàm nào đang chạy, ai gọi nó, ai gọi người gọi… Hàm nào tốn nhiều CPU thì xuất hiện trong nhiều mẫu.
          </p>
          <p>
            Vì chỉ chụp 100 lần mỗi giây, chi phí rất thấp (vài %), đủ an toàn để bật ngắn hạn trên production. Ngược lại, kiểu "đo mọi lời gọi
            hàm" (instrumentation) làm chương trình chậm đi nhiều lần và bóp méo kết quả.
          </p>
        </>
      ),
      code: 'profile.sh:12-18',
      log: log.os('profiler: lấy mẫu stack mỗi 10ms (pprof / --cpu-prof / JFR / dotnet-trace)'),
    },
    () => {
      s.measuring = 'CPU profile · mỗi 10ms';
      s.hl = ['proc', 'flame'];
    },
  );

  const stackOf = (k: number) => STK[seq[k]];
  for (let k = 0; k < 3; k++) {
    const st = stackOf(k);
    const leaf = st[st.length - 1];
    const notes: ReactNode[] = [];
    if (k === 0)
      notes.push(
        <p key="a">
          Mẫu #1 ở t = 10ms: stack (đọc từ dưới lên) là <code>{st.join(' → ')}</code>. Flame graph bên dưới có tháp đầu tiên: mỗi tầng là một
          khung stack, hàm ở trên được gọi bởi hàm ngay dưới nó.
        </p>,
      );
    if (k === 1)
      notes.push(
        <p key="b">
          Mẫu #2: <code>{st.join(' → ')}</code>.{' '}
          {seq[1] === seq[0]
            ? 'Giống hệt mẫu #1, nên tháp cũ dày lên chứ không thêm tháp mới.'
            : 'Phần đầu stack trùng với mẫu #1 thì gộp chung một khung; chỗ khác nhau thì tách nhánh.'}{' '}
          Bề rộng mỗi khung = số mẫu chứa nó.
        </p>,
      );
    if (k === 2)
      notes.push(
        <p key="c">
          Mẫu #3: <code>{st.join(' → ')}</code>. Để ý: flame graph <b>sắp các nhánh theo tên</b> chứ không theo thời gian. Trục ngang là{' '}
          <i>tỉ lệ thời gian CPU</i>, không phải dòng thời gian. (Hình vẽ theo thời gian gọi là flame <i>chart</i>, như tab Performance của
          Chrome DevTools.)
        </p>,
      );
    if (leaf === '(idle)')
      notes.push(
        <p key="i" className="muted">
          <code>(idle)</code> nghĩa là lúc chụp, luồng không chạy gì: nó đang chờ sự kiện (epoll), ví dụ chờ DB trả kết quả.
        </p>,
      );
    r.step(
      {
        title: `Mẫu #${k + 1} (t = ${(k + 1) * 10}ms): ${leaf}`,
        note: <>{notes}</>,
        code: leaf === '(idle)' ? 'orders:@load' : HOT_LINE[kind],
        log: log.app(`sample #${k + 1}: ${st.join(' > ')}`),
      },
      () => {
        s.sample = { n: k + 1, stack: st };
        s.samples = k + 1;
        s.hl = ['proc', 'flame'];
      },
    );
  }
  const count = (n: number) => {
    const c: Record<string, number> = {};
    for (let k = 0; k < n; k++) {
      const st = stackOf(k);
      const leaf = st[st.length - 1];
      c[leaf] = (c[leaf] ?? 0) + 1;
    }
    return c;
  };
  r.step(
    {
      title: 'Mẫu #4 → #10',
      note: (
        <p>
          Bảy mẫu nữa. Các khung bắt đầu có bề rộng khác nhau rõ rệt. Với 10 mẫu, mỗi mẫu là 10% bề rộng: vẫn quá ít để kết luận, một hàm chạy
          5% thời gian có thể chưa xuất hiện lần nào. Profile thật thường lấy hàng nghìn mẫu (30 giây trở lên dưới tải).
        </p>
      ),
      code: HOT_LINE[kind],
      log: log.app(`samples 4–10: ${Object.entries(count(10)).map(([k, v]) => `${k}×${v}`).join(', ')}`),
    },
    () => {
      s.sample = { n: 10, stack: stackOf(9) };
      s.samples = 10;
    },
  );
  const c20 = count(TOTAL);
  const leafTop = Object.entries(c20).sort((a, b) => b[1] - a[1]);
  r.step(
    {
      title: `Đủ ${TOTAL} mẫu: flame graph hoàn chỉnh`,
      note: (
        <>
          <p>
            Thống kê theo hàm ở đỉnh stack (self time): {leafTop.map(([k, v]) => `${k} ${Math.round((v / TOTAL) * 100)}%`).join(', ')}.
          </p>
          <p className="muted">
            Bài này dùng {TOTAL} mẫu cho dễ nhìn; tỉ lệ vẫn giống profile thật vài nghìn mẫu của cùng tình huống.
          </p>
        </>
      ),
      code: HOT_LINE[kind],
      log: log.app(`profile: ${TOTAL} samples · top self: ${leafTop[0][0]} ${Math.round((leafTop[0][1] / TOTAL) * 100)}%`),
    },
    () => {
      s.sample = { n: TOTAL, stack: stackOf(TOTAL - 1) };
      s.samples = TOTAL;
    },
  );

  /* ---------- 3. Đọc flame graph ---------- */
  if (offCpu) {
    r.step(
      {
        title: 'Flame graph toàn (idle): CPU profile không giúp được',
        note: (
          <>
            <p>
              80% mẫu là <code>(idle)</code>, phần còn lại là chút xíu parse kết quả từ Postgres và serialize JSON. Tiến trình gần như không làm gì
              mà request vẫn mất gần 1 giây. Tối ưu code lúc này là vô ích: kể cả nhanh gấp 10 lần thì cũng chỉ bớt được vài chục ms.
            </p>
            <p>
              Đây là thời gian <b>off-CPU</b>: luồng đang chờ I/O. CPU profiler chỉ thấy on-CPU. Cần một công cụ đo <b>wall-clock</b> theo từng
              bước của request: distributed tracing.
            </p>
          </>
        ),
        code: 'orders:@load',
        log: log.warn('CPU profile: 80% (idle) → thời gian nằm ngoài CPU'),
      },
      () => {
        s.hot = '(idle)';
        s.hl = ['flame'];
      },
    );
    r.step(
      {
        title: 'Trace của một request chậm: 861ms chờ query',
        note: (
          <>
            <p>
              OpenTelemetry tạo span cho driver Postgres. Trace của một request chậm: tổng 902ms, trong đó span{' '}
              <code>pg.query SELECT orders</code> chiếm <b>861ms</b>; phần code app (lọc, toDto, serialize) chỉ 38ms. Trên trục thời gian, CPU profile
              và trace khớp nhau: lúc chờ query chính là lúc profiler thấy <code>(idle)</code>.
            </p>
            <p className="muted">
              Với chương trình nhiều thread (Java, Go), off-CPU còn gồm chờ lock, chờ đĩa; công cụ như <code>offcputime</code> (eBPF) hay chế độ
              wall-clock của async-profiler đo được cả những thứ đó. Xem bài <a href="#/lesson/logging-tracing">Logging & tracing</a>.
            </p>
          </>
        ),
        code: 'orders:@query',
        log: log.app('trace: GET /orders/export 902ms · pg.query 861ms · js 38ms'),
      },
      () => {
        s.trace = true;
        s.measuring = 'trace (wall-clock)';
        s.hl = ['proc'];
      },
    );
    r.step(
      {
        title: 'EXPLAIN ANALYZE: quét cả 2 triệu dòng',
        note: (
          <>
            <p>
              Chạy <code>EXPLAIN ANALYZE</code> với đúng query đó: <b>Seq Scan</b> trên <code>orders</code>, lọc bỏ 1.999.991 dòng để lấy 9 dòng,
              mất 861ms. Không có index trên <code>customer_email</code>. Bảng càng lớn càng chậm, nên p99 xấu dần theo thời gian mà không ai đổi
              code.
            </p>
            <p>
              Cũng để ý <code>SELECT *</code> kéo theo cột <code>items</code> rất to qua mạng. Xem bài <a href="#/lesson/indexing">Index</a> và{' '}
              <a href="#/lesson/n-plus-one">N+1 query</a>.
            </p>
          </>
        ),
        code: 'profile.sh:20-23',
        log: log.warn('Seq Scan on orders: actual time 861ms, Rows Removed by Filter: 1999991'),
      },
      () => {
        s.hl = ['proc'];
      },
    );
  } else {
    const why: Record<Exclude<Kind, 'db'>, ReactNode> = {
      json: (
        <>
          <p>
            Hai khung rộng nhất ở đỉnh là <code>JSON.stringify</code> và <code>JSON.parse</code> bên trong <code>toDto</code> (ở Go/Java/C#/Rust là{' '}
            <code>json.Marshal</code>/<code>Unmarshal</code>, Jackson, System.Text.Json, serde_json): code
            "deep clone" mỗi dòng bằng cách stringify rồi parse lại. Với khách có cột <code>items</code> vài trăm KB, mỗi dòng phải serialize và
            parse cả khối dữ liệu đó, sinh ra hàng loạt object tạm, nên <code>(garbage collector)</code> cũng chiếm 15%. Sau đó{' '}
            lúc trả response lại serialize toàn bộ lần nữa.
          </p>
          <p>Không ai nghi ngờ dòng này khi đọc code. Nhưng profile chỉ ra nó, không phải DB như cả team đoán.</p>
        </>
      ),
      regex: (
        <>
          <p>
            Gần như toàn bộ là <code>RegExp.test</code> trong <code>isValid</code>. Biểu thức <code>^([a-z0-9]+\.?)+@shop\.vn$</code> có lượng từ
            lồng nhau (<code>+</code> trong <code>+</code>). Với chuỗi <code>aaaa…a@shop.com</code> không khớp, engine thử <b>mọi cách</b> chia dãy
            chữ cái giữa hai dấu <code>+</code> trước khi chịu thua: số cách tăng gấp đôi theo mỗi ký tự (catastrophic backtracking). Mọi engine backtracking đều dính: JS, Java, .NET,
            PCRE (Go <code>regexp2</code>, Rust <code>pcre2</code>). <code>regexp</code> chuẩn của Go và crate <code>regex</code> của Rust
            dùng automata nên miễn nhiễm.
          </p>
          <p>
            28 ký tự đủ để một lần test mất cả giây. Đây cũng là lỗ hổng <b>ReDoS</b>: kẻ xấu cố tình gửi chuỗi như vậy để khoá server (bài{' '}
            <a href="#/lesson/web-security">Bảo mật web</a>).
          </p>
        </>
      ),
      crypto: (
        <>
          <p>
            Khung rộng nhất là <code>pbkdf2Sync</code> (native, C++; các ngôn ngữ khác là hàm PBKDF2 tương ứng) gọi từ <code>sign</code>. PBKDF2 20.000 vòng được <i>cố ý</i> thiết kế để chậm
            (dùng cho băm mật khẩu), khoảng 15–20ms mỗi lần. Export 60 đơn là hơn 1 giây.
          </p>
          <p>
            Tệ hơn, ở Node bản <code>Sync</code> chạy ngay trên luồng JS chính (Rust/tokio: chặn worker thread; Go/Java/C#: mỗi request chiếm
            một core, tải cao là hết core/thread pool). Trong lúc đó <b>mọi request khác</b> của tiến trình
            (kể cả <code>/health</code>) phải xếp hàng. Đó là vì sao các request chậm không có điểm chung nào (bài{' '}
            <a href="#/lesson/event-loop">JS event loop</a>).
          </p>
        </>
      ),
    };
    r.step(
      {
        title: `Đọc flame graph: tìm "cao nguyên" rộng nhất ở đỉnh`,
        note: (
          <>
            <p>
              Cách đọc: khung <b>rộng</b> = nhiều thời gian CPU. Khung rộng mà phía trên <b>không còn gì</b> (cao nguyên phẳng) là hàm tự tiêu thời
              gian (self time); khung rộng nhưng có con phủ kín bên trên thì chỉ là người gọi (total time).
            </p>
            {why[kind]}
          </>
        ),
        code: HOT_LINE[kind],
        log: log.warn(`hot: ${HOT[kind]} ≈ ${Math.round((leafTop[0][1] / TOTAL) * 100)}% CPU`),
      },
      () => {
        s.hot = kind === 'json' ? 'toDto' : kind === 'regex' ? 'RegExp.test' : 'pbkdf2Sync';
        s.hl = ['flame'];
      },
    );
    r.step(
      {
        title: 'Vì sao chỉ p99 bị ảnh hưởng?',
        note: (
          <p>
            Hàm nóng chỉ nóng với một phần request: {kind === 'json' && 'khách có nhiều đơn và cột items to; khách bình thường vẫn nhanh.'}
            {kind === 'regex' && 'chỉ chuỗi contact "xấu" mới kích hoạt backtracking; email bình thường test trong vài micro giây.'}
            {kind === 'crypto' && 'chỉ request export nhiều đơn; nhưng nó chặn event loop nên kéo theo cả những request xui xẻo đến cùng lúc.'}{' '}
            Với Node (một luồng JS), mỗi lần hàm nóng chạy, event loop lag vọt lên {LAG[kind]}ms và mọi request đang chờ trong hàng đợi đều bị
            cộng thêm chừng đó; runtime nhiều thread chịu y hệt khi hàm nóng chiếm hết core/worker. Phần đuôi histogram chính là những request đó.
          </p>
        ),
        code: 'orders:@process',
        log: log.os(`event loop lag p99 = ${LAG[kind]}ms (monitorEventLoopDelay)`),
      },
      () => {
        s.hl = ['proc', 'hist'];
      },
    );
  }

  /* ---------- 4. Sửa và đo lại ---------- */
  const fixText: Record<Kind, ReactNode> = {
    json: (
      <>
        Bỏ deep clone, chỉ chọn đúng các field cần trả về, và ở query chỉ lấy cột cần (không kéo <code>items</code>). Ít dữ liệu hơn
        nghĩa là ít serialize hơn, ít rác cho GC hơn.
      </>
    ),
    regex: (
      <>
        Viết lại regex không còn lượng từ lồng nhau: mỗi ký tự chỉ có một cách khớp, thời gian tuyến tính. Thêm giới hạn độ dài trước khi
        test. Tốt hơn nữa là engine không backtracking: <code>regexp</code> của Go, crate <code>regex</code> của Rust,{' '}
        <code>RegexOptions.NonBacktracking</code> của .NET. Có thể kiểm tra regex bằng công cụ phát hiện ReDoS (safe-regex) trong CI.
      </>
    ),
    crypto: (
      <>
        Ký link bằng <b>HMAC-SHA256</b> (đúng mục đích, vài micro giây) thay cho PBKDF2. Nếu thật sự cần hàm chậm (băm mật khẩu), đưa nó ra khỏi
        luồng xử lý I/O: Node dùng bản async (threadpool của libuv), Rust dùng <code>spawn_blocking</code>, và giới hạn số việc chạy song song.
      </>
    ),
    db: (
      <>
        Tạo index trên <code>customer_email</code> bằng <code>CREATE INDEX CONCURRENTLY</code> (không khoá ghi bảng), và chỉ select các cột cần
        dùng. Query giảm từ 861ms xuống khoảng 0,3ms (Index Scan).
      </>
    ),
  };
  r.step(
    {
      title: `Sửa đúng chỗ: ${KIND_NAME[kind]}`,
      note: (
        <>
          <p>{fixText[kind]}</p>
          <p className="muted">
            Chỉ sửa một thứ mỗi lần, để khi đo lại biết chắc thay đổi nào có tác dụng.
          </p>
        </>
      ),
      code: FIX_LINE[kind],
      log: log.ok(`fix: ${KIND_NAME[kind]}`),
    },
    () => {
      s.hl = [];
    },
  );
  r.step(
    {
      title: `Đo lại cùng bài tải: p99 ${q99.value}ms → ${a99.value}ms`,
      note: (
        <>
          <p>
            Chạy lại đúng lệnh autocannon. Histogram mới (cột xanh) không còn đuôi: p50 {q50.value} → {a50.value}ms, p95 {q95.value} → {a95.value}
            ms, <b>p99 {q99.value} → {a99.value}ms</b>. CPU lúc tải {offCpu ? 'vẫn thấp' : `giảm từ ${CPU[kind]}% xuống khoảng 35%`}, event loop
            lag về {offCpu ? '1' : '4'}ms.
          </p>
          <p>
            Bước này bắt buộc: có những "tối ưu" không cải thiện gì, thậm chí làm chậm hơn. Giữ số trước/sau trong PR, và thêm cảnh báo p99 để
            biết nếu nó quay lại.
          </p>
        </>
      ),
      code: 'profile.sh:4-6',
      log: log.ok(`autocannon: p50 ${a50.value}ms · p99 ${a99.value}ms`),
    },
    () => {
      s.after = true;
      s.cpu = offCpu ? 3 : 35;
      s.lag = offCpu ? 1 : 4;
      s.trace = false;
      s.measuring = 'đo lại sau khi sửa';
      s.hl = ['hist'];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Quy trình: <b>đo phân bố</b> (p50/p95/p99 từ histogram, không phải trung bình) → <b>tái hiện</b> với tải lặp lại được → hỏi{' '}
            <b>on-CPU hay off-CPU</b> → on-CPU thì <b>CPU profile + flame graph</b>, off-CPU thì <b>trace + EXPLAIN</b> → sửa đúng một chỗ →{' '}
            <b>đo lại</b>.
          </p>
          <p>
            Đổi "Thủ phạm" trong Inputs để xem flame graph của từng kiểu điểm nghẽn: JSON, regex, crypto đồng bộ, và chờ DB (khi flame graph không
            giúp được).
          </p>
        </>
      ),
      log: log.ok('đo → profile → sửa → đo lại'),
    },
    () => {
      s.hl = ['hist', 'flame'];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

interface FNode {
  name: string;
  count: number;
  children: FNode[];
}
function buildTree(stacks: string[][]): FNode {
  const root: FNode = { name: '(root)', count: 0, children: [] };
  for (const st of stacks) {
    root.count++;
    let n = root;
    for (const f of st) {
      let c = n.children.find((x) => x.name === f);
      if (!c) {
        c = { name: f, count: 0, children: [] };
        n.children.push(c);
      }
      c.count++;
      n = c;
    }
  }
  const sort = (n: FNode) => {
    n.children.sort((a, b) => a.name.localeCompare(b.name));
    n.children.forEach(sort);
  };
  sort(root);
  return root;
}

const HX = 40;
const HBW = 45;
const HBASE = 266;
const HSCALE = 150 / 400;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const kRaw = String(inputs.kind ?? 'json');
  const kind: Kind = kRaw in SEQ ? (kRaw as Kind) : 'json';
  const h = (k: string) => s.hl.includes(k);

  /* histogram */
  const bx = (i: number) => HX + i * HBW;
  const qx = (q: ReturnType<typeof quantile>) => bx(q.i) + 4 + q.frac * (HBW - 8);
  const cur = s.after ? AFTER : BEFORE;
  const qs = [
    { name: 'p50', q: quantile(BEFORE, 0.5), qa: quantile(AFTER, 0.5), show: s.pct >= 1 },
    { name: 'p95', q: quantile(BEFORE, 0.95), qa: quantile(AFTER, 0.95), show: s.pct >= 2 },
    { name: 'p99', q: quantile(BEFORE, 0.99), qa: quantile(AFTER, 0.99), show: s.pct >= 2 },
  ];

  /* flame graph */
  const stacks = Array.from({ length: s.samples }, (_, k) => STK[SEQ[kind][k]]);
  const root = buildTree(stacks);
  const FX = 32;
  const FW = 896;
  const RY = 488;
  const rects: { x: number; w: number; d: number; name: string; key: string }[] = [];
  const walk = (n: FNode, x: number, d: number, path: string) => {
    const w = root.count ? (n.count / root.count) * FW : FW;
    rects.push({ x, w, d, name: n.name, key: path });
    let cx = x;
    for (const c of n.children) {
      walk(c, cx, d + 1, `${path}/${c.name}`);
      cx += root.count ? (c.count / root.count) * FW : 0;
    }
  };
  if (s.samples > 0) walk(root, FX, 0, 'r');
  const lastStack = s.sample?.stack ?? [];
  const lastPath = new Set(lastStack.map((_, i) => `r/${lastStack.slice(0, i + 1).join('/')}`));

  const fit = (txt: string, w: number) => {
    const max = Math.floor((w - 8) / 6.4);
    if (max < 3) return '';
    return txt.length <= max ? txt : `${txt.slice(0, max - 1)}…`;
  };

  return (
    <Stage label="Profiling: histogram latency và flame graph">
      {/* Histogram */}
      <Box x={16} y={10} w={450} h={302} title="Latency /orders/export" sub="1000 request · histogram (số request mỗi xô)" tone="app" active={h('hist')}>
        {/* trục */}
        <line x1={HX - 16} x2={HX - 16 + 9 * HBW + 4} y1={HBASE} y2={HBASE} style={{ stroke: 'var(--line-2)' }} />
        {BUCKETS.map((b, i) => {
          const hb = BEFORE[i] * HSCALE;
          const ha = AFTER[i] * HSCALE;
          const x = bx(i) - 16;
          return (
            <g key={b}>
              {s.after ? (
                <>
                  <rect x={x + 2} y={HBASE - hb} width={18} height={hb} className="tone-muted" style={{ fill: 'var(--tone)', opacity: 0.35 }} />
                  <rect x={x + 21} y={HBASE - ha} width={18} height={ha} className="tone-ok" style={{ fill: 'var(--tone)', opacity: 0.85 }} />
                </>
              ) : (
                <rect
                  x={x + 4}
                  y={HBASE - hb}
                  width={HBW - 8}
                  height={hb}
                  className={i >= 6 ? 'tone-danger' : 'tone-app'}
                  style={{ fill: 'var(--tone)', opacity: 0.75 }}
                />
              )}
              <text x={x + HBW / 2} y={HBASE - cur[i] * HSCALE - 4} textAnchor="middle" fontSize={10.5} className="mono no-fit">
                {cur[i]}
              </text>
              <text x={x + HBW / 2} y={HBASE + 15} textAnchor="middle" fontSize={10.5} className="mono" style={{ fill: 'var(--muted)' }}>
                {b}
              </text>
            </g>
          );
        })}
        {qs
          .filter((q) => q.show)
          .map((q) => {
            const qq = s.after ? q.qa : q.q;
            const x = qx(qq) - 16;
            return (
              <g key={q.name}>
                <line x1={x} x2={x} y1={150} y2={HBASE} className="tone-dns" style={{ stroke: 'var(--tone)', strokeDasharray: '4 3', strokeWidth: 1.5 }} />
                <text x={x} y={HBASE + 30} textAnchor="middle" fontSize={11} fontWeight={700} className="mono tone-dns" style={{ fill: 'var(--tone)' }}>
                  {q.name}
                </text>
              </g>
            );
          })}
        {s.pct >= 1 && (
          <>
            {qs
              .filter((q) => q.show)
              .map((q, i) => (
                <text key={q.name} x={236} y={66 + i * 20} fontSize={13.5} className="label">
                  {q.name} ≈ {q.q.value}ms{s.after ? ` → ${q.qa.value}ms` : ''}
                </text>
              ))}
            {s.pct >= 3 && (
              <text x={236} y={126} fontSize={13.5} className="label tone-muted tone-text">
                trung bình ≈ {mean(BEFORE)}ms{s.after ? ` → ${mean(AFTER)}ms` : ''}
              </text>
            )}
          </>
        )}
      </Box>

      {/* Tiến trình + sampler/trace */}
      <Box x={482} y={10} w={462} h={302} title="node api.js (pid 4121)" sub={s.measuring} tone="kernel" active={h('proc')}>
        <text x={12} y={66} className="label" fontSize={13.5}>
          CPU {s.cpu}% (1 core)
        </text>
        <rect x={12} y={74} width={170} height={10} rx={4} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)' }} />
        <rect
          x={12}
          y={74}
          width={(170 * s.cpu) / 100}
          height={10}
          rx={4}
          className={`tone-${s.cpu > 80 ? 'danger' : 'ok'}`}
          style={{ fill: 'var(--tone)' }}
        />
        <text x={12} y={108} className={`label tone-${s.lag > 100 ? 'danger' : 'ok'} tone-text`} fontSize={13.5}>
          event loop lag {s.lag}ms
        </text>
        <text x={12} y={130} className="label" fontSize={13}>
          thủ phạm thử: {KIND_NAME[kind]}
        </text>
      </Box>
      {!s.trace && s.sample && (
        <g>
          <Label x={700} y={66} size={13}>
            stack ở mẫu #{s.sample.n} (t = {s.sample.n * 10}ms)
          </Label>
          {s.sample.stack.map((f, i) => (
            <g key={`${i}-${f}`} className={`tone-${frameTone(f)}`}>
              <rect x={700} y={280 - i * 26} width={232} height={22} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.4 }} />
              <text x={708} y={295 - i * 26} fontSize={11} className="mono">
                {f}
              </text>
            </g>
          ))}
          <Label x={700} y={84} size={12} tone="muted">
            (đọc từ dưới lên: ai gọi ai)
          </Label>
        </g>
      )}
      {s.trace && (
        <g>
          <Label x={494} y={160} size={13.5}>
            trace một request chậm (wall-clock)
          </Label>
          {[
            { name: 'GET /orders/export', ms: 902, off: 0, tone: 'app' as Tone, dash: false },
            { name: 'pg.query SELECT orders (chờ, off-CPU)', ms: 861, off: 2, tone: 'danger' as Tone, dash: true },
            { name: 'filter + toDto + res.json (on-CPU)', ms: 38, off: 863, tone: 'kernel' as Tone, dash: false },
          ].map((sp, i) => {
            const W = 430;
            const x = 494 + (sp.off / 902) * W;
            const w = Math.max(30, (sp.ms / 902) * W);
            return (
              <g key={sp.name} className={`tone-${sp.tone}`}>
                <rect
                  x={x}
                  y={176 + i * 40}
                  width={w}
                  height={20}
                  rx={4}
                  style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.5, strokeDasharray: sp.dash ? '5 3' : undefined }}
                />
                <text x={i === 2 ? 924 : x + 6} y={i === 2 ? 210 + i * 40 : 190 + i * 40} fontSize={11} textAnchor={i === 2 ? 'end' : 'start'} className="mono">
                  {sp.name} · {sp.ms}ms
                </text>
              </g>
            );
          })}
        </g>
      )}

      {/* Flame graph */}
      <Box
        x={16}
        y={322}
        w={928}
        h={212}
        title="Flame graph (CPU profile)"
        sub={s.samples ? `${s.samples} mẫu · rộng = số mẫu · trục ngang KHÔNG phải thời gian` : 'chưa có mẫu nào'}
        tone="hw"
        active={h('flame')}
        dashed={!s.samples}
      />
      {rects.map((rc) => {
        const tone = frameTone(rc.name);
        const isHot =
          !!s.hot &&
          (rc.name === s.hot || (s.hot === 'toDto' && (rc.name === 'JSON.parse' || rc.name === 'JSON.stringify') && rc.key.includes('toDto')));
        const inLast = lastPath.has(rc.key) && s.samples <= 3;
        const y = RY - rc.d * 24;
        const label = fit(rc.name === '(root)' ? `(root) · ${s.samples} mẫu` : rc.name, rc.w);
        return (
          <g key={rc.key} className={`tone-${isHot ? 'danger' : tone}`}>
            <rect
              x={rc.x + 1}
              y={y}
              width={Math.max(1, rc.w - 2)}
              height={22}
              rx={3}
              style={{ fill: isHot ? 'var(--tone)' : 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: inLast ? 2.6 : 1.2, opacity: isHot ? 0.85 : 1 }}
            />
            {label && (
              <text x={rc.x + 5} y={y + 15} fontSize={11} className="mono" style={isHot ? { fill: 'var(--bg)' } : undefined}>
                {label}
              </text>
            )}
          </g>
        );
      })}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao phải đo trước?</h2>
      <p>
        Trực giác về hiệu năng thường sai. Code trông "nặng" (vòng lặp lồng nhau) có thể chỉ chiếm 1% thời gian, còn một dòng{' '}
        <code>JSON.parse(JSON.stringify(x))</code> vô hại lại chiếm 60%. Tối ưu mà không đo dẫn tới code phức tạp hơn mà không nhanh hơn. Quy trình
        đúng: <b>đo → giả thuyết → kiểm chứng bằng profile → sửa một chỗ → đo lại</b>.
      </p>

      <h2>Percentile, không phải trung bình</h2>
      <ul>
        <li>
          <b>p50</b> (median): trải nghiệm điển hình. <b>p95/p99</b>: trải nghiệm của những người xui nhất, thường là khách hàng lớn nhất.
        </li>
        <li>
          Trung bình bị kéo bởi số đông nhanh, che mất đuôi dài. 99% request 20ms và 1% request 3 giây cho trung bình chỉ khoảng 50ms.
        </li>
        <li>
          Fan-out khuếch đại đuôi: trang gọi 20 dịch vụ thì xác suất gặp ít nhất một request chậm hơn p99 là 1 − 0,99<sup>20</sup> ≈ 18%.
        </li>
        <li>
          Đo bằng <b>histogram</b> (Prometheus), không dùng summary nếu cần cộng gộp nhiều pod. Percentile từ histogram là ước lượng nội suy
          trong xô: chọn ranh giới xô quanh SLO của bạn (bài <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a>).
        </li>
      </ul>

      <h2>On-CPU và off-CPU</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>On-CPU</th>
            <th>Off-CPU</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Dấu hiệu</td>
            <td>CPU tiến trình cao (≈ 100% một core với Node), event loop lag cao</td>
            <td>CPU thấp mà vẫn chậm</td>
          </tr>
          <tr>
            <td>Thời gian ở đâu</td>
            <td>Tính toán: serialize, regex, crypto, nén, GC</td>
            <td>Chờ: DB, HTTP gọi ra ngoài, lock, đĩa, hàng đợi connection pool</td>
          </tr>
          <tr>
            <td>Công cụ</td>
            <td>CPU profiler, flame graph (<code>--cpu-prof</code>, clinic flame, 0x, perf, pprof, async-profiler)</td>
            <td>Distributed tracing, slow query log, EXPLAIN ANALYZE, eBPF offcputime, wall-clock profiler</td>
          </tr>
        </tbody>
      </table>

      <h2>Đọc flame graph</h2>
      <ul>
        <li>Mỗi khung là một hàm; hàm phía trên được gọi bởi hàm ngay dưới. Bề rộng = tỉ lệ số mẫu chứa hàm đó.</li>
        <li>Trục ngang không phải thời gian: các nhánh sắp theo tên để gộp được. Muốn xem theo thời gian thì dùng flame chart (DevTools).</li>
        <li>
          Tìm <b>cao nguyên rộng ở đỉnh</b>: đó là self time. Khung rộng ở dưới chỉ là người gọi.
        </li>
        <li>
          <code>(idle)</code> rộng: tiến trình đang chờ → xem off-CPU. <code>(garbage collector)</code> rộng: tạo quá nhiều object tạm (bài{' '}
          <a href="#/lesson/garbage-collection">Garbage collection</a>).
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Profile máy dev không tải: không thấy gì. Phải có tải giống production và input gây chậm.</li>
        <li>Profile bản build khác production (dev mode, thiếu tối ưu JIT) rồi tối ưu những thứ không tồn tại trên production.</li>
        <li>Sửa nhiều thứ một lúc rồi đo: không biết cái nào có tác dụng, cái nào làm tệ hơn.</li>
        <li>
          Code đồng bộ nặng trong Node (<code>*Sync</code>, regex, JSON lớn) chặn event loop, làm chậm cả những request không liên quan (bài{' '}
          <a href="#/lesson/event-loop">JS event loop</a>).
        </li>
        <li>Chỉ nhìn trung bình trên dashboard và đặt cảnh báo theo trung bình.</li>
      </ul>

      <h2>Lệnh thực tế</h2>
      <pre>
        <code>{`# Node.js
node --cpu-prof --cpu-prof-dir=/tmp/prof api.js     # mở .cpuprofile bằng Chrome DevTools
node --inspect api.js                               # chrome://inspect → Profiler
npx clinic doctor -- node api.js                    # chẩn đoán: CPU, event loop, I/O
npx clinic flame -- node api.js                     # flame graph
const h = require("perf_hooks").monitorEventLoopDelay(); h.enable();  // đo event loop lag

# Linux, mọi ngôn ngữ
perf record -F 99 -g -p <pid> -- sleep 30 && perf script | flamegraph.pl > out.svg
sudo offcputime-bpfcc -p <pid> 30                   # off-CPU (eBPF)

# Go / Java
go tool pprof -http=:8080 http://host:6060/debug/pprof/profile?seconds=30
asprof -d 30 -e cpu -f flame.html <pid>              # async-profiler (-e wall cho wall-clock)

# Database
EXPLAIN (ANALYZE, BUFFERS) SELECT ...;`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/logging-tracing">Logging & tracing</a>, <a href="#/lesson/indexing">Index</a>,{' '}
        <a href="#/lesson/n-plus-one">N+1 query</a>, <a href="#/lesson/connection-pool">Connection pool</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'profiling',
  section: 'infra',
  order: 752,
  level: 'Middle',
  title: 'Profiling: tìm chỗ chậm trong production',
  short: 'Profiling',
  summary: 'Đo trước khi tối ưu: CPU profile, flame graph, đo latency p50/p99 và tìm điểm nghẽn.',
  code: [
    { name: 'orders', lang: 'go', source: '', variants: ORDERS, caption: 'Endpoint đang chậm' },
    { name: 'profile.sh', lang: 'shell', source: PROFILE_SH, caption: 'Lệnh đo và output' },
    { name: 'fixed', lang: 'go', source: '', variants: FIXED, caption: 'Bản sửa cho từng thủ phạm' },
  ],
  inputs: [
    {
      key: 'kind',
      label: 'Thủ phạm thật sự',
      type: 'select',
      options: [
        { value: 'json', label: 'JSON stringify/parse trong vòng lặp' },
        { value: 'regex', label: 'Regex backtracking (ReDoS)' },
        { value: 'crypto', label: 'crypto.pbkdf2Sync chặn event loop' },
        { value: 'db', label: 'Chờ DB: query thiếu index (off-CPU)' },
      ],
    },
  ],
  defaults: { kind: 'json' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Code của bạn / request' },
    { tone: 'kernel', label: 'Hàm built-in của V8 / Node' },
    { tone: 'hw', label: 'Native (C++), thư viện pg' },
    { tone: 'muted', label: '(idle), GC, (root)' },
    { tone: 'danger', label: 'Hàm nóng / đuôi chậm' },
    { tone: 'dns', label: 'Percentile' },
    { tone: 'ok', label: 'Sau khi sửa' },
  ],
};

export default lesson;
