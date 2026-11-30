import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Mover, Packet, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface Case {
  src: string;
  p: number;
  dst: string;
  gw: string;
}

const CASES: Record<string, Case> = {
  lan24: { src: '192.168.1.10', p: 24, dst: '192.168.1.77', gw: '192.168.1.1' },
  other24: { src: '192.168.1.10', p: 24, dst: '192.168.2.5', gw: '192.168.1.1' },
  big16: { src: '10.0.5.20', p: 16, dst: '10.0.200.9', gw: '10.0.0.1' },
  same26: { src: '172.16.5.130', p: 26, dst: '172.16.5.190', gw: '172.16.5.129' },
  diff26: { src: '172.16.5.130', p: 26, dst: '172.16.5.60', gw: '172.16.5.129' },
  inet: { src: '192.168.1.10', p: 24, dst: '8.8.8.8', gw: '192.168.1.1' },
};

const toInt = (ip: string) => ip.split('.').reduce((a, o) => a * 256 + Number(o), 0) >>> 0;
const toIp = (n: number) => [24, 16, 8, 0].map((sh) => (n >>> sh) & 255).join('.');
const maskInt = (p: number) => (p === 0 ? 0 : (0xffffffff << (32 - p)) >>> 0);
const bitsOf = (n: number) => n.toString(2).padStart(32, '0');

type P = 'a' | 'sw' | 'b' | 'gw' | 'out' | 'far';
const AT: Record<P, [number, number]> = {
  a: [211, 404],
  sw: [271, 472],
  b: [211, 458],
  gw: [338, 426],
  out: [505, 430],
  far: [605, 488],
};

interface S {
  rows: number;
  focusOctet: number | null;
  split: boolean;
  info: boolean;
  cmp: boolean;
  verdict: null | 'same' | 'diff';
  pkt: null | { at: P; layers: PacketLayer[]; hidden?: boolean };
  active: string[];
  checks: { text: string; tone: Tone }[];
}

const SUBNET: CodeFile['variants'] = {
  go: {
    file: 'subnet.go',
    source: `// subnet.go: kernel quyết định chặng kế tiếp (viết lại bằng Go)
func toBits(ip string) uint32 { // "192.168.1.10" → số 32 bit «bits»
	return binary.BigEndian.Uint32(net.ParseIP(ip).To4()) «bits»
}

func maskOf(prefix int) uint32 { // /24 → 24 bit 1 rồi 8 bit 0 «mask»
	return ^uint32(0) << (32 - prefix) «mask»
}

func nextHop(myIP string, prefix int, dstIP, gateway string) string { «fn»
	mask := maskOf(prefix) «mynet»
	myNet := toBits(myIP) & mask   // phần mạng của mình «mynet»
	dstNet := toBits(dstIP) & mask // phần mạng của đích (dùng mask của MÌNH) «dstnet»
	if myNet == dstNet { «cmp»
		return dstIP // cùng subnet: gửi thẳng «same»
	}
	return gateway // khác subnet: nhờ default gateway «gw»
}
`,
  },
  node: {
    file: 'subnet.ts',
    source: `// subnet.ts: kernel quyết định chặng kế tiếp (viết lại bằng TypeScript)
function toBits(ip: string): number { // "192.168.1.10" → số 32 bit «bits»
  return ip.split(".").reduce((n, octet) => (n << 8) | Number(octet), 0) >>> 0; «bits»
}

function maskOf(prefix: number): number { // /24 → 24 bit 1 rồi 8 bit 0 «mask»
  return prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0; «mask»
}

function nextHop(myIp: string, prefix: number, dstIp: string, gateway: string) { «fn»
  const mask = maskOf(prefix); «mynet»
  const myNet = (toBits(myIp) & mask) >>> 0;   // phần mạng của mình «mynet»
  const dstNet = (toBits(dstIp) & mask) >>> 0; // phần mạng của đích (dùng mask của MÌNH) «dstnet»
  if (myNet === dstNet) «cmp»
    return dstIp; // cùng subnet: gửi thẳng «same»
  return gateway; // khác subnet: nhờ default gateway «gw»
}
`,
  },
  java: {
    file: 'Subnet.java',
    source: `// Subnet.java: kernel quyết định chặng kế tiếp (viết lại bằng Java)
static int toBits(String ip) throws UnknownHostException { // "192.168.1.10" → số 32 bit «bits»
    return ByteBuffer.wrap(InetAddress.getByName(ip).getAddress()).getInt(); «bits»
}

static int maskOf(int prefix) { // /24 → 24 bit 1 rồi 8 bit 0 «mask»
    return prefix == 0 ? 0 : -1 << (32 - prefix); «mask»
}

static String nextHop(String myIp, int prefix, String dstIp, String gateway) throws UnknownHostException { «fn»
    int mask = maskOf(prefix); «mynet»
    int myNet = toBits(myIp) & mask;   // phần mạng của mình «mynet»
    int dstNet = toBits(dstIp) & mask; // phần mạng của đích (dùng mask của MÌNH) «dstnet»
    if (myNet == dstNet) «cmp»
        return dstIp; // cùng subnet: gửi thẳng «same»
    return gateway; // khác subnet: nhờ default gateway «gw»
}
`,
  },
  csharp: {
    file: 'Subnet.cs',
    source: `// Subnet.cs: kernel quyết định chặng kế tiếp (viết lại bằng C#)
static uint ToBits(string ip) => // "192.168.1.10" → số 32 bit «bits»
    BinaryPrimitives.ReadUInt32BigEndian(IPAddress.Parse(ip).GetAddressBytes()); «bits»

static uint MaskOf(int prefix) => // /24 → 24 bit 1 rồi 8 bit 0 «mask»
    prefix == 0 ? 0 : uint.MaxValue << (32 - prefix); «mask»

static string NextHop(string myIp, int prefix, string dstIp, string gateway) «fn»
{
    var mask = MaskOf(prefix); «mynet»
    var myNet = ToBits(myIp) & mask;   // phần mạng của mình «mynet»
    var dstNet = ToBits(dstIp) & mask; // phần mạng của đích (dùng mask của MÌNH) «dstnet»
    if (myNet == dstNet) «cmp»
        return dstIp; // cùng subnet: gửi thẳng «same»
    return gateway; // khác subnet: nhờ default gateway «gw»
}
`,
  },
  rust: {
    file: 'subnet.rs',
    source: `// subnet.rs: kernel quyết định chặng kế tiếp (viết lại bằng Rust)
use std::net::Ipv4Addr;

fn to_bits(ip: Ipv4Addr) -> u32 { // 192.168.1.10 → số 32 bit «bits»
    u32::from(ip) «bits»
}

fn mask_of(prefix: u32) -> u32 { // /24 → 24 bit 1 rồi 8 bit 0 «mask»
    u32::MAX.checked_shl(32 - prefix).unwrap_or(0) «mask»
}

fn next_hop(my_ip: Ipv4Addr, prefix: u32, dst_ip: Ipv4Addr, gateway: Ipv4Addr) -> Ipv4Addr { «fn»
    let mask = mask_of(prefix); «mynet»
    let my_net = to_bits(my_ip) & mask;   // phần mạng của mình «mynet»
    let dst_net = to_bits(dst_ip) & mask; // phần mạng của đích (dùng mask của MÌNH) «dstnet»
    if my_net == dst_net { «cmp»
        return dst_ip; // cùng subnet: gửi thẳng «same»
    }
    gateway // khác subnet: nhờ default gateway «gw»
}
`,
  },
};

const IP_ROUTE = `$ ip -4 addr show eth0          # ví dụ: máy 192.168.1.10/24
    inet 192.168.1.10/24 brd 192.168.1.255 scope global eth0
$ ip route
default via 192.168.1.1 dev eth0
192.168.1.0/24 dev eth0 proto kernel scope link src 192.168.1.10
$ ip route get 192.168.1.77       # cùng subnet: không có "via"
192.168.1.77 dev eth0 src 192.168.1.10
$ ip route get 192.168.2.5        # khác subnet: đi qua gateway
192.168.2.5 via 192.168.1.1 dev eth0 src 192.168.1.10
`;

function build(inputs: Record<string, unknown>) {
  const c = CASES[String(inputs.pair ?? 'lan24')] ?? CASES.lan24;
  const src = toInt(c.src);
  const dst = toInt(c.dst);
  const mask = maskInt(c.p);
  const srcNet = (src & mask) >>> 0;
  const dstNet = (dst & mask) >>> 0;
  const same = srcNet === dstNet;
  const hostBits = 32 - c.p;
  const bcast = (srcNet | (~mask >>> 0)) >>> 0;
  const usable = 2 ** hostBits - 2;
  const sb = bitsOf(srcNet);
  const db = bitsOf(dstNet);
  let firstDiff = -1;
  for (let i = 0; i < c.p; i++)
    if (sb[i] !== db[i]) {
      firstDiff = i;
      break;
    }
  const netStr = `${toIp(srcNet)}/${c.p}`;
  const o1 = Number(c.src.split('.')[0]);

  const r = recorder<S>({
    rows: 1,
    focusOctet: null,
    split: false,
    info: false,
    cmp: false,
    verdict: null,
    pkt: null,
    active: ['a'],
    checks: [],
  });
  const s = r.state;

  r.step({
    title: 'Địa chỉ IP thật ra là 32 bit',
    note: (
      <>
        <p>
          Máy bạn có IP <code>{c.src}</code>. Cách viết "4 số chấm" chỉ để người đọc cho dễ. Với máy tính, đó là <b>một số 32 bit</b>,
          chia thành 4 nhóm 8 bit gọi là <b>octet</b>. Mỗi octet có giá trị 0–255.
        </p>
        <p>Hàng đầu tiên trên sân khấu là IP của bạn ở dạng nhị phân.</p>
      </>
    ),
    code: 'subnet:@bits',
    log: log.os(`${c.src} = ${src} (số 32 bit)`),
  });
  r.step(
    {
      title: `Đọc một octet: ${o1} = ${o1.toString(2).padStart(8, '0')}`,
      note: (
        <>
          <p>
            8 bit của một octet có trọng số <code>128 64 32 16 8 4 2 1</code>. Octet đầu <code>{o1}</code> ={' '}
            {[128, 64, 32, 16, 8, 4, 2, 1].filter((w) => o1 & w).join(' + ')}, nên các bit ở vị trí đó bằng 1:{' '}
            <code>{o1.toString(2).padStart(8, '0')}</code>.
          </p>
          <p className="muted">
            Bạn không cần nhẩm nhị phân hằng ngày, nhưng phải hiểu: subnet là chuyện cắt <b>bit</b>, không phải cắt theo dấu chấm.
          </p>
        </>
      ),
      code: 'subnet:@bits',
    },
    () => {
      s.focusOctet = 0;
    },
  );
  r.step(
    {
      title: `Subnet mask /${c.p}: ${c.p} bit 1, rồi ${hostBits} bit 0`,
      note: (
        <>
          <p>
            IP luôn đi kèm <b>subnet mask</b>, ở đây là <code>{toIp(mask)}</code>. Mask là một dãy bit 1 liên tiếp rồi tới dãy bit 0.
            Số bit 1 gọi là <b>prefix</b>, và cách viết gọn <code>
              {c.src}/{c.p}
            </code>{' '}
            gọi là ký hiệu <b>CIDR</b>.
          </p>
          <p>Mask không được gửi đi đâu cả. Nó là cấu hình trên máy bạn, dùng để tự trả lời câu hỏi: "địa chỉ kia có ở gần tôi không?".</p>
        </>
      ),
      code: 'subnet:@mask',
      log: log.os(`mask /${c.p} = ${toIp(mask)}`),
    },
    () => {
      s.focusOctet = null;
      s.rows = 2;
    },
  );
  r.step(
    {
      title: 'Phần mạng | phần máy',
      note: (
        <>
          <p>
            Đường đỏ cắt IP làm hai: <b>{c.p} bit đầu</b> (dưới bit 1 của mask) là <b>phần mạng</b>, giống tên phố.{' '}
            <b>{hostBits} bit sau</b> là <b>phần máy</b>, giống số nhà. Mọi máy cùng subnet có phần mạng giống hệt nhau.
          </p>
          {c.p % 8 !== 0 && (
            <p>
              Để ý: /{c.p} cắt <b>giữa</b> một octet. Đó là lý do nhìn số thập phân rất dễ đoán sai; phải nhìn bit.
            </p>
          )}
        </>
      ),
      code: 'subnet:@mask',
    },
    () => {
      s.split = true;
    },
  );
  r.step(
    {
      title: 'AND từng bit: lấy ra địa chỉ mạng',
      note: (
        <>
          <p>
            Phép <b>AND</b> bit: <code>1 AND x = x</code>, <code>0 AND x = 0</code>. AND IP với mask giữ nguyên phần mạng và xoá phần
            máy về 0. Kết quả <code>{toIp(srcNet)}</code> là <b>địa chỉ mạng</b> (network address) của bạn.
          </p>
          <p className="muted">
            Đơn giản hoá có chủ ý: kernel Linux không có hàm "cùng subnet không?" riêng. Khi bạn gán <code>{c.src}/{c.p}</code>, nó tự
            thêm dòng route <code>{netStr} dev eth0</code>; mỗi gói được tra bảng route bằng longest prefix match, và dòng /{c.p} này
            thắng dòng <code>default</code> (/0). Kết quả giống hệt hai phép AND ở đây.
          </p>
        </>
      ),
      code: 'subnet:@mynet',
      log: log.os(`${c.src} AND ${toIp(mask)} = ${toIp(srcNet)}`),
    },
    () => {
      s.rows = 3;
    },
  );
  r.step(
    {
      title: `Subnet ${netStr}: có ${usable.toLocaleString('vi-VN')} địa chỉ cho máy`,
      note: (
        <>
          <p>
            Phần máy có {hostBits} bit nên subnet có 2<sup>{hostBits}</sup> = {(2 ** hostBits).toLocaleString('vi-VN')} địa chỉ. Hai địa
            chỉ bị giữ lại: phần máy toàn 0 là <b>địa chỉ mạng</b> (<code>{toIp(srcNet)}</code>), phần máy toàn 1 là{' '}
            <b>broadcast</b> (<code>{toIp(bcast)}</code>). Còn lại <b>{usable.toLocaleString('vi-VN')}</b> địa chỉ gán cho máy.
          </p>
          <p>
            Router của subnet thường lấy địa chỉ đầu tiên: <code>{c.gw}</code>. Đó là <b>default gateway</b> của bạn.
          </p>
        </>
      ),
      code: 'ip-route.txt:2',
    },
    () => {
      s.info = true;
    },
  );
  r.step(
    {
      title: `Bạn muốn gửi gói tới ${c.dst}`,
      note: (
        <>
          <p>
            Ứng dụng gửi dữ liệu tới <code>{c.dst}</code>. Trước khi đưa gói xuống card mạng, kernel phải quyết định:{' '}
            <b>giao thẳng</b> cho máy đó trong LAN, hay <b>giao cho router</b> nhờ chuyển tiếp?
          </p>
          <p>Câu trả lời nằm ở hai phép AND.</p>
        </>
      ),
      code: 'subnet:@fn',
      log: log.app(`send → ${c.dst}`),
    },
    () => {
      s.rows = 4;
    },
  );
  r.step(
    {
      title: 'AND IP đích với mask CỦA MÌNH',
      note: (
        <>
          <p>
            Kernel lấy IP đích AND với <b>mask của chính máy bạn</b>, được <code>{toIp(dstNet)}</code>. Máy bạn không biết (và không cần
            biết) mask của máy đích; nó chỉ hỏi: "nếu đích ở trong subnet của tôi thì phần mạng của nó phải là bao nhiêu?".
          </p>
        </>
      ),
      code: 'subnet:@dstnet',
      log: log.os(`${c.dst} AND ${toIp(mask)} = ${toIp(dstNet)}`),
    },
    () => {
      s.rows = 5;
    },
  );
  r.step(
    {
      title: same ? 'So sánh phần mạng: giống hệt nhau' : `So sánh phần mạng: khác ở bit thứ ${firstDiff + 1}`,
      note: same ? (
        <p>
          Hai địa chỉ mạng <code>{toIp(srcNet)}</code> và <code>{toIp(dstNet)}</code> bằng nhau, cả {c.p} bit phần mạng đều khớp (màu
          xanh). Phần máy khác nhau là bình thường: đó là hai máy khác nhau trong cùng một subnet.
        </p>
      ) : (
        <>
          <p>
            <code>{toIp(srcNet)}</code> ≠ <code>{toIp(dstNet)}</code>. Bit thứ {firstDiff + 1} của phần mạng khác nhau (màu đỏ), nên{' '}
            <code>{c.dst}</code> <b>không</b> ở trong subnet của bạn.
          </p>
          {c.src.split('.').slice(0, 3).join('.') === c.dst.split('.').slice(0, 3).join('.') && (
            <p>
              Dù 3 octet đầu giống nhau! Với /{c.p}, ranh giới nằm giữa octet thứ tư, nên "nhìn giống" vẫn có thể khác mạng.
            </p>
          )}
        </>
      ),
      code: 'subnet:@cmp',
    },
    () => {
      s.cmp = true;
    },
  );
  r.step(
    {
      title: same ? 'Quyết định: cùng subnet → gửi thẳng' : 'Quyết định: khác subnet → gửi cho gateway',
      note: same ? (
        <p>
          Đích ở ngay trong LAN, kết nối qua cùng switch. Kernel sẽ tìm MAC của <code>{c.dst}</code> (bằng{' '}
          <a href="#/lesson/switch-arp">ARP</a>) rồi gửi frame thẳng tới nó. Không router nào tham gia.
        </p>
      ) : (
        <p>
          Máy bạn không thể tự tới <code>{c.dst}</code>. Nó gửi gói cho <b>default gateway</b> <code>{c.gw}</code>: IP đích trong gói
          vẫn là <code>{c.dst}</code>, nhưng frame Ethernet được gửi tới MAC của router. Router sẽ lo phần đường tiếp theo (bài{' '}
          <a href="#/lesson/routing">Định tuyến</a>).
        </p>
      ),
      code: same ? 'subnet:@cmp,@same' : 'subnet:@gw',
      log: same ? log.ok(`${c.dst}: cùng subnet → gửi thẳng`) : log.warn(`${c.dst}: khác subnet → via ${c.gw}`),
    },
    () => {
      s.verdict = same ? 'same' : 'diff';
      s.checks = [
        { text: `mạng mình:  ${toIp(srcNet)}`, tone: 'net' },
        { text: `mạng đích:  ${toIp(dstNet)}`, tone: same ? 'ok' : 'danger' },
        { text: same ? '→ gửi thẳng tới đích' : `→ gửi cho gateway ${c.gw}`, tone: same ? 'ok' : 'kernel' },
      ];
    },
  );

  const L: PacketLayer[] = ['ETH', 'IP'];
  r.step(
    {
      title: 'Gói tin rời máy bạn',
      note: same ? (
        <p>
          Frame mang MAC đích của máy <code>{c.dst}</code>, đi qua switch.
        </p>
      ) : (
        <p>
          Frame mang MAC đích của router <code>{c.gw}</code>, còn IP đích trong gói vẫn là <code>{c.dst}</code>.
        </p>
      ),
      log: log.net(same ? `frame → MAC của ${c.dst}` : `frame → MAC của ${c.gw}`),
    },
    () => {
      s.pkt = { at: 'a', layers: L };
      s.active = ['a'];
    },
  );
  r.step(
    {
      title: 'Switch chuyển frame theo MAC đích',
      note: <p>Switch không biết gì về subnet. Nó chỉ đọc MAC đích và đẩy frame ra đúng cổng.</p>,
      log: log.net('switch: chuyển theo MAC'),
    },
    () => {
      s.pkt = { at: 'sw', layers: L };
      s.active = ['sw'];
    },
  );
  if (same) {
    r.step(
      {
        title: `${c.dst} nhận được gói`,
        note: <p>Một chặng duy nhất, độ trễ dưới 1 ms. Đây là đường đi nhanh nhất có thể.</p>,
        code: 'ip-route.txt:6-7',
        log: log.ok(`${c.dst} nhận gói (1 chặng)`),
      },
      () => {
        s.pkt = { at: 'b', layers: L };
        s.active = ['b'];
      },
    );
  } else {
    r.step(
      {
        title: `Gateway ${c.gw} nhận gói`,
        note: (
          <p>
            Router nhận frame (MAC đích là của nó), bóc header Ethernet, đọc IP đích <code>{c.dst}</code> và tra bảng định tuyến của
            riêng nó để chọn hướng đi tiếp.
          </p>
        ),
        code: 'ip-route.txt:8-9',
        log: log.net(`gateway ${c.gw}: route ${c.dst}`),
      },
      () => {
        s.pkt = { at: 'gw', layers: L };
        s.active = ['gw'];
      },
    );
    r.step(
      {
        title: 'Router đẩy gói sang mạng khác',
        note: <p>Gói rời subnet của bạn. Từ đây, mỗi router trên đường lại làm phép so sánh prefix tương tự với bảng của nó.</p>,
        log: log.net(`→ mạng khác, tới ${c.dst}`),
      },
      () => {
        s.pkt = { at: 'out', layers: L };
        s.active = ['out'];
      },
    );
    r.step(
      {
        title: `${c.dst} nhận được gói`,
        note: <p>Gói tới đích sau ít nhất 2 chặng. Máy bạn chỉ cần biết một điều: "khác mạng thì đưa cho gateway".</p>,
        log: log.ok(`${c.dst} nhận gói (qua gateway)`),
      },
      () => {
        s.pkt = { at: 'far', layers: L };
        s.active = ['far'];
      },
    );
  }

  r.step(
    {
      title: 'Tổng kết: một phép AND, hai lựa chọn',
      note: (
        <>
          <p>
            <b>IP + mask</b> cho biết phần mạng. Cùng phần mạng ⇒ gửi thẳng trong LAN. Khác ⇒ gửi cho default gateway. Đây chính là hai
            dòng trong <code>ip route</code>: dòng <code>{netStr} dev eth0</code> và dòng <code>default via {c.gw}</code>.
          </p>
          <p>
            Thử đổi <b>Cặp địa chỉ</b> trong Inputs, đặc biệt hai cặp <b>/26</b>: <code>172.16.5.130</code> cùng mạng với{' '}
            <code>.190</code> nhưng khác mạng với <code>.60</code>, dù trông rất giống nhau.
          </p>
        </>
      ),
      code: 'ip-route.txt:3-5',
      log: log.ok(same ? 'cùng subnet → trực tiếp' : 'khác subnet → gateway'),
    },
    () => {
      s.active = [];
      if (s.pkt) s.pkt.hidden = true;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const BX = 180;
const CELL = 16;
const bitX = (i: number) => BX + i * 18 + Math.floor(i / 8) * 10;
const ROW_Y = (i: number) => 66 + i * 36;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const c = CASES[String(inputs.pair ?? 'lan24')] ?? CASES.lan24;
  const mask = maskInt(c.p);
  const src = toInt(c.src);
  const dst = toInt(c.dst);
  const srcNet = (src & mask) >>> 0;
  const dstNet = (dst & mask) >>> 0;
  const same = srcNet === dstNet;
  const bcast = (srcNet | (~mask >>> 0)) >>> 0;
  const ROWS: { label: string; n: number; kind: 'ip' | 'mask' | 'net' }[] = [
    { label: 'IP của bạn', n: src, kind: 'ip' },
    { label: `Mask /${c.p}`, n: mask, kind: 'mask' },
    { label: '= Mạng của bạn', n: srcNet, kind: 'net' },
    { label: 'IP đích', n: dst, kind: 'ip' },
    { label: '= Mạng của đích', n: dstNet, kind: 'net' },
  ];
  const sb = bitsOf(srcNet);
  const db = bitsOf(dstNet);
  const on = (id: string) => s.active.includes(id);
  const divX = bitX(c.p) - 5;

  return (
    <Stage label="IP và subnet mask">
      <Label x={20} y={32} size={18} weight={700}>
        Máy bạn {c.src}/{c.p} gửi tới {c.dst}
      </Label>
      {[0, 1, 2, 3].map((o) => (
        <Label key={o} x={bitX(o * 8) + 71} y={56} anchor="middle" size={12} tone="muted">
          octet {o + 1}
        </Label>
      ))}

      {ROWS.map((row, ri) => {
        const y = ROW_Y(ri);
        const shown = ri < s.rows;
        const b = bitsOf(row.n);
        return (
          <g key={ri} style={{ opacity: shown ? 1 : 0.12, transition: 'opacity .4s' }}>
            <Label x={20} y={y + 18} size={15} weight={600}>
              {row.label}
            </Label>
            {b.split('').map((bit, i) => {
              const isNet = i < c.p;
              let tone: Tone = 'muted';
              if (row.kind === 'mask') tone = bit === '1' ? 'net' : 'muted';
              else if (s.split) tone = isNet ? 'net' : 'kernel';
              else tone = 'app';
              if (row.kind === 'net' && !isNet) tone = 'muted';
              if (s.cmp && row.kind === 'net' && isNet) tone = sb[i] === db[i] ? 'ok' : 'danger';
              const focus = ri === 0 && s.focusOctet !== null && Math.floor(i / 8) === s.focusOctet;
              return (
                <g key={i} className={`tone-${tone}`}>
                  <rect
                    x={bitX(i)}
                    y={y}
                    width={CELL}
                    height={24}
                    rx={3}
                    style={{
                      fill: bit === '1' ? 'var(--tone-bg)' : 'transparent',
                      stroke: 'var(--tone)',
                      strokeWidth: focus ? 2.4 : 1,
                      transition: 'stroke .3s, fill .3s',
                    }}
                  />
                  <text
                    x={bitX(i) + CELL / 2}
                    y={y + 17}
                    textAnchor="middle"
                    fontSize={13}
                    className="mono"
                    style={{ fill: bit === '1' ? 'var(--tone)' : 'var(--muted)', fontWeight: bit === '1' ? 700 : 400 }}
                  >
                    {bit}
                  </text>
                </g>
              );
            })}
            <Label x={796} y={y + 18} size={14} mono weight={600}>
              {toIp(row.n)}
            </Label>
          </g>
        );
      })}
      {s.focusOctet !== null && (
        <g>
          {[128, 64, 32, 16, 8, 4, 2, 1].map((w, i) => (
            <text key={w} x={bitX(i) + CELL / 2} y={ROW_Y(1) - 2} textAnchor="middle" fontSize={9} className="mono" style={{ fill: 'var(--c-app)' }}>
              {w}
            </text>
          ))}
        </g>
      )}
      <line x1={BX - 6} x2={bitX(31) + CELL + 6} y1={ROW_Y(2) - 6} y2={ROW_Y(2) - 6} style={{ stroke: 'var(--line-2)' }} />
      <line x1={BX - 6} x2={bitX(31) + CELL + 6} y1={ROW_Y(4) - 6} y2={ROW_Y(4) - 6} style={{ stroke: 'var(--line-2)' }} />

      <Mover x={divX} y={0} visible={s.split}>
        <line x1={0} x2={0} y1={60} y2={ROW_Y(4) + 30} style={{ stroke: 'var(--c-danger)', strokeWidth: 2, strokeDasharray: '5 4' }} />
      </Mover>

      <Html x={20} y={250} w={920} h={44}>
        <div
          className="minitable tone-net"
          style={{ padding: '6px 12px', fontSize: 14, display: 'flex', gap: 22, flexWrap: 'wrap', opacity: s.info ? 1 : 0.25, transition: 'opacity .4s' }}
        >
          <span>
            Mạng: <b className="mono">{toIp(srcNet)}/{c.p}</b>
          </span>
          <span>
            Broadcast: <b className="mono">{toIp(bcast)}</b>
          </span>
          <span>
            Dải máy: <b className="mono">{toIp(srcNet + 1)}</b> → <b className="mono">{toIp(bcast - 1)}</b>
          </span>
          <span>
            Gateway: <b className="mono">{c.gw}</b>
          </span>
        </div>
      </Html>

      {/* Sơ đồ mạng */}
      <Box x={16} y={306} w={404} h={226} title={`Subnet của bạn: ${toIp(srcNet)}/${c.p}`} tone="net" dashed />
      <Wire from={[186, 385]} to={[236, 428]} tone="hw" active={s.pkt?.at === 'a'} />
      <Wire from={[306, 428]} to={[370, 428]} tone="hw" active={s.pkt?.at === 'gw'} />
      {same && <Wire from={[236, 428]} to={[186, 485]} tone="hw" active={s.pkt?.at === 'b'} />}
      {!same && <Wire from={[480, 430]} to={[530, 430]} tone="net" active={s.pkt?.at === 'out' || s.pkt?.at === 'far'} />}

      <Box x={36} y={350} w={150} h={70} title="Máy bạn" sub={c.src} tone="app" active={on('a')} />
      <Box x={236} y={400} w={70} h={56} title="Switch" tone="hw" active={on('sw')} />
      <Box x={370} y={395} w={110} h={70} title="Gateway" sub={c.gw} tone="net" active={on('gw')} />
      {s.rows < 4 ? null : same ? (
        <Box x={36} y={450} w={150} h={70} title="Máy đích" sub={c.dst} tone="app" active={on('b')} />
      ) : (
        <>
          <Label x={605} y={384} anchor="middle" size={14} tone="muted">
            mạng khác
          </Label>
          <Box x={530} y={395} w={150} h={70} title="Máy đích" sub={c.dst} tone="app" active={on('far') || on('out')} dashed />
        </>
      )}

      {s.pkt && <Packet key="pkt" x={AT[s.pkt.at][0]} y={AT[s.pkt.at][1]} layers={s.pkt.layers} visible={!s.pkt.hidden} />}

      <Html x={700} y={306} w={244} h={226}>
        <div className={`minitable tone-${s.verdict === 'same' ? 'ok' : s.verdict === 'diff' ? 'kernel' : 'muted'}`} style={{ padding: '6px 10px', height: '100%', boxSizing: 'border-box' }}>
          <div style={{ fontSize: 16, marginBottom: 6 }}>Quyết định của kernel</div>
          {s.verdict === null ? (
            <div style={{ color: 'var(--muted)', fontSize: 13.5 }}>
              (chưa so sánh)
              <br />
              cùng phần mạng → gửi thẳng
              <br />
              khác phần mạng → gửi gateway
            </div>
          ) : (
            <>
              {s.checks.map((ch, i) => (
                <div key={i} className="mono" style={{ fontFamily: 'var(--mono)', fontSize: 12, lineHeight: 1.9, color: `var(--c-${ch.tone})`, whiteSpace: 'pre' }}>
                  {ch.text}
                </div>
              ))}
              <div
                style={{
                  marginTop: 10,
                  padding: '6px 8px',
                  borderRadius: 8,
                  background: s.verdict === 'same' ? 'var(--c-ok)' : 'var(--c-kernel)',
                  color: 'var(--bg)',
                  fontSize: 15,
                  textAlign: 'center',
                }}
              >
                {s.verdict === 'same' ? 'CÙNG SUBNET · trực tiếp' : 'KHÁC SUBNET · qua gateway'}
              </div>
            </>
          )}
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần subnet?</h2>
      <p>
        Một máy không thể nhớ đường tới từng địa chỉ trên Internet. Nó chỉ cần chia thế giới làm hai: những máy <b>ở cùng LAN với mình</b>{' '}
        (gửi thẳng được) và <b>tất cả phần còn lại</b> (đưa cho router). Subnet mask là công cụ để vẽ ranh giới đó. Router cũng dùng đúng
        ý tưởng này, chỉ là với nhiều dòng hơn (bài <a href="#/lesson/routing">Định tuyến</a>).
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>IP và mask đều là số 32 bit. Mask = <i>prefix</i> bit 1 rồi tới các bit 0.</li>
        <li>
          <code>IP AND mask</code> = địa chỉ mạng. Phần máy bị xoá về 0.
        </li>
        <li>
          Làm tương tự với IP đích, <b>dùng mask của mình</b>.
        </li>
        <li>Bằng nhau ⇒ cùng subnet ⇒ ARP tìm MAC của đích và gửi thẳng. Khác ⇒ gửi cho default gateway.</li>
      </ol>

      <h2>Bảng prefix hay gặp</h2>
      <table>
        <thead>
          <tr>
            <th>CIDR</th>
            <th>Mask</th>
            <th>Số địa chỉ</th>
            <th>Dùng cho máy</th>
            <th>Hay gặp ở</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>/8</td>
            <td>255.0.0.0</td>
            <td>16.777.216</td>
            <td>16.777.214</td>
            <td>10.0.0.0/8 (mạng riêng lớn)</td>
          </tr>
          <tr>
            <td>/16</td>
            <td>255.255.0.0</td>
            <td>65.536</td>
            <td>65.534</td>
            <td>VPC trên AWS/GCP</td>
          </tr>
          <tr>
            <td>/24</td>
            <td>255.255.255.0</td>
            <td>256</td>
            <td>254</td>
            <td>Wi-Fi nhà, subnet trong VPC</td>
          </tr>
          <tr>
            <td>/26</td>
            <td>255.255.255.192</td>
            <td>64</td>
            <td>62</td>
            <td>Chia nhỏ một /24 thành 4</td>
          </tr>
          <tr>
            <td>/30</td>
            <td>255.255.255.252</td>
            <td>4</td>
            <td>2</td>
            <td>Đường nối giữa hai router</td>
          </tr>
          <tr>
            <td>/32</td>
            <td>255.255.255.255</td>
            <td>1</td>
            <td>(một máy)</td>
            <td>Security group, route tới đúng 1 IP</td>
          </tr>
        </tbody>
      </table>
      <p className="muted">
        /31 là ngoại lệ: dùng cho đường nối điểm-điểm giữa hai router, cả 2 địa chỉ đều gán được (không có network/broadcast).
      </p>

      <h2>Mẹo nhẩm nhanh: kích thước khối</h2>
      <p>
        Với prefix cắt giữa octet cuối, lấy <code>256 − octet cuối của mask</code> = kích thước mỗi subnet. Ví dụ /26 có mask{' '}
        <code>255.255.255.192</code> ⇒ khối 256 − 192 = <b>64</b>: các subnet bắt đầu ở .0, .64, .128, .192.
      </p>
      <p>
        Câu hỏi kiểm tra: <code>192.168.1.10/26</code> và <code>192.168.1.70/26</code> có cùng mạng không? .10 nằm trong khối{' '}
        <code>.0–.63</code> (mạng <code>192.168.1.0/26</code>), .70 nằm trong khối <code>.64–.127</code> (mạng{' '}
        <code>192.168.1.64/26</code>). <b>Khác mạng</b>: gói giữa hai máy phải đi qua router, dù cùng "192.168.1".
      </p>

      <h2>Các dải địa chỉ đặc biệt</h2>
      <table>
        <thead>
          <tr>
            <th>Dải</th>
            <th>Ý nghĩa</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16</td>
            <td>
              Địa chỉ <b>riêng</b> (RFC 1918): không được định tuyến trên Internet, phải qua <a href="#/lesson/nat">NAT</a>
            </td>
          </tr>
          <tr>
            <td>127.0.0.0/8</td>
            <td>Loopback (localhost), không bao giờ rời khỏi máy</td>
          </tr>
          <tr>
            <td>169.254.0.0/16</td>
            <td>
              Link-local: máy tự đặt khi không xin được IP từ <a href="#/lesson/dhcp">DHCP</a>; trên cloud còn là địa chỉ metadata
              (169.254.169.254)
            </td>
          </tr>
          <tr>
            <td>100.64.0.0/10</td>
            <td>Carrier-grade NAT: nhà mạng NAT thêm một lớp trước khi ra Internet</td>
          </tr>
          <tr>
            <td>0.0.0.0/0</td>
            <td>Mọi địa chỉ: tuyến mặc định, hoặc "mở cho tất cả" trong security group</td>
          </tr>
        </tbody>
      </table>
      <p className="muted">
        Trên AWS, mỗi subnet mất 5 địa chỉ chứ không phải 2: địa chỉ mạng, .1 (router của VPC), .2 (DNS), .3 (dự phòng) và broadcast. Một
        subnet /24 chỉ còn 251 IP cho máy. Với IPv6, địa chỉ dài 128 bit và một subnet thường là /64.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Nhìn số thập phân để đoán cùng mạng.</b> Với /26, <code>172.16.5.130</code> và <code>172.16.5.60</code> khác mạng dù 3 octet
          đầu giống nhau.
        </li>
        <li>
          <b>Đặt sai mask.</b> Hai máy cắm chung một switch: A là <code>10.0.1.5/24</code>, B là <code>10.0.2.9/16</code>. A thấy B
          khác mạng nên gửi qua gateway; B thấy A cùng mạng nên ARP và gửi thẳng. Đường đi và đường về khác nhau, firewall có thể chặn một
          chiều: kết nối chập chờn, rất khó debug.
        </li>
        <li>
          <b>Hai subnet trong VPC bị chồng nhau</b> (overlap). Khi peering hoặc VPN, router không biết gói thuộc bên nào. Luôn quy hoạch
          CIDR trước.
        </li>
        <li>
          <b>Gán địa chỉ mạng hoặc broadcast cho máy.</b> <code>192.168.1.0</code> và <code>192.168.1.255</code> trong /24 không dùng
          được.
        </li>
      </ul>

      <h2>Liên hệ thực tế với backend</h2>
      <p>
        Bạn sẽ gặp CIDR ở khắp nơi: khi tạo VPC và subnet trên cloud, khi viết security group (<code>0.0.0.0/0</code> nghĩa là "mọi IP"),
        khi cấu hình <code>pg_hba.conf</code> cho Postgres, khi chọn network cho Docker (<code>172.17.0.0/16</code>) hay Kubernetes
        (pod CIDR, service CIDR).
      </p>
      <pre>
        <code>{`ip -4 addr         # IP/prefix của máy (inet 192.168.1.10/24)
ip route           # dòng "dev" = gửi thẳng, dòng "via" = qua gateway
ip route get 8.8.8.8          # → 8.8.8.8 via 192.168.1.1 dev eth0 ...
ip route get 192.168.1.77     # → 192.168.1.77 dev eth0 ... (không có via)
ipcalc 172.16.5.130/26        # network, broadcast, dải máy (cài gói ipcalc)
python3 -c "import ipaddress as i; print(i.ip_network('172.16.5.130/26', strict=False))"
# → 172.16.5.128/26
docker network inspect bridge | grep Subnet   # dải Docker đang dùng, tránh trùng VPN/VPC`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'subnet',
  section: 'net',
  order: 112,
  stage: 1,
  title: 'IP & Subnet: cùng mạng hay khác mạng?',
  short: 'IP & Subnet',
  level: 'Fresher',
  summary: 'Subnet mask chia địa chỉ IP thành phần mạng và phần máy. Máy dựa vào đó quyết định gửi thẳng hay nhờ gateway.',
  code: [
    { name: 'subnet', lang: 'go', source: '', variants: SUBNET, caption: 'Kernel quyết định chặng kế tiếp (viết lại bằng code ứng dụng)' },
    { name: 'ip-route.txt', lang: 'shell', source: IP_ROUTE, caption: 'Bảng route của máy 192.168.1.10/24 trên Linux' },
  ],
  inputs: [
    {
      key: 'pair',
      label: 'Cặp địa chỉ (IP/prefix → đích)',
      type: 'select',
      options: [
        { value: 'lan24', label: '192.168.1.10/24 → 192.168.1.77' },
        { value: 'other24', label: '192.168.1.10/24 → 192.168.2.5' },
        { value: 'big16', label: '10.0.5.20/16 → 10.0.200.9' },
        { value: 'same26', label: '172.16.5.130/26 → 172.16.5.190' },
        { value: 'diff26', label: '172.16.5.130/26 → 172.16.5.60' },
        { value: 'inet', label: '192.168.1.10/24 → 8.8.8.8' },
      ],
      hint: 'Hai cặp /26 trông giống nhau nhưng cho kết quả ngược nhau.',
    },
  ],
  defaults: { pair: 'diff26' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'net', label: 'Phần mạng / router' },
    { tone: 'kernel', label: 'Phần máy' },
    { tone: 'ok', label: 'Bit khớp' },
    { tone: 'danger', label: 'Bit khác / ranh giới prefix' },
  ],
};

export default lesson;
