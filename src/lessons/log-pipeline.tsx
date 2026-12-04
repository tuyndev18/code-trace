import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Slots, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Backend = 'ok' | 'slow';
type BufKind = 'memory' | 'filesystem';
type Labels = 'good' | 'bad';
type At = 'pod' | 'file' | 'agent' | 'loki' | 'graf';

interface Tbl {
  title: string;
  head: string[];
  rows: string[][];
  hl: number[];
  tone: Tone;
}
interface Panel {
  l1: [string, Tone];
  l2: string;
  l3: string;
}
interface S {
  pods: { name: string; line: string; tone: Tone }[];
  file: string;
  stage: number | null;
  buf: { id: string; tone: Tone }[];
  bufLabel: string;
  bufNote: [string, Tone];
  loki: Panel & { streams: string; sTone: Tone };
  graf: Panel;
  pkt: null | { key: string; at: At; layers: PacketLayer[]; caption?: string };
  t1: Tbl;
  t2: Tbl;
  hl: string[];
  status: [string, Tone];
}

const STAGES = ['tail + CRI parser', 'multiline (stack trace)', 'kubernetes metadata', 'redact PII (lua)', 'lọc / sampling', 'buffer → output loki'];

const FB = `service:
  flush: 1
  http_server: on                     # metrics ở :2020/api/v2/metrics/prometheus
  storage.path: /var/fluent-bit/state
  storage.backlog.mem_limit: 50M
pipeline:
  inputs:
    - name: tail
      path: /var/log/containers/*.log
      multiline.parser: cri
      db: /var/fluent-bit/state/tail.db
      mem_buf_limit: 50MB
      storage.type: filesystem
      skip_long_lines: on
      tag: kube.*
  filters:
    - name: multiline
      match: kube.*
      multiline.key_content: log
      multiline.parser: java
    - name: kubernetes
      match: kube.*
      merge_log: on
      keep_log: off
      use_kubelet: on
    - name: lua
      match: kube.*
      script: /fluent-bit/scripts/redact.lua
      call: redact_pii
    - name: grep
      match: kube.*
      exclude: level ^debug$
  outputs:
    - name: loki
      match: kube.*
      host: loki-gateway.logging.svc
      labels: namespace=$kubernetes['namespace_name'], app=$kubernetes['labels']['app'], level=$level
      # labels: ..., user_id=$user_id
      line_format: json
      storage.total_limit_size: 5G
      retry_limit: no_limits
`;

const LOKI = `# loki.yaml: limits_config (trích)
limits_config:
  ingestion_rate_mb: 40
  ingestion_burst_size_mb: 80
  max_global_streams_per_user: 5000
  max_label_names_per_series: 15
  retention_period: 720h              # 30 ngày
# LogQL: nhãn chọn stream trước, rồi mới lọc nội dung
{namespace="shop", app="checkout"} |= "payment failed"
{namespace="shop", app="checkout"} | json | user_id="u_8812"
sum by (app) (count_over_time({namespace="shop", level="error"}[5m]))
# {namespace="shop", user_id="u_8812"}   <- user_id làm nhãn
`;

const LOGGER: CodeFile['variants'] = {
  go: {
    file: 'logger.go',
    source: `// Ghi JSON ra stdout. Gửi log đi đâu là việc của agent trên node.
func NewLogger() *slog.Logger {
	level := slog.LevelInfo «init»
	if os.Getenv("LOG_LEVEL") == "debug" { level = slog.LevelDebug } «init»
	h := slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: level, «init»
		ReplaceAttr: func(_ []string, a slog.Attr) slog.Attr { «redact»
			if a.Key == "email" || a.Key == "phone" { return slog.String(a.Key, "***") } «redact»
			return a «redact»
		}})
	return slog.New(h).With("service", "checkout", "version", os.Getenv("APP_VERSION")) «init»
}

func (s *Server) Checkout(w http.ResponseWriter, r *http.Request) {
	sc := trace.SpanContextFromContext(r.Context()) «ctx»
	log := s.log.With("trace_id", sc.TraceID().String(), "user_id", userID(r)) «ctx»
	order, err := s.orders.Place(r.Context(), r)
	if err != nil {
		log.Error("payment failed", "err", err.Error(), "stack", string(debug.Stack())) «err»
		http.Error(w, "payment failed", http.StatusBadGateway)
		return
	}
	log.Info("order placed", "order_id", order.ID, "amount", order.Amount) «log»
}`,
  },
  node: {
    file: 'logger.ts',
    source: `import pino from 'pino'; «init»
import { trace } from '@opentelemetry/api';

// Ghi JSON ra stdout. Gửi log đi đâu là việc của agent trên node.
export const logger = pino({ «init»
  level: process.env.LOG_LEVEL ?? 'info', «init»
  base: { service: 'checkout', version: process.env.APP_VERSION }, «init»
  redact: { paths: ['email', 'phone', 'card.number'], censor: '***' }, «redact»
});

app.post('/checkout', async (req, res) => {
  const span = trace.getActiveSpan(); «ctx»
  const log = logger.child({ trace_id: span?.spanContext().traceId, user_id: req.user.id }); «ctx»
  try {
    const order = await placeOrder(req.body);
    log.info({ order_id: order.id, amount: order.amount }, 'order placed'); «log»
    res.json(order);
  } catch (err) {
    log.error({ err }, 'payment failed'); «err»
    res.status(502).json({ error: 'payment failed' });
  }
});`,
  },
  java: {
    file: 'CheckoutController.java',
    source: `// application.yaml: logging.structured.format.console: ecs (Spring Boot 3.4+) «init»
// logging.level.root: \${LOG_LEVEL:INFO} «init»
@RestController
class CheckoutController {
  private static final Logger log = LoggerFactory.getLogger(CheckoutController.class); «init»

  record CartDto(String email, List<Item> items) {
    public String toString() { return "CartDto[email=***, items=" + items.size() + "]"; } «redact»
  }

  @PostMapping("/checkout")
  ResponseEntity<Order> checkout(@RequestBody CartDto cart, @AuthenticationPrincipal User user) {
    MDC.put("user_id", user.getId()); «ctx»
    // trace_id, span_id: Micrometer Tracing tự đưa vào MDC «ctx»
    try {
      Order o = orders.place(cart);
      log.atInfo().addKeyValue("order_id", o.id()).addKeyValue("amount", o.amount()).log("order placed"); «log»
      return ResponseEntity.ok(o);
    } catch (PaymentException e) {
      log.error("payment failed", e); «err»
      return ResponseEntity.status(502).build();
    } finally {
      MDC.remove("user_id");
    }
  }
}`,
  },
  csharp: {
    file: 'Program.cs',
    source: `var builder = WebApplication.CreateBuilder(args);
builder.Logging.ClearProviders(); «init»
builder.Logging.AddJsonConsole(o => o.IncludeScopes = true); «init»
// Mức log theo môi trường: appsettings.Production.json "Default": "Information" «init»
var app = builder.Build();

app.MapPost("/checkout", async (CartDto cart, ClaimsPrincipal user, ILogger<Program> log, OrderService orders) =>
{
    using var _ = log.BeginScope(new Dictionary<string, object?> { «ctx»
        ["trace_id"] = Activity.Current?.TraceId.ToString(), ["user_id"] = user.FindFirst("sub")?.Value }); «ctx»
    try
    {
        var o = await orders.PlaceAsync(cart);
        log.LogInformation("order placed {order_id} {amount}", o.Id, o.Amount); «log»
        return Results.Ok(o);
    }
    catch (PaymentException ex)
    {
        log.LogError(ex, "payment failed for {email}", Mask(cart.Email)); «err»
        return Results.StatusCode(502);
    }
});

static string Mask(string email) => email.Length > 2 ? email[..2] + "***" : "***"; «redact»`,
  },
  rust: {
    file: 'main.rs',
    source: `fn init_logging() {
    tracing_subscriber::fmt() «init»
        .json().flatten_event(true) «init»
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into())) «init»
        .with_writer(std::io::stdout) «init»
        .init();
}

fn mask(email: &str) -> String { format!("{}***", &email[..2.min(email.len())]) } «redact»

#[tracing::instrument(skip_all, fields(trace_id = %current_trace_id(), user_id = %user.id))] «ctx»
async fn checkout(State(st): State<AppState>, user: AuthUser, Json(cart): Json<CartDto>)
    -> Result<Json<Order>, AppError> {
    match st.orders.place(&cart).await {
        Ok(o) => {
            tracing::info!(order_id = %o.id, amount = o.amount, "order placed"); «log»
            Ok(Json(o))
        }
        Err(e) => {
            tracing::error!(error = ?e, email = %mask(&cart.email), "payment failed"); «err»
            Err(e.into())
        }
    }
}`,
  },
};

const ln = (src: string, s: string) => src.split('\n').findIndex((l) => l.includes(s)) + 1;
const F = (a: string, b?: string) => `fluent-bit.yaml:${ln(FB, a)}${b ? `-${ln(FB, b)}` : ''}`;
const L = (a: string, b?: string) => `loki.yaml:${ln(LOKI, a)}${b ? `-${ln(LOKI, b)}` : ''}`;

const T = (title: string, head: string[], rows: string[][], hl: number[] = [], tone: Tone = 'muted'): Tbl => ({ title, head, rows, hl, tone });

function build(inputs: Record<string, unknown>) {
  const backend: Backend = inputs.backend === 'slow' ? 'slow' : 'ok';
  const bufKind: BufKind = inputs.buffer === 'memory' ? 'memory' : 'filesystem';
  const labels: Labels = inputs.labels === 'bad' ? 'bad' : 'good';

  const r = recorder<S>({
    pods: [
      { name: 'checkout-7f9c4-x2k', line: '(chưa chạy)', tone: 'muted' },
      { name: 'catalog-5d8b1-q7m', line: '(chưa chạy)', tone: 'muted' },
      { name: 'payment-66c2a-p4z', line: '(chưa chạy)', tone: 'muted' },
    ],
    file: '/var/log/pods/…/0.log',
    stage: null,
    buf: [],
    bufLabel: `buffer: ${bufKind === 'memory' ? 'memory 50MB' : 'filesystem 5G'}`,
    bufNote: ['', 'muted'],
    loki: { l1: ['chờ dữ liệu', 'muted'], l2: '', l3: '', streams: '0', sTone: 'muted' },
    graf: { l1: ['', 'muted'], l2: '', l3: '' },
    pkt: null,
    t1: T('', [], []),
    t2: T('', [], []),
    hl: [],
    status: ['', 'muted'],
  });
  const s = r.state;
  const chunks = (n: number, tone: Tone = 'app') => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, tone }));

  /* ---------- 1. Bối cảnh ---------- */
  r.step(
    {
      title: '300 pod, 30 node: log nằm ở đâu?',
      note: (
        <>
          <p>
            Shop chạy 300 pod trên 30 node Kubernetes. Lúc có sự cố, bạn cần đọc log của <b>tất cả</b> pod liên quan, theo thời gian, lọc theo
            request. <code>kubectl logs</code> từng pod không làm nổi việc đó, và pod bị xoá (deploy, OOMKilled, scale down) là log của nó mất theo.
          </p>
          <p>
            Pipeline log giải quyết bằng cách gom log về một kho trung tâm: <b>app ghi stdout → file trên node → agent trên mỗi node → buffer →
            backend lưu trữ (Loki/Elasticsearch) → giao diện truy vấn (Grafana/Kibana)</b>.
          </p>
        </>
      ),
      log: log.os('cluster: 30 node · 300 pod · ~45.000 dòng log/giây'),
    },
    () => {
      s.hl = ['node', 'agent', 'loki', 'graf'];
      s.status = ['mỗi node một agent, gom về một kho', 'kernel'];
      s.t1 = T('Quy mô', ['đại lượng', 'giá trị'], [
        ['pod / node', '300 / 30'],
        ['dòng log mỗi pod', '~150 dòng/s'],
        ['cỡ một dòng JSON', '~520 byte'],
        ['tổng', '23 MB/s ≈ 2 TB/ngày'],
      ], [3], 'kernel');
      s.t2 = T('Không có pipeline thì sao?', ['việc', 'kết quả'], [
        ['kubectl logs 300 pod', 'không khả thi'],
        ['pod bị xoá', 'mất log'],
        ['tìm theo trace_id', 'không làm được'],
      ], [1], 'danger');
    },
  );

  r.step(
    {
      title: 'App chỉ ghi JSON ra stdout',
      note: (
        <>
          <p>
            App <b>không</b> tự gửi log qua mạng tới Loki. Nó chỉ ghi một dòng JSON ra stdout, việc vận chuyển thuộc về hạ tầng. Lý do: nếu app gửi
            thẳng và backend chậm, chính request của người dùng bị chậm theo, hoặc app phải tự lo buffer, retry, giới hạn bộ nhớ.
          </p>
          <p>
            Mức log lấy từ biến môi trường: <code>info</code> ở production, <code>debug</code> chỉ bật có thời hạn. Ghi JSON (không phải text tự do)
            để máy đọc được từng trường mà không phải đoán bằng regex.
          </p>
        </>
      ),
      code: 'logger:@init',
      log: log.app('{"time":"…","level":"info","msg":"order placed","service":"checkout"}'),
    },
    () => {
      s.pods = [
        { name: 'checkout-7f9c4-x2k', line: 'info order placed', tone: 'app' },
        { name: 'catalog-5d8b1-q7m', line: 'info GET /products 200', tone: 'app' },
        { name: 'payment-66c2a-p4z', line: 'warn bank timeout 3s', tone: 'kernel' },
      ];
      s.hl = ['node'];
      s.pkt = { key: 'l1', at: 'pod', layers: [{ text: 'JSON stdout', tone: 'app' }] };
      s.status = ['app: ghi stdout, không gửi qua mạng', 'app'];
    },
  );

  r.step(
    {
      title: 'Một dòng log có cấu trúc',
      note: (
        <>
          <p>
            Mỗi dòng mang ngữ cảnh: <code>service</code>, <code>version</code>, <code>trace_id</code> (để nhảy sang trace), <code>user_id</code>,{' '}
            <code>order_id</code>. Khi khách hàng báo "đơn u_8812 bị lỗi lúc 10:05", bạn lọc được ngay mà không cần grep chữ.
          </p>
          <p className="muted">
            <code>user_id</code> nằm trong <b>nội dung</b> log, không phải nhãn index. Phần sau sẽ cho thấy vì sao phân biệt này quan trọng.
          </p>
        </>
      ),
      code: 'logger:@ctx,@log',
      log: log.app('trace_id=4bf92f35… user_id=u_8812 order_id=ord_99120'),
    },
    () => {
      s.t1 = T('Trường trong một dòng', ['trường', 'giá trị'], [
        ['level / msg', 'info / order placed'],
        ['service / version', 'checkout / 2.14.1'],
        ['trace_id', '4bf92f3577b34da6…'],
        ['user_id / order_id', 'u_8812 / ord_99120'],
        ['amount', '1290000'],
      ], [2, 3], 'app');
      s.status = ['đủ ngữ cảnh để lọc và nối sang trace', 'app'];
    },
  );

  r.step(
    {
      title: 'Container runtime ghi ra file trên node',
      note: (
        <>
          <p>
            containerd nhận stdout của container và ghi vào <code>/var/log/pods/&lt;ns&gt;_&lt;pod&gt;_&lt;uid&gt;/&lt;container&gt;/0.log</code> theo
            định dạng CRI: <code>thời-gian stream cờ nội-dung</code>. Cờ <code>F</code> là dòng đầy đủ, <code>P</code> là một phần của dòng dài
            (trên 16 KB bị cắt làm nhiều mảnh).
          </p>
          <p>
            kubelet xoay vòng file này: mặc định <b>10 MiB × 5 file</b> mỗi container. File trên node là bộ đệm đầu tiên của pipeline, và nó{' '}
            <b>có hạn</b>: nhớ con số này cho phần "backend chậm".
          </p>
        </>
      ),
      code: F('path: /var/log/containers'),
      log: log.os('2026-12-04T10:05:01.123Z stdout F {"level":"info",…}'),
    },
    () => {
      s.file = '0.log · 10Mi × 5 file';
      s.pkt = { key: 'l1', at: 'file', layers: [{ text: 'CRI', tone: 'kernel' }, { text: 'JSON', tone: 'app' }] };
      s.hl = ['node'];
      s.t2 = T('Một dòng trong 0.log (CRI)', ['phần', 'giá trị'], [
        ['time', '2026-12-04T10:05:01.123Z'],
        ['stream', 'stdout'],
        ['cờ', 'F (đủ) / P (một phần)'],
        ['log', '{"level":"info",…}'],
      ], [2], 'kernel');
      s.status = ['file trên node: bộ đệm đầu tiên, có hạn', 'kernel'];
    },
  );

  r.step(
    {
      title: 'Agent DaemonSet: tail file, nhớ offset',
      note: (
        <>
          <p>
            Fluent Bit (hoặc Vector, Promtail/Alloy) chạy dạng <b>DaemonSet</b>: mỗi node một pod, mount <code>/var/log</code> của node. Input{' '}
            <code>tail</code> đọc mọi file mới, parser <code>cri</code> tách thời gian, stream, cờ và ghép các mảnh <code>P</code>.
          </p>
          <p>
            <code>db: tail.db</code> (SQLite) lưu inode và offset đã đọc của từng file. Agent restart sẽ đọc tiếp từ chỗ cũ: không gửi trùng, không
            bỏ sót. Thiếu dòng này, agent restart là đọc lại từ đầu (trùng) hoặc từ cuối (mất).
          </p>
        </>
      ),
      code: F('- name: tail', 'tag: kube.*'),
      log: log.os('[input:tail:tail.0] inotify_fs_add(): inode=1048611 name=…/0.log'),
    },
    () => {
      s.stage = 0;
      s.pkt = { key: 'l1', at: 'agent', layers: [{ text: 'record', tone: 'app' }] };
      s.hl = ['agent'];
      s.status = ['1 agent/node · đọc tiếp từ offset đã lưu', 'kernel'];
    },
  );

  r.step(
    {
      title: 'Stack trace 40 dòng thành 40 bản ghi?',
      note: (
        <>
          <p>
            Service Java cũ in exception dạng text: một dòng <code>ERROR</code> và 40 dòng <code>at com.shop…</code>. Agent đọc theo dòng nên mỗi
            dòng thành một bản ghi riêng: tìm "payment failed" chỉ ra dòng đầu, 40 dòng còn lại trôi lẫn với log của request khác, có khi bị gắn mức
            log sai.
          </p>
          <p>
            Cách tốt nhất là log JSON, cả stack nằm trong <b>một field</b> (code bên cạnh). Với app chưa sửa được, filter <code>multiline</code> với
            parser <code>java</code> ghép các dòng bắt đầu bằng khoảng trắng + <code>at</code> vào dòng trước.
          </p>
        </>
      ),
      code: F('- name: multiline', 'multiline.parser: java'),
      log: log.warn('trước: 41 bản ghi cho 1 exception · sau: 1 bản ghi'),
    },
    () => {
      s.stage = 1;
      s.pods[2] = { name: 'payment-66c2a-p4z', line: 'ERROR + 40 dòng "at …"', tone: 'danger' };
      s.t2 = T('Một exception đi qua agent', ['cách log', 'số bản ghi'], [
        ['text, không ghép', '41 (rời rạc)'],
        ['text + multiline java', '1'],
        ['JSON, stack trong 1 field', '1 (tốt nhất)'],
      ], [0], 'danger');
      s.status = ['ghép stack trace trước khi gửi', 'kernel'];
    },
  );

  r.step(
    {
      title: 'Gắn metadata Kubernetes',
      note: (
        <>
          <p>
            Tên file chỉ có namespace, pod, container. Filter <code>kubernetes</code> hỏi thêm label của pod (<code>app=checkout</code>), node,
            image. <code>merge_log: on</code> mở JSON trong trường <code>log</code> ra thành các trường riêng.
          </p>
          <p className="muted">
            30 agent cùng hỏi API server mỗi khi có pod mới. <code>use_kubelet: on</code> hỏi kubelet ngay trên node thay vì API server: cụm lớn sẽ
            đỡ được hàng nghìn request.
          </p>
        </>
      ),
      code: F('- name: kubernetes', 'use_kubelet: on'),
      log: log.os('kubernetes.namespace_name=shop labels.app=checkout host=node-07'),
    },
    () => {
      s.stage = 2;
      s.t2 = T('Bản ghi sau khi gắn metadata', ['trường', 'giá trị'], [
        ['kubernetes.namespace', 'shop'],
        ['kubernetes.labels.app', 'checkout'],
        ['kubernetes.pod_name', 'checkout-7f9c4-x2k'],
        ['host', 'node-07'],
        ['level, msg, trace_id…', '(từ JSON)'],
      ], [0, 1], 'kernel');
      s.status = ['biết log đến từ app, namespace, node nào', 'kernel'];
    },
  );

  r.step(
    {
      title: 'Che dữ liệu nhạy cảm trước khi rời node',
      note: (
        <>
          <p>
            Một dòng <code>payment failed for an.nguyen@gmail.com, card 4111…</code> gửi đi là dữ liệu cá nhân nằm trong kho log 30 ngày, ai có quyền
            Grafana cũng đọc được. Luật bảo vệ dữ liệu cá nhân (Nghị định 13/2023 ở Việt Nam, GDPR) coi đó là vi phạm.
          </p>
          <p>
            Hai lớp: <b>app</b> không log thẳng object người dùng, che email/số điện thoại bằng redact của logger; <b>agent</b> có thêm bộ lọc regex
            làm lưới an toàn cho code cũ. Che ở nguồn luôn rẻ hơn xoá trong kho sau này.
          </p>
        </>
      ),
      code: 'logger:@redact',
      log: log.ok('email="an***" card="****1111"'),
    },
    () => {
      s.stage = 3;
      s.t1 = T('Trước và sau redact', ['trường', 'trước', 'sau'], [
        ['email', 'an.nguyen@gmail.com', 'an***'],
        ['phone', '0912345678', '***'],
        ['card', '4111111111111111', '****1111'],
      ], [0, 2], 'ok');
      s.status = ['PII bị che trước khi rời node', 'ok'];
    },
  );

  r.step(
    {
      title: 'Lọc và lấy mẫu: không phải dòng nào cũng đáng tiền',
      note: (
        <>
          <p>
            Ở production, log <code>debug</code> bị bỏ tại agent (filter <code>grep</code>), phòng khi ai đó quên tắt. Log truy cập{' '}
            <code>GET /healthz 200</code> từ probe chiếm tới 15% số dòng mà không ai đọc: bỏ hẳn, hoặc giữ 1%.
          </p>
          <p>
            Lấy mẫu phải <b>giữ nguyên</b> mọi dòng <code>warn</code>/<code>error</code>: sự cố hiếm chính là thứ bạn cần. Một cách hay: lấy mẫu
            theo <code>trace_id</code> (giữ trọn vẹn 5% request) thay vì ngẫu nhiên từng dòng, để request được giữ thì đọc được từ đầu đến cuối.
          </p>
        </>
      ),
      code: F('- name: grep', 'exclude: level'),
      log: log.ok('bỏ debug + healthz: −38% số dòng'),
    },
    () => {
      s.stage = 4;
      s.t2 = T('Lượng log theo loại', ['loại', 'tỉ lệ', 'xử lý'], [
        ['debug (lỡ bật)', '23%', 'bỏ ở prod'],
        ['healthz 200', '15%', 'bỏ / giữ 1%'],
        ['info nghiệp vụ', '58%', 'giữ'],
        ['warn / error', '4%', 'giữ 100%'],
      ], [0, 1], 'ok');
      s.status = ['giảm 38% số dòng, giữ mọi lỗi', 'ok'];
    },
  );

  r.step(
    {
      title: 'Buffer, gom lô, nén, gửi',
      note: (
        <>
          <p>
            Bản ghi được gom thành <b>chunk</b> (~2 MB), mỗi giây (<code>flush: 1</code>) gửi lô sang Loki qua HTTP, nén gzip/snappy (log JSON nén
            8–10 lần). Gửi từng dòng một sẽ tốn hàng chục nghìn request mỗi giây.
          </p>
          <p>
            Buffer là chỗ chunk chờ khi backend chưa nhận. Có hai loại: <b>memory</b> (nhanh, mất khi agent chết, giới hạn bởi RAM) và{' '}
            <b>filesystem</b> (ghi ra đĩa node, sống qua restart, chứa được nhiều hơn). Lần này bạn chọn: <b>{bufKind}</b>.
          </p>
        </>
      ),
      code: F('storage.type: filesystem'),
      log: log.os(`[output:loki:loki.0] flush chunk 1.9M (gzip 210K) · buffer ${bufKind}`),
    },
    () => {
      s.stage = 5;
      s.buf = chunks(1);
      s.bufNote = ['lag ~2 s', 'ok'];
      s.pkt = { key: 'l1', at: 'loki', layers: [{ text: 'gzip batch', tone: 'kernel' }] };
      s.hl = ['agent'];
      s.status = ['gom lô mỗi giây, buffer gần rỗng', 'ok'];
    },
  );

  /* ---------- Nhãn và stream ---------- */
  r.step(
    {
      title: 'Loki: nhãn chọn stream, nội dung nén vào chunk',
      note: (
        <>
          <p>
            Loki chỉ <b>index nhãn</b>. Mỗi tổ hợp nhãn khác nhau là một <b>stream</b>; nội dung log của stream được nén vào chunk và đẩy lên S3.
            Truy vấn chọn stream bằng nhãn trước, rồi quét nội dung chunk song song. Vì không index toàn văn, Loki rẻ hơn Elasticsearch nhiều lần.
          </p>
          <p>
            Hệ quả: nhãn phải có <b>ít giá trị</b> (namespace, app, level, env). Mọi thứ có hàng nghìn giá trị (user_id, order_id, trace_id, IP) để
            trong nội dung.
          </p>
        </>
      ),
      code: F('labels: namespace'),
      log:
        labels === 'good'
          ? log.ok('streams đang hoạt động: ~200')
          : log.warn('labels thêm user_id=$user_id → mỗi user một stream'),
    },
    () => {
      s.pkt = null;
      s.hl = ['loki'];
      s.loki = labels === 'good'
        ? { l1: ['nhận bình thường', 'ok'], l2: '{namespace, app, level}', l3: 'chunk nén → S3', streams: '~200 stream', sTone: 'ok' }
        : { l1: ['stream tăng vọt', 'danger'], l2: '{…, user_id}', l3: 'mỗi stream: 1 chunk RAM', streams: '120.000 stream', sTone: 'danger' };
      s.t1 = labels === 'good'
        ? T('Nhãn và số stream', ['nhãn', 'số giá trị'], [
            ['namespace', '6'],
            ['app', '40'],
            ['level', '4 (dùng ~200 tổ hợp)'],
            ['user_id', '(trong nội dung)'],
          ], [3], 'ok')
        : T('Nhãn và số stream', ['nhãn', 'số giá trị'], [
            ['namespace', '6'],
            ['app', '40'],
            ['level', '4'],
            ['user_id', '120.000 user/giờ'],
          ], [3], 'danger');
      s.status = labels === 'good' ? ['ít nhãn, ít stream: Loki khoẻ', 'ok'] : ['cardinality nổ: một nhãn có 120.000 giá trị', 'danger'];
    },
  );

  if (labels === 'bad') {
    r.step(
      {
        title: 'Ingester ngộp, Loki trả 429',
        note: (
          <>
            <p>
              Mỗi stream giữ một chunk đang mở trong RAM của ingester, cộng index. 120.000 stream, phần lớn chỉ có vài dòng: chunk nhỏ, nén kém, RAM
              ingester tăng từ 4 GB lên 28 GB rồi OOMKilled. Trước khi chết, Loki đã bảo vệ mình bằng giới hạn{' '}
              <code>max_global_streams_per_user: 5000</code>: stream mới bị từ chối.
            </p>
            <p>
              Agent nhận <code>429 Too Many Requests</code>, retry vô ích vì lỗi không tự hết, buffer đầy dần. Log của <b>mọi</b> app trong tenant bị
              ảnh hưởng, không chỉ app thêm nhãn.
            </p>
          </>
        ),
        code: L('max_global_streams_per_user'),
        log: log.warn('429: Maximum active stream limit exceeded (limit: 5000 streams)'),
      },
      () => {
        s.loki = { l1: ['429 · ingester OOM', 'danger'], l2: 'stream limit 5000', l3: 'RAM 4 GB → 28 GB', streams: '120.000 stream', sTone: 'danger' };
        s.buf = chunks(5, 'danger');
        s.bufNote = ['429, retry vô ích', 'danger'];
        s.hl = ['loki', 'agent'];
        s.status = ['một nhãn sai làm nghẹt log của cả cụm', 'danger'];
      },
    );
    r.step(
      {
        title: 'Sửa: user_id về nội dung, lọc lúc truy vấn',
        note: (
          <>
            <p>
              Bỏ <code>user_id</code> khỏi <code>labels</code>, giữ nó trong JSON. Truy vấn vẫn tìm được: chọn stream nhỏ bằng nhãn, rồi{' '}
              <code>| json | user_id="u_8812"</code> lọc trên nội dung. Muốn nhanh hơn với trường hay tìm, Loki 3 có <b>structured metadata</b> và bloom
              filter: gắn kèm dòng log mà không tạo stream mới.
            </p>
            <p className="muted">Phòng từ đầu: review cấu hình nhãn như review schema DB, và cảnh báo khi số stream tăng đột biến.</p>
          </>
        ),
        code: L('| json | user_id'),
        log: log.ok('streams: 120.000 → ~200 · 429 hết'),
      },
      () => {
        s.loki = { l1: ['nhận bình thường', 'ok'], l2: '{namespace, app, level}', l3: 'chunk nén → S3', streams: '~200 stream', sTone: 'ok' };
        s.buf = chunks(1);
        s.bufNote = ['lag ~2 s', 'ok'];
        s.t1 = T('Nhãn và số stream (sau khi sửa)', ['nhãn', 'số giá trị'], [
          ['namespace', '6'],
          ['app', '40'],
          ['level', '4'],
          ['user_id', '(trong nội dung)'],
        ], [3], 'ok');
        s.status = ['user_id trong nội dung, không phải nhãn', 'ok'];
      },
    );
  }

  r.step(
    {
      title: 'Truy vấn trong Grafana, nhảy sang trace',
      note: (
        <>
          <p>
            Khách u_8812 báo lỗi thanh toán. Grafana Explore: <code>{'{namespace="shop", app="checkout"}'} | json | user_id="u_8812"</code> ra dòng{' '}
            <code>payment failed</code> có <code>trace_id</code>. Một <b>derived field</b> biến trace_id thành link sang Tempo/Jaeger: thấy ngay
            request đó chậm ở lời gọi ngân hàng 3 giây.
          </p>
          <p className="muted">
            Log trả lời "chuyện gì", trace trả lời "ở đâu, bao lâu", metric trả lời "bao nhiêu". Xem bài{' '}
            <a href="#/lesson/logging-tracing">Logging & tracing</a>.
          </p>
        </>
      ),
      code: L('| json | user_id'),
      log: log.ok('1 dòng khớp · trace_id=4bf92f35… → Tempo: bank.charge 3.0s'),
    },
    () => {
      s.pkt = { key: 'q', at: 'graf', layers: [{ text: 'LogQL', tone: 'dns' }] };
      s.graf = { l1: ['1 dòng khớp', 'ok'], l2: 'payment failed', l3: '→ trace 4bf9…' };
      s.hl = ['graf', 'loki'];
      s.status = ['nhãn → stream → lọc nội dung → trace', 'dns'];
    },
  );

  /* ---------- Backend chậm ---------- */
  if (backend === 'ok') {
    r.step(
      {
        title: 'Ngày bình thường: lag 2 giây, buffer gần rỗng',
        note: (
          <>
            <p>
              Mỗi node đẩy khoảng 780 KB/s. Loki nhận kịp, buffer chỉ có 1–2 chunk, log hiện trong Grafana sau ~2 giây. Nhưng pipeline được thiết kế
              cho ngày <b>xấu</b>: thử đổi Inputs sang "Loki chậm 10 phút" để xem buffer làm việc.
            </p>
          </>
        ),
        log: log.ok('fluentbit_output_retries_total: 0 · lag 2s'),
      },
      () => {
        s.pkt = null;
        s.buf = chunks(1);
        s.bufNote = ['lag ~2 s', 'ok'];
        s.hl = ['agent'];
        s.status = ['ngày bình thường', 'ok'];
      },
    );
  } else {
    r.step(
      {
        title: 'Loki chậm 10 phút: agent retry, buffer đầy dần',
        note: (
          <>
            <p>
              10:20, S3 chậm, ingester Loki trả timeout và 503. Agent không bỏ chunk: nó <b>retry có backoff</b> (1 s, 2 s, 4 s…) và giữ chunk trong
              buffer. Log mới vẫn sinh ra 780 KB/s mỗi node.
            </p>
            <p>
              10 phút cần chứa: 780 KB/s × 600 s ≈ <b>470 MB mỗi node</b>. Câu hỏi là buffer của bạn chứa được bao nhiêu, và khi đầy thì chuyện gì
              xảy ra.
            </p>
          </>
        ),
        log: log.warn('[output:loki:loki.0] HTTP status=503 · retry in 4 seconds'),
      },
      () => {
        s.pkt = { key: 'l1', at: 'agent', layers: [{ text: '503', tone: 'danger' }] };
        s.loki = { l1: ['503 / timeout', 'danger'], l2: 'S3 chậm', l3: 'ingester quá tải', streams: '~200 stream', sTone: 'ok' };
        s.buf = chunks(4, 'kernel');
        s.bufNote = ['đang retry · lag 40 s', 'kernel'];
        s.hl = ['agent', 'loki'];
        s.status = ['backend chậm: log dồn lại ở agent', 'kernel'];
        s.t2 = T('Cần chứa bao nhiêu?', ['đại lượng', 'giá trị'], [
          ['tốc độ mỗi node', '~780 KB/s'],
          ['thời gian sự cố', '600 s'],
          ['cần buffer mỗi node', '≈ 470 MB'],
          [`buffer đang có (${bufKind})`, bufKind === 'memory' ? '50 MB' : '5 GB'],
        ], [2, 3], bufKind === 'memory' ? 'danger' : 'ok');
      },
    );
    if (bufKind === 'memory') {
      r.step(
        {
          title: 'Memory buffer đầy sau 64 giây: tail bị tạm dừng',
          note: (
            <>
              <p>
                50 MB / 780 KB/s ≈ <b>64 giây</b>. Khi chạm <code>mem_buf_limit</code>, Fluent Bit <b>tạm dừng input tail</b> (backpressure): không đọc
                file nữa cho tới khi có chỗ. Đó là thiết kế đúng: nếu không có giới hạn, agent ngốn RAM tới khi bị OOMKilled và mất sạch buffer.
              </p>
              <p>
                Backpressure ở đây không làm chậm app, vì app ghi vào file, không ghi vào agent. Áp lực dồn về <b>file trên node</b>.
              </p>
            </>
          ),
          code: F('mem_buf_limit: 50MB'),
          log: log.warn('[input] tail.0 paused (mem buf overlimit)'),
        },
        () => {
          s.buf = chunks(8, 'danger');
          s.bufNote = ['đầy · tail paused', 'danger'];
          s.pkt = null;
          s.stage = 0;
          s.hl = ['agent', 'node'];
          s.status = ['backpressure: agent ngừng đọc file', 'danger'];
        },
      );
      r.step(
        {
          title: 'kubelet xoay vòng file: log chưa đọc bị xoá',
          note: (
            <>
              <p>
                File vẫn lớn dần trong khi agent đứng im. Mỗi container chỉ được giữ 10 MiB × 5 = 50 MB. Pod payment ồn nhất ghi 400 KB/s: sau ~2 phút,
                kubelet xoay vòng và xoá file cũ nhất, kể cả phần agent chưa kịp đọc. Đúng lúc có sự cố, log của sự cố biến mất.
              </p>
              <p>
                Đây là <b>drop ngầm</b>: không ai thấy lỗi, chỉ thấy một khoảng trống trong Grafana. Theo dõi bằng metric{' '}
                <code>fluentbit_input_paused</code>/thời gian tạm dừng và so số dòng vào/ra.
              </p>
            </>
          ),
          log: log.warn('kubelet: rotate payment-66c2a…/0.log · ~38 MB chưa được đọc'),
        },
        () => {
          s.file = 'xoay vòng: mất phần chưa đọc';
          s.pods[2] = { name: 'payment-66c2a-p4z', line: '400 KB/s · file bị xoay', tone: 'danger' };
          s.hl = ['node'];
          s.status = ['drop ngầm: khoảng trống trong log', 'danger'];
          s.t1 = T('Kết quả sau 10 phút', ['', 'memory 50MB'], [
            ['buffer đầy sau', '~64 s'],
            ['agent tạm dừng', '~9 phút'],
            ['pod ồn nhất mất log', '~7 phút'],
            ['Loki hồi phục', 'chỉ nhận log mới'],
          ], [2], 'danger');
        },
      );
    } else {
      r.step(
        {
          title: 'Filesystem buffer: chunk tràn xuống đĩa node',
          note: (
            <>
              <p>
                Với <code>storage.type: filesystem</code>, chunk được ghi xuống <code>/var/fluent-bit/state</code> (hostPath). Trong RAM chỉ giữ tối
                đa <code>storage.backlog.mem_limit</code>, phần còn lại nằm trên đĩa, giới hạn bởi <code>storage.total_limit_size: 5G</code>. 470 MB
                nằm gọn. Tail vẫn đọc file đều đặn, không có gì bị xoay vòng mất.
              </p>
              <p className="muted">Agent bị restart giữa chừng vẫn còn nguyên chunk trên đĩa: lần chạy sau gửi tiếp.</p>
            </>
          ),
          code: F('storage.total_limit_size: 5G'),
          log: log.ok('storage: 236 chunks trên đĩa (472 MB) · tail vẫn chạy'),
        },
        () => {
          s.buf = chunks(8, 'kernel');
          s.bufNote = ['472 MB trên đĩa · không mất', 'ok'];
          s.hl = ['agent'];
          s.status = ['buffer trên đĩa: chậm nhưng không mất', 'ok'];
        },
      );
      r.step(
        {
          title: 'Loki hồi phục: 14 GB dồn về cùng lúc',
          note: (
            <>
              <p>
                30 node × 470 MB ≈ <b>14 GB</b> tồn đọng, cùng lúc dòng mới vẫn chảy 23 MB/s. Loki giới hạn <code>ingestion_rate_mb: 40</code> mỗi
                tenant, nên chỉ còn ~17 MB/s cho backlog: agent nhận 429, lùi lại, gửi tiếp. Mất khoảng <b>14 phút</b> để đuổi kịp.
              </p>
              <p>
                Trong 14 phút đó, log hiện trên Grafana trễ vài phút. Vì vậy <b>cảnh báo nên dựa trên metric</b>, không dựa trên đếm log: pipeline log
                được phép trễ, cảnh báo thì không.
              </p>
            </>
          ),
          code: L('ingestion_rate_mb', 'ingestion_burst_size_mb'),
          log: log.warn('429 Ingestion rate limit exceeded · retry · backlog giảm dần'),
        },
        () => {
          s.loki = { l1: ['nhận, có giới hạn tốc độ', 'kernel'], l2: '40 MB/s · 429 khi vượt', l3: 'backlog 14 GB', streams: '~200 stream', sTone: 'ok' };
          s.pkt = { key: 'l1', at: 'loki', layers: [{ text: 'backlog', tone: 'kernel' }] };
          s.buf = chunks(3, 'kernel');
          s.bufNote = ['đang xả backlog · lag 6 phút', 'kernel'];
          s.hl = ['loki', 'agent'];
          s.status = ['không mất log, chỉ trễ ~14 phút', 'ok'];
          s.t1 = T('Kết quả sau 10 phút', ['', 'filesystem 5G'], [
            ['dùng trên đĩa mỗi node', '~470 MB'],
            ['agent tạm dừng', 'không'],
            ['log mất', '0'],
            ['đuổi kịp sau hồi phục', '~14 phút'],
          ], [2], 'ok');
        },
      );
    }
    r.step(
      {
        title: 'Drop hay backpressure: chọn có chủ đích',
        note: (
          <>
            <p>Khi phía sau không nhận kịp, chỉ có ba lựa chọn, và mỗi pipeline phải chọn một cách có chủ đích:</p>
            <ul>
              <li>
                <b>Buffer</b> thêm (đĩa): tốn chỗ, đổi lại không mất, chỉ trễ.
              </li>
              <li>
                <b>Backpressure</b>: dừng nguồn. Với file thì an toàn tới khi xoay vòng; với app gửi log đồng bộ qua mạng thì <b>chính app bị chậm</b>.
              </li>
              <li>
                <b>Drop</b> có kiểm soát: bỏ debug/info trước, giữ error. Vector gọi là <code>when_full: drop_newest</code>.
              </li>
            </ul>
            <p className="muted">
              Cùng nguyên lý với bài <a href="#/lesson/backpressure">Backpressure</a>.
            </p>
          </>
        ),
        log: log.os('buffer → backpressure → drop: chọn trước khi sự cố chọn hộ bạn'),
      },
      () => {
        s.pkt = null;
        s.hl = ['agent'];
        s.status = ['buffer, backpressure hay drop?', 'kernel'];
        s.t2 = T('Khi backend chậm', ['chiến lược', 'mất log', 'ảnh hưởng app'], [
          ['memory + tail', 'khi file xoay vòng', 'không'],
          ['filesystem + tail', 'không (tới 5G)', 'không'],
          ['app gửi thẳng, chặn', 'không', 'request chậm'],
          ['drop có ưu tiên', 'debug/info', 'không'],
        ], [bufKind === 'memory' ? 0 : 1], 'kernel');
      },
    );
  }

  /* ---------- Chi phí ---------- */
  r.step(
    {
      title: 'Chi phí: 2 TB/ngày × 30 ngày',
      note: (
        <>
          <p>
            30 ngày giữ log = <b>60 TB</b> dữ liệu gốc. Loki nén ~10 lần, chỉ index nhãn, chunk nằm trên S3 ($0,023/GB-tháng): khoảng 6 TB, chừng{' '}
            <b>$140/tháng</b> tiền lưu trữ. Elasticsearch index toàn văn (cỡ index ≈ 1,1 lần dữ liệu gốc) với 1 bản sao, trên SSD: ~130 TB, tiền đĩa
            đã hơn <b>$10.000/tháng</b>, chưa kể RAM, CPU.
          </p>
          <p>
            Elasticsearch đáng tiền khi cần tìm toàn văn nhanh trên mọi trường (log bảo mật, tìm kiếm tự do). Log vận hành, đã có nhãn tốt, thì Loki rẻ
            hơn hàng chục lần.
          </p>
        </>
      ),
      code: L('retention_period'),
      log: log.os('2 TB/ngày × 30 = 60 TB gốc'),
    },
    () => {
      s.pkt = null;
      s.hl = ['loki'];
      s.t1 = T('Lưu 30 ngày (ước lượng)', ['', 'Loki + S3', 'Elasticsearch'], [
        ['dữ liệu gốc', '60 TB', '60 TB'],
        ['sau nén/index ×bản sao', '~6 TB', '~130 TB SSD'],
        ['tiền lưu trữ / tháng', '~$140', '> $10.000'],
        ['tìm toàn văn', 'chậm hơn', 'nhanh'],
      ], [2], 'kernel');
      s.status = ['chỉ index nhãn = rẻ hơn hàng chục lần', 'kernel'];
    },
  );
  r.step(
    {
      title: 'Giảm chi phí mà không mù',
      note: (
        <>
          <ul>
            <li>
              <b>Mức log theo môi trường</b>: info ở prod, debug bật có thời hạn qua flag, tự tắt sau 30 phút.
            </li>
            <li>
              <b>Bỏ ở nguồn</b>: healthz, log thư viện ồn ào. Rẻ nhất là dòng không bao giờ được ghi.
            </li>
            <li>
              <b>Retention theo namespace</b>: prod 30 ngày, dev/staging 3 ngày; log kiểm toán chép riêng sang S3 lưu 1 năm (lớp lưu trữ lạnh).
            </li>
            <li>
              <b>Chuyển log thành metric</b>: đếm "payment failed" bằng counter trong app thay vì truy vấn log mỗi phút cho dashboard.
            </li>
          </ul>
        </>
      ),
      log: log.ok('2 TB → 1,2 TB/ngày sau khi bỏ debug, healthz'),
    },
    () => {
      s.t2 = T('Trước và sau tối ưu', ['', 'trước', 'sau'], [
        ['GB/ngày', '2.000', '~1.240'],
        ['dòng error giữ lại', '100%', '100%'],
        ['retention dev/staging', '30 ngày', '3 ngày'],
      ], [0], 'ok');
      s.status = ['giảm 38% mà không mất dòng lỗi nào', 'ok'];
    },
  );
  r.step(
    {
      title: 'Giám sát chính pipeline',
      note: (
        <>
          <p>
            Pipeline log hỏng âm thầm: không ai biết log thiếu cho tới đúng lúc cần. Fluent Bit có endpoint metric Prometheus; cảnh báo khi:
          </p>
          <ul>
            <li>
              <code>rate(fluentbit_output_retries_failed_total[5m]) &gt; 0</code>: chunk bị bỏ sau khi hết retry.
            </li>
            <li>Số dòng ra thấp hơn hẳn số dòng vào (bị lọc hay bị mất?).</li>
            <li>Dung lượng buffer filesystem vượt 50% giới hạn; agent restart nhiều lần.</li>
            <li>Loki: tỉ lệ 429/4xx ở distributor, số stream đang hoạt động tăng đột biến.</li>
          </ul>
        </>
      ),
      code: F('http_server: on'),
      log: log.os('fluentbit_input_records_total · fluentbit_output_proc_records_total'),
    },
    () => {
      s.hl = ['agent', 'loki'];
      s.status = ['đo cả số dòng vào và ra', 'kernel'];
    },
  );

  const sum: ReactNode =
    backend === 'slow'
      ? bufKind === 'memory'
        ? 'Memory buffer 50 MB chỉ chịu được ~1 phút sự cố; agent tạm dừng tail, kubelet xoay vòng file và log mất ngầm.'
        : 'Filesystem buffer giữ được ~470 MB mỗi node: không mất log, chỉ trễ; khi Loki hồi phục, backlog bị giới hạn tốc độ và đuổi kịp sau ~14 phút.'
      : 'Ngày bình thường log trễ vài giây; thiết kế pipeline là để chịu được ngày backend chậm.';
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            App ghi JSON ra stdout, agent DaemonSet đọc file, ghép stack trace, gắn metadata, che PII, lọc, buffer rồi gửi lô. {sum}{' '}
            {labels === 'bad' ? 'Một nhãn có 120.000 giá trị đủ làm Loki từ chối log của cả cụm.' : 'Nhãn ít giá trị giữ số stream nhỏ; trường như user_id nằm trong nội dung.'}
          </p>
          <p>
            Thử đổi Inputs: <b>Backend</b> chậm/bình thường, <b>Kiểu buffer</b>, <b>Nhãn</b> tốt/xấu.
          </p>
        </>
      ),
      log: log.ok('stdout → agent → buffer → Loki (nhãn ít) → Grafana → trace'),
    },
    () => {
      s.pkt = null;
      s.hl = [];
      s.stage = null;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const AT: Record<At, [number, number]> = {
  pod: [128, 268],
  file: [200, 268],
  agent: [420, 268],
  loki: [696, 268],
  graf: [884, 268],
};

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const h = (k: string) => s.hl.includes(k);
  const p = s.pkt;
  return (
    <Stage label="Pipeline thu thập log">
      <Box x={12} y={12} w={232} h={240} title="node-07" sub="10 pod · ~1.500 dòng/s" tone="app" active={h('node')}>
        {s.pods.map((pod, i) => (
          <g key={i} className={`tone-${pod.tone}`}>
            <rect x={12} y={50 + i * 52} width={208} height={44} rx={7} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
            <text x={20} y={68 + i * 52} className="label" fontSize={13}>
              {pod.name}
            </text>
            <text x={20} y={86 + i * 52} className="label mono tone-text" fontSize={11} style={{ fill: 'var(--tone)' }}>
              {pod.line}
            </text>
          </g>
        ))}
        <Label x={12} y={226} size={11} mono tone="kernel">
          {s.file}
        </Label>
      </Box>
      <Wire from={[244, 132]} to={[270, 132]} tone="app" active={h('node')} arrow="end" />

      <Box x={270} y={12} w={300} h={240} title="Fluent Bit" sub="DaemonSet · 1 pod mỗi node" tone="kernel" active={h('agent')}>
        {STAGES.map((st, i) => (
          <Label key={i} x={12} y={62 + i * 18} size={13} tone={s.stage === i ? 'kernel' : undefined} weight={s.stage === i ? 700 : 500}>
            {`${s.stage === i ? '▸' : '·'} ${st}`}
          </Label>
        ))}
        <Slots x={12} y={186} items={s.buf.map((b) => ({ id: b.id, text: '', tone: b.tone }))} slotW={30} slotH={22} capacity={8} tone="kernel" label={s.bufLabel} />
        <Label x={12} y={230} size={12} tone={s.bufNote[1]}>
          {s.bufNote[0]}
        </Label>
      </Box>
      <Wire from={[570, 132]} to={[596, 132]} tone="kernel" active={h('agent') || h('loki')} arrow="end" />

      <Box x={596} y={12} w={200} h={240} title="Loki" sub="distributor → ingester" tone="net" active={h('loki')}>
        <Label x={12} y={66} size={13} tone={s.loki.l1[1]}>
          {s.loki.l1[0]}
        </Label>
        <Label x={12} y={102} size={19} weight={700} tone={s.loki.sTone}>
          {s.loki.streams}
        </Label>
        <Label x={12} y={136} size={11} mono>
          {s.loki.l2}
        </Label>
        <Label x={12} y={160} size={11} mono>
          {s.loki.l3}
        </Label>
        <Label x={12} y={220} size={12} tone="muted">
          S3: chunk nén ~10×
        </Label>
      </Box>
      <Wire from={[796, 132]} to={[820, 132]} tone="dns" active={h('graf')} arrow="end" />

      <Box x={820} y={12} w={128} h={240} title="Grafana" sub="Explore" tone="dns" active={h('graf')}>
        <Label x={12} y={66} size={13} tone={s.graf.l1[1]}>
          {s.graf.l1[0]}
        </Label>
        <Label x={12} y={90} size={12}>
          {s.graf.l2}
        </Label>
        <Label x={12} y={112} size={12} tone="dns">
          {s.graf.l3}
        </Label>
        <Label x={12} y={220} size={12} tone="muted">
          Tempo (trace)
        </Label>
      </Box>

      {p && <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} caption={p.caption} />}

      <Label x={12} y={302} size={14} tone={s.status[1]}>
        {s.status[0]}
      </Label>

      <Html x={12} y={312} w={460} h={216}>
        {s.t1.head.length > 0 ? <MiniTable title={s.t1.title} tone={s.t1.tone} head={s.t1.head} rows={s.t1.rows} highlight={s.t1.hl} /> : <div />}
      </Html>
      <Html x={488} y={312} w={460} h={216}>
        {s.t2.head.length > 0 ? <MiniTable title={s.t2.title} tone={s.t2.tone} head={s.t2.head} rows={s.t2.rows} highlight={s.t2.hl} /> : <div />}
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần pipeline log?</h2>
      <p>
        Khi hệ thống có hàng trăm pod, log nằm rải rác trên hàng chục node và biến mất cùng pod. Pipeline log gom chúng về một kho có thể truy vấn
        theo thời gian, theo service, theo request, và giữ lại sau khi pod đã chết. Nó cũng là hệ thống <b>tốn tiền</b> và <b>dễ hỏng âm thầm</b>{' '}
        bậc nhất trong hạ tầng quan sát, nên cần được thiết kế như một hệ thống thật.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>App ghi JSON một dòng ra stdout, mức log theo môi trường, có trace_id.</li>
        <li>Container runtime ghi ra <code>/var/log/pods/…</code> (CRI format); kubelet xoay vòng 10 MiB × 5 file mỗi container.</li>
        <li>Agent DaemonSet (Fluent Bit, Vector, Grafana Alloy) tail file, nhớ offset, ghép multiline, gắn metadata Kubernetes, che PII, lọc.</li>
        <li>Buffer (memory/filesystem) → gom lô, nén → gửi backend, retry có backoff.</li>
        <li>Backend: Loki (index nhãn, chunk trên S3) hoặc Elasticsearch/OpenSearch (index toàn văn).</li>
        <li>Grafana/Kibana truy vấn; derived field nối trace_id sang Tempo/Jaeger.</li>
      </ol>

      <h2>So sánh lựa chọn</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Loki</th>
            <th>Elasticsearch / OpenSearch</th>
            <th>Dịch vụ quản lý (CloudWatch, Datadog)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Index</td>
            <td>chỉ nhãn</td>
            <td>toàn văn, mọi trường</td>
            <td>tuỳ dịch vụ</td>
          </tr>
          <tr>
            <td>Chi phí lưu trữ</td>
            <td>thấp (S3)</td>
            <td>cao (SSD, RAM)</td>
            <td>tính theo GB nạp vào, thường cao nhất</td>
          </tr>
          <tr>
            <td>Truy vấn tự do</td>
            <td>chậm nếu không chọn được stream nhỏ</td>
            <td>nhanh</td>
            <td>nhanh</td>
          </tr>
          <tr>
            <td>Bẫy chính</td>
            <td>cardinality nhãn</td>
            <td>mapping explosion, shard quá nhiều</td>
            <td>hoá đơn</td>
          </tr>
        </tbody>
      </table>
      <table>
        <thead>
          <tr>
            <th>Buffer</th>
            <th>Agent restart</th>
            <th>Backend chậm 10 phút</th>
            <th>Chi phí</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>memory (mem_buf_limit 50MB)</td>
            <td>mất chunk trong RAM</td>
            <td>đầy sau ~1 phút, tail tạm dừng, có thể mất khi file xoay vòng</td>
            <td>RAM</td>
          </tr>
          <tr>
            <td>filesystem (5G)</td>
            <td>gửi tiếp từ đĩa</td>
            <td>chứa được ~470 MB/node, không mất</td>
            <td>đĩa node, I/O</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp / hiểu nhầm</h2>
      <ul>
        <li>
          <b>Nhãn có cardinality cao</b> (user_id, trace_id, path có id, IP): Loki ngộp, 429 cho cả tenant. Để trong nội dung.
        </li>
        <li>
          <b>Log text nhiều dòng</b>: stack trace bị tách thành hàng chục bản ghi. Log JSON hoặc dùng multiline parser.
        </li>
        <li>
          <b>App gửi log thẳng tới backend, đồng bộ</b>: backend chậm làm API chậm. Ghi stdout, để agent lo.
        </li>
        <li>
          <b>Không có <code>db</code> cho tail</b>: agent restart đọc lại từ đầu (log trùng, đột biến tải) hoặc bỏ sót.
        </li>
        <li>
          <b>Log PII</b> (email, số thẻ, token, header Authorization): vi phạm pháp luật, khó xoá khỏi kho.
        </li>
        <li>
          <b>Cảnh báo dựa trên đếm log</b>: log trễ vài phút khi pipeline nghẽn. Dùng metric cho cảnh báo.
        </li>
        <li>
          <b>Debug bật vĩnh viễn ở prod</b>: hoá đơn tăng gấp đôi, đôi khi còn làm đầy ổ node (bài{' '}
          <a href="#/lesson/disk-full-incident">Sự cố đầy ổ đĩa</a>).
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          Vector dùng ngôn ngữ VRL cho biến đổi, có <code>buffer.type = "disk"</code> và <code>when_full = "block" | "drop_newest"</code>.
        </li>
        <li>OpenTelemetry Collector cũng nhận log (filelog receiver), thống nhất một agent cho metric, trace, log.</li>
        <li>
          Ở quy mô lớn, thêm Kafka giữa agent và backend làm buffer chung nhiều giờ, cho phép nhiều backend cùng đọc (Loki cho vận hành, S3 cho
          kiểm toán).
        </li>
        <li>
          Liên quan: <a href="#/lesson/logging-tracing">Logging & tracing</a>, <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a>,{' '}
          <a href="#/lesson/backpressure">Backpressure</a>, <a href="#/lesson/k8s-architecture">Kiến trúc Kubernetes</a>,{' '}
          <a href="#/lesson/slo-alerting">SLO & cảnh báo</a>.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`kubectl -n logging get ds fluent-bit -o wide          # mỗi node một pod
sudo ls -la /var/log/pods/shop_checkout-*/checkout/   # file CRI, 0.log + bản đã xoay
sudo tail -n 2 /var/log/pods/shop_checkout-*/checkout/0.log
kubectl -n logging port-forward ds/fluent-bit 2020 &
curl -s localhost:2020/api/v2/metrics/prometheus | grep -E 'retries|dropped|records_total'
logcli series '{namespace="shop"}' --analyze-labels   # nhãn nào nhiều giá trị nhất
logcli query '{namespace="shop", app="checkout"} | json | user_id="u_8812"' --since 1h`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'log-pipeline',
  section: 'infra',
  order: 760,
  level: 'Middle',
  title: 'Pipeline thu thập log',
  short: 'Agent, buffer, retention, chi phí',
  summary:
    'Đưa log từ hàng trăm pod về một chỗ: agent thu thập, buffer khi backend chậm, index theo nhãn, cardinality, sampling và chi phí lưu trữ.',
  code: [
    { name: 'logger', lang: 'go', source: '', variants: LOGGER, caption: 'Code của bạn: log JSON có cấu trúc ra stdout' },
    { name: 'fluent-bit.yaml', lang: 'yaml', source: FB, caption: 'Agent Fluent Bit (DaemonSet) trên mỗi node' },
    { name: 'loki.yaml', lang: 'yaml', source: LOKI, caption: 'Giới hạn của Loki và truy vấn LogQL' },
  ],
  inputs: [
    {
      key: 'backend',
      label: 'Backend (Loki)',
      type: 'select',
      options: [
        { value: 'ok', label: 'Bình thường' },
        { value: 'slow', label: 'Chậm / lỗi 10 phút' },
      ],
    },
    {
      key: 'buffer',
      label: 'Kiểu buffer của agent',
      type: 'select',
      options: [
        { value: 'filesystem', label: 'filesystem (đĩa node, 5G)' },
        { value: 'memory', label: 'memory (50MB)' },
      ],
    },
    {
      key: 'labels',
      label: 'Nhãn gửi Loki',
      type: 'select',
      options: [
        { value: 'good', label: 'Tốt: namespace, app, level' },
        { value: 'bad', label: 'Xấu: thêm user_id' },
      ],
    },
  ],
  defaults: { backend: 'slow', buffer: 'memory', labels: 'good' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'App, pod, dòng log' },
    { tone: 'kernel', label: 'Agent, buffer, file trên node' },
    { tone: 'net', label: 'Loki' },
    { tone: 'dns', label: 'Grafana, trace' },
    { tone: 'danger', label: 'Mất log / quá tải' },
    { tone: 'ok', label: 'Hoạt động tốt' },
  ],
};

export default lesson;
