import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ----------------
 * Mô hình dòng chảy (fluid) bước 0,25 s cho chuỗi app → gateway → order-svc → payment-svc → Postgres.
 *  - Người dùng gửi 1.000 request/giây; ai nhận lỗi thì 40% bấm lại sau vài giây.
 *  - Postgres xử lý tối đa 1.500 truy vấn/giây; lúc bảng orders bị khoá chỉ còn 75/giây.
 *  - Hàng đợi FIFO (pool + lock queue), trần 30.000 việc; độ trễ của việc ở đầu hàng tính đúng bằng đường cộng dồn.
 *  - Mỗi tầng retry khi độ trễ vượt timeout CỦA NÓ hoặc khi bị từ chối nhanh; hệ số khuếch đại có độ trễ ~1,5–4 s.
 */

type Policy = 'naive' | 'single' | 'budget';
type Panel = 'config' | 'tree' | 'lock' | 'orphan' | 'dash' | 'equil' | 'feed' | 'ramp' | 'defense' | 'compare' | 'postmortem';

interface Sample {
  t: number;
  lam: number; // request người dùng/giây (kể cả bấm lại)
  arr: number; // lần gọi gửi tới DB/giây (kể cả bị từ chối)
  mu: number; // sức xử lý hiện tại của DB
  good: number; // request người dùng thành công kịp thời/giây
  served: number; // truy vấn DB thực sự chạy/giây
  L: number; // giây: việc ở đầu hàng đã chờ bao lâu
  err: number; // 0..1 tỉ lệ request người dùng lỗi
  Q: number; // số việc đang chờ
  g1: number; // hệ số nhân ở gateway
  g2: number; // ở order-svc
  g3: number; // ở payment-svc
  gate: number; // tỉ lệ lưu lượng gateway cho qua (runbook)
}
interface Mark {
  t: number;
  text: string;
  tone: Tone;
}
interface Sim {
  pts: Sample[];
  stuck: boolean;
  fixByScale: boolean;
  recT: number | null;
  failed: number; // tổng request người dùng lỗi từ 10:00
  wasted: number; // truy vấn DB chạy cho request đã bị bỏ
  peakArr: number;
  peakL: number;
  marks: Mark[];
  ramp: { pct: number; t: number; L: number; err: number }[];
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
  now: number; // giây trong ngày
  panel: Panel;
  hl: number;
  feed: Feed[];
  caption: string;
  verdict: { text: string; tone: Tone } | null;
}

const T0 = 10 * 3600; // 10:00:00
const START = T0 - 10;
const SPLIT = T0 + 180; // 10:03:00, sau mốc này trục thời gian nén lại
const END = 12 * 3600 + 10 * 60;
const T_RESTART = T0 + 600; // 10:10
const T_SCALE = T0 + 1500; // 10:25
const T_DRAIN = 11 * 3600 + 55 * 60; // 11:55
const LAM = 1000;
const MU = 1500;
const MU_SLOW = 75;
const QMAX = 30000;
const RETAP = 0.4;
const DL_BUDGET = 2.5; // giây: việc chờ quá lâu hơn thì bị bỏ khi có deadline propagation
const SHED_W = 0.3; // giây: load shedding giữ hàng đợi dưới mức này

const G4 = (x: number) => 1 + x + x * x + x * x * x;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const tq = (L: number, T: number) => clamp((L - 0.9 * T) / (0.2 * T), 0, 1);

function simulate(policy: Policy, slow: number, deadline: boolean): Sim {
  const dt = 0.25;
  let Q = 0;
  let g = [1, 1, 1];
  let failLag = 0;
  let rej = 0;
  let expFrac = 0;
  let cumA = 0;
  let cumS = 0;
  const hist: { t: number; c: number }[] = [{ t: START, c: 0 }];
  let hp = 0;
  let mu2 = MU;
  let gate = 1;
  let killed = false;
  let ops: boolean | null = null;
  let stuck = false;
  let L = 0;
  let failed = 0;
  let wasted = 0;
  const pts: Sample[] = [];
  let last: Sample | null = null;
  let nextSample = START;
  for (let i = 0; ; i++) {
    const t = START + i * dt;
    if (t > END + 1e-9) break;
    if (ops === null && t >= T0 + slow + 90 && last) {
      ops = last.good < 0.5 * last.lam;
      stuck = ops;
    }
    if (ops) {
      // 10:10–10:15: rolling restart, mỗi 30 s một pod (≈10% hàng đợi) mất việc đang chờ
      if (t >= T_RESTART && t < T_RESTART + 300 && Math.abs((t - T_RESTART) % 30) < dt / 2) {
        const d = Q * 0.1;
        Q -= d;
        cumS += d;
      }
      // 10:25: failover sang instance gấp đôi, 60 s không phục vụ
      if (t >= T_SCALE && t < T_SCALE + 60) mu2 = 0;
      else if (t >= T_SCALE + 60) mu2 = 2 * MU;
      if (t >= T_DRAIN) killed = true;
      if (t < T_DRAIN) gate = 1;
      else if (t < T_DRAIN + 60) gate = 0;
      else if (t < T_DRAIN + 180) gate = 0.1;
      else if (t < T_DRAIN + 300) gate = 0.25;
      else if (t < T_DRAIN + 420) gate = 0.5;
      else gate = 1;
    }
    const slowNow = t >= T0 && t < T0 + slow;
    const mu = slowNow ? MU_SLOW : mu2;
    const lam = (LAM + RETAP * failLag) * gate;
    const tf = (T: number) => 1 - (1 - tq(L, T)) * (1 - rej);
    let target: number[];
    if (killed) target = [1, 1, 1];
    else if (policy === 'naive') {
      target = deadline ? [G4(1 - (1 - expFrac) * (1 - rej)), G4(rej), G4(rej)] : [G4(tf(3)), G4(tf(5)), G4(tf(10))];
    } else if (policy === 'single') {
      const f = deadline ? rej : tf(10);
      target = [1, 1, 1 + f + f * f];
    } else target = [1 + Math.min(0.1, 1 - (1 - expFrac) * (1 - rej) * (1 - tq(L, 3))), 1, 1];
    const tau = policy === 'naive' && !killed ? 1.5 : 4;
    g = g.map((x, k) => x + (target[k] - x) * Math.min(1, dt / tau));
    const A = g[0] * g[1] * g[2];
    const arrive = lam * A;
    const adm = arrive * dt;
    Q += adm;
    cumA += adm;
    hist.push({ t, c: cumA });
    const served = Math.min(Q, Math.max(0, mu) * dt);
    Q -= served;
    cumS += served;
    const cap = policy === 'budget' ? SHED_W * Math.max(mu, 1) : QMAX;
    const over = Math.max(0, Q - cap);
    Q -= over;
    cumA -= over;
    hist[hist.length - 1].c = cumA;
    rej = arrive > 0 ? over / adm : 0;
    let expired = 0;
    if (deadline) {
      while (hp + 1 < hist.length && hist[hp + 1].t <= t - DL_BUDGET) hp++;
      const old = hist[hp].t <= t - DL_BUDGET ? hist[hp].c : 0;
      expired = Math.max(0, Math.min(Q, old - cumS));
      Q -= expired;
      cumS += expired;
    }
    expFrac += ((arrive > 0 ? expired / adm : 0) - expFrac) * Math.min(1, dt);
    {
      let lo = 0;
      let hi = hist.length - 1;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (hist[m].c < cumS) lo = m + 1;
        else hi = m;
      }
      L = Q < 1 ? 0 : Math.max(0, t - hist[lo].t);
    }
    const useful = deadline || policy === 'budget' ? 1 : clamp((3 - L) / 0.4, 0, 1);
    const good = Math.min(lam, (served / dt) * useful);
    const fail = Math.max(0, lam - good);
    failLag += (fail - failLag) * Math.min(1, dt / 6);
    if (t >= T0) {
      failed += fail * dt;
      wasted += served * (1 - useful);
    }
    last = {
      t,
      lam,
      arr: arrive,
      mu: Math.max(0, mu),
      good,
      served: served / dt,
      L,
      err: lam > 0.5 ? fail / lam : gate === 0 ? 1 : 0,
      Q,
      g1: g[0],
      g2: g[1],
      g3: g[2],
      gate,
    };
    if (t >= nextSample - 1e-9) {
      pts.push(last);
      nextSample += t < SPLIT ? 1 : 15;
    }
  }
  const after = pts.filter((p) => p.t >= T0 + slow);
  const recIdx = after.findIndex((p, i) => p.err < 0.02 && p.L < 0.5 && after.slice(i, i + 20).every((q) => q.err < 0.05));
  const recT = recIdx >= 0 ? after[recIdx].t : null;
  const fixByScale = stuck && recT !== null && recT < T_DRAIN;
  const marks: Mark[] = [
    { t: T0, text: 'khoá', tone: 'danger' },
    { t: T0 + slow, text: 'mở', tone: 'ok' },
  ];
  if (stuck) {
    marks.push({ t: T_RESTART, text: 'restart', tone: 'kernel' }, { t: T_SCALE, text: 'DB ×2', tone: fixByScale ? 'ok' : 'kernel' });
    if (!fixByScale) marks.push({ t: T_DRAIN, text: 'xả+nâng', tone: 'ok' });
  }
  const ramp = [0, 10, 25, 50, 100].map((pct, i) => {
    const tt = T_DRAIN + [55, 175, 295, 415, 600][i];
    const p = interp(pts, tt);
    return { pct, t: tt, L: p.L, err: p.err };
  });
  return {
    pts,
    stuck,
    fixByScale,
    recT,
    failed,
    wasted,
    peakArr: Math.max(...pts.map((p) => p.arr)),
    peakL: Math.max(...pts.map((p) => p.L)),
    marks,
    ramp,
  };
}

function interp(pts: Sample[], t: number): Sample {
  if (t <= pts[0].t) return pts[0];
  let lo = 0;
  let hi = pts.length - 1;
  if (t >= pts[hi].t) return pts[hi];
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (pts[m].t <= t) lo = m;
    else hi = m;
  }
  const a = pts[lo];
  const b = pts[hi];
  const k = (t - a.t) / (b.t - a.t);
  const mix = (x: number, y: number) => x + (y - x) * k;
  return {
    t,
    lam: mix(a.lam, b.lam),
    arr: mix(a.arr, b.arr),
    mu: mix(a.mu, b.mu),
    good: mix(a.good, b.good),
    served: mix(a.served, b.served),
    L: mix(a.L, b.L),
    err: mix(a.err, b.err),
    Q: mix(a.Q, b.Q),
    g1: mix(a.g1, b.g1),
    g2: mix(a.g2, b.g2),
    g3: mix(a.g3, b.g3),
    gate: b.gate,
  };
}

const CACHE = new Map<string, Sim>();
function getSim(policy: Policy, slow: number, deadline: boolean): Sim {
  const k = `${policy}|${slow}|${deadline}`;
  let s = CACHE.get(k);
  if (!s) {
    s = simulate(policy, slow, deadline);
    CACHE.set(k, s);
  }
  return s;
}

function parse(inputs: Record<string, unknown>) {
  const p = String(inputs.policy ?? 'naive');
  const policy: Policy = p === 'single' || p === 'budget' ? p : 'naive';
  const sv = Number(inputs.slow ?? 30);
  const slow = sv === 5 || sv === 120 ? sv : 30;
  const deadline = inputs.deadline === true || inputs.deadline === 'true';
  return { policy, slow, deadline };
}

const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const dec = (n: number, d = 1) => n.toFixed(d).replace('.', ',');
const hms = (t: number) => {
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};
const hm = (t: number) => hms(t).slice(0, 5);
const secText = (s: number) => (s < 1 ? `${Math.round(s * 1000)} ms` : `${dec(s, s < 10 ? 1 : 0)} s`);
const pct = (x: number) => `${Math.round(x * 100)}%`;
const big = (n: number) => (n >= 1e6 ? `${dec(n / 1e6)} triệu` : fmt(n));

const POLICY_NAME: Record<Policy, string> = {
  naive: 'Mỗi tầng retry 3 lần',
  single: 'Retry 1 tầng, backoff + jitter',
  budget: 'Retry budget + load shedding',
};
/** Số lần gọi DB tối đa cho 1 request người dùng. */
function maxFan(policy: Policy, deadline: boolean) {
  if (policy === 'naive') return deadline ? 4 : 64;
  if (policy === 'single') return 3;
  return 1.1;
}

/* ---------------- Code ---------------- */

const CONFIG = `# resilience.yaml: timeout & retry giữa các tầng (rút gọn)
# ---- TRƯỚC sự cố: mỗi tầng tự quyết, không ai nhìn tổng ----
gateway:                     # Envoy route → order-service
  route: { timeout: 10s }
  retry_policy: { retry_on: "5xx,reset", num_retries: 3, per_try_timeout: 3s }
order-service:               # HTTP client → payment-service
  http_client: { timeout: 5s, max_retries: 3 }
payment-service:             # pool Postgres, 10 pod
  db: { query_timeout: 10s, max_retries: 3, pool_max: 50, max_waiting: 3000 }

# ---- SAU sự cố ----
gateway:
  route: { timeout: 3s }     # deadline cho cả chuỗi, gửi xuống bằng header
  retry_policy:
    retry_on: "connect-failure,refused-stream"   # chỉ lỗi chắc chắn chưa xử lý
    num_retries: 1
    retry_back_off: { base_interval: 0.1s, max_interval: 1s }
  circuit_breakers:          # cluster order-service
    thresholds:
      - retry_budget: { budget_percent: { value: 10.0 }, min_retry_concurrency: 3 }
order-service:
  http_client: { max_retries: 0, propagate_deadline: true }
payment-service:
  db: { retry: budget-10%, cancel_on_deadline: true }
  shedding: { max_inflight: 200, reserve_for: checkout }

# ---- RUNBOOK khi đã kẹt (runtime flag, không cần deploy) ----
# 1. kill-switch: retry.enabled=false ở gateway và order-service
# 2. gateway trả 503 + Retry-After: 30 cho 100% trong 60 s → hàng đợi rút
# 3. mở lại 10% → 25% → 50% → 100%, mỗi nấc 2 phút
#    chỉ lên nấc khi: chờ ở hàng đợi p99 < 200 ms VÀ lỗi < 1%
# migration: SET lock_timeout = '2s'; thất bại thì thử lại, đừng chặn cả bảng
`;

const lineOf = (needle: string, from = 1) => CONFIG.split('\n').findIndex((l, i) => i + 1 >= from && l.includes(needle)) + 1;
const CF = (a: string, b?: string, from = 1) => `config:${lineOf(a, from)}${b ? `-${lineOf(b, lineOf(a, from))}` : ''}`;
const AFTER = lineOf('SAU sự cố');

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'dbcall.go',
    source: `// dbcall.go: payment-service gọi Postgres, retry có ngân sách và tôn trọng deadline
var budget = retrybudget.New(0.10, 10) // retry ≤ 10% số request (+10 retry/s sàn) «budget»

func loadCharge(ctx context.Context, db *pgxpool.Pool, id int64) (Charge, error) {
	budget.Deposit() // mỗi request nạp 0,1 token «deposit»
	for attempt := 1; ; attempt++ { «attempt»
		if dl, ok := ctx.Deadline(); ok && time.Until(dl) < 20*time.Millisecond { «deadline»
			return Charge{}, ErrNoTimeLeft // tầng trên đã/sắp bỏ cuộc: đừng làm nữa «deadline»
		}
		var c Charge
		err := db.QueryRow(ctx, "SELECT id, status, amount FROM charges WHERE id = $1", id). «query»
			Scan(&c.ID, &c.Status, &c.Amount) // ctx hết hạn → thôi chờ pool lẫn DB «query»
		if err == nil || !transient(err) || attempt == 3 { «giveup»
			return c, err «giveup»
		}
		if !budget.Withdraw() { // hết ngân sách: báo lỗi ngay, không dồn thêm việc lên DB «budget»
			return c, err «budget»
		}
		sleep := rand.N(50 * time.Millisecond << attempt) // full jitter: [0, 100ms·2^(n-1)) «backoff»
		select { «backoff»
		case <-time.After(sleep): «backoff»
		case <-ctx.Done(): «deadline»
			return c, ctx.Err() «deadline»
		}
	}
}
`,
  },
  node: {
    file: 'dbcall.ts',
    source: `// dbcall.ts: payment-service gọi Postgres, retry có ngân sách và tôn trọng deadline
const budget = new RetryBudget({ ratio: 0.1, minPerSec: 10 }); // retry ≤ 10% request «budget»

export async function loadCharge(id: string, deadline: number): Promise<Charge> {
  budget.deposit(); // mỗi request nạp 0,1 token «deposit»
  for (let attempt = 1; ; attempt++) { «attempt»
    const left = deadline - Date.now(); «deadline»
    if (left < 20) throw new DeadlineExceeded(); // tầng trên đã bỏ cuộc: đừng làm nữa «deadline»
    try {
      // withStatementTimeout: BEGIN; SET LOCAL statement_timeout = left; ...; COMMIT «query»
      return await withStatementTimeout(left, (c) => «query»
        c.query("SELECT id, status, amount FROM charges WHERE id = $1", [id]).then((r) => r.rows[0])); «query»
    } catch (err) {
      if (!isTransient(err) || attempt === 3) throw err; «giveup»
      if (!budget.withdraw()) throw err; // hết ngân sách: báo lỗi ngay «budget»
      const sleep = Math.random() * 50 * 2 ** attempt; // full jitter «backoff»
      if (sleep >= deadline - Date.now()) throw err; // ngủ xong cũng quá hạn «deadline»
      await setTimeout(sleep); // từ "node:timers/promises" «backoff»
    }
  }
}
`,
  },
  java: {
    file: 'ChargeRepository.java',
    source: `// ChargeRepository.java: retry có ngân sách, tôn trọng deadline (Spring Boot + JdbcTemplate)
private final RetryBudget budget = new RetryBudget(0.10, 10); // retry ≤ 10% request «budget»

Charge loadCharge(long id, Instant deadline) {
    budget.deposit(); // mỗi request nạp 0,1 token «deposit»
    for (int attempt = 1; ; attempt++) { «attempt»
        long left = Duration.between(Instant.now(), deadline).toMillis(); «deadline»
        if (left < 20) throw new DeadlineExceededException(); // tầng trên đã bỏ cuộc «deadline»
        try {
            return jdbc.query(con -> { «query»
                var ps = con.prepareStatement("SELECT id, status, amount FROM charges WHERE id = ?"); «query»
                ps.setQueryTimeout((int) Math.max(1, left / 1000)); // pgJDBC gửi cancel khi quá hạn «query»
                ps.setLong(1, id); «query»
                return ps;
            }, CHARGE_MAPPER).getFirst();
        } catch (TransientDataAccessException e) {
            if (attempt == 3) throw e; «giveup»
            if (!budget.withdraw()) throw e; // hết ngân sách: báo lỗi ngay «budget»
            long sleep = ThreadLocalRandom.current().nextLong(50L << attempt); // full jitter «backoff»
            if (sleep >= left) throw e; // ngủ xong cũng quá hạn «deadline»
            LockSupport.parkNanos(Duration.ofMillis(sleep).toNanos()); «backoff»
        }
    }
}
`,
  },
  csharp: {
    file: 'ChargeRepository.cs',
    source: `// ChargeRepository.cs: retry có ngân sách, tôn trọng deadline (Npgsql + Dapper)
static readonly RetryBudget Budget = new(ratio: 0.10, minPerSecond: 10); // retry ≤ 10% request «budget»

// ct bị huỷ khi deadline của request hết (middleware gọi CancelAfter) «deadline»
public async Task<Charge> LoadChargeAsync(long id, CancellationToken ct)
{
    Budget.Deposit(); // mỗi request nạp 0,1 token «deposit»
    for (var attempt = 1; ; attempt++) «attempt»
    {
        ct.ThrowIfCancellationRequested(); // tầng trên đã bỏ cuộc: đừng làm nữa «deadline»
        try
        {
            await using var conn = await _ds.OpenConnectionAsync(ct); «query»
            return await conn.QuerySingleAsync<Charge>(new CommandDefinition( «query»
                "SELECT id, status, amount FROM charges WHERE id = @id", new { id }, cancellationToken: ct)); «query»
        }
        catch (NpgsqlException e) when (e.IsTransient)
        {
            if (attempt == 3) throw; «giveup»
            if (!Budget.TryWithdraw()) throw; // hết ngân sách: báo lỗi ngay «budget»
            var sleep = TimeSpan.FromMilliseconds(Random.Shared.Next(50 << attempt)); // full jitter «backoff»
            await Task.Delay(sleep, ct); // deadline tới giữa lúc ngủ → huỷ luôn «backoff»
        }
    }
}
`,
  },
  rust: {
    file: 'db_call.rs',
    source: `// db_call.rs: retry có ngân sách, tôn trọng deadline (tokio + sqlx)
static BUDGET: LazyLock<RetryBudget> = LazyLock::new(|| RetryBudget::new(0.10, 10)); // retry ≤ 10% «budget»

pub async fn load_charge(pool: &PgPool, id: i64, deadline: Instant) -> Result<Charge, Error> {
    BUDGET.deposit(); // mỗi request nạp 0,1 token «deposit»
    let mut attempt = 1;
    loop { «attempt»
        let q = sqlx::query_as::<_, Charge>("SELECT id, status, amount FROM charges WHERE id = $1") «query»
            .bind(id).fetch_one(pool); «query»
        // hết deadline → future bị drop: thôi chờ pool, thôi chờ DB «deadline»
        let err = match tokio::time::timeout_at(deadline, q).await { «deadline»
            Err(_) => return Err(Error::DeadlineExceeded), «deadline»
            Ok(Ok(c)) => return Ok(c), «giveup»
            Ok(Err(e)) if !is_transient(&e) || attempt == 3 => return Err(e.into()), «giveup»
            Ok(Err(e)) => e,
        };
        if !BUDGET.withdraw() { return Err(err.into()); } // hết ngân sách: báo lỗi ngay «budget»
        let sleep = Duration::from_millis(rand::random_range(0..(50u64 << attempt))); // full jitter «backoff»
        if Instant::now() + sleep >= deadline { return Err(err.into()); } «deadline»
        tokio::time::sleep(sleep).await; «backoff»
        attempt += 1;
    }
}
`,
  },
};

const GUARD: CodeFile['variants'] = {
  go: {
    file: 'guard.go',
    source: `// guard.go: middleware của payment-service: nhận deadline, từ chối sớm khi quá tải
var inflight atomic.Int64

const maxInflight = 200 // ≈ 1.500 req/s × 0,13 s (Little): vượt là bắt đầu xếp hàng «limit»

func Guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ms, err := strconv.Atoi(r.Header.Get("X-Timeout-Ms")) // thời gian còn lại tầng trên gửi xuống «propagate»
		if err != nil {
			ms = 3000
		}
		if ms <= 20 { // tới nơi đã quá hạn: không ai chờ kết quả nữa «expired»
			http.Error(w, "deadline exceeded", http.StatusGatewayTimeout) «expired»
			return
		}
		limit := int64(maxInflight * 8 / 10) // 20% chỗ cuối chỉ dành cho checkout «priority»
		if r.Header.Get("X-Priority") == "checkout" { «priority»
			limit = maxInflight «priority»
		}
		if inflight.Add(1) > limit { «limit»
			inflight.Add(-1)
			w.Header().Set("Retry-After", "1") «shed»
			http.Error(w, "overloaded", http.StatusServiceUnavailable) // từ chối trong ~1 ms «shed»
			return
		}
		defer inflight.Add(-1)
		ctx, cancel := context.WithTimeout(r.Context(), time.Duration(ms)*time.Millisecond) «propagate»
		defer cancel()
		next.ServeHTTP(w, r.WithContext(ctx)) // mọi lời gọi DB phía dưới dùng ctx này «propagate»
	})
}
`,
  },
  node: {
    file: 'guard.ts',
    source: `// guard.ts: middleware Express của payment-service: nhận deadline, từ chối sớm khi quá tải
let inflight = 0;
const MAX_INFLIGHT = 200; // ≈ 1.500 req/s × 0,13 s (Little): vượt là bắt đầu xếp hàng «limit»

export function guard(req: Request, res: Response, next: NextFunction) {
  const ms = Number(req.header("x-timeout-ms") ?? 3000); // thời gian còn lại tầng trên gửi xuống «propagate»
  if (ms <= 20) { // tới nơi đã quá hạn: không ai chờ kết quả nữa «expired»
    return res.status(504).send("deadline exceeded"); «expired»
  }
  const critical = req.header("x-priority") === "checkout"; «priority»
  const limit = critical ? MAX_INFLIGHT : MAX_INFLIGHT * 0.8; // 20% chỗ cuối cho checkout «priority»
  if (inflight >= limit) { «limit»
    res.set("Retry-After", "1"); «shed»
    return res.status(503).send("overloaded"); // từ chối trong ~1 ms, không xếp hàng «shed»
  }
  inflight++;
  res.on("close", () => inflight--);
  res.locals.deadline = Date.now() + ms; // handler: loadCharge(id, res.locals.deadline) «propagate»
  next();
}
`,
  },
  java: {
    file: 'GuardFilter.java',
    source: `// GuardFilter.java: filter của payment-service: nhận deadline, từ chối sớm khi quá tải
@Component
class GuardFilter extends OncePerRequestFilter {
    static final int MAX_INFLIGHT = 200; // ≈ 1.500 req/s × 0,13 s (Little) «limit»
    private final AtomicInteger inflight = new AtomicInteger();

    @Override
    protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain)
            throws ServletException, IOException {
        long ms = Optional.ofNullable(req.getHeader("X-Timeout-Ms")).map(Long::parseLong).orElse(3000L); «propagate»
        if (ms <= 20) { // tới nơi đã quá hạn: không ai chờ kết quả nữa «expired»
            res.sendError(504, "deadline exceeded"); «expired»
            return;
        }
        boolean critical = "checkout".equals(req.getHeader("X-Priority")); «priority»
        int limit = critical ? MAX_INFLIGHT : MAX_INFLIGHT * 8 / 10; // 20% chỗ cuối cho checkout «priority»
        if (inflight.incrementAndGet() > limit) { «limit»
            inflight.decrementAndGet();
            res.setHeader("Retry-After", "1"); «shed»
            res.sendError(503, "overloaded"); // từ chối trong ~1 ms «shed»
            return;
        }
        try {
            req.setAttribute("deadline", Instant.now().plusMillis(ms)); // repo đọc để tính left «propagate»
            chain.doFilter(req, res);
        } finally {
            inflight.decrementAndGet();
        }
    }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: middleware của payment-service: nhận deadline, từ chối sớm khi quá tải
const int MaxInflight = 200; // ≈ 1.500 req/s × 0,13 s (Little) «limit»
var inflight = 0;

app.Use(async (ctx, next) =>
{
    var ms = int.TryParse(ctx.Request.Headers["X-Timeout-Ms"], out var v) ? v : 3000; «propagate»
    if (ms <= 20) { ctx.Response.StatusCode = 504; return; } // đã quá hạn: không ai chờ «expired»
    var critical = ctx.Request.Headers["X-Priority"] == "checkout"; «priority»
    var limit = critical ? MaxInflight : MaxInflight * 8 / 10; // 20% chỗ cuối cho checkout «priority»
    if (Interlocked.Increment(ref inflight) > limit) «limit»
    {
        Interlocked.Decrement(ref inflight);
        ctx.Response.Headers.RetryAfter = "1"; «shed»
        ctx.Response.StatusCode = 503; // từ chối trong ~1 ms, không xếp hàng «shed»
        return;
    }
    using var cts = CancellationTokenSource.CreateLinkedTokenSource(ctx.RequestAborted); «propagate»
    cts.CancelAfter(ms); // hết hạn → token huỷ → Npgsql gửi cancel cho Postgres «propagate»
    ctx.RequestAborted = cts.Token;
    try { await next(ctx); }
    finally { Interlocked.Decrement(ref inflight); }
});
`,
  },
  rust: {
    file: 'guard.rs',
    source: `// guard.rs: middleware axum của payment-service: nhận deadline, từ chối sớm khi quá tải
static INFLIGHT: AtomicUsize = AtomicUsize::new(0);
const MAX_INFLIGHT: usize = 200; // ≈ 1.500 req/s × 0,13 s (Little) «limit»

pub async fn guard(mut req: Request, next: Next) -> Response {
    let ms: u64 = req.headers().get("x-timeout-ms") «propagate»
        .and_then(|v| v.to_str().ok()?.parse().ok()).unwrap_or(3000); «propagate»
    if ms <= 20 { // tới nơi đã quá hạn: không ai chờ kết quả nữa «expired»
        return StatusCode::GATEWAY_TIMEOUT.into_response(); «expired»
    }
    let critical = req.headers().get("x-priority").is_some_and(|v| v == "checkout"); «priority»
    let limit = if critical { MAX_INFLIGHT } else { MAX_INFLIGHT * 8 / 10 }; // 20% cuối cho checkout «priority»
    // Slot giữ một chỗ; drop (kể cả khi client ngắt giữa chừng) là trả chỗ
    let Some(_slot) = Slot::try_acquire(&INFLIGHT, limit) else { «limit»
        return (StatusCode::SERVICE_UNAVAILABLE, [("retry-after", "1")]).into_response(); «shed»
    };
    let deadline = Instant::now() + Duration::from_millis(ms); «propagate»
    req.extensions_mut().insert(Deadline(deadline)); // handler: load_charge(.., deadline) «propagate»
    next.run(req).await
}
`,
  },
};

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const { policy, slow, deadline } = parse(inputs);
  const sim = getSim(policy, slow, deadline);
  const at = (t: number) => interp(sim.pts, t);
  const fan = maxFan(policy, deadline);
  const naive = policy === 'naive';
  const budget = policy === 'budget';

  const r = recorder<S>({
    head: 'Shop · 09:59:50 · mọi thứ bình thường',
    phase: { text: 'Bối cảnh', tone: 'dns' },
    now: START,
    panel: 'config',
    hl: -1,
    feed: [],
    caption: `Chính sách: ${POLICY_NAME[policy]} · DB chậm ${slow} s · deadline propagation: ${deadline ? 'có' : 'không'}`,
    verdict: null,
  });
  const s = r.state;
  const say = (t: number, who: string, text: string, tone: Tone = 'muted') => s.feed.push({ t, who, text, tone });

  /* ======== 1. Bối cảnh ======== */
  r.step({
    title: 'Bối cảnh: 4 tầng, 1.000 request/giây, Postgres dùng 67%',
    note: (
      <>
        <p>
          Luồng đơn hàng của một shop lớn: app → <b>gateway</b> (Envoy) → <b>order-service</b> → <b>payment-service</b> → <b>Postgres</b>.
          Lúc 09:59:50 có <b>1.000 request/giây</b>, mỗi request cần đúng một truy vấn ở Postgres. Postgres chạy tối đa khoảng{' '}
          <b>1.500 truy vấn/giây</b>, tức đang dùng 67%: còn dư 50% so với tải hiện tại, ai nhìn dashboard cũng thấy yên tâm.
        </p>
        <p>
          Hai biểu đồ bên trái là thứ bạn sẽ theo dõi suốt bài, trục thời gian <b>bị nén sau 10:03</b>. Biểu đồ trên (thang log): tải người
          dùng gửi, tải thật sự dồn xuống DB, sức chứa DB (nét đứt) và <b>goodput</b> (request thành công kịp lúc). Biểu đồ dưới: việc ở đầu
          hàng đợi đã chờ bao lâu, và % request người dùng bị lỗi.
        </p>
      </>
    ),
    code: CF('gateway:', 'max_waiting'),
    log: log.app('09:59:50 rps=1000 db_qps=1000/1500 p99=40ms err=0.0%'),
  });

  r.step(
    {
      title: `Cấu hình: ${POLICY_NAME[policy]}`,
      note:
        policy === 'naive' ? (
          <>
            <p>
              Mỗi đội cấu hình tầng của mình cho "chắc ăn": gateway retry 3 lần, mỗi lần chờ 3 s; order-service chờ payment 5 s, retry 3 lần;
              payment-service chờ Postgres 10 s, retry 3 lần. Từng dòng đều hợp lý nếu đứng một mình.
            </p>
            <p>
              Hai lỗi chỉ lộ ra khi nhìn cả chuỗi. (1) <b>Timeout tầng trên ngắn hơn tầng dưới</b>: gateway bỏ cuộc sau 3 s trong khi tầng
              dưới vẫn chờ tới 10 s. (2) <b>Retry ở mọi tầng</b>: các con số nhân với nhau.{' '}
              {deadline
                ? 'Lần này có deadline propagation: gateway gửi thời gian còn lại xuống, tầng dưới tự cắt timeout của mình theo đó.'
                : 'Không tầng nào biết tầng trên còn chờ hay đã bỏ đi.'}
            </p>
          </>
        ) : policy === 'single' ? (
          <>
            <p>
              Chỉ <b>payment-service</b> (tầng gần Postgres nhất) được retry, tối đa 2 lần, chờ ngẫu nhiên theo exponential backoff + full
              jitter. Gateway và order-service <b>không retry</b>: lỗi thì trả ngay cho tầng trên.
            </p>
            <p>
              Timeout vẫn như cũ: gateway 3 s, order-service 5 s, payment-service 10 s.{' '}
              {deadline
                ? 'Có thêm deadline propagation: payment-service biết request còn bao nhiêu thời gian và không retry khi không còn kịp.'
                : 'Không có deadline propagation: payment-service vẫn có thể retry cho request mà gateway đã bỏ.'}
            </p>
          </>
        ) : (
          <>
            <p>
              Gateway chỉ retry lỗi chắc chắn chưa được xử lý, và chịu <b>retry budget 10%</b>: số retry không được vượt 10% số request đang
              chạy. Order-service không retry. Payment-service <b>từ chối sớm</b> (load shedding) khi số request đang xử lý vượt 200, chừa 20%
              chỗ cuối cho checkout.
            </p>
            <p>
              Ý tưởng chung: khi tầng dưới quá tải, mọi tầng phía trên phải <b>bớt</b> gửi việc chứ không được gửi thêm.{' '}
              {deadline ? 'Thêm deadline propagation: việc nào quá hạn thì bỏ, không chạy.' : ''}
            </p>
          </>
        ),
      code: policy === 'naive' ? CF('retry_policy', 'max_waiting') : CF('retry_policy', 'reserve_for', AFTER),
      log: log.app(
        policy === 'naive'
          ? 'gw: retries=3 per_try=3s | order: retries=3 timeout=5s | pay: retries=3 timeout=10s'
          : policy === 'single'
            ? 'gw: retries=0 | order: retries=0 | pay: retries=2 backoff=full-jitter'
            : 'gw: retries=1 budget=10% | order: retries=0 | pay: shed inflight>200',
      ),
    },
    (s) => {
      s.panel = 'config';
    },
  );

  r.step(
    {
      title: `Phép nhân: 1 request → tối đa ${fan === 1.1 ? '1,1' : fan} lần gọi DB`,
      note: (
        <>
          <p>
            Nếu Postgres không trả lời, một request của người dùng sinh ra bao nhiêu truy vấn? Mỗi tầng "3 lần retry" nghĩa là <b>4 lần thử</b>.
            Gateway thử 4 lần; mỗi lần đó order-service thử 4 lần; mỗi lần đó payment-service thử 4 lần: <b>4 × 4 × 4 = 64</b> truy vấn cho
            một cú bấm.
          </p>
          <p>
            {policy === 'naive' && !deadline && <>Với cấu hình hiện tại, đó đúng là con số 64. Hệ thống còn dư 50% sức chứa, nhưng khi lỗi tràn lan, tải lên DB có thể nhân 64 lần.</>}
            {policy === 'naive' && deadline && (
              <>
                Có deadline propagation, tầng dưới không còn thời gian để tự retry khi bị timeout, nên trần chỉ còn <b>4</b> (retry của gateway).
                Tầng dưới vẫn retry các lỗi bị từ chối nhanh nếu còn thời gian.
              </>
            )}
            {policy === 'single' && <>Chỉ một tầng retry, tối đa 3 lần thử: trần là <b>3</b>. Nhưng chú ý: 3 lần tải vẫn gấp đôi phần dư 50% của DB.</>}
            {budget && (
              <>
                Retry budget không giới hạn số lần thử của <i>một</i> request mà giới hạn <b>tổng</b>: retry ≤ 10% số request. Dù 100% lần gọi
                đầu thất bại, tải lên DB tối đa chỉ <b>1,1 lần</b>, thấp hơn phần dư 1,5 lần.
              </>
            )}
          </p>
        </>
      ),
      code: policy === 'naive' ? CF('num_retries: 3', 'max_retries: 3, pool') : policy === 'single' ? 'client:@attempt,@giveup' : CF('retry_budget', undefined, AFTER),
      log: log.app(`fan-out tối đa khi DB lỗi: ${fan === 1.1 ? '1.1' : fan} truy vấn / request`),
    },
    (s) => {
      s.panel = 'tree';
    },
  );

  /* ======== 2. Sự cố ======== */
  const p3 = at(T0 + 3);
  r.step(
    {
      title: `10:00:00: migration xếp hàng xin khoá bảng orders`,
      note: (
        <>
          <p>
            Một kỹ sư chạy migration <code>ALTER TABLE orders ADD COLUMN note text</code>. Câu lệnh chạy rất nhanh, nhưng cần khoá{' '}
            <code>ACCESS EXCLUSIVE</code>. Đúng lúc đó một job báo cáo đang mở transaction dài đọc bảng orders, nên ALTER phải <b>chờ</b>.
          </p>
          <p>
            Hàng đợi khoá của Postgres là FIFO: mọi <code>SELECT</code>/<code>UPDATE</code> mới vào bảng orders phải xếp <b>sau</b> ALTER
            đang chờ, kể cả khi chúng chỉ cần khoá nhẹ. Trong {slow} giây tới (tới khi job báo cáo commit), Postgres chỉ còn xử lý được ~
            {MU_SLOW} truy vấn/giây ở các bảng khác. Đây là <b>cái ngòi</b>; phần còn lại của bài là chuyện hệ thống tự làm khổ mình.
          </p>
        </>
      ),
      code: CF('migration:'),
      log: [log.os('10:00:00 LOG: process 5120 still waiting for AccessExclusiveLock on relation orders'), log.warn('10:00:01 pg: 900 backends waiting on Lock:relation')],
    },
    (s) => {
      s.now = T0 + 1;
      s.head = 'Shop · 10:00:01 · bảng orders bị khoá';
      s.phase = { text: 'Sự cố', tone: 'danger' };
      s.panel = 'lock';
      say(T0, 'pg', 'ALTER TABLE orders chờ khoá', 'danger');
    },
  );

  r.step(
    {
      title: budget ? `10:00:03: shedding giữ hàng đợi ở ${fmt(p3.Q)} việc` : deadline ? `10:00:03: ${fmt(p3.Q)} việc chờ, quá 2,5 s là bị bỏ` : `10:00:03: hàng đợi ${fmt(p3.Q)} việc, gateway ${naive ? "timeout và retry" : "trả 504"}`,
      note: (
        <>
          <p>
            Mỗi giây có ~1.000 việc mới đến mà chỉ {MU_SLOW} việc được làm: hàng đợi (pool của payment-service + hàng chờ khoá) tăng ~925 việc/giây.
            Sau 3 giây có <b>{fmt(p3.Q)}</b> việc đang chờ, việc ở đầu hàng đã chờ <b>{secText(p3.L)}</b>.
          </p>
          <p>
            {budget ? (
              <>
                Load shedding không cho hàng đợi dài quá {Math.round(SHED_W * 1000)} ms công việc: payment-service đếm số request đang xử lý,
                vượt ngưỡng là trả <code>503</code> trong 1 ms. Người dùng nhận lỗi <b>nhanh</b> thay vì chờ 3 s rồi mới lỗi.
              </>
            ) : naive && !deadline ? (
              <>
                Mốc 3 s là timeout mỗi lần thử của gateway. Gateway bỏ lần thử đầu và gửi lần thứ hai, <b>nhưng order-service không biết</b>:
                nó vẫn đang chờ payment (timeout 5 s), payment vẫn chờ Postgres (10 s). Lần thử thứ hai đứng xếp hàng <b>sau</b> chính lần thứ
                nhất.
              </>
            ) : deadline ? (
              <>
                Có deadline: request mang theo "còn 2,5 s". Việc nào chờ quá hạn thì bị bỏ khỏi hàng đợi trước khi chạy, trả lỗi cho tầng trên.
                {naive ? ' Gateway vẫn retry những lỗi này, nhưng các tầng dưới thì không.' : ' Không tầng nào retry khi đã hết thời gian.'}
              </>
            ) : (
              <>
                Gateway timeout ở 3 s và trả <code>504</code> cho người dùng, không retry. Nhưng order-service vẫn chờ (5 s) và payment-service
                vẫn chờ (10 s): việc vẫn nằm trong hàng đợi của Postgres dù không ai còn cần kết quả.
              </>
            )}
          </p>
        </>
      ),
      code: deadline ? 'guard:@propagate,@expired' : budget ? 'guard:@limit,@shed' : CF('per_try_timeout'),
      log: [log.warn(`10:00:03 pay: pool waiting=${fmt(p3.Q)} oldest=${dec(p3.L)}s`), log.warn(`10:00:03 gw: upstream timeout (3000ms) ${naive && !deadline ? '→ retry 1/3' : '→ 504'}`)],
    },
    (s) => {
      s.now = T0 + 3;
      s.head = 'Shop · 10:00:03 · hàng đợi dâng';
      say(T0 + 3, 'gw', naive ? 'upstream timeout → retry' : budget ? 'pay trả 503 nhanh' : 'upstream timeout → 504', naive ? 'kernel' : 'muted');
    },
  );

  r.step(
    {
      title: 'Việc mồ côi: tầng dưới làm cho request đã bị bỏ',
      note: (
        <>
          <p>
            Theo dõi <b>một</b> request trên hình bên phải. {deadline ? (
              <>
                Có deadline propagation, các thanh của tầng dưới bị cắt đúng lúc tầng trên hết kiên nhẫn: không còn đoạn "mồ côi" nào.
                Postgres chỉ chạy truy vấn mà vẫn còn người chờ kết quả.
              </>
            ) : (
              <>
                Phần tô đỏ là thời gian tầng dưới vẫn chờ/làm cho một lần thử mà tầng trên <b>đã bỏ</b>. Khi tới lượt chạy, truy vấn đó chiếm
                CPU, chiếm connection, rồi trả kết quả cho... không ai.
              </>
            )}
          </p>
          <p>
            Đây là lý do <b>timeout phải giảm dần</b> từ ngoài vào trong (gateway 3 s &gt; order 2,8 s &gt; payment 2,6 s &gt; DB 2,4 s), hoặc
            tốt hơn: truyền <b>deadline</b> theo request (gRPC tự làm với header <code>grpc-timeout</code>; HTTP thì tự gửi header như{' '}
            <code>X-Timeout-Ms</code>) và mọi tầng dùng phần còn lại.
          </p>
        </>
      ),
      code: deadline ? 'client:@deadline' : CF('route: { timeout: 10s }', 'query_timeout'),
      log: deadline ? log.ok('10:00:05 pay: drop 1 request (deadline exceeded before start)') : log.warn('10:00:05 order: still waiting pay for request gw already abandoned'),
    },
    (s) => {
      s.now = T0 + 6;
      s.head = 'Shop · 10:00:06';
      s.panel = 'orphan';
    },
  );

  const p12 = at(T0 + 12);
  const stepStorm = () => r.step(
    {
      title: `10:00:12: tải dồn xuống DB ${fmt(p12.arr)}/s (×${dec(p12.arr / Math.max(1, p12.lam))})`,
      note: (
        <>
          <p>
            Người dùng vẫn gửi ~{fmt(p12.lam)} request/giây, nhưng tải dồn xuống Postgres đã là <b>{fmt(p12.arr)}/giây</b>. Hệ số nhân hiện tại:
            gateway ×{dec(p12.g1)}, order-service ×{dec(p12.g2)}, payment-service ×{dec(p12.g3)}.
          </p>
          <p>
            {naive && !deadline ? (
              <>
                Hàng đợi chạm trần {fmt(QMAX)} việc (10 pod × 3.000 chỗ chờ). Phần vượt bị từ chối ngay, và mỗi lần bị từ chối{' '}
                <b>lại được retry</b> ở cả ba tầng. Từ chối nhanh mà vẫn bị retry thì chỉ sinh thêm tải.
              </>
            ) : naive ? (
              <>
                Gateway vẫn retry mỗi lỗi tới 3 lần, nên tải vẫn tăng vài lần. Nhưng việc quá hạn bị bỏ, hàng đợi không dài quá ~2,5 s công việc.
              </>
            ) : policy === 'single' && !deadline ? (
              <>
                Chỉ payment-service retry, và nó chỉ retry khi chờ quá 10 s hoặc bị từ chối. Tải tăng chậm hơn nhiều so với 64 lần, nhưng hàng đợi
                vẫn dài ra vì không ai bỏ những việc đã quá hạn.
              </>
            ) : (
              <>Hệ số nhân gần như bằng 1: không tầng nào dồn thêm việc lên một DB đang nghẹt.</>
            )}
          </p>
        </>
      ),
      code: naive && !deadline ? CF('max_retries: 3, pool') : budget ? 'client:@budget' : 'client:@attempt,@giveup',
      log: [log.warn(`10:00:12 db: offered=${fmt(p12.arr)}/s capacity=${fmt(p12.mu)}/s queue=${fmt(p12.Q)}`), ...(p12.Q >= QMAX - 1 ? [log.warn('10:00:12 pay: pool max_waiting reached → reject')] : [])],
    },
    (s) => {
      s.now = T0 + 12;
      s.head = `Shop · 10:00:12 · ${naive && !deadline ? 'bão retry' : slow > 12 ? 'DB vẫn bị khoá' : 'sau khi khoá nhả'}`;
      s.panel = 'dash';
      say(T0 + 12, 'db', `tải ${fmt(p12.arr)}/s`, p12.arr > MU ? 'danger' : 'muted');
    },
  );

  const pOpen = at(T0 + slow + 1);
  const stepOpen = () => r.step(
    {
      title: `${hms(T0 + slow)}: job báo cáo commit, DB hết chậm`,
      note: (
        <>
          <p>
            Sau {slow} giây, transaction dài kết thúc. ALTER lấy được khoá, chạy trong vài mili giây rồi nhả. Postgres trở lại{' '}
            <b>{fmt(MU)} truy vấn/giây</b>. Về lý thuyết sự cố đã hết: nguyên nhân gốc không còn.
          </p>
          <p>
            Nhưng lúc này hàng đợi có <b>{fmt(pOpen.Q)}</b> việc, việc ở đầu hàng đã chờ <b>{secText(pOpen.L)}</b>, tải gửi tới DB là{' '}
            <b>{fmt(pOpen.arr)}/giây</b>.{' '}
            {pOpen.arr > MU * 1.05
              ? `Tải đến vẫn lớn hơn sức chứa ${dec(pOpen.arr / MU)} lần.`
              : 'Tải đến đã thấp hơn sức chứa, nên hàng đợi bắt đầu rút.'}
          </p>
        </>
      ),
      log: [log.ok(`${hms(T0 + slow)} LOG: process 5120 acquired AccessExclusiveLock on relation orders`), log.app(`${hms(T0 + slow + 1)} db: capacity=${MU}/s queue=${fmt(pOpen.Q)} oldest=${dec(pOpen.L)}s`)],
    },
    (s) => {
      s.now = T0 + slow + 1;
      s.head = `Shop · ${hms(T0 + slow + 1)} · khoá đã nhả`;
      s.panel = 'lock';
      say(T0 + slow, 'pg', 'khoá nhả, DB bình thường', 'ok');
    },
  );

  if (slow < 12) {
    stepOpen();
    stepStorm();
  } else {
    stepStorm();
    stepOpen();
  }

  const tG = T0 + slow + 20;
  const pG = at(tG);
  r.step(
    {
      title: pG.good < 0.1 * pG.lam ? `Goodput ≈ ${fmt(pG.good)} dù DB bận ${pct(pG.served / MU)}` : `Goodput ${fmt(pG.good)}/s: DB làm việc có ích`,
      note: (
        <>
          <p>
            {hms(tG)}: Postgres chạy {fmt(pG.served)} truy vấn/giây (bận {pct(pG.served / MU)}), nhưng chỉ <b>{fmt(pG.good)}</b> request người
            dùng/giây thành công kịp lúc.{' '}
            {pG.good < 0.1 * pG.lam ? (
              <>
                Mỗi truy vấn được chạy đã đứng chờ ~{secText(pG.L)}, lâu hơn 3 s gateway chịu đợi: kết quả về tới nơi thì người hỏi đã đi. CPU
                100%, goodput gần 0. Mọi dashboard "tài nguyên" đều nói hệ thống đang làm việc chăm chỉ.
              </>
            ) : (
              <>
                {deadline
                  ? 'Việc quá hạn đã bị bỏ trước khi chạy, nên mọi truy vấn Postgres chạy đều có người đang chờ kết quả.'
                  : budget
                    ? 'Hàng đợi chưa bao giờ dài quá 0,3 s, nên mọi truy vấn chạy đều kịp.'
                    : 'Hàng đợi đang rút dần, độ trễ đã về dưới 3 s.'}
              </>
            )}
          </p>
          <p>
            Người dùng thấy lỗi thì <b>bấm lại</b>: tải từ phía người dùng giờ là {fmt(pG.lam)}/giây thay vì 1.000. Đây là vòng retry thứ tư mà
            không file cấu hình nào ghi: con người.
          </p>
        </>
      ),
      log: [log.app(`${hms(tG)} db: executed=${fmt(pG.served)}/s goodput=${fmt(pG.good)}/s user_rps=${fmt(pG.lam)}`)],
    },
    (s) => {
      s.now = tG;
      s.head = `Shop · ${hms(tG)}`;
      s.panel = 'dash';
    },
  );

  const tE = Math.min(T0 + slow + 60, SPLIT - 2);
  const pE = at(tE);
  r.step(
    {
      title: sim.stuck ? 'Vì sao không tự hồi phục: quá tải tự duy trì' : 'Vì sao lần này hệ thống tự hồi phục',
      note: (
        <>
          <p>
            Gọi <i>p</i> là tỉ lệ lần gọi thất bại. Tải lên DB = tải người dùng × hệ số nhân(<i>p</i>). Hình bên phải vẽ đường đó cho chính sách
            hiện tại cùng đường sức chứa {fmt(MU)}/s. Ở <i>p</i> = 0 tải là 1.000 &lt; 1.500: <b>trạng thái tốt</b>, ổn định.
          </p>
          <p>
            {policy === 'budget' ? (
              <>
                Với retry budget, đường tải không bao giờ vượt 1.100/s, luôn dưới sức chứa: chỉ có <b>một</b> trạng thái cân bằng là trạng thái
                tốt. Ngòi nổ qua đi thì hệ thống tự về.
              </>
            ) : sim.stuck ? (
              <>
                Nhưng chỉ cần <i>p</i> vượt <b>điểm tới hạn</b> (đường tải cắt sức chứa), tải vượt sức chứa → hàng đợi dài → thêm timeout → <i>p</i>{' '}
                tăng → tải tăng nữa. Hệ thống rơi vào <b>trạng thái xấu thứ hai, cũng ổn định</b>: <i>p</i> ≈ 100%, tải {fmt(pE.arr)}/s. Ngòi nổ đã
                tắt, thứ giữ hệ thống ở đây là <b>chính các lần retry</b>. Đó là <b>metastable failure</b>.
              </>
            ) : (
              <>
                Đường tải vẫn có đoạn vượt sức chứa, nhưng lần này hệ thống không bị kéo qua điểm tới hạn đủ lâu:{' '}
                {deadline ? 'việc quá hạn bị bỏ nên DB luôn làm việc có ích, tỉ lệ lỗi giảm nhanh ngay khi khoá nhả.' : 'đợt chậm ngắn, hàng đợi chưa kịp dài quá timeout của payment-service.'}{' '}
                Hồi phục lúc <b>{sim.recT ? hms(sim.recT) : '?'}</b>.
              </>
            )}
          </p>
        </>
      ),
      log: sim.stuck ? log.warn(`${hms(tE)} db: offered=${fmt(pE.arr)}/s >> capacity=${MU}/s, goodput=${fmt(pE.good)}/s (trigger gone)`) : log.ok(`${sim.recT ? hms(sim.recT) : ''} recovered: err<2% queue<0.5s`),
    },
    (s) => {
      s.now = tE;
      s.head = `Shop · ${hms(tE)}`;
      s.panel = 'equil';
    },
  );

  const errLong = sim.stuck || (sim.recT ?? T0) - T0 >= 120;
  const stuck = sim.stuck;
  r.step(
    {
      title: stuck ? '10:02: cảnh báo kêu, mọi thứ trông "bình thường" một cách khó hiểu' : errLong ? '10:02: cảnh báo kêu rồi tự tắt' : 'Cảnh báo không kịp kêu',
      note: stuck ? (
        <>
          <p>
            Luật cảnh báo: lỗi &gt; 5% liên tục 2 phút. On-call mở dashboard và thấy điều khó hiểu: thời gian <b>chạy</b> mỗi truy vấn
            (pg_stat_statements) vẫn ~2 ms như mọi ngày, không truy vấn chậm nào{slow < 120 ? ', khoá đã nhả' : ''}. Nhưng CPU Postgres 100%, pool
            đầy, lỗi {pct(at(T0 + 120).err)}.
          </p>
          <p>
            Câu hỏi đúng không phải "cái gì đang chậm?" mà là <b>"tải từ đâu ra?"</b>. Số truy vấn/giây gấp {dec(at(T0 + 120).arr / LAM, 0)} lần số
            request người dùng: chỉ số <b>retry/giây theo từng tầng</b> và <b>tỉ lệ truy vấn DB / request người dùng</b> lẽ ra phải có trên
            dashboard.
          </p>
        </>
      ) : errLong ? (
        <>
          <p>
            Khoá giữ đủ 2 phút nên luật "lỗi &gt; 5% liên tục 2 phút" kêu lúc 10:02:00. Khi on-call mở laptop thì lỗi đã về 0 lúc{' '}
            {sim.recT ? hms(sim.recT) : ''}: chỉ {Math.round((sim.recT ?? T0) - T0 - slow)} giây sau khi khoá nhả.
          </p>
          <p>
            Sự cố có ngòi nổ rõ (migration chờ khoá) và <b>hết cùng ngòi nổ</b>. Postmortem chỉ cần gỡ ngòi (lock_timeout). So sánh với chính sách
            "mỗi tầng retry 3 lần" không deadline trong Inputs: cùng ngòi nổ đó, hệ thống kẹt tới trưa.
          </p>
        </>
      ) : (
        <>
          <p>
            Lỗi chỉ kéo dài tới {sim.recT ? hms(sim.recT) : ''}, ngắn hơn 2 phút của luật cảnh báo. Người dùng có thấy lỗi, nhưng không ai bị gọi
            dậy. SLO burn-rate alert (cửa sổ ngắn 5 phút) sẽ ghi nhận một vết nhỏ trong error budget.
          </p>
          <p>
            Đừng vội mừng: hãy xem lại cùng sự cố với chính sách "mỗi tầng retry 3 lần" (đổi trong Inputs) để thấy khác biệt.
          </p>
        </>
      ),
      log: stuck
        ? [log.warn('10:02:00 ALERT OrderErrorRateHigh err>5% for 2m → page on-call'), log.app('pg_stat_statements: mean_exec_time=1.9ms (bình thường)')]
        : errLong
          ? [log.warn('10:02:00 ALERT OrderErrorRateHigh → page'), log.ok(`${sim.recT ? hms(sim.recT) : ''} RESOLVED OrderErrorRateHigh`)]
          : log.ok('no alert: error window < 2m'),
    },
    (s) => {
      s.now = SPLIT - 1;
      s.head = `Shop · 10:03 · ${stuck ? 'on-call vào cuộc' : 'đã yên'}`;
      s.panel = 'feed';
      s.phase = stuck ? { text: 'Xử lý', tone: 'kernel' } : { text: 'Hồi phục', tone: 'ok' };
      if (errLong) say(T0 + 120, 'alert', 'OrderErrorRateHigh → page', 'danger');
      if (!stuck) say(sim.recT ?? T0 + slow, 'grafana', errLong ? 'lỗi về 0, alert tự tắt' : 'lỗi về 0, không ai bị gọi', 'ok');
    },
  );

  /* ======== 3. Xử lý ======== */
  if (sim.stuck) {
    const pR = at(T_RESTART + 200);
    r.step(
      {
        title: '10:10: rolling restart, không ăn thua',
        note: (
          <>
            <p>
              Phản xạ quen thuộc: <code>kubectl rollout restart</code> order-service và payment-service. Mỗi pod khởi động lại làm mất ~10% hàng
              đợi, rồi hàng đợi đầy lại trong <b>chưa tới một giây</b> vì tải dồn xuống vẫn là {fmt(pR.arr)}/giây.
            </p>
            <p>
              Restart chỉ chữa được trạng thái hỏng <i>bên trong</i> process (rò bộ nhớ, deadlock). Ở đây thứ hỏng là <b>vòng phản hồi giữa các
              tầng</b>: mọi pod mới sinh ra đều nhận ngay đúng cơn bão đó.
            </p>
          </>
        ),
        log: [log.app('10:10 kubectl rollout restart deploy/order-service deploy/payment-service'), log.warn(`10:13 queue=${fmt(pR.Q)} err=${pct(pR.err)}`)],
      },
      (s) => {
        s.now = T_RESTART + 300;
        s.head = 'Shop · 10:15 · restart xong, vẫn lỗi';
        say(T_RESTART, 'on-call', 'rollout restart order + payment', 'kernel');
        say(T_RESTART + 300, 'grafana', `lỗi vẫn ${pct(pR.err)}`, 'danger');
      },
    );

    const pS = at(T_SCALE + 300);
    r.step(
      {
        title: sim.fixByScale ? '10:25: nâng Postgres gấp đôi, lần này cứu được' : '10:25: nâng Postgres gấp đôi, vẫn không đủ',
        note: (
          <>
            <p>
              Failover sang instance gấp đôi CPU: 60 giây không phục vụ, sau đó sức chứa {fmt(2 * MU)} truy vấn/giây.{' '}
              {sim.fixByScale ? (
                <>
                  Với chính sách này hệ số nhân tối đa là {fan}, tải tối đa ~{fmt(fan * 1400)}/s chỉ nhỉnh hơn {fmt(2 * MU)}/s một chút, nên khi
                  một phần người dùng bỏ đi, hàng đợi rút được. Hồi phục lúc <b>{sim.recT ? hms(sim.recT) : ''}</b>.
                </>
              ) : (
                <>
                  Tải dồn xuống là <b>{fmt(pS.arr)}/s</b>: gấp đôi sức chứa từ 1.500 lên 3.000 chẳng thấm vào đâu khi hệ số nhân là 64. Thêm
                  phần cứng không cứu được trạng thái mà tải do <b>chính lỗi sinh ra</b>.
                </>
              )}
            </p>
            <p>
              {sim.fixByScale
                ? 'Đây là may mắn, không phải thiết kế: với hệ số nhân lớn hơn hoặc DB không thể nâng nhanh, cách này thất bại.'
                : 'Tệ hơn: 60 giây failover làm mọi request đều lỗi, người dùng bấm lại càng nhiều.'}
            </p>
          </>
        ),
        log: [log.app('10:25 db failover → instance 2x vCPU (60s)'), sim.fixByScale ? log.ok(`${sim.recT ? hms(sim.recT) : ''} err<2%, queue drained`) : log.warn(`10:30 db: offered=${fmt(pS.arr)}/s capacity=3000/s`)],
      },
      (s) => {
        s.now = T_SCALE + 300;
        s.head = `Shop · 10:30 · ${sim.fixByScale ? 'đã hồi phục' : 'DB to hơn, vẫn sập'}`;
        say(T_SCALE, 'dba', 'failover sang instance 2× vCPU', 'kernel');
        if (sim.fixByScale) say(sim.recT ?? T_SCALE + 120, 'grafana', 'lỗi về 0', 'ok');
        else say(T_SCALE + 300, 'grafana', 'vẫn 100% lỗi', 'danger');
      },
    );

    if (!sim.fixByScale) {
      r.step(
        {
          title: '11:50: hai tiếng sau, vẫn sập',
          note: (
            <>
              <p>
                Hơn một tiếng rưỡi tiếp theo: rollback migration (đã chạy xong từ lâu, không liên quan), tắt job báo cáo (đã xong), tăng
                max_waiting (hàng đợi dài hơn, mỗi việc chờ lâu hơn), tăng timeout gateway (người dùng chờ lâu hơn rồi vẫn lỗi). Mỗi bước đều sửa
                một thứ <b>không còn là nguyên nhân</b>.
              </p>
              <p>
                Thiệt hại tới giờ: <b>{big(sim.failed)}</b> request lỗi. SLO 99,9%/tháng chỉ cho phép ~43 phút lỗi toàn phần: sự cố này đốt
                gần <b>3 tháng</b> error budget. Postgres đã chạy hàng chục triệu truy vấn cho request không còn ai chờ.
              </p>
            </>
          ),
          log: [log.warn('11:50 err=100% db_cpu=100% queue=30000 (trigger ended at ' + hms(T0 + slow) + ')')],
        },
        (s) => {
          s.now = T_DRAIN - 300;
          s.head = 'Shop · 11:50 · vẫn kẹt';
          say(T0 + 2400, 'on-call', 'rollback migration: không đổi', 'muted');
          say(T0 + 3600, 'on-call', 'tăng max_waiting: tệ hơn', 'muted');
          say(T_DRAIN - 600, 'lead', '"tải từ đâu ra?"', 'dns');
        },
      );

      r.step(
        {
          title: '11:55: cắt nguồn retry và xả hàng đợi',
          note: (
            <>
              <p>
                Cách thoát khỏi trạng thái metastable là <b>tạm thời bỏ tải xuống dưới sức chứa</b> đủ lâu để hàng đợi rút. Hai thao tác qua
                runtime flag, không cần deploy: (1) <b>kill-switch retry</b> ở gateway và order-service; (2) gateway trả <code>503</code> kèm{' '}
                <code>Retry-After: 30</code> cho 100% request trong 60 giây.
              </p>
              <p>
                Không còn việc mới, Postgres xử lý hết {fmt(QMAX)} việc tồn trong ~10 giây (tất cả đều vô ích, đã quá hạn). App tôn trọng
                Retry-After nên người dùng không dội lại ngay. Chuẩn bị sẵn kill-switch và nút "shed 100%" <b>trước</b> sự cố là thứ phân biệt
                runbook thật với runbook trên giấy.
              </p>
            </>
          ),
          code: CF('RUNBOOK', '2. gateway'),
          log: [log.app('11:55:00 flag retry.enabled=false (gateway, order-service)'), log.app('11:55:00 gateway: shed 100% → 503 Retry-After: 30'), log.ok('11:55:12 pay: queue=0')],
        },
        (s) => {
          s.now = T_DRAIN + 50;
          s.head = 'Shop · 11:55:50 · đang xả';
          s.phase = { text: 'Thoát', tone: 'ok' };
          say(T_DRAIN, 'on-call', 'kill-switch retry + shed 100%', 'ok');
          say(T_DRAIN + 12, 'grafana', 'hàng đợi = 0', 'ok');
        },
      );

      r.step(
        {
          title: 'Mở lại từng nấc 10% → 25% → 50% → 100%',
          note: (
            <>
              <p>
                Mở 100% ngay thì sao? Người dùng đã tích tụ hai tiếng, tất cả cùng bấm một lúc: một cơn sóng có thể đẩy hệ thống quay lại điểm tới
                hạn. Nên mở <b>từng nấc</b>, mỗi nấc 2 phút, và chỉ lên nấc khi hàng đợi p99 &lt; 200 ms và lỗi &lt; 1% (bảng bên phải).
              </p>
              <p>
                Kill-switch retry vẫn bật trong lúc mở: hệ số nhân là 1. Chỉ khi hệ thống ổn định 15 phút mới bật lại retry, và lần này là cấu hình
                mới (phần sau của bài).
              </p>
            </>
          ),
          code: CF('3. mở lại', 'chỉ lên nấc'),
          log: sim.ramp.slice(1).map((x) => log.ok(`${hms(x.t)} gate=${x.pct}% queue_p99=${secText(x.L)} err=${dec(x.err * 100)}%`)),
        },
        (s) => {
          s.now = T_DRAIN + 600;
          s.head = 'Shop · 12:05 · đã hồi phục';
          s.panel = 'ramp';
          say(T_DRAIN + 60, 'gw', 'mở 10%', 'ok');
          say(T_DRAIN + 420, 'gw', 'mở 100%', 'ok');
        },
      );
    } else {
      r.step(
        {
          title: 'Bài học từ lần "may mắn" này',
          note: (
            <>
              <p>
                Tổng cộng <b>{big(sim.failed)}</b> request lỗi trong {Math.round(((sim.recT ?? T0) - T0) / 60)} phút, dù DB chỉ chậm {slow} giây.
                Nâng DB cứu được chỉ vì hệ số nhân của chính sách này nhỏ (×{fan}). Với hệ số 64 thì không phần cứng nào đủ.
              </p>
              <p>
                Bài học: retry ở một tầng là cần nhưng chưa đủ. Thứ còn thiếu là <b>bỏ việc đã quá hạn</b> (deadline) và <b>trần cho tổng số
                retry</b> (budget). Thử bật "deadline propagation" trong Inputs: cùng đợt chậm này, hệ thống tự về trong vài giây.
              </p>
            </>
          ),
          log: log.app(`incident: failed_requests=${fmt(sim.failed)} duration=${Math.round(((sim.recT ?? T0) - T0) / 60)}m`),
        },
        (s) => {
          s.now = T_SCALE + 900;
          s.head = 'Shop · 10:40 · ổn định';
          s.phase = { text: 'Hồi phục', tone: 'ok' };
        },
      );
    }
  } else {
    const rec = sim.recT ?? T0 + slow;
    r.step(
      {
        title: `Tự hồi phục lúc ${hms(rec)}: cơ chế nào đã cứu?`,
        note: (
          <>
            <p>
              Lỗi kéo dài {Math.round(rec - T0)} giây cho đợt chậm {slow} giây: {big(sim.failed)} request lỗi.{' '}
              {budget ? (
                <>
                  Load shedding giữ hàng đợi luôn ngắn, nên ngay khi khoá nhả, mọi truy vấn đều chạy kịp. Retry budget đảm bảo tải không vượt 1,1
                  lần. Lỗi trong lúc chậm là lỗi <b>nhanh</b> (503 trong 1 ms) và checkout vẫn có chỗ nhờ 20% dành riêng.
                </>
              ) : deadline ? (
                <>
                  Deadline propagation bỏ mọi việc đã quá hạn trước khi chạy: Postgres chỉ làm việc có người chờ, goodput bằng sức chứa ngay khi
                  khoá nhả, lỗi giảm, retry giảm theo.
                </>
              ) : (
                <>
                  Đợt chậm ngắn: hàng đợi chưa kịp dài quá 10 s nên payment-service chưa retry, gateway và order không retry. Tải chỉ tăng vì
                  người dùng bấm lại.
                </>
              )}
            </p>
            <p>
              Postgres đã chạy <b>{fmt(sim.wasted)}</b> truy vấn cho request không còn ai chờ
              {sim.wasted < 1000 ? ': gần như không lãng phí.' : '. Đó là phần công suất bị đốt vô ích trong lúc hệ thống cần nó nhất.'}
            </p>
          </>
        ),
        code: budget ? 'guard:@limit,@shed' : deadline ? 'guard:@expired' : 'client:@attempt',
        log: log.ok(`${hms(rec)} recovered: failed=${fmt(sim.failed)} wasted_queries=${fmt(sim.wasted)}`),
      },
      (s) => {
        s.now = Math.min(rec + 30, SPLIT - 1);
        s.head = `Shop · ${hms(rec)} · đã hồi phục`;
        s.panel = 'dash';
        s.phase = { text: 'Hồi phục', tone: 'ok' };
      },
    );
  }

  /* ======== 4. Phòng ngừa ======== */
  const endHead = 'Phòng ngừa: thiết kế để không thể kẹt';
  r.step(
    {
      title: 'Phòng 1: chỉ retry ở một tầng, gần chỗ lỗi',
      note: (
        <>
          <p>
            Quy tắc: <b>chỉ một tầng</b> trong chuỗi được retry, thường là tầng ngay trên dịch vụ hay lỗi tạm thời (ở đây: payment-service, ngay
            trên Postgres). Các tầng khác thất bại nhanh và báo lỗi lên. Hệ số nhân từ 4 × 4 × 4 = 64 thành 3.
          </p>
          <p>
            Tầng dưới có thể báo cho tầng trên "đừng retry nữa": gRPC dùng metadata <code>grpc-retry-pushback-ms</code>, HTTP dùng mã lỗi riêng
            hoặc header. Chỉ retry lỗi <b>tạm thời</b> (timeout kết nối, serialization failure, 503 có Retry-After); lỗi 4xx thì không bao giờ.
          </p>
        </>
      ),
      code: 'client:@attempt,@giveup',
      log: log.app('order-service: max_retries=0; payment-service: max_attempts=3'),
    },
    (s) => {
      s.now = END;
      s.head = endHead;
      s.phase = { text: 'Phòng ngừa', tone: 'ok' };
      s.panel = 'defense';
      s.hl = 0;
    },
  );

  r.step(
    {
      title: 'Phòng 2: exponential backoff + jitter, và giới hạn của nó',
      note: (
        <>
          <p>
            Chờ ngẫu nhiên trong [0, 100 ms · 2<sup>n−1</sup>) trước lần thử thứ n (full jitter). Jitter rải các lần thử ra, tránh cả nghìn client
            cùng retry đúng một mili giây. Chi tiết ở bài <a href="#/lesson/retry-backoff">Retry &amp; backoff</a>.
          </p>
          <p>
            Nhưng chú ý điều nhiều người bỏ qua: hệ thống này là <b>hệ mở</b>: người dùng mới đến đều đặn bất kể hệ thống ra sao. Backoff chỉ{' '}
            <b>dời</b> các lần thử về sau, không làm <b>tổng</b> số lần thử mỗi request ít đi. Ở trạng thái 100% lỗi, 3 lần thử vẫn là 3 lần
            tải. Backoff giúp hệ <i>đóng</i> (số client cố định) nhiều hơn hệ mở.
          </p>
        </>
      ),
      code: 'client:@backoff',
      log: log.app('retry in rand(0, 100ms·2^(n-1)) → spreads load, same total attempts'),
    },
    (s) => {
      s.hl = 1;
    },
  );

  r.step(
    {
      title: 'Phòng 3: retry budget, trần cho tổng số retry',
      note: (
        <>
          <p>
            Token bucket cho retry: mỗi request thành công hay thất bại đều nạp <b>0,1 token</b>, mỗi retry tiêu <b>1 token</b>. Bình thường gần
            như không ai retry nên token luôn đầy. Khi 100% thất bại, token chỉ đủ cho retry bằng 10% số request: tải tối đa 1,1 lần, dưới phần
            dư 1,5 lần của DB. Đường "tải theo <i>p</i>" không bao giờ cắt đường sức chứa, nên <b>không có</b> trạng thái kẹt.
          </p>
          <p>
            Envoy có sẵn <code>retry_budget</code> trong circuit_breakers; gRPC có <code>retryThrottling</code> (maxTokens, tokenRatio); Finagle,
            Linkerd dùng retry budget mặc định. Thêm một sàn nhỏ (vd 10 retry/giây) để dịch vụ ít traffic vẫn retry được.
          </p>
        </>
      ),
      code: 'client:@budget,@deposit',
      log: log.app('retry_budget: deposit 0.1/request, withdraw 1/retry, cap = 10% + 10/s'),
    },
    (s) => {
      s.hl = 2;
    },
  );

  r.step(
    {
      title: 'Phòng 4: deadline propagation, đừng làm việc cho người đã đi',
      note: (
        <>
          <p>
            Gateway đặt deadline 3 s, gửi xuống bằng header "còn bao nhiêu ms". Mỗi tầng: (1) tới nơi đã quá hạn thì trả lỗi ngay, không chạy; (2)
            tạo context có hạn đúng phần còn lại; (3) mọi lời gọi DB/HTTP dùng context đó. Hết hạn giữa chừng thì việc chờ pool bị huỷ, truy vấn
            đang chạy được huỷ (pgJDBC, Npgsql gửi cancel request cho Postgres; với pgx/sqlx thêm <code>statement_timeout</code> phía DB).
          </p>
          <p>
            Lưu ý Postgres không tự biết client đã ngắt khi đang chạy truy vấn; từ PostgreSQL 14 có <code>client_connection_check_interval</code>{' '}
            để phát hiện socket đã đóng. Gửi deadline <b>tương đối</b> (ms còn lại), không gửi giờ tuyệt đối, để không phụ thuộc đồng hồ giữa các
            máy.
          </p>
        </>
      ),
      code: 'guard:@propagate,@expired',
      log: log.app('X-Timeout-Ms: 2840 → ctx deadline; expired on arrival → 504 without work'),
    },
    (s) => {
      s.hl = 3;
    },
  );

  r.step(
    {
      title: 'Phòng 5: load shedding sớm, ưu tiên request quan trọng',
      note: (
        <>
          <p>
            Giới hạn số request đang xử lý (in-flight). Theo Little's law, 1.500 req/s × 0,13 s ≈ 200: vượt mức này chỉ có nghĩa là xếp hàng dài
            thêm. Request vượt ngưỡng bị từ chối trong ~1 ms với <code>503 + Retry-After</code>, rẻ hơn rất nhiều so với để nó chờ 20 s rồi
            timeout. Chừa 20% chỗ cuối cho checkout: lúc quá tải, người đang trả tiền vẫn đi qua.
          </p>
          <p>
            Ngưỡng cố định khó chọn. <b>Adaptive concurrency limit</b> tự tìm ngưỡng: đo độ trễ tối thiểu, tăng giới hạn khi độ trễ ổn, giảm khi
            độ trễ tăng (thuật toán gradient/AIMD: Netflix concurrency-limits, filter <code>adaptive_concurrency</code> của Envoy).
          </p>
        </>
      ),
      code: 'guard:@limit,@shed,@priority',
      log: log.app('pay: inflight=200/200 → 503 in 1ms (checkout reserve 40)'),
    },
    (s) => {
      s.hl = 4;
    },
  );

  r.step(
    {
      title: 'Phòng 6: circuit breaker và client-side throttling',
      note: (
        <>
          <p>
            Khi tỉ lệ lỗi tới một dịch vụ vượt ngưỡng, <a href="#/lesson/circuit-breaker">circuit breaker</a> mở và trả lỗi ngay mà không gửi
            đi, chỉ thả vài request thăm dò. Nó cắt đúng vòng phản hồi "lỗi → gửi thêm". Biến thể hay hơn cho tình huống này là{' '}
            <b>adaptive throttling</b> phía client (sách SRE của Google; filter <code>admission_control</code> của Envoy): tự từ chối một phần
            request theo tỉ lệ thành công gần đây, thay vì bật/tắt cứng.
          </p>
          <p>
            Ở tầng nhận việc bất đồng bộ, <a href="#/lesson/backpressure">backpressure</a> và{' '}
            <a href="#/lesson/load-leveling">queue-based load leveling</a> giải bài toán tương tự: hàng đợi phải có trần và có chính sách khi đầy.
          </p>
        </>
      ),
      code: CF('circuit_breakers', 'retry_budget'),
      log: log.app('breaker order→payment: OPEN (err 78% > 50%), probe 1 req/5s'),
    },
    (s) => {
      s.hl = 5;
    },
  );

  r.step(
    {
      title: 'Phòng 7: gỡ ngòi nổ, migration với lock_timeout',
      note: (
        <>
          <p>
            Ngòi nổ vẫn nên được gỡ: mọi migration chạy với <code>SET lock_timeout = '2s'</code>. Không lấy được khoá trong 2 s thì ALTER tự bỏ,
            hàng đợi khoá được giải phóng, script thử lại sau vài giây. Thêm <code>statement_timeout</code> cho role của app và{' '}
            <code>idle_in_transaction_session_timeout</code> để không có transaction "treo" giữ khoá hàng chục phút.
          </p>
          <p>
            Nhưng đừng nhầm thứ tự ưu tiên: ngòi nổ thì luôn có cái mới (GC pause, mạng chập chờn, deploy, failover). Thứ biến 30 giây chậm thành 2
            giờ sập là <b>cơ chế khuếch đại</b>. Sửa cơ chế khuếch đại trước.
          </p>
        </>
      ),
      code: CF('migration:'),
      log: log.os("SET lock_timeout='2s'; ALTER TABLE orders ADD COLUMN note text; -- ERROR: canceling statement due to lock timeout → retry later"),
    },
    (s) => {
      s.hl = 6;
    },
  );

  r.step(
    {
      title: `So sánh 3 chính sách khi DB chậm ${slow} s${deadline ? ' (có deadline)' : ''}`,
      note: (
        <>
          <p>
            Cùng một ngòi nổ, cùng phần cứng, chỉ khác cách retry. Bảng bên phải chạy cả ba chính sách với đợt chậm {slow} s và deadline propagation{' '}
            {deadline ? 'bật' : 'tắt'}. Cột "tải DB đỉnh" cho thấy hệ số nhân; cột "lỗi tới" cho thấy hệ thống có tự về được không.
          </p>
          <p>
            Để ý: ngay cả chính sách tốt nhất cũng không cứu được những request trong lúc khoá đang giữ: DB chỉ làm được 75 việc/giây. Mục tiêu
            không phải "không lỗi" mà là <b>lỗi nhanh, lỗi có chọn lọc, và hết lỗi ngay khi nguyên nhân hết</b>.
          </p>
        </>
      ),
      log: log.app('game day: replay 10:00 incident with 3 retry policies'),
    },
    (s) => {
      s.panel = 'compare';
      s.hl = ['naive', 'single', 'budget'].indexOf(policy);
      s.head = 'So sánh chính sách';
    },
  );

  r.step(
    {
      title: 'Postmortem: ngòi nổ khác, cơ chế duy trì khác',
      note: (
        <>
          <p>
            Postmortem (không đổ lỗi) của sự cố gốc, với cấu hình "mỗi tầng retry 3 lần", cần tách hai thứ: <b>ngòi nổ</b> (migration giữ khoá {slow} s) và <b>cơ chế duy trì</b> (retry nhân tải,
            timeout ngược, không bỏ việc quá hạn, người dùng bấm lại). Sự cố metastable gần như luôn có ngòi nổ "vô hại" và cơ chế duy trì nằm sẵn
            trong hệ thống từ lâu.
          </p>
          <p>
            Hành động khắc phục phải đo được và có người chịu trách nhiệm. Quan trọng nhất là một buổi <b>game day</b>: cố tình khoá bảng 30 s
            trên staging có tải thật, chứng minh hệ thống tự về trong &lt; 1 phút. Xem thêm <a href="#/lesson/slo-alerting">SLO &amp; cảnh báo</a>.
          </p>
        </>
      ),
      log: log.app('postmortem INC-1000: trigger=lock 30s; sustaining=retry amplification ×64'),
    },
    (s) => {
      s.panel = 'postmortem';
      s.hl = -1;
      s.head = 'Postmortem';
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            {sim.stuck
              ? `Với "${POLICY_NAME[policy]}", ${slow} giây DB chậm thành ${Math.round(((sim.recT ?? END) - T0) / 60)} phút sự cố và ${big(sim.failed)} request lỗi.`
              : `Với "${POLICY_NAME[policy]}", ${slow} giây DB chậm chỉ gây ${Math.round(((sim.recT ?? T0) - T0))} giây lỗi.`}{' '}
            Ghi nhớ: (1) retry nhân lên qua từng tầng; (2) timeout phải giảm dần từ ngoài vào, tốt nhất là truyền deadline; (3) hệ thống có thể có
            hai trạng thái ổn định, và trạng thái xấu tự duy trì sau khi ngòi nổ đã tắt; (4) thoát ra bằng cách đưa tải xuống dưới sức chứa rồi
            mở lại từng nấc; (5) phòng bằng retry budget + load shedding + deadline.
          </p>
          <p>
            Thử trong Inputs: chính sách "mỗi tầng retry 3 lần" với DB chậm <b>5 s</b> (ngòi nhỏ vẫn kẹt); "retry 1 tầng" với 5 s và 30 s (có ngưỡng
            tới hạn); bật <b>deadline propagation</b> cho từng chính sách; và "retry budget" với 120 s.
          </p>
        </>
      ),
      log: log.ok(sim.stuck ? `kẹt ${Math.round(((sim.recT ?? END) - T0) / 60)} phút` : `tự hồi phục sau ${Math.round((sim.recT ?? T0) - T0)} s`),
    },
    (s) => {
      s.panel = 'defense';
      s.hl = -1;
      s.head = 'Tổng kết';
      s.verdict = sim.stuck ? { text: `kẹt ${Math.round(((sim.recT ?? END) - T0) / 60)} phút`, tone: 'danger' } : { text: 'tự hồi phục', tone: 'ok' };
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CH = { x: 20, y: 152, w: 560, h: 240 };
const PX0 = 62;
const PX1 = 568;
const SPLIT_X = PX0 + (PX1 - PX0) * 0.56;
const R0 = 184; // vùng biểu đồ tải
const R1 = 272;
const W0 = 298; // vùng biểu đồ chờ/lỗi
const W1 = 356;
const tx = (t: number) =>
  t <= SPLIT ? PX0 + ((t - START) / (SPLIT - START)) * (SPLIT_X - PX0) : SPLIT_X + ((t - SPLIT) / (END - SPLIT)) * (PX1 - SPLIT_X);
const LMIN = 1;
const LMAX = Math.log10(200000);
const ly = (v: number) => R1 - ((Math.log10(clamp(v, 10, 200000)) - LMIN) / (LMAX - LMIN)) * (R1 - R0);
const wy = (L: number) => W1 - (clamp(L, 0, 30) / 30) * (W1 - W0);
const ey = (e: number) => W1 - clamp(e, 0, 1) * (W1 - W0);

function Charts({ sim, now }: { sim: Sim; now: number }) {
  const vis = sim.pts.filter((p) => p.t <= now);
  const cur = interp(sim.pts, now);
  if (vis.length === 0 || vis[vis.length - 1].t < now) vis.push(cur);
  const line = (f: (p: Sample) => number) => vis.map((p) => `${tx(p.t).toFixed(1)},${f(p).toFixed(1)}`).join(' ');
  const area = `${tx(vis[0].t).toFixed(1)},${W1} ${line((p) => wy(p.L))} ${tx(now).toFixed(1)},${W1}`;
  const marks = sim.marks.filter((m) => m.t <= now);
  return (
    <g>
      <Box x={CH.x} y={CH.y} w={CH.w} h={CH.h} tone="net" />
      {/* chú thích */}
      {[
        { x: 32, text: 'tải người dùng', tone: 'app' as Tone },
        { x: 150, text: 'tải gửi xuống DB', tone: 'danger' as Tone },
        { x: 282, text: 'goodput', tone: 'ok' as Tone },
        { x: 360, text: 'sức chứa DB', tone: 'kernel' as Tone, dash: true },
      ].map((l) => (
        <g key={l.text}>
          <line x1={l.x} x2={l.x + 16} y1={169} y2={169} className={`tone-${l.tone}`} style={{ stroke: 'var(--tone)', strokeWidth: 2.4, strokeDasharray: l.dash ? '4 3' : undefined }} />
          <Label x={l.x + 21} y={173} size={12} tone="muted">
            {l.text}
          </Label>
        </g>
      ))}
      <Label x={566} y={173} size={11} anchor="end" tone="muted">
        req/s, thang log
      </Label>
      {[100, 1000, 10000, 100000].map((v) => (
        <g key={v}>
          <line x1={PX0} x2={PX1} y1={ly(v)} y2={ly(v)} style={{ stroke: 'var(--line-2)', strokeDasharray: '3 4', opacity: 0.8 }} />
          <Label x={PX0 - 5} y={ly(v) + 4} size={11} anchor="end" tone="muted">
            {v >= 1000 ? `${v / 1000}k` : String(v)}
          </Label>
        </g>
      ))}
      <polyline points={line((p) => ly(Math.max(p.mu, 10)))} className="tone-kernel" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 1.8, strokeDasharray: '5 4' }} />
      <polyline points={line((p) => ly(p.lam))} className="tone-app" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2 }} />
      <polyline points={line((p) => ly(p.arr))} className="tone-danger" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.4 }} />
      <polyline points={line((p) => ly(p.good))} className="tone-ok" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.4 }} />

      {/* biểu đồ chờ + lỗi */}
      <line x1={PX0} x2={PX1} y1={W0} y2={W0} style={{ stroke: 'var(--line-2)', strokeDasharray: '3 4' }} />
      <line x1={PX0} x2={PX1} y1={W1} y2={W1} style={{ stroke: 'var(--line-2)' }} />
      <Label x={PX0 - 5} y={W0 + 4} size={11} anchor="end" tone="kernel">
        30 s
      </Label>
      <Label x={PX0 - 5} y={W1} size={11} anchor="end" tone="muted">
        0
      </Label>
      <polygon points={area} className="tone-kernel" style={{ fill: 'var(--tone)', opacity: 0.22 }} />
      <polyline points={line((p) => ey(p.err))} className="tone-danger" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 1.8, opacity: 0.9 }} />
      <Label x={PX0 + 4} y={W0 - 5} size={11} tone="kernel">
        ▮ chờ ở đầu hàng đợi (0–30 s)
      </Label>
      <Label x={PX1} y={W0 - 5} size={11} anchor="end" tone="danger">
        — lỗi người dùng (0–100%)
      </Label>

      {/* mốc sự kiện */}
      {marks.map((m, i) => (
        <g key={`${m.t}-${m.text}`}>
          <line x1={tx(m.t)} x2={tx(m.t)} y1={R0 - 2} y2={W1} className={`tone-${m.tone}`} style={{ stroke: 'var(--tone)', strokeDasharray: '2 3', opacity: 0.75 }} />
          <Label x={tx(m.t)} y={R0 + 10 + (i % 2) * 12} size={11} anchor="middle" tone={m.tone}>
            {m.text}
          </Label>
        </g>
      ))}
      {/* trục thời gian */}
      <line x1={SPLIT_X} x2={SPLIT_X} y1={R0 - 4} y2={W1 + 4} style={{ stroke: 'var(--muted)', strokeWidth: 1, strokeDasharray: '1 3' }} />
      {[
        [T0, '10:00'],
        [T0 + 60, '10:01'],
        [T0 + 120, '10:02'],
        [T0 + 1800, '10:30'],
        [T0 + 3600, '11:00'],
        [T0 + 5400, '11:30'],
        [T0 + 7200, '12:00'],
      ].map(([t, txt]) => (
        <Label key={txt} x={tx(t as number)} y={W1 + 15} size={11} anchor="middle" tone="muted">
          {txt as string}
        </Label>
      ))}
      <Label x={SPLIT_X} y={W1 + 28} size={11} anchor="middle" tone="muted">
        ⇤ nén ⇥
      </Label>
      <line x1={tx(now)} x2={tx(now)} y1={R0 - 4} y2={W1} className="tone-app" style={{ stroke: 'var(--tone)', strokeWidth: 1.5 }} />
      <circle cx={tx(now)} cy={ly(cur.arr)} r={3.5} className="tone-danger" style={{ fill: 'var(--tone)' }} />
      <circle cx={tx(now)} cy={ly(cur.good)} r={3.5} className="tone-ok" style={{ fill: 'var(--tone)' }} />
    </g>
  );
}

function Strip({ cur, policy, deadline }: { cur: Sample; policy: Policy; deadline: boolean }) {
  const r1 = cur.lam * cur.g1;
  const r2 = r1 * cur.g2;
  const r3 = r2 * cur.g3;
  const hot = (v: number, base: number) => (v > base * 1.3 ? 'danger' : 'muted');
  const cfg =
    policy === 'naive'
      ? ['timeout 3s · retry 3', 'timeout 5s · retry 3', 'timeout 10s · retry 3']
      : policy === 'single'
        ? ['timeout 3s · retry 0', 'timeout 5s · retry 0', 'timeout 10s · retry 2']
        : ['3s · budget 10%', 'retry 0', 'shed > 200 in-flight'];
  const dl = deadline ? ['deadline 3s', 'còn ≤ 2,9s', 'còn ≤ 2,8s'] : ['', '', ''];
  const tiers: { x: number; w: number; title: string; rate: number; cfg: string; tone: Tone; base: number; dl: string }[] = [
    { x: 175, w: 160, title: 'Gateway', rate: cur.lam, cfg: cfg[0], tone: 'net', base: cur.lam, dl: dl[0] },
    { x: 370, w: 160, title: 'order-svc', rate: r1, cfg: cfg[1], tone: 'app', base: cur.lam, dl: dl[1] },
    { x: 565, w: 160, title: 'payment-svc', rate: r2, cfg: cfg[2], tone: 'app', base: cur.lam, dl: dl[2] },
  ];
  const qf = clamp(cur.Q / QMAX, 0, 1);
  const busy = cur.mu > 0 ? clamp(cur.served / Math.max(cur.mu, 1), 0, 1) : 0;
  return (
    <g>
      <Box x={20} y={48} w={120} h={96} title="Người dùng" sub="app, web" tone="app">
        <text x={12} y={66} className="mono" fontSize={13} fontWeight={700} style={{ fill: 'var(--text)' }}>
          {fmt(cur.lam)}/s
        </text>
        <text x={12} y={84} fontSize={12} style={{ fill: 'var(--muted)' }}>
          {cur.gate < 1 ? `mở ${Math.round(cur.gate * 100)}%` : cur.lam > LAM * 1.05 ? 'có người bấm lại' : 'bình thường'}
        </text>
      </Box>
      {tiers.map((t) => (
        <Box key={t.title} x={t.x} y={48} w={t.w} h={96} title={t.title} sub={t.dl || undefined} tone={t.tone}>
          <text x={12} y={64} fontSize={13} style={{ fill: 'var(--muted)' }}>
            nhận
          </text>
          <text x={48} y={64} className="mono" fontSize={13} fontWeight={700} style={{ fill: `var(--c-${hot(t.rate, t.base)})` }}>
            {fmt(t.rate)}/s
          </text>
          <text x={12} y={84} className="mono" fontSize={11} style={{ fill: 'var(--muted)' }}>
            {t.cfg}
          </text>
        </Box>
      ))}
      <Box x={760} y={48} w={180} h={96} title="Postgres" sub={`${fmt(cur.mu)} truy vấn/s tối đa`} tone={cur.mu < MU ? 'danger' : 'kernel'}>
        <text x={12} y={64} fontSize={13} style={{ fill: 'var(--muted)' }}>
          nhận
        </text>
        <text x={48} y={64} className="mono" fontSize={13} fontWeight={700} style={{ fill: `var(--c-${r3 > cur.mu * 1.05 ? 'danger' : 'ok'})` }}>
          {fmt(r3)}/s
        </text>
        <rect x={12} y={69} width={110} height={10} rx={3} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
        <rect x={12} y={69} width={110 * qf} height={10} rx={3} className="tone-danger" style={{ fill: 'var(--tone)', opacity: 0.7 }} />
        <text x={128} y={78} className="mono" fontSize={10} style={{ fill: 'var(--muted)' }}>
          chờ
        </text>
        <text x={12} y={91} className="mono" fontSize={10} style={{ fill: 'var(--muted)' }}>
          bận {pct(busy)} · chờ {fmt(cur.Q)}
        </text>
      </Box>
      {[
        [140, 175],
        [335, 370],
        [530, 565],
        [725, 760],
      ].map(([a, b], i) => (
        <Wire key={i} from={[a + 1, 96]} to={[b - 1, 96]} arrow="end" tone={[cur.g1, cur.g2, cur.g3][i - 1] > 1.3 ? 'danger' : 'muted'} />
      ))}
    </g>
  );
}

const PANEL = { x: 592, y: 152, w: 348, h: 240 };

function Tbl({ title, tone, head, rows, hl = -1, foot, widths }: { title: string; tone: Tone; head: string[]; rows: ReactNode[][]; hl?: number; foot?: ReactNode; widths?: number[] }) {
  return (
    <Html x={PANEL.x} y={PANEL.y} w={PANEL.w} h={PANEL.h}>
      <div className={`minitable tone-${tone}`} style={{ height: '100%' }}>
        <div className="minitable-title">{title}</div>
        <table style={{ tableLayout: 'fixed' }}>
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
                <th key={i} style={{ whiteSpace: 'nowrap' }}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i} className={i === hl ? 'is-hl' : undefined}>
                {row.map((c, j) => (
                  <td key={j} style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {foot && <div style={{ padding: '4px 10px', fontSize: 13, lineHeight: 1.35 }}>{foot}</div>}
      </div>
    </Html>
  );
}

const red = (t: string) => <span style={{ color: 'var(--c-danger)', fontWeight: 700 }}>{t}</span>;
const okc = (t: string) => <span style={{ color: 'var(--c-ok)', fontWeight: 700 }}>{t}</span>;

function ConfigPanel({ policy, deadline }: { policy: Policy; deadline: boolean }) {
  const rows: ReactNode[][] =
    policy === 'naive'
      ? [
          ['gateway', '3 s/lần', red('3'), '5xx, reset'],
          ['order-svc', red('5 s'), red('3'), 'timeout, 5xx'],
          ['payment-svc', red('10 s'), red('3'), 'timeout, pool đầy'],
          ['Postgres', 'không giới hạn', '-', '-'],
        ]
      : policy === 'single'
        ? [
            ['gateway', '3 s', '0', '-'],
            ['order-svc', '5 s', '0', '-'],
            ['payment-svc', '10 s', '2 + jitter', 'timeout, pool đầy'],
            ['Postgres', 'không giới hạn', '-', '-'],
          ]
        : [
            ['gateway', '3 s', 'budget 10%', 'chưa xử lý'],
            ['order-svc', 'còn lại', '0', '-'],
            ['payment-svc', 'còn lại', 'budget', 'shed > 200'],
            ['Postgres', 'statement_timeout', '-', '-'],
          ];
  return (
    <Tbl
      title="Timeout và retry từng tầng"
      tone={policy === 'naive' ? 'danger' : 'ok'}
      head={['Tầng', 'Timeout', 'Retry', 'Retry khi']}
      widths={[92, 96, 72, 0]}
      rows={rows}
      foot={
        deadline ? (
          <>Deadline propagation: tầng dưới dùng <b>phần còn lại</b> của 3 s, không dùng timeout riêng.</>
        ) : policy === 'naive' ? (
          <>{red('Timeout ngược')}: tầng trên bỏ sau 3 s, tầng dưới chờ tới 10 s.</>
        ) : (
          <>Không có deadline: tầng dưới không biết tầng trên đã bỏ.</>
        )
      }
    />
  );
}

function TreePanel({ policy, deadline }: { policy: Policy; deadline: boolean }) {
  const levels =
    policy === 'naive' ? (deadline ? [1, 4, 4, 4] : [1, 4, 16, 64]) : policy === 'single' ? [1, 1, 1, 3] : [1, 1, 1, 1];
  const names = ['gateway', 'order-svc', 'payment-svc', 'Postgres'];
  return (
    <g>
      <Box x={PANEL.x} y={PANEL.y} w={PANEL.w} h={PANEL.h} title="1 cú bấm → bao nhiêu lần thử?" tone={levels[3] > 4 ? 'danger' : 'ok'} />
      {levels.map((n, i) => {
        const y = PANEL.y + 50 + i * 46;
        const cols = Math.min(n, 32);
        const rows = Math.ceil(n / 32);
        const step = 6;
        return (
          <g key={i}>
            <Label x={PANEL.x + 12} y={y + 12} size={13} tone="muted">
              {names[i]}
            </Label>
            {Array.from({ length: n }).map((_, k) => (
              <circle
                key={k}
                cx={PANEL.x + 100 + (k % cols) * step}
                cy={y + 7 + Math.floor(k / cols) * step}
                r={2.6}
                className={`tone-${i === 0 ? 'app' : n > 4 ? 'danger' : n > 1 ? 'kernel' : 'ok'}`}
                style={{ fill: 'var(--tone)' }}
              />
            ))}
            <Label x={PANEL.x + 336} y={y + 12 + (rows > 1 ? 3 : 0)} size={15} weight={700} anchor="end" tone={n > 4 ? 'danger' : n > 1.5 ? 'kernel' : 'ok'} mono>
              {i === 3 && policy === 'budget' ? '≤1,1' : `×${n}`}
            </Label>
          </g>
        );
      })}
    </g>
  );
}

function LockPanel({ cur, now, slow }: { cur: Sample; now: number; slow: number }) {
  const locked = now >= T0 && now < T0 + slow;
  const waitT = locked ? Math.round(now - T0) : slow;
  return (
    <Tbl
      title="pg_locks trên bảng orders"
      tone={locked ? 'danger' : 'ok'}
      head={['pid', 'ai', 'khoá', 'trạng thái']}
      widths={[46, 110, 86, 0]}
      rows={[
        ['4411', 'job báo cáo (tx dài)', 'AccessShare', locked ? 'đang giữ' : okc('đã commit')],
        ['5120', 'ALTER TABLE', 'AccessExcl', locked ? red(`chờ ${waitT} s`) : okc('xong, nhả')],
        ['…', `${fmt(locked ? Math.min(cur.Q, 900) : 0)} truy vấn app`, 'AccessShare', locked ? red('chờ sau ALTER') : 'chạy'],
        ['', 'chờ trong pool', '-', locked || cur.Q > 1 ? red(`${fmt(Math.max(0, cur.Q - (locked ? 900 : 0)))} việc`) : '0'],
      ]}
      hl={locked ? 1 : -1}
      foot={
        locked ? (
          <>Hàng chờ khoá là FIFO: SELECT mới phải đứng <b>sau</b> ALTER, dù không xung đột với job báo cáo.</>
        ) : (
          <>Khoá đã nhả, nhưng {fmt(cur.Q)} việc vẫn đang chờ: việc ở đầu hàng đã chờ {secText(cur.L)}.</>
        )
      }
    />
  );
}

function OrphanPanel({ policy, deadline }: { policy: Policy; deadline: boolean }) {
  // các đoạn [bắt đầu, kết thúc] (giây) của từng tầng cho MỘT request
  type Seg = [number, number];
  let rows: { name: string; segs: Seg[] }[];
  if (policy === 'budget') {
    rows = [
      { name: 'gateway', segs: [[0, 0.2]] },
      { name: 'order-svc', segs: [[0, 0.15]] },
      { name: 'payment-svc', segs: [[0, 0.1]] },
      { name: 'Postgres', segs: [] },
    ];
  } else if (deadline) {
    rows = [
      { name: 'gateway', segs: policy === 'naive' ? [[0, 3], [3, 6], [6, 9]] : [[0, 3]] },
      { name: 'order-svc', segs: [[0, 2.9]] },
      { name: 'payment-svc', segs: [[0, 2.8]] },
      { name: 'Postgres', segs: [] },
    ];
  } else if (policy === 'naive') {
    rows = [
      { name: 'gateway', segs: [[0, 3], [3, 6], [6, 9], [9, 10]] },
      { name: 'order-svc', segs: [[0, 5], [5, 10], [10, 15], [15, 20]] },
      { name: 'payment-svc', segs: [[0, 10], [10, 20]] },
      { name: 'Postgres', segs: [[19, 20]] },
    ];
  } else {
    rows = [
      { name: 'gateway', segs: [[0, 3]] },
      { name: 'order-svc', segs: [[0, 5]] },
      { name: 'payment-svc', segs: [[0, 10], [10.2, 20]] },
      { name: 'Postgres', segs: [[19, 20]] },
    ];
  }
  const X0 = PANEL.x + 96;
  const X1 = PANEL.x + PANEL.w - 14;
  const sx = (t: number) => X0 + (t / 20) * (X1 - X0);
  const gaveUp = 3;
  return (
    <g>
      <Box x={PANEL.x} y={PANEL.y} w={PANEL.w} h={PANEL.h} title="Lần thử đầu của gateway, từng tầng" tone={deadline || policy === 'budget' ? 'ok' : 'danger'} />
      {rows.map((row, i) => {
        const y = PANEL.y + 52 + i * 34;
        return (
          <g key={row.name}>
            <Label x={PANEL.x + 12} y={y + 13} size={13} tone="muted">
              {row.name}
            </Label>
            <line x1={X0} x2={X1} y1={y + 9} y2={y + 9} style={{ stroke: 'var(--line-2)', strokeDasharray: '2 3' }} />
            {row.segs.map(([a, b], k) => {
              const orphanFrom = i === 0 ? b : Math.max(a, gaveUp);
              const okW = Math.max(0, sx(Math.min(b, orphanFrom)) - sx(a));
              const orW = Math.max(0, sx(b) - sx(Math.max(a, orphanFrom)));
              return (
                <g key={k}>
                  {okW > 0 && <rect x={sx(a)} y={y + 2} width={Math.max(2, okW - 1)} height={14} rx={3} className={i === 3 ? 'tone-kernel' : 'tone-app'} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />}
                  {orW > 0 && <rect x={sx(Math.max(a, orphanFrom))} y={y + 2} width={Math.max(2, orW - 1)} height={14} rx={3} className="tone-danger" style={{ fill: 'var(--tone)', opacity: 0.55 }} />}
                </g>
              );
            })}
            {row.name === 'Postgres' && row.segs.length === 0 && (
              <Label x={X0 + 4} y={y + 13} size={12} tone="ok">
                {policy === 'budget' ? 'bị từ chối trong 1 ms, không xếp hàng' : 'quá hạn → bỏ, không chạy'}
              </Label>
            )}
          </g>
        );
      })}
      <line x1={sx(gaveUp)} x2={sx(gaveUp)} y1={PANEL.y + 46} y2={PANEL.y + 190} className="tone-danger" style={{ stroke: 'var(--tone)', strokeDasharray: '3 3' }} />
      <Label x={sx(gaveUp) + 4} y={PANEL.y + 206} size={11} tone="danger">
        {policy === 'budget' ? 'bị từ chối gần như tức thì' : 'gateway bỏ lần thử này (3 s)'}
      </Label>
      {[0, 5, 10, 15, 20].map((t) => (
        <Label key={t} x={sx(t)} y={PANEL.y + 226} size={11} anchor="middle" tone="muted">
          {`${t}s`}
        </Label>
      ))}
      <rect x={PANEL.x + 12} y={PANEL.y + 216} width={12} height={10} rx={2} className="tone-danger" style={{ fill: 'var(--tone)', opacity: 0.55 }} />
      <Label x={PANEL.x + 28} y={PANEL.y + 226} size={11} tone="muted">
        mồ côi
      </Label>
    </g>
  );
}

function DashPanel({ cur }: { cur: Sample }) {
  const r1 = cur.lam * cur.g1;
  const r2 = r1 * cur.g2;
  const r3 = r2 * cur.g3;
  const retry = (a: number, b: number) => Math.max(0, b - a);
  return (
    <Tbl
      title={`Dashboard lúc ${hms(cur.t)}`}
      tone={cur.err > 0.05 ? 'danger' : 'ok'}
      head={['Chỉ số', 'Giá trị']}
      widths={[190, 0]}
      rows={[
        ['retry/s ở gateway', retry(cur.lam, r1) > 10 ? red(fmt(retry(cur.lam, r1))) : fmt(retry(cur.lam, r1))],
        ['retry/s ở order-svc', retry(r1, r2) > 10 ? red(fmt(retry(r1, r2))) : fmt(retry(r1, r2))],
        ['retry/s ở payment-svc', retry(r2, r3) > 10 ? red(fmt(retry(r2, r3))) : fmt(retry(r2, r3))],
        ['truy vấn DB / request', cur.lam > 0 ? (cur.arr / cur.lam > 1.5 ? red(`×${dec(cur.arr / cur.lam)}`) : `×${dec(cur.arr / cur.lam)}`) : '-'],
        ['thời gian chạy truy vấn', '~2 ms'],
        ['chờ ở đầu hàng đợi', cur.L > 3 ? red(secText(cur.L)) : secText(cur.L)],
      ]}
      foot={<>Thời gian chạy bình thường, thời gian <b>chờ</b> mới là vấn đề.</>}
    />
  );
}

function EquilPanel({ policy, deadline, sim }: { policy: Policy; deadline: boolean; sim: Sim }) {
  const X0 = PANEL.x + 50;
  const X1 = PANEL.x + PANEL.w - 16;
  const Y0 = PANEL.y + 44;
  const Y1 = PANEL.y + 200;
  const A = (p: number) => (policy === 'naive' ? (deadline ? G4(p) : G4(p) ** 3) : policy === 'single' ? (deadline ? 1 + 0.5 * p : 1 + p + p * p) : 1 + Math.min(0.1, p));
  const yv = (v: number) => Y1 - ((Math.log10(clamp(v, 500, 100000)) - Math.log10(500)) / (5 - Math.log10(500))) * (Y1 - Y0);
  const xs = (p: number) => X0 + p * (X1 - X0);
  const pts = Array.from({ length: 51 }, (_, i) => i / 50);
  const curve = pts.map((p) => `${xs(p).toFixed(1)},${yv(LAM * A(p)).toFixed(1)}`).join(' ');
  const crit = pts.find((p) => LAM * A(p) > MU);
  return (
    <g>
      <Box x={PANEL.x} y={PANEL.y} w={PANEL.w} h={PANEL.h} title="Tải lên DB theo tỉ lệ thất bại p" tone={crit !== undefined ? 'danger' : 'ok'} />
      {[1000, 10000, 100000].map((v) => (
        <g key={v}>
          <line x1={X0} x2={X1} y1={yv(v)} y2={yv(v)} style={{ stroke: 'var(--line-2)', strokeDasharray: '3 4' }} />
          <Label x={X0 - 5} y={yv(v) + 4} size={11} anchor="end" tone="muted">
            {`${v / 1000}k`}
          </Label>
        </g>
      ))}
      <line x1={X0} x2={X1} y1={yv(MU)} y2={yv(MU)} className="tone-kernel" style={{ stroke: 'var(--tone)', strokeWidth: 2, strokeDasharray: '5 4' }} />
      <Label x={X1} y={yv(MU) - 5} size={11} anchor="end" tone="kernel">
        sức chứa 1.500
      </Label>
      <polyline points={curve} className="tone-danger" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.4 }} />
      <circle cx={xs(0)} cy={yv(LAM)} r={5} className="tone-ok" style={{ fill: 'var(--tone)' }} />
      <Label x={xs(0) + 8} y={yv(LAM) + 16} size={12} tone="ok">
        tốt
      </Label>
      {crit !== undefined && (
        <>
          <line x1={xs(crit)} x2={xs(crit)} y1={Y0} y2={Y1} style={{ stroke: 'var(--muted)', strokeDasharray: '2 3' }} />
          <Label x={xs(crit) + 4} y={Y0 + 12} size={11} tone="muted">
            {`tới hạn p≈${Math.round(crit * 100)}%`}
          </Label>
          {!deadline && (
            <>
              <circle cx={xs(1)} cy={yv(LAM * A(1))} r={5} className="tone-danger" style={{ fill: 'var(--tone)' }} />
              <Label x={xs(1) - 10} y={yv(LAM * A(1)) - 8} size={12} anchor="end" tone="danger">
                kẹt
              </Label>
            </>
          )}
        </>
      )}
      {[0, 0.5, 1].map((p) => (
        <Label key={p} x={xs(p)} y={Y1 + 15} size={11} anchor="middle" tone="muted">
          {`${p * 100}%`}
        </Label>
      ))}
      <Label x={PANEL.x + 12} y={PANEL.y + 230} size={12} tone="muted">
        {crit !== undefined ? 'Hai trạng thái ổn định: qua điểm tới hạn là trượt.' : 'Đường tải luôn dưới sức chứa: một trạng thái.'}
      </Label>
    </g>
  );
}

function FeedPanel({ s }: { s: S }) {
  const vis = [...s.feed].sort((a, b) => a.t - b.t).slice(-8);
  return (
    <Html x={PANEL.x} y={PANEL.y} w={PANEL.w} h={PANEL.h}>
      <div className="minitable tone-app" style={{ height: '100%' }}>
        <div className="minitable-title"># inc-1000 · kênh sự cố</div>
        <div style={{ padding: '4px 10px' }}>
          {vis.map((f, i) => (
            <div key={i} style={{ display: 'flex', gap: 6, fontSize: 13, lineHeight: '23px', whiteSpace: 'nowrap', overflow: 'hidden' }}>
              <span style={{ fontFamily: 'var(--mono)', fontSize: 11.5, color: 'var(--muted)', flex: '0 0 54px' }}>{hms(f.t)}</span>
              <b style={{ flex: '0 0 auto', color: `var(--c-${f.tone === 'muted' ? 'app' : f.tone})` }}>{f.who}</b>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.text}</span>
            </div>
          ))}
        </div>
      </div>
    </Html>
  );
}

function RampPanel({ sim }: { sim: Sim }) {
  return (
    <Tbl
      title="Mở lại từng nấc (retry vẫn tắt)"
      tone="ok"
      head={['Giờ', 'Mở', 'Chờ', 'Lỗi', 'Quyết định']}
      widths={[70, 52, 66, 54, 0]}
      rows={sim.ramp.map((x, i) => [
        hm(x.t),
        `${x.pct}%`,
        secText(x.L),
        i === 0 ? '100%' : `${dec(x.err * 100)}%`,
        i === 0 ? 'đang xả' : x.L < 0.2 && x.err < 0.01 ? okc(i === sim.ramp.length - 1 ? 'ổn định' : 'lên nấc') : red('giữ nấc'),
      ])}
      hl={sim.ramp.length - 1}
      foot={<>Tiêu chí lên nấc viết sẵn trong runbook, không quyết bằng cảm giác lúc 12 giờ trưa.</>}
    />
  );
}

const DEFENSES: { name: string; has: (p: Policy, d: boolean) => boolean; what: string }[] = [
  { name: 'Retry ở 1 tầng', has: (p) => p !== 'naive', what: '×64 → ×3' },
  { name: 'Backoff + jitter', has: (p) => p !== 'naive', what: 'rải đều, không giảm tổng' },
  { name: 'Retry budget 10%', has: (p) => p === 'budget', what: 'tải ≤ ×1,1' },
  { name: 'Deadline propagation', has: (_p, d) => d, what: 'bỏ việc quá hạn' },
  { name: 'Load shedding + ưu tiên', has: (p) => p === 'budget', what: 'lỗi nhanh, giữ checkout' },
  { name: 'Breaker / throttling', has: () => false, what: 'ngắt vòng phản hồi' },
  { name: 'lock_timeout migration', has: () => false, what: 'gỡ ngòi nổ' },
];

function DefensePanel({ policy, deadline, hl }: { policy: Policy; deadline: boolean; hl: number }) {
  return (
    <Tbl
      title="Các lớp phòng thủ"
      tone="ok"
      head={['Biện pháp', 'Bài này', 'Tác dụng']}
      widths={[160, 58, 0]}
      rows={DEFENSES.map((d) => [d.name, d.has(policy, deadline) ? okc('có') : red('không'), d.what])}
      hl={hl}
    />
  );
}

function ComparePanel({ slow, deadline, policy }: { slow: number; deadline: boolean; policy: Policy }) {
  const ps: Policy[] = ['naive', 'single', 'budget'];
  return (
    <Tbl
      title={`Cùng ngòi nổ ${slow} s${deadline ? ', có deadline' : ''}`}
      tone="dns"
      head={['Chính sách', 'Tải DB đỉnh', 'Lỗi tới', 'Request lỗi']}
      widths={[100, 82, 66, 0]}
      rows={ps.map((p) => {
        const sm = getSim(p, slow, deadline);
        const until = sm.recT ? hm(sm.recT) : '-';
        return [
          p === 'naive' ? '3 tầng × 3' : p === 'single' ? '1 tầng' : 'budget+shed',
          sm.peakArr > MU * 2 ? red(fmt(sm.peakArr)) : fmt(sm.peakArr),
          sm.stuck ? red(until) : okc(sm.recT ? hms(sm.recT).slice(3) : '-'),
          sm.failed > 1e6 ? red(big(sm.failed)) : big(sm.failed),
        ];
      })}
      hl={ps.indexOf(policy)}
      foot={<>"Lỗi tới": lúc lỗi về dưới 2% (đỏ: phải có người can thiệp; xanh: phút:giây sau 10:00).</>}
    />
  );
}

function PostmortemPanel({ slow }: { slow: number }) {
  const rows: [string, string, Tone][] = [
    ['Ngòi nổ', `ALTER chờ khoá ${slow} s sau tx dài`, 'kernel'],
    ['Duy trì', 'retry 3 tầng (×64) + bấm lại', 'danger'],
    ['Duy trì', 'timeout ngược, không bỏ việc quá hạn', 'danger'],
    ['Phát hiện', 'thiếu chỉ số retry/s, truy vấn/request', 'net'],
    ['Sửa', 'retry 1 tầng + budget 10% + deadline', 'ok'],
    ['Sửa', 'shed theo in-flight, chừa chỗ checkout', 'ok'],
    ['Sửa', 'kill-switch retry + nút shed 100%', 'ok'],
    ['Kiểm', 'game day: khoá bảng 30 s mỗi quý', 'dns'],
  ];
  return (
    <Html x={PANEL.x} y={PANEL.y} w={PANEL.w} h={PANEL.h}>
      <div className="minitable tone-dns" style={{ height: '100%' }}>
        <div className="minitable-title">Postmortem INC-1000 · cấu hình cũ</div>
        <div style={{ padding: '3px 10px' }}>
          {rows.map(([k, v, tone], i) => (
            <div key={i} style={{ display: 'flex', gap: 8, fontSize: 13, lineHeight: '23px', whiteSpace: 'nowrap', overflow: 'hidden' }}>
              <b style={{ flex: '0 0 66px', color: `var(--c-${tone})` }}>{k}</b>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{v}</span>
            </div>
          ))}
        </div>
      </div>
    </Html>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const { policy, slow, deadline } = parse(inputs);
  const sim = getSim(policy, slow, deadline);
  const cur = interp(sim.pts, s.now);
  const tiles: { label: string; value: string; tone: Tone }[] = [
    { label: 'Giờ', value: hms(s.now), tone: 'app' },
    { label: 'Tải người dùng', value: `${fmt(cur.lam)}/s`, tone: cur.lam > LAM * 1.05 ? 'kernel' : 'muted' },
    { label: 'Tải gửi DB', value: `${fmt(cur.arr)}/s`, tone: cur.arr > MU ? 'danger' : 'ok' },
    { label: 'Goodput', value: `${fmt(cur.good)}/s`, tone: cur.good < 0.9 * cur.lam ? 'danger' : 'ok' },
    { label: 'Chờ đầu hàng', value: secText(cur.L), tone: cur.L > 3 ? 'danger' : cur.L > 0.5 ? 'kernel' : 'ok' },
    { label: 'Lỗi người dùng', value: `${dec(cur.err * 100, cur.err < 0.1 ? 1 : 0)}%`, tone: cur.err > 0.05 ? 'danger' : 'ok' },
  ];
  return (
    <Stage label="Retry storm và quá tải tự duy trì">
      <Label x={20} y={32} size={18} weight={700}>
        {s.head}
      </Label>
      <Pill x={940 - (s.phase.text.length * 6.7 + 14)} y={16} text={s.phase.text} tone={s.phase.tone} solid />
      <Strip cur={cur} policy={policy} deadline={deadline} />
      <Charts sim={sim} now={s.now} />
      {s.panel === 'config' && <ConfigPanel policy={policy} deadline={deadline} />}
      {s.panel === 'tree' && <TreePanel policy={policy} deadline={deadline} />}
      {s.panel === 'lock' && <LockPanel cur={cur} now={s.now} slow={slow} />}
      {s.panel === 'orphan' && <OrphanPanel policy={policy} deadline={deadline} />}
      {s.panel === 'dash' && <DashPanel cur={cur} />}
      {s.panel === 'equil' && <EquilPanel policy={policy} deadline={deadline} sim={sim} />}
      {s.panel === 'feed' && <FeedPanel s={s} />}
      {s.panel === 'ramp' && <RampPanel sim={sim} />}
      {s.panel === 'defense' && <DefensePanel policy={policy} deadline={deadline} hl={s.hl} />}
      {s.panel === 'compare' && <ComparePanel slow={slow} deadline={deadline} policy={policy} />}
      {s.panel === 'postmortem' && <PostmortemPanel slow={slow} />}
      {tiles.map((t, i) => (
        <Html key={i} x={20 + i * 154} y={402} w={148} h={56}>
          <div className={`minitable tone-${t.tone}`} style={{ height: '100%', padding: '2px 10px' }}>
            <div style={{ fontSize: 13, color: 'var(--muted)', whiteSpace: 'nowrap' }}>{t.label}</div>
            <div style={{ fontSize: 21, fontWeight: 700, color: t.tone === 'muted' ? 'var(--text)' : 'var(--tone)', whiteSpace: 'nowrap', lineHeight: 1.2 }}>{t.value}</div>
          </div>
        </Html>
      ))}
      <Label x={20} y={486} size={14} tone="muted">
        {s.caption}
      </Label>
      {s.verdict && <Pill x={940 - (s.verdict.text.length * 6.7 + 14)} y={498} text={s.verdict.text} tone={s.verdict.tone} solid />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần hiểu retry storm?</h2>
      <p>
        Hầu hết sự cố lớn không đến từ một thứ hỏng nặng mà từ một trục trặc nhỏ được hệ thống <b>khuếch đại</b>. Retry là cơ chế khuếch đại phổ
        biến nhất: mỗi đội thêm retry "cho chắc", không ai nhìn tổng. Khi dịch vụ phía dưới chậm vài giây, tải lên nó nhân lên hàng chục lần,
        đúng lúc nó yếu nhất. Bài <a href="#/lesson/retry-backoff">Retry &amp; backoff</a> dạy cách retry một lời gọi; bài này nhìn cả chuỗi và
        hiện tượng <b>metastable failure</b>: hệ thống kẹt trong quá tải dù nguyên nhân ban đầu đã hết.
      </p>

      <h2>Cách nó hoạt động</h2>
      <ul>
        <li>
          <b>Khuếch đại theo tầng</b>: n tầng, mỗi tầng tối đa k lần thử → k<sup>n</sup> lần gọi ở đáy. 3 tầng × 4 lần thử = 64.
        </li>
        <li>
          <b>Timeout ngược</b>: tầng trên bỏ cuộc trước tầng dưới, tầng dưới tiếp tục làm việc "mồ côi". Goodput về 0 trong khi CPU 100%.
        </li>
        <li>
          <b>Hàng đợi dài hơn deadline</b>: khi việc ở đầu hàng đã chờ lâu hơn timeout của người gọi, mọi việc được làm đều vô ích. Hàng đợi FIFO
          không trần là kẻ thù: nó biến quá tải ngắn thành độ trễ dài.
        </li>
        <li>
          <b>Hai trạng thái ổn định</b>: tải = λ × hệ số nhân(p). Ở p = 0 tải dưới sức chứa (tốt). Ở p ≈ 1 tải vượt sức chứa, và chính sự vượt đó
          giữ p ≈ 1 (xấu). Ngòi nổ đẩy hệ thống qua điểm tới hạn; cơ chế duy trì (retry, người dùng bấm lại, cache nguội…) giữ nó ở đó.
        </li>
      </ul>

      <h2>So sánh các biện pháp</h2>
      <table>
        <thead>
          <tr>
            <th>Biện pháp</th>
            <th>Chặn được gì</th>
            <th>Không chặn được</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Retry ở 1 tầng</td>
            <td>Nhân theo cấp số mũ qua các tầng</td>
            <td>Vẫn ×3 khi 100% lỗi</td>
          </tr>
          <tr>
            <td>Backoff + jitter</td>
            <td>Bão đồng bộ, đỉnh nhọn</td>
            <td>Tổng số lần thử trong hệ mở</td>
          </tr>
          <tr>
            <td>Retry budget</td>
            <td>Tải retry vượt x% tải thường</td>
            <td>Tải gốc vượt sức chứa (cần shedding)</td>
          </tr>
          <tr>
            <td>Deadline propagation</td>
            <td>Việc mồ côi, hàng đợi vô ích</td>
            <td>Số lần thử ở tầng có deadline riêng</td>
          </tr>
          <tr>
            <td>Load shedding / concurrency limit</td>
            <td>Hàng đợi dài, độ trễ phình</td>
            <td>Khách hàng vẫn thấy lỗi (nhưng nhanh)</td>
          </tr>
          <tr>
            <td>Circuit breaker / adaptive throttling</td>
            <td>Gửi tiếp vào dịch vụ đang chết</td>
            <td>Chọn ngưỡng sai → đóng mở liên tục</td>
          </tr>
        </tbody>
      </table>

      <h2>Khi đã kẹt: runbook</h2>
      <ol>
        <li>Nhận ra dấu hiệu: ngòi nổ đã hết, thời gian chạy truy vấn bình thường, nhưng tải/request tăng vọt và lỗi ~100%.</li>
        <li>Tắt retry bằng kill-switch (runtime flag) ở các tầng giữa.</li>
        <li>Shed mạnh ở cửa vào (503 + Retry-After) đủ lâu để hàng đợi rút về 0.</li>
        <li>Mở lại từng nấc 10/25/50/100%, chỉ lên nấc khi chờ ở hàng đợi và tỉ lệ lỗi đạt ngưỡng.</li>
        <li>Đừng: restart hàng loạt, nâng phần cứng, tăng kích thước hàng đợi, tăng timeout. Chúng không giảm tải do lỗi sinh ra.</li>
      </ol>

      <h2>Lỗi hay gặp &amp; hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Backoff là đủ"</b>: backoff dời lần thử chứ không bỏ bớt; trong hệ mở tổng tải ở trạng thái 100% lỗi vẫn bằng số lần thử.
        </li>
        <li>
          <b>"Thêm hàng đợi để hấp thụ đỉnh"</b>: hàng đợi dài hơn deadline chỉ làm mọi request đều trễ. Hàng đợi cần trần theo{' '}
          <i>thời gian chờ</i>, không theo số phần tử.
        </li>
        <li>
          <b>"Từ chối nhanh là an toàn"</b>: chỉ khi phía trên không retry ngay lỗi đó. 503 không có Retry-After + retry ở 3 tầng = bão.
        </li>
        <li>
          <b>"Thêm máy là xong"</b>: hệ số nhân 64 nuốt mọi lần nâng cấp. Đôi khi nâng cấp còn tệ hơn vì failover gây thêm lỗi.
        </li>
        <li>
          <b>Postgres tự dừng truy vấn khi client bỏ đi</b>: không. Nó chỉ biết khi cố gửi kết quả, trừ khi bật{' '}
          <code>client_connection_check_interval</code> (PG 14+) hoặc client gửi cancel request.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          Đo: retry/giây theo từng tầng (Envoy <code>upstream_rq_retry</code>, <code>upstream_rq_retry_overflow</code> khi budget chặn),
          tỉ lệ truy vấn DB/request, độ tuổi việc ở đầu hàng đợi, goodput (request thành công trong SLO) chứ không chỉ throughput.
        </li>
        <li>
          Postgres: <code>SELECT wait_event_type, count(*) FROM pg_stat_activity GROUP BY 1</code> để thấy Lock vs CPU;{' '}
          <code>pg_blocking_pids(pid)</code> để tìm ai chặn ai; <code>SET lock_timeout</code> cho migration.
        </li>
        <li>
          Thư viện: Envoy <code>retry_budget</code>, <code>adaptive_concurrency</code>, <code>admission_control</code>; gRPC service config{' '}
          <code>retryThrottling</code>; Resilience4j/Polly có retry + bulkhead + circuit breaker; Netflix <code>concurrency-limits</code>.
        </li>
        <li>
          Liên quan: <a href="#/lesson/circuit-breaker">Circuit breaker</a>, <a href="#/lesson/backpressure">Backpressure</a>,{' '}
          <a href="#/lesson/load-leveling">Load leveling</a>, <a href="#/lesson/tail-latency">Tail latency</a>,{' '}
          <a href="#/lesson/slo-alerting">SLO &amp; cảnh báo</a>, <a href="#/lesson/slow-api-incident">Điều tra API chậm</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'retry-storm',
  section: 'capstone',
  order: 936,
  level: 'Senior',
  title: 'Sự cố: retry storm và quá tải không tự hồi phục',
  short: 'Retry storm',
  summary:
    'Database chậm 30 giây mà hệ thống sập 2 tiếng: retry nhân tải qua từng tầng, hàng đợi đầy khiến mọi request đều timeout và hệ thống kẹt trong quá tải; thoát ra bằng retry budget, load shedding và nâng tải từ từ.',
  code: [
    { name: 'config', lang: 'yaml', source: CONFIG, caption: 'Cấu hình timeout/retry trước và sau sự cố, kèm runbook' },
    { name: 'client', lang: 'go', source: '', variants: CLIENT, caption: 'payment-service gọi Postgres: retry budget, backoff + jitter, deadline' },
    { name: 'guard', lang: 'go', source: '', variants: GUARD, caption: 'Middleware: nhận deadline, load shedding có ưu tiên' },
  ],
  inputs: [
    {
      key: 'policy',
      label: 'Chính sách retry',
      type: 'select',
      options: [
        { value: 'naive', label: 'Mỗi tầng retry 3 lần' },
        { value: 'single', label: 'Chỉ 1 tầng retry, backoff + jitter' },
        { value: 'budget', label: 'Retry budget 10% + load shedding' },
      ],
    },
    {
      key: 'slow',
      label: 'Postgres bị khoá trong',
      type: 'select',
      options: [
        { value: '5', label: '5 giây' },
        { value: '30', label: '30 giây' },
        { value: '120', label: '120 giây' },
      ],
    },
    { key: 'deadline', label: 'Deadline propagation', type: 'toggle', hint: 'Tầng dưới biết thời gian còn lại và bỏ việc quá hạn' },
  ],
  defaults: { policy: 'naive', slow: '30', deadline: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Tải người dùng / dịch vụ' },
    { tone: 'danger', label: 'Tải dồn xuống DB, lỗi, việc mồ côi' },
    { tone: 'ok', label: 'Goodput' },
    { tone: 'kernel', label: 'Sức chứa DB, hàng đợi' },
  ],
};

export default lesson;
