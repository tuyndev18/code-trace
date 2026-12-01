import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type HostId = 'an' | 'binh' | 'printer' | 'server' | 'chi';
type Pos = HostId | 'swA' | 'rA' | 'wan' | 'rB' | 'swB';

interface Host {
  name: string;
  ip: string;
  mac: string;
  x: number;
  y: number;
  lan: 'A' | 'B';
}

const HOSTS: Record<HostId, Host> = {
  an: { name: 'PC An', ip: '192.168.1.10', mac: '3c:52:82:00:00:0a', x: 20, y: 70, lan: 'A' },
  binh: { name: 'PC Bình', ip: '192.168.1.11', mac: '3c:52:82:00:00:0b', x: 20, y: 168, lan: 'A' },
  printer: { name: 'Máy in', ip: '192.168.1.50', mac: 'f4:81:39:00:00:32', x: 20, y: 266, lan: 'A' },
  server: { name: 'Server', ip: '10.0.2.20', mac: '52:54:00:00:02:14', x: 810, y: 100, lan: 'B' },
  chi: { name: 'Laptop Chi', ip: '10.0.2.21', mac: '3c:52:82:00:02:15', x: 810, y: 236, lan: 'B' },
};
const HW = 130;
const HH = 78;

const RA_MAC = '00:1a:2b:00:01:fe';
const RB_MAC = '00:1a:2b:00:02:fe';
const BCAST = 'ff:ff:ff:ff:ff:ff';

const AT: Record<Pos, [number, number]> = {
  an: [222, 109],
  binh: [222, 207],
  printer: [222, 305],
  swA: [306, 224],
  rA: [406, 284],
  wan: [480, 317],
  rB: [554, 284],
  swB: [654, 224],
  server: [742, 139],
  chi: [742, 275],
};

interface Pkt {
  key: string;
  at: Pos;
  layers: PacketLayer[];
  hidden?: boolean;
}

interface FrameInfo {
  hop: string;
  l2: string;
  dstMac: string;
  srcMac: string;
  srcIp: string;
  dstIp: string;
  hl: number[];
}

interface Item {
  who: string;
  text: string;
  tone: Tone;
}

interface S {
  active: string[];
  nicOn: string[];
  pkts: Pkt[];
  frame: FrameInfo | null;
  panelTitle: string;
  items: Item[];
}

const ETH: PacketLayer[] = ['ETH', 'IP', 'data'];
const WANL: PacketLayer[] = [{ text: 'WAN', tone: 'net' }, 'IP', 'data'];

const IP_ADDR = `$ ip addr show eth0            # chạy trên PC An
2: eth0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 state UP
    link/ether 3c:52:82:00:00:0a brd ff:ff:ff:ff:ff:ff
    inet 192.168.1.10/24 brd 192.168.1.255 scope global eth0
$ ip route
default via 192.168.1.1 dev eth0
192.168.1.0/24 dev eth0 proto kernel scope link src 192.168.1.10
`;

const NIC_C = `// Kernel gửi một gói IP: chọn MAC đích cho frame
void send_ip(packet *p) {
  frame f;
  f.src_mac = my_nic.mac;              // MAC của card mạng mình
  if (same_lan(p->dst_ip))             // đích cùng LAN?
    f.dst_mac = mac_of(p->dst_ip);     // có: giao thẳng cho máy đó
  else
    f.dst_mac = mac_of(GATEWAY_IP);    // không: giao cho router
  f.payload = p;                       // gói IP nằm trong frame
  nic_transmit(&f);                    // card mạng đẩy bit ra dây
}

// Card mạng nhận: lọc frame trước khi làm phiền CPU
void nic_receive(frame *f) {
  if (f->dst_mac != my_nic.mac && f->dst_mac != BROADCAST)
    return;                            // không phải của mình: bỏ
  raise_interrupt();                   // báo kernel có frame mới
}

// Router: bóc frame cũ, giữ gói IP, đóng frame mới
void router_forward(frame *in) {
  packet *p = in->payload;             // địa chỉ IP giữ nguyên
  if (is_broadcast(in)) return;        // broadcast không qua router
  if (--p->ttl == 0) return;           // TTL hết: bỏ gói, báo ICMP
  port *out = lookup_route(p->dst_ip); // chọn cổng ra (bài Định tuyến)
  send_on(out, p);                     // frame mới cho chặng kế tiếp
}
`;

const CHEAT: Item[] = [
  { who: 'MAC', text: '48 bit · gắn với card mạng · dùng trong 1 LAN', tone: 'hw' },
  { who: 'IP', text: '32 bit · theo vị trí trong mạng · dùng đầu-cuối', tone: 'net' },
  { who: 'LAN', text: 'mạng gần: switch, nhanh, của bạn', tone: 'hw' },
  { who: 'WAN', text: 'nối LAN ở xa: router + đường thuê ISP', tone: 'net' },
];

function build(inputs: Record<string, unknown>) {
  const scenario = String(inputs.scenario ?? 'server');
  const r = recorder<S>({
    active: [],
    nicOn: [],
    pkts: [],
    frame: null,
    panelTitle: 'Ghi nhớ',
    items: CHEAT,
  });
  const s = r.state;
  const one = (key: string, at: Pos, layers: PacketLayer[] = ETH) => {
    s.pkts = [{ key, at, layers }];
  };

  /* ---------- Phần chung: các khái niệm ---------- */
  r.step({
    title: 'Hai văn phòng, hai mạng LAN',
    note: (
      <>
        <p>
          Công ty có văn phòng ở Hà Nội (<b>LAN A</b>) và chi nhánh ở Sài Gòn (<b>LAN B</b>). Trong mỗi văn phòng, các máy cắm dây
          vào một <b>switch</b>. Hai văn phòng cách nhau hơn 1.000 km, nối với nhau bằng một đường truyền thuê của nhà mạng: đó là{' '}
          <b>WAN</b>.
        </p>
        <p>Bài này trả lời hai câu: mỗi máy được gọi tên bằng gì, và một gói dữ liệu đi từ máy này sang máy kia ra sao.</p>
      </>
    ),
    log: log.os('2 LAN · 2 router · 1 đường WAN'),
  });
  r.step(
    {
      title: 'NIC: cửa ra vào mạng của mỗi máy',
      note: (
        <>
          <p>
            Mọi thiết bị muốn vào mạng đều cần một <b>NIC</b> (Network Interface Card): cổng Ethernet trên mainboard hoặc chip Wi-Fi.
            NIC biến dữ liệu thành tín hiệu điện/sóng và ngược lại. Ô <b>NIC</b> nhỏ cạnh mỗi máy chính là nó.
          </p>
          <p>
            Router đặc biệt hơn: nó có <b>nhiều NIC</b>, mỗi NIC cắm vào một mạng khác nhau. Router A có một cổng ở LAN A và một cổng
            ra WAN.
          </p>
        </>
      ),
      code: 'ip-addr.txt:1-2',
      log: log.os('eth0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500'),
    },
    () => {
      s.nicOn = ['an', 'binh', 'printer', 'server', 'chi'];
      s.active = ['rA', 'rB'];
    },
  );
  r.step(
    {
      title: 'Địa chỉ MAC: tên khắc sẵn trên card mạng',
      note: (
        <>
          <p>
            Mỗi NIC có một địa chỉ <b>MAC</b> dài 48 bit, viết thành 6 byte hệ 16: <code>3c:52:82:00:00:0a</code>. Ba byte đầu là mã
            nhà sản xuất (OUI), ba byte sau do nhà sản xuất tự đánh số. Địa chỉ này được ghi vào card từ lúc xuất xưởng.
          </p>
          <p>
            MAC chỉ có ý nghĩa <b>bên trong một LAN</b>. Switch dùng nó để biết đưa frame tới cổng nào. Ra khỏi LAN, không ai còn
            nhìn thấy MAC của An nữa.
          </p>
        </>
      ),
      code: 'ip-addr.txt:3',
      log: log.os('link/ether 3c:52:82:00:00:0a'),
    },
    () => {
      s.nicOn = [];
      s.active = ['an'];
      s.items = [
        { who: '3c:52:82', text: 'OUI: mã nhà sản xuất card', tone: 'hw' },
        { who: '00:00:0a', text: 'số thứ tự do hãng tự đặt', tone: 'hw' },
        { who: BCAST, text: 'MAC broadcast: gửi mọi máy trong LAN', tone: 'danger' },
      ];
      s.panelTitle = 'Đọc một địa chỉ MAC';
    },
  );
  r.step(
    {
      title: 'Địa chỉ IP: địa chỉ theo nơi máy đang ở',
      note: (
        <>
          <p>
            <b>IP</b> (IPv4) dài 32 bit, viết thành 4 số: <code>192.168.1.10</code>. Khác MAC, IP không gắn với phần cứng mà do{' '}
            <b>mạng cấp</b> (admin đặt tay hoặc <a href="#/lesson/dhcp">DHCP</a> cấp tự động). Phần đầu của IP cho biết máy thuộc mạng
            nào, phần sau là số của máy trong mạng đó (bài <a href="#/lesson/subnet">Subnet</a>).
          </p>
          <p>
            Mang laptop của An vào Sài Gòn: MAC vẫn là <code>…:0a</code>, nhưng IP sẽ đổi thành <code>10.0.2.x</code>. Giống như số
            CCCD (MAC) đi theo người, còn địa chỉ nhà (IP) đổi khi bạn chuyển nhà.
          </p>
        </>
      ),
      code: 'ip-addr.txt:4',
      log: log.os('inet 192.168.1.10/24'),
    },
    () => {
      s.items = [
        { who: 'MAC', text: 'như số CCCD: đi theo card', tone: 'hw' },
        { who: 'IP', text: 'như địa chỉ nhà: đổi khi chuyển', tone: 'net' },
        { who: '192.168.1', text: 'phần mạng: "LAN A"', tone: 'net' },
        { who: '.10', text: 'phần máy: "máy số 10"', tone: 'app' },
      ];
      s.panelTitle = 'MAC hay IP?';
    },
  );
  r.step(
    {
      title: 'LAN: các máy ở gần nối qua switch',
      note: (
        <>
          <p>
            <b>LAN</b> (Local Area Network) là mạng trong một phạm vi nhỏ: một phòng, một toà nhà. Các máy cắm vào <b>switch</b>, và
            dữ liệu đi trong LAN dưới dạng <b>frame Ethernet</b>, có ghi MAC nguồn và MAC đích.
          </p>
          <p>
            LAN do chính bạn sở hữu: dây ngắn, tốc độ cao (1–10 Gbit/s), độ trễ dưới 1 ms, gần như miễn phí khi đã lắp xong.
          </p>
        </>
      ),
      log: log.net('LAN A: 192.168.1.0/24 · LAN B: 10.0.2.0/24'),
    },
    () => {
      s.active = ['swA', 'swB'];
      s.items = CHEAT;
      s.panelTitle = 'Ghi nhớ';
    },
  );
  r.step(
    {
      title: 'WAN: nối các LAN ở xa với nhau',
      note: (
        <>
          <p>
            <b>WAN</b> (Wide Area Network) trải qua thành phố, quốc gia. Bạn không tự kéo cáp 1.000 km được, nên phải <b>thuê</b> của
            nhà mạng (ISP). Đường WAN chậm hơn, đắt hơn, độ trễ hàng chục ms.
          </p>
          <p>
            Ở hai đầu WAN là hai <b>router</b>. Router là thiết bị đứng ở <b>biên</b> giữa các mạng: nó nhận gói từ mạng này và chuyển
            sang mạng khác. Internet thực chất là một WAN khổng lồ nối hàng triệu LAN.
          </p>
        </>
      ),
      log: log.net('WAN: Router A 100.64.0.1 ⇄ Router B 100.64.0.2'),
    },
    () => {
      s.active = ['rA', 'rB', 'wan'];
    },
  );

  /* ---------- Kịch bản ---------- */
  if (scenario === 'binh') {
    const an = HOSTS.an;
    const b = HOSTS.binh;
    r.step(
      {
        title: 'An gửi dữ liệu cho Bình (cùng LAN)',
        note: (
          <>
            <p>
              Ứng dụng trên máy An muốn gửi tới <code>{b.ip}</code>. Kernel tạo gói <b>IP</b>: nguồn <code>{an.ip}</code>, đích{' '}
              <code>{b.ip}</code>. Gói IP chỉ nói "từ ai tới ai", chưa nói đi qua dây nào.
            </p>
            <p>
              Kernel so địa chỉ với bảng route: <code>192.168.1.0/24 dev eth0</code>, đích nằm ngay trong LAN của mình. Vậy không cần
              router, gửi thẳng.
            </p>
          </>
        ),
        code: 'nic.c:2-6',
        log: log.os(`ip route get ${b.ip} → dev eth0 (trực tiếp)`),
      },
      () => {
        s.active = ['an'];
        s.frame = { hop: 'chưa gửi', l2: 'Ethernet', dstMac: '?', srcMac: an.mac, srcIp: an.ip, dstIp: b.ip, hl: [2, 3] };
        s.items = [
          { who: 'đích', text: `${b.ip} cùng mạng 192.168.1.0/24`, tone: 'net' },
          { who: '→', text: 'giao thẳng, MAC đích = MAC của Bình', tone: 'ok' },
        ];
        s.panelTitle = 'Kernel của An quyết định';
      },
    );
    r.step(
      {
        title: 'Bọc gói IP trong frame Ethernet',
        note: (
          <>
            <p>
              Để đi trên dây Ethernet, gói IP được bỏ vào một <b>frame</b>. Header frame ghi <b>MAC đích</b> = MAC của Bình,{' '}
              <b>MAC nguồn</b> = MAC của An. (An biết MAC của Bình nhờ <a href="#/lesson/switch-arp">ARP</a>, bài sau.)
            </p>
            <p className="muted">Lớp ngoài cùng là thứ thiết bị trên đường đọc đầu tiên. Đó là ý tưởng "đóng gói".</p>
          </>
        ),
        code: 'nic.c:4,6,9',
        log: log.os(`frame ${an.mac} → ${b.mac}`),
      },
      () => {
        s.frame = { hop: 'An → switch A', l2: 'Ethernet', dstMac: b.mac, srcMac: an.mac, srcIp: an.ip, dstIp: b.ip, hl: [0, 1] };
      },
    );
    r.step(
      {
        title: 'NIC của An đẩy frame lên dây',
        note: <p>Kernel đưa frame cho driver, NIC chuyển thành tín hiệu điện chạy trên cáp mạng tới switch A.</p>,
        code: 'nic.c:10',
        log: log.net('An NIC tx 1 frame'),
      },
      () => {
        s.active = ['an'];
        s.nicOn = ['an'];
        s.frame!.hl = [];
        one('f1', 'an');
      },
    );
    r.step(
      {
        title: 'Switch đọc MAC đích, chọn đúng một cổng',
        note: (
          <>
            <p>
              Switch chỉ nhìn <b>MAC đích</b>. Nó đã biết <code>{b.mac}</code> nằm ở cổng nối với PC Bình, nên chỉ đẩy frame ra đúng
              cổng đó. Máy in và router không nhận được gì.
            </p>
            <p className="muted">
              Switch không đọc IP. Nó học MAC nào ở cổng nào bằng cách quan sát frame (bài <a href="#/lesson/switch-arp">Switch & ARP</a>
              ).
            </p>
          </>
        ),
        log: log.net(`switch A: dst ${b.mac} → cổng của Bình`),
      },
      () => {
        s.nicOn = [];
        s.active = ['swA'];
        s.frame!.hl = [0];
        one('f1', 'swA');
      },
    );
    r.step(
      {
        title: 'NIC của Bình: MAC đích khớp, nhận frame',
        note: (
          <p>
            Card mạng của Bình so MAC đích với MAC của chính nó: khớp. Nó chép frame vào RAM và báo kernel bằng <b>interrupt</b>. Nếu
            không khớp, card âm thầm bỏ đi mà CPU không hề biết.
          </p>
        ),
        code: 'nic.c:15-17',
        log: log.ok(`Bình NIC: dst ${b.mac} = MAC của tôi → nhận`),
      },
      () => {
        s.active = ['binh'];
        s.nicOn = ['binh'];
        one('f1', 'binh');
        s.items = [
          { who: 'PC Bình', text: 'MAC khớp → nhận, báo kernel', tone: 'ok' },
          { who: 'Máy in', text: 'không thấy frame nào', tone: 'muted' },
          { who: 'Router A', text: 'không thấy frame nào', tone: 'muted' },
        ];
        s.panelTitle = 'Ai nhận được frame?';
      },
    );
    r.step(
      {
        title: 'Kernel của Bình bóc frame, đọc IP',
        note: (
          <p>
            Kernel bỏ header Ethernet, đọc header IP: đích <code>{b.ip}</code> đúng là mình, nên giao dữ liệu cho ứng dụng. Cả hành
            trình chỉ có <b>1 chặng</b>: không có router, không có WAN. Đó là lý do truyền file trong cùng LAN rất nhanh.
          </p>
        ),
        log: log.ok('Bình: IP đích là tôi → giao cho ứng dụng'),
      },
      () => {
        s.nicOn = [];
        one('f1', 'binh', ['IP', 'data']);
        s.frame = { hop: 'đã tới Bình', l2: '(đã bóc)', dstMac: '-', srcMac: '-', srcIp: an.ip, dstIp: b.ip, hl: [2, 3] };
      },
    );
  } else if (scenario === 'broadcast') {
    const an = HOSTS.an;
    r.step(
      {
        title: 'An gửi broadcast: "mọi người trong LAN ơi"',
        note: (
          <>
            <p>
              Có lúc máy cần nói với <b>tất cả</b> các máy cùng LAN, ví dụ hỏi "ai giữ IP này?" (<a href="#/lesson/switch-arp">ARP</a>)
              hay "ai cấp IP cho tôi?" (<a href="#/lesson/dhcp">DHCP</a>). Khi đó MAC đích là địa chỉ đặc biệt{' '}
              <code>{BCAST}</code>.
            </p>
          </>
        ),
        code: 'nic.c:15',
        log: log.os(`frame ${an.mac} → ${BCAST}`),
      },
      () => {
        s.active = ['an'];
        s.frame = { hop: 'An → switch A', l2: 'Ethernet', dstMac: BCAST, srcMac: an.mac, srcIp: an.ip, dstIp: '192.168.1.255', hl: [0] };
        s.items = [{ who: BCAST, text: 'gửi cho mọi máy trong LAN', tone: 'danger' }];
        s.panelTitle = 'MAC broadcast';
      },
    );
    r.step(
      {
        title: 'Frame broadcast rời máy An',
        note: <p>NIC của An đẩy frame lên dây tới switch, như mọi frame khác.</p>,
        code: 'nic.c:10',
        log: log.net('An NIC tx broadcast'),
      },
      () => {
        s.nicOn = ['an'];
        s.frame!.hl = [];
        s.pkts = [
          { key: 'b1', at: 'an', layers: ETH },
          { key: 'b2', at: 'an', layers: ETH, hidden: true },
          { key: 'b3', at: 'an', layers: ETH, hidden: true },
        ];
      },
    );
    r.step(
      {
        title: 'Switch nhân bản frame ra mọi cổng',
        note: (
          <p>
            Thấy MAC đích là broadcast, switch <b>nhân bản</b> frame và gửi ra <b>tất cả</b> các cổng, trừ cổng nó vừa nhận vào. Bình,
            máy in và router A đều nhận được một bản.
          </p>
        ),
        log: log.net('switch A: broadcast → flood mọi cổng'),
      },
      () => {
        s.nicOn = [];
        s.active = ['swA'];
        s.pkts = [
          { key: 'b1', at: 'swA', layers: ETH },
          { key: 'b2', at: 'swA', layers: ETH, hidden: true },
          { key: 'b3', at: 'swA', layers: ETH, hidden: true },
        ];
      },
    );
    r.step(
      {
        title: 'Mọi NIC trong LAN đều nhận',
        note: (
          <p>
            Với frame broadcast, phép kiểm tra trong card mạng luôn đúng, nên cả ba thiết bị đều chép frame và báo kernel. Đây là cái giá
            của broadcast: <b>mọi máy</b> đều phải dừng tay xử lý, kể cả máy không liên quan.
          </p>
        ),
        code: 'nic.c:15-17',
        log: [log.ok('Bình: nhận (broadcast)'), log.ok('Máy in: nhận (broadcast)'), log.ok('Router A: nhận trên cổng LAN')],
      },
      () => {
        s.active = ['binh', 'printer', 'rA'];
        s.nicOn = ['binh', 'printer'];
        s.pkts = [
          { key: 'b1', at: 'binh', layers: ETH },
          { key: 'b2', at: 'printer', layers: ETH },
          { key: 'b3', at: 'rA', layers: ETH },
        ];
        s.items = [
          { who: 'PC Bình', text: 'nhận (MAC đích là broadcast)', tone: 'ok' },
          { who: 'Máy in', text: 'nhận (MAC đích là broadcast)', tone: 'ok' },
          { who: 'Router A', text: 'nhận trên cổng LAN', tone: 'ok' },
          { who: 'LAN B', text: '?', tone: 'muted' },
        ];
        s.panelTitle = 'Ai nhận được frame?';
      },
    );
    r.step(
      {
        title: 'Router chặn broadcast: LAN B không thấy gì',
        note: (
          <>
            <p>
              Router A <b>không chuyển</b> broadcast sang WAN. Nếu router chuyển broadcast thì mỗi câu "ai ở đây?" sẽ lan ra cả
              Internet. Vì vậy broadcast dừng ở biên LAN.
            </p>
            <p>
              Định nghĩa quan trọng: <b>một LAN = một broadcast domain</b>, tập hợp các máy nhận được broadcast của nhau. Router là
              ranh giới.
            </p>
          </>
        ),
        code: 'nic.c:23',
        log: log.warn('Router A: broadcast → không chuyển ra WAN'),
      },
      () => {
        s.nicOn = [];
        s.active = ['rA'];
        s.pkts = [
          { key: 'b1', at: 'binh', layers: ETH, hidden: true },
          { key: 'b2', at: 'printer', layers: ETH, hidden: true },
          { key: 'b3', at: 'rA', layers: [{ text: '✕ dừng ở đây', tone: 'danger' }] },
        ];
        s.items[3] = { who: 'LAN B', text: 'không nhận gì: router chặn', tone: 'danger' };
      },
    );
  } else {
    const an = HOSTS.an;
    const sv = HOSTS.server;
    r.step(
      {
        title: 'An gửi dữ liệu cho Server ở Sài Gòn',
        note: (
          <>
            <p>
              Lần này đích là <code>{sv.ip}</code>. Kernel của An tạo gói IP: nguồn <code>{an.ip}</code>, đích <code>{sv.ip}</code>.
            </p>
            <p>
              Tra bảng route: <code>{sv.ip}</code> không thuộc <code>192.168.1.0/24</code>. Máy An không thể tự giao, nên phải nhờ{' '}
              <b>default gateway</b> <code>192.168.1.1</code> (router A).
            </p>
          </>
        ),
        code: 'ip-addr.txt:6',
        log: log.os(`ip route get ${sv.ip} → via 192.168.1.1`),
      },
      () => {
        s.active = ['an'];
        s.frame = { hop: 'chưa gửi', l2: 'Ethernet', dstMac: '?', srcMac: an.mac, srcIp: an.ip, dstIp: sv.ip, hl: [2, 3] };
        s.items = [
          { who: 'đích', text: `${sv.ip} KHÔNG thuộc 192.168.1.0/24`, tone: 'danger' },
          { who: '→', text: 'gửi cho gateway 192.168.1.1', tone: 'net' },
        ];
        s.panelTitle = 'Kernel của An quyết định';
      },
    );
    r.step(
      {
        title: 'Frame đầu tiên: MAC đích là của router A',
        note: (
          <>
            <p>
              Đây là chỗ hay nhầm nhất: <b>IP đích</b> vẫn là Server, nhưng <b>MAC đích</b> lại là MAC của router A. Frame chỉ cần đi
              được <b>chặng kế tiếp</b>, tức là tới router. Router lo phần còn lại.
            </p>
            <p className="muted">IP trả lời "đích cuối cùng là ai". MAC trả lời "chặng này giao cho ai".</p>
          </>
        ),
        code: 'nic.c:4,7-9',
        log: log.os(`frame ${an.mac} → ${RA_MAC} (router A)`),
      },
      () => {
        s.frame = { hop: 'chặng 1: An → router A', l2: 'Ethernet', dstMac: RA_MAC, srcMac: an.mac, srcIp: an.ip, dstIp: sv.ip, hl: [0] };
      },
    );
    r.step(
      {
        title: 'Frame rời máy An',
        note: <p>NIC của An đẩy frame lên dây. Mọi thứ giống hệt gửi cho máy cùng LAN; chỉ có MAC đích là khác.</p>,
        code: 'nic.c:10',
        log: log.net('An NIC tx 1 frame'),
      },
      () => {
        s.nicOn = ['an'];
        s.frame!.hl = [];
        one('f1', 'an');
      },
    );
    r.step(
      {
        title: 'Switch A chuyển frame tới cổng của router',
        note: (
          <p>
            Với switch, router chỉ là "một máy nữa" cắm vào một cổng. Nó đọc MAC đích <code>{RA_MAC}</code> và đẩy ra cổng nối router
            A.
          </p>
        ),
        log: log.net(`switch A: dst ${RA_MAC} → cổng router`),
      },
      () => {
        s.nicOn = [];
        s.active = ['swA'];
        one('f1', 'swA');
      },
    );
    r.step(
      {
        title: 'Router A bóc frame, đọc IP đích',
        note: (
          <>
            <p>
              NIC phía LAN của router A thấy MAC đích là của mình nên nhận. Router <b>bỏ header Ethernet</b> (nó đã làm xong nhiệm vụ
              chặng 1), đọc header IP: đích <code>{sv.ip}</code>, không phải mình.
            </p>
            <p>
              Router <b>trừ TTL</b> trong header IP đi 1 (về 0 thì bỏ gói, tránh gói chạy vòng mãi), rồi tra bảng định tuyến: mạng{' '}
              <code>10.0.2.0/24</code> nằm phía bên kia WAN. Chọn cổng WAN. (Chi tiết ở bài <a href="#/lesson/routing">Định tuyến</a>.)
            </p>
          </>
        ),
        code: 'nic.c:21-25',
        log: [log.ok('Router A: MAC đích là tôi → nhận'), log.net('route 10.0.2.0/24 → cổng WAN')],
      },
      () => {
        s.active = ['rA'];
        one('f1', 'rA', ['IP', 'data']);
        s.frame = { hop: 'trong router A', l2: '(đã bóc)', dstMac: '-', srcMac: '-', srcIp: an.ip, dstIp: sv.ip, hl: [3] };
      },
    );
    r.step(
      {
        title: 'Qua WAN: lớp ngoài khác, địa chỉ IP giữ nguyên',
        note: (
          <>
            <p>
              Trên đường WAN, router A bọc gói IP trong header của công nghệ mà nhà mạng dùng (cáp quang, MPLS, PPP…). Ở đây gọi chung
              là lớp <b>WAN</b>. Ánh sáng trong cáp quang đi khoảng 200 km mỗi ms, cáp thật lại vòng vèo dài hơn đường chim bay, nên
              một chiều Hà Nội → Sài Gòn mất khoảng 8–12 ms (ping khứ hồi ~20–30 ms), gấp hàng trăm lần trong LAN.
            </p>
            <p>
              Địa chỉ IP bên trong vẫn y nguyên: nguồn An, đích Server. Thứ duy nhất trong header IP bị đổi là <b>TTL</b> (giảm 1 ở mỗi
              router) và checksum của header (tính lại vì TTL đổi).
            </p>
          </>
        ),
        code: 'nic.c:26',
        log: log.net('WAN: Router A → Router B (~10 ms một chiều)'),
      },
      () => {
        s.active = ['wan'];
        one('f1', 'wan', WANL);
        s.frame = { hop: 'chặng 2: qua WAN', l2: 'WAN (ISP)', dstMac: 'không dùng MAC LAN', srcMac: '-', srcIp: an.ip, dstIp: sv.ip, hl: [0] };
      },
    );
    r.step(
      {
        title: 'Router B nhận, thấy đích nằm ngay trong LAN B',
        note: (
          <p>
            Router B bóc lớp WAN, đọc IP đích <code>{sv.ip}</code>. Mạng <code>10.0.2.0/24</code> nối <b>trực tiếp</b> vào cổng LAN của
            nó, nên đây là chặng cuối.
          </p>
        ),
        code: 'nic.c:21-25',
        log: log.net('Router B: 10.0.2.0/24 nối trực tiếp'),
      },
      () => {
        s.active = ['rB'];
        one('f1', 'rB', ['IP', 'data']);
        s.frame = { hop: 'trong router B', l2: '(đã bóc)', dstMac: '-', srcMac: '-', srcIp: an.ip, dstIp: sv.ip, hl: [3] };
      },
    );
    r.step(
      {
        title: 'Frame mới cho chặng cuối',
        note: (
          <>
            <p>
              Router B đóng một <b>frame Ethernet mới</b>: MAC nguồn = MAC cổng LAN của router B, MAC đích = MAC của Server. So với
              frame ở chặng 1, <b>cả hai MAC đều đã khác</b>.
            </p>
            <p>Switch B đọc MAC đích và chuyển frame tới cổng của Server.</p>
          </>
        ),
        code: 'nic.c:26',
        log: [log.os(`frame ${RB_MAC} → ${sv.mac}`), log.net('switch B → cổng Server')],
      },
      () => {
        s.active = ['swB'];
        one('f1', 'swB');
        s.frame = { hop: 'chặng 3: router B → Server', l2: 'Ethernet', dstMac: sv.mac, srcMac: RB_MAC, srcIp: an.ip, dstIp: sv.ip, hl: [0, 1] };
      },
    );
    r.step(
      {
        title: 'Server nhận: IP nguồn vẫn là của An',
        note: (
          <>
            <p>
              NIC của Server thấy MAC đích khớp, nhận frame. Kernel bóc Ethernet, đọc IP: nguồn <code>{an.ip}</code>, đích là mình. Server
              biết chính xác ai gửi và sẽ trả lời về <code>{an.ip}</code>.
            </p>
            <p className="muted">
              Ở đây hai văn phòng dùng WAN riêng của công ty nên IP <code>192.168…</code> đi xuyên qua được. Nếu đi qua Internet công
              cộng, router sẽ phải đổi địa chỉ bằng <a href="#/lesson/nat">NAT</a>.
            </p>
          </>
        ),
        code: 'nic.c:15-17',
        log: log.ok(`Server: nhận gói từ ${an.ip}`),
      },
      () => {
        s.active = ['server'];
        s.nicOn = ['server'];
        one('f1', 'server');
        s.frame!.hl = [2, 3];
        s.items = [
          { who: 'chặng 1', text: 'MAC An → MAC router A', tone: 'hw' },
          { who: 'chặng 2', text: 'lớp WAN của nhà mạng', tone: 'net' },
          { who: 'chặng 3', text: 'MAC router B → MAC Server', tone: 'hw' },
          { who: 'IP', text: `${an.ip} → ${sv.ip} suốt đường`, tone: 'ok' },
          { who: 'TTL', text: '64 → 62: mỗi router trừ 1', tone: 'kernel' },
        ];
        s.panelTitle = 'Đổi gì ở từng chặng?';
      },
    );
  }

  /* ---------- Tổng kết ---------- */
  r.step(
    {
      title: 'Tổng kết: MAC theo chặng, IP theo hành trình',
      note: (
        <>
          <p>
            <b>MAC</b> đưa frame qua <b>một chặng</b> trong một LAN, và được thay mới ở mỗi router. <b>IP</b> mô tả cả hành trình từ
            máy nguồn tới máy đích; địa chỉ IP giữ nguyên suốt đường (trừ khi qua <a href="#/lesson/nat">NAT</a>), chỉ TTL giảm dần.{' '}
            <b>Switch</b> làm việc với MAC trong LAN, <b>router</b> làm việc với IP
            giữa các mạng. Broadcast không vượt qua router.
          </p>
          <p>
            Thử đổi <b>Kịch bản</b> trong tab Inputs: gửi cho Bình cùng LAN (1 chặng), gửi Server qua WAN (3 chặng), hoặc gửi broadcast
            để thấy ranh giới của LAN.
          </p>
        </>
      ),
      log: log.ok('MAC: từng chặng · IP: đầu-cuối'),
    },
    () => {
      s.active = [];
      s.nicOn = [];
      s.pkts = s.pkts.map((p) => ({ ...p, hidden: true }));
      s.items = CHEAT;
      s.panelTitle = 'Ghi nhớ';
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function HostBox({ id, h, active, nicOn }: { id: HostId; h: Host; active: boolean; nicOn: boolean }) {
  const right = h.lan === 'A';
  const tabX = right ? h.x + HW - 8 : h.x - 16;
  const cy = h.y + HH / 2;
  return (
    <g key={id}>
      <Box x={h.x} y={h.y} w={HW} h={HH} title={h.name} sub={h.ip} tone="app" active={active}>
        <Label x={right ? 12 : 20} y={64} size={12} mono tone="hw">
          {h.mac}
        </Label>
      </Box>
      <g className="tone-hw">
        <rect
          x={tabX}
          y={cy - 10}
          width={24}
          height={20}
          rx={4}
          style={{ fill: nicOn ? 'var(--tone)' : 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.5, transition: 'fill .3s' }}
        />
        <text x={tabX + 12} y={cy + 4} textAnchor="middle" fontSize={9} className="mono" style={{ fill: nicOn ? 'var(--bg)' : 'var(--tone)' }}>
          NIC
        </text>
      </g>
    </g>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const on = (id: string) => s.active.includes(id);
  const f = s.frame;
  const pktAt = (p: Pos) => s.pkts.some((k) => !k.hidden && k.at === p);
  return (
    <Stage label="LAN, WAN, NIC, MAC và IP">
      <Box x={8} y={26} w={392} h={326} title="LAN A · văn phòng Hà Nội" sub="192.168.1.0/24" tone="hw" dashed />
      <Box x={560} y={26} w={392} h={326} title="LAN B · chi nhánh Sài Gòn" sub="10.0.2.0/24" tone="hw" dashed />

      {(['an', 'binh', 'printer'] as HostId[]).map((id) => (
        <Wire key={id} from={[166, HOSTS[id].y + HH / 2]} to={[272, 207]} tone="hw" active={pktAt(id) || (pktAt('swA') && id === 'an')} />
      ))}
      {(['server', 'chi'] as HostId[]).map((id) => (
        <Wire key={id} from={[688, 207]} to={[794, HOSTS[id].y + HH / 2]} tone="hw" active={pktAt(id)} />
      ))}
      <Wire from={[340, 207]} to={[356, 207]} tone="hw" active={pktAt('rA') || pktAt('swA')} />
      <Wire from={[604, 207]} to={[620, 207]} tone="hw" active={pktAt('swB') || pktAt('rB')} />
      <Wire from={[420, 257]} to={[540, 257]} bend={120} tone="net" active={on('wan')} dashed />

      {(Object.keys(HOSTS) as HostId[]).map((id) => (
        <HostBox key={id} id={id} h={HOSTS[id]} active={on(id)} nicOn={s.nicOn.includes(id)} />
      ))}

      <Box x={272} y={172} w={68} h={70} title="Switch" tone="hw" active={on('swA')} />
      <Box x={620} y={172} w={68} h={70} title="Switch" tone="hw" active={on('swB')} />

      <Box x={356} y={157} w={100} h={100} title="Router A" sub="2 cổng" tone="net" active={on('rA')}>
        <Label x={10} y={62} size={12} mono tone="net">
          LAN .1.1
        </Label>
        <Label x={10} y={82} size={12} mono tone="net">
          WAN .0.1
        </Label>
      </Box>
      <Box x={504} y={157} w={100} h={100} title="Router B" sub="2 cổng" tone="net" active={on('rB')}>
        <Label x={10} y={62} size={12} mono tone="net">
          LAN .2.1
        </Label>
        <Label x={10} y={82} size={12} mono tone="net">
          WAN .0.2
        </Label>
      </Box>
      <Label x={480} y={348} anchor="middle" size={14} tone="net">
        WAN (đường thuê ISP)
      </Label>

      {s.pkts.map((p) => (
        <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} visible={!p.hidden} />
      ))}

      <Html x={8} y={364} w={560} h={172}>
        <MiniTable
          title={f ? `Frame trên dây · ${f.hop}` : 'Frame trên dây'}
          tone="hw"
          head={['Lớp', 'Trường', 'Giá trị', 'Ai đọc']}
          rows={
            f
              ? [
                  [f.l2, 'MAC đích', f.dstMac, 'switch, NIC nhận'],
                  [f.l2, 'MAC nguồn', f.srcMac, 'switch (để học)'],
                  ['IP', 'IP nguồn', f.srcIp, 'máy đích (trả lời)'],
                  ['IP', 'IP đích', f.dstIp, 'router, máy đích'],
                ]
              : []
          }
          highlight={f ? f.hl : []}
          empty="(chưa có frame nào)"
        />
      </Html>
      <Html x={580} y={364} w={372} h={172}>
        <div className="minitable tone-net" style={{ padding: '4px 10px 6px' }}>
          <div style={{ fontWeight: 400, fontSize: 15, marginBottom: 4 }}>{s.panelTitle}</div>
          {s.items.map((it, i) => (
            <div key={i} style={{ display: 'flex', gap: 8, fontSize: 13, lineHeight: 1.65 }}>
              <span
                className="mono"
                style={{ fontFamily: 'var(--mono)', fontSize: 11.5, color: `var(--c-${it.tone})`, fontWeight: 700, minWidth: 64, whiteSpace: 'nowrap' }}
              >
                {it.who}
              </span>
              <span>{it.text}</span>
            </div>
          ))}
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao một máy cần tới hai địa chỉ?</h2>
      <p>
        Mạng có hai việc khác nhau. Việc thứ nhất: đưa tín hiệu từ máy này sang máy <i>bên cạnh</i>, qua một sợi dây hoặc một sóng Wi-Fi.
        Việc thứ hai: tìm đường qua <i>nhiều mạng</i> để tới một máy ở rất xa. Địa chỉ MAC phục vụ việc thứ nhất, địa chỉ IP phục vụ
        việc thứ hai. Tách ra như vậy thì mỗi tầng làm việc của mình: switch không cần hiểu IP, router không cần biết MAC của máy ở đầu
        kia thế giới.
      </p>

      <h2>So sánh MAC và IP</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>MAC</th>
            <th>IP (IPv4)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Độ dài</td>
            <td>48 bit, ví dụ 3c:52:82:00:00:0a</td>
            <td>32 bit, ví dụ 192.168.1.10</td>
          </tr>
          <tr>
            <td>Gắn với</td>
            <td>Card mạng (NIC)</td>
            <td>Vị trí của máy trong mạng</td>
          </tr>
          <tr>
            <td>Ai đặt</td>
            <td>Nhà sản xuất (có thể đổi bằng phần mềm)</td>
            <td>Admin hoặc DHCP</td>
          </tr>
          <tr>
            <td>Phạm vi</td>
            <td>Một LAN, một chặng</td>
            <td>Từ máy nguồn tới máy đích</td>
          </tr>
          <tr>
            <td>Thiết bị dùng</td>
            <td>Switch, NIC</td>
            <td>Router, kernel</td>
          </tr>
          <tr>
            <td>Qua router</td>
            <td>Được thay mới (cả MAC nguồn lẫn MAC đích)</td>
            <td>Địa chỉ giữ nguyên (trừ khi có NAT); TTL giảm 1, checksum header tính lại</td>
          </tr>
          <tr>
            <td>Bản mới hơn</td>
            <td>-</td>
            <td>IPv6: 128 bit, ví dụ 2001:db8::10</td>
          </tr>
        </tbody>
      </table>
      <p className="muted">
        Bài này đơn giản hoá: card mạng "báo kernel bằng interrupt" cho từng frame. Card thật ghi frame vào RAM bằng DMA và gom nhiều frame
        cho mỗi lần ngắt (NAPI trên Linux) để CPU không bị ngắt liên tục khi tải cao.
      </p>

      <h2>LAN và WAN</h2>
      <ul>
        <li>
          <b>LAN</b>: mạng trong một khu vực nhỏ, do bạn sở hữu. Các máy nối qua switch hoặc Wi-Fi access point. Tất cả nhận được
          broadcast của nhau (một broadcast domain).
        </li>
        <li>
          <b>WAN</b>: mạng nối các LAN ở xa, thường thuê của nhà mạng. Đầu mỗi LAN có router. Internet là WAN lớn nhất.
        </li>
        <li>
          <b>NIC</b>: phần cứng nối máy vào mạng. Máy có thể có nhiều NIC (Ethernet + Wi-Fi), router thì luôn có ít nhất hai cổng (interface), mỗi cổng thuộc một mạng (có thể là cổng ảo theo VLAN).
        </li>
      </ul>

      <h2>Những điều hay hiểu nhầm</h2>
      <ul>
        <li>
          <b>"MAC đích là MAC của máy đích cuối cùng."</b> Chỉ đúng khi cùng LAN. Gửi ra ngoài thì MAC đích là MAC của router (default
          gateway).
        </li>
        <li>
          <b>"Server biết MAC của tôi."</b> Không. Server ở mạng khác chỉ thấy MAC của router cuối cùng trước nó.
        </li>
        <li>
          <b>"MAC là cố định, dùng làm định danh thiết bị an toàn."</b> Không. MAC đổi được bằng một lệnh, và điện thoại hiện đại còn
          tự dùng MAC ngẫu nhiên cho mỗi mạng Wi-Fi. Bit thứ hai (tính từ phải) của byte đầu bằng 1 nghĩa là MAC do phần mềm đặt
          (locally administered), ví dụ MAC ngẫu nhiên của điện thoại hay <code>52:54:00:…</code> của máy ảo KVM.
        </li>
        <li>
          <b>"Qua router thì không có gì trong gói IP thay đổi."</b> Địa chỉ IP giữ nguyên, nhưng <b>TTL</b> giảm 1 ở mỗi router (về 0 thì
          gói bị huỷ) và checksum header được tính lại. Qua <a href="#/lesson/nat">NAT</a> thì IP và cổng cũng bị viết lại.
        </li>
        <li>
          <b>"Switch và router giống nhau."</b> Switch chuyển frame trong một LAN theo MAC. Router chuyển gói giữa các mạng theo IP. Router
          Wi-Fi ở nhà thực ra là switch + router + access point trong một hộp.
        </li>
      </ul>

      <h2>Tự quan sát trên máy bạn</h2>
      <pre>
        <code>{`# Xem NIC, MAC (link/ether) và IP (inet)
ip addr                  # Windows: ipconfig /all · macOS: ifconfig
ip -br addr              # gọn: mỗi NIC một dòng

# Xem default gateway, và đích này đi trực tiếp hay "via" router
ip route                 # Windows: route print
ip route get 8.8.8.8     # → "via 192.168.1.1 dev eth0 ..."

# Xem các MAC mà máy đã biết trong LAN (bảng ARP)
ip neigh                 # Windows/macOS: arp -a

# Bắt gói kèm header Ethernet (-e in ra MAC nguồn/đích)
sudo tcpdump -e -n -i eth0 icmp

# Đếm số router trên đường (mỗi dòng là một chặng, TTL tăng dần)
traceroute -n 8.8.8.8    # Windows: tracert -d 8.8.8.8`}</code>
      </pre>
      <p>
        Chạy <code>tcpdump -e</code> rồi <code>ping 8.8.8.8</code>: bạn sẽ thấy MAC đích luôn là MAC của router nhà bạn, dù IP đích là
        8.8.8.8. Kết quả <code>ping</code> có dòng <code>ttl=117</code>: TTL ban đầu phải ít nhất là 117 (thường có thể là 128), rồi giảm ở
        các router trên đường về. Chưa biết TTL ban đầu thì chưa suy ra chắc chắn số chặng.
      </p>

      <h2>Câu hỏi phỏng vấn hay gặp</h2>
      <ul>
        <li>
          <b>MAC và IP khác nhau thế nào? Qua router cái nào đổi?</b> MAC là địa chỉ của card mạng, chỉ dùng trong một LAN, thay mới ở
          mỗi chặng. IP là địa chỉ theo vị trí trong mạng, giữ nguyên từ nguồn tới đích (trừ NAT); router chỉ giảm TTL.
        </li>
        <li>
          <b>Vì sao không dùng luôn MAC để định tuyến trên Internet?</b> MAC phẳng, không có cấu trúc theo vị trí: router sẽ phải nhớ
          hàng tỷ MAC. IP có phần mạng nên router chỉ cần nhớ một dòng cho cả một dải (bài <a href="#/lesson/subnet">Subnet</a>).
        </li>
        <li>
          <b>Switch và router khác nhau ở đâu?</b> Switch chuyển frame trong một LAN theo MAC và chuyển cả broadcast. Router nối các
          mạng khác nhau theo IP và chặn broadcast.
        </li>
      </ul>
      <p>
        Bài tiếp theo: <a href="#/lesson/subnet">IP & Subnet</a> giải thích máy biết "cùng LAN hay không" bằng cách nào.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'lan-mac-ip',
  section: 'net',
  order: 111,
  stage: 1,
  title: 'LAN, WAN, NIC, MAC & IP',
  short: 'LAN, NIC, MAC & IP',
  level: 'Fresher',
  summary:
    'Máy tính nối với nhau thế nào? Card mạng có địa chỉ MAC, máy có địa chỉ IP, LAN nối các máy gần nhau và WAN nối các LAN với nhau.',
  code: [
    { name: 'ip-addr.txt', lang: 'shell', source: IP_ADDR, caption: 'Xem NIC, MAC, IP và gateway trên PC An (Linux)' },
    { name: 'nic.c', lang: 'c', source: NIC_C, caption: 'Kernel, card mạng và router xử lý frame (giả mã)' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'server', label: 'An → Server ở LAN B (qua WAN)' },
        { value: 'binh', label: 'An → Bình (cùng LAN)' },
        { value: 'broadcast', label: 'An gửi broadcast cho cả LAN' },
      ],
    },
  ],
  defaults: { scenario: 'server' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Máy tính' },
    { tone: 'hw', label: 'NIC / switch / Ethernet (MAC)' },
    { tone: 'net', label: 'Router / IP / WAN' },
  ],
};

export default lesson;
