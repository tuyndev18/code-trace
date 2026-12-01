import type { ReactNode } from 'react';
import type { CodeFile, InputValues, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Stage, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface NodeV {
  id: string;
  x: number;
  title: string;
  sub: string;
  tone: Tone;
  lines: { t: string; tone?: Tone }[];
}
interface PktV {
  id: string;
  x: number;
  layers: PacketLayer[];
  caption?: string;
  lost?: boolean;
}
type CellKind = 'net' | 'iid' | 'zero' | 'gap' | 'hl' | 'muted';
interface Cell {
  t: string;
  k: CellKind;
}
interface HexV {
  title: string;
  cells: Cell[];
  sep: string;
  spans: { a: number; b: number; text: string; tone: Tone }[];
  result: string;
  resultTone: Tone;
  foot: string[];
}
interface TableV {
  title: string;
  head: string[];
  rows: string[][];
  hl: number[];
  tone: Tone;
}
interface Seg {
  from: number;
  to: number;
  text: string;
  tone: Tone;
  lost?: boolean;
}
interface TimelineV {
  lanes: { label: string; segs: Seg[] }[];
  tmax: number;
  now: number;
}
interface S {
  banner: string;
  nodes: NodeV[];
  active: string[];
  pkts: PktV[];
  hex: HexV | null;
  tl: TimelineV | null;
  table: TableV | null;
  table2: TableV | null;
}

/* Địa chỉ dùng trong bài (dải tài liệu 2001:db8::/32, MAC giả định) */
const MAC_A = '00:1a:2b:3c:4d:5e';
const LL_A = 'fe80::21a:2bff:fe3c:4d5e';
const GUA_A = '2001:db8:1:12:21a:2bff:fe3c:4d5e';
const TMP_A = '2001:db8:1:12:9c3e:71a0:5b2f:d814';
const SN_A = 'ff02::1:ff3c:4d5e';
const MAC_B = '00:1a:2b:77:88:99';
const GUA_B = '2001:db8:1:12::b';
const SN_B = 'ff02::1:ff00:b';
const MAC_R = '00:00:5e:00:53:01';
const SRV6 = '2001:db8:50::10';
const SRV4 = '203.0.113.10';

const XA = 30;
const XB = 340;
const XR = 650;
const CA = XA + 140;
const CB = XB + 140;
const CR = XR + 140;
const BUS_Y = 222;

const ADDR: CodeFile['variants'] = {
  go: {
    file: 'addr.go',
    source: `// addr.go: đọc, rút gọn, phân loại địa chỉ (net/netip)
a := netip.MustParseAddr("2001:0db8:0000:0012:0000:0000:0000:0a05") «parse»
fmt.Println(a.StringExpanded()) // 2001:0db8:0000:0012:0000:0000:0000:0a05 «exploded»
fmt.Println(a)                  // 2001:db8:0:12::a05   (chuẩn RFC 5952) «compressed»

p := netip.MustParsePrefix("2001:db8:0:12::/64") «net»
fmt.Println(128 - p.Bits())     // 64 bit host: 2^64 địa chỉ trong MỘT mạng LAN
fmt.Println(p.Contains(a))      // true: cùng prefix /64 «contains»

fmt.Println(netip.MustParseAddr("::1").IsLoopback())              // true «loopback»
fmt.Println(netip.MustParseAddr("fe80::1").IsLinkLocalUnicast()) // true «linklocal»
fmt.Println(netip.MustParseAddr("ff02::1").IsMulticast())        // true «multicast»
m := netip.MustParseAddr("::ffff:203.0.113.10") «mapped»
fmt.Println(m.Is4In6(), m.Unmap()) // true 203.0.113.10 (IPv4 đội lốt IPv6) «mapped»
`,
  },
  node: {
    file: 'addr.ts',
    source: `// addr.ts: đọc, rút gọn, phân loại địa chỉ (ipaddr.js)
import ipaddr from "ipaddr.js";

const a = ipaddr.IPv6.parse("2001:0db8:0000:0012:0000:0000:0000:0a05"); «parse»
console.log(a.toFixedLengthString()); // 2001:0db8:0000:0012:0000:0000:0000:0a05 «exploded»
console.log(a.toRFC5952String());     // 2001:db8:0:12::a05   (chuẩn RFC 5952) «compressed»

const net = ipaddr.IPv6.parseCIDR("2001:db8:0:12::/64"); «net»
console.log(2n ** BigInt(128 - net[1])); // 2^64 địa chỉ trong MỘT mạng LAN
console.log(a.match(net));               // true: cùng prefix /64 «contains»

console.log(ipaddr.parse("::1").range());     // "loopback" «loopback»
console.log(ipaddr.parse("fe80::1").range()); // "linkLocal" «linklocal»
console.log(ipaddr.parse("ff02::1").range()); // "multicast" «multicast»
const m = ipaddr.IPv6.parse("::ffff:203.0.113.10"); «mapped»
console.log(m.toIPv4Address().toString()); // 203.0.113.10 (IPv4 đội lốt IPv6) «mapped»
`,
  },
  java: {
    file: 'Addr.java',
    source: `// Addr.java: đọc, rút gọn, phân loại địa chỉ (thư viện IPAddress, com.github.seancfoley)
IPAddress a = new IPAddressString("2001:0db8:0000:0012:0000:0000:0000:0a05").getAddress(); «parse»
System.out.println(a.toFullString());       // 2001:0db8:0000:0012:0000:0000:0000:0a05 «exploded»
System.out.println(a.toCompressedString()); // 2001:db8:0:12::a05   (chuẩn RFC 5952) «compressed»

IPAddress net = new IPAddressString("2001:db8:0:12::/64").getAddress(); «net»
System.out.println(net.getCount());  // 18446744073709551616 = 2^64 địa chỉ trong MỘT mạng LAN
System.out.println(net.contains(a)); // true: cùng prefix /64 «contains»

System.out.println(InetAddress.getByName("::1").isLoopbackAddress());      // true «loopback»
System.out.println(InetAddress.getByName("fe80::1").isLinkLocalAddress()); // true «linklocal»
System.out.println(InetAddress.getByName("ff02::1").isMulticastAddress()); // true «multicast»
var m = new IPAddressString("::ffff:203.0.113.10").getAddress().toIPv6(); «mapped»
System.out.println(m.getEmbeddedIPv4Address()); // 203.0.113.10 (IPv4 đội lốt IPv6) «mapped»
`,
  },
  csharp: {
    file: 'Addr.cs',
    source: `// Addr.cs: đọc, rút gọn, phân loại địa chỉ (System.Net)
var a = IPAddress.Parse("2001:0db8:0000:0012:0000:0000:0000:0a05"); «parse»
var b = a.GetAddressBytes();
Console.WriteLine(string.Join(":", Enumerable.Range(0, 8).Select(i => $"{b[2 * i]:x2}{b[2 * i + 1]:x2}"))); // 2001:0db8:…:0a05 «exploded»
Console.WriteLine(a);               // 2001:db8:0:12::a05   (chuẩn RFC 5952) «compressed»

var net = IPNetwork.Parse("2001:db8:0:12::/64"); «net»
Console.WriteLine(BigInteger.Pow(2, 128 - net.PrefixLength)); // 2^64 địa chỉ trong MỘT mạng LAN
Console.WriteLine(net.Contains(a)); // True: cùng prefix /64 «contains»

Console.WriteLine(IPAddress.IsLoopback(IPAddress.Parse("::1"))); // True «loopback»
Console.WriteLine(IPAddress.Parse("fe80::1").IsIPv6LinkLocal);   // True «linklocal»
Console.WriteLine(IPAddress.Parse("ff02::1").IsIPv6Multicast);   // True «multicast»
var m = IPAddress.Parse("::ffff:203.0.113.10"); «mapped»
Console.WriteLine(m.IsIPv4MappedToIPv6 ? m.MapToIPv4() : m); // 203.0.113.10 (IPv4 đội lốt IPv6) «mapped»
`,
  },
  rust: {
    file: 'addr.rs',
    source: `// addr.rs: đọc, rút gọn, phân loại địa chỉ (std::net + ipnet)
let a: Ipv6Addr = "2001:0db8:0000:0012:0000:0000:0000:0a05".parse()?; «parse»
let full: Vec<String> = a.segments().iter().map(|s| format!("{s:04x}")).collect();
println!("{}", full.join(":")); // 2001:0db8:0000:0012:0000:0000:0000:0a05 «exploded»
println!("{a}");                // 2001:db8:0:12::a05   (chuẩn RFC 5952) «compressed»

let net: Ipv6Net = "2001:db8:0:12::/64".parse()?; «net»
println!("2^{}", 128 - net.prefix_len()); // 2^64 địa chỉ trong MỘT mạng LAN
println!("{}", net.contains(&a));         // true: cùng prefix /64 «contains»

println!("{}", "::1".parse::<Ipv6Addr>()?.is_loopback());               // true «loopback»
println!("{}", "fe80::1".parse::<Ipv6Addr>()?.is_unicast_link_local()); // true «linklocal»
println!("{}", "ff02::1".parse::<Ipv6Addr>()?.is_multicast());          // true «multicast»
let m: Ipv6Addr = "::ffff:203.0.113.10".parse()?; «mapped»
println!("{:?}", m.to_ipv4_mapped()); // Some(203.0.113.10) (IPv4 đội lốt IPv6) «mapped»
`,
  },
};

const KERNEL = `# Kernel IPv6 (giản lược): SLAAC + NDP
on link up:
  iid = eui64(mac)   # hoặc random_stable(prefix, secret)
  ll  = fe80::/64 + iid            ; tentative
  DAD: send NS(src=::, dst=solicited_node(ll), target=ll)
  không ai trả NA sau ~1 s → ll = preferred
  send RS(dst=ff02::2)             ; "router nào ở đây?"
on RA(prefix P/64, cờ A=1, nguồn = LL của router):
  gua  = P + iid  → DAD → preferred
  temp = P + random64()  → đổi mới định kỳ (privacy)
  route ::/0 via <LL của router>
send(dst):
  if dst thuộc prefix on-link: next_hop = dst
  else: next_hop = default router
  if neigh[next_hop] chưa có:
    send NS(dst=solicited_node(next_hop)); gói chờ
on NS(target = địa chỉ của mình):
  neigh[src] = src_lladdr; send NA(S=1, lladdr=my_mac)
on NA(target, lladdr):
  neigh[target] = lladdr (REACHABLE); gửi gói đang chờ
`;

const DUAL: CodeFile['variants'] = {
  go: {
    file: 'dualstack.go',
    source: `// dualstack.go: Go dùng Happy Eyeballs mặc định cho mạng "tcp"
d := net.Dialer{
	FallbackDelay: 250 * time.Millisecond, // ms chờ IPv6 rồi cho IPv4 chạy đua «delay»
}
conn, err := d.Dial("tcp", "api.shop.vn:443") // có cả AAAA và A; thử IPv6 trước «connect,host,he»
if err == nil {
	fmt.Println(conn.RemoteAddr()) // địa chỉ đã thắng cuộc đua «connected»
}

// server: MỘT socket nghe cả IPv6 lẫn IPv4
ln, _ := net.Listen("tcp", ":443") // bind [::]:443, IPV6_V6ONLY=0 «listen»
c, _ := ln.Accept()
fmt.Println(c.RemoteAddr()) // Go tự bỏ tiền tố ::ffff: → "198.51.100.7:51000"
`,
  },
  node: {
    file: 'dualstack.ts',
    source: `// dualstack.ts: Node ≥ 20 bật Happy Eyeballs mặc định
import net from "node:net";
const sock = net.connect({ «connect»
  host: "api.shop.vn",             // có cả bản ghi AAAA và A «host»
  port: 443,
  autoSelectFamily: true,          // thử IPv6 trước, IPv4 chạy đua «he»
  autoSelectFamilyAttemptTimeout: 250, // ms chờ rồi thử địa chỉ kế «delay»
});
sock.on("connect", () => console.log(sock.remoteFamily, sock.remoteAddress)); «connected»

// server: MỘT socket nghe cả IPv6 lẫn IPv4
net.createServer((c) => console.log(c.remoteAddress)) // "::ffff:198.51.100.7"
  .listen(443, "::");              // ipv6Only: false (mặc định) «listen»
`,
  },
  java: {
    file: 'DualStack.java',
    source: `// DualStack.java: JDK Socket thử lần lượt từng địa chỉ; OkHttp 5 có Happy Eyeballs
var client = new OkHttpClient.Builder()
    .fastFallback(true) // thử IPv6 trước, IPv4 chạy đua «he»
    .build();           // OkHttp chờ 250 ms rồi thử địa chỉ kế «delay»
var req = new Request.Builder().url("https://api.shop.vn/").build(); // có cả AAAA và A «connect,host»
try (var res = client.newCall(req).execute()) { // dùng kết nối thắng cuộc đua «connected»
  System.out.println(res.code());
}

// server: ServerSocket mặc định bind [::] (dual-stack) khi máy có IPv6
try (var server = new ServerSocket(443)) { «listen»
  var c = server.accept();
  System.out.println(c.getInetAddress()); // Java tự đổi ::ffff:x về Inet4Address: /198.51.100.7
}
`,
  },
  csharp: {
    file: 'DualStack.cs',
    source: `// DualStack.cs: .NET chưa chạy đua sẵn → tự làm Happy Eyeballs trong ConnectCallback
var handler = new SocketsHttpHandler { ConnectCallback = async (ctx, ct) => «he»
{
    var ips = await Dns.GetHostAddressesAsync(ctx.DnsEndPoint.Host, ct); // AAAA + A «host»
    var v6 = Connect(ips.First(i => i.AddressFamily == AddressFamily.InterNetworkV6), ct); // thử IPv6 trước
    if (await Task.WhenAny(v6, Task.Delay(250, ct)) == v6 && v6.IsCompletedSuccessfully) // ms chờ «delay»
        return new NetworkStream(v6.Result, ownsSocket: true);
    var v4 = Connect(ips.First(i => i.AddressFamily == AddressFamily.InterNetwork), ct); // IPv4 chạy đua
    var won = await Task.WhenAny(v6, v4);
    if (!won.IsCompletedSuccessfully) won = won == v6 ? v4 : v6;
    return new NetworkStream(await won, ownsSocket: true); // ai bắt tay xong trước thì thắng «connected»
} }; // Connect(ip): new Socket(ip.AddressFamily…) + ConnectAsync(ip, 443)
await new HttpClient(handler).GetAsync("https://api.shop.vn/"); «connect»

// server: MỘT socket nghe cả IPv6 lẫn IPv4
var listener = new TcpListener(IPAddress.IPv6Any, 443);
listener.Server.DualMode = true; // IPV6_V6ONLY = 0 «listen»
listener.Start();
var c = await listener.AcceptSocketAsync();
Console.WriteLine(c.RemoteEndPoint); // [::ffff:198.51.100.7]:51000
`,
  },
  rust: {
    file: 'dualstack.rs',
    source: `// dualstack.rs: HttpConnector của hyper-util có Happy Eyeballs (reqwest dùng nó)
let mut http = HttpConnector::new(); // thử IPv6 trước, IPv4 chạy đua «he»
http.set_happy_eyeballs_timeout(Some(Duration::from_millis(250))); // ms chờ rồi thử địa chỉ kế «delay»
http.enforce_http(false);
let https = HttpsConnectorBuilder::new().with_webpki_roots().https_only().enable_http1().wrap_connector(http);
let client = Client::builder(TokioExecutor::new()).build::<_, Empty<Bytes>>(https);
let res = client.get("https://api.shop.vn/".parse()?).await?; // có cả AAAA và A «connect,host»
println!("{:?}", res.extensions().get::<HttpInfo>().map(|i| i.remote_addr())); // địa chỉ đã thắng «connected»

// server: MỘT socket nghe cả IPv6 lẫn IPv4
let listener = TcpListener::bind("[::]:443").await?; // Linux mặc định IPV6_V6ONLY=0 «listen»
let (_conn, addr) = listener.accept().await?;
println!("{addr}"); // [::ffff:198.51.100.7]:51000
`,
  },
};

const SRC: Record<string, string> = { 'kernel_ipv6.txt': KERNEL };
function at(file: string, ...needles: string[]): string {
  const lines = SRC[file].split('\n');
  const nums = needles.map((n) => {
    const i = lines.findIndex((l) => l.includes(n));
    if (i < 0) throw new Error(`không thấy "${n}" trong ${file}`);
    return i + 1;
  });
  return `${file}:${nums.join(',')}`;
}

/* ---------------- Tiện ích dựng state ---------------- */

const cells = (ts: string[], kinds: CellKind[] | ((i: number) => CellKind)): Cell[] =>
  ts.map((t, i) => ({ t, k: typeof kinds === 'function' ? kinds(i) : kinds[i] }));
const half = (i: number): CellKind => (i < 4 ? 'net' : 'iid');
const hex = (h: Partial<HexV> & { title: string; cells: Cell[]; result: string }): HexV => ({
  sep: ':',
  spans: [],
  resultTone: 'net',
  foot: [],
  ...h,
});
const P64 = (text1 = 'prefix /64 · phần mạng', text2 = 'interface ID · phần máy') => [
  { a: 0, b: 3, text: text1, tone: 'net' as Tone },
  { a: 4, b: 7, text: text2, tone: 'app' as Tone },
];

interface Ctx {
  r: ReturnType<typeof recorder<S>>;
  st: (o: { title: string; note: ReactNode; code?: string; log?: LogEntry | LogEntry[] }, m?: (s: S) => void) => void;
}

const nodeA = (lines: NodeV['lines'], sub = 'laptop · eth0'): NodeV => ({ id: 'A', x: XA, title: 'Máy A', sub, tone: 'app', lines });
const nodeB = (lines: NodeV['lines']): NodeV => ({ id: 'B', x: XB, title: 'Máy B (server)', sub: 'cùng LAN', tone: 'kernel', lines });
const nodeR = (lines: NodeV['lines']): NodeV => ({ id: 'R', x: XR, title: 'Router', sub: 'cổng ra Internet', tone: 'net', lines });

/* ---------------- Kịch bản 1: đọc & rút gọn ---------------- */

function scenarioAddress({ st }: Ctx) {
  const FULL = ['2001', '0db8', '0000', '0012', '0000', '0000', '0000', '0a05'];
  const SHORT = ['2001', 'db8', '0', '12', '0', '0', '0', 'a05'];
  const cmp: TableV = {
    title: 'IPv4 và IPv6',
    head: ['', 'IPv4', 'IPv6'],
    rows: [
      ['Độ dài', '32 bit', '128 bit'],
      ['Số địa chỉ', '≈ 4,3 × 10^9', '≈ 3,4 × 10^38'],
      ['Cách viết', '4 số thập phân', '8 nhóm hex'],
      ['Header', '20–60 B, checksum', '40 B cố định'],
      ['Thiếu địa chỉ', 'NAT', 'không cần NAT'],
    ],
    hl: [],
    tone: 'muted',
  };
  const special: TableV = {
    title: 'Địa chỉ đặc biệt',
    head: ['Dải', 'Ý nghĩa'],
    rows: [
      ['::1/128', 'loopback (như 127.0.0.1)'],
      ['::/128', 'chưa có địa chỉ (0.0.0.0)'],
      ['fe80::/10', 'link-local, chỉ trong 1 LAN'],
      ['ff00::/8', 'multicast (không còn broadcast)'],
      ['2000::/3', 'global unicast: định tuyến được'],
      ['fc00::/7', 'ULA: nội bộ (như 10.0.0.0/8)'],
      ['::ffff:0:0/96', 'IPv4 đội lốt IPv6'],
    ],
    hl: [],
    tone: 'net',
  };
  const rules: TableV = { title: 'Quy tắc rút gọn', head: ['#', 'Quy tắc', 'Ví dụ'], rows: [], hl: [], tone: 'dns' };
  const addRule = (s: S, row: string[]) => {
    s.table2 = { ...rules, rows: [...(s.table2?.rows ?? []), row], hl: [(s.table2?.rows.length ?? 0)] };
  };

  st(
    {
      title: 'IPv4 hết địa chỉ',
      note: (
        <>
          <p>
            Địa chỉ IPv4 dài <b>32 bit</b>: tối đa 2^32 ≈ <b>4,3 tỷ</b> địa chỉ, ít hơn số điện thoại, laptop, camera đang nối mạng. Kho địa chỉ trung tâm
            (IANA) cấp hết khối cuối năm 2011. Cả thế giới sống tiếp nhờ <b>NAT</b>: cả nhà, cả công ty, thậm chí cả một nhà mạng dùng chung một IP công
            khai (bài <a href="#/lesson/nat">NAT</a>).
          </p>
          <p>
            IPv6 giải quyết tận gốc: địa chỉ dài <b>128 bit</b>, tức 2^128 ≈ 3,4 × 10^38. Đủ để mỗi mạng LAN có 2^64 địa chỉ mà vẫn dư.
          </p>
        </>
      ),
      log: log.net('IPv4: 32 bit · IPv6: 128 bit'),
    },
    (s) => {
      s.banner = 'Đọc và rút gọn địa chỉ IPv6';
      s.hex = hex({
        title: 'IPv4: 32 bit = 4 byte, viết thập phân',
        cells: cells(['203', '0', '113', '10'], () => 'net'),
        sep: '.',
        result: '203.0.113.10',
        foot: ['Mỗi ô là 1 byte (0–255). 2^32 ≈ 4,3 tỷ địa chỉ cho cả hành tinh.'],
      });
      s.table = cmp;
      s.table2 = { ...rules };
    },
  );
  st(
    {
      title: '128 bit = 8 nhóm × 16 bit',
      note: (
        <>
          <p>
            IPv6 viết bằng <b>hệ 16</b> (hex). Một chữ số hex là 4 bit, nên 4 chữ số là 16 bit, gọi là một <b>nhóm</b> (hextet). 8 nhóm × 16 bit = 128 bit,
            ngăn cách bằng dấu <code>:</code>.
          </p>
          <p>
            Viết đầy đủ như trên hình rất dài (39 ký tự), nên có hai quy tắc rút gọn. Hiểu chúng để đọc log, so sánh địa chỉ và không cấu hình nhầm firewall.
          </p>
        </>
      ),
      code: 'addr:@parse',
      log: log.app('2001:0db8:0000:0012:0000:0000:0000:0a05'),
    },
    (s) => {
      s.hex = hex({
        title: 'IPv6: 8 nhóm, mỗi nhóm 4 chữ số hex = 16 bit',
        cells: cells(FULL, (i) => (FULL[i] === '0000' ? 'zero' : 'net')),
        result: FULL.join(':'),
        foot: ['1 chữ số hex = 4 bit · 4 chữ số = 16 bit · 8 nhóm = 128 bit'],
      });
      s.table = { ...cmp, hl: [0, 2] };
    },
  );
  st(
    {
      title: 'Nửa đầu là mạng, nửa sau là máy',
      note: (
        <>
          <p>
            Gần như mọi mạng LAN IPv6 đều là <b>/64</b>: 64 bit đầu là <b>prefix</b> (mạng nào), 64 bit sau là <b>interface ID</b> (máy nào trong mạng
            đó). Khác IPv4, ở đây không ai chia /26, /27 để tiết kiệm: 2^64 địa chỉ cho một LAN là chuyện bình thường.
          </p>
          <p className="muted">Vì sao cứ phải /64? Cơ chế tự cấu hình SLAAC cần đúng 64 bit để máy tự sinh interface ID. Kịch bản SLAAC sẽ cho thấy.</p>
        </>
      ),
      code: 'addr:@net,@contains',
    },
    (s) => {
      s.hex = { ...s.hex!, title: 'Chia đôi: 64 bit mạng + 64 bit máy', cells: cells(FULL, half), spans: P64() };
      s.table = { ...cmp, hl: [] };
    },
  );
  st(
    {
      title: 'Quy tắc 1: bỏ số 0 đứng đầu mỗi nhóm',
      note: (
        <p>
          Giống viết <code>007</code> thành <code>7</code>: trong mỗi nhóm được bỏ các số 0 <b>ở đầu</b>. <code>0db8</code> → <code>db8</code>,{' '}
          <code>0000</code> → <code>0</code>, <code>0a05</code> → <code>a05</code>. Không được bỏ số 0 ở cuối: <code>a050</code> vẫn là{' '}
          <code>a050</code>, vì bỏ đi sẽ thành số khác.
        </p>
      ),
      code: 'addr:@compressed',
      log: log.app('→ 2001:db8:0:12:0:0:0:a05'),
    },
    (s) => {
      s.hex = {
        ...s.hex!,
        title: 'Bỏ số 0 đầu nhóm',
        cells: cells(SHORT, (i) => (SHORT[i] !== FULL[i] ? 'hl' : half(i))),
        result: SHORT.join(':'),
        foot: ['0db8 → db8 · 0000 → 0 · 0a05 → a05 (số 0 ở cuối thì giữ)'],
      };
      addRule(s, ['1', 'bỏ 0 đầu nhóm', '0db8 → db8']);
    },
  );
  st(
    {
      title: 'Quy tắc 2: chuỗi nhóm 0 dài nhất thành ::',
      note: (
        <>
          <p>
            Một dãy <b>liên tiếp</b> các nhóm toàn 0 được thay bằng hai dấu <code>::</code>. Ở đây có hai chỗ có số 0: nhóm thứ 3 (một mình) và nhóm 5–7
            (ba nhóm). Ta nén dãy <b>dài nhất</b>: <code>2001:db8:0:12::a05</code>.
          </p>
          <p>Từ 39 ký tự còn 18 ký tự, mà vẫn đọc ra đúng 128 bit như cũ.</p>
        </>
      ),
      code: 'addr:@compressed',
      log: log.ok('→ 2001:db8:0:12::a05'),
    },
    (s) => {
      s.hex = {
        ...s.hex!,
        title: 'Dãy 0 dài nhất (nhóm 5–7) → ::',
        cells: cells(SHORT, (i) => (i >= 4 && i <= 6 ? 'gap' : half(i))),
        result: '2001:db8:0:12::a05',
        resultTone: 'ok',
        foot: ['Nhóm 3 cũng là 0 nhưng chỉ 1 nhóm: giữ nguyên "0".'],
      };
      addRule(s, ['2', 'dãy 0 dài nhất → ::', ':0:0:0: → ::']);
    },
  );
  st(
    {
      title: 'Chỉ được dùng :: một lần',
      note: (
        <>
          <p>
            Lấy địa chỉ <code>2001:db8:0:0:1:0:0:1</code> có hai dãy 0 dài bằng nhau. Nếu nén cả hai thành <code>2001:db8::1::1</code>, người đọc
            không biết mỗi <code>::</code> là mấy nhóm: 1+3? 2+2? 3+1? Đều ra đủ 8 nhóm. Địa chỉ <b>mơ hồ</b>, nên bị cấm.
          </p>
          <p>
            Đúng là <code>2001:db8::1:0:0:1</code>: nén một dãy, dãy còn lại viết <code>0:0</code>.
          </p>
        </>
      ),
      log: log.warn('2001:db8::1::1 → không hợp lệ'),
    },
    (s) => {
      const t = ['2001', 'db8', '0', '0', '1', '0', '0', '1'];
      s.hex = hex({
        title: 'Hai dãy 0 dài bằng nhau: chỉ nén một',
        cells: cells(t, (i) => (i === 2 || i === 3 ? 'gap' : i === 5 || i === 6 ? 'zero' : half(i))),
        spans: P64(),
        result: '2001:db8::1:0:0:1',
        resultTone: 'ok',
        foot: ['Sai: 2001:db8::1::1 (không biết mỗi :: là mấy nhóm)'],
      });
      addRule(s, ['3', 'chỉ một ::', '::1::1 là sai']);
    },
  );
  st(
    {
      title: 'Cách viết chuẩn (RFC 5952)',
      note: (
        <>
          <p>
            Cùng một địa chỉ có thể viết nhiều kiểu, nên RFC 5952 chọn một cách <b>chuẩn</b>: chữ thường; nén dãy 0 dài nhất; nếu bằng nhau thì nén dãy{' '}
            <b>đầu tiên</b>; không dùng <code>::</code> cho chỉ <b>một</b> nhóm 0.
          </p>
          <p>
            Ví dụ <code>2001:db8:0:1:1:1:1:1</code> giữ nguyên, không viết <code>2001:db8::1:1:1:1:1</code>. Thư viện chuẩn như <code>netip</code> của
            Go, <code>IPAddress</code> của .NET, <code>Ipv6Addr</code> của Rust đều in ra dạng chuẩn này.
          </p>
        </>
      ),
      code: 'addr:@compressed',
    },
    (s) => {
      const t = ['2001', 'db8', '0', '1', '1', '1', '1', '1'];
      s.hex = hex({
        title: 'Chỉ một nhóm 0: không dùng ::',
        cells: cells(t, (i) => (i === 2 ? 'zero' : half(i))),
        spans: P64(),
        result: '2001:db8:0:1:1:1:1:1',
        resultTone: 'ok',
        foot: ['Chữ thường · nén dãy dài nhất · bằng nhau thì nén dãy đầu'],
      });
      addRule(s, ['4', 'chữ thường, 1 nhóm 0 giữ', 'ABCD → abcd']);
    },
  );
  st(
    {
      title: 'Đọc ngược: :: là bao nhiêu nhóm?',
      note: (
        <p>
          Để mở rộng <code>2001:db8::a05</code>: đếm các nhóm đang có (3 nhóm), thiếu 8 − 3 = <b>5 nhóm 0</b>, chèn đúng vào chỗ <code>::</code>, rồi
          thêm số 0 đầu cho đủ 4 chữ số. Đây là việc phải làm (bằng thư viện, đừng bằng regex tự viết) trước khi so sánh hai chuỗi địa chỉ.
        </p>
      ),
      code: 'addr:@exploded',
      log: log.app('2001:db8::a05 → 2001:0db8:0000:0000:0000:0000:0000:0a05'),
    },
    (s) => {
      const t = ['2001', '0db8', '0000', '0000', '0000', '0000', '0000', '0a05'];
      s.hex = hex({
        title: '2001:db8::a05 → thiếu 5 nhóm → chèn 5 nhóm 0',
        cells: cells(t, (i) => (i >= 2 && i <= 6 ? 'hl' : half(i))),
        spans: P64(),
        result: t.join(':'),
        foot: ['8 nhóm − 3 nhóm đang có = 5 nhóm 0 nằm ở chỗ ::'],
      });
      s.table2 = { ...s.table2!, hl: [] };
    },
  );
  st(
    {
      title: '::1 là localhost, :: là "chưa có địa chỉ"',
      note: (
        <>
          <p>
            Nén tối đa thì ra các địa chỉ rất ngắn. <code>::1</code> = 127 bit 0 và một bit 1: <b>loopback</b>, tương đương <code>127.0.0.1</code>.{' '}
            <code>::</code> = toàn 0: "chưa có địa chỉ" (dùng làm nguồn khi máy chưa được cấp gì) và khi <code>listen("::")</code> nghĩa là "mọi địa
            chỉ", như <code>0.0.0.0</code>.
          </p>
          <p className="muted">
            Bẫy thật: từ Node 17, <code>localhost</code> có thể phân giải thành <code>::1</code> trước. Server chỉ nghe <code>127.0.0.1</code> thì
            client nhận <code>ECONNREFUSED ::1:3000</code>.
          </p>
        </>
      ),
      code: 'addr:@loopback',
    },
    (s) => {
      const t = ['0', '0', '0', '0', '0', '0', '0', '1'];
      s.hex = hex({
        title: 'Loopback: 127 bit 0 rồi 1 bit 1',
        cells: cells(t, (i) => (i < 7 ? 'gap' : 'hl')),
        result: '::1',
        resultTone: 'ok',
        foot: [':: (toàn 0) = chưa có địa chỉ, hoặc "mọi địa chỉ" khi listen'],
      });
      s.table = { ...special, hl: [0, 1] };
    },
  );
  st(
    {
      title: 'Link-local fe80::: luôn có, không ra khỏi LAN',
      note: (
        <>
          <p>
            Mỗi interface bật IPv6 đều tự có một địa chỉ <code>fe80::/64</code> + interface ID, kể cả khi không có router. Router{' '}
            <b>không bao giờ chuyển tiếp</b> gói link-local ra mạng khác. NDP, router advertisement, default gateway đều dùng loại địa chỉ này.
          </p>
          <p>
            Vì máy có nhiều card mạng, mỗi card đều có <code>fe80::…</code>, nên khi dùng phải chỉ rõ card: <code>ping fe80::1%eth0</code> (phần{' '}
            <code>%eth0</code> gọi là zone id).
          </p>
        </>
      ),
      code: 'addr:@linklocal',
    },
    (s) => {
      const t = ['fe80', '0', '0', '0', '21a', '2bff', 'fe3c', '4d5e'];
      s.hex = hex({
        title: 'Link-local = fe80::/64 + interface ID',
        cells: cells(t, (i) => (i === 0 ? 'hl' : i < 4 ? 'gap' : 'iid')),
        spans: P64('fe80::/64 cố định', 'interface ID của card'),
        result: 'fe80::21a:2bff:fe3c:4d5e%eth0',
        foot: ['%eth0 = zone id: chỉ rõ card mạng nào'],
      });
      s.table = { ...special, hl: [2] };
    },
  );
  st(
    {
      title: 'Multicast thay cho broadcast',
      note: (
        <>
          <p>
            IPv6 <b>bỏ hẳn broadcast</b>. Thay vào đó là multicast <code>ff00::/8</code>: gửi tới một <b>nhóm</b>, chỉ máy đã đăng ký nhóm mới nhận.{' '}
            <code>ff02::1</code> = mọi node trong LAN, <code>ff02::2</code> = mọi router trong LAN, <code>ff02::1:ffXX:XXXX</code> = nhóm
            "solicited-node" mà NDP dùng thay ARP.
          </p>
          <p className="muted">Chữ số thứ 4 (2 trong ff02) là phạm vi: 1 = trong máy, 2 = trong LAN, 5 = trong site, e = toàn cầu.</p>
        </>
      ),
      code: 'addr:@multicast',
    },
    (s) => {
      const t = ['ff02', '0', '0', '0', '0', '0', '0', '2'];
      s.hex = hex({
        title: 'ff02::2 = mọi router trong LAN',
        cells: cells(t, (i) => (i === 0 || i === 7 ? 'hl' : 'gap')),
        result: 'ff02::2',
        resultTone: 'dns',
        foot: ['ff02::1 mọi node · ff02::2 mọi router · ff02::1:ffXX:XXXX cho NDP'],
      });
      s.table = { ...special, hl: [3] };
    },
  );
  st(
    {
      title: 'Global unicast và ULA',
      note: (
        <>
          <p>
            Địa chỉ "thật" ra Internet thuộc <code>2000::/3</code> (bắt đầu bằng 2 hoặc 3). Mỗi máy có địa chỉ global riêng, định tuyến được từ bất kỳ đâu:{' '}
            <b>không cần NAT</b>. Ví dụ trong bài dùng <code>2001:db8::/32</code>, dải dành riêng cho tài liệu.
          </p>
          <p>
            <code>fc00::/7</code> (thực tế là <code>fd00::/8</code>) là ULA, giống <code>10.0.0.0/8</code> trong IPv4: chỉ dùng nội bộ, không ra Internet.
            Docker, Kubernetes dual-stack hay dùng dải này.
          </p>
        </>
      ),
    },
    (s) => {
      s.hex = hex({
        title: 'Global unicast: 2000::/3, định tuyến toàn cầu',
        cells: cells(['2001', 'db8', '1', '12', '21a', '2bff', 'fe3c', '4d5e'], (i) => (i === 0 ? 'hl' : half(i))),
        spans: P64('prefix ISP cấp', 'máy tự chọn'),
        result: GUA_A,
        foot: ['fd00::/8 (ULA) = địa chỉ nội bộ, giống 10.0.0.0/8'],
      });
      s.table = { ...special, hl: [4, 5] };
    },
  );
  st(
    {
      title: 'Ai cấp prefix? /48 → /64',
      note: (
        <>
          <p>
            Nhà mạng thường cấp cho một công ty prefix <b>/48</b> (hoặc /56 cho hộ gia đình). 16 bit giữa /48 và /64 là <b>subnet ID</b>: công ty tự chia
            được 2^16 = 65.536 mạng LAN /64. Ở đây subnet <code>12</code> có thể là "tầng 1, phòng kế toán".
          </p>
          <p className="muted">Thiết kế mạng IPv6 vì thế đơn giản hơn: không phải tính toán từng mảnh nhỏ như IPv4, mỗi VLAN một /64.</p>
        </>
      ),
    },
    (s) => {
      s.hex = hex({
        title: 'Prefix /48 của công ty + 16 bit subnet + 64 bit máy',
        cells: cells(['2001', 'db8', '1', '12', '21a', '2bff', 'fe3c', '4d5e'], (i) => (i < 3 ? 'net' : i === 3 ? 'hl' : 'iid')),
        spans: [
          { a: 0, b: 2, text: '/48 ISP cấp', tone: 'net' },
          { a: 3, b: 3, text: 'subnet', tone: 'dns' },
          { a: 4, b: 7, text: 'interface ID', tone: 'app' },
        ],
        result: '2001:db8:1::/48 → 65.536 mạng /64',
        foot: ['Mỗi VLAN một /64, không cần tính /26 /27 như IPv4'],
      });
      s.table = { ...special, hl: [] };
    },
  );
  st(
    {
      title: 'Viết IPv6 trong URL: phải có [ ]',
      note: (
        <>
          <p>
            Dấu <code>:</code> trong IPv6 đụng với dấu <code>:</code> trước số cổng, nên trong URL địa chỉ phải nằm trong ngoặc vuông:{' '}
            <code>http://[2001:db8:0:12::a05]:8080/</code>. Tương tự trong <code>curl</code>, trong chuỗi kết nối DB, trong header{' '}
            <code>Host</code>.
          </p>
          <p>
            Lưu vào DB: dùng kiểu <code>inet</code> của Postgres (so sánh, lọc theo prefix được), hoặc ít nhất chuỗi đã chuẩn hoá, cột đủ dài (45 ký tự cho
            dạng dài nhất có IPv4 nhúng).
          </p>
        </>
      ),
    },
    (s) => {
      s.hex = hex({
        title: 'Trong URL, log, chuỗi kết nối',
        cells: cells(SHORT, (i) => (i >= 4 && i <= 6 ? 'gap' : half(i))),
        spans: P64(),
        result: 'http://[2001:db8:0:12::a05]:8080/',
        resultTone: 'app',
        foot: ['Không có [ ] thì không biết đâu là địa chỉ, đâu là cổng'],
      });
    },
  );
  st(
    {
      title: '::ffff:203.0.113.10 trong log là gì?',
      note: (
        <>
          <p>
            Server dual-stack thường mở <b>một</b> socket IPv6 nghe <code>::</code>; kernel nhận luôn kết nối IPv4 và trình bày địa chỉ IPv4 dưới dạng{' '}
            <b>IPv4-mapped</b>: 80 bit 0, 16 bit 1, rồi 32 bit IPv4. Log của Node hay .NET vì thế ghi <code>::ffff:203.0.113.10</code>.
          </p>
          <p className="muted">Khi lọc log, rate limit hay so khớp IP whitelist, hãy chuẩn hoá về IPv4 trước (Go: <code>Unmap()</code>, .NET: <code>MapToIPv4()</code>, Rust: <code>to_ipv4_mapped()</code>).</p>
        </>
      ),
      code: 'addr:@mapped',
      log: log.app('::ffff:203.0.113.10 → 203.0.113.10'),
    },
    (s) => {
      s.hex = hex({
        title: 'IPv4-mapped: 80 bit 0 + ffff + 32 bit IPv4',
        cells: cells(['0', '0', '0', '0', '0', 'ffff', 'cb00', '710a'], (i) => (i < 5 ? 'gap' : i === 5 ? 'hl' : 'net')),
        result: '::ffff:203.0.113.10',
        resultTone: 'dns',
        foot: ['cb00:710a = 203.0.113.10 viết hex (cb=203, 71=113, 0a=10)'],
      });
      s.table = { ...special, hl: [6] };
    },
  );
  st(
    {
      title: 'Tổng kết: đọc IPv6 không còn đáng sợ',
      note: (
        <>
          <p>
            128 bit, 8 nhóm hex. Bỏ 0 đầu nhóm, nén dãy 0 dài nhất thành <code>::</code> (một lần). Nửa đầu là mạng /64, nửa sau là máy. Nhận ra ngay:{' '}
            <code>::1</code>, <code>fe80::</code>, <code>ff02::</code>, <code>2xxx:</code>, <code>fdxx:</code>, <code>::ffff:</code>.
          </p>
          <p>
            Đổi Inputs sang <b>SLAAC</b> để xem máy tự tạo địa chỉ, <b>NDP</b> để xem IPv6 thay ARP thế nào, và <b>Dual-stack</b> để xem trình duyệt chọn
            IPv6 hay IPv4.
          </p>
        </>
      ),
      code: 'addr:@compressed',
      log: log.ok('đọc được mọi dạng viết IPv6'),
    },
    (s) => {
      s.hex = hex({
        title: 'Cùng một địa chỉ, hai cách viết',
        cells: cells(SHORT, (i) => (i >= 4 && i <= 6 ? 'gap' : half(i))),
        spans: P64(),
        result: '2001:db8:0:12::a05',
        resultTone: 'ok',
        foot: ['= 2001:0db8:0000:0012:0000:0000:0000:0a05'],
      });
      s.table = { ...special, hl: [] };
      s.table2 = { ...s.table2!, hl: [] };
    },
  );
}

/* ---------------- Kịch bản 2: SLAAC ---------------- */

function addrTable(rows: string[][], hl: number[] = []): TableV {
  return { title: 'Máy A: ip -6 addr', head: ['Địa chỉ', 'Loại', 'Trạng thái'], rows, hl, tone: 'app' };
}

function scenarioSlaac({ st }: Ctx) {
  const MAC = MAC_A.split(':');
  st(
    {
      title: 'Máy A cắm vào LAN, chưa có IPv6',
      note: (
        <>
          <p>
            Máy A vừa cắm dây. Router đã được cấu hình prefix <code>2001:db8:1:12::/64</code> cho LAN này. Không có DHCP server nào cả: máy A sẽ{' '}
            <b>tự</b> tạo địa chỉ. Cơ chế này gọi là <b>SLAAC</b> (Stateless Address Autoconfiguration): router chỉ quảng bá prefix, không nhớ ai dùng
            địa chỉ nào.
          </p>
          <p>Việc đầu tiên: tạo 64 bit interface ID.</p>
        </>
      ),
      code: at('kernel_ipv6.txt', 'on link up'),
      log: log.os('eth0: link up'),
    },
    (s) => {
      s.banner = 'SLAAC: máy tự cấu hình địa chỉ';
      s.nodes = [
        nodeA([{ t: `MAC ${MAC_A}` }, { t: 'IPv6: (chưa có)', tone: 'muted' }]),
        nodeB([{ t: `MAC ${MAC_B}` }, { t: `GUA ${GUA_B}` }]),
        nodeR([{ t: `LL  fe80::1` }, { t: 'prefix 2001:db8:1:12::/64' }, { t: 'gửi RA mỗi ~200 s' }]),
      ];
      s.active = ['A'];
      s.table = addrTable([['::1', 'loopback', 'có sẵn']]);
    },
  );
  st(
    {
      title: 'EUI-64 bước 1: lấy 48 bit MAC',
      note: (
        <p>
          Cách cổ điển (EUI-64): lấy địa chỉ MAC 48 bit <code>{MAC_A}</code> làm nguyên liệu. MAC vốn duy nhất trên card mạng, nên interface ID sinh ra
          cũng gần như duy nhất. Nhưng 48 bit chưa đủ 64 bit.
        </p>
      ),
      code: at('kernel_ipv6.txt', 'iid = eui64'),
    },
    (s) => {
      s.hex = hex({
        title: 'MAC 48 bit của card mạng',
        cells: cells(MAC, () => 'iid'),
        result: MAC_A,
        resultTone: 'hw',
        foot: ['3 byte đầu = hãng sản xuất (OUI), 3 byte sau = số máy'],
      });
    },
  );
  st(
    {
      title: 'EUI-64 bước 2: chèn ff:fe vào giữa',
      note: (
        <p>
          Cắt MAC làm đôi và chèn hai byte <code>ff:fe</code> vào giữa: 6 + 2 = 8 byte = 64 bit. Vì vậy khi thấy <code>…ff:fe…</code> ở giữa interface
          ID, gần như chắc chắn địa chỉ đó sinh từ MAC.
        </p>
      ),
      code: at('kernel_ipv6.txt', 'iid = eui64'),
    },
    (s) => {
      const t = [MAC[0], MAC[1], MAC[2], 'ff', 'fe', MAC[3], MAC[4], MAC[5]];
      s.hex = hex({
        title: 'Chèn ff:fe → 64 bit',
        cells: cells(t, (i) => (i === 3 || i === 4 ? 'hl' : 'iid')),
        result: t.join(':'),
        resultTone: 'hw',
        foot: ['Dấu hiệu nhận ra: ...ff:fe... nằm giữa interface ID'],
      });
    },
  );
  st(
    {
      title: 'EUI-64 bước 3: lật bit U/L',
      note: (
        <>
          <p>
            Bit thứ 7 của byte đầu (bit U/L) bị <b>lật</b>: <code>00</code> = 0000 0000 → 0000 0010 = <code>02</code>. Trong MAC, bit này = 0 nghĩa là
            "địa chỉ do hãng cấp, duy nhất toàn cầu"; IPv6 đảo nghĩa để địa chỉ gõ tay như <code>::1</code>, <code>::2</code> tự nhiên mang bit 0.
          </p>
          <p>
            Ghép 4 nhóm: interface ID = <code>21a:2bff:fe3c:4d5e</code>.
          </p>
        </>
      ),
      code: at('kernel_ipv6.txt', 'iid = eui64'),
      log: log.os('iid = 021a:2bff:fe3c:4d5e (EUI-64)'),
    },
    (s) => {
      const t = ['02', MAC[1], MAC[2], 'ff', 'fe', MAC[3], MAC[4], MAC[5]];
      s.hex = hex({
        title: 'Lật bit U/L: 00 → 02',
        cells: cells(t, (i) => (i === 0 ? 'hl' : 'iid')),
        result: 'IID = 021a:2bff:fe3c:4d5e',
        resultTone: 'app',
        foot: ['0000 0000 → 0000 0010: bit thứ 7 được lật'],
      });
    },
  );
  st(
    {
      title: 'Link-local: fe80:: + interface ID (tạm)',
      note: (
        <>
          <p>
            Máy ghép <code>fe80::/64</code> với interface ID: <code>{LL_A}</code>. Chưa cần router, chưa cần ai cấp. Nhưng địa chỉ đang ở trạng thái{' '}
            <b>tentative</b> (thử): chưa được dùng để gửi/nhận bình thường cho tới khi chắc chắn không ai trùng.
          </p>
        </>
      ),
      code: at('kernel_ipv6.txt', 'll  = fe80'),
      log: log.os(`${LL_A} tentative`),
    },
    (s) => {
      s.hex = hex({
        title: 'Link-local = fe80::/64 + IID',
        cells: cells(['fe80', '0', '0', '0', '21a', '2bff', 'fe3c', '4d5e'], (i) => (i === 0 ? 'net' : i < 4 ? 'gap' : 'iid')),
        spans: P64('fe80::/64', 'IID vừa tạo'),
        result: LL_A,
        resultTone: 'app',
        foot: ['Trạng thái: tentative (chưa dùng được)'],
      });
      s.nodes[0].lines = [{ t: `MAC ${MAC_A}` }, { t: `LL  ${LL_A}`, tone: 'muted' }];
      s.table = addrTable(
        [
          ['::1', 'loopback', 'có sẵn'],
          [LL_A, 'link-local', 'tentative'],
        ],
        [1],
      );
    },
  );
  st(
    {
      title: 'DAD: có ai đang dùng địa chỉ này không?',
      note: (
        <>
          <p>
            <b>DAD</b> (Duplicate Address Detection): máy gửi một <b>Neighbor Solicitation</b> hỏi "ai đang giữ <code>{LL_A}</code>?". Nguồn là{' '}
            <code>::</code> vì máy chưa được phép dùng địa chỉ nào.
          </p>
          <p>
            Đích không phải broadcast mà là nhóm multicast <b>solicited-node</b> <code>{SN_A}</code>: <code>ff02::1:ff</code> + 24 bit cuối của địa chỉ
            đang hỏi. Chỉ máy có địa chỉ kết thúc bằng <code>3c:4d5e</code> mới nghe nhóm này, nên máy B và router không bị làm phiền.
          </p>
        </>
      ),
      code: at('kernel_ipv6.txt', 'DAD: send NS'),
      log: log.net(`NS src=:: dst=${SN_A} target=${LL_A}`),
    },
    (s) => {
      s.pkts = [
        {
          id: 'p',
          x: 330,
          layers: [
            { text: `IPv6 :: → ${SN_A}`, tone: 'net' },
            { text: 'ICMPv6 NS', tone: 'dns' },
          ],
          caption: 'DAD: ai giữ fe80::21a:2bff:fe3c:4d5e?',
        },
      ];
    },
  );
  st(
    {
      title: 'Im lặng ~1 giây → địa chỉ là của A',
      note: (
        <p>
          Không ai trả lời (không có Neighbor Advertisement nào về). Sau khoảng 1 giây, kernel coi địa chỉ là duy nhất: chuyển sang <b>preferred</b>. Nếu
          có máy trả lời, kernel đánh dấu <code>dadfailed</code> và không dùng địa chỉ đó (lỗi bạn có thể thấy trong <code>ip -6 addr</code>).
        </p>
      ),
      code: at('kernel_ipv6.txt', 'không ai trả NA'),
      log: log.ok(`${LL_A} preferred`),
    },
    (s) => {
      s.pkts = [];
      s.nodes[0].lines = [{ t: `MAC ${MAC_A}` }, { t: `LL  ${LL_A}` }];
      s.table = addrTable(
        [
          ['::1', 'loopback', 'có sẵn'],
          [LL_A, 'link-local', 'preferred'],
        ],
        [1],
      );
      s.hex = { ...s.hex!, foot: ['Trạng thái: preferred (DAD xong, không ai trùng)'] };
    },
  );
  st(
    {
      title: 'Router Solicitation: "router nào ở đây?"',
      note: (
        <>
          <p>
            Link-local chỉ nói chuyện được trong LAN. Để ra Internet cần một prefix global và một default gateway. Router vẫn tự gửi quảng bá định kỳ, nhưng
            máy không muốn chờ vài phút nên gửi ngay một <b>Router Solicitation</b> (RS) tới <code>ff02::2</code>: nhóm mọi router.
          </p>
        </>
      ),
      code: at('kernel_ipv6.txt', 'send RS'),
      log: log.net(`RS ${LL_A} → ff02::2`),
    },
    (s) => {
      s.active = ['A', 'R'];
      s.pkts = [
        {
          id: 'p',
          x: 470,
          layers: [
            { text: 'IPv6 fe80::21a:… → ff02::2', tone: 'net' },
            { text: 'ICMPv6 RS', tone: 'dns' },
          ],
          caption: 'router nào ở đây?',
        },
      ];
    },
  );
  st(
    {
      title: 'Router Advertisement: prefix, cờ, gateway',
      note: (
        <>
          <p>
            Router trả <b>Router Advertisement</b> (RA) tới <code>ff02::1</code> (mọi node): "prefix của LAN này là <code>2001:db8:1:12::/64</code>, cứ tự
            tạo địa chỉ (cờ A=1), tôi làm default gateway trong 1800 giây". Nguồn của RA là địa chỉ <b>link-local</b> của router <code>fe80::1</code>.
          </p>
          <p>Bảng bên phải là các trường chính bên trong RA.</p>
        </>
      ),
      code: at('kernel_ipv6.txt', 'on RA(prefix'),
      log: log.net('RA fe80::1 → ff02::1: prefix 2001:db8:1:12::/64 A=1'),
    },
    (s) => {
      s.pkts = [
        {
          id: 'p',
          x: 470,
          layers: [
            { text: 'IPv6 fe80::1 → ff02::1', tone: 'net' },
            { text: 'ICMPv6 RA', tone: 'dns' },
          ],
          caption: 'prefix 2001:db8:1:12::/64',
        },
      ];
      s.table = {
        title: 'Router Advertisement (giản lược)',
        head: ['Trường', 'Giá trị', 'Nghĩa'],
        rows: [
          ['prefix', '2001:db8:1:12::/64', 'mạng của LAN'],
          ['cờ A', '1', 'được tự tạo địa chỉ'],
          ['cờ M / O', '0 / 1', 'DHCPv6 cho DNS'],
          ['router lifetime', '1800 s', 'làm gateway'],
          ['MTU', '1500', ''],
          ['RDNSS', '2001:db8:1:12::53', 'DNS server'],
          ['src lladdr', MAC_R, 'MAC router'],
        ],
        hl: [0, 1],
        tone: 'net',
      };
    },
  );
  st(
    {
      title: 'Cờ M và O: SLAAC hay DHCPv6?',
      note: (
        <>
          <p>
            Hai cờ trong RA nói máy nên làm gì tiếp: <b>M=1</b> (managed) → hỏi DHCPv6 để xin địa chỉ (giống DHCP IPv4, server nhớ ai dùng gì). <b>O=1</b>{' '}
            (other) → địa chỉ tự tạo, chỉ hỏi DHCPv6 thông tin khác như DNS. Ở đây M=0, A=1: thuần SLAAC.
          </p>
          <p className="muted">
            DNS còn có thể đi thẳng trong RA (tuỳ chọn RDNSS). Android không hỗ trợ DHCPv6 cấp địa chỉ, nên mạng muốn phục vụ điện thoại gần như bắt buộc
            bật SLAAC.
          </p>
        </>
      ),
      code: at('kernel_ipv6.txt', 'on RA(prefix'),
    },
    (s) => {
      s.pkts = [];
      s.table = { ...s.table!, hl: [2, 5] };
    },
  );
  st(
    {
      title: 'Ghép prefix + interface ID → địa chỉ global',
      note: (
        <>
          <p>
            Máy ghép 64 bit prefix từ RA với 64 bit interface ID đã có: <code>{GUA_A}</code>. Chạy DAD một lần nữa cho địa chỉ mới (bước tương tự như trên,
            bỏ qua trong hình), rồi chuyển sang preferred.
          </p>
          <p>
            Router <b>không hề biết</b> máy A đã chọn địa chỉ nào. Đó là chữ "stateless" trong SLAAC: không có bảng cấp phát nào để hết chỗ hay mất đồng bộ.
          </p>
        </>
      ),
      code: at('kernel_ipv6.txt', 'gua  = P + iid'),
      log: log.ok(`${GUA_A} preferred`),
    },
    (s) => {
      s.active = ['A'];
      s.hex = hex({
        title: 'Địa chỉ global = prefix (từ RA) + IID (tự tạo)',
        cells: cells(['2001', 'db8', '1', '12', '21a', '2bff', 'fe3c', '4d5e'], half),
        spans: P64('prefix từ RA', 'IID từ MAC'),
        result: GUA_A,
        resultTone: 'ok',
        foot: ['Router không lưu gì: "stateless"'],
      });
      s.nodes[0].lines = [{ t: `MAC ${MAC_A}` }, { t: `LL  ${LL_A}` }, { t: `GUA ${GUA_A}`, tone: 'ok' }];
      s.table = addrTable(
        [
          ['::1', 'loopback', 'có sẵn'],
          [LL_A, 'link-local', 'preferred'],
          [GUA_A, 'global', 'preferred'],
        ],
        [2],
      );
    },
  );
  st(
    {
      title: 'Vấn đề: MAC lộ ra cả Internet',
      note: (
        <>
          <p>
            Với EUI-64, nửa sau địa chỉ <b>luôn giống nhau</b> dù laptop ở nhà, ở quán cà phê hay ở công ty: <code>…:21a:2bff:fe3c:4d5e</code>. Mọi
            website đều thấy nó, nên có thể <b>theo dấu</b> một thiết bị qua nhiều mạng. Thậm chí đoán được hãng sản xuất từ 3 byte đầu MAC.
          </p>
          <p>
            Vì vậy hệ điều hành hiện đại (Windows, macOS, iOS, Android, nhiều bản Linux) <b>không dùng EUI-64</b> mặc định nữa.
          </p>
        </>
      ),
      code: at('kernel_ipv6.txt', 'random_stable'),
      log: log.warn('EUI-64: IID cố định theo MAC → bị theo dấu'),
    },
    (s) => {
      s.hex = {
        ...s.hex!,
        title: 'Nửa sau giống nhau ở mọi mạng → bị theo dấu',
        cells: cells(['2001', 'db8', '1', '12', '21a', '2bff', 'fe3c', '4d5e'], (i) => (i < 4 ? 'net' : 'hl')),
        resultTone: 'danger',
        foot: ['…ff:fe… lộ ra MAC 00:1a:2b:3c:4d:5e'],
      };
    },
  );
  st(
    {
      title: 'Privacy: địa chỉ ổn định ngẫu nhiên + địa chỉ tạm',
      note: (
        <>
          <p>Hai cách thay thế, thường dùng cùng lúc:</p>
          <p>
            <b>Stable privacy</b> (RFC 7217): interface ID = hash(prefix, card mạng, khoá bí mật). Ổn định trong cùng một mạng (tốt cho server, log),
            nhưng khác hẳn khi sang mạng khác. <b>Temporary address</b> (RFC 8981): thêm một địa chỉ ngẫu nhiên, đổi mới khoảng mỗi ngày, dùng làm{' '}
            <b>nguồn</b> cho kết nối đi ra. Máy A giờ có địa chỉ tạm <code>{TMP_A}</code>.
          </p>
        </>
      ),
      code: at('kernel_ipv6.txt', 'temp = P + random64'),
      log: log.os(`${TMP_A} temporary`),
    },
    (s) => {
      s.hex = hex({
        title: 'Địa chỉ tạm: 64 bit ngẫu nhiên, đổi định kỳ',
        cells: cells(['2001', 'db8', '1', '12', '9c3e', '71a0', '5b2f', 'd814'], half),
        spans: P64('prefix từ RA', 'ngẫu nhiên, đổi mỗi ngày'),
        result: TMP_A,
        resultTone: 'ok',
        foot: ['Dùng làm nguồn cho kết nối đi ra Internet'],
      });
      s.nodes[0].lines = [{ t: `MAC ${MAC_A}` }, { t: `LL  ${LL_A}` }, { t: `GUA ${GUA_A}` }, { t: `TMP ${TMP_A}`, tone: 'ok' }];
      s.table = addrTable(
        [
          ['::1', 'loopback', 'có sẵn'],
          [LL_A, 'link-local', 'preferred'],
          [GUA_A, 'global', 'preferred'],
          [TMP_A, 'global', 'temporary'],
        ],
        [3],
      );
    },
  );
  st(
    {
      title: 'Default route qua fe80::1',
      note: (
        <>
          <p>
            Từ RA, kernel thêm route mặc định <code>default via fe80::1 dev eth0</code>. Gateway là địa chỉ <b>link-local</b> của router chứ không phải địa
            chỉ global: next hop chỉ cần nằm cùng LAN. Đổi prefix toàn mạng (đổi nhà mạng) thì route mặc định vẫn đúng.
          </p>
          <p className="muted">MAC của router cũng đã có trong neighbor cache, lấy từ tuỳ chọn "source link-layer address" trong RA.</p>
        </>
      ),
      code: at('kernel_ipv6.txt', 'route ::/0'),
      log: log.os('ip -6 route: default via fe80::1 dev eth0'),
    },
    (s) => {
      s.table = {
        title: 'Máy A: ip -6 route',
        head: ['Đích', 'Qua', 'Card'],
        rows: [
          ['::1', '(trong máy)', 'lo'],
          ['2001:db8:1:12::/64', 'on-link', 'eth0'],
          ['fe80::/64', 'on-link', 'eth0'],
          ['default (::/0)', 'fe80::1', 'eth0'],
        ],
        hl: [3],
        tone: 'net',
      };
    },
  );
  st(
    {
      title: 'Ra Internet: không có NAT',
      note: (
        <>
          <p>
            Máy A mở kết nối tới một server ngoài Internet. Gói đi với địa chỉ nguồn là địa chỉ tạm <code>{TMP_A}</code>. Router <b>chỉ định tuyến</b>,
            không viết lại địa chỉ: server thấy đúng địa chỉ của máy A. Không bảng NAT, không cạn cổng, kết nối từ ngoài vào cũng làm được (P2P, gọi video).
          </p>
          <p>
            Nhưng <b>không NAT ≠ không firewall</b>. Router nhà và cloud vẫn đặt firewall có trạng thái: mặc định chặn kết nối từ ngoài vào, chỉ cho phép
            chiều trả lời của kết nối đi ra.
          </p>
        </>
      ),
      code: at('kernel_ipv6.txt', 'else: next_hop = default router'),
      log: log.net(`${TMP_A} → ${SRV6}:443 (router chỉ forward)`),
    },
    (s) => {
      s.active = ['A', 'R'];
      s.pkts = [
        {
          id: 'p',
          x: 610,
          layers: [
            { text: 'IPv6 2001:db8:1:12:9c3e:… → 2001:db8:50::10', tone: 'net' },
            { text: 'TCP SYN', tone: 'kernel' },
          ],
          caption: 'nguồn giữ nguyên qua router',
        },
      ];
      s.nodes[2].lines = [{ t: 'LL  fe80::1' }, { t: 'prefix 2001:db8:1:12::/64' }, { t: 'forward, không NAT', tone: 'ok' }, { t: 'firewall: chặn chiều vào' }];
    },
  );
  st(
    {
      title: 'Tổng kết SLAAC',
      note: (
        <>
          <p>
            Không DHCP server: máy tạo link-local, kiểm tra trùng bằng DAD, hỏi router bằng RS, nhận prefix trong RA, ghép thành địa chỉ global, thêm địa chỉ
            tạm cho riêng tư, đặt gateway là <code>fe80::1</code>. Mọi thứ diễn ra bằng ICMPv6 trong vài giây.
          </p>
          <p>
            Thử kịch bản <b>NDP</b> để xem máy A tìm MAC của máy B (thay ARP), hoặc <b>Dual-stack</b> để xem Happy Eyeballs.
          </p>
        </>
      ),
      log: log.ok('A: 1 link-local + 2 global, default via fe80::1'),
    },
    (s) => {
      s.pkts = [];
      s.active = [];
      s.table = addrTable(
        [
          ['::1', 'loopback', 'có sẵn'],
          [LL_A, 'link-local', 'preferred'],
          [GUA_A, 'global', 'preferred'],
          [TMP_A, 'global', 'temporary'],
        ],
        [],
      );
    },
  );
}

/* ---------------- Kịch bản 3: NDP ---------------- */

function neighTable(rows: string[][], hl: number[] = []): TableV {
  return { title: 'Neighbor cache của A: ip -6 neigh', head: ['Neighbor', 'MAC', 'Trạng thái'], rows, hl, tone: 'kernel' };
}

function scenarioNdp({ st }: Ctx) {
  const R_ROW = ['fe80::1 (router)', MAC_R, 'STALE'];
  st(
    {
      title: `Máy A muốn ping ${GUA_B}`,
      note: (
        <>
          <p>
            Máy A đã có địa chỉ (xem kịch bản SLAAC). Giờ nó muốn gửi gói tới máy B <code>{GUA_B}</code>. Như IPv4, để đặt gói lên dây Ethernet cần biết{' '}
            <b>MAC</b> của bên nhận. IPv4 hỏi bằng ARP; IPv6 bỏ ARP, dùng <b>NDP</b> (Neighbor Discovery Protocol), chạy trên ICMPv6.
          </p>
          <p>Trước hết: B có cùng mạng với A không?</p>
        </>
      ),
      code: at('kernel_ipv6.txt', 'send(dst):'),
      log: log.app(`ping -6 ${GUA_B}`),
    },
    (s) => {
      s.banner = 'NDP: IPv6 tìm MAC của hàng xóm (thay ARP)';
      s.nodes = [
        nodeA([{ t: `MAC ${MAC_A}` }, { t: `GUA ${GUA_A}` }]),
        nodeB([{ t: `MAC ${MAC_B}` }, { t: `GUA ${GUA_B}` }, { t: `nghe ${SN_B}`, tone: 'dns' }]),
        nodeR([{ t: 'LL  fe80::1' }, { t: `MAC ${MAC_R}` }, { t: 'nghe ff02::1:ff00:1', tone: 'dns' }]),
      ];
      s.active = ['A'];
      s.hex = hex({
        title: 'Đích: 2001:db8:1:12::b',
        cells: cells(['2001', 'db8', '1', '12', '0', '0', '0', 'b'], half),
        spans: P64('prefix giống A → on-link', 'máy B'),
        result: GUA_B,
        foot: ['Cùng prefix /64 với A → gửi thẳng, không qua router'],
      });
      s.table = neighTable([R_ROW]);
    },
  );
  st(
    {
      title: 'Cùng /64: gửi thẳng, không qua router',
      note: (
        <p>
          64 bit đầu của đích trùng prefix on-link <code>2001:db8:1:12::/64</code> (router đã báo trong RA). Vậy next hop chính là B. Nếu đích ở mạng khác,
          next hop sẽ là router <code>fe80::1</code>: logic giống hệt IPv4, chỉ khác công cụ hỏi MAC.
        </p>
      ),
      code: at('kernel_ipv6.txt', 'if dst thuộc prefix'),
      log: log.os(`next_hop = ${GUA_B} (on-link)`),
    },
    () => {},
  );
  st(
    {
      title: 'Neighbor cache chưa có B',
      note: (
        <>
          <p>
            <b>Neighbor cache</b> là bản IPv6 của bảng ARP. Hiện chỉ có router (học được từ RA). Chưa có B, nên kernel tạo mục mới ở trạng thái{' '}
            <code>INCOMPLETE</code> và <b>xếp gói ping vào hàng chờ</b>, rồi đi hỏi.
          </p>
        </>
      ),
      code: at('kernel_ipv6.txt', 'if neigh[next_hop]'),
      log: log.os(`neigh ${GUA_B}: INCOMPLETE, 1 gói chờ`),
    },
    (s) => {
      s.table = neighTable([R_ROW, [GUA_B, '?', 'INCOMPLETE']], [1]);
    },
  );
  st(
    {
      title: 'Không broadcast: tính nhóm solicited-node',
      note: (
        <>
          <p>
            ARP hét lên broadcast <code>ff:ff:ff:ff:ff:ff</code>: <b>mọi</b> máy trong LAN phải nhận, đánh thức CPU để đọc rồi vứt. Với LAN hàng nghìn máy, đó
            là rất nhiều việc vô ích.
          </p>
          <p>
            NDP gửi tới nhóm multicast <b>solicited-node</b> của đích: <code>ff02::1:ff</code> + <b>24 bit cuối</b> của địa chỉ cần hỏi. Với{' '}
            <code>::b</code>, 24 bit cuối là <code>00:000b</code> → <code>{SN_B}</code>. Mỗi máy tự tham gia nhóm ứng với các địa chỉ của nó.
          </p>
        </>
      ),
      code: at('kernel_ipv6.txt', 'send NS(dst=solicited_node(next_hop))'),
      log: log.os(`solicited_node(${GUA_B}) = ${SN_B}`),
    },
    (s) => {
      s.hex = hex({
        title: 'Solicited-node = ff02::1:ff + 24 bit cuối của đích',
        cells: cells(['ff02', '0', '0', '0', '0', '1', 'ff00', '000b'], (i) => (i >= 6 ? 'hl' : i === 0 || i === 5 ? 'net' : 'gap')),
        spans: [
          { a: 0, b: 5, text: 'ff02::1:ff00:0/104 cố định', tone: 'net' },
          { a: 6, b: 7, text: '24 bit cuối', tone: 'dns' },
        ],
        result: SN_B,
        resultTone: 'dns',
        foot: ['::b → 24 bit cuối 00:000b → ff02::1:ff00:b'],
      });
    },
  );
  st(
    {
      title: 'Multicast IPv6 → MAC 33:33:…',
      note: (
        <>
          <p>
            Trên Ethernet, multicast IPv6 dùng MAC <code>33:33</code> + 32 bit cuối của địa chỉ nhóm: <code>33:33:ff:00:00:0b</code>. Card mạng của mỗi máy
            chỉ nhận khung có MAC đích là của nó hoặc của nhóm nó đã đăng ký. Máy khác <b>lọc bỏ ngay trong phần cứng</b>, CPU không bị làm phiền.
          </p>
          <p className="muted">
            Switch thông thường vẫn đẩy khung multicast ra mọi cổng (như broadcast); switch có MLD snooping thì chỉ đẩy tới cổng có máy đăng ký nhóm.
          </p>
        </>
      ),
    },
    (s) => {
      s.hex = hex({
        title: 'MAC đích = 33:33 + 32 bit cuối của nhóm',
        cells: cells(['33', '33', 'ff', '00', '00', '0b'], (i) => (i < 2 ? 'net' : 'hl')),
        result: '33:33:ff:00:00:0b',
        resultTone: 'hw',
        foot: ['Card mạng không đăng ký nhóm này → bỏ khung bằng phần cứng'],
      });
    },
  );
  st(
    {
      title: 'Gửi Neighbor Solicitation',
      note: (
        <>
          <p>
            A gửi <b>Neighbor Solicitation</b> (ICMPv6 type 135): "ai giữ <code>{GUA_B}</code>? MAC của tôi là <code>{MAC_A}</code>". MAC của A đi kèm
            trong tuỳ chọn <i>source link-layer address</i>, để B khỏi phải hỏi ngược lại.
          </p>
        </>
      ),
      code: at('kernel_ipv6.txt', 'send NS(dst=solicited_node(next_hop))'),
      log: log.net(`NS → ${SN_B} (33:33:ff:00:00:0b) who-has ${GUA_B}`),
    },
    (s) => {
      s.pkts = [
        {
          id: 'p',
          x: 330,
          layers: [
            { text: 'ETH 33:33:ff:00:00:0b', tone: 'hw' },
            { text: `IPv6 → ${SN_B}`, tone: 'net' },
            { text: 'NS ::b?', tone: 'dns' },
          ],
          caption: 'ai giữ ::b? MAC tôi là 00:1a:2b:3c:4d:5e',
        },
      ];
    },
  );
  st(
    {
      title: 'Chỉ máy B nhận, router bỏ qua',
      note: (
        <p>
          Router nghe nhóm <code>ff02::1:ff00:1</code> (ứng với <code>fe80::1</code>), không phải <code>{SN_B}</code>, nên card mạng của router bỏ khung.
          Chỉ B (đang nghe đúng nhóm) đưa gói lên kernel. So với ARP: cùng một câu hỏi, nhưng chỉ đúng người cần trả lời phải xử lý.
        </p>
      ),
      code: at('kernel_ipv6.txt', 'on NS(target'),
    },
    (s) => {
      s.active = ['B'];
      s.pkts = [{ ...s.pkts[0], x: 470 }];
      s.nodes[2].lines = [{ t: 'LL  fe80::1' }, { t: `MAC ${MAC_R}` }, { t: 'nghe ff02::1:ff00:1', tone: 'dns' }, { t: '→ bỏ khung (không phải nhóm)', tone: 'muted' }];
    },
  );
  st(
    {
      title: 'B học MAC của A rồi trả Neighbor Advertisement',
      note: (
        <>
          <p>
            B ghi luôn MAC của A vào neighbor cache của nó (lấy từ NS). Rồi trả <b>Neighbor Advertisement</b> (type 136) gửi <b>unicast</b> thẳng tới A, kèm
            MAC của B. Cờ <b>S=1</b> (solicited): đây là câu trả lời cho câu hỏi; <b>O=1</b> (override): ghi đè mục cũ nếu có.
          </p>
        </>
      ),
      code: at('kernel_ipv6.txt', 'neigh[src] = src_lladdr'),
      log: log.net(`NA ${GUA_B} → A: lladdr ${MAC_B} S=1 O=1`),
    },
    (s) => {
      s.nodes[1].lines = [{ t: `MAC ${MAC_B}` }, { t: `GUA ${GUA_B}` }, { t: `nghe ${SN_B}`, tone: 'dns' }, { t: `neigh: A → ${MAC_A}`, tone: 'ok' }];
      s.nodes[2].lines = [{ t: 'LL  fe80::1' }, { t: `MAC ${MAC_R}` }, { t: 'nghe ff02::1:ff00:1', tone: 'dns' }];
      s.pkts = [
        {
          id: 'na',
          x: 330,
          layers: [
            { text: `ETH → ${MAC_A}`, tone: 'hw' },
            { text: 'IPv6 ::b → A', tone: 'net' },
            { text: 'NA S=1 O=1', tone: 'dns' },
          ],
          caption: `::b ở MAC ${MAC_B}`,
        },
      ];
    },
  );
  st(
    {
      title: 'A cập nhật cache, gửi gói đang chờ',
      note: (
        <p>
          A nhận NA: mục của B chuyển sang <code>REACHABLE</code> với MAC <code>{MAC_B}</code>. Gói ping nằm chờ nãy giờ được gửi đi ngay, khung Ethernet
          giờ có MAC đích thật. Các gói sau tới B sẽ dùng cache, không hỏi lại.
        </p>
      ),
      code: at('kernel_ipv6.txt', 'neigh[target] = lladdr'),
      log: log.net(`echo request → ${GUA_B}`),
    },
    (s) => {
      s.active = ['A'];
      s.table = neighTable([R_ROW, [GUA_B, MAC_B, 'REACHABLE']], [1]);
      s.pkts = [
        {
          id: 'ping',
          x: 330,
          layers: [
            { text: `ETH → ${MAC_B}`, tone: 'hw' },
            { text: 'IPv6 A → ::b', tone: 'net' },
            { text: 'echo request', tone: 'app' },
          ],
        },
      ];
    },
  );
  st(
    {
      title: 'Echo reply: ping thành công',
      note: (
        <p>
          B trả lời ngay, không cần hỏi gì vì đã học MAC của A từ NS. Tổng cộng: 1 NS + 1 NA rồi mới tới dữ liệu. Ping đầu tiên vì vậy luôn chậm hơn các
          ping sau một chút, giống hệt IPv4 với ARP.
        </p>
      ),
      log: log.ok(`64 bytes from ${GUA_B}: icmp_seq=1 time=0.41 ms`),
    },
    (s) => {
      s.active = ['B'];
      s.pkts = [
        {
          id: 'ping',
          x: 330,
          layers: [
            { text: `ETH → ${MAC_A}`, tone: 'hw' },
            { text: 'IPv6 ::b → A', tone: 'net' },
            { text: 'echo reply', tone: 'ok' },
          ],
        },
      ];
    },
  );
  st(
    {
      title: 'NUD: REACHABLE → STALE → PROBE',
      note: (
        <>
          <p>
            Khác ARP (chỉ có hạn dùng), NDP chủ động kiểm tra hàng xóm còn sống (<b>Neighbor Unreachability Detection</b>). Sau khoảng 30 giây không có
            bằng chứng hai chiều, mục thành <code>STALE</code>. Lần gửi kế tiếp vẫn dùng MAC cũ nhưng chuyển sang <code>DELAY</code>, rồi{' '}
            <code>PROBE</code>: gửi NS unicast hỏi lại. Không ai trả lời → <code>FAILED</code>, gói lỗi "host unreachable".
          </p>
          <p className="muted">ACK của TCP cũng được tính là bằng chứng "còn sống", nên kết nối đang chạy không cần NS liên tục.</p>
        </>
      ),
      log: log.os(`neigh ${GUA_B}: REACHABLE → STALE (sau ~30 s)`),
    },
    (s) => {
      s.active = [];
      s.pkts = [];
      s.table = neighTable([R_ROW, [GUA_B, MAC_B, 'STALE']], [1]);
      s.hex = hex({
        title: 'Trạng thái một mục neighbor',
        cells: cells(['INCOMPLETE', 'REACHABLE', 'STALE', 'DELAY', 'PROBE'], (i) => (i === 2 ? 'hl' : 'iid')),
        sep: '→',
        result: 'không trả lời PROBE → FAILED',
        resultTone: 'danger',
        foot: ['REACHABLE ~30 s (ngẫu nhiên 15–45 s) rồi về STALE'],
      });
    },
  );
  st(
    {
      title: 'Gửi ra Internet: next hop là router',
      note: (
        <p>
          Giờ A gửi tới <code>{SRV6}</code>, khác prefix. Next hop là default router <code>fe80::1</code>; MAC của router đã có trong cache từ lúc nhận RA.
          Gói IPv6 giữ nguyên địa chỉ đích là server, chỉ khung Ethernet mang MAC của router. Giống IPv4: <b>IP đích không đổi, MAC đổi theo từng chặng</b>.
        </p>
      ),
      code: at('kernel_ipv6.txt', 'else: next_hop = default router'),
      log: log.net(`${GUA_A} → ${SRV6} via fe80::1 (${MAC_R})`),
    },
    (s) => {
      s.active = ['A', 'R'];
      s.table = neighTable([[...R_ROW.slice(0, 2), 'REACHABLE'], [GUA_B, MAC_B, 'STALE']], [0]);
      s.hex = hex({
        title: `Đích ${SRV6}: khác prefix → qua router`,
        cells: cells(['2001', 'db8', '50', '0', '0', '0', '0', '10'], (i) => (i === 2 ? 'hl' : half(i))),
        spans: P64('khác 2001:db8:1:12', 'server'),
        result: 'next hop = fe80::1',
        foot: [`Khung Ethernet mang MAC router ${MAC_R}`],
      });
      s.pkts = [
        {
          id: 'out',
          x: 620,
          layers: [
            { text: `ETH → ${MAC_R}`, tone: 'hw' },
            { text: `IPv6 → ${SRV6}`, tone: 'net' },
            { text: 'TCP', tone: 'kernel' },
          ],
        },
      ];
    },
  );
  st(
    {
      title: 'Đừng chặn hết ICMPv6',
      note: (
        <>
          <p>
            NS, NA, RS, RA đều là ICMPv6. Firewall "chặn ICMP cho an toàn" kiểu IPv4 sẽ làm IPv6 <b>chết hẳn</b>: không tìm được MAC, không nhận được prefix.
          </p>
          <p>
            Thêm nữa, router IPv6 <b>không phân mảnh</b> gói giữa đường. Gói quá lớn bị bỏ và router gửi về ICMPv6 <b>Packet Too Big</b>; bên gửi giảm kích
            thước (Path MTU Discovery). Chặn thông báo này → kết nối mở được, request nhỏ chạy, nhưng response lớn treo mãi: lỗi kinh điển "PMTU black hole".
          </p>
        </>
      ),
      log: log.warn('chặn ICMPv6 → mất NDP + PMTUD'),
    },
    (s) => {
      s.active = [];
      s.pkts = [];
      s.table = {
        title: 'ICMPv6 cần cho phép (tối thiểu)',
        head: ['Type', 'Tên', 'Dùng cho'],
        rows: [
          ['133 / 134', 'RS / RA', 'SLAAC, gateway'],
          ['135 / 136', 'NS / NA', 'tìm MAC, DAD'],
          ['2', 'Packet Too Big', 'Path MTU'],
          ['1, 3', 'Unreachable, Time Exceeded', 'báo lỗi, traceroute'],
          ['128 / 129', 'Echo', 'ping'],
        ],
        hl: [0, 1, 2],
        tone: 'danger',
      };
    },
  );
  st(
    {
      title: 'Bảo mật: NDP cũng giả mạo được',
      note: (
        <>
          <p>
            Như ARP spoofing, một máy xấu có thể gửi NA giả ("::b ở MAC của tôi") hoặc <b>RA giả</b> ("tôi là router, prefix là …") để kéo traffic qua nó.
            RA giả còn hay xảy ra <b>vô tình</b>: một máy bật chia sẻ Internet, hay một VM cấu hình sai, làm cả LAN nhận gateway lạ.
          </p>
          <p>
            Cách chống: <b>RA Guard</b> và ND inspection trên switch (chỉ cổng nối router mới được gửi RA), tách VLAN. Trên cloud, VPC tự xử lý NDP nên ít gặp.
          </p>
        </>
      ),
      log: log.warn('rogue RA: cả LAN đổi gateway'),
    },
    () => {},
  );
  st(
    {
      title: 'Tổng kết NDP',
      note: (
        <>
          <p>
            NDP làm việc của ARP (NS/NA), của ICMP Router Discovery (RS/RA), thêm DAD và NUD, tất cả trên ICMPv6. Thay broadcast bằng multicast solicited-node
            nên chỉ đúng máy cần trả lời bị làm phiền.
          </p>
          <p>
            Thử kịch bản <b>Dual-stack</b> để xem client chọn IPv6 hay IPv4 khi server có cả hai.
          </p>
        </>
      ),
      log: log.ok('ARP → NDP: NS/NA qua multicast'),
    },
    (s) => {
      s.table = neighTable([[...R_ROW.slice(0, 2), 'REACHABLE'], [GUA_B, MAC_B, 'STALE']]);
    },
  );
}

/* ---------------- Kịch bản 4: dual-stack & Happy Eyeballs ---------------- */

function scenarioDual({ st }: Ctx) {
  const TL = (now: number, lanes: TimelineV['lanes']): TimelineV => ({ tmax: 360, now, lanes });
  const L = {
    aaaa: (to: number): Seg => ({ from: 0, to, text: 'AAAA?', tone: 'dns' }),
    a: (to: number): Seg => ({ from: 2, to, text: 'A?', tone: 'dns' }),
  };
  const lanes = (parts: { aaaa?: Seg[]; a?: Seg[]; v6?: Seg[]; v4?: Seg[] }): TimelineV['lanes'] => [
    { label: 'DNS AAAA', segs: parts.aaaa ?? [] },
    { label: 'DNS A', segs: parts.a ?? [] },
    { label: 'TCP IPv6', segs: parts.v6 ?? [] },
    { label: 'TCP IPv4', segs: parts.v4 ?? [] },
  ];
  const dns = { aaaa: [L.aaaa(20)], a: [L.a(22)] };
  const v6seg = (to: number): Seg => ({ from: 22, to, text: 'SYN v6 …', tone: 'danger', lost: true });

  st(
    {
      title: 'Dual-stack: chạy song song IPv4 và IPv6',
      note: (
        <>
          <p>
            Internet sẽ còn cả IPv4 lẫn IPv6 thêm nhiều năm. Cách chuyển đổi phổ biến nhất là <b>dual-stack</b>: máy, router, server đều có <b>cả hai</b>{' '}
            loại địa chỉ, chạy song song. Mỗi kết nối chọn một trong hai.
          </p>
          <p>
            Client ở đây có IPv4 riêng sau NAT và IPv6 global. Server <code>api.shop.vn</code> có cả bản ghi <code>A</code> và <code>AAAA</code>. Nhưng hôm
            nay đường IPv6 ở phía nhà mạng đang <b>hỏng</b> mà không ai báo. Client sẽ chọn thế nào?
          </p>
        </>
      ),
      code: 'dualstack:@connect',
      log: log.app('connect api.shop.vn:443'),
    },
    (s) => {
      s.banner = 'Dual-stack & Happy Eyeballs (đường IPv6 đang hỏng)';
      s.nodes = [
        { id: 'A', x: XA, title: 'Client', sub: 'dual-stack', tone: 'app', lines: [{ t: 'v4 192.168.1.20 (sau NAT)' }, { t: `v6 ${TMP_A}` }] },
        { id: 'R', x: XB, title: 'Router nhà / ISP', sub: 'dual-stack', tone: 'net', lines: [{ t: 'v4 WAN 198.51.100.7 (NAT)' }, { t: 'v6: chỉ định tuyến' }] },
        { id: 'S', x: XR, title: 'api.shop.vn', sub: 'dual-stack', tone: 'kernel', lines: [{ t: `A    ${SRV4}` }, { t: `AAAA ${SRV6}` }] },
      ];
      s.active = ['A'];
      s.tl = TL(0, lanes({}));
      s.table = { title: 'Danh sách địa chỉ để thử', head: ['#', 'Địa chỉ', 'Họ'], rows: [], hl: [], tone: 'app', };
    },
  );
  st(
    {
      title: 'Hỏi DNS cả AAAA và A cùng lúc',
      note: (
        <p>
          Happy Eyeballs v2 (RFC 8305) gửi truy vấn <code>AAAA</code> (IPv6) trước, ngay sau đó là <code>A</code> (IPv4), không chờ nhau. Nếu{' '}
          <code>A</code> về trước, client chờ thêm tối đa ~50 ms cho <code>AAAA</code> rồi mới bắt đầu, để có cơ hội ưu tiên IPv6.
        </p>
      ),
      code: 'dualstack:@host',
      log: [log.net('DNS → AAAA api.shop.vn'), log.net('DNS → A api.shop.vn')],
    },
    (s) => {
      s.tl = TL(2, lanes({ aaaa: [{ ...L.aaaa(20), to: 2 }], a: [] }));
    },
  );
  st(
    {
      title: 'Có 2 địa chỉ: xếp IPv6 lên trước',
      note: (
        <>
          <p>
            Cả hai câu trả lời về sau ~20 ms. Danh sách địa chỉ được sắp theo quy tắc RFC 6724: mặc định <b>IPv6 trước</b> (nếu máy có địa chỉ IPv6 global),
            rồi xen kẽ các họ địa chỉ nếu có nhiều bản ghi.
          </p>
          <p className="muted">Trên Linux có thể chỉnh thứ tự ưu tiên trong /etc/gai.conf.</p>
        </>
      ),
      code: 'dualstack:@host',
      log: [log.net(`AAAA → ${SRV6}`), log.net(`A → ${SRV4}`)],
    },
    (s) => {
      s.tl = TL(22, lanes(dns));
      s.table = { ...s.table!, rows: [['1', SRV6, 'IPv6'], ['2', SRV4, 'IPv4']], hl: [0] };
    },
  );
  st(
    {
      title: 'Thử IPv6 trước: gửi SYN',
      note: (
        <p>
          Client gửi SYN tới <code>[{SRV6}]:443</code> từ địa chỉ tạm của nó. Không có NAT: router chỉ chuyển tiếp. Đồng thời client bật một bộ đếm{' '}
          <b>250 ms</b> (connection attempt delay).
        </p>
      ),
      code: 'dualstack:@he',
      log: log.net(`SYN → [${SRV6}]:443`),
    },
    (s) => {
      s.tl = TL(30, lanes({ ...dns, v6: [{ from: 22, to: 30, text: 'SYN v6', tone: 'net' }] }));
      s.pkts = [
        {
          id: 'v6',
          x: 330,
          layers: [
            { text: `IPv6 → ${SRV6}`, tone: 'net' },
            { text: 'TCP SYN', tone: 'kernel' },
          ],
          caption: 'không NAT',
        },
      ];
    },
  );
  st(
    {
      title: 'SYN IPv6 rơi mất giữa đường',
      note: (
        <>
          <p>
            Một đoạn trong nhà mạng định tuyến IPv6 sai (tunnel hỏng, firewall chặn…). SYN bị vứt <b>im lặng</b>. Client không nhận được gì: không RST, không
            ICMP. Nó chỉ biết là "chưa có trả lời".
          </p>
          <p>
            Nếu không có Happy Eyeballs, client sẽ ngồi chờ SYN được gửi lại 1 s, 2 s, 4 s… (Linux thử khoảng 2 phút) hoặc tới khi connect timeout của app
            hết, rồi mới thử IPv4. Người dùng thấy trang "treo" mỗi lần mở.
          </p>
        </>
      ),
      log: log.warn('SYN v6 dropped (không ai báo)'),
    },
    (s) => {
      s.active = ['A', 'R'];
      s.pkts = [{ ...s.pkts[0], x: 640, lost: true, caption: 'bị vứt ở nhà mạng' }];
      s.tl = TL(150, lanes({ ...dns, v6: [v6seg(150)] }));
    },
  );
  st(
    {
      title: 'Hết 250 ms: chạy đua bằng IPv4',
      note: (
        <>
          <p>
            Sau 250 ms không có SYN-ACK, Happy Eyeballs <b>không huỷ</b> lần thử IPv6 mà mở thêm một kết nối IPv4 <b>song song</b>. Ai bắt tay xong trước
            thì thắng. Nếu IPv6 chỉ chậm chứ không hỏng, nó vẫn có thể về trước.
          </p>
        </>
      ),
      code: 'dualstack:@delay',
      log: log.os('250 ms không có SYN-ACK → thử IPv4 song song'),
    },
    (s) => {
      s.active = ['A'];
      s.pkts = [];
      s.tl = TL(272, lanes({ ...dns, v6: [v6seg(272)], v4: [{ from: 272, to: 274, text: '', tone: 'app' }] }));
      s.table = { ...s.table!, hl: [1] };
    },
  );
  st(
    {
      title: 'SYN IPv4 đi qua NAT',
      note: (
        <p>
          Gói IPv4 rời client với nguồn <code>192.168.1.20:51000</code>. Router viết lại thành <code>198.51.100.7:51000</code> và ghi vào bảng NAT (bài{' '}
          <a href="#/lesson/nat">NAT</a>). Đây chính là khác biệt: đường IPv4 cần router nhớ trạng thái, đường IPv6 thì không.
        </p>
      ),
      log: log.net(`SYN 192.168.1.20:51000 → NAT 198.51.100.7:51000 → ${SRV4}:443`),
    },
    (s) => {
      s.active = ['R'];
      s.tl = TL(292, lanes({ ...dns, v6: [v6seg(292)], v4: [{ from: 272, to: 292, text: 'SYN v4', tone: 'app' }] }));
      s.pkts = [
        {
          id: 'v4',
          x: 630,
          layers: [
            { text: `IPv4 198.51.100.7 → ${SRV4}`, tone: 'net' },
            { text: 'TCP SYN', tone: 'kernel' },
          ],
          caption: 'nguồn đã đổi bởi NAT',
        },
      ];
      s.nodes[1].lines = [{ t: 'v4 WAN 198.51.100.7 (NAT)' }, { t: 'v6: chỉ định tuyến' }, { t: 'NAT: .20:51000 ↔ WAN:51000', tone: 'dns' }];
    },
  );
  st(
    {
      title: 'IPv4 thắng sau 312 ms, huỷ lần thử IPv6',
      note: (
        <>
          <p>
            SYN-ACK IPv4 về sau 1 RTT (40 ms): kết nối <b>ESTABLISHED</b> ở ms thứ ~312. Client đóng socket IPv6 đang treo và dùng IPv4. App chỉ thấy{' '}
            <code>connect</code> chạy chậm hơn bình thường một chút, không lỗi.
          </p>
          <p>
            So với không có Happy Eyeballs: chờ hàng chục giây tới vài phút. Đây là lý do cơ chế này ra đời: để việc bật IPv6 <b>không bao giờ</b> làm trải
            nghiệm tệ hơn chỉ dùng IPv4.
          </p>
        </>
      ),
      code: 'dualstack:@connected',
      log: [log.ok(`connected IPv4 ${SRV4} sau 312 ms`), log.os('huỷ lần thử IPv6')],
    },
    (s) => {
      s.active = ['A', 'S'];
      s.pkts = [];
      s.tl = TL(
        312,
        lanes({
          ...dns,
          v6: [{ ...v6seg(312), text: 'SYN v6 … huỷ' }],
          v4: [
            { from: 272, to: 292, text: 'SYN v4', tone: 'app' },
            { from: 292, to: 312, text: 'SYN-ACK', tone: 'ok' },
          ],
        }),
      );
      s.table = { ...s.table!, rows: [['1', SRV6, 'IPv6 · huỷ'], ['2', SRV4, 'IPv4 · thắng']], hl: [1] };
    },
  );
  st(
    {
      title: 'Nhớ kết quả cho lần sau',
      note: (
        <p>
          Trình duyệt và nhiều thư viện <b>nhớ</b> họ địa chỉ nào vừa thành công cho đích này (trong vài phút), để lần sau thử IPv4 trước hoặc chạy đua ngay
          lập tức. Node (<code>autoSelectFamily</code>, mặc định từ Node 20) và Go (<code>net.Dialer</code>) chạy đua mỗi lần mà không có bộ nhớ này; socket thô của JDK hay .NET thì thử lần lượt từng địa chỉ, không chạy đua.
        </p>
      ),
      code: 'dualstack:@he',
    },
    () => {},
  );
  st(
    {
      title: 'Phía server: một socket, hai họ địa chỉ',
      note: (
        <>
          <p>
            Server nghe <code>listen(443, "::")</code> với <code>IPV6_V6ONLY = 0</code>: một socket IPv6 nhận cả kết nối IPv4. Kết nối IPv4 hiện ra dưới dạng{' '}
            <b>IPv4-mapped</b> <code>::ffff:198.51.100.7</code>. Log, rate limit, danh sách IP chặn phải hiểu được dạng này.
          </p>
        </>
      ),
      code: 'dualstack:@listen',
      log: log.app('server log: remote=::ffff:198.51.100.7'),
    },
    (s) => {
      s.active = ['S'];
      s.table = {
        title: 'Log server: địa chỉ client',
        head: ['Client', 'remote address'],
        rows: [
          ['qua IPv4', '::ffff:198.51.100.7'],
          ['qua IPv6', TMP_A],
          ['cùng máy, IPv6', '::1'],
        ],
        hl: [0],
        tone: 'kernel',
      };
    },
  );
  st(
    {
      title: 'Rate limit theo IP: với IPv6 hãy tính theo /64',
      note: (
        <>
          <p>
            Ở IPv4, một IP thường là một nhà (sau NAT). Ở IPv6, <b>mỗi nhà có cả một /64</b> (2^64 địa chỉ) và địa chỉ tạm đổi liên tục. Rate limit hay chặn
            spam theo từng địa chỉ IPv6 đầy đủ là vô dụng: kẻ xấu đổi địa chỉ mỗi request.
          </p>
          <p>
            Hãy gộp theo <b>prefix /64</b> (có khi /56 hoặc /48). Postgres: <code>set_masklen(ip::cidr, 64)</code>; Redis key{' '}
            <code>rl:2001:db8:1:12::/64</code>.
          </p>
        </>
      ),
      log: log.warn('rate limit IPv6: key theo /64, không theo /128'),
    },
    (s) => {
      s.active = [];
      s.hex = hex({
        title: 'Key rate limit = 64 bit đầu',
        cells: cells(['2001', 'db8', '1', '12', '9c3e', '71a0', '5b2f', 'd814'], (i) => (i < 4 ? 'hl' : 'muted')),
        spans: P64('dùng làm key', 'đổi liên tục, bỏ qua'),
        result: 'rl:2001:db8:1:12::/64',
        resultTone: 'dns',
        foot: ['Một người dùng = cả /64, không phải một địa chỉ'],
      });
      s.tl = null;
    },
  );
  st(
    {
      title: 'Bẫy localhost: ::1 hay 127.0.0.1?',
      note: (
        <>
          <p>
            <code>/etc/hosts</code> thường có cả <code>127.0.0.1 localhost</code> và <code>::1 localhost</code>. Từ Node 17, <code>dns.lookup</code> trả kết
            quả đúng thứ tự hệ điều hành đưa (thường <code>::1</code> trước). Server dev chỉ nghe <code>127.0.0.1</code> → client gọi{' '}
            <code>localhost:3000</code> nhận <code>ECONNREFUSED ::1:3000</code>.
          </p>
          <p>
            Sửa: cho server nghe <code>::</code> (cả hai), hoặc client gọi thẳng <code>127.0.0.1</code>. Docker cũng tương tự: cổng publish có thể chỉ bind
            IPv4.
          </p>
        </>
      ),
      log: log.warn('connect ECONNREFUSED ::1:3000'),
    },
    (s) => {
      s.hex = hex({
        title: 'localhost có hai địa chỉ',
        cells: cells(['0', '0', '0', '0', '0', '0', '0', '1'], (i) => (i < 7 ? 'gap' : 'hl')),
        result: '::1 (thử trước) · 127.0.0.1',
        resultTone: 'danger',
        foot: ['Server chỉ nghe 127.0.0.1 → gọi ::1 bị từ chối'],
      });
      s.table = {
        title: 'Server nghe gì, client gọi được gì',
        head: ['listen()', '::1', '127.0.0.1'],
        rows: [
          ['"127.0.0.1"', 'ECONNREFUSED', 'được'],
          ['"::1"', 'được', 'ECONNREFUSED'],
          ['"::" (dual)', 'được', 'được'],
        ],
        hl: [2],
        tone: 'kernel',
      };
    },
  );
  st(
    {
      title: 'Mạng chỉ có IPv6: NAT64 và DNS64',
      note: (
        <>
          <p>
            Nhiều nhà mạng di động chỉ cấp IPv6 cho điện thoại. Muốn vào server chỉ có IPv4, họ dùng <b>DNS64</b> (tự "chế" bản ghi AAAA dạng{' '}
            <code>64:ff9b::203.0.113.10</code>) và <b>NAT64</b> (gateway dịch IPv6 ↔ IPv4). App chỉ cần đừng hard-code IPv4 literal và dùng API theo tên miền.
          </p>
          <p className="muted">Apple yêu cầu app iOS chạy được trên mạng chỉ IPv6 (NAT64) từ năm 2016.</p>
        </>
      ),
    },
    (s) => {
      s.hex = hex({
        title: 'DNS64: nhúng IPv4 vào prefix 64:ff9b::/96',
        cells: cells(['64', 'ff9b', '0', '0', '0', '0', 'cb00', '710a'], (i) => (i < 2 ? 'net' : i < 6 ? 'gap' : 'hl')),
        result: '64:ff9b::203.0.113.10',
        resultTone: 'dns',
        foot: ['NAT64 gateway dịch sang IPv4 203.0.113.10'],
      });
    },
  );
  st(
    {
      title: 'Tổng kết: dual-stack và Happy Eyeballs',
      note: (
        <>
          <p>
            Dual-stack: có cả hai, chọn từng kết nối. Happy Eyeballs: thử IPv6 trước, sau 250 ms đua thêm IPv4, ai xong trước thắng. Nhờ vậy đường IPv6 hỏng chỉ
            làm chậm ~0,3 s thay vì treo hàng chục giây.
          </p>
          <p>
            Với backend: nghe <code>::</code>, chuẩn hoá <code>::ffff:</code> trong log, rate limit theo /64, kiểu cột <code>inet</code>, không chặn ICMPv6. Thử
            các kịch bản khác trong Inputs.
          </p>
        </>
      ),
      log: log.ok('IPv6 hỏng → vẫn kết nối được sau ~312 ms'),
    },
    (s) => {
      s.hex = null;
      s.tl = TL(
        312,
        lanes({
          ...dns,
          v6: [{ ...v6seg(312), text: 'SYN v6 … huỷ' }],
          v4: [
            { from: 272, to: 292, text: 'SYN v4', tone: 'app' },
            { from: 292, to: 312, text: 'SYN-ACK', tone: 'ok' },
          ],
        }),
      );
      s.table = { title: 'Danh sách địa chỉ để thử', head: ['#', 'Địa chỉ', 'Họ'], rows: [['1', SRV6, 'IPv6 · huỷ'], ['2', SRV4, 'IPv4 · thắng']], hl: [1], tone: 'app' };
      s.active = ['A', 'S'];
    },
  );
}

/* ---------------- build ---------------- */

function build(inputs: InputValues) {
  const scenario = String(inputs.scenario ?? 'slaac');
  const r = recorder<S>({ banner: '', nodes: [], active: [], pkts: [], hex: null, tl: null, table: null, table2: null });
  const ctx: Ctx = { r, st: (o, m) => r.step(o, m) };
  if (scenario === 'address') scenarioAddress(ctx);
  else if (scenario === 'ndp') scenarioNdp(ctx);
  else if (scenario === 'dual') scenarioDual(ctx);
  else scenarioSlaac(ctx);
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const KIND_STYLE: Record<CellKind, { tone: Tone; dash?: boolean; faded?: boolean }> = {
  net: { tone: 'net' },
  iid: { tone: 'app' },
  zero: { tone: 'muted' },
  gap: { tone: 'muted', dash: true, faded: true },
  hl: { tone: 'dns' },
  muted: { tone: 'muted', faded: true },
};

function HexPanel({ h, x, y, w, ht, big }: { h: HexV; x: number; y: number; w: number; ht: number; big?: boolean }) {
  const n = h.cells.length;
  const sepW = h.sep === '→' ? 18 : 12;
  const cw = (w - 32 - (n - 1) * sepW) / n;
  const maxLen = Math.max(...h.cells.map((c) => c.t.length));
  const fs = Math.min(big ? 22 : 15, (cw - 6) / (maxLen * 0.62));
  const cy = y + 40;
  const ch = big ? 46 : 38;
  const cx = (i: number) => x + 16 + i * (cw + sepW);
  const resultSize = big ? 22 : 16;
  const ry = big ? y + 150 : y + 140;
  return (
    <g className="fit-box">
      <rect className="fit-frame" x={x} y={y} width={w} height={ht} rx={10} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)', strokeWidth: 1.5 }} />
      <Label x={x + 14} y={y + 24} size={15} weight={600}>
        {h.title}
      </Label>
      {h.cells.map((c, i) => {
        const st = KIND_STYLE[c.k];
        return (
          <g key={i}>
            <rect
              x={cx(i)}
              y={cy}
              width={cw}
              height={ch}
              rx={6}
              className={`tone-${st.tone}`}
              style={{
                fill: 'var(--tone-bg)',
                stroke: 'var(--tone)',
                strokeWidth: c.k === 'hl' ? 2.5 : 1.5,
                strokeDasharray: st.dash ? '4 3' : undefined,
                opacity: st.faded ? 0.55 : 1,
              }}
            />
            <text
              x={cx(i) + cw / 2}
              y={cy + ch / 2 + fs * 0.36}
              textAnchor="middle"
              className="mono no-fit"
              fontSize={fs}
              style={{ fill: 'var(--text)', opacity: st.faded ? 0.5 : 1, fontWeight: c.k === 'hl' ? 700 : 500 }}
            >
              {c.t}
            </text>
            {i < n - 1 && (
              <text x={cx(i) + cw + sepW / 2} y={cy + ch / 2 + 5} textAnchor="middle" className="mono no-fit" fontSize={14} style={{ fill: 'var(--muted)' }}>
                {h.sep}
              </text>
            )}
          </g>
        );
      })}
      {h.spans.map((sp, i) => {
        const xa = cx(sp.a);
        const xb = cx(sp.b) + cw;
        const by = cy + ch + 8;
        return (
          <g key={i} className={`tone-${sp.tone}`}>
            <path d={`M${xa},${by} v6 H${xb} v-6`} style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 1.5 }} />
            <text x={(xa + xb) / 2} y={by + 22} textAnchor="middle" fontSize={13.5} className="tone-text" style={{ fill: 'var(--tone)' }}>
              {sp.text}
            </text>
          </g>
        );
      })}
      <Label x={x + 14} y={ry} size={resultSize} mono weight={700} tone={h.resultTone}>
        {h.result}
      </Label>
      {h.foot.map((f, i) => (
        <Label key={i} x={x + 14} y={ry + 28 + i * 20} size={13.5} tone="muted">
          {f}
        </Label>
      ))}
    </g>
  );
}

function TimelinePanel({ tl, x, y, w, ht }: { tl: TimelineV; x: number; y: number; w: number; ht: number }) {
  const lx = x + 100;
  const rw = w - 120;
  const tx = (t: number) => lx + (Math.min(t, tl.tmax) / tl.tmax) * rw;
  const rowY = (i: number) => y + 48 + i * 42;
  return (
    <g>
      <rect x={x} y={y} width={w} height={ht} rx={10} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)', strokeWidth: 1.5 }} />
      <Label x={x + 14} y={y + 24} size={15} weight={600}>
        Dòng thời gian (ms)
      </Label>
      <Label x={x + w - 14} y={y + 24} size={14} mono anchor="end" tone="danger">
        t = {tl.now} ms
      </Label>
      {tl.lanes.map((ln, i) => (
        <g key={ln.label}>
          <Label x={x + 14} y={rowY(i) + 19} size={13.5}>
            {ln.label}
          </Label>
          <line x1={lx} x2={lx + rw} y1={rowY(i) + 14} y2={rowY(i) + 14} style={{ stroke: 'var(--line-2)', strokeDasharray: '2 4' }} />
          {ln.segs.map((sg, j) => {
            const a = tx(sg.from);
            const b = Math.max(tx(sg.to), a + 3);
            return (
              <g key={j} className={`tone-${sg.tone}`}>
                <rect
                  x={a}
                  y={rowY(i) + 3}
                  width={b - a}
                  height={22}
                  rx={4}
                  style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.5, strokeDasharray: sg.lost ? '5 3' : undefined }}
                />
                {sg.text && b - a > sg.text.length * 6.5 + 6 && (
                  <text x={(a + b) / 2} y={rowY(i) + 19} textAnchor="middle" fontSize={12} className="mono" style={{ fill: 'var(--text)' }}>
                    {sg.text}
                  </text>
                )}
              </g>
            );
          })}
        </g>
      ))}
      {[0, 100, 200, 300].map((t) => (
        <g key={t}>
          <line x1={tx(t)} x2={tx(t)} y1={y + 214} y2={y + 220} style={{ stroke: 'var(--muted)' }} />
          <Label x={tx(t)} y={y + 236} size={12} anchor="middle" tone="muted" mono>
            {t}
          </Label>
        </g>
      ))}
      <line x1={tx(250 + 22)} x2={tx(250 + 22)} y1={y + 40} y2={y + 214} style={{ stroke: 'var(--c-dns)', strokeDasharray: '3 3' }} />
      <Label x={tx(272) - 4} y={y + 256} size={12.5} anchor="end" tone="dns">
        +250 ms: thử IPv4
      </Label>
      <line x1={tx(tl.now)} x2={tx(tl.now)} y1={y + 36} y2={y + 218} style={{ stroke: 'var(--c-danger)', strokeWidth: 1.5, transition: 'all var(--dur)' }} />
    </g>
  );
}

function TablePanel({ t, x, y, w, h }: { t: TableV; x: number; y: number; w: number; h: number }) {
  return (
    <Html x={x} y={y} w={w} h={h}>
      <MiniTable title={t.title} head={t.head} rows={t.rows} highlight={t.hl} tone={t.tone} empty="(chưa có)" />
    </Html>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const hasNodes = s.nodes.length > 0;
  return (
    <Stage label="Mô phỏng IPv6">
      <Label x={480} y={24} anchor="middle" size={17} weight={700}>
        {s.banner}
      </Label>
      {hasNodes ? (
        <>
          {/* LAN */}
          <line x1={CA} x2={CR} y1={BUS_Y} y2={BUS_Y} style={{ stroke: 'var(--line-2)', strokeWidth: 3 }} />
          {[CA, CB, CR].map((cx) => (
            <line key={cx} x1={cx} x2={cx} y1={190} y2={BUS_Y} style={{ stroke: 'var(--line-2)', strokeWidth: 2 }} />
          ))}
          {s.nodes.map((n) => (
            <Box key={n.id} x={n.x} y={40} w={280} h={150} title={n.title} sub={n.sub} tone={n.tone} active={s.active.includes(n.id)}>
              {n.lines.map((l, i) => (
                <text
                  key={i}
                  x={12}
                  y={60 + i * 21}
                  fontSize={11.5}
                  className={`mono ${l.tone ? `tone-${l.tone}` : ''}`}
                  style={{ fill: l.tone ? 'var(--tone)' : 'var(--text)' }}
                >
                  {l.t}
                </text>
              ))}
            </Box>
          ))}
          {s.pkts.map((p) => (
            <g key={p.id}>
              <Packet x={p.x} y={BUS_Y} layers={p.layers} caption={p.caption} />
              {p.lost && (
                <Label x={p.x} y={BUS_Y - 18} anchor="middle" size={22} tone="danger" weight={700}>
                  ✕
                </Label>
              )}
            </g>
          ))}
          {s.hex && <HexPanel h={s.hex} x={20} y={262} w={450} ht={268} />}
          {!s.hex && s.tl && <TimelinePanel tl={s.tl} x={20} y={262} w={450} ht={268} />}
          {s.table && <TablePanel t={s.table} x={490} y={262} w={450} h={268} />}
        </>
      ) : (
        <>
          {s.hex && <HexPanel h={s.hex} x={20} y={40} w={920} ht={224} big />}
          {s.table && <TablePanel t={s.table} x={20} y={278} w={450} h={252} />}
          {s.table2 && <TablePanel t={s.table2} x={490} y={278} w={450} h={252} />}
        </>
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần IPv6?</h2>
      <p>
        IPv4 có 2^32 ≈ 4,3 tỷ địa chỉ. Các khối cuối cùng được IANA cấp năm 2011, các khu vực hết dần sau đó. Internet vẫn chạy được nhờ{' '}
        <a href="#/lesson/nat">NAT</a>, thậm chí NAT hai tầng (CGNAT của nhà mạng). Cái giá: máy sau NAT không nhận được kết nối từ ngoài vào, router phải nhớ trạng
        thái từng kết nối, cổng có thể cạn, log chỉ thấy IP của cả nghìn người dùng chung. IPv6 với 128 bit trả lại mô hình ban đầu của Internet: mỗi thiết bị một
        địa chỉ định tuyến được.
      </p>
      <p>
        Ngày nay phần lớn điện thoại ở nhiều nước đã dùng IPv6, Google đo được khoảng một nửa lượng truy cập tới họ đi bằng IPv6. Là backend developer bạn sẽ gặp
        IPv6 trong log, trong cấu hình load balancer, trong Kubernetes dual-stack, dù có chủ động bật hay không.
      </p>

      <h2>Đọc địa chỉ</h2>
      <table>
        <thead>
          <tr>
            <th>Dạng</th>
            <th>Ví dụ</th>
            <th>Ghi chú</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Đầy đủ</td>
            <td>
              <code>2001:0db8:0000:0012:0000:0000:0000:0a05</code>
            </td>
            <td>8 nhóm × 4 chữ số hex</td>
          </tr>
          <tr>
            <td>Bỏ 0 đầu nhóm</td>
            <td>
              <code>2001:db8:0:12:0:0:0:a05</code>
            </td>
            <td>chỉ bỏ 0 ở đầu, không bỏ ở cuối</td>
          </tr>
          <tr>
            <td>Nén dãy 0</td>
            <td>
              <code>2001:db8:0:12::a05</code>
            </td>
            <td>dãy dài nhất, chỉ một lần, không nén 1 nhóm</td>
          </tr>
          <tr>
            <td>Có prefix</td>
            <td>
              <code>2001:db8:0:12::/64</code>
            </td>
            <td>64 bit đầu là mạng</td>
          </tr>
          <tr>
            <td>Trong URL</td>
            <td>
              <code>http://[2001:db8::a05]:8080/</code>
            </td>
            <td>bắt buộc có ngoặc vuông</td>
          </tr>
          <tr>
            <td>Link-local kèm card</td>
            <td>
              <code>fe80::1%eth0</code>
            </td>
            <td>zone id chỉ card mạng</td>
          </tr>
        </tbody>
      </table>

      <h2>Các loại địa chỉ một máy thường có</h2>
      <ul>
        <li>
          <code>::1</code>: loopback.
        </li>
        <li>
          <code>fe80::…/64</code>: link-local, luôn có trên mỗi card, dùng cho NDP và làm gateway.
        </li>
        <li>
          Một hoặc nhiều địa chỉ global <code>2xxx:…</code> (hoặc ULA <code>fdxx:…</code> nội bộ): một địa chỉ ổn định và một hoặc vài địa chỉ tạm thời.
        </li>
        <li>
          Các nhóm multicast đã tham gia: <code>ff02::1</code>, các nhóm solicited-node <code>ff02::1:ffXX:XXXX</code>.
        </li>
      </ul>
      <p>Một card có nhiều địa chỉ IPv6 cùng lúc là chuyện bình thường, không phải cấu hình sai.</p>

      <h2>SLAAC, DHCPv6 và NDP</h2>
      <table>
        <thead>
          <tr>
            <th>Việc</th>
            <th>IPv4</th>
            <th>IPv6</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Nhận địa chỉ</td>
            <td>DHCP</td>
            <td>SLAAC (RA + tự tạo), hoặc DHCPv6 nếu cờ M=1</td>
          </tr>
          <tr>
            <td>Biết gateway</td>
            <td>DHCP option router</td>
            <td>Router Advertisement (gateway là link-local)</td>
          </tr>
          <tr>
            <td>Biết DNS</td>
            <td>DHCP option</td>
            <td>RDNSS trong RA hoặc DHCPv6 stateless (cờ O)</td>
          </tr>
          <tr>
            <td>IP → MAC</td>
            <td>ARP (broadcast)</td>
            <td>NDP NS/NA (multicast solicited-node)</td>
          </tr>
          <tr>
            <td>Phát hiện trùng IP</td>
            <td>gratuitous ARP (tuỳ OS)</td>
            <td>DAD bắt buộc</td>
          </tr>
          <tr>
            <td>Phân mảnh</td>
            <td>router được phân mảnh</td>
            <td>chỉ nguồn được phân mảnh; cần ICMPv6 Packet Too Big</td>
          </tr>
          <tr>
            <td>Hết địa chỉ</td>
            <td>NAT</td>
            <td>không cần NAT (vẫn cần firewall)</td>
          </tr>
        </tbody>
      </table>
      <p className="muted">
        Giản lược trong mô phỏng: bỏ qua bước DAD cho địa chỉ global, bỏ qua MLD (giao thức máy dùng để báo switch/router nó tham gia nhóm multicast nào), và dùng
        EUI-64 để dễ minh hoạ dù hệ điều hành hiện đại mặc định dùng interface ID ngẫu nhiên ổn định (RFC 7217).
      </p>

      <h2>Happy Eyeballs</h2>
      <p>
        Vấn đề của dual-stack: nếu server có AAAA nhưng đường IPv6 hỏng, client ưu tiên IPv6 sẽ treo cho tới khi hết timeout. Happy Eyeballs (RFC 8305) giải quyết
        bằng chạy đua: hỏi AAAA và A song song, thử IPv6 trước, sau 250 ms chưa xong thì mở thêm kết nối IPv4, cái nào bắt tay xong trước thì dùng, cái còn lại huỷ.
        Trình duyệt, curl, Go (<code>net.Dialer.FallbackDelay</code>, mặc định 300 ms), Node ≥ 20 (<code>autoSelectFamily</code>) đều có cơ chế này. Một số
        HTTP client hoặc driver DB cũ thì không: chúng thử lần lượt từng địa chỉ.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>So sánh địa chỉ bằng chuỗi.</b> <code>2001:DB8::1</code>, <code>2001:db8:0:0::1</code> và <code>2001:db8::1</code> là một. Luôn parse rồi so sánh, hoặc
          chuẩn hoá trước khi lưu.
        </li>
        <li>
          <b>Cột IP quá ngắn.</b> <code>VARCHAR(15)</code> chỉ đủ IPv4. Dùng kiểu <code>inet</code> (Postgres), <code>VARBINARY(16)</code> + <code>INET6_ATON</code>{' '}
          (MySQL), hoặc ít nhất 45 ký tự.
        </li>
        <li>
          <b>Regex IP tự viết</b> trong validate, parse <code>X-Forwarded-For</code> hay tách <code>host:port</code> bằng <code>split(":")</code>. Với IPv6 thì vỡ
          ngay.
        </li>
        <li>
          <b>Chỉ nghe 0.0.0.0</b> trong khi DNS có AAAA: client IPv6 không vào được, hoặc chậm 250 ms mỗi lần nhờ Happy Eyeballs. Hoặc ngược lại, có AAAA trỏ tới LB
          không nghe IPv6.
        </li>
        <li>
          <b>Chặn toàn bộ ICMPv6</b> trên security group/firewall: mất NDP trong LAN, mất PMTUD trên Internet (request nhỏ chạy, response lớn treo).
        </li>
        <li>
          <b>Rate limit chỉ theo /128</b> dễ bị né bằng địa chỉ tạm. Có thể gộp theo /64, nhưng một prefix có thể dùng chung cho nhiều người
          hoặc kẻ lạm dụng có cả dải lớn hơn; kết hợp tài khoản, phiên và tín hiệu hành vi để tránh chặn nhầm.
        </li>
        <li>
          <b>Nghĩ "không NAT nên máy bị lộ".</b> Bảo vệ thật đến từ firewall có trạng thái, không phải từ NAT. Với IPv6 cần chính sách mặc định chặn chiều vào.
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Dual-stack trên cloud và Kubernetes.</b> AWS/GCP cho VPC dual-stack; K8s hỗ trợ <code>ipFamilyPolicy: PreferDualStack</code> cho Service. Lưu ý
          egress IPv6 của Pod không qua NAT: cần egress-only internet gateway hoặc firewall riêng.
        </li>
        <li>
          <b>IPv6-only cho hạ tầng nội bộ</b> giúp tránh cạn dải IPv4 private khi cluster lớn, các công ty lớn đã làm. Truy cập IPv4 bên ngoài qua NAT64/DNS64.
        </li>
        <li>
          <b>Log và quan sát.</b> Chuẩn hoá <code>::ffff:a.b.c.d</code> về IPv4, lưu đủ 128 bit, phân tích theo /64 hoặc /48 khi điều tra abuse.
        </li>
        <li>
          <b>Header IPv6 cố định 40 byte</b>, không checksum (TCP/UDP tự lo), tuỳ chọn nằm trong extension header. Router xử lý nhanh hơn, nhưng một số firewall
          xử lý extension header kém: thực tế gói có extension header lạ hay bị rớt.
        </li>
        <li>
          <b>MTU tối thiểu 1280</b> byte. Tunnel và VPN làm MTU nhỏ đi; nếu PMTUD bị chặn hãy đặt MSS clamping trên router.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Viết gọn 2001:0db8:0000:0000:0001:0000:0000:0001?</b> <code>2001:db8::1:0:0:1</code>; chỉ một <code>::</code>, nén dãy đầu khi hai dãy dài bằng
          nhau.
        </li>
        <li>
          <b>IPv6 thay ARP bằng gì? Khác gì?</b> NDP Neighbor Solicitation/Advertisement qua ICMPv6, gửi tới multicast solicited-node thay vì broadcast.
        </li>
        <li>
          <b>SLAAC là gì? Vì sao LAN IPv6 gần như luôn là /64?</b> Máy tự ghép prefix từ RA với interface ID 64 bit tự tạo; SLAAC cần đúng 64 bit cho phần máy.
        </li>
        <li>
          <b>IPv6 không có NAT thì có kém an toàn hơn?</b> Không, an toàn đến từ firewall có trạng thái; NAT chỉ là tác dụng phụ.
        </li>
        <li>
          <b>Server có AAAA nhưng IPv6 hỏng, người dùng bị gì?</b> Có Happy Eyeballs: chậm ~250–300 ms; không có: treo tới timeout rồi mới thử IPv4.
        </li>
        <li>
          <b>Vì sao gateway IPv6 thường là fe80::1?</b> Next hop chỉ cần cùng link; link-local không đổi khi prefix global đổi.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Địa chỉ của máy: link-local, global, temporary
ip -6 addr show            # macOS: ifconfig | grep inet6
# Route mặc định (thường "via fe80::... dev eth0")
ip -6 route
# Neighbor cache (bảng "ARP" của IPv6): REACHABLE, STALE...
ip -6 neigh

# Hỏi router ngay (cần gói ndisc6) và xem RA
rdisc6 eth0
# Bắt NDP và RA trên dây
sudo tcpdump -i eth0 -n 'icmp6 and (ip6[40] >= 133 and ip6[40] <= 136)'

# Kết nối có dùng IPv6 không?
curl -6 -sI https://www.google.com | head -1
curl -v https://example.com 2>&1 | grep -i 'connected to'
dig AAAA example.com +short
ping -6 ::1
# Socket đang nghe trên :: hay 0.0.0.0?
ss -ltn

# Python: chuẩn hoá địa chỉ
python3 -c 'import ipaddress; print(ipaddress.ip_address("2001:DB8:0:0::1"))'`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/subnet">Subnet & CIDR</a>, <a href="#/lesson/switch-arp">Switch & ARP</a>, <a href="#/lesson/dhcp">DHCP</a>,{' '}
        <a href="#/lesson/nat">NAT</a>, <a href="#/lesson/dns">DNS</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'ipv6',
  section: 'net',
  order: 113,
  stage: 1,
  level: 'Fresher',
  title: 'IPv6: địa chỉ 128 bit, SLAAC & dual-stack',
  short: 'IPv6',
  summary: 'Vì sao cần IPv6, đọc địa chỉ rút gọn, tự cấu hình bằng SLAAC, không còn NAT, và chạy song song IPv4/IPv6.',
  code: [
    { name: 'addr', lang: 'go', source: '', variants: ADDR, caption: 'Đọc, rút gọn, phân loại địa chỉ' },
    { name: 'kernel_ipv6.txt', lang: 'text', source: KERNEL, caption: 'Kernel làm gì: SLAAC, DAD, NDP' },
    { name: 'dualstack', lang: 'go', source: '', variants: DUAL, caption: 'Happy Eyeballs và server dual-stack' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'address', label: 'Đọc & rút gọn địa chỉ' },
        { value: 'slaac', label: 'SLAAC: máy tự lấy địa chỉ' },
        { value: 'ndp', label: 'NDP: tìm MAC (thay ARP)' },
        { value: 'dual', label: 'Dual-stack & Happy Eyeballs' },
      ],
      hint: 'Mỗi kịch bản minh hoạ một phần của IPv6',
    },
  ],
  defaults: { scenario: 'slaac' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'net', label: 'Prefix mạng / gói IPv6' },
    { tone: 'app', label: 'Interface ID / máy' },
    { tone: 'dns', label: 'ICMPv6 (NDP, RA) / phần đang xét' },
    { tone: 'hw', label: 'Ethernet / MAC' },
    { tone: 'danger', label: 'Gói bị mất / lỗi' },
  ],
};

export default lesson;
