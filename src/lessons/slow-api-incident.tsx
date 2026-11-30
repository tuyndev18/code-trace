import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Cause = 'deploy' | 'index' | 'n1' | 'gc' | 'downstream';
type Mit = 'rollback' | 'pool' | 'scale';
type Panel = 'arch' | 'red' | 'use' | 'trace' | 'little' | 'pgss' | 'explain' | 'activity' | 'heap' | 'compare' | 'postmortem' | 'actions';

/** Số đo của cả hệ thống tại một thời điểm (đơn giản hoá). */
interface M {
  rps: number; // request/giây toàn API
  ordersRps: number; // riêng GET /api/orders
  p99: number; // ms
  err: number; // % 5xx
  pool: number; // connection đang dùng / instance
  poolMax: number;
  wait: number; // request đang chờ connection / instance
  dbCpu: number;
  apiCpu: number;
  heap: number; // % giới hạn bộ nhớ
  gcPause: number; // ms, p99
  ship: number; // ms, p99 của shipping-svc
  inst: number;
  idleTx: number; // connection 'idle in transaction'
  tooMany: boolean; // Postgres từ chối: too many clients
}
interface Pt {
  t: number;
  p99: number;
  err: number;
}
interface Mark {
  t: number;
  text: string;
  tone: Tone;
}
interface Feed {
  t: number;
  who: string;
  text: string;
  tone: Tone;
}
interface S {
  head: string;
  phase: { text: string; tone: Tone };
  now: number; // phút kể từ 00:00
  series: Pt[];
  marks: Mark[];
  panel: Panel;
  m: M;
  feed: Feed[];
  fixed: boolean; // trace / explain sau khi sửa
  hl: number; // dòng được tô trong bảng của panel (-1: không)
  caption: string;
  verdict: { text: string; tone: Tone } | null;
}

const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const dec = (n: number, d = 1) => n.toFixed(d).replace('.', ',');
const hhmm = (t: number) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.round(t % 60)).padStart(2, '0')}`;
const msText = (ms: number) => (ms >= 1000 ? `${dec(ms / 1000)} s` : `${Math.round(ms)} ms`);

const CAUSE_NAME: Record<Cause, string> = {
  deploy: 'Deploy v2.31: N+1 + thiếu index',
  index: 'Query mới thiếu index',
  n1: 'N+1 trong vòng lặp',
  gc: 'GC pause (cache phình heap)',
  downstream: 'shipping-svc chậm, không timeout',
};
const MIT_NAME: Record<Mit, string> = {
  rollback: 'Rollback về v2.30',
  pool: 'Tăng pool 20 → 60',
  scale: 'Scale 4 → 8 instance',
};

const BASE: M = {
  rps: 400,
  ordersRps: 5,
  p99: 80,
  err: 0.05,
  pool: 3,
  poolMax: 20,
  wait: 0,
  dbCpu: 18,
  apiCpu: 15,
  heap: 40,
  gcPause: 8,
  ship: 40,
  inst: 4,
  idleTx: 0,
  tooMany: false,
};
/** Giờ cao điểm khi KHÔNG có lỗi (sau rollback hoặc sau khi sửa). */
const HEALTHY: M = { ...BASE, rps: 1200, ordersRps: 160, p99: 90, pool: 6, dbCpu: 35, apiCpu: 38, heap: 45, gcPause: 10 };

/** Cao điểm 09:00 với từng nguyên nhân. */
const PEAK: Record<Cause, M> = {
  deploy: { ...HEALTHY, p99: 3000, err: 6.1, pool: 20, wait: 55, dbCpu: 98, apiCpu: 22 },
  index: { ...HEALTHY, p99: 3000, err: 4.6, pool: 20, wait: 48, dbCpu: 97, apiCpu: 24 },
  n1: { ...HEALTHY, p99: 650, err: 0.2, pool: 18, wait: 6, dbCpu: 88, apiCpu: 52 },
  gc: { ...HEALTHY, p99: 2400, err: 1.5, pool: 7, wait: 0, dbCpu: 30, apiCpu: 94, heap: 96, gcPause: 850 },
  downstream: { ...HEALTHY, p99: 3000, err: 3.8, pool: 20, wait: 60, dbCpu: 24, apiCpu: 18, ship: 2500, idleTx: 78 },
};
/** p99 trong 20 phút sau deploy, lúc traffic còn thấp. */
const PRE: Record<Cause, number> = { deploy: 110, index: 95, n1: 88, gc: 85, downstream: 80 };

const DB_CAUSE = (c: Cause) => c === 'deploy' || c === 'index' || c === 'n1';
const HAS_IDX = (c: Cause) => c === 'deploy' || c === 'index';
const HAS_N1 = (c: Cause) => c === 'deploy' || c === 'n1';

interface Outcome {
  kind: 'fix' | 'worse' | 'none' | 'partial';
  m: M;
}
/** Kết quả của biện pháp giảm thiểu đầu tiên, theo nguyên nhân. */
function outcome(c: Cause, mit: Mit): Outcome {
  const P = PEAK[c];
  if (mit === 'rollback') return c === 'downstream' ? { kind: 'none', m: P } : { kind: 'fix', m: HEALTHY };
  if (mit === 'pool') {
    if (c === 'gc') return { kind: 'none', m: { ...P, poolMax: 60 } };
    if (c === 'downstream') return { kind: 'worse', m: { ...P, poolMax: 60, pool: 50, wait: 20, err: 11, idleTx: 200, tooMany: true } };
    if (c === 'n1') return { kind: 'worse', m: { ...P, poolMax: 60, pool: 45, wait: 0, p99: 1400, err: 2.1, dbCpu: 100 } };
    return { kind: 'worse', m: { ...P, poolMax: 60, pool: 50, wait: 12, err: c === 'deploy' ? 21 : 18, dbCpu: 100, tooMany: true } };
  }
  // scale
  if (c === 'gc') return { kind: 'partial', m: { ...P, inst: 8, p99: 1300, err: 0.6, apiCpu: 60, heap: 80, gcPause: 380 } };
  if (c === 'downstream') return { kind: 'none', m: { ...P, inst: 8, err: 4.2, ship: 2900, idleTx: 150 } };
  if (c === 'n1') return { kind: 'worse', m: { ...P, inst: 8, p99: 900, err: 0.5, dbCpu: 100, apiCpu: 28 } };
  return { kind: 'worse', m: { ...P, inst: 8, err: c === 'deploy' ? 9 : 8, dbCpu: 100, wait: 30, apiCpu: 12 } };
}

/* Mốc thời gian (phút kể từ 00:00) */
const T_START = 510; // 08:30
const T_DEPLOY = 520; // 08:40
const T_PUSH = 540; // 09:00
const T_ALERT = 547; // 09:07
const T_MIT = 559; // 09:19
const T_EFFECT = 564; // 09:24
const T_SECOND = 566; // 09:26
const T_REC2 = 570; // 09:30
const T_ROOT = 585; // 09:45
const T_FIX1 = 615; // 10:15
const T_CANARY = 640; // 10:40
const T_DONE = 660; // 11:00
const T_END = 670;

function scenario(c: Cause, mit: Mit) {
  const o = outcome(c, mit);
  const P = PEAK[c];
  const pts: Pt[] = [
    { t: T_START, p99: 80, err: 0.05 },
    { t: T_DEPLOY, p99: 80, err: 0.05 },
    { t: T_DEPLOY + 1, p99: PRE[c], err: 0.05 },
    { t: T_PUSH, p99: PRE[c], err: 0.1 },
    { t: T_PUSH + 3, p99: P.p99, err: P.err },
    { t: T_MIT + 2, p99: P.p99, err: P.err },
  ];
  const rec = o.kind === 'fix' ? T_EFFECT : T_REC2;
  if (o.kind === 'fix') pts.push({ t: T_EFFECT, p99: 92, err: 0.05 });
  else {
    pts.push({ t: T_MIT + 4, p99: o.m.p99, err: o.m.err }, { t: T_SECOND + 2, p99: o.m.p99, err: o.m.err }, { t: T_REC2, p99: 92, err: 0.05 });
  }
  pts.push({ t: T_CANARY, p99: 92, err: 0.05 }, { t: T_CANARY + 6, p99: 80, err: 0.03 }, { t: T_DONE, p99: 76, err: 0.03 }, { t: T_END, p99: 76, err: 0.03 });
  const second = c === 'downstream' ? 'tắt flag' : 'rollback';
  const marks: Mark[] = [
    { t: T_DEPLOY, text: 'v2.31', tone: 'app' },
    { t: T_PUSH, text: 'push', tone: 'dns' },
    { t: T_ALERT, text: 'alert', tone: 'danger' },
    { t: T_MIT, text: mit === 'rollback' ? 'rollback' : mit === 'pool' ? 'pool 60' : '8 pod', tone: o.kind === 'fix' ? 'ok' : 'kernel' },
  ];
  if (o.kind !== 'fix') marks.push({ t: T_SECOND, text: second, tone: 'ok' });
  marks.push({ t: T_FIX1, text: c === 'gc' ? 'heap fix' : c === 'downstream' ? 'timeout' : HAS_IDX(c) ? 'index' : 'batch', tone: 'ok' });
  marks.push({ t: T_DONE, text: c === 'downstream' ? 'v2.31.1' : 'v2.32', tone: 'ok' });
  return { pts, marks, o, rec, second };
}

/* ---------------- Code ---------------- */

const ORDERS: CodeFile['variants'] = {
  go: {
    file: 'orders.go',
    source: `// orders.go: GET /api/orders (pgx v5 pgxpool + net/http)
func newPool(ctx context.Context) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(os.Getenv("DATABASE_URL"))
	if err != nil {
		return nil, err
	}
	cfg.MaxConns = 20 // × 4 instance = 80 connection tới Postgres «pool»
	return pgxpool.NewWithConfig(ctx, cfg)
}

// ❌ v2.31: mỗi đơn hỏi DB một lần (N+1), cột order_id chưa có index
func listOrdersV231(w http.ResponseWriter, r *http.Request) { «v231»
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second) // chờ pool + query: tối đa 3 s «deadline»
	defer cancel()
	orders, err := loadOrders(ctx, userID(r)) // SELECT … FROM orders WHERE user_id = $1 LIMIT 20 «orders»
	if err != nil {
		http.Error(w, "service unavailable", http.StatusServiceUnavailable) // hết 3 s → 503 «err503»
		return
	}
	for i := range orders { // 20 đơn → thêm 20 query, mỗi query lại xin pool một lần «n1»
		rows, err := db.Query(ctx, "SELECT product_id, qty, price FROM order_items WHERE order_id = $1", orders[i].ID) «n1,items»
		if err != nil {
			http.Error(w, "service unavailable", http.StatusServiceUnavailable)
			return
		}
		orders[i].Items, _ = pgx.CollectRows(rows, pgx.RowToStructByName[Item]) // seq scan 6 triệu dòng «items»
	}
	writeJSON(w, orders)
}

// ✅ v2.32: cả trang chỉ 2 query, order_items có index
func listOrders(w http.ResponseWriter, r *http.Request) { «fixed»
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	orders, err := loadOrders(ctx, userID(r))
	if err != nil {
		http.Error(w, "service unavailable", http.StatusServiceUnavailable)
		return
	}
	ids := make([]int64, len(orders))
	for i, o := range orders {
		ids[i] = o.ID
	}
	rows, err := db.Query(ctx, "SELECT order_id, product_id, qty, price FROM order_items WHERE order_id = ANY($1)", ids) «batch»
	if err != nil {
		http.Error(w, "service unavailable", http.StatusServiceUnavailable)
		return
	}
	items, _ := pgx.CollectRows(rows, pgx.RowToStructByName[Item])
	attachItems(orders, items) // gom theo order_id trong RAM «batch»
	writeJSON(w, orders)
}

// ❌ gọi shipping-svc khi đang giữ transaction, client không có timeout
func trackingBad(ctx context.Context, id int64) (string, error) { «shipBad»
	tx, err := db.Begin(ctx) // giữ 1 connection từ đây… «txHold»
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx)
	var code string
	tx.QueryRow(ctx, "SELECT tracking_code FROM orders WHERE id = $1", id).Scan(&code)
	resp, err := http.Get(shippingURL + "/status/" + code) // DefaultClient: KHÔNG có timeout «shipCall»
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	return readStatus(resp), tx.Commit(ctx) // …tới tận đây: 'idle in transaction' suốt lúc chờ HTTP «txHold»
}

// ✅ đọc xong trả connection ngay; gọi ngoài có timeout + circuit breaker + fallback
var shipClient = &http.Client{Timeout: 300 * time.Millisecond} «shipFix»
var shipCB = gobreaker.NewCircuitBreaker[string](gobreaker.Settings{Name: "shipping"}) «breaker»

func tracking(ctx context.Context, id int64) string { «shipFix»
	var code string
	if err := db.QueryRow(ctx, "SELECT tracking_code FROM orders WHERE id = $1", id).Scan(&code); err != nil { // không mở transaction «shipFix»
		return "đang cập nhật"
	}
	st, err := shipCB.Execute(func() (string, error) { return fetchStatus(ctx, shipClient, code) }) «breaker»
	if err != nil {
		return "đang cập nhật" // fallback: trang vẫn hiện, chỉ thiếu trạng thái giao «breaker»
	}
	return st
}

// ❌ v2.31 (biến thể GC): cache giá trong RAM, không giới hạn, không hết hạn
var priceCache sync.Map // key product|segment: sống mãi, heap phình theo traffic «cacheBad»

// ✅ LRU có trần + TTL (hashicorp/golang-lru/v2/expirable)
var prices = expirable.NewLRU[string, Price](50_000, nil, 5*time.Minute) «cacheFix»

// Đo thời gian CHỜ pool, không chỉ thời gian chạy query (prometheus/client_golang)
func exportPoolStats(p *pgxpool.Pool) { «metrics»
	st := p.Stat()
	poolInUse.Set(float64(st.AcquiredConns())) «metrics»
	poolWaiting.Set(float64(st.EmptyAcquireCount())) // số lần phải chờ vì pool rỗng (đếm dồn) «metrics»
	poolWaitSeconds.Set(st.AcquireDuration().Seconds()) «metrics»
}
`,
  },
  node: {
    file: 'orders.ts',
    source: `// orders.ts: GET /api/orders (express + pg)
import { Pool } from "pg";
const db = new Pool({ «pool»
  max: 20,                        // × 4 instance = 80 connection tới Postgres «pool»
  connectionTimeoutMillis: 3000,  // chờ pool quá 3 s → lỗi «deadline»
});

// ❌ v2.31: mỗi đơn hỏi DB một lần (N+1), cột order_id chưa có index
app.get("/api/orders", async (req, res) => { «v231»
  try {
    const orders = await loadOrders(req.userId); // SELECT … FROM orders WHERE user_id = $1 LIMIT 20 «orders»
    for (const o of orders) {                     // 20 đơn → thêm 20 query, mỗi query lại xin pool «n1»
      const r = await db.query("SELECT product_id, qty, price FROM order_items WHERE order_id = $1", [o.id]); «n1,items»
      o.items = r.rows;                           // seq scan 6 triệu dòng «items»
    }
    res.json(orders);
  } catch (e) {
    res.status(503).json({ error: "service unavailable" }); // timeout chờ pool → 503 «err503»
  }
});

// ✅ v2.32: cả trang chỉ 2 query, order_items có index
app.get("/api/v2/orders", async (req, res) => { «fixed»
  const orders = await loadOrders(req.userId);
  const ids = orders.map((o) => o.id);
  const { rows } = await db.query( «batch»
    "SELECT order_id, product_id, qty, price FROM order_items WHERE order_id = ANY($1)", [ids]); «batch»
  const byOrder = Map.groupBy(rows, (r) => r.order_id); // gom theo order_id trong RAM «batch»
  for (const o of orders) o.items = byOrder.get(o.id) ?? [];
  res.json(orders);
});

// ❌ gọi shipping-svc khi đang giữ transaction, fetch không có timeout
async function trackingBad(id: number) { «shipBad»
  const c = await db.connect();                   // giữ 1 connection từ đây… «txHold»
  try {
    await c.query("BEGIN");
    const { rows } = await c.query("SELECT tracking_code FROM orders WHERE id = $1", [id]);
    const r = await fetch(\`\${SHIPPING}/status/\${rows[0].tracking_code}\`); // không timeout «shipCall»
    await c.query("COMMIT");                      // …tới tận đây: 'idle in transaction' «txHold»
    return (await r.json()).status;
  } finally {
    c.release();
  }
}

// ✅ đọc xong trả connection ngay; gọi ngoài có timeout + circuit breaker (opossum) + fallback
const shipBreaker = new CircuitBreaker(fetchStatus, { timeout: 300, errorThresholdPercentage: 50 }); «breaker»
shipBreaker.fallback(() => "đang cập nhật"); // trang vẫn hiện, chỉ thiếu trạng thái giao «breaker»
async function tracking(id: number) { «shipFix»
  const { rows } = await db.query("SELECT tracking_code FROM orders WHERE id = $1", [id]); // không transaction «shipFix»
  return shipBreaker.fire(rows[0].tracking_code, AbortSignal.timeout(300)); «shipFix»
}

// ❌ v2.31 (biến thể GC): cache giá trong RAM, không giới hạn, không hết hạn
const priceCache = new Map<string, Price>();     // sống mãi, heap phình theo traffic «cacheBad»

// ✅ LRU có trần + TTL (lru-cache)
const prices = new LRUCache<string, Price>({ max: 50_000, ttl: 5 * 60_000 }); «cacheFix»

// Pool của pg có sẵn số đang chờ: xuất ra Prometheus (prom-client)
setInterval(() => { «metrics»
  poolInUse.set(db.totalCount - db.idleCount); «metrics»
  poolWaiting.set(db.waitingCount);              // > 0 kéo dài = pool cạn «metrics»
}, 1000);
`,
  },
  java: {
    file: 'OrderController.java',
    source: `// OrderController.java: GET /api/orders (Spring Boot + JdbcTemplate + HikariCP)
// application.yml:
//   spring.datasource.hikari.maximum-pool-size: 20    # × 4 instance = 80 connection «pool»
//   spring.datasource.hikari.connection-timeout: 3000 # chờ pool quá 3 s → SQLTransientConnectionException «deadline»
@RestController
class OrderController {
  @Autowired JdbcTemplate jdbc;
  @Autowired NamedParameterJdbcTemplate named;

  // ❌ v2.31: mỗi đơn hỏi DB một lần (N+1), cột order_id chưa có index
  @GetMapping("/api/orders") «v231»
  List<OrderDto> list(@AuthenticationPrincipal User u) {
    List<OrderDto> orders = loadOrders(u.id()); // SELECT … FROM orders WHERE user_id = ? LIMIT 20 «orders»
    for (OrderDto o : orders) {                  // 20 đơn → thêm 20 query, mỗi query lại xin pool «n1»
      o.setItems(jdbc.query("SELECT product_id, qty, price FROM order_items WHERE order_id = ?", ITEM, o.id())); «n1,items»
    }                                            // seq scan 6 triệu dòng mỗi lần «items»
    return orders;
  }

  @ExceptionHandler(SQLTransientConnectionException.class) // hết 3 s chờ Hikari → 503 «err503»
  ResponseEntity<?> poolTimeout() { return ResponseEntity.status(503).build(); }

  // ✅ v2.32: cả trang chỉ 2 query, order_items có index
  @GetMapping("/api/v2/orders") «fixed»
  List<OrderDto> listV2(@AuthenticationPrincipal User u) {
    List<OrderDto> orders = loadOrders(u.id());
    List<Long> ids = orders.stream().map(OrderDto::id).toList();
    Map<Long, List<ItemDto>> byOrder = named.query( «batch»
        "SELECT order_id, product_id, qty, price FROM order_items WHERE order_id IN (:ids)", «batch»
        Map.of("ids", ids), ITEM_WITH_ORDER).stream() «batch»
      .collect(Collectors.groupingBy(ItemDto::orderId)); // gom theo order_id trong RAM «batch»
    orders.forEach(o -> o.setItems(byOrder.getOrDefault(o.id(), List.of())));
    return orders;
  }

  // ❌ gọi shipping-svc khi đang giữ transaction, RestTemplate mặc định không timeout
  @Transactional // giữ 1 connection từ lúc vào hàm… «shipBad,txHold»
  public String trackingBad(long id) {
    String code = jdbc.queryForObject("SELECT tracking_code FROM orders WHERE id = ?", String.class, id);
    return rest.getForObject(SHIPPING + "/status/" + code, String.class); // chờ HTTP không giới hạn «shipCall»
  } // …tới lúc trả về: 'idle in transaction' suốt lúc chờ «txHold»

  // ✅ không transaction; gọi ngoài có timeout 300 ms + circuit breaker (Resilience4j) + fallback
  @CircuitBreaker(name = "shipping", fallbackMethod = "unknownStatus") «breaker»
  public String tracking(long id) { «shipFix»
    String code = jdbc.queryForObject("SELECT tracking_code FROM orders WHERE id = ?", String.class, id); «shipFix»
    return shippingClient.status(code); // RestClient với readTimeout 300 ms «shipFix»
  }
  String unknownStatus(long id, Throwable t) { return "đang cập nhật"; } // trang vẫn hiện «breaker»

  // ❌ v2.31 (biến thể GC): cache giá trong RAM, không giới hạn, không hết hạn
  static final Map<String, Price> PRICE_CACHE = new ConcurrentHashMap<>(); // heap phình theo traffic «cacheBad»

  // ✅ Caffeine: có trần + TTL
  static final Cache<String, Price> PRICES = Caffeine.newBuilder() «cacheFix»
      .maximumSize(50_000).expireAfterWrite(Duration.ofMinutes(5)).build(); «cacheFix»

  // Micrometer tự xuất: hikaricp_connections_active, hikaricp_connections_pending, «metrics»
  // hikaricp_connections_acquire_seconds, jvm_gc_pause_seconds → vẽ lên Grafana «metrics»
}
`,
  },
  csharp: {
    file: 'OrdersEndpoints.cs',
    source: `// OrdersEndpoints.cs: GET /api/orders (ASP.NET Core minimal API + Npgsql + Dapper)
// "Host=db;Database=shop;Maximum Pool Size=20;Timeout=3"  // × 4 instance = 80; chờ pool tối đa 3 s «pool,deadline»
var ds = NpgsqlDataSource.Create(builder.Configuration.GetConnectionString("Shop")!);

// ❌ v2.31: mỗi đơn hỏi DB một lần (N+1), cột order_id chưa có index
app.MapGet("/api/orders", async (ClaimsPrincipal u) => { «v231»
    await using var db = await ds.OpenConnectionAsync();
    var orders = (await LoadOrders(db, u.UserId())).ToList(); // SELECT … FROM orders WHERE user_id = @id LIMIT 20 «orders»
    foreach (var o in orders) {                                // 20 đơn → thêm 20 query «n1»
        o.Items = (await db.QueryAsync<Item>( «n1,items»
            "SELECT product_id, qty, price FROM order_items WHERE order_id = @Id", new { o.Id })).ToList(); // seq scan 6 triệu dòng «items»
    }
    return Results.Ok(orders);
});
// Hết 3 s chờ pool: NpgsqlException "The connection pool has been exhausted" → middleware trả 503 «err503»

// ✅ v2.32: cả trang chỉ 2 query, order_items có index
app.MapGet("/api/v2/orders", async (ClaimsPrincipal u) => { «fixed»
    await using var db = await ds.OpenConnectionAsync();
    var orders = (await LoadOrders(db, u.UserId())).ToList();
    var ids = orders.Select(o => o.Id).ToArray();
    var items = await db.QueryAsync<Item>( «batch»
        "SELECT order_id, product_id, qty, price FROM order_items WHERE order_id = ANY(@ids)", new { ids }); «batch»
    var byOrder = items.ToLookup(i => i.OrderId);              // gom theo order_id trong RAM «batch»
    foreach (var o in orders) o.Items = byOrder[o.Id].ToList();
    return Results.Ok(orders);
});

// ❌ gọi shipping-svc khi đang giữ transaction; HttpClient mặc định chờ tới 100 s
async Task<string> TrackingBad(long id) { «shipBad»
    await using var db = await ds.OpenConnectionAsync();
    await using var tx = await db.BeginTransactionAsync();       // giữ 1 connection từ đây… «txHold»
    var code = await db.ExecuteScalarAsync<string>("SELECT tracking_code FROM orders WHERE id = @id", new { id }, tx);
    var st = await http.GetStringAsync($"{Shipping}/status/{code}"); // Timeout mặc định 100 s «shipCall»
    await tx.CommitAsync();                                      // …tới tận đây: 'idle in transaction' «txHold»
    return st;
}

// ✅ không transaction; HttpClient có timeout + circuit breaker (Microsoft.Extensions.Http.Resilience)
builder.Services.AddHttpClient("shipping", c => c.Timeout = TimeSpan.FromMilliseconds(300)) «shipFix»
    .AddStandardResilienceHandler();                             // retry có giới hạn + circuit breaker «breaker»
async Task<string> Tracking(long id, HttpClient ship) { «shipFix»
    await using var db = await ds.OpenConnectionAsync();
    var code = await db.ExecuteScalarAsync<string>("SELECT tracking_code FROM orders WHERE id = @id", new { id }); «shipFix»
    try { return await ship.GetStringAsync($"/status/{code}"); }
    catch (Exception) { return "đang cập nhật"; }                // fallback: trang vẫn hiện «breaker»
}

// ❌ v2.31 (biến thể GC): cache giá trong RAM, không giới hạn, không hết hạn
static readonly ConcurrentDictionary<string, Price> PriceCache = new(); // heap phình theo traffic «cacheBad»

// ✅ MemoryCache có SizeLimit + hết hạn
static readonly MemoryCache Prices = new(new MemoryCacheOptions { SizeLimit = 50_000 }); «cacheFix»
// Prices.Set(key, price, new MemoryCacheEntryOptions().SetSize(1).SetAbsoluteExpiration(TimeSpan.FromMinutes(5))); «cacheFix»

// Npgsql xuất metric OpenTelemetry: db.client.connections.usage, db.client.connections.pending_requests «metrics»
builder.Services.AddOpenTelemetry().WithMetrics(m => m.AddMeter("Npgsql").AddRuntimeInstrumentation().AddPrometheusExporter()); «metrics»
`,
  },
  rust: {
    file: 'orders.rs',
    source: `// orders.rs: GET /api/orders (axum + sqlx + reqwest)
async fn make_pool(url: &str) -> sqlx::Result<PgPool> {
    PgPoolOptions::new()
        .max_connections(20)                       // × 4 instance = 80 connection tới Postgres «pool»
        .acquire_timeout(Duration::from_secs(3))   // chờ pool quá 3 s → PoolTimedOut «deadline»
        .connect(url).await
}

// ❌ v2.31: mỗi đơn hỏi DB một lần (N+1), cột order_id chưa có index
async fn list_orders_v231(State(db): State<PgPool>, user: User) -> Result<Json<Vec<Order>>, AppError> { «v231»
    let mut orders = load_orders(&db, user.id).await?; // SELECT … FROM orders WHERE user_id = $1 LIMIT 20 «orders»
    for o in orders.iter_mut() {                       // 20 đơn → thêm 20 query, mỗi query lại xin pool «n1»
        o.items = sqlx::query_as("SELECT product_id, qty, price FROM order_items WHERE order_id = $1") «n1,items»
            .bind(o.id).fetch_all(&db).await?;         // seq scan 6 triệu dòng «items»
    }
    Ok(Json(orders))
}
// AppError::from(sqlx::Error::PoolTimedOut) → StatusCode::SERVICE_UNAVAILABLE (503) «err503»

// ✅ v2.32: cả trang chỉ 2 query, order_items có index
async fn list_orders(State(db): State<PgPool>, user: User) -> Result<Json<Vec<Order>>, AppError> { «fixed»
    let mut orders = load_orders(&db, user.id).await?;
    let ids: Vec<i64> = orders.iter().map(|o| o.id).collect();
    let items: Vec<Item> = sqlx::query_as( «batch»
        "SELECT order_id, product_id, qty, price FROM order_items WHERE order_id = ANY($1)") «batch»
        .bind(&ids).fetch_all(&db).await?; «batch»
    attach_items(&mut orders, items);                  // gom theo order_id trong RAM «batch»
    Ok(Json(orders))
}

// ❌ gọi shipping-svc khi đang giữ transaction, reqwest::Client mặc định không timeout
async fn tracking_bad(db: &PgPool, http: &reqwest::Client, id: i64) -> anyhow::Result<String> { «shipBad»
    let mut tx = db.begin().await?;                     // giữ 1 connection từ đây… «txHold»
    let code: String = sqlx::query_scalar("SELECT tracking_code FROM orders WHERE id = $1")
        .bind(id).fetch_one(&mut *tx).await?;
    let st = http.get(format!("{SHIPPING}/status/{code}")).send().await?.text().await?; // không timeout «shipCall»
    tx.commit().await?;                                 // …tới tận đây: 'idle in transaction' «txHold»
    Ok(st)
}

// ✅ không transaction; client có timeout 300 ms + fallback
static SHIP: Lazy<reqwest::Client> = Lazy::new(|| reqwest::Client::builder() «shipFix»
    .timeout(Duration::from_millis(300)).build().unwrap()); «shipFix»
async fn tracking(db: &PgPool, id: i64) -> String { «shipFix»
    let Ok(code) = sqlx::query_scalar::<_, String>("SELECT tracking_code FROM orders WHERE id = $1") «shipFix»
        .bind(id).fetch_one(db).await else { return "đang cập nhật".into() };
    match SHIP.get(format!("{SHIPPING}/status/{code}")).send().await { «breaker»
        Ok(r) => r.text().await.unwrap_or_else(|_| "đang cập nhật".into()),
        Err(_) => "đang cập nhật".into(),               // fallback (thêm circuit breaker nếu gọi nhiều) «breaker»
    }
}

// ❌ v2.31 (biến thể bộ nhớ): cache giá không giới hạn. Rust không có GC: thay vì GC pause là OOMKilled
static PRICE_CACHE: Lazy<Mutex<HashMap<String, Price>>> = Lazy::new(Default::default); «cacheBad»

// ✅ moka: có trần + TTL
static PRICES: Lazy<moka::future::Cache<String, Price>> = Lazy::new(|| moka::future::Cache::builder() «cacheFix»
    .max_capacity(50_000).time_to_live(Duration::from_secs(300)).build()); «cacheFix»

// Đo thời gian CHỜ pool (crate metrics + exporter Prometheus)
async fn acquire(db: &PgPool) -> sqlx::Result<PoolConnection<Postgres>> { «metrics»
    let t = Instant::now();
    let c = db.acquire().await; «metrics»
    histogram!("db_pool_acquire_seconds").record(t.elapsed().as_secs_f64()); «metrics»
    gauge!("db_pool_in_use").set((db.size() - db.num_idle() as u32) as f64);
    c
}
`,
  },
};

const SQL = `-- incident.sql (PostgreSQL 16)
-- Migration 0042 trong v2.31: tách items từ orders.items_json ra bảng riêng
CREATE TABLE order_items (
  id         bigserial     PRIMARY KEY,
  order_id   bigint        NOT NULL REFERENCES orders (id), -- FK KHÔNG tự tạo index
  product_id bigint        NOT NULL,
  qty        int           NOT NULL,
  price      numeric(12,2) NOT NULL
);
-- backfill: 6 triệu dòng từ orders.items_json

-- 1. Connection đang làm gì? (đếm theo trạng thái)
SELECT state, wait_event_type, wait_event, count(*)
FROM pg_stat_activity
WHERE datname = current_database()
GROUP BY 1, 2, 3 ORDER BY 4 DESC;

-- 2. Query nào ăn nhiều thời gian DB nhất (cần extension pg_stat_statements)
SELECT left(query, 60) AS q, calls,
       round(mean_exec_time::numeric, 1) AS mean_ms,
       round((100 * total_exec_time / sum(total_exec_time) OVER ())::numeric, 1) AS pct
FROM pg_stat_statements
ORDER BY total_exec_time DESC LIMIT 5;

-- 3. Kế hoạch thật của query nghi vấn
EXPLAIN (ANALYZE, BUFFERS)
SELECT product_id, qty, price FROM order_items WHERE order_id = 98123;
--  Seq Scan on order_items (actual time=41.2..86.1 rows=3 loops=1)
--    Filter: (order_id = 98123)
--    Rows Removed by Filter: 5999997
--    Buffers: shared hit=75000

-- 4. Sửa gốc: tạo index mà KHÔNG chặn ghi (không chạy trong transaction được)
CREATE INDEX CONCURRENTLY order_items_order_id_idx ON order_items (order_id);
-- lỗi giữa chừng → index INVALID: DROP INDEX CONCURRENTLY rồi tạo lại
SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;
--  Index Scan using order_items_order_id_idx (actual time=0.021..0.034 rows=3)

-- 5. Câu batch thay cho vòng lặp N+1
SELECT order_id, product_id, qty, price FROM order_items WHERE order_id = ANY($1);

-- 6. Hàng rào: query treo và transaction bỏ quên không được giữ connection mãi
ALTER ROLE api SET statement_timeout = '2s';
ALTER ROLE api SET idle_in_transaction_session_timeout = '5s';

-- 7. Tìm FK chưa có index (chạy trong CI cho mỗi migration)
SELECT c.conrelid::regclass AS tbl, a.attname AS col
FROM pg_constraint c
JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
WHERE c.contype = 'f'
  AND NOT EXISTS (SELECT 1 FROM pg_index i
                  WHERE i.indrelid = c.conrelid AND i.indkey[0] = c.conkey[1]);
`;

const ALERTS = `# alerts.yaml: luật Prometheus, Alertmanager gọi on-call
groups:
- name: api
  rules:
  - alert: ApiP99High                 # triệu chứng người dùng thấy
    expr: histogram_quantile(0.99, sum by (le) (rate(http_server_duration_seconds_bucket{job="api"}[5m]))) > 0.5
    for: 5m
    labels: { severity: page }
  - alert: Api5xxRatio
    expr: sum(rate(http_requests_total{job="api",code=~"5.."}[5m])) / sum(rate(http_requests_total{job="api"}[5m])) > 0.02
    for: 2m
    labels: { severity: page }
  - alert: DbPoolSaturated            # nguyên nhân, báo sớm hơn p99
    expr: max by (instance) (db_pool_waiting) > 5
    for: 2m
    labels: { severity: ticket }
  - alert: PostgresCpuHigh
    expr: 100 - avg(rate(node_cpu_seconds_total{job="postgres",mode="idle"}[5m])) * 100 > 85
    for: 5m
  - alert: IdleInTransaction
    expr: sum(pg_stat_activity_count{state="idle in transaction"}) > 10
    for: 1m
  - alert: GcPauseHigh                # ví dụ JVM (Micrometer)
    expr: histogram_quantile(0.99, sum by (le) (rate(jvm_gc_pause_seconds_bucket[5m]))) > 0.2
    for: 5m
  - alert: DependencySlow
    expr: histogram_quantile(0.99, sum by (le, peer) (rate(http_client_duration_seconds_bucket[5m]))) > 1
    for: 3m
`;

const lineOf = (src: string, needle: string) => src.split('\n').findIndex((l) => l.includes(needle)) + 1;
const Q = (needle: string, end?: string) => `incident.sql:${lineOf(SQL, needle)}${end ? `-${lineOf(SQL, end)}` : ''}`;
const AL = (needle: string, end?: string) => `alerts.yaml:${lineOf(ALERTS, needle)}${end ? `-${lineOf(ALERTS, end)}` : ''}`;

/* ---------------- Kịch bản ---------------- */

function parseCause(v: unknown): Cause {
  return v === 'index' || v === 'n1' || v === 'gc' || v === 'downstream' ? v : 'deploy';
}
function parseMit(v: unknown): Mit {
  return v === 'pool' || v === 'scale' ? v : 'rollback';
}

function build(inputs: Record<string, unknown>) {
  const cause = parseCause(inputs.cause);
  const mit = parseMit(inputs.mitigation);
  const sc = scenario(cause, mit);
  const P = PEAK[cause];
  const o = sc.o;
  const isDb = DB_CAUSE(cause);
  const idx = HAS_IDX(cause);
  const n1 = HAS_N1(cause);

  const r = recorder<S>({
    head: 'Shop API · 08:30 · mọi thứ bình thường',
    phase: { text: 'Bài toán', tone: 'dns' },
    now: T_START,
    series: sc.pts,
    marks: sc.marks,
    panel: 'arch',
    m: BASE,
    feed: [],
    fixed: false,
    hl: -1,
    caption: '4 instance API · pool 20/instance · Postgres 8 vCPU (+1 replica) · Redis · shipping-svc',
    verdict: null,
  });
  const s = r.state;
  const say = (t: number, who: string, text: string, tone: Tone = 'muted') => {
    s.feed.push({ t, who, text, tone });
  };

  /* ======== 1. Bối cảnh ======== */
  r.step({
    title: 'Bài toán: API của shop, 4 instance, p99 80 ms',
    note: (
      <>
        <p>
          Bạn là on-call tuần này. Hệ thống: <b>4 instance API</b> sau load balancer, mỗi instance có <b>pool 20 connection</b> tới một{' '}
          <b>Postgres 8 vCPU</b> (thêm 1 replica cho báo cáo), <b>Redis</b> cache trang chủ, và một service ngoài <b>shipping-svc</b> trả
          trạng thái giao hàng. Prometheus + Grafana + tracing (OpenTelemetry) đã gắn sẵn.
        </p>
        <p>
          Lúc 08:30: 400 request/giây, <b>p99 80 ms</b>, lỗi 5xx 0,05%. Mỗi instance chỉ dùng 3/20 connection. Biểu đồ phía trên là p99 của
          toàn API theo thời gian (thang log), vùng đỏ nhạt là % lỗi.
        </p>
      </>
    ),
    code: 'orders:@pool',
    log: log.app('08:30 rps=400 p99=80ms 5xx=0.05% pool=3/20 db_cpu=18%'),
  });

  r.step(
    {
      title: `08:40: deploy v2.31 (${cause === 'gc' ? 'thêm cache giá trong RAM' : cause === 'downstream' ? 'đổi giao diện danh sách đơn' : 'hiện sản phẩm của từng đơn'})`,
      note: (
        <>
          <p>
            Bản v2.31 lên 100% lúc 08:40.{' '}
            {cause === 'gc' ? (
              <>Trong đó có một cache giá sản phẩm nằm trong RAM của từng instance, để đỡ phải hỏi DB.</>
            ) : cause === 'downstream' ? (
              <>Chỉ đổi giao diện. Trang "Đơn của tôi" vẫn gọi shipping-svc lấy trạng thái giao như từ trước tới nay.</>
            ) : (
              <>
                Tính năng mới: trang "Đơn của tôi" hiện luôn sản phẩm của từng đơn. Migration 0042 tách dữ liệu từ cột JSON ra bảng mới{' '}
                <code>order_items</code> (6 triệu dòng).
              </>
            )}
          </p>
          <p>
            Traffic còn thấp: trang đơn hàng chỉ có ~5 request/giây. p99 toàn API nhích lên {PRE[cause]} ms, không ai để ý, không cảnh báo
            nào kêu. Bug có mặt từ đây, chỉ là <b>chưa đủ tải để lộ ra</b>.
          </p>
        </>
      ),
      code: cause === 'gc' ? 'orders:@cacheBad' : cause === 'downstream' ? 'orders:@shipBad' : Q('Migration 0042', 'backfill'),
      log: log.app('08:40 deploy-bot: v2.31 rolled out 4/4'),
    },
    (s) => {
      s.now = T_DEPLOY + 6;
      s.head = 'Shop API · 08:46 · v2.31 vừa lên';
      s.m = { ...BASE, p99: PRE[cause], heap: cause === 'gc' ? 58 : 40 };
      say(T_DEPLOY, 'deploy-bot', 'v2.31 → 4/4 instance', 'app');
    },
  );

  r.step(
    {
      title: '09:00: push "Đơn của bạn đang giao", traffic gấp 3',
      note: (
        <>
          <p>
            Đúng 9 giờ, marketing gửi push cho 1,2 triệu máy. Cộng giờ cao điểm buổi sáng: toàn API lên <b>1.200 request/giây</b>, riêng{' '}
            <code>GET /api/orders</code> nhảy từ 5 lên <b>160 request/giây</b>.
          </p>
          <p>
            Trong 3 phút, p99 leo từ {PRE[cause]} ms lên <b>{msText(P.p99)}</b>. Đây là kiểu sự cố rất hay gặp: lỗi được deploy từ trước,
            nhưng chỉ <b>lộ ra khi tải tăng</b>. Hỏi "có gì vừa thay đổi?" phải nhìn xa hơn 5 phút gần nhất.
          </p>
        </>
      ),
      log: [log.net('09:00 mkt: push sent (1.2M devices)'), log.warn(`09:03 p99=${msText(P.p99)} 5xx=${dec(P.err)}%`)],
    },
    (s) => {
      s.now = T_PUSH + 4;
      s.head = 'Shop API · 09:04 · traffic tăng vọt';
      s.m = P;
      say(T_PUSH, 'mkt', 'push "đơn đang giao" 1,2 tr máy', 'dns');
    },
  );

  r.step(
    {
      title: `09:07: cảnh báo kêu: p99 ${msText(P.p99)}, 5xx ${dec(P.err)}%`,
      note: (
        <>
          <p>
            Luật <code>ApiP99High</code>: p99 {'>'} 500 ms <b>liên tục 5 phút</b> thì gọi on-call. Sự cố bắt đầu 09:02, cảnh báo kêu 09:07.
            5 phút đó là cái giá của <code>for: 5m</code>: bớt báo động giả, nhưng phát hiện chậm hơn.
          </p>
          <p>
            Nhìn sơ đồ: {isDb || cause === 'downstream' ? (
              <>
                pool của cả 4 instance <b>đầy 20/20</b>, mỗi instance có ~{P.wait} request đang <b>xếp hàng chờ connection</b>.
              </>
            ) : (
              <>
                pool chỉ dùng {P.pool}/20, nhưng <b>CPU của API {P.apiCpu}%</b> và heap {P.heap}% giới hạn.
              </>
            )}{' '}
            {P.p99 >= 3000 && (
              <>
                p99 dừng đúng ở <b>3,0 s</b>: bằng đúng timeout của handler. Con số "tròn" như vậy là manh mối: request không chậm vô hạn, chúng
                bị <b>cắt</b> ở 3 s rồi trả 503.
              </>
            )}
          </p>
        </>
      ),
      code: AL('alert: ApiP99High', 'severity: page'),
      log: log.warn(`09:07 FIRING ApiP99High p99=${msText(P.p99)} (>500ms for 5m)`),
    },
    (s) => {
      s.now = T_ALERT;
      s.head = 'Shop API · 09:07 · 🔥 cảnh báo';
      s.phase = { text: 'Phát hiện', tone: 'danger' };
      say(T_ALERT, 'alertmgr', `🔥 ApiP99High p99=${msText(P.p99)}`, 'danger');
      s.verdict = { text: `p99 ${msText(P.p99)} ✗`, tone: 'danger' };
    },
  );

  r.step(
    {
      title: 'Việc đầu tiên: giảm thiểu trước, tìm gốc sau',
      note: (
        <>
          <p>
            Người dùng đang chịu lỗi <b>ngay bây giờ</b>. Mục tiêu của 15 phút đầu là <b>cầm máu</b> (mitigate), không phải tìm thủ phạm.
            Quy trình tối thiểu:
          </p>
          <ul>
            <li>
              Ack cảnh báo, mở kênh <code>#inc-0907</code>, nhận vai <b>Incident Commander</b> (IC): một người quyết, người khác điều tra.
            </li>
            <li>Ghi mọi quan sát và quyết định kèm giờ vào kênh: đó chính là nguyên liệu cho postmortem.</li>
            <li>Đặt câu hỏi theo thứ tự: ai bị ảnh hưởng? cái gì bão hoà? cái gì vừa thay đổi?</li>
          </ul>
        </>
      ),
      log: log.app('09:09 on-call ack, #inc-0907 opened, IC = bạn'),
    },
    (s) => {
      s.now = T_ALERT + 2;
      s.head = 'Shop API · 09:09 · mở sự cố';
      s.phase = { text: 'Khoanh vùng', tone: 'kernel' };
      say(T_ALERT + 2, 'bạn', 'ack, mở #inc-0907, tôi làm IC', 'app');
    },
  );

  const allSlow = cause !== 'n1';
  r.step(
    {
      title: 'Dashboard RED: endpoint nào chậm?',
      note: (
        <>
          <p>
            <b>RED</b> = Rate, Errors, Duration, xem theo từng endpoint. Câu hỏi: chỉ một endpoint chậm, hay tất cả?
          </p>
          {cause === 'gc' ? (
            <p>
              <b>Mọi endpoint đều chậm</b>, kể cả <code>GET /api/home</code> vốn chỉ đọc Redis, không chạm DB. Khi cả những đường không dùng DB
              cũng chậm, nghi phạm nằm <b>trong chính tiến trình API</b> (CPU, bộ nhớ, GC), không phải DB.
            </p>
          ) : (
            <p>
              {allSlow ? (
                <>
                  <code>/api/orders</code>, <code>/api/products</code>, <code>/api/cart</code> đều chậm, dù chỉ trang đơn hàng tăng traffic.
                </>
              ) : (
                <>Trang đơn hàng chậm nhất, các endpoint dùng DB khác cũng chậm theo.</>
              )}{' '}
              Nhưng <code>GET /api/home</code> (chỉ đọc Redis) vẫn <b>12 ms</b>. Vậy thứ đang nghẽn là <b>tài nguyên chung của những request có
              dùng DB</b>: pool connection hoặc chính Postgres.
            </p>
          )}
        </>
      ),
      log: log.app(cause === 'gc' ? 'RED: all endpoints slow, incl. /api/home (Redis only)' : 'RED: DB endpoints slow, /api/home (Redis only) 12ms'),
    },
    (s) => {
      s.now = T_ALERT + 4;
      s.head = 'Shop API · 09:11 · Grafana: RED theo endpoint';
      s.panel = 'red';
      s.hl = 0;
      say(T_ALERT + 4, 'bạn', cause === 'gc' ? 'RED: mọi endpoint chậm, cả /home' : 'RED: endpoint có DB chậm, /home ổn', 'app');
    },
  );

  r.step(
    {
      title: 'Dashboard USE: tài nguyên nào bão hoà?',
      note: (
        <>
          <p>
            <b>USE</b> = Utilization, Saturation, Errors, xem theo từng tài nguyên. <b>Saturation</b> (có ai đang phải xếp hàng không) quan
            trọng hơn utilization.
          </p>
          {isDb && (
            <p>
              Pool: <b>{P.pool}/20</b>, {P.wait} request chờ trên mỗi instance. Postgres CPU <b>{P.dbCpu}%</b>. CPU của API chỉ {P.apiCpu}%: API
              không bận tính toán, nó đang <b>ngồi chờ</b>. Kết luận tạm: DB quá tải → mỗi query lâu → connection bị giữ lâu → pool cạn.
            </p>
          )}
          {cause === 'gc' && (
            <p>
              Pool chỉ {P.pool}/20, Postgres CPU {P.dbCpu}%: DB khoẻ. Nhưng CPU API <b>{P.apiCpu}%</b>, heap <b>{P.heap}%</b> giới hạn, GC pause
              p99 <b>{P.gcPause} ms</b>, 3 pod vừa bị OOMKilled. Tiến trình đang dành phần lớn thời gian để dọn rác.
            </p>
          )}
          {cause === 'downstream' && (
            <p>
              Pool <b>20/20</b>, {P.wait} request chờ: giống hệt DB quá tải. Nhưng Postgres CPU chỉ <b>{P.dbCpu}%</b>! Pool cạn mà DB rảnh nghĩa
              là connection đang bị <b>giữ bởi thứ khác</b>, không phải bởi query. Và shipping-svc p99 <b>{msText(P.ship)}</b> (bình thường 40
              ms).
            </p>
          )}
        </>
      ),
      code: 'orders:@metrics',
      log: log.app(`USE: pool ${P.pool}/20 wait=${P.wait} db_cpu=${P.dbCpu}% api_cpu=${P.apiCpu}% heap=${P.heap}%`),
    },
    (s) => {
      s.now = T_ALERT + 6;
      s.head = 'Shop API · 09:13 · Grafana: USE theo tài nguyên';
      s.panel = 'use';
      s.hl = isDb ? 2 : cause === 'gc' ? 1 : 5;
      say(
        T_ALERT + 6,
        'bạn',
        isDb ? `USE: pool 20/20, ${P.wait} chờ, DB CPU ${P.dbCpu}%` : cause === 'gc' ? `USE: heap ${P.heap}%, GC ${P.gcPause} ms` : `USE: pool cạn nhưng DB CPU ${P.dbCpu}%`,
        'app',
      );
    },
  );

  r.step(
    {
      title: 'Cái gì vừa thay đổi? Deploy 08:40 và push 09:00',
      note: (
        <>
          <p>
            Bật annotation trên Grafana: hai mốc <b>v2.31 lúc 08:40</b> và <b>push lúc 09:00</b>. Phần lớn sự cố đến từ một thay đổi: deploy,
            config, feature flag, migration, traffic bất thường, hoặc thay đổi ở service bạn phụ thuộc.
          </p>
          <p>
            Cẩn thận với lối tắt "vừa deploy thì chắc tại deploy".{' '}
            {cause === 'downstream' ? (
              <>Lần này shipping-svc cũng chậm từ 09:00, mà bên đó không phải code của mình.</>
            ) : (
              <>Deploy là nghi phạm số 1, nhưng cần bằng chứng từ trace trước khi kết luận.</>
            )}
          </p>
        </>
      ),
      log: log.app('annotations: deploy v2.31 @08:40, push @09:00'),
    },
    (s) => {
      s.now = T_ALERT + 7;
      s.head = 'Shop API · 09:14 · tìm thay đổi gần đây';
      s.panel = 'arch';
      s.hl = -1;
      say(T_ALERT + 7, 'bạn', 'nghi: v2.31 (08:40) + tải 09:00', 'app');
    },
  );

  /* ======== 2. Trace ======== */
  r.step(
    {
      title: 'Mở trace của một request chậm',
      note: (
        <>
          <p>
            Trong Grafana Tempo/Jaeger, lọc trace của <code>GET /api/orders</code> có duration {'>'} 2 s. Mỗi thanh là một <b>span</b>: một
            đoạn công việc có giờ bắt đầu và độ dài. Waterfall cho biết <b>thời gian thật sự đi đâu</b>.
          </p>
          {isDb && cause !== 'n1' && (
            <p>
              Span dài nhất không phải query nào cả: <b>pool.acquire</b>, tức là <b>chờ được cấp connection</b>. Rồi tới{' '}
              {idx && n1 ? <>20 lần <code>SELECT … order_items</code>, mỗi lần ~85 ms.</> : <>một câu <code>SELECT … order_items</code> mất hơn 500 ms.</>}
            </p>
          )}
          {cause === 'n1' && (
            <p>
              Không span nào quá dài, nhưng có <b>21 span SQL</b> nối đuôi nhau, mỗi cái 20 ms vì DB đang bận. Cộng lại hơn nửa giây, chưa kể
              chờ pool.
            </p>
          )}
          {cause === 'gc' && (
            <p>
              Các span SQL đều nhanh (3–4 ms). Nhưng giữa chúng có một <b>khoảng trống hơn 2 giây không có span nào</b>. Thời gian đó không nằm
              trong code của bạn, cũng không nằm trong DB: tiến trình bị dừng (GC stop-the-world) và tranh CPU với GC.
            </p>
          )}
          {cause === 'downstream' && (
            <p>
              Chờ pool 1,15 s, rồi <code>BEGIN</code>, một SELECT 4 ms, rồi <b>HTTP GET shipping-svc</b> kéo dài tới khi bị cắt ở 3 s. Trong
              suốt lúc chờ HTTP, transaction vẫn mở và <b>connection vẫn bị giữ</b>.
            </p>
          )}
        </>
      ),
      code: cause === 'gc' ? 'orders:@cacheBad' : cause === 'downstream' ? 'orders:@txHold,@shipCall' : n1 ? 'orders:@n1,@items' : 'orders:@items',
      log: log.app('trace 4f2a…: GET /api/orders 2.95s'),
    },
    (s) => {
      s.now = T_ALERT + 9;
      s.head = 'Shop API · 09:16 · trace một request chậm';
      s.phase = { text: 'Trace', tone: 'net' };
      s.panel = 'trace';
      say(
        T_ALERT + 9,
        'bạn',
        isDb && cause !== 'n1'
          ? 'trace: chờ pool lâu nhất, rồi order_items'
          : cause === 'n1'
            ? 'trace: 21 query nối đuôi / request'
            : cause === 'gc'
              ? 'trace: khoảng trống 2 s không span'
              : 'trace: HTTP shipping 1,8 s trong tx',
        'net',
      );
    },
  );

  if (isDb || cause === 'downstream') {
    const hold = cause === 'deploy' ? 1.8 : cause === 'index' ? 0.7 : cause === 'n1' ? 0.45 : 2.5;
    const perInst = 40;
    const need = Math.round(perInst * hold);
    r.step(
      {
        title: `Vì sao 20 connection không đủ: cần ~${need} cho mỗi instance`,
        note: (
          <>
            <p>
              Định luật Little: <b>số connection đang bận = tốc độ đến × thời gian giữ</b>. Mỗi instance nhận ~{perInst} request/giây có dùng
              DB. Bình thường mỗi request giữ connection ~10 ms → cần 0,4 connection. Pool 20 là thừa.
            </p>
            <p>
              Bây giờ mỗi request giữ ~{dec(hold)} s ({cause === 'downstream' ? 'chờ shipping-svc trong transaction' : 'query chậm vì DB quá tải'})
              → cần <b>{perInst} × {dec(hold)} ≈ {need}</b> connection. Có 20. Phần dư xếp hàng, hàng dài ra mỗi giây, request chờ quá 3 s thì bị
              cắt → 503.
            </p>
            <p className="muted">
              Pool cạn gần như luôn là <b>triệu chứng</b>: thứ gì đó làm thời gian giữ connection dài ra. Tăng pool chỉ đúng khi tốc độ đến tăng
              thật mà mỗi request vẫn nhanh.
            </p>
          </>
        ),
        code: 'orders:@pool,@deadline,@err503',
        log: log.warn(`little: need ≈ ${perInst}/s × ${dec(hold)}s = ${need} conns > pool 20`),
      },
      (s) => {
        s.panel = 'little';
        s.now = T_ALERT + 10;
        s.head = 'Shop API · 09:17 · vì sao pool cạn';
      },
    );
  } else {
    r.step(
      {
        title: 'Metric runtime: heap sát trần, GC ăn gần nửa CPU',
        note: (
          <>
            <p>
              Mở dashboard runtime của API: heap dao động <b>răng cưa ngày càng sát trần</b>. Sau mỗi lần GC, lượng bộ nhớ còn sống (live heap)
              không giảm về mức cũ mà cứ cao dần: dấu hiệu có thứ gì đó <b>giữ object mãi không nhả</b>.
            </p>
            <p>
              Khi live heap gần chạm giới hạn, GC chạy liên tục mà thu hồi được rất ít ("GC thrash"): Java/.NET có những lần dừng toàn bộ{' '}
              <b>hàng trăm ms</b>, Go thì dành phần lớn CPU cho GC khi chạm <code>GOMEMLIMIT</code>. Pod nào vượt giới hạn container thì bị{' '}
              <b>OOMKilled</b>, request đang chạy trên đó lỗi.
            </p>
          </>
        ),
        code: AL('alert: GcPauseHigh', 'jvm_gc_pause_seconds_bucket'),
        log: log.warn(`runtime: heap=${P.heap}% gc_pause_p99=${P.gcPause}ms gc_cpu=45% oomkilled=3`),
      },
      (s) => {
        s.panel = 'heap';
        s.fixed = false;
        s.now = T_ALERT + 10;
        s.head = 'Shop API · 09:17 · metric runtime';
      },
    );
  }

  /* ======== 3. Giảm thiểu ======== */
  r.step(
    {
      title: `09:19: quyết định giảm thiểu: ${MIT_NAME[mit]}`,
      note: (
        <>
          <p>Ba lựa chọn đang được bàn trong kênh sự cố:</p>
          <ul>
            <li>
              <b>Rollback v2.30</b>: an toàn nếu lỗi nằm trong bản mới. Migration 0042 chỉ thêm bảng, v2.30 không đọc bảng đó, nên rollback được.
            </li>
            <li>
              <b>Tăng pool 20 → 60</b>: "hết connection thì thêm connection". Nghe rất hợp lý.
            </li>
            <li>
              <b>Scale 4 → 8 instance</b>: "quá tải thì thêm máy".
            </li>
          </ul>
          <p>
            Bạn (IC) chọn: <b>{MIT_NAME[mit]}</b>. Đổi lựa chọn ở mục "Biện pháp giảm thiểu" trong Thử nghiệm để xem các nhánh khác.
          </p>
        </>
      ),
      code: mit === 'pool' ? 'orders:@pool' : undefined,
      log: log.app(`09:19 IC decision: ${MIT_NAME[mit]}`),
    },
    (s) => {
      s.now = T_MIT;
      s.head = `Shop API · 09:19 · ${MIT_NAME[mit]}`;
      s.phase = { text: 'Giảm thiểu', tone: 'kernel' };
      s.panel = 'arch';
      say(T_MIT, 'bạn', `quyết: ${MIT_NAME[mit].toLowerCase()}`, 'kernel');
    },
  );

  const recAt = sc.rec;
  if (o.kind === 'fix') {
    r.step(
      {
        title: `09:24: p99 về 92 ms, lỗi về 0`,
        note: (
          <>
            <p>
              Rollback xong lúc 09:23. Một phút sau p99 về <b>92 ms</b>, pool về {HEALTHY.pool}/20, Postgres CPU {HEALTHY.dbCpu}%. Traffic vẫn
              1.200 request/giây: hệ thống cũ chịu tải này thoải mái.
            </p>
            <p>
              Thời gian từ lúc người dùng bị ảnh hưởng (09:02) tới lúc hồi phục (09:24) là <b>22 phút</b>. Sự cố chưa đóng: mới cầm máu, chưa biết
              gốc. Bản v2.31 không được deploy lại cho tới khi tìm ra nguyên nhân.
            </p>
          </>
        ),
        log: log.ok('09:24 p99=92ms 5xx=0.05% pool=6/20 db_cpu=35%'),
      },
      (s) => {
        s.now = T_EFFECT;
        s.head = 'Shop API · 09:24 · đã hồi phục';
        s.m = HEALTHY;
        s.phase = { text: 'Đã cầm máu', tone: 'ok' };
        say(T_EFFECT - 1, 'deploy-bot', 'rollback v2.30 → 4/4', 'app');
        say(T_EFFECT, 'bạn', 'p99 92 ms ✓ theo dõi thêm 15 phút', 'ok');
        s.verdict = { text: 'đã cầm máu ✓', tone: 'ok' };
      },
    );
  } else {
    const om = o.m;
    r.step(
      {
        title:
          o.kind === 'worse'
            ? `09:24: tệ hơn: lỗi ${dec(P.err)}% → ${dec(om.err)}%`
            : o.kind === 'partial'
              ? `09:24: đỡ một nửa: p99 ${msText(om.p99)}`
              : `09:24: không thay đổi gì: p99 vẫn ${msText(om.p99)}`,
        note: (
          <>
            {mit === 'pool' && isDb && (
              <p>
                Pool lên 60 → 4 × 60 = <b>240 connection</b>, vượt <code>max_connections = 200</code> của Postgres: một phần instance nhận{' '}
                <code>FATAL: sorry, too many clients already</code>. Phần còn lại đẩy <b>nhiều query chậm chạy song song hơn</b> vào một DB vốn
                đã {P.dbCpu}% CPU: CPU lên 100%, mỗi query còn chậm hơn. Hàng đợi chỉ dời từ pool của app sang bên trong Postgres.
              </p>
            )}
            {mit === 'scale' && isDb && (
              <p>
                8 instance × 20 = <b>160 connection</b> cùng đổ vào một Postgres đang {P.dbCpu}% CPU. Nút thắt là DB, thêm máy API chỉ thêm người
                xếp hàng. CPU DB 100%, p99 vẫn kẹt ở 3 s, lỗi tăng, và hoá đơn cloud tăng gấp đôi.
              </p>
            )}
            {cause === 'gc' && mit === 'pool' && (
              <p>
                Pool vốn chỉ dùng {P.pool}/20. Thêm connection không giúp tiến trình bớt dọn rác. Không đổi gì, mất 5 phút.
              </p>
            )}
            {cause === 'gc' && mit === 'scale' && (
              <p>
                8 instance chia đôi traffic → mỗi instance cấp phát chậm hơn, heap đầy chậm hơn: p99 xuống {msText(om.p99)}. Đỡ, nhưng cache vẫn
                phình, vài giờ nữa sẽ lặp lại. Đây là câu giờ, không phải giảm thiểu.
              </p>
            )}
            {cause === 'downstream' && mit === 'rollback' && (
              <p>
                Rollback v2.30 xong, p99 vẫn <b>3,0 s</b>. v2.31 vô tội: code gọi shipping-svc bên trong transaction đã có từ lâu, chỉ là trước
                giờ shipping-svc luôn nhanh. Đây là lý do phải đọc trace trước khi rollback theo phản xạ.
              </p>
            )}
            {cause === 'downstream' && mit === 'pool' && (
              <p>
                Thêm connection cho request "ngồi chờ HTTP trong transaction" chỉ để có thêm connection <b>idle in transaction</b>: 240 {'>'}{' '}
                max_connections 200, Postgres từ chối kết nối mới, lỗi tăng lên {dec(om.err)}%.
              </p>
            )}
            {cause === 'downstream' && mit === 'scale' && (
              <p>
                8 instance gửi gấp đôi số request đồng thời sang shipping-svc đang ốm: nó càng chậm hơn ({msText(om.ship)}). Ta vừa góp phần đánh
                sập service hàng xóm.
              </p>
            )}
          </>
        ),
        log: o.kind === 'worse' && om.tooMany ? log.warn('FATAL: sorry, too many clients already') : log.warn(`09:24 p99=${msText(om.p99)} 5xx=${dec(om.err)}%`),
      },
      (s) => {
        s.now = T_EFFECT;
        s.m = om;
        s.head = `Shop API · 09:24 · sau khi ${MIT_NAME[mit].toLowerCase()}`;
        say(T_EFFECT - 1, mit === 'rollback' ? 'deploy-bot' : 'bạn', mit === 'rollback' ? 'rollback v2.30 → 4/4' : mit === 'pool' ? 'pool=60, rolling restart xong' : 'đã scale 8/8 pod', 'app');
        say(T_EFFECT, 'bạn', o.kind === 'worse' ? `tệ hơn: 5xx ${dec(om.err)}%` : o.kind === 'partial' ? `đỡ chút: p99 ${msText(om.p99)}` : 'không đổi gì', 'danger');
        s.verdict = { text: o.kind === 'worse' ? 'tệ hơn ✗' : o.kind === 'partial' ? 'chỉ đỡ một phần' : 'không tác dụng ✗', tone: o.kind === 'partial' ? 'kernel' : 'danger' };
      },
    );

    if (mit !== 'rollback') {
      r.step(
        {
          title: 'Vì sao đây là cái bẫy',
          note: (
            <>
              <p>
                Cả "tăng pool" lẫn "thêm máy" đều xử lý <b>chỗ thấy xếp hàng</b>, không xử lý <b>lý do mỗi request giữ tài nguyên lâu</b>. Khi nút
                thắt nằm phía sau (DB, service ngoài, GC), thêm sức chứa phía trước chỉ đẩy nhiều việc hơn vào chỗ đang nghẹt.
              </p>
              <p>
                Postgres mỗi connection là một tiến trình riêng: vài trăm connection đang chạy query nặng cùng lúc làm tăng context switch, tranh
                khoá và bộ nhớ. Số query <b>đang thực sự chạy</b> hiệu quả nhất thường chỉ vào khoảng vài lần số CPU core.
              </p>
            </>
          ),
          code: 'orders:@pool',
          log: log.app('lesson: more capacity in front of a bottleneck = longer queue behind it'),
        },
        (s) => {
          s.now = T_EFFECT + 1;
        },
      );
    }

    r.step(
      {
        title:
          cause === 'downstream'
            ? '09:26: tắt widget trạng thái giao bằng feature flag → hồi phục'
            : `09:26: rollback v2.30 → 09:30 hồi phục`,
        note: (
          <>
            {cause === 'downstream' ? (
              <p>
                Đọc lại trace: thời gian nằm ở lời gọi shipping-svc. Tắt flag <code>orders.show_tracking</code>: trang đơn hàng không gọi
                shipping-svc nữa, hiện "đang cập nhật". 2 phút sau p99 về <b>92 ms</b>. Báo cho team shipping (sự cố của họ), và giữ flag tắt cho
                tới khi có timeout.
              </p>
            ) : (
              <p>
                Hoàn tác thay đổi config{mit === 'scale' ? ' (scale về 4)' : mit === 'pool' ? ' (pool về 20)' : ''} và rollback về v2.30. 09:30 p99
                về <b>92 ms</b>. Đi đường vòng mất thêm 6 phút người dùng chịu lỗi.
              </p>
            )}
            <p className="muted">
              Quy tắc nhiều team dùng: nếu sự cố bắt đầu sau một deploy và rollback an toàn, rollback trước, hỏi sau. Nếu deploy không liên quan
              (như shipping-svc), cần một "công tắc" khác: feature flag, tắt tính năng phụ, giảm tải.
            </p>
          </>
        ),
        log: log.ok(`09:30 p99=92ms 5xx=0.05%`),
      },
      (s) => {
        s.now = recAt;
        s.m = HEALTHY;
        s.head = 'Shop API · 09:30 · đã hồi phục';
        s.phase = { text: 'Đã cầm máu', tone: 'ok' };
        say(T_SECOND, 'bạn', cause === 'downstream' ? 'tắt flag orders.show_tracking' : 'hoàn tác + rollback v2.30', 'kernel');
        say(T_REC2, 'bạn', 'p99 92 ms ✓', 'ok');
        s.verdict = { text: 'đã cầm máu ✓', tone: 'ok' };
      },
    );
  }

  r.step(
    {
      title: 'Bảng: biện pháp nào cứu được nguyên nhân nào',
      note: (
        <>
          <p>
            Cùng một triệu chứng "p99 tăng, pool cạn" nhưng biện pháp đúng khác nhau tuỳ gốc. Bảng này là lý do phải nhìn USE + trace{' '}
            <b>trước</b> khi bấm nút.
          </p>
          <ul>
            <li>Rollback cứu mọi lỗi nằm trong bản deploy, không cứu được lỗi của hàng xóm.</li>
            <li>Tăng pool / thêm máy gần như không bao giờ là giảm thiểu đúng khi DB đã bão hoà.</li>
            <li>Lỗi từ service ngoài: cắt phụ thuộc (flag, fallback), rồi thêm timeout.</li>
          </ul>
        </>
      ),
      log: log.app('mitigation matrix: rollback / pool / scale × 5 causes'),
    },
    (s) => {
      s.panel = 'compare';
      s.now = recAt + 2;
    },
  );

  /* ======== 4. Tìm gốc ======== */
  if (isDb) {
    r.step(
      {
        title: '09:45: pg_stat_statements: query nào ăn thời gian DB?',
        note: (
          <>
            <p>
              Hệ thống đã ổn, giờ tìm gốc bình tĩnh. <code>pg_stat_statements</code> gom mọi câu SQL giống nhau (khác tham số) thành một dòng:
              số lần gọi, thời gian trung bình, tổng thời gian. Sắp theo <b>tổng thời gian</b> (khoảng 09:00–09:24).
            </p>
            <p>
              Dòng đầu chiếm <b>{cause === 'n1' ? '38' : cause === 'index' ? '95' : '91'}%</b> thời gian DB:{' '}
              <code>{cause === 'index' ? 'order_items WHERE order_id = ANY($1)' : 'order_items WHERE order_id = $1'}</code>.
            </p>
          </>
        ),
        code: Q('2. Query nào', 'LIMIT 5;'),
        log: log.app('pg_stat_statements: top total_exec_time = order_items by order_id'),
      },
      (s) => {
        s.now = T_ROOT;
        s.head = 'Shop API · 09:45 · tìm nguyên nhân gốc';
        s.phase = { text: 'Tìm gốc', tone: 'net' };
        s.panel = 'pgss';
        s.hl = 0;
        s.verdict = null;
        say(T_ROOT, 'bạn', 'pgss: order_items chiếm phần lớn DB time', 'net');
      },
    );

    if (n1) {
      r.step(
        {
          title: 'calls gấp 20 lần số request: N+1',
          note: (
            <>
              <p>
                Cột <code>calls</code>: câu <code>order_items</code> được gọi <b>412.300</b> lần, còn câu đọc danh sách đơn chỉ <b>20.615</b> lần.
                Tỉ lệ đúng <b>20</b>, bằng số đơn trên một trang. Mỗi request chạy 1 query lấy 20 đơn, rồi <b>một query cho mỗi đơn</b>: N+1.
              </p>
              <p>
                N+1 hay bị ORM giấu (lazy loading: <code>order.items</code> trông như một thuộc tính, thật ra là một query). Mỗi query lại{' '}
                <b>xin pool một lần</b>: khi pool đã cạn, một request phải xếp hàng 21 lần.
              </p>
            </>
          ),
          code: 'orders:@v231,@n1',
          log: log.warn('calls ratio 412300 / 20615 = 20 → N+1'),
        },
        (s) => {
          s.hl = 1;
          s.now = T_ROOT + 5;
          say(T_ROOT + 5, 'bạn', 'calls/request = 20 → N+1', 'net');
        },
      );
    }

    if (idx) {
      r.step(
        {
          title: 'EXPLAIN (ANALYZE, BUFFERS): Seq Scan 6 triệu dòng',
          note: (
            <>
              <p>
                Chạy câu nghi vấn với một <code>order_id</code> thật (trên replica cho an toàn). Kế hoạch là <b>Seq Scan</b>: đọc cả 6 triệu dòng,
                bỏ đi 5.999.997 dòng, giữ 3. 75.000 trang 8 KB, ~86 ms mỗi lần, và ăn trọn một CPU core.
              </p>
              <p>
                {n1 ? (
                  <>
                    160 request/giây × 20 lần = 3.200 seq scan/giây, mỗi lần 86 ms CPU → cần ~275 core. Postgres có 8. Đó là toàn bộ câu chuyện.
                  </>
                ) : (
                  <>
                    Dù đã batch bằng <code>ANY($1)</code>, mỗi request vẫn là một seq scan cả bảng. 160 request/giây × ~90 ms CPU → cần ~14 core,
                    Postgres có 8.
                  </>
                )}
              </p>
            </>
          ),
          code: Q('3. Kế hoạch thật', 'Buffers: shared hit=75000'),
          log: log.warn('Seq Scan on order_items rows_removed=5999997 time=86ms'),
        },
        (s) => {
          s.panel = 'explain';
          s.fixed = false;
          s.now = T_ROOT + 15;
          say(T_ROOT + 15, 'DBA', 'EXPLAIN: Seq Scan, thiếu index order_id', 'net');
        },
      );

      r.step(
        {
          title: 'Vì sao thiếu index: FK trong Postgres không tự tạo index',
          note: (
            <>
              <p>
                Migration 0042 khai báo <code>order_id … REFERENCES orders (id)</code>. Nhiều người tưởng khoá ngoại tự có index như MySQL/InnoDB.{' '}
                <b>Postgres thì không</b>: chỉ PRIMARY KEY và UNIQUE mới tự tạo index.
              </p>
              <p>
                Trên staging bảng chỉ có 2.000 dòng, seq scan mất 0,2 ms, không ai thấy gì. Review code nhìn code Go, không ai nhìn kế hoạch thực
                thi. Load test không có vì "chỉ là đổi giao diện".
              </p>
            </>
          ),
          code: Q('CREATE TABLE order_items', 'price      numeric'),
          log: log.app('migration 0042: FK order_id without index'),
        },
        (s) => {
          s.now = T_ROOT + 20;
        },
      );

      r.step(
        {
          title: '10:15: CREATE INDEX CONCURRENTLY: 0,05 ms thay vì 86 ms',
          note: (
            <>
              <p>
                <code>CREATE INDEX</code> thường giữ khoá chặn mọi INSERT/UPDATE/DELETE vào bảng trong lúc tạo. Với <b>CONCURRENTLY</b>, Postgres
                quét bảng hai lần và chờ các transaction cũ xong, <b>không chặn ghi</b>. Đổi lại: chậm hơn, không chạy trong transaction được
                (nhiều tool migration bọc mọi thứ trong transaction: phải tắt cho riêng migration này), và nếu lỗi giữa chừng sẽ để lại index{' '}
                <code>INVALID</code> phải xoá rồi tạo lại.
              </p>
              <p>
                Tạo mất 41 giây trên 6 triệu dòng. EXPLAIN lại: <b>Index Scan</b>, đọc 5 trang, <b>0,05 ms</b>. Nhanh hơn ~1.700 lần.
              </p>
            </>
          ),
          code: Q('4. Sửa gốc', 'Index Scan using'),
          log: log.ok('CREATE INDEX CONCURRENTLY 41s; Index Scan 0.05ms'),
        },
        (s) => {
          s.fixed = true;
          s.now = T_FIX1;
          s.head = 'Shop API · 10:15 · đã có index';
          s.phase = { text: 'Sửa gốc', tone: 'ok' };
          say(T_FIX1, 'DBA', 'CREATE INDEX CONCURRENTLY xong (41 s)', 'ok');
        },
      );
    }

    if (n1) {
      r.step(
        {
          title: 'Bỏ N+1: một query ANY($1) cho cả trang',
          note: (
            <>
              <p>
                Lấy danh sách <code>id</code> của 20 đơn, hỏi <b>một lần</b>: <code>WHERE order_id = ANY($1)</code>, rồi gom theo{' '}
                <code>order_id</code> trong RAM. Mỗi request còn <b>2 query</b> thay vì 21, xin pool 2 lần thay vì 21.
              </p>
              <p>
                {idx ? (
                  <>
                    Hai cách sửa bổ sung cho nhau: index làm <b>mỗi query</b> rẻ, batch làm <b>số query</b> ít. Chỉ có index thì vẫn 3.200 query/giây
                    và 21 round-trip mỗi request.
                  </>
                ) : (
                  <>
                    Index đã có, nên mỗi query vốn rẻ. Nhưng 21 round-trip mạng + 21 lần xin pool + 3.200 câu SQL/giây cộng lại đủ đẩy CPU DB lên{' '}
                    {P.dbCpu}%. Batch đưa về 320 câu/giây.
                  </>
                )}
              </p>
              <p className="muted">ORM: dùng eager loading (JOIN FETCH / Include / preload) thay vì truy cập lười trong vòng lặp.</p>
            </>
          ),
          code: 'orders:@fixed,@batch',
          log: log.ok('v2.32: 2 queries/request (was 21)'),
        },
        (s) => {
          s.fixed = true;
          s.panel = 'trace';
          s.now = idx ? T_FIX1 + 10 : T_FIX1;
          if (!idx) {
            s.head = 'Shop API · 10:15 · sửa N+1';
            s.phase = { text: 'Sửa gốc', tone: 'ok' };
          }
          say(s.now, 'bạn', 'v2.32: batch ANY($1), 2 query/request', 'ok');
        },
      );
    }
  }

  if (cause === 'gc') {
    r.step(
      {
        title: '09:45: heap profile: một map giữ 1,6 GB',
        note: (
          <>
            <p>
              Trước khi rollback, bạn đã kịp lấy <b>heap profile</b> từ một pod (Go: <code>pprof</code> /debug/pprof/heap; Java: heap dump +
              Eclipse MAT; .NET: <code>dotnet-gcdump</code>; Node: heap snapshot). Xếp theo bộ nhớ đang giữ: <code>priceCache</code> chiếm{' '}
              <b>1,6 GB</b> với 9 triệu entry.
            </p>
            <p>
              Key là <code>product|segment</code>: 200.000 sản phẩm × 45 nhóm khách. Cache <b>không có trần, không hết hạn</b>, nên nó lớn lên mãi
              theo traffic. Lúc 09:00 traffic gấp 3 → số key mới mỗi phút gấp 3 → chạm giới hạn bộ nhớ trong vài phút.
            </p>
          </>
        ),
        code: 'orders:@cacheBad',
        log: log.app('heap profile: priceCache 1.6GB, 9.0M entries'),
      },
      (s) => {
        s.now = T_ROOT;
        s.head = 'Shop API · 09:45 · tìm nguyên nhân gốc';
        s.phase = { text: 'Tìm gốc', tone: 'net' };
        s.panel = 'heap';
        s.fixed = false;
        s.hl = 0;
        s.verdict = null;
        say(T_ROOT, 'bạn', 'heap profile: priceCache 1,6 GB', 'net');
      },
    );
    r.step(
      {
        title: 'Sửa: cache có trần + TTL, đặt giới hạn bộ nhớ có khoảng thở',
        note: (
          <>
            <p>
              Mọi cache trong RAM phải có <b>số entry tối đa</b> (LRU/LFU) và <b>thời gian sống</b>. 50.000 entry × ~180 byte ≈ 9 MB, đủ phủ các
              sản phẩm hot. Cần chia sẻ giữa các instance hoặc lớn hơn thế thì dùng Redis.
            </p>
            <p>
              Thêm hàng rào: giới hạn heap thấp hơn giới hạn container (Go <code>GOMEMLIMIT</code> ≈ 80–90% limit; JVM <code>-XX:MaxRAMPercentage</code>
              ), cảnh báo GC pause và tỉ lệ CPU cho GC, và một load test 30 phút để thấy heap đi ngang thay vì đi lên.
            </p>
          </>
        ),
        code: 'orders:@cacheFix',
        log: log.ok('v2.32: bounded LRU 50k + TTL 5m; heap flat at 45%'),
      },
      (s) => {
        s.fixed = true;
        s.now = T_FIX1;
        s.head = 'Shop API · 10:15 · cache có trần';
        s.phase = { text: 'Sửa gốc', tone: 'ok' };
        say(T_FIX1, 'bạn', 'v2.32: LRU 50k + TTL 5 phút', 'ok');
      },
    );
  }

  if (cause === 'downstream') {
    r.step(
      {
        title: 'pg_stat_activity: 78 connection "idle in transaction"',
        note: (
          <>
            <p>
              Trong lúc sự cố, đếm connection theo trạng thái: chỉ vài cái <code>active</code>, còn <b>78 cái idle in transaction</b> với{' '}
              <code>wait_event = ClientRead</code>: Postgres đang chờ app gửi câu tiếp theo. App thì đang chờ shipping-svc.
            </p>
            <p>
              Đây là lý do pool cạn trong khi DB rảnh. Transaction mở còn giữ khoá hàng và giữ snapshot cũ, làm VACUUM không dọn được: để lâu sẽ
              gây ra vấn đề khác.
            </p>
          </>
        ),
        code: Q('1. Connection đang làm gì', 'GROUP BY 1, 2, 3'),
        log: log.warn('pg_stat_activity: idle in transaction=78 wait_event=ClientRead'),
      },
      (s) => {
        s.now = T_ROOT;
        s.head = 'Shop API · 09:45 · tìm nguyên nhân gốc';
        s.phase = { text: 'Tìm gốc', tone: 'net' };
        s.panel = 'activity';
        s.verdict = null;
        say(T_ROOT, 'bạn', 'pg_stat_activity: 78 idle in transaction', 'net');
      },
    );
    r.step(
      {
        title: 'Sửa: gọi ngoài có timeout, circuit breaker, và nằm ngoài transaction',
        note: (
          <>
            <p>Ba lớp, mỗi lớp chặn một cách hỏng:</p>
            <ul>
              <li>
                <b>Timeout 300 ms</b> cho shipping-svc (p99 bình thường 40 ms). Client HTTP mặc định của nhiều ngôn ngữ chờ rất lâu hoặc mãi
                mãi (Go DefaultClient, reqwest: không timeout; .NET HttpClient: 100 s).
              </li>
              <li>
                <b>Circuit breaker + fallback</b>: khi đa số lời gọi lỗi, ngừng gọi một lúc, trả "đang cập nhật" ngay. Trang vẫn dùng được.
              </li>
              <li>
                <b>Không giữ transaction/connection khi chờ I/O bên ngoài</b>: đọc xong trả connection, rồi mới gọi HTTP. Thêm{' '}
                <code>idle_in_transaction_session_timeout</code> làm lưới an toàn.
              </li>
            </ul>
          </>
        ),
        code: 'orders:@shipFix,@breaker',
        log: log.ok('v2.31.1: shipping timeout=300ms, breaker, no tx around HTTP'),
      },
      (s) => {
        s.fixed = true;
        s.panel = 'trace';
        s.now = T_FIX1;
        s.head = 'Shop API · 10:15 · timeout + breaker';
        s.phase = { text: 'Sửa gốc', tone: 'ok' };
        say(T_FIX1, 'bạn', 'v2.31.1: timeout 300 ms + breaker', 'ok');
      },
    );
  }

  r.step(
    {
      title: `10:40: canary 5%, 11:00: 100%, p99 76 ms`,
      note: (
        <>
          <p>
            Bản sửa lên <b>canary 5%</b> trước: so p99, lỗi, pool wait{isDb ? ', số query/request' : cause === 'gc' ? ', heap' : ', số idle in transaction'}{' '}
            của nhóm canary với nhóm cũ trong 20 phút. Ổn thì lên 100% lúc 11:00.
          </p>
          <p>
            Trace sau khi sửa: cả request chỉ còn <b>vài ms</b>. Mỗi request giữ connection ~{cause === 'downstream' ? '4' : '6'} ms, pool dùng{' '}
            {HEALTHY.pool}/20 lúc cao điểm. p99 toàn API 76 ms, còn tốt hơn trước sự cố.
          </p>
        </>
      ),
      code: isDb ? 'orders:@fixed,@batch' : cause === 'gc' ? 'orders:@cacheFix' : 'orders:@shipFix',
      log: log.ok('11:00 v2.32 100%: p99=76ms pool=6/20'),
    },
    (s) => {
      s.now = T_DONE;
      s.m = { ...HEALTHY, p99: 76, err: 0.03 };
      s.fixed = true;
      s.panel = 'trace';
      s.head = 'Shop API · 11:00 · bản sửa lên 100%';
      say(T_CANARY, 'deploy-bot', 'canary 5% (20 phút)', 'app');
      say(T_DONE, 'deploy-bot', `${cause === 'downstream' ? 'v2.31.1' : 'v2.32'} → 4/4, p99 76 ms`, 'ok');
      s.verdict = { text: 'đã sửa gốc ✓', tone: 'ok' };
    },
  );

  /* ======== 5. Postmortem ======== */
  r.step(
    {
      title: 'Postmortem: dòng thời gian và các con số',
      note: (
        <>
          <p>
            Postmortem viết trong 48 giờ, <b>không đổ lỗi</b> (blameless): hỏi "hệ thống nào cho phép lỗi này lọt qua", không hỏi "ai làm". Dòng
            thời gian lấy thẳng từ kênh sự cố.
          </p>
          <p>
            Ba con số chính: <b>thời gian phát hiện</b> (09:02 → 09:07, 5 phút), <b>thời gian cầm máu</b> (09:02 → {hhmm(recAt)},{' '}
            {recAt - 542} phút), <b>thời gian sửa gốc</b> (tới 11:00). Ảnh hưởng: ~{fmt(Math.round(((recAt - 542) * 60 * 1200 * P.err) / 100))}{' '}
            request lỗi, {cause === 'n1' ? 'trang đơn hàng chậm' : 'mọi trang có dùng DB chậm 3 s'}.
          </p>
        </>
      ),
      log: log.app(`TTD=5m TTM=${recAt - 542}m TTR=118m`),
    },
    (s) => {
      s.panel = 'postmortem';
      s.phase = { text: 'Postmortem', tone: 'dns' };
      s.head = 'Postmortem INC-0907 · ngày hôm sau';
      s.verdict = null;
    },
  );

  r.step(
    {
      title: '5 lần "vì sao" và việc cần làm',
      note: (
        <>
          <p>
            Vì sao p99 3 s? Pool cạn. Vì sao pool cạn? {isDb ? 'Mỗi request giữ connection 1,8 s.' : cause === 'gc' ? '(pool không cạn) Tiến trình dừng vì GC.' : 'Connection bị giữ khi chờ HTTP.'}{' '}
            Vì sao? {idx ? 'Seq scan trên bảng 6 triệu dòng' : n1 ? '21 query mỗi request' : cause === 'gc' ? 'Cache không giới hạn' : 'shipping-svc chậm, không timeout'}. Vì
            sao lọt qua review? Không có bước nào kiểm tra {idx ? 'kế hoạch thực thi hay FK thiếu index' : n1 ? 'số query mỗi request' : cause === 'gc' ? 'bộ nhớ dưới tải dài' : 'timeout của client HTTP'}. Vì sao không thấy trên staging? Dữ liệu và tải nhỏ.
          </p>
          <p>
            Mỗi việc cần làm phải có <b>người phụ trách và hạn</b>, chia ba loại: ngăn xảy ra, phát hiện sớm hơn, giảm thiểu nhanh hơn.
          </p>
        </>
      ),
      code: idx ? Q('7. Tìm FK chưa có index', 'i.indkey[0]') : AL('alert: DbPoolSaturated', 'severity: ticket'),
      log: log.app('action items: 5 (prevent 2, detect 2, mitigate 1)'),
    },
    (s) => {
      s.panel = 'actions';
    },
  );

  r.step(
    {
      title: 'Vận hành: cảnh báo theo nguyên nhân, báo sớm hơn p99',
      note: (
        <>
          <p>
            <code>ApiP99High</code> là cảnh báo <b>triệu chứng</b>: đúng để gọi người dậy, nhưng chậm 5 phút. Thêm các cảnh báo <b>nguyên nhân</b>{' '}
            ở mức ticket để thấy trước: pool có người chờ {'>'} 2 phút, CPU Postgres {'>'} 85%, idle in transaction {'>'} 10, GC pause p99, p99 của
            từng phụ thuộc.
          </p>
          <p>
            Và đặt hàng rào ở DB: <code>statement_timeout</code> cho role của API, <code>idle_in_transaction_session_timeout</code>. Một query hỏng
            sẽ bị cắt sau 2 s thay vì chiếm connection tới khi app bỏ cuộc.
          </p>
        </>
      ),
      code: AL('alert: DbPoolSaturated', 'alert: DependencySlow'),
      log: log.app('added alerts: DbPoolSaturated, IdleInTransaction, DependencySlow'),
    },
    (s) => {
      s.panel = 'use';
      s.m = { ...HEALTHY, p99: 76, err: 0.03 };
      s.hl = -1;
      s.head = 'Sau sự cố · cảnh báo mới';
    },
  );

  r.step(
    {
      title: 'Tổng kết: thứ tự điều tra',
      note: (
        <>
          <ol>
            <li>Cảnh báo kêu → mở kênh, phân vai, ghi chép kèm giờ.</li>
            <li>RED theo endpoint: một endpoint hay tất cả? Endpoint không dùng DB có chậm không?</li>
            <li>USE theo tài nguyên: cái gì <b>bão hoà</b> (có hàng đợi)? Pool, CPU DB, CPU/heap app, phụ thuộc ngoài.</li>
            <li>Cái gì vừa đổi? Deploy, config, flag, traffic, hàng xóm.</li>
            <li>Trace một request chậm: thời gian đi đâu thật sự.</li>
            <li>Cầm máu bằng thay đổi an toàn nhất (rollback / flag). Đừng thêm sức chứa trước nút thắt.</li>
            <li>Tìm gốc bằng pg_stat_statements, EXPLAIN, profile. Sửa, canary, postmortem.</li>
          </ol>
          <p>
            Thử đổi <b>Nguyên nhân</b> (GC, shipping-svc chậm…) và <b>Biện pháp giảm thiểu</b> để thấy cùng một cảnh báo dẫn tới những cách cứu rất
            khác nhau.
          </p>
        </>
      ),
      log: log.ok('INC-0907 closed'),
    },
    (s) => {
      s.panel = 'compare';
      s.phase = { text: 'Tổng kết', tone: 'ok' };
      s.head = `Tổng kết · ${CAUSE_NAME[cause]}`;
      s.verdict = { text: `cầm máu sau ${recAt - 542} phút`, tone: recAt === T_EFFECT ? 'ok' : 'kernel' };
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CH = { x: 20, y: 48, w: 540, h: 140 };
const PX0 = 66;
const PX1 = 548;
const PY0 = 84;
const PY1 = 164;
const tx = (t: number) => PX0 + ((t - T_START) / (T_END - T_START)) * (PX1 - PX0);
const LMIN = Math.log10(50);
const LMAX = Math.log10(5000);
const ty = (v: number) => PY1 - ((Math.log10(Math.min(5000, Math.max(50, v))) - LMIN) / (LMAX - LMIN)) * (PY1 - PY0);
const ey = (e: number) => PY1 - (Math.min(25, e) / 25) * (PY1 - PY0);

function interp(pts: Pt[], t: number): Pt {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (t <= b.t) {
      const k = b.t === a.t ? 1 : (t - a.t) / (b.t - a.t);
      return { t, p99: a.p99 + (b.p99 - a.p99) * k, err: a.err + (b.err - a.err) * k };
    }
  }
  return pts[pts.length - 1];
}

function Chart({ s }: { s: S }) {
  const vis = [...s.series.filter((p) => p.t < s.now), interp(s.series, s.now)];
  const line = vis.map((p) => `${tx(p.t).toFixed(1)},${ty(p.p99).toFixed(1)}`).join(' ');
  const area = `${tx(vis[0].t)},${PY1} ${vis.map((p) => `${tx(p.t).toFixed(1)},${ey(p.err).toFixed(1)}`).join(' ')} ${tx(s.now)},${PY1}`;
  const marks = s.marks.filter((m) => m.t <= s.now);
  const cur = interp(s.series, s.now);
  return (
    <g>
      <Box x={CH.x} y={CH.y} w={CH.w} h={CH.h} tone="net" />
      {[100, 500, 3000].map((v) => (
        <g key={v}>
          <line x1={PX0} x2={PX1} y1={ty(v)} y2={ty(v)} className={v === 500 ? 'tone-danger' : undefined} style={{ stroke: v === 500 ? 'var(--tone)' : 'var(--line-2)', strokeDasharray: '4 4', opacity: 0.8 }} />
          <Label x={PX0 - 6} y={ty(v) + 4} size={11} anchor="end" tone={v === 500 ? 'danger' : 'muted'}>
            {v >= 1000 ? `${v / 1000} s` : `${v} ms`}
          </Label>
        </g>
      ))}
      <polygon points={area} className="tone-danger" style={{ fill: 'var(--tone)', opacity: 0.16 }} />
      <polyline points={line} className="tone-net" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.4 }} />
      <circle cx={tx(s.now)} cy={ty(cur.p99)} r={4} className="tone-net" style={{ fill: 'var(--tone)' }} />
      {marks.map((m, i) => (
        <g key={m.t}>
          <line x1={tx(m.t)} x2={tx(m.t)} y1={PY0 - 4} y2={PY1} className={`tone-${m.tone}`} style={{ stroke: 'var(--tone)', strokeDasharray: '2 3', opacity: 0.8 }} />
          <Label x={tx(m.t)} y={i % 2 === 0 ? 64 : 77} size={11} anchor="middle" tone={m.tone}>
            {m.text}
          </Label>
        </g>
      ))}
      {[510, 540, 570, 600, 630, 660].map((t) => (
        <Label key={t} x={tx(t)} y={180} size={11} anchor="middle" tone="muted">
          {hhmm(t)}
        </Label>
      ))}
    </g>
  );
}

const PANEL = { x: 20, y: 196, w: 540, h: 208 };

function cellStyle(extra?: CSSProperties): CSSProperties {
  return { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', ...extra };
}

function Tbl({ title, tone, head, rows, widths, hl = -1, foot }: { title: string; tone: Tone; head: string[]; rows: ReactNode[][]; widths: number[]; hl?: number; foot?: ReactNode }) {
  return (
    <Html x={PANEL.x} y={PANEL.y} w={PANEL.w} h={PANEL.h}>
      <div className={`minitable tone-${tone}`} style={{ height: '100%' }}>
        <div className="minitable-title">{title}</div>
        <table style={{ tableLayout: 'fixed' }}>
          <colgroup>
            {widths.map((w, i) => (
              <col key={i} style={w ? { width: w } : undefined} />
            ))}
          </colgroup>
          <thead>
            <tr>
              {head.map((h, i) => (
                <th key={i}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className={i === hl ? 'is-hl' : undefined}>
                {r.map((c, j) => (
                  <td key={j} style={cellStyle()}>
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {foot && <div style={{ padding: '4px 10px', fontSize: 13, lineHeight: 1.4 }}>{foot}</div>}
      </div>
    </Html>
  );
}

const red = (t: string) => <span style={{ color: 'var(--c-danger)', fontWeight: 700 }}>{t}</span>;
const okc = (t: string) => <span style={{ color: 'var(--c-ok)', fontWeight: 700 }}>{t}</span>;
const warnc = (t: string) => <span style={{ color: 'var(--c-kernel)', fontWeight: 700 }}>{t}</span>;
const lat = (ms: number) => (ms >= 1000 ? red(msText(ms)) : ms >= 300 ? warnc(msText(ms)) : msText(ms));

function Arch({ s }: { s: S }) {
  const m = s.m;
  const full = m.pool >= m.poolMax * 0.9;
  const cells = 20;
  const used = Math.round((m.pool / m.poolMax) * cells);
  const dbTone: Tone = m.dbCpu >= 90 ? 'danger' : m.dbCpu >= 70 ? 'kernel' : 'ok';
  return (
    <g>
      <Box x={20} y={268} w={76} h={64} title="LB" sub={`${fmt(m.rps)}/s`} tone="app" />
      {[0, 1, 2, 3].map((i) => {
        const y = 200 + i * 51;
        const tone: Tone = m.apiCpu >= 85 ? 'danger' : full ? 'kernel' : 'app';
        return (
          <g key={i}>
            <Wire from={[96, 300]} to={[128, y + 23]} tone="app" />
            <Box x={128} y={y} w={192} h={46} title={`api-${i + 1}`} tone={tone} />
            <Label x={196} y={y + 20} size={12} tone={m.apiCpu >= 85 ? 'danger' : 'muted'}>
              {`CPU ${m.apiCpu}%`}
            </Label>
            <Label x={260} y={y + 20} size={12} tone={m.heap >= 85 ? 'danger' : 'muted'}>
              {`heap ${m.heap}%`}
            </Label>
            {Array.from({ length: cells }).map((_, k) => (
              <rect
                key={k}
                x={140 + k * 6.5}
                y={y + 28}
                width={5}
                height={10}
                rx={1.5}
                className={`tone-${k < used ? (full ? 'danger' : 'kernel') : 'muted'}`}
                style={{ fill: k < used ? 'var(--tone)' : 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 0.8 }}
              />
            ))}
            {m.wait > 0 && (
              <Label x={276} y={y + 38} size={11} tone="danger">
                {`⏳${m.wait}`}
              </Label>
            )}
            <Wire from={[320, y + 23]} to={[370, 250]} tone={full ? 'danger' : 'kernel'} />
          </g>
        );
      })}
      {m.inst > 4 && <Pill x={150} y={196 + 4 * 51 - 2} text={`+${m.inst - 4} instance mới`} tone="kernel" />}
      <Box x={370} y={200} w={180} h={96} title="Postgres primary" sub={`8 vCPU · ${m.tooMany ? '240 > 200 conn' : `max_conn 200`}`} tone={dbTone} />
      <rect x={382} y={256} width={156} height={14} rx={7} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)' }} />
      <rect x={382} y={256} width={Math.max(6, 1.56 * m.dbCpu)} height={14} rx={7} className={`tone-${dbTone}`} style={{ fill: 'var(--tone)', opacity: 0.85 }} />
      <Label x={382} y={286} size={12} tone={dbTone}>
        {`CPU ${m.dbCpu}%${m.idleTx ? ` · ${m.idleTx} idle in tx` : ''}`}
      </Label>
      <Box x={370} y={306} w={84} h={44} title="Redis" tone="dns" />
      <Box x={462} y={306} w={88} h={44} title="replica" tone="muted" />
      <Box x={370} y={358} w={180} h={44} title="shipping-svc" tone={m.ship >= 1000 ? 'danger' : 'muted'} />
      <Label x={538} y={384} size={12} anchor="end" tone={m.ship >= 1000 ? 'danger' : 'muted'}>
        {`p99 ${msText(m.ship)}`}
      </Label>
    </g>
  );
}

function RedPanel({ s }: { s: S }) {
  const m = s.m;
  const gc = m.heap >= 85;
  const rows: [string, number, number, number][] = [
    ['GET /api/orders', m.ordersRps, m.p99, m.err],
    ['GET /api/products/:id', Math.round(m.rps * 0.4), Math.round(m.p99 * (m.p99 > 500 ? 0.93 : 0.8)), m.err * 0.8],
    ['POST /api/cart', Math.round(m.rps * 0.1), Math.round(m.p99 * (m.p99 > 500 ? 0.9 : 0.85)), m.err * 0.7],
    ['GET /api/home (Redis)', Math.round(m.rps * 0.33), gc ? Math.round(m.p99 * 0.9) : 12, gc ? m.err * 0.6 : 0],
  ];
  return (
    <Tbl
      title="Grafana · RED theo endpoint (5 phút gần nhất)"
      tone="app"
      head={['Endpoint', 'Rate', 'Errors', 'Duration p99']}
      widths={[200, 90, 90, 0]}
      hl={s.hl}
      rows={rows.map(([e, rate, p, er]) => [
        <code key="e">{e}</code>,
        `${fmt(rate)}/s`,
        er >= 1 ? red(`${dec(er)}%`) : `${dec(er, 2)}%`,
        lat(p),
      ])}
      foot={
        <span style={{ color: 'var(--muted)' }}>
          {gc ? 'Cả endpoint chỉ đọc Redis cũng chậm → vấn đề trong tiến trình API.' : 'Endpoint chỉ đọc Redis vẫn nhanh → nghẽn ở phần dùng DB.'}
        </span>
      }
    />
  );
}

function UsePanel({ s }: { s: S }) {
  const m = s.m;
  const rows: ReactNode[][] = [
    ['API CPU', m.apiCpu >= 85 ? red(`${m.apiCpu}%`) : `${m.apiCpu}%`, m.apiCpu >= 85 ? red('GC chiếm 45%') : 'run queue thấp', '–'],
    ['API heap / GC', m.heap >= 85 ? red(`${m.heap}% limit`) : `${m.heap}% limit`, m.gcPause >= 200 ? red(`pause ${m.gcPause} ms`) : `pause ${m.gcPause} ms`, m.heap >= 85 ? red('3 OOMKilled') : '0'],
    ['DB pool / instance', m.pool >= m.poolMax * 0.9 ? red(`${m.pool}/${m.poolMax}`) : `${m.pool}/${m.poolMax}`, m.wait > 0 ? red(`${m.wait} đang chờ`) : '0 chờ', m.err >= 1 && m.wait > 0 ? red('timeout 3 s') : '0'],
    ['Postgres CPU', m.dbCpu >= 90 ? red(`${m.dbCpu}%`) : `${m.dbCpu}%`, m.dbCpu >= 90 ? red('load 31 / 8 core') : 'load thấp', m.tooMany ? red('too many clients') : '0'],
    ['Postgres connection', `${Math.min(200, m.pool * m.inst)}/200`, m.idleTx ? red(`${m.idleTx} idle in tx`) : 'idle in tx 0', m.tooMany ? red('từ chối') : '0'],
    ['shipping-svc', m.ship >= 1000 ? red(`p99 ${msText(m.ship)}`) : `p99 ${msText(m.ship)}`, m.ship >= 1000 ? red('gọi treo') : '–', m.ship >= 1000 ? red('timeout') : '0'],
  ];
  return <Tbl title="Grafana · USE theo tài nguyên" tone="kernel" head={['Tài nguyên', 'Utilization', 'Saturation', 'Errors']} widths={[150, 120, 140, 0]} hl={s.hl} rows={rows} />;
}

interface Span {
  name: string;
  start: number;
  dur: number;
  tone: Tone;
  striped?: boolean;
}
function traceOf(c: Cause, fixed: boolean): { total: number; spans: Span[]; gap?: [number, number] } {
  if (fixed) {
    if (c === 'downstream')
      return {
        total: 48,
        spans: [
          { name: 'GET /api/orders', start: 0, dur: 48, tone: 'app' },
          { name: 'pool.acquire', start: 0, dur: 0.2, tone: 'muted' },
          { name: 'SELECT orders (không tx)', start: 0.2, dur: 4, tone: 'kernel' },
          { name: 'GET shipping /status (timeout 300 ms)', start: 4.5, dur: 41, tone: 'dns' },
          { name: 'encode JSON', start: 46, dur: 2, tone: 'app' },
        ],
      };
    return {
      total: 9,
      spans: [
        { name: 'GET /api/orders', start: 0, dur: 9, tone: 'app' },
        { name: 'pool.acquire', start: 0, dur: 0.2, tone: 'muted' },
        { name: 'SELECT orders … LIMIT 20', start: 0.2, dur: 3, tone: 'kernel' },
        { name: 'SELECT order_items ANY($1)', start: 3.4, dur: 2.2, tone: 'kernel' },
        { name: 'encode JSON', start: 6, dur: 3, tone: 'app' },
      ],
    };
  }
  switch (c) {
    case 'deploy':
      return {
        total: 2950,
        spans: [
          { name: 'GET /api/orders', start: 0, dur: 2950, tone: 'app' },
          { name: 'pool.acquire (chờ)', start: 0, dur: 1210, tone: 'danger' },
          { name: 'SELECT orders … LIMIT 20', start: 1210, dur: 4, tone: 'kernel' },
          { name: 'order_items #1 (seq scan)', start: 1220, dur: 85, tone: 'kernel' },
          { name: '#2…#19: chờ pool + 85 ms mỗi cái', start: 1305, dur: 1555, tone: 'kernel', striped: true },
          { name: 'order_items #20 → hết 3 s', start: 2860, dur: 90, tone: 'danger' },
        ],
      };
    case 'index':
      return {
        total: 2950,
        spans: [
          { name: 'GET /api/orders', start: 0, dur: 2950, tone: 'app' },
          { name: 'pool.acquire (chờ)', start: 0, dur: 2380, tone: 'danger' },
          { name: 'SELECT orders … LIMIT 20', start: 2380, dur: 4, tone: 'kernel' },
          { name: 'order_items ANY($1) (seq scan)', start: 2386, dur: 546, tone: 'kernel' },
          { name: 'encode JSON', start: 2934, dur: 6, tone: 'app' },
        ],
      };
    case 'n1':
      return {
        total: 640,
        spans: [
          { name: 'GET /api/orders', start: 0, dur: 640, tone: 'app' },
          { name: 'pool.acquire (chờ)', start: 0, dur: 180, tone: 'kernel' },
          { name: 'SELECT orders … LIMIT 20', start: 180, dur: 8, tone: 'kernel' },
          { name: 'order_items #1', start: 190, dur: 22, tone: 'kernel' },
          { name: '#2…#20: 22 ms mỗi cái', start: 212, dur: 418, tone: 'kernel', striped: true },
          { name: 'encode JSON', start: 630, dur: 10, tone: 'app' },
        ],
      };
    case 'gc':
      return {
        total: 2380,
        gap: [10, 2360],
        spans: [
          { name: 'GET /api/orders', start: 0, dur: 2380, tone: 'app' },
          { name: 'pool.acquire', start: 0, dur: 1, tone: 'muted' },
          { name: 'SELECT orders … LIMIT 20', start: 1, dur: 4, tone: 'kernel' },
          { name: 'SELECT order_items ANY($1)', start: 5, dur: 4, tone: 'kernel' },
          { name: 'encode JSON', start: 2360, dur: 20, tone: 'app' },
        ],
      };
    case 'downstream':
      return {
        total: 2990,
        spans: [
          { name: 'GET /api/orders', start: 0, dur: 2990, tone: 'app' },
          { name: 'pool.acquire (chờ)', start: 0, dur: 1150, tone: 'danger' },
          { name: 'BEGIN · SELECT orders', start: 1150, dur: 5, tone: 'kernel' },
          { name: 'GET shipping /status (trong tx)', start: 1158, dur: 1832, tone: 'danger' },
          { name: '(transaction vẫn mở)', start: 1158, dur: 1832, tone: 'kernel', striped: true },
        ],
      };
  }
}

function TracePanel({ s, cause }: { s: S; cause: Cause }) {
  const tr = traceOf(cause, s.fixed);
  const X0 = 236;
  const X1 = 540;
  const sx = (t: number) => X0 + (t / tr.total) * (X1 - X0);
  return (
    <g>
      <Box x={PANEL.x} y={PANEL.y} w={PANEL.w} h={PANEL.h} title={`Trace · GET /api/orders · ${msText(tr.total)}`} sub={s.fixed ? 'sau khi sửa' : 'một request chậm lúc 09:16'} tone={s.fixed ? 'ok' : 'net'} />
      {tr.gap && (
        <g>
          <rect x={sx(tr.gap[0])} y={248} width={sx(tr.gap[1]) - sx(tr.gap[0])} height={20 * tr.spans.length} className="tone-danger" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeDasharray: '4 3' }} />
          <Label x={(sx(tr.gap[0]) + sx(tr.gap[1])) / 2} y={248 + 20 * tr.spans.length + 16} size={13} anchor="middle" tone="danger">
            2,35 s không có span nào: GC / tranh CPU
          </Label>
        </g>
      )}
      {tr.spans.map((sp, i) => {
        const y = 250 + i * 24;
        const w = Math.max(3, sx(sp.start + sp.dur) - sx(sp.start));
        return (
          <g key={i}>
            <Label x={34} y={y + 12} size={12.5} tone={sp.tone === 'danger' ? 'danger' : undefined}>
              {sp.name}
            </Label>
            <rect
              x={sx(sp.start)}
              y={y}
              width={w}
              height={16}
              rx={3}
              className={`tone-${sp.tone}`}
              style={{ fill: sp.striped ? 'var(--tone-bg)' : 'var(--tone)', stroke: 'var(--tone)', strokeDasharray: sp.striped ? '3 2' : undefined, opacity: 0.85 }}
            />
          </g>
        );
      })}
      <line x1={X0} x2={X1} y1={392} y2={392} style={{ stroke: 'var(--line-2)' }} />
      <Label x={X0} y={400} size={11} tone="muted">
        0
      </Label>
      <Label x={X1} y={400} size={11} anchor="end" tone="muted">
        {msText(tr.total)}
      </Label>
    </g>
  );
}

function LittlePanel({ s, cause }: { s: S; cause: Cause }) {
  const hold = cause === 'deploy' ? 1.8 : cause === 'index' ? 0.7 : cause === 'n1' ? 0.45 : 2.5;
  const need = Math.round(40 * hold);
  const scale = 340 / Math.max(need, 20);
  return (
    <g>
      <Box x={PANEL.x} y={PANEL.y} w={PANEL.w} h={PANEL.h} title="Định luật Little: connection cần = tốc độ đến × thời gian giữ" tone="kernel" />
      <Label x={40} y={258} size={14}>
        Bình thường: 40 req/s × 0,01 s = 0,4 connection
      </Label>
      <Label x={40} y={282} size={14} tone="danger">
        {`Bây giờ: 40 req/s × ${dec(hold)} s = ${need} connection`}
      </Label>
      <Label x={40} y={322} size={13} tone="muted">
        có
      </Label>
      <rect x={100} y={310} width={20 * scale} height={18} rx={4} className="tone-ok" style={{ fill: 'var(--tone)', opacity: 0.8 }} />
      <Label x={108 + 20 * scale} y={324} size={13} tone="ok">
        20 (pool)
      </Label>
      <Label x={40} y={354} size={13} tone="muted">
        cần
      </Label>
      <rect x={100} y={342} width={need * scale} height={18} rx={4} className="tone-danger" style={{ fill: 'var(--tone)', opacity: 0.8 }} />
      <Label x={108 + need * scale} y={356} size={13} tone="danger">
        {`${need}`}
      </Label>
      <Label x={40} y={390} size={13} tone="muted">
        {`Thiếu ${need - 20} → xếp hàng → chờ quá 3 s → 503. p99 = 3,0 s = timeout.`}
      </Label>
      {s.m.wait > 0 && (
        <Label x={540} y={258} size={13} anchor="end" tone="danger">
          {`⏳ ${s.m.wait} chờ/instance`}
        </Label>
      )}
    </g>
  );
}

function PgssPanel({ s, cause }: { s: S; cause: Cause }) {
  const rows: ReactNode[][] =
    cause === 'index'
      ? [
          [<code key="q">order_items WHERE order_id = ANY($1)</code>, '20.615', red('540 ms'), red('95%')],
          [<code key="q">orders WHERE user_id = $1 LIMIT 20</code>, '20.615', '1,2 ms', '2%'],
          [<code key="q">products WHERE id = $1</code>, '98.000', '0,3 ms', '1%'],
          [<code key="q">UPDATE carts SET …</code>, '7.100', '2,1 ms', '0,4%'],
        ]
      : cause === 'n1'
        ? [
            [<code key="q">order_items WHERE order_id = $1</code>, red('412.300'), '0,9 ms', warnc('38%')],
            [<code key="q">orders WHERE user_id = $1 LIMIT 20</code>, '20.615', '1,4 ms', '3%'],
            [<code key="q">products WHERE id = $1</code>, '98.000', '0,6 ms', '6%'],
            [<code key="q">UPDATE carts SET …</code>, '7.100', '3,0 ms', '2%'],
          ]
        : [
            [<code key="q">order_items WHERE order_id = $1</code>, red('412.300'), red('86,4 ms'), red('91%')],
            [<code key="q">orders WHERE user_id = $1 LIMIT 20</code>, '20.615', '1,2 ms', '1%'],
            [<code key="q">products WHERE id = $1</code>, '98.000', '0,3 ms', '0,5%'],
            [<code key="q">UPDATE carts SET …</code>, '7.100', '2,1 ms', '0,3%'],
          ];
  return (
    <Tbl
      title="pg_stat_statements · 09:00–09:24 · theo total_exec_time"
      tone="net"
      head={['query', 'calls', 'mean', '% DB']}
      widths={[260, 90, 90, 0]}
      hl={s.hl}
      rows={rows}
      foot={
        <span style={{ color: 'var(--muted)' }}>
          {cause === 'index' ? 'calls = số request: không N+1, nhưng mỗi lần 540 ms.' : 'calls order_items / calls orders = 412.300 / 20.615 = 20.'}
        </span>
      }
    />
  );
}

function ExplainPanel({ s }: { s: S }) {
  const lines = s.fixed
    ? [
        ['Index Scan using order_items_order_id_idx on order_items', 'ok'],
        ['  (actual time=0.021..0.034 rows=3 loops=1)', 'muted'],
        ['  Index Cond: (order_id = 98123)', 'ok'],
        ['  Buffers: shared hit=5', 'ok'],
        ['Planning Time: 0.08 ms', 'muted'],
        ['Execution Time: 0.05 ms', 'ok'],
      ]
    : [
        ['Seq Scan on order_items', 'danger'],
        ['  (actual time=41.2..86.1 rows=3 loops=1)', 'muted'],
        ['  Filter: (order_id = 98123)', 'text'],
        ['  Rows Removed by Filter: 5999997', 'danger'],
        ['  Buffers: shared hit=75000', 'danger'],
        ['Execution Time: 86.2 ms', 'danger'],
      ];
  return (
    <Html x={PANEL.x} y={PANEL.y} w={PANEL.w} h={PANEL.h}>
      <div className={`minitable tone-${s.fixed ? 'ok' : 'danger'}`} style={{ height: '100%' }}>
        <div className="minitable-title">{s.fixed ? 'EXPLAIN (ANALYZE, BUFFERS) · sau CREATE INDEX' : 'EXPLAIN (ANALYZE, BUFFERS) · trước'}</div>
        <div style={{ padding: '6px 12px', fontFamily: 'var(--mono)', fontSize: 12.5, lineHeight: 1.6 }}>
          {lines.map(([t, c], i) => (
            <div key={i} style={{ whiteSpace: 'pre', color: c === 'text' ? 'var(--text)' : `var(--c-${c})`, fontWeight: c === 'danger' || c === 'ok' ? 700 : 400 }}>
              {t}
            </div>
          ))}
        </div>
        <div style={{ padding: '0 12px', fontSize: 13.5, color: 'var(--muted)' }}>
          {s.fixed ? '5 trang thay vì 75.000: nhanh hơn ~1.700 lần.' : 'Đọc 6 triệu dòng để lấy 3 dòng.'}
        </div>
      </div>
    </Html>
  );
}

function ActivityPanel({ s }: { s: S }) {
  const rows: [string, string, number, Tone][] = [
    ['idle in transaction', 'Client / ClientRead', 78, 'danger'],
    ['active', '–', 3, 'ok'],
    ['idle (trong pool)', 'Client / ClientRead', 0, 'muted'],
  ];
  return (
    <g>
      <Box x={PANEL.x} y={PANEL.y} w={PANEL.w} h={PANEL.h} title="pg_stat_activity · 09:16 (đếm theo state)" sub="connection của role api" tone="danger" />
      {rows.map(([st, we, n, tone], i) => {
        const y = 262 + i * 34;
        return (
          <g key={st}>
            <Label x={36} y={y + 12} size={14} tone={tone === 'muted' ? 'muted' : undefined}>
              {st}
            </Label>
            <Label x={36} y={y + 26} size={11} tone="muted" mono>
              {we}
            </Label>
            <rect x={200} y={y} width={Math.max(4, n * 3.6)} height={16} rx={4} className={`tone-${tone}`} style={{ fill: 'var(--tone)', opacity: 0.85 }} />
            <Label x={208 + Math.max(4, n * 3.6)} y={y + 13} size={14} weight={700} tone={tone}>
              {String(n)}
            </Label>
          </g>
        );
      })}
      <Label x={36} y={378} size={13.5}>
        {`DB CPU ${s.m.dbCpu}%: Postgres rảnh, nó đang chờ app gửi câu tiếp.`}
      </Label>
      <Label x={36} y={396} size={13} tone="muted">
        App thì đang chờ shipping-svc, tay vẫn cầm connection.
      </Label>
    </g>
  );
}

function HeapPanel({ s }: { s: S }) {
  const X0 = 40;
  const X1 = 300;
  const Y0 = 258;
  const Y1 = 380;
  const pts: string[] = [];
  const n = 14;
  for (let i = 0; i <= n; i++) {
    const x = X0 + (i / n) * (X1 - X0);
    const live = s.fixed ? 40 : 40 + (i / n) * 52;
    const peak = s.fixed ? 55 : Math.min(98, live + 10);
    pts.push(`${x.toFixed(1)},${(Y1 - (peak / 100) * (Y1 - Y0)).toFixed(1)}`);
    pts.push(`${(x + 6).toFixed(1)},${(Y1 - (live / 100) * (Y1 - Y0)).toFixed(1)}`);
  }
  const profile: [string, string][] = s.fixed
    ? [
        ['prices (LRU 50k)', '9 MB'],
        ['http buffers', '38 MB'],
        ['pgx conn', '12 MB'],
      ]
    : [
        ['priceCache (sync.Map)', '1,6 GB'],
        ['http buffers', '41 MB'],
        ['pgx conn', '12 MB'],
      ];
  return (
    <g>
      <Box x={PANEL.x} y={PANEL.y} w={PANEL.w} h={PANEL.h} title={s.fixed ? 'Runtime · sau khi sửa' : 'Runtime · heap và GC (1 pod)'} sub={s.fixed ? 'heap đi ngang' : 'live heap cao dần sau mỗi GC'} tone={s.fixed ? 'ok' : 'danger'} />
      <line x1={X0} x2={X1} y1={Y0 + 2} y2={Y0 + 2} className="tone-danger" style={{ stroke: 'var(--tone)', strokeDasharray: '4 3' }} />
      <Label x={X1} y={Y0 - 2} size={11} anchor="end" tone="danger">
        giới hạn
      </Label>
      <polyline points={pts.join(' ')} className={`tone-${s.fixed ? 'ok' : 'danger'}`} style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2 }} />
      <line x1={X0} x2={X1 + 6} y1={Y1} y2={Y1} style={{ stroke: 'var(--line-2)' }} />
      <Label x={X0} y={Y1 + 16} size={11} tone="muted">
        08:40
      </Label>
      <Label x={X1} y={Y1 + 16} size={11} anchor="end" tone="muted">
        {s.fixed ? '11:30' : '09:16'}
      </Label>
      <Label x={326} y={262} size={13} weight={700}>
        heap profile (inuse)
      </Label>
      {profile.map(([k, v], i) => (
        <g key={k}>
          <Label x={326} y={286 + i * 22} size={12.5} tone={i === 0 && !s.fixed ? 'danger' : undefined}>
            {k}
          </Label>
          <Label x={540} y={286 + i * 22} size={12.5} anchor="end" weight={700} tone={i === 0 && !s.fixed ? 'danger' : 'muted'}>
            {v}
          </Label>
        </g>
      ))}
      <Label x={326} y={366} size={12.5} tone={s.fixed ? 'ok' : 'danger'}>
        {s.fixed ? 'GC pause p99 10 ms' : `GC pause p99 ${s.m.gcPause} ms`}
      </Label>
      <Label x={326} y={386} size={12.5} tone={s.fixed ? 'ok' : 'danger'}>
        {s.fixed ? 'GC CPU 3% · 0 OOMKilled' : 'GC CPU 45% · 3 OOMKilled'}
      </Label>
    </g>
  );
}

const MATRIX: Record<Cause, Record<Mit, 'fix' | 'worse' | 'none' | 'partial'>> = {
  deploy: { rollback: 'fix', pool: 'worse', scale: 'worse' },
  index: { rollback: 'fix', pool: 'worse', scale: 'worse' },
  n1: { rollback: 'fix', pool: 'worse', scale: 'worse' },
  gc: { rollback: 'fix', pool: 'none', scale: 'partial' },
  downstream: { rollback: 'none', pool: 'worse', scale: 'none' },
};
const RIGHT: Record<Cause, string> = {
  deploy: 'rollback',
  index: 'rollback',
  n1: 'rollback',
  gc: 'rollback',
  downstream: 'tắt flag / fallback',
};

function ComparePanel({ cause, mit }: { cause: Cause; mit: Mit }) {
  const sym = (k: 'fix' | 'worse' | 'none' | 'partial') => (k === 'fix' ? okc('✓ hồi phục') : k === 'worse' ? red('✗ tệ hơn') : k === 'none' ? red('✗ không đổi') : warnc('~ đỡ chút'));
  const causes: Cause[] = ['deploy', 'index', 'n1', 'gc', 'downstream'];
  const short: Record<Cause, string> = { deploy: 'N+1 + thiếu index', index: 'thiếu index', n1: 'N+1', gc: 'GC / heap', downstream: 'shipping chậm' };
  return (
    <Html x={PANEL.x} y={PANEL.y} w={PANEL.w} h={PANEL.h}>
      <div className="minitable tone-dns" style={{ height: '100%' }}>
        <div className="minitable-title">Biện pháp × nguyên nhân (cột đậm: bạn chọn)</div>
        <table style={{ tableLayout: 'fixed' }}>
          <colgroup>
            <col style={{ width: 130 }} />
            <col />
            <col />
            <col />
            <col style={{ width: 120 }} />
          </colgroup>
          <thead>
            <tr>
              <th>Nguyên nhân</th>
              {(['rollback', 'pool', 'scale'] as Mit[]).map((m) => (
                <th key={m} style={{ fontWeight: m === mit ? 800 : 400, textDecoration: m === mit ? 'underline' : undefined }}>
                  {m === 'rollback' ? 'Rollback' : m === 'pool' ? 'Pool 60' : '8 instance'}
                </th>
              ))}
              <th>Nên làm</th>
            </tr>
          </thead>
          <tbody>
            {causes.map((c) => (
              <tr key={c} className={c === cause ? 'is-hl' : undefined}>
                <td style={cellStyle({ fontFamily: 'var(--hand)', fontSize: 14 })}>{short[c]}</td>
                {(['rollback', 'pool', 'scale'] as Mit[]).map((m) => (
                  <td key={m} style={cellStyle({ fontSize: 12.5 })}>
                    {sym(MATRIX[c][m])}
                  </td>
                ))}
                <td style={cellStyle({ fontSize: 12.5 })}>{RIGHT[c]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Html>
  );
}

function PostmortemPanel({ cause, mit }: { cause: Cause; mit: Mit }) {
  const sc = scenario(cause, mit);
  const rows: [string, string, Tone][] = [
    ['08:40', 'Deploy v2.31', 'app'],
    ['09:00', 'Push, traffic ×3', 'dns'],
    ['09:02', 'Người dùng bắt đầu lỗi', 'danger'],
    ['09:07', 'Cảnh báo kêu (TTD 5 phút)', 'danger'],
    ['09:19', `${MIT_NAME[mit]}${sc.o.kind === 'fix' ? '' : ' (không cứu được)'}`, sc.o.kind === 'fix' ? 'ok' : 'kernel'],
    [hhmm(sc.rec), `Hồi phục (TTM ${sc.rec - 542} phút)`, 'ok'],
    ['11:00', `Sửa gốc lên 100%`, 'ok'],
  ];
  return (
    <Html x={PANEL.x} y={PANEL.y} w={PANEL.w} h={PANEL.h}>
      <div className="minitable tone-dns" style={{ height: '100%' }}>
        <div className="minitable-title">Postmortem INC-0907 · dòng thời gian</div>
        <div style={{ padding: '4px 12px' }}>
          {rows.map(([t, e, tone], i) => (
            <div key={i} style={{ display: 'flex', gap: 12, fontSize: 14, lineHeight: '23px', whiteSpace: 'nowrap' }}>
              <span style={{ fontFamily: 'var(--mono)', fontSize: 12.5, color: 'var(--muted)', width: 44 }}>{t}</span>
              <span style={{ color: `var(--c-${tone})`, fontWeight: tone === 'danger' ? 700 : 500 }}>{e}</span>
            </div>
          ))}
        </div>
      </div>
    </Html>
  );
}

function ActionsPanel({ cause }: { cause: Cause }) {
  const items: [string, string, string][] =
    cause === 'gc'
      ? [
          ['Ngăn', 'Lint: cache trong RAM phải có trần + TTL', 'BE lead'],
          ['Ngăn', 'Load test 30 phút trước release lớn', 'QA'],
          ['Phát hiện', 'Cảnh báo GC pause + heap > 85%', 'SRE'],
          ['Phát hiện', 'Dashboard runtime cho mỗi service', 'SRE'],
          ['Giảm thiểu', 'GOMEMLIMIT / MaxRAMPercentage có khoảng thở', 'BE'],
        ]
      : cause === 'downstream'
        ? [
            ['Ngăn', 'Mọi client HTTP phải có timeout (lint)', 'BE lead'],
            ['Ngăn', 'Không gọi mạng trong transaction', 'BE'],
            ['Phát hiện', 'Cảnh báo idle in transaction + p99 phụ thuộc', 'SRE'],
            ['Giảm thiểu', 'Feature flag cho mọi phụ thuộc không cốt lõi', 'BE'],
            ['Giảm thiểu', 'idle_in_transaction_session_timeout = 5s', 'DBA'],
          ]
        : [
            ['Ngăn', 'CI: FK thiếu index → fail migration', 'DBA'],
            ['Ngăn', 'Test đếm số query / request (N+1)', 'BE lead'],
            ['Phát hiện', 'Cảnh báo pool waiting > 5 trong 2 phút', 'SRE'],
            ['Phát hiện', 'Canary tự so p99 trước khi lên 100%', 'SRE'],
            ['Giảm thiểu', 'statement_timeout 2s cho role api', 'DBA'],
          ];
  return (
    <Tbl
      title="Việc cần làm (mỗi việc có người phụ trách + hạn)"
      tone="ok"
      head={['Loại', 'Việc', 'Ai']}
      widths={[90, 0, 80]}
      rows={items.map(([k, v, w]) => [<span key="k" style={{ color: k === 'Ngăn' ? 'var(--c-ok)' : k === 'Phát hiện' ? 'var(--c-net)' : 'var(--c-kernel)', fontWeight: 700 }}>{k}</span>, v, w])}
    />
  );
}

function FeedPanel({ s }: { s: S }) {
  const vis = s.feed.slice(-12);
  return (
    <Html x={576} y={48} w={364} h={356}>
      <div className="minitable tone-app" style={{ height: '100%' }}>
        <div className="minitable-title"># inc-0907 · kênh sự cố</div>
        <div style={{ padding: '4px 10px' }}>
          {vis.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontSize: 14 }}>(chưa có gì: một buổi sáng yên bình)</div>
          ) : (
            vis.map((f, i) => (
              <div
                key={i}
                style={{
                  display: 'flex',
                  gap: 6,
                  fontSize: 13,
                  lineHeight: '25px',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  background: i === vis.length - 1 ? 'color-mix(in srgb, var(--c-app) 10%, transparent)' : undefined,
                }}
              >
                <span style={{ fontFamily: 'var(--mono)', fontSize: 11.5, color: 'var(--muted)', flex: '0 0 38px' }}>{hhmm(f.t)}</span>
                <b style={{ flex: '0 0 auto', color: `var(--c-${f.tone === 'muted' ? 'app' : f.tone})` }}>{f.who}</b>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.text}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </Html>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const cause = parseCause(inputs.cause);
  const mit = parseMit(inputs.mitigation);
  const m = s.m;
  const tiles: { label: string; value: string; tone: Tone }[] = [
    { label: 'Giờ', value: hhmm(s.now), tone: 'app' },
    { label: 'p99 toàn API', value: msText(m.p99), tone: m.p99 >= 1000 ? 'danger' : m.p99 >= 300 ? 'kernel' : 'ok' },
    { label: 'Lỗi 5xx', value: `${dec(m.err, m.err >= 1 ? 1 : 2)}%`, tone: m.err >= 1 ? 'danger' : 'ok' },
    { label: `Pool · ${m.wait} chờ`, value: `${m.pool}/${m.poolMax}`, tone: m.wait > 0 ? 'danger' : 'kernel' },
    { label: 'Postgres CPU', value: `${m.dbCpu}%`, tone: m.dbCpu >= 90 ? 'danger' : m.dbCpu >= 70 ? 'kernel' : 'ok' },
    { label: `API CPU · heap`, value: `${m.apiCpu}% · ${m.heap}%`, tone: m.apiCpu >= 85 || m.heap >= 85 ? 'danger' : 'muted' },
  ];
  return (
    <Stage label="Điều tra sự cố API chậm">
      <Label x={20} y={32} size={18} weight={700}>
        {s.head}
      </Label>
      <Pill x={940 - (s.phase.text.length * 6.7 + 14)} y={16} text={s.phase.text} tone={s.phase.tone} solid />

      <Chart s={s} />

      {s.panel === 'arch' && <Arch s={s} />}
      {s.panel === 'red' && <RedPanel s={s} />}
      {s.panel === 'use' && <UsePanel s={s} />}
      {s.panel === 'trace' && <TracePanel s={s} cause={cause} />}
      {s.panel === 'little' && <LittlePanel s={s} cause={cause} />}
      {s.panel === 'pgss' && <PgssPanel s={s} cause={cause} />}
      {s.panel === 'explain' && <ExplainPanel s={s} />}
      {s.panel === 'activity' && <ActivityPanel s={s} />}
      {s.panel === 'heap' && <HeapPanel s={s} />}
      {s.panel === 'compare' && <ComparePanel cause={cause} mit={mit} />}
      {s.panel === 'postmortem' && <PostmortemPanel cause={cause} mit={mit} />}
      {s.panel === 'actions' && <ActionsPanel cause={cause} />}

      <FeedPanel s={s} />

      {tiles.map((t, i) => (
        <Html key={i} x={20 + i * 155} y={414} w={147} h={60}>
          <div className={`minitable tone-${t.tone}`} style={{ height: '100%', padding: '3px 10px' }}>
            <div style={{ fontSize: 13, color: 'var(--muted)', whiteSpace: 'nowrap' }}>{t.label}</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: t.tone === 'muted' ? 'var(--text)' : 'var(--tone)', whiteSpace: 'nowrap', lineHeight: 1.2 }}>{t.value}</div>
          </div>
        </Html>
      ))}

      <Label x={20} y={508} size={15} tone="muted">
        {s.caption}
      </Label>
      {s.verdict && <Pill x={940 - (s.verdict.text.length * 6.7 + 14)} y={494} text={s.verdict.text} tone={s.verdict.tone} solid />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Bài toán &amp; con số</h2>
      <p>
        Shop chạy 4 instance API sau load balancer, mỗi instance pool 20 connection tới một Postgres 8 vCPU (<code>max_connections = 200</code>),
        thêm Redis và một service ngoài là shipping-svc. Bình thường: 400 request/giây buổi sớm, 1.200 request/giây cao điểm, p99 80 ms. Lúc 08:40
        deploy v2.31. Lúc 09:00 marketing gửi push, trang "Đơn của tôi" tăng từ 5 lên 160 request/giây. Lúc 09:07 cảnh báo kêu: p99 3 s, 6% lỗi.
      </p>
      <ul>
        <li>Trước sự cố: mỗi request giữ connection ~10 ms, mỗi instance cần chưa tới 1 connection.</li>
        <li>Trong sự cố (N+1 + thiếu index): mỗi request giữ ~1,8 s, mỗi instance cần ~72 connection, có 20.</li>
        <li>Handler có deadline 3 s: request chờ quá thì bị cắt, nên p99 "kẹt" đúng ở 3,0 s.</li>
      </ul>

      <h2>Vì sao code ngây thơ hỏng</h2>
      <p>
        Không có dòng code nào "sai" theo nghĩa trả kết quả sai. Code v2.31 trả đúng dữ liệu, test xanh, staging nhanh. Nó hỏng vì <b>chi phí</b>:
      </p>
      <ul>
        <li>
          <b>N+1</b>: vòng lặp gọi một query cho mỗi đơn. 20 đơn → 21 query, 21 round-trip, 21 lần xin pool. Khi pool đã cạn, một request xếp
          hàng 21 lần.
        </li>
        <li>
          <b>Thiếu index</b>: Postgres không tự tạo index cho khoá ngoại. <code>WHERE order_id = $1</code> thành Seq Scan 6 triệu dòng, 86 ms CPU
          mỗi lần. Trên staging 2.000 dòng thì 0,2 ms: không ai thấy.
        </li>
        <li>
          <b>Pool cạn là triệu chứng</b>: định luật Little, connection cần = tốc độ đến × thời gian giữ. Thời gian giữ tăng 180 lần thì pool cần
          tăng 180 lần. Không có pool nào đủ, và DB cũng không chịu nổi chừng đó query song song.
        </li>
        <li>
          Biến thể: <b>gọi HTTP trong transaction</b> không timeout (pool cạn dù DB rảnh), <b>cache không giới hạn</b> (GC thrash, OOMKilled).
          Cùng triệu chứng "p99 tăng", gốc khác hẳn.
        </li>
      </ul>

      <h2>Các cách giải</h2>
      <p>Chia hai pha: giảm thiểu (cầm máu trong vài phút) và sửa gốc (trong vài giờ).</p>
      <table>
        <thead>
          <tr>
            <th>Biện pháp</th>
            <th>Đúng khi</th>
            <th>Tốc độ</th>
            <th>Rủi ro / cái giá</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Rollback bản deploy</td>
            <td>Lỗi nằm trong bản mới, migration tương thích ngược</td>
            <td>3–5 phút</td>
            <td>Không cứu được lỗi của service khác; migration phá cấu trúc thì không rollback được</td>
          </tr>
          <tr>
            <td>Feature flag / tắt tính năng phụ</td>
            <td>Lỗi gắn với một tính năng hoặc một phụ thuộc</td>
            <td>Vài giây</td>
            <td>Phải chuẩn bị trước; tính năng bị tắt tạm</td>
          </tr>
          <tr>
            <td>Tăng pool</td>
            <td>Tải tăng thật, mỗi request vẫn nhanh, DB còn dư</td>
            <td>Restart</td>
            <td>DB đã bão hoà thì tệ hơn; vượt max_connections</td>
          </tr>
          <tr>
            <td>Scale thêm instance</td>
            <td>Nút thắt là CPU của app</td>
            <td>Vài phút</td>
            <td>Nhân số connection vào DB; tăng tải lên phụ thuộc đang ốm; tốn tiền</td>
          </tr>
          <tr>
            <td>Index CONCURRENTLY + batch query</td>
            <td>Sửa gốc cho query chậm và N+1</td>
            <td>Giờ</td>
            <td>Index tốn chỗ, làm ghi chậm hơn chút; CONCURRENTLY không chạy trong transaction</td>
          </tr>
          <tr>
            <td>Timeout + circuit breaker + fallback</td>
            <td>Sửa gốc cho phụ thuộc chậm</td>
            <td>Giờ</td>
            <td>Chọn timeout sai thì cắt nhầm request hợp lệ; fallback phải được test</td>
          </tr>
          <tr>
            <td>Cache có trần + TTL</td>
            <td>Sửa gốc cho heap phình</td>
            <td>Giờ</td>
            <td>Hit rate thấp hơn một chút</td>
          </tr>
        </tbody>
      </table>
      <p className="muted">
        Đơn giản hoá: số liệu (CPU, p99, số lỗi) lấy từ một mô hình tay để các nhánh so sánh được với nhau, không phải đo thật. Trace được rút gọn
        (18 span ở giữa gộp thành một thanh).
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Tăng pool khi pool cạn</b>. Hãy hỏi vì sao connection bị giữ lâu trước. Postgres hiệu quả nhất khi số query đang chạy cỡ vài lần số
          core; vài trăm connection bận làm mọi thứ chậm hơn.
        </li>
        <li>
          <b>Tìm gốc trước khi cầm máu</b>: 40 phút đọc code trong khi người dùng chịu lỗi. Cầm máu trước, đã lưu lại bằng chứng (trace, profile,
          pg_stat_statements) thì tìm gốc sau.
        </li>
        <li>
          <b>Rollback theo phản xạ</b> khi lỗi không nằm ở mình (shipping-svc). Mất 5 phút và tưởng nhầm đã thử hết cách.
        </li>
        <li>
          <b>Chỉ nhìn trung bình</b>: latency trung bình có thể chỉ tăng gấp đôi trong khi p99 tăng 40 lần.
        </li>
        <li>
          <b>Chỉ đo thời gian query, không đo thời gian chờ pool</b>: dashboard DB đẹp, người dùng vẫn chờ 3 s.
        </li>
        <li>
          <b>CREATE INDEX không CONCURRENTLY trên production</b>: chặn mọi ghi vào bảng trong lúc tạo, một sự cố mới chồng lên sự cố cũ.
        </li>
        <li>
          <b>Client HTTP không timeout</b> và gọi mạng trong lúc giữ transaction.
        </li>
        <li>
          <b>Postmortem đổ lỗi</b>: lần sau không ai dám kể thật chuyện gì đã xảy ra.
        </li>
      </ul>

      <h2>Vận hành</h2>
      <p>Metric nên có trên dashboard của mọi API:</p>
      <ul>
        <li>
          <b>RED theo endpoint</b>: rate, % lỗi, p50/p95/p99 (histogram, không phải summary, để gộp được nhiều instance).
        </li>
        <li>
          <b>Pool</b>: đang dùng, đang chờ, thời gian chờ (HikariCP <code>hikaricp_connections_pending</code>, pg <code>waitingCount</code>, pgx{' '}
          <code>AcquireDuration</code>, Npgsql <code>pending_requests</code>).
        </li>
        <li>
          <b>Postgres</b>: CPU, số connection theo state (postgres_exporter), top query theo total time (pg_stat_statements), lock wait, replica lag.
        </li>
        <li>
          <b>Runtime</b>: heap, GC pause, số OOMKilled/restart. <b>Phụ thuộc</b>: p99 và % lỗi của mỗi service gọi ra ngoài.
        </li>
        <li>Annotation deploy/flag/migration trên mọi biểu đồ.</li>
      </ul>
      <p>Cảnh báo: page theo triệu chứng (p99, % lỗi, theo SLO); ticket theo nguyên nhân (pool waiting, DB CPU, idle in transaction, GC).</p>
      <p>
        <b>Runbook "API chậm"</b> (dán vào wiki, link từ cảnh báo):
      </p>
      <ol>
        <li>Ack, mở kênh sự cố, chọn IC. Cập nhật status page nếu {'>'} 5% lỗi.</li>
        <li>RED: một endpoint hay tất cả? Endpoint không dùng DB có chậm không?</li>
        <li>USE: pool có hàng chờ? DB CPU? API CPU/heap? Phụ thuộc ngoài?</li>
        <li>Annotation: deploy/flag/migration/traffic trong 2 giờ qua?</li>
        <li>Trace 3 request chậm nhất. Lưu link trace, chụp profile nếu nghi GC.</li>
        <li>Cầm máu: rollback nếu có deploy liên quan; tắt flag; giảm tải (rate limit, tắt job nền). Không tăng pool khi DB {'>'} 85% CPU.</li>
        <li>
          Khi đã ổn: <code>pg_stat_statements</code>, <code>EXPLAIN (ANALYZE, BUFFERS)</code> trên replica, viết postmortem trong 48 giờ.
        </li>
      </ol>

      <h2>Kiểm tra bằng tay</h2>
      <pre>
        <code>{`-- Postgres: ai đang giữ connection, đang chờ gì
SELECT state, wait_event_type, wait_event, count(*)
FROM pg_stat_activity GROUP BY 1,2,3 ORDER BY 4 DESC;

-- Query tốn nhất từ lúc reset (reset trước khi tái hiện)
SELECT pg_stat_statements_reset();
SELECT left(query,60), calls, mean_exec_time, total_exec_time
FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 5;

-- Tái hiện thiếu index trên máy
CREATE TABLE order_items AS
SELECT g AS id, (random()*300000)::bigint AS order_id, 1 AS qty
FROM generate_series(1, 6000000) g;
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM order_items WHERE order_id = 42;
CREATE INDEX CONCURRENTLY ON order_items (order_id);`}</code>
      </pre>
      <pre>
        <code>{`# Tải giả lập: 160 rps vào trang đơn hàng trong 2 phút (k6)
k6 run -e RATE=160 orders.js
# hoặc: hey -z 2m -q 40 -c 200 http://localhost:8080/api/orders

# Trong lúc chạy, xem pool chờ trên Prometheus
curl -s localhost:8080/metrics | grep -E 'pool_(waiting|in_use)'

# Heap profile Go / dump Java / .NET
go tool pprof -top http://localhost:6060/debug/pprof/heap
jcmd <pid> GC.heap_dump /tmp/heap.hprof
dotnet-gcdump collect -p <pid>

# Giả lập shipping-svc chậm 2,5 s
toxiproxy-cli toxic add -t latency -a latency=2500 shipping`}</code>
      </pre>
      <p>
        Để tự thấy pool cạn: đặt pool 5, chạy k6 với 50 VU vào endpoint N+1, xem <code>pool_waiting</code> tăng và p99 dính ở đúng giá trị
        timeout. Rồi thêm index và chạy lại.
      </p>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>p99 tăng từ 80 ms lên 3 s. Bạn nhìn những metric nào, theo thứ tự nào?</li>
        <li>Pool connection cạn. Vì sao tăng pool thường làm tệ hơn? Khi nào tăng pool là đúng?</li>
        <li>Định luật Little áp dụng thế nào cho pool connection và thread pool?</li>
        <li>Phát hiện N+1 từ metric/DB mà không đọc code thế nào?</li>
        <li>CREATE INDEX CONCURRENTLY khác CREATE INDEX thế nào? Nếu nó lỗi giữa chừng thì sao?</li>
        <li>Pool cạn nhưng CPU Postgres chỉ 20%. Bạn nghi gì và kiểm tra bằng câu lệnh nào?</li>
        <li>RED và USE khác nhau thế nào? Cảnh báo theo triệu chứng hay theo nguyên nhân?</li>
        <li>Một postmortem tốt có những phần nào? "Blameless" nghĩa là gì trên thực tế?</li>
      </ol>

      <h2>Bài tập tự làm</h2>
      <ol>
        <li>Dựng API + Postgres + Prometheus + Grafana + Tempo bằng docker compose. Gắn histogram latency, metric pool, trace OpenTelemetry.</li>
        <li>Tạo bảng 6 triệu dòng không index, viết endpoint N+1. Chạy k6 160 rps, chụp dashboard RED/USE và một trace chậm.</li>
        <li>Thử "giảm thiểu" bằng tăng pool lên 100. Ghi lại CPU DB và p99 trước/sau.</li>
        <li>Sửa bằng CREATE INDEX CONCURRENTLY + batch ANY($1). Viết test đếm số query mỗi request (fail nếu {'>'} 3).</li>
        <li>Viết luật cảnh báo DbPoolSaturated và một postmortem 1 trang cho sự cố bạn vừa gây ra.</li>
      </ol>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/database/connection-pool">Connection pool</a>, <a href="/courses/database/n-plus-one">N+1 query</a>,{' '}
          <a href="/courses/database/indexing">Index</a>, <a href="/courses/database/query-planner">Query planner và EXPLAIN</a>.
        </li>
        <li>
          <a href="/courses/infrastructure-devops/prometheus-grafana">Prometheus &amp; Grafana</a>,{' '}
          <a href="/courses/infrastructure-devops/logging-tracing">Logging &amp; tracing</a>,{' '}
          <a href="/courses/infrastructure-devops/slo-alerting">SLO &amp; cảnh báo</a>, <a href="/courses/infrastructure-devops/profiling">Profiling</a>.
        </li>
        <li>
          <a href="/courses/operating-systems/garbage-collection">Garbage collection</a>, <a href="/courses/operating-systems/memory-leak">Rò rỉ bộ nhớ</a>.
        </li>
        <li>
          <a href="/courses/scalability-reliability/circuit-breaker">Circuit breaker</a>,{' '}
          <a href="/courses/scalability-reliability/retry-backoff">Retry &amp; backoff</a>,{' '}
          <a href="/courses/database/zero-downtime-migration">Migration không downtime</a>,{' '}
          <a href="/courses/infrastructure-devops/cicd-deploy">CI/CD &amp; canary</a>.
        </li>
        <li>
          Cùng bộ bài toán: <a href="/courses/capstone/cache-stampede">Cache stampede</a>, <a href="/courses/capstone/deep-pagination">Phân trang sâu</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'slow-api-incident',
  section: 'capstone',
  order: 920,
  level: 'Middle',
  title: 'Sự cố: API p99 từ 80 ms lên 3 giây lúc 9 giờ sáng',
  short: 'Điều tra có phương pháp: metric, trace, pool, slow query, GC',
  summary:
    'Từ cảnh báo p99 tới nguyên nhân gốc: đọc dashboard RED/USE, trace một request chậm, phát hiện pool cạn do một query mất index và N+1, sửa tạm, sửa gốc và viết postmortem.',
  code: [
    { name: 'orders', lang: 'go', source: '', variants: ORDERS, caption: 'Handler v2.31 (N+1), bản sửa, gọi shipping-svc, cache, metric pool' },
    { name: 'incident.sql', lang: 'sql', source: SQL, caption: 'Migration, câu điều tra, index, hàng rào' },
    { name: 'alerts.yaml', lang: 'yaml', source: ALERTS, caption: 'Luật cảnh báo Prometheus' },
  ],
  inputs: [
    {
      key: 'cause',
      label: 'Nguyên nhân thật',
      type: 'select',
      options: [
        { value: 'deploy', label: 'Deploy v2.31: N+1 + thiếu index' },
        { value: 'index', label: 'Chỉ thiếu index' },
        { value: 'n1', label: 'Chỉ N+1 (index đã có)' },
        { value: 'gc', label: 'GC pause: cache phình heap' },
        { value: 'downstream', label: 'shipping-svc chậm, không timeout' },
      ],
    },
    {
      key: 'mitigation',
      label: 'Biện pháp giảm thiểu đầu tiên',
      type: 'select',
      options: [
        { value: 'rollback', label: 'Rollback về v2.30' },
        { value: 'pool', label: 'Tăng pool 20 → 60' },
        { value: 'scale', label: 'Scale 4 → 8 instance' },
      ],
    },
  ],
  defaults: { cause: 'deploy', mitigation: 'rollback' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'net', label: 'p99, trace, điều tra' },
    { tone: 'kernel', label: 'Postgres, pool' },
    { tone: 'app', label: 'API, deploy' },
    { tone: 'danger', label: 'Bão hoà, lỗi' },
    { tone: 'ok', label: 'Hồi phục, đã sửa' },
  ],
};

export default lesson;
