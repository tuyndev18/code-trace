import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Packet, Pill, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Cause = 'dns' | 'localhost' | 'firewall' | 'cert' | 'app503';
type St = 'idle' | 'check' | 'ok' | 'fail' | 'fixed';
type Pos = 'client' | 'fw' | 'server';
const AT: Record<Pos, [number, number]> = {
  client: [390, 252],
  fw: [595, 252],
  server: [820, 252],
};

interface Pkt {
  key: string;
  at: Pos;
  layers: PacketLayer[];
  hidden?: boolean;
}
type TermKind = 'cmd' | 'out' | 'err' | 'ok' | 'dim';
interface S {
  layers: St[];
  active: string[];
  bad: string[];
  pkts: Pkt[];
  host: string;
  term: { k: TermKind; t: string }[];
  dnsSub: string;
  srv: string[];
  verdict: [string, string];
}

const LAYERS = [
  { t: '1. IP & route', c: 'ip addr, ip route' },
  { t: '2. DNS', c: 'dig, getent hosts' },
  { t: '3. Cổng TCP', c: 'nc -vz, ss -ltnp' },
  { t: '4. Firewall', c: 'tcpdump, iptables' },
  { t: '5. TLS', c: 'openssl s_client' },
  { t: '6. HTTP', c: 'curl -v, error.log' },
];

const SH = `# Chạy trên order-api (client), trừ dòng ghi "server"
# 1) IP & route
ip -br addr show eth0
ip route get 10.0.12.40
# 2) DNS: dig hỏi thẳng DNS server; getent đi đúng đường của app (getaddrinfo, /etc/hosts)
dig +short payment.internal
getent hosts payment.internal
# 3) Cổng TCP: refused = có máy, không ai nghe; timeout = gói bị bỏ dọc đường
nc -vz -w 3 10.0.12.40 8443
ss -ltnp 'sport = :8443'                         # server: đang nghe địa chỉ nào?
# 4) Firewall: SYN có tới không, có SYN-ACK hay RST trả về không
sudo tcpdump -ni eth0 'tcp port 8443 and tcp[tcpflags] & (tcp-syn|tcp-rst) != 0'   # server
sudo iptables -L INPUT -n -v --line-numbers      # server
# 5) TLS: chứng chỉ còn hạn? đúng tên (SNI)? đủ chuỗi CA?
openssl s_client -connect 10.0.12.40:8443 -servername payment.internal </dev/null \\
  | openssl x509 -noout -subject -enddate
# 6) HTTP: lỗi do proxy hay do app trả?
curl -sv https://payment.internal:8443/healthz -o /dev/null
sudo tail -n 20 /var/log/nginx/error.log         # server
`;

const ln = (needle: string, n = 1) => {
  const i = SH.split('\n').findIndex((l) => l.includes(needle));
  if (i < 0) throw new Error(`không thấy dòng: ${needle}`);
  return `triage.sh:${i + 1}${n > 1 ? `-${i + n}` : ''}`;
};

const ERR: Record<Cause, string> = {
  dns: 'dial tcp: lookup payment.internal on 10.0.0.2:53: no such host',
  localhost: 'dial tcp 10.0.12.40:8443: connect: connection refused',
  firewall: 'dial tcp 10.0.12.40:8443: i/o timeout',
  cert: 'tls: failed to verify certificate: x509: certificate has expired',
  app503: 'POST https://payment.internal:8443/charge → 503 Service Unavailable',
};

/* ---------------- Mô phỏng ---------------- */

function build(inputs: Record<string, unknown>) {
  const cause = (['dns', 'localhost', 'firewall', 'cert', 'app503'].includes(String(inputs.cause)) ? inputs.cause : 'firewall') as Cause;

  const r = recorder<S>({
    layers: ['idle', 'idle', 'idle', 'idle', 'idle', 'idle'],
    active: [],
    bad: [],
    pkts: [],
    host: 'order-api',
    term: [],
    dnsSub: 'payment.internal → ?',
    srv: [
      cause === 'localhost' ? 'LISTEN 127.0.0.1:8443 nginx' : 'LISTEN 0.0.0.0:8443  nginx',
      'proxy → 127.0.0.1:9000 app',
      cause === 'cert' ? 'cert: hết hạn 01/12/2026' : 'cert: còn hạn tới 03/2027',
      cause === 'firewall' ? 'SG: 8443 chỉ từ sg-checkout' : 'SG: 8443 từ sg-order',
    ],
    verdict: ['Chưa rõ', 'đi từ tầng 1 lên'],
  });
  const s = r.state;
  const T = (host: string, lines: [TermKind, string][]) => {
    s.host = host;
    s.term = lines.map(([k, t]) => ({ k, t }));
  };
  const P = (key: string, at: Pos, layers: PacketLayer[]) => {
    s.pkts = [{ key, at, layers }];
  };
  const hide = () => {
    s.pkts = s.pkts.map((p) => ({ ...p, hidden: true }));
  };
  const lay = (i: number, st: St) => {
    s.layers[i] = st;
  };

  r.step(
    {
      title: 'Báo lỗi: order-api không gọi được payment',
      note: (
        <>
          <p>
            14:20, kênh on-call: "Đặt hàng lỗi 100%". Service <code>order-api</code> (<code>10.0.11.17</code>) gọi{' '}
            <code>https://payment.internal:8443/charge</code>, dịch vụ thanh toán ở <code>10.0.12.40</code>: nginx kết thúc TLS rồi chuyển vào app
            ở cổng 9000. Log của order-api:
          </p>
          <p>
            <code>{ERR[cause]}</code>
          </p>
        </>
      ),
      log: log.warn(ERR[cause]),
    },
    () => {
      s.active = ['client'];
      s.bad = ['client'];
      T('order-api', [
        ['dim', '$ kubectl logs deploy/order-api --since=10m | tail -3'],
        ['err', `14:20:01 ERROR charge failed: ${ERR[cause]}`],
        ['err', `14:20:01 ERROR charge failed: ${ERR[cause]}`],
        ['err', `14:20:02 ERROR charge failed: ${ERR[cause]}`],
      ]);
    },
  );
  r.step(
    {
      title: 'Hỏi ba câu trước khi gõ lệnh',
      note: (
        <>
          <p>
            <b>Từ đâu tới đâu?</b> order-api → payment.internal:8443. <b>Từ bao giờ?</b> 14:05, ngay sau một lần deploy (
            {cause === 'cert' ? 'không, thật ra không ai deploy gì: đây là đầu mối quan trọng' : 'payment hoặc hạ tầng vừa đổi'}).{' '}
            <b>Một hay tất cả?</b> Mọi pod order-api đều lỗi, nên không phải một máy hỏng.
          </p>
          <p className="muted">Ba câu này loại bớt một nửa giả thuyết trước khi bạn chạy lệnh đầu tiên.</p>
        </>
      ),
      log: log.os('phạm vi: 6/6 pod order-api · từ 14:05'),
    },
    () => {
      s.bad = [];
      s.verdict = ['Phạm vi', 'mọi pod, từ 14:05'];
    },
  );
  r.step(
    {
      title: 'Đọc thông báo lỗi để đoán tầng',
      note: (
        <>
          <p>
            Thông báo lỗi đã gợi ý tầng: <code>no such host</code> là DNS, <code>connection refused</code> là có máy nhưng không ai nghe cổng,{' '}
            <code>i/o timeout</code> là gói bị bỏ dọc đường, <code>x509</code> là TLS, mã HTTP 5xx là tầng HTTP.
          </p>
          <p>
            Dù vậy, vẫn kiểm <b>từ dưới lên</b>, mỗi tầng một lệnh ngắn. Thông báo lỗi có thể bị thư viện bọc lại, và một sự cố có thể có hai
            nguyên nhân chồng nhau.
          </p>
        </>
      ),
      log: log.os('đoán tầng từ thông báo lỗi'),
    },
    () => {
      const hl = { dns: 0, localhost: 1, firewall: 2, cert: 3, app503: 4 }[cause];
      const rows: [TermKind, string][] = [
        ['dim', 'Thông báo lỗi                          → tầng nghi vấn'],
        ['out', 'no such host / NXDOMAIN / EAI_AGAIN    → 2. DNS'],
        ['out', 'connection refused (RST ngay)          → 3. cổng: không ai listen'],
        ['out', 'i/o timeout / connect timed out        → 4. firewall, route, máy chết'],
        ['out', 'x509 / handshake failure / wrong name  → 5. TLS'],
        ['out', '502 / 503 / 504 / 4xx                  → 6. HTTP: proxy hay app'],
      ];
      rows[hl + 1][0] = 'err';
      T('ghi chú', rows);
    },
  );

  /* Tầng 1 */
  r.step(
    {
      title: 'Tầng 1: máy có IP và có route tới đích không?',
      note: (
        <p>
          <code>ip -br addr</code>: eth0 UP, có IP. <code>ip route get 10.0.12.40</code> chỉ ra gói sẽ đi qua gateway nào, từ IP nguồn nào. Ở
          đây đều ổn. Tầng này hỏng thì thường là cấu hình mạng của node/pod, hiếm khi là lỗi ứng dụng.
        </p>
      ),
      code: ln('ip -br addr', 2),
      log: log.ok('eth0 UP 10.0.11.17/24 · via 10.0.11.1'),
    },
    () => {
      lay(0, 'ok');
      s.active = ['client'];
      T('order-api', [
        ['cmd', '$ ip -br addr show eth0'],
        ['out', 'eth0             UP             10.0.11.17/24'],
        ['cmd', '$ ip route get 10.0.12.40'],
        ['out', '10.0.12.40 via 10.0.11.1 dev eth0 src 10.0.11.17 uid 1000'],
      ]);
    },
  );

  /* Tầng 2 */
  r.step(
    {
      title: 'Tầng 2: tên có phân giải ra đúng IP không?',
      note:
        cause === 'dns' ? (
          <p>
            <code>dig</code> không trả gì, <code>getent hosts</code> cũng rỗng (exit code 2). Tên <code>payment.internal</code> không tồn tại.
            Đây là chỗ hỏng; không có IP thì app không gửi nổi một gói TCP nào.
          </p>
        ) : (
          <p>
            <code>dig +short</code> và <code>getent hosts</code> đều ra <code>10.0.12.40</code>, khớp IP thật của máy payment. Dùng cả hai vì{' '}
            <code>dig</code> hỏi thẳng DNS server, còn <code>getent</code> đi đúng đường app dùng (có <code>/etc/hosts</code>, search domain).
          </p>
        ),
      code: ln('dig +short', 2),
      log: cause === 'dns' ? log.warn('payment.internal: NXDOMAIN') : log.ok('payment.internal → 10.0.12.40'),
    },
    () => {
      s.active = ['dns'];
      if (cause === 'dns') {
        lay(1, 'fail');
        s.bad = ['dns'];
        s.dnsSub = 'payment.internal → ✕';
        T('order-api', [
          ['cmd', '$ dig +short payment.internal'],
          ['dim', '(không có dòng nào)'],
          ['cmd', '$ getent hosts payment.internal; echo exit=$?'],
          ['err', 'exit=2'],
        ]);
        s.verdict = ['Nghi: tầng 2', 'tên không tồn tại'];
      } else {
        lay(1, 'ok');
        s.dnsSub = 'payment.internal → .12.40';
        T('order-api', [
          ['cmd', '$ dig +short payment.internal'],
          ['out', '10.0.12.40'],
          ['cmd', '$ getent hosts payment.internal'],
          ['out', '10.0.12.40      payment.internal'],
        ]);
      }
    },
  );
  if (cause === 'dns') {
    r.step(
      {
        title: 'Tìm nguyên nhân: bản ghi bị đổi tên',
        note: (
          <p>
            <code>dig payment.internal</code> (không <code>+short</code>) cho thấy <code>status: NXDOMAIN</code> và bản ghi SOA của zone: DNS trả lời
            hẳn hoi rằng tên không có, không phải DNS chết. Lịch sử Terraform: PR lúc 14:05 đổi bản ghi thành <code>payment-v2.internal</code>, còn
            cấu hình của order-api vẫn dùng tên cũ.
          </p>
        ),
        code: ln('dig +short'),
        log: log.os('status: NXDOMAIN · zone internal. SOA'),
      },
      () => {
        T('order-api', [
          ['cmd', '$ dig payment.internal +noall +comments | grep status'],
          ['err', ';; ->>HEADER<<- opcode: QUERY, status: NXDOMAIN, id: 40211'],
          ['cmd', '$ dig +short payment-v2.internal'],
          ['out', '10.0.12.40'],
        ]);
        s.verdict = ['Gốc: DNS', 'tên bị đổi lúc 14:05'];
      },
    );
    r.step(
      {
        title: 'Sửa: giữ tên cũ bằng CNAME',
        note: (
          <p>
            Thêm <code>payment.internal CNAME payment-v2.internal</code> để mọi client cũ chạy lại ngay, rồi mới đổi cấu hình dần. Lưu ý negative
            cache: resolver có thể nhớ NXDOMAIN thêm vài chục giây. Kiểm lại bằng <code>getent hosts</code>.
          </p>
        ),
        code: ln('getent hosts'),
        log: log.ok('payment.internal CNAME payment-v2.internal → 10.0.12.40'),
      },
      () => {
        lay(1, 'fixed');
        s.bad = [];
        s.dnsSub = 'payment.internal → .12.40';
        T('order-api', [
          ['cmd', '$ getent hosts payment.internal'],
          ['ok', '10.0.12.40      payment-v2.internal payment.internal'],
          ['dim', '# kiểm tiếp các tầng trên: có thể còn lỗi thứ hai'],
        ]);
      },
    );
  }

  r.step(
    {
      title: 'ping: tiện, nhưng đừng tin tuyệt đối',
      note: (
        <p>
          <code>ping 10.0.12.40</code> thành công. Nhưng ping dùng ICMP, không phải TCP: nhiều SG/firewall chặn ICMP nên ping thất bại không có
          nghĩa máy chết, và ping thành công cũng không chứng minh cổng 8443 mở.
          {cause === 'firewall' && ' Ở sự cố này, ping chạy tốt mà kết nối vẫn timeout.'}
        </p>
      ),
      log: log.ok('ping 10.0.12.40: 0% loss, 0.6 ms'),
    },
    () => {
      s.active = ['client', 'server'];
      P('ping', 'server', [{ text: 'ICMP echo', tone: 'net' }]);
      T('order-api', [
        ['cmd', '$ ping -c 3 10.0.12.40'],
        ['out', '64 bytes from 10.0.12.40: icmp_seq=1 ttl=64 time=0.61 ms'],
        ['out', '3 packets transmitted, 3 received, 0% packet loss'],
      ]);
    },
  );

  /* Tầng 3 */
  r.step(
    {
      title: 'Tầng 3: cổng 8443 có mở không?',
      note:
        cause === 'localhost' ? (
          <p>
            <code>nc</code> báo <b>Connection refused</b> ngay sau 1 ms. Gói SYN đã tới máy, kernel trả <b>RST</b> vì không có socket nào nghe ở{' '}
            <code>10.0.12.40:8443</code>. Firewall chặn thì không ai trả lời gì cả.
          </p>
        ) : cause === 'firewall' ? (
          <p>
            <code>nc</code> treo đủ 3 giây rồi báo <b>timed out</b>. Không có SYN-ACK, cũng không có RST: gói bị bỏ đâu đó, hoặc máy không tồn tại.
            Máy thì tồn tại (ping được), nên nghi firewall.
          </p>
        ) : (
          <p>
            <code>nc -vz</code> báo <b>succeeded</b>: bắt tay TCP xong, có tiến trình nghe 8443. Tầng 3 và 4 ổn. Nếu vẫn lỗi thì lỗi nằm ở TLS hoặc
            HTTP.
          </p>
        ),
      code: ln('nc -vz'),
      log:
        cause === 'localhost'
          ? log.warn('nc: connect to 10.0.12.40 port 8443 (tcp) failed: Connection refused')
          : cause === 'firewall'
            ? log.warn('nc: connect to 10.0.12.40 port 8443 (tcp) timed out')
            : log.ok('Connection to 10.0.12.40 8443 port [tcp/*] succeeded!'),
    },
    () => {
      s.active = ['client', 'server'];
      if (cause === 'localhost') {
        lay(2, 'fail');
        s.bad = ['server'];
        P('syn', 'client', [{ text: 'RST', tone: 'danger' }]);
        T('order-api', [
          ['cmd', '$ time nc -vz -w 3 10.0.12.40 8443'],
          ['err', 'nc: connect to 10.0.12.40 port 8443 (tcp) failed: Connection refused'],
          ['out', 'real    0m0.004s'],
        ]);
        s.verdict = ['Nghi: tầng 3', 'không ai nghe 8443'];
      } else if (cause === 'firewall') {
        lay(2, 'fail');
        s.bad = ['fw'];
        P('syn', 'fw', [{ text: '✕ bỏ', tone: 'danger' }, 'SYN']);
        T('order-api', [
          ['cmd', '$ time nc -vz -w 3 10.0.12.40 8443'],
          ['err', 'nc: connect to 10.0.12.40 port 8443 (tcp) timed out: Operation now in progress'],
          ['out', 'real    0m3.004s'],
        ]);
        s.verdict = ['Nghi: tầng 4', 'gói bị bỏ, ping vẫn OK'];
      } else {
        lay(2, 'ok');
        P('syn', 'server', ['TCP', { text: 'SYN → SYN-ACK', tone: 'ok' }]);
        T('order-api', [
          ['cmd', '$ nc -vz -w 3 10.0.12.40 8443'],
          ['ok', 'Connection to 10.0.12.40 8443 port [tcp/*] succeeded!'],
        ]);
      }
    },
  );
  if (cause === 'localhost') {
    r.step(
      {
        title: 'Phía server: ss -ltnp',
        note: (
          <p>
            Trên máy payment: nginx đang nghe <code>127.0.0.1:8443</code>, tức chỉ nhận kết nối từ <b>chính máy đó</b>. <code>curl localhost:8443</code>{' '}
            trên server chạy tốt, nên người deploy tưởng mọi thứ ổn.
          </p>
        ),
        code: ln('ss -ltnp'),
        log: log.warn('LISTEN 127.0.0.1:8443 users:(("nginx",pid=812))'),
      },
      () => {
        s.active = ['server'];
        T('payment (server)', [
          ['cmd', "$ ss -ltnp 'sport = :8443'"],
          ['out', 'State   Recv-Q Send-Q Local Address:Port  Peer Address:Port Process'],
          ['err', 'LISTEN  0      511        127.0.0.1:8443       0.0.0.0:*     users:(("nginx",pid=812))'],
        ]);
        s.verdict = ['Gốc: bind localhost', 'nginx nghe 127.0.0.1'];
      },
    );
    r.step(
      {
        title: 'Sửa: nghe 0.0.0.0 (hoặc IP của eth0)',
        note: (
          <p>
            Bản deploy 14:05 đổi <code>listen 8443 ssl</code> thành <code>listen 127.0.0.1:8443 ssl</code> khi copy cấu hình từ máy dev. Lỗi tương
            tự: Node <code>listen(8443, "127.0.0.1")</code>, Spring <code>server.address=localhost</code>, Docker <code>-p 127.0.0.1:8443:8443</code>,
            app trong container nghe 127.0.0.1 nên port publish không vào được. Sửa và <code>nc</code> lại: succeeded.
          </p>
        ),
        code: ln('nc -vz'),
        log: log.ok('LISTEN 0.0.0.0:8443 · nc succeeded'),
      },
      () => {
        lay(2, 'fixed');
        s.bad = [];
        s.srv[0] = 'LISTEN 0.0.0.0:8443  nginx';
        P('syn', 'server', ['TCP', { text: 'SYN → SYN-ACK', tone: 'ok' }]);
        T('order-api', [
          ['cmd', '$ nc -vz -w 3 10.0.12.40 8443'],
          ['ok', 'Connection to 10.0.12.40 8443 port [tcp/*] succeeded!'],
        ]);
      },
    );
  }
  if (cause === 'firewall') {
    r.step(
      {
        title: 'Server có nghe đúng: 0.0.0.0:8443',
        note: (
          <p>
            <code>ss -ltnp</code> trên payment: nginx nghe <code>0.0.0.0:8443</code>. Vậy không phải lỗi bind. Gói SYN bị chặn trước khi tới
            socket.
          </p>
        ),
        code: ln('ss -ltnp'),
        log: log.ok('LISTEN 0.0.0.0:8443 nginx'),
      },
      () => {
        s.active = ['server'];
        T('payment (server)', [
          ['cmd', "$ ss -ltnp 'sport = :8443'"],
          ['ok', 'LISTEN  0  511  0.0.0.0:8443  0.0.0.0:*  users:(("nginx",pid=812))'],
        ]);
      },
    );
  }

  /* Tầng 4 */
  r.step(
    {
      title: 'Tầng 4: tcpdump trên server, gói có tới không?',
      note:
        cause === 'firewall' ? (
          <p>
            Chạy <code>tcpdump</code> trên payment trong lúc client thử lại: <b>không có gói nào</b>. SYN không tới được NIC của server, nên thứ chặn
            nằm bên ngoài máy: Security Group hoặc NACL. Nếu thấy SYN tới mà không có SYN-ACK thì là iptables trên chính máy.
          </p>
        ) : (
          <p>
            <code>tcpdump</code> trên payment thấy đủ SYN từ <code>10.0.11.17</code> và SYN-ACK trả về. Đường đi thông suốt. Đây là bằng chứng mạnh
            nhất ở tầng mạng: thấy gói tận mắt, không phải đoán.
          </p>
        ),
      code: ln('sudo tcpdump'),
      log: cause === 'firewall' ? log.warn('tcpdump: 0 packets captured') : log.ok('tcpdump: SYN, SYN-ACK'),
    },
    () => {
      s.active = ['server', 'fw'];
      if (cause === 'firewall') {
        lay(3, 'fail');
        P('syn', 'fw', [{ text: '✕ bỏ', tone: 'danger' }, 'SYN']);
        T('payment (server)', [
          ['cmd', "$ sudo tcpdump -ni eth0 'tcp port 8443 and tcp[tcpflags] & (tcp-syn|tcp-rst) != 0'"],
          ['dim', 'listening on eth0, link-type EN10MB (Ethernet), snapshot length 262144 bytes'],
          ['dim', '(30 giây, client thử lại 10 lần)'],
          ['err', '^C 0 packets captured'],
        ]);
      } else {
        lay(3, 'ok');
        P('syn', 'server', ['TCP', { text: 'SYN-ACK', tone: 'ok' }]);
        T('payment (server)', [
          ['cmd', "$ sudo tcpdump -ni eth0 'tcp port 8443 and tcp[tcpflags] & (tcp-syn|tcp-rst) != 0'"],
          ['out', '14:31:02.118 IP 10.0.11.17.51544 > 10.0.12.40.8443: Flags [S], seq 1934…'],
          ['out', '14:31:02.118 IP 10.0.12.40.8443 > 10.0.11.17.51544: Flags [S.], seq 7712…'],
        ]);
      }
    },
  );
  if (cause === 'firewall') {
    r.step(
      {
        title: 'Tìm thủ phạm: SG của payment',
        note: (
          <p>
            SG của payment cho 8443 từ <code>sg-checkout</code>, nhóm của service cũ. <code>order-api</code> mới được tách ra lúc 14:05 mang{' '}
            <code>sg-order</code>, không có trong luật. SG không trả RST, nên client thấy timeout. VPC Flow Logs ghi <code>REJECT</code> cho đúng cặp IP
            này.
          </p>
        ),
        code: ln('iptables -L'),
        log: log.os('flowlog: 10.0.11.17 10.0.12.40 51544 8443 6 REJECT'),
      },
      () => {
        s.active = ['fw'];
        s.bad = ['fw'];
        T('order-api', [
          ['cmd', '$ aws ec2 describe-security-groups --group-ids sg-payment --query …IpPermissions'],
          ['err', '8443/tcp  from sg-checkout   (không có sg-order)'],
          ['cmd', '$ sudo iptables -L INPUT -n --line-numbers   # trên server'],
          ['out', 'Chain INPUT (policy ACCEPT)  (trống: không phải iptables)'],
        ]);
        s.verdict = ['Gốc: firewall', 'SG thiếu sg-order'];
      },
    );
    r.step(
      {
        title: 'Sửa: cho sg-order vào 8443',
        note: (
          <p>
            Thêm luật 8443 từ <code>sg-order</code> (qua Terraform, có review). Ngay lập tức: tcpdump thấy SYN và SYN-ACK, <code>nc</code> succeeded.
          </p>
        ),
        code: ln('nc -vz'),
        log: log.ok('sg-payment +8443 từ sg-order · nc succeeded'),
      },
      () => {
        lay(2, 'fixed');
        lay(3, 'fixed');
        s.bad = [];
        s.srv[3] = 'SG: 8443 từ sg-order';
        P('syn', 'server', ['TCP', { text: 'SYN → SYN-ACK', tone: 'ok' }]);
        T('order-api', [
          ['cmd', '$ nc -vz -w 3 10.0.12.40 8443'],
          ['ok', 'Connection to 10.0.12.40 8443 port [tcp/*] succeeded!'],
        ]);
      },
    );
  }

  /* Tầng 5 */
  r.step(
    {
      title: 'Tầng 5: TLS, chứng chỉ có hợp lệ không?',
      note:
        cause === 'cert' ? (
          <p>
            <code>openssl s_client</code> in <code>notAfter=Dec 1 23:59:59 2026 GMT</code> và <code>Verify return code: 10 (certificate has
            expired)</code>. TCP thông, nhưng client từ chối bắt tay TLS. Không ai deploy gì: chứng chỉ chỉ đơn giản là hết hạn.
          </p>
        ) : (
          <p>
            Chứng chỉ đúng tên <code>payment.internal</code>, còn hạn, <code>Verify return code: 0 (ok)</code>. Luôn truyền{' '}
            <code>-servername</code>: thiếu SNI, server có nhiều chứng chỉ có thể đưa nhầm chứng chỉ mặc định.
          </p>
        ),
      code: ln('openssl s_client', 2),
      log: cause === 'cert' ? log.warn('Verify return code: 10 (certificate has expired)') : log.ok('Verify return code: 0 (ok)'),
    },
    () => {
      s.active = ['client', 'server'];
      if (cause === 'cert') {
        lay(4, 'fail');
        s.bad = ['server'];
        P('tls', 'client', [{ text: 'TLS alert', tone: 'danger' }]);
        T('order-api', [
          ['cmd', '$ openssl s_client -connect 10.0.12.40:8443 -servername payment.internal </dev/null'],
          ['out', 'subject=CN = payment.internal'],
          ['err', 'notAfter=Dec  1 23:59:59 2026 GMT'],
          ['err', 'Verify return code: 10 (certificate has expired)'],
        ]);
        s.verdict = ['Gốc: TLS', 'cert hết hạn 01/12'];
      } else {
        lay(4, 'ok');
        P('tls', 'server', ['TCP', { text: 'TLS 1.3 OK', tone: 'ok' }]);
        T('order-api', [
          ['cmd', '$ openssl s_client -connect 10.0.12.40:8443 -servername payment.internal </dev/null'],
          ['out', 'subject=CN = payment.internal'],
          ['out', 'notAfter=Mar 14 23:59:59 2027 GMT'],
          ['ok', 'Verify return code: 0 (ok)'],
        ]);
      }
    },
  );
  if (cause === 'cert') {
    r.step(
      {
        title: 'Vì sao không ai biết trước?',
        note: (
          <p>
            Chứng chỉ nội bộ được tạo tay một năm trước, không qua cert-manager, không có cảnh báo. Ba lỗi TLS hay gặp khác cũng nên nhớ mặt:{' '}
            <code>code 21: unable to verify the first certificate</code> (server thiếu CA trung gian trong chuỗi), sai tên{' '}
            (<code>hostname mismatch</code>, thường do thiếu SNI hoặc gọi bằng IP), và CA nội bộ chưa có trong trust store của container.
          </p>
        ),
        log: log.os('cert tạo tay 01/12/2025, hạn 1 năm, không giám sát'),
      },
      () => {
        s.active = ['server'];
      },
    );
    r.step(
      {
        title: 'Sửa: cấp lại, reload nginx, đặt cảnh báo',
        note: (
          <p>
            Cấp chứng chỉ mới, <code>nginx -t && nginx -s reload</code> (không cần restart, không rớt kết nối). Chuyển sang cert-manager tự gia hạn và
            thêm cảnh báo khi còn dưới 21 ngày (<code>probe_ssl_earliest_cert_expiry</code> của blackbox exporter).
          </p>
        ),
        code: ln('openssl s_client', 2),
        log: log.ok('notAfter=Mar 14 23:59:59 2027 GMT · Verify return code: 0'),
      },
      () => {
        lay(4, 'fixed');
        s.bad = [];
        s.srv[2] = 'cert: còn hạn tới 03/2027';
        P('tls', 'server', ['TCP', { text: 'TLS 1.3 OK', tone: 'ok' }]);
        T('order-api', [
          ['cmd', '$ openssl s_client … | openssl x509 -noout -enddate'],
          ['ok', 'notAfter=Mar 14 23:59:59 2027 GMT'],
          ['ok', 'Verify return code: 0 (ok)'],
        ]);
      },
    );
  }

  /* Tầng 6 */
  r.step(
    {
      title: 'Tầng 6: HTTP, ai trả lời và trả gì?',
      note:
        cause === 'app503' ? (
          <p>
            <code>curl -v</code> đi qua đủ DNS, TCP, TLS rồi nhận <code>HTTP/1.1 503</code>. Mạng hoàn toàn ổn. Câu hỏi còn lại: 503 do <b>nginx</b>{' '}
            sinh ra hay do <b>app</b> trả về? Nhìn header và body.
          </p>
        ) : (
          <p>
            <code>curl -v</code> in từng giai đoạn: resolve, connect, TLS handshake, request, response. Nhận <code>HTTP/1.1 200</code> từ{' '}
            <code>/healthz</code>. Mọi tầng đã xanh.
          </p>
        ),
      code: ln('curl -sv'),
      log: cause === 'app503' ? log.warn('< HTTP/1.1 503 Service Unavailable') : log.ok('< HTTP/1.1 200 OK'),
    },
    () => {
      s.active = ['client', 'server'];
      if (cause === 'app503') {
        lay(5, 'fail');
        s.bad = ['server'];
        P('http', 'client', [{ text: 'HTTP 503', tone: 'danger' }]);
        T('order-api', [
          ['cmd', '$ curl -sv https://payment.internal:8443/healthz -o /dev/null'],
          ['out', '* Connected to payment.internal (10.0.12.40) port 8443'],
          ['out', '* SSL connection using TLSv1.3 / TLS_AES_256_GCM_SHA384'],
          ['err', '< HTTP/1.1 503 Service Unavailable'],
          ['out', '< server: nginx'],
          ['out', '< x-app-version: payment 3.8.1'],
          ['out', '< retry-after: 5'],
        ]);
        s.verdict = ['Nghi: tầng 6', 'mạng sạch, 503'];
      } else {
        lay(5, 'ok');
        P('http', 'server', ['TLS', { text: 'GET /healthz → 200', tone: 'ok' }]);
        T('order-api', [
          ['cmd', '$ curl -sv https://payment.internal:8443/healthz -o /dev/null'],
          ['out', '* Connected to payment.internal (10.0.12.40) port 8443'],
          ['out', '* SSL connection using TLSv1.3 / TLS_AES_256_GCM_SHA384'],
          ['ok', '< HTTP/1.1 200 OK'],
        ]);
      }
    },
  );
  if (cause === 'app503') {
    r.step(
      {
        title: '503 của app, không phải của nginx',
        note: (
          <>
            <p>
              Có header <code>x-app-version</code> do app thêm vào, nên response đi từ app qua nginx. <code>error.log</code> của nginx trống. Nếu
              nginx tự sinh lỗi thì sẽ là: <b>502</b> (upstream từ chối/đóng kết nối, log <code>connect() failed (111: Connection refused)</code>),{' '}
              <b>504</b> (upstream quá chậm, <code>upstream timed out</code>), <b>503</b> (không còn upstream sống hoặc bị limit_req).
            </p>
          </>
        ),
        code: ln('sudo tail -n 20'),
        log: log.os('nginx error.log: (trống) · app: 503 từ /healthz'),
      },
      () => {
        s.active = ['server'];
        T('payment (server)', [
          ['cmd', '$ sudo tail -n 20 /var/log/nginx/error.log'],
          ['dim', '(không có dòng mới từ 14:00)'],
          ['cmd', '$ journalctl -u payment --since 14:00 | tail -2'],
          ['err', 'WARN readiness=false: db pool exhausted (20/20 in use, waited 5000ms)'],
          ['err', 'WARN /charge 503: dependency unavailable'],
        ]);
        s.verdict = ['Gốc: app/DB', 'pool DB cạn, không phải mạng'];
      },
    );
    r.step(
      {
        title: 'Bàn giao: mạng sạch, điều tra app',
        note: (
          <p>
            Kết luận có bằng chứng: sáu tầng mạng đều ổn, payment tự trả 503 vì pool DB cạn sau bản deploy 14:05 (một truy vấn mới giữ kết nối quá
            lâu). Chuyển sự cố sang đội payment kèm output của từng lệnh, thay vì "mạng có vấn đề gì không?". Rollback bản deploy giải quyết ngay.
          </p>
        ),
        log: log.ok('rollback payment 3.8.0 · /charge 200'),
      },
      () => {
        lay(5, 'fixed');
        s.bad = [];
        P('http', 'server', ['TLS', { text: 'POST /charge → 200', tone: 'ok' }]);
        T('order-api', [
          ['cmd', '$ curl -s -o /dev/null -w "%{http_code} %{time_total}s\\n" https://payment.internal:8443/healthz'],
          ['ok', '200 0.031s'],
        ]);
      },
    );
  }

  r.step(
    {
      title: 'Kiểm lại đầu-cuối, từ đúng chỗ app chạy',
      note: (
        <p>
          Chạy lại <code>curl</code> <b>từ trong pod order-api</b> (<code>kubectl exec</code>), không phải từ laptop hay từ server: DNS, route, SG
          của pod mới là thứ app thật sự dùng. Theo dõi tỉ lệ lỗi đặt hàng về 0 trong 10 phút rồi mới đóng sự cố.
        </p>
      ),
      code: ln('curl -sv'),
      log: log.ok('order-api: charge OK · lỗi 0% trong 10 phút'),
    },
    () => {
      hide();
      s.active = ['client', 'server'];
      s.layers = s.layers.map((x) => (x === 'fixed' ? 'fixed' : 'ok'));
      T('order-api', [
        ['cmd', '$ kubectl exec deploy/order-api -- curl -s -o /dev/null -w "%{http_code}\\n" \\'],
        ['cmd', '    https://payment.internal:8443/healthz'],
        ['ok', '200'],
        ['dim', '# dashboard: charge_errors_total về 0 lúc 14:41'],
      ]);
    },
  );
  r.step(
    {
      title: 'Đóng sự cố: ghi lại lệnh và bằng chứng',
      note: (
        <p>
          Postmortem ngắn: triệu chứng, lệnh đã chạy và output, nguyên nhân gốc, cách sửa, và một hành động chống tái diễn (
          {cause === 'dns'
            ? 'đổi tên DNS phải giữ CNAME cũ một thời gian'
            : cause === 'localhost'
              ? 'smoke test sau deploy gọi từ máy khác, không gọi localhost'
              : cause === 'firewall'
                ? 'luật SG cho service mới đi cùng PR tạo service'
                : cause === 'cert'
                  ? 'cert-manager + cảnh báo hạn chứng chỉ'
                  : 'canary và cảnh báo pool DB'}
          ). Lần sau ai gặp lỗi tương tự có sẵn runbook.
        </p>
      ),
      log: log.os('postmortem: INC-2412 đã ghi'),
    },
    () => {
      s.active = [];
      s.verdict = ['Đã xử lý', { dns: 'DNS', localhost: 'bind', firewall: 'SG', cert: 'cert', app503: 'app' }[cause] + ' · có runbook'];
    },
  );
  r.step(
    {
      title: 'Tổng kết: mỗi tầng một lệnh, đọc đúng thông báo',
      note: (
        <>
          <p>
            Đi từ dưới lên: IP/route (<code>ip</code>), DNS (<code>dig</code>, <code>getent</code>), cổng (<code>nc</code>, <code>ss -ltnp</code>),
            firewall (<code>tcpdump</code>), TLS (<code>openssl s_client</code>), HTTP (<code>curl -v</code>, log proxy). Refused nghĩa là tới nơi
            nhưng không ai nghe; timeout nghĩa là gói bị bỏ dọc đường.
          </p>
          <p>Thử đổi Inputs: chọn từng <b>lỗi gốc</b> để thấy tầng nào đỏ, thông báo lỗi khác nhau thế nào và lệnh nào chỉ ra nguyên nhân.</p>
        </>
      ),
      log: log.ok('dưới lên: ip → dig → nc → tcpdump → openssl → curl'),
    },
    () => {
      s.active = [];
      s.term = s.term.slice(0, 4);
    },
  );
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const ST: Record<St, { text: string; tone: Tone }> = {
  idle: { text: '?', tone: 'muted' },
  check: { text: '…', tone: 'kernel' },
  ok: { text: '✓', tone: 'ok' },
  fail: { text: '✕ lỗi', tone: 'danger' },
  fixed: { text: '✓ sửa', tone: 'ok' },
};
const TERM_COLOR: Record<TermKind, string> = {
  cmd: 'var(--c-app)',
  out: 'var(--text)',
  err: 'var(--c-danger)',
  ok: 'var(--c-ok)',
  dim: 'var(--muted)',
};

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const on = (id: string) => s.active.includes(id);
  const bad = (id: string) => s.bad.includes(id);
  const at = (p: Pos) => s.pkts.some((k) => !k.hidden && k.at === p);
  return (
    <Stage label="Chẩn đoán sự cố mạng">
      {LAYERS.map((L, i) => {
        const st = s.layers[i];
        const y = 36 + i * 66;
        return (
          <g key={i}>
            <Box
              x={8}
              y={y}
              w={250}
              h={58}
              title={L.t}
              sub={L.c}
              tone={st === 'fail' ? 'danger' : st === 'ok' || st === 'fixed' ? 'ok' : 'muted'}
              active={st === 'fail'}
            />
            <Pill x={252 - (ST[st].text.length > 1 ? 60 : 34)} y={y + 8} text={ST[st].text} tone={ST[st].tone} solid={st !== 'idle'} />
          </g>
        );
      })}
      <Box x={8} y={436} w={250} h={96} title="Kết luận" tone={s.bad.length ? 'danger' : 'kernel'}>
        <Label x={12} y={54} size={14}>
          {s.verdict[0]}
        </Label>
        <Label x={12} y={78} size={13} tone="muted">
          {s.verdict[1]}
        </Label>
      </Box>

      <Wire from={[500, 91]} to={[540, 91]} tone="kernel" active={at('fw') || at('server')} />
      <Wire from={[650, 91]} to={[690, 91]} tone="kernel" active={at('server')} />
      <Wire from={[390, 146]} to={[390, 166]} tone="dns" active={on('dns')} />

      <Box x={280} y={36} w={220} h={110} title="order-api" sub="10.0.11.17 · client" tone={bad('client') ? 'danger' : 'app'} active={on('client')}>
        <Label x={12} y={66} size={12} mono>
          → payment.internal:8443
        </Label>
        <Label x={12} y={86} size={12} mono tone="muted">
          POST /charge (TLS)
        </Label>
      </Box>
      <Box x={280} y={166} w={220} h={64} title="DNS" sub={s.dnsSub} tone={bad('dns') ? 'danger' : 'dns'} active={on('dns')} />
      <Box x={540} y={50} w={110} h={82} title="Firewall" sub="SG / iptables" tone={bad('fw') ? 'danger' : 'kernel'} active={on('fw')} />
      <Box x={690} y={36} w={262} h={194} title="payment" sub="10.0.12.40 · server" tone={bad('server') ? 'danger' : 'app'} active={on('server')}>
        {s.srv.map((l, i) => (
          <Label key={i} x={12} y={66 + i * 22} size={12} mono>
            {l}
          </Label>
        ))}
      </Box>

      {s.pkts.map((p) => (
        <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} visible={!p.hidden} />
      ))}

      <Html x={280} y={280} w={672} h={252}>
        <div
          style={{
            height: '100%',
            border: '1.5px solid var(--line-2)',
            borderRadius: 10,
            background: 'var(--panel-2)',
            padding: '6px 10px',
            fontFamily: 'var(--mono)',
            fontSize: 11.5,
            lineHeight: 1.45,
          }}
        >
          <div style={{ fontFamily: 'var(--hand)', fontSize: 14, color: 'var(--muted)', marginBottom: 2 }}>Terminal · {s.host}</div>
          {s.term.map((l, i) => (
            <div key={i} style={{ color: TERM_COLOR[l.k], whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {l.t}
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
      <h2>Vì sao cần một quy trình?</h2>
      <p>
        "Service A không gọi được service B" là ticket hay gặp nhất của backend. Đoán mò (restart, tăng timeout, đổ cho mạng) tốn hàng giờ. Đi lần
        lượt từng tầng, mỗi tầng một lệnh vài giây, thường tìm ra nguyên nhân trong 10 phút và có bằng chứng để chuyển đúng đội.
      </p>

      <h2>Cách làm: từ dưới lên</h2>
      <table>
        <thead>
          <tr>
            <th>Tầng</th>
            <th>Lệnh</th>
            <th>Hỏng thì thấy gì</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>1. IP & route</td>
            <td>
              <code>ip -br addr</code>, <code>ip route get IP</code>
            </td>
            <td>
              <code>Network is unreachable</code>, không có IP
            </td>
          </tr>
          <tr>
            <td>2. DNS</td>
            <td>
              <code>dig +short</code>, <code>getent hosts</code>
            </td>
            <td>
              <code>no such host</code>, <code>NXDOMAIN</code>, <code>EAI_AGAIN</code>, IP cũ
            </td>
          </tr>
          <tr>
            <td>3. Cổng TCP</td>
            <td>
              <code>nc -vz -w 3</code>; server: <code>ss -ltnp</code>
            </td>
            <td>
              <code>Connection refused</code> (RST): không ai nghe, hoặc nghe 127.0.0.1
            </td>
          </tr>
          <tr>
            <td>4. Firewall / đường đi</td>
            <td>
              <code>tcpdump</code> ở server, Flow Logs, <code>iptables -L</code>
            </td>
            <td>
              <code>i/o timeout</code>: SYN không có trả lời
            </td>
          </tr>
          <tr>
            <td>5. TLS</td>
            <td>
              <code>openssl s_client -servername</code>
            </td>
            <td>
              <code>x509: certificate has expired</code>, <code>unknown authority</code>, sai tên
            </td>
          </tr>
          <tr>
            <td>6. HTTP</td>
            <td>
              <code>curl -v</code>, error.log của proxy
            </td>
            <td>502 / 503 / 504 / 4xx: xem ai sinh ra</td>
          </tr>
        </tbody>
      </table>

      <h2>Refused, timeout và mã 5xx từ proxy</h2>
      <ul>
        <li>
          <b>Connection refused</b> trả về ngay (vài ms): gói đã tới máy, kernel trả RST vì không có socket nghe ở IP:cổng đó. Kiểm{' '}
          <code>ss -ltnp</code>: hay gặp nhất là app nghe <code>127.0.0.1</code>, hoặc process đã chết.
        </li>
        <li>
          <b>Timeout</b> chờ đủ thời gian: không ai trả lời. SG/NACL bỏ gói, route sai, IP không tồn tại (DNS trả IP cũ). iptables{' '}
          <code>REJECT</code> thì lại cho refused/ICMP unreachable, còn <code>DROP</code> cho timeout.
        </li>
        <li>
          <b>502 Bad Gateway</b>: proxy không nói chuyện được với upstream (refused, đóng kết nối). <b>504</b>: upstream quá chậm.{' '}
          <b>503</b>: proxy không còn upstream sống/bị giới hạn, hoặc chính app trả 503. Nhìn header (<code>server</code>, header riêng của app) và
          error.log của proxy để biết ai sinh ra lỗi.
        </li>
      </ul>

      <h2>Lỗi hay gặp khi chẩn đoán</h2>
      <ul>
        <li>
          <b>Kiểm từ sai chỗ</b>: curl từ laptop hay từ server thì DNS, route, SG khác hẳn pod của app. Chạy lệnh <i>từ nơi app chạy</i> (
          <code>kubectl exec</code>, <code>kubectl debug</code> với image netshoot).
        </li>
        <li>
          <b>Tin ping</b>: ICMP hay bị chặn. Dùng <code>nc -vz</code> tới đúng cổng.
        </li>
        <li>
          <b>Chỉ dùng dig</b>: dig bỏ qua <code>/etc/hosts</code> và search domain; app dùng getaddrinfo, nên kiểm thêm <code>getent hosts</code>.
        </li>
        <li>
          <b>openssl thiếu <code>-servername</code></b>: không gửi SNI, nhận nhầm chứng chỉ mặc định, kết luận sai.
        </li>
        <li>
          <b>Dừng ở nguyên nhân đầu tiên</b>: sửa xong tầng này, kiểm tiếp tầng trên; sự cố thật có thể có hai lỗi chồng nhau.
        </li>
      </ul>

      <h2>Liên hệ thực tế: bộ lệnh mang theo</h2>
      <pre>
        <code>{`ip -br addr; ip route get 10.0.12.40
dig +short payment.internal; getent hosts payment.internal
nc -vz -w 3 10.0.12.40 8443             # client
ss -ltnp 'sport = :8443'                # server: nghe 0.0.0.0 hay 127.0.0.1?
sudo tcpdump -ni any 'tcp port 8443'    # server: SYN có tới? có SYN-ACK hay RST?
openssl s_client -connect 10.0.12.40:8443 -servername payment.internal </dev/null
curl -v --resolve payment.internal:8443:10.0.12.40 https://payment.internal:8443/healthz
curl -s -o /dev/null -w 'dns=%{time_namelookup} tcp=%{time_connect} tls=%{time_appconnect} total=%{time_total}\\n' URL
kubectl debug -it deploy/order-api --image=nicolaka/netshoot   # đủ công cụ trong pod`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/encapsulation">đóng gói theo tầng</a>, <a href="#/lesson/dns">DNS</a>,{' '}
        <a href="#/lesson/tcp-handshake">bắt tay TCP</a>, <a href="#/lesson/socket-port">socket và cổng</a>,{' '}
        <a href="#/lesson/tls-handshake">bắt tay TLS</a>, <a href="#/lesson/http-basics">HTTP</a>, <a href="#/lesson/nginx">nginx</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'network-troubleshooting',
  section: 'net',
  order: 132,
  stage: 3,
  level: 'Junior',
  title: 'Chẩn đoán sự cố mạng',
  short: 'Đi từng tầng: ping, dig, curl, tcpdump',
  summary:
    'API báo không gọi được service khác: chẩn đoán từ dưới lên từng tầng bằng ping, dig, nc, curl -v, openssl s_client và tcpdump, đọc đúng từng thông báo lỗi.',
  code: [{ name: 'triage.sh', lang: 'shell', source: SH, caption: 'Mỗi tầng một lệnh, chạy từ client trừ khi ghi "server"' }],
  inputs: [
    {
      key: 'cause',
      label: 'Lỗi gốc',
      type: 'select',
      options: [
        { value: 'dns', label: 'DNS: tên không tồn tại' },
        { value: 'localhost', label: 'Server chỉ nghe 127.0.0.1' },
        { value: 'firewall', label: 'Firewall bỏ gói (SG)' },
        { value: 'cert', label: 'Chứng chỉ TLS hết hạn' },
        { value: 'app503', label: 'App trả 503' },
      ],
    },
  ],
  defaults: { cause: 'firewall' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'ok', label: 'Tầng đã kiểm: ổn' },
    { tone: 'danger', label: 'Tầng hỏng / gói bị bỏ' },
    { tone: 'kernel', label: 'TCP, firewall' },
    { tone: 'dns', label: 'DNS' },
    { tone: 'app', label: 'Client, server, lệnh' },
  ],
};

export default lesson;
