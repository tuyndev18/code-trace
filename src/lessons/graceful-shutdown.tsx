import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Hop = 'cl' | 'la' | 'lb' | 'ka';

interface Req {
  id: string;
  label: string;
  start: number;
  end: number;
  pod: 'a' | 'b';
  result: 'run' | 'ok' | 'fail';
  why: string;
}

interface S {
  t: number;
  a: {
    phase: string;
    ready: boolean;
    listening: boolean;
    proc: string;
    procTone: Tone;
    pool: string;
    poolTone: Tone;
    consumer: string;
    consumerTone: Tone;
  };
  b: { ready: boolean; line: string };
  lbA: 'in' | 'removing' | 'out';
  kube: string[];
  reqs: Req[];
  marks: { t: number; text: string; tone: Tone }[];
  pkt: { key: string; hop: Hop; text: string; tone: Tone } | null;
  hl: string[];
}

/* ---------------- Code ---------------- */

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'main.go',
    source: `// main.go: graceful shutdown trên Kubernetes (net/http, pgxpool, kafka-go)
func main() {
	pool, _ := pgxpool.New(context.Background(), dsn) // 10 kết nối
	reader := kafka.NewReader(kafka.ReaderConfig{Brokers: brokers, GroupID: "orders", Topic: "orders"})
	var shuttingDown atomic.Bool
	mux := http.NewServeMux()
	mux.HandleFunc("/readyz", func(w http.ResponseWriter, r *http.Request) { «readyz»
		if shuttingDown.Load() { w.WriteHeader(503) }
	})
	mux.HandleFunc("/livez", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) })
	srv := &http.Server{Addr: ":3000", Handler: mux}
	go srv.ListenAndServe()

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM) «sigterm»
	defer stop()
	<-ctx.Done()
	log.Println("SIGTERM: bắt đầu shutdown")
	shuttingDown.Store(true)                                // 1. readiness → 503 «flag»
	time.AfterFunc(20*time.Second, func() { os.Exit(1) })   // chốt chặn: 5s preStop + 20s < 30s «force»
	// 2. đóng listener + keep-alive rảnh, 3. chờ request đang chạy xong
	srv.Shutdown(context.Background()) «close,idle,wait»
	reader.Close()                                          // 4. commit offset, rời group «consumer»
	pool.Close()                                            //    trả kết nối DB «pool»
	log.Println("shutdown xong")
	os.Exit(0)                                              // 5. thoát trước hạn grace «exit0»
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: graceful shutdown cho Node.js trên Kubernetes
import http from "node:http";
import { app } from "./app";        // express
import { pool } from "./db";        // pg.Pool, 10 kết nối
import { consumer } from "./kafka"; // kafkajs consumer (group "orders")

let shuttingDown = false;
app.get("/readyz", (req, res) => res.status(shuttingDown ? 503 : 200).end()); «readyz»
app.get("/livez", (req, res) => res.end("ok"));
const server = http.createServer(app).listen(3000);

process.on("SIGTERM", async () => { «sigterm»
  console.log("SIGTERM: bắt đầu shutdown");
  shuttingDown = true;                             // 1. readiness → 503 «flag»
  const closed = new Promise((r) => server.close(r)); // 2. ngừng nhận kết nối mới «close»
  server.closeIdleConnections();                   //    đóng keep-alive đang rảnh «idle»
  setTimeout(() => process.exit(1), 20_000).unref(); // chốt chặn: 5s preStop + 20s < 30s «force»
  await closed;                                    // 3. chờ request đang chạy xong «wait»
  await consumer.disconnect();                     // 4. commit offset, rời group «consumer»
  await pool.end();                                //    trả kết nối DB «pool»
  console.log("shutdown xong");
  process.exit(0);                                 // 5. thoát trước hạn grace «exit0»
});
`,
  },
  java: {
    file: 'GracefulShutdown.java',
    source: `// GracefulShutdown.java: Spring Boot 3 trên Kubernetes
// application.yml:
//   server.shutdown: graceful            # Tomcat ngừng accept, đóng keep-alive rảnh «close,idle»
//   spring.lifecycle.timeout-per-shutdown-phase: 20s  # chốt chặn: 5s preStop + 20s < 30s «force»
//   management.endpoint.health.probes.enabled: true   # /readyz = nhóm readiness «readyz»
@Component
@RequiredArgsConstructor
class GracefulShutdown {
  private final ApplicationEventPublisher events;
  private final KafkaListenerEndpointRegistry kafka; // consumer group "orders"
  private final HikariDataSource pool;               // 10 kết nối

  // JVM nhận SIGTERM → shutdown hook → Spring đóng context
  @EventListener(ContextClosedEvent.class) «sigterm»
  void onSigterm() {
    log.info("SIGTERM: bắt đầu shutdown");
    AvailabilityChangeEvent.publish(events, this, ReadinessState.REFUSING_TRAFFIC); // 1. readiness → 503 «flag»
  } // tiếp theo: Tomcat chờ request đang chạy xong (tối đa 20s) «wait»

  @PreDestroy
  void cleanup() {
    kafka.stop();               // 4. commit offset, rời group «consumer»
    pool.close();               //    trả kết nối DB «pool»
    log.info("shutdown xong");  // 5. hook xong, JVM thoát trước hạn grace «exit0»
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: graceful shutdown trên Kubernetes (ASP.NET Core)
var builder = WebApplication.CreateBuilder(args);
builder.Services.Configure<HostOptions>(o =>
    o.ShutdownTimeout = TimeSpan.FromSeconds(20));      // chốt chặn: 5s preStop + 20s < 30s «force»
var app = builder.Build();
var pool = NpgsqlDataSource.Create(connStr);            // 10 kết nối
var consumer = new ConsumerBuilder<string, string>(kafkaCfg).Build(); // group "orders"

var shuttingDown = false;
app.MapGet("/readyz", () => shuttingDown ? Results.StatusCode(503) : Results.Ok()); «readyz»
app.MapGet("/livez", () => "ok");

// Host bắt SIGTERM, gọi ApplicationStopping rồi dừng Kestrel
app.Lifetime.ApplicationStopping.Register(() => «sigterm»
{
    app.Logger.LogInformation("SIGTERM: bắt đầu shutdown");
    shuttingDown = true;                                // 1. readiness → 503 «flag»
});
await app.RunAsync("http://0.0.0.0:3000"); // 2. Kestrel ngừng accept, đóng keep-alive rảnh «close,idle»
                                           // 3. RunAsync chỉ trả về khi request đang chạy xong «wait»
consumer.Close();                          // 4. commit offset, rời group «consumer»
await pool.DisposeAsync();                 //    trả kết nối DB «pool»
app.Logger.LogInformation("shutdown xong");
return 0;                                  // 5. thoát trước hạn grace «exit0»
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: graceful shutdown trên Kubernetes (axum, sqlx, rdkafka)
static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);

async fn readyz() -> StatusCode { «readyz»
    if SHUTTING_DOWN.load(SeqCst) { StatusCode::SERVICE_UNAVAILABLE } else { StatusCode::OK }
}

#[tokio::main]
async fn main() {
    let pool = PgPoolOptions::new().max_connections(10).connect(DSN).await.unwrap();
    let consumer: StreamConsumer = kafka_config("orders").create().unwrap();
    let app = Router::new().route("/readyz", get(readyz)).route("/livez", get(|| async { "ok" }));
    let listener = tokio::net::TcpListener::bind("0.0.0.0:3000").await.unwrap();

    let mut sigterm = signal(SignalKind::terminate()).unwrap(); «sigterm»
    let shutdown = async move {
        sigterm.recv().await;
        println!("SIGTERM: bắt đầu shutdown");
        SHUTTING_DOWN.store(true, SeqCst);                            // 1. readiness → 503 «flag»
        tokio::spawn(async { sleep(Duration::from_secs(20)).await; exit(1) }); // chốt chặn «force»
    };
    // 2. ngừng accept + đóng keep-alive rảnh, 3. chờ request đang chạy xong
    axum::serve(listener, app).with_graceful_shutdown(shutdown).await.unwrap(); «close,idle,wait»
    consumer.unsubscribe();   // 4. commit offset, rời group «consumer»
    pool.close().await;       //    trả kết nối DB «pool»
    println!("shutdown xong");
    exit(0);                  // 5. thoát trước hạn grace «exit0»
}
`,
  },
};

const DEPLOY_YAML = `# deployment.yaml (rút gọn)
apiVersion: apps/v1
kind: Deployment
metadata: { name: api }
spec:
  replicas: 2
  strategy:
    rollingUpdate: { maxSurge: 1, maxUnavailable: 0 }
  template:
    spec:
      terminationGracePeriodSeconds: 30   # tính từ lúc xoá pod, gồm cả preStop
      containers:
        - name: api
          image: shop/api:v2
          command: ["node", "server.js"]  # node là PID 1 → nhận được SIGTERM
          readinessProbe:
            httpGet: { path: /readyz, port: 3000 }
            periodSeconds: 2
          lifecycle:
            preStop:
              exec: { command: ["sleep", "5"] }  # chờ LB gỡ endpoint
`;

const TERM_SH = `$ kubectl rollout restart deploy/api
$ kubectl get pods -w
api-a   1/1   Running       0   2d
api-b   0/1   Running       0   3s     # chưa Ready
api-b   1/1   Running       0   9s     # readiness ok
api-a   1/1   Terminating   0   2d     # t = 0
$ kubectl get endpointslices -l kubernetes.io/service-name=api -w
$ kubectl logs api-a -f
SIGTERM: bắt đầu shutdown
shutdown xong
$ kubectl get events --field-selector involvedObject.name=api-a
Killing   Stopping container api
$ kubectl describe pod api-a | grep -A2 "Last State"
Reason: Error   Exit Code: 137     # 128 + 9: bị SIGKILL
`;

function ref(file: string, src: string, ...frags: string[]) {
  const lines = src.split('\n');
  const nums = frags.map((raw) => {
    const m = /^([\s\S]*)@(\d+)$/.exec(raw);
    const f = m ? m[1] : raw;
    let n = m ? Number(m[2]) : 1;
    const i = lines.findIndex((l) => l.includes(f) && --n === 0);
    if (i < 0) throw new Error(`${file}: không thấy "${raw}"`);
    return i + 1;
  });
  return `${file}:${nums.join(',')}`;
}
const sv = (...anchors: string[]) => `server:${anchors.map((a) => '@' + a).join(',')}`;
const dy = (...f: string[]) => ref('deployment.yaml', DEPLOY_YAML, ...f);
const tm = (...f: string[]) => ref('terminal.sh', TERM_SH, ...f);

/* ---------------- Mô phỏng ---------------- */

const GRACE = 30;
const FORCE = 20;

function build(inputs: Record<string, unknown>) {
  const handler = inputs.handler !== false;
  const prestop = inputs.prestop !== false;
  const long = String(inputs.dur ?? 'short') === 'long';
  const tSig = prestop ? 5 : 0;

  const r = recorder<S>({
    t: -3,
    a: {
      phase: 'Running',
      ready: true,
      listening: true,
      proc: 'app: đang chạy',
      procTone: 'ok',
      pool: 'DB pool: 10 kết nối mở',
      poolTone: 'hw',
      consumer: 'Kafka: trong group "orders"',
      consumerTone: 'net',
    },
    b: { ready: false, line: 'readiness: chưa ok' },
    lbA: 'in',
    kube: ['rollout: api v1 → v2', 'tạo pod-b (v2)'],
    reqs: [],
    marks: [],
    pkt: null,
    hl: ['podb', 'kube'],
  });
  const s = r.state;
  const R1 = long
    ? { id: 'r1', label: 'GET /export.csv', start: -1, end: 44 }
    : { id: 'r1', label: 'POST /orders', start: -1, end: 7 };
  const mark = (t: number, text: string, tone: Tone) => {
    const same = s.marks.find((m) => m.t === t);
    if (same) same.text = `${same.text} + ${text}`;
    else s.marks.push({ t, text, tone });
  };
  const req = (id: string) => s.reqs.find((x) => x.id === id)!;
  const pk = (hop: Hop, text: string, tone: Tone, key: string) => {
    s.pkt = { key, hop, text, tone };
  };

  /* ---------- 1. Rolling update ---------- */
  r.step(
    {
      title: 'Deploy v2: Kubernetes tạo pod-b, chờ nó Ready',
      note: (
        <>
          <p>
            Bạn chạy <code>kubectl rollout restart</code> (hoặc CI đổi image). Với <code>maxSurge: 1, maxUnavailable: 0</code>, Kubernetes tạo{' '}
            <b>pod-b</b> (v2) trước, và chỉ khi pod-b <b>Ready</b> mới bắt đầu tắt pod-a (v1).
          </p>
          <p>
            "Ready" do <b>readiness probe</b> quyết định: kubelet gọi <code>GET /readyz</code> mỗi 2 giây. Chưa trả 200 thì pod chưa được đưa vào danh
            sách endpoint, chưa nhận traffic.
          </p>
        </>
      ),
      code: dy('rollingUpdate', 'readinessProbe', 'httpGet'),
      log: [log.os('deployment api: rolling update v1 → v2'), log.os('pod-b: Running, readiness 503 (đang khởi động)')],
    },
  );

  r.step(
    {
      title: 'pod-b Ready: được thêm vào endpoint',
      note: (
        <p>
          <code>/readyz</code> của pod-b trả 200. Endpoint controller thêm IP pod-b vào EndpointSlice của Service; kube-proxy và Ingress controller cập
          nhật và bắt đầu chia request cho cả hai pod. Giờ mới tới lượt pod-a bị tắt.
        </p>
      ),
      code: tm('api-b   1/1'),
      log: log.ok('pod-b Ready → endpoints: [pod-a, pod-b]'),
    },
    () => {
      s.t = -2;
      s.b = { ready: true, line: 'nhận traffic' };
      s.kube = ['rollout: api v1 → v2', 'pod-b Ready ✓', 'tiếp theo: tắt pod-a'];
      mark(-2, 'pod-b Ready', 'ok');
      s.hl = ['podb', 'lb'];
    },
  );

  r.step(
    {
      title: `Client gửi ${R1.label} tới pod-a`,
      note: long ? (
        <p>
          Một người dùng bấm <b>xuất báo cáo CSV</b>: request này cần ~45 giây (đọc hàng triệu dòng rồi stream về). Nó đang chạy trên pod-a, đúng lúc
          pod-a sắp bị tắt. Hãy để ý: 45 giây dài hơn <code>terminationGracePeriodSeconds: 30</code>.
        </p>
      ) : (
        <p>
          Một người dùng đặt hàng: <code>POST /orders</code> ghi DB, gọi cổng thanh toán, tổng cộng ~8 giây. Request đang chạy trên pod-a, đúng lúc
          pod-a sắp bị tắt. Nếu nó bị cắt giữa chừng, người dùng thấy lỗi dù có thể tiền đã bị trừ.
        </p>
      ),
      log: log.net(`${R1.label} → ingress → pod-a (dự kiến ${R1.end - R1.start}s)`),
    },
    () => {
      s.t = -1;
      s.reqs.push({ ...R1, pod: 'a', result: 'run', why: 'đang chạy' });
      pk('la', 'r1', 'app', 'r1');
      s.hl = ['client', 'lb', 'poda'];
    },
  );

  /* ---------- 2. Xoá pod ---------- */
  r.step(
    {
      title: 't = 0: pod-a bị xoá → Terminating',
      note: (
        <>
          <p>
            Kubernetes đánh dấu pod-a <b>Terminating</b>. Từ khoảnh khắc này, <b>hai việc chạy song song, không chờ nhau</b>:
          </p>
          <ol>
            <li>Endpoint controller gỡ pod-a khỏi EndpointSlice, rồi kube-proxy, Ingress, cloud LB lần lượt cập nhật.</li>
            <li>
              Kubelet trên node chạy <code>preStop</code> (nếu có), rồi gửi <b>SIGTERM</b> cho PID 1 trong container.
            </li>
          </ol>
          <p>
            Đồng hồ <code>terminationGracePeriodSeconds: 30</code> bắt đầu đếm ngay bây giờ, tính cả thời gian preStop. Hết 30 giây mà tiến trình còn
            sống thì kubelet gửi <b>SIGKILL</b>, không thương lượng.
          </p>
        </>
      ),
      code: dy('terminationGracePeriodSeconds'),
      log: [log.os('pod-a: Terminating (grace 30s)'), log.os('endpoint controller: remove pod-a · kubelet: stop container')],
    },
    () => {
      s.t = 0;
      s.a.phase = 'Terminating';
      s.lbA = 'removing';
      s.kube = ['pod-a: Terminating', `hạn SIGKILL: t = ${GRACE}s`, prestop ? 'chạy preStop…' : 'gửi SIGTERM ngay'];
      mark(0, 'xoá pod', 'kernel');
      s.pkt = null;
      s.hl = ['kube', 'poda', 'lb'];
    },
  );

  r.step(
    {
      title: 'Đường 1: gỡ endpoint, nhưng LB biết chậm',
      note: (
        <>
          <p>
            Việc gỡ pod-a khỏi danh sách đi qua nhiều tầng: API server → EndpointSlice → kube-proxy trên <b>từng node</b> viết lại iptables/IPVS →
            Ingress controller (nginx) reload upstream → có khi thêm cả cloud load balancer bên ngoài. Mỗi tầng mất từ vài trăm mili giây tới vài giây.
          </p>
          <p>
            Trong khoảng đó, LB <b>vẫn gửi request mới tới pod-a</b>. Đây là điểm mấu chốt mà nhiều người bỏ qua: SIGTERM có thể tới trước khi traffic
            ngừng tới.
          </p>
        </>
      ),
      code: tm('get endpointslices'),
      log: log.warn('ingress: upstream vẫn còn pod-a (đang lan truyền)'),
    },
    () => {
      s.hl = ['lb'];
    },
  );

  // Các bước SIGTERM, dùng chung cho có/không preStop
  const sigtermSteps = () => {
    if (!handler) {
      r.step(
        {
          title: `t = ${tSig}s: SIGTERM → app chết ngay lập tức`,
          note: (
            <>
              <p>
                Không có handler SIGTERM (<code>signal.NotifyContext</code> ở Go, <code>process.on("SIGTERM")</code> ở Node, shutdown hook của
                Spring/ASP.NET, <code>tokio::signal</code> ở Rust), tiến trình dùng hành vi mặc định của tín hiệu: <b>thoát ngay</b>. Mọi socket bị đóng đột ngột:
                request <code>{R1.label}</code> đang chạy dở bị cắt. Ingress thấy kết nối tới upstream bị reset nên trả <b>502 Bad Gateway</b> cho
                client.
              </p>
              <p>Nếu đơn hàng đã ghi DB nhưng chưa trả response, người dùng sẽ bấm lại và có thể tạo đơn trùng.</p>
            </>
          ),
          code: sv('sigterm'),
          log: [log.os(`kubelet → pod-a: SIGTERM (t=${tSig}s)`), log.warn('app: exited (signal SIGTERM) · in-flight bị cắt'), log.warn(`${R1.label} → 502 Bad Gateway`)],
        },
        () => {
          s.t = tSig;
          mark(tSig, 'SIGTERM', 'danger');
          s.a.ready = false;
          s.a.listening = false;
          s.a.proc = 'app: đã chết (SIGTERM)';
          s.a.procTone = 'danger';
          s.a.pool = 'DB pool: đứt đột ngột';
          s.a.poolTone = 'danger';
          s.a.consumer = 'Kafka: biến mất, chưa commit';
          s.a.consumerTone = 'danger';
          const q = req('r1');
          q.result = 'fail';
          q.why = '502: kết nối bị reset';
          s.kube = ['pod-a: Terminating', `SIGTERM lúc t=${tSig}s`, 'container exited'];
          pk('ka', 'SIGTERM', 'danger', 'sig');
          s.hl = ['kube', 'poda'];
        },
      );
      return;
    }
    r.step(
      {
        title: `t = ${tSig}s: SIGTERM → handler: readiness → 503`,
        note: (
          <>
            <p>
              Handler chạy. Việc đầu tiên: bật cờ <code>shuttingDown</code>, nên <code>/readyz</code> trả <b>503</b>. Với Kubernetes, pod đã bị gỡ khỏi
              endpoint vì đang Terminating, nên bước này chủ yếu là lớp bảo vệ thêm: LB ngoài cluster (ALB, HAProxy) dùng health check sẽ ngừng gửi
              request sau vài lần check thất bại.
            </p>
            <p>
              Readiness khác liveness: readiness fail = "đừng gửi traffic cho tôi"; liveness fail = "tôi hỏng, hãy restart tôi". Đừng làm{' '}
              <code>/livez</code> fail khi đang shutdown.
            </p>
          </>
        ),
        code: sv('sigterm', 'flag', 'readyz'),
        log: [log.os(`kubelet → pod-a: SIGTERM (t=${tSig}s)`), log.app('SIGTERM: bắt đầu shutdown · /readyz → 503')],
      },
      () => {
        s.t = tSig;
        mark(tSig, 'SIGTERM', 'kernel');
        s.a.ready = false;
        s.a.proc = 'app: đang shutdown';
        s.a.procTone = 'kernel';
        s.kube = ['pod-a: Terminating', `SIGTERM lúc t=${tSig}s`, `còn ${GRACE - tSig}s tới SIGKILL`];
        pk('ka', 'SIGTERM', 'kernel', 'sig');
        s.hl = ['kube', 'poda'];
      },
    );
    r.step(
      {
        title: 'Đóng listener: ngừng nhận kết nối mới, request đang chạy vẫn tiếp tục',
        note: (
          <>
            <p>
              Server đóng socket đang <code>listen</code> (<code>srv.Shutdown</code> ở Go, <code>server.close()</code> ở Node, <code>server.shutdown=graceful</code>{' '}
              ở Spring, Kestrel khi host dừng, <code>with_graceful_shutdown</code> ở axum): kết nối mới bị từ chối, nhưng kết nối đang xử lý request vẫn
              chạy bình thường. Lời gọi "chờ" chỉ xong khi kết nối cuối cùng kết thúc.
            </p>
            <p>
              Bẫy: kết nối <b>keep-alive</b> đang rảnh cũng giữ server "mở" mãi. Phải đóng chúng (Go/Spring/ASP.NET/axum tự làm; Node cần{' '}
              <code>server.closeIdleConnections()</code>); kết nối đang bận sẽ được trả kèm <code>Connection: close</code> sau response cuối.
            </p>
            <p>
              Chốt chặn 20 giây (timer gọi exit(1), hoặc shutdown timeout của framework): nếu có gì treo, tự thoát trước khi kubelet SIGKILL ở giây thứ 30.
            </p>
          </>
        ),
        code: sv('close', 'idle', 'force'),
        log: [log.app('listener đã đóng · 3 keep-alive rảnh đã đóng'), log.os(`in-flight: 1 (${R1.label})`)],
      },
      () => {
        s.t = tSig + 0.01;
        s.a.listening = false;
        s.pkt = null;
        s.hl = ['poda'];
      },
    );
  };

  const r2Arrives = () => {
    const accepting = prestop;
    r.step(
      {
        title: accepting ? 't = 1.5s: request mới vẫn tới pod-a, và được phục vụ' : 't = 1.5s: request mới vẫn tới pod-a → 502',
        note: accepting ? (
          <p>
            Ingress chưa cập nhật nên gửi <code>GET /products</code> tới pod-a. Nhờ preStop, app <b>chưa nhận SIGTERM</b>, vẫn mở cổng 3000 và phục vụ
            bình thường: 200. preStop sleep không làm gì "thông minh" cả: nó chỉ mua thời gian cho các LB kịp gỡ pod.
          </p>
        ) : (
          <>
            <p>
              Ingress chưa cập nhật nên gửi <code>GET /products</code> tới pod-a. Nhưng pod-a đã nhận SIGTERM từ t = 0:{' '}
              {handler ? 'handler đã đóng listener, cổng 3000 không còn listen' : 'tiến trình đã chết'}. Kết nối bị từ chối (
              <code>ECONNREFUSED</code>) và client nhận <b>502</b>.
            </p>
            <p>
              {handler
                ? 'Handler viết đúng vẫn không cứu được trường hợp này: lỗi nằm ở thứ tự (SIGTERM tới trước khi LB ngừng gửi). Bật preStop trong Inputs.'
                : 'Bật cả handler và preStop trong Inputs để xem cách sửa.'}
            </p>
          </>
        ),
        code: accepting ? dy('preStop', 'exec: { command: ["sleep"') : handler ? sv('close') : undefined,
        log: accepting
          ? [log.net('GET /products → ingress (chưa cập nhật) → pod-a'), log.ok('pod-a: 200 (0.5s)')]
          : [log.net('GET /products → ingress (chưa cập nhật) → pod-a'), log.warn('connect ECONNREFUSED 10.1.0.5:3000 → 502')],
      },
      () => {
        s.t = 1.5;
        s.reqs.push({
          id: 'r2',
          label: 'GET /products',
          start: 1.5,
          end: 2,
          pod: 'a',
          result: accepting ? 'ok' : 'fail',
          why: accepting ? '200 (pod-a vẫn mở)' : '502: ECONNREFUSED',
        });
        pk('la', 'r2', accepting ? 'ok' : 'danger', 'r2');
        s.hl = ['client', 'lb', 'poda'];
      },
    );
  };

  const lbRemoved = () => {
    r.step(
      {
        title: 't = 2s: LB đã gỡ pod-a; request mới sang pod-b',
        note: (
          <p>
            Ingress và kube-proxy đã cập nhật: pod-a biến khỏi danh sách upstream. <code>GET /cart</code> tới lúc t = 3s đi thẳng sang pod-b: 200. Từ
            giờ không còn request mới nào tới pod-a; việc duy nhất còn lại là xử lý êm phần đang dở.
          </p>
        ),
        log: [log.os('ingress: upstream api = [pod-b]'), log.ok('GET /cart → pod-b → 200')],
      },
      () => {
        s.t = 3;
        s.lbA = 'out';
        mark(2, 'LB gỡ pod-a', 'net');
        s.reqs.push({ id: 'r3', label: 'GET /cart', start: 3, end: 3.2, pod: 'b', result: 'ok', why: '200 (pod-b)' });
        pk('lb', 'r3', 'ok', 'r3');
        s.b.line = 'đang phục vụ r3';
        s.hl = ['lb', 'podb', 'client'];
      },
    );
  };

  if (prestop) {
    r.step(
      {
        title: 'Đường 2: kubelet chạy preStop: sleep 5',
        note: (
          <>
            <p>
              Trước khi gửi SIGTERM, kubelet chạy hook <code>preStop</code>: ở đây chỉ là <code>sleep 5</code>. Trong 5 giây này app <b>không biết gì</b>{' '}
              về việc sắp bị tắt, vẫn nhận và xử lý request như thường.
            </p>
            <p>
              Mục đích: chờ đường 1 (gỡ endpoint) chạy xong trước. 5 giây đủ cho phần lớn cluster; cluster lớn hoặc có cloud LB phía trước có khi cần
              10–15 giây. Image phải có lệnh <code>sleep</code> (distroless thì không; K8s 1.30+ có <code>preStop.sleep</code> dựng sẵn).
            </p>
          </>
        ),
        code: dy('preStop', 'exec: { command: ["sleep"'),
        log: log.os('kubelet: exec preStop "sleep 5"'),
      },
      () => {
        s.t = 0.5;
        s.kube = ['pod-a: Terminating', 'preStop: sleep 5…', `hạn SIGKILL: t = ${GRACE}s`];
        s.hl = ['kube'];
      },
    );
    r2Arrives();
    lbRemoved();
    sigtermSteps();
  } else {
    sigtermSteps();
    r2Arrives();
    lbRemoved();
  }

  /* ---------- 3. Kết thúc ---------- */
  if (!handler) {
    r.step(
      {
        title: 'Phía sau: DB thấy kết nối đứt ngang',
        note: (
          <p>
            10 kết nối trong pool không được đóng tử tế. PostgreSQL ghi log <code>could not receive data from client: Connection reset by peer</code>; nếu
            đang giữa transaction, transaction bị rollback. Với PgBouncer hoặc DB giới hạn kết nối, các kết nối "ma" có thể chiếm chỗ tới khi TCP keepalive
            phát hiện.
          </p>
        ),
        log: log.warn('postgres: connection reset by peer ×10 · 1 transaction rollback'),
      },
      () => {
        s.t = tSig + 0.2;
        s.pkt = null;
        s.hl = ['poda'];
      },
    );
    r.step(
      {
        title: 'Phía sau: Kafka chờ consumer "ma", rồi xử lý lại message',
        note: (
          <p>
            Consumer không được đóng (<code>Close</code>/<code>disconnect</code>) nên không rời group và không commit offset cuối. Broker phải chờ hết{' '}
            <code>session.timeout.ms</code> (mặc định 45s) mới rebalance: các partition của pod-a <b>đứng yên</b> trong lúc đó. Sau rebalance, consumer
            mới đọc lại từ offset đã commit cũ: một số message bị <b>xử lý hai lần</b> (cần idempotent, xem{' '}
            <a href="#/lesson/idempotency-key">Idempotency key</a>).
          </p>
        ),
        log: [log.warn('kafka: partitions 0,1 kẹt tới session timeout (45s)'), log.warn('rebalance → đọc lại từ offset 1840 (đã xử lý tới 1852)')],
      },
      () => {
        s.t = tSig + 0.3;
      },
    );
    r.step(
      {
        title: 'Còn tệ hơn: "npm start" nuốt SIGTERM',
        note: (
          <>
            <p>
              Nhiều Dockerfile viết <code>CMD npm start</code> hoặc <code>CMD node server.js</code> (dạng shell). Khi đó PID 1 là <code>npm</code> hoặc{' '}
              <code>sh</code>, không chuyển SIGTERM cho node. App không nhận được tín hiệu, cứ chạy tiếp, tới giây 30 thì bị <b>SIGKILL</b> (exit 137).
              Deploy chậm 30 giây mỗi pod, và vẫn rớt request.
            </p>
            <p>
              Sửa: dạng exec <code>CMD ["node", "server.js"]</code>, hoặc dùng <code>tini</code> / <code>dumb-init</code> làm PID 1. Ngôn ngữ nào cũng
              vậy: <code>CMD ./api</code> hay <code>CMD java -jar app.jar</code> dạng shell cũng để <code>sh</code> làm PID 1.
            </p>
          </>
        ),
        code: dy('command: ["node"'),
        log: log.warn('exit code 137 = 128 + 9 (SIGKILL)'),
      },
      () => {
        s.a.phase = 'Gone';
        s.kube = ['pod-a: đã xoá', `exit lúc t=${tSig}s`, 'request rớt: xem bảng'];
        s.hl = ['kube'];
      },
    );
  } else if (!long) {
    r.step(
      {
        title: 't = 7s: request cuối xong → 200',
        note: (
          <p>
            <code>POST /orders</code> chạy xong, response 200 tới người dùng, kết nối đóng. Không còn kết nối nào: lời gọi chờ server đóng trả về,
            handler đi tiếp. Người dùng không hề biết pod vừa xử lý đơn của họ đang trong quá trình tắt.
          </p>
        ),
        code: sv('wait'),
        log: [log.ok('POST /orders → 200 (8s)'), log.app('server closed: 0 connection')],
      },
      () => {
        s.t = 7;
        const q = req('r1');
        q.result = 'ok';
        q.why = '200 (làm xong rồi mới tắt)';
        pk('la', 'r1 200', 'ok', 'r1done');
        s.hl = ['poda', 'client'];
      },
    );
    r.step(
      {
        title: 'Đóng Kafka consumer: commit offset, rời group',
        note: (
          <p>
            Đóng consumer (<code>reader.Close()</code>, <code>consumer.disconnect()</code>, <code>registry.stop()</code>, <code>consumer.Close()</code>…)
            xử lý xong batch đang dở, <b>commit offset</b>, rồi gửi <code>LeaveGroup</code>. Broker rebalance{' '}
            <b>ngay</b>, partition chuyển sang consumer ở pod-b trong vài trăm mili giây, không message nào bị xử lý lại.
          </p>
        ),
        code: sv('consumer'),
        log: [log.net('kafka: commit offset 1852 · LeaveGroup'), log.ok('rebalance: partitions 0,1 → pod-b')],
      },
      () => {
        s.t = 7.1;
        s.a.consumer = 'Kafka: đã commit, rời group';
        s.a.consumerTone = 'ok';
        s.pkt = null;
        s.hl = ['poda'];
      },
    );
    r.step(
      {
        title: 'Đóng pool DB',
        note: (
          <p>
            Đóng pool (<code>pool.Close()</code>, <code>pool.end()</code>, <code>DisposeAsync()</code>…) chờ các kết nối đang mượn được trả, rồi gửi lệnh Terminate tới PostgreSQL cho từng kết nối. DB giải phóng slot ngay,
            không có log lỗi, không có kết nối "ma". Đóng theo thứ tự ngược với lúc mở: nguồn vào (HTTP, consumer) trước, phụ thuộc (DB, Redis) sau.
          </p>
        ),
        code: sv('pool'),
        log: log.ok('pg pool: 10 kết nối đóng sạch'),
      },
      () => {
        s.t = 7.2;
        s.a.pool = 'DB pool: đã đóng sạch';
        s.a.poolTone = 'ok';
      },
    );
    r.step(
      {
        title: 'exit(0) ở t ≈ 7s, sớm hơn hạn 30s',
        note: (
          <p>
            Handler log "shutdown xong" và thoát với mã 0. Kubelet thấy container dừng, xoá pod. Tổng thời gian ~7 giây, còn dư 23 giây so với hạn
            SIGKILL. Không request nào lỗi trong cả quá trình deploy.
          </p>
        ),
        code: sv('exit0'),
        log: [log.app('shutdown xong'), log.ok('pod-a: exit 0 · deleted (t=7.3s)')],
      },
      () => {
        s.t = 7.3;
        mark(7.3, 'exit(0)', 'ok');
        s.a.proc = 'app: exit 0';
        s.a.procTone = 'ok';
        s.a.phase = 'Gone';
        s.kube = ['pod-a: đã xoá', 'exit 0 lúc t=7.3s', 'không cần SIGKILL'];
        s.hl = ['kube', 'poda'];
      },
    );
  } else {
    r.step(
      {
        title: `t = 15s: export vẫn chạy, thời gian cạn dần`,
        note: (
          <p>
            Handler đang chờ server đóng, nhưng export cần tới t = 44s. Grace chỉ tới t = 30s, và chốt chặn của chính app sẽ bắn lúc t ={' '}
            {tSig + FORCE}s. Không có cách nào để request này kết thúc êm trong pod đang tắt.
          </p>
        ),
        code: sv('wait'),
        log: log.warn(`export: 35% · còn ${GRACE - 15}s tới SIGKILL`),
      },
      () => {
        s.t = 15;
        s.kube = ['pod-a: Terminating', `SIGTERM lúc t=${tSig}s`, `còn ${GRACE - 15}s tới SIGKILL`];
        s.pkt = null;
        s.hl = ['poda', 'kube'];
      },
    );
    r.step(
      {
        title: `t = ${tSig + FORCE}s: chốt chặn bắn: dọn dẹp rồi exit(1), export bị cắt`,
        note: (
          <>
            <p>
              Hết {FORCE} giây, chốt chặn trong handler gọi <code>exit(1)</code> (hoặc shutdown timeout của framework hết hạn). (Trong code thật, nên để chốt chặn đóng consumer và pool trước
              khi thoát, như mô phỏng ở đây.) Export bị cắt: client nhận <b>502</b>, phải làm lại từ đầu.
            </p>
            <p>
              Nếu không có chốt chặn, kubelet gửi <b>SIGKILL</b> ở t = 30s: tiến trình chết ngay, không đóng được gì, exit code <b>137</b>.
            </p>
          </>
        ),
        code: sv('force'),
        log: [log.warn(`force exit sau ${FORCE}s · export → 502`), log.app('consumer close · pool close · exit(1)')],
      },
      () => {
        s.t = tSig + FORCE;
        mark(tSig + FORCE, 'exit(1)', 'kernel');
        const q = req('r1');
        q.result = 'fail';
        q.why = '502: bị cắt khi tắt pod';
        s.a.proc = 'app: exit 1 (chốt chặn)';
        s.a.procTone = 'kernel';
        s.a.pool = 'DB pool: đã đóng';
        s.a.poolTone = 'ok';
        s.a.consumer = 'Kafka: đã rời group';
        s.a.consumerTone = 'ok';
        s.a.phase = 'Gone';
        s.kube = ['pod-a: đã xoá', `exit 1 lúc t=${tSig + FORCE}s`, 'trước hạn SIGKILL'];
        pk('la', 'r1 502', 'danger', 'r1cut');
        s.hl = ['poda', 'client'];
      },
    );
    r.step(
      {
        title: 'Request dài hơn grace period: xử lý thế nào?',
        note: (
          <ul>
            <li>
              <b>Tăng grace</b> (<code>terminationGracePeriodSeconds: 120</code>) nếu request dài là hợp lý và hiếm. Deploy chậm hơn tương ứng.
            </li>
            <li>
              <b>Đưa việc dài ra khỏi request</b>: API nhận yêu cầu, đẩy job vào queue, trả <code>202 Accepted</code> + link theo dõi; worker xử lý và
              có thể làm lại an toàn (xem <a href="#/lesson/message-queue">Message queue</a>).
            </li>
            <li>
              <b>Thiết kế để làm lại được</b>: client retry với <a href="#/lesson/idempotency-key">idempotency key</a>, upload/download hỗ trợ resume.
            </li>
            <li>WebSocket/stream dài: báo client tự kết nối lại (gửi thông điệp "đi chỗ khác") trước khi đóng.</li>
          </ul>
        ),
        log: log.os('fix: grace dài hơn · job queue + 202 · retry idempotent'),
      },
      () => {
        s.pkt = null;
        s.hl = [];
      },
    );
  }

  const ok = s.reqs.filter((x) => x.result === 'ok').length;
  const bad = s.reqs.filter((x) => x.result === 'fail').length;
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Kết quả lần deploy này: <b>{ok}</b> request thành công, <b>{bad}</b> request lỗi. Graceful shutdown đúng gồm: <b>preStop</b> chờ LB gỡ
            endpoint → <b>SIGTERM</b> → readiness 503 → ngừng nhận kết nối mới → làm nốt request đang chạy → đóng consumer, pool → <b>thoát trước hạn
            grace</b>.
          </p>
          <p>
            Thử Inputs: tắt <b>handler</b> (502 do cắt ngang), tắt <b>preStop</b> (502 do LB chậm, kể cả khi handler đúng), chọn <b>request dài hơn
            grace</b> (giới hạn của mọi handler).
          </p>
        </>
      ),
      log: bad ? log.warn(`deploy: ${ok} ok · ${bad} lỗi`) : log.ok(`deploy: ${ok} ok · 0 lỗi`),
    },
    () => {
      s.pkt = null;
      s.hl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const T0 = -3;
const T1 = 32;
const X0 = 50;
const X1 = 920;
const tx = (t: number) => X0 + ((t - T0) / (T1 - T0)) * (X1 - X0);

const CL = { x: 20, y: 120, w: 150, h: 130 };
const LBB = { x: 200, y: 120, w: 200, h: 150 };
const PA = { x: 430, y: 118, w: 290, h: 282 };
const KB = { x: 750, y: 118, w: 190, h: 150 };
const PB = { x: 20, y: 280, w: 170, h: 118 };

const HOPS: Record<Hop, [[number, number], [number, number]]> = {
  cl: [
    [CL.x + CL.w, 180],
    [LBB.x, 180],
  ],
  la: [
    [LBB.x + LBB.w, 190],
    [PA.x, 190],
  ],
  lb: [
    [LBB.x + 40, LBB.y + LBB.h],
    [PB.x + PB.w, PB.y + 50],
  ],
  ka: [
    [KB.x, 190],
    [PA.x + PA.w, 190],
  ],
};

const RES_TONE: Record<Req['result'], Tone> = { run: 'app', ok: 'ok', fail: 'danger' };

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const p = s.pkt;
  const pp: [number, number] = p
    ? [(HOPS[p.hop][0][0] + HOPS[p.hop][1][0]) / 2, (HOPS[p.hop][0][1] + HOPS[p.hop][1][1]) / 2]
    : [0, 0];
  const aReqs = s.reqs.filter((x) => x.pod === 'a');
  const gone = s.a.phase === 'Gone';
  const lbTone: Tone = s.lbA === 'in' ? 'ok' : s.lbA === 'removing' ? 'kernel' : 'muted';
  const lbText = s.lbA === 'in' ? 'nhận traffic' : s.lbA === 'removing' ? 'đang gỡ…' : 'đã gỡ';
  const ok = s.reqs.filter((x) => x.result === 'ok').length;
  const bad = s.reqs.filter((x) => x.result === 'fail').length;
  return (
    <Stage label="Graceful shutdown trên Kubernetes">
      <Label x={20} y={28} size={16} weight={700}>
        Graceful shutdown · t = {s.t < 0 ? s.t : s.t.toFixed(1)}s
      </Label>

      {/* Dòng thời gian */}
      <line x1={X0} y1={82} x2={X1} y2={82} style={{ stroke: 'var(--line-2)', strokeWidth: 2 }} />
      {[0, 5, 10, 15, 20, 25, 30].map((t) => (
        <g key={t}>
          <line x1={tx(t)} y1={78} x2={tx(t)} y2={86} style={{ stroke: 'var(--line-2)' }} />
          <text x={tx(t)} y={112} textAnchor="middle" className="label mono" fontSize={10} style={{ fill: 'var(--muted)' }}>
            {t}s
          </text>
        </g>
      ))}
      <rect x={tx(GRACE) - 1} y={62} width={3} height={40} className="tone-danger" style={{ fill: 'var(--tone)', opacity: 0.8 }} />
      <Label x={tx(GRACE) + 6} y={70} size={11.5} tone="danger">
        SIGKILL
      </Label>
      {s.marks.map((m, i) => (
        <g key={i}>
          <circle cx={tx(m.t)} cy={82} r={5} className={`tone-${m.tone}`} style={{ fill: 'var(--tone)' }} />
          <Label x={tx(m.t)} y={i % 2 === 0 ? 70 : 100} size={11.5} anchor="middle" tone={m.tone}>
            {m.text}
          </Label>
        </g>
      ))}
      <line x1={tx(s.t)} y1={60} x2={tx(s.t)} y2={104} className="tone-app" style={{ stroke: 'var(--tone)', strokeWidth: 2, transition: 'all .5s' }} />

      {/* dây */}
      {(Object.keys(HOPS) as Hop[]).map((h) => (
        <Wire
          key={h}
          from={HOPS[h][0]}
          to={HOPS[h][1]}
          tone={h === 'ka' ? 'kernel' : h === 'la' && s.lbA === 'out' ? 'muted' : 'net'}
          dashed={p?.hop !== h}
          active={p?.hop === h}
          arrow="end"
        />
      ))}

      <Box x={CL.x} y={CL.y} w={CL.w} h={CL.h} title="Client" sub="người dùng thật" tone="app" active={s.hl.includes('client')}>
        <text x={12} y={70} className="label tone-ok tone-text" fontSize={14}>
          200 OK: {ok}
        </text>
        <text x={12} y={96} className={`label tone-${bad ? 'danger' : 'muted'} tone-text`} fontSize={14}>
          lỗi 502: {bad}
        </text>
      </Box>

      <Box x={LBB.x} y={LBB.y} w={LBB.w} h={LBB.h} title="Ingress / Service" sub="danh sách endpoint" tone="net" active={s.hl.includes('lb')}>
        <text x={12} y={70} className="label mono" fontSize={11}>
          pod-a
        </text>
        <Pill x={64} y={57} text={lbText} tone={lbTone} solid={s.lbA !== 'out'} />
        <text x={12} y={102} className="label mono" fontSize={11}>
          pod-b
        </text>
        <Pill x={64} y={89} text={s.b.ready ? 'nhận traffic' : 'chưa Ready'} tone={s.b.ready ? 'ok' : 'muted'} solid={s.b.ready} />
        <text x={12} y={136} className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
          kube-proxy · nginx upstream
        </text>
      </Box>

      <Box x={PB.x} y={PB.y} w={PB.w} h={PB.h} title="pod-b (v2)" sub={s.b.ready ? 'Ready ✓' : 'đang khởi động'} tone={s.b.ready ? 'ok' : 'muted'} active={s.hl.includes('podb')}>
        <text x={12} y={72} className="label" fontSize={13}>
          {s.b.line}
        </text>
      </Box>

      <Box
        x={PA.x}
        y={PA.y}
        w={PA.w}
        h={PA.h}
        title="pod-a (v1)"
        sub={`phase: ${s.a.phase}`}
        tone={s.a.phase === 'Running' ? 'app' : gone ? 'muted' : 'kernel'}
        active={s.hl.includes('poda')}
        dim={gone}
      >
        <Pill x={12} y={50} text={s.a.ready ? 'readiness 200' : 'readiness 503'} tone={s.a.ready ? 'ok' : 'danger'} solid />
        <Pill x={140} y={50} text={s.a.listening ? 'listen :3000 mở' : ':3000 đã đóng'} tone={s.a.listening ? 'ok' : 'danger'} />
        <text x={12} y={96} className="label" fontSize={13.5}>
          Request đang xử lý:
        </text>
        {aReqs.length === 0 && (
          <text x={12} y={120} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
            (không có)
          </text>
        )}
        {aReqs.map((q, i) => {
          const y = 106 + i * 30;
          const frac = Math.max(0, Math.min(1, (Math.min(s.t, q.end) - q.start) / (q.end - q.start)));
          const tone = RES_TONE[q.result];
          return (
            <g key={q.id}>
              <rect x={12} y={y} width={266} height={22} rx={5} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
              <rect
                x={12}
                y={y}
                width={266 * frac}
                height={22}
                rx={5}
                className={`tone-${tone}`}
                style={{ fill: 'var(--tone)', opacity: 0.3, transition: 'width .5s' }}
              />
              <text x={20} y={y + 15} className="label mono" fontSize={11}>
                {q.id} {q.label}
              </text>
              <text x={272} y={y + 15} className={`label mono tone-${tone} tone-text`} fontSize={11} textAnchor="end" fontWeight={700}>
                {q.result === 'run' ? `${Math.round(frac * 100)}%` : q.result === 'ok' ? '200' : '502'}
              </text>
            </g>
          );
        })}
        <text x={12} y={204} className={`label tone-${s.a.poolTone} tone-text`} fontSize={13}>
          {s.a.pool}
        </text>
        <text x={12} y={226} className={`label tone-${s.a.consumerTone} tone-text`} fontSize={13}>
          {s.a.consumer}
        </text>
        <Pill x={12} y={244} text={s.a.proc} tone={s.a.procTone} solid />
      </Box>

      <Box x={KB.x} y={KB.y} w={KB.w} h={KB.h} title="kubelet" sub="trên node của pod-a" tone="kernel" active={s.hl.includes('kube')}>
        {s.kube.map((l, i) => (
          <text key={i} x={12} y={66 + i * 22} className="label" fontSize={13}>
            {l}
          </text>
        ))}
      </Box>

      <Html x={20} y={412} w={700} h={124}>
        <MiniTable
          tone="app"
          head={['request', 'tới lúc', 'pod', 'kết quả']}
          rows={s.reqs.map((q) => [
            `${q.id} ${q.label}`,
            `t=${q.start}s`,
            q.pod === 'a' ? 'pod-a' : 'pod-b',
            <span style={{ color: `var(--c-${RES_TONE[q.result]})`, fontWeight: 700 }}>{q.why}</span>,
          ])}
          empty="(chưa có request)"
        />
      </Html>

      <Box x={750} y={290} w={190} h={110} title="Hạn grace" sub="terminationGracePeriod" tone="danger" dashed>
        <text x={12} y={74} className="label mono" fontSize={13} fontWeight={700}>
          {gone ? 'pod đã thoát' : `còn ${Math.max(0, GRACE - Math.max(0, s.t)).toFixed(0)}s`}
        </text>
        <text x={12} y={96} className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
          tính từ lúc xoá pod
        </text>
      </Box>

      {p && <Packet key={p.key} x={pp[0]} y={pp[1]} layers={[{ text: p.text, tone: p.tone }]} />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao deploy lại làm rớt request?</h2>
      <p>
        Mỗi lần deploy, rolling update hay autoscale xuống, Kubernetes <b>giết</b> pod cũ. Nếu ứng dụng chết ngay khi nhận tín hiệu, mọi request đang xử
        lý bị cắt, và các request do LB chưa kịp cập nhật gửi tới cũng rơi vào khoảng trống. Kết quả là vài chục lỗi 502 sau mỗi lần deploy. Với hệ
        thống deploy 20 lần mỗi ngày, đó là lỗi "nền" mà nhiều team tưởng là bình thường.
      </p>

      <h2>Trình tự khi một pod bị xoá</h2>
      <ol>
        <li>Pod chuyển sang Terminating. Đồng hồ grace (mặc định 30s) bắt đầu.</li>
        <li>
          <b>Song song</b>: (a) endpoint bị gỡ, kube-proxy/Ingress/cloud LB cập nhật dần; (b) kubelet chạy <code>preStop</code>, xong thì gửi{' '}
          <b>SIGTERM</b> cho PID 1.
        </li>
        <li>Ứng dụng tự dọn dẹp và thoát. Hết grace mà chưa thoát: SIGKILL (exit 137).</li>
      </ol>
      <p>
        Vì (a) và (b) không chờ nhau, ứng dụng phải giả định rằng <b>sau SIGTERM vẫn có thể có request mới tới</b>. preStop delay cho LB thêm thời gian cập nhật, nhưng thời gian cố định không chứng minh mọi LB đã drain xong. Đo độ trễ cập nhật và kiểm thử khi deploy dưới tải; cả delay và drain đều nằm trong grace period.
      </p>

      <h2>Checklist cho handler</h2>
      <table>
        <thead>
          <tr>
            <th>Bước</th>
            <th>Ví dụ (Node.js)</th>
            <th>Lý do</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Readiness → fail</td>
            <td>
              cờ <code>shuttingDown</code>, <code>/readyz</code> trả 503
            </td>
            <td>LB ngoài cluster ngừng gửi request</td>
          </tr>
          <tr>
            <td>Ngừng nhận kết nối mới</td>
            <td>
              <code>server.close()</code> + <code>closeIdleConnections()</code>
            </td>
            <td>Không nhận việc mới khi sắp đi</td>
          </tr>
          <tr>
            <td>Làm nốt việc đang dở</td>
            <td>chờ callback của <code>server.close</code></td>
            <td>Không cắt ngang request</td>
          </tr>
          <tr>
            <td>Đóng consumer</td>
            <td>
              <code>consumer.disconnect()</code>, <code>channel.close()</code>
            </td>
            <td>Commit offset/ack, rebalance nhanh</td>
          </tr>
          <tr>
            <td>Đóng tài nguyên</td>
            <td>
              <code>pool.end()</code>, <code>redis.quit()</code>
            </td>
            <td>DB không thấy kết nối đứt ngang</td>
          </tr>
          <tr>
            <td>Chốt chặn</td>
            <td>
              <code>setTimeout(exit, …).unref()</code>
            </td>
            <td>Thoát trước SIGKILL dù có gì treo</td>
          </tr>
        </tbody>
      </table>
      <p>
        Ngôn ngữ khác cùng ý tưởng: Go dùng <code>signal.NotifyContext</code> + <code>http.Server.Shutdown(ctx)</code>; Spring Boot có{' '}
        <code>server.shutdown=graceful</code>; ASP.NET Core có <code>IHostApplicationLifetime.ApplicationStopping</code> +{' '}
        <code>HostOptions.ShutdownTimeout</code>; axum có <code>with_graceful_shutdown</code>; Gunicorn/Uvicorn xử lý SIGTERM sẵn với{' '}
        <code>--graceful-timeout</code>.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <code>CMD npm start</code> hoặc dạng shell: PID 1 là npm/sh, không chuyển SIGTERM cho node. Dùng dạng exec <code>["node", "server.js"]</code>{' '}
          hoặc <code>tini</code>.
        </li>
        <li>Có handler vẫn có thể lỗi lúc LB chưa cập nhật. Cần thời gian drain phù hợp với hạ tầng; preStop delay là một cách hỗ trợ.</li>
        <li>Không xử lý kết nối sống lâu: WebSocket và stream cần drain riêng. Node.js từ 19 đã đóng keep-alive rảnh trong server.close(); closeIdleConnections chủ yếu để tương thích bản cũ.</li>
        <li>
          Dùng liveness để báo "không nhận việc mới": sai ý nghĩa probe. Readiness điều khiển traffic; liveness phát hiện tiến trình không thể phục hồi. Pod đã được yêu cầu xoá đi theo quy trình termination, không được cứu bằng restart.
        </li>
        <li>preStop + thời gian xử lý dài hơn grace: tổng phải nhỏ hơn terminationGracePeriodSeconds.</li>
        <li>
          Gọi <code>process.exit()</code> ngay trong handler mà không chờ gì: tương đương không có handler.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Bắn tải liên tục trong lúc deploy, đếm lỗi
hey -z 60s -c 20 https://api.shop.vn/products &   # hoặc k6, vegeta
kubectl rollout restart deploy/api
# Xem thứ tự sự kiện và exit code
kubectl get pods -w
kubectl get events --sort-by=.lastTimestamp | grep api-
kubectl describe pod <pod> | grep -A3 "Last State"   # 137 = SIGKILL, 143 = SIGTERM không xử lý
# Thử ở local: gửi SIGTERM cho container
docker kill --signal=SIGTERM <container>`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/k8s-deployment">Deployment &amp; rolling update</a>, <a href="#/lesson/k8s-ingress-hpa">Ingress, probe &amp; HPA</a>,{' '}
        <a href="#/lesson/stateless-scaling">Scale ngang</a> (pod tắt được bất cứ lúc nào), <a href="#/lesson/load-balancing">Load balancing</a> (health
        check), <a href="#/lesson/tcp-teardown">TCP teardown</a> (đóng kết nối thế nào), <a href="#/lesson/connection-pool">Connection pool</a>,{' '}
        <a href="#/lesson/kafka">Kafka</a> (consumer group, rebalance).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'graceful-shutdown',
  section: 'scale',
  order: 727,
  level: 'Middle',
  title: 'Graceful shutdown & zero-downtime deploy',
  short: 'Graceful shutdown',
  summary: 'Nhận SIGTERM, ngừng nhận request mới, làm nốt request đang chạy, đóng kết nối rồi mới thoát.',
  code: [
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Handler SIGTERM: readiness, đóng listener, dọn tài nguyên' },
    { name: 'deployment.yaml', lang: 'text', source: DEPLOY_YAML, caption: 'Grace period, readiness probe, preStop' },
    { name: 'terminal.sh', lang: 'shell', source: TERM_SH, caption: 'Quan sát bằng kubectl' },
  ],
  inputs: [
    { key: 'handler', label: 'Có SIGTERM handler', type: 'toggle', hint: 'Tắt: node chết ngay khi nhận SIGTERM' },
    { key: 'prestop', label: 'preStop: sleep 5', type: 'toggle', hint: 'Chờ LB gỡ endpoint trước khi SIGTERM' },
    {
      key: 'dur',
      label: 'Request đang chạy',
      type: 'select',
      options: [
        { value: 'short', label: 'POST /orders 8s (ngắn hơn grace 30s)' },
        { value: 'long', label: 'GET /export.csv 45s (dài hơn grace)' },
      ],
    },
  ],
  defaults: { handler: true, prestop: true, dur: 'short' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Ứng dụng · request đang chạy' },
    { tone: 'net', label: 'Ingress / endpoint' },
    { tone: 'kernel', label: 'kubelet · tín hiệu · đang shutdown' },
    { tone: 'ok', label: 'Thành công · đóng sạch' },
    { tone: 'danger', label: '502 · SIGKILL · đứt đột ngột' },
  ],
};

export default lesson;
