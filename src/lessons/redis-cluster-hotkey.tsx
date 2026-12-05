import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, Wire, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Scenario = 'none' | 'local' | 'split' | 'bigkey';

interface Shard {
  name: string;
  port: number;
  slots: string;
  /** Tải tính bằng nghìn lệnh/giây; 100k = 100% CPU của một thread. */
  load: number;
  mem: number;
  p99: string;
  /** Ghi đè dòng thông lượng (vd khi shard bị một lệnh chặn). */
  ops?: string;
  keys: [string, Tone][];
  st: [string, Tone];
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
  appSub: string;
  cache: [string, Tone] | null;
  shards: Shard[];
  term: TermLine[];
  tbl: Tbl;
  hl: string[];
  status: [string, Tone];
}

/* ---------------- Code ---------------- */

const STOCK: CodeFile['variants'] = {
  go: {
    file: 'stock.go',
    source: `// stock.go: trang flash sale, key nóng stock:sku1 (go-redis v9 ClusterClient)
const copies = 8 // stock:sku1:{0}..{7}: hash tag là SỐ nên rơi vào nhiều slot «split»

var local = ttlcache.New[string, int](ttlcache.WithTTL[string, int](time.Second)) // cache trong RAM pod «local»
var sf singleflight.Group

// Hiển thị "còn N suất": 1 giây mỗi pod mới hỏi Redis 1 lần
func ShowStock(ctx context.Context, sku string) (int, error) {
	if it := local.Get(sku); it != nil { «hit»
		return it.Value(), nil // trúng cache: không chạm Redis «hit»
	}
	v, err, _ := sf.Do(sku, func() (any, error) { // request đồng thời trong pod chỉ 1 lần gọi «sf»
		n, err := sumBuckets(ctx, sku) // 8 GET qua pipeline, cộng lại «sum»
		if err == nil {
			local.Set(sku, n, ttlcache.DefaultTTL) // sống 1 giây «ttl»
		}
		return n, err
	})
	if err != nil {
		return 0, err
	}
	return v.(int), nil
}

// Mua: trừ ở một bucket ngẫu nhiên; bucket hết thì thử bucket kế tiếp
func Buy(ctx context.Context, sku string) (bool, error) {
	start := rand.IntN(copies) «pick»
	for i := 0; i < copies; i++ {
		key := fmt.Sprintf("stock:%s:{%d}", sku, (start+i)%copies) «pick»
		left, err := take.Run(ctx, rdb, []string{key}).Int() // Lua: còn > 0 mới DECR, hết trả -1 «decr»
		if err != nil {
			return false, err
		}
		if left >= 0 {
			return true, nil
		}
	}
	return false, nil // cả 8 bucket đều hết: sold out «soldout»
}

// SAI: hash tag {sku1} gom cả 8 bản về CÙNG một slot
// key := fmt.Sprintf("stock:{%s}:%d", sku, i) «naive»
`,
  },
  node: {
    file: 'stock.ts',
    source: `// stock.ts: trang flash sale, key nóng stock:sku1 (ioredis Cluster + lru-cache)
const COPIES = 8; // stock:sku1:{0}..{7}: hash tag là SỐ nên rơi vào nhiều slot «split»
const local = new LRUCache<string, Promise<number>>({ max: 10_000, ttl: 1000 }); // cache trong RAM pod «local,ttl»

// Hiển thị "còn N suất": 1 giây mỗi pod mới hỏi Redis 1 lần
export function showStock(sku: string): Promise<number> {
  let p = local.get(sku); // trúng cache: không chạm Redis «hit»
  if (!p) { // cache cả Promise: request đồng thời trong pod dùng chung 1 lần gọi «sf»
    p = sumBuckets(sku); // 8 GET qua pipeline, cộng lại «sum»
    p.catch(() => local.delete(sku)); // lỗi thì không giữ trong cache
    local.set(sku, p); // sống 1 giây «ttl»
  }
  return p;
}

// Mua: trừ ở một bucket ngẫu nhiên; bucket hết thì thử bucket kế tiếp
export async function buy(sku: string): Promise<boolean> {
  const start = Math.floor(Math.random() * COPIES); «pick»
  for (let i = 0; i < COPIES; i++) {
    const key = \`stock:\${sku}:{\${(start + i) % COPIES}}\`; «pick»
    const left = await cluster.take(key); // Lua: còn > 0 mới DECR, hết trả -1 «decr»
    if (left >= 0) return true;
  }
  return false; // cả 8 bucket đều hết: sold out «soldout»
}

// SAI: hash tag {sku1} gom cả 8 bản về CÙNG một slot
// const key = \`stock:{\${sku}}:\${i}\`; «naive»
`,
  },
  java: {
    file: 'StockService.java',
    source: `// StockService.java: trang flash sale, key nóng stock:sku1 (Spring Data Redis + Caffeine)
@Service
@RequiredArgsConstructor
class StockService {
  static final int COPIES = 8; // stock:sku1:{0}..{7}: hash tag là SỐ nên rơi vào nhiều slot «split»
  private final StringRedisTemplate redis;
  private final RedisScript<Long> take; // Lua: còn > 0 mới DECR, hết trả -1
  private final Cache<String, Integer> local = Caffeine.newBuilder() // cache trong RAM pod «local»
      .expireAfterWrite(Duration.ofSeconds(1)).maximumSize(10_000).build(); // sống 1 giây «ttl»

  // Hiển thị "còn N suất": get(k, loader) gom request đồng thời cùng key thành 1 lần gọi «sf»
  int showStock(String sku) {
    return local.get(sku, this::sumBuckets); // trúng cache: không chạm Redis; trượt: 8 GET rồi cộng «hit,sum»
  }

  // Mua: trừ ở một bucket ngẫu nhiên; bucket hết thì thử bucket kế tiếp
  boolean buy(String sku) {
    int start = ThreadLocalRandom.current().nextInt(COPIES); «pick»
    for (int i = 0; i < COPIES; i++) {
      String key = "stock:" + sku + ":{" + (start + i) % COPIES + "}"; «pick»
      Long left = redis.execute(take, List.of(key)); «decr»
      if (left != null && left >= 0) return true;
    }
    return false; // cả 8 bucket đều hết: sold out «soldout»
  }

  // SAI: hash tag {sku1} gom cả 8 bản về CÙNG một slot
  // String key = "stock:{" + sku + "}:" + i; «naive»
}
`,
  },
  csharp: {
    file: 'StockService.cs',
    source: `// StockService.cs: trang flash sale, key nóng stock:sku1 (StackExchange.Redis + IMemoryCache)
public class StockService(IDatabase redis, IMemoryCache local)
{
    const int Copies = 8; // stock:sku1:{0}..{7}: hash tag là SỐ nên rơi vào nhiều slot «split»

    // Hiển thị "còn N suất": 1 giây mỗi pod mới hỏi Redis 1 lần
    public Task<int> ShowStock(string sku) =>
        local.GetOrCreate("stock:" + sku, e => // cache trong RAM pod; trúng thì không chạm Redis «local,hit»
        {
            e.AbsoluteExpirationRelativeToNow = TimeSpan.FromSeconds(1); // sống 1 giây «ttl»
            // Lazy<Task>: phần lớn request đồng thời dùng chung 1 lần gọi «sf»
            return new Lazy<Task<int>>(() => SumBuckets(sku)); // 8 GET rồi cộng «sum»
        })!.Value;

    // Mua: trừ ở một bucket ngẫu nhiên; bucket hết thì thử bucket kế tiếp
    public async Task<bool> Buy(string sku)
    {
        var start = Random.Shared.Next(Copies); «pick»
        for (var i = 0; i < Copies; i++)
        {
            RedisKey key = "stock:" + sku + ":{" + (start + i) % Copies + "}"; «pick»
            var left = (long)await redis.ScriptEvaluateAsync(TakeLua, [key]); // Lua: còn > 0 mới DECR, hết trả -1 «decr»
            if (left >= 0) return true;
        }
        return false; // cả 8 bucket đều hết: sold out «soldout»
    }

    // SAI: hash tag {sku1} gom cả 8 bản về CÙNG một slot
    // RedisKey key = "stock:{" + sku + "}:" + i; «naive»
}
`,
  },
  rust: {
    file: 'stock.rs',
    source: `// stock.rs: trang flash sale, key nóng stock:sku1 (redis-rs cluster_async + moka)
const COPIES: usize = 8; // stock:sku1:{0}..{7}: hash tag là SỐ nên rơi vào nhiều slot «split»
static LOCAL: LazyLock<Cache<String, i64>> = LazyLock::new(|| { // cache trong RAM pod «local»
    Cache::builder().max_capacity(10_000).time_to_live(Duration::from_secs(1)).build() // sống 1 giây «ttl»
});

// Hiển thị "còn N suất": trúng cache thì không chạm Redis «hit»
async fn show_stock(conn: &ClusterConnection, sku: &str) -> anyhow::Result<i64> {
    // try_get_with: request đồng thời cùng key trong pod chỉ 1 lần gọi «sf»
    LOCAL.try_get_with(sku.to_string(), sum_buckets(conn.clone(), sku.to_string())) // 8 GET rồi cộng «sum»
        .await
        .map_err(|e| anyhow::anyhow!("{e}"))
}

// Mua: trừ ở một bucket ngẫu nhiên; bucket hết thì thử bucket kế tiếp
async fn buy(conn: &mut ClusterConnection, sku: &str) -> redis::RedisResult<bool> {
    let start = rand::random_range(0..COPIES); «pick»
    for i in 0..COPIES {
        let key = format!("stock:{sku}:{{{}}}", (start + i) % COPIES); «pick»
        let left: i64 = TAKE.key(&key).invoke_async(conn).await?; // Lua: còn > 0 mới DECR, hết trả -1 «decr»
        if left >= 0 { return Ok(true); }
    }
    Ok(false) // cả 8 bucket đều hết: sold out «soldout»
}

// SAI: hash tag {sku1} gom cả 8 bản về CÙNG một slot
// let key = format!("stock:{{{sku}}}:{i}"); «naive»
`,
  },
};

const TAKE_LUA = `-- take.lua: trừ 1 suất nếu bucket còn hàng (nguyên tử, chạy trên node giữ key)
local n = tonumber(redis.call('GET', KEYS[1]) or '0')
if n <= 0 then
  return -1                          -- bucket này hết, client thử bucket khác
end
return redis.call('DECR', KEYS[1])   -- trả số còn lại (>= 0)
`;

const RUNBOOK = `# 1. Key này nằm ở slot nào, node nào?
redis-cli -c -p 7000 CLUSTER KEYSLOT stock:sku1
# 2. Node nào đang nóng? (chạy cho từng master)
redis-cli -p 7000 INFO stats | grep instantaneous_ops_per_sec
redis-cli -p 7000 --latency
redis-cli -p 7000 INFO commandstats | grep -E 'cmdstat_(get|evalsha)'
# 3. Key nào nóng? --hotkeys cần chính sách LFU
redis-cli -p 7000 CONFIG SET maxmemory-policy allkeys-lfu
redis-cli -p 7000 --hotkeys -i 0.01
redis-cli -p 7000 OBJECT FREQ stock:sku1
# 4. Key nào to? (SCAN cả keyspace: chạy giờ thấp điểm, -i để nghỉ giữa các lần)
redis-cli -p 7001 --bigkeys -i 0.01
redis-cli -p 7001 --memkeys -i 0.01
redis-cli -p 7001 MEMORY USAGE sale:orders:20261205
redis-cli -p 7001 SLOWLOG GET 3
# 5. Xoá key to: UNLINK, đừng DEL
redis-cli -p 7001 UNLINK sale:orders:20261205
redis-cli -p 7001 INFO memory | grep lazyfree_pending_objects
# 6. Chia bản sao: kiểm từng hậu tố rơi vào slot nào
for i in 0 1 2 3 4 5 6 7; do redis-cli -p 7000 CLUSTER KEYSLOT "stock:sku1:{$i}"; done
# 7. Đọc từ replica (chỉ cho dữ liệu chấp nhận cũ vài ms)
redis-cli -c -p 7003
> READONLY
> GET product:sku1
`;

const CONF = `# redis.conf (rút gọn, mọi node)
maxmemory 12gb
maxmemory-policy allkeys-lfu        # cần cho --hotkeys và OBJECT FREQ
lfu-log-factor 10                   # bộ đếm logarit 0–255, không phải số lượt
lfu-decay-time 1                    # mỗi phút không ai đọc: bộ đếm giảm
# Giải phóng key to ở thread nền thay vì chặn thread chính
lazyfree-lazy-user-del yes          # DEL chạy như UNLINK
lazyfree-lazy-expire yes            # key to hết hạn
lazyfree-lazy-eviction yes          # key to bị đuổi khi đầy RAM
lazyfree-lazy-server-del yes        # SET/RENAME đè lên key to
# Nhìn thấy lệnh chậm
slowlog-log-slower-than 10000       # micro giây: ghi lệnh chậm hơn 10 ms
slowlog-max-len 256
latency-monitor-threshold 100       # LATENCY LATEST: sự kiện > 100 ms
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
const lua = (...f: string[]) => ref('take.lua', TAKE_LUA, ...f);

/* ---------------- Mô phỏng ---------------- */

const BASE3: Shard[] = [
  { name: 'A', port: 7000, slots: '0–5460', load: 20, mem: 3.1, p99: '0,4 ms', keys: [], st: ['ổn', 'ok'] },
  { name: 'B', port: 7001, slots: '5461–10922', load: 20, mem: 3.2, p99: '0,4 ms', keys: [], st: ['ổn', 'ok'] },
  { name: 'C', port: 7002, slots: '10923–16383', load: 20, mem: 3.0, p99: '0,4 ms', keys: [], st: ['ổn', 'ok'] },
];

/** Hậu tố {0}..{7}: slot thật (CRC16 % 16384) và master giữ slot đó. */
const BUCKETS: [string, number, string][] = [
  ['{0}', 13907, 'C'],
  ['{1}', 9842, 'B'],
  ['{2}', 5649, 'B'],
  ['{3}', 1584, 'A'],
  ['{4}', 14039, 'C'],
  ['{5}', 9974, 'B'],
  ['{6}', 5781, 'B'],
  ['{7}', 1716, 'A'],
];

const TERM_MAX = 12;

function build(inputs: Record<string, unknown>) {
  const sc: Scenario = (['none', 'local', 'split', 'bigkey'].includes(String(inputs.scenario)) ? String(inputs.scenario) : 'none') as Scenario;

  const r = recorder<S>({
    clock: sc === 'bigkey' ? '09:10' : '11:59',
    appSub: '20 pod · 60k lệnh Redis/s',
    cache: null,
    shards: structuredClone(BASE3),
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
  const shard = (name: string, patch: Partial<Shard>) => {
    const i = s.shards.findIndex((x) => x.name === name);
    s.shards[i] = { ...s.shards[i], ...patch };
  };
  /** Tải → trạng thái. */
  const judge = (load: number): [string, Tone] => (load >= 100 ? ['quá tải', 'danger'] : load >= 75 ? ['căng', 'kernel'] : ['ổn', 'ok']);
  const setLoad = (name: string, load: number, p99: string, keys: [string, Tone][] = []) => shard(name, { load, p99, keys, st: judge(load) });

  /* ---------- Bình thường ---------- */
  r.step(
    {
      title: '11:59: ba shard chia đều tải',
      note: (
        <>
          <p>
            Cụm Redis 3 master, mỗi master một thread xử lý lệnh, chịu khoảng <b>100.000 lệnh/giây</b> với lệnh đơn giản (GET, DECR, EVALSHA ngắn).
            Ở đây mỗi shard đang nhận 20k lệnh/s, CPU 20%, p99 0,4 ms. Hàng triệu key (session, giỏ hàng, giá…) rải đều trên 16384 slot.
          </p>
          <p className="muted">
            Chia slot giúp chia <b>nhiều key</b> ra nhiều máy. Nó không chia được <b>một key</b>: một key luôn thuộc đúng một slot, một master.
          </p>
        </>
      ),
      code: run('CLUSTER KEYSLOT stock:sku1'),
      log: log.os('3 master · 60k ops/s · CPU 20% mỗi shard'),
    },
    () => {
      s.shards.forEach((x, i) => {
        s.shards[i] = { ...x, keys: [['session:*, cart:*, price:*', 'muted']] };
      });
      s.hl = ['shards'];
      s.status = ['tải đều, mỗi shard 20%', 'ok'];
      tbl('Mỗi shard', ['chỉ số', 'giá trị'], [
        ['năng lực ~', '100k lệnh/s (1 thread)'],
        ['đang nhận', '20k lệnh/s'],
        ['p99', '0,4 ms'],
      ], [], 'ok');
    },
  );

  if (sc === 'bigkey') {
    /* ---------- Big key ---------- */
    r.step(
      {
        title: 'Shard B dùng 11,2 GB, A và C chỉ 3 GB',
        note: (
          <>
            <p>
              Dashboard bộ nhớ lệch hẳn: B dùng 11,2 GB trên <code>maxmemory 12gb</code>, sắp chạm ngưỡng đuổi key, trong khi A và C chỉ 3 GB. Số
              key trên B không nhiều hơn. Khi số key đều mà bộ nhớ lệch, nghi phạm số một là <b>một key rất to</b>.
            </p>
            <p className="muted">Bộ nhớ lệch còn làm resharding khó: một key không chia nhỏ được, phải chuyển nguyên khối.</p>
          </>
        ),
        log: log.warn('B used_memory 11,2G / maxmemory 12G'),
      },
      () => {
        shard('B', { mem: 11.2, st: ['gần đầy RAM', 'kernel'], keys: [['? 8 GB không rõ của ai', 'kernel']] });
        s.hl = ['shards'];
        s.status = ['B lệch RAM: nghi big key', 'kernel'];
        term('redis-cli -p 7001 INFO memory | grep -E …', ['used_memory_human:11.20G', 'maxmemory_human:12.00G']);
        tbl('Bộ nhớ theo shard', ['shard', 'số key', 'RAM'], [
          ['A', '4,1 triệu', '3,1 GB'],
          ['B', '4,0 triệu', '11,2 GB'],
          ['C', '4,1 triệu', '3,0 GB'],
        ], [1], 'kernel');
      },
    );
    r.step(
      {
        title: '--bigkeys và --memkeys: tìm ra sale:orders:20261205',
        note: (
          <>
            <p>
              <code>redis-cli --bigkeys</code> quét cả keyspace bằng <code>SCAN</code> và báo key có <b>nhiều phần tử nhất</b> theo từng kiểu.{' '}
              <code>--memkeys</code> báo theo <b>số byte</b> (dùng <code>MEMORY USAGE</code>). Thêm <code>-i 0.01</code> để nghỉ giữa các lần SCAN,
              tránh làm nóng thêm shard đang yếu.
            </p>
            <p>
              Thủ phạm: một hash ghi mọi đơn của ngày sale, 8 triệu field, mỗi field là JSON ~1 KB. Một job báo cáo cứ thế <code>HSET</code> vào,
              không ai đặt TTL.
            </p>
          </>
        ),
        code: run('--bigkeys', '--memkeys', 'MEMORY USAGE'),
        log: log.warn('Biggest hash: sale:orders:20261205 · 8.000.000 fields · ~8,6 GB'),
      },
      () => {
        shard('B', { keys: [['sale:orders:20261205 · 8,6 GB', 'danger']] });
        term('redis-cli -p 7001 --bigkeys -i 0.01', [
          { t: '-------- summary -------', k: 'dim' },
          'Sampled 4012388 keys in the keyspace!',
          { t: 'Biggest   hash found "sale:orders:20261205" has 8000000 fields', k: 'err' },
        ]);
        term('redis-cli -p 7001 MEMORY USAGE sale:orders:20261205', [{ t: '(integer) 9234018304', k: 'err' }]);
        s.hl = ['term', 'shards'];
        s.status = ['1 key = 8,6 GB', 'danger'];
      },
    );
    r.step(
      {
        title: 'SLOWLOG: một lệnh HGETALL chặn shard B 4,2 giây',
        note: (
          <>
            <p>
              Redis xử lý lệnh trên <b>một thread</b>. <code>HGETALL</code> trên 8 triệu field phải duyệt hết và dựng reply nhiều GB: suốt 4,2 giây
              đó B không trả lời ai. Mọi key khác ở slot 5461–10922 (session, giỏ hàng) đều timeout, dù chẳng liên quan tới báo cáo.
            </p>
            <p className="muted">
              Reply khổng lồ còn nằm trong output buffer của client, có thể đẩy RAM vượt maxmemory. Với key to, đọc từng phần bằng{' '}
              <code>HSCAN key 0 COUNT 1000</code>.
            </p>
          </>
        ),
        code: run('SLOWLOG GET'),
        log: log.warn('SLOWLOG: HGETALL sale:orders:20261205 · 4.213.902 µs'),
      },
      () => {
        s.clock = '09:14';
        shard('B', { load: 100, p99: '4.200 ms', st: ['bị chặn 4,2 s', 'danger'], ops: '1 lệnh chiếm 4,2 s' });
        term('redis-cli -p 7001 SLOWLOG GET 1', [
          '1) 1) (integer) 18',
          '   2) (integer) 1733389211',
          { t: '   3) (integer) 4213902', k: 'err' },
          '   4) 1) "HGETALL" 2) "sale:orders:20261205"',
        ]);
        s.hl = ['shards', 'term'];
        s.status = ['B đứng hình 4,2 s', 'danger'];
        tbl('Trong 4,2 giây đó', ['key', 'kết quả'], [
          ['session:* (slot của B)', 'timeout'],
          ['cart:* (slot của B)', 'timeout'],
          ['key ở A, C', 'bình thường'],
        ], [0, 1], 'danger');
      },
    );
    r.step(
      {
        title: 'Xoá bằng DEL: chặn thêm 3,1 giây',
        note: (
          <>
            <p>
              Có người chạy <code>DEL sale:orders:20261205</code> cho nhanh. DEL giải phóng bộ nhớ <b>ngay trên thread chính</b>: 8 triệu field
              cộng 8 triệu value là khoảng 16 triệu lần <code>free()</code>. Mất 3,1 giây, B lại đứng hình.
            </p>
            <p className="muted">
              Nếu key to tới mức xoá mất hơn <code>cluster-node-timeout</code>, các node khác sẽ coi B là chết và failover nhầm (xem bài{' '}
              <a href="#/lesson/redis-cluster-failover">failover</a>).
            </p>
          </>
        ),
        code: run('SLOWLOG GET'),
        log: log.warn('SLOWLOG: DEL sale:orders:20261205 · 3.104.552 µs'),
      },
      () => {
        shard('B', { load: 100, p99: '3.100 ms', st: ['DEL chặn 3,1 s', 'danger'], ops: '1 lệnh chiếm 3,1 s', mem: 2.6, keys: [['đã xoá, nhưng phải trả giá', 'danger']] });
        term('redis-cli -p 7001 DEL sale:orders:20261205', ['(integer) 1  (3.10s)']);
        s.hl = ['shards', 'term'];
        s.status = ['DEL: free() 16 triệu lần trên thread chính', 'danger'];
      },
    );
    r.step(
      {
        title: 'Lẽ ra nên dùng UNLINK: trả về ngay, dọn ở thread nền',
        note: (
          <>
            <p>
              Tua lại trước lệnh DEL. <code>UNLINK</code> chỉ gỡ key khỏi keyspace (O(1)), trả về ngay; việc giải phóng bộ nhớ chuyển cho một <b>thread nền</b> (lazyfree).
              Latency của B không đổi. Theo dõi tiến độ bằng <code>lazyfree_pending_objects</code>.
            </p>
            <p>
              Đặt <code>lazyfree-lazy-user-del yes</code> để mọi <code>DEL</code> tự chạy như UNLINK, phòng người quên. Các biến thể{' '}
              <code>lazy-expire</code>, <code>lazy-eviction</code>, <code>lazy-server-del</code> bảo vệ cả khi key to hết hạn, bị đuổi hay bị ghi
              đè.
            </p>
            <p className="muted">Key nhỏ (≤ 64 phần tử) thì UNLINK vẫn giải phóng tại chỗ, vì đẩy sang thread nền còn tốn hơn.</p>
          </>
        ),
        code: conf('lazyfree-lazy-user-del', 'lazyfree-lazy-server-del'),
        log: log.ok('UNLINK → (integer) 1 (0.00s) · lazyfree_pending_objects: 1 → 0'),
      },
      () => {
        shard('B', { load: 20, p99: '0,4 ms', st: ['ổn', 'ok'], ops: undefined, mem: 2.6, keys: [['UNLINK: thread nền dọn', 'ok']] });
        term('redis-cli -p 7001 UNLINK sale:orders:20261205', [{ t: '(integer) 1  (0.00s)', k: 'ok' }]);
        term('redis-cli -p 7001 INFO memory | grep lazyfree', ['lazyfree_pending_objects:1', 'lazyfreed_objects:1']);
        s.hl = ['shards', 'term'];
        s.status = ['UNLINK: thread chính không bị chặn', 'ok'];
        tbl('Xoá key 8 triệu field', ['lệnh', 'thread chính bị chặn'], [
          ['DEL', '3,1 s'],
          ['UNLINK', '< 1 ms'],
          ['DEL + lazy-user-del yes', '< 1 ms'],
        ], [1, 2], 'ok');
      },
    );
    r.step(
      {
        title: 'Sửa gốc: chia key to thành bucket nhỏ',
        note: (
          <>
            <p>
              Xoá được rồi nhưng ngày mai job báo cáo lại tạo key mới. Sửa gốc: chia theo bucket{' '}
              <code>sale:orders:20261205:{'{'}b{'}'}</code> với <code>b = crc32(orderId) % 1024</code>. Mỗi bucket ~7.800 field, ~8 MB, rải trên mọi
              shard. Thêm <code>EXPIRE</code> 7 ngày, và đọc bằng <code>HSCAN</code>.
            </p>
            <p>
              Ngưỡng hay dùng để gọi là "big key": string &gt; 1 MB, hoặc hash/list/set/zset &gt; 10.000 phần tử. Dữ liệu cần lưu lâu và truy vấn
              theo nhiều chiều thì thuộc về DB, không phải Redis.
            </p>
          </>
        ),
        code: run('UNLINK'),
        log: log.ok('job báo cáo: 1024 bucket · EXPIRE 604800 · HSCAN COUNT 1000'),
      },
      () => {
        s.shards.forEach((x, i) => {
          s.shards[i] = { ...x, mem: [3.4, 3.4, 3.3][i], keys: [['sale:orders:…:{b} ~8 MB', 'ok']], st: ['ổn', 'ok'], load: 20, p99: '0,4 ms' };
        });
        s.hl = ['shards'];
        s.status = ['RAM đều, không lệnh nào chặn lâu', 'ok'];
        tbl('Trước / sau', ['', 'trước', 'sau'], [
          ['số key', '1', '1024 bucket'],
          ['lớn nhất', '8,6 GB', '~8 MB'],
          ['đọc', 'HGETALL 4,2 s', 'HSCAN từng phần'],
          ['TTL', 'không', '7 ngày'],
        ], [1, 2], 'ok');
      },
    );
  } else {
    /* ---------- Hot key ---------- */
    r.step(
      {
        title: '12:00 mở bán: mọi request dồn vào stock:sku1',
        note: (
          <>
            <p>
              Flash sale 1.000 chiếc điện thoại giá 1 triệu. 200k người đang mở trang: mỗi giây <b>80k GET</b> để hiện "còn N suất" và <b>60k lệnh
              trừ kho</b> (người bấm Mua). Tất cả cùng một key <code>stock:sku1</code>.
            </p>
            <p>
              <code>CLUSTER KEYSLOT stock:sku1</code> = 5007, thuộc dải 0–5460 của A. Vậy A nhận 20k + 140k = 160k lệnh/s, vượt năng lực 100k. B và C
              vẫn rảnh ở 20%.
            </p>
          </>
        ),
        code: run('CLUSTER KEYSLOT stock:sku1'),
        log: log.warn('12:00 flash sale · stock:sku1 (slot 5007) → A: 140k lệnh/s'),
      },
      () => {
        s.clock = '12:00';
        s.appSub = '200k người · GET 80k/s + mua 60k/s';
        setLoad('A', 160, '850 ms', [
          ['stock:sku1 · 140k/s', 'danger'],
          ['session:* · chậm theo', 'kernel'],
        ]);
        s.hl = ['shards', 'app'];
        s.status = ['A 100% CPU, B và C rảnh', 'danger'];
        term('redis-cli -c -p 7000 CLUSTER KEYSLOT stock:sku1', ['(integer) 5007']);
        tbl('Nhu cầu theo shard', ['shard', 'lệnh/s', 'CPU'], [
          ['A (slot 5007)', '160k', '100% (nghẽn)'],
          ['B', '20k', '20%'],
          ['C', '20k', '20%'],
        ], [0], 'danger');
      },
    );
    r.step(
      {
        title: 'Triệu chứng: timeout lan sang cả key không liên quan',
        note: (
          <>
            <p>
              A chỉ xử lý được 100k lệnh/s, phần còn lại xếp hàng trong socket. p99 lên 850 ms, client hết <code>ReadTimeout</code> và báo{' '}
              <code>i/o timeout</code>. Tệ hơn: session, giỏ hàng của mọi người dùng có key rơi vào slot của A cũng chậm theo, dù họ không mua
              điện thoại.
            </p>
            <p className="muted">
              Dấu hiệu nhận biết hot key: <b>một</b> shard nóng, các shard khác mát. Nếu cả cụm cùng nóng thì đó là thiếu năng lực chung, không phải
              hot key.
            </p>
          </>
        ),
        code: run('instantaneous_ops_per_sec', '--latency'),
        log: log.app('api: redis: i/o timeout (stock:sku1, session:9f2…) · 5xx 31%'),
      },
      () => {
        term('redis-cli -p 7000 INFO stats | grep instantaneous', [{ t: 'instantaneous_ops_per_sec:99812', k: 'err' }]);
        term('redis-cli -p 7001 INFO stats | grep instantaneous', ['instantaneous_ops_per_sec:20114']);
        term('redis-cli -p 7000 --latency', [{ t: 'min: 0, max: 1210, avg: 412.37 (1893 samples)', k: 'err' }]);
        s.hl = ['term', 'shards'];
        s.status = ['một shard nóng = hot key', 'danger'];
      },
    );
    r.step(
      {
        title: '--hotkeys báo lỗi: chưa bật LFU',
        note: (
          <>
            <p>
              <code>redis-cli --hotkeys</code> quét keyspace và đọc bộ đếm tần suất truy cập (<code>OBJECT FREQ</code>) của từng key. Bộ đếm này{' '}
              <b>chỉ tồn tại khi maxmemory-policy là *-lfu</b>. Với <code>allkeys-lru</code> nó báo lỗi.
            </p>
            <p>
              Bật tạm <code>CONFIG SET maxmemory-policy allkeys-lfu</code>. Việc này đổi luôn cách đuổi key khi đầy RAM, nên nếu RAM đang sát
              maxmemory hãy cân nhắc. Bộ đếm cần vài giây truy cập mới phản ánh đúng.
            </p>
          </>
        ),
        code: run('CONFIG SET maxmemory-policy', '--hotkeys'),
        log: log.warn('ERR An LFU maxmemory policy is not selected, access frequency not tracked'),
      },
      () => {
        term('redis-cli -p 7000 --hotkeys', [
          { t: 'Error: ERR An LFU maxmemory policy is not selected,', k: 'err' },
          { t: '  access frequency not tracked. …', k: 'err' },
        ]);
        term('redis-cli -p 7000 CONFIG SET maxmemory-policy allkeys-lfu', ['OK']);
        s.hl = ['term'];
        s.status = ['bật LFU để đếm tần suất', 'kernel'];
      },
    );
    r.step(
      {
        title: '--hotkeys: thủ phạm là stock:sku1',
        note: (
          <>
            <p>
              Sau vài giây, <code>--hotkeys</code> chỉ ra <code>stock:sku1</code> với bộ đếm 255, mức trần. Bộ đếm LFU là thang <b>logarit</b> 0–255
              (<code>lfu-log-factor 10</code>): 255 nghĩa là "cực nóng", không phải 255 lượt.
            </p>
            <p className="muted">
              Cách khác: <code>INFO commandstats</code> (lệnh nào chiếm nhiều), metric phía client theo tên key (rẻ và chính xác nhất). Tránh{' '}
              <code>MONITOR</code> trên shard đang quá tải: nó in mọi lệnh và có thể làm giảm thông lượng một nửa.
            </p>
          </>
        ),
        code: conf('maxmemory-policy', 'lfu-log-factor'),
        log: log.warn('Hot key "stock:sku1" found with counter 255'),
      },
      () => {
        term('redis-cli -p 7000 --hotkeys -i 0.01', [
          { t: '[00.00%] Hot key \'"stock:sku1"\' found so far with counter 255', k: 'err' },
          '[00.00%] Hot key \'"session:9f2a"\' found so far with counter 18',
        ]);
        term('redis-cli -p 7000 OBJECT FREQ stock:sku1', ['(integer) 255']);
        s.hl = ['term', 'shards'];
        s.status = ['đã biết thủ phạm: stock:sku1', 'kernel'];
        tbl('Cách tìm hot key', ['công cụ', 'ưu', 'nhược'], [
          ['--hotkeys', 'có sẵn', 'cần LFU, SCAN tốn'],
          ['commandstats', 'rẻ', 'không có tên key'],
          ['metric client', 'chính xác', 'phải tự gắn'],
          ['MONITOR', 'thấy hết', 'nặng, nguy hiểm'],
        ], [0], 'kernel');
      },
    );

    if (sc === 'none') {
      r.step(
        {
          title: 'Thử thêm 3 master và rebalance: vẫn 100%',
          note: (
            <>
              <p>
                Phản xạ đầu tiên: scale out. Thêm 3 master, <code>redis-cli --cluster rebalance --cluster-use-empty-masters</code>. Tải nền chia ra
                6 shard (10k mỗi shard). Nhưng slot 5007 chuyển sang D, và D nhận nguyên 140k lệnh/s của <code>stock:sku1</code>: vẫn 100%.
              </p>
              <p>
                Hot key là bài toán <b>một key</b>, không phải bài toán <b>số máy</b>. Một key nằm ở một slot, một slot ở một master, một master
                xử lý lệnh trên một thread.
              </p>
            </>
          ),
          log: log.warn('6 master · slot 5007 → D · D CPU 100%, các shard khác 10%'),
        },
        () => {
          s.shards = [
            { name: 'A', port: 7000, slots: '0–2730', load: 10, mem: 1.6, p99: '0,3 ms', keys: [], st: ['ổn', 'ok'] },
            { name: 'D', port: 7006, slots: '2731–5460', load: 150, mem: 1.6, p99: '820 ms', keys: [['stock:sku1', 'danger']], st: ['quá tải', 'danger'] },
            { name: 'B', port: 7001, slots: '5461–8191', load: 10, mem: 1.6, p99: '0,3 ms', keys: [], st: ['ổn', 'ok'] },
            { name: 'E', port: 7007, slots: '8192–10922', load: 10, mem: 1.6, p99: '0,3 ms', keys: [], st: ['ổn', 'ok'] },
            { name: 'C', port: 7002, slots: '10923–13652', load: 10, mem: 1.5, p99: '0,3 ms', keys: [], st: ['ổn', 'ok'] },
            { name: 'F', port: 7008, slots: '13653–16383', load: 10, mem: 1.5, p99: '0,3 ms', keys: [], st: ['ổn', 'ok'] },
          ];
          s.hl = ['shards'];
          s.status = ['gấp đôi máy, hot key vẫn 100%', 'danger'];
          tbl('Sau khi thêm máy', ['', '3 shard', '6 shard'], [
            ['tải nền / shard', '20k', '10k'],
            ['shard giữ slot 5007', '160k (A)', '150k (D)'],
            ['p99 trang sale', '850 ms', '820 ms'],
          ], [1, 2], 'danger');
        },
      );
      r.step(
        {
          title: 'Vì sao không có phép màu nào ở tầng Redis',
          note: (
            <>
              <p>Các hướng đúng đều nằm ở cách <b>ứng dụng</b> dùng key:</p>
              <ul>
                <li>
                  Đọc nhiều: <b>cache cục bộ</b> trong từng pod, TTL ngắn (kịch bản "Cache cục bộ").
                </li>
                <li>
                  Ghi nhiều: <b>tách key</b> thành N bucket ở nhiều slot (kịch bản "Tách key").
                </li>
                <li>
                  Đọc chấp nhận cũ vài ms: đọc từ <b>replica</b> bằng <code>READONLY</code>.
                </li>
              </ul>
              <p className="muted">
                Và chặn từ đầu: nếu biết trước sự kiện, đo tải dự kiến cho từng key nóng (xem <a href="#/lesson/flash-sale">Flash sale</a>), không chỉ
                tổng tải.
              </p>
            </>
          ),
          log: log.os('quyết định: local cache cho GET, tách key cho lệnh trừ kho'),
        },
        () => {
          s.hl = [];
          s.status = ['sửa ở ứng dụng, không ở số máy', 'kernel'];
          tbl('Chọn cách xử lý', ['tải nóng', 'cách', 'đánh đổi'], [
            ['đọc', 'local cache 1 s', 'cũ ≤ 1 s'],
            ['ghi', 'tách N bucket', 'đọc tổng phải cộng'],
            ['đọc', 'replica READONLY', 'cũ theo replication'],
          ], [], 'kernel');
        },
      );
    }

    if (sc === 'local' || sc === 'split') {
      r.step(
        {
          title: 'Cache cục bộ 1 giây trong mỗi pod',
          note: (
            <>
              <p>
                Mỗi pod giữ <code>stock:sku1</code> trong RAM của chính nó 1 giây. 80k GET/s giờ hầu hết trúng cache cục bộ; mỗi pod chỉ hỏi Redis{' '}
                <b>1 lần/giây</b>, 20 pod là 20 lệnh/s. <b>Single-flight</b> đảm bảo khi cache hết hạn, 4.000 request đồng thời trong pod chỉ sinh 1
                lần gọi Redis chứ không phải 4.000.
              </p>
              <p>
                Phần trừ kho (60k/s) vẫn phải tới Redis vì cần nguyên tử. A còn 20k + 60k = 80k: hết nghẽn, nhưng vẫn căng.
              </p>
            </>
          ),
          code: 'stock:@local,@hit,@sf,@ttl',
          log: log.ok('local cache hit 99,97% · GET stock:sku1 tới Redis: 20/s'),
        },
        () => {
          s.cache = ['cache cục bộ 1 s · hit 99,97%', 'ok'];
          setLoad('A', 80, '1,2 ms', [
            ['stock:sku1 · 60k/s (trừ kho)', 'kernel'],
            ['GET từ app: 20/s', 'ok'],
          ]);
          s.hl = ['app', 'shards'];
          s.status = ['đọc đã hết nóng, ghi vẫn dồn A', 'kernel'];
          tbl('stock:sku1 tới Redis', ['loại', 'trước', 'sau'], [
            ['GET', '80k/s', '20/s'],
            ['trừ kho', '60k/s', '60k/s'],
            ['CPU A', '100%', '80%'],
          ], [0], 'ok');
        },
      );
    }

    if (sc === 'local') {
      r.step(
        {
          title: 'Đánh đổi: con số hiển thị cũ tối đa 1 giây',
          note: (
            <>
              <p>
                Trang có thể hiện "còn 37 suất" trong khi thật ra còn 12. Chấp nhận được, vì con số hiển thị chỉ là gợi ý. Quyết định mua{' '}
                <b>không</b> dựa vào cache: lệnh trừ kho chạy Lua nguyên tử trên Redis, nên không bao giờ bán quá 1.000 chiếc.
              </p>
              <p>
                Quy tắc: cache cục bộ cho dữ liệu <b>hiển thị</b>; dữ liệu <b>quyết định</b> (kho, số dư, quyền) luôn kiểm ở nguồn.
              </p>
            </>
          ),
          code: lua('local n', 'if n <= 0', 'return -1', "return redis.call('DECR'"),
          log: log.app('hiển thị "còn 37" · thực tế 12 · lệnh trừ kho vẫn đúng'),
        },
        () => {
          s.hl = ['app'];
          s.status = ['hiển thị gần đúng, mua thì chính xác', 'ok'];
          tbl('Đọc gì ở đâu', ['dữ liệu', 'nguồn', 'cũ tối đa'], [
            ['"còn N suất"', 'cache cục bộ', '1 s'],
            ['trừ kho khi mua', 'Redis (Lua)', '0'],
            ['giá, mô tả', 'cache cục bộ', '30 s'],
          ], [1], 'ok');
        },
      );
      r.step(
        {
          title: 'Bẫy của cache cục bộ',
          note: (
            <>
              <ul>
                <li>
                  <b>Cache mọi thứ</b>: RAM mỗi pod phình, GC nặng. Chỉ cache top key nóng (danh sách cấu hình trước sự kiện, hoặc tự phát hiện top-K).
                </li>
                <li>
                  <b>Không single-flight</b>: đúng giây cache hết hạn, mọi request trong pod cùng đi Redis, hot key quay lại theo nhịp 1 giây.
                </li>
                <li>
                  <b>Cần xoá ngay khi đổi</b> (giá sai, ẩn sản phẩm): TTL ngắn, hoặc Redis 6+ <code>CLIENT TRACKING on</code> (client-side caching,
                  RESP3) để Redis đẩy thông báo invalidate.
                </li>
                <li>
                  <b>Phần ghi vẫn nóng</b>: 60k lệnh trừ kho/s vẫn vào A (80%). Sale lớn gấp đôi là A lại nghẽn. Kịch bản "Tách key" xử lý phần này.
                </li>
              </ul>
            </>
          ),
          log: log.os('giới hạn: maximumSize 10.000 · single-flight · TTL 1 s'),
        },
        () => {
          s.hl = ['shards'];
          s.status = ['ghi 60k/s vẫn chỉ ở A', 'kernel'];
        },
      );
    }

    if (sc === 'split') {
      r.step(
        {
          title: 'Tách stock:sku1 thành 8 bucket {0}..{7}',
          note: (
            <>
              <p>
                Chia 1.000 suất thành 8 key, mỗi key 125: <code>stock:sku1:{'{0}'}</code> … <code>stock:sku1:{'{7}'}</code>. Phần trong ngoặc nhọn là{' '}
                <b>hash tag</b>: Redis chỉ băm phần đó để tính slot. Hash tag là các số 0–7 khác nhau nên 8 key rơi vào 8 slot khác nhau.
              </p>
              <p>
                Đừng đoán, hãy kiểm bằng <code>CLUSTER KEYSLOT</code>: 8 hậu tố này rơi 2 vào A, <b>4 vào B</b>, 2 vào C. Băm không chia đều với số
                lượng nhỏ.
              </p>
            </>
          ),
          code: run('for i in'),
          log: log.os('SET stock:sku1:{0..7} 125 · slot: 13907 9842 5649 1584 14039 9974 5781 1716'),
        },
        () => {
          term('for i in 0 1 2 3 4 5 6 7; do redis-cli CLUSTER KEYSLOT …', [BUCKETS.slice(0, 4).map((b) => `(integer) ${b[1]}`).join('  '), BUCKETS.slice(4).map((b) => `(integer) ${b[1]}`).join('  ')]);
          s.hl = ['term'];
          s.status = ['8 bucket ở 8 slot, 3 shard', 'kernel'];
          tbl('stock:sku1:{i} theo shard', ['shard', 'hậu tố', 'slot'], ['A', 'B', 'C'].map((sh) => {
            const bs = BUCKETS.filter((b) => b[2] === sh);
            return [`${sh} (${bs.length})`, bs.map((b) => b[0]).join(' '), bs.map((b) => b[1]).join(', ')];
          }), [1], 'kernel');
        },
      );
      r.step(
        {
          title: 'Mua: trừ ở bucket ngẫu nhiên, tải chia ra 3 shard',
          note: (
            <>
              <p>
                Mỗi lần mua chọn ngẫu nhiên một bucket và chạy <code>take.lua</code>: còn hàng thì <code>DECR</code>, hết thì trả <code>-1</code> để
                client thử bucket kế tiếp. Lua chạy nguyên tử trên node giữ key, nên mỗi bucket không bao giờ âm và tổng không bao giờ bán quá
                1.000.
              </p>
              <p>
                60k lệnh/s chia 8, mỗi bucket 7,5k: A nhận 2 bucket (+15k), B nhận 4 (+30k), C nhận 2 (+15k). Phần đọc vẫn dùng cache cục bộ, mỗi
                giây cộng 8 bucket một lần.
              </p>
            </>
          ),
          code: 'stock:@pick,@decr',
          log: log.ok('take.lua: A 15k/s · B 30k/s · C 15k/s'),
        },
        () => {
          setLoad('A', 35, '0,5 ms', [['{3} {7} · 15k/s', 'ok']]);
          setLoad('B', 50, '0,6 ms', [['{1} {2} {5} {6} · 30k/s', 'kernel']]);
          setLoad('C', 35, '0,5 ms', [['{0} {4} · 15k/s', 'ok']]);
          s.hl = ['shards'];
          s.status = ['không shard nào quá 50%', 'ok'];
          tbl('Tải theo shard', ['shard', 'trước', 'sau'], [
            ['A', '160k (100%)', '35k'],
            ['B', '20k', '50k'],
            ['C', '20k', '35k'],
          ], [0], 'ok');
        },
      );
      r.step(
        {
          title: 'Bucket hết hàng: thử bucket kế, tất cả hết là sold out',
          note: (
            <>
              <p>
                Gần cuối đợt, nhiều bucket về 0. Người mua có thể phải thử 3–4 bucket mới gặp bucket còn hàng: thêm vài round-trip. Khi cả 8 trả{' '}
                <code>-1</code>, đánh dấu sold out trong cache cục bộ để không ai đi Redis nữa.
              </p>
              <p className="muted">
                Đánh đổi của tách key: đọc tổng phải gom N key (không dùng <code>MGET</code> một lệnh được vì khác slot), có lúc báo hết sớm ở một
                bucket trong khi bucket khác còn, và code phức tạp hơn. Chỉ dùng cho vài key thật sự nóng.
              </p>
            </>
          ),
          code: 'stock:@decr,@soldout',
          log: log.app('{3} → -1 · {4} → -1 · {5} → 2 · mua thành công'),
        },
        () => {
          term('redis-cli -c EVALSHA 9c1e… 1 "stock:sku1:{3}"', [{ t: '(integer) -1', k: 'dim' }]);
          term('redis-cli -c EVALSHA 9c1e… 1 "stock:sku1:{4}"', [{ t: '(integer) -1', k: 'dim' }]);
          term('redis-cli -c EVALSHA 9c1e… 1 "stock:sku1:{5}"', [{ t: '(integer) 2', k: 'ok' }]);
          s.hl = ['term'];
          s.status = ['không bán quá, có thể thử vài lần', 'ok'];
        },
      );
      r.step(
        {
          title: 'Lỗi hay gặp: stock:{sku1}:0..7 dồn về một slot',
          note: (
            <>
              <p>
                Nhiều người quen đặt hash tag quanh ID để các key của một sản phẩm ở chung slot (để dùng <code>MULTI</code> hay Lua nhiều key). Với tách
                key thì ngược lại: <code>stock:{'{sku1}'}:0</code> … <code>stock:{'{sku1}'}:7</code> đều băm chữ <code>sku1</code>, cùng slot 9197,
                cùng shard B. Tách 8 key mà tải vẫn dồn một chỗ.
              </p>
            </>
          ),
          code: 'stock:@naive,@split',
          log: log.warn('CLUSTER KEYSLOT stock:{sku1}:0..7 → 9197 (cả 8)'),
        },
        () => {
          term('redis-cli CLUSTER KEYSLOT "stock:{sku1}:0"', [{ t: '(integer) 9197', k: 'err' }]);
          term('redis-cli CLUSTER KEYSLOT "stock:{sku1}:7"', [{ t: '(integer) 9197', k: 'err' }]);
          s.hl = ['term'];
          s.status = ['hash tag sai chỗ = không tách gì', 'danger'];
          tbl('Đặt ngoặc nhọn ở đâu', ['mẫu key', 'phần được băm', 'slot'], [
            ['stock:sku1:{3}', '3', 'khác nhau'],
            ['stock:{sku1}:3', 'sku1', 'cùng 9197'],
          ], [1], 'danger');
        },
      );
      r.step(
        {
          title: 'Phương án khác cho phần đọc: replica với READONLY',
          note: (
            <>
              <p>
                Mặc định replica trong cluster trả <code>MOVED</code> về master cho mọi lệnh. Gửi <code>READONLY</code> trên kết nối tới replica thì
                nó phục vụ lệnh đọc cho slot của master nó. 1 master + 2 replica = khoảng 3 lần năng lực đọc cho key nóng.
              </p>
              <p>
                Cái giá: đọc dữ liệu cũ theo độ trễ sao chép (thường dưới 1 ms, có lúc vài giây), và <b>không giúp gì phần ghi</b>. Bật trong
                client: go-redis <code>ReadOnly: true</code>, Lettuce <code>ReadFrom.REPLICA_PREFERRED</code>, ioredis{' '}
                <code>scaleReads: "slave"</code>.
              </p>
            </>
          ),
          code: run('READONLY', 'GET product:sku1'),
          log: log.os('READONLY → OK · GET product:sku1 từ replica'),
        },
        () => {
          term('redis-cli -c -p 7003', [{ t: '127.0.0.1:7003> READONLY', k: 'dim' }, 'OK', { t: '127.0.0.1:7003> GET product:sku1', k: 'dim' }, '"{\\"name\\":\\"Phone X\\",\\"price\\":1000000}"']);
          s.hl = ['term'];
          s.status = ['replica chia tải đọc, không chia tải ghi', 'kernel'];
          tbl('Ba cách gỡ hot key', ['cách', 'đọc', 'ghi', 'dữ liệu cũ'], [
            ['local cache', 'rất tốt', 'không', '≤ TTL'],
            ['tách N bucket', 'tốt', 'tốt', 'không'],
            ['replica READONLY', '×(1+R)', 'không', 'theo lag'],
          ], [1], 'kernel');
        },
      );
    }
  }

  /* ---------- Tổng kết ---------- */
  const sum: Record<Scenario, string> = {
    none: 'Một key thuộc một slot, một master, một thread. Hot key làm một shard 100% trong khi shard khác rảnh, và thêm máy không giúp gì vì slot nóng chỉ chuyển chỗ.',
    local: 'Cache cục bộ TTL ngắn + single-flight gỡ được phần đọc nóng gần như hoàn toàn (80k/s → 20/s). Dữ liệu quyết định vẫn kiểm ở Redis; phần ghi nóng cần tách key.',
    split: 'Tách key thành N bucket với hash tag là số rải tải ghi ra nhiều shard. Kiểm phân bố bằng CLUSTER KEYSLOT, Lua giữ từng bucket nguyên tử, và đừng đặt hash tag quanh ID.',
    bigkey: 'Big key làm lệch RAM và chặn thread chính (HGETALL, DEL). Tìm bằng --bigkeys/--memkeys, xoá bằng UNLINK hoặc lazyfree-lazy-user-del, sửa gốc bằng chia bucket + TTL.',
  };
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>{sum[sc]}</p>
          <p>
            Thử đổi <b>Kịch bản</b> trong Thử nghiệm. Liên quan: <a href="#/lesson/redis-cluster-slots">Slot & MOVED</a>,{' '}
            <a href="#/lesson/flash-sale">Flash sale</a>, <a href="#/lesson/cache-stampede">Cache stampede</a>.
          </p>
        </>
      ),
      log: log.ok(sc === 'bigkey' ? 'postmortem: lazyfree-lazy-user-del, quét --bigkeys hằng tuần' : 'postmortem: danh sách key nóng trước sự kiện, metric theo key'),
    },
    () => {
      s.hl = [];
      tbl('Nhớ nhanh', ['vấn đề', 'tìm', 'xử lý'], sc === 'bigkey'
        ? [
            ['big key', '--bigkeys, --memkeys', 'chia bucket, TTL'],
            ['lệnh chặn', 'SLOWLOG, --latency', 'HSCAN, UNLINK'],
          ]
        : [
            ['hot key đọc', '--hotkeys (LFU)', 'local cache, replica'],
            ['hot key ghi', 'metric client', 'tách N bucket'],
          ], [], 'ok');
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TERM_COLOR: Record<string, string> = {
  cmd: 'var(--c-app)',
  err: 'var(--c-danger)',
  ok: 'var(--c-ok)',
  dim: 'var(--muted)',
};

const SH_Y = 114;
const SH_H = 166;

function ShardBox({ sh, x, w, active }: { sh: Shard; x: number; w: number; active: boolean }) {
  const cpu = Math.min(100, sh.load);
  const narrow = w < 200;
  const cpuTone: Tone = cpu >= 100 ? 'danger' : cpu >= 75 ? 'kernel' : 'ok';
  const barW = narrow ? w - 24 : w - 110;
  const pw = textWidth(sh.st[0]) + 14;
  return (
    <Box x={x} y={SH_Y} w={w} h={SH_H} title={`${sh.name} · :${sh.port}`} sub={`slot ${sh.slots}`} tone={sh.st[1] === 'ok' ? 'kernel' : sh.st[1]} active={active}>
      {!narrow && <Pill x={w - 8 - pw} y={10} text={sh.st[0]} tone={sh.st[1]} solid={sh.st[1] !== 'ok'} />}
      <rect x={12} y={50} width={barW} height={16} rx={4} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
      <g className={`tone-${cpuTone}`}>
        <rect x={12} y={50} width={(barW * cpu) / 100} height={16} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', transition: 'all .4s' }} />
      </g>
      {narrow ? (
        <>
          <Label x={12} y={88} size={13} weight={700} tone={cpuTone}>
            {`CPU ${cpu}%`}
          </Label>
          <Label x={12} y={108} size={12} mono>
            {`${sh.load}k lệnh/s`}
          </Label>
          <Label x={12} y={128} size={12} mono tone="muted">
            {`p99 ${sh.p99}`}
          </Label>
          {sh.keys[0] && (
            <Label x={12} y={152} size={12} mono tone={sh.keys[0][1]}>
              {sh.keys[0][0]}
            </Label>
          )}
        </>
      ) : (
        <>
          <Label x={w - 12} y={64} size={14} weight={700} anchor="end" tone={cpuTone}>
            {`CPU ${cpu}%`}
          </Label>
          <Label x={12} y={90} size={12} mono>
            {sh.ops ?? `${sh.load}k lệnh/s`}
          </Label>
          <Label x={w - 12} y={90} size={12} mono anchor="end" tone={sh.p99.includes('.') || parseInt(sh.p99, 10) >= 100 ? 'danger' : 'muted'}>
            {`p99 ${sh.p99}`}
          </Label>
          <Label x={12} y={110} size={12} mono tone={sh.mem >= 10 ? 'danger' : 'muted'}>
            {`RAM ${sh.mem.toLocaleString('vi-VN')} / 12 GB`}
          </Label>
          {sh.keys.map(([t, tone], i) => (
            <Label key={i} x={12} y={136 + i * 20} size={12} mono tone={tone}>
              {t}
            </Label>
          ))}
        </>
      )}
    </Box>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const h = (k: string) => s.hl.includes(k);
  const n = s.shards.length;
  const gap = n > 3 ? 8 : 12;
  const w = (936 - gap * (n - 1)) / n;
  const total = s.shards.reduce((a, x) => a + x.load, 0);
  return (
    <Stage label="Redis Cluster hot key và big key">
      <Box x={12} y={12} w={936} h={70} title="API · 20 pod" sub={s.appSub} tone="app" active={h('app')}>
        {s.cache && <Pill x={936 - 120 - (textWidth(s.cache[0]) + 14)} y={22} text={s.cache[0]} tone={s.cache[1]} solid />}
        <Pill x={936 - 8 - (textWidth(s.clock) + 14)} y={22} text={s.clock} tone={s.status[1] === 'danger' ? 'danger' : 'muted'} />
        <Label x={936 - 12} y={60} size={12} mono tone="muted" anchor="end">
          {`tổng ${total}k lệnh/s`}
        </Label>
        <Label x={12} y={60} size={13} tone={s.status[1]}>
          {s.status[0]}
        </Label>
      </Box>
      {s.shards.map((sh, i) => {
        const x = 12 + i * (w + gap);
        const tone: Tone = sh.load >= 100 ? 'danger' : sh.load >= 75 ? 'kernel' : 'muted';
        return (
          <g key={sh.name}>
            <Wire from={[x + w / 2, 84]} to={[x + w / 2, SH_Y - 2]} tone={tone} active={sh.load >= 75} arrow="end" />
            <ShardBox sh={sh} x={x} w={w} active={h('shards') && sh.st[1] !== 'ok'} />
          </g>
        );
      })}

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
      <h2>Vì sao hot key và big key nguy hiểm?</h2>
      <p>
        Redis Cluster mở rộng bằng cách chia <b>nhiều key</b> ra nhiều master. Nhưng một key chỉ ở một slot, một slot chỉ ở một master, và mỗi
        master xử lý lệnh trên <b>một thread</b>. Khi tải dồn vào một key (hot key) hoặc một key phình tới hàng GB (big key), một shard quá tải
        hoặc đứng hình trong khi cả cụm còn dư năng lực. Thêm máy không giúp gì.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>Hot key</b>: slot = CRC16(key) mod 16384. Mọi lệnh tới <code>stock:sku1</code> đều tới cùng master. Một master chịu khoảng 100k lệnh
          đơn giản/giây; vượt mức đó lệnh xếp hàng, p99 tăng vọt, mọi key khác trên shard đó chậm theo.
        </li>
        <li>
          <b>Big key</b>: lệnh O(N) trên key có N rất lớn (<code>HGETALL</code>, <code>SMEMBERS</code>, <code>LRANGE 0 -1</code>,{' '}
          <code>DEL</code>) chặn thread chính hàng giây. Big key cũng làm lệch RAM và không thể chuyển slot nhẹ nhàng khi resharding.
        </li>
      </ul>

      <h2>Tìm và xử lý</h2>
      <table>
        <thead>
          <tr>
            <th>Vấn đề</th>
            <th>Tìm bằng</th>
            <th>Xử lý</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Hot key đọc</td>
            <td>
              <code>--hotkeys</code> (cần *-lfu), metric client
            </td>
            <td>cache cục bộ TTL ngắn + single-flight; replica <code>READONLY</code></td>
          </tr>
          <tr>
            <td>Hot key ghi</td>
            <td>
              <code>INFO commandstats</code>, metric client
            </td>
            <td>
              tách N bucket <code>key:{'{i}'}</code>, Lua cho từng bucket
            </td>
          </tr>
          <tr>
            <td>Big key</td>
            <td>
              <code>--bigkeys</code>, <code>--memkeys</code>, <code>MEMORY USAGE</code>
            </td>
            <td>chia bucket, TTL, HSCAN thay HGETALL</td>
          </tr>
          <tr>
            <td>Lệnh chặn lâu</td>
            <td>
              <code>SLOWLOG GET</code>, <code>--latency</code>, <code>LATENCY LATEST</code>
            </td>
            <td>
              <code>UNLINK</code>, <code>lazyfree-lazy-*</code>
            </td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp / hiểu nhầm</h2>
      <ul>
        <li>
          <b>Scale out để chữa hot key</b>: slot nóng chỉ chuyển sang máy khác.
        </li>
        <li>
          <b>Hash tag quanh ID khi tách key</b>: <code>stock:{'{sku1}'}:0..7</code> cùng một slot. Hash tag phải là phần <b>khác nhau</b> giữa các
          bản.
        </li>
        <li>
          <b>Tin rằng N bản sao chia đều</b>: 8 hậu tố 0–7 rơi 2/4/2 trên 3 shard. Kiểm bằng <code>CLUSTER KEYSLOT</code>.
        </li>
        <li>
          <b>Dùng cache cục bộ cho dữ liệu quyết định</b>: kho, số dư phải kiểm ở nguồn.
        </li>
        <li>
          <b>DEL key to giữa giờ cao điểm</b>: chặn hàng giây. Dùng UNLINK hoặc bật <code>lazyfree-lazy-user-del</code>.
        </li>
        <li>
          <b>Chạy MONITOR hoặc KEYS * trên production</b> để tìm thủ phạm: làm shard đang yếu sập hẳn.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>Flash sale, livestream, bài viết viral, cấu hình toàn cục (feature flag) là các nguồn hot key kinh điển.</li>
        <li>
          Dịch vụ quản lý thường có sẵn phân tích hot key / big key; tự vận hành thì quét <code>--bigkeys</code> định kỳ trên replica giờ thấp
          điểm.
        </li>
        <li>
          Redis 6+ client-side caching (<code>CLIENT TRACKING</code>) cho cache cục bộ kèm invalidate do server đẩy.
        </li>
        <li>
          Liên quan: <a href="#/lesson/redis-cluster-slots">Slot & MOVED</a>, <a href="#/lesson/redis-cluster-resharding">Resharding</a>,{' '}
          <a href="#/lesson/redis-cluster-failover">Failover</a>, <a href="#/lesson/cache-stampede">Cache stampede</a>,{' '}
          <a href="#/lesson/flash-sale">Flash sale</a>.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`redis-cli CONFIG SET maxmemory-policy allkeys-lfu
redis-benchmark -t get -r 1 -n 2000000 -c 50      # -r 1: dồn vào 1 key
redis-cli --hotkeys
redis-cli DEBUG POPULATE 1 big 1                   # (cần enable-debug-command)
redis-cli EVAL "for i=1,3000000 do redis.call('HSET','big:h',i,i) end" 0
redis-cli --bigkeys; redis-cli MEMORY USAGE big:h
redis-cli DEL big:h      # xem "(x.xxs)" ở cuối
redis-cli SLOWLOG GET 1
redis-cli CLUSTER KEYSLOT "stock:sku1:{3}"`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'redis-cluster-hotkey',
  section: 'scale',
  order: 738,
  level: 'Senior',
  title: 'Redis Cluster: hot key & big key',
  short: 'Một shard 100% CPU trong khi các shard khác rảnh',
  summary:
    'Flash sale dồn mọi request vào một key nên một shard quá tải; tìm bằng --hotkeys/--bigkeys, xử lý bằng cache cục bộ, tách key thành N bản sao, đọc từ replica (READONLY) và chia nhỏ big key.',
  code: [
    { name: 'stock', lang: 'go', source: '', variants: STOCK, caption: 'Hiển thị kho (cache cục bộ) và mua (tách 8 bucket)' },
    { name: 'take.lua', lang: 'text', source: TAKE_LUA, caption: 'Lua trừ kho nguyên tử cho một bucket' },
    { name: 'runbook.sh', lang: 'shell', source: RUNBOOK, caption: 'redis-cli: tìm hot key, big key' },
    { name: 'redis.conf', lang: 'text', source: CONF, caption: 'LFU, lazyfree, slowlog' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'none', label: 'Hot key, chưa xử lý' },
        { value: 'local', label: 'Cache cục bộ trong app' },
        { value: 'split', label: 'Tách key thành 8 bucket' },
        { value: 'bigkey', label: 'Big key: DEL vs UNLINK' },
      ],
    },
  ],
  defaults: { scenario: 'none' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Ứng dụng' },
    { tone: 'kernel', label: 'Shard Redis · căng' },
    { tone: 'danger', label: 'Quá tải · bị chặn' },
    { tone: 'ok', label: 'Ổn · đã xử lý' },
  ],
};

export default lesson;
