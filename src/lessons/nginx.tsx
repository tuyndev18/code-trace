import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire, textWidth, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Scenario = 'api' | 'http' | 'static' | 'regex' | 'slow' | 'down';
type Where = 'client' | 'nginx' | 's0' | 's1' | 'disk';

interface S {
  pkt: null | { key: string; at: Where; layers: PacketLayer[]; caption?: string };
  hl: string[];
  worker: number;
  locs: { res: string; tone: Tone }[];
  locHl: number[];
  reqTitle: string;
  req: [string, string][];
  reqHl: number[];
  respTitle: string;
  resp: [string, string][];
  respHl: number[];
  up: { st: string; tone: Tone }[];
  pool: string;
  status: [string, Tone];
  conn: [string, string];
}

const NGINX = `# /etc/nginx/nginx.conf (rút gọn)
worker_processes auto;              # 1 worker cho mỗi CPU core
events {
    worker_connections 4096;        # mỗi worker; Linux dùng epoll
}
http {
    sendfile on;                    # file tĩnh: kernel chép file → socket
    upstream api {
        server 10.0.1.11:3000 max_fails=2 fail_timeout=10s;
        server 10.0.1.12:3000 max_fails=2 fail_timeout=10s;
        keepalive 32;               # giữ kết nối rảnh tới upstream
    }
    server {
        listen 80;
        server_name shop.vn;
        return 301 https://$host$request_uri;
    }
    server {
        listen 443 ssl;
        http2 on;
        server_name shop.vn www.shop.vn;
        ssl_certificate     /etc/ssl/shop.vn.crt;
        ssl_certificate_key /etc/ssl/shop.vn.key;

        location = /health        { return 200 "ok"; }
        location ^~ /static/      { root /var/www; expires 7d; }
        location ~* \\.(png|jpg)$  { root /var/www/img; }
        location /api/ {
            proxy_pass http://api;
            proxy_http_version 1.1;
            proxy_set_header Connection "";
            proxy_set_header Host $host;
            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            proxy_set_header X-Forwarded-Proto $scheme;
            proxy_connect_timeout 3s;
            proxy_read_timeout 30s;
            proxy_buffering on;
            proxy_next_upstream error;  # chỉ thử server khác khi không kết nối được
        }
        location / { root /var/www/spa; try_files $uri /index.html; }
    }
}
`;

const DEBUG = `# Kiểm tra cú pháp, rồi in TOÀN BỘ cấu hình đã gộp include
sudo nginx -t
sudo nginx -T | less
# Nạp lại cấu hình không rớt kết nối (master giữ socket listen)
sudo nginx -s reload            # hoặc: systemctl reload nginx
# Xem master + các worker
ps -o pid,ppid,cmd -C nginx
# Gọi thử, xem server block / cert nào trả lời
curl -v --resolve shop.vn:443:10.0.0.10 https://shop.vn/api/orders
# Lỗi phía upstream nằm ở error log, mã trả về nằm ở access log
tail -f /var/log/nginx/error.log
tail -f /var/log/nginx/access.log
# log_format có thời gian upstream để biết chậm ở đâu:
#   '$status $request_time $upstream_addr $upstream_response_time'
`;

const ln = (src: string, s: string) => src.split('\n').findIndex((l) => l.includes(s)) + 1;
const N = (s: string) => ln(NGINX, s);
const D = (s: string) => ln(DEBUG, s);
const nx = (a: string, b?: string) => `nginx.conf:${N(a)}${b ? `-${N(b)}` : ''}`;
const dbg = (a: string, b?: string) => `debug.sh:${D(a)}${b ? `-${D(b)}` : ''}`;

interface Loc {
  pat: string;
  kind: 'exact' | 'stop' | 'regex' | 'prefix';
  kindText: string;
  key?: string;
  re?: RegExp;
  line: string;
}
const LOCS: Loc[] = [
  { pat: '= /health', kind: 'exact', kindText: 'chính xác', key: '/health', line: 'location = /health' },
  { pat: '^~ /static/', kind: 'stop', kindText: 'tiền tố + ^~', key: '/static/', line: 'location ^~ /static/' },
  { pat: '~* \\.(png|jpg)$', kind: 'regex', kindText: 'regex', re: /\.(png|jpg)$/i, line: 'location ~* ' },
  { pat: '/api/', kind: 'prefix', kindText: 'tiền tố', key: '/api/', line: 'location /api/' },
  { pat: '/', kind: 'prefix', kindText: 'tiền tố', key: '/', line: 'location / {' },
];

const PATH: Record<Scenario, string> = {
  api: '/api/orders',
  http: '/api/orders',
  static: '/static/logo.png',
  regex: '/api/users/7/avatar.png',
  slow: '/api/report',
  down: '/api/orders',
};
const SC_NAME: Record<Scenario, string> = {
  api: 'API qua upstream',
  http: 'gõ http:// (cổng 80)',
  static: 'file tĩnh',
  regex: 'regex "cướp" location',
  slow: 'upstream chậm → 504',
  down: 'upstream sập → 502',
};

const CLIENT_IP = '203.0.113.5';
const UP_IP = ['10.0.1.11:3000', '10.0.1.12:3000'];

/** Thuật toán chọn location của nginx (rút gọn, không xét location lồng nhau và named location). */
function matchLocation(path: string) {
  const exact = LOCS.findIndex((l) => l.kind === 'exact' && l.key === path);
  const prefixes = LOCS.map((l, i) => ({ l, i })).filter((x) => (x.l.kind === 'prefix' || x.l.kind === 'stop') && path.startsWith(x.l.key!));
  let longest = -1;
  for (const p of prefixes) if (longest < 0 || p.l.key!.length > LOCS[longest].key!.length) longest = p.i;
  const stop = longest >= 0 && LOCS[longest].kind === 'stop';
  const regex = stop ? -1 : LOCS.findIndex((l) => l.kind === 'regex' && l.re!.test(path));
  const chosen = exact >= 0 ? exact : stop ? longest : regex >= 0 ? regex : longest;
  return { exact, prefixes: prefixes.map((p) => p.i), longest, stop, regex, chosen };
}

function build(inputs: Record<string, unknown>) {
  const raw = String(inputs.scenario ?? 'api');
  const sc: Scenario = (raw in PATH ? raw : 'api') as Scenario;
  const path = PATH[sc];
  const m = matchLocation(path);
  const chosen = LOCS[m.chosen];

  const r = recorder<S>({
    pkt: null,
    hl: [],
    worker: -1,
    locs: LOCS.map(() => ({ res: '', tone: 'muted' as Tone })),
    locHl: [],
    reqTitle: 'Request (chưa có)',
    req: [],
    reqHl: [],
    respTitle: 'Response (chưa có)',
    resp: [],
    respHl: [],
    up: sc === 'down' ? [{ st: 'sập (deploy lỗi)', tone: 'danger' }, { st: 'sập (deploy lỗi)', tone: 'danger' }] : [{ st: 'sẵn sàng', tone: 'ok' }, { st: 'sẵn sàng', tone: 'ok' }],
    pool: 'keepalive tới upstream: S1×2 rảnh · S2×1 rảnh',
    status: ['đang chờ kết nối', 'muted'],
    conn: ['kết nối: chưa có', ''],
  });
  const s = r.state;
  const L = (layers: (string | { text: string; tone: Tone })[]): PacketLayer[] => layers;

  /* ---------- 1. Kiến trúc master/worker ---------- */
  r.step(
    {
      title: 'nginx đứng giữa Internet và app',
      note: (
        <>
          <p>
            Trình duyệt không nói chuyện trực tiếp với app Node của bạn. DNS của <code>shop.vn</code> trỏ tới máy chạy <b>nginx</b>, một{' '}
            <b>reverse proxy</b>: nó nhận mọi kết nối, giải mã TLS, quyết định request này đi đâu (file tĩnh trên đĩa hay app phía sau), rồi
            trả kết quả về.
          </p>
          <p>
            Khi khởi động, tiến trình <b>master</b> (chạy root) đọc cấu hình, mở socket lắng nghe cổng 80 và 443, rồi fork ra các{' '}
            <b>worker</b> (chạy user thường), mỗi CPU core một worker. Master không xử lý request; nó chỉ quản lý worker, nạp lại cấu hình
            khi <code>nginx -s reload</code>.
          </p>
          <p className="muted">Kịch bản đang xem: {SC_NAME[sc]}. Đổi trong Inputs để xem các nhánh khác.</p>
        </>
      ),
      code: nx('worker_processes', 'worker_connections'),
      log: log.os('nginx: master process + 4 worker processes'),
    },
    () => {
      s.hl = ['nginx'];
      s.status = ['4 worker đang ngủ trong epoll_wait()', 'kernel'];
    },
  );

  /* ---------- 2. Kết nối mới, epoll ---------- */
  const port = sc === 'http' ? 80 : 443;
  r.step(
    {
      title: `Kết nối TCP mới tới cổng ${port}`,
      note: (
        <>
          <p>
            Trình duyệt bắt tay TCP với <code>10.0.0.10:{port}</code>. Kernel hoàn tất bắt tay và đặt kết nối vào hàng đợi accept của socket
            lắng nghe. Socket đó được <b>đăng ký trong epoll</b> của các worker, nên một worker thức dậy, gọi <code>accept()</code> và nhận
            kết nối.
          </p>
          <p>
            Mỗi worker là <b>một thread, một event loop</b>: nó không bao giờ chờ chặn một kết nối nào. Hàng nghìn kết nối cùng lúc chỉ là
            hàng nghìn fd trong epoll; worker xử lý fd nào đang sẵn sàng. Vì vậy 4 worker phục vụ được hàng chục nghìn kết nối (xem bài{' '}
            <a href="#/lesson/event-loop">Event loop</a>).
          </p>
        </>
      ),
      code: nx('worker_connections'),
      log: log.net(`${CLIENT_IP}:51234 → 10.0.0.10:${port} SYN`),
    },
    () => {
      s.hl = ['client', 'nginx'];
      s.worker = 1;
      s.pkt = { key: 'tcp', at: 'nginx', layers: L(['IP', `TCP SYN :${port}`]) };
      s.status = ['w1: epoll báo listen fd sẵn sàng → accept()', 'kernel'];
      s.conn = ['kết nối: TCP mở', `cổng ${port}`];
    },
  );

  /* ---------- 2b. http → 301 ---------- */
  if (sc === 'http') {
    r.step(
      {
        title: 'Cổng 80: server block chỉ làm một việc, redirect',
        note: (
          <>
            <p>
              Người dùng gõ <code>shop.vn</code> nên trình duyệt thử <code>http://</code> trước. nginx tìm các <code>server</code> có{' '}
              <code>listen 80</code>, so header <code>Host: shop.vn</code> với <code>server_name</code>, khớp block đầu. Block này chỉ trả{' '}
              <b>301</b> sang <code>https://shop.vn/api/orders</code>: không bao giờ phục vụ dữ liệu thật qua HTTP thường.
            </p>
            <p className="muted">
              Muốn lần sau trình duyệt tự đi thẳng HTTPS (không qua bước redirect, không bị chặn giữa đường), thêm header{' '}
              <code>Strict-Transport-Security</code> (HSTS) ở server block 443.
            </p>
          </>
        ),
        code: nx('listen 80;', 'return 301'),
        log: log.app('GET http://shop.vn/api/orders → 301 https://shop.vn/api/orders'),
      },
      () => {
        s.hl = ['nginx'];
        s.reqTitle = 'Request: GET /api/orders (HTTP thường)';
        s.req = [
          ['Host', 'shop.vn'],
          ['cổng', '80, chưa mã hoá'],
        ];
        s.reqHl = [0];
        s.respTitle = 'Response: 301 Moved Permanently';
        s.resp = [['Location', 'https://shop.vn/api/orders']];
        s.respHl = [0];
        s.pkt = { key: 'tcp', at: 'client', layers: L([{ text: '301 → https', tone: 'dns' }]) };
        s.status = ['server :80 khớp Host → return 301', 'dns'];
      },
    );
    r.step(
      {
        title: 'Trình duyệt quay lại bằng https:// (cổng 443)',
        note: (
          <p>
            Trình duyệt mở kết nối TCP mới tới cổng 443. Từ đây hành trình giống hệt kịch bản "API qua upstream". Một vòng redirect tốn thêm
            một RTT và một lần bắt tay, nên với tên miền chính, HSTS (kể cả HSTS preload) đáng bật.
          </p>
        ),
        code: nx('listen 443 ssl'),
        log: log.net(`${CLIENT_IP}:51240 → 10.0.0.10:443 SYN`),
      },
      () => {
        s.hl = ['client', 'nginx'];
        s.worker = 3;
        s.req = [];
        s.resp = [];
        s.reqTitle = 'Request (chưa có)';
        s.respTitle = 'Response (chưa có)';
        s.pkt = { key: 'tcp2', at: 'nginx', layers: L(['IP', 'TCP SYN :443']) };
        s.status = ['w3: accept() kết nối mới', 'kernel'];
        s.conn = ['kết nối: TCP mở', 'cổng 443'];
      },
    );
  }

  /* ---------- 3. TLS + SNI ---------- */
  r.step(
    {
      title: 'Bắt tay TLS: SNI chọn chứng chỉ',
      note: (
        <>
          <p>
            Gói đầu tiên của TLS (ClientHello) mang tên miền ở dạng chưa mã hoá: <b>SNI = shop.vn</b>. Một IP có thể phục vụ nhiều tên miền,
            nên nginx dùng SNI để chọn <code>server</code> block và chứng chỉ phù hợp <i>trước khi</i> có HTTP nào.
          </p>
          <p>
            Đây là <b>TLS termination</b>: nginx giữ private key, giải mã, và từ đây thấy HTTP rõ ràng. App phía sau nhận HTTP thường trong
            mạng nội bộ, không phải lo chứng chỉ, gia hạn, cipher. Đổi lại, đoạn nginx → app không mã hoá; nếu mạng nội bộ không tin được thì
            dùng <code>proxy_pass https://</code> hoặc mTLS (bài <a href="#/lesson/tls-handshake">TLS handshake</a>).
          </p>
        </>
      ),
      code: nx('listen 443 ssl', 'ssl_certificate_key'),
      log: [log.net('ClientHello SNI=shop.vn ALPN=h2,http/1.1'), log.ok('TLS 1.3 xong, ALPN chọn h2')],
    },
    () => {
      s.hl = ['client', 'nginx'];
      s.pkt = { key: 'tls', at: 'nginx', layers: L(['TCP', { text: 'TLS ClientHello', tone: 'dns' }]), caption: 'SNI: shop.vn' };
      s.status = ['SNI shop.vn → server block :443, cert shop.vn', 'dns'];
      s.conn = ['kết nối: TLS 1.3 + HTTP/2', 'giải mã tại nginx'];
    },
  );

  /* ---------- 4. HTTP request ---------- */
  r.step(
    {
      title: `Request giải mã: GET ${path}`,
      note: (
        <>
          <p>
            Sau khi giải mã, worker phân tích request: method, đường dẫn, header. Header <code>Host</code> (với HTTP/2 là{' '}
            <code>:authority</code>) được so lại với <code>server_name</code> để chọn server block cho request. Nếu không block nào khớp, nginx
            dùng <b>default server</b> của cặp IP:cổng đó (block đầu tiên, hoặc block có <code>default_server</code>), một nguồn lỗi kinh
            điển khi quên khai báo tên miền.
          </p>
          <p>Giờ đến câu hỏi quan trọng nhất: đường dẫn này thuộc <code>location</code> nào?</p>
        </>
      ),
      code: nx('http2 on', 'server_name shop.vn www'),
      log: log.app(`GET ${path} HTTP/2 Host: shop.vn`),
    },
    () => {
      s.hl = ['nginx'];
      s.pkt = { key: 'req', at: 'nginx', layers: L([{ text: `GET ${path}`, tone: 'app' }]) };
      s.reqTitle = `Request từ trình duyệt: GET ${path}`;
      s.req = [
        ['Host', 'shop.vn'],
        ['User-Agent', 'Chrome/131'],
        ['remote_addr', CLIENT_IP],
      ];
      s.reqHl = [0];
      s.status = ['Host shop.vn khớp server_name', 'app'];
    },
  );

  /* ---------- 5. Location matching ---------- */
  r.step(
    {
      title: 'Chọn location, vòng 1: khớp chính xác (=)',
      note: (
        <>
          <p>
            Thứ tự các <code>location</code> trong file <b>không</b> quyết định ai thắng (trừ regex). nginx xét theo luật cố định. Đầu tiên
            là <code>location =</code>: chỉ khớp khi đường dẫn giống hệt. Khớp là dừng ngay, nhanh nhất, rất hợp cho <code>/health</code> mà
            load balancer gọi vài lần mỗi giây.
          </p>
          <p>
            <code>{path}</code> {m.exact >= 0 ? 'khớp' : 'không giống'} <code>/health</code>
            {m.exact >= 0 ? '.' : ', đi tiếp vòng 2.'}
          </p>
        </>
      ),
      code: nx('location = /health'),
      log: log.os(`location = /health: ${m.exact >= 0 ? 'khớp' : 'không khớp'}`),
    },
    () => {
      s.locs[0] = m.exact >= 0 ? { res: '✓ khớp → dừng', tone: 'ok' } : { res: '✗ không giống hệt', tone: 'muted' };
      s.locHl = [0];
      s.status = ['vòng 1: so khớp chính xác', 'app'];
    },
  );
  r.step(
    {
      title: 'Vòng 2: tìm tiền tố DÀI NHẤT',
      note: (
        <>
          <p>
            nginx thử mọi location tiền tố (kể cả loại <code>^~</code>) và nhớ cái khớp <b>dài nhất</b>, bất kể viết trước hay sau. Với{' '}
            <code>{path}</code>: {m.prefixes.map((i) => LOCS[i].key).join(', ')} đều là tiền tố, dài nhất là{' '}
            <code>{LOCS[m.longest].key}</code>.
          </p>
          <p>
            {m.stop ? (
              <>
                Location dài nhất có dấu <code>^~</code>: nghĩa là "nếu đây là tiền tố dài nhất thì <b>đừng xét regex nữa</b>". nginx chọn
                luôn.
              </>
            ) : (
              <>
                Chưa chọn vội: location này không có <code>^~</code>, nên nginx chỉ <b>ghi nhớ</b> nó rồi đi kiểm tra các regex. Regex khớp
                sẽ thắng tiền tố.
              </>
            )}
          </p>
        </>
      ),
      code: `nginx.conf:${N('location ^~ /static/')},${N('location /api/')},${N('location / {')}`,
      log: log.os(`tiền tố dài nhất: ${LOCS[m.longest].pat}${m.stop ? ' (^~ → dừng)' : ' (ghi nhớ)'}`),
    },
    () => {
      LOCS.forEach((l, i) => {
        if (l.kind !== 'prefix' && l.kind !== 'stop') return;
        if (i === m.longest) s.locs[i] = { res: `✓ dài nhất (${l.key!.length} ký tự)`, tone: 'ok' };
        else if (m.prefixes.includes(i)) s.locs[i] = { res: `✓ khớp, ngắn hơn`, tone: 'muted' };
        else s.locs[i] = { res: '✗ không phải tiền tố', tone: 'muted' };
      });
      s.locHl = m.prefixes;
      s.status = [`ghi nhớ: ${LOCS[m.longest].pat}`, 'app'];
    },
  );
  r.step(
    {
      title: m.stop ? 'Vòng 3: bỏ qua regex nhờ ^~' : 'Vòng 3: thử regex theo thứ tự viết',
      note: m.stop ? (
        <p>
          Vì <code>^~ /static/</code> thắng ở vòng 2, regex <code>\.(png|jpg)$</code> <b>không được xét</b>, dù <code>logo.png</code> khớp nó.
          Đây chính là công dụng của <code>^~</code>: bảo vệ một nhánh đường dẫn khỏi các regex "tham lam" viết ở chỗ khác trong cấu hình.
        </p>
      ) : (
        <>
          <p>
            Regex được thử <b>theo đúng thứ tự xuất hiện</b> trong file, regex đầu tiên khớp thắng. <code>{path}</code>{' '}
            {m.regex >= 0 ? (
              <>
                <b>khớp</b> <code>\.(png|jpg)$</code> (kết thúc bằng .png). Regex thắng, dù <code>/api/</code> là tiền tố dài hơn và cụ thể
                hơn về ý nghĩa!
              </>
            ) : (
              <>không kết thúc bằng .png/.jpg nên không regex nào khớp.</>
            )}
          </p>
          <p className="muted">Regex tốn CPU hơn so tiền tố, và vì thứ tự quan trọng nên cấu hình nhiều regex rất khó đọc.</p>
        </>
      ),
      code: nx('location ~* '),
      log: m.stop ? log.os('regex: bỏ qua (^~)') : log.os(`regex \\.(png|jpg)$: ${m.regex >= 0 ? 'KHỚP' : 'không khớp'}`),
    },
    () => {
      s.locs[2] = m.stop
        ? { res: 'bỏ qua (do ^~)', tone: 'muted' }
        : m.regex >= 0
          ? { res: '✓ khớp → thắng tiền tố', tone: 'danger' }
          : { res: '✗ không khớp', tone: 'muted' };
      s.locHl = [2];
      s.status = [m.regex >= 0 ? 'regex khớp: chọn regex' : 'không regex nào khớp', m.regex >= 0 ? 'danger' : 'app'];
    },
  );
  r.step(
    {
      title: `Kết quả: location ${chosen.pat}`,
      note: (
        <>
          <p>
            Tóm lại luật chọn: <b>(1)</b> <code>=</code> khớp hệt thì dừng; <b>(2)</b> tìm tiền tố dài nhất, nếu nó có <code>^~</code> thì
            dừng; <b>(3)</b> thử regex (<code>~</code>, <code>~*</code>) theo thứ tự, cái đầu tiên khớp thắng; <b>(4)</b> không regex nào khớp
            thì dùng tiền tố dài nhất đã nhớ.
          </p>
          <p>
            Request <code>{path}</code> rơi vào <b>location {chosen.pat}</b>
            {sc === 'regex' ? ', không phải /api/ như người viết cấu hình mong đợi.' : '.'}
          </p>
        </>
      ),
      code: nx(chosen.line),
      log: log.ok(`location chọn: ${chosen.pat}`),
    },
    () => {
      s.locs[m.chosen] = { res: '→ ĐƯỢC CHỌN', tone: sc === 'regex' ? 'danger' : 'ok' };
      s.locHl = [m.chosen];
      s.status = [`xử lý bởi location ${chosen.pat}`, sc === 'regex' ? 'danger' : 'ok'];
    },
  );

  /* ---------- 6a. File tĩnh ---------- */
  if (sc === 'static') {
    r.step(
      {
        title: 'root + URI = đường dẫn file trên đĩa',
        note: (
          <>
            <p>
              Với <code>root /var/www</code>, nginx <b>nối nguyên URI</b> vào sau root: <code>/var/www/static/logo.png</code>. (Nếu dùng{' '}
              <code>alias /var/www/assets/</code> thì phần <code>/static/</code> được <i>thay</i> bằng alias; nhầm root với alias là lỗi 404
              rất phổ biến.)
            </p>
            <p>Không có app nào được gọi. File tĩnh là việc nginx làm nhanh nhất.</p>
          </>
        ),
        code: nx('location ^~ /static/'),
        log: log.os('open("/var/www/static/logo.png") = fd 23'),
      },
      () => {
        s.hl = ['nginx', 'disk'];
        s.pkt = { key: 'req', at: 'disk', layers: L([{ text: 'open logo.png', tone: 'hw' }]) };
        s.status = ['root /var/www + /static/logo.png', 'hw'];
      },
    );
    r.step(
      {
        title: 'sendfile: kernel chép file thẳng vào socket',
        note: (
          <>
            <p>
              Cách ngây thơ: <code>read()</code> file vào buffer của tiến trình rồi <code>write()</code> ra socket, dữ liệu đi qua user space
              hai lần. Với <code>sendfile on</code>, nginx gọi <code>sendfile(socket, file_fd, ...)</code>: kernel chuyển trang trong page cache
              sang socket, worker không chạm vào byte nào (bài <a href="#/lesson/zero-copy">Zero-copy</a>).
            </p>
            <p className="muted">
              Lưu ý: với HTTPS, dữ liệu phải được mã hoá nên sendfile thuần không dùng được, trừ khi kernel hỗ trợ kTLS (nginx ≥ 1.21.4 +{' '}
              <code>ssl_conf_command Options KTLS</code>). Lợi ích lớn nhất của sendfile là cổng HTTP nội bộ hoặc sau CDN.
            </p>
          </>
        ),
        code: nx('sendfile on'),
        log: log.os('sendfile(fd 17, fd 23, 0, 18432) = 18432'),
      },
      () => {
        s.pkt = { key: 'req', at: 'client', layers: L(['TLS', { text: '200 logo.png', tone: 'ok' }]) };
        s.hl = ['client', 'nginx', 'disk'];
        s.respTitle = 'Response: 200 OK (từ đĩa)';
        s.resp = [
          ['Content-Type', 'image/png'],
          ['Content-Length', '18432'],
          ['Cache-Control', 'max-age=604800'],
          ['ETag', '"6752f1-4800"'],
        ];
        s.respHl = [2];
        s.status = ['sendfile: page cache → socket', 'ok'];
      },
    );
    r.step(
      {
        title: 'expires 7d: để trình duyệt và CDN tự giữ',
        note: (
          <p>
            <code>expires 7d</code> sinh header <code>Cache-Control: max-age=604800</code>. Lần sau trình duyệt không hỏi lại trong 7 ngày;
            hết hạn thì hỏi kèm <code>If-None-Match</code> và nhận <code>304</code> rỗng. File có hash trong tên (<code>app.3f9a.js</code>) có
            thể đặt <code>immutable</code> và hạn 1 năm (bài <a href="#/lesson/http-caching">HTTP caching</a>).
          </p>
        ),
        code: nx('location ^~ /static/'),
        log: log.app('200 GET /static/logo.png 18432B 0.001s'),
      },
      () => {
        s.respHl = [2, 3];
        s.pkt = null;
        s.hl = ['client'];
        s.status = ['xong trong ~1 ms, không chạm vào app', 'ok'];
      },
    );
  }

  /* ---------- 6b. Regex cướp location ---------- */
  if (sc === 'regex') {
    r.step(
      {
        title: 'Tìm file /var/www/img/api/users/7/avatar.png',
        note: (
          <p>
            Location regex có <code>root /var/www/img</code>, nên nginx tìm file <code>/var/www/img/api/users/7/avatar.png</code>. Ảnh đại
            diện thật do <b>app</b> sinh ra (đọc từ S3, resize...), không hề nằm trên đĩa của nginx.
          </p>
        ),
        code: nx('location ~* '),
        log: log.warn('open() "/var/www/img/api/users/7/avatar.png" failed (2: No such file)'),
      },
      () => {
        s.hl = ['nginx', 'disk'];
        s.pkt = { key: 'req', at: 'disk', layers: L([{ text: 'open avatar.png', tone: 'danger' }]) };
        s.status = ['file không tồn tại', 'danger'];
      },
    );
    r.step(
      {
        title: '404, và app không hề nhận được request',
        note: (
          <>
            <p>
              Người dùng thấy ảnh vỡ. Dev mở log app: <b>không có request nào</b>, vì request chưa bao giờ tới app. Đây là lý do khi debug
              routing của nginx, câu hỏi đầu tiên luôn là "request rơi vào location nào?".
            </p>
            <p>
              Cách sửa: đổi <code>location /api/</code> thành <code>location ^~ /api/</code> để regex không bao giờ được xét cho nhánh API;
              hoặc giới hạn regex chặt hơn (<code>~* ^/img/.+\.(png|jpg)$</code>); hoặc lồng regex vào trong location tiền tố cần nó.
            </p>
          </>
        ),
        code: nx('location /api/'),
        log: log.warn('404 GET /api/users/7/avatar.png (upstream: -)'),
      },
      () => {
        s.hl = ['client', 'nginx'];
        s.pkt = { key: 'req', at: 'client', layers: L(['TLS', { text: '404 Not Found', tone: 'danger' }]) };
        s.respTitle = 'Response: 404 Not Found';
        s.resp = [
          ['Server', 'nginx'],
          ['upstream', '(không gọi)'],
        ];
        s.respHl = [1];
        s.status = ['sửa: location ^~ /api/', 'danger'];
      },
    );
  }

  /* ---------- 6c. proxy_pass ---------- */
  const proxied = sc === 'api' || sc === 'http' || sc === 'slow' || sc === 'down';
  if (proxied) {
    r.step(
      {
        title: 'Viết lại header trước khi gửi cho app',
        note: (
          <>
            <p>
              nginx sẽ mở request <b>mới</b> tới app. Với app, "client" là nginx (<code>10.0.0.10</code>), nên mọi thông tin về client thật
              phải được chuyển qua header:
            </p>
            <ul>
              <li>
                <code>X-Forwarded-For</code>: nối IP client vào cuối danh sách có sẵn. App đọc IP thật ở đây (rate limit, log, chống gian lận),
                nhưng chỉ tin phần do <b>proxy của bạn</b> thêm vào: client có thể tự gửi XFF giả.
              </li>
              <li>
                <code>X-Forwarded-Proto: https</code>: app biết người dùng đang dùng HTTPS, để sinh link tuyệt đối đúng và đặt cookie{' '}
                <code>Secure</code>. Thiếu header này là nguyên nhân của vòng lặp redirect HTTP ↔ HTTPS kinh điển.
              </li>
              <li>
                <code>Host</code>: mặc định nginx gửi <code>Host: api</code> (tên upstream). Phải đặt lại <code>$host</code>.
              </li>
            </ul>
          </>
        ),
        code: nx('proxy_set_header Host', 'X-Forwarded-Proto'),
        log: log.app(`XFF: ${CLIENT_IP} · XFP: https · Host: shop.vn`),
      },
      () => {
        s.hl = ['nginx'];
        s.pkt = { key: 'req', at: 'nginx', layers: L([{ text: `GET ${path}`, tone: 'app' }]), caption: 'header mới' };
        s.reqTitle = `Request nginx gửi tới upstream: GET ${path}`;
        s.req = [
          ['Host', 'shop.vn'],
          ['X-Forwarded-For', CLIENT_IP],
          ['X-Forwarded-Proto', 'https'],
          ['Connection', '"" (giữ keepalive)'],
        ];
        s.reqHl = [1, 2];
        s.status = ['proxy_set_header: Host, XFF, XFP', 'app'];
      },
    );

    if (sc === 'down') {
      r.step(
        {
          title: 'Round robin chọn S1: connect() bị từ chối',
          note: (
            <>
              <p>
                Bản deploy mới làm app crash ngay khi khởi động, cả hai instance đều không lắng nghe cổng 3000. Pool keepalive cũng đã rỗng vì
                app đóng mọi kết nối khi chết. nginx thử mở kết nối tới <code>{UP_IP[0]}</code> và nhận ngay RST:{' '}
                <code>connect() failed (111: Connection refused)</code>.
              </p>
              <p>
                Vì <code>proxy_next_upstream error</code>, và request chưa được gửi tới ai, nginx thử server tiếp theo trong upstream.
              </p>
            </>
          ),
          code: `nginx.conf:${N('proxy_pass http://api')},${N('proxy_next_upstream')}`,
          log: log.warn(`connect() failed (111: Connection refused) upstream: ${UP_IP[0]}`),
        },
        () => {
          s.hl = ['nginx', 's0'];
          s.pkt = { key: 'up', at: 's0', layers: L([{ text: 'SYN → RST', tone: 'danger' }]) };
          s.pool = 'keepalive: rỗng (app đã đóng hết kết nối)';
          s.status = ['S1: Connection refused → thử server khác', 'danger'];
        },
      );
      r.step(
        {
          title: 'Thử S2: cũng bị từ chối',
          note: (
            <p>
              S2 cũng sập. Hết server để thử. Mỗi lần thất bại được đếm vào <code>max_fails</code>; đủ 2 lần trong <code>fail_timeout=10s</code>{' '}
              thì server bị coi là "không dùng được" trong 10 giây, các request sau thất bại ngay với lỗi <code>no live upstreams</code> thay vì
              phải thử kết nối lại.
            </p>
          ),
          code: nx('server 10.0.1.12'),
          log: log.warn(`connect() failed (111) upstream: ${UP_IP[1]}`),
        },
        () => {
          s.hl = ['nginx', 's1'];
          s.pkt = { key: 'up', at: 's1', layers: L([{ text: 'SYN → RST', tone: 'danger' }]) };
          s.status = ['S2: Connection refused → hết server', 'danger'];
        },
      );
      r.step(
        {
          title: '502 Bad Gateway',
          note: (
            <>
              <p>
                <b>502</b> nghĩa là: "tôi (gateway) đã hỏi upstream nhưng nhận về <i>lỗi</i> hoặc câu trả lời không hợp lệ". Các nguyên nhân hay
                gặp: kết nối bị từ chối (app chết, sai cổng), app đóng kết nối giữa chừng (crash, OOM), header trả về quá to so với{' '}
                <code>proxy_buffer_size</code>, hoặc app đóng kết nối keepalive đúng lúc nginx dùng lại nó.
              </p>
              <p>
                Khi thấy 502, đừng nhìn access log; mở <b>error log</b> của nginx, dòng lỗi ghi rõ upstream nào và lý do.
              </p>
            </>
          ),
          code: dbg('tail -f /var/log/nginx/error.log'),
          log: log.warn('502 GET /api/orders upstream: 10.0.1.11:3000, 10.0.1.12:3000'),
        },
        () => {
          s.hl = ['client', 'nginx'];
          s.up = [
            { st: 'DOWN (max_fails)', tone: 'danger' },
            { st: 'DOWN (max_fails)', tone: 'danger' },
          ];
          s.pkt = { key: 'req', at: 'client', layers: L(['TLS', { text: '502 Bad Gateway', tone: 'danger' }]) };
          s.respTitle = 'Response: 502 Bad Gateway';
          s.resp = [
            ['lý do', 'connect() refused ×2'],
            ['upstream_addr', '10.0.1.11, 10.0.1.12'],
            ['request_time', '0.002s (rất nhanh)'],
          ];
          s.respHl = [0];
          s.status = ['502: upstream trả lỗi / không kết nối được', 'danger'];
        },
      );
    } else {
      r.step(
        {
          title: 'Chọn S1 và dùng lại kết nối keepalive',
          note: (
            <>
              <p>
                Upstream <code>api</code> dùng round robin mặc định, lượt này là <b>S1</b> (bài{' '}
                <a href="#/lesson/load-balancing">Load balancing</a>). Nhờ <code>keepalive 32</code>, mỗi worker giữ tối đa 32 kết nối{' '}
                <i>rảnh</i> tới upstream. Có sẵn một kết nối rảnh tới S1, nên nginx gửi request ngay, không tốn bắt tay TCP.
              </p>
              <p>
                Keepalive tới upstream cần <b>hai</b> dòng đi kèm: <code>proxy_http_version 1.1</code> (mặc định nginx nói HTTP/1.0 với
                upstream và đóng kết nối sau mỗi request) và <code>Connection ""</code> (xoá header <code>close</code>). Thiếu chúng, server tải
                cao sẽ đầy <code>TIME_WAIT</code> và có thể cạn cổng tạm.
              </p>
            </>
          ),
          code: `nginx.conf:${N('keepalive 32')},${N('proxy_pass http://api')}-${N('proxy_set_header Connection')}`,
          log: log.net(`dùng lại kết nối rảnh → ${UP_IP[0]}`),
        },
        () => {
          s.hl = ['nginx', 's0'];
          s.pkt = { key: 'up', at: 's0', layers: L([{ text: `GET ${path}`, tone: 'app' }]) };
          s.pool = 'keepalive: S1×1 rảnh (1 đang dùng) · S2×1 rảnh';
          s.status = ['upstream api → S1 (round robin)', 'net'];
        },
      );
      if (sc === 'slow') {
        r.step(
          {
            title: 'S1 nhận request nhưng mãi không trả lời',
            note: (
              <>
                <p>
                  Báo cáo năm cần một truy vấn quét cả bảng đơn hàng. S1 đang chạy truy vấn. nginx đã gửi xong request và chờ{' '}
                  <b>header phản hồi</b>. Đồng hồ <code>proxy_read_timeout 30s</code> bắt đầu chạy; nó đo khoảng lặng giữa hai lần đọc, không phải
                  tổng thời gian.
                </p>
                <p>
                  Trong lúc chờ, worker <b>không bị chặn</b>: fd này nằm trong epoll, worker vẫn phục vụ hàng nghìn request khác.
                </p>
              </>
            ),
            code: nx('proxy_read_timeout'),
            log: log.os('đang chờ header phản hồi từ 10.0.1.11:3000...'),
          },
          () => {
            s.pkt = { key: 'up', at: 's0', layers: L([{ text: 'đang chạy SQL', tone: 'kernel' }]) };
            s.up[0] = { st: 'bận: SELECT ... 45s', tone: 'kernel' };
            s.status = ['chờ phản hồi: 0s → 30s', 'kernel'];
            s.conn = ['kết nối: TLS + HTTP/2', 'client vẫn chờ...'];
          },
        );
        r.step(
          {
            title: 'Hết 30 giây: 504 Gateway Timeout',
            note: (
              <>
                <p>
                  30 giây không nhận được byte nào, nginx bỏ cuộc: <code>upstream timed out (110) while reading response header</code> và trả{' '}
                  <b>504</b> cho client. Quy tắc dễ nhớ: <b>502 = upstream trả lời sai/lỗi</b>, <b>504 = upstream không trả lời kịp</b>{' '}
                  (connect timeout hoặc read timeout).
                </p>
                <p>
                  nginx không thử S2 vì <code>proxy_next_upstream</code> chỉ có <code>error</code>. Nếu thêm <code>timeout</code>, một request
                  GET chậm sẽ bị chạy <i>lại</i> trên S2, nhân đôi tải đúng lúc hệ thống đang chậm. (nginx không tự retry POST sau khi đã gửi
                  request, trừ khi thêm <code>non_idempotent</code>.)
                </p>
              </>
            ),
            code: nx('proxy_read_timeout') + `,${N('proxy_next_upstream')}`,
            log: log.warn('upstream timed out (110) while reading response header'),
          },
          () => {
            s.hl = ['client', 'nginx'];
            s.pkt = { key: 'req', at: 'client', layers: L(['TLS', { text: '504 Gateway Timeout', tone: 'danger' }]) };
            s.respTitle = 'Response: 504 Gateway Timeout';
            s.resp = [
              ['lý do', 'proxy_read_timeout 30s'],
              ['request_time', '30.001s'],
              ['upstream_response_time', '30.000s'],
            ];
            s.respHl = [0];
            s.status = ['504: upstream không trả lời trong 30s', 'danger'];
          },
        );
        r.step(
          {
            title: 'App vẫn đang chạy truy vấn, không ai chờ kết quả',
            note: (
              <>
                <p>
                  nginx đóng kết nối tới S1, nhưng truy vấn SQL trên S1 <b>vẫn chạy tiếp</b> tới giây 45: công sức bỏ phí, và nếu người dùng bấm
                  F5 thì lại thêm một truy vấn nặng nữa. Timeout ở proxy không tự huỷ việc ở app.
                </p>
                <p>
                  Cách đúng: app tự đặt deadline <i>ngắn hơn</i> timeout của proxy (statement_timeout ở DB, huỷ khi client đóng kết nối), và việc
                  dài như báo cáo nên chuyển sang job nền: trả <code>202 Accepted</code> + link kiểm tra trạng thái (bài{' '}
                  <a href="#/lesson/message-queue">Message queue</a>).
                </p>
              </>
            ),
            code: nx('proxy_read_timeout'),
            log: log.warn('S1: query xong sau 45s, ghi vào socket đã đóng (EPIPE)'),
          },
          () => {
            s.hl = ['s0'];
            s.pkt = { key: 'up', at: 's0', layers: L([{ text: 'EPIPE', tone: 'danger' }]) };
            s.up[0] = { st: 'xong, nhưng không ai nhận', tone: 'danger' };
            s.pool = 'keepalive: S1×1 rảnh · S2×1 rảnh (kết nối timeout bị đóng)';
            s.status = ['timeout proxy ≠ huỷ việc ở app', 'danger'];
          },
        );
      } else {
        r.step(
          {
            title: 'S1 trả 200, nginx đọc nhanh vào buffer',
            note: (
              <>
                <p>
                  S1 trả về JSON 48 KB sau 35 ms. Với <code>proxy_buffering on</code> (mặc định), nginx đọc <b>hết</b> phản hồi từ S1 vào buffer
                  bộ nhớ (lớn quá thì tràn ra file tạm), trả kết nối về pool, và S1 rảnh tay ngay để phục vụ request khác.
                </p>
                <p>
                  Sau đó nginx mới từ từ đẩy dữ liệu cho client. Nếu client là điện thoại 3G mất 2 giây để tải xong, người chờ 2 giây đó là{' '}
                  <b>nginx</b> (rẻ: vài KB bộ nhớ, một fd trong epoll), không phải app Node (đắt: một slot xử lý, kết nối DB...). Đây là lý do
                  lớn nhất để luôn đặt reverse proxy trước app.
                </p>
              </>
            ),
            code: nx('proxy_buffering'),
            log: log.ok(`${UP_IP[0]} 200 48KB in 0.035s → buffer`),
          },
          () => {
            s.hl = ['nginx', 's0'];
            s.pkt = { key: 'up', at: 'nginx', layers: L([{ text: '200 JSON 48KB', tone: 'ok' }]), caption: 'đọc vào buffer' };
            s.pool = 'keepalive: S1×2 rảnh · S2×1 rảnh (kết nối đã trả về)';
            s.status = ['S1 đã rảnh; nginx giữ phản hồi trong buffer', 'ok'];
          },
        );
        r.step(
          {
            title: 'Gửi phản hồi cho trình duyệt',
            note: (
              <>
                <p>
                  nginx mã hoá phản hồi bằng TLS và gửi qua kết nối HTTP/2 với trình duyệt. Hai kết nối hoàn toàn tách biệt: trình duyệt ↔ nginx
                  (HTTP/2, TLS) và nginx ↔ S1 (HTTP/1.1, không mã hoá, keepalive).
                </p>
                <p className="muted">
                  Khi nào tắt buffering? Với Server-Sent Events hoặc streaming (LLM trả từng token), cần từng mẩu đi ngay: đặt{' '}
                  <code>proxy_buffering off</code> cho location đó, hoặc app gửi header <code>X-Accel-Buffering: no</code>.
                </p>
              </>
            ),
            log: log.app(`200 GET ${path} 48KB rt=0.041 urt=0.035`),
          },
          () => {
            s.hl = ['client', 'nginx'];
            s.pkt = { key: 'req', at: 'client', layers: L(['TLS', { text: '200 OK JSON', tone: 'ok' }]) };
            s.respTitle = 'Response: 200 OK';
            s.resp = [
              ['Content-Type', 'application/json'],
              ['request_time', '0.041s (cả TLS + gửi)'],
              ['upstream_response_time', '0.035s (thời gian của app)'],
              ['upstream_addr', UP_IP[0]],
            ];
            s.respHl = [1, 2];
            s.status = ['xong: 41 ms tổng, 35 ms ở app', 'ok'];
          },
        );
        r.step(
          {
            title: 'Đọc access log: chậm ở nginx hay ở app?',
            note: (
              <>
                <p>
                  Log format nên có cả <code>$request_time</code> (từ byte đầu nhận từ client tới byte cuối gửi đi) và{' '}
                  <code>$upstream_response_time</code> (thời gian chờ app). Nếu cả hai đều lớn: app chậm. Nếu request_time lớn mà
                  upstream_response_time nhỏ: client mạng chậm, hoặc upload body lớn.
                </p>
                <p>
                  Request tiếp theo trên cùng kết nối HTTP/2 không cần bắt tay lại; nginx cũng có sẵn kết nối rảnh tới cả S1 và S2. Hai tầng
                  keepalive này giúp p99 ổn định khi tải cao.
                </p>
              </>
            ),
            code: dbg('log_format có thời gian', "'$status"),
            log: log.app('access: 200 0.041 10.0.1.11:3000 0.035'),
          },
          () => {
            s.pkt = null;
            s.hl = ['nginx'];
            s.status = ['request_time 0.041 · upstream 0.035', 'ok'];
          },
        );
      }
    }
  }

  /* ---------- Tổng kết ---------- */
  const endNote: Record<Scenario, ReactNode> = {
    api: 'Request API đi trọn hành trình: TLS ở nginx, location /api/, header X-Forwarded, keepalive tới upstream, buffering bảo vệ app khỏi client chậm.',
    http: 'HTTP thường chỉ để redirect sang HTTPS; mọi thứ thật diễn ra ở server block 443.',
    static: 'File tĩnh không tới app: ^~ chặn regex, root nối URI, sendfile và Cache-Control làm phần còn lại.',
    regex: 'Một regex viết cho ảnh tĩnh đã "cướp" request API. Thứ tự chọn location là kiến thức bắt buộc khi debug nginx.',
    slow: 'App chậm hơn proxy_read_timeout → 504. Timeout ở proxy không dừng việc ở app; đặt deadline ở app ngắn hơn proxy.',
    down: 'Không kết nối được tới upstream nào → 502, error log nói rõ lý do. max_fails tạm loại server lỗi.',
  };
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>{endNote[sc]}</p>
          <p>
            Hãy đổi <b>kịch bản</b> trong Inputs: so sánh đường đi của file tĩnh, regex bắt nhầm, và hai lỗi kinh điển 502 / 504. Tab Giải thích
            có bảng tra mã lỗi và các lệnh <code>nginx -T</code>, <code>curl -v</code> để tự kiểm tra.
          </p>
        </>
      ),
      log: log.ok(`kịch bản "${SC_NAME[sc]}" xong`),
    },
    () => {
      s.pkt = null;
      s.hl = [];
      s.locHl = [m.chosen];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const AT: Record<Where, [number, number]> = {
  client: [107, 176],
  nginx: [445, 284],
  s0: [830, 107],
  s1: [830, 211],
  disk: [830, 324],
};

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const h = (k: string) => s.hl.includes(k);
  const p = s.pkt;
  const workers = ['master', 'w1', 'w2', 'w3', 'w4'];
  let wx = 234;
  return (
    <Stage label="nginx reverse proxy">
      {/* Client */}
      <Box x={12} y={60} w={190} h={84} title="Trình duyệt" sub={CLIENT_IP} tone="app" active={h('client')} />
      <Label x={16} y={232} size={14}>
        {s.conn[0]}
      </Label>
      <Label x={16} y={254} size={14} tone="dns">
        {s.conn[1]}
      </Label>
      <Wire from={[202, 102]} to={[222, 102]} tone="app" active={h('client') && h('nginx')} arrow="end" />

      {/* nginx */}
      <Box x={222} y={12} w={446} h={348} title="nginx" sub="shop.vn · 10.0.0.10" tone="net" active={h('nginx')} />
      {workers.map((w, i) => {
        const x = wx;
        wx += textWidth(w) + 14 + 6;
        const on = i === 0 ? false : s.worker === i;
        return <Pill key={w} x={x + 150} y={22} text={w} tone={i === 0 ? 'muted' : 'kernel'} solid={on} />;
      })}
      <Html x={234} y={54} w={422} h={190}>
        <MiniTable
          title="location (luật chọn: = → tiền tố dài nhất → regex)"
          tone="net"
          head={['location', 'loại', 'kết quả']}
          rows={LOCS.map((l, i) => [
            l.pat,
            <span key="k" style={{ fontFamily: 'var(--hand)', fontSize: 13 }}>
              {l.kindText}
            </span>,
            <b key="r" style={{ color: `var(--c-${s.locs[i].tone})`, fontFamily: 'var(--hand)', fontWeight: 500, fontSize: 13 }}>
              {s.locs[i].res}
            </b>,
          ])}
          highlight={s.locHl}
        />
      </Html>
      <Label x={236} y={330} size={14} tone={s.status[1]}>
        {s.status[0]}
      </Label>
      <Label x={236} y={350} size={13} tone="muted">
        {s.pool}
      </Label>

      {/* Upstream + disk */}
      {[0, 1].map((i) => {
        const y = i === 0 ? 30 : 134;
        return (
          <g key={i}>
            <Wire from={[668, y + 42]} to={[712, y + 42]} tone="kernel" active={h(`s${i}`)} dashed={s.up[i].tone === 'danger'} />
            <Box x={712} y={y} w={236} h={92} title={`S${i + 1} · app Node`} sub={UP_IP[i]} tone="kernel" active={h(`s${i}`)} dim={s.up[i].tone === 'danger' && !h(`s${i}`)} />
            <Label x={724} y={y + 58} size={13} tone={s.up[i].tone}>
              {s.up[i].st}
            </Label>
          </g>
        );
      })}
      <Wire from={[668, 290]} to={[712, 290]} tone="hw" active={h('disk')} />
      <Box x={712} y={250} w={236} h={92} title="Đĩa /var/www" sub="page cache + sendfile" tone="hw" active={h('disk')} />

      {p && <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} caption={p.caption} />}

      <Html x={12} y={372} w={470} h={164}>
        <MiniTable title={s.reqTitle} tone="app" head={['header', 'giá trị']} rows={s.req} highlight={s.reqHl} empty="(chưa có request)" />
      </Html>
      <Html x={494} y={372} w={454} h={164}>
        <MiniTable title={s.respTitle} tone="ok" head={['trường', 'giá trị']} rows={s.resp} highlight={s.respHl} empty="(chưa có phản hồi)" />
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao đặt nginx trước app?</h2>
      <p>
        Bạn hoàn toàn có thể cho app Node/Go/Java lắng nghe thẳng cổng 443. Nhưng gần như mọi hệ thống production đều đặt một{' '}
        <b>reverse proxy</b> (nginx, HAProxy, Envoy, Traefik, Caddy, hoặc load balancer của cloud) phía trước, vì nó gom lại những việc mà app
        nào cũng cần nhưng không nên tự làm:
      </p>
      <ul>
        <li>
          <b>TLS termination</b>: một chỗ giữ chứng chỉ, gia hạn, chọn cipher, bật HTTP/2, HTTP/3.
        </li>
        <li>
          <b>Routing</b>: <code>/api/</code> về app, <code>/static/</code> lấy từ đĩa, <code>admin.shop.vn</code> về service khác.
        </li>
        <li>
          <b>Load balancing + health</b>: chia request cho nhiều instance, tạm loại instance lỗi.
        </li>
        <li>
          <b>Che chắn app</b>: buffering hấp thụ client chậm, giới hạn kích thước body, rate limit, chặn header bất thường, slowloris.
        </li>
        <li>
          <b>Phục vụ file tĩnh</b> rất nhanh bằng sendfile, không tốn một slot nào của app.
        </li>
      </ul>

      <h2>Kiến trúc: master, worker, epoll</h2>
      <p>
        Master đọc cấu hình, bind cổng (cần root cho cổng &lt; 1024), rồi fork N worker. Mỗi worker là một tiến trình đơn luồng chạy{' '}
        <b>event loop</b> trên epoll: mọi socket (client và upstream) là fd non-blocking, worker chỉ xử lý fd nào đang có sự kiện. Không có
        thread-per-connection, nên 10.000 kết nối rảnh chỉ tốn vài chục MB. Giới hạn số kết nối ≈{' '}
        <code>worker_processes × worker_connections</code> (một request proxy dùng 2 kết nối: client + upstream), và còn bị chặn bởi{' '}
        <code>worker_rlimit_nofile</code>/<code>ulimit -n</code>.
      </p>
      <p>
        <code>nginx -s reload</code>: master đọc cấu hình mới, kiểm tra hợp lệ, khởi động worker mới, rồi bảo worker cũ ngừng nhận kết nối và
        thoát khi xong việc. Không rớt request. Nếu cấu hình mới lỗi, master giữ nguyên worker cũ. (Kết nối sống lâu như WebSocket sẽ giữ worker
        cũ tồn tại; <code>worker_shutdown_timeout</code> giới hạn việc này.)
      </p>

      <h2>Request đi qua nginx theo thứ tự nào?</h2>
      <ol>
        <li>
          <b>listen</b>: kết nối tới IP:cổng nào thì chỉ các server block <code>listen</code> cổng đó được xét.
        </li>
        <li>
          <b>SNI</b> (với TLS) chọn chứng chỉ; <b>Host</b> chọn server block theo <code>server_name</code>: tên chính xác → wildcard đầu (
          <code>*.shop.vn</code>) → wildcard cuối → regex → <b>default_server</b>. Không khớp gì sẽ rơi vào default server, thường là block
          đầu tiên trong file: hãy khai báo một default server trả 444 hoặc 404 để không vô tình phục vụ site sai.
        </li>
        <li>
          <b>location</b> theo luật 4 bước ở bảng dưới.
        </li>
        <li>
          Các phase bên trong (rewrite, access, try_files, content): <code>proxy_pass</code>, <code>root</code>/<code>alias</code>,{' '}
          <code>return</code>.
        </li>
        <li>
          <b>Log</b> vào access log khi request kết thúc.
        </li>
      </ol>

      <h2>Luật chọn location</h2>
      <table>
        <thead>
          <tr>
            <th>Cú pháp</th>
            <th>Loại</th>
            <th>Luật</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>location = /health</code>
            </td>
            <td>khớp chính xác</td>
            <td>Xét đầu tiên; khớp là dừng.</td>
          </tr>
          <tr>
            <td>
              <code>location ^~ /static/</code>
            </td>
            <td>tiền tố ưu tiên</td>
            <td>Nếu là tiền tố dài nhất thì dừng, không xét regex.</td>
          </tr>
          <tr>
            <td>
              <code>location ~ \.php$</code> / <code>~*</code>
            </td>
            <td>regex (phân biệt / không phân biệt hoa)</td>
            <td>Thử theo thứ tự viết trong file; cái đầu tiên khớp thắng tiền tố thường.</td>
          </tr>
          <tr>
            <td>
              <code>location /api/</code>
            </td>
            <td>tiền tố thường</td>
            <td>Tiền tố dài nhất được nhớ; chỉ dùng nếu không regex nào khớp.</td>
          </tr>
        </tbody>
      </table>
      <p className="muted">
        Giản lược trong mô phỏng: bỏ qua location lồng nhau, named location (<code>@fallback</code>) và việc nginx "redirect nội bộ" (
        <code>try_files</code>, <code>error_page</code>) làm chạy lại vòng chọn location.
      </p>

      <h2>proxy_pass: những chi tiết hay cắn người</h2>
      <ul>
        <li>
          <b>Dấu / cuối URL</b>: <code>proxy_pass http://api;</code> giữ nguyên URI (<code>/api/orders</code>).{' '}
          <code>proxy_pass http://api/;</code> <i>thay</i> phần khớp location bằng <code>/</code> (<code>/orders</code>). Một dấu gạch chéo đổi
          cả routing.
        </li>
        <li>
          <b>Keepalive tới upstream</b> cần đủ bộ: <code>keepalive N</code> trong upstream + <code>proxy_http_version 1.1</code> +{' '}
          <code>proxy_set_header Connection ""</code>. Và idle timeout của app (Node <code>server.keepAliveTimeout</code>, mặc định 5s) phải{' '}
          <b>dài hơn</b> <code>keepalive_timeout</code> của nginx tới upstream (mặc định 60s), nếu không app đóng kết nối đúng lúc nginx dùng lại
          → 502 lác đác, rất khó tái hiện. Sửa: tăng keepAliveTimeout của app lên ~65s, hoặc đặt <code>keepalive_timeout 4s</code> trong
          upstream.
        </li>
        <li>
          <b>proxy_pass tới hostname</b>: nginx phân giải DNS <i>một lần</i> lúc khởi động. Upstream đổi IP (ELB, pod) mà không reload → gửi vào
          IP cũ. Dùng biến + <code>resolver</code>, hoặc <code>server ... resolve</code> (nginx ≥ 1.27.3 / Plus).
        </li>
        <li>
          <b>Header client gửi</b>: nginx mặc định bỏ header có dấu gạch dưới (<code>underscores_in_headers off</code>) và chuyển tiếp hầu hết
          header khác. <code>$proxy_add_x_forwarded_for</code> <i>nối</i> vào XFF có sẵn; app phải đọc từ phải sang trái và chỉ tin các IP do
          proxy của mình thêm (<code>set_real_ip_from</code> + <code>real_ip_header</code>).
        </li>
        <li>
          <b>WebSocket</b> cần <code>Upgrade</code>/<code>Connection: upgrade</code> và <code>proxy_read_timeout</code> dài (xem bài Load
          balancing).
        </li>
      </ul>

      <h2>Bảng tra mã lỗi do nginx sinh ra</h2>
      <table>
        <thead>
          <tr>
            <th>Mã</th>
            <th>Nghĩa thật</th>
            <th>Dòng error log điển hình</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>502</td>
            <td>Upstream trả lỗi / đóng kết nối / không kết nối được</td>
            <td>
              <code>connect() failed (111: Connection refused)</code>, <code>upstream prematurely closed connection</code>,{' '}
              <code>upstream sent too big header</code>, <code>no live upstreams</code>
            </td>
          </tr>
          <tr>
            <td>504</td>
            <td>Upstream không trả lời kịp</td>
            <td>
              <code>upstream timed out (110) while reading response header</code> (read) hoặc <code>while connecting</code> (connect)
            </td>
          </tr>
          <tr>
            <td>499</td>
            <td>Client đóng kết nối trước khi nginx trả lời (mã riêng của nginx)</td>
            <td>Thường do timeout phía client ngắn hơn thời gian xử lý</td>
          </tr>
          <tr>
            <td>413</td>
            <td>Body lớn hơn <code>client_max_body_size</code> (mặc định 1 MB)</td>
            <td>
              <code>client intended to send too large body</code>
            </td>
          </tr>
          <tr>
            <td>503</td>
            <td>Bị <code>limit_req</code>/<code>limit_conn</code> chặn (mặc định)</td>
            <td>
              <code>limiting requests, excess: ...</code>
            </td>
          </tr>
        </tbody>
      </table>

      <h2>Buffering và timeout</h2>
      <p>
        <code>proxy_buffering on</code>: nginx đọc phản hồi nhanh nhất có thể vào <code>proxy_buffers</code>, tràn ra <code>proxy_temp_path</code>{' '}
        nếu lớn, giải phóng app sớm. Tương tự, <code>proxy_request_buffering on</code> đọc <i>hết</i> body upload của client trước khi gửi cho
        app, nên app không bị giữ chân bởi một người upload 200 MB qua 4G. Tắt khi cần streaming (SSE, upload trực tiếp lên storage).
      </p>
      <p>
        Ba timeout tới upstream: <code>proxy_connect_timeout</code> (mở TCP, nên ngắn: 1–3s), <code>proxy_send_timeout</code> và{' '}
        <code>proxy_read_timeout</code> (mặc định 60s, là khoảng lặng giữa hai lần đọc chứ không phải tổng thời gian). Chuỗi timeout phải
        giảm dần từ ngoài vào trong: client &gt; CDN/LB &gt; nginx &gt; app &gt; DB. Tầng trong cùng nên bỏ cuộc trước để có lỗi rõ ràng thay vì
        công việc bị bỏ rơi.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Regex <code>~* \.(png|jpg)$</code> cho ảnh tĩnh nuốt luôn <code>/api/.../avatar.png</code>. Dùng <code>^~</code> cho nhánh API.</li>
        <li>
          <code>root</code> và <code>alias</code> nhầm nhau → 404. <code>alias</code> trong location regex cần capture.
        </li>
        <li>App sau proxy tạo link <code>http://</code> hoặc redirect lặp vô hạn vì không đọc <code>X-Forwarded-Proto</code>.</li>
        <li>Rate limit theo IP ở app nhưng app chỉ thấy IP của nginx: mọi người dùng chung một hạn mức.</li>
        <li>Quên <code>nginx -t</code> trước reload; hoặc sửa file nhưng file đó không được <code>include</code> (kiểm tra bằng <code>nginx -T</code>).</li>
        <li>
          <code>if</code> trong location ("if is evil"): chỉ an toàn với <code>return</code> và <code>rewrite ... last</code>.
        </li>
        <li>
          <code>add_header</code> trong location <b>xoá</b> mọi add_header kế thừa từ server block (HSTS biến mất ở một số đường dẫn).
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Một nginx là một điểm chết</b>: chạy ít nhất 2 với VIP (keepalived) hoặc đặt sau LB L4 của cloud. Trên Kubernetes, vai trò này
          là Ingress Controller (bài <a href="#/lesson/k8s-ingress-hpa">Ingress & HPA</a>).
        </li>
        <li>
          <b>Retry ở proxy là con dao hai lưỡi</b>: <code>proxy_next_upstream timeout</code> nhân đôi tải lúc hệ thống chậm. Giới hạn bằng{' '}
          <code>proxy_next_upstream_tries 2</code> và <code>proxy_next_upstream_timeout</code>.
        </li>
        <li>
          <b>Health check chủ động</b> không có trong nginx mã nguồn mở (chỉ có thụ động <code>max_fails</code>). Cần chủ động thì dùng nginx
          Plus, HAProxy, Envoy, hoặc để orchestrator (K8s readiness) loại instance.
        </li>
        <li>
          <b>Quan sát</b>: bật <code>stub_status</code> (active connections, reading/writing/waiting), xuất qua nginx-prometheus-exporter; log
          JSON có <code>$upstream_response_time</code>, <code>$request_id</code> và truyền <code>X-Request-ID</code> xuống app để nối log.
        </li>
        <li>
          <b>Tinh chỉnh kernel</b> khi tải lớn: <code>net.core.somaxconn</code> và <code>listen ... backlog=</code>,{' '}
          <code>reuseport</code> để mỗi worker có hàng đợi accept riêng (chia tải đều hơn), dải cổng tạm và keepalive để tránh cạn cổng.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>502 và 504 khác nhau thế nào? Debug ra sao?</b> 502: upstream lỗi hoặc không kết nối được; 504: upstream không trả lời kịp. Mở
          error log để thấy upstream và lý do, so <code>$upstream_response_time</code> với timeout.
        </li>
        <li>
          <b>Vì sao nginx phục vụ 10.000 kết nối với 4 worker?</b> Event loop + epoll, socket non-blocking; kết nối rảnh chỉ là một fd.
        </li>
        <li>
          <b>Cho request <code>/images/a.jpg</code> và các location ...: location nào được chọn?</b> Áp dụng 4 bước: =, tiền tố dài nhất (^~
          dừng), regex theo thứ tự, rồi tiền tố đã nhớ.
        </li>
        <li>
          <b>App sau nginx lấy IP thật của client thế nào? Có tin được không?</b> X-Forwarded-For / X-Real-IP, chỉ tin phần do proxy tin cậy
          thêm.
        </li>
        <li>
          <b>proxy_buffering giúp gì?</b> Giải phóng app sớm, nginx gánh client chậm; tắt cho SSE/streaming.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`sudo nginx -T | grep -n "server_name\\|listen\\|location"   # cấu hình thật đang chạy
curl -sv https://shop.vn/api/orders -o /dev/null 2>&1 | grep -E "^< |SSL|ALPN"
curl -s -o /dev/null -w "%{http_code} %{time_total}\\n" https://shop.vn/static/logo.png
ss -tnp state established '( dport = :3000 )' | wc -l  # số kết nối keepalive tới app
sudo strace -f -e trace=epoll_wait,accept4,sendfile -p $(pgrep -f "nginx: worker" | head -1)
grep -E "upstream timed out|Connection refused|prematurely" /var/log/nginx/error.log | tail`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'nginx',
  section: 'infra',
  order: 753,
  level: 'Junior',
  title: 'Nginx: reverse proxy, TLS termination & load balancing',
  short: 'Nginx',
  summary: 'Một request đi qua Nginx: server block, location, proxy_pass, upstream, keepalive, buffer và các header X-Forwarded.',
  code: [
    { name: 'nginx.conf', lang: 'text', source: NGINX, caption: 'Cấu hình nginx đang chạy' },
    { name: 'debug.sh', lang: 'shell', source: DEBUG, caption: 'Lệnh kiểm tra và quan sát' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản request',
      type: 'select',
      options: [
        { value: 'api', label: 'GET /api/orders → upstream (200)' },
        { value: 'http', label: 'http://shop.vn → redirect HTTPS' },
        { value: 'static', label: 'GET /static/logo.png → file tĩnh' },
        { value: 'regex', label: 'GET /api/users/7/avatar.png → regex bắt nhầm' },
        { value: 'slow', label: 'GET /api/report: app chậm → 504' },
        { value: 'down', label: 'App sập cả hai → 502' },
      ],
      hint: 'Mỗi kịch bản đi một nhánh khác của cấu hình.',
    },
  ],
  defaults: { scenario: 'api' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Trình duyệt / request HTTP' },
    { tone: 'net', label: 'nginx, location' },
    { tone: 'dns', label: 'TLS / redirect' },
    { tone: 'kernel', label: 'Upstream (app), worker' },
    { tone: 'hw', label: 'Đĩa / file tĩnh' },
    { tone: 'ok', label: 'Thành công' },
    { tone: 'danger', label: 'Lỗi 404 / 502 / 504' },
  ],
};

export default lesson;
