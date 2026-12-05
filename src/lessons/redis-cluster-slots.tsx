import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, Wire, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Scenario = 'plain' | 'tag' | 'crossslot' | 'naive';

/** CRC16-XMODEM (đa thức 0x1021), đúng thuật toán Redis Cluster dùng. */
function crc16(s: string): number {
  let c = 0;
  for (let i = 0; i < s.length; i++) {
    c ^= s.charCodeAt(i) << 8;
    for (let b = 0; b < 8; b++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c;
}
/** Phần được băm: nội dung giữa '{' đầu tiên và '}' đầu tiên sau nó, nếu khác rỗng. */
function hashPart(key: string): string {
  const a = key.indexOf('{');
  if (a >= 0) {
    const b = key.indexOf('}', a + 1);
    if (b > a + 1) return key.slice(a + 1, b);
  }
  return key;
}
const slotOf = (key: string) => crc16(hashPart(key)) % 16384;

interface NodeDef {
  id: string;
  ip: string;
  lo: number;
  hi: number;
  tone: Tone;
}
const NODES: NodeDef[] = [
  { id: 'A', ip: '10.0.0.1', lo: 0, hi: 5460, tone: 'app' },
  { id: 'B', ip: '10.0.0.2', lo: 5461, hi: 10922, tone: 'net' },
  { id: 'C', ip: '10.0.0.3', lo: 10923, hi: 16383, tone: 'dns' },
];
const addr = (i: number) => `${NODES[i].ip}:6379`;

interface NodeS {
  st: string;
  tone: Tone;
  on: boolean;
}
interface Mark {
  slot: number;
  text: string;
  tone: Tone;
}
interface Hop {
  to: number;
  tone: Tone;
  dashed?: boolean;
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
  client: string;
  cache: [string, Tone];
  lines: [string, Tone][];
  nodes: NodeS[];
  marks: Mark[];
  hops: Hop[];
  term: TermLine[];
  tbl: Tbl;
  hl: string[];
}

/* ---------------- Code ---------------- */

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'cache.go',
    source: `// cache.go: đọc hồ sơ và giỏ hàng trên Redis Cluster (go-redis v9)
rdb := redis.NewClusterClient(&redis.ClusterOptions{ «init»
	Addrs:        []string{"10.0.0.1:6379", "10.0.0.2:6379", "10.0.0.3:6379"}, // chỉ là seed «init»
	MaxRedirects: 3, // theo MOVED/ASK tối đa 3 lần rồi báo lỗi «init»
}) // khởi động: gọi CLUSTER SLOTS, cache bảng slot → node «init»

// Client tự tính CRC16("user:42:profile") % 16384 = 9133 → gửi thẳng tới B
profile, err := rdb.Get(ctx, "user:42:profile").Result() «get»

// Sai: 3 key ở 3 slot khác nhau; go-redis gửi theo slot của key đầu → CROSSSLOT
vals, err := rdb.MGet(ctx, "user:42:profile", "user:42:cart", "user:42:orders").Result() «mget-bad»

// Đúng: hash tag {user:42} → cả 3 key cùng slot 15880, cùng node C
vals, err = rdb.MGet(ctx, "{user:42}:profile", "{user:42}:cart", "{user:42}:orders").Result() «mget-tag»

// MULTI/EXEC chỉ hợp lệ khi mọi key cùng slot
_, err = rdb.TxPipelined(ctx, func(p redis.Pipeliner) error { «atomic»
	p.HIncrBy(ctx, "{user:42}:cart", "sku:991", 1) «atomic»
	p.Expire(ctx, "{user:42}:cart", 7*24*time.Hour) «atomic»
	return nil «atomic»
}) «atomic»

// Sai: client thường đi qua load balancer, không biết slot là gì
lb := redis.NewClient(&redis.Options{Addr: "redis-lb:6379"}) «naive»
_, err = lb.Get(ctx, "user:42:profile").Result() // 2/3 số lần: "MOVED 9133 10.0.0.2:6379" «naive»
`,
  },
  node: {
    file: 'cache.ts',
    source: `// cache.ts: đọc hồ sơ và giỏ hàng trên Redis Cluster (ioredis)
const redis = new Redis.Cluster( «init»
  [{ host: "10.0.0.1", port: 6379 }, { host: "10.0.0.2", port: 6379 }], // chỉ là seed «init»
  { maxRedirections: 16, slotsRefreshTimeout: 2000 }, «init»
); // kết nối xong: CLUSTER SLOTS, cache bảng slot → node «init»

// CRC16("user:42:profile") % 16384 = 9133 → gửi thẳng tới B
const profile = await redis.get("user:42:profile"); «get»

// Sai: 3 slot khác nhau; ioredis gửi theo slot của key đầu → ReplyError CROSSSLOT «mget-bad»
await redis.mget("user:42:profile", "user:42:cart", "user:42:orders"); «mget-bad»

// Đúng: hash tag {user:42} → cùng slot 15880
await redis.mget("{user:42}:profile", "{user:42}:cart", "{user:42}:orders"); «mget-tag»

await redis.multi() // MULTI/EXEC: mọi key phải cùng slot «atomic»
  .hincrby("{user:42}:cart", "sku:991", 1) «atomic»
  .expire("{user:42}:cart", 7 * 24 * 3600) «atomic»
  .exec(); «atomic»

// Sai: new Redis() thường trỏ vào load balancer «naive»
await new Redis("redis://redis-lb:6379").get("user:42:profile"); // ReplyError: MOVED 9133 10.0.0.2:6379 «naive»
`,
  },
  java: {
    file: 'CartCache.java',
    source: `// application.yml (Spring Boot + Lettuce)
//   spring.data.redis.cluster.nodes: 10.0.0.1:6379,10.0.0.2:6379,10.0.0.3:6379 «init»
//   spring.data.redis.cluster.max-redirects: 3 «init»
//   spring.data.redis.lettuce.cluster.refresh.adaptive: true  // làm mới bảng slot khi gặp MOVED «init»

// CRC16("user:42:profile") % 16384 = 9133 → Lettuce gửi thẳng tới B
String profile = redis.opsForValue().get("user:42:profile"); «get»

// 3 slot khác nhau: Spring Data Redis không báo CROSSSLOT mà tự tách thành 3 lệnh «mget-bad»
// tới 3 node: chạy được nhưng 3 round-trip và không còn là một thao tác nguyên tử «mget-bad»
List<String> vals = redis.opsForValue().multiGet(List.of("user:42:profile", "user:42:cart", "user:42:orders")); «mget-bad»

// Đúng: hash tag {user:42} → cùng slot 15880, một lệnh MGET
List<String> tagged = redis.opsForValue().multiGet(List.of("{user:42}:profile", "{user:42}:cart", "{user:42}:orders")); «mget-tag»

// Chế độ cluster của Spring không hỗ trợ MULTI: dùng Lua, mọi KEYS phải cùng slot «atomic»
RedisScript<Long> ADD = RedisScript.of( «atomic»
    "redis.call('HINCRBY', KEYS[1], ARGV[1], 1) return redis.call('EXPIRE', KEYS[1], ARGV[2])", Long.class); «atomic»
redis.execute(ADD, List.of("{user:42}:cart"), "sku:991", "604800"); «atomic»

// Sai: client standalone trỏ vào load balancer «naive»
RedisClient.create("redis://redis-lb:6379").connect().sync().get("user:42:profile"); «naive»
// → RedisCommandExecutionException: MOVED 9133 10.0.0.2:6379 «naive»
`,
  },
  csharp: {
    file: 'CartCache.cs',
    source: `// CartCache.cs: StackExchange.Redis
var mux = await ConnectionMultiplexer.ConnectAsync("10.0.0.1:6379,10.0.0.2:6379,10.0.0.3:6379"); «init»
// Tự nhận ra cluster, tải bảng slot; tự theo MOVED/ASK và cập nhật bảng «init»
var db = mux.GetDatabase(); «init»

// CRC16("user:42:profile") % 16384 = 9133 → gửi thẳng tới B
var profile = await db.StringGetAsync("user:42:profile"); «get»

// 3 slot khác nhau: thư viện chặn ngay phía client bằng RedisCommandException «mget-bad»
// "Multi-key operations must involve a single slot" (cùng ý với CROSSSLOT của server) «mget-bad»
var vals = await db.StringGetAsync(new RedisKey[] { "user:42:profile", "user:42:cart", "user:42:orders" }); «mget-bad»

// Đúng: hash tag {user:42} → cùng slot 15880
var tagged = await db.StringGetAsync(new RedisKey[] { "{user:42}:profile", "{user:42}:cart", "{user:42}:orders" }); «mget-tag»

var tx = db.CreateTransaction(); // MULTI/EXEC: mọi key phải cùng slot «atomic»
_ = tx.HashIncrementAsync("{user:42}:cart", "sku:991", 1); «atomic»
_ = tx.KeyExpireAsync("{user:42}:cart", TimeSpan.FromDays(7)); «atomic»
await tx.ExecuteAsync(); «atomic»

// Bẫy: trỏ vào load balancer vẫn chạy vì thư viện đọc CLUSTER NODES rồi nối thẳng từng node, «naive»
// nhưng nếu node quảng bá IP nội bộ (Docker/NAT, thiếu cluster-announce-ip) thì app nhận «naive»
// MOVED 9133 10.0.0.2:6379 mà không nối tới được địa chỉ đó → lỗi kết nối «naive»
`,
  },
  rust: {
    file: 'cache.rs',
    source: `// cache.rs: redis-rs với tính năng "cluster-async"
let client = ClusterClient::new(vec!["redis://10.0.0.1:6379", "redis://10.0.0.2:6379", "redis://10.0.0.3:6379"])?; «init»
let mut con = client.get_async_connection().await?; // tải bảng slot, tự theo MOVED/ASK «init»

// CRC16("user:42:profile") % 16384 = 9133 → gửi thẳng tới B
let profile: Option<String> = con.get("user:42:profile").await?; «get»

// 3 slot khác nhau: một lệnh MGET thô bị server trả CROSSSLOT; thư viện có thể «mget-bad»
// tự tách theo slot nhưng khi đó không còn là một thao tác nguyên tử «mget-bad»
let vals: Vec<Option<String>> = con.mget(&["user:42:profile", "user:42:cart", "user:42:orders"]).await?; «mget-bad»

// Đúng: hash tag {user:42} → cùng slot 15880
let tagged: Vec<Option<String>> = con.mget(&["{user:42}:profile", "{user:42}:cart", "{user:42}:orders"]).await?; «mget-tag»

// Nguyên tử bằng Lua: mọi KEYS phải cùng slot «atomic»
let add = redis::Script::new("redis.call('HINCRBY', KEYS[1], ARGV[1], 1) return redis.call('EXPIRE', KEYS[1], ARGV[2])"); «atomic»
let _: i64 = add.key("{user:42}:cart").arg("sku:991").arg(604800).invoke_async(&mut con).await?; «atomic»

// Sai: client thường trỏ vào load balancer «naive»
let mut plain = redis::Client::open("redis://redis-lb:6379")?.get_multiplexed_async_connection().await?; «naive»
let r: redis::RedisResult<String> = plain.get("user:42:profile").await; // Err: MOVED 9133 10.0.0.2:6379 «naive»
`,
  },
};

const CLI = `# Cluster 3 master: ai giữ slot nào?
redis-cli --cluster check 10.0.0.1:6379
redis-cli -h 10.0.0.1 CLUSTER SHARDS      # Redis 7+, thay CLUSTER SLOTS
# Key nằm ở slot nào?
redis-cli -h 10.0.0.1 CLUSTER KEYSLOT user:42:profile     # 9133
redis-cli -h 10.0.0.1 CLUSTER KEYSLOT "{user:42}:cart"    # 15880
# Gõ nhầm node: không có -c thì chỉ thấy MOVED
redis-cli -h 10.0.0.1 GET user:42:profile
# -c: redis-cli tự đi theo MOVED/ASK
redis-cli -c -h 10.0.0.1 GET user:42:profile
# Lệnh nhiều key: mọi key phải cùng slot
redis-cli -h 10.0.0.2 MGET user:42:profile user:42:cart user:42:orders
redis-cli -h 10.0.0.3 MGET "{user:42}:profile" "{user:42}:cart" "{user:42}:orders"
# Slot chứa bao nhiêu key, key nào?
redis-cli -h 10.0.0.1 CLUSTER COUNTKEYSINSLOT 105
redis-cli -h 10.0.0.1 CLUSTER GETKEYSINSLOT 105 5
# Đếm lỗi theo loại: MOVED, ASK, CROSSSLOT (Redis 6.2+)
redis-cli -h 10.0.0.2 INFO errorstats
`;

const ln = (src: string, s: string) => src.split('\n').findIndex((l) => l.includes(s)) + 1;
const K = (a: string, b?: string) => `cluster.sh:${ln(CLI, a)}${b ? `-${ln(CLI, b)}` : ''}`;

/* ---------------- Mô phỏng ---------------- */

const TERM_MAX = 11;
const KEY_P = 'user:42:profile';
const KEY_C = 'user:42:cart';
const KEY_O = 'user:42:orders';
const SP = slotOf(KEY_P); // 9133 → B
const SC = slotOf(KEY_C); // 12984 → C
const SO = slotOf(KEY_O); // 3309 → A
const ST = slotOf('{user:42}:cart'); // 15880 → C

function getScenario(v: unknown): Scenario {
  return (['plain', 'tag', 'crossslot', 'naive'] as const).find((x) => x === v) ?? 'plain';
}

function build(inputs: Record<string, unknown>) {
  const sc = getScenario(inputs.scenario);
  const r = recorder<S>({
    client: sc === 'naive' ? 'app: client thường qua LB' : 'app: client cluster',
    cache: ['bảng slot: chưa có', 'muted'],
    lines: [],
    nodes: NODES.map(() => ({ st: 'sẵn sàng', tone: 'ok' as Tone, on: false })),
    marks: [],
    hops: [],
    term: [],
    tbl: { title: '', head: [], rows: [], hl: [], tone: 'muted' },
    hl: [],
  });
  const s = r.state;
  const term = (cmd: string, out: (string | TermLine)[]) => {
    s.term = [...s.term, { t: cmd, k: 'cmd' as const }, ...out.map((o) => (typeof o === 'string' ? { t: o } : o))].slice(-TERM_MAX);
  };
  const tbl = (title: string, head: string[], rows: string[][], hl: number[] = [], tone: Tone = 'muted') => {
    s.tbl = { title, head, rows, hl, tone };
  };
  const reset = () => {
    s.nodes = NODES.map(() => ({ st: 'sẵn sàng', tone: 'ok' as Tone, on: false }));
    s.hops = [];
  };
  const node = (i: number, st: string, tone: Tone) => {
    s.nodes[i] = { st, tone, on: true };
  };
  const mark = (key: string, tone: Tone = 'app', text?: string) => ({ slot: slotOf(key), text: text ?? `${key} → ${slotOf(key)}`, tone });

  /* ---------- Phần chung ---------- */
  r.step(
    {
      title: 'Cluster 3 master chia nhau 16384 slot',
      note: (
        <>
          <p>
            Redis Cluster không chia <b>key</b> trực tiếp cho node. Nó chia <b>16384 hash slot</b>: mỗi master giữ một hoặc vài dải slot, mỗi key
            thuộc đúng một slot. Lúc tạo cluster bằng <code>redis-cli --cluster create</code> với 3 master, các dải là 0–5460, 5461–10922 và
            10923–16383.
          </p>
          <p>
            Mỗi master thường có một replica (bài <a href="#/lesson/redis-cluster-failover">failover</a>). Ở bài này ta chỉ nhìn master, vì chỉ
            master nhận ghi và quyết định slot.
          </p>
        </>
      ),
      code: K('redis-cli --cluster check'),
      log: log.os('cluster_state:ok · cluster_slots_assigned:16384 · 3 master'),
    },
    () => {
      term('$ redis-cli --cluster check 10.0.0.1:6379', [
        '10.0.0.1:6379 (a1f3c2d4...) -> 1894021 keys | 5461 slots | 1 slaves.',
        '10.0.0.2:6379 (b7e90a11...) -> 1901377 keys | 5462 slots | 1 slaves.',
        '10.0.0.3:6379 (c40d5e2f...) -> 1897602 keys | 5461 slots | 1 slaves.',
        { t: '[OK] All 16384 slots covered.', k: 'ok' },
      ]);
      s.hl = ['bar'];
      tbl('Bảng slot', ['node', 'dải slot', 'số slot'], [
        ['A 10.0.0.1', '0–5460', '5461'],
        ['B 10.0.0.2', '5461–10922', '5462'],
        ['C 10.0.0.3', '10923–16383', '5461'],
      ]);
    },
  );

  r.step(
    {
      title: `CRC16(key) mod 16384 = slot`,
      note: (
        <>
          <p>
            Slot của một key = <code>CRC16(key) mod 16384</code> (CRC16 bản XMODEM). 16384 = 2<sup>14</sup> nên phép mod chỉ là lấy 14 bit thấp. Ai
            cũng tính được: client, redis-cli, mọi node đều ra cùng con số, không cần hỏi ai.
          </p>
          <p>
            <code>{KEY_P}</code> → slot <b>{SP}</b>, nằm trong dải 5461–10922 của <b>B</b>. Lệnh <code>CLUSTER KEYSLOT</code> cho bạn kiểm tra
            nhanh mà không cần biết CRC16.
          </p>
        </>
      ),
      code: K('CLUSTER KEYSLOT user:42:profile'),
      log: log.app(`CLUSTER KEYSLOT ${KEY_P} → ${SP}`),
    },
    () => {
      term(`$ redis-cli -h 10.0.0.1 CLUSTER KEYSLOT ${KEY_P}`, [`(integer) ${SP}`]);
      s.marks = [mark(KEY_P)];
      s.hl = ['bar'];
      s.lines = [
        [`CRC16("${KEY_P}")`, 'muted'],
        [`= 0x${crc16(KEY_P).toString(16).toUpperCase()} (${crc16(KEY_P)})`, 'muted'],
        [`mod 16384 = ${SP} → node B`, 'net'],
      ];
    },
  );

  r.step(
    {
      title: 'Vì sao có tầng slot ở giữa?',
      note: (
        <>
          <p>
            Nếu băm thẳng <code>hash(key) mod 3</code> thì thêm node thứ 4 làm gần 75% key đổi chỗ (bài <a href="#/lesson/sharding">sharding</a>).
            Với slot, key luôn ở nguyên slot của nó; thêm node chỉ là <b>chuyển vài slot</b> sang node mới (bài{' '}
            <a href="#/lesson/redis-cluster-resharding">thêm node & di chuyển slot</a>). Ý tưởng giống vnode trong{' '}
            <a href="#/lesson/consistent-hashing">consistent hashing</a>, nhưng số "vnode" cố định là 16384.
          </p>
          <p className="muted">
            Vì sao 16384 mà không 65536? Mỗi gói heartbeat giữa các node mang bitmap slot của node gửi: 16384 bit = 2 KB, còn 65536 bit = 8 KB. Với
            khuyến nghị tối đa khoảng 1000 node, 16384 slot là đủ mịn.
          </p>
        </>
      ),
      log: log.os('bitmap slot trong heartbeat: 16384 bit = 2 KB'),
    },
    () => {
      s.lines = [];
      tbl('Thêm node thứ 4', ['cách chia', 'key phải chuyển'], [
        ['hash(key) mod N', '~75%'],
        ['16384 slot', '~25% (chỉ slot được chuyển)'],
      ], [1], 'ok');
    },
  );

  /* ---------- Nhánh ---------- */
  if (sc === 'plain') {
    r.step(
      {
        title: 'Gõ nhầm node: -MOVED 9133 10.0.0.2:6379',
        note: (
          <>
            <p>
              Gửi <code>GET {KEY_P}</code> tới A. A không giữ slot {SP}, và Redis Cluster <b>không proxy</b> hộ: A trả lỗi{' '}
              <code>
                -MOVED {SP} {addr(1)}
              </code>{' '}
              rồi thôi. Lỗi này mang đủ thông tin: slot nào, node nào đang giữ nó.
            </p>
            <p>
              redis-cli không có <code>-c</code> coi đó là lỗi và in ra <code>(error) MOVED …</code>. Đây là cách nhanh nhất để biết bạn đang
              nói chuyện với cluster.
            </p>
          </>
        ),
        code: K('redis-cli -h 10.0.0.1 GET user:42:profile'),
        log: log.warn(`10.0.0.1 → -MOVED ${SP} ${addr(1)}`),
      },
      () => {
        reset();
        node(0, `-MOVED ${SP} → B`, 'danger');
        s.hops = [{ to: 0, tone: 'danger' }];
        s.lines = [[`GET ${KEY_P}`, 'app'], ['gửi tới A (sai node)', 'danger'], [`← MOVED ${SP} ${addr(1)}`, 'danger']];
        term(`$ redis-cli -h 10.0.0.1 GET ${KEY_P}`, [{ t: `(error) MOVED ${SP} ${addr(1)}`, k: 'err' }]);
        s.hl = ['client', 'nodes'];
      },
    );
    r.step(
      {
        title: 'redis-cli -c: tự đi theo MOVED',
        note: (
          <>
            <p>
              Với <code>-c</code> (cluster mode), redis-cli đọc MOVED, mở kết nối tới <code>{addr(1)}</code> và gửi lại lệnh. Kết quả đúng, nhưng
              tốn <b>2 round-trip</b>. Lần sau redis-cli vẫn hỏi lại từ đầu vì nó không giữ bảng slot đầy đủ.
            </p>
          </>
        ),
        code: K('redis-cli -c -h 10.0.0.1'),
        log: log.ok(`-> Redirected to slot [${SP}] located at ${addr(1)}`),
      },
      () => {
        reset();
        node(0, `-MOVED ${SP}`, 'kernel');
        node(1, 'trả giá trị', 'ok');
        s.hops = [{ to: 0, tone: 'kernel' }, { to: 1, tone: 'ok', dashed: true }];
        s.lines = [[`GET ${KEY_P}`, 'app'], ['A → MOVED → thử lại ở B', 'kernel'], ['2 round-trip', 'kernel']];
        term(`$ redis-cli -c -h 10.0.0.1 GET ${KEY_P}`, [`-> Redirected to slot [${SP}] located at ${addr(1)}`, { t: '"{\\"name\\":\\"Lan\\",\\"tier\\":\\"gold\\"}"', k: 'ok' }]);
      },
    );
    r.step(
      {
        title: 'Client thông minh: tải bảng slot một lần',
        note: (
          <>
            <p>
              Thư viện cluster (go-redis <code>ClusterClient</code>, ioredis <code>Cluster</code>, Lettuce, StackExchange.Redis…) khi khởi động
              gọi <code>CLUSTER SLOTS</code> hoặc <code>CLUSTER SHARDS</code> (Redis 7+) tới một node seed, rồi giữ trong RAM bảng{' '}
              <b>16384 slot → node</b>, kèm một pool kết nối tới từng node.
            </p>
            <p className="muted">Danh sách Addrs chỉ là seed để hỏi topology; không cần liệt kê đủ mọi node.</p>
          </>
        ),
        code: 'client:@init',
        log: log.app('CLUSTER SHARDS → 3 shard, cache bảng slot'),
      },
      () => {
        reset();
        node(0, 'trả topology', 'app');
        s.hops = [{ to: 0, tone: 'app' }];
        s.cache = ['bảng slot: 3 dải · đã cache', 'ok'];
        s.lines = [['CLUSTER SHARDS → seed A', 'app'], ['cache 16384 slot → node', 'ok']];
        term('$ redis-cli -h 10.0.0.1 CLUSTER SHARDS | grep -A1 slots', ['"slots"', '1) (integer) 0  2) (integer) 5460', '...']);
        s.hl = ['client'];
      },
    );
    r.step(
      {
        title: 'Tự tính slot, gửi thẳng đúng node: 1 round-trip',
        note: (
          <>
            <p>
              Mỗi lệnh: client tính <code>CRC16</code> ngay trong process (vài chục nano giây), tra bảng ra B, gửi qua kết nối sẵn có tới B. Không
              MOVED, không node trung gian: độ trễ giống hệt Redis một máy.
            </p>
            <p>
              Đó là lý do Redis Cluster mở rộng gần tuyến tính: không có router hay proxy ở giữa, mỗi node chỉ phục vụ slot của nó.
            </p>
          </>
        ),
        code: 'client:@get',
        log: log.ok(`GET ${KEY_P} → B trực tiếp · 0,3 ms`),
      },
      () => {
        reset();
        node(1, 'trả giá trị · 0,3 ms', 'ok');
        s.hops = [{ to: 1, tone: 'ok' }];
        s.lines = [[`GET ${KEY_P}`, 'app'], [`slot ${SP} → B (tra bảng)`, 'net'], ['1 round-trip · 0,3 ms', 'ok']];
      },
    );
    r.step(
      {
        title: 'Khi nào client vẫn gặp MOVED?',
        note: (
          <>
            <p>
              Bảng slot trong client có thể <b>cũ</b>: slot vừa chuyển sang node mới khi reshard, replica được nâng lên master khi failover, hoặc
              node đổi IP. Khi đó node cũ trả MOVED, client đi theo, <b>cập nhật slot đó</b> và (tuỳ thư viện) tải lại toàn bộ bảng ở nền.
            </p>
            <p>
              Vậy với client thông minh, MOVED là <b>tín hiệu cập nhật</b>, không phải lỗi. Theo dõi <code>errorstat_MOVED</code> trong{' '}
              <code>INFO errorstats</code>: tăng vọt lúc bình thường nghĩa là có client không cache bảng slot.
            </p>
          </>
        ),
        code: K('INFO errorstats'),
        log: log.os('errorstat_MOVED:count=12 (chỉ lúc reshard)'),
      },
      () => {
        reset();
        s.lines = [];
        term('$ redis-cli -h 10.0.0.2 INFO errorstats', ['# Errorstats', 'errorstat_MOVED:count=12', 'errorstat_CROSSSLOT:count=0']);
        tbl('Client nhận MOVED khi', ['sự kiện', 'client làm gì'], [
          ['reshard xong slot', 'sửa 1 slot, gửi lại'],
          ['failover', 'tải lại bảng'],
          ['thêm / bớt node', 'tải lại bảng'],
        ], [], 'kernel');
        s.hl = ['term'];
      },
    );
  } else if (sc === 'tag') {
    r.step(
      {
        title: 'Ba key của cùng một user rơi vào ba node',
        note: (
          <>
            <p>
              Hồ sơ, giỏ hàng, đơn hàng của user 42 đặt tên bình thường thì CRC16 rải chúng ra ba slot: {SO} (A), {SP} (B), {SC} (C). Rải đều là điều
              tốt cho tải, nhưng mọi thao tác cần <b>nhiều key cùng lúc</b> (MGET, MULTI, Lua) giờ không làm được trong một lệnh.
            </p>
          </>
        ),
        code: K('CLUSTER KEYSLOT user:42:profile'),
        log: log.warn(`slot: orders ${SO} · profile ${SP} · cart ${SC}`),
      },
      () => {
        s.marks = [mark(KEY_O, 'app'), mark(KEY_P, 'net'), mark(KEY_C, 'dns')];
        s.lines = [[`${KEY_O} → ${SO} (A)`, 'app'], [`${KEY_P} → ${SP} (B)`, 'net'], [`${KEY_C} → ${SC} (C)`, 'dns']];
        s.hl = ['bar'];
      },
    );
    r.step(
      {
        title: 'Hash tag: chỉ băm phần trong {…}',
        note: (
          <>
            <p>
              Nếu key có <code>{'{'}</code> và sau nó có <code>{'}'}</code>, mà giữa hai dấu <b>không rỗng</b>, Redis chỉ băm phần ở giữa. Mọi key
              có cùng tag thì cùng slot:
            </p>
            <ul>
              <li>
                <code>{'{user:42}'}:cart</code> → băm <code>user:42</code> → {ST}
              </li>
              <li>
                <code>{'{user:42}{x}'}</code> → vẫn chỉ <code>user:42</code> (lấy cặp đầu tiên)
              </li>
              <li>
                <code>{'{}foo'}</code>, <code>{'foo{}{bar}'}</code> → cặp đầu rỗng nên băm <b>cả key</b>
              </li>
            </ul>
          </>
        ),
        code: K('CLUSTER KEYSLOT "{user:42}:cart"'),
        log: log.app(`CLUSTER KEYSLOT {user:42}:cart → ${ST}`),
      },
      () => {
        s.marks = [mark('{user:42}:cart', 'dns', `{user:42}:* → ${ST}`)];
        term('$ redis-cli -h 10.0.0.1 CLUSTER KEYSLOT "{user:42}:cart"', [`(integer) ${ST}`]);
        tbl('Phần được băm', ['key', 'băm', 'slot'], [
          ['{user:42}:cart', 'user:42', String(ST)],
          ['{user:42}{x}', 'user:42', String(slotOf('{user:42}{x}'))],
          ['{}foo', '{}foo', String(slotOf('{}foo'))],
          ['foo{}{bar}', 'foo{}{bar}', String(slotOf('foo{}{bar}'))],
        ], [0, 1], 'dns');
        s.lines = [];
      },
    );
    r.step(
      {
        title: 'MGET ba key cùng tag: một lệnh, một node',
        note: (
          <>
            <p>
              <code>{'{user:42}'}:profile</code>, <code>:cart</code>, <code>:orders</code> đều ở slot {ST} của C. Client gửi một lệnh MGET tới C, nhận
              về 3 giá trị trong một round-trip.
            </p>
            <p className="muted">Đổi tên key đang có là một cuộc di chuyển dữ liệu: xem nhánh "MGET sai" để biết vì sao không RENAME được.</p>
          </>
        ),
        code: 'client:@mget-tag',
        log: log.ok(`MGET {user:42}:* → C · 3 giá trị · 1 RTT`),
      },
      () => {
        reset();
        node(2, 'MGET → 3 giá trị', 'ok');
        s.hops = [{ to: 2, tone: 'ok' }];
        s.cache = ['bảng slot: 3 dải · đã cache', 'ok'];
        s.lines = [['MGET {user:42}:profile …', 'app'], [`cả 3 key: slot ${ST} → C`, 'dns'], ['1 round-trip', 'ok']];
        term('10.0.0.3:6379> MGET {user:42}:profile {user:42}:cart {user:42}:orders', ['1) "{\\"name\\":\\"Lan\\"}"', '2) (nil)', '3) "ord_9f1,ord_a07"']);
        s.hl = ['client', 'nodes'];
      },
    );
    r.step(
      {
        title: 'MULTI/EXEC và Lua chạy được khi cùng slot',
        note: (
          <>
            <p>
              Giao dịch và script chỉ chạy trên <b>một</b> node, nên Redis yêu cầu mọi key thuộc cùng một slot. Thêm sản phẩm vào giỏ rồi gia hạn TTL
              trong một MULTI: hợp lệ vì cả hai lệnh dùng <code>{'{user:42}'}:cart</code>.
            </p>
            <p className="muted">
              Script Lua phải khai báo mọi key qua <code>KEYS[]</code>; tự ghép tên key trong script thì cluster không kiểm được và có thể chạm key
              ở node khác.
            </p>
          </>
        ),
        code: 'client:@atomic',
        log: log.ok('EXEC → 2 lệnh, cùng slot 15880'),
      },
      () => {
        reset();
        node(2, 'EXEC: 2 lệnh', 'ok');
        s.hops = [{ to: 2, tone: 'ok' }];
        term('10.0.0.3:6379> MULTI', ['OK']);
        term('10.0.0.3:6379(TX)> HINCRBY {user:42}:cart sku:991 1', ['QUEUED']);
        term('10.0.0.3:6379(TX)> EXPIRE {user:42}:cart 604800', ['QUEUED']);
        term('10.0.0.3:6379(TX)> EXEC', [{ t: '1) (integer) 1   2) (integer) 1', k: 'ok' }]);
        s.lines = [['MULTI · HINCRBY · EXPIRE', 'app'], [`cùng slot ${ST} → C`, 'dns'], ['nguyên tử', 'ok']];
      },
    );
    r.step(
      {
        title: 'Cái giá: tag quá rộng tạo slot nóng',
        note: (
          <>
            <p>
              Tag theo <b>thực thể</b> (một user, một giỏ hàng): mỗi tag nhỏ, hàng triệu tag rải đều 16384 slot. Tag theo <b>loại dữ liệu</b> như{' '}
              <code>{'{orders}'}:1</code>, <code>{'{orders}'}:2</code>… thì mọi đơn hàng dồn vào slot {slotOf('{orders}:1')} trên node A: một node
              ôm hết bộ nhớ và tải, không thể chia thêm vì một slot không bao giờ bị tách.
            </p>
          </>
        ),
        code: K('CLUSTER COUNTKEYSINSLOT 105', 'CLUSTER GETKEYSINSLOT 105'),
        log: log.warn('slot 105: 48.000.000 key trên một node'),
      },
      () => {
        reset();
        node(0, 'slot 105: 48 tr key', 'danger');
        s.marks = [mark('{orders}:1', 'danger', `{orders}:* → ${slotOf('{orders}:1')}`)];
        term('$ redis-cli -h 10.0.0.1 CLUSTER COUNTKEYSINSLOT 105', [{ t: '(integer) 48000000', k: 'err' }]);
        tbl('Chọn tag', ['tag', 'kết quả'], [
          ['{user:42}', 'mỗi user một slot, đều'],
          ['{orders}', 'mọi đơn → slot 105'],
          ['{2026-12-05}', 'cả ngày → 1 node'],
        ], [1, 2], 'danger');
        s.lines = [];
        s.hl = ['nodes'];
      },
    );
  } else if (sc === 'crossslot') {
    r.step(
      {
        title: 'MGET 3 key khác slot → CROSSSLOT',
        note: (
          <>
            <p>
              Client gửi MGET theo slot của key đầu tiên ({SP}, node B). B thấy 3 key thuộc 3 slot khác nhau và từ chối cả lệnh:{' '}
              <code>-CROSSSLOT Keys in request don't hash to the same slot</code>. Không có giá trị nào được trả về, kể cả key B đang giữ.
            </p>
            <p className="muted">
              Một số thư viện (Spring Data Redis, StackExchange.Redis) chặn hoặc tự tách phía client, nhưng ở mức giao thức đây là lỗi.
            </p>
          </>
        ),
        code: 'client:@mget-bad',
        log: log.warn("-CROSSSLOT Keys in request don't hash to the same slot"),
      },
      () => {
        reset();
        node(1, '-CROSSSLOT', 'danger');
        s.hops = [{ to: 1, tone: 'danger' }];
        s.cache = ['bảng slot: 3 dải · đã cache', 'ok'];
        s.marks = [mark(KEY_O, 'app'), mark(KEY_P, 'net'), mark(KEY_C, 'dns')];
        s.lines = [['MGET profile cart orders', 'app'], [`slot ${SP}, ${SC}, ${SO}`, 'danger'], ['← CROSSSLOT', 'danger']];
        term(`10.0.0.2:6379> MGET ${KEY_P} ${KEY_C} ${KEY_O}`, [{ t: "(error) CROSSSLOT Keys in request don't hash to the same slot", k: 'err' }]);
        s.hl = ['client', 'nodes'];
      },
    );
    r.step(
      {
        title: 'Cùng node vẫn lỗi: kiểm theo slot, không theo node',
        note: (
          <>
            <p>
              <code>{KEY_P}</code> (slot {SP}) và <code>product:991</code> (slot {slotOf('product:991')}) đều nằm trên B. MGET vẫn bị CROSSSLOT. Redis
              kiểm "cùng slot" chứ không kiểm "cùng node", vì hai slot đó có thể bị chuyển sang hai node khác nhau bất cứ lúc nào. Code "chạy được trên
              staging" có thể là do may mắn.
            </p>
          </>
        ),
        log: log.warn(`MGET slot ${SP} + ${slotOf('product:991')} (cùng B) → CROSSSLOT`),
      },
      () => {
        reset();
        node(1, `${SP} + ${slotOf('product:991')}: lỗi`, 'danger');
        s.hops = [{ to: 1, tone: 'danger' }];
        s.marks = [mark(KEY_P, 'net', `${SP}`), mark('product:991', 'danger', `${slotOf('product:991')}`)];
        s.lines = [[`MGET ${KEY_P} product:991`, 'app'], ['cùng node B, khác slot', 'danger'], ['← CROSSSLOT', 'danger']];
        term(`10.0.0.2:6379> MGET ${KEY_P} product:991`, [{ t: "(error) CROSSSLOT Keys in request don't hash to the same slot", k: 'err' }]);
      },
    );
    r.step(
      {
        title: 'MULTI/EXEC, Lua, RENAME cũng vậy',
        note: (
          <>
            <p>
              Mọi lệnh hay nhóm lệnh đụng nhiều key đều theo cùng luật: <code>EXEC</code> có lệnh thuộc slot khác bị huỷ cả giao dịch;{' '}
              <code>EVAL</code> khai báo KEYS ở hai slot bị từ chối; <code>RENAME</code>, <code>SMOVE</code>, <code>SUNIONSTORE</code> sang key ở slot
              khác cũng CROSSSLOT.
            </p>
            <p>
              Hệ quả thực tế: muốn đổi <code>user:42:cart</code> thành <code>{'{user:42}'}:cart</code> thì không RENAME được, phải đọc rồi ghi sang key
              mới (dual write, đọc cả hai trong thời gian chuyển).
            </p>
          </>
        ),
        log: log.warn('EXEC / EVAL / RENAME khác slot → CROSSSLOT'),
      },
      () => {
        reset();
        node(1, 'EXEC bị huỷ', 'danger');
        s.hops = [{ to: 1, tone: 'danger' }];
        term('10.0.0.2:6379> MULTI', ['OK']);
        term(`10.0.0.2:6379(TX)> SET ${KEY_P} v1`, ['QUEUED']);
        term('10.0.0.2:6379(TX)> SET product:991 v2', ['QUEUED']);
        term('10.0.0.2:6379(TX)> EXEC', [{ t: "(error) CROSSSLOT Keys in request don't hash to the same slot", k: 'err' }]);
        term(`10.0.0.2:6379> RENAME ${KEY_P} {user:42}:profile`, [{ t: "(error) CROSSSLOT Keys in request don't hash to the same slot", k: 'err' }]);
        s.lines = [['MULTI · 2 SET khác slot', 'app'], ['← EXEC: CROSSSLOT', 'danger']];
      },
    );
    r.step(
      {
        title: 'Cách sửa 1: tách theo slot (mất tính nguyên tử)',
        note: (
          <>
            <p>
              Nếu chỉ cần <b>đọc</b> nhiều key và không cần ảnh chụp nhất quán: nhóm key theo node, gửi pipeline song song tới từng node rồi gộp kết quả.
              Spring Data Redis và một số thư viện làm sẵn việc này. Đổi lại: 3 node = 3 request, độ trễ bằng node chậm nhất, và giữa các lần đọc dữ
              liệu có thể đổi.
            </p>
          </>
        ),
        log: log.app('pipeline song song tới A, B, C → gộp 3 giá trị'),
      },
      () => {
        reset();
        node(0, `GET ${KEY_O}`, 'kernel');
        node(1, `GET ${KEY_P}`, 'kernel');
        node(2, `GET ${KEY_C}`, 'kernel');
        s.hops = [{ to: 0, tone: 'kernel' }, { to: 1, tone: 'kernel' }, { to: 2, tone: 'kernel' }];
        s.lines = [['3 GET song song', 'kernel'], ['3 node, không nguyên tử', 'kernel'], ['trễ = node chậm nhất', 'kernel']];
        tbl('Hai cách sửa', ['', 'tách theo slot', 'hash tag'], [
          ['số request', '1 / node', '1'],
          ['nguyên tử', 'không', 'có'],
          ['đổi tên key', 'không', 'có (di chuyển)'],
        ], [], 'kernel');
      },
    );
    r.step(
      {
        title: 'Cách sửa 2: thiết kế key với hash tag',
        note: (
          <>
            <p>
              Nếu các key luôn đi cùng nhau (giỏ hàng + tồn kho giữ chỗ của user, rate limit nhiều cửa sổ, lock + dữ liệu được lock), đặt chúng cùng
              tag ngay từ đầu: <code>{'{user:42}'}:profile</code>, <code>{'{user:42}'}:cart</code>. MGET, MULTI, Lua đều hợp lệ và chỉ tốn 1 round-trip.
            </p>
            <p className="muted">Theo dõi <code>errorstat_CROSSSLOT</code>: khác 0 nghĩa là có đoạn code đang gửi lệnh nhiều key sai.</p>
          </>
        ),
        code: 'client:@mget-tag',
        log: log.ok(`MGET {user:42}:* → C · slot ${ST}`),
      },
      () => {
        reset();
        node(2, 'MGET → 3 giá trị', 'ok');
        s.hops = [{ to: 2, tone: 'ok' }];
        s.marks = [mark('{user:42}:cart', 'ok', `{user:42}:* → ${ST}`)];
        s.lines = [['MGET {user:42}:profile …', 'app'], [`slot ${ST} → C`, 'dns'], ['1 round-trip, nguyên tử', 'ok']];
        term('$ redis-cli -h 10.0.0.2 INFO errorstats', ['errorstat_CROSSSLOT:count=18234', 'errorstat_MOVED:count=3']);
      },
    );
  } else {
    r.step(
      {
        title: 'Client thường đi qua load balancer',
        note: (
          <>
            <p>
              Một lỗi cấu hình rất hay gặp: app dùng client Redis thường (không phải chế độ cluster), trỏ vào <code>redis-lb:6379</code>, LB chia vòng
              tròn tới 3 node. Client không biết slot là gì.
            </p>
            <p>
              Mỗi lệnh có xác suất 1/3 rơi đúng node. 2/3 còn lại nhận <code>-MOVED</code>, mà client thường coi đó là <b>lỗi</b> và ném ra cho app.
            </p>
          </>
        ),
        code: 'client:@naive',
        log: log.warn(`GET ${KEY_P} qua LB → A → MOVED ${SP} ${addr(1)}`),
      },
      () => {
        reset();
        node(0, `-MOVED ${SP}`, 'danger');
        s.hops = [{ to: 0, tone: 'danger' }];
        s.cache = ['bảng slot: không có', 'danger'];
        s.lines = [[`GET ${KEY_P}`, 'app'], ['LB chọn A (ngẫu nhiên)', 'muted'], [`← MOVED ${SP}: ném lỗi`, 'danger']];
        term('app.log', [{ t: `ERROR redis: MOVED ${SP} ${addr(1)}`, k: 'err' }]);
        s.hl = ['client'];
      },
    );
    r.step(
      {
        title: '67% request lỗi',
        note: (
          <>
            <p>
              Với 30.000 lệnh/giây chia đều, chỉ khoảng 10.000 rơi đúng node. Lỗi trông ngẫu nhiên, "lúc được lúc không", nên dễ bị nghi là mạng chập
              chờn. Dấu hiệu nhận ra ngay: log có chữ <code>MOVED</code>, và <code>errorstat_MOVED</code> trên mọi node tăng đều.
            </p>
          </>
        ),
        code: K('INFO errorstats'),
        log: log.warn('errorstat_MOVED tăng ~20.000/s trên toàn cluster'),
      },
      () => {
        reset();
        node(0, '2/3 → MOVED', 'danger');
        node(1, '2/3 → MOVED', 'danger');
        node(2, '2/3 → MOVED', 'danger');
        s.hops = [{ to: 0, tone: 'danger' }, { to: 1, tone: 'danger' }, { to: 2, tone: 'danger' }];
        term('$ redis-cli -h 10.0.0.2 INFO errorstats', [{ t: 'errorstat_MOVED:count=4127733', k: 'err' }]);
        tbl('30.000 lệnh/s qua LB', ['', 'lệnh/s', 'tỉ lệ'], [
          ['đúng node', '10.000', '33%'],
          ['nhận MOVED', '20.000', '67%'],
        ], [1], 'danger');
        s.lines = [['30.000 lệnh/s', 'app'], ['20.000 lệnh/s lỗi MOVED', 'danger']];
      },
    );
    r.step(
      {
        title: 'Tự đi theo MOVED nhưng không cache',
        note: (
          <>
            <p>
              Ai đó "vá" bằng cách bắt lỗi MOVED rồi gửi lại tới địa chỉ trong lỗi. Hết lỗi, nhưng 2/3 lệnh tốn <b>2 round-trip</b> và thường phải mở
              kết nối mới. Trung bình 1,67 round-trip mỗi lệnh; p99 tăng mạnh vì lần mở kết nối TCP.
            </p>
          </>
        ),
        log: log.warn('p50 0,3 → 0,6 ms · p99 1,2 → 4,8 ms'),
      },
      () => {
        reset();
        node(0, `-MOVED ${SP}`, 'kernel');
        node(1, 'trả giá trị', 'ok');
        s.hops = [{ to: 0, tone: 'kernel' }, { to: 1, tone: 'ok', dashed: true }];
        s.lines = [[`GET ${KEY_P}`, 'app'], ['A → MOVED → B', 'kernel'], ['~1,67 round-trip / lệnh', 'kernel']];
        tbl('Độ trễ GET', ['client', 'p50', 'p99'], [
          ['qua LB, theo MOVED', '0,6 ms', '4,8 ms'],
          ['cluster, cache slot', '0,3 ms', '1,2 ms'],
        ], [0], 'kernel');
      },
    );
    r.step(
      {
        title: 'Sửa: client cluster cache bảng slot',
        note: (
          <>
            <p>
              Dùng client chế độ cluster, trỏ thẳng vào các node (hoặc một DNS trả về IP node), không qua LB. Client tải bảng slot một lần rồi gửi mỗi
              lệnh thẳng tới node giữ slot. MOVED chỉ xuất hiện khi topology đổi.
            </p>
          </>
        ),
        code: 'client:@init',
        log: log.ok('ClusterClient: 0 MOVED · 1 round-trip'),
      },
      () => {
        reset();
        node(1, 'trả giá trị · 0,3 ms', 'ok');
        s.hops = [{ to: 1, tone: 'ok' }];
        s.client = 'app: client cluster';
        s.cache = ['bảng slot: 3 dải · đã cache', 'ok'];
        s.lines = [[`GET ${KEY_P}`, 'app'], [`slot ${SP} → B (tra bảng)`, 'net'], ['1 round-trip · 0 MOVED', 'ok']];
        s.hl = ['client'];
      },
    );
    r.step(
      {
        title: 'Làm mới bảng slot: đừng để 500 pod cùng hỏi',
        note: (
          <>
            <p>
              Khi failover, mọi client cùng nhận MOVED một lúc. Nếu mỗi MOVED kích hoạt một lần <code>CLUSTER SLOTS</code> thì 500 pod × vài trăm kết
              nối có thể dội hàng nghìn lệnh topology vào cluster đúng lúc nó yếu nhất.
            </p>
            <p>
              Thư viện tốt sửa slot bị MOVED ngay, còn tải lại toàn bộ bảng thì có giới hạn tần suất (Lettuce: adaptive refresh có timeout, ioredis:{' '}
              <code>slotsRefreshInterval</code>). Kiểm tra cấu hình này trước khi lên production.
            </p>
          </>
        ),
        log: log.os('topology refresh: tối đa 1 lần / 30 s mỗi client'),
      },
      () => {
        reset();
        tbl('Chiến lược làm mới', ['khi', 'làm gì'], [
          ['nhận MOVED', 'sửa slot đó ngay'],
          ['nhiều MOVED liên tiếp', 'tải lại bảng (giới hạn)'],
          ['định kỳ', 'tải lại, vd 60 s'],
        ], [0], 'ok');
        s.lines = [];
      },
    );
  }

  const sum: Record<Scenario, ReactNode> = {
    plain: 'Slot = CRC16(key) mod 16384. Node không proxy: nhầm node thì nhận MOVED kèm địa chỉ đúng. Client cluster cache bảng slot nên gần như luôn 1 round-trip; MOVED chỉ là tín hiệu cập nhật bảng.',
    tag: 'Hash tag {…} gom các key liên quan vào cùng slot để dùng MGET, MULTI, Lua. Tag theo thực thể (user, giỏ hàng), đừng tag theo loại dữ liệu kẻo tạo slot nóng không chia được.',
    crossslot: 'Lệnh nhiều key, MULTI, Lua, RENAME đều đòi cùng slot, không phải cùng node. Sửa bằng hash tag nếu cần nguyên tử, hoặc tách theo slot nếu chỉ cần đọc.',
    naive: 'Client thường sau load balancer biến 2/3 request thành lỗi MOVED. Dùng client cluster, nối thẳng các node, cache bảng slot và giới hạn tần suất làm mới.',
  };
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>{sum[sc]}</p>
          <p>
            Thử đổi <b>Tình huống</b> để xem các phần còn lại. Bài tiếp: <a href="#/lesson/redis-cluster-resharding">thêm node và di chuyển slot</a>.
          </p>
        </>
      ),
      log: log.ok('slot = CRC16(key) mod 16384'),
    },
    () => {
      reset();
      s.hl = [];
      tbl('Lỗi định tuyến', ['lỗi', 'ý nghĩa'], [
        ['MOVED slot ip', 'slot đã thuộc node khác'],
        ['CROSSSLOT', 'lệnh nhiều key khác slot'],
        ['ASK slot ip', 'slot đang di chuyển'],
      ], [], 'ok');
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const BAR_X = 12; // toạ độ bên trong Box (đã dịch 12,12)
const BAR_W = 912;
const BAR_Y = 26;
const sx = (slot: number) => BAR_X + (slot / 16384) * BAR_W;
const NX = (i: number) => 340 + i * 204;
const NY = 190;
const NW = 192;
const NH = 108;

const TERM_COLOR: Record<string, string> = {
  cmd: 'var(--c-app)',
  err: 'var(--c-danger)',
  ok: 'var(--c-ok)',
  dim: 'var(--muted)',
};

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const h = (k: string) => s.hl.includes(k);
  return (
    <Stage label="Redis Cluster: hash slot">
      <Box x={12} y={12} w={936} h={86} tone="muted" active={h('bar')}>
        {NODES.map((n) => (
          <g key={n.id} className={`tone-${n.tone}`}>
            <rect
              x={sx(n.lo)}
              y={BAR_Y - 12}
              width={sx(n.hi + 1) - sx(n.lo)}
              height={26}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }}
            />
            <text x={(sx(n.lo) + sx(n.hi + 1)) / 2} y={BAR_Y + 5} textAnchor="middle" className="label mono" fontSize={12} style={{ fill: 'var(--tone)' }}>
              {n.id} · slot {n.lo}–{n.hi} · {n.ip}
            </text>
          </g>
        ))}
        {s.marks.map((m, i) => {
          const x = sx(m.slot);
          const w = textWidth(m.text) + 14;
          const px = Math.max(w / 2 + 2, Math.min(934 - w / 2, x));
          return (
            <g key={i}>
              <path d={`M${x - 6},${BAR_Y - 20} L${x + 6},${BAR_Y - 20} L${x},${BAR_Y - 12} Z M${x},${BAR_Y + 14} L${x},${BAR_Y + 26}`} className={`tone-${m.tone}`} style={{ fill: 'var(--tone)', stroke: 'var(--tone)', strokeWidth: 2.5 }} />
              <Pill x={px} y={BAR_Y + 26} text={m.text} tone={m.tone} anchor="middle" solid />
            </g>
          );
        })}
      </Box>

      <Box x={12} y={110} w={300} h={188} title={s.client} sub={s.cache[0]} tone="app" active={h('client')}>
        <circle cx={286} cy={33} r={5} className={`tone-${s.cache[1]}`} style={{ fill: 'var(--tone)', stroke: 'none' }} />
        {s.lines.map(([t, tone], i) => (
          <Label key={i} x={14} y={70 + i * 24} size={12.5} mono tone={tone === 'muted' ? undefined : tone}>
            {t}
          </Label>
        ))}
      </Box>

      {s.hops.map((hp, i) => (
        <Wire
          key={`${hp.to}-${i}`}
          from={[312, 150 + i * 14]}
          to={[NX(hp.to) + NW / 2, NY]}
          tone={hp.tone}
          active
          dashed={hp.dashed}
          arrow="end"
        />
      ))}

      {NODES.map((n, i) => {
        const st = s.nodes[i];
        return (
          <Box
            key={n.id}
            x={NX(i)}
            y={NY}
            w={NW}
            h={NH}
            title={`${n.id} · ${n.ip}`}
            sub={`slot ${n.lo}–${n.hi}`}
            tone={n.tone}
            active={st.on && h('nodes')}
            dim={!st.on && s.hops.length > 0}
          >
            <Label x={12} y={70} size={12.5} mono tone={st.tone}>
              {st.st}
            </Label>
            <Label x={12} y={92} size={11.5} tone="muted">
              master · ~1,9 triệu key
            </Label>
          </Box>
        );
      })}

      <Html x={12} y={310} w={560} h={218}>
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

      <Html x={586} y={310} w={362} h={218}>
        {s.tbl.head.length > 0 ? <MiniTable title={s.tbl.title} head={s.tbl.head} rows={s.tbl.rows} highlight={s.tbl.hl} tone={s.tbl.tone} /> : <div />}
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần hiểu hash slot?</h2>
      <p>
        Redis một máy dễ dùng: mọi key ở một chỗ, MGET hay MULTI với key nào cũng được. Khi dữ liệu vượt RAM một máy hoặc tải vượt một CPU, bạn chuyển
        sang Redis Cluster, và nhiều đoạn code đang chạy tốt bỗng báo <code>CROSSSLOT</code> hay <code>MOVED</code>. Hiểu slot giúp bạn thiết kế key
        đúng từ đầu và đọc được các lỗi này.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          Không gian key chia thành <b>16384 slot</b>. Slot của key = <code>CRC16(key) mod 16384</code>. Mỗi slot thuộc đúng một master.
        </li>
        <li>
          Mọi node biết toàn bộ bảng slot (lan truyền qua gossip trên cổng bus, mặc định cổng dữ liệu + 10000, ví dụ 16379).
        </li>
        <li>
          Node nhận lệnh cho slot không phải của mình trả <code>-MOVED &lt;slot&gt; &lt;ip:port&gt;</code>. Node <b>không</b> chuyển tiếp hộ.
        </li>
        <li>
          Client cluster cache bảng slot (<code>CLUSTER SLOTS</code> / <code>CLUSTER SHARDS</code>), tự tính slot và gửi thẳng tới đúng node; gặp MOVED
          thì cập nhật bảng.
        </li>
        <li>
          <b>Hash tag</b>: nếu key chứa <code>{'{…}'}</code> không rỗng thì chỉ phần trong ngoặc được băm. Các key cùng tag cùng slot.
        </li>
        <li>
          Lệnh nhiều key, MULTI/EXEC, Lua: mọi key phải cùng <b>slot</b> (không phải cùng node), nếu không sẽ nhận <code>-CROSSSLOT</code>.
        </li>
      </ul>

      <h2>So sánh các cách gom key</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Ưu</th>
            <th>Nhược</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Không tag, tách theo slot ở client</td>
            <td>Dữ liệu rải đều nhất</td>
            <td>Nhiều request, không nguyên tử</td>
          </tr>
          <tr>
            <td>Tag theo thực thể <code>{'{user:42}'}</code></td>
            <td>MGET/MULTI/Lua được, vẫn rải đều</td>
            <td>Phải thiết kế từ đầu, đổi tên là di chuyển dữ liệu</td>
          </tr>
          <tr>
            <td>Tag theo loại <code>{'{orders}'}</code></td>
            <td>Mọi thao tác nhiều key đều được</td>
            <td>Một slot nóng, một node ôm hết, không mở rộng được</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp / hiểu nhầm</h2>
      <ul>
        <li>
          <b>Đặt Redis Cluster sau load balancer TCP</b> và dùng client thường: 2/(số master) request nhận MOVED.
        </li>
        <li>
          <b>"Hai key cùng node nên MGET được"</b>: sai, phải cùng slot. Staging 1 master chạy được, production 3 master thì lỗi.
        </li>
        <li>
          <b>Script Lua tự ghép tên key</b> thay vì truyền qua <code>KEYS[]</code>: cluster không kiểm được, có thể chạm key ở node khác.
        </li>
        <li>
          <b>Dùng SELECT 1</b>: Redis Cluster chỉ có database 0.
        </li>
        <li>
          <b>KEYS * / SCAN trên một node</b> chỉ thấy key của node đó; muốn quét cả cluster phải SCAN từng master.
        </li>
        <li>
          <b>Node quảng bá IP nội bộ</b> (Docker, NAT): client nhận MOVED tới địa chỉ không với tới được. Đặt <code>cluster-announce-ip</code>.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          Các dịch vụ quản lý như ElastiCache, Memorystore ở chế độ cluster dùng đúng cơ chế slot này; một số có thêm endpoint cấu hình chỉ để client
          lấy topology.
        </li>
        <li>
          Proxy như Envoy (Redis filter) hoặc một số proxy cluster cho phép client thường dùng cluster, đổi lại thêm một hop và một thành phần phải vận
          hành.
        </li>
        <li>
          Liên quan: <a href="#/lesson/redis-cache">Redis cache</a>, <a href="#/lesson/sharding">Sharding</a>,{' '}
          <a href="#/lesson/consistent-hashing">Consistent hashing</a>, <a href="#/lesson/redis-cluster-hotkey">Hot key</a>.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Dựng cluster 3 master + 3 replica trên một máy (thư mục utils/create-cluster của mã nguồn Redis)
./create-cluster start && ./create-cluster create
redis-cli -p 30001 CLUSTER KEYSLOT user:42:profile        # 9133
redis-cli -p 30001 GET user:42:profile                    # (error) MOVED 9133 127.0.0.1:30002
redis-cli -c -p 30001 SET "{user:42}:cart" x              # -> Redirected to slot [15880] ...
redis-cli -c -p 30001 MGET user:42:profile user:42:cart   # (error) CROSSSLOT ...
redis-cli -p 30001 CLUSTER SHARDS
redis-cli -p 30002 INFO errorstats`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'redis-cluster-slots',
  section: 'scale',
  order: 735,
  level: 'Senior',
  title: 'Redis Cluster: hash slot & MOVED',
  short: 'Key nằm ở node nào, vì sao MGET báo CROSSSLOT',
  summary:
    'CRC16(key) mod 16384 chọn slot, mỗi master giữ một dải slot; client nhận MOVED khi gõ nhầm node, dùng hash tag {user:42} để gom key liên quan và tránh lỗi CROSSSLOT.',
  code: [
    { name: 'client', lang: 'go', source: '', variants: CLIENT, caption: 'Client cluster: bảng slot, MGET, hash tag' },
    { name: 'cluster.sh', lang: 'shell', source: CLI, caption: 'redis-cli: xem slot, MOVED, CROSSSLOT' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Tình huống',
      type: 'select',
      options: [
        { value: 'plain', label: 'Key thường: MOVED & bảng slot' },
        { value: 'tag', label: 'Hash tag {user:42}' },
        { value: 'crossslot', label: 'MGET sai: CROSSSLOT' },
        { value: 'naive', label: 'Client không cache slot (qua LB)' },
      ],
    },
  ],
  defaults: { scenario: 'plain' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Node A / app' },
    { tone: 'net', label: 'Node B' },
    { tone: 'dns', label: 'Node C' },
    { tone: 'danger', label: 'MOVED / CROSSSLOT' },
    { tone: 'ok', label: 'Đúng node, 1 round-trip' },
  ],
};

export default lesson;
