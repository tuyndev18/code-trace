import type { ReactNode } from 'react';
import type { CodeFile, InputValues, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Packet, Pill, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Where = 'app' | 'a2' | 'mb' | 'm2' | 'db';
type Conn = 'idle' | 'busy' | 'dead' | 'closed' | 'new';

interface Pk {
  key: string;
  at: Where;
  layers: PacketLayer[];
  caption?: string;
  lost?: boolean;
}

interface S {
  t: number;
  clock: string;
  hot: string[];
  pkt: Pk | null;
  pool: Conn;
  appSock: string;
  dbSock: string;
  /** Mục conntrack trên NAT/firewall: null = đã bị xoá. */
  ct: { idle: number } | null;
  marks: { t: number; label: string; tone: Tone; row: 0 | 1 }[];
  probes: number[];
  ladder: 'db' | 'race' | 'fixrace';
  result: string;
  resultTone: Tone;
}

const X: Record<Where, number> = { app: 140, a2: 312, mb: 480, m2: 648, db: 820 };
const LANE = 300;
const APP_IP = '10.0.3.7:41822';

const MB: Record<string, { name: string; sub: string; timeout: number; rst: boolean; example: string }> = {
  nat: { name: 'NAT Gateway', sub: 'idle 350 s · trả RST', timeout: 350, rst: true, example: 'AWS NAT Gateway' },
  fw: { name: 'Firewall / LB', sub: 'idle 240 s · vứt im lặng', timeout: 240, rst: false, example: 'Azure LB, firewall có trạng thái' },
};

const POOL: CodeFile['variants'] = {
  go: {
    file: 'db.go',
    source: `// Pool PostgreSQL (pgx v5) đi qua NAT Gateway, idle timeout 350 s
cfg, err := pgxpool.ParseConfig(os.Getenv("DATABASE_URL"))
if err != nil {
	log.Fatal(err)
}
cfg.MaxConns = 10
cfg.MaxConnIdleTime = 4 * time.Minute    // < 350 s: pool tự đóng trước NAT «idle»
cfg.MaxConnLifetime = 30 * time.Minute   // thay kết nối định kỳ «life»
cfg.HealthCheckPeriod = 30 * time.Second // dọn kết nối quá hạn/hỏng «validate»
cfg.ConnConfig.DialFunc = (&net.Dialer{
	KeepAlive: 60 * time.Second, // TCP keepalive mỗi 60 s, giữ mục NAT sống «ka»
}).DialContext
pool, err := pgxpool.NewWithConfig(ctx, cfg)

// HTTP client gọi upstream sau ALB (ALB idle timeout = 60 s)
client := &http.Client{Transport: &http.Transport{
	MaxIdleConnsPerHost: 50,
	IdleConnTimeout:     50 * time.Second, // < 60 s của ALB «http»
}}
`,
  },
  node: {
    file: 'db.ts',
    source: `// Pool PostgreSQL (pg) đi qua NAT Gateway, idle timeout 350 s
import { Pool } from "pg";
import { Agent, setGlobalDispatcher } from "undici";

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 240_000,          // < 350 s: pool tự đóng trước NAT «idle»
  maxLifetimeSeconds: 1800,            // thay kết nối định kỳ «life»
  keepAlive: true,                     // bật SO_KEEPALIVE trên socket «ka»
  keepAliveInitialDelayMillis: 60_000, // probe đầu tiên sau 60 s rảnh «ka»
});
// pg không kiểm kết nối khi mượn: lỗi trên kết nối rảnh báo qua "error" «validate»
pool.on("error", (err) => log.warn({ err }, "idle client died")); «validate»

// HTTP client (fetch) gọi upstream sau ALB (idle 60 s)
setGlobalDispatcher(new Agent({ keepAliveTimeout: 50_000 })); // < 60 s «http»
// Còn server Node đứng SAU ALB thì ngược lại: phải > 60 s
server.keepAliveTimeout = 65_000; «http»
server.headersTimeout = 66_000;
`,
  },
  java: {
    file: 'DataSourceConfig.java',
    source: `// HikariCP: pool PostgreSQL đi qua NAT Gateway, idle timeout 350 s
@Bean
DataSource dataSource() {
  var cfg = new HikariConfig();
  cfg.setJdbcUrl(System.getenv("DATABASE_URL"));
  cfg.setMaximumPoolSize(10);
  cfg.setMinimumIdle(2);
  cfg.setIdleTimeout(Duration.ofMinutes(4).toMillis());   // < 350 s «idle»
  cfg.setMaxLifetime(Duration.ofMinutes(30).toMillis());  // < mọi timeout của hạ tầng/DB «life»
  cfg.setKeepaliveTime(Duration.ofMinutes(2).toMillis()); // ping kết nối rảnh mỗi 2 phút «ka»
  // Hikari tự gọi isValid() khi mượn kết nối đã rảnh > 500 ms «validate»
  cfg.setValidationTimeout(Duration.ofSeconds(3).toMillis()); «validate»
  return new HikariDataSource(cfg);
}

// RestClient + Apache HttpClient 5 gọi upstream sau ALB (idle 60 s)
@Bean
RestClient restClient() {
  var http = HttpClients.custom()
      .evictIdleConnections(TimeValue.ofSeconds(50)) // < 60 s «http»
      .build();
  return RestClient.builder().requestFactory(new HttpComponentsClientHttpRequestFactory(http)).build();
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Npgsql: pool PostgreSQL đi qua NAT Gateway, idle timeout 350 s
var cs = new NpgsqlConnectionStringBuilder(builder.Configuration["Db"]) {
    MaxPoolSize = 10,
    ConnectionIdleLifetime = 240,   // giây; < 350 s «idle»
    ConnectionLifetime = 1800,      // thay kết nối định kỳ «life»
    TcpKeepAlive = true,            // bật SO_KEEPALIVE «ka»
    TcpKeepAliveTime = 60,          // probe sau 60 s rảnh «ka»
    ConnectionPruningInterval = 10, // quét dọn kết nối rảnh mỗi 10 s «validate»
};
builder.Services.AddNpgsqlDataSource(cs.ConnectionString);

// HttpClient gọi upstream sau ALB (idle 60 s)
builder.Services.AddHttpClient("upstream")
    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler {
        PooledConnectionIdleTimeout = TimeSpan.FromSeconds(50), // < 60 s «http»
        PooledConnectionLifetime = TimeSpan.FromMinutes(5),     // đổi DNS/IP định kỳ
    });
`,
  },
  rust: {
    file: 'main.rs',
    source: `// sqlx: pool PostgreSQL đi qua NAT Gateway, idle timeout 350 s
let pool = PgPoolOptions::new()
    .max_connections(10)
    .idle_timeout(Duration::from_secs(240))  // < 350 s «idle»
    .max_lifetime(Duration::from_secs(1800)) // thay kết nối định kỳ «life»
    .test_before_acquire(true)               // ping trước khi trao kết nối «validate»
    .connect(&std::env::var("DATABASE_URL")?)
    .await?;

// reqwest gọi upstream sau ALB (idle 60 s)
let http = reqwest::Client::builder()
    .pool_idle_timeout(Duration::from_secs(50)) // < 60 s «http»
    .tcp_keepalive(Duration::from_secs(60))     // TCP keepalive mỗi 60 s «ka»
    .build()?;
`,
  },
};

const SH = `# Socket nào đang bật keepalive, bao lâu nữa probe?
ss -tno state established '( dport = :5432 )'
#  ... timer:(keepalive,58sec,0)   ← có keepalive
#  ... (không có timer)            ← không có: rảnh mãi không gửi gì

# Mặc định của Linux: 2 giờ mới probe, quá dài so với NAT/LB
sysctl net.ipv4.tcp_keepalive_time net.ipv4.tcp_keepalive_intvl net.ipv4.tcp_keepalive_probes
# 7200  75  9

# Bảng conntrack trên firewall/NAT Linux: idle còn lại bao lâu
sudo conntrack -L -p tcp --dport 5432

# Bắt RST: lỗi "connection reset by peer" đến từ đâu
sudo tcpdump -ni any 'tcp[tcpflags] & tcp-rst != 0 and port 5432'

# Phía PostgreSQL: kết nối mồ côi vẫn chiếm slot
psql -c "SELECT pid, state, now() - state_change AS idle FROM pg_stat_activity WHERE state = 'idle';"
psql -c "SHOW tcp_keepalives_idle;"   # 0 = theo hệ điều hành (7200 s)
`;
const SH_LINES = SH.split('\n');
const L = (needle: string) => {
  const i = SH_LINES.findIndex((l) => l.includes(needle));
  if (i < 0) throw new Error(`keepalive.sh: không thấy "${needle}"`);
  return i + 1;
};
const sh = (...n: string[]) => `keepalive.sh:${n.map(L).join(',')}`;

interface Opts {
  title: string;
  note: ReactNode;
  code?: string;
  log?: LogEntry | LogEntry[];
}

const hhmm = (sec: number) => {
  const base = 11 * 3600 + 58 * 60; // 11:58
  const x = base + sec;
  const h = Math.floor(x / 3600);
  const m = Math.floor((x % 3600) / 60);
  const s = x % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

function build(inputs: InputValues) {
  const idle = Number(inputs.idle ?? 3600);
  const mbKey = String(inputs.mb ?? 'nat');
  const fix = String(inputs.fix ?? 'none');
  const M = MB[mbKey] ?? MB.nat;
  const T = M.timeout;
  const POOL_IDLE = T >= 350 ? 240 : 180;
  const KA = 60;
  // Kết nối có bị NAT xoá trước khi request tiếp theo tới không?
  const expire = fix === 'none' && idle > T;
  const poolClose = fix === 'pool' && idle > POOL_IDLE;
  const tReq = idle;

  const r = recorder<S>({
    t: 0,
    clock: hhmm(0),
    hot: [],
    pkt: null,
    pool: 'busy',
    appSock: 'ESTABLISHED',
    dbSock: 'ESTABLISHED',
    ct: { idle: 0 },
    marks: [],
    probes: [],
    ladder: 'db',
    result: 'đang chạy',
    resultTone: 'app',
  });
  const step = (o: Opts, m?: (s: S) => void) => r.step(o, m);
  const sql = (key: string, at: Where, text: string, extra: Partial<Pk> = {}): Pk => ({
    key,
    at,
    layers: [
      { text: 'TCP', tone: 'kernel' },
      { text, tone: 'app' },
    ],
    ...extra,
  });

  step(
    {
      title: 'Sự cố: 13:00 mỗi ngày, vài request đầu lỗi',
      note: (
        <>
          <p>
            Ticket lặp lại: "sau giờ nghỉ trưa và sáng thứ Hai, vài request đầu tiên trả 500, log ghi{' '}
            <code>{M.rst ? 'read: connection reset by peer' : 'i/o timeout'}</code>; bấm lại thì chạy". Ban ngày tải đều thì không sao.
          </p>
          <p>
            Kiến trúc: API chạy trong subnet private, gọi PostgreSQL ở mạng khác qua <b>{M.example}</b>. Pool giữ sẵn kết nối để khỏi bắt tay
            lại mỗi request. Ta theo dõi một kết nối trong pool qua giờ nghỉ trưa.
          </p>
        </>
      ),
      log: M.rst ? log.warn('13:00:02 ERROR query: read tcp: connection reset by peer') : log.warn('13:00:32 ERROR query: i/o timeout'),
    },
    (s) => {
      s.hot = ['app', 'mb', 'db'];
    },
  );

  step(
    {
      title: '11:58 query cuối, NAT ghi nhớ kết nối',
      note: (
        <>
          <p>
            Query cuối trước giờ nghỉ đi qua {M.name}. Thiết bị này là <b>có trạng thái</b>: nó giữ một dòng trong bảng (conntrack) cho kết nối{' '}
            <code>{APP_IP} → db:5432</code>, để biết gói trả lời thuộc về ai. Mỗi gói đi qua thì đồng hồ rảnh của dòng đó về 0.
          </p>
          <p>
            Bảng này có hạn, nên dòng nào rảnh quá <b>{T} giây</b> sẽ bị xoá. Đó là <b>idle timeout</b> của {M.example}.
          </p>
        </>
      ),
      code: 'pool:@idle',
      log: log.net(`${M.name}: ${APP_IP} → db:5432 ESTABLISHED, idle 0/${T} s`),
    },
    (s) => {
      s.hot = ['mb'];
      s.pkt = sql('q0', 'mb', 'SELECT …');
      s.ct = { idle: 0 };
    },
  );

  step(
    {
      title: 'Trả kết nối về pool: rảnh, nhưng vẫn ESTABLISHED',
      note: (
        <>
          <p>
            Query xong, kết nối quay về pool ở trạng thái rảnh. Hai kernel hai đầu đều ghi <code>ESTABLISHED</code>. Quan trọng:{' '}
            <b>TCP không gửi gì khi rảnh</b>. Không có nhịp tim mặc định; kết nối có thể im lặng hàng ngày mà vẫn hợp lệ.
          </p>
          <p>
            Vì vậy thiết bị ở giữa chỉ thấy "không có gói nào", không phân biệt được kết nối còn dùng hay đã bị bỏ quên.
          </p>
        </>
      ),
      code: sh('ss -tno'),
      log: log.os('ss: ESTABLISHED, không có timer keepalive'),
    },
    (s) => {
      s.hot = ['app'];
      s.pool = 'idle';
      s.pkt = null;
      s.marks.push({ t: 0, label: '11:58 rảnh', tone: 'app', row: 1 });
    },
  );

  if (fix === 'keepalive' && idle > KA) {
    step(
      {
        title: `${KA} s: kernel gửi keepalive probe`,
        note: (
          <>
            <p>
              Pool đã bật <b>TCP keepalive</b> với thời gian rảnh {KA} s. Sau {KA} s im lặng, kernel tự gửi một gói ACK rỗng (seq lùi 1 byte). Bên
              kia buộc phải trả ACK. App không thấy gì, nhưng {M.name} thấy <b>có gói đi qua</b> và đặt lại đồng hồ rảnh về 0.
            </p>
            <p>
              Mặc định Linux là <code>tcp_keepalive_time</code> = <b>7200 s</b> (2 giờ): lâu hơn nhiều so với {T} s, nên bật SO_KEEPALIVE mà
              không chỉnh thời gian thì <b>vô dụng</b> ở đây.
            </p>
          </>
        ),
        code: 'pool:@ka',
        log: [log.os('tcp keepalive probe → db'), log.net(`${M.name}: idle 60 → 0 s`)],
      },
      (s) => {
        s.t = KA;
        s.clock = hhmm(KA);
        s.hot = ['mb'];
        s.probes = [KA];
        s.pkt = { key: 'ka', at: 'mb', layers: [{ text: 'TCP ACK · 0 B', tone: 'kernel' }], caption: 'keepalive probe' };
        s.ct = { idle: 0 };
      },
    );
    step(
      {
        title: `Lặp lại mỗi ${KA} s suốt giờ nghỉ`,
        note: (
          <p>
            Cứ {KA} s một probe, dòng conntrack không bao giờ rảnh quá {KA} s, nên không bao giờ chạm mốc {T} s. Chi phí: khoảng 60 byte mỗi phút
            mỗi kết nối, không đáng kể. Bonus: nếu DB chết hẳn, probe không được trả lời và kernel báo lỗi sau {KA} + 9 × 75 s, thay vì 2 giờ.
          </p>
        ),
        code: sh('sysctl net.ipv4.tcp_keepalive_time'),
        log: log.ok(`${Math.floor(idle / KA)} probe, conntrack còn sống`),
      },
      (s) => {
        s.t = idle - 5;
        s.clock = hhmm(idle - 5);
        s.hot = ['mb'];
        s.probes = Array.from({ length: Math.floor((idle - 1) / KA) }, (_, i) => (i + 1) * KA);
        s.pkt = null;
        s.ct = { idle: (idle - 5) % KA };
      },
    );
  } else if (poolClose) {
    step(
      {
        title: `${POOL_IDLE} s: pool tự đóng kết nối rảnh`,
        note: (
          <>
            <p>
              Pool có <code>idleTimeout</code> {POOL_IDLE} s, <b>nhỏ hơn</b> {T} s của {M.name}. Tới {POOL_IDLE} s, pool tự đóng kết nối: gửi FIN
              trong lúc dòng conntrack <b>vẫn còn</b>, nên FIN tới DB, hai bên đóng sạch sẽ. DB giải phóng slot ngay.
            </p>
            <p>
              Nguyên tắc: <b>bên giữ kết nối phải chủ động bỏ trước khi thiết bị ở giữa quên</b>. Bên đóng trước giữ TIME_WAIT 60 s, không
              sao.
            </p>
          </>
        ),
        code: 'pool:@idle',
        log: [log.app(`pool: close idle conn (${POOL_IDLE} s > idleTimeout)`), log.net('FIN → db, FIN ← db')],
      },
      (s) => {
        s.t = POOL_IDLE;
        s.clock = hhmm(POOL_IDLE);
        s.hot = ['app', 'db'];
        s.pool = 'closed';
        s.appSock = 'TIME_WAIT';
        s.dbSock = 'CLOSED';
        s.pkt = { key: 'fin', at: 'mb', layers: [{ text: 'TCP FIN', tone: 'danger' }], caption: 'đóng khi NAT còn nhớ' };
        s.ct = { idle: 0 };
        s.marks.push({ t: POOL_IDLE, label: 'pool đóng', tone: 'ok', row: 0 });
      },
    );
    step(
      {
        title: 'NAT dọn dòng của kết nối đã đóng',
        note: (
          <p>
            Thấy FIN hai chiều, {M.name} xoá dòng sau vài giây. Không còn kết nối "nửa sống nửa chết" nào. Giờ nghỉ trưa trôi qua với pool trống
            (hoặc chỉ giữ <code>minimumIdle</code> kết nối, cũng được thay mới định kỳ).
          </p>
        ),
        log: log.net(`${M.name}: entry removed (FIN)`),
      },
      (s) => {
        s.t = POOL_IDLE + 60;
        s.clock = hhmm(POOL_IDLE + 60);
        s.hot = ['mb'];
        s.pkt = null;
        s.ct = null;
        s.appSock = '(đã đóng)';
      },
    );
  }

  if (expire) {
    step(
      {
        title: `Rảnh ${Math.min(T - 10, 300)} s: đồng hồ của NAT chạy`,
        note: (
          <p>
            Không có gói nào đi qua. Dòng conntrack của kết nối đếm dần lên {T} s. Không ai trong hai đầu biết điều này: không có cách nào để
            app hỏi "NAT còn nhớ tôi không".
          </p>
        ),
        code: sh('conntrack -L'),
        log: log.net(`conntrack: ESTABLISHED src=10.0.3.7 dport=5432 ... idle ${Math.min(T - 10, 300)} s`),
      },
      (s) => {
        s.t = Math.min(T - 10, 300);
        s.clock = hhmm(s.t);
        s.hot = ['mb'];
        s.ct = { idle: s.t };
      },
    );
    step(
      {
        title: `${T} s: ${M.name} xoá kết nối, không báo ai`,
        note: (
          <>
            <p>
              Hết {T} s, {M.name} <b>xoá dòng</b> của kết nối. Nó <b>không gửi</b> RST hay FIN cho ai. Hai kernel vẫn tin kết nối đang{' '}
              <code>ESTABLISHED</code>; pool vẫn đếm nó là "1 kết nối rảnh, sẵn sàng".
            </p>
            <p>
              Kết nối giờ là <b>zombie</b>: hai đầu còn sống, đường nối ở giữa đã đứt.
            </p>
          </>
        ),
        log: log.warn(`${M.name}: idle ${T} s → entry deleted (silent)`),
      },
      (s) => {
        s.t = T;
        s.clock = hhmm(T);
        s.hot = ['mb'];
        s.ct = null;
        s.pool = 'dead';
        s.marks.push({ t: T, label: `NAT xoá (${T} s)`, tone: 'danger', row: 0 });
      },
    );
    step(
      {
        title: 'Phía DB: slot bị chiếm bởi kết nối mồ côi',
        note: (
          <p>
            Trên PostgreSQL, <code>pg_stat_activity</code> vẫn có backend <code>idle</code> cho kết nối này. Nó chiếm một trong{' '}
            <code>max_connections</code> và chỉ được dọn khi keepalive của DB phát hiện, mà mặc định là 2 giờ. Pool 10 kết nối × 20 pod = 200
            slot mồ côi sau mỗi giờ nghỉ, đủ làm đầy DB nhỏ.
          </p>
        ),
        code: sh('pg_stat_activity', 'tcp_keepalives_idle'),
        log: log.os('postgres: 1 idle backend, client unreachable'),
      },
      (s) => {
        s.hot = ['db'];
        s.dbSock = 'ESTABLISHED (mồ côi)';
      },
    );
  } else if (fix !== 'pool' && !(fix === 'keepalive' && idle > KA)) {
    step(
      {
        title: `Chỉ rảnh ${idle} s < ${T} s: NAT vẫn nhớ`,
        note: (
          <p>
            Lần này khoảng rảnh ngắn hơn idle timeout của {M.name}, nên dòng conntrack còn. Đây là lý do lỗi <b>không xảy ra trong giờ làm việc</b>:
            tải đều, kết nối nào cũng được dùng lại trong vài giây. Hãy tăng <b>Thời gian rảnh</b> để xem giờ nghỉ trưa.
          </p>
        ),
        code: sh('conntrack -L'),
        log: log.net(`conntrack: idle ${idle - 5}/${T} s`),
      },
      (s) => {
        s.t = idle - 5;
        s.clock = hhmm(idle - 5);
        s.hot = ['mb'];
        s.ct = { idle: idle - 5 };
      },
    );
  } else if (fix === 'pool' && !poolClose) {
    step(
      {
        title: `Rảnh ${idle} s: chưa tới ngưỡng của pool`,
        note: (
          <p>
            Khoảng rảnh ngắn hơn cả idle timeout của pool ({POOL_IDLE} s) lẫn của {M.name} ({T} s): kết nối vẫn còn sống ở mọi tầng. Cấu hình
            đúng không làm chậm giờ cao điểm.
          </p>
        ),
        log: log.net(`conntrack: idle ${idle - 5}/${T} s`),
      },
      (s) => {
        s.t = idle - 5;
        s.clock = hhmm(idle - 5);
        s.hot = ['mb'];
        s.ct = { idle: idle - 5 };
      },
    );
  }

  /* ---------- Request đầu tiên sau giờ nghỉ ---------- */
  step(
    {
      title: `${hhmm(tReq).slice(0, 5)}: request đầu tiên mượn kết nối`,
      note: poolClose ? (
        <p>
          Request tới, pool không có kết nối rảnh nên <b>mở kết nối mới</b>: bắt tay TCP + TLS + xác thực Postgres, thêm khoảng 5–20 ms. Chậm hơn
          một chút, nhưng chắc chắn sống.
        </p>
      ) : (
        <p>
          Request đầu tiên sau khoảng rảnh mượn kết nối từ pool. Pool {expire ? <b>không kiểm tra</b> : 'kiểm tra nhẹ'} rồi trao luôn: theo nó,
          kết nối vẫn rảnh và tốt. App ghi query vào socket; <code>write()</code> thành công ngay vì chỉ là chép vào buffer của kernel.
        </p>
      ),
      code: poolClose ? 'pool:@life' : 'pool:@validate',
      log: log.app(poolClose ? 'pool: no idle conn → dial db:5432' : 'pool: borrow conn #1'),
    },
    (s) => {
      s.t = tReq;
      s.clock = hhmm(tReq);
      s.hot = ['app'];
      s.pool = poolClose ? 'new' : expire ? 'dead' : 'busy';
      if (poolClose) {
        s.appSock = 'SYN_SENT';
        s.pkt = { key: 'syn2', at: 'a2', layers: [{ text: 'TCP SYN', tone: 'kernel' }], caption: 'kết nối mới' };
      } else s.pkt = sql('q1', 'a2', 'SELECT …');
      s.marks.push({ t: tReq, label: 'request', tone: 'app', row: 1 });
    },
  );

  if (expire && M.rst) {
    step(
      {
        title: 'NAT không nhận ra gói → trả RST',
        note: (
          <>
            <p>
              Gói query tới {M.name}. Không có dòng nào khớp, và nó không phải SYN, nên không thể là kết nối mới. AWS NAT Gateway{' '}
              <b>trả RST</b> về app (không gửi gì sang DB).
            </p>
            <p>
              Kernel của app nhận RST, đóng socket; <code>read()</code> trả <code>ECONNRESET</code>: <b>"connection reset by peer"</b>. Nhưng
              "peer" ở đây không phải DB, mà là NAT. Đọc tcpdump sẽ thấy RST xuất hiện chỉ sau 1 ms, quá nhanh để đi tới DB và về.
            </p>
          </>
        ),
        code: sh('tcp-rst'),
        log: [log.warn(`${M.name}: no entry → RST`), log.warn('app: read: connection reset by peer')],
      },
      (s) => {
        s.hot = ['mb', 'app'];
        s.pkt = { key: 'rst', at: 'a2', layers: [{ text: 'TCP RST', tone: 'danger' }], caption: 'từ NAT, không phải DB' };
        s.appSock = 'CLOSED';
        s.pool = 'closed';
        s.result = '500: connection reset';
        s.resultTone = 'danger';
      },
    );
  } else if (expire) {
    step(
      {
        title: 'Firewall vứt im lặng → app treo',
        note: (
          <>
            <p>
              Gói query tới firewall. Không có dòng khớp và không phải SYN → gói <b>bị vứt</b>, không báo gì. Kernel app chờ ACK, hết RTO thì gửi
              lại: 0.2 s, 0.4 s, 0.8 s… Theo <code>tcp_retries2</code> = 15, kernel cố tới khoảng <b>15 phút</b>.
            </p>
            <p>
              App chỉ thoát nhờ timeout của chính nó (statement/socket timeout 30 s). Không có timeout thì request treo 15 phút, giữ luôn một
              thread/goroutine và một slot pool. Đây là kiểu tệ hơn RST.
            </p>
          </>
        ),
        log: [log.warn('firewall: no state → drop'), log.os('tcp: retransmit 0.2 s, 0.4 s, 0.8 s …'), log.warn('app: i/o timeout after 30 s')],
      },
      (s) => {
        s.hot = ['mb'];
        s.pkt = sql('q1', 'mb', 'SELECT …', { lost: true, caption: 'bị vứt, gửi lại mãi' });
        s.result = '500 sau 30 s: i/o timeout';
        s.resultTone = 'danger';
      },
    );
  } else if (poolClose) {
    step(
      {
        title: 'Kết nối mới đi qua NAT: dòng conntrack mới',
        note: (
          <p>
            SYN là gói hợp lệ để mở dòng mới trong {M.name}. Bắt tay xong, query chạy bình thường. Từ giờ mọi request dùng lại kết nối này cho tới
            lần rảnh tiếp theo.
          </p>
        ),
        log: [log.net(`${M.name}: new entry`), log.ok('query ok (+8 ms bắt tay)')],
      },
      (s) => {
        s.hot = ['mb', 'db'];
        s.pkt = sql('q1', 'db', 'SELECT …');
        s.ct = { idle: 0 };
        s.appSock = 'ESTABLISHED';
        s.dbSock = 'ESTABLISHED';
        s.pool = 'busy';
        s.result = '200 OK (+8 ms)';
        s.resultTone = 'ok';
      },
    );
  } else {
    step(
      {
        title: 'NAT còn nhớ → query tới DB',
        note: (
          <p>
            Dòng conntrack còn đó (nhờ {fix === 'keepalive' && idle > KA ? 'keepalive probe' : 'khoảng rảnh ngắn'}), {M.name} chuyển gói đi như thường. Query
            chạy, response về, request đầu tiên sau giờ nghỉ thành công.
          </p>
        ),
        log: [log.net(`${M.name}: entry hit`), log.ok('query ok')],
      },
      (s) => {
        s.hot = ['mb', 'db'];
        s.pkt = sql('q1', 'db', 'SELECT …');
        s.ct = { idle: 0 };
        s.pool = 'busy';
        s.result = '200 OK';
        s.resultTone = 'ok';
      },
    );
  }

  if (expire) {
    step(
      {
        title: 'Vì sao "vài request đầu" lỗi rồi tự hết',
        note: (
          <p>
            Pool có 10 kết nối và <b>cả 10 đều là zombie</b>. Mỗi request tiếp theo mượn một cái, hỏng, pool vứt nó đi. Sau khoảng 10 request lỗi
            (hoặc sau 10 lần timeout 30 s nếu firewall vứt im lặng), pool chỉ còn kết nối mới và mọi thứ "tự khỏi". Retry tự động che lỗi, nên bug
            sống được nhiều tháng.
          </p>
        ),
        log: log.warn('10 conn × 1 lỗi = 10 request 500 sau mỗi giờ nghỉ'),
      },
      (s) => {
        s.hot = ['app'];
        s.pkt = null;
      },
    );
    step(
      {
        title: 'Validate khi mượn: lưới an toàn, không phải lời giải',
        note: (
          <>
            <p>
              HikariCP gọi <code>isValid()</code> cho kết nối đã rảnh hơn 500 ms; sqlx có <code>test_before_acquire</code>. Với NAT trả RST, việc kiểm
              tra hỏng ngay và pool lấy kết nối khác: người dùng không thấy lỗi.
            </p>
            <p>
              Nhưng với firewall vứt im lặng, chính câu kiểm tra cũng <b>treo</b> tới <code>validationTimeout</code> (vài giây) cho mỗi kết nối
              zombie. Sửa gốc vẫn là: không để kết nối rảnh lâu hơn timeout của thiết bị ở giữa.
            </p>
          </>
        ),
        code: 'pool:@validate',
      },
      (s) => {
        s.hot = ['app'];
      },
    );
  }

  /* ---------- Các tầng timeout ---------- */
  step(
    {
      title: 'Vì sao thiết bị ở giữa phải quên?',
      note: (
        <p>
          Mỗi dòng conntrack tốn bộ nhớ và, với NAT, giữ một <b>cổng nguồn công khai</b>. Một NAT Gateway phục vụ hàng nghìn máy chỉ có khoảng 55
          000 cổng cho mỗi đích. Nếu nhớ mãi mọi kết nối bị bỏ quên (client crash, laptop đóng nắp), bảng sẽ đầy. Nên idle timeout là bắt buộc,
          và thiết bị không thể biết kết nối rảnh của bạn "vẫn còn cần".
        </p>
      ),
      log: log.net(`${M.name}: idle timeout ${T} s (không chỉnh được với AWS NAT GW)`),
    },
    (s) => {
      s.hot = ['mb'];
      s.pkt = null;
    },
  );
  step(
    {
      title: 'Hai kiểu hết hạn: RST nhanh, hay vứt im lặng',
      note: (
        <>
          <p>
            <b>Trả RST</b> (AWS NAT Gateway, NLB): app lỗi ngay <code>ECONNRESET</code>, pool vứt kết nối, validate khi mượn bắt được trong 1 ms.
            Khó chịu nhưng dễ chẩn đoán.
          </p>
          <p>
            <b>Vứt im lặng</b> (Azure LB mặc định, nhiều firewall): app gửi lại nhiều phút, chỉ dừng khi timeout của app hết. Trên dashboard là
            p99 vọt lên 30 s rồi tự hết. Vì vậy mọi lời gọi mạng đều cần timeout rõ ràng.
          </p>
        </>
      ),
      log: M.rst ? log.warn('ECONNRESET sau 1 ms') : log.warn('i/o timeout sau 30 s'),
    },
    (s) => {
      s.hot = ['mb', 'app'];
    },
  );
  step(
    {
      title: 'Quy tắc: kết nối rảnh phải được xử lý trước mốc nhỏ nhất',
      note: (
        <>
          <p>Có ba cách, dùng một hoặc kết hợp:</p>
          <ul>
            <li>
              <b>Pool idle timeout / maxLifetime</b> nhỏ hơn idle timeout của NAT/LB/firewall (vd 240 s &lt; 350 s của NAT, 180 s &lt; 240 s của firewall). Đơn giản và chắc chắn nhất.
            </li>
            <li>
              <b>TCP keepalive</b> với thời gian rảnh nhỏ (30–60 s), đặt theo socket. Giữ kết nối sống, phát hiện đầu kia chết.
            </li>
            <li>
              <b>Validate khi mượn</b> làm lưới an toàn cuối cùng.
            </li>
          </ul>
        </>
      ),
      code: 'pool:@idle,@life,@ka',
    },
    (s) => {
      s.hot = [];
      s.pkt = null;
    },
  );
  step(
    {
      title: 'Keepalive đặt theo socket, đừng tin mặc định',
      note: (
        <>
          <p>
            Ba tham số: <code>TCP_KEEPIDLE</code> (rảnh bao lâu thì bắt đầu probe), <code>TCP_KEEPINTVL</code> (cách nhau bao lâu),{' '}
            <code>TCP_KEEPCNT</code> (bao nhiêu probe không trả lời thì bỏ). Mặc định Linux 7200 / 75 / 9. Thư viện thường cho đặt idle theo
            socket: Go <code>net.Dialer.KeepAlive</code> (mặc định 15 s), Node <code>keepAliveInitialDelayMillis</code>, Npgsql{' '}
            <code>TcpKeepAliveTime</code>, reqwest <code>tcp_keepalive</code>.
          </p>
          <p>
            Bẫy: pgjdbc <code>tcpKeepAlive=true</code> chỉ bật SO_KEEPALIVE, thời gian vẫn theo sysctl 7200 s. Với Java, dùng{' '}
            <code>keepaliveTime</code> của HikariCP (ping ở tầng ứng dụng) thay thế.
          </p>
        </>
      ),
      code: 'pool:@ka',
      log: log.os('setsockopt(SO_KEEPALIVE=1, TCP_KEEPIDLE=60)'),
    },
    (s) => {
      s.hot = ['app'];
    },
  );
  step(
    {
      title: 'Tầng HTTP: keep-alive và lỗi 502 ngẫu nhiên',
      note: (
        <>
          <p>
            Cùng bài toán ở HTTP: ALB giữ kết nối keep-alive tới server Node, idle timeout <b>60 s</b>. Nhưng Node mặc định{' '}
            <code>keepAliveTimeout</code> = <b>5 s</b>. Sau 5 s rảnh, Node đóng kết nối, đúng lúc ALB vừa gửi request mới vào đó. Request rơi vào
            socket đang đóng → RST → ALB trả <b>502</b> cho người dùng.
          </p>
          <p>Lỗi chỉ 0.1% request, ngẫu nhiên, không có log ở app: rất khó tìm.</p>
        </>
      ),
      code: 'pool:@http',
      log: log.warn('ALB: 502, target reset connection (elb_502_count +1)'),
    },
    (s) => {
      s.ladder = 'race';
    },
  );
  step(
    {
      title: 'Thứ tự đúng: client bỏ trước, server bỏ sau',
      note: (
        <>
          <p>
            Bên <b>gửi request</b> (client) phải bỏ kết nối rảnh <b>trước</b> bên nhận (server). Ở mỗi chặng: idle timeout của client &lt; của
            server.
          </p>
          <p>
            App gọi upstream qua ALB: HTTP client 50 s &lt; ALB 60 s. ALB gọi Node: ALB 60 s &lt; Node <code>keepAliveTimeout</code> 65 s (và{' '}
            <code>headersTimeout</code> lớn hơn nữa). Nginx gọi upstream: <code>keepalive_timeout</code> của upstream cũng phải lớn hơn của nginx.
          </p>
        </>
      ),
      code: 'pool:@http',
      log: log.ok('client 50 s < ALB 60 s < server 65 s'),
    },
    (s) => {
      s.ladder = 'fixrace';
    },
  );
  step(
    {
      title: 'Tự kiểm: ss, conntrack, tcpdump',
      note: (
        <>
          <p>
            <code>ss -tno</code> cho thấy socket có <code>timer:(keepalive,…)</code> hay không. <code>conntrack -L</code> trên firewall Linux cho thấy
            dòng còn bao nhiêu giây. tcpdump lọc RST: nếu RST tới gần như ngay lập tức, nó đến từ thiết bị ở giữa chứ không phải từ DB.
          </p>
          <p>
            Tái hiện: mở một kết nối, ngủ lâu hơn timeout nghi ngờ (vd <code>sleep 400</code> trong <code>psql</code> rồi <code>SELECT 1</code>), xem
            có lỗi không. Bài kiểm tra 7 phút này tiết kiệm nhiều ngày đoán mò.
          </p>
        </>
      ),
      code: sh('ss -tno', 'conntrack -L', 'tcp-rst'),
    },
    (s) => {
      s.ladder = 'db';
    },
  );
  step(
    {
      title: 'Retry: chỉ khi chắc chắn an toàn',
      note: (
        <p>
          Nhiều đội "sửa" bằng retry mọi lỗi kết nối. Với <code>SELECT</code> thì được. Với <code>INSERT</code> hay gọi API thanh toán, lỗi có thể
          xảy ra <b>sau khi</b> server đã xử lý (response mất trên đường về), retry sẽ ghi hai lần. Chỉ retry tự động khi lỗi xảy ra lúc gửi trên
          kết nối mượn từ pool, hoặc khi thao tác có idempotency key. Retry là lưới an toàn, cấu hình timeout đúng mới là sửa gốc.
        </p>
      ),
      log: log.app('retry: chỉ cho thao tác idempotent'),
    },
    (s) => {
      s.hot = ['app'];
    },
  );
  step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            NAT, load balancer và firewall có trạng thái đều <b>quên kết nối rảnh</b> mà không báo. TCP không tự gửi gì khi rảnh, keepalive mặc định
            2 giờ là quá muộn. Hãy để pool/HTTP client tự bỏ kết nối rảnh trước mốc nhỏ nhất trên đường đi, hoặc bật keepalive ngắn; và giữ thứ tự
            client &lt; server ở mọi chặng keep-alive.
          </p>
          <p>
            Thử đổi Inputs: <b>Thời gian rảnh</b> 60 s / 400 s / 1 giờ, thiết bị <b>{mbKey === 'nat' ? 'firewall vứt im lặng' : 'NAT trả RST'}</b>,
            và từng cách sửa.
          </p>
        </>
      ),
    },
    (s) => {
      s.hot = [];
    },
  );
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CONN_TXT: Record<Conn, [string, Tone]> = {
  idle: ['rảnh, sẵn sàng', 'app'],
  busy: ['đang dùng', 'ok'],
  dead: ['rảnh (đã chết)', 'danger'],
  closed: ['đã đóng', 'muted'],
  new: ['đang mở mới', 'kernel'],
};

function Row({ k, v, tone }: { k: string; v: string; tone?: Tone }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
      <span style={{ color: 'var(--muted)', whiteSpace: 'nowrap' }}>{k}</span>
      <b style={{ fontFamily: 'var(--mono)', fontSize: 12, color: tone ? `var(--c-${tone})` : undefined, textAlign: 'right' }}>{v}</b>
    </div>
  );
}

function Ladder({ mode, T, name }: { mode: S['ladder']; T: number; name: string }) {
  const rows: { k: string; v: number; tone: Tone }[] =
    mode === 'db'
      ? [
          { k: 'TCP keepalive mặc định', v: 7200, tone: 'muted' },
          { k: `${name} idle`, v: T, tone: 'danger' },
          { k: 'pool idleTimeout (đúng)', v: T >= 350 ? 240 : 180, tone: 'ok' },
          { k: 'keepalive đặt riêng', v: 60, tone: 'ok' },
        ]
      : mode === 'race'
        ? [
            { k: 'ALB idle (client)', v: 60, tone: 'kernel' },
            { k: 'Node keepAliveTimeout', v: 5, tone: 'danger' },
          ]
        : [
            { k: 'HTTP client của app', v: 50, tone: 'ok' },
            { k: 'ALB idle', v: 60, tone: 'kernel' },
            { k: 'Node keepAliveTimeout', v: 65, tone: 'ok' },
          ];
  const max = mode === 'db' ? 7200 : 70;
  const scale = (v: number) => (mode === 'db' ? Math.log10(v + 1) / Math.log10(max + 1) : v / max);
  return (
    <div className="minitable tone-muted" style={{ padding: '6px 10px', height: '100%' }}>
      <div style={{ fontWeight: 600, fontSize: 14 }}>
        {mode === 'db' ? 'Các mốc idle (giây, thang log)' : mode === 'race' ? 'HTTP keep-alive: SAI thứ tự → 502' : 'HTTP keep-alive: client < LB < server'}
      </div>
      {rows.map((r) => (
        <div key={r.k} style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, fontSize: 12.5 }}>
          <span style={{ width: 160, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.k}</span>
          <span style={{ flex: 1, height: 10, background: 'var(--panel-2)', borderRadius: 5, position: 'relative' }}>
            <span
              style={{
                position: 'absolute',
                left: 0,
                top: 0,
                bottom: 0,
                width: `${Math.max(3, scale(r.v) * 100)}%`,
                background: `var(--c-${r.tone})`,
                borderRadius: 5,
              }}
            />
          </span>
          <b style={{ width: 44, textAlign: 'right', fontFamily: 'var(--mono)', fontSize: 12 }}>{r.v} s</b>
        </div>
      ))}
    </div>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const M = MB[String(inputs.mb ?? 'nat')] ?? MB.nat;
  const idle = Number(inputs.idle ?? 3600);
  const hot = (k: string) => s.hot.includes(k);
  const [ptxt, ptone] = CONN_TXT[s.pool];
  const pk = s.pkt;
  // Trục thời gian
  const AX0 = 60;
  const AX1 = 900;
  const tmax = idle + Math.max(30, idle * 0.08);
  const tx = (t: number) => AX0 + (Math.min(t, tmax) / tmax) * (AX1 - AX0);
  const AY = 378;
  return (
    <Stage label="Kết nối rảnh trong pool bị NAT/firewall xoá">
      <Label x={20} y={30} size={18} weight={700}>
        Kết nối rảnh qua {M.name}
      </Label>
      <Label x={940} y={30} anchor="end" size={16} mono>
        {s.clock}
      </Label>

      <Box x={20} y={50} w={250} h={196} title="API · pool 10 kết nối" sub={APP_IP} tone="app" active={hot('app')}>
        <Pill x={12} y={50} text={`kết nối #1: ${ptxt}`} tone={ptone} solid={s.pool === 'dead'} />
        <Html x={10} y={80} w={230} h={110}>
          <div style={{ fontSize: 13.5, lineHeight: 1.6 }}>
            <Row k="kernel app" v={s.appSock} tone={s.appSock === 'CLOSED' ? 'danger' : undefined} />
            <Row k="request" v={s.result} tone={s.resultTone} />
          </div>
        </Html>
      </Box>
      <Box x={355} y={50} w={250} h={196} title={M.name} sub={M.sub} tone={s.ct ? 'net' : 'danger'} active={hot('mb')}>
        <Html x={10} y={50} w={230} h={140}>
          <div className={`minitable tone-${s.ct ? 'net' : 'danger'}`}>
            <div className="minitable-title" style={{ fontSize: 13.5 }}>
              Bảng conntrack
            </div>
            <table>
              <tbody>
                {s.ct ? (
                  <>
                    <tr>
                      <td>10.0.3.7 → db:5432</td>
                    </tr>
                    <tr className={s.ct.idle > M.timeout * 0.7 ? 'is-hl' : undefined}>
                      <td>
                        rảnh {s.ct.idle} / {M.timeout} s
                      </td>
                    </tr>
                  </>
                ) : (
                  <tr>
                    <td className="minitable-empty">(đã xoá: không còn nhớ)</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Html>
      </Box>
      <Box x={690} y={50} w={250} h={196} title="PostgreSQL" sub="db.partner.vn:5432" tone="kernel" active={hot('db')}>
        <Html x={10} y={50} w={230} h={140}>
          <div style={{ fontSize: 13.5, lineHeight: 1.6 }}>
            <Row k="kernel DB" v={s.dbSock.replace(' (mồ côi)', '')} />
            <Row k="backend" v={s.dbSock.includes('mồ côi') ? 'idle, mồ côi' : s.dbSock === 'CLOSED' ? 'đã thoát' : 'idle'} tone={s.dbSock.includes('mồ côi') ? 'danger' : undefined} />
            <Row k="keepalive DB" v="7200 s" />
          </div>
        </Html>
      </Box>

      <Wire from={[270, 150]} to={[355, 150]} tone="net" />
      <Wire from={[605, 150]} to={[690, 150]} tone="net" />
      <line x1={X.app} x2={X.db} y1={LANE} y2={LANE} style={{ stroke: 'var(--line-2)', strokeWidth: 1.2, strokeDasharray: '2 6' }} />
      {(['app', 'mb', 'db'] as Where[]).map((w) => (
        <line key={w} x1={X[w]} x2={X[w]} y1={246} y2={LANE - 14} style={{ stroke: 'var(--line-2)', strokeWidth: 1.2, strokeDasharray: '2 4' }} />
      ))}
      {pk && <Packet key={pk.key} x={X[pk.at]} y={LANE} layers={pk.layers} caption={pk.caption} />}
      {pk?.lost && (
        <Label x={X[pk.at] + 70} y={LANE + 6} size={18} tone="danger" weight={700}>
          ✕
        </Label>
      )}

      {/* Trục thời gian */}
      <line x1={AX0} x2={AX1} y1={AY} y2={AY} style={{ stroke: 'var(--muted)', strokeWidth: 1.5 }} markerEnd="url(#arrow-muted)" />
      <Label x={AX0 - 8} y={AY + 4} anchor="end" size={12} tone="muted">
        t
      </Label>
      <rect x={AX0} y={AY - 5} width={Math.max(0, tx(s.t) - AX0)} height={10} rx={3} style={{ fill: 'var(--c-app)', opacity: 0.25, transition: 'width var(--dur)' }} />
      {s.probes.map((p) => (
        <line key={p} x1={tx(p)} x2={tx(p)} y1={AY - 9} y2={AY + 9} style={{ stroke: 'var(--c-ok)', strokeWidth: 2 }} />
      ))}
      {s.probes.length > 0 && (
        <Label x={tx(s.probes[0])} y={AY - 14} size={12} tone="ok">
          keepalive mỗi 60 s
        </Label>
      )}
      {s.marks.map((m) => (
        <g key={m.label}>
          <line x1={tx(m.t)} x2={tx(m.t)} y1={AY - 12} y2={AY + 12} style={{ stroke: `var(--c-${m.tone})`, strokeWidth: 2.5 }} />
          <Label x={tx(m.t)} y={m.row === 0 ? AY - 16 : AY + 26} anchor={tx(m.t) > 800 ? 'end' : tx(m.t) < 120 ? 'start' : 'middle'} size={12.5} tone={m.tone}>
            {m.label}
          </Label>
        </g>
      ))}

      <Html x={20} y={418} w={500} h={116}>
        <Ladder mode={s.ladder} T={M.timeout} name={M.name} />
      </Html>
      <Html x={540} y={418} w={400} h={116}>
        <div className="minitable tone-kernel" style={{ padding: '6px 10px', height: '100%', fontSize: 13, lineHeight: 1.5 }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>Ai biết kết nối đã chết?</div>
          <Row k="pool" v={s.pool === 'dead' ? 'không' : s.pool === 'closed' || s.pool === 'new' ? 'đã thay' : 'còn sống'} tone={s.pool === 'dead' ? 'danger' : undefined} />
          <Row k={M.name} v={s.ct ? 'đang nhớ' : 'đã quên'} tone={s.ct ? undefined : 'danger'} />
          <Row k="PostgreSQL" v={s.dbSock.includes('mồ côi') ? 'không (2 giờ sau)' : s.dbSock === 'CLOSED' ? 'đã đóng sạch' : 'còn sống'} tone={s.dbSock.includes('mồ côi') ? 'danger' : undefined} />
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần biết?</h2>
      <p>
        Lỗi kết nối rảnh có dấu hiệu rất riêng: xảy ra <b>sau một khoảng yên lặng</b> (giờ nghỉ trưa, đêm, sáng thứ Hai, môi trường staging ít
        người dùng), chỉ vài request đầu, retry thì khỏi. Log ghi <code>connection reset by peer</code>, <code>broken pipe</code>,{' '}
        <code>EOF</code>, <code>i/o timeout</code>, Hikari báo <code>Connection is not available</code> hay <code>Failed to validate connection</code>.
        Nguyên nhân hầu như luôn là một thiết bị có trạng thái ở giữa đã quên kết nối.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          NAT, load balancer L4, firewall có trạng thái (kể cả iptables conntrack, security group) giữ <b>bảng kết nối</b>. Dòng rảnh quá idle
          timeout bị xoá, thường <b>không báo</b> cho hai đầu.
        </li>
        <li>
          TCP <b>không gửi gì</b> khi không có dữ liệu. Hai kernel vẫn ESTABLISHED; pool vẫn đếm là kết nối tốt.
        </li>
        <li>
          Gói tiếp theo tới thiết bị không còn nhớ: hoặc bị trả <b>RST</b> (lỗi nhanh, ECONNRESET), hoặc bị <b>vứt</b> (treo tới timeout).
        </li>
        <li>
          <b>TCP keepalive</b>: sau <code>tcp_keepalive_time</code> rảnh, kernel gửi probe; không trả lời sau <code>probes</code> lần cách nhau{' '}
          <code>intvl</code> thì báo lỗi. Mặc định Linux 7200 / 75 / 9: phát hiện sau hơn 2 giờ. Đặt theo socket (TCP_KEEPIDLE) thay vì sửa sysctl
          toàn máy.
        </li>
      </ul>

      <h2>Idle timeout hay gặp</h2>
      <table>
        <thead>
          <tr>
            <th>Thiết bị</th>
            <th>Idle timeout</th>
            <th>Khi hết hạn</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>AWS NAT Gateway</td>
            <td>350 s (cố định)</td>
            <td>Trả RST khi gói tới sau đó</td>
          </tr>
          <tr>
            <td>AWS NLB (TCP)</td>
            <td>350 s (chỉnh được 60–6000 s)</td>
            <td>Trả RST</td>
          </tr>
          <tr>
            <td>AWS ALB</td>
            <td>60 s (chỉnh được)</td>
            <td>Đóng kết nối HTTP rảnh</td>
          </tr>
          <tr>
            <td>Azure Load Balancer / NAT</td>
            <td>4 phút (tối đa 100/120 phút)</td>
            <td>Vứt im lặng, trừ khi bật TCP reset</td>
          </tr>
          <tr>
            <td>GCP Cloud NAT</td>
            <td>1200 s (TCP established)</td>
            <td>Xoá mapping</td>
          </tr>
          <tr>
            <td>Linux conntrack</td>
            <td>432000 s (5 ngày), nhưng hay bị chỉnh xuống</td>
            <td>Vứt / tuỳ rule</td>
          </tr>
          <tr>
            <td>Node.js http server</td>
            <td>keepAliveTimeout 5 s</td>
            <td>Đóng kết nối keep-alive</td>
          </tr>
          <tr>
            <td>nginx</td>
            <td>keepalive_timeout 75 s</td>
            <td>Đóng kết nối keep-alive</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp / hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Đã bật keepalive rồi"</b> nhưng chỉ bật SO_KEEPALIVE, thời gian vẫn 7200 s. pgjdbc <code>tcpKeepAlive=true</code> là ví dụ: không đổi
          thời gian thì vô tác dụng với NAT 350 s.
        </li>
        <li>
          <b>maxLifetime quá dài hoặc 0</b>. HikariCP khuyên đặt maxLifetime ngắn hơn vài giây so với mọi giới hạn của hạ tầng; Go{' '}
          <code>database/sql</code> mặc định không giới hạn <code>ConnMaxIdleTime</code>.
        </li>
        <li>
          <b>Client timeout lớn hơn server.</b> Node sau ALB với <code>keepAliveTimeout</code> mặc định 5 s là nguồn 502 kinh điển. Sửa:{' '}
          <code>keepAliveTimeout</code> &gt; idle của ALB, <code>headersTimeout</code> lớn hơn nữa.
        </li>
        <li>
          <b>Retry che lỗi.</b> Retry mù với query ghi có thể ghi hai lần. Chỉ retry tự động với lỗi kết nối xảy ra <b>trước</b> khi gửi, hoặc
          với thao tác idempotent.
        </li>
        <li>
          <b>Tăng idle timeout của LB lên rất lớn</b> chỉ dời lỗi, và làm bảng kết nối phình. Hãy để client tự dọn.
        </li>
      </ul>

      <h2>Liên hệ thực tế: lệnh tự kiểm</h2>
      <pre>
        <code>{`# Socket có keepalive không, còn bao lâu tới probe
ss -tno state established '( dport = :5432 )'

# Tham số mặc định của kernel
sysctl net.ipv4.tcp_keepalive_time net.ipv4.tcp_keepalive_intvl net.ipv4.tcp_keepalive_probes

# Tái hiện: giữ một kết nối rảnh 400 s rồi dùng lại
psql "$DATABASE_URL" -c 'SELECT 1' -c 'SELECT pg_sleep(0)' &&
  (echo 'SELECT 1;'; sleep 400; echo 'SELECT 1;') | psql "$DATABASE_URL"

# RST tới từ đâu? Xem độ trễ giữa gói gửi và RST
sudo tcpdump -ni any 'port 5432 and (tcp[tcpflags] & tcp-rst != 0)'

# PostgreSQL: backend rảnh lâu, và keepalive phía server
SELECT pid, client_addr, now() - state_change AS idle FROM pg_stat_activity WHERE state = 'idle' ORDER BY idle DESC;
ALTER SYSTEM SET tcp_keepalives_idle = 60;  -- rồi SELECT pg_reload_conf();`}</code>
      </pre>

      <h2>Góc Middle: chọn giá trị</h2>
      <ol>
        <li>Liệt kê mọi thiết bị trên đường đi và idle timeout của từng cái. Lấy mốc nhỏ nhất, gọi là T.</li>
        <li>Pool: idle timeout ≈ 0.7·T, maxLifetime vài chục phút (và ngắn hơn giới hạn của DB proxy như PgBouncer, RDS Proxy).</li>
        <li>Nếu cần giữ kết nối rảnh (minIdle &gt; 0): TCP keepalive hoặc keepalive của pool &lt; T, ví dụ 60 s.</li>
        <li>HTTP: idle timeout của client &lt; LB &lt; server ở mọi chặng.</li>
        <li>Đặt timeout cho mọi thao tác mạng, để kiểu "vứt im lặng" không treo request 15 phút.</li>
      </ol>
      <p>
        Bài liên quan: <a href="#/lesson/tcp-teardown">Đóng kết nối TCP, RST</a>, <a href="#/lesson/nat">NAT</a>,{' '}
        <a href="#/lesson/connection-pool">Connection pool</a>, <a href="#/lesson/load-balancing">Load balancing</a>,{' '}
        <a href="#/lesson/heartbeat">Heartbeat</a>, <a href="#/lesson/retry-backoff">Retry & backoff</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'tcp-keepalive-timeouts',
  section: 'net',
  order: 146,
  stage: 4,
  level: 'Middle',
  title: 'Kết nối rảnh bị cắt & keepalive',
  short: 'Idle timeout, RST, connection pool',
  summary:
    'Lỗi connection reset sau giờ nghỉ trưa: NAT, load balancer và firewall âm thầm xoá kết nối rảnh; TCP keepalive, timeout của pool và các tầng timeout phải khớp nhau.',
  code: [
    { name: 'pool', lang: 'go', source: '', variants: POOL, caption: 'Cấu hình pool DB và HTTP client' },
    { name: 'keepalive.sh', lang: 'shell', source: SH, caption: 'Quan sát keepalive, conntrack, RST' },
  ],
  inputs: [
    {
      key: 'idle',
      label: 'Thời gian rảnh',
      type: 'select',
      options: [
        { value: '3600', label: 'Nghỉ trưa 1 giờ' },
        { value: '400', label: '400 s (gần 7 phút)' },
        { value: '60', label: '60 s (giờ cao điểm)' },
      ],
    },
    {
      key: 'mb',
      label: 'Thiết bị ở giữa',
      type: 'select',
      options: [
        { value: 'nat', label: 'NAT Gateway (350 s, trả RST)' },
        { value: 'fw', label: 'Firewall/LB (240 s, vứt im lặng)' },
      ],
    },
    {
      key: 'fix',
      label: 'Cách phòng',
      type: 'select',
      options: [
        { value: 'none', label: 'Chưa cấu hình gì' },
        { value: 'keepalive', label: 'TCP keepalive 60 s' },
        { value: 'pool', label: 'Pool idleTimeout ≈ 0.7 × timeout' },
      ],
    },
  ],
  defaults: { idle: '3600', mb: 'nat', fix: 'none' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'App · request' },
    { tone: 'net', label: 'NAT/firewall · conntrack' },
    { tone: 'kernel', label: 'TCP · DB' },
    { tone: 'danger', label: 'Bị xoá / RST / lỗi' },
    { tone: 'ok', label: 'Keepalive · cách sửa' },
  ],
};

export default lesson;
