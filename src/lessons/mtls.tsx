import type { ReactNode } from 'react';
import type { CodeFile, InputValues, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface Row {
  id: string;
  dir: 'cs' | 'sc' | 'c' | 's';
  text: string;
  tone: Tone;
}
type Mark = 'wait' | 'ok' | 'fail' | 'skip';
interface Check {
  text: string;
  mark: Mark;
  detail?: string;
}
interface Card {
  title: string;
  tone: Tone;
  fields: [string, string][];
  bad?: string[];
  empty?: string;
}
interface S {
  rows: Row[];
  active: ('c' | 's' | 'ca')[];
  cLines: { t: string; tone?: Tone }[];
  sLines: { t: string; tone?: Tone }[];
  cCard: Card | null;
  sCard: Card | null;
  checkTitle: string;
  checks: Check[];
  policyHl: number[];
  policyTone: Tone;
  caLinks: boolean;
}

type Cert = 'valid' | 'expired' | 'missing' | 'untrusted' | 'unauthorized';

const ID_ORDERS = 'spiffe://prod/ns/shop/sa/orders';
const ID_MKT = 'spiffe://prod/ns/mkt/sa/newsletter';
const NOW = '29/11 10:00';

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'server.go',
    source: `// server.go: payments tự bật mTLS (khi không có service mesh)
var allow = map[string]bool{"spiffe://prod/ns/shop/sa/orders": true,
	"spiffe://prod/ns/shop/sa/checkout": true}

func main() {
	pool := x509.NewCertPool()
	pool.AppendCertsFromPEM(must(os.ReadFile("ca-bundle.crt"))) // chỉ tin client do CA này cấp «ca»
	srv := &http.Server{Addr: ":8443", TLSConfig: &tls.Config{
		ClientCAs:  pool,
		ClientAuth: tls.RequireAndVerifyClientCert, // gửi CertificateRequest; thiếu / sai cert → huỷ handshake «requestCert,reject»
		// payments.crt + .key; reloader đọc cert mới: xoay vòng không cần restart «cert,rotate»
		GetCertificate: reloader.GetCertificate, «cert,rotate»
	}}
	http.HandleFunc("POST /charge", func(w http.ResponseWriter, r *http.Request) {
		peer := r.TLS.PeerCertificates[0] // cert client, đã kiểm tra «peer»
		id := peer.URIs[0].String()       // SPIFFE ID trong SAN URI «peer»
		if !allow[id] {                   // xác thực xong → giờ mới phân quyền «allow»
			http.Error(w, "forbidden: "+id, http.StatusForbidden)
			return
		}
		w.Write([]byte(\`{"charged":true}\`))
	})
	srv.ListenAndServeTLS("", "")
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: payments tự bật mTLS (khi không có service mesh)
import fs from "node:fs";
import https from "node:https";
const ALLOW = new Set(["spiffe://prod/ns/shop/sa/orders",
                       "spiffe://prod/ns/shop/sa/checkout"]);
const server = https.createServer({
  key: fs.readFileSync("payments.key"),
  cert: fs.readFileSync("payments.crt"), «cert»
  ca: fs.readFileSync("ca-bundle.crt"),   // chỉ tin client do CA này cấp «ca»
  requestCert: true,                      // gửi CertificateRequest «requestCert»
  rejectUnauthorized: true,               // thiếu / sai cert → huỷ handshake «reject»
}, (req, res) => {
  const peer = (req.socket as TLSSocket).getPeerCertificate(); // cert client, đã kiểm tra «peer»
  const id = peer.subjectaltname?.match(/URI:([^,]+)/)?.[1] ?? ""; // SPIFFE ID «peer»
  if (!ALLOW.has(id)) {                   // xác thực xong → giờ mới phân quyền «allow»
    res.writeHead(403); return res.end("forbidden: " + id);
  }
  res.writeHead(200); res.end('{"charged":true}');
});
server.listen(8443);
// xoay vòng cert không cần restart: server.setSecureContext({ key, cert, ca }) «rotate»
`,
  },
  java: {
    file: 'PaymentsController.java',
    source: `// PaymentsController.java: payments tự bật mTLS (Spring Boot)
// application.properties:
//   server.port=8443
//   server.ssl.bundle=payments
//   spring.ssl.bundle.pem.payments.keystore.certificate=payments.crt «cert»
//   spring.ssl.bundle.pem.payments.keystore.private-key=payments.key
//   spring.ssl.bundle.pem.payments.truststore.certificate=ca-bundle.crt  # chỉ tin client do CA này cấp «ca»
//   server.ssl.client-auth=need  # gửi CertificateRequest; thiếu / sai cert → huỷ handshake «requestCert,reject»
//   spring.ssl.bundle.pem.payments.reload-on-update=true  # xoay vòng cert không cần restart «rotate»
@RestController
class PaymentsController {
  static final Set<String> ALLOW = Set.of("spiffe://prod/ns/shop/sa/orders",
      "spiffe://prod/ns/shop/sa/checkout");

  @PostMapping("/charge")
  ResponseEntity<?> charge(HttpServletRequest req) throws Exception {
    var peer = ((X509Certificate[]) req.getAttribute("jakarta.servlet.request.X509Certificate"))[0]; // cert client, đã kiểm tra «peer»
    String id = peer.getSubjectAlternativeNames().stream() // SPIFFE ID: SAN loại 6 (URI) «peer»
        .filter(n -> (Integer) n.get(0) == 6).map(n -> (String) n.get(1)).findFirst().orElse("");
    if (!ALLOW.contains(id)) // xác thực xong → giờ mới phân quyền «allow»
      return ResponseEntity.status(403).body("forbidden: " + id);
    return ResponseEntity.ok(Map.of("charged", true));
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: payments tự bật mTLS (Kestrel)
var allow = new HashSet<string> { "spiffe://prod/ns/shop/sa/orders", "spiffe://prod/ns/shop/sa/checkout" };
var bundle = new X509Certificate2Collection();
bundle.ImportFromPemFile("ca-bundle.crt"); // chỉ tin client do CA này cấp «ca»
var builder = WebApplication.CreateBuilder(args);
builder.WebHost.ConfigureKestrel(k => k.ListenAnyIP(8443, l => l.UseHttps(new HttpsConnectionAdapterOptions
{
    // payments.crt + .key; selector trả cert mới nhất: xoay vòng không cần restart «cert,rotate»
    ServerCertificateSelector = (_, _) => certs.Current, «cert,rotate»
    ClientCertificateMode = ClientCertificateMode.RequireCertificate, // gửi CertificateRequest «requestCert»
    ClientCertificateValidation = (cert, chain, _) =>
    {
        chain!.ChainPolicy.TrustMode = X509ChainTrustMode.CustomRootTrust;
        chain.ChainPolicy.CustomTrustStore.AddRange(bundle);
        return chain.Build(cert); // thiếu / sai cert → huỷ handshake «reject»
    },
})));
var app = builder.Build();
app.MapPost("/charge", (HttpContext ctx) =>
{
    var peer = ctx.Connection.ClientCertificate!; // cert client, đã kiểm tra «peer»
    var id = peer.GetNameInfo(X509NameType.UrlName, false); // SPIFFE ID trong SAN URI «peer»
    if (!allow.Contains(id)) // xác thực xong → giờ mới phân quyền «allow»
        return Results.Text("forbidden: " + id, statusCode: 403);
    return Results.Json(new { charged = true });
});
app.Run();
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: payments tự bật mTLS (rustls + tokio-rustls)
const ALLOW: [&str; 2] = ["spiffe://prod/ns/shop/sa/orders", "spiffe://prod/ns/shop/sa/checkout"];

let mut roots = RootCertStore::empty();
roots.add_parsable_certificates(load_certs("ca-bundle.crt")); // chỉ tin client do CA này cấp «ca»
let verifier = WebPkiClientVerifier::builder(roots.into()) // gửi CertificateRequest «requestCert»
    .build()?; // không gọi allow_unauthenticated(): thiếu / sai cert → huỷ handshake «reject»
let config = ServerConfig::builder()
    .with_client_cert_verifier(verifier)
    .with_cert_resolver(certs.clone()); // payments.crt + .key; resolver đổi cert nóng khi xoay vòng «cert,rotate»
let acceptor = TlsAcceptor::from(Arc::new(config));
let listener = TcpListener::bind("0.0.0.0:8443").await?;
loop {
    let (tcp, _) = listener.accept().await?;
    let Ok(tls) = acceptor.accept(tcp).await else { continue }; // handshake hỏng: đã gửi alert
    let peer = &tls.get_ref().1.peer_certificates().unwrap()[0]; // cert client, đã kiểm tra «peer»
    let id = spiffe_id(peer); // SAN URI, đọc bằng x509-parser «peer»
    if !ALLOW.contains(&id.as_str()) { // xác thực xong → giờ mới phân quyền «allow»
        respond(tls, 403, format!("forbidden: {id}")).await;
        continue;
    }
    respond(tls, 200, r#"{"charged":true}"#.into()).await;
}
`,
  },
};

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'client.go',
    source: `// client.go: orders gọi payments
cert, _ := tls.LoadX509KeyPair(
	"orders.crt", // chứng chỉ: trình cho server xem «cert»
	"orders.key") // khoá riêng: không bao giờ rời máy «key»
pool := x509.NewCertPool()
pool.AppendCertsFromPEM(must(os.ReadFile("ca-bundle.crt"))) // tin server do CA này cấp «ca»
client := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{ «request»
	Certificates: []tls.Certificate{cert},
	RootCAs:      pool,
}}}
res, err := client.Post("https://payments.shop.svc:8443/charge", "application/json", «host»
	strings.NewReader(\`{"orderId":42,"amount":150000}\`))
if err != nil {
	log.Fatal(err) // alert TLS rơi vào đây «error»
}
fmt.Println(res.StatusCode)
`,
  },
  node: {
    file: 'client.ts',
    source: `// client.ts: orders gọi payments
const req = https.request({ «request»
  host: "payments.shop.svc", port: 8443, method: "POST", path: "/charge", «host»
  key: fs.readFileSync("orders.key"),     // khoá riêng: không bao giờ rời máy «key»
  cert: fs.readFileSync("orders.crt"),    // chứng chỉ: trình cho server xem «cert»
  ca: fs.readFileSync("ca-bundle.crt"),   // tin server do CA này cấp «ca»
}, (res) => console.log(res.statusCode));
req.on("error", (e: NodeJS.ErrnoException) => console.error(e.code, e.message)); // alert TLS rơi vào đây «error»
req.end('{"orderId":42,"amount":150000}');
`,
  },
  java: {
    file: 'OrdersClient.java',
    source: `// OrdersClient.java: orders gọi payments (Spring Boot RestClient + SSL bundle)
// application.properties:
//   spring.ssl.bundle.pem.orders.keystore.certificate=orders.crt  # chứng chỉ: trình cho server xem «cert»
//   spring.ssl.bundle.pem.orders.keystore.private-key=orders.key  # khoá riêng: không bao giờ rời máy «key»
//   spring.ssl.bundle.pem.orders.truststore.certificate=ca-bundle.crt  # tin server do CA này cấp «ca»
@Service
class OrdersClient {
  private final RestClient http;
  OrdersClient(RestClient.Builder b, SslBundles ssl) { «request»
    var settings = ClientHttpRequestFactorySettings.ofSslBundle(ssl.getBundle("orders"));
    http = b.requestFactory(ClientHttpRequestFactoryBuilder.detect().build(settings)).build(); «request»
  }
  void charge() {
    try {
      var res = http.post().uri("https://payments.shop.svc:8443/charge") «host»
          .body(Map.of("orderId", 42, "amount", 150000)).retrieve().toBodilessEntity();
      System.out.println(res.getStatusCode());
    } catch (ResourceAccessException e) { // alert TLS rơi vào đây (SSLHandshakeException) «error»
      System.err.println(e.getMessage());
    }
  }
}
`,
  },
  csharp: {
    file: 'Client.cs',
    source: `// Client.cs: orders gọi payments (HttpClientHandler + cert client)
var handler = new HttpClientHandler();
handler.ClientCertificates.Add(X509Certificate2.CreateFromPemFile(
    "orders.crt",   // chứng chỉ: trình cho server xem «cert»
    "orders.key")); // khoá riêng: không bao giờ rời máy «key»
var bundle = new X509Certificate2Collection();
bundle.ImportFromPemFile("ca-bundle.crt"); // tin server do CA này cấp «ca»
handler.ServerCertificateCustomValidationCallback = (_, cert, chain, errors) =>
{
    chain!.ChainPolicy.TrustMode = X509ChainTrustMode.CustomRootTrust;
    chain.ChainPolicy.CustomTrustStore.AddRange(bundle);
    return chain.Build(cert!) && !errors.HasFlag(SslPolicyErrors.RemoteCertificateNameMismatch);
};
using var http = new HttpClient(handler); «request»
try {
    var res = await http.PostAsJsonAsync("https://payments.shop.svc:8443/charge", «host»
        new { orderId = 42, amount = 150000 });
    Console.WriteLine((int)res.StatusCode);
} catch (HttpRequestException e) { // alert TLS rơi vào đây «error»
    Console.Error.WriteLine(e.InnerException?.Message);
}
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: orders gọi payments (reqwest + rustls)
let mut pem = fs::read("orders.crt")?; // chứng chỉ: trình cho server xem «cert»
pem.extend(fs::read("orders.key")?);   // khoá riêng: không bao giờ rời máy «key»
let ca = Certificate::from_pem(&fs::read("ca-bundle.crt")?)?; // tin server do CA này cấp «ca»
let client = reqwest::Client::builder() «request»
    .identity(Identity::from_pem(&pem)?)
    .tls_built_in_root_certs(false)
    .add_root_certificate(ca)
    .build()?;
match client.post("https://payments.shop.svc:8443/charge") «host»
    .json(&json!({ "orderId": 42, "amount": 150000 })).send().await
{
    Ok(res) => println!("{}", res.status()),
    Err(e) => eprintln!("{e:?}"), // alert TLS rơi vào đây «error»
}
`,
  },
};

const MESH_YAML = `# Istio: sidecar làm mTLS thay cho app
apiVersion: security.istio.io/v1
kind: PeerAuthentication
metadata: { name: default, namespace: shop }
spec:
  mtls: { mode: STRICT }        # chỉ nhận traffic mTLS
---
apiVersion: security.istio.io/v1
kind: AuthorizationPolicy
metadata: { name: payments-charge, namespace: shop }
spec:
  selector: { matchLabels: { app: payments } }
  action: ALLOW
  rules:
  - from:
    - source:
        principals: ["prod/ns/shop/sa/orders", "prod/ns/shop/sa/checkout"]
    to:
    - operation: { methods: ["POST"], paths: ["/charge"] }
`;

const SRC: Record<string, string> = { 'mesh.yaml': MESH_YAML };
function at(file: string, ...needles: string[]): string {
  const lines = SRC[file].split('\n');
  const nums = needles.map((n) => {
    const i = lines.findIndex((l) => l.includes(n));
    if (i < 0) throw new Error(`không thấy "${n}" trong ${file}`);
    return i + 1;
  });
  return `${file}:${nums.join(',')}`;
}
function range(file: string, a: string, b: string): string {
  const lines = SRC[file].split('\n');
  const i = lines.findIndex((l) => l.includes(a)) + 1;
  const j = lines.findIndex((l) => l.includes(b)) + 1;
  return `${file}:${i}-${j}`;
}

/* ---------------- Kịch bản ---------------- */

const CHECK_TEXT = [
  'Client có gửi chứng chỉ không?',
  'Chuỗi ký về CA trong trust bundle',
  'Còn hạn (notBefore ≤ bây giờ ≤ notAfter)',
  'EKU cho phép clientAuth',
  'CertificateVerify: client giữ khoá riêng',
  'Lấy identity từ SAN URI (SPIFFE ID)',
  'Policy cho phép gọi POST /charge',
];

function build(inputs: InputValues) {
  const raw = String(inputs.clientCert ?? 'valid');
  const cert: Cert = raw === 'expired' || raw === 'missing' || raw === 'untrusted' || raw === 'unauthorized' ? raw : 'valid';
  const mesh = inputs.mesh === true;

  const clientCard: Card | null =
    cert === 'missing'
      ? { title: 'Cert của orders', tone: 'danger', fields: [], empty: 'không có (app quên cấu hình cert)' }
      : {
          title: 'Cert của orders (client)',
          tone: cert === 'valid' ? 'app' : cert === 'unauthorized' ? 'dns' : 'danger',
          fields: [
            ['SAN URI', cert === 'unauthorized' ? ID_MKT : ID_ORDERS],
            ['Issuer', cert === 'untrusted' ? 'dev-laptop-ca (tự ký)' : 'prod-ca (intermediate)'],
            ['Hạn', cert === 'expired' ? '27/11 02:00 → 28/11 02:00' : '29/11 02:00 → 30/11 02:00'],
            ['EKU', 'clientAuth'],
          ],
          bad: cert === 'expired' ? ['Hạn'] : cert === 'untrusted' ? ['Issuer'] : cert === 'unauthorized' ? ['SAN URI'] : [],
        };
  const serverCard: Card = {
    title: 'Cert của payments (server)',
    tone: 'kernel',
    fields: [
      ['SAN DNS', 'payments.shop.svc'],
      ['SAN URI', 'spiffe://prod/ns/shop/sa/payments'],
      ['Issuer', 'prod-ca (intermediate)'],
      ['Hạn', '29/11 03:00 → 30/11 03:00'],
      ['EKU', 'serverAuth'],
    ],
  };

  const r = recorder<S>({
    rows: [],
    active: [],
    cLines: mesh
      ? [{ t: 'app: http://payments' }, { t: 'sidecar Envoy: mTLS' }]
      : [{ t: 'HTTPS client' }, { t: cert === 'missing' ? 'cert: (chưa cấu hình)' : 'key + cert + ca-bundle' }],
    sLines: mesh ? [{ t: 'app: nghe 127.0.0.1:8080' }, { t: 'sidecar Envoy: mTLS' }] : [{ t: 'https :8443' }, { t: 'bắt buộc cert client' }],
    cCard: null,
    sCard: null,
    checkTitle: 'Server kiểm tra client',
    checks: CHECK_TEXT.map((t) => ({ text: t, mark: 'wait' as Mark })),
    policyHl: [],
    policyTone: 'muted',
    caLinks: false,
  });
  const s = r.state;
  let rid = 0;
  const row = (dir: Row['dir'], text: string, tone: Tone) => s.rows.push({ id: `r${rid++}`, dir, text, tone });
  const step = (o: { title: string; note: ReactNode; code?: string; log?: LogEntry | LogEntry[] }, m?: () => void) => r.step(o, m ? () => m() : undefined);
  const mark = (i: number, m: Mark, detail?: string) => {
    s.checks = s.checks.map((c, j) => (j === i ? { ...c, mark: m, detail } : c));
  };
  const code = (ref: string, meshNeedle?: string) => (mesh && meshNeedle ? at('mesh.yaml', meshNeedle) : ref);

  /* ---- Mở đầu ---- */
  step(
    {
      title: `orders gọi payments: POST /charge · cert client: ${cert}${mesh ? ' · qua service mesh' : ''}`,
      note: (
        <>
          <p>
            Với <b>TLS thường</b> (HTTPS trên web), chỉ <b>client kiểm tra server</b>: trình duyệt xem chứng chỉ của ngân hàng có đúng tên miền, do CA tin cậy ký hay không.
            Server không biết client là ai ở tầng TLS; nó hỏi mật khẩu, cookie, token ở tầng HTTP.
          </p>
          <p>
            Giữa các service nội bộ, ta muốn <b>cả hai chiều</b>: payments chỉ nhận lệnh trừ tiền từ đúng service orders. <b>mTLS</b> (mutual TLS) thêm đúng một việc:
            server cũng <b>đòi</b> và <b>kiểm tra</b> chứng chỉ của client.
          </p>
        </>
      ),
      code: 'client:@request',
      log: log.app(`orders → payments: POST /charge (${cert})`),
    },
    () => {
      s.active = ['c', 's'];
    },
  );
  step(
    {
      title: 'CA nội bộ cấp chứng chỉ cho từng service',
      note: (
        <>
          <p>
            Mỗi service có một cặp <b>khoá riêng</b> (không bao giờ rời máy/pod) và một <b>chứng chỉ</b> do CA nội bộ ký. Identity không phải IP hay hostname mà là một
            URI trong trường SAN theo chuẩn <b>SPIFFE</b>: <code>{ID_ORDERS}</code> (trust domain / namespace / service account).
          </p>
          <p>
            Chứng chỉ sống <b>rất ngắn</b> (ở đây 24 giờ) và được cấp lại tự động (SPIRE, istiod, cert-manager). Ngắn để nếu khoá bị lộ, nó cũng sớm vô dụng.
            {cert === 'expired' && ' Riêng hôm nay, cert của orders đã hết hạn từ hôm qua: tiến trình xoay vòng bị hỏng mà không ai biết.'}
            {cert === 'untrusted' && ' Riêng hôm nay, orders lại đang dùng cert một dev tự ký trên laptop để thử nghiệm.'}
            {cert === 'missing' && ' Riêng hôm nay, bản deploy mới của orders quên mount cert.'}
            {cert === 'unauthorized' && ' Riêng hôm nay, người gọi thật ra là service newsletter của team marketing, cert hoàn toàn hợp lệ.'}
          </p>
        </>
      ),
      log: log.os('CA ký cert: orders, payments (TTL 24h)'),
    },
    () => {
      s.active = ['ca'];
      s.caLinks = true;
      s.cCard = clientCard;
      s.sCard = serverCard;
    },
  );

  /* ---- Bắt tay TLS 1.3 ---- */
  step(
    {
      title: 'ClientHello',
      note: (
        <p>
          {mesh ? 'Sidecar của orders' : 'Client'} mở kết nối TCP rồi gửi <b>ClientHello</b>: phiên bản TLS hỗ trợ, cipher suite, <code>key_share</code> (nửa của trao
          đổi khoá Diffie-Hellman) và SNI <code>payments.shop.svc</code>. Giống hệt TLS thường (bài <a href="#/lesson/tls-handshake">HTTPS & TLS</a>).
        </p>
      ),
      code: mesh ? undefined : 'client:@host',
      log: log.net('→ ClientHello (TLS 1.3, key_share, SNI)'),
    },
    () => {
      s.active = ['c'];
      s.caLinks = false;
      row('cs', 'ClientHello + key_share', 'app');
    },
  );
  step(
    {
      title: 'ServerHello: từ đây mọi thứ được mã hoá',
      note: (
        <p>
          Server chọn cipher, gửi <code>key_share</code> của mình. Hai bên đã có chung khoá: các message sau (trong ngoặc nhọn) đều <b>mã hoá</b>. Trong TLS 1.3, kể cả
          chứng chỉ cũng mã hoá, nên người nghe lén không thấy identity của hai bên.
        </p>
      ),
      log: log.net('← ServerHello + key_share'),
    },
    () => {
      s.active = ['s'];
      row('sc', 'ServerHello + key_share', 'kernel');
      row('sc', '{EncryptedExtensions}', 'kernel');
    },
  );
  step(
    {
      title: '{CertificateRequest}: điểm khác của mTLS',
      note: (
        <>
          <p>
            Đây là message mà TLS thường <b>không có</b>: server nói "hãy trình chứng chỉ của bạn", kèm danh sách thuật toán chữ ký chấp nhận (và có thể danh sách CA nó
            tin).
          </p>
          <p>
            {mesh ? (
              <>
                Trong mesh, sidecar phía payments làm việc này vì <code>PeerAuthentication</code> đặt <code>mode: STRICT</code>.
              </>
            ) : (
              <>
                Trong code server, đó là tác dụng của cấu hình bắt buộc cert client (Go: <code>RequireAndVerifyClientCert</code>, Node: <code>requestCert</code>, Spring: <code>client-auth=need</code>, Kestrel: <code>RequireCertificate</code>).
              </>
            )}
          </p>
        </>
      ),
      code: code('server:@requestCert', 'mode: STRICT'),
      log: log.net('← {CertificateRequest}'),
    },
    () => {
      row('sc', '{CertificateRequest}', 'dns');
    },
  );
  step(
    {
      title: '{Certificate} {CertificateVerify} {Finished} của server',
      note: (
        <p>
          Server gửi chứng chỉ của nó, rồi <b>CertificateVerify</b>: chữ ký bằng khoá riêng lên toàn bộ handshake đến lúc này, chứng minh nó đang giữ khoá ứng với chứng
          chỉ (chứng chỉ thì ai cũng copy được, khoá riêng thì không). Cuối cùng là Finished.
        </p>
      ),
      code: code('server:@cert'),
      log: log.net('← {Certificate payments} {CertificateVerify} {Finished}'),
    },
    () => {
      row('sc', '{Certificate} payments', 'kernel');
      row('sc', '{CertificateVerify} {Finished}', 'kernel');
    },
  );
  step(
    {
      title: 'Client kiểm tra server (phần TLS thường)',
      note: (
        <p>
          Client kiểm tra chứng chỉ server: ký bởi CA trong <code>ca-bundle</code>, còn hạn, tên <code>payments.shop.svc</code> khớp SAN, chữ ký CertificateVerify đúng.
          Tất cả ổn: client biết chắc đang nói chuyện với payments thật, không phải kẻ đứng giữa.
        </p>
      ),
      code: code('client:@ca'),
      log: log.ok('client: cert payments hợp lệ'),
    },
    () => {
      s.active = ['c'];
      row('c', 'server OK: CA ✓ hạn ✓ tên ✓', 'ok');
    },
  );
  step(
    {
      title: cert === 'missing' ? '{Certificate} rỗng: client không có cert' : '{Certificate} của client',
      note:
        cert === 'missing' ? (
          <p>
            Client được yêu cầu chứng chỉ nhưng không có cái nào (bản deploy quên mount secret). Theo TLS 1.3, nó vẫn phải trả lời bằng một message{' '}
            <b>Certificate rỗng</b>. Quyết định tiếp tục hay không là của server.
          </p>
        ) : (
          <p>
            Client gửi chứng chỉ của nó (mã hoá, nên chỉ server đọc được). Trong đó có SAN URI <code>{cert === 'unauthorized' ? ID_MKT : ID_ORDERS}</code>, issuer và thời
            hạn. {mesh ? 'Sidecar lấy cert từ istiod qua SDS, app không hề chạm vào.' : <>App nạp từ cặp file <code>orders.crt</code>/<code>orders.key</code> đã cấu hình.</>}
          </p>
        ),
      code: code('client:@cert'),
      log: log.net(cert === 'missing' ? '→ {Certificate} (rỗng)' : '→ {Certificate orders}'),
    },
    () => {
      s.active = ['c'];
      row('cs', cert === 'missing' ? '{Certificate} (rỗng)' : `{Certificate} ${cert === 'unauthorized' ? 'newsletter' : 'orders'}`, cert === 'missing' ? 'danger' : 'app');
    },
  );
  step(
    {
      title: cert === 'missing' ? '{Finished} (không có CertificateVerify)' : '{CertificateVerify} {Finished} của client',
      note:
        cert === 'missing' ? (
          <p>Không có chứng chỉ thì không có gì để ký: client chỉ gửi Finished. Với client, handshake coi như đã xong.</p>
        ) : (
          <p>
            Client ký lên handshake bằng <b>khoá riêng</b> của nó (CertificateVerify), chứng minh nó thật sự là chủ chứng chỉ vừa trình. Một kẻ copy được file{' '}
            <code>orders.crt</code> nhưng không có <code>orders.key</code> sẽ thất bại ở đây.
          </p>
        ),
      code: code('client:@key'),
      log: log.net(cert === 'missing' ? '→ {Finished}' : '→ {CertificateVerify} {Finished}'),
    },
    () => {
      row('cs', cert === 'missing' ? '{Finished}' : '{CertificateVerify} {Finished}', 'app');
    },
  );

  /* ---- Server kiểm tra ---- */
  let failed: { alert: string; code: number; openssl: string } | null = null;
  if (cert === 'missing') {
    failed = { alert: 'certificate_required', code: 116, openssl: 'tlsv13 alert certificate required' };
    step(
      {
        title: 'Server: không có cert → alert certificate_required',
        note: (
          <>
            <p>
              Server đã yêu cầu chứng chỉ và <b>bắt buộc</b> phải có ({mesh ? <code>STRICT</code> : <>cấu hình "require"</>}). Nhận Certificate rỗng, nó
              gửi TLS alert <b>certificate_required</b> (mã 116, chỉ có ở TLS 1.3) và đóng kết nối. Không một byte HTTP nào được xử lý.
            </p>
            <p className="muted">
              Nếu server chỉ <b>yêu cầu</b> mà không <b>bắt buộc</b> cert (Go: <code>VerifyClientCertIfGiven</code>, Node: <code>rejectUnauthorized: false</code>, Spring:{' '}
              <code>client-auth=want</code>), handshake vẫn qua và app phải tự kiểm tra: rất dễ quên. Trong mesh, chế độ <code>PERMISSIVE</code> cũng cho qua traffic không có cert.
            </p>
          </>
        ),
        code: code('server:@reject', 'mode: STRICT'),
        log: [log.warn('server: client không có cert'), log.net('← alert certificate_required (116)')],
      },
      () => {
        s.active = ['s'];
        mark(0, 'fail', 'Certificate rỗng');
        for (let i = 1; i < 7; i++) mark(i, 'skip');
        row('s', 'thiếu cert → huỷ', 'danger');
        row('sc', 'alert certificate_required', 'danger');
      },
    );
  } else {
    step(
      {
        title: 'Server: chuỗi chứng chỉ có về CA tin cậy?',
        note:
          cert === 'untrusted' ? (
            <p>
              Server dựng chuỗi từ chứng chỉ client lên tới gốc, so với <code>ca-bundle</code> (trust bundle). Issuer là <code>dev-laptop-ca</code>: một CA tự ký trên
              laptop, <b>không</b> có trong bundle. Ai cũng tự tạo được CA và ký cert ghi bất kỳ SPIFFE ID nào; vì vậy chỉ CA trong bundle mới có giá trị.
            </p>
          ) : (
            <p>
              Server dựng chuỗi: cert client ← ký bởi <code>prod-ca (intermediate)</code> ← ký bởi root có trong <code>ca-bundle</code>. Kiểm tra từng chữ ký trên chuỗi.
              Hợp lệ: cert này đúng là do CA của công ty cấp.
            </p>
          ),
        code: code('server:@ca'),
        log: cert === 'untrusted' ? log.warn('server: issuer dev-laptop-ca không có trong trust bundle') : log.ok('server: chuỗi → prod-ca ✓'),
      },
      () => {
        s.active = ['s'];
        mark(0, 'ok');
        mark(1, cert === 'untrusted' ? 'fail' : 'ok', cert === 'untrusted' ? 'dev-laptop-ca lạ' : 'prod-ca');
      },
    );
    if (cert === 'untrusted') {
      failed = { alert: 'unknown_ca', code: 48, openssl: 'tlsv1 alert unknown ca' };
      step(
        {
          title: 'Alert unknown_ca: huỷ kết nối',
          note: (
            <p>
              Server gửi alert <b>unknown_ca</b> (mã 48) và đóng kết nối. Lỗi này hay gặp khi môi trường dev/staging dùng CA riêng, hoặc khi đổi CA mà trust bundle chưa
              được cập nhật ở mọi nơi (lúc xoay vòng CA, bundle phải chứa <b>cả CA cũ lẫn mới</b> trong một thời gian).
            </p>
          ),
          log: log.net('← alert unknown_ca (48)'),
        },
        () => {
          for (let i = 2; i < 7; i++) mark(i, 'skip');
          row('s', 'CA lạ → huỷ', 'danger');
          row('sc', 'alert unknown_ca', 'danger');
        },
      );
    } else {
      step(
        {
          title: `Server: còn hạn không? (bây giờ ${NOW})`,
          note:
            cert === 'expired' ? (
              <>
                <p>
                  <code>notAfter</code> của cert client là 28/11 02:00, bây giờ là {NOW}: <b>hết hạn hơn một ngày</b>. Cert 24 giờ lẽ ra được agent cấp lại từ khoảng giờ
                  thứ 12, nhưng agent trên node này đã chết (hoặc mất quyền gọi CA) từ hôm kia. App vẫn chạy với cert cũ trong bộ nhớ.
                </p>
              </>
            ) : (
              <p>
                <code>notBefore</code> 29/11 02:00 ≤ {NOW} ≤ <code>notAfter</code> 30/11 02:00: còn hạn. EKU có <code>clientAuth</code>: cert được phép dùng làm chứng chỉ
                client (cert chỉ có serverAuth sẽ bị từ chối ở vai client).
              </p>
            ),
          code: code('server:@reject', 'mode: STRICT'),
          log: cert === 'expired' ? log.warn('server: cert client hết hạn 28/11 02:00') : log.ok('server: còn hạn ✓ EKU clientAuth ✓'),
        },
        () => {
          mark(2, cert === 'expired' ? 'fail' : 'ok', cert === 'expired' ? 'hết hạn 28/11' : 'tới 30/11 02:00');
          if (cert !== 'expired') mark(3, 'ok');
        },
      );
      if (cert === 'expired') {
        failed = { alert: 'certificate_expired', code: 45, openssl: 'sslv3 alert certificate expired' };
        step(
          {
            title: 'Alert certificate_expired: huỷ kết nối',
            note: (
              <p>
                Server gửi alert <b>certificate_expired</b> (mã 45). Mọi call từ orders tới payments thất bại cùng lúc, đúng vào phút cert hết hạn: một kiểu sự cố
                "đúng giờ" rất đặc trưng. Ở chiều ngược lại, lệch đồng hồ (clock skew) giữa các máy cũng làm cert mới tinh bị coi là "chưa tới hạn".
              </p>
            ),
            log: log.net('← alert certificate_expired (45)'),
          },
          () => {
            for (let i = 3; i < 7; i++) mark(i, 'skip');
            row('s', 'hết hạn → huỷ', 'danger');
            row('sc', 'alert certificate_expired', 'danger');
          },
        );
      } else {
        step(
          {
            title: 'CertificateVerify đúng → lấy identity từ SAN',
            note: (
              <>
                <p>
                  Chữ ký CertificateVerify kiểm tra được bằng public key trong cert: client giữ đúng khoá riêng. Handshake hoàn tất, server <b>xác thực</b> được người gọi.
                  Identity lấy từ SAN URI: <code>{cert === 'unauthorized' ? ID_MKT : ID_ORDERS}</code>.
                </p>
                <p className="muted">
                  {mesh
                    ? 'Sidecar chuyển identity cho app qua header x-forwarded-client-cert (XFCC). App chỉ được tin header này khi nó đến từ sidecar của chính mình.'
                    : 'App đọc SAN URI từ cert client mà kết nối TLS đã kiểm tra. Đừng dùng CN (Common Name) làm identity: SAN là chuẩn.'}
                </p>
              </>
            ),
            code: mesh ? at('mesh.yaml', 'principals:') : 'server:@peer',
            log: log.ok(`server: identity = ${cert === 'unauthorized' ? ID_MKT : ID_ORDERS}`),
          },
          () => {
            mark(4, 'ok');
            mark(5, 'ok', cert === 'unauthorized' ? '…/mkt/sa/newsletter' : '…/shop/sa/orders');
            row('s', 'client OK: CA ✓ hạn ✓ khoá ✓', 'ok');
          },
        );
        step(
          {
            title: cert === 'unauthorized' ? 'Phân quyền: newsletter không được gọi /charge → 403' : 'Phân quyền: orders được phép POST /charge',
            note:
              cert === 'unauthorized' ? (
                <>
                  <p>
                    TLS đã thành công: server biết <b>chắc chắn</b> người gọi là newsletter (xác thực, authN). Nhưng biết là ai chưa có nghĩa là được làm gì: policy chỉ cho
                    orders và checkout gọi <code>POST /charge</code> (phân quyền, authZ). Request bị từ chối với <b>403</b>
                    {mesh ? <> (Envoy trả <code>RBAC: access denied</code>)</> : ''}.
                  </p>
                  <p>
                    Đây là bài học quan trọng nhất của mTLS: <b>mTLS một mình chỉ chứng minh danh tính</b>. Không có policy, mọi service có cert hợp lệ đều gọi được mọi
                    thứ.
                  </p>
                </>
              ) : (
                <p>
                  Identity <code>{ID_ORDERS}</code> nằm trong danh sách được phép gọi <code>POST /charge</code>. Đây là bước <b>phân quyền</b> (authZ), tách biệt với bước
                  xác thực (authN) mà TLS vừa làm.
                </p>
              ),
            code: mesh ? range('mesh.yaml', 'kind: AuthorizationPolicy', 'methods: ["POST"]') : 'server:@allow',
            log: cert === 'unauthorized' ? log.warn('authz: DENY newsletter → 403') : log.ok('authz: ALLOW orders → POST /charge'),
          },
          () => {
            mark(6, cert === 'unauthorized' ? 'fail' : 'ok', cert === 'unauthorized' ? 'không có trong policy' : 'rule #1');
            s.policyHl = cert === 'unauthorized' ? [2] : [0];
            s.policyTone = cert === 'unauthorized' ? 'danger' : 'ok';
            row('cs', '{POST /charge}', 'app');
            row('sc', cert === 'unauthorized' ? '{403 forbidden}' : '{200 charged}', cert === 'unauthorized' ? 'danger' : 'ok');
            s.active = ['s', 'c'];
          },
        );
      }
    }
  }

  if (failed) {
    const f = failed;
    step(
      {
        title: 'Client nhìn thấy gì?',
        note: (
          <>
            <p>
              {mesh ? 'App orders gửi HTTP thường tới sidecar, và nhận lại ' : 'Lời gọi của client trả về lỗi TLS kiểu '}
              {mesh ? (
                <>
                  <code>503</code> kèm chi tiết kiểu <code>upstream connect error … TLS error: {f.openssl}</code>.
                </>
              ) : (
                <>
                  <code>{f.openssl}</code>.
                </>
              )}
            </p>
            <p>
              Chi tiết TLS 1.3: client gửi Finished là coi handshake <b>đã xong</b>, còn server kiểm tra cert client <b>sau đó</b>. Nên lỗi thường không hiện lúc kết nối
              mà ở lần đọc/ghi đầu tiên, đôi khi chỉ là <code>ECONNRESET</code>. Khi debug, hãy xem log phía <b>server</b> trước.
            </p>
          </>
        ),
        code: 'client:@error',
        log: log.warn(mesh ? `503 upstream: ${f.openssl}` : `Error: ${f.openssl}`),
      },
      () => {
        s.active = ['c'];
        row('c', mesh ? '503 từ sidecar' : `lỗi: ${f.alert}`, 'danger');
      },
    );
  }

  /* ---- Kết ---- */
  step(
    {
      title: mesh ? 'Service mesh: app không cần biết gì về cert' : 'Thực tế: ai làm những việc này?',
      note: mesh ? (
        <>
          <p>
            Trong mesh, app orders gọi <code>http://payments</code> bằng HTTP thường tới sidecar Envoy trên <code>localhost</code>. Sidecar làm toàn bộ mTLS ở trên, với
            cert do istiod cấp và tự xoay vòng. Phía payments, sidecar kết thúc TLS, áp dụng <code>AuthorizationPolicy</code>, rồi chuyển HTTP thường cho app.
          </p>
          <p className="muted">
            Khi chuyển dần sang mTLS: bắt đầu bằng <code>PERMISSIVE</code> (nhận cả có và không có mTLS), theo dõi tới khi mọi client đều đã vào mesh, rồi mới bật{' '}
            <code>STRICT</code>.
          </p>
        </>
      ) : (
        <>
          <p>
            Tự làm mTLS trong từng app nghĩa là mỗi app phải: đọc key/cert, tin đúng bundle, tự nạp cert mới khi xoay vòng (không restart), tự đọc SAN và
            phân quyền. Với hàng trăm service viết bằng nhiều ngôn ngữ, việc này dễ sai.
          </p>
          <p>
            Vì vậy thường giao cho <b>service mesh</b> (Istio, Linkerd: sidecar làm mTLS trong suốt) hoặc thư viện chuẩn (SPIFFE Workload API, go-spiffe). Bật Inputs
            "service mesh" để xem.
          </p>
        </>
      ),
      code: mesh ? at('mesh.yaml', 'mode: STRICT') : 'server:@rotate',
    },
    () => {
      s.active = ['c', 's'];
    },
  );
  step(
    {
      title: 'Xoay vòng chứng chỉ: cert ngắn hạn, cấp lại tự động',
      note: (
        <>
          <p>
            Cert 24 giờ được agent (SPIRE agent, istio-agent) xin cấp lại khi còn khoảng một nửa thời gian sống, và nạp nóng không cần restart. Thu hồi (CRL/OCSP) hầu như
            không dùng trong nội bộ: cert sống ngắn thì "thu hồi" chỉ là không cấp lại.
          </p>
          <p>
            Cái giá: hệ thống cấp cert trở thành <b>phụ thuộc sống còn</b>. CA hay agent chết quá TTL là toàn bộ giao tiếp nội bộ ngừng. Cần cảnh báo theo thời gian còn lại
            của cert (ví dụ &lt; 30% TTL), không đợi tới lúc hết hạn.
          </p>
        </>
      ),
      log: log.os('rotate: cert mới khi còn ~50% TTL'),
    },
    () => {
      s.caLinks = true;
      s.active = ['ca'];
    },
  );
  const result: Record<Cert, string> = {
    valid: 'handshake hai chiều thành công, policy cho phép: 200',
    expired: 'cert hết hạn: alert certificate_expired, không request nào tới được app',
    missing: 'không có cert: alert certificate_required (vì cấu hình bắt buộc cert / STRICT)',
    untrusted: 'cert do CA lạ ký: alert unknown_ca',
    unauthorized: 'xác thực thành công nhưng policy từ chối: 403',
  };
  step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            mTLS = TLS + <b>CertificateRequest</b> + client trình <b>Certificate</b> và ký <b>CertificateVerify</b>. Server kiểm tra chuỗi về CA tin cậy, thời hạn, khoá
            riêng, rồi lấy identity (SPIFFE ID) để <b>phân quyền</b>. Kết quả lần này: {result[cert]}.
          </p>
          <p>Đổi Inputs: thử cert hết hạn, thiếu cert, CA lạ, identity không được phép; bật/tắt service mesh.</p>
        </>
      ),
      log: cert === 'valid' ? log.ok('mTLS OK → 200') : log.warn(result[cert]),
    },
    () => {
      s.caLinks = false;
      s.active = [];
    },
  );
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const LX = 300;
const RX = 660;
const TOP = 104;
const ROW = 27;
const WIN = 8;

const MARK: Record<Mark, { icon: string; color: string }> = {
  wait: { icon: '·', color: 'var(--muted)' },
  ok: { icon: '✓', color: 'var(--c-ok)' },
  fail: { icon: '✕', color: 'var(--c-danger)' },
  skip: { icon: '–', color: 'var(--muted)' },
};

function CardView({ c }: { c: Card | null }) {
  if (!c) return <div className="minitable tone-muted" style={{ padding: '6px 8px', color: 'var(--muted)' }}>(chưa cấp chứng chỉ)</div>;
  return (
    <div className={`minitable tone-${c.tone}`} style={{ padding: '4px 8px' }}>
      <div style={{ fontSize: 14.5, marginBottom: 2 }}>{c.title}</div>
      {c.empty && <div style={{ color: 'var(--c-danger)', fontSize: 14 }}>{c.empty}</div>}
      {c.fields.map(([k, v]) => {
        const bad = c.bad?.includes(k);
        return (
          <div key={k} style={{ padding: '1px 4px', borderRadius: 4, background: bad ? 'color-mix(in srgb, var(--c-danger) 22%, transparent)' : undefined }}>
            <div style={{ color: 'var(--muted)', fontSize: 12.5, lineHeight: 1.15 }}>{k}</div>
            <div style={{ fontFamily: 'var(--mono)', fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', lineHeight: 1.35 }}>{v}</div>
          </div>
        );
      })}
    </div>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const mesh = inputs.mesh === true;
  const vis = s.rows.slice(-WIN);
  const last = s.rows[s.rows.length - 1]?.id;
  const on = (k: 'c' | 's' | 'ca') => s.active.includes(k);

  return (
    <Stage label="mTLS giữa hai service">
      <Box x={14} y={34} w={270} h={96} title="orders" sub={mesh ? 'client · pod + sidecar' : 'client'} tone="app" active={on('c')}>
        {s.cLines.map((l, i) => (
          <text key={i} x={12} y={60 + i * 19} fontSize={11.5} className="mono" style={{ fill: 'var(--text)' }}>
            {l.t}
          </text>
        ))}
      </Box>
      <Box x={676} y={34} w={270} h={96} title="payments" sub={mesh ? 'server · pod + sidecar' : 'server'} tone="kernel" active={on('s')}>
        {s.sLines.map((l, i) => (
          <text key={i} x={12} y={60 + i * 19} fontSize={11.5} className="mono" style={{ fill: 'var(--text)' }}>
            {l.t}
          </text>
        ))}
      </Box>
      <Box x={385} y={26} w={190} h={52} title="CA nội bộ" sub="prod-ca · trust bundle" tone="dns" active={on('ca')} />
      {s.caLinks && (
        <>
          <Wire from={[385, 52]} to={[286, 70]} tone="dns" arrow="end" dashed label="ký cert" />
          <Wire from={[575, 52]} to={[674, 70]} tone="dns" arrow="end" dashed label="ký cert" />
        </>
      )}

      {/* Thang TLS */}
      <Label x={LX + 6} y={96} anchor="start" size={12.5} tone="muted">
        {mesh ? 'sidecar orders' : 'orders'}
      </Label>
      <Label x={RX - 6} y={96} anchor="end" size={12.5} tone="muted">
        {mesh ? 'sidecar payments' : 'payments'}
      </Label>
      <line x1={LX} x2={LX} y1={100} y2={330} style={{ stroke: 'var(--c-app)', strokeWidth: 2 }} />
      <line x1={RX} x2={RX} y1={100} y2={330} style={{ stroke: 'var(--c-kernel)', strokeWidth: 2 }} />
      {vis.map((m, i) => {
        const y = TOP + i * ROW;
        if (m.dir === 'c' || m.dir === 's') {
          const w = m.text.length * 6.7 + 16;
          const x0 = m.dir === 'c' ? LX + 6 : RX - 6 - w;
          return (
            <Mover key={m.id} x={0} y={y}>
              <g className={`tone-${m.tone}`}>
                <rect x={x0} y={-1} width={w} height={19} rx={9} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: m.id === last ? 2 : 1 }} />
                <text x={x0 + w / 2} y={12.5} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--text)' }}>
                  {m.text}
                </text>
              </g>
            </Mover>
          );
        }
        const [a, b] = m.dir === 'cs' ? [LX + 3, RX - 3] : [RX - 3, LX + 3];
        return (
          <Mover key={m.id} x={0} y={y}>
            <Wire from={[a, 2]} to={[b, 16]} arrow="end" tone={m.tone} label={m.text} active={m.id === last} />
          </Mover>
        );
      })}

      {/* Thẻ chứng chỉ */}
      <Html x={14} y={140} w={270} h={192}>
        <CardView c={s.cCard} />
      </Html>
      <Html x={676} y={140} w={270} h={192}>
        <CardView c={s.sCard} />
      </Html>

      {/* Checklist và policy */}
      <Html x={14} y={342} w={452} h={192}>
        <div className="minitable tone-kernel" style={{ padding: '4px 8px' }}>
          <div style={{ fontSize: 15, marginBottom: 2 }}>{s.checkTitle}</div>
          {s.checks.map((c, i) => (
            <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'baseline', lineHeight: 1.45 }}>
              <span style={{ width: 14, textAlign: 'center', fontWeight: 700, color: MARK[c.mark].color }}>{MARK[c.mark].icon}</span>
              <span style={{ fontSize: 13.5, flex: 1, color: c.mark === 'skip' ? 'var(--muted)' : undefined, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {c.text}
              </span>
              {c.detail && <span style={{ fontFamily: 'var(--mono)', fontSize: 11, color: MARK[c.mark].color, whiteSpace: 'nowrap' }}>{c.detail}</span>}
            </div>
          ))}
        </div>
      </Html>
      <Html x={480} y={342} w={466} h={192}>
        <MiniTable
          title={mesh ? 'AuthorizationPolicy của payments' : 'Danh sách ALLOW trong code server'}
          head={['Người gọi (principal)', 'Được làm', '']}
          rows={[
            ['…/ns/shop/sa/orders', 'POST /charge', 'ALLOW'],
            ['…/ns/shop/sa/checkout', 'POST /charge', 'ALLOW'],
            ['mọi identity khác', '*', 'DENY'],
          ]}
          highlight={s.policyHl}
          tone={s.policyTone}
        />
        <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 6 }}>Xác thực (authN) = TLS biết bạn là ai. Phân quyền (authZ) = bảng này.</div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần mTLS?</h2>
      <p>
        Mô hình cũ: "đã ở trong mạng nội bộ thì tin nhau". Firewall bảo vệ vòng ngoài, bên trong các service gọi nhau bằng HTTP thường, cùng lắm là kiểm tra IP nguồn hoặc
        một API key dùng chung. Chỉ cần một máy bên trong bị chiếm (một pod có lỗ hổng, một laptop VPN nhiễm mã độc), kẻ tấn công đọc được traffic và gọi được mọi service.
        Trong Kubernetes, IP pod còn thay đổi liên tục nên allowlist theo IP gần như vô nghĩa.
      </p>
      <p>
        <b>Zero trust</b> đổi cách nghĩ: vị trí mạng không phải là danh tính. Mỗi kết nối phải được <b>mã hoá</b> và mỗi bên phải <b>chứng minh mình là ai</b>. mTLS làm
        đúng hai việc đó ở tầng transport, cho mọi giao thức chạy trên TCP (HTTP, gRPC, Postgres, Kafka…).
      </p>

      <h2>TLS thường và mTLS</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>TLS thường</th>
            <th>mTLS</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Server trình chứng chỉ</td>
            <td>có</td>
            <td>có</td>
          </tr>
          <tr>
            <td>Server gửi CertificateRequest</td>
            <td>không</td>
            <td>có</td>
          </tr>
          <tr>
            <td>Client trình chứng chỉ + CertificateVerify</td>
            <td>không</td>
            <td>có</td>
          </tr>
          <tr>
            <td>Server biết client là ai</td>
            <td>ở tầng HTTP (cookie, token)</td>
            <td>ngay khi bắt tay (SAN của cert)</td>
          </tr>
          <tr>
            <td>Dùng ở đâu</td>
            <td>web công khai</td>
            <td>service ↔ service, thiết bị IoT, đối tác B2B, ngân hàng</td>
          </tr>
        </tbody>
      </table>
      <p className="muted">
        Giản lược trong mô phỏng: bỏ qua TCP handshake, bỏ qua các message phụ (NewSessionTicket…), chuỗi chứng chỉ chỉ có intermediate + root, thời gian là ví dụ.
      </p>

      <h2>Identity: SPIFFE</h2>
      <p>
        SPIFFE chuẩn hoá cách đặt tên workload: <code>spiffe://&lt;trust-domain&gt;/&lt;đường dẫn&gt;</code>, thường là{' '}
        <code>spiffe://prod/ns/shop/sa/orders</code> (namespace + service account Kubernetes). ID nằm trong trường SAN kiểu URI của chứng chỉ (gọi là SVID). SPIRE là cài đặt
        tham chiếu: agent trên mỗi node xác minh workload (node nào, pod nào, service account nào) rồi xin CA cấp SVID ngắn hạn. Istio làm việc tương tự với istiod.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Cert hết hạn đồng loạt</b>: rotation chết lặng lẽ (agent crash, mất quyền, CA hết hạn). Cảnh báo theo thời gian còn lại của cert, kiểm tra đường xoay vòng
          trong staging.
        </li>
        <li>
          <b>Chỉ yêu cầu cert mà không bắt buộc</b> (Node <code>rejectUnauthorized: false</code>, Spring <code>client-auth=want</code>, mesh PERMISSIVE vĩnh viễn): trông như có mTLS mà thật ra ai cũng vào được.
        </li>
        <li>
          <b>Có mTLS nhưng không có authorization policy</b>: mọi workload có cert hợp lệ gọi được mọi thứ. mTLS là authN, vẫn cần authZ.
        </li>
        <li>
          <b>Tin header identity từ bất kỳ đâu</b>: TLS kết thúc ở load balancer/ingress, LB chuyển identity cho app qua header (XFCC, <code>X-Client-Cert</code>). Nếu
          app tin header này cả khi request không đi qua LB, ai cũng giả mạo được. Proxy phải xoá header đó từ request bên ngoài.
        </li>
        <li>
          <b>Đổi CA không chồng lấn</b>: phát cert do CA mới ký trước khi mọi nơi tin CA mới → unknown_ca. Trust bundle phải chứa cả cũ lẫn mới trong giai đoạn chuyển.
        </li>
        <li>
          <b>Lệch đồng hồ</b>: cert mới cấp bị coi là "chưa tới hạn" trên máy chạy nhanh/chậm. Chạy NTP, và CA thường lùi notBefore vài phút.
        </li>
        <li>
          <b>Dùng CN làm identity</b>, hoặc so khớp chuỗi lỏng lẻo (prefix match). Dùng SAN và so khớp chính xác.
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Kết thúc TLS ở đâu?</b> Kết thúc ở LB thì mất mTLS đầu-cuối: đoạn LB → app là plaintext hoặc TLS khác, identity chỉ còn là header. Với yêu cầu cao, dùng LB
          L4 passthrough hoặc mesh để mTLS đi tới tận pod.
        </li>
        <li>
          <b>Hiệu năng</b>: handshake tốn thêm một chữ ký và một lần kiểm tra chuỗi; dùng kết nối lâu (HTTP/2, pool) thì chi phí gần như bằng 0. Sidecar thêm vài trăm µs
          và RAM cho mỗi pod; ambient mesh / eBPF giảm phần này.
        </li>
        <li>
          <b>Chuyển đổi dần</b>: PERMISSIVE → đo tỷ lệ traffic mTLS → STRICT theo namespace. Có metric cho kết nối plaintext còn sót.
        </li>
        <li>
          <b>mTLS với đối tác bên ngoài</b> (ngân hàng, B2B): cert sống dài hơn, phải lên lịch gia hạn, chia sẻ CA bundle qua kênh an toàn, và có kế hoạch khi đối tác đổi
          CA.
        </li>
        <li>
          <b>Kết hợp với token</b>: mTLS chứng minh <i>service</i> nào gọi; JWT trong request chứng minh <i>người dùng</i> nào yêu cầu. Hệ thống tốt dùng cả hai (bài{' '}
          <a href="#/lesson/auth-session-jwt">Session & JWT</a>).
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>mTLS khác TLS thế nào?</b> Server gửi CertificateRequest; client trình chứng chỉ và ký CertificateVerify; server xác minh client.
        </li>
        <li>
          <b>Chứng chỉ là công khai, sao kẻ copy được cert không giả mạo được?</b> CertificateVerify yêu cầu chữ ký bằng khoá riêng tương ứng, mà khoá không rời máy.
        </li>
        <li>
          <b>Có mTLS rồi còn cần authorization không?</b> Có. mTLS chỉ trả lời "ai", policy trả lời "được làm gì".
        </li>
        <li>
          <b>Vì sao cert nội bộ chỉ sống vài giờ tới một ngày?</b> Giảm thiệt hại khi lộ khoá, thay cho thu hồi; đổi lại phải tự động hoá xoay vòng.
        </li>
        <li>
          <b>Service mesh làm mTLS "trong suốt" nghĩa là gì?</b> App nói HTTP thường với sidecar trên localhost; sidecar làm TLS hai chiều, xoay vòng cert, áp dụng policy.
        </li>
      </ul>

      <h2>Tự tay thử</h2>
      <pre>
        <code>{`# 1. Tạo CA và cert client có SPIFFE ID (OpenSSL 3)
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \\
  -keyout ca.key -out ca.crt -days 30 -subj "/CN=prod-ca"
openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \\
  -keyout orders.key -out orders.csr -subj "/CN=orders"
openssl x509 -req -in orders.csr -CA ca.crt -CAkey ca.key -CAcreateserial \\
  -out orders.crt -days 1 \\
  -extfile <(printf "subjectAltName=URI:spiffe://prod/ns/shop/sa/orders\\nextendedKeyUsage=clientAuth")

# 2. Xem cert: SAN, hạn, EKU
openssl x509 -in orders.crt -noout -subject -issuer -dates -ext subjectAltName,extendedKeyUsage

# 3. Thử kết nối mTLS (có / không có cert)
openssl s_client -connect payments.shop.svc:8443 -CAfile ca.crt -cert orders.crt -key orders.key
openssl s_client -connect payments.shop.svc:8443 -CAfile ca.crt   # → alert certificate required
curl --cacert ca.crt --cert orders.crt --key orders.key https://payments.shop.svc:8443/charge

# 4. Trong Istio
istioctl x describe pod <payments-pod>            # mTLS mode, policy áp dụng
istioctl proxy-config secret <orders-pod>         # cert hiện tại của sidecar, hạn dùng
kubectl get peerauthentication,authorizationpolicy -A`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/tls-handshake">HTTPS & TLS</a>, <a href="#/lesson/service-mesh">Service mesh</a>, <a href="#/lesson/api-gateway">API gateway</a>,{' '}
        <a href="#/lesson/web-security">Bảo mật web</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'mtls',
  section: 'net',
  order: 177,
  stage: 7,
  level: 'Senior',
  title: 'mTLS: xác thực hai chiều giữa các service',
  short: 'mTLS',
  summary: 'Không chỉ client kiểm tra server: server cũng kiểm tra chứng chỉ client. Dùng trong service mesh và zero trust.',
  code: [
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'payments đòi và kiểm tra cert client' },
    { name: 'client', lang: 'go', source: '', variants: CLIENT, caption: 'orders trình cert khi gọi' },
    { name: 'mesh.yaml', lang: 'text', source: MESH_YAML, caption: 'Cùng việc đó bằng Istio (sidecar)' },
  ],
  inputs: [
    {
      key: 'clientCert',
      label: 'Chứng chỉ của client',
      type: 'select',
      options: [
        { value: 'valid', label: 'Hợp lệ (orders)' },
        { value: 'expired', label: 'Hết hạn (rotation hỏng)' },
        { value: 'missing', label: 'Không có cert' },
        { value: 'untrusted', label: 'Do CA lạ ký' },
        { value: 'unauthorized', label: 'Hợp lệ nhưng không được phép' },
      ],
      hint: 'Mỗi lỗi bị chặn ở một bước kiểm tra khác nhau',
    },
    { key: 'mesh', label: 'Service mesh (sidecar làm mTLS)', type: 'toggle' },
  ],
  defaults: { clientCert: 'valid', mesh: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Client (orders)' },
    { tone: 'kernel', label: 'Server (payments)' },
    { tone: 'dns', label: 'CA / CertificateRequest' },
    { tone: 'ok', label: 'Kiểm tra đạt' },
    { tone: 'danger', label: 'Alert / bị từ chối' },
  ],
};

export default lesson;
