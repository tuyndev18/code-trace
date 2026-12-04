import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Slots, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Sc = 'move' | 'ndots' | 'flaky';
type Pos = 'pod' | 'node' | 'core' | 'up';
const AT: Record<Pos, [number, number]> = {
  pod: [151, 142],
  node: [415, 142],
  core: [625, 142],
  up: [842, 142],
};

interface Pkt {
  key: string;
  at: Pos;
  layers: PacketLayer[];
  hidden?: boolean;
}

interface S {
  sc: Sc;
  clock: string;
  active: string[];
  pkts: Pkt[];
  podLines: string[];
  podFoot: string[];
  pool: ('old' | 'new')[];
  coreLine: string;
  upLines: [string, string];
  nodeLocal: boolean;
  dropAtNode: boolean;
  wireOld: boolean;
  wireNew: boolean;
  oldErr: boolean;
  left: { title: string; head: string[]; rows: string[][]; hl: number[] };
  right: [string, string][];
  rightHl: number[];
}

const OLD = '10.0.1.20';
const NEW = '10.0.2.30';
const HOST = 'db.internal.shop.vn';

/* ---------------- Code ---------------- */

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'clients.go',
    source: `// clients.go: Postgres + API đối tác, chịu được việc đổi IP
package main

import (
	"database/sql"
	"net"
	"net/http"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
)

// Go không cache DNS trong process: mỗi lần dial là một lần phân giải «resolve»
func openDB() (*sql.DB, error) {
	db, err := sql.Open("pgx", "postgres://app@db.internal.shop.vn:5432/shop") «pool»
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(20) «pool»
	db.SetConnMaxLifetime(5 * time.Minute) // mặc định: sống mãi «lifetime»
	return db, nil
}

var partner = &http.Client{
	Timeout: 3 * time.Second, «timeout»
	Transport: &http.Transport{
		DialContext:     (&net.Dialer{Timeout: time.Second}).DialContext, «timeout»
		IdleConnTimeout: 60 * time.Second, // socket keep-alive cũ vẫn trỏ IP cũ «keepalive»
	},
}
`,
  },
  node: {
    file: 'clients.ts',
    source: `// clients.ts: pg Pool + undici, chịu được việc đổi IP
import { Pool } from "pg";
import { Agent, setGlobalDispatcher } from "undici";

// Node không cache DNS: mỗi kết nối mới gọi getaddrinfo (libuv threadpool) «resolve»
export const db = new Pool({
  host: "db.internal.shop.vn", port: 5432, database: "shop", «pool»
  max: 20, «pool»
  maxLifetimeSeconds: 300, // mặc định 0 = sống mãi «lifetime»
  connectionTimeoutMillis: 2000, «timeout»
});

setGlobalDispatcher(new Agent({
  connect: { timeout: 1000 }, «timeout»
  keepAliveTimeout: 10_000,
  keepAliveMaxTimeout: 60_000, // socket keep-alive không được giữ IP cũ mãi «keepalive»
}));
`,
  },
  java: {
    file: 'ClientsConfig.java',
    source: `// ClientsConfig.java: Spring Boot + HikariCP + RestClient
@Configuration
class ClientsConfig {
    static { // JVM tự cache DNS: mặc định 30s, có SecurityManager thì mãi mãi «resolve»
        Security.setProperty("networkaddress.cache.ttl", "30"); «resolve»
        Security.setProperty("networkaddress.cache.negative.ttl", "5"); «resolve»
    }

    @Bean
    DataSource dataSource() {
        HikariConfig c = new HikariConfig();
        c.setJdbcUrl("jdbc:postgresql://db.internal.shop.vn:5432/shop"); «pool»
        c.setMaximumPoolSize(20); «pool»
        c.setMaxLifetime(Duration.ofMinutes(5).toMillis()); // mặc định 30 phút «lifetime»
        c.setConnectionTimeout(2000); «timeout»
        return new HikariDataSource(c);
    }

    @Bean
    RestClient partner() {
        var cm = PoolingHttpClientConnectionManagerBuilder.create()
            .setDefaultConnectionConfig(ConnectionConfig.custom()
                .setConnectTimeout(Timeout.ofSeconds(1)) «timeout»
                .setTimeToLive(TimeValue.ofSeconds(60)).build()) // keep-alive có hạn «keepalive»
            .build();
        var http = HttpClients.custom().setConnectionManager(cm).build();
        return RestClient.builder().baseUrl("https://api.partner.com")
            .requestFactory(new HttpComponentsClientHttpRequestFactory(http)).build();
    }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: Npgsql + HttpClient, chịu được việc đổi IP
var builder = WebApplication.CreateBuilder(args);

// .NET không cache DNS trong process; thứ giữ IP cũ là kết nối sống lâu «resolve»
builder.Services.AddNpgsqlDataSource(
    "Host=db.internal.shop.vn;Database=shop;Username=app;" + «pool»
    "Maximum Pool Size=20;" + «pool»
    "Connection Lifetime=300;" + // mặc định 0 = sống mãi «lifetime»
    "Timeout=2"); «timeout»

builder.Services.AddHttpClient("partner", c => c.BaseAddress = new Uri("https://api.partner.com"))
    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
    {
        ConnectTimeout = TimeSpan.FromSeconds(1), «timeout»
        PooledConnectionLifetime = TimeSpan.FromMinutes(1), // bắt buộc để thấy DNS mới «keepalive»
    });

var app = builder.Build();
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: sqlx + reqwest, chịu được việc đổi IP
use std::time::Duration;
use sqlx::postgres::PgPoolOptions;

// tokio gọi getaddrinfo mỗi lần dial, không tự cache DNS «resolve»
async fn clients() -> anyhow::Result<(sqlx::PgPool, reqwest::Client)> {
    let db = PgPoolOptions::new()
        .max_connections(20) «pool»
        .max_lifetime(Duration::from_secs(300)) // mặc định 30 phút «lifetime»
        .acquire_timeout(Duration::from_secs(2)) «timeout»
        .connect("postgres://app@db.internal.shop.vn:5432/shop") «pool»
        .await?;
    let partner = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(1)) «timeout»
        .pool_idle_timeout(Duration::from_secs(60)) // keep-alive không giữ IP cũ mãi «keepalive»
        .build()?;
    Ok((db, partner))
}
`,
  },
};

const YAML = `# resolv.conf mặc định của pod trong namespace shop:
#   nameserver 10.96.0.10
#   search shop.svc.cluster.local svc.cluster.local cluster.local
#          ap-southeast-1.compute.internal
#   options ndots:5
apiVersion: apps/v1
kind: Deployment
metadata:
  name: checkout
  namespace: shop
spec:
  template:
    spec:
      dnsPolicy: ClusterFirst
      dnsConfig:
        options:
          - name: ndots
            value: "2"                 # tên có từ 2 dấu chấm được hỏi thẳng
          - name: single-request-reopen # glibc: A và AAAA đi trên 2 socket
          - name: timeout
            value: "2"                 # glibc mặc định chờ 5 giây
      containers:
        - name: app
          image: registry.shop.vn/checkout:4.12.0
          env:
            - name: PARTNER_URL
              value: "https://api.partner.com/v1/rates"
            - name: DB_HOST
              value: "db.internal.shop.vn"
`;

const SH = `# 1) Mỗi tầng đang trả gì, TTL còn bao lâu?
aws route53 test-dns-answer --hosted-zone-id Z0SHOP --record-name db.internal.shop.vn --record-type A
dig +noall +answer db.internal.shop.vn @169.254.169.253   # resolver của VPC: TTL đếm ngược
kubectl exec deploy/checkout -- getent hosts db.internal.shop.vn  # đúng đường app dùng
# 2) Ai còn nối tới IP cũ?
ss -tn state established dst 10.0.1.20 | wc -l
psql -h 10.0.1.20 -c "SELECT client_addr, count(*) FROM pg_stat_activity GROUP BY 1"
# 3) Một tên thành bao nhiêu truy vấn? (CoreDNS cần bật plugin log)
kubectl exec deploy/checkout -- cat /etc/resolv.conf
kubectl -n kube-system logs -l k8s-app=kube-dns | grep -c 'api.partner.com.*NXDOMAIN'
# 4) Timeout 5 giây chập chờn
conntrack -S | grep -o 'insert_failed=[0-9]*'
kubectl -n kube-system get ds node-local-dns
`;

const lineOf = (src: string, needle: string) => {
  const i = src.split('\n').findIndex((l) => l.includes(needle));
  if (i < 0) throw new Error(`không thấy dòng: ${needle}`);
  return i + 1;
};
const Y = (needle: string, n = 1) => {
  const a = lineOf(YAML, needle);
  return `pod-dns.yaml:${a}${n > 1 ? `-${a + n - 1}` : ''}`;
};
const C = (needle: string, n = 1) => {
  const a = lineOf(SH, needle);
  return `check.sh:${a}${n > 1 ? `-${a + n - 1}` : ''}`;
};

/* ---------------- Mô phỏng ---------------- */

const hhmmss = (sec: number) => {
  const t = ((sec % 86400) + 86400) % 86400;
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
};
const T0 = 22 * 3600; // giờ G: 22:00:00
const dur = (sec: number) => (sec < 120 ? `${sec} giây` : sec < 7200 ? `${Math.round(sec / 60)} phút` : `${(sec / 3600).toFixed(1)} giờ`);

const dnsQ = (name: string): PacketLayer[] => ['UDP 53', { text: `DNS A? ${name}`, tone: 'dns' }];
const dnsA = (txt: string, tone: Tone = 'dns'): PacketLayer[] => ['UDP 53', { text: txt, tone }];

function build(inputs: Record<string, unknown>) {
  const sc = (['move', 'ndots', 'flaky'].includes(String(inputs.sc)) ? inputs.sc : 'move') as Sc;
  const ttl = [60, 300, 3600].includes(Number(inputs.ttl)) ? Number(inputs.ttl) : 300;
  const fix = Boolean(inputs.fix);

  const init: S = {
    sc,
    clock: sc === 'move' ? '21:00:00' : '19:30:00',
    active: [],
    pkts: [],
    podLines: [],
    podFoot: [],
    pool: ['old', 'old', 'old', 'old', 'old'],
    coreLine: 'cache trống',
    upLines: ['', ''],
    nodeLocal: false,
    dropAtNode: false,
    wireOld: sc === 'move',
    wireNew: false,
    oldErr: false,
    left: { title: '', head: [], rows: [], hl: [] },
    right: [],
    rightHl: [],
  };
  if (sc === 'move') {
    init.podLines = ['cache JVM: 10.0.1.20 · 30s', 'connect → db.internal.shop.vn'];
    init.coreLine = `cache ${OLD} · ≤30s`;
    init.upLines = [`gốc R53: ${OLD}`, `cache ${OLD} · ${ttl}s`];
  } else if (sc === 'ndots') {
    init.podLines = ['search shop.svc.cluster.local', '  svc.cluster.local cluster.local', 'options ndots:5'];
    init.podFoot = ['GET https://api.partner.com', '300 req/s · 50 kết nối mới/s'];
    init.upLines = ['VPC resolver .2', 'hỏi tiếp ra Internet'];
  } else {
    init.podLines = ['glibc: timeout 5s, attempts 2', 'A + AAAA song song, 1 socket'];
    init.podFoot = ['getaddrinfo("api.partner.com")', '~2.000 lần/giây trên node'];
    init.coreLine = '2 pod · cache 30s';
    init.upLines = ['VPC resolver .2', 'Internet DNS'];
  }

  const r = recorder<S>(init);
  const s = r.state;
  const P = (key: string, at: Pos, layers: PacketLayer[]) => {
    s.pkts = [{ key, at, layers }];
  };
  const hide = () => {
    s.pkts = s.pkts.map((p) => ({ ...p, hidden: true }));
  };

  /* ---------- Phần chung ---------- */
  r.step(
    {
      title: 'Một cái tên, nhiều tầng nhớ',
      note: (
        <>
          <p>
            Code của bạn chỉ viết <code>{sc === 'move' ? HOST : 'api.partner.com'}</code>. Giữa cái tên đó và một địa chỉ IP có tới năm tầng có
            thể <b>nhớ</b> câu trả lời: DNS gốc (authoritative, ở đây là Route 53), resolver của VPC, CoreDNS trong cluster, cache trong runtime
            (JVM) và cuối cùng là <b>connection pool</b>, thứ giữ cả socket đã mở tới IP cũ.
          </p>
          <p>
            Ở máy dev, mọi tầng này gần như vô hình. Ở production, chúng quyết định việc đổi IP mất 1 phút hay 3 giờ, và việc một lần phân giải
            tốn 1 gói hay 10 gói.
          </p>
        </>
      ),
      code: 'client:@resolve',
      log: log.os(sc === 'move' ? `${HOST} A ${OLD} TTL ${ttl}` : 'nameserver 10.96.0.10 · ndots:5'),
    },
    () => {
      s.active = ['pod'];
      s.left =
        sc === 'move'
          ? {
              title: 'Cache các tầng',
              head: ['Tầng', 'Đang trả', 'Còn hạn'],
              rows: [
                ['Route 53 (gốc)', OLD, `TTL ${ttl}s`],
                ['Resolver VPC', OLD, `≤ ${ttl}s`],
                ['CoreDNS', OLD, '≤ 30s'],
                ['JVM InetAddress', OLD, '≤ 30s'],
                ['Pool (20 kết nối)', `20 × ${OLD}`, 'tới khi đóng'],
              ],
              hl: [],
            }
          : sc === 'ndots'
            ? { title: 'Truy vấn cho 1 lần phân giải', head: ['#', 'Tên được hỏi', 'Kết quả'], rows: [], hl: [] }
            : { title: 'Gói DNS rời pod', head: ['Gói', 'Nguồn → đích', 'Số phận'], rows: [], hl: [] };
      s.right =
        sc === 'move'
          ? [
              ['Kết nối tới DB mới', '0 / 20'],
              ['Lỗi ghi (read-only)', '0 / phút'],
              ['Tổng thời gian chuyển', '?'],
            ]
          : sc === 'ndots'
            ? [
                ['Truy vấn / lần phân giải', '?'],
                ['Tỉ lệ NXDOMAIN', '?'],
                ['QPS vào CoreDNS', '?'],
              ]
            : [
                ['p50 request', '38 ms'],
                ['p99 request', '?'],
                ['conntrack insert_failed', '?'],
              ];
    },
  );
  r.step(
    {
      title: 'Đường đi của một lần phân giải',
      note: (
        <>
          <p>
            Pod gửi gói UDP tới <code>10.96.0.10</code>, ClusterIP của dịch vụ <code>kube-dns</code>. Trên node, iptables của kube-proxy{' '}
            <b>DNAT</b> địa chỉ đó sang IP của một pod CoreDNS và ghi một dòng conntrack. CoreDNS tự trả lời tên <code>*.cluster.local</code>,
            còn lại thì hỏi tiếp resolver của VPC (<code>10.0.0.2</code>), nơi tra Route 53 hoặc Internet.
          </p>
          <p className="muted">
            Mỗi tầng có cache riêng với luật hết hạn riêng. Không tầng nào được báo khi bản ghi gốc đổi: chúng chỉ hỏi lại khi hết hạn.
          </p>
        </>
      ),
      code: Y('nameserver 10.96.0.10', 5),
      log: log.net('pod → 10.96.0.10:53 (DNAT) → CoreDNS → 10.0.0.2'),
    },
    () => {
      s.active = ['node', 'core'];
      P('q0', 'core', dnsQ(sc === 'move' ? 'db.internal…' : 'api.partner.com'));
    },
  );

  /* ---------- Kịch bản 1: đổi IP ---------- */
  if (sc === 'move') {
    const eff = fix ? 60 : ttl;
    const tDns = eff + 60; // resolver + CoreDNS 30s + JVM 30s, trường hợp xấu nhất
    r.step(
      {
        title: 'Kế hoạch: chuyển Postgres sang máy mới',
        note: (
          <>
            <p>
              Đội DB đã dựng instance mới <code>{NEW}</code>, đồng bộ bằng logical replication. Kế hoạch cutover lúc 22:00: chuyển DB cũ sang
              read-only, chờ replication bắt kịp, rồi đổi bản ghi <code>{HOST}</code> từ <code>{OLD}</code> sang <code>{NEW}</code>.
            </p>
            <p>
              Hai mươi kết nối trong pool của mỗi pod đang mở tới <code>{OLD}</code>. Bản ghi có TTL <b>{ttl} giây</b>.
            </p>
          </>
        ),
        code: 'client:@pool',
        log: log.app(`pool: 20 kết nối → ${OLD}:5432`),
      },
      () => {
        hide();
        s.active = ['pod', 'tA'];
        s.clock = '21:00:00';
      },
    );
    if (fix) {
      r.step(
        {
          title: ttl > 60 ? `Hôm trước: hạ TTL ${ttl}s → 60s` : 'TTL đã là 60 giây',
          note:
            ttl > 60 ? (
              <>
                <p>
                  Hạ TTL phải làm <b>trước</b> ít nhất một chu kỳ TTL cũ ({dur(ttl)}): các resolver đang giữ bản ghi với TTL {ttl}s chỉ thấy TTL
                  mới khi bản cũ hết hạn. Hạ TTL đúng lúc đổi IP thì đã muộn.
                </p>
                <p className="muted">TTL 60s nghĩa là resolver hỏi lại Route 53 nhiều hơn, nhưng vài nghìn truy vấn mỗi giờ là rẻ.</p>
              </>
            ) : (
              <p>
                Bản ghi nội bộ đã đặt TTL 60s từ đầu. Không cần chuẩn bị gì thêm ở tầng DNS. Phần còn lại là các tầng <b>không</b> nhìn TTL.
              </p>
            ),
          code: C('aws route53'),
          log: log.ok(`${HOST} TTL ${ttl} → 60`),
        },
        () => {
          s.clock = ttl > 60 ? '21:00 (T−1 ngày)' : '21:00:00';
          s.upLines = [`gốc R53: ${OLD}`, 'cache · TTL 60s'];
          s.left.rows[0][2] = 'TTL 60s';
          s.left.rows[1][2] = '≤ 60s';
          s.left.hl = [0, 1];
        },
      );
    } else {
      r.step(
        {
          title: `Giữ nguyên TTL ${ttl} giây`,
          note: (
            <p>
              Không ai hạ TTL trước. {ttl >= 3600 ? 'Một giờ là TTL mặc định của nhiều bản ghi tạo bằng tay.' : 'Năm phút nghe có vẻ ngắn.'}{' '}
              Nhưng TTL chỉ là thời gian <b>tối đa một tầng được nhớ</b>; mỗi tầng phía sau lại cộng thêm phần nhớ của riêng nó.
            </p>
          ),
          code: C('aws route53'),
          log: log.warn(`${HOST} TTL ${ttl} (không đổi)`),
        },
        () => {
          s.left.hl = [0];
        },
      );
    }
    r.step(
      {
        title: 'Một giây trước giờ G: mọi tầng vừa nạp IP cũ',
        note: (
          <p>
            Trường hợp xấu nhất: lúc 21:59:59 resolver VPC vừa hỏi lại Route 53 và nạp <code>{OLD}</code> với TTL đầy {eff}s. Nó sẽ không hỏi lại
            trước <b>{hhmmss(T0 - 1 + eff)}</b>, dù bản ghi gốc đổi một giây sau đó.
          </p>
        ),
        code: C('dig +noall'),
        log: log.os(`resolver: ${HOST} → ${OLD} (TTL ${eff})`),
      },
      () => {
        s.clock = '21:59:59';
        s.active = ['up'];
        P('q1', 'up', dnsA(`A ${OLD} TTL ${eff}`));
        s.left.hl = [1];
      },
    );
    r.step(
      {
        title: '22:00: DB cũ read-only, đổi bản ghi trên Route 53',
        note: (
          <>
            <p>
              <code>ALTER SYSTEM SET default_transaction_read_only = on</code> trên DB cũ, chờ replication lag về 0, rồi đổi bản ghi A. Route 53
              trả <code>{NEW}</code> ngay lập tức, nhưng <b>chỉ cho ai hỏi nó</b>.
            </p>
            <p className="muted">Đặt DB cũ read-only là để client nào lỡ ghi vào nhận lỗi rõ ràng, thay vì ghi vào một DB sắp bị bỏ.</p>
          </>
        ),
        code: C('aws route53'),
        log: log.ok(`Route 53: ${HOST} A ${NEW}`),
      },
      () => {
        s.clock = '22:00:00';
        s.upLines = [`gốc R53: ${NEW}`, `cache ${OLD} · ${eff - 1}s`];
        s.left.rows[0][1] = NEW;
        s.left.hl = [0];
        s.active = ['up', 'tA'];
        s.oldErr = true;
        hide();
      },
    );
    r.step(
      {
        title: 'Pod hỏi lại: CoreDNS vẫn trả IP cũ',
        note: (
          <p>
            Một kết nối hỏng, pool mở kết nối mới nên phải phân giải lại. CoreDNS còn bản cũ trong cache (Corefile mặc định{' '}
            <code>cache 30</code>: nhớ tối đa 30 giây) và trả luôn, không hỏi ai.
          </p>
        ),
        code: 'client:@pool',
        log: log.os(`CoreDNS cache hit: ${HOST} → ${OLD}`),
      },
      () => {
        s.clock = '22:00:05';
        s.active = ['pod', 'core'];
        P('q2', 'core', dnsA(`A ${OLD} (cache)`));
        s.left.hl = [2];
      },
    );
    r.step(
      {
        title: 'CoreDNS hết hạn, hỏi resolver VPC: vẫn IP cũ',
        note: (
          <p>
            30 giây sau CoreDNS hỏi lên resolver của VPC. Resolver còn <b>{eff - 31} giây</b> trên bản ghi cũ nên trả <code>{OLD}</code>, và
            CoreDNS lại nhớ nó thêm tối đa 30 giây. Đây là lý do thời gian chuyển thực tế dài hơn TTL: các tầng nối tiếp nhau.
          </p>
        ),
        code: C('dig +noall'),
        log: log.os(`resolver: ${HOST} → ${OLD} (còn ${eff - 31}s)`),
      },
      () => {
        s.clock = '22:00:30';
        s.active = ['core', 'up'];
        P('q3', 'up', dnsA(`A ${OLD} TTL ${eff - 31}`));
        s.upLines = [`gốc R53: ${NEW}`, `cache ${OLD} · ${eff - 31}s`];
        s.left.hl = [1];
      },
    );
    r.step(
      {
        title: 'Kết nối mới vẫn tới DB cũ: lỗi ghi',
        note: (
          <>
            <p>
              Kết nối mở tới <code>{OLD}</code>. Câu <code>INSERT INTO orders</code> nhận{' '}
              <code>ERROR: cannot execute INSERT in a read-only transaction (SQLSTATE 25006)</code>. Người dùng thấy đặt hàng thất bại.
            </p>
            <p className="muted">
              Nếu không đặt DB cũ read-only, lỗi còn tệ hơn: đơn hàng được ghi thành công vào DB sắp bỏ, và biến mất khi tắt máy.
            </p>
          </>
        ),
        code: 'client:@pool',
        log: log.warn('ERROR 25006: cannot execute INSERT in a read-only transaction'),
      },
      () => {
        s.clock = '22:00:31';
        s.active = ['pod', 'tA'];
        hide();
        s.right = [
          ['Kết nối tới DB mới', '0 / 20'],
          ['Lỗi ghi (read-only)', '~140 / phút'],
          ['Tổng thời gian chuyển', '?'],
        ];
        s.rightHl = [1];
      },
    );
    r.step(
      {
        title: 'JVM nhớ thêm 30 giây nữa',
        note: (
          <>
            <p>
              Ứng dụng Java có thêm một tầng: <code>InetAddress</code> cache theo <code>networkaddress.cache.ttl</code> (mặc định 30 giây; nếu bật
              SecurityManager thì là <b>mãi mãi</b>). Dù CoreDNS đã có IP mới, JVM vẫn trả IP cũ cho tới khi mục của nó hết hạn.
            </p>
            <p className="muted">
              Go, Node.js, .NET, Rust không cache trong process, nhưng host có thể có nscd hoặc systemd-resolved. Xem code: tầng này nằm ở dòng
              được tô.
            </p>
          </>
        ),
        code: 'client:@resolve',
        log: log.os('JVM InetAddress cache: thêm ≤ 30s'),
      },
      () => {
        s.active = ['pod'];
        s.left.hl = [3];
        s.rightHl = [];
      },
    );
    r.step(
      {
        title: `${hhmmss(T0 + tDns)}: mọi tầng DNS đã trỏ IP mới`,
        note: (
          <p>
            Trường hợp xấu nhất cho DNS là: TTL ở resolver ({eff}s) + CoreDNS (30s) + JVM (30s) = <b>{dur(tDns)}</b>. Từ đây mọi lần phân giải
            đều trả <code>{NEW}</code>.{' '}
            {fix ? 'Nhờ hạ TTL trước, phần này rất ngắn.' : ttl >= 3600 ? 'Với TTL 1 giờ, cả giờ đó các kết nối mới vẫn đi nhầm.' : ''}
          </p>
        ),
        code: C('getent hosts'),
        log: log.ok(`${HOST} → ${NEW} ở mọi tầng`),
      },
      () => {
        s.clock = hhmmss(T0 + tDns);
        s.active = ['up', 'core'];
        P('q4', 'up', dnsA(`A ${NEW}`, 'ok'));
        s.upLines = [`gốc R53: ${NEW}`, `cache ${NEW} · ${eff}s`];
        s.coreLine = `cache ${NEW} · ≤30s`;
        s.podLines = [`cache JVM: ${NEW} · 30s`, 'connect → db.internal.shop.vn'];
        for (let i = 1; i <= 3; i++) s.left.rows[i][1] = NEW;
        s.left.hl = [1, 2, 3];
      },
    );
    r.step(
      {
        title: 'Kết nối mới đi đúng DB mới',
        note: <p>Kết nối mở từ giờ đi tới <code>{NEW}</code> và ghi thành công. Nhưng nhìn pool: phần lớn kết nối vẫn trỏ IP cũ.</p>,
        code: 'client:@pool',
        log: log.ok(`connect ${NEW}:5432 OK`),
      },
      () => {
        hide();
        s.active = ['pod', 'tB'];
        s.wireNew = true;
        s.pool = ['new', 'old', 'old', 'old', 'old'];
        s.left.rows[4][1] = `16 cũ · 4 mới`;
        s.left.hl = [4];
        s.right[0][1] = '4 / 20';
        s.rightHl = [0];
      },
    );
    r.step(
      {
        title: 'Socket đã mở không bao giờ hỏi lại DNS',
        note: (
          <>
            <p>
              DNS chỉ được dùng <b>lúc dial</b>. Kết nối TCP đã mở gắn chặt với cặp IP:cổng hai đầu; đổi bản ghi DNS không làm gì nó. Pool tái
              sử dụng kết nối cũ cho tới khi nó bị đóng: lỗi, idle timeout, hoặc hết <b>max lifetime</b>.
            </p>
            <p>
              Mặc định: HikariCP 30 phút, sqlx 30 phút; Go <code>database/sql</code>, node-postgres và Npgsql thì <b>không giới hạn</b>.
            </p>
          </>
        ),
        code: 'client:@lifetime',
        log: log.warn(`16 kết nối vẫn ESTABLISHED tới ${OLD}`),
      },
      () => {
        s.active = ['pod', 'tA'];
        s.rightHl = [];
      },
    );
    if (fix) {
      r.step(
        {
          title: 'Max lifetime 5 phút: pool tự thay dần',
          note: (
            <p>
              Với <code>maxLifetime = 5 phút</code>, mỗi kết nối bị đóng khi đủ tuổi (Hikari cộng ngẫu nhiên vài giây để không đóng cùng lúc) và
              kết nối thay thế được dial lại, tức phân giải lại, tới IP mới. Không cần restart, không có đợt lỗi hàng loạt.
            </p>
          ),
          code: 'client:@lifetime',
          log: log.ok('pool: retire 10 kết nối cũ, mở 10 kết nối mới'),
        },
        () => {
          s.clock = hhmmss(T0 + tDns + 150);
          s.pool = ['new', 'new', 'new', 'old', 'old'];
          s.left.rows[4][1] = '6 cũ · 14 mới';
          s.right = [
            ['Kết nối tới DB mới', '14 / 20'],
            ['Lỗi ghi (read-only)', '~30 / phút'],
            ['Tổng thời gian chuyển', '?'],
          ];
          s.rightHl = [0, 1];
        },
      );
      r.step(
        {
          title: '100% kết nối đã sang DB mới',
          note: (
            <p>
              Sau tối đa {dur(tDns + 300)} kể từ lúc đổi bản ghi, không còn kết nối nào tới <code>{OLD}</code>. Con số này tính được trước, nên
              có thể ghi vào runbook: <b>TTL + cache CoreDNS + cache runtime + max lifetime</b>.
            </p>
          ),
          code: C('ss -tn state', 2),
          log: log.ok(`ss: 0 kết nối tới ${OLD}`),
        },
        () => {
          s.clock = hhmmss(T0 + tDns + 300);
          s.pool = ['new', 'new', 'new', 'new', 'new'];
          s.wireOld = false;
          s.left.rows[4][1] = `20 × ${NEW}`;
          s.right = [
            ['Kết nối tới DB mới', '20 / 20'],
            ['Lỗi ghi (read-only)', '0 / phút'],
            ['Tổng thời gian chuyển', dur(tDns + 300)],
          ];
          s.rightHl = [0, 2];
        },
      );
    } else {
      r.step(
        {
          title: 'Một giờ sau: vẫn còn kết nối cũ',
          note: (
            <>
              <p>
                23:00, pool của pod Go/Node vẫn giữ 12 kết nối tới DB cũ vì không có max lifetime. Kết nối chỉ bị thay khi nó lỗi, nên cứ vài
                giây lại có một request đặt hàng thất bại. Dashboard nhìn như "lỗi lác đác", rất khó đoán ra là do DNS.
              </p>
            </>
          ),
          code: 'client:@lifetime',
          log: log.warn(`23:00 còn 12/20 kết nối → ${OLD}`),
        },
        () => {
          s.clock = '23:00:00';
          s.pool = ['new', 'new', 'old', 'old', 'old'];
          s.left.rows[4][1] = '12 cũ · 8 mới';
          s.right = [
            ['Kết nối tới DB mới', '8 / 20'],
            ['Lỗi ghi (read-only)', '~40 / phút'],
            ['Tổng thời gian chuyển', '> 1 giờ'],
          ];
          s.rightHl = [1];
        },
      );
      r.step(
        {
          title: 'Chữa cháy: rollout restart',
          note: (
            <p>
              Ai đó chạy <code>kubectl rollout restart deploy/checkout</code>: pod mới, pool mới, kết nối mới tới <code>{NEW}</code>. Sự cố kết
              thúc lúc 23:05, sau 65 phút đơn hàng lỗi rải rác. Lần sau: đặt max lifetime và hạ TTL trước (bật "Áp dụng cách sửa").
            </p>
          ),
          code: C('ss -tn state', 2),
          log: log.ok('rollout restart: 20/20 kết nối → DB mới'),
        },
        () => {
          s.clock = '23:05:00';
          s.pool = ['new', 'new', 'new', 'new', 'new'];
          s.wireOld = false;
          s.left.rows[4][1] = `20 × ${NEW}`;
          s.right = [
            ['Kết nối tới DB mới', '20 / 20'],
            ['Lỗi ghi (read-only)', '0 / phút'],
            ['Tổng thời gian chuyển', '65 phút'],
          ];
          s.rightHl = [2];
        },
      );
    }
    r.step(
      {
        title: 'HTTP keep-alive mắc đúng bệnh đó',
        note: (
          <>
            <p>
              Gọi API đối tác cũng thế: HTTP client giữ socket keep-alive tới IP cũ. Khi đối tác đổi IP (chuyển CDN, failover region), socket cũ
              vẫn chạy tới khi server cũ đóng nó. .NET <code>HttpClient</code> sống cả vòng đời app là ví dụ kinh điển: phải đặt{' '}
              <code>PooledConnectionLifetime</code>.
            </p>
          </>
        ),
        code: 'client:@keepalive',
        log: log.app('keep-alive: tuổi tối đa 60s'),
      },
      () => {
        s.active = ['pod'];
        s.rightHl = [];
        s.left.hl = [];
      },
    );
    r.step(
      {
        title: 'Chỉ tắt DB cũ khi không còn ai nối vào',
        note: (
          <p>
            Đừng tắt máy cũ theo giờ trên kế hoạch; tắt theo <b>bằng chứng</b>: <code>pg_stat_activity</code> trên DB cũ không còn client ứng
            dụng, và <code>ss</code> trên các node không còn kết nối tới <code>{OLD}</code>. Giữ máy cũ read-only thêm vài giờ rẻ hơn nhiều so với
            mất đơn hàng.
          </p>
        ),
        code: C('ss -tn state', 2),
        log: log.ok('pg_stat_activity (DB cũ): 0 client app'),
      },
      () => {
        s.active = ['tA'];
        s.oldErr = false;
      },
    );
  }

  /* ---------- Kịch bản 2: ndots ---------- */
  if (sc === 'ndots') {
    const search = ['shop.svc.cluster.local', 'svc.cluster.local', 'cluster.local', 'ap-southeast-1.compute.internal'];
    r.step(
      {
        title: 'Pod gọi API đối tác',
        note: (
          <p>
            Service <code>checkout</code> gọi <code>https://api.partner.com/v1/rates</code> 300 lần mỗi giây, khoảng 50 lần mỗi giây phải mở kết
            nối mới, tức 50 lần phân giải tên. Nhìn <code>/etc/resolv.conf</code> trong pod: có danh sách <code>search</code> và{' '}
            <code>ndots:5</code>.
          </p>
        ),
        code: Y('nameserver 10.96.0.10', 5),
        log: log.app('GET https://api.partner.com/v1/rates'),
      },
      () => {
        hide();
        s.active = ['pod'];
      },
    );
    r.step(
      {
        title: 'ndots:5: tên ít dấu chấm bị coi là tên "ngắn"',
        note: (
          <>
            <p>
              Luật của resolver: tên có <b>ít hơn ndots</b> dấu chấm thì thử ghép lần lượt với từng search domain trước, cuối cùng mới hỏi tên
              nguyên văn. <code>api.partner.com</code> có 2 dấu chấm, nhỏ hơn 5.
            </p>
            <p className="muted">
              Kubernetes chọn ndots:5 để tên như <code>postgres</code> hay <code>postgres.data</code> tự thành{' '}
              <code>postgres.data.svc.cluster.local</code>. Cái giá là tên bên ngoài bị thử sai trước.
            </p>
          </>
        ),
        code: Y('options ndots:5'),
        log: log.os('api.partner.com: 2 dấu chấm < ndots 5 → thử search trước'),
      },
      () => {
        s.active = ['pod'];
        s.podLines = ['search shop.svc.cluster.local', '  svc.cluster.local cluster.local', 'options ndots:5  ← 2 < 5'];
      },
    );
    search.forEach((dom, i) => {
      const external = dom.endsWith('internal');
      r.step(
        {
          title: `Truy vấn ${i + 1}: api.partner.com.${dom.split('.')[0]}…`,
          note:
            i === 0 ? (
              <p>
                Tên đầu tiên được hỏi là <code>api.partner.com.shop.svc.cluster.local</code>. CoreDNS là nơi quản lý <code>cluster.local</code> nên
                trả lời ngay: <b>NXDOMAIN</b> (không có tên này). Nhanh, nhưng vẫn là một vòng gói tin qua conntrack của node.
              </p>
            ) : external ? (
              <p>
                Search domain cuối do node trên AWS thêm vào. CoreDNS không quản lý zone này nên <b>chuyển tiếp</b> lên resolver VPC, chờ thêm
                1–2 ms để nhận NXDOMAIN. Truy vấn sai này còn tốn cả quota của resolver VPC (1.024 gói/giây cho mỗi ENI).
              </p>
            ) : (
              <p>
                Tiếp tục với <code>api.partner.com.{dom}</code>: lại NXDOMAIN. Mỗi lần là một gói đi, một gói về, một dòng conntrack.
              </p>
            ),
          code: Y('search shop.svc', 2),
          log: log.warn(`api.partner.com.${dom} → NXDOMAIN`),
        },
        () => {
          s.active = external ? ['core', 'up'] : ['core'];
          P(`n${i}`, external ? 'up' : 'core', dnsA('NXDOMAIN', 'danger'));
          s.left.rows.push([String(i + 1), `api.partner.com.${dom}`, 'NXDOMAIN']);
          s.left.hl = [i];
        },
      );
    });
    r.step(
      {
        title: 'Truy vấn 5: tên nguyên văn, cuối cùng cũng đúng',
        note: (
          <p>
            Hết search list, resolver mới hỏi <code>api.partner.com.</code> (dấu chấm cuối = tên tuyệt đối). CoreDNS chuyển lên resolver VPC,
            nhận <code>203.0.113.50</code>. Bốn truy vấn trước là công cốc.
          </p>
        ),
        code: Y('PARTNER_URL', 2),
        log: log.ok('api.partner.com → 203.0.113.50'),
      },
      () => {
        s.active = ['core', 'up', 'tA'];
        P('n4', 'up', dnsA('A 203.0.113.50', 'ok'));
        s.left.rows.push(['5', 'api.partner.com.', '203.0.113.50']);
        s.left.hl = [4];
        s.wireNew = false;
        s.wireOld = true;
      },
    );
    r.step(
      {
        title: 'Nhân đôi: A và AAAA',
        note: (
          <p>
            <code>getaddrinfo</code> với <code>AF_UNSPEC</code> hỏi cả IPv4 (A) và IPv6 (AAAA) cho <b>mỗi</b> tên thử. Vậy một lần phân giải là{' '}
            <b>10 truy vấn</b>, 8 trong đó trả NXDOMAIN. Trên Alpine (musl) còn tệ hơn: musl gửi song song tới mọi nameserver.
          </p>
        ),
        code: Y('options ndots:5'),
        log: log.warn('1 lần phân giải = 10 truy vấn, 8 NXDOMAIN'),
      },
      () => {
        hide();
        s.active = ['pod'];
        s.left = { ...s.left, head: ['#', 'Tên được hỏi (A + AAAA)', 'Kết quả'], hl: [0, 1, 2, 3] };
        s.right = [
          ['Truy vấn / lần phân giải', '10'],
          ['Tỉ lệ NXDOMAIN', '80%'],
          ['QPS vào CoreDNS', '?'],
        ];
        s.rightHl = [0, 1];
      },
    );
    r.step(
      {
        title: 'Tính tải: 20.000 truy vấn mỗi giây',
        note: (
          <p>
            50 lần phân giải/giây × 10 truy vấn = 500 truy vấn/giây cho <b>một</b> pod. Deployment có 40 pod: <b>20.000 QPS</b> đổ vào 2 pod
            CoreDNS, trong đó 16.000 là câu hỏi biết trước là sai. Thêm vào đó là 20.000 dòng conntrack UDP mới mỗi giây trên các node.
          </p>
        ),
        code: C('grep -c', 1),
        log: log.warn('CoreDNS: 20k QPS, 80% NXDOMAIN'),
      },
      () => {
        s.active = ['core'];
        s.coreLine = '20k QPS · CPU 85%';
        s.right[2][1] = '20.000';
        s.rightHl = [2];
      },
    );
    r.step(
      {
        title: 'Negative cache: NXDOMAIN cũng được nhớ',
        note: (
          <>
            <p>
              CoreDNS cache cả câu trả lời "không có" (negative cache). Nhờ vậy truy vấn ra resolver VPC giảm, nhưng gói pod → CoreDNS thì vẫn
              đủ 10.
            </p>
            <p>
              Bẫy ngược lại: nếu app hỏi <code>payment-v2.shop.svc.cluster.local</code> <b>trước khi</b> Service đó được tạo, câu trả lời
              NXDOMAIN được nhớ thêm tới 30 giây (hoặc theo TTL tối thiểu trong SOA với zone ngoài). Deploy xong vẫn "không tìm thấy host".
            </p>
          </>
        ),
        code: 'client:@resolve',
        log: log.os('negative cache: NXDOMAIN giữ ≤ 30s'),
      },
      () => {
        s.active = ['core'];
        s.coreLine = 'cache: 4 NXDOMAIN';
        s.rightHl = [];
      },
    );
    if (fix) {
      r.step(
        {
          title: 'Sửa: ndots:2 trong dnsConfig',
          note: (
            <>
              <p>
                Đặt <code>ndots: 2</code> cho pod: tên có từ 2 dấu chấm được hỏi nguyên văn trước tiên. Cách khác là viết FQDN có dấu chấm cuối (
                <code>api.partner.com.</code>), nhưng một số server và chứng chỉ TLS không chấp nhận Host có dấu chấm cuối, nên chỉnh ndots an toàn
                hơn.
              </p>
            </>
          ),
          code: Y('dnsConfig:', 4),
          log: log.ok('dnsConfig: ndots 2'),
        },
        () => {
          s.active = ['pod'];
          s.podLines = ['search shop.svc.cluster.local', '  svc.cluster.local cluster.local', 'options ndots:2'];
        },
      );
      r.step(
        {
          title: 'Chạy lại: 2 truy vấn, không NXDOMAIN',
          note: (
            <p>
              <code>api.partner.com</code> có 2 dấu chấm ≥ ndots 2, nên được hỏi thẳng: một A và một AAAA. QPS vào CoreDNS giảm từ 20.000 xuống
              4.000, p99 phân giải từ 12 ms xuống dưới 2 ms.
            </p>
          ),
          code: Y('value: "2"'),
          log: log.ok('api.partner.com → 203.0.113.50 (lần hỏi đầu)'),
        },
        () => {
          s.active = ['core', 'up', 'tA'];
          P('n5', 'up', dnsA('A 203.0.113.50', 'ok'));
          s.left = { title: 'Truy vấn cho 1 lần phân giải', head: ['#', 'Tên được hỏi (A + AAAA)', 'Kết quả'], rows: [['1', 'api.partner.com', '203.0.113.50']], hl: [0] };
          s.coreLine = '4k QPS · CPU 20%';
          s.right = [
            ['Truy vấn / lần phân giải', '2'],
            ['Tỉ lệ NXDOMAIN', '0%'],
            ['QPS vào CoreDNS', '4.000'],
          ];
          s.rightHl = [0, 1, 2];
        },
      );
      r.step(
        {
          title: 'Tên nội bộ ngắn vẫn chạy',
          note: (
            <p>
              <code>postgres</code> (0 dấu chấm) và <code>postgres.data</code> (1 dấu chấm) vẫn nhỏ hơn 2, nên vẫn được ghép search domain thành{' '}
              <code>postgres.shop.svc.cluster.local</code>. Chỉ tên kiểu <code>a.b.c</code> trong cluster mới phải viết đủ.
            </p>
          ),
          code: Y('DB_HOST', 2),
          log: log.ok('postgres → postgres.shop.svc.cluster.local'),
        },
        () => {
          s.active = ['core', 'tB'];
          P('n6', 'core', dnsA('A 10.100.4.7', 'ok'));
          s.left.rows.push(['2', 'postgres → postgres.shop.svc…', '10.100.4.7']);
          s.left.hl = [1];
          s.wireNew = true;
          s.rightHl = [];
        },
      );
    } else {
      r.step(
        {
          title: 'Giờ cao điểm: CoreDNS bị throttle',
          note: (
            <p>
              CoreDNS có <code>limits.cpu: 200m</code>. Ở 20.000 QPS nó bị CFS throttle, hàng đợi UDP đầy và bắt đầu bỏ gói. Resolver của pod
              không nhận được trả lời nên chờ đủ <b>5 giây</b> rồi mới gửi lại.
            </p>
          ),
          code: C('grep -c', 1),
          log: log.warn('coredns: container_cpu_cfs_throttled 63%'),
        },
        () => {
          s.active = ['core'];
          s.coreLine = 'throttle 63% · drop';
          s.right[2][1] = '20.000 (drop)';
          s.rightHl = [2];
        },
      );
      r.step(
        {
          title: 'Triệu chứng lộ ra ở app',
          note: (
            <p>
              Node.js log <code>getaddrinfo EAI_AGAIN api.partner.com</code>, Java log <code>UnknownHostException</code>, p99 nhảy lên 5 giây.
              Đội app nghi đối tác chậm, nhưng đối tác không hề nhận request: request chết ngay ở bước phân giải tên.
            </p>
          ),
          code: 'client:@timeout',
          log: log.warn('getaddrinfo EAI_AGAIN api.partner.com'),
        },
        () => {
          hide();
          s.active = ['pod'];
          s.podFoot = ['EAI_AGAIN api.partner.com', 'p99 5,1 s'];
        },
      );
      r.step(
        {
          title: 'Đếm để chứng minh',
          note: (
            <p>
              Metric <code>coredns_dns_responses_total{'{rcode="NXDOMAIN"}'}</code> chiếm 80% tổng. Log CoreDNS (bật plugin <code>log</code> tạm
              thời) đầy <code>api.partner.com.shop.svc.cluster.local</code>. Bằng chứng đủ rõ để sửa ndots, thay vì chỉ tăng replica CoreDNS. Bật
              "Áp dụng cách sửa" để xem kết quả.
            </p>
          ),
          code: C('kubectl exec deploy/checkout -- cat', 2),
          log: log.os('NXDOMAIN 16k/s · NOERROR 4k/s'),
        },
        () => {
          s.active = ['core'];
          s.rightHl = [1];
        },
      );
    }
  }

  /* ---------- Kịch bản 3: resolver chập chờn ---------- */
  if (sc === 'flaky') {
    r.step(
      {
        title: 'Triệu chứng: 0,3% request chậm đúng 5 giây',
        note: (
          <p>
            Histogram latency của <code>checkout</code> có một cột lạ ở 5,0–5,1 giây (và một cột nhỏ hơn ở 10 giây). p50 vẫn 38 ms. Không phải
            DB, không phải đối tác: các span tracing cho thấy thời gian mất <b>trước khi</b> kết nối được mở.
          </p>
        ),
        log: log.warn('GET /checkout 5012ms (0,3% request)'),
      },
      () => {
        hide();
        s.active = ['pod'];
        s.right[1][1] = '5,02 s';
        s.rightHl = [1];
      },
    );
    r.step(
      {
        title: 'Đúng 5 giây là chữ ký của resolver',
        note: (
          <p>
            Độ trễ mạng thật thì phân tán ngẫu nhiên. Con số tròn trĩnh 5 giây là một <b>bộ hẹn giờ</b>: glibc chờ trả lời DNS 5 giây (
            <code>timeout:5</code>) rồi mới gửi lại. Cột 10 giây là trường hợp mất gói hai lần. Vậy có gói DNS bị mất.
          </p>
        ),
        code: Y('timeout', 2),
        log: log.os('resolv: timeout 5s, attempts 2'),
      },
      () => {
        s.active = ['pod'];
        s.rightHl = [];
      },
    );
    r.step(
      {
        title: 'glibc gửi A và AAAA cùng lúc, cùng một socket',
        note: (
          <p>
            Để nhanh, glibc gửi truy vấn A và AAAA <b>song song</b> từ cùng một socket UDP. Hai gói có cùng bộ 5 (UDP,{' '}
            <code>10.244.1.7:41000 → 10.96.0.10:53</code>), rời pod cách nhau vài micro giây.
          </p>
        ),
        log: log.net('UDP 10.244.1.7:41000 → 10.96.0.10:53 × 2'),
      },
      () => {
        s.active = ['pod'];
        s.pkts = [
          { key: 'fa', at: 'pod', layers: ['UDP', { text: 'DNS A?', tone: 'dns' }] },
          { key: 'fb', at: 'pod', layers: ['UDP', { text: 'DNS AAAA?', tone: 'dns' }], hidden: true },
        ];
        s.left.rows = [
          ['A?', '10.244.1.7:41000 → 10.96.0.10:53', 'đang đi'],
          ['AAAA?', '10.244.1.7:41000 → 10.96.0.10:53', 'đang đi'],
        ];
        s.left.hl = [0, 1];
      },
    );
    r.step(
      {
        title: 'Trên node: DNAT sang pod CoreDNS, ghi conntrack',
        note: (
          <p>
            <code>10.96.0.10</code> là IP ảo. iptables của kube-proxy chọn một pod CoreDNS và DNAT gói sang đó, đồng thời tạo một dòng{' '}
            <b>conntrack</b> để gói trả lời được dịch ngược. Với UDP, việc tạo dòng conntrack chỉ được xác nhận khi gói đi hết đường trong kernel.
          </p>
        ),
        log: log.os('iptables KUBE-SVC-DNS → DNAT 10.244.3.12:53'),
      },
      () => {
        s.active = ['node'];
        s.pkts = [{ key: 'fa', at: 'node', layers: ['UDP', { text: 'DNS A?', tone: 'dns' }] }];
        s.left.rows[0][2] = 'DNAT → 10.244.3.12';
        s.left.hl = [0];
      },
    );
    r.step(
      {
        title: 'Hai gói tranh nhau một dòng conntrack: một gói bị bỏ',
        note: (
          <>
            <p>
              Gói AAAA được xử lý song song trên CPU khác. Cả hai cùng tạo dòng conntrack cho cùng bộ 5; gói về sau thua cuộc ở bước xác nhận, kernel
              tăng bộ đếm <code>insert_failed</code> và <b>bỏ gói</b>, không báo cho ai.
            </p>
            <p className="muted">Đây là race đã biết của netfilter với UDP; kernel mới đã giảm bớt nhưng nhiều node vẫn gặp.</p>
          </>
        ),
        code: C('conntrack -S'),
        log: log.warn('conntrack: insert_failed +1, drop AAAA'),
      },
      () => {
        s.active = ['node'];
        s.dropAtNode = true;
        s.pkts = [
          { key: 'fa', at: 'node', layers: ['UDP', { text: 'DNS A?', tone: 'dns' }], hidden: true },
          { key: 'fb', at: 'node', layers: [{ text: '✕ bỏ', tone: 'danger' }, 'UDP', { text: 'AAAA?', tone: 'dns' }] },
        ];
        s.left.rows[1][2] = '✕ insert_failed';
        s.left.hl = [1];
        s.right[2][1] = '+1 (tổng 18.400/ngày)';
        s.rightHl = [2];
      },
    );
    r.step(
      {
        title: 'Gói A tới CoreDNS và có trả lời',
        note: (
          <p>
            Gói A tới CoreDNS bình thường, trả lời <code>203.0.113.50</code> quay về pod. Nhưng glibc cần đủ cả hai câu trả lời rồi mới trả kết quả
            cho <code>getaddrinfo</code>.
          </p>
        ),
        log: log.ok('A api.partner.com → 203.0.113.50'),
      },
      () => {
        s.active = ['core'];
        s.dropAtNode = false;
        s.pkts = [{ key: 'fa', at: 'core', layers: ['UDP', { text: 'A 203.0.113.50', tone: 'ok' }] }];
        s.left.rows[0][2] = '✓ có trả lời';
        s.left.hl = [0];
        s.rightHl = [];
      },
    );
    r.step(
      {
        title: 'glibc chờ đủ 5 giây cho AAAA',
        note: (
          <p>
            Không có gì báo rằng gói AAAA đã mất. Thread của app (hoặc thread trong libuv threadpool của Node) <b>bị chặn</b> trong{' '}
            <code>getaddrinfo</code> suốt 5 giây. Với Node, threadpool mặc định chỉ có 4 thread: bốn lần phân giải kẹt là mọi lần phân giải khác
            phải xếp hàng.
          </p>
        ),
        code: 'client:@timeout',
        log: log.warn('getaddrinfo: chờ trả lời AAAA… 5s'),
      },
      () => {
        s.clock = '19:30:05';
        s.active = ['pod'];
        hide();
      },
    );
    r.step(
      {
        title: 'Gửi lại, thành công: request mất 5.012 ms',
        note: (
          <p>
            Hết 5 giây, glibc gửi lại, lần này không ai tranh, có trả lời sau 1 ms. Request hoàn tất sau 5.012 ms. Nếu HTTP client đặt timeout 3
            giây, request đã thất bại dù không có gì hỏng thật.
          </p>
        ),
        log: log.warn('GET /checkout 5012ms'),
      },
      () => {
        s.clock = '19:30:05';
        s.active = ['pod', 'core'];
        s.pkts = [{ key: 'fb2', at: 'core', layers: ['UDP', { text: 'AAAA (gửi lại)', tone: 'dns' }] }];
        s.left.rows.push(['AAAA?', 'gửi lại sau 5 s', '✓ 1 ms']);
        s.left.hl = [2];
      },
    );
    r.step(
      {
        title: 'Vì sao chỉ 0,3%?',
        note: (
          <p>
            Race chỉ xảy ra khi hai gói tới cùng lúc trên hai CPU, nên tỉ lệ thấp và tăng theo tải. Mọi thứ nhân số gói DNS đều làm nặng thêm:
            ndots:5 biến một lần phân giải thành 5 cặp A/AAAA, tức 5 cơ hội thua cuộc.
          </p>
        ),
        log: log.os('5 cặp A/AAAA / lần phân giải (ndots:5)'),
      },
      () => {
        s.active = ['node'];
        hide();
      },
    );
    r.step(
      {
        title: 'Alpine (musl) khác glibc',
        note: (
          <p>
            Image Alpine dùng musl: gửi truy vấn song song tới <b>mọi</b> nameserver và không hỗ trợ <code>single-request-reopen</code>. Cùng một
            sửa đổi resolv.conf có thể có tác dụng trên Debian nhưng vô hiệu trên Alpine. Biết image của mình dùng libc nào trước khi chỉnh.
          </p>
        ),
        code: Y('single-request-reopen'),
        log: log.os('musl: bỏ qua single-request-reopen'),
      },
      () => {
        s.active = ['pod'];
      },
    );
    if (fix) {
      r.step(
        {
          title: 'Bật NodeLocal DNSCache',
          note: (
            <>
              <p>
                NodeLocal DNSCache chạy một DaemonSet cache DNS trên mỗi node, nghe ở địa chỉ link-local <code>169.254.20.10</code>. Gói từ pod tới
                đó <b>không bị DNAT</b> và được đánh dấu NOTRACK, nên không còn race conntrack. Cache ngay trên node trả lời trong dưới 1 ms.
              </p>
              <p className="muted">Khi cache trượt, NodeLocal hỏi CoreDNS bằng TCP, không bị mất gói kiểu UDP.</p>
            </>
          ),
          code: C('get ds node-local-dns'),
          log: log.ok('node-local-dns: 169.254.20.10 trên 24/24 node'),
        },
        () => {
          s.nodeLocal = true;
          s.active = ['node'];
          s.podLines = ['nameserver 169.254.20.10', 'A + AAAA, không DNAT'];
          s.left = { title: 'Gói DNS rời pod', head: ['Gói', 'Nguồn → đích', 'Số phận'], rows: [], hl: [] };
        },
      );
      r.step(
        {
          title: 'Chạy lại: A + AAAA trả lời từ cache trên node',
          note: (
            <p>
              Cả hai gói tới <code>169.254.20.10:53</code>, cache hit, trả lời sau 0,2 ms. Không có dòng conntrack nào được tạo, nên không có gì để
              tranh nhau.
            </p>
          ),
          log: log.ok('node-local cache hit: 0,2 ms'),
        },
        () => {
          s.active = ['node', 'pod'];
          s.pkts = [{ key: 'fc', at: 'node', layers: ['UDP', { text: 'A + AAAA (cache)', tone: 'ok' }] }];
          s.left.rows = [
            ['A?', '10.244.1.7 → 169.254.20.10:53', '✓ 0,2 ms'],
            ['AAAA?', '10.244.1.7 → 169.254.20.10:53', '✓ 0,2 ms'],
          ];
          s.left.hl = [0, 1];
        },
      );
      r.step(
        {
          title: 'p99 từ 5 giây về 45 ms',
          note: (
            <p>
              Cột 5 giây biến mất khỏi histogram, <code>insert_failed</code> ngừng tăng, QPS vào CoreDNS giảm 90% vì đa số câu hỏi được cache ở
              node. Thêm <code>timeout:2</code> để nếu còn mất gói thì chỉ chờ 2 giây thay vì 5.
            </p>
          ),
          code: Y('timeout', 2),
          log: log.ok('p99 45 ms · insert_failed ổn định'),
        },
        () => {
          s.active = ['core'];
          hide();
          s.coreLine = 'QPS −90%';
          s.right = [
            ['p50 request', '37 ms'],
            ['p99 request', '45 ms'],
            ['conntrack insert_failed', 'không tăng'],
          ];
          s.rightHl = [1, 2];
        },
      );
    } else {
      r.step(
        {
          title: 'Thử scale CoreDNS từ 2 lên 6 pod: không đỡ',
          note: (
            <p>
              Phản xạ đầu tiên là tăng replica CoreDNS. Tỉ lệ 5 giây không đổi, vì gói bị bỏ <b>trên node của pod gọi</b>, trước khi tới CoreDNS.
              CoreDNS thậm chí không thấy truy vấn bị mất.
            </p>
          ),
          log: log.warn('coredns 6/6 Ready · p99 vẫn 5,0 s'),
        },
        () => {
          s.active = ['core'];
          s.coreLine = '6 pod · vẫn 0,3% lỗi';
        },
      );
      r.step(
        {
          title: 'Bằng chứng: insert_failed khớp số request 5 giây',
          note: (
            <p>
              <code>conntrack -S</code> trên node cho thấy <code>insert_failed</code> tăng khoảng 13 lần mỗi phút, khớp với số request 5 giây cùng
              node. Đã định vị: race conntrack với DNS UDP.
            </p>
          ),
          code: C('conntrack -S'),
          log: log.os('cpu=3 insert_failed=18412 drop=18412'),
        },
        () => {
          s.active = ['node'];
          s.dropAtNode = true;
          s.right[2][1] = '≈ 13 / phút / node';
          s.rightHl = [2];
        },
      );
      r.step(
        {
          title: 'Giảm nhẹ tạm thời ở pod',
          note: (
            <p>
              Trong lúc chờ triển khai NodeLocal DNSCache: <code>single-request-reopen</code> (A và AAAA dùng hai socket, hết trùng bộ 5) và{' '}
              <code>timeout:2</code>. Chỉ có tác dụng với glibc. Cách sửa tận gốc ở cấp cluster: bật "Áp dụng cách sửa" để xem.
            </p>
          ),
          code: Y('single-request-reopen', 3),
          log: log.ok('dnsConfig: single-request-reopen, timeout 2'),
        },
        () => {
          s.active = ['pod'];
          s.dropAtNode = false;
          s.podLines = ['glibc: timeout 2s, attempts 2', 'single-request-reopen'];
          s.rightHl = [];
        },
      );
    }
  }

  /* ---------- Tổng kết ---------- */
  r.step(
    {
      title: 'Tổng kết: DNS ở production là bài toán cache',
      note: (
        <>
          <p>
            Thời gian chuyển IP = TTL ở resolver + cache CoreDNS + cache runtime + <b>tuổi tối đa của kết nối</b>. Hạ TTL trước một chu kỳ, đặt
            max lifetime cho pool và keep-alive. Trong Kubernetes, ndots:5 nhân số truy vấn cho tên ngoài cluster; NodeLocal DNSCache gỡ race
            conntrack gây timeout 5 giây.
          </p>
          <p>
            Thử đổi Inputs: chọn kịch bản khác, đổi TTL (60 / 300 / 3600) ở kịch bản đổi IP, bật/tắt <b>Áp dụng cách sửa</b> để so sánh.
          </p>
        </>
      ),
      log: log.ok('TTL + cache + lifetime = thời gian chuyển thật'),
    },
    () => {
      s.active = [];
      hide();
      s.left.hl = [];
      s.rightHl = [];
    },
  );
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const on = (id: string) => s.active.includes(id);
  const at = (p: Pos) => s.pkts.some((k) => !k.hidden && k.at === p);
  const scLabel = s.sc === 'move' ? 'Kịch bản: đổi IP Postgres' : s.sc === 'ndots' ? 'Kịch bản: ndots:5 trong pod' : 'Kịch bản: DNS chập chờn';
  const tA =
    s.sc === 'move'
      ? { title: 'DB cũ', sub: `${OLD}${s.oldErr ? ' · read-only' : ''}`, tone: (s.oldErr ? 'danger' : 'app') as Tone }
      : { title: 'api.partner.com', sub: '203.0.113.50', tone: 'app' as Tone };
  const tB =
    s.sc === 'move' ? { title: 'DB mới', sub: NEW, tone: 'ok' as Tone } : { title: 'postgres', sub: 'Service 10.100.4.7', tone: 'app' as Tone };
  const podSub = s.sc === 'move' ? 'Java · HikariCP' : s.sc === 'ndots' ? 'Node.js · undici' : 'Node.js · glibc';
  return (
    <Stage label="DNS khi chạy production">
      <Label x={16} y={24} size={15} tone="dns">
        {scLabel}
      </Label>
      <Label x={944} y={24} size={15} anchor="end" mono tone="kernel">
        {`⏱ ${s.clock}`}
      </Label>

      <Wire from={[286, 80]} to={[320, 80]} tone="dns" active={at('node')} />
      <Wire from={[510, 80]} to={[530, 80]} tone="dns" active={at('core')} />
      <Wire from={[720, 80]} to={[740, 80]} tone="dns" active={at('up')} />
      <Wire from={[286, 200]} to={[320, 200]} tone={s.sc === 'move' && s.oldErr ? 'danger' : 'net'} active={s.wireOld} />
      <Wire from={[286, 220]} to={[530, 220]} bend={64} tone="ok" active={s.wireNew} dashed={!s.wireNew} />

      <Box x={16} y={36} w={270} h={220} title="Pod checkout" sub={podSub} tone="app" active={on('pod')}>
        {s.podLines.map((l, i) => (
          <Label key={i} x={12} y={66 + i * 18} size={12} mono>
            {l}
          </Label>
        ))}
        {s.sc !== 'move' &&
          s.podFoot.map((l, i) => (
            <Label key={i} x={12} y={168 + i * 20} size={12} mono tone="muted">
              {l}
            </Label>
          ))}
      </Box>
      {s.sc === 'move' && (
        <Slots
          x={28}
          y={184}
          label="Pool: 20 kết nối (mỗi ô = 4)"
          tone="net"
          items={s.pool.map((p, i) => ({ id: `c${i}`, text: p === 'old' ? '.1.20' : '.2.30', tone: p === 'old' ? 'danger' : 'ok' }))}
        />
      )}

      <Box
        x={320}
        y={36}
        w={190}
        h={88}
        title={s.nodeLocal ? 'NodeLocal DNS' : 'Node: conntrack'}
        sub={s.nodeLocal ? '169.254.20.10' : 'DNAT 10.96.0.10'}
        tone={s.dropAtNode ? 'danger' : s.nodeLocal ? 'ok' : 'kernel'}
        active={on('node')}
        dim={s.sc === 'move'}
      >
        <Label x={12} y={70} size={11} mono tone="muted">
          {s.nodeLocal ? 'cache · NOTRACK' : 'kube-proxy iptables'}
        </Label>
      </Box>
      <Box x={530} y={36} w={190} h={88} title="CoreDNS" sub="10.96.0.10 · 2 pod" tone="dns" active={on('core')}>
        <Label x={12} y={70} size={11} mono>
          {s.coreLine}
        </Label>
      </Box>
      <Box x={740} y={36} w={204} h={88} title={s.sc === 'move' ? 'Route 53 + resolver' : 'Upstream DNS'} sub={undefined} tone="net" active={on('up')}>
        <Label x={12} y={50} size={11} mono>
          {s.upLines[0]}
        </Label>
        <Label x={12} y={72} size={11} mono>
          {s.upLines[1]}
        </Label>
      </Box>

      <Box x={320} y={160} w={190} h={80} title={tA.title} sub={tA.sub} tone={tA.tone} active={on('tA')} />
      <Box x={530} y={160} w={190} h={80} title={tB.title} sub={tB.sub} tone={tB.tone} active={on('tB')} dim={s.sc === 'flaky'} />
      <Box x={740} y={160} w={204} h={80} title="Lưới an toàn" tone="muted">
        <Label x={12} y={46} size={11} mono tone="muted">
          {s.sc === 'move' ? 'hạ TTL · maxLifetime' : s.sc === 'ndots' ? 'ndots:2 · FQDN' : 'NodeLocal · timeout:2'}
        </Label>
        <Label x={12} y={66} size={11} mono tone="muted">
          {s.sc === 'move' ? 'đóng DB cũ theo bằng chứng' : s.sc === 'ndots' ? 'đếm NXDOMAIN' : 'conntrack -S'}
        </Label>
      </Box>

      {s.pkts.map((p) => (
        <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} visible={!p.hidden} />
      ))}

      <Html x={16} y={272} w={560} h={260}>
        <MiniTable title={s.left.title} tone="dns" head={s.left.head} rows={s.left.rows} highlight={s.left.hl} empty="(chưa có truy vấn)" />
      </Html>
      <Html x={592} y={272} w={352} h={260}>
        <MiniTable title="Chỉ số" tone="kernel" head={['Đo', 'Giá trị']} rows={s.right} highlight={s.rightHl} />
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần biết DNS chạy thế nào ở production?</h2>
      <p>
        Ba sự cố rất hay gặp đều bắt đầu từ DNS nhưng hiếm khi bị nghi đầu tiên: đổi IP database mà một phần client vẫn gọi IP cũ hàng giờ;
        CoreDNS quá tải dù traffic thật không tăng; và một tỉ lệ nhỏ request chậm đúng 5 giây. Cả ba đều giải thích được nếu bạn biết tên miền
        đi qua những tầng cache nào và mỗi tầng nhớ bao lâu.
      </p>

      <h2>Cách hoạt động: các tầng cache</h2>
      <table>
        <thead>
          <tr>
            <th>Tầng</th>
            <th>Nhớ bao lâu</th>
            <th>Cách xem / chỉnh</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Authoritative (Route 53, Cloud DNS, Azure DNS)</td>
            <td>Không cache; nguồn sự thật, quy định TTL</td>
            <td>TTL của bản ghi; hạ trước khi đổi ít nhất một chu kỳ TTL cũ</td>
          </tr>
          <tr>
            <td>Resolver đệ quy (VPC resolver, 8.8.8.8, resolver nhà mạng)</td>
            <td>Tới TTL (một số resolver đặt sàn tối thiểu)</td>
            <td>
              <code>dig</code>: cột TTL đếm ngược
            </td>
          </tr>
          <tr>
            <td>CoreDNS / NodeLocal DNSCache</td>
            <td>
              min(TTL, <code>cache 30</code>), cả NXDOMAIN
            </td>
            <td>ConfigMap <code>coredns</code></td>
          </tr>
          <tr>
            <td>Cache trên host (systemd-resolved, nscd, dnsmasq)</td>
            <td>Tới TTL</td>
            <td>
              <code>resolvectl statistics</code>, <code>resolvectl flush-caches</code>
            </td>
          </tr>
          <tr>
            <td>Runtime (JVM)</td>
            <td>
              <code>networkaddress.cache.ttl</code>: 30s mặc định, vô hạn nếu có SecurityManager
            </td>
            <td>
              <code>java.security</code> hoặc <code>Security.setProperty</code>
            </td>
          </tr>
          <tr>
            <td>Connection pool, HTTP keep-alive</td>
            <td>Tới khi kết nối đóng; DNS không liên quan</td>
            <td>maxLifetime / ConnMaxLifetime / PooledConnectionLifetime</td>
          </tr>
        </tbody>
      </table>
      <p>
        Công thức ước lượng thời gian chuyển hết sang IP mới: <b>TTL + cache CoreDNS + cache runtime + max lifetime của kết nối</b>. Với TTL 300s,
        CoreDNS 30s, JVM 30s, Hikari 30 phút: tới 36 phút. Hạ TTL xuống 60s và maxLifetime 5 phút: dưới 8 phút.
      </p>

      <h2>ndots và search domain trong Kubernetes</h2>
      <p>
        Pod mặc định có <code>ndots:5</code> và 3–4 search domain. Tên ít hơn 5 dấu chấm được thử ghép với từng search domain trước. Với{' '}
        <code>api.partner.com</code>:
      </p>
      <pre>
        <code>{`api.partner.com.shop.svc.cluster.local.         NXDOMAIN
api.partner.com.svc.cluster.local.              NXDOMAIN
api.partner.com.cluster.local.                  NXDOMAIN
api.partner.com.ap-southeast-1.compute.internal. NXDOMAIN   (chuyển ra resolver VPC)
api.partner.com.                                 203.0.113.50
× 2 (A và AAAA) = 10 truy vấn cho một lần phân giải`}</code>
      </pre>
      <p>
        Cách sửa: <code>dnsConfig.options ndots: "2"</code> cho workload gọi nhiều tên bên ngoài, hoặc dùng FQDN có dấu chấm cuối (kiểm tra
        trước vì có server từ chối Host header có dấu chấm cuối). Giảm số lần phân giải ở app bằng keep-alive cũng giúp.
      </p>

      <h2>Lỗi hay gặp và hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Đã đổi DNS rồi, đợi TTL là xong."</b> TTL chỉ chặn trên cho một tầng. Kết nối đã mở không bao giờ phân giải lại; pool không có max
          lifetime giữ IP cũ vô thời hạn.
        </li>
        <li>
          <b>Hạ TTL đúng lúc đổi IP.</b> Resolver đang giữ bản ghi với TTL cũ (vd 3600s) sẽ không biết TTL mới cho tới khi hết hạn. Phải hạ trước
          ít nhất một TTL cũ.
        </li>
        <li>
          <b>HttpClient singleton trong .NET</b> không có <code>PooledConnectionLifetime</code>: không bao giờ thấy DNS mới. Ngược lại, tạo
          HttpClient mới cho mỗi request thì cạn cổng (TIME_WAIT).
        </li>
        <li>
          <b>Negative cache</b>: hỏi tên trước khi tạo bản ghi/Service thì NXDOMAIN được nhớ, "deploy xong mà vẫn không tìm thấy host".
        </li>
        <li>
          <b>Timeout đúng 5 giây</b> lác đác: race conntrack khi A và AAAA đi cùng socket UDP qua DNAT. Bật NodeLocal DNSCache; tạm thời{' '}
          <code>single-request-reopen</code> (glibc), <code>timeout:2</code>.
        </li>
        <li>
          <b>Tăng replica CoreDNS để chữa timeout</b>: không giúp nếu gói bị bỏ ở node của client. Đo <code>conntrack -S</code> trước.
        </li>
        <li>
          <b>Failover bằng DNS</b> (RDS Multi-AZ, Route 53 health check) cũng chịu đúng các tầng cache này: xem{' '}
          <a href="#/lesson/multi-region-failover">failover nhiều region</a>.
        </li>
      </ul>

      <h2>Liên hệ thực tế: lệnh để tự kiểm chứng</h2>
      <pre>
        <code>{`dig +noall +answer db.internal.shop.vn          # TTL còn lại ở resolver bạn đang dùng
kubectl exec deploy/checkout -- cat /etc/resolv.conf
kubectl exec deploy/checkout -- getent hosts api.partner.com   # đi đúng đường getaddrinfo
ss -tn state established dst 10.0.1.20 | wc -l   # còn bao nhiêu kết nối tới IP cũ
conntrack -S | grep insert_failed                 # race conntrack (chạy trên node)
kubectl -n kube-system top pod -l k8s-app=kube-dns
# Prometheus: tỉ lệ NXDOMAIN của CoreDNS
sum(rate(coredns_dns_responses_total{rcode="NXDOMAIN"}[5m])) / sum(rate(coredns_dns_responses_total[5m]))`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/dns">DNS cơ bản</a>, <a href="#/lesson/container-networking">mạng container</a>,{' '}
        <a href="#/lesson/k8s-architecture">kiến trúc Kubernetes</a>, <a href="#/lesson/connection-pool">connection pool</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'dns-in-production',
  section: 'net',
  order: 126,
  stage: 2,
  level: 'Middle',
  title: 'DNS khi chạy production',
  short: 'TTL, cache, ndots, failover',
  summary:
    'Đổi IP server mà client vẫn gọi IP cũ: TTL và cache nhiều tầng (OS, JVM, resolver), ndots trong Kubernetes nhân số truy vấn, DNS failover và lỗi phân giải chập chờn.',
  code: [
    { name: 'client', lang: 'go', source: '', variants: CLIENT, caption: 'Pool DB và HTTP client chịu được việc đổi IP' },
    { name: 'pod-dns.yaml', lang: 'yaml', source: YAML, caption: 'resolv.conf của pod và dnsConfig để chỉnh' },
    { name: 'check.sh', lang: 'shell', source: SH, caption: 'Lệnh kiểm chứng từng tầng' },
  ],
  inputs: [
    {
      key: 'sc',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'move', label: 'Đổi IP database' },
        { value: 'ndots', label: 'Gọi API ngoài từ pod (ndots)' },
        { value: 'flaky', label: 'Resolver chập chờn (timeout 5s)' },
      ],
    },
    {
      key: 'ttl',
      label: 'TTL bản ghi (giây)',
      type: 'select',
      options: [
        { value: '60', label: '60' },
        { value: '300', label: '300' },
        { value: '3600', label: '3600' },
      ],
      hint: 'Dùng ở kịch bản đổi IP.',
    },
    { key: 'fix', label: 'Áp dụng cách sửa', type: 'toggle', hint: 'Hạ TTL + max lifetime / ndots:2 / NodeLocal DNSCache.' },
  ],
  defaults: { sc: 'move', ttl: '300', fix: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'dns', label: 'DNS / truy vấn' },
    { tone: 'kernel', label: 'Node, conntrack' },
    { tone: 'net', label: 'Resolver, mạng' },
    { tone: 'ok', label: 'IP mới / đã sửa' },
    { tone: 'danger', label: 'IP cũ, gói bị bỏ' },
  ],
};

export default lesson;
