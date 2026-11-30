import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Mover, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strategy = 'range' | 'hash' | 'directory';
type QType = 'point' | 'range' | 'scatter';
type MapView = 'range' | 'hash3' | 'hash4' | 'ring3' | 'ring4' | 'dir';

interface S {
  stage: 'single' | 'split';
  nShards: number;
  assign: Record<number, number>;
  moved: number[];
  hlUsers: number[];
  targets: number[];
  lat: Record<number, string>;
  router: { sql: string; calc: string[]; result: string; tone: Tone } | null;
  loads: number[] | null;
  hot: number | null;
  map: MapView;
  ranges: [number, number][];
  newIds: boolean;
  qRange: [number, number] | null;
  dirHl: number[];
}

const USERS = [5, 12, 19, 26, 33, 38, 42, 47, 55, 61, 74, 86];
const SHARD_TONE: Tone[] = ['app', 'net', 'dns', 'kernel'];
const DIR: Record<number, number> = { 5: 0, 12: 1, 19: 2, 26: 0, 33: 1, 38: 2, 42: 0, 47: 1, 55: 2, 61: 0, 74: 1, 86: 2 };

/** murmur3-32 rút gọn cho số nguyên (seed cố định) */
function murmur(x: number): number {
  let k = Math.imul(x, 0xcc9e2d51);
  k = (k << 15) | (k >>> 17);
  k = Math.imul(k, 0x1b873593);
  let s = 255 ^ k;
  s = (s << 13) | (s >>> 19);
  s = (Math.imul(s, 5) + 0xe6546b64) | 0;
  s ^= 4;
  s ^= s >>> 16;
  s = Math.imul(s, 0x85ebca6b);
  s ^= s >>> 13;
  s = Math.imul(s, 0xc2b2ae35);
  s ^= s >>> 16;
  return s >>> 0;
}
const hex = (n: number) => `0x${n.toString(16).padStart(8, '0')}`;
const angle = (id: number) => murmur(id) % 360;

/** Token trên vòng consistent hashing: [góc, shard] */
const TOK3: [number, number][] = [
  [30, 0],
  [210, 0],
  [90, 1],
  [270, 1],
  [150, 2],
  [330, 2],
];
const TOK4: [number, number][] = [...TOK3, [75, 3], [255, 3]];
function ringShard(id: number, toks: [number, number][]): number {
  const a = angle(id);
  const sorted = [...toks].sort((x, y) => x[0] - y[0]);
  for (const [p, sh] of sorted) if (a <= p) return sh;
  return sorted[0][1];
}

const ROUTER: CodeFile['variants'] = {
  go: {
    file: 'router.go',
    source: `// router.go: chọn shard cho mỗi truy vấn (Vitess/Citus làm việc này hộ bạn) «hdr»
var shards = []*pgxpool.Pool{s1, s2, s3} // 3 pool kết nối tới 3 DB

func shardFor(userID int64) *pgxpool.Pool { «shardfor,fn»
	switch strategy { «fn»
	case "range": // [1-30] [31-60] [61-∞) «fn,range»
		return shards[slices.IndexFunc(ranges, func(r Range) bool { return userID >= r.Lo && userID <= r.Hi })] «fn,range»
	case "hash": «fn,hash»
		return shards[murmur3.Sum32(keyBytes(userID))%uint32(len(shards))] «fn,hash»
	default: // "directory" «fn,dir»
		return shards[directory[userID]] // bảng tra, cache trong RAM «fn,dir»
	} «fn»
} «fn»

// Có shard key → đúng 1 shard
func ordersOfUser(ctx context.Context, userID int64) (pgx.Rows, error) { «point»
	return shardFor(userID).Query(ctx, "SELECT * FROM orders WHERE user_id = $1", userID) «point-q»
}

// Khoảng theo shard key: range → ít shard; hash → mọi shard
func ordersInRange(ctx context.Context, lo, hi int64) []Order { «inrange»
	targets := shardsOverlapping(lo, hi) «targets»
	parts := queryAll(ctx, targets, // errgroup: chạy song song trên từng shard «range-q»
		"SELECT * FROM orders WHERE user_id BETWEEN $1 AND $2", lo, hi) «range-q»
	return slices.Concat(parts...) «flat»
}

// Không có shard key → scatter-gather
func pendingOrders(ctx context.Context, limit int) []Order { «scatter»
	parts := queryAll(ctx, shards, "SELECT * FROM orders WHERE status = 'pending' "+ «scatter-q»
		"ORDER BY created_at DESC LIMIT $1", limit) // mỗi shard top N «scatter-q»
	return mergeSorted(parts, byCreatedAtDesc)[:limit] «merge»
}
`,
  },
  node: {
    file: 'router.ts',
    source: `// router.ts: chọn shard cho mỗi truy vấn (Vitess/Citus làm việc này hộ bạn) «hdr»
const SHARDS: Pool[] = [s1, s2, s3];             // 3 pool kết nối (pg) tới 3 DB

function shardFor(userId: number): Pool { «shardfor,fn»
  switch (STRATEGY) { «fn»
    case "range":                                // [1-30] [31-60] [61-∞) «fn,range»
      return SHARDS[RANGES.findIndex(([lo, hi]) => userId >= lo && userId <= hi)]; «fn,range»
    case "hash": «fn,hash»
      return SHARDS[murmur3(userId) % SHARDS.length]; «fn,hash»
    case "directory": «fn,dir»
      return SHARDS[directory.get(userId)!];      // bảng tra, cache trong RAM «fn,dir»
  } «fn»
} «fn»

// Có shard key → đúng 1 shard
async function ordersOfUser(userId: number) { «point»
  return shardFor(userId).query("SELECT * FROM orders WHERE user_id = $1", [userId]); «point-q»
}

// Khoảng theo shard key: range → ít shard; hash → mọi shard
async function ordersInRange(lo: number, hi: number) { «inrange»
  const targets = shardsOverlapping(lo, hi); «targets»
  const parts = await Promise.all(targets.map((s) => s.query( «range-q»
    "SELECT * FROM orders WHERE user_id BETWEEN $1 AND $2", [lo, hi]))); «range-q»
  return parts.flatMap((p) => p.rows); «flat»
}

// Không có shard key → scatter-gather
async function pendingOrders(limit: number) { «scatter»
  const parts = await Promise.all(SHARDS.map((s) => s.query( «scatter-q»
    "SELECT * FROM orders WHERE status = 'pending' " + «scatter-q»
    "ORDER BY created_at DESC LIMIT $1", [limit])));        // mỗi shard top N «scatter-q»
  return mergeSorted(parts, (o) => -o.created_at).slice(0, limit); «merge»
}
`,
  },
  java: {
    file: 'ShardRouter.java',
    source: `// ShardRouter.java: chọn shard cho mỗi truy vấn (Vitess/Citus làm việc này hộ bạn) «hdr»
List<JdbcTemplate> shards = List.of(s1, s2, s3);       // 3 pool kết nối tới 3 DB

JdbcTemplate shardFor(long userId) { «shardfor,fn»
  return switch (strategy) { «fn»
    case RANGE ->                                     // [1-30] [31-60] [61-∞) «fn,range»
        shards.get(IntStream.range(0, ranges.size()).filter(i -> ranges.get(i).contains(userId)).findFirst().orElseThrow()); «fn,range»
    case HASH -> «fn,hash»
        shards.get(Math.floorMod(Hashing.murmur3_32_fixed().hashLong(userId).asInt(), shards.size())); «fn,hash»
    case DIRECTORY -> «fn,dir»
        shards.get(directory.get(userId));             // bảng tra, cache trong RAM «fn,dir»
  }; «fn»
} «fn»

// Có shard key → đúng 1 shard
List<Order> ordersOfUser(long userId) { «point»
  return shardFor(userId).query("SELECT * FROM orders WHERE user_id = ?", ORDER, userId); «point-q»
}

// Khoảng theo shard key: range → ít shard; hash → mọi shard
List<Order> ordersInRange(long lo, long hi) { «inrange»
  List<JdbcTemplate> targets = shardsOverlapping(lo, hi); «targets»
  List<List<Order>> parts = inParallel(targets, s -> s.query( «range-q»
      "SELECT * FROM orders WHERE user_id BETWEEN ? AND ?", ORDER, lo, hi)); «range-q»
  return parts.stream().flatMap(List::stream).toList(); «flat»
}

// Không có shard key → scatter-gather
List<Order> pendingOrders(int limit) { «scatter»
  List<List<Order>> parts = inParallel(shards, s -> s.query( «scatter-q»
      "SELECT * FROM orders WHERE status = 'pending' " + «scatter-q»
      "ORDER BY created_at DESC LIMIT ?", ORDER, limit));   // mỗi shard top N «scatter-q»
  return mergeSorted(parts, comparing(Order::createdAt).reversed()).subList(0, limit); «merge»
}
`,
  },
  csharp: {
    file: 'ShardRouter.cs',
    source: `// ShardRouter.cs: chọn shard cho mỗi truy vấn (Vitess/Citus làm việc này hộ bạn) «hdr»
NpgsqlDataSource[] shards = [s1, s2, s3];               // 3 pool kết nối tới 3 DB

NpgsqlDataSource ShardFor(long userId) => strategy switch { «shardfor,fn»
    Strategy.Range =>                                   // [1-30] [31-60] [61-∞) «fn,range»
        shards[Array.FindIndex(ranges, r => userId >= r.Lo && userId <= r.Hi)], «fn,range»
    Strategy.Hash => «fn,hash»
        shards[MurmurHash3.Hash32(userId) % (uint)shards.Length], «fn,hash»
    _ => «fn,dir»
        shards[directory[userId]],                      // bảng tra, cache trong RAM «fn,dir»
}; «fn»

// Có shard key → đúng 1 shard
Task<List<Order>> OrdersOfUser(long userId) => «point»
    QueryAsync(ShardFor(userId), "SELECT * FROM orders WHERE user_id = @userId", new { userId }); «point-q»

// Khoảng theo shard key: range → ít shard; hash → mọi shard
async Task<List<Order>> OrdersInRange(long lo, long hi) { «inrange»
    var targets = ShardsOverlapping(lo, hi); «targets»
    var parts = await Task.WhenAll(targets.Select(s => QueryAsync(s, «range-q»
        "SELECT * FROM orders WHERE user_id BETWEEN @lo AND @hi", new { lo, hi }))); «range-q»
    return parts.SelectMany(p => p).ToList(); «flat»
}

// Không có shard key → scatter-gather
async Task<List<Order>> PendingOrders(int limit) { «scatter»
    var parts = await Task.WhenAll(shards.Select(s => QueryAsync(s, «scatter-q»
        "SELECT * FROM orders WHERE status = 'pending' " + «scatter-q»
        "ORDER BY created_at DESC LIMIT @limit", new { limit })));   // mỗi shard top N «scatter-q»
    return parts.SelectMany(p => p).OrderByDescending(o => o.CreatedAt).Take(limit).ToList(); «merge»
}
`,
  },
  rust: {
    file: 'router.rs',
    source: `// router.rs: chọn shard cho mỗi truy vấn (Vitess/Citus làm việc này hộ bạn) «hdr»
// self.shards: Vec<PgPool> = vec![s1, s2, s3];          // 3 pool kết nối tới 3 DB

fn shard_for(&self, user_id: i64) -> &PgPool { «shardfor,fn»
    match self.strategy { «fn»
        Strategy::Range =>                              // [1-30] [31-60] [61-∞) «fn,range»
            &self.shards[self.ranges.iter().position(|r| r.contains(&user_id)).unwrap()], «fn,range»
        Strategy::Hash => «fn,hash»
            &self.shards[murmur3_32(&mut &user_id.to_le_bytes()[..], 0).unwrap() as usize % self.shards.len()], «fn,hash»
        Strategy::Directory => «fn,dir»
            &self.shards[self.directory[&user_id]],     // bảng tra, cache trong RAM «fn,dir»
    } «fn»
} «fn»

// Có shard key → đúng 1 shard
async fn orders_of_user(&self, user_id: i64) -> sqlx::Result<Vec<Order>> { «point»
    sqlx::query_as("SELECT * FROM orders WHERE user_id = $1").bind(user_id).fetch_all(self.shard_for(user_id)).await «point-q»
}

// Khoảng theo shard key: range → ít shard; hash → mọi shard
async fn orders_in_range(&self, lo: i64, hi: i64) -> sqlx::Result<Vec<Order>> { «inrange»
    let targets = self.shards_overlapping(lo, hi); «targets»
    let parts = try_join_all(targets.iter().map(|s| sqlx::query_as::<_, Order>( «range-q»
        "SELECT * FROM orders WHERE user_id BETWEEN $1 AND $2").bind(lo).bind(hi).fetch_all(*s))).await?; «range-q»
    Ok(parts.concat()) «flat»
}

// Không có shard key → scatter-gather
async fn pending_orders(&self, limit: i64) -> sqlx::Result<Vec<Order>> { «scatter»
    let parts = try_join_all(self.shards.iter().map(|s| sqlx::query_as::<_, Order>( «scatter-q»
        "SELECT * FROM orders WHERE status = 'pending' «scatter-q»
         ORDER BY created_at DESC LIMIT $1").bind(limit).fetch_all(s))).await?; // mỗi shard top N «scatter-q»
    Ok(merge_sorted(parts, |o| Reverse(o.created_at)).into_iter().take(limit as usize).collect()) «merge»
}
`,
  },
};

const RESHARD_TXT = `# Thêm shard mới mà không dừng hệ thống
1. Tạo shard S4 (trống), cùng schema
2. Backfill: copy snapshot các hàng phải chuyển (COPY theo khoảng key)
3. Catch-up: đọc thay đổi mới (CDC / logical replication) áp vào S4
4. Kiểm tra: đếm + checksum hai bên khớp
5. Cutover: chặn ghi các key đó vài giây, cập nhật shard map
6. Router nạp shard map mới, gửi truy vấn sang S4
7. Dọn: xoá các hàng đã chuyển khỏi shard cũ

# Bao nhiêu key phải di chuyển khi 3 → 4 shard?
hash % N          : ~ N/(N+1) số key   (3 → 4: ~75%)
consistent hashing: ~ 1/(N+1) số key   (3 → 4: ~25%)
range (tách 1 khoảng): chỉ các key trong khoảng bị tách
directory         : chỉ những key bạn chọn chuyển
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
const rs = ref('reshard.txt', RESHARD_TXT);

function getStrat(v: unknown): Strategy {
  return v === 'hash' || v === 'directory' ? v : 'range';
}
function getQ(v: unknown): QType {
  return v === 'range' || v === 'scatter' ? v : 'point';
}

const STRAT_LABEL: Record<Strategy, string> = { range: 'range', hash: 'hash', directory: 'directory' };
const Q_SQL: Record<QType, string> = {
  point: 'SELECT * FROM orders WHERE user_id = 42',
  range: 'SELECT * FROM orders WHERE user_id BETWEEN 40 AND 55',
  scatter: "SELECT * FROM orders WHERE status = 'pending' ORDER BY created_at DESC LIMIT 10",
};

function build(inputs: Record<string, unknown>) {
  const st = getStrat(inputs.strategy);
  const qt = getQ(inputs.query);

  const rangeOf = (ranges: [number, number][], id: number) => ranges.findIndex(([lo, hi]) => id >= lo && id <= hi);
  const RANGES3: [number, number][] = [
    [1, 30],
    [31, 60],
    [61, Infinity],
  ];
  const place = (id: number): number => (st === 'range' ? rangeOf(RANGES3, id) : st === 'hash' ? murmur(id) % 3 : DIR[id]);

  const r = recorder<S>({
    stage: 'single',
    nShards: 3,
    assign: Object.fromEntries(USERS.map((u) => [u, -1])),
    moved: [],
    hlUsers: [],
    targets: [],
    lat: {},
    router: null,
    loads: null,
    hot: null,
    map: st === 'range' ? 'range' : st === 'hash' ? 'hash3' : 'dir',
    ranges: RANGES3,
    newIds: false,
    qRange: null,
    dirHl: [],
  });
  const s = r.state;
  const reset = () => {
    s.moved = [];
    s.hlUsers = [];
    s.targets = [];
    s.lat = {};
    s.dirHl = [];
  };

  /* ---------- 0. Một DB ---------- */
  r.step({
    title: 'Một database cho tất cả đơn hàng: sắp chạm trần',
    note: (
      <>
        <p>
          Bảng <code>orders</code> đã 3 TB, 15.000 lệnh ghi/giây. Đã thêm index, cache, <a href="#/lesson/replication">replica</a> để chia tải
          đọc, nhưng mọi lệnh <b>ghi</b> vẫn dồn vào một primary: một máy có giới hạn về CPU, đĩa, RAM cho index và thời gian backup/restore.
        </p>
        <p>
          <b>Sharding</b> (partition ngang) chia các hàng của bảng ra nhiều database độc lập. Mỗi shard giữ một phần dữ liệu, nhận một phần
          lượng ghi. Mỗi chấm dưới đây là một user cùng toàn bộ đơn hàng của họ.
        </p>
      </>
    ),
    code: 'router:@hdr',
    log: log.warn('orders: 3 TB, 15k writes/s trên 1 primary'),
  });

  /* ---------- 1. Shard key ---------- */
  r.step({
    title: 'Chọn shard key: user_id',
    note: (
      <>
        <p>
          Quyết định quan trọng nhất là <b>shard key</b>: cột dùng để quyết định một hàng nằm ở shard nào. Hầu hết truy vấn của app là "đơn
          hàng của user X", nên chọn <code>user_id</code>: mọi đơn của một user nằm chung một shard, truy vấn phổ biến chỉ chạm một shard, và
          transaction trên đơn của một user không cần đi qua nhiều máy.
        </p>
        <p className="muted">
          Một shard key tốt: có mặt trong hầu hết truy vấn, có nhiều giá trị khác nhau (cardinality cao), phân bố tải đều, không tăng dần theo
          thời gian nếu dùng range.
        </p>
      </>
    ),
    code: 'router:@shardfor',
    log: log.app('shard key = user_id'),
  });

  /* ---------- 2. Chiến lược ---------- */
  const stratNote: Record<Strategy, ReactNode> = {
    range: (
      <p>
        <b>Range sharding</b>: mỗi shard giữ một khoảng liên tục của shard key: S1 = user 1–30, S2 = 31–60, S3 = 61 trở lên. Router chỉ cần
        biết các mốc. Ưu điểm: truy vấn theo khoảng (<code>BETWEEN</code>) chỉ chạm ít shard, dữ liệu gần nhau nằm cùng chỗ. Nhược điểm: phân bố
        phụ thuộc dữ liệu, dễ lệch.
      </p>
    ),
    hash: (
      <p>
        <b>Hash sharding</b>: shard = <code>hash(user_id) mod 3</code>. Hàm băm trộn đều các giá trị, nên dù id liền nhau hay tăng dần, chúng vẫn
        rải đều ra các shard (ở đây đúng 4/4/4). Nhược điểm: mất thứ tự, truy vấn theo khoảng phải hỏi mọi shard; và đổi số shard thì công thức
        mod thay đổi.
      </p>
    ),
    directory: (
      <p>
        <b>Directory sharding</b>: một bảng tra (directory) ghi rõ từng user (hoặc từng tenant) nằm ở shard nào. Router tra bảng này, thường
        cache trong RAM. Linh hoạt nhất: có thể đặt bất kỳ user nào ở bất kỳ đâu, chuyển từng user riêng lẻ. Cái giá: thêm một hệ thống phải
        luôn sẵn sàng và nhất quán.
      </p>
    ),
  };
  r.step({
    title: `Chiến lược: ${STRAT_LABEL[st]} sharding`,
    note: (
      <>
        {stratNote[st]}
        <p>Bảng phía trên bên phải là "shard map" mà router dùng. Đổi chiến lược trong Inputs để so sánh.</p>
      </>
    ),
    code: st === 'range' ? 'router:@range' : st === 'hash' ? 'router:@hash' : 'router:@dir',
    log: log.app(`strategy = ${st}`),
  });

  /* ---------- 3. Phân phối ---------- */
  s.stage = 'split';
  for (const u of USERS) s.assign[u] = place(u);
  const counts = [0, 1, 2].map((i) => USERS.filter((u) => s.assign[u] === i).length);
  r.step({
    title: `Chia dữ liệu ra 3 shard: ${counts.join(' / ')} user`,
    note: (
      <p>
        Mỗi user (cùng mọi đơn hàng của họ) chuyển về shard của mình. Mỗi shard là một Postgres độc lập, có replica riêng, không biết gì về
        các shard khác. Số user mỗi shard: {counts.join(', ')}.{' '}
        {st === 'range'
          ? 'Range chia theo ranh giới id, nên số lượng phụ thuộc vào id thực tế của user.'
          : st === 'hash'
            ? 'Hash cho phân bố đều mà không cần ai tính toán ranh giới.'
            : 'Directory cho phép bạn tự cân bằng bằng tay.'}
      </p>
    ),
    code: 'router:@fn',
    log: log.ok(`placed: S1=${counts[0]} S2=${counts[1]} S3=${counts[2]}`),
  });

  /* ---------- 4. Query đến ---------- */
  const sql = Q_SQL[qt];
  s.router = { sql, calc: [], result: '', tone: 'app' };
  r.step({
    title: qt === 'point' ? 'Truy vấn: đơn hàng của user 42' : qt === 'range' ? 'Truy vấn: đơn hàng của user 40–55' : 'Truy vấn: 10 đơn pending mới nhất (không có user_id)',
    note: (
      <p>
        {qt === 'point' && <>Trang "Đơn hàng của tôi": điều kiện có đúng shard key. Đây là truy vấn mà shard key được chọn để phục vụ.</>}
        {qt === 'range' && <>Một báo cáo nội bộ cần đơn của nhóm user id 40 tới 55. Điều kiện có shard key, nhưng là một <b>khoảng</b>.</>}
        {qt === 'scatter' && (
          <>
            Trang admin "đơn đang chờ xử lý". Điều kiện là <code>status</code>, <b>không có</b> <code>user_id</code>: router không có cách nào biết
            đơn pending nằm ở shard nào.
          </>
        )}
      </p>
    ),
    code: qt === 'point' ? 'router:@point' : qt === 'range' ? 'router:@inrange' : 'router:@scatter',
    log: log.app(sql),
  });

  /* ---------- 5. Router tính ---------- */
  let targets: number[] = [];
  let calc: string[] = [];
  if (qt === 'scatter') {
    targets = [0, 1, 2];
    calc = ['WHERE không có user_id', '→ không xác định được shard', '→ gửi TẤT CẢ 3 shard'];
  } else if (qt === 'point') {
    const t = place(42);
    targets = [t];
    if (st === 'range') calc = ['42 ∈ [31, 60]', `→ shard S${t + 1}`];
    else if (st === 'hash') calc = [`murmur3(42) = ${hex(murmur(42))}`, `${hex(murmur(42))} mod 3 = ${t}`, `→ shard S${t + 1}`];
    else calc = ['directory[42] (cache RAM)', `→ shard S${t + 1}`];
  } else {
    const inR = USERS.filter((u) => u >= 40 && u <= 55);
    if (st === 'range') {
      targets = [rangeOf(RANGES3, 40)];
      calc = ['[40, 55] nằm trọn trong [31, 60]', `→ chỉ shard S${targets[0] + 1}`];
    } else if (st === 'hash') {
      targets = [0, 1, 2];
      calc = ['hash xoá thứ tự: 40..55 rải khắp nơi', '→ phải hỏi cả 3 shard'];
    } else {
      targets = [...new Set(inR.map((u) => DIR[u]))].sort();
      calc = [`tra directory cho user ${inR.join(', ')}`, `→ shard ${targets.map((t) => `S${t + 1}`).join(', ')}`];
    }
    s.qRange = [40, 55];
  }
  s.router = { sql, calc, result: '', tone: targets.length > 1 ? 'kernel' : 'ok' };
  if (qt === 'point') s.hlUsers = [42];
  if (qt === 'range') s.hlUsers = USERS.filter((u) => u >= 40 && u <= 55);
  if (st === 'directory' && qt !== 'scatter') s.dirHl = s.hlUsers;
  r.step({
    title: targets.length === 1 ? `Router: chỉ cần shard S${targets[0] + 1}` : `Router: phải hỏi ${targets.length} shard`,
    note: (
      <p>
        {qt === 'point' && st === 'range' && <>Router so 42 với các mốc: 42 nằm trong [31, 60], vậy là S2. Tính toán O(log số shard), không cần mạng.</>}
        {qt === 'point' && st === 'hash' && (
          <>
            Router băm 42 ra {hex(murmur(42))}, lấy dư cho 3 được {place(42)}: shard S{place(42) + 1}. Mọi instance app dùng cùng hàm băm nên luôn ra
            cùng kết quả.
          </>
        )}
        {qt === 'point' && st === 'directory' && (
          <>
            Router tra directory: user 42 ở S{DIR[42] + 1}. Bảng tra thường được cache trong RAM của router; nếu cache trượt, phải hỏi dịch vụ
            directory, thêm một round-trip.
          </>
        )}
        {qt === 'range' && st === 'range' && <>Khoảng [40, 55] nằm trọn trong S2. Range sharding rất hợp với truy vấn khoảng: chỉ một shard làm việc.</>}
        {qt === 'range' && st === 'hash' && (
          <>
            Hash phá vỡ thứ tự: user 42, 47, 55 nằm ở những shard khác nhau, và router không biết trước ai có user nào trong khoảng. Phải{' '}
            <b>scatter</b> tới mọi shard.
          </>
        )}
        {qt === 'range' && st === 'directory' && (
          <>
            Router tra từng user trong khoảng trên directory và gom lại thành tập shard. Các user này nằm rải rác nên phải hỏi{' '}
            {targets.length} shard.
          </>
        )}
        {qt === 'scatter' && (
          <>
            Không có shard key thì không chiến lược nào giúp được: đây là truy vấn <b>scatter-gather</b>, gửi tới mọi shard rồi gộp kết quả.
            Với 3 shard thì chưa sao; với 64 shard, mỗi truy vấn admin chiếm 64 kết nối.
          </>
        )}
      </p>
    ),
    code:
      qt === 'point'
        ? st === 'range'
          ? 'router:@range'
          : st === 'hash'
            ? 'router:@hash'
            : 'router:@dir'
        : qt === 'range'
          ? 'router:@targets'
          : 'router:@scatter-q',
    log: log.app(`route → ${targets.map((t) => `S${t + 1}`).join(', ')}`),
  });

  /* ---------- 6. Shard chạy ---------- */
  s.targets = targets;
  const LAT = [6, 8, 41];
  for (const t of targets) s.lat[t] = targets.length === 1 ? '5 ms' : `${LAT[t]} ms`;
  const slowest = targets.length === 1 ? 5 : Math.max(...targets.map((t) => LAT[t]));
  r.step({
    title: targets.length === 1 ? `S${targets[0] + 1} chạy truy vấn: 5 ms` : `${targets.length} shard chạy song song, chậm nhất ${slowest} ms`,
    note:
      targets.length === 1 ? (
        <p>
          Chỉ một shard làm việc, các shard khác hoàn toàn rảnh để phục vụ người khác. Đây là lý do sharding <b>scale tuyến tính</b>: thêm shard
          là thêm sức, miễn là phần lớn truy vấn chỉ chạm một shard.
        </p>
      ) : (
        <>
          <p>
            Router gửi song song, latency của cả truy vấn = <b>shard chậm nhất</b>. S3 đang bận (vacuum, GC, ổ đĩa chậm) mất {LAT[2]} ms nên cả
            truy vấn mất {slowest} ms dù hai shard kia xong trong chưa tới 10 ms. Càng nhiều shard, xác suất có ít nhất một shard chậm càng cao:
            tail latency của scatter-gather tệ hơn của từng shard.
          </p>
          <p className="muted">Mỗi shard cũng tốn một kết nối và CPU cho truy vấn này, dù có thể chẳng có hàng nào khớp.</p>
        </>
      ),
    code: qt === 'scatter' ? 'router:@scatter-q' : qt === 'range' ? 'router:@range-q' : 'router:@point-q',
    log: targets.map((t) => log.net(`S${t + 1}: ${s.lat[t]}`)),
  });

  /* ---------- 7. Gộp ---------- */
  const res =
    qt === 'point'
      ? '8 đơn của user 42 · 1 shard · 5 ms'
      : qt === 'range'
        ? `đơn của user 42, 47, 55 · ${targets.length} shard · ${slowest} ms`
        : `3 × 10 hàng → gộp → 10 · ${slowest + 1} ms`;
  s.router = { sql, calc, result: res, tone: targets.length === 1 ? 'ok' : 'kernel' };
  r.step({
    title: qt === 'scatter' ? 'Gather: gộp 30 hàng, lấy 10 mới nhất' : 'Router trả kết quả',
    note:
      qt === 'scatter' ? (
        <>
          <p>
            Mỗi shard trả top 10 của riêng nó (đã sắp xếp). Router <b>merge</b> 3 danh sách đã sắp xếp và cắt lấy 10. Đúng, nhưng tốn: 30 hàng đi
            qua mạng để giữ lại 10.
          </p>
          <p>
            Trang 2 (<code>OFFSET 10</code>) còn tệ hơn: mỗi shard phải trả 20 hàng; trang 100 thì mỗi shard trả 1.000 hàng. Phân trang sâu trên
            dữ liệu shard nên dùng cursor (<code>created_at &lt; ?</code>, xem <a href="#/lesson/rest-api-design">REST API design</a>).
          </p>
        </>
      ) : (
        <p>
          Kết quả: {res}. {targets.length > 1 ? 'Router nối các phần lại (không cần sắp xếp vì không có ORDER BY).' : 'Không cần gộp gì cả.'}{' '}
          Code ứng dụng chỉ thấy một lời gọi hàm; việc chọn shard nằm trong router, hoặc trong lớp proxy như Vitess, Citus.
        </p>
      ),
    code: qt === 'scatter' ? 'router:@merge' : qt === 'range' ? 'router:@flat' : 'router:@point-q',
    log: log.ok(res),
  });

  if (qt === 'scatter') {
    r.step({
      title: 'Tránh scatter cho truy vấn thường xuyên',
      note: (
        <>
          <p>Scatter chấp nhận được cho trang admin thỉnh thoảng mới mở. Nếu đây là truy vấn nóng, có vài cách:</p>
          <ul>
            <li>
              <b>Bảng phụ shard theo key khác</b>: <code>pending_orders</code> shard theo <code>status</code> hoặc ngày, ghi kèm khi tạo đơn (giống
              global secondary index của DynamoDB).
            </li>
            <li>
              <b>Đẩy sang hệ thống khác</b>: CDC → Elasticsearch / kho dữ liệu cho tìm kiếm và báo cáo.
            </li>
            <li>
              <b>Chọn lại shard key</b> nếu truy vấn này mới là truy vấn chính.
            </li>
          </ul>
        </>
      ),
      code: 'router:@scatter',
      log: log.app('global index / CDC → search cho truy vấn không có shard key'),
    });
  }

  /* ---------- 8. Hot shard ---------- */
  reset();
  s.router = null;
  s.qRange = null;
  let hot: number;
  let loads: number[];
  if (st === 'range') {
    hot = 2;
    loads = [12, 18, 70];
    s.newIds = true;
  } else {
    hot = place(42);
    loads = [19, 19, 19];
    loads[hot] = 62;
    s.hlUsers = [42];
  }
  s.hot = hot;
  s.loads = loads;
  s.targets = [hot];
  r.step({
    title: `Hot shard: S${hot + 1} gánh ${loads[hot]}% tải`,
    note:
      st === 'range' ? (
        <>
          <p>
            User mới đăng ký nhận id tăng dần: 91, 92, 93… Tất cả rơi vào khoảng cuối [61, ∞), tức <b>S3</b>. Mà user mới lại là những người
            đang hoạt động nhiều nhất: đặt đơn đầu tiên, sửa hồ sơ. S1 và S2 chứa user cũ, phần lớn đã ngủ.
          </p>
          <p>
            Kết quả: S3 nhận 70% lượng ghi, S1 chỉ 12%. Đây là lỗi kinh điển của range sharding trên khoá <b>tăng dần</b> (id tự tăng, timestamp):
            mọi lệnh ghi mới luôn dồn vào shard cuối.
          </p>
        </>
      ) : (
        <>
          <p>
            Hash chia <b>số user</b> rất đều, nhưng tải không chia theo số user. User 42 là một shop lớn đang flash sale: một mình nó tạo 60% số
            đơn của cả hệ thống. Mọi đơn của 42 đều có cùng shard key, nên đều rơi vào S{hot + 1}.
          </p>
          <p>
            {st === 'hash'
              ? 'Hàm băm không thể chia một giá trị ra nhiều nơi. Hash chống được hot shard do dữ liệu lệch, nhưng không chống được hot key.'
              : 'Directory cũng đặt 42 trên một shard, nhưng ít nhất ta có thể chọn shard nào.'}
          </p>
        </>
      ),
    code: 'router:@shardfor',
    log: log.warn(`S${hot + 1}: ${loads[hot]}% writes, p99 tăng`),
  });

  r.step({
    title: `S${hot + 1} quá tải kéo theo cả hệ thống`,
    note: (
      <>
        <p>
          CPU và đĩa của S{hot + 1} chạm trần, hàng đợi kết nối dài ra, p99 tăng vọt; các shard khác thì nhàn rỗi. Tổng sức chứa trên giấy là 3
          máy, nhưng hệ thống chỉ chịu được tải bằng <b>shard nóng nhất</b>. Mọi truy vấn scatter cũng chậm theo vì phải chờ shard này.
        </p>
        <p>
          Cách xử lý:{' '}
          {st === 'range' ? (
            <>
              tách khoảng nóng sang shard mới (bước sau), hoặc tốt hơn là không dùng range trên khoá tăng dần: dùng hash, hoặc range trên{' '}
              <code>hash(user_id)</code>.
            </>
          ) : st === 'hash' ? (
            <>
              cache phần đọc của user 42 (<a href="#/lesson/redis-cache">Redis</a>), thêm hậu tố vào key cho phần ghi (<code>42#0</code>…
              <code>42#7</code>) để rải ra nhiều shard, hoặc đưa user 42 lên một shard riêng (cần directory cho riêng các key đặc biệt).
            </>
          ) : (
            <>dời user 42 sang một shard riêng, máy mạnh hơn, chỉ bằng cách sửa một dòng trong directory (bước sau).</>
          )}
        </p>
      </>
    ),
    code: 'router:@shardfor',
    log: log.warn(`S${hot + 1} saturated; others idle`),
  });

  /* ---------- 9. Resharding ---------- */
  reset();
  s.nShards = 4;
  s.targets = [3];
  r.step({
    title: 'Thêm shard S4',
    note: (
      <p>
        Dữ liệu tăng và tải lệch: cần thêm shard. Một Postgres mới, trống, cùng schema. Phần khó không phải là tạo máy, mà là{' '}
        <b>quyết định key nào phải chuyển sang S4</b> và chuyển chúng trong khi hệ thống vẫn đang nhận ghi.{' '}
        {st === 'range' && 'Với range: tách khoảng [61, ∞) thành [61, 80] và [81, ∞).'}
        {st === 'hash' && 'Với hash mod N: công thức đổi từ mod 3 sang mod 4.'}
        {st === 'directory' && 'Với directory: chọn user 42 và chỉ chuyển nó.'}
      </p>
    ),
    code: rs('1. Tạo shard S4'),
    log: log.app('provision shard S4'),
  });

  if (st === 'range') {
    s.ranges = [
      [1, 30],
      [31, 60],
      [61, 80],
      [81, Infinity],
    ];
    const moved = USERS.filter((u) => u >= 81);
    for (const u of moved) s.assign[u] = 3;
    s.moved = moved;
    s.loads = [12, 18, 22, 48];
    s.hot = 3;
    r.step({
      title: `Tách khoảng: chỉ ${moved.length}/${USERS.length} user phải chuyển`,
      note: (
        <>
          <p>
            Chỉ các user trong khoảng bị tách ({moved.map((u) => `u${u}`).join(', ')}) đi sang S4; S1, S2 không bị động tới. Range resharding
            rất "rẻ" về lượng dữ liệu di chuyển.
          </p>
          <p>
            Nhưng nhìn thanh tải: user mới (91, 92…) giờ rơi vào [81, ∞) tức <b>S4</b>. Điểm nóng chỉ <b>dời chỗ</b>, không biến mất. Với khoá
            tăng dần, shard cuối luôn nóng.
          </p>
        </>
      ),
      code: rs('range (tách 1 khoảng)'),
      log: log.ok(`moved ${moved.length} user(s) → S4; hot spot dời sang S4`),
    });
  } else if (st === 'directory') {
    s.assign[42] = 3;
    s.moved = [42];
    s.dirHl = [42];
    s.loads = [8, 19, 19, 54];
    s.hot = null;
    r.step({
      title: 'Chuyển riêng user 42 sang S4, sửa một dòng directory',
      note: (
        <>
          <p>
            Chỉ một user di chuyển. Sau khi copy xong dữ liệu, đổi <code>directory[42] = S4</code>. S4 có thể là máy mạnh hơn hẳn, dành riêng
            cho khách lớn này; S1 nhẹ hẳn đi.
          </p>
          <p>
            Đây là lý do nhiều SaaS đa tenant dùng directory: khách lớn được tách riêng, khách nhỏ ở chung. Cái giá là directory phải luôn sống,
            nhất quán, và mọi router phải thấy bản mới cùng lúc (cache cũ sẽ gửi nhầm truy vấn sang S1).
          </p>
        </>
      ),
      code: rs('directory'),
      log: log.ok('directory[42] = S4; moved 1 user'),
    });
  } else {
    const before = { ...s.assign };
    for (const u of USERS) s.assign[u] = murmur(u) % 4;
    const moved = USERS.filter((u) => s.assign[u] !== before[u]);
    s.moved = moved;
    s.map = 'hash4';
    s.loads = null;
    s.hot = null;
    r.step({
      title: `hash mod 3 → mod 4: ${moved.length}/${USERS.length} user phải chuyển chỗ!`,
      note: (
        <>
          <p>
            Đổi <code>% 3</code> thành <code>% 4</code> làm kết quả của <b>gần như mọi key</b> thay đổi: {moved.length} trên {USERS.length} user
            (~{Math.round((moved.length / USERS.length) * 100)}%) phải di chuyển, kể cả giữa các shard cũ với nhau (S1 → S2…), không chỉ sang S4.
          </p>
          <p>
            Với 3 TB dữ liệu, nghĩa là copy ~2 TB qua mạng trong khi hệ thống vẫn chạy. Về lý thuyết, mod N → N+1 làm khoảng N/(N+1) số key đổi
            chỗ.
          </p>
        </>
      ),
      code: rs('hash % N'),
      log: log.warn(`mod 3 → mod 4: ${moved.length}/${USERS.length} keys moved`),
    });

    /* consistent hashing */
    s.nShards = 3;
    s.map = 'ring3';
    for (const u of USERS) s.assign[u] = ringShard(u, TOK3);
    s.moved = [];
    s.targets = [];
    r.step({
      title: 'Nếu dùng consistent hashing ngay từ đầu',
      note: (
        <>
          <p>
            Quay lại 3 shard, nhưng lần này dùng <b>vòng băm</b> (<a href="#/lesson/consistent-hashing">consistent hashing</a>). Mỗi shard đặt 2
            "token" (vnode) trên một vòng 0–360°. Key được băm ra một vị trí trên vòng và thuộc về token đầu tiên gặp được khi đi theo chiều kim
            đồng hồ.
          </p>
          <p>Phân bố hơi kém đều hơn mod một chút (thực tế dùng hàng trăm vnode mỗi shard để bù), nhưng đổi lại là thứ ở bước sau.</p>
        </>
      ),
      code: rs('consistent hashing'),
      log: log.app('ring: S1@30°,210° · S2@90°,270° · S3@150°,330°'),
    });

    s.nShards = 4;
    s.map = 'ring4';
    const before2 = { ...s.assign };
    for (const u of USERS) s.assign[u] = ringShard(u, TOK4);
    const moved2 = USERS.filter((u) => s.assign[u] !== before2[u]);
    s.moved = moved2;
    s.targets = [3];
    r.step({
      title: `Thêm S4 vào vòng: chỉ ${moved2.length}/${USERS.length} user chuyển, và chỉ sang S4`,
      note: (
        <p>
          S4 đặt 2 token ở 75° và 255°. Chỉ những key nằm trong cung ngay trước token mới ({moved2.map((u) => `u${u}`).join(', ')}) đổi chủ, và
          đều đi <b>sang S4</b>; không có key nào chuyển giữa S1, S2, S3. Khoảng 1/(N+1) = 25% dữ liệu di chuyển thay vì 75%. Cassandra, DynamoDB,
          Redis Cluster (biến thể hash slot) đều dựa trên ý tưởng này.
        </p>
      ),
      code: rs('consistent hashing'),
      log: log.ok(`ring: moved ${moved2.length}/${USERS.length} → S4`),
    });
  }

  if (st !== 'hash') {
    s.moved = [];
    s.targets = [];
    r.step({
      title: 'Router nạp shard map mới',
      note: (
        <p>
          Sau khi dữ liệu đã nằm ở S4, mọi router phải dùng <b>cùng một</b> shard map mới. Map thường lưu ở một nơi nhất quán (etcd, ZooKeeper,
          bảng metadata của Citus/Vitess) kèm số phiên bản; router thấy phiên bản mới thì nạp lại. Router nào còn giữ map cũ sẽ đọc nhầm shard,
          nên shard cũ cần từ chối các key không còn thuộc về nó.
        </p>
      ),
      code: rs('6. Router nạp'),
      log: log.app('shard map v2 published'),
    });
  }

  reset();
  r.step({
    title: 'Di chuyển dữ liệu khi hệ thống vẫn chạy',
    note: (
      <>
        <p>
          Không thể tắt hệ thống vài giờ để copy. Quy trình online thường là: <b>backfill</b> bản chụp các hàng cần chuyển, <b>catch-up</b> các
          thay đổi mới qua CDC/logical replication, <b>kiểm tra</b> hai bên khớp, rồi <b>cutover</b>: chặn ghi các key đó vài giây, đổi shard
          map, mở lại. Cuối cùng xoá dữ liệu thừa ở shard cũ.
        </p>
        <p>
          Lượng dữ liệu phải chuyển quyết định quá trình này kéo dài bao lâu, vì vậy chiến lược ít di chuyển (range tách khoảng, consistent
          hashing, directory) rất đáng giá. Một mẹo khác: chia sẵn nhiều shard logic (vd 1024) trên ít máy, khi thêm máy chỉ cần dời nguyên shard
          logic.
        </p>
      </>
    ),
    code: rs('2. Backfill', '7. Dọn'),
    log: log.app('backfill → CDC catch-up → verify → cutover'),
  });

  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Sharding chia dữ liệu theo <b>shard key</b> để chia tải ghi. Range giữ thứ tự (tốt cho truy vấn khoảng) nhưng dễ nóng ở khoá tăng dần;
          hash rải đều nhưng truy vấn khoảng phải scatter và mod N di chuyển gần hết dữ liệu khi đổi N (consistent hashing chữa điều này);
          directory linh hoạt nhất nhưng thêm một thành phần phải luôn sống. Truy vấn không có shard key luôn là scatter-gather.
        </p>
        <p>
          Đổi <b>chiến lược</b> và <b>loại truy vấn</b> trong Inputs để so sánh. Trước khi shard, hãy thử hết: index, cache,{' '}
          <a href="#/lesson/replication">replica</a>, partition trong một DB, máy to hơn. Sharding là quyết định rất khó quay lại.
        </p>
      </>
    ),
    log: log.ok('shard key tốt = có trong hầu hết truy vấn + tải đều'),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const SX = (i: number) => 20 + i * 235;
const SY = 310;

function chipPos(s: S, id: number): [number, number] {
  if (s.stage === 'single') {
    const k = USERS.indexOf(id);
    return [44 + k * 74, 392];
  }
  const sh = s.assign[id];
  const mates = USERS.filter((u) => s.assign[u] === sh);
  const k = mates.indexOf(id);
  return [SX(sh) + 12 + (k % 4) * 49, SY + 50 + Math.floor(k / 4) * 30];
}

function shardSub(s: S, i: number, st: Strategy): string {
  if (s.map === 'range') {
    const rg = s.ranges[i];
    if (!rg) return '(chưa có)';
    return `user ${rg[0]}–${rg[1] === Infinity ? '∞' : rg[1]}`;
  }
  if (s.map === 'hash3') return `hash % 3 = ${i}`;
  if (s.map === 'hash4') return `hash % 4 = ${i}`;
  if (s.map === 'ring3' || s.map === 'ring4') return 'token trên vòng';
  return st === 'directory' ? 'theo directory' : '';
}

function MapPanel({ s, st }: { s: S; st: Strategy }) {
  const x0 = 370;
  const y0 = 48;
  if (s.map === 'range') {
    const bx = 392;
    const bw = 520;
    const X = (v: number) => bx + (Math.min(v, 100) / 100) * bw;
    return (
      <g>
        <Box x={x0} y={y0} w={570} h={202} title="Shard map: range" sub="mốc ranh giới theo user_id" tone="muted" />
        {s.ranges.map(([lo, hi], i) => {
          const a = X(lo - 1);
          const b = X(hi === Infinity ? 100 : hi);
          return (
            <g key={i}>
              <rect x={a} y={150} width={b - a - 2} height={30} rx={5} className={`tone-${SHARD_TONE[i]}`} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: s.hot === i ? 2.6 : 1.3 }} />
              <text x={(a + b) / 2} y={170} fontSize={13} textAnchor="middle">
                S{i + 1}: {lo}–{hi === Infinity ? '∞' : hi}
              </text>
            </g>
          );
        })}
        {USERS.map((u) => (
          <g key={u}>
            <circle cx={X(u)} cy={136} r={4} className={`tone-${SHARD_TONE[s.assign[u] < 0 ? 0 : s.assign[u]]}`} style={{ fill: s.hlUsers.includes(u) ? 'var(--c-danger)' : 'var(--tone)' }} />
            <text x={X(u)} y={124} fontSize={11} textAnchor="middle" className="mono">
              {u}
            </text>
          </g>
        ))}
        {s.qRange && (
          <g>
            <rect x={X(s.qRange[0])} y={113} width={X(s.qRange[1]) - X(s.qRange[0])} height={72} rx={4} style={{ fill: 'none', stroke: 'var(--c-danger)', strokeDasharray: '4 3', strokeWidth: 1.6 }} />
          </g>
        )}
        {[0, 50, 100].map((v) => (
          <text key={v} x={X(v)} y={198} fontSize={11} textAnchor="middle" className="mono" style={{ fill: 'var(--muted)' }}>
            {v}
          </text>
        ))}
        {s.newIds && (
          <text x={912} y={236} fontSize={13.5} textAnchor="end" style={{ fill: 'var(--c-danger)' }}>
            user mới: 91, 92, 93… luôn rơi vào khoảng cuối →
          </text>
        )}
      </g>
    );
  }
  if (s.map === 'ring3' || s.map === 'ring4') {
    const cx = 500;
    const cy = 156;
    const R = 70;
    const P = (deg: number, rr = R): [number, number] => [cx + rr * Math.sin((deg * Math.PI) / 180), cy - rr * Math.cos((deg * Math.PI) / 180)];
    const toks = s.map === 'ring3' ? TOK3 : TOK4;
    return (
      <g>
        <Box x={x0} y={y0} w={570} h={202} title="Consistent hashing" tone="muted" />
        <circle cx={cx} cy={cy} r={R} style={{ fill: 'none', stroke: 'var(--line-2)', strokeWidth: 2 }} />
        {toks.map(([deg, sh]) => {
          const [x, y] = P(deg);
          const [lx, ly] = P(deg, R + 15);
          return (
            <g key={`${deg}`}>
              <rect x={x - 6} y={y - 6} width={12} height={12} rx={2} className={`tone-${SHARD_TONE[sh]}`} style={{ fill: 'var(--tone)' }} />
              <text x={lx} y={ly + 4} fontSize={11} textAnchor="middle" className="mono">
                S{sh + 1}
              </text>
            </g>
          );
        })}
        {USERS.map((u) => {
          const [x, y] = P(angle(u), R - 12);
          return <circle key={u} cx={x} cy={y} r={s.moved.includes(u) ? 5 : 3.5} className={`tone-${SHARD_TONE[s.assign[u]]}`} style={{ fill: 'var(--tone)', stroke: s.moved.includes(u) ? 'var(--c-danger)' : 'none', strokeWidth: 2 }} />;
        })}
        <Html x={600} y={70} w={330} h={174}>
          <div style={{ fontSize: 13.5, lineHeight: 1.35 }}>
            <div>Key → vị trí trên vòng (0–360°), thuộc về token đầu tiên theo chiều kim đồng hồ.</div>
            <div style={{ fontFamily: 'var(--mono)', fontSize: 11.5, marginTop: 6, lineHeight: '17px' }}>
              {USERS.slice(0, 6).map((u) => (
                <span key={u} style={{ display: 'inline-block', width: 105, color: s.moved.includes(u) ? 'var(--c-danger)' : undefined }}>
                  u{u}@{angle(u)}°→S{s.assign[u] + 1}
                </span>
              ))}
              {USERS.slice(6).map((u) => (
                <span key={u} style={{ display: 'inline-block', width: 105, color: s.moved.includes(u) ? 'var(--c-danger)' : undefined }}>
                  u{u}@{angle(u)}°→S{s.assign[u] + 1}
                </span>
              ))}
            </div>
          </div>
        </Html>
      </g>
    );
  }
  // bảng: hash hoặc directory
  const isHash = s.map === 'hash3' || s.map === 'hash4';
  const mod = s.map === 'hash4' ? 4 : 3;
  return (
    <g>
      <Box
        x={x0}
        y={y0}
        w={570}
        h={202}
        title={isHash ? `Shard map: murmur3(user_id) % ${mod}` : 'Directory: user_id → shard'}
        sub={isHash ? 'không cần lưu gì, chỉ cần công thức' : st === 'directory' ? 'lưu trong DB metadata, router cache trong RAM' : ''}
        tone="muted"
      />
      <Html x={382} y={96} w={546} h={148}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: '22px', columnGap: 6 }}>
          {USERS.map((u) => {
            const sh = s.assign[u] < 0 ? (isHash ? murmur(u) % mod : DIR[u]) : s.assign[u];
            const mv = s.moved.includes(u);
            const hl = s.hlUsers.includes(u) || s.dirHl.includes(u);
            return (
              <div
                key={u}
                style={{
                  padding: '0 5px',
                  borderRadius: 5,
                  whiteSpace: 'nowrap',
                  background: hl ? 'color-mix(in srgb, var(--c-danger) 16%, transparent)' : mv ? 'color-mix(in srgb, var(--c-kernel) 18%, transparent)' : 'transparent',
                }}
              >
                u{u}
                {isHash ? ` ${hex(murmur(u)).slice(0, 6)}…` : ''} →{' '}
                <b style={{ color: `var(--c-${SHARD_TONE[sh]})` }}>S{sh + 1}</b>
                {mv ? ' ↻' : ''}
              </div>
            );
          })}
        </div>
      </Html>
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const st = getStrat(inputs.strategy);
  const qt = getQ(inputs.query);

  return (
    <Stage label="Mô phỏng sharding">
      <Label x={20} y={30} size={18} weight={700}>
        Sharding bảng orders theo user_id · {STRAT_LABEL[st]} · truy vấn {qt === 'point' ? 'theo 1 user' : qt === 'range' ? 'theo khoảng' : 'không có shard key'}
      </Label>

      {/* Router */}
      <Box x={20} y={48} w={330} h={202} title="Router" sub="trong app · hoặc Vitess / Citus" tone="app" active={!!s.router} />
      <Html x={30} y={94} w={310} h={150}>
        {s.router ? (
          <div style={{ fontSize: 13.5, lineHeight: 1.3 }}>
            <div style={{ fontFamily: 'var(--mono)', fontSize: 11, lineHeight: '15px', padding: '3px 6px', borderRadius: 5, background: 'var(--bg)', border: '1px solid var(--line-2)' }}>
              {s.router.sql}
            </div>
            {s.router.calc.map((c, i) => (
              <div key={i} style={{ fontFamily: 'var(--mono)', fontSize: 11.5, marginTop: 3, color: c.startsWith('→') ? `var(--c-${s.router!.tone})` : undefined, fontWeight: c.startsWith('→') ? 700 : 400 }}>
                {c}
              </div>
            ))}
            {s.router.result && <div style={{ marginTop: 5, fontWeight: 700, color: 'var(--c-ok)' }}>✓ {s.router.result}</div>}
          </div>
        ) : (
          <div style={{ color: 'var(--muted)', fontSize: 14 }}>
            {s.stage === 'single' ? 'Chưa shard: mọi truy vấn vào một DB.' : 'Đang không có truy vấn.'}
            {s.loads && <div style={{ marginTop: 6, color: 'var(--text)' }}>Tải ghi theo shard: xem thanh bên dưới mỗi shard.</div>}
          </div>
        )}
      </Html>

      <MapPanel s={s} st={st} />

      {/* Wires */}
      {s.stage === 'split' &&
        [0, 1, 2, 3].slice(0, s.nShards).map((i) => (
          <Wire key={i} from={[185, 250]} to={[SX(i) + 107, SY]} tone={SHARD_TONE[i]} arrow="end" active={s.targets.includes(i) && !!s.router} dashed={!s.targets.includes(i)} />
        ))}

      {/* Shards */}
      {s.stage === 'single' ? (
        <Box x={20} y={SY} w={920} h={220} title="Một PostgreSQL: orders 3 TB" sub="mọi user, mọi đơn hàng, mọi lệnh ghi" tone="hw" active />
      ) : (
        [0, 1, 2, 3].map((i) => {
          const exists = i < s.nShards;
          const load = s.loads?.[i];
          const latText = s.lat[i];
          return (
            <g key={i}>
              <Box
                x={SX(i)}
                y={SY}
                w={215}
                h={220}
                title={exists ? `Shard S${i + 1}` : 'S4 (chưa có)'}
                sub={exists ? shardSub(s, i, st) : ''}
                tone={exists ? SHARD_TONE[i] : 'muted'}
                active={exists && s.targets.includes(i)}
                dashed={!exists}
                dim={!exists}
              />
              {exists && latText && <Pill x={SX(i) + 203 - (latText.length * 6.7 + 14)} y={SY + 8} text={latText} tone={latText.startsWith('41') ? 'danger' : 'ok'} solid />}
              {exists && load !== undefined && (
                <g>
                  <text x={SX(i) + 12} y={SY + 172} fontSize={13}>
                    tải ghi {load}%
                  </text>
                  {s.hot === i && <Pill x={SX(i) + 140} y={SY + 158} text="HOT" tone="danger" solid />}
                  <rect x={SX(i) + 12} y={SY + 182} width={190} height={14} rx={4} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
                  <rect x={SX(i) + 12} y={SY + 182} width={(190 * load) / 100} height={14} rx={4} className={`tone-${load > 40 ? 'danger' : SHARD_TONE[i]}`} style={{ fill: 'var(--tone)' }} />
                </g>
              )}
            </g>
          );
        })
      )}

      {/* User chips */}
      {USERS.map((u) => {
        const [x, y] = chipPos(s, u);
        const sh = s.assign[u];
        const tone: Tone = sh < 0 ? 'hw' : SHARD_TONE[sh];
        const hl = s.hlUsers.includes(u);
        const mv = s.moved.includes(u);
        return (
          <Mover key={u} x={x} y={y}>
            <g className={`tone-${tone}`}>
              <rect width={44} height={22} rx={6} style={{ fill: hl ? 'var(--tone)' : 'var(--tone-bg)', stroke: mv ? 'var(--c-danger)' : 'var(--tone)', strokeWidth: mv || hl ? 2.4 : 1.3 }} />
              <text x={22} y={15} fontSize={11} textAnchor="middle" className="mono" style={{ fill: hl ? 'var(--bg)' : 'var(--text)' }}>
                u{u}
              </text>
            </g>
          </Mover>
        );
      })}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần sharding?</h2>
      <p>
        <a href="#/lesson/replication">Replication</a> nhân bản toàn bộ dữ liệu: chia được tải đọc, nhưng mọi lệnh ghi vẫn đi qua một primary và
        mọi máy vẫn phải chứa toàn bộ dữ liệu. Khi lượng ghi hoặc kích thước dữ liệu vượt sức một máy, cách duy nhất là <b>chia dữ liệu</b>: mỗi
        máy giữ và ghi một phần. Đó là sharding (partition ngang qua nhiều máy).
      </p>
      <p>
        Lưu ý thuật ngữ: <b>partitioning</b> trong một database (Postgres <code>PARTITION BY RANGE</code>) chia bảng thành nhiều bảng con nhưng
        vẫn trên một máy, giúp xoá dữ liệu cũ nhanh và truy vấn bỏ qua partition không liên quan. <b>Sharding</b> đặt các phần ở nhiều máy khác
        nhau.
      </p>

      <h2>Ba chiến lược</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Range</th>
            <th>Hash</th>
            <th>Directory</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Cách chọn shard</td>
            <td>Key nằm trong khoảng nào</td>
            <td>hash(key) mod N, hoặc vòng băm</td>
            <td>Tra bảng key → shard</td>
          </tr>
          <tr>
            <td>Phân bố</td>
            <td>Theo dữ liệu, dễ lệch</td>
            <td>Đều (trừ hot key)</td>
            <td>Do bạn quyết định</td>
          </tr>
          <tr>
            <td>Truy vấn khoảng</td>
            <td>Tốt: ít shard</td>
            <td>Phải hỏi mọi shard</td>
            <td>Tuỳ cách đặt</td>
          </tr>
          <tr>
            <td>Thêm shard</td>
            <td>Tách một khoảng, ít di chuyển</td>
            <td>mod N: di chuyển ~N/(N+1); vòng băm: ~1/(N+1)</td>
            <td>Chỉ chuyển key được chọn</td>
          </tr>
          <tr>
            <td>Điểm yếu</td>
            <td>Khoá tăng dần → shard cuối luôn nóng</td>
            <td>Mất thứ tự, khó tách hot key</td>
            <td>Thêm một hệ thống phải luôn sống, nhất quán</td>
          </tr>
          <tr>
            <td>Ví dụ</td>
            <td>HBase, Bigtable, TiDB, CockroachDB (range tự tách)</td>
            <td>Cassandra, DynamoDB, Redis Cluster, Citus</td>
            <td>Vitess (lookup vindex), SaaS đa tenant</td>
          </tr>
        </tbody>
      </table>

      <h2>Chọn shard key cho bảng đơn hàng</h2>
      <p>
        <b>Trả lời câu hỏi tự kiểm tra</b>: chọn key xuất hiện trong hầu hết truy vấn và chia tải đều. Với đơn hàng thương mại điện tử,{' '}
        <code>user_id</code> (người mua) thường hợp: "đơn của tôi" chỉ chạm một shard, mọi đơn của một người nằm chung. Tránh:
      </p>
      <ul>
        <li>
          <code>order_id</code> tự tăng hoặc <code>created_at</code> với range: mọi đơn mới dồn vào shard cuối.
        </li>
        <li>
          <code>status</code>, <code>country</code>: ít giá trị, phân bố cực lệch.
        </li>
        <li>
          <code>shop_id</code> nếu có shop siêu lớn: một shop thành hot shard. Dùng hash(user_id), hoặc tách riêng shop lớn bằng directory, hoặc
          key ghép (<code>shop_id, bucket</code>).
        </li>
      </ul>
      <p>
        Bên bán cũng cần xem đơn theo shop? Đó là truy vấn không có shard key: ghi thêm một bảng phụ shard theo <code>shop_id</code>, hoặc đẩy
        qua CDC sang kho dữ liệu/search.
      </p>

      <h2>Cái giá của sharding</h2>
      <ul>
        <li>
          <b>Truy vấn chéo shard</b>: JOIN, GROUP BY, ORDER BY + LIMIT trên toàn bộ dữ liệu phải scatter-gather; latency bằng shard chậm nhất.
        </li>
        <li>
          <b>Transaction chéo shard</b>: không còn ACID miễn phí; cần <a href="#/lesson/two-phase-commit">2PC</a> hoặc{' '}
          <a href="#/lesson/saga">saga</a>.
        </li>
        <li>
          <b>Ràng buộc toàn cục</b>: UNIQUE trên cột không phải shard key, khoá ngoại giữa các shard, sequence tự tăng: phải tự làm (UUID/Snowflake
          id, bảng unique riêng).
        </li>
        <li>
          <b>Vận hành</b>: N lần backup, migration schema trên N database, resharding.
        </li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Hash là hết hot shard."</b> Hash chống lệch do phân bố key, không chống được một key quá nóng.
        </li>
        <li>
          <b>"Shard sớm cho chắc."</b> Một Postgres tốt trên máy lớn chịu được hàng TB và hàng chục nghìn ghi/giây. Shard sớm là trả cái giá ở trên
          khi chưa cần.
        </li>
        <li>
          <b>"Thêm shard là xong."</b> Phần khó là di chuyển dữ liệu online và cập nhật shard map nhất quán ở mọi router.
        </li>
      </ul>

      <h2>Thử thực tế</h2>
      <pre>
        <code>{`-- Citus (Postgres extension): shard bảng orders theo user_id
SELECT create_distributed_table('orders', 'user_id');
SELECT * FROM citus_shards WHERE table_name = 'orders'::regclass;
EXPLAIN SELECT * FROM orders WHERE user_id = 42;     -- Task Count: 1
EXPLAIN SELECT * FROM orders WHERE status = 'pending'; -- Task Count: 32 (mọi shard)

-- Postgres partition trong 1 máy (không phải sharding nhưng cùng ý tưởng)
CREATE TABLE orders (id bigint, user_id bigint, ...) PARTITION BY HASH (user_id);
CREATE TABLE orders_p0 PARTITION OF orders FOR VALUES WITH (MODULUS 4, REMAINDER 0);

# Redis Cluster: key → slot (CRC16 % 16384) → node
redis-cli -c CLUSTER KEYSLOT user:42`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/consistent-hashing">Consistent hashing</a>, <a href="#/lesson/replication">Replication</a>,{' '}
        <a href="#/lesson/redis-cache">Redis cache</a> (giảm tải đọc cho hot key), <a href="#/lesson/kafka">Kafka</a> (partition theo key, cùng ý
        tưởng).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'sharding',
  section: 'db',
  order: 514,
  level: 'Senior',
  title: 'Sharding & partitioning',
  short: 'Sharding',
  summary: 'Chia dữ liệu ra nhiều DB theo key: range, hash, directory. Hot shard, truy vấn chéo shard và resharding.',
  code: [
    { name: 'router', lang: 'go', source: '', variants: ROUTER, caption: 'Router chọn shard theo shard key' },
    { name: 'reshard.txt', lang: 'text', source: RESHARD_TXT, caption: 'Thêm shard và di chuyển dữ liệu' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Chiến lược',
      type: 'select',
      options: [
        { value: 'range', label: 'Range: theo khoảng user_id' },
        { value: 'hash', label: 'Hash: murmur3(user_id) % N' },
        { value: 'directory', label: 'Directory: bảng tra' },
      ],
    },
    {
      key: 'query',
      label: 'Loại truy vấn',
      type: 'select',
      options: [
        { value: 'point', label: 'WHERE user_id = 42' },
        { value: 'range', label: 'WHERE user_id BETWEEN 40 AND 55' },
        { value: 'scatter', label: "WHERE status = 'pending' (không có shard key)" },
      ],
    },
  ],
  defaults: { strategy: 'range', query: 'point' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Router / shard S1' },
    { tone: 'net', label: 'Shard S2' },
    { tone: 'dns', label: 'Shard S3' },
    { tone: 'kernel', label: 'Shard S4 (mới) / key bị di chuyển' },
    { tone: 'danger', label: 'Hot shard / key được truy vấn / shard chậm' },
    { tone: 'hw', label: 'Database chưa shard' },
  ],
};

export default lesson;
