import type { CodeFile, Lesson, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Pos = 'lap' | 'phone' | 'nas' | 'router' | 'web' | 'stranger';
const AT: Record<Pos, [number, number]> = {
  lap: [262, 112],
  phone: [262, 192],
  nas: [262, 272],
  router: [460, 270],
  web: [690, 112],
  stranger: [690, 262],
};

interface Row {
  proto: string;
  inside: string;
  outside: string;
  dst: string;
  ttl: string;
}

interface Pkt {
  key: string;
  at: Pos;
  layers: PacketLayer[];
  hidden?: boolean;
}

interface S {
  nat: Row[];
  natHl: number[];
  pkts: Pkt[];
  active: string[];
  rw: null | { title: string; rows: [string, string][]; hl: number[] };
}

const PUB = '113.22.5.7';
const LAP = '192.168.1.10';
const PHONE = '192.168.1.11';
const NAS = '192.168.1.20';
const WEB = '203.0.113.10';
const STR = '198.51.100.7';

const NAT: CodeFile['variants'] = {
  go: {
    file: 'nat.go',
    source: `// nat.go: router NAT/PAT (giả mã, các hàm phụ coi như có sẵn)
type Key struct { // (proto, ip_pub, port_pub, bên_kia)
	Proto   string
	PubAddr netip.AddrPort
	Peer    netip.AddrPort // nhớ cả ip:port đích
}

var nat = map[Key]netip.AddrPort{} // → (ip_trong, port_trong)
var publicIP = netip.MustParseAddr("113.22.5.7")

func outbound(p *Packet) { // gói từ LAN đi ra «out»
	key, ok := findMapping(p.Proto, p.Src, p.Dst) «lookup»
	if !ok {
		port := p.Src.Port() «pick»
		if !portFree(port, p.Dst) { «pick»
			port = pickFreePort() «pick»
		}
		key = Key{p.Proto, netip.AddrPortFrom(publicIP, port), p.Dst} «create»
		nat[key] = p.Src «create»
	}
	p.Src = key.PubAddr // viết lại nguồn «rewrite»
	refreshTimer(key) «refresh»
	sendWAN(p) «send»
}

func inbound(p *Packet) { // gói từ Internet đi vào «in»
	key := Key{p.Proto, p.Dst, p.Src} // đúng bên đã được gọi? «inkey»
	to, ok := nat[key] «inkey»
	if !ok {
		to, ok = staticRule(p) // port forward: dòng tĩnh «inkey»
	}
	if !ok {
		drop(p) // không ai trong LAN hỏi: bỏ «drop»
		return
	}
	p.Dst = to // viết lại đích «dnat»
	refreshTimer(key) «lan»
	sendLAN(p) «lan»
}
`,
  },
  node: {
    file: 'nat.ts',
    source: `// nat.ts: router NAT/PAT (giả mã, các hàm phụ coi như có sẵn)
type Addr = { ip: string; port: number };
type Key = { proto: string; ip: string; port: number; peer: string }; // (proto, ip_pub, port_pub, bên_kia)

const nat = new Map<string, Addr>(); // keyOf(Key) → (ip_trong, port_trong)
const PUBLIC_IP = "113.22.5.7";

function outbound(p: Packet) { // gói từ LAN đi ra «out»
  let key = findMapping(p.proto, p.src, p.dst); «lookup»
  if (!key) {
    const port = portFree(p.src.port, p.dst) ? p.src.port : pickFreePort(); «pick»
    key = { proto: p.proto, ip: PUBLIC_IP, port, peer: p.dst }; // nhớ cả ip:port đích «create»
    nat.set(keyOf(key), { ...p.src }); «create»
  }
  p.src = { ip: key.ip, port: key.port }; // viết lại nguồn «rewrite»
  refreshTimer(key); «refresh»
  sendWan(p); «send»
}

function inbound(p: Packet) { // gói từ Internet đi vào «in»
  const key: Key = { proto: p.proto, ip: p.dst.ip, port: p.dst.port, peer: p.srcStr }; «inkey»
  const to = nat.get(keyOf(key)) ?? staticRule(p); // port forward: dòng tĩnh «inkey»
  if (!to) return drop(p); // không ai trong LAN hỏi: bỏ «drop»
  p.dst = to; // viết lại đích «dnat»
  refreshTimer(key); «lan»
  sendLan(p); «lan»
}
`,
  },
  java: {
    file: 'Nat.java',
    source: `// Nat.java: router NAT/PAT (giả mã, các hàm phụ coi như có sẵn)
record Key(String proto, InetSocketAddress pub, InetSocketAddress peer) {} // (proto, ip:port_pub, bên_kia)

class Nat {
    static final String PUBLIC_IP = "113.22.5.7";
    final Map<Key, InetSocketAddress> nat = new ConcurrentHashMap<>(); // → (ip_trong, port_trong)

    void outbound(Packet p) { // gói từ LAN đi ra «out»
        Key key = findMapping(p.proto(), p.src(), p.dst()); «lookup»
        if (key == null) {
            int port = portFree(p.src().getPort(), p.dst()) ? p.src().getPort() : pickFreePort(); «pick»
            key = new Key(p.proto(), new InetSocketAddress(PUBLIC_IP, port), p.dst()); // nhớ cả đích «create»
            nat.put(key, p.src()); «create»
        }
        p.setSrc(key.pub()); // viết lại nguồn «rewrite»
        refreshTimer(key); «refresh»
        sendWan(p); «send»
    }

    void inbound(Packet p) { // gói từ Internet đi vào «in»
        Key key = new Key(p.proto(), p.dst(), p.src()); // đúng bên đã được gọi? «inkey»
        InetSocketAddress to = nat.getOrDefault(key, staticRule(p)); // port forward: dòng tĩnh «inkey»
        if (to == null) { drop(p); return; } // không ai trong LAN hỏi: bỏ «drop»
        p.setDst(to); // viết lại đích «dnat»
        refreshTimer(key); «lan»
        sendLan(p); «lan»
    }
}
`,
  },
  csharp: {
    file: 'Nat.cs',
    source: `// Nat.cs: router NAT/PAT (giả mã, các hàm phụ coi như có sẵn)
record Key(string Proto, IPEndPoint Pub, IPEndPoint Peer); // (proto, ip:port_pub, bên_kia)

class Nat
{
    static readonly IPAddress PublicIp = IPAddress.Parse("113.22.5.7");
    readonly Dictionary<Key, IPEndPoint> nat = new(); // → (ip_trong, port_trong)

    void Outbound(Packet p) // gói từ LAN đi ra «out»
    {
        var key = FindMapping(p.Proto, p.Src, p.Dst); «lookup»
        if (key is null)
        {
            var port = PortFree(p.Src.Port, p.Dst) ? p.Src.Port : PickFreePort(); «pick»
            key = new Key(p.Proto, new IPEndPoint(PublicIp, port), p.Dst); // nhớ cả đích «create»
            nat[key] = p.Src; «create»
        }
        p.Src = key.Pub; // viết lại nguồn «rewrite»
        RefreshTimer(key); «refresh»
        SendWan(p); «send»
    }

    void Inbound(Packet p) // gói từ Internet đi vào «in»
    {
        var key = new Key(p.Proto, p.Dst, p.Src); // đúng bên đã được gọi? «inkey»
        var to = nat.GetValueOrDefault(key) ?? StaticRule(p); // port forward: dòng tĩnh «inkey»
        if (to is null) { Drop(p); return; } // không ai trong LAN hỏi: bỏ «drop»
        p.Dst = to; // viết lại đích «dnat»
        RefreshTimer(key); «lan»
        SendLan(p); «lan»
    }
}
`,
  },
  rust: {
    file: 'nat.rs',
    source: `// nat.rs: router NAT/PAT (giả mã, các hàm phụ coi như có sẵn)
#[derive(Clone, PartialEq, Eq, Hash)]
struct Key { proto: Proto, public: SocketAddrV4, peer: SocketAddrV4 } // (proto, ip:port_pub, bên_kia)
const PUBLIC_IP: Ipv4Addr = Ipv4Addr::new(113, 22, 5, 7);

impl Router {
    fn outbound(&mut self, p: &mut Packet) { // gói từ LAN đi ra «out»
        let key = match self.find_mapping(p.proto, p.src, p.dst) { «lookup»
            Some(k) => k,
            None => {
                let port = if self.port_free(p.src.port(), p.dst) { p.src.port() } else { self.pick_free_port() }; «pick»
                let k = Key { proto: p.proto, public: SocketAddrV4::new(PUBLIC_IP, port), peer: p.dst }; «create»
                self.nat.insert(k.clone(), p.src); // nhớ cả ip:port đích «create»
                k
            }
        };
        p.src = key.public; // viết lại nguồn «rewrite»
        self.refresh_timer(&key); «refresh»
        self.send_wan(p); «send»
    }

    fn inbound(&mut self, p: &mut Packet) { // gói từ Internet đi vào «in»
        let key = Key { proto: p.proto, public: p.dst, peer: p.src }; // đúng bên đã được gọi? «inkey»
        let Some(to) = self.nat.get(&key).copied().or_else(|| self.static_rule(p)) else { «inkey»
            return self.drop(p); // không ai trong LAN hỏi: bỏ «drop»
        };
        p.dst = to; // viết lại đích «dnat»
        self.refresh_timer(&key); «lan»
        self.send_lan(p); «lan»
    }
}
`,
  },
};

const RULES = `# Port forwarding = một dòng NAT tĩnh do bạn tạo trước
iptables -t nat -A PREROUTING -i wan0 -p tcp --dport 8080 \\
         -j DNAT --to-destination 192.168.1.20:80
# NAT cho mọi máy trong LAN đi ra (PAT / masquerade)
iptables -t nat -A POSTROUTING -o wan0 -s 192.168.1.0/24 -j MASQUERADE
# Xem bảng NAT (conntrack) đang có trên Linux
conntrack -L -p tcp
`;

const L = (data: string): PacketLayer[] => ['IP', 'TCP', { text: data, tone: 'app' }];

function build(inputs: Record<string, unknown>) {
  const pf = Boolean(inputs.pf);
  const idle = Boolean(inputs.idle);

  const r = recorder<S>({
    nat: pf ? [{ proto: 'TCP', inside: `${NAS}:80`, outside: `${PUB}:8080`, dst: '*', ttl: 'tĩnh' }] : [],
    natHl: [],
    pkts: [],
    active: [],
    rw: null,
  });
  const s = r.state;
  const base = pf ? 1 : 0; // vị trí dòng động đầu tiên
  const rw = (title: string, srcB: string, srcA: string, dstB: string, dstA: string) => {
    s.rw = {
      title,
      rows: [
        ['nguồn trước', srcB],
        ['nguồn sau', srcA],
        ['đích trước', dstB],
        ['đích sau', dstA],
      ],
      hl: [srcB !== srcA ? 1 : -1, dstB !== dstA ? 3 : -1].filter((i) => i >= 0),
    };
  };

  r.step({
    title: 'Ba máy, một IP public',
    note: (
      <>
        <p>
          Trong nhà bạn có laptop, điện thoại, NAS, mỗi máy một IP <code>192.168.1.x</code>. Đây là dải <b>địa chỉ riêng</b> (private): hàng
          triệu gia đình khác cũng dùng đúng các số này, nên router trên Internet <b>không định tuyến</b> chúng.
        </p>
        <p>
          Nhà mạng chỉ cấp cho bạn <b>một</b> IP public: <code>{PUB}</code>, gắn ở cổng WAN của router. Làm sao cả ba máy cùng ra Internet?
          Router sẽ <b>dịch địa chỉ</b>: NAT (Network Address Translation).
          {pf && ' Bạn cũng đã cấu hình sẵn một port forward (dòng tĩnh trong bảng NAT).'}
        </p>
      </>
    ),
    code: pf ? 'rules.sh:1-5' : 'rules.sh:4-5',
    log: log.net(`WAN ${PUB} · LAN 192.168.1.0/24`),
  });

  /* ---------- Đi ra ---------- */
  r.step(
    {
      title: 'Laptop mở kết nối HTTPS',
      note: (
        <p>
          Laptop kết nối tới <code>{WEB}:443</code>. Kernel chọn cổng nguồn tạm <code>50000</code>. Gói rời laptop với nguồn{' '}
          <code>
            {LAP}:50000
          </code>
          , địa chỉ mà Internet không hiểu. Gói đi tới default gateway, tức router.
        </p>
      ),
      code: 'nat:@out',
      log: log.app(`connect ${LAP}:50000 → ${WEB}:443`),
    },
    () => {
      s.active = ['lap'];
      s.pkts = [{ key: 'p1', at: 'lap', layers: L('SYN') }];
      rw('Gói vừa rời laptop', `${LAP}:50000`, `${LAP}:50000`, `${WEB}:443`, `${WEB}:443`);
      s.rw!.hl = [0];
    },
  );
  r.step(
    {
      title: 'Router tạo dòng NAT và viết lại nguồn',
      note: (
        <>
          <p>
            Router chưa có ánh xạ nào cho <code>{LAP}:50000</code>, nên tạo mới: dùng IP public <code>{PUB}</code> và (nếu còn trống) giữ
            nguyên cổng <code>50000</code>. Nó <b>viết lại</b> IP nguồn và cổng nguồn trong header, tính lại checksum, rồi gửi ra WAN.
          </p>
          <p className="muted">Dòng NAT có hạn dùng: mỗi gói đi qua sẽ làm mới đồng hồ.</p>
        </>
      ),
      code: 'nat:@lookup,@pick,@create,@rewrite,@refresh',
      log: log.net(`NAT add TCP ${LAP}:50000 ⇄ ${PUB}:50000`),
    },
    () => {
      s.active = ['router'];
      s.pkts = [{ key: 'p1', at: 'router', layers: L('SYN') }];
      s.nat.push({ proto: 'TCP', inside: `${LAP}:50000`, outside: `${PUB}:50000`, dst: `${WEB}:443`, ttl: '2 giờ' });
      s.natHl = [base];
      rw('Router viết lại header (đi ra)', `${LAP}:50000`, `${PUB}:50000`, `${WEB}:443`, `${WEB}:443`);
    },
  );
  r.step(
    {
      title: `Server chỉ thấy ${PUB}`,
      note: (
        <p>
          Gói tới web server. Với server, kết nối đến từ <code>{PUB}:50000</code>. Nó không hề biết laptop hay địa chỉ <code>192.168…</code>.
          Log truy cập của server ghi IP public của router nhà bạn.
        </p>
      ),
      code: 'nat:@send',
      log: log.net(`${PUB}:50000 → ${WEB}:443`),
    },
    () => {
      s.active = ['web'];
      s.natHl = [];
      s.pkts = [{ key: 'p1', at: 'web', layers: L('SYN') }];
    },
  );
  r.step(
    {
      title: 'Điện thoại cũng dùng cổng nguồn 50000',
      note: (
        <p>
          Trùng hợp: kernel của điện thoại cũng chọn cổng <code>50000</code> và kết nối tới đúng server đó. Trong LAN không sao, hai máy có IP
          khác nhau. Nhưng ra ngoài, cả hai sẽ cùng mang IP <code>{PUB}</code>...
        </p>
      ),
      code: 'nat:@out,@lookup',
      log: log.app(`connect ${PHONE}:50000 → ${WEB}:443`),
    },
    () => {
      s.active = ['phone'];
      s.pkts = [
        { key: 'p1', at: 'web', layers: L('SYN'), hidden: true },
        { key: 'p2', at: 'phone', layers: L('SYN') },
      ];
      rw('Gói vừa rời điện thoại', `${PHONE}:50000`, `${PHONE}:50000`, `${WEB}:443`, `${WEB}:443`);
      s.rw!.hl = [0];
    },
  );
  r.step(
    {
      title: 'PAT: đổi luôn cổng để không đụng nhau',
      note: (
        <>
          <p>
            Nếu router dùng lại <code>{PUB}:50000</code>, phản hồi từ server sẽ không biết thuộc về ai. Router thấy cổng 50000 đã bận, nên
            chọn cổng khác: <code>50001</code>. Kỹ thuật đổi cả cổng này gọi là <b>PAT</b> (Port Address Translation) hay NAPT, là thứ mọi
            router nhà đang làm.
          </p>
          <p>
            Một IP public có ~64.000 cổng dùng được. Vì router nhớ cả đích (xem cột "Đích"), cùng một cổng public có thể dùng lại cho kết
            nối tới đích <i>khác</i>; giới hạn thật là ~64.000 kết nối đồng thời <b>tới mỗi đích</b> (IP:cổng).
          </p>
        </>
      ),
      code: 'nat:@pick,@create,@rewrite',
      log: log.net(`NAT add TCP ${PHONE}:50000 ⇄ ${PUB}:50001 (port đã bận)`),
    },
    () => {
      s.active = ['router'];
      s.pkts = [
        { key: 'p1', at: 'web', layers: L('SYN'), hidden: true },
        { key: 'p2', at: 'router', layers: L('SYN') },
      ];
      s.nat.push({ proto: 'TCP', inside: `${PHONE}:50000`, outside: `${PUB}:50001`, dst: `${WEB}:443`, ttl: '2 giờ' });
      s.natHl = [base + 1];
      rw('Router viết lại header (đi ra)', `${PHONE}:50000`, `${PUB}:50001`, `${WEB}:443`, `${WEB}:443`);
    },
  );
  r.step(
    {
      title: 'Server thấy hai kết nối khác cổng',
      note: (
        <p>
          Server nhận hai kết nối: <code>{PUB}:50000</code> và <code>{PUB}:50001</code>. Với TCP, đó là hai kết nối khác nhau hoàn toàn vì
          bộ 4 (IP nguồn, cổng nguồn, IP đích, cổng đích) khác nhau (bài <a href="#/lesson/socket-port">Socket & port</a>).
        </p>
      ),
      log: log.net(`${PUB}:50001 → ${WEB}:443`),
    },
    () => {
      s.active = ['web'];
      s.natHl = [];
      s.pkts = [{ key: 'p2', at: 'web', layers: L('SYN') }];
    },
  );

  /* ---------- Chiều về ---------- */
  r.step(
    {
      title: `Phản hồi về ${PUB}:50000`,
      note: (
        <p>
          Server trả lời laptop. Nó gửi tới địa chỉ duy nhất nó biết: <code>{PUB}:50000</code>. Gói đi qua Internet tới cổng WAN của router.
        </p>
      ),
      log: log.net(`${WEB}:443 → ${PUB}:50000`),
    },
    () => {
      s.active = ['web'];
      s.pkts = [
        { key: 'p2', at: 'web', layers: L('SYN'), hidden: true },
        { key: 'r1', at: 'web', layers: L('SYN-ACK') },
      ];
      rw('Gói vừa tới cổng WAN', `${WEB}:443`, `${WEB}:443`, `${PUB}:50000`, `${PUB}:50000`);
      s.rw!.hl = [2];
    },
  );
  r.step(
    {
      title: 'Tra ngược bảng NAT: :50000 là của laptop',
      note: (
        <p>
          Router tra bảng theo (TCP, <code>{PUB}</code>, <code>50000</code>): ra <code>{LAP}:50000</code>. Nó viết lại <b>IP đích và cổng
          đích</b>, rồi đẩy gói vào LAN. Laptop nhận được gói như thể nói chuyện trực tiếp với server.
        </p>
      ),
      code: 'nat:@in,@inkey,@drop,@dnat,@lan',
      log: log.net(`NAT ngược :50000 → ${LAP}:50000`),
    },
    () => {
      s.active = ['lap'];
      s.natHl = [base];
      s.pkts = [{ key: 'r1', at: 'lap', layers: L('SYN-ACK') }];
      rw('Router viết lại header (đi vào)', `${WEB}:443`, `${WEB}:443`, `${PUB}:50000`, `${LAP}:50000`);
    },
  );
  r.step(
    {
      title: 'Phản hồi cho :50001 về đúng điện thoại',
      note: (
        <p>
          Tương tự, gói tới <code>{PUB}:50001</code> được dịch thành <code>{PHONE}:50000</code>. Hai máy dùng cùng cổng nguồn nhưng không bao
          giờ nhận nhầm gói của nhau.
        </p>
      ),
      code: 'nat:@dnat',
      log: log.net(`NAT ngược :50001 → ${PHONE}:50000`),
    },
    () => {
      s.active = ['phone'];
      s.natHl = [base + 1];
      s.pkts = [
        { key: 'r1', at: 'lap', layers: L('SYN-ACK'), hidden: true },
        { key: 'r2', at: 'phone', layers: L('SYN-ACK') },
      ];
      rw('Router viết lại header (đi vào)', `${WEB}:443`, `${WEB}:443`, `${PUB}:50001`, `${PHONE}:50000`);
    },
  );

  if (idle) {
    r.step(
      {
        title: 'Laptop im lặng quá lâu: dòng NAT bị xoá',
        note: (
          <>
            <p>
              Kết nối của laptop vẫn "mở" ở hai đầu, nhưng không gửi gì trong một thời gian dài. Bảng NAT có giới hạn, nên router xoá các dòng
              không hoạt động sau một khoảng idle timeout. Con số rất khác nhau: RFC khuyên TCP ít nhất 2 giờ 4 phút, nhưng AWS NAT Gateway
              chỉ 350 giây, nhiều router nhà và CGNAT của nhà mạng chỉ vài phút; UDP thường 30–180 giây.
            </p>
            <p>Không ai được báo. Laptop và server vẫn nghĩ kết nối còn sống.</p>
          </>
        ),
        code: 'nat:@refresh',
        log: log.warn(`NAT expire ${LAP}:50000 ⇄ ${PUB}:50000 (idle)`),
      },
      () => {
        s.active = ['router'];
        s.pkts = [{ key: 'r2', at: 'phone', layers: L('SYN-ACK'), hidden: true }];
        s.nat[base].ttl = 'hết hạn';
        s.natHl = [base];
        s.rw = null;
      },
    );
    r.step(
      {
        title: 'Server gửi tiếp: không còn ai nhận',
        note: (
          <>
            <p>
              Server gửi dữ liệu mới tới <code>{PUB}:50000</code>. Router tra bảng: không có dòng nào, nên <b>vứt gói</b>. Kết nối đã "chết"
              âm thầm; phải đợi TCP gửi lại nhiều lần rồi bỏ cuộc (trên Linux có thể tới ~15 phút) thì ứng dụng mới biết. Một số NAT (như AWS
              NAT Gateway) gửi RST cho máy bên trong khi nó gửi tiếp trên dòng đã hết hạn, nên phía đó thấy lỗi nhanh hơn.
            </p>
            <p>
              Đây là lý do các ứng dụng chat, WebSocket, kết nối database gửi <b>keepalive/heartbeat</b> định kỳ: chỉ để giữ dòng NAT còn sống
              (bài <a href="#/lesson/heartbeat">Heartbeat</a>).
            </p>
          </>
        ),
        code: 'nat:@inkey,@drop',
        log: log.warn(`drop: không có NAT cho ${PUB}:50000`),
      },
      () => {
        s.nat.splice(base, 1);
        s.natHl = [];
        s.active = ['router'];
        s.pkts = [{ key: 'late', at: 'router', layers: [{ text: '✕ không có dòng NAT', tone: 'danger' }] }];
        rw('Gói tới cổng WAN', `${WEB}:443`, `${WEB}:443`, `${PUB}:50000`, '(bị vứt)');
      },
    );
  } else {
    r.step(
      {
        title: 'Đóng kết nối: router dọn dòng NAT',
        note: (
          <p>
            Điện thoại xem xong và đóng kết nối (FIN/ACK). Router theo dõi trạng thái TCP (conntrack), thấy kết nối kết thúc nên rút ngắn
            hạn của dòng NAT (Linux giữ thêm 120 giây ở trạng thái TIME_WAIT cho các gói đến muộn) rồi xoá. Cổng <code>50001</code> được trả
            lại để dùng cho kết nối khác.
          </p>
        ),
        code: 'rules.sh:7',
        log: log.net(`NAT remove ${PHONE}:50000 ⇄ ${PUB}:50001 (FIN)`),
      },
      () => {
        s.active = ['router'];
        s.pkts = [{ key: 'r2', at: 'phone', layers: L('SYN-ACK'), hidden: true }];
        s.nat.splice(base + 1, 1);
        s.natHl = [];
        s.rw = null;
      },
    );
  }

  /* ---------- Từ ngoài vào ---------- */
  r.step(
    {
      title: `Một máy lạ gõ cửa ${PUB}:8080`,
      note: (
        <p>
          Một máy trên Internet (có thể là bạn đang ở quán cà phê, cũng có thể là bot quét cổng) gửi gói SYN tới <code>{PUB}:8080</code>. Không
          ai trong LAN chủ động mở kết nối này trước.
        </p>
      ),
      log: log.net(`${STR}:41234 → ${PUB}:8080 (SYN)`),
    },
    () => {
      s.active = ['stranger'];
      s.natHl = [];
      s.pkts = [
        { key: 'late', at: 'router', layers: [{ text: '✕ không có dòng NAT', tone: 'danger' }], hidden: true },
        { key: 'in', at: 'stranger', layers: L('SYN') },
      ];
      rw('Gói vừa tới từ Internet', `${STR}:41234`, `${STR}:41234`, `${PUB}:8080`, `${PUB}:8080`);
      s.rw!.hl = [2];
    },
  );
  if (!pf) {
    r.step(
      {
        title: 'Không có dòng NAT: gói bị bỏ',
        note: (
          <>
            <p>
              Router tra (TCP, <code>{PUB}</code>, <code>8080</code>): không có. Nó không biết gói này dành cho máy nào trong LAN, nên{' '}
              <b>bỏ</b> (thường là im lặng). Máy lạ chỉ thấy timeout.
            </p>
            <p>
              Hệ quả quan trọng: máy sau NAT <b>gọi ra</b> được, nhưng <b>không nhận kết nối từ ngoài vào</b>. Đó là lý do bạn không tự host web
              ở nhà được nếu không cấu hình gì, và vì sao gọi video P2P cần kỹ thuật như STUN/TURN (bài{' '}
              <a href="#/lesson/chat-realtime">Chat & P2P</a>).
            </p>
          </>
        ),
        code: 'nat:@inkey,@drop',
        log: log.warn(`drop: không có NAT cho ${PUB}:8080`),
      },
      () => {
        s.active = ['router'];
        s.pkts = [{ key: 'in', at: 'router', layers: [{ text: '✕ bỏ', tone: 'danger' }, 'TCP SYN'] }];
        rw('Router tra bảng (đi vào)', `${STR}:41234`, `${STR}:41234`, `${PUB}:8080`, '(không có dòng → bỏ)');
      },
    );
  } else {
    r.step(
      {
        title: 'Port forward: dòng tĩnh dẫn vào NAS',
        note: (
          <>
            <p>
              Lần này bảng có sẵn dòng <b>tĩnh</b> do bạn cấu hình: <code>{PUB}:8080</code> → <code>{NAS}:80</code>. Router viết lại đích và
              đẩy gói vào NAS. Đó chính là <b>port forwarding</b>: tự tay tạo trước một dòng NAT để kết nối từ ngoài vào có chỗ để đi.
            </p>
          </>
        ),
        code: 'rules.sh:2-3',
        log: log.ok(`DNAT :8080 → ${NAS}:80`),
      },
      () => {
        s.active = ['nas'];
        s.natHl = [0];
        s.pkts = [{ key: 'in', at: 'nas', layers: L('SYN') }];
        rw('Router viết lại header (port forward)', `${STR}:41234`, `${STR}:41234`, `${PUB}:8080`, `${NAS}:80`);
      },
    );
    r.step(
      {
        title: 'NAS trả lời, router đổi nguồn về IP public',
        note: (
          <>
            <p>
              NAS trả lời từ <code>{NAS}:80</code>. Khi đi ra, router dịch nguồn ngược lại thành <code>{PUB}:8080</code>, để máy lạ nhận được
              phản hồi từ đúng địa chỉ nó đã gọi.
            </p>
            <p className="muted">
              Mở port forward là mở cửa nhà ra Internet: dịch vụ phía sau phải được cập nhật bảo mật và có mật khẩu mạnh.
            </p>
          </>
        ),
        code: 'nat:@rewrite',
        log: log.net(`${NAS}:80 → ${PUB}:8080 → ${STR}`),
      },
      () => {
        s.active = ['stranger'];
        s.pkts = [
          { key: 'in', at: 'nas', layers: L('SYN'), hidden: true },
          { key: 'out', at: 'stranger', layers: L('SYN-ACK') },
        ];
        rw('Router viết lại header (phản hồi)', `${NAS}:80`, `${PUB}:8080`, `${STR}:41234`, `${STR}:41234`);
      },
    );
    r.step(
      {
        title: 'Gõ cửa cổng khác (:22): vẫn bị bỏ',
        note: (
          <p>
            Máy lạ thử tiếp <code>{PUB}:22</code> (SSH). Không có dòng NAT nào cho cổng 22, nên router <b>bỏ gói</b>. Port forward chỉ mở
            đúng cổng bạn khai báo; mọi kết nối từ ngoài vào khác vẫn không có đường vào LAN.
          </p>
        ),
        code: 'nat:@inkey,@drop',
        log: log.warn(`drop: không có NAT cho ${PUB}:22`),
      },
      () => {
        s.active = ['router'];
        s.natHl = [];
        s.pkts = [
          { key: 'out', at: 'stranger', layers: L('SYN-ACK'), hidden: true },
          { key: 'in22', at: 'router', layers: [{ text: '✕ bỏ', tone: 'danger' }, 'TCP SYN :22'] },
        ];
        rw('Router tra bảng (đi vào)', `${STR}:41240`, `${STR}:41240`, `${PUB}:22`, '(không có dòng → bỏ)');
      },
    );
  }

  r.step(
    {
      title: 'Tổng kết: NAT = viết lại địa chỉ + nhớ bảng',
      note: (
        <>
          <p>
            Đi ra: router thay <b>nguồn</b> riêng bằng IP public (và cổng nếu cần), ghi một dòng vào bảng. Đi vào: router tra bảng bằng{' '}
            <b>đích</b> public để tìm máy bên trong. Không có dòng ⇒ bỏ gói. Port forwarding là dòng tĩnh tạo sẵn. Dòng động sẽ hết hạn nếu im
            lặng.
          </p>
          <p>
            Thử đổi Inputs: bật/tắt <b>port forwarding</b> để thấy gói từ ngoài vào bị bỏ hay đi vào NAS; bật <b>kết nối im lặng quá lâu</b> để
            thấy vì sao cần heartbeat.
          </p>
        </>
      ),
      log: log.ok('NAT: 1 IP public cho cả LAN'),
    },
    () => {
      s.active = [];
      s.natHl = [];
      s.pkts = s.pkts.map((p) => ({ ...p, hidden: true }));
    },
  );
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const on = (id: string) => s.active.includes(id);
  const at = (p: Pos) => s.pkts.some((k) => !k.hidden && k.at === p);
  return (
    <Stage label="NAT">
      <Box x={8} y={24} w={300} h={310} title="LAN nhà bạn (địa chỉ riêng)" sub="192.168.1.0/24" tone="hw" dashed />
      <Box x={612} y={24} w={340} h={310} title="Internet (địa chỉ public)" tone="net" dashed />

      <Wire from={[204, 112]} to={[360, 160]} tone="hw" active={at('lap')} />
      <Wire from={[204, 192]} to={[360, 175]} tone="hw" active={at('phone')} />
      <Wire from={[204, 272]} to={[360, 195]} tone="hw" active={at('nas')} />
      <Wire from={[560, 160]} to={[760, 112]} tone="net" active={at('web')} />
      <Wire from={[560, 195]} to={[760, 262]} tone="net" active={at('stranger')} />

      <Box x={24} y={80} w={180} h={64} title="Laptop" sub={LAP} tone="app" active={on('lap')} />
      <Box x={24} y={160} w={180} h={64} title="Điện thoại" sub={PHONE} tone="app" active={on('phone')} />
      <Box x={24} y={240} w={180} h={64} title="NAS (web :80)" sub={NAS} tone="app" active={on('nas')} />

      <Box x={360} y={110} w={200} h={130} title="Router NAT" sub="bảng NAT ở dưới" tone="kernel" active={on('router')}>
        <Label x={12} y={72} size={13} mono tone="hw">
          LAN 192.168.1.1
        </Label>
        <Label x={12} y={98} size={13} mono tone="net">
          WAN {PUB}
        </Label>
      </Box>

      <Box x={760} y={80} w={180} h={64} title="Web server" sub={`${WEB}:443`} tone="app" active={on('web')} />
      <Box x={760} y={230} w={180} h={64} title="Máy lạ" sub={STR} tone="danger" active={on('stranger')} />

      {s.pkts.map((p) => (
        <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} visible={!p.hidden} />
      ))}

      <Html x={8} y={346} w={600} h={188}>
        <MiniTable
          title="Bảng NAT của router"
          tone="kernel"
          head={['Proto', 'Bên trong (LAN)', 'Bên ngoài (public)', 'Đích', 'Hạn']}
          rows={s.nat.map((n) => [n.proto, n.inside, n.outside, n.dst, n.ttl])}
          highlight={s.natHl}
          empty="(trống: chưa ai đi ra ngoài)"
        />
      </Html>
      <Html x={620} y={346} w={332} h={188}>
        <MiniTable
          title={s.rw ? s.rw.title : 'Router viết lại header'}
          tone="net"
          head={['Trường', 'Địa chỉ:cổng']}
          rows={s.rw ? s.rw.rows : []}
          highlight={s.rw ? s.rw.hl : []}
          empty="(chưa có gói nào)"
        />
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần NAT?</h2>
      <p>
        IPv4 chỉ có khoảng 4,3 tỷ địa chỉ, ít hơn số thiết bị trên thế giới. Giải pháp tạm thời (đã kéo dài hơn 30 năm): trong nhà và công ty
        dùng <b>địa chỉ riêng</b> (<code>10.0.0.0/8</code>, <code>172.16.0.0/12</code>, <code>192.168.0.0/16</code>), chỉ router ở biên có
        IP public, và router <b>dịch</b> địa chỉ cho mọi máy phía sau.
      </p>

      <h2>Cách hoạt động</h2>
      <table>
        <thead>
          <tr>
            <th>Chiều</th>
            <th>Router làm gì</th>
            <th>Tra bảng bằng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>LAN → Internet</td>
            <td>Thay IP nguồn (và cổng nguồn) bằng IP public; tạo/làm mới dòng NAT</td>
            <td>IP:cổng nguồn bên trong</td>
          </tr>
          <tr>
            <td>Internet → LAN</td>
            <td>Thay IP đích (và cổng đích) bằng địa chỉ bên trong</td>
            <td>IP:cổng đích public</td>
          </tr>
          <tr>
            <td>Không có dòng khớp</td>
            <td>Bỏ gói</td>
            <td>-</td>
          </tr>
        </tbody>
      </table>
      <ul>
        <li>
          <b>NAT cơ bản (1:1)</b>: chỉ đổi IP. Mỗi máy bên trong cần một IP public riêng.
        </li>
        <li>
          <b>PAT / NAPT / masquerade</b>: đổi cả cổng, nhiều máy dùng chung một IP. Đây là loại phổ biến nhất.
        </li>
        <li>
          <b>Port forwarding (DNAT tĩnh)</b>: dòng tạo sẵn để kết nối từ ngoài vào được dẫn tới một máy cụ thể.
        </li>
      </ul>
      <p>
        Thuật ngữ trên Linux: <b>SNAT</b> viết lại <i>nguồn</i> (đi ra; <code>MASQUERADE</code> là SNAT tự lấy IP của cổng ra),{' '}
        <b>DNAT</b> viết lại <i>đích</i> (đi vào, port forward). Bảng NAT chính là bảng <b>conntrack</b> của kernel: mỗi dòng là một kết
        nối, khoá bằng bộ 5 (proto, IP và cổng hai đầu).
      </p>

      <h2>Vì sao máy sau NAT không nhận được kết nối từ ngoài vào?</h2>
      <p>
        Gói đi vào chỉ được dịch khi tìm thấy dòng NAT khớp, mà dòng động chỉ sinh ra khi máy bên trong <b>gửi ra trước</b>. Một gói SYN
        lạ tới IP public không khớp dòng nào, router không biết giao cho máy nào trong hàng trăm máy phía sau, nên bỏ. Muốn nhận kết nối
        vào phải có dòng tĩnh (port forward), hoặc máy bên trong chủ động mở kết nối ra ngoài trước (reverse tunnel, WebSocket tới server,
        STUN/hole punching cho P2P).
      </p>
      <p>
        Thêm một lớp nữa: nếu IP WAN của router nhà là <code>100.64.x.x</code> (hoặc khác IP mà <code>curl ifconfig.me</code> trả về),
        nhà mạng đang dùng <b>CGNAT</b>: bạn nằm sau hai tầng NAT, port forward ở router nhà cũng không giúp được.
      </p>
      <p className="muted">
        Giả mã ở bài nhớ cả đích trong mỗi dòng (giống conntrack của Linux): gói vào phải đến từ đúng IP:cổng mà máy bên trong đã gọi. Một
        số NAT dễ dãi hơn (endpoint-independent, "full cone"): đã mở <code>{PUB}:50000</code> thì ai gửi vào cổng đó cũng được dịch. Loại NAT
        quyết định hole punching cho P2P có thành công hay phải dùng TURN.
      </p>

      <h2>Hiểu nhầm và lỗi hay gặp</h2>
      <ul>
        <li>
          <b>"NAT là tường lửa."</b> NAT tình cờ chặn kết nối từ ngoài vào, nhưng nó không được thiết kế để bảo mật. Hãy dùng firewall thật.
        </li>
        <li>
          <b>Kết nối dài bị đứt âm thầm</b> sau vài phút im lặng: dòng NAT đã hết hạn. Bật TCP keepalive hoặc gửi heartbeat ở tầng ứng dụng.
          Cẩn thận: keepalive mặc định của Linux chỉ bắt đầu sau <code>tcp_keepalive_time = 7200</code> giây, lâu hơn idle timeout của
          hầu hết NAT (AWS NAT Gateway 350 giây). Phải hạ xuống, ví dụ 60 giây, hoặc cấu hình keepalive trong driver/connection pool.
        </li>
        <li>
          <b>Bảng conntrack đầy</b>: server nhận rất nhiều kết nối ngắn qua NAT/iptables, <code>dmesg</code> báo{' '}
          <code>nf_conntrack: table full, dropping packet</code> và kết nối mới bị rơi ngẫu nhiên. Xem{' '}
          <code>sysctl net.netfilter.nf_conntrack_count</code> so với <code>nf_conntrack_max</code>.
        </li>
        <li>
          <b>Rate limit theo IP chặn nhầm cả công ty</b>: hàng trăm người dùng sau một NAT trông như một IP duy nhất với server của bạn.
        </li>
        <li>
          <b>Hết cổng NAT</b> (port exhaustion): server gọi API bên ngoài qua một NAT gateway với hàng chục nghìn kết nối đồng thời tới cùng một
          đích có thể cạn cổng. Trên AWS, NAT Gateway giới hạn ~55.000 kết nối đồng thời tới mỗi đích.
        </li>
        <li>
          <b>Log server chỉ thấy IP của proxy/NAT</b>: nếu có load balancer ở giữa, IP gốc có thể được proxy chuyển qua <code>X-Forwarded-For</code>. NAT thông thường không thêm header HTTP; chỉ tin header từ proxy đã được cấu hình tin cậy.
        </li>
      </ul>

      <h2>Liên hệ thực tế với backend</h2>
      <p>
        VM trong private subnet trên cloud ra Internet qua <b>NAT gateway</b>. Docker dùng NAT (iptables MASQUERADE) cho container ra ngoài,
        và <code>docker run -p 8080:80</code> chính là một port forward (DNAT). Kubernetes Service cũng dùng DNAT để đưa gói tới pod.
      </p>
      <pre>
        <code>{`curl ifconfig.me                  # IP public mà server nhìn thấy
ip addr                           # IP riêng của máy bạn
ss -tn state established          # cổng nguồn tạm mà kernel đã chọn cho từng kết nối
sudo conntrack -L -p tcp          # bảng NAT/conntrack trên Linux, ví dụ:
# tcp 6 431999 ESTABLISHED src=192.168.1.10 dst=203.0.113.10 sport=50000 dport=443
#     src=203.0.113.10 dst=113.22.5.7 sport=443 dport=50000 [ASSURED]
sudo iptables -t nat -L -n -v     # các luật NAT (Docker thêm vào đây)
sysctl net.ipv4.tcp_keepalive_time net.netfilter.nf_conntrack_tcp_timeout_established`}</code>
      </pre>
      <p>
        Xem NAT trong bức tranh tổng thể ở bài <a href="#/lesson/request-journey">Hành trình của một request</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'nat',
  section: 'net',
  order: 124,
  stage: 2,
  title: 'NAT: nhiều máy dùng chung một IP public',
  short: 'NAT',
  level: 'Fresher',
  summary: 'Máy bạn có IP 192.168.x.x nhưng vẫn ra Internet được. Router NAT viết lại địa chỉ, cổng và nhớ bảng ánh xạ.',
  code: [
    { name: 'nat', lang: 'go', source: '', variants: NAT, caption: 'Router NAT/PAT xử lý gói hai chiều (giả mã)' },
    { name: 'rules.sh', lang: 'shell', source: RULES, caption: 'Cấu hình tương đương trên router Linux' },
  ],
  inputs: [
    { key: 'pf', label: 'Bật port forwarding :8080 → NAS', type: 'toggle', hint: 'Tắt: mọi gói từ ngoài vào đều bị bỏ.' },
    { key: 'idle', label: 'Kết nối của laptop im lặng quá lâu', type: 'toggle', hint: 'Xem dòng NAT hết hạn.' },
  ],
  defaults: { pf: true, idle: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'kernel', label: 'Router NAT / bảng NAT' },
    { tone: 'hw', label: 'LAN (địa chỉ riêng)' },
    { tone: 'net', label: 'Internet (địa chỉ public)' },
    { tone: 'danger', label: 'Gói bị bỏ / máy lạ' },
  ],
};

export default lesson;
