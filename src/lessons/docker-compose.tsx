import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Scenario = 'host' | 'c2c' | 'restart';
type Node = 'laptop' | 'nat' | 'bridge' | 'api' | 'db' | 'cache' | 'dns' | 'vol';
type SvcState = 'none' | 'starting' | 'running' | 'healthy' | 'exited' | 'error';
type SvcName = 'api' | 'db' | 'cache';

interface Svc {
  state: SvcState;
  proc: string;
}

interface S {
  net: boolean;
  vol: boolean;
  svc: Record<SvcName, Svc>;
  nat: string[][];
  natHl: boolean;
  dns: string[][];
  dnsHl: number[];
  pkt: null | { key: string; at: Node; layers: PacketLayer[]; caption?: string };
  active: Node[];
  rows: number;
  volHl: boolean;
  tbl: null | { title: string; head: string[]; rows: string[][]; tone: Tone };
  resolvHl: boolean;
  browser: string;
}

const LAPTOP = '192.168.1.5';
const HOST = '192.168.1.20';
const IP: Record<SvcName, string> = { db: '172.20.0.2', cache: '172.20.0.3', api: '172.20.0.4' };

const AT: Record<Node, [number, number]> = {
  laptop: [112, 200],
  nat: [316, 196],
  bridge: [600, 277],
  api: [521, 228],
  db: [687, 228],
  cache: [800, 228],
  dns: [316, 368],
  vol: [770, 307],
};

const COMPOSE = `# docker-compose.yml (project "shop")
services:
  api:
    build: .
    ports:
      - "8080:3000"                 # host:container
    environment:
      DATABASE_URL: postgres://app:secret@db:5432/shop
      REDIS_URL: redis://cache:6379
    depends_on:                     # dạng ngắn [db, cache] chỉ chờ START
      db:
        condition: service_healthy  # chờ healthcheck OK
      cache:
        condition: service_started
    restart: unless-stopped
  db:
    image: postgres:16
    environment:
      POSTGRES_USER: app
      POSTGRES_PASSWORD: secret
      POSTGRES_DB: shop
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD", "pg_isready", "-U", "app", "-d", "shop"]
      interval: 5s
      retries: 5
  cache:
    image: redis:7
volumes:
  pgdata:
`;

const DB: CodeFile['variants'] = {
  go: {
    file: 'main.go',
    source: `// api/main.go: kết nối bằng TÊN service, không bằng IP (pgx + go-redis)
func main() {
	ctx := context.Background()
	pool, _ := pgxpool.New(ctx, os.Getenv("DATABASE_URL")) // ...@db:5432/shop «pool»
	opt, _ := redis.ParseURL(os.Getenv("REDIS_URL"))        // redis://cache:6379 «redis»
	rdb := redis.NewClient(opt) «redis»

	http.HandleFunc("GET /orders/{id}", func(w http.ResponseWriter, r *http.Request) { «route»
		key := "order:" + r.PathValue("id") «route»
		if v, err := rdb.Get(r.Context(), key).Result(); err == nil { «get»
			w.Write([]byte(v)) // cache hit «hit»
			return «hit»
		}
		rows, _ := pool.Query(r.Context(), "SELECT * FROM orders WHERE id = $1", r.PathValue("id")) «query»
		order, err := pgx.CollectOneRow(rows, pgx.RowToMap) «query»
		if err != nil { // DB restart: pool tự bỏ kết nối hỏng, lần sau nối lại «dberr»
			http.Error(w, "db unavailable", http.StatusServiceUnavailable) «dberr»
			return
		}
		body, _ := json.Marshal(order)
		rdb.Set(r.Context(), key, body, 60*time.Second) «set»
		w.Write(body) «respond»
	})
	http.ListenAndServe(":3000", nil)
}
`,
  },
  node: {
    file: 'db.ts',
    source: `// api/src/db.ts: kết nối bằng TÊN service, không bằng IP (express + pg + redis)
import express from "express";
import { Pool } from "pg";
import { createClient } from "redis";

const pool = new Pool({ connectionString: process.env.DATABASE_URL }); // ...@db:5432/shop «pool»
const redis = createClient({ url: process.env.REDIS_URL });             // redis://cache:6379 «redis»
await redis.connect();
// thiếu dòng này: DB restart → lỗi của client nhàn rỗi làm sập cả tiến trình «dberr»
pool.on("error", (err) => console.error("pg pool:", err.message)); «dberr»

const app = express();
app.get("/orders/:id", async (req, res) => { «route»
  const key = "order:" + req.params.id;
  const cached = await redis.get(key); «get»
  if (cached) return res.json(JSON.parse(cached)); «hit»
  try {
    const { rows } = await pool.query("SELECT * FROM orders WHERE id = $1", [req.params.id]); «query»
    await redis.set(key, JSON.stringify(rows[0]), { EX: 60 }); «set»
    res.json(rows[0]); «respond»
  } catch {
    res.status(503).send("db unavailable"); «dberr»
  }
});
app.listen(3000);
`,
  },
  java: {
    file: 'OrderController.java',
    source: `// OrderController.java: kết nối bằng TÊN service, không bằng IP
// compose đặt env cho Spring Boot (HikariCP + Lettuce):
//   SPRING_DATASOURCE_URL=jdbc:postgresql://db:5432/shop «pool»
//   SPRING_DATA_REDIS_URL=redis://cache:6379 «redis»
@RestController
class OrderController {
  private final JdbcTemplate jdbc;            // dùng pool HikariCP «pool»
  private final StringRedisTemplate redis; «redis»
  private final ObjectMapper json;
  OrderController(JdbcTemplate jdbc, StringRedisTemplate redis, ObjectMapper json) {
    this.jdbc = jdbc; this.redis = redis; this.json = json;
  }

  @GetMapping("/orders/{id}") «route»
  ResponseEntity<String> get(@PathVariable long id) { «route»
    String cached = redis.opsForValue().get("order:" + id); «get»
    if (cached != null) return ResponseEntity.ok(cached); «hit»
    try {
      var row = jdbc.queryForMap("SELECT * FROM orders WHERE id = ?", id); «query»
      String body = json.writeValueAsString(row);
      redis.opsForValue().set("order:" + id, body, Duration.ofSeconds(60)); «set»
      return ResponseEntity.ok(body); «respond»
    } catch (DataAccessException e) { // DB restart: Hikari bỏ kết nối hỏng, mở lại sau «dberr»
      return ResponseEntity.status(503).body("db unavailable"); «dberr»
    }
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: kết nối bằng TÊN service, không bằng IP (Npgsql + StackExchange.Redis)
using Npgsql;
using StackExchange.Redis;

var builder = WebApplication.CreateBuilder(args);
// compose đặt ConnectionStrings__Db=Host=db;Port=5432;Database=shop;...
var db = NpgsqlDataSource.Create(builder.Configuration.GetConnectionString("Db")!); «pool»
var redis = ConnectionMultiplexer.Connect("cache:6379").GetDatabase(); // tên service «redis»
var app = builder.Build();

app.MapGet("/orders/{id}", async (long id) => { «route»
    var cached = await redis.StringGetAsync($"order:{id}"); «get»
    if (cached.HasValue) return Results.Content(cached, "application/json"); «hit»
    try {
        await using var cmd = db.CreateCommand("SELECT row_to_json(o)::text FROM orders o WHERE id = $1"); «query»
        cmd.Parameters.AddWithValue(id); «query»
        var json = (string)(await cmd.ExecuteScalarAsync())!; «query»
        await redis.StringSetAsync($"order:{id}", json, TimeSpan.FromSeconds(60)); «set»
        return Results.Content(json, "application/json"); «respond»
    } catch (NpgsqlException) { // DB restart: pool bỏ kết nối hỏng, mở lại sau «dberr»
        return Results.StatusCode(503); «dberr»
    }
});
app.Run("http://0.0.0.0:3000");
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: kết nối bằng TÊN service, không bằng IP (axum + sqlx + redis)
#[derive(Clone)]
struct App { pool: PgPool, redis: redis::aio::ConnectionManager }

async fn order(State(mut s): State<App>, Path(id): Path<i64>) -> Result<String, StatusCode> { «route»
    let key = format!("order:{id}"); «route»
    if let Ok(Some(v)) = s.redis.get::<_, Option<String>>(&key).await { «get»
        return Ok(v); // cache hit «hit»
    }
    let (body,): (String,) = sqlx::query_as("SELECT row_to_json(o)::text FROM orders o WHERE id = $1") «query»
        .bind(id).fetch_one(&s.pool).await «query»
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?; // DB restart → 503, pool tự nối lại «dberr»
    let _: redis::RedisResult<()> = s.redis.set_ex(&key, &body, 60).await; «set»
    Ok(body) «respond»
}

#[tokio::main]
async fn main() {
    let pool = PgPool::connect(&env::var("DATABASE_URL").unwrap()).await.unwrap(); // ...@db:5432/shop «pool»
    let client = redis::Client::open(env::var("REDIS_URL").unwrap()).unwrap();     // redis://cache:6379 «redis»
    let redis = client.get_connection_manager().await.unwrap(); «redis»
    let app = Router::new().route("/orders/{id}", get(order)).with_state(App { pool, redis });
    axum::serve(TcpListener::bind("0.0.0.0:3000").await.unwrap(), app).await.unwrap();
}
`,
  },
};

const TERMINAL = `# chạy trên host prod-01 (${HOST})
docker compose up -d
docker network inspect shop_default -f '{{range .Containers}}{{.Name}} {{.IPv4Address}} {{end}}'
sudo iptables -t nat -L DOCKER -n
curl http://${HOST}:8080/orders/42          # gõ từ laptop ${LAPTOP}
docker compose exec api getent hosts cache
docker compose exec api cat /etc/resolv.conf
docker compose restart db
docker compose ps
docker compose down        # xoá container + network, GIỮ volume pgdata
docker compose down -v     # xoá luôn volume: mất dữ liệu!
`;

const SVC_POS: Record<SvcName, number> = { api: 444, db: 610, cache: 776 };

/* ---------------- Build ---------------- */

function build(inputs: Record<string, unknown>) {
  const scenario = (['host', 'c2c', 'restart'].includes(String(inputs.scenario)) ? String(inputs.scenario) : 'host') as Scenario;
  const healthy = inputs.healthy === undefined ? true : Boolean(inputs.healthy);

  const r = recorder<S>({
    net: false,
    vol: false,
    svc: {
      api: { state: 'none', proc: 'node :3000' },
      db: { state: 'none', proc: 'postgres :5432' },
      cache: { state: 'none', proc: 'redis :6379' },
    },
    nat: [],
    natHl: false,
    dns: [],
    dnsHl: [],
    pkt: null,
    active: [],
    rows: 1204,
    volHl: false,
    tbl: null,
    resolvHl: false,
    browser: '',
  });
  const s = r.state;
  const go = (at: Node, key: string, layers: PacketLayer[], caption?: string, extra: Node[] = []) => {
    s.pkt = { key, at, layers, caption };
    s.active = [at, ...extra];
  };
  const clear = () => {
    s.pkt = null;
    s.active = [];
    s.natHl = false;
    s.dnsHl = [];
    s.volHl = false;
    s.resolvHl = false;
  };
  const addDns = (n: SvcName) => {
    s.dns.push([n, IP[n]]);
    s.dnsHl = [s.dns.length - 1];
  };

  /* ---------- 0. compose up ---------- */
  r.step({
    title: 'Một file compose: API + Postgres + Redis',
    note: (
      <>
        <p>
          Thay vì gõ 3 lệnh <code>docker run</code> dài với cờ mạng, volume, biến môi trường, ta mô tả cả hệ thống trong{' '}
          <code>docker-compose.yml</code>: service <code>api</code> (build từ Dockerfile), <code>db</code> (postgres:16) và{' '}
          <code>cache</code> (redis:7).
        </p>
        <p>
          Chú ý <code>DATABASE_URL</code> trỏ tới <code>db:5432</code> và <code>REDIS_URL</code> trỏ tới <code>cache:6379</code>: dùng{' '}
          <b>tên service</b> chứ không phải IP hay localhost. Cả bài xoay quanh việc cái tên đó biến thành gói tin tới đúng container ra sao.
        </p>
      </>
    ),
    code: 'docker-compose.yml:2-9',
    log: log.app('docker-compose.yml: 3 services, 1 volume'),
  });

  r.step(
    {
      title: 'compose up: tạo network shop_default và volume',
      note: (
        <>
          <p>
            Compose tạo một <b>user-defined bridge network</b> tên <code>shop_default</code>. Trên host, đó là một switch ảo (Linux bridge){' '}
            <code>br-3f2a</code> với dải <code>172.20.0.0/16</code>, host giữ địa chỉ gateway <code>172.20.0.1</code>.
          </p>
          <p>
            Nó cũng tạo volume <code>shop_pgdata</code>: một thư mục do Docker quản lý trong <code>/var/lib/docker/volumes/</code>, sống
            độc lập với vòng đời container.
          </p>
        </>
      ),
      code: 'terminal.sh:2',
      log: [log.os('Network shop_default (bridge br-3f2a 172.20.0.0/16) Created'), log.os('Volume shop_pgdata Created')],
    },
    () => {
      s.net = true;
      s.vol = true;
    },
  );

  r.step(
    {
      title: 'db và cache chạy trước, được đăng ký vào DNS nhúng',
      note: (
        <>
          <p>
            Compose đọc <code>depends_on</code> để vẽ đồ thị phụ thuộc: api cần db và cache, nên hai service này được tạo trước. Mỗi
            container có một cặp veth cắm vào bridge và nhận IP: db <code>{IP.db}</code>, cache <code>{IP.cache}</code>.
          </p>
          <p>
            Đồng thời dockerd ghi tên service vào <b>DNS nhúng</b> của network. Mọi container trong network hỏi <code>db</code> sẽ được
            trả IP tương ứng. IP có thể đổi khi container bị tạo lại; tên thì không.
          </p>
        </>
      ),
      code: 'docker-compose.yml:16-17,28-29',
      log: [log.os(`Container shop-db-1 Started (${IP.db})`), log.os(`Container shop-cache-1 Started (${IP.cache})`)],
    },
    () => {
      s.svc.db.state = 'starting';
      s.svc.cache.state = 'running';
      addDns('db');
      addDns('cache');
      s.dnsHl = [0, 1];
      s.active = ['db', 'cache', 'dns'];
    },
  );

  if (healthy) {
    r.step(
      {
        title: 'Healthcheck: container chạy rồi nhưng Postgres chưa sẵn sàng',
        note: (
          <>
            <p>
              "Container đã start" chỉ có nghĩa tiến trình postgres đã được exec. Lần chạy đầu, postgres còn phải <code>initdb</code>, tạo
              user, tạo database: mất vài giây, trong lúc đó cổng 5432 chưa nhận kết nối.
            </p>
            <p>
              <code>healthcheck</code> cứ 5 giây chạy <code>pg_isready</code> <b>bên trong</b> container db. Trạng thái health đi từ{' '}
              <code>starting</code> → <code>healthy</code> (hoặc <code>unhealthy</code> sau 5 lần thất bại).
            </p>
          </>
        ),
        code: 'docker-compose.yml:24-27',
        log: [log.os('db: health=starting'), log.warn('pg_isready: /var/run/postgresql:5432 - no response')],
      },
      () => {
        clear();
        s.active = ['db'];
        s.volHl = true;
        s.tbl = {
          title: 'docker compose ps',
          head: ['db', 'cache', 'api'],
          rows: [['Up 2s (health: starting)', 'Up 2s', 'chờ db healthy…']],
          tone: 'kernel',
        };
      },
    );
    r.step(
      {
        title: 'db healthy → giờ mới start api',
        note: (
          <p>
            <code>pg_isready</code> trả về 0: db chuyển <code>healthy</code>. Vì api khai báo{' '}
            <code>condition: service_healthy</code>, compose chờ đúng thời điểm này mới khởi động api. Kết nối đầu tiên của api tới db sẽ
            thành công ngay.
          </p>
        ),
        code: 'docker-compose.yml:10-14',
        log: [log.ok('db: health=healthy'), log.os(`Container shop-api-1 Started (${IP.api})`)],
      },
      () => {
        s.svc.db.state = 'healthy';
        s.svc.api.state = 'running';
        addDns('api');
        s.active = ['api', 'db'];
        s.volHl = false;
        s.tbl = {
          title: 'docker compose ps',
          head: ['db', 'cache', 'api'],
          rows: [['Up 6s (healthy)', 'Up 6s', 'Up 1s']],
          tone: 'ok',
        };
      },
    );
  } else {
    r.step(
      {
        title: 'Chỉ có depends_on: api start ngay, db chưa sẵn sàng',
        note: (
          <>
            <p>
              Giả sử bạn viết dạng ngắn <code>depends_on: [db, cache]</code> và không có healthcheck. Compose chỉ đảm bảo{' '}
              <b>thứ tự start container</b>: container db vừa start (postgres còn đang initdb) là api được khởi động luôn.
            </p>
            <p>
              Code api kết nối <code>db:5432</code> ngay lúc boot. DNS trả về <code>{IP.db}</code>, SYN tới nơi nhưng chưa có ai{' '}
              <code>listen</code> cổng 5432: kernel trong container db trả <b>RST</b>.
            </p>
          </>
        ),
        code: 'docker-compose.yml:10',
        log: [log.os(`Container shop-api-1 Started (${IP.api})`), log.warn(`connect ECONNREFUSED ${IP.db}:5432`)],
      },
      () => {
        s.svc.api.state = 'running';
        addDns('api');
        go('db', 'boot', ['IP', 'TCP SYN :5432'], `${IP.api} → ${IP.db}:5432 → RST`, ['api']);
      },
    );
    r.step(
      {
        title: 'api crash, restart policy chạy lại nó',
        note: (
          <>
            <p>
              Lỗi không được bắt ở lúc khởi động → process thoát với code 1. Nhờ <code>restart: unless-stopped</code> Docker khởi động lại
              api sau một khoảng chờ tăng dần. Trong log bạn sẽ thấy vài lần crash trước khi ổn định: chạy được nhưng "dơ" và chậm.
            </p>
            <p>
              Cách sửa: <code>healthcheck</code> + <code>condition: service_healthy</code>, <b>và</b> code kết nối có retry/backoff. Ở
              production (Kubernetes) không có depends_on, nên retry trong code là bắt buộc (bài{' '}
              <a href="#/lesson/retry-backoff">Retry & backoff</a>).
            </p>
          </>
        ),
        code: 'docker-compose.yml:15',
        log: [log.warn('shop-api-1 exited with code 1'), log.os('restarting shop-api-1 (1)')],
      },
      () => {
        s.pkt = null;
        s.svc.api.state = 'error';
        s.active = ['api'];
      },
    );
    r.step(
      {
        title: 'Lần restart sau, db đã sẵn sàng',
        note: <p>Vài giây sau postgres xong initdb và listen 5432. api khởi động lại lần nữa, lần này kết nối thành công.</p>,
        log: [log.os('db: listening on 0.0.0.0:5432'), log.ok('shop-api-1 running (restart #2)')],
      },
      () => {
        s.svc.db.state = 'running';
        s.svc.api.state = 'running';
        s.active = ['api', 'db'];
      },
    );
  }

  r.step(
    {
      title: 'ports "8080:3000": Docker thêm luật DNAT vào iptables',
      note: (
        <>
          <p>
            Bridge <code>172.20.0.0/16</code> là mạng riêng bên trong host; máy khác trong LAN không thấy nó. Để mở api ra ngoài, Docker
            thêm luật NAT vào chain <code>DOCKER</code> của bảng <code>nat</code>: gói tới cổng <b>8080 của host</b> được đổi đích thành{' '}
            <code>{IP.api}:3000</code>.
          </p>
          <p>
            db và cache <b>không</b> có <code>ports</code>, nên không có luật nào: từ ngoài không gọi được 5432, 6379. Đó là điều ta muốn.
            Chỉ cần publish cổng mà người ngoài thực sự phải dùng.
          </p>
        </>
      ),
      code: 'docker-compose.yml:5-6',
      log: log.os(`iptables -t nat: DNAT tcp dpt:8080 → ${IP.api}:3000`),
    },
    () => {
      clear();
      s.nat = [['tcp dpt:8080', `→ ${IP.api}:3000`]];
      s.natHl = true;
      s.active = ['nat', 'api'];
      s.tbl = null;
    },
  );

  /* ---------- Kịch bản: request từ ngoài vào ---------- */
  if (scenario === 'host') {
    r.step(
      {
        title: `Laptop gọi http://${HOST}:8080/orders/42`,
        note: (
          <>
            <p>
              Từ laptop trong cùng LAN, bạn mở trình duyệt tới IP của host, cổng 8080. Gói SYN rồi request HTTP đi tới card mạng{' '}
              <code>eth0</code> của host với đích <code>{HOST}:8080</code>.
            </p>
            <p className="muted">
              Trên host không có tiến trình nào "là" cổng 8080 theo kiểu thông thường: việc chuyển tiếp nằm trong kernel (iptables).
            </p>
          </>
        ),
        code: 'terminal.sh:5',
        log: log.net(`${LAPTOP}:51000 → ${HOST}:8080 GET /orders/42`),
      },
      () => {
        s.natHl = false;
        s.browser = 'GET /orders/42 …';
        go('laptop', 'req', ['TCP :8080', 'GET /orders/42'], `${LAPTOP} → ${HOST}:8080`);
      },
    );
    r.step(
      {
        title: 'PREROUTING → DOCKER: DNAT đổi đích thành container',
        note: (
          <>
            <p>
              Ngay khi gói vào host, netfilter chạy chain <code>PREROUTING</code> của bảng nat, nhảy sang chain <code>DOCKER</code> và khớp
              luật <code>dpt:8080</code>. Địa chỉ đích bị viết lại: <code>{HOST}:8080</code> → <code>{IP.api}:3000</code>.
            </p>
            <p>
              <b>conntrack</b> ghi nhớ ánh xạ này để gói trả lời được đổi ngược lại. Đây đúng là NAT như ở router nhà, chỉ khác là chạy
              ngay trong host (bài <a href="#/lesson/nat">NAT</a>).
            </p>
          </>
        ),
        code: 'terminal.sh:4',
        log: log.net(`DNAT ${HOST}:8080 → ${IP.api}:3000 (conntrack NEW)`),
      },
      () => {
        s.natHl = true;
        go('nat', 'req', ['IP', 'TCP :3000', 'GET /orders/42'], `${LAPTOP} → ${IP.api}:3000`);
        s.tbl = {
          title: 'conntrack (host)',
          head: ['gốc', 'sau DNAT'],
          rows: [[`${LAPTOP}:51000 → ${HOST}:8080`, `→ ${IP.api}:3000`]],
          tone: 'net',
        };
      },
    );
    r.step(
      {
        title: 'Định tuyến vào bridge, bridge chuyển tới veth của api',
        note: (
          <p>
            Bảng định tuyến host có dòng <code>172.20.0.0/16 dev br-3f2a</code>, nên gói được forward vào bridge. Bridge là switch L2: tra
            bảng MAC, đẩy frame ra đúng cổng veth nối với container api. Gói xuất hiện trên <code>eth0</code> bên trong network namespace
            của api (bài <a href="#/lesson/docker-container">Container bên trong</a>).
          </p>
        ),
        log: log.net(`route 172.20.0.0/16 dev br-3f2a → veth(api)`),
      },
      () => {
        s.natHl = false;
        go('bridge', 'req', ['ETH', 'IP', 'TCP :3000', 'GET /orders/42'], `${LAPTOP} → ${IP.api}:3000`);
      },
    );
    r.step(
      {
        title: 'api nhận request, hỏi Redis trước',
        note: (
          <p>
            Tiến trình app trong api <code>accept()</code> kết nối như bình thường: nó thấy client là <code>{LAPTOP}</code> (DNAT chỉ đổi
            đích, không đổi nguồn). Handler hỏi Redis trước theo kiểu cache-aside (bài <a href="#/lesson/cache-aside">Cache-aside</a>):{' '}
            <code>GET order:42</code>.
          </p>
        ),
        code: 'db:@route,@get',
        log: log.app('GET /orders/42 → redis.get(order:42)'),
      },
      () => go('api', 'req', ['GET /orders/42'], `từ ${LAPTOP}:51000`),
    );
    r.step(
      {
        title: 'Cache miss: Redis trả nil',
        note: (
          <p>
            Gói đi api → bridge → cache, không qua NAT, không cần cổng publish: cùng một mạng L2. Key chưa có, Redis trả <code>nil</code>.
            Phải hỏi Postgres.
          </p>
        ),
        code: 'db:@get,@hit',
        log: [log.net(`${IP.api} → ${IP.cache}:6379 GET order:42`), log.app('redis: (nil)')],
      },
      () => go('cache', 'redis', ['TCP :6379', 'GET order:42'], `${IP.api} → cache:6379 → (nil)`),
    );
    r.step(
      {
        title: 'Tên "db" → DNS nhúng 127.0.0.11 → 172.20.0.2',
        note: (
          <>
            <p>
              Connection pool của driver Postgres mở kết nối tới <code>db:5432</code>. <code>getaddrinfo("db")</code> đọc <code>/etc/resolv.conf</code>{' '}
              trong container: <code>nameserver 127.0.0.11</code>. Đó là DNS server do dockerd chạy riêng cho network này.
            </p>
            <p>
              Nó trả <code>db → {IP.db}</code>. Tên không thuộc network (vd <code>api.github.com</code>) được chuyển tiếp lên DNS của host.
            </p>
          </>
        ),
        code: 'db:@pool,@query',
        log: [log.net('DNS A? db → 127.0.0.11'), log.net(`DNS A db = ${IP.db}`)],
      },
      () => {
        s.resolvHl = true;
        s.dnsHl = [s.dns.findIndex((d) => d[0] === 'db')];
        go('dns', 'dnsq', ['UDP :53', 'DNS A? db'], `→ 127.0.0.11 · trả ${IP.db}`, ['api']);
      },
    );
    r.step(
      {
        title: 'api → db: SELECT qua bridge',
        note: (
          <p>
            <code>SELECT * FROM orders WHERE id = 42</code> đi từ <code>{IP.api}</code> tới <code>{IP.db}:5432</code>. Container-to-container
            trong cùng network luôn dùng <b>cổng của container</b> (5432), không phải cổng publish. Mapping <code>8080:3000</code> chỉ có
            nghĩa với traffic đi vào từ host.
          </p>
        ),
        code: 'db:@query',
        log: log.net(`${IP.api}:40122 → ${IP.db}:5432 Query`),
      },
      () => {
        s.resolvHl = false;
        s.dnsHl = [];
        go('db', 'sql', ['IP', 'TCP :5432', 'SELECT … id=42'], `${IP.api} → ${IP.db}:5432`);
      },
    );
    r.step(
      {
        title: 'Postgres đọc dữ liệu từ volume',
        note: (
          <p>
            Postgres đọc trang dữ liệu trong <code>/var/lib/postgresql/data</code>. Thư mục này là volume <code>shop_pgdata</code> được mount
            vào, không nằm trong layer ghi được của container. Vì vậy xoá, tạo lại, nâng cấp container db thì {s.rows.toLocaleString('vi-VN')}{' '}
            đơn hàng vẫn còn.
          </p>
        ),
        log: log.os('postgres: read /var/lib/postgresql/data/base/16384/…'),
      },
      () => {
        s.volHl = true;
        go('vol', 'sql', ['SELECT … id=42'], 'đọc trang dữ liệu trên volume', ['db']);
      },
    );
    r.step(
      {
        title: 'Kết quả về api, api ghi cache rồi trả response',
        note: (
          <p>
            Hàng dữ liệu quay về api. api <code>SET order:42 EX 60</code> vào Redis cho lần sau, rồi <code>res.json()</code>. Response đi từ{' '}
            <code>{IP.api}:3000</code> về <code>{LAPTOP}</code>.
          </p>
        ),
        code: 'db:@set,@respond',
        log: [log.app('row {id:42, total: 350000}'), log.app('redis.set order:42 EX 60'), log.net(`${IP.api}:3000 → ${LAPTOP}:51000 200 OK`)],
      },
      () => {
        s.volHl = false;
        go('api', 'resp', ['HTTP 200', '{"id":42}'], `${IP.api}:3000 → ${LAPTOP}`);
      },
    );
    r.step(
      {
        title: 'Đi ra: conntrack đổi ngược nguồn thành host:8080',
        note: (
          <p>
            Gói trả lời có nguồn <code>{IP.api}:3000</code>. Khi rời host, conntrack nhận ra đây là chiều về của kết nối đã DNAT và viết lại
            nguồn thành <code>{HOST}:8080</code>. Laptop chỉ biết mình nói chuyện với <code>{HOST}:8080</code>, không biết container nào
            phía sau.
          </p>
        ),
        log: log.net(`un-DNAT: src ${IP.api}:3000 → ${HOST}:8080`),
      },
      () => {
        s.natHl = true;
        go('nat', 'resp', ['IP', 'TCP', 'HTTP 200'], `${HOST}:8080 → ${LAPTOP}:51000`);
      },
    );
    r.step(
      {
        title: 'Trình duyệt nhận JSON',
        note: (
          <p>
            Hành trình đầy đủ: laptop → eth0 host → DNAT → bridge → api → (DNS) → cache, db → volume → api → un-DNAT → laptop. Một chữ{' '}
            <code>"8080:3000"</code> và hai cái tên <code>db</code>, <code>cache</code> trong file compose sinh ra toàn bộ đường đi này.
          </p>
        ),
        log: log.ok('200 OK {"id":42,"total":350000}'),
      },
      () => {
        s.natHl = false;
        s.browser = '200 OK {"id":42}';
        go('laptop', 'resp', ['HTTP 200', '{"id":42}'], `${HOST}:8080 → ${LAPTOP}`);
      },
    );
  }

  /* ---------- Kịch bản: container ↔ container ---------- */
  if (scenario === 'c2c') {
    r.step(
      {
        title: 'Sai lầm kinh điển: redis://localhost:6379',
        note: (
          <>
            <p>
              Lúc dev trên máy, Redis chạy ở <code>localhost</code> nên nhiều người để nguyên <code>localhost:6379</code> khi đóng container.
              Nhưng mỗi container có <b>network namespace riêng</b>: <code>localhost</code> trong api là chính container api, không phải
              host, không phải container cache.
            </p>
            <p>
              Không ai listen 6379 trong api → <code>ECONNREFUSED 127.0.0.1:6379</code>.
            </p>
          </>
        ),
        code: 'db:@redis',
        log: log.warn('connect ECONNREFUSED 127.0.0.1:6379'),
      },
      () => {
        clear();
        go('api', 'lo', ['IP', 'TCP :6379'], '127.0.0.1 → 127.0.0.1 (lo của api) → RST');
      },
    );
    r.step(
      {
        title: 'Đúng: redis://cache:6379, hỏi DNS nhúng',
        note: (
          <>
            <p>
              Dùng tên service <code>cache</code>. Resolver trong api đọc <code>/etc/resolv.conf</code>: <code>nameserver 127.0.0.11</code>.
              Địa chỉ loopback này nằm <b>trong</b> namespace của api; iptables trong namespace đó chuyển gói DNS tới socket mà dockerd mở sẵn.
            </p>
            <p>Mọi container trong cùng network đều có resolver này, nhưng mỗi network có bản ghi riêng.</p>
          </>
        ),
        code: 'terminal.sh:7',
        log: log.net('DNS A? cache → 127.0.0.11:53'),
      },
      () => {
        s.resolvHl = true;
        go('dns', 'dnsq', ['UDP :53', 'DNS A? cache'], 'api → 127.0.0.11 (dockerd)', ['api']);
      },
    );
    r.step(
      {
        title: `DNS nhúng trả: cache = ${IP.cache}`,
        note: (
          <>
            <p>
              dockerd tra bảng service của network <code>shop_default</code> và trả bản ghi A <code>{IP.cache}</code>. Bạn tự kiểm tra
              được bằng <code>getent hosts cache</code> trong container api.
            </p>
            <p className="muted">
              Network <code>bridge</code> mặc định (docker0) của <code>docker run</code> thường <b>không</b> có DNS theo tên. Đó là lý do
              compose luôn tạo user-defined network.
            </p>
          </>
        ),
        code: 'terminal.sh:6',
        log: log.net(`DNS A cache = ${IP.cache}`),
      },
      () => {
        s.dnsHl = [s.dns.findIndex((d) => d[0] === 'cache')];
        go('api', 'dnsr', ['UDP', `DNS A ${IP.cache}`], '127.0.0.11 → api');
      },
    );
    r.step(
      {
        title: 'ARP rồi gửi qua bridge (switch L2)',
        note: (
          <>
            <p>
              <code>{IP.cache}</code> cùng subnet với api, nên không cần router hay NAT. Kernel trong api hỏi ARP "ai là {IP.cache}?",
              bridge phát tới mọi veth, cache trả lời bằng MAC của nó (bài <a href="#/lesson/switch-arp">Switch & ARP</a>).
            </p>
            <p>Bridge học MAC nào ở cổng veth nào và từ đó chuyển frame thẳng tới đúng cổng.</p>
          </>
        ),
        log: log.net(`ARP who-has ${IP.cache}? → 02:42:ac:14:00:03`),
      },
      () => {
        s.resolvHl = false;
        s.dnsHl = [];
        go('bridge', 'syn', ['ETH', 'IP', 'TCP SYN :6379'], `${IP.api} → ${IP.cache}:6379`);
        s.tbl = {
          title: 'Bảng MAC của bridge br-3f2a',
          head: ['MAC', 'cổng'],
          rows: [
            ['02:42:ac:14:00:04', 'veth-api'],
            ['02:42:ac:14:00:03', 'veth-cache'],
          ],
          tone: 'net',
        };
      },
    );
    r.step(
      {
        title: 'Redis nhận kết nối: cổng 6379 không cần publish',
        note: (
          <p>
            Redis trong cache nhận SYN ở <code>{IP.cache}:6379</code>. Không có luật iptables nào được dùng: <code>ports</code> chỉ dành
            cho traffic từ ngoài host vào. Giữa các container cùng network, mọi cổng đều thông (trừ khi bạn tách network).
          </p>
        ),
        code: 'db:@get',
        log: log.net(`${IP.api}:38220 → ${IP.cache}:6379 GET order:42`),
      },
      () => go('cache', 'syn', ['IP', 'TCP :6379', 'GET order:42'], `${IP.api} → ${IP.cache}:6379`),
    );
    r.step(
      {
        title: 'Cache hit: trả về ngay, không chạm Postgres',
        note: (
          <p>
            <code>order:42</code> có sẵn (lần request trước đã SET với TTL 60s). Redis trả JSON, api trả về client luôn. Round-trip trong
            bridge chỉ vài chục micro giây: mạng ảo trong cùng kernel, không có dây cáp thật.
          </p>
        ),
        code: 'db:@hit',
        log: log.ok('redis: "{\\"id\\":42,…}" (hit)'),
      },
      () => go('api', 'val', ['IP', 'TCP', '"{id:42…}"'], `${IP.cache}:6379 → ${IP.api}`),
    );
    r.step(
      {
        title: 'Scale: một tên, nhiều IP',
        note: (
          <>
            <p>
              <code>docker compose up -d --scale api=3</code> tạo thêm <code>shop-api-2</code>, <code>shop-api-3</code>. DNS nhúng giờ trả{' '}
              <b>3 bản ghi A</b> cho tên <code>api</code>, xoay vòng thứ tự: load balancing đơn giản bằng DNS.
            </p>
            <p className="muted">
              Nhưng <code>ports: "8080:3000"</code> không thể gán cho cả 3 (cổng host bị trùng). Thực tế đặt một reverse proxy (nginx,
              Traefik) publish 8080 và gọi <code>api:3000</code> bên trong. Kubernetes làm việc này bằng Service (bài{' '}
              <a href="#/lesson/k8s-ingress-hpa">Ingress & HPA</a>).
            </p>
          </>
        ),
        log: log.net('DNS A api = 172.20.0.4, 172.20.0.5, 172.20.0.6'),
      },
      () => {
        s.pkt = null;
        s.active = ['dns'];
        s.dns = s.dns.map((d) => (d[0] === 'api' ? ['api', '.4 .5 .6'] : d));
        s.dnsHl = [s.dns.findIndex((d) => d[0] === 'api')];
        s.tbl = null;
      },
    );
  }

  /* ---------- Kịch bản: DB restart ---------- */
  if (scenario === 'restart') {
    r.step(
      {
        title: 'docker compose restart db',
        note: (
          <>
            <p>
              Bạn đổi cấu hình Postgres và restart db (hoặc nó tự crash). Docker gửi <b>SIGTERM</b>: postgres ngừng nhận kết nối mới, ghi
              checkpoint, đóng mọi kết nối đang mở rồi thoát.
            </p>
            <p>
              Các kết nối trong pool của api bị đóng từ phía server. Lần dùng tiếp theo, driver báo lỗi{' '}
              <code>terminating connection due to administrator command</code> hoặc <code>ECONNRESET</code>.
            </p>
          </>
        ),
        code: 'terminal.sh:8',
        log: [log.os('shop-db-1: SIGTERM → fast shutdown'), log.warn('pg pool: Connection terminated unexpectedly')],
      },
      () => {
        clear();
        s.svc.db.state = 'exited';
        go('api', 'fin', ['IP', 'TCP FIN/RST'], `${IP.db}:5432 → ${IP.api} (đóng pool)`, ['db']);
        s.tbl = {
          title: 'docker compose ps',
          head: ['db', 'cache', 'api'],
          rows: [['Restarting', 'Up 2h', 'Up 2h']],
          tone: 'danger',
        };
      },
    );
    r.step(
      {
        title: 'Trong lúc db tắt: request lỗi, api vẫn sống',
        note: (
          <>
            <p>
              Request mới tới <code>/orders/42</code>: Redis có thể cứu nếu cache hit. Cache miss thì query thử kết nối{' '}
              <code>db:5432</code> → ECONNREFUSED. Handler nên bắt lỗi và trả <b>503</b> nhanh thay vì treo hay sập.
            </p>
            <p>
              Pool (pgx, HikariCP, Npgsql, sqlx) tự bỏ kết nối hỏng và mở lại khi DB sống lại. Riêng Node: <code>pool.on("error")</code> phải
              có handler, nếu không lỗi từ client nhàn rỗi trong pool thành <i>unhandled error</i> và làm sập cả tiến trình.
            </p>
          </>
        ),
        code: 'db:@dberr',
        log: [log.warn(`connect ECONNREFUSED ${IP.db}:5432`), log.app('GET /orders/42 → 503 (db unavailable)')],
      },
      () => go('db', 'retry', ['IP', 'TCP SYN :5432'], `${IP.api} → ${IP.db}:5432 → RST`, ['api']),
    );
    r.step(
      {
        title: 'db chạy lại: health starting → healthy',
        note: (
          <>
            <p>
              Container db start lại. Cùng container nên thường giữ IP cũ, nhưng nếu nó bị <b>tạo lại</b> (đổi image, <code>up</code> sau{' '}
              <code>down</code>), IP có thể khác. DNS nhúng tự cập nhật; code dùng tên <code>db</code> nên không cần sửa gì.
            </p>
            <p>
              Postgres chạy crash recovery (đọc WAL) rồi mới nhận kết nối (bài <a href="#/lesson/wal-recovery">WAL & recovery</a>).
              Healthcheck phản ánh đúng khoảng thời gian đó.
            </p>
          </>
        ),
        code: 'docker-compose.yml:24-27',
        log: [log.os('shop-db-1 Started · health=starting'), log.ok('pg_isready: accepting connections · healthy')],
      },
      () => {
        s.svc.db.state = 'healthy';
        s.pkt = null;
        s.active = ['db'];
        s.tbl = {
          title: 'docker compose ps',
          head: ['db', 'cache', 'api'],
          rows: [['Up 8s (healthy)', 'Up 2h', 'Up 2h']],
          tone: 'ok',
        };
      },
    );
    r.step(
      {
        title: 'depends_on không giúp gì lúc này',
        note: (
          <>
            <p>
              <code>depends_on</code> và <code>condition: service_healthy</code> chỉ có tác dụng <b>lúc khởi động</b> theo thứ tự. Khi db
              restart giữa chừng, compose không dừng hay khởi động lại api. api phải tự chịu đựng: pool tạo kết nối mới khi cần, request
              lỗi được retry có giới hạn.
            </p>
            <p>
              Thiết kế đúng: app chịu được việc phụ thuộc biến mất tạm thời. Đây cũng là cách nó phải sống trên Kubernetes, nơi pod của DB
              có thể bị dời đi bất cứ lúc nào.
            </p>
          </>
        ),
        code: 'docker-compose.yml:10-12',
        log: log.ok('pg pool: new client connected'),
      },
      () => go('db', 'sql2', ['IP', 'TCP :5432', 'SELECT … id=42'], `${IP.api} → ${IP.db}:5432`, ['api']),
    );
    r.step(
      {
        title: 'Dữ liệu còn nguyên nhờ volume',
        note: (
          <>
            <p>
              Query trả về đúng đơn hàng 42. {s.rows.toLocaleString('vi-VN')} hàng vẫn còn: dữ liệu nằm trên volume{' '}
              <code>shop_pgdata</code>, không phải trong container.
            </p>
            <p>
              Thậm chí <code>docker compose down</code> (xoá container và network) rồi <code>up</code> lại vẫn giữ dữ liệu. Chỉ{' '}
              <code>down -v</code> mới xoá volume.
            </p>
          </>
        ),
        code: 'docker-compose.yml:22-23',
        log: log.ok('row id=42 ✓ (volume shop_pgdata)'),
      },
      () => {
        s.volHl = true;
        go('vol', 'sql2', ['SELECT … id=42'], 'volume còn nguyên dữ liệu', ['db']);
      },
    );
    r.step(
      {
        title: 'Nếu không có volume, hoặc down -v',
        note: (
          <>
            <p>
              Không khai báo volume, dữ liệu Postgres nằm trong <b>layer ghi được</b> của container (thực ra image postgres khai báo{' '}
              <code>VOLUME</code> nên Docker tạo một anonymous volume, nhưng nó bị bỏ rơi mỗi khi container được tạo lại). Lần{' '}
              <code>down</code> + <code>up</code> tiếp theo bạn có một database trống.
            </p>
            <p>
              <code>docker compose down -v</code> xoá cả volume có tên. Rất tiện khi muốn làm sạch môi trường dev, rất tai hại nếu gõ nhầm
              trên server.
            </p>
          </>
        ),
        code: 'terminal.sh:10-11',
        log: log.warn('down -v → Volume shop_pgdata Removed (mất dữ liệu)'),
      },
      () => {
        s.pkt = null;
        s.active = ['vol'];
        s.volHl = true;
        s.tbl = {
          title: 'Thao tác nào giữ dữ liệu?',
          head: ['lệnh', 'volume pgdata'],
          rows: [
            ['restart / stop / down', 'giữ'],
            ['down -v, volume rm', 'MẤT'],
          ],
          tone: 'danger',
        };
      },
    );
  }

  /* ---------- Tổng kết ---------- */
  r.step(
    {
      title: 'Tổng kết: tên service, bridge, DNAT, volume, healthcheck',
      note: (
        <>
          <p>
            Trong cùng network: gọi nhau bằng <b>tên service + cổng container</b>, DNS nhúng 127.0.0.11 phân giải, bridge chuyển frame.
            Từ ngoài vào: <code>ports</code> = luật DNAT trên host. Dữ liệu cần giữ: <b>volume</b>. Thứ tự khởi động: <b>healthcheck</b>{' '}
            + condition, kèm retry trong code.
          </p>
          <p>
            Thử đổi Inputs: kịch bản <b>container ↔ container</b> (DNS, localhost), <b>DB restart</b> (volume, pool), và tắt{' '}
            <b>healthcheck</b> để thấy api crash lúc khởi động.
          </p>
        </>
      ),
      log: log.ok('compose: 1 network · 3 services · 1 volume'),
    },
    () => {
      clear();
      s.tbl = null;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const STATE_TXT: Record<SvcState, string> = {
  none: 'chưa tạo',
  starting: 'starting',
  running: 'running',
  healthy: 'healthy',
  exited: 'exited',
  error: 'exit 1',
};
const STATE_TONE: Record<SvcState, Tone> = {
  none: 'muted',
  starting: 'kernel',
  running: 'ok',
  healthy: 'ok',
  exited: 'danger',
  error: 'danger',
};

function SvcBox({ name, svc, active }: { name: SvcName; svc: Svc; active: boolean }) {
  const x = SVC_POS[name];
  const on = svc.state !== 'none';
  const tone: Tone = name === 'api' ? 'app' : name === 'db' ? 'dns' : 'kernel';
  return (
    <Box x={x} y={60} w={154} h={150} title={name} sub={on ? IP[name] : '-'} tone={tone} active={active} dim={!on}>
      <text x={12} y={66} fontSize={13} className="mono">
        {svc.proc}
      </text>
      {name === 'api' && (
        <text x={12} y={88} fontSize={12.5} style={{ fill: 'var(--muted)' }}>
          ports 8080→3000
        </text>
      )}
      {name === 'db' && (
        <text x={12} y={88} fontSize={12.5} style={{ fill: 'var(--muted)' }}>
          mount pgdata
        </text>
      )}
      {name === 'cache' && (
        <text x={12} y={88} fontSize={12.5} style={{ fill: 'var(--muted)' }}>
          không publish cổng
        </text>
      )}
      <Pill x={12} y={112} text={STATE_TXT[svc.state]} tone={STATE_TONE[svc.state]} solid={on} />
    </Box>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const a = s.active;
  const p = s.pkt;
  return (
    <Stage label="Docker network và Compose">
      {/* Laptop */}
      <Box x={20} y={70} w={150} h={96} title="Laptop" sub={LAPTOP} tone="app" active={a.includes('laptop')}>
        <text x={12} y={70} fontSize={11} className="mono" style={{ fill: s.browser.startsWith('200') ? 'var(--c-ok)' : 'var(--text)' }}>
          {s.browser || 'trình duyệt'}
        </text>
      </Box>
      <Wire from={[170, 118]} to={[206, 118]} tone="net" arrow="end" active={p?.at === 'laptop' || (p?.at === 'nat' && p.key === 'req')} label="eth0" />

      {/* Host */}
      <Box x={190} y={30} w={750} h={496} tone="hw" dashed />
      <Label x={930} y={48} anchor="end" size={13} tone="muted">
        Host prod-01 · eth0 {HOST}
      </Label>

      {/* NAT */}
      <Box x={206} y={70} w={220} h={150} title="iptables nat" sub="PREROUTING → chain DOCKER" tone="net" active={a.includes('nat')} />
      <Html x={214} y={118} w={204} h={96}>
        <div
          style={{
            fontFamily: 'var(--mono)',
            fontSize: 10.5,
            lineHeight: 1.6,
            padding: '4px 6px',
            borderRadius: 6,
            border: '1.2px solid var(--line-2)',
            background: s.natHl ? 'color-mix(in srgb, var(--c-net) 22%, transparent)' : 'transparent',
            whiteSpace: 'nowrap',
          }}
        >
          <div style={{ color: 'var(--muted)' }}>-t nat, chain DOCKER:</div>
          {s.nat.length === 0 ? (
            <div style={{ color: 'var(--muted)' }}>(chưa có luật)</div>
          ) : (
            <>
              <div>-p tcp --dport 8080</div>
              <div>-j DNAT --to {IP.api}:3000</div>
            </>
          )}
        </div>
      </Html>

      {/* DNS */}
      <Box x={206} y={232} w={220} h={122} title="DNS nhúng" sub="127.0.0.11 (dockerd)" tone="dns" active={a.includes('dns')} dim={!s.net} />
      <Html x={214} y={280} w={204} h={70}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 10px', fontFamily: 'var(--mono)', fontSize: 11, lineHeight: 1.45 }}>
          {s.dns.length === 0 ? (
            <span style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 13 }}>(chưa có bản ghi)</span>
          ) : (
            s.dns.map((d, i) => (
              <span
                key={d[0]}
                style={{
                  padding: '0 5px',
                  borderRadius: 4,
                  background: s.dnsHl.includes(i) ? 'color-mix(in srgb, var(--c-dns) 25%, transparent)' : 'transparent',
                  whiteSpace: 'nowrap',
                }}
              >
                {d[0]} → {d[1]}
              </span>
            ))
          )}
        </div>
      </Html>

      {/* compose ps / bảng phụ */}
      <Box x={206} y={384} w={220} h={130} title="resolv.conf (trong api)" tone="app" active={s.resolvHl} dim={s.svc.api.state === 'none'}>
        <text x={12} y={50} fontSize={11.5} className="mono">
          nameserver 127.0.0.11
        </text>
        <text x={12} y={68} fontSize={11.5} className="mono">
          options ndots:0
        </text>
        <text x={12} y={94} fontSize={12.5} style={{ fill: 'var(--muted)' }}>
          localhost = chính container api
        </text>
        <text x={12} y={114} fontSize={12.5} style={{ fill: 'var(--muted)' }}>
          tên service → hỏi 127.0.0.11
        </text>
      </Box>

      {/* Containers */}
      {(['api', 'db', 'cache'] as SvcName[]).map((n) => (
        <SvcBox key={n} name={n} svc={s.svc[n]} active={a.includes(n)} />
      ))}
      {(['api', 'db', 'cache'] as SvcName[]).map((n) => (
        <Wire
          key={n}
          from={[SVC_POS[n] + 77, 210]}
          to={[SVC_POS[n] + 77, 262]}
          tone="net"
          active={s.svc[n].state !== 'none' && (a.includes(n) || a.includes('bridge'))}
          dashed={s.svc[n].state === 'none'}
        />
      ))}

      {/* Bridge */}
      <g className={`fit-box tone-net`} style={{ opacity: s.net ? 1 : 0.35 }}>
        <rect
          className="fit-frame"
          x={444}
          y={262}
          width={486}
          height={30}
          rx={8}
          style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: a.includes('bridge') ? 2.6 : 1.5 }}
        />
        <text x={687} y={282} textAnchor="middle" fontSize={13.5}>
          bridge br-3f2a · network shop_default · 172.20.0.1/16
        </text>
      </g>
      <Wire from={[426, 180]} to={[444, 277]} tone="net" active={(p?.at === 'nat' || p?.at === 'bridge') && (p.key === 'req' || p.key === 'resp')} />
      <Wire from={[426, 300]} to={[470, 210]} tone="dns" dashed active={a.includes('dns')} />

      {/* Volume */}
      <Box x={610} y={322} w={320} h={74} title="volume shop_pgdata" sub="/var/lib/docker/volumes/…/_data" tone="kernel" active={s.volHl} dim={!s.vol}>
        <text x={12} y={62} fontSize={12.5}>
          orders: {s.rows.toLocaleString('vi-VN')} hàng · mount vào db
        </text>
      </Box>
      <Wire from={[687, 292]} to={[687, 322]} tone="kernel" dashed active={s.volHl} />

      {/* Bảng phụ */}
      {s.tbl ? (
        <Html x={444} y={402} w={486} h={120}>
          <MiniTable title={s.tbl.title} head={s.tbl.head} rows={s.tbl.rows} tone={s.tbl.tone} />
        </Html>
      ) : (
        <Label x={687} y={462} anchor="middle" size={13} tone="muted">
          {s.net ? 'Gói giữa các container đi qua bridge, không qua NAT' : 'Chưa có network nào'}
        </Label>
      )}
      <Box x={444} y={322} w={154} h={74} title="Cổng publish" tone="net" dim={s.nat.length === 0}>
        <text x={12} y={46} fontSize={12} className="mono">
          {HOST}:8080
        </text>
        <text x={12} y={64} fontSize={12} className="mono">
          → api:3000
        </text>
      </Box>

      {p && <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} caption={p.caption} />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần Docker network và Compose</h2>
      <p>
        Một backend thật hiếm khi chỉ có một tiến trình: API, Postgres, Redis, worker. Mỗi cái chạy trong container riêng với network
        namespace riêng (bài <a href="#/lesson/docker-container">Container bên trong</a>), nên câu hỏi là: chúng tìm và nói chuyện với
        nhau thế nào, và người ngoài vào bằng đường nào? Compose trả lời bằng một file khai báo, chạy cả hệ thống bằng một lệnh.
      </p>

      <h2>Ba thứ Compose tạo cho bạn</h2>
      <table>
        <thead>
          <tr>
            <th>Thành phần</th>
            <th>Thực chất trên host</th>
            <th>Để làm gì</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Network shop_default</td>
            <td>Linux bridge br-xxxx + veth cho mỗi container</td>
            <td>Container cùng mạng L2, gọi nhau trực tiếp</td>
          </tr>
          <tr>
            <td>DNS nhúng</td>
            <td>dockerd trả lời ở 127.0.0.11 trong mỗi container</td>
            <td>Tên service → IP hiện tại</td>
          </tr>
          <tr>
            <td>ports "8080:3000"</td>
            <td>Luật DNAT trong iptables (+ docker-proxy cho localhost)</td>
            <td>Mở một cổng của container ra ngoài host</td>
          </tr>
          <tr>
            <td>Volume pgdata</td>
            <td>/var/lib/docker/volumes/shop_pgdata/_data</td>
            <td>Dữ liệu sống lâu hơn container</td>
          </tr>
        </tbody>
      </table>

      <h2>Cổng: cổng host và cổng container</h2>
      <ul>
        <li>
          <code>"8080:3000"</code> = <b>host:container</b>. Người ngoài gọi 8080, app trong container vẫn listen 3000.
        </li>
        <li>
          Container gọi nhau luôn dùng <b>cổng container</b>: <code>db:5432</code>, không phải cổng publish.
        </li>
        <li>
          Không publish DB/Redis nếu không cần. Nếu cần cho dev, bind vào loopback: <code>"127.0.0.1:5432:5432"</code>. Mặc định publish
          bind 0.0.0.0, và luật iptables của Docker <b>đi trước</b> ufw/firewalld: cổng có thể lộ ra Internet dù bạn nghĩ firewall đã chặn.
        </li>
        <li>
          App trong container phải listen <code>0.0.0.0</code>, không phải <code>127.0.0.1</code>; nếu không, DNAT đưa gói tới nhưng không
          ai nhận.
        </li>
      </ul>

      <h2>depends_on vs healthcheck</h2>
      <table>
        <thead>
          <tr>
            <th>Cách viết</th>
            <th>Compose chờ tới khi</th>
            <th>Đủ chưa?</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>depends_on: [db]</code>
            </td>
            <td>Container db đã start (tiến trình chạy)</td>
            <td>Không: postgres có thể chưa nhận kết nối</td>
          </tr>
          <tr>
            <td>
              <code>condition: service_healthy</code>
            </td>
            <td>Healthcheck của db báo healthy</td>
            <td>Tốt cho lúc khởi động</td>
          </tr>
          <tr>
            <td>Retry/backoff trong code</td>
            <td>-</td>
            <td>Bắt buộc: DB còn restart giữa chừng, và K8s không có depends_on</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>localhost trong container</b>: là chính container đó. Dùng tên service.
        </li>
        <li>
          <b>Gọi bằng IP container</b>: IP đổi khi container được tạo lại. Dùng tên.
        </li>
        <li>
          <b>Muốn gọi dịch vụ trên host từ container</b>: dùng <code>host.docker.internal</code> (Linux cần{' '}
          <code>extra_hosts: ["host.docker.internal:host-gateway"]</code>).
        </li>
        <li>
          <b>Dùng network bridge mặc định</b> với <code>docker run</code> rồi thắc mắc vì sao không gọi được bằng tên: tạo user-defined
          network (<code>docker network create</code>).
        </li>
        <li>
          <b>down -v</b> nhầm trên server: mất database. Backup volume bằng <code>pg_dump</code>, đừng chỉ dựa vào volume.
        </li>
        <li>
          <b>Secret trong compose file</b> commit lên git: dùng file <code>.env</code> (không commit) hoặc <code>secrets:</code>.
        </li>
      </ul>

      <h2>Lệnh để tự quan sát</h2>
      <pre>
        <code>{`docker network ls
docker network inspect shop_default          # dải IP, container nào IP gì
docker compose exec api getent hosts db      # DNS nhúng trả gì
docker compose exec api cat /etc/resolv.conf
sudo iptables -t nat -L DOCKER -n -v         # luật DNAT cho cổng publish
sudo conntrack -L -p tcp --dport 8080        # các kết nối đang được NAT
ip addr show type bridge ; bridge link       # bridge và veth trên host
docker compose ps                            # trạng thái + health
docker inspect --format '{{json .State.Health}}' shop-db-1
docker volume inspect shop_pgdata            # volume nằm ở đâu
sudo tcpdump -i br-3f2a port 5432            # bắt gói giữa api và db`}</code>
      </pre>

      <h2>Liên quan</h2>
      <ul>
        <li>
          <a href="#/lesson/docker-image">Docker image</a> và <a href="#/lesson/docker-container">Container bên trong</a>.
        </li>
        <li>
          <a href="#/lesson/nat">NAT</a>, <a href="#/lesson/switch-arp">Switch & ARP</a>, <a href="#/lesson/dns">DNS</a>: các cơ chế
          mạng mà Docker dùng lại.
        </li>
        <li>
          <a href="#/lesson/cache-aside">Cache-aside</a>, <a href="#/lesson/connection-pool">Connection pool</a>,{' '}
          <a href="#/lesson/retry-backoff">Retry & backoff</a>: phía code của api.
        </li>
        <li>
          <a href="#/lesson/k8s-architecture">Kiến trúc Kubernetes</a>: Service và DNS cluster thay cho compose network khi lên production.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'docker-compose',
  section: 'infra',
  order: 743,
  level: 'Junior',
  title: 'Docker network & Docker Compose',
  short: 'Docker network & Compose',
  summary: 'Port mapping, mạng bridge, DNS giữa các container, và chạy app + DB + Redis bằng một file compose.',
  code: [
    { name: 'docker-compose.yml', lang: 'shell', source: COMPOSE, caption: 'Khai báo cả hệ thống' },
    { name: 'db', lang: 'go', source: '', variants: DB, caption: 'Code api: kết nối bằng tên service' },
    { name: 'terminal.sh', lang: 'shell', source: TERMINAL, caption: 'Lệnh chạy và quan sát' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'host', label: 'Request từ ngoài vào cổng 8080 → api → db' },
        { value: 'c2c', label: 'Container gọi container (api → redis)' },
        { value: 'restart', label: 'Postgres restart giữa chừng' },
      ],
    },
    {
      key: 'healthy',
      label: 'db có healthcheck + condition: service_healthy',
      type: 'toggle',
      hint: 'Tắt để thấy api khởi động khi Postgres chưa sẵn sàng',
    },
  ],
  defaults: { scenario: 'host', healthy: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'api / client' },
    { tone: 'net', label: 'Mạng: bridge, iptables NAT' },
    { tone: 'dns', label: 'DNS nhúng / Postgres' },
    { tone: 'kernel', label: 'Redis / volume' },
    { tone: 'ok', label: 'running / healthy' },
    { tone: 'danger', label: 'Lỗi / exited' },
  ],
};

export default lesson;
