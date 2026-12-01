import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Mode = 'async' | 'sync';
type Scenario = 'ryw' | 'failover';
type NodeId = 'p' | 'a' | 'b';
type Role = 'primary' | 'replica' | 'down' | 'rewind';

interface Wal {
  lsn: number;
  kind: 'name' | 'order';
  value: string;
  tl: number;
}

interface DbNode {
  role: Role;
  log: Wal[];
  replay: number;
  tl: number;
  lag: string;
  /** Đang đọc WAL từ ai */
  upstream: NodeId | null;
}

interface Op {
  text: string;
  res?: string;
  tone?: Tone;
}

interface S {
  n: Record<NodeId, DbNode>;
  flushed: number;
  pk: { key: string; to: 'a' | 'b'; lsn: number }[];
  ops: Op[];
  result: { text: string; sub: string; tone: Tone } | null;
  /** Dây đang hoạt động */
  wire: { w: boolean; rp: boolean; rb: boolean };
  focus: NodeId[];
  token: number | null;
  writeTo: NodeId;
  /** Trạng thái điều phối failover */
  ha: string;
}

const LSN0 = 0x398;
const STEP = 0x28;
const lsnText = (n: number) => `0/${n.toString(16).toUpperCase()}`;

const APP: CodeFile['variants'] = {
  go: {
    file: 'app.go',
    source: `// app.go: ghi vào primary, đọc từ replica (net/http + pgxpool)
primary, _ := pgxpool.New(ctx, "postgres://db-primary/shop")
replicas, _ := pgxpool.New(ctx, "postgres://db-replicas/shop") // HAProxy: round-robin a, b

mux.HandleFunc("POST /profile", func(w http.ResponseWriter, r *http.Request) {
	primary.Exec(r.Context(), "UPDATE users SET name = $1 WHERE id = $2", r.FormValue("name"), me) «write»
	w.WriteHeader(http.StatusNoContent) «ack»
})
mux.HandleFunc("GET /me", func(w http.ResponseWriter, r *http.Request) {
	var u User
	replicas.QueryRow(r.Context(), "SELECT name FROM users WHERE id = $1", me).Scan(&u.Name) «read»
	json.NewEncoder(w).Encode(u) // có thể là dữ liệu CŨ «respond»
})

// Cách sửa 1: vừa ghi xong thì đọc từ primary trong 5 giây
db := replicas; if time.Since(sess.LastWriteAt) < 5*time.Second { db = primary } «fix1»

// Cách sửa 2: nhớ LSN sau khi ghi, replica phải replay tới đó mới được đọc
primary.QueryRow(ctx, "SELECT pg_current_wal_lsn()::text").Scan(&sess.MinLSN) «lsn»
// ...lúc đọc, trên replica: «replay»
//   SELECT pg_last_wal_replay_lsn() >= $1::pg_lsn   -- chưa đủ: chờ tối đa 100 ms «replay»
db = waitReplay(ctx, replicas, sess.MinLSN, 100*time.Millisecond) // hết giờ → primary «replay,wait»
`,
  },
  node: {
    file: 'app.ts',
    source: `// app.ts: ghi vào primary, đọc từ replica (Express + pg)
const primary  = new Pool({ host: "db-primary" });
const replicas = new Pool({ host: "db-replicas" });  // HAProxy: round-robin a, b

app.post("/profile", async (req, res) => {
  await primary.query("UPDATE users SET name = $1 WHERE id = $2", [req.body.name, me]); «write»
  res.sendStatus(204); «ack»
});

app.get("/me", async (req, res) => {
  const { rows } = await replicas.query("SELECT name FROM users WHERE id = $1", [me]); «read»
  res.json(rows[0]);                      // có thể là dữ liệu CŨ «respond»
});

// Cách sửa 1: vừa ghi xong thì đọc từ primary trong 5 giây
const db = Date.now() - req.session.lastWriteAt < 5000 ? primary : replicas; «fix1»

// Cách sửa 2: nhớ LSN sau khi ghi, replica phải replay tới đó mới được đọc
const { rows: [w] } = await primary.query("SELECT pg_current_wal_lsn() AS lsn"); «lsn»
req.session.minLsn = w.lsn; «lsn»
// ...lúc đọc, trên replica: «replay»
//   SELECT pg_last_wal_replay_lsn() >= $1   -- chưa đủ: chờ tối đa 100 ms «replay»
await waitReplay(replicas, req.session.minLsn, 100);  // hết giờ → đọc primary «replay,wait»
`,
  },
  java: {
    file: 'ProfileController.java',
    source: `// ProfileController.java: ghi vào primary, đọc từ replica (Spring + JdbcTemplate)
// primary  = new JdbcTemplate(dataSource "db-primary")
// replicas = new JdbcTemplate(dataSource "db-replicas")   // HAProxy: round-robin a, b

@PostMapping("/profile")
ResponseEntity<Void> update(@RequestBody Profile p) {
  primary.update("UPDATE users SET name = ? WHERE id = ?", p.name(), me); «write»
  return ResponseEntity.noContent().build(); «ack»
}
@GetMapping("/me")
Map<String, Object> me() {
  Map<String, Object> row = replicas.queryForMap("SELECT name FROM users WHERE id = ?", me); «read»
  return row;                              // có thể là dữ liệu CŨ «respond»
}

// Cách sửa 1: vừa ghi xong thì đọc từ primary trong 5 giây
JdbcTemplate db = Duration.between(sess.lastWriteAt(), Instant.now()).toMillis() < 5000 ? primary : replicas; «fix1»

// Cách sửa 2: nhớ LSN sau khi ghi, replica phải replay tới đó mới được đọc
String lsn = primary.queryForObject("SELECT pg_current_wal_lsn()::text", String.class); «lsn»
sess.setMinLsn(lsn); «lsn»
// ...lúc đọc, trên replica: «replay»
//   SELECT pg_last_wal_replay_lsn() >= ?::pg_lsn   -- chưa đủ: chờ tối đa 100 ms «replay»
db = waitReplay(replicas, sess.getMinLsn(), Duration.ofMillis(100)) ? replicas : primary; // hết giờ → primary «replay,wait»
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: ghi vào primary, đọc từ replica (ASP.NET Core + Npgsql + Dapper)
var primary  = NpgsqlDataSource.Create("Host=db-primary;Database=shop");
var replicas = NpgsqlDataSource.Create("Host=db-replicas;Database=shop"); // HAProxy: round-robin a, b

app.MapPost("/profile", async (Profile p) => {
    await using var conn = await primary.OpenConnectionAsync();
    await conn.ExecuteAsync("UPDATE users SET name = @Name WHERE id = @me", new { p.Name, me }); «write»
    return Results.NoContent(); «ack»
});
app.MapGet("/me", async () => {
    await using var conn = await replicas.OpenConnectionAsync();
    var name = await conn.QuerySingleAsync<string>("SELECT name FROM users WHERE id = @me", new { me }); «read»
    return Results.Ok(new { name });          // có thể là dữ liệu CŨ «respond»
});

// Cách sửa 1: vừa ghi xong thì đọc từ primary trong 5 giây
var db = DateTime.UtcNow - sess.LastWriteAt < TimeSpan.FromSeconds(5) ? primary : replicas; «fix1»

// Cách sửa 2: nhớ LSN sau khi ghi, replica phải replay tới đó mới được đọc
var lsn = await pconn.QuerySingleAsync<string>("SELECT pg_current_wal_lsn()::text"); «lsn»
sess.MinLsn = lsn; «lsn»
// ...lúc đọc, trên replica: «replay»
//   SELECT pg_last_wal_replay_lsn() >= @lsn::pg_lsn   -- chưa đủ: chờ tối đa 100 ms «replay»
db = await WaitReplayAsync(replicas, sess.MinLsn, TimeSpan.FromMilliseconds(100)) ? replicas : primary; // hết giờ → primary «replay,wait»
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: ghi vào primary, đọc từ replica (axum + sqlx)
let primary = PgPool::connect("postgres://db-primary/shop").await?;
let replicas = PgPool::connect("postgres://db-replicas/shop").await?; // HAProxy: round-robin a, b

async fn update_profile(State(s): State<AppState>, Json(p): Json<Profile>) -> StatusCode {
    sqlx::query("UPDATE users SET name = $1 WHERE id = $2").bind(&p.name).bind(ME).execute(&s.primary).await.unwrap(); «write»
    StatusCode::NO_CONTENT «ack»
}
async fn me(State(s): State<AppState>) -> Json<User> {
    let u: User = sqlx::query_as("SELECT name FROM users WHERE id = $1").bind(ME).fetch_one(&s.replicas).await.unwrap(); «read»
    Json(u)                                   // có thể là dữ liệu CŨ «respond»
}

// Cách sửa 1: vừa ghi xong thì đọc từ primary trong 5 giây
let db = if sess.last_write_at.elapsed() < Duration::from_secs(5) { &s.primary } else { &s.replicas }; «fix1»

// Cách sửa 2: nhớ LSN sau khi ghi, replica phải replay tới đó mới được đọc
let (lsn,): (String,) = sqlx::query_as("SELECT pg_current_wal_lsn()::text").fetch_one(&s.primary).await?; «lsn»
sess.min_lsn = lsn; «lsn»
// ...lúc đọc, trên replica: «replay»
//   SELECT pg_last_wal_replay_lsn() >= $1::pg_lsn   -- chưa đủ: chờ tối đa 100 ms «replay»
let db = wait_replay(&s.replicas, &sess.min_lsn, Duration::from_millis(100)).await.unwrap_or(&s.primary); // hết giờ → primary «replay,wait»
`,
  },
};

const CONF = `# postgresql.conf trên primary
wal_level = replica
max_wal_senders = 10

# Chế độ ASYNC (mặc định): COMMIT không chờ replica nào
synchronous_standby_names = ''

# Chế độ SYNC: COMMIT chờ replica_a replay xong
synchronous_standby_names = 'FIRST 1 (replica_a)'
synchronous_commit = remote_apply

# Trên replica (file standby.signal + postgresql.auto.conf)
primary_conninfo = 'host=db-primary user=replicator application_name=replica_a'
hot_standby = on                     # cho phép SELECT trên replica
max_standby_streaming_delay = 30s    # replay được phép chờ query dài
`;

const FAILOVER = `# Primary chết: Patroni (hoặc repmgr, RDS Multi-AZ) tự failover
etcd: khoá leader /service/shop/leader hết TTL (ttl: 30)
patroni@replica_a: received_lsn = ?
patroni@replica_b: received_lsn = ?
→ chọn replica có LSN cao nhất (và lag < maximum_lag_on_failover)
replica_a: SELECT pg_promote();      -- timeline 1 → 2, bắt đầu nhận ghi
replica_b: primary_conninfo → replica_a, tiếp tục streaming
HAProxy / VIP / DNS: db-primary → replica_a
primary cũ sống lại: pg_rewind --source-server=replica_a, chạy lại như replica
`;

function lineIn(src: string, needle: string, from = 1): number {
  const lines = src.split('\n');
  for (let i = from - 1; i < lines.length; i++) if (lines[i].includes(needle)) return i + 1;
  return 1;
}
const ref = (file: string, src: string) => (a: string, b?: string) => {
  const s = lineIn(src, a);
  return b ? `${file}:${s}-${lineIn(src, b, s)}` : `${file}:${s}`;
};
const cf = ref('postgresql.conf', CONF);
const fo = ref('failover.txt', FAILOVER);

function getMode(v: unknown): Mode {
  return v === 'sync' ? 'sync' : 'async';
}
function getScenario(v: unknown): Scenario {
  return v === 'failover' ? 'failover' : 'ryw';
}

function dataOf(n: DbNode): string[] {
  const applied = n.log.filter((w) => w.lsn <= n.replay);
  if (!applied.length) return [];
  if (applied[0].kind === 'name') return [`name = '${applied[applied.length - 1].value}'`];
  return [applied.map((w) => w.value).join(' ')];
}

function build(inputs: Record<string, unknown>) {
  const mode = getMode(inputs.mode);
  const sc = getScenario(inputs.scenario);
  const sync = mode === 'sync';
  const first: Wal = sc === 'ryw' ? { lsn: LSN0, kind: 'name', value: 'An', tl: 1 } : { lsn: LSN0, kind: 'order', value: '#1000', tl: 1 };
  const node = (role: Role, up: NodeId | null): DbNode => ({ role, log: [first], replay: LSN0, tl: 1, lag: '0 ms', upstream: up });

  const r = recorder<S>({
    n: { p: node('primary', null), a: node('replica', 'p'), b: node('replica', 'p') },
    flushed: LSN0,
    pk: [],
    ops: [],
    result: null,
    wire: { w: false, rp: false, rb: false },
    focus: [],
    token: null,
    writeTo: 'p',
    ha: '',
  });
  const s = r.state;
  let next = LSN0;

  const quiet = () => {
    s.wire = { w: false, rp: false, rb: false };
    s.focus = [];
  };
  /** Primary ghi một bản ghi WAL (chưa flush). */
  const append = (kind: Wal['kind'], value: string) => {
    next += STEP;
    const w: Wal = { lsn: next, kind, value, tl: s.n.p.tl };
    s.n.p.log.push(w);
    return w;
  };
  const commitLocal = (w: Wal) => {
    s.flushed = w.lsn;
    s.n.p.replay = w.lsn;
  };
  const send = (w: Wal, to: ('a' | 'b')[]) => {
    for (const t of to) s.pk.push({ key: `${w.lsn}-${t}`, to: t, lsn: w.lsn });
  };
  const receive = (to: 'a' | 'b', w: Wal, apply: boolean) => {
    s.pk = s.pk.filter((p) => !(p.to === to && p.lsn === w.lsn));
    if (!s.n[to].log.some((x) => x.lsn === w.lsn)) s.n[to].log.push(w);
    if (apply) s.n[to].replay = w.lsn;
  };
  const recvOf = (id: NodeId) => s.n[id].log[s.n[id].log.length - 1].lsn;

  /* ---------- Bước 0 ---------- */
  r.step({
    title: `Một primary, hai replica · chế độ ${sync ? 'SYNC (replica_a)' : 'ASYNC'}`,
    note: (
      <>
        <p>
          Mọi lệnh <b>ghi</b> đi vào <b>primary</b>. Primary ghi thay đổi vào WAL (write-ahead log, xem bài{' '}
          <a href="#/lesson/wal-recovery">WAL &amp; recovery</a>), rồi tiến trình <code>walsender</code> stream các bản ghi WAL đó sang từng
          replica. Mỗi replica có <code>walreceiver</code> nhận WAL và tiến trình startup <b>replay</b> lại, nên dữ liệu replica là bản sao của
          primary, chậm hơn một chút.
        </p>
        <p>
          App đọc từ replica để chia tải. <b>replica_a</b> cùng AZ với primary (RTT ~0.5 ms), <b>replica_b</b> ở region khác và đang bận.{' '}
          {sync ? (
            <>
              Chế độ <b>sync</b>: <code>synchronous_standby_names = 'FIRST 1 (replica_a)'</code>, COMMIT chờ replica_a replay xong; replica_b vẫn
              async.
            </>
          ) : (
            <>
              Chế độ <b>async</b> (mặc định của Postgres): COMMIT trả về ngay khi WAL nằm trên đĩa primary, không chờ replica nào.
            </>
          )}
        </p>
      </>
    ),
    code: sync ? cf("'FIRST 1", 'remote_apply') : cf("synchronous_standby_names = ''"),
    log: log.app(`topology: primary → replica_a${sync ? ' (sync)' : ''}, replica_b (async)`),
  });

  if (sc === 'ryw') {
    /* ===================== Read-your-writes ===================== */
    const w1 = append('name', 'An Nguyễn');
    s.wire.w = true;
    s.focus = ['p'];
    s.ops.push({ text: "POST name='An Nguyễn'" });
    r.step({
      title: `Người dùng đổi tên: UPDATE vào primary, WAL ${lsnText(w1.lsn)}`,
      note: (
        <p>
          User 42 đổi tên hiển thị thành "An Nguyễn". App gửi <code>UPDATE</code> tới <b>primary</b>. Primary sửa trang dữ liệu trong bộ nhớ và
          sinh một bản ghi WAL ở vị trí <code>{lsnText(w1.lsn)}</code>. LSN (Log Sequence Number) là vị trí byte trong WAL: tăng dần, nên so
          sánh LSN cho biết ai đã có thay đổi nào.
        </p>
      ),
      code: 'app:@write',
      log: log.os(`primary: WAL insert ${lsnText(w1.lsn)} UPDATE users#42`),
    });

    commitLocal(w1);
    send(w1, ['a', 'b']);
    s.n.a.lag = '0.4 ms';
    s.n.b.lag = 'đang tăng';
    if (!sync) s.ops[s.ops.length - 1].res = '204 · 2 ms';
    if (!sync) s.ops[s.ops.length - 1].tone = 'ok';
    r.step({
      title: sync ? 'COMMIT: flush WAL, gửi đi, rồi CHỜ replica_a' : 'COMMIT: flush WAL rồi trả về ngay, không chờ replica',
      note: sync ? (
        <p>
          WAL được <code>fsync</code> xuống đĩa primary, walsender gửi bản ghi cho cả hai replica. Nhưng client <b>chưa</b> nhận được 204: với{' '}
          <code>remote_apply</code>, backend đứng chờ tới khi replica_a báo "đã replay tới {lsnText(w1.lsn)}". Mỗi lần ghi tốn thêm ít nhất một
          RTT tới replica_a.
        </p>
      ) : (
        <p>
          WAL được <code>fsync</code> xuống đĩa primary là đủ bền trên máy này, COMMIT trả về ngay: client nhận <b>204 sau 2 ms</b>. Việc gửi
          WAL sang replica diễn ra <b>song song, sau đó</b>. Ghi nhanh, nhưng lúc này hai replica chưa có tên mới.
        </p>
      ),
      code: 'app:@ack',
      log: [log.os(`primary: fsync WAL ${lsnText(w1.lsn)}`), sync ? log.app('COMMIT chờ replica_a…') : log.ok('COMMIT → 204 (2 ms)')],
    });

    receive('a', w1, true);
    receive('b', w1, false);
    s.n.a.lag = '0.6 ms';
    s.n.b.lag = '820 ms';
    s.focus = ['a', 'b'];
    s.wire.w = false;
    if (sync) {
      s.ops[s.ops.length - 1].res = '204 · 3 ms';
      s.ops[s.ops.length - 1].tone = 'ok';
    }
    r.step({
      title: 'replica_a replay xong; replica_b nhận được nhưng chưa replay',
      note: (
        <>
          <p>
            replica_a ở gần, nhận và replay trong chưa tới 1 ms: giờ nó có <code>name = 'An Nguyễn'</code>.{' '}
            {sync && <>Nó gửi xác nhận về primary, COMMIT mới trả 204 cho client (3 ms thay vì 2 ms).</>}
          </p>
          <p>
            replica_b đã <b>nhận</b> WAL ({lsnText(recvOf('b'))}) nhưng tiến trình replay đang bị chặn bởi một query báo cáo dài (replay không
            được xoá phiên bản hàng mà query đó còn đọc, phải chờ tới <code>max_standby_streaming_delay</code>). Dữ liệu nó trả ra vẫn là bản
            cũ. Nhận ≠ áp dụng.
          </p>
        </>
      ),
      code: cf('max_standby_streaming_delay'),
      log: [log.ok(`replica_a: replay ${lsnText(w1.lsn)}`), log.warn(`replica_b: recv ${lsnText(w1.lsn)}, replay ${lsnText(s.n.b.replay)}`)],
    });

    s.focus = ['b'];
    s.wire.rb = true;
    s.ops.push({ text: 'GET /me @replica_b', res: "'An' cũ!", tone: 'danger' });
    s.result = { text: "Tên: 'An'", sub: 'đọc từ replica_b, 5 ms sau khi lưu', tone: 'danger' };
    r.step({
      title: "Ngay sau đó GET /me → replica_b → vẫn thấy 'An'",
      note: (
        <>
          <p>
            Trình duyệt lưu xong thì tải lại trang hồ sơ. Lần đọc đi qua pool <code>replicas</code>, HAProxy chia round-robin và lần này rơi vào{' '}
            <b>replica_b</b>. Kết quả: tên cũ. Người dùng tưởng lưu thất bại, bấm lưu lần nữa, hoặc báo lỗi.
          </p>
          <p>
            Đây là bất thường <b>read-your-writes</b>: một người không đọc lại được chính thứ mình vừa ghi.{' '}
            {sync ? (
              <>
                Chế độ sync <b>không cứu</b> được ở đây: nó chỉ đảm bảo cho replica_a; replica_b vẫn async. Muốn mọi replica luôn mới thì mỗi
                lần ghi phải chờ mọi replica, kể cả cái ở xa và đang bận.
              </>
            ) : (
              <>Với async, replica nào cũng có thể chậm; chỉ là replica_b chậm hơn.</>
            )}
          </p>
        </>
      ),
      code: 'app:@read,@respond',
      log: log.warn("GET /me @replica_b → name='An' (stale)"),
    });

    s.focus = ['a'];
    s.wire.rb = false;
    s.ops.push({ text: 'F5: GET /me @replica_a', res: "'An Nguyễn'", tone: 'ok' });
    s.result = { text: "Tên: 'An Nguyễn'", sub: 'F5 lần 2: HAProxy chọn replica_a', tone: 'ok' };
    r.step({
      title: "Người dùng bấm F5: lần này rơi vào replica_a → 'An Nguyễn'",
      note: (
        <p>
          Round-robin chuyển lần đọc sau sang replica_a, nơi đã replay xong: tên mới hiện ra. Người dùng yên tâm. Nhưng mỗi lần đọc là một lần
          "bốc thăm" replica, và kết quả phụ thuộc vào việc bốc trúng replica nào.
        </p>
      ),
      code: 'app:@read',
      log: log.app("GET /me @replica_a → name='An Nguyễn'"),
    });

    s.focus = ['b'];
    s.wire.rb = true;
    s.ops.push({ text: 'F5: GET /me @replica_b', res: "'An' lại cũ!", tone: 'danger' });
    s.result = { text: "Tên: 'An'", sub: 'F5 lần 3: dữ liệu "đi lùi"', tone: 'danger' };
    r.step({
      title: "F5 lần nữa: lại replica_b → 'An'. Dữ liệu đi lùi thời gian",
      note: (
        <p>
          Lần đọc thứ ba lại rơi vào replica_b vẫn đang tụt: tên cũ quay lại. Đây là bất thường thứ hai, vi phạm <b>monotonic reads</b>: người
          dùng đã thấy trạng thái mới rồi lại thấy trạng thái cũ hơn. Với một bình luận, nó "biến mất" rồi hiện lại. Cách chống riêng cho lỗi
          này: gắn mỗi user với một replica cố định (sticky), để ít nhất họ không đi lùi.
        </p>
      ),
      code: 'app:@respond',
      log: log.warn("GET /me @replica_b → name='An' (đi lùi)"),
    });

    r.step({
      title: 'Đo replication lag trên primary',
      note: (
        <>
          <p>
            View <code>pg_stat_replication</code> trên primary cho thấy từng replica đã nhận / ghi / replay tới LSN nào và chậm bao lâu (bảng
            góc phải). replica_b có <code>replay_lag</code> 820 ms.
          </p>
          <p>
            Lag thường dưới 1 giây, nhưng có thể vọt lên hàng chục giây khi: replica bị query dài chặn replay, mạng giữa region chập chờn, primary
            ghi ồ ạt (migration, batch import), replica yếu hơn primary. Code đọc từ replica phải coi dữ liệu có thể <b>cũ</b> một khoảng không
            giới hạn trước.
          </p>
        </>
      ),
      code: cf('hot_standby'),
      log: log.app('pg_stat_replication: replica_b replay_lag = 00:00:00.82'),
    });

    s.n.b.replay = w1.lsn;
    s.n.b.lag = '0 ms';
    s.wire.rb = false;
    s.result = { text: "Tên: 'An Nguyễn'", sub: 'replica_b đã bắt kịp (sau ~0.8 s)', tone: 'ok' };
    r.step({
      title: 'replica_b bắt kịp: eventual consistency',
      note: (
        <p>
          Query báo cáo kết thúc, replica_b replay tới {lsnText(w1.lsn)}: giờ cả ba node giống nhau. Đây là <b>nhất quán cuối cùng</b>{' '}
          (eventual consistency): nếu không ai ghi nữa, mọi bản sao sẽ hội tụ. Vấn đề là "cuối cùng" có thể đến sau khi người dùng đã nhìn
          thấy dữ liệu sai. Hai cách sửa phổ biến ở các bước sau.
        </p>
      ),
      code: 'app:@respond',
      log: log.ok(`replica_b: replay ${lsnText(w1.lsn)}, lag 0`),
    });

    /* Fix 1 */
    quiet();
    const w2 = append('name', 'An N.');
    commitLocal(w2);
    send(w2, ['a', 'b']);
    if (sync) receive('a', w2, true);
    s.n.b.lag = '700 ms';
    s.wire.w = true;
    s.focus = ['p'];
    s.ops.push({ text: "POST name='An N.'", res: sync ? '204 · 3 ms' : '204 · 2 ms', tone: 'ok' });
    s.result = null;
    r.step({
      title: 'Cách sửa 1: ghi xong thì nhớ lastWriteAt trong session',
      note: (
        <p>
          User đổi tên lần nữa ("An N.", WAL {lsnText(w2.lsn)}). Lần này app ghi thêm <code>session.lastWriteAt = now</code>. Quy tắc: trong 5
          giây sau khi <b>chính user này</b> ghi, mọi lần đọc của user đó đi thẳng vào primary. Người khác vẫn đọc replica bình thường.
        </p>
      ),
      code: 'app:@fix1',
      log: log.app(`commit ${lsnText(w2.lsn)}; session.lastWriteAt = now`),
    });

    s.wire = { w: false, rp: true, rb: false };
    s.focus = ['p'];
    s.ops.push({ text: 'GET /me @primary', res: "'An N.' ✓", tone: 'ok' });
    s.result = { text: "Tên: 'An N.'", sub: 'đọc từ primary (vừa ghi < 5 s)', tone: 'ok' };
    r.step({
      title: 'GET /me trong 5 giây → đọc từ primary → đúng',
      note: (
        <>
          <p>
            Lần đọc này đi vào primary, nơi luôn có dữ liệu mới nhất: thấy "An N." ngay, dù replica_b vẫn còn chậm{' '}
            {s.n.b.lag}.
          </p>
          <p>
            Ưu: đơn giản, chắc chắn. Nhược: con số 5 giây là đoán; nếu lag vượt 5 giây vẫn sai. Nếu nhiều người vừa ghi (hệ thống ghi nhiều), phần
            lớn lần đọc dồn về primary và mất ý nghĩa của replica. Với nhiều thiết bị của cùng user, cờ phải nằm ở server (Redis), không chỉ
            cookie.
          </p>
        </>
      ),
      code: 'app:@fix1',
      log: log.ok("GET /me @primary → 'An N.'"),
    });

    /* replicas bắt kịp */
    receive('a', w2, true);
    receive('b', w2, true);
    s.n.a.lag = '0 ms';
    s.n.b.lag = '0 ms';

    /* Fix 2 */
    quiet();
    const w3 = append('name', 'Nguyễn Văn An');
    commitLocal(w3);
    send(w3, ['a', 'b']);
    receive('a', w3, true);
    receive('b', w3, false);
    s.n.b.lag = '40 ms';
    s.token = w3.lsn;
    s.wire.w = true;
    s.focus = ['p'];
    s.ops.push({ text: "POST name='Nguyễn Văn An'", res: '204 + LSN', tone: 'ok' });
    s.result = { text: `minLsn = ${lsnText(w3.lsn)}`, sub: 'lưu trong session sau khi commit', tone: 'dns' };
    r.step({
      title: `Cách sửa 2: ghi xong, lấy LSN ${lsnText(w3.lsn)} làm "token"`,
      note: (
        <p>
          Lần ghi thứ ba. Sau khi commit, app hỏi primary <code>pg_current_wal_lsn()</code> = <b>{lsnText(w3.lsn)}</b> và lưu vào session.
          Token này nói chính xác: "muốn đọc thấy thay đổi của tôi, replica phải replay ít nhất tới {lsnText(w3.lsn)}". replica_a đã tới đó;
          replica_b mới nhận, chưa replay.
        </p>
      ),
      code: 'app:@lsn',
      log: log.app(`session.minLsn = ${lsnText(w3.lsn)}`),
    });

    s.wire = { w: false, rp: false, rb: true };
    s.focus = ['b'];
    s.ops.push({ text: 'GET /me @replica_b', res: 'chờ replay…', tone: 'kernel' });
    s.result = { text: `${lsnText(s.n.b.replay)} < ${lsnText(w3.lsn)}`, sub: 'replica_b chưa đủ mới: chờ (tối đa 100 ms)', tone: 'kernel' };
    r.step({
      title: `GET /me rơi vào replica_b: replay ${lsnText(s.n.b.replay)} < token → chờ`,
      note: (
        <p>
          Trước khi đọc, app hỏi replica_b <code>pg_last_wal_replay_lsn()</code> = {lsnText(s.n.b.replay)}, nhỏ hơn token. Thay vì đọc dữ liệu
          cũ, app <b>chờ</b> (thăm dò mỗi vài ms, hoặc dùng hàm chờ có sẵn nếu DB hỗ trợ) tối đa 100 ms. Hết giờ mà vẫn chưa đủ thì chuyển sang
          đọc primary.
        </p>
      ),
      code: 'app:@replay',
      log: log.app(`replica_b replay ${lsnText(s.n.b.replay)} < ${lsnText(w3.lsn)}: wait`),
    });

    s.n.b.replay = w3.lsn;
    s.n.b.lag = '0 ms';
    s.ops[s.ops.length - 1] = { text: 'GET /me @replica_b', res: "'Nguyễn Văn An' ✓", tone: 'ok' };
    s.result = { text: "Tên: 'Nguyễn Văn An'", sub: 'replica_b replay đủ sau 40 ms rồi mới đọc', tone: 'ok' };
    r.step({
      title: '40 ms sau: replica_b đủ mới → đọc, kết quả đúng',
      note: (
        <>
          <p>
            replica_b replay tới {lsnText(w3.lsn)}, điều kiện thoả, app chạy SELECT trên chính replica đó và thấy tên mới. Đọc vẫn được chia tải
            sang replica; chỉ trả thêm 40 ms trong trường hợp hiếm khi replica chậm.
          </p>
          <p>
            Đây là cách nhiều hệ thống làm "causal consistency": MySQL có <code>WAIT_FOR_EXECUTED_GTID_SET</code>, MongoDB có causally consistent
            session (afterClusterTime), một số proxy Postgres tự theo dõi LSN cho mỗi session.
          </p>
        </>
      ),
      code: 'app:@wait',
      log: log.ok("replica_b replay ≥ token → name='Nguyễn Văn An'"),
    });
  } else {
    /* ===================== Failover ===================== */
    const w1 = append('order', '#1001');
    commitLocal(w1);
    receive('a', w1, true);
    receive('b', w1, true);
    s.ops.push({ text: 'Đặt hàng #1001', res: '201', tone: 'ok' });
    s.wire.w = true;
    s.focus = ['p', 'a', 'b'];
    r.step({
      title: 'Bình thường: đơn #1001 ghi vào primary, sao chép sang cả hai replica',
      note: (
        <p>
          Kịch bản này là đơn hàng. Đơn #1001 được INSERT vào primary (WAL {lsnText(w1.lsn)}), commit, và vài ms sau cả hai replica đã replay.
          Ba node giống hệt nhau. Mọi chuyện ổn khi primary còn sống.
        </p>
      ),
      code: 'app:@write',
      log: log.ok(`#1001 @${lsnText(w1.lsn)} replicated to a, b`),
    });

    const w2 = append('order', '#1002');
    commitLocal(w2);
    send(w2, ['a', 'b']);
    s.focus = ['p'];
    s.ops.push({ text: 'Đặt hàng #1002', res: sync ? 'chờ replica_a…' : '201 ✓', tone: sync ? 'kernel' : 'ok' });
    s.result = sync ? null : { text: 'Khách thấy: "Đặt hàng thành công #1002"', sub: 'đã trừ tiền thẻ', tone: 'ok' };
    r.step({
      title: sync ? `Đơn #1002: COMMIT chờ replica_a xác nhận` : `Đơn #1002: COMMIT trả 201 ngay, WAL ${lsnText(w2.lsn)} còn trên đường`,
      note: sync ? (
        <p>
          WAL {lsnText(w2.lsn)} đã nằm trên đĩa primary và đang được gửi đi. Với sync, client <b>chưa</b> nhận phản hồi: COMMIT chờ replica_a
          replay xong.
        </p>
      ) : (
        <p>
          Primary flush WAL {lsnText(w2.lsn)} xuống đĩa của nó, trả <b>201</b> ngay. Ứng dụng gọi cổng thanh toán, trừ tiền khách, hiện "Đặt
          hàng thành công". Bản ghi WAL cho #1002 vẫn đang <b>trên đường</b> tới hai replica.
        </p>
      ),
      code: sync ? cf('synchronous_commit = remote_apply') : cf("synchronous_standby_names = ''"),
      log: sync ? log.app(`COMMIT #1002: wait for replica_a ≥ ${lsnText(w2.lsn)}`) : log.ok(`COMMIT #1002 → 201 (WAL ${lsnText(w2.lsn)} chưa tới replica)`),
    });

    if (sync) {
      receive('a', w2, true);
      s.focus = ['a'];
      s.ops[s.ops.length - 1] = { text: 'Đặt hàng #1002', res: '201 ✓', tone: 'ok' };
      s.result = { text: 'Khách thấy: "Đặt hàng thành công #1002"', sub: 'replica_a đã có #1002', tone: 'ok' };
      r.step({
        title: 'replica_a replay #1002, xác nhận → COMMIT trả 201',
        note: (
          <p>
            replica_a nhận, ghi và replay {lsnText(w2.lsn)}, báo về primary. Lúc này mới trả 201 cho khách. Điểm mấu chốt: tại thời điểm khách
            thấy "thành công", đơn #1002 đã tồn tại trên <b>hai máy</b>. replica_b (async) vẫn chưa nhận.
          </p>
        ),
        code: cf('synchronous_commit = remote_apply'),
        log: log.ok(`replica_a ack ${lsnText(w2.lsn)} → COMMIT 201`),
      });
    } else {
      s.focus = ['p', 'a', 'b'];
      s.n.a.lag = '~1 ms';
      s.n.b.lag = '~800 ms';
      r.step({
        title: 'Khoảng hở: commit đã xác nhận nhưng chỉ nằm trên một máy',
        note: (
          <>
            <p>
              Trong khoảng thời gian bằng replication lag (thường vài ms, có lúc vài giây), đơn #1002 đã được hứa với khách nhưng chỉ có{' '}
              <b>một bản</b> trên đĩa primary. Đĩa primary vẫn bền (đã fsync), nên nếu primary chỉ khởi động lại thì không mất gì.
            </p>
            <p>
              Rủi ro chỉ xuất hiện nếu trong khoảng hở này ta <b>bỏ hẳn</b> primary và chuyển sang một replica. Đó đúng là điều failover tự động
              làm.
            </p>
          </>
        ),
        code: cf("synchronous_standby_names = ''"),
        log: log.warn(`#1002 chỉ có trên primary (a, b chưa nhận ${lsnText(w2.lsn)})`),
      });
    }

    s.n.p.role = 'down';
    s.pk = [];
    s.n.a.lag = '—';
    s.n.b.lag = '—';
    s.focus = ['p'];
    s.wire.w = false;
    s.ha = 'primary không phản hồi';
    r.step({
      title: 'Primary chết đột ngột (mất điện, kernel panic)',
      note: (
        <>
          <p>
            Máy primary tắt phụt. Mọi WAL đang trong bộ đệm gửi hoặc trên dây <b>mất theo</b>.{' '}
            {sync ? (
              <>replica_b chưa kịp nhận #1002. replica_a thì đã có từ trước.</>
            ) : (
              <>
                Cả hai replica <b>chưa kịp nhận</b> {lsnText(w2.lsn)}. Đơn #1002 chỉ tồn tại trên đĩa của một máy vừa chết.
              </>
            )}
          </p>
          <p>Ở góc app: mọi lệnh ghi lỗi <code>connection refused</code>. Đọc từ replica vẫn chạy (replica là read-only).</p>
        </>
      ),
      log: log.warn('primary: down (no heartbeat)'),
    });

    s.wire.rb = true;
    s.focus = ['b'];
    s.ops.push({ text: 'GET /orders @replica_b', res: '200 (đọc vẫn chạy)', tone: 'ok' });
    r.step({
      title: 'Đọc vẫn chạy trên replica, ghi thì không',
      note: (
        <p>
          Trang xem đơn hàng vẫn hoạt động nhờ replica: đây là lợi ích HA đầu tiên của replication. Nhưng replica đang ở chế độ recovery, mọi
          lệnh ghi gửi nhầm vào nó đều bị từ chối: <code>ERROR: cannot execute INSERT in a read-only transaction</code>. Hệ thống đang "nửa sống":
          đọc được, không ghi được.
        </p>
      ),
      code: cf('hot_standby'),
      log: log.app('GET /orders @replica_b → 200; INSERT → read-only error'),
    });
    s.wire.rb = false;

    s.ops.push({ text: 'Đặt hàng #1003', res: 'lỗi kết nối', tone: 'danger' });
    s.ha = 'chờ TTL khoá leader hết hạn…';
    s.focus = [];
    r.step({
      title: 'Phát hiện lỗi: chờ khoá leader hết hạn',
      note: (
        <p>
          Patroni trên mỗi node giữ một khoá leader trong etcd, gia hạn đều đặn (giống <a href="#/lesson/heartbeat">heartbeat</a>). Primary chết
          thì không gia hạn được, sau <code>ttl</code> (30 s) khoá hết hạn. Không thể failover ngay lập tức: mạng chập chờn 2 giây mà đã đổi
          primary thì còn nguy hiểm hơn. Trong khoảng này hệ thống <b>không nhận ghi</b>: đó là RTO (thời gian phục hồi).
        </p>
      ),
      code: fo('etcd: khoá leader'),
      log: [log.warn('POST /orders → ECONNREFUSED'), log.os('etcd: leader key expired (ttl 30s)')],
    });

    const ra = recvOf('a');
    const rb = recvOf('b');
    s.ha = `a: ${lsnText(ra)} · b: ${lsnText(rb)} → chọn replica_a`;
    s.focus = ['a', 'b'];
    r.step({
      title: `So LSN: replica_a ${lsnText(ra)}, replica_b ${lsnText(rb)} → chọn replica_a`,
      note: (
        <p>
          Các replica báo LSN đã nhận được. Node có LSN cao nhất mất ít dữ liệu nhất nên được chọn.{' '}
          {ra > rb ? (
            <>replica_a ({lsnText(ra)}) đi trước replica_b: nó có #1002 nhờ chế độ sync.</>
          ) : (
            <>Hai replica bằng nhau ({lsnText(ra)}), chọn replica_a theo độ ưu tiên (cùng AZ, khoẻ hơn). Không ai có {lsnText(w2.lsn)}.</>
          )}{' '}
          Patroni cũng không promote replica nào lag quá <code>maximum_lag_on_failover</code>.
        </p>
      ),
      code: fo('patroni@replica_a', '→ chọn replica'),
      log: log.app(`candidates: a=${lsnText(ra)} b=${lsnText(rb)} → replica_a`),
    });

    s.n.a.role = 'primary';
    s.n.a.tl = 2;
    s.n.a.upstream = null;
    s.n.a.lag = '';
    s.writeTo = 'a';
    s.ha = 'replica_a được promote, timeline 2';
    s.focus = ['a'];
    r.step({
      title: 'Promote replica_a thành primary mới (timeline 2)',
      note: (
        <p>
          <code>pg_promote()</code>: replica_a dừng nhận WAL, replay nốt những gì đã có, rồi mở cửa cho ghi. Nó bắt đầu <b>timeline 2</b>: một
          nhánh lịch sử mới rẽ ra từ LSN {lsnText(ra)}. Mọi thứ primary cũ ghi sau điểm này (nếu có) thuộc timeline 1 và không còn là "sự
          thật".
        </p>
      ),
      code: fo('SELECT pg_promote()'),
      log: log.ok(`replica_a promoted, timeline 2 @${lsnText(ra)}`),
    });

    s.n.b.upstream = 'a';
    s.n.b.tl = 2;
    if (sync) {
      const w = s.n.a.log.find((x) => x.lsn === w2.lsn)!;
      receive('b', w, true);
    }
    s.n.b.lag = '0 ms';
    s.ha = 'db-primary → replica_a';
    s.focus = ['a', 'b'];
    s.ops.push({ text: 'Đặt hàng #1003 (thử lại)', res: '201 ✓', tone: 'ok' });
    const w3: Wal = { lsn: Math.max(ra, rb) + STEP, kind: 'order', value: '#1003', tl: 2 };
    s.n.a.log.push(w3);
    s.n.a.replay = w3.lsn;
    s.n.b.log.push(w3);
    s.n.b.replay = w3.lsn;
    r.step({
      title: 'replica_b theo primary mới, app trỏ db-primary sang replica_a',
      note: (
        <p>
          replica_b đổi <code>primary_conninfo</code> sang replica_a và stream tiếp{sync ? ' (nhận luôn #1002 từ replica_a)' : ''}. HAProxy/VIP/DNS
          chuyển <code>db-primary</code> sang replica_a. Ghi hoạt động trở lại: đơn #1003 thành công. Tổng thời gian gián đoạn ghi: khoảng 30–40
          giây.
        </p>
      ),
      code: fo('replica_b: primary_conninfo', 'HAProxy'),
      log: log.ok('db-primary → replica_a; writes OK'),
    });

    const has1002 = s.n.a.log.some((x) => x.value === '#1002');
    s.result = has1002
      ? { text: 'Đơn #1002: còn ✓', sub: 'RPO = 0: không mất commit nào', tone: 'ok' }
      : { text: 'Đơn #1002: KHÔNG TỒN TẠI', sub: 'khách đã trả tiền, DB không có đơn', tone: 'danger' };
    s.focus = ['a'];
    r.step({
      title: has1002 ? 'Kiểm tra: đơn #1002 vẫn còn, không mất dữ liệu' : 'Kiểm tra: đơn #1002 biến mất, dù khách đã nhận 201',
      note: has1002 ? (
        <p>
          Vì COMMIT của #1002 chỉ trả về sau khi replica_a đã replay, primary mới chắc chắn có nó. <b>RPO = 0</b> (không mất giao dịch đã xác
          nhận). Cái giá đã trả từ trước: mỗi lần ghi chậm hơn một RTT tới replica_a.
        </p>
      ) : (
        <>
          <p>
            Primary mới chưa từng nhận {lsnText(w2.lsn)}. Đơn #1002 đã được xác nhận với khách, tiền đã trừ, nhưng không có trong database.
            Đây là <b>mất dữ liệu khi failover ở chế độ async</b>: lượng mất tối đa bằng replication lag lúc primary chết (RPO &gt; 0).
          </p>
          <p>
            Hậu quả kiểu này phải xử lý bằng nghiệp vụ: đối soát với cổng thanh toán, hoàn tiền, hoặc dựng lại từ log sự kiện (outbox, xem bài{' '}
            <a href="#/lesson/transactional-outbox">Transactional outbox</a>).
          </p>
        </>
      ),
      log: has1002 ? log.ok('SELECT … #1002 → found') : log.warn('SELECT … WHERE id = 1002 → 0 rows (data loss)'),
    });

    s.n.p.role = 'rewind';
    s.ha = 'primary cũ: pg_rewind rồi làm replica';
    s.focus = ['p'];
    r.step({
      title: 'Primary cũ sống lại: phải tua lại, không được nhận ghi',
      note: (
        <>
          <p>
            Máy cũ khởi động lại, vẫn nghĩ mình là primary, trên đĩa {has1002 ? 'có WAL timeline 1' : <>còn đơn #1002 ở {lsnText(w2.lsn)} trên timeline 1</>}.
            Nếu app nào đó còn ghi vào nó, ta có <b>hai primary</b> (split-brain) với hai lịch sử khác nhau, gần như không thể gộp lại tự động.
          </p>
          <p>
            Vì vậy cần <b>fencing</b>: Patroni tự hạ node mất khoá leader xuống read-only, hoặc STONITH tắt hẳn máy (cùng ý tưởng với fencing token
            ở bài <a href="#/lesson/distributed-lock">Distributed lock</a>). Sau đó <code>pg_rewind</code> cắt bỏ phần WAL rẽ nhánh, node cũ chạy
            lại như replica của replica_a.
          </p>
        </>
      ),
      code: fo('primary cũ sống lại'),
      log: log.os('old primary: pg_rewind → follow replica_a (timeline 2)'),
    });

    s.ha = has1002 ? 'RTO ≈ 35 s · RPO = 0' : 'RTO ≈ 35 s · RPO ≈ 1 giao dịch';
    s.focus = [];
    r.step({
      title: `Đo sự cố bằng hai con số: RTO ≈ 35 s, RPO ${has1002 ? '= 0' : '> 0'}`,
      note: (
        <>
          <p>
            <b>RTO</b> (Recovery Time Objective): hệ thống không ghi được bao lâu. Ở đây ≈ TTL 30 s + promote + đổi định tuyến ≈ 35 s. Giảm TTL thì
            failover nhanh hơn nhưng dễ failover nhầm khi mạng chập chờn.
          </p>
          <p>
            <b>RPO</b> (Recovery Point Objective): mất tối đa bao nhiêu dữ liệu đã xác nhận.{' '}
            {has1002 ? 'Sync cho RPO = 0.' : 'Async cho RPO bằng lượng WAL chưa gửi kịp: lần này là đơn #1002.'} Khi thiết kế, hãy hỏi nghiệp vụ
            chấp nhận RTO/RPO bao nhiêu, rồi mới chọn async hay sync.
          </p>
        </>
      ),
      code: fo('→ chọn replica'),
      log: log.app(s.ha),
    });

    s.focus = [];
    r.step({
      title: sync ? 'Cái giá của sync: chậm hơn và có thể chặn ghi' : 'Đánh đổi: async nhanh nhưng có thể mất dữ liệu',
      note: (
        <>
          <p>
            {sync ? (
              <>
                Sync cứu được #1002, nhưng: mỗi COMMIT chờ thêm RTT (cùng AZ ~0.5 ms, khác region 30–80 ms). Tệ hơn, nếu replica_a chết thì với{' '}
                <code>FIRST 1 (replica_a)</code> mọi COMMIT <b>treo</b> cho tới khi có standby sync. Cấu hình thực tế thường dùng quorum{' '}
                <code>ANY 1 (replica_a, replica_b)</code>: chờ một trong hai, chịu được mất một replica.
              </>
            ) : (
              <>
                Async: ghi nhanh nhất, replica chết không ảnh hưởng primary, nhưng failover có thể mất những gì chưa kịp gửi. Nhiều hệ thống chấp
                nhận mất vài trăm ms dữ liệu hiếm khi xảy ra; hệ thống tiền bạc thường chọn sync (quorum) hoặc DB dùng đồng thuận như{' '}
                <a href="#/lesson/raft">Raft</a>.
              </>
            )}
          </p>
          <p>Đây chính là đánh đổi nhất quán và độ sẵn sàng/độ trễ trong <a href="#/lesson/cap-consistency">CAP &amp; PACELC</a>.</p>
        </>
      ),
      code: sync ? cf("'FIRST 1", 'remote_apply') : cf("synchronous_standby_names = ''"),
      log: log.app(sync ? 'sync: RPO 0, +RTT mỗi commit' : 'async: nhanh, RPO > 0 khi failover'),
    });
  }

  quiet();
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Replication = primary stream WAL sang replica, replica replay lại. Replica luôn chậm một khoảng (replication lag), nên đọc ngay sau khi
          ghi có thể thấy dữ liệu cũ: sửa bằng cách đọc primary sau khi ghi, hoặc chờ replica replay tới LSN của lần ghi. Async ghi nhanh nhưng
          failover có thể mất các commit chưa gửi; sync không mất nhưng mỗi lần ghi chậm hơn và phụ thuộc vào replica.
        </p>
        <p>
          Đổi <b>chế độ</b> (async/sync) và <b>kịch bản</b> (đọc sau khi ghi / primary chết) trong Inputs. Bài tiếp theo:{' '}
          <a href="#/lesson/sharding">Sharding</a>, khi một primary không còn đủ sức ghi.
        </p>
      </>
    ),
    log: log.ok('replica = scale đọc + HA, không phải scale ghi'),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const ROLE_LABEL: Record<Role, string> = { primary: 'PRIMARY', replica: 'REPLICA', down: 'ĐÃ CHẾT', rewind: 'pg_rewind' };
const ROLE_TONE: Record<Role, Tone> = { primary: 'app', replica: 'net', down: 'danger', rewind: 'kernel' };

function NodeView({ x, y, w, h, id, name, sub, node, active }: { x: number; y: number; w: number; h: number; id: NodeId; name: string; sub: string; node: DbNode; active: boolean }) {
  const recv = node.log[node.log.length - 1].lsn;
  const data = dataOf(node);
  const tone: Tone = node.role === 'down' ? 'danger' : node.role === 'primary' ? 'app' : node.role === 'rewind' ? 'kernel' : 'net';
  const tail = node.log.slice(-3);
  const pillText = `${ROLE_LABEL[node.role]} · TL${node.tl}`;
  return (
    <>
      <Box x={x} y={y} w={w} h={h} title={name} sub={sub} tone={tone} active={active} dim={node.role === 'down'} />
      <Pill x={x + w - 12 - (pillText.length * 6.7 + 14)} y={y + 9} text={pillText} tone={ROLE_TONE[node.role]} solid />
      <Html x={x + 10} y={y + 46} w={w - 20} h={h - 52}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: '18px' }}>
          {id === 'p' || node.role === 'primary' ? (
            <div>
              WAL đã ghi: <b>{lsnText(recv)}</b>
            </div>
          ) : (
            <div>
              nhận <b>{lsnText(recv)}</b> · replay{' '}
              <b style={{ color: node.replay < recv ? 'var(--c-danger)' : undefined }}>{lsnText(node.replay)}</b>
            </div>
          )}
          <div
            style={{
              margin: '4px 0',
              padding: '2px 6px',
              borderRadius: 5,
              border: '1px solid var(--line-2)',
              background: 'var(--bg)',
              fontWeight: 700,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {data[0] ?? '(trống)'}
          </div>
          <div style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 13 }}>WAL gần nhất</div>
          {tail.map((wl) => (
            <div key={wl.lsn} style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', opacity: wl.lsn <= node.replay ? 1 : 0.55 }}>
              {lsnText(wl.lsn)} {wl.kind === 'name' ? `name='${wl.value}'` : `INSERT ${wl.value}`}
              {wl.lsn > node.replay ? ' (chưa replay)' : ''}
            </div>
          ))}
        </div>
      </Html>
    </>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const mode = getMode(inputs.mode);
  const sc = getScenario(inputs.scenario);
  const n = s.n;
  const pkPos = { a: [690, 304] as [number, number], b: [480, 304] as [number, number] };
  const statSrc: NodeId = n.p.role === 'primary' ? 'p' : 'a';
  const statRows = (['a', 'b'] as NodeId[]).filter((id) => n[id].role === 'replica' && n[id].upstream === statSrc);

  return (
    <Stage label="Mô phỏng replication">
      <Label x={20} y={30} size={18} weight={700}>
        Replication · {mode === 'sync' ? 'SYNC (replica_a)' : 'ASYNC'} · {sc === 'ryw' ? 'đọc ngay sau khi ghi' : 'primary chết'}
      </Label>

      {/* App */}
      <Box x={20} y={48} w={250} h={230} title="App server" sub={`db-primary → ${s.writeTo === 'p' ? 'primary' : 'replica_a'}`} tone="app" active={s.wire.w || s.wire.rp || s.wire.rb} />
      <Html x={30} y={96} w={230} h={176}>
        <div style={{ fontFamily: 'var(--mono)', fontSize: 11, lineHeight: '17px' }}>
          {s.ops.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontFamily: 'var(--hand)', fontSize: 14 }}>(chưa có request)</div>
          ) : (
            s.ops.slice(-4).map((o, i, arr) => (
              <div
                key={i}
                style={{
                  padding: '1px 5px',
                  marginBottom: 3,
                  borderRadius: 5,
                  background: i === arr.length - 1 ? 'color-mix(in srgb, var(--c-app) 16%, transparent)' : 'transparent',
                }}
              >
                <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{o.text}</div>
                {o.res && <div style={{ color: o.tone ? `var(--c-${o.tone})` : 'var(--muted)', paddingLeft: 10 }}>→ {o.res}</div>}
              </div>
            ))
          )}
        </div>
      </Html>

      {/* Kết quả */}
      <Html x={20} y={300} w={250} h={230}>
        <div className={`minitable tone-${s.result?.tone ?? 'muted'}`} style={{ padding: '8px 10px', height: '100%' }}>
          <div style={{ fontSize: 14, color: 'var(--muted)' }}>{sc === 'ryw' ? 'Người dùng nhìn thấy' : 'Kết quả với khách hàng'}</div>
          {s.result ? (
            <>
              <div style={{ fontSize: 19, fontWeight: 700, lineHeight: 1.25, margin: '6px 0', color: `var(--c-${s.result.tone})` }}>{s.result.text}</div>
              <div style={{ fontSize: 13.5 }}>{s.result.sub}</div>
            </>
          ) : (
            <div style={{ fontSize: 14, color: 'var(--muted)', marginTop: 6 }}>(chưa có)</div>
          )}
          {s.token !== null && (
            <div style={{ marginTop: 8, fontFamily: 'var(--mono)', fontSize: 11.5 }}>session.minLsn = {lsnText(s.token)}</div>
          )}
          {s.ha && (
            <div style={{ marginTop: 8, fontSize: 13.5 }}>
              <b>HA:</b> {s.ha}
            </div>
          )}
        </div>
      </Html>

      {/* Dây app */}
      <Wire from={[270, 120]} to={[330, 120]} tone="app" arrow="end" active={s.wire.w} label={s.wire.w ? 'ghi' : undefined} />
      <Wire from={[270, 170]} to={[330, 170]} tone="ok" arrow="end" active={s.wire.rp} label={s.wire.rp ? 'đọc' : undefined} />
      <Wire from={[270, 262]} to={[330, 400]} tone="ok" arrow="end" active={s.wire.rb} label={s.wire.rb ? 'đọc' : undefined} />

      {/* WAL */}
      <Wire from={[480, 278]} to={[480, 330]} tone="kernel" arrow="end" active={s.pk.some((p) => p.to === 'b')} dashed={n.b.upstream !== 'p'} />
      <Wire from={[600, 278]} to={[760, 330]} tone="kernel" arrow="end" active={s.pk.some((p) => p.to === 'a')} dashed={n.a.upstream !== 'p'} />
      {n.b.upstream === 'a' && <Wire from={[690, 470]} to={[630, 470]} tone="kernel" arrow="end" active label="WAL" />}
      {s.pk.map((p) => (
        <Packet key={p.key} x={pkPos[p.to][0]} y={pkPos[p.to][1]} layers={[{ text: `WAL ${lsnText(p.lsn)}`, tone: 'kernel' }]} />
      ))}

      <NodeView x={330} y={48} w={300} h={230} id="p" name="db1" sub={n.p.role === "primary" ? "nhận mọi lệnh ghi · walsender" : "primary cũ"} node={n.p} active={s.focus.includes('p')} />
      <NodeView x={330} y={330} w={300} h={200} id="b" name="replica_b" sub="khác region · async · bận" node={n.b} active={s.focus.includes('b')} />
      <NodeView x={690} y={330} w={250} h={200} id="a" name="replica_a" sub={mode === 'sync' ? 'cùng AZ · SYNC' : 'cùng AZ · async'} node={n.a} active={s.focus.includes('a')} />

      {/* pg_stat_replication */}
      <Html x={690} y={48} w={250} h={230}>
        <div className="minitable tone-kernel" style={{ padding: '5px 8px', height: '100%' }}>
          <div style={{ fontSize: 13.5 }}>pg_stat_replication (trên {statSrc === 'p' ? 'db1' : 'replica_a'})</div>
          <div style={{ display: 'grid', gridTemplateColumns: '70px 46px 1fr', fontSize: 12.5, color: 'var(--muted)', borderBottom: '1px solid var(--line-2)' }}>
            <span>name</span>
            <span>sync</span>
            <span>replay · lag</span>
          </div>
          {n[statSrc].role === 'down' || statRows.length === 0 ? (
            <div style={{ fontSize: 13, color: 'var(--c-danger)', marginTop: 4 }}>(primary không phản hồi)</div>
          ) : (
            statRows.map((id) => (
              <div key={id} style={{ display: 'grid', gridTemplateColumns: '70px 46px 1fr', fontFamily: 'var(--mono)', fontSize: 11, lineHeight: '20px' }}>
                <span>replica_{id}</span>
                <span>{mode === 'sync' && id === 'a' && statSrc === 'p' ? 'sync' : 'async'}</span>
                <span style={{ color: n[id].lag !== '0 ms' && n[id].lag !== '0.4 ms' && n[id].lag !== '0.6 ms' ? 'var(--c-danger)' : undefined }}>
                  {lsnText(n[id].replay)} · {n[id].lag}
                </span>
              </div>
            ))
          )}
          <div style={{ marginTop: 8, fontFamily: 'var(--mono)', fontSize: 10.5, lineHeight: '15px', color: 'var(--muted)' }}>
            {mode === 'sync' ? (
              <>
                synchronous_standby_names =<br />
                &nbsp;&nbsp;'FIRST 1 (replica_a)'
                <br />
                synchronous_commit = remote_apply
              </>
            ) : (
              <>
                synchronous_standby_names = ''
                <br />
                → COMMIT không chờ replica
              </>
            )}
          </div>
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần replication?</h2>
      <ul>
        <li>
          <b>Chia tải đọc</b>: phần lớn ứng dụng đọc nhiều hơn ghi 10–100 lần. Thêm replica để gánh SELECT, primary chỉ lo ghi.
        </li>
        <li>
          <b>Sẵn sàng cao (HA)</b>: primary chết thì promote một replica, hệ thống chạy tiếp sau vài chục giây thay vì chờ sửa máy.
        </li>
        <li>
          <b>Tách việc nặng</b>: báo cáo, backup, ETL chạy trên replica không làm chậm primary.
        </li>
        <li>
          <b>Gần người dùng</b>: replica ở region khác cho người dùng ở đó đọc nhanh hơn.
        </li>
      </ul>
      <p>
        Replication <b>không</b> tăng sức ghi: mọi lệnh ghi vẫn đi qua một primary, và mọi replica phải replay toàn bộ lượng ghi đó. Muốn chia
        tải ghi thì cần <a href="#/lesson/sharding">sharding</a>.
      </p>

      <h2>Cách hoạt động (Postgres streaming replication)</h2>
      <ol>
        <li>Primary ghi mọi thay đổi vào WAL trước khi sửa dữ liệu (bài <a href="#/lesson/wal-recovery">WAL &amp; recovery</a>).</li>
        <li>Tiến trình <code>walsender</code> trên primary đọc WAL và gửi qua TCP tới <code>walreceiver</code> trên từng replica.</li>
        <li>Replica ghi WAL nhận được xuống đĩa của nó, tiến trình startup replay lại đúng các thay đổi đó (giống crash recovery chạy mãi).</li>
        <li>Replica báo ngược lại vị trí đã nhận / flush / replay; primary hiện các con số này trong <code>pg_stat_replication</code>.</li>
      </ol>
      <p>
        Đây là replication <b>vật lý</b> (sao chép byte-cho-byte, cả cluster). Replication <b>logic</b> (<code>CREATE PUBLICATION</code>) gửi
        thay đổi theo từng bảng/hàng, dùng cho nâng cấp phiên bản, đồng bộ một phần dữ liệu hoặc CDC.
      </p>

      <h2>Async và sync</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Async</th>
            <th>Sync</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>COMMIT trả về khi</td>
            <td>WAL đã nằm trên đĩa primary</td>
            <td>Replica sync đã nhận/ghi/replay (tuỳ <code>synchronous_commit</code>)</td>
          </tr>
          <tr>
            <td>Độ trễ ghi</td>
            <td>Thấp nhất</td>
            <td>+1 RTT tới replica sync (cùng AZ ~0.5 ms, khác region 30–80 ms)</td>
          </tr>
          <tr>
            <td>Failover có mất dữ liệu?</td>
            <td>Có thể mất phần chưa gửi (RPO &gt; 0)</td>
            <td>Không mất commit đã xác nhận (RPO = 0)</td>
          </tr>
          <tr>
            <td>Replica sync chết</td>
            <td>Không ảnh hưởng</td>
            <td>COMMIT treo, trừ khi dùng quorum <code>ANY k (...)</code> và còn đủ replica</td>
          </tr>
          <tr>
            <td>Đọc replica thấy dữ liệu mới?</td>
            <td>Không đảm bảo</td>
            <td>Chỉ với <code>remote_apply</code> và chỉ trên replica sync</td>
          </tr>
        </tbody>
      </table>
      <p>
        Các mức <code>synchronous_commit</code>: <code>off</code> (không chờ cả đĩa primary), <code>local</code>, <code>remote_write</code>{' '}
        (replica đã nhận vào OS), <code>on</code> (replica đã flush, mặc định khi có standby sync), <code>remote_apply</code> (replica đã replay,
        đọc được). Có thể đặt theo từng transaction: giao dịch tiền dùng sync, log hoạt động dùng async.
      </p>

      <h2>Replication lag và read-your-writes</h2>
      <p>
        <b>Trả lời câu hỏi luyện tập</b>: đọc từ replica ngay sau khi ghi vào primary có thể thấy dữ liệu <b>cũ</b>, vì replica chưa replay
        tới thay đổi đó. Còn có thể thấy dữ liệu "đi lùi" (monotonic reads bị phá): lần 1 đọc replica nhanh thấy mới, lần 2 rơi vào replica chậm
        thấy cũ. Các cách xử lý:
      </p>
      <ul>
        <li>
          <b>Đọc primary sau khi ghi</b> trong một khoảng thời gian, hoặc với dữ liệu "của chính tôi" (hồ sơ, giỏ hàng). Đơn giản nhất.
        </li>
        <li>
          <b>Token LSN / GTID</b>: lưu vị trí sau khi ghi, chỉ đọc replica đã replay tới đó (chờ ngắn hoặc chuyển sang primary).
        </li>
        <li>
          <b>Sticky replica</b> theo user: cùng một user luôn đọc cùng một replica, chống "đi lùi".
        </li>
        <li>
          <b>Cập nhật giao diện lạc quan</b>: frontend hiện ngay giá trị vừa gửi, không phụ thuộc lần đọc lại.
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Đọc replica trong cùng luồng xử lý ghi</b>: INSERT vào primary rồi SELECT lại từ replica để trả về. Dùng <code>RETURNING</code> hoặc
          đọc từ primary.
        </li>
        <li>
          <b>Nghĩ sync = mọi replica luôn mới</b>: sync chỉ áp dụng cho standby sync, và mặc định (<code>on</code>) chỉ chờ flush, chưa replay.
        </li>
        <li>
          <b>Không giám sát lag</b>: replica tụt 10 phút vì query dài mà không ai biết. Theo dõi cả chênh lệch LSN, kết nối và độ trễ replay.
          <code>replay_lag</code> có thể là NULL khi hệ thống rảnh, không phải lúc nào cũng là thời gian còn lại để bắt kịp.
        </li>
        <li>
          <b>Failover không fencing</b>: primary cũ sống lại và vẫn nhận ghi → split-brain. Dùng Patroni/RDS, đừng tự viết script promote.
        </li>
        <li>
          <b>Replication không phải backup</b>: <code>DROP TABLE</code> trên primary được replay ngay lên mọi replica. Vẫn cần backup + PITR.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`-- Trên primary: mỗi replica đang ở đâu
SELECT application_name, state, sync_state, sent_lsn, replay_lsn,
       write_lag, flush_lag, replay_lag,
       pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) AS bytes_behind
FROM pg_stat_replication;

-- Trên replica
SELECT pg_is_in_recovery();                       -- true = đang là replica
SELECT pg_last_wal_receive_lsn(), pg_last_wal_replay_lsn(),
       now() - pg_last_xact_replay_timestamp() AS last_replayed_xact_age;
-- Tuổi giao dịch replay cuối vẫn tăng khi primary rảnh dù replica đã bắt kịp.
-- receive_lsn - replay_lsn chỉ là phần đã nhận mà chưa apply, không gồm WAL chưa nhận.

-- Patroni
patronictl -c /etc/patroni.yml list               -- leader, replica, lag, timeline
patronictl -c /etc/patroni.yml switchover         -- đổi primary có kế hoạch`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/heartbeat">Heartbeat</a> (phát hiện node chết), <a href="#/lesson/raft">Raft</a> (bầu leader đúng cách),{' '}
        <a href="#/lesson/cap-consistency">CAP</a>, <a href="#/lesson/connection-pool">Connection pool</a> (tách pool ghi và pool đọc).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'replication',
  section: 'db',
  order: 513,
  level: 'Middle',
  title: 'Replication: primary, replica & replication lag',
  short: 'Replication',
  summary: 'Ghi vào primary, đọc từ replica. Xem WAL được gửi đi, độ trễ sao chép, đọc lại thấy dữ liệu cũ, và failover.',
  code: [
    { name: 'app', lang: 'go', source: '', variants: APP, caption: 'Tách ghi/đọc và hai cách sửa read-your-writes' },
    { name: 'postgresql.conf', lang: 'text', source: CONF, caption: 'Cấu hình async / sync' },
    { name: 'failover.txt', lang: 'text', source: FAILOVER, caption: 'Failover tự động (Patroni)' },
  ],
  inputs: [
    {
      key: 'mode',
      label: 'Chế độ sao chép',
      type: 'select',
      options: [
        { value: 'async', label: 'Async: COMMIT không chờ replica' },
        { value: 'sync', label: 'Sync: COMMIT chờ replica_a' },
      ],
    },
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'ryw', label: 'Đọc ngay sau khi ghi (lag)' },
        { value: 'failover', label: 'Primary chết, failover' },
      ],
    },
  ],
  defaults: { mode: 'async', scenario: 'ryw' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'App / primary' },
    { tone: 'net', label: 'Replica' },
    { tone: 'kernel', label: 'WAL đang gửi / pg_stat_replication' },
    { tone: 'ok', label: 'Đọc / kết quả đúng' },
    { tone: 'danger', label: 'Dữ liệu cũ / node chết / mất dữ liệu' },
    { tone: 'dns', label: 'Token LSN' },
  ],
};

export default lesson;
