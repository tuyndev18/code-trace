import type { CodeFile, InputValues, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Mover, Packet, Pill, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface LayerDef {
  num: string;
  name: string;
  sub: string;
  tone: Tone;
  /** Chỉ dùng ở góc nhìn TCP/IP: ứng với tầng OSI nào. */
  osi?: string;
  /** Tên PDU ở tầng này. */
  pdu: string;
  /** Số byte tầng này thêm vào (để hiện nhãn +x B). */
  adds: string;
}

const OSI: LayerDef[] = [
  { num: '7', name: 'Application', sub: 'HTTP · DNS · SMTP', tone: 'app', pdu: 'message', adds: '78 B' },
  { num: '6', name: 'Presentation', sub: 'mã ký tự · nén · TLS', tone: 'app', pdu: 'message', adds: '+0 B' },
  { num: '5', name: 'Session', sub: 'quản lý phiên', tone: 'app', pdu: 'message', adds: '+0 B' },
  { num: '4', name: 'Transport', sub: 'TCP · UDP (cổng)', tone: 'kernel', pdu: 'segment', adds: '+20 B' },
  { num: '3', name: 'Network', sub: 'IP · ICMP (địa chỉ IP)', tone: 'net', pdu: 'packet', adds: '+20 B' },
  { num: '2', name: 'Data link', sub: 'Ethernet · Wi-Fi (MAC)', tone: 'hw', pdu: 'frame', adds: '+18 B' },
  { num: '1', name: 'Physical', sub: 'bit · điện · sóng · ánh sáng', tone: 'hw', pdu: 'bit', adds: '+8 B' },
];

const TCPIP: LayerDef[] = [
  { num: '', name: 'Application', sub: 'HTTP · DNS · TLS', tone: 'app', osi: 'OSI 5–7', pdu: 'message', adds: '78 B' },
  { num: '', name: 'Transport', sub: 'TCP · UDP', tone: 'kernel', osi: 'OSI 4', pdu: 'segment', adds: '+20 B' },
  { num: '', name: 'Internet', sub: 'IP · ICMP', tone: 'net', osi: 'OSI 3', pdu: 'packet', adds: '+20 B' },
  { num: '', name: 'Link', sub: 'Ethernet · Wi-Fi · cáp', tone: 'hw', osi: 'OSI 1–2', pdu: 'frame', adds: '+26 B' },
];

type BlockId = 'pre' | 'eth' | 'eth2' | 'ip' | 'tcp' | 'data' | 'fcs';
interface Block {
  id: BlockId;
  label: string;
  size: number;
  tone: Tone;
}

interface Detail {
  title: string;
  tone: Tone;
  resp: string;
  fields: [string, string][];
  /** Chỉ số field cần tô đậm. */
  hl?: number[];
}

type Where = 'sender' | 'wire1' | 'router' | 'wire2' | 'receiver';

interface S {
  send: number[];
  recv: number[];
  sendDone: number[];
  recvDone: number[];
  blocks: Block[];
  pdu: string;
  where: Where;
  detail: Detail | null;
  map: boolean;
}

const ORDER: BlockId[] = ['pre', 'eth', 'eth2', 'ip', 'tcp', 'data', 'fcs'];
const BW: Record<BlockId, number> = { pre: 48, eth: 62, eth2: 62, ip: 62, tcp: 62, data: 120, fcs: 46 };

const B: Record<BlockId, Block> = {
  pre: { id: 'pre', label: 'PRE', size: 8, tone: 'muted' },
  eth: { id: 'eth', label: 'ETH', size: 14, tone: 'hw' },
  eth2: { id: 'eth2', label: "ETH'", size: 14, tone: 'hw' },
  ip: { id: 'ip', label: 'IP', size: 20, tone: 'net' },
  tcp: { id: 'tcp', label: 'TCP', size: 20, tone: 'kernel' },
  data: { id: 'data', label: 'HTTP', size: 78, tone: 'app' },
  fcs: { id: 'fcs', label: 'FCS', size: 4, tone: 'hw' },
};
const blocks = (...ids: BlockId[]) => ids.map((i) => ({ ...B[i] }));

const C_IP = '198.51.100.7';
const S_IP = '203.0.113.10';

const CODE: CodeFile['variants'] = {
  go: {
    file: 'encap.go',
    source: `// encap.go: mỗi tầng bọc thêm phần đầu (header) của mình «header»
func send(httpMsg string) { «send»
	data := []byte(httpMsg) // L7 (+L6, L5): 78 B «data»
	seg := append(tcpHeader(52344, 80, 1, 1, "PA"), «tcp»
		data...) // L4: +20 B (sport, dport, seq, ack, flags) «tcp»
	pkt := append(ipHeader("198.51.100.7", "203.0.113.10", «ip»
		6, 64), seg...) // L3: +20 B (proto 6, ttl 64) «ip»
	frame := append(ethHeader(macRouter, macMe, «eth»
		0x0800), pkt...) // ethertype 0x0800 = IPv4 «eth»
	frame = binary.LittleEndian.AppendUint32(frame, crc32.ChecksumIEEE(frame)) // L2: +14 B, +4 B FCS «fcs»
	nic.Transmit(append(preamble, frame...)) // L1: thành tín hiệu «phy»
}

func routerForward(frame []byte) { «router»
	pkt := stripEth(frame) // bóc L2 «router»
	pkt.TTL--              // chỉ đọc tới L3 «router»
	nextHop := route(pkt.Dst) «router»
	nic2.Transmit(append(ethHeader(mac(nextHop), macR2, 0x0800), pkt.Bytes()...)) «rewrap»
}

func receive(frame Frame) {
	if frame.DstMAC != macMe || badCRC(frame) { drop(); return } // L2 «l2»
	pkt := frame.Payload() // ethertype 0x0800 → IP «l2»
	if pkt.Dst != myIP { drop(); return } // L3 «l3»
	seg := pkt.Payload() // proto 6 → TCP «l3»
	sock := findSocket(pkt.Src, seg.SPort, pkt.Dst, seg.DPort) // L4 «l4»
	sock.RecvBuf.Write(seg.Payload) // app gọi read() «l4,deliver»
}
`,
  },
  node: {
    file: 'encap.ts',
    source: `// encap.ts: mỗi tầng bọc thêm phần đầu (header) của mình «header»
function send(httpMsg: string): void { «send»
  const data = Buffer.from(httpMsg, "utf8"); // L7 (+L6, L5): 78 B «data»
  const seg = Buffer.concat([tcpHeader({ sport: 52344, dport: 80, «tcp»
    seq: 1, ack: 1, flags: "PA" }), data]); // L4: +20 B «tcp»
  const pkt = Buffer.concat([ipHeader({ src: "198.51.100.7", dst: "203.0.113.10", «ip»
    proto: 6, ttl: 64 }), seg]); // L3: +20 B «ip»
  let frame = Buffer.concat([ethHeader({ dst: MAC_ROUTER, src: MAC_ME, «eth»
    ethertype: 0x0800 }), pkt]); «eth»
  frame = Buffer.concat([frame, crc32(frame)]); // L2: +14 B, +4 B FCS «fcs»
  nic.transmit(Buffer.concat([PREAMBLE, frame])); // L1: thành tín hiệu «phy»
}

function routerForward(frame: Buffer): void { «router»
  const pkt = stripEth(frame); // bóc L2 «router»
  pkt.ttl -= 1; const nextHop = route(pkt.dst); // chỉ đọc tới L3 «router»
  nic2.transmit(Buffer.concat([ethHeader({ dst: mac(nextHop), src: MAC_R2 }), pkt.bytes()])); «rewrap»
}

function receive(frame: Frame): void {
  if (frame.dstMac !== MAC_ME || badCrc(frame)) return drop(); // L2 «l2»
  const pkt = frame.payload; // ethertype 0x0800 → IP «l2»
  if (pkt.dst !== MY_IP) return drop(); // L3 «l3»
  const seg = pkt.payload; // proto 6 → TCP «l3»
  const sock = findSocket(pkt.src, seg.sport, pkt.dst, seg.dport); // L4 «l4»
  sock.recvBuffer.push(seg.payload); // app gọi read() «l4,deliver»
}
`,
  },
  java: {
    file: 'Encap.java',
    source: `// Encap.java: mỗi tầng bọc thêm phần đầu (header) của mình «header»
void send(String httpMsg) { «send»
  byte[] data = httpMsg.getBytes(StandardCharsets.UTF_8); // L7 (+L6, L5): 78 B «data»
  byte[] seg = concat(tcpHeader(52344, 80, 1, 1, "PA"), «tcp»
      data); // L4: +20 B (sport, dport, seq, ack, flags) «tcp»
  byte[] pkt = concat(ipHeader("198.51.100.7", "203.0.113.10", «ip»
      6, 64), seg); // L3: +20 B (proto 6, ttl 64) «ip»
  byte[] frame = concat(ethHeader(MAC_ROUTER, MAC_ME, «eth»
      0x0800), pkt); // ethertype 0x0800 = IPv4 «eth»
  frame = concat(frame, crc32(frame)); // L2: +14 B, +4 B FCS «fcs»
  nic.transmit(concat(PREAMBLE, frame)); // L1: thành tín hiệu «phy»
}

void routerForward(byte[] frame) { «router»
  IpPacket pkt = stripEth(frame); // bóc L2 «router»
  pkt.ttl--; InetAddress nextHop = route(pkt.dst); // chỉ đọc tới L3 «router»
  nic2.transmit(concat(ethHeader(mac(nextHop), MAC_R2, 0x0800), pkt.bytes())); «rewrap»
}

void receive(Frame frame) {
  if (!frame.dstMac().equals(MAC_ME) || badCrc(frame)) { drop(); return; } // L2 «l2»
  IpPacket pkt = frame.payload(); // ethertype 0x0800 → IP «l2»
  if (!pkt.dst.equals(MY_IP)) { drop(); return; } // L3 «l3»
  TcpSegment seg = pkt.payload(); // proto 6 → TCP «l3»
  Sock sock = findSocket(pkt.src, seg.sport, pkt.dst, seg.dport); // L4 «l4»
  sock.recvBuffer().put(seg.payload()); // app gọi read() «l4,deliver»
}
`,
  },
  csharp: {
    file: 'Encap.cs',
    source: `// Encap.cs: mỗi tầng bọc thêm phần đầu (header) của mình «header»
void Send(string httpMsg) «send»
{
    byte[] data = Encoding.UTF8.GetBytes(httpMsg); // L7 (+L6, L5): 78 B «data»
    byte[] seg = [.. TcpHeader(sport: 52344, dport: 80, «tcp»
        seq: 1, ack: 1, flags: "PA"), .. data]; // L4: +20 B «tcp»
    byte[] pkt = [.. IpHeader(src: "198.51.100.7", dst: "203.0.113.10", «ip»
        proto: 6, ttl: 64), .. seg]; // L3: +20 B «ip»
    byte[] frame = [.. EthHeader(dst: MacRouter, src: MacMe, «eth»
        ethertype: 0x0800), .. pkt]; «eth»
    frame = [.. frame, .. Crc32.Hash(frame)]; // L2: +14 B, +4 B FCS «fcs»
    nic.Transmit([.. Preamble, .. frame]); // L1: thành tín hiệu «phy»
}

void RouterForward(byte[] frame) «router»
{
    var pkt = StripEth(frame); // bóc L2 «router»
    pkt.Ttl--; var nextHop = Route(pkt.Dst); // chỉ đọc tới L3 «router»
    nic2.Transmit([.. EthHeader(dst: Mac(nextHop), src: MacR2), .. pkt.Bytes]); «rewrap»
}

void Receive(Frame frame)
{
    if (frame.DstMac != MacMe || BadCrc(frame)) { Drop(); return; } // L2 «l2»
    var pkt = frame.Payload; // ethertype 0x0800 → IP «l2»
    if (!pkt.Dst.Equals(MyIp)) { Drop(); return; } // L3 «l3»
    var seg = pkt.Payload; // proto 6 → TCP «l3»
    var sock = FindSocket(pkt.Src, seg.SPort, pkt.Dst, seg.DPort); // L4 «l4»
    sock.RecvBuffer.Write(seg.Payload); // app gọi read() «l4,deliver»
}
`,
  },
  rust: {
    file: 'encap.rs',
    source: `// encap.rs: mỗi tầng bọc thêm phần đầu (header) của mình «header»
fn send(http_msg: &str) { «send»
    let data = http_msg.as_bytes(); // L7 (+L6, L5): 78 B «data»
    let seg = [&tcp_header(52344, 80, 1, 1, "PA")[..], «tcp»
        data].concat(); // L4: +20 B (sport, dport, seq, ack, flags) «tcp»
    let pkt = [&ip_header("198.51.100.7", "203.0.113.10", 6, 64)[..], «ip»
        &seg].concat(); // L3: +20 B (proto 6, ttl 64) «ip»
    let mut frame = [&eth_header(MAC_ROUTER, MAC_ME, 0x0800)[..], «eth»
        &pkt].concat(); «eth»
    frame.extend(crc32fast::hash(&frame).to_le_bytes()); // L2: +14 B, +4 B FCS «fcs»
    nic().transmit(&[PREAMBLE, &frame].concat()); // L1: thành tín hiệu «phy»
}

fn router_forward(frame: &[u8]) { «router»
    let mut pkt = strip_eth(frame); // bóc L2 «router»
    pkt.ttl -= 1; let next_hop = route(pkt.dst); // chỉ đọc tới L3 «router»
    nic2().transmit(&[&eth_header(mac(next_hop), MAC_R2, 0x0800)[..], pkt.bytes()].concat()); «rewrap»
}

fn receive(frame: Frame) -> Option<()> {
    if frame.dst_mac != MAC_ME || bad_crc(&frame) { return drop_frame(); } // L2 «l2»
    let pkt = frame.payload(); // ethertype 0x0800 → IP «l2»
    if pkt.dst != MY_IP { return drop_frame(); } // L3 «l3»
    let seg = pkt.payload(); // proto 6 → TCP «l3»
    let sock = find_socket(pkt.src, seg.sport, pkt.dst, seg.dport)?; // L4 «l4»
    sock.recv_buffer.extend(seg.payload()); // app gọi read() «l4,deliver»
    Some(())
}
`,
  },
};

const DUMP = `# tcpdump -e -n -i eth0 'tcp port 80'   (chụp ở máy gửi, rút gọn)
10:42:01.120 aa:bb:cc:11:22:33 > 00:1a:2b:3c:4d:5e,
  ethertype IPv4 (0x0800), length 132:
  198.51.100.7.52344 > 203.0.113.10.80: Flags [P.], seq 1:79, ack 1, length 78
# 132 = 14 (ETH) + 20 (IP) + 20 (TCP) + 78 (HTTP)
# FCS 4 B và preamble 8 B do card mạng tự thêm/bỏ, tcpdump không thấy

# Cùng gói đó, chụp ở server (sau router):
10:42:01.141 00:1a:2b:99:88:77 > 52:54:00:ab:cd:ef,
  ethertype IPv4 (0x0800), length 132:
  198.51.100.7.52344 > 203.0.113.10.80: Flags [P.], seq 1:79, ack 1, length 78
# MAC đổi ở mỗi chặng; IP và cổng giữ nguyên. TTL 64 → 63.
`;

function build(inputs: InputValues) {
  const osi = String(inputs.view ?? 'osi') !== 'tcpip';
  const L = osi ? OSI : TCPIP;
  const n = L.length;
  const r = recorder<S>({
    send: [],
    recv: [],
    sendDone: [],
    recvDone: [],
    blocks: [],
    pdu: '',
    where: 'sender',
    detail: null,
    map: false,
  });
  const s = r.state;
  const modelName = osi ? 'OSI (7 tầng)' : 'TCP/IP (4 tầng)';

  /* ---------- Mở đầu ---------- */
  r.step({
    title: `Gửi một request HTTP qua mô hình ${modelName}`,
    note: (
      <>
        <p>
          Trình duyệt trên máy bạn muốn gửi <code>GET /api/cart</code> tới server <code>{S_IP}</code>. Giữa hai app là card mạng, cáp,
          router, rồi lại card mạng. Nếu một chương trình phải tự lo hết (tín hiệu điện, địa chỉ MAC, định tuyến, gửi lại khi mất gói…)
          thì không ai viết nổi.
        </p>
        <p>
          Giải pháp là <b>chia tầng</b>: mỗi tầng chỉ làm một việc và chỉ "nói chuyện" với tầng ngay trên và ngay dưới nó. Bên gửi đi{' '}
          <b>từ trên xuống</b>, mỗi tầng bọc thêm header của mình (<b>đóng gói</b>, encapsulation). Bên nhận đi <b>từ dưới lên</b>, mỗi
          tầng bóc đúng header của mình ra (<b>decapsulation</b>).
        </p>
      </>
    ),
    code: 'encap:@send',
    log: log.app('browser: GET /api/cart'),
  }, () => {
    s.detail = {
      title: 'Vì sao chia tầng?',
      tone: 'muted',
      resp: 'Đổi một tầng mà không phải sửa các tầng khác.',
      fields: [
        ['Wi-Fi → cáp quang', 'HTTP không cần biết'],
        ['IPv4 → IPv6', 'TCP gần như không đổi'],
        ['TCP → QUIC', 'Ethernet không cần biết'],
        ['App mới', 'dùng lại TCP/IP sẵn có'],
      ],
    };
  });

  r.step(
    {
      title: 'OSI 7 tầng và TCP/IP 4 tầng',
      note: (
        <>
          <p>
            <b>OSI</b> là mô hình lý thuyết 7 tầng, rất hữu ích để <i>gọi tên</i> vấn đề ("lỗi tầng 2", "load balancer tầng 7").{' '}
            <b>TCP/IP</b> là mô hình mà Internet thật sự chạy: gộp 3 tầng trên của OSI thành <b>Application</b>, gộp 2 tầng dưới thành{' '}
            <b>Link</b>.
          </p>
          <p>
            Lý do gộp: trong thực tế, việc của Presentation (mã hoá, nén) và Session (phiên) do chính ứng dụng hoặc thư viện TLS làm,
            không có tầng riêng trong kernel. Bạn đang xem góc nhìn <b>{modelName}</b>; đổi trong tab Inputs để so sánh.
          </p>
        </>
      ),
      code: 'encap:@header',
    },
    () => {
      s.map = true;
      s.detail = null;
    },
  );

  /* ---------- Bên gửi: đi xuống ---------- */
  const sendLayer = (i: number) => {
    s.send = [i];
    s.sendDone.push(i);
  };

  r.step(
    {
      title: osi ? 'Tầng 7 Application: tạo nội dung' : 'Application: tạo nội dung',
      note: (
        <>
          <p>
            Trách nhiệm: tạo ra dữ liệu <b>có nghĩa với ứng dụng</b>. Ở đây là 78 byte văn bản HTTP: method, đường dẫn, header{' '}
            <code>Host</code>. Tầng này không biết gì về cổng, IP hay cáp mạng.
          </p>
          <p>
            Đơn vị dữ liệu (PDU) ở tầng này thường gọi là <b>message</b>. Code của bạn (Express, Django, Spring…) sống ở đây.
            {!osi && ' Ở TCP/IP, việc mã hoá ký tự, nén và TLS cũng thuộc tầng này.'}
          </p>
        </>
      ),
      code: 'encap:@data',
      log: log.app('data = 78 B'),
    },
    () => {
      s.map = false;
      sendLayer(0);
      s.blocks = blocks('data');
      s.pdu = 'message';
      s.detail = {
        title: 'HTTP request · 78 byte',
        tone: 'app',
        resp: 'Trách nhiệm: nội dung mà hai ứng dụng hiểu với nhau.',
        fields: [
          ['method', 'GET'],
          ['path', '/api/cart'],
          ['Host', 'shop.vn'],
          ['version', 'HTTP/1.1'],
        ],
      };
    },
  );

  if (osi) {
    r.step(
      {
        title: 'Tầng 6 Presentation: định dạng & mã hoá',
        note: (
          <>
            <p>
              Trách nhiệm theo OSI: thống nhất <b>cách biểu diễn</b> dữ liệu (UTF-8, JSON, nén gzip) và <b>mã hoá</b>. Với HTTP thường,
              tầng này không thêm byte nào.
            </p>
            <p>
              Nếu là HTTPS, đây là chỗ TLS mã hoá dữ liệu: thêm 5 byte header record và khoảng 16 byte tag xác thực. Trong thực tế TLS là
              một thư viện chạy trong tiến trình của bạn (OpenSSL, BoringSSL), không phải một tầng của kernel.
            </p>
          </>
        ),
        code: 'encap:@data',
      },
      () => {
        sendLayer(1);
        s.detail = {
          title: 'Presentation · thêm 0 byte',
          tone: 'app',
          resp: 'Trách nhiệm: biểu diễn dữ liệu sao cho hai bên hiểu giống nhau.',
          fields: [
            ['mã ký tự', 'UTF-8'],
            ['nén', 'gzip (nếu có)'],
            ['mã hoá', 'TLS (nếu HTTPS)'],
            ['HTTP thường', '+0 B'],
          ],
          hl: [3],
        };
      },
    );
    r.step(
      {
        title: 'Tầng 5 Session: quản lý phiên',
        note: (
          <>
            <p>
              Trách nhiệm theo OSI: mở, duy trì, đóng một <b>phiên</b> trao đổi giữa hai ứng dụng. Ngày nay việc này nằm rải rác: cookie và
              session id trong HTTP, keep-alive, TLS session resumption, stream của HTTP/2.
            </p>
            <p className="muted">
              Vì không có header riêng nào cho tầng 5 và 6 trên dây, mô hình TCP/IP gộp chúng vào Application.
            </p>
          </>
        ),
        code: 'encap:@data',
      },
      () => {
        sendLayer(2);
        s.detail = {
          title: 'Session · thêm 0 byte',
          tone: 'app',
          resp: 'Trách nhiệm: phiên làm việc giữa hai ứng dụng.',
          fields: [
            ['phiên đăng nhập', 'cookie, token'],
            ['dùng lại kết nối', 'keep-alive'],
            ['nối lại TLS', 'session ticket'],
            ['header riêng', 'không có'],
          ],
          hl: [3],
        };
      },
    );
  }

  const iT = osi ? 3 : 1;
  const iN = osi ? 4 : 2;
  r.step(
    {
      title: `${osi ? 'Tầng 4 ' : ''}Transport: thêm header TCP (20 B)`,
      note: (
        <>
          <p>
            <code>write()</code> đưa 78 byte vào kernel. TCP thêm <b>20 byte</b> header. Trách nhiệm của tầng này:{' '}
            <b>đưa dữ liệu tới đúng tiến trình</b> (nhờ số cổng) và, với TCP, đảm bảo <b>đủ và đúng thứ tự</b> (nhờ seq/ack, gửi lại).
          </p>
          <p>
            PDU bây giờ là <b>segment</b> (với UDP gọi là <b>datagram</b>, header chỉ 8 byte). Nếu dữ liệu lớn hơn MSS (thường 1460 byte),
            TCP cắt thành nhiều segment, mỗi segment có header riêng. Xem <a href="#/lesson/tcp-udp">TCP vs UDP</a>.
          </p>
          <p className="muted">
            Đơn giản hoá: bài dùng header TCP tối thiểu 20 byte cho dễ cộng. Linux thật thường gửi 32 byte vì có option timestamps.
          </p>
        </>
      ),
      code: 'encap:@tcp',
      log: log.os('TCP: +20 B header → segment 98 B'),
    },
    () => {
      if (osi) s.send = [iT];
      sendLayer(iT);
      s.blocks = blocks('tcp', 'data');
      s.pdu = 'segment';
      s.detail = {
        title: 'TCP header · 20 byte (tối thiểu)',
        tone: 'kernel',
        resp: 'Trách nhiệm: tiến trình ↔ tiến trình, tin cậy, đúng thứ tự.',
        fields: [
          ['cổng nguồn', '52344'],
          ['cổng đích', '80'],
          ['seq', '1'],
          ['ack', '1'],
          ['flags', 'PSH, ACK'],
          ['window', '64240'],
          ['checksum', '0x3a1f'],
          ['options', '0–40 B'],
        ],
        hl: [0, 1],
      };
    },
  );

  r.step(
    {
      title: `${osi ? 'Tầng 3 Network' : 'Internet'}: thêm header IP (20 B)`,
      note: (
        <>
          <p>
            IP thêm <b>20 byte</b>: địa chỉ IP nguồn và đích, <b>TTL</b>, và trường <b>protocol = 6</b> để bên nhận biết bên trong là TCP.
            Trách nhiệm: đưa gói <b>từ máy này tới máy kia</b> qua nhiều mạng, chọn đường đi. IP <i>không</i> hứa giao tới nơi.
          </p>
          <p>
            PDU bây giờ là <b>packet</b> (98 + 20 = 118 byte). Kernel tra bảng định tuyến: đích không nằm trong mạng nội bộ nên gửi cho{' '}
            <b>default gateway</b>, tức router. (Bài <a href="#/lesson/routing">Định tuyến</a>.)
          </p>
        </>
      ),
      code: 'encap:@ip',
      log: log.net(`IP ${C_IP} → ${S_IP}, proto=6, ttl=64`),
    },
    () => {
      sendLayer(iN);
      s.blocks = blocks('ip', 'tcp', 'data');
      s.pdu = 'packet';
      s.detail = {
        title: 'IPv4 header · 20 byte',
        tone: 'net',
        resp: 'Trách nhiệm: máy ↔ máy, qua nhiều mạng (định tuyến).',
        fields: [
          ['IP nguồn', C_IP],
          ['IP đích', S_IP],
          ['TTL', '64'],
          ['protocol', '6 (TCP)'],
          ['total length', '118'],
          ['checksum', 'của header'],
        ],
        hl: [0, 1, 3],
      };
    },
  );

  const ethDetail: Detail = {
    title: 'Ethernet · 14 B đầu + 4 B đuôi',
    tone: 'hw',
    resp: 'Trách nhiệm: chuyển frame tới máy kế bên trong cùng mạng LAN.',
    fields: [
      ['MAC đích', '00:1a:2b:3c:4d:5e'],
      ['MAC nguồn', 'aa:bb:cc:11:22:33'],
      ['EtherType', '0x0800 (IPv4)'],
      ['FCS (đuôi)', 'CRC-32, 4 B'],
    ],
    hl: [0, 2],
  };
  const phyDetail: Detail = {
    title: 'Trên dây · preamble 8 B + khoảng nghỉ 12 B',
    tone: 'hw',
    resp: 'Trách nhiệm: biến bit thành tín hiệu điện / sóng / ánh sáng.',
    fields: [
      ['preamble + SFD', '8 B (đồng bộ nhịp)'],
      ['khoảng nghỉ (IFG)', '12 B'],
      ['frame', '136 B = 1088 bit'],
      ['ở 1 Gbit/s', '≈ 1,1 µs'],
    ],
  };

  if (osi) {
    r.step(
      {
        title: 'Tầng 2 Data link: thêm Ethernet (14 B + 4 B)',
        note: (
          <>
            <p>
              Ethernet thêm <b>14 byte đầu</b> (MAC đích, MAC nguồn, EtherType) và <b>4 byte đuôi</b> FCS (CRC-32 để phát hiện bit hỏng).
              MAC đích là của <b>router</b>, không phải của server: tầng 2 chỉ lo <b>một chặng</b> trong mạng LAN. Kernel biết MAC của router
              nhờ ARP (bài <a href="#/lesson/switch-arp">Switch & ARP</a>).
            </p>
            <p>
              PDU bây giờ là <b>frame</b>: 14 + 118 + 4 = 136 byte. Để ý: IP đích (server) và MAC đích (router) chỉ tới hai máy khác nhau.
              Đó chính là khác biệt giữa tầng 3 và tầng 2.
            </p>
          </>
        ),
        code: 'encap:@eth,@fcs',
        log: log.net('ETH dst=router MAC, type=0x0800, +FCS'),
      },
      () => {
        sendLayer(5);
        s.blocks = blocks('eth', 'ip', 'tcp', 'data', 'fcs');
        s.pdu = 'frame';
        s.detail = ethDetail;
      },
    );
    r.step(
      {
        title: 'Tầng 1 Physical: biến thành tín hiệu',
        note: (
          <>
            <p>
              Card mạng thêm <b>preamble</b> (8 byte 1010… để bên nhận bắt nhịp) rồi biến từng bit thành điện áp trên cáp đồng, xung ánh
              sáng trên cáp quang, hoặc sóng radio (Wi-Fi). Tầng 1 không hiểu "header" là gì: nó chỉ thấy một dòng bit.
            </p>
            <p className="muted">Sau mỗi frame còn có 12 byte "khoảng nghỉ" bắt buộc trước khi gửi frame tiếp theo.</p>
          </>
        ),
        code: 'encap:@phy',
        log: log.net('NIC: 8 B preamble + 136 B frame → 1152 bit'),
      },
      () => {
        sendLayer(6);
        s.blocks = blocks('pre', 'eth', 'ip', 'tcp', 'data', 'fcs');
        s.pdu = 'bit';
        s.detail = phyDetail;
      },
    );
  } else {
    r.step(
      {
        title: 'Link: thêm Ethernet rồi biến thành tín hiệu',
        note: (
          <>
            <p>
              Tầng Link gộp việc của OSI tầng 2 và 1. Ethernet thêm <b>14 byte đầu</b> (MAC đích, MAC nguồn, EtherType = 0x0800) và{' '}
              <b>4 byte đuôi</b> FCS để phát hiện bit hỏng. MAC đích là của <b>router</b>: tầng này chỉ lo <b>một chặng</b>. Kernel biết MAC
              router nhờ ARP (bài <a href="#/lesson/switch-arp">Switch & ARP</a>).
            </p>
            <p>
              Card mạng thêm 8 byte <b>preamble</b> rồi đẩy từng bit ra cáp hoặc sóng Wi-Fi. PDU bây giờ là <b>frame</b> (136 byte), trên
              dây chỉ còn là một dòng bit.
            </p>
          </>
        ),
        code: 'encap:@eth,@fcs,@phy',
        log: log.net('ETH dst=router MAC, +FCS, +preamble → NIC'),
      },
      () => {
        sendLayer(3);
        s.blocks = blocks('pre', 'eth', 'ip', 'tcp', 'data', 'fcs');
        s.pdu = 'frame';
        s.detail = ethDetail;
      },
    );
  }

  /* ---------- Trên dây ---------- */
  r.step(
    {
      title: 'Trên dây: búp bê Nga nhiều lớp',
      note: (
        <>
          <p>
            Frame rời máy bạn. Nhìn lại cấu trúc: <b>Ethernet</b> bọc <b>IP</b>, IP bọc <b>TCP</b>, TCP bọc <b>HTTP</b>. Mỗi lớp ngoài coi lớp
            trong chỉ là "dữ liệu" (payload), không cần hiểu nó.
          </p>
          <p>
            Bên trong mỗi header luôn có một trường cho biết <b>lớp bên trong là gì</b>: EtherType 0x0800 → IPv4, protocol 6 → TCP, cổng 80
            → HTTP. Nhờ vậy bên nhận biết phải bóc tiếp bằng cách nào.
          </p>
        </>
      ),
      code: 'tcpdump.txt:2-5',
      log: log.net('tx 136 B frame'),
    },
    () => {
      s.send = [];
      s.where = 'wire1';
      s.detail = {
        title: 'Trường "lớp trong là gì"',
        tone: 'muted',
        resp: 'Mỗi header chỉ đường cho bước bóc tiếp theo ở bên nhận.',
        fields: [
          ['Ethernet', 'EtherType 0x0800 → IPv4'],
          ['IP', 'protocol 6 → TCP'],
          ['TCP', 'cổng đích 80 → web server'],
          ['HTTP', 'Content-Type → JSON, HTML…'],
        ],
      };
    },
  );

  r.step(
    {
      title: 'Chi phí header: 58 B cho 78 B dữ liệu',
      note: (
        <>
          <p>
            Thanh màu dưới khối PDU vẽ <b>đúng tỉ lệ byte</b>. Với request nhỏ này, header (ETH 14 + IP 20 + TCP 20 + FCS 4 = 58 byte)
            chiếm <b>43%</b> frame. Thêm preamble và khoảng nghỉ thì còn nhiều hơn.
          </p>
          <p>
            Với gói đầy (1460 byte dữ liệu), 58 byte header chỉ còn khoảng <b>4%</b>. Đây là lý do gửi nhiều mẩu nhỏ lẻ tẻ thì tốn băng
            thông, và vì sao có các kỹ thuật gom gói như Nagle hay batching.
          </p>
        </>
      ),
      code: 'tcpdump.txt:5-6',
    },
    () => {
      s.detail = {
        title: 'Kích thước header thường gặp',
        tone: 'muted',
        resp: 'Tổng header của frame này: 14 + 20 + 20 + 4 = 58 byte.',
        fields: [
          ['Ethernet', '14 B + 4 B FCS'],
          ['IPv4', '20 B (tối đa 60)'],
          ['IPv6', '40 B'],
          ['TCP', '20 B (tối đa 60)'],
          ['UDP', '8 B'],
          ['MTU Ethernet', '1500 B'],
        ],
        hl: [0, 1, 3],
      };
    },
  );

  /* ---------- Router ---------- */
  r.step(
    {
      title: 'Router: bóc tới tầng 3 rồi dừng',
      note: (
        <>
          <p>
            Router nhận frame, thấy MAC đích là của mình, kiểm tra FCS, rồi <b>bóc lớp Ethernet</b>. Nó đọc <b>IP đích</b>, tra bảng định
            tuyến, giảm <b>TTL</b> từ 64 xuống 63 (và tính lại checksum IP).
          </p>
          <p>
            Router <b>không mở</b> header TCP hay dữ liệu HTTP: đó là việc của máy đích. Đây là ý nghĩa của "thiết bị tầng 3". Switch thì
            chỉ đọc tới tầng 2 (MAC); load balancer tầng 7 thì đọc tới HTTP.
          </p>
        </>
      ),
      code: 'encap:@router',
      log: log.net('router: strip ETH, TTL 64→63, route → 203.0.113.0/24'),
    },
    () => {
      s.where = 'router';
      s.blocks = blocks('ip', 'tcp', 'data');
      s.pdu = 'packet';
      s.detail = {
        title: 'Router xử lý gói',
        tone: 'net',
        resp: 'Chỉ dùng thông tin tầng 3 để chọn chặng kế tiếp.',
        fields: [
          ['MAC đích', 'của router → nhận'],
          ['IP đích', S_IP],
          ['TTL', '64 → 63'],
          ['chặng kế', 'cổng eth1'],
          ['TCP, HTTP', 'không đụng tới'],
        ],
        hl: [1, 2],
      };
    },
  );

  r.step(
    {
      title: 'Router bọc Ethernet mới cho chặng kế tiếp',
      note: (
        <>
          <p>
            Router bọc gói IP trong một <b>header Ethernet mới</b>: MAC nguồn là của router (cổng phía server), MAC đích là của server. FCS
            cũng được tính lại. Gói IP bên trong giữ nguyên địa chỉ (chỉ TTL đổi).
          </p>
          <p>
            Quy tắc dễ nhớ: <b>MAC đổi ở mỗi chặng, IP giữ nguyên từ đầu tới cuối</b> (trừ khi đi qua NAT, xem bài{' '}
            <a href="#/lesson/nat">NAT</a>).
          </p>
        </>
      ),
      code: 'encap:@rewrap',
      log: log.net('router tx: ETH 00:1a:2b:99:88:77 → 52:54:00:ab:cd:ef'),
    },
    () => {
      s.where = 'wire2';
      s.blocks = blocks('pre', 'eth2', 'ip', 'tcp', 'data', 'fcs');
      s.pdu = 'frame';
      s.detail = {
        title: "Ethernet mới (ETH') · 14 B + 4 B",
        tone: 'hw',
        resp: 'Header tầng 2 chỉ sống trong một chặng.',
        fields: [
          ['MAC đích', '52:54:00:ab:cd:ef'],
          ['MAC nguồn', '00:1a:2b:99:88:77'],
          ['EtherType', '0x0800 (IPv4)'],
          ['FCS', 'tính lại'],
        ],
        hl: [0, 1],
      };
    },
  );

  /* ---------- Bên nhận: đi lên ---------- */
  const recvLayer = (...is: number[]) => {
    s.recv = is;
    s.recvDone.push(...is);
  };

  if (osi) {
    r.step(
      {
        title: 'Nhận · tầng 1: tín hiệu thành bit',
        note: (
          <p>
            Card mạng của server dò preamble để bắt nhịp, đọc dòng bit và ghép lại thành frame 136 byte, rồi bỏ preamble. Frame được ghi
            vào RAM (DMA) và card mạng báo cho CPU bằng một <b>interrupt</b>.
          </p>
        ),
        log: log.net('server NIC rx → interrupt'),
      },
      () => {
        s.where = 'receiver';
        recvLayer(6);
        s.blocks = blocks('eth2', 'ip', 'tcp', 'data', 'fcs');
        s.pdu = 'frame';
        s.detail = { ...phyDetail, title: 'Nhận tín hiệu · bỏ preamble' };
      },
    );
  }

  r.step(
    {
      title: osi ? 'Nhận · tầng 2: kiểm tra MAC và FCS' : 'Nhận · Link: tín hiệu → frame → bóc Ethernet',
      note: (
        <>
          <p>
            {!osi && 'Card mạng ghép dòng bit thành frame, bỏ preamble. '}Kiểm tra <b>MAC đích</b> có phải của mình không (không phải thì
            bỏ), tính lại CRC-32 so với <b>FCS</b> (sai thì bỏ, im lặng, không báo ai). Hợp lệ thì đọc <b>EtherType = 0x0800</b> để biết
            giao phần còn lại cho IPv4, rồi bóc 14 + 4 byte.
          </p>
          <p className="muted">
            Gói bị hỏng bit được tầng 2 âm thầm vứt đi. Việc phát hiện "mất" và gửi lại là của TCP ở tầng trên.
          </p>
        </>
      ),
      code: 'encap:@l2',
      log: log.os('L2: MAC ok, FCS ok, type 0x0800 → IP'),
    },
    () => {
      s.where = 'receiver';
      recvLayer(osi ? 5 : 3);
      s.blocks = blocks('ip', 'tcp', 'data');
      s.pdu = 'packet';
      s.detail = {
        title: 'Bóc Ethernet · −18 B',
        tone: 'hw',
        resp: 'Hỏi: frame này có phải gửi cho mình không, có hỏng không?',
        fields: [
          ['MAC đích', '52:54:00:ab:cd:ef ✓'],
          ['FCS', 'khớp ✓'],
          ['EtherType', '0x0800 → IPv4'],
        ],
        hl: [2],
      };
    },
  );

  r.step(
    {
      title: `Nhận · ${osi ? 'tầng 3' : 'Internet'}: IP đích có phải mình?`,
      note: (
        <p>
          Kernel kiểm tra <b>IP đích = {S_IP}</b>, đúng là mình nên không cần chuyển tiếp. Trường <b>protocol = 6</b> cho biết giao
          payload cho TCP (17 là UDP, 1 là ICMP). Bóc 20 byte header IP. Nếu gói bị chia mảnh (fragment) thì đây cũng là chỗ ráp lại.
        </p>
      ),
      code: 'encap:@l3',
      log: log.os('L3: dst ok, proto 6 → TCP'),
    },
    () => {
      recvLayer(osi ? 4 : 2);
      s.blocks = blocks('tcp', 'data');
      s.pdu = 'segment';
      s.detail = {
        title: 'Bóc IP · −20 B',
        tone: 'net',
        resp: 'Hỏi: gói này tới đúng máy chưa, bên trong là giao thức gì?',
        fields: [
          ['IP đích', `${S_IP} ✓`],
          ['IP nguồn', C_IP],
          ['TTL', '63'],
          ['protocol', '6 → TCP'],
        ],
        hl: [0, 3],
      };
    },
  );

  r.step(
    {
      title: `Nhận · ${osi ? 'tầng 4' : 'Transport'}: tìm đúng socket`,
      note: (
        <>
          <p>
            TCP dùng bộ 4 (IP nguồn, cổng nguồn, IP đích, cổng đích) để tìm <b>socket</b> của kết nối này, kiểm tra seq có đúng thứ tự
            không, gửi ACK, rồi bóc 20 byte header và chép 78 byte vào <b>recv buffer</b> của socket.
          </p>
          <p>
            Tiến trình web server đang ngủ trong <code>read()</code> hoặc <code>epoll_wait()</code> sẽ được đánh thức. (Bài{' '}
            <a href="#/lesson/socket-port">Socket & port</a>.)
          </p>
        </>
      ),
      code: 'encap:@l4',
      log: log.os(`L4: ${C_IP}:52344 → :80 → socket fd 5`),
    },
    () => {
      recvLayer(osi ? 3 : 1);
      s.blocks = blocks('data');
      s.pdu = 'message';
      s.detail = {
        title: 'Bóc TCP · −20 B',
        tone: 'kernel',
        resp: 'Hỏi: dữ liệu này thuộc kết nối nào, đúng thứ tự chưa?',
        fields: [
          ['cổng đích', '80 → nginx / node'],
          ['cổng nguồn', '52344'],
          ['seq', '1 (đúng thứ tự ✓)'],
          ['trả lời', 'ACK 79'],
        ],
        hl: [0],
      };
    },
  );

  if (osi) {
    r.step(
      {
        title: 'Nhận · tầng 5, 6: không có gì để bóc',
        note: (
          <p>
            Với HTTP thường, không có header nào của tầng 5 và 6 trên dây. Nếu là HTTPS, thư viện TLS trong tiến trình server sẽ giải mã ở
            bước này trước khi đưa cho code HTTP. Đây là chỗ OSI và thực tế lệch nhau rõ nhất.
          </p>
        ),
        code: 'encap:@deliver',
      },
      () => {
        recvLayer(2, 1);
        s.detail = {
          title: 'Session & Presentation · −0 B',
          tone: 'app',
          resp: 'Việc của thư viện trong tiến trình, không phải của kernel.',
          fields: [
            ['HTTP thường', 'không có gì'],
            ['HTTPS', 'TLS giải mã ở đây'],
            ['nén', 'giải gzip (nếu có)'],
          ],
        };
      },
    );
  }

  r.step(
    {
      title: `Nhận · ${osi ? 'tầng 7 ' : ''}Application: code của bạn chạy`,
      note: (
        <>
          <p>
            <code>read()</code> trả về đúng 78 byte mà trình duyệt đã gửi. Thư viện HTTP parse thành <code>req</code> và gọi handler của
            bạn. Code backend <b>không thấy</b> MAC, TTL hay seq: các tầng dưới đã bóc hết.
          </p>
          <p>Mỗi tầng ở bên nhận chỉ đọc đúng header mà tầng <b>cùng số</b> ở bên gửi đã viết. Hai tầng ngang hàng "nói chuyện" với nhau qua header đó.</p>
        </>
      ),
      code: 'encap:@deliver',
      log: log.app('server: GET /api/cart → handler'),
    },
    () => {
      recvLayer(0);
      s.pdu = 'message';
      s.detail = {
        title: 'HTTP request tới tay ứng dụng',
        tone: 'app',
        resp: 'Đúng 78 byte ban đầu, không thừa không thiếu.',
        fields: [
          ['method', 'GET'],
          ['path', '/api/cart'],
          ['Host', 'shop.vn'],
          ['header dưới', 'đã bóc hết'],
        ],
      };
    },
  );

  r.step(
    {
      title: 'Tổng kết: bọc xuống, bóc lên',
      note: (
        <>
          <p>
            Bên gửi đi xuống {n} tầng, mỗi tầng thêm header: HTTP 78 B → TCP +20 → IP +20 → Ethernet +18 = 136 byte trên dây. Router chỉ bóc
            tới IP rồi bọc Ethernet mới. Bên nhận đi lên, mỗi tầng bóc đúng phần của mình.
          </p>
          <p>
            Thử đổi Inputs sang <b>{osi ? 'TCP/IP (4 tầng)' : 'OSI (7 tầng)'}</b> để thấy cùng một quá trình dưới góc nhìn còn lại. Bài tiếp:{' '}
            <a href="#/lesson/tcp-udp">TCP vs UDP</a> ở tầng Transport.
          </p>
        </>
      ),
      code: 'encap:@send',
      log: log.ok('136 B trên dây = 78 B dữ liệu + 58 B header'),
    },
    () => {
      s.recv = [];
      s.send = [];
      s.detail = {
        title: 'Ai đọc header nào?',
        tone: 'muted',
        resp: 'Thiết bị càng "cao tầng" càng đọc sâu vào gói.',
        fields: [
          ['switch', 'tới tầng 2 (MAC)'],
          ['router', 'tới tầng 3 (IP)'],
          ['firewall, LB L4', 'tới tầng 4 (cổng)'],
          ['LB L7, proxy', 'tới HTTP'],
        ],
      };
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const STACK_W = 210;
const STACK_Y = 60;

function stackGeom(n: number) {
  const osi = n === 7;
  const h = osi ? 46 : 82;
  const gap = osi ? 6 : 12;
  return { h, gap, bottom: STACK_Y + n * (h + gap) - gap };
}

function Stack({ x, layers, active, done, side }: { x: number; layers: LayerDef[]; active: number[]; done: number[]; side: 'send' | 'recv' }) {
  const { h, gap } = stackGeom(layers.length);
  return (
    <>
      {layers.map((l, i) => {
        const y = STACK_Y + i * (h + gap);
        const isDone = done.includes(i);
        const tag = side === 'send' ? l.adds : l.adds.startsWith('+') ? l.adds.replace('+', '−') : 'đọc';
        return (
          <g key={l.name}>
            <Box x={x} y={y} w={STACK_W} h={h} title={l.num ? `${l.num} · ${l.name}` : l.name} sub={l.sub} tone={l.tone} active={active.includes(i)} />
            {isDone && (
              <Label x={x + STACK_W - 10} y={y + 21} anchor="end" size={14} tone={side === 'send' ? 'ok' : 'danger'} mono>
                {tag}
              </Label>
            )}
            {l.osi && (
              <Label x={x + STACK_W - 10} y={y + 38} anchor="end" size={12} tone="muted">
                {l.osi}
              </Label>
            )}
            {h > 60 && <Pill x={x + 12} y={y + 50} text={l.pdu} tone={l.tone} solid={active.includes(i)} />}
          </g>
        );
      })}
    </>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const osi = String(inputs.view ?? 'osi') !== 'tcpip';
  const L = osi ? OSI : TCPIP;
  const { bottom } = stackGeom(L.length);

  const sorted = [...s.blocks].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
  const totalW = sorted.reduce((a, b) => a + BW[b.id], 0);
  let bx = 480 - totalW / 2;
  const pos: Record<string, number> = {};
  for (const b of sorted) {
    pos[b.id] = bx;
    bx += BW[b.id];
  }
  const bytes = sorted.filter((b) => b.id !== 'pre').reduce((a, b) => a + b.size, 0);
  const allBytes = sorted.reduce((a, b) => a + b.size, 0);
  const hdrBytes = sorted.filter((b) => b.id !== 'data' && b.id !== 'pre').reduce((a, b) => a + b.size, 0);
  const barW = 402;
  let px = 480 - barW / 2;

  const WHERE_NAME: Record<Where, string> = {
    sender: 'máy gửi',
    wire1: 'trên dây',
    router: 'router',
    wire2: 'trên dây',
    receiver: 'server',
  };
  const pktLayers: PacketLayer[] = sorted
    .filter((b) => b.id !== 'pre' && b.id !== 'fcs')
    .map((b) => ({ text: b.label, tone: b.tone }));
  const PKT_AT: Partial<Record<Where, [number, number]>> = {
    wire1: [272, 482],
    router: [480, 424],
    wire2: [688, 482],
  };
  const pk = PKT_AT[s.where];

  return (
    <Stage label="Đóng gói dữ liệu qua các tầng">
      <Label x={480} y={30} anchor="middle" size={20} weight={700}>
        {osi ? 'Mô hình OSI · 7 tầng' : 'Mô hình TCP/IP · 4 tầng'}
      </Label>
      <Label x={20} y={48} size={14} tone="ok">
        Máy gửi · đóng gói ↓
      </Label>
      <Label x={940} y={48} size={14} tone="danger" anchor="end">
        Server · bóc ra ↑
      </Label>

      <Stack x={20} layers={L} active={s.send} done={s.sendDone} side="send" />
      <Stack x={730} layers={L} active={s.recv} done={s.recvDone} side="recv" />

      {/* Đường truyền */}
      <Wire from={[125, bottom]} to={[125, 482]} tone="hw" active={s.where === 'wire1'} />
      <Wire from={[125, 482]} to={[400, 482]} tone="hw" active={s.where === 'wire1'} />
      <Wire from={[560, 482]} to={[835, 482]} tone="hw" active={s.where === 'wire2'} />
      <Wire from={[835, 482]} to={[835, bottom]} tone="hw" active={s.where === 'wire2'} arrow="end" />
      <Label x={262} y={514} anchor="middle" size={13} tone="muted">cáp / Wi-Fi</Label>
      <Label x={698} y={514} anchor="middle" size={13} tone="muted">cáp</Label>
      <Box x={400} y={448} w={160} h={68} title="Router" sub="chỉ đọc tới tầng 3" tone="net" active={s.where === 'router'} />

      {s.map ? (
        <Html x={250} y={56} w={460} h={350}>
          <MapTable osi={osi} />
        </Html>
      ) : (
        <>
          {/* PDU builder */}
          <Label x={480} y={80} anchor="middle" size={15}>
            {sorted.length
              ? `Đang ở: ${WHERE_NAME[s.where]} · PDU: ${s.pdu} · ${bytes} byte`
              : 'Chưa có dữ liệu: ứng dụng sắp tạo request'}
          </Label>
          {sorted.map((b) => (
            <Mover key={b.id} x={pos[b.id]} y={92}>
              <g className={`tone-${b.tone}`}>
                <rect
                  x={1}
                  width={BW[b.id] - 2}
                  height={50}
                  rx={b.id === 'pre' ? 10 : 4}
                  style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.8, strokeDasharray: b.id === 'pre' ? '4 3' : undefined }}
                />
                <text x={BW[b.id] / 2} y={21} textAnchor="middle" fontSize={13} fontWeight={700} className="mono">
                  {b.label}
                </text>
                <text x={BW[b.id] / 2} y={39} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
                  {b.size} B
                </text>
              </g>
            </Mover>
          ))}
          {sorted.length > 0 && (
            <>
              {sorted.map((b) => {
                const w = (b.size / allBytes) * barW;
                const x = px;
                px += w;
                return (
                  <rect
                    key={`bar-${b.id}`}
                    x={x}
                    y={152}
                    width={w}
                    height={10}
                    className={`tone-${b.tone}`}
                    style={{ fill: 'var(--tone)', opacity: b.id === 'pre' ? 0.35 : 0.85, transition: 'all var(--dur)' }}
                  />
                );
              })}
              <Label x={480} y={180} anchor="middle" size={12.5} tone="muted">
                {`tỉ lệ byte thật · header ${hdrBytes} B · dữ liệu 78 B${hdrBytes ? ` · overhead ${Math.round((hdrBytes / bytes) * 100)}%` : ''}`}
              </Label>
            </>
          )}
          {s.detail && (
            <Html x={250} y={196} w={460} h={210}>
              <DetailCard d={s.detail} />
            </Html>
          )}
        </>
      )}

      {pk && <Packet key="frame" x={pk[0]} y={pk[1]} layers={pktLayers} />}
    </Stage>
  );
}

function DetailCard({ d }: { d: Detail }) {
  const wide = d.fields.some(([k, v]) => k.length + v.length > 24);
  return (
    <div className={`minitable tone-${d.tone}`} style={{ padding: '6px 12px 8px' }}>
      <div style={{ fontSize: 16, marginBottom: 2 }}>{d.title}</div>
      <div style={{ color: 'var(--muted)', fontSize: 13.5, marginBottom: 6 }}>{d.resp}</div>
      <div style={{ display: 'grid', gridTemplateColumns: wide ? '1fr' : '1fr 1fr', columnGap: 14, rowGap: 3 }}>
        {d.fields.map(([k, v], i) => {
          const hl = d.hl?.includes(i);
          return (
            <div
              key={k}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: 6,
                padding: '1px 6px',
                borderRadius: 5,
                background: hl ? 'color-mix(in srgb, var(--tone) 26%, transparent)' : 'transparent',
              }}
            >
              <span style={{ color: 'var(--muted)', fontSize: 13.5, whiteSpace: 'nowrap' }}>{k}</span>
              <span style={{ fontFamily: 'var(--mono)', fontSize: 11.5, whiteSpace: 'nowrap', fontWeight: hl ? 700 : 400 }}>{v}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const MAP_ROWS: { osi: string; tcpip?: [string, number]; ex: string; pdu: string; dev: string; tone: Tone }[] = [
  { osi: '7 Application', tcpip: ['Application', 3], ex: 'HTTP, DNS', pdu: 'message', dev: 'proxy, LB L7', tone: 'app' },
  { osi: '6 Presentation', ex: 'TLS, UTF-8', pdu: '', dev: '', tone: 'app' },
  { osi: '5 Session', ex: 'cookie, phiên', pdu: '', dev: '', tone: 'app' },
  { osi: '4 Transport', tcpip: ['Transport', 1], ex: 'TCP, UDP', pdu: 'segment', dev: 'LB L4', tone: 'kernel' },
  { osi: '3 Network', tcpip: ['Internet', 1], ex: 'IP, ICMP', pdu: 'packet', dev: 'router', tone: 'net' },
  { osi: '2 Data link', tcpip: ['Link', 2], ex: 'Ethernet, Wi-Fi', pdu: 'frame', dev: 'switch', tone: 'hw' },
  { osi: '1 Physical', ex: 'cáp, sóng', pdu: 'bit', dev: 'cáp, hub', tone: 'hw' },
];

function MapTable({ osi }: { osi: boolean }) {
  const td = { padding: '5px 8px', fontSize: 14, fontFamily: 'var(--hand)', whiteSpace: 'nowrap' } as const;
  return (
    <div className="minitable tone-muted">
      <div className="minitable-title">Hai mô hình, cùng một thực tế</div>
      <table>
        <thead>
          <tr>
            <th style={{ fontWeight: osi ? 700 : 400 }}>OSI</th>
            <th style={{ fontWeight: osi ? 400 : 700 }}>TCP/IP</th>
            <th>Ví dụ</th>
            <th>PDU</th>
            <th>Thiết bị</th>
          </tr>
        </thead>
        <tbody>
          {MAP_ROWS.map((r) => (
            <tr key={r.osi}>
              <td style={{ ...td, color: `var(--c-${r.tone})`, fontWeight: 700 }}>{r.osi}</td>
              {r.tcpip && (
                <td
                  rowSpan={r.tcpip[1]}
                  style={{
                    ...td,
                    color: `var(--c-${r.tone})`,
                    fontWeight: 700,
                    borderLeft: `3px solid var(--c-${r.tone})`,
                    background: `color-mix(in srgb, var(--c-${r.tone}) 12%, transparent)`,
                  }}
                >
                  {r.tcpip[0]}
                </td>
              )}
              <td style={td}>{r.ex}</td>
              <td style={td}>{r.pdu}</td>
              <td style={td}>{r.dev}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần chia tầng?</h2>
      <p>
        Gửi một request qua mạng đụng tới rất nhiều vấn đề khác nhau: biểu diễn bit thành tín hiệu, chuyển frame trong một mạng LAN, tìm
        đường qua hàng chục mạng, giao đúng tiến trình, gửi lại khi mất, hiểu nội dung. Chia thành các tầng giúp mỗi phần được thiết kế,
        thay thế và gỡ lỗi độc lập. Wi-Fi đổi sang cáp quang thì code HTTP của bạn không đổi một dòng.
      </p>
      <p>
        Mỗi tầng chỉ <b>dùng dịch vụ</b> của tầng ngay dưới và <b>phục vụ</b> tầng ngay trên. Hai tầng cùng số ở hai máy "nói chuyện" với
        nhau thông qua header mà tầng đó thêm vào.
      </p>

      <h2>Trách nhiệm của từng tầng</h2>
      <table>
        <thead>
          <tr>
            <th>OSI</th>
            <th>TCP/IP</th>
            <th>Trách nhiệm</th>
            <th>Địa chỉ dùng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>7 Application</td>
            <td rowSpan={3}>Application</td>
            <td>Nội dung có nghĩa với ứng dụng (HTTP, DNS, SMTP)</td>
            <td>URL, tên miền</td>
          </tr>
          <tr>
            <td>6 Presentation</td>
            <td>Biểu diễn dữ liệu: mã ký tự, nén, mã hoá (TLS)</td>
            <td>-</td>
          </tr>
          <tr>
            <td>5 Session</td>
            <td>Mở, duy trì, đóng phiên giữa hai ứng dụng</td>
            <td>-</td>
          </tr>
          <tr>
            <td>4 Transport</td>
            <td>Transport</td>
            <td>Tiến trình ↔ tiến trình; TCP thêm tin cậy, đúng thứ tự, điều khiển luồng</td>
            <td>Cổng (port)</td>
          </tr>
          <tr>
            <td>3 Network</td>
            <td>Internet</td>
            <td>Máy ↔ máy qua nhiều mạng, định tuyến; không đảm bảo giao tới</td>
            <td>Địa chỉ IP</td>
          </tr>
          <tr>
            <td>2 Data link</td>
            <td rowSpan={2}>Link</td>
            <td>Chuyển frame tới máy kế bên trong một mạng LAN, phát hiện bit hỏng</td>
            <td>MAC</td>
          </tr>
          <tr>
            <td>1 Physical</td>
            <td>Biến bit thành tín hiệu điện, quang, sóng</td>
            <td>-</td>
          </tr>
        </tbody>
      </table>

      <h2>Kích thước header</h2>
      <table>
        <thead>
          <tr>
            <th>Header</th>
            <th>Kích thước</th>
            <th>Ghi chú</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Ethernet</td>
            <td>14 B + 4 B FCS</td>
            <td>+4 B nếu có VLAN tag (802.1Q). Preamble 8 B và khoảng nghỉ 12 B chỉ tồn tại trên dây.</td>
          </tr>
          <tr>
            <td>IPv4</td>
            <td>20–60 B</td>
            <td>Thường 20 B (không option).</td>
          </tr>
          <tr>
            <td>IPv6</td>
            <td>40 B</td>
            <td>Cố định, phần mở rộng nằm ở extension header.</td>
          </tr>
          <tr>
            <td>TCP</td>
            <td>20–60 B</td>
            <td>Linux thường gửi 32 B vì có option timestamps.</td>
          </tr>
          <tr>
            <td>UDP</td>
            <td>8 B</td>
            <td>Chỉ cổng, độ dài, checksum.</td>
          </tr>
          <tr>
            <td>TLS record</td>
            <td>5 B + ~16 B tag</td>
            <td>Mỗi record tối đa 16 KB dữ liệu.</td>
          </tr>
        </tbody>
      </table>
      <p>
        <b>MTU</b> của Ethernet là 1500 byte: phần IP + TCP + dữ liệu không được vượt quá con số này. Trừ 20 byte IP và 20 byte TCP còn{' '}
        <b>MSS = 1460 byte</b> dữ liệu mỗi segment (1448 nếu có timestamps). Frame Ethernet cũng có cỡ tối thiểu 64 byte (kể cả FCS):
        frame ngắn hơn, như ARP hay một ACK trống, được đệm thêm byte 0.
      </p>
      <p>
        Đi qua VPN hoặc đường hầm, mỗi gói bị bọc thêm một lớp header nữa nên chỗ cho dữ liệu nhỏ đi: VXLAN (overlay network của
        Kubernetes, Docker Swarm) thêm 50 byte, nên MTU trong pod thường là 1450. Gói quá lớn có cờ DF thì router phải bỏ và gửi về ICMP
        "Fragmentation Needed"; nếu firewall chặn ICMP này, bên gửi không bao giờ biết để thu nhỏ gói (PMTU black hole). Triệu chứng kinh
        điển: <b>kết nối và request nhỏ chạy được, request/response lớn thì treo</b>.
      </p>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Router đọc được HTTP."</b> Router thường chỉ đọc tới tầng 3. Thiết bị đọc HTTP là proxy hoặc load balancer tầng 7, và nó phải
          kết thúc kết nối TCP (và TLS) mới đọc được. Ngoại lệ hay gặp: router nhà làm <a href="#/lesson/nat">NAT</a> nên có đọc và sửa
          cả cổng TCP/UDP (tầng 4), firewall cũng vậy.
        </li>
        <li>
          <b>"MAC đích là MAC của server."</b> Chỉ khi server cùng mạng LAN. Đi ra Internet thì MAC đích là của router (default gateway),
          và đổi ở mỗi chặng.
        </li>
        <li>
          <b>"OSI là cách Internet chạy."</b> Internet chạy theo TCP/IP. OSI là bộ từ vựng hữu ích ("lỗi L2", "LB L7"), không phải bản
          thiết kế được dùng nguyên văn.
        </li>
        <li>
          <b>"Header nhỏ nên không đáng kể."</b> Với tin nhắn nhỏ (heartbeat, ACK, game), header có thể lớn hơn cả dữ liệu.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Xem từng lớp header của gói thật (-e: in cả MAC, -XX: hex)
sudo tcpdump -i eth0 -e -n -XX 'tcp port 80' -c 1

# MTU của card mạng
ip link show eth0

# MSS và các thông số của từng kết nối TCP
ss -ti

# Dò MTU trên đường đi: 1472 + 8 (ICMP) + 20 (IP) = 1500, cấm phân mảnh
ping -M do -s 1472 8.8.8.8     # "message too long" = có chặng MTU nhỏ hơn
tracepath -n 8.8.8.8           # in pmtu của từng chặng

# Wireshark: chọn một gói, khung giữa hiện đúng các lớp Frame / Ethernet / IP / TCP / HTTP`}</code>
      </pre>
      <p>
        Xem tiếp: <a href="#/lesson/lan-mac-ip">LAN, MAC & IP</a>, <a href="#/lesson/routing">Định tuyến</a>,{' '}
        <a href="#/lesson/request-journey">Hành trình của một request</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'encapsulation',
  section: 'net',
  order: 131,
  stage: 3,
  title: 'OSI, TCP/IP & đóng gói dữ liệu',
  short: 'OSI, TCP/IP & đóng gói',
  level: 'Fresher',
  summary:
    'Mỗi tầng một trách nhiệm. Dữ liệu được bọc qua từng tầng (HTTP, TCP, IP, Ethernet) trước khi ra dây và được bóc lại ở đầu kia.',
  code: [
    { name: 'encap', lang: 'go', source: '', variants: CODE, caption: 'Rút gọn: mỗi tầng bọc / bóc header của mình' },
    { name: 'tcpdump.txt', lang: 'text', source: DUMP, caption: 'Cùng gói tin, nhìn bằng tcpdump' },
  ],
  inputs: [
    {
      key: 'view',
      label: 'Góc nhìn',
      type: 'select',
      options: [
        { value: 'osi', label: 'OSI: 7 tầng' },
        { value: 'tcpip', label: 'TCP/IP: 4 tầng' },
      ],
      hint: 'Cùng một gói tin, chia tầng theo hai mô hình',
    },
  ],
  defaults: { view: 'osi' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Ứng dụng (OSI 5–7)' },
    { tone: 'kernel', label: 'Transport (TCP)' },
    { tone: 'net', label: 'Network / Internet (IP)' },
    { tone: 'hw', label: 'Link / Physical (Ethernet)' },
  ],
};

export default lesson;
