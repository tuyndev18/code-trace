import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Slots, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình hàng đợi ---------------- */

/** Thời gian xử lý một request: 12 ms cố định + phần ngẫu nhiên (mũ) trung bình 8 ms → TB 20 ms. */
const SVC_MIN = 0.012;
const SVC_EXP = 0.008;
/** Bậc tải khi tăng dần, tính theo phần năng lực. Với 8 worker: 100, 200, 300, 360, 390, 420 req/s. */
const FRACS = [0.25, 0.5, 0.75, 0.9, 0.975, 1.05];
const LEVEL_T = 30;
const TEST_T = 60;
const STALL: [number, number] = [20, 22];
const THINK = 0.08;
/** Biên trên các bucket của histogram (giây), giống bucket Prometheus trong code. */
const EDGES = [0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, Infinity];
const BUCKET_TXT = ['<25ms', '25–50', '50–100', '.1–.25s', '.25–.5s', '.5–1s', '1–2.5s', '>2.5s'];

interface Req {
  a: number; // lúc gửi
  e: number; // lúc nhận xong
  s: number; // thời gian CPU thật sự
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Làm việc s giây bắt đầu từ t; trong khoảng khựng (GC stop-the-world) mọi worker đứng im. */
function adv(t: number, s: number, stall: [number, number] | null) {
  if (!stall) return t + s;
  const [a, b] = stall;
  if (t >= a && t < b) t = b;
  if (t < a && t + s > a) return b + (t + s - a);
  return t + s;
}

function pickWorker(free: number[]) {
  let k = 0;
  for (let i = 1; i < free.length; i++) if (free[i] < free[k]) k = i;
  return k;
}

/** Open model: request đến theo tiến trình Poisson tốc độ lam, KHÔNG phụ thuộc response. FIFO, c worker. */
function simOpen(c: number, lam: number, T: number, stall: [number, number] | null, seed: number): Req[] {
  const r = rng(seed);
  const free = new Array<number>(c).fill(0);
  const out: Req[] = [];
  let t = 0;
  for (;;) {
    t += -Math.log(1 - r()) / lam;
    if (t >= T) break;
    const s = SVC_MIN - Math.log(1 - r()) * SVC_EXP;
    const k = pickWorker(free);
    const end = adv(Math.max(t, free[k]), s, stall);
    free[k] = end;
    out.push({ a: t, e: end, s });
  }
  return out;
}

/** Closed model: n VU, mỗi VU gửi → CHỜ response → nghỉ THINK → gửi tiếp. */
function simClosed(c: number, n: number, T: number, stall: [number, number] | null, seed: number): Req[] {
  const r = rng(seed);
  const free = new Array<number>(c).fill(0);
  const next = Array.from({ length: n }, () => r() * (THINK + 0.02));
  const out: Req[] = [];
  for (;;) {
    let v = 0;
    for (let i = 1; i < n; i++) if (next[i] < next[v]) v = i;
    const t = next[v];
    if (t >= T) break;
    const s = SVC_MIN - Math.log(1 - r()) * SVC_EXP;
    const k = pickWorker(free);
    const end = adv(Math.max(t, free[k]), s, stall);
    free[k] = end;
    out.push({ a: t, e: end, s });
    next[v] = end + THINK;
  }
  return out;
}

interface Sum {
  n: number;
  mean: number;
  p50: number;
  p90: number;
  p99: number;
  p999: number;
  max: number;
  counts: number[];
  /** Số request đồng thời trung bình theo thời gian (như gauge inflight). */
  L: number;
  /** Số request đang chờ trung bình. */
  Lq: number;
}

const pctOf = (sorted: number[], p: number) => sorted[Math.max(0, Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1))] ?? 0;

function summarize(reqs: Req[], T: number): Sum {
  const lat = reqs.map((q) => q.e - q.a).sort((x, y) => x - y);
  const n = lat.length || 1;
  const counts = new Array<number>(EDGES.length).fill(0);
  for (const x of lat) counts[EDGES.findIndex((b) => x <= b)]++;
  let area = 0;
  let work = 0;
  for (const q of reqs) {
    area += Math.max(0, Math.min(q.e, T) - q.a);
    work += q.s;
  }
  const L = area / T;
  return {
    n: lat.length,
    mean: lat.reduce((x, y) => x + y, 0) / n,
    p50: pctOf(lat, 0.5),
    p90: pctOf(lat, 0.9),
    p99: pctOf(lat, 0.99),
    p999: pctOf(lat, 0.999),
    max: lat[lat.length - 1] ?? 0,
    counts,
    L,
    Lq: Math.max(0, L - work / T),
  };
}

const inSystem = (reqs: Req[], t: number) => reqs.reduce((k, q) => k + (q.a <= t && t < q.e ? 1 : 0), 0);

function timeline(reqs: Req[]) {
  const sent = new Array<number>(TEST_T).fill(0);
  const lat = new Array<number>(TEST_T).fill(0);
  for (const q of reqs) {
    const i = Math.min(TEST_T - 1, Math.floor(q.a));
    sent[i]++;
    lat[i] = Math.max(lat[i], (q.e - q.a) * 1000);
  }
  return { sent, lat };
}

/* ---------------- Định dạng ---------------- */

const fmt = (sec: number) => (sec < 1 ? `${Math.round(sec * 1000)} ms` : `${sec.toFixed(2)} s`);
const pct = (x: number, d = 0) => `${(x * 100).toFixed(d)}%`;

/* ---------------- Code ---------------- */

const K6 = `// load-test.js · chạy: k6 run -e MODEL=ramp|open|closed -e RPS=300 load-test.js
import http from "k6/http";
import { sleep } from "k6";
const RPS = Number(__ENV.RPS || 300);

const ramp = {                          // (1) tìm điểm gãy: open model, tăng bậc
  executor: "ramping-arrival-rate",
  startRate: 100, timeUnit: "1s",
  preAllocatedVUs: 200, maxVUs: 2000,
  stages: [100, 200, 300, 360, 390, 420].flatMap((r) => [
    { target: r, duration: "5s" },      // lên bậc
    { target: r, duration: "30s" },     // giữ bậc; bậc đầu kiêm warm-up
  ]),
};
const open = {                          // (2a) open model: gửi theo lịch cố định
  executor: "constant-arrival-rate",
  rate: RPS, timeUnit: "1s", duration: "60s",
  preAllocatedVUs: 200, maxVUs: 2000,   // đủ VU để giữ lịch khi server khựng
};
const closed = {                        // (2b) closed model: N VU, chờ xong mới gửi tiếp
  executor: "constant-vus",
  vus: Math.round(RPS * 0.1),           // 30 VU × (20 ms + 80 ms) ≈ 300 req/s
  duration: "60s",
};
export const options = {
  scenarios: { load: { ramp, open, closed }[__ENV.MODEL || "ramp"] },
  summaryTrendStats: ["avg", "p(50)", "p(90)", "p(99)", "p(99.9)", "max"],
  thresholds: {
    http_req_duration: ["p(99)<250"],   // SLO thành tiêu chí đạt/trượt
    dropped_iterations: ["count==0"],   // open model: thiếu VU để gửi đúng lịch
  },
};
export default function () {
  http.get(\`\${__ENV.BASE_URL}/api/products/42\`, { timeout: "10s" });
  if (__ENV.MODEL === "closed") sleep(0.08); // think time Z = 80 ms
}
`;

const QUEUE = `# Năng lực của product-api
c   = số worker (mặc định 8)
S   = 20 ms CPU trung bình mỗi request
μ   = 1 / S = 50 req/s mỗi worker
cap = c · μ = 400 req/s với 8 worker
ρ   = λ / cap                       # mức sử dụng

# Thời gian chờ trong hàng, trực giác M/M/1 (bội số của S)
Wq / S ≈ ρ / (1 − ρ)
  ρ = 0.50 →  1×      ρ = 0.75  →  3×
  ρ = 0.90 →  9×      ρ = 0.975 → 39×
nhiều worker (M/M/c): phẳng lâu hơn, nhưng vẫn dựng đứng khi ρ → 1
λ ≥ cap → hàng đợi tăng (λ − cap) request mỗi giây, không ổn định

# Little's law (hệ ổn định, cùng một cửa sổ đo)
L = λ · W              # đồng thời = RPS × độ trễ TB
N = X · (R + Z)        # closed model: VU = throughput × (độ trễ + think)

# Sau một lần khựng D giây ở mức ρ
backlog = λ · D
thời gian xả ≈ D · ρ / (1 − ρ)
`;

const lineOf = (src: string, needle: string) => src.split('\n').findIndex((l) => l.includes(needle)) + 1;
const K = (needle: string, to?: string) => `k6:${lineOf(K6, needle)}${to ? `-${lineOf(K6, to)}` : ''}`;
const Q = (needle: string, to?: string) => `queueing.txt:${lineOf(QUEUE, needle)}${to ? `-${lineOf(QUEUE, to)}` : ''}`;

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'server.go',
    source: `// server.go: GET /api/products/{id} có histogram độ trễ (client_golang)
var latency = promauto.NewHistogram(prometheus.HistogramOpts{ «hist»
	Name:    "http_request_duration_seconds", «hist»
	Buckets: []float64{.025, .05, .1, .25, .5, 1, 2.5}, // dày quanh SLO, +Inf tự thêm «buckets»
}) «hist»
var inflight = promauto.NewGauge(prometheus.GaugeOpts{Name: "http_inflight_requests"}) «inflight»
var workers = make(chan struct{}, 8) // 8 worker: tối đa 8 request cùng chạy «limit»

func getProduct(w http.ResponseWriter, r *http.Request) { «handler»
	start := time.Now() // bấm giờ TRƯỚC khi xếp hàng «start»
	inflight.Inc() «inflight»
	defer inflight.Dec() «inflight»
	workers <- struct{}{} // hết worker → chờ ở đây (hàng đợi) «queue»
	defer func() { <-workers }() «queue»
	p := renderProduct(r.PathValue("id")) // ~20 ms CPU «work»
	json.NewEncoder(w).Encode(p) «work»
	latency.Observe(time.Since(start).Seconds()) // gồm cả thời gian chờ «observe»
}

func main() {
	http.HandleFunc("GET /api/products/{id}", getProduct)
	http.Handle("GET /metrics", promhttp.Handler()) «expose»
	http.ListenAndServe(":8080", nil)
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: GET /api/products/:id có histogram độ trễ (Express + prom-client)
import client from "prom-client";
import Piscina from "piscina";
const latency = new client.Histogram({ «hist»
  name: "http_request_duration_seconds", help: "Độ trễ gồm cả thời gian chờ", «hist»
  buckets: [0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5], // dày quanh SLO, +Inf tự thêm «buckets»
}); «hist»
const inflight = new client.Gauge({ name: "http_inflight_requests", help: "Đang xử lý" }); «inflight»
const workers = new Piscina({ filename: "./render.js", maxThreads: 8 }); // 8 worker thread «limit»

app.get("/api/products/:id", async (req, res) => { «handler»
  const end = latency.startTimer(); // bấm giờ TRƯỚC khi xếp hàng «start»
  inflight.inc(); «inflight»
  try {
    // hết thread rảnh → Piscina xếp task vào hàng đợi «queue»
    const product = await workers.run(req.params.id); // ~20 ms CPU «queue,work»
    res.json(product); «work»
  } finally {
    inflight.dec(); «inflight»
    end(); // observe(giây), gồm cả thời gian chờ «observe»
  }
});
app.get("/metrics", async (_req, res) => { «expose»
  res.type(client.register.contentType).send(await client.register.metrics()); «expose»
}); «expose»
`,
  },
  java: {
    file: 'ProductController.java',
    source: `// ProductController.java: Spring Boot + Micrometer (registry Prometheus)
@RestController
class ProductController {
  private final Semaphore workers = new Semaphore(8, true); // 8 worker, xếp hàng FIFO «limit»
  private final AtomicInteger inflight; «inflight»
  private final Timer latency; «hist»

  ProductController(MeterRegistry reg) {
    inflight = reg.gauge("http_inflight_requests", new AtomicInteger()); «inflight»
    latency = Timer.builder("http_request_duration") // → ..._seconds_bucket «hist»
        .serviceLevelObjectives(ms(25), ms(50), ms(100), ms(250), ms(500), ms(1000), ms(2500)) «buckets»
        .register(reg); «hist»
  }

  @GetMapping("/api/products/{id}") «handler»
  Product get(@PathVariable long id) throws InterruptedException { «handler»
    long start = System.nanoTime(); // bấm giờ TRƯỚC khi xếp hàng «start»
    inflight.incrementAndGet(); «inflight»
    workers.acquire(); // hết worker → chờ ở đây «queue»
    try {
      return render(id); // ~20 ms CPU «work»
    } finally {
      workers.release(); «queue»
      inflight.decrementAndGet(); «inflight»
      latency.record(System.nanoTime() - start, TimeUnit.NANOSECONDS); // gồm cả chờ «observe»
    }
  }
  static Duration ms(long v) { return Duration.ofMillis(v); }
}
// application.yml: management.endpoints.web.exposure.include: prometheus «expose»
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: ASP.NET Core minimal API + prometheus-net
using Prometheus;
var latency = Metrics.CreateHistogram("http_request_duration_seconds", "Độ trễ gồm cả thời gian chờ", «hist»
    new HistogramConfiguration { Buckets = [0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5] }); // +Inf tự thêm «hist,buckets»
var inflight = Metrics.CreateGauge("http_inflight_requests", "Đang xử lý"); «inflight»
var workers = new SemaphoreSlim(8); // 8 worker «limit»
var app = WebApplication.CreateBuilder(args).Build();

app.MapGet("/api/products/{id}", async (long id) => { «handler»
    var sw = Stopwatch.StartNew(); // bấm giờ TRƯỚC khi xếp hàng «start»
    using var _ = inflight.TrackInProgress(); «inflight»
    await workers.WaitAsync(); // hết worker → chờ ở đây «queue»
    try { return Results.Ok(Render(id)); } // ~20 ms CPU «work»
    finally {
        workers.Release(); «queue»
        latency.Observe(sw.Elapsed.TotalSeconds); // gồm cả thời gian chờ «observe»
    }
});
app.MapMetrics(); // GET /metrics «expose»
app.Run();
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: axum + prometheus crate
static LATENCY: LazyLock<Histogram> = LazyLock::new(|| register_histogram!( «hist»
    "http_request_duration_seconds", "Độ trễ gồm cả thời gian chờ", «hist»
    vec![0.025, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5]).unwrap()); // +Inf tự thêm «buckets»
static INFLIGHT: LazyLock<IntGauge> = LazyLock::new(|| «inflight»
    register_int_gauge!("http_inflight_requests", "Đang xử lý").unwrap()); «inflight»
static WORKERS: Semaphore = Semaphore::const_new(8); // 8 worker «limit»

async fn get_product(Path(id): Path<u64>) -> Json<Product> { «handler»
    let timer = LATENCY.start_timer(); // bấm giờ TRƯỚC khi xếp hàng «start»
    INFLIGHT.inc(); «inflight»
    let permit = WORKERS.acquire().await.unwrap(); // hết worker → chờ ở đây «queue»
    let p = tokio::task::spawn_blocking(move || render(id)).await.unwrap(); // ~20 ms CPU «work»
    drop(permit); «queue»
    INFLIGHT.dec(); «inflight»
    timer.observe_duration(); // gồm cả thời gian chờ «observe»
    Json(p)
}
// Router: .route("/api/products/{id}", get(get_product)).route("/metrics", get(metrics)) «expose»
`,
  },
};

/* ---------------- State ---------------- */

interface Hist {
  counts: number[];
  title: string;
  line: string;
}

interface S {
  part: 'ramp' | 'test';
  gen: { title: string; sub: string; lines: string[]; tone: Tone };
  flow: { text: string; tone: Tone } | null;
  busy: number;
  queue: number;
  stallNow: boolean;
  rhoText: string;
  table: { title: string; rows: string[][]; hl: number[]; tone: Tone };
  ramp: { rho: number; mean: number; p99: number }[];
  rampHl: number;
  tl: { sent: number[]; lat: number[]; upto: number; stall: boolean; other: { lat: number[] } | null } | null;
  hist: Hist | null;
}

type Model = 'closed' | 'open';
const MODEL_NAME: Record<Model, string> = { closed: 'closed model (VU)', open: 'open model (arrival rate)' };

function build(inputs: Record<string, unknown>) {
  const model: Model = inputs.model === 'open' ? 'open' : 'closed';
  const other: Model = model === 'open' ? 'closed' : 'open';
  const lam = Number(inputs.rps ?? 300);
  const withStall = inputs.stall !== false;
  const c = Number(inputs.workers ?? 8);
  const cap = c * 50;
  const vus = Math.round(lam * 0.1);
  const rho = lam / cap;
  const over = lam >= cap;
  const stall = withStall ? STALL : null;

  /* ----- chạy mô phỏng ----- */
  const levels = FRACS.map((f) => Math.round(f * cap));
  const ramp = levels.map((l, i) => {
    const reqs = simOpen(c, l, LEVEL_T, null, 101 + i * 17 + c);
    const sum = summarize(reqs, LEVEL_T);
    const qEnd = Math.max(0, inSystem(reqs, LEVEL_T - 0.001) - c);
    const lastLat = reqs.length ? reqs[reqs.length - 1].e - reqs[reqs.length - 1].a : 0;
    return { lam: l, rho: l / cap, sum, qEnd, lastLat };
  });
  const runs: Record<Model, Req[]> = {
    open: simOpen(c, lam, TEST_T, stall, 7 + lam + c),
    closed: simClosed(c, vus, TEST_T, stall, 7 + lam + c),
  };
  const res: Record<Model, Sum> = { open: summarize(runs.open, TEST_T), closed: summarize(runs.closed, TEST_T) };
  const tls = { open: timeline(runs.open), closed: timeline(runs.closed) };
  const mine = res[model];
  const theirs = res[other];

  const r = recorder<S>({
    part: 'ramp',
    gen: { title: 'k6', sub: 'máy bắn tải riêng', lines: [], tone: 'app' },
    flow: null,
    busy: 0,
    queue: 0,
    stallNow: false,
    rhoText: `năng lực ≈ ${cap} req/s`,
    table: { title: 'Kết quả', rows: [], hl: [], tone: 'muted' },
    ramp: [],
    rampHl: -1,
    tl: null,
    hist: null,
  });
  const histOf = (sum: Sum, title: string): Hist => ({
    counts: sum.counts,
    title,
    line: `TB ${fmt(sum.mean)} · p50 ${fmt(sum.p50)} · p99 ${fmt(sum.p99)}`,
  });

  /* ---------- Phần 1: tìm điểm gãy ---------- */
  r.step(
    {
      title: `product-api: ${c} worker × 20 ms → năng lực ${cap} req/s`,
      note: (
        <>
          <p>
            Sắp có đợt khuyến mãi, sếp hỏi: <i>“product-api chịu được bao nhiêu?”</i>. Service có <b>{c} worker</b>, mỗi request tốn trung
            bình <b>20 ms CPU</b> (12 ms cố định + phần dao động). Mỗi worker làm được 1 / 0,02 = 50 request/giây, nên năng lực lý thuyết là{' '}
            <b>
              {c} × 50 = {cap} req/s
            </b>
            .
          </p>
          <p>
            Con số đó là <b>trần</b>, không phải mức chạy được. Câu hỏi đúng là: ở mức tải nào độ trễ <b>vẫn đạt SLO</b> (ở đây: p99 &lt; 250
            ms)? Muốn trả lời phải đo, và đo sao cho không tự lừa mình. Mô phỏng dùng request đến ngẫu nhiên (Poisson) như người dùng thật,
            xếp hàng FIFO trước {c} worker.
          </p>
        </>
      ),
      code: Q('c   =', 'ρ   ='),
      log: log.app(`product-api: workers=${c}, service≈20ms → capacity≈${cap} rps`),
    },
    (st) => {
      st.gen.lines = ['chưa chạy'];
      st.table = {
        title: 'Năng lực',
        tone: 'muted',
        rows: [
          ['worker', String(c)],
          ['CPU / request', '20 ms'],
          ['1 worker', '50 req/s'],
          ['trần', `${cap} req/s`],
        ],
        hl: [3],
      };
    },
  );

  r.step(
    {
      title: 'Kịch bản: tăng bậc tốc độ đến, mỗi bậc giữ 30 s',
      note: (
        <>
          <p>
            Dùng executor <code>ramping-arrival-rate</code> của k6: nó <b>bắt đầu request theo lịch</b> (bao nhiêu request mỗi giây), không phụ
            thuộc server trả lời nhanh hay chậm. Đây là <b>open model</b>. Mỗi bậc lên trong 5 s rồi giữ 30 s để hệ ổn định; bậc đầu kiêm{' '}
            <b>warm-up</b> (JIT, cache, connection pool) nên số liệu bậc đầu thường bỏ.
          </p>
          <p>
            Các bậc tính theo phần năng lực: 25%, 50%, 75%, 90%, 97,5% rồi 105% ({levels.join(' → ')} req/s). Bậc dày dần ở gần trần vì{' '}
            <b>đó là nơi mọi thứ thay đổi</b>; bậc đều 100, 200, 300, 400 sẽ bỏ lỡ điểm gãy.
          </p>
        </>
      ),
      code: K('const ramp', ']),'),
      log: log.app(`k6 run -e MODEL=ramp load-test.js  # stages ${levels.join('/')} rps`),
    },
    (st) => {
      st.gen = { title: 'k6 · open model', sub: 'ramping-arrival-rate', lines: ['tăng bậc, mỗi bậc 30 s'], tone: 'app' };
    },
  );

  ramp.forEach((lv, i) => {
    const m = lv.sum;
    const base = ramp[0].sum;
    const stable = lv.lam < cap;
    const notes: Record<number, ReactNode> = {
      0: (
        <p>
          Gần như không ai phải chờ: worker rảnh {pct(1 - lv.rho)} thời gian. TB <b>{fmt(m.mean)}</b> ≈ đúng thời gian CPU. p99{' '}
          <b>{fmt(m.p99)}</b> lớn hơn TB chỉ vì bản thân thời gian xử lý dao động (phần ngẫu nhiên của 20 ms), chưa phải vì xếp hàng.
        </p>
      ),
      1: (
        <p>
          Tải gấp đôi mà độ trễ gần như không đổi: TB {fmt(m.mean)}, p99 {fmt(m.p99)}. Đây là vùng người ta hay kết luận sai{' '}
          <i>“còn dư gấp đôi, cứ thế nhân lên”</i>. Độ trễ không tăng tuyến tính theo tải.
        </p>
      ),
      2: (
        <p>
          Vẫn khá phẳng: TB {fmt(m.mean)} (tăng {Math.round((m.mean - base.mean) * 1000)} ms so với bậc đầu), trung bình {m.Lq.toFixed(1)}{' '}
          request đứng chờ. Với {c} worker, một request đến lúc tất cả đều bận vẫn hiếm. Một server 1 worker (M/M/1) ở 75% thì thời gian chờ
          đã gấp 3 lần thời gian xử lý.
        </p>
      ),
      3: (
        <p>
          Bắt đầu cong: p99 <b>{fmt(m.p99)}</b>, gấp {(m.p99 / base.p99).toFixed(1)} lần lúc 25%. Hàng đợi trung bình {m.Lq.toFixed(1)}{' '}
          request. Mức sử dụng chỉ tăng thêm 15 điểm phần trăm, nhưng thời gian chờ tăng nhanh hơn nhiều.
        </p>
      ),
      4: (
        <p>
          Dựng đứng: chỉ thêm 7,5 điểm phần trăm tải mà TB lên <b>{fmt(m.mean)}</b>, p99 lên <b>{fmt(m.p99)}</b>, hàng đợi TB{' '}
          {m.Lq.toFixed(1)}. Ở gần trần, một đợt dồn ngẫu nhiên nhỏ cũng tạo hàng dài vì worker gần như không có lúc rảnh để “trả nợ”.
          Đây là <b>điểm gãy</b> (knee): chạy production ở đây thì mọi biến động đều thành sự cố.
        </p>
      ),
      5: (
        <p>
          Vượt trần {lv.lam} &gt; {cap}: không còn trạng thái ổn định. Mỗi giây dư ~{lv.lam - cap} request, sau 30 s còn{' '}
          <b>{lv.qEnd} request</b> trong hàng, request cuối chờ <b>{fmt(lv.lastLat)}</b>. Throughput đo được vẫn chỉ ≈ {cap} req/s: phần
          vượt không biến thành công việc, mà thành <b>độ trễ</b>. Chạy lâu hơn thì độ trễ cứ tăng mãi tới khi client timeout.
        </p>
      ),
    };
    r.step(
      {
        title: `Bậc ${i + 1}: ${lv.lam} req/s (ρ = ${pct(lv.rho, lv.rho === 0.975 ? 1 : 0)}) → p99 ${fmt(m.p99)}`,
        note: notes[i],
        code: Q(stable ? 'Wq / S' : 'λ ≥ cap', stable ? 'ρ = 0.90' : undefined),
        log: [
          log.app(`stage ${i + 1}: rate=${lv.lam}/s  reqs=${m.n}  avg=${fmt(m.mean)}  p99=${fmt(m.p99)}`),
          ...(stable ? [] : [log.warn(`queue=${lv.qEnd} và còn tăng · throughput≈${cap}/s`)]),
        ],
      },
      (st) => {
        st.gen.lines = [`đang gửi ${lv.lam} req/s`, `bậc ${i + 1}/6`];
        st.flow = { text: `${lv.lam}/s`, tone: stable ? 'app' : 'danger' };
        st.busy = Math.min(c, Math.round(lv.rho * c));
        st.queue = stable ? Math.round(m.Lq) : lv.qEnd;
        st.rhoText = `ρ = ${pct(lv.rho, 1)} · trần ${cap} req/s`;
        st.ramp.push({ rho: lv.rho, mean: m.mean * 1000, p99: m.p99 * 1000 });
        st.rampHl = i;
        st.table = {
          title: `Bậc ${i + 1} · ${LEVEL_T} s`,
          tone: stable ? (lv.rho >= 0.95 ? 'danger' : 'kernel') : 'danger',
          rows: [
            ['gửi', `${lv.lam} req/s`],
            ['xử lý xong', `${Math.round(Math.min(m.n / LEVEL_T, cap))} req/s`],
            ['TB', fmt(m.mean)],
            ['p50 / p99', `${fmt(m.p50)} / ${fmt(m.p99)}`],
            ['chờ TB (Lq)', stable ? m.Lq.toFixed(1) : `${lv.qEnd}↑`],
          ],
          hl: [3],
        };
        st.hist = histOf(m, `Histogram bậc ${i + 1} (${m.n} request)`);
      },
    );
  });

  const k = ramp[3];
  const kk = ramp[4];
  r.step(
    {
      title: 'Vì sao gãy khúc: thời gian chờ ~ ρ / (1 − ρ)',
      note: (
        <>
          <p>
            Trực giác từ hàng đợi M/M/1: thời gian chờ tính theo bội số thời gian xử lý là <b>ρ / (1 − ρ)</b>. ρ = 0,5 → 1 lần; 0,75 → 3 lần;
            0,9 → 9 lần; 0,975 → 39 lần. Mẫu số (1 − ρ) là <b>phần thời gian rảnh</b> để server bắt kịp các đợt dồn ngẫu nhiên; nó về 0 thì
            chờ tiến tới vô cùng.
          </p>
          <p>
            Có {c} worker thì đường cong phẳng lâu hơn (đo được: p99 {fmt(ramp[2].sum.p99)} ở 75%, {fmt(k.sum.p99)} ở 90%,{' '}
            {fmt(kk.sum.p99)} ở 97,5%), nhưng bức tường ở ρ → 1 vẫn y nguyên. Quy tắc vận hành: chọn mức tải mục tiêu{' '}
            <b>dưới điểm gãy</b> (thường 60–75% năng lực đo được), phần còn lại là đệm cho đợt dồn, deploy và một máy chết.
          </p>
        </>
      ),
      code: Q('Wq / S', 'λ ≥ cap'),
      log: log.app(`knee ≈ ${Math.round(0.9 * cap)}–${Math.round(0.975 * cap)} rps → mục tiêu vận hành ≤ ${Math.round(0.75 * cap)} rps`),
    },
    (st) => {
      st.rampHl = 4;
      st.flow = null;
      st.busy = c;
      st.queue = Math.round(kk.sum.Lq);
      st.rhoText = `ρ = 97.5% · trần ${cap} req/s`;
      st.hist = histOf(kk.sum, `Histogram bậc 5 (${kk.sum.n} request)`);
      st.table = {
        title: 'ρ/(1−ρ) và số đo',
        tone: 'kernel',
        rows: [
          ['ρ', 'M/M/1', `đo p99`],
          ['50%', '1×', fmt(ramp[1].sum.p99)],
          ['75%', '3×', fmt(ramp[2].sum.p99)],
          ['90%', '9×', fmt(k.sum.p99)],
          ['97,5%', '39×', fmt(kk.sum.p99)],
        ],
        hl: [3, 4],
      };
    },
  );

  const lamK = k.sum.n / LEVEL_T;
  r.step(
    {
      title: "Little's law: kiểm tra chéo RPS, độ trễ và số đồng thời",
      note: (
        <>
          <p>
            <b>L = λ · W</b>: số request đang nằm trong hệ (L) = tốc độ đến (λ) × thời gian mỗi request ở trong hệ (W). Đúng với mọi hệ ổn
            định, không cần biết phân phối. Ở bậc 4: λ = {lamK.toFixed(0)} req/s, W = {fmt(k.sum.mean)} → λ·W ={' '}
            <b>{(lamK * k.sum.mean).toFixed(2)}</b>. Gauge <code>http_inflight_requests</code> đo trung bình theo thời gian được{' '}
            <b>{k.sum.L.toFixed(2)}</b>: khớp.
          </p>
          <p>
            Dùng nó để bắt lỗi số liệu: nếu k6 báo 2.000 req/s với độ trễ 50 ms (L = 100) mà bạn chỉ cấp 20 VU closed model, thì có gì đó sai
            (cache ở CDN trả lời, lỗi trả nhanh, hoặc đo nhầm chỗ). Và để định cỡ: muốn 300 req/s với W = 200 ms thì cần chỗ cho 60 request đồng
            thời (thread, connection pool DB, file descriptor…).
          </p>
        </>
      ),
      code: Q("L = λ · W"),
      log: log.ok(`L(inflight)=${k.sum.L.toFixed(2)}  λ·W=${lamK.toFixed(0)}×${(k.sum.mean * 1000).toFixed(1)}ms=${(lamK * k.sum.mean).toFixed(2)}`),
    },
    (st) => {
      st.rampHl = 3;
      st.busy = Math.min(c, Math.round(k.rho * c));
      st.queue = Math.round(k.sum.Lq);
      st.rhoText = `ρ = ${pct(k.rho)} · L = ${k.sum.L.toFixed(1)}`;
      st.table = {
        title: "Little's law · bậc 4",
        tone: 'ok',
        rows: [
          ['λ (đo)', `${lamK.toFixed(0)} req/s`],
          ['W (TB)', fmt(k.sum.mean)],
          ['λ · W', k.sum.L ? (lamK * k.sum.mean).toFixed(2) : '0'],
          ['L (gauge)', k.sum.L.toFixed(2)],
          ['trong đó chờ', k.sum.Lq.toFixed(2)],
        ],
        hl: [2, 3],
      };
      st.hist = histOf(k.sum, `Histogram bậc 4 (${k.sum.n} request)`);
    },
  );

  r.step(
    {
      title: 'Tài nguyên nào bão hoà trước?',
      note: (
        <>
          <p>
            Ở bậc 5 (ρ = 97,5%), {c} worker bận gần như liên tục và hàng đợi TB {kk.sum.Lq.toFixed(1)} request: <b>worker/CPU</b> là thứ bão
            hoà trước. Dấu hiệu bão hoà là <b>hàng đợi</b> (saturation), không phải %CPU: CPU 97% trông “vẫn còn 3%”, nhưng hàng đợi đã dài.
          </p>
          <p>
            Hệ thật có nhiều tầng hàng đợi: thread pool, <a href="#/lesson/connection-pool">connection pool DB</a> (vd 10 connection, mỗi query
            5 ms → trần 2.000 query/s), CPU của DB, băng thông, lock. Load test phải theo dõi <b>cả</b> utilization, độ dài hàng đợi và lỗi
            (phương pháp USE) của từng tầng; tầng nào có hàng đợi tăng trước chính là nút cổ chai cần nới.
          </p>
        </>
      ),
      code: 'server:@limit,@queue',
      log: [log.warn(`workers busy ${Math.round(kk.rho * 100)}% · queue avg ${kk.sum.Lq.toFixed(1)}`), log.os('vmstat 1 → cột r (run queue) > số lõi')],
    },
    (st) => {
      st.rampHl = 4;
      st.busy = c;
      st.queue = Math.round(kk.sum.Lq);
      st.rhoText = `ρ = 97.5% · hàng đợi ${kk.sum.Lq.toFixed(0)}`;
      st.hist = histOf(kk.sum, `Histogram bậc 5 (${kk.sum.n} request)`);
      st.table = {
        title: 'USE · bậc 5',
        tone: 'danger',
        rows: [
          ['Utilization', pct(kk.rho, 1)],
          ['Saturation', `${kk.sum.Lq.toFixed(1)} chờ`],
          ['Errors', '0'],
          ['p99', fmt(kk.sum.p99)],
        ],
        hl: [1],
      };
    },
  );

  /* ---------- Phần 2: test giữ tải + sự cố ---------- */
  const sched = lam * TEST_T;
  r.step(
    {
      title: `Test thứ hai: giữ ${lam} req/s trong 60 s bằng ${MODEL_NAME[model]}`,
      note: (
        <>
          {model === 'closed' ? (
            <p>
              Đồng nghiệp viết kịch bản kiểu <b>closed model</b>: <code>constant-vus</code> với <b>{vus} VU</b>, mỗi VU gửi request,{' '}
              <b>chờ response</b>, nghỉ 80 ms (think time) rồi gửi tiếp. Theo Little: {vus} VU / (20 ms + 80 ms) ≈ {vus * 10} req/s. Đây là
              cách viết mặc định của rất nhiều công cụ (JMeter thread group, Locust, k6 <code>vus</code>, ab).
            </p>
          ) : (
            <p>
              Kịch bản dùng <b>open model</b>: <code>constant-arrival-rate</code> bắt đầu {lam} request mỗi giây <b>theo lịch</b>, mặc kệ
              response về chưa. Request nào bị chậm thì k6 lấy thêm VU (tới <code>maxVUs</code>) để vẫn giữ lịch, đúng như người dùng thật
              không đợi người khác xong mới bấm.
            </p>
          )}
          <p>
            {over ? (
              <>
                Lưu ý: {lam} req/s đã {lam === cap ? 'bằng' : 'vượt'} năng lực {cap} req/s của {c} worker.{' '}
              </>
            ) : (
              <>
                ρ = {pct(rho)}, dưới điểm gãy.{' '}
              </>
            )}
            {withStall
              ? 'Ở giây thứ 20, service dính một lần khựng 2 s (GC stop-the-world, hoặc một lock bị giữ lâu): mọi worker đứng im. Chuyện này xảy ra thật trên production.'
              : 'Lần này không có sự cố nào: thử bật “khựng 2 s” trong Inputs để thấy khác biệt.'}
          </p>
        </>
      ),
      code: model === 'closed' ? K('const closed', 'vus:') : K('const open', 'đủ VU'),
      log: log.app(`k6 run -e MODEL=${model} -e RPS=${lam} load-test.js`),
    },
    (st) => {
      st.part = 'test';
      st.gen =
        model === 'closed'
          ? { title: 'k6 · closed model', sub: 'constant-vus', lines: [`${vus} VU · think 80 ms`, `mục tiêu ≈ ${vus * 10} req/s`], tone: 'app' }
          : { title: 'k6 · open model', sub: 'constant-arrival-rate', lines: [`${lam} req/s theo lịch`, 'maxVUs 2000'], tone: 'app' };
      st.flow = null;
      st.busy = 0;
      st.queue = 0;
      st.rhoText = `ρ = ${pct(rho)} · trần ${cap} req/s`;
      st.tl = { sent: tls[model].sent, lat: tls[model].lat, upto: 0, stall: withStall, other: null };
      st.hist = null;
      st.table = {
        title: 'Thiết lập',
        tone: 'muted',
        rows: [
          ['mô hình', model],
          [model === 'closed' ? 'VU' : 'tốc độ', model === 'closed' ? `${vus} (+80 ms nghỉ)` : `${lam} req/s`],
          ['worker', `${c} (trần ${cap})`],
          ['sự cố', withStall ? 'khựng 2 s ở t=20' : 'không'],
        ],
        hl: [0],
      };
    },
  );

  const snap = (t: number) => {
    const n = inSystem(runs[model], t);
    return { busy: Math.min(c, n), queue: Math.max(0, n - c) };
  };
  const s10 = snap(10);
  r.step(
    {
      title: 't = 0–20 s: chạy đều',
      note: (
        <p>
          {over && model === 'open'
            ? `Ngay từ đầu tải đã ${lam === cap ? 'chạm' : 'vượt'} trần: hàng đợi lớn dần, ở giây 10 đã có ${s10.queue} request chờ. Biểu đồ độ trễ đi lên đều đặn.`
            : over
              ? `Closed model tự giảm tốc độ phát khi response chậm: ${vus} VU phải chờ trước khi gửi tiếp. Nó vẫn có thể làm server bão hoà và tạo latency cao, nhưng không giữ mức đến độc lập ${lam} req/s như open model.`
              : `Mọi thứ bình thường: ${s10.busy}/${c} worker bận ở giây 10, ${s10.queue} request chờ. Cột dưới biểu đồ là số request k6 gửi mỗi giây (~${model === 'open' ? lam : Math.round(res.closed.n / TEST_T)}).`}
        </p>
      ),
      code: 'server:@handler,@work',
      log: log.app(`t=10s inflight=${s10.busy + s10.queue} queue=${s10.queue}`),
    },
    (st) => {
      st.busy = s10.busy;
      st.queue = s10.queue;
      st.flow = { text: model === 'open' ? `${lam}/s` : `${vus} VU`, tone: 'app' };
      if (st.tl) st.tl.upto = 20;
    },
  );

  const sPeak = snap(STALL[1] - 0.01);
  const closedBlocked = model === 'closed' ? Math.min(vus, sPeak.busy + sPeak.queue) : 0;
  r.step(
    {
      title: withStall ? 't = 20 s: GC stop-the-world 2 giây' : 't = 20–22 s: không có sự cố',
      note: withStall ? (
        model === 'open' ? (
          <>
            <p>
              Mọi worker đứng im 2 s. Open model <b>vẫn gửi đúng lịch</b> {lam} req/s, nên cuối đợt khựng có <b>{sPeak.queue}</b> request
              đứng chờ (≈ λ × 2 s = {lam * 2}{over ? ' cộng hàng đợi sẵn có' : ''}). Request đến ở giây 20,0 sẽ chờ gần 2 s, đến ở 21,9 chờ ít
              hơn nhưng phải xếp sau những người kia.
            </p>
            <p>Đây đúng là điều người dùng thật gặp: họ không biết server đang GC, họ cứ bấm.</p>
          </>
        ) : (
          <>
            <p>
              Mọi worker đứng im 2 s. Mỗi VU đã gửi một request và <b>đang chờ response</b>, nên trong 2 s đó k6 chỉ có tối đa {vus} request
              bị kẹt (lúc này {closedBlocked}). Nó <b>ngừng gửi</b>: nhìn cột “gửi/s” ở giây 21 tụt về gần 0.
            </p>
            <p>
              Lịch ban đầu là {lam} req/s, tức đáng lẽ có ~{lam * 2} request đến trong 2 s này và tất cả đều sẽ chậm. Công cụ đã tự “phối hợp”
              với server: đúng lúc server tệ nhất thì nó bớt đo. Đó là <b>coordinated omission</b>.
            </p>
          </>
        )
      ) : (
        <p>Không có gì xảy ra: worker vẫn chạy, hai mô hình tải cho kết quả gần như nhau khi hệ ổn định và không có sự cố.</p>
      ),
      code: withStall ? (model === 'open' ? K('const open', 'đủ VU') : K('const closed', 'vus:')) : 'server:@work',
      log: withStall
        ? [
            log.warn('t=20.0s GC pause (stop-the-world) 2000ms'),
            model === 'open' ? log.warn(`queue=${sPeak.queue} lúc t=21.99s`) : log.warn(`${closedBlocked}/${vus} VU đang chờ response, không gửi thêm`),
          ]
        : log.ok('t=20–22s bình thường'),
    },
    (st) => {
      st.stallNow = withStall;
      st.busy = sPeak.busy;
      st.queue = sPeak.queue;
      st.flow = { text: model === 'open' ? `${lam}/s` : withStall ? 'đang chờ…' : `${vus} VU`, tone: withStall ? 'danger' : 'app' };
      if (model === 'closed' && withStall) st.gen.lines = [`${closedBlocked}/${vus} VU đang chờ`, 'không gửi thêm request'];
      if (st.tl) st.tl.upto = 22;
    },
  );

  // Thời gian xả hàng đợi (đo trên mô phỏng)
  let drainAt = -1;
  if (withStall) {
    for (let t = STALL[1]; t < TEST_T; t += 0.1) {
      if (snap(t).queue <= Math.max(2, Math.round(sPeak.queue * 0.03))) {
        drainAt = t;
        break;
      }
    }
  }
  const drain = drainAt < 0 ? -1 : drainAt - STALL[1];
  const theoDrain = over ? Infinity : (2 * rho) / (1 - rho);
  const tAfter = drainAt > 0 ? Math.min(TEST_T - 1, STALL[1] + Math.max(1, drain / 2)) : STALL[1] + 3;
  const sAfter = snap(tAfter);
  r.step(
    {
      title: withStall ? (model === 'open' ? 'Sau sự cố: xả hàng đợi' : 'Sau sự cố: VU nhận response, gửi tiếp') : 't = 22–60 s: tiếp tục chạy đều',
      note: !withStall ? (
        <p>Không có backlog nào phải xả. Biểu đồ độ trễ là một dải phẳng.</p>
      ) : model === 'open' ? (
        over ? (
          <p>
            Hệ đã quá tải từ trước nên không bao giờ xả xong: hàng đợi chỉ dài thêm. Mỗi giây dư {lam - cap} request, đợt khựng cộng thêm ~
            {lam * 2}.
          </p>
        ) : (
          <>
            <p>
              Worker chạy lại, nhưng phải phục vụ <b>cả</b> {sPeak.queue} request tồn <b>lẫn</b> {lam} req/s mới đến. Phần dư để trả nợ chỉ là
              cap − λ = {cap - lam} req/s, nên xả mất ≈ 2 s × ρ/(1−ρ) = <b>{theoDrain.toFixed(1)} s</b> (mô phỏng đo được{' '}
              {drain.toFixed(1)} s).
            </p>
            <p>
              Một lần khựng 2 s làm chậm request trong khoảng {(2 + drain).toFixed(0)} s. Tải càng gần trần, đuôi của sự cố càng dài: cùng
              2 s GC, ở ρ = 0,9 là 18 s.
            </p>
          </>
        )
      ) : (
        <p>
          {vus} request bị kẹt nhận response (mỗi cái ~2 s), VU nghỉ 80 ms rồi gửi tiếp như chưa có gì. Không có backlog vì không ai gửi trong
          lúc kẹt. Từ phía k6, sự cố chỉ là <b>{vus} request chậm</b> trong {mine.n.toLocaleString('vi-VN')}.
        </p>
      ),
      code: withStall && model === 'open' ? Q('backlog', 'thời gian xả') : 'server:@queue',
      log:
        withStall && model === 'open'
          ? over
            ? log.warn('queue không về 0')
            : log.ok(`queue về bình thường sau ${drain.toFixed(1)}s (lý thuyết ${theoDrain.toFixed(1)}s)`)
          : log.app(model === 'closed' && withStall ? `${vus} response ~2s, VU gửi tiếp` : 'steady'),
    },
    (st) => {
      st.stallNow = false;
      st.busy = sAfter.busy;
      st.queue = sAfter.queue;
      st.flow = { text: model === 'open' ? `${lam}/s` : `${vus} VU`, tone: 'app' };
      if (model === 'closed') st.gen.lines = [`${vus} VU · think 80 ms`, `mục tiêu ≈ ${vus * 10} req/s`];
      if (st.tl) st.tl.upto = Math.min(TEST_T, Math.ceil(tAfter) + 1);
    },
  );

  const reportRows = (m: Sum) => [
    ['request', `${m.n.toLocaleString('vi-VN')} (${Math.round(m.n / TEST_T)}/s)`],
    ['avg', fmt(m.mean)],
    ['p50 / p90', `${fmt(m.p50)} / ${fmt(m.p90)}`],
    ['p99', fmt(m.p99)],
    ['p99.9 / max', `${fmt(m.p999)} / ${fmt(m.max)}`],
  ];
  const passMine = mine.p99 < 0.25;
  r.step(
    {
      title: `Báo cáo k6 (${model}): p99 = ${fmt(mine.p99)} → ${passMine ? 'ĐẠT' : 'TRƯỢT'} ngưỡng 250 ms`,
      note: (
        <>
          <p>
            k6 in: {mine.n.toLocaleString('vi-VN')} request, avg <b>{fmt(mine.mean)}</b>, p90 {fmt(mine.p90)}, p99 <b>{fmt(mine.p99)}</b>,
            max {fmt(mine.max)}. Threshold <code>p(99)&lt;250</code> {passMine ? 'đạt' : 'trượt'}.
          </p>
          <p>
            {model === 'closed' && withStall && !over
              ? `Trông rất đẹp. Cú khựng 2 s chỉ lộ ra ở p99.9 (${fmt(mine.p999)}) và max, những con số ít ai đọc. Nếu bạn ký "đạt SLO" ở đây, production sẽ nói khác.`
              : model === 'closed' && over
                ? `Trông ổn, nhưng nhìn dòng "request": chỉ ${Math.round(mine.n / TEST_T)}/s chứ không phải ${lam}/s. Closed model không thể đẩy server quá trần; nó lặng lẽ giảm tải và báo độ trễ của phần tải nhỏ hơn.`
                : model === 'open' && withStall
                  ? `Con số xấu, nhưng thật: ${pct((runs.open.filter((q) => q.e - q.a > 0.25).length) / Math.max(1, mine.n), 1)} request chậm hơn 250 ms, tất cả do một lần khựng 2 s.`
                  : 'Không có sự cố nên số liệu phản ánh đúng hành vi xếp hàng ở mức tải này.'}
          </p>
        </>
      ),
      code: K('summaryTrendStats', 'dropped_iterations'),
      log: [
        log.app(`http_req_duration: avg=${fmt(mine.mean)} p(50)=${fmt(mine.p50)} p(90)=${fmt(mine.p90)} p(99)=${fmt(mine.p99)} max=${fmt(mine.max)}`),
        passMine ? log.ok('✓ http_req_duration p(99)<250') : log.warn('✗ http_req_duration p(99)<250'),
      ],
    },
    (st) => {
      st.busy = Math.min(c, Math.round(Math.min(1, rho) * c));
      st.queue = over && model === 'open' ? Math.max(0, inSystem(runs.open, TEST_T - 0.01) - c) : 0;
      st.flow = null;
      if (st.tl) st.tl.upto = TEST_T;
      st.hist = histOf(mine, `Histogram cả bài test (${model})`);
      st.table = { title: `k6 summary · ${model}`, tone: passMine ? 'ok' : 'danger', rows: reportRows(mine), hl: [3] };
    },
  );

  const missing = Math.max(0, sched - res.closed.n);
  r.step(
    {
      title: `Kiểm chứng: cùng bài test với ${other} model`,
      note: (
        <>
          <p>
            Chạy lại y hệt, chỉ đổi mô hình tải: {other} model cho p99 <b>{fmt(theirs.p99)}</b> (so với {fmt(mine.p99)}), avg{' '}
            {fmt(theirs.mean)}. Đường nét đứt trên biểu đồ là độ trễ của {other} model.
          </p>
          {withStall && !over ? (
            <p>
              Closed model chỉ ghi nhận ~{vus} request chậm; open model ghi nhận mọi request <b>lẽ ra</b> đến trong và sau đợt khựng. Closed
              model gửi tổng cộng {res.closed.n.toLocaleString('vi-VN')} request, thiếu ~<b>{missing.toLocaleString('vi-VN')}</b> so với
              lịch {sched.toLocaleString('vi-VN')}: đó chính là các request bị bỏ sót, và chúng đều thuộc phần đuôi.
            </p>
          ) : over ? (
            <p>
              Ở mức tải vượt trần, open model cho thấy sự thật: hàng đợi phình, độ trễ lên tới {fmt(res.open.max)}. Closed model gửi được{' '}
              {Math.round(res.closed.n / TEST_T)}/s và báo mọi thứ ổn.
            </p>
          ) : (
            <p>Không có sự cố thì hai mô hình gần như trùng nhau. Coordinated omission chỉ “ăn” đúng những lúc server chậm bất thường, chính là lúc bạn cần đo.</p>
          )}
        </>
      ),
      code: K('const open', 'vus:'),
      log: [
        log.app(`closed: reqs=${res.closed.n} p99=${fmt(res.closed.p99)}`),
        log.app(`open:   reqs=${res.open.n} p99=${fmt(res.open.p99)}`),
        ...(withStall ? [log.warn(`closed model bỏ sót ~${missing} request so với lịch`)] : []),
      ],
    },
    (st) => {
      if (st.tl) st.tl.other = { lat: tls[other].lat };
      st.table = {
        title: 'closed vs open',
        tone: 'kernel',
        rows: [
          ['', 'closed', 'open'],
          ['request', String(res.closed.n), String(res.open.n)],
          ['avg', fmt(res.closed.mean), fmt(res.open.mean)],
          ['p99', fmt(res.closed.p99), fmt(res.open.p99)],
          ['p99.9', fmt(res.closed.p999), fmt(res.open.p999)],
        ],
        hl: [3],
      };
    },
  );

  const Xc = res.closed.n / TEST_T;
  r.step(
    {
      title: 'Coordinated omission: vì sao closed model nói dối',
      note: (
        <>
          <p>
            Trong closed model, VU <b>vừa là người gửi vừa là người đo</b>. Khi server khựng, VU bị kẹt nên không gửi request tiếp theo; các
            request đó lẽ ra phải chờ gần 2 s nhưng không bao giờ tồn tại để bị đo. Little's law cho thấy rõ: {vus} VU = X × (R + Z) → X ={' '}
            {vus} / ({fmt(res.closed.mean)} + 80 ms) ≈ <b>{Xc.toFixed(0)} req/s</b>. R tăng thì X tự giảm.
          </p>
          <p>
            Cách sửa: dùng <b>open model</b> (<code>constant-arrival-rate</code>, <code>ramping-arrival-rate</code> của k6; wrk2 với{' '}
            <code>-R</code>; Gatling <code>constantUsersPerSec</code>). Đo độ trễ tính từ <b>thời điểm request lẽ ra được gửi</b> theo lịch, không
            phải lúc công cụ rảnh để gửi. Theo dõi <code>dropped_iterations</code>: k6 hết VU thì lịch bị trễ, kết quả lại sai.
          </p>
        </>
      ),
      code: Q('N = X'),
      log: log.app(`closed: N=${vus}  X=${Xc.toFixed(0)}/s  R=${fmt(res.closed.mean)}  Z=80ms → X·(R+Z)=${(Xc * (res.closed.mean + THINK)).toFixed(1)}`),
    },
    (st) => {
      st.table = {
        title: 'Closed: N = X·(R+Z)',
        tone: 'dns',
        rows: [
          ['N (VU)', String(vus)],
          ['X đo được', `${Xc.toFixed(0)} req/s`],
          ['R (avg)', fmt(res.closed.mean)],
          ['X·(R+Z)', (Xc * (res.closed.mean + THINK)).toFixed(1)],
        ],
        hl: [3],
      };
    },
  );

  // p99 theo cửa sổ 10 s
  const win = Array.from({ length: TEST_T / 10 }, (_, w) => {
    const lat = runs[model]
      .filter((q) => q.a >= w * 10 && q.a < (w + 1) * 10)
      .map((q) => q.e - q.a)
      .sort((x, y) => x - y);
    return pctOf(lat, 0.99);
  });
  const avgP99 = win.reduce((x, y) => x + y, 0) / win.length;
  r.step(
    {
      title: 'Không được lấy trung bình của các p99',
      note: (
        <>
          <p>
            Dashboard hay vẽ p99 theo từng cửa sổ 10 s (hoặc từng pod) rồi ai đó lấy trung bình cho “p99 của cả bài test”. Ở đây 6 cửa sổ
            có p99: {win.map((x) => fmt(x)).join(', ')}. Trung bình = <b>{fmt(avgP99)}</b>, nhưng p99 thật của toàn bộ request là{' '}
            <b>{fmt(mine.p99)}</b>.
          </p>
          <p>
            Percentile không cộng, không chia trung bình được. Muốn gộp phải gộp <b>dữ liệu gốc</b>: cộng các bucket histogram rồi mới tính
            quantile (<code>histogram_quantile(0.99, sum by (le) (rate(..._bucket[5m])))</code>), hoặc dùng HdrHistogram/t-digest gộp được.
            Summary tính sẵn quantile ở từng pod thì không gộp được.
          </p>
        </>
      ),
      code: 'server:@hist,@buckets',
      log: log.warn(`avg(p99 mỗi 10s)=${fmt(avgP99)}  ≠  p99(toàn bộ)=${fmt(mine.p99)}`),
    },
    (st) => {
      st.table = {
        title: `p99 mỗi 10 s · ${model}`,
        tone: 'danger',
        rows: [
          ['0–10 / 10–20', `${fmt(win[0])} / ${fmt(win[1])}`],
          ['20–30 / 30–40', `${fmt(win[2])} / ${fmt(win[3])}`],
          ['40–50 / 50–60', `${fmt(win[4])} / ${fmt(win[5])}`],
          ['TB các p99', fmt(avgP99)],
          ['p99 thật', fmt(mine.p99)],
        ],
        hl: [3, 4],
      };
    },
  );

  const o = res.open;
  r.step(
    {
      title: `Trung bình ${fmt(o.mean)}, p99 ${fmt(o.p99)}: đọc histogram`,
      note: (
        <>
          <p>
            Lấy kết quả open model (con số thật): avg <b>{fmt(o.mean)}</b>, p50 {fmt(o.p50)}, p99 <b>{fmt(o.p99)}</b>. Trung bình là một con
            số không ai thực sự trải qua: phần lớn request nhanh hơn nó, một nhóm nhỏ chậm hơn rất nhiều. Một trang gọi API này 20 lần thì
            gần như chắc chắn gặp đuôi (xem <a href="#/lesson/tail-latency">Tail latency</a>).
          </p>
          <p>
            Luôn đọc <b>phân phối</b>: p50 cho trải nghiệm thường, p99/p99.9 cho người dùng xui nhất, max để tìm sự cố. Histogram thang log
            bên phải cho thấy {withStall ? 'một “bướu” thứ hai ở vùng giây: dấu vân tay của một lần khựng' : 'một đỉnh gọn, đuôi ngắn'}.
          </p>
        </>
      ),
      code: 'server:@observe,@start',
      log: log.app(`open: avg=${fmt(o.mean)} p50=${fmt(o.p50)} p99=${fmt(o.p99)} p99.9=${fmt(o.p999)}`),
    },
    (st) => {
      st.hist = histOf(o, 'Histogram · open model (sự thật)');
      st.table = { title: 'open model', tone: 'kernel', rows: reportRows(o), hl: [1, 3] };
    },
  );

  r.step(
    {
      title: 'Đo ở server: bấm giờ trước khi xếp hàng',
      note: (
        <>
          <p>
            Phía server cũng có thể dính một dạng coordinated omission: nếu bấm giờ <b>sau</b> khi lấy được worker, histogram bỏ qua toàn bộ
            thời gian chờ trong hàng, và p99 phía server đẹp trong khi client chờ 2 s. Code bấm giờ ngay khi request vào handler, rồi mới chờ
            worker. Ngay cả vậy vẫn còn phần chờ trong accept queue của kernel và thread pool của web server (Tomcat, Kestrel) mà handler không
            thấy, nên luôn so với số đo phía client.
          </p>
          <p>
            Bucket histogram đặt dày quanh SLO (25–250 ms) để <code>histogram_quantile</code> nội suy chính xác ở vùng quan trọng. Gauge{' '}
            <code>http_inflight_requests</code> chính là L trong Little's law. Xem bài <a href="#/lesson/prometheus-grafana">Prometheus &amp; Grafana</a>.
          </p>
        </>
      ),
      code: 'server:@start,@inflight,@queue,@observe',
      log: log.app('GET /metrics → http_request_duration_seconds_bucket{le="0.25"} …'),
    },
    (st) => {
      st.table = {
        title: 'Đặt điểm bấm giờ',
        tone: 'app',
        rows: [
          ['vào handler', '✓ gồm chờ worker'],
          ['sau khi có worker', '✗ mất phần chờ'],
          ['client (k6)', '✓ gồm cả mạng, accept queue'],
        ],
        hl: [0],
      };
    },
  );

  r.step(
    {
      title: 'Quy trình load test đáng tin',
      note: (
        <ol>
          <li>Môi trường giống production: cùng cấu hình máy, số instance, giới hạn CPU, pool DB, phiên bản. Máy bắn tải riêng, đủ mạnh.</li>
          <li>Dữ liệu thật: DB có kích thước như production, phân phối id thật (không gọi mãi /products/42 nằm sẵn trong cache).</li>
          <li>Warm-up rồi mới đo (JIT, cache, pool).</li>
          <li>Open model, tăng bậc dày dần quanh trần; mỗi bậc đủ lâu để ổn định.</li>
          <li>Tìm điểm gãy, xem tầng nào có hàng đợi tăng trước (USE), sửa, đo lại.</li>
          <li>Chạy soak test vài giờ ở mức mục tiêu để bắt GC, rò rỉ bộ nhớ, connection leak.</li>
        </ol>
      ),
      code: K('thresholds', 'dropped_iterations'),
      log: log.app('threshold fail → exit code 99 → CI chặn release'),
    },
    (st) => {
      st.table = {
        title: 'Tiêu chí đạt',
        tone: 'ok',
        rows: [
          ['p99', '< 250 ms'],
          ['lỗi', '< 0,1%'],
          ['dropped_iterations', '0'],
          ['mục tiêu', `≤ ${Math.round(cap * 0.75)} req/s/instance`],
        ],
        hl: [2],
      };
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Năng lực {c} worker × 20 ms = {cap} req/s, nhưng độ trễ dựng đứng từ ~90% và vượt trần thì hàng đợi tăng mãi. Little's law (L =
            λW) để kiểm tra chéo số liệu. Đọc percentile và histogram, không đọc trung bình, không lấy trung bình các p99. Closed model bỏ sót
            đúng những request chậm (coordinated omission); dùng open model.
          </p>
          <p>
            Thử trong <b>Inputs</b>: đổi mô hình tải closed ↔ open; tăng RPS lên 360 để thấy đuôi sự cố kéo dài 18 s; giảm còn 4 worker để
            thấy closed model che giấu quá tải; tắt “khựng 2 s” để thấy hai mô hình trùng nhau.
          </p>
        </>
      ),
      code: Q('# Sau một lần', 'thời gian xả'),
      log: log.ok(`kết luận: closed p99=${fmt(res.closed.p99)} · open p99=${fmt(res.open.p99)}`),
    },
    (st) => {
      st.hist = histOf(mine, `Histogram cả bài test (${model})`);
      st.table = { title: `k6 summary · ${model}`, tone: passMine ? 'ok' : 'danger', rows: reportRows(mine), hl: [3] };
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function RampChart({ s }: { s: S }) {
  const X0 = 90;
  const W = 410;
  const B = 495;
  const H = 200;
  const MAXR = 1.1;
  const MAXMS = 250;
  const x = (rho: number) => X0 + (W * rho) / MAXR;
  const y = (ms: number) => B - (H * Math.min(ms, MAXMS)) / MAXMS;
  const pts = s.ramp;
  const path = (k: 'mean' | 'p99') => pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.rho).toFixed(1)},${y(p[k]).toFixed(1)}`).join(' ');
  const clipped = pts.find((p) => p.p99 > MAXMS);
  return (
    <g>
      <Label x={40} y={258} size={15} weight={700}>
        Độ trễ theo mức sử dụng ρ
      </Label>
      <g className="tone-app">
        <line x1={300} x2={320} y1={253} y2={253} style={{ stroke: 'var(--tone)', strokeWidth: 2.5 }} />
      </g>
      <Label x={325} y={258} size={12}>
        TB
      </Label>
      <g className="tone-danger">
        <line x1={360} x2={380} y1={253} y2={253} style={{ stroke: 'var(--tone)', strokeWidth: 2.5 }} />
      </g>
      <Label x={385} y={258} size={12}>
        p99
      </Label>
      {[0, 50, 100, 150, 200, 250].map((v) => (
        <g key={v}>
          <line x1={X0} x2={X0 + W} y1={y(v)} y2={y(v)} style={{ stroke: 'var(--line-2)', strokeWidth: 0.6, opacity: v ? 0.5 : 1 }} />
          <Label x={X0 - 6} y={y(v) + 4} size={11} anchor="end" tone="muted" mono>
            {v}
          </Label>
        </g>
      ))}
      <Label x={X0 - 6} y={287} size={11} anchor="end" tone="muted" mono>
        ms
      </Label>
      {[0, 0.25, 0.5, 0.75, 1].map((v) => (
        <Label key={v} x={x(v)} y={512} size={11} anchor="middle" tone="muted" mono>
          {Math.round(v * 100)}%
        </Label>
      ))}
      <Label x={x(1.1)} y={512} size={12} anchor="end" tone="muted">
        ρ
      </Label>
      <g className="tone-danger">
        <line x1={x(1)} x2={x(1)} y1={B - H} y2={B} style={{ stroke: 'var(--tone)', strokeDasharray: '4 3', opacity: 0.7 }} />
      </g>
      <Label x={x(1) + 4} y={480} size={11} tone="danger">
        trần
      </Label>
      {pts.length > 1 && (
        <>
          <path d={path('mean')} className="tone-app" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.5 }} />
          <path d={path('p99')} className="tone-danger" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.5 }} />
        </>
      )}
      {pts.map((p, i) => (
        <g key={i}>
          <circle cx={x(p.rho)} cy={y(p.mean)} r={i === s.rampHl ? 6 : 4} className="tone-app" style={{ fill: 'var(--tone)' }} />
          <circle cx={x(p.rho)} cy={y(p.p99)} r={i === s.rampHl ? 6 : 4} className="tone-danger" style={{ fill: 'var(--tone)' }} />
        </g>
      ))}
      {clipped && (
        <Label x={x(clipped.rho) - 8} y={B - H + 14} size={11} anchor="end" tone="danger" mono>
          ↑ {Math.round(clipped.mean)} / {Math.round(clipped.p99)} ms
        </Label>
      )}
    </g>
  );
}

function TimelineChart({ s }: { s: S }) {
  const tl = s.tl!;
  const X0 = 90;
  const W = 420;
  const TOP = 285;
  const BOT = 420;
  const lg = (ms: number) => Math.log10(Math.max(10, ms));
  const y = (ms: number) => BOT - ((BOT - TOP) * (lg(ms) - 1)) / (Math.log10(60000) - 1);
  const x = (sec: number) => X0 + (W * sec) / TEST_T;
  const maxSent = Math.max(1, ...tl.sent);
  const line = (lat: number[], upto: number) => {
    let d = '';
    let pen = false;
    for (let i = 0; i < upto; i++) {
      if (!lat[i]) {
        pen = false;
        continue;
      }
      d += `${pen ? 'L' : 'M'}${x(i + 0.5).toFixed(1)},${y(lat[i]).toFixed(1)} `;
      pen = true;
    }
    return d;
  };
  return (
    <g>
      <Label x={40} y={258} size={15} weight={700}>
        Độ trễ max mỗi giây (thang log)
      </Label>
      {tl.other && (
        <>
          <g className="tone-dns">
            <line x1={330} x2={352} y1={253} y2={253} style={{ stroke: 'var(--tone)', strokeWidth: 2, strokeDasharray: '4 3' }} />
          </g>
          <Label x={357} y={258} size={12}>
            mô hình còn lại
          </Label>
        </>
      )}
      {[10, 100, 1000, 10000].map((v) => (
        <g key={v}>
          <line x1={X0} x2={X0 + W} y1={y(v)} y2={y(v)} style={{ stroke: 'var(--line-2)', strokeWidth: 0.6, opacity: 0.5 }} />
          <Label x={X0 - 6} y={y(v) + 4} size={11} anchor="end" tone="muted" mono>
            {v >= 1000 ? `${v / 1000}s` : `${v}ms`}
          </Label>
        </g>
      ))}
      <rect x={x(STALL[0])} y={TOP} width={x(STALL[1]) - x(STALL[0])} height={490 - TOP} className="tone-danger" style={{ fill: 'var(--tone-bg)', opacity: tl.stall && tl.upto > 20 ? 0.9 : 0 }} />
      <path d={line(tl.lat, tl.upto)} className="tone-app" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.2 }} />
      {tl.other && <path d={line(tl.other.lat, TEST_T)} className="tone-dns" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 1.8, strokeDasharray: '4 3' }} />}
      {tl.sent.slice(0, tl.upto).map((n, i) => (
        <rect key={i} x={x(i) + 0.8} y={490 - (50 * n) / maxSent} width={W / TEST_T - 1.6} height={(50 * n) / maxSent} className="tone-kernel" style={{ fill: 'var(--tone)', opacity: 0.55 }} />
      ))}
      <line x1={X0} x2={X0 + W} y1={490} y2={490} style={{ stroke: 'var(--line-2)' }} />
      <Label x={X0 - 6} y={470} size={11} anchor="end" tone="kernel" mono>
        gửi/s
      </Label>
      {[0, 10, 20, 30, 40, 50, 60].map((v) => (
        <Label key={v} x={x(v)} y={507} size={11} anchor="middle" tone="muted" mono>
          {v === 60 ? '60s' : v}
        </Label>
      ))}
    </g>
  );
}


function HistChart({ h }: { h: Hist }) {
  const X0 = 566;
  const SW = 46;
  const BW = 36;
  const B = 480;
  const H = 160;
  const n = h.counts.reduce((a, b) => a + b, 0) || 1;
  const hh = (k: number) => (k ? Math.max(2, (H * Math.log10(1 + k)) / Math.log10(1 + n)) : 0);
  return (
    <g>
      <Label x={560} y={258} size={15} weight={700}>
        {h.title}
      </Label>
      <Label x={560} y={279} size={12} mono>
        {h.line}
      </Label>
      {h.counts.map((k, i) => {
        const tone: Tone = i >= 4 ? 'danger' : i >= 2 ? 'kernel' : 'ok';
        return (
          <g key={i} className={`tone-${tone}`}>
            <rect x={X0 + i * SW} y={B - hh(k)} width={BW} height={hh(k)} rx={3} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', transition: 'all var(--dur)' }} />
            {k > 0 && (
              <text x={X0 + i * SW + BW / 2} y={B - hh(k) - 5} textAnchor="middle" fontSize={10} className="mono">
                {k / n >= 0.0995 ? `${Math.round((k / n) * 100)}%` : `${((k / n) * 100).toFixed(1)}%`}
              </text>
            )}
          </g>
        );
      })}
      <line x1={X0 - 4} x2={X0 + 8 * SW} y1={B} y2={B} style={{ stroke: 'var(--line-2)' }} />
      {BUCKET_TXT.map((t, i) => (
        <text key={t} x={X0 + i * SW + BW / 2} y={B + 16} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
          {t}
        </text>
      ))}
      <Label x={560} y={520} size={11} tone="muted">
        chiều cao cột theo thang log để thấy phần đuôi
      </Label>
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const c = Number(inputs.workers ?? 8);
  const slotW = c >= 16 ? 15 : c >= 8 ? 30 : 40;
  const shownQ = Math.min(s.queue, 9);
  return (
    <Stage label="Load test: hàng đợi, percentile và coordinated omission">
      <Box x={16} y={14} w={250} h={200} title={s.gen.title} sub={s.gen.sub} tone={s.gen.tone} active={!!s.flow}>
        {s.gen.lines.map((t, i) => (
          <Label key={i} x={12} y={66 + i * 22} size={13} mono={i === 0}>
            {t}
          </Label>
        ))}
        <Label x={12} y={186} size={12} tone="muted">
          đo: lúc gửi → lúc nhận xong
        </Label>
      </Box>
      <Wire from={[266, 110]} to={[318, 110]} tone={s.flow?.tone ?? 'muted'} active={!!s.flow} arrow="end" />
      {s.flow && <Packet key="flow" x={292} y={140} layers={[{ text: s.flow.text, tone: s.flow.tone }]} />}

      <Box x={318} y={14} w={360} h={200} title="product-api" sub={`${c} worker · ~20 ms CPU / request`} tone={s.stallNow ? 'danger' : 'kernel'} active={s.busy > 0}>
        <Slots
          x={12}
          y={70}
          slotW={26}
          slotH={24}
          capacity={9}
          tone="kernel"
          label={`hàng đợi: ${s.queue}`}
          items={Array.from({ length: shownQ }, (_, i) => ({ id: `q${i}`, text: '', tone: (s.queue > 20 ? 'danger' : 'kernel') as Tone }))}
        />
        {s.queue > 9 && (
          <Label x={286} y={87} size={12} mono tone="danger">
            +{s.queue - 9}
          </Label>
        )}
        <Slots
          x={12}
          y={130}
          slotW={slotW}
          slotH={24}
          capacity={c}
          tone="app"
          label={`worker bận: ${s.busy}/${c}`}
          items={Array.from({ length: s.busy }, (_, i) => ({ id: `w${i}`, text: s.stallNow ? '⏸' : '', tone: (s.stallNow ? 'danger' : 'app') as Tone }))}
        />
        <Label x={12} y={186} size={12} mono tone={s.stallNow ? 'danger' : 'muted'}>
          {s.rhoText}
        </Label>
        {s.stallNow && <Pill x={238} y={172} text="GC dừng 2 s" tone="danger" solid />}
      </Box>

      <Html x={694} y={14} w={250} h={210}>
        <MiniTable
          title={s.table.title}
          tone={s.table.tone}
          head={s.table.rows[0]?.length === 3 ? s.table.rows[0] : ['', '']}
          rows={s.table.rows[0]?.length === 3 ? s.table.rows.slice(1) : s.table.rows}
          highlight={s.table.rows[0]?.length === 3 ? s.table.hl.map((i) => i - 1) : s.table.hl}
        />
      </Html>

      {s.part === 'ramp' ? <RampChart s={s} /> : s.tl && <TimelineChart s={s} />}
      {s.hist ? (
        <HistChart h={s.hist} />
      ) : (
        <Label x={750} y={380} size={14} anchor="middle" tone="muted">
          histogram xuất hiện khi có số đo
        </Label>
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần load test đúng cách</h2>
      <p>
        “Service chịu được bao nhiêu?” là câu hỏi về <b>độ trễ ở mức tải</b>, không phải về throughput tối đa. Một load test sai cho ra con số
        đẹp (p99 40 ms) rồi production chậm 2 s vào đúng ngày khuyến mãi. Ba lỗi hay gặp nhất: đọc trung bình thay vì percentile, không thấy
        điểm gãy vì tăng tải quá thô, và để công cụ đo tự bỏ qua request chậm (coordinated omission).
      </p>

      <h2>Cách hoạt động: hàng đợi quyết định độ trễ</h2>
      <ul>
        <li>
          Năng lực = số worker / thời gian xử lý. 8 worker × 20 ms → 400 req/s. Mức sử dụng ρ = λ / năng lực.
        </li>
        <li>
          Thời gian chờ tăng theo ρ / (1 − ρ) (trực giác M/M/1): 50% → 1×, 90% → 9×, 97,5% → 39× thời gian xử lý. Nhiều worker làm đường cong
          phẳng lâu hơn nhưng bức tường ở ρ → 1 vẫn còn.
        </li>
        <li>λ ≥ năng lực: hàng đợi tăng (λ − năng lực) request mỗi giây, mãi mãi. Không có “độ trễ ổn định” để đo.</li>
        <li>
          <b>Little's law</b> L = λ·W: 300 req/s × 50 ms = 15 request đồng thời. Dùng để định cỡ pool/thread và để kiểm tra chéo số liệu
          (closed model: N = X·(R + Z)).
        </li>
        <li>Sau một lần khựng D giây ở mức ρ, backlog λ·D cần ≈ D·ρ/(1−ρ) giây để xả: ρ = 0,75 → 6 s, ρ = 0,9 → 18 s.</li>
      </ul>

      <h2>Closed model và open model</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Closed model (VU)</th>
            <th>Open model (arrival rate)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Cách gửi</td>
            <td>N người dùng ảo, gửi → chờ response → nghỉ → gửi tiếp</td>
            <td>Bắt đầu request theo lịch (λ/giây), mặc kệ response</td>
          </tr>
          <tr>
            <td>Công cụ</td>
            <td>k6 <code>vus</code>/<code>constant-vus</code>, JMeter thread group, Locust, ab, wrk</td>
            <td>k6 <code>constant-arrival-rate</code>, <code>ramping-arrival-rate</code>, wrk2 <code>-R</code>, Gatling open injection, Vegeta</td>
          </tr>
          <tr>
            <td>Server khựng 2 s</td>
            <td>Chỉ N request bị chậm; công cụ ngừng gửi → p99 đẹp giả tạo</td>
            <td>λ×2 request dồn lại, backlog xả nhiều giây → p99 thật</td>
          </tr>
          <tr>
            <td>Vượt năng lực</td>
            <td>Có thể bão hoà và chậm; tốc độ phát tự giảm khi phải chờ response, nên có thể che tải đến thực tế</td>
            <td>Hàng đợi phình, thấy ngay hệ quá tải</td>
          </tr>
          <tr>
            <td>Hợp với</td>
            <td>Hệ có số người dùng cố định thật (worker nội bộ, batch client)</td>
            <td>API công khai, web: người dùng đến độc lập nhau</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp &amp; hiểu nhầm</h2>
      <ul>
        <li>Báo “avg 25 ms” trong khi p99 800 ms. Trung bình không mô tả ai cả.</li>
        <li>Lấy trung bình p99 của các pod, các cửa sổ thời gian, các bài test. Phải gộp histogram (bucket) rồi mới tính quantile.</li>
        <li>Tăng tải 100 → 200 → 300 → 400 rồi kết luận “gãy ở 400”. Bậc phải dày ở 70–100% năng lực.</li>
        <li>Máy bắn tải yếu: k6 hết CPU hoặc hết VU (<code>dropped_iterations</code> &gt; 0) thì chính nó thành nút cổ chai.</li>
        <li>Gọi một URL duy nhất nằm trọn trong cache; DB rỗng; không warm-up; test 30 giây không thấy GC hay rò rỉ.</li>
        <li>Bấm giờ ở server sau khi đã lấy được worker/connection, bỏ mất thời gian chờ.</li>
        <li>Nghĩ CPU 70% là “còn dư 30%”: với hàng đợi, 70% đã gần đầu gối, nhất là khi tải đến dồn cục.</li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`k6 run -e MODEL=open -e RPS=300 load-test.js     # open model
wrk2 -t4 -c200 -d60s -R300 --latency http://api/   # wrk2: -R là tốc độ cố định, đã sửa CO
# PromQL: p99 gộp mọi pod (gộp bucket trước, quantile sau)
histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))
# Little's law trên dashboard: so 2 đường này
sum(http_inflight_requests)
sum(rate(http_request_duration_seconds_sum[1m]))      # = λ·W
vmstat 1          # cột r: hàng đợi CPU
pidstat -u 1      # CPU từng tiến trình`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/prometheus-grafana">Prometheus &amp; Grafana</a> (histogram, histogram_quantile),{' '}
        <a href="#/lesson/connection-pool">Connection pool</a> và <a href="#/lesson/thread-pool">Thread pool</a> (các hàng đợi bên trong),{' '}
        <a href="#/lesson/slo-alerting">SLO &amp; cảnh báo</a>, <a href="#/lesson/tail-latency">Tail latency</a> (vì sao p99 quan trọng khi
        fan-out), <a href="#/lesson/capacity-estimation">Ước lượng năng lực</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'load-testing',
  section: 'scale',
  order: 733,
  level: 'Middle',
  title: "Load test đúng cách: percentile, Little's law & coordinated omission",
  short: 'Load test',
  summary:
    "Load test báo p99 = 40 ms mà production chậm 2 giây: đọc percentile thay vì trung bình, Little's law nối RPS, độ trễ và số request đồng thời, điểm gãy khi tải gần ngưỡng, và lỗi coordinated omission.",
  code: [
    { name: 'k6', lang: 'text', source: K6, caption: 'Kịch bản k6 (JavaScript): tăng bậc, open model, closed model' },
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Endpoint có 8 worker, histogram độ trễ và gauge inflight' },
    { name: 'queueing.txt', lang: 'text', source: QUEUE, caption: 'Công thức hàng đợi, Little\'s law, thời gian xả backlog' },
  ],
  inputs: [
    {
      key: 'model',
      label: 'Mô hình tải của bài test thứ hai',
      type: 'select',
      options: [
        { value: 'closed', label: 'Closed: N VU, chờ response rồi gửi tiếp' },
        { value: 'open', label: 'Open: gửi theo lịch (arrival rate)' },
      ],
    },
    {
      key: 'rps',
      label: 'RPS mục tiêu',
      type: 'select',
      options: [
        { value: '200', label: '200 req/s' },
        { value: '300', label: '300 req/s' },
        { value: '360', label: '360 req/s' },
      ],
    },
    { key: 'stall', label: 'Server khựng 2 s ở giây 20 (GC/lock)', type: 'toggle' },
    {
      key: 'workers',
      label: 'Số worker (mỗi worker 50 req/s)',
      type: 'select',
      options: [
        { value: '4', label: '4 worker → trần 200 req/s' },
        { value: '8', label: '8 worker → trần 400 req/s' },
        { value: '16', label: '16 worker → trần 800 req/s' },
      ],
    },
  ],
  defaults: { model: 'closed', rps: '300', stall: true, workers: '8' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Máy bắn tải, worker đang chạy, độ trễ TB' },
    { tone: 'kernel', label: 'Hàng đợi, request gửi mỗi giây' },
    { tone: 'danger', label: 'p99, sự cố, quá tải' },
    { tone: 'dns', label: 'Mô hình tải còn lại (để so sánh)' },
  ],
};

export default lesson;
