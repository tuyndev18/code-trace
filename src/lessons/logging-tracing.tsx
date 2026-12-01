import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Svc = 'gw' | 'order' | 'pay';
type Slow = 'payment' | 'db' | 'none';
type Where = 'in' | 'gw-order' | 'order-db' | 'order-pay' | 'pay-bank' | 'pay-db' | 'pay-order' | 'order-gw' | 'export';

interface Span {
  key: string;
  id: string;
  parent: string | null;
  trace: string;
  svc: Svc | 'db' | 'bank';
  name: string;
  start: number;
  end: number | null;
}

interface LogLine {
  svc: Svc;
  lvl: 'info' | 'warn';
  msg: string;
  trace: string;
}

interface SvcState {
  trace: string;
  span: string;
  parent: string;
  note: string;
  tone: Tone;
}

interface S {
  clock: number;
  spans: Span[];
  logs: LogLine[];
  logView: 'stdout' | 'loki' | 'search' | 'sampling';
  svc: Record<Svc, SvcState>;
  pkt: { key: string; at: Where; layers: PacketLayer[] } | null;
  wf: 'hidden' | 'full';
  hlSpan: string | null;
  active: string[];
}

const ROOT_TRACE = '5c1e9a7d3f2b4c6e8a0d1f3b5c7e9a24';
const ORDER_TRACE = 'a03f6c21d9e84b57b1c0f2e3d4a5b697';
const PAY_TRACE = 'e71b0d4c8a2f4e69903b7c5a1d2e8f40';
const SP = { A: 'b7ad6b7169203331', B: 'c3d48e1f0a9b2c7d', C: '9e02b4a17c3d5f68', D: 'f41a7e0c2b9d3856', E: '6d7c19f0e2a84b35', F: '28b5d3c0a7e1f964' };
const sh = (id: string) => `${id.slice(0, 4)}…`;

const SVC_TONE: Record<Span['svc'], Tone> = { gw: 'net', order: 'app', pay: 'dns', db: 'hw', bank: 'kernel' };
const SVC_NAME: Record<Svc, string> = { gw: 'gateway', order: 'order', pay: 'payment' };

/* ---------------- Code ---------------- */

const ORDER: CodeFile['variants'] = {
  go: {
    file: 'order.go',
    source: `// order.go (net/http + slog JSON + OpenTelemetry)
// slog handler gắn trace vào MỌI dòng log: đọc span từ ctx «logger»
type traceHandler struct{ slog.Handler } «logger»
func (h traceHandler) Handle(ctx context.Context, r slog.Record) error { «logger»
	if sc := trace.SpanContextFromContext(ctx); sc.IsValid() { «mixin»
		r.AddAttrs(slog.String("trace_id", sc.TraceID().String()), slog.String("span_id", sc.SpanID().String())) «mixin»
	} «mixin»
	return h.Handler.Handle(ctx, r) «logger»
}
var logger = slog.New(traceHandler{slog.NewJSONHandler(os.Stdout, nil)}) «logger»

func createOrder(w http.ResponseWriter, r *http.Request) { «handler»
	ctx := r.Context() // otelhttp.NewHandler đã đọc header traceparent, mở span con của gateway «handler»
	var items int; var total int64
	db.QueryRow(ctx, "SELECT count(*), sum(price) FROM cart_items WHERE user_id = $1", userID(r)).Scan(&items, &total) «query»
	logger.InfoContext(ctx, "cart loaded", "user_id", userID(r), "items", items) «log»

	body, _ := json.Marshal(map[string]any{"user_id": userID(r), "amount": total}) «call»
	req, _ := http.NewRequestWithContext(ctx, "POST", "http://payment:8080/payments", bytes.NewReader(body)) «call»
	otel.GetTextMapPropagator().Inject(ctx, propagation.HeaderCarrier(req.Header)) // Traceparent: "00-…" «inject»
	pay, err := http.DefaultClient.Do(req) «call»
	if err != nil { http.Error(w, "payment failed", 502); return }
	logger.InfoContext(ctx, "order placed", "status", pay.StatusCode) «done»
	w.WriteHeader(http.StatusCreated) «done»
}
`,
  },
  node: {
    file: 'order-service.ts',
    source: `// order-service.ts (Express + pino + OpenTelemetry)
import pino from "pino";
import { trace, context, propagation } from "@opentelemetry/api";
const logger = pino({ «logger»
  mixin() {                          // gắn trace vào MỌI dòng log «logger,mixin»
    const ctx = trace.getActiveSpan()?.spanContext(); «mixin»
    return ctx ? { trace_id: ctx.traceId, span_id: ctx.spanId } : {}; «mixin»
  }, «logger»
}); «logger»

app.post("/orders", async (req, res) => { «handler»
  // auto-instrumentation đã đọc header traceparent, mở span con của gateway «handler»
  const cart = await db.query("SELECT * FROM cart_items WHERE user_id = $1", [req.user.id]); «query»
  logger.info({ user_id: req.user.id, items: cart.rowCount }, "cart loaded"); «log»

  const headers: Record<string, string> = { "content-type": "application/json" }; «inject»
  propagation.inject(context.active(), headers);   // headers.traceparent = "00-…" «inject»
  const pay = await fetch("http://payment:8080/payments", { «call»
    method: "POST", headers, «call»
    body: JSON.stringify({ user_id: req.user.id, amount: total(cart.rows) }), «call»
  }); «call»
  logger.info({ status: pay.status }, "order placed"); «done»
  res.status(201).json({ ok: true }); «done»
});
`,
  },
  java: {
    file: 'OrderController.java',
    source: `// OrderController.java (Spring Boot + SLF4J/Logback JSON + OpenTelemetry)
// OTel Java agent đặt trace_id, span_id vào MDC; logback.xml dùng «logger,mixin»
// LogstashEncoder in kèm MDC → MỌI dòng log tự có trace_id «logger,mixin»
@RestController
class OrderController {
  private static final Logger log = LoggerFactory.getLogger(OrderController.class); «logger»
  private final JdbcTemplate jdbc;
  private final RestClient http;
  OrderController(JdbcTemplate jdbc, RestClient.Builder http) { this.jdbc = jdbc; this.http = http.build(); }

  @PostMapping("/orders") // agent đã đọc header traceparent, mở span con của gateway «handler»
  ResponseEntity<?> create(@AuthenticationPrincipal AppUser user) { «handler»
    var cart = jdbc.queryForList("SELECT * FROM cart_items WHERE user_id = ?", user.id()); «query»
    log.atInfo().addKeyValue("user_id", user.id()).addKeyValue("items", cart.size()).log("cart loaded"); «log»

    var headers = new HttpHeaders(); «inject»
    GlobalOpenTelemetry.getPropagators().getTextMapPropagator() «inject»
        .inject(Context.current(), headers, HttpHeaders::set); // traceparent: 00-… «inject»
    var pay = http.post().uri("http://payment:8080/payments").headers(h -> h.addAll(headers)) «call»
        .body(Map.of("user_id", user.id(), "amount", total(cart))) «call»
        .retrieve().toBodilessEntity(); «call»
    log.atInfo().addKeyValue("status", pay.getStatusCode().value()).log("order placed"); «done»
    return ResponseEntity.status(201).body(Map.of("ok", true)); «done»
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs (ASP.NET Core + log JSON + OpenTelemetry)
builder.Logging.AddJsonConsole(o => o.IncludeScopes = true); «logger»
builder.Logging.Configure(o => o.ActivityTrackingOptions = // gắn trace vào MỌI dòng log «logger,mixin»
    ActivityTrackingOptions.TraceId | ActivityTrackingOptions.SpanId); «mixin»
var app = builder.Build();

app.MapPost("/orders", async (ClaimsPrincipal user, NpgsqlDataSource db, HttpClient http, ILogger<Program> log) => { «handler»
    // AspNetCore instrumentation đã đọc header traceparent, mở span con của gateway «handler»
    var userId = long.Parse(user.FindFirst("sub")!.Value);
    await using var conn = await db.OpenConnectionAsync();
    var cart = (await conn.QueryAsync<CartItem>("SELECT * FROM cart_items WHERE user_id = @userId", new { userId })).ToList(); «query»
    log.LogInformation("cart loaded {user_id} {items}", userId, cart.Count); «log»

    var req = new HttpRequestMessage(HttpMethod.Post, "http://payment:8080/payments") { «call»
        Content = JsonContent.Create(new { user_id = userId, amount = cart.Sum(i => i.Price) }) }; «call»
    Propagators.DefaultTextMapPropagator.Inject( «inject»
        new PropagationContext(Activity.Current!.Context, Baggage.Current), req.Headers, «inject»
        (h, k, v) => h.TryAddWithoutValidation(k, v)); // traceparent: 00-… «inject»
    var pay = await http.SendAsync(req); «call»
    log.LogInformation("order placed {status}", (int)pay.StatusCode); «done»
    return Results.Created("/orders", new { ok = true }); «done»
});
`,
  },
  rust: {
    file: 'order.rs',
    source: `// order.rs (axum + tracing JSON + OpenTelemetry)
// span có field trace_id/span_id; fmt::layer().json().with_current_span(true) «logger»
// in field của span hiện tại vào MỌI dòng log «logger»
#[tracing::instrument(skip_all, fields(trace_id, span_id))] «logger»
async fn create_order(State(app): State<App>, headers: HeaderMap, user: User) -> StatusCode { «handler»
    // đọc header traceparent, đặt làm cha của span hiện tại «handler»
    let parent = global::get_text_map_propagator(|p| p.extract(&HeaderExtractor(&headers))); «handler»
    Span::current().set_parent(parent); «handler»
    let sc = Span::current().context().span().span_context().clone(); «mixin»
    Span::current().record("trace_id", sc.trace_id().to_string()).record("span_id", sc.span_id().to_string()); «mixin»

    let cart: Vec<CartItem> = sqlx::query_as("SELECT * FROM cart_items WHERE user_id = $1") «query»
        .bind(user.id).fetch_all(&app.db).await.unwrap(); «query»
    tracing::info!(user_id = user.id, items = cart.len(), "cart loaded"); «log»

    let mut req = app.http.post("http://payment:8080/payments") «call»
        .json(&json!({ "user_id": user.id, "amount": total(&cart) })).build().unwrap(); «call»
    global::get_text_map_propagator(|p| «inject»
        p.inject_context(&Span::current().context(), &mut HeaderInjector(req.headers_mut()))); // traceparent «inject»
    let pay = app.http.execute(req).await.unwrap(); «call»
    tracing::info!(status = pay.status().as_u16(), "order placed"); «done»
    StatusCode::CREATED «done»
}
`,
  },
};

const TRACING: CodeFile['variants'] = {
  go: {
    file: 'tracing.go',
    source: `// tracing.go: gọi ĐẦU TIÊN trong main(), trước khi tạo server «init»
func initTracing(ctx context.Context) (*sdktrace.TracerProvider, error) { «init»
	exp, err := otlptracehttp.New(ctx, «export»
		otlptracehttp.WithEndpointURL("http://otel-collector:4318/v1/traces")) «export»
	if err != nil { return nil, err }
	tp := sdktrace.NewTracerProvider( «sdk»
		sdktrace.WithBatcher(exp), // gửi theo lô, chạy nền «sdk,export»
		sdktrace.WithResource(resource.NewSchemaless(semconv.ServiceName("order-service"))), «sdk»
		sdktrace.WithSampler(sdktrace.ParentBased( «sdk,sampler»
			sdktrace.TraceIDRatioBased(0.1))), // span gốc: giữ 10%; span con: theo cha «sdk,sampler»
	) «sdk»
	otel.SetTracerProvider(tp) «sdk»
	otel.SetTextMapPropagator(propagation.TraceContext{}) // W3C traceparent «sdk»
	return tp, nil
}
// Go không có auto-instrumentation kiểu agent: bọc từng thư viện «auto»
//   otelhttp.NewHandler(mux, "order")  ·  otelhttp.NewTransport(...)  ·  otelpgx.NewTracer() «auto»
`,
  },
  node: {
    file: 'tracing.ts',
    source: `// tracing.ts: nạp TRƯỚC code app:  node --import ./tracing.js server.js «init»
import { NodeSDK } from "@opentelemetry/sdk-node";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { ParentBasedSampler, TraceIdRatioBasedSampler } from "@opentelemetry/sdk-trace-base";

new NodeSDK({ «sdk»
  serviceName: process.env.OTEL_SERVICE_NAME,          // "order-service" «sdk»
  traceExporter: new OTLPTraceExporter({ «sdk,export»
    url: "http://otel-collector:4318/v1/traces",       // gửi theo lô, chạy nền «sdk,export»
  }), «sdk,export»
  sampler: new ParentBasedSampler({ «sdk,sampler»
    root: new TraceIdRatioBasedSampler(0.1),           // span gốc: giữ 10% «sdk,sampler»
  }),                                                  // span con: theo cha «sdk,sampler»
  instrumentations: [getNodeAutoInstrumentations()],   // http, express, pg, fetch «sdk,auto»
}).start(); «sdk»
`,
  },
  java: {
    file: 'TracingConfig.java',
    source: `// TracingConfig.java. Cách phổ biến nhất KHÔNG sửa code, chỉ gắn agent: «init»
//   java -javaagent:opentelemetry-javaagent.jar -jar order-service.jar «init,auto»
//   agent tự instrument Spring MVC, JDBC, RestClient, Kafka… «auto»
// Cách tự dựng SDK (khi không dùng agent):
@Configuration
class TracingConfig {
  @Bean
  OpenTelemetry openTelemetry() { «sdk»
    var exporter = OtlpHttpSpanExporter.builder() «sdk,export»
        .setEndpoint("http://otel-collector:4318/v1/traces").build(); «sdk,export»
    var tracerProvider = SdkTracerProvider.builder() «sdk»
        .setResource(Resource.getDefault().merge(Resource.create( «sdk»
            Attributes.of(AttributeKey.stringKey("service.name"), "order-service")))) «sdk»
        .addSpanProcessor(BatchSpanProcessor.builder(exporter).build()) // theo lô, chạy nền «sdk,export»
        .setSampler(Sampler.parentBased(Sampler.traceIdRatioBased(0.1))) // gốc 10%, con theo cha «sdk,sampler»
        .build(); «sdk»
    return OpenTelemetrySdk.builder().setTracerProvider(tracerProvider) «sdk»
        .setPropagators(ContextPropagators.create(W3CTraceContextPropagator.getInstance())) «sdk»
        .buildAndRegisterGlobal(); «sdk»
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: đăng ký OpenTelemetry TRƯỚC khi Build() app «init»
var builder = WebApplication.CreateBuilder(args); «init»
builder.Services.AddOpenTelemetry() «sdk»
    .ConfigureResource(r => r.AddService("order-service")) «sdk»
    .WithTracing(t => t «sdk»
        .AddAspNetCoreInstrumentation()      // request vào «sdk,auto»
        .AddHttpClientInstrumentation()      // HTTP ra (tự gắn traceparent) «sdk,auto»
        .AddNpgsql()                         // query Postgres «sdk,auto»
        .SetSampler(new ParentBasedSampler(new TraceIdRatioBasedSampler(0.1))) // gốc 10%, con theo cha «sdk,sampler»
        .AddOtlpExporter(o => { «sdk,export»
            o.Endpoint = new Uri("http://otel-collector:4318/v1/traces"); «sdk,export»
            o.Protocol = OtlpExportProtocol.HttpProtobuf; // gửi theo lô, chạy nền «sdk,export»
        })); «sdk,export»
`,
  },
  rust: {
    file: 'tracing.rs',
    source: `// tracing.rs: gọi ĐẦU TIÊN trong main() «init»
fn init_tracing() -> anyhow::Result<()> { «init»
    let exporter = opentelemetry_otlp::SpanExporter::builder() «sdk,export»
        .with_http().with_endpoint("http://otel-collector:4318/v1/traces").build()?; «sdk,export»
    let provider = SdkTracerProvider::builder() «sdk»
        .with_batch_exporter(exporter) // gửi theo lô, chạy nền «sdk,export»
        .with_sampler(Sampler::ParentBased(Box::new(Sampler::TraceIdRatioBased(0.1)))) // gốc 10%, con theo cha «sdk,sampler»
        .with_resource(Resource::builder().with_service_name("order-service").build()) «sdk»
        .build(); «sdk»
    global::set_text_map_propagator(TraceContextPropagator::new()); «sdk»
    let tracer = provider.tracer("order-service"); «sdk»
    global::set_tracer_provider(provider); «sdk»
    tracing_subscriber::registry() «sdk,auto»
        .with(tracing_opentelemetry::layer().with_tracer(tracer)) // span của tracing → span OTel «sdk,auto»
        .with(tracing_subscriber::fmt::layer().json().with_current_span(true)) // log JSON «sdk,auto»
        .init(); «sdk»
    Ok(())
}
`,
  },
};

const OBS_TXT = `# Header W3C Trace Context đi kèm mỗi lời gọi HTTP
traceparent: 00-5c1e9a7d3f2b4c6e8a0d1f3b5c7e9a24-b7ad6b7169203331-01
#  00          version
#  5c1e…9a24   trace-id: 16 byte, giữ nguyên suốt request
#  b7ad…3331   parent-id: span-id của bên gọi
#  01          flags: sampled = được ghi lại

# Một dòng log JSON (pino) của order-service
{"level":30,"time":1732870923120,"service":"order-service",
 "trace_id":"5c1e9a7d3f2b4c6e8a0d1f3b5c7e9a24","span_id":"c3d48e1f0a9b2c7d",
 "user_id":42,"items":3,"msg":"cart loaded"}

# Fluent Bit: đọc stdout container, gắn label, đẩy lên Loki
[INPUT]
    Name   tail
    Path   /var/log/containers/*.log
[OUTPUT]
    Name   loki
    Match  *
    Labels app=$kubernetes['labels']['app'], env=prod

# LogQL: mọi log của MỘT request, qua mọi service
{env="prod"} | json | trace_id="5c1e9a7d3f2b4c6e8a0d1f3b5c7e9a24"

# LogQL: log cảnh báo/lỗi của payment-service
{app="payment-service"} | json | level >= 40
`;

/* ---------------- Build ---------------- */

function build(inputs: Record<string, unknown>) {
  const prop = inputs.propagate !== false;
  const slow = (['payment', 'db', 'none'].includes(String(inputs.slow)) ? inputs.slow : 'payment') as Slow;

  // Mốc thời gian (ms tính từ lúc gateway nhận request)
  const dC = slow === 'db' ? 920 : 12;
  const dE = slow === 'payment' ? 1850 : 140;
  const tB = 4;
  const tC = 6;
  const cEnd = tC + dC;
  const tD = cEnd + 4;
  const tE = tD + 3;
  const eEnd = tE + dE;
  const tF = eEnd + 2;
  const fEnd = tF + 6;
  const dEnd = fEnd + 2;
  const bEnd = dEnd + 3;
  const aEnd = bEnd + 2;

  const orderTrace = prop ? ROOT_TRACE : ORDER_TRACE;
  const payTrace = prop ? ROOT_TRACE : PAY_TRACE;
  const slowKey = slow === 'payment' ? 'E' : slow === 'db' ? 'C' : null;

  const idle: SvcState = { trace: '', span: '', parent: '', note: 'chờ request', tone: 'muted' };
  const r = recorder<S>({
    clock: 0,
    spans: [],
    logs: [],
    logView: 'stdout',
    svc: { gw: { ...idle }, order: { ...idle }, pay: { ...idle } },
    pkt: null,
    wf: 'hidden',
    hlSpan: null,
    active: [],
  });
  const s = r.state;
  const span = (key: keyof typeof SP, trace: string, parent: string | null, svc: Span['svc'], name: string, start: number) =>
    s.spans.push({ key, id: SP[key], parent, trace, svc, name, start, end: null });
  const end = (key: string, t: number) => {
    const sp = s.spans.find((x) => x.key === key);
    if (sp) sp.end = t;
  };
  const tp = (parent: string): PacketLayer =>
    prop ? { text: `traceparent 00-${ROOT_TRACE.slice(0, 4)}…-${parent.slice(0, 4)}…-01`, tone: 'dns' } : { text: 'không có traceparent', tone: 'danger' };

  /* ---------- 1. Bối cảnh ---------- */
  r.step(
    {
      title: 'Một request, bốn chặng: tìm chỗ chậm ở đâu?',
      note: (
        <>
          <p>
            Người dùng bấm "Thanh toán": <code>POST /checkout</code> đi qua <b>gateway</b> → <b>order-service</b> (đọc giỏ hàng trong DB) →{' '}
            <b>payment-service</b> (gọi ngân hàng, ghi DB). Dashboard metrics báo p99 của <code>/checkout</code> tăng vọt (bài{' '}
            <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a>), nhưng không nói <b>service nào</b>, <b>request nào</b>, <b>vì
            sao</b>.
          </p>
          <p>
            Bài này theo một request cụ thể với hai công cụ: <b>log có cấu trúc</b> mang chung một id, và <b>distributed trace</b> ghép các
            đoạn thời gian của mọi service thành một bức tranh.
          </p>
        </>
      ),
      code: 'tracing:@init',
      log: log.os('3 services up · otel-collector:4318 · loki:3100 · tempo:3200'),
    },
    () => {
      s.active = ['gw', 'order', 'pay', 'db', 'bank'];
    },
  );

  r.step(
    {
      title: 'Nạp OpenTelemetry trước code app',
      note: (
        <>
          <p>
            Mỗi service khởi tạo OpenTelemetry SDK trước code app (Node: <code>node --import ./tracing.js</code>; Java:{' '}
            <code>-javaagent</code>; .NET: <code>AddOpenTelemetry()</code>; Go/Rust: gọi hàm init đầu <code>main</code>). Instrumentation
            bọc thư viện HTTP server, HTTP client, driver DB: mỗi request vào, mỗi query DB, mỗi lời gọi HTTP ra đều thành một{' '}
            <b>span</b> (tên, thời điểm bắt đầu, kết thúc, attributes) mà bạn không phải sửa code nghiệp vụ. Java agent và Node làm việc
            này tự động; Go/Rust phải bọc từng thư viện (otelhttp, otelpgx, tracing-opentelemetry).
          </p>
          <p>
            Span được gửi <b>theo lô, chạy nền</b> tới OTel Collector, nên không làm request chậm đi. Collector chuyển tiếp sang Tempo,
            Jaeger hoặc dịch vụ SaaS.
          </p>
        </>
      ),
      code: 'tracing:@sdk',
      log: log.app('otel: auto-instrumentations loaded (http, express, pg, undici)'),
    },
    () => {
      s.active = ['gw', 'order', 'pay'];
    },
  );

  /* ---------- 2. Request đi xuống ---------- */
  r.step(
    {
      title: 'Gateway nhận request: sinh trace_id, mở span gốc',
      note: (
        <>
          <p>
            Request đến từ trình duyệt không có header <code>traceparent</code>, nên gateway là <b>điểm bắt đầu</b> của trace. Nó sinh{' '}
            <code>trace_id</code> ngẫu nhiên 16 byte (<code>{sh(ROOT_TRACE)}</code>) và mở <b>span gốc</b> <code>{sh(SP.A)}</code> không có
            cha.
          </p>
          <p>
            Dòng log đầu tiên đã mang <code>trace_id</code>. Nhiều hệ thống còn trả nó về client trong header (<code>x-request-id</code>) để
            khi khách báo lỗi, đội hỗ trợ có ngay id để tra.
          </p>
        </>
      ),
      code: 'traceparent.txt:1-6',
      log: [log.net('client → gateway: POST /checkout'), log.app(`gateway: trace ${sh(ROOT_TRACE)} span ${sh(SP.A)} (root)`)],
    },
    () => {
      span('A', ROOT_TRACE, null, 'gw', 'POST /checkout', 0);
      s.svc.gw = { trace: ROOT_TRACE, span: SP.A, parent: '', note: 'span gốc', tone: 'net' };
      s.logs.push({ svc: 'gw', lvl: 'info', msg: 'request received /checkout', trace: ROOT_TRACE });
      s.pkt = { key: 'in', at: 'in', layers: [{ text: 'POST /checkout', tone: 'app' }] };
      s.active = ['gw'];
    },
  );

  r.step(
    {
      title: prop ? 'Gọi order-service: gắn header traceparent' : 'Gọi order-service: header traceparent bị mất',
      note: prop ? (
        <>
          <p>
            Trước khi gọi sang order-service, SDK <b>inject</b> ngữ cảnh hiện tại vào header:{' '}
            <code>
              traceparent: 00-{sh(ROOT_TRACE)}-{sh(SP.A)}-01
            </code>
            . Hai thông tin quan trọng: <b>trace_id</b> (request này là ai) và <b>parent-id</b> (span nào đang gọi).
          </p>
          <p>
            Đây là <b>context propagation</b>: thứ duy nhất nối các service lại với nhau. Không có nó, mỗi service chỉ thấy một mảnh rời.
          </p>
        </>
      ) : (
        <>
          <p>
            Inputs đang tắt propagation. Trong thực tế chuyện này xảy ra khi: một service dùng HTTP client không được instrument, một proxy
            cũ <b>xoá header lạ</b>, code tự tạo request mới mà quên copy header, hoặc gửi qua queue mà không đặt context vào message
            headers.
          </p>
          <p>Request vẫn chạy bình thường. Không ai nhận ra cho tới lúc cần trace.</p>
        </>
      ),
      code: prop ? 'order:@inject' : 'traceparent.txt:2',
      log: prop ? log.net(`gateway → order: traceparent 00-${sh(ROOT_TRACE)}-${sh(SP.A)}-01`) : log.warn('gateway → order: (không có traceparent)'),
    },
    () => {
      s.clock = tB;
      s.pkt = { key: 'go', at: 'gw-order', layers: [{ text: 'POST /orders', tone: 'app' }, tp(SP.A)] };
      s.active = ['gw', 'order'];
    },
  );

  r.step(
    {
      title: prop ? 'Order-service: span con, cùng trace_id' : 'Order-service: không thấy header → mở trace MỚI',
      note: prop ? (
        <>
          <p>
            Instrumentation của HTTP server <b>extract</b> header, rồi mở span <code>{sh(SP.B)}</code> với <b>parent = {sh(SP.A)}</b> và
            giữ nguyên <code>trace_id</code>. Từ giờ mọi thứ order-service làm trong request này đều thuộc cùng trace.
          </p>
          <p>
            Logger được cấu hình đọc span đang active (pino <code>mixin()</code>, slog handler, MDC của Logback, ActivityTrackingOptions của .NET), nên mọi dòng log tự có <code>trace_id</code> và <code>span_id</code>{' '}
            mà dev không phải truyền tay.
          </p>
        </>
      ) : (
        <p>
          Không có <code>traceparent</code>, SDK coi đây là request mới từ bên ngoài: sinh <code>trace_id</code> khác (
          <code>{sh(ORDER_TRACE)}</code>), span <code>{sh(SP.B)}</code> không có cha. Log của order-service mang id này, không khớp với log của
          gateway.
        </p>
      ),
      code: 'order:@logger,@handler',
      log: log.app(`order: trace ${sh(orderTrace)} span ${sh(SP.B)} parent ${prop ? sh(SP.A) : '—'}`),
    },
    () => {
      span('B', orderTrace, prop ? SP.A : null, 'order', 'POST /orders', tB);
      s.svc.order = { trace: orderTrace, span: SP.B, parent: prop ? SP.A : '', note: prop ? 'span con' : 'trace mới!', tone: prop ? 'app' : 'danger' };
      s.pkt = null;
      s.active = ['order'];
    },
  );

  r.step(
    {
      title: slow === 'db' ? `Query giỏ hàng: ${dC}ms (thiếu index!)` : `Query giỏ hàng: ${dC}ms`,
      note: (
        <>
          <p>
            Instrumentation của driver Postgres mở span con <code>{sh(SP.C)}</code> cho câu SELECT, kèm attributes{' '}
            <code>db.system=postgresql</code>, <code>db.statement</code> (đã che tham số). Xong thì log <code>"cart loaded"</code>.
          </p>
          {slow === 'db' ? (
            <p>
              Lần này query mất <b>{dC}ms</b>: bảng <code>cart_items</code> vừa lớn lên và thiếu index trên <code>user_id</code>, Postgres phải
              quét toàn bảng (xem bài <a href="#/lesson/indexing">Index</a>). Log ghi thêm cảnh báo slow query.
            </p>
          ) : (
            <p>Query có index, mất {dC}ms. Bình thường.</p>
          )}
        </>
      ),
      code: 'order:@query,@log',
      log: slow === 'db' ? log.warn(`order: slow query cart_items ${dC}ms`) : log.app(`order: cart loaded (${dC}ms)`),
    },
    () => {
      s.clock = cEnd;
      span('C', orderTrace, SP.B, 'db', 'SELECT cart_items', tC);
      end('C', cEnd);
      if (slow === 'db') s.logs.push({ svc: 'order', lvl: 'warn', msg: `slow query ${dC}ms cart_items`, trace: orderTrace });
      s.logs.push({ svc: 'order', lvl: 'info', msg: 'cart loaded items=3', trace: orderTrace });
      s.pkt = { key: 'odb', at: 'order-db', layers: [{ text: 'SELECT cart_items', tone: 'hw' }] };
      s.active = ['order', 'db'];
    },
  );

  r.step(
    {
      title: 'Order gọi payment-service, chuyền tiếp context',
      note: prop ? (
        <p>
          Propagator <code>inject()</code> ghi <code>traceparent</code> vào header. Lần này <b>parent-id = {sh(SP.B)}</b>, span
          của order: trace_id không đổi, chỉ có "ai là cha" thay đổi theo từng chặng. Nhờ đó backend tracing dựng lại được cây cha–con.
        </p>
      ) : (
        <p>
          Order-service gắn header đúng cách, nhưng nó đang ở trong trace sai (<code>{sh(ORDER_TRACE)}</code>). Và để minh hoạ, giả sử
          payment-service cũng đứng sau một proxy xoá header: payment sẽ mở thêm một trace thứ ba.
        </p>
      ),
      code: 'order:@inject,@call',
      log: prop ? log.net(`order → payment: traceparent 00-${sh(ROOT_TRACE)}-${sh(SP.B)}-01`) : log.warn('order → payment: header bị proxy xoá'),
    },
    () => {
      s.clock = tD;
      s.pkt = { key: 'op', at: 'order-pay', layers: [{ text: 'POST /payments', tone: 'app' }, tp(SP.B)] };
      s.active = ['order', 'pay'];
    },
  );

  r.step(
    {
      title: slow === 'payment' ? `Payment gọi ngân hàng: ${dE}ms (chậm!)` : `Payment gọi ngân hàng: ${dE}ms`,
      note: (
        <>
          <p>
            Payment mở span <code>{sh(SP.D)}</code> (cha: <code>{prop ? sh(SP.B) : '—'}</code>), rồi gọi API ngân hàng: span client{' '}
            <code>{sh(SP.E)}</code> với <code>http.url</code>, <code>http.status_code</code>.
          </p>
          {slow === 'payment' ? (
            <p>
              Ngân hàng phản hồi sau <b>{dE}ms</b> (bình thường ~140ms). Code ghi log cảnh báo kèm <code>duration_ms</code>. Một dòng log JSON
              như vậy có thể lọc, đếm, vẽ biểu đồ; một dòng <code>"bank slow!!"</code> dạng chữ tự do thì không.
            </p>
          ) : (
            <p>Ngân hàng trả lời trong {dE}ms. Bình thường.</p>
          )}
        </>
      ),
      code: 'tracing:@auto',
      log: slow === 'payment' ? log.warn(`payment: bank API slow ${dE}ms`) : log.app(`payment: bank charge ok (${dE}ms)`),
    },
    () => {
      span('D', payTrace, prop ? SP.B : null, 'pay', 'POST /payments', tD);
      s.svc.pay = { trace: payTrace, span: SP.D, parent: prop ? SP.B : '', note: prop ? 'span con' : 'trace mới!', tone: prop ? 'dns' : 'danger' };
      span('E', payTrace, SP.D, 'bank', 'POST bank /charge', tE);
      end('E', eEnd);
      s.clock = eEnd;
      s.logs.push(
        slow === 'payment'
          ? { svc: 'pay', lvl: 'warn', msg: `bank slow duration_ms=${dE}`, trace: payTrace }
          : { svc: 'pay', lvl: 'info', msg: `bank charge ok ${dE}ms`, trace: payTrace },
      );
      s.pkt = { key: 'pb', at: 'pay-bank', layers: [{ text: 'POST /charge', tone: 'kernel' }] };
      s.active = ['pay', 'bank'];
    },
  );

  r.step(
    {
      title: 'Payment ghi DB, trả kết quả ngược lên',
      note: (
        <>
          <p>
            Span <code>{sh(SP.F)}</code> cho câu <code>INSERT payments</code> (6ms). Rồi lần lượt từng span <b>kết thúc</b> khi response đi
            ngược lên: payment → order → gateway. Mỗi span ghi lại thời điểm kết thúc, và status (OK hoặc ERROR kèm exception).
          </p>
          <p>Gateway log dòng cuối: status 201, tổng {aEnd}ms.</p>
        </>
      ),
      code: 'order:@done',
      log: [log.app('payment: payment saved'), log.app(`gateway: 201 in ${aEnd}ms`)],
    },
    () => {
      span('F', payTrace, SP.D, 'db', 'INSERT payments', tF);
      end('F', fEnd);
      end('D', dEnd);
      end('B', bEnd);
      end('A', aEnd);
      s.clock = aEnd;
      s.logs.push({ svc: 'pay', lvl: 'info', msg: 'payment saved', trace: payTrace });
      s.logs.push({ svc: 'order', lvl: 'info', msg: 'order placed status=201', trace: orderTrace });
      s.logs.push({ svc: 'gw', lvl: 'info', msg: `201 duration_ms=${aEnd}`, trace: ROOT_TRACE });
      s.pkt = { key: 'back', at: 'order-gw', layers: [{ text: '201 Created', tone: 'ok' }] };
      s.svc.gw.note = `xong ${aEnd}ms`;
      s.svc.order.note = 'xong';
      s.svc.pay.note = 'xong';
      s.active = ['gw', 'order', 'pay'];
    },
  );

  /* ---------- 3. Log ---------- */
  r.step(
    {
      title: 'Log đang nằm rải rác ở stdout của từng container',
      note: (
        <>
          <p>
            Mỗi service chỉ ghi log ra <b>stdout</b>, một JSON mỗi dòng (bảng bên dưới). Không ghi file, không tự gửi đi đâu: đó là việc
            của hạ tầng (12-factor app). Có 3 service × 10 pod: <code>kubectl logs</code> từng pod để tìm một request là vô vọng.
          </p>
          <p>
            Vì log là JSON có field rõ ràng (<code>level</code>, <code>msg</code>, <code>trace_id</code>, <code>user_id</code>), máy có thể
            lọc chính xác thay vì <code>grep</code> mò chữ.
          </p>
        </>
      ),
      code: 'traceparent.txt:8-11',
      log: log.os('containers: 3 stdout streams'),
    },
    () => {
      s.pkt = null;
      s.logView = 'stdout';
      s.active = ['logs'];
    },
  );

  r.step(
    {
      title: 'Fluent Bit gom log về Loki',
      note: (
        <>
          <p>
            Một agent (Fluent Bit, Grafana Alloy, Vector) chạy trên mỗi node dưới dạng DaemonSet, <b>tail</b> file log của container, gắn label (
            <code>app</code>, <code>env</code>, <code>pod</code>) rồi đẩy lên <b>Loki</b> (hoặc Elasticsearch trong bộ ELK).
          </p>
          <p>
            Khác biệt lớn: <b>Loki chỉ đánh index theo label</b> và nén phần nội dung, nên rẻ; tìm theo nội dung là quét (song song). ELK đánh
            index toàn văn từng field nên tìm gì cũng nhanh nhưng tốn đĩa và RAM hơn nhiều. Với Loki, <code>trace_id</code> nằm trong nội
            dung, <b>không</b> làm label (cardinality quá cao).
          </p>
        </>
      ),
      code: 'traceparent.txt:13-20',
      log: log.net('fluent-bit → loki: push 7 lines {app, env}'),
    },
    () => {
      s.logView = 'loki';
      s.active = ['logs'];
    },
  );

  const matched = s.logs.filter((l) => l.trace === ROOT_TRACE).length;
  r.step(
    {
      title: prop ? 'Tìm mọi log của request này bằng trace_id' : 'Tìm theo trace_id: chỉ ra log của gateway',
      note: prop ? (
        <>
          <p>
            Khách báo lỗi kèm id <code>{sh(ROOT_TRACE)}</code>. Câu LogQL chọn stream theo label, parse JSON, rồi lọc theo field{' '}
            <code>trace_id</code>: ra đủ <b>{matched}</b> dòng của cả ba service, đúng thứ tự thời gian. Đây là sức mạnh của "một id chạy
            xuyên suốt".
          </p>
          <p>Log cho biết <b>chuyện gì</b> đã xảy ra. Nhưng thời gian bị tiêu ở đâu, chồng lên nhau thế nào, thì phải nhìn trace.</p>
        </>
      ) : (
        <>
          <p>
            Cùng câu truy vấn chỉ trả về <b>{matched}</b> dòng: của gateway. Log của order và payment mang trace_id khác, nên bị lọc mất. Bạn
            phải đoán theo thời gian và user_id, rất dễ ghép nhầm khi có 2.000 request/giây.
          </p>
        </>
      ),
      code: 'traceparent.txt:22-23',
      log: log.app(`loki: ${matched} lines match trace_id=${sh(ROOT_TRACE)}`),
    },
    () => {
      s.logView = 'search';
      s.active = ['logs'];
    },
  );

  /* ---------- 4. Trace ---------- */
  const slowName = slow === 'payment' ? 'POST bank /charge' : 'SELECT cart_items';
  r.step(
    {
      title: prop ? 'Mở trace: waterfall của 6 span' : 'Mở trace: ba trace rời rạc',
      note: prop ? (
        <>
          <p>
            Collector đã gửi 6 span về Tempo. Từ <code>parent</code> của từng span, Tempo dựng lại <b>cây</b>, rồi vẽ <b>waterfall</b>: mỗi
            dòng là một span, thanh ngang là [start, end] trên cùng trục thời gian, thụt lề theo độ sâu.
          </p>
          <p>
            Thanh của cha luôn bao trùm thanh của con. Chỗ cha dài mà không có con nào là thời gian service tự làm (CPU, chờ lock, GC).
          </p>
        </>
      ) : (
        <>
          <p>
            Không có cha chung, 6 span rơi vào <b>3 trace riêng</b>: trace của gateway chỉ có 1 span dài {aEnd}ms và không biết bên trong có
            gì; hai trace kia không biết ai đã gọi chúng.
          </p>
          <p>
            Bạn thấy "gateway chậm" nhưng không trả lời được "chậm vì đâu". Đây là lỗi hay gặp nhất khi triển khai tracing: một mắt xích
            không truyền context là trace đứt đôi.
          </p>
        </>
      ),
      code: 'tracing:@export',
      log: log.net(`collector → tempo: 6 spans, ${prop ? 1 : 3} trace(s)`),
    },
    () => {
      s.wf = 'full';
      s.pkt = { key: 'exp', at: 'export', layers: [{ text: 'OTLP: 6 spans', tone: 'dns' }] };
      s.active = ['wf'];
    },
  );

  r.step(
    {
      title: slowKey ? `Đọc waterfall: ${slowName} chiếm ${Math.round(((slowKey === 'E' ? dE : dC) / aEnd) * 100)}%` : 'Đọc waterfall: không có span nào bất thường',
      note: slowKey ? (
        <>
          <p>
            Nhìn thanh dài nhất ở <b>tầng sâu nhất</b>: <code>{slowName}</code> mất <b>{slowKey === 'E' ? dE : dC}ms</b> trên tổng {aEnd}ms.
            Các span cha dài chỉ vì <b>chờ</b> nó. Đây là <b>critical path</b>: tối ưu bất cứ thứ gì khác cũng không giúp được.
          </p>
          <p>
            {slow === 'payment'
              ? 'Thủ phạm là dịch vụ bên ngoài: đặt timeout ngắn hơn, thêm circuit breaker, hoặc chuyển sang xử lý bất đồng bộ.'
              : 'Thủ phạm là query: mở attribute db.statement, chạy EXPLAIN, thêm index.'}{' '}
            {!prop && 'Ở chế độ trace đứt, bạn vẫn thấy span chậm, nhưng không chắc nó thuộc request khách đang phàn nàn.'}
          </p>
        </>
      ) : (
        <p>
          Tổng {aEnd}ms, span dài nhất là gọi ngân hàng {dE}ms: hợp lý. Đổi Inputs → <b>Service chậm</b> để xem waterfall chỉ thẳng vào thủ
          phạm.
        </p>
      ),
      code: 'traceparent.txt:2',
      log: slowKey ? log.warn(`critical path: ${slowName} ${slowKey === 'E' ? dE : dC}ms / ${aEnd}ms`) : log.ok(`trace ${aEnd}ms, no outlier`),
    },
    () => {
      s.pkt = null;
      s.hlSpan = slowKey;
      s.active = ['wf', slowKey === 'E' ? 'bank' : slowKey === 'C' ? 'db' : 'wf'];
    },
  );

  r.step(
    {
      title: 'Nhảy qua lại giữa log, trace và metrics',
      note: (
        <>
          <p>
            Ba loại tín hiệu nối với nhau bằng id: trong Grafana, bấm vào <code>trace_id</code> của một dòng log Loki → mở thẳng trace trên
            Tempo; trong trace, bấm một span → xem log của đúng span đó (lọc theo <code>span_id</code>). Histogram Prometheus có thể gắn{' '}
            <b>exemplar</b>: một trace_id mẫu cho mỗi bucket, nên từ điểm p99 trên biểu đồ bấm thẳng tới một request chậm thật.
          </p>
          <p>Quy trình điều tra: metrics báo "có chuyện" → trace chỉ "ở đâu" → log nói "vì sao".</p>
        </>
      ),
      code: 'order:@mixin',
      log: log.app('grafana: derived field trace_id → tempo'),
    },
    () => {
      s.hlSpan = slowKey;
      s.logView = 'search';
      s.active = ['logs', 'wf'];
    },
  );

  r.step(
    {
      title: 'Sampling: không giữ mọi trace',
      note: (
        <>
          <p>
            Ở 5.000 req/s, giữ 100% trace tốn rất nhiều băng thông và lưu trữ. <code>TraceIdRatioBasedSampler(0.1)</code> cho phép gateway
            quyết định giữ 10% ngay lúc mở span gốc, và ghi quyết định vào <b>flags</b> của <code>traceparent</code> (<code>01</code> = giữ).
            <code>ParentBasedSampler</code> ở các service sau tuân theo quyết định đó, nên một trace hoặc đủ cả, hoặc mất cả: không bao giờ bị
            khuyết giữa chừng.
          </p>
          <p>
            Nhược điểm của head sampling: quyết định trước khi biết request có lỗi hay chậm. <b>Tail sampling</b> ở Collector chờ trace xong
            rồi mới chọn: giữ 100% trace lỗi/chậm, 1% trace bình thường. Log thì thường giữ đủ (hoặc chỉ sample mức debug).
          </p>
        </>
      ),
      code: 'tracing:@sampler',
      log: log.os('collector: tail_sampling {status_code: ERROR} | {latency > 1s} | 1%'),
    },
    () => {
      s.hlSpan = null;
      s.logView = 'sampling';
      s.active = ['logs', 'gw'];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            <b>Log có cấu trúc</b> (JSON, có <code>trace_id</code>) → agent gom về <b>Loki/ELK</b> → tìm mọi dòng của một request.{' '}
            <b>Trace</b>: mỗi service mở span, <code>traceparent</code> chuyền trace_id + parent-id qua mỗi lời gọi → backend dựng cây →
            waterfall chỉ ra span chậm trên critical path. Sampling giữ chi phí trong tầm kiểm soát.
          </p>
          <p>
            Thử: tắt <b>Truyền traceparent</b> để thấy trace và việc tìm log cùng gãy; đổi <b>Service chậm</b> sang DB để thấy waterfall dời
            thủ phạm.
          </p>
        </>
      ),
      log: log.ok('done'),
    },
    () => {
      s.logView = 'search';
      s.hlSpan = slowKey;
      s.active = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const SVC_BOX: Record<Svc, { x: number; title: string; sub: string }> = {
  gw: { x: 20, title: 'api-gateway', sub: 'POST /checkout' },
  order: { x: 240, title: 'order-service', sub: 'POST /orders' },
  pay: { x: 460, title: 'payment-service', sub: 'POST /payments' },
};
const ROW_Y = 62;
const ROW_H = 130;
const LANE = 216;

const PKT_AT: Record<Where, [number, number]> = {
  in: [110, LANE],
  'gw-order': [220, LANE],
  'order-db': [560, LANE],
  'order-pay': [440, LANE],
  'pay-bank': [660, LANE],
  'pay-db': [660, LANE],
  'pay-order': [440, LANE],
  'order-gw': [220, LANE],
  export: [715, LANE],
};

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const a = s.active;

  /* Log table */
  const logRows = s.logView === 'search' ? s.logs.map((l, i) => ({ l, i })).filter(({ l }) => l.trace === ROOT_TRACE) : s.logs.map((l, i) => ({ l, i }));
  const logTitle =
    s.logView === 'stdout'
      ? 'stdout của các container (chưa gom)'
      : s.logView === 'loki'
        ? 'Loki: {env="prod"} (mọi service)'
        : s.logView === 'search'
          ? `{env="prod"} | json | trace_id="${sh(ROOT_TRACE)}"`
          : 'flags 01 trong traceparent = trace này được giữ';

  /* Waterfall */
  const WX = 490;
  const WY = 240;
  const total = Math.max(200, ...s.spans.map((sp) => sp.end ?? 0));
  const BAR0 = WX + 168;
  const BAR1 = WX + 440;
  const bx = (t: number) => BAR0 + ((BAR1 - BAR0) * t) / total;
  const traces = [...new Set(s.spans.map((sp) => sp.trace))];
  const depth = (sp: Span): number => {
    const p = s.spans.find((x) => x.id === sp.parent);
    return p ? 1 + depth(p) : 0;
  };
  type Row = { kind: 'head'; trace: string; n: number } | { kind: 'span'; sp: Span };
  const rows: Row[] = [];
  const broken = traces.length > 1;
  for (const tr of traces) {
    const list = s.spans.filter((sp) => sp.trace === tr);
    if (broken) rows.push({ kind: 'head', trace: tr, n: list.length });
    // thứ tự cây: DFS, con xếp theo thời điểm bắt đầu
    const visit = (sp: Span) => {
      rows.push({ kind: 'span', sp });
      list
        .filter((c) => c.parent === sp.id)
        .sort((x, y) => x.start - y.start)
        .forEach(visit);
    };
    list.filter((sp) => !list.some((x) => x.id === sp.parent)).forEach(visit);
  }
  const RH = broken ? 25 : 32;

  return (
    <Stage label="Log có cấu trúc và distributed tracing qua nhiều service">
      <Label x={20} y={30} size={16} weight={700}>
        Một request · trace {sh(ROOT_TRACE)}
      </Label>
      <Label x={20} y={50} size={13} tone="muted" mono>
        t = {s.clock}ms
      </Label>

      {/* Service boxes */}
      {(['gw', 'order', 'pay'] as Svc[]).map((k) => {
        const b = SVC_BOX[k];
        const st = s.svc[k];
        const wrong = st.trace && st.trace !== ROOT_TRACE;
        return (
          <Box key={k} x={b.x} y={ROW_Y} w={180} h={ROW_H} title={b.title} sub={b.sub} tone={SVC_TONE[k]} active={a.includes(k)}>
            <text x={12} y={62} className={`label mono ${wrong ? 'tone-danger tone-text' : ''}`} fontSize={11} fontWeight={wrong ? 700 : 400}>
              trace {st.trace ? sh(st.trace) : '—'}
            </text>
            <text x={12} y={81} className="label mono" fontSize={11}>
              span {st.span ? sh(st.span) : '—'}
            </text>
            <text x={12} y={100} className="label mono" fontSize={11} style={{ fill: 'var(--muted)' }}>
              cha {st.parent ? sh(st.parent) : '—'}
            </text>
            <Pill x={168 - (st.note.length * 6.7 + 14)} y={104} text={st.note} tone={st.tone} solid={st.tone === 'danger'} />
          </Box>
        );
      })}
      <Wire from={[200, 127]} to={[240, 127]} tone="app" arrow="end" active={a.includes('order')} />
      <Wire from={[420, 127]} to={[460, 127]} tone="dns" arrow="end" active={a.includes('pay')} />

      {/* DB & bank */}
      <Box x={690} y={ROW_Y} w={250} h={60} title="Postgres" sub="cart_items · payments" tone="hw" active={a.includes('db')} />
      <Box x={690} y={ROW_Y + 70} w={250} h={60} title="bank.vn API" sub="dịch vụ bên ngoài" tone="kernel" active={a.includes('bank')} />
      <Wire from={[640, 92]} to={[690, 92]} tone="hw" arrow="end" active={a.includes('db')} />
      <Wire from={[640, 162]} to={[690, 162]} tone="kernel" arrow="end" active={a.includes('bank')} />
      <Wire from={[330, 62]} to={[815, 62]} tone="hw" arrow="end" dashed bend={-26} active={a.includes('db') && s.clock < 100} />

      {/* Log panel */}
      <Box x={20} y={240} w={450} h={290} title={s.logView === 'sampling' ? 'Sampling' : s.logView === 'stdout' ? 'Logs' : 'Grafana Loki'} sub={logTitle} tone={s.logView === 'search' ? 'net' : 'muted'} active={a.includes('logs')} />
      <Html x={30} y={290} w={430} h={232}>
        {s.logView === 'sampling' ? (
          <MiniTable
            tone="dns"
            head={['kiểu', 'quyết định khi nào', 'đặc điểm']}
            rows={[
              ['head 10%', 'lúc mở span gốc (gateway)', 'rẻ; có thể bỏ sót trace lỗi'],
              ['parent-based', 'service sau đọc flag 01', 'trace đủ cả hoặc mất cả'],
              ['tail', 'Collector, khi trace xong', 'giữ 100% lỗi/chậm; tốn RAM'],
            ]}
            highlight={[0, 1]}
          />
        ) : (
          <MiniTable
            tone={s.logView === 'search' ? 'net' : 'muted'}
            head={['svc', 'level', 'msg', 'trace_id']}
            rows={logRows.map(({ l }) => [
              SVC_NAME[l.svc],
              <span style={{ color: l.lvl === 'warn' ? 'var(--c-danger)' : undefined }}>{l.lvl}</span>,
              l.msg,
              <span style={{ color: l.trace === ROOT_TRACE ? undefined : 'var(--c-danger)', fontWeight: l.trace === ROOT_TRACE ? 400 : 700 }}>
                {sh(l.trace)}
              </span>,
            ])}
            highlight={s.logView === 'search' ? logRows.map((_, i) => i) : []}
            empty={s.logView === 'search' ? '(không dòng nào khớp)' : '(chưa có log)'}
          />
        )}
      </Html>

      {/* Waterfall */}
      <Box
        x={WX}
        y={WY}
        w={450}
        h={290}
        title="Tempo · trace waterfall"
        sub={s.wf === 'hidden' ? '(span đang chờ export)' : broken ? `${traces.length} trace rời nhau!` : `1 trace · ${s.spans.length} span · ${total}ms`}
        tone={broken && s.wf !== 'hidden' ? 'danger' : 'dns'}
        active={a.includes('wf')}
      >
        {s.wf === 'hidden' && (
          <text x={12} y={70} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
            {s.spans.length ? `${s.spans.length} span đã tạo, nằm trong bộ đệm của SDK` : '(chưa có span)'}
          </text>
        )}
      </Box>
      {s.wf === 'full' && (
        <g>
          <line x1={BAR0} x2={BAR0} y1={WY + 50} y2={WY + 280} style={{ stroke: 'var(--line-2)' }} />
          <text x={BAR1} y={WY + 38} textAnchor="end" className="label mono" fontSize={9} style={{ fill: 'var(--muted)' }}>
            0 → {total}ms
          </text>
          {rows.map((row, i) => {
            const y = WY + 56 + i * RH;
            if (row.kind === 'head') {
              return (
                <text key={`h${row.trace}`} x={WX + 12} y={y + 15} className="label mono tone-danger tone-text" fontSize={10} fontWeight={700}>
                  trace {sh(row.trace)} · {row.n} span
                </text>
              );
            }
            const sp = row.sp;
            const d = depth(sp);
            const e = sp.end ?? total;
            const w = Math.max(3, bx(e) - bx(sp.start));
            const hl = s.hlSpan === sp.key;
            const tone: Tone = hl ? 'danger' : SVC_TONE[sp.svc];
            const dur = `${e - sp.start}ms`;
            const inside = w > dur.length * 6 + 10;
            const roomRight = bx(sp.start) + w + 6 + dur.length * 6 < WX + 444;
            const tx = inside ? bx(sp.start) + w - 5 : roomRight ? bx(sp.start) + w + 4 : bx(sp.start) - 4;
            const anchor = inside || !roomRight ? 'end' : 'start';
            return (
              <g key={sp.key}>
                <circle cx={WX + 16 + d * 10} cy={y + 10} r={4} className={`tone-${SVC_TONE[sp.svc]}`} style={{ fill: 'var(--tone)' }} />
                <text x={WX + 24 + d * 10} y={y + 14} className="label" fontSize={12} fontWeight={hl ? 700 : 400}>
                  {sp.name}
                </text>
                <rect
                  className={`tone-${tone}`}
                  x={bx(sp.start)}
                  y={y + 2}
                  width={w}
                  height={RH - 10}
                  rx={3}
                  style={{ fill: hl ? 'var(--tone)' : 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.4 }}
                />
                <text
                  x={tx}
                  y={y + 14}
                  textAnchor={anchor}
                  className="label mono"
                  fontSize={9}
                  style={{ fill: hl && inside ? 'var(--bg)' : 'var(--text)' }}
                >
                  {dur}
                </text>
              </g>
            );
          })}
        </g>
      )}

      {s.pkt && <Packet key={s.pkt.key} x={PKT_AT[s.pkt.at][0]} y={PKT_AT[s.pkt.at][1]} layers={s.pkt.layers} />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Metrics, logs, traces: mỗi loại trả lời một câu hỏi</h2>
      <table>
        <thead>
          <tr>
            <th>Tín hiệu</th>
            <th>Trả lời</th>
            <th>Chi phí</th>
            <th>Công cụ</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Metrics</td>
            <td>Có vấn đề không? Lớn cỡ nào? (tổng hợp)</td>
            <td>Rẻ, cố định theo số series</td>
            <td>Prometheus, Grafana</td>
          </tr>
          <tr>
            <td>Logs</td>
            <td>Chuyện gì đã xảy ra, với giá trị cụ thể nào?</td>
            <td>Tỉ lệ với traffic</td>
            <td>Loki, ELK/OpenSearch, CloudWatch</td>
          </tr>
          <tr>
            <td>Traces</td>
            <td>Thời gian của một request bị tiêu ở service/đoạn nào?</td>
            <td>Tỉ lệ với traffic × số span (nên sample)</td>
            <td>OpenTelemetry + Tempo, Jaeger, Zipkin</td>
          </tr>
        </tbody>
      </table>
      <p>
        Không loại nào thay được loại nào. Metrics báo động (bài <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a>), trace khoanh
        vùng, log giải thích. Profiling đi sâu hơn nữa, vào từng hàm (bài <a href="#/lesson/profiling">Profiling</a>).
      </p>

      <h2>Structured logging</h2>
      <pre>
        <code>{`// ✗ Chữ tự do: không lọc được theo field, mỗi dev viết một kiểu
console.log("Charge failed for user " + user.id + " amount " + amount);

// ✓ JSON một dòng, field cố định, có trace_id (pino mixin tự thêm)
logger.warn({ user_id: user.id, amount, err: e.code, duration_ms: 1850 }, "charge failed");
// {"level":40,"time":...,"service":"payment-service","trace_id":"5c1e...",
//  "user_id":42,"amount":150000,"err":"ETIMEDOUT","duration_ms":1850,"msg":"charge failed"}`}</code>
      </pre>
      <ul>
        <li>
          <b>Mức log</b>: <code>error</code> = cần người xem, <code>warn</code> = bất thường nhưng tự xử lý được, <code>info</code> = sự kiện
          nghiệp vụ quan trọng, <code>debug</code> = tắt ở production.
        </li>
        <li>
          <b>Request id / trace id</b> trong mọi dòng. Dùng chính trace_id của OpenTelemetry thay vì tự sinh một id riêng, để log và trace khớp
          nhau.
        </li>
        <li>
          <b>Ghi ra stdout</b>, để hạ tầng (Fluent Bit, Vector, Grafana Alloy) gom. Promtail đã hết bảo trì từ 2/3/2026; chuyển cấu hình cũ sang agent còn được duy trì.
        </li>
        <li>
          <b>Không log bí mật</b>: mật khẩu, token, số thẻ, dữ liệu cá nhân. Cấu hình <code>redact</code> của pino cho các path nhạy cảm.
        </li>
      </ul>

      <h2>Trace hoạt động thế nào</h2>
      <ul>
        <li>
          <b>Trace</b> = toàn bộ hành trình một request, định danh bằng <code>trace_id</code> 16 byte. <b>Span</b> = một đoạn công việc
          (request vào, query DB, gọi HTTP ra) có <code>span_id</code> 8 byte, <code>parent_span_id</code>, thời điểm bắt đầu/kết thúc,
          attributes, events, status.
        </li>
        <li>
          <b>Propagation</b>: bên gọi <i>inject</i> context vào header <code>traceparent</code> (chuẩn W3C), bên nhận <i>extract</i> rồi mở span
          con. Qua message queue thì đặt vào message headers (Kafka headers, AMQP properties): xem <a href="#/lesson/kafka">Kafka</a>,{' '}
          <a href="#/lesson/rabbitmq">RabbitMQ</a>.
        </li>
        <li>
          <b>Baggage</b> (header <code>baggage</code>) chuyền thêm cặp key=value (ví dụ <code>tenant_id</code>) xuống mọi service: tiện nhưng đi
          kèm mọi request, giữ nhỏ và đừng nhét dữ liệu nhạy cảm.
        </li>
        <li>
          <b>Export</b>: SDK gom span theo lô, gửi OTLP tới <b>OpenTelemetry Collector</b>; Collector lọc, sample, thêm thông tin (k8s pod,
          node), rồi gửi tới backend. Đổi backend chỉ cần sửa config Collector.
        </li>
      </ul>

      <h2>Đọc waterfall</h2>
      <ol>
        <li>Tìm span dài nhất ở <b>tầng sâu nhất</b>: span cha dài thường chỉ vì đang chờ con.</li>
        <li>Khoảng trống trong span cha (không có con nào chạy) là thời gian tự xử lý: CPU, chờ lock, GC, chờ connection pool.</li>
        <li>
          Các span con nối đuôi nhau mà lẽ ra chạy song song được (gọi 3 service tuần tự) → dùng <code>Promise.all</code>.
        </li>
        <li>
          Hàng trăm span DB giống nhau, mỗi cái vài ms → N+1 query (bài <a href="#/lesson/n-plus-one">N+1</a>).
        </li>
        <li>Span có status ERROR và event exception: stacktrace nằm ngay trong span.</li>
      </ol>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Trace đứt</b>: một mắt xích không truyền context (HTTP client không instrument, proxy xoá header, queue, cron, thread pool tự
          viết). Kiểm tra bằng cách tìm trace có span gốc không phải ở gateway.
        </li>
        <li>
          <b>Nạp SDK sau khi đã require thư viện</b> (Node): auto-instrumentation không vá được module đã nạp. Luôn <code>node -r ./tracing.js</code>{' '}
          hoặc import đầu tiên.
        </li>
        <li>
          <b>Đưa trace_id/user_id làm label Loki</b>: bùng nổ số stream, giống bẫy cardinality của Prometheus. Để chúng trong nội dung JSON.
        </li>
        <li>
          <b>Sample 1% rồi không bao giờ thấy trace lỗi</b>: dùng tail sampling giữ mọi trace lỗi/chậm.
        </li>
        <li>
          <b>Log quá nhiều</b>: mỗi request 50 dòng info × 5.000 req/s là hoá đơn lưu trữ khổng lồ. Log sự kiện quan trọng, để trace lo phần
          thời gian.
        </li>
        <li>
          <b>Lệch giờ giữa các máy</b>: span của service khác nhau có thể lệch vài ms vì clock skew. Tin vào quan hệ cha–con hơn là vị trí
          tuyệt đối.
        </li>
      </ul>

      <h2>Tự thử</h2>
      <pre>
        <code>{`# Chạy Jaeger all-in-one (nhận OTLP ở 4318, UI ở 16686)
docker run --rm -p 16686:16686 -p 4318:4318 jaegertracing/all-in-one:1.57

# Chạy app với SDK, xuất span sang Jaeger
OTEL_SERVICE_NAME=order-service \\
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 \\
node -r ./tracing.js server.js

# Gửi request có sẵn traceparent, rồi tìm trace id này trên UI
curl -H 'traceparent: 00-5c1e9a7d3f2b4c6e8a0d1f3b5c7e9a24-b7ad6b7169203331-01' \\
  -X POST localhost:3000/orders

# LogQL trên Grafana Explore
{app="payment-service"} | json | duration_ms > 1000
sum by (app) (count_over_time({env="prod"} | json | level >= 50 [5m]))

# Không có Loki? Lọc log JSON ngay trên terminal
kubectl logs -l app=payment-service --since=15m | jq 'select(.trace_id == "5c1e9a7d3f2b4c6e8a0d1f3b5c7e9a24")'`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/circuit-breaker">Circuit breaker</a> và <a href="#/lesson/retry-backoff">Retry & backoff</a> (xử lý
        service ngoài chậm như trong bài), <a href="#/lesson/indexing">Index</a> (query chậm).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'logging-tracing',
  section: 'infra',
  level: 'Middle',
  order: 749,
  title: 'Logging & distributed tracing',
  short: 'Logging & tracing',
  summary:
    'Structured log với request id, gom log về Loki/ELK, và trace một request đi qua nhiều service bằng OpenTelemetry.',
  code: [
    { name: 'order', lang: 'go', source: '', variants: ORDER, caption: 'Log JSON có trace_id, chuyền context' },
    { name: 'tracing', lang: 'go', source: '', variants: TRACING, caption: 'OpenTelemetry SDK: span, export, sampling' },
    { name: 'traceparent.txt', lang: 'text', source: OBS_TXT, caption: 'Header, log mẫu, Fluent Bit, LogQL' },
  ],
  inputs: [
    { key: 'propagate', label: 'Truyền header traceparent', type: 'toggle', hint: 'Tắt: trace đứt thành nhiều mảnh' },
    {
      key: 'slow',
      label: 'Service chậm',
      type: 'select',
      options: [
        { value: 'payment', label: 'payment: API ngân hàng 1.85s' },
        { value: 'db', label: 'order: query thiếu index 920ms' },
        { value: 'none', label: 'Không có (mọi thứ bình thường)' },
      ],
    },
  ],
  defaults: { propagate: true, slow: 'payment' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'net', label: 'api-gateway · log khớp truy vấn' },
    { tone: 'app', label: 'order-service' },
    { tone: 'dns', label: 'payment-service · traceparent' },
    { tone: 'hw', label: 'Postgres (span DB)' },
    { tone: 'kernel', label: 'API bên ngoài' },
    { tone: 'danger', label: 'Span chậm · trace đứt' },
  ],
};

export default lesson;
