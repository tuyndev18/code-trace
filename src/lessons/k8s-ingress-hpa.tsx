import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Load = 'ramp' | 'spike' | 'wave';
type Probe = 'ok' | 'liveDb' | 'noReady' | 'slowStart';
type PodSt = 'Ready' | 'NotReady' | 'Starting' | 'Restarting' | 'Crash' | 'Terminating';
type Where = 'client' | 'ing' | 'web' | 'db' | `p${number}`;

interface Pod {
  id: string;
  ip: string;
  st: PodSt;
  /** Có trong endpoints của Service không. */
  inEp: boolean;
  live: string;
  liveTone: Tone;
  restarts: number;
  cpu: number;
}
interface Tick {
  t: number;
  rps: number;
  replicas: number;
  ready: number;
  util: number;
}
interface S {
  pods: Pod[];
  db: [string, Tone];
  pkt: null | { key: string; at: Where; layers: PacketLayer[]; caption?: string };
  hl: string[];
  ruleHl: number;
  upstream: string;
  hpa: [string, Tone][];
  chart: Tick[];
  banner: [string, Tone];
}

const LOADS: Record<Load, number[]> = {
  ramp: [200, 260, 340, 420, 500, 560, 600, 600],
  spike: [200, 200, 600, 600, 600, 600],
  wave: [200, 450, 600, 600, 250, 200, 200, 200, 200],
};
const LOAD_NAME: Record<Load, string> = { ramp: 'tăng dần', spike: 'tăng vọt', wave: 'lên rồi xuống' };
const PROBE_NAME: Record<Probe, string> = {
  ok: 'cấu hình đúng',
  liveDb: 'liveness gọi DB',
  noReady: 'không có readiness',
  slowStart: 'thiếu startupProbe',
};
const IPS = ['10.244.1.5', '10.244.2.8', '10.244.3.6', '10.244.1.11', '10.244.2.14'];
const TARGET = 60;
const MINR = 2;
const MAXR = 5;
const WINDOW = 4; // 60s / 15s

const INGRESS_YAML = `# ingress.yaml: luật định tuyến HTTP từ ngoài vào cluster
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: shop
  annotations:
    nginx.ingress.kubernetes.io/proxy-read-timeout: "30"
spec:
  ingressClassName: nginx
  tls:
    - hosts: [shop.vn]
      secretName: shop-tls          # chứng chỉ TLS (cert-manager cấp)
  rules:
    - host: shop.vn
      http:
        paths:
          - path: /api
            pathType: Prefix
            backend: { service: { name: api, port: { number: 80 } } }
          - path: /
            pathType: Prefix
            backend: { service: { name: web, port: { number: 80 } } }

# $ kubectl get ingress
# NAME   CLASS   HOSTS     ADDRESS      PORTS
# shop   nginx   shop.vn   34.120.5.9   80, 443
`;

const DEPLOY_YAML = `# deploy.yaml (trích): probe của container api + HPA
containers:
  - name: api
    image: ghcr.io/shop/api:v2
    resources:
      requests: { cpu: 500m }        # HPA tính % CPU theo con số này
      limits: { cpu: 1000m }
    readinessProbe:                  # trượt → rút khỏi endpoints
      httpGet: { path: /readyz, port: 8080 }
      periodSeconds: 5
      failureThreshold: 3
    livenessProbe:                   # trượt → kubelet restart container
      httpGet: { path: /livez, port: 8080 }
      periodSeconds: 10
      timeoutSeconds: 2
      failureThreshold: 3
    startupProbe:                    # chờ khởi động xong mới bật liveness
      httpGet: { path: /livez, port: 8080 }
      periodSeconds: 2
      failureThreshold: 30           # cho tối đa 30 × 2s = 60s
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata: { name: api }
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: api }
  minReplicas: 2
  maxReplicas: 5
  metrics:
    - type: Resource
      resource:
        name: cpu
        target: { type: Utilization, averageUtilization: 60 }
  behavior:
    scaleDown:
      stabilizationWindowSeconds: 60   # mặc định 300

# $ kubectl get hpa api -w
# NAME   REFERENCE        TARGETS   MINPODS   MAXPODS   REPLICAS
# api    Deployment/api   85%/60%   2         5         2
# api    Deployment/api   70%/60%   2         5         3
`;

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'main.go',
    source: `// main.go: health endpoint viết đúng cách
var ready, shuttingDown atomic.Bool

func main() {
	// liveness: CHỈ hỏi "tiến trình này còn chạy được không?" «livez»
	http.HandleFunc("/livez", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) }) «livez»

	// readiness: "lúc này có nên nhận traffic không?" «readyz»
	http.HandleFunc("/readyz", func(w http.ResponseWriter, r *http.Request) { «readyz»
		if !ready.Load() || shuttingDown.Load() { http.Error(w, "not ready", 503); return } «readyz»
		if st := db.Stat(); st.AcquiredConns() >= st.MaxConns() { http.Error(w, "pool exhausted", 503); return } «readyz»
		w.Write([]byte("ok")) «readyz»
	}) «readyz»

	// SAI: liveness gọi DB → DB chậm là kubelet restart MỌI pod cùng lúc «badlive»
	// http.HandleFunc("/livez", func(w, r) { db.Ping(r.Context()); w.Write(ok) }) «badlive»

	go http.ListenAndServe(":8080", nil) // probe gọi được ngay, nhưng /readyz còn 503 «start»
	db = mustConnect()
	warmUpCache()                        // 15–30 giây «start»
	ready.Store(true) «start»

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGTERM) «sigterm»
	<-sig
	shuttingDown.Store(true) // /readyz → 503, chờ endpoints cập nhật rồi mới Shutdown() «sigterm»
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: health endpoint viết đúng cách (express)
import express from "express";
const app = express();
let ready = false, shuttingDown = false;

// liveness: CHỈ hỏi "tiến trình này còn chạy được không?" «livez»
app.get("/livez", (req, res) => res.send("ok"));   // event loop kẹt → không kịp trả lời «livez»

// readiness: "lúc này có nên nhận traffic không?" «readyz»
app.get("/readyz", (req, res) => { «readyz»
  if (!ready || shuttingDown) return res.status(503).send("not ready"); «readyz»
  if (db.pool.waitingCount > 50) return res.status(503).send("pool exhausted"); «readyz»
  res.send("ok"); «readyz»
}); «readyz»

// SAI: liveness gọi DB → DB chậm là kubelet restart MỌI pod cùng lúc «badlive»
// app.get("/livez", async (req, res) => { await db.query("SELECT 1"); res.send("ok"); }); «badlive»

async function main() {
  app.listen(8080);              // probe gọi được ngay, nhưng /readyz còn 503 «start»
  await db.connect();
  await cache.warmUp();          // 15–30 giây «start»
  ready = true; «start»
}
process.on("SIGTERM", () => { shuttingDown = true; }); «sigterm»
main();
`,
  },
  java: {
    file: 'HealthController.java',
    source: `// HealthController.java: health endpoint viết đúng cách
// (Spring Boot Actuator có sẵn /actuator/health/liveness và /readiness theo đúng ý này)
@RestController
class HealthController {
  private final HikariDataSource ds;
  private volatile boolean ready = false, shuttingDown = false;
  HealthController(HikariDataSource ds) { this.ds = ds; }

  // liveness: CHỈ hỏi "tiến trình này còn chạy được không?" «livez»
  @GetMapping("/livez") String livez() { return "ok"; } «livez»

  // readiness: "lúc này có nên nhận traffic không?" «readyz»
  @GetMapping("/readyz") ResponseEntity<String> readyz() { «readyz»
    if (!ready || shuttingDown) return ResponseEntity.status(503).body("not ready"); «readyz»
    if (ds.getHikariPoolMXBean().getThreadsAwaitingConnection() > 50) «readyz»
      return ResponseEntity.status(503).body("pool exhausted"); «readyz»
    return ResponseEntity.ok("ok"); «readyz»
  } «readyz»

  // SAI: liveness gọi DB → DB chậm là kubelet restart MỌI pod cùng lúc «badlive»
  // @GetMapping("/livez") String livez() { jdbc.queryForObject("SELECT 1", Integer.class); return "ok"; } «badlive»

  @EventListener(ApplicationReadyEvent.class) // Tomcat đã nghe :8080, warm cache 15–30 giây xong «start»
  void onReady() { ready = true; } «start»
  @EventListener(ContextClosedEvent.class)    // SIGTERM → Spring bắt đầu tắt «sigterm»
  void onShutdown() { shuttingDown = true; } «sigterm»
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: health endpoint viết đúng cách (ASP.NET Core Health Checks)
var builder = WebApplication.CreateBuilder(args);
var state = new AppState(); // Ready, ShuttingDown, PoolWaiting (số request chờ kết nối DB)
builder.Services.AddHealthChecks()
    .AddCheck("ready", () => «readyz»
        !state.Ready || state.ShuttingDown ? HealthCheckResult.Unhealthy("not ready") «readyz»
        : state.PoolWaiting > 50 ? HealthCheckResult.Unhealthy("pool exhausted") «readyz»
        : HealthCheckResult.Healthy(), tags: ["ready"]); «readyz»
var app = builder.Build();

// liveness: CHỈ hỏi "tiến trình này còn chạy được không?" (không chạy check nào) «livez»
app.MapHealthChecks("/livez", new() { Predicate = _ => false }); «livez»
// readiness: "lúc này có nên nhận traffic không?" «readyz»
app.MapHealthChecks("/readyz", new() { Predicate = c => c.Tags.Contains("ready") }); «readyz»

// SAI: liveness gọi DB → DB chậm là kubelet restart MỌI pod cùng lúc «badlive»
// AddHealthChecks().AddNpgSql(conn); app.MapHealthChecks("/livez"); // mặc định chạy MỌI check «badlive»

app.Lifetime.ApplicationStopping.Register(() => state.ShuttingDown = true); // SIGTERM «sigterm»
await app.StartAsync();       // probe gọi được ngay, nhưng /readyz còn 503 «start»
await WarmUpCache();          // 15–30 giây «start»
state.Ready = true; «start»
await app.WaitForShutdownAsync();
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: health endpoint viết đúng cách (axum)
static READY: AtomicBool = AtomicBool::new(false);
static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);

// liveness: CHỈ hỏi "tiến trình này còn chạy được không?" «livez»
async fn livez() -> &'static str { "ok" } «livez»

// readiness: "lúc này có nên nhận traffic không?" «readyz»
async fn readyz(State(db): State<PgPool>) -> (StatusCode, &'static str) { «readyz»
    if !READY.load(Relaxed) || SHUTTING_DOWN.load(Relaxed) { return (StatusCode::SERVICE_UNAVAILABLE, "not ready"); } «readyz»
    if db.num_idle() == 0 && db.size() >= MAX_CONNS { return (StatusCode::SERVICE_UNAVAILABLE, "pool exhausted"); } «readyz»
    (StatusCode::OK, "ok") «readyz»
} «readyz»

// SAI: liveness gọi DB → DB chậm là kubelet restart MỌI pod cùng lúc «badlive»
// async fn livez(State(db): State<PgPool>) -> &'static str { sqlx::query("SELECT 1").execute(&db).await.ok(); "ok" } «badlive»

#[tokio::main]
async fn main() {
    let app = Router::new().route("/livez", get(livez)).route("/readyz", get(readyz)).with_state(pool());
    let listener = TcpListener::bind("0.0.0.0:8080").await.unwrap(); // probe gọi được ngay, /readyz còn 503 «start»
    tokio::spawn(async { warm_up_cache().await; READY.store(true, Relaxed); }); // 15–30 giây «start»
    axum::serve(listener, app).with_graceful_shutdown(async {
        signal(SignalKind::terminate()).unwrap().recv().await; // SIGTERM «sigterm»
        SHUTTING_DOWN.store(true, Relaxed); «sigterm»
        tokio::time::sleep(Duration::from_secs(10)).await; // chờ endpoints cập nhật rồi mới đóng
    }).await.unwrap();
}
`,
  },
};

function p99(util: number) {
  if (util <= 70) return 80;
  if (util <= 100) return Math.round(80 + (util - 70) * 8);
  return Math.round(320 + (util - 100) * 25);
}

function build(inputs: Record<string, unknown>) {
  const loadRaw = String(inputs.load ?? 'ramp');
  const load: Load = loadRaw in LOADS ? (loadRaw as Load) : 'ramp';
  const probeRaw = String(inputs.probe ?? 'ok');
  const probe: Probe = probeRaw in PROBE_NAME ? (probeRaw as Probe) : 'ok';

  const mk = (i: number, st: PodSt): Pod => ({
    id: `api-${i + 1}`,
    ip: IPS[i],
    st,
    inEp: st === 'Ready',
    live: 'live ✓',
    liveTone: 'ok',
    restarts: 0,
    cpu: 35,
  });
  const r = recorder<S>({
    pods: [mk(0, 'Ready'), mk(1, 'Ready')],
    db: ['OK · 4ms', 'ok'],
    pkt: null,
    hl: [],
    ruleHl: -1,
    upstream: 'upstream api: 10.244.1.5, 10.244.2.8',
    hpa: [['(chưa bật)', 'muted']],
    chart: [],
    banner: ['', 'muted'],
  });
  const s = r.state;
  const P = (i: number) => s.pods[i];
  const syncUp = () => {
    const eps = s.pods.filter((p) => p.inEp);
    s.upstream = `upstream api: ${eps.length ? eps.map((p) => p.ip.replace('10.244.', '…')).join(', ') : '(trống → 503)'}`;
  };

  /* ---------- A. Ingress ---------- */
  r.step(
    {
      title: 'Từ Internet vào cluster: Ingress',
      note: (
        <>
          <p>
            Service <code>ClusterIP</code> chỉ dùng được bên trong cluster (bài <a href="#/lesson/k8s-deployment">Deployment & Service</a>).
            Để người dùng ngoài Internet vào được, ta cần một cửa: <b>Ingress controller</b>, thường là nginx, Traefik, HAProxy hoặc Envoy chạy
            như vài pod bình thường, đứng sau một Service <code>LoadBalancer</code> (cloud cấp IP public <code>34.120.5.9</code>).
          </p>
          <p>
            Object <b>Ingress</b> là bản luật: host nào, path nào thì tới Service nào. Controller watch các Ingress và tự sinh ra cấu hình nginx.
            Một IP, một chứng chỉ TLS, nhiều service phía sau.
          </p>
        </>
      ),
      code: 'ingress.yaml:2-9',
      log: log.os('ingress-nginx: loaded ingress default/shop (2 rules)'),
    },
    () => {
      s.hl = ['ing'];
      syncUp();
    },
  );

  r.step(
    {
      title: 'GET https://shop.vn/api/orders tới Ingress controller',
      note: (
        <>
          <p>
            DNS của <code>shop.vn</code> trỏ tới IP của load balancer cloud; LB chuyển kết nối TCP vào một pod ingress-nginx. Ở đó TLS được giải
            mã bằng chứng chỉ trong Secret <code>shop-tls</code>, nên controller đọc được host và path (load balancer tầng L7, xem bài{' '}
            <a href="#/lesson/load-balancing">Load balancing</a>).
          </p>
        </>
      ),
      code: 'ingress.yaml:10-12',
      log: [log.net('client → 34.120.5.9:443 (LB → ingress-nginx)'), log.os('TLS terminate: shop.vn (secret shop-tls)')],
    },
    () => {
      s.pkt = { key: 'r1', at: 'client', layers: [{ text: 'HTTPS', tone: 'net' }, { text: 'GET /api/orders', tone: 'app' }] };
      s.hl = ['client', 'ing'];
    },
  );

  r.step(
    {
      title: 'Khớp luật: host shop.vn, path /api → Service api',
      note: (
        <>
          <p>
            Controller so request với các luật. Với <code>pathType: Prefix</code>, cả <code>/api</code> và <code>/</code> đều khớp{' '}
            <code>/api/orders</code>; luật có <b>prefix dài nhất</b> thắng, nên request thuộc về Service <code>api</code>.
          </p>
          <p>
            Điểm hay bị bỏ qua: ingress-nginx <b>không</b> gửi tới ClusterIP. Nó watch EndpointSlice và đưa thẳng IP các pod vào{' '}
            <code>upstream</code> của nginx, rồi tự chia tải (round robin mặc định). Vì vậy pod nào bị rút khỏi endpoints thì Ingress cũng thôi
            gửi ngay.
          </p>
        </>
      ),
      code: 'ingress.yaml:16-19',
      log: log.net('match host=shop.vn path=/api (Prefix) → api:80 → 10.244.1.5:8080'),
    },
    () => {
      s.ruleHl = 0;
      s.pkt = { key: 'r1', at: 'p0', layers: [{ text: 'GET /api/orders', tone: 'app' }], caption: '→ 10.244.1.5:8080' };
      s.hl = ['ing', 'svc', 'p0'];
    },
  );

  r.step(
    {
      title: 'GET https://shop.vn/ → Service web',
      note: (
        <p>
          Request trang chủ chỉ khớp luật <code>/</code>, nên đi tới pod của Service <code>web</code> (frontend). Thêm service mới chỉ cần thêm
          một path hoặc một host vào Ingress, không cần thêm IP public hay load balancer mới.
        </p>
      ),
      code: 'ingress.yaml:20-22',
      log: log.net('match host=shop.vn path=/ → web:80'),
    },
    () => {
      s.ruleHl = 1;
      s.pkt = { key: 'r2', at: 'web', layers: [{ text: 'GET /', tone: 'app' }] };
      s.hl = ['ing', 'web'];
    },
  );

  /* ---------- B. Probes ---------- */
  r.step(
    {
      title: 'Hai loại probe, hai câu hỏi khác nhau',
      note: (
        <>
          <p>kubelet trên mỗi node tự gọi HTTP vào từng container theo lịch:</p>
          <ul>
            <li>
              <b>Readiness</b> (mỗi 5s): "Lúc này có nên nhận traffic không?" Trượt 3 lần → pod bị đánh dấu NotReady → rút khỏi endpoints. Container{' '}
              <b>vẫn chạy</b>.
            </li>
            <li>
              <b>Liveness</b> (mỗi 10s): "Tiến trình có bị kẹt không?" Trượt 3 lần → kubelet <b>giết và khởi động lại</b> container.
            </li>
            <li>
              <b>Startup</b>: bảo vệ app khởi động chậm; liveness chỉ bắt đầu sau khi startup probe thành công.
            </li>
          </ul>
          {probe === 'liveDb' && (
            <p>
              Cấu hình trong kịch bản này: <code>/livez</code> chạy <code>SELECT 1</code> vào DB (dòng SAI trong code). Hãy xem điều gì xảy ra.
            </p>
          )}
          {probe === 'noReady' && <p>Cấu hình trong kịch bản này: chỉ có liveness, <b>không có readiness probe</b>.</p>}
          {probe === 'slowStart' && (
            <p>
              Cấu hình trong kịch bản này: không có startupProbe, liveness bắt đầu sau 5s. App cần ~25s để warm cache. Phần này chạy bình
              thường; hậu quả lộ ra khi HPA thêm pod.
            </p>
          )}
        </>
      ),
      code: probe === 'liveDb' ? 'server:@badlive' : 'deploy.yaml:8-20',
      log: log.os(`probes: ${PROBE_NAME[probe]}`),
    },
    () => {
      s.pkt = null;
      s.ruleHl = -1;
      s.hl = ['p0', 'p1'];
    },
  );

  if (probe === 'liveDb') {
    r.step(
      {
        title: 'DB chậm: /livez của mọi pod timeout',
        note: (
          <>
            <p>
              Postgres đang chạy một <code>VACUUM FULL</code> lớn, mỗi query mất 3 giây. <code>/livez</code> gọi <code>SELECT 1</code> nên vượt{' '}
              <code>timeoutSeconds: 2</code>. Readiness (cũng phụ thuộc DB) trượt: <b>cả hai pod</b> bị rút khỏi endpoints. Ingress không còn
              upstream nào và trả <code>503</code> cho mọi request, kể cả những request không cần DB.
            </p>
          </>
        ),
        code: 'server:@badlive',
        log: [log.warn('postgres: query latency 3000ms'), log.warn('api-1, api-2: probe timeout (2s) ×3')],
      },
      () => {
        s.db = ['chậm · 3000ms', 'danger'];
        for (const p of s.pods) {
          p.st = 'NotReady';
          p.inEp = false;
          p.live = 'live ✗ 3/3';
          p.liveTone = 'danger';
        }
        syncUp();
        s.banner = ['Ingress trả 503 cho 100% request /api', 'danger'];
        s.hl = ['db', 'p0', 'p1', 'ing'];
      },
    );
    r.step(
      {
        title: 'kubelet restart CẢ HAI pod, mà DB vẫn chậm',
        note: (
          <>
            <p>
              Liveness trượt 3 lần, kubelet kết luận container "đã chết" và khởi động lại cả hai. Nhưng tiến trình app vốn khoẻ mạnh! Restart không
              sửa được DB, chỉ làm tệ hơn: mất kết nối đang có, cache trong RAM bị xoá, và khi khởi động lại cả hai cùng mở pool kết nối mới vào
              một DB đang quá tải (thundering herd).
            </p>
            <p>
              Lặp lại vài lần là pod vào <b>CrashLoopBackOff</b>, có backoff tới 5 phút: DB đã hồi phục rồi mà app vẫn chưa lên. Một sự cố nhỏ ở
              DB biến thành sự cố toàn hệ thống do chính health check gây ra.
            </p>
          </>
        ),
        code: 'deploy.yaml:12-16',
        log: [log.warn('kubelet: Liveness probe failed, will be restarted'), log.os('api-1, api-2: restartCount=1')],
      },
      () => {
        for (const p of s.pods) {
          p.st = 'Restarting';
          p.restarts = 1;
          p.live = 'restart 1';
        }
        s.hl = ['p0', 'p1'];
      },
    );
    r.step(
      {
        title: 'DB hồi phục, pod Ready trở lại: sửa thế nào?',
        note: (
          <>
            <p>
              VACUUM xong, DB nhanh lại; pod khởi động, warm cache, readiness OK, Ingress có upstream trở lại. Cách sửa: <b>liveness chỉ kiểm tra
              chính tiến trình</b> (trả <code>ok</code> ngay). Phụ thuộc bên ngoài (DB, Redis) chỉ nên ảnh hưởng readiness, và cẩn thận
              cả với readiness: nếu dependency dùng chung chết thì rút mọi pod cũng chẳng giúp gì; trả lỗi nhanh (hoặc dùng{' '}
              <a href="#/lesson/circuit-breaker">circuit breaker</a>) thường tốt hơn.
            </p>
          </>
        ),
        code: 'server:@livez',
        log: log.ok('postgres OK; api-1, api-2 Ready'),
      },
      () => {
        s.db = ['OK · 4ms', 'ok'];
        for (const p of s.pods) {
          p.st = 'Ready';
          p.inEp = true;
          p.live = 'live ✓ · r1';
          p.liveTone = 'ok';
        }
        syncUp();
        s.banner = ['', 'muted'];
        s.hl = ['db', 'p0', 'p1', 'ing'];
      },
    );
  } else {
    // Readiness fail ở api-2
    const noReady = probe === 'noReady';
    r.step(
      {
        title: noReady ? 'api-2 cạn connection pool… nhưng vẫn nhận traffic' : 'Readiness của api-2 trượt: rút khỏi endpoints',
        note: noReady ? (
          <>
            <p>
              Một batch job chiếm hết connection pool của api-2: mọi request tới nó chờ 30s rồi trả <code>500</code>. Không có readiness probe nên
              Kubernetes không có cách nào biết; api-2 vẫn trong endpoints và Ingress vẫn gửi cho nó <b>một nửa</b> số request.
            </p>
            <p>
              Liveness <code>/livez</code> vẫn trả 200 (tiến trình đâu có chết), nên cũng không có restart nào. Người dùng thấy lỗi ngẫu nhiên
              50%.
            </p>
          </>
        ) : (
          <>
            <p>
              Một batch job chiếm hết connection pool của api-2. <code>/readyz</code> thấy hơn 50 request đang chờ pool và trả <code>503</code>.
              Sau 3 lần liên tiếp (15 giây), kubelet đặt <code>Ready=False</code>; EndpointSlice bỏ IP của api-2; ingress-nginx cập nhật
              upstream. Mọi request mới tới api-1.
            </p>
            <p>
              Container api-2 <b>không bị restart</b>: nó vẫn chạy, vẫn xử lý nốt các request đang chờ, và có cơ hội hồi phục.
            </p>
          </>
        ),
        code: noReady ? 'server:@livez' : 'server:@readyz',
        log: noReady
          ? [log.warn('api-2: pool exhausted, requests → 500'), log.warn('ingress: 50% /api → api-2 → 500')]
          : [log.warn('api-2: Readiness probe failed: HTTP 503 (3/3)'), log.os('endpointslice api: remove 10.244.2.8')],
      },
      () => {
        if (noReady) {
          P(1).st = 'Ready';
          P(1).live = 'live ✓';
          s.banner = ['50% request /api → api-2 → lỗi 500', 'danger'];
          s.pkt = { key: 'r3', at: 'p1', layers: [{ text: 'GET /api/cart', tone: 'danger' }], caption: '500 sau 30s' };
        } else {
          P(1).st = 'NotReady';
          P(1).inEp = false;
          s.pkt = { key: 'r3', at: 'p0', layers: [{ text: 'GET /api/cart', tone: 'app' }], caption: 'chỉ còn api-1' };
        }
        P(1).cpu = 20;
        syncUp();
        s.hl = ['p1', 'ing'];
      },
    );
    r.step(
      {
        title: noReady ? 'Job xong, api-2 tự hết lỗi' : 'api-2 hồi phục: quay lại endpoints',
        note: noReady ? (
          <p>
            Vài phút sau job kết thúc và api-2 tự hồi phục, nhưng trong khoảng đó một nửa người dùng đã nhận lỗi. Với readiness probe, họ đã
            không thấy gì. Đổi Inputs sang "cấu hình đúng" để so sánh.
          </p>
        ) : (
          <p>
            Job kết thúc, pool rảnh. Chỉ cần <b>1 lần</b> <code>/readyz</code> trả 200 (successThreshold mặc định 1), api-2 thành Ready và được
            thêm lại vào endpoints. Không mất cache, không mất kết nối DB, không ai phải can thiệp.
          </p>
        ),
        code: noReady ? 'server:@readyz' : 'deploy.yaml:8-11',
        log: noReady ? log.ok('api-2: pool OK') : log.ok('api-2: Readiness OK → endpointslice add 10.244.2.8'),
      },
      () => {
        P(1).st = 'Ready';
        P(1).inEp = true;
        P(1).cpu = 35;
        s.banner = ['', 'muted'];
        s.pkt = null;
        syncUp();
        s.hl = ['p1', 'ing'];
      },
    );
    r.step(
      {
        title: 'api-1 bị treo: liveness trượt',
        note: (
          <>
            <p>
              Một request với input lạ làm api-1 treo: với Node là vòng lặp vô tận chặn event loop (bài{' '}
              <a href="#/lesson/event-loop">JS event loop</a>); với Go/Java/C#/Rust thường là deadlock hoặc mọi worker thread đều bị chặn.
              Tiến trình vẫn "sống" với hệ điều hành nhưng không trả lời ai, kể cả <code>/livez</code>. Đây đúng là tình huống liveness sinh
              ra để bắt: tự nó không bao giờ hồi phục.
            </p>
            <p>
              {noReady
                ? 'Không có readiness nên api-1 vẫn nằm trong endpoints suốt 30 giây chờ liveness kết luận: một nửa request bị treo.'
                : 'Readiness cũng trượt nên api-1 bị rút khỏi endpoints trước (sau 15s), người dùng không bị treo request.'}
            </p>
          </>
        ),
        code: 'server:@livez',
        log: [log.warn('api-1: Liveness probe failed: timeout 2s (1/3, 2/3, 3/3)')],
      },
      () => {
        P(0).st = noReady ? 'Ready' : 'NotReady';
        P(0).inEp = noReady;
        P(0).live = 'live ✗ 3/3';
        P(0).liveTone = 'danger';
        P(0).cpu = 100;
        s.banner = noReady ? ['50% request /api treo (api-1 kẹt)', 'danger'] : ['', 'muted'];
        syncUp();
        s.hl = ['p0'];
      },
    );
    r.step(
      {
        title: 'kubelet restart container api-1',
        note: (
          <>
            <p>
              Trượt liveness 3 lần, kubelet gửi <code>SIGTERM</code>, chờ grace period, rồi <code>SIGKILL</code>, và tạo lại container trong{' '}
              <b>cùng pod</b> (cùng tên, cùng IP). <code>restartCount</code> tăng lên 1. Pod không bị xếp sang node khác; đó là việc của
              controller, không phải của probe.
            </p>
            <p>
              {noReady
                ? 'Container mới chạy là có traffic ngay, khi còn đang warm cache 20 giây: những request đầu tiên rất chậm hoặc lỗi.'
                : 'Container mới khởi động, /readyz trả 503 cho tới khi warm xong, rồi mới quay lại endpoints.'}
            </p>
          </>
        ),
        code: 'deploy.yaml:12-16',
        log: [log.os('kubelet: Container api failed liveness probe, will be restarted'), log.ok('api-1: restartCount=1, Ready')],
      },
      () => {
        P(0).st = 'Ready';
        P(0).inEp = true;
        P(0).live = 'live ✓ · r1';
        P(0).liveTone = 'ok';
        P(0).restarts = 1;
        P(0).cpu = 35;
        s.banner = ['', 'muted'];
        syncUp();
        s.hl = ['p0', 'ing'];
      },
    );
  }

  /* ---------- C. HPA ---------- */
  const loads = LOADS[load];
  r.step(
    {
      title: 'HPA: tự thêm pod theo CPU',
      note: (
        <>
          <p>
            <b>metrics-server</b> lấy CPU của từng container từ kubelet (cAdvisor) khoảng 15 giây một lần. <b>HPA controller</b> (trong
            controller-manager) cũng 15 giây một lần đọc số đó qua API <code>metrics.k8s.io</code>, tính % so với <code>requests</code>{' '}
            (500m = 100%), rồi áp công thức:
          </p>
          <p style={{ textAlign: 'center' }}>
            <code>desired = ceil(currentReplicas × currentCPU / targetCPU)</code>
          </p>
          <p>
            Lệch dưới 10% thì bỏ qua (tolerance) để không dao động. Kết quả kẹp trong [{MINR}, {MAXR}]. Tăng thì làm ngay; giảm thì chờ{' '}
            <b>stabilization window</b> 60s (mặc định 300s): lấy giá trị <i>lớn nhất</i> HPA từng đề xuất trong cửa sổ đó.
          </p>
          <p className="muted">
            Kịch bản tải: <b>{LOAD_NAME[load]}</b>. Mỗi pod tốn khoảng 1% CPU (của 500m) cho mỗi 2 request/giây.
          </p>
        </>
      ),
      code: 'deploy.yaml:22-36',
      log: log.os(`hpa/api: target cpu ${TARGET}%, min ${MINR}, max ${MAXR}`),
    },
    () => {
      s.pkt = null;
      s.banner = ['', 'muted'];
      s.hpa = [
        [`mục tiêu ${TARGET}% · ${MINR}–${MAXR} pod`, 'muted'],
        ['chu kỳ 15s', 'muted'],
      ];
      s.hl = ['hpa'];
    },
  );

  let replicas = 2;
  const recs: number[] = [];
  let firstScaleShown = false;
  let firstDownShown = false;
  let slowShown = false;
  let noReadyShown = false;
  for (let t = 0; t < loads.length; t++) {
    const rps = loads[t];
    // Pod tạo ở chu kỳ trước: Ready (hoặc chết vì liveness nếu thiếu startupProbe)
    const starting = s.pods.filter((p) => p.st === 'Starting' || p.st === 'Crash');
    const becameReady: string[] = [];
    const crashed: string[] = [];
    for (const p of starting) {
      if (probe === 'slowStart') crashed.push(p.id);
      else becameReady.push(p.id);
    }
    const readyN = s.pods.filter((p) => p.st === 'Ready').length + becameReady.length;
    const notReadyInEp = probe === 'noReady' ? s.pods.filter((p) => p.st === 'Starting').length : 0;
    const perPod = rps / (readyN + notReadyInEp);
    const util = Math.min(200, Math.round(perPod / 2));
    const ratio = util / TARGET;
    let raw = Math.ceil((replicas * util) / TARGET);
    const inTol = Math.abs(ratio - 1) <= 0.1;
    if (inTol) raw = replicas;
    const clamped = Math.max(MINR, Math.min(MAXR, raw));
    recs.push(clamped);
    let next = replicas;
    let windowMax = clamped;
    if (clamped > replicas) next = clamped;
    else if (clamped < replicas) {
      windowMax = Math.max(...recs.slice(-WINDOW));
      next = Math.min(replicas, windowMax);
    }
    const lat = p99(util);
    const errPct = notReadyInEp ? Math.round((notReadyInEp / (readyN + notReadyInEp)) * 100) : 0;
    const secs = t * 15;
    const action =
      next > replicas ? `scale ${replicas} → ${next}` : next < replicas ? `scale ${replicas} → ${next}` : 'giữ nguyên';
    const prevReplicas = replicas;

    // Lời giải thích cho từng chu kỳ
    const notes: JSX.Element[] = [];
    notes.push(
      <p key="calc">
        {rps} req/s chia cho {readyN + notReadyInEp} pod {notReadyInEp ? 'trong endpoints' : 'Ready'} ≈ {Math.round(perPod)} req/s mỗi pod → CPU
        trung bình <b>{util}%</b>. HPA tính: ceil({replicas} × {util} / {TARGET}) = ceil({((replicas * util) / TARGET).toFixed(2)}) ={' '}
        {Math.ceil((replicas * util) / TARGET)}
        {inTol ? (
          <>
            , nhưng tỉ lệ {ratio.toFixed(2)} nằm trong ±10% nên <b>giữ nguyên</b>.
          </>
        ) : raw !== clamped ? (
          <>
            , kẹp vào [{MINR}, {MAXR}] → <b>{clamped}</b>.
          </>
        ) : (
          '.'
        )}
      </p>,
    );
    if (becameReady.length)
      notes.push(
        <p key="rdy">
          Pod mới {becameReady.join(', ')} đã qua readiness và vào endpoints, bắt đầu gánh tải.
        </p>,
      );
    if (crashed.length && !slowShown) {
      slowShown = true;
      notes.push(
        <p key="slow">
          Nhưng các pod mới ({crashed.join(', ')}) <b>không bao giờ Ready</b>: app cần ~25s để warm cache, còn liveness (bắt đầu sau 5s, trượt 3 lần
          × 5s) giết container ở giây thứ 20. Khởi động lại, lại bị giết: CrashLoopBackOff. HPA thêm pod mà không có thêm sức. Sửa: thêm{' '}
          <code>startupProbe</code> (deploy.yaml dòng 17–20).
        </p>,
      );
    }
    if (next > prevReplicas && !firstScaleShown) {
      firstScaleShown = true;
      notes.push(
        <p key="up">
          Tăng được làm <b>ngay</b>: HPA sửa <code>spec.replicas</code> của Deployment thành {next}, ReplicaSet tạo pod mới, scheduler xếp chỗ,
          kubelet chạy container. Pod mới phải qua readiness mới nhận traffic, nên phải tới chu kỳ sau tải mới giảm. Đó là lý do nên đặt mục
          tiêu 60–70% chứ không phải 90%: chừa chỗ cho khoảng trễ này.
        </p>,
      );
    }
    if (clamped < prevReplicas && next === prevReplicas) {
      notes.push(
        <p key="win">
          Đề xuất giảm xuống {clamped}, nhưng các đề xuất trong 60s qua là [{recs.slice(-WINDOW).join(', ')}], lớn nhất là <b>{windowMax}</b>.
          HPA chưa giảm: lỡ tải quay lại ngay thì khỏi phải scale lên lần nữa (chống "flapping").
        </p>,
      );
    }
    if (next < prevReplicas && !firstDownShown) {
      firstDownShown = true;
      notes.push(
        <p key="down">
          Cửa sổ 60s giờ chỉ còn đề xuất [{recs.slice(-WINDOW).join(', ')}] nên HPA giảm về <b>{next}</b>. Pod bị xoá nhận SIGTERM và rời endpoints
          (bài <a href="#/lesson/graceful-shutdown">Graceful shutdown</a>).
        </p>,
      );
    }
    if (util > 100)
      notes.push(
        <p key="hot">
          CPU vượt 100% của requests (pod được dùng tới limit 1000m), latency p99 tăng lên khoảng <b>{lat}ms</b>.
          {clamped === MAXR && raw > MAXR ? ' Đã chạm maxReplicas: HPA không thể thêm nữa.' : ''}
        </p>,
      );
    if (notReadyInEp && !noReadyShown) {
      noReadyShown = true;
      notes.push(
        <p key="nr">
          Không có readiness probe: pod mới được đưa vào endpoints ngay khi container chạy, lúc app chưa warm xong. Khoảng <b>{errPct}%</b> request
          trong chu kỳ này rơi vào pod chưa sẵn sàng và lỗi 502.
        </p>,
      );
    }

    r.step(
      {
        title: `t=${secs}s · ${rps} req/s: CPU ${util}% → ${action}`,
        note: <>{notes}</>,
        code: next !== prevReplicas ? 'deploy.yaml:27-36' : 'deploy.yaml:29-33',
        log: [
          log.app(`metrics: avg cpu ${util}% (${readyN} ready)`),
          next !== prevReplicas
            ? log.os(`hpa: New size: ${next}; reason: cpu resource utilization ${next > prevReplicas ? 'above' : 'below'} target`)
            : log.os(`hpa: desired=${clamped}${clamped < replicas ? ` (window max ${windowMax})` : ''}, giữ ${replicas}`),
          ...(crashed.length ? [log.warn(`${crashed.join(', ')}: Liveness failed → restart (CrashLoopBackOff)`)] : []),
          ...(errPct ? [log.warn(`ingress: ${errPct}% 502 Bad Gateway (pod chưa sẵn sàng)`)] : []),
        ],
      },
      () => {
        for (const p of s.pods) {
          if (becameReady.includes(p.id)) {
            p.st = 'Ready';
            p.inEp = true;
          }
          if (crashed.includes(p.id)) {
            p.st = 'Crash';
            p.inEp = false;
            p.restarts += 1;
            p.live = `live ✗ · r${p.restarts}`;
            p.liveTone = 'danger';
          }
          if (p.st === 'Ready') p.cpu = util;
        }
        // scale
        if (next > replicas) {
          for (let i = replicas; i < next; i++) {
            const np = mk(i, 'Starting');
            np.inEp = probe === 'noReady';
            np.cpu = 0;
            np.live = probe === 'slowStart' ? 'live: chờ 5s' : 'startup…';
            np.liveTone = 'kernel';
            s.pods.push(np);
          }
        } else if (next < replicas) {
          s.pods = s.pods.slice(0, next);
        }
        replicas = next;
        syncUp();
        s.chart.push({ t: secs, rps, replicas: next, ready: s.pods.filter((p) => p.st === 'Ready').length, util });
        s.hpa = [
          [`t=${secs}s · ${rps} req/s`, 'muted'],
          [`CPU trung bình ${util}%`, util > 100 ? 'danger' : util > 70 ? 'kernel' : 'ok'],
          [`ceil(${prevReplicas}×${util}/${TARGET}) = ${Math.ceil((prevReplicas * util) / TARGET)}${inTol ? ' (±10%)' : ''}`, 'muted'],
          [
            next !== prevReplicas ? `→ ${action}` : clamped < prevReplicas ? `→ chờ cửa sổ (max ${windowMax})` : '→ giữ nguyên',
            next > prevReplicas ? 'app' : next < prevReplicas ? 'kernel' : 'muted',
          ],
          [`p99 ≈ ${lat}ms`, lat > 300 ? 'danger' : lat > 120 ? 'kernel' : 'ok'],
        ];
        s.banner = errPct ? [`${errPct}% request → 502 (pod chưa sẵn sàng)`, 'danger'] : crashed.length ? ['pod mới CrashLoopBackOff (liveness giết sớm)', 'danger'] : ['', 'muted'];
        s.hl = ['hpa', ...(next !== prevReplicas ? s.pods.map((_, i) => `p${i}`).slice(Math.min(prevReplicas, next)) : [])];
      },
    );
  }

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            <b>Ingress</b> là cửa HTTP vào cluster: một IP, một chứng chỉ, định tuyến theo host/path tới Service, gửi thẳng tới pod trong
            endpoints. <b>Readiness</b> quyết định pod có trong endpoints hay không (tạm rút, không restart); <b>liveness</b> quyết định có restart
            container hay không (chỉ dành cho tình trạng không tự hồi phục được); <b>startupProbe</b> che chở lúc khởi động. <b>HPA</b> đọc CPU
            mỗi 15s, tính <code>ceil(current × metric / target)</code>, tăng ngay, giảm từ từ.
          </p>
          <p>
            Thử đổi "Kiểu tải" (tăng vọt, lên rồi xuống) và "Cấu hình probe" trong Inputs: liveness gọi DB, không có readiness, thiếu startupProbe.
          </p>
        </>
      ),
      log: log.ok(`kết thúc: ${replicas} pod, probe ${PROBE_NAME[probe]}`),
    },
    () => {
      s.hl = ['hpa', 'ing'];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const POD_X0 = 302;
const POD_W = 122;
const POD_Y = 110;
const podX = (i: number) => POD_X0 + i * (POD_W + 8);

const ST: Record<PodSt, { text: string; tone: Tone }> = {
  Ready: { text: 'Ready', tone: 'ok' },
  NotReady: { text: 'NotReady', tone: 'danger' },
  Starting: { text: 'khởi động', tone: 'kernel' },
  Restarting: { text: 'restart…', tone: 'danger' },
  Crash: { text: 'CrashLoop', tone: 'danger' },
  Terminating: { text: 'Terminating', tone: 'muted' },
};

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const h = (k: string) => s.hl.includes(k);
  const at = (w: Where): [number, number] => {
    if (w === 'client') return [91, 50];
    if (w === 'ing') return [286, 120];
    if (w === 'web') return [693, 76];
    if (w === 'db') return [864, 76];
    const i = Number(w.slice(1));
    return [podX(i) + POD_W / 2, 104];
  };
  const eps = s.pods.filter((p) => p.inEp);

  // Biểu đồ
  const CX0 = 350;
  const CW = 64;
  const BASE = 500;
  const barH = (n: number) => n * 30;
  const cpuY = (u: number) => BASE - (Math.min(u, 200) / 200) * 190;

  return (
    <Stage label="Ingress, probe và HPA">
      {/* Dây */}
      <Wire from={[91, 74]} to={[91, 84]} tone="app" active={h('client')} />
      <Wire from={[286, 150]} to={[302, 60]} tone="net" active={h('ing') && h('svc')} />
      {s.pods.map((p, i) => (
        <Wire key={`w${p.id}`} from={[452, 98]} to={[podX(i) + POD_W / 2, POD_Y]} tone="net" dashed={!p.inEp} active={h(`p${i}`) && h('ing')} />
      ))}

      {/* Client + Ingress */}
      <Box x={16} y={10} w={150} h={64} title="người dùng" sub="https://shop.vn" tone="app" active={h('client')} />
      <Box x={16} y={84} w={270} h={200} title="Ingress controller" sub="nginx · LB 34.120.5.9:443" tone="net" active={h('ing')}>
        <text x={12} y={170} className="mono" fontSize={11}>
          {s.upstream}
        </text>
        <text x={12} y={188} className="label" fontSize={12.5}>
          (IP pod lấy thẳng từ EndpointSlice)
        </text>
      </Box>
      <Html x={26} y={132} w={250} h={100}>
        <MiniTable
          tone="net"
          head={['host', 'path', '→ service']}
          rows={[
            ['shop.vn', '/api', 'api:80'],
            ['shop.vn', '/', 'web:80'],
          ]}
          highlight={s.ruleHl >= 0 ? [s.ruleHl] : []}
        />
      </Html>

      {/* HPA */}
      <Box x={16} y={298} w={270} h={236} title="HPA api" sub={`CPU mục tiêu ${TARGET}% · ${MINR}–${MAXR} pod`} tone="dns" active={h('hpa')}>
        {s.hpa.map(([t, tone], i) => (
          <text key={i} x={12} y={66 + i * 24} className={`label tone-${tone} tone-text`} fontSize={14} fontWeight={i === 3 ? 700 : 500}>
            {t}
          </text>
        ))}
      </Box>

      {/* Services + DB */}
      <Box x={302} y={10} w={300} h={88} title="Service api" sub={`${eps.length} endpoint · ${s.pods.length} pod`} tone="net" active={h('svc')}>
        <text x={12} y={72} className="mono" fontSize={11}>
          {eps.length ? eps.map((p) => p.id).join(' ') : '(không có endpoint nào)'}
        </text>
      </Box>
      <Box x={618} y={10} w={150} h={88} title="Service web" sub="web-1 · Ready" tone="net" active={h('web')} />
      <Box x={784} y={10} w={160} h={88} title="postgres" sub={s.db[0]} tone={s.db[1] === 'danger' ? 'danger' : 'hw'} active={h('db')} />

      {/* Pods */}
      {[0, 1, 2, 3, 4].map((i) => {
        const p = s.pods[i];
        if (!p) return <Box key={`e${i}`} x={podX(i)} y={POD_Y} w={POD_W} h={140} tone="muted" dashed dim />;
        const st = ST[p.st];
        const barW = POD_W - 24;
        return (
          <g key={`slot${i}`}>
            <Box
              x={podX(i)}
              y={POD_Y}
              w={POD_W}
              h={140}
              title={p.id}
              sub={p.ip}
              tone={p.st === 'Crash' || p.st === 'Restarting' ? 'danger' : 'app'}
              active={h(`p${i}`)}
              dashed={!p.inEp}
            >
              <rect x={12} y={48} width={barW} height={9} rx={4} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)' }} />
              <rect
                x={12}
                y={48}
                width={(Math.min(p.cpu, 200) / 200) * barW}
                height={9}
                rx={4}
                className={`tone-${p.cpu > 100 ? 'danger' : p.cpu > 70 ? 'kernel' : 'ok'}`}
                style={{ fill: 'var(--tone)' }}
              />
              <text x={12} y={74} className="label" fontSize={13}>
                CPU {p.cpu}%
              </text>
            </Box>
            <Pill x={podX(i) + 10} y={POD_Y + 84} text={st.text} tone={st.tone} solid={p.st === 'Ready'} />
            <Pill x={podX(i) + 10} y={POD_Y + 110} text={p.live} tone={p.liveTone} />
          </g>
        );
      })}

      {/* Biểu đồ HPA */}
      <Box x={302} y={262} w={642} h={272} tone="muted" title="Tải & số pod theo thời gian" />
      {!s.banner[0] && <Label x={934} y={283} anchor="end" size={12.5} tone="muted">
        cột: số pod (đặc = Ready) · chấm: CPU tb · đứt: mục tiêu
      </Label>}
      <line x1={CX0 - 20} x2={930} y1={BASE} y2={BASE} style={{ stroke: 'var(--line-2)' }} />
      <line x1={CX0 - 20} x2={930} y1={cpuY(TARGET)} y2={cpuY(TARGET)} className="tone-dns" style={{ stroke: 'var(--tone)', strokeDasharray: '6 5' }} />
      <Label x={CX0 - 22} y={cpuY(TARGET) + 4} anchor="end" size={11} tone="dns">
        60%
      </Label>
      {s.chart.map((c, i) => {
        const cx = CX0 + i * CW + 18;
        const uy = cpuY(c.util);
        const prev = s.chart[i - 1];
        return (
          <g key={c.t}>
            <rect x={cx - 17} y={BASE - barH(c.replicas)} width={34} height={barH(c.replicas)} rx={3} className="tone-app" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
            <rect x={cx - 17} y={BASE - barH(c.ready)} width={34} height={barH(c.ready)} rx={3} className="tone-app" style={{ fill: 'var(--tone)', opacity: 0.55 }} />
            <text x={cx} y={BASE - 6} textAnchor="middle" fontSize={12} fontWeight={700}>
              {c.replicas}
            </text>
            {prev && (
              <line x1={cx - CW} y1={cpuY(prev.util)} x2={cx} y2={uy} className={`tone-${c.util > 100 ? 'danger' : 'kernel'}`} style={{ stroke: 'var(--tone)', strokeWidth: 2 }} />
            )}
            <circle cx={cx} cy={uy} r={4} className={`tone-${c.util > 100 ? 'danger' : 'kernel'}`} style={{ fill: 'var(--tone)' }} />
            <text x={cx + 7} y={Math.max(uy - 7, 322)} fontSize={11.5} className={`tone-${c.util > 100 ? 'danger' : 'kernel'}`} style={{ fill: 'var(--tone)' }}>
              {c.util}%
            </text>
            <text x={cx} y={306} textAnchor="middle" fontSize={11} className="mono">
              {c.rps}r/s
            </text>
            <text x={cx} y={518} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
              {c.t}s
            </text>
          </g>
        );
      })}

      {s.pkt && <Packet key={s.pkt.key} x={at(s.pkt.at)[0]} y={at(s.pkt.at)[1]} layers={s.pkt.layers} caption={s.pkt.caption} />}

      {s.banner[0] && (
        <Html x={540} y={268} w={396} h={28}>
          <div
            style={{
              border: `1.5px solid var(--c-${s.banner[1]})`,
              background: 'var(--panel)',
              color: `var(--c-${s.banner[1]})`,
              borderRadius: 8,
              padding: '2px 10px',
              fontSize: 14,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
            }}
          >
            ⚠ {s.banner[0]}
          </div>
        </Html>
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần Ingress?</h2>
      <p>Mô phỏng giữ ingress-nginx để giải thích hệ thống đã triển khai. Dự án ingress-nginx của cộng đồng Kubernetes đã ngừng bảo trì từ tháng 3/2026; cấu hình trong bài là ví dụ legacy. Với triển khai mới, chọn controller còn được duy trì hoặc Gateway API và kiểm tra tương thích annotation khi di chuyển. Việc ngừng bảo trì controller này không đồng nghĩa API Ingress hay mọi sản phẩm NGINX đều ngừng hoạt động.</p>
      <p>
        Mỗi Service kiểu <code>LoadBalancer</code> tốn một load balancer và một IP public của cloud. Có 20 service là 20 LB, 20 chứng chỉ. Ingress
        gom tất cả vào <b>một</b> cửa L7: một IP, TLS terminate ở một chỗ, định tuyến theo host và path. Ingress controller là phần mềm thật
        (ingress-nginx, Traefik, HAProxy, AWS Load Balancer Controller…); object Ingress chỉ là cấu hình. Thế hệ mới hơn là <b>Gateway API</b>{' '}
        (Gateway, HTTPRoute) tách quyền của người vận hành hạ tầng và người viết route, hỗ trợ chia traffic theo trọng số cho canary.
      </p>

      <h2>Readiness, liveness, startup</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Readiness</th>
            <th>Liveness</th>
            <th>Startup</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Câu hỏi</td>
            <td>Có nên nhận traffic lúc này?</td>
            <td>Tiến trình có bị kẹt vĩnh viễn?</td>
            <td>Đã khởi động xong chưa?</td>
          </tr>
          <tr>
            <td>Trượt thì</td>
            <td>Rút khỏi endpoints, không restart</td>
            <td>kubelet restart container</td>
            <td>Hết failureThreshold thì restart</td>
          </tr>
          <tr>
            <td>Nên kiểm tra</td>
            <td>Đã warm xong, không đang shutdown, tài nguyên cục bộ (pool) còn</td>
            <td>Chỉ chính tiến trình: event loop còn chạy, không deadlock</td>
            <td>Cùng endpoint với liveness, cho thời gian dài</td>
          </tr>
          <tr>
            <td>Không nên</td>
            <td>Gọi dependency dùng chung (một DB chết → rút mọi pod)</td>
            <td>Gọi DB, Redis, service khác</td>
            <td>Bỏ qua khi app khởi động chậm</td>
          </tr>
        </tbody>
      </table>

      <h2>HPA tính toán thế nào</h2>
      <p>
        <code>desired = ceil(currentReplicas × currentMetric / targetMetric)</code>. Ví dụ 2 pod đang 85% CPU, mục tiêu 60%:{' '}
        <code>ceil(2 × 85/60) = ceil(2.83) = 3</code>. Các chi tiết đáng nhớ:
      </p>
      <ul>
        <li>
          % CPU tính theo <code>resources.requests</code>. Không khai báo requests thì HPA theo CPU không hoạt động (<code>&lt;unknown&gt;/60%</code>).
        </li>
        <li>Tolerance 10%: tỉ lệ trong khoảng 0.9–1.1 thì không làm gì.</li>
        <li>
          Pod chưa Ready hoặc vừa khởi động được tính thận trọng (HPA thật coi chúng như dùng 0% khi tính tăng), để không scale vọt vì CPU khởi
          động. Mô phỏng này đơn giản hoá: chỉ lấy trung bình trên pod Ready.
        </li>
        <li>
          <code>behavior</code>: scale up mặc định không chờ (tối đa gấp đôi hoặc +4 pod mỗi 15s); scale down chờ cửa sổ 300s và lấy đề xuất lớn
          nhất trong cửa sổ.
        </li>
        <li>
          Có thể scale theo metric khác: memory, request/giây từ Prometheus (prometheus-adapter), độ dài hàng đợi (KEDA cho Kafka, RabbitMQ, SQS).
          Với service I/O-bound, CPU thường là tín hiệu kém; request/s hoặc độ trễ tốt hơn.
        </li>
        <li>
          HPA thêm pod nhưng node hết chỗ thì pod Pending; cần <b>Cluster Autoscaler</b> hoặc Karpenter để thêm node (bài{' '}
          <a href="#/lesson/k8s-architecture">Kiến trúc Kubernetes</a>).
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Liveness gọi DB: DB chậm một chút là toàn bộ pod bị restart cùng lúc.</li>
        <li>Không có readiness: mỗi lần deploy hoặc scale đều có một loạt 502 lúc pod mới chưa warm xong.</li>
        <li>
          Liveness quá gắt (timeout 1s, threshold 1): GC pause hay một request nặng làm pod bị restart oan. Dùng threshold 3, timeout vài giây.
        </li>
        <li>App khởi động chậm (JVM, warm cache) mà không có startupProbe: liveness giết trước khi app kịp lên, CrashLoopBackOff.</li>
        <li>
          HPA và <code>replicas</code> trong YAML cùng điều khiển số pod: mỗi lần <code>kubectl apply</code> đặt lại về con số trong file. Bỏ trường{' '}
          <code>replicas</code> khỏi manifest khi đã dùng HPA.
        </li>
        <li>Mục tiêu CPU quá cao (90%): pod mới mất 30–60s mới gánh được tải, trong lúc đó các pod cũ quá tải.</li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`kubectl get ingress -A
kubectl describe ingress shop          # rules + backend endpoints
kubectl logs -n ingress-nginx deploy/ingress-nginx-controller | tail

kubectl describe pod api-xxx           # Events: Readiness/Liveness probe failed
kubectl get pods -o wide -w            # cột RESTARTS
kubectl get endpointslices -l kubernetes.io/service-name=api -w

kubectl top pods -l app=api            # CPU/RAM từ metrics-server
kubectl get hpa api -w
kubectl describe hpa api               # điều kiện, lý do scale

# tạo tải để xem HPA phản ứng
kubectl run load --rm -it --image=grafana/k6 -- run - <script.js`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/k8s-deployment">Deployment & Service</a>, <a href="#/lesson/graceful-shutdown">Graceful shutdown</a>,{' '}
        <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a>, <a href="#/lesson/heartbeat">Heartbeat</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'k8s-ingress-hpa',
  section: 'infra',
  order: 746,
  level: 'Middle',
  title: 'Kubernetes: Ingress, probe & autoscaling',
  short: 'Ingress, probe & HPA',
  summary: 'Ingress đưa traffic từ ngoài vào, liveness/readiness probe quyết định pod nào nhận request, HPA tự thêm pod khi tải tăng.',
  code: [
    { name: 'ingress.yaml', lang: 'text', source: INGRESS_YAML, caption: 'Ingress: host/path → Service' },
    { name: 'deploy.yaml', lang: 'text', source: DEPLOY_YAML, caption: 'Probe + HorizontalPodAutoscaler' },
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Health endpoint trong app' },
  ],
  inputs: [
    {
      key: 'load',
      label: 'Kiểu tải',
      type: 'select',
      options: [
        { value: 'ramp', label: 'Tăng dần 200 → 600 req/s' },
        { value: 'spike', label: 'Tăng vọt 200 → 600 req/s' },
        { value: 'wave', label: 'Lên 600 rồi xuống 200 (scale down)' },
      ],
    },
    {
      key: 'probe',
      label: 'Cấu hình probe',
      type: 'select',
      options: [
        { value: 'ok', label: 'Đúng: readiness + liveness + startup' },
        { value: 'liveDb', label: 'Sai: liveness gọi DB' },
        { value: 'noReady', label: 'Sai: không có readiness probe' },
        { value: 'slowStart', label: 'Sai: thiếu startupProbe, app khởi động chậm' },
      ],
    },
  ],
  defaults: { load: 'ramp', probe: 'ok' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Người dùng / pod api' },
    { tone: 'net', label: 'Ingress, Service' },
    { tone: 'dns', label: 'HPA, mục tiêu CPU' },
    { tone: 'ok', label: 'Ready / khoẻ' },
    { tone: 'kernel', label: 'Đang khởi động / CPU cao' },
    { tone: 'danger', label: 'Probe trượt / crash / quá tải' },
  ],
};

export default lesson;
