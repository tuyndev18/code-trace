import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Dir = 'inbound' | 'egress' | 'c2c' | 'k8s';
type Where = 'c0' | 'c1' | 'br' | 'nf' | 'eth' | 'ext0' | 'ext1' | 'ext2';
type Chain = 'pre' | 'route' | 'fwd' | 'post';

interface Rule {
  chain: string;
  rule: string;
  hit: number;
}
interface S {
  pkt: null | { key: string; at: Where; layers: PacketLayer[]; caption?: string };
  hl: string[];
  /** Những gì đã được tạo: c0, c1 (netns), veth0, veth1, ip0, ip1, br */
  made: string[];
  chain: Chain[];
  rules: Rule[];
  ruleHl: number[];
  hdr: { title: string; rows: [string, string][]; hl: number[] };
  status: [string, Tone];
  ct: string;
}

const TERM = `# 1) Chạy container, publish cổng 8080 của host → 80 của container
docker run -d --name web -p 8080:80 nginx
# 2) Nhìn vào network namespace của container
pid=$(docker inspect -f '{{.State.Pid}}' web)
sudo nsenter -t $pid -n ip addr     # eth0@if7: 172.17.0.2/16
sudo nsenter -t $pid -n ip route    # default via 172.17.0.1
# 3) Đầu kia của cặp veth nằm trên host, cắm vào bridge docker0
ip link show master docker0         # veth3a1f@if6
bridge link
# 4) Luật NAT Docker vừa tạo, và bảng conntrack
sudo iptables -t nat -L -n -v
sudo conntrack -L -p tcp
# 5) Mạng do người dùng tạo: có DNS nội bộ theo tên container
docker network create mynet
docker run -d --name db  --network mynet postgres:16
docker run -d --name api --network mynet myapi
docker exec api getent hosts db     # 172.18.0.3  db
`;

const IPT = `# iptables-save (rút gọn) sau khi chạy web -p 8080:80
*nat
-A PREROUTING -m addrtype --dst-type LOCAL -j DOCKER
-A OUTPUT ! -d 127.0.0.0/8 -m addrtype --dst-type LOCAL -j DOCKER
-A POSTROUTING -s 172.17.0.0/16 ! -o docker0 -j MASQUERADE
-A POSTROUTING -s 172.18.0.0/16 ! -o br-mynet -j MASQUERADE
-A DOCKER -i docker0 -j RETURN
-A DOCKER ! -i docker0 -p tcp --dport 8080 -j DNAT --to-destination 172.17.0.2:80
*filter
-A FORWARD -o docker0 -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
-A DOCKER -d 172.17.0.2/32 ! -i docker0 -o docker0 -p tcp --dport 80 -j ACCEPT
-A DOCKER-ISOLATION-STAGE-2 -o docker0 -j DROP   # mạng khác không vào được
`;

const K8S = `# Node 1: podCIDR 10.244.1.0/24 · Node 2: podCIDR 10.244.2.0/24
# Kubelet tạo pod → runtime tạo netns → gọi CNI plugin (ADD)
#   CNI: tạo veth, gắn IP từ podCIDR, thêm route
$ ip route   # trên node 1, CNI kiểu định tuyến (Calico BGP...)
10.244.1.2 dev cali1a2b scope link        # pod nằm trên chính node này
10.244.2.0/24 via 10.0.0.6 dev eth0       # pod của node 2: gửi qua node 2
# CNI kiểu overlay (Flannel VXLAN): gói pod được bọc trong UDP 8472
10.244.2.0/24 via 10.244.2.0 dev flannel.1 onlink
# Service ClusterIP: kube-proxy (iptables mode) DNAT tới một pod
-A KUBE-SERVICES -d 10.96.0.20/32 -p tcp --dport 80 -j KUBE-SVC-API
-A KUBE-SVC-API -m statistic --mode random --probability 0.5 -j KUBE-SEP-1
-A KUBE-SEP-1 -p tcp -j DNAT --to-destination 10.244.2.7:8080
`;

const ln = (src: string, s: string) => src.split('\n').findIndex((l) => l.includes(s)) + 1;
const T = (a: string, b?: string) => `terminal.sh:${ln(TERM, a)}${b ? `-${ln(TERM, b)}` : ''}`;
const I = (a: string, b?: string) => `iptables.txt:${ln(IPT, a)}${b ? `-${ln(IPT, b)}` : ''}`;
const K = (a: string, b?: string) => `k8s.txt:${ln(K8S, a)}${b ? `-${ln(K8S, b)}` : ''}`;

const HOST = '10.0.0.5';
const CLI = '203.0.113.9';
const GH = '140.82.112.5';

interface Net {
  br: string;
  brIp: string;
  c: [string, string];
  ip: [string, string];
  veth: [string, string];
}
const NETS: Record<'docker' | 'user' | 'k8s', Net> = {
  docker: { br: 'docker0', brIp: '172.17.0.1/16', c: ['web', ''], ip: ['172.17.0.2', ''], veth: ['veth3a1f', ''] },
  user: { br: 'br-mynet', brIp: '172.18.0.1/16', c: ['api', 'db'], ip: ['172.18.0.2', '172.18.0.3'], veth: ['veth5c01', 'veth9e2d'] },
  k8s: { br: 'cni0', brIp: '10.244.1.1/24', c: ['pod frontend', 'pod (khác)'], ip: ['10.244.1.2', '10.244.1.3'], veth: ['veth-a1', 'veth-b2'] },
};
const netOf = (d: Dir) => (d === 'c2c' ? NETS.user : d === 'k8s' ? NETS.k8s : NETS.docker);

const DOCKER_RULES: Rule[] = [
  { chain: 'nat PREROUTING', rule: 'addrtype LOCAL → DOCKER', hit: 0 },
  { chain: 'nat DOCKER', rule: 'tcp dpt:8080 → DNAT 172.17.0.2:80', hit: 0 },
  { chain: 'filter FORWARD', rule: '→ 172.17.0.2:80 qua docker0: ACCEPT', hit: 0 },
  { chain: 'nat POSTROUTING', rule: '-s 172.17.0.0/16 ! -o docker0 → MASQUERADE', hit: 0 },
];
const USER_RULES: Rule[] = [
  { chain: 'nat (trong netns)', rule: '127.0.0.11:53 → DNS của dockerd', hit: 0 },
  { chain: 'filter ISOLATION', rule: 'br-mynet ↔ docker0: DROP', hit: 0 },
  { chain: 'nat POSTROUTING', rule: '-s 172.18.0.0/16 ! -o br-mynet → MASQ', hit: 0 },
];
const K8S_RULES: Rule[] = [
  { chain: 'KUBE-SERVICES', rule: '10.96.0.20:80 → KUBE-SVC-API', hit: 0 },
  { chain: 'KUBE-SVC-API', rule: 'random 50% → KUBE-SEP-1 (hoặc SEP-2)', hit: 0 },
  { chain: 'KUBE-SEP-1', rule: 'DNAT → 10.244.2.7:8080', hit: 0 },
  { chain: 'POSTROUTING', rule: 'pod → pod: KHÔNG NAT', hit: 0 },
];

function build(inputs: Record<string, unknown>) {
  const raw = String(inputs.dir ?? 'inbound');
  const dir: Dir = (['inbound', 'egress', 'c2c', 'k8s'].includes(raw) ? raw : 'inbound') as Dir;
  const net = netOf(dir);

  const r = recorder<S>({
    pkt: null,
    hl: [],
    made: [],
    chain: [],
    rules: [],
    ruleHl: [],
    hdr: { title: 'Header gói tin', rows: [], hl: [] },
    status: ['', 'muted'],
    ct: '',
  });
  const s = r.state;
  const hdr = (title: string, rows: [string, string][], hl: number[] = []) => {
    s.hdr = { title, rows, hl };
  };
  const hit = (i: number) => {
    s.rules[i].hit++;
    s.ruleHl = [i];
  };

  /* ================= Docker (inbound / egress) ================= */
  if (dir === 'inbound' || dir === 'egress') {
    r.step(
      {
        title: 'docker run -p 8080:80: Docker làm gì với mạng?',
        note: (
          <>
            <p>
              Một dòng lệnh, nhưng Docker phải dựng cả một mạng nhỏ: cho container một "card mạng" riêng, một IP riêng, nối nó với host, và viết
              luật để gói từ ngoài vào cổng 8080 của host tới được cổng 80 của container. Tất cả bằng tính năng có sẵn của kernel Linux:{' '}
              <b>network namespace</b>, <b>veth</b>, <b>bridge</b> và <b>iptables</b>.
            </p>
            <p className="muted">
              Hướng đang xem: {dir === 'inbound' ? 'từ Internet vào container (published port)' : 'từ container ra Internet'}. Đổi trong Inputs.
            </p>
          </>
        ),
        code: T('docker run -d --name web'),
        log: log.app('docker run -d --name web -p 8080:80 nginx'),
      },
      () => {
        s.hl = ['host'];
        s.status = ['host chỉ có eth0 10.0.0.5 và bridge docker0', 'muted'];
        s.made = ['br'];
      },
    );
    r.step(
      {
        title: 'Network namespace: một ngăn xếp mạng riêng',
        note: (
          <>
            <p>
              Docker tạo một <b>network namespace</b> mới cho container. Bên trong nó là một bản sao độc lập của ngăn xếp mạng: danh sách card mạng
              riêng (lúc này chỉ có <code>lo</code>), bảng định tuyến riêng, bảng iptables riêng, bảng socket riêng. Vì vậy nginx trong container
              lắng nghe cổng 80 mà không đụng cổng 80 của host hay của container khác.
            </p>
            <p>
              Namespace mới tinh thì cô lập hoàn toàn: không có đường nào ra ngoài. Phải "đi dây" cho nó.
            </p>
          </>
        ),
        code: T('pid=$(docker inspect', 'nsenter -t $pid -n ip addr'),
        log: log.os('unshare(CLONE_NEWNET) → netns mới'),
      },
      () => {
        s.made.push('c0');
        s.hl = ['c0'];
        s.status = ['netns "web": chỉ có lo, chưa ra được đâu', 'kernel'];
      },
    );
    r.step(
      {
        title: 'Cặp veth: sợi cáp ảo có hai đầu',
        note: (
          <>
            <p>
              <b>veth</b> luôn đi theo cặp: gói vào đầu này thì ra đầu kia, như một sợi cáp mạng. Docker tạo cặp veth, đẩy một đầu vào namespace
              của container và đổi tên thành <code>eth0</code>; đầu còn lại ở lại host với tên kiểu <code>{net.veth[0]}</code>.
            </p>
            <p>
              Đầu trên host được cắm vào <b>bridge docker0</b>: một <b>switch ảo tầng 2</b> trong kernel. Mọi container trên mạng mặc định đều cắm
              vào switch này, giống các máy tính cắm chung một switch trong LAN (bài <a href="#/lesson/switch-arp">Switch & ARP</a>).
            </p>
          </>
        ),
        code: T('ip link show master docker0', 'bridge link'),
        log: log.os(`ip link add ${net.veth[0]} type veth peer eth0 (trong netns) · master docker0`),
      },
      () => {
        s.made.push('veth0');
        s.hl = ['c0', 'br'];
        s.status = [`${net.veth[0]} cắm vào docker0`, 'hw'];
      },
    );
    r.step(
      {
        title: 'IP và default route cho container',
        note: (
          <>
            <p>
              IPAM của Docker cấp <code>172.17.0.2/16</code> cho <code>eth0</code> và đặt default route qua <code>172.17.0.1</code>: chính là IP
              của docker0 trên host. Với container, host đóng vai <b>router</b> (default gateway), giống router nhà bạn.
            </p>
            <p>
              Để host chịu chuyển gói giữa docker0 và eth0, Docker bật <code>net.ipv4.ip_forward=1</code>. Dải 172.17.0.0/16 là địa chỉ riêng:
              Internet không biết đường về, nên sẽ cần NAT.
            </p>
          </>
        ),
        code: T('nsenter -t $pid -n ip addr', 'nsenter -t $pid -n ip route'),
        log: log.net('eth0 172.17.0.2/16 · default via 172.17.0.1'),
      },
      () => {
        s.made.push('ip0');
        s.hl = ['c0', 'br', 'nf'];
        s.status = ['container 172.17.0.2, gateway 172.17.0.1 (host)', 'net'];
      },
    );
    r.step(
      {
        title: 'Docker ghi luật iptables: DNAT và MASQUERADE',
        note: (
          <>
            <p>Hai luật quan trọng nhất trong bảng nat:</p>
            <ul>
              <li>
                <b>DNAT</b> (vì có <code>-p 8080:80</code>): gói tới cổng 8080 của host bị đổi <i>đích</i> thành <code>172.17.0.2:80</code>. Đây
                chính là port forwarding (bài <a href="#/lesson/nat">NAT</a>).
              </li>
              <li>
                <b>MASQUERADE</b> cho cả dải 172.17.0.0/16 đi ra ngoài: đổi <i>nguồn</i> thành IP của card ra (eth0).
              </li>
            </ul>
            <p className="muted">
              Ngoài ra Docker thường chạy thêm <code>docker-proxy</code> (tiến trình userland lắng nghe :8080) để phục vụ vài trường hợp iptables
              không bắt được, như gọi từ chính host qua 127.0.0.1.
            </p>
          </>
        ),
        code: I('PREROUTING', 'DNAT --to-destination'),
        log: log.os('iptables -t nat: +DNAT :8080 → 172.17.0.2:80, +MASQUERADE 172.17.0.0/16'),
      },
      () => {
        s.rules = DOCKER_RULES.map((x) => ({ ...x }));
        s.ruleHl = [1, 3];
        s.hl = ['nf'];
        s.status = ['luật NAT đã sẵn sàng', 'kernel'];
      },
    );
  }

  /* ---------- inbound ---------- */
  if (dir === 'inbound') {
    r.step(
      {
        title: `Client gửi SYN tới ${HOST}:8080`,
        note: (
          <p>
            Một trình duyệt ngoài Internet mở kết nối tới <code>{HOST}:8080</code>. Với client, chỉ có host; nó không biết có container nào. Gói
            tới card eth0 của host.
          </p>
        ),
        log: log.net(`${CLI}:51000 → ${HOST}:8080 SYN`),
      },
      () => {
        s.hl = ['ext0', 'eth'];
        s.pkt = { key: 'in', at: 'eth', layers: ['IP', 'TCP :8080', { text: 'SYN', tone: 'kernel' }] };
        hdr('Gói vừa tới eth0', [
          ['nguồn', `${CLI}:51000`],
          ['đích', `${HOST}:8080`],
        ], [1]);
        s.status = ['gói vào eth0', 'net'];
      },
    );
    r.step(
      {
        title: 'PREROUTING → DOCKER: DNAT đổi đích',
        note: (
          <>
            <p>
              Ngay khi gói vào, trước cả quyết định định tuyến, netfilter chạy chuỗi <b>PREROUTING</b> của bảng nat. Đích là IP cục bộ của host
              nên nhảy sang chuỗi <code>DOCKER</code>, khớp luật <code>dport 8080</code>: đích bị viết lại thành <code>172.17.0.2:80</code>.
            </p>
            <p>
              Conntrack ghi lại phép dịch này cho cả kết nối. Chỉ gói <b>đầu tiên</b> (SYN) đi qua bảng nat; các gói sau của cùng kết nối được
              conntrack dịch tự động.
            </p>
          </>
        ),
        code: I('-A PREROUTING', 'DNAT --to-destination'),
        log: log.os(`DNAT ${HOST}:8080 → 172.17.0.2:80`),
      },
      () => {
        s.hl = ['nf'];
        s.chain = ['pre'];
        hit(0);
        s.rules[1].hit++;
        s.ruleHl = [0, 1];
        s.pkt = { key: 'in', at: 'nf', layers: ['IP', 'TCP :80', { text: 'SYN', tone: 'kernel' }], caption: 'đích đã đổi' };
        hdr('Sau DNAT', [
          ['nguồn', `${CLI}:51000`],
          ['đích', '172.17.0.2:80 (trước: 10.0.0.5:8080)'],
        ], [1]);
        s.ct = `conntrack: ${CLI}:51000 → ${HOST}:8080 ⇄ 172.17.0.2:80`;
        s.status = ['PREROUTING (nat) → DNAT', 'kernel'];
      },
    );
    r.step(
      {
        title: 'Định tuyến + FORWARD: gói được phép đi tiếp',
        note: (
          <>
            <p>
              Giờ mới tới quyết định định tuyến. Đích <code>172.17.0.2</code> không phải của host, nằm trong mạng 172.17.0.0/16 gắn với docker0,
              nên gói được <b>chuyển tiếp</b> (forward) sang docker0, không đi lên ứng dụng nào trên host.
            </p>
            <p>
              Gói chuyển tiếp đi qua chuỗi <b>FORWARD</b> của bảng filter, nơi Docker đặt luật ACCEPT cho đúng cổng đã publish. Lưu ý: gói này{' '}
              <b>không đi qua chuỗi INPUT</b>, nên luật tường lửa kiểu <code>ufw deny 8080</code> (nằm ở INPUT) không chặn được nó. Đây là bất ngờ
              bảo mật kinh điển của Docker.
            </p>
          </>
        ),
        code: I('-A DOCKER -d 172.17.0.2/32'),
        log: log.os('route: 172.17.0.2 dev docker0 · FORWARD ACCEPT'),
      },
      () => {
        s.chain = ['pre', 'route', 'fwd'];
        hit(2);
        s.pkt = { key: 'in', at: 'nf', layers: ['IP', 'TCP :80', { text: 'SYN', tone: 'kernel' }], caption: 'forward → docker0' };
        s.status = ['routing → docker0, FORWARD: ACCEPT', 'kernel'];
      },
    );
    r.step(
      {
        title: 'Qua bridge, xuống veth, vào eth0 của container',
        note: (
          <p>
            docker0 là switch: nó tra bảng MAC, thấy MAC của 172.17.0.2 nằm sau cổng <code>{net.veth[0]}</code>, đẩy frame ra cổng đó. Ra khỏi đầu
            veth trên host nghĩa là vào đầu kia, <code>eth0</code> trong namespace của container. Kernel trao gói cho socket đang lắng nghe cổng
            80: nginx.
          </p>
        ),
        log: log.net(`docker0 → ${net.veth[0]} → eth0@web`),
      },
      () => {
        s.hl = ['br', 'c0'];
        s.chain = [];
        s.ruleHl = [];
        s.pkt = { key: 'in', at: 'c0', layers: ['IP', 'TCP :80', { text: 'SYN', tone: 'kernel' }] };
        hdr('Gói tới eth0 của container', [
          ['nguồn', `${CLI}:51000`],
          ['đích', '172.17.0.2:80'],
        ], [0]);
        s.status = ['nginx trong container nhận kết nối', 'app'];
      },
    );
    r.step(
      {
        title: 'Container thấy IP thật của client',
        note: (
          <>
            <p>
              Để ý nguồn: vẫn là <code>{CLI}</code>. DNAT chỉ đổi đích, nên log của nginx trong container ghi đúng IP client. (Khác với khi đặt
              sau một reverse proxy, lúc đó phải đọc <code>X-Forwarded-For</code>.)
            </p>
            <p className="muted">
              Ngoại lệ: khi Docker dùng <code>docker-proxy</code> (ví dụ gọi qua localhost, hoặc tắt <code>userland-proxy</code> không đúng
              cách), container sẽ thấy nguồn là <code>172.17.0.1</code>.
            </p>
          </>
        ),
        log: log.app(`nginx access: ${CLI} "GET / HTTP/1.1" 200`),
      },
      () => {
        s.hdr.hl = [0];
      },
    );
    r.step(
      {
        title: 'Gói trả lời: ra default gateway',
        note: (
          <p>
            nginx trả lời từ <code>172.17.0.2:80</code> tới <code>{CLI}:51000</code>. Đích không cùng mạng nên container gửi tới default gateway{' '}
            <code>172.17.0.1</code>: qua veth, qua docker0, lên ngăn xếp mạng của host.
          </p>
        ),
        log: log.net(`172.17.0.2:80 → ${CLI}:51000 SYN-ACK`),
      },
      () => {
        s.hl = ['c0', 'br', 'nf'];
        s.pkt = { key: 'out', at: 'nf', layers: ['IP', 'TCP', { text: 'SYN-ACK', tone: 'kernel' }] };
        hdr('Gói trả lời rời container', [
          ['nguồn', '172.17.0.2:80'],
          ['đích', `${CLI}:51000`],
        ], [0]);
        s.status = ['host nhận gói trả lời từ docker0', 'kernel'];
      },
    );
    r.step(
      {
        title: 'Conntrack dịch ngược: nguồn thành 10.0.0.5:8080',
        note: (
          <>
            <p>
              Gói trả lời thuộc một kết nối conntrack đã biết, nên kernel tự <b>dịch ngược</b> phép DNAT: nguồn <code>172.17.0.2:80</code> thành{' '}
              <code>{HOST}:8080</code>. Không cần luật nào khác; luật MASQUERADE cũng không chạy vì kết nối đã có NAT.
            </p>
            <p>
              Client nhận SYN-ACK từ đúng địa chỉ nó đã gọi. Nếu không dịch ngược, client sẽ thấy trả lời từ một IP lạ và vứt đi.
            </p>
          </>
        ),
        code: T('conntrack -L -p tcp'),
        log: log.net(`un-DNAT: ${HOST}:8080 → ${CLI}:51000`),
      },
      () => {
        s.hl = ['nf', 'eth', 'ext0'];
        s.chain = ['route', 'post'];
        s.pkt = { key: 'out', at: 'ext0', layers: ['IP', 'TCP', { text: 'SYN-ACK', tone: 'kernel' }] };
        hdr('Gói trả lời ra eth0', [
          ['nguồn', `${HOST}:8080 (trước: 172.17.0.2:80)`],
          ['đích', `${CLI}:51000`],
        ], [0]);
        s.status = ['conntrack un-DNAT → ra eth0', 'ok'];
      },
    );
    r.step(
      {
        title: 'Publish cổng an toàn hơn',
        note: (
          <>
            <p>
              <code>-p 8080:80</code> mặc định lắng nghe trên <b>mọi</b> IP của host (0.0.0.0), và luật DNAT nằm trước tường lửa INPUT. Một
              Postgres chạy <code>-p 5432:5432</code> trên VPS là lộ thẳng ra Internet dù ufw đã "chặn".
            </p>
            <ul>
              <li>
                Chỉ cho máy local: <code>-p 127.0.0.1:5432:5432</code>.
              </li>
              <li>
                Service nội bộ (DB, Redis) không cần <code>-p</code>: cho chúng vào cùng network với app (chọn hướng "container ↔ container").
              </li>
              <li>
                Muốn lọc lưu lượng tới container: đặt luật ở chuỗi <code>DOCKER-USER</code>, chuỗi Docker chừa sẵn cho bạn.
              </li>
            </ul>
          </>
        ),
        code: I('-A DOCKER ! -i docker0'),
        log: log.warn('-p mặc định bind 0.0.0.0, bỏ qua INPUT của ufw'),
      },
      () => {
        s.pkt = null;
        s.hl = ['nf'];
        s.chain = [];
        s.ruleHl = [1];
        s.status = ['dùng DOCKER-USER hoặc bind 127.0.0.1', 'danger'];
      },
    );
  }

  /* ---------- egress ---------- */
  if (dir === 'egress') {
    r.step(
      {
        title: 'Container gọi api.github.com',
        note: (
          <p>
            App trong container chạy <code>curl https://api.github.com</code>. Sau khi phân giải DNS (container dùng resolver của host, chép từ{' '}
            <code>/etc/resolv.conf</code>), nó gửi SYN từ <code>172.17.0.2:40112</code> tới <code>{GH}:443</code>. Đích ở ngoài mạng nên gói đi
            tới default gateway 172.17.0.1.
          </p>
        ),
        log: log.app(`connect 172.17.0.2:40112 → ${GH}:443`),
      },
      () => {
        s.hl = ['c0'];
        s.pkt = { key: 'eg', at: 'c0', layers: ['IP', 'TCP :443', { text: 'SYN', tone: 'kernel' }] };
        hdr('Gói rời container', [
          ['nguồn', '172.17.0.2:40112'],
          ['đích', `${GH}:443`],
        ], [0]);
        s.status = ['container → default gw 172.17.0.1', 'app'];
      },
    );
    r.step(
      {
        title: 'Qua veth và docker0 lên host',
        note: (
          <p>
            Gói đi ra <code>eth0</code> của container, sang đầu <code>{net.veth[0]}</code> trên host, vào bridge docker0. MAC đích là MAC của chính
            docker0 (gateway), nên bridge trao gói lên ngăn xếp IP của host để định tuyến.
          </p>
        ),
        log: log.net(`eth0@web → ${net.veth[0]} → docker0`),
      },
      () => {
        s.hl = ['c0', 'br'];
        s.pkt = { key: 'eg', at: 'br', layers: ['IP', 'TCP :443', { text: 'SYN', tone: 'kernel' }] };
        s.status = ['bridge chuyển gói lên host để route', 'hw'];
      },
    );
    r.step(
      {
        title: 'Định tuyến: ra eth0, qua FORWARD',
        note: (
          <p>
            Bảng định tuyến của host: đích {GH} đi qua default route, card <code>eth0</code>. Vì ip_forward=1 và luật FORWARD của Docker cho phép
            lưu lượng từ docker0 đi ra, gói được chuyển tiếp. Nhưng nguồn vẫn là <code>172.17.0.2</code>: nếu gửi đi như vậy, máy chủ GitHub
            không có đường trả lời về một địa chỉ riêng.
          </p>
        ),
        log: log.os(`route ${GH} via default dev eth0 · FORWARD ACCEPT`),
      },
      () => {
        s.hl = ['nf'];
        s.chain = ['pre', 'route', 'fwd'];
        s.pkt = { key: 'eg', at: 'nf', layers: ['IP', 'TCP :443', { text: 'SYN', tone: 'kernel' }], caption: 'nguồn vẫn 172.17.0.2' };
        s.status = ['route → eth0; nguồn vẫn là IP riêng', 'kernel'];
      },
    );
    r.step(
      {
        title: 'POSTROUTING: MASQUERADE đổi nguồn',
        note: (
          <>
            <p>
              Chuỗi <b>POSTROUTING</b> chạy ngay trước khi gói rời card mạng. Luật{' '}
              <code>-s 172.17.0.0/16 ! -o docker0 -j MASQUERADE</code> khớp: nguồn đổi thành IP của card ra, <code>{HOST}</code> (giữ cổng 40112
              nếu còn trống). MASQUERADE là SNAT tự lấy IP hiện tại của card, tiện cho máy có IP động.
            </p>
            <p>Đúng y như router nhà bạn làm cho laptop: container là "máy trong LAN", host là router.</p>
          </>
        ),
        code: I('-A POSTROUTING -s 172.17.0.0/16'),
        log: log.os(`MASQUERADE 172.17.0.2:40112 → ${HOST}:40112`),
      },
      () => {
        s.chain = ['post'];
        hit(3);
        s.pkt = { key: 'eg', at: 'eth', layers: ['IP', 'TCP :443', { text: 'SYN', tone: 'kernel' }] };
        hdr('Sau MASQUERADE', [
          ['nguồn', `${HOST}:40112 (trước: 172.17.0.2)`],
          ['đích', `${GH}:443`],
        ], [0]);
        s.ct = `conntrack: 172.17.0.2:40112 ⇄ ${HOST}:40112 → ${GH}:443`;
        s.status = ['POSTROUTING (nat) → MASQUERADE', 'kernel'];
      },
    );
    r.step(
      {
        title: `GitHub thấy ${HOST}`,
        note: (
          <p>
            Máy chủ GitHub nhận kết nối từ <code>{HOST}:40112</code>. Nếu host lại ở trong private subnet trên cloud, gói còn bị NAT thêm một lần
            nữa ở NAT gateway: hai tầng NAT. Allowlist IP phía đối tác phải dùng IP public cuối cùng đó.
          </p>
        ),
        log: log.net(`${HOST}:40112 → ${GH}:443`),
      },
      () => {
        s.hl = ['eth', 'ext1'];
        s.chain = [];
        s.ruleHl = [];
        s.pkt = { key: 'eg', at: 'ext1', layers: ['IP', 'TCP :443', { text: 'SYN', tone: 'kernel' }] };
        s.status = ['đối tác chỉ thấy IP của host', 'net'];
      },
    );
    r.step(
      {
        title: 'Trả lời về: conntrack dịch ngược vào container',
        note: (
          <p>
            SYN-ACK tới <code>{HOST}:40112</code>. Conntrack nhận ra kết nối, đổi đích thành <code>172.17.0.2:40112</code>; định tuyến thấy đích nằm
            sau docker0; bridge đưa xuống veth; curl trong container nhận được trả lời. Không có luật iptables nào cho chiều về: tất cả nhờ bảng
            conntrack.
          </p>
        ),
        code: T('conntrack -L -p tcp'),
        log: log.net(`un-SNAT ${HOST}:40112 → 172.17.0.2:40112`),
      },
      () => {
        s.hl = ['ext1', 'nf', 'br', 'c0'];
        s.pkt = { key: 'egr', at: 'c0', layers: ['IP', 'TCP', { text: 'SYN-ACK', tone: 'kernel' }] };
        hdr('Gói trả lời vào container', [
          ['nguồn', `${GH}:443`],
          ['đích', `172.17.0.2:40112 (trước: ${HOST})`],
        ], [1]);
        s.status = ['conntrack un-SNAT → docker0 → container', 'ok'];
      },
    );
    r.step(
      {
        title: 'Khi nhiều container cùng gọi ra: bảng conntrack',
        note: (
          <>
            <p>
              Mỗi kết nối ra ngoài là một dòng conntrack. Server chạy hàng trăm container gọi API ngoài với kết nối ngắn có thể chạm{' '}
              <code>nf_conntrack_max</code>: kernel bắt đầu <b>vứt gói ngẫu nhiên</b> và dmesg báo <code>table full, dropping packet</code>.
            </p>
            <p>
              Cách đỡ: dùng connection pool / keepalive tới API ngoài, tăng <code>nf_conntrack_max</code>, theo dõi{' '}
              <code>nf_conntrack_count</code>. Container dùng <code>--network host</code> thì bỏ qua NAT hoàn toàn (nhanh hơn, nhưng mất cô lập
              mạng).
            </p>
          </>
        ),
        log: log.warn('sysctl net.netfilter.nf_conntrack_count / nf_conntrack_max'),
      },
      () => {
        s.pkt = null;
        s.hl = ['nf'];
        s.status = ['mỗi kết nối NAT = 1 dòng conntrack', 'kernel'];
      },
    );
  }

  /* ================= container ↔ container ================= */
  if (dir === 'c2c') {
    r.step(
      {
        title: 'docker network create mynet: một bridge riêng',
        note: (
          <>
            <p>
              Mạng do người dùng tạo là một bridge mới (<code>br-…</code>, ở đây gọi gọn là <code>br-mynet</code>) với dải IP riêng{' '}
              <code>172.18.0.0/16</code>. Khác bridge mặc định docker0 ở hai điểm quan trọng: có <b>DNS nội bộ</b> theo tên container, và các mạng
              khác nhau bị <b>cô lập</b> với nhau.
            </p>
            <p>Docker Compose tự tạo một mạng như vậy cho mỗi project, nên các service gọi nhau bằng tên (bài <a href="#/lesson/docker-compose">Docker Compose</a>).</p>
          </>
        ),
        code: T('docker network create mynet'),
        log: log.app('docker network create mynet → br-mynet 172.18.0.0/16'),
      },
      () => {
        s.made = ['br'];
        s.hl = ['br'];
        s.status = ['bridge br-mynet 172.18.0.1/16', 'hw'];
      },
    );
    r.step(
      {
        title: 'Mỗi container một network namespace',
        note: (
          <p>
            <code>db</code> và <code>api</code> mỗi container có một <b>network namespace</b> riêng: card mạng, bảng route, iptables, bảng
            socket riêng. Postgres trong db lắng nghe cổng 5432 trong namespace của nó; cổng 5432 của host vẫn trống. Lúc mới tạo, mỗi namespace
            chỉ có <code>lo</code>.
          </p>
        ),
        code: T('docker run -d --name db', 'docker run -d --name api'),
        log: log.os('netns api + netns db (chỉ có lo)'),
      },
      () => {
        s.made.push('c0', 'c1');
        s.hl = ['c0', 'c1'];
        s.status = ['hai netns cô lập, chưa nối dây', 'app'];
      },
    );
    r.step(
      {
        title: 'Hai cặp veth cắm vào cùng br-mynet',
        note: (
          <p>
            Mỗi container nhận một cặp veth: đầu <code>eth0</code> trong namespace, đầu còn lại (<code>veth5c01</code>, <code>veth9e2d</code>)
            cắm vào br-mynet. Hai container giờ giống hai máy cắm chung một switch: cùng subnet, nói chuyện trực tiếp ở tầng 2.
          </p>
        ),
        code: T('ip link show master docker0', 'bridge link'),
        log: log.os('veth5c01, veth9e2d → master br-mynet'),
      },
      () => {
        s.made.push('veth0', 'veth1');
        s.hl = ['c0', 'c1', 'br'];
        s.status = ['hai đầu veth cắm chung một switch ảo', 'hw'];
      },
    );
    r.step(
      {
        title: 'IP, gateway và resolv.conf',
        note: (
          <>
            <p>
              IPAM cấp <code>api = 172.18.0.2</code>, <code>db = 172.18.0.3</code>, gateway <code>172.18.0.1</code> (IP của br-mynet). Docker cũng
              viết <code>/etc/resolv.conf</code> của mỗi container trỏ tới <code>nameserver 127.0.0.11</code>, và ghi vài luật iptables bên dưới.
            </p>
            <p className="muted">IP do Docker cấp sẽ đổi khi container được tạo lại. Tên thì không đổi: hãy dùng tên.</p>
          </>
        ),
        code: T('nsenter -t $pid -n ip addr', 'nsenter -t $pid -n ip route'),
        log: log.net('api 172.18.0.2 · db 172.18.0.3 · gw 172.18.0.1 · dns 127.0.0.11'),
      },
      () => {
        s.made.push('ip0', 'ip1');
        s.hl = ['c0', 'c1', 'br', 'nf'];
        s.rules = USER_RULES.map((x) => ({ ...x }));
        s.ruleHl = [];
        s.status = ['api 172.18.0.2 · db 172.18.0.3', 'net'];
      },
    );
    r.step(
      {
        title: 'api tìm "db": hỏi DNS 127.0.0.11',
        note: (
          <>
            <p>
              Chuỗi kết nối của app là <code>postgres://db:5432</code>. Trong container trên mạng người dùng, <code>/etc/resolv.conf</code> trỏ tới{' '}
              <code>nameserver 127.0.0.11</code>: <b>DNS nhúng</b> của Docker. Luật iptables <i>bên trong</i> namespace của container chuyển truy
              vấn tới resolver do dockerd phục vụ.
            </p>
            <p className="muted">
              Trên bridge mặc định docker0 không có DNS này: container chỉ gọi nhau bằng IP (hoặc <code>--link</code> đã lỗi thời). Đó là lý do
              luôn nên tạo network riêng.
            </p>
          </>
        ),
        code: T('docker exec api getent hosts db'),
        log: log.net('api → 127.0.0.11:53 A? db'),
      },
      () => {
        s.hl = ['c0'];
        hit(0);
        s.pkt = { key: 'dns', at: 'c0', layers: ['UDP :53', { text: 'DNS A? db', tone: 'dns' }] };
        hdr('Truy vấn DNS', [
          ['nguồn', '172.18.0.2:39001'],
          ['đích', '127.0.0.11:53 (DNS nhúng)'],
          ['hỏi', 'A db'],
        ], [1, 2]);
        s.status = ['DNS nhúng của Docker trả lời theo tên container', 'dns'];
      },
    );
    r.step(
      {
        title: 'DNS trả về 172.18.0.3',
        note: (
          <p>
            dockerd biết container nào đang ở mạng nào, nên trả <code>db → 172.18.0.3</code>. Tên không thuộc mạng (ví dụ{' '}
            <code>api.github.com</code>) được chuyển tiếp cho DNS của host. Nếu chạy nhiều bản <code>db</code> với cùng alias, DNS trả nhiều IP
            (DNS round robin), và container bị thay thế thì IP mới tự có trong DNS: đừng bao giờ hardcode IP container.
          </p>
        ),
        log: log.ok('db = 172.18.0.3'),
      },
      () => {
        s.pkt = { key: 'dns', at: 'c0', layers: ['UDP', { text: 'db = 172.18.0.3', tone: 'dns' }] };
        hdr('Trả lời DNS', [
          ['db', '172.18.0.3'],
          ['TTL', '600 (do dockerd quản lý)'],
        ], [0]);
      },
    );
    r.step(
      {
        title: 'Cùng subnet: ARP rồi gửi thẳng qua bridge',
        note: (
          <>
            <p>
              172.18.0.3 cùng subnet /16 với api, nên không cần gateway. api phát ARP "ai là 172.18.0.3?", bridge chuyển tới mọi cổng, db trả lời
              MAC của nó. Từ đó bridge học được MAC nào ở cổng veth nào và chỉ chuyển frame đúng cổng.
            </p>
            <p>
              Gói SYN tới <code>172.18.0.3:5432</code> đi: eth0@api → veth5c01 → br-mynet → veth9e2d → eth0@db.{' '}
              <b>Không qua NAT, không cần -p</b>. Cổng 5432 của db chỉ mở bên trong mạng mynet, không lộ ra host.
            </p>
          </>
        ),
        log: log.net('172.18.0.2:41820 → 172.18.0.3:5432 SYN (L2 qua bridge)'),
      },
      () => {
        s.hl = ['c0', 'br'];
        s.ruleHl = [];
        s.pkt = { key: 'pg', at: 'br', layers: ['ETH', 'IP', 'TCP :5432'] };
        hdr('Gói qua bridge (không NAT)', [
          ['nguồn', '172.18.0.2:41820'],
          ['đích', '172.18.0.3:5432'],
          ['MAC đích', '02:42:ac:12:00:03 (db)'],
        ], [2]);
        s.status = ['bridge chuyển frame theo MAC, không NAT', 'hw'];
      },
    );
    r.step(
      {
        title: 'Postgres trong db nhận kết nối',
        note: (
          <p>
            Postgres thấy kết nối từ <code>172.18.0.2</code>, IP thật của api. Trả lời đi ngược đúng con đường đó. Toàn bộ trao đổi nằm trong
            kernel của host, qua bộ nhớ, không chạm card mạng vật lý nào.
          </p>
        ),
        log: log.ok('db: connection from 172.18.0.2'),
      },
      () => {
        s.hl = ['br', 'c1'];
        s.pkt = { key: 'pg', at: 'c1', layers: ['IP', 'TCP :5432'] };
        s.status = ['db nhận kết nối từ api', 'ok'];
      },
    );
    r.step(
      {
        title: 'Container ở mạng khác thì không tới được',
        note: (
          <>
            <p>
              Container <code>web</code> trên docker0 thử gọi <code>172.18.0.3:5432</code>. Gói tới host để route sang br-mynet, nhưng chuỗi{' '}
              <code>DOCKER-ISOLATION</code> chặn mọi lưu lượng giữa hai bridge khác nhau. Mạng Docker là ranh giới cô lập: tách frontend, backend,
              DB vào các mạng khác nhau và chỉ nối service nào cần (một container có thể tham gia nhiều mạng).
            </p>
          </>
        ),
        code: I('DOCKER-ISOLATION-STAGE-2'),
        log: log.warn('docker0 → br-mynet: DROP (isolation)'),
      },
      () => {
        s.hl = ['nf'];
        hit(1);
        s.pkt = { key: 'iso', at: 'nf', layers: [{ text: '✕ web → db', tone: 'danger' }] };
        hdr('Gói từ mạng khác', [
          ['nguồn', '172.17.0.2 (web, docker0)'],
          ['đích', '172.18.0.3:5432 (db, mynet)'],
          ['kết quả', 'DROP ở DOCKER-ISOLATION'],
        ], [2]);
        s.status = ['khác network → bị chặn', 'danger'];
      },
    );
    r.step(
      {
        title: 'db gọi ra Internet: vẫn là MASQUERADE',
        note: (
          <p>
            Khi db tải extension hay api gọi API ngoài, gói đi qua gateway 172.18.0.1 lên host, rồi luật{' '}
            <code>-s 172.18.0.0/16 ! -o br-mynet -j MASQUERADE</code> đổi nguồn thành IP host, y như mạng mặc định. Mỗi user network có một luật
            MASQUERADE riêng cho dải của nó.
          </p>
        ),
        code: I('-A POSTROUTING -s 172.18.0.0/16'),
        log: log.os('MASQUERADE 172.18.0.3 → 10.0.0.5'),
      },
      () => {
        s.hl = ['c1', 'br', 'nf', 'eth'];
        hit(2);
        s.chain = ['route', 'fwd', 'post'];
        s.pkt = { key: 'dbout', at: 'eth', layers: ['IP', 'TCP :443'], caption: 'nguồn → 10.0.0.5' };
        hdr('db gọi ra ngoài', [
          ['nguồn', '10.0.0.5:47011 (trước: 172.18.0.3)'],
          ['đích', `${GH}:443`],
        ], [0]);
        s.status = ['đi ra: MASQUERADE như mạng mặc định', 'kernel'];
      },
    );
    r.step(
      {
        title: 'Máy khác trong LAN có tới được db không?',
        note: (
          <>
            <p>
              Không. db không publish cổng nào, nên không có luật DNAT nào đưa gói từ <code>{HOST}:5432</code> vào nó, và 172.18.0.0/16 là dải
              riêng chỉ host này biết đường. Đúng điều ta muốn cho database: chỉ app cùng mạng gọi được.
            </p>
            <p className="muted">
              Riêng chính host (Linux) thì gọi thẳng 172.18.0.3:5432 được, vì host có route tới bridge. Docker Desktop trên Mac/Windows chạy trong
              VM nên không làm vậy được: dùng <code>-p 127.0.0.1:5432:5432</code> khi cần debug.
            </p>
          </>
        ),
        log: log.ok('db: không publish → chỉ truy cập được trong mynet'),
      },
      () => {
        s.pkt = null;
        s.chain = [];
        s.ruleHl = [];
        s.hl = ['c1'];
        s.status = ['DB không lộ ra ngoài host', 'ok'];
      },
    );
  }

  /* ================= Kubernetes ================= */
  if (dir === 'k8s') {
    r.step(
      {
        title: 'Kubernetes: cùng viên gạch, luật chơi khác',
        note: (
          <>
            <p>
              Pod trong Kubernetes cũng dùng network namespace và veth. Khác biệt nằm ở <b>mô hình mạng</b> mà K8s bắt buộc:
            </p>
            <ul>
              <li>Mọi pod có IP riêng, và mọi pod gọi được mọi pod khác <b>không qua NAT</b>, kể cả khác node.</li>
              <li>Pod thấy IP của chính nó giống như pod khác thấy.</li>
            </ul>
            <p>K8s không tự làm việc này; nó giao cho một <b>CNI plugin</b> (Calico, Cilium, Flannel, AWS VPC CNI...).</p>
          </>
        ),
        code: K('Node 1: podCIDR'),
        log: log.app('mô hình mạng K8s: IP-per-pod, pod ↔ pod không NAT'),
      },
      () => {
        s.made = ['br'];
        s.hl = ['host', 'ext2'];
        s.status = ['node 1 podCIDR 10.244.1.0/24 · node 2: 10.244.2.0/24', 'net'];
      },
    );
    r.step(
      {
        title: 'Pod mới: runtime tạo netns, gọi CNI ADD',
        note: (
          <>
            <p>
              Khi pod được xếp lên node 1, kubelet bảo container runtime tạo sandbox (một network namespace dùng chung cho mọi container trong pod:
              vì vậy chúng gọi nhau qua <code>localhost</code>). Rồi runtime chạy binary CNI plugin với lệnh <code>ADD</code> và đường dẫn netns.
            </p>
            <p>
              Plugin tạo cặp veth, cấp IP <code>10.244.1.2</code> từ podCIDR của node (IPAM), thêm route. Với plugin dạng bridge (Flannel) đầu
              veth cắm vào <code>cni0</code>; Calico thì không dùng bridge mà định tuyến thẳng tới từng veth.
            </p>
          </>
        ),
        code: K('Kubelet tạo pod', 'CNI: tạo veth'),
        log: log.os('CNI ADD netns=/var/run/netns/cni-7f2 → 10.244.1.2/24'),
      },
      () => {
        s.made.push('c0', 'veth0', 'ip0');
        s.hl = ['c0', 'br'];
        s.status = ['pod frontend = 10.244.1.2', 'app'];
      },
    );
    r.step(
      {
        title: 'Pod gọi pod ở node khác: 10.244.2.7',
        note: (
          <p>
            Pod frontend gọi thẳng IP của pod api ở node 2 (bước sau sẽ thấy cách dùng Service). Gói rời pod với nguồn <code>10.244.1.2</code>,
            đích <code>10.244.2.7:8080</code>, đi qua veth lên node 1.
          </p>
        ),
        log: log.net('10.244.1.2:50110 → 10.244.2.7:8080 SYN'),
      },
      () => {
        s.made.push('c1', 'veth1', 'ip1');
        s.hl = ['c0', 'br'];
        s.pkt = { key: 'pp', at: 'br', layers: ['IP', 'TCP :8080'] };
        hdr('Gói rời pod', [
          ['nguồn', '10.244.1.2:50110'],
          ['đích', '10.244.2.7:8080'],
        ], [1]);
      },
    );
    r.step(
      {
        title: 'Bảng định tuyến của node: 10.244.2.0/24 ở node 2',
        note: (
          <>
            <p>CNI đã cài route trên mọi node: dải pod của node 2 đi qua node 2. Có hai kiểu chính:</p>
            <ul>
              <li>
                <b>Định tuyến thuần</b> (Calico BGP, AWS VPC CNI): gói đi nguyên vẹn, mạng bên dưới phải biết đường tới IP pod. Nhanh, dễ debug
                bằng tcpdump.
              </li>
              <li>
                <b>Overlay</b> (Flannel VXLAN, Calico IPIP): gói pod được bọc trong một gói UDP giữa hai node (bài{' '}
                <a href="#/lesson/encapsulation">Đóng gói</a>). Chạy trên mạng nào cũng được, tốn thêm ~50 byte mỗi gói (MTU nhỏ lại).
              </li>
            </ul>
          </>
        ),
        code: K('10.244.2.0/24 via 10.0.0.6', 'flannel.1'),
        log: log.os('route 10.244.2.0/24 via 10.0.0.6 dev eth0'),
      },
      () => {
        s.hl = ['nf', 'eth'];
        s.chain = ['route'];
        s.rules = K8S_RULES.map((x) => ({ ...x }));
        s.ruleHl = [3];
        s.pkt = { key: 'pp', at: 'eth', layers: ['IP', 'TCP :8080'], caption: 'không NAT' };
        s.status = ['route → node 2, nguồn giữ nguyên 10.244.1.2', 'net'];
      },
    );
    r.step(
      {
        title: 'Node 2 trao gói cho pod api',
        note: (
          <p>
            Node 2 nhận gói, tra route: <code>10.244.2.7</code> nằm sau veth của pod api. Pod api thấy kết nối đến từ <code>10.244.1.2</code>,
            đúng IP thật của frontend. Không NAT nên NetworkPolicy (tường lửa theo nhãn pod) mới làm việc được: nó cần biết chính xác pod nào gọi.
          </p>
        ),
        log: log.ok('api@node2: connection from 10.244.1.2'),
      },
      () => {
        s.hl = ['eth', 'ext2'];
        s.chain = [];
        s.pkt = { key: 'pp', at: 'ext2', layers: ['IP', 'TCP :8080'] };
        hdr('Gói tới pod api (node 2)', [
          ['nguồn', '10.244.1.2:50110 (giữ nguyên)'],
          ['đích', '10.244.2.7:8080'],
        ], [0]);
        s.status = ['pod ↔ pod: không có NAT ở đâu cả', 'ok'];
      },
    );
    r.step(
      {
        title: 'Nhưng pod sống chết liên tục: gọi qua Service',
        note: (
          <>
            <p>
              IP pod đổi mỗi lần pod được tạo lại, nên frontend gọi <code>http://api</code>: CoreDNS trả về ClusterIP <code>10.96.0.20</code>. IP
              này không gắn với card mạng nào. Trên mỗi node, <b>kube-proxy</b> ghi luật iptables (hoặc IPVS, hoặc eBPF với Cilium):
            </p>
            <p>
              Gói tới <code>10.96.0.20:80</code> nhảy vào <code>KUBE-SVC-API</code>, chọn ngẫu nhiên một endpoint, rồi <b>DNAT</b> tới{' '}
              <code>10.244.2.7:8080</code>. Chính là cơ chế DNAT bạn vừa thấy ở Docker, nhưng có cân bằng tải (bài{' '}
              <a href="#/lesson/k8s-deployment">Deployment & Service</a>).
            </p>
          </>
        ),
        code: K('-A KUBE-SERVICES', 'DNAT --to-destination'),
        log: log.os('10.96.0.20:80 → KUBE-SVC-API → DNAT 10.244.2.7:8080'),
      },
      () => {
        s.hl = ['c0', 'nf'];
        s.chain = ['pre'];
        hit(0);
        s.rules[1].hit++;
        s.rules[2].hit++;
        s.ruleHl = [0, 1, 2];
        s.pkt = { key: 'svc', at: 'nf', layers: ['IP', 'TCP :80'], caption: 'DNAT → pod' };
        hdr('Gói gọi Service', [
          ['nguồn', '10.244.1.2:50122'],
          ['đích', '10.244.2.7:8080 (trước: 10.96.0.20:80)'],
        ], [1]);
        s.status = ['ClusterIP = luật DNAT trên mọi node', 'kernel'];
      },
    );
    r.step(
      {
        title: 'Nếu CNI là overlay: gói được bọc VXLAN',
        note: (
          <>
            <p>
              Với Flannel VXLAN, route trỏ tới card <code>flannel.1</code>. Kernel bọc nguyên gói pod (IP 10.244.1.2 → 10.244.2.7) vào một gói
              UDP cổng 8472 giữa hai node (10.0.0.5 → 10.0.0.6). Mạng vật lý chỉ thấy hai node nói chuyện; node 2 bóc vỏ và giao gói gốc cho pod.
            </p>
            <p>
              Vỏ VXLAN tốn khoảng 50 byte, nên MTU của pod phải nhỏ hơn MTU của node (1450 thay vì 1500). Sai MTU là nguyên nhân kinh điển của lỗi
              "request nhỏ chạy, response lớn treo".
            </p>
          </>
        ),
        code: K('CNI kiểu overlay', 'flannel.1'),
        log: log.net('VXLAN: [IP 10.0.0.5→10.0.0.6 | UDP 8472 | IP 10.244.1.2→10.244.2.7]'),
      },
      () => {
        s.hl = ['eth', 'ext2'];
        s.chain = ['route', 'post'];
        s.ruleHl = [];
        s.pkt = { key: 'vx', at: 'eth', layers: [{ text: 'IP node', tone: 'net' }, { text: 'UDP 8472', tone: 'kernel' }, { text: 'IP pod', tone: 'app' }] };
        hdr('Gói VXLAN giữa hai node', [
          ['vỏ ngoài', '10.0.0.5 → 10.0.0.6 UDP 8472'],
          ['gói trong', '10.244.1.2 → 10.244.2.7:8080'],
          ['MTU pod', '1450 (= 1500 − ~50)'],
        ], [0]);
        s.status = ['overlay: bọc gói pod trong UDP giữa các node', 'net'];
      },
    );
    r.step(
      {
        title: 'Pod gọi ra Internet: SNAT thành IP node',
        note: (
          <p>
            IP pod chỉ định tuyến được <i>trong</i> cluster. Khi pod gọi ra ngoài, CNI (hoặc luật MASQUERADE của kube-proxy/CNI) đổi nguồn thành IP
            của node, giống hệt Docker. Ngoại lệ là các CNI cấp IP thật trong VPC (AWS VPC CNI): pod có IP của VPC, nhưng ra Internet vẫn qua NAT
            gateway.
          </p>
        ),
        log: log.os('MASQUERADE 10.244.1.2 → 10.0.0.5 (đích ngoài cluster)'),
      },
      () => {
        s.hl = ['c0', 'nf', 'eth', 'ext1'];
        s.chain = ['route', 'post'];
        s.rules[3] = { chain: 'POSTROUTING', rule: 'đích ngoài cluster → MASQUERADE', hit: 1 };
        s.ruleHl = [3];
        s.pkt = { key: 'pout', at: 'ext1', layers: ['IP', 'TCP :443'] };
        hdr('Pod gọi API ngoài', [
          ['nguồn', '10.0.0.5:33001 (trước: 10.244.1.2)'],
          ['đích', `${GH}:443`],
        ], [0]);
        s.status = ['ra khỏi cluster: SNAT thành IP node', 'kernel'];
      },
    );
    r.step(
      {
        title: 'NetworkPolicy: tường lửa theo nhãn pod',
        note: (
          <>
            <p>
              Mặc định mọi pod gọi được mọi pod. NetworkPolicy cho phép nói "chỉ pod có nhãn <code>app=frontend</code> mới được gọi{' '}
              <code>app=api</code> cổng 8080". CNI (Calico, Cilium) dịch policy thành luật iptables/eBPF trên từng node, dựa vào IP nguồn thật của
              pod. Đây là lý do mô hình "không NAT giữa pod" quan trọng.
            </p>
            <p className="muted">Nếu CNI không hỗ trợ (Flannel thuần), NetworkPolicy được tạo nhưng không có tác dụng gì, và không có lỗi nào báo.</p>
          </>
        ),
        log: log.os('policy: from app=frontend → app=api:8080 ALLOW, còn lại DROP'),
      },
      () => {
        s.pkt = null;
        s.chain = [];
        s.hl = ['ext2'];
        s.status = ['NetworkPolicy cần CNI hỗ trợ', 'dns'];
      },
    );
    r.step(
      {
        title: 'Pod bị xoá: CNI DEL thu hồi IP',
        note: (
          <p>
            Khi pod bị xoá, runtime gọi CNI với lệnh <code>DEL</code>: xoá veth, trả IP về pool của node. Service cũng tự cập nhật: pod không còn
            trong EndpointSlice nên kube-proxy xoá luật KUBE-SEP tương ứng. IP đó có thể được cấp cho pod khác vài giây sau, một lý do nữa để không
            bao giờ lưu IP pod.
          </p>
        ),
        log: log.os('CNI DEL → veth xoá, 10.244.1.3 trả về pool'),
      },
      () => {
        s.made = s.made.filter((x) => x !== 'c1' && x !== 'veth1' && x !== 'ip1');
        s.hl = ['br'];
        s.status = ['IP pod được tái sử dụng', 'muted'];
      },
    );
  }

  r.step(
    {
      title: 'Gói dừng ở đâu? Debug từng lớp bằng tcpdump',
      note: (
        <>
          <p>Khi "không kết nối được", đi theo đúng con đường vừa xem và kiểm tra từng chặng:</p>
          <ol>
            <li>App trong netns có lắng nghe đúng địa chỉ không (<code>nsenter ... ss -ltn</code>, phải là 0.0.0.0 chứ không phải 127.0.0.1)?</li>
            <li>Gói có tới card ngoài không (<code>tcpdump -ni eth0</code>)?</li>
            <li>Luật NAT có khớp không: bộ đếm pkts trong <code>iptables -t nat -L -n -v</code> có tăng?</li>
            <li>Gói có ra bridge và veth không (<code>tcpdump -ni docker0</code>, đích đã đổi chưa)?</li>
            <li>Chiều về có quay lại đúng đường (bảng <code>conntrack -L</code>)?</li>
          </ol>
        </>
      ),
      code: T('sudo iptables -t nat -L -n -v', 'conntrack -L -p tcp'),
      log: log.app('tcpdump: eth0 → (NAT) → docker0 → veth → eth0@container'),
    },
    () => {
      s.pkt = null;
      s.hl = ['eth', 'nf', 'br', 'c0'];
      s.chain = [];
      s.ruleHl = [];
      s.status = ['tcpdump từng card để thấy gói dừng ở đâu', 'app'];
    },
  );

  /* ---------- Tổng kết ---------- */
  const sum: Record<Dir, ReactNode> = {
    inbound: (
      <>
        Gói từ ngoài vào: <b>PREROUTING DNAT</b> đổi đích sang IP container, FORWARD cho qua, bridge + veth đưa vào namespace. Chiều về do
        conntrack dịch ngược. Cổng publish bỏ qua chuỗi INPUT của tường lửa host.
      </>
    ),
    egress: (
      <>
        Gói từ container ra: default gateway là docker0, host route ra eth0, <b>POSTROUTING MASQUERADE</b> đổi nguồn thành IP của host. Chiều
        về do conntrack dịch ngược.
      </>
    ),
    c2c: (
      <>
        Trên cùng một user network: DNS nhúng 127.0.0.11 phân giải tên container, gói đi thẳng qua bridge ở tầng 2, không NAT, không cần -p.
        Khác network thì bị cô lập.
      </>
    ),
    k8s: (
      <>
        Kubernetes: CNI cấp IP cho từng pod và cài route để pod ↔ pod đi thẳng không NAT (định tuyến hoặc overlay). Service là DNAT do
        kube-proxy ghi trên mọi node.
      </>
    ),
  };
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>{sum[dir]}</p>
          <p>
            Bốn viên gạch: <b>netns</b> (ngăn xếp mạng riêng), <b>veth</b> (cáp ảo), <b>bridge</b> (switch ảo), <b>iptables + conntrack</b> (NAT).
            Đổi <b>hướng traffic</b> trong Inputs để xem các con đường còn lại.
          </p>
        </>
      ),
      log: log.ok('netns + veth + bridge + iptables'),
    },
    () => {
      s.pkt = null;
      s.hl = [];
      s.chain = [];
      s.ruleHl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const AT: Record<Where, [number, number]> = {
  c0: [128, 166],
  c1: [128, 306],
  br: [333, 248],
  nf: [528, 244],
  eth: [528, 326],
  ext0: [814, 84],
  ext1: [814, 196],
  ext2: [814, 318],
};
const CHAINS: { k: Chain; t: string }[] = [
  { k: 'pre', t: 'PREROUTING (nat)' },
  { k: 'route', t: 'quyết định route' },
  { k: 'fwd', t: 'FORWARD (filter)' },
  { k: 'post', t: 'POSTROUTING (nat)' },
];

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const raw = String(inputs.dir ?? 'inbound');
  const dir: Dir = (['inbound', 'egress', 'c2c', 'k8s'].includes(raw) ? raw : 'inbound') as Dir;
  const net = netOf(dir);
  const h = (k: string) => s.hl.includes(k);
  const made = (k: string) => s.made.includes(k);
  const p = s.pkt;
  const k8s = dir === 'k8s';
  const cBox = (i: 0 | 1) => {
    const y = i === 0 ? 64 : 204;
    const has = made(`c${i}`) && (i === 0 || dir === 'c2c' || k8s);
    const title = has ? (k8s && i === 1 ? 'pod khác' : `netns: ${net.c[i]}`) : '(chưa có container)';
    return (
      <g key={i}>
        <Box
          x={28}
          y={y}
          w={200}
          h={120}
          title={title}
          sub={has ? (made(`ip${i}`) ? `eth0 ${net.ip[i]}` : 'chỉ có lo') : ''}
          tone="app"
          active={h(`c${i}`)}
          dashed={!has}
          dim={!has}
        >
          {has && (
            <>
              <Label x={12} y={60} size={12} mono tone="muted">
                lo 127.0.0.1
              </Label>
              {made(`ip${i}`) && (
                <Label x={12} y={78} size={12} mono tone="net">
                  {`gw ${net.brIp.split('/')[0]}`}
                </Label>
              )}
            </>
          )}
        </Box>
        {has && made(`veth${i}`) && <Wire from={[228, y + 60]} to={[268, y + 60 + (i === 0 ? 40 : -20)]} tone="hw" active={h(`c${i}`) && h('br')} />}
      </g>
    );
  };

  return (
    <Stage label="Mạng container: netns, veth, bridge, iptables">
      <Box x={12} y={12} w={640} h={344} title={k8s ? `Node 1 · eth0 ${HOST}` : `Host · eth0 ${HOST}`} tone="muted" active={h('host')} />
      <Label x={232} y={33} size={14} tone={s.status[1]}>
        {s.status[0]}
      </Label>

      {cBox(0)}
      {cBox(1)}

      <Box x={268} y={64} w={130} h={260} title={net.br} sub={net.brIp} tone="hw" active={h('br')} dashed={!made('br')}>
        <Label x={12} y={62} size={13}>
          switch ảo (L2)
        </Label>
        {made('veth0') && (
          <Label x={12} y={86} size={12} mono tone="hw">
            {net.veth[0]}
          </Label>
        )}
        {made('veth1') && (dir === 'c2c' || k8s) && (
          <Label x={12} y={106} size={12} mono tone="hw">
            {net.veth[1]}
          </Label>
        )}
      </Box>
      <Wire from={[398, 200]} to={[420, 200]} tone="kernel" active={h('br') && h('nf')} />

      <Box x={420} y={64} w={216} h={204} title="netfilter + routing" sub="ip_forward = 1" tone="kernel" active={h('nf')}>
        {CHAINS.map((c, i) => (
          <Pill key={c.k} x={12} y={52 + i * 26} text={c.t} tone="kernel" solid={s.chain.includes(c.k)} />
        ))}
      </Box>
      <Wire from={[528, 268]} to={[528, 278]} tone="net" active={h('eth')} />
      <Box x={420} y={278} w={216} h={64} title={`eth0 ${HOST}`} tone="net" active={h('eth')} />

      {/* Bên ngoài */}
      <Box x={680} y={12} w={268} h={100} title="Client ngoài Internet" sub={CLI} tone="app" active={h('ext0')} dim={dir !== 'inbound'} />
      <Box x={680} y={124} w={268} h={100} title="api.github.com" sub={GH} tone="net" active={h('ext1')} dim={dir !== 'egress'} />
      <Box x={680} y={236} w={268} h={120} title="Node 2 · 10.0.0.6" sub={k8s ? 'pod api 10.244.2.7' : '(chỉ dùng ở K8s)'} tone="dns" active={h('ext2')} dim={!k8s} />
      {[62, 174, 296].map((y, i) => (
        <Wire key={i} from={[636, 310]} to={[680, y]} tone="net" active={h('eth') && h(`ext${i}`)} dashed={!((dir === 'inbound' && i === 0) || (dir === 'egress' && i === 1) || (k8s && i === 2))} />
      ))}

      {p && <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} caption={p.caption} />}

      <Html x={12} y={366} w={560} h={168}>
        <MiniTable
          title={s.ct || (k8s ? 'Luật kube-proxy (rút gọn)' : 'iptables (rút gọn)')}
          tone="kernel"
          head={['chain', 'luật', 'pkts']}
          rows={s.rules.map((x) => [x.chain, x.rule, x.hit])}
          highlight={s.ruleHl}
          empty="(chưa có luật nào)"
        />
      </Html>
      <Html x={584} y={366} w={364} h={168}>
        <MiniTable title={s.hdr.title} tone="net" head={['trường', 'giá trị']} rows={s.hdr.rows} highlight={s.hdr.hl} empty="(chưa có gói)" />
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Container không có "card mạng" thật</h2>
      <p>
        Container chỉ là tiến trình bị kernel giới hạn tầm nhìn (bài <a href="#/lesson/docker-container">Docker container</a>). Về mạng, Docker
        (và Kubernetes, Podman) ghép bốn tính năng có sẵn của Linux. Hiểu bốn thứ này, bạn debug được gần như mọi sự cố mạng container mà không
        cần tài liệu riêng của từng công cụ.
      </p>
      <table>
        <thead>
          <tr>
            <th>Viên gạch</th>
            <th>Vai trò</th>
            <th>Tương đương ngoài đời</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Network namespace</td>
            <td>Ngăn xếp mạng riêng: card, IP, route, iptables, socket, cổng</td>
            <td>Một máy tính riêng</td>
          </tr>
          <tr>
            <td>veth pair</td>
            <td>Hai card ảo nối với nhau, một đầu trong netns, một đầu trên host</td>
            <td>Sợi cáp mạng</td>
          </tr>
          <tr>
            <td>Bridge (docker0, cni0)</td>
            <td>Chuyển frame giữa các veth theo MAC; có IP làm gateway</td>
            <td>Switch + cổng router</td>
          </tr>
          <tr>
            <td>iptables/nftables + conntrack</td>
            <td>DNAT cho cổng publish, MASQUERADE cho đi ra, lọc giữa các mạng</td>
            <td>Router NAT nhà bạn</td>
          </tr>
        </tbody>
      </table>

      <h2>Các network driver của Docker</h2>
      <ul>
        <li>
          <b>bridge</b> (mặc định): như bài này. Bridge mặc định <code>docker0</code> không có DNS theo tên; bridge do bạn tạo thì có.
        </li>
        <li>
          <b>host</b>: không tạo netns, container dùng thẳng ngăn xếp mạng của host. Không NAT, nhanh nhất, nhưng xung đột cổng và mất cô lập.
        </li>
        <li>
          <b>none</b>: chỉ có <code>lo</code>. Cho job xử lý dữ liệu không cần mạng.
        </li>
        <li>
          <b>overlay</b>: nối container trên nhiều host (Swarm) bằng VXLAN. <b>macvlan/ipvlan</b>: container có IP thẳng trên LAN vật lý.
        </li>
      </ul>

      <h2>Đường đi của gói qua netfilter</h2>
      <pre>
        <code>{`vào card ─► PREROUTING (nat: DNAT) ─► route? ─┬─► INPUT ─► tiến trình trên host
                                             └─► FORWARD ─► POSTROUTING (nat: SNAT/MASQ) ─► ra card
tiến trình trên host ─► OUTPUT (nat: DNAT cho localhost:8080) ─► route ─► POSTROUTING ─► ra card`}</code>
      </pre>
      <p>
        Gói tới container đã DNAT đi nhánh <b>FORWARD</b>, không qua INPUT. Vì vậy ufw/firewalld (lọc ở INPUT) không chặn được cổng Docker
        publish. Luật lọc cho container đặt ở chuỗi <code>DOCKER-USER</code>.
      </p>
      <p className="muted">
        Giản lược: Docker bản mới có thể dùng nftables thay iptables, và tuỳ cấu hình mà docker-proxy xử lý một phần lưu lượng; bridge còn có
        tuỳ chọn <code>bridge-nf-call-iptables</code> quyết định gói đi trong bridge có qua iptables hay không (Kubernetes cần bật).
      </p>

      <h2>Kubernetes: mô hình IP-per-pod</h2>
      <ul>
        <li>Mọi container trong một pod dùng chung một netns (do container "pause" giữ), nên gọi nhau qua localhost và không được trùng cổng.</li>
        <li>Mọi pod nói chuyện với mọi pod không qua NAT; IP pod định tuyến được trong cluster. CNI plugin chịu trách nhiệm hiện thực.</li>
        <li>
          Service: ClusterIP ảo + DNAT do kube-proxy (iptables/IPVS) hoặc eBPF (Cilium) trên mọi node. NodePort thêm DNAT từ cổng của node.
          Pod đi ra Internet thì bị SNAT thành IP node (trừ CNI kiểu VPC cấp IP thật).
        </li>
        <li>NetworkPolicy chỉ có tác dụng khi CNI hỗ trợ (Calico, Cilium có; Flannel thuần thì không).</li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>App trong container lắng nghe 127.0.0.1</b>: <code>-p</code> đã đúng nhưng không gọi được, vì 127.0.0.1 là loopback của{' '}
          <i>netns container</i>. App phải bind <code>0.0.0.0</code>.
        </li>
        <li>
          <b>Gọi "localhost" để tới container khác</b>: localhost là chính container. Dùng tên service trên cùng network.
        </li>
        <li>
          <b>Cổng DB publish ra 0.0.0.0</b> và tin rằng ufw đã chặn. Bind 127.0.0.1 hoặc không publish.
        </li>
        <li>
          <b>Dải 172.17/16 hoặc 172.18/16 trùng với mạng công ty / VPN</b>: host mất đường tới các máy thật. Đổi <code>bip</code> và{' '}
          <code>default-address-pools</code> trong daemon.json.
        </li>
        <li>
          <b>MTU</b> với overlay/VPN: gói lớn bị rơi âm thầm (TLS handshake treo, request nhỏ thì chạy). Giảm MTU của mạng container.
        </li>
        <li>
          <b>Conntrack đầy</b> trên node nhiều kết nối ngắn, và <b>DNS 5 giây</b> trong K8s do race conntrack với UDP: dùng NodeLocal DNSCache.
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          Debug theo lớp: (1) app có bind đúng địa chỉ trong netns? (2) container có route + DNS? (3) gói có tới bridge? (4) NAT/filter có
          khớp, bộ đếm pkts có tăng? (5) chiều về có đi đúng đường (conntrack)? <code>tcpdump</code> trên từng card (veth, docker0, eth0) để thấy
          gói dừng ở đâu.
        </li>
        <li>
          kube-proxy iptables có độ phức tạp O(số service) cho mỗi gói mới; cluster hàng nghìn service nên dùng IPVS hoặc eBPF (Cilium thay
          kube-proxy hoàn toàn).
        </li>
        <li>
          IP nguồn thật khi qua NodePort/LoadBalancer bị mất do SNAT; muốn giữ thì <code>externalTrafficPolicy: Local</code> (đổi lại phân
          tải kém đều hơn) hoặc PROXY protocol.
        </li>
        <li>
          Chọn CNI là quyết định khó đổi: overlay hay định tuyến, có NetworkPolicy không, IP pod có lấy từ VPC (hết IP subnet!) hay không, có
          mã hoá giữa node (WireGuard) không.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Namespace và cgroup làm gì?</b> Namespace giới hạn cái tiến trình <i>nhìn thấy</i> (mạng, PID, mount...), cgroup giới hạn cái nó{' '}
          <i>dùng được</i> (CPU, RAM). Mạng container là network namespace.
        </li>
        <li>
          <b><code>docker run -p 8080:80</code> hoạt động thế nào?</b> DNAT trong PREROUTING (và OUTPUT cho gọi từ host) đổi đích sang
          IP:80 của container; conntrack dịch ngược chiều về.
        </li>
        <li>
          <b>Hai container gọi nhau bằng tên thế nào?</b> Cùng user-defined network, DNS nhúng 127.0.0.11 do dockerd trả lời.
        </li>
        <li>
          <b>Pod ở hai node khác nhau nói chuyện thế nào?</b> CNI cấp IP từ podCIDR của node và cài route (BGP) hoặc overlay (VXLAN); không
          NAT.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`docker network ls && docker network inspect bridge | jq '.[0].IPAM, .[0].Containers'
sudo ip netns list                      # netns do ip tạo; netns của Docker nằm ở /var/run/docker/netns
pid=$(docker inspect -f '{{.State.Pid}}' web); sudo nsenter -t $pid -n ss -ltn
ip -br link | grep veth                 # các đầu veth trên host
sudo iptables -t nat -L DOCKER -n -v --line-numbers
sudo iptables -L DOCKER-USER -n -v
sudo tcpdump -ni docker0 port 80        # thấy gói SAU DNAT (đích 172.17.0.2)
sudo tcpdump -ni eth0 port 8080         # thấy gói TRƯỚC DNAT
kubectl get pods -o wide                # IP pod và node
kubectl exec -it frontend -- ip route
sudo iptables -t nat -L KUBE-SERVICES -n | head`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'container-networking',
  section: 'infra',
  order: 754,
  level: 'Middle',
  title: 'Mạng container trên Linux: veth, bridge & iptables',
  short: 'Mạng container',
  summary: 'Gói tin đi từ container ra ngoài thế nào: network namespace, cặp veth, bridge docker0, NAT bằng iptables.',
  code: [
    { name: 'terminal.sh', lang: 'shell', source: TERM, caption: 'Lệnh chạy và quan sát trên host' },
    { name: 'iptables.txt', lang: 'text', source: IPT, caption: 'Luật Docker ghi vào iptables' },
    { name: 'k8s.txt', lang: 'text', source: K8S, caption: 'Kubernetes: route của CNI và DNAT của kube-proxy' },
  ],
  inputs: [
    {
      key: 'dir',
      label: 'Hướng traffic',
      type: 'select',
      options: [
        { value: 'inbound', label: 'Internet → container (-p 8080:80)' },
        { value: 'egress', label: 'Container → Internet (MASQUERADE)' },
        { value: 'c2c', label: 'Container ↔ container (user network + DNS)' },
        { value: 'k8s', label: 'Kubernetes: pod ↔ pod khác node' },
      ],
    },
  ],
  defaults: { dir: 'inbound' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Container / pod (netns)' },
    { tone: 'hw', label: 'veth + bridge (tầng 2)' },
    { tone: 'kernel', label: 'netfilter: iptables, conntrack' },
    { tone: 'net', label: 'Card mạng host, Internet' },
    { tone: 'dns', label: 'DNS nhúng / node khác' },
    { tone: 'danger', label: 'Bị chặn' },
  ],
};

export default lesson;
