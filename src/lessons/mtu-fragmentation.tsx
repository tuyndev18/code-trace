import type { ReactNode } from 'react';
import type { InputValues, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Packet, Pill, Slots, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Seg = 'wait' | 'fly' | 'ok' | 'drop';
type Where = 'c' | 'tun' | 'gw' | 'g2' | 'fw' | 'f2' | 's';

interface Pk {
  key: string;
  at: Where;
  layers: PacketLayer[];
  caption?: string;
  lost?: boolean;
}

interface S {
  hot: string[];
  pkt: Pk | null;
  segs: Seg[];
  got: number;
  mss: number;
  pmtu: number;
  retx: number;
  rto: string;
  clock: string;
  /** Kích thước gói đang so với MTU đường hầm (0 = chưa vẽ). */
  anat: number;
  frag: boolean;
  term: { cmd: string; out: string[] } | null;
  gwX: boolean;
  fwX: boolean;
  status: string;
}

const AT: Record<Where, number> = { c: 105, tun: 240, gw: 390, g2: 525, fw: 640, f2: 750, s: 860 };
const LANE = 216;
const SRV = '10.244.2.17';

const PATHS: Record<string, { mtu: number; over: number; gw: string; gwSub: string; cSub: string; what: string }> = {
  plain: { mtu: 1500, over: 0, gw: 'Router', gwSub: 'không đóng gói', cSub: 'máy trong VPC', what: 'mạng thường' },
  vxlan: { mtu: 1450, over: 50, gw: 'VTEP node-1', gwSub: 'VXLAN +50 B', cSub: 'pod web · node-1', what: 'overlay VXLAN' },
  vpn: { mtu: 1420, over: 80, gw: 'VPN gateway', gwSub: 'WireGuard +80 B', cSub: 'laptop · WireGuard', what: 'VPN WireGuard' },
};

const SH = `# 1. Triệu chứng: request nhỏ chạy, response lớn treo
curl -s -o /dev/null -w '%{http_code} %{size_download}\\n' http://orders:8080/health
curl -s -m 30 -o /dev/null http://orders:8080/orders?limit=100   # treo 30 s

# 2. MTU của interface và MTU đường đi kernel đã học
ip link show eth0 | grep -o 'mtu [0-9]*'
ip route get ${SRV}        # có "mtu 1450" nếu đã nhận ICMP

# 3. Dò MTU đường đi: 1472 + 8 (ICMP) + 20 (IP) = 1500
ping -M do -s 1472 -c 3 ${SRV}
ping -M do -s 1422 -c 3 ${SRV}   # 1422 + 28 = 1450
tracepath -n ${SRV}

# 4. Bắt gói: cùng một seq bị gửi lại mãi
sudo tcpdump -ni eth0 'tcp port 8080 and greater 1400'
sudo tcpdump -ni eth0 'icmp[icmptype] == 3 and icmp[icmpcode] == 4'

# 5. Sửa gốc: MTU đúng cho interface / CNI
sudo ip link set dev eth0 mtu 1450
# Calico: veth_mtu "1450" · Docker daemon.json {"mtu": 1450} · wg0: MTU = 1420

# 6. Sửa trên gateway: MSS clamping (viết lại MSS trong SYN)
sudo iptables -t mangle -A FORWARD -p tcp --tcp-flags SYN,RST SYN \\
     -j TCPMSS --clamp-mss-to-pmtu

# 7. Đừng chặn ICMP "fragmentation needed" (IPv6: packet too big)
sudo iptables -A INPUT -p icmp --icmp-type fragmentation-needed -j ACCEPT
sudo ip6tables -A INPUT -p icmpv6 --icmpv6-type packet-too-big -j ACCEPT
sysctl net.ipv4.tcp_mtu_probing   # 0 = tắt; 1 = dò khi nghi black hole
`;

const SH_LINES = SH.split('\n');
/** Số dòng (đếm từ 1) của dòng đầu tiên chứa chuỗi. */
const L = (needle: string) => {
  const i = SH_LINES.findIndex((l) => l.includes(needle));
  if (i < 0) throw new Error(`mtu.sh: không thấy "${needle}"`);
  return i + 1;
};
const at = (...needles: string[]) => `mtu.sh:${needles.map(L).join(',')}`;

interface Opts {
  title: string;
  note: ReactNode;
  code?: string;
  log?: LogEntry | LogEntry[];
}

function build(inputs: InputValues) {
  const size = String(inputs.size ?? 'large');
  const pathKey = String(inputs.path ?? 'vxlan');
  const blocked = Boolean(inputs.icmpBlocked ?? true);
  const fix = String(inputs.fix ?? 'none');
  const P = PATHS[pathKey] ?? PATHS.vxlan;
  const tunnel = P.over > 0;
  const total = size === 'large' ? 20480 : 600;
  const mss = fix === 'none' || !tunnel ? 1460 : P.mtu - 40;
  const nSeg = Math.ceil(total / mss);
  const pkt = Math.min(total, mss) + 40; // gói lớn nhất server gửi
  const fits = pkt <= P.mtu;
  const fmt = (n: number) => n.toLocaleString('vi-VN');

  const r = recorder<S>({
    hot: [],
    pkt: null,
    segs: [],
    got: 0,
    mss: 1460,
    pmtu: 1500,
    retx: 0,
    rto: '200 ms',
    clock: 't = 0',
    anat: 0,
    frag: false,
    term: null,
    gwX: false,
    fwX: false,
    status: 'chưa kết nối',
  });
  const step = (o: Opts, m?: (s: S) => void) =>
    r.step(o, (s) => {
      s.gwX = false;
      s.fwX = false;
      m?.(s);
    });
  const data = (key: string, where: Where, bytes: number, seq: string, extra: Partial<Pk> = {}): Pk => ({
    key,
    at: where,
    layers: [
      { text: `IP ${bytes} B · DF`, tone: 'net' },
      { text: `TCP ${seq}`, tone: 'kernel' },
    ],
    ...extra,
  });

  /* ---------- Mở đầu ---------- */
  step({
    title: 'Sự cố: /health xanh, API lớn treo tới timeout',
    note: (
      <>
        <p>
          Đội bạn vừa chuyển service <code>orders</code> sang {P.what}. Dashboard xanh: <code>/health</code> trả 200 trong 3 ms. Nhưng{' '}
          <code>GET /orders?limit=100</code> (JSON khoảng 20 KB) <b>treo đúng 30 giây</b> rồi client báo timeout. Gọi thẳng trong cùng máy thì
          chạy bình thường.
        </p>
        <p>
          Không có lỗi trong log app, không có RST, kết nối vẫn <code>ESTABLISHED</code>. Đây là dấu hiệu kinh điển của{' '}
          <b>MTU black hole</b>: gói nhỏ đi qua, gói lớn bị vứt mà không ai được báo.
        </p>
      </>
    ),
    code: at('/health', 'limit=100'),
    log: [log.ok('GET /health → 200 (42 B)'), log.warn('GET /orders?limit=100 → timeout 30 s')],
  });

  step(
    {
      title: 'MTU: mỗi đường truyền có cỡ gói tối đa',
      note: (
        <>
          <p>
            <b>MTU</b> (Maximum Transmission Unit) là số byte lớn nhất của <b>một gói IP</b> mà một đường truyền mang được. Ethernet là{' '}
            <b>1500</b>. Gói to hơn MTU của chặng kế tiếp thì router phải <b>cắt nhỏ</b> (phân mảnh) hoặc <b>vứt</b>.
          </p>
          <p>
            Máy gửi chỉ biết MTU của <b>interface của chính nó</b> (<code>ip link</code> báo 1500). MTU nhỏ nhất trên cả đường đi, gọi là{' '}
            <b>Path MTU</b>, thì máy gửi không tự biết được.
          </p>
        </>
      ),
      code: at('ip link show'),
      log: log.os('eth0: mtu 1500'),
    },
    (s) => {
      s.hot = ['c', 'gw', 'fw', 's'];
      s.term = { cmd: 'ip link show eth0 | grep -o "mtu [0-9]*"', out: ['mtu 1500'] };
    },
  );

  step(
    {
      title: tunnel ? `Đường hầm ăn mất ${P.over} byte` : 'Không có đường hầm: 1500 suốt đường',
      note: tunnel ? (
        <>
          <p>
            {pathKey === 'vxlan' ? (
              <>
                Overlay network (Flannel, Calico VXLAN, Cilium…) bọc nguyên gói của pod vào một gói UDP mới để đi qua mạng của node: thêm Ethernet
                14 + IP 20 + UDP 8 + VXLAN 8 = <b>50 byte</b>.
              </>
            ) : (
              <>
                WireGuard bọc gói vào UDP và mã hoá: thêm IP + UDP + header WireGuard + tag xác thực, tới <b>80 byte</b> khi đường ngoài là IPv6.
                Vì vậy <code>wg-quick</code> mặc định đặt MTU 1420.
              </>
            )}
          </p>
          <p>
            Mạng bên dưới vẫn chỉ mang được 1500, nên gói <b>bên trong</b> đường hầm tối đa còn <b>{P.mtu}</b>. Gói 1500 của server cộng thêm{' '}
            {P.over} byte là {1500 + P.over}: không vừa.
          </p>
        </>
      ) : (
        <p>
          Ở kịch bản này client và server nằm cùng một mạng Ethernet thường, không VPN, không overlay. Mọi chặng đều 1500, nên Path MTU = 1500
          và gói đầy 1500 byte đi lọt. Hãy để ý các con số; rồi thử đổi <b>Đường đi</b> sang VXLAN hoặc VPN.
        </p>
      ),
      log: tunnel ? log.net(`tunnel: ${P.over} B header → inner MTU ${P.mtu}`) : log.net('path MTU 1500'),
    },
    (s) => {
      s.hot = ['gw'];
      s.anat = 1500;
      s.term = null;
    },
  );

  /* ---------- Bắt tay ---------- */
  const clamp = fix === 'clamp' && tunnel;
  const mtuFix = fix === 'mtu' && tunnel;
  step(
    {
      title: 'Bắt tay: hai bên khai báo MSS',
      note: (
        <>
          <p>
            Trong gói SYN, mỗi bên gửi option <b>MSS</b> (Maximum Segment Size): số byte <b>dữ liệu</b> lớn nhất nó muốn nhận trong một đoạn
            TCP. Kernel tính MSS = MTU interface − 20 (IP) − 20 (TCP) = <b>{mtuFix ? P.mtu - 40 : 1460}</b>.
          </p>
          <p>
            {clamp ? (
              <>
                Gateway đã bật <b>MSS clamping</b>: khi SYN đi qua, nó <b>viết lại</b> MSS thành {P.mtu} − 40 = <b>{P.mtu - 40}</b>. Hai máy hai
                đầu không cần biết gì về đường hầm.
              </>
            ) : mtuFix ? (
              <>
                Interface của cả hai đầu đã được đặt MTU {P.mtu} (cấu hình CNI / wg0 đúng), nên chúng khai MSS {P.mtu - 40} ngay từ đầu.
              </>
            ) : (
              <>
                Cả hai interface đều là 1500 nên cả hai khai MSS 1460. Không ai biết giữa đường có một chặng chỉ chở được {P.mtu} byte.
              </>
            )}
          </p>
        </>
      ),
      code: clamp ? at('TCPMSS', '--clamp-mss') : mtuFix ? at('ip link set dev') : undefined,
      log: clamp ? log.net(`gateway: SYN MSS 1460 → ${P.mtu - 40}`) : log.net(`SYN mss ${mtuFix ? P.mtu - 40 : 1460}`),
    },
    (s) => {
      s.hot = clamp ? ['gw'] : ['c'];
      s.pkt = {
        key: 'syn',
        at: clamp ? 'gw' : 'tun',
        layers: [
          { text: 'IP 60 B', tone: 'net' },
          { text: 'SYN', tone: 'kernel' },
        ],
        caption: clamp ? `MSS 1460 → ${P.mtu - 40}` : `MSS ${mtuFix ? P.mtu - 40 : 1460}`,
      };
      s.status = 'đang kết nối';
      s.clock = 't = 0.3 ms';
    },
  );

  step(
    {
      title: 'Kết nối xong: gói nhỏ qua dễ dàng',
      note: (
        <>
          <p>
            SYN, SYN-ACK, ACK đều chỉ 40–60 byte, vừa mọi MTU. Mỗi bên lấy MSS <b>nhỏ hơn</b> trong hai giá trị đã khai: <b>{mss}</b>.
          </p>
          <p>
            Vì vậy <b>bắt tay luôn thành công</b>, <code>telnet orders 8080</code> và health check TCP đều xanh. Load balancer cũng thấy target
            khoẻ. Mọi kiểm tra "có kết nối được không" đều không bắt được lỗi MTU.
          </p>
        </>
      ),
      log: log.ok(`ESTABLISHED, mss ${mss}`),
    },
    (s) => {
      s.hot = ['s'];
      s.pkt = {
        key: 'syn',
        at: 's',
        layers: [
          { text: 'IP 60 B', tone: 'net' },
          { text: 'SYN', tone: 'kernel' },
        ],
        caption: `MSS chốt ${mss}`,
      };
      s.mss = mss;
      s.status = 'ESTABLISHED';
    },
  );

  step(
    {
      title: 'Request GET chỉ 380 byte: tới nơi',
      note: (
        <p>
          Request <code>GET /orders?limit=100</code> kèm header chỉ khoảng 340 byte dữ liệu, cả gói 380 byte: lọt qua đường hầm. Server nhận,
          truy vấn DB, dựng JSON. Phía client, <code>curl -v</code> in xong dòng <code>&gt; GET …</code> rồi chờ.
        </p>
      ),
      code: at('limit=100'),
      log: log.app('server: GET /orders?limit=100'),
    },
    (s) => {
      s.hot = ['s'];
      s.pkt = data('get', 's', 380, 'GET /orders');
      s.status = 'chờ phản hồi…';
      s.clock = 't = 1 ms';
    },
  );

  step(
    {
      title: `Server ghi ${fmt(total)} byte: kernel cắt theo MSS`,
      note: (
        <>
          <p>
            App gọi <code>write()</code> một lần với {fmt(total)} byte. Kernel cắt thành <b>{nSeg}</b> đoạn, mỗi đoạn tối đa {mss} byte dữ liệu
            ({nSeg > 1 ? `gói IP ${mss + 40} byte` : `một gói ${pkt} byte`}).
          </p>
          <p>
            Linux đặt cờ <b>DF</b> (Don't Fragment) trên mọi gói TCP: "đừng cắt nhỏ tôi; nếu không vừa thì vứt và <b>báo lại cho tôi</b>". Đó là
            cơ chế <b>Path MTU Discovery</b> (PMTUD): router nào không chuyển được sẽ gửi về ICMP "fragmentation needed" kèm MTU của nó.
          </p>
        </>
      ),
      log: log.os(`tcp: ${nSeg} segment × ≤${mss} B, DF=1`),
    },
    (s) => {
      s.hot = ['s'];
      s.segs = Array.from({ length: nSeg }, () => 'wait' as Seg);
      s.anat = pkt;
      s.pkt = null;
    },
  );

  const initWin = Math.min(nSeg, 10);
  if (fits) {
    step(
      {
        title: tunnel ? `Gói ${pkt} B vừa đường hầm ${P.mtu}` : `Gói ${pkt} B vừa MTU 1500`,
        note: (
          <p>
            {tunnel ? (
              <>
                Gói {pkt} byte, cộng {P.over} byte đường hầm là {pkt + P.over} ≤ 1500: gateway bọc lại và chuyển đi.{' '}
                {size === 'large' ? (
                  <>
                    Nhờ MSS {mss}, mọi đoạn đều nhỏ đủ. Ta mất {1460 - mss} byte dữ liệu mỗi gói (khoảng {(((1460 - mss) / 1460) * 100).toFixed(1)}
                    %), đổi lại không bao giờ treo.
                  </>
                ) : (
                  <>Response nhỏ nên may mắn đi lọt, dù đường hầm vẫn đang cài sai MTU. Đây là lý do health check xanh.</>
                )}
              </>
            ) : (
              <>Không có chặng nào nhỏ hơn 1500, nên gói đầy cỡ đi thẳng. Không cần ICMP, không cần phân mảnh.</>
            )}
          </p>
        ),
        log: log.net(`gateway: forward ${pkt} B`),
      },
      (s) => {
        s.hot = ['gw'];
        s.segs = s.segs.map((x, i) => (i < initWin ? 'fly' : x));
        s.pkt = data('d1', 'gw', pkt, 'seq 1');
        s.clock = 't = 2 ms';
      },
    );
    step(
      {
        title: `Client nhận đủ ${fmt(total)} byte`,
        note: (
          <p>
            Các đoạn tới nơi, client ACK, server gửi tiếp phần còn lại khi cửa sổ mở. {size === 'large' ? 'Khoảng 2 round-trip' : 'Một round-trip'}{' '}
            là xong. Response hiện ra trong vài mili giây.
            {size === 'small' && tunnel && fix === 'none' && <> Hãy đổi <b>Kích thước response</b> sang 20 KB để thấy điều gì xảy ra.</>}
          </p>
        ),
        log: log.ok(`200 OK, ${fmt(total)} B`),
      },
      (s) => {
        s.hot = ['c'];
        s.segs = s.segs.map(() => 'ok');
        s.got = total;
        s.pkt = data('d1', 'c', pkt, `seq ${nSeg > 1 ? 'cuối' : 1}`);
        s.status = '200 OK';
        s.clock = 't = 4 ms';
      },
    );
  } else {
    step(
      {
        title: `${initWin} đoạn đầu rời server, qua firewall`,
        note: (
          <p>
            Cửa sổ khởi đầu của Linux là 10 đoạn (<code>initcwnd</code> 10), nên server bắn ngay 10 gói 1500 byte. Firewall chỉ lọc chiều vào
            server, chiều ra được đi thoải mái. Gói đầu tiên chứa cả header HTTP <code>200 OK</code>.
          </p>
        ),
        log: log.net(`server → ${initWin} × 1500 B, DF=1`),
      },
      (s) => {
        s.hot = ['fw'];
        s.segs = s.segs.map((x, i) => (i < initWin ? 'fly' : x));
        s.pkt = data('d1', 'fw', 1500, 'seq 1');
        s.clock = 't = 1.5 ms';
      },
    );
    step(
      {
        title: `Gateway: 1500 + ${P.over} > 1500 và DF=1 → vứt`,
        note: (
          <>
            <p>
              Gói 1500 byte không lọt vào đường hầm {P.mtu}. Gateway có hai lựa chọn: phân mảnh, hoặc vứt. Cờ <b>DF</b> cấm phân mảnh, nên nó{' '}
              <b>vứt cả {initWin} gói</b>.
            </p>
            <p>
              Theo luật chơi của PMTUD, gateway phải gửi về nguồn một gói <b>ICMP type 3 code 4</b> "Destination Unreachable: Fragmentation
              Needed", kèm con số <b>next-hop MTU = {P.mtu}</b>.
            </p>
          </>
        ),
        log: log.warn(`gateway: drop 1500 B (DF, mtu ${P.mtu})`),
      },
      (s) => {
        s.hot = ['gw'];
        s.gwX = true;
        s.segs = s.segs.map((x) => (x === 'fly' ? 'drop' : x));
        s.pkt = data('d1', 'gw', 1500, 'seq 1', { lost: true, caption: 'không vừa → vứt' });
        s.clock = 't = 2 ms';
      },
    );
    step(
      {
        title: `Gateway gửi ICMP "fragmentation needed, MTU ${P.mtu}"`,
        note: (
          <p>
            Gói ICMP này rất nhỏ (56 byte) và đi ngược về phía server. Nó là <b>thông tin duy nhất</b> giúp server biết phải gửi gói nhỏ hơn.
            Mất nó, server không còn cách nào tự đoán ra.
          </p>
        ),
        code: at("icmp[icmptype] == 3"),
        log: log.net(`ICMP 3/4 → server, mtu ${P.mtu}`),
      },
      (s) => {
        s.hot = ['gw'];
        s.pkt = {
          key: 'icmp',
          at: 'g2',
          layers: [
            { text: 'IP', tone: 'net' },
            { text: `ICMP 3/4 · MTU ${P.mtu}`, tone: 'dns' },
          ],
        };
      },
    );
    if (blocked) {
      step(
        {
          title: 'Firewall chặn mọi ICMP → black hole',
          note: (
            <>
              <p>
                Ai đó đã cấu hình firewall "chặn ICMP cho an toàn" (hoặc security group của cloud không có rule ICMP vào). ICMP bị vứt im
                lặng. Server <b>không bao giờ biết</b> gói của nó quá to.
              </p>
              <p>
                Kết quả gọi là <b>PMTUD black hole</b>: gói lớn biến mất, không lỗi, không RST. Chặn ping thì được, nhưng chặn{' '}
                <b>mọi</b> ICMP là phá giao thức.
              </p>
            </>
          ),
          code: at('fragmentation-needed'),
          log: log.warn('firewall: drop icmp type 3 code 4'),
        },
        (s) => {
          s.hot = ['fw'];
          s.fwX = true;
          s.pkt = {
            key: 'icmp',
            at: 'fw',
            lost: true,
            caption: 'bị chặn',
            layers: [
              { text: 'IP', tone: 'net' },
              { text: `ICMP 3/4 · MTU ${P.mtu}`, tone: 'dns' },
            ],
          };
        },
      );
      step(
        {
          title: 'Hết RTO: server gửi lại đúng gói 1500 byte',
          note: (
            <p>
              Không có ACK, sau RTO (khoảng 200 ms) server <b>gửi lại</b> đoạn đầu. Nhưng nó vẫn nghĩ PMTU là 1500, nên gói gửi lại vẫn 1500 byte.
              Gateway lại vứt, lại gửi ICMP, firewall lại chặn. RTO tăng gấp đôi sau mỗi lần thử.
            </p>
          ),
          code: at('greater 1400'),
          log: [log.os('tcp: retransmit seq 1 (1448 B), rto 400 ms'), log.warn('gateway: drop 1500 B')],
        },
        (s) => {
          s.hot = ['gw'];
          s.gwX = true;
          s.retx = 1;
          s.rto = '400 ms';
          s.segs[0] = 'drop';
          s.pkt = data('d1r', 'gw', 1500, 'seq 1 (lại)', { lost: true, caption: 'gửi lại → vẫn vứt' });
          s.clock = 't = 0.2 s';
          s.term = {
            cmd: "tcpdump -ni eth0 'tcp port 8080 and greater 1400'",
            out: [
              `11.004 ${SRV}.8080 > 10.244.1.9.51022: seq 1:1449, length 1448`,
              `11.206 ${SRV}.8080 > 10.244.1.9.51022: seq 1:1449, length 1448`,
              `11.610 ${SRV}.8080 > 10.244.1.9.51022: seq 1:1449, length 1448`,
              `12.418 ${SRV}.8080 > 10.244.1.9.51022: seq 1:1449, length 1448`,
            ],
          };
        },
      );
      step(
        {
          title: 'Lặp lại: 0.2 s, 0.4 s, 0.8 s, 1.6 s…',
          note: (
            <>
              <p>
                tcpdump phía server cho thấy đúng triệu chứng: <b>cùng một seq</b>, cùng length 1448 (1500 − 20 IP − 32 TCP có timestamp), gửi đi
                gửi lại, khoảng cách tăng gấp đôi. Phía client không thấy gói nào.
              </p>
              <p>
                Linux sẽ thử tới <code>tcp_retries2</code> = 15 lần (khoảng 15 phút) mới bỏ. Trước đó, timeout 30 s của app đã cắt.
              </p>
            </>
          ),
          code: at('greater 1400'),
          log: log.os('tcp: retransmit #5, rto 6.4 s'),
        },
        (s) => {
          s.hot = ['s'];
          s.retx = 5;
          s.rto = '6.4 s';
          s.pkt = data('d1r', 'fw', 1500, 'seq 1 (lần 5)');
          s.clock = 't = 6.2 s';
        },
      );
      step(
        {
          title: 'Client: kết nối mở nhưng im lặng tới 30 s',
          note: (
            <>
              <p>
                Phía client, kết nối vẫn <code>ESTABLISHED</code>, không có RST, không có byte nào. Sau 30 s, HTTP client báo{' '}
                <code>context deadline exceeded</code> / <code>ReadTimeout</code>, gateway phía trước trả <b>504</b>.
              </p>
              <p>
                Vì sao chỉ API lớn lỗi? Response dưới khoảng {P.mtu - 40} byte nằm gọn trong một gói nhỏ hơn MTU đường hầm. Danh sách 100 đơn hàng
                thì không. Lỗi phụ thuộc <b>kích thước dữ liệu</b>, nên hay bị đổ cho "DB chậm" hoặc "query nặng".
              </p>
            </>
          ),
          log: log.warn('client: read timeout after 30 s → 504'),
        },
        (s) => {
          s.hot = ['c'];
          s.pkt = null;
          s.status = 'timeout 30 s → 504';
          s.clock = 't = 30 s';
        },
      );
      step(
        {
          title: 'tcp_mtu_probing: lưới an toàn của kernel',
          note: (
            <p>
              Linux có cơ chế dò MTU không cần ICMP (Packetization Layer PMTUD, RFC 4821): với <code>net.ipv4.tcp_mtu_probing = 1</code>, sau vài
              lần gửi lại thất bại kernel thử gói nhỏ hơn (từ <code>tcp_base_mss</code> 1024) rồi tăng dần. Mặc định là <b>0 (tắt)</b>. Bật nó giảm
              thiệt hại, nhưng request đầu tiên vẫn chậm vài giây: đó là băng cá nhân, không phải cách sửa.
            </p>
          ),
          code: at('tcp_mtu_probing'),
          log: log.os('net.ipv4.tcp_mtu_probing = 0'),
        },
        (s) => {
          s.hot = ['s'];
          s.term = { cmd: 'sysctl net.ipv4.tcp_mtu_probing', out: ['net.ipv4.tcp_mtu_probing = 0'] };
        },
      );
    } else {
      step(
        {
          title: `ICMP tới server: kernel nhớ PMTU = ${P.mtu}`,
          note: (
            <>
              <p>
                Firewall cho ICMP type 3 code 4 đi qua. Kernel server nhận nó, khớp với kết nối đang mở, và ghi vào bảng route cache:{' '}
                <b>đường tới client có MTU {P.mtu}</b> (nhớ 10 phút, <code>mtu_expires</code> = 600 s).
              </p>
              <p>
                MSS thực tế của kết nối giảm còn {P.mtu} − 40 = <b>{P.mtu - 40}</b>, và kernel gửi lại ngay các đoạn bị vứt, không chờ RTO.
              </p>
            </>
          ),
          code: at('ip route get'),
          log: log.os(`route cache ${'→'} mtu ${P.mtu}`),
        },
        (s) => {
          s.hot = ['s'];
          s.pmtu = P.mtu;
          s.mss = P.mtu - 40;
          s.anat = P.mtu;
          s.pkt = {
            key: 'icmp',
            at: 's',
            layers: [
              { text: 'IP', tone: 'net' },
              { text: `ICMP 3/4 · MTU ${P.mtu}`, tone: 'dns' },
            ],
          };
          s.term = {
            cmd: `ip route get 10.244.1.9`,
            out: [`10.244.1.9 via 10.244.2.1 dev eth0 src ${SRV}`, `    cache expires 598sec mtu ${P.mtu}`],
          };
          s.clock = 't = 2.2 ms';
        },
      );
      step(
        {
          title: `Gửi lại với gói ${P.mtu} B: đi lọt`,
          note: (
            <p>
              Các đoạn được cắt lại theo MSS {P.mtu - 40}, gói {P.mtu} byte + {P.over} byte đường hầm = 1500: vừa khít. Client nhận đủ{' '}
              {fmt(total)} byte. Cái giá chỉ là <b>thêm khoảng một round-trip</b> cho lần đầu; 10 phút sau kernel quên PMTU và lặp lại vòng này.
            </p>
          ),
          log: log.ok(`200 OK, ${fmt(total)} B`),
        },
        (s) => {
          s.hot = ['c'];
          s.segs = s.segs.map(() => 'ok');
          s.got = total;
          s.pkt = data('d1r', 'c', P.mtu, 'seq 1');
          s.status = '200 OK (+1 RTT)';
          s.clock = 't = 5 ms';
        },
      );
      step(
        {
          title: 'PMTUD chạy đúng khi ICMP được đi qua',
          note: (
            <p>
              Đây là thiết kế gốc của Internet: gói nhỏ gọn, DF bật, router báo lại bằng ICMP. Nó chỉ hỏng khi ai đó chặn ICMP. Hãy bật{' '}
              <b>Firewall chặn ICMP</b> để xem black hole.
            </p>
          ),
        },
        (s) => {
          s.hot = ['gw', 'fw'];
        },
      );
    }
  }

  /* ---------- Tự kiểm ---------- */
  const pingOut = (): string[] => {
    if (P.mtu >= 1500) return [`1480 bytes from ${SRV}: icmp_seq=1 ttl=63 time=0.41 ms`, '3 packets transmitted, 3 received, 0% packet loss'];
    if (fix === 'mtu') return ['ping: local error: message too long, mtu=' + P.mtu, '3 packets transmitted, 0 received, +3 errors'];
    if (blocked) return ['(không có dòng trả lời nào)', '3 packets transmitted, 0 received, 100% packet loss'];
    return [`From 10.244.1.1 icmp_seq=1 Frag needed and DF set (mtu = ${P.mtu})`, `ping: local error: message too long, mtu=${P.mtu}`, '3 packets transmitted, 0 received, +3 errors'];
  };
  step(
    {
      title: 'Tự kiểm: ping 1472 byte với DF',
      note: (
        <>
          <p>
            <code>ping -M do</code> bật DF, <code>-s 1472</code> là dữ liệu ICMP: 1472 + 8 (ICMP) + 20 (IP) = <b>1500</b>. Đây là cách nhanh nhất
            để hỏi "gói đầy 1500 có tới được không".
          </p>
          <p>
            {P.mtu >= 1500
              ? 'Ở đường này ping trả lời bình thường: Path MTU là 1500.'
              : fix === 'mtu'
                ? 'Interface đã là MTU ' + P.mtu + ' nên kernel từ chối ngay tại máy: "message too long".'
                : blocked
                  ? 'Không trả lời gì: gói bị vứt và ICMP báo lỗi cũng bị chặn. Ping gói nhỏ thì vẫn trả lời, đúng triệu chứng black hole.'
                  : `Gateway trả "Frag needed (mtu = ${P.mtu})", sau đó kernel nhớ và báo "message too long".`}
          </p>
        </>
      ),
      code: at('-s 1472'),
      log: log.app(`ping -M do -s 1472 ${SRV}`),
    },
    (s) => {
      s.hot = ['c'];
      s.pkt = null;
      s.term = { cmd: `ping -M do -s 1472 -c 3 ${SRV}`, out: pingOut() };
    },
  );
  step(
    {
      title: `Dò ra con số: ${P.mtu - 28} byte qua được`,
      note: (
        <p>
          Giảm dần kích thước (hoặc chia đôi) tới khi ping trả lời: <code>-s {P.mtu - 28}</code> qua được nghĩa là Path MTU = {P.mtu - 28} + 28 ={' '}
          <b>{P.mtu}</b>. <code>tracepath</code> làm việc này tự động và in <code>pmtu</code> ở từng chặng, nhưng nó cũng dựa vào ICMP, nên khi
          ICMP bị chặn hãy dò bằng ping.
        </p>
      ),
      code: P.mtu >= 1500 ? at('-s 1472') : at('-s 1422', 'tracepath'),
      log: log.ok(`path MTU = ${P.mtu}`),
    },
    (s) => {
      s.term = {
        cmd: `ping -M do -s ${P.mtu - 28} -c 3 ${SRV}`,
        out: [`${P.mtu - 20} bytes from ${SRV}: icmp_seq=1 ttl=63 time=0.52 ms`, '3 packets transmitted, 3 received, 0% packet loss'],
      };
      s.anat = P.mtu;
    },
  );

  /* ---------- Cách sửa ---------- */
  step(
    {
      title: 'Sửa gốc: đặt MTU đúng cho interface / CNI',
      note: (
        <>
          <p>
            Cách sạch nhất: interface bên trong đường hầm phải có MTU = MTU mạng dưới − overhead. Pod trên VXLAN: <b>1450</b>; WireGuard:{' '}
            <b>1420</b>; mạng dưới dùng jumbo frame 9001 (AWS) thì overlay có thể là 8951. Khi đó kernel tự khai MSS đúng và cả UDP cũng không
            vượt cỡ.
          </p>
          <p>
            Lỗi hay gặp: Docker mặc định bridge 1500 trong khi máy chạy trên VM có MTU 1450 (OpenStack), hoặc CNI tự dò MTU sai sau khi đổi
            loại mạng.
          </p>
        </>
      ),
      code: at('ip link set dev', 'veth_mtu'),
      log: log.os(`eth0: mtu ${P.mtu}`),
    },
    (s) => {
      s.hot = ['c', 's'];
      s.term = { cmd: 'ip link show eth0 | grep -o "mtu [0-9]*"', out: [`mtu ${P.mtu}`] };
    },
  );
  step(
    {
      title: 'Sửa trên đường hầm: MSS clamping',
      note: (
        <p>
          Khi không sửa được máy hai đầu (laptop nhân viên qua VPN, đối tác), gateway viết lại MSS trong mọi gói SYN đi qua thành PMTU − 40.
          Hầu hết VPN và router doanh nghiệp đều có tùy chọn này (<code>--clamp-mss-to-pmtu</code>, <code>ip tcp adjust-mss 1360</code>). Nó chỉ
          cứu được <b>TCP</b>; UDP (DNS lớn, QUIC, VoIP) vẫn phải nhờ MTU đúng hoặc ICMP.
        </p>
      ),
      code: at('TCPMSS', '--clamp-mss'),
      log: log.net(`mangle: TCPMSS clamp → ${P.mtu - 40}`),
    },
    (s) => {
      s.hot = ['gw'];
    },
  );
  step(
    {
      title: 'Đừng chặn ICMP type 3 code 4',
      note: (
        <>
          <p>
            Cho phép ICMP "fragmentation needed" (IPv4) và "packet too big" (ICMPv6 type 2) đi vào. Với IPv6 đây là <b>bắt buộc</b>: router IPv6
            không bao giờ phân mảnh, PMTUD là cách duy nhất.
          </p>
          <p>
            Trên AWS, security group không tự cho ICMP vào: thêm rule "Custom ICMP: Destination Unreachable, fragmentation required" cho các
            máy sau VPN hoặc load balancer.
          </p>
        </>
      ),
      code: at('fragmentation-needed', 'packet-too-big'),
      log: log.ok('firewall: allow icmp 3/4, icmpv6 2'),
    },
    (s) => {
      s.hot = ['fw'];
    },
  );
  step(
    {
      title: 'Phân mảnh IP (DF=0) không phải lời giải',
      note: (
        <>
          <p>
            Nếu bỏ DF, gateway sẽ cắt gói {P.mtu >= 1500 ? 1550 : 1500} byte thành hai mảnh ({P.mtu >= 1500 ? 1500 : P.mtu} và phần còn lại). Nghe
            tiện nhưng: mất <b>một</b> mảnh là mất cả gói; bên nhận phải giữ mảnh trong bộ nhớ để ráp; nhiều firewall và NAT vứt mảnh vì không
            có header TCP/UDP để lọc.
          </p>
          <p>
            Phân mảnh hay gặp ở UDP: response DNS lớn (DNSSEC) qua EDNS 4096 byte bị cắt rồi rơi, nên các resolver hiện nay khuyên dùng EDNS
            buffer 1232 byte.
          </p>
        </>
      ),
      log: log.net('fragment: offset 0 MF=1, offset 1480 MF=0'),
    },
    (s) => {
      s.hot = ['gw'];
      s.frag = true;
      s.anat = P.mtu >= 1500 ? 1550 : 1500;
    },
  );
  step(
    {
      title: 'Tổng kết: gói nhỏ chạy, gói lớn treo → nghĩ tới MTU',
      note: (
        <>
          <p>
            Triệu chứng nhận diện: bắt tay và request nhỏ chạy, response lớn treo tới timeout, chỉ qua VPN/overlay, tcpdump thấy cùng seq gửi lại
            mãi. Nguyên nhân: Path MTU nhỏ hơn MTU interface và ICMP báo lỗi bị chặn. Sửa theo thứ tự ưu tiên: MTU đúng, MSS clamping, không chặn
            ICMP 3/4.
          </p>
          <p>
            Thử đổi Inputs: response <b>{size === 'large' ? '600 B' : '20 KB'}</b>, đường đi <b>{pathKey === 'plain' ? 'VXLAN' : 'mạng thường'}</b>,{' '}
            {blocked ? 'cho ICMP đi qua' : 'chặn ICMP'}, hoặc bật một cách sửa.
          </p>
        </>
      ),
    },
    (s) => {
      s.hot = [];
      s.frag = false;
      s.anat = pkt;
      s.term = null;
    },
  );
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const SEG_TONE: Record<Seg, Tone> = { wait: 'muted', fly: 'kernel', ok: 'ok', drop: 'danger' };

function Anatomy({ limit, size, frag, tunnel }: { limit: number; size: number; frag: boolean; tunnel: boolean }) {
  // Trục bắt đầu từ 1000 B để thấy rõ phần chênh vài chục byte
  const X0 = 14;
  const px = (b: number) => X0 + (Math.max(b, 1000) - 1000) * 0.62;
  const over = size > limit;
  return (
    <>
      <Label x={X0} y={57} size={13} tone="muted">
        {tunnel ? `Đường hầm cho phép gói ≤ ${limit} B` : `Đường đi cho phép gói ≤ ${limit} B`}
      </Label>
      <rect x={X0} y={62} width={px(limit) - X0} height={12} rx={3} className="tone-ok" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
      {size > 0 && (
        <>
          <Label x={X0} y={92} size={13} tone={over && !frag ? 'danger' : 'muted'}>
            {frag ? `DF=0: cắt ${size} B thành 2 mảnh` : `Server gửi gói ${size} B (DF=1)`}
          </Label>
          {frag ? (
            <>
              <rect x={X0} y={97} width={px(limit) - X0} height={12} rx={3} className="tone-kernel" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
              <rect x={px(limit) + 6} y={97} width={Math.max(10, (size - limit) * 0.62)} height={12} rx={3} className="tone-kernel" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
            </>
          ) : (
            <>
              <rect x={X0} y={97} width={px(Math.min(size, limit)) - X0} height={12} rx={3} className="tone-kernel" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
              {over && <rect x={px(limit)} y={97} width={px(size) - px(limit)} height={12} rx={3} className="tone-danger" style={{ fill: 'var(--tone)', stroke: 'var(--tone)', opacity: 0.8 }} />}
            </>
          )}
        </>
      )}
      <line x1={px(limit)} x2={px(limit)} y1={58} y2={112} style={{ stroke: 'var(--c-danger)', strokeWidth: 1.5, strokeDasharray: '3 3' }} />
    </>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const P = PATHS[String(inputs.path ?? 'vxlan')] ?? PATHS.vxlan;
  const blocked = Boolean(inputs.icmpBlocked ?? true);
  const tunnel = P.over > 0;
  const total = String(inputs.size ?? 'large') === 'large' ? 20480 : 600;
  const hot = (k: string) => s.hot.includes(k);
  const pk = s.pkt;
  return (
    <Stage label="Gói tin lớn bị vứt khi đi qua đường hầm có MTU nhỏ">
      <Label x={20} y={30} size={18} weight={700}>
        {tunnel ? `Path MTU ${P.mtu}: ${P.what}` : 'Path MTU 1500: mạng thường'}
      </Label>
      <Label x={940} y={30} anchor="end" size={15} mono>
        {s.clock}
      </Label>

      <Box x={20} y={56} w={170} h={124} title="Client" sub={P.cSub} tone="app" active={hot('c')}>
        <Pill x={12} y={52} text={s.status} tone={s.status.includes('OK') ? 'ok' : s.status.includes('timeout') ? 'danger' : 'app'} />
        <text x={12} y={100} className="box-sub">
          nhận {s.got.toLocaleString('vi-VN')} / {total.toLocaleString('vi-VN')} B
        </text>
      </Box>
      <Box x={290} y={56} w={200} h={124} title={P.gw} sub={P.gwSub} tone="net" active={hot('gw')} dashed={!tunnel}>
        <Pill x={12} y={52} text={`MTU bên trong ${P.mtu}`} tone={tunnel ? 'danger' : 'net'} />
        <text x={12} y={100} className="box-sub">
          {s.gwX ? '✕ vứt gói quá cỡ' : tunnel ? 'bọc gói rồi chuyển' : 'chuyển tiếp'}
        </text>
      </Box>
      <Box x={560} y={56} w={160} h={124} title="Firewall" sub="trước server" tone={blocked ? 'danger' : 'ok'} active={hot('fw')}>
        <Pill x={12} y={52} text={blocked ? 'deny icmp all' : 'allow icmp 3/4'} tone={blocked ? 'danger' : 'ok'} />
        <text x={12} y={100} className="box-sub">
          {s.fwX ? '✕ chặn ICMP' : 'ra: cho phép'}
        </text>
      </Box>
      <Box x={780} y={56} w={160} h={124} title="API orders" sub={`${SRV}:8080`} tone="kernel" active={hot('s')}>
        <Pill x={12} y={52} text={`MSS ${s.mss}`} tone="kernel" />
        <text x={12} y={100} className="box-sub">
          eth0 mtu 1500
        </text>
      </Box>

      <Wire from={[190, 118]} to={[290, 118]} tone={tunnel ? 'danger' : 'net'} dashed={tunnel} label={`MTU ${P.mtu}`} />
      <Wire from={[490, 118]} to={[560, 118]} tone="net" label="1500" />
      <Wire from={[720, 118]} to={[780, 118]} tone="net" label="1500" />
      <line x1={AT.c} x2={AT.s} y1={LANE} y2={LANE} style={{ stroke: 'var(--line-2)', strokeWidth: 1.2, strokeDasharray: '2 6' }} />

      {pk && <Packet key={pk.key} x={AT[pk.at]} y={LANE} layers={pk.layers} caption={pk.caption} />}
      {pk?.lost && (
        <Label x={AT[pk.at]} y={200} anchor="middle" size={18} tone="danger" weight={700}>
          ✕
        </Label>
      )}

      <Box
        x={20}
        y={262}
        w={440}
        h={118}
        title="Gói tin so với MTU"
        sub={s.anat ? (s.anat > P.mtu && !s.frag ? `${s.anat} > ${P.mtu}: không vừa` : `${s.anat} ≤ ${P.mtu}: vừa`) : 'trục từ 1000 B'}
        tone="net"
      >
        <Anatomy limit={P.mtu} size={s.anat} frag={s.frag} tunnel={tunnel} />
      </Box>

      <Box
        x={480}
        y={262}
        w={460}
        h={118}
        title={`Response ${total.toLocaleString('vi-VN')} B → ${s.segs.length || '?'} đoạn TCP`}
        sub={`gửi lại: ${s.retx} lần · RTO ${s.rto}`}
        tone="kernel"
      >
        {s.segs.length > 0 && (
          <Slots
            x={14}
            y={56}
            slotW={24}
            slotH={24}
            items={s.segs.map((g, i) => ({ id: `g${i}`, text: String(i + 1), tone: SEG_TONE[g] }))}
          />
        )}
        <rect x={14} y={92} width={428} height={9} rx={4} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)' }} />
        <rect x={14} y={92} width={(428 * s.got) / total} height={9} rx={4} style={{ fill: 'var(--c-ok)', transition: 'width var(--dur)' }} />
      </Box>

      <Html x={20} y={394} w={300} h={140}>
        <div className="minitable tone-kernel" style={{ padding: '6px 10px', fontSize: 13.5, lineHeight: 1.55 }}>
          <div style={{ fontWeight: 600 }}>Kernel server biết gì</div>
          <div>
            MSS đang dùng: <b style={{ fontFamily: 'var(--mono)' }}>{s.mss}</b>
          </div>
          <div>
            PMTU tới client: <b style={{ fontFamily: 'var(--mono)', color: s.pmtu < 1500 ? 'var(--c-ok)' : undefined }}>{s.pmtu}</b>
            <span style={{ color: 'var(--muted)' }}> {s.pmtu < 1500 ? '(nhờ ICMP)' : '(chỉ đoán)'}</span>
          </div>
          <div>
            Cờ DF: <b>bật</b> · gửi lại: <b style={{ color: s.retx ? 'var(--c-danger)' : undefined }}>{s.retx}</b>
          </div>
        </div>
      </Html>
      <Html x={340} y={394} w={600} h={140}>
        <div
          style={{
            height: '100%',
            background: 'var(--panel-2)',
            border: '1.5px solid var(--line-2)',
            borderRadius: 10,
            padding: '6px 10px',
            fontFamily: 'var(--mono)',
            fontSize: 11,
            lineHeight: 1.5,
            overflow: 'hidden',
          }}
        >
          {s.term ? (
            <>
              <div style={{ color: 'var(--c-app)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>$ {s.term.cmd}</div>
              {s.term.out.map((l, i) => (
                <div key={i} style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {l}
                </div>
              ))}
            </>
          ) : (
            <div style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 14 }}>Terminal: các lệnh tự kiểm sẽ hiện ở đây</div>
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
      <h2>Vì sao cần hiểu MTU?</h2>
      <p>
        Lỗi MTU là một trong những sự cố khó chịu nhất vì nó <b>chọn lọc</b>: bắt tay chạy, health check chạy, request nhỏ chạy; chỉ response lớn
        (danh sách, file, trang HTML) treo tới timeout. Nó thường xuất hiện ngay sau khi đổi hạ tầng: chuyển lên Kubernetes với overlay, nối
        VPN site-to-site, bật WireGuard, đổi CNI, chạy Docker trong VM có MTU nhỏ. Nhìn từ app thì giống hệt "DB chậm" hay "upstream treo".
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>MTU</b>: gói IP lớn nhất một đường truyền mang được (Ethernet 1500, jumbo frame 9000/9001).
        </li>
        <li>
          <b>MSS</b>: dữ liệu TCP lớn nhất trong một đoạn = MTU − 40 (IPv4 + TCP không option). Mỗi bên khai MSS trong SYN, lấy giá trị nhỏ hơn.
        </li>
        <li>
          <b>Đường hầm</b> (VXLAN, GRE, IPsec, WireGuard) bọc gói vào gói khác, nên MTU bên trong = MTU bên dưới − overhead.
        </li>
        <li>
          <b>DF + PMTUD</b>: TCP trên Linux bật DF; router không chuyển được thì vứt và gửi <b>ICMP type 3 code 4</b> kèm MTU chặng kế. Kernel nguồn
          ghi PMTU vào route cache (10 phút) và cắt nhỏ lại.
        </li>
        <li>
          <b>Black hole</b>: ICMP đó bị firewall chặn → nguồn không bao giờ biết → gửi lại mãi cùng một gói to.
        </li>
      </ul>

      <h2>Bảng overhead hay gặp</h2>
      <table>
        <thead>
          <tr>
            <th>Đường hầm</th>
            <th>Overhead</th>
            <th>MTU bên trong (mạng dưới 1500)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>VXLAN (Flannel, Calico VXLAN, Cilium)</td>
            <td>50 B</td>
            <td>1450</td>
          </tr>
          <tr>
            <td>Geneve (OVN, AWS GWLB)</td>
            <td>50 B + option</td>
            <td>≤ 1450</td>
          </tr>
          <tr>
            <td>IP-in-IP (Calico IPIP)</td>
            <td>20 B</td>
            <td>1480</td>
          </tr>
          <tr>
            <td>WireGuard</td>
            <td>60 B (IPv4) / 80 B (IPv6)</td>
            <td>1420 (mặc định wg-quick)</td>
          </tr>
          <tr>
            <td>IPsec ESP (AES-GCM, tunnel mode)</td>
            <td>khoảng 60–73 B</td>
            <td>khoảng 1400 (hay đặt MSS 1360)</td>
          </tr>
          <tr>
            <td>PPPoE (cáp quang gia đình)</td>
            <td>8 B</td>
            <td>1492</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp / hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Chặn ICMP cho an toàn."</b> Chặn echo request (ping) từ Internet thì tuỳ chính sách, nhưng ICMP type 3 (đặc biệt code 4) và ICMPv6
          type 2 phải được đi qua. Thiếu nó, PMTUD chết.
        </li>
        <li>
          <b>"Ping được nghĩa là mạng ổn."</b> Ping mặc định chỉ 84 byte. Phải ping với <code>-M do -s 1472</code> mới kiểm tra gói đầy cỡ.
        </li>
        <li>
          <b>Tăng timeout của app.</b> Không cứu được: gói to sẽ không bao giờ tới.
        </li>
        <li>
          <b>Đặt MTU interface to hơn đường đi</b> (vd Docker bridge 1500 trong VM 1450, hay jumbo 9001 trong VPC nhưng đi qua VPN/Internet 1500).
          Trong VPC AWS, lưu lượng ra Internet gateway hoặc qua VPN bị giới hạn 1500 dù instance để 9001.
        </li>
        <li>
          <b>Chỉ sửa TCP bằng MSS clamping</b> rồi quên UDP: DNS response lớn, QUIC/HTTP3, syslog UDP vẫn có thể vượt cỡ.
        </li>
      </ul>

      <h2>Liên hệ thực tế: lệnh tự kiểm</h2>
      <pre>
        <code>{`# Dò Path MTU (1472 + 28 = 1500)
ping -M do -s 1472 -c 3 10.244.2.17
tracepath -n 10.244.2.17

# MTU của interface và PMTU kernel đã học
ip link show eth0
ip route get 10.244.2.17          # "mtu 1450" nếu đã nhận ICMP
ip route show cache                # IPv4 trên kernel mới: dùng ip route get

# Thấy gói to bị gửi lại, và ICMP có tới không
sudo tcpdump -ni any 'tcp port 8080 and greater 1400'
sudo tcpdump -ni any 'icmp[icmptype] == 3 and icmp[icmpcode] == 4'

# Socket đang dùng MSS/PMTU bao nhiêu
ss -tin dst 10.244.1.9 | grep -o 'mss:[0-9]*\\|pmtu:[0-9]*'

# Kubernetes: MTU trong pod và trên node
kubectl exec -it web-0 -- cat /sys/class/net/eth0/mtu
ip -d link show flannel.1          # vxlan id 1 ... mtu 1450`}</code>
      </pre>
      <p>
        Mẹo: <code>curl</code> một endpoint trả ít dữ liệu và một endpoint trả nhiều dữ liệu từ cùng một máy. Nhỏ chạy, lớn treo, cùng mạng
        thì gần như chắc chắn là MTU.
      </p>

      <h2>Góc Middle: tách sự cố cho nhanh</h2>
      <ol>
        <li>Lỗi có phụ thuộc kích thước không? Thử <code>?limit=1</code> và <code>?limit=100</code>.</li>
        <li>Chỉ xảy ra qua một đường cụ thể (VPN, giữa hai node khác nhau, giữa hai VPC)? So sánh pod cùng node và khác node.</li>
        <li>tcpdump phía gửi: có cùng seq gửi lại với length gần MSS không? Có thấy ICMP 3/4 không?</li>
        <li>Dò PMTU bằng ping DF, đặt MTU/MSS đúng, rồi kiểm lại bằng chính request lớn.</li>
      </ol>
      <p>
        Bài liên quan: <a href="#/lesson/encapsulation">Đóng gói các lớp</a>, <a href="#/lesson/tcp-handshake">Bắt tay TCP và MSS</a>,{' '}
        <a href="#/lesson/container-networking">Mạng container</a>, <a href="#/lesson/congestion-control">Kiểm soát tắc nghẽn</a>,{' '}
        <a href="#/lesson/network-troubleshooting">Chẩn đoán sự cố mạng</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'mtu-fragmentation',
  section: 'net',
  order: 133,
  stage: 3,
  level: 'Middle',
  title: 'MTU & gói tin bị rơi im lặng',
  short: 'MTU, PMTUD, overlay network',
  summary:
    'Request nhỏ chạy, response lớn treo: MTU, phân mảnh, Path MTU Discovery bị firewall chặn ICMP, và vì sao overlay network/VPN làm MTU nhỏ đi.',
  code: [{ name: 'mtu.sh', lang: 'shell', source: SH, caption: 'Nhận diện, dò Path MTU và sửa' }],
  inputs: [
    {
      key: 'size',
      label: 'Kích thước response',
      type: 'select',
      options: [
        { value: 'large', label: 'JSON 20 KB (/orders?limit=100)' },
        { value: 'small', label: '600 B (/orders?limit=1)' },
      ],
    },
    {
      key: 'path',
      label: 'Đường đi',
      type: 'select',
      options: [
        { value: 'vxlan', label: 'Overlay VXLAN (MTU 1450)' },
        { value: 'vpn', label: 'VPN WireGuard (MTU 1420)' },
        { value: 'plain', label: 'Mạng thường (MTU 1500)' },
      ],
    },
    { key: 'icmpBlocked', label: 'Firewall chặn ICMP', type: 'toggle', hint: 'Chặn cả ICMP "fragmentation needed"' },
    {
      key: 'fix',
      label: 'Cách sửa đã áp dụng',
      type: 'select',
      options: [
        { value: 'none', label: 'Chưa sửa' },
        { value: 'clamp', label: 'MSS clamping trên gateway' },
        { value: 'mtu', label: 'Đặt MTU đúng cho interface' },
      ],
    },
  ],
  defaults: { size: 'large', path: 'vxlan', icmpBlocked: true, fix: 'none' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'net', label: 'Gói IP · đường truyền' },
    { tone: 'kernel', label: 'Đoạn TCP đang bay' },
    { tone: 'dns', label: 'ICMP báo lỗi' },
    { tone: 'danger', label: 'Bị vứt / quá cỡ' },
    { tone: 'ok', label: 'Tới nơi' },
  ],
};

export default lesson;
