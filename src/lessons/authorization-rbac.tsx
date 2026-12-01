import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Check = 'authn' | 'role' | 'owner';
type Attack = 'idor' | 'admin' | 'mass';
type St = 'idle' | 'run' | 'pass' | 'fail' | 'skip';
type StageId = 'authn' | 'rbac' | 'handler' | 'db';
type LayerSt = 'off' | 'on' | 'hit' | 'miss';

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
interface Tbl {
  title: string;
  head: string[];
  rows: string[][];
  hl: number[];
  tone: Tone;
}
interface S {
  active: string[];
  st: Record<StageId, { st: St; a: string; b: string }>;
  who: { title: string; sub: string; tone: Tone; line: string };
  pkt: { key: string; at: number; layers: PacketLayer[]; caption: string } | null;
  left: Panel | null;
  mid: Panel | null;
  tables: Tbl[];
  layers: { name: string; st: LayerSt }[];
  verdict: { text: string; tone: Tone };
}

/* ---------------- Code ---------------- */

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'orders.go',
    source: `// orders.go: net/http + pgx. ❌ = bản lỗi, ✅ = bản đúng
func authn(next http.Handler) http.Handler { // AI đang gọi? «authn»
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims, err := verifyJWT(r.Header.Get("Authorization")) «authn»
		if err != nil { http.Error(w, "unauthorized", 401); return } «authn»
		next.ServeHTTP(w, r.WithContext(withUser(r.Context(), claims))) // sub=17 «authn»
	})
}
func require(perm string, h http.HandlerFunc) http.HandlerFunc { // ĐƯỢC làm gì? «require»
	return func(w http.ResponseWriter, r *http.Request) {
		if !perms.Of(r.Context(), user(r).ID).Has(perm) { http.Error(w, "forbidden", 403); return } «require»
		h(w, r)
	}
}
mux.HandleFunc("GET /orders/{id}", require("orders:read", getOrder)) «route»
mux.HandleFunc("POST /admin/refunds", require("refunds:create", createRefund)) «admin»
mux.HandleFunc("PATCH /me", require("profile:update", updateMe))

func getOrder(w http.ResponseWriter, r *http.Request) {
	// ❌ row := db.QueryRow(ctx, "SELECT * FROM orders WHERE id = $1", r.PathValue("id")) «bad»
	row := db.QueryRow(r.Context(), "SELECT * FROM orders WHERE id = $1 AND user_id = $2", «owner»
		r.PathValue("id"), user(r).ID) // user_id lấy từ token, không từ request «owner»
	o, err := scanOrder(row)
	if errors.Is(err, pgx.ErrNoRows) { http.NotFound(w, r); return } // 404, không phải 403 «notfound»
	json.NewEncoder(w).Encode(o)
}

type UpdateMe struct { // ✅ chỉ những trường được phép sửa «dto»
	Name  string \`json:"name"\` «dto»
	Phone string \`json:"phone"\` «dto»
}
func updateMe(w http.ResponseWriter, r *http.Request) {
	// ❌ json.NewDecoder(r.Body).Decode(&u); db.Save(&u) // u là entity User, có cả Role «bindBad»
	var in UpdateMe
	dec := json.NewDecoder(r.Body); dec.DisallowUnknownFields() // gửi "role" → 400 «dto»
	if err := dec.Decode(&in); err != nil { http.Error(w, err.Error(), 400); return } «dto»
	db.Exec(r.Context(), "UPDATE users SET name = $1, phone = $2 WHERE id = $3", in.Name, in.Phone, user(r).ID) «dto»
}
`,
  },
  node: {
    file: 'orders.ts',
    source: `// orders.ts: Express + pg + jose + zod. ❌ = bản lỗi, ✅ = bản đúng
const authn: RequestHandler = async (req, res, next) => {   // AI đang gọi? «authn»
  try {
    const { payload } = await jwtVerify(bearer(req), KEY); «authn»
    req.user = { id: Number(payload.sub), tenantId: Number(payload.tid) }; next(); «authn»
  } catch { res.status(401).end(); } «authn»
};
const requirePerm = (perm: string): RequestHandler => async (req, res, next) => { // ĐƯỢC làm gì? «require»
  if (!(await perms.of(req.user.id)).has(perm)) return res.status(403).end(); «require»
  next();
};
app.use(authn);

app.get("/orders/:id", requirePerm("orders:read"), async (req, res) => { «route»
  // ❌ const { rows } = await db.query("SELECT * FROM orders WHERE id = $1", [req.params.id]); «bad»
  const { rows } = await db.query("SELECT * FROM orders WHERE id = $1 AND user_id = $2", «owner»
    [req.params.id, req.user.id]);   // user_id lấy từ token, không từ request «owner»
  if (rows.length === 0) return res.status(404).end(); // 404, không phải 403 «notfound»
  res.json(rows[0]);
});
app.post("/admin/refunds", requirePerm("refunds:create"), createRefund); «admin»

const UpdateMe = z.object({ name: z.string().max(80), phone: z.string() }).strict(); // ✅ «dto»
app.patch("/me", requirePerm("profile:update"), async (req, res) => {
  // ❌ await User.update(req.body, { where: { id: req.user.id } }); // bind cả "role" «bindBad»
  const p = UpdateMe.safeParse(req.body);     // có "role" → strict báo lỗi «dto»
  if (!p.success) return res.status(400).json(p.error.issues); «dto»
  await db.query("UPDATE users SET name = $1, phone = $2 WHERE id = $3", «dto»
    [p.data.name, p.data.phone, req.user.id]); «dto»
  res.status(204).end();
});
`,
  },
  java: {
    file: 'OrderController.java',
    source: `// Spring Boot + Spring Security + JdbcTemplate. ❌ = bản lỗi, ✅ = bản đúng
@Bean SecurityFilterChain api(HttpSecurity http) throws Exception {
  return http.oauth2ResourceServer(o -> o.jwt(withDefaults()))  // AI đang gọi? «authn»
      .authorizeHttpRequests(a -> a
          .requestMatchers(HttpMethod.POST, "/admin/refunds").hasAuthority("refunds:create") «admin»
          .anyRequest().authenticated()) «authn»
      .build();   // authorities: nạp từ role_permissions theo role của user «require»
}

@RestController
class OrderController {
  @GetMapping("/orders/{id}") «route»
  @PreAuthorize("hasAuthority('orders:read')")    // ĐƯỢC làm gì? «require,route»
  Order get(@PathVariable long id, @AuthenticationPrincipal Jwt jwt) {
    long me = Long.parseLong(jwt.getSubject());   // user_id lấy từ token «owner»
    // ❌ return jdbc.queryForObject("SELECT * FROM orders WHERE id = ?", ORDER, id); «bad»
    return jdbc.query("SELECT * FROM orders WHERE id = ? AND user_id = ?", ORDER, id, me) «owner»
        .stream().findFirst()
        .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND)); // 404, không phải 403 «notfound»
  }

  record UpdateMe(@Size(max = 80) String name, String phone) {}  // ✅ chỉ trường được sửa «dto»
  // ❌ void updateMe(@RequestBody User body) { users.save(body.withId(me)); } // entity có role «bindBad»
  @PatchMapping("/me") @PreAuthorize("hasAuthority('profile:update')")
  void updateMe(@Valid @RequestBody UpdateMe in, @AuthenticationPrincipal Jwt jwt) { // "role" bị bỏ qua «dto»
    jdbc.update("UPDATE users SET name = ?, phone = ? WHERE id = ?", «dto»
        in.name(), in.phone(), Long.parseLong(jwt.getSubject())); «dto»
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: ASP.NET Core minimal API + Dapper. ❌ = bản lỗi, ✅ = bản đúng
builder.Services.AddAuthentication().AddJwtBearer();             // AI đang gọi? «authn»
builder.Services.AddAuthorization(o => {                         // ĐƯỢC làm gì? «require»
    o.AddPolicy("orders:read", p => p.RequireClaim("perm", "orders:read")); «require»
    o.AddPolicy("refunds:create", p => p.RequireClaim("perm", "refunds:create")); «require»
});   // claim "perm": nạp từ role_permissions khi xác thực
var app = builder.Build();
app.UseAuthentication(); app.UseAuthorization(); «authn»

app.MapGet("/orders/{id:long}", async (long id, ClaimsPrincipal user, NpgsqlConnection db) => {
    // ❌ var o = await db.QuerySingleOrDefaultAsync<Order>("SELECT * FROM orders WHERE id = @id", new { id }); «bad»
    var o = await db.QuerySingleOrDefaultAsync<Order>( «owner»
        "SELECT * FROM orders WHERE id = @id AND user_id = @me", new { id, me = user.Id() }); // me từ token «owner»
    return o is null ? Results.NotFound() : Results.Ok(o);       // 404, không phải 403 «notfound»
}).RequireAuthorization("orders:read"); «route»

app.MapPost("/admin/refunds", CreateRefund).RequireAuthorization("refunds:create"); «admin»

// ❌ app.MapPatch("/me", (User body, AppDb ef) => ef.Update(body)) // entity User có cả Role «bindBad»
app.MapPatch("/me", async (UpdateMe input, ClaimsPrincipal user, NpgsqlConnection db) => { «dto»
    await db.ExecuteAsync("UPDATE users SET name = @Name, phone = @Phone WHERE id = @me", «dto»
        new { input.Name, input.Phone, me = user.Id() });       // "role" trong JSON bị bỏ qua «dto»
    return Results.NoContent();
}).RequireAuthorization();
app.Run();

record UpdateMe(string Name, string Phone);                     // ✅ chỉ trường được sửa «dto»
`,
  },
  rust: {
    file: 'orders.rs',
    source: `// orders.rs: axum 0.8 + sqlx. ❌ = bản lỗi, ✅ = bản đúng
impl<S: Send + Sync> FromRequestParts<S> for CurrentUser {    // AI đang gọi? «authn»
    type Rejection = StatusCode;
    async fn from_request_parts(p: &mut Parts, _: &S) -> Result<Self, StatusCode> { «authn»
        verify_jwt(bearer(&p.headers)?).map_err(|_| StatusCode::UNAUTHORIZED) // id, perms «authn»
    }
}
impl CurrentUser {
    fn require(&self, perm: &str) -> Result<(), StatusCode> {  // ĐƯỢC làm gì? «require»
        if self.perms.contains(perm) { Ok(()) } else { Err(StatusCode::FORBIDDEN) } «require»
    }
}
async fn get_order(user: CurrentUser, Path(id): Path<i64>, State(db): State<PgPool>) «route»
    -> Result<Json<Order>, StatusCode> {
    user.require("orders:read")?; «route»
    // ❌ sqlx::query_as("SELECT * FROM orders WHERE id = $1").bind(id) «bad»
    sqlx::query_as::<_, Order>("SELECT * FROM orders WHERE id = $1 AND user_id = $2") «owner»
        .bind(id).bind(user.id)                 // user.id lấy từ token «owner»
        .fetch_optional(&db).await.map_err(internal)?
        .map(Json).ok_or(StatusCode::NOT_FOUND) // 404, không phải 403 «notfound»
}
async fn create_refund(user: CurrentUser, Json(r): Json<RefundReq>) -> Result<StatusCode, StatusCode> { «admin»
    user.require("refunds:create")?; «admin»
    refunds::create(r).await.map(|_| StatusCode::CREATED).map_err(internal)
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]                   // gửi "role" → 422 «dto»
struct UpdateMe { name: String, phone: String } // ✅ chỉ trường được sửa «dto»
// ❌ Json(u): Json<User> rồi UPDATE mọi cột của u, kể cả role «bindBad»
async fn update_me(user: CurrentUser, State(db): State<PgPool>, Json(input): Json<UpdateMe>) -> StatusCode {
    sqlx::query("UPDATE users SET name = $1, phone = $2 WHERE id = $3") «dto»
        .bind(&input.name).bind(&input.phone).bind(user.id).execute(&db).await.ok(); «dto»
    StatusCode::NO_CONTENT
}
`,
  },
};

const SQL = `-- rbac.sql: phân quyền RBAC trong PostgreSQL
CREATE TABLE roles (name text PRIMARY KEY);         -- customer, support, admin
CREATE TABLE permissions (name text PRIMARY KEY);   -- orders:read, refunds:create…
CREATE TABLE role_permissions (
  role       text REFERENCES roles,
  permission text REFERENCES permissions,
  PRIMARY KEY (role, permission)
);
ALTER TABLE users ADD COLUMN role text NOT NULL DEFAULT 'customer' REFERENCES roles;
-- một user cần nhiều role: thay cột này bằng bảng user_roles(user_id, role)
INSERT INTO role_permissions VALUES
  ('customer', 'orders:read'), ('customer', 'profile:update'),
  ('support',  'orders:read:any'),
  ('admin',    'orders:read:any'), ('admin', 'refunds:create'), ('admin', 'users:manage');

-- Quyền của user đang gọi (middleware chạy mỗi request, cache vài giây)
SELECT rp.permission FROM users u
  JOIN role_permissions rp ON rp.role = u.role
 WHERE u.id = $1;

-- ❌ IDOR: chỉ lọc theo id trong URL
SELECT * FROM orders WHERE id = $1;
-- ✅ Sở hữu nằm ngay trong điều kiện; $2 = sub trong token
SELECT * FROM orders WHERE id = $1 AND user_id = $2;

-- Multi-tenant: Row-Level Security là lưới an toàn cuối ở DB
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON orders
  USING (tenant_id = current_setting('app.tenant_id')::bigint);
-- mỗi transaction: SET LOCAL app.tenant_id = '5';  -- tid lấy từ TOKEN
-- app kết nối bằng role KHÔNG phải owner của bảng (owner bỏ qua RLS)
`;

const SRC: Record<string, string> = { 'rbac.sql': SQL };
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

/* ---------------- Dữ liệu ---------------- */

const g = (t: string, tone?: Tone, hl?: boolean): Seg => ({ t, tone, hl });
const row = (...segs: (Seg | string)[]): Seg[] => segs.map((x) => (typeof x === 'string' ? { t: x } : x));
const panel = (title: string, tone: Tone, rows: (Seg[] | string)[]): Panel => ({
  title,
  tone,
  rows: rows.map((r) => (typeof r === 'string' ? [{ t: r }] : r)),
});

const ORDERS = (hl: number[] = [], tone: Tone = 'kernel'): Tbl => ({
  title: 'orders',
  head: ['id', 'user_id', 'total', 'giao tới'],
  rows: [
    ['1001', '17', '350.000', 'Q1'],
    ['1002', '42', '9.900.000', 'Q3'],
    ['1003', '42', '120.000', 'Q3'],
  ],
  hl,
  tone,
});
const USERS = (roleOfAn = 'customer', hl: number[] = [], tone: Tone = 'kernel'): Tbl => ({
  title: 'users',
  head: ['id', 'name', 'role'],
  rows: [
    ['17', 'An', roleOfAn],
    ['42', 'Bình', 'customer'],
    ['1', 'Hà', 'admin'],
  ],
  hl,
  tone,
});
const PERMS = (hl: number[] = [], tone: Tone = 'kernel'): Tbl => ({
  title: 'role_permissions',
  head: ['role', 'permission'],
  rows: [
    ['customer', 'orders:read'],
    ['customer', 'profile:update'],
    ['admin', 'refunds:create'],
  ],
  hl,
  tone,
});
const REFUNDS = (rows: string[][], hl: number[] = []): Tbl => ({
  title: 'refunds',
  head: ['id', 'order', 'amount', 'by'],
  rows,
  hl,
  tone: 'danger',
});

const TOKEN = 'Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIi…';

/* ---------------- Kịch bản ---------------- */

const POS: Record<'client' | StageId, number> = { client: 0, authn: 1, rbac: 2, handler: 3, db: 4 };

function build(inputs: Record<string, unknown>) {
  const check = (['authn', 'role', 'owner'].includes(String(inputs.check)) ? String(inputs.check) : 'authn') as Check;
  const attack = (['idor', 'admin', 'mass'].includes(String(inputs.attack)) ? String(inputs.attack) : 'idor') as Attack;
  const hasRbac = check !== 'authn';
  const hasOwner = check === 'owner';

  const r = recorder<S>({
    active: [],
    st: {
      authn: { st: 'idle', a: 'chờ request', b: '' },
      rbac: hasRbac ? { st: 'idle', a: 'chờ request', b: '' } : { st: 'skip', a: '— không có lớp này', b: '' },
      handler: { st: 'idle', a: 'chờ request', b: '' },
      db: { st: 'idle', a: '3 users, 3 orders', b: '' },
    },
    who: { title: 'An (user 17)', sub: 'role: customer', tone: 'app', line: 'đã đăng nhập' },
    pkt: null,
    left: null,
    mid: null,
    tables: [USERS(), ORDERS()],
    layers: [
      { name: 'Xác thực', st: 'on' },
      { name: 'RBAC', st: hasRbac ? 'on' : 'off' },
      { name: 'Sở hữu', st: hasOwner ? 'on' : 'off' },
      { name: 'DTO', st: hasOwner ? 'on' : 'off' },
    ],
    verdict: { text: 'chưa tấn công', tone: 'muted' },
  });
  type R = typeof r;
  const set = (s: S, id: StageId, st: St, a: string, b = '') => {
    s.st[id] = { st, a, b };
  };
  const layer = (s: S, name: string, st: LayerSt) => {
    const l = s.layers.find((x) => x.name === name);
    if (l) l.st = st;
  };
  const pk = (key: string, at: number, layers: PacketLayer[], caption: string) => ({ key, at, layers, caption });

  const CHECK_ROWS: Record<Check, Seg[][]> = {
    authn: [
      row(g('✓ ', 'ok'), 'token hợp lệ? → cho qua'),
      row(g('✗ ', 'danger'), 'không kiểm tra quyền theo role'),
      row(g('✗ ', 'danger'), 'không kiểm tra bản ghi của ai'),
      row(g('✗ ', 'danger'), 'bind nguyên body vào entity'),
    ],
    role: [
      row(g('✓ ', 'ok'), 'token hợp lệ? → cho qua'),
      row(g('✓ ', 'ok'), 'require("quyền") theo role'),
      row(g('✗ ', 'danger'), 'không kiểm tra bản ghi của ai'),
      row(g('✗ ', 'danger'), 'bind nguyên body vào entity'),
    ],
    owner: [
      row(g('✓ ', 'ok'), 'token hợp lệ? → cho qua'),
      row(g('✓ ', 'ok'), 'require("quyền") theo role'),
      row(g('✓ ', 'ok'), 'WHERE ... AND user_id = sub'),
      row(g('✓ ', 'ok'), 'DTO: chỉ bind trường cho phép'),
    ],
  };
  const ATTACK_ROWS: Record<Attack, Seg[][]> = {
    idor: [row('An sẽ đổi số trong URL:'), row(g('GET /orders/1001', 'app')), row('→ ', g('GET /orders/1002', 'danger', true), ' (của Bình)')],
    admin: [row('An sẽ gọi thẳng API admin:'), row(g('POST /admin/refunds', 'danger', true)), row('{"order_id":1001,"amount":350000}')],
    mass: [row('An sẽ sửa hồ sơ, gửi thêm:'), row(g('PATCH /me', 'app')), row('{"name":"An", ', g('"role":"admin"', 'danger', true), '}')],
  };

  /* ---------- Mở đầu ---------- */
  r.step(
    {
      title: 'Bối cảnh: một shop, ba người dùng',
      note: (
        <>
          <p>
            An (user 17) và Bình (user 42) là khách hàng, Hà là admin. Đơn 1001 của An, đơn 1002 và 1003 của Bình (đơn 1002 trị giá 9,9 triệu,
            có số điện thoại và địa chỉ nhà Bình).
          </p>
          <p>
            API đang chạy chế độ:{' '}
            <b>{check === 'authn' ? 'chỉ kiểm tra đã đăng nhập' : check === 'role' ? 'đăng nhập + kiểm tra quyền theo role (RBAC)' : 'RBAC + kiểm tra sở hữu + chỉ bind trường cho phép'}</b>
            . Đây là ba mức người ta hay gặp trong code thật, từ API viết vội cho tới API đã qua review bảo mật.
          </p>
        </>
      ),
      code: check === 'authn' ? 'server:@authn' : 'server:@route,@require',
      log: log.app(`api mode=${check}; users: An(17,customer) Bình(42,customer) Hà(1,admin)`),
    },
    (s) => {
      s.active = ['client', 'authn', 'rbac', 'handler', 'db'];
      s.left = panel('API đang kiểm tra gì', 'app', CHECK_ROWS[check]);
      s.mid = panel('Kịch bản tấn công', 'danger', ATTACK_ROWS[attack]);
    },
  );

  r.step(
    {
      title: 'Token của An nói gì',
      note: (
        <>
          <p>
            Mọi request của An mang <code>Authorization: Bearer …</code>. Sau khi kiểm chữ ký và hạn dùng, server biết chắc{' '}
            <code>sub = 17</code> và <code>tid = 5</code> (tenant: cửa hàng số 5). Đây là những giá trị <b>duy nhất</b> server được tin về danh
            tính người gọi.
          </p>
          <p>
            Mọi thứ khác trong request (id trong URL, <code>user_id</code> trong body, header <code>X-User-Id</code>) đều do người dùng tự gõ, có
            thể sửa tuỳ ý bằng DevTools hoặc curl. Xem cách token được ký ở bài <a href="#/lesson/auth-session-jwt">Session vs JWT</a>.
          </p>
        </>
      ),
      code: 'server:@authn',
      log: log.os('jwt verify RS256 ok: sub=17 tid=5 exp=+15m'),
    },
    (s) => {
      s.active = ['client'];
      s.who.line = 'token: sub=17, tid=5';
      s.left = panel('Header Authorization', 'net', [
        row('Authorization:'),
        row(g(TOKEN, 'net')),
        '',
        row(g('payload (sau khi kiểm chữ ký):', 'muted')),
        row('{ ', g('"sub": "17"', 'app', true), ','),
        row('  ', g('"tid": 5', 'app', true), ','),
        row('  "exp": 1795922100 }'),
      ]);
      s.mid = panel('Server được tin gì?', 'kernel', [
        row(g('✓ ', 'ok'), 'sub, tid trong token đã ký'),
        row(g('✗ ', 'danger'), 'id trong URL: /orders/', g('1002', 'danger')),
        row(g('✗ ', 'danger'), 'body: {"user_id": 42}'),
        row(g('✗ ', 'danger'), 'header X-User-Id, X-Tenant-Id'),
        row(g('✗ ', 'danger'), 'nút bị ẩn trên giao diện'),
      ]);
    },
  );

  r.step(
    {
      title: 'Xác thực khác phân quyền',
      note: (
        <>
          <p>
            <b>Xác thực</b> (authentication) trả lời "anh là ai?": sai thì <code>401 Unauthorized</code> (tên gọi lịch sử, thực chất là
            "chưa xác thực"). <b>Phân quyền</b> (authorization) trả lời "anh được làm gì, với bản ghi nào?": sai thì <code>403 Forbidden</code>{' '}
            hoặc <code>404</code>.
          </p>
          <p>
            Phân quyền có ba tầng, khớp với ba lỗi đứng đầu OWASP API Security Top 10: <b>endpoint</b> nào (thiếu thì bị gọi API admin), <b>bản
            ghi</b> nào (thiếu thì IDOR/BOLA, lỗi số 1), <b>trường</b> nào (thiếu thì mass assignment). Bài này đi qua cả ba.
          </p>
        </>
      ),
      code: 'server:@authn,@require',
      log: log.app('authn → 401 | authz: endpoint → 403, object → 404, field → 400'),
    },
    (s) => {
      s.active = ['authn', 'rbac', 'handler'];
      s.mid = panel('Ba tầng phân quyền', 'kernel', [
        row(g('Xác thực', 'app', true), '  anh là ai?      → 401'),
        '',
        row(g('Phân quyền:', 'dns', true)),
        row(g('endpoint', 'dns'), '  POST /admin/... → 403'),
        row(g('  ', 'muted'), g('RBAC: role có quyền này?', 'muted')),
        row(g('bản ghi ', 'dns'), '  đơn 1002 của ai? → 404'),
        row(g('  ', 'muted'), g('IDOR / BOLA: OWASP API #1', 'muted')),
        row(g('trường  ', 'dns'), '  được sửa role?  → 400'),
        row(g('  ', 'muted'), g('mass assignment', 'muted')),
      ]);
      s.left = panel('Pipeline của request', 'app', [
        row(g('1. ', 'app'), 'Xác thực: verify token'),
        row(g('2. ', 'dns'), 'RBAC: ', hasRbac ? g('có', 'ok') : g('KHÔNG CÓ', 'danger', true)),
        row(g('3. ', 'kernel'), 'Handler + truy vấn:'),
        row('   lọc sở hữu: ', hasOwner ? g('có', 'ok') : g('KHÔNG', 'danger', true)),
        row('   bind trường: ', hasOwner ? g('DTO', 'ok') : g('cả body', 'danger', true)),
      ]);
    },
  );

  if (attack === 'idor') buildIdor(r);
  else if (attack === 'admin') buildAdmin(r);
  else buildMass(r);

  /* ---------- IDOR ---------- */
  function buildIdor(r: R) {
    const leak = !hasOwner;
    r.step(
      {
        title: 'Dùng bình thường: An xem đơn 1001',
        note: (
          <p>
            An mở trang "Đơn của tôi", frontend gọi <code>GET /orders/1001</code>. Mọi chế độ đều trả đúng đơn của An: lỗi IDOR không bao giờ lộ ra
            khi người dùng làm đúng như giao diện cho phép. Test thủ công, test E2E đều xanh.
          </p>
        ),
        code: hasOwner ? 'server:@owner' : 'server:@bad',
        log: [log.net('GET /orders/1001  sub=17'), log.ok('200 {"id":1001,"user_id":17,"total":350000}')],
      },
      (s) => {
        s.active = ['client', 'db'];
        s.pkt = pk('ok', POS.db, [{ text: 'GET /orders/1001', tone: 'app' }], 'đơn của chính An');
        s.tables = [USERS(), ORDERS([0], 'ok')];
        s.left = panel('Request → response', 'app', [row(g('GET /orders/1001', 'app')), row(g('→ 200 OK', 'ok')), row('{"id":1001,"user_id":17,'), row(' "total":350000}')]);
      },
    );

    r.step(
      {
        title: 'An đổi 1001 thành 1002',
        note: (
          <>
            <p>
              An tò mò, sửa URL thành <code>/orders/1002</code> (hoặc bấm "Edit and Resend" trong DevTools). Không cần công cụ hack nào: đây là{' '}
              <b>IDOR</b> (Insecure Direct Object Reference), OWASP gọi là <b>BOLA</b> (Broken Object Level Authorization), lỗi số 1 của API.
            </p>
            <p className="muted">Token vẫn là token thật của An. Không có gì "bất thường" trong request này ngoài một con số.</p>
          </>
        ),
        code: hasOwner ? 'server:@route' : 'server:@bad',
        log: log.net('GET /orders/1002  Authorization: Bearer …(sub=17)'),
      },
      (s) => {
        s.active = ['client'];
        s.pkt = pk('idor', POS.client, [{ text: 'GET /orders/1002', tone: 'danger' }], 'token thật của An');
        s.tables = [USERS(), ORDERS()];
        s.verdict = { text: 'đang tấn công', tone: 'danger' };
        s.left = panel('Request', 'danger', [row('GET /orders/', g('1002', 'danger', true), ' HTTP/1.1'), row('Host: api.shop.vn'), row('Authorization:'), row(g(TOKEN, 'net'))]);
      },
    );

    r.step(
      {
        title: 'Lớp 1, xác thực: token hợp lệ',
        note: (
          <p>
            Chữ ký đúng, chưa hết hạn: đây đúng là An. Xác thực <b>đã làm đúng việc của nó</b>, và việc của nó dừng ở đó. Nó không biết, và không
            có nhiệm vụ biết, đơn 1002 là của ai.{' '}
            {check === 'authn' && 'Ở chế độ hiện tại, đây là lớp kiểm tra duy nhất: qua được là vào thẳng handler.'}
          </p>
        ),
        code: 'server:@authn',
        log: log.ok('authn: sub=17 ✓'),
      },
      (s) => {
        s.active = ['authn'];
        s.pkt = pk('idor', POS.authn, [{ text: 'GET /orders/1002', tone: 'danger' }], 'sub=17');
        set(s, 'authn', 'pass', '✓ token hợp lệ', 'sub = 17');
        layer(s, 'Xác thực', 'miss');
      },
    );

    r.step(
      {
        title: hasRbac ? 'Lớp 2, RBAC: customer được đọc đơn hàng' : 'Lớp 2, RBAC: không có',
        note: hasRbac ? (
          <>
            <p>
              Middleware tra quyền của role <code>customer</code>: có <code>orders:read</code>, cho qua. Đúng thôi: khách hàng <b>được</b> xem
              đơn hàng, nếu không thì trang "Đơn của tôi" đã hỏng.
            </p>
            <p>
              RBAC trả lời câu hỏi về <b>loại</b> người dùng và <b>loại</b> hành động ("customer có được đọc orders không"), không trả lời câu
              hỏi về <b>bản ghi cụ thể</b> ("đơn 1002 có phải của user 17 không"). Đó là lý do RBAC một mình không chặn được IDOR.
            </p>
          </>
        ) : (
          <p>Chế độ "chỉ xác thực" không có lớp kiểm tra quyền nào. Request đi thẳng vào handler.</p>
        ),
        code: hasRbac ? range('rbac.sql', 'SELECT rp.permission', 'WHERE u.id = $1') : 'server:@route',
        log: hasRbac ? log.ok('rbac: customer has orders:read ✓') : log.os('rbac: (không có)'),
      },
      (s) => {
        s.active = ['rbac'];
        s.pkt = pk('idor', POS.rbac, [{ text: 'GET /orders/1002', tone: 'danger' }], hasRbac ? 'orders:read ✓' : 'không kiểm tra');
        if (hasRbac) {
          set(s, 'rbac', 'pass', '✓ orders:read', 'role customer có');
          layer(s, 'RBAC', 'miss');
          s.tables = [USERS('customer', [0]), PERMS([0], 'dns')];
          s.mid = panel('Truy vấn quyền', 'dns', [
            row('SELECT rp.permission'),
            row('  FROM users u JOIN role_permissions'),
            row('  rp ON rp.role = u.role'),
            row(' WHERE u.id = ', g('17', 'app', true)),
            row('→ ', g('orders:read', 'ok', true), ', profile:update'),
            '',
            row('cần orders:read → ', g('cho qua', 'ok')),
            row(g('(không biết đơn 1002 của ai)', 'muted')),
          ]);
        }
      },
    );

    r.step(
      {
        title: hasOwner ? 'Handler: WHERE id = 1002 AND user_id = 17' : 'Handler: SELECT … WHERE id = 1002',
        note: hasOwner ? (
          <>
            <p>
              Điều kiện sở hữu nằm <b>ngay trong truy vấn</b>: <code>user_id = $2</code> với <code>$2</code> lấy từ token, không từ request.
              Postgres tìm đơn 1002, thấy <code>user_id = 42 ≠ 17</code>, trả 0 dòng.
            </p>
            <p className="muted">
              Không cần thêm một câu if nào. Không có cách nào để An "lách" vì An không sửa được <code>sub</code> trong token đã ký.
            </p>
          </>
        ) : (
          <p>
            Handler lấy id từ URL rồi truy vấn <code>WHERE id = $1</code>. Postgres làm đúng như được bảo: trả về đơn 1002 của Bình. Không dòng
            code nào hỏi "đơn này của ai".
          </p>
        ),
        code: hasOwner ? 'server:@owner' : 'server:@bad',
        log: hasOwner ? log.ok('SELECT … WHERE id=1002 AND user_id=17 → 0 rows') : log.warn('SELECT … WHERE id=1002 → 1 row (user_id=42)'),
      },
      (s) => {
        s.active = ['handler', 'db'];
        s.pkt = pk('idor', POS.db, [{ text: 'SELECT id=1002', tone: 'kernel' }], hasOwner ? 'AND user_id=17' : 'không lọc chủ');
        set(s, 'handler', 'run', hasOwner ? 'WHERE … user_id=17' : 'WHERE id = 1002', 'id lấy từ URL');
        set(s, 'db', hasOwner ? 'pass' : 'fail', hasOwner ? '0 dòng' : '1 dòng: user 42', hasOwner ? 'không thấy' : 'đơn của Bình');
        s.tables = [USERS('customer', [1], hasOwner ? 'kernel' : 'danger'), ORDERS([1], hasOwner ? 'kernel' : 'danger')];
        if (hasOwner) layer(s, 'Sở hữu', 'hit');
        s.mid = panel('SQL thật sự chạy', hasOwner ? 'ok' : 'danger', hasOwner
          ? [
              row('SELECT * FROM orders'),
              row(' WHERE id = ', g('$1', 'dns'), ' AND user_id = ', g('$2', 'dns', true)),
              row(g('$1', 'dns'), ' = 1002  ', g('(URL)', 'muted')),
              row(g('$2', 'dns'), ' = 17    ', g('(token)', 'ok')),
              '',
              row('đơn 1002: user_id = 42 ≠ 17'),
              row('→ ', g('0 dòng', 'ok', true)),
            ]
          : [row('SELECT * FROM orders'), row(' WHERE id = ', g('$1', 'dns')), row(g('$1', 'dns'), ' = 1002  ', g('(URL)', 'muted')), '', row('→ ', g('1 dòng: đơn của Bình', 'danger', true))]);
      },
    );

    r.step(
      {
        title: hasOwner ? '404 Not Found' : '200 OK: dữ liệu của Bình',
        note: hasOwner ? (
          <p>
            Không có dòng nào nên handler trả <code>404</code>. Với An, đơn 1002 "không tồn tại", giống hệt khi gõ một id không có thật. An không
            học được gì: kể cả việc đơn 1002 có tồn tại hay không.
          </p>
        ) : (
          <p>
            An nhận về đầy đủ đơn của Bình: số tiền, số điện thoại, địa chỉ nhà. Với dữ liệu cá nhân, đây là sự cố phải báo cáo theo quy định
            bảo vệ dữ liệu cá nhân. Và An chỉ mới thử một số.
          </p>
        ),
        code: hasOwner ? 'server:@notfound' : 'server:@bad',
        log: hasOwner ? log.ok('← 404 Not Found') : log.warn('← 200 {"id":1002,"user_id":42,"phone":"0912…","address":"45 Hai Bà Trưng"}'),
      },
      (s) => {
        s.active = ['client'];
        s.pkt = pk('idor', POS.client, [{ text: hasOwner ? '404' : '200 + đơn 1002', tone: hasOwner ? 'ok' : 'danger' }], hasOwner ? 'không tồn tại' : 'dữ liệu của Bình');
        set(s, 'handler', hasOwner ? 'pass' : 'fail', hasOwner ? '→ 404' : '→ 200 OK', hasOwner ? 'không lộ gì' : 'trả đơn của Bình');
        s.verdict = leak ? { text: 'LỘ dữ liệu của Bình', tone: 'danger' } : { text: 'chặn được: 404', tone: 'ok' };
        s.who.line = leak ? 'đọc được đơn 1002!' : 'nhận 404';
        s.who.tone = leak ? 'danger' : 'app';
        s.left = panel('Response', leak ? 'danger' : 'ok', leak
          ? [row(g('HTTP/1.1 200 OK', 'danger')), row('{"id":1002, "user_id":42,'), row(' "total":9900000,'), row(' "phone":', g('"0912 777 041"', 'danger', true), ','), row(' "address":', g('"45 Hai Bà Trưng, Q3"', 'danger', true), '}')]
          : [row(g('HTTP/1.1 404 Not Found', 'ok')), row('{"error":"not found"}')]);
      },
    );

    r.step(
      {
        title: leak ? 'Một vòng lặp lấy cả bảng orders' : 'Kẻ dò quét chỉ nhận một chuỗi 404',
        note: leak ? (
          <>
            <p>
              id tăng dần nên đoán được hết. Một script <code>for id in 1..100000</code> ở 50 request/giây lấy xong 100.000 đơn trong khoảng 33
              phút, bằng một tài khoản khách hàng bình thường, qua đúng API của bạn. Trong log chỉ thấy toàn <code>200 OK</code>.
            </p>
            <p>
              Rate limit làm chậm việc này nhưng không sửa được nó: 1 request/giây vẫn ra 86.400 đơn mỗi ngày. Thứ duy nhất sửa được là kiểm tra
              sở hữu.
            </p>
          </>
        ) : (
          <>
            <p>
              Script dò 100.000 id chỉ lấy được những đơn của chính An. Phần còn lại là một chuỗi <code>404</code> dài: đây lại là{' '}
              <b>tín hiệu tốt</b> để phát hiện. Một user bình thường hiếm khi gặp quá vài 404; hàng trăm 404 liên tiếp từ cùng một sub là dấu
              hiệu dò quét, đáng để cảnh báo và rate limit (xem <a href="#/lesson/rate-limiting">Rate limiting</a>).
            </p>
          </>
        ),
        code: hasOwner ? 'server:@notfound' : 'server:@bad',
        log: leak ? [log.warn('GET /orders/1003 200'), log.warn('GET /orders/1004 200'), log.warn('… 100000 đơn / 33 phút')] : [log.ok('GET /orders/1003 404'), log.ok('GET /orders/1004 404'), log.warn('alert: sub=17 có 300 lần 404 trong 1 phút')],
      },
      (s) => {
        s.active = ['client', 'authn', 'rbac', 'handler', 'db'];
        s.pkt = null;
        s.tables = [USERS('customer', leak ? [1] : [], leak ? 'danger' : 'kernel'), ORDERS(leak ? [1, 2] : [0], leak ? 'danger' : 'ok')];
        s.mid = panel('Access log', leak ? 'danger' : 'ok', [
          row('sub=17 GET /orders/1001  ', g('200', 'ok')),
          row('sub=17 GET /orders/1002  ', leak ? g('200', 'danger') : g('404', 'muted')),
          row('sub=17 GET /orders/1003  ', leak ? g('200', 'danger') : g('404', 'muted')),
          row('sub=17 GET /orders/1004  ', leak ? g('200', 'danger') : g('404', 'muted')),
          row(g('… 50 request/giây …', 'muted')),
          '',
          leak ? row(g('100.000 đơn ≈ 2.000 s ≈ 33 phút', 'danger', true)) : row(g('cảnh báo: nhiều 404 từ một user', 'dns', true)),
        ]);
      },
    );

    r.step(
      {
        title: 'Đổi id sang UUID có phải là sửa không?',
        note: (
          <>
            <p>
              Không. UUID làm id <b>khó đoán</b>, nên chặn được vòng lặp đếm số, nhưng không phải phân quyền. id vẫn bị lộ qua URL chia sẻ, email
              thông báo, log, Referer, ảnh chụp màn hình, API khác trả về (danh sách bình luận chứa order_id…). Ai có id là đọc được.
            </p>
            <p>
              UUID (hay id ngẫu nhiên) là lớp phòng thủ <b>thêm</b>, hợp lý cho id công khai. Nhưng kiểm tra sở hữu phải có ở mọi endpoint, kể cả
              khi id là UUID.
            </p>
          </>
        ),
        code: hasOwner ? 'server:@owner' : 'server:@bad',
        log: log.app('id khó đoán ≠ có quyền'),
      },
      (s) => {
        s.active = ['handler'];
        s.mid = panel('UUID: chặn gì, không chặn gì', 'kernel', [
          row(g('✓ ', 'ok'), 'chặn đếm 1001, 1002, 1003…'),
          row(g('✓ ', 'ok'), 'không lộ số lượng đơn/ngày'),
          row(g('✗ ', 'danger'), 'id lộ qua link chia sẻ, email'),
          row(g('✗ ', 'danger'), 'id lộ qua log, Referer'),
          row(g('✗ ', 'danger'), 'API khác trả về order_id'),
          '',
          row('→ vẫn cần ', g('AND user_id = $2', 'ok', true)),
        ]);
      },
    );

    r.step(
      {
        title: '404 hay 403?',
        note: (
          <>
            <p>
              Với bản ghi của người khác, trả <code>404</code> thay vì <code>403</code>. <code>403</code> nói "đơn 1002 có tồn tại, chỉ là không
              phải của anh": kẻ dò quét vẫn đếm được có bao nhiêu đơn, id nào đang dùng. <code>404</code> không để lộ gì. GitHub làm đúng như vậy
              với repo private.
            </p>
            <p>
              <code>403</code> vẫn đúng chỗ cho tầng endpoint: customer gọi <code>/admin/refunds</code> thì biết endpoint đó tồn tại cũng không sao,
              trả 403 rõ ràng giúp debug.
            </p>
          </>
        ),
        code: 'server:@notfound',
        log: log.app('object-level → 404; function-level → 403'),
      },
      (s) => {
        s.mid = panel('Chọn mã lỗi', 'kernel', [
          row(g('401', 'app', true), ' chưa xác thực / token hỏng'),
          row(g('403', 'dns', true), ' biết anh là ai, endpoint'),
          row('    này không dành cho role của anh'),
          row(g('404', 'ok', true), ' bản ghi không tồn tại'),
          row('    HOẶC không phải của anh'),
          '',
          row(g('Đừng để 403/404 khác nhau cho', 'muted')),
          row(g('"có nhưng không phải của anh".', 'muted')),
        ]);
      },
    );

    r.step(
      {
        title: 'Lọc trong truy vấn, không phải sau truy vấn',
        note: (
          <>
            <p>
              Cách khác là lấy bản ghi rồi <code>if (order.userId !== me) return 404</code>. Đúng, nhưng dễ quên: endpoint thứ 31 viết vội sẽ thiếu
              dòng if đó. Đưa điều kiện vào <code>WHERE</code> (hoặc một repository luôn nhận <code>userId</code>) làm cho cách đúng là cách
              duy nhất để lấy dữ liệu.
            </p>
            <p>
              Nó còn tự đúng với endpoint danh sách: <code>GET /orders?status=paid</code> lọc <code>user_id</code> thì không bao giờ trả lẫn đơn
              người khác, còn kiểm tra sau truy vấn phải lặp qua từng dòng. Nhớ đánh index <code>(user_id, id)</code> hoặc đã có khoá chính{' '}
              <code>id</code> là đủ nhanh.
            </p>
          </>
        ),
        code: range('rbac.sql', '-- ❌ IDOR', 'AND user_id = $2;'),
        log: log.app('repo.findOrder(userId, id) — không có findOrder(id)'),
      },
      (s) => {
        s.active = ['handler', 'db'];
        s.mid = panel('Hai cách kiểm tra sở hữu', 'kernel', [
          row(g('Sau truy vấn (dễ quên):', 'danger')),
          row('o = find(id)'),
          row('if o.user_id != me: 404'),
          '',
          row(g('Trong truy vấn (khó sai):', 'ok')),
          row('find(id, me)'),
          row('  WHERE id=$1 AND user_id=$2'),
        ]);
      },
    );
  }

  /* ---------- Gọi endpoint admin ---------- */
  function buildAdmin(r: R) {
    const pass = !hasRbac;
    r.step(
      {
        title: 'Nút "Hoàn tiền" bị ẩn, endpoint thì không',
        note: (
          <>
            <p>
              Giao diện chỉ hiện nút "Hoàn tiền" cho admin. Nhưng bundle JavaScript tải về máy An chứa toàn bộ code, kể cả{' '}
              <code>{"fetch('/admin/refunds', …)"}</code>. Mở DevTools → Sources, tìm chữ "admin" là thấy. Ẩn nút là trải nghiệm người dùng, không
              phải bảo mật.
            </p>
            <p>
              Đây là lỗi phân quyền ở tầng <b>endpoint</b> (OWASP gọi là BFLA, Broken Function Level Authorization): leo quyền <b>dọc</b>, từ
              customer lên admin.
            </p>
          </>
        ),
        code: 'server:@admin',
        log: log.app('main.3f9a.js: fetch("/admin/refunds", { method: "POST", … })'),
      },
      (s) => {
        s.active = ['client'];
        s.left = panel('main.3f9a.js (bundle frontend)', 'muted', [
          row(g('// chỉ render khi user.role === "admin"', 'muted')),
          row('function refund(orderId, amount) {'),
          row('  return fetch(', g('"/admin/refunds"', 'danger', true), ', {'),
          row('    method: "POST",'),
          row('    body: JSON.stringify(...) })'),
          row('}'),
        ]);
      },
    );

    r.step(
      {
        title: 'An tự gửi POST /admin/refunds',
        note: (
          <p>
            An dùng chính token của mình, gửi yêu cầu hoàn 350.000 đ cho đơn 1001 (đơn đã nhận hàng, không có lý do hoàn). Nếu thành công, tiền
            về thẻ của An mà không ai duyệt.
          </p>
        ),
        code: 'server:@admin',
        log: log.net('POST /admin/refunds {"order_id":1001,"amount":350000}  sub=17'),
      },
      (s) => {
        s.pkt = pk('adm', POS.client, [{ text: 'POST /admin/refunds', tone: 'danger' }], 'token của An');
        s.verdict = { text: 'đang tấn công', tone: 'danger' };
        s.left = panel('Request', 'danger', [
          row(g('POST /admin/refunds', 'danger', true), ' HTTP/1.1'),
          row('Authorization:'),
          row(g(TOKEN, 'net')),
          row('Content-Type: application/json'),
          '',
          row('{"order_id":1001,'),
          row(' "amount":350000}'),
        ]);
      },
    );

    r.step(
      {
        title: 'Lớp 1, xác thực: hợp lệ',
        note: (
          <p>
            Token thật, An thật. Xác thực qua. {pass ? 'Ở chế độ "chỉ xác thực", đây là tất cả những gì API kiểm tra: mọi user đăng nhập đều gọi được mọi endpoint, kể cả /admin.' : 'Giờ tới lượt lớp quyết định An có được làm việc này không.'}
          </p>
        ),
        code: 'server:@authn',
        log: log.ok('authn: sub=17 ✓'),
      },
      (s) => {
        s.active = ['authn'];
        s.pkt = pk('adm', POS.authn, [{ text: 'POST /admin/refunds', tone: 'danger' }], 'sub=17');
        set(s, 'authn', 'pass', '✓ token hợp lệ', 'sub = 17');
        layer(s, 'Xác thực', 'miss');
      },
    );

    r.step(
      {
        title: hasRbac ? 'Lớp 2, RBAC: customer không có refunds:create → 403' : 'Lớp 2: không có, request vào thẳng handler',
        note: hasRbac ? (
          <>
            <p>
              Route <code>/admin/refunds</code> được gắn <code>require("refunds:create")</code>. Middleware tra quyền của role <code>customer</code>:
              chỉ có <code>orders:read</code> và <code>profile:update</code>. Thiếu quyền, trả <code>403 Forbidden</code> ngay, handler không
              chạy dòng nào.
            </p>
            <p className="muted">
              Code kiểm tra <b>quyền</b> (refunds:create), không kiểm tra <b>tên role</b> (role == "admin"). Khi cần thêm role "kế toán" được hoàn
              tiền, chỉ thêm một dòng vào bảng role_permissions, không sửa code.
            </p>
          </>
        ) : (
          <p>
            Không có lớp phân quyền nào. Handler hoàn tiền tin rằng "ai gọi được tới đây chắc là admin", vì giao diện chỉ hiện nút cho admin.
          </p>
        ),
        code: hasRbac ? 'server:@admin,@require' : 'server:@admin',
        log: hasRbac ? log.warn('rbac: customer lacks refunds:create → 403') : log.os('rbac: (không có)'),
      },
      (s) => {
        s.active = ['rbac'];
        s.pkt = pk('adm', POS.rbac, [{ text: 'POST /admin/refunds', tone: 'danger' }], hasRbac ? 'cần refunds:create' : 'không kiểm tra');
        if (hasRbac) {
          set(s, 'rbac', 'fail', '✗ thiếu quyền', 'refunds:create → 403');
          layer(s, 'RBAC', 'hit');
          s.tables = [USERS('customer', [0]), PERMS([0, 1, 2], 'dns')];
          s.mid = panel('Truy vấn quyền', 'dns', [
            row('quyền của user 17 (customer):'),
            row('  orders:read'),
            row('  profile:update'),
            '',
            row('cần: ', g('refunds:create', 'danger', true)),
            row('→ ', g('403 Forbidden', 'ok', true)),
          ]);
        }
      },
    );

    r.step(
      {
        title: pass ? 'Handler hoàn tiền: 201 Created' : 'An nhận 403, không có gì xảy ra',
        note: pass ? (
          <p>
            Handler ghi một dòng vào bảng <code>refunds</code> và gọi cổng thanh toán hoàn 350.000 đ. Trong log, đây là một request hoàn tiền
            hoàn toàn bình thường, khác mỗi <code>by = 17</code> thay vì một admin.
          </p>
        ) : (
          <p>
            Handler không chạy, bảng <code>refunds</code> không đổi. Ghi lại sự kiện này vào audit log: một customer gọi endpoint admin không phải
            do bấm nhầm, đáng để xem xét.
          </p>
        ),
        code: pass ? 'server:@admin' : 'server:@require',
        log: pass ? log.warn('INSERT refunds(order=1001, amount=350000, by=17) → 201') : log.ok('← 403 Forbidden; audit: sub=17 POST /admin/refunds denied'),
      },
      (s) => {
        s.active = pass ? ['handler', 'db', 'client'] : ['client'];
        s.pkt = pk('adm', POS.client, [{ text: pass ? '201 Created' : '403 Forbidden', tone: pass ? 'danger' : 'ok' }], pass ? 'đã hoàn tiền' : 'bị từ chối');
        if (pass) {
          set(s, 'handler', 'fail', '✗ INSERT refunds', '→ 201 Created');
          set(s, 'db', 'fail', 'refunds +1 dòng', 'by = 17 (customer)');
          s.tables = [USERS('customer', [0], 'danger'), REFUNDS([['r1', '1001', '350.000', '17']], [0])];
        } else s.tables = [USERS(), REFUNDS([])];
        s.verdict = pass ? { text: 'customer đã hoàn tiền', tone: 'danger' } : { text: 'chặn được: 403', tone: 'ok' };
        s.who.line = pass ? 'nhận 350.000 đ!' : 'nhận 403';
        s.who.tone = pass ? 'danger' : 'app';
        s.left = panel('Response', pass ? 'danger' : 'ok', pass ? [row(g('HTTP/1.1 201 Created', 'danger')), row('{"refund_id":"r1","status":"ok"}')] : [row(g('HTTP/1.1 403 Forbidden', 'ok')), row('{"error":"forbidden"}')]);
      },
    );

    r.step(
      {
        title: 'Bảng RBAC trong PostgreSQL',
        note: (
          <>
            <p>
              RBAC (Role-Based Access Control) gồm ba khái niệm: <b>permission</b> là một hành động cụ thể (<code>refunds:create</code>),{' '}
              <b>role</b> là một nhóm permission, user được gán role. Code chỉ hỏi permission.
            </p>
            <p>
              Truy vấn quyền chạy ở mọi request nên cần nhanh: kết quả nhỏ (vài chục dòng), cache theo user vài giây trong bộ nhớ hoặc Redis. Một
              user cần nhiều role (vừa customer vừa support) thì thay cột <code>role</code> bằng bảng <code>user_roles</code>.
            </p>
          </>
        ),
        code: range('rbac.sql', 'CREATE TABLE roles', "('admin',    'orders:read:any')"),
        log: log.app('roles ← role_permissions → permissions'),
      },
      (s) => {
        s.active = ['db'];
        s.pkt = null;
        s.tables = [USERS(), PERMS([2], 'dns')];
        s.mid = panel('Mô hình RBAC', 'dns', [
          row(g('user', 'app'), ' ──có──▶ ', g('role', 'dns', true)),
          row(g('role', 'dns'), ' ──gồm──▶ ', g('permission', 'kernel', true)),
          '',
          row('An   → customer'),
          row('Hà   → admin'),
          row('admin → refunds:create, …'),
          '',
          row(g('code: require("refunds:create")', 'ok')),
          row(g('không: if role == "admin"', 'danger')),
        ]);
      },
    );

    r.step(
      {
        title: 'Hà (admin) gọi cùng endpoint',
        note: (
          <>
            <p>
              Cùng request đó từ Hà: role admin có <code>refunds:create</code>, đi qua, hoàn tiền hợp lệ. Hệ thống phân biệt An với Hà chỉ bằng{' '}
              <code>sub</code> trong token và một lần tra bảng quyền.
            </p>
            <p className="muted">
              Mọi lần gọi endpoint admin, thành công hay bị từ chối, đều nên vào audit log: ai, làm gì, trên bản ghi nào, kết quả. Khi có tranh
              chấp "ai đã hoàn tiền đơn này", log ứng dụng thường đã bị xoay vòng mất; audit log thì giữ lâu.
            </p>
          </>
        ),
        code: 'server:@require',
        log: [log.ok('sub=1 (admin) POST /admin/refunds → 201'), log.os('audit: actor=1 refund.create order=1001 amount=350000 ok')],
      },
      (s) => {
        s.active = ['client', 'authn', 'rbac', 'handler'];
        s.who = { title: 'Hà (user 1)', sub: 'role: admin', tone: 'ok', line: 'token: sub=1' };
        set(s, 'authn', 'pass', '✓ token hợp lệ', 'sub = 1');
        if (hasRbac) set(s, 'rbac', 'pass', '✓ refunds:create', 'role admin có');
        set(s, 'handler', 'pass', '✓ hoàn tiền hợp lệ', '→ 201');
        s.tables = [USERS('customer', [2], 'ok'), PERMS([2], 'ok')];
        s.pkt = pk('hà', POS.handler, [{ text: 'POST /admin/refunds', tone: 'ok' }], 'admin thật');
        s.mid = panel('audit_log', 'ok', [
          row(g('10:31 actor=17 refund.create', 'danger')),
          row('  order=1001 → ', hasRbac ? g('denied 403', 'ok') : g('ok 201', 'danger')),
          row(g('10:35 actor=1  refund.create', 'ok')),
          row('  order=1001 → ', g('ok 201', 'ok')),
        ]);
      },
    );

    r.step(
      {
        title: 'Quyền nằm trong token: nhanh nhưng có thể đã cũ',
        note: (
          <>
            <p>
              Để khỏi tra DB mỗi request, nhiều hệ nhét danh sách quyền vào JWT lúc đăng nhập. Nhanh, nhưng khi Hà bị thu hồi quyền admin lúc
              10:40, token phát lúc 10:30 vẫn mang <code>refunds:create</code> tới khi hết hạn lúc 10:45. Trong 5 phút đó Hà vẫn hoàn tiền được.
            </p>
            <p>
              Cân bằng thường dùng: access token ngắn (5–15 phút) cho quyền thông thường; với hành động nguy hiểm (hoàn tiền, đổi role, xoá dữ
              liệu) thì tra quyền từ DB hoặc cache có xoá chủ động ngay lúc đổi role.
            </p>
          </>
        ),
        code: range('rbac.sql', 'SELECT rp.permission', 'WHERE u.id = $1'),
        log: log.warn('10:40 revoke admin(user=1); token cũ còn hạn tới 10:45'),
      },
      (s) => {
        s.active = ['authn', 'rbac', 'db'];
        s.pkt = null;
        s.mid = panel('Quyền lấy từ đâu?', 'kernel', [
          row(g('trong JWT', 'dns', true)),
          row('  + không tốn truy vấn'),
          row('  − cũ tới khi token hết hạn'),
          row(g('tra DB / cache mỗi request', 'kernel', true)),
          row('  + thu hồi có hiệu lực ngay'),
          row('  − thêm ~1 ms (cache) mỗi request'),
          '',
          row(g('10:30 phát token (admin)', 'muted')),
          row(g('10:40 thu hồi admin', 'danger')),
          row(g('10:45 token hết hạn', 'muted')),
        ]);
      },
    );

    r.step(
      {
        title: 'Leo quyền dọc và leo quyền ngang',
        note: (
          <>
            <p>
              Gọi được API admin là leo quyền <b>dọc</b>: từ vai trò thấp lên vai trò cao. RBAC ở tầng endpoint chặn được kiểu này. Leo quyền{' '}
              <b>ngang</b> là cùng vai trò nhưng chạm vào dữ liệu của người khác (An đọc đơn của Bình, IDOR): RBAC không chặn được, cần kiểm tra
              sở hữu. Đổi Inputs sang "IDOR" để thấy.
            </p>
            <p className="muted">
              Endpoint admin cũng có leo quyền ngang: admin cửa hàng 5 hoàn tiền đơn của cửa hàng 9. Vì vậy truy vấn của admin vẫn phải lọc theo
              tenant.
            </p>
          </>
        ),
        code: 'server:@admin,@owner',
        log: log.app('vertical: customer→admin (RBAC) | horizontal: user→user khác (ownership)'),
      },
      (s) => {
        s.active = ['rbac', 'handler'];
        s.pkt = null;
        // quay lại kết quả của An
        s.who = { title: 'An (user 17)', sub: 'role: customer', tone: pass ? 'danger' : 'app', line: pass ? 'đã hoàn tiền' : 'nhận 403' };
        set(s, 'authn', 'pass', '✓ token hợp lệ', 'sub = 17');
        if (hasRbac) set(s, 'rbac', 'fail', '✗ thiếu quyền', 'refunds:create → 403');
        set(s, 'handler', pass ? 'fail' : 'idle', pass ? '✗ INSERT refunds' : 'không chạy', pass ? '→ 201 Created' : '');
        set(s, 'db', pass ? 'fail' : 'idle', pass ? 'refunds +1 dòng' : '3 users, 3 orders', pass ? 'by = 17 (customer)' : '');
        s.tables = pass ? [USERS('customer', [0], 'danger'), REFUNDS([['r1', '1001', '350.000', '17']], [0])] : [USERS(), PERMS()];
        s.mid = panel('Hai hướng leo quyền', 'kernel', [
          row(g('Dọc', 'danger', true), ': customer → admin'),
          row('  POST /admin/refunds'),
          row('  chặn bởi: ', g('RBAC (403)', 'dns')),
          '',
          row(g('Ngang', 'danger', true), ': An → dữ liệu Bình'),
          row('  GET /orders/1002'),
          row('  chặn bởi: ', g('sở hữu (404)', 'ok')),
        ]);
      },
    );

    r.step(
      {
        title: 'Chia nhỏ quyền: support xem được, không hoàn được',
        note: (
          <p>
            Admin thường không phải một khối. Nhân viên chăm sóc khách hàng (role <code>support</code>) cần xem mọi đơn (<code>orders:read:any</code>)
            nhưng không được hoàn tiền. Quyền càng tách nhỏ, một tài khoản support bị lộ mật khẩu càng gây ít thiệt hại (nguyên tắc{' '}
            <b>least privilege</b>). Ngược lại, chia quá nhỏ (vài trăm permission) thì không ai còn hiểu ai được làm gì.
          </p>
        ),
        code: at('rbac.sql', "('support',  'orders:read:any')"),
        log: log.app('support: orders:read:any; admin: + refunds:create, users:manage'),
      },
      (s) => {
        s.active = ['rbac'];
        s.pkt = null;
        s.who = { title: 'An (user 17)', sub: 'role: customer', tone: pass ? 'danger' : 'app', line: pass ? 'đã hoàn tiền' : 'nhận 403' };
        s.mid = panel('Ma trận role × quyền', 'dns', [
          row(g('              cust  supp  admin', 'muted')),
          row('orders:read    ', g('✓', 'ok'), '     ', g('·', 'muted'), '     ', g('·', 'muted')),
          row('read:any       ', g('·', 'muted'), '     ', g('✓', 'ok'), '     ', g('✓', 'ok')),
          row('profile:update ', g('✓', 'ok'), '     ', g('✓', 'ok'), '     ', g('✓', 'ok')),
          row('refunds:create ', g('·', 'muted'), '     ', g('·', 'muted'), '     ', g('✓', 'ok')),
          row('users:manage   ', g('·', 'muted'), '     ', g('·', 'muted'), '     ', g('✓', 'ok')),
        ]);
      },
    );
  }

  /* ---------- Mass assignment ---------- */
  function buildMass(r: R) {
    const escalate = !hasOwner;
    r.step(
      {
        title: 'GET /me trả cả trường role',
        note: (
          <p>
            Trang hồ sơ gọi <code>GET /me</code>. Response là nguyên entity <code>User</code> serialize ra JSON, trong đó có{' '}
            <code>"role": "customer"</code>. Với người tò mò, đó là lời mời: "nếu mình gửi lại trường này với giá trị khác thì sao?"
          </p>
        ),
        code: escalate ? 'server:@bindBad' : 'server:@dto',
        log: [log.net('GET /me  sub=17'), log.ok('200 {"id":17,"name":"An","phone":"0903…","role":"customer"}')],
      },
      (s) => {
        s.active = ['client', 'db'];
        s.pkt = pk('me', POS.client, [{ text: '200 GET /me', tone: 'app' }], 'hồ sơ của An');
        s.tables = [USERS('customer', [0], 'app'), PERMS()];
        s.left = panel('GET /me', 'app', [row(g('HTTP/1.1 200 OK', 'ok')), row('{"id":17,'), row(' "name":"An",'), row(' "phone":"0903 412 118",'), row(' ', g('"role":"customer"', 'dns', true), '}')]);
      },
    );

    r.step(
      {
        title: 'An gửi PATCH /me kèm "role": "admin"',
        note: (
          <p>
            Form hồ sơ chỉ có ô tên và số điện thoại. An tự soạn request, thêm một trường. Kỹ thuật này gọi là <b>mass assignment</b> (OWASP API3:
            Broken Object Property Level Authorization): API cho phép gán hàng loạt thuộc tính từ request vào đối tượng, kể cả những thuộc tính
            người dùng không được đụng tới.
          </p>
        ),
        code: escalate ? 'server:@bindBad' : 'server:@dto',
        log: log.net('PATCH /me {"name":"An Nguyễn","phone":"0903 412 118","role":"admin"}'),
      },
      (s) => {
        s.pkt = pk('mass', POS.client, [{ text: 'PATCH /me', tone: 'app' }, { text: 'role: admin', tone: 'danger' }], 'token của An');
        s.verdict = { text: 'đang tấn công', tone: 'danger' };
        s.left = panel('Request', 'danger', [
          row(g('PATCH /me', 'app', true), ' HTTP/1.1'),
          row('Authorization: Bearer …'),
          row('Content-Type: application/json'),
          '',
          row('{"name":"An Nguyễn",'),
          row(' "phone":"0903 412 118",'),
          row(' ', g('"role":"admin"', 'danger', true), '}'),
        ]);
      },
    );

    r.step(
      {
        title: 'Lớp 1, xác thực: hợp lệ',
        note: (
          <p>
            Token thật của An, sửa hồ sơ của chính An (<code>/me</code> lấy id từ token, không có id nào trong URL để đổi). Không có gì để IDOR ở
            đây. Lỗ hổng nằm ở chỗ khác: <b>những trường nào</b> trong body được phép đi vào DB.
          </p>
        ),
        code: 'server:@authn',
        log: log.ok('authn: sub=17 ✓'),
      },
      (s) => {
        s.active = ['authn'];
        s.pkt = pk('mass', POS.authn, [{ text: 'PATCH /me', tone: 'app' }, { text: 'role: admin', tone: 'danger' }], 'sub=17');
        set(s, 'authn', 'pass', '✓ token hợp lệ', 'sub = 17');
        layer(s, 'Xác thực', 'miss');
      },
    );

    r.step(
      {
        title: hasRbac ? 'Lớp 2, RBAC: profile:update ✓' : 'Lớp 2: không có',
        note: (
          <p>
            {hasRbac ? (
              <>
                RBAC kiểm tra <code>profile:update</code>: customer có quyền sửa hồ sơ, cho qua. Đúng: An <b>được</b> sửa hồ sơ của mình. RBAC chỉ
                biết endpoint, không biết trong body có những <b>trường</b> nào.
              </>
            ) : (
              'Không có RBAC; request vào handler.'
            )}
          </p>
        ),
        code: hasRbac ? 'server:@require' : 'server:@authn',
        log: hasRbac ? log.ok('rbac: profile:update ✓') : log.os('rbac: (không có)'),
      },
      (s) => {
        s.active = ['rbac'];
        s.pkt = pk('mass', POS.rbac, [{ text: 'PATCH /me', tone: 'app' }, { text: 'role: admin', tone: 'danger' }], hasRbac ? 'profile:update ✓' : 'không kiểm tra');
        if (hasRbac) {
          set(s, 'rbac', 'pass', '✓ profile:update', 'không xét trường');
          layer(s, 'RBAC', 'miss');
          s.tables = [USERS('customer', [0]), PERMS([1], 'dns')];
        }
      },
    );

    r.step(
      {
        title: escalate ? 'Handler bind nguyên body vào entity User' : 'Handler chỉ bind vào DTO {name, phone}',
        note: escalate ? (
          <>
            <p>
              Handler "tiện tay": decode JSON thẳng vào entity <code>User</code> rồi <code>save()</code>. ORM sinh{' '}
              <code>UPDATE users SET name=…, phone=…, role='admin' WHERE id=17</code>, vì entity có cột role và JSON có trường role. Không ai viết
              dòng code nào cho phép đổi role, nhưng cũng không ai viết dòng nào cấm.
            </p>
          </>
        ) : (
          <>
            <p>
              Handler decode vào một DTO chỉ có <code>name</code> và <code>phone</code>. Trường <code>role</code> không có chỗ để đi vào: Go với{' '}
              <code>DisallowUnknownFields</code>, zod <code>.strict()</code>, serde <code>deny_unknown_fields</code> trả lỗi 400/422; Jackson và
              System.Text.Json mặc định lặng lẽ bỏ qua. Cả hai đều an toàn; báo lỗi giúp phát hiện client gửi sai.
            </p>
          </>
        ),
        code: escalate ? 'server:@bindBad' : 'server:@dto',
        log: escalate ? log.warn("UPDATE users SET name='An Nguyễn', phone=…, role='admin' WHERE id=17") : log.ok('decode UpdateMe: unknown field "role" → 400'),
      },
      (s) => {
        s.active = ['handler', 'db'];
        s.pkt = pk('mass', POS.handler, [{ text: escalate ? 'bind cả body' : 'DTO', tone: escalate ? 'danger' : 'ok' }], escalate ? 'role đi vào entity' : 'role bị loại');
        if (escalate) {
          set(s, 'handler', 'fail', '✗ bind vào User', 'role = "admin"');
          set(s, 'db', 'fail', 'UPDATE users', 'role → admin');
          s.tables = [USERS('admin', [0], 'danger'), PERMS([2], 'danger')];
        } else {
          set(s, 'handler', 'pass', '✓ DTO {name, phone}', '"role" → 400');
          layer(s, 'DTO', 'hit');
          s.tables = [USERS('customer', [0], 'ok'), PERMS()];
        }
        s.mid = panel(escalate ? 'ORM sinh ra' : 'DTO UpdateMe', escalate ? 'danger' : 'ok', escalate
          ? [row('UPDATE users SET'), row("  name  = 'An Nguyễn',"), row("  phone = '0903 412 118',"), row('  ', g("role  = 'admin'", 'danger', true)), row(' WHERE id = 17')]
          : [row('struct UpdateMe {'), row('  name:  string'), row('  phone: string'), row('}'), '', row('"role" → ', g('400 unknown field', 'ok', true))]);
      },
    );

    r.step(
      {
        title: escalate ? '200 OK: An giờ là admin' : '400 Bad Request',
        note: escalate ? (
          <p>
            Response trả <code>200</code> kèm hồ sơ mới, <code>"role": "admin"</code>. Một request, không cần đoán mật khẩu ai, không cần lỗ hổng
            nào trong thư viện. Từ giờ mọi lần tra quyền của user 17 đều trả về quyền admin.
          </p>
        ) : (
          <p>
            An nhận <code>400</code>; bảng users không đổi. Gửi lại không có <code>role</code> thì sửa tên bình thường. Đổi role là việc của một
            endpoint khác, chỉ admin gọi được.
          </p>
        ),
        code: escalate ? 'server:@bindBad' : 'server:@dto',
        log: escalate ? log.warn('← 200 {"id":17,"name":"An Nguyễn","role":"admin"}') : log.ok('← 400 {"error":"unknown field \\"role\\""}'),
      },
      (s) => {
        s.active = ['client'];
        s.pkt = pk('mass', POS.client, [{ text: escalate ? '200 role=admin' : '400', tone: escalate ? 'danger' : 'ok' }], escalate ? 'leo quyền thành công' : 'bị từ chối');
        s.who = escalate ? { title: 'An (user 17)', sub: 'role: admin (!)', tone: 'danger', line: 'vừa tự phong admin' } : { ...s.who, line: 'nhận 400' };
        s.left = panel('Response', escalate ? 'danger' : 'ok', escalate
          ? [row(g('HTTP/1.1 200 OK', 'danger')), row('{"id":17,"name":"An Nguyễn",'), row(' ', g('"role":"admin"', 'danger', true), '}')]
          : [row(g('HTTP/1.1 400 Bad Request', 'ok')), row('{"error":"unknown field \\"role\\""}')]);
      },
    );

    r.step(
      {
        title: escalate ? 'An dùng quyền mới: POST /admin/refunds' : 'An thử /admin/refunds: vẫn 403',
        note: escalate ? (
          <p>
            {hasRbac ? (
              <>
                RBAC tra quyền từ DB, thấy user 17 giờ là admin, có <code>refunds:create</code>: cho qua. <b>Lớp RBAC hoạt động hoàn hảo, trên dữ liệu
                đã bị sửa.</b> Mass assignment phá RBAC từ bên trong.
              </>
            ) : (
              <>
                Ở chế độ chỉ xác thực thì An vốn đã gọi được endpoint này. Nhưng role admin trong DB còn mở cửa ở mọi chỗ khác: trang quản trị, báo
                cáo, các service khác đọc cột role.
              </>
            )}
          </p>
        ) : (
          <p>
            Role của An vẫn là <code>customer</code>, RBAC trả 403. Các lớp bảo vệ hỗ trợ nhau: DTO giữ cho dữ liệu phân quyền không bị sửa, RBAC
            dựa trên dữ liệu đó.
          </p>
        ),
        code: 'server:@admin,@require',
        log: escalate ? log.warn('sub=17 (role=admin) POST /admin/refunds → 201') : log.ok('sub=17 (customer) POST /admin/refunds → 403'),
      },
      (s) => {
        s.active = ['client', 'authn', 'rbac', 'handler'];
        s.pkt = pk('esc', escalate ? POS.handler : POS.rbac, [{ text: 'POST /admin/refunds', tone: 'danger' }], escalate ? '201 Created' : '403');
        set(s, 'authn', 'pass', '✓ token hợp lệ', 'sub = 17');
        if (hasRbac) set(s, 'rbac', escalate ? 'pass' : 'fail', escalate ? '✓ refunds:create' : '✗ thiếu quyền', escalate ? 'vì role = admin' : '→ 403');
        set(s, 'handler', escalate ? 'fail' : 'idle', escalate ? '✗ hoàn tiền' : 'không chạy', escalate ? '→ 201' : '');
        s.verdict = escalate ? { text: 'customer leo lên admin', tone: 'danger' } : { text: 'chặn được: 400', tone: 'ok' };
        if (escalate) s.tables = [USERS('admin', [0], 'danger'), REFUNDS([['r1', '1001', '350.000', '17']], [0])];
        else s.tables = [USERS('customer', [0]), REFUNDS([])];
      },
    );

    r.step(
      {
        title: 'Vì sao phải liệt kê trường được phép',
        note: (
          <>
            <p>
              Chặn bằng danh sách đen (<code>delete body.role</code>) luôn thua: tuần sau ai đó thêm cột <code>is_verified</code>,{' '}
              <code>credit_limit</code>, <code>tenant_id</code> và quên thêm vào danh sách. Danh sách trắng (DTO) thì cột mới mặc định{' '}
              <b>không</b> sửa được.
            </p>
            <p>
              Nguyên tắc cùng loại: không bao giờ nhận từ body những thứ server tự biết hoặc tự tính: <code>user_id</code> (lấy từ token),{' '}
              <code>tenant_id</code>, <code>role</code>, giá tiền, trạng thái thanh toán.
            </p>
          </>
        ),
        code: 'server:@dto',
        log: log.app('allowlist fields: name, phone'),
      },
      (s) => {
        s.active = ['handler'];
        s.pkt = null;
        s.mid = panel('Không bao giờ lấy từ body', 'kernel', [
          row(g('role, is_admin', 'danger'), '   → endpoint admin riêng'),
          row(g('user_id', 'danger'), '          → token.sub'),
          row(g('tenant_id', 'danger'), '        → token.tid'),
          row(g('price, total', 'danger'), '     → server tính'),
          row(g('status=paid', 'danger'), '      → webhook cổng TT'),
          '',
          row(g('Danh sách TRẮNG trường được sửa', 'ok', true)),
        ]);
      },
    );

    r.step(
      {
        title: 'Chiều ngược lại: đừng trả nguyên entity ra JSON',
        note: (
          <>
            <p>
              Lời mời ban đầu đến từ <code>GET /me</code> trả cả trường <code>role</code>. Cùng một bệnh ở chiều đầu ra: serialize nguyên entity thì
              mọi cột thêm vào bảng sau này (<code>password_hash</code>, <code>failed_logins</code>, <code>internal_note</code>) tự động lộ ra API.
              OWASP gộp cả hai chiều vào API3: phân quyền ở mức <b>thuộc tính</b>.
            </p>
            <p>
              Cách sửa đối xứng: DTO đầu ra liệt kê trường được trả. Frontend cần biết role để ẩn/hiện menu? Trả một danh sách quyền đã tính
              sẵn (<code>"can": ["orders:read"]</code>), và nhớ rằng đó chỉ là gợi ý cho giao diện, server vẫn kiểm tra lại.
            </p>
          </>
        ),
        code: 'server:@dto',
        log: log.app('GET /me → MeResponse {id, name, phone} (không có role, password_hash)'),
      },
      (s) => {
        s.active = ['handler'];
        s.pkt = null;
        s.left = panel('Entity User vs DTO trả về', 'kernel', [
          row(g('entity User (DB)', 'muted')),
          row('id, name, phone,'),
          row(g('role, password_hash,', 'danger')),
          row(g('failed_logins, internal_note', 'danger')),
          '',
          row(g('MeResponse (API)', 'ok', true)),
          row('id, name, phone'),
        ]);
      },
    );

    r.step(
      {
        title: 'Đổi role đúng cách: endpoint riêng cho admin',
        note: (
          <p>
            {escalate ? <>Sau sự cố, Hà hạ An về <code>customer</code> bằng</> : <>Khi thật sự cần nâng An lên <code>support</code>, Hà gọi</>} <code>PUT /admin/users/17/role</code>, endpoint yêu cầu <code>users:manage</code>, ghi audit
            log (ai đổi, đổi từ gì sang gì, lúc nào). Thay đổi quyền là sự kiện bảo mật: phải truy vết được, và nên xoá cache quyền của user 17 ngay
            để quyền mới có hiệu lực.
          </p>
        ),
        code: at('rbac.sql', "('admin', 'users:manage')"),
        log: log.ok(`audit: sub=1 set role(user=17) ${escalate ? 'admin→customer' : 'customer→support'}`),
      },
      (s) => {
        s.active = ['client', 'rbac', 'db'];
        s.who = { title: 'Hà (user 1)', sub: 'role: admin', tone: 'ok', line: 'users:manage ✓' };
        set(s, 'authn', 'pass', '✓ token hợp lệ', 'sub = 1');
        if (hasRbac) set(s, 'rbac', 'pass', '✓ users:manage', 'role admin có');
        set(s, 'handler', 'pass', '✓ đổi role + audit', '→ 200');
        set(s, 'db', 'pass', 'UPDATE users.role', '+ audit_log');
        s.pkt = pk('role', POS.db, [{ text: 'PUT /admin/users/17/role', tone: 'ok' }], 'cần users:manage');
        s.tables = [USERS(escalate ? 'customer' : 'support', [0], 'ok'), PERMS()];
        s.mid = panel('audit_log', 'ok', [
          row('10:42 actor=1 (Hà)'),
          row('  action=user.role.set'),
          row(`  target=17  ${escalate ? 'admin → customer' : 'customer → support'}`),
          row('  ip=10.0.4.12'),
        ]);
      },
    );
  }

  /* ---------- Kết ---------- */
  r.step(
    {
      title: 'Kiểm tra quyền ở một chỗ tập trung',
      note: (
        <>
          <p>
            Ba lỗi trong bài có chung một gốc: quyền được kiểm tra (hoặc quên kiểm tra) rải rác trong từng handler. Cách bền là đặt quyết định ở
            một chỗ: middleware/annotation khai báo quyền cho <b>mọi</b> route (<code>require(...)</code>, <code>@PreAuthorize</code>,{' '}
            <code>RequireAuthorization</code>), repository luôn nhận <code>userId</code>, và mặc định <b>từ chối</b>: route nào chưa khai báo quyền
            thì không chạy.
          </p>
          <p>
            Ở hệ nhiều service, chỗ tập trung có thể là <a href="#/lesson/api-gateway">API gateway</a> cho tầng endpoint, nhưng kiểm tra sở hữu
            bản ghi vẫn phải ở service giữ dữ liệu, vì chỉ nó biết đơn 1002 của ai.
          </p>
        </>
      ),
      code: 'server:@require,@route,@admin',
      log: log.app('deny by default: route không khai báo quyền → 403'),
    },
    (s) => {
      s.active = ['authn', 'rbac', 'handler'];
      s.pkt = null;
      // Từ đây: nhìn lại cấu hình của API (không còn theo một request cụ thể)
      s.who = { title: 'An (user 17)', sub: 'role: customer', tone: 'app', line: 'người dùng thường' };
      set(s, 'authn', 'idle', 'verify token', 'sai → 401');
      s.st.rbac = hasRbac ? { st: 'idle', a: 'require(quyền)', b: 'thiếu → 403' } : { st: 'skip', a: '— không có lớp này', b: '' };
      set(s, 'handler', 'idle', hasOwner ? 'sở hữu + DTO' : 'không lọc sở hữu', hasOwner ? '→ 404 / 400' : '');
      set(s, 'db', 'idle', 'users, orders', '');
      s.mid = panel('Rải rác vs tập trung', 'kernel', [
        row(g('✗ trong 40 handler:', 'danger')),
        row('  if user.role != "admin" ...'),
        row('  (handler 41 quên)'),
        '',
        row(g('✓ một chỗ:', 'ok')),
        row('  GET  /orders/{id} orders:read'),
        row('  POST /admin/refunds refunds:create'),
        row('  route không khai báo → 403'),
      ]);
    },
  );

  r.step(
    {
      title: 'RBAC chưa đủ thì dùng ABAC',
      note: (
        <>
          <p>
            RBAC trả lời theo vai trò. Nhiều luật thật lại phụ thuộc <b>thuộc tính</b>: "support chỉ xem đơn của khu vực mình", "hoàn tiền trên 5
            triệu cần quản lý duyệt", "chỉ sửa đơn khi status = pending". Đó là ABAC (Attribute-Based Access Control): quyết định dựa trên thuộc
            tính của người dùng, tài nguyên và ngữ cảnh.
          </p>
          <p>
            Thực tế hay dùng kết hợp: RBAC cho tầng endpoint, một hàm policy <code>can(user, action, resource)</code> cho luật theo thuộc tính.
            Hệ lớn tách policy ra engine riêng (Open Policy Agent, Casbin, Cedar) để đổi luật không cần deploy code. Kiểm tra sở hữu chính là
            một luật ABAC đơn giản nhất: <code>resource.user_id == user.id</code>.
          </p>
        </>
      ),
      code: 'server:@owner',
      log: log.app('can(user, "refund", order): role=admin && order.total <= 5_000_000'),
    },
    (s) => {
      s.active = ['rbac', 'handler'];
      s.mid = panel('RBAC vs ABAC', 'dns', [
        row(g('RBAC', 'dns', true), '  role → permission'),
        row('  "admin được hoàn tiền"'),
        row('  đơn giản, dễ audit'),
        '',
        row(g('ABAC', 'kernel', true), '  luật trên thuộc tính'),
        row('  "support xem đơn khu vực mình"'),
        row('  "đơn > 5tr cần duyệt"'),
        row('  linh hoạt, khó review hơn'),
      ]);
    },
  );

  r.step(
    {
      title: 'Nhiều tenant: tenant_id từ token, RLS ở DB',
      note: (
        <>
          <p>
            Với SaaS phục vụ nhiều cửa hàng (tenant), mọi truy vấn phải thêm <code>AND tenant_id = $tid</code>, với <code>tid</code> lấy từ{' '}
            <b>token</b>, không bao giờ từ body, query hay header <code>X-Tenant-Id</code>. Quên ở một truy vấn là cửa hàng này đọc được dữ liệu
            cửa hàng khác: sự cố tệ nhất của một SaaS.
          </p>
          <p>
            PostgreSQL có <b>Row-Level Security</b> làm lưới an toàn cuối: bật RLS, tạo policy so <code>tenant_id</code> với biến phiên{' '}
            <code>app.tenant_id</code>, app <code>SET LOCAL</code> biến đó đầu mỗi transaction. Truy vấn quên điều kiện vẫn chỉ thấy dữ liệu tenant
            của mình. Lưu ý: owner của bảng mặc định bỏ qua RLS, nên app phải kết nối bằng role khác (hoặc dùng <code>FORCE ROW LEVEL SECURITY</code>
            ); và với connection pool, dùng <code>SET LOCAL</code> trong transaction để biến không rò sang request khác.
          </p>
        </>
      ),
      code: range('rbac.sql', 'ALTER TABLE orders ENABLE', 'owner bỏ qua RLS'),
      log: [log.os("BEGIN; SET LOCAL app.tenant_id = '5';"), log.os('SELECT * FROM orders WHERE id = 1002;  -- RLS thêm tenant_id = 5')],
    },
    (s) => {
      s.active = ['db'];
      s.mid = panel('Tenant lấy từ đâu?', 'kernel', [
        row(g('✓ token.tid = 5', 'ok', true)),
        row(g('✗ body {"tenant_id": 9}', 'danger')),
        row(g('✗ header X-Tenant-Id: 9', 'danger')),
        row(g('✗ subdomain chưa đối chiếu token', 'danger')),
        '',
        row('RLS: USING (tenant_id ='),
        row("  current_setting('app.tenant_id')"),
        row('  ::bigint)'),
      ]);
    },
  );

  r.step(
    {
      title: 'Viết test cho phân quyền',
      note: (
        <>
          <p>
            Lỗi phân quyền không làm test chức năng đỏ, vì test chức năng chỉ thử người dùng làm đúng. Cần test <b>âm</b>: user A đọc đơn của B
            phải ra 404, customer gọi endpoint admin phải ra 403, PATCH có trường role phải không đổi role. Viết thành bảng: mỗi role × mỗi
            endpoint × kết quả mong đợi, chạy trong integration test (xem <a href="#/lesson/integration-testing">Integration test</a>).
          </p>
          <p className="muted">
            Một bài kiểm thử nhanh khi review: với mỗi endpoint nhận id, hỏi "nếu tôi là user khác, đổi id này, chuyện gì xảy ra?".
          </p>
        </>
      ),
      code: hasOwner ? 'server:@owner,@notfound' : 'server:@bad',
      log: [log.ok('test: customer GET other user order → 404 ✓'), log.ok('test: customer POST /admin/refunds → 403 ✓'), log.ok('test: PATCH /me role → role unchanged ✓')],
    },
    (s) => {
      s.active = ['client', 'authn', 'rbac', 'handler', 'db'];
      const ok = (b: boolean) => (b ? g('✓', 'ok') : g('✗', 'danger', true));
      s.mid = panel(`Ma trận test (chế độ: ${check})`, 'kernel', [
        row(g('ca kiểm thử              mong đợi', 'muted')),
        row('An GET đơn của Bình    404  ', ok(hasOwner)),
        row('An POST /admin/refunds 403  ', ok(hasRbac)),
        row('An PATCH /me role      400  ', ok(hasOwner)),
        row('Hà POST /admin/refunds 201  ', ok(true)),
        row('An GET đơn của mình    200  ', ok(true)),
      ]);
    },
  );

  const outcome: Record<Attack, { blocked: boolean; text: string }> = {
    idor: { blocked: hasOwner, text: hasOwner ? 'IDOR bị chặn: 404' : 'IDOR: lộ đơn của Bình' },
    admin: { blocked: hasRbac, text: hasRbac ? 'gọi API admin: 403' : 'customer tự hoàn tiền' },
    mass: { blocked: hasOwner, text: hasOwner ? 'mass assignment: 400' : 'customer tự lên admin' },
  };
  const out = outcome[attack];
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Kết quả với Inputs hiện tại: <b>{out.text}</b>. Xác thực chỉ trả lời "anh là ai"; phân quyền phải trả lời ba câu khác nhau, ở ba tầng khác
            nhau: <b>endpoint</b> (RBAC trong middleware), <b>bản ghi</b> (điều kiện sở hữu ngay trong truy vấn, trả 404), <b>trường</b> (DTO danh
            sách trắng). Thiếu tầng nào, tấn công tương ứng đi qua dù hai tầng kia hoàn hảo.
          </p>
          <p>
            Thử đổi Inputs: "Kiểm tra theo role" với IDOR để thấy RBAC đi qua mà vẫn lộ dữ liệu; "Kiểm tra theo role" với mass assignment để thấy
            RBAC bị phá từ bên trong; "RBAC + sở hữu + DTO" để thấy cả ba bị chặn.
          </p>
        </>
      ),
      code: 'server:@require,@owner,@dto',
      log: out.blocked ? log.ok(`kết quả: ${out.text}`) : log.warn(`kết quả: ${out.text}`),
    },
    (s) => {
      s.active = [];
      s.pkt = null;
      s.verdict = { text: out.text, tone: out.blocked ? 'ok' : 'danger' };
      s.left = panel('Ba tầng, ba tấn công', 'app', [
        row(g('endpoint', 'dns'), ' ← gọi API admin'),
        row('  chặn bởi: ', hasRbac ? g('RBAC ✓', 'ok') : g('không có ✗', 'danger')),
        row(g('bản ghi ', 'dns'), ' ← IDOR / BOLA'),
        row('  chặn bởi: ', hasOwner ? g('sở hữu ✓', 'ok') : g('không có ✗', 'danger')),
        row(g('trường  ', 'dns'), ' ← mass assignment'),
        row('  chặn bởi: ', hasOwner ? g('DTO ✓', 'ok') : g('không có ✗', 'danger')),
      ]);
      s.mid = panel('Nhớ', 'kernel', [
        row('id từ URL/body: ', g('không tin', 'danger')),
        row('user, tenant: ', g('chỉ từ token', 'ok')),
        row('khác chủ: ', g('404', 'ok'), ', thiếu quyền: ', g('403', 'dns')),
        row('mặc định: ', g('từ chối', 'ok')),
        row('test âm cho mọi endpoint'),
      ]);
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const BOX_Y = 14;
const BOX_H = 120;
const LANE_Y = 160;
const BOXES: { id: 'client' | StageId; x: number; w: number; title: string; sub: string; tone: Tone }[] = [
  { id: 'client', x: 16, w: 180, title: '', sub: '', tone: 'app' },
  { id: 'authn', x: 214, w: 172, title: '1. Xác thực', sub: 'anh là ai?', tone: 'app' },
  { id: 'rbac', x: 404, w: 172, title: '2. RBAC', sub: 'endpoint này?', tone: 'dns' },
  { id: 'handler', x: 594, w: 172, title: '3. Handler', sub: 'bản ghi, trường?', tone: 'kernel' },
  { id: 'db', x: 784, w: 160, title: 'PostgreSQL', sub: 'users, orders', tone: 'kernel' },
];
const CX = BOXES.map((b) => b.x + b.w / 2);

const ST_LOOK: Record<St, { tone: Tone | null; dim?: boolean }> = {
  idle: { tone: null },
  run: { tone: 'app' },
  pass: { tone: 'ok' },
  fail: { tone: 'danger' },
  skip: { tone: 'muted', dim: true },
};

const LAYER_LOOK: Record<LayerSt, { tone: Tone; mark: string; solid?: boolean }> = {
  off: { tone: 'muted', mark: '○' },
  on: { tone: 'app', mark: '●' },
  hit: { tone: 'ok', mark: '✓', solid: true },
  miss: { tone: 'danger', mark: '→' },
};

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
      <div style={{ padding: '5px 8px', fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: 1.5 }}>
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

const fill = (t: Tone | null) => (t === null ? 'var(--text)' : t === 'muted' ? 'var(--muted)' : `var(--c-${t})`);

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  let lx = 92;
  return (
    <Stage label="Phân quyền: RBAC, kiểm tra sở hữu, IDOR">
      <Wire from={[CX[0], LANE_Y]} to={[CX[4], LANE_Y]} tone={s.pkt ? 'app' : 'muted'} active={!!s.pkt} dashed />
      {CX.map((x, i) => (
        <Wire key={i} from={[x, BOX_Y + BOX_H]} to={[x, LANE_Y]} tone="muted" />
      ))}
      {BOXES.map((b) => {
        if (b.id === 'client')
          return (
            <Box key={b.id} x={b.x} y={BOX_Y} w={b.w} h={BOX_H} title={s.who.title} sub={s.who.sub} tone={s.who.tone} active={s.active.includes('client')}>
              <text x={12} y={70} className="box-sub" style={{ fill: fill(s.who.tone === 'app' ? null : s.who.tone) }}>
                {s.who.line}
              </text>
              <text x={12} y={96} className="box-sub">
                Bearer token
              </text>
            </Box>
          );
        const st = s.st[b.id];
        const look = ST_LOOK[st.st];
        return (
          <Box key={b.id} x={b.x} y={BOX_Y} w={b.w} h={BOX_H} title={b.title} sub={b.sub} tone={look.tone && look.tone !== 'muted' && st.st !== 'run' ? look.tone : b.tone} active={s.active.includes(b.id)} dim={look.dim}>
            <text x={12} y={70} className="box-sub" style={{ fill: fill(look.tone) }}>
              {st.a}
            </text>
            {st.b && (
              <text x={12} y={94} className="box-sub">
                {st.b}
              </text>
            )}
          </Box>
        );
      })}
      {s.pkt && <Packet key={s.pkt.key} x={CX[s.pkt.at]} y={LANE_Y} layers={s.pkt.layers} caption={s.pkt.caption} />}

      <Html x={16} y={198} w={292} h={282}>
        <PanelView p={s.left} />
      </Html>
      <Html x={318} y={198} w={300} h={282}>
        <PanelView p={s.mid} />
      </Html>
      <Html x={628} y={198} w={316} h={282}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {s.tables.map((t) => (
            <MiniTable
              key={t.title}
              title={t.title}
              head={t.head}
              rows={t.rows}
              highlight={t.hl}
              tone={t.tone}
              empty="(chưa có dòng nào)"
            />
          ))}
        </div>
      </Html>

      <Label x={16} y={505} size={14} weight={600}>
        Lớp bảo vệ:
      </Label>
      {s.layers.map((l) => {
        const look = LAYER_LOOK[l.st];
        const text = `${look.mark} ${l.name}`;
        const x = lx;
        lx += text.length * 6.7 + 26;
        return <Pill key={l.name} x={x} y={491} text={text} tone={look.tone} solid={look.solid} />;
      })}
      <Pill x={820} y={491} anchor="middle" text={s.verdict.text} tone={s.verdict.tone} solid={s.verdict.tone !== 'muted'} />
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần phân quyền đúng?</h2>
      <p>
        Xác thực (authentication) cho biết request đến từ <b>ai</b>. Phân quyền (authorization) quyết định người đó <b>được làm gì, với bản ghi
        nào</b>. Phần lớn sự cố lộ dữ liệu qua API không đến từ việc bẻ mật khẩu, mà từ một người dùng thật, đăng nhập thật, đổi một con số trong
        URL. OWASP API Security Top 10 (2023) xếp ba lỗi phân quyền vào nhóm đầu: API1 Broken Object Level Authorization (IDOR), API3 Broken
        Object Property Level Authorization (mass assignment, lộ trường thừa), API5 Broken Function Level Authorization (gọi được API admin).
      </p>

      <h2>Cách hoạt động: ba tầng</h2>
      <table>
        <thead>
          <tr>
            <th>Tầng</th>
            <th>Câu hỏi</th>
            <th>Cách làm</th>
            <th>Sai thì trả</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Endpoint</td>
            <td>Role này có được gọi hành động này?</td>
            <td>RBAC: middleware/annotation <code>require("refunds:create")</code></td>
            <td>403</td>
          </tr>
          <tr>
            <td>Bản ghi</td>
            <td>Bản ghi này có phải của anh (hoặc tenant của anh)?</td>
            <td>
              <code>WHERE id = $1 AND user_id = $2</code>, <code>$2</code> từ token; RLS cho tenant
            </td>
            <td>404</td>
          </tr>
          <tr>
            <td>Trường</td>
            <td>Anh được đọc/sửa trường nào?</td>
            <td>DTO đầu vào danh sách trắng; DTO đầu ra không có trường nội bộ</td>
            <td>400 hoặc bỏ qua</td>
          </tr>
        </tbody>
      </table>
      <p>
        <b>RBAC</b>: user → role → permission. Code chỉ hỏi permission (<code>orders:read</code>), không hỏi tên role, để thêm role mới không phải
        sửa code. <b>ABAC</b>: luật trên thuộc tính (vùng, số tiền, trạng thái đơn); dùng khi RBAC không diễn tả được. Kiểm tra sở hữu là luật ABAC
        đơn giản nhất.
      </p>

      <h2>Ví dụ: cùng một API, ba chế độ</h2>
      <table>
        <thead>
          <tr>
            <th>Tấn công</th>
            <th>Chỉ xác thực</th>
            <th>+ RBAC</th>
            <th>+ sở hữu + DTO</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>IDOR: GET /orders/1002</td>
            <td>200, lộ dữ liệu</td>
            <td>200, lộ dữ liệu</td>
            <td>404</td>
          </tr>
          <tr>
            <td>Customer gọi /admin/refunds</td>
            <td>201, mất tiền</td>
            <td>403</td>
            <td>403</td>
          </tr>
          <tr>
            <td>PATCH /me {'{"role":"admin"}'}</td>
            <td>leo quyền</td>
            <td>leo quyền, rồi RBAC cho qua vì role đã đổi</td>
            <td>400, role giữ nguyên</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp &amp; hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Đã đăng nhập là đủ"</b>: xác thực không biết bản ghi thuộc về ai.
        </li>
        <li>
          <b>"Có RBAC rồi"</b>: RBAC không chặn được IDOR, vì customer đúng là được đọc đơn hàng, chỉ không phải đơn của người khác.
        </li>
        <li>
          <b>"Dùng UUID nên không đoán được"</b>: khó đoán không phải là có quyền; id lộ qua link, log, email.
        </li>
        <li>
          <b>"Ẩn nút trên giao diện"</b>: mọi endpoint đều nằm trong bundle JS và gọi được bằng curl.
        </li>
        <li>
          <b>Lấy user_id/tenant_id từ body hoặc header</b>: chỉ tin <code>sub</code>, <code>tid</code> trong token đã kiểm chữ ký.
        </li>
        <li>
          <b>Trả cả entity ra JSON</b>: lộ <code>role</code>, <code>password_hash</code>, ghi chú nội bộ; dùng DTO cho cả đầu ra.
        </li>
        <li>
          <b>Quên endpoint phụ</b>: <code>/orders/1002/invoice.pdf</code>, export CSV, GraphQL resolver lồng nhau, websocket subscribe theo id.
          Kiểm tra sở hữu phải có ở mọi nơi nhận id.
        </li>
        <li>
          <b>Quyền nhét trong JWT sống tới khi token hết hạn</b>: thu hồi quyền admin không có hiệu lực ngay; endpoint nhạy cảm nên tra DB.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`# Tự thử IDOR trên API của bạn: đăng nhập user A, gọi tài nguyên của user B
curl -s -H "Authorization: Bearer $TOKEN_A" https://api.shop.vn/orders/1002 -o /dev/null -w '%{http_code}\\n'
# mong đợi: 404

# Tìm truy vấn thiếu điều kiện sở hữu (review nhanh)
grep -rn "FROM orders WHERE id = \\$1;" src/ | grep -v user_id

# Kiểm tra RLS đã bật cho bảng nào
SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'orders';
SELECT * FROM pg_policies WHERE tablename = 'orders';`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/auth-session-jwt">Session vs JWT</a> (xác thực), <a href="#/lesson/oauth2-oidc">OAuth2 &amp; OIDC</a>{' '}
        (scope khác permission thế nào), <a href="#/lesson/web-security">Bảo mật web</a>, <a href="#/lesson/api-gateway">API gateway</a>,{' '}
        <a href="#/lesson/rest-api-design">Thiết kế REST API</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'authorization-rbac',
  section: 'api',
  order: 713,
  level: 'Junior',
  title: 'Phân quyền: RBAC, kiểm tra sở hữu & lỗi IDOR',
  short: 'Phân quyền',
  summary:
    'Đăng nhập rồi chưa chắc được làm: đổi /orders/1001 thành /orders/1002 là xem được đơn người khác (IDOR). Xác thực khác phân quyền, RBAC, kiểm tra sở hữu và lọc theo tenant ở tầng dữ liệu.',
  code: [
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'API: xác thực, RBAC, sở hữu, DTO (❌ = bản lỗi)' },
    { name: 'rbac.sql', lang: 'sql', source: SQL, caption: 'Bảng RBAC, truy vấn có điều kiện sở hữu, Row-Level Security' },
  ],
  inputs: [
    {
      key: 'check',
      label: 'API kiểm tra gì',
      type: 'select',
      options: [
        { value: 'authn', label: 'Chỉ kiểm tra đã đăng nhập' },
        { value: 'role', label: 'Kiểm tra theo role (RBAC)' },
        { value: 'owner', label: 'RBAC + sở hữu + DTO' },
      ],
    },
    {
      key: 'attack',
      label: 'Tấn công',
      type: 'select',
      options: [
        { value: 'idor', label: 'IDOR: đổi id đơn hàng' },
        { value: 'admin', label: 'Gọi endpoint admin' },
        { value: 'mass', label: 'Mass assignment: gửi "role"' },
      ],
    },
  ],
  defaults: { check: 'authn', attack: 'idor' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Người dùng, xác thực' },
    { tone: 'dns', label: 'RBAC, permission' },
    { tone: 'kernel', label: 'Handler, database' },
    { tone: 'danger', label: 'Tấn công đi qua / dữ liệu bị lộ' },
    { tone: 'ok', label: 'Lớp bảo vệ đã chặn' },
  ],
};

export default lesson;
