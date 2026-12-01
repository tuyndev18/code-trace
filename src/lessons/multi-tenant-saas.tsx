import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ----------------
 * ShopCloud: SaaS bán hàng cho 2.000 shop (tenant). MegaMart (tenant 42) chiếm 40% dữ liệu, 25% traffic.
 * Ngày 1 (chưa có biện pháp): 09:00 MegaMart mở báo cáo tháng → noisy neighbor.
 * Ngày 2: cùng báo cáo, nhưng đã áp biện pháp được chọn. Chiều ngày 2: một endpoint quên lọc tenant.
 * Số liệu là mô hình hoá, chọn gần với một cụm Postgres 16, 32 vCPU thật.
 */

type Model = 'shared' | 'schema' | 'db';
type Mit = 'none' | 'quota' | 'replica' | 'shard';
type Panel = 'tenants' | 'models' | 'layout' | 'request' | 'pgact' | 'impact' | 'mit' | 'move' | 'compare' | 'leak' | 'rls' | 'tests';

interface S {
  head: string;
  phase: { text: string; tone: Tone };
  day: 1 | 2;
  now: number; // phút trong ngày
  panel: Panel;
  hl: number;
  focus: 'load' | 'leak';
  leaked: boolean;
  moved: boolean; // MegaMart đã ở shard riêng
  caption: string;
}

const T_START = 530; // 08:50
const T_END = 620; // 10:20
const SLO = 300;

interface Day {
  runs: [number, number][]; // các khoảng báo cáo chạy
  onShared: boolean; // báo cáo chạy trên DB chung với 1.999 tenant khác
  onWhaleApi: boolean; // báo cáo chạy trên DB phục vụ API của MegaMart
  heavy: number; // mức nặng: 1 = 6 truy vấn × 4 worker; 0.3 = 1 truy vấn × 1 worker
  othersBase: number;
  whaleBase: number;
  cpuBase: number; // CPU DB phục vụ 1.999 tenant khi không có báo cáo
}

function dayPlan(model: Model, mit: Mit, day: 1 | 2): Day {
  const isDb = model === 'db';
  const m: Mit = day === 1 ? 'none' : mit;
  const runsNone: [number, number][] = isDb ? [[540, 582]] : [[540, 555], [565, 602]];
  if (m === 'none') return { runs: runsNone, onShared: !isDb, onWhaleApi: true, heavy: 1, othersBase: 80, whaleBase: 95, cpuBase: isDb ? 22 : 45 };
  if (m === 'quota') return { runs: [[540, 610]], onShared: !isDb, onWhaleApi: true, heavy: 0.3, othersBase: 80, whaleBase: 95, cpuBase: isDb ? 22 : 45 };
  if (m === 'replica') return { runs: [[540, 582]], onShared: false, onWhaleApi: false, heavy: 1, othersBase: 80, whaleBase: 95, cpuBase: isDb ? 22 : 46 };
  // shard
  if (isDb) return { runs: [[540, 582]], onShared: false, onWhaleApi: true, heavy: 1, othersBase: 80, whaleBase: 95, cpuBase: 22 };
  return { runs: [[540, 582]], onShared: false, onWhaleApi: true, heavy: 1, othersBase: 70, whaleBase: 85, cpuBase: 34 };
}

/** 0..1: báo cáo đang tạo tải bao nhiêu (lên dần 3 phút, xuống 2 phút). */
function intensity(d: Day, t: number) {
  let v = 0;
  for (const [a, b] of d.runs) {
    if (t < a) continue;
    if (t <= b) v = Math.max(v, Math.min(1, (t - a) / 3));
    else v = Math.max(v, Math.max(0, 1 - (t - b) / 2));
  }
  return v;
}

interface M {
  others: number; // p99 của 1.999 tenant khác (ms)
  whale: number; // p99 API của MegaMart (ms)
  cpu: number; // CPU DB phục vụ 1.999 tenant
  report: number; // 0..1 báo cáo đang chạy
  whaleCpu: number; // CPU DB phục vụ API MegaMart (nếu tách)
  bad: number; // số tenant vi phạm SLO
}

function metrics(model: Model, mit: Mit, day: 1 | 2, t: number): M {
  const d = dayPlan(model, mit, day);
  const k = intensity(d, t);
  const peakOthers = d.heavy >= 1 ? 2000 : 140;
  const peakWhale = d.heavy >= 1 ? 2400 : 160;
  const others = d.onShared ? d.othersBase + (peakOthers - d.othersBase) * k : d.othersBase + (day === 2 && mit === 'replica' && model !== 'db' ? 2 * k : 0);
  const whale = d.onWhaleApi ? d.whaleBase + (peakWhale - d.whaleBase) * k : d.whaleBase + 5 * k;
  const cpu = d.cpuBase + (d.onShared ? (d.heavy >= 1 ? 50 : 17) * k : 0);
  const whaleCpu = 12 + (d.onWhaleApi ? (d.heavy >= 1 ? 83 : 20) * k : 0);
  const bad = (others > SLO ? 1999 : 0) + (whale > SLO ? 1 : 0);
  return { others, whale, cpu, report: k, whaleCpu, bad };
}

const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const dec = (n: number, d = 1) => n.toFixed(d).replace('.', ',');
const hm = (t: number) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.round(t % 60)).padStart(2, '0')}`;
const ms = (v: number) => (v >= 1000 ? `${dec(v / 1000)} s` : `${Math.round(v)} ms`);

const MODEL_NAME: Record<Model, string> = { shared: 'chung bảng (tenant_id)', schema: 'schema riêng mỗi tenant', db: 'database riêng mỗi tenant' };
const MIT_NAME: Record<Mit, string> = {
  none: 'không có biện pháp',
  quota: 'quota theo tenant',
  replica: 'tách replica báo cáo',
  shard: 'chuyển MegaMart ra shard riêng',
};

function parse(inputs: Record<string, unknown>) {
  const mo = String(inputs.model ?? 'shared');
  const mi = String(inputs.mitigation ?? 'none');
  const model: Model = mo === 'schema' || mo === 'db' ? mo : 'shared';
  const mit: Mit = mi === 'quota' || mi === 'replica' || mi === 'shard' ? mi : 'none';
  const rls = inputs.rls === true || inputs.rls === 'true';
  return { model, mit, rls };
}

/** Tenant 1777 (Tiệm Bánh Mai) có thấy dữ liệu của tenant khác qua endpoint lỗi không? */
const leaks = (model: Model, rls: boolean) => model === 'shared' && !rls;

/* ---------------- Code ---------------- */

const SQL = `-- tenancy.sql (PostgreSQL 16): chung bảng + RLS + định tuyến shard
CREATE TABLE orders (
  tenant_id   bigint        NOT NULL,
  id          bigint        NOT NULL,
  customer_id bigint        NOT NULL,
  total       numeric(14,2) NOT NULL,
  created_at  timestamptz   NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)          -- mọi index bắt đầu bằng tenant_id
);
CREATE INDEX ON orders (tenant_id, created_at);

-- Row-Level Security: lớp chặn cuối khi code quên WHERE
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;  -- áp cả cho owner của bảng
CREATE POLICY tenant_isolation ON orders
  USING      (tenant_id = nullif(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::bigint);
CREATE ROLE app_rw LOGIN;  -- không SUPERUSER, không BYPASSRLS, không sở hữu bảng
GRANT SELECT, INSERT, UPDATE, DELETE ON orders TO app_rw;

-- Mô hình schema riêng: mỗi tenant một schema đủ 40 bảng
CREATE SCHEMA tenant_1777;
SET LOCAL search_path = tenant_1777;  -- trong transaction; SET (session) sẽ rò qua pool

-- Giới hạn tài nguyên cho đường báo cáo
ALTER ROLE app_report SET statement_timeout = '15min';
ALTER ROLE app_report SET max_parallel_workers_per_gather = 1;
-- Replica riêng cho báo cáo (postgresql.conf của standby):
--   max_standby_streaming_delay = '15min'  -- chờ, thay vì huỷ truy vấn dài
--   hot_standby_feedback = off             -- không làm phình bảng trên primary

-- Bảng định tuyến tenant → shard (app cache 30 s)
CREATE TABLE tenant_routing (
  tenant_id bigint PRIMARY KEY,
  shard     text NOT NULL,                  -- 'pool-1' | 'megamart-1'
  state     text NOT NULL DEFAULT 'active'  -- 'moving' = tạm khoá ghi
);

-- Chuyển MegaMart (42) ra shard riêng: copy + CDC
CREATE PUBLICATION mv_42 FOR TABLE orders WHERE (tenant_id = 42), order_items WHERE (tenant_id = 42);
-- trên megamart-1: CREATE SUBSCRIPTION mv_42 CONNECTION '...' PUBLICATION mv_42;
UPDATE tenant_routing SET state = 'moving' WHERE tenant_id = 42;  -- khoá ghi ~3 s
-- chờ subscription bắt kịp LSN của primary, rồi:
UPDATE tenant_routing SET shard = 'megamart-1', state = 'active' WHERE tenant_id = 42;

-- Báo cáo tháng của MegaMart (chạy 6 cái cùng lúc)
SELECT store_id, product_id, sum(qty), sum(amount) FROM order_items
WHERE tenant_id = 42 AND created_at >= date_trunc('month', now()) GROUP BY 1, 2;

-- Ai đang ăn tài nguyên? (app đặt application_name = tenant)
SELECT application_name, count(*), max(now() - query_start) AS longest
FROM pg_stat_activity WHERE state = 'active' GROUP BY 1 ORDER BY 2 DESC;

-- Endpoint mới /reports/top-customers (lỗi: quên lọc tenant)
SELECT c.name, sum(o.total) AS revenue FROM orders o
JOIN customers c ON c.tenant_id = o.tenant_id AND c.id = o.customer_id
GROUP BY c.name ORDER BY revenue DESC LIMIT 20;
`;

const lineOf = (needle: string, from = 1) => SQL.split('\n').findIndex((l, i) => i + 1 >= from && l.includes(needle)) + 1;
const Q = (a: string, b?: string) => `tenancy.sql:${lineOf(a)}${b ? `-${lineOf(b, lineOf(a))}` : ''}`;

const TENANT: CodeFile['variants'] = {
  go: {
    file: 'tenant.go',
    source: `// tenant.go: mỗi request gắn đúng một tenant, từ JWT tới tận Postgres (net/http + pgx)
func WithTenant(next func(http.ResponseWriter, *http.Request, pgx.Tx)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tid, err := tenantFromJWT(r) // claim "tid" đã ký; KHÔNG lấy từ query/header tuỳ ý «resolve»
		if err != nil {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		if !limiter.Allow(r.Context(), "rl:"+tid, planOf(tid)) { // token bucket theo tenant (Redis) «ratelimit»
			w.Header().Set("Retry-After", "1") «ratelimit»
			http.Error(w, "tenant quota exceeded", http.StatusTooManyRequests) «ratelimit»
			return
		}
		pool := shards.PoolFor(tid) // bảng tenant_routing → pool của shard (cache 30 s) «route»
		tx, err := pool.Begin(r.Context()) «tx»
		if err != nil {
			http.Error(w, "db unavailable", http.StatusServiceUnavailable)
			return
		}
		defer tx.Rollback(r.Context()) // không làm gì nếu đã commit «tx»
		// is_local = true ≡ SET LOCAL: hết transaction là mất, không rò sang request sau «setlocal»
		if _, err := tx.Exec(r.Context(), "SELECT set_config('app.tenant_id', $1, true)", tid); err != nil { «setlocal»
			http.Error(w, "db error", http.StatusInternalServerError)
			return
		}
		next(w, r, tx) // mọi truy vấn trong handler đi qua RLS với tenant này «handler»
		_ = tx.Commit(r.Context()) «tx»
	}
}
`,
  },
  node: {
    file: 'tenant.ts',
    source: `// tenant.ts: mỗi request gắn đúng một tenant, từ JWT tới tận Postgres (Express + pg)
type Handler = (req: Request, res: Response, db: PoolClient) => Promise<void>;

export const withTenant = (handler: Handler) => async (req: Request, res: Response) => {
  const tid = req.auth?.tid; // claim "tid" trong JWT đã kiểm chữ ký; KHÔNG lấy từ query «resolve»
  if (!tid) return res.status(401).end();
  if (!(await limiter.allow(\`rl:\${tid}\`, planOf(tid)))) { // token bucket theo tenant (Redis) «ratelimit»
    return res.set("Retry-After", "1").status(429).send("tenant quota exceeded"); «ratelimit»
  }
  const db = await shards.poolFor(tid).connect(); // tenant_routing → pool của shard «route»
  try {
    await db.query("BEGIN"); «tx»
    // is_local = true ≡ SET LOCAL: hết transaction là mất, không rò sang request sau «setlocal»
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [tid]); «setlocal»
    await handler(req, res, db); // mọi truy vấn đi qua RLS với tenant này «handler»
    await db.query("COMMIT"); «tx»
  } catch (e) {
    await db.query("ROLLBACK"); «tx»
    throw e;
  } finally {
    db.release();
  }
};
`,
  },
  java: {
    file: 'TenantFilter.java',
    source: `// TenantFilter.java: mỗi request gắn đúng một tenant, từ JWT tới tận Postgres (Spring Boot)
@Component
class TenantFilter extends OncePerRequestFilter {
    @Override
    protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain)
            throws ServletException, IOException {
        var auth = (JwtAuthenticationToken) SecurityContextHolder.getContext().getAuthentication();
        String tid = auth.getToken().getClaimAsString("tid"); // claim đã ký; KHÔNG lấy từ query «resolve»
        if (!limiter.tryConsume("rl:" + tid, planOf(tid))) { // token bucket theo tenant (Bucket4j) «ratelimit»
            res.setHeader("Retry-After", "1"); «ratelimit»
            res.sendError(429, "tenant quota exceeded"); «ratelimit»
            return;
        }
        TenantContext.set(tid); // AbstractRoutingDataSource đọc tid → DataSource của shard «route»
        try { chain.doFilter(req, res); } finally { TenantContext.clear(); }
    }
}

@Component
class TenantTx { // service gọi tenantTx.run(() -> repo...) thay cho @Transactional trực tiếp
    @Transactional «tx»
    public <T> T run(Supplier<T> work) {
        // is_local = true ≡ SET LOCAL: hết transaction là mất, không rò sang request sau «setlocal»
        jdbc.queryForObject("SELECT set_config('app.tenant_id', ?, true)", String.class, TenantContext.get()); «setlocal»
        return work.get(); // mọi truy vấn đi qua RLS với tenant này «handler»
    }
}
`,
  },
  csharp: {
    file: 'TenantMiddleware.cs',
    source: `// TenantMiddleware.cs: mỗi request gắn đúng một tenant, từ JWT tới tận Postgres (ASP.NET Core + Npgsql)
app.Use(async (ctx, next) =>
{
    var tid = ctx.User.FindFirst("tid")?.Value; // claim đã ký; KHÔNG lấy từ query «resolve»
    if (tid is null) { ctx.Response.StatusCode = 401; return; }
    using var lease = await perTenant.AcquireAsync(tid, 1, ctx.RequestAborted); // token bucket theo tenant «ratelimit»
    if (!lease.IsAcquired)
    {
        ctx.Response.Headers.RetryAfter = "1"; «ratelimit»
        ctx.Response.StatusCode = 429; return; «ratelimit»
    }
    var ds = shards.DataSourceFor(tid); // tenant_routing → NpgsqlDataSource của shard «route»
    await using var conn = await ds.OpenConnectionAsync(ctx.RequestAborted);
    await using var tx = await conn.BeginTransactionAsync(ctx.RequestAborted); «tx»
    // is_local = true ≡ SET LOCAL: hết transaction là mất, không rò sang request sau «setlocal»
    await using (var cmd = new NpgsqlCommand("SELECT set_config('app.tenant_id', @t, true)", conn, tx)) «setlocal»
    {
        cmd.Parameters.AddWithValue("t", tid);
        await cmd.ExecuteScalarAsync(ctx.RequestAborted); «setlocal»
    }
    ctx.Features.Set(new TenantDb(conn, tx)); // handler dùng conn/tx này, đi qua RLS «handler»
    await next(ctx);
    await tx.CommitAsync(ctx.RequestAborted); «tx»
});
`,
  },
  rust: {
    file: 'tenant.rs',
    source: `// tenant.rs: mỗi request gắn đúng một tenant, từ JWT tới tận Postgres (axum + sqlx)
pub async fn with_tenant(State(app): State<App>, claims: Claims, mut req: Request, next: Next) -> Response {
    let tid = claims.tid; // claim đã ký; KHÔNG lấy từ query «resolve»
    if app.limiter.check_key(&tid).is_err() { // governor: token bucket theo tenant «ratelimit»
        return (StatusCode::TOO_MANY_REQUESTS, [("retry-after", "1")]).into_response(); «ratelimit»
    }
    let pool = app.shards.pool_for(&tid).await; // tenant_routing → pool của shard «route»
    let mut tx = match pool.begin().await { «tx»
        Ok(tx) => tx,
        Err(_) => return StatusCode::SERVICE_UNAVAILABLE.into_response(),
    };
    // is_local = true ≡ SET LOCAL: hết transaction là mất, không rò sang request sau «setlocal»
    let set = sqlx::query("SELECT set_config('app.tenant_id', $1, true)") «setlocal»
        .bind(&tid).execute(&mut *tx).await; «setlocal»
    if set.is_err() {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    req.extensions_mut().insert(TenantTx::new(tx)); // handler lấy tx này, đi qua RLS «handler»
    // handler gọi TenantTx::commit(); không commit thì drop = ROLLBACK «tx»
    next.run(req).await
}
`,
  },
};

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const { model, mit, rls } = parse(inputs);
  const isDb = model === 'db';
  const leak = leaks(model, rls);
  const d1 = (t: number) => metrics(model, mit, 1, t);
  const d2 = (t: number) => metrics(model, mit, 2, t);
  const peak = (day: 1 | 2) => {
    let o = 0;
    let w = 0;
    let c = 0;
    let b = 0;
    for (let t = T_START; t <= T_END; t++) {
      const m = metrics(model, mit, day, t);
      o = Math.max(o, m.others);
      w = Math.max(w, m.whale);
      c = Math.max(c, m.cpu);
      b = Math.max(b, m.bad);
    }
    return { o, w, c, b };
  };
  const P1 = peak(1);
  const P2 = peak(2);
  const plan2 = dayPlan(model, mit, 2);
  const reportEnd2 = plan2.runs[plan2.runs.length - 1][1];

  const r = recorder<S>({
    head: 'ShopCloud · 08:50 · ngày 1',
    phase: { text: 'Bài toán', tone: 'dns' },
    day: 1,
    now: T_START,
    panel: 'tenants',
    hl: -1,
    focus: 'load',
    leaked: false,
    moved: isDb,
    caption: `Mô hình: ${MODEL_NAME[model]} · biện pháp: ${MIT_NAME[mit]} · RLS: ${rls ? 'bật' : 'tắt'}`,
  });

  /* ======== 1. Bài toán ======== */
  r.step({
    title: 'ShopCloud: 2.000 shop, một "cá voi" chiếm 40% dữ liệu',
    note: (
      <>
        <p>
          ShopCloud bán phần mềm quản lý bán hàng cho <b>2.000 shop</b>. Mỗi shop là một <b>tenant</b>: dữ liệu riêng, người dùng riêng, nhưng
          dùng chung code, chung hạ tầng. Tổng 600 GB đơn hàng, 6.000 truy vấn/giây vào Postgres.
        </p>
        <p>
          Phân bố rất lệch: <b>MegaMart</b> (tenant 42) một mình giữ <b>40% dữ liệu</b> và 25% traffic, nặng bằng khoảng 1.000 shop nhỏ cộng
          lại. Shop nhỏ như <b>Tiệm Bánh Mai</b> (tenant 1777) chỉ có 30 MB. Hình bên trái: ô to là MegaMart, mỗi ô nhỏ là 10 tenant. Mọi thiết
          kế multi-tenant phải trả lời hai câu: tenant này có <b>thấy</b> dữ liệu của tenant kia không, và có <b>làm chậm</b> tenant kia không.
        </p>
      </>
    ),
    log: log.app('tenants=2000 data=600GB db_qps=6000 whale=megamart(42) 40% data, 25% traffic'),
  });

  r.step(
    {
      title: 'Ba cách đặt dữ liệu của 2.000 tenant',
      note: (
        <>
          <p>
            <b>Chung bảng</b>: mọi tenant chung bảng <code>orders</code>, phân biệt bằng cột <code>tenant_id</code>. Rẻ, một migration là xong,
            báo cáo toàn hệ thống chỉ một truy vấn. Rủi ro: quên một chữ <code>WHERE tenant_id</code> là lộ dữ liệu chéo.
          </p>
          <p>
            <b>Schema riêng</b>: mỗi tenant một schema với đủ 40 bảng, cùng một database. Cô lập tốt hơn khi đọc ghi, nhưng 2.000 × 40 = 80.000
            bảng làm catalog phình, migration chạy 2.000 lần. <b>Database riêng</b>: cô lập tốt nhất, đắt nhất, khó báo cáo tổng. Bài này đang
            dùng: <b>{MODEL_NAME[model]}</b>.
          </p>
        </>
      ),
      code: Q('CREATE TABLE orders', 'CREATE INDEX'),
      log: log.app(`model=${model}`),
    },
    (s) => {
      s.panel = 'models';
      s.hl = ['shared', 'schema', 'db'].indexOf(model);
    },
  );

  r.step(
    {
      title: model === 'shared' ? 'Chung bảng: mọi khoá và index bắt đầu bằng tenant_id' : model === 'schema' ? 'Schema riêng: 2.000 schema × 40 bảng' : 'Database riêng: 2.000 instance',
      note:
        model === 'shared' ? (
          <>
            <p>
              Khoá chính là <code>(tenant_id, id)</code>, index nào cũng bắt đầu bằng <code>tenant_id</code>. Nhờ vậy truy vấn của một tenant chỉ
              đọc đúng vùng của nó trên B-tree: Tiệm Bánh Mai không phải trả giá cho 200 triệu dòng của MegaMart.
            </p>
            <p>
              Thêm tenant mới chỉ là INSERT một dòng. Rủi ro nằm ở <b>mọi</b> truy vấn phải có điều kiện tenant: một code review sót là đủ lộ dữ
              liệu. Lát nữa ta sẽ thấy chuyện đó xảy ra.
            </p>
          </>
        ) : model === 'schema' ? (
          <>
            <p>
              Mỗi tenant có schema <code>tenant_0001</code> … <code>tenant_2000</code>. App đặt <code>search_path</code> theo tenant, nên{' '}
              <code>SELECT … FROM orders</code> tự đọc bảng của đúng tenant.
            </p>
            <p>
              Cái giá: 80.000 bảng + ~160.000 index làm <code>pg_class</code> có ~250.000 dòng; mỗi backend nạp relcache cho bảng nó chạm tới nên
              RAM mỗi connection tăng; <code>pg_dump</code>, autovacuum, mọi công cụ đọc catalog đều chậm. Thêm một cột là 2.000 lần ALTER: chạy
              ~35 phút, và nếu hỏng ở schema thứ 1.234 thì hệ thống ở trạng thái nửa cũ nửa mới.
            </p>
          </>
        ) : (
          <>
            <p>
              Mỗi tenant một instance Postgres riêng: MegaMart 16 vCPU, shop nhỏ 0,5 vCPU. Không truy vấn nào có thể đọc nhầm sang tenant khác vì
              chúng ở <b>máy khác</b>, và không ai làm chậm được ai.
            </p>
            <p>
              Cái giá: ~2.000 × 20 $ ≈ <b>40.000 $/tháng</b> so với ~6.000 $ của mô hình chung (phần lớn instance ngồi chơi), 2.000 lần migration,
              2.000 bộ backup/monitor, và báo cáo toàn hệ thống phải gom dữ liệu qua ETL/CDC. Lưu ý: "database riêng" mà vẫn nằm chung một instance
              thì <b>vẫn chung CPU, RAM, đĩa, WAL</b>.
            </p>
          </>
        ),
      code: model === 'schema' ? Q('Mô hình schema riêng', 'SET LOCAL search_path') : model === 'db' ? 'tenant:@route' : Q('PRIMARY KEY (tenant_id, id)', 'CREATE INDEX'),
      log: log.app(model === 'shared' ? 'orders: PK(tenant_id,id) 500M rows' : model === 'schema' ? 'pg_class: 251.380 rows, 2000 schemas' : 'instances: 2000 (db-0001..db-2000)'),
    },
    (s) => {
      s.panel = 'layout';
      s.hl = -1;
    },
  );

  r.step(
    {
      title: 'Một request mang tenant từ JWT xuống tận Postgres',
      note: (
        <>
          <p>
            Tenant lấy từ <b>claim đã ký</b> trong JWT, không bao giờ từ tham số người dùng tự gửi. Middleware tra bảng định tuyến để biết tenant
            nằm ở DB nào, mở transaction, rồi gắn tenant vào phiên Postgres bằng{' '}
            {model === 'schema' ? (
              <>
                <code>SET LOCAL search_path</code>
              </>
            ) : (
              <>
                <code>set_config('app.tenant_id', $1, true)</code>
              </>
            )}
            .
          </p>
          <p>
            Tham số thứ ba <code>true</code> nghĩa là <b>chỉ trong transaction này</b>, tương đương <code>SET LOCAL</code> nhưng nhận được tham số
            bind (câu lệnh <code>SET</code> thì không). Hết transaction, giá trị biến mất, connection trả về pool sạch sẽ.
          </p>
        </>
      ),
      code: 'tenant:@resolve,@route,@tx,@setlocal',
      log: log.app('GET /api/orders tid=1777 → shard=pool-1 → BEGIN; set_config(app.tenant_id,1777,true)'),
    },
    (s) => {
      s.panel = 'request';
    },
  );

  /* ======== 2. Ngày 1: noisy neighbor ======== */
  r.step(
    {
      title: `08:55: bình thường, CPU ${Math.round(d1(535).cpu)}%, p99 ${ms(d1(535).others)}`,
      note: (
        <>
          <p>
            Buổi sáng yên bình. {isDb ? 'Instance của các shop thường' : 'Postgres chung'} dùng {Math.round(d1(535).cpu)}% CPU; p99 của 1.999 tenant
            là {ms(d1(535).others)}, của MegaMart là {ms(d1(535).whale)}. SLO cam kết: p99 dưới {SLO} ms.
          </p>
          <p>
            Bảng bên phải là <code>pg_stat_activity</code>. App đặt <code>application_name</code> theo tenant (hoặc gắn comment{' '}
            <code>/* tenant=… */</code> kiểu sqlcommenter) nên mỗi dòng biết của ai. Không có cái này, lúc sự cố bạn chỉ thấy "user app_rw đang
            chạy 40 truy vấn".
          </p>
        </>
      ),
      code: Q('Ai đang ăn', 'GROUP BY 1 ORDER BY 2'),
      log: log.app(`08:55 cpu=${Math.round(d1(535).cpu)}% p99_others=${Math.round(d1(535).others)}ms p99_megamart=${Math.round(d1(535).whale)}ms`),
    },
    (s) => {
      s.phase = { text: 'Ngày 1', tone: 'kernel' };
      s.head = 'ShopCloud · 08:55 · ngày 1';
      s.now = 535;
      s.panel = 'pgact';
    },
  );

  r.step(
    {
      title: '09:00: MegaMart mở báo cáo tháng',
      note: (
        <>
          <p>
            Sáu quản lý vùng của MegaMart cùng mở dashboard "doanh thu tháng theo cửa hàng × sản phẩm". Mỗi dashboard là một truy vấn GROUP BY
            trên ~240 triệu dòng <code>order_items</code>. Postgres chạy song song: 1 leader + 4 parallel worker mỗi truy vấn, tức{' '}
            <b>30 tiến trình</b> ăn CPU liên tục trên máy 32 vCPU, đọc đĩa ~1 GB/s.
          </p>
          <p>
            Không có gì "sai" trong truy vấn này: có index, có điều kiện tenant, là tính năng MegaMart trả tiền để dùng. Vấn đề là nó chạy{' '}
            {isDb ? 'trên instance của chính MegaMart.' : <b>cùng chỗ với 1.999 tenant khác</b>}
          </p>
        </>
      ),
      code: Q('Báo cáo tháng', 'GROUP BY 1, 2'),
      log: [log.app('09:00 megamart: 6 × /reports/monthly'), log.os('09:00 pg: 6 queries × (1 leader + 4 parallel workers)')],
    },
    (s) => {
      s.head = 'ShopCloud · 09:01 · ngày 1';
      s.now = 541;
    },
  );

  const m545 = d1(546);
  r.step(
    {
      title: isDb ? `09:06: MegaMart tự chậm, 1.999 tenant khác không biết gì` : `09:06: p99 của 1.999 tenant khác ${ms(80)} → ${ms(m545.others)}`,
      note: isDb ? (
        <>
          <p>
            Instance của MegaMart lên {Math.round(m545.whaleCpu)}% CPU, API của chính MegaMart chậm tới {ms(m545.whale)}. Các shop khác ở máy khác:
            p99 vẫn {ms(m545.others)}. Đây là lợi thế lớn nhất của database riêng: <b>blast radius = 1 tenant</b>.
          </p>
          <p>Nhưng MegaMart vẫn đau: báo cáo của họ làm chậm chính API bán hàng của họ. Biện pháp ở phần sau vẫn có ích với họ.</p>
        </>
      ) : (
        <>
          <p>
            CPU Postgres {Math.round(m545.cpu)}%. 30 tiến trình báo cáo chiếm gần hết lõi, truy vấn 2 ms của shop nhỏ phải xếp hàng chờ CPU.
            Đọc đĩa 1 GB/s đẩy page cache của hệ điều hành ra ngoài, nên truy vấn trước đây đọc RAM giờ phải đọc đĩa (wait event{' '}
            <code>IO:DataFileRead</code>). Postgres dùng ring buffer 256 KB cho seq scan lớn để bảo vệ shared_buffers, nhưng không bảo vệ được CPU,
            băng thông đĩa và page cache của OS.
          </p>
          <p>
            Kết quả: p99 của <b>1.999 tenant không làm gì sai</b> lên {ms(m545.others)}, gấp {Math.round(m545.others / 80)} lần SLO. Cả 2.000 ô bên
            trái chuyển đỏ. Đó là <b>noisy neighbor</b>.
          </p>
        </>
      ),
      log: [log.warn(`09:06 p99_others=${Math.round(m545.others)}ms p99_megamart=${Math.round(m545.whale)}ms cpu=${Math.round(isDb ? m545.whaleCpu : m545.cpu)}%`), ...(isDb ? [] : [log.warn('09:06 ALERT ApiP99High (all tenants)')])],
    },
    (s) => {
      s.head = 'ShopCloud · 09:06 · ngày 1';
      s.phase = { text: 'Ngày 1 · sự cố', tone: 'danger' };
      s.now = 546;
      s.panel = 'impact';
    },
  );

  r.step(
    {
      title: '09:10: tìm thủ phạm theo tenant',
      note: (
        <>
          <p>
            Dashboard tổng chỉ nói "DB chậm". Câu hỏi đúng: <b>tenant nào</b> đang dùng tài nguyên? Gom <code>pg_stat_activity</code> theo{' '}
            <code>application_name</code>: {isDb ? 'trên instance của MegaMart' : 'trên DB chung'}, 30 trong 41 tiến trình đang chạy là của{' '}
            <code>megamart-report</code>, đã chạy 9 phút.
          </p>
          <p>
            Hệ thống multi-tenant cần <b>mọi chỉ số gắn nhãn tenant</b>: request/giây, CPU-giây DB, số dòng đọc, dung lượng. Cẩn thận cardinality:
            2.000 nhãn trong Prometheus vẫn ổn với vài metric chính, nhưng nhân thêm endpoint × status code thì nổ; gom tenant nhỏ thành nhóm "khác",
            chỉ giữ nhãn riêng cho top 50.
          </p>
        </>
      ),
      code: Q('Ai đang ăn', 'GROUP BY 1 ORDER BY 2'),
      log: log.app('09:10 pg_stat_activity: megamart-report=30 active (longest 9m02s), others=11'),
    },
    (s) => {
      s.head = 'ShopCloud · 09:10 · ngày 1';
      s.now = 550;
      s.panel = 'pgact';
    },
  );

  r.step(
    {
      title: isDb ? '09:42: báo cáo xong, MegaMart về bình thường' : '09:15: huỷ truy vấn, 10 phút sau lại bị',
      note: isDb ? (
        <>
          <p>
            Không ai bị gọi dậy vì tenant khác không bị ảnh hưởng. MegaMart phàn nàn API của họ chậm 42 phút. Ngày 1 kết thúc với{' '}
            <b>{P1.b}</b> tenant vi phạm SLO.
          </p>
          <p>Đó là lý do nhiều SaaS cho khách Enterprise lựa chọn "instance riêng" với giá cao hơn: họ mua sự cô lập.</p>
        </>
      ) : (
        <>
          <p>
            On-call chạy <code>pg_cancel_backend</code> cho 6 truy vấn báo cáo lúc 09:15: p99 về 95 ms ngay. 09:25 quản lý MegaMart thấy dashboard
            lỗi, bấm "tải lại"... Báo cáo chạy lại, mọi thứ đỏ tới 10:02. Gọi điện cho MegaMart xin đừng mở báo cáo thì không phải là giải pháp: đó
            là khách trả nhiều tiền nhất.
          </p>
          <p>
            Ngày 1: <b>{fmt(P1.b)}</b> tenant vi phạm SLO, hơn 50 phút. Bài học: <b>tài nguyên chung cần giới hạn theo tenant</b>, nếu không tenant
            lớn nhất sẽ quyết định trải nghiệm của mọi tenant.
          </p>
        </>
      ),
      log: isDb ? log.ok('09:42 megamart report done') : [log.app("09:15 SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE application_name='megamart-report'"), log.warn('09:25 megamart: report re-run'), log.ok('10:02 report done, p99 back to 80ms')],
    },
    (s) => {
      s.head = `ShopCloud · ${isDb ? '09:45' : '10:05'} · ngày 1`;
      s.now = isDb ? 585 : 605;
      s.panel = 'impact';
    },
  );

  /* ======== 3. Biện pháp ======== */
  const mitNote: Record<Mit, ReactNode> = {
    none: (
      <>
        <p>
          Bạn chọn <b>không thêm biện pháp nào</b>. Cũng là một lựa chọn thật: nhiều đội trì hoãn vì "MegaMart chỉ mở báo cáo cuối tháng". Nhưng ngày
          mai 9:00 họ lại mở.
        </p>
        <p>Đổi Inputs sang "quota theo tenant", "tách replica báo cáo" hoặc "chuyển MegaMart ra shard riêng" để so sánh.</p>
      </>
    ),
    quota: (
      <>
        <p>
          <b>Quota theo tenant</b> ở ba tầng. (1) Gateway: token bucket theo <code>tenant_id</code>, mức theo gói (MegaMart 1.500 req/s, gói Basic
          20 req/s), vượt thì 429. (2) Việc nặng (báo cáo, export) vào <b>hàng đợi công bằng</b>: mỗi tenant tối đa 1 job nặng cùng lúc, toàn cụm
          tối đa 4, xoay vòng giữa các tenant (fair queuing) thay vì ai đến trước được trước. (3) Role báo cáo trong Postgres:{' '}
          <code>max_parallel_workers_per_gather = 1</code>, <code>statement_timeout = 15min</code>.
        </p>
        <p>
          Báo cáo của MegaMart vẫn chạy, chỉ <b>chậm hơn</b>: 2 tiến trình thay vì 30. Đó là đánh đổi: công bằng cho 1.999 tenant, MegaMart chờ báo
          cáo lâu hơn.
        </p>
      </>
    ),
    replica: (
      <>
        <p>
          <b>Tách đường báo cáo</b>: mọi endpoint <code>/reports/*</code> đọc từ một <b>replica riêng cho báo cáo</b>, không dùng chung replica
          phục vụ API. Primary chỉ còn OLTP. Về lâu dài, báo cáo lớn nên chuyển sang kho cột (ClickHouse/BigQuery) nạp qua CDC, xem{' '}
          <a href="#/lesson/olap-columnar">OLAP & lưu trữ cột</a>.
        </p>
        <p>
          Bẫy ở replica: truy vấn dài xung đột với WAL replay (VACUUM trên primary dọn dòng mà truy vấn đang đọc). Mặc định sau 30 s Postgres huỷ
          truy vấn: <i>canceling statement due to conflict with recovery</i>. Bật <code>hot_standby_feedback</code> thì primary giữ lại dòng chết
          → bảng phình. Với replica chỉ dành cho báo cáo, chọn <code>max_standby_streaming_delay = 15min</code>: chấp nhận replica trễ vài phút.
        </p>
      </>
    ),
    shard: isDb ? (
      <>
        <p>
          Với database riêng, MegaMart <b>đã</b> ở máy riêng: "chuyển ra shard riêng" không thay đổi gì. Ngày 2 sẽ giống ngày 1. Nếu muốn API của
          MegaMart không bị báo cáo của chính họ làm chậm, cần thêm replica báo cáo cho instance của họ.
        </p>
        <p>Đổi mô hình sang "chung bảng" để xem quá trình chuyển một tenant lớn ra shard riêng khi hệ thống vẫn chạy.</p>
      </>
    ) : (
      <>
        <p>
          <b>Tách cá voi</b>: 1.999 tenant ở lại <code>pool-1</code>, MegaMart sang <code>megamart-1</code> (máy riêng, tính tiền theo gói
          Enterprise). Đây là mô hình lai phổ biến: tenant nhỏ dùng chung (pool), tenant lớn ở riêng (silo). Chìa khoá là{' '}
          <b>bảng định tuyến tenant → shard</b>: app không hard-code tenant ở đâu, chỉ tra bảng.
        </p>
        <p>
          Khác với sharding theo hash (xem <a href="#/lesson/sharding">Sharding</a>), định tuyến theo bảng (directory) cho phép chuyển <b>đúng một</b>{' '}
          tenant bằng cách sửa một dòng, sau khi đã copy dữ liệu.
        </p>
      </>
    ),
  };
  r.step(
    {
      title: `Biện pháp: ${MIT_NAME[mit]}`,
      note: mitNote[mit],
      code: mit === 'quota' ? 'tenant:@ratelimit' : mit === 'shard' && !isDb ? Q('Bảng định tuyến', "state     text") : mit === 'replica' ? Q('Replica riêng cho báo cáo', 'hot_standby_feedback') : undefined,
      log: log.app(`mitigation=${mit}`),
    },
    (s) => {
      s.phase = { text: 'Biện pháp', tone: 'ok' };
      s.head = `Biện pháp: ${MIT_NAME[mit]}`;
      s.now = T_END;
      s.panel = 'mit';
      s.hl = -1;
    },
  );

  if (mit === 'quota') {
    r.step(
      {
        title: 'Giới hạn ở DB: role báo cáo và statement_timeout',
        note: (
          <>
            <p>
              Rate limit ở gateway chỉ đếm <b>số request</b>, mà một request báo cáo nặng gấp 100.000 lần một request xem đơn. Nên phải giới hạn cả{' '}
              <b>chi phí</b>: chạy báo cáo bằng role <code>app_report</code> có <code>max_parallel_workers_per_gather = 1</code> và{' '}
              <code>statement_timeout = 15min</code>; số job nặng cùng lúc do hàng đợi công bằng kiểm soát.
            </p>
            <p>
              Postgres không có "CPU quota theo tenant" sẵn. Muốn chặt hơn nữa thì phải tách tài nguyên vật lý (replica, shard) hoặc đo CPU-giây theo
              tenant (từ <code>pg_stat_statements</code> + comment) để tính tiền và hạ mức quota cho ai dùng quá.
            </p>
          </>
        ),
        code: Q('Giới hạn tài nguyên', 'max_parallel'),
        log: log.app('ALTER ROLE app_report SET max_parallel_workers_per_gather = 1; statement_timeout = 15min'),
      },
      (s) => {
        s.hl = 4;
      },
    );
  }

  if (mit === 'shard' && !isDb) {
    r.step(
      {
        title: 'Copy + CDC: publication chỉ lấy dòng của tenant 42',
        note: (
          <>
            <p>
              Từ PostgreSQL 15, publication lọc được theo dòng: <code>FOR TABLE orders WHERE (tenant_id = 42)</code>
              {model === 'schema' ? (
                <>
                  {' '}
                  (với schema riêng còn gọn hơn: <code>FOR TABLES IN SCHEMA tenant_0042</code>)
                </>
              ) : null}
              . Subscription trên <code>megamart-1</code> tự copy snapshot 240 GB (~3 giờ) rồi stream mọi thay đổi xảy ra trong lúc copy. Trong suốt
              thời gian đó MegaMart vẫn đọc ghi bình thường trên <code>pool-1</code>.
            </p>
            <p>
              Chuẩn bị trước: sequence/ID phải không đụng nhau (dùng ID toàn cục, xem <a href="#/lesson/id-generation">Sinh ID</a>), schema hai bên
              giống hệt, và theo dõi độ trễ CDC tới khi còn dưới 1 giây.
            </p>
          </>
        ),
        code: Q('CREATE PUBLICATION', 'CREATE SUBSCRIPTION'),
        log: [log.app('CREATE PUBLICATION mv_42 ... WHERE (tenant_id = 42)'), log.os('megamart-1: initial sync 240GB done in 2h51m; streaming lag=0.4s')],
      },
      (s) => {
        s.panel = 'move';
        s.hl = 1;
      },
    );
    r.step(
      {
        title: 'Khoá ghi 3 giây, đổi một dòng định tuyến',
        note: (
          <>
            <p>
              Đặt <code>state = 'moving'</code>: middleware thấy trạng thái này thì cho MegaMart đọc nhưng <b>tạm giữ lệnh ghi</b> (chờ tối đa 5 s
              hoặc trả 503 có Retry-After). Ghi đã dừng, chờ subscription bắt kịp LSN cuối của primary (thường &lt; 1 s), đổi{' '}
              <code>shard = 'megamart-1'</code>, mở ghi. Tổng thời gian MegaMart không ghi được: ~3 giây.
            </p>
            <p>
              Sau đó: so số dòng và checksum từng bảng giữa hai bên, giữ dữ liệu cũ trên pool-1 một tuần làm đường lui, rồi xoá theo lô nhỏ để
              không tạo bão WAL. Quy trình đầy đủ xem <a href="#/lesson/live-data-migration">Thay database khi hệ thống đang chạy</a>.
            </p>
          </>
        ),
        code: Q("UPDATE tenant_routing SET state = 'moving'", "SET shard = 'megamart-1'"),
        log: [log.app("UPDATE tenant_routing SET state='moving' WHERE tenant_id=42"), log.ok('lag=0 → shard=megamart-1, state=active (write pause 2.8s)')],
      },
      (s) => {
        s.hl = 4;
        s.moved = true;
      },
    );
  }

  const m2 = d2(546);
  r.step(
    {
      title: `Ngày 2, 09:06: cùng báo cáo, p99 1.999 tenant ${ms(m2.others)}`,
      note: (
        <>
          <p>
            Cùng 6 dashboard lúc 9:00. Đường mờ trên biểu đồ là ngày 1, đường đậm là hôm nay. p99 của 1.999 tenant: <b>{ms(m2.others)}</b> (ngày 1:{' '}
            {ms(m545.others)}). p99 API của MegaMart: <b>{ms(m2.whale)}</b>.
          </p>
          <p>
            {mit === 'none' && 'Không có gì thay đổi, ngày 2 lặp lại y hệt ngày 1.'}
            {mit === 'quota' &&
              (isDb
                ? 'Instance của MegaMart giờ chỉ chạy 2 tiến trình báo cáo: API của họ chậm nhẹ thay vì chậm 25 lần.'
                : `CPU DB chung chỉ lên ${Math.round(m2.cpu)}%: báo cáo vẫn chạy nhưng chỉ 2 tiến trình. Shop nhỏ chậm nhẹ, vẫn trong SLO.`)}
            {mit === 'replica' && 'Báo cáo chạy trên replica riêng (CPU replica lên 95%, không ai khác dùng nó). Primary gần như không biết có báo cáo.'}
            {mit === 'shard' &&
              (isDb
                ? 'Giống ngày 1: MegaMart đã ở máy riêng từ đầu.'
                : `DB chung giờ nhẹ hẳn (CPU ${Math.round(m2.cpu)}%) vì 25% traffic đã đi. MegaMart tự gánh báo cáo của mình trên megamart-1: API của họ chậm, nhưng là chuyện trong nhà, và có thể mua thêm replica cho riêng họ.`)}
          </p>
        </>
      ),
      log: log.app(`day2 09:06 p99_others=${Math.round(m2.others)}ms p99_megamart=${Math.round(m2.whale)}ms cpu_shared=${Math.round(m2.cpu)}%`),
    },
    (s) => {
      s.day = 2;
      s.phase = { text: 'Ngày 2', tone: 'ok' };
      s.head = 'ShopCloud · 09:06 · ngày 2';
      s.now = 546;
      s.panel = 'impact';
      s.hl = -1;
      s.moved = isDb || mit === 'shard';
    },
  );

  r.step(
    {
      title: 'So sánh ngày 1 và ngày 2',
      note: (
        <>
          <p>
            Tenant vi phạm SLO lúc tệ nhất: ngày 1 <b>{fmt(P1.b)}</b>, ngày 2 <b>{fmt(P2.b)}</b>. Báo cáo của MegaMart xong lúc {hm(reportEnd2)}{' '}
            (ngày 1: {isDb ? '09:42' : '10:02, sau một lần bị huỷ'}).
          </p>
          <p>
            Không biện pháp nào miễn phí. Quota làm tenant lớn chờ lâu hơn. Replica báo cáo tốn thêm một máy và dữ liệu báo cáo trễ vài giây tới vài
            phút. Shard riêng tốn máy, tốn công vận hành, và báo cáo toàn hệ thống giờ phải gộp hai nơi. Trong thực tế thường dùng <b>cả ba</b>: quota
            cho mọi tenant, đường báo cáo tách riêng, và tách tenant khi nó vượt một ngưỡng (vd &gt; 5% tài nguyên).
          </p>
        </>
      ),
      log: log.app(`day1: bad=${P1.b} peak_p99=${Math.round(P1.o)}ms | day2: bad=${P2.b} peak_p99=${Math.round(P2.o)}ms`),
    },
    (s) => {
      s.head = 'ShopCloud · 10:20 · ngày 2';
      s.now = T_END;
      s.panel = 'compare';
    },
  );

  /* ======== 4. Rò rỉ dữ liệu ======== */
  r.step(
    {
      title: '14:00: endpoint mới quên lọc tenant',
      note: (
        <>
          <p>
            Chiều ngày 2, tính năng "Top 20 khách hàng" lên production. Dev viết truy vấn, test trên máy với dữ liệu của <b>một</b> tenant: chạy
            đúng. Code review bỏ sót: câu SQL <b>không có</b> <code>WHERE tenant_id</code>.
          </p>
          <p>
            Lỗi kiểu này không bao giờ lộ ra trong test một-tenant, không làm hỏng chức năng, không sinh log lỗi. Nó chỉ lộ ra khi một khách hàng
            nhìn thấy tên khách của người khác.
          </p>
        </>
      ),
      code: Q('Endpoint mới', 'LIMIT 20'),
      log: log.app('14:00 deploy v5.12: GET /api/reports/top-customers'),
    },
    (s) => {
      s.phase = { text: 'Rò rỉ dữ liệu', tone: 'danger' };
      s.head = 'ShopCloud · 14:00 · ngày 2';
      s.now = 840;
      s.focus = 'leak';
      s.leaked = leak;
      s.panel = 'leak';
      s.hl = 0;
    },
  );

  r.step(
    {
      title: leak ? 'Tiệm Bánh Mai thấy khách hàng của shop khác' : 'Tiệm Bánh Mai chỉ thấy khách của mình',
      note: leak ? (
        <>
          <p>
            Chủ Tiệm Bánh Mai mở trang và thấy "Cty Phân phối Hưng Thịnh: 8,2 tỷ"... toàn khách của{' '}
            {mit === 'shard' ? 'các shop khác trên pool-1' : 'MegaMart và các shop lớn'}. 14:40 ticket hỗ trợ: "sao tôi thấy khách của người khác?".
            Trong 40 phút, 37 tenant đã mở trang này. {mit === 'shard' ? 'MegaMart thoát vì đã ở shard riêng, nhưng 1.999 tenant trên pool-1 thì không: tách shard là biện pháp hiệu năng, không phải biện pháp bảo mật.' : ''}
          </p>
          <p>
            Đây là <b>sự cố bảo mật</b>, không phải bug giao diện: rollback ngay, xác định ai đã xem dữ liệu của ai (log truy cập theo tenant), báo
            cho khách bị ảnh hưởng theo hợp đồng và quy định bảo vệ dữ liệu cá nhân (ở Việt Nam là Luật Bảo vệ dữ liệu cá nhân; GDPR nếu có khách châu Âu, hạn báo 72 giờ).
          </p>
        </>
      ) : (
        <>
          <p>
            {model === 'shared' && (
              <>
                RLS đang bật: Postgres tự thêm điều kiện <code>tenant_id = 1777</code> vào mọi truy vấn trên <code>orders</code> và{' '}
                <code>customers</code>. Câu SQL quên WHERE vẫn chỉ trả khách của Tiệm Bánh Mai. Bug vẫn là bug (truy vấn quét theo kế hoạch tệ hơn
                nếu không có index phù hợp), nhưng <b>không lộ dữ liệu</b>.
              </>
            )}
            {model === 'schema' && (
              <>
                <code>search_path = tenant_1777</code> nên <code>FROM orders</code> chỉ chạm bảng của Tiệm Bánh Mai. Quên WHERE vô hại{' '}
                {rls ? '(RLS ở mô hình này không cần thiết)' : ''}. Nhưng hàng rào nằm ở <b>một câu SET</b>: nếu ai đó dùng <code>SET</code> (cấp
                session) thay vì <code>SET LOCAL</code> qua PgBouncer chế độ transaction, request sau của tenant khác có thể chạy với search_path cũ.
              </>
            )}
            {model === 'db' && (
              <>
                Tiệm Bánh Mai có database riêng, trong đó chỉ có dữ liệu của chính họ. Quên WHERE vô hại {rls ? '(RLS ở mô hình này không cần thiết)' : ''}.
                Rủi ro dịch sang chỗ khác: <b>định tuyến</b>. Cache "tenant → DSN" sai khoá, hoặc pool connection dùng chung giữa các DB, là lộ cả
                database.
              </>
            )}
          </p>
          <p>Thử đổi Inputs: mô hình "chung bảng" và tắt RLS để thấy chuyện gì xảy ra.</p>
        </>
      ),
      log: leak ? [log.warn('14:00–14:40 top-customers: 37 tenants received rows of other tenants'), log.warn('14:41 rollback v5.12; SEC-INC opened')] : log.ok('top-customers: 20 rows, all tenant_id=1777'),
    },
    (s) => {
      s.now = 880;
      s.head = `ShopCloud · 14:40 · ${leak ? 'lộ dữ liệu' : 'an toàn'}`;
      s.leaked = leak;
      s.hl = 1;
    },
  );

  r.step(
    {
      title: model === 'shared' ? 'Row-Level Security: lớp chặn cuối cùng' : model === 'schema' ? 'search_path: hàng rào của mô hình schema' : 'Định tuyến DSN: hàng rào của mô hình DB riêng',
      note:
        model === 'shared' ? (
          <>
            <p>
              <code>ENABLE ROW LEVEL SECURITY</code> + một policy: mọi SELECT/UPDATE/DELETE chỉ thấy dòng có{' '}
              <code>tenant_id = current_setting('app.tenant_id')</code>, mọi INSERT/UPDATE phải thoả <code>WITH CHECK</code>. Không set tenant thì
              biểu thức là NULL, không dòng nào khớp: <b>mặc định đóng</b>. <code>nullif(…, '')</code> vì sau khi một transaction đặt biến rồi kết
              thúc, phiên đó đọc lại sẽ được chuỗi rỗng chứ không phải NULL.
            </p>
            <p>
              <code>FORCE ROW LEVEL SECURITY</code> vì owner của bảng mặc định bỏ qua RLS; role của app không phải superuser, không có{' '}
              <code>BYPASSRLS</code>. RLS không thay thế <code>WHERE tenant_id</code> trong code: code vẫn phải lọc (để dùng index tốt), RLS là lưới
              an toàn khi code quên.
            </p>
          </>
        ) : model === 'schema' ? (
          <>
            <p>
              Mỗi transaction bắt đầu bằng <code>SET LOCAL search_path = tenant_xxxx</code>. Không bao giờ dùng tên bảng có schema cứng trong code
              chung, và tắt quyền <code>USAGE</code> của role app trên schema của tenant khác nếu muốn chặt hơn (mỗi tenant một role: 2.000 role).
            </p>
            <p>
              Cạm bẫy lớn nhất: <code>SET search_path</code> không có LOCAL qua pooler chế độ transaction. Connection về pool vẫn mang search_path
              của tenant trước; request tiếp theo nếu lỗi trước khi kịp SET sẽ đọc nhầm schema.
            </p>
          </>
        ) : (
          <>
            <p>
              Hàng rào là <b>chọn đúng connection</b>: middleware tra <code>tenant → DSN</code> rồi mở connection tới đúng database. Mỗi database có
              user riêng, mật khẩu riêng; user của tenant A không có quyền CONNECT vào database của tenant B.
            </p>
            <p>
              Hai lỗi kinh điển: cache tra cứu dùng khoá sai (vd theo subdomain chưa chuẩn hoá) và một pool dùng chung nhiều DSN. Kiểm thử phải
              có trường hợp "request của A không bao giờ chạm DSN của B".
            </p>
          </>
        ),
      code: model === 'shared' ? Q('Row-Level Security', 'GRANT SELECT') : model === 'schema' ? Q('Mô hình schema riêng', 'SET LOCAL search_path') : 'tenant:@route',
      log: log.app(model === 'shared' ? 'CREATE POLICY tenant_isolation ON orders USING (tenant_id = …)' : model === 'schema' ? 'SET LOCAL search_path = tenant_1777' : 'route tid=1777 → postgres://db-1777…'),
    },
    (s) => {
      s.panel = 'rls';
      s.hl = -1;
    },
  );

  r.step(
    {
      title: 'Cạm bẫy: pool, owner, job nền và view',
      note: (
        <>
          <p>
            Bảng bên phải là những đường vòng qua hàng rào hay gặp nhất. Hai cái nguy hiểm nhất với hệ thống có connection pool (PgBouncer, pool
            trong app): <b>đặt tenant cấp session</b> (rò sang request sau dùng lại connection) và <b>đặt tenant ngoài transaction</b> (với PgBouncer
            chế độ transaction, câu SET và câu SELECT có thể chạy trên hai connection server khác nhau).
          </p>
          <p>
            Job nền và migration không có request nên không có tenant: hoặc lặp từng tenant và set rõ ràng, hoặc chạy bằng role riêng có quyền
            BYPASSRLS và được review kỹ. View mặc định chạy với quyền của người tạo: dùng <code>security_invoker = on</code> (PostgreSQL 15+).
          </p>
        </>
      ),
      code: 'tenant:@tx,@setlocal,@handler',
      log: log.warn('pgbouncer pool_mode=transaction: SET (session) on server conn leaks to next client'),
    },
    (s) => {
      s.hl = 1;
    },
  );

  r.step(
    {
      title: 'Kiểm thử cô lập chạy trong CI',
      note: (
        <>
          <p>
            Cô lập tenant phải được <b>kiểm thử tự động</b>, không trông vào review. Test tích hợp tạo hai tenant A và B với dữ liệu, rồi với từng
            endpoint đọc: gọi bằng token của A và khẳng định không có dòng nào của B. Thêm một test quét catalog: bảng nào có cột{' '}
            <code>tenant_id</code> mà chưa bật RLS thì CI đỏ.
          </p>
          <p>
            Kết hợp với lint SQL (truy vấn chạm bảng có <code>tenant_id</code> mà không lọc) và theo dõi runtime: log cảnh báo khi một response chứa
            <code> tenant_id</code> khác tenant của token. Xem thêm <a href="#/lesson/authorization-rbac">Phân quyền RBAC</a>.
          </p>
        </>
      ),
      log: log.ok('CI: tenant-isolation suite 142 endpoints × 2 tenants: PASS; tables without RLS: 0'),
    },
    (s) => {
      s.panel = 'tests';
      s.hl = -1;
    },
  );

  /* ======== 5. Tổng kết ======== */
  r.step(
    {
      title: 'Chọn mô hình: đánh đổi và chi phí',
      note: (
        <>
          <p>
            Không có mô hình tốt nhất, chỉ có mô hình hợp với <b>phân bố tenant</b> và <b>yêu cầu hợp đồng</b>. Hàng nghìn tenant nhỏ: chung bảng +
            RLS + quota là mặc định hợp lý. Vài chục tenant lớn, có yêu cầu cô lập/kiểm toán: database riêng. Thực tế phổ biến nhất là <b>lai</b>:
            pool cho đa số, silo cho cá voi, và bảng định tuyến để chuyển một tenant giữa hai bên.
          </p>
          <p>
            Câu hỏi để chọn: tenant lớn nhất chiếm bao nhiêu tài nguyên? Có hợp đồng nào đòi dữ liệu ở máy riêng/region riêng? Đội có vận hành nổi
            2.000 database không? Báo cáo toàn hệ thống cần realtime không?
          </p>
        </>
      ),
      log: log.app('recommend: pool (shared + RLS + quota) + silo for tenants > 5% resources'),
    },
    (s) => {
      s.phase = { text: 'Tổng kết', tone: 'dns' };
      s.head = 'Chọn mô hình';
      s.panel = 'models';
      s.hl = ['shared', 'schema', 'db'].indexOf(model);
      s.focus = 'load';
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Hai rủi ro của multi-tenant: <b>lộ dữ liệu chéo</b> và <b>noisy neighbor</b>. Lộ dữ liệu chặn bằng nhiều lớp: tenant từ claim đã ký,
            set tenant trong transaction, RLS mặc định đóng, kiểm thử chéo tenant trong CI. Noisy neighbor chặn bằng: đo tài nguyên theo tenant,
            quota theo request và theo chi phí, tách đường báo cáo, và tách tenant lớn ra shard riêng bằng bảng định tuyến (copy + CDC + khoá ghi vài
            giây).
          </p>
          <p>
            Với cấu hình này: ngày 1 có {fmt(P1.b)} tenant vi phạm SLO, ngày 2 có {fmt(P2.b)}; endpoint lỗi {leak ? 'đã làm lộ dữ liệu' : 'không làm lộ dữ liệu'}.
            Thử đổi Inputs: mô hình (chung bảng / schema / DB riêng), biện pháp (không / quota / replica / shard), và bật/tắt RLS.
          </p>
        </>
      ),
      log: log.ok(`day1_bad=${P1.b} day2_bad=${P2.b} leak=${leak}`),
    },
    (s) => {
      s.head = 'Tổng kết';
      s.panel = 'compare';
      s.hl = -1;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const statusTone = (p: number): Tone => (p > 1000 ? 'danger' : p > SLO ? 'kernel' : 'ok');

function Mosaic({ s, cur, model, rls, mit }: { s: S; cur: M; model: Model; rls: boolean; mit: Mit }) {
  const X = 20;
  const Y = 48;
  const leakMode = s.focus === 'leak';
  const leakedPool = leakMode && s.leaked;
  const whaleLeaked = leakedPool && !(mit === 'shard' && model !== 'db');
  const cellTone: Tone = leakMode ? (leakedPool ? 'danger' : 'ok') : statusTone(cur.others);
  const whaleTone: Tone = leakMode ? (whaleLeaked ? 'danger' : 'ok') : statusTone(cur.whale);
  const CX = X + 124;
  const CY = Y + 52;
  const P = 8.6;
  const mine = 177;
  return (
    <g>
      <Box x={X} y={Y} w={310} h={210} title="2.000 tenant" sub={leakMode ? 'dữ liệu có bị tenant 1777 nhìn thấy?' : 'màu = p99 so với SLO 300 ms'} tone="app" />
      <g className={`tone-${whaleTone}`}>
        <rect x={X + 12} y={CY} width={102} height={136} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 2 }} />
      </g>
      <Label x={X + 63} y={CY + 26} size={14} weight={700} anchor="middle">
        MegaMart
      </Label>
      <Label x={X + 63} y={CY + 44} size={12} anchor="middle" tone="muted">
        40% dữ liệu
      </Label>
      <Label x={X + 63} y={CY + 80} size={13} anchor="middle" tone={whaleTone} mono>
        {leakMode ? (whaleLeaked ? 'bị lộ' : 'an toàn') : ms(cur.whale)}
      </Label>
      <Label x={X + 63} y={CY + 120} size={11} anchor="middle" tone="muted">
        {s.moved && !leakMode ? (model === 'db' ? 'instance riêng' : 'shard riêng') : 'tenant 42'}
      </Label>
      {Array.from({ length: 200 }).map((_, i) => {
        const cx = CX + (i % 20) * P;
        const cy = CY + Math.floor(i / 20) * P;
        const isMine = i === mine;
        const tone: Tone = isMine && leakMode ? 'app' : cellTone;
        return <rect key={i} x={cx} y={cy} width={P - 1.6} height={P - 1.6} rx={1.5} className={`tone-${tone}`} style={{ fill: 'var(--tone)', opacity: isMine ? 1 : 0.55 }} />;
      })}
      <rect x={CX + (mine % 20) * P - 2.5} y={CY + Math.floor(mine / 20) * P - 2.5} width={P + 3.4} height={P + 3.4} rx={2} style={{ fill: 'none', stroke: 'var(--text)', strokeWidth: 1.5 }} />
      <Label x={CX} y={CY + 104} size={12} tone="muted">
        mỗi ô = 10 tenant · ▢ = Tiệm Bánh Mai
      </Label>
      <Label x={CX} y={CY + 124} size={13} tone={leakMode ? (leakedPool ? 'danger' : 'ok') : statusTone(cur.others)} mono>
        {leakMode ? (leakedPool ? (rls ? 'lộ' : 'lộ dữ liệu chéo') : 'không lộ') : `p99 ${ms(cur.others)}`}
      </Label>
    </g>
  );
}

function Resources({ s, cur, model, mit }: { s: S; cur: M; model: Model; mit: Mit }) {
  const X = 345;
  const W = 255;
  const quota = s.day === 2 && mit === 'quota';
  const replica = s.day === 2 && mit === 'replica';
  const bar = (x: number, y: number, w: number, parts: { v: number; tone: Tone }[]) => {
    let acc = 0;
    return (
      <g>
        <rect x={x} y={y} width={w} height={12} rx={3} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
        {parts.map((p, i) => {
          const pw = (Math.min(100 - acc, p.v) / 100) * w;
          const el = <rect key={i} x={x + (acc / 100) * w} y={y} width={Math.max(0, pw)} height={12} className={`tone-${p.tone}`} style={{ fill: 'var(--tone)', opacity: 0.75 }} />;
          acc += p.v;
          return el;
        })}
      </g>
    );
  };
  const reportCpu = cur.cpu - (s.day === 2 && mit === 'shard' && model !== 'db' ? 34 : model === 'db' ? 22 : 45);
  return (
    <g>
      <Box x={X} y={48} w={W} h={56} title="API gateway" sub={quota ? 'quota theo tenant: bật' : 'chưa giới hạn theo tenant'} tone={quota ? 'ok' : 'net'} />
      <Wire from={[331, 76]} to={[X - 1, 76]} arrow="end" tone="muted" />
      {model === 'db' ? (
        <g>
          <Box x={X} y={114} w={W} h={144} title="2.000 instance Postgres" sub="mỗi tenant một máy" tone="kernel" />
          {Array.from({ length: 24 }).map((_, i) => (
            <rect key={i} x={X + 14 + (i % 12) * 19} y={114 + 50 + Math.floor(i / 12) * 14} width={15} height={10} rx={2} className="tone-ok" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
          ))}
          <Label x={X + 12} y={114 + 96} size={12} tone="muted">
            db-42 (MegaMart) CPU
          </Label>
          {bar(X + 12, 114 + 104, 160, [
            { v: 12, tone: 'dns' },
            { v: cur.whaleCpu - 12, tone: 'danger' },
          ])}
          <Label x={X + 180} y={114 + 114} size={12} tone={cur.whaleCpu > 85 ? 'danger' : 'ok'} mono>
            {`${Math.round(cur.whaleCpu)}%`}
          </Label>
          <Label x={X + 12} y={114 + 134} size={11} tone="muted">
            {replica ? '+ replica báo cáo của db-42' : 'tenant khác: máy riêng, ~20% CPU'}
          </Label>
        </g>
      ) : s.moved ? (
        <g>
          <Box x={X} y={114} w={125} h={144} title="pool-1" sub="1.999 tenant" tone="kernel" />
          {bar(X + 10, 114 + 56, 105, [{ v: cur.cpu, tone: 'app' }])}
          <Label x={X + 10} y={114 + 90} size={13} tone={cur.cpu > 85 ? 'danger' : 'ok'} mono>
            {`CPU ${Math.round(cur.cpu)}%`}
          </Label>
          <Box x={X + 132} y={114} w={123} h={144} title="megamart-1" sub="chỉ tenant 42" tone="dns" />
          {bar(X + 142, 114 + 56, 103, [
            { v: 12, tone: 'dns' },
            { v: cur.whaleCpu - 12, tone: 'danger' },
          ])}
          <Label x={X + 142} y={114 + 90} size={13} tone={cur.whaleCpu > 85 ? 'danger' : 'ok'} mono>
            {`CPU ${Math.round(cur.whaleCpu)}%`}
          </Label>
          <Wire from={[X + 60, 105]} to={[X + 60, 113]} arrow="end" tone="muted" />
          <Wire from={[X + 190, 105]} to={[X + 190, 113]} arrow="end" tone="muted" />
        </g>
      ) : replica ? (
        <g>
          <Box x={X} y={114} w={125} h={144} title="primary" sub="API 2.000 tenant" tone="kernel" />
          {bar(X + 10, 114 + 56, 105, [{ v: cur.cpu, tone: 'app' }])}
          <Label x={X + 10} y={114 + 90} size={13} tone="ok" mono>
            {`CPU ${Math.round(cur.cpu)}%`}
          </Label>
          <Box x={X + 132} y={114} w={123} h={144} title="replica báo cáo" sub="/reports/*" tone="net" />
          {bar(X + 142, 114 + 56, 103, [{ v: 8 + 87 * cur.report, tone: 'danger' }])}
          <Label x={X + 142} y={114 + 90} size={13} tone={cur.report > 0.5 ? 'danger' : 'ok'} mono>
            {`CPU ${Math.round(8 + 87 * cur.report)}%`}
          </Label>
          <Label x={X + 142} y={114 + 112} size={11} tone="muted">
            {`lag ${cur.report > 0.5 ? '40 s' : '0,3 s'}`}
          </Label>
          <Wire from={[X + 60, 105]} to={[X + 60, 113]} arrow="end" tone="muted" />
          <Wire from={[X + 190, 105]} to={[X + 190, 113]} arrow="end" tone="muted" />
        </g>
      ) : (
        <g>
          <Box x={X} y={114} w={W} h={144} title={model === 'schema' ? 'Postgres chung · 2.000 schema' : 'Postgres chung'} sub="32 vCPU · 256 GB RAM" tone="kernel" />
          <Wire from={[X + 128, 105]} to={[X + 128, 113]} arrow="end" tone="muted" />
          {bar(X + 12, 114 + 54, 180, [
            { v: 35, tone: 'app' },
            { v: 10, tone: 'dns' },
            { v: Math.max(0, reportCpu), tone: 'danger' },
          ])}
          <Label x={X + 200} y={114 + 65} size={13} tone={cur.cpu > 85 ? 'danger' : 'ok'} mono>
            {`${Math.round(cur.cpu)}%`}
          </Label>
          {[
            { t: '1.999 tenant: 35%', tone: 'app' as Tone },
            { t: 'API MegaMart: 10%', tone: 'dns' as Tone },
            { t: `báo cáo MegaMart: ${Math.max(0, Math.round(reportCpu))}%`, tone: 'danger' as Tone },
          ].map((l, i) => (
            <g key={l.t}>
              <rect x={X + 12} y={114 + 80 + i * 18} width={10} height={10} rx={2} className={`tone-${l.tone}`} style={{ fill: 'var(--tone)', opacity: 0.75 }} />
              <Label x={X + 28} y={114 + 89 + i * 18} size={12} tone="muted">
                {l.t}
              </Label>
            </g>
          ))}
        </g>
      )}
    </g>
  );
}

const CH = { x: 20, y: 268, w: 580, h: 132 };
const PX0 = 66;
const PX1 = 588;
const PY0 = 296;
const PY1 = 372;
const ctx = (t: number) => PX0 + ((t - T_START) / (T_END - T_START)) * (PX1 - PX0);
const LMIN = Math.log10(50);
const LMAX = Math.log10(5000);
const cty = (v: number) => PY1 - ((Math.log10(Math.min(5000, Math.max(50, v))) - LMIN) / (LMAX - LMIN)) * (PY1 - PY0);

function Chart({ s, model, mit }: { s: S; model: Model; mit: Mit }) {
  const upto = (day: 1 | 2) => (s.day > day ? T_END : Math.min(s.now, T_END));
  const series = (day: 1 | 2, key: 'others' | 'whale') => {
    const end = upto(day);
    const pts: string[] = [];
    for (let t = T_START; t <= end; t += 0.5) pts.push(`${ctx(t).toFixed(1)},${cty(metrics(model, mit, day, t)[key]).toFixed(1)}`);
    if (pts.length < 2) pts.push(`${ctx(T_START + 0.5).toFixed(1)},${cty(metrics(model, mit, day, T_START)[key]).toFixed(1)}`);
    return pts.join(' ');
  };
  const nowX = ctx(Math.min(s.now, T_END));
  return (
    <g>
      <Box x={CH.x} y={CH.y} w={CH.w} h={CH.h} tone="net" />
      {[
        { x: 32, text: '1.999 tenant khác', tone: 'net' as Tone },
        { x: 170, text: 'MegaMart', tone: 'dns' as Tone },
        { x: 262, text: 'ngày 1 (khi xem ngày 2)', tone: 'muted' as Tone, dash: true },
      ].map((l) => (
        <g key={l.text}>
          <line x1={l.x} x2={l.x + 16} y1={283} y2={283} className={`tone-${l.tone}`} style={{ stroke: 'var(--tone)', strokeWidth: 2.4, strokeDasharray: l.dash ? '4 3' : undefined }} />
          <Label x={l.x + 21} y={287} size={12} tone="muted">
            {l.text}
          </Label>
        </g>
      ))}
      <Label x={PX1} y={287} size={11} anchor="end" tone="muted">
        p99, thang log
      </Label>
      {[100, 300, 1000, 3000].map((v) => (
        <g key={v}>
          <line x1={PX0} x2={PX1} y1={cty(v)} y2={cty(v)} className={v === SLO ? 'tone-danger' : undefined} style={{ stroke: v === SLO ? 'var(--tone)' : 'var(--line-2)', strokeDasharray: '3 4', opacity: 0.8 }} />
          <Label x={PX0 - 5} y={cty(v) + 4} size={11} anchor="end" tone={v === SLO ? 'danger' : 'muted'}>
            {v >= 1000 ? `${v / 1000} s` : `${v} ms`}
          </Label>
        </g>
      ))}
      {s.day === 2 && (
        <>
          <polyline points={series(1, 'others')} style={{ fill: 'none', stroke: 'var(--muted)', strokeWidth: 1.6, strokeDasharray: '4 3', opacity: 0.8 }} />
          <polyline points={series(1, 'whale')} style={{ fill: 'none', stroke: 'var(--muted)', strokeWidth: 1.2, strokeDasharray: '2 3', opacity: 0.6 }} />
        </>
      )}
      <polyline points={series(s.day, 'whale')} className="tone-dns" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2 }} />
      <polyline points={series(s.day, 'others')} className="tone-net" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.6 }} />
      {[540, 560, 580, 600, 620].map((t) => (
        <Label key={t} x={ctx(t)} y={388} size={11} anchor={t === T_END ? 'end' : 'middle'} tone="muted">
          {hm(t)}
        </Label>
      ))}
      {s.now <= T_END && <line x1={nowX} x2={nowX} y1={PY0 - 4} y2={PY1} className="tone-app" style={{ stroke: 'var(--tone)', strokeWidth: 1.5 }} />}
    </g>
  );
}

const PANEL = { x: 615, y: 48, w: 325, h: 352 };

function Tbl({
  title,
  tone,
  head,
  rows,
  hl = -1,
  foot,
  widths,
  hand,
  rowTone,
}: {
  title: ReactNode;
  tone: Tone;
  head: string[];
  rows: ReactNode[][];
  hl?: number;
  foot?: ReactNode;
  widths?: number[];
  hand?: boolean;
  rowTone?: (Tone | null)[];
}) {
  return (
    <Html x={PANEL.x} y={PANEL.y} w={PANEL.w} h={PANEL.h}>
      <div className={`minitable tone-${tone}`} style={{ height: '100%' }}>
        <div className="minitable-title">{title}</div>
        <table style={{ tableLayout: 'fixed', ...(hand ? { fontFamily: 'var(--hand)', fontSize: 13.5 } : {}) }}>
          {widths && (
            <colgroup>
              {widths.map((w, i) => (
                <col key={i} style={w ? { width: w } : undefined} />
              ))}
            </colgroup>
          )}
          <thead>
            <tr>
              {head.map((h, i) => (
                <th key={i} style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i} className={i === hl ? 'is-hl' : undefined} style={rowTone?.[i] ? { color: `var(--c-${rowTone[i]})` } : undefined}>
                {row.map((c, j) => (
                  <td key={j} style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', padding: '4px 6px' }}>
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {foot && <div style={{ padding: '6px 10px', fontSize: 13.5, lineHeight: 1.35 }}>{foot}</div>}
      </div>
    </Html>
  );
}

const red = (t: string) => <span style={{ color: 'var(--c-danger)', fontWeight: 700 }}>{t}</span>;
const okc = (t: string) => <span style={{ color: 'var(--c-ok)', fontWeight: 700 }}>{t}</span>;

function TenantsPanel() {
  return (
    <Tbl
      title="Top tenant theo dữ liệu"
      tone="app"
      hand
      head={['Tenant', 'Gói', 'Dữ liệu', 'Traffic']}
      widths={[120, 70, 75, 0]}
      rows={[
        [<b key="m">MegaMart (42)</b>, 'Enterprise', '240 GB', '25%'],
        ['Hòa Bình Mart (7)', 'Pro', '9 GB', '2%'],
        ['Nhà sách Gió Nam (311)', 'Pro', '4 GB', '1%'],
        ['… 1.996 shop khác', 'Basic/Pro', '347 GB', '72%'],
        ['Tiệm Bánh Mai (1777)', 'Basic', '30 MB', '0,01%'],
      ]}
      hl={0}
      foot={
        <>
          Phân bố lệch kiểu <b>luật luỹ thừa</b>: một tenant bằng ~1.000 tenant nhỏ cộng lại. Thiết kế cho "tenant trung bình" là thiết kế sai: phải
          thiết kế cho tenant lớn nhất và tenant nhỏ nhất cùng lúc.
        </>
      }
    />
  );
}

function ModelsPanel({ hl }: { hl: number }) {
  const cols = ['Chung', 'Schema', 'DB riêng'];
  const rows: [string, string, string, string][] = [
    ['Cô lập dữ liệu', 'WHERE + RLS', 'search_path', 'vật lý'],
    ['Noisy neighbor', 'cả 2.000', 'cả 2.000', 'chỉ 1'],
    ['Chi phí/tháng', '~6k $', '~6k $', '~40k $'],
    ['Migration', '1 lần', '2.000 lần', '2.000 lần'],
    ['Catalog', '~40 bảng', '80k bảng', '40 / DB'],
    ['Tenant mới', '1 dòng', 'tạo 40 bảng', 'tạo máy'],
    ['Báo cáo tổng', '1 truy vấn', 'UNION 2.000', 'cần ETL'],
    ['Backup 1 tenant', 'khó', 'pg_dump -n', 'dễ'],
  ];
  return (
    <Html x={PANEL.x} y={PANEL.y} w={PANEL.w} h={PANEL.h}>
      <div className="minitable tone-dns" style={{ height: '100%' }}>
        <div className="minitable-title">Ba mô hình lưu trữ multi-tenant</div>
        <table style={{ tableLayout: 'fixed', fontFamily: 'var(--hand)', fontSize: 13.5 }}>
          <colgroup>
            <col style={{ width: 92 }} />
            <col />
            <col />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th />
              {cols.map((c, i) => (
                <th key={c} style={{ whiteSpace: 'nowrap', color: i === hl ? 'var(--c-dns)' : undefined, fontWeight: i === hl ? 700 : 400 }}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r[0]}>
                {r.map((c, j) => (
                  <td
                    key={j}
                    style={{
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      padding: '4px 5px',
                      color: j === 0 ? 'var(--muted)' : undefined,
                      background: j - 1 === hl ? 'color-mix(in srgb, var(--c-dns) 14%, transparent)' : undefined,
                    }}
                  >
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{ padding: '6px 10px', fontSize: 13.5, lineHeight: 1.35 }}>
          Thực tế hay dùng <b>lai</b>: tenant nhỏ chung (pool), tenant lớn ở riêng (silo).
        </div>
      </div>
    </Html>
  );
}

function LayoutPanel({ model }: { model: Model }) {
  if (model === 'shared')
    return (
      <Tbl
        title={
          <>
            Bảng <code>orders</code>: mọi tenant chung một bảng
          </>
        }
        tone="kernel"
        head={['tenant_id', 'id', 'total', 'created_at']}
        widths={[78, 64, 90, 0]}
        rows={[
          ['42', '90.001', '1.250.000', '09:00:01'],
          ['1777', '15', '85.000', '09:00:02'],
          ['42', '90.002', '640.000', '09:00:02'],
          ['311', '7.204', '210.000', '09:00:03'],
          ['7', '33.120', '95.000', '09:00:03'],
        ]}
        rowTone={['dns', 'app', 'dns', null, null]}
        foot={
          <>
            Khoá chính <code>(tenant_id, id)</code>: dữ liệu mỗi tenant nằm liền một vùng trong index, truy vấn của shop nhỏ không đụng tới 200 triệu
            dòng của MegaMart.
          </>
        }
      />
    );
  if (model === 'schema')
    return (
      <Tbl
        title="Catalog: 2.000 schema × 40 bảng"
        tone="kernel"
        head={['schema', 'bảng', 'dữ liệu']}
        widths={[130, 70, 0]}
        rows={[
          ['tenant_0007', '40', '9 GB'],
          ['tenant_0042', '40', '240 GB'],
          ['tenant_1777', '40', '30 MB'],
          ['… 1.997 schema', '79.880', '351 GB'],
          [red('pg_class'), red('~250.000 dòng'), ''],
        ]}
        foot={
          <>
            Mỗi backend giữ relcache cho bảng đã chạm: 500 connection × vài nghìn bảng là vài GB RAM. Migration thêm cột chạy 2.000 lần.
          </>
        }
      />
    );
  return (
    <Tbl
      title="2.000 instance Postgres"
      tone="kernel"
      head={['instance', 'cỡ', 'dữ liệu', '$/tháng']}
      widths={[92, 70, 72, 0]}
      rows={[
        ['db-0042', '16 vCPU', '240 GB', '1.900'],
        ['db-0007', '2 vCPU', '9 GB', '120'],
        ['db-1777', '0,5 vCPU', '30 MB', '15'],
        ['… 1.997 máy', 'nhỏ', '351 GB', '~38.000'],
      ]}
      foot={
        <>
          Cô lập hoàn toàn, nhưng ~40.000 $/tháng thay vì ~6.000 $, 2.000 bộ backup, 2.000 lần migration, và báo cáo toàn hệ thống cần ETL/CDC.
        </>
      }
    />
  );
}

function RequestPanel({ model, quota }: { model: Model; quota: boolean }) {
  const steps: [string, string][] = [
    ['JWT', 'claim tid = 1777 (đã ký)'],
    ['quota', quota ? 'token bucket rl:1777 còn 18/20' : '(chưa có)'],
    ['định tuyến', model === 'db' ? 'tenant → DSN db-1777' : 'tenant_routing → pool-1'],
    ['BEGIN', model === 'schema' ? 'SET LOCAL search_path' : "set_config('app.tenant_id')"],
    ['truy vấn', 'SELECT … FROM orders'],
    ['hàng rào', model === 'shared' ? 'RLS: AND tenant_id = 1777' : model === 'schema' ? 'chỉ thấy schema 1777' : 'chỉ có dữ liệu 1777'],
    ['COMMIT', 'cài đặt tenant biến mất'],
  ];
  return (
    <Tbl
      title="Đường đi của tenant trong một request"
      tone="app"
      hand
      head={['Lớp', 'Làm gì']}
      widths={[90, 0]}
      rows={steps.map(([a, b]) => [<b key="a">{a}</b>, b])}
      foot={<>Tenant không bao giờ lấy từ tham số do người dùng tự gửi.</>}
    />
  );
}

function PgActPanel({ cur, model }: { cur: M; model: Model }) {
  const busy = cur.report > 0.5;
  const rows: ReactNode[][] = busy
    ? [
        [red('megamart-report'), red('6'), 'CPU', '9m02s'],
        [red('parallel worker'), red('24'), 'CPU', '9m02s'],
        ...(model === 'db'
          ? [['megamart-api', '8', 'IO:DataFileRead', '1,9 s']]
          : [
              ['hoabinh', '3', 'IO:DataFileRead', '1,8 s'],
              ['banhmai', '1', 'IO:DataFileRead', '2,1 s'],
              ['… 140 tenant', '7', 'CPU / IO', '0,4–2 s'],
            ]),
      ]
    : [
        ['megamart-api', '9', '-', '4 ms'],
        ...(model === 'db'
          ? []
          : [
              ['hoabinh', '2', '-', '3 ms'],
              ['banhmai', '1', '-', '2 ms'],
              ['… 140 tenant', '14', '-', '2–9 ms'],
            ]),
      ];
  return (
    <Tbl
      title={model === 'db' ? 'pg_stat_activity trên db-0042' : 'pg_stat_activity (gom theo tenant)'}
      tone={busy ? 'danger' : 'ok'}
      head={['application_name', 'active', 'wait', 'lâu nhất']}
      widths={[120, 52, 100, 0]}
      rows={rows}
      foot={busy ? <>30 tiến trình của một tenant trên máy 32 vCPU: mọi tenant khác xếp hàng chờ CPU và đĩa.</> : <>Mỗi truy vấn vài mili giây, không ai giữ CPU lâu.</>}
    />
  );
}

function ImpactPanel({ cur, model, day }: { cur: M; model: Model; day: 1 | 2 }) {
  const before = (b: number) => ms(b);
  const now = (v: number) => (v > SLO ? red(ms(v)) : okc(ms(v)));
  const slo = (v: number) => (v > SLO ? red('vi phạm') : okc('đạt'));
  const others = cur.others;
  const rows: ReactNode[][] = [
    ['MegaMart (42)', before(95), now(cur.whale), slo(cur.whale)],
    ['Hòa Bình Mart', before(80), now(others), slo(others)],
    ['Gió Nam', before(78), now(others * 0.97), slo(others * 0.97)],
    ['Tiệm Bánh Mai', before(70), now(others * 1.05), slo(others * 1.05)],
    ['… 1.996 shop', before(80), now(others), slo(others)],
  ];
  return (
    <Tbl
      title={`Ảnh hưởng theo tenant · ngày ${day}${model === 'db' ? ' · DB riêng' : ''}`}
      tone={cur.bad > 1 ? 'danger' : cur.bad === 1 ? 'kernel' : 'ok'}
      hand
      head={['Tenant', 'p99 thường', 'p99 lúc này', 'SLO']}
      widths={[110, 72, 80, 0]}
      rows={rows}
      foot={
        <>
          Tenant vi phạm SLO: <b>{fmt(cur.bad)}</b> / 2.000.
          {cur.bad > 1 ? ' 1.999 shop không làm gì sai vẫn chịu chung.' : cur.bad === 1 ? ' Chỉ tenant gây tải chịu hậu quả.' : ''}
        </>
      }
    />
  );
}

function MitPanel({ mit, model, moved, hl }: { mit: Mit; model: Model; moved: boolean; hl: number }) {
  if (mit === 'quota')
    return (
      <Tbl
        title="Quota theo tenant"
        tone="ok"
        hand
        head={['Tenant', 'req/s', 'burst', 'job nặng']}
        widths={[108, 52, 52, 0]}
        rows={[
          ['MegaMart', '1.500', '3.000', '1 cùng lúc'],
          ['Hòa Bình Mart', '200', '400', '1 cùng lúc'],
          ['Tiệm Bánh Mai', '20', '40', '1 cùng lúc'],
          ['toàn cụm', '-', '-', 'tối đa 4'],
          ['role app_report', '-', '-', '1 worker, 15ph'],
        ]}
        hl={hl}
        foot={<>Job nặng vào hàng đợi công bằng: xoay vòng giữa các tenant, không để một tenant giữ hết chỗ.</>}
      />
    );
  if (mit === 'replica')
    return (
      <Tbl
        title="Định tuyến theo loại truy vấn"
        tone="ok"
        hand
        head={['Đường', 'Tới', 'Chấp nhận']}
        widths={[110, 100, 0]}
        rows={[
          ['API đọc/ghi', 'primary', 'mới nhất'],
          ['/reports/*', 'replica báo cáo', 'trễ ≤ 15 phút'],
          ['export CSV', 'replica báo cáo', 'trễ ≤ 15 phút'],
          ['phân tích dài hạn', 'kho cột (CDC)', 'trễ vài phút'],
        ]}
        foot={
          <>
            Replica báo cáo: <code>max_standby_streaming_delay = 15min</code> thay vì <code>hot_standby_feedback = on</code> (làm phình bảng trên
            primary).
          </>
        }
      />
    );
  if (mit === 'shard' && model !== 'db')
    return (
      <Tbl
        title="tenant_routing"
        tone="ok"
        head={['tenant_id', 'shard', 'state']}
        widths={[90, 130, 0]}
        rows={[
          ['7', 'pool-1', 'active'],
          ['42', moved ? okc('megamart-1') : hl === 4 ? 'pool-1 → megamart-1' : 'pool-1', moved ? 'active' : hl >= 1 ? red('moving') : 'active'],
          ['311', 'pool-1', 'active'],
          ['1777', 'pool-1', 'active'],
          ['… 1.996', 'pool-1', 'active'],
        ]}
        hl={1}
        foot={<>App cache bảng này 30 s. Chuyển một tenant = copy dữ liệu rồi sửa một dòng.</>}
      />
    );
  return (
    <Tbl
      title={mit === 'shard' ? 'DB riêng: đã là "mỗi tenant một shard"' : 'Không có biện pháp'}
      tone={mit === 'shard' ? 'ok' : 'danger'}
      hand
      head={['Lớp', 'Trạng thái']}
      widths={[150, 0]}
      rows={[
        ['quota theo tenant', red('không')],
        ['tách đường báo cáo', red('không')],
        ['cô lập MegaMart', mit === 'shard' || model === 'db' ? okc('máy riêng') : red('không')],
      ]}
      foot={<>Ngày mai 9:00 MegaMart lại mở báo cáo.</>}
    />
  );
}

function MovePanel({ hl, model }: { hl: number; model: Model }) {
  const steps: [string, string][] = [
    ['1', model === 'schema' ? 'publication: TABLES IN SCHEMA tenant_0042' : 'publication: WHERE (tenant_id = 42)'],
    ['2', 'subscription copy 240 GB (~3 h), ghi vẫn chạy'],
    ['3', 'stream thay đổi, chờ lag < 1 s'],
    ['4', "state = 'moving': giữ lệnh ghi của 42"],
    ['5', "bắt kịp LSN → shard = 'megamart-1'"],
    ['6', 'mở ghi, so số dòng + checksum'],
    ['7', 'giữ bản cũ 7 ngày, xoá theo lô'],
  ];
  const done = hl === 1 ? 3 : 6;
  return (
    <Tbl
      title="Chuyển MegaMart khi hệ thống vẫn chạy"
      tone="ok"
      hand
      head={['#', 'Bước']}
      widths={[30, 0]}
      rows={steps.map(([n, t], i) => [n, i < done ? okc(t) : t])}
      hl={hl === 1 ? 2 : 4}
      foot={<>MegaMart chỉ không ghi được ~3 giây ở bước 4–5. Đọc không gián đoạn.</>}
    />
  );
}

function ComparePanel({ model, mit }: { model: Model; mit: Mit }) {
  const pk = (day: 1 | 2) => {
    let o = 0;
    let w = 0;
    let c = 0;
    let b = 0;
    for (let t = T_START; t <= T_END; t++) {
      const m = metrics(model, mit, day, t);
      o = Math.max(o, m.others);
      w = Math.max(w, m.whale);
      c = Math.max(c, model === 'db' ? m.whaleCpu : m.cpu);
      b = Math.max(b, m.bad);
    }
    return { o, w, c, b };
  };
  const a = pk(1);
  const b = pk(2);
  const p = dayPlan(model, mit, 2);
  const cell = (v: number) => (v > SLO ? red(ms(v)) : okc(ms(v)));
  const extra: Record<Mit, string> = { none: '0', quota: 'công sức', replica: '+1 máy', shard: model === 'db' ? '0' : '+1 máy' };
  return (
    <Tbl
      title={`Ngày 1 và ngày 2 · ${MIT_NAME[mit]}`}
      tone="dns"
      hand
      head={['Chỉ số (đỉnh)', 'Ngày 1', 'Ngày 2']}
      widths={[150, 80, 0]}
      rows={[
        ['p99 1.999 tenant', cell(a.o), cell(b.o)],
        ['p99 MegaMart', cell(a.w), cell(b.w)],
        [model === 'db' ? 'CPU db-0042' : 'CPU DB chung', `${Math.round(a.c)}%`, `${Math.round(b.c)}%`],
        ['tenant vi phạm SLO', a.b > 0 ? red(fmt(a.b)) : '0', b.b > 0 ? red(fmt(b.b)) : okc('0')],
        ['báo cáo MegaMart xong', model === 'db' ? '09:42' : '10:02', hm(p.runs[p.runs.length - 1][1])],
        ['chi phí thêm', '-', extra[mit]],
      ]}
    />
  );
}

function LeakPanel({ leak, mit, model, rls }: { leak: boolean; mit: Mit; model: Model; rls: boolean }) {
  const moved = mit === 'shard' && model !== 'db';
  const leakedRows: [string, string, string][] = moved
    ? [
        ['7', 'Bếp ăn Sao Mai', '1,1 tỷ'],
        ['311', 'Trường TH An Phú', '420 tr'],
        ['7', 'Nhà hàng Bến Sông', '380 tr'],
        ['2048', 'Cty In Ánh Dương', '350 tr'],
      ]
    : [
        ['42', 'Cty PP Hưng Thịnh', '8,2 tỷ'],
        ['42', 'Đại lý Minh Phát', '6,9 tỷ'],
        ['42', 'Siêu thị mini Gia Hân', '5,3 tỷ'],
        ['7', 'Bếp ăn Sao Mai', '1,1 tỷ'],
      ];
  const safeRows: [string, string, string][] = [
    ['1777', 'Chị Lan (sỉ bánh)', '12,4 tr'],
    ['1777', 'Quán cà phê Nắng', '9,8 tr'],
    ['1777', 'Anh Tuấn', '7,1 tr'],
    ['1777', 'Trường MN Hoa Mai', '6,5 tr'],
  ];
  const rows = leak ? leakedRows : safeRows;
  return (
    <Tbl
      title={
        <>
          <code>/reports/top-customers</code> · token của tenant 1777
        </>
      }
      tone={leak ? 'danger' : 'ok'}
      head={['tenant_id', 'khách hàng', 'doanh thu']}
      widths={[76, 150, 0]}
      rows={rows.map((r) => [leak ? red(r[0]) : r[0], r[1], r[2]])}
      foot={
        leak ? (
          <>
            {red('0 / 20 dòng')} thuộc tenant 1777. Câu SQL không có <code>WHERE tenant_id</code>, {model === 'shared' && !rls ? 'RLS tắt' : ''}: Postgres trả
            đúng thứ được hỏi.
          </>
        ) : (
          <>
            {okc('20 / 20 dòng')} thuộc tenant 1777.{' '}
            {model === 'shared' ? 'RLS tự thêm điều kiện tenant.' : model === 'schema' ? 'search_path chỉ trỏ vào schema của 1777.' : 'Database này chỉ chứa dữ liệu của 1777.'}
          </>
        )
      }
    />
  );
}

function RlsPanel({ hl }: { hl: number }) {
  return (
    <Tbl
      title="Đường vòng qua hàng rào tenant"
      tone="kernel"
      hand
      head={['Cạm bẫy', 'Hậu quả', 'Chặn bằng']}
      widths={[112, 92, 0]}
      rows={[
        ['owner của bảng', 'bỏ qua RLS', 'FORCE RLS'],
        ['SET cấp session', 'rò sang request sau', "set_config(…, true)"],
        ['SET ngoài transaction', 'khác connection', 'set trong BEGIN'],
        ['superuser / BYPASSRLS', 'thấy hết', 'role app thường'],
        ['job nền, migration', 'không có tenant', 'set rõ từng tenant'],
        ['view của owner', 'chạy quyền owner', 'security_invoker'],
        ['index thiếu tenant_id', 'RLS quét chậm', '(tenant_id, …)'],
      ]}
      hl={hl}
    />
  );
}

function TestsPanel() {
  const tests: [string, boolean][] = [
    ['A đọc đơn của B → 0 dòng', true],
    ['A sửa đơn của B → 0 dòng bị sửa', true],
    ['INSERT tenant_id = B bằng token A → lỗi', true],
    ['không set tenant → 0 dòng', true],
    ['role app có BYPASSRLS? → không', true],
    ['bảng có tenant_id mà chưa bật RLS', true],
    ['response chứa tenant_id lạ (runtime)', true],
  ];
  return (
    <Tbl
      title="CI: bộ test cô lập 2 tenant"
      tone="ok"
      hand
      head={['Kiểm tra', 'Kết quả']}
      widths={[240, 0]}
      rows={tests.map(([t, ok]) => [t, ok ? okc('PASS') : red('FAIL')])}
      foot={<>Chạy cho mọi endpoint đọc; thêm endpoint mới mà thiếu test thì CI đỏ.</>}
    />
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const { model, mit, rls } = parse(inputs);
  const t = Math.min(s.now, T_END);
  const cur = metrics(model, mit, s.day, t);
  const leakMode = s.focus === 'leak';
  const tiles: { label: string; value: string; tone: Tone }[] = [
    { label: `Ngày ${s.day}`, value: hm(s.now), tone: 'app' },
    { label: model === 'db' ? 'CPU db-0042' : s.moved && s.day === 2 ? 'CPU pool-1' : 'CPU DB chung', value: `${Math.round(model === 'db' ? cur.whaleCpu : cur.cpu)}%`, tone: (model === 'db' ? cur.whaleCpu : cur.cpu) > 85 ? 'danger' : 'ok' },
    { label: 'p99 1.999 tenant', value: ms(cur.others), tone: statusTone(cur.others) },
    { label: 'p99 MegaMart', value: ms(cur.whale), tone: statusTone(cur.whale) },
    { label: 'Vi phạm SLO', value: `${fmt(cur.bad)} tenant`, tone: cur.bad > 1 ? 'danger' : cur.bad === 1 ? 'kernel' : 'ok' },
    { label: 'Dữ liệu lộ', value: leakMode && s.leaked ? (s.now >= 880 ? '37 tenant xem' : 'đang lộ') : '0', tone: leakMode && s.leaked ? 'danger' : 'ok' },
  ];
  return (
    <Stage label="SaaS nhiều tenant: cô lập dữ liệu và noisy neighbor">
      <Label x={20} y={32} size={18} weight={700}>
        {s.head}
      </Label>
      <Pill x={940 - (s.phase.text.length * 6.7 + 14)} y={16} text={s.phase.text} tone={s.phase.tone} solid />
      <Mosaic s={s} cur={cur} model={model} rls={rls} mit={mit} />
      <Resources s={s} cur={cur} model={model} mit={mit} />
      <Chart s={s} model={model} mit={mit} />
      {s.panel === 'tenants' && <TenantsPanel />}
      {s.panel === 'models' && <ModelsPanel hl={s.hl} />}
      {s.panel === 'layout' && <LayoutPanel model={model} />}
      {s.panel === 'request' && <RequestPanel model={model} quota={s.day === 2 && mit === 'quota'} />}
      {s.panel === 'pgact' && <PgActPanel cur={cur} model={model} />}
      {s.panel === 'impact' && <ImpactPanel cur={cur} model={model} day={s.day} />}
      {s.panel === 'mit' && <MitPanel mit={mit} model={model} moved={s.moved} hl={s.hl} />}
      {s.panel === 'move' && <MovePanel hl={s.hl} model={model} />}
      {s.panel === 'compare' && <ComparePanel model={model} mit={mit} />}
      {s.panel === 'leak' && <LeakPanel leak={s.leaked} mit={mit} model={model} rls={rls} />}
      {s.panel === 'rls' && <RlsPanel hl={s.hl} />}
      {s.panel === 'tests' && <TestsPanel />}
      {tiles.map((tl, i) => (
        <Html key={i} x={20 + i * 154} y={410} w={148} h={56}>
          <div className={`minitable tone-${tl.tone}`} style={{ height: '100%', padding: '2px 10px' }}>
            <div style={{ fontSize: 13, color: 'var(--muted)', whiteSpace: 'nowrap' }}>{tl.label}</div>
            <div style={{ fontSize: 21, fontWeight: 700, color: tl.tone === 'muted' ? 'var(--text)' : 'var(--tone)', whiteSpace: 'nowrap', lineHeight: 1.2 }}>{tl.value}</div>
          </div>
        </Html>
      ))}
      <Label x={20} y={494} size={14} tone="muted">
        {s.caption}
      </Label>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao multi-tenant khó?</h2>
      <p>
        SaaS phục vụ nhiều khách hàng (tenant) bằng một bộ code và một hạ tầng để chi phí mỗi khách thấp. Đổi lại phải giải hai bài toán mà ứng
        dụng một-khách không có: <b>cô lập dữ liệu</b> (tenant A không bao giờ thấy dữ liệu của B) và <b>cô lập hiệu năng</b> (tenant A không làm
        chậm B). Phân bố tenant gần như luôn lệch: vài tenant lớn chiếm phần lớn tài nguyên, hàng nghìn tenant nhỏ gần như không dùng gì.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>Xác định tenant</b> từ claim đã ký (JWT) hoặc domain đã xác thực, đặt vào context của request; không lấy từ tham số người dùng tự gửi.
        </li>
        <li>
          <b>Định tuyến</b>: bảng <code>tenant → shard/DSN</code>, app cache ngắn hạn. Nhờ bảng này có thể chuyển từng tenant mà không đổi code.
        </li>
        <li>
          <b>Hàng rào dữ liệu</b>: chung bảng dùng <code>tenant_id</code> + Row-Level Security; schema riêng dùng <code>SET LOCAL search_path</code>;
          DB riêng dùng connection riêng. Luôn đặt trong transaction để không rò qua connection pool.
        </li>
        <li>
          <b>Hàng rào tài nguyên</b>: rate limit theo tenant ở gateway, hàng đợi công bằng cho job nặng, giới hạn theo role trong DB
          (<code>statement_timeout</code>, <code>max_parallel_workers_per_gather</code>), tách đường báo cáo sang replica/kho cột, và tách tenant lớn
          ra shard riêng.
        </li>
      </ul>

      <h2>So sánh ba mô hình</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Chung bảng</th>
            <th>Schema riêng</th>
            <th>DB riêng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Cô lập dữ liệu</td>
            <td>Logic (WHERE + RLS)</td>
            <td>search_path, quyền schema</td>
            <td>Vật lý</td>
          </tr>
          <tr>
            <td>Noisy neighbor</td>
            <td>Mọi tenant</td>
            <td>Mọi tenant (cùng instance)</td>
            <td>Không (nếu khác instance)</td>
          </tr>
          <tr>
            <td>Chi phí / vận hành</td>
            <td>Thấp, 1 migration</td>
            <td>Thấp phần cứng, migration × N, catalog phình</td>
            <td>Cao nhất, N bộ backup/monitor</td>
          </tr>
          <tr>
            <td>Báo cáo toàn hệ thống</td>
            <td>Dễ</td>
            <td>UNION N schema</td>
            <td>Cần ETL/CDC về kho</td>
          </tr>
          <tr>
            <td>Hợp với</td>
            <td>Hàng nghìn tenant nhỏ</td>
            <td>Vài trăm tenant vừa</td>
            <td>Ít tenant lớn, yêu cầu hợp đồng</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp &amp; hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Bật RLS là xong"</b>: owner bảng, superuser và role có BYPASSRLS bỏ qua RLS; view chạy quyền người tạo; set tenant cấp session qua pool
          sẽ rò. RLS là lưới an toàn, code vẫn phải lọc tenant để dùng index.
        </li>
        <li>
          <b>Dùng <code>SET app.tenant_id</code> thay vì <code>set_config(…, true)</code></b>: giá trị sống tới hết session, connection trả về pool
          vẫn mang tenant cũ.
        </li>
        <li>
          <b>"Database riêng" nhưng cùng instance</b>: vẫn chung CPU, RAM, đĩa, WAL, max_connections. Cô lập hiệu năng cần instance riêng.
        </li>
        <li>
          <b>Rate limit chỉ đếm request</b>: một request báo cáo nặng bằng 100.000 request xem đơn. Cần giới hạn theo chi phí (concurrency job nặng,
          timeout, worker).
        </li>
        <li>
          <b>Chuyển tenant bằng dump/restore</b>: hàng giờ ngừng ghi. Dùng logical replication có lọc tenant (PostgreSQL 15+) rồi khoá ghi vài giây
          để đổi định tuyến.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          Quan sát theo tenant: <code>application_name</code> hoặc comment sqlcommenter trong truy vấn;{' '}
          <code>SELECT application_name, count(*) FROM pg_stat_activity WHERE state='active' GROUP BY 1</code>; metric Prometheus có nhãn tenant cho
          top tenant.
        </li>
        <li>
          Kiểm tra RLS: <code>SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname='orders'</code>;{' '}
          <code>SELECT * FROM pg_policies</code>; <code>\du</code> để xem role nào có BYPASSRLS.
        </li>
        <li>
          Di chuyển tenant: <code>CREATE PUBLICATION … WHERE (tenant_id = 42)</code>, theo dõi <code>pg_stat_subscription</code> và{' '}
          <code>pg_replication_slots</code> để biết độ trễ.
        </li>
        <li>
          Liên quan: <a href="#/lesson/sharding">Sharding</a>, <a href="#/lesson/rate-limiting">Rate limiting</a>,{' '}
          <a href="#/lesson/authorization-rbac">Phân quyền RBAC</a>, <a href="#/lesson/replication">Replication</a>,{' '}
          <a href="#/lesson/olap-columnar">OLAP &amp; lưu trữ cột</a>, <a href="#/lesson/live-data-migration">Thay database khi đang chạy</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'multi-tenant-saas',
  section: 'capstone',
  order: 937,
  level: 'Senior',
  title: 'SaaS nhiều khách hàng: cô lập dữ liệu & noisy neighbor',
  short: 'Multi-tenant SaaS',
  summary:
    'Một khách hàng lớn chạy báo cáo làm chậm 2.000 khách khác: chọn chung bảng, schema riêng hay DB riêng, row-level security, giới hạn tài nguyên theo tenant và chuyển tenant lớn ra shard riêng.',
  code: [
    { name: 'tenant', lang: 'go', source: '', variants: TENANT, caption: 'Middleware: tenant từ JWT → quota → định tuyến → set_config trong transaction' },
    { name: 'tenancy.sql', lang: 'sql', source: SQL, caption: 'Bảng chung, RLS, schema riêng, giới hạn role, định tuyến và di chuyển tenant' },
  ],
  inputs: [
    {
      key: 'model',
      label: 'Mô hình lưu trữ',
      type: 'select',
      options: [
        { value: 'shared', label: 'Chung bảng (tenant_id)' },
        { value: 'schema', label: 'Schema riêng mỗi tenant' },
        { value: 'db', label: 'Database riêng mỗi tenant' },
      ],
    },
    {
      key: 'mitigation',
      label: 'Biện pháp chống noisy neighbor',
      type: 'select',
      options: [
        { value: 'none', label: 'Không có' },
        { value: 'quota', label: 'Quota theo tenant' },
        { value: 'replica', label: 'Tách replica báo cáo' },
        { value: 'shard', label: 'Chuyển MegaMart ra shard riêng' },
      ],
    },
    { key: 'rls', label: 'Row-Level Security', type: 'toggle', hint: 'Có tác dụng ở mô hình chung bảng' },
  ],
  defaults: { model: 'shared', mitigation: 'none', rls: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'net', label: 'p99 của 1.999 tenant khác' },
    { tone: 'dns', label: 'MegaMart (tenant lớn)' },
    { tone: 'danger', label: 'Vi phạm SLO / lộ dữ liệu' },
    { tone: 'ok', label: 'Trong SLO / an toàn' },
  ],
};

export default lesson;
