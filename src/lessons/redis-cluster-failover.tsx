import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, Wire, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Scenario = 'crash' | 'lost' | 'wait' | 'noreplica' | 'partition';
type NState = 'ok' | 'pfail' | 'fail' | 'down' | 'vote' | 'new' | 'iso' | 'refuse' | 'sync';
type LinkSt = 'ok' | 'lag' | 'cut';

interface Node {
  name: string;
  port: number;
  role: 'master' | 'replica';
  /** Master mà replica này sao chép. */
  of?: string;
  slots: string;
  st: NState;
  off: number;
  epoch: number;
  note: string;
  dim?: boolean;
}
interface TermLine {
  t: string;
  k?: 'cmd' | 'err' | 'ok' | 'dim';
}
interface Tbl {
  title: string;
  head: string[];
  rows: string[][];
  hl: number[];
  tone: Tone;
}
interface S {
  clock: string;
  /** 0–2: hàng trên (A1, B1, C1), 3–5: hàng dưới (A2, B2, C2). */
  nodes: Node[];
  links: Record<'A' | 'B' | 'C', LinkSt>;
  map: [string, string, Tone][];
  lines: [string, Tone][];
  part: boolean;
  term: TermLine[];
  tbl: Tbl;
  hl: string[];
  status: [string, Tone];
}

/* ---------------- Code ---------------- */

const ORDERS: CodeFile['variants'] = {
  go: {
    file: 'orders.go',
    source: `// orders.go: lưu đơn vào Redis Cluster rồi mới báo "đặt hàng thành công" (go-redis v9)
var rdb = redis.NewClusterClient(&redis.ClusterOptions{
	Addrs:        []string{"10.0.0.11:7000", "10.0.0.12:7001"}, // chỉ để khám phá, sau đó đọc CLUSTER SLOTS «topo»
	MaxRedirects: 3,                      // nhận MOVED: cập nhật bản đồ slot rồi gửi lại «moved»
	DialTimeout:  500 * time.Millisecond, «timeout»
	ReadTimeout:  300 * time.Millisecond, // master chết hẳn: lỗi sau 300 ms thay vì treo «timeout»
})

func SaveOrder(ctx context.Context, o Order, durable bool) error {
	key := "order:" + o.ID
	if !durable { «nowait»
		// master trả OK là xong; replica nhận bản sao SAU đó, bất đồng bộ «nowait»
		return rdb.Set(ctx, key, o.JSON(), 24*time.Hour).Err() «set»
	}
	node, err := rdb.MasterForKey(ctx, key) // WAIT phải tới đúng master giữ key «wait»
	if err != nil {
		return err
	}
	var acked *redis.IntCmd
	_, err = node.Pipelined(ctx, func(p redis.Pipeliner) error { // SET và WAIT trên CÙNG kết nối «wait»
		p.Set(ctx, key, o.JSON(), 24*time.Hour) «set»
		acked = p.Wait(ctx, 1, 100*time.Millisecond) // chờ ≥1 replica, tối đa 100 ms «wait»
		return nil
	})
	if err != nil { «retry»
		return fmt.Errorf("thử lại sau: %w", err) // CLUSTERDOWN / timeout: đưa vào outbox «retry»
	}
	if acked.Val() < 1 { «check»
		// đã ghi trên master nhưng CHƯA có bản sao: đừng báo "chắc chắn đã lưu" «check»
		return ErrNotReplicated «check»
	}
	return nil
}
`,
  },
  node: {
    file: 'orders.ts',
    source: `// orders.ts: lưu đơn vào Redis Cluster rồi mới báo "đặt hàng thành công" (ioredis)
const cluster = new Redis.Cluster(
  [{ host: "10.0.0.11", port: 7000 }, { host: "10.0.0.12", port: 7001 }], // chỉ để khám phá «topo»
  {
    maxRedirections: 3, // nhận MOVED: cập nhật bản đồ slot rồi gửi lại «moved»
    redisOptions: { connectTimeout: 500, commandTimeout: 300 }, // master chết: lỗi sau 300 ms «timeout»
  },
);

export async function saveOrder(o: Order, durable: boolean): Promise<void> {
  const key = \`order:\${o.id}\`;
  if (!durable) { «nowait»
    // master trả OK là xong; replica nhận bản sao SAU đó, bất đồng bộ «nowait»
    await cluster.set(key, JSON.stringify(o), "EX", 86400); «set»
    return;
  }
  // pipeline theo slot của key: SET và WAIT đi cùng master, cùng kết nối «wait»
  const res = await cluster.pipeline()
    .set(key, JSON.stringify(o), "EX", 86400) «set»
    .wait(1, 100) // chờ ≥1 replica, tối đa 100 ms «wait»
    .exec();
  const err = res?.find(([e]) => e)?.[0];
  if (err) throw err; // CLUSTERDOWN / timeout: báo lỗi, đưa vào outbox «retry»
  if ((res![1][1] as number) < 1) { «check»
    // đã ghi trên master nhưng CHƯA có bản sao: đừng báo "chắc chắn đã lưu" «check»
    throw new NotReplicatedError(key); «check»
  }
}
`,
  },
  java: {
    file: 'OrderStore.java',
    source: `// OrderStore.java: lưu đơn vào Redis Cluster rồi mới báo "đặt hàng thành công" (Lettuce)
@Component
class OrderStore {
  private final StatefulRedisClusterConnection<String, String> conn;

  OrderStore(RedisClusterClient client) {
    client.setOptions(ClusterClientOptions.builder()
        .maxRedirects(3) // nhận MOVED: cập nhật bản đồ slot rồi gửi lại «moved»
        .topologyRefreshOptions(ClusterTopologyRefreshOptions.builder() «topo»
            .enableAllAdaptiveRefreshTriggers().build()) // MOVED, mất kết nối → đọc lại CLUSTER SLOTS «topo»
        .timeoutOptions(TimeoutOptions.enabled(Duration.ofMillis(300))) // master chết: lỗi sau 300 ms «timeout»
        .build());
    this.conn = client.connect();
  }

  void save(Order o, boolean durable) {
    String key = "order:" + o.id();
    if (!durable) { «nowait»
      // master trả OK là xong; replica nhận bản sao SAU đó, bất đồng bộ «nowait»
      conn.sync().setex(key, 86400, o.toJson()); «set»
      return;
    }
    // WAIT phải tới đúng master giữ key, trên cùng kết nối với SET «wait»
    String nodeId = conn.getPartitions().getPartitionBySlot(SlotHash.getSlot(key)).getNodeId();
    RedisCommands<String, String> node = conn.getConnection(nodeId).sync(); «wait»
    try {
      node.setex(key, 86400, o.toJson()); «set»
      long acked = node.waitForReplication(1, 100); // chờ ≥1 replica, tối đa 100 ms «wait»
      if (acked < 1) { «check»
        // đã ghi trên master nhưng CHƯA có bản sao: đừng báo "chắc chắn đã lưu" «check»
        throw new NotReplicatedException(key); «check»
      }
    } catch (RedisCommandExecutionException | RedisCommandTimeoutException e) { «retry»
      throw new RetryLaterException(e); // CLUSTERDOWN / timeout: đưa vào outbox «retry»
    }
  }
}
`,
  },
  csharp: {
    file: 'OrderStore.cs',
    source: `// OrderStore.cs: lưu đơn vào Redis Cluster rồi mới báo "đặt hàng thành công" (StackExchange.Redis)
public class OrderStore
{
    // chỉ để khám phá; thư viện tự đọc CLUSTER SLOTS «topo»
    static readonly ConnectionMultiplexer Mux = ConnectionMultiplexer.Connect(
        "10.0.0.11:7000,10.0.0.12:7001,connectTimeout=500,asyncTimeout=300"); // master chết: lỗi sau 300 ms «timeout»
    readonly IDatabase db = Mux.GetDatabase();
    // nhận MOVED: thư viện tự cập nhật bản đồ slot rồi gửi lại «moved»

    public async Task Save(Order o, bool durable)
    {
        RedisKey key = "order:" + o.Id;
        if (!durable) «nowait»
        {
            // master trả OK là xong; replica nhận bản sao SAU đó, bất đồng bộ «nowait»
            await db.StringSetAsync(key, o.ToJson(), TimeSpan.FromDays(1)); «set»
            return;
        }
        // WAIT phải tới đúng master giữ key; mỗi server một kết nối nên WAIT đi sau SET «wait»
        var server = Mux.GetServer(db.IdentifyEndpoint(key)!); «wait»
        try
        {
            await db.StringSetAsync(key, o.ToJson(), TimeSpan.FromDays(1)); «set»
            var acked = (long)await server.ExecuteAsync("WAIT", 1, 100); // chờ ≥1 replica, tối đa 100 ms «wait»
            if (acked < 1) «check»
                // đã ghi trên master nhưng CHƯA có bản sao: đừng báo "chắc chắn đã lưu" «check»
                throw new NotReplicatedException(key!); «check»
        }
        catch (Exception e) when (e is RedisServerException or RedisTimeoutException) «retry»
        {
            throw new RetryLaterException(e); // CLUSTERDOWN / timeout: đưa vào outbox «retry»
        }
    }
}
`,
  },
  rust: {
    file: 'orders.rs',
    source: `// orders.rs: lưu đơn vào Redis Cluster rồi mới báo "đặt hàng thành công" (redis-rs cluster_async)
fn client() -> redis::RedisResult<ClusterClient> {
    ClusterClient::builder(vec!["redis://10.0.0.11:7000", "redis://10.0.0.12:7001"]) // chỉ để khám phá «topo»
        .retries(3) // MOVED: cập nhật bản đồ slot rồi gửi lại «moved»
        .connection_timeout(Duration::from_millis(500)) «timeout»
        .response_timeout(Duration::from_millis(300)) // master chết: lỗi sau 300 ms «timeout»
        .build()
}

async fn save_order(conn: &mut ClusterConnection, o: &Order, durable: bool) -> anyhow::Result<()> {
    let key = format!("order:{}", o.id);
    if !durable { «nowait»
        // master trả OK là xong; replica nhận bản sao SAU đó, bất đồng bộ «nowait»
        let _: () = conn.set_ex(&key, o.to_json(), 86_400).await?; «set»
        return Ok(());
    }
    // pipeline theo slot của key: SET và WAIT đi cùng master, cùng kết nối «wait»
    let (_, acked): ((), i64) = redis::pipe()
        .set_ex(&key, o.to_json(), 86_400) «set»
        .cmd("WAIT").arg(1).arg(100) // chờ ≥1 replica, tối đa 100 ms «wait»
        .query_async(conn).await
        .map_err(|e| anyhow::anyhow!("thử lại sau: {e}"))?; // CLUSTERDOWN / timeout → outbox «retry»
    if acked < 1 { «check»
        // đã ghi trên master nhưng CHƯA có bản sao: đừng báo "chắc chắn đã lưu" «check»
        anyhow::bail!("{key}: chưa có bản sao"); «check»
    }
    Ok(())
}
`,
  },
};

const RUNBOOK = `# 1. Vai trò, cờ fail và slot của từng node (hỏi node nào cũng được)
redis-cli -p 7001 CLUSTER NODES
redis-cli -p 7001 CLUSTER INFO | grep -E 'state|slots_fail|current_epoch'
# 2. Độ trễ sao chép: so offset của master và replica
redis-cli -p 7000 INFO replication | grep -E 'connected_slaves|slave0|master_repl_offset'
redis-cli -p 7003 INFO replication | grep -E 'master_link_status|slave_repl_offset'
# 3. Giả lập master chết (máy thử, không phải production)
sudo kill -9 $(pgrep -f 'redis-server .*:7000')
redis-cli -p 7000 DEBUG SLEEP 30    # treo 30 s; cần enable-debug-command yes
# 4. Ghi có chờ bản sao: WAIT trên CÙNG kết nối với lệnh ghi
redis-cli -c -p 7000
> SET order:1001 '{"total":420000}' EX 86400
> WAIT 1 100
# 5. Bảo trì có kế hoạch: chạy trên REPLICA, chờ bắt kịp rồi mới đổi vai
redis-cli -p 7003 CLUSTER FAILOVER
# 6. Kiểm tra: mọi slot có master, mọi master có replica
redis-cli --cluster check 10.0.0.12:7001
redis-cli -p 7003 ROLE
`;

const CONF = `# redis.conf của mọi node trong cụm (rút gọn)
cluster-enabled yes
cluster-config-file nodes-7000.conf  # Redis tự ghi: node ID, epoch, slot
cluster-node-timeout 15000           # ms không trả lời → PFAIL (mặc định 15 s)
cluster-replica-validity-factor 10   # replica mất liên lạc quá lâu thì không được ứng cử
cluster-migration-barrier 1          # master thừa replica sẽ nhường 1 cho master mồ côi
cluster-require-full-coverage yes    # thiếu 1 slot là CẢ CỤM ngừng phục vụ
cluster-allow-reads-when-down no
# Giảm cửa sổ mất dữ liệu khi master bị cô lập
min-replicas-to-write 1              # cần ≥1 replica còn "tươi" mới nhận lệnh ghi
min-replicas-max-lag 5               # "tươi" = ACK gần nhất trong 5 s
# Bền vững trên đĩa để master khởi động lại không mất sạch
appendonly yes
appendfsync everysec
repl-backlog-size 64mb               # đủ lớn để replica nối lại bằng PSYNC
`;

/** Tìm số dòng theo đoạn chữ để không phải đếm tay. */
function ref(file: string, src: string, ...frags: string[]) {
  const lines = src.split('\n');
  const nums = frags.map((f) => {
    const i = lines.findIndex((l) => l.includes(f));
    if (i < 0) throw new Error(`${file}: không thấy "${f}"`);
    return i + 1;
  });
  return `${file}:${nums.join(',')}`;
}
const run = (...f: string[]) => ref('runbook.sh', RUNBOOK, ...f);
const conf = (...f: string[]) => ref('redis.conf', CONF, ...f);

/* ---------------- Mô phỏng ---------------- */

const OFF = { A: 1204880, B: 983040, C: 1100212 };
const fmt = (n: number) => n.toLocaleString('vi-VN');

function initNodes(noReplica: boolean): Node[] {
  return [
    { name: 'A1', port: 7000, role: 'master', slots: '0–5460', st: 'ok', off: OFF.A, epoch: 1, note: '' },
    { name: 'B1', port: 7001, role: 'master', slots: '5461–10922', st: 'ok', off: OFF.B, epoch: 2, note: '' },
    { name: 'C1', port: 7002, role: 'master', slots: '10923–16383', st: 'ok', off: OFF.C, epoch: 3, note: '' },
    { name: 'A2', port: 7003, role: 'replica', of: 'A1', slots: '', st: 'ok', off: OFF.A, epoch: 1, note: '' },
    { name: 'B2', port: 7004, role: 'replica', of: 'B1', slots: '', st: 'ok', off: OFF.B, epoch: 2, note: '' },
    noReplica
      ? { name: 'C2', port: 7005, role: 'replica', of: 'C1', slots: '', st: 'down', off: 0, epoch: 3, note: 'chết từ thứ Hai', dim: true }
      : { name: 'C2', port: 7005, role: 'replica', of: 'C1', slots: '', st: 'ok', off: OFF.C, epoch: 3, note: '' },
  ];
}

const TERM_MAX = 12;

function build(inputs: Record<string, unknown>) {
  const sc: Scenario = (['crash', 'lost', 'wait', 'noreplica', 'partition'].includes(String(inputs.scenario))
    ? String(inputs.scenario)
    : 'crash') as Scenario;
  const noRep = sc === 'noreplica';

  const r = recorder<S>({
    clock: '14:02:00',
    nodes: initNodes(noRep),
    links: { A: 'ok', B: 'ok', C: noRep ? 'cut' : 'ok' },
    map: [
      ['0–5460', 'A1 :7000', 'app'],
      ['5461–10922', 'B1 :7001', 'app'],
      ['10923–16383', 'C1 :7002', 'app'],
    ],
    lines: [],
    part: false,
    term: [],
    tbl: { title: '', head: [], rows: [], hl: [], tone: 'muted' },
    hl: [],
    status: ['', 'muted'],
  });
  const s = r.state;
  const term = (cmd: string, out: (string | TermLine)[]) => {
    s.term = [...s.term, { t: `$ ${cmd}`, k: 'cmd' as const }, ...out.map((o) => (typeof o === 'string' ? { t: o } : o))].slice(-TERM_MAX);
  };
  const tbl = (title: string, head: string[], rows: string[][], hl: number[] = [], tone: Tone = 'muted') => {
    s.tbl = { title, head, rows, hl, tone };
  };
  const node = (name: string, patch: Partial<Node>) => {
    const i = s.nodes.findIndex((n) => n.name === name);
    s.nodes[i] = { ...s.nodes[i], ...patch };
  };
  const say = (...l: [string, Tone][]) => {
    s.lines = l;
  };

  /* ---------- Phần chung: cụm đang khoẻ ---------- */
  r.step(
    {
      title: noRep ? 'Cụm 3 master, nhưng C1 đang mồ côi' : 'Cụm 3 master + 3 replica',
      note: (
        <>
          <p>
            Redis Cluster chia 16384 slot cho 3 master: A1 giữ 0–5460, B1 giữ 5461–10922, C1 giữ 10923–16383. Mỗi master có một replica nằm ở máy
            khác, sẵn sàng thay thế. App dùng <b>cluster client</b>: nó giữ bản đồ slot → node (đọc bằng <code>CLUSTER SLOTS</code>) và gửi
            thẳng lệnh tới master giữ slot của key.
          </p>
          {noRep ? (
            <p>
              Có một chi tiết ai cũng bỏ qua: replica C2 đã chết từ thứ Hai, không ai thay. Cụm vẫn chạy bình thường, <code>CLUSTER INFO</code>{' '}
              vẫn báo <code>cluster_state:ok</code>. Rủi ro chỉ lộ ra khi C1 chết.
            </p>
          ) : (
            <p className="muted">
              Bài trước (<a href="#/lesson/redis-cluster-slots">slot & MOVED</a>) nói về cách chia slot. Bài này hỏi: một master chết thì chuyện
              gì xảy ra, mất bao lâu, và mất dữ liệu gì?
            </p>
          )}
        </>
      ),
      code: run('CLUSTER NODES'),
      log: log.os(noRep ? 'cluster_state:ok · C1 connected_slaves:0' : 'cluster_state:ok · 3 master, 3 replica'),
    },
    () => {
      term('redis-cli -p 7001 CLUSTER NODES', [
        'a1f3… 10.0.0.11:7000@17000 master - 0 …401 1 connected 0-5460',
        '7c02… 10.0.0.12:7001@17001 myself,master - 0 0 2 connected 5461-10922',
        'e93b… 10.0.0.13:7002@17002 master - 0 …398 3 connected 10923-16383',
        'd4a8… 10.0.0.14:7003@17003 slave a1f3… 0 …400 1 connected',
        noRep ? { t: '5f61… 10.0.0.16:7005@17005 slave,fail e93b… …  3 disconnected', k: 'err' } : '5f61… 10.0.0.16:7005@17005 slave e93b… 0 …399 3 connected',
      ]);
      s.hl = ['nodes', 'term'];
      s.status = noRep ? ['C1 không có replica', 'kernel'] : ['16384 slot đều có master', 'ok'];
      say(['GET user:42 → C1 (slot 15880)', 'ok'], ['SET order:1001 → A1 (slot 241)', 'ok']);
      tbl('Cấu hình quan trọng', ['tham số', 'giá trị'], [
        ['cluster-node-timeout', '15000 ms'],
        ['cluster-require-full-coverage', 'yes'],
        ['min-replicas-to-write', sc === 'partition' || sc === 'wait' ? '0 (sẽ bàn)' : '0'],
        ['appendonly', 'yes (everysec)'],
      ], [0], 'kernel');
    },
  );

  r.step(
    {
      title: 'Gossip: các node tự canh nhau',
      note: (
        <>
          <p>
            Không có máy chủ điều phối nào. Mỗi node mở thêm <b>cluster bus</b> ở cổng +10000 (7000 → 17000) và liên tục gửi <code>PING</code>{' '}
            cho các node khác, nhận lại <code>PONG</code>. Mỗi gói kèm một đoạn <b>gossip</b>: "tôi thấy node X lần cuối lúc…, cờ của nó là…".
          </p>
          <p>
            Quy tắc then chốt: node nào không trả PONG quá <code>cluster-node-timeout</code> (15 giây) thì bị người hỏi đánh dấu <b>PFAIL</b>{' '}
            (possible fail: "tôi nghĩ nó chết"). Mỗi node cũng cố PING mọi node khác ít nhất một lần trong mỗi nửa node-timeout.
          </p>
        </>
      ),
      code: conf('cluster-node-timeout'),
      log: log.net('PING/PONG qua cổng 17000–17005, mỗi gói kèm gossip về vài node khác'),
    },
    () => {
      s.hl = ['nodes'];
      s.nodes.forEach((n, i) => {
        if (!n.dim) s.nodes[i] = { ...n, note: 'PING/PONG ↔' };
      });
      s.status = ['gossip: mọi node canh mọi node', 'net'];
      tbl('Hai mức "chết"', ['cờ', 'ai quyết', 'điều kiện'], [
        ['PFAIL', '1 node, tự nó', 'không PONG > node-timeout'],
        ['FAIL', 'đa số master', 'nhiều master báo PFAIL'],
      ], [], 'net');
    },
  );

  r.step(
    {
      title: 'Ghi: master trả OK trước, replica nhận sau',
      note: (
        <>
          <p>
            Khi app gửi <code>SET order:1001 …</code>, A1 ghi vào RAM, trả <code>OK</code> ngay, rồi mới đẩy lệnh sang A2 qua luồng sao chép.
            Replication của Redis là <b>bất đồng bộ</b>: A1 không chờ A2. Mỗi byte trong luồng sao chép có số thứ tự gọi là <b>offset</b>; A2 báo
            lại offset đã nhận bằng <code>REPLCONF ACK</code> mỗi giây.
          </p>
          <p>
            Lúc bình thường A2 chỉ chậm dưới 1 ms. Nhưng "dưới 1 ms" không phải "bằng 0": luôn có một khoảng thời gian dữ liệu{' '}
            <b>chỉ nằm trên master</b>.
          </p>
        </>
      ),
      code: sc === 'wait' ? 'orders:@set' : 'orders:@nowait,@set',
      log: log.app('SET order:1001 → OK (A1 offset 1.204.880 → 1.205.027)'),
    },
    () => {
      node('A1', { off: OFF.A + 147, note: 'ghi xong, trả OK' });
      node('A2', { note: 'chưa nhận…' });
      s.links.A = 'lag';
      s.nodes.forEach((n, i) => {
        if (!['A1', 'A2'].includes(n.name) && !n.dim) s.nodes[i] = { ...n, note: '' };
      });
      s.hl = ['nodes', 'client'];
      say(['SET order:1001 → A1', 'app'], ['← OK sau 0,3 ms', 'ok'], ['A2 nhận bản sao sau đó', 'muted']);
      s.status = ['ACK trước, sao chép sau', 'kernel'];
      term('redis-cli -p 7000 INFO replication | grep -E …', [
        'connected_slaves:1',
        'slave0:ip=10.0.0.14,port=7003,state=online,offset=1204880,lag=0',
        'master_repl_offset:1205027',
      ]);
      tbl('Offset sao chép', ['node', 'offset', 'chênh'], [
        ['A1 (master)', fmt(OFF.A + 147), ''],
        ['A2 (replica)', fmt(OFF.A), '147 byte'],
      ], [1], 'kernel');
    },
  );

  if (sc === 'wait') {
    r.step(
      {
        title: 'Thêm WAIT 1 100: chờ có bản sao rồi mới báo thành công',
        note: (
          <>
            <p>
              Với đơn hàng, ta muốn chắc dữ liệu đã có <b>hai bản</b> trước khi báo khách "đặt hàng thành công". Lệnh{' '}
              <code>WAIT numreplicas timeout</code> chặn kết nối hiện tại tới khi ít nhất <code>numreplicas</code> replica xác nhận đã nhận mọi
              lệnh ghi <b>trước đó trên cùng kết nối</b>, hoặc hết <code>timeout</code> ms. Nó trả về số replica đã xác nhận.
            </p>
            <p>
              Trong cluster, WAIT phải gửi tới <b>đúng master giữ key</b> và trên cùng kết nối với SET, nên code lấy kết nối của master theo slot
              (hoặc dùng pipeline theo slot). Gửi WAIT vào một node ngẫu nhiên thì nó chờ những lệnh chẳng liên quan.
            </p>
          </>
        ),
        code: 'orders:@wait',
        log: log.app('SET order:1001 … ; WAIT 1 100'),
      },
      () => {
        node('A1', { note: 'gửi GETACK cho A2' });
        s.hl = ['client', 'nodes'];
        say(['SET order:1001 → OK', 'app'], ['WAIT 1 100 … đang chờ', 'kernel']);
        s.status = ['WAIT: master hỏi replica ngay', 'kernel'];
        term('redis-cli -c -p 7000', [
          { t: '127.0.0.1:7000> SET order:1001 \'{"total":420000}\' EX 86400', k: 'dim' },
          'OK',
          { t: '127.0.0.1:7000> WAIT 1 100', k: 'dim' },
        ]);
      },
    );
    r.step(
      {
        title: 'WAIT trả 1 sau 0,6 ms: giờ mới báo khách',
        note: (
          <>
            <p>
              A1 gửi <code>REPLCONF GETACK</code> cho A2 thay vì chờ nhịp ACK mỗi giây. A2 trả offset 1.205.027, bằng offset của A1, nên WAIT
              trả <code>(integer) 1</code>. Cái giá: thêm khoảng một vòng mạng giữa master và replica, thường 0,3–1 ms trong cùng datacenter.
            </p>
          </>
        ),
        code: 'orders:@wait,@check',
        log: log.ok('WAIT → (integer) 1 · order:1001 đã có trên A1 và A2'),
      },
      () => {
        node('A2', { off: OFF.A + 147, note: 'ACK offset 1.205.027' });
        node('A1', { note: 'đủ 1 replica' });
        s.links.A = 'ok';
        say(['SET order:1001 → OK', 'app'], ['WAIT 1 100 → 1', 'ok'], ['→ báo khách: đặt hàng thành công', 'ok']);
        s.status = ['đơn đã có 2 bản', 'ok'];
        s.term = [...s.term, { t: '(integer) 1', k: 'ok' as const }].slice(-TERM_MAX);
        tbl('Offset sao chép', ['node', 'offset', 'chênh'], [
          ['A1 (master)', fmt(OFF.A + 147), ''],
          ['A2 (replica)', fmt(OFF.A + 147), '0'],
        ], [1], 'ok');
      },
    );
  }

  /* ---------- Sự cố: master chết hoặc bị cô lập ---------- */
  if (sc === 'partition') {
    r.step(
      {
        title: 't = 0: switch hỏng, A1 bị cắt khỏi phần còn lại',
        note: (
          <>
            <p>
              Một switch trong rack hỏng. A1 và vài pod app-1 cùng rack vẫn nói chuyện được với nhau, nhưng không thấy B1, C1, A2… Đây là{' '}
              <b>phân vùng mạng</b> (network partition): A1 ở phía <b>thiểu số</b>, 5 node còn lại ở phía <b>đa số</b>.
            </p>
            <p>
              A1 không chết. Nó không biết mình bị cô lập, nên vẫn là master và vẫn nhận lệnh ghi từ app-1. Luồng sao chép sang A2 đã đứt.
            </p>
          </>
        ),
        log: log.warn('mất kết nối rack 1: A1 + app-1 tách khỏi cụm'),
      },
      () => {
        s.clock = 't = 0 s';
        s.part = true;
        s.links.A = 'cut';
        node('A1', { st: 'iso', note: 'vẫn tưởng mình ổn' });
        node('A2', { note: 'mất link tới A1' });
        s.hl = ['nodes'];
        say(['app-1 (cùng rack A1):', 'muted'], ['SET order:2001 → A1 → OK', 'danger'], ['app-2: tới A1 timeout', 'danger']);
        s.status = ['A1 bị cô lập nhưng vẫn nhận ghi', 'danger'];
      },
    );
    r.step(
      {
        title: 'A1 vẫn trả OK cho mọi lệnh ghi của app-1',
        note: (
          <>
            <p>
              Trong suốt node-timeout, app-1 ghi vào A1 và nhận <code>OK</code>: tạo đơn, trừ điểm, đổi trạng thái thanh toán. Không có bản sao
              nào: A2 không nhận được, và lát nữa A2 sẽ thành master với dữ liệu cũ.
            </p>
            <p>
              Cùng lúc, app-2 ở phía đa số gửi tới A1 thì bị timeout 300 ms (<code>ReadTimeout</code>) và báo lỗi: slot 0–5460 tạm thời không ghi
              được từ phía này.
            </p>
          </>
        ),
        code: 'orders:@nowait,@set',
        log: log.app('app-1: 2.000 lệnh ghi/giây vào A1, không có bản sao'),
      },
      () => {
        s.clock = 't = 8 s';
        node('A1', { off: OFF.A + 147 + 1_150_000, note: '16.000 lệnh ghi mới' });
        say(['app-1: SET … → A1 → OK', 'danger'], ['16.000 lệnh ghi, 0 bản sao', 'danger'], ['app-2: slot 0–5460 timeout', 'danger']);
        s.hl = ['nodes', 'client'];
        tbl('Sau 8 giây phân vùng', ['phía', 'slot 0–5460'], [
          ['thiểu số (A1, app-1)', 'ghi OK, không bản sao'],
          ['đa số (app-2)', 'timeout'],
        ], [0], 'danger');
      },
    );
  } else {
    r.step(
      {
        title: noRep ? 't = 0: máy của C1 mất điện' : 't = 0: máy của A1 mất điện',
        note: (
          <>
            <p>
              {noRep ? 'C1' : 'A1'} chết đột ngột: không đóng kết nối, không kịp gửi gì. App gửi lệnh tới slot{' '}
              {noRep ? '10923–16383' : '0–5460'} thì chờ tới hết <code>ReadTimeout</code> 300 ms rồi lỗi <code>i/o timeout</code>. Các slot khác
              vẫn chạy bình thường.
            </p>
            {sc === 'lost' ? (
              <p>
                Điểm chí mạng: lệnh <code>SET order:1001</code> và <code>SET cart:9</code> vừa được A1 trả <code>OK</code> nhưng <b>chưa kịp</b>{' '}
                sang A2 (A2 còn ở offset 1.204.880). Khách đã thấy "đặt hàng thành công".
              </p>
            ) : (
              <p>Lúc này chưa ai "biết" {noRep ? 'C1' : 'A1'} chết. Các node khác chỉ thấy PING gửi đi mà không có PONG.</p>
            )}
          </>
        ),
        code: run('kill -9'),
        log: log.warn(noRep ? 'C1 10.0.0.13 không phản hồi' : 'A1 10.0.0.11 không phản hồi'),
      },
      () => {
        s.clock = 't = 0 s';
        if (sc === 'lost') {
          node('A1', { off: OFF.A + 294, st: 'down', note: '2 lệnh chưa sao chép' });
          s.links.A = 'cut';
          say(['SET cart:9 → A1 → OK', 'app'], ['A1 chết, A2 chưa nhận 2 lệnh', 'danger'], ['GET order:1001 → i/o timeout', 'danger']);
          tbl('Offset lúc A1 chết', ['node', 'offset', 'chênh'], [
            ['A1 (đã chết)', fmt(OFF.A + 294), ''],
            ['A2 (replica)', fmt(OFF.A), '294 byte = 2 lệnh'],
          ], [1], 'danger');
        } else if (noRep) {
          node('C1', { st: 'down', note: 'không trả PONG' });
          say(['GET user:42 → C1', 'app'], ['i/o timeout sau 300 ms', 'danger']);
        } else {
          node('A1', { st: 'down', note: 'không trả PONG' });
          if (sc === 'crash') node('A2', { off: OFF.A + 147 });
          s.links.A = 'cut';
          say(['SET order:1002 → A1', 'app'], ['i/o timeout sau 300 ms', 'danger']);
        }
        s.hl = ['nodes', 'client'];
        s.status = ['1/3 slot không trả lời', 'danger'];
      },
    );
  }

  const dead = noRep ? 'C1' : 'A1';
  const voters = noRep ? ['A1', 'B1'] : ['B1', 'C1'];
  r.step(
    {
      title: `t = 15 s: ${voters[0]} đánh dấu ${dead} là PFAIL`,
      note: (
        <>
          <p>
            Đã 15 giây (<code>cluster-node-timeout</code>) {voters[0]} không nhận được PONG từ {dead}. {voters[0]} đặt cờ <b>PFAIL</b> trong bảng của
            nó: <code>master,fail?</code>. Đây mới là ý kiến của một node: có thể chỉ đường mạng giữa {voters[0]} và {dead} bị lỗi.
          </p>
          <p>
            {voters[0]} kể chuyện này cho các node khác trong phần gossip của các gói PING tiếp theo. Gần như cùng lúc {voters[1]} cũng hết
            node-timeout và tự đặt PFAIL.
          </p>
          {sc === 'partition' && (
            <p className="muted">
              Toàn bộ 15 giây này A1 vẫn nhận ghi từ app-1: khoảng 30.000 lệnh. Đó là cái giá của việc chọn node-timeout 15 s.
            </p>
          )}
        </>
      ),
      code: run('CLUSTER NODES'),
      log: log.warn(`${voters[0]}: ${dead} PFAIL (không PONG > 15000 ms)`),
    },
    () => {
      s.clock = 't = 15 s';
      node(voters[0], { note: `thấy ${dead}: PFAIL` });
      node(voters[1], { note: `thấy ${dead}: PFAIL` });
      node(dead, { st: sc === 'partition' ? 'iso' : 'pfail' });
      if (sc === 'partition') node('A1', { off: OFF.A + 147 + 2_160_000, note: '30.000 lệnh không bản sao' });
      s.hl = ['nodes', 'term'];
      s.status = ['PFAIL: ý kiến riêng của từng node', 'kernel'];
      term(`redis-cli -p ${noRep ? 7000 : 7001} CLUSTER NODES | grep ${noRep ? 7002 : 7000}`, [
        { t: `${noRep ? 'e93b… 10.0.0.13:7002@17002' : 'a1f3… 10.0.0.11:7000@17000'} master,fail? - …385 …370 ${noRep ? 3 : 1} connected ${noRep ? '10923-16383' : '0-5460'}`, k: 'err' },
      ]);
    },
  );

  r.step(
    {
      title: `Đa số master đồng ý → ${dead} thành FAIL`,
      note: (
        <>
          <p>
            Khi một node gom đủ báo cáo PFAIL về {dead} từ <b>đa số master</b> (ở đây cần 2 trên 3 master: {voters.join(' và ')}), trong khoảng{' '}
            <code>2 × node-timeout</code>, nó nâng cờ lên <b>FAIL</b> và phát tin <code>FAIL</code> cho toàn cụm. Tin này đè lên mọi ý kiến khác:
            ai nhận được cũng đánh dấu {dead} là FAIL ngay.
          </p>
          <p className="muted">
            Vì cần đa số master, nếu cùng lúc mất 2 trên 3 master thì không bao giờ đạt FAIL và không replica nào được bầu. Đặt các master ở
            nhiều vùng sẵn sàng (AZ) khác nhau, và cụm lớn nên có đủ master để mất một AZ vẫn còn đa số.
          </p>
        </>
      ),
      log: log.warn(`FAIL message: ${dead} được đánh dấu FAIL trên toàn cụm`),
    },
    () => {
      s.clock = 't = 15,4 s';
      node(dead, { st: sc === 'partition' ? 'iso' : 'fail', note: sc === 'partition' ? 'phía đa số: FAIL' : 'cả cụm: FAIL' });
      node(voters[0], { note: `${dead}: FAIL (2/3)` });
      node(voters[1], { note: `${dead}: FAIL (2/3)` });
      s.hl = ['nodes'];
      s.status = [`${dead} FAIL: đa số đã đồng ý`, 'danger'];
      tbl('Phiếu báo hỏng', ['master', `thấy ${dead}`], [
        [voters[0], 'PFAIL'],
        [voters[1], 'PFAIL'],
        [dead, '(không tính)'],
        ['kết luận', `2/3 → FAIL`],
      ], [3], 'danger');
    },
  );

  if (noRep) {
    r.step(
      {
        title: 'Không có replica nào để bầu lên',
        note: (
          <>
            <p>
              Bình thường đây là lúc replica của C1 xin phiếu. Nhưng C2 đã chết từ thứ Hai. 5461 slot (10923–16383) giờ <b>không có master</b> nào
              phục vụ, và không có cơ chế nào tự lấp vào.
            </p>
            <p>
              Với <code>cluster-require-full-coverage yes</code> (mặc định), mỗi node thấy có slot không được phục vụ sẽ chuyển{' '}
              <code>cluster_state</code> sang <b>fail</b> và từ chối <b>mọi</b> lệnh, kể cả key nằm trên A1 và B1 đang khoẻ.
            </p>
          </>
        ),
        code: conf('cluster-require-full-coverage'),
        log: log.warn('cluster_state:fail · cluster_slots_fail:5461'),
      },
      () => {
        s.nodes.forEach((n, i) => {
          if (n.st === 'ok') s.nodes[i] = { ...n, st: 'refuse', note: 'từ chối mọi lệnh' };
        });
        s.hl = ['nodes', 'term'];
        s.status = ['CẢ CỤM ngừng phục vụ', 'danger'];
        term('redis-cli -p 7001 CLUSTER INFO | grep -E …', [
          { t: 'cluster_state:fail', k: 'err' },
          'cluster_slots_assigned:16384',
          'cluster_slots_ok:10922',
          { t: 'cluster_slots_fail:5461', k: 'err' },
          'cluster_current_epoch:6',
        ]);
      },
    );
    r.step(
      {
        title: 'App: key ở A1, B1 cũng lỗi CLUSTERDOWN',
        note: (
          <>
            <p>
              <code>SET order:1001</code> (slot 241, nằm trên A1 khoẻ mạnh) cũng nhận <code>-CLUSTERDOWN The cluster is down</code>. Mất 1/3 dữ
              liệu biến thành mất 100% dịch vụ. Lựa chọn mặc định này ưu tiên <b>nhất quán</b>: thà ngừng hẳn còn hơn để app chạy với một phần
              dữ liệu mà không biết.
            </p>
          </>
        ),
        log: log.warn('(error) CLUSTERDOWN The cluster is down'),
      },
      () => {
        say(['SET order:1001 → A1', 'app'], ['-CLUSTERDOWN The cluster is down', 'danger'], ['GET user:42 → C1: timeout', 'danger']);
        s.map = s.map.map(([a, b]) => [a, b, 'danger'] as [string, string, Tone]);
        s.hl = ['client'];
        tbl('Tác động', ['slot', 'trạng thái'], [
          ['0–5460 (A1)', 'CLUSTERDOWN'],
          ['5461–10922 (B1)', 'CLUSTERDOWN'],
          ['10923–16383 (C1)', 'không ai phục vụ'],
        ], [0, 1], 'danger');
      },
    );
    r.step(
      {
        title: 'Nếu đặt cluster-require-full-coverage no',
        note: (
          <>
            <p>
              Với <code>no</code>, A1 và B1 tiếp tục phục vụ slot của mình; chỉ key rơi vào 10923–16383 bị từ chối với{' '}
              <code>-CLUSTERDOWN Hash slot not served</code>. Phù hợp khi Redis là <b>cache</b>: mất 1/3 cache thì DB gánh thêm, còn hơn mất cả.
            </p>
            <p>
              Không phù hợp khi các key liên quan nhau (đơn hàng ở A1, tồn kho ở C1): app có thể làm được nửa nghiệp vụ.{' '}
              <code>cluster-allow-reads-when-down yes</code> là phương án ở giữa: cho đọc, cấm ghi khi cụm ở trạng thái fail.
            </p>
          </>
        ),
        code: conf('cluster-require-full-coverage', 'cluster-allow-reads-when-down'),
        log: log.os('CONFIG SET cluster-require-full-coverage no (trên mọi node)'),
      },
      () => {
        s.nodes.forEach((n, i) => {
          if (n.st === 'refuse') s.nodes[i] = { ...n, st: 'ok', note: n.role === 'master' ? 'phục vụ slot của mình' : '' };
        });
        s.map = [
          ['0–5460', 'A1 :7000', 'ok'],
          ['5461–10922', 'B1 :7001', 'ok'],
          ['10923–16383', '(không ai)', 'danger'],
        ];
        say(['SET order:1001 → A1 → OK', 'ok'], ['GET user:42 →', 'app'], ['-CLUSTERDOWN Hash slot not served', 'danger']);
        s.hl = ['client', 'nodes'];
        s.status = ['2/3 slot chạy, 1/3 lỗi', 'kernel'];
        tbl('full-coverage', ['giá trị', 'mất 1 dải slot'], [
          ['yes (mặc định)', 'cả cụm CLUSTERDOWN'],
          ['no', 'chỉ dải đó lỗi'],
        ], [1], 'kernel');
      },
    );
    r.step(
      {
        title: 'Khôi phục: bật lại C1 từ AOF, rồi bổ sung replica',
        note: (
          <>
            <p>
              Nếu đĩa còn: khởi động lại C1. Nó đọc <code>nodes-7002.conf</code> (biết mình giữ slot nào, epoch bao nhiêu) và AOF (dữ liệu tới
              tối đa ~1 giây trước khi chết với <code>appendfsync everysec</code>), rồi tham gia lại cụm. Cờ FAIL được xoá, cụm về{' '}
              <code>ok</code>.
            </p>
            <p>
              Nếu đĩa mất: 5461 slot đó mất dữ liệu. Phải gán slot cho node mới (<code>redis-cli --cluster fix</code>) để cụm chạy lại, với dữ
              liệu rỗng hoặc nạp từ backup RDB.
            </p>
          </>
        ),
        code: conf('appendonly yes', 'appendfsync'),
        log: log.ok('C1 khởi động lại, nạp AOF 2,1 GB trong 38 s · cluster_state:ok'),
      },
      () => {
        s.clock = 't = 9 phút';
        s.nodes.forEach((n, i) => {
          if (!n.dim) s.nodes[i] = { ...n, note: '' };
        });
        node('C1', { st: 'ok', note: 'nạp AOF, vào lại cụm' });
        s.map = [
          ['0–5460', 'A1 :7000', 'app'],
          ['5461–10922', 'B1 :7001', 'app'],
          ['10923–16383', 'C1 :7002', 'app'],
        ];
        say(['GET user:42 → C1 → "…"', 'ok']);
        s.hl = ['nodes'];
        s.status = ['cụm hồi phục sau 9 phút', 'ok'];
        term('redis-cli --cluster check 10.0.0.12:7001', [
          '10.0.0.13:7002 (e93b…) -> 412803 keys | 5461 slots | 0 slaves.',
          { t: '[OK] All 16384 slots covered.', k: 'ok' },
        ]);
      },
    );
    r.step(
      {
        title: 'Phòng ngừa: master nào cũng phải có replica',
        note: (
          <>
            <p>
              Sự cố bắt đầu từ thứ Hai, không phải hôm nay. Ba lớp phòng ngừa:
            </p>
            <ul>
              <li>
                Cảnh báo khi một master có <code>connected_slaves:0</code>, hoặc <code>redis-cli --cluster check</code> báo "0 slaves".
              </li>
              <li>
                Giữ một replica dự phòng (vd A1 có 2 replica). Với <code>cluster-migration-barrier 1</code>, khi C1 mồ côi, một replica thừa của
                A1 tự <b>chuyển sang</b> làm replica của C1 (replica migration).
              </li>
              <li>Đặt master và replica của nó ở khác máy, khác AZ.</li>
            </ul>
          </>
        ),
        code: conf('cluster-migration-barrier'),
        log: log.ok('alert: redis_connected_slaves == 0 for 5m'),
      },
      () => {
        node('C2', { st: 'ok', note: 'replica mới', dim: false, off: OFF.C });
        s.links.C = 'ok';
        node('C1', { note: '' });
        s.hl = ['nodes'];
        s.status = ['mọi master có ≥1 replica', 'ok'];
        tbl('Phòng ngừa', ['việc', 'tác dụng'], [
          ['alert connected_slaves=0', 'phát hiện từ thứ Hai'],
          ['replica dự phòng + barrier', 'tự vá master mồ côi'],
          ['master/replica khác AZ', 'không chết cùng nhau'],
        ], [], 'ok');
      },
    );
  } else {
    const rep = 'A2';
    r.step(
      {
        title: 'A2 thấy master FAIL, chờ một nhịp rồi ứng cử',
        note: (
          <>
            <p>
              Replica nhận tin master FAIL thì không lên ngay. Nó chờ <code>500 ms + ngẫu nhiên 0–500 ms + rank × 1000 ms</code>. <b>Rank</b> là thứ
              hạng theo offset: replica có offset <b>mới nhất</b> có rank 0 và ứng cử sớm nhất. Nhờ vậy khi master có nhiều replica, replica ít mất
              dữ liệu nhất thường thắng.
            </p>
            <p className="muted">
              Replica mất liên lạc với master quá lâu (hơn <code>node-timeout × cluster-replica-validity-factor</code>, ở đây 150 s) bị coi là dữ
              liệu quá cũ và không được ứng cử.
            </p>
          </>
        ),
        code: conf('cluster-replica-validity-factor'),
        log: log.os(`A2: rank 0 (offset ${fmt(sc === 'lost' ? OFF.A : OFF.A + 147)}), chờ 740 ms`),
      },
      () => {
        s.clock = 't = 15,7 s';
        node(rep, { st: 'vote', note: 'rank 0, chờ 740 ms' });
        s.hl = ['nodes'];
        s.status = ['replica có offset mới nhất đi trước', 'kernel'];
        tbl('Thời gian chờ trước khi ứng cử', ['phần', 'ms'], [
          ['cố định', '500'],
          ['ngẫu nhiên 0–500', '240'],
          ['rank 0 × 1000', '0'],
          ['tổng', '740'],
        ], [3], 'kernel');
      },
    );
    r.step(
      {
        title: 'Tăng currentEpoch 6 → 7 và xin phiếu các master',
        note: (
          <>
            <p>
              A2 tăng <code>currentEpoch</code> của cụm từ 6 lên 7 rồi gửi <code>FAILOVER_AUTH_REQUEST</code> tới mọi master. Một master cho phiếu
              nếu: master cũ của A2 đúng là đang FAIL, và nó chưa bỏ phiếu cho replica nào của A1 trong <code>2 × node-timeout</code> gần đây. Mỗi
              master chỉ bỏ một phiếu cho mỗi epoch.
            </p>
            <p>
              Epoch đóng vai như số nhiệm kỳ trong <a href="#/lesson/raft">Raft</a>: con số lớn hơn thắng. Cần đa số master (2/3); B1 và C1 đều đồng
              ý.
            </p>
          </>
        ),
        log: log.net('A2 → FAILOVER_AUTH_REQUEST epoch 7 · B1 ACK · C1 ACK'),
      },
      () => {
        s.clock = 't = 16,1 s';
        node(rep, { note: 'epoch 7: xin phiếu' });
        node('B1', { st: 'ok', note: 'bỏ phiếu cho A2' });
        node('C1', { st: 'ok', note: 'bỏ phiếu cho A2' });
        s.hl = ['nodes'];
        s.status = ['2/3 phiếu: đủ đa số', 'ok'];
        tbl('Bầu chọn epoch 7', ['master', 'phiếu'], [
          ['B1', 'đồng ý'],
          ['C1', 'đồng ý'],
          [sc === 'partition' ? 'A1 (cô lập)' : 'A1 (chết)', 'không tham gia'],
        ], [0, 1], 'ok');
      },
    );
    r.step(
      {
        title: 'A2 thành master, nhận slot 0–5460',
        note: (
          <>
            <p>
              Đủ phiếu, A2 đặt <code>configEpoch = 7</code>, tự nâng mình thành master và nhận slot 0–5460. Nó phát PONG cho mọi node; ai thấy
              "slot 0–5460 thuộc A2 với epoch 7 &gt; epoch 1 của A1" thì cập nhật bảng. Từ lúc A1 chết tới đây là khoảng{' '}
              <b>16 giây</b>, gần như toàn bộ là chờ node-timeout.
            </p>
          </>
        ),
        code: run('ROLE'),
        log: log.ok('A2 promoted: master, configEpoch 7, slots 0-5460'),
      },
      () => {
        s.clock = 't = 16,2 s';
        node(rep, { role: 'master', st: 'new', slots: '0–5460', epoch: 7, note: 'master mới' });
        node('B1', { note: '' });
        node('C1', { note: '' });
        s.hl = ['nodes', 'term'];
        s.status = ['slot 0–5460 có master trở lại', 'ok'];
        term('redis-cli -p 7003 ROLE', ['1) "master"', `2) (integer) ${s.nodes[3].off}`, '3) (empty array)']);
      },
    );
    r.step(
      {
        title: 'Client nhận MOVED, cập nhật bản đồ slot',
        note: (
          <>
            <p>
              Bản đồ slot trong app vẫn ghi "0–5460 → A1". Lệnh tới A1 tiếp tục timeout; client đánh dấu kết nối hỏng và hỏi lại{' '}
              <code>CLUSTER SLOTS</code> ở node khác. Nếu nó gửi nhầm tới B1, B1 trả <code>-MOVED 241 10.0.0.14:7003</code>: client sửa bản đồ và
              gửi lại tới A2. Từ đây mọi lệnh slot 0–5460 đi thẳng tới A2.
            </p>
            <p className="muted">
              Lệnh lỗi trong 16 giây vừa qua thì app phải tự xử lý: thử lại có giới hạn, hoặc đưa vào outbox. Đừng thử lại vô hạn: 16 giây × hàng
              nghìn request là một cơn bão.
            </p>
          </>
        ),
        code: 'orders:@topo,@moved,@retry',
        log: log.net('B1 → -MOVED 241 10.0.0.14:7003 · client refresh CLUSTER SLOTS'),
      },
      () => {
        s.map = [
          ['0–5460', 'A2 :7003', 'ok'],
          ['5461–10922', 'B1 :7001', 'app'],
          ['10923–16383', 'C1 :7002', 'app'],
        ];
        if (sc === 'partition') {
          say(['app-2: SET order:2002 → B1', 'app'], ['← -MOVED 241 10.0.0.14:7003', 'kernel'], ['app-2: → A2 → OK', 'ok']);
        } else {
          say(['SET order:1002 → B1', 'app'], ['← -MOVED 241 10.0.0.14:7003', 'kernel'], ['→ A2 → OK', 'ok']);
        }
        s.hl = ['client'];
        s.status = ['client đã theo master mới', 'ok'];
      },
    );

    if (sc === 'partition') {
      r.step(
        {
          title: 'Hai master cho cùng một dải slot',
          note: (
            <>
              <p>
                Đây là khoảnh khắc nguy hiểm nhất: phía đa số có A2 (epoch 7) nhận ghi từ app-2, phía thiểu số A1 (epoch 1) vẫn nhận ghi từ app-1.
                Hai bản dữ liệu khác nhau cho cùng một key. Đây là <b>split brain</b> ngắn hạn.
              </p>
              <p>
                Redis Cluster giới hạn nó bằng một quy tắc: master không liên lạc được với đa số master trong node-timeout thì tự chuyển sang
                trạng thái fail và <b>ngừng nhận ghi</b>.
              </p>
            </>
          ),
          log: log.warn('split brain: A1 (epoch 1) và A2 (epoch 7) cùng nhận ghi slot 0–5460'),
        },
        () => {
          s.hl = ['nodes'];
          s.status = ['2 master cho slot 0–5460', 'danger'];
          tbl('Cùng key, hai sự thật', ['key', 'trên A1', 'trên A2'], [
            ['order:2001', 'PAID', '(không có)'],
            ['points:u42', '1.500', '2.000'],
          ], [0, 1], 'danger');
        },
      );
      r.step(
        {
          title: 'A1 hết node-timeout không thấy đa số: tự từ chối ghi',
          note: (
            <>
              <p>
                Cũng khoảng mốc 15 giây, A1 nhận ra nó không nói chuyện được với master nào khác. Nó đặt <code>cluster_state:fail</code> và trả{' '}
                <code>-CLUSTERDOWN The cluster is down</code> cho app-1. Nhưng khoảng 30.000 lệnh ghi đã nhận trong 15 giây trước đó vẫn chỉ nằm
                trên A1.
              </p>
            </>
          ),
          log: log.warn('A1: cluster_state:fail → -CLUSTERDOWN The cluster is down'),
        },
        () => {
          node('A1', { st: 'refuse', note: '-CLUSTERDOWN' });
          say(['app-1: SET … → A1', 'app'], ['-CLUSTERDOWN The cluster is down', 'danger'], ['app-2: → A2 → OK', 'ok']);
          s.hl = ['nodes', 'client'];
          s.status = ['A1 ngừng ghi, nhưng đã muộn 15 s', 'kernel'];
        },
      );
    }

    if (sc === 'lost' || sc === 'wait' || sc === 'partition') {
      r.step(
        {
          title:
            sc === 'wait' ? 'GET order:1001 trên A2: vẫn còn' : sc === 'lost' ? 'GET order:1001 trên A2: (nil)' : 'Mạng hồi phục: A1 về làm replica',
          note:
            sc === 'wait' ? (
              <>
                <p>
                  Vì WAIT đã trả 1 trước khi báo khách, đơn chắc chắn nằm trên A2. Failover xong, <code>GET order:1001</code> trả về đúng dữ liệu.
                  Mất 16 giây không ghi được, nhưng <b>không mất</b> đơn nào đã báo thành công.
                </p>
              </>
            ) : sc === 'lost' ? (
              <>
                <p>
                  A2 lên master với offset 1.204.880, thiếu đúng 2 lệnh cuối. Khách mở "Đơn của tôi": <code>(nil)</code>. Không có lỗi nào được
                  ghi ra; dữ liệu đã được xác nhận <code>OK</code> rồi biến mất.
                </p>
                <p>
                  Đây không phải bug, mà là đánh đổi có ghi trong tài liệu Redis: Redis Cluster <b>không đảm bảo strong consistency</b>. Replication
                  bất đồng bộ đổi lấy độ trễ thấp.
                </p>
              </>
            ) : (
              <>
                <p>
                  Switch được thay. A1 thấy A2 giữ slot 0–5460 với epoch 7 &gt; 1, nên tự hạ xuống làm <b>replica của A2</b> và đồng bộ lại. 30.000
                  lệnh ghi của app-1 bị bỏ: A1 xoá dữ liệu của mình và nhận bản của A2.
                </p>
              </>
            ),
          log:
            sc === 'wait'
              ? log.ok('GET order:1001 → {"total":420000}')
              : sc === 'lost'
                ? log.warn('GET order:1001 → (nil) · GET cart:9 → (nil)')
                : log.warn('A1 → replica of A2 · FULLRESYNC · 30.000 lệnh ghi bị bỏ'),
        },
        () => {
          if (sc === 'partition') {
            s.part = false;
            s.clock = 't = 4 phút';
            node('A1', { role: 'replica', of: 'A2', st: 'sync', slots: '', epoch: 7, off: OFF.A + 147, note: 'bỏ 30.000 lệnh' });
            s.links.A = 'ok';
            say(['app-1 hỏi lại order:2001', 'app'], ['→ A2 → (nil)', 'danger']);
            term('redis-cli -p 7000 ROLE', ['1) "slave"', '2) "10.0.0.14"', '3) (integer) 7003', '4) "sync"']);
          } else {
            say(sc === 'wait' ? ['GET order:1001 → A2', 'app'] : ['GET order:1001 → A2', 'app'], sc === 'wait' ? ['→ {"total":420000}', 'ok'] : ['→ (nil)', 'danger']);
            term('redis-cli -c -p 7003 GET order:1001', [sc === 'wait' ? { t: '"{\\"total\\":420000}"', k: 'ok' } : { t: '(nil)', k: 'err' }]);
          }
          s.hl = ['client', 'term'];
          s.status = sc === 'wait' ? ['đơn đã báo thành công vẫn còn', 'ok'] : ['write đã ACK bị mất', 'danger'];
        },
      );
    }

    if (sc !== 'partition') {
      r.step(
        {
          title: 'A1 sống lại: thành replica của A2',
          note: (
            <>
              <p>
                Máy A1 được bật lại. A1 đọc <code>nodes-7000.conf</code>, thấy mình từng là master slot 0–5460 với epoch 1, nhưng cụm báo A2 giữ
                slot đó với epoch 7. Epoch lớn hơn thắng: A1 tự hạ xuống <b>replica của A2</b>.
              </p>
              {sc === 'lost' ? (
                <p>
                  A1 có 2 lệnh mà A2 không có. Nó xin <code>PSYNC</code> từ offset 1.205.175, vượt quá lịch sử A2 kế thừa từ A1 (tới 1.204.880),
                  nên A2 bắt buộc <b>FULLRESYNC</b>: A1 xoá toàn bộ, nạp lại RDB từ A2. Hai lệnh đó mất vĩnh viễn, kể cả khi A1 vẫn còn AOF.
                </p>
              ) : (
                <p>
                  Offset của A1 không vượt A2, nên A1 nối lại bằng <code>PSYNC</code> một phần, chỉ nhận phần dữ liệu còn thiếu trong{' '}
                  <code>repl-backlog</code>. Cụm lại đủ 3 master + 3 replica.
                </p>
              )}
            </>
          ),
          code: conf('repl-backlog-size'),
          log: sc === 'lost' ? log.warn('A1: PSYNC từ 1.205.175 bị từ chối → FULLRESYNC, 2 lệnh mất vĩnh viễn') : log.ok('A1 → replica of A2 · PSYNC +CONTINUE'),
        },
        () => {
          s.clock = 't = 6 phút';
          node('A1', { role: 'replica', of: 'A2', st: 'sync', slots: '', epoch: 7, off: sc === 'lost' ? OFF.A : OFF.A + 147, note: sc === 'lost' ? 'FULLRESYNC' : 'PSYNC' });
          s.links.A = 'ok';
          s.hl = ['nodes'];
          s.status = ['đủ 3 master + 3 replica', 'ok'];
          term('redis-cli -p 7000 ROLE', ['1) "slave"', '2) "10.0.0.14"', '3) (integer) 7003', '4) "connected"']);
        },
      );
    }

    if (sc === 'lost' || sc === 'partition') {
      r.step(
        {
          title: sc === 'lost' ? 'Giảm rủi ro: WAIT và min-replicas-to-write' : 'Thu hẹp cửa sổ: min-replicas-to-write',
          note:
            sc === 'lost' ? (
              <>
                <p>Không có cách nào biến Redis thành hệ thống không bao giờ mất write, nhưng có hai núm vặn:</p>
                <ul>
                  <li>
                    <code>WAIT 1 100</code> sau lệnh ghi quan trọng: chỉ báo thành công khi đã có bản sao. Thêm ~1 vòng mạng. Xem kịch bản{' '}
                    <b>Dùng WAIT</b>.
                  </li>
                  <li>
                    <code>min-replicas-to-write 1</code> + <code>min-replicas-max-lag 5</code>: master từ chối ghi (
                    <code>-NOREPLICAS Not enough good replicas to write.</code>) khi không có replica nào ACK trong 5 giây. Chặn trường hợp
                    replica chết lâu mà master vẫn nhận ghi một mình.
                  </li>
                </ul>
              </>
            ) : (
              <>
                <p>
                  Với <code>min-replicas-to-write 1</code> và <code>min-replicas-max-lag 5</code>: A1 không nhận ACK từ A2 quá 5 giây thì trả{' '}
                  <code>-NOREPLICAS Not enough good replicas to write.</code> Cửa sổ ghi mất dữ liệu thu từ ~15 giây xuống ~5–6 giây.
                </p>
                <p>
                  Cái giá: nếu A2 chết thật (không phải phân vùng), A1 cũng ngừng nhận ghi dù vẫn khoẻ. Vì vậy thường đi kèm <b>2 replica mỗi
                  master</b> để mất một replica vẫn ghi được. Giảm <code>cluster-node-timeout</code> (vd 5000) cũng thu hẹp cửa sổ nhưng dễ failover
                  nhầm khi mạng chập chờn hay fork lâu.
                </p>
              </>
            ),
          code: conf('min-replicas-to-write', 'min-replicas-max-lag'),
          log: log.os('CONFIG SET min-replicas-to-write 1 · min-replicas-max-lag 5'),
        },
        () => {
          s.hl = ['nodes'];
          s.status = ['giảm rủi ro, không xoá được rủi ro', 'kernel'];
          if (sc === 'lost') {
            tbl('Núm vặn', ['cách', 'được', 'mất'], [
              ['WAIT 1 100', 'có bản sao rồi mới báo', '+~1 RTT'],
              ['min-replicas-to-write 1', 'không ghi khi mất replica', 'kém sẵn sàng'],
              ['AOF everysec', 'sống lại không mất sạch', 'không cứu failover'],
            ], [0], 'kernel');
          } else {
            tbl('Cửa sổ mất dữ liệu khi bị cô lập', ['cấu hình', 'A1 còn nhận ghi'], [
              ['mặc định', '~15 s (node-timeout)'],
              ['min-replicas-max-lag 5', '~5–6 s'],
              ['node-timeout 5000', '~5 s, dễ failover nhầm'],
            ], [1], 'kernel');
          }
        },
      );
    }

    if (sc === 'wait') {
      r.step(
        {
          title: 'Khi WAIT trả 0: app phải quyết định',
          note: (
            <>
              <p>
                Nếu replica chậm hoặc vừa chết, WAIT hết 100 ms và trả <code>0</code>. Lệnh SET <b>không bị huỷ</b>: dữ liệu vẫn nằm trên master,
                chỉ là chưa có bản sao. WAIT không phải transaction, không rollback.
              </p>
              <p>
                Phương án hợp lý: báo khách "đang xử lý", ghi sự kiện vào outbox/DB để đối soát, hoặc thử lại idempotent. Đừng báo thành công chắc
                chắn, cũng đừng báo thất bại (vì có thể dữ liệu vẫn còn).
              </p>
              <p className="muted">
                WAIT cũng không biến Redis thành hệ thống nhất quán mạnh: với 2 replica và <code>WAIT 1</code>, failover vẫn có thể chọn replica
                chưa nhận lệnh (thường không, vì replica offset mới nhất được ưu tiên). Dữ liệu không được phép mất thì nguồn sự thật nên là DB có
                commit đồng bộ.
              </p>
            </>
          ),
          code: 'orders:@check,@retry',
          log: log.warn('WAIT 1 100 → (integer) 0 · trả 202 "đang xử lý"'),
        },
        () => {
          say(['SET order:1003 → A2 → OK', 'app'], ['WAIT 1 100 → 0 (hết 100 ms)', 'danger'], ['→ 202: đang xử lý, đối soát', 'kernel']);
          s.hl = ['client'];
          s.status = ['WAIT là thông tin, không phải rollback', 'kernel'];
          tbl('Kết quả WAIT', ['trả về', 'nghĩa là', 'làm gì'], [
            ['1', 'đã có bản sao', 'báo thành công'],
            ['0', 'chỉ có trên master', 'đang xử lý + đối soát'],
            ['lỗi', 'không rõ đã ghi chưa', 'thử lại idempotent'],
          ], [1], 'kernel');
        },
      );
    }
  }

  /* ---------- Tổng kết ---------- */
  const sum: Record<Scenario, string> = {
    crash:
      'Master chết → 15 s node-timeout → PFAIL → đa số master xác nhận FAIL → replica offset mới nhất xin phiếu với epoch mới → lên master → client nhận MOVED. Gần như toàn bộ 16 s là node-timeout.',
    lost: 'Replication bất đồng bộ: lệnh đã trả OK nhưng chưa sang replica sẽ mất khi failover, và master cũ quay lại cũng phải FULLRESYNC, bỏ chúng.',
    wait: 'WAIT 1 100 chỉ báo thành công khi đã có bản sao; failover không mất đơn đó. WAIT trả 0 thì dữ liệu vẫn trên master: app phải xử lý trạng thái "chưa chắc".',
    noreplica:
      'Master không có replica chết → không ai thay → với cluster-require-full-coverage yes cả cụm trả CLUSTERDOWN. Cảnh báo connected_slaves:0 và replica migration chặn được từ sớm.',
    partition:
      'Master ở phía thiểu số vẫn nhận ghi tới hết node-timeout, sau đó tự ngừng; mọi lệnh ghi trong cửa sổ đó bị bỏ khi mạng hồi phục. min-replicas-to-write thu hẹp cửa sổ.',
  };
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>{sum[sc]}</p>
          <p>
            Thử đổi <b>Kịch bản</b> trong Thử nghiệm để xem các trường hợp còn lại. Liên quan: <a href="#/lesson/replication">Replication</a>,{' '}
            <a href="#/lesson/quorum-replication">Quorum</a>, <a href="#/lesson/redis-cluster-hotkey">Hot key & big key</a>.
          </p>
        </>
      ),
      log: log.ok(sc === 'noreplica' ? 'postmortem: alert replica, replica dự phòng' : 'postmortem: đo thời gian failover, WAIT cho dữ liệu quan trọng'),
    },
    () => {
      s.hl = [];
      tbl('Mốc thời gian (node-timeout 15 s)', ['mốc', 'sự kiện'], [
        ['0 s', 'master chết / bị cô lập'],
        ['15 s', 'PFAIL'],
        ['~15,4 s', 'FAIL (đa số master)'],
        ['~16 s', noRep ? 'không ai thay: CLUSTERDOWN' : 'replica lên master'],
      ], [3], noRep ? 'danger' : 'ok');
      if (s.status[1] !== 'danger') s.status = [noRep ? 'cụm đã hồi phục' : 'failover xong', 'ok'];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const COL_X = [12, 220, 428];
const NW = 196;
const NH = 118;
const ROW_Y = [12, 160];

const ST: Record<NState, [string, Tone]> = {
  ok: ['OK', 'ok'],
  pfail: ['PFAIL', 'kernel'],
  fail: ['FAIL', 'danger'],
  down: ['chết', 'danger'],
  vote: ['ứng cử', 'kernel'],
  new: ['master mới', 'ok'],
  iso: ['cô lập', 'danger'],
  refuse: ['từ chối', 'danger'],
  sync: ['đồng bộ', 'net'],
};

const TERM_COLOR: Record<string, string> = {
  cmd: 'var(--c-app)',
  err: 'var(--c-danger)',
  ok: 'var(--c-ok)',
  dim: 'var(--muted)',
};

function NodeBox({ n, x, y, active }: { n: Node; x: number; y: number; active: boolean }) {
  const [txt, tone] = ST[n.st];
  const pw = textWidth(txt) + 14;
  const boxTone: Tone = n.st === 'ok' || n.st === 'sync' ? (n.role === 'master' ? 'app' : 'net') : tone;
  return (
    <Box
      x={x}
      y={y}
      w={NW}
      h={NH}
      title={`${n.name} · ${n.role}`}
      sub={n.role === 'master' ? `:${n.port} · ${n.slots}` : `:${n.port} · sao chép ${n.of}`}
      tone={boxTone}
      active={active && !n.dim}
      dim={n.dim}
      dashed={n.dim}
    >
      <Label x={12} y={62} size={12} mono>
        {n.dim ? 'offset —' : `offset ${fmt(n.off)}`}
      </Label>
      <Label x={12} y={82} size={12} mono tone="muted">
        {`epoch ${n.epoch}`}
      </Label>
      <Pill x={NW - 8 - pw} y={68} text={txt} tone={tone} solid={n.st !== 'ok'} />
      <Label x={12} y={106} size={12} tone={n.st === 'ok' ? 'muted' : tone}>
        {n.note}
      </Label>
    </Box>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const h = (k: string) => s.hl.includes(k);
  const groups: ('A' | 'B' | 'C')[] = ['A', 'B', 'C'];
  return (
    <Stage label="Redis Cluster failover">
      {groups.map((g, i) => {
        const st = s.links[g];
        const cx = COL_X[i] + NW / 2;
        return (
          <Wire
            key={g}
            from={[cx, ROW_Y[0] + NH + 2]}
            to={[cx, ROW_Y[1] - 2]}
            tone={st === 'ok' ? 'net' : st === 'lag' ? 'kernel' : 'danger'}
            dashed={st !== 'ok'}
            label={st === 'ok' ? 'async' : st === 'lag' ? 'đang gửi' : 'đứt'}
          />
        );
      })}
      {s.nodes.map((n, i) => (
        <NodeBox key={n.name} n={n} x={COL_X[i % 3]} y={ROW_Y[i < 3 ? 0 : 1]} active={h('nodes')} />
      ))}
      {s.part && (
        <g className="tone-danger">
          <path d="M 216 4 L 216 146 L 4 146" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 3, strokeDasharray: '8 6' }} />
        </g>
      )}

      <Box x={640} y={12} w={308} h={266} title="app · cluster client" sub="bản đồ slot (CLUSTER SLOTS)" tone="app" active={h('client')}>
        <Pill x={300 - 8 - (textWidth(s.clock) + 14)} y={10} text={s.clock} tone={s.status[1] === 'danger' ? 'danger' : 'muted'} />
        {s.map.map(([range, owner, tone], i) => (
          <g key={range}>
            <Label x={14} y={66 + i * 22} size={12} mono>
              {range}
            </Label>
            <Label x={130} y={66 + i * 22} size={12} mono tone={tone}>
              {`→ ${owner}`}
            </Label>
          </g>
        ))}
        <line x1={12} x2={296} y1={140} y2={140} style={{ stroke: 'var(--line-2)' }} />
        {s.lines.map(([t, tone], i) => (
          <Label key={i} x={14} y={162 + i * 22} size={12} mono tone={tone}>
            {t}
          </Label>
        ))}
        <Label x={14} y={250} size={14} tone={s.status[1]}>
          {s.status[0]}
        </Label>
      </Box>

      <Html x={12} y={290} w={560} h={238}>
        <div
          style={{
            height: '100%',
            border: `1.5px solid ${h('term') ? 'var(--c-app)' : 'var(--line-2)'}`,
            borderRadius: 10,
            background: 'var(--panel-2)',
            padding: '6px 10px',
            fontFamily: 'var(--mono)',
            fontSize: 11,
            lineHeight: 1.45,
            whiteSpace: 'pre',
            overflow: 'hidden',
          }}
        >
          <div style={{ fontFamily: 'var(--hand)', fontSize: 14, color: 'var(--muted)', lineHeight: 1.3 }}>terminal · redis-cli</div>
          {s.term.length === 0 ? (
            <div style={{ color: 'var(--muted)' }}>$ _</div>
          ) : (
            s.term.map((l, i) => (
              <div key={i} style={{ color: l.k ? TERM_COLOR[l.k] : undefined }}>
                {l.t}
              </div>
            ))
          )}
        </div>
      </Html>

      <Html x={586} y={290} w={362} h={238}>
        {s.tbl.head.length > 0 ? <MiniTable title={s.tbl.title} head={s.tbl.head} rows={s.tbl.rows} highlight={s.tbl.hl} tone={s.tbl.tone} /> : <div />}
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần hiểu failover của Redis Cluster?</h2>
      <p>
        Redis Cluster thường được giới thiệu là "tự chịu lỗi": master chết thì replica lên thay. Đúng, nhưng có ba điều ít ai nói: nó mất khoảng{' '}
        <b>node-timeout + 1 giây</b> mới xong, trong thời gian đó một phần slot không ghi được; lệnh ghi đã trả OK có thể <b>mất</b>; và một master
        không có replica có thể làm <b>cả cụm</b> ngừng phục vụ.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          <b>Gossip</b>: mọi node PING/PONG qua cluster bus (cổng +10000). Không PONG quá <code>cluster-node-timeout</code> → người hỏi đặt cờ{' '}
          <b>PFAIL</b>.
        </li>
        <li>
          <b>FAIL</b>: khi đa số master báo PFAIL về cùng một node (trong 2 × node-timeout), cờ thành FAIL và được phát cho cả cụm.
        </li>
        <li>
          <b>Bầu chọn</b>: replica chờ <code>500 + random(0–500) + rank × 1000</code> ms (rank 0 = offset mới nhất), tăng{' '}
          <code>currentEpoch</code>, xin phiếu. Cần đa số master đồng ý; mỗi master một phiếu mỗi epoch.
        </li>
        <li>
          <b>Lên master</b>: replica thắng nhận <code>configEpoch</code> mới, nhận slot của master cũ. Epoch lớn hơn thắng khi có xung đột.
        </li>
        <li>
          <b>Client</b>: lệnh tới master cũ timeout; client đọc lại <code>CLUSTER SLOTS</code> hoặc nhận <code>-MOVED slot ip:port</code> rồi đi
          tới master mới.
        </li>
      </ol>

      <h2>Mất dữ liệu ở đâu</h2>
      <table>
        <thead>
          <tr>
            <th>Tình huống</th>
            <th>Mất gì</th>
            <th>Giảm bằng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Master chết khi replica còn chậm</td>
            <td>Các lệnh đã OK nhưng chưa sang replica (thường vài ms)</td>
            <td>
              <code>WAIT 1 100</code> cho lệnh quan trọng
            </td>
          </tr>
          <tr>
            <td>Master bị cô lập ở phía thiểu số</td>
            <td>Mọi lệnh ghi trong ~node-timeout</td>
            <td>
              <code>min-replicas-to-write</code> + <code>min-replicas-max-lag</code>
            </td>
          </tr>
          <tr>
            <td>Master không có replica chết hẳn</td>
            <td>Cả dải slot (nếu mất đĩa); cả cụm dừng nếu full-coverage yes</td>
            <td>alert replica, replica migration, AOF + backup</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp / hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Có replica là không mất dữ liệu"</b>: sai, vì replication bất đồng bộ.
        </li>
        <li>
          <b>Gửi WAIT tới node ngẫu nhiên</b>: WAIT chỉ tính lệnh ghi trên cùng kết nối, cùng master. Trong cluster phải gửi tới master giữ key.
        </li>
        <li>
          <b>Coi WAIT trả 0 là ghi thất bại</b>: dữ liệu vẫn trên master; WAIT không rollback.
        </li>
        <li>
          <b>node-timeout quá thấp</b> (vd 1000 ms): một lần fork <code>BGSAVE</code> trên instance lớn hay mạng chập chờn đủ gây failover nhầm,
          và replica phải đồng bộ lại.
        </li>
        <li>
          <b>Master và replica cùng máy / cùng AZ</b>: chết cùng nhau, failover vô ích.
        </li>
        <li>
          <b>Thử lại vô hạn trong lúc failover</b>: 16 giây retry dồn lại thành cơn bão khi master mới vừa lên.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          Bảo trì có kế hoạch dùng <code>CLUSTER FAILOVER</code> chạy trên replica: master ngừng nhận ghi, chờ replica bắt kịp offset rồi mới đổi
          vai, không mất lệnh nào. <code>FORCE</code> và <code>TAKEOVER</code> bỏ bớt các bước an toàn, chỉ dùng khi master đã chết.
        </li>
        <li>
          Dịch vụ quản lý (ElastiCache, Memorystore, Azure Cache) dùng đúng cơ chế này; thời gian failover công bố thường là vài chục giây.
        </li>
        <li>
          Redis dùng làm cache thì mất vài lệnh ghi là chấp nhận được. Dữ liệu tiền, đơn hàng thì nguồn sự thật nên là DB commit đồng bộ, Redis
          chỉ là bản sao để đọc nhanh.
        </li>
        <li>
          Liên quan: <a href="#/lesson/redis-cluster-slots">Slot & MOVED</a>, <a href="#/lesson/redis-cluster-resharding">Resharding</a>,{' '}
          <a href="#/lesson/replication">Replication</a>, <a href="#/lesson/raft">Raft</a>, <a href="#/lesson/cap-consistency">CAP</a>.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Tạo cụm 6 node trên máy (Redis 7, thư mục utils/create-cluster)
./create-cluster start && ./create-cluster create
redis-cli -p 30001 CLUSTER NODES
# Giết master, đo thời gian tới khi replica lên
redis-cli -p 30001 DEBUG SEGFAULT   # cần enable-debug-command yes
watch -n1 "redis-cli -p 30002 CLUSTER NODES | grep master"
# Ghi rồi chờ bản sao
redis-cli -c -p 30002 SET k v && redis-cli -p 30002 WAIT 1 100
# Failover có kế hoạch (chạy trên replica)
redis-cli -p 30004 CLUSTER FAILOVER`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'redis-cluster-failover',
  section: 'scale',
  order: 737,
  level: 'Senior',
  title: 'Redis Cluster: failover & mất dữ liệu',
  short: 'Master chết: PFAIL, FAIL, replica lên thay và write bị mất',
  summary:
    'Gossip đánh dấu PFAIL rồi FAIL sau cluster-node-timeout, replica có offset mới nhất được bầu lên; replication bất đồng bộ làm mất write vừa ACK, WAIT và min-replicas-to-write giảm rủi ro.',
  code: [
    { name: 'orders', lang: 'go', source: '', variants: ORDERS, caption: 'Lưu đơn: ghi thường vs ghi có WAIT' },
    { name: 'runbook.sh', lang: 'shell', source: RUNBOOK, caption: 'redis-cli: quan sát và thử failover' },
    { name: 'redis.conf', lang: 'text', source: CONF, caption: 'Cấu hình cluster và an toàn ghi' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'crash', label: 'Master chết, replica sẵn sàng' },
        { value: 'lost', label: 'Mất write do sao chép bất đồng bộ' },
        { value: 'wait', label: 'Dùng WAIT 1 100' },
        { value: 'noreplica', label: 'Master không có replica (full coverage)' },
        { value: 'partition', label: 'Phân vùng mạng: master bị cô lập' },
      ],
    },
  ],
  defaults: { scenario: 'crash' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Master · app' },
    { tone: 'net', label: 'Replica · sao chép' },
    { tone: 'kernel', label: 'PFAIL · đang chờ' },
    { tone: 'danger', label: 'FAIL · mất dữ liệu' },
    { tone: 'ok', label: 'Đã hồi phục' },
  ],
};

export default lesson;
