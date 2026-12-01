import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Mover, Pill, Slots, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Part = 'start' | 'header' | 'blank' | 'body';
interface Line {
  t: string;
  part: Part;
}
interface Panel {
  title: string;
  lines: Line[];
  shown: number;
  hl: number[];
}
interface Msg {
  id: string;
  dir: 'cs' | 'sc';
  text: string;
  tone: Tone;
}
interface S {
  msgs: Msg[];
  req: Panel | null;
  resp: Panel | null;
  rtts: { id: string; text: string; tone: Tone }[];
  conns: number;
  conn: 'none' | 'syn' | 'open' | 'closed';
  cap: number;
}

interface Ex {
  method: string;
  path: string;
  reqHeaders: [string, string][];
  reqBody?: string;
  status: number;
  reason: string;
  respHeaders: [string, string][];
  respBody?: string;
}

const EXAMPLES: Ex[] = [
  {
    method: 'GET',
    path: '/api/products?page=1',
    reqHeaders: [['Accept', 'application/json']],
    status: 200,
    reason: 'OK',
    respHeaders: [
      ['Content-Type', 'application/json'],
      ['ETag', '"v7"'],
    ],
    respBody: '[{"id":7,"name":"Ao","price":150}]',
  },
  {
    method: 'POST',
    path: '/api/cart',
    reqHeaders: [['Content-Type', 'application/json']],
    reqBody: '{"id":7,"qty":2}',
    status: 201,
    reason: 'Created',
    respHeaders: [
      ['Location', '/api/cart/42'],
      ['Content-Type', 'application/json'],
    ],
    respBody: '{"cartId":42}',
  },
  {
    method: 'GET',
    path: '/api/cart/99',
    reqHeaders: [['Accept', 'application/json']],
    status: 404,
    reason: 'Not Found',
    respHeaders: [['Content-Type', 'application/json']],
    respBody: '{"error":"not found"}',
  },
  {
    method: 'GET',
    path: '/api/products?page=1',
    reqHeaders: [['If-None-Match', '"v7"']],
    status: 304,
    reason: 'Not Modified',
    respHeaders: [['ETag', '"v7"']],
  },
];

const bytes = (s: string) => new TextEncoder().encode(s).length;

function reqLines(ex: Ex, ka: boolean): Line[] {
  const L: Line[] = [
    { t: `${ex.method} ${ex.path} HTTP/1.1`, part: 'start' },
    { t: 'Host: shop.vn', part: 'header' },
  ];
  for (const [k, v] of ex.reqHeaders) L.push({ t: `${k}: ${v}`, part: 'header' });
  if (ex.reqBody) L.push({ t: `Content-Length: ${bytes(ex.reqBody)}`, part: 'header' });
  L.push({ t: `Connection: ${ka ? 'keep-alive' : 'close'}`, part: 'header' });
  L.push({ t: '', part: 'blank' });
  if (ex.reqBody) L.push({ t: ex.reqBody, part: 'body' });
  return L;
}

function respLines(ex: Ex, ka: boolean): Line[] {
  const L: Line[] = [{ t: `HTTP/1.1 ${ex.status} ${ex.reason}`, part: 'start' }];
  for (const [k, v] of ex.respHeaders) L.push({ t: `${k}: ${v}`, part: 'header' });
  if (ex.respBody) L.push({ t: `Content-Length: ${bytes(ex.respBody)}`, part: 'header' });
  L.push({ t: ka ? 'Keep-Alive: timeout=5' : 'Connection: close', part: 'header' });
  L.push({ t: '', part: 'blank' });
  if (ex.respBody) L.push({ t: ex.respBody, part: 'body' });
  return L;
}

const statusTone = (st: number): Tone => (st >= 400 ? 'danger' : st >= 300 ? 'dns' : 'ok');

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'client.go',
    source: `// client.go: gửi nhiều request tới cùng một server
var client = &http.Client{Transport: &http.Transport{DisableKeepAlives: false}} // true: mỗi request 1 kết nối «agent»

func send(method, path string, headers map[string]string, body string) (int, string) {
	req, _ := http.NewRequest(method, "http://shop.vn"+path, strings.NewReader(body)) «request»
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	res, err := client.Do(req) // ghi request (body sau dòng trống), chờ status line + header «end»
	if err != nil {
		return 0, err.Error()
	}
	defer res.Body.Close() // đọc hết body → kết nối quay lại pool
	data, _ := io.ReadAll(res.Body) // đọc từng chunk tới đủ Content-Length byte «data,done»
	return res.StatusCode, string(data)
}

func main() { «main»
	send("GET", "/api/products?page=1", map[string]string{"Accept": "application/json"}, "") «main,call1»
	send("POST", "/api/cart", map[string]string{"Content-Type": "application/json"}, \`{"id":7,"qty":2}\`) «main,call2»
	send("GET", "/api/cart/99", map[string]string{"Accept": "application/json"}, "") «main,call3»
	send("GET", "/api/products?page=1", map[string]string{"If-None-Match": \`"v7"\`}, "") «main,call4»
} «main»
`,
  },
  node: {
    file: 'client.ts',
    source: `// client.ts: gửi nhiều request tới cùng một server
import http from "node:http";

const agent = new http.Agent({ keepAlive: true }); // false: mỗi request 1 kết nối «agent»

function send(method: string, path: string, headers: Record<string, string> = {}, body?: string) {
  return new Promise<{ status?: number; data: string }>((resolve) => {
    const req = http.request({ host: "shop.vn", method, path, headers, agent }, (res) => { «request»
      // tới đây: đã nhận status line + toàn bộ header
      let data = "";
      res.on("data", (chunk) => (data += chunk)); «data»
      res.on("end", () => resolve({ status: res.statusCode, data })); // đủ Content-Length byte «done»
    });
    if (body) req.write(body); // body đi sau dòng trống
    req.end(); // xong request: kernel gửi các byte đi «end»
  });
}

async function main() { «main»
  await send("GET", "/api/products?page=1", { Accept: "application/json" }); «main,call1»
  await send("POST", "/api/cart", { "Content-Type": "application/json" }, '{"id":7,"qty":2}'); «main,call2»
  await send("GET", "/api/cart/99", { Accept: "application/json" }); «main,call3»
  await send("GET", "/api/products?page=1", { "If-None-Match": '"v7"' }); «main,call4»
} «main»
main(); «main»
`,
  },
  java: {
    file: 'ShopClient.java',
    source: `// ShopClient.java: gửi nhiều request tới cùng một server (Spring RestClient + JDK HttpClient)
@Component
class ShopClient implements CommandLineRunner {
  // JDK HttpClient giữ pool kết nối keep-alive; -Djdk.httpclient.keepalive.timeout=0: mỗi request 1 kết nối «agent»
  private final RestClient http = RestClient.builder().baseUrl("http://shop.vn") «agent»
      .requestFactory(new JdkClientHttpRequestFactory(HttpClient.newBuilder().version(HTTP_1_1).build())).build();

  ResponseEntity<String> send(HttpMethod method, String path, String header, String value, String body) {
    var req = http.method(method).uri(path).header(header, value); «request»
    if (body != null) req = req.body(body); // body đi sau dòng trống
    return req.retrieve() // gửi request, chờ status line + header «end»
        .onStatus(status -> true, (rq, rs) -> {}) // 304/404 không ném lỗi
        .toEntity(String.class); // đọc body tới đủ Content-Length byte «data,done»
  }

  @Override
  public void run(String... args) { «main»
    send(GET, "/api/products?page=1", "Accept", "application/json", null); «main,call1»
    send(POST, "/api/cart", "Content-Type", "application/json", "{\\"id\\":7,\\"qty\\":2}"); «main,call2»
    send(GET, "/api/cart/99", "Accept", "application/json", null); «main,call3»
    send(GET, "/api/products?page=1", "If-None-Match", "\\"v7\\"", null); «main,call4»
  } «main»
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: gửi nhiều request tới cùng một server (HttpClient)
using System.Text;

var http = new HttpClient { BaseAddress = new Uri("http://shop.vn") }; // giữ pool kết nối keep-alive
http.DefaultRequestHeaders.ConnectionClose = false; // true: mỗi request 1 kết nối «agent»

async Task<(int, string)> Send(HttpMethod method, string path, (string, string) header, string? body = null)
{
    var req = new HttpRequestMessage(method, path); «request»
    if (body != null) req.Content = new StringContent(body, Encoding.UTF8, header.Item2); // body đi sau dòng trống
    else req.Headers.TryAddWithoutValidation(header.Item1, header.Item2);
    using var res = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead); // gửi, chờ status line + header «end»
    var data = await res.Content.ReadAsStringAsync(); // đọc từng chunk tới đủ Content-Length byte «data,done»
    return ((int)res.StatusCode, data);
}

await Send(HttpMethod.Get, "/api/products?page=1", ("Accept", "application/json")); «main,call1»
await Send(HttpMethod.Post, "/api/cart", ("Content-Type", "application/json"), """{"id":7,"qty":2}"""); «main,call2»
await Send(HttpMethod.Get, "/api/cart/99", ("Accept", "application/json")); «main,call3»
await Send(HttpMethod.Get, "/api/products?page=1", ("If-None-Match", "\\"v7\\"")); «main,call4»
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: gửi nhiều request tới cùng một server (reqwest)
async fn send(http: &Client, method: Method, path: &str, header: (&str, &str), body: Option<&'static str>)
    -> reqwest::Result<(u16, String)> {
    let mut req = http.request(method, format!("http://shop.vn{path}")).header(header.0, header.1); «request»
    if let Some(b) = body { req = req.body(b); } // body đi sau dòng trống
    let res = req.send().await?; // gửi, chờ status line + header «end»
    let status = res.status().as_u16();
    Ok((status, res.text().await?)) // đọc từng chunk tới đủ Content-Length byte «data,done»
}

#[tokio::main]
async fn main() -> reqwest::Result<()> { «main»
    // Client giữ pool kết nối keep-alive; pool_max_idle_per_host(0): mỗi request 1 kết nối
    let http = Client::builder().pool_idle_timeout(Duration::from_secs(90)).build()?; «agent»
    send(&http, Method::GET, "/api/products?page=1", ("Accept", "application/json"), None).await?; «main,call1»
    send(&http, Method::POST, "/api/cart", ("Content-Type", "application/json"), Some(r#"{"id":7,"qty":2}"#)).await?; «main,call2»
    send(&http, Method::GET, "/api/cart/99", ("Accept", "application/json"), None).await?; «main,call3»
    send(&http, Method::GET, "/api/products?page=1", ("If-None-Match", r#""v7""#), None).await?; «main,call4»
    Ok(()) «main»
} «main»
`,
  },
};

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'server.go',
    source: `// server.go: chạy trên shop.vn:80
func handler(w http.ResponseWriter, r *http.Request) {
	// net/http đã parse xong request line + header (tới dòng trống)
	log.Println(r.Method, r.URL, r.Host) «log»
	if strings.HasPrefix(r.URL.Path, "/api/products") { «route»
		if r.Header.Get("If-None-Match") == \`"v7"\` {
			w.Header().Set("ETag", \`"v7"\`)
			w.WriteHeader(304) // client đã có bản mới nhất; 304 không có body «notmodified»
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("ETag", \`"v7"\`)
		w.WriteHeader(200) «ok»
		w.Write([]byte(\`[{"id":7,"name":"Ao","price":150}]\`)) // net/http tự thêm Content-Length «body»
		return
	}
	if r.Method == "POST" && r.URL.Path == "/api/cart" {
		io.ReadAll(r.Body) // đọc đúng Content-Length byte
		w.Header().Set("Location", "/api/cart/42")
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(201) «created»
		w.Write([]byte(\`{"cartId":42}\`))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(404) «notfound»
	w.Write([]byte(\`{"error":"not found"}\`))
}

func main() {
	srv := &http.Server{Addr: ":80", Handler: http.HandlerFunc(handler),
		IdleTimeout: 5 * time.Second} // kết nối rảnh quá 5 giây thì server đóng «keepalive»
	log.Fatal(srv.ListenAndServe())
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: chạy trên shop.vn:80
import http from "node:http";

const server = http.createServer((req, res) => {
  // Node đã parse xong request line + header (tới dòng trống)
  console.log(req.method, req.url, req.headers.host); «log»
  if (req.url?.startsWith("/api/products")) { «route»
    if (req.headers["if-none-match"] === '"v7"') {
      res.writeHead(304, { ETag: '"v7"' }); // client đã có bản mới nhất «notmodified»
      return res.end(); // 304 không có body
    }
    const body = '[{"id":7,"name":"Ao","price":150}]';
    res.writeHead(200, { "Content-Type": "application/json", ETag: '"v7"' }); «ok»
    return res.end(body); // Node tự thêm Content-Length «body»
  }
  if (req.method === "POST" && req.url === "/api/cart") {
    let raw = "";
    req.on("data", (c) => (raw += c)); // đọc đúng Content-Length byte
    req.on("end", () => {
      res.writeHead(201, { Location: "/api/cart/42", "Content-Type": "application/json" }); «created»
      res.end('{"cartId":42}');
    });
    return;
  }
  res.writeHead(404, { "Content-Type": "application/json" }); «notfound»
  res.end('{"error":"not found"}');
});
server.keepAliveTimeout = 5000; // kết nối rảnh quá 5 giây thì server đóng «keepalive»
server.listen(80);
`,
  },
  java: {
    file: 'ShopController.java',
    source: `// ShopController.java: chạy trên shop.vn:80 (Spring Boot)
// application.properties: server.port=80, server.tomcat.keep-alive-timeout=5s (rảnh quá 5 giây thì đóng) «keepalive»
@RestController
class ShopController {
  private static final Logger log = LoggerFactory.getLogger(ShopController.class);

  @GetMapping("/api/products") «route»
  ResponseEntity<?> products(HttpServletRequest req, @RequestHeader(name = "If-None-Match", required = false) String inm) {
    // Tomcat đã parse xong request line + header (tới dòng trống)
    log.info("{} {} {}", req.getMethod(), req.getRequestURI(), req.getHeader("Host")); «log»
    if ("\\"v7\\"".equals(inm)) {
      return ResponseEntity.status(304).eTag("v7").build(); // client đã có bản mới nhất; 304 không có body «notmodified»
    }
    return ResponseEntity.ok().contentType(MediaType.APPLICATION_JSON).eTag("v7") «ok»
        .body(List.of(Map.of("id", 7, "name", "Ao", "price", 150))); // Spring tự thêm Content-Length «body»
  }

  @PostMapping("/api/cart")
  ResponseEntity<?> addToCart(@RequestBody Map<String, Object> item) { // đọc đúng Content-Length byte
    return ResponseEntity.created(URI.create("/api/cart/42")).body(Map.of("cartId", 42)); «created»
  }
  // URL khác: không khớp mapping nào → Spring trả 404 «notfound»
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: chạy trên shop.vn:80 (ASP.NET Core minimal API)
var builder = WebApplication.CreateBuilder(args);
builder.WebHost.ConfigureKestrel(k => k.Limits.KeepAliveTimeout = TimeSpan.FromSeconds(5)); // rảnh quá 5 giây thì đóng «keepalive»
var app = builder.Build();

app.Use(async (ctx, next) =>
{
    // Kestrel đã parse xong request line + header (tới dòng trống)
    app.Logger.LogInformation("{M} {P} {H}", ctx.Request.Method, ctx.Request.Path, ctx.Request.Host); «log»
    await next();
});

app.MapGet("/api/products", (HttpContext ctx) => «route»
{
    ctx.Response.Headers.ETag = "\\"v7\\"";
    if (ctx.Request.Headers.IfNoneMatch == "\\"v7\\"")
        return Results.StatusCode(304); // client đã có bản mới nhất; 304 không có body «notmodified»
    return Results.Text("""[{"id":7,"name":"Ao","price":150}]""", «ok»
        "application/json"); // status 200 + body JSON «body»
});

app.MapPost("/api/cart", (JsonElement item) => // đọc đúng Content-Length byte
    Results.Created("/api/cart/42", new { cartId = 42 })); «created»

// URL khác: không khớp route nào → 404 «notfound»
app.Run("http://0.0.0.0:80");
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: chạy trên shop.vn:80 (axum)
async fn products(method: Method, uri: Uri, headers: HeaderMap) -> Response {
    // hyper đã parse xong request line + header (tới dòng trống)
    tracing::info!("{method} {uri} {:?}", headers.get(HOST)); «log»
    if headers.get(IF_NONE_MATCH).is_some_and(|v| v == r#""v7""#) {
        return (StatusCode::NOT_MODIFIED, [(ETAG, r#""v7""#)]).into_response(); // 304 không có body «notmodified»
    }
    let body = r#"[{"id":7,"name":"Ao","price":150}]"#;
    (StatusCode::OK, [(CONTENT_TYPE, "application/json"), (ETAG, r#""v7""#)], «ok»
        body).into_response() // hyper tự thêm Content-Length «body»
}

async fn add_to_cart(Json(_item): Json<Value>) -> impl IntoResponse { // đọc đúng Content-Length byte
    (StatusCode::CREATED, [(LOCATION, "/api/cart/42")], Json(json!({ "cartId": 42 }))) «created»
}

#[tokio::main]
async fn main() {
    let app = Router::new()
        .route("/api/products", get(products)) «route»
        .route("/api/cart", post(add_to_cart));
    // URL khác: không khớp route nào → 404 «notfound»
    let listener = tokio::net::TcpListener::bind("0.0.0.0:80").await.unwrap();
    // hyper giữ kết nối keep-alive; đóng kết nối rảnh sau 5 s: thêm timeout qua hyper-util «keepalive»
    axum::serve(listener, app).await.unwrap();
}
`,
  },
};
const CALL = ['client:@call1', 'client:@call2', 'client:@call3', 'client:@call4'];

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const KA = inputs.keepAlive !== false;
  const N = Math.max(1, Math.min(4, Number(inputs.requests ?? 3)));
  const r = recorder<S>({ msgs: [], req: null, resp: null, rtts: [], conns: 0, conn: 'none', cap: 2 * N });
  const s = r.state;
  let mid = 0;
  const send = (dir: 'cs' | 'sc', text: string, tone: Tone) => {
    s.msgs.push({ id: `m${mid++}`, dir, text, tone });
  };
  const rttCount = () => s.rtts.length;

  r.step({
    title: `Mục tiêu: gửi ${N} request tới shop.vn`,
    note: (
      <>
        <p>
          HTTP là <b>giao thức dạng văn bản</b>: request và response chỉ là các dòng chữ gửi qua một kết nối TCP. Bài này mở từng
          dòng ra xem, rồi đếm xem gửi {N} request thì tốn bao nhiêu <b>round-trip (RTT)</b>.
        </p>
        <p>
          Chế độ hiện tại: <b>{KA ? 'keep-alive BẬT' : 'keep-alive TẮT'}</b>.{' '}
          {KA
            ? 'Các request sẽ dùng chung một kết nối TCP.'
            : 'Mỗi request sẽ mở một kết nối TCP mới và đóng ngay sau khi có response.'}{' '}
          Thanh dưới cùng đếm RTT; ô trống là thời gian tiết kiệm được so với trường hợp tệ nhất.
        </p>
      </>
    ),
    code: 'client:@agent',
    log: log.app(`keepAlive=${KA}, requests=${N}`),
  });

  const handshake = (k: number) => {
    r.step(
      {
        title: k === 1 ? 'Chưa có kết nối: kernel gửi SYN' : `Request mới, kết nối mới #${k}: lại SYN`,
        note:
          k === 1 ? (
            <p>
              HTTP/1.1 chạy trên TCP, nên trước khi gửi được chữ nào phải có kết nối. Pool kết nối của HTTP client (Agent của Node, Transport của Go…) chưa có socket rảnh nào tới{' '}
              <code>shop.vn:80</code>, nên nó mở socket mới và kernel gửi <b>SYN</b>. (Chi tiết: bài{' '}
              <a href="#/lesson/tcp-handshake">TCP handshake</a>.)
            </p>
          ) : (
            <p>
              Kết nối trước đã bị đóng vì <code>Connection: close</code>. Muốn gửi request tiếp theo, client phải bắt tay TCP{' '}
              <b>lại từ đầu</b>: thêm một RTT chỉ để "bắt tay", chưa gửi được byte HTTP nào. Kernel client phải cấp cổng nguồn mới, còn
              server (bên đóng trước) phải giữ socket cũ trong TIME_WAIT.
            </p>
          ),
        code: 'client:@request',
        log: log.os(`connect(shop.vn:80) → SYN (kết nối #${k})`),
      },
      () => {
        s.conns = k;
        s.conn = 'syn';
        send('cs', 'SYN', 'kernel');
      },
    );
    r.step(
      {
        title: 'SYN-ACK rồi ACK: kết nối sẵn sàng (1 RTT)',
        note: (
          <p>
            Server trả <b>SYN-ACK</b>, client gửi <b>ACK</b>. Từ lúc gửi SYN tới lúc nhận SYN-ACK là đúng <b>1 RTT</b>. Với RTT 50 ms,
            đó là 50 ms "chết" trước khi request đầu tiên được phép đi.
          </p>
        ),
        log: log.net(`TCP #${k} ESTABLISHED (+1 RTT)`),
      },
      () => {
        send('sc', 'SYN-ACK', 'kernel');
        send('cs', 'ACK', 'kernel');
        s.conn = 'open';
        s.rtts.push({ id: `tcp${k}`, text: `TCP #${k}`, tone: 'kernel' });
      },
    );
  };

  for (let i = 0; i < N; i++) {
    const ex = EXAMPLES[i];
    const rq = reqLines(ex, KA);
    const rs = respLines(ex, KA);
    const tag = `${ex.method} ${ex.path}`;
    const reqTitle = `Request #${i + 1} (client → server)`;
    const respTitle = `Response #${i + 1} (server → client)`;

    if (s.conn !== 'open') handshake(s.conns + 1);
    else
      r.step(
        {
          title: `Request #${i + 1}: dùng lại kết nối #${s.conns}`,
          note: (
            <p>
              Kết nối cũ vẫn <b>ESTABLISHED</b> và đang rảnh trong pool kết nối của client. Không cần SYN, không mất RTT bắt tay: request đi
              ngay. Đây chính là lợi ích của <b>keep-alive</b>.
            </p>
          ),
          code: CALL[i],
          log: log.os(`agent: tái sử dụng socket #${s.conns}`),
        },
        () => {
          s.req = { title: reqTitle, lines: rq, shown: 0, hl: [] };
          s.resp = null;
        },
      );

    if (i === 0) {
      const hdrIdx = rq.map((l, j) => (l.part === 'header' && !l.t.startsWith('Connection') ? j : -1)).filter((j) => j >= 0);
      const connIdx = rq.findIndex((l) => l.t.startsWith('Connection'));
      const blankIdx = rq.findIndex((l) => l.part === 'blank');
      r.step(
        {
          title: 'Dòng 1: request line',
          note: (
            <>
              <p>
                Dòng đầu tiên gồm 3 phần cách nhau bởi dấu cách: <b>method</b> (<code>GET</code>: muốn đọc), <b>đường dẫn</b> (
                <code>/api/products?page=1</code>, gồm cả query string) và <b>phiên bản</b> (<code>HTTP/1.1</code>).
              </p>
              <p>
                Mỗi dòng kết thúc bằng hai byte <code>\r\n</code> (CR LF). Đó là cách server biết một dòng đã hết.
              </p>
            </>
          ),
          code: CALL[0],
          log: log.app(`soạn: ${rq[0].t}`),
        },
        () => {
          s.req = { title: reqTitle, lines: rq, shown: 1, hl: [0] };
        },
      );
      r.step(
        {
          title: 'Các header: cặp "Tên: giá trị"',
          note: (
            <>
              <p>
                Mỗi header một dòng. <code>Host</code> là header <b>bắt buộc</b> trong HTTP/1.1: một IP có thể chứa nhiều website
                (virtual hosting), server nhìn Host để biết bạn muốn site nào. <code>Accept</code> nói client muốn nhận kiểu dữ liệu
                gì.
              </p>
              <p className="muted">Tên header không phân biệt hoa thường: Node đưa tất cả về chữ thường, Go chuẩn hoá về dạng Accept-Encoding, các framework khác tra cứu không phân biệt hoa thường.</p>
            </>
          ),
          code: 'client:@request',
        },
        () => {
          s.req!.shown = connIdx;
          s.req!.hl = hdrIdx;
        },
      );
      r.step(
        {
          title: `Connection: ${KA ? 'keep-alive' : 'close'}`,
          note: KA ? (
            <p>
              Client báo: "xong request này đừng đóng kết nối, tôi còn gửi tiếp". Trong HTTP/1.1, giữ kết nối là <b>mặc định</b>;
              header này chủ yếu để nói rõ ý định (HTTP/1.0 thì bắt buộc phải có).
            </p>
          ) : (
            <p>
              Client báo: "trả lời xong thì <b>đóng kết nối</b>". Mỗi request sẽ cần một kết nối TCP riêng. Đơn giản, nhưng sẽ thấy cái
              giá phải trả ở các request sau.
            </p>
          ),
          code: 'client:@agent',
        },
        () => {
          s.req!.shown = connIdx + 1;
          s.req!.hl = [connIdx];
        },
      );
      r.step(
        {
          title: 'Dòng trống: hết phần header',
          note: (
            <p>
              Một dòng rỗng (chỉ có <code>\r\n</code>) báo "header đã hết". Server đọc byte cho tới khi gặp chuỗi{' '}
              <code>\r\n\r\n</code> thì biết phần đầu message đã đủ. <code>GET</code> không có body, nên request kết thúc ngay tại đây.
            </p>
          ),
          code: 'client:@end',
        },
        () => {
          s.req!.shown = rq.length;
          s.req!.hl = [blankIdx];
        },
      );
      r.step(
        {
          title: 'write(): các byte đi qua kết nối TCP',
          note: (
            <p>
              Thư viện HTTP gọi <code>write()</code> khi request đã soạn xong (<code>req.end()</code>, <code>client.Do()</code>, <code>send()</code>…); kernel đóng gói chuỗi trên vào segment TCP và gửi đi. Với TCP, đây chỉ là
              một dòng byte; chính hai bên đồng ý cách đọc (dòng, header, dòng trống) mới biến nó thành "HTTP".
            </p>
          ),
          code: 'client:@end',
          log: log.net(`→ ${tag} (${bytes(rq.map((l) => l.t + '\r\n').join(''))} byte)`),
        },
        () => {
          s.req!.hl = [];
          send('cs', tag, 'app');
        },
      );
      r.step(
        {
          title: 'Server parse request, gọi handler',
          note: (
            <p>
              Kernel server đưa byte vào recv buffer. Thư viện HTTP của server (Node <code>http</code>, Go <code>net/http</code>, Tomcat, Kestrel,
              hyper) đọc tới <code>\r\n\r\n</code>, tách request line thành method và URL, header thành một map, rồi mới gọi hàm của
              bạn. Code của bạn không bao giờ phải tự cắt chuỗi.
            </p>
          ),
          code: 'server:@log,@route',
          log: log.app(`server: ${tag}`),
        },
        () => {
          s.resp = { title: respTitle, lines: rs, shown: 1, hl: [0] };
        },
      );
      r.step(
        {
          title: 'Status line: HTTP/1.1 200 OK',
          note: (
            <>
              <p>
                Response mở đầu bằng <b>status line</b>: phiên bản, <b>mã trạng thái</b> 3 chữ số và một cụm chữ cho người đọc. Máy chỉ
                quan tâm con số; chữ số đầu cho biết nhóm:
              </p>
              <p>
                <b>2xx</b> thành công · <b>3xx</b> chuyển hướng / dùng bản cache · <b>4xx</b> lỗi phía client (sai đường dẫn, thiếu
                quyền) · <b>5xx</b> lỗi phía server.
              </p>
            </>
          ),
          code: 'server:@ok',
        },
        () => {
          s.resp!.hl = [0];
        },
      );
      const cl = rs.findIndex((l) => l.t.startsWith('Content-Length'));
      r.step(
        {
          title: 'Header response và Content-Length',
          note: (
            <>
              <p>
                <code>Content-Type</code> nói body là JSON. <code>ETag</code> là "phiên bản" của dữ liệu, dùng để hỏi lại sau này.{' '}
                <code>Content-Length: {bytes(ex.respBody!)}</code> là số <b>byte</b> của body.
              </p>
              <p>
                Vì sao cần Content-Length? Kết nối {KA ? 'không bị đóng' : 'có thể còn mở'} sau response, nên client không thể đợi
                "hết dữ liệu" để biết body đã xong. Nó đọc <b>đúng {bytes(ex.respBody!)} byte</b> sau dòng trống là dừng.
              </p>
            </>
          ),
          code: 'server:@body',
        },
        () => {
          s.resp!.shown = rs.length - 2;
          s.resp!.hl = [cl, ...rs.map((l, j) => (l.part === 'header' && j !== cl ? j : -1)).filter((j) => j >= 0)];
        },
      );
      r.step(
        {
          title: 'Dòng trống, rồi body. Response về tới client',
          note: (
            <p>
              Sau dòng trống là {bytes(ex.respBody!)} byte JSON. Response đi về; từ lúc request rời client tới lúc response về là thêm{' '}
              <b>1 RTT</b> (cộng thời gian server xử lý). Tổng cộng đã {rttCount() + 1} RTT cho request đầu tiên.
            </p>
          ),
          code: 'client:@data',
          log: log.net(`← ${rs[0].t} (${bytes(ex.respBody!)} byte body)`),
        },
        () => {
          s.resp!.shown = rs.length;
          s.resp!.hl = [rs.length - 2, rs.length - 1];
          send('sc', `${ex.status} ${ex.reason} · ${bytes(ex.respBody!)} B`, statusTone(ex.status));
          s.rtts.push({ id: `h${i}`, text: `${ex.method} #${i + 1}`, tone: 'app' });
        },
      );
      r.step(
        {
          title: 'Client đọc đủ byte: request #1 xong',
          note: KA ? (
            <p>
              Đọc đủ {bytes(ex.respBody!)} byte, lệnh đọc body kết thúc và <code>await</code> trả về. Kết nối <b>vẫn mở</b>{' '}
              và quay lại pool kết nối, chờ request kế tiếp. <code>Keep-Alive: timeout=5</code> là server báo: "rảnh quá 5 giây
              tôi sẽ đóng".
            </p>
          ) : (
            <p>
              Đọc đủ byte, <code>await</code> trả về. Vì <code>Connection: close</code>, kết nối sắp bị đóng. Request kế tiếp (nếu
              có) sẽ không dùng lại được nó.
            </p>
          ),
          code: 'client:@done',
          log: log.ok(`request #1 xong: ${ex.status}`),
        },
        () => {
          s.resp!.hl = [];
        },
      );
    } else {
      const bodyIdx = rq.findIndex((l) => l.part === 'body');
      const clIdx = rq.findIndex((l) => l.t.startsWith('Content-Length'));
      const extraIdx = rq.findIndex((l) => l.t.startsWith('If-None-Match'));
      r.step(
        {
          title: `Gửi ${tag}`,
          note:
            ex.method === 'POST' ? (
              <>
                <p>
                  <code>POST</code> gửi dữ liệu lên, nên request có <b>body</b> nằm sau dòng trống. Lần này chính client phải khai báo{' '}
                  <code>Content-Length: {bytes(ex.reqBody!)}</code> để server biết đọc bao nhiêu byte là hết body.
                </p>
                <p className="muted">Nếu khai báo sai, server sẽ chờ mãi (thiếu byte) hoặc hiểu nhầm phần thừa là request tiếp theo.</p>
              </>
            ) : extraIdx >= 0 ? (
              <p>
                Client đã có danh sách sản phẩm với <code>ETag "v7"</code> từ request #1. Nó hỏi lại kèm{' '}
                <code>If-None-Match: "v7"</code>: "nếu vẫn là v7 thì đừng gửi lại body".
              </p>
            ) : (
              <p>
                Một <code>GET</code> tới giỏ hàng số 99. Request không có body, nên kết thúc ngay ở dòng trống.
              </p>
            ),
          code: CALL[i],
          log: log.net(`→ ${tag}`),
        },
        () => {
          s.req = { title: reqTitle, lines: rq, shown: rq.length, hl: bodyIdx >= 0 ? [clIdx, bodyIdx] : extraIdx >= 0 ? [extraIdx] : [0] };
          s.resp = null;
          send('cs', tag, 'app');
        },
      );
      const respNote =
        ex.status === 201 ? (
          <p>
            <b>201 Created</b>: đã tạo tài nguyên mới, và header <code>Location</code> cho biết nó nằm ở đâu. Một lần nữa{' '}
            <code>Content-Length</code> đánh dấu chỗ kết thúc body.
          </p>
        ) : ex.status === 404 ? (
          <p>
            <b>404 Not Found</b>: lỗi phía client (đường dẫn không tồn tại). Chú ý: kết nối TCP vẫn hoàn toàn bình thường. Mã lỗi
            HTTP là chuyện của tầng ứng dụng; TCP chỉ thấy vài chục byte được chuyển thành công.
          </p>
        ) : (
          <p>
            <b>304 Not Modified</b>: "bản bạn đang có vẫn đúng". Không có body, nên tiết kiệm băng thông. Vẫn tốn 1 RTT để hỏi, nhưng
            với dữ liệu lớn (ảnh, file JS) thì lợi rất nhiều.
          </p>
        );
      const srvLine =
        ex.status === 201 ? 'server:@created' : ex.status === 404 ? 'server:@notfound' : 'server:@notmodified';
      r.step(
        {
          title: `${ex.status} ${ex.reason}`,
          note: respNote,
          code: srvLine,
          log: log.net(`← ${rs[0].t}`),
        },
        () => {
          s.req!.hl = [];
          s.resp = { title: respTitle, lines: rs, shown: rs.length, hl: [0] };
          send('sc', ex.respBody ? `${ex.status} ${ex.reason} · ${bytes(ex.respBody)} B` : `${ex.status} ${ex.reason}`, statusTone(ex.status));
          s.rtts.push({ id: `h${i}`, text: `${ex.method} #${i + 1}`, tone: 'app' });
        },
      );
    }

    if (!KA) {
      r.step(
        {
          title: `Đóng kết nối #${s.conns} (FIN)`,
          note: (
            <p>
              Server gửi xong response thì đóng kết nối (FIN), client đáp FIN của mình. Bên đóng trước (server) giữ socket trong{' '}
              <code>TIME_WAIT</code> một lúc. Với hàng nghìn request/giây không keep-alive, server có thể tích hàng chục nghìn socket
              TIME_WAIT. (Bài <a href="#/lesson/tcp-teardown">TCP teardown</a>.)
            </p>
          ),
          log: log.os(`kết nối #${s.conns}: FIN → CLOSED`),
        },
        () => {
          send('sc', 'FIN', 'kernel');
          send('cs', 'FIN, ACK', 'kernel');
          s.conn = 'closed';
        },
      );
    }
  }

  if (KA) {
    r.step(
      {
        title: 'Hết việc: kết nối rảnh, 5 giây sau server đóng',
        note: (
          <p>
            Không còn request nào. Kết nối nằm rảnh trong pool. Sau idle timeout = 5 giây (<code>keepAliveTimeout</code> của Node, <code>IdleTimeout</code> của Go, <code>KeepAliveTimeout</code> của Kestrel), server gửi FIN để giải
            phóng tài nguyên. Nếu client gửi request đúng lúc server đang đóng, request có thể lỗi <code>ECONNRESET</code>; vì vậy
            client nên đặt timeout rảnh <b>ngắn hơn</b> server.
          </p>
        ),
        code: 'server:@keepalive',
        log: log.os('idle 5s → server FIN'),
      },
      () => {
        send('sc', 'FIN (rảnh 5 s)', 'kernel');
        send('cs', 'FIN, ACK', 'kernel');
        s.conn = 'closed';
        s.req = null;
        s.resp = null;
      },
    );
  }

  r.step(
    {
      title: 'Kết nối hỏng giữa chừng: request nào được gửi lại?',
      note: (
        <>
          <p>
            {KA
              ? 'Keep-alive có một cuộc đua: client lấy socket rảnh từ pool đúng lúc server đóng nó. Request đã ra khỏi máy nhưng không có response, client nhận ECONNRESET.'
              : 'Kể cả không keep-alive, kết nối vẫn có thể đứt sau khi request đã đi mà response chưa về (timeout, server restart).'}{' '}
            Client không biết server <b>đã xử lý hay chưa</b>.
          </p>
          <p>
            Vì vậy chỉ tự động gửi lại request <b>idempotent</b>: <code>GET</code>, <code>HEAD</code>, <code>PUT</code>,{' '}
            <code>DELETE</code> (gửi 1 lần hay 2 lần, trạng thái cuối như nhau). <code>POST /api/cart</code> thì không: gửi lại có thể
            thêm hàng hai lần, cần idempotency key (bài <a href="#/lesson/idempotency-key">Idempotency key</a>). RFC 9110 khuyên đúng
            vậy, và nginx mặc định cũng không thử lại POST sang upstream khác.
          </p>
        </>
      ),
      code: 'client:@call2',
      log: log.warn('ECONNRESET: chỉ retry nếu method idempotent'),
    },
    () => {
      s.req = null;
      s.resp = null;
    },
  );

  const total = rttCount();
  const other = KA ? 2 * N : 1 + N;
  r.step(
    {
      title: `Tổng kết: ${N} request = ${total} RTT, ${s.conns} kết nối TCP`,
      note: (
        <>
          <p>
            {KA ? 'Keep-alive' : 'Không keep-alive'}: <b>{total} RTT</b> (≈ {total * 50} ms nếu RTT = 50 ms). Nếu{' '}
            {KA ? 'tắt' : 'bật'} keep-alive sẽ là <b>{other} RTT</b>. Công thức: không keep-alive tốn <code>2·N</code> RTT, có
            keep-alive tốn <code>1 + N</code>.
          </p>
          <p>
            Nếu là HTTPS, mỗi kết nối mới còn phải bắt tay TLS (bài <a href="#/lesson/tls-handshake">HTTPS & TLS</a>), nên keep-alive
            càng đáng giá. Thử đổi Inputs: tắt keep-alive, tăng số request lên 4 để thấy khoảng cách.
          </p>
        </>
      ),
      code: 'client:@main',
      log: log.ok(`${total} RTT · ${s.conns} kết nối`),
    },
    () => {
      s.req = null;
      s.resp = null;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CX = 95;
const SX = 375;
const TOP = 136;
const ROW = 32;
const WIN = 9;

const PART_LABEL: Record<Part, string> = { start: 'dòng đầu', header: 'header', blank: 'dòng trống', body: 'body' };
const PART_TONE: Record<Part, string> = {
  start: 'var(--c-app)',
  header: 'var(--c-kernel)',
  blank: 'var(--muted)',
  body: 'var(--c-net)',
};

function RawPanel({ p, x, y, w, h, tone, empty }: { p: Panel | null; x: number; y: number; w: number; h: number; tone: Tone; empty: string }) {
  return (
    <Html x={x} y={y} w={w} h={h}>
      <div className={`minitable tone-${tone}`} style={{ height: '100%', boxSizing: 'border-box' }}>
        <div className="minitable-title">{p ? p.title : empty}</div>
        <div style={{ padding: '4px 0' }}>
          {p &&
            p.lines.slice(0, p.shown).map((l, i) => {
              const on = p.hl.includes(i);
              return (
                <div
                  key={i}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    padding: '0 8px',
                    lineHeight: '21px',
                    background: on ? 'color-mix(in srgb, var(--tone) 30%, transparent)' : undefined,
                  }}
                >
                  <span
                    style={{
                      fontFamily: 'var(--mono)',
                      fontSize: 12,
                      whiteSpace: 'pre',
                      flex: 1,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      fontWeight: on ? 700 : 400,
                    }}
                  >
                    {l.t}
                    {l.part !== 'body' && <span style={{ color: 'var(--muted)', fontWeight: 400 }}>\r\n</span>}
                  </span>
                  <span style={{ fontSize: 13.5, color: PART_TONE[l.part], minWidth: 84, textAlign: 'right' }}>
                    {PART_LABEL[l.part]}
                    {l.part === 'body' ? ` (${bytes(l.t)} B)` : ''}
                  </span>
                </div>
              );
            })}
        </div>
      </div>
    </Html>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const vis = s.msgs.slice(-WIN);
  const last = s.msgs[s.msgs.length - 1]?.id;
  const connPill =
    s.conn === 'none'
      ? { t: 'chưa có kết nối TCP', tone: 'muted' as Tone }
      : s.conn === 'syn'
        ? { t: `TCP #${s.conns}: SYN_SENT`, tone: 'kernel' as Tone }
        : s.conn === 'open'
          ? { t: `TCP #${s.conns}: ESTABLISHED`, tone: 'ok' as Tone }
          : { t: `TCP #${s.conns}: đã đóng`, tone: 'danger' as Tone };
  const used = s.rtts.length;
  const slotW = Math.min(104, Math.floor((880 - 4 * (s.cap - 1)) / s.cap));

  return (
    <Stage label="Request và response HTTP/1.1">
      {/* Sơ đồ tuần tự */}
      <Box x={20} y={34} w={150} h={48} title="Client" sub="HTTP client" tone="app" />
      <Box x={300} y={34} w={150} h={48} title="Server" sub="shop.vn:80" tone="kernel" />
      <line x1={CX} x2={CX} y1={84} y2={430} style={{ stroke: 'var(--line-2)', strokeDasharray: '4 5' }} />
      <line x1={SX} x2={SX} y1={84} y2={430} style={{ stroke: 'var(--line-2)', strokeDasharray: '4 5' }} />
      <Pill x={235} y={90} anchor="middle" text={connPill.t} tone={connPill.tone} solid={s.conn === 'open'} />
      {vis.map((m, i) => {
        const [a, b] = m.dir === 'cs' ? [CX, SX] : [SX, CX];
        return (
          <Mover key={m.id} x={0} y={TOP + i * ROW}>
            <Wire from={[a + (m.dir === 'cs' ? 4 : -4), 0]} to={[b + (m.dir === 'cs' ? -4 : 4), 16]} arrow="end" tone={m.tone} label={m.text} active={m.id === last} />
          </Mover>
        );
      })}

      {/* Nội dung thô */}
      <RawPanel p={s.req} x={470} y={34} w={470} h={196} tone="app" empty="Request (chưa soạn)" />
      <RawPanel p={s.resp} x={470} y={240} w={470} h={196} tone="ok" empty="Response (chưa có)" />

      {/* Đồng hồ RTT */}
      <Label x={40} y={462} size={15} weight={600}>
        Thời gian tính bằng RTT: đã dùng {used} RTT (≈ {used * 50} ms nếu RTT = 50 ms) · kết nối TCP đã mở: {s.conns}
      </Label>
      <Slots x={40} y={474} items={s.rtts} slotW={slotW} slotH={30} capacity={s.cap} />
      <Label x={480} y={528} anchor="middle" size={12} tone="muted">
        ô cam = RTT bắt tay TCP · ô xanh = RTT request/response · ô trống = thời gian không phải tốn
      </Label>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao nên nhìn HTTP ở dạng thô?</h2>
      <p>
        Framework che hết: bạn gọi <code>fetch()</code> hay <code>res.json()</code> và mọi thứ "tự chạy". Nhưng khi debug một API trả
        lỗi lạ, một proxy cắt header, hay một client treo vì chờ body, bạn cần biết chính xác các byte trên dây trông thế nào. HTTP/1.1
        đơn giản tới mức có thể gõ tay bằng <code>nc</code>.
      </p>

      <h2>Cấu trúc một message</h2>
      <pre>
        <code>{`GET /api/products?page=1 HTTP/1.1\\r\\n     ← request line: method, đường dẫn, phiên bản
Host: shop.vn\\r\\n                         ← header (bắt buộc trong 1.1)
Accept: application/json\\r\\n
\\r\\n                                      ← dòng trống: hết header
(body, nếu có)`}</code>
      </pre>
      <p>
        Response giống hệt, chỉ khác dòng đầu là <b>status line</b>: <code>HTTP/1.1 200 OK</code>.
      </p>

      <h2>Status code</h2>
      <table>
        <thead>
          <tr>
            <th>Nhóm</th>
            <th>Ý nghĩa</th>
            <th>Ví dụ hay gặp</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>2xx</td>
            <td>Thành công</td>
            <td>200 OK, 201 Created, 204 No Content</td>
          </tr>
          <tr>
            <td>3xx</td>
            <td>Đi chỗ khác / dùng bản cache</td>
            <td>301/302 redirect (kèm Location), 304 Not Modified</td>
          </tr>
          <tr>
            <td>4xx</td>
            <td>Client gửi sai</td>
            <td>400 Bad Request, 401 chưa đăng nhập, 403 không có quyền, 404, 429 gửi quá nhiều</td>
          </tr>
          <tr>
            <td>5xx</td>
            <td>Server hỏng</td>
            <td>500 lỗi code, 502 proxy không gọi được backend, 503 quá tải, 504 backend quá chậm</td>
          </tr>
        </tbody>
      </table>

      <h2>Làm sao biết body đã hết?</h2>
      <p>TCP chỉ là một dòng byte, không có khái niệm "message". HTTP/1.1 có ba cách đánh dấu chỗ kết thúc body:</p>
      <ul>
        <li>
          <b>Content-Length: n</b>: đọc đúng n byte. Chú ý là <i>byte</i>, không phải ký tự: chữ "Á" trong UTF-8 chiếm 2 byte.
        </li>
        <li>
          <b>Transfer-Encoding: chunked</b>: body được gửi thành từng khúc, mỗi khúc mở đầu bằng độ dài (hệ 16), khúc độ dài 0 là hết.
          Dùng khi server chưa biết trước tổng độ dài (stream).
        </li>
        <li>
          <b>Đóng kết nối</b>: kiểu cũ của HTTP/1.0. Không dùng lại kết nối được.
        </li>
      </ul>
      <p>
        Một số response <b>không bao giờ có body</b> dù header nói gì: response cho <code>HEAD</code>, mọi mã <code>1xx</code>,{' '}
        <code>204</code> và <code>304</code>. Nếu một request vừa có <code>Content-Length</code> vừa có{' '}
        <code>Transfer-Encoding: chunked</code>, hai tầng (proxy và backend) có thể hiểu khác nhau chỗ kết thúc body: đó là lỗ hổng{' '}
        <b>request smuggling</b>. Server đúng chuẩn phải ưu tiên chunked hoặc từ chối request đó.
      </p>

      <h2>Method: safe và idempotent</h2>
      <table>
        <thead>
          <tr>
            <th>Method</th>
            <th>Safe (không đổi dữ liệu)</th>
            <th>Idempotent (gửi lại vô hại)</th>
            <th>Dùng cho</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>GET, HEAD</td>
            <td>có</td>
            <td>có</td>
            <td>đọc</td>
          </tr>
          <tr>
            <td>PUT</td>
            <td>không</td>
            <td>có</td>
            <td>thay toàn bộ tài nguyên bằng bản gửi lên</td>
          </tr>
          <tr>
            <td>DELETE</td>
            <td>không</td>
            <td>có</td>
            <td>xoá (xoá lần 2 có thể trả 404, nhưng trạng thái cuối giống nhau)</td>
          </tr>
          <tr>
            <td>PATCH</td>
            <td>không</td>
            <td>không đảm bảo</td>
            <td>sửa một phần (vd "qty += 1" gửi hai lần là cộng hai lần)</td>
          </tr>
          <tr>
            <td>POST</td>
            <td>không</td>
            <td>không</td>
            <td>tạo mới, hành động (đặt hàng, thanh toán)</td>
          </tr>
        </tbody>
      </table>
      <p>
        Idempotent là thuộc tính <i>ngữ nghĩa</i> mà server phải giữ, không phải thứ HTTP tự làm. Viết <code>PUT</code> mà tăng bộ đếm
        là vi phạm hợp đồng, và proxy/client sẽ retry nó như thể vô hại.
      </p>

      <h2>Header backend hay dùng</h2>
      <ul>
        <li>
          <code>Cache-Control</code> (<code>no-store</code>, <code>max-age=60</code>, <code>private</code>), <code>ETag</code> +{' '}
          <code>If-None-Match</code>: cache và revalidate như request #4 ở trên.
        </li>
        <li>
          <code>Authorization: Bearer …</code>, <code>Cookie</code>/<code>Set-Cookie</code> (nhớ <code>HttpOnly; Secure; SameSite</code>).
        </li>
        <li>
          <code>X-Forwarded-For</code>, <code>X-Forwarded-Proto</code>: IP và giao thức gốc khi đứng sau proxy. Chỉ tin khi do proxy của
          bạn gắn.
        </li>
        <li>
          <code>X-Request-Id</code> (hoặc <code>traceparent</code>): gắn một id cho request để lần log xuyên nhiều service.
        </li>
        <li>
          <code>Retry-After</code> đi kèm <code>429</code>/<code>503</code>: bảo client khi nào nên thử lại.
        </li>
      </ul>

      <h2>Keep-alive và số RTT</h2>
      <table>
        <thead>
          <tr>
            <th>N request tuần tự</th>
            <th>Không keep-alive</th>
            <th>Keep-alive</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>HTTP</td>
            <td>2·N RTT, N kết nối</td>
            <td>1 + N RTT, 1 kết nối</td>
          </tr>
          <tr>
            <td>HTTPS (TLS 1.3)</td>
            <td>3·N RTT</td>
            <td>2 + N RTT</td>
          </tr>
        </tbody>
      </table>
      <p>
        Ngoài RTT, mỗi kết nối mới còn tốn CPU cho bắt tay, tốn cổng nguồn, để lại socket TIME_WAIT, và bắt đầu lại từ "slow start" (bài{' '}
        <a href="#/lesson/congestion-control">Kiểm soát tắc nghẽn</a>). Vì vậy mọi HTTP client nghiêm túc đều có <b>connection pool</b>.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          Tạo HTTP client mới cho mỗi request (ví dụ <code>new Agent()</code> trong vòng lặp): mất hết lợi ích của pool.
        </li>
        <li>
          Client giữ kết nối rảnh lâu hơn server: server đóng trước, request kế tiếp gặp <code>ECONNRESET</code>. Đặt idle timeout phía
          client ngắn hơn <code>keepAliveTimeout</code> phía server (và ngắn hơn timeout của load balancer).
        </li>
        <li>Tưởng 404/500 là "lỗi mạng". Với TCP, response 500 là một lần truyền dữ liệu hoàn toàn thành công.</li>
        <li>Quên đọc hết body: kết nối không trả về pool được và bị rò rỉ.</li>
        <li>
          Node sau load balancer: <code>keepAliveTimeout</code> mặc định của Node là 5 s, ngắn hơn idle timeout của LB (AWS ALB 60 s).
          Node đóng kết nối trong khi LB vẫn coi là rảnh và gửi request vào: lỗi <code>502</code> lác đác, rất khó tái hiện. Đặt
          timeout của server <b>dài hơn</b> LB (ở chặng này LB là "client").
        </li>
        <li>Trả 200 kèm <code>{'{"error": …}'}</code> trong body: monitoring, cache và retry đều hiểu sai. Dùng đúng mã 4xx/5xx.</li>
      </ul>

      <h2>Timeout qua nhiều tầng: cấu hình mẫu</h2>
      <pre>
        <code>{`// Node phía sau LB có idle timeout 60 s
server.keepAliveTimeout = 65_000;   // > idle timeout của LB
server.headersTimeout   = 66_000;   // > keepAliveTimeout
server.requestTimeout   = 30_000;   // cắt request quá chậm (chống slowloris)

# nginx làm proxy: dùng lại kết nối tới backend
upstream api {
    server 10.0.0.1:8080;
    keepalive 32;                    # tối đa 32 kết nối rảnh mỗi worker
}
location /api/ {
    proxy_pass http://api;
    proxy_http_version 1.1;          # đặt rõ để chạy cả bản cũ; nginx >= 1.29.7 mặc định 1.1
    proxy_set_header Connection "";  # xoá "Connection: close"
}`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>PUT và PATCH khác nhau thế nào? Cái nào idempotent?</b> PUT thay toàn bộ, idempotent. PATCH sửa một phần, chỉ idempotent nếu
          bạn thiết kế nó như vậy (vd JSON Merge Patch đặt giá trị tuyệt đối).
        </li>
        <li>
          <b>401 khác 403?</b> 401: chưa xác thực (thiếu/sai token). 403: biết bạn là ai nhưng không có quyền.
        </li>
        <li>
          <b>502, 503, 504 khác nhau?</b> 502: proxy nhận response hỏng hoặc kết nối bị từ chối từ backend. 503: tạm thời không phục vụ
          (quá tải, bảo trì). 504: backend không trả lời kịp trong timeout của proxy.
        </li>
        <li>
          <b>Vì sao HTTP/1.1 cần Content-Length hoặc chunked?</b> Vì kết nối được dùng lại, đóng kết nối không còn là dấu hiệu hết body.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Xem request/response thô (dấu > là gửi, < là nhận)
curl -v http://example.com/

# Gõ tay HTTP qua TCP
printf 'GET / HTTP/1.1\\r\\nHost: example.com\\r\\nConnection: close\\r\\n\\r\\n' | nc example.com 80

# Hai request trên một kết nối: curl in "Re-using existing connection"
curl -v http://example.com/ http://example.com/

# Đếm kết nối tới server và trạng thái (ESTABLISHED, TIME_WAIT)
ss -tan dst :80`}</code>
      </pre>
      <p>
        Tiếp theo: <a href="#/lesson/tls-handshake">HTTPS & TLS</a> và <a href="#/lesson/http-versions">HTTP/1.1 vs 2 vs 3</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'http-basics',
  section: 'net',
  order: 171,
  stage: 7,
  level: 'Fresher',
  title: 'HTTP: request, response & keep-alive',
  short: 'HTTP cơ bản',
  summary: 'Cấu trúc một request/response HTTP, header, status code, và vì sao keep-alive giúp tiết kiệm round-trip.',
  code: [
    { name: 'client', lang: 'go', source: '', variants: CLIENT, caption: 'Client gửi lần lượt các request' },
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Server trả response' },
  ],
  inputs: [
    { key: 'keepAlive', label: 'Keep-alive (dùng lại kết nối)', type: 'toggle' },
    { key: 'requests', label: 'Số request', type: 'range', min: 1, max: 4 },
  ],
  defaults: { keepAlive: true, requests: 3 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Request HTTP' },
    { tone: 'ok', label: 'Response 2xx' },
    { tone: 'dns', label: 'Response 3xx' },
    { tone: 'danger', label: 'Response 4xx' },
    { tone: 'kernel', label: 'Gói điều khiển TCP' },
  ],
};

export default lesson;
