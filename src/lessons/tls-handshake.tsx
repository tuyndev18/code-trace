import type { CSSProperties } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Mover, Packet, Pill, Slots, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Mode = 'full' | 'resume' | 'zero';
type CertStatus = 'wait' | 'check' | 'ok' | 'fail' | 'skip';
interface Cert {
  name: string;
  by: string;
  st: CertStatus;
  why: string;
}
interface Msg {
  id: string;
  dir: 'cs' | 'sc';
  text: string;
  tone: Tone;
}
interface S {
  msgs: Msg[];
  /** Các ô trong bảng khoá đã lộ ra. */
  k: { a: boolean; A: boolean; b: boolean; B: boolean; cs: boolean; ss: boolean; hkdf: boolean; psk: boolean };
  certs: Cert[];
  wire: { title: string; text: string; secret: boolean } | null;
  pkt: { key: string; layers: PacketLayer[]; caption: string } | null;
  rtts: { id: string; text: string; tone: Tone }[];
  pill: { text: string; tone: Tone };
}

const P = 23;
const G = 5;
const A_SECRET = 6;
const B_SECRET = 15;
function modpow(base: number, exp: number, mod: number) {
  let r = 1;
  let b = base % mod;
  let e = exp;
  while (e > 0) {
    if (e & 1) r = (r * b) % mod;
    b = (b * b) % mod;
    e >>= 1;
  }
  return r;
}
const A_PUB = modpow(G, A_SECRET, P); // 8
const B_PUB = modpow(G, B_SECRET, P); // 19
const SHARED = modpow(B_PUB, A_SECRET, P); // 2
const SHARED2 = modpow(A_PUB, B_SECRET, P); // 2

/** Chuỗi hex giả, cố định theo seed: trông như dữ liệu đã mã hoá. */
function noise(seed: number, n: number) {
  let x = seed * 9301 + 49297;
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    out.push(((x >> 16) & 0xff).toString(16).padStart(2, '0'));
  }
  return out.join(' ');
}

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'client.go',
    source: `// client.go: HTTPS = HTTP chạy trong TLS, TLS chạy trên TCP (crypto/tls)
cache := tls.NewLRUClientSessionCache(64) // NewSessionTicket được lưu vào đây cho lần sau «ticket»
cfg := &tls.Config{
	ServerName:         "shop.vn", // SNI: tên miền, gửi RÕ trong ClientHello
	MinVersion:         tls.VersionTLS13,
	ClientSessionCache: cache, // có ticket cũ → thử resumption «resume»
}
conn, err := tls.Dial("tcp", "shop.vn:443", cfg) // TCP connect tới cổng 443 + handshake «connect,host»
if err != nil { // vd x509: certificate signed by unknown authority «error»
	log.Fatal(err) «error»
}
// tới đây: handshake xong VÀ chứng chỉ đã được kiểm tra
conn.Write([]byte("GET / HTTP/1.1\\r\\nHost: shop.vn\\r\\n\\r\\n")) // mã hoá rồi mới vào TCP «write»
io.Copy(os.Stdout, conn) // dữ liệu đã giải mã «data»
`,
  },
  node: {
    file: 'client.ts',
    source: `// client.ts: HTTPS = HTTP chạy trong TLS, TLS chạy trên TCP
import tls from "node:tls";
const savedTicket = loadTicketFromDisk(); // undefined nếu là lần đầu ghé shop.vn

const sock = tls.connect({ «connect»
  host: "shop.vn", port: 443,     // TCP connect tới cổng 443 «host»
  servername: "shop.vn",          // SNI: tên miền, gửi RÕ trong ClientHello
  minVersion: "TLSv1.3",
  session: savedTicket,           // có ticket cũ → thử resumption «resume»
}, () => {
  // 'secureConnect': handshake xong VÀ chứng chỉ đã được kiểm tra
  sock.write("GET / HTTP/1.1\\r\\nHost: shop.vn\\r\\n\\r\\n"); // mã hoá rồi mới vào TCP «write»
});
sock.on("session", (t) => saveTicketToDisk(t)); // NewSessionTicket cho lần sau «ticket»
sock.on("data", (d) => console.log(d.toString())); // dữ liệu đã giải mã «data»
sock.on("error", (e) => console.error(e.code));    // vd SELF_SIGNED_CERT_IN_CHAIN «error»
`,
  },
  java: {
    file: 'Client.java',
    source: `// Client.java: HTTPS = HTTP chạy trong TLS, TLS chạy trên TCP (JSSE)
SSLContext ctx = SSLContext.getInstance("TLSv1.3");
ctx.init(null, null, null); // trust store mặc định; ctx giữ session cache «ticket,resume»
SSLSocket sock = (SSLSocket) ctx.getSocketFactory()
        .createSocket("shop.vn", 443); // TCP connect tới cổng 443 «connect,host»
SSLParameters params = sock.getSSLParameters();
params.setServerNames(List.of(new SNIHostName("shop.vn"))); // SNI, gửi RÕ trong ClientHello
params.setEndpointIdentificationAlgorithm("HTTPS"); // kiểm tên miền trong chứng chỉ
sock.setSSLParameters(params);
try {
    sock.startHandshake(); // xong: handshake VÀ chứng chỉ đã được kiểm tra «connect»
    sock.getOutputStream().write("GET / HTTP/1.1\\r\\nHost: shop.vn\\r\\n\\r\\n".getBytes()); // mã hoá rồi mới vào TCP «write»
    sock.getInputStream().transferTo(System.out); // dữ liệu đã giải mã «data»
} catch (SSLHandshakeException e) { // vd PKIX path building failed «error»
    System.err.println(e.getMessage()); «error»
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: HTTPS = HTTP chạy trong TLS, TLS chạy trên TCP (SslStream)
using var tcp = new TcpClient("shop.vn", 443); // TCP connect tới cổng 443 «connect,host»
using var tls = new SslStream(tcp.GetStream());
try
{
    await tls.AuthenticateAsClientAsync(new SslClientAuthenticationOptions «connect»
    {
        TargetHost = "shop.vn", // SNI: tên miền, gửi RÕ trong ClientHello
        EnabledSslProtocols = SslProtocols.Tls13,
        // .NET tự cache session theo TargetHost: có ticket cũ → thử resumption «resume»
    }); // xong: handshake VÀ chứng chỉ đã được kiểm tra; ticket mới vào cache «ticket»
    await tls.WriteAsync(Encoding.ASCII.GetBytes("GET / HTTP/1.1\\r\\nHost: shop.vn\\r\\n\\r\\n")); // mã hoá rồi mới vào TCP «write»
    await tls.CopyToAsync(Console.OpenStandardOutput()); // dữ liệu đã giải mã «data»
}
catch (AuthenticationException e) // vd RemoteCertificateChainErrors «error»
{
    Console.Error.WriteLine(e.Message); «error»
}
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: HTTPS = HTTP chạy trong TLS, TLS chạy trên TCP (tokio-rustls)
let mut config = ClientConfig::builder_with_protocol_versions(&[&rustls::version::TLS13])
    .with_root_certificates(roots)
    .with_no_client_auth();
config.resumption = Resumption::in_memory_sessions(256); // giữ NewSessionTicket cho lần sau «ticket,resume»
let tcp = TcpStream::connect("shop.vn:443").await?; // TCP connect tới cổng 443 «connect,host»
let sni = ServerName::try_from("shop.vn")?; // SNI: tên miền, gửi RÕ trong ClientHello
let mut tls = match TlsConnector::from(Arc::new(config)).connect(sni, tcp).await { «connect»
    Ok(s) => s, // handshake xong VÀ chứng chỉ đã được kiểm tra
    Err(e) => return Err(e.into()), // vd invalid peer certificate: UnknownIssuer «error»
};
tls.write_all(b"GET / HTTP/1.1\\r\\nHost: shop.vn\\r\\n\\r\\n").await?; // mã hoá rồi mới vào TCP «write»
let mut body = String::new();
tls.read_to_string(&mut body).await?; // dữ liệu đã giải mã «data»
`,
  },
};

const ECDHE: CodeFile['variants'] = {
  go: {
    file: 'ecdhe.go',
    source: `// ecdhe.go: Diffie-Hellman với số nhỏ cho dễ nhẩm (math/big)
// (thật: crypto/ecdh với X25519, số bí mật dài ~2^255)
p, g := big.NewInt(${P}), big.NewInt(${G}) // công khai, ai cũng biết

a := big.NewInt(${A_SECRET})              // client chọn ngẫu nhiên, KHÔNG gửi đi «client»
A := new(big.Int).Exp(g, a, p) // = ${A_PUB} → nằm trong ClientHello (key_share) «client»

b := big.NewInt(${B_SECRET})              // server chọn ngẫu nhiên, KHÔNG gửi đi «server»
B := new(big.Int).Exp(g, b, p) // = ${B_PUB} → nằm trong ServerHello (key_share) «server»

clientSecret := new(big.Int).Exp(B, a, p) // = ${SHARED} «shared»
serverSecret := new(big.Int).Exp(A, b, p) // = ${SHARED2}  (giống hệt!) «shared»

// Từ bí mật chung + hash của mọi message đã trao đổi: «kdf»
hsKey := hkdfExpand(secret, transcript, "handshake")    // mã hoá phần còn lại của handshake «kdf»
appKey := hkdfExpand(secret, transcript, "application") // mã hoá HTTP «kdf»
`,
  },
  node: {
    file: 'ecdhe.ts',
    source: `// ecdhe.ts: Diffie-Hellman với số nhỏ cho dễ nhẩm (bigint)
// (thật: crypto.diffieHellman với X25519, số bí mật dài ~2^255)
const p = ${P}n, g = ${G}n; // công khai, ai cũng biết

const a = ${A_SECRET}n;              // client chọn ngẫu nhiên, KHÔNG gửi đi «client»
const A = modPow(g, a, p); // = ${A_PUB} → nằm trong ClientHello (key_share) «client»

const b = ${B_SECRET}n;              // server chọn ngẫu nhiên, KHÔNG gửi đi «server»
const B = modPow(g, b, p); // = ${B_PUB} → nằm trong ServerHello (key_share) «server»

const clientSecret = modPow(B, a, p); // = ${SHARED} «shared»
const serverSecret = modPow(A, b, p); // = ${SHARED2}  (giống hệt!) «shared»

// Từ bí mật chung + hash của mọi message đã trao đổi: «kdf»
const hsKey = hkdfSync("sha256", secret, transcript, "handshake", 32);    // mã hoá phần còn lại của handshake «kdf»
const appKey = hkdfSync("sha256", secret, transcript, "application", 32); // mã hoá HTTP «kdf»
`,
  },
  java: {
    file: 'Ecdhe.java',
    source: `// Ecdhe.java: Diffie-Hellman với số nhỏ cho dễ nhẩm (BigInteger)
// (thật: KeyAgreement "X25519", số bí mật dài ~2^255)
BigInteger p = BigInteger.valueOf(${P}), g = BigInteger.valueOf(${G}); // công khai, ai cũng biết

BigInteger a = BigInteger.valueOf(${A_SECRET});  // client chọn ngẫu nhiên, KHÔNG gửi đi «client»
BigInteger A = g.modPow(a, p); // = ${A_PUB} → nằm trong ClientHello (key_share) «client»

BigInteger b = BigInteger.valueOf(${B_SECRET}); // server chọn ngẫu nhiên, KHÔNG gửi đi «server»
BigInteger B = g.modPow(b, p); // = ${B_PUB} → nằm trong ServerHello (key_share) «server»

BigInteger clientSecret = B.modPow(a, p); // = ${SHARED} «shared»
BigInteger serverSecret = A.modPow(b, p); // = ${SHARED2}  (giống hệt!) «shared»

// Từ bí mật chung + hash của mọi message đã trao đổi: «kdf»
byte[] hsKey  = hkdfExpand(secret, transcript, "handshake");   // mã hoá phần còn lại của handshake «kdf»
byte[] appKey = hkdfExpand(secret, transcript, "application"); // mã hoá HTTP «kdf»
`,
  },
  csharp: {
    file: 'Ecdhe.cs',
    source: `// Ecdhe.cs: Diffie-Hellman với số nhỏ cho dễ nhẩm (BigInteger)
// (thật: ECDiffieHellman, đường cong X25519/P-256, số bí mật dài ~2^255)
BigInteger p = ${P}, g = ${G}; // công khai, ai cũng biết

BigInteger a = ${A_SECRET};               // client chọn ngẫu nhiên, KHÔNG gửi đi «client»
var A = BigInteger.ModPow(g, a, p); // = ${A_PUB} → nằm trong ClientHello (key_share) «client»

BigInteger b = ${B_SECRET};              // server chọn ngẫu nhiên, KHÔNG gửi đi «server»
var B = BigInteger.ModPow(g, b, p); // = ${B_PUB} → nằm trong ServerHello (key_share) «server»

var clientSecret = BigInteger.ModPow(B, a, p); // = ${SHARED} «shared»
var serverSecret = BigInteger.ModPow(A, b, p); // = ${SHARED2}  (giống hệt!) «shared»

// Từ bí mật chung + hash của mọi message đã trao đổi: «kdf»
var hsKey  = HKDF.Expand(HashAlgorithmName.SHA256, secret, 32, Info(transcript, "handshake"));   // mã hoá handshake «kdf»
var appKey = HKDF.Expand(HashAlgorithmName.SHA256, secret, 32, Info(transcript, "application")); // mã hoá HTTP «kdf»
`,
  },
  rust: {
    file: 'ecdhe.rs',
    source: `// ecdhe.rs: Diffie-Hellman với số nhỏ cho dễ nhẩm (num-bigint)
// (thật: x25519-dalek, số bí mật dài ~2^255)
let (p, g) = (BigUint::from(${P}u32), BigUint::from(${G}u32)); // công khai, ai cũng biết

let a = BigUint::from(${A_SECRET}u32);    // client chọn ngẫu nhiên, KHÔNG gửi đi «client»
let big_a = g.modpow(&a, &p); // = ${A_PUB} → nằm trong ClientHello (key_share) «client»

let b = BigUint::from(${B_SECRET}u32);   // server chọn ngẫu nhiên, KHÔNG gửi đi «server»
let big_b = g.modpow(&b, &p); // = ${B_PUB} → nằm trong ServerHello (key_share) «server»

let client_secret = big_b.modpow(&a, &p); // = ${SHARED} «shared»
let server_secret = big_a.modpow(&b, &p); // = ${SHARED2}  (giống hệt!) «shared»

// Từ bí mật chung + hash của mọi message đã trao đổi: «kdf»
let hs_key = hkdf_expand(&secret, &transcript, b"handshake");    // mã hoá phần còn lại của handshake «kdf»
let app_key = hkdf_expand(&secret, &transcript, b"application"); // mã hoá HTTP «kdf»
`,
  },
};

const TRACE = `# Bắt tay TLS 1.3 (rút gọn).  [..] = gửi rõ,  {..} = đã mã hoá
C → S  [ClientHello]
         random, cipher_suites, supported_groups: x25519
         key_share: A        server_name: shop.vn
         pre_shared_key: ticket      (chỉ khi resumption)
         early_data                  (chỉ khi 0-RTT)
       {GET / HTTP/1.1}              (early data, chỉ khi 0-RTT)
S → C  [ServerHello]  cipher: TLS_AES_128_GCM_SHA256, key_share: B
       {EncryptedExtensions}
       {Certificate}         shop.vn → CA trung gian
       {CertificateVerify}   chữ ký trên transcript
       {Finished}            HMAC của transcript
C → S  {Finished}
       {GET / HTTP/1.1}      application data
S → C  {HTTP/1.1 200 OK}
       {NewSessionTicket}    vé để lần sau resumption
`;

const SRC: Record<string, string> = { 'handshake.txt': TRACE };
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
  return `${file}:${lines.findIndex((l) => l.includes(a)) + 1}-${lines.findIndex((l) => l.includes(b)) + 1}`;
}

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const mode = (String(inputs.mode ?? 'full') as Mode) || 'full';
  const bad = mode === 'full' && inputs.badCert === true;

  const goodChain: Cert[] = [
    { name: 'shop.vn', by: 'Demo CA R1', st: 'wait', why: '' },
    { name: 'Demo CA R1', by: 'Demo Root X1', st: 'wait', why: '' },
    { name: 'Demo Root X1', by: '(tự ký)', st: 'wait', why: '' },
  ];
  const badChain: Cert[] = [
    { name: 'shop.vn', by: 'CafeWifi Proxy CA', st: 'wait', why: '' },
    { name: 'CafeWifi Proxy CA', by: '(tự ký)', st: 'wait', why: '' },
    { name: '(root tin cậy?)', by: '', st: 'wait', why: '' },
  ];
  const r = recorder<S>({
    msgs: [],
    k: { a: false, A: false, b: false, B: false, cs: false, ss: false, hkdf: false, psk: false },
    certs: mode === 'full' ? (bad ? badChain : goodChain) : goodChain.map((c) => ({ ...c, st: 'skip' as CertStatus })),
    wire: null,
    pkt: null,
    rtts: [],
    pill: { text: 'chưa kết nối', tone: 'muted' },
  });
  const s = r.state;
  let mid = 0;
  const send = (dir: 'cs' | 'sc', text: string, tone: Tone) => s.msgs.push({ id: `m${mid++}`, dir, text, tone });
  const enc = (seed: number, label: string) => ({ title: `${label}: kẻ nghe lén thấy`, text: `17 03 03 00 ${noise(seed, 1)} | ${noise(seed + 1, 22)} …`, secret: true });

  /* ---------- Mở đầu ---------- */
  r.step({
    title: 'HTTPS = HTTP bên trong TLS, TLS chạy trên TCP',
    note: (
      <>
        <p>
          Trình duyệt muốn tải <code>https://shop.vn/</code>. Chữ "s" nghĩa là: vẫn là HTTP y như bài trước, nhưng mọi byte HTTP được{' '}
          <b>mã hoá bởi TLS</b> trước khi giao cho TCP. Cổng mặc định là <b>443</b>.
        </p>
        <p>
          {mode === 'full'
            ? 'Đây là lần đầu client ghé shop.vn: phải bắt tay TLS đầy đủ, kể cả kiểm tra chứng chỉ.'
            : mode === 'resume'
              ? 'Client đã ghé shop.vn hôm qua và còn giữ một session ticket: có thể nối lại phiên (resumption).'
              : 'Client còn giữ session ticket và sẽ thử gửi request ngay trong gói đầu tiên (0-RTT).'}{' '}
          TLS giải quyết 3 việc: <b>bí mật</b> (người giữa đường không đọc được), <b>toàn vẹn</b> (không sửa được) và{' '}
          <b>xác thực</b> (đúng là shop.vn chứ không phải kẻ mạo danh).
        </p>
      </>
    ),
    code: 'client:@connect',
    log: log.app(`TLS connect shop.vn:443 mode=${mode}${bad ? ', chứng chỉ giả' : ''}`),
  });

  r.step(
    {
      title: 'Bắt tay TCP trước (1 RTT)',
      note: (
        <p>
          TLS cần một kênh byte tin cậy bên dưới, nên trước hết vẫn là SYN, SYN-ACK, ACK như mọi kết nối TCP (bài{' '}
          <a href="#/lesson/tcp-handshake">TCP handshake</a>). Mất 1 RTT, chưa có gì được mã hoá.
        </p>
      ),
      code: 'client:@host',
      log: log.net('TCP shop.vn:443 ESTABLISHED (+1 RTT)'),
    },
    () => {
      send('cs', 'SYN', 'kernel');
      send('sc', 'SYN-ACK', 'kernel');
      send('cs', 'ACK', 'kernel');
      s.rtts.push({ id: 'tcp', text: 'TCP', tone: 'kernel' });
      s.pill = { text: 'TCP: ESTABLISHED', tone: 'kernel' };
      s.pkt = { key: 'tcp', layers: ['IP', 'TCP ACK'], caption: 'chưa có TLS' };
    },
  );

  /* ---------- Client chuẩn bị ---------- */
  r.step(
    {
      title: mode === 'full' ? 'Client chọn số bí mật a, tính A' : 'Client lấy ticket cũ, vẫn tạo khoá tạm a, A',
      note: (
        <>
          {mode !== 'full' && (
            <p>
              Ticket là "vé" server đưa ở lần trước, bên trong (đã mã hoá bằng khoá chỉ server biết) có một <b>PSK</b> (pre-shared
              key). Client cũng giữ PSK đó.
            </p>
          )}
          <p>
            Client chọn ngẫu nhiên số bí mật <b>a = {A_SECRET}</b> và tính <b>A = g^a mod p = {G}^{A_SECRET} mod {P} = {A_PUB}</b>. Số a{' '}
            <b>không bao giờ</b> rời máy; chỉ A được gửi đi. Đây là khoá <b>tạm</b> (ephemeral): dùng cho đúng một kết nối rồi xoá.
          </p>
          <p className="muted">Số nhỏ cho dễ nhẩm. Thực tế dùng đường cong X25519, số bí mật dài 256 bit.</p>
        </>
      ),
      code: 'ecdhe:@client',
      log: log.app(`a=${A_SECRET} (bí mật), A=${A_PUB}`),
    },
    () => {
      s.k.a = true;
      s.k.A = true;
      if (mode !== 'full') s.k.psk = true;
    },
  );

  /* ---------- ClientHello ---------- */
  r.step(
    {
      title: 'ClientHello: kèm luôn key share',
      note: (
        <>
          <p>
            Gói đầu tiên của TLS. Nó chứa: một số ngẫu nhiên, danh sách <b>cipher suite</b> client hỗ trợ, nhóm khoá (x25519) và quan
            trọng nhất là <b>key_share: A = {A_PUB}</b>. TLS 1.3 "đoán trước" server sẽ đồng ý x25519 nên gửi khoá công khai ngay, đỡ
            mất một lượt hỏi đáp.
          </p>
          <p>
            ClientHello đi <b>dạng rõ</b>: chưa có khoá nào để mã hoá. Kẻ nghe lén thấy cả <b>SNI = shop.vn</b>, tức là biết bạn vào
            trang nào, dù không biết bạn xem gì.
            {mode !== 'full' && <> Kèm theo là <code>pre_shared_key</code>: chính cái ticket.</>}
            {mode === 'zero' && <> Và cờ <code>early_data</code>: "tôi sẽ gửi dữ liệu ngay".</>}
          </p>
        </>
      ),
      code: mode === 'full' ? range('handshake.txt', '[ClientHello]', 'key_share: A') : range('handshake.txt', '[ClientHello]', mode === 'zero' ? 'early_data  ' : 'pre_shared_key'),
      log: log.net(`→ ClientHello (SNI=shop.vn, key_share=${A_PUB}${mode !== 'full' ? ', psk' : ''})`),
    },
    () => {
      send('cs', mode === 'full' ? `ClientHello · A=${A_PUB}` : `ClientHello · A=${A_PUB} · ticket`, 'app');
      s.wire = {
        title: 'ClientHello: kẻ nghe lén thấy (gửi rõ)',
        text: `TLS 1.3 · SNI: shop.vn · ciphers: AES_128_GCM, CHACHA20 · key_share: ${A_PUB}${mode !== 'full' ? ' · psk: <ticket mờ>' : ''}`,
        secret: false,
      };
      s.pkt = { key: 'ch', layers: ['IP', 'TCP', 'TLS ClientHello'], caption: 'TLS record dạng rõ' };
      s.pill = { text: 'TLS: đang bắt tay', tone: 'app' };
    },
  );

  if (mode === 'zero') {
    r.step(
      {
        title: '0-RTT: GET / đi cùng chuyến với ClientHello',
        note: (
          <>
            <p>
              Client dùng <b>PSK</b> trong ticket để sinh ngay khoá "early data" và mã hoá <code>GET /</code>, gửi luôn trong cùng chuyến
              với ClientHello, không chờ server trả lời. TLS gần như không tốn thêm RTT nào.
            </p>
            <p>
              Cái giá: early data chỉ được bảo vệ bởi PSK, nên kẻ giữa đường có thể <b>ghi lại và phát lại</b> (replay) gói này. Server
              sẽ chạy <code>GET /</code> hai lần. Vì vậy chỉ dùng 0-RTT cho request <b>idempotent</b> (GET đọc dữ liệu), không bao giờ
              cho "chuyển tiền".
            </p>
            <p className="muted">
              Phía server: CDN/nginx thêm header <code>Early-Data: 1</code> khi chuyển request 0-RTT vào backend; backend có thể trả{' '}
              <code>425 Too Early</code> để bắt client gửi lại sau khi handshake xong (RFC 8470). Early data cũng không có forward secrecy.
            </p>
          </>
        ),
        code: at('handshake.txt', '(early data, chỉ khi 0-RTT)'),
        log: [log.net('→ {early_data: GET /}'), log.warn('early data có thể bị replay')],
      },
      () => {
        send('cs', '{GET /} early data', 'ok');
        s.wire = enc(3, 'Early data');
        s.pkt = { key: 'ch', layers: ['IP', 'TCP', 'TLS 17 03 03', { text: 'GET / (mã hoá)', tone: 'dns' }], caption: 'HTTP nằm trong TLS' };
      },
    );
  }

  /* ---------- Server ---------- */
  r.step(
    {
      title: mode === 'full' ? 'Server chọn b, tính B và bí mật chung' : 'Server mở ticket, chấp nhận PSK',
      note: (
        <>
          {mode !== 'full' && (
            <p>
              Server giải mã ticket bằng khoá riêng của nó, lấy lại PSK. Ticket hợp lệ và chưa hết hạn, nên server{' '}
              <b>tin client này</b> như lần trước mà không cần gửi lại chứng chỉ.
              {mode === 'zero' && ' Nó giải mã luôn early data và thấy GET /.'}
            </p>
          )}
          <p>
            Server chọn cipher suite <code>TLS_AES_128_GCM_SHA256</code>, chọn số bí mật <b>b = {B_SECRET}</b>, tính{' '}
            <b>B = {G}^{B_SECRET} mod {P} = {B_PUB}</b>. Nó đã có A = {A_PUB} từ ClientHello nên tính được ngay bí mật chung:{' '}
            <b>
              A^b mod p = {A_PUB}^{B_SECRET} mod {P} = {SHARED2}
            </b>
            .
          </p>
          <p>Từ bí mật chung, server sinh khoá mã hoá handshake (HKDF). Mọi thứ phía sau ServerHello sẽ được mã hoá.</p>
        </>
      ),
      code: 'ecdhe:@server,@shared',
      log: log.app(`server: b=${B_SECRET}, B=${B_PUB}, secret=${SHARED2}`),
    },
    () => {
      s.k.b = true;
      s.k.B = true;
      s.k.ss = true;
      s.wire = null;
    },
  );

  const flight =
    mode === 'full' ? '{Certificate, CertVerify, Finished}' : mode === 'resume' ? '{EncExtensions, Finished}' : '{Finished} + {200 OK}';
  r.step(
    {
      title: 'ServerHello + phần đã mã hoá, gửi cùng một lượt',
      note: (
        <>
          <p>
            <b>ServerHello</b> (dạng rõ) mang <b>key_share: B = {B_PUB}</b> và cipher đã chọn. Ngay sau nó, trong cùng chuyến, server gửi
            các message <b>đã mã hoá</b>:{' '}
            {mode === 'full'
              ? 'EncryptedExtensions, Certificate (chuỗi chứng chỉ), CertificateVerify (chữ ký) và Finished.'
              : mode === 'resume'
                ? 'EncryptedExtensions và Finished. Không có Certificate: PSK đã chứng minh đây là server cũ.'
                : 'EncryptedExtensions, Finished, và cả response 200 OK cho early data.'}
          </p>
          <p>
            Client nhận được sau đúng <b>1 RTT</b> kể từ ClientHello. Ở TLS 1.2 phải mất 2 RTT mới tới được điểm này.
          </p>
        </>
      ),
      code: mode === 'full' ? range('handshake.txt', '[ServerHello]', 'HMAC của transcript') : at('handshake.txt', '[ServerHello]', 'HMAC của transcript'),
      log: log.net(`← ServerHello (B=${B_PUB}) + ${flight}`),
    },
    () => {
      send('sc', `ServerHello · B=${B_PUB}`, 'app');
      send('sc', flight, mode === 'zero' ? 'ok' : 'dns');
      s.rtts.push(mode === 'zero' ? { id: 'tls', text: 'TLS+HTTP', tone: 'ok' } : { id: 'tls', text: 'TLS', tone: 'dns' });
      s.wire = { title: 'ServerHello rõ, phần sau đã mã hoá', text: `ServerHello · key_share: ${B_PUB} | 17 03 03 ${noise(9, 18)} …`, secret: true };
      s.pkt = { key: 'sh', layers: ['IP', 'TCP', 'TLS ServerHello', { text: flight.length > 26 ? '{… mã hoá …}' : flight, tone: 'dns' }], caption: 'một phần rõ, phần sau mã hoá' };
    },
  );

  r.step(
    {
      title: `Client tính B^a mod p = ${SHARED}: trùng với server!`,
      note: (
        <>
          <p>
            Client tính <b>B^a mod p = {B_PUB}^{A_SECRET} mod {P} = {SHARED}</b>. Đúng bằng số server tính được, dù hai bên chưa từng gửi
            con số {SHARED} qua mạng. Lý do: (g^b)^a = (g^a)^b = g^(ab).
          </p>
          <p>
            Kẻ nghe lén thấy p, g, A = {A_PUB}, B = {B_PUB}. Muốn ra {SHARED} phải tìm a từ A (bài toán logarit rời rạc). Với số nhỏ thì
            đoán được; với X25519 thì không máy nào làm nổi. Vì a, b bị xoá sau phiên, kể cả khi sau này khoá riêng của chứng chỉ bị lộ,
            phiên cũ vẫn an toàn: đó là <b>forward secrecy</b>.
          </p>
          {mode !== 'full' && <p>Với resumption, bí mật chung được trộn thêm PSK trước khi đưa vào HKDF.</p>}
        </>
      ),
      code: 'ecdhe:@shared,@kdf',
      log: log.ok(`client secret=${SHARED} = server secret=${SHARED2}`),
    },
    () => {
      s.k.cs = true;
      s.k.hkdf = true;
      s.wire = null;
    },
  );

  /* ---------- Chứng chỉ ---------- */
  if (mode === 'full') {
    r.step(
      {
        title: 'Kiểm tra chứng chỉ lá: shop.vn',
        note: (
          <>
            <p>
              Client giải mã message Certificate. Chứng chỉ đầu tiên (chứng chỉ "lá") nói: "khoá công khai này thuộc về{' '}
              <b>shop.vn</b>", có hạn dùng, và được ký bởi <b>{bad ? 'CafeWifi Proxy CA' : 'Demo CA R1'}</b>.
            </p>
            <p>
              Client kiểm: tên miền nằm trong <b>SAN</b> (Subject Alternative Name) của chứng chỉ có khớp tên đang kết nối không (khớp),
              còn hạn không (còn). Trình duyệt hiện đại bỏ qua trường CN cũ, chỉ nhìn SAN. Nhưng ai cũng tự tạo được một chứng chỉ ghi
              "shop.vn". Điều quyết định là <b>ai đã ký</b> nó.
            </p>
          </>
        ),
        code: at('handshake.txt', '{Certificate}'),
        log: log.app('cert[0]: SAN=shop.vn, còn hạn, tên khớp'),
      },
      () => {
        s.certs[0].st = 'check';
        s.certs[0].why = 'tên khớp, còn hạn';
      },
    );
    if (!bad) {
      r.step(
        {
          title: 'Chữ ký của CA trung gian',
          note: (
            <p>
              Client lấy khoá công khai trong chứng chỉ thứ hai (Demo CA R1) để kiểm chữ ký trên chứng chỉ shop.vn. Chữ ký hợp lệ, nghĩa
              là chỉ ai giữ khoá riêng của Demo CA R1 mới tạo được chứng chỉ này. Rồi lặp lại: chứng chỉ Demo CA R1 do <b>Demo Root X1</b>{' '}
              ký.
            </p>
          ),
          code: at('handshake.txt', '{Certificate}'),
          log: log.app('cert[0] ký bởi cert[1]: hợp lệ'),
        },
        () => {
          s.certs[0].st = 'ok';
          s.certs[0].why = 'chữ ký R1 hợp lệ';
          s.certs[1].st = 'check';
          s.certs[1].why = 'ký bởi Root X1?';
        },
      );
      r.step(
        {
          title: 'Root CA nằm sẵn trong trust store',
          note: (
            <>
              <p>
                Server <b>không</b> gửi root. Client tìm "Demo Root X1" trong <b>trust store</b>: danh sách vài trăm root CA cài sẵn trong
                hệ điều hành hoặc trình duyệt. Có, và chữ ký trên R1 khớp với khoá của root. Chuỗi tin cậy khép kín:
              </p>
              <p>
                Root (tin sẵn) → ký R1 → ký shop.vn. Vậy khoá công khai trong chứng chỉ lá đúng là của shop.vn.
              </p>
            </>
          ),
          log: log.ok('chuỗi chứng chỉ hợp lệ tới root tin cậy'),
        },
        () => {
          s.certs[1].st = 'ok';
          s.certs[1].why = 'chữ ký root hợp lệ';
          s.certs[2].st = 'ok';
          s.certs[2].why = 'có trong trust store';
        },
      );
      r.step(
        {
          title: 'CertificateVerify và Finished',
          note: (
            <>
              <p>
                Chứng chỉ là công khai: kẻ xấu cũng tải được chứng chỉ của shop.vn. Vì vậy server phải gửi thêm <b>CertificateVerify</b>:
                một chữ ký, bằng <b>khoá riêng</b> của chứng chỉ, trên hash của toàn bộ message đã trao đổi. Chỉ shop.vn thật mới ký được.
              </p>
              <p>
                <b>Finished</b> là HMAC của toàn bộ transcript. Nếu ai đó sửa ClientHello giữa đường (ví dụ xoá cipher mạnh để ép dùng
                cipher yếu), hash hai bên sẽ khác và handshake thất bại.
              </p>
            </>
          ),
          code: range('handshake.txt', '{CertificateVerify}', 'HMAC của transcript'),
          log: log.ok('CertificateVerify + Finished hợp lệ'),
        },
        () => {
          s.pill = { text: 'server đã được xác thực', tone: 'ok' };
        },
      );
    } else {
      r.step(
        {
          title: 'Người ký không có trong trust store',
          note: (
            <>
              <p>
                Chứng chỉ shop.vn này được ký bởi <b>CafeWifi Proxy CA</b>, một CA tự ký. Client tìm trong trust store: <b>không có</b>.
                Đây là dấu hiệu của <b>tấn công xen giữa</b> (MITM): một proxy Wi-Fi chặn kết nối, tự tạo chứng chỉ mang tên shop.vn
                để giải mã lưu lượng của bạn.
              </p>
              <p>Kẻ tấn công làm được mọi bước toán học của ECDHE với bạn. Thứ duy nhất nó không giả được là chữ ký của một CA tin cậy.</p>
            </>
          ),
          code: 'client:@error',
          log: log.warn('verify failed: self-signed certificate in chain'),
        },
        () => {
          s.certs[0].st = 'fail';
          s.certs[0].why = 'người ký không tin cậy';
          s.certs[1].st = 'fail';
          s.certs[1].why = 'tự ký, không trong store';
          s.certs[2].st = 'fail';
          s.certs[2].why = 'không tìm thấy';
        },
      );
      r.step(
        {
          title: 'Client gửi alert và cắt kết nối',
          note: (
            <>
              <p>
                Client gửi alert <code>unknown_ca</code> (CA không có trong trust store) rồi đóng TCP. Không một byte HTTP nào được gửi
                đi: cookie, mật khẩu của bạn vẫn an toàn. Trình duyệt hiện trang cảnh báo đỏ; trong code, lời gọi kết nối TLS báo lỗi{' '}
                chứng chỉ (Node: <code>SELF_SIGNED_CERT_IN_CHAIN</code>, Go: <code>x509: … unknown authority</code>, Java: <code>SSLHandshakeException</code>).
              </p>
              <p className="muted">
                Chi tiết: thư viện TLS kiểm chứng chỉ trong lúc handshake rồi huỷ kết nối, lời gọi connect/handshake trả lỗi, nên dòng ghi request
                HTTP (<code>write</code>) không bao giờ chạy.
              </p>
              <p>
                Đừng bao giờ "sửa" lỗi này bằng <code>rejectUnauthorized: false</code>, <code>InsecureSkipVerify: true</code> hay <code>curl -k</code> trên production: làm vậy là
                tắt đúng phần bảo vệ chống MITM.
              </p>
            </>
          ),
          code: 'client:@error',
          log: [log.net('→ alert: unknown_ca'), log.warn('kết nối bị huỷ trước khi gửi HTTP')],
        },
        () => {
          send('cs', 'alert: unknown_ca', 'danger');
          send('cs', 'FIN', 'kernel');
          s.pill = { text: 'đã huỷ: chứng chỉ giả', tone: 'danger' };
          s.wire = null;
          s.pkt = { key: 'alert', layers: ['IP', 'TCP', { text: 'TLS alert', tone: 'danger' }], caption: 'không có HTTP nào được gửi' };
        },
      );
      r.step(
        {
          title: 'Tổng kết: TLS chặn MITM nhờ chuỗi chứng chỉ',
          note: (
            <p>
              Mã hoá thôi là chưa đủ: bạn có thể mã hoá rất tốt... với kẻ tấn công. Xác thực chứng chỉ mới đảm bảo đầu kia đúng là shop.vn.
              Thử tắt "chứng chỉ giả" trong Inputs để xem handshake thành công, hoặc chọn chế độ resumption / 0-RTT.
            </p>
          ),
          log: log.warn('handshake thất bại'),
        },
        () => {
          s.pkt = null;
        },
      );
      return r.frames;
    }
  } else {
    r.step(
      {
        title: 'Không cần kiểm lại chuỗi chứng chỉ',
        note: (
          <p>
            Client đã xác thực chứng chỉ shop.vn ở lần kết nối trước, lúc nhận ticket. Lần này server chứng minh danh tính bằng message{' '}
            <b>Finished</b> tính từ PSK: chỉ ai mở được ticket (có khoá ticket của shop.vn) mới tính ra đúng giá trị đó. Bỏ qua Certificate giúp tiết kiệm vài KB dữ liệu và các phép kiểm chữ ký tốn CPU. Finished
            vẫn được kiểm như thường.
          </p>
        ),
        code: 'client:@resume',
        log: log.ok('PSK hợp lệ, bỏ qua Certificate'),
      },
      () => {
        s.pill = { text: 'server đã được xác thực (PSK)', tone: 'ok' };
      },
    );
  }

  /* ---------- Client Finished + dữ liệu ---------- */
  if (mode === 'zero') {
    r.step(
      {
        title: 'Response đã về sau 1 RTT kể từ ClientHello',
        note: (
          <p>
            Trong chuyến trả lời ở trên, server đã kèm luôn <code>HTTP/1.1 200 OK</code> cho early data. Tính từ lúc TCP xong, client có
            response sau đúng <b>1 RTT</b>, bằng thời gian của HTTP thường không mã hoá. Client gửi nốt <code>EndOfEarlyData</code> và
            Finished để chốt handshake.
          </p>
        ),
        code: at('handshake.txt', 'C → S  {Finished}'),
        log: [log.ok('← 200 OK (trả lời early data)'), log.net('→ {EndOfEarlyData, Finished}')],
      },
      () => {
        send('cs', '{EndOfEarlyData, Finished}', 'dns');
        s.pill = { text: 'TLS 1.3: đã thiết lập', tone: 'ok' };
        s.wire = enc(21, 'Finished');
        s.pkt = { key: 'fin', layers: ['IP', 'TCP', 'TLS 17 03 03', { text: 'Finished', tone: 'dns' }], caption: 'mã hoá' };
      },
    );
  } else {
    r.step(
      {
        title: 'Client Finished, và GET / đi ngay sau đó',
        note: (
          <>
            <p>
              Client gửi <b>Finished</b> của mình. Không cần chờ server trả lời, nó gửi luôn request HTTP, mã hoá bằng khoá ứng dụng:{' '}
              <code>GET / HTTP/1.1</code>. Đó là lý do TLS 1.3 chỉ tốn <b>1 RTT</b>.
            </p>
            <p>
              Trên dây, mọi record đều có header <code>17 03 03</code> ("application data"), kể cả Finished. Kẻ nghe lén chỉ thấy độ dài
              và thời điểm, không thấy đường dẫn, header, cookie.
            </p>
          </>
        ),
        code: 'client:@write',
        log: [log.net('→ {Finished}'), log.net('→ {GET / HTTP/1.1} (mã hoá)')],
      },
      () => {
        send('cs', '{Finished}', 'dns');
        send('cs', '{GET / HTTP/1.1}', 'ok');
        s.pill = { text: 'TLS 1.3: đã thiết lập', tone: 'ok' };
        s.wire = enc(31, 'GET / HTTP/1.1');
        s.pkt = { key: 'app', layers: ['IP', 'TCP', 'TLS 17 03 03', { text: 'GET / (mã hoá)', tone: 'dns' }], caption: 'HTTP nằm trong TLS, TLS nằm trong TCP' };
      },
    );
    r.step(
      {
        title: 'Server giải mã, trả 200 OK (mã hoá)',
        note: (
          <p>
            Server dùng cùng khoá ứng dụng để giải mã, đưa chuỗi <code>GET / HTTP/1.1…</code> cho code HTTP như bình thường. Code server
            (Express, Nginx...) không hề biết có TLS: nó thấy đúng những dòng chữ như bài <a href="#/lesson/http-basics">HTTP cơ bản</a>.
            Response được mã hoá theo chiều ngược lại. Mỗi record còn có tag xác thực (AEAD): sửa một bit là bị phát hiện.
          </p>
        ),
        code: 'client:@data',
        log: log.ok('← {HTTP/1.1 200 OK} → giải mã → code'),
      },
      () => {
        send('sc', '{HTTP/1.1 200 OK}', 'ok');
        s.rtts.push({ id: 'http', text: 'HTTP', tone: 'app' });
        s.wire = enc(41, 'HTTP/1.1 200 OK');
        s.pkt = { key: 'app', layers: ['IP', 'TCP', 'TLS 17 03 03', { text: '200 OK (mã hoá)', tone: 'dns' }], caption: 'HTTP nằm trong TLS, TLS nằm trong TCP' };
      },
    );
  }

  r.step(
    {
      title: 'NewSessionTicket: vé cho lần sau',
      note: (
        <p>
          Sau handshake, server gửi (đã mã hoá) một hoặc vài <b>NewSessionTicket</b>. Client cất đi. Lần sau kết nối tới shop.vn, nó đưa
          ticket ra để <b>resumption</b>: bỏ qua chứng chỉ, và nếu muốn thì gửi dữ liệu ngay trong gói đầu (0-RTT).
        </p>
      ),
      code: 'client:@ticket',
      log: log.net('← {NewSessionTicket}'),
    },
    () => {
      send('sc', '{NewSessionTicket}', 'dns');
      s.wire = enc(51, 'NewSessionTicket');
    },
  );

  const total = s.rtts.length;
  r.step(
    {
      title: `Tổng kết: response đầu tiên sau ${total} RTT`,
      note: (
        <>
          <p>
            {mode === 'full' && <>Lần đầu: TCP 1 RTT + TLS 1 RTT + HTTP 1 RTT = <b>3 RTT</b>. TLS 1.2 cần 4 RTT.</>}
            {mode === 'resume' && <>Resumption: vẫn 3 RTT, nhưng bỏ được chứng chỉ và các phép kiểm chữ ký, nhẹ hơn cho cả hai bên.</>}
            {mode === 'zero' && <>0-RTT: TCP 1 RTT + (TLS + HTTP chung) 1 RTT = <b>2 RTT</b>, đổi lại rủi ro replay.</>} Với RTT 50 ms,
            đó là ≈ {total * 50} ms trước khi có byte đầu tiên của trang.
          </p>
          <p>
            HTTPS = HTTP bên trong TLS bên trong TCP. Vì bắt tay tốn kém, hãy giữ kết nối lâu (keep-alive, connection pool). HTTP/3 còn gộp
            luôn bắt tay TCP và TLS (bài <a href="#/lesson/http-versions">HTTP/1.1, 2, 3</a>). Thử đổi chế độ hoặc bật "chứng chỉ giả" trong
            Inputs.
          </p>
        </>
      ),
      log: log.ok(`${total} RTT tới response đầu tiên`),
    },
    () => {
      s.wire = null;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CX = 95;
const SX = 375;
const TOP = 130;
const ROW = 33;
const WIN = 9;

const CERT_ICON: Record<CertStatus, { t: string; c: string }> = {
  wait: { t: '…', c: 'var(--muted)' },
  check: { t: '?', c: 'var(--c-kernel)' },
  ok: { t: '✓', c: 'var(--c-ok)' },
  fail: { t: '✗', c: 'var(--c-danger)' },
  skip: { t: '–', c: 'var(--muted)' },
};

function KeyTable({ s, mode }: { s: S; mode: Mode }) {
  const k = s.k;
  const q = <span style={{ color: 'var(--muted)' }}>?</span>;
  const cell: CSSProperties = { padding: '2px 8px', borderTop: '1px solid color-mix(in srgb, var(--tone) 20%, transparent)', whiteSpace: 'nowrap' };
  const mono: CSSProperties ={ ...cell, fontFamily: 'var(--mono)', fontSize: 12 };
  return (
    <div className="minitable tone-dns" style={{ height: '100%', boxSizing: 'border-box' }}>
      <div className="minitable-title">
        Trao đổi khoá ECDHE (số nhỏ) · công khai: p = {P}, g = {G}
      </div>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Client</th>
            <th>Server</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style={cell}>bí mật</td>
            <td style={mono}>{k.a ? `a = ${A_SECRET}` : q}</td>
            <td style={mono}>{k.b ? `b = ${B_SECRET}` : q}</td>
          </tr>
          <tr>
            <td style={cell}>gửi đi</td>
            <td style={mono}>{k.A ? `A = ${G}^${A_SECRET} mod ${P} = ${A_PUB}` : q}</td>
            <td style={mono}>{k.B ? `B = ${G}^${B_SECRET} mod ${P} = ${B_PUB}` : q}</td>
          </tr>
          <tr style={{ background: k.cs && k.ss ? 'color-mix(in srgb, var(--c-ok) 22%, transparent)' : undefined }}>
            <td style={cell}>bí mật chung</td>
            <td style={mono}>{k.cs ? `${B_PUB}^${A_SECRET} mod ${P} = ${SHARED}` : q}</td>
            <td style={mono}>{k.ss ? `${A_PUB}^${B_SECRET} mod ${P} = ${SHARED2}` : q}</td>
          </tr>
          {mode !== 'full' && (
            <tr>
              <td style={cell}>PSK</td>
              <td style={mono}>{k.psk ? 'từ ticket cũ' : q}</td>
              <td style={mono}>{k.ss ? 'mở từ ticket' : q}</td>
            </tr>
          )}
        </tbody>
      </table>
      <div style={{ padding: '3px 8px', fontSize: 13.5, color: k.hkdf ? 'var(--text)' : 'var(--muted)' }}>
        {k.hkdf ? `HKDF(${SHARED}${mode !== 'full' ? ' + PSK' : ''}, transcript) → khoá handshake, khoá ứng dụng` : 'khoá mã hoá: chưa có'}
      </div>
    </div>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const mode = (String(inputs.mode ?? 'full') as Mode) || 'full';
  const vis = s.msgs.slice(-WIN);
  const last = s.msgs[s.msgs.length - 1]?.id;
  return (
    <Stage label="Bắt tay TLS 1.3">
      {/* Sơ đồ tuần tự */}
      <Box x={20} y={30} w={150} h={48} title="Client" sub="trình duyệt" tone="app" />
      <Box x={300} y={30} w={150} h={48} title="Server" sub="shop.vn:443" tone="kernel" />
      <line x1={CX} x2={CX} y1={80} y2={440} style={{ stroke: 'var(--line-2)', strokeDasharray: '4 5' }} />
      <line x1={SX} x2={SX} y1={80} y2={440} style={{ stroke: 'var(--line-2)', strokeDasharray: '4 5' }} />
      <Pill x={235} y={86} anchor="middle" text={s.pill.text} tone={s.pill.tone} solid={s.pill.tone === 'ok'} />
      {vis.map((m, i) => {
        const [a, b] = m.dir === 'cs' ? [CX + 4, SX - 4] : [SX - 4, CX + 4];
        return (
          <Mover key={m.id} x={0} y={TOP + i * ROW}>
            <Wire from={[a, 0]} to={[b, 16]} arrow="end" tone={m.tone} label={m.text} active={m.id === last} />
          </Mover>
        );
      })}

      {/* Bảng khoá */}
      <Html x={470} y={30} w={470} h={178}>
        <KeyTable s={s} mode={mode} />
      </Html>

      {/* Chuỗi chứng chỉ */}
      <Html x={470} y={214} w={470} h={110}>
        <div className="minitable tone-kernel" style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">
            Chuỗi chứng chỉ{mode !== 'full' ? ' (bỏ qua: đã xác thực ở lần trước)' : ''}
          </div>
          {s.certs.map((c, i) => {
            const ic = CERT_ICON[c.st];
            return (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '2px 8px', paddingLeft: 8 + i * 18, opacity: c.st === 'skip' ? 0.5 : 1 }}>
                <b style={{ color: ic.c, width: 14, textAlign: 'center' }}>{ic.t}</b>
                <span style={{ fontFamily: 'var(--mono)', fontSize: 12, whiteSpace: 'nowrap' }}>{c.name}</span>
                {c.by && <span style={{ color: 'var(--muted)', fontSize: 13, whiteSpace: 'nowrap' }}>ký bởi {c.by}</span>}
                <span style={{ marginLeft: 'auto', color: ic.c, fontSize: 13, whiteSpace: 'nowrap' }}>{c.why}</span>
              </div>
            );
          })}
        </div>
      </Html>

      {/* Trên dây */}
      <Html x={470} y={332} w={470} h={108}>
        <div className={`minitable tone-${s.wire?.secret ? 'ok' : s.wire ? 'danger' : 'muted'}`} style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">{s.wire ? s.wire.title : 'Trên dây: kẻ nghe lén thấy gì?'}</div>
          <div style={{ padding: '4px 8px', fontFamily: 'var(--mono)', fontSize: 12, lineHeight: 1.5, wordBreak: 'break-all' }}>
            {s.wire ? s.wire.text : <span style={{ color: 'var(--muted)' }}>(bước này không có gói TLS mới)</span>}
          </div>
        </div>
      </Html>

      {/* RTT + lớp */}
      <Label x={20} y={466} size={15} weight={600}>
        RTT đã dùng: {s.rtts.length} (≈ {s.rtts.length * 50} ms)
      </Label>
      <Slots x={20} y={478} items={s.rtts} slotW={92} slotH={30} capacity={4} />
      <Label x={20} y={530} size={12} tone="muted">
        ô trống cuối: RTT mà TLS 1.2 tốn thêm
      </Label>
      <Label x={700} y={466} size={15} weight={600} anchor="middle">
        Gói tin hiện tại (các lớp)
      </Label>
      {s.pkt ? (
        <Packet key={s.pkt.key} x={700} y={492} layers={s.pkt.layers} caption={s.pkt.caption} />
      ) : (
        <Label x={700} y={498} size={13} tone="muted" anchor="middle">
          (chưa có)
        </Label>
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần TLS?</h2>
      <p>
        Gói tin của bạn đi qua router Wi-Fi quán cà phê, nhà mạng, các nhà mạng trung chuyển... Bất kỳ ai trong số đó đều có thể đọc hoặc
        sửa HTTP thường. TLS cho ba đảm bảo: <b>bí mật</b> (mã hoá), <b>toàn vẹn</b> (mỗi record có tag xác thực, sửa là lộ) và{' '}
        <b>xác thực</b> (chứng chỉ chứng minh đầu kia đúng là tên miền bạn gõ).
      </p>

      <h2>HTTPS là gì, nói ngắn gọn</h2>
      <pre>
        <code>{`HTTP     GET / HTTP/1.1 ...         ← code của bạn vẫn thấy y như cũ
TLS      record 17 03 03 [mã hoá]    ← thư viện TLS (OpenSSL, BoringSSL...)
TCP      cổng 443                     ← kernel
IP`}</code>
      </pre>

      <h2>TLS 1.3 trong 1 RTT</h2>
      <ol>
        <li>
          <b>ClientHello</b>: cipher hỗ trợ, SNI, và <b>key share</b> (khoá công khai tạm thời) gửi luôn.
        </li>
        <li>
          <b>ServerHello</b> + key share của server. Hai bên tính được cùng một bí mật (ECDHE). Phần còn lại của handshake được mã hoá:
          Certificate, CertificateVerify, Finished.
        </li>
        <li>
          <b>Client Finished</b> + dữ liệu ứng dụng ngay lập tức.
        </li>
      </ol>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>TLS 1.2</th>
            <th>TLS 1.3</th>
            <th>TLS 1.3 resumption</th>
            <th>TLS 1.3 0-RTT</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>RTT cho TLS</td>
            <td>2</td>
            <td>1</td>
            <td>1</td>
            <td>0 (dữ liệu đi cùng ClientHello)</td>
          </tr>
          <tr>
            <td>Gửi chứng chỉ</td>
            <td>có</td>
            <td>có</td>
            <td>không</td>
            <td>không</td>
          </tr>
          <tr>
            <td>Forward secrecy</td>
            <td>tuỳ cipher</td>
            <td>luôn có</td>
            <td>có nếu PSK + ECDHE (psk_dhe_ke, phổ biến); PSK thuần thì không</td>
            <td>early data thì không</td>
          </tr>
          <tr>
            <td>Chống replay</td>
            <td>có</td>
            <td>có</td>
            <td>có</td>
            <td>early data: không</td>
          </tr>
        </tbody>
      </table>

      <h2>Chuỗi chứng chỉ</h2>
      <p>
        Server gửi chứng chỉ lá (shop.vn) và các CA trung gian. Client kiểm từng chữ ký đi lên tới một <b>root CA</b> có sẵn trong trust
        store của OS/trình duyệt. Ngoài chữ ký, client còn kiểm: tên miền khớp (SAN), còn hạn, chưa bị thu hồi. CertificateVerify chứng
        minh server giữ khoá riêng tương ứng.
      </p>
      <p>
        Thu hồi (revocation) là phần yếu nhất: CRL to và chậm, OCSP làm lộ trang bạn vào và thường "soft-fail" (không hỏi được thì vẫn
        cho qua). Vì vậy ngành đi theo hướng <b>chứng chỉ ngắn hạn</b> (Let's Encrypt 90 ngày, đang rút ngắn hơn nữa) và tự động gia hạn
        bằng ACME. Nếu khoá riêng bị lộ: thu hồi, cấp chứng chỉ mới với <b>khoá mới</b>.
      </p>

      <h2>Cái gì được mã hoá, từ lúc nào?</h2>
      <table>
        <thead>
          <tr>
            <th>Message</th>
            <th>TLS 1.2</th>
            <th>TLS 1.3</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>ClientHello (SNI, ALPN, key share)</td>
            <td>rõ</td>
            <td>rõ (ECH mới giấu được SNI)</td>
          </tr>
          <tr>
            <td>ServerHello</td>
            <td>rõ</td>
            <td>rõ</td>
          </tr>
          <tr>
            <td>Certificate của server</td>
            <td>
              <b>rõ</b>: ai nghe lén cũng thấy chứng chỉ
            </td>
            <td>mã hoá (khoá handshake)</td>
          </tr>
          <tr>
            <td>Finished</td>
            <td>mã hoá</td>
            <td>mã hoá (khoá handshake)</td>
          </tr>
          <tr>
            <td>Dữ liệu HTTP sau handshake</td>
            <td>mã hoá</td>
            <td>mã hoá (khoá ứng dụng)</td>
          </tr>
        </tbody>
      </table>

      <h2>Trong production: TLS đặt ở đâu?</h2>
      <ul>
        <li>
          <b>TLS termination ở load balancer/CDN</b> (phổ biến): LB giữ chứng chỉ, giải mã, nói HTTP thường hoặc TLS nội bộ với backend.
          Backend phải đọc <code>X-Forwarded-Proto</code> để biết request gốc là https.
        </li>
        <li>
          <b>TLS passthrough</b>: LB L4 chuyển nguyên byte, backend tự giải mã. Dùng khi cần mã hoá đầu-cuối hoặc mTLS tới tận app.
        </li>
        <li>
          <b>mTLS</b>: server cũng yêu cầu <i>client</i> gửi chứng chỉ (CertificateRequest). Hay dùng giữa các service nội bộ (service mesh
          như Istio, Linkerd tự cấp và xoay vòng chứng chỉ).
        </li>
        <li>
          <b>ALPN</b> trong ClientHello: client và server thoả thuận luôn giao thức bên trong (<code>h2</code> hay{' '}
          <code>http/1.1</code>) mà không tốn thêm RTT.
        </li>
      </ul>
      <pre>
        <code>{`# nginx: TLS hiện đại
server {
    listen 443 ssl;
    http2 on;                                    # nginx >= 1.25.1
    ssl_certificate     /etc/ssl/shop.vn/fullchain.pem;  # lá + trung gian
    ssl_certificate_key /etc/ssl/shop.vn/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;               # tắt TLS 1.0/1.1
    ssl_session_cache shared:SSL:10m;            # resumption
    ssl_early_data off;                          # chỉ bật nếu backend xử lý được replay
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;  # HSTS
}`}</code>
      </pre>
      <p>
        <b>HSTS</b> bảo trình duyệt "từ giờ chỉ dùng https với tên miền này", chặn tấn công hạ cấp xuống http (SSL stripping) ở lần truy
        cập sau.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          Server quên gửi chứng chỉ trung gian: trình duyệt đôi khi vẫn chạy (nó tự tải hoặc đã cache), nhưng <code>curl</code>, Node,
          Java báo <code>unable to get local issuer certificate</code>. Luôn cấu hình <i>fullchain</i>.
        </li>
        <li>
          Tắt kiểm tra chứng chỉ (<code>rejectUnauthorized: false</code>, <code>verify=False</code>, <code>curl -k</code>) cho "nhanh":
          mất toàn bộ khả năng chống MITM.
        </li>
        <li>Chứng chỉ hết hạn vì quên gia hạn: dùng ACME (certbot) tự động gia hạn và đặt cảnh báo trước 2 tuần.</li>
        <li>Bật 0-RTT cho cả POST: request có thể bị phát lại hai lần.</li>
        <li>Nghĩ HTTPS giấu được tên miền: SNI trong ClientHello vẫn gửi rõ (trừ khi dùng ECH).</li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Xem handshake, chứng chỉ, cipher được chọn
openssl s_client -connect example.com:443 -servername example.com -tls1_3

# Chỉ xem chuỗi chứng chỉ
openssl s_client -connect example.com:443 -showcerts </dev/null

# curl in từng bước TLS
curl -v https://example.com/ -o /dev/null

# Bắt gói: ClientHello thấy rõ SNI, phần sau toàn "Application Data"
sudo tcpdump -i any -nn -X 'tcp port 443' -c 20

# Còn bao nhiêu ngày thì chứng chỉ hết hạn? (đưa vào cảnh báo)
echo | openssl s_client -connect example.com:443 -servername example.com 2>/dev/null \\
  | openssl x509 -noout -enddate -ext subjectAltName

# Thử resumption: lưu session rồi dùng lại ("Reused, TLSv1.3")
openssl s_client -connect example.com:443 -sess_out /tmp/s.pem </dev/null
openssl s_client -connect example.com:443 -sess_in /tmp/s.pem </dev/null | grep -i reused`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>TLS 1.3 nhanh hơn 1.2 ở đâu?</b> Client gửi key share ngay trong ClientHello nên handshake còn 1 RTT (1.2 cần 2); bỏ các
          cipher và trao đổi khoá RSA không có forward secrecy.
        </li>
        <li>
          <b>Vì sao kẻ MITM không giả được server dù làm đủ ECDHE?</b> Nó không có khoá riêng khớp với một chứng chỉ do CA tin cậy cấp
          cho tên miền đó, nên không tạo được CertificateVerify hợp lệ.
        </li>
        <li>
          <b>0-RTT có rủi ro gì?</b> Early data có thể bị replay và không có forward secrecy; chỉ cho request idempotent, hoặc backend
          trả 425.
        </li>
        <li>
          <b>Forward secrecy là gì?</b> Lộ khoá riêng của chứng chỉ sau này không giải mã được các phiên đã ghi lại, vì khoá phiên đến từ
          ECDHE tạm thời đã bị xoá.
        </li>
      </ul>
      <p>
        Liên quan: <a href="#/lesson/http-basics">HTTP cơ bản</a> (keep-alive giúp tránh bắt tay lại),{' '}
        <a href="#/lesson/http-versions">HTTP/1.1 vs 2 vs 3</a> (QUIC gộp TCP + TLS thành 1 RTT).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'tls-handshake',
  section: 'net',
  order: 172,
  stage: 7,
  level: 'Junior',
  title: 'HTTPS & TLS 1.3 handshake',
  short: 'HTTPS & TLS',
  summary: 'HTTPS là HTTP chạy trên TLS. Xem trao đổi khoá, xác thực chứng chỉ và dữ liệu được mã hoá sau 1-RTT.',
  code: [
    { name: 'client', lang: 'go', source: '', variants: CLIENT, caption: 'Kết nối TLS từ code của bạn' },
    { name: 'handshake.txt', lang: 'text', source: TRACE, caption: 'Các message TLS 1.3 trên dây' },
    { name: 'ecdhe', lang: 'go', source: '', variants: ECDHE, caption: 'Phép toán trao đổi khoá, với số nhỏ' },
  ],
  inputs: [
    {
      key: 'mode',
      label: 'Kiểu bắt tay',
      type: 'select',
      options: [
        { value: 'full', label: 'Đầy đủ (lần đầu ghé)' },
        { value: 'resume', label: 'Resumption bằng ticket (PSK)' },
        { value: 'zero', label: '0-RTT (early data)' },
      ],
    },
    { key: 'badCert', label: 'Chứng chỉ giả (MITM)', type: 'toggle', hint: 'Chỉ áp dụng cho bắt tay đầy đủ' },
  ],
  defaults: { mode: 'full', badCert: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'kernel', label: 'TCP / chứng chỉ' },
    { tone: 'app', label: 'TLS dạng rõ (Hello)' },
    { tone: 'dns', label: 'TLS đã mã hoá / khoá' },
    { tone: 'ok', label: 'Dữ liệu HTTP đã mã hoá' },
    { tone: 'danger', label: 'Alert / lỗi' },
  ],
};

export default lesson;
