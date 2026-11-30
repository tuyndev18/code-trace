import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình dữ liệu ---------------- */

type Scen = 'normal' | 'errors' | 'slow';
type Q = 'errors' | 'p99' | 'avg';
type Where = 'req' | 'scrape' | 'query' | 'alert' | 'notify';
type RuleSt = 'inactive' | 'pending' | 'firing';

/** Trạng thái các counter tại một thời điểm (giống hệt những gì /metrics trả về). */
interface Snap {
  t: number;
  total: number;
  err: number;
  /** Bucket cộng dồn theo le = 0.05, 0.1, 0.25, 0.5, 1, 2.5, +Inf. */
  cum: number[];
  sum: number;
}

interface Rule {
  st: RuleSt;
  since: number;
  val: string;
}

interface S {
  t: number;
  app: Snap;
  /** Hai mẫu gần nhất Prometheus đã lưu (mẫu trước, mẫu sau). */
  samples: Snap[];
  scrapes: number;
  pkt: { key: string; at: Where; text: string; tone: Tone } | null;
  hlBucket: number[];
  hlErr: boolean;
  calc: { title: string; lines: string[]; tone: Tone } | null;
  /** Vẽ chart tới thời điểm này (giây); -1 = panel trống. */
  chartUpto: number;
  pts: (number | null)[];
  rules: { err: Rule; lat: Rule };
  am: { status: string; tone: Tone; sent: boolean };
  view: 'tsdb' | 'card';
  graf: 'chart' | 'red';
  red: string[];
  active: string[];
}

const LE = [0.05, 0.1, 0.25, 0.5, 1, 2.5, Infinity];
const LE_TXT = ['0.05', '0.1', '0.25', '0.5', '1', '2.5', '+Inf'];
/** Thời gian "đại diện" của mỗi bucket, chỉ để tính _sum. */
const MID = [0.03, 0.07, 0.15, 0.35, 0.7, 1.6, 3];
/** Mỗi 15 giây có 300 request (20 req/s). Phân bố latency (không cộng dồn). */
const HIST_NORMAL = [150, 105, 36, 7, 2, 0, 0];
const HIST_SLOW = [135, 100, 40, 10, 5, 10, 0];
const PER_TICK = 300;
const ERR_NORMAL = 2;
const ERR_SPIKE = 36;
const INCIDENT_AT = 120;
const FOR_S = 300;
const T_END = 600;

const fmtT = (t: number) => {
  const m = Math.floor(t / 60);
  const s = t % 60;
  if (m === 0) return `${s}s`;
  return s ? `${m}m${s}s` : `${m}m`;
};
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const sec = (x: number) => `${x.toFixed(2)}s`;
const fmtQ = (q: Q, v: number) => (q === 'errors' ? pct(v) : sec(v));

function makeData(scen: Scen) {
  const tick = (k: number) => {
    const inc = scen !== 'normal' && k * 15 >= INCIDENT_AT;
    const hist = inc && scen === 'slow' ? HIST_SLOW : HIST_NORMAL;
    const err = inc && scen === 'errors' ? ERR_SPIKE : ERR_NORMAL;
    return { hist, err };
  };
  const snapAt = (t: number): Snap => {
    const s: Snap = { t, total: 0, err: 0, cum: [0, 0, 0, 0, 0, 0, 0], sum: 0 };
    for (let k = 0; k < t / 15; k++) {
      const { hist, err } = tick(k);
      s.total += PER_TICK;
      s.err += err;
      let c = 0;
      hist.forEach((n, i) => {
        c += n;
        s.cum[i] += c;
        s.sum += n * MID[i];
      });
    }
    s.sum = Math.round(s.sum * 10) / 10;
    return s;
  };
  /** Hiệu giữa hai mẫu cách nhau 1 phút: đúng thứ rate(...[1m]) nhìn thấy. */
  const win = (t: number) => {
    const a = snapAt(Math.max(0, t - 60));
    const b = snapAt(t);
    return {
      total: b.total - a.total,
      err: b.err - a.err,
      cum: b.cum.map((v, i) => v - a.cum[i]),
      sum: b.sum - a.sum,
    };
  };
  return { snapAt, win };
}

/** histogram_quantile: tìm bucket chứa hạng q·N rồi nội suy tuyến tính trong bucket đó. */
function quantile(q: number, cum: number[]) {
  const total = cum[cum.length - 1];
  const rank = q * total;
  let i = cum.findIndex((c) => c >= rank);
  if (i < 0) i = cum.length - 1;
  const lower = i === 0 ? 0 : LE[i - 1];
  const prev = i === 0 ? 0 : cum[i - 1];
  if (!Number.isFinite(LE[i])) return { v: LE[i - 1], i, rank, lower, prev, total };
  const v = lower + ((LE[i] - lower) * (rank - prev)) / Math.max(1, cum[i] - prev);
  return { v, i, rank, lower, prev, total };
}

/* ---------------- Code ---------------- */

const METRICS: CodeFile['variants'] = {
  go: {
    file: 'metrics.go',
    source: `// metrics.go: orders-api (net/http + client_golang)
import "github.com/prometheus/client_golang/prometheus/promauto" «lib»
var httpRequests = promauto.NewCounterVec(prometheus.CounterOpts{ «counter»
	Name: "http_requests_total", «counter»
	Help: "Số request đã xử lý", «counter»
}, []string{"method", "route", "status"}) «counter,labels»
var httpDuration = promauto.NewHistogramVec(prometheus.HistogramOpts{ «hist»
	Name:    "http_request_duration_seconds", «hist»
	Help:    "Thời gian xử lý request", «hist»
	Buckets: []float64{0.05, 0.1, 0.25, 0.5, 1, 2.5}, // "+Inf" tự thêm «hist»
}, []string{"method", "route"}) «hist,labels»

func instrument(route string, next http.Handler) http.Handler { «mw»
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { «mw»
		start := time.Now() «mw»
		rec := &statusRecorder{ResponseWriter: w, status: 200} «mw»
		next.ServeHTTP(rec, r) «mw»
		httpRequests.WithLabelValues(r.Method, route, strconv.Itoa(rec.status)).Inc() «mw,inc»
		httpDuration.WithLabelValues(r.Method, route).Observe(time.Since(start).Seconds()) // vào đúng bucket «mw,observe»
	}) «mw»
}

func main() {
	mux := http.NewServeMux()
	// route = mẫu "/orders/{id}", KHÔNG dùng r.URL.Path «route»
	mux.Handle("GET /orders/{id}", instrument("/orders/{id}", http.HandlerFunc(getOrder))) «route»
	mux.Handle("GET /metrics", promhttp.Handler()) // text exposition format «expose»
	http.ListenAndServe(":3000", mux)
}
`,
  },
  node: {
    file: 'metrics.ts',
    source: `// metrics.ts: orders-api (Express + prom-client)
import client from "prom-client"; «lib»
const httpRequests = new client.Counter({ «counter»
  name: "http_requests_total", «counter»
  help: "Số request đã xử lý", «counter»
  labelNames: ["method", "route", "status"], «counter,labels»
}); «counter»
const httpDuration = new client.Histogram({ «hist»
  name: "http_request_duration_seconds", «hist»
  help: "Thời gian xử lý request", «hist»
  labelNames: ["method", "route"], «hist,labels»
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5],   // "+Inf" tự thêm «hist»
}); «hist»

app.use((req, res, next) => { «mw»
  const end = httpDuration.startTimer(); «mw»
  res.on("finish", () => { «mw»
    const route = req.route?.path ?? "unmatched"; // "/orders/:id", KHÔNG dùng req.url «mw,route»
    httpRequests.inc({ method: req.method, route, status: res.statusCode }); «mw,inc»
    end({ method: req.method, route });            // observe(giây) vào đúng bucket «mw,observe»
  }); «mw»
  next(); «mw»
}); «mw»

app.get("/metrics", async (req, res) => { «expose»
  res.set("Content-Type", client.register.contentType); «expose»
  res.end(await client.register.metrics());      // text exposition format «expose»
}); «expose»
`,
  },
  java: {
    file: 'MetricsFilter.java',
    source: `// MetricsFilter.java: orders-api (Spring Boot + Micrometer → Prometheus)
// dependency micrometer-registry-prometheus; Spring Boot vốn tự đo http.server.requests, «lib»
// ở đây viết tay để thấy bên trong
@Component
class MetricsFilter extends OncePerRequestFilter {
  private final MeterRegistry registry;
  MetricsFilter(MeterRegistry registry) { this.registry = registry; }

  @Override
  protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain) «mw»
      throws ServletException, IOException { «mw»
    Timer.Sample sample = Timer.start(registry); «mw»
    chain.doFilter(req, res); «mw»
    // mẫu "/orders/{id}", KHÔNG dùng req.getRequestURI() «mw,route»
    String route = String.valueOf(req.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE)); «mw,route»
    Counter.builder("http_requests").description("Số request đã xử lý") // → http_requests_total «counter,mw»
        .tags("method", req.getMethod(), "route", route, "status", String.valueOf(res.getStatus())) «counter,labels,mw»
        .register(registry).increment(); «counter,mw,inc»
    sample.stop(Timer.builder("http_request_duration").description("Thời gian xử lý request") «hist,mw»
        .tags("method", req.getMethod(), "route", route) «hist,labels,mw»
        .serviceLevelObjectives(Duration.ofMillis(50), Duration.ofMillis(100), Duration.ofMillis(250), «hist»
            Duration.ofMillis(500), Duration.ofSeconds(1), Duration.ofMillis(2500)) // "+Inf" tự thêm «hist»
        .register(registry)); // observe(giây) vào _seconds_bucket «hist,mw,observe»
  }
}
// application.yml: management.endpoints.web.exposure.include: prometheus «expose»
//   → GET /actuator/prometheus trả text exposition format «expose»
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: orders-api (ASP.NET Core + prometheus-net)
using Prometheus; «lib»
var httpRequests = Metrics.CreateCounter("http_requests_total", "Số request đã xử lý", «counter»
    new CounterConfiguration { LabelNames = ["method", "route", "status"] }); «counter,labels»
var httpDuration = Metrics.CreateHistogram("http_request_duration_seconds", "Thời gian xử lý request", «hist»
    new HistogramConfiguration { «hist»
        LabelNames = ["method", "route"], «hist,labels»
        Buckets = [0.05, 0.1, 0.25, 0.5, 1, 2.5], // "+Inf" tự thêm «hist»
    }); «hist»
var app = WebApplication.CreateBuilder(args).Build();

app.Use(async (ctx, next) => { // (prometheus-net có sẵn app.UseHttpMetrics() làm việc này) «mw»
    var sw = Stopwatch.StartNew(); «mw»
    await next(); «mw»
    // mẫu "/orders/{id}", KHÔNG dùng ctx.Request.Path «mw,route»
    var route = (ctx.GetEndpoint() as RouteEndpoint)?.RoutePattern.RawText ?? "unmatched"; «mw,route»
    httpRequests.WithLabels(ctx.Request.Method, route, ctx.Response.StatusCode.ToString()).Inc(); «mw,inc»
    httpDuration.WithLabels(ctx.Request.Method, route).Observe(sw.Elapsed.TotalSeconds); // vào đúng bucket «mw,observe»
}); «mw»

app.MapMetrics(); // GET /metrics: text exposition format «expose»
`,
  },
  rust: {
    file: 'metrics.rs',
    source: `// metrics.rs: orders-api (axum + prometheus crate)
use prometheus::{register_histogram_vec, register_int_counter_vec, HistogramVec, IntCounterVec, TextEncoder}; «lib»
static HTTP_REQUESTS: LazyLock<IntCounterVec> = LazyLock::new(|| register_int_counter_vec!( «counter»
    "http_requests_total", "Số request đã xử lý", «counter»
    &["method", "route", "status"]).unwrap()); «counter,labels»
static HTTP_DURATION: LazyLock<HistogramVec> = LazyLock::new(|| register_histogram_vec!( «hist»
    "http_request_duration_seconds", "Thời gian xử lý request", «hist»
    &["method", "route"], «hist,labels»
    vec![0.05, 0.1, 0.25, 0.5, 1.0, 2.5]).unwrap()); // "+Inf" tự thêm «hist»

async fn track(req: Request, next: Next) -> Response { «mw»
    let method = req.method().to_string(); «mw»
    // mẫu "/orders/{id}", KHÔNG dùng req.uri().path() «mw,route»
    let route = req.extensions().get::<MatchedPath>().map_or("unmatched".to_owned(), |p| p.as_str().to_owned()); «mw,route»
    let timer = HTTP_DURATION.with_label_values(&[&method, &route]).start_timer(); «mw»
    let res = next.run(req).await; «mw»
    HTTP_REQUESTS.with_label_values(&[&method, &route, res.status().as_str()]).inc(); «mw,inc»
    timer.observe_duration(); // observe(giây) vào đúng bucket «mw,observe»
    res «mw»
} «mw»

async fn metrics() -> String { «expose»
    TextEncoder::new().encode_to_string(&prometheus::gather()).unwrap() // text exposition format «expose»
} «expose»
// Router::new().route("/orders/{id}", get(order)).route_layer(from_fn(track)).route("/metrics", get(metrics))
`,
  },
};

const PROM_YML = `# prometheus.yml
global:
  scrape_interval: 15s          # cứ 15s kéo /metrics một lần
  evaluation_interval: 15s      # cứ 15s chạy lại các alert rule
scrape_configs:
  - job_name: orders-api
    static_configs:
      - targets: ["orders-api:3000"]   # GET http://orders-api:3000/metrics
rule_files: ["alerts.yml"]
alerting:
  alertmanagers:
    - static_configs: [{ targets: ["alertmanager:9093"] }]

# alerts.yml
groups:
  - name: orders-api
    rules:
      - alert: HighErrorRate
        expr: |
          sum(rate(http_requests_total{status=~"5.."}[1m]))
            / sum(rate(http_requests_total[1m])) > 0.05
        for: 5m                 # phải đúng liên tục 5 phút mới firing
        labels: { severity: page }
        annotations: { summary: "Tỉ lệ lỗi {{ $value | humanizePercentage }}" }
      - alert: HighLatencyP99
        expr: |
          histogram_quantile(0.99,
            sum by (le) (rate(http_request_duration_seconds_bucket[1m]))) > 1
        for: 5m
        labels: { severity: page }

# alertmanager.yml
route:
  group_by: [alertname, job]
  group_wait: 30s               # gom các alert cùng nhóm rồi mới gửi
  repeat_interval: 4h           # còn firing thì 4 giờ nhắc lại một lần
  receiver: oncall
receivers:
  - name: oncall
    slack_configs: [{ channel: "#oncall-orders" }]
    pagerduty_configs: [{ routing_key: "<secret>" }]
`;

const QUERIES = `# Dashboard "orders-api": mỗi panel là một câu PromQL
# Rate: số request mỗi giây (counter → tốc độ)
sum(rate(http_requests_total[1m]))

# Errors: tỉ lệ request lỗi 5xx
sum(rate(http_requests_total{status=~"5.."}[1m]))
  / sum(rate(http_requests_total[1m]))

# Duration: p99 tính từ bucket của histogram
histogram_quantile(0.99,
  sum by (le) (rate(http_request_duration_seconds_bucket[1m])))

# Latency trung bình: dễ đánh lừa, chỉ để so sánh
rate(http_request_duration_seconds_sum[1m])
  / rate(http_request_duration_seconds_count[1m])

// dashboard.json (rút gọn): một panel time series
{
  "type": "timeseries",
  "title": "orders-api · p99 latency",
  "datasource": { "type": "prometheus", "uid": "prom-main" },
  "targets": [{ "expr": "histogram_quantile(0.99, sum by (le) (…))", "legendFormat": "p99" }],
  "fieldConfig": { "defaults": { "unit": "s",
    "thresholds": { "steps": [{ "color": "green" }, { "color": "red", "value": 1 }] } } },
  "options": { "legend": { "displayMode": "list" } }
}
`;

const Q_LINES: Record<Q, string> = { errors: 'queries.promql:5-7', p99: 'queries.promql:9-11', avg: 'queries.promql:13-15' };
const Q_TITLE: Record<Q, string> = { errors: 'tỉ lệ lỗi 5xx', p99: 'p99 latency', avg: 'latency trung bình' };
const SCEN_TXT: Record<Scen, string> = { normal: 'bình thường', errors: 'lỗi 5xx tăng vọt', slow: 'một phần request chậm' };

/* ---------------- Build ---------------- */

function build(inputs: Record<string, unknown>) {
  const scen = (['normal', 'errors', 'slow'].includes(String(inputs.scenario)) ? inputs.scenario : 'slow') as Scen;
  const query = (['errors', 'p99', 'avg'].includes(String(inputs.query)) ? inputs.query : 'p99') as Q;
  const { snapAt, win } = makeData(scen);

  const valueAt = (q: Q, t: number) => {
    const w = win(t);
    if (q === 'errors') return w.err / w.total;
    if (q === 'avg') return w.sum / w.total;
    return quantile(0.99, w.cum).v;
  };
  const pts: (number | null)[] = [];
  for (let t = 0; t <= T_END; t += 15) pts.push(t < 60 ? null : valueAt(query, t));

  const errCond = (t: number) => t >= 60 && valueAt('errors', t) > 0.05;
  const latCond = (t: number) => t >= 60 && valueAt('p99', t) > 1;
  const firstTrue = (cond: (t: number) => boolean) => {
    for (let t = 60; t <= T_END; t += 15) if (cond(t)) return t;
    return -1;
  };
  const errStart = firstTrue(errCond);
  const latStart = firstTrue(latCond);
  const ruleAt = (start: number, t: number, val: string): Rule => {
    if (start < 0 || t < start) return { st: 'inactive', since: 0, val };
    return { st: t - start >= FOR_S ? 'firing' : 'pending', since: start, val };
  };
  const rulesAt = (t: number) => ({
    err: ruleAt(errStart, t, pct(valueAt('errors', t))),
    lat: ruleAt(latStart, t, sec(valueAt('p99', t))),
  });
  const incident = scen !== 'normal';
  const relStart = scen === 'errors' ? errStart : latStart;
  const relName = scen === 'errors' ? 'HighErrorRate' : 'HighLatencyP99';
  const tFire = relStart + FOR_S;

  const evalCalc = (t: number): S['calc'] => {
    const ev = valueAt('errors', t);
    const lv = valueAt('p99', t);
    const st: RuleSt = incident ? ruleAt(relStart, t, '').st : 'inactive';
    return {
      title: `Đánh giá rule lúc t = ${fmtT(t)}`,
      tone: st === 'firing' ? 'danger' : st === 'pending' ? 'kernel' : 'ok',
      lines: [
        `HighErrorRate:  ${pct(ev).padStart(6)} > 5%  → ${ev > 0.05 ? 'ĐÚNG' : 'sai'}`,
        `HighLatencyP99: ${sec(lv).padStart(6)} > 1s  → ${lv > 1 ? 'ĐÚNG' : 'sai'}`,
        incident ? `${relName} đúng liên tục từ t = ${fmtT(relStart)}` : 'không rule nào đúng ở lần đánh giá nào',
        incident ? `for: 5m → chỉ firing nếu còn đúng tới t = ${fmtT(tFire)}` : 'for: 5m chưa bắt đầu đếm',
        `→ ${incident ? relName : 'cả hai rule'}: ${st}${st === 'pending' ? ` (${fmtT(t - relStart)} / 5m)` : ''}`,
      ],
    };
  };

  const empty: Snap = { t: 0, total: 0, err: 0, cum: [0, 0, 0, 0, 0, 0, 0], sum: 0 };
  const r = recorder<S>({
    t: 0,
    app: empty,
    samples: [],
    scrapes: 0,
    pkt: null,
    hlBucket: [],
    hlErr: false,
    calc: null,
    chartUpto: -1,
    pts,
    rules: { err: { st: 'inactive', since: 0, val: '—' }, lat: { st: 'inactive', since: 0, val: '—' } },
    am: { status: 'chờ alert', tone: 'muted', sent: false },
    view: 'tsdb',
    graf: 'chart',
    red: [],
    active: [],
  });
  const s = r.state;
  const scrape = (t: number) => {
    s.t = t;
    s.app = snapAt(t);
    s.samples = [snapAt(Math.max(0, t - 15)), snapAt(t)];
    s.scrapes = t / 15;
  };

  /* ---------- 1. Thiết lập ---------- */
  r.step(
    {
      title: 'Bốn thành phần của hệ thống metrics',
      note: (
        <>
          <p>
            <b>orders-api</b> tự đếm và đo trong RAM, rồi phơi ra ở đường dẫn <code>/metrics</code>. <b>Prometheus</b> cứ 15 giây{' '}
            <b>chủ động kéo</b> (pull/scrape) số liệu đó về, lưu thành time series. <b>Grafana</b> hỏi Prometheus bằng PromQL để vẽ biểu đồ.{' '}
            <b>Alertmanager</b> nhận cảnh báo từ Prometheus và gửi tới người trực.
          </p>
          <p>
            Metrics là <b>con số tổng hợp</b>: "20 request/giây, 0.7% lỗi, p99 = 0.46s". Rất rẻ để lưu lâu dài và rất hợp để vẽ, cảnh báo.
            Nhưng nó không kể chi tiết từng request: đó là việc của log và trace.
          </p>
          <p className="muted">Kịch bản đang chọn: {SCEN_TXT[scen]}. Panel Grafana vẽ: {Q_TITLE[query]}.</p>
        </>
      ),
      code: 'metrics:@lib',
      log: log.os('prometheus: loaded config, 1 target (orders-api:3000)'),
    },
    () => {
      s.active = ['app', 'prom', 'graf', 'am'];
    },
  );

  r.step(
    {
      title: 'Khai báo Counter và Histogram',
      note: (
        <>
          <p>
            <b>Counter</b> <code>http_requests_total</code> chỉ có một thao tác: <b>tăng</b>. Nó đếm tổng số request kể từ khi tiến trình
            chạy, chia theo label <code>method</code>, <code>route</code>, <code>status</code>.
          </p>
          <p>
            <b>Histogram</b> <code>http_request_duration_seconds</code> thực chất là một <b>chùm counter</b>: mỗi bucket <code>le</code>{' '}
            ("less or equal") đếm số request có thời gian ≤ ngưỡng đó, cộng thêm <code>_sum</code> (tổng giây) và <code>_count</code>. Không
            lưu từng giá trị, nên tốn bộ nhớ cố định dù có một tỉ request.
          </p>
        </>
      ),
      code: 'metrics:@counter,@hist',
      log: log.app('metrics: registered 2 metrics'),
    },
    () => {
      s.active = ['app'];
    },
  );

  r.step(
    {
      title: '15 giây đầu: 300 request được đo',
      note: (
        <>
          <p>
            Middleware bấm giờ khi request vào. Khi response xong, nó tăng counter với đúng bộ label, và{' '}
            <code>observe()</code> thời gian vào histogram: một request 0.08s làm tăng các bucket <code>le="0.1"</code>,{' '}
            <code>le="0.25"</code>, … <code>le="+Inf"</code> (bucket là <b>cộng dồn</b>).
          </p>
          <p>
            Chú ý dòng lấy <code>route</code>: label lấy <b>mẫu đường dẫn</b> <code>/orders/:id</code> (hay <code>/orders/{'{id}'}</code>), không lấy URL thật{' '}
            <code>/orders/8812</code>. Lý do sẽ thấy ở cuối bài.
          </p>
        </>
      ),
      code: 'metrics:@mw',
      log: log.app('orders-api: 300 requests (t=0→15s)'),
    },
    () => {
      s.t = 15;
      s.app = snapAt(15);
      s.pkt = { key: 'req1', at: 'req', text: 'POST /orders ×300', tone: 'app' };
      s.active = ['app'];
    },
  );

  const a15 = snapAt(15);
  r.step(
    {
      title: 'GET /metrics trả về văn bản thuần',
      note: (
        <>
          <p>
            Ai gọi <code>GET /metrics</code> cũng nhận được trạng thái hiện tại của mọi counter, dạng text (Prometheus exposition format):
            mỗi dòng là <code>tên{'{'}label{'}'} giá trị</code>. Bạn có thể tự <code>curl localhost:3000/metrics</code> để xem.
          </p>
          <p>
            App <b>không gửi</b> số liệu đi đâu cả, cũng không cần biết Prometheus ở đâu. Endpoint này chỉ đọc RAM nên rất rẻ.
          </p>
        </>
      ),
      code: 'metrics:@expose',
      log: log.net('GET /metrics → 200 text/plain; version=0.0.4'),
    },
    () => {
      s.pkt = null;
      s.calc = {
        title: 'curl orders-api:3000/metrics',
        tone: 'app',
        lines: [
          '# TYPE http_requests_total counter',
          `http_requests_total{status="200",…} ${a15.total - a15.err}`,
          `http_requests_total{status="500",…} ${a15.err}`,
          '# TYPE http_request_duration_seconds histogram',
          `…_bucket{le="0.05"} ${a15.cum[0]}   …_bucket{le="0.1"} ${a15.cum[1]}`,
          `…_bucket{le="0.25"} ${a15.cum[2]}   …   …_bucket{le="+Inf"} ${a15.cum[6]}`,
          `…_sum ${a15.sum}   …_count ${a15.total}`,
        ],
      };
      s.active = ['app', 'calc'];
    },
  );

  /* ---------- 2. Scrape & TSDB ---------- */
  r.step(
    {
      title: 'Prometheus scrape lần đầu (t = 15s)',
      note: (
        <>
          <p>
            Đến chu kỳ, Prometheus gọi <code>GET http://orders-api:3000/metrics</code>, parse từng dòng và lưu mỗi dòng thành một{' '}
            <b>mẫu</b> (sample): cặp <code>(timestamp, giá trị float64)</code>.
          </p>
          <p>
            Đây là mô hình <b>pull</b>. Prometheus biết danh sách target (cấu hình tĩnh hoặc service discovery của Kubernetes), nên nếu app
            chết thì scrape thất bại và metric <code>up{'{'}job="orders-api"{'}'}</code> thành 0: bản thân việc "không lấy được số" cũng là tín
            hiệu.
          </p>
        </>
      ),
      code: 'prometheus.yml:2-3,5-8',
      log: log.net('prometheus → orders-api: GET /metrics (scrape #1, 2.1ms)'),
    },
    () => {
      s.calc = null;
      scrape(15);
      s.pkt = { key: 'scr1', at: 'scrape', text: 'scrape', tone: 'net' };
      s.active = ['app', 'prom'];
    },
  );

  r.step(
    {
      title: 'Cứ 15 giây một mẫu: time series hình thành',
      note: (
        <>
          <p>
            t = 30s, 45s, 60s: thêm ba lần scrape. Mỗi tổ hợp <b>tên metric + bộ label</b> là một <b>time series</b> riêng: chuỗi mẫu xếp
            theo thời gian. Bảng bên phải chỉ hiện 4 series, thực tế mỗi bucket <code>le</code>, mỗi <code>status</code>, mỗi{' '}
            <code>route</code> đều là một series.
          </p>
          <p>
            TSDB của Prometheus nén rất tốt (khoảng 1–2 byte mỗi mẫu) vì timestamp đều đặn và giá trị thay đổi ít. Mặc định giữ 15 ngày.
          </p>
        </>
      ),
      code: 'prometheus.yml:3',
      log: [log.net('scrape #2 t=30s, #3 t=45s, #4 t=60s'), log.os('tsdb: head block 130 series')],
    },
    () => {
      scrape(60);
      s.pkt = { key: 'scr4', at: 'scrape', text: 'scrape', tone: 'net' };
      s.active = ['prom'];
    },
  );

  const a60 = snapAt(60);
  r.step(
    {
      title: 'Giá trị counter thô vô nghĩa → dùng rate()',
      note: (
        <>
          <p>
            "<code>http_requests_total</code> = {a60.total}" chẳng nói lên gì: nó chỉ là tổng từ lúc app khởi động. Câu hỏi hữu ích là{' '}
            <b>tăng nhanh cỡ nào</b>. <code>rate(x[1m])</code> lấy các mẫu trong cửa sổ 1 phút gần nhất, tính độ tăng chia cho thời gian.
          </p>
          <p>
            rate() còn tự xử lý <b>counter reset</b>: khi app restart, counter về 0; rate() thấy giá trị giảm thì hiểu là reset và cộng bù,
            không ra số âm. Vì vậy <b>luôn rate() trước rồi mới sum()</b>, không làm ngược lại.
          </p>
        </>
      ),
      code: 'queries.promql:2-3',
      log: log.app('query: sum(rate(http_requests_total[1m])) = 20'),
    },
    () => {
      s.pkt = null;
      s.calc = {
        title: 'PromQL: rate()',
        tone: 'net',
        lines: [
          'sum(rate(http_requests_total[1m]))',
          `mẫu trong cửa sổ [0s, 60s]: 15s → ${snapAt(15).total}, …, 60s → ${a60.total}`,
          `độ tăng = ${a60.total} − ${snapAt(15).total} = ${a60.total - snapAt(15).total} trong 45s`,
          `→ ${(a60.total - snapAt(15).total) / 45} request/giây`,
          '(rate ngoại suy ra cả cửa sổ 60s; increase() = rate × 60)',
        ],
      };
      s.active = ['prom', 'calc'];
    },
  );

  /* ---------- 3. Sự cố ---------- */
  r.step(
    {
      title: incident ? 't = 2m: sự cố bắt đầu' : 't = 2m: hệ thống vẫn khoẻ',
      note:
        scen === 'errors' ? (
          <>
            <p>
              Connection pool tới Postgres bị cạn. Khoảng <b>12%</b> request trả <code>500</code>. Counter{' '}
              <code>{'{status="500"}'}</code> bắt đầu tăng nhanh hơn hẳn (36 thay vì 2 mỗi 15 giây).
            </p>
            <p>Latency vẫn bình thường: request lỗi trả về nhanh. Chỉ nhìn latency sẽ không thấy sự cố này.</p>
          </>
        ) : scen === 'slow' ? (
          <>
            <p>
              API đối tác vận chuyển bắt đầu chậm. Khoảng <b>5%</b> request phải chờ nó và mất 1–2.5 giây; 95% còn lại vẫn nhanh. Bucket{' '}
              <code>le="2.5"</code> bắt đầu nhận request, trong khi <code>le="1"</code> đứng yên.
            </p>
            <p>Không có request nào lỗi. Chỉ nhìn tỉ lệ lỗi sẽ không thấy sự cố này.</p>
          </>
        ) : (
          <p>
            Không có sự cố: 20 req/s, ~0.7% lỗi, phần lớn request dưới 100ms. Đổi Inputs → <b>Kịch bản</b> sang "lỗi 5xx" hoặc "chậm" để xem
            cảnh báo hoạt động.
          </p>
        ),
      code: 'metrics:@inc,@observe',
      log: incident
        ? log.warn(scen === 'errors' ? 'orders-api: pg pool exhausted → 500' : 'orders-api: shipping API slow (1–2.5s)')
        : log.app('orders-api: 20 req/s, healthy'),
    },
    () => {
      s.calc = null;
      scrape(150);
      s.hlErr = scen === 'errors';
      s.pkt = { key: 'req2', at: 'req', text: incident ? (scen === 'errors' ? '500 ×36/15s' : 'chậm 1–2.5s') : 'POST /orders', tone: incident ? 'danger' : 'app' };
      s.active = ['app'];
    },
  );

  // Phép tính PromQL cho câu truy vấn đã chọn, tại t = 3m
  const T_Q = 180;
  const w = win(T_Q);
  const qv = quantile(0.99, w.cum);
  const calcLines: string[] =
    query === 'errors'
      ? [
          'sum(rate(…{status=~"5.."}[1m])) / sum(rate(…[1m]))',
          `trong 1 phút gần nhất: ${w.err} request 5xx / ${w.total} request`,
          `rate lỗi = ${(w.err / 60).toFixed(2)}/s, rate tổng = ${w.total / 60}/s`,
          `→ tỉ lệ lỗi = ${pct(w.err / w.total)}  (ngưỡng cảnh báo 5%)`,
        ]
      : query === 'p99'
        ? [
            'histogram_quantile(0.99, sum by (le)(rate(…_bucket[1m])))',
            `bucket 1 phút qua (cộng dồn): ${w.cum.slice(2, 6).map((c, i) => `le=${LE_TXT[i + 2]}:${c}`).join(' ')}`,
            `hạng p99 = 0.99 × ${qv.total} = ${qv.rank.toFixed(0)} → rơi vào bucket le=${LE_TXT[qv.i]}`,
            `nội suy: ${qv.lower} + (${qv.rank.toFixed(0)} − ${qv.prev}) / (${w.cum[qv.i]} − ${qv.prev}) × ${(LE[qv.i] - qv.lower).toFixed(2)}`,
            `→ p99 ≈ ${sec(qv.v)}  (ngưỡng cảnh báo 1s)`,
          ]
        : [
            'rate(…_sum[1m]) / rate(…_count[1m])',
            `1 phút qua: tổng thời gian ${w.sum.toFixed(1)}s cho ${w.total} request`,
            `→ trung bình = ${sec(w.sum / w.total)}`,
            `(cùng dữ liệu đó, p99 = ${sec(qv.v)})`,
          ];

  r.step(
    {
      title: `t = 3m: PromQL tính ${Q_TITLE[query]}`,
      note:
        query === 'p99' ? (
          <>
            <p>
              Prometheus không có từng giá trị latency, chỉ có số đếm theo bucket. <code>histogram_quantile</code> tìm request thứ{' '}
              <b>99%</b> nằm ở bucket nào, rồi <b>giả định phân bố đều</b> trong bucket để nội suy. Kết quả là <b>ước lượng</b>: độ chính
              xác phụ thuộc cách bạn chọn biên bucket (nên có một biên đúng bằng SLO, ở đây là 1s).
            </p>
            <p>
              <code>sum by (le)</code> cộng bucket của mọi instance trước khi tính quantile, nên p99 là của <b>toàn bộ service</b>. Đó là lý
              do histogram tốt hơn Summary (Summary tính quantile sẵn trong từng pod, không cộng được).
            </p>
          </>
        ) : query === 'errors' ? (
          <p>
            Tỉ lệ lỗi = tốc độ request 5xx chia tốc độ tổng. Regex <code>=~"5.."</code> gom mọi mã 5xx. Không chia cho tổng thì con số "3
            lỗi/giây" không nói được là nhiều hay ít: 3/s trên 20 req/s là thảm hoạ, trên 5.000 req/s là bình thường.
          </p>
        ) : (
          <p>
            Latency trung bình = tổng số giây (<code>_sum</code>) chia số request (<code>_count</code>), cả hai đều là counter nên phải
            rate() trước. Dễ tính, nhưng nhìn kết quả bên dưới và so với p99.
          </p>
        ),
      code: Q_LINES[query],
      log: log.app(`query @3m: ${Q_TITLE[query]} = ${fmtQ(query, valueAt(query, T_Q))}`),
    },
    () => {
      s.pkt = null;
      scrape(T_Q);
      s.hlBucket = query === 'p99' ? [qv.i] : [];
      s.hlErr = query === 'errors';
      s.calc = { title: `PromQL: ${Q_TITLE[query]}`, tone: 'net', lines: calcLines };
      s.active = ['prom', 'calc'];
    },
  );

  const avg3 = w.sum / w.total;
  r.step(
    {
      title: 'Vì sao nhìn p99 chứ không nhìn trung bình',
      note: (
        <>
          <p>
            Cùng một phút dữ liệu: trung bình <b>{sec(avg3)}</b>, p99 <b>{sec(qv.v)}</b>.{' '}
            {scen === 'slow'
              ? 'Trung bình chỉ nhích nhẹ và vẫn "trông ổn", trong khi cứ 100 người dùng thì có hơn 1 người chờ trên 2 giây.'
              : 'Trung bình bị kéo về phía đông đảo request nhanh nên luôn đẹp hơn trải nghiệm thật của nhóm chậm nhất.'}
          </p>
          <p>
            Một trang gọi 20 API: nếu mỗi API có 1% request chậm thì <b>18%</b> lượt tải trang dính ít nhất một lời gọi chậm (1 − 0.99²⁰).
            Người dùng cảm nhận được phần đuôi, nên SLO và cảnh báo latency nên đặt trên p95/p99.
          </p>
        </>
      ),
      code: 'queries.promql:9-15',
      log: log.app(`@3m avg=${sec(avg3)} p99=${sec(qv.v)}`),
    },
    () => {
      s.hlBucket = [qv.i];
      s.calc = {
        title: 'Trung bình vs p99 (cùng 1 phút)',
        tone: scen === 'slow' ? 'danger' : 'net',
        lines: [
          `${w.total} request trong phút 2m→3m`,
          `trung bình = _sum / _count = ${w.sum.toFixed(1)} / ${w.total} = ${sec(avg3)}`,
          `p99        = histogram_quantile(0.99, …)   = ${sec(qv.v)}`,
          `p50        = histogram_quantile(0.5, …)    = ${sec(quantile(0.5, w.cum).v)}`,
          scen === 'slow' ? '→ trung bình che mất 5% request chậm!' : '→ p99 luôn ≥ trung bình; đuôi mới là điều đáng lo',
        ],
      };
      s.active = ['calc', 'app'];
    },
  );

  /* ---------- 4. Grafana ---------- */
  r.step(
    {
      title: 'Grafana hỏi Prometheus và vẽ panel',
      note: (
        <>
          <p>
            Mỗi panel trong dashboard lưu một câu PromQL (JSON bên trái). Khi bạn mở dashboard, Grafana gọi{' '}
            <code>/api/v1/query_range</code> với <code>start</code>, <code>end</code>, <code>step=15s</code>: Prometheus chạy câu query
            tại <b>từng mốc</b> thời gian và trả về một dãy điểm. Grafana chỉ việc nối các điểm thành đường.
          </p>
          <p>
            Grafana <b>không lưu</b> metrics; nó là lớp hiển thị. Đường kẻ đỏ là threshold khai báo trong <code>fieldConfig</code>.
          </p>
        </>
      ),
      code: 'queries.promql:17-26',
      log: log.net(`grafana → prometheus: query_range step=15s (${Q_TITLE[query]})`),
    },
    () => {
      s.hlBucket = [];
      s.hlErr = false;
      s.calc = null;
      s.chartUpto = T_Q;
      s.pkt = { key: 'q1', at: 'query', text: 'query', tone: 'dns' };
      s.active = ['prom', 'graf'];
    },
  );

  /* ---------- 5. Alert ---------- */
  r.step(
    {
      title: 'Prometheus đánh giá alert rule mỗi 15 giây',
      note: incident ? (
        <>
          <p>
            Song song với scrape, Prometheus chạy các <b>alert rule</b> mỗi <code>evaluation_interval</code>. Từ t = {fmtT(relStart)}, biểu
            thức của <b>{relName}</b> đúng. Nhưng rule có <code>for: 5m</code>, nên alert chỉ chuyển sang <b>PENDING</b>, chưa báo ai.
          </p>
          <p>
            <code>for</code> chống báo động giả: một đợt tăng vọt 30 giây (deploy, GC dài, một client retry dồn dập) sẽ tự hết trước khi kịp
            đánh thức ai lúc 3 giờ sáng.
          </p>
        </>
      ) : (
        <p>
          Prometheus chạy hai rule mỗi 15 giây. Cả hai biểu thức đều <b>sai</b> (tỉ lệ lỗi {pct(valueAt('errors', T_Q))} &lt; 5%, p99{' '}
          {sec(valueAt('p99', T_Q))} &lt; 1s), nên alert ở trạng thái <b>inactive</b>. Không có gì được gửi đi.
        </p>
      ),
      code: scen === 'errors' ? 'prometheus.yml:18-22' : scen === 'slow' ? 'prometheus.yml:25-29' : 'prometheus.yml:4,18-29',
      log: incident ? log.warn(`rule ${relName}: inactive → pending (since ${fmtT(relStart)})`) : log.ok('rules: 2 inactive'),
    },
    () => {
      s.pkt = null;
      s.rules = rulesAt(T_Q);
      s.calc = evalCalc(T_Q);
      s.active = ['rules', 'prom', 'calc'];
    },
  );

  r.step(
    {
      title: incident ? 't = 5m: vẫn pending, đang đếm' : 't = 5m: vẫn yên ổn',
      note: incident ? (
        <p>
          Biểu thức vẫn đúng ở mọi lần đánh giá. Alert đã pending {fmtT(300 - relStart)} / 5m. Nếu chỉ một lần đánh giá ra sai (sự cố tự hết),
          alert quay về inactive và đồng hồ <code>for</code> bắt đầu lại từ đầu.
        </p>
      ) : (
        <p>
          Panel tiếp tục vẽ, rule tiếp tục đánh giá, mọi thứ dưới ngưỡng. Hệ thống metrics tốt là hệ thống <b>im lặng</b> khi không có gì
          cần người can thiệp.
        </p>
      ),
      code: incident ? 'prometheus.yml:22' : 'prometheus.yml:4',
      log: incident ? log.warn(`${relName}: pending ${fmtT(300 - relStart)}/5m`) : log.ok('rules: 2 inactive'),
    },
    () => {
      scrape(300);
      s.chartUpto = 300;
      s.rules = rulesAt(300);
      s.calc = evalCalc(300);
      s.active = ['rules', 'graf'];
    },
  );

  if (incident) {
    r.step(
      {
        title: `t = ${fmtT(tFire)}: đủ 5 phút → FIRING`,
        note: (
          <>
            <p>
              Điều kiện đúng liên tục đủ 5 phút. Alert chuyển sang <b>FIRING</b> và Prometheus gửi nó (kèm label <code>severity=page</code>,
              annotation <code>summary</code>) tới Alertmanager. Từ giờ nó gửi lại alert này ở mỗi lần đánh giá để Alertmanager biết nó
              còn đang cháy.
            </p>
            <p>
              Tổng thời gian từ lúc sự cố bắt đầu tới lúc firing ≈ <b>{fmtT(tFire - INCIDENT_AT)}</b> = độ trễ của cửa sổ rate + <code>for</code>.
              Đó là cái giá của việc chống báo động giả.
            </p>
          </>
        ),
        code: 'prometheus.yml:10-12,22-24',
        log: log.warn(`ALERT ${relName} firing → alertmanager:9093`),
      },
      () => {
        scrape(tFire);
        s.chartUpto = tFire;
        s.rules = rulesAt(tFire);
        s.calc = evalCalc(tFire);
        s.pkt = { key: 'al1', at: 'alert', text: 'alert', tone: 'danger' };
        s.am = { status: 'gom nhóm 30s', tone: 'kernel', sent: false };
        s.active = ['rules', 'am'];
      },
    );
    r.step(
      {
        title: 'Alertmanager gom nhóm rồi gọi người trực',
        note: (
          <>
            <p>
              Alertmanager chờ <code>group_wait: 30s</code> để gom các alert cùng nhóm (ví dụ 20 pod cùng báo lỗi) thành <b>một</b> thông báo,
              rồi gửi tới Slack và PagerDuty. Nó còn lo <b>dedup</b> (Prometheus gửi lại mỗi 15s nhưng bạn chỉ nhận 1 tin),{' '}
              <b>silence</b> (tắt tạm khi đang bảo trì) và <b>inhibit</b> (cluster sập thì khỏi báo từng service).
            </p>
            <p>Khi biểu thức hết đúng, alert chuyển về resolved và Alertmanager gửi tin "đã ổn".</p>
          </>
        ),
        code: 'prometheus.yml:33-41',
        log: log.net('alertmanager → slack #oncall-orders, pagerduty: 1 alert'),
      },
      () => {
        s.t = tFire + 30;
        s.pkt = { key: 'nt1', at: 'notify', text: 'Slack + PagerDuty', tone: 'danger' };
        s.am = { status: 'đã gửi on-call', tone: 'danger', sent: true };
        s.active = ['am'];
      },
    );
  } else {
    r.step(
      {
        title: 'Alertmanager không có việc gì làm',
        note: (
          <p>
            Không alert nào firing nên Alertmanager im lặng. Nếu có, nó sẽ gom nhóm (<code>group_wait</code>), chống trùng và gửi tới Slack,
            PagerDuty theo cây <code>route</code>. Đổi kịch bản sang "lỗi 5xx" hoặc "chậm" để xem hành trình pending → firing → thông báo.
          </p>
        ),
        code: 'prometheus.yml:33-41',
        log: log.ok('alertmanager: 0 active alerts'),
      },
      () => {
        scrape(480);
        s.chartUpto = 480;
        s.rules = rulesAt(480);
        s.calc = evalCalc(480);
        s.active = ['am'];
      },
    );
  }

  const vEnd = valueAt(query, T_END);
  r.step(
    {
      title: 't = 10m: dashboard đầy đủ',
      note: (
        <>
          <p>
            Panel {Q_TITLE[query]} hiện giá trị <b>{fmtQ(query, vEnd)}</b>.{' '}
            {query === 'avg' && scen === 'slow'
              ? 'Đường trung bình nằm sát đáy, cách xa ngưỡng 1s, dù alert p99 đang firing. Một dashboard chỉ có latency trung bình sẽ khiến bạn nghĩ "mọi thứ ổn".'
              : query === 'errors' && scen === 'slow'
                ? 'Tỉ lệ lỗi phẳng lì vì không request nào lỗi, chúng chỉ chậm. Cần nhìn cả Errors lẫn Duration.'
                : query === 'p99' && scen === 'errors'
                  ? 'p99 vẫn đẹp vì request lỗi trả về nhanh. Cần nhìn cả Errors lẫn Duration.'
                  : incident
                    ? 'Đường vượt ngưỡng ngay sau khi sự cố bắt đầu; độ trễ nhỏ đến từ cửa sổ rate 1 phút.'
                    : 'Đường phẳng, dưới ngưỡng.'}
          </p>
          <p>Thử đổi Inputs → <b>Truy vấn</b> để vẽ cùng dữ liệu bằng câu PromQL khác.</p>
        </>
      ),
      code: Q_LINES[query],
      log: log.app(`panel "${Q_TITLE[query]}" @10m = ${fmtQ(query, vEnd)}`),
    },
    () => {
      scrape(T_END);
      s.calc = null;
      s.chartUpto = T_END;
      s.rules = rulesAt(T_END);
      s.pkt = { key: 'q2', at: 'query', text: 'query', tone: 'dns' };
      s.active = ['graf'];
    },
  );

  /* ---------- 6. RED / USE ---------- */
  const wEnd = win(T_END);
  r.step(
    {
      title: 'RED: ba panel cho mỗi service',
      note: (
        <>
          <p>
            Với mỗi service phục vụ request, dashboard tối thiểu theo phương pháp <b>RED</b>: <b>R</b>ate (bao nhiêu request/giây),{' '}
            <b>E</b>rrors (bao nhiêu % lỗi), <b>D</b>uration (p50/p99 mất bao lâu). Ba câu PromQL đầu file <code>queries.promql</code> chính là
            RED.
          </p>
          <p>
            Hai sự cố trong bài này mỗi cái chỉ lộ ra ở <b>một</b> trong ba chỉ số. Thiếu một panel là mù một loại sự cố.
          </p>
        </>
      ),
      code: 'queries.promql:1-11',
      log: log.app('dashboard: RED panels'),
    },
    () => {
      s.pkt = null;
      s.graf = 'red';
      s.red = [`${wEnd.total / 60} req/s`, pct(wEnd.err / wEnd.total), `p99 ${sec(quantile(0.99, wEnd.cum).v)}`];
      s.active = ['graf'];
    },
  );

  r.step(
    {
      title: 'USE: cho tài nguyên (CPU, pool, đĩa)',
      note: (
        <>
          <p>
            RED nhìn từ phía người dùng. Khi RED báo xấu, bạn đào xuống tài nguyên bằng <b>USE</b>: <b>U</b>tilization (bận bao nhiêu %),{' '}
            <b>S</b>aturation (bao nhiêu việc đang <i>xếp hàng</i> chờ), <b>E</b>rrors. Saturation thường báo động sớm nhất: CPU 70% vẫn ổn,
            nhưng 30 request đang chờ connection pool thì không.
          </p>
          <p>
            Metric tài nguyên đến từ <b>exporter</b>: <code>node_exporter</code> (máy), <code>postgres_exporter</code>, kube-state-metrics…
            Prometheus scrape chúng y như scrape app.
          </p>
        </>
      ),
      code: 'prometheus.yml:5-8',
      log: log.app('node_exporter, postgres_exporter: 2 targets thêm'),
    },
    () => {
      s.calc = {
        title: 'USE: ví dụ PromQL',
        tone: 'hw',
        lines: [
          'U  1 - avg(rate(node_cpu_seconds_total{mode="idle"}[1m]))',
          'S  node_load1 / count(node_cpu_seconds_total{mode="idle"})',
          'S  pg_pool_waiting_clients        (đang chờ connection)',
          'E  rate(node_network_receive_errs_total[5m])',
          'Disk: predict_linear(node_filesystem_avail_bytes[6h], 4*3600) < 0',
        ],
      };
      s.active = ['calc'];
    },
  );

  /* ---------- 7. Cardinality ---------- */
  r.step(
    {
      title: 'Bẫy cardinality: thêm label user_id',
      note: (
        <>
          <p>
            Một ngày ai đó muốn "xem latency theo từng user" và thêm <code>user_id</code> vào danh sách label. Mỗi giá trị label mới
            tạo ra một <b>time series mới</b>, và số series là <b>tích</b> số giá trị của mọi label.
          </p>
          <p>
            130 series nhân 50.000 user thành 6,5 triệu series. Mỗi series đang hoạt động tốn vài KB RAM trong head block của Prometheus:
            hàng chục GB, query chậm như rùa, cuối cùng Prometheus bị OOM-kill. Đúng lúc cần nó nhất.
          </p>
        </>
      ),
      code: 'metrics:@labels',
      log: [log.warn('prometheus_tsdb_head_series: 130 → 6.5M'), log.warn('prometheus: OOMKilled (memory 24GiB)')],
    },
    () => {
      s.calc = null;
      s.graf = 'chart';
      s.view = 'card';
      s.active = ['prom'];
    },
  );

  r.step(
    {
      title: 'Cách sửa: label phải có tập giá trị nhỏ và cố định',
      note: (
        <>
          <p>
            Quy tắc: chỉ dùng label có <b>ít giá trị, biết trước</b> (method, route dạng mẫu, status class, region). Những thứ không giới hạn
            như <code>user_id</code>, <code>order_id</code>, email, URL thật, message lỗi đầy đủ <b>không bao giờ</b> làm label.
          </p>
          <p>
            Muốn biết "user 8812 chậm vì sao" thì đó là câu hỏi cho <b>log và trace</b>, nơi mỗi sự kiện mang đủ chi tiết (bài{' '}
            <a href="#/lesson/logging-tracing">Logging & tracing</a>). Metrics trả lời "hệ thống có ổn không", log/trace trả lời "vì sao".
          </p>
        </>
      ),
      code: 'metrics:@route',
      log: log.ok('series quay về 130'),
    },
    () => {
      s.view = 'tsdb';
      s.active = ['prom', 'app'];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            App đếm trong RAM (counter, histogram) → Prometheus <b>pull</b> mỗi 15s thành time series → PromQL biến counter thành tốc độ bằng{' '}
            <code>rate()</code> và ước lượng p99 từ bucket bằng <code>histogram_quantile</code> → Grafana vẽ → rule có <code>for</code> lọc
            báo động giả → Alertmanager gom nhóm và gọi người trực.
          </p>
          <p>
            Thử: kịch bản <b>chậm</b> + truy vấn <b>trung bình</b> để thấy trung bình che giấu sự cố; kịch bản <b>lỗi 5xx</b> + truy vấn{' '}
            <b>p99</b> để thấy vì sao cần đủ cả RED.
          </p>
        </>
      ),
      log: log.ok('done'),
    },
    () => {
      s.pkt = null;
      s.active = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const PKT_AT: Record<Where, [number, number]> = {
  req: [140, 316],
  scrape: [290, 150],
  query: [670, 150],
  alert: [757, 430],
  notify: [865, 316],
};

const RULE_TONE: Record<RuleSt, Tone> = { inactive: 'ok', pending: 'kernel', firing: 'danger' };

function ruleText(r: Rule, t: number) {
  if (r.st === 'pending') return `pending ${fmtT(Math.max(0, t - r.since))}`;
  return r.st;
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const a = s.active;
  const query = (['errors', 'p99', 'avg'].includes(String(inputs.query)) ? inputs.query : 'p99') as Q;
  const scen = (['normal', 'errors', 'slow'].includes(String(inputs.scenario)) ? inputs.scenario : 'slow') as Scen;

  /* --- App --- */
  const app = s.app;
  const total = Math.max(1, app.cum[6]);
  const BX = 20;
  const BY = 66;

  /* --- Chart --- */
  const GX = 700;
  const GY = 66;
  const px0 = GX + 46;
  const px1 = GX + 226;
  const py0 = GY + 58;
  const py1 = GY + 186;
  const ymax = query === 'errors' ? 0.15 : 2.5;
  const thr = query === 'errors' ? 0.05 : 1;
  const X = (t: number) => px0 + ((px1 - px0) * t) / T_END;
  const Y = (v: number) => py1 - ((py1 - py0) * Math.min(v, ymax)) / ymax;
  const shown = s.pts
    .map((v, i) => ({ t: i * 15, v }))
    .filter((p) => p.v != null && p.t <= s.chartUpto) as { t: number; v: number }[];
  const last = shown[shown.length - 1];
  const fmtAxis = (v: number) => (query === 'errors' ? `${Math.round(v * 100)}%` : `${v}s`);

  return (
    <Stage label="Prometheus scrape metrics, Grafana vẽ, Alertmanager cảnh báo">
      <Label x={20} y={30} size={16} weight={700}>
        Metrics: pull mỗi 15s → PromQL → dashboard → alert
      </Label>
      <Label x={20} y={52} size={14} tone="muted" mono>
        t = {fmtT(s.t)}
      </Label>
      <Label x={940} y={30} size={13} tone={scen === 'normal' ? 'ok' : 'danger'} anchor="end">
        kịch bản: {SCEN_TXT[scen]}
      </Label>

      {/* App */}
      <Box x={BX} y={BY} w={240} h={230} title="orders-api :3000" sub="counter trong RAM (prom-client)" tone="app" active={a.includes('app')}>
        <text x={12} y={60} className="label mono" fontSize={11}>
          {'requests{status="200"}'}
        </text>
        <text x={228} y={60} className="label mono" fontSize={11} textAnchor="end">
          {app.total - app.err}
        </text>
        <text x={12} y={78} className={`label mono ${s.hlErr ? 'tone-danger tone-text' : ''}`} fontSize={11} fontWeight={s.hlErr ? 700 : 400}>
          {'requests{status="500"}'}
        </text>
        <text x={228} y={78} className={`label mono ${s.hlErr ? 'tone-danger tone-text' : ''}`} fontSize={11} fontWeight={s.hlErr ? 700 : 400} textAnchor="end">
          {app.err}
        </text>
        <text x={12} y={102} className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
          duration_bucket theo le (cộng dồn)
        </text>
        {LE_TXT.map((le, i) => {
          const h = app.cum[6] ? (80 * app.cum[i]) / total : 0;
          const hl = s.hlBucket.includes(i);
          const tone: Tone = hl ? 'danger' : 'app';
          return (
            <g key={le}>
              <rect x={12 + i * 31} y={110} width={25} height={80} rx={3} style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '3 3' }} />
              <rect
                className={`tone-${tone}`}
                x={12 + i * 31}
                y={190 - h}
                width={25}
                height={h}
                rx={3}
                style={{ fill: hl ? 'var(--tone)' : 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.4, transition: 'all .4s' }}
              />
              <text x={24.5 + i * 31} y={204} textAnchor="middle" className="label mono" fontSize={10}>
                {le}
              </text>
              <text x={24.5 + i * 31} y={219} textAnchor="middle" className="label mono" fontSize={9} style={{ fill: hl ? 'var(--c-danger)' : 'var(--muted)' }}>
                {app.cum[i]}
              </text>
            </g>
          );
        })}
      </Box>

      <Wire from={[320, 165]} to={[260, 165]} tone="net" arrow="end" active={s.pkt?.at === 'scrape'} />

      {/* Prometheus */}
      <Box
        x={320}
        y={BY}
        w={320}
        h={230}
        title="Prometheus :9090"
        sub={s.view === 'card' ? 'TSDB · head series: 6 500 000 !' : `TSDB · ${s.scrapes} lần scrape · 130 series`}
        tone={s.view === 'card' ? 'danger' : 'net'}
        active={a.includes('prom')}
      />
      <Html x={330} y={BY + 48} w={300} h={176}>
        {s.view === 'tsdb' ? (
          <MiniTable
            tone="net"
            head={['time series', 'mẫu trước · mẫu mới']}
            rows={
              s.samples.length
                ? [
                    ['requests{status=200}', `${s.samples[0].total - s.samples[0].err} · ${s.samples[1].total - s.samples[1].err}`],
                    ['requests{status=500}', `${s.samples[0].err} · ${s.samples[1].err}`],
                    ['bucket{le="1"}', `${s.samples[0].cum[4]} · ${s.samples[1].cum[4]}`],
                    ['bucket{le="+Inf"}', `${s.samples[0].cum[6]} · ${s.samples[1].cum[6]}`],
                  ]
                : []
            }
            highlight={s.hlErr ? [1] : s.hlBucket.includes(4) || s.hlBucket.includes(5) ? [2] : []}
            empty="(chưa scrape lần nào)"
          />
        ) : (
          <MiniTable
            tone="danger"
            head={['label', 'số giá trị → series']}
            rows={[
              ['method × route', '2 × 5 = 10'],
              ['status + bucket', '10 × 13 = 130'],
              ['+ user_id', '× 50 000'],
              ['tổng series', '6 500 000'],
            ]}
            highlight={[2, 3]}
          />
        )}
      </Html>

      <Wire from={[640, 165]} to={[700, 165]} tone="dns" arrow="start" active={s.pkt?.at === 'query'} />

      {/* Grafana */}
      <Box x={GX} y={GY} w={240} h={230} title="Grafana" sub={s.graf === 'red' ? 'dashboard RED' : `panel: ${Q_TITLE[query]}`} tone="dns" active={a.includes('graf')}>
        {s.graf === 'chart' ? (
          <>
            <text x={40} y={py0 - GY + 4} textAnchor="end" className="label mono" fontSize={9} style={{ fill: 'var(--muted)' }}>
              {fmtAxis(ymax)}
            </text>
            <text x={40} y={Y(thr) - GY + 3} textAnchor="end" className="label mono" fontSize={9} style={{ fill: 'var(--c-danger)' }}>
              {fmtAxis(thr)}
            </text>
            <text x={40} y={py1 - GY + 3} textAnchor="end" className="label mono" fontSize={9} style={{ fill: 'var(--muted)' }}>
              0
            </text>
            <text x={46} y={200} className="label mono" fontSize={9} style={{ fill: 'var(--muted)' }}>
              0
            </text>
            <text x={136} y={200} textAnchor="middle" className="label mono" fontSize={9} style={{ fill: 'var(--muted)' }}>
              5m
            </text>
            <text x={226} y={200} textAnchor="end" className="label mono" fontSize={9} style={{ fill: 'var(--muted)' }}>
              10m
            </text>
            {s.chartUpto >= 0 && last ? (
              <text x={12} y={220} className={`label tone-${RULE_TONE[last.v > thr ? 'firing' : 'inactive']} tone-text`} fontSize={13}>
                giá trị hiện tại: {fmtQ(query, last.v)}
              </text>
            ) : (
              <text x={12} y={220} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
                (chưa mở dashboard)
              </text>
            )}
          </>
        ) : (
          <>
            {['Rate', 'Errors', 'Duration'].map((n, i) => (
              <g key={n}>
                <text x={14} y={78 + i * 48} className="label" fontSize={15} fontWeight={700}>
                  {n}
                </text>
                <Pill
                  x={226 - ((s.red[i] ?? '').length * 6.7 + 14)}
                  y={63 + i * 48}
                  text={s.red[i] ?? ''}
                  tone={i === 1 && scen === 'errors' ? 'danger' : i === 2 && scen === 'slow' ? 'danger' : 'ok'}
                  solid
                />
              </g>
            ))}
          </>
        )}
      </Box>
      {s.graf === 'chart' && (
        <g>
          <line x1={px0} x2={px0} y1={py0} y2={py1} style={{ stroke: 'var(--line-2)' }} />
          <line x1={px0} x2={px1} y1={py1} y2={py1} style={{ stroke: 'var(--line-2)' }} />
          <line x1={px0} x2={px1} y1={Y(thr)} y2={Y(thr)} style={{ stroke: 'var(--c-danger)', strokeDasharray: '5 4', opacity: 0.8 }} />
          {scen !== 'normal' && (
            <line x1={X(INCIDENT_AT)} x2={X(INCIDENT_AT)} y1={py0} y2={py1} style={{ stroke: 'var(--muted)', strokeDasharray: '2 4' }} />
          )}
          {shown.length > 1 && (
            <polyline
              points={shown.map((p) => `${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`).join(' ')}
              style={{ fill: 'none', stroke: 'var(--c-dns)', strokeWidth: 2.2, strokeLinejoin: 'round' }}
            />
          )}
          {last && <circle cx={X(last.t)} cy={Y(last.v)} r={3.5} style={{ fill: 'var(--c-dns)' }} />}
        </g>
      )}

      {/* PromQL / tính toán */}
      <Box x={20} y={336} w={460} h={190} title={s.calc?.title ?? 'PromQL'} tone={s.calc?.tone ?? 'muted'} active={a.includes('calc')} dashed={!s.calc}>
        {s.calc ? (
          s.calc.lines.map((ln, i) => (
            <text
              key={i}
              x={12}
              y={50 + i * 19}
              className={`label mono ${ln.startsWith('→') ? `tone-${s.calc!.tone === 'muted' ? 'net' : s.calc!.tone} tone-text` : ''}`}
              fontSize={11}
              fontWeight={ln.startsWith('→') ? 700 : 400}
            >
              {ln}
            </text>
          ))
        ) : (
          <text x={12} y={56} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
            (nơi hiện phép tính của câu truy vấn)
          </text>
        )}
      </Box>

      {/* Alert rules */}
      <Wire from={[560, 296]} to={[560, 336]} tone="net" dashed />
      <Box x={500} y={336} w={230} h={190} title="Alert rules" sub="trong Prometheus · eval 15s" tone="kernel" active={a.includes('rules')}>
        {(
          [
            ['HighErrorRate', s.rules.err, '5xx / total > 5%'],
            ['HighLatencyP99', s.rules.lat, 'p99 > 1s'],
          ] as [string, Rule, string][]
        ).map(([name, rule, cond], i) => {
          const pt = ruleText(rule, s.t);
          return (
            <g key={name}>
              <text x={12} y={68 + i * 64} className="label" fontSize={13} fontWeight={700}>
                {name}
              </text>
              <Pill x={218 - (pt.length * 6.7 + 14)} y={54 + i * 64} text={pt} tone={RULE_TONE[rule.st]} solid={rule.st !== 'inactive'} />
              <text x={12} y={88 + i * 64} className="label mono" fontSize={10} style={{ fill: 'var(--muted)' }}>
                {cond} · now {rule.val}
              </text>
            </g>
          );
        })}
      </Box>

      <Wire from={[730, 430]} to={[790, 430]} tone="danger" arrow="end" dashed active={s.pkt?.at === 'alert'} />

      {/* Alertmanager */}
      <Box x={790} y={336} w={150} h={190} title="Alertmanager" sub=":9093" tone={s.am.sent ? 'danger' : 'muted'} active={a.includes('am')}>
        <Pill x={12} y={52} text={s.am.status} tone={s.am.tone} solid={s.am.tone !== 'muted'} />
        <text x={12} y={102} className="label mono" fontSize={10} style={{ fill: 'var(--muted)' }}>
          group_by: alertname
        </text>
        <text x={12} y={130} className={`label ${s.am.sent ? 'tone-danger tone-text' : ''}`} fontSize={13}>
          {s.am.sent ? '✓ ' : '→ '}Slack #oncall
        </text>
        <text x={12} y={152} className={`label ${s.am.sent ? 'tone-danger tone-text' : ''}`} fontSize={13}>
          {s.am.sent ? '✓ ' : '→ '}PagerDuty
        </text>
      </Box>

      {s.pkt && <Packet key={s.pkt.key} x={PKT_AT[s.pkt.at][0]} y={PKT_AT[s.pkt.at][1]} layers={[{ text: s.pkt.text, tone: s.pkt.tone }]} />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Metrics trả lời câu hỏi gì?</h2>
      <p>
        Ba trụ cột quan sát hệ thống trả lời ba câu hỏi khác nhau. <b>Metrics</b>: "hệ thống có khoẻ không, khoẻ đến mức nào?" (con số tổng hợp
        theo thời gian, rẻ, giữ được lâu, dùng để vẽ và cảnh báo). <b>Logs</b>: "chuyện gì đã xảy ra với request này?". <b>Traces</b>: "request
        này mất thời gian ở đâu khi đi qua nhiều service?" (bài <a href="#/lesson/logging-tracing">Logging & tracing</a>). Khi bị gọi dậy lúc 3
        giờ sáng, metrics cho biết <i>có</i> sự cố và nó lớn cỡ nào; log và trace giúp tìm <i>vì sao</i>.
      </p>

      <h2>Kiến trúc Prometheus</h2>
      <ul>
        <li>
          <b>Pull model</b>: Prometheus tự đi scrape <code>/metrics</code> của từng target theo chu kỳ. Ưu điểm: app không cần biết Prometheus,
          target chết thì <code>up == 0</code> báo ngay, dễ chạy thêm một Prometheus khác để thử nghiệm.
        </li>
        <li>
          <b>Service discovery</b>: trong Kubernetes, Prometheus đọc API server để biết pod nào đang chạy (<code>kubernetes_sd_configs</code>),
          không phải khai báo tay (xem <a href="#/lesson/k8s-architecture">Kiến trúc Kubernetes</a>).
        </li>
        <li>
          <b>Exporter</b>: phần mềm không tự có <code>/metrics</code> (Linux, Postgres, Redis, Nginx) thì chạy kèm một exporter dịch số liệu
          của nó sang định dạng Prometheus.
        </li>
        <li>
          <b>Pushgateway</b>: chỉ dành cho batch job chạy vài giây rồi chết, không kịp chờ scrape. Đừng dùng nó cho service thường.
        </li>
        <li>
          Lưu lâu và nhiều cluster: Thanos, Mimir, VictoriaMetrics nhận dữ liệu qua <code>remote_write</code>.
        </li>
      </ul>

      <h2>Bốn loại metric</h2>
      <table>
        <thead>
          <tr>
            <th>Loại</th>
            <th>Hành vi</th>
            <th>Ví dụ</th>
            <th>Truy vấn điển hình</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Counter</td>
            <td>Chỉ tăng (reset về 0 khi restart)</td>
            <td>request, lỗi, byte đã gửi</td>
            <td>
              <code>rate(x[5m])</code>, <code>increase(x[1h])</code>
            </td>
          </tr>
          <tr>
            <td>Gauge</td>
            <td>Lên xuống tuỳ ý</td>
            <td>RAM, số kết nối, độ dài queue</td>
            <td>
              dùng trực tiếp, <code>avg_over_time</code>, <code>predict_linear</code>
            </td>
          </tr>
          <tr>
            <td>Histogram</td>
            <td>Chùm counter theo bucket + _sum + _count</td>
            <td>latency, kích thước payload</td>
            <td>
              <code>histogram_quantile(0.99, sum by (le)(rate(x_bucket[5m])))</code>
            </td>
          </tr>
          <tr>
            <td>Summary</td>
            <td>Tính quantile sẵn trong app</td>
            <td>latency của một instance</td>
            <td>Không cộng được giữa nhiều pod: tránh dùng cho service nhiều replica</td>
          </tr>
        </tbody>
      </table>

      <h2>PromQL cần nhớ</h2>
      <ul>
        <li>
          <code>rate(x[5m])</code>: tốc độ tăng trung bình mỗi giây trong 5 phút, xử lý counter reset. Cửa sổ nên ≥ 4 lần scrape interval để
          luôn có đủ mẫu. <code>irate</code> chỉ dùng 2 mẫu cuối: nhạy, giật, hợp để soi chứ không hợp để cảnh báo.
        </li>
        <li>
          <b>rate trước, sum sau</b>: <code>sum(rate(x[5m]))</code> đúng; <code>rate(sum(x)[5m])</code> sai vì một pod restart làm tổng tụt xuống
          và rate hiểu nhầm là reset.
        </li>
        <li>
          <code>sum by (route) (...)</code> giữ lại label <code>route</code>, gộp mọi label khác. <code>without (instance)</code> là ngược lại.
        </li>
        <li>
          <code>histogram_quantile</code> chỉ chính xác trong phạm vi một bucket: nếu biên là 0.5 và 1 thì p99 = 0.73s nghĩa là "đâu đó giữa
          0.5 và 1". Đặt biên bucket quanh ngưỡng SLO của bạn.
        </li>
      </ul>

      <h2>Vì sao p99 quan trọng hơn trung bình</h2>
      <p>
        Trung bình bị kéo về phía số đông nhanh, nên một nhóm nhỏ request rất chậm gần như không làm nó nhúc nhích (kịch bản "chậm" trong bài:
        trung bình 0.13s nhưng p99 2s). Mà người dùng thì cảm nhận phần đuôi: một trang gọi nhiều API thì xác suất dính ít nhất một lời gọi chậm
        tăng rất nhanh, và những người dùng chậm nhất thường là người có nhiều dữ liệu nhất (khách hàng lớn). Cũng không được lấy trung bình
        của các p99 từ từng pod: phải cộng bucket rồi mới tính quantile.
      </p>

      <h2>RED và USE</h2>
      <table>
        <thead>
          <tr>
            <th>Phương pháp</th>
            <th>Dùng cho</th>
            <th>Ba chỉ số</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>RED</td>
            <td>Service nhận request (API, consumer)</td>
            <td>Rate, Errors, Duration</td>
          </tr>
          <tr>
            <td>USE</td>
            <td>Tài nguyên (CPU, RAM, đĩa, connection pool, queue)</td>
            <td>Utilization, Saturation, Errors</td>
          </tr>
          <tr>
            <td>Four golden signals (Google SRE)</td>
            <td>Cả hai</td>
            <td>Latency, Traffic, Errors, Saturation</td>
          </tr>
        </tbody>
      </table>
      <p>
        Với consumer của queue, "Saturation" là độ dài queue hoặc consumer lag (xem <a href="#/lesson/kafka">Kafka</a>,{' '}
        <a href="#/lesson/backpressure">Backpressure</a>). Với DB, là số request đang chờ connection (xem{' '}
        <a href="#/lesson/connection-pool">Connection pool</a>).
      </p>

      <h2>Cảnh báo sao cho không bị báo động giả</h2>
      <ul>
        <li>
          <b>Cảnh báo trên triệu chứng người dùng thấy</b> (tỉ lệ lỗi, p99, SLO) chứ không trên nguyên nhân (CPU 80%). CPU cao mà người dùng
          vẫn vui thì không cần dựng ai dậy.
        </li>
        <li>
          <b>Dùng <code>for:</code></b> để bỏ qua đột biến ngắn, và cửa sổ <code>rate</code> đủ dài (5m) để đường cong mượt.
        </li>
        <li>
          <b>Tỉ lệ, không phải số tuyệt đối</b>: "5% lỗi" thay vì "10 lỗi/phút", để ngưỡng đúng cả lúc ít và nhiều traffic. Thêm điều kiện số
          request tối thiểu cho service ít traffic.
        </li>
        <li>
          <b>SLO burn rate</b>: cảnh báo khi tốc độ "đốt" error budget quá nhanh (ví dụ đốt hết budget 30 ngày trong 2 ngày), kết hợp cửa sổ
          dài và ngắn. Đây là cách các đội SRE trưởng thành làm.
        </li>
        <li>Mỗi alert gọi người phải có hành động cụ thể (runbook). Alert không cần hành động thì hạ xuống thành ticket hoặc xoá.</li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Label không giới hạn</b> (user_id, URL thật, order_id): bùng nổ cardinality, Prometheus hết RAM. Dùng <code>req.route.path</code>{' '}
          chứ không dùng <code>req.url</code>.
        </li>
        <li>
          <b>rate() trên gauge</b> hoặc quên rate() trên counter: ra con số vô nghĩa.
        </li>
        <li>
          <b>Chỉ có dashboard latency trung bình</b>: sự cố đuôi bị che mất.
        </li>
        <li>
          <b>Đếm lỗi nhưng không đếm tổng</b>: không tính được tỉ lệ. Luôn có counter tổng với label status.
        </li>
        <li>
          <b>Metric chỉ xuất hiện khi có lỗi lần đầu</b>: trước đó series không tồn tại, alert dạng <code>rate(errors) &gt; 0</code> không có dữ
          liệu để so. Khởi tạo sẵn label với giá trị 0.
        </li>
      </ul>

      <h2>Tự thử</h2>
      <pre>
        <code>{`# Xem app phơi ra gì
curl -s localhost:3000/metrics | grep http_request

# Hỏi Prometheus qua HTTP API
curl -s 'http://localhost:9090/api/v1/query' \\
  --data-urlencode 'query=sum(rate(http_requests_total[5m])) by (status)'

# Kiểm tra file rule trước khi deploy
promtool check rules alerts.yml

# Tìm metric nào đang có nhiều series nhất (săn cardinality)
topk(10, count by (__name__) ({__name__=~".+"}))
prometheus_tsdb_head_series

# Xem alert đang pending/firing
curl -s localhost:9090/api/v1/alerts | jq '.data.alerts[] | {name: .labels.alertname, state}'`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/profiling">Profiling</a> (khi metrics nói "chậm" và bạn cần biết dòng code nào),{' '}
        <a href="#/lesson/k8s-ingress-hpa">Ingress & HPA</a> (autoscale dựa trên metrics), <a href="#/lesson/circuit-breaker">Circuit breaker</a>{' '}
        (phản ứng tự động khi tỉ lệ lỗi tăng).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'prometheus-grafana',
  section: 'infra',
  level: 'Middle',
  order: 748,
  title: 'Metrics: Prometheus & Grafana',
  short: 'Prometheus & Grafana',
  summary:
    'Prometheus scrape metrics theo chu kỳ, lưu time series, PromQL tính rate và percentile, Grafana vẽ dashboard và cảnh báo.',
  code: [
    { name: 'metrics', lang: 'go', source: '', variants: METRICS, caption: 'App tự đo và phơi /metrics' },
    { name: 'prometheus.yml', lang: 'shell', source: PROM_YML, caption: 'Scrape, alert rule, Alertmanager (YAML)' },
    { name: 'queries.promql', lang: 'text', source: QUERIES, caption: 'PromQL của dashboard + panel JSON' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'normal', label: 'Bình thường' },
        { value: 'errors', label: 'Lỗi 5xx tăng vọt (12%)' },
        { value: 'slow', label: 'Chậm: 5% request mất 1–2.5s' },
      ],
      hint: 'Sự cố bắt đầu ở t = 2m',
    },
    {
      key: 'query',
      label: 'Truy vấn trên panel Grafana',
      type: 'select',
      options: [
        { value: 'p99', label: 'p99 latency (histogram_quantile)' },
        { value: 'avg', label: 'Latency trung bình (_sum/_count)' },
        { value: 'errors', label: 'Tỉ lệ lỗi 5xx' },
      ],
      hint: 'Cùng dữ liệu, câu PromQL khác',
    },
  ],
  defaults: { scenario: 'slow', query: 'p99' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'App · counter trong RAM' },
    { tone: 'net', label: 'Prometheus · scrape · PromQL' },
    { tone: 'dns', label: 'Grafana · đường đồ thị' },
    { tone: 'kernel', label: 'Alert pending' },
    { tone: 'danger', label: 'Sự cố · alert firing' },
    { tone: 'ok', label: 'Dưới ngưỡng / inactive' },
  ],
};

export default lesson;
