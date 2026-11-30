import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface Tick {
  arr: number;
  demand: number;
  ok: number;
  fail: number;
  depth: number;
  workers: number;
  age: number;
}

interface S {
  t: number;
  series: Tick[];
  api: { status: string; tone: Tone };
  queueOn: boolean;
  pkts: { key: string; at: 'c-api' | 'api-q' | 'q-w' | 'api-c'; text: string; tone: Tone }[];
  hl: string[];
}

function ln(src: string, needle: string, from = 0) {
  return src.split('\n').findIndex((l, k) => k >= from && l.includes(needle)) + 1;
}
const ref =
  (file: string, src: string) =>
  (...parts: string[]) =>
    `${file}:${parts
      .map((p) => {
        const [a, b] = p.split('..');
        return b ? `${ln(src, a)}-${ln(src, b, ln(src, a) - 1)}` : String(ln(src, a));
      })
      .join(',')}`;

const API: CodeFile['variants'] = {
  go: {
    file: 'api.go',
    source: `// api.go (net/http + amqp091-go)
// Cách cũ: làm việc nặng ngay trong request
http.HandleFunc("POST /reports-sync", func(w http.ResponseWriter, r *http.Request) { «sync»
	pdf, _ := renderReport(r.Context(), r.Body) // 2–3 s CPU mỗi báo cáo «sync,render»
	w.Write(pdf)                                // client hết kiên nhẫn sau 30 s «sync»
})

// Cách mới: nhận việc, xếp hàng, trả lời ngay
http.HandleFunc("POST /reports", func(w http.ResponseWriter, r *http.Request) { «route»
	q, _ := ch.QueueDeclarePassive("reports", true, false, false, false, nil)
	if q.Messages > maxDepth { // backpressure: từ chối sớm «backpressure»
		w.Header().Set("Retry-After", "30") «backpressure»
		http.Error(w, "busy", http.StatusServiceUnavailable) «backpressure»
		return «backpressure»
	}
	job, _ := jobs.Create(r.Context(), "queued", r.Body) «enqueue»
	ch.PublishWithContext(r.Context(), "", "reports", false, false, amqp.Publishing{Body: []byte(job.ID)}) «enqueue»
	w.Header().Set("Location", "/jobs/"+job.ID) «enqueue»
	w.WriteHeader(http.StatusAccepted) // 202 «enqueue»
	json.NewEncoder(w).Encode(map[string]string{"jobId": job.ID}) «enqueue»
})

http.HandleFunc("GET /jobs/{id}", func(w http.ResponseWriter, r *http.Request) { // client hỏi trạng thái «status»
	job, _ := jobs.Get(r.Context(), r.PathValue("id")) «status»
	json.NewEncoder(w).Encode(map[string]string{"status": job.Status, "url": job.ResultURL}) // queued|running|done|expired «status»
})
`,
  },
  node: {
    file: 'api.ts',
    source: `// api.ts (express + amqplib)
// Cách cũ: làm việc nặng ngay trong request
app.post("/reports-sync", async (req, res) => { «sync»
  const pdf = await renderReport(req.body);       // 2–3 s CPU mỗi báo cáo «sync,render»
  res.send(pdf);                                  // client hết kiên nhẫn sau 30 s «sync»
});

// Cách mới: nhận việc, xếp hàng, trả lời ngay
app.post("/reports", async (req, res) => { «route»
  const { messageCount } = await ch.checkQueue("reports");
  if (messageCount > MAX_DEPTH)                   // backpressure: từ chối sớm «backpressure»
    return res.status(503).set("Retry-After", "30").json({ error: "busy" }); «backpressure»
  const job = await jobs.create({ status: "queued", params: req.body }); «enqueue»
  ch.sendToQueue("reports", Buffer.from(job.id), { persistent: true }); «enqueue»
  res.status(202).location("/jobs/" + job.id).json({ jobId: job.id }); «enqueue»
});

app.get("/jobs/:id", async (req, res) => {        // client hỏi trạng thái «status»
  const job = await jobs.get(req.params.id); «status»
  res.json({ status: job.status, url: job.resultUrl }); // queued|running|done|expired «status»
});
`,
  },
  java: {
    file: 'ReportController.java',
    source: `// ReportController.java (Spring Boot + spring-amqp)
@RestController
@RequiredArgsConstructor
class ReportController {
  private final RabbitTemplate rabbit;
  private final AmqpAdmin admin;
  private final JobRepository jobs;
  private final ReportRenderer renderer;

  // Cách cũ: làm việc nặng ngay trong request
  @PostMapping("/reports-sync") «sync»
  byte[] reportSync(@RequestBody ReportParams p) { «sync»
    return renderer.render(p); // 2–3 s CPU; client hết kiên nhẫn sau 30 s «sync,render»
  } «sync»

  // Cách mới: nhận việc, xếp hàng, trả lời ngay
  @PostMapping("/reports") «route»
  ResponseEntity<?> report(@RequestBody ReportParams p) { «route»
    int depth = admin.getQueueInfo("reports").getMessageCount();
    if (depth > MAX_DEPTH) // backpressure: từ chối sớm «backpressure»
      return ResponseEntity.status(503).header("Retry-After", "30").body(Map.of("error", "busy")); «backpressure»
    Job job = jobs.save(Job.queued(p)); «enqueue»
    rabbit.convertAndSend("reports", job.getId()); «enqueue»
    return ResponseEntity.accepted().location(URI.create("/jobs/" + job.getId())).body(Map.of("jobId", job.getId())); «enqueue»
  }

  @GetMapping("/jobs/{id}") // client hỏi trạng thái «status»
  Map<String, String> status(@PathVariable String id) { «status»
    Job job = jobs.findById(id).orElseThrow(); «status»
    return Map.of("status", job.getStatus(), "url", String.valueOf(job.getResultUrl())); // queued|running|done|expired «status»
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs (ASP.NET Core minimal API + RabbitMQ.Client)
// Cách cũ: làm việc nặng ngay trong request
app.MapPost("/reports-sync", async (ReportParams p) => «sync»
    Results.File(await RenderReport(p), "application/pdf")); // 2–3 s CPU; client hết kiên nhẫn sau 30 s «sync,render»

// Cách mới: nhận việc, xếp hàng, trả lời ngay
app.MapPost("/reports", async (ReportParams p, IChannel ch, JobStore jobs, HttpResponse res) => «route»
{
    var depth = await ch.MessageCountAsync("reports");
    if (depth > MaxDepth) // backpressure: từ chối sớm «backpressure»
    { «backpressure»
        res.Headers.RetryAfter = "30"; «backpressure»
        return Results.Json(new { error = "busy" }, statusCode: 503); «backpressure»
    } «backpressure»
    var job = await jobs.CreateAsync("queued", p); «enqueue»
    await ch.BasicPublishAsync("", "reports", Encoding.UTF8.GetBytes(job.Id)); «enqueue»
    return Results.Accepted($"/jobs/{job.Id}", new { jobId = job.Id }); «enqueue»
});

app.MapGet("/jobs/{id}", async (string id, JobStore jobs) => // client hỏi trạng thái «status»
{ «status»
    var job = await jobs.GetAsync(id); «status»
    return Results.Ok(new { status = job.Status, url = job.ResultUrl }); // queued|running|done|expired «status»
}); «status»
`,
  },
  rust: {
    file: 'api.rs',
    source: `// api.rs (axum + lapin)
// Cách cũ: làm việc nặng ngay trong request
async fn report_sync(Json(p): Json<ReportParams>) -> Vec<u8> { «sync»
    render_report(p).await // 2–3 s CPU; client hết kiên nhẫn sau 30 s «sync,render»
} «sync»

// Cách mới: nhận việc, xếp hàng, trả lời ngay
async fn report(State(app): State<App>, Json(p): Json<ReportParams>) -> Response { «route»
    let opts = QueueDeclareOptions { passive: true, ..Default::default() };
    let q = app.ch.queue_declare("reports", opts, FieldTable::default()).await.unwrap();
    if q.message_count() > MAX_DEPTH { // backpressure: từ chối sớm «backpressure»
        return (StatusCode::SERVICE_UNAVAILABLE, [(RETRY_AFTER, "30")], Json(json!({ "error": "busy" }))).into_response(); «backpressure»
    } «backpressure»
    let job = app.jobs.create("queued", &p).await; «enqueue»
    app.ch.basic_publish("", "reports", BasicPublishOptions::default(), job.id.as_bytes(), BasicProperties::default()).await.unwrap(); «enqueue»
    (StatusCode::ACCEPTED, [(LOCATION, format!("/jobs/{}", job.id))], Json(json!({ "jobId": job.id }))).into_response() «enqueue»
}

async fn job_status(State(app): State<App>, Path(id): Path<String>) -> Json<Value> { // client hỏi trạng thái «status»
    let job = app.jobs.get(&id).await; «status»
    Json(json!({ "status": job.status, "url": job.result_url })) // queued|running|done|expired «status»
} «status»
`,
  },
};

const WORKER: CodeFile['variants'] = {
  go: {
    file: 'worker.go',
    source: `// worker.go: kéo việc với tốc độ của riêng mình (amqp091-go)
ch.Qos(1, 0, false) // prefetch 1
msgs, _ := ch.Consume("reports", "", false, false, false, false, nil) // autoAck = false «consume»
for msg := range msgs { «consume»
	jobID := string(msg.Body)
	if time.Since(msg.Timestamp) > maxAge { // quá hạn: không ai chờ nữa «expire»
		jobs.SetStatus(ctx, jobID, "expired") «expire»
		msg.Ack(false) «expire»
		continue «expire»
	} «expire»
	jobs.SetStatus(ctx, jobID, "running")
	url, _ := renderReport(ctx, jobs.Params(ctx, jobID)) «render»
	jobs.SetDone(ctx, jobID, url)
	msg.Ack(false) // ack sau khi xong: sập giữa chừng → giao lại
}
`,
  },
  node: {
    file: 'worker.ts',
    source: `// worker.ts: kéo việc với tốc độ của riêng mình (amqplib)
await ch.prefetch(1);
await ch.consume("reports", async (msg) => { «consume»
  if (!msg) return;
  const jobId = msg.content.toString();
  if (Date.now() - msg.properties.timestamp > MAX_AGE_MS) { // quá hạn: không ai chờ nữa «expire»
    await jobs.update(jobId, { status: "expired" }); «expire»
    return ch.ack(msg); «expire»
  } «expire»
  await jobs.update(jobId, { status: "running" });
  const url = await renderReport(await jobs.params(jobId)); «render»
  await jobs.update(jobId, { status: "done", resultUrl: url });
  ch.ack(msg);                                    // ack sau khi xong: sập giữa chừng → giao lại
}, { noAck: false });
`,
  },
  java: {
    file: 'ReportWorker.java',
    source: `// ReportWorker.java: kéo việc với tốc độ của riêng mình (spring-amqp)
// application.yml: spring.rabbitmq.listener.simple.prefetch=1, acknowledge-mode=manual
@Component
@RequiredArgsConstructor
class ReportWorker {
  private final JobRepository jobs;
  private final ReportRenderer renderer;

  @RabbitListener(queues = "reports") «consume»
  void handle(String jobId, Message msg, Channel ch) throws IOException { «consume»
    long tag = msg.getMessageProperties().getDeliveryTag();
    long age = System.currentTimeMillis() - msg.getMessageProperties().getTimestamp().getTime();
    if (age > MAX_AGE_MS) { // quá hạn: không ai chờ nữa «expire»
      jobs.setStatus(jobId, "expired"); «expire»
      ch.basicAck(tag, false); «expire»
      return; «expire»
    } «expire»
    jobs.setStatus(jobId, "running");
    String url = renderer.render(jobs.params(jobId)); «render»
    jobs.markDone(jobId, url);
    ch.basicAck(tag, false); // ack sau khi xong: sập giữa chừng → giao lại
  }
}
`,
  },
  csharp: {
    file: 'Worker.cs',
    source: `// Worker.cs: kéo việc với tốc độ của riêng mình (RabbitMQ.Client)
await ch.BasicQosAsync(0, prefetchCount: 1, global: false);
var consumer = new AsyncEventingBasicConsumer(ch);
consumer.ReceivedAsync += async (_, msg) => «consume»
{
    var jobId = Encoding.UTF8.GetString(msg.Body.Span);
    var age = DateTimeOffset.UtcNow.ToUnixTimeSeconds() - msg.BasicProperties.Timestamp.UnixTime;
    if (age * 1000 > MaxAgeMs) // quá hạn: không ai chờ nữa «expire»
    { «expire»
        await jobs.SetStatusAsync(jobId, "expired"); «expire»
        await ch.BasicAckAsync(msg.DeliveryTag, multiple: false); «expire»
        return; «expire»
    } «expire»
    await jobs.SetStatusAsync(jobId, "running");
    var url = await RenderReport(await jobs.ParamsAsync(jobId)); «render»
    await jobs.SetDoneAsync(jobId, url);
    await ch.BasicAckAsync(msg.DeliveryTag, multiple: false); // ack sau khi xong: sập giữa chừng → giao lại
};
await ch.BasicConsumeAsync("reports", autoAck: false, consumer); «consume»
`,
  },
  rust: {
    file: 'worker.rs',
    source: `// worker.rs: kéo việc với tốc độ của riêng mình (lapin)
ch.basic_qos(1, BasicQosOptions::default()).await?; // prefetch 1
let mut consumer = ch «consume»
    .basic_consume("reports", "worker", BasicConsumeOptions::default(), FieldTable::default()).await?; «consume»
while let Some(delivery) = consumer.next().await { «consume»
    let msg = delivery?;
    let job_id = String::from_utf8_lossy(&msg.data).to_string();
    let sent_at = msg.properties.timestamp().unwrap_or(0);
    if now_ms() - sent_at * 1000 > MAX_AGE_MS { // quá hạn: không ai chờ nữa «expire»
        jobs.set_status(&job_id, "expired").await?; «expire»
        msg.ack(BasicAckOptions::default()).await?; «expire»
        continue; «expire»
    } «expire»
    jobs.set_status(&job_id, "running").await?;
    let url = render_report(jobs.params(&job_id).await?).await?; «render»
    jobs.set_done(&job_id, &url).await?;
    msg.ack(BasicAckOptions::default()).await?; // ack sau khi xong: sập giữa chừng → giao lại
}
`,
  },
};

const KEDA = `apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata:
  name: report-worker
spec:
  scaleTargetRef:
    name: report-worker            # Deployment của worker
  minReplicaCount: 2
  maxReplicaCount: 12              # trần: DB phía sau chịu được bao nhiêu?
  pollingInterval: 10              # giây
  triggers:
    - type: rabbitmq
      metadata:
        queueName: reports
        mode: QueueLength
        value: "200"               # mục tiêu: 200 việc chờ cho mỗi worker
      authenticationRef:
        name: rabbitmq-auth
  advanced:
    horizontalPodAutoscalerConfig:
      behavior:
        scaleDown:
          stabilizationWindowSeconds: 30   # mô phỏng; mặc định 300
`;

const kRef = ref('keda.yaml', KEDA);

const ARR = [100, 100, 1000, 1000, 1000, 1000, 100, 100, 100, 100, 100, 100];
const T = ARR.length;
const PER = 75;
const MAXQ = 3000;
const TARGET = 200;
const MAXW = 12;

function simulate(queue: boolean, scale: boolean): Tick[] {
  const out: Tick[] = [];
  let workers = 2;
  if (queue) {
    let depth = 0;
    let pendingUp = 0;
    let low = 0;
    for (let t = 0; t < T; t++) {
      if (pendingUp > workers) workers = pendingUp;
      const cap = workers * PER;
      const total = depth + ARR[t];
      const ok = Math.min(total, cap);
      let d = total - ok;
      let fail = 0;
      if (d > MAXQ) {
        fail = d - MAXQ;
        d = MAXQ;
      }
      depth = d;
      out.push({ arr: ARR[t], demand: ARR[t], ok, fail, depth, workers, age: Math.round((depth / cap) * 10) });
      if (scale) {
        const desired = Math.max(2, Math.min(MAXW, Math.ceil(depth / TARGET)));
        if (desired > workers) {
          pendingUp = desired;
          low = 0;
        } else if (desired < workers) {
          low += 1;
          if (low >= 3) {
            workers = desired;
            pendingUp = desired;
            low = 0;
          }
        } else low = 0;
      }
    }
  } else {
    let retry = 0;
    const ready: number[] = Array(T + 3).fill(0);
    let low = 0;
    for (let t = 0; t < T; t++) {
      if (ready[t] > workers) workers = ready[t];
      const cap = workers * PER;
      const demand = ARR[t] + retry;
      const over = demand > cap;
      const ok = over ? Math.round(cap * 0.8) : demand;
      const fail = demand - ok;
      retry = Math.round(fail * 0.5);
      out.push({ arr: ARR[t], demand, ok, fail, depth: 0, workers, age: 0 });
      if (scale) {
        const util = Math.min(1, demand / cap);
        const desired = Math.max(2, Math.min(MAXW, Math.ceil((workers * util) / 0.7)));
        if (desired > workers) {
          ready[t + 2] = Math.max(ready[t + 2], desired);
          low = 0;
        } else if (desired < workers) {
          low += 1;
          if (low >= 3) {
            workers = desired;
            low = 0;
          }
        }
      }
    }
  }
  return out;
}

function build(inputs: Record<string, unknown>) {
  const queue = inputs.queue !== false;
  const scale = inputs.autoscale !== false;
  const series = simulate(queue, scale);

  const r = recorder<S>({
    t: -1,
    series,
    api: { status: 'rảnh', tone: 'muted' },
    queueOn: queue,
    pkts: [],
    hl: [],
  });
  const s = r.state;
  const peakDepth = Math.max(...series.map((x) => x.depth));
  const totalFail = series.reduce((a, b) => a + b.fail, 0);
  const lastBad = series.reduce((a, b, i) => (b.fail > 0 ? i : a), -1);
  const maxW = Math.max(...series.map((x) => x.workers));
  const mode = queue ? (scale ? 'hàng đợi + autoscale theo độ dài hàng đợi (KEDA)' : 'hàng đợi, số worker cố định') : scale ? 'xử lý đồng bộ + HPA theo CPU' : 'xử lý đồng bộ, số pod cố định';

  r.step({
    title: 'Bài toán: xuất báo cáo PDF, nặng 2–3 giây CPU',
    note: (
      <>
        <p>
          API <code>POST /reports</code> dựng một báo cáo PDF: truy vấn DB, render, mất 2–3 giây CPU mỗi lần. Hai pod xử lý được khoảng{' '}
          <b>150 báo cáo mỗi 10 giây</b>. Bình thường có 100 yêu cầu mỗi 10 giây: dư sức.
        </p>
        <p>
          Cuối tháng, kế toán mọi công ty cùng bấm xuất báo cáo: lưu lượng tăng <b>10 lần</b> (1.000 / 10 s) trong 40 giây. Cấu hình đang xem:{' '}
          <b>{mode}</b>. Biểu đồ phía dưới: mỗi cột là 10 giây.
        </p>
      </>
    ),
    code: queue ? 'api:@route' : 'api:@sync',
    log: log.os(`queue=${queue}, autoscale=${scale}`),
  });

  r.step(
    {
      title: queue ? 'Kiến trúc: API xếp hàng, worker xử lý' : 'Kiến trúc: API tự làm việc nặng',
      note: queue ? (
        <>
          <p>
            API không render gì cả: nó ghi một bản ghi <code>job</code>, đẩy <code>jobId</code> vào hàng đợi, trả <b>202 Accepted</b> kèm{' '}
            <code>Location: /jobs/123</code> trong vài ms. Worker kéo việc ra với tốc độ <b>của chính nó</b>. Hàng đợi là bộ giảm xóc: đầu vào
            dồn dập, đầu ra đều đặn. Đó là <b>queue-based load leveling</b>.
          </p>
          <p className="muted">
            Đổi lại: client không nhận PDF ngay mà phải hỏi lại trạng thái (polling), nhận webhook, hoặc nhận email có link.
          </p>
        </>
      ) : (
        <p>
          Request giữ kết nối cho tới khi PDF render xong. Mỗi pod chỉ render được vài báo cáo cùng lúc (giới hạn CPU), phần còn lại xếp hàng{' '}
          <b>bên trong</b> server (accept queue, thread pool), ngoài tầm kiểm soát. Client đặt timeout 30 s; hết giờ thì báo lỗi và bấm thử lại.
        </p>
      ),
      code: queue ? 'api:@enqueue' : 'api:@render',
      log: queue ? log.app('POST /reports → 202 Accepted, Location: /jobs/:id') : log.app('POST /reports-sync → giữ kết nối 2–30 s'),
    },
    () => {
      s.hl = queue ? ['api', 'queue', 'workers'] : ['api'];
    },
  );

  const tickNote = (t: number): ReactNode => {
    const x = series[t];
    const prev = t > 0 ? series[t - 1] : null;
    const extra: ReactNode[] = [];
    if (t === 2) extra.push(<p key="a">Đợt cao điểm bắt đầu: 1.000 yêu cầu trong 10 giây, gấp 10 lần bình thường.</p>);
    if (t === 6) extra.push(<p key="b">Đợt cao điểm kết thúc, lưu lượng mới về lại 100. Nhưng hệ thống đã hồi phục chưa?</p>);
    if (queue) {
      return (
        <>
          {extra}
          <p>
            {x.arr} yêu cầu tới, API nhận và trả 202 cho {x.arr - x.fail} yêu cầu{x.fail ? <>, từ chối <b>{x.fail}</b> bằng 503 vì hàng đợi đã đầy</> : ''}.{' '}
            {x.workers} worker xử lý {x.ok} việc. Hàng đợi còn <b>{x.depth}</b> việc
            {x.depth ? <>, việc mới vào phải chờ khoảng <b>{x.age} s</b></> : ''}.
          </p>
          {scale && prev && x.workers > prev.workers && (
            <p>
              KEDA thấy hàng đợi dài nên tăng worker từ {prev.workers} lên <b>{x.workers}</b> (mục tiêu {TARGET} việc chờ mỗi worker).
            </p>
          )}
          {scale && prev && x.workers < prev.workers && <p>Hàng đợi đã cạn một lúc: hạ worker về {x.workers} để trả lại tài nguyên.</p>}
          {!scale && x.depth > 0 && t >= 6 && (
            <p className="muted">
              Không autoscale: hàng đợi chỉ rút được {2 * PER - 100} việc mỗi 10 giây (150 xử lý − 100 mới tới). Còn khoảng{' '}
              {Math.ceil(x.depth / (2 * PER - 100)) * 10} giây nữa mới cạn.
            </p>
          )}
        </>
      );
    }
    return (
      <>
        {extra}
        <p>
          {x.arr} yêu cầu mới{x.demand > x.arr ? <> + <b>{x.demand - x.arr} yêu cầu thử lại</b></> : ''} = {x.demand}.{' '}
          {x.fail ? (
            <>
              {x.workers} pod chỉ xong {x.ok}, <b>{x.fail} yêu cầu timeout</b>.
            </>
          ) : (
            <>
              {x.workers} pod xử lý hết {x.ok}, không lỗi.
            </>
          )}
        </p>
        {x.fail > 0 && x.ok < x.workers * PER && (
          <p className="muted">
            Quá tải còn làm pod chậm đi (tranh CPU, GC, context switch): chỉ xong {x.ok} thay vì {x.workers * PER}. Nhiều request bị timeout{' '}
            <b>sau khi</b> server đã tốn CPU cho chúng: công sức đổ sông đổ biển.
          </p>
        )}
        {scale && prev && x.workers > prev.workers && (
          <p>
            HPA thêm pod: {prev.workers} → <b>{x.workers}</b>. Chậm, vì HPA nhìn CPU (đã kịch 100% thì không biết thiếu bao nhiêu) và pod mới mất
            thời gian khởi động.
          </p>
        )}
      </>
    );
  };

  for (let t = 0; t < T; t++) {
    const x = series[t];
    const bad = x.fail > 0;
    r.step(
      {
        title: `Giây ${t * 10}–${t * 10 + 10}: ${x.arr} tới · ${queue ? `hàng đợi ${x.depth}` : `${x.fail} lỗi`}${scale ? ` · ${x.workers} ${queue ? 'worker' : 'pod'}` : ''}`,
        note: tickNote(t),
        code: queue ? (bad ? 'api:@backpressure' : 'worker:@consume,@render') : 'api:@render',
        log: queue
          ? bad
            ? log.warn(`t=${t * 10}s: 503 ×${x.fail} (queue đầy ${MAXQ})`)
            : log.net(`t=${t * 10}s: +${x.arr}, xử lý ${x.ok}, queue=${x.depth}, worker=${x.workers}`)
          : bad
            ? log.warn(`t=${t * 10}s: timeout ×${x.fail}, retry tới ×${Math.round(x.fail * 0.5)}`)
            : log.ok(`t=${t * 10}s: ${x.ok} OK`),
      },
      () => {
        s.t = t;
        if (queue) {
          s.api = bad ? { status: `503 ×${x.fail}`, tone: 'danger' } : { status: `202 ×${x.arr}`, tone: 'ok' };
          s.pkts = [
            { key: `c${t}`, at: 'c-api', text: String(x.arr), tone: 'app' },
            { key: `q${t}`, at: 'api-q', text: `+${x.arr - x.fail}`, tone: 'dns' },
            { key: `w${t}`, at: 'q-w', text: `−${x.ok}`, tone: 'ok' },
          ];
          if (bad) s.pkts.push({ key: `r${t}`, at: 'api-c', text: '503', tone: 'danger' });
          s.hl = ['api', 'queue', 'workers'];
        } else {
          s.api = bad ? { status: `quá tải · ${x.fail} timeout`, tone: 'danger' } : { status: `${x.ok} OK`, tone: 'ok' };
          s.pkts = [{ key: `c${t}`, at: 'c-api', text: String(x.demand), tone: bad ? 'danger' : 'app' }];
          if (bad) s.pkts.push({ key: `r${t}`, at: 'api-c', text: 'timeout', tone: 'danger' });
          s.hl = ['api'];
        }
      },
    );

    if (t === 3 && !queue) {
      r.step(
        {
          title: 'Bão retry: lỗi sinh thêm tải',
          note: (
            <>
              <p>
                Mỗi request timeout, client (hoặc người dùng sốt ruột) gửi lại. Một nửa số lỗi quay lại ở cột kế tiếp: tải thật bây giờ cao hơn cả
                đợt cao điểm. Hệ thống quá tải tự <b>khuếch đại</b> tải của chính nó.
              </p>
              <p>
                Đây là lý do retry phải có backoff và jitter (xem <a href="#/lesson/retry-backoff">Retry & backoff</a>), và server quá tải nên{' '}
                <b>từ chối nhanh</b> thay vì nhận rồi để timeout.
              </p>
            </>
          ),
          log: log.warn('retry storm: tải thật > tải gốc'),
        },
        () => {
          s.pkts = [];
        },
      );
    }
    if (t === 3 && queue) {
      r.step(
        {
          title: 'Client theo dõi việc bằng /jobs/:id',
          note: (
            <>
              <p>
                Client đã có <code>jobId</code> từ phản hồi 202. Nó hỏi <code>GET /jobs/123</code> mỗi vài giây (hoặc nhận webhook/WebSocket): trạng
                thái đi từ <code>queued</code> → <code>running</code> → <code>done</code> kèm link tải PDF.
              </p>
              <p>
                Người dùng thấy "Báo cáo đang được tạo, chúng tôi sẽ báo khi xong" thay vì một vòng xoay 30 giây rồi lỗi. Chỗ chờ đã chuyển từ kết nối
                HTTP sang hàng đợi, nơi ta <b>đo</b> và <b>điều khiển</b> được.
              </p>
            </>
          ),
          code: 'api:@status',
          log: log.app('GET /jobs/123 → {status: "queued"}'),
        },
        () => {
          s.pkts = [{ key: 'poll', at: 'api-c', text: 'queued', tone: 'app' }];
        },
      );
    }
    if (t === 2 && queue && scale) {
      r.step(
        {
          title: 'KEDA: scale worker theo độ dài hàng đợi',
          note: (
            <>
              <p>
                KEDA hỏi RabbitMQ độ dài hàng đợi mỗi 10 giây và đặt số replica ≈ <code>độ dài / 200</code>, trong khoảng 2–12. Khác HPA theo CPU:
                độ dài hàng đợi cho biết <b>còn bao nhiêu việc</b>, không chỉ "đang bận", nên nó scale đúng mức ngay từ lần đầu.
              </p>
              <p className="muted">
                <code>maxReplicaCount</code> không phải con số tuỳ hứng: 12 worker cùng truy vấn DB là mức DB chịu được. Scale worker vô hạn chỉ
                dời nút thắt sang DB.
              </p>
            </>
          ),
          code: kRef('triggers', 'value: "200"', 'maxReplicaCount'),
          log: log.os(`keda: queue=${series[2].depth} → desired ${Math.ceil(series[2].depth / TARGET)} replicas`),
        },
        () => {
          s.pkts = [];
          s.hl = ['workers'];
        },
      );
    }
  }

  if (queue) {
    r.step(
      {
        title: 'Giới hạn: hàng đợi không được dài vô hạn',
        note: (
          <>
            <p>
              Hàng đợi hấp thụ đợt tăng <b>ngắn</b>. Nếu tải cao kéo dài, hàng đợi cứ dài ra, việc chờ hàng giờ, và khi tới lượt thì người dùng đã bỏ
              đi. Hai chốt chặn:
            </p>
            <ul>
              <li>
                <b>MAX_DEPTH</b> ở API: quá {MAXQ} việc thì trả <code>503</code> + <code>Retry-After</code> ngay. Từ chối sớm, rẻ, rõ ràng
                (backpressure tới client).
              </li>
              <li>
                <b>MAX_AGE</b> ở worker: việc chờ quá lâu (vd 10 phút) thì đánh dấu <code>expired</code> thay vì tốn CPU làm thứ không ai cần nữa.
              </li>
            </ul>
            <p>
              Lần này: hàng đợi cao nhất <b>{peakDepth}</b>, {totalFail ? <>{totalFail} yêu cầu bị từ chối bằng 503</> : 'không yêu cầu nào bị từ chối'}.
            </p>
          </>
        ),
        code: 'worker:@expire',
        log: totalFail ? log.warn(`peak queue ${peakDepth}, 503 ×${totalFail}`) : log.ok(`peak queue ${peakDepth}, không từ chối yêu cầu nào`),
      },
      () => {
        s.pkts = [];
        s.hl = ['queue'];
      },
    );
  }

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            {queue ? (
              <>
                Hàng đợi tách <b>tốc độ nhận</b> khỏi <b>tốc độ xử lý</b>: API luôn trả lời nhanh (202), worker chạy đều, đợt tăng 10× biến thành một
                "cái bướu" trên đồ thị hàng đợi rồi xẹp xuống.{' '}
                {scale ? <>Autoscale theo độ dài hàng đợi lên tối đa {maxW} worker giúp cái bướu ngắn lại.</> : <>Không autoscale thì cái bướu rất lâu mới xẹp.</>}
              </>
            ) : (
              <>
                Không có hàng đợi, {totalFail} yêu cầu timeout và lỗi kéo dài tới giây {(lastBad + 1) * 10}, lâu sau khi đợt cao điểm đã hết, vì retry
                khuếch đại tải.{scale ? ' HPA theo CPU có giúp, nhưng quá chậm so với đợt tăng đột ngột.' : ''}
              </>
            )}
          </p>
          <p>
            Thử bật/tắt <b>Hàng đợi</b> và <b>Autoscale</b> trong Inputs, so số lỗi và độ cao của đường hàng đợi.
          </p>
        </>
      ),
      log: totalFail ? log.warn(`tổng lỗi: ${totalFail}`) : log.ok('không lỗi nào; mọi việc đều được xử lý'),
    },
    () => {
      s.pkts = [];
      s.hl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const PKT = {
  'c-api': [205, 92] as [number, number],
  'api-c': [205, 132] as [number, number],
  'api-q': [425, 112] as [number, number],
  'q-w': [715, 112] as [number, number],
};

const CX0 = 90;
const CW = 68;
const CY0 = 500;
const CH = 200;
const REQ_MAX = 1800;
const Q_MAX = 3000;

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const h = (k: string) => s.hl.includes(k);
  const has = (a: string) => s.pkts.some((p) => p.at === a);
  const cur = s.t >= 0 ? s.series[s.t] : null;
  const shown = s.series.slice(0, s.t + 1);
  const yReq = (v: number) => CY0 - (Math.min(v, REQ_MAX) / REQ_MAX) * CH;
  const yQ = (v: number) => CY0 - (v / Q_MAX) * CH;
  const workers = cur?.workers ?? 2;
  const depth = cur?.depth ?? 0;
  return (
    <Stage label="Queue-based load leveling">
      {/* Kiến trúc */}
      <Wire from={[170, 102]} to={[240, 102]} tone="app" arrow="end" active={has('c-api')} />
      <Wire from={[240, 124]} to={[170, 124]} tone="danger" arrow="end" active={has('api-c')} dashed />
      <Wire from={[390, 112]} to={[460, 112]} tone="dns" arrow="end" active={has('api-q')} dashed={!s.queueOn} />
      <Wire from={[690, 112]} to={[740, 112]} tone="ok" arrow="end" active={has('q-w')} dashed={!s.queueOn} />

      <Box x={20} y={50} w={150} h={130} title="Clients" sub="kế toán cuối tháng" tone="app">
        <text x={12} y={78} className="mono" fontSize={12}>
          {cur ? `${cur.arr} req/10s` : '100 req/10s'}
        </text>
        {cur && cur.demand > cur.arr && (
          <text x={12} y={100} className="mono" fontSize={12} style={{ fill: 'var(--c-danger)' }}>
            +{cur.demand - cur.arr} retry
          </text>
        )}
      </Box>

      <Box x={240} y={50} w={150} h={130} title="API" sub={s.queueOn ? 'chỉ xếp hàng' : 'tự render PDF'} tone="net" active={h('api')}>
        <Pill x={12} y={50} text={s.api.status} tone={s.api.tone} solid={s.api.tone !== 'muted'} />
        {!s.queueOn && (
          <text x={12} y={104} className="mono" fontSize={12}>
            {workers} pod × {PER}
          </text>
        )}
      </Box>

      <Box x={460} y={50} w={230} h={130} title="Hàng đợi (RabbitMQ)" sub={s.queueOn ? `chờ ≈ ${cur?.age ?? 0} s` : 'không dùng'} tone="dns" active={h('queue')} dim={!s.queueOn} dashed={!s.queueOn}>
        <rect x={12} y={60} width={206} height={20} rx={5} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
        <rect
          x={12}
          y={60}
          width={(206 * Math.min(depth, MAXQ)) / MAXQ}
          height={20}
          rx={5}
          className={`tone-${depth >= MAXQ ? 'danger' : 'dns'}`}
          style={{ fill: 'var(--tone)', transition: 'width var(--dur)' }}
        />
        <text x={12} y={104} className="mono" fontSize={12}>
          {depth} / {MAXQ} việc
        </text>
      </Box>

      <Box x={740} y={50} w={200} h={130} title="Workers" sub={s.queueOn ? `${workers} × ${PER} việc/10s` : 'không dùng'} tone="ok" active={h('workers')} dim={!s.queueOn} dashed={!s.queueOn}>
        {Array.from({ length: MAXW }).map((_, i) => (
          <rect
            key={i}
            x={12 + (i % 6) * 30}
            y={56 + Math.floor(i / 6) * 28}
            width={24}
            height={22}
            rx={4}
            className={`tone-${i < workers && s.queueOn ? 'ok' : 'muted'}`}
            style={{ fill: i < workers && s.queueOn ? 'var(--tone)' : 'none', stroke: 'var(--tone)', strokeDasharray: i < workers ? undefined : '3 3', transition: 'fill var(--dur)' }}
          />
        ))}
      </Box>

      {/* Biểu đồ */}
      <Label x={20} y={222} size={14} weight={600}>
        Mỗi cột = 10 giây
      </Label>
      <g className="tone-muted">
        <rect x={160} y={212} width={12} height={12} rx={2} style={{ fill: 'none', stroke: 'var(--tone)', strokeDasharray: '3 2' }} />
      </g>
      <Label x={178} y={222} size={12} tone="muted">
        yêu cầu tới
      </Label>
      <g className="tone-ok">
        <rect x={262} y={212} width={12} height={12} rx={2} style={{ fill: 'var(--tone)' }} />
      </g>
      <Label x={280} y={222} size={12} tone="muted">
        xử lý xong
      </Label>
      <g className="tone-danger">
        <rect x={358} y={212} width={12} height={12} rx={2} style={{ fill: 'var(--tone)' }} />
      </g>
      <Label x={376} y={222} size={12} tone="muted">
        {s.queueOn ? 'bị từ chối (503)' : 'timeout'}
      </Label>
      {s.queueOn && (
        <>
          <line x1={500} y1={218} x2={520} y2={218} className="tone-dns" style={{ stroke: 'var(--tone)', strokeWidth: 3 }} />
          <Label x={526} y={222} size={12} tone="muted">
            độ dài hàng đợi (trục phải)
          </Label>
        </>
      )}
      <Label x={20} y={258} size={12} tone="muted">
        {s.queueOn ? 'worker' : 'pod'}
      </Label>

      {/* Trục */}
      <line x1={CX0 - 6} y1={CY0} x2={CX0 + T * CW} y2={CY0} style={{ stroke: 'var(--line-2)' }} />
      {[0, 600, 1200, 1800].map((v) => (
        <g key={v}>
          <line x1={CX0 - 6} y1={yReq(v)} x2={CX0 + T * CW} y2={yReq(v)} style={{ stroke: 'var(--line-2)', strokeDasharray: '2 5', opacity: v ? 0.7 : 0 }} />
          <text x={CX0 - 10} y={yReq(v) + 4} textAnchor="end" className="mono" fontSize={10} style={{ fill: 'var(--muted)' }}>
            {v}
          </text>
        </g>
      ))}
      {s.queueOn &&
        [1000, 2000, 3000].map((v) => (
          <text key={v} x={CX0 + T * CW + 6} y={yQ(v) + 4} className="mono" fontSize={10} style={{ fill: 'var(--c-dns)' }}>
            {v}
          </text>
        ))}

      {s.series.map((x, i) => {
        const bx = CX0 + i * CW + 12;
        const visible = i <= s.t;
        const total = s.queueOn ? x.arr : x.demand;
        return (
          <g key={i} style={{ opacity: visible ? 1 : 0.18 }}>
            {i === s.t && <rect x={CX0 + i * CW} y={CY0 - CH - 8} width={CW} height={CH + 8} style={{ fill: 'var(--panel-2)', opacity: 0.6 }} />}
            <rect x={bx} y={yReq(total)} width={CW - 24} height={CY0 - yReq(total)} rx={3} className="tone-muted" style={{ fill: 'none', stroke: 'var(--tone)', strokeDasharray: '4 3' }} />
            {visible && (
              <>
                <rect x={bx} y={yReq(x.ok)} width={CW - 24} height={CY0 - yReq(x.ok)} rx={3} className="tone-ok" style={{ fill: 'var(--tone)', opacity: 0.75 }} />
                {x.fail > 0 && (
                  <rect
                    x={bx}
                    y={yReq(x.ok + x.fail)}
                    width={CW - 24}
                    height={yReq(x.ok) - yReq(x.ok + x.fail)}
                    rx={3}
                    className="tone-danger"
                    style={{ fill: 'var(--tone)', opacity: 0.8 }}
                  />
                )}
              </>
            )}
            <text x={CX0 + i * CW + CW / 2} y={CY0 + 16} textAnchor="middle" className="mono" fontSize={10} style={{ fill: 'var(--muted)' }}>
              {i * 10}s
            </text>
            {visible && (
              <text x={CX0 + i * CW + CW / 2} y={258} textAnchor="middle" className="mono" fontSize={11} fontWeight={700}>
                {x.workers}
              </text>
            )}
          </g>
        );
      })}

      {s.queueOn && shown.length > 0 && (
        <g className="tone-dns">
          <polyline
            points={shown.map((x, i) => `${CX0 + i * CW + CW / 2},${yQ(x.depth)}`).join(' ')}
            style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 3, strokeLinejoin: 'round' }}
          />
          {shown.map((x, i) => (
            <circle key={i} cx={CX0 + i * CW + CW / 2} cy={yQ(x.depth)} r={4} style={{ fill: 'var(--tone)' }} />
          ))}
        </g>
      )}

      {s.pkts.map((p) => (
        <Packet key={p.key} x={PKT[p.at][0]} y={PKT[p.at][1]} layers={[{ text: p.text, tone: p.tone }]} />
      ))}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần load leveling?</h2>
      <p>
        Lưu lượng thật không đều: cuối tháng, giờ mở bán, một bài viết lan truyền, một batch job của khách hàng. Nếu phần xử lý nặng nằm ngay trong
        request, hệ thống phải được dựng cho <b>đỉnh</b> (tốn tiền 29 ngày còn lại), hoặc sẽ sập đúng lúc quan trọng nhất. Tệ hơn, quá tải không
        làm hệ thống chậm đều mà làm nó <b>sụp</b>: timeout, retry, tải còn tăng thêm.
      </p>
      <p>
        <b>Queue-based load leveling</b>: đặt một hàng đợi bền giữa nơi nhận việc và nơi làm việc. Bên nhận chỉ ghi vào hàng đợi (rất rẻ), bên làm
        kéo việc ra theo năng lực. Đợt tăng đột biến biến thành hàng đợi dài ra một lúc rồi ngắn lại; hệ thống phía sau chỉ thấy tải đều.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          API kiểm tra đầu vào, tạo bản ghi job, publish vào hàng đợi, trả <code>202 Accepted</code> +{' '}
          <code>Location: /jobs/{'{id}'}</code>.
        </li>
        <li>
          Worker <code>consume</code> với <code>prefetch</code> nhỏ, xử lý, cập nhật trạng thái job, <b>ack sau khi xong</b> (worker chết giữa
          chừng thì việc được giao lại: at-least-once, nên xử lý phải idempotent).
        </li>
        <li>Client theo dõi bằng polling <code>GET /jobs/{'{id}'}</code>, webhook, hoặc thông báo (email, WebSocket).</li>
        <li>
          Autoscale worker theo <b>độ dài hàng đợi</b> hoặc <b>tuổi của việc cũ nhất</b> (KEDA, hoặc HPA với external metric), trong một trần hợp lý.
        </li>
        <li>
          Đặt giới hạn: độ dài tối đa (từ chối bằng 503/429 + <code>Retry-After</code>), tuổi tối đa (bỏ việc hết hạn), TTL và dead-letter queue
          cho việc lỗi mãi.
        </li>
      </ol>

      <h2>So sánh các cấu hình trong mô phỏng</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Đồng bộ, pod cố định</th>
            <th>Đồng bộ + HPA (CPU)</th>
            <th>Hàng đợi, worker cố định</th>
            <th>Hàng đợi + KEDA</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Phản hồi lúc cao điểm</td>
            <td>Timeout 30 s</td>
            <td>Timeout, đỡ dần</td>
            <td>202 tức thì (503 khi đầy)</td>
            <td>202 tức thì</td>
          </tr>
          <tr>
            <td>Retry khuếch đại tải</td>
            <td>Có</td>
            <td>Có</td>
            <td>Không (việc đã được nhận)</td>
            <td>Không</td>
          </tr>
          <tr>
            <td>Thời gian việc chờ</td>
            <td>-</td>
            <td>-</td>
            <td>Rất dài</td>
            <td>Ngắn</td>
          </tr>
          <tr>
            <td>Tín hiệu scale</td>
            <td>-</td>
            <td>CPU: kịch trần thì mù</td>
            <td>-</td>
            <td>Số việc còn lại: biết cần bao nhiêu</td>
          </tr>
        </tbody>
      </table>
      <p className="muted">
        Mô phỏng là mô hình đơn giản hoá: mỗi worker/pod xử lý đều 75 việc mỗi 10 giây, quá tải làm hiệu suất còn 80%, một nửa số lỗi được thử lại
        ở 10 giây sau, pod/worker mới sẵn sàng sau 10–20 giây. Số thật phụ thuộc hệ thống của bạn, nhưng hình dạng đường cong thì giống.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Hàng đợi không giới hạn</b>: hàng đợi chỉ dời vấn đề đi chỗ khác nếu tải cao kéo dài. Không có MAX_DEPTH/MAX_AGE, bạn có một hàng đợi
          10 triệu việc mà khi xử lý xong thì không ai còn cần. Theo dõi <b>tuổi việc cũ nhất</b>, không chỉ độ dài.
        </li>
        <li>
          <b>Autoscale không có trần</b>: 200 worker cùng đập vào một PostgreSQL. Trần của worker là năng lực của phụ thuộc chậm nhất (DB, API bên
          thứ ba có rate limit).
        </li>
        <li>
          <b>Ack trước khi xử lý</b>: worker chết là mất việc. Ack sau khi xong, và làm xử lý idempotent vì việc có thể chạy hai lần.
        </li>
        <li>
          <b>Dùng hàng đợi cho việc người dùng phải có kết quả ngay</b>: đăng nhập, kiểm tra giá. Load leveling hợp với việc chấp nhận "xong sau":
          báo cáo, email, xử lý ảnh/video, webhook gửi đi, import.
        </li>
        <li>
          <b>Một hàng đợi cho mọi loại việc</b>: một khách hàng gửi 100.000 báo cáo làm mọi khách khác chờ. Chia hàng đợi theo loại/ưu tiên, hoặc
          giới hạn số việc đang chờ theo từng tenant.
        </li>
        <li>
          <b>Scale xuống quá nhanh</b>: hàng đợi vừa cạn đã hạ worker, đợt kế tiếp tới lại phải chờ pod khởi động. Dùng cửa sổ ổn định
          (stabilization window) khi scale xuống.
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          Load leveling là một dạng <a href="#/lesson/backpressure">backpressure</a> có bộ đệm: bộ đệm hấp thụ dao động ngắn, còn tín hiệu từ chối
          (503 + Retry-After) đẩy áp lực ngược về client khi bộ đệm đầy. Thiết kế cả hai, không chỉ một.
        </li>
        <li>
          Tính kích thước bằng <b>định luật Little</b>: L = λ × W. Muốn việc chờ không quá W = 60 s khi tốc độ xử lý λ = 75 việc/s, hàng đợi không nên
          vượt khoảng 4.500 việc. Đặt MAX_DEPTH theo SLO thời gian chờ, không theo cảm tính.
        </li>
        <li>
          Scale theo <b>độ trễ hàng đợi</b> (tuổi việc cũ nhất) thường tốt hơn độ dài, vì việc có kích thước khác nhau. KEDA hỗ trợ cả hai cho nhiều
          nguồn: RabbitMQ, Kafka (consumer lag), SQS, Redis list/stream, Prometheus query.
        </li>
        <li>
          Với Kafka, số consumer tối đa có ích bằng số partition (xem <a href="#/lesson/kafka">Kafka</a>): đặt đủ partition từ đầu nếu muốn scale
          worker lên cao.
        </li>
        <li>
          Đo cả hai đầu: tốc độ vào (publish rate), tốc độ ra (ack rate), độ dài, tuổi việc cũ nhất, số việc vào DLQ. Cảnh báo khi tuổi vượt SLO,
          không phải khi độ dài vượt một con số đẹp.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# RabbitMQ: độ dài, số consumer, tốc độ
rabbitmqctl list_queues name messages messages_ready messages_unacknowledged consumers

# KEDA: ScaledObject và HPA mà nó tạo ra
kubectl get scaledobject report-worker
kubectl get hpa keda-hpa-report-worker -w      # xem REPLICAS tăng/giảm
kubectl describe hpa keda-hpa-report-worker    # metric hiện tại và target

# Bắn tải đột biến để thử (k6)
k6 run --vus 500 --duration 40s spike.js

# Prometheus (rabbitmq exporter): tuổi việc cũ nhất nếu có, hoặc độ dài
rabbitmq_queue_messages_ready{queue="reports"}`}</code>
      </pre>
      <pre>
        <code>{`// Client: gửi việc rồi theo dõi
const r = await fetch("/reports", { method: "POST", body });
if (r.status === 503) return retryAfter(Number(r.headers.get("Retry-After")));
const { jobId } = await r.json();                  // 202 Accepted
let job;
do {
  await sleep(2000);
  job = await (await fetch(\`/jobs/\${jobId}\`)).json();
} while (job.status === "queued" || job.status === "running");`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Lưu lượng tăng 10 lần trong 1 phút, API làm việc nặng bị timeout. Bạn làm gì?</b> Tách phần nặng ra hàng đợi + worker, API trả 202 và
          endpoint trạng thái; autoscale worker theo độ dài/tuổi hàng đợi có trần; giới hạn hàng đợi và trả 503 + Retry-After khi đầy.
        </li>
        <li>
          <b>Vì sao autoscale theo CPU không đủ cho đợt tăng đột ngột?</b> CPU kịch 100% thì không cho biết thiếu bao nhiêu; HPA tăng từng bước,
          pod mới cần thời gian khởi động; trong lúc đó request đã timeout và retry làm tải tăng thêm.
        </li>
        <li>
          <b>Hàng đợi có làm hệ thống chịu được tải cao mãi không?</b> Không: nó chỉ hấp thụ đợt ngắn. Tải trung bình vượt năng lực thì hàng đợi
          dài vô hạn; cần scale, giới hạn và từ chối.
        </li>
      </ul>
      <p>
        Xem thêm: <a href="#/lesson/message-queue">Message queue</a>, <a href="#/lesson/k8s-ingress-hpa">Ingress & HPA</a>,{' '}
        <a href="#/lesson/rate-limiting">Rate limiting</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'load-leveling',
  section: 'scale',
  order: 730,
  level: 'Middle',
  title: 'Queue-based load leveling',
  short: 'Load leveling',
  summary: 'Đặt hàng đợi trước phần xử lý nặng để hấp thụ lưu lượng đột biến, worker tự scale theo độ dài hàng đợi.',
  code: [
    { name: 'api', lang: 'go', source: '', variants: API, caption: 'API: đồng bộ (cũ) và 202 + hàng đợi (mới)' },
    { name: 'worker', lang: 'go', source: '', variants: WORKER, caption: 'Worker kéo việc' },
    { name: 'keda.yaml', lang: 'yaml', source: KEDA, caption: 'KEDA ScaledObject' },
  ],
  inputs: [
    { key: 'queue', label: 'Có hàng đợi', type: 'toggle', hint: 'Tắt: API tự render PDF trong request' },
    { key: 'autoscale', label: 'Autoscale', type: 'toggle', hint: 'Có hàng đợi: KEDA theo độ dài; không: HPA theo CPU' },
  ],
  defaults: { queue: true, autoscale: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Client · yêu cầu' },
    { tone: 'net', label: 'API' },
    { tone: 'dns', label: 'Hàng đợi · độ dài' },
    { tone: 'ok', label: 'Worker · việc xử lý xong' },
    { tone: 'danger', label: 'Timeout · 503 · retry' },
    { tone: 'muted', label: 'Yêu cầu tới (khung)' },
  ],
};

export default lesson;
