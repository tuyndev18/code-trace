import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, Wire, textWidth } from '../viz/primitives';

/* ================================================================
   Code hiển thị
   ================================================================ */

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'cart.go',
    source: `// cart.go: consistency level đặt cho TỪNG câu lệnh (gocql)
cluster := gocql.NewCluster("10.0.1.5", "10.0.2.5", "10.0.3.5") «connect»
cluster.Keyspace = "shop"
cluster.Consistency = gocql.LocalQuorum // mặc định nếu câu không tự đặt «connect»
cluster.PoolConfig.HostSelectionPolicy = gocql.TokenAwareHostPolicy(gocql.RoundRobinHostPolicy()) «connect»
session, _ := cluster.CreateSession()

func addItem(ctx context.Context, cart gocql.UUID, sku string, qty int) error {
	err := session.Query(\`UPDATE carts SET items[?] = ? WHERE cart_id = ?\`, sku, qty, cart). «write»
		Consistency(gocql.Quorum).WithContext(ctx).Exec() // gửi cả 3 replica, chờ W = 2 ack «write»
	var wto *gocql.RequestErrWriteTimeout
	if errors.As(err, &wto) { // KHÔNG biết đã ghi chưa: có thể nằm trên vài replica «timeout»
		return fmt.Errorf("write timeout %d/%d ack, chỉ retry vì câu idempotent: %w", wto.Received, wto.BlockFor, err) «timeout»
	}
	return err // *gocql.RequestErrUnavailable: từ chối trước khi gửi, chưa replica nào ghi «unavail»
}

func getCart(ctx context.Context, cart gocql.UUID) (map[string]int, error) {
	items := map[string]int{}
	err := session.Query(\`SELECT items FROM carts WHERE cart_id = ?\`, cart). «read»
		Consistency(gocql.Quorum).WithContext(ctx).Scan(&items) // R = 2: R + W > N «read»
	return items, err
}

func reserveLast(ctx context.Context, sku string) (bool, error) { // CAS cần Paxos (LWT), QUORUM không đủ «lwt»
	var cur int
	return session.Query(\`UPDATE stock SET qty = 0 WHERE sku = ? IF qty = 1\`, sku). «lwt»
		SerialConsistency(gocql.LocalSerial).WithContext(ctx).ScanCAS(&cur) «lwt»
}
`,
  },
  node: {
    file: 'cart.ts',
    source: `// cart.ts: consistency level đặt cho TỪNG câu lệnh (cassandra-driver)
import { Client, errors, types } from "cassandra-driver";
const { consistencies } = types;
const client = new Client({ contactPoints: ["10.0.1.5", "10.0.2.5"], localDataCenter: "dc1", keyspace: "shop", «connect»
  queryOptions: { consistency: consistencies.localQuorum } }); // token-aware là mặc định «connect»

export async function addItem(cart: string, sku: string, qty: number) {
  try {
    await client.execute("UPDATE carts SET items[?] = ? WHERE cart_id = ?", [sku, qty, cart], «write»
      { prepare: true, consistency: consistencies.quorum }); // gửi cả 3 replica, chờ W = 2 ack «write»
  } catch (e) {
    if (e instanceof errors.ResponseError && e.code === types.responseErrorCodes.writeTimeout) «timeout»
      throw new Error("write timeout: KHÔNG biết đã ghi chưa, chỉ retry vì câu idempotent", { cause: e }); «timeout»
    throw e; // unavailableException: từ chối trước khi gửi, chưa replica nào ghi «unavail»
  }
}

export async function getCart(cart: string) {
  const rs = await client.execute("SELECT items FROM carts WHERE cart_id = ?", [cart], «read»
    { prepare: true, consistency: consistencies.quorum }); // R = 2: R + W > N «read»
  return rs.first()?.get("items") ?? {};
}

export async function reserveLast(sku: string) { // CAS cần Paxos (LWT), QUORUM không đủ «lwt»
  const rs = await client.execute("UPDATE stock SET qty = 0 WHERE sku = ? IF qty = 1", [sku], «lwt»
    { prepare: true, serialConsistency: consistencies.localSerial }); «lwt»
  return rs.wasApplied();
}
`,
  },
  java: {
    file: 'CartRepository.java',
    source: `// CartRepository.java: DataStax Java driver 4.x, consistency level cho TỪNG câu lệnh
@Repository
class CartRepository {
  private final CqlSession session; // application.conf: basic.request.consistency = LOCAL_QUORUM «connect»
  private final PreparedStatement upd, sel, cas;

  CartRepository(CqlSession s) { «connect»
    session = s;
    upd = s.prepare("UPDATE carts SET items[?] = ? WHERE cart_id = ?");
    sel = s.prepare("SELECT items FROM carts WHERE cart_id = ?");
    cas = s.prepare("UPDATE stock SET qty = 0 WHERE sku = ? IF qty = 1"); «lwt»
  }

  void addItem(UUID cart, String sku, int qty) {
    try {
      session.execute(upd.bind(sku, qty, cart).setConsistencyLevel(DefaultConsistencyLevel.QUORUM)); // chờ W = 2 «write»
    } catch (WriteTimeoutException e) { // e.getReceived() / e.getBlockFor(): KHÔNG biết đã ghi chưa «timeout»
      throw new RetryableIdempotentWrite(e); «timeout»
    } // UnavailableException: từ chối trước khi gửi, chưa replica nào ghi «unavail»
  }

  Map<String, Integer> getCart(UUID cart) {
    Row row = session.execute(sel.bind(cart).setConsistencyLevel(DefaultConsistencyLevel.QUORUM)).one(); // R = 2 «read»
    return row == null ? Map.of() : row.getMap("items", String.class, Integer.class); «read»
  }

  boolean reserveLast(String sku) { // CAS cần Paxos (LWT), QUORUM không đủ «lwt»
    return session.execute(cas.bind(sku).setSerialConsistencyLevel(DefaultConsistencyLevel.LOCAL_SERIAL)).wasApplied(); «lwt»
  }
}
`,
  },
  csharp: {
    file: 'CartRepository.cs',
    source: `// CartRepository.cs: CassandraCSharpDriver, consistency level cho TỪNG câu lệnh
var cluster = Cluster.Builder().AddContactPoints("10.0.1.5", "10.0.2.5") «connect»
    .WithLoadBalancingPolicy(new TokenAwarePolicy(new DCAwareRoundRobinPolicy("dc1"))) «connect»
    .WithQueryOptions(new QueryOptions().SetConsistencyLevel(ConsistencyLevel.LocalQuorum)).Build(); «connect»
var session = await cluster.ConnectAsync("shop");
var upd = await session.PrepareAsync("UPDATE carts SET items[?] = ? WHERE cart_id = ?");
var sel = await session.PrepareAsync("SELECT items FROM carts WHERE cart_id = ?");
var cas = await session.PrepareAsync("UPDATE stock SET qty = 0 WHERE sku = ? IF qty = 1"); «lwt»

async Task AddItem(Guid cart, string sku, int qty)
{
    try { await session.ExecuteAsync(upd.Bind(sku, qty, cart).SetConsistencyLevel(ConsistencyLevel.Quorum)); } // chờ W = 2 «write»
    catch (WriteTimeoutException e) { throw new RetryableWrite("KHÔNG biết đã ghi chưa", e); } // chỉ retry vì idempotent «timeout»
    // UnavailableException: từ chối trước khi gửi, chưa replica nào ghi «unavail»
}

async Task<IDictionary<string, int>> GetCart(Guid cart)
{
    var rs = await session.ExecuteAsync(sel.Bind(cart).SetConsistencyLevel(ConsistencyLevel.Quorum)); // R = 2 «read»
    return rs.FirstOrDefault()?.GetValue<IDictionary<string, int>>("items") ?? new Dictionary<string, int>(); «read»
}

async Task<bool> ReserveLast(string sku) // CAS cần Paxos (LWT), QUORUM không đủ «lwt»
{
    var rs = await session.ExecuteAsync(cas.Bind(sku).SetSerialConsistencyLevel(ConsistencyLevel.LocalSerial)); «lwt»
    return rs.First().GetValue<bool>("[applied]");
}
`,
  },
  rust: {
    file: 'cart.rs',
    source: `// cart.rs: scylla-rust-driver, consistency level cho TỪNG câu lệnh
let session: Session = SessionBuilder::new().known_nodes(["10.0.1.5:9042", "10.0.2.5:9042"]) «connect»
    .use_keyspace("shop", false).build().await?; // token-aware (và shard-aware) mặc định «connect»
let mut upd = session.prepare("UPDATE carts SET items[?] = ? WHERE cart_id = ?").await?;
upd.set_consistency(Consistency::Quorum); // gửi cả 3 replica, chờ W = 2 ack «write»
let mut sel = session.prepare("SELECT items FROM carts WHERE cart_id = ?").await?;
sel.set_consistency(Consistency::Quorum); // R = 2: R + W > N «read»
let mut cas = session.prepare("UPDATE stock SET qty = 0 WHERE sku = ? IF qty = 1").await?; «lwt»
cas.set_serial_consistency(Some(SerialConsistency::LocalSerial)); // CAS cần Paxos (LWT) «lwt»

match session.execute_unpaged(&upd, (sku, qty, cart_id)).await { «write»
    Ok(_) => {}
    Err(e) if matches!(db_error(&e), Some(DbError::WriteTimeout { .. })) => { // KHÔNG biết đã ghi chưa «timeout»
        return Err(anyhow!("write timeout, chỉ retry vì câu idempotent: {e}")); «timeout»
    }
    Err(e) => return Err(e.into()), // DbError::Unavailable: từ chối trước khi gửi, chưa ghi gì «unavail»
}
let items = session.execute_unpaged(&sel, (cart_id,)).await? «read»
    .into_rows_result()?.maybe_first_row::<(HashMap<String, i32>,)>()?; «read»
`,
  },
};

const CQL = `-- schema.cql: keyspace RF = 3; consistency do client chọn cho từng câu
CREATE KEYSPACE shop WITH replication =
  {'class': 'NetworkTopologyStrategy', 'dc1': 3};

CREATE TABLE shop.carts (
  cart_id uuid PRIMARY KEY,
  items   map<text, int>             -- mỗi phần tử map là một cell, LWW riêng
) WITH read_repair = 'BLOCKING'       -- mặc định 4.x: sửa replica cũ xong mới trả kết quả
  AND speculative_retry = '99p'       -- replica chậm hơn p99 thì hỏi thêm replica khác
  AND gc_grace_seconds = 864000;      -- 10 ngày: phải repair xong trong khoảng này

-- cqlsh: thử từng mức
CONSISTENCY QUORUM;                  -- floor(3/2) + 1 = 2
TRACING ON;                          -- xem gửi tới replica nào, có digest mismatch không
SELECT items FROM shop.carts WHERE cart_id = 5b6f2c1e-0000-4000-8000-000000000042;

-- shell
-- nodetool getendpoints shop carts 5b6f2c1e-...   → 10.0.1.7 10.0.2.4 10.0.3.9
-- nodetool tpstats | grep -i dropped            → MUTATION bị rớt khi quá tải
-- nodetool listpendinghints                     → hint đang chờ trả
-- nodetool repair -pr shop carts                → Merkle tree theo dải token
`;

/* ================================================================
   Mô hình
   ================================================================ */

type NodeId = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
type Rep = 'B' | 'C' | 'D';
type Fault = 'none' | 'lag' | 'down';
type Repair = 'readrepair' | 'merkle';
const NODES: NodeId[] = ['A', 'B', 'C', 'D', 'E', 'F'];
const REPS: Rep[] = ['B', 'C', 'D'];
const READ_PREF: Rep[] = ['D', 'B', 'C']; // D cùng AZ với coordinator → snitch chọn trước
const WLAT: Record<Rep, number> = { D: 1.2, B: 2.1, C: 3.4 };
const RLAT: Record<Rep, number> = { D: 0.9, B: 1.8, C: 2.9 };
const CL: Record<number, string> = { 1: 'ONE', 2: 'QUORUM', 3: 'ALL' };

interface Val {
  v: string;
  ts: string;
}
interface Msg {
  key: string;
  from: NodeId;
  to: NodeId;
  label: string;
  tone: Tone;
  dashed?: boolean;
}
interface Bar {
  label: string;
  ms: number;
  txt: string;
  tone: Tone;
}
interface S {
  view: 'ring' | 'merkle' | 'rr' | 'lww';
  vals: Record<Rep, Val | null>;
  down: boolean;
  lagD: boolean;
  hint: Val | null;
  msgs: Msg[];
  active: NodeId[];
  wres: { text: string; tone: Tone } | null;
  rres: { text: string; tone: Tone } | null;
  lat: { title: string; bars: Bar[]; mark: number } | null;
  phase: number;
}

const V1: Val = { v: 'v1', ts: '10:00:00.000' };
const V2: Val = { v: 'v2', ts: '10:05:00.120' };

function parse(inputs: Record<string, unknown>) {
  const cfg = String(inputs.cfg ?? '22');
  const W = cfg === '11' || cfg === '13' ? 1 : cfg === '31' ? 3 : 2;
  const R = cfg === '13' ? 3 : cfg === '22' ? 2 : 1;
  const f = String(inputs.fault ?? 'lag');
  const fault: Fault = f === 'none' || f === 'down' ? f : 'lag';
  const repair: Repair = String(inputs.repair ?? 'merkle') === 'readrepair' ? 'readrepair' : 'merkle';
  return { W, R, fault, repair };
}

function build(inputs: Record<string, unknown>) {
  const { W, R, fault, repair } = parse(inputs);
  const overlap = R + W > 3;
  const r = recorder<S>({
    view: 'ring',
    vals: { B: V1, C: V1, D: V1 },
    down: false,
    lagD: false,
    hint: null,
    msgs: [],
    active: [],
    wres: null,
    rres: null,
    lat: null,
    phase: 0,
  });
  const s = r.state;

  /* ---------- 1. Bố cục ---------- */
  r.step({
    title: `Vòng hash 6 node, RF = 3: cart:42 nằm trên B, C, D · W = ${W}, R = ${R}`,
    note: (
      <>
        <p>
          Kho key–value kiểu Dynamo/Cassandra: token của <code>cart:42</code> rơi giữa A và B, nên 3 node tiếp theo theo chiều kim đồng hồ (B,
          C, D) giữ 3 bản sao (N = 3, xem <a href="#/lesson/consistent-hashing">consistent hashing</a>). Client nối vào E; E không giữ key này,
          nó chỉ làm <b>coordinator</b>: chuyển yêu cầu tới replica, gom phản hồi.
        </p>
        <p>
          W và R không cấu hình ở server mà do client chọn cho <b>từng câu</b> qua consistency level: W = 1 là <code>ONE</code>, 2 là{' '}
          <code>QUORUM</code> (⌊3/2⌋ + 1), 3 là <code>ALL</code>. Cấu hình đang chọn: W = {W} ({CL[W]}), R = {R} ({CL[R]}), R + W = {R + W}{' '}
          {overlap ? '> 3' : '≤ 3'}.
        </p>
        <p className="muted">
          Bài <a href="#/lesson/cap-consistency">CAP</a> đã giới thiệu R + W &gt; N. Bài này đi vào cơ chế thật: ai được hỏi, chờ ai, lỗi trả về
          nghĩa là gì, và các replica lệch nhau được sửa thế nào.
        </p>
      </>
    ),
    code: 'client:@connect',
    log: log.os(`token(cart:42) ∈ (A, B] → replicas [B, C, D] · coordinator E · CL write=${CL[W]} read=${CL[R]}`),
  });

  r.step(
    {
      title: 'Ban đầu: cả 3 replica giữ v1',
      note: (
        <>
          <p>
            Giỏ hàng đang là <b>v1</b> = {'{áo: 1}'}, ghi lúc 10:00:00.000. Mỗi cell trong Cassandra mang một <b>timestamp</b> (mặc định do
            driver sinh phía client, đơn vị micro giây). Khi hai bản khác nhau gặp nhau, bản có timestamp lớn hơn thắng: last-write-wins.
          </p>
        </>
      ),
      code: 'cql:5-8',
      log: log.os('B,C,D: cart:42 = v1 @10:00:00.000'),
    },
    () => {
      s.active = ['B', 'C', 'D'];
    },
  );

  /* ---------- 2. Sự cố ---------- */
  if (fault === 'down') {
    r.step(
      {
        title: 'D sập: gossip đánh dấu D là DOWN',
        note: (
          <>
            <p>
              Máy D mất điện. Sau vài giây không nhận heartbeat, failure detector của <a href="#/lesson/gossip">gossip</a> trên E đánh dấu D là{' '}
              <b>DOWN</b>. Coordinator biết trước D chết nên sẽ không gửi gì cho D, và có thể từ chối ngay câu nào cần quá nhiều replica.
            </p>
          </>
        ),
        code: 'cql:18',
        log: log.warn('gossip: InetAddress /10.0.3.9 (D) is now DOWN'),
      },
      () => {
        s.down = true;
        s.active = ['D'];
      },
    );
  } else if (fault === 'lag') {
    r.step(
      {
        title: 'D quá tải: đang rớt mutation nhưng vẫn "sống"',
        note: (
          <>
            <p>
              D vừa bị compaction dồn ứ và một đợt GC dài: hàng đợi ghi đầy, mutation nằm quá <code>write_request_timeout</code> (2 s) thì bị D{' '}
              <b>bỏ</b> mà không ghi. Gossip vẫn thấy D UP vì heartbeat vẫn chạy. Đây là kiểu hỏng khó chịu nhất: không ai từ chối gì cả.
            </p>
          </>
        ),
        code: 'cql:19',
        log: log.warn('D: MUTATION messages were dropped in last 5000 ms: 1843 internal'),
      },
      () => {
        s.lagD = true;
        s.active = ['D'];
      },
    );
  }

  /* ---------- 3. Ghi ---------- */
  const alive: Rep[] = fault === 'down' ? ['B', 'C'] : ['B', 'C', 'D'];
  const unavailW = alive.length < W;
  const acks: Rep[] = (fault === 'none' ? ['D', 'B', 'C'] : ['B', 'C']) as Rep[];
  const writeTimeout = !unavailW && acks.length < W;
  const writeOk = !unavailW && !writeTimeout;
  const wLatency = writeOk ? WLAT[acks[W - 1]] : writeTimeout ? 2000 : 0;
  const written: Rep[] = unavailW ? [] : acks;

  if (unavailW) {
    r.step(
      {
        title: `Ghi v2 với ALL: coordinator từ chối ngay, UnavailableException`,
        note: (
          <>
            <p>
              Client ghi <b>v2</b> = {'{áo: 1, mũ: 2}'} với W = 3. E đếm số replica còn sống theo gossip: 2 &lt; 3, nên trả{' '}
              <code>Unavailable (required 3, alive 2)</code> <b>trước khi gửi</b>. Không replica nào ghi gì: lỗi này an toàn, client biết chắc
              v2 chưa tồn tại và có thể thử lại hay báo lỗi.
            </p>
            <p>W = ALL nghĩa là một node chết là mọi lệnh ghi vào dải key của nó đều chết. Vì vậy hầu như không ai ghi ALL trên production.</p>
          </>
        ),
        code: 'client:@write,@unavail',
        log: log.warn('UnavailableException: Cannot achieve consistency level ALL (required 3, alive 2)'),
      },
      () => {
        s.active = ['E'];
        s.wres = { text: 'Unavailable, chưa ghi gì', tone: 'danger' };
        s.lat = { title: 'Ghi ALL: không gửi, từ chối ngay', bars: [{ label: 'alive', ms: 0, txt: '2 / 3 replica sống', tone: 'danger' }], mark: -1 };
      },
    );
  } else {
    r.step(
      {
        title: `Ghi v2: E gửi mutation tới ${alive.join(', ')}, không chỉ tới W = ${W} node`,
        note: (
          <>
            <p>
              Client ghi <b>v2</b> = {'{áo: 1, mũ: 2}'}, timestamp 10:05:00.120. Điều hay bị hiểu nhầm: coordinator <b>luôn gửi tới mọi replica
              còn sống</b> ({alive.length} node). W chỉ quyết định nó <b>chờ</b> bao nhiêu ack trước khi trả lời client. Các replica còn lại
              vẫn ghi, chỉ là client không đợi.
            </p>
            {fault === 'down' && <p>D đang DOWN nên E không gửi cho D. Phần của D sẽ được giữ thành hint (bước sau).</p>}
          </>
        ),
        code: 'client:@write',
        log: log.net(`E → ${alive.join(',')}: MUTATION cart:42 v2 @10:05:00.120 (CL=${CL[W]}, blockFor=${W})`),
      },
      () => {
        s.active = ['E', ...alive];
        s.msgs = alive.map((n) => ({ key: `w${n}`, from: 'E' as NodeId, to: n, label: 'mutation v2', tone: 'app' as Tone }));
      },
    );

    const bars: Bar[] = REPS.map((n) => {
      if (fault === 'down' && n === 'D') return { label: n, ms: 0, txt: 'DOWN, không gửi', tone: 'danger' as Tone };
      if (fault === 'lag' && n === 'D') return { label: n, ms: 2000, txt: 'không ack (timeout 2 s)', tone: 'danger' as Tone };
      return { label: n, ms: WLAT[n], txt: `ack ${WLAT[n]} ms`, tone: 'ok' as Tone };
    });
    const sortedIdx = bars
      .map((b, i) => ({ b, i }))
      .filter((x) => x.b.tone === 'ok')
      .sort((a, b) => a.b.ms - b.b.ms);
    const markIdx = writeOk ? sortedIdx[W - 1].i : 2;
    r.step(
      {
        title: writeOk
          ? `${W} ack đầu tiên về sau ${wLatency} ms: trả OK cho client`
          : `Chờ ack thứ 3 từ D… 2 s sau: WriteTimeoutException (2/3 ack)`,
        note: writeOk ? (
          <>
            <p>
              Ack về theo thứ tự {acks.map((n) => `${n} (${WLAT[n]} ms)`).join(', ')}. Với W = {W}, E trả OK ngay khi có ack thứ {W}: độ trễ
              ghi = <b>{wLatency} ms</b>, tức là độ trễ của replica nhanh thứ {W}.
              {fault === 'lag' && ' D không bao giờ trả lời, nhưng W đã đủ nên client không hề biết.'}
            </p>
            {fault === 'lag' && (
              <p>
                Hệ quả: v2 nằm trên {written.join(', ')}; D vẫn giữ v1. Một lệnh ghi "thành công" vẫn để lại một replica lệch.
              </p>
            )}
          </>
        ) : (
          <>
            <p>
              B và C đã ghi v2 và ack, nhưng W = 3 nên E phải đợi D. Hết <code>write_request_timeout</code> 2 s, client nhận{' '}
              <code>WriteTimeout (received 2, blockFor 3)</code>.
            </p>
            <p>
              Điểm mấu chốt: timeout <b>không phải rollback</b>. v2 đã nằm trên B và C và sẽ được đọc thấy. Client chỉ biết "không rõ". Vì vậy
              chỉ tự động retry những câu <b>idempotent</b> (gán giá trị như <code>items['mũ'] = 2</code>), không retry câu kiểu cộng dồn
              counter.
            </p>
          </>
        ),
        code: writeOk ? 'client:@write' : 'client:@write,@timeout',
        log: writeOk
          ? log.ok(`ack ${acks.slice(0, W).join(',')} → OK to client in ${wLatency} ms`)
          : log.warn('WriteTimeoutException: received 2 of 3 required responses (WriteType SIMPLE)'),
      },
      () => {
        s.msgs = acks.map((n) => ({ key: `w${n}`, from: n, to: 'E' as NodeId, label: `ack ${WLAT[n]}ms`, tone: 'ok' as Tone }));
        if (fault === 'lag') s.msgs.push({ key: 'wD', from: 'E', to: 'D', label: 'không ack', tone: 'danger', dashed: true });
        for (const n of written) s.vals[n] = V2;
        s.active = ['E', ...written];
        s.wres = writeOk ? { text: `OK sau ${wLatency} ms`, tone: 'ok' } : { text: 'WriteTimeout sau 2 s (2/3)', tone: 'danger' };
        s.lat = { title: `Ghi ${CL[W]}: trả lời khi có ack thứ ${W}`, bars, mark: markIdx };
      },
    );

    if (fault !== 'none') {
      r.step(
        {
          title: 'E giữ hint cho D: "ghi lại cart:42 = v2 khi D khoẻ"',
          note: (
            <>
              <p>
                {fault === 'down'
                  ? 'D đang DOWN, nên E ghi phần của D vào thư mục hints trên đĩa của chính E.'
                  : 'D không ack trong 2 s, nên E coi như D lỡ lệnh ghi và lưu một hint cho D.'}{' '}
                Đây là <b>hinted handoff</b>: khi D sống lại (hoặc hết quá tải), E gửi lại mutation.
              </p>
              <p>
                Cassandra <b>không</b> tính hint vào W (trừ mức <code>ANY</code>): W = {W} vẫn phải đến từ replica thật. Dynamo gốc và Riak thì
                làm <b>sloppy quorum</b>: ghi tạm sang node kế tiếp trên vòng (như E) và <i>có</i> tính vào W. Khi đó tập ghi {'{B, E}'} và tập
                đọc {'{C, D}'} có thể không giao nhau dù R + W &gt; N: bảo đảm "đọc thấy bản mới" mất cho tới khi hint được trả.
              </p>
            </>
          ),
          code: 'cql:20',
          log: log.os('HintsService: wrote hint for /10.0.3.9 (D): cart:42 v2'),
        },
        () => {
          s.hint = V2;
          s.msgs = [];
          s.active = ['E'];
        },
      );
    }
  }

  /* ---------- 4. Đọc ---------- */
  const readAlive = READ_PREF.filter((n) => !(fault === 'down' && n === 'D'));
  const unavailR = readAlive.length < R;
  const contacted = unavailR ? [] : readAlive.slice(0, R);
  const vals = { B: written.includes('B') ? V2 : V1, C: written.includes('C') ? V2 : V1, D: written.includes('D') ? V2 : V1 } as Record<Rep, Val>;
  const seen = contacted.map((n) => vals[n]);
  const newest = seen.some((v) => v.v === 'v2') ? V2 : V1;
  const mismatch = new Set(seen.map((v) => v.v)).size > 1;
  const staleOnes = contacted.filter((n) => vals[n].v !== newest.v);
  const anyV2 = written.length > 0;
  const stale = !unavailR && newest.v === 'v1' && anyV2;
  const rLatency = contacted.length ? Math.max(...contacted.map((n) => RLAT[n])) + (mismatch ? 2.4 : 0) : 0;

  if (unavailR) {
    r.step(
      {
        title: 'Đọc với R = 3 khi D chết: UnavailableException',
        note: (
          <>
            <p>
              R = 3 cần cả 3 replica trả lời; chỉ còn 2 sống. E từ chối ngay. Cấu hình W = 1, R = 3 dồn hết "chi phí nhất quán" sang đọc: ghi
              nhanh và luôn được, nhưng <b>một node chết là mọi lệnh đọc dải key đó chết</b>.
            </p>
          </>
        ),
        code: 'client:@read',
        log: log.warn('UnavailableException: Cannot achieve consistency level ALL (required 3, alive 2)'),
      },
      () => {
        s.msgs = [];
        s.active = ['E'];
        s.rres = { text: 'Unavailable', tone: 'danger' };
        s.lat = { title: 'Đọc ALL: không đủ replica sống', bars: [{ label: 'alive', ms: 0, txt: '2 / 3 replica sống', tone: 'danger' }], mark: -1 };
      },
    );
  } else {
    r.step(
      {
        title: `Ngay sau đó đọc với R = ${R}: hỏi ${contacted.join(', ')}`,
        note: (
          <>
            <p>
              Khác với ghi, đọc <b>chỉ gửi tới R replica</b>. Snitch chọn replica gần và nhanh nhất{fault === 'down' ? ' còn sống' : ' (D cùng AZ với E)'}
              : {contacted[0]} nhận yêu cầu lấy <b>dữ liệu đầy đủ</b>
              {contacted.length > 1 ? `, ${contacted.slice(1).join(', ')} chỉ trả về digest (hash của dữ liệu) để tiết kiệm băng thông` : ''}.
            </p>
            {R === 1 && <p>R = 1: chỉ một replica được hỏi, không có gì để so sánh. Nó trả gì client nhận nấy.</p>}
          </>
        ),
        code: 'client:@read',
        log: log.net(`E → ${contacted[0]}: READ data${contacted.length > 1 ? ` · E → ${contacted.slice(1).join(',')}: READ digest` : ''}`),
      },
      () => {
        s.active = ['E', ...contacted];
        s.msgs = contacted.map((n, i) => ({ key: `r${n}`, from: 'E' as NodeId, to: n, label: i === 0 ? 'read data' : 'read digest', tone: 'net' as Tone }));
      },
    );

    r.step(
      {
        title: stale
          ? `Kết quả: v1 (cũ), dù v2 đang nằm trên ${written.join(', ')}`
          : mismatch
            ? 'Digest lệch: hỏi lại dữ liệu đầy đủ, chọn timestamp mới nhất = v2'
            : `Kết quả: ${newest.v}, các replica được hỏi khớp nhau`,
        note: stale ? (
          <>
            <p>
              D trả v1 và client nhận v1: <b>đọc cũ</b> (stale read). R + W = {R + W} ≤ 3 nên tập ghi {'{'}
              {written.join(', ')}
              {'}'} và tập đọc {'{'}D{'}'} không giao nhau. Không có lỗi, không log, không ai biết.
            </p>
            {writeTimeout && (
              <p>
                Lại thêm chuyện lạ: client nhận WriteTimeout nên tưởng v2 chưa ghi, nhưng đọc QUORUM lúc này sẽ ra v2. Một lệnh ghi "thất bại" có
                thể trở thành bản được đọc thấy.
              </p>
            )}
          </>
        ) : mismatch ? (
          <>
            <p>
              {contacted.map((n) => `${n} = ${vals[n].v}`).join(', ')}: digest không khớp. E gửi vòng hai lấy dữ liệu đầy đủ từ cả{' '}
              {contacted.length} node, so timestamp từng cell và chọn bản mới nhất: <b>v2</b> (10:05:00.120 &gt; 10:00:00.000).
            </p>
            <p>
              R + W = {R + W} &gt; 3: hai tập {R} và {W} trong 3 phần tử chắc chắn có chung ít nhất một node, nên bản mới nhất đã ghi xong luôn có
              mặt trong tập đọc. Cái giá: thêm một vòng hỏi, độ trễ đọc {rLatency.toFixed(1)} ms.
            </p>
          </>
        ) : (
          <>
            <p>
              {contacted.map((n) => `${n} = ${vals[n].v}`).join(', ')}. Client nhận <b>{newest.v}</b> sau {rLatency.toFixed(1)} ms (chờ replica
              chậm nhất trong {contacted.length} node được hỏi).
            </p>
            {!anyV2 && <p>Đây là kết quả đúng: lệnh ghi v2 đã bị từ chối nên v1 vẫn là bản mới nhất.</p>}
            {anyV2 && !overlap && fault !== 'none' && (
              <p>
                Lần này may: snitch tránh D. R + W = {R + W} ≤ 3 không có bảo đảm nào; chỉ cần snitch đổi ý (D hết GC, lại nhanh nhất) là đọc
                cũ.
              </p>
            )}
          </>
        ),
        code: 'client:@read',
        log: stale ? log.warn(`READ ${CL[R]} → D: v1 @10:00:00.000 (stale)`) : mismatch ? log.os(`Digest mismatch cart:42 → full data read from ${contacted.join(',')}`) : log.ok(`READ ${CL[R]} → ${newest.v} in ${rLatency.toFixed(1)} ms`),
      },
      () => {
        s.msgs = contacted.map((n) => ({ key: `r${n}`, from: n, to: 'E' as NodeId, label: vals[n].v, tone: (vals[n].v === newest.v ? 'ok' : 'danger') as Tone }));
        s.rres = stale ? { text: 'v1 (cũ!)', tone: 'danger' } : { text: `${newest.v} · ${rLatency.toFixed(1)} ms`, tone: 'ok' };
        s.lat = {
          title: `Đọc ${CL[R]}: chờ đủ ${R} replica được hỏi`,
          bars: contacted.map((n) => ({ label: n, ms: RLAT[n], txt: `${RLAT[n]} ms · ${vals[n].v}`, tone: (vals[n].v === newest.v ? 'ok' : 'danger') as Tone })),
          mark: contacted.length - 1,
        };
      },
    );

    if (mismatch && staleOnes.length) {
      r.step(
        {
          title: `Read repair: ghi v2 vào ${staleOnes.join(', ')} trước khi trả kết quả`,
          note: (
            <>
              <p>
                Phát hiện {staleOnes.join(', ')} cũ, E ghi đè v2 lên {staleOnes.join(', ')} và <b>chờ ack rồi mới trả</b> v2 cho client (
                <code>read_repair = 'BLOCKING'</code>, mặc định từ Cassandra 4.0). Chờ là để lần đọc QUORUM sau không thể thấy v1 nữa: đọc{' '}
                <b>đơn điệu</b> (monotonic).
              </p>
              <p>
                Giới hạn: chỉ sửa đúng key vừa đọc, và chỉ trên các replica được hỏi. Từ 4.0, read repair xác suất chạy nền (
                <code>read_repair_chance</code>) đã bị bỏ.
              </p>
            </>
          ),
          code: 'cql:8',
          log: log.ok(`ReadRepair: wrote cart:42 v2 to ${staleOnes.join(',')} (blocking)`),
        },
        () => {
          s.msgs = staleOnes.map((n) => ({ key: `rr${n}`, from: 'E' as NodeId, to: n, label: 'repair v2', tone: 'kernel' as Tone }));
          for (const n of staleOnes) s.vals[n] = V2;
          s.lagD = false;
          s.active = ['E', ...staleOnes];
        },
      );
    }
  }

  /* ---------- 5. Hinted handoff ---------- */
  if (fault !== 'none' && anyV2) {
    r.step(
      {
        title: fault === 'down' ? 'D sống lại sau 20 phút: E trả hint' : '10 s sau, D hết quá tải: E trả hint',
        note: (
          <>
            <p>
              {fault === 'down' ? 'Gossip báo D UP.' : 'D đã ổn định.'} E đọc thư mục hints và gửi lại mutation v2 cho D
              {s.vals.D?.v === 'v2' ? ' (D đã có v2 nhờ read repair, nên lần ghi này trùng timestamp và không đổi gì)' : ''}. Ba replica lại khớp.
            </p>
            <p>
              Trong khoảng {fault === 'down' ? '20 phút' : '10 giây'} đó, mọi lệnh đọc R = 1 rơi vào D đều có thể ra bản cũ. Hint rút ngắn khoảng
              lệch, nhưng không đóng nó.
            </p>
          </>
        ),
        code: 'cql:20',
        log: log.ok('HintsDispatcher: delivered 1 hint to /10.0.3.9 (D)'),
      },
      () => {
        s.down = false;
        s.lagD = false;
        s.hint = null;
        s.vals.D = V2;
        s.msgs = [{ key: 'hint', from: 'E', to: 'D', label: 'hint v2', tone: 'dns' }];
        s.active = ['E', 'D'];
      },
    );
  }
  if (fault === 'down' && !anyV2) {
    r.step(
      {
        title: 'D sống lại: không có hint nào, vì lệnh ghi đã bị từ chối',
        note: <p>Lệnh ghi ALL bị từ chối trước khi gửi, nên không có gì để trả. Cả ba replica vẫn là v1, nhất quán (dù client phải thử lại).</p>,
        code: 'cql:20',
        log: log.os('gossip: D is now UP · pending hints: 0'),
      },
      () => {
        s.down = false;
        s.msgs = [];
        s.active = ['D'];
      },
    );
  }

  /* ---------- 6. Quorum không phải linearizable ---------- */
  r.step(
    {
      title: 'R + W > N vẫn chưa phải linearizable',
      note: (
        <>
          <p>
            Bảo đảm của R + W &gt; N chỉ nói về lệnh ghi <b>đã xong</b>. Lệnh ghi v3 <b>đang bay</b> mới tới D: người đọc 1 hỏi {'{D, B}'} thấy
            v3; người đọc 2 ngay sau đó hỏi {'{B, C}'} thấy v2: dữ liệu đi lùi. Blocking read repair chặn được trường hợp này (người đọc 1 ghi
            v3 vào B trước khi trả), nhưng chỉ vậy thôi.
          </p>
          <p>
            Quorum không làm được <b>compare-and-set</b>: hai request cùng đọc <code>qty = 1</code> ở QUORUM rồi cùng ghi <code>qty = 0</code>{' '}
            → bán một món hai lần. Cần đồng thuận: Cassandra dùng Paxos cho lightweight transaction (<code>IF qty = 1</code>), khoảng 4 vòng
            mạng thay vì 1. Xem <a href="#/lesson/raft">Raft</a>.
          </p>
        </>
      ),
      code: 'client:@lwt',
      log: log.os('LWT: Paxos prepare/promise → read → propose/accept → commit'),
    },
    () => {
      s.msgs = [];
      s.active = [];
    },
  );

  /* ---------- 7. Hint không đủ ---------- */
  r.step(
    {
      title: 'Vì sao vẫn cần sửa nền: hint chỉ là cố gắng',
      note: (
        <>
          <p>Hint mất hoặc không có trong nhiều tình huống:</p>
          <ul>
            <li>
              Node chết lâu hơn <code>max_hint_window</code> (mặc định 3 giờ): coordinator ngừng ghi hint cho nó.
            </li>
            <li>Coordinator giữ hint chết hoặc mất đĩa trước khi kịp trả.</li>
            <li>Replica nhận mutation nhưng mất dữ liệu (đĩa hỏng, khôi phục từ snapshot cũ).</li>
          </ul>
          <p>
            Giả sử tuần trước D đã chết 5 giờ. Các key ghi trong 2 giờ cuối của đợt đó không có hint: D lệch âm thầm. Có hai cách sửa:{' '}
            {repair === 'merkle' ? <b>anti-entropy bằng Merkle tree (đang chọn)</b> : <b>read repair (đang chọn)</b>}.
          </p>
        </>
      ),
      code: 'cql:20-21',
      log: log.warn('D was down 5h > max_hint_window 3h: hints stopped after 3h'),
    },
    () => {
      s.view = repair === 'merkle' ? 'merkle' : 'rr';
      s.phase = 0;
    },
  );

  if (repair === 'readrepair') {
    r.step(
      {
        title: 'Read repair chỉ sửa key có người đọc ở R ≥ 2',
        note: (
          <>
            <p>
              Bảng trái: 4 key D lỡ trong đợt chết 5 giờ. Key nóng như <code>cart:42</code> được đọc QUORUM liên tục nên sửa ngay ở lần đọc đầu.
              Key lạnh (<code>cart:77</code>, giỏ bỏ quên) không ai đọc thì lệch mãi. Đọc ONE cũng không bao giờ sửa vì không có gì để so.
            </p>
          </>
        ),
        code: 'cql:8',
        log: log.os('read repair: 1/4 key fixed after 24h · 3 still divergent'),
      },
      () => {
        s.phase = 1;
      },
    );
    r.step(
      {
        title: 'Lệch lâu thành dữ liệu sống lại: tombstone và gc_grace',
        note: (
          <>
            <p>
              <code>cart:91</code> bị <b>xoá</b> lúc D đang chết: B và C giữ tombstone, D vẫn giữ dữ liệu cũ. Sau{' '}
              <code>gc_grace_seconds</code> (10 ngày) compaction trên B, C xoá hẳn tombstone. Lần đọc tiếp theo chạm D: D có dữ liệu, B và C
              không có gì để phản bác, và read repair <b>chép dữ liệu đã xoá ngược lại</b> sang B, C (zombie data).
            </p>
            <p>
              Vì vậy read repair không thay được repair định kỳ: mọi node phải được repair đầy đủ trong mỗi chu kỳ gc_grace. Thử chọn "Merkle
              anti-entropy" trong Inputs.
            </p>
          </>
        ),
        code: 'cql:10',
        log: log.warn('cart:91: tombstone purged on B,C after gc_grace · D still has data → resurrect'),
      },
      () => {
        s.phase = 2;
      },
    );
  } else {
    r.step(
      {
        title: 'nodetool repair: mỗi replica dựng Merkle tree cho dải token',
        note: (
          <>
            <p>
              Mỗi replica của dải token (ở đây C và D) đọc toàn bộ dữ liệu của dải (validation compaction) và dựng một <b>Merkle tree</b>: lá là
              hash của một dải con token, nút cha là hash của hai con. Cassandra dùng tối đa 2^15 lá mỗi dải; hình vẽ chỉ 4 lá.
            </p>
            <p>Dựng cây tốn I/O như đọc cả bảng: repair dải 100 GB trên một node có thể mất hàng giờ, nên thường chia nhỏ và lên lịch (Cassandra Reaper).</p>
          </>
        ),
        code: 'cql:21',
        log: log.os('Repair session: validation compaction on C, D for range (A, B]'),
      },
      () => {
        s.phase = 1;
      },
    );
    r.step(
      {
        title: 'So root khác nhau → đi xuống, chỉ lá 3 lệch',
        note: (
          <>
            <p>
              Root của C và D khác nhau, nên so hai con: con trái khớp (bỏ qua cả nửa dải), con phải khác. Đi xuống tiếp: lá 3 khác, lá 4 khớp.
              Chỉ trao đổi vài hash thay vì so từng key.
            </p>
          </>
        ),
        code: 'cql:21',
        log: log.os('Merkle trees for range: 1 of 4 leaves out of sync'),
      },
      () => {
        s.phase = 2;
      },
    );
    r.step(
      {
        title: 'Chỉ stream dải lá 3: vài trăm MB thay vì 100 GB',
        note: (
          <>
            <p>
              C và D chỉ trao đổi dữ liệu của dải lá lệch, và bản mới hơn (theo timestamp) thắng ở mỗi bên. Với 100 GB và 32.768 lá, mỗi lá ≈ 3
              MB; 40 lá lệch ≈ 120 MB phải stream. Sửa được cả key không ai đọc và cả tombstone.
            </p>
            <p>
              Cái giá: lá thô nên một key lệch kéo theo cả dải ~3 MB (overstreaming); và phải chạy xong trên mọi dải trong mỗi 10 ngày
              gc_grace. Incremental repair chỉ dựng cây cho dữ liệu chưa repair để rẻ hơn.
            </p>
          </>
        ),
        code: 'cql:21',
        log: log.ok('Repair completed: streamed 1 range (C → D), 3.1 MB'),
      },
      () => {
        s.phase = 3;
      },
    );
  }

  /* ---------- 8. Xung đột ghi đồng thời ---------- */
  r.step(
    {
      title: 'Hai lệnh ghi đồng thời: last-write-wins theo timestamp',
      note: (
        <>
          <p>
            Hai app server cùng sửa <code>items['mũ']</code>. Server X có đồng hồ <b>nhanh 1,5 s</b>, xoá mũ lúc 10:06:00.000 (thực) nhưng gắn
            timestamp 10:06:01.500. Server Y thêm 3 mũ lúc 10:06:00.800, timestamp đúng. Mọi replica so timestamp: X thắng, dù Y xảy ra{' '}
            <b>sau</b>. Lệnh ghi của Y biến mất, Y vẫn nhận OK.
          </p>
          <p>
            Quorum không giúp gì ở đây: cả hai lệnh đều đạt W. LWW chỉ đúng khi đồng hồ đúng, xem <a href="#/lesson/clocks-ordering">đồng hồ
            và thứ tự</a>.
          </p>
        </>
      ),
      code: 'cql:7',
      log: log.warn("LWW: items['mũ'] tombstone @10:06:01.500 beats 3 @10:06:00.800"),
    },
    () => {
      s.view = 'lww';
      s.phase = 1;
    },
  );
  r.step(
    {
      title: 'Thay LWW: vector clock giữ cả hai bản (siblings)',
      note: (
        <>
          <p>
            Dynamo gốc và Riak gắn <b>vector clock</b> cho mỗi bản: [X:1] và [Y:1] không so được với nhau, tức là <b>đồng thời</b>. Kho giữ cả
            hai (siblings) và trả cho lần đọc sau; ứng dụng phải gộp (giỏ hàng của Amazon gộp bằng hợp: món đã xoá đôi khi sống lại). CRDT tự
            gộp được cho kiểu dữ liệu đặc biệt (counter, set).
          </p>
          <p>
            Cassandra chọn LWW nhưng thu nhỏ va chạm: mỗi phần tử map/set là một cell riêng, hai người sửa hai món khác nhau không đè nhau. Còn
            khi cần "chỉ một người thắng" như giữ món cuối cùng, dùng LWT.
          </p>
        </>
      ),
      code: 'client:@lwt',
      log: log.os('siblings: [X:1] {mũ: xoá} ∥ [Y:1] {mũ: 3} → app merge'),
    },
    () => {
      s.phase = 2;
    },
  );

  /* ---------- 9. Tail latency ---------- */
  const p = 0.004;
  const pAll = (k: number) => 1 - (1 - p) ** k;
  const pW = (w: number) => (w === 1 ? p ** 3 : w === 2 ? 3 * p * p * (1 - p) + p ** 3 : pAll(3));
  const fmtP = (x: number) => (x < 0.0001 ? '< 0,01%' : `${(x * 100).toFixed(2).replace('.', ',')}%`);
  const wSlow = pW(W);
  const rSlow = pAll(R);
  r.step(
    {
      title: `Độ trễ đuôi: ghi ${CL[W]} p99 ≈ ${wSlow > 0.01 ? 50 : 5} ms, đọc ${CL[R]} p99 ≈ ${rSlow > 0.01 ? 50 : 5} ms`,
      note: (
        <>
          <p>
            Giả sử mỗi replica trả lời trong ~5 ms, nhưng 0,4% số lần dính GC pause hoặc compaction mất ~50 ms. Ghi gửi tới cả 3 và chờ ack thứ
            W, nên chỉ chậm khi ít nhất 4 − W replica cùng chậm. Đọc chỉ gửi tới R replica và chờ cả R.
          </p>
          <table>
            <thead>
              <tr>
                <th></th>
                <th>Xác suất chậm</th>
                <th>p99</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Ghi ONE / QUORUM / ALL</td>
                <td>
                  {fmtP(pW(1))} / {fmtP(pW(2))} / {fmtP(pW(3))}
                </td>
                <td>5 / 5 / 50 ms</td>
              </tr>
              <tr>
                <td>Đọc ONE / QUORUM / ALL</td>
                <td>
                  {fmtP(pAll(1))} / {fmtP(pAll(2))} / {fmtP(pAll(3))}
                </td>
                <td>5 / 5 / 50 ms</td>
              </tr>
            </tbody>
          </table>
          <p>
            Đọc QUORUM chậm 0,8% số lần, gấp ~170 lần ghi QUORUM, vì ghi có replica dư để bỏ qua kẻ chậm còn đọc thì không. Ở p99,9 đọc nào cũng
            50 ms. Cách chữa: <code>speculative_retry = '99p'</code> gửi thêm yêu cầu tới replica thứ R + 1 khi một replica chậm hơn p99. Xem{' '}
            <a href="#/lesson/tail-latency">tail latency</a>.
          </p>
        </>
      ),
      code: 'cql:9',
      log: log.os(`P(slow) write ${CL[W]}=${fmtP(wSlow)} · read ${CL[R]}=${fmtP(rSlow)}`),
    },
    () => {
      s.view = 'ring';
      s.phase = 0;
      s.msgs = [];
      s.active = ['B', 'C', 'D'];
      s.lat = {
        title: 'p99 ước tính (replica chậm 0,4% số lần)',
        bars: [
          { label: `ghi ${CL[W]}`, ms: wSlow > 0.01 ? 50 : 5, txt: `${wSlow > 0.01 ? 50 : 5} ms · chậm ${fmtP(wSlow)}`, tone: wSlow > 0.01 ? 'danger' : 'ok' },
          { label: `đọc ${CL[R]}`, ms: rSlow > 0.01 ? 50 : 5, txt: `${rSlow > 0.01 ? 50 : 5} ms · chậm ${fmtP(rSlow)}`, tone: rSlow > 0.01 ? 'danger' : 'ok' },
        ],
        mark: -1,
      };
    },
  );

  /* ---------- 10. Nhiều DC ---------- */
  r.step(
    {
      title: 'Nhiều data center: LOCAL_QUORUM thay cho QUORUM',
      note: (
        <>
          <p>
            Với 2 DC × RF 3 = 6 replica, QUORUM = 4: chắc chắn phải chờ ít nhất một ack từ DC kia, thêm 30–80 ms mỗi lệnh, và mất kết nối liên
            DC là mất ghi. <code>LOCAL_QUORUM</code> = 2 trong 3 replica của DC mình: nhanh, chịu được đứt liên DC, nhưng hai DC có thể thấy bản
            khác nhau trong vài trăm ms. Phần lớn hệ thống chọn LOCAL_QUORUM cho cả đọc và ghi, và cho mỗi người dùng "dính" vào một DC.
          </p>
        </>
      ),
      code: 'client:@connect',
      log: log.os('dc1 RF=3, dc2 RF=3 · QUORUM=4 · LOCAL_QUORUM=2'),
    },
  );

  /* ---------- Tổng kết ---------- */
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Ghi luôn gửi tới mọi replica, W chỉ quyết định chờ bao nhiêu; đọc chỉ hỏi R replica. R + W &gt; N cho đọc thấy lệnh ghi{' '}
            <b>đã xong</b> (với replica thật, không sloppy), nhưng không cho CAS, không cứu được LWW khi đồng hồ lệch. Timeout không phải
            rollback. Lệch giữa các replica được sửa bởi ba lớp: hinted handoff (nhanh, cố gắng), read repair (chỉ key được đọc), anti-entropy
            Merkle (đầy đủ, tốn I/O, phải chạy trong gc_grace).
          </p>
          <p>
            Thử đổi Inputs: (1,1) với "một node tụt hậu" để thấy đọc cũ; (3,1) để thấy WriteTimeout mà dữ liệu vẫn được ghi; (1,3) với "một node
            sập" để thấy đọc chết; và đổi cơ chế sửa để so read repair với Merkle tree.
          </p>
        </>
      ),
      code: 'client:@write,@read',
      log: log.ok('done'),
    },
    () => {
      s.view = 'ring';
      s.lat = null;
    },
  );

  return r.frames;
}

/* ================================================================
   Hình vẽ
   ================================================================ */

const CX = 225;
const CY = 300;
const RAD = 160;
const ANG: Record<NodeId, number> = { A: -90, B: -30, C: 30, D: 90, E: 150, F: 210 };
const pos = (n: NodeId): [number, number] => {
  const a = (ANG[n] * Math.PI) / 180;
  return [CX + RAD * Math.cos(a), CY + RAD * Math.sin(a)];
};
const NR = 28;

function edge(a: NodeId, b: NodeId): [[number, number], [number, number]] {
  const [x1, y1] = pos(a);
  const [x2, y2] = pos(b);
  const d = Math.hypot(x2 - x1, y2 - y1) || 1;
  const ux = (x2 - x1) / d;
  const uy = (y2 - y1) / d;
  return [
    [x1 + ux * (NR + 3), y1 + uy * (NR + 3)],
    [x2 - ux * (NR + 4), y2 - uy * (NR + 4)],
  ];
}

function Ring({ s, W, R }: { s: S; W: number; R: number }) {
  const arcFrom = (-60 * Math.PI) / 180;
  const arcTo = (90 * Math.PI) / 180;
  const ax1 = CX + RAD * Math.cos(arcFrom);
  const ay1 = CY + RAD * Math.sin(arcFrom);
  const ax2 = CX + RAD * Math.cos(arcTo);
  const ay2 = CY + RAD * Math.sin(arcTo);
  return (
    <g>
      <circle cx={CX} cy={CY} r={RAD} style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '4 6' }} />
      <path d={`M${ax1},${ay1} A${RAD},${RAD} 0 0 1 ${ax2},${ay2}`} className="tone-app" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 7, opacity: 0.25 }} />
      <circle cx={ax1} cy={ay1} r={6} className="tone-app" style={{ fill: 'var(--tone)' }} />
      <Label x={ax1 + 10} y={ay1 - 10} size={13} tone="app" mono>
        cart:42
      </Label>
      <Label x={20} y={86} size={14} tone="muted">
        {`N=3 · W=${W} · R=${R}`}
      </Label>
      <Label x={20} y={104} size={13} tone={R + W > 3 ? 'ok' : 'danger'}>
        {R + W > 3 ? 'R + W > N: tập đọc ∩ tập ghi ≠ ∅' : 'R + W ≤ N: có thể không giao'}
      </Label>
      {s.msgs.map((m) => {
        const [a, b] = edge(m.from, m.to);
        return <Wire key={m.key} from={a} to={b} arrow="end" tone={m.tone} dashed={m.dashed} label={m.label} bend={m.from === 'E' || m.to === 'E' ? 0 : 20} />;
      })}
      {NODES.map((n) => {
        const [x, y] = pos(n);
        const isRep = (REPS as string[]).includes(n);
        const down = n === 'D' && s.down;
        const lag = n === 'D' && s.lagD;
        const tone: Tone = down || lag ? 'danger' : n === 'E' ? 'kernel' : isRep ? 'app' : 'muted';
        const act = s.active.includes(n);
        return (
          <g key={n} className={`tone-${tone}`}>
            <circle
              cx={x}
              cy={y}
              r={NR}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: act ? 3 : 1.5, strokeDasharray: down ? '5 4' : undefined, opacity: isRep || n === 'E' ? 1 : 0.6 }}
            />
            <text x={x} y={y + 2} textAnchor="middle" fontSize={18} fontWeight={700}>
              {n}
            </text>
            <text x={x} y={y + 16} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
              {down ? 'DOWN' : lag ? 'quá tải' : n === 'E' ? 'coord' : ''}
            </text>
          </g>
        );
      })}
      {REPS.map((n) => {
        const v = s.vals[n];
        if (!v) return null;
        const [x, y] = pos(n);
        const text = `${v.v} @${v.ts.slice(3)}`;
        return n === 'D' ? (
          <Pill key={`v${n}`} x={x} y={y + NR + 6} anchor="middle" text={text} tone={v.v === 'v2' ? 'ok' : 'danger'} />
        ) : (
          <Pill key={`v${n}`} x={x + NR + 6} y={y - 10} text={text} tone={v.v === 'v2' ? 'ok' : 'danger'} />
        );
      })}
      {s.hint && <Pill x={14} y={pos('E')[1] - NR - 30} text={`hint→D: ${s.hint.v}`} tone="dns" />}
    </g>
  );
}

function Merkle({ phase }: { phase: number }) {
  // hash lá: C và D; lá 3 lệch
  const C = ['7a1f', '0c93', 'e4b2', '51d8'];
  const D = ['7a1f', '0c93', '9f07', '51d8'];
  const tree = (ox: number, name: string, leaves: string[], mine: 'C' | 'D') => {
    const cx = ox + 110;
    const diff = (k: 'root' | 'l' | 'r' | number) => {
      if (phase < 2) return 'muted';
      if (k === 'root' || k === 'r' || k === 2) return 'danger';
      return 'ok';
    };
    const nodeR = (x: number, y: number, w: number, text: string, t: string, key: string) => (
      <g key={key} className={`tone-${t}`}>
        <rect x={x - w / 2} y={y - 15} width={w} height={30} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.6 }} />
        <text x={x} y={y + 4} textAnchor="middle" fontSize={11} className="mono">
          {text}
        </text>
      </g>
    );
    const lx = [cx - 81, cx - 27, cx + 27, cx + 81];
    const rootH = mine === 'C' ? 'c03e' : '8d4a';
    const rH = mine === 'C' ? '22f6' : 'b819';
    return (
      <g>
        <Label x={cx} y={108} anchor="middle" size={16} weight={700}>
          {`Replica ${name}`}
        </Label>
        {[0, 1].map((i) => (
          <line key={`e${i}`} x1={cx} y1={145} x2={cx + (i ? 54 : -54)} y2={205} style={{ stroke: 'var(--line-2)' }} />
        ))}
        {[0, 1, 2, 3].map((i) => (
          <line key={`f${i}`} x1={cx + (i < 2 ? -54 : 54)} y1={235} x2={lx[i]} y2={295} style={{ stroke: 'var(--line-2)' }} />
        ))}
        {nodeR(cx, 130, 58, rootH, diff('root'), 'root')}
        {nodeR(cx - 54, 220, 52, '4be0', diff('l'), 'l')}
        {nodeR(cx + 54, 220, 52, rH, diff('r'), 'r')}
        {leaves.map((h, i) => nodeR(lx[i], 310, 48, h, diff(i), `leaf${i}`))}
        {lx.map((x, i) => (
          <text key={`rg${i}`} x={x} y={344} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
            {`dải ${i + 1}`}
          </text>
        ))}
      </g>
    );
  };
  return (
    <g>
      {tree(15, 'C', C, 'C')}
      {tree(255, 'D', D, 'D')}
      {phase >= 3 && <Wire from={[179, 386]} to={[419, 386]} arrow="end" tone="kernel" label="stream chỉ dải 3" />}
      <Label x={20} y={430} size={14} tone="muted">
        {phase === 1 ? 'Bước 1: đọc cả dải, băm từng dải con thành lá, băm ngược lên root.' : phase === 2 ? 'Bước 2: root khác → so con; nhánh khớp thì bỏ qua cả nhánh.' : phase >= 3 ? 'Bước 3: chỉ dữ liệu của lá lệch được stream, bản mới hơn thắng.' : 'Anti-entropy: so cây hash thay vì so từng key.'}
      </Label>
      <Label x={20} y={456} size={14} tone="muted">
        Thật: tối đa 2^15 lá mỗi dải; 100 GB → mỗi lá ≈ 3 MB.
      </Label>
    </g>
  );
}

function ReadRepairView({ phase }: { phase: number }) {
  const rows = [
    ['cart:42', 'v2', 'v2', phase >= 1 ? 'v2 ✓' : 'v1', 'đọc QUORUM → sửa'],
    ['cart:77', 'v5', 'v5', 'v3', 'không ai đọc'],
    ['cart:91', 'xoá', 'xoá', phase >= 2 ? 'dữ liệu cũ!' : 'dữ liệu cũ', phase >= 2 ? 'sống lại sau gc_grace' : 'chưa ai đọc'],
    ['cart:13', 'v8', 'v8', 'v7', 'chỉ đọc ONE → không so'],
  ];
  return (
    <g>
      <Html x={15} y={90} w={470} h={220}>
        <MiniTable
          title="Sau đợt D chết 5 giờ (không có hint)"
          tone={phase >= 2 ? 'danger' : 'kernel'}
          head={['key', 'B', 'C', 'D', 'ghi chú']}
          rows={rows}
          highlight={phase >= 2 ? [2] : phase >= 1 ? [0] : []}
        />
      </Html>
      <Label x={20} y={350} size={14} tone="muted">
        Read repair chạy trên đường đọc: chỉ key được đọc, chỉ replica được hỏi.
      </Label>
      <Label x={20} y={376} size={14} tone="muted">
        Key lạnh và tombstone cần anti-entropy (nodetool repair).
      </Label>
    </g>
  );
}

function Lww({ phase }: { phase: number }) {
  const tx = (ms: number) => 170 + ms * 0.14; // 0..2000 ms → 170..450
  return (
    <g>
      <Label x={170} y={100} size={14} tone="muted">
        thời gian thực →
      </Label>
      <line x1={tx(0)} y1={430} x2={tx(2000)} y2={430} style={{ stroke: 'var(--line-2)', strokeWidth: 1.5 }} />
      {[0, 500, 1000, 1500, 2000].map((m) => (
        <text key={m} x={tx(m)} y={448} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
          {`:0${Math.floor(m / 1000) % 10}.${String(m % 1000).padStart(3, '0')}`}
        </text>
      ))}
      <Box x={20} y={120} w={130} h={50} title="Server X" sub="đồng hồ +1,5 s" tone="danger" />
      <Box x={20} y={230} w={130} h={50} title="Server Y" sub="đồng hồ đúng" tone="app" />
      <Pill x={tx(0)} y={135} text="xoá mũ · ts :01.500" tone="danger" />
      <Pill x={tx(800)} y={245} text="mũ=3 · ts :00.800" tone="app" />
      <Wire from={[tx(0) + 60, 157]} to={[300, 330]} arrow="end" tone="danger" />
      <Wire from={[tx(800) + 60, 267]} to={[340, 330]} arrow="end" tone="app" />
      <Box x={200} y={332} w={270} h={70} title={phase >= 2 ? 'Riak: giữ 2 siblings' : 'B, C, D: so timestamp'} sub={phase >= 2 ? '[X:1] ∥ [Y:1] → app tự gộp' : ':01.500 > :00.800 → X thắng'} tone={phase >= 2 ? 'dns' : 'danger'} />
      {phase === 1 && (
        <Label x={20} y={490} size={14} tone="danger">
          Y xảy ra sau nhưng mất: không lỗi, không log, Y vẫn nhận OK.
        </Label>
      )}
      {phase >= 2 && (
        <Label x={20} y={490} size={14} tone="dns">
          Vector clock phát hiện đồng thời; LWW thì chỉ chọn một.
        </Label>
      )}
    </g>
  );
}

function LatPanel({ lat }: { lat: S['lat'] }) {
  if (!lat) return null;
  const scale = (ms: number) => (ms <= 0 ? 0 : ms <= 10 ? ms * 11 : Math.min(160, 115 + Math.log10(ms / 10) * 20));
  return (
    <Box x={505} y={352} w={440} h={176} title={lat.title} tone="muted">
      {lat.bars.map((b, i) => {
        const y = 52 + i * 38;
        const w = scale(b.ms);
        return (
          <g key={`${b.label}${i}`} className={`tone-${b.tone}`}>
            <text x={14} y={y + 15} fontSize={12} className="mono">
              {b.label}
            </text>
            <rect x={110} y={y} width={Math.max(3, w)} height={22} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: i === lat.mark ? 3 : 1.3, transition: 'width var(--dur)' }} />
            <text x={110 + Math.max(3, w) + 8} y={y + 15} fontSize={12} className="mono">
              {b.txt}
            </text>
          </g>
        );
      })}
    </Box>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const { W, R, fault, repair } = parse(inputs);
  const pills: { text: string; tone: Tone }[] = [
    { text: `W=${W} (${CL[W]}) · R=${R} (${CL[R]})`, tone: 'app' },
    { text: R + W > 3 ? 'R+W > N' : 'R+W ≤ N', tone: R + W > 3 ? 'ok' : 'danger' },
    { text: fault === 'none' ? 'không sự cố' : fault === 'lag' ? 'D tụt hậu' : 'D sập', tone: fault === 'none' ? 'ok' : 'danger' },
    { text: repair === 'merkle' ? 'Merkle anti-entropy' : 'read repair', tone: 'dns' },
  ];
  let px = 20;
  const roleOf = (n: string) => (n === 'E' ? 'coordinator' : 'replica');
  const rows = (['B', 'C', 'D'] as Rep[]).map((n) => {
    const v = s.vals[n];
    const st = n === 'D' && s.down ? 'DOWN' : n === 'D' && s.lagD ? 'rớt mutation' : 'UP';
    return [n, roleOf(n), v ? v.v : '—', v ? v.ts.slice(3) : '—', st];
  });
  rows.push(['E', roleOf('E'), s.hint ? `hint→D ${s.hint.v}` : '—', '', 'UP']);
  return (
    <Stage label="Mô phỏng quorum replication">
      <Label x={20} y={30} size={18} weight={700}>
        Quorum trên vòng hash · cart:42
      </Label>
      {pills.map((p, i) => {
        const x = px;
        px += textWidth(p.text) + 22;
        return <Pill key={i} x={x} y={42} text={p.text} tone={p.tone} />;
      })}
      {s.view === 'ring' && <Ring s={s} W={W} R={R} />}
      {s.view === 'merkle' && <Merkle phase={s.phase} />}
      {s.view === 'rr' && <ReadRepairView phase={s.phase} />}
      {s.view === 'lww' && <Lww phase={s.phase} />}

      <Html x={505} y={72} w={440} h={152}>
        <MiniTable
          title="Replica của cart:42"
          tone="app"
          head={['Node', 'Vai trò', 'Bản', 'ts', 'Trạng thái']}
          rows={rows}
          highlight={rows.map((r, i) => (r[2] === 'v1' && s.vals.B?.v === 'v2' ? i : -1)).filter((i) => i >= 0)}
        />
      </Html>
      <Html x={505} y={232} w={440} h={112}>
        <MiniTable
          title="Client nhận được"
          tone="kernel"
          head={['', 'Consistency', 'Kết quả']}
          rows={[
            ['Ghi v2', `${CL[W]} (W=${W})`, s.wres ? <b style={{ color: `var(--c-${s.wres.tone})` }}>{s.wres.text}</b> : '…'],
            ['Đọc', `${CL[R]} (R=${R})`, s.rres ? <b style={{ color: `var(--c-${s.rres.tone})` }}>{s.rres.text}</b> : '…'],
          ]}
        />
      </Html>
      {s.view === 'ring' && <LatPanel lat={s.lat} />}
    </Stage>
  );
}

/* ================================================================
   Giải thích
   ================================================================ */

function Explain() {
  return (
    <>
      <h2>Vì sao cần</h2>
      <p>
        Kho dữ liệu leaderless kiểu Dynamo (như Cassandra, ScyllaDB, Riak) cho nhiều replica nhận ghi, không có primary duy nhất cho luồng ghi
        thông thường. Node chết vẫn cần failure detection và sửa replica, nhưng không phải promote một primary mới. Dynamo trong bài báo
        và dịch vụ DynamoDB là hai hệ khác nhau; không suy ra kiến trúc DynamoDB từ mô hình này. Các replica có thể lệch nhau, và người dùng chọn cho mỗi câu lệnh:
        nhanh hay chắc. Khác với <a href="#/lesson/replication">replication primary–replica</a>, ở đây không có một bản "đúng" duy nhất để
        đuổi theo.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>Ghi</b>: coordinator gửi mutation tới <i>mọi</i> replica sống, trả OK khi đủ W ack. Thiếu replica sống ngay từ đầu →{' '}
          <code>Unavailable</code> (chưa ghi gì). Gửi rồi mà không đủ ack trong 2 s → <code>WriteTimeout</code> (có thể đã ghi một phần).
        </li>
        <li>
          <b>Đọc</b>: gửi tới R replica (1 lấy dữ liệu, R − 1 lấy digest). Lệch thì lấy đầy đủ, chọn timestamp mới nhất, blocking read repair
          rồi mới trả.
        </li>
        <li>
          <b>R + W &gt; N</b>: tập đọc và tập ghi giao nhau trên cùng tập replica thật (không sloppy quorum). Trong mô phỏng các ghi tuần tự
          có timestamp tăng nên đọc chọn được bản mới; nếu đồng hồ lệch hoặc ghi chồng lấn, giao tập chưa bảo đảm thứ tự thời gian thực.
        </li>
        <li>
          <b>Sửa lệch</b>: hinted handoff (mặc định chỉ tạo hint trong 3 giờ đầu node down; không phải TTL cố định của từng hint), read repair (key được đọc), anti-entropy Merkle tree (
          <code>nodetool repair</code>, đầy đủ nhưng tốn I/O).
        </li>
      </ul>

      <h2>So sánh các cấu hình (N = 3)</h2>
      <table>
        <thead>
          <tr>
            <th>W, R</th>
            <th>Đọc thấy bản mới?</th>
            <th>1 node chết</th>
            <th>Độ trễ</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>1, 1</td>
            <td>Không bảo đảm</td>
            <td>Ghi, đọc vẫn chạy</td>
            <td>Nhanh nhất</td>
          </tr>
          <tr>
            <td>2, 2 (QUORUM)</td>
            <td>Có (ghi đã xong)</td>
            <td>Ghi, đọc vẫn chạy</td>
            <td>Ghi theo replica nhanh thứ 2; đọc chờ cả 2</td>
          </tr>
          <tr>
            <td>3, 1</td>
            <td>Có, khi ghi thành công</td>
            <td>Ghi chết (Unavailable)</td>
            <td>Ghi theo replica chậm nhất</td>
          </tr>
          <tr>
            <td>1, 3</td>
            <td>Có</td>
            <td>Đọc chết (Unavailable)</td>
            <td>Đọc theo replica chậm nhất</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>"W = 1 nghĩa là chỉ ghi vào 1 node": sai, ghi vẫn tới cả N; W chỉ là số ack phải chờ.</li>
        <li>"WriteTimeout nghĩa là không ghi": sai, có thể đã nằm trên vài replica và sẽ hiện ra. Chỉ retry câu idempotent.</li>
        <li>"QUORUM là strongly consistent": không có CAS, không chống được LWW khi đồng hồ lệch, không cho giao dịch nhiều key. Cần LWT/Paxos hoặc hệ dùng Raft.</li>
        <li>Chạy cluster nhiều tháng không <code>nodetool repair</code>: tombstone hết gc_grace thì dữ liệu đã xoá sống lại.</li>
        <li>Dùng QUORUM thay LOCAL_QUORUM trong cluster nhiều DC có thể phải chờ replica liên DC; có cần vượt DC hay không còn phụ thuộc cách phân bố replication factor và node sống.</li>
        <li>Đọc-rồi-ghi ở QUORUM để làm bộ đếm tồn kho: hai request cùng đọc 1, cùng ghi 0.</li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`cqlsh> CONSISTENCY QUORUM; TRACING ON;     # xem coordinator hỏi ai, có digest mismatch không
nodetool getendpoints shop carts <key>       # key nằm trên replica nào
nodetool status                               # UN / DN từng node
nodetool tpstats | grep -i dropped            # MUTATION / READ bị rớt khi quá tải
nodetool listpendinghints                     # hint chờ trả
nodetool repair -pr shop                      # anti-entropy, chạy định kỳ trên mọi node (hoặc dùng Cassandra Reaper)
nodetool proxyhistograms                      # p50/p99 đọc ghi ở tầng coordinator`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/cap-consistency">CAP & mô hình nhất quán</a>, <a href="#/lesson/consistent-hashing">consistent hashing</a>
        , <a href="#/lesson/gossip">gossip</a>, <a href="#/lesson/clocks-ordering">đồng hồ & thứ tự</a>, <a href="#/lesson/raft">Raft</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'quorum-replication',
  section: 'dist',
  order: 613,
  level: 'Senior',
  title: 'Quorum, read repair & anti-entropy',
  short: 'Quorum',
  summary:
    'Dữ liệu chép trên N node, ghi chờ W, đọc hỏi R: vì sao R + W > N đọc được bản mới, sloppy quorum và hinted handoff khi node chết, sửa lệch bằng read repair và Merkle tree.',
  code: [
    { name: 'client', lang: 'go', source: '', variants: CLIENT, caption: 'Ứng dụng chọn consistency level cho từng câu (driver Cassandra/ScyllaDB)' },
    { name: 'cql', lang: 'text', source: CQL, caption: 'Schema CQL, cqlsh và nodetool' },
  ],
  inputs: [
    {
      key: 'cfg',
      label: 'Cấu hình (W, R) với N = 3',
      type: 'select',
      options: [
        { value: '11', label: 'W=1, R=1 (ONE/ONE)' },
        { value: '22', label: 'W=2, R=2 (QUORUM)' },
        { value: '31', label: 'W=3, R=1 (ALL/ONE)' },
        { value: '13', label: 'W=1, R=3 (ONE/ALL)' },
      ],
    },
    {
      key: 'fault',
      label: 'Sự cố',
      type: 'select',
      options: [
        { value: 'none', label: 'Không có' },
        { value: 'lag', label: 'D tụt hậu (rớt mutation)' },
        { value: 'down', label: 'D sập' },
      ],
    },
    {
      key: 'repair',
      label: 'Cơ chế sửa lệch nền',
      type: 'select',
      options: [
        { value: 'readrepair', label: 'Chỉ read repair' },
        { value: 'merkle', label: 'Merkle anti-entropy' },
      ],
    },
  ],
  defaults: { cfg: '22', fault: 'lag', repair: 'merkle' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Replica của key' },
    { tone: 'kernel', label: 'Coordinator / read repair' },
    { tone: 'net', label: 'Yêu cầu đọc' },
    { tone: 'dns', label: 'Hint / anti-entropy' },
    { tone: 'ok', label: 'Bản mới nhất / ack' },
    { tone: 'danger', label: 'Bản cũ, node lỗi' },
  ],
};

export default lesson;
