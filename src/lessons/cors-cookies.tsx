import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Packet, Pill, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Cfg = 'none' | 'star' | 'allow' | 'reflect';

interface Seg {
  t: string;
  tone?: Tone;
  hl?: boolean;
}
interface Panel {
  title: string;
  tone: Tone;
  rows: Seg[][];
}
interface Line {
  text: string;
  tone: Tone;
}
interface S {
  client: 'browser' | 'curl';
  active: string[];
  js: Line;
  jar: Line;
  pcache: Line;
  mw: Line;
  handler: Line;
  pkt: { key: string; at: number; layers: PacketLayer[]; caption: string } | null;
  left: Panel | null;
  right: Panel | null;
  pills: { k: string; text: string; tone: Tone; solid?: boolean }[];
}

const APP = 'https://app.shop.vn';
const EVIL = 'https://evil.com';
const SID = 'sid=9f2c41ab';

const CFG_LABEL: Record<Cfg, string> = {
  none: 'CORS: không cấu hình',
  star: 'CORS: cors() mặc định → *',
  allow: 'CORS: allowlist [https://app.shop.vn]',
  reflect: 'CORS: phản chiếu mọi Origin',
};

/* ---------------- Code ---------------- */

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'main.go',
    source: `// main.go: net/http, middleware CORS viết tay. ❌ = cấu hình sai
var allowed = map[string]bool{"https://app.shop.vn": true} «allow»

func cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		w.Header().Add("Vary", "Origin") // response khác nhau theo Origin «vary»
		// ❌ w.Header().Set("Access-Control-Allow-Origin", "*") «star»
		// ❌ w.Header().Set("Access-Control-Allow-Origin", origin) // ai cũng được «reflect»
		if allowed[origin] { // so khớp CHÍNH XÁC, đừng dùng HasSuffix «check»
			w.Header().Set("Access-Control-Allow-Origin", origin) «acao»
			w.Header().Set("Access-Control-Allow-Credentials", "true") «acao»
		}
		if r.Method == http.MethodOptions && r.Header.Get("Access-Control-Request-Method") != "" { «preflight»
			w.Header().Set("Access-Control-Allow-Methods", "GET, PUT") «preflight»
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type") «preflight»
			w.Header().Set("Access-Control-Max-Age", "600") «preflight»
			w.WriteHeader(http.StatusNoContent) // không gọi handler thật «preflight»
			return «preflight»
		}
		next.ServeHTTP(w, r)
	})
}

func login(w http.ResponseWriter, r *http.Request) {
	sid := sessions.Create(r.Context(), userID(r))
	http.SetCookie(w, &http.Cookie{Name: "sid", Value: sid, Path: "/", HttpOnly: true, «cookie»
		Secure: true, SameSite: http.SameSiteLaxMode}) // cần cross-site: SameSiteNoneMode «cookie»
}

mux.HandleFunc("PUT /orders/{id}", func(w http.ResponseWriter, r *http.Request) { «handler»
	user, ok := sessions.FromCookie(r) // đọc cookie sid «auth»
	if !ok { http.Error(w, "unauthorized", http.StatusUnauthorized); return } «auth»
	json.NewEncoder(w).Encode(updateAddress(r.Context(), user.ID, r.PathValue("id"), r.Body)) «handler»
})
http.ListenAndServe(":8080", cors(mux))
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: Express + cors + express-session. ❌ = cấu hình sai
import express from "express";
import cors from "cors";
import session from "express-session";
const app = express();
const ALLOWED = ["https://app.shop.vn"]; «allow»

// ❌ app.use(cors());   → Access-Control-Allow-Origin: * «star»
// ❌ app.use(cors({ origin: true, credentials: true })); // phản chiếu mọi Origin «reflect»
app.use(cors({
  origin: ALLOWED,      // khớp chính xác → ACAO = đúng Origin đó, tự thêm Vary: Origin «check,acao,vary»
  credentials: true,    // Access-Control-Allow-Credentials: true «acao»
  methods: ["GET", "PUT"],           // preflight OPTIONS → 204 kèm các header này «preflight»
  allowedHeaders: ["Content-Type"], «preflight»
  maxAge: 600, «preflight»
}));
app.use(session({
  name: "sid", secret: process.env.SESSION_SECRET!, resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, secure: true, sameSite: "lax" }, // cross-site: "none" «cookie»
}));

app.put("/orders/:id", express.json(), async (req, res) => { «handler»
  const userId = req.session.userId;           // có nhờ cookie sid «auth»
  if (!userId) return res.status(401).json({ error: "unauthorized" }); «auth»
  res.json(await updateAddress(userId, req.params.id, req.body.address)); «handler»
});
`,
  },
  java: {
    file: 'WebConfig.java',
    source: `// WebConfig.java + OrderController.java: Spring Boot MVC. ❌ = cấu hình sai
@Configuration
class WebConfig implements WebMvcConfigurer {
  @Override public void addCorsMappings(CorsRegistry reg) {
    reg.addMapping("/**")                  // DefaultCorsProcessor tự thêm Vary: Origin «vary»
       .allowedOrigins("https://app.shop.vn") // so khớp chính xác «allow,check»
       // ❌ .allowedOrigins("*") + allowCredentials(true) → Spring ném IllegalArgumentException «star»
       // ❌ .allowedOriginPatterns("*")       // phản chiếu mọi Origin «reflect»
       .allowCredentials(true)             // ACAO = đúng Origin + Allow-Credentials «acao»
       .allowedMethods("GET", "PUT") «preflight»
       .allowedHeaders("Content-Type") «preflight»
       .maxAge(600);                       // preflight được cache 10 phút «preflight»
  }
}
// application.yml (có Spring Security thì thêm http.cors(withDefaults()))
// server.servlet.session.cookie: { name: sid, http-only: true, secure: true, same-site: lax } «cookie»

@RestController
class OrderController {
  @PutMapping("/orders/{id}") «handler»
  Order update(@PathVariable long id, @RequestBody AddressReq req, «handler»
               @SessionAttribute(name = "userId", required = false) Long userId) { // nhờ cookie sid «auth»
    if (userId == null) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED); «auth»
    return orders.updateAddress(userId, id, req.address()); «handler»
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: ASP.NET Core minimal API. ❌ = cấu hình sai
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddCors(o => o.AddPolicy("web", p => p
    .WithOrigins("https://app.shop.vn")       // so khớp chính xác «allow,check»
    // ❌ .AllowAnyOrigin().AllowCredentials() → InvalidOperationException khi dựng policy «star»
    // ❌ .SetIsOriginAllowed(_ => true)        // phản chiếu mọi Origin «reflect»
    .AllowCredentials()                        // ACAO = đúng Origin + Allow-Credentials «acao»
    .WithMethods("GET", "PUT").WithHeaders("Content-Type") «preflight»
    .SetPreflightMaxAge(TimeSpan.FromMinutes(10)))); «preflight»
builder.Services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme).AddCookie(o => {
    o.Cookie.Name = "sid"; o.Cookie.HttpOnly = true; «cookie»
    o.Cookie.SecurePolicy = CookieSecurePolicy.Always; o.Cookie.SameSite = SameSiteMode.Lax; «cookie»
});
var app = builder.Build();
app.UseCors("web");                            // tự thêm Vary: Origin, trả 204 cho preflight «vary»
app.UseAuthentication();

app.MapPut("/orders/{id:long}", async (long id, AddressReq req, ClaimsPrincipal user, OrderRepo orders) => { «handler»
    if (user.Identity?.IsAuthenticated != true) return Results.Unauthorized(); // nhờ cookie sid «auth»
    return Results.Ok(await orders.UpdateAddress(user.Id(), id, req.Address)); «handler»
});
app.Run();
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: axum + tower-http CorsLayer + tower-sessions. ❌ = cấu hình sai
let cors = CorsLayer::new()
    .allow_origin([HeaderValue::from_static("https://app.shop.vn")]) // khớp chính xác «allow,check»
    // ❌ .allow_origin(Any).allow_credentials(true) → tower-http panic khi dựng layer «star»
    // ❌ .allow_origin(AllowOrigin::mirror_request()) // phản chiếu mọi Origin «reflect»
    .allow_credentials(true)                // ACAO = đúng Origin + Allow-Credentials «acao»
    .allow_methods([Method::GET, Method::PUT]) «preflight»
    .allow_headers([CONTENT_TYPE]) «preflight»
    .max_age(Duration::from_secs(600));     // Vary: origin, access-control-request-* có sẵn «preflight,vary»
let sessions = SessionManagerLayer::new(store)
    .with_name("sid").with_http_only(true).with_secure(true) «cookie»
    .with_same_site(SameSite::Lax);         // cross-site: SameSite::None «cookie»
let app = Router::new()
    .route("/orders/{id}", put(update_order)) «handler»
    .layer(sessions)
    .layer(cors);

async fn update_order(session: Session, Path(id): Path<i64>, Json(req): Json<AddressReq>) «handler»
    -> Result<Json<Order>, StatusCode> {
    let user_id: i64 = session.get("user_id").await.ok().flatten() «auth»
        .ok_or(StatusCode::UNAUTHORIZED)?; // không có cookie sid hợp lệ → 401 «auth»
    Ok(Json(update_address(user_id, id, &req.address).await?)) «handler»
}
`,
  },
};

const BROWSER_TXT = `// app.shop.vn: code frontend (chạy trong trình duyệt)
// PUT JSON có cookie → cần preflight
const res = await fetch("https://api.shop.vn/orders/7", {
  method: "PUT",
  credentials: "include",   // mặc định "same-origin": KHÔNG gửi cookie sang origin khác
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ address: "12 Lê Lợi, Q1" }),
});
const order = await res.json(); // CORS hỏng → fetch ném TypeError, không có res
// GET đơn giản: không preflight, nhưng vẫn cần CORS để ĐỌC response
await fetch("https://api.shop.vn/orders/7", { credentials: "include" });
document.cookie;          // → "" : sid là HttpOnly và thuộc api.shop.vn

# Trình duyệt tự gửi preflight (JS không điều khiển được)
OPTIONS /orders/7 HTTP/1.1
Host: api.shop.vn
Origin: https://app.shop.vn
Access-Control-Request-Method: PUT
Access-Control-Request-Headers: content-type

# Server cho phép
HTTP/1.1 204 No Content
Access-Control-Allow-Origin: https://app.shop.vn
Access-Control-Allow-Credentials: true
Access-Control-Allow-Methods: GET, PUT
Access-Control-Allow-Headers: Content-Type
Access-Control-Max-Age: 600
Vary: Origin

# Console Chrome khi bị chặn
Access to fetch at 'https://api.shop.vn/orders/7' from origin 'https://app.shop.vn'
has been blocked by CORS policy: No 'Access-Control-Allow-Origin' header is present
on the requested resource.

# Tự kiểm tra bằng curl (curl không thi hành CORS)
curl -i -X OPTIONS https://api.shop.vn/orders/7 -H 'Origin: https://evil.com' \\
     -H 'Access-Control-Request-Method: PUT'
`;

const SRC: Record<string, string> = { 'browser.txt': BROWSER_TXT };
function at(file: string, ...needles: string[]): string {
  const lines = SRC[file].split('\n');
  const nums = needles.map((n) => {
    const i = lines.findIndex((l) => l.includes(n));
    if (i < 0) throw new Error(`không thấy "${n}" trong ${file}`);
    return i + 1;
  });
  return `${file}:${nums.join(',')}`;
}
function range(file: string, a: string, b: string): string {
  const lines = SRC[file].split('\n');
  const i = lines.findIndex((l) => l.includes(a));
  const j = lines.findIndex((l, k) => k >= i && l.includes(b));
  if (i < 0 || j < 0) throw new Error(`không thấy "${a}".."${b}" trong ${file}`);
  return `${file}:${i + 1}-${j + 1}`;
}

/* ---------------- Tiện ích dựng bảng ---------------- */

const g = (t: string, tone?: Tone, hl?: boolean): Seg => ({ t, tone, hl });
const row = (...segs: (Seg | string)[]): Seg[] => segs.map((x) => (typeof x === 'string' ? { t: x } : x));
const panel = (title: string, tone: Tone, rows: (Seg[] | string)[]): Panel => ({
  title,
  tone,
  rows: rows.map((r) => (typeof r === 'string' ? [{ t: r }] : r)),
});
const L = (text: string, tone: Tone = 'muted'): Line => ({ text, tone });

/* ---------------- Logic CORS (đúng như trình duyệt) ---------------- */

interface Resp {
  status: string;
  headers: string[];
  acao: string | null;
  acac: boolean;
}

function serverResp(cfg: Cfg, origin: string, preflight: boolean, status: string): Resp {
  const h: string[] = [];
  let acao: string | null = null;
  let acac = false;
  if (cfg === 'none') {
    return preflight
      ? { status: '405 Method Not Allowed', headers: ['Allow: PUT'], acao: null, acac: false }
      : { status, headers: ['Content-Type: application/json'], acao: null, acac: false };
  }
  if (cfg === 'star') acao = '*';
  if (cfg === 'allow' && origin === APP) acao = origin;
  if (cfg === 'reflect') acao = origin;
  if (cfg === 'allow' || cfg === 'reflect') acac = acao !== null;
  if (acao) h.push(`Access-Control-Allow-Origin: ${acao}`);
  if (acac) h.push('Access-Control-Allow-Credentials: true');
  if (preflight) {
    h.push(cfg === 'star' ? 'Access-Control-Allow-Methods: GET,HEAD,PUT,PATCH,POST,DELETE' : 'Access-Control-Allow-Methods: GET, PUT');
    h.push(cfg === 'star' ? 'Access-Control-Allow-Headers: content-type' : 'Access-Control-Allow-Headers: Content-Type');
    if (cfg !== 'star') h.push('Access-Control-Max-Age: 600');
  } else h.push('Content-Type: application/json');
  if (cfg !== 'star') h.push('Vary: Origin');
  return { status: preflight ? '204 No Content' : status, headers: h, acao, acac };
}

/** Lý do trình duyệt từ chối (null = cho qua). Request luôn ở chế độ credentials: 'include'. */
function corsFail(r: Resp, origin: string): string | null {
  if (!r.acao) return "No 'Access-Control-Allow-Origin' header is present on the requested resource.";
  if (r.acao === '*')
    return "The value of the 'Access-Control-Allow-Origin' header in the response must not be the wildcard '*' when the request's credentials mode is 'include'.";
  if (r.acao !== origin) return `The 'Access-Control-Allow-Origin' header has a value '${r.acao}' that is not equal to the supplied origin.`;
  if (!r.acac) return "The value of the 'Access-Control-Allow-Credentials' header in the response is '' which must be 'true' when the request's credentials mode is 'include'.";
  return null;
}

function respRows(r: Resp, body?: string, bodyTone?: Tone): Seg[][] {
  const out: Seg[][] = [row(g(`HTTP/1.1 ${r.status}`, r.status.startsWith('2') ? 'ok' : 'danger'))];
  for (const h of r.headers) {
    const isCors = h.startsWith('Access-Control') || h.startsWith('Vary');
    out.push(row(g(h, isCors ? 'dns' : undefined, isCors && h.startsWith('Access-Control-Allow-Origin'))));
  }
  if (!r.headers.some((h) => h.startsWith('Access-Control'))) out.push(row(g('(không có header Access-Control-* nào)', 'danger')));
  if (body) {
    out.push(row(''));
    out.push(row(g(body, bodyTone)));
  }
  return out;
}

/* ---------------- Kịch bản ---------------- */

function opt<T extends string>(v: unknown, all: readonly T[], d: T): T {
  return (all as readonly string[]).includes(String(v)) ? (String(v) as T) : d;
}

function build(inputs: Record<string, unknown>) {
  const cfg = opt(inputs.cors, ['none', 'star', 'allow', 'reflect'] as const, 'allow');
  const req = opt(inputs.req, ['get', 'put'] as const, 'put');
  const caller = opt(inputs.caller, ['app', 'evil'] as const, 'app');
  const ss = opt(inputs.samesite, ['lax', 'none'] as const, 'lax');

  const evil = caller === 'evil';
  const origin = evil ? EVIL : APP;
  const host = evil ? 'evil.com' : 'app.shop.vn';
  const ssLabel = ss === 'lax' ? 'SameSite=Lax' : 'SameSite=None';
  const cookieAttrs = `${SID}; HttpOnly; Secure; ${ssLabel}`;
  const sameSite = !evil; // app.shop.vn và api.shop.vn cùng site shop.vn
  const cookieSent = sameSite || ss === 'none';
  const isPut = req === 'put';
  const method = isPut ? 'PUT' : 'GET';
  const newAddr = evil ? '99 Hẻm Lạ, Q7' : '12 Lê Lợi, Q1';
  const okBody = isPut
    ? `{"id":7,"phone":"0903 412 118","address":"${newAddr}"}`
    : '{"id":7,"total":350000,"phone":"0903 412 118","address":"12 Lê Lợi, Q1"}';
  const status = cookieSent ? '200 OK' : '401 Unauthorized';
  const body = cookieSent ? okBody : '{"error":"unauthorized"}';

  const pre = isPut ? serverResp(cfg, origin, true, '') : null;
  const preFail = pre ? corsFail(pre, origin) : null;
  const sent = !isPut || !preFail; // request thật có rời trình duyệt không
  const actual = serverResp(cfg, origin, false, status);
  const actFail = corsFail(actual, origin);
  const jsReads = sent && !actFail;
  const leak = evil && jsReads && cookieSent;

  const pillPre = (text: string, tone: Tone, solid?: boolean) => ({ k: 'pre', text, tone, solid });
  const r = recorder<S>({
    client: 'browser',
    active: [],
    js: L('JS: chưa chạy'),
    jar: L('(trống: chưa đăng nhập)'),
    pcache: L('preflight cache: (trống)'),
    mw: L(CFG_LABEL[cfg], cfg === 'allow' ? 'ok' : cfg === 'reflect' ? 'danger' : 'muted'),
    handler: L('handler: chưa chạy'),
    pkt: null,
    left: null,
    right: null,
    pills: [
      pillPre(isPut ? 'preflight: chưa' : 'preflight: không cần', 'muted'),
      { k: 'cookie', text: 'cookie: chưa gửi', tone: 'muted' },
      { k: 'handler', text: 'handler: chưa chạy', tone: 'muted' },
      { k: 'read', text: 'JS đọc response: —', tone: 'muted' },
    ],
  });
  const setPill = (s: S, k: string, text: string, tone: Tone, solid?: boolean) => {
    const p = s.pills.find((x) => x.k === k);
    if (p) Object.assign(p, { text, tone, solid });
  };

  /* ---- 0. Bài toán ---- */
  r.step(
    {
      title: evil ? 'Bài toán: một trang lạ gọi API của shop' : 'Bài toán: frontend và API ở hai tên miền',
      note: (
        <>
          <p>
            Frontend của shop chạy ở <code>https://app.shop.vn</code>, API ở <code>https://api.shop.vn</code>, phiên đăng nhập nằm trong cookie{' '}
            <code>sid</code>. {evil ? 'Lần này người gọi API không phải frontend thật mà là script trên https://evil.com.' : 'Frontend cần gọi API kèm cookie đó.'}
          </p>
          <p>
            Trình duyệt sẽ phải trả lời ba câu hỏi độc lập, mỗi câu do một cơ chế khác nhau quyết định. Theo dõi dải "Kết quả" ở dưới cùng: mỗi
            viên là một câu hỏi.
          </p>
        </>
      ),
      code: at('browser.txt', 'const res = await fetch'),
      log: log.app(`cấu hình: ${CFG_LABEL[cfg]}; ${method}; trang ${host}; cookie ${ssLabel}`),
    },
    (s) => {
      s.active = ['browser', 'server'];
      s.left = panel('Bối cảnh', 'app', [
        row('frontend: ', g(APP, 'app')),
        row('API:      ', g('https://api.shop.vn', 'app')),
        row('phiên:    cookie ', g('sid', 'net'), ' của api.shop.vn'),
        '',
        row('trang đang gọi: ', g(origin, evil ? 'danger' : 'app', true)),
        row('request:        ', g(isPut ? 'PUT /orders/7 (JSON)' : 'GET /orders/7', 'app')),
        row('server:         ', g(CFG_LABEL[cfg].replace('CORS: ', ''), cfg === 'allow' ? 'ok' : 'danger')),
      ]);
      s.right = panel('Ba câu hỏi, ba cơ chế', 'kernel', [
        row(g('1. ', 'dns'), 'Request có được rời trình duyệt?'),
        row('   → ', g('preflight', 'dns', true), ' (chỉ request không đơn giản)'),
        row(g('2. ', 'net'), 'Cookie sid có đi kèm?'),
        row('   → ', g('credentials + SameSite', 'net', true)),
        row(g('3. ', 'app'), 'JS có đọc được response?'),
        row('   → ', g('CORS header trên response', 'app', true)),
        '',
        row(g('Server chạy handler hay không là chuyện khác', 'muted')),
        row(g('với việc JS có đọc được kết quả hay không.', 'muted')),
      ]);
    },
  );

  /* ---- 1. Origin ---- */
  r.step(
    {
      title: evil ? 'Hai origin, hai site khác nhau' : 'Hai origin khác nhau, nhưng cùng một site',
      note: (
        <>
          <p>
            <b>Origin</b> = scheme + host + port. Chỉ cần lệch một trong ba là khác origin: <code>http://</code> với <code>https://</code>,{' '}
            <code>localhost:5173</code> với <code>localhost:8080</code>, hay <code>app.shop.vn</code> với <code>api.shop.vn</code>.
          </p>
          <p>
            Trang đang mở là <code>{origin}</code>, API ở <code>https://api.shop.vn</code>: khác host nên là <b>cross-origin</b>.{' '}
            {evil ? (
              <>
                Còn <b>site</b> (tên miền đăng ký được, eTLD+1) cũng khác: <code>evil.com</code> ≠ <code>shop.vn</code>. Đây là request{' '}
                <b>cross-site</b>, và cookie sẽ bị xét theo quy tắc SameSite.
              </>
            ) : (
              <>
                Nhưng <b>site</b> (eTLD+1) thì giống: cả hai đều thuộc <code>shop.vn</code>. Ghi nhớ cặp khái niệm này: CORS xét theo{' '}
                <b>origin</b>, còn SameSite của cookie xét theo <b>site</b>.
              </>
            )}
          </p>
        </>
      ),
      code: at('browser.txt', 'const res = await fetch'),
      log: log.app(`page origin=${origin}  api=https://api.shop.vn  → cross-origin, ${evil ? 'cross-site' : 'same-site'}`),
    },
    (s) => {
      s.active = ['browser', 'server'];
      s.js = L(`JS của ${host}: chưa chạy`);
      s.left = panel('So sánh origin', 'net', [
        row(g('          scheme  host           port', 'muted')),
        row('trang   ', g('https', 'ok'), '   ', g(host.padEnd(13), evil ? 'danger' : 'app', true), '  ', g('443', 'ok')),
        row('API     ', g('https', 'ok'), '   ', g('api.shop.vn  ', 'app', true), '  ', g('443', 'ok')),
        '',
        row('→ host khác ⇒ ', g('KHÁC origin', 'danger')),
        '',
        row(g('site = eTLD+1 (tên miền đăng ký)', 'muted')),
        row('trang: ', g(evil ? 'evil.com' : 'shop.vn', evil ? 'danger' : 'ok'), '   API: ', g('shop.vn', 'ok')),
        row('→ ', evil ? g('KHÁC site (cross-site)', 'danger') : g('CÙNG site (same-site)', 'ok')),
      ]);
      s.right = panel('Same-origin policy của trình duyệt', 'kernel', [
        row(g('✓ ', 'ok'), 'GỬI request sang origin khác: được'),
        row(g('  ', 'ok'), g('(form, <img>, <script>, fetch)', 'muted')),
        row(g('✗ ', 'danger'), 'JS ĐỌC response của origin khác:'),
        row('  không, trừ khi server cho phép', g(' = CORS', 'dns', true)),
        row(g('✗ ', 'danger'), 'JS đọc cookie/DOM của origin khác:'),
        row('  không bao giờ'),
        '',
        row(g('CORS là cách server NỚI LỎNG luật này', 'dns')),
        row(g('cho những origin nó tin, không phải để siết.', 'dns')),
      ]);
    },
  );

  /* ---- 2. Đăng nhập, Set-Cookie ---- */
  r.step(
    {
      title: 'Lúc đăng nhập: server đặt cookie sid',
      note: (
        <>
          <p>
            Trước đó An đã đăng nhập trên <code>app.shop.vn</code>. Response của <code>POST /login</code> từ <code>api.shop.vn</code> có dòng{' '}
            <code>Set-Cookie</code>. Trình duyệt lưu cookie vào "hũ" của <b>api.shop.vn</b>: không ghi <code>Domain</code> nên đây là cookie{' '}
            <i>host-only</i>, chỉ gửi lại cho đúng host đó.
          </p>
          <p>
            Ba cờ quan trọng: <code>HttpOnly</code> (JS không đọc được), <code>Secure</code> (chỉ đi qua HTTPS), <code>{ssLabel}</code>{' '}
            {ss === 'lax'
              ? '(không gửi kèm request cross-site, trừ khi người dùng bấm link điều hướng GET cấp cao nhất).'
              : '(gửi kèm cả request cross-site; trình duyệt bắt buộc phải có Secure, thiếu là cookie bị từ chối).'}
          </p>
        </>
      ),
      code: 'server:@cookie',
      log: [log.net('POST /login → 200'), log.os(`Set-Cookie: ${cookieAttrs}; Path=/`)],
    },
    (s) => {
      s.active = ['server', 'browser'];
      s.pkt = { key: 'login', at: 0.25, layers: [{ text: '200 OK', tone: 'ok' }, { text: 'Set-Cookie: sid', tone: 'net' }], caption: 'POST /login trả về' };
      s.jar = L(cookieAttrs, 'net');
      s.left = panel('Response của POST /login', 'app', [
        row(g('HTTP/1.1 200 OK', 'ok')),
        row('Set-Cookie: ', g(SID, 'net', true), '; Path=/;'),
        row('  ', g('HttpOnly', 'kernel'), '; ', g('Secure', 'kernel'), '; ', g(ssLabel, 'dns', true)),
        row('Content-Type: application/json'),
        '',
        row('{"user":"an","role":"customer"}'),
      ]);
      s.right = panel('Ý nghĩa từng cờ của cookie', 'net', [
        row(g('HttpOnly ', 'kernel'), ' document.cookie không thấy'),
        row(g('         ', 'kernel'), ' → XSS không trộm được cookie'),
        row(g('Secure   ', 'kernel'), ' chỉ gửi qua HTTPS'),
        row(g('(no Domain)', 'kernel'), ' chỉ gửi cho api.shop.vn'),
        row(g('Path=/   ', 'kernel'), ' mọi đường dẫn'),
        ss === 'lax'
          ? row(g('Lax      ', 'dns'), ' bỏ qua request cross-site')
          : row(g('None     ', 'danger'), ' gửi kèm MỌI request, kể cả'),
        ss === 'lax' ? row(g('         ', 'dns'), ' (trừ bấm link GET)') : row(g('         ', 'danger'), ' từ trang của site khác'),
        '',
        row(g('Chrome/Edge: cookie không ghi SameSite', 'muted')),
        row(g('được coi là Lax. Luôn ghi rõ.', 'muted')),
      ]);
    },
  );

  /* ---- 3. document.cookie ---- */
  r.step(
    {
      title: 'JS thử đọc document.cookie',
      note: (
        <>
          <p>
            Script trên trang <code>{host}</code> gọi <code>document.cookie</code> và nhận chuỗi rỗng. Hai lý do chồng lên nhau: cookie{' '}
            <code>sid</code> thuộc host <code>api.shop.vn</code> chứ không thuộc trang này, và nó có cờ <code>HttpOnly</code> nên kể cả script
            chạy trên chính api.shop.vn cũng không thấy.
          </p>
          <p>
            Vậy làm sao frontend "dùng" được phiên đăng nhập? Nó không cần đọc. Nó chỉ cần nhờ trình duyệt <b>tự đính kèm</b> cookie khi gọi
            API. Việc đính kèm hay không phụ thuộc vào <code>credentials</code> của fetch và luật SameSite.
          </p>
        </>
      ),
      code: at('browser.txt', 'document.cookie;'),
      log: log.app('document.cookie → ""'),
    },
    (s) => {
      s.pkt = null;
      s.active = ['browser'];
      s.js = L('JS: document.cookie → ""', 'app');
      s.right = panel('Ai thấy cookie sid?', 'net', [
        row('JS trang ', g(host, evil ? 'danger' : 'app'), '      ', g('✗ không', 'danger')),
        row('JS trên api.shop.vn       ', g('✗ HttpOnly', 'danger')),
        row('Trình duyệt (gửi kèm)     ', g('✓ khi đủ luật', 'ok')),
        row('Server api.shop.vn        ', g('✓ header Cookie', 'ok')),
        '',
        row(g('HttpOnly không chặn được XSS gọi API', 'muted')),
        row(g('thay người dùng, chỉ chặn việc TRỘM cookie.', 'muted')),
      ]);
    },
  );

  /* ---- 4. Mở trang / gọi fetch ---- */
  r.step(
    {
      title: evil ? 'An mở evil.com ở tab khác' : `Frontend gọi ${method} /orders/7`,
      note: evil ? (
        <>
          <p>
            An vẫn đang đăng nhập shop (cookie <code>sid</code> còn trong trình duyệt) rồi bấm một quảng cáo, mở <code>evil.com</code>. Script
            trên trang đó gọi <b>đúng</b> fetch như frontend thật: <code>{method} https://api.shop.vn/orders/7</code> với{' '}
            <code>credentials: 'include'</code>.
          </p>
          <p>
            Câu hỏi của bài: request này có mang cookie của An không, server có chạy không, và evil.com có <b>đọc</b> được dữ liệu đơn hàng
            không? Ba câu hỏi, ba cơ chế khác nhau.
          </p>
        </>
      ) : (
        <>
          <p>
            {isPut ? (
              <>
                An sửa địa chỉ giao hàng. Frontend gọi <code>PUT /orders/7</code> với body JSON.
              </>
            ) : (
              <>Frontend tải chi tiết đơn 7 bằng một GET thường.</>
            )}{' '}
            Chú ý <code>credentials: 'include'</code>: giá trị mặc định là <code>'same-origin'</code>, tức là gọi sang origin khác thì{' '}
            <b>không</b> gửi cookie và cũng bỏ qua <code>Set-Cookie</code> trả về. Quên dòng này là lỗi "đăng nhập rồi mà API vẫn 401" kinh
            điển (axios: <code>withCredentials: true</code>).
          </p>
        </>
      ),
      code: isPut ? range('browser.txt', 'const res = await fetch', '});') : at('browser.txt', 'await fetch("https://api.shop.vn/orders/7", { credentials'),
      log: log.app(`fetch("${method} https://api.shop.vn/orders/7", { credentials: "include" })`),
    },
    (s) => {
      s.active = ['browser'];
      s.js = L(`JS: fetch ${method} /orders/7 …`, 'app');
      s.left = panel(`Code JS trên ${host}`, evil ? 'danger' : 'app', [
        row('fetch(', g('"https://api.shop.vn/orders/7"', 'app'), ', {'),
        isPut ? row('  method: ', g('"PUT"', 'dns', true), ',') : row(g('  // method mặc định: GET', 'muted')),
        row('  credentials: ', g('"include"', 'net', true), ','),
        ...(isPut
          ? [row('  headers: { ', g('"Content-Type": "application/json"', 'dns', true), ' },'), row(`  body: '{"address":"${newAddr}"}'`)]
          : []),
        row('})'),
        '',
        row(g('Trình duyệt TỰ thêm (JS không sửa được):', 'muted')),
        row('Origin: ', g(origin, evil ? 'danger' : 'app', true)),
      ]);
      s.right = panel('credentials của fetch', 'net', [
        row(g('"omit"        ', 'muted'), ' không bao giờ gửi cookie'),
        row(g('"same-origin" ', 'muted'), ' chỉ cùng origin (mặc định)'),
        row(g('"include"     ', 'net', true), ' gửi cả cross-origin'),
        '',
        row('include ⇒ server phải trả thêm'),
        row(g('  Access-Control-Allow-Credentials: true', 'dns')),
        row('  và Allow-Origin ', g('đúng origin', 'dns'), ', không được ', g('*', 'danger')),
      ]);
    },
  );

  /* ---- 5. SameSite: cookie có đi theo không? ---- */
  r.step(
    {
      title: cookieSent ? 'Cookie sid sẽ được đính kèm' : 'SameSite=Lax: cookie sid bị giữ lại',
      note: (
        <>
          <p>
            Trình duyệt xét cookie <code>sid</code> trước khi gửi: host đích là api.shop.vn (khớp), HTTPS (khớp <code>Secure</code>), fetch có{' '}
            <code>credentials: 'include'</code>. Còn lại là SameSite: request này đi từ trang <code>{host}</code>, tức là{' '}
            <b>{sameSite ? 'same-site' : 'cross-site'}</b>.
          </p>
          <p>
            {sameSite ? (
              <>
                Cùng site <code>shop.vn</code> nên SameSite không cản gì, Lax hay None đều gửi. Đây là lý do đặt frontend và API chung một tên
                miền gốc rất tiện: cookie Lax vẫn dùng được, chỉ cần cấu hình CORS.
              </>
            ) : ss === 'lax' ? (
              <>
                Cross-site và cookie là <code>Lax</code>: fetch từ trang khác không phải "bấm link điều hướng", nên cookie <b>không</b> đi theo.
                Lax chặn được phần lớn tấn công kiểu CSRF mà không cần làm gì thêm.
              </>
            ) : (
              <>
                Cross-site nhưng cookie là <code>None</code>: trình duyệt vẫn gửi (trên Chrome mặc định; Safari chặn cookie bên thứ ba, Firefox
                tách riêng theo trang). Mọi trang trên Internet đều có thể gửi request mang phiên đăng nhập của An.
              </>
            )}
          </p>
        </>
      ),
      code: 'server:@cookie',
      log: cookieSent ? log.os(`cookie ${SID}: gửi kèm (${sameSite ? 'same-site' : 'SameSite=None'})`) : log.os(`cookie ${SID}: bỏ (cross-site, SameSite=Lax)`),
    },
    (s) => {
      s.jar = L(cookieAttrs, cookieSent ? (evil ? 'danger' : 'net') : 'muted');
      setPill(s, 'cookie', cookieSent ? 'cookie: sẽ gửi' : 'cookie: không gửi', cookieSent ? (evil ? 'danger' : 'net') : 'ok');
      s.right = panel('Cookie có đi kèm không?', 'net', [
        row(g('                    same-site  cross-site', 'muted')),
        row('SameSite=Strict     ', g('gửi', 'ok'), '       ', g('không', 'danger')),
        row('SameSite=Lax        ', g('gửi', 'ok'), '       ', g('chỉ bấm link', 'danger')),
        row('SameSite=None;Secure', g('gửi', 'ok'), '       ', g('gửi', 'ok')),
        '',
        row('Request này: ', g(sameSite ? 'same-site' : 'cross-site', sameSite ? 'ok' : 'danger', true), ', cookie ', g(ssLabel, 'dns', true)),
        row('→ ', cookieSent ? g('Cookie: sid=9f2c41ab đi kèm', evil ? 'danger' : 'ok', true) : g('không có header Cookie', 'ok', true)),
      ]);
    },
  );

  /* ---- 6. Phân loại ---- */
  r.step(
    {
      title: isPut ? 'PUT + JSON: phải hỏi trước (preflight)' : 'GET thường: request "đơn giản", gửi luôn',
      note: (
        <>
          <p>
            Request <b>đơn giản</b> là thứ một form HTML đã gửi được từ thập niên 1990: method GET/HEAD/POST, chỉ các header "an toàn",{' '}
            <code>Content-Type</code> chỉ là <code>text/plain</code>, <code>multipart/form-data</code> hoặc{' '}
            <code>application/x-www-form-urlencoded</code>. Vì form gửi được từ lâu, CORS không thêm rủi ro gì khi cho chúng đi luôn.
          </p>
          <p>
            {isPut ? (
              <>
                <code>PUT</code> và <code>Content-Type: application/json</code> thì form không gửi được. Server cũ có thể chưa từng nghĩ tới
                việc trang khác gửi PUT tới nó, nên trình duyệt phải <b>hỏi trước</b> bằng một request <code>OPTIONS</code>. Server không đồng ý
                thì PUT không bao giờ rời trình duyệt.
              </>
            ) : (
              <>
                GET này đơn giản nên đi <b>ngay</b>, không hỏi. CORS chỉ được kiểm <b>sau</b> khi response về: quyết định JS có được đọc
                hay không. Nghĩa là server đã chạy handler xong trước khi trình duyệt kịp nói "không".
              </>
            )}
          </p>
        </>
      ),
      code: isPut ? at('browser.txt', 'method: "PUT"', '"Content-Type": "application/json"') : at('browser.txt', 'GET đơn giản'),
      log: log.os(isPut ? 'CORS: PUT + application/json → cần preflight' : 'CORS: simple request → gửi ngay'),
    },
    (s) => {
      setPill(s, 'pre', isPut ? 'preflight: cần' : 'preflight: không cần', isPut ? 'dns' : 'muted');
      s.right = panel('Có cần preflight không?', 'dns', [
        row('method ', g(method, 'dns', true), ' ∈ {GET, HEAD, POST}?   ', isPut ? g('✗', 'danger') : g('✓', 'ok')),
        isPut
          ? row('Content-Type ', g('application/json', 'dns', true), '?   ', g('✗', 'danger'))
          : row('không có header tự đặt?            ', g('✓', 'ok')),
        isPut ? row(g('  (chỉ cho: text/plain, multipart/form-data,', 'muted')) : row(''),
        isPut ? row(g('   application/x-www-form-urlencoded)', 'muted')) : row(''),
        '',
        isPut ? row('→ ', g('gửi OPTIONS hỏi trước', 'dns', true)) : row('→ ', g('gửi luôn, kiểm CORS khi response về', 'dns', true)),
        '',
        row(g('Header như Authorization, X-Request-Id cũng', 'muted')),
        row(g('làm request phải preflight.', 'muted')),
      ]);
    },
  );

  if (isPut && pre) {
    /* ---- Preflight ---- */
    r.step(
      {
        title: 'Trình duyệt gửi OPTIONS (không có cookie)',
        note: (
          <>
            <p>
              Trình duyệt tự soạn preflight: <code>Origin</code> cho biết ai hỏi, <code>Access-Control-Request-Method</code> và{' '}
              <code>-Headers</code> cho biết request thật sẽ dùng gì. JS không viết được request này và không thấy nó (chỉ thấy trong tab
              Network của DevTools).
            </p>
            <p>
              Preflight <b>không bao giờ</b> mang cookie hay Authorization. Vì vậy server phải trả lời OPTIONS <b>trước</b> lớp xác thực: middleware
              đòi đăng nhập chặn OPTIONS bằng 401 là lỗi rất hay gặp.
            </p>
          </>
        ),
        code: range('browser.txt', 'OPTIONS /orders/7', 'Access-Control-Request-Headers'),
        log: log.net(`→ OPTIONS /orders/7  Origin: ${origin}  ACR-Method: PUT`),
      },
      (s) => {
        s.active = ['browser', 'server'];
        s.js = L('JS: đang chờ (await fetch)', 'app');
        s.pkt = { key: 'pre', at: 0.75, layers: [{ text: 'OPTIONS', tone: 'dns' }, { text: '/orders/7', tone: 'app' }], caption: 'preflight, không cookie' };
        setPill(s, 'pre', 'preflight: đang hỏi', 'dns');
        s.left = panel('Preflight trình duyệt gửi', 'dns', [
          row(g('OPTIONS', 'dns', true), ' /orders/7 HTTP/1.1'),
          row('Host: api.shop.vn'),
          row('Origin: ', g(origin, evil ? 'danger' : 'app', true)),
          row(g('Access-Control-Request-Method: PUT', 'dns')),
          row(g('Access-Control-Request-Headers: content-type', 'dns')),
          '',
          row(g('(không có Cookie, không có body)', 'muted')),
        ]);
      },
    );

    const preOk = !preFail;
    r.step(
      {
        title:
          cfg === 'none'
            ? 'Server không biết CORS: OPTIONS → 405'
            : cfg === 'star'
              ? 'Server trả Access-Control-Allow-Origin: *'
              : cfg === 'reflect'
                ? `Server chép lại Origin: ${origin}`
                : origin === APP
                  ? 'Origin có trong allowlist: cho phép'
                  : 'evil.com không có trong allowlist',
        note: (
          <>
            {cfg === 'none' && (
              <p>
                Không có middleware CORS nên OPTIONS rơi vào router. Route chỉ khai báo <code>PUT /orders/{'{id}'}</code>, nên Go 1.22 trả{' '}
                <code>405 Method Not Allowed</code> (Express tự trả 200 kèm header <code>Allow</code>). Status nào cũng vậy: response{' '}
                <b>không có</b> <code>Access-Control-Allow-Origin</code>.
              </p>
            )}
            {cfg === 'star' && (
              <p>
                <code>app.use(cors())</code> mặc định trả <code>Access-Control-Allow-Origin: *</code>: "ai đọc cũng được". Hợp lý cho API
                công khai không cần đăng nhập (tỷ giá, bản đồ). Nhưng request này có cookie, và chuẩn Fetch cấm <code>*</code> đi cùng
                credentials. Spring, ASP.NET Core, tower-http còn từ chối cấu hình này ngay khi khởi động; Express thì không.
              </p>
            )}
            {cfg === 'allow' && (
              <p>
                Middleware so <code>Origin</code> với danh sách cho phép bằng phép so <b>bằng chính xác</b>.{' '}
                {origin === APP ? (
                  <>
                    Khớp, nên nó trả lại đúng origin đó trong <code>Access-Control-Allow-Origin</code> (header này chỉ chứa được <b>một</b> origin
                    hoặc <code>*</code>, không phải danh sách), kèm <code>Allow-Credentials: true</code>, method, header và{' '}
                    <code>Max-Age: 600</code>.
                  </>
                ) : (
                  <>
                    <code>https://evil.com</code> không có trong danh sách nên server <b>không</b> thêm <code>Access-Control-Allow-Origin</code>.
                    Nó vẫn trả 204, nhưng thiếu header đó là đủ để trình duyệt từ chối.
                  </>
                )}
              </p>
            )}
            {cfg === 'reflect' && (
              <p>
                Cấu hình "cho nhanh": lấy <code>Origin</code> của request rồi chép nguyên vào <code>Access-Control-Allow-Origin</code>, kèm{' '}
                <code>Allow-Credentials: true</code>. Lỗi CORS biến mất ngay, nên kiểu này rất phổ biến (<code>origin: true</code>,{' '}
                <code>SetIsOriginAllowed(_ =&gt; true)</code>, <code>allowedOriginPatterns("*")</code>).{' '}
                {evil ? <b>Với evil.com, server vừa nói: "trang này được đọc dữ liệu của người dùng đang đăng nhập".</b> : 'Với app.shop.vn thì chạy đúng, và đó chính là cái bẫy: test không bao giờ thấy lỗi.'}
              </p>
            )}
            <p className="muted">Preflight dừng ở middleware: handler PUT chưa chạy dòng nào.</p>
          </>
        ),
        code: cfg === 'none' ? 'server:@handler' : cfg === 'star' ? 'server:@star' : cfg === 'reflect' ? 'server:@reflect' : 'server:@check,@acao,@preflight',
        log: preOk ? log.ok(`CORS mw: OPTIONS from ${origin} → 204`) : log.warn(`OPTIONS from ${origin} → ${pre.status}${pre.acao ? ` ACAO: ${pre.acao}` : ', không có ACAO'}`),
      },
      (s) => {
        s.active = ['server'];
        s.pkt = null;
        s.mw = L(
          cfg === 'none' ? 'router: OPTIONS? → 405' : cfg === 'star' ? 'cors(): ACAO = *' : cfg === 'reflect' ? `ACAO = ${origin} (chép lại)` : origin === APP ? 'allowlist: khớp ✓' : 'allowlist: không khớp ✗',
          cfg === 'reflect' ? 'danger' : preOk ? 'ok' : cfg === 'allow' ? 'ok' : 'danger',
        );
        s.right = panel('Server quyết định', cfg === 'reflect' ? 'danger' : 'app', [
          row('Origin nhận được: ', g(origin, evil ? 'danger' : 'app', true)),
          '',
          ...(cfg === 'none'
            ? [row('middleware CORS: ', g('không có', 'danger')), row('router: OPTIONS /orders/7 → ', g('405', 'danger'))]
            : cfg === 'star'
              ? [row('cors() mặc định: ', g('Allow-Origin: *', 'danger', true)), row('không có Allow-Credentials')]
              : cfg === 'reflect'
                ? [row('Allow-Origin = Origin: ', g(origin, 'danger', true)), row('Allow-Credentials: ', g('true', 'danger'))]
                : origin === APP
                  ? [row('allowed["https://app.shop.vn"] → ', g('true', 'ok', true)), row('→ thêm Allow-Origin + Allow-Credentials')]
                  : [row('allowed["https://evil.com"] → ', g('false', 'ok', true)), row('→ KHÔNG thêm Allow-Origin')]),
          '',
          row(g('handler PUT: chưa chạy', 'muted')),
        ]);
      },
    );

    r.step(
      {
        title: `Phản hồi preflight: ${pre.status}`,
        note: (
          <p>
            Response preflight đi về. Trình duyệt chỉ quan tâm các header <code>Access-Control-*</code>; body bị bỏ qua.{' '}
            {pre.headers.some((h) => h.startsWith('Vary')) ? (
              <>
                <code>Vary: Origin</code> báo cho cache trung gian (CDN, proxy) rằng response này khác nhau theo Origin, đừng dùng lại cho origin khác.
              </>
            ) : (
              'Đọc kỹ danh sách header bên trái: thứ trình duyệt cần nằm ở đó, hoặc không.'
            )}
          </p>
        ),
        code: preOk ? range('browser.txt', 'HTTP/1.1 204 No Content', 'Vary: Origin') : at('browser.txt', '# Server cho phép'),
        log: log.net(`← ${pre.status}  ${pre.headers.filter((h) => h.startsWith('Access-Control-Allow-O')).join(' ') || '(no ACAO)'}`),
      },
      (s) => {
        s.active = ['server', 'browser'];
        s.pkt = {
          key: 'pre-resp',
          at: 0.25,
          layers: [{ text: pre.status.split(' ')[0], tone: pre.status.startsWith('2') ? 'ok' : 'danger' }, { text: pre.acao ? `ACAO: ${pre.acao === '*' ? '*' : pre.acao.replace('https://', '')}` : 'no ACAO', tone: 'dns' }],
          caption: 'phản hồi preflight',
        };
        s.left = panel('Phản hồi preflight', pre.acao ? 'dns' : 'danger', respRows(pre));
      },
    );

    r.step(
      {
        title: preOk ? 'Trình duyệt chấm preflight: đạt' : 'Trình duyệt chấm preflight: trượt',
        note: (
          <>
            <p>
              Vì request có <code>credentials: 'include'</code>, trình duyệt đòi cả hai: <code>Access-Control-Allow-Origin</code> bằng{' '}
              <b>đúng</b> chuỗi <code>{origin}</code>, và <code>Access-Control-Allow-Credentials: true</code>. Sau đó mới xét PUT có trong{' '}
              <code>Allow-Methods</code>, <code>content-type</code> có trong <code>Allow-Headers</code> không.
            </p>
            {preOk ? (
              <p>
                Đạt cả bốn. Trình duyệt cho request thật đi tiếp{evil ? <b>, dù trang đang gọi là evil.com</b> : ''}.
              </p>
            ) : (
              <p>
                Trượt ở điều kiện đầu tiên bên phải. Request PUT thật sẽ <b>không bao giờ</b> được gửi.
              </p>
            )}
          </>
        ),
        code: preOk ? range('browser.txt', 'Access-Control-Allow-Origin: https://app.shop.vn', 'Access-Control-Allow-Headers: Content-Type') : range('browser.txt', "Access to fetch at", 'on the requested resource.'),
        log: preOk ? log.ok('preflight OK') : log.warn(`CORS: preflight bị từ chối`),
      },
      (s) => {
        s.active = ['browser'];
        s.pkt = null;
        setPill(s, 'pre', preOk ? 'preflight ✓' : 'preflight ✗', preOk ? (evil ? 'danger' : 'ok') : evil ? 'ok' : 'danger', true);
        const c1 = !!pre.acao;
        const c2 = pre.acao === origin;
        const c3 = pre.acac;
        const mk = (ok: boolean, text: string, skip: boolean) => row(skip ? g('· ', 'muted') : ok ? g('✓ ', 'ok') : g('✗ ', 'danger'), skip ? g(text, 'muted') : text);
        s.right = panel('Trình duyệt kiểm preflight', preOk ? 'ok' : 'danger', [
          mk(c1, 'có Access-Control-Allow-Origin', false),
          mk(c2, `ACAO == "${origin}" (không phải *)`, !c1),
          mk(c3, 'Access-Control-Allow-Credentials: true', !c2),
          mk(true, 'PUT ∈ Allow-Methods, content-type ∈ Allow-Headers', !c3),
          '',
          preOk ? row('→ ', g('cho PUT thật đi tiếp', evil ? 'danger' : 'ok', true)) : row('→ ', g('hủy. PUT không được gửi.', 'danger', true)),
          ...(preFail ? ['', row(g(preFail, 'danger'))] : []),
        ]);
      },
    );

    if (!preOk) {
      r.step(
        {
          title: 'JS chỉ nhận TypeError: Failed to fetch',
          note: (
            <>
              <p>
                <code>await fetch(...)</code> ném <code>TypeError: Failed to fetch</code>. JS <b>không</b> biết lý do, không thấy status, không thấy
                header: trình duyệt cố ý giấu để trang khác không dò được thông tin về server. Lý do thật chỉ có trong Console của DevTools.
              </p>
              <p>
                Phía server chỉ thấy một dòng <code>OPTIONS</code> trong access log, không có PUT nào. Nếu bạn đang tìm "vì sao handler không
                chạy", đó là dấu hiệu nhận ra lỗi CORS ở preflight.
              </p>
            </>
          ),
          code: at('browser.txt', 'const order = await res.json()'),
          log: [log.warn(`Console: Access to fetch … from origin '${origin}' has been blocked by CORS policy`), log.app('fetch → TypeError: Failed to fetch')],
        },
        (s) => {
          s.js = L('JS: TypeError: Failed to fetch', evil ? 'ok' : 'danger');
          s.handler = L('handler: không chạy (chỉ có OPTIONS)', 'muted');
          setPill(s, 'cookie', 'cookie: không gửi (PUT hủy)', 'muted');
          setPill(s, 'handler', 'handler: không chạy', evil ? 'ok' : 'muted', evil);
          setPill(s, 'read', 'JS đọc response ✗', evil ? 'ok' : 'danger', true);
          s.left = panel('Console (DevTools)', 'danger', [
            row(g(`Access to fetch at 'https://api.shop.vn/orders/7' from origin '${origin}' has been blocked by CORS policy: Response to preflight request doesn't pass access control check:`, 'danger')),
            row(g(preFail ?? '', 'danger', true)),
            '',
            row(g('Uncaught (in promise) TypeError: Failed to fetch', 'danger')),
          ]);
          s.right = panel('Access log của api.shop.vn', 'muted', [
            row(`10:02:11 OPTIONS /orders/7 ${pre.status.split(' ')[0]}`),
            row(g('(không có dòng PUT nào)', 'muted')),
          ]);
        },
      );

      r.step(
        {
          title: evil ? 'Đây là kết quả đúng mong muốn' : 'Sửa đúng cách',
          note: evil ? (
            <p>
              evil.com bị chặn ở preflight: không đọc được gì, cũng không sửa được gì, vì PUT chưa từng rời trình duyệt. Đây là chỗ CORS thật sự
              giúp bạn: mọi request "không đơn giản" (JSON, PUT, DELETE, header Authorization) phải được server <b>đồng ý trước</b>. Nhưng
              request đơn giản (form POST) vẫn đi được: phần đó thuộc về CSRF token và SameSite, xem bài{' '}
              <a href="#/lesson/web-security">Bảo mật web</a>.
            </p>
          ) : (
            <>
              <p>
                {cfg === 'none' && 'Thêm middleware CORS trước router và trước lớp xác thực, với allowlist ghi rõ từng origin.'}
                {cfg === 'star' && (
                  <>
                    Không thể "nới" <code>*</code> cho request có cookie. Phải liệt kê origin cụ thể: <code>origin: ["https://app.shop.vn"]</code>{' '}
                    kèm <code>credentials: true</code>.
                  </>
                )}
                {cfg === 'allow' && 'Cấu hình đúng nhưng origin không có trong danh sách: thêm đúng origin cần dùng (kể cả môi trường staging).'}
              </p>
              <p>
                <b>Đừng</b> sửa bằng cách phản chiếu mọi Origin cho hết lỗi: đổi Inputs sang "phản chiếu mọi Origin" và trang gọi là "evil.com" để
                xem cái giá. Môi trường dev có thể né CORS hoàn toàn bằng proxy của Vite/webpack (trang và API cùng origin localhost:5173).
              </p>
            </>
          ),
          code: 'server:@allow,@check,@acao',
          log: evil ? log.ok('evil.com: chặn ở preflight') : log.app('fix: allowlist + credentials: true'),
        },
        (s) => {
          s.active = ['server'];
          s.right = panel(evil ? 'CORS đã chặn được gì?' : 'Cấu hình nên có', 'ok', evil
            ? [
                row(g('✓ ', 'ok'), 'PUT/DELETE/JSON từ trang lạ: phải xin phép'),
                row(g('✓ ', 'ok'), 'trang lạ không đọc được response'),
                row(g('✗ ', 'danger'), 'form POST / GET đơn giản: vẫn tới server'),
                row(g('✗ ', 'danger'), 'curl, Postman, bot: CORS không áp dụng'),
              ]
            : [
                row('Allow-Origin: ', g('https://app.shop.vn', 'ok', true)),
                row('Allow-Credentials: ', g('true', 'ok')),
                row('Allow-Methods: GET, PUT'),
                row('Allow-Headers: Content-Type'),
                row('Max-Age: 600'),
                row('Vary: Origin'),
              ]);
        },
      );
    } else {
      r.step(
        {
          title: 'Lưu kết quả preflight vào cache',
          note: (
            <p>
              <code>Access-Control-Max-Age: 600</code>: trong 10 phút tới, PUT cùng URL với cùng header từ origin này không cần hỏi lại. Không có
              header này thì trình duyệt chỉ nhớ 5 giây; Chrome giới hạn tối đa 7200 giây, Firefox 86400. Mỗi preflight là một vòng mạng thêm:
              với RTT 80 ms từ điện thoại, bỏ được preflight là bớt 80 ms cho mỗi thao tác.
            </p>
          ),
          code: at('browser.txt', 'Access-Control-Max-Age: 600'),
          log: log.os(`preflight cache: PUT /orders/7 ← ${origin}, 600s`),
        },
        (s) => {
          s.pcache = L(`preflight cache: PUT ← ${host}, còn 600 s`, 'dns');
        },
      );

      r.step(
        {
          title: cookieSent ? 'PUT thật đi, kèm cookie sid' : 'PUT thật đi, nhưng không có cookie',
          note: (
            <p>
              Giờ mới tới request thật: <code>PUT /orders/7</code> với body JSON, <code>Origin</code>,{' '}
              {cookieSent ? (
                <>
                  và <code>Cookie: {SID}</code>{evil ? <b>. Cookie của An, trong request do evil.com soạn.</b> : '.'}
                </>
              ) : (
                <>
                  nhưng <b>không</b> có header <code>Cookie</code>: SameSite=Lax đã giữ nó lại ở bước trước. Preflight qua được không có nghĩa
                  cookie được gửi; hai cơ chế độc lập.
                </>
              )}
            </p>
          ),
          code: range('browser.txt', 'const res = await fetch', '});'),
          log: log.net(`→ PUT /orders/7  Origin: ${origin}${cookieSent ? `  Cookie: ${SID}` : '  (no Cookie)'}`),
        },
        (s) => {
          s.active = ['browser', 'server'];
          s.pkt = {
            key: 'put',
            at: 0.75,
            layers: [{ text: 'PUT /orders/7', tone: 'app' }, cookieSent ? { text: 'Cookie: sid', tone: evil ? 'danger' : 'net' } : { text: 'no cookie', tone: 'muted' }],
            caption: 'request thật',
          };
          setPill(s, 'cookie', cookieSent ? 'cookie: đã gửi' : 'cookie: không gửi', cookieSent ? (evil ? 'danger' : 'net') : 'ok', cookieSent && evil);
          s.left = panel('Request thật', 'app', [
            row(g('PUT', 'app', true), ' /orders/7 HTTP/1.1'),
            row('Host: api.shop.vn'),
            row('Origin: ', g(origin, evil ? 'danger' : 'app', true)),
            cookieSent ? row('Cookie: ', g(SID, evil ? 'danger' : 'net', true)) : row(g('(không có Cookie)', 'ok', true)),
            row('Content-Type: application/json'),
            '',
            row(`{"address":"${newAddr}"}`),
          ]);
        },
      );
    }
  } else {
    /* ---- GET đơn giản ---- */
    r.step(
      {
        title: cookieSent ? 'GET đi luôn, kèm cookie sid' : 'GET đi luôn, không có cookie',
        note: (
          <p>
            Không preflight: request rời trình duyệt ngay với <code>Origin: {origin}</code>
            {cookieSent ? (
              <>
                {' '}và <code>Cookie: {SID}</code>.{evil ? <b> Server sẽ thấy đây là An, dù người soạn request là evil.com.</b> : ''}
              </>
            ) : (
              <>, không có cookie vì SameSite=Lax và đây là request cross-site.</>
            )}{' '}
            Trình duyệt chưa hề hỏi server có cho phép hay không; CORS sẽ chỉ được xét khi response về.
          </p>
        ),
        code: at('browser.txt', 'await fetch("https://api.shop.vn/orders/7", { credentials'),
        log: log.net(`→ GET /orders/7  Origin: ${origin}${cookieSent ? `  Cookie: ${SID}` : '  (no Cookie)'}`),
      },
      (s) => {
        s.active = ['browser', 'server'];
        s.js = L('JS: đang chờ (await fetch)', 'app');
        s.pkt = {
          key: 'get',
          at: 0.75,
          layers: [{ text: 'GET /orders/7', tone: 'app' }, cookieSent ? { text: 'Cookie: sid', tone: evil ? 'danger' : 'net' } : { text: 'no cookie', tone: 'muted' }],
          caption: 'request đơn giản',
        };
        setPill(s, 'cookie', cookieSent ? 'cookie: đã gửi' : 'cookie: không gửi', cookieSent ? (evil ? 'danger' : 'net') : 'ok', cookieSent && evil);
        s.left = panel('Request trình duyệt gửi', 'app', [
          row(g('GET', 'app', true), ' /orders/7 HTTP/1.1'),
          row('Host: api.shop.vn'),
          row('Origin: ', g(origin, evil ? 'danger' : 'app', true)),
          cookieSent ? row('Cookie: ', g(SID, evil ? 'danger' : 'net', true)) : row(g('(không có Cookie)', 'ok', true)),
          row('Accept: */*'),
          '',
          row(g('Không có OPTIONS nào trước nó.', 'muted')),
        ]);
      },
    );

    r.step(
      {
        title: 'Middleware CORS không chặn request',
        note: (
          <>
            <p>
              Một hiểu nhầm phổ biến: "origin không có trong allowlist thì middleware CORS từ chối request". Không phải vậy. Middleware CORS chỉ{' '}
              <b>gắn thêm header</b> (hoặc không gắn) rồi gọi <code>next()</code>. Request từ bất kỳ Origin nào vẫn đi tiếp vào handler.
            </p>
            <p>
              {cfg === 'none'
                ? 'Ở đây không có middleware nào: request vào thẳng handler, response sẽ không có header CORS.'
                : cfg === 'allow' && evil
                  ? 'evil.com không có trong danh sách: middleware không thêm Access-Control-Allow-Origin, nhưng vẫn cho request đi tiếp.'
                  : `Middleware gắn Access-Control-Allow-Origin: ${actual.acao} rồi cho request đi tiếp.`}{' '}
              Người "chặn" là trình duyệt, ở bước cuối, và nó chỉ chặn việc đọc.
            </p>
          </>
        ),
        code: cfg === 'none' ? 'server:@handler' : cfg === 'star' ? 'server:@star' : cfg === 'reflect' ? 'server:@reflect' : 'server:@check,@acao',
        log: log.app(`CORS mw: Origin=${origin} → ${actual.acao ? `ACAO ${actual.acao}` : 'không thêm ACAO'} → next()`),
      },
      (s) => {
        s.active = ['server'];
        s.pkt = null;
        s.mw = L(
          cfg === 'none' ? 'không có middleware CORS → next' : `CORS mw: ${actual.acao ? `ACAO ${actual.acao === '*' ? '*' : actual.acao.replace('https://', '')}` : 'không ACAO'} → next`,
          actual.acao && !actFail ? (evil ? 'danger' : 'ok') : 'muted',
        );
        s.right = panel('Middleware CORS làm gì', 'app', [
          row('Origin: ', g(origin, evil ? 'danger' : 'app', true)),
          ...(cfg === 'none'
            ? [row(g('(không có middleware)', 'muted'))]
            : [
                row('thêm Access-Control-Allow-Origin? ', actual.acao ? g(`có: ${actual.acao}`, 'dns', true) : g('không', 'muted', true)),
                row('thêm Allow-Credentials? ', actual.acac ? g('có', 'dns') : g('không', 'muted')),
              ]),
          '',
          row('chặn request? ', g('KHÔNG BAO GIỜ', 'danger', true)),
          row('→ ', g('next(): vào handler', 'app')),
        ]);
      },
    );
  }

  /* ---- Server chạy handler (nếu request thật đã đi) ---- */
  if (sent) {
    r.step(
      {
        title: cookieSent ? (evil ? 'Server chạy handler như thể An tự gọi' : 'Server xác thực bằng cookie, chạy handler') : 'Server: không có cookie → 401',
        note: (
          <>
            <p>
              Middleware CORS {cfg === 'none' ? 'không có, request đi thẳng vào' : 'gắn header CORS vào response rồi chuyển request cho'} handler.
              Handler đọc cookie <code>sid</code>, tra session.{' '}
              {cookieSent ? (
                <>
                  Ra user An, nên {isPut ? <>cập nhật địa chỉ đơn 7 thành <b>{newAddr}</b></> : 'đọc đơn 7'} và trả 200.
                </>
              ) : (
                <>Không có cookie, trả 401.</>
              )}
            </p>
            <p>
              {evil && cookieSent ? (
                <b>
                  Server không có cách nào phân biệt request này với request An tự bấm. {isPut ? 'Dữ liệu đã bị sửa, bất kể bước sau trình duyệt có cho evil.com đọc response hay không.' : 'Với GET thì chưa hỏng gì; câu hỏi là trình duyệt có trao response cho evil.com không.'}
                </b>
              ) : (
                <span className="muted">
                  CORS không phải là xác thực: server vẫn tự kiểm tra cookie như mọi request khác. Để chặn cả việc An sửa đơn của người khác,
                  cần kiểm tra quyền sở hữu: xem bài <a href="#/lesson/authorization-rbac">Phân quyền</a>.
                </span>
              )}
            </p>
          </>
        ),
        code: 'server:@handler,@auth',
        log: cookieSent ? log.app(`session sid=9f2c41ab → user=an; ${method} /orders/7 → 200`) : log.warn(`${method} /orders/7: no session → 401`),
      },
      (s) => {
        s.active = ['server'];
        s.pkt = null;
        s.mw = L(cfg === 'none' ? 'không có middleware CORS' : `CORS mw: gắn ${actual.acao ? `ACAO ${actual.acao === '*' ? '*' : actual.acao.replace('https://', '')}` : 'Vary (không ACAO)'}`, actual.acao && !actFail ? (evil ? 'danger' : 'ok') : 'muted');
        s.handler = L(cookieSent ? `handler: user=an → ${status}` : 'handler: không session → 401', cookieSent ? (evil ? 'danger' : 'ok') : 'muted');
        setPill(s, 'handler', cookieSent ? `handler: chạy, ${isPut ? 'đã sửa' : '200'}` : 'handler: chạy, 401', cookieSent ? (evil && isPut ? 'danger' : evil ? 'kernel' : 'ok') : 'muted', evil && isPut && cookieSent);
        s.right = panel('Bên trong handler', cookieSent ? (evil ? 'danger' : 'app') : 'muted', [
          row('cookie sid: ', cookieSent ? g('9f2c41ab', 'net', true) : g('(không có)', 'muted')),
          row('session → ', cookieSent ? g('user = an', 'app', true) : g('không tìm thấy', 'danger')),
          ...(cookieSent
            ? isPut
              ? [row('UPDATE orders SET address = '), row(`  '${newAddr}'`, ' WHERE id = 7'), row('→ ', g('200 OK', 'ok'))]
              : [row('SELECT * FROM orders WHERE id = 7'), row('→ ', g('200 OK', 'ok'))]
            : [row('→ ', g('401 Unauthorized', 'danger'))]),
          '',
          row(g('Server KHÔNG biết JS nào sẽ đọc response.', 'muted')),
        ]);
      },
    );

    r.step(
      {
        title: `Response ${status} về trình duyệt`,
        note: (
          <p>
            Response về, mang body {cookieSent ? 'chứa số điện thoại và địa chỉ của An' : 'báo lỗi 401'}
            {actual.acao ? (
              <>
                {' '}và <code>Access-Control-Allow-Origin: {actual.acao}</code>
                {actual.acac ? <> cùng <code>Allow-Credentials: true</code></> : ''}.
              </>
            ) : (
              <>, nhưng không có <code>Access-Control-Allow-Origin</code>.</>
            )}{' '}
            Các byte đã tới máy người dùng. Việc còn lại là trình duyệt có trao chúng cho JavaScript của trang <code>{host}</code> hay không.
          </p>
        ),
        code: 'server:@acao,@vary',
        log: log.net(`← ${status}  ${actual.acao ? `ACAO: ${actual.acao}` : '(no ACAO)'}${actual.acac ? '  ACAC: true' : ''}`),
      },
      (s) => {
        s.active = ['server', 'browser'];
        s.pkt = {
          key: 'resp',
          at: 0.25,
          layers: [
            { text: status.split(' ')[0], tone: cookieSent ? 'ok' : 'danger' },
            { text: actual.acao ? `ACAO: ${actual.acao === '*' ? '*' : actual.acao.replace('https://', '')}` : 'no ACAO', tone: 'dns' },
          ],
          caption: cookieSent ? 'chứa dữ liệu đơn 7' : 'lỗi 401',
        };
        s.left = panel('Response server trả', actual.acao ? 'dns' : 'muted', respRows(actual, body, cookieSent ? (evil ? 'danger' : 'app') : 'muted'));
      },
    );

    r.step(
      {
        title: jsReads ? (leak ? 'evil.com đọc được dữ liệu của An' : evil ? 'evil.com đọc được… một lỗi 401' : 'JS nhận được JSON') : 'Trình duyệt giữ response lại',
        note: (
          <>
            <p>
              Trình duyệt kiểm lại đúng các điều kiện như preflight, lần này trên response thật.{' '}
              {jsReads ? (
                <>Đạt, nên <code>res.json()</code> trả dữ liệu cho JS.</>
              ) : (
                <>
                  Trượt: <code>fetch</code> ném <code>TypeError</code>, JS không thấy status hay body. Response đã về tới máy nhưng bị giữ lại.
                </>
              )}
            </p>
            {leak && (
              <p>
                <b>
                  Đây là lỗ hổng thật: phản chiếu Origin + <code>Allow-Credentials: true</code> + cookie đi được cross-site = mọi trang web đều đọc được
                  dữ liệu của người dùng đang đăng nhập{isPut ? ', và sửa được nó' : ''}.
                </b>{' '}
                Chỉ cần một trong ba mắt xích gãy là an toàn: thử đổi SameSite sang Lax, hoặc CORS sang allowlist.
              </p>
            )}
            {evil && jsReads && !cookieSent && (
              <p>
                CORS cho phép đọc, nhưng nhờ <code>SameSite=Lax</code> request không có cookie nên thứ evil.com đọc được chỉ là{' '}
                <code>{'{"error":"unauthorized"}'}</code>. SameSite đã cứu, không phải CORS.
              </p>
            )}
            {!jsReads && !isPut && cookieSent && (
              <p>
                Chú ý: handler <b>đã chạy</b> với phiên đăng nhập. Với GET đọc dữ liệu thì không sao vì không ai đọc được kết quả. Nhưng nếu đây
                là một <b>form POST</b> chuyển tiền, tiền đã đi trước khi trình duyệt kịp chặn: CORS không chống CSRF.
              </p>
            )}
            {!jsReads && !evil && (
              <p>
                Với frontend thật của bạn thì đây là lỗi cần sửa: {cfg === 'star' ? 'thay * bằng danh sách origin cụ thể và bật credentials.' : 'thêm CORS với allowlist chứa https://app.shop.vn.'}
              </p>
            )}
          </>
        ),
        code: jsReads ? at('browser.txt', 'const order = await res.json()') : range('browser.txt', 'Access to fetch at', 'on the requested resource.'),
        log: jsReads
          ? leak
            ? log.warn(`evil.com đọc được: ${body.slice(0, 48)}…`)
            : log.ok(`res.json() → ${body.slice(0, 40)}${body.length > 40 ? '…' : ''}`)
          : [log.warn(`Console: blocked by CORS policy: ${actFail?.slice(0, 60)}…`), log.app('fetch → TypeError: Failed to fetch')],
      },
      (s) => {
        s.active = ['browser'];
        s.pkt = null;
        const good = evil ? !jsReads || !cookieSent : jsReads;
        s.js = L(
          jsReads ? (leak ? 'JS evil.com: đọc được SĐT + địa chỉ!' : evil ? 'JS evil.com: chỉ thấy 401' : `JS: res.json() → đơn 7 (${status.split(' ')[0]})`) : 'JS: TypeError: Failed to fetch',
          good ? 'ok' : 'danger',
        );
        setPill(s, 'read', jsReads ? (leak ? 'JS đọc ✓ → RÒ RỈ' : 'JS đọc response ✓') : 'JS đọc response ✗', good ? 'ok' : 'danger', true);
        const c1 = !!actual.acao;
        const c2 = actual.acao === origin;
        const c3 = actual.acac;
        const mk = (ok: boolean, text: string, skip: boolean) => row(skip ? g('· ', 'muted') : ok ? g('✓ ', 'ok') : g('✗ ', 'danger'), skip ? g(text, 'muted') : text);
        s.right = panel('Trình duyệt kiểm response', jsReads ? (leak ? 'danger' : 'ok') : 'danger', [
          mk(c1, 'có Access-Control-Allow-Origin', false),
          mk(c2, `ACAO == "${origin}"`, !c1),
          mk(c3, 'Access-Control-Allow-Credentials: true', !c2),
          '',
          jsReads ? row('→ ', g(`JS nhận ${status}`, leak ? 'danger' : 'ok', true)) : row('→ ', g('JS nhận TypeError', 'danger', true)),
          ...(jsReads ? [row(g(body, leak ? 'danger' : 'muted'))] : actFail ? ['', row(g(actFail, 'danger'))] : []),
        ]);
      },
    );

    if (!isPut) {
      r.step(
        {
          title: 'CORS bảo vệ việc ĐỌC, không bảo vệ việc GỬI',
          note: (
            <>
              <p>
                Tóm lại đường đi của một request đơn giản: gửi đi → server chạy → response về → <b>rồi</b> trình duyệt mới quyết định JS có
                được đọc không. CORS không bao giờ ngăn request đơn giản tới server.
              </p>
              <p>
                Hệ quả cho backend: đừng bao giờ thay đổi dữ liệu bằng GET, và các endpoint POST nhận form phải có CSRF token hoặc dựa vào
                SameSite. Đổi Inputs sang "PUT JSON có cookie" để thấy preflight chặn request <b>trước</b> khi nó tới server.
              </p>
            </>
          ),
          code: at('browser.txt', 'GET đơn giản'),
          log: log.app('simple request: gửi trước, kiểm CORS sau'),
        },
        (s) => {
          s.active = ['browser', 'server'];
          s.right = panel('Ai chặn cái gì', 'kernel', [
            row(g('CORS        ', 'dns'), ' JS trang lạ ĐỌC response'),
            row(g('preflight   ', 'dns'), ' request "không đơn giản"'),
            row(g('            ', 'dns'), ' tới server khi chưa được phép'),
            row(g('SameSite    ', 'net'), ' cookie đi theo request cross-site'),
            row(g('CSRF token  ', 'ok'), ' form POST giả mạo'),
            row(g('xác thực    ', 'app'), ' curl, bot, mọi thứ ngoài trình duyệt'),
          ]);
        },
      );
    }
  }

  /* ---- Vary ---- */
  r.step(
    {
      title: 'Vary: Origin và cache',
      note: (
        <>
          <p>
            Khi <code>Access-Control-Allow-Origin</code> thay đổi theo Origin của request, response phải có <code>Vary: Origin</code>. Thiếu nó, CDN
            có thể cache response mang <code>ACAO: https://app.shop.vn</code> rồi phát lại cho <code>https://admin.shop.vn</code>: trình duyệt
            từ chối, và lỗi chỉ xuất hiện "thỉnh thoảng", tuỳ ai gọi trước khi cache hết hạn.
          </p>
          <p>
            Ngược lại, với <code>ACAO: *</code> cố định thì không cần Vary. Các thư viện cors của Express, Spring, ASP.NET Core, tower-http đều tự
            thêm Vary khi ACAO là động; middleware tự viết hay cấu hình nginx thì phải nhớ.
          </p>
        </>
      ),
      code: 'server:@vary',
      log: log.os('CDN cache key: URL + Vary(Origin)'),
    },
    (s) => {
      s.active = ['server'];
      s.pkt = null;
      s.left = panel('CDN thiếu Vary: Origin', 'danger', [
        row('10:00 app.shop.vn   GET /config → ', g('MISS', 'muted')),
        row('      cache lưu: ', g('ACAO: https://app.shop.vn', 'dns', true)),
        row('10:01 admin.shop.vn GET /config → ', g('HIT', 'danger')),
        row('      trả ', g('ACAO: https://app.shop.vn', 'danger', true)),
        row('      → ', g('admin.shop.vn bị CORS chặn', 'danger')),
      ]);
      s.right = panel('Có Vary: Origin', 'ok', [
        row('cache key = URL + Origin'),
        row('app.shop.vn   → bản riêng'),
        row('admin.shop.vn → bản riêng'),
        '',
        row(g('Cache theo Origin làm giảm tỷ lệ HIT,', 'muted')),
        row(g('nên API công khai dùng * cố định.', 'muted')),
      ]);
    },
  );

  /* ---- Lần thứ hai: preflight cache ---- */
  if (isPut && !preFail) {
    r.step(
      {
        title: 'Lần sửa tiếp theo: không cần OPTIONS',
        note: (
          <p>
            30 giây sau, JS gọi lại cùng PUT. Trình duyệt thấy kết quả preflight còn trong cache (còn ~570 giây) nên gửi thẳng PUT. Mở tab Network
            sẽ thấy: lần đầu hai dòng (OPTIONS + PUT), lần sau một dòng. Nếu bạn thấy OPTIONS trước <b>mọi</b> request, kiểm tra lại{' '}
            <code>Max-Age</code>, hoặc DevTools đang bật "Disable cache".
          </p>
        ),
        code: at('browser.txt', 'Access-Control-Max-Age: 600'),
        log: [log.os('preflight cache HIT (còn 570s)'), log.net('→ PUT /orders/7 (không có OPTIONS)')],
      },
      (s) => {
        s.active = ['browser', 'server'];
        s.pcache = L(`preflight cache: PUT ← ${host}, còn 570 s ✓`, 'dns');
        s.pkt = { key: 'put2', at: 0.75, layers: [{ text: 'PUT /orders/7', tone: 'app' }, { text: 'lần 2', tone: 'muted' }], caption: 'không preflight' };
      },
    );
  }

  /* ---- Bỏ credentials? ---- */
  r.step(
    {
      title: "Nếu bỏ credentials: 'include' thì sao?",
      note: (
        <>
          <p>
            Không có <code>credentials: 'include'</code>, trình duyệt không gửi cookie và cũng nới luật CORS: <code>Access-Control-Allow-Origin: *</code>{' '}
            là đủ, không cần <code>Allow-Credentials</code>. Nhiều người "sửa" lỗi CORS theo cách này rồi thấy API trả 401: hết lỗi CORS nhưng
            cũng hết đăng nhập.
          </p>
          <p>
            Nếu API xác thực bằng token trong header <code>Authorization: Bearer</code> (không dùng cookie) thì đúng là không cần credentials.
            Khi đó <code>*</code> không làm lộ dữ liệu, vì evil.com không có token để gửi. Đổi lại, header <code>Authorization</code> làm mọi
            request phải preflight, và <code>Allow-Headers</code> phải có <code>Authorization</code>.
          </p>
        </>
      ),
      code: at('browser.txt', 'credentials: "include"'),
      log: log.app('credentials: "same-origin" → không cookie, ACAO * được chấp nhận'),
    },
    (s) => {
      s.active = ['browser'];
      s.pkt = null;
      s.left = panel('Cùng cấu hình, không có credentials', 'net', [
        row(g('server          CORS?   cookie?  kết quả', 'muted')),
        row('không CORS      ', g('✗', 'danger'), '       -        bị chặn'),
        row('*               ', g('✓', 'ok'), '       ', g('không', 'danger'), '    401'),
        row('allowlist       ', g('✓', 'ok'), '       ', g('không', 'danger'), '    401'),
        row('phản chiếu      ', g('✓', 'ok'), '       ', g('không', 'danger'), '    401'),
        '',
        row(g('(với evil.com: allowlist vẫn chặn)', 'muted')),
      ]);
      s.right = panel('Chọn theo cách xác thực', 'kernel', [
        row(g('cookie phiên', 'net', true)),
        row('  credentials: include'),
        row('  ACAO = origin cụ thể + ACAC: true'),
        row(g('token Authorization: Bearer', 'app', true)),
        row('  credentials: omit (mặc định đủ)'),
        row('  Allow-Headers: Authorization'),
        row('  ACAO cụ thể vẫn nên dùng'),
      ]);
    },
  );

  /* ---- curl ---- */
  const curlResp = serverResp(cfg, EVIL, false, '401 Unauthorized');
  r.step(
    {
      title: 'Còn curl thì sao? CORS không tồn tại',
      note: (
        <>
          <p>
            CORS là luật của <b>trình duyệt</b>, do trình duyệt thi hành để bảo vệ <b>người dùng</b> khỏi trang web khác. curl, Postman, script
            Python, bot không có "trang đang mở" nào để bảo vệ: chúng gửi gì cũng được, kể cả <code>Origin</code> giả, và đọc mọi response.
          </p>
          <p>
            Vì vậy cấu hình CORS chặt không làm API an toàn hơn trước kẻ tấn công trực tiếp. Thứ bảo vệ server là xác thực (cookie/token), phân
            quyền, rate limit. Ở đây curl nhận 401 chỉ vì nó không có cookie sid; có cookie trộm được là có dữ liệu.
          </p>
        </>
      ),
      code: range('browser.txt', 'curl -i -X OPTIONS', "Access-Control-Request-Method: PUT'"),
      log: [log.net(`curl → ${method} /orders/7  Origin: https://evil.com (giả)`), log.warn('← 401 (vì không có cookie, không phải vì CORS)')],
    },
    (s) => {
      s.client = 'curl';
      s.active = ['browser', 'server'];
      s.pkt = { key: 'curl', at: 0.75, layers: [{ text: `${method} /orders/7`, tone: 'app' }, { text: 'Origin giả', tone: 'danger' }], caption: 'curl không xét CORS' };
      s.left = panel('Terminal', 'muted', [
        row(g(`$ curl -i -X ${method} https://api.shop.vn/orders/7 \\`, 'app')),
        row(g("    -H 'Origin: https://evil.com'", 'danger')),
        row(''),
        row(g('HTTP/2 401', 'danger')),
        ...(curlResp.acao ? [row(g(`access-control-allow-origin: ${curlResp.acao}`, 'dns'))] : []),
        row('{"error":"unauthorized"}'),
        '',
        row(g('$ curl -b "sid=<cookie trộm được>" ...', 'danger')),
        row(g('HTTP/2 200   → có dữ liệu, CORS không liên quan', 'danger')),
      ]);
      s.right = panel('CORS bảo vệ ai?', 'kernel', [
        row(g('✓ ', 'ok'), 'người dùng trong trình duyệt,'),
        row('  khỏi trang khác đọc dữ liệu của họ'),
        row(g('✗ ', 'danger'), 'không bảo vệ server'),
        row(g('✗ ', 'danger'), 'không thay được xác thực'),
        row(g('✗ ', 'danger'), 'không thay được CSRF token'),
      ]);
    },
  );

  /* ---- Bẫy khi so Origin ---- */
  r.step(
    {
      title: cfg === 'reflect' ? 'Vì sao phản chiếu Origin là lỗ hổng' : 'Những cách so Origin sai',
      note: (
        <>
          <p>
            {cfg === 'reflect'
              ? 'Phản chiếu Origin kèm Allow-Credentials tương đương với tắt same-origin policy cho API của bạn: mọi trang người dùng ghé qua đều đọc được dữ liệu của họ, chỉ còn SameSite đứng chắn.'
              : 'Allowlist chỉ an toàn khi phép so đúng. Các lỗi thường gặp trong code review:'}
          </p>
          <ul>
            <li>
              <code>origin.endsWith("shop.vn")</code> khớp cả <code>https://evilshop.vn</code>. Regex <code>^https://.*\.shop\.vn$</code> mà quên
              escape dấu chấm cũng vậy.
            </li>
            <li>
              Cho phép origin <code>null</code>: trang trong iframe sandbox hay file:// đều gửi <code>Origin: null</code>, kẻ tấn công tạo ra được.
            </li>
            <li>Cho phép mọi subdomain: một subdomain bị chiếm (DNS trỏ vào dịch vụ đã xoá) là cửa vào.</li>
          </ul>
        </>
      ),
      code: cfg === 'reflect' ? 'server:@reflect' : 'server:@check',
      log: log.app('allowlist: so khớp chính xác chuỗi origin'),
    },
    (s) => {
      s.client = 'browser';
      s.active = ['server'];
      s.pkt = null;
      s.left = panel('So Origin', 'kernel', [
        row(g('origin.endsWith("shop.vn")', 'danger')),
        row('  https://evilshop.vn  → ', g('true ✗', 'danger')),
        row(g('/^https:\\/\\/.*.shop.vn$/', 'danger')),
        row('  https://xshopxvn.io… → dễ sai', g(' ✗', 'danger')),
        row(g('allowed.has(origin)  // Set chính xác', 'ok')),
        row('  https://app.shop.vn  → ', g('true ✓', 'ok')),
        row('  https://evilshop.vn  → ', g('false ✓', 'ok')),
        row('  null                 → ', g('false ✓', 'ok')),
      ]);
      s.right = panel('Cấu hình hiện tại', cfg === 'allow' ? 'ok' : 'danger', [
        row(g(CFG_LABEL[cfg], cfg === 'allow' ? 'ok' : 'danger')),
        '',
        row('app.shop.vn đọc được? ', cfg === 'allow' || cfg === 'reflect' ? g('có', 'ok') : g('không', 'danger')),
        row('evil.com đọc được?    ', cfg === 'reflect' ? g('có', 'danger') : g('không', 'ok')),
      ]);
    },
  );

  /* ---- Tổng kết ---- */
  const verdict = leak
    ? `evil.com ${isPut ? 'đã sửa và ' : ''}đọc được dữ liệu của An`
    : evil
      ? sent && cookieSent && isPut
        ? 'evil.com sửa được đơn nhưng không đọc được kết quả'
        : 'evil.com không lấy được gì'
      : jsReads
        ? 'frontend gọi API thành công'
        : 'frontend bị CORS chặn';
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Kết quả với Inputs hiện tại: <b>{verdict}</b>. Ba cơ chế độc lập đã quyết định: <b>preflight</b> (request không đơn giản có được
            gửi không), <b>SameSite</b> (cookie có đi theo không), <b>CORS trên response</b> (JS có được đọc không). Server chỉ thấy request,
            không thấy trang nào gửi nó, trừ header <code>Origin</code>.
          </p>
          <p>
            Thử đổi Inputs: trang gọi = evil.com với "phản chiếu mọi Origin" rồi lần lượt đổi SameSite Lax ↔ None; "GET đơn giản" với "không cấu
            hình" để thấy handler vẫn chạy dù JS bị chặn; "cors() mặc định → *" để gặp lỗi wildcard + credentials.
          </p>
        </>
      ),
      code: 'server:@allow,@check,@acao,@cookie',
      log: leak ? log.warn(`kết quả: ${verdict}`) : log.ok(`kết quả: ${verdict}`),
    },
    (s) => {
      s.client = 'browser';
      s.active = [];
      s.pkt = null;
      s.left = panel('Tóm tắt lần chạy này', leak ? 'danger' : 'app', [
        row('trang gọi:   ', g(origin, evil ? 'danger' : 'app')),
        row('request:     ', isPut ? 'PUT JSON + credentials' : 'GET đơn giản + credentials'),
        row('preflight:   ', isPut ? (preFail ? g('✗ bị từ chối', evil ? 'ok' : 'danger') : g('✓ đạt', evil ? 'danger' : 'ok')) : g('không cần', 'muted')),
        row('cookie gửi:  ', sent ? (cookieSent ? g('có', evil ? 'danger' : 'ok') : g('không (SameSite)', 'ok')) : g('— (không gửi)', 'muted')),
        row('handler:     ', sent ? g(`chạy → ${status.split(' ')[0]}`, evil && cookieSent ? 'danger' : 'app') : g('không chạy', 'muted')),
        row('JS đọc được: ', jsReads ? g('có', leak ? 'danger' : evil ? 'kernel' : 'ok') : g('không', evil ? 'ok' : 'danger')),
        '',
        row(g(verdict, leak ? 'danger' : evil || jsReads ? 'ok' : 'danger', true)),
      ]);
      s.right = panel('Cấu hình đúng cho app.shop.vn → api.shop.vn', 'ok', [
        row('Allow-Origin: ', g('https://app.shop.vn', 'ok'), ' (chính xác)'),
        row('Allow-Credentials: true'),
        row('Allow-Methods / Allow-Headers vừa đủ'),
        row('Max-Age: 600, Vary: Origin'),
        row('OPTIONS trả lời trước lớp xác thực'),
        row('cookie: HttpOnly; Secure; SameSite=Lax'),
        row('+ xác thực, phân quyền, CSRF token ở server'),
      ]);
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const BR = { x: 16, y: 12, w: 420, h: 142 };
const SV = { x: 524, y: 12, w: 420, h: 142 };
const LANE_Y = 180;
const LX0 = BR.x + BR.w / 2;
const LX1 = SV.x + SV.w / 2;

function segStyle(sg: Seg): CSSProperties {
  const st: CSSProperties = {};
  if (sg.tone) st.color = sg.tone === 'muted' ? 'var(--muted)' : `var(--c-${sg.tone})`;
  if (sg.hl) {
    st.background = `color-mix(in srgb, var(--c-${sg.tone ?? 'muted'}) 18%, transparent)`;
    st.borderRadius = 3;
    st.padding = '0 2px';
  }
  return st;
}

function PanelView({ p }: { p: Panel | null }): ReactNode {
  if (!p) return null;
  return (
    <div className={`minitable tone-${p.tone}`} style={{ height: '100%', boxSizing: 'border-box' }}>
      <div className="minitable-title">{p.title}</div>
      <div style={{ padding: '6px 9px', fontFamily: 'var(--mono)', fontSize: 12, lineHeight: 1.5 }}>
        {p.rows.map((r, i) => (
          <div key={i} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minHeight: 9 }}>
            {r.map((sg, j) => (
              <span key={j} style={segStyle(sg)}>
                {sg.t}
              </span>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

const fill = (t: Tone) => (t === 'muted' ? 'var(--muted)' : `var(--c-${t})`);

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const evil = inputs.caller === 'evil';
  const curl = s.client === 'curl';
  let px = 92;
  return (
    <Stage label="CORS, preflight và cookie SameSite">
      <Wire from={[LX0, BR.y + BR.h]} to={[LX0, LANE_Y]} tone="muted" />
      <Wire from={[LX1, SV.y + SV.h]} to={[LX1, LANE_Y]} tone="muted" />
      <Wire from={[LX0, LANE_Y]} to={[LX1, LANE_Y]} tone={s.pkt ? 'net' : 'muted'} active={!!s.pkt} dashed />

      <Box
        x={BR.x}
        y={BR.y}
        w={BR.w}
        h={BR.h}
        title={curl ? 'Terminal: curl' : 'Trình duyệt của An'}
        sub={curl ? 'không phải trình duyệt: không có CORS' : `tab đang mở: ${evil ? 'https://evil.com' : 'https://app.shop.vn'}`}
        tone={curl ? 'muted' : evil ? 'danger' : 'net'}
        active={s.active.includes('browser')}
      >
        {!curl && (
          <>
            <text x={12} y={62} className="box-sub" style={{ fill: fill(s.js.tone) }}>
              {s.js.text}
            </text>
            <text x={12} y={86} className="box-sub">
              cookie của api.shop.vn:
            </text>
            <text x={12} y={106} className="mono" fontSize={11.5} style={{ fill: fill(s.jar.tone) }}>
              {s.jar.text}
            </text>
            <text x={12} y={130} className="box-sub" style={{ fill: fill(s.pcache.tone) }}>
              {s.pcache.text}
            </text>
          </>
        )}
        {curl && (
          <text x={12} y={70} className="box-sub">
            gửi Origin gì cũng được, đọc mọi response
          </text>
        )}
      </Box>

      <Box x={SV.x} y={SV.y} w={SV.w} h={SV.h} title="api.shop.vn" sub="CORS middleware → PUT/GET /orders/{id}" tone="app" active={s.active.includes('server')}>
        <text x={12} y={66} className="box-sub" style={{ fill: fill(s.mw.tone) }}>
          {s.mw.text}
        </text>
        <text x={12} y={92} className="box-sub" style={{ fill: fill(s.handler.tone) }}>
          {s.handler.text}
        </text>
        <text x={12} y={118} className="box-sub">
          cookie sid → session → user
        </text>
      </Box>

      {s.pkt && <Packet key={s.pkt.key} x={LX0 + s.pkt.at * (LX1 - LX0)} y={LANE_Y} layers={s.pkt.layers} caption={s.pkt.caption} />}

      <Html x={16} y={218} w={458} h={258}>
        <PanelView p={s.left} />
      </Html>
      <Html x={486} y={218} w={458} h={258}>
        <PanelView p={s.right} />
      </Html>

      <Label x={16} y={505} size={14} weight={600}>
        Kết quả:
      </Label>
      {s.pills.map((p) => {
        const x = px;
        px += p.text.length * 6.7 + 14 + 12;
        return <Pill key={p.k} x={x} y={491} text={p.text} tone={p.tone} solid={p.solid} />;
      })}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao có same-origin policy và CORS?</h2>
      <p>
        Trình duyệt của bạn đang giữ phiên đăng nhập ngân hàng, email, trang quản trị. Nếu mọi trang web đều được dùng JavaScript gọi tới những
        site đó <b>và đọc kết quả</b>, một tab quảng cáo có thể đọc hộp thư của bạn. Same-origin policy (SOP) chặn đúng việc đó: JS chỉ được
        đọc response từ <b>cùng origin</b> (scheme + host + port).
      </p>
      <p>
        Nhưng ứng dụng thật thường tách frontend (<code>app.shop.vn</code>) khỏi API (<code>api.shop.vn</code>). CORS (Cross-Origin Resource
        Sharing) là cách để server nói với trình duyệt: "origin này tôi tin, cho JS của nó đọc response của tôi". CORS <b>nới</b> SOP, không
        siết thêm gì.
      </p>

      <h2>Cách hoạt động</h2>
      <table>
        <thead>
          <tr>
            <th>Loại request</th>
            <th>Trình duyệt làm gì</th>
            <th>Server chạy handler?</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Đơn giản: GET/HEAD/POST, header an toàn, Content-Type form hoặc text/plain</td>
            <td>Gửi ngay kèm <code>Origin</code>. Response về mới kiểm CORS, trượt thì JS nhận TypeError.</td>
            <td>Có, luôn luôn</td>
          </tr>
          <tr>
            <td>Không đơn giản: PUT/PATCH/DELETE, JSON, Authorization, header tự đặt</td>
            <td>
              Gửi <code>OPTIONS</code> preflight trước (không cookie). Đạt mới gửi request thật.
            </td>
            <td>Chỉ khi preflight đạt</td>
          </tr>
        </tbody>
      </table>
      <p>Các header server trả về:</p>
      <ul>
        <li>
          <code>Access-Control-Allow-Origin</code>: một origin duy nhất hoặc <code>*</code>. Không ghi được danh sách; muốn nhiều origin thì
          server so với allowlist rồi trả lại đúng origin khớp.
        </li>
        <li>
          <code>Access-Control-Allow-Credentials: true</code>: bắt buộc khi fetch dùng <code>credentials: 'include'</code>. Khi đó ACAO{' '}
          <b>không được</b> là <code>*</code> (Allow-Methods/Headers dạng <code>*</code> cũng không còn là wildcard).
        </li>
        <li>
          <code>Access-Control-Allow-Methods</code>, <code>-Allow-Headers</code>: chỉ dùng cho preflight.
        </li>
        <li>
          <code>Access-Control-Max-Age</code>: cache preflight (mặc định 5 giây; Chrome tối đa 7200, Firefox 86400).
        </li>
        <li>
          <code>Access-Control-Expose-Headers</code>: mặc định JS chỉ đọc được vài header "an toàn" (Content-Type, Cache-Control…). Muốn đọc{' '}
          <code>ETag</code>, <code>X-Total-Count</code> thì phải liệt kê.
        </li>
        <li>
          <code>Vary: Origin</code>: khi ACAO thay đổi theo request, để cache không trộn lẫn.
        </li>
      </ul>

      <h2>Cookie: HttpOnly, Secure, SameSite</h2>
      <table>
        <thead>
          <tr>
            <th>Cờ</th>
            <th>Tác dụng</th>
            <th>Không chống được</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>HttpOnly</td>
            <td>JS không đọc được qua document.cookie</td>
            <td>XSS gọi API thay người dùng</td>
          </tr>
          <tr>
            <td>Secure</td>
            <td>Chỉ gửi qua HTTPS</td>
            <td>Lộ cookie qua log, máy bị nhiễm</td>
          </tr>
          <tr>
            <td>SameSite=Lax</td>
            <td>Không gửi kèm request cross-site trừ điều hướng GET cấp cao nhất</td>
            <td>Tấn công từ chính site của bạn (subdomain bị chiếm), GET đổi dữ liệu</td>
          </tr>
          <tr>
            <td>SameSite=None; Secure</td>
            <td>Gửi kèm mọi request, kể cả cross-site</td>
            <td>Không chống gì: cần CSRF token + CORS chặt</td>
          </tr>
        </tbody>
      </table>
      <p>
        <b>Same-site khác same-origin.</b> <code>app.shop.vn</code> và <code>api.shop.vn</code> khác origin (CORS phải cho phép) nhưng cùng site{' '}
        <code>shop.vn</code> (cookie Lax vẫn được gửi). Đây là kiến trúc dễ chịu nhất: frontend và API chung tên miền gốc. Khi frontend nằm ở
        tên miền khác hẳn (vd <code>shop-admin.vercel.app</code>) thì cookie phải là <code>SameSite=None</code>, và Safari/Firefox có thể chặn
        hoặc tách riêng cookie bên thứ ba: lúc đó nên dùng token trong header <code>Authorization</code>, xem{' '}
        <a href="#/lesson/auth-session-jwt">Session vs JWT</a>.
      </p>

      <h2>Bốn kiểu cấu hình server</h2>
      <table>
        <thead>
          <tr>
            <th>Cấu hình</th>
            <th>app.shop.vn (có cookie)</th>
            <th>evil.com</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Không có CORS</td>
            <td>Bị chặn</td>
            <td>Bị chặn (nhưng request đơn giản vẫn tới server)</td>
          </tr>
          <tr>
            <td>
              <code>*</code>
            </td>
            <td>Bị chặn: wildcard + credentials</td>
            <td>Bị chặn khi có credentials; không credentials thì đọc được dữ liệu công khai</td>
          </tr>
          <tr>
            <td>Allowlist chính xác</td>
            <td>Đọc được</td>
            <td>Bị chặn</td>
          </tr>
          <tr>
            <td>Phản chiếu mọi Origin + credentials</td>
            <td>Đọc được</td>
            <td>
              <b>Đọc được dữ liệu người dùng</b> nếu cookie đi kèm (SameSite=None)
            </td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp &amp; hiểu nhầm</h2>
      <ul>
        <li>
          <b>"CORS bảo vệ API của tôi"</b>: không. curl, Postman, bot bỏ qua CORS. Bảo vệ API là việc của xác thực và{' '}
          <a href="#/lesson/authorization-rbac">phân quyền</a>.
        </li>
        <li>
          <b>"CORS chống CSRF"</b>: không. Form POST đơn giản vẫn tới server và chạy xong; CORS chỉ ngăn đọc kết quả. Chống CSRF bằng SameSite +
          CSRF token (bài <a href="#/lesson/web-security">Bảo mật web</a>).
        </li>
        <li>
          <b>Xác thực chặn OPTIONS</b>: preflight không có cookie/token, middleware auth trả 401 → mọi PUT đều lỗi CORS. Đặt CORS trước auth.
        </li>
        <li>
          <b>Lỗi 500 trông như lỗi CORS</b>: handler ném exception, response lỗi không đi qua middleware CORS nên thiếu ACAO; trình duyệt báo
          CORS. Xem access log server trước khi sửa cấu hình CORS. Với nginx, dùng <code>add_header ... always</code> để header có cả ở response
          4xx/5xx.
        </li>
        <li>
          <b>Thêm CORS ở cả nginx lẫn app</b>: response có hai dòng <code>Access-Control-Allow-Origin</code>, trình duyệt báo "contains multiple
          values" và chặn. Chỉ cấu hình ở một chỗ (xem <a href="#/lesson/nginx">Nginx</a>).
        </li>
        <li>
          <b>Quên <code>credentials: 'include'</code></b>: cookie không được gửi, server trả 401 dù người dùng đã đăng nhập.
        </li>
        <li>
          <b>Tưởng <code>mode: 'no-cors'</code> là cách sửa</b>: request đi được nhưng response thành "opaque", JS không đọc được gì.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Giả lập preflight bằng curl: xem server trả header gì cho một Origin bất kỳ
curl -i -X OPTIONS https://api.shop.vn/orders/7 \\
  -H 'Origin: https://evil.com' \\
  -H 'Access-Control-Request-Method: PUT' \\
  -H 'Access-Control-Request-Headers: content-type'
# Thấy "access-control-allow-origin: https://evil.com" + "allow-credentials: true" là có lỗ hổng

# Xem cờ của cookie phiên
curl -si -X POST https://api.shop.vn/login -d 'u=an&p=...' | grep -i set-cookie

# DevTools → Network: cột "Type" = preflight; tab Console hiện lý do CORS
# DevTools → Application → Cookies: cột HttpOnly, Secure, SameSite`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/http-basics">HTTP cơ bản</a> (header, method),{' '}
        <a href="#/lesson/web-security">Bảo mật web</a> (XSS, CSRF), <a href="#/lesson/auth-session-jwt">Session vs JWT</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'cors-cookies',
  section: 'api',
  order: 712,
  level: 'Junior',
  title: 'Cookie, same-origin & CORS',
  short: 'Cookie & CORS',
  summary:
    'Frontend ở app.shop.vn gọi API ở api.shop.vn bị trình duyệt chặn: same-origin policy, preflight OPTIONS, header Access-Control-Allow-*, cookie SameSite/Secure/HttpOnly và gửi kèm credentials.',
  code: [
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Server: CORS allowlist + cookie phiên (❌ = cấu hình sai)' },
    { name: 'browser.txt', lang: 'text', source: BROWSER_TXT, caption: 'Frontend gọi fetch và các message HTTP trình duyệt gửi/nhận' },
  ],
  inputs: [
    {
      key: 'cors',
      label: 'Cấu hình CORS của server',
      type: 'select',
      options: [
        { value: 'none', label: 'Không cấu hình CORS' },
        { value: 'star', label: 'cors() mặc định → *' },
        { value: 'allow', label: 'Allowlist đúng (app.shop.vn)' },
        { value: 'reflect', label: 'Phản chiếu mọi Origin' },
      ],
    },
    {
      key: 'req',
      label: 'Loại request',
      type: 'select',
      options: [
        { value: 'put', label: 'PUT JSON có cookie' },
        { value: 'get', label: 'GET đơn giản có cookie' },
      ],
    },
    {
      key: 'caller',
      label: 'Trang đang gọi API',
      type: 'select',
      options: [
        { value: 'app', label: 'app.shop.vn (frontend thật)' },
        { value: 'evil', label: 'evil.com (trang lạ)' },
      ],
    },
    {
      key: 'samesite',
      label: 'SameSite của cookie sid',
      type: 'select',
      options: [
        { value: 'lax', label: 'Lax' },
        { value: 'none', label: 'None; Secure' },
      ],
      hint: 'Chỉ khác biệt khi trang gọi ở site khác (evil.com)',
    },
  ],
  defaults: { cors: 'allow', req: 'put', caller: 'app', samesite: 'lax' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'net', label: 'Trình duyệt / cookie' },
    { tone: 'app', label: 'Server, request thật' },
    { tone: 'dns', label: 'Preflight, header Access-Control-*' },
    { tone: 'danger', label: 'Trang lạ / bị chặn / rò rỉ' },
    { tone: 'ok', label: 'Đạt / an toàn' },
  ],
};

export default lesson;
