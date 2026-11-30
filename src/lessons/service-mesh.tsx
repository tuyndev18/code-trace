import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Feat = 'mtls' | 'retry' | 'circuit' | 'canary' | 'observe';
type Where = 'aApp' | 'aEnv' | 'net' | 'd0Env' | 'd0App' | 'd1Env' | 'd1App' | 'istiod';
type DSt = 'ok' | 'bad' | 'slow' | 'ejected';

interface Tbl {
  title: string;
  head: string[];
  rows: string[][];
  hl: number[];
}
interface S {
  sidecar: boolean;
  ipt: boolean;
  mtls: boolean;
  push: boolean;
  d: { name: string; st: DSt; note: string }[];
  notes: [string, Tone][];
  cfg: Tbl;
  reqs: Tbl;
  hl: string[];
  pkt: null | { key: string; at: Where; layers: PacketLayer[]; caption?: string };
}

const MESH = `# Bật inject sidecar cho cả namespace
apiVersion: v1
kind: Namespace
metadata:
  name: shop
  labels: { istio-injection: enabled }
---
apiVersion: security.istio.io/v1
kind: PeerAuthentication
metadata: { name: default, namespace: shop }
spec:
  mtls: { mode: STRICT }                 # chỉ nhận kết nối mTLS
---
apiVersion: security.istio.io/v1
kind: AuthorizationPolicy
metadata: { name: reviews-allow, namespace: shop }
spec:
  selector: { matchLabels: { app: reviews } }
  rules:
    - from: [{ source: { principals: ["cluster.local/ns/shop/sa/frontend"] } }]
---
apiVersion: networking.istio.io/v1
kind: DestinationRule
metadata: { name: reviews, namespace: shop }
spec:
  host: reviews
  subsets:
    - { name: v1, labels: { version: v1 } }
    - { name: v2, labels: { version: v2 } }
  trafficPolicy:
    connectionPool:
      tcp: { maxConnections: 100 }
      http: { http1MaxPendingRequests: 10 }   # hàng chờ đầy → 503 ngay
    outlierDetection:                         # circuit breaking theo từng pod
      consecutive5xxErrors: 5
      interval: 10s
      baseEjectionTime: 30s
      maxEjectionPercent: 50
---
apiVersion: networking.istio.io/v1
kind: VirtualService
metadata: { name: reviews, namespace: shop }
spec:
  hosts: [reviews]
  http:
    - match: [{ headers: { x-user-group: { exact: beta } } }]
      route: [{ destination: { host: reviews, subset: v2 } }]
    - route:
        - { destination: { host: reviews, subset: v1 }, weight: 90 }
        - { destination: { host: reviews, subset: v2 }, weight: 10 }
      timeout: 3s                             # tổng thời gian cho request
      retries:
        attempts: 3
        perTryTimeout: 1s
        retryOn: 5xx,connect-failure,reset
`;

const IPT = `# istio-init (hoặc istio-cni) ghi vào netns của POD (rút gọn)
*nat
-A PREROUTING -p tcp -j ISTIO_INBOUND
-A ISTIO_INBOUND -p tcp --dport 15020 -j RETURN            # cổng health của Envoy
-A ISTIO_INBOUND -p tcp -j ISTIO_IN_REDIRECT
-A ISTIO_IN_REDIRECT -p tcp -j REDIRECT --to-ports 15006   # VÀO → Envoy inbound
-A OUTPUT -p tcp -j ISTIO_OUTPUT
-A ISTIO_OUTPUT -m owner --uid-owner 1337 -j RETURN        # gói của chính Envoy: cho qua
-A ISTIO_OUTPUT -d 127.0.0.1/32 -j RETURN
-A ISTIO_OUTPUT -j ISTIO_REDIRECT
-A ISTIO_REDIRECT -p tcp -j REDIRECT --to-ports 15001      # RA → Envoy outbound
`;

const TERM = `kubectl label namespace shop istio-injection=enabled
kubectl rollout restart deploy -n shop       # chỉ pod MỚI có sidecar
kubectl get pod -n shop -l app=frontend -o jsonpath='{.items[0].spec.containers[*].name}'
istioctl proxy-status                        # sidecar nào đã nhận cấu hình mới nhất
istioctl proxy-config endpoint deploy/frontend -n shop --cluster "outbound|9080||reviews.shop.svc.cluster.local"
istioctl proxy-config route deploy/frontend -n shop --name 9080 -o json
istioctl x describe pod reviews-v1-6f9c-k2 -n shop
kubectl exec deploy/frontend -c istio-proxy -- pilot-agent request GET stats | grep -E "retry|ejections"
istioctl analyze -n shop                     # bắt cấu hình sai trước khi áp
`;

const ln = (src: string, s: string) => src.split('\n').findIndex((l) => l.includes(s)) + 1;
const Y = (a: string, b?: string) => `mesh.yaml:${ln(MESH, a)}${b ? `-${ln(MESH, b)}` : ''}`;
const E = (a: string, b?: string) => `iptables.txt:${ln(IPT, a)}${b ? `-${ln(IPT, b)}` : ''}`;
const T = (a: string, b?: string) => `terminal.sh:${ln(TERM, a)}${b ? `-${ln(TERM, b)}` : ''}`;

const FEAT_NAME: Record<Feat, string> = {
  mtls: 'mTLS tự động + phân quyền',
  retry: 'retry & timeout',
  circuit: 'circuit breaking',
  canary: 'chia traffic canary',
  observe: 'metrics & trace',
};

function build(inputs: Record<string, unknown>) {
  const raw = String(inputs.feature ?? 'mtls');
  const ft: Feat = (raw in FEAT_NAME ? raw : 'mtls') as Feat;
  const canary = ft === 'canary';

  const r = recorder<S>({
    sidecar: false,
    ipt: false,
    mtls: false,
    push: false,
    d: canary
      ? [
          { name: 'reviews-v1', st: 'ok', note: 'version: v1' },
          { name: 'reviews-v2', st: 'ok', note: 'version: v2 (mới)' },
        ]
      : [
          { name: 'reviews-v1 #1', st: 'ok', note: '10.244.2.7' },
          { name: 'reviews-v1 #2', st: 'ok', note: '10.244.3.4' },
        ],
    notes: [],
    cfg: { title: 'Cấu hình Envoy (từ istiod)', head: ['mục', 'giá trị'], rows: [], hl: [] },
    reqs: { title: 'Request frontend → reviews', head: ['#', 'đường đi', 'kết quả', 'ms'], rows: [], hl: [] },
    hl: [],
    pkt: null,
  });
  const s = r.state;
  const addReq = (row: string[]) => {
    s.reqs.rows.push(row);
    if (s.reqs.rows.length > 4) s.reqs.rows = s.reqs.rows.slice(-4);
    s.reqs.hl = [s.reqs.rows.length - 1];
  };
  const L = (t: string, tone: Tone = 'app'): PacketLayer[] => [{ text: t, tone }];

  /* ---------- Mở đầu chung ---------- */
  r.step(
    {
      title: 'Bài toán: 30 service, 4 ngôn ngữ',
      note: (
        <>
          <p>
            Mỗi lời gọi giữa các service đều cần những thứ giống nhau: mã hoá + xác thực (mTLS), timeout, retry có giới hạn, circuit breaker, chia
            traffic khi deploy, metrics và trace. Viết vào từng service bằng thư viện thì phải làm lại cho Node, Go, Java, Python, giữ chúng đồng bộ
            version, và mỗi thay đổi chính sách là mỗi lần deploy lại 30 service.
          </p>
          <p>
            <b>Service mesh</b> đưa các việc đó ra khỏi code, vào một <b>proxy</b> đứng cạnh mỗi service (sidecar), và một <b>control plane</b>{' '}
            cấu hình tất cả proxy từ một chỗ. Bài này dùng Istio (Envoy + istiod); Linkerd cùng ý tưởng.
          </p>
          <p className="muted">Tính năng đang xem: {FEAT_NAME[ft]}. Đổi trong Inputs.</p>
        </>
      ),
      log: log.app('frontend → reviews: HTTP thường, chưa có mesh'),
    },
    () => {
      s.hl = ['a', 'd0', 'd1'];
      s.notes = [['chưa có mesh: app tự lo mọi thứ', 'muted']];
    },
  );
  r.step(
    {
      title: 'Inject sidecar: pod có thêm container Envoy',
      note: (
        <>
          <p>
            Gắn nhãn <code>istio-injection=enabled</code> cho namespace. Khi pod được tạo, một <b>mutating admission webhook</b> của istiod sửa
            pod spec trước khi lưu: thêm container <code>istio-proxy</code> (Envoy) và một init container cài iptables. Code và Dockerfile của app
            không đổi một dòng.
          </p>
          <p className="muted">Pod đang chạy không tự có sidecar: phải tạo lại pod (rollout restart).</p>
        </>
      ),
      code: Y('kind: Namespace', 'istio-injection: enabled'),
      log: log.os('webhook: + container istio-proxy, + init istio-init'),
    },
    () => {
      s.sidecar = true;
      s.hl = ['aEnv', 'd0Env', 'd1Env'];
      s.notes = [['mỗi pod: app + Envoy sidecar', 'kernel']];
    },
  );
  r.step(
    {
      title: 'iptables trong netns của pod chặn mọi traffic',
      note: (
        <>
          <p>
            Init container ghi luật NAT vào <b>network namespace của pod</b> (pod chia sẻ netns giữa các container, bài{' '}
            <a href="#/lesson/container-networking">Mạng container</a>):
          </p>
          <ul>
            <li>
              Mọi kết nối TCP <b>đi ra</b> từ app bị REDIRECT tới <code>127.0.0.1:15001</code> (Envoy outbound).
            </li>
            <li>
              Mọi kết nối <b>đi vào</b> pod bị REDIRECT tới cổng <code>15006</code> (Envoy inbound).
            </li>
            <li>
              Trừ gói do chính Envoy gửi (chạy với uid 1337), nếu không sẽ thành vòng lặp vô tận.
            </li>
          </ul>
          <p>App vẫn tưởng mình gọi thẳng <code>reviews:9080</code>.</p>
        </>
      ),
      code: E('-A OUTPUT -p tcp -j ISTIO_OUTPUT', 'REDIRECT --to-ports 15001'),
      log: log.os('iptables: OUTPUT → :15001, PREROUTING → :15006, uid 1337 RETURN'),
    },
    () => {
      s.ipt = true;
      s.hl = ['a'];
      s.notes = [['iptables: app không thể "đi vòng" Envoy', 'kernel']];
    },
  );
  r.step(
    {
      title: 'istiod đẩy cấu hình và chứng chỉ (xDS)',
      note: (
        <>
          <p>
            Envoy không đọc file cấu hình tĩnh. Nó mở một stream gRPC tới <b>istiod</b> và nhận cấu hình qua các API <b>xDS</b>: listener (LDS),
            route (RDS), cluster (CDS), endpoint (EDS = danh sách IP pod đang Ready của mỗi service, lấy từ Kubernetes), và chứng chỉ (SDS).
          </p>
          <p>
            Bạn sửa một VirtualService, istiod dịch thành cấu hình Envoy và đẩy tới mọi sidecar liên quan trong vài giây. Control plane không nằm
            trên đường đi của request: istiod chết thì traffic vẫn chạy với cấu hình cuối cùng, chỉ là không đổi được nữa.
          </p>
        </>
      ),
      code: T('istioctl proxy-status'),
      log: log.net('istiod → 3 sidecar: LDS/RDS/CDS/EDS/SDS ACK'),
    },
    () => {
      s.push = true;
      s.hl = ['istiod', 'aEnv', 'd0Env', 'd1Env'];
      s.cfg.rows = [
        ['cluster', 'outbound|9080||reviews'],
        ['endpoints', '10.244.2.7, 10.244.3.4'],
        ['cert', 'spiffe://…/sa/frontend (24h)'],
      ];
      s.cfg.hl = [0, 1, 2];
      s.pkt = { key: 'xds', at: 'istiod', layers: L('xDS push', 'dns') };
      s.notes = [['control plane ngoài đường đi của request', 'dns']];
    },
  );
  r.step(
    {
      title: 'frontend gọi http://reviews:9080',
      note: (
        <p>
          App frontend gửi request HTTP thường, không TLS, không retry, tới <code>reviews:9080</code>. Kernel thấy kết nối đi ra, luật{' '}
          <code>ISTIO_REDIRECT</code> đổi đích thành <code>127.0.0.1:15001</code>. Request rơi vào Envoy của chính pod frontend.
        </p>
      ),
      code: E('-A ISTIO_REDIRECT'),
      log: log.app('frontend: GET http://reviews:9080/reviews/42'),
    },
    () => {
      s.push = false;
      s.hl = ['aApp', 'aEnv'];
      s.cfg.hl = [];
      s.pkt = { key: 'req', at: 'aEnv', layers: L('GET /reviews/42'), caption: '→ :15001' };
      s.notes = [['iptables REDIRECT → Envoy outbound', 'kernel']];
    },
  );

  /* ================= mTLS ================= */
  if (ft === 'mtls') {
    r.step(
      {
        title: 'Envoy A mở mTLS tới Envoy của reviews',
        note: (
          <>
            <p>
              Envoy A chọn một endpoint từ EDS (<code>10.244.2.7</code>), rồi bắt tay <b>mutual TLS</b> với Envoy bên kia. Hai bên trình chứng
              chỉ do istiod ký, chứa danh tính dạng <b>SPIFFE</b> gắn với ServiceAccount: <code>spiffe://cluster.local/ns/shop/sa/frontend</code>.
              Bên nào cũng kiểm tra chứng chỉ của bên kia (bài <a href="#/lesson/mtls">mTLS</a>).
            </p>
            <p>Danh tính dựa trên ServiceAccount, không dựa trên IP: IP pod đổi liên tục, danh tính thì không.</p>
          </>
        ),
        code: Y('kind: PeerAuthentication', 'mode: STRICT'),
        log: log.net('mTLS: frontend(sa) ⇄ reviews(sa) · TLS 1.3'),
      },
      () => {
        s.mtls = true;
        s.hl = ['aEnv', 'd0Env'];
        s.pkt = { key: 'req', at: 'net', layers: [{ text: 'mTLS', tone: 'dns' }, { text: 'GET', tone: 'app' }], caption: 'mã hoá giữa 2 Envoy' };
        s.cfg.rows = [
          ['PeerAuthentication', 'STRICT'],
          ['danh tính A', 'sa/frontend'],
          ['danh tính B', 'sa/reviews'],
        ];
        s.cfg.hl = [0];
        s.notes = [['app viết HTTP thường, dây đi mTLS', 'dns']];
      },
    );
    r.step(
      {
        title: 'Envoy B kiểm tra AuthorizationPolicy',
        note: (
          <p>
            Envoy của reviews giải mã, biết chắc người gọi là <code>sa/frontend</code> (đã xác thực bằng chứng chỉ, không giả được như header). Nó
            kiểm tra AuthorizationPolicy: chỉ frontend được gọi reviews. Hợp lệ, chuyển tiếp request dạng HTTP thường tới app qua{' '}
            <code>localhost</code>. Đây là nền tảng của <b>zero trust</b>: ở trong cluster không có nghĩa là được tin.
          </p>
        ),
        code: Y('kind: AuthorizationPolicy', 'principals'),
        log: log.ok('RBAC: allowed principal cluster.local/ns/shop/sa/frontend'),
      },
      () => {
        s.hl = ['d0Env', 'd0App'];
        s.pkt = { key: 'req', at: 'd0App', layers: L('GET /reviews/42') };
        s.cfg.rows.push(['AuthorizationPolicy', 'chỉ sa/frontend']);
        s.cfg.hl = [3];
        addReq(['1', 'frontend → reviews #1', '200 (mTLS, ALLOW)', '4.1']);
        s.notes = [['xác thực bằng chứng chỉ, không bằng IP', 'ok']];
      },
    );
    r.step(
      {
        title: 'Pod ngoài mesh gọi bằng plaintext: bị từ chối',
        note: (
          <p>
            Một pod cũ chưa có sidecar (hoặc kẻ tấn công đã vào được cluster) gọi thẳng <code>10.244.2.7:9080</code> bằng HTTP thường. iptables
            đưa nó vào Envoy inbound; chế độ <b>STRICT</b> yêu cầu mTLS nên kết nối bị đóng. Khi chuyển dần hệ thống cũ sang mesh, dùng{' '}
            <code>PERMISSIVE</code> (nhận cả hai) trước, rồi mới bật STRICT.
          </p>
        ),
        code: Y('mode: STRICT'),
        log: log.warn('reviews envoy: plaintext rejected (STRICT mTLS)'),
      },
      () => {
        s.hl = ['d0Env'];
        s.pkt = { key: 'bad', at: 'd0Env', layers: [{ text: '✕ plaintext', tone: 'danger' }] };
        addReq(['2', 'pod ngoài mesh → reviews #1', 'connection reset', '-']);
        s.notes = [['STRICT: không mTLS thì không vào', 'danger']];
      },
    );
    r.step(
      {
        title: 'Chứng chỉ tự xoay vòng, không ai phải làm gì',
        note: (
          <p>
            Chứng chỉ của mỗi workload chỉ sống khoảng 24 giờ. Agent trong sidecar tự xin chứng chỉ mới từ istiod (qua SDS) trước khi hết hạn và
            nạp nóng vào Envoy, không restart app. Tự làm điều này cho 30 service bằng tay là một dự án riêng; với mesh nó là mặc định.
          </p>
        ),
        log: log.ok('SDS: cert rotated (TTL 24h)'),
      },
      () => {
        s.push = true;
        s.hl = ['istiod', 'aEnv', 'd0Env', 'd1Env'];
        s.pkt = { key: 'xds', at: 'istiod', layers: L('SDS: cert mới', 'dns') };
        s.cfg.rows[1] = ['danh tính A', 'sa/frontend (cert mới)'];
        s.cfg.hl = [1];
        s.notes = [['cert ngắn hạn, xoay vòng tự động', 'dns']];
      },
    );
  }

  /* ================= Retry & timeout ================= */
  if (ft === 'retry') {
    r.step(
      {
        title: 'Lần thử 1: reviews #1 trả 503',
        note: (
          <p>
            Envoy A gửi tới <code>reviews #1</code> (giả sử reviews chỉ có bản v1 với hai pod). Pod này đang restart dở, trả <code>503</code>. Không
            có mesh, lỗi này đi thẳng lên app frontend, và người dùng thấy lỗi.
          </p>
        ),
        log: log.warn('try 1: reviews #1 → 503'),
      },
      () => {
        s.mtls = true;
        s.d[0].st = 'bad';
        s.d[0].note = 'đang restart: trả 503';
        s.hl = ['aEnv', 'd0Env'];
        s.pkt = { key: 'req', at: 'd0Env', layers: [{ text: '503', tone: 'danger' }] };
        s.cfg.rows = [
          ['retries.attempts', '3'],
          ['perTryTimeout', '1s'],
          ['retryOn', '5xx,connect-failure,reset'],
          ['timeout', '3s (tổng)'],
        ];
        s.cfg.hl = [0, 2];
        s.notes = [['503 → retryOn khớp → thử lại', 'kernel']];
      },
    );
    r.step(
      {
        title: 'Envoy tự retry sang pod khác: 200',
        note: (
          <>
            <p>
              VirtualService có <code>retries: attempts 3, retryOn 5xx</code>. Envoy A thử lại, và bộ cân bằng tải của Envoy mặc định tránh host vừa
              lỗi: lần 2 tới <code>reviews #2</code>, nhận <code>200</code>. App frontend chỉ thấy một response 200, chậm hơn vài ms.
            </p>
            <p>Thêm retry cho cả hệ thống = sửa một file YAML, không deploy lại service nào.</p>
          </>
        ),
        code: Y('retries:', 'retryOn'),
        log: log.ok('try 2: reviews #2 → 200 (x-envoy-attempt-count: 2)'),
      },
      () => {
        s.hl = ['aEnv', 'd1Env', 'd1App'];
        s.pkt = { key: 'req', at: 'd1App', layers: L('GET /reviews/42') };
        addReq(['1', 'try1 #1 → 503, try2 #2', '200', '18']);
        s.notes = [['app chỉ thấy 200', 'ok']];
      },
    );
    r.step(
      {
        title: 'reviews #1 bị treo: perTryTimeout cắt sau 1 giây',
        note: (
          <p>
            Request tiếp theo tới <code>reviews #1</code>, lần này pod không lỗi mà <b>treo</b> (GC dài, deadlock). <code>perTryTimeout: 1s</code>{' '}
            cắt lần thử đó sau 1 giây và thử pod khác. Không có timeout, kết nối có thể treo tới timeout mặc định rất dài, giữ chặt một worker của
            frontend.
          </p>
        ),
        code: Y('perTryTimeout'),
        log: log.warn('try 1: reviews #1 timeout 1s → try 2: reviews #2 200'),
      },
      () => {
        s.d[0].st = 'slow';
        s.d[0].note = 'treo, không trả lời';
        s.hl = ['aEnv', 'd0Env'];
        s.pkt = { key: 'req', at: 'd0Env', layers: [{ text: '⏱ 1s', tone: 'kernel' }] };
        addReq(['2', 'try1 #1 timeout, try2 #2', '200', '1012']);
        s.notes = [['perTryTimeout 1s cắt lần thử treo', 'kernel']];
      },
    );
    r.step(
      {
        title: 'Cả hai đều chậm: timeout tổng 3s → 504',
        note: (
          <>
            <p>
              Khi cả service reviews quá tải, mọi lần thử đều chậm. <code>timeout: 3s</code> là giới hạn <b>tổng</b> cho request kể cả các lần retry:
              hết 3 giây, Envoy trả <code>504</code> cho app. Frontend có thể dùng fallback (ẩn phần đánh giá) thay vì treo cả trang.
            </p>
            <p className="muted">
              Timeout tổng phải nhỏ hơn timeout của người gọi phía trên (ingress, client). Nếu không, phía trên đã bỏ cuộc trong khi bên dưới vẫn
              retry vô ích.
            </p>
          </>
        ),
        code: Y('timeout: 3s'),
        log: log.warn('upstream request timeout → 504 (UT)'),
      },
      () => {
        s.d[1].st = 'slow';
        s.d[1].note = 'quá tải, chậm';
        s.hl = ['aEnv', 'aApp'];
        s.pkt = { key: 'req', at: 'aApp', layers: [{ text: '504 sau 3s', tone: 'danger' }] };
        addReq(['3', '#1 1s, #2 1s, #1 1s', '504 (timeout)', '3000']);
        s.notes = [['timeout tổng giới hạn cả chuỗi retry', 'danger']];
      },
    );
    r.step(
      {
        title: 'Cẩn thận: retry nhân tải lên đúng lúc hệ thống yếu',
        note: (
          <>
            <p>
              3 lần thử nghĩa là reviews nhận gấp tới 3 lần tải đúng lúc nó đang quá tải. Nếu frontend (code) cũng retry 3 lần và ingress retry 2
              lần, một click thành 18 request. Quy tắc:
            </p>
            <ul>
              <li>Chỉ retry ở <b>một</b> tầng (khi đã có mesh, bỏ retry trong code).</li>
              <li>Chỉ retry request <b>idempotent</b>; POST thanh toán cần idempotency key (bài <a href="#/lesson/idempotency-key">Idempotency key</a>).</li>
              <li>Retry có backoff + jitter (Envoy có sẵn) và <b>retry budget</b> giới hạn tỉ lệ retry (bài <a href="#/lesson/retry-backoff">Retry & backoff</a>).</li>
            </ul>
          </>
        ),
        log: log.warn('retry amplification: 3 × 3 × 2 = 18 request'),
      },
      () => {
        s.pkt = null;
        s.hl = ['d0', 'd1'];
        s.notes = [['retry ở một tầng, có budget', 'kernel']];
      },
    );
  }

  /* ================= Circuit breaking ================= */
  if (ft === 'circuit') {
    r.step(
      {
        title: 'Cấu hình: connection pool + outlier detection',
        note: (
          <>
            <p>DestinationRule cho reviews có hai lớp bảo vệ (giả sử reviews có hai pod v1):</p>
            <ul>
              <li>
                <b>connectionPool</b>: tối đa 100 kết nối, hàng chờ tối đa 10 request. Vượt thì Envoy trả <code>503</code> ngay thay vì xếp hàng vô
                hạn.
              </li>
              <li>
                <b>outlierDetection</b>: pod nào trả 5 lỗi 5xx liên tiếp thì bị <b>loại khỏi pool</b> (eject) 30 giây.
              </li>
            </ul>
            <p>Đây là circuit breaker theo từng <i>host</i>, chạy trong Envoy của <b>người gọi</b> (bài <a href="#/lesson/circuit-breaker">Circuit breaker</a>).</p>
          </>
        ),
        code: Y('connectionPool:', 'maxEjectionPercent'),
        log: log.app('DestinationRule reviews: outlierDetection 5×5xx → eject 30s'),
      },
      () => {
        s.mtls = true;
        s.cfg.rows = [
          ['maxConnections', '100'],
          ['maxPendingRequests', '10'],
          ['consecutive5xxErrors', '5 → eject'],
          ['baseEjectionTime', '30s'],
        ];
        s.cfg.hl = [2, 3];
        s.hl = ['aEnv'];
        s.pkt = null;
        s.notes = [['circuit breaker nằm ở Envoy người gọi', 'kernel']];
      },
    );
    r.step(
      {
        title: 'reviews #2 hỏng: trả 500 liên tục',
        note: (
          <p>
            Pod <code>reviews #2</code> mất kết nối tới DB của nó và trả <code>500</code> cho mọi request, nhưng vẫn <b>Ready</b> trong Kubernetes
            (readiness probe chỉ kiểm tra tiến trình sống). Kubernetes vẫn để nó trong danh sách endpoint. Round robin gửi một nửa traffic vào đó.
          </p>
        ),
        log: log.warn('reviews #2: 500 ×5 liên tiếp'),
      },
      () => {
        s.d[1].st = 'bad';
        s.d[1].note = 'mất DB: 500 mọi request';
        s.hl = ['aEnv', 'd1Env'];
        s.pkt = { key: 'req', at: 'd1Env', layers: [{ text: '500 ×5', tone: 'danger' }] };
        addReq(['1-10', 'một nửa vào #2', '5 lỗi 500', '6']);
        s.notes = [['K8s vẫn coi #2 là Ready', 'danger']];
      },
    );
    r.step(
      {
        title: 'Outlier detection: loại #2 khỏi pool 30 giây',
        note: (
          <p>
            Lỗi thứ năm liên tiếp: Envoy A <b>eject</b> <code>reviews #2</code>. Mọi request tiếp theo chỉ tới <code>#1</code>. Tỉ lệ lỗi người
            dùng thấy từ 50% về gần 0 trong vài giây, không cần ai can thiệp. <code>maxEjectionPercent: 50</code> đảm bảo mesh không bao giờ loại
            quá nửa số pod (tránh tự loại sạch khi lỗi do phía mình).
          </p>
        ),
        code: Y('outlierDetection:', 'baseEjectionTime'),
        log: log.ok('outlier: ejected 10.244.3.4 for 30s'),
      },
      () => {
        s.d[1].st = 'ejected';
        s.d[1].note = 'EJECTED 30s';
        s.hl = ['aEnv', 'd0Env', 'd0App'];
        s.pkt = { key: 'req', at: 'd0App', layers: L('GET /reviews/42') };
        addReq(['11-20', 'chỉ #1', '200 ×10', '5']);
        s.cfg.hl = [2, 3];
        s.notes = [['pod lỗi bị cách ly, traffic dồn sang #1', 'ok']];
      },
    );
    r.step(
      {
        title: 'Quá tải: hàng chờ đầy → 503 ngay (fail fast)',
        note: (
          <>
            <p>
              Chỉ còn một pod, đợt traffic cao điểm đến. Khi có quá 10 request đang chờ, Envoy trả <code>503</code> lập tức (cờ <code>UO</code>:
              upstream overflow) thay vì xếp thêm. Nghe có vẻ tệ, nhưng lựa chọn kia là: hàng chờ phình to, mọi request đều chậm, frontend cạn thread
              chờ, và lỗi lan ngược lên mọi service gọi frontend.
            </p>
            <p>Fail fast + fallback ở frontend giữ cho phần còn lại của trang vẫn chạy.</p>
          </>
        ),
        code: Y('http1MaxPendingRequests'),
        log: log.warn('503 UO: pending requests overflow (10)'),
      },
      () => {
        s.d[0].note = 'đang chịu tải cao';
        s.hl = ['aEnv', 'aApp'];
        s.pkt = { key: 'req', at: 'aApp', layers: [{ text: '503 UO', tone: 'danger' }] };
        addReq(['21', 'hàng chờ đầy', '503 UO (ngay)', '0.3']);
        s.cfg.hl = [1];
        s.notes = [['fail fast thay vì xếp hàng vô hạn', 'kernel']];
      },
    );
    r.step(
      {
        title: 'Sau 30 giây: #2 được thử lại',
        note: (
          <p>
            Hết thời gian eject, #2 trở lại pool. Nếu vẫn lỗi, nó bị loại lần nữa với thời gian dài hơn (30s × số lần đã bị loại). Nếu DB đã nối
            lại, nó phục vụ bình thường. Đây là trạng thái <b>half-open</b> của circuit breaker, chỉ là áp cho từng pod.
          </p>
        ),
        log: log.ok('outlier: 10.244.3.4 un-ejected · 200'),
      },
      () => {
        s.d[1].st = 'ok';
        s.d[1].note = 'đã nối lại DB';
        s.d[0].note = '10.244.2.7';
        s.hl = ['aEnv', 'd1Env', 'd1App'];
        s.pkt = { key: 'req', at: 'd1App', layers: L('GET /reviews/42') };
        addReq(['22', '#2 quay lại pool', '200', '5']);
        s.notes = [['hết 30s: thử lại (half-open)', 'ok']];
      },
    );
  }

  /* ================= Canary ================= */
  if (canary) {
    r.step(
      {
        title: 'Deploy reviews-v2 bên cạnh v1',
        note: (
          <p>
            reviews-v2 chạy song song với v1, nhãn <code>version: v2</code>. DestinationRule định nghĩa hai <b>subset</b> theo nhãn. Lúc này
            VirtualService chưa gửi gì tới v2: deploy (có pod chạy) và <b>release</b> (có traffic thật) là hai việc tách rời.
          </p>
        ),
        code: Y('subsets:', 'name: v2'),
        log: log.app('deployment reviews-v2: 1/1 Ready, 0% traffic'),
      },
      () => {
        s.mtls = true;
        s.cfg.rows = [
          ['subset v1', 'version: v1'],
          ['subset v2', 'version: v2'],
          ['route', 'v1 100% · v2 0%'],
        ];
        s.cfg.hl = [1];
        s.hl = ['d1'];
        s.pkt = null;
        s.notes = [['deploy ≠ release', 'dns']];
      },
    );
    r.step(
      {
        title: 'VirtualService: 90% v1, 10% v2',
        note: (
          <>
            <p>
              Áp VirtualService với <code>weight: 90 / 10</code>. istiod đẩy route mới xuống <b>Envoy của người gọi</b> (frontend); chính Envoy A
              quyết định mỗi request đi subset nào. Tỉ lệ chính xác theo request, <b>không phụ thuộc số replica</b>: v2 chỉ cần 1 pod vẫn nhận đúng
              10%.
            </p>
            <p className="muted">
              Canary bằng Kubernetes thuần (2 Deployment chung một Service) chỉ chia được theo tỉ lệ số pod: muốn 1% phải chạy 99 pod v1 + 1 pod v2.
            </p>
          </>
        ),
        code: Y('- route:', 'weight: 10'),
        log: log.net('istiod → frontend envoy: RDS reviews 90/10'),
      },
      () => {
        s.push = true;
        s.cfg.rows[2] = ['route', 'v1 90% · v2 10%'];
        s.cfg.hl = [2];
        s.hl = ['istiod', 'aEnv'];
        s.pkt = { key: 'xds', at: 'istiod', layers: L('RDS 90/10', 'dns') };
        s.notes = [['Envoy người gọi chọn subset', 'dns']];
      },
    );
    const seq = ['v1', 'v1', 'v1', 'v1', 'v2', 'v1', 'v1', 'v1', 'v1', 'v1'];
    r.step(
      {
        title: '10 request: 9 tới v1, 1 tới v2',
        note: (
          <p>
            Mỗi request Envoy A rút thăm theo trọng số. Trong 10 request, khoảng 1 tới v2 (ngẫu nhiên, không chính xác từng chục; trên hàng nghìn
            request thì sát 10%). Người dùng không biết mình đang dùng bản mới.
          </p>
        ),
        log: log.net(`route: ${seq.join(' ')}`),
      },
      () => {
        s.push = false;
        s.hl = ['aEnv', 'd1Env', 'd1App'];
        s.pkt = { key: 'req', at: 'd1App', layers: L('GET (rơi vào v2)') };
        s.reqs.rows = [
          ['1-4', 'v1 ×4', '200', '5'],
          ['5', 'v2', '200', '7'],
          ['6-10', 'v1 ×5', '200', '5'],
        ];
        s.reqs.hl = [1];
        s.notes = [['9 → v1, 1 → v2', 'net']];
      },
    );
    r.step(
      {
        title: 'Header x-user-group: beta → luôn v2',
        note: (
          <p>
            Rule đầu tiên trong VirtualService khớp header: nhân viên nội bộ (app gắn <code>x-user-group: beta</code>) luôn vào v2 để thử trước.
            Rule được xét theo thứ tự, rule khớp đầu tiên thắng. Header phải được app frontend <b>truyền tiếp</b> từ request gốc.
          </p>
        ),
        code: Y('- match: [{ headers', 'subset: v2 } }]'),
        log: log.net('x-user-group: beta → subset v2'),
      },
      () => {
        s.hl = ['aEnv', 'd1Env'];
        s.pkt = { key: 'beta', at: 'd1Env', layers: [{ text: 'beta → v2', tone: 'dns' }] };
        addReq(['11', 'header beta → v2', '200', '7']);
        s.notes = [['route theo header cho người thử nghiệm', 'dns']];
      },
    );
    r.step(
      {
        title: 'So metrics v1 / v2 rồi tăng dần, hoặc rút về 0',
        note: (
          <>
            <p>
              Vì mọi Envoy đều xuất metrics có nhãn <code>destination_version</code>, so tỉ lệ lỗi và p99 của v2 với v1 là một truy vấn PromQL. Ổn
              thì 10% → 50% → 100%; tệ thì đặt weight v2 = 0: traffic rút về v1 trong vài giây, <b>không redeploy</b> gì.
            </p>
            <p>
              Flagger hoặc Argo Rollouts tự động hoá vòng này: tăng trọng số theo lịch, tự rollback khi SLO của canary xấu đi (bài{' '}
              <a href="#/lesson/slo-alerting">SLO</a>, <a href="#/lesson/cicd-deploy">CI/CD</a>).
            </p>
          </>
        ),
        log: log.ok('v2 error 0.1% ≈ v1 → weight 50/50'),
      },
      () => {
        s.push = true;
        s.cfg.rows[2] = ['route', 'v1 50% · v2 50%'];
        s.cfg.hl = [2];
        s.hl = ['istiod', 'aEnv'];
        s.pkt = { key: 'xds2', at: 'istiod', layers: L('RDS 50/50', 'dns') };
        s.notes = [['rollback = đổi weight, vài giây', 'ok']];
      },
    );
  }

  /* ================= Observe ================= */
  if (ft === 'observe') {
    r.step(
      {
        title: 'Request đi qua 2 Envoy, mỗi Envoy ghi metrics',
        note: (
          <>
            <p>
              Request tới reviews #1 và quay về 200. Trên đường đi, <b>cả hai</b> Envoy tăng bộ đếm <code>istio_requests_total</code> với nhãn{' '}
              <code>source_workload</code>, <code>destination_workload</code>, <code>response_code</code>, và ghi histogram{' '}
              <code>istio_request_duration_milliseconds</code>. Prometheus scrape mọi sidecar.
            </p>
            <p>Kết quả: rate, error, duration (RED) cho mọi cặp service, cho cả service viết bằng ngôn ngữ chưa ai gắn metrics.</p>
          </>
        ),
        log: log.ok('envoy: istio_requests_total{source=frontend,dest=reviews,code=200}++'),
      },
      () => {
        s.mtls = true;
        s.hl = ['aEnv', 'd0Env', 'd0App'];
        s.pkt = { key: 'req', at: 'd0App', layers: L('GET /reviews/42') };
        s.cfg = {
          title: 'istio_requests_total (Prometheus)',
          head: ['metric', 'giá trị'],
          rows: [
            ['code=200', '18 402 req'],
            ['code=503', '37 req'],
            ['p99 latency', '42 ms'],
          ],
          hl: [0],
        };
        addReq(['1', 'frontend → reviews #1', '200', '4.1']);
        s.notes = [['RED metrics cho mọi cặp service', 'ok']];
      },
    );
    r.step(
      {
        title: 'Trace: Envoy tạo span, nhưng app phải truyền header',
        note: (
          <>
            <p>
              Envoy tạo span cho mỗi hop và gắn header trace (<code>traceparent</code> hoặc <code>x-b3-*</code>, cùng <code>x-request-id</code>).
              Nhưng Envoy không biết request ra của app ứng với request vào nào: <b>app phải chép các header này</b> từ request nhận được sang request
              gửi đi. Không làm thì trace bị gãy thành nhiều mảnh rời.
            </p>
            <p>
              Mesh cho trace "miễn phí" ở biên service; muốn thấy bên trong (truy vấn DB nào chậm) vẫn cần OpenTelemetry trong code (bài{' '}
              <a href="#/lesson/logging-tracing">Logging & tracing</a>).
            </p>
          </>
        ),
        log: log.app('app phải forward: traceparent, x-request-id'),
      },
      () => {
        s.hl = ['aApp', 'aEnv'];
        s.pkt = { key: 'tr', at: 'aEnv', layers: [{ text: 'traceparent', tone: 'dns' }, { text: 'GET', tone: 'app' }] };
        s.cfg.rows.push(['span', 'frontend→reviews 4.1ms']);
        s.cfg.hl = [3];
        s.notes = [['không forward header = trace gãy', 'kernel']];
      },
    );
    r.step(
      {
        title: 'Phát hiện ngay ai đang lỗi với ai',
        note: (
          <p>
            Khi tỉ lệ 503 tăng, câu hỏi "lỗi từ đâu?" có câu trả lời trong một truy vấn:{' '}
            <code>sum by (source_workload, destination_workload) (rate(istio_requests_total{'{'}response_code=~"5.."{'}'}[5m]))</code>. Kiali vẽ đồ thị
            service với cạnh đỏ chỗ lỗi. Access log của Envoy có cờ lý do (<code>UO</code>, <code>UT</code>, <code>UF</code>) cho biết lỗi do tràn
            hàng chờ, timeout hay không kết nối được.
          </p>
        ),
        code: T('pilot-agent request GET stats'),
        log: log.warn('frontend → reviews: 503 rate 0.2%/s (flags: UF)'),
      },
      () => {
        s.d[1].st = 'bad';
        s.d[1].note = 'trả 503';
        s.hl = ['d1Env'];
        s.pkt = { key: 'req2', at: 'd1Env', layers: [{ text: '503 UF', tone: 'danger' }] };
        s.cfg.hl = [1];
        addReq(['2', 'frontend → reviews #2', '503 (UF)', '1.2']);
        s.notes = [['nhãn source/dest chỉ ra cặp lỗi', 'danger']];
      },
    );
  }

  /* ---------- Chi phí (chung) ---------- */
  r.step(
    {
      title: 'Cái giá: hai proxy trên mỗi lời gọi',
      note: (
        <>
          <p>Mesh không miễn phí:</p>
          <ul>
            <li>
              <b>Độ trễ</b>: mỗi request đi qua 2 Envoy (người gọi + người nhận), cộng mã hoá mTLS. Thường thêm khoảng 1–3 ms ở p99 mỗi hop; chuỗi 6
              service gọi nhau thì cộng dồn.
            </li>
            <li>
              <b>Tài nguyên</b>: mỗi pod thêm một Envoy, thường 50–100+ MB RAM và một phần CPU; cluster 1000 pod là 1000 proxy. Cấu hình lớn dần theo số
              service (dùng <code>Sidecar</code> resource để giới hạn mỗi proxy chỉ biết service nó gọi).
            </li>
            <li>
              <b>Vận hành</b>: nâng cấp Istio, debug iptables, lỗi khởi động (app chạy trước khi Envoy sẵn sàng), Job không kết thúc vì sidecar vẫn
              chạy (sidecar container native của K8s 1.28+ giải quyết).
            </li>
          </ul>
        </>
      ),
      code: T('istioctl analyze'),
      log: log.warn('chi phí: +2 hop proxy, +RAM/CPU mỗi pod, + độ phức tạp vận hành'),
    },
    () => {
      s.pkt = null;
      s.push = false;
      s.hl = ['aEnv', 'd0Env', 'd1Env'];
      s.notes = [
        ['+~1–3 ms p99 mỗi hop (2 proxy)', 'danger'],
        ['+50–100 MB RAM mỗi pod', 'danger'],
      ];
    },
  );

  const sum: Record<Feat, ReactNode> = {
    mtls: 'mTLS: Envoy hai đầu tự bắt tay bằng chứng chỉ SPIFFE do istiod cấp và xoay vòng; AuthorizationPolicy phân quyền theo danh tính, không theo IP.',
    retry: 'Retry/timeout khai báo một lần trong VirtualService, Envoy người gọi thực thi; nhớ timeout tổng và tránh retry ở nhiều tầng.',
    circuit: 'Outlier detection loại pod lỗi khỏi pool, connection pool fail fast khi quá tải: circuit breaker theo từng host, không sửa code.',
    canary: 'Chia traffic theo trọng số hoặc header ngay tại Envoy người gọi, độc lập với số replica; rollback là đổi weight.',
    observe: 'Mọi Envoy xuất RED metrics và span có nhãn nguồn/đích; app vẫn phải truyền header trace.',
  };
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>{sum[ft]}</p>
          <p>
            Kiến trúc: <b>data plane</b> (Envoy sidecar, iptables chặn mọi traffic) + <b>control plane</b> (istiod đẩy cấu hình xDS và chứng chỉ).
            Chọn tính năng khác trong Inputs. Cân nhắc chi phí; với hệ thống ít service, một thư viện tốt + ingress có thể đủ.
          </p>
        </>
      ),
      log: log.ok(`mesh: ${FEAT_NAME[ft]}`),
    },
    () => {
      s.hl = [];
      s.cfg.hl = [];
      s.reqs.hl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const AT: Record<Where, [number, number]> = {
  aApp: [84, 216],
  aEnv: [220, 216],
  net: [476, 150],
  d0Env: [732, 190],
  d0App: [872, 190],
  d1Env: [732, 314],
  d1App: [872, 314],
  istiod: [480, 72],
};
const D_TONE: Record<DSt, Tone> = { ok: 'app', bad: 'danger', slow: 'kernel', ejected: 'muted' };

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const h = (k: string) => s.hl.includes(k);
  const p = s.pkt;
  const sc = s.sidecar;
  return (
    <Stage label="Service mesh: sidecar Envoy và control plane">
      {/* Control plane */}
      <Box x={312} y={8} w={336} h={84} title="istiod (control plane)" sub="xDS: route, endpoint, chứng chỉ" tone="dns" active={h('istiod')} />
      {sc &&
        [
          [220, 150],
          [672, 172],
          [672, 296],
        ].map(([x, y], i) => <Wire key={i} from={[480, 92]} to={[x, y]} tone="dns" dashed active={s.push} />)}

      {/* Pod A */}
      <Box x={12} y={104} w={280} h={252} title="Pod frontend" sub="10.244.1.5 · sa/frontend" tone="muted" active={h('a')} />
      <Box x={24} y={150} w={120} h={90} title="app" sub="Node :8080" tone="app" active={h('aApp')} />
      <Box x={160} y={150} w={120} h={90} title="envoy" sub={sc ? ':15001 / :15006' : '(chưa có)'} tone="kernel" active={h('aEnv')} dashed={!sc} dim={!sc} />
      {sc && <Wire from={[144, 195]} to={[160, 195]} tone="kernel" active={h('aApp') && h('aEnv')} />}
      {s.ipt && (
        <>
          <Label x={26} y={268} size={13} tone="kernel">
            iptables trong netns của pod:
          </Label>
          <Label x={26} y={290} size={12} mono tone="kernel">
            ra  → 127.0.0.1:15001
          </Label>
          <Label x={26} y={310} size={12} mono tone="kernel">
            vào → :15006
          </Label>
          <Label x={26} y={330} size={12} mono tone="muted">
            uid 1337 (envoy) → bỏ qua
          </Label>
        </>
      )}

      {/* Đường mạng */}
      <Wire from={[280, 195]} to={[672, 176]} tone={s.mtls ? 'dns' : 'muted'} active={h('aEnv') && (h('d0Env') || h('d0App'))} />
      <Wire from={[280, 205]} to={[672, 300]} tone={s.mtls ? 'dns' : 'muted'} active={h('aEnv') && (h('d1Env') || h('d1App'))} dashed={s.d[1].st === 'ejected'} />
      {s.mtls && (
        <Label x={580} y={176} size={13} tone="dns" anchor="middle">
          mTLS
        </Label>
      )}
      {s.notes.map(([t, tone], i) => (
        <Label key={i} x={312} y={326 + i * 22} size={14} tone={tone}>
          {t}
        </Label>
      ))}

      {/* Pod đích */}
      {s.d.map((d, i) => {
        const y = i === 0 ? 96 : 220;
        return (
          <g key={i}>
            <Box x={660} y={y} w={288} h={116} title={`Pod ${d.name}`} sub={d.note} tone={D_TONE[d.st]} active={h(`d${i}`)} dim={d.st === 'ejected'} />
            <Box x={672} y={y + 44} w={120} h={64} title="envoy" sub={sc ? ':15006' : '(chưa có)'} tone="kernel" active={h(`d${i}Env`)} dashed={!sc} dim={!sc} />
            <Box x={808} y={y + 44} w={128} h={64} title="app" sub=":9080" tone={D_TONE[d.st]} active={h(`d${i}App`)} />
          </g>
        );
      })}

      {p && <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} caption={p.caption} />}

      <Html x={12} y={366} w={560} h={168}>
        <MiniTable title={s.reqs.title} tone="app" head={s.reqs.head} rows={s.reqs.rows} highlight={s.reqs.hl} empty="(chưa có request)" />
      </Html>
      <Html x={584} y={366} w={364} h={168}>
        <MiniTable title={s.cfg.title} tone="dns" head={s.cfg.head} rows={s.cfg.rows} highlight={s.cfg.hl} empty="(chưa có cấu hình)" />
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Service mesh giải quyết vấn đề gì?</h2>
      <p>
        Khi hệ thống có hàng chục service, phần lớn sự cố không nằm trong một service mà ở <b>giữa</b> chúng: gọi không timeout, retry bão hoà,
        không biết ai gọi ai, traffic nội bộ không mã hoá. Thư viện (Hystrix, Resilience4j, Polly, Finagle) giải quyết được nhưng phải có cho
        từng ngôn ngữ và cập nhật đồng loạt. Mesh chuyển các chức năng mạng này vào hạ tầng:
      </p>
      <table>
        <thead>
          <tr>
            <th>Nhu cầu</th>
            <th>Trong code / thư viện</th>
            <th>Trong mesh</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>mTLS, danh tính service</td>
            <td>Tự phát hành, xoay vòng cert</td>
            <td>Tự động, SPIFFE theo ServiceAccount</td>
          </tr>
          <tr>
            <td>Retry, timeout, circuit breaker</td>
            <td>Mỗi ngôn ngữ một thư viện</td>
            <td>VirtualService / DestinationRule</td>
          </tr>
          <tr>
            <td>Canary, mirror traffic</td>
            <td>Feature flag, LB riêng</td>
            <td>Trọng số / header trong route</td>
          </tr>
          <tr>
            <td>Metrics, trace giữa service</td>
            <td>Gắn instrument từng service</td>
            <td>Envoy xuất sẵn (app vẫn phải truyền header trace)</td>
          </tr>
          <tr>
            <td>Logic nghiệp vụ, fallback theo ngữ cảnh</td>
            <td>Ở đây</td>
            <td>Không làm được</td>
          </tr>
        </tbody>
      </table>

      <h2>Kiến trúc</h2>
      <ul>
        <li>
          <b>Data plane</b>: Envoy sidecar trong mỗi pod. iptables (do init container hoặc istio-cni cài) ép mọi kết nối vào/ra pod đi qua Envoy.
          Mọi chính sách được thực thi ở đây, chủ yếu ở Envoy của <b>người gọi</b> (route, retry, LB, circuit breaker) và Envoy của{' '}
          <b>người nhận</b> (mTLS, phân quyền).
        </li>
        <li>
          <b>Control plane</b>: istiod theo dõi Kubernetes (Service, Endpoint, CRD của Istio), dịch thành cấu hình Envoy, đẩy qua xDS, và làm CA cấp
          chứng chỉ. Không nằm trên đường đi của request.
        </li>
        <li>
          <b>Biến thể mới</b>: Istio <i>ambient mode</i> bỏ sidecar: một proxy L4 (ztunnel) mỗi node lo mTLS, proxy L7 (waypoint) chỉ chạy khi
          cần; Cilium dùng eBPF; gRPC "proxyless" nhận xDS trực tiếp. Mục tiêu chung: giảm chi phí sidecar.
        </li>
      </ul>
      <p className="muted">
        Giản lược trong mô phỏng: bỏ qua ingress/egress gateway, protocol sniffing, cổng 15008 (HBONE), và chi tiết LB của Envoy (mặc định least
        request).
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Bật inject cho namespace nhưng quên restart pod: pod cũ không có sidecar, STRICT mTLS chặn chúng.</li>
        <li>App gọi DB/Redis ngay khi khởi động, trước khi Envoy sẵn sàng → lỗi kết nối. Bật <code>holdApplicationUntilProxyStarts</code>.</li>
        <li>Retry ở cả code, mesh và ingress: bão retry khi sự cố. Chọn một tầng.</li>
        <li>Timeout của mesh dài hơn timeout của người gọi phía trên: retry vô ích sau khi client đã bỏ đi.</li>
        <li>Không truyền header trace trong app: trace rời rạc, tưởng mesh "không chạy".</li>
        <li>Đặt tên cổng Service sai giao thức (<code>http-</code>, <code>grpc-</code>, hoặc <code>appProtocol</code>): Envoy xử lý như TCP thuần, mất tính năng L7.</li>
        <li>Mọi sidecar nhận cấu hình của toàn cluster → tốn RAM, push chậm. Giới hạn bằng <code>Sidecar</code> resource / discovery selectors.</li>
      </ul>

      <h2>Góc senior: có nên dùng mesh?</h2>
      <ul>
        <li>
          <b>Nên</b> khi: nhiều service, nhiều ngôn ngữ, yêu cầu mTLS/zero-trust (tuân thủ), cần canary tinh, nhiều team cần chung một chuẩn quan
          sát.
        </li>
        <li>
          <b>Chưa nên</b> khi: vài service cùng ngôn ngữ (thư viện + ingress đủ), team chưa vận hành K8s vững, hệ thống cực nhạy độ trễ.
        </li>
        <li>
          Linkerd nhẹ hơn, ít tính năng hơn, dễ vận hành; Istio mạnh, nhiều cấu hình; ambient mode giảm chi phí tài nguyên.
        </li>
        <li>
          Mesh không thay thế thiết kế đúng: idempotency, fallback có nghĩa nghiệp vụ, timeout hợp lý theo SLO vẫn là việc của bạn.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Sidecar chặn traffic bằng cách nào mà app không biết?</b> iptables REDIRECT trong netns của pod: ra → 15001, vào → 15006; trừ uid của
          Envoy.
        </li>
        <li>
          <b>istiod chết thì traffic có dừng không?</b> Không; Envoy giữ cấu hình cuối. Chỉ mất khả năng cập nhật cấu hình, cấp cert mới (cert sắp hết
          hạn mới là rủi ro).
        </li>
        <li>
          <b>Circuit breaker trong mesh khác thư viện thế nào?</b> Theo từng host (outlier detection) + giới hạn pool ở Envoy người gọi; không biết
          ngữ cảnh nghiệp vụ để fallback.
        </li>
        <li>
          <b>Canary trong mesh khác K8s thuần?</b> Trọng số theo request, độc lập số replica; route theo header.
        </li>
        <li>
          <b>Chi phí của mesh?</b> Thêm 2 hop proxy mỗi lời gọi, RAM/CPU mỗi pod, độ phức tạp vận hành.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`istioctl install --set profile=demo -y && kubectl label ns shop istio-injection=enabled
kubectl get pod -n shop -o jsonpath='{range .items[*]}{.metadata.name}{" "}{.spec.containers[*].name}{"\\n"}{end}'
istioctl proxy-status
istioctl proxy-config listener deploy/frontend -n shop | head
istioctl proxy-config endpoint deploy/frontend -n shop | grep reviews   # HEALTHY / FAILED (outlier)
kubectl exec deploy/frontend -c istio-proxy -- curl -s localhost:15000/stats | grep outlier
kubectl logs deploy/frontend -c istio-proxy | tail     # access log có cờ UO/UT/UF
# PromQL: tỉ lệ lỗi theo cặp service
sum by (source_workload, destination_workload) (rate(istio_requests_total{response_code=~"5.."}[5m]))`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/mtls">mTLS</a>, <a href="#/lesson/circuit-breaker">Circuit breaker</a>,{' '}
        <a href="#/lesson/retry-backoff">Retry & backoff</a>, <a href="#/lesson/load-balancing">Load balancing</a>,{' '}
        <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'service-mesh',
  section: 'infra',
  order: 757,
  level: 'Senior',
  title: 'Service mesh & sidecar proxy',
  short: 'Service mesh',
  summary: 'Sidecar Envoy chặn mọi traffic giữa các service để thêm mTLS, retry, timeout và quan sát mà không sửa code.',
  code: [
    { name: 'mesh.yaml', lang: 'shell', source: MESH, caption: 'Cấu hình Istio: mTLS, phân quyền, retry, circuit breaker, canary' },
    { name: 'iptables.txt', lang: 'text', source: IPT, caption: 'Luật chặn traffic vào Envoy (trong netns của pod)' },
    { name: 'terminal.sh', lang: 'shell', source: TERM, caption: 'Lệnh quan sát mesh' },
  ],
  inputs: [
    {
      key: 'feature',
      label: 'Tính năng',
      type: 'select',
      options: [
        { value: 'mtls', label: 'mTLS tự động + AuthorizationPolicy' },
        { value: 'retry', label: 'Retry & timeout' },
        { value: 'circuit', label: 'Circuit breaking (outlier detection)' },
        { value: 'canary', label: 'Chia traffic canary 90/10' },
        { value: 'observe', label: 'Metrics & trace không sửa code' },
      ],
    },
  ],
  defaults: { feature: 'mtls' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'App / request' },
    { tone: 'kernel', label: 'Envoy sidecar, iptables' },
    { tone: 'dns', label: 'istiod, xDS, mTLS' },
    { tone: 'danger', label: 'Lỗi / bị chặn' },
    { tone: 'ok', label: 'Thành công' },
  ],
};

export default lesson;
