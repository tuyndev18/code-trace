import type { CSSProperties } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Mover, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Scenario = 'web' | 'bff' | 'slow' | 'reject';
type Lane = 'C' | 'G' | 'B' | 'U' | 'O' | 'R';
type PipeKey = 'tls' | 'rid' | 'jwt' | 'rl' | 'route' | 'up' | 'log';
type PipeSt = 'todo' | 'run' | 'ok' | 'fail' | 'skip';

interface Msg {
  id: string;
  from: Lane;
  to: Lane;
  text: string;
  tone: Tone;
  lost?: boolean;
}
interface Hdr {
  k: string;
  v: string;
  tone?: Tone;
}
interface Bar {
  k: string;
  v: number;
  unit: string;
  tone: Tone;
}
interface S {
  msgs: Msg[];
  pipe: Record<PipeKey, { st: PipeSt; info: string }>;
  hdrTitle: string;
  hdrs: Hdr[];
  barTitle: string;
  bars: Bar[];
  pill: Partial<Record<Lane, { text: string; tone: Tone }>>;
  checks: { t: string; ok: boolean }[];
  clock: string;
  verdict: { text: string; tone: Tone } | null;
}

const RID = '9f1c2b7e…';
const TRACE = '00-4bf92f35…-00f067aa…-01';

/* ---------------- Code ---------------- */

const GATEWAY_YAML = `# gateway.yaml: cấu hình gateway (cú pháp rút gọn, ý tưởng giống Kong / Envoy / APISIX)
listeners:
  - port: 443
    tls: { cert: /etc/tls/api.shop.vn.pem, min_version: TLSv1.2 }   # TLS kết thúc ở đây
    http2: true
    max_body: 1MB                                # chặn body khổng lồ ngay ở cửa

filters:                                         # chạy cho MỌI route, đúng thứ tự này
  - strip_headers: [X-User-Id, X-User-Role]      # không tin header danh tính client tự gửi
  - request_id: { header: X-Request-Id, generate_if_missing: true }
  - tracing: { propagate: traceparent, sample: 0.05 }       # W3C Trace Context
  - jwt:
      jwks_uri: https://auth.shop.vn/.well-known/jwks.json  # public key, cache 10 phút
      issuer: https://auth.shop.vn
      audience: api.shop.vn
      algorithms: [RS256]                        # không chấp nhận "none" hay HS256
      claims_to_headers: { sub: X-User-Id, role: X-User-Role }
  - rate_limit:
      key: jwt.sub                               # theo user, không theo IP
      limit: 100/minute
      store: redis://ratelimit:6379              # bộ đếm DÙNG CHUNG cho mọi replica
      on_store_error: allow                      # Redis chết: fail-open
  - access_log: { format: json, fields: [request_id, route, status, upstream_ms, total_ms] }

routes:
  - match: { prefix: /api/orders }
    strip_prefix: /api                           # /api/orders/42 → /orders/42
    upstream: orders.svc:8080                    # service discovery (DNS của K8s), nhiều pod
    canary: { upstream: orders-v2.svc:8080, weight: 5% }    # 5% traffic sang bản mới
    timeout: 3s                                  # tổng, tính cả các lần retry
    retry: { max_attempts: 2, per_try_timeout: 1s, on: [5xx, reset, timeout], methods: [GET, HEAD] }
    outlier_detection: { consecutive_errors: 5, eject_for: 30s }
  - match: { prefix: /api/users }
    strip_prefix: /api
    upstream: users.svc:8080
    timeout: 2s
  - match: { prefix: /mobile/ }
    upstream: bff-mobile.svc:8080                # BFF riêng cho app di động
    timeout: 2s
    retry: { max_attempts: 1 }                   # BFF tự quyết retry bên trong
`;

const BFF_CODE: CodeFile['variants'] = {
  go: {
    file: 'bff.go',
    source: `// bff.go: Backend-for-Frontend cho app di động (net/http)
func mobileHome(w http.ResponseWriter, r *http.Request) { // GET /mobile/home «route»
	uid := r.Header.Get("X-User-Id") // gateway đã kiểm JWT
	fwd := http.Header{"X-Request-Id": {r.Header.Get("X-Request-Id")}, «fwd»
		"Traceparent": {r.Header.Get("Traceparent")}} // truyền tiếp: trace liền mạch «fwd»
	var user User
	var orders []Order
	var reco []Item
	var userErr, ordErr, recoErr error
	var wg sync.WaitGroup // gọi SONG SONG, chờ đủ cả 3 (kể cả nhánh lỗi) «fan»
	wg.Go(func() { userErr = get(r.Context(), "http://users.svc/users/"+uid, fwd, 300, &user) }) «fan»
	wg.Go(func() { ordErr = get(r.Context(), "http://orders.svc/orders?limit=3&user="+uid, fwd, 500, &orders) }) «fan»
	wg.Go(func() { recoErr = get(r.Context(), "http://reco.svc/reco?user="+uid, fwd, 400, &reco) }) // phụ «fan»
	wg.Wait()
	if userErr != nil { // dữ liệu BẮT BUỘC «must»
		w.WriteHeader(http.StatusBadGateway) «must»
		json.NewEncoder(w).Encode(map[string]string{"error": "user_unavailable"}) «must»
		return
	}
	home := HomeView{Name: user.DisplayName, Avatar: user.AvatarURL + "?w=96", // chỉ trường màn hình cần «shape»
		RecentOrders: []OrderLite{}, Reco: []Item{}} «shape»
	if ordErr == nil { «shape»
		home.RecentOrders = slim(orders) // chỉ id, total, status «shape»
	}
	if recoErr == nil { // phụ lỗi: giữ mảng rỗng «shape»
		home.Reco = reco[:min(6, len(reco))] «shape»
	}
	json.NewEncoder(w).Encode(home)
}

func get(ctx context.Context, url string, h http.Header, ms int, out any) error { «timeout»
	ctx, cancel := context.WithTimeout(ctx, time.Duration(ms)*time.Millisecond) // timeout riêng «timeout»
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	req.Header = h
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return err // hết hạn: context deadline exceeded
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		return fmt.Errorf("status %d", res.StatusCode)
	}
	return json.NewDecoder(res.Body).Decode(out)
}
`,
  },
  node: {
    file: 'bff.ts',
    source: `// bff.ts: Backend-for-Frontend cho app di động (Express)
app.get("/mobile/home", async (req, res) => { «route»
  const userId = req.get("X-User-Id");                 // gateway đã kiểm JWT
  const fwd = { "X-Request-Id": req.get("X-Request-Id") ?? "", «fwd»
                traceparent: req.get("traceparent") ?? "" };  // truyền tiếp: trace liền mạch «fwd»
  const [user, orders, reco] = await Promise.allSettled([  // gọi SONG SONG «fan»
    get<User>(\`http://users.svc/users/\${userId}\`, fwd, 300), «fan»
    get<Order[]>(\`http://orders.svc/orders?user=\${userId}&limit=3\`, fwd, 500), «fan»
    get<Item[]>(\`http://reco.svc/reco?user=\${userId}\`, fwd, 400),   // phụ: lỗi thì bỏ qua «fan»
  ]);
  if (user.status === "rejected")                       // dữ liệu BẮT BUỘC «must»
    return res.status(502).json({ error: "user_unavailable" }); «must»
  res.json({                                            // chỉ trả trường màn hình cần «shape»
    name: user.value.displayName, «shape»
    avatar: user.value.avatarUrl + "?w=96",              // ảnh nhỏ cho điện thoại «shape»
    recentOrders: orders.status === "fulfilled" «shape»
      ? orders.value.map((o) => ({ id: o.id, total: o.total, status: o.status })) : [], «shape»
    reco: reco.status === "fulfilled" ? reco.value.slice(0, 6) : [], «shape»
  });
});

async function get<T>(url: string, headers: Record<string, string>, ms: number): Promise<T> { «timeout»
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(ms) }); // timeout riêng «timeout»
  if (!r.ok) throw new Error(String(r.status));
  return (await r.json()) as T;
}
`,
  },
  java: {
    file: 'MobileHomeController.java',
    source: `// MobileHomeController.java: BFF cho app di động (Spring Boot, RestClient)
@RestController
@RequiredArgsConstructor
class MobileHomeController {
  private final RestClient http;

  @GetMapping("/mobile/home") «route»
  ResponseEntity<?> home(@RequestHeader("X-User-Id") String uid, // gateway đã kiểm JWT
                         @RequestHeader HttpHeaders in) {
    Consumer<HttpHeaders> fwd = h -> { h.set("X-Request-Id", in.getFirst("X-Request-Id")); «fwd»
      h.set("traceparent", in.getFirst("traceparent")); };       // truyền tiếp: trace liền mạch «fwd»
    var user = get("http://users.svc/users/" + uid, fwd, 300, User.class);   // gọi SONG SONG «fan»
    var orders = get("http://orders.svc/orders?limit=3&user=" + uid, fwd, 500, Order[].class); «fan»
    var reco = get("http://reco.svc/reco?user=" + uid, fwd, 400, Item[].class); // phụ «fan»
    CompletableFuture.allOf(user, orders, reco).exceptionally(e -> null).join(); // chờ đủ 3 nhánh
    if (user.isCompletedExceptionally())                          // dữ liệu BẮT BUỘC «must»
      return ResponseEntity.status(502).body(Map.of("error", "user_unavailable")); «must»
    User u = user.join();
    return ResponseEntity.ok(new HomeView(u.displayName(),        // chỉ trường màn hình cần «shape»
        u.avatarUrl() + "?w=96",                                  // ảnh nhỏ cho điện thoại «shape»
        Arrays.stream(orders.exceptionally(e -> new Order[0]).join()).map(OrderLite::of).toList(), «shape»
        Arrays.stream(reco.exceptionally(e -> new Item[0]).join()).limit(6).toList())); «shape»
  }

  <T> CompletableFuture<T> get(String url, Consumer<HttpHeaders> h, int ms, Class<T> type) { «timeout»
    return CompletableFuture.supplyAsync(() -> http.get().uri(url).headers(h).retrieve().body(type))
        .orTimeout(ms, TimeUnit.MILLISECONDS);                    // timeout riêng mỗi lời gọi «timeout»
  }
}
`,
  },
  csharp: {
    file: 'MobileHome.cs',
    source: `// MobileHome.cs: BFF cho app di động (ASP.NET Core minimal API)
app.MapGet("/mobile/home", async (HttpRequest req, HttpClient http) => «route»
{
    var uid = req.Headers["X-User-Id"].ToString();               // gateway đã kiểm JWT
    var fwd = new Dictionary<string, string?> { ["X-Request-Id"] = req.Headers["X-Request-Id"], «fwd»
        ["traceparent"] = req.Headers["traceparent"] };           // truyền tiếp: trace liền mạch «fwd»
    var user = Get<User>(http, $"http://users.svc/users/{uid}", fwd, 300);        // gọi SONG SONG «fan»
    var orders = Get<Order[]>(http, $"http://orders.svc/orders?user={uid}&limit=3", fwd, 500); «fan»
    var reco = Get<Item[]>(http, $"http://reco.svc/reco?user={uid}", fwd, 400);   // phụ: lỗi thì bỏ qua «fan»
    try { await Task.WhenAll(user, orders, reco); } catch { /* xét từng task bên dưới */ }
    if (!user.IsCompletedSuccessfully)                             // dữ liệu BẮT BUỘC «must»
        return Results.Json(new { error = "user_unavailable" }, statusCode: 502); «must»
    return Results.Ok(new HomeView(                                // chỉ trường màn hình cần «shape»
        user.Result.DisplayName, user.Result.AvatarUrl + "?w=96", «shape»
        orders.IsCompletedSuccessfully ? orders.Result.Select(OrderLite.Of).ToArray() : [], «shape»
        reco.IsCompletedSuccessfully ? reco.Result.Take(6).ToArray() : [])); «shape»
});

static async Task<T> Get<T>(HttpClient http, string url, Dictionary<string, string?> h, int ms) «timeout»
{
    using var cts = new CancellationTokenSource(ms);              // timeout riêng mỗi lời gọi «timeout»
    var msg = new HttpRequestMessage(HttpMethod.Get, url);
    foreach (var (k, v) in h) msg.Headers.TryAddWithoutValidation(k, v);
    var res = (await http.SendAsync(msg, cts.Token)).EnsureSuccessStatusCode();
    return (await res.Content.ReadFromJsonAsync<T>(cts.Token))!;
}
`,
  },
  rust: {
    file: 'bff.rs',
    source: `// bff.rs: BFF cho app di động (axum + reqwest)
async fn mobile_home(State(http): State<Client>, h: HeaderMap) -> Response { «route»
    let uid = h.get("x-user-id").and_then(|v| v.to_str().ok()).unwrap_or_default(); // gateway đã kiểm JWT
    let mut fwd = HeaderMap::new(); «fwd»
    for k in ["x-request-id", "traceparent"] { if let Some(v) = h.get(k) { fwd.insert(k, v.clone()); } } // trace liền mạch «fwd»
    let (user, orders, reco) = tokio::join!(                       // gọi SONG SONG «fan»
        get::<User>(&http, format!("http://users.svc/users/{uid}"), &fwd, 300), «fan»
        get::<Vec<Order>>(&http, format!("http://orders.svc/orders?user={uid}&limit=3"), &fwd, 500), «fan»
        get::<Vec<Item>>(&http, format!("http://reco.svc/reco?user={uid}"), &fwd, 400), // phụ «fan»
    );
    let Ok(user) = user else {                                     // dữ liệu BẮT BUỘC «must»
        return (StatusCode::BAD_GATEWAY, Json(json!({ "error": "user_unavailable" }))).into_response(); «must»
    };
    let recent: Vec<OrderLite> = orders.unwrap_or_default().into_iter().map(OrderLite::from).collect(); «shape»
    let reco: Vec<Item> = reco.unwrap_or_default().into_iter().take(6).collect(); // phụ lỗi: rỗng «shape»
    Json(json!({ "name": user.display_name, «shape»
        "avatar": format!("{}?w=96", user.avatar_url), "recentOrders": recent, "reco": reco })).into_response() «shape»
}

async fn get<T: DeserializeOwned>(http: &Client, url: String, h: &HeaderMap, ms: u64) -> reqwest::Result<T> { «timeout»
    http.get(url).headers(h.clone()).timeout(Duration::from_millis(ms)) // timeout riêng «timeout»
        .send().await?.error_for_status()?.json().await
}
`,
  },
};

const HTTP_TXT = `# 1) App → gateway (Internet, HTTPS, HTTP/2)
GET /api/orders/42 HTTP/2
Host: api.shop.vn
Authorization: Bearer eyJhbGciOiJSUzI1NiIsImtpZCI6ImsyIn0.eyJzdWIiOiI3Ii…

# 1b) App di động: MỘT request cho cả màn hình Home
GET /mobile/home HTTP/2

# 2) Gateway → orders.svc (mạng nội bộ)
GET /orders/42 HTTP/1.1
Host: orders.svc:8080
X-Request-Id: 9f1c2b7e-5a0d-4e1b-9c3a-77d1e0a4c2f8
traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
X-User-Id: 7
X-User-Role: user
X-Forwarded-For: 113.161.4.20
X-Forwarded-Proto: https

# 3) Gateway → app
HTTP/2 200
X-Request-Id: 9f1c2b7e-5a0d-4e1b-9c3a-77d1e0a4c2f8
RateLimit-Limit: 100
RateLimit-Remaining: 99
Server-Timing: gw;dur=3, upstream;dur=38

# 4) Bị chặn ngay ở cửa: service phía sau không hề nhận request
HTTP/2 401
WWW-Authenticate: Bearer error="invalid_token"
HTTP/2 429
Retry-After: 12
HTTP/2 504
X-Request-Id: 1c7d…                  # upstream quá timeout, tra log bằng id này

# 5) Kẻ xấu tự gắn header danh tính, không có token
GET /api/orders/1 HTTP/2
X-User-Id: 1
`;

const SRC: Record<string, string> = { 'gateway.yaml': GATEWAY_YAML, 'http.txt': HTTP_TXT };
function at(file: string, ...needles: string[]): string {
  const lines = SRC[file].split('\n');
  const nums = needles.map((n) => {
    const i = lines.findIndex((l) => l.includes(n));
    if (i < 0) throw new Error(`không thấy "${n}" trong ${file}`);
    return i + 1;
  });
  return `${file}:${nums.join(',')}`;
}
function span(file: string, a: string, b: string): string {
  const lines = SRC[file].split('\n');
  const i = lines.findIndex((l) => l.includes(a));
  const j = lines.findIndex((l, k) => k >= i && l.includes(b));
  if (i < 0 || j < 0) throw new Error(`không thấy "${a}".."${b}" trong ${file}`);
  return `${file}:${i + 1}-${j + 1}`;
}

/* ---------------- Kịch bản ---------------- */

const PIPE0: S['pipe'] = {
  tls: { st: 'todo', info: '' },
  rid: { st: 'todo', info: '' },
  jwt: { st: 'todo', info: '' },
  rl: { st: 'todo', info: '' },
  route: { st: 'todo', info: '' },
  up: { st: 'todo', info: '' },
  log: { st: 'todo', info: '' },
};

function build(inputs: Record<string, unknown>) {
  const sc: Scenario = inputs.scenario === 'bff' ? 'bff' : inputs.scenario === 'slow' ? 'slow' : inputs.scenario === 'reject' ? 'reject' : 'web';
  const BFF = sc === 'bff';
  const path = BFF ? '/mobile/home' : '/api/orders/42';

  const r = recorder<S>({
    msgs: [],
    pipe: structuredClone(PIPE0),
    hdrTitle: 'Header gửi xuống service',
    hdrs: [],
    barTitle: 'Thời gian',
    bars: [],
    pill: {},
    checks: [],
    clock: 't = 0 ms',
    verdict: null,
  });
  const s = r.state;
  let mid = 0;
  const send = (from: Lane, to: Lane, text: string, tone: Tone, lost = false) => s.msgs.push({ id: `m${mid++}`, from, to, text, tone, lost });
  const pipe = (k: PipeKey, st: PipeSt, info: string) => (s.pipe[k] = { st, info });

  /* ---------- 1. Không có gateway ---------- */
  r.step(
    {
      title: 'Không có gateway: client gọi thẳng từng service',
      note: (
        <>
          <p>
            Hệ thống đã tách thành nhiều service: <code>users</code>, <code>orders</code>, <code>reco</code> (gợi ý sản phẩm)... Nếu client gọi
            thẳng từng service thì client phải biết N địa chỉ, và <b>mỗi service tự làm lại</b> những việc giống hệt nhau: giữ chứng chỉ TLS,
            kiểm JWT, rate limit, CORS, ghi log. Sáu đội làm theo sáu kiểu, chỗ nào quên là chỗ đó thủng.
          </p>
          <p>
            <b>API gateway</b> là <b>một cửa vào duy nhất</b>: mọi request từ Internet đi qua nó, nó làm các việc "cắt ngang" (cross-cutting)
            một lần cho tất cả, rồi chuyển request tới đúng service. Kịch bản đang chạy:{' '}
            <b>
              {sc === 'web'
                ? 'request web bình thường'
                : sc === 'bff'
                  ? 'màn hình Home của app di động qua BFF'
                  : sc === 'slow'
                    ? 'một pod của orders bị treo'
                    : 'token giả, vượt rate limit, giả danh header'}
            </b>
            .
          </p>
        </>
      ),
      code: at('gateway.yaml', 'routes:'),
      log: log.app(`kịch bản: ${sc}`),
    },
    () => {
      send('C', 'U', 'users.shop.vn ?', 'muted', true);
      send('C', 'O', 'orders.shop.vn ?', 'muted', true);
    },
  );

  /* ---------- 2. TLS ---------- */
  r.step(
    {
      title: 'TLS kết thúc ở gateway',
      note: (
        <>
          <p>
            Client mở kết nối HTTPS tới <b>một</b> hostname: <code>api.shop.vn:443</code>. Chứng chỉ và private key chỉ nằm ở gateway
            (hoặc load balancer ngay trước nó): gia hạn chứng chỉ ở một chỗ, cấu hình cipher ở một chỗ. Đây gọi là <b>TLS termination</b> (bài{' '}
            <a href="#/lesson/tls-handshake">TLS</a>).
          </p>
          <p>
            Phía sau, gateway nói chuyện với service bằng HTTP trong mạng nội bộ, hoặc bằng <b>mTLS</b> nếu muốn mã hoá và xác thực cả bên
            trong (zero trust, thường do service mesh lo: bài <a href="#/lesson/mtls">mTLS</a>). Gateway cũng chặn sớm body quá lớn
            (<code>max_body</code>) trước khi nó chiếm RAM của service.
          </p>
        </>
      ),
      code: span('gateway.yaml', 'listeners:', 'max_body'),
      log: [log.net('→ TLS ClientHello SNI=api.shop.vn'), log.net('← cert api.shop.vn, TLS 1.3, ALPN h2')],
    },
    () => {
      s.msgs = [];
      send('C', 'G', 'TLS ClientHello', 'net');
      send('G', 'C', 'cert api.shop.vn', 'net');
      pipe('tls', 'ok', 'TLS 1.3, HTTP/2');
      s.pill.G = { text: 'TLS 1.3', tone: 'net' };
    },
  );

  /* ---------- 3. Request tới, gắn request id ---------- */
  r.step(
    {
      title: `Request tới: GET ${path}`,
      note: (
        <>
          <p>
            {BFF ? (
              <>
                App di động gửi <b>một</b> request <code>GET /mobile/home</code> cho cả màn hình Home, kèm{' '}
                <code>Authorization: Bearer &lt;JWT&gt;</code>.
              </>
            ) : (
              <>
                Client gửi <code>GET /api/orders/42</code> kèm <code>Authorization: Bearer &lt;JWT&gt;</code>.
              </>
            )}{' '}
            Bộ lọc đầu tiên <b>xoá</b> mọi header <code>X-User-*</code> client tự gửi: sau này service sẽ tin các header đó là do gateway gắn,
            nên không được để client giả.
          </p>
          <p>
            Tiếp theo gateway gắn <code>X-Request-Id</code> (UUID mới nếu client chưa gửi) và <code>traceparent</code> (chuẩn W3C Trace
            Context: trace id + span id). Hai header này đi theo request qua mọi service, mọi dòng log: khi có sự cố, một id là lần ra cả
            đường đi (bài <a href="#/lesson/logging-tracing">Logging & tracing</a>).
          </p>
        </>
      ),
      code: BFF ? at('http.txt', 'GET /mobile/home HTTP/2') : span('http.txt', 'GET /api/orders/42 HTTP/2', 'Authorization: Bearer'),
      log: [log.net(`→ GET ${path} (Bearer eyJ…)`), log.app(`X-Request-Id=${RID} traceparent=00-4bf9…`)],
    },
    () => {
      send('C', 'G', `GET ${BFF ? '/mobile/home' : '/api/orders'}`, 'app');
      send('G', 'G', 'xoá X-User-*, gắn id', 'dns');
      pipe('rid', 'ok', `X-Request-Id ${RID}`);
      s.hdrs = [
        { k: 'X-Request-Id', v: '9f1c2b7e-5a0d-4e1b-…', tone: 'dns' },
        { k: 'traceparent', v: TRACE, tone: 'dns' },
      ];
      s.pill.C = { text: 'đang chờ…', tone: 'app' };
      s.clock = 't = 0 ms';
    },
  );

  if (sc !== 'reject') {
    /* ---------- 4. JWT ---------- */
    r.step(
      {
        title: 'Kiểm JWT ở cửa: chữ ký, iss, aud, exp',
        note: (
          <>
            <p>
              Gateway lấy <code>kid</code> trong header của JWT, tìm public key tương ứng trong bộ <b>JWKS</b> đã cache (tải từ auth server 10
              phút một lần), kiểm chữ ký RS256, rồi kiểm <code>iss</code>, <code>aud</code>, <code>exp</code>. Không có lời gọi mạng nào cho
              từng request: chỉ vài chục micro giây CPU (bài <a href="#/lesson/auth-session-jwt">Session vs JWT</a>).
            </p>
            <p>
              Hợp lệ: gateway chép <code>sub</code> → <code>X-User-Id: 7</code>, <code>role</code> → <code>X-User-Role</code>. Lưu ý ranh giới:
              gateway trả lời câu "<b>bạn là ai</b>". Câu "<b>bạn có được xem đơn 42 không</b>" vẫn là việc của orders service, vì chỉ nó biết
              đơn 42 thuộc về ai.
            </p>
          </>
        ),
        code: span('gateway.yaml', '- jwt:', 'claims_to_headers'),
        log: log.ok('jwt: RS256 kid=k2 ✓ iss ✓ aud ✓ exp ✓ → sub=7'),
      },
      () => {
        send('G', 'G', 'verify JWT (JWKS cache)', 'kernel');
        pipe('jwt', 'ok', 'RS256 kid=k2 → sub=7');
        s.checks = [
          { t: 'alg RS256', ok: true },
          { t: 'chữ ký', ok: true },
          { t: 'iss', ok: true },
          { t: 'aud', ok: true },
          { t: 'exp', ok: true },
        ];
        s.hdrs.push({ k: 'X-User-Id', v: '7', tone: 'kernel' }, { k: 'X-User-Role', v: 'user', tone: 'kernel' });
        s.clock = 't = 1 ms';
      },
    );

    /* ---------- 5. Rate limit ---------- */
    r.step(
      {
        title: 'Rate limit theo user: bộ đếm chung ở Redis',
        note: (
          <>
            <p>
              Gateway tăng bộ đếm <code>rl:7:10:05</code> (user 7, phút 10:05) trong Redis: 1/100, cho qua và ghi sẵn{' '}
              <code>RateLimit-Remaining: 99</code> cho response. Bộ đếm phải nằm ở Redis vì gateway chạy <b>nhiều replica</b>: đếm trong RAM
              từng replica thì giới hạn thật sẽ là 100 × số replica.
            </p>
            <p>
              Khoá theo <b>user</b> (lấy từ JWT đã kiểm) chứ không theo IP: hàng nghìn người dùng 4G có thể chung một IP qua NAT của nhà mạng.
              Route không cần đăng nhập thì mới phải khoá theo IP. Chi tiết thuật toán ở bài <a href="#/lesson/rate-limiting">Rate limiting</a>.
            </p>
          </>
        ),
        code: span('gateway.yaml', '- rate_limit:', 'on_store_error'),
        log: log.app('Redis INCR rl:7:10:05 → 1 (limit 100/phút)'),
      },
      () => {
        s.checks = [];
        send('G', 'G', 'Redis INCR rl:7 → 1/100', 'hw');
        pipe('rl', 'ok', 'user 7: 1/100 phút này');
        s.clock = 't = 2 ms';
      },
    );

    /* ---------- 6. Route ---------- */
    r.step(
      {
        title: BFF ? 'Định tuyến: /mobile/ → bff-mobile.svc' : 'Định tuyến theo path: /api/orders → orders.svc',
        note: (
          <>
            <p>
              Gateway so path với bảng route (prefix dài nhất khớp trước).{' '}
              {BFF ? (
                <>
                  <code>/mobile/home</code> khớp <code>/mobile/</code>: chuyển tới <code>bff-mobile.svc</code>, một service riêng phục vụ app di
                  động.
                </>
              ) : (
                <>
                  <code>/api/orders/42</code> khớp <code>/api/orders</code>: bỏ tiền tố <code>/api</code> thành <code>/orders/42</code> và chọn
                  một pod của <code>orders.svc</code> qua service discovery.
                </>
              )}
            </p>
            <p>
              Client chỉ thấy <code>api.shop.vn</code>. Bên trong tách service, gộp service, đổi tên, dời sang cluster khác, client không cần
              biết: chỉ sửa bảng route. Gateway cũng thêm <code>X-Forwarded-For</code> (IP thật của client) và <code>X-Forwarded-Proto</code>.
            </p>
          </>
        ),
        code: BFF ? span('gateway.yaml', 'match: { prefix: /mobile/ }', 'upstream: bff-mobile.svc') : span('gateway.yaml', 'match: { prefix: /api/orders }', 'upstream: orders.svc'),
        log: log.app(BFF ? 'route /mobile/ → bff-mobile.svc:8080' : 'route /api/orders → orders.svc:8080, path /orders/42'),
      },
      () => {
        pipe('route', 'ok', BFF ? '/mobile/ → bff-mobile' : '/api/orders → orders.svc');
        s.hdrs.push({ k: 'X-Forwarded-For', v: '113.161.4.20' }, { k: 'X-Forwarded-Proto', v: 'https' });
        s.hdrTitle = BFF ? 'Header gửi xuống bff-mobile.svc' : 'GET /orders/42 → orders.svc';
      },
    );
  }

  /* ================= web ================= */
  if (sc === 'web') {
    r.step(
      {
        title: 'Chuyển xuống orders.svc kèm header mới',
        note: (
          <>
            <p>
              Request đi tiếp vào mạng nội bộ: <code>GET /orders/42</code> với đủ bộ header ở bảng bên phải. Service không phải parse JWT,
              không cần biết rate limit: đọc <code>X-User-Id</code> là biết ai đang gọi.
            </p>
            <p>
              Điều kiện để tin <code>X-User-Id</code>: request <b>chỉ có thể</b> đến từ gateway. Nghĩa là service không mở ra Internet, và
              NetworkPolicy/mTLS chặn mọi nguồn khác. Thiếu điều kiện này thì ai vào được mạng nội bộ cũng tự xưng là user nào cũng được.
            </p>
          </>
        ),
        code: span('http.txt', 'GET /orders/42 HTTP/1.1', 'X-Forwarded-Proto'),
        log: log.net(`→ orders.svc GET /orders/42 (X-User-Id: 7, X-Request-Id: ${RID})`),
      },
      () => {
        send('G', 'O', 'GET /orders/42', 'app');
        pipe('up', 'run', 'timeout 3s, thử 1/2');
        s.pill.O = { text: 'đang xử lý', tone: 'app' };
      },
    );
    r.step(
      {
        title: 'orders.svc kiểm quyền, đọc DB, trả 200 sau 38 ms',
        note: (
          <p>
            Orders service kiểm "đơn 42 có thuộc user 7 không" (phân quyền nghiệp vụ), đọc DB và trả <code>200</code>. Log của nó cũng in{' '}
            <code>request_id={RID}</code>, vì nó lấy id từ header chứ không tự sinh id mới.
          </p>
        ),
        log: [log.app(`orders: request_id=${RID} user=7 order=42 owner ✓`), log.ok('orders → 200 (38 ms)')],
      },
      () => {
        send('O', 'O', 'đơn 42 của user 7? ✓', 'ok');
        send('O', 'G', '200 (38 ms)', 'ok');
        pipe('up', 'ok', 'orders: 200 sau 38 ms');
        s.pill.O = { text: '200', tone: 'ok' };
        s.clock = 't = 41 ms';
      },
    );
    r.step(
      {
        title: 'Trả về client, ghi access log JSON',
        note: (
          <>
            <p>
              Gateway trả <code>200</code> về client, kèm <code>X-Request-Id</code> (đội support xin id này từ người dùng là tra được log),{' '}
              <code>RateLimit-Remaining</code> và <code>Server-Timing</code> (DevTools hiện được thời gian ở gateway và ở service).
            </p>
            <p>Đồng thời một dòng access log JSON cho mọi request, cùng định dạng cho mọi service: đây là nguồn số liệu cho dashboard p50/p99, tỉ lệ 5xx theo route.</p>
            <pre style={{ fontSize: 11 }}>{`{"request_id":"9f1c2b7e…","route":"/api/orders","status":200,
 "user":"7","upstream_ms":38,"total_ms":42}`}</pre>
          </>
        ),
        code: span('http.txt', 'HTTP/2 200', 'Server-Timing'),
        log: [log.ok('← 200 (X-Request-Id, RateLimit-Remaining: 99)'), log.app('access_log route=/api/orders status=200 upstream_ms=38 total_ms=42')],
      },
      () => {
        send('G', 'C', '200 + X-Request-Id', 'ok');
        pipe('log', 'ok', 'status 200, total 42 ms');
        s.pill.C = { text: '200', tone: 'ok' };
        s.clock = 't = 42 ms';
        s.verdict = { text: '200 qua 1 cửa', tone: 'ok' };
        s.barTitle = 'Thời gian request (ms)';
        s.bars = [
          { k: 'gateway', v: 3, unit: 'ms', tone: 'dns' },
          { k: 'mạng nội bộ', v: 1, unit: 'ms', tone: 'net' },
          { k: 'orders.svc', v: 38, unit: 'ms', tone: 'app' },
        ];
      },
    );
    r.step(
      {
        title: 'Request kế: /api/users/me → users.svc',
        note: (
          <p>
            Cùng hostname, cùng chuỗi bộ lọc, chỉ khác path: <code>/api/users/me</code> khớp route <code>/api/users</code> nên đi tới{' '}
            <code>users.svc</code>. Đó là <b>định tuyến theo path</b>: một domain công khai, phía sau là bao nhiêu service cũng được. Có thể
            định tuyến theo host, header, method, hay phiên bản API (<code>/v2/…</code>) theo cùng cách.
          </p>
        ),
        code: span('gateway.yaml', 'match: { prefix: /api/users }', 'upstream: users.svc'),
        log: [log.net('→ GET /api/users/me'), log.app('route /api/users → users.svc'), log.ok('← 200 (21 ms)')],
      },
      () => {
        send('C', 'G', 'GET /api/users/me', 'app');
        send('G', 'U', 'GET /users/me', 'app');
        send('U', 'G', '200', 'ok');
        send('G', 'C', '200', 'ok');
        pipe('route', 'ok', '/api/users → users.svc');
        pipe('up', 'ok', 'users: 200 sau 18 ms');
        pipe('log', 'ok', 'status 200, total 21 ms');
        s.hdrTitle = 'GET /users/me → users.svc';
        s.pill.U = { text: '200', tone: 'ok' };
        s.pill.O = { text: 'rảnh', tone: 'muted' };
        s.clock = 't = 21 ms';
      },
    );
    r.step(
      {
        title: 'Canary: 5% request sang orders v2',
        note: (
          <>
            <p>
              Đội orders vừa deploy bản v2. Thay vì chuyển hết, gateway chia <b>5%</b> request <code>/api/orders</code> sang{' '}
              <code>orders-v2.svc</code>. Theo dõi tỉ lệ lỗi và p99 của v2 trên dashboard (nhờ access log ở trên), ổn thì tăng dần 25%, 50%,
              100%; xấu thì đặt lại 0%, không cần rollback deploy.
            </p>
            <p>
              Chia theo hash của <code>X-User-Id</code> thay vì ngẫu nhiên từng request để cùng một người dùng luôn thấy cùng một phiên bản (bài{' '}
              <a href="#/lesson/cicd-deploy">CI/CD & deploy</a>).
            </p>
          </>
        ),
        code: at('gateway.yaml', 'canary:'),
        log: [log.net('→ GET /api/orders/77'), log.app('canary: hash(user) → orders-v2 (5%)'), log.ok('← 200 từ v2')],
      },
      () => {
        send('C', 'G', 'GET /api/orders/77', 'app');
        send('G', 'R', 'canary 5% → v2', 'dns');
        send('R', 'G', '200 (v2)', 'ok');
        send('G', 'C', '200', 'ok');
        pipe('route', 'ok', '/api/orders → v2 (canary)');
        pipe('up', 'ok', 'orders-v2: 200 sau 35 ms');
        pipe('log', 'ok', 'route=orders version=v2');
        s.pill.R = { text: '5% traffic', tone: 'dns' };
        s.pill.U = { text: 'rảnh', tone: 'muted' };
      },
    );
    r.step(
      {
        title: 'Một request id xuyên suốt mọi log',
        note: (
          <>
            <p>
              Người dùng báo "lỗi lúc 10:05". Support hỏi mã lỗi trên màn hình (chính là <code>X-Request-Id</code>), tìm trong hệ thống log tập
              trung: ra dòng access log ở gateway, dòng log ở orders, câu SQL chậm, tất cả cùng id. Với <code>traceparent</code>, hệ thống
              tracing (Jaeger, Tempo) vẽ được cây span: gateway 3 ms → orders 38 ms → Postgres 30 ms.
            </p>
            <p>
              Gateway là nơi <b>tốt nhất</b> để gắn id vì mọi request đều qua nó. Nhưng mỗi service phải <b>truyền tiếp</b> header khi gọi
              service khác, nếu không chuỗi trace đứt ngay ở đó.
            </p>
          </>
        ),
        code: at('gateway.yaml', 'tracing:'),
        log: log.app(`grep ${RID}: gateway, orders, postgres-slowlog`),
      },
      () => {
        s.barTitle = 'Cây span của trace 4bf92f35…';
        s.bars = [
          { k: 'gateway', v: 42, unit: 'ms', tone: 'dns' },
          { k: '└ orders.svc', v: 38, unit: 'ms', tone: 'app' },
          { k: '   └ postgres', v: 30, unit: 'ms', tone: 'hw' },
        ];
        s.pill.R = { text: 'rảnh', tone: 'muted' };
      },
    );
    r.step(
      {
        title: 'Cái giá: thêm một hop và vài ms',
        note: (
          <>
            <p>
              Mỗi request giờ đi thêm một chặng: TLS, kiểm JWT, gọi Redis đếm rate limit, chọn route, ghi log. Thường chỉ 1–5 ms ở p50, nhưng
              p99 có thể tệ hơn khi gateway thiếu CPU (TLS và kiểm chữ ký tốn CPU) hoặc Redis chậm.
            </p>
            <p>
              Mọi plugin thêm vào gateway (biến đổi body, gọi auth server mỗi request, log cả body) là cộng thêm độ trễ cho <b>mọi</b> request.
              Đo nó: <code>Server-Timing</code>, metric <code>gateway_latency - upstream_latency</code>.
            </p>
          </>
        ),
        log: log.app('overhead p50 ≈ 3 ms, p99 ≈ 12 ms'),
      },
      () => {
        s.barTitle = 'Độ trễ thêm vào do gateway (ms)';
        s.bars = [
          { k: 'TLS (resume)', v: 0.6, unit: 'ms', tone: 'net' },
          { k: 'kiểm JWT', v: 0.1, unit: 'ms', tone: 'kernel' },
          { k: 'Redis rate lim', v: 0.8, unit: 'ms', tone: 'hw' },
          { k: 'hop + log', v: 1.5, unit: 'ms', tone: 'muted' },
          { k: 'p99 lúc tải', v: 12, unit: 'ms', tone: 'danger' },
        ];
      },
    );
  }

  /* ================= bff ================= */
  if (sc === 'bff') {
    r.step(
      {
        title: 'Một request cho cả màn hình: BFF mobile',
        note: (
          <>
            <p>
              Màn hình Home cần: tên + avatar (users), 3 đơn gần nhất (orders), gợi ý sản phẩm (reco). Nếu app tự gọi từng API công khai, nó
              nhận về dữ liệu thiết kế cho web (thừa rất nhiều trường), và nếu các lời gọi phụ thuộc nhau (phải có user rồi mới gọi orders) thì
              mỗi bước tốn thêm một round trip 4G (~100 ms).
            </p>
            <p>
              <b>BFF</b> (Backend-for-Frontend) là một service mỏng <b>riêng cho một loại client</b>, thường do chính đội mobile viết. Gateway
              vẫn lo TLS, JWT, rate limit; BFF lo việc <b>gộp và cắt</b> dữ liệu cho đúng màn hình.
            </p>
          </>
        ),
        code: 'bff:@route',
        log: log.net(`→ bff-mobile GET /mobile/home (X-User-Id: 7, X-Request-Id: ${RID})`),
      },
      () => {
        send('G', 'B', 'GET /mobile/home', 'app');
        pipe('up', 'run', 'timeout 2s, không retry');
        s.pill.B = { text: 'gộp dữ liệu', tone: 'dns' };
        s.clock = 't = 3 ms';
      },
    );
    r.step(
      {
        title: 'BFF gọi song song users, orders, reco',
        note: (
          <>
            <p>
              BFF bắn cả ba lời gọi <b>cùng lúc</b> (goroutine, <code>Promise.allSettled</code>, <code>CompletableFuture</code>, <code>Task.WhenAll</code>, <code>tokio::join!</code>) trong mạng nội bộ (RTT dưới 1 ms), mỗi lời gọi có timeout
              riêng: users 300 ms, orders 500 ms, reco 400 ms. Tổng thời gian ≈ lời gọi <b>chậm nhất</b>, không phải tổng ba lời gọi.
            </p>
            <p>
              BFF chép <code>X-Request-Id</code> và <code>traceparent</code> sang cả ba lời gọi, để trace thấy được một request của app đã tách
              ra thành ba nhánh.
            </p>
          </>
        ),
        code: 'bff:@fwd,@fan',
        log: [log.net('bff → users.svc /users/7'), log.net('bff → orders.svc /orders?user=7&limit=3'), log.net('bff → reco.svc /reco?user=7')],
      },
      () => {
        send('B', 'U', 'GET /users/7', 'app');
        send('B', 'O', 'GET /orders?user=7', 'app');
        send('B', 'R', 'GET /reco?user=7', 'app');
        s.pill.U = { text: '≤ 300 ms', tone: 'app' };
        s.pill.O = { text: '≤ 500 ms', tone: 'app' };
        s.pill.R = { text: '≤ 400 ms', tone: 'app' };
        s.hdrTitle = 'BFF truyền tiếp xuống cả 3 service';
        s.hdrs = s.hdrs.filter((h) => h.k !== 'X-Forwarded-For' && h.k !== 'X-Forwarded-Proto' && h.k !== 'X-User-Role');
      },
    );
    r.step(
      {
        title: 'users (40 ms) và orders (85 ms) trả về',
        note: (
          <p>
            Hai service quan trọng trả về nhanh. Nhưng nhìn kích thước: users trả nguyên hồ sơ 6 KB (địa chỉ, cài đặt, lịch sử đăng nhập...),
            orders trả 3 đơn đầy đủ từng dòng hàng, 38 KB. Màn hình Home chỉ dùng vài trường trong đó.
          </p>
        ),
        log: [log.ok('users → 200 (40 ms, 6 KB)'), log.ok('orders → 200 (85 ms, 38 KB)')],
      },
      () => {
        send('U', 'B', '200 (40 ms)', 'ok');
        send('O', 'B', '200 (85 ms)', 'ok');
        s.pill.U = { text: '200', tone: 'ok' };
        s.pill.O = { text: '200', tone: 'ok' };
        s.clock = 't = 88 ms';
        s.barTitle = 'Thời gian từng nhánh (ms)';
        s.bars = [
          { k: 'users', v: 40, unit: 'ms', tone: 'ok' },
          { k: 'orders', v: 85, unit: 'ms', tone: 'ok' },
          { k: 'reco', v: 85, unit: 'ms…', tone: 'app' },
        ];
      },
    );
    r.step(
      {
        title: 'reco chậm: hết 400 ms thì bỏ, không chờ',
        note: (
          <>
            <p>
              Service gợi ý đang quá tải. Tới 400 ms, timeout riêng của lời gọi (context deadline, <code>AbortSignal.timeout</code>, <code>CancellationToken</code>…) huỷ nó, nhánh reco thành lỗi.{' '}
              BFF chờ đủ cả ba nhánh và xét từng nhánh riêng, không để một nhánh lỗi làm hỏng cả request: BFF vẫn có users và orders.
            </p>
            <p>
              Đây là <b>graceful degradation</b>: dữ liệu bắt buộc (users) lỗi thì trả 502; dữ liệu phụ (reco) lỗi thì trả mảng rỗng, màn
              hình Home vẫn hiện, chỉ thiếu ô gợi ý. Không có timeout riêng, một service phụ chậm sẽ kéo cả màn hình chậm theo.
            </p>
          </>
        ),
        code: 'bff:@timeout',
        log: log.warn('reco: timeout sau 400 ms → bỏ qua, reco = []'),
      },
      () => {
        send('R', 'B', 'timeout 400 ms', 'danger', true);
        s.pill.R = { text: 'quá 400 ms', tone: 'danger' };
        s.clock = 't = 403 ms';
        s.bars = [
          { k: 'users', v: 40, unit: 'ms', tone: 'ok' },
          { k: 'orders', v: 85, unit: 'ms', tone: 'ok' },
          { k: 'reco (huỷ)', v: 400, unit: 'ms', tone: 'danger' },
        ];
      },
    );
    r.step(
      {
        title: 'Cắt payload: chỉ trường màn hình cần',
        note: (
          <>
            <p>
              BFF dựng response đúng hình dạng màn hình Home: tên, avatar thu nhỏ (<code>?w=96</code>), 3 đơn chỉ có id/tổng tiền/trạng thái.
              44 KB thô còn khoảng 0,7 KB. Trên 4G yếu, ít byte là nhanh hơn và đỡ pin.
            </p>
            <p>
              Một lợi ích lớn nữa: đổi bố cục màn hình chỉ cần deploy BFF, không chờ người dùng cập nhật app trên store. API của các service lõi
              giữ ổn định, không bị uốn theo từng màn hình.
            </p>
          </>
        ),
        code: 'bff:@must,@shape',
        log: log.app('bff: gộp 44 KB → 0,7 KB JSON cho màn hình Home'),
      },
      () => {
        s.barTitle = 'Kích thước dữ liệu (KB)';
        s.bars = [
          { k: 'users thô', v: 6, unit: 'KB', tone: 'muted' },
          { k: 'orders thô', v: 38, unit: 'KB', tone: 'muted' },
          { k: 'BFF trả app', v: 0.7, unit: 'KB', tone: 'ok' },
        ];
        s.pill.B = { text: 'cắt + gộp', tone: 'dns' };
      },
    );
    r.step(
      {
        title: '200 về app: một round trip, ~410 ms',
        note: (
          <>
            <p>
              BFF trả 200, gateway chuyển về app kèm <code>X-Request-Id</code>. Một round trip qua Internet, dữ liệu gọn, ô gợi ý trống.
            </p>
            <p className="muted">
              So sánh công bằng: với HTTP/2, app <b>cũng</b> gọi song song 3 API trong một round trip được. Lợi thế thật của BFF là: các lời gọi
              phụ thuộc nhau (waterfall) chạy trong mạng nội bộ thay vì qua 4G, payload nhỏ, logic gộp/timeout/degrade nằm ở server và sửa được
              không cần phát hành app.
            </p>
          </>
        ),
        log: [log.ok('bff → 200 (0,7 KB, reco = [])'), log.ok('← 200 /mobile/home total 410 ms')],
      },
      () => {
        send('B', 'G', '200 (0,7 KB)', 'ok');
        send('G', 'C', '200 Home (thiếu reco)', 'ok');
        pipe('up', 'ok', 'bff: 200 sau 407 ms');
        pipe('log', 'ok', 'status 200, total 410 ms');
        s.pill.B = { text: '200', tone: 'ok' };
        s.pill.C = { text: 'hiện Home', tone: 'ok' };
        s.clock = 't = 410 ms';
        s.verdict = { text: '1 request, 3 service', tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'Vì sao BFF là service riêng, không nhét vào gateway?',
        note: (
          <>
            <p>
              Gateway là hạ tầng <b>dùng chung</b>, do đội platform giữ, cấu hình khai báo, phải ổn định. Logic gộp dữ liệu cho màn hình là{' '}
              <b>nghiệp vụ</b>, đổi theo từng bản app. Nhét nó vào plugin gateway ("smart gateway") thì mỗi lần đổi màn hình là sửa thứ mà mọi
              request đều đi qua, và gateway dần thành một monolith mới.
            </p>
            <p>
              Mô hình thường gặp: một gateway, nhiều BFF (web, mobile, đối tác), mỗi BFF do đội frontend tương ứng sở hữu. Nhược điểm: logic
              giống nhau dễ bị lặp ở các BFF. Một lựa chọn khác cho bài toán "client chọn dữ liệu" là{' '}
              <a href="#/lesson/graphql">GraphQL</a>.
            </p>
          </>
        ),
        log: log.app('gateway: chung, khai báo · BFF: riêng từng client, có logic'),
      },
      () => {
        s.pill.C = { text: 'web / mobile', tone: 'app' };
      },
    );
  }

  /* ================= slow ================= */
  if (sc === 'slow') {
    r.step(
      {
        title: 'Gửi xuống orders-1, đồng hồ per-try 1 s bắt đầu chạy',
        note: (
          <>
            <p>
              <code>orders.svc</code> có nhiều pod; load balancer trong gateway chọn <b>orders-1</b>. Route này có hai đồng hồ: mỗi lần thử tối
              đa <b>1 s</b> (<code>per_try_timeout</code>), cả request tối đa <b>3 s</b> (<code>timeout</code>), tính cả các lần thử lại.
            </p>
            <p>Không có timeout, một pod treo sẽ giữ kết nối của gateway mãi: hàng đợi dồn lên, gateway hết worker/kết nối, và cả hệ thống chết theo một pod.</p>
          </>
        ),
        code: span('gateway.yaml', 'timeout: 3s', 'retry: { max_attempts: 2'),
        log: log.net('→ orders-1 GET /orders/42 (try 1/2, per_try 1s)'),
      },
      () => {
        send('G', 'U', 'GET /orders/42 (thử 1)', 'app');
        pipe('up', 'run', 'thử 1/2 → orders-1');
        s.pill.U = { text: 'đang xử lý', tone: 'app' };
      },
    );
    r.step(
      {
        title: 'orders-1 treo: GC dài, chờ khoá DB…',
        note: (
          <p>
            orders-1 nhận request nhưng không trả lời: có thể đang GC full, có thể đang chờ một row lock trong DB, có thể hết connection trong
            pool (bài <a href="#/lesson/connection-pool">Connection pool</a>). Từ phía gateway, mọi lý do đều trông giống nhau: im lặng.
          </p>
        ),
        log: log.warn('t=1000 ms orders-1: chưa có byte nào trả về'),
      },
      () => {
        send('U', 'U', '⏳ im lặng…', 'danger');
        s.pill.U = { text: 'treo', tone: 'danger' };
        s.clock = 't = 1000 ms';
      },
    );
    r.step(
      {
        title: 'Hết 1 s: huỷ, thử lại ở orders-2',
        note: (
          <>
            <p>
              Hết per-try timeout, gateway huỷ lần thử 1 và gửi lại <b>sang pod khác</b> (orders-2). Retry vào đúng pod đang treo thì vô ích,
              nên gateway ưu tiên host chưa thử.
            </p>
            <p>
              Thử lại an toàn vì đây là <code>GET</code>: đọc thêm một lần không làm thay đổi gì. Cấu hình <code>methods: [GET, HEAD]</code>{' '}
              chính là để gateway không bao giờ tự ý gửi lại một POST.
            </p>
          </>
        ),
        code: at('gateway.yaml', 'retry: { max_attempts: 2'),
        log: [log.warn('try 1: per_try_timeout (1000 ms) → huỷ'), log.net('→ orders-2 GET /orders/42 (try 2/2)')],
      },
      () => {
        send('G', 'U', 'huỷ (timeout 1 s)', 'danger', true);
        send('G', 'O', 'GET /orders/42 (thử 2)', 'app');
        pipe('up', 'run', 'thử 2/2 → orders-2');
        s.pill.O = { text: 'đang xử lý', tone: 'app' };
        s.clock = 't = 1001 ms';
      },
    );
    r.step(
      {
        title: 'orders-2 trả 200 sau 35 ms: người dùng chỉ thấy chậm',
        note: (
          <p>
            orders-2 khoẻ, trả 200 sau 35 ms. Client nhận 200 sau khoảng 1,04 s: chậm, nhưng không lỗi. Access log ghi{' '}
            <code>upstream_attempts=2</code>: dashboard nên có biểu đồ tỉ lệ retry, vì retry tăng dần là dấu hiệu sớm của một pod đang ốm.
          </p>
        ),
        code: at('gateway.yaml', 'access_log'),
        log: [log.ok('orders-2 → 200 (35 ms)'), log.app('access_log status=200 attempts=2 total_ms=1038')],
      },
      () => {
        send('O', 'G', '200 (35 ms)', 'ok');
        send('G', 'C', '200 (sau 1,04 s)', 'ok');
        pipe('up', 'ok', 'thử 2 OK, attempts=2');
        pipe('log', 'ok', 'status 200, total 1038 ms');
        s.pill.O = { text: '200', tone: 'ok' };
        s.pill.C = { text: '200 (chậm)', tone: 'ok' };
        s.clock = 't = 1038 ms';
        s.barTitle = 'Thời gian từng lần thử (ms)';
        s.bars = [
          { k: 'thử 1 orders-1', v: 1000, unit: 'ms', tone: 'danger' },
          { k: 'thử 2 orders-2', v: 35, unit: 'ms', tone: 'ok' },
          { k: 'tổng ở client', v: 1038, unit: 'ms', tone: 'app' },
        ];
      },
    );
    r.step(
      {
        title: 'Nếu là POST /api/orders? Không retry, trả 504',
        note: (
          <>
            <p>
              Tạo đơn hàng bằng POST và orders-1 treo đúng lúc đó. Gateway <b>không</b> retry: có thể orders-1 đã ghi đơn vào DB rồi mới treo,
              gửi lại là tạo hai đơn. Hết 3 s, gateway trả <code>504 Gateway Timeout</code> kèm <code>X-Request-Id</code>.
            </p>
            <p>
              Client (biết ngữ cảnh hơn gateway) quyết định gửi lại, và gửi kèm <code>Idempotency-Key</code> để server chống trùng (bài{' '}
              <a href="#/lesson/idempotency-key">Idempotency key</a>).
            </p>
          </>
        ),
        code: at('http.txt', 'HTTP/2 504'),
        log: [log.net('→ POST /api/orders'), log.warn('orders-1 treo, POST không retry'), log.warn('← 504 sau 3000 ms')],
      },
      () => {
        send('C', 'G', 'POST /api/orders', 'app');
        send('G', 'U', 'POST /orders (thử 1)', 'app');
        send('G', 'C', '504 Gateway Timeout', 'danger');
        pipe('up', 'fail', 'POST: không retry → 504');
        pipe('log', 'ok', 'status 504, total 3000 ms');
        s.pill.C = { text: '504', tone: 'danger' };
        s.pill.O = { text: 'rảnh', tone: 'muted' };
        s.clock = 't = 3000 ms';
        s.verdict = { text: 'POST: 504, không tự gửi lại', tone: 'danger' };
      },
    );
    r.step(
      {
        title: 'Retry chồng retry: một cú bấm thành 27 request',
        note: (
          <>
            <p>
              Nguy hiểm thật sự của retry: client thử 3 lần, gateway thử 3 lần mỗi lần, service thử DB 3 lần mỗi lần. Một cú bấm thành{' '}
              <b>3 × 3 × 3 = 27</b> truy vấn vào đúng cái DB đang quá tải. Retry biến sự cố nhỏ thành sập dây chuyền (retry storm).
            </p>
            <p>
              Cách chữa: chỉ retry ở <b>một</b> tầng (thường là tầng gần chỗ lỗi nhất), đặt <b>retry budget</b> (retry không vượt 10–20% số
              request thường), backoff + jitter (bài <a href="#/lesson/retry-backoff">Retry & backoff</a>), và circuit breaker (bài{' '}
              <a href="#/lesson/circuit-breaker">Circuit breaker</a>).
            </p>
          </>
        ),
        log: log.warn('client 3 × gateway 3 × service 3 = 27 lần chạm DB'),
      },
      () => {
        s.verdict = null;
        s.barTitle = 'Số request chạm DB cho 1 cú bấm';
        s.bars = [
          { k: 'không retry', v: 1, unit: 'lần', tone: 'ok' },
          { k: 'retry 1 tầng', v: 3, unit: 'lần', tone: 'app' },
          { k: 'retry 2 tầng', v: 9, unit: 'lần', tone: 'dns' },
          { k: 'retry 3 tầng', v: 27, unit: 'lần', tone: 'danger' },
        ];
      },
    );
    r.step(
      {
        title: 'Outlier detection: loại orders-1 khỏi pool 30 s',
        note: (
          <p>
            Sau 5 lỗi liên tiếp, gateway <b>tạm loại</b> orders-1 khỏi danh sách pod trong 30 s (passive health check). Request sau đi thẳng tới
            orders-2, không phải chờ 1 s timeout nữa. Hết 30 s, orders-1 được thử lại. Kết hợp với readiness probe của Kubernetes (bài{' '}
            <a href="#/lesson/k8s-deployment">K8s Deployment</a>): probe phát hiện chậm hơn nhưng nhìn từ trong pod, outlier detection nhìn từ
            traffic thật.
          </p>
        ),
        code: at('gateway.yaml', 'outlier_detection'),
        log: [log.warn('orders-1: 5 lỗi liên tiếp → eject 30 s'), log.ok('→ orders-2 200 (33 ms)')],
      },
      () => {
        send('C', 'G', 'GET /api/orders/43', 'app');
        send('G', 'O', 'GET (bỏ qua orders-1)', 'app');
        send('O', 'G', '200 (33 ms)', 'ok');
        send('G', 'C', '200', 'ok');
        pipe('up', 'ok', 'orders-1 bị loại 30 s');
        pipe('log', 'ok', 'status 200, total 36 ms');
        s.pill.U = { text: 'loại 30 s', tone: 'danger' };
        s.pill.O = { text: '200', tone: 'ok' };
        s.pill.C = { text: '200', tone: 'ok' };
        s.clock = 't = 36 ms';
      },
    );
    r.step(
      {
        title: 'Ngân sách timeout: ngoài dài hơn trong',
        note: (
          <>
            <p>
              Timeout phải <b>giảm dần</b> từ ngoài vào trong: client 5 s &gt; gateway 3 s &gt; mỗi lần thử 1 s &gt; truy vấn DB của service
              800 ms. Ngược lại (client 2 s, gateway 10 s) thì client đã bỏ đi rồi mà gateway và service vẫn cặm cụi làm, tốn tài nguyên cho
              response không ai nhận.
            </p>
            <p>
              Hệ thống lớn truyền <b>deadline</b> theo request (gRPC <code>grpc-timeout</code>, hoặc header tự đặt), mỗi tầng biết còn bao nhiêu
              thời gian và bỏ việc sớm khi đã hết.
            </p>
          </>
        ),
        code: span('gateway.yaml', 'timeout: 3s', 'retry: { max_attempts: 2'),
        log: log.app('client 5 s > gateway 3 s > per-try 1 s > DB 0,8 s'),
      },
      () => {
        s.barTitle = 'Ngân sách timeout từng tầng (ms)';
        s.bars = [
          { k: 'client', v: 5000, unit: 'ms', tone: 'app' },
          { k: 'gateway tổng', v: 3000, unit: 'ms', tone: 'dns' },
          { k: 'mỗi lần thử', v: 1000, unit: 'ms', tone: 'kernel' },
          { k: 'DB query', v: 800, unit: 'ms', tone: 'hw' },
        ];
      },
    );
  }

  /* ================= reject ================= */
  if (sc === 'reject') {
    r.step(
      {
        title: 'JWKS: gateway lấy public key ở đâu?',
        note: (
          <>
            <p>
              Gateway không giữ secret để ký token. Nó tải <b>JWKS</b> (danh sách public key) từ auth server, cache 10 phút. Mỗi JWT ghi trong
              header <code>kid</code> của khoá đã ký nó; gateway chọn đúng public key theo <code>kid</code>.
            </p>
            <p>
              Khi auth server xoay khoá, nó công bố khoá mới trong JWKS <b>trước</b> rồi mới bắt đầu ký bằng khoá đó. Gặp <code>kid</code> lạ,
              gateway tải lại JWKS (có giới hạn tần suất để kẻ xấu không dùng kid ngẫu nhiên ép gateway tải liên tục).
            </p>
          </>
        ),
        code: at('gateway.yaml', 'jwks_uri'),
        log: log.app('JWKS cache: kid=k1, k2 (hết hạn sau 10 phút)'),
      },
      () => {
        send('G', 'G', 'JWKS cache: k1, k2', 'kernel');
      },
    );
    r.step(
      {
        title: 'Token bị sửa role → admin: 401 ngay ở cửa',
        note: (
          <>
            <p>
              Kẻ xấu lấy token của mình, sửa payload <code>"role":"user"</code> thành <code>"admin"</code>, giữ nguyên chữ ký cũ. Gateway tính
              lại: chữ ký không khớp với nội dung mới. Trả <b>401</b> với <code>WWW-Authenticate: Bearer error="invalid_token"</code>.
            </p>
            <p>
              Điều đáng giá: <b>không service nào</b> nhận request này. Mọi lỗi xác thực bị chặn ở một chỗ, với một bộ code được kiểm kỹ, thay vì
              hy vọng mười service đều kiểm đúng.
            </p>
          </>
        ),
        code: span('gateway.yaml', '- jwt:', 'algorithms: [RS256]'),
        log: [log.warn('jwt: signature mismatch (payload đã bị sửa)'), log.warn('← 401 invalid_token')],
      },
      () => {
        send('G', 'G', 'verify JWT ✗', 'danger');
        send('G', 'C', '401 invalid_token', 'danger');
        pipe('jwt', 'fail', 'chữ ký sai → 401');
        pipe('rl', 'skip', '');
        pipe('route', 'skip', '');
        pipe('up', 'skip', 'service không nhận gì');
        pipe('log', 'ok', 'status 401');
        s.checks = [
          { t: 'alg RS256', ok: true },
          { t: 'chữ ký', ok: false },
        ];
        s.pill.C = { text: '401', tone: 'danger' };
        s.verdict = { text: 'chặn ở cửa', tone: 'ok' };
        s.clock = 't = 1 ms';
      },
    );
    r.step(
      {
        title: 'Token thật nhưng hết hạn: 401, client tự refresh',
        note: (
          <p>
            Lần này token chính chủ nhưng <code>exp</code> đã qua. Vẫn 401, với <code>error="invalid_token"</code> và mô tả hết hạn. App bắt 401,
            gọi <code>/auth/refresh</code> lấy access token mới rồi gửi lại (bài <a href="#/lesson/auth-session-jwt">Session vs JWT</a>).
            Gateway không cần biết gì về refresh token: đường <code>/auth/*</code> chỉ là một route tới auth service.
          </p>
        ),
        code: span('http.txt', 'HTTP/2 401', 'WWW-Authenticate'),
        log: [log.net('→ GET /api/orders/42 (token hết hạn)'), log.warn('← 401 token expired')],
      },
      () => {
        send('C', 'G', 'GET (token hết hạn)', 'app');
        send('G', 'C', '401 expired', 'danger');
        s.checks = [
          { t: 'chữ ký', ok: true },
          { t: 'exp', ok: false },
        ];
        pipe('jwt', 'fail', 'exp đã qua → 401');
        s.verdict = null;
      },
    );
    r.step(
      {
        title: 'Token mới hợp lệ: qua hết bộ lọc, 200',
        note: (
          <p>
            Sau refresh, request đi trót lọt: chữ ký ✓, rate limit 1/100, route tới orders.svc, header <code>X-User-Id: 7</code> do gateway gắn.
            Chỉ request đã qua mọi bộ lọc mới tới được service.
          </p>
        ),
        code: span('gateway.yaml', 'filters:', 'access_log'),
        log: [log.ok('jwt ✓ sub=7'), log.app('Redis INCR rl:7 → 1/100'), log.ok('orders → 200')],
      },
      () => {
        send('C', 'G', 'GET (token mới)', 'app');
        send('G', 'O', 'GET /orders/42', 'app');
        send('O', 'G', '200', 'ok');
        send('G', 'C', '200', 'ok');
        pipe('jwt', 'ok', 'RS256 kid=k2 → sub=7');
        pipe('rl', 'ok', 'user 7: 1/100 phút này');
        pipe('route', 'ok', '/api/orders → orders.svc');
        pipe('up', 'ok', 'orders: 200');
        pipe('log', 'ok', 'status 200');
        s.checks = [
          { t: 'chữ ký', ok: true },
          { t: 'exp', ok: true },
        ];
        s.hdrs.push({ k: 'X-User-Id', v: '7', tone: 'kernel' }, { k: 'X-User-Role', v: 'user', tone: 'kernel' });
        s.hdrTitle = 'GET /orders/42 → orders.svc';
        s.pill.C = { text: '200', tone: 'ok' };
        s.pill.O = { text: '200', tone: 'ok' };
        s.verdict = { text: 'được vào', tone: 'ok' };
        s.clock = 't = 40 ms';
      },
    );
    r.step(
      {
        title: 'Bug retry vô hạn ở client: 100 request trong 40 giây',
        note: (
          <>
            <p>
              Một bản app lỗi gọi lại API liên tục trong vòng lặp. Mỗi request đều qua JWT hợp lệ, nhưng bộ đếm ở Redis tăng dần:{' '}
              <code>rl:7:10:05</code> chạm <b>100/100</b>. Mọi replica gateway cùng đọc một bộ đếm nên không lách được bằng cách trúng
              replica khác.
            </p>
          </>
        ),
        code: span('gateway.yaml', 'key: jwt.sub', 'store: redis://'),
        log: log.warn('Redis INCR rl:7:10:05 → 100 (limit 100/phút)'),
      },
      () => {
        send('C', 'G', 'GET ×99 (vòng lặp)', 'danger');
        send('G', 'G', 'Redis INCR → 100/100', 'hw');
        send('G', 'O', '99 request đã qua', 'app');
        pipe('rl', 'run', 'user 7: 100/100');
        s.checks = [];
        s.verdict = null;
        s.pill.C = { text: 'vòng lặp!', tone: 'danger' };
        s.pill.O = { text: 'tải tăng', tone: 'dns' };
        s.barTitle = 'Bộ đếm rate limit (user 7, phút 10:05)';
        s.bars = [
          { k: 'đã dùng', v: 100, unit: '', tone: 'danger' },
          { k: 'giới hạn', v: 100, unit: '', tone: 'muted' },
        ];
        s.clock = 't = 40 s';
      },
    );
    r.step(
      {
        title: 'Request thứ 101 → 429 + Retry-After',
        note: (
          <>
            <p>
              Request thứ 101 trong phút đó: gateway trả <b>429 Too Many Requests</b> với <code>Retry-After: 12</code> (còn 12 s nữa sang phút
              mới). orders.svc không nhận request này: DB của nó được bảo vệ khỏi một client hỏng.
            </p>
            <p>
              Rate limit ở gateway là <b>tuyến phòng thủ chung</b> (công bằng giữa user, chặn lạm dụng). Service vẫn có thể có giới hạn riêng
              cho thao tác đắt (gửi OTP, xuất báo cáo).
            </p>
          </>
        ),
        code: span('http.txt', 'HTTP/2 429', 'Retry-After: 12'),
        log: log.warn('← 429 Too Many Requests (Retry-After: 12)'),
      },
      () => {
        send('C', 'G', 'GET (lần 101)', 'danger');
        send('G', 'C', '429 Retry-After: 12', 'danger');
        pipe('rl', 'fail', '101 > 100 → 429');
        pipe('route', 'skip', '');
        pipe('up', 'skip', 'service không nhận gì');
        pipe('log', 'ok', 'status 429');
        s.pill.C = { text: '429', tone: 'danger' };
        s.pill.O = { text: 'được bảo vệ', tone: 'ok' };
        s.verdict = { text: '429: chặn ở cửa', tone: 'ok' };
        s.bars = [
          { k: 'đã dùng', v: 101, unit: '', tone: 'danger' },
          { k: 'giới hạn', v: 100, unit: '', tone: 'muted' },
        ];
      },
    );
    r.step(
      {
        title: 'Giả danh: tự gắn X-User-Id: 1, không có token',
        note: (
          <>
            <p>
              Kẻ xấu đoán rằng service tin header <code>X-User-Id</code>, nên gửi <code>X-User-Id: 1</code> (admin) và không kèm token. Bộ lọc
              đầu tiên <code>strip_headers</code> đã <b>xoá</b> header đó; sau đó bộ lọc JWT thấy không có token → 401.
            </p>
            <p>
              Nếu quên <code>strip_headers</code> và route này lại cho phép khách vãng lai (không bắt JWT), header giả sẽ đi thẳng xuống
              service. Đây là lỗ hổng có thật ở nhiều hệ thống: header danh tính chỉ đáng tin khi <b>chính gateway</b> ghi đè nó.
            </p>
          </>
        ),
        code: at('gateway.yaml', 'strip_headers'),
        log: [log.warn('→ GET /api/orders/1 X-User-Id: 1 (không token)'), log.app('strip_headers: xoá X-User-Id'), log.warn('← 401 missing token')],
      },
      () => {
        send('C', 'G', 'X-User-Id: 1 (giả)', 'danger');
        send('G', 'G', 'xoá X-User-Id', 'dns');
        send('G', 'C', '401 thiếu token', 'danger');
        pipe('rid', 'ok', 'đã xoá X-User-Id giả');
        pipe('jwt', 'fail', 'không có token → 401');
        pipe('rl', 'skip', '');
        pipe('log', 'ok', 'status 401');
        s.hdrs = s.hdrs.filter((h) => !h.k.startsWith('X-User') && !h.k.startsWith('X-Forwarded'));
        s.hdrs.push({ k: 'X-User-Id: 1', v: '(đã xoá)', tone: 'danger' });
        s.hdrTitle = 'Header sau bộ lọc strip_headers';
        s.pill.C = { text: '401', tone: 'danger' };
        s.pill.O = { text: 'rảnh', tone: 'muted' };
        s.verdict = { text: 'giả danh thất bại', tone: 'ok' };
        s.clock = 't = 0,2 ms';
      },
    );
    r.step(
      {
        title: 'Đi vòng: gọi thẳng orders.svc:8080?',
        note: (
          <>
            <p>
              Nếu kẻ xấu vào được mạng nội bộ (một pod bị chiếm, một VM dev cấu hình sai) và gọi thẳng <code>orders.svc:8080</code> kèm{' '}
              <code>X-User-Id: 1</code> thì sao? Gateway không chặn được thứ không đi qua nó.
            </p>
            <p>
              Phòng thủ nhiều lớp: <b>NetworkPolicy</b> chỉ cho namespace của gateway gọi vào orders, hoặc mTLS và service chỉ nhận chứng chỉ của
              gateway (bài <a href="#/lesson/mtls">mTLS</a>). Service nhạy cảm có thể tự kiểm lại JWT gốc (gateway chuyển nguyên{' '}
              <code>Authorization</code>), không chỉ tin <code>X-User-Id</code>.
            </p>
          </>
        ),
        log: [log.warn('pod lạ → orders.svc:8080 (bỏ qua gateway)'), log.ok('NetworkPolicy: drop')],
      },
      () => {
        send('C', 'O', 'thẳng :8080, X-User-Id: 1', 'danger', true);
        send('O', 'O', 'NetworkPolicy: chặn', 'ok');
        s.pill.O = { text: 'chặn nguồn lạ', tone: 'ok' };
        s.pill.C = { text: 'bị chặn', tone: 'danger' };
        s.verdict = { text: 'phòng thủ nhiều lớp', tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'Redis rate limit chết: fail-open hay fail-closed?',
        note: (
          <>
            <p>
              Redis đếm rate limit không trả lời. Gateway phải chọn: <b>fail-closed</b> (chặn hết, an toàn nhưng cả hệ thống sập vì một thành
              phần phụ) hay <b>fail-open</b> (cho qua hết, hệ thống sống nhưng tạm mất bảo vệ). Cấu hình ở đây chọn fail-open, kèm cảnh báo.
            </p>
            <p>
              Cách dung hoà: khi Redis lỗi, mỗi replica tạm dùng bộ đếm <b>trong RAM</b> với giới hạn chia theo số replica (100 / 3 replica ≈ 33).
              Không chính xác tuyệt đối nhưng vẫn có phanh.
            </p>
          </>
        ),
        code: at('gateway.yaml', 'on_store_error'),
        log: [log.warn('rate_limit: Redis timeout 5 ms'), log.warn('on_store_error=allow → cho qua, alert RateLimitStoreDown')],
      },
      () => {
        send('C', 'G', 'GET (token hợp lệ)', 'app');
        send('G', 'G', 'Redis timeout → cho qua', 'danger');
        send('G', 'O', 'GET /orders/42', 'app');
        pipe('rid', 'ok', 'X-Request-Id 3b8e0d41…');
        pipe('jwt', 'ok', 'RS256 kid=k2 → sub=7');
        pipe('rl', 'fail', 'Redis lỗi → fail-open');
        pipe('route', 'ok', '/api/orders → orders.svc');
        pipe('up', 'run', 'orders đang xử lý');
        pipe('log', 'todo', '');
        s.hdrTitle = 'GET /orders/42 → orders.svc';
        s.hdrs = [
          { k: 'X-Request-Id', v: '3b8e0d41-77c2-4a9f-…', tone: 'dns' },
          { k: 'traceparent', v: '00-a71c09e2…-5d2f81bb…-01', tone: 'dns' },
          { k: 'X-User-Id', v: '7', tone: 'kernel' },
          { k: 'X-User-Role', v: 'user', tone: 'kernel' },
        ];
        s.pill.C = { text: 'đang chờ…', tone: 'app' };
        s.pill.O = { text: 'đang xử lý', tone: 'app' };
        s.verdict = { text: 'tạm mất bảo vệ', tone: 'danger' };
      },
    );
    r.step(
      {
        title: 'Trước gateway còn CDN/WAF',
        note: (
          <p>
            Rate limit ở gateway chặn lạm dụng ở tầng ứng dụng (theo user, theo route). Một cuộc DDoS hàng triệu gói tin mỗi giây thì phải bị
            chặn <b>trước</b> đó, ở CDN/WAF/load balancer của nhà cung cấp cloud (bài <a href="#/lesson/cdn">CDN</a>): gateway của bạn sẽ chết
            vì TLS handshake trước khi kịp đếm. Mỗi tầng chặn loại tấn công nó nhìn thấy rõ nhất.
          </p>
        ),
        log: log.app('CDN/WAF (L3–L7, IP) → LB → gateway (user, route) → service (nghiệp vụ)'),
      },
      () => {
        s.verdict = null;
        s.barTitle = 'Tầng nào chặn gì';
        s.bars = [
          { k: 'CDN / WAF', v: 4, unit: 'DDoS, bot, IP', tone: 'net' },
          { k: 'gateway', v: 3, unit: 'JWT, rate/user', tone: 'dns' },
          { k: 'service', v: 2, unit: 'quyền nghiệp vụ', tone: 'app' },
        ];
      },
    );
  }

  /* ---------- SPOF ---------- */
  r.step(
    {
      title: 'Gateway là cửa duy nhất = điểm chết chung',
      note: (
        <>
          <p>
            Mọi request đều qua gateway, nên gateway chết là <b>toàn bộ</b> sản phẩm chết, dù các service phía sau khoẻ mạnh. Gateway cấu hình
            sai một route cũng vậy: một lỗi YAML có thể trả 404 cho mọi người.
          </p>
          <p>
            Cách sống chung: chạy <b>≥ 3 replica</b> trải trên nhiều zone, sau một load balancer L4 (bài{' '}
            <a href="#/lesson/load-balancing">Load balancing</a>); gateway <b>stateless</b> (bộ đếm ở Redis, khoá ở JWKS); cấu hình được review,
            test và rollout dần như code; giữ gateway <b>mỏng</b>, không nhét nghiệp vụ vào.
          </p>
        </>
      ),
      code: at('gateway.yaml', 'listeners:'),
      log: log.app('gateway ×3 replica, 3 AZ, sau NLB; config qua GitOps'),
    },
    () => {
      s.pill.G = { text: '×3 replica', tone: 'dns' };
      s.verdict = { text: 'SPOF: cần dư thừa', tone: 'danger' };
    },
  );

  /* ---------- Tổng kết ---------- */
  const sum: Record<Scenario, string> = {
    web: 'Một hostname, một chuỗi bộ lọc: TLS, request id + trace, JWT, rate limit, định tuyến theo path, canary, access log. Service chỉ còn lo nghiệp vụ, đổi lại mỗi request thêm vài ms.',
    bff: 'Gateway lo việc chung, BFF lo việc riêng của một client: gọi song song, timeout từng nhánh, bỏ dữ liệu phụ khi chậm, cắt payload cho đúng màn hình.',
    slow: 'Timeout từng lần thử + retry sang pod khác cứu được GET; POST không được tự retry; retry phải có ngân sách, outlier detection loại pod hỏng, timeout giảm dần từ ngoài vào trong.',
    reject: 'Token giả, token hết hạn, vượt rate limit, header giả danh đều bị chặn ở cửa, service không nhận gì. Nhưng gateway chỉ là một lớp: vẫn cần NetworkPolicy/mTLS và phân quyền trong service.',
  };
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>{sum[sc]}</p>
          <p>
            Thử đổi <b>Kịch bản</b> trong Inputs: request web bình thường, màn hình mobile qua BFF, một pod bị treo, và các kiểu bị chặn ở cửa.
          </p>
        </>
      ),
      log: log.ok('xong'),
    },
    () => {
      s.verdict = null;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const LX: Record<Lane, number> = { C: 56, G: 160, B: 264, U: 368, O: 472, R: 566 };
const LANES: Lane[] = ['C', 'G', 'B', 'U', 'O', 'R'];
const TOP = 124;
const ROW = 28;
const WIN = 11;
const PX = 626;
const PW = 320;

const PIPE_LABEL: Record<PipeKey, string> = {
  tls: 'TLS',
  rid: 'header + id',
  jwt: 'xác thực JWT',
  rl: 'rate limit',
  route: 'định tuyến',
  up: 'upstream',
  log: 'access log',
};
const ST: Record<PipeSt, { icon: string; c: string }> = {
  todo: { icon: '○', c: 'var(--muted)' },
  run: { icon: '▶', c: 'var(--c-app)' },
  ok: { icon: '✓', c: 'var(--c-ok)' },
  fail: { icon: '✗', c: 'var(--c-danger)' },
  skip: { icon: '–', c: 'var(--muted)' },
};

function heads(sc: Scenario): Record<Lane, { title: string; sub: string; tone: Tone; used: boolean }> {
  return {
    C: { title: 'Client', sub: sc === 'bff' ? 'app mobile' : 'web / app', tone: 'app', used: true },
    G: { title: 'Gateway', sub: 'api.shop.vn', tone: 'dns', used: true },
    B: { title: 'BFF', sub: 'mobile', tone: 'dns', used: sc === 'bff' },
    U: sc === 'slow' ? { title: 'orders-1', sub: 'pod A', tone: 'app', used: true } : { title: 'users', sub: 'users.svc', tone: 'app', used: sc !== 'reject' },
    O: sc === 'slow' ? { title: 'orders-2', sub: 'pod B', tone: 'app', used: true } : { title: 'orders', sub: 'orders.svc', tone: 'app', used: true },
    R: sc === 'web' ? { title: 'orders v2', sub: 'canary', tone: 'app', used: true } : { title: 'reco', sub: 'reco.svc', tone: 'app', used: sc === 'bff' },
  };
}

const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const sc = (['web', 'bff', 'slow', 'reject'].includes(String(inputs.scenario)) ? inputs.scenario : 'web') as Scenario;
  const H = heads(sc);
  const vis = s.msgs.slice(-WIN);
  const last = s.msgs[s.msgs.length - 1]?.id;
  const maxBar = Math.max(1, ...s.bars.map((b) => b.v));
  return (
    <Stage label="API gateway và BFF">
      {LANES.map((l) => (
        <g key={l}>
          <Box x={LX[l] - 46} y={10} w={92} h={50} title={H[l].title} sub={H[l].sub} tone={H[l].tone} dim={!H[l].used} dashed={!H[l].used} />
          <line x1={LX[l]} x2={LX[l]} y1={62} y2={434} style={{ stroke: 'var(--line-2)', strokeDasharray: '4 5', opacity: H[l].used ? 1 : 0.35 }} />
        </g>
      ))}
      {LANES.map((l, i) => {
        const p = s.pill[l];
        return p ? <Pill key={`p-${l}`} x={LX[l]} y={i % 2 === 0 ? 68 : 92} anchor="middle" text={p.text} tone={p.tone} solid={p.tone === 'ok' || p.tone === 'danger'} /> : null;
      })}

      {vis.map((m, i) => {
        const y = TOP + i * ROW;
        if (m.from === m.to) {
          const right = m.from !== 'R';
          return (
            <Mover key={m.id} x={0} y={y}>
              <circle cx={LX[m.from]} cy={7} r={4} className={`tone-${m.tone}`} style={{ fill: 'var(--tone)' }} />
              <text x={LX[m.from] + (right ? 10 : -10)} y={12} textAnchor={right ? 'start' : 'end'} className={`label tone-${m.tone} tone-text`} fontSize={13.5}>
                {m.text}
              </text>
            </Mover>
          );
        }
        const dir = LX[m.to] > LX[m.from] ? 1 : -1;
        return (
          <Mover key={m.id} x={0} y={y}>
            <Wire from={[LX[m.from] + dir * 4, 0]} to={[LX[m.to] - dir * 4, 12]} arrow="end" tone={m.tone} label={m.text} dashed={m.lost} active={m.id === last} />
          </Mover>
        );
      })}

      {/* Chuỗi bộ lọc */}
      <Html x={PX} y={8} w={PW} h={192}>
        <div className="minitable tone-dns" style={{ height: '100%' }}>
          <div className="minitable-title">Chuỗi bộ lọc của gateway</div>
          <div style={{ padding: '2px 8px' }}>
            {(Object.keys(PIPE_LABEL) as PipeKey[]).map((k) => {
              const p = s.pipe[k];
              const st = ST[p.st];
              return (
                <div key={k} style={{ display: 'flex', gap: 6, alignItems: 'center', height: 21, opacity: p.st === 'todo' || p.st === 'skip' ? 0.55 : 1 }}>
                  <span style={{ width: 14, color: st.c, fontWeight: 700 }}>{st.icon}</span>
                  <span style={{ width: 92, flex: 'none' }}>{PIPE_LABEL[k]}</span>
                  <span style={{ ...mono, color: p.st === 'fail' ? 'var(--c-danger)' : undefined, flex: 1 }}>{p.info}</span>
                </div>
              );
            })}
          </div>
        </div>
      </Html>

      {/* Header */}
      <Html x={PX} y={206} w={PW} h={166}>
        <div className="minitable tone-kernel" style={{ height: '100%' }}>
          <div className="minitable-title">{s.hdrTitle}</div>
          <div style={{ padding: '3px 8px' }}>
            {s.hdrs.length === 0 && <div style={{ color: 'var(--muted)', fontStyle: 'italic' }}>(chưa có)</div>}
            {s.hdrs.map((h, i) => (
              <div key={i} style={{ ...mono, lineHeight: '19px' }}>
                <span style={{ color: h.tone ? `var(--c-${h.tone})` : undefined, fontWeight: 600 }}>{h.k}</span>
                {h.v.startsWith('(') ? ' ' : ': '}
                {h.v}
              </div>
            ))}
          </div>
        </div>
      </Html>

      {/* Thời gian / số liệu */}
      <Html x={PX} y={378} w={PW} h={154}>
        <div className="minitable tone-muted" style={{ height: '100%' }}>
          <div className="minitable-title">{s.barTitle}</div>
          <div style={{ padding: '4px 8px' }}>
            {s.bars.length === 0 && <div style={{ color: 'var(--muted)', fontStyle: 'italic' }}>(chưa có số liệu)</div>}
            {s.bars.map((b, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6, height: 22 }}>
                <span style={{ width: 104, flex: 'none', whiteSpace: 'nowrap', overflow: 'hidden' }}>{b.k}</span>
                <div style={{ flex: 1, height: 12, position: 'relative' }}>
                  <div
                    style={{
                      width: `${Math.max(2, (b.v / maxBar) * 100)}%`,
                      height: '100%',
                      borderRadius: 4,
                      background: `color-mix(in srgb, var(--c-${b.tone}) 55%, transparent)`,
                      transition: 'width 0.4s',
                    }}
                  />
                </div>
                <span style={{ ...mono, width: 96, flex: 'none', textAlign: 'right' }}>
                  {b.unit.length > 4 ? b.unit : `${b.v.toLocaleString('vi-VN')} ${b.unit}`}
                </span>
              </div>
            ))}
          </div>
        </div>
      </Html>

      {/* Đồng hồ + kiểm tra */}
      <Html x={10} y={446} w={606} h={86}>
        <div className={`minitable tone-${s.verdict?.tone ?? 'muted'}`} style={{ height: '100%', padding: '5px 10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontFamily: 'var(--mono)', fontSize: 13, fontWeight: 700 }}>⏱ {s.clock}</span>
            <span style={{ color: 'var(--muted)' }}>
              {sc === 'bff' ? 'BFF: users 300 ms · orders 500 ms · reco 400 ms' : sc === 'slow' ? 'route: timeout 3 s, mỗi lần thử 1 s' : 'rate limit: 100 request/phút/user'}
            </span>
            {s.verdict && <span style={{ marginLeft: 'auto', fontWeight: 700, color: `var(--c-${s.verdict.tone})` }}>{s.verdict.text}</span>}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6, alignItems: 'center' }}>
            <span style={{ color: 'var(--muted)' }}>Kiểm JWT:</span>
            {s.checks.length === 0 && <span style={{ color: 'var(--muted)' }}>(không có ở bước này)</span>}
            {s.checks.map((c, i) => (
              <span
                key={i}
                style={{
                  fontFamily: 'var(--mono)',
                  fontSize: 11.5,
                  padding: '1px 8px',
                  borderRadius: 9,
                  border: `1.5px solid var(--c-${c.ok ? 'ok' : 'danger'})`,
                  color: `var(--c-${c.ok ? 'ok' : 'danger'})`,
                }}
              >
                {c.ok ? '✓' : '✗'} {c.t}
              </span>
            ))}
          </div>
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần API gateway?</h2>
      <p>
        Khi hệ thống còn là một monolith, mọi việc như TLS, xác thực, rate limit, CORS, log đều nằm trong một ứng dụng. Tách thành nhiều
        service rồi thì những việc đó bị nhân bản: mỗi service một thư viện JWT, một cấu hình CORS, một kiểu log. Client cũng khổ: phải biết
        địa chỉ từng service, và cấu trúc nội bộ (service nào tên gì, nằm đâu) lộ ra ngoài, không đổi được nữa.
      </p>
      <p>
        <b>API gateway</b> là reverse proxy đứng ở rìa hệ thống, là <b>cửa vào duy nhất</b> cho traffic từ bên ngoài (north-south traffic). Nó
        gom các việc cắt ngang về một chỗ và định tuyến request tới service phù hợp. Sản phẩm hay gặp: Kong, Envoy (và các gateway xây trên
        Envoy), APISIX, Traefik, NGINX, AWS API Gateway, Azure API Management, Spring Cloud Gateway.
      </p>

      <h2>Cách hoạt động: một chuỗi bộ lọc</h2>
      <ol>
        <li>
          <b>TLS termination</b>: chứng chỉ ở một chỗ; phía sau là HTTP nội bộ hoặc mTLS.
        </li>
        <li>
          <b>Vệ sinh request</b>: xoá header danh tính client tự gửi (<code>X-User-Id</code>…), giới hạn kích thước body, gắn{' '}
          <code>X-Request-Id</code> và <code>traceparent</code>.
        </li>
        <li>
          <b>Xác thực</b>: kiểm JWT bằng public key từ JWKS (cache), hoặc gọi auth service kiểm opaque token / API key (chậm hơn, nên cache).
          Chép claim đã kiểm sang header cho service.
        </li>
        <li>
          <b>Rate limit / quota</b>: theo user, API key, IP; bộ đếm dùng chung ở Redis.
        </li>
        <li>
          <b>Định tuyến</b>: theo path, host, header, method; viết lại path; chia traffic canary / A-B; service discovery.
        </li>
        <li>
          <b>Gọi upstream</b>: timeout, retry có điều kiện, load balancing giữa các pod, outlier detection, circuit breaker.
        </li>
        <li>
          <b>Response</b>: thêm header (request id, rate limit, CORS), nén, ghi access log và metric.
        </li>
      </ol>
      <p>
        Thứ tự bộ lọc có ý nghĩa: xoá header giả <b>trước</b> khi gắn header thật; xác thực <b>trước</b> rate limit theo user (vì cần biết user
        là ai); việc rẻ (từ chối sớm) đặt trước việc đắt.
      </p>

      <h2>Gateway, BFF, load balancer, service mesh: khác nhau ở đâu?</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Load balancer</th>
            <th>API gateway</th>
            <th>BFF</th>
            <th>Service mesh</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Vị trí</td>
            <td>trước một nhóm máy giống nhau</td>
            <td>rìa hệ thống, trước mọi service</td>
            <td>sau gateway, một cái cho mỗi loại client</td>
            <td>sidecar/node proxy cạnh mọi service</td>
          </tr>
          <tr>
            <td>Traffic</td>
            <td>L4 hoặc L7</td>
            <td>bên ngoài → bên trong (north-south)</td>
            <td>client cụ thể → nhiều service</td>
            <td>service ↔ service (east-west)</td>
          </tr>
          <tr>
            <td>Việc chính</td>
            <td>chia tải, health check</td>
            <td>auth, rate limit, routing, TLS, quan sát</td>
            <td>gộp, cắt, biến đổi dữ liệu cho một UI</td>
            <td>mTLS, retry, timeout, metric giữa service</td>
          </tr>
          <tr>
            <td>Có nghiệp vụ?</td>
            <td>không</td>
            <td>không nên</td>
            <td>có (logic hiển thị)</td>
            <td>không</td>
          </tr>
          <tr>
            <td>Ai sở hữu</td>
            <td>platform / cloud</td>
            <td>đội platform</td>
            <td>đội frontend/mobile tương ứng</td>
            <td>đội platform</td>
          </tr>
        </tbody>
      </table>
      <p>
        Thực tế chúng chồng lên nhau: gateway nào cũng biết load balancing; Kubernetes Ingress / Gateway API là một gateway đơn giản (bài{' '}
        <a href="#/lesson/k8s-ingress-hpa">Ingress & HPA</a>); mesh như Istio có "ingress gateway" riêng (bài{' '}
        <a href="#/lesson/service-mesh">Service mesh</a>). Câu hỏi đúng không phải "dùng sản phẩm nào" mà "việc này nên làm ở tầng nào".
      </p>

      <h2>Backend-for-Frontend (BFF)</h2>
      <p>
        Web, app mobile và đối tác cần dữ liệu khác nhau. Một API chung cho tất cả sẽ hoặc thừa (mobile tải 40 KB để dùng 1 KB), hoặc thiếu
        (phải gọi nhiều lần nối tiếp). BFF là service mỏng cho <b>một</b> loại client: gọi song song các service lõi, đặt timeout riêng cho
        từng nhánh, bỏ dữ liệu phụ khi chậm, trả đúng hình dạng màn hình cần. BFF cũng là nơi tốt để giữ token OAuth thay cho SPA (trình
        duyệt chỉ cầm session cookie, xem bài <a href="#/lesson/oauth2-oidc">OAuth2 & OIDC</a>).
      </p>
      <pre>
        <code>{`// Mẫu gộp có timeout + degrade (TypeScript)
// Client adapter phải truyền signal xuống HTTP/DB và tầng dưới phải quan sát huỷ.
const withTimeout = <T,>(start: (signal: AbortSignal) => Promise<T>, ms: number) =>
  start(AbortSignal.timeout(ms)); // Promise.race một mình không huỷ việc đang chạy

const [user, orders, reco] = await Promise.allSettled([
  withTimeout(signal => usersClient.get(id, { signal }), 300),
  withTimeout(signal => ordersClient.recent(id, 3, { signal }), 500),
  withTimeout(signal => recoClient.forUser(id, { signal }), 400),
]);`}</code>
      </pre>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Tin header danh tính mà không xoá header client gửi</b>: <code>X-User-Id</code>, <code>X-Forwarded-For</code> do client tự đặt đi
          thẳng xuống service. Gateway phải ghi đè hoặc xoá.
        </li>
        <li>
          <b>Service vẫn mở ra Internet</b> (LoadBalancer/NodePort công khai) nên ai cũng đi vòng qua gateway được.
        </li>
        <li>
          <b>Gateway gọi auth service cho mọi request</b> để kiểm token: thêm một hop đồng bộ, auth service thành nút cổ chai. Kiểm JWT cục bộ
          hoặc cache kết quả introspection vài chục giây.
        </li>
        <li>
          <b>Retry POST ở gateway</b>, hoặc retry ở mọi tầng (retry storm). Chỉ retry thao tác idempotent, ở một tầng, có ngân sách.
        </li>
        <li>
          <b>Timeout ngược</b>: gateway 60 s trong khi client bỏ đi sau 10 s.
        </li>
        <li>
          <b>Rate limit theo IP</b> cho người dùng đã đăng nhập: chặn oan cả công ty / cả nhà mạng sau một NAT.
        </li>
        <li>
          <b>Smart gateway</b>: nhét nghiệp vụ, biến đổi body, orchestration vào plugin gateway. Sau một năm gateway là monolith mà ai cũng sợ
          deploy.
        </li>
        <li>
          <b>Chỉ một replica gateway</b>, hoặc cấu hình gateway sửa tay trên production không review.
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Đo overhead riêng của gateway</b>: <code>total_ms - upstream_ms</code> theo route, p99 chứ không phải trung bình. Đặt SLO cho
          chính gateway (vd thêm &lt; 5 ms p99). Tách node pool riêng cho gateway để service ồn ào không cướp CPU của nó.
        </li>
        <li>
          <b>Cấu hình là code</b>: route, plugin, rate limit nằm trong Git (declarative config, GitOps), có test tự động (gửi request mẫu,
          kiểm route nào nhận), rollout dần theo replica. Một lỗi cấu hình gateway có bán kính ảnh hưởng là toàn bộ sản phẩm.
        </li>
        <li>
          <b>Tách gateway theo miền lỗi</b>: gateway công khai cho người dùng, gateway riêng cho đối tác (API key, quota theo hợp đồng), gateway
          nội bộ cho admin. Sự cố hay đợt deploy ở một gateway không kéo theo cái khác.
        </li>
        <li>
          <b>Phụ thuộc của gateway cũng là SPOF</b>: Redis rate limit, JWKS endpoint, auth service. Quyết định trước fail-open hay fail-closed
          cho từng cái, và cache để sống sót khi chúng chập chờn (JWKS cache cũ vẫn dùng được khi không tải lại được).
        </li>
        <li>
          <b>Long-lived connection</b> (WebSocket, SSE, gRPC stream) đi qua gateway: chú ý timeout idle, số kết nối mỗi replica, và việc drain
          kết nối khi deploy gateway (bài <a href="#/lesson/graceful-shutdown">Graceful shutdown</a>, <a href="#/lesson/websocket">WebSocket</a>).
        </li>
        <li>
          <b>Đừng để BFF thành "monolith thứ hai"</b>: BFF chỉ gộp và định hình dữ liệu; quy tắc nghiệp vụ (giá, quyền, tồn kho) phải ở service
          lõi, nếu không ba BFF sẽ có ba cách tính giá.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Request id và timing gateway trả về
curl -si https://api.example.com/api/orders/42 -H "Authorization: Bearer $TOKEN" \\
  | grep -iE 'x-request-id|ratelimit|server-timing|^HTTP'

# Thử rate limit: 120 request, đếm mã trạng thái
for i in $(seq 120); do curl -s -o /dev/null -w "%{http_code}\\n" \\
  -H "Authorization: Bearer $TOKEN" https://api.example.com/api/orders/42; done | sort | uniq -c

# Header giả danh phải bị xoá: service phía sau không được thấy X-User-Id: 1
curl -si https://api.example.com/api/debug/headers -H 'X-User-Id: 1'

# Envoy: xem route, cluster, outlier detection (admin port)
curl -s localhost:9901/config_dump | jq '.configs[] | ."@type"'
curl -s localhost:9901/clusters | grep -E 'outlier|health_flags'

# Kong: liệt kê route/plugin
curl -s localhost:8001/routes | jq '.data[] | {paths, service}'
curl -s localhost:8001/plugins | jq '.data[] | {name, config}'`}</code>
      </pre>
      <pre>
        <code>{`# NetworkPolicy: chỉ namespace "gateway" được gọi vào orders
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: orders-only-from-gateway, namespace: shop }
spec:
  podSelector: { matchLabels: { app: orders } }
  policyTypes: [Ingress]
  ingress:
    - from:
        - namespaceSelector: { matchLabels: { kubernetes.io/metadata.name: gateway } }
      ports: [{ port: 8080 }]`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>API gateway khác load balancer thế nào?</b> Load balancer chia tải giữa các bản sao của <b>một</b> dịch vụ. Gateway hiểu HTTP và
          API: xác thực, rate limit, định tuyến theo path tới <b>nhiều</b> dịch vụ, biến đổi header, quan sát. Gateway thường có load balancer
          bên trong và đứng sau một load balancer L4.
        </li>
        <li>
          <b>Gateway có phải SPOF không? Giảm rủi ro thế nào?</b> Có, về logic. Chạy nhiều replica stateless trên nhiều zone sau LB, cấu hình
          như code có review và rollout dần, giữ gateway mỏng, có kế hoạch fail-open/closed cho các phụ thuộc.
        </li>
        <li>
          <b>Nên kiểm JWT ở gateway hay ở service?</b> Xác thực (chữ ký, exp, iss, aud) ở gateway; phân quyền theo dữ liệu (đơn này của ai) ở
          service. Service nhạy cảm có thể kiểm lại token gốc để phòng thủ nhiều lớp.
        </li>
        <li>
          <b>BFF là gì, khi nào nên dùng?</b> Backend riêng cho một loại client, gộp và cắt dữ liệu cho UI đó. Dùng khi các client cần dữ liệu
          khác nhau rõ rệt, hoặc app mobile cần ít round trip và payload nhỏ. Không cần khi chỉ có một client đơn giản.
        </li>
        <li>
          <b>Gateway retry request thế nào cho an toàn?</b> Chỉ retry method idempotent (hoặc request có Idempotency-Key), per-try timeout nhỏ
          hơn timeout tổng, sang host khác, có retry budget, và không retry ở nhiều tầng cùng lúc.
        </li>
        <li>
          <b>Làm sao lần theo một request qua 5 service?</b> Gateway gắn <code>X-Request-Id</code>/<code>traceparent</code>, mọi service log
          id đó và truyền tiếp khi gọi service khác; hệ thống tracing ghép span thành cây.
        </li>
      </ul>
      <p>
        Liên quan: <a href="#/lesson/rate-limiting">Rate limiting</a>, <a href="#/lesson/auth-session-jwt">Session vs JWT</a>,{' '}
        <a href="#/lesson/load-balancing">Load balancing</a>, <a href="#/lesson/service-mesh">Service mesh</a>,{' '}
        <a href="#/lesson/circuit-breaker">Circuit breaker</a>, <a href="#/lesson/logging-tracing">Logging & tracing</a>,{' '}
        <a href="#/lesson/graphql">GraphQL</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'api-gateway',
  section: 'api',
  order: 708,
  level: 'Senior',
  title: 'API gateway & BFF',
  short: 'API gateway',
  summary: 'Một cửa vào cho nhiều service: xác thực, rate limit, định tuyến, gộp response và mô hình backend-for-frontend.',
  code: [
    { name: 'gateway.yaml', lang: 'text', source: GATEWAY_YAML, caption: 'Cấu hình gateway: bộ lọc chung + route' },
    { name: 'bff', lang: 'go', source: '', variants: BFF_CODE, caption: 'BFF cho app di động: gọi song song, cắt dữ liệu' },
    { name: 'http.txt', lang: 'text', source: HTTP_TXT, caption: 'Request/response thật đi qua gateway' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'web', label: 'Request web bình thường' },
        { value: 'bff', label: 'App mobile: BFF gộp 3 service' },
        { value: 'slow', label: 'Một pod treo: timeout + retry' },
        { value: 'reject', label: 'Bị chặn ở cửa: token giả, 429' },
      ],
    },
  ],
  defaults: { scenario: 'web' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Request / service' },
    { tone: 'dns', label: 'Gateway, BFF, request id, canary' },
    { tone: 'kernel', label: 'JWT / header danh tính' },
    { tone: 'net', label: 'TLS' },
    { tone: 'hw', label: 'Redis (rate limit), DB' },
    { tone: 'ok', label: 'Thành công / được bảo vệ' },
    { tone: 'danger', label: 'Lỗi, timeout, bị chặn' },
  ],
};

export default lesson;
