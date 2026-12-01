import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Slots, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Persist = 'off' | 'rdb' | 'aof';

type DS =
  | { t: 'none'; lines: string[] }
  | { t: 'string'; v: string; ghost?: string; strike?: boolean; tone: Tone }
  | { t: 'hash'; rows: { f: string; v: string; hl?: boolean; note?: string }[] }
  | { t: 'list'; items: { id: string; text: string; tone?: Tone }[]; lost?: string }
  | { t: 'set'; members: string[]; reject?: string }
  | { t: 'zset'; rows: { m: string; s: number; hl?: boolean }[] }
  | { t: 'big'; n: string; mem: string };

interface Cl {
  sub: string;
  cmd: string;
  reply: string;
  tone: Tone;
  dead?: boolean;
}

interface KeyRow {
  k: string;
  type: string;
  ttl: string;
  hl?: boolean;
  bad?: boolean;
}

interface S {
  cl: Cl[];
  act: number[];
  queue: { id: string; text: string; tone?: Tone }[];
  run: string;
  runTone: Tone;
  focus: { key: string; type: string; cap: string; capTone: Tone; ds: DS };
  keys: KeyRow[];
  keysEmpty: string;
  tl: { kind: 'idle' | 'ops' | 'block' | 'scan' | 'unlink'; ms: number; label: string; sub: string; tone: Tone };
  disk: { sub: string; line1: string; line2: string; tone: Tone; hl: boolean };
  p99: { text: string; tone: Tone };
}

const nf = (n: number) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const sec = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1).replace('.', ',')} s` : `${Math.round(ms)} ms`);

/* ---------------- Code ---------------- */

const NAIVE: CodeFile['variants'] = {
  go: {
    file: 'naive.go',
    source: `// naive.go: ❌ những cách hay viết lúc mới dùng Redis (go-redis v9)
func countViewNaive(ctx context.Context, post string) { «nCount»
	n, _ := rdb.Get(ctx, "views:post:"+post).Int() // server khác cũng đang đọc «nCount»
	rdb.Set(ctx, "views:post:"+post, n+1, 0)        // ghi đè lượt của server khác «nCount»
}
func addToCartNaive(ctx context.Context, uid, sku string) { «nCart»
	cart := map[string]int{}
	raw, _ := rdb.Get(ctx, "cart:"+uid).Bytes() «nCart»
	json.Unmarshal(raw, &cart)
	cart[sku]++
	b, _ := json.Marshal(cart)
	rdb.Set(ctx, "cart:"+uid, b, 0) // ghi lại CẢ giỏ «nCart»
}
func workerPoll(ctx context.Context) { «nPoll»
	for {
		job, err := rdb.RPop(ctx, "queue:email").Result() «nPoll»
		if err == redis.Nil { time.Sleep(time.Second); continue } // hỏi suông mỗi giây «nPoll»
		sendEmail(job)
	}
}
func markSeenNaive(ctx context.Context, post, uid string) int64 { «nSeen»
	rdb.LPush(ctx, "seen:post:"+post, uid)        // xem lại = thêm bản trùng «nSeen»
	return rdb.LLen(ctx, "seen:post:"+post).Val() // đếm cả lượt trùng «nSeen»
}
func top3Naive(ctx context.Context) []Score { «nRank»
	all := rdb.HGetAll(ctx, "scores").Val() // kéo 100.000 field về app «nRank»
	list := toScores(all)
	sort.Slice(list, func(i, j int) bool { return list[i].Pts > list[j].Pts }) // sort lại mỗi request «nRank»
	return list[:3]
}
func saveOtpNaive(ctx context.Context, uid, code string) { «nOtp»
	rdb.Set(ctx, "otp:"+uid, code, 0) «nOtp»
	rdb.Expire(ctx, "otp:"+uid, 5*time.Minute) // app chết trước dòng này → OTP sống mãi «nOtp»
}
`,
  },
  node: {
    file: 'naive.ts',
    source: `// naive.ts: ❌ những cách hay viết lúc mới dùng Redis (ioredis)
export async function countViewNaive(post: string) { «nCount»
  const n = Number(await redis.get(\`views:post:\${post}\`)); // server khác cũng đang đọc «nCount»
  await redis.set(\`views:post:\${post}\`, n + 1);           // ghi đè lượt của server khác «nCount»
}
export async function addToCartNaive(uid: string, sku: string) { «nCart»
  const cart = JSON.parse((await redis.get(\`cart:\${uid}\`)) ?? "{}"); «nCart»
  cart[sku] = (cart[sku] ?? 0) + 1;
  await redis.set(\`cart:\${uid}\`, JSON.stringify(cart)); // ghi lại CẢ giỏ «nCart»
}
export async function workerPoll() { «nPoll»
  for (;;) {
    const job = await redis.rpop("queue:email"); «nPoll»
    if (job === null) { await sleep(1000); continue; } // hỏi suông mỗi giây «nPoll»
    await sendEmail(job);
  }
}
export async function markSeenNaive(post: string, uid: string) { «nSeen»
  await redis.lpush(\`seen:post:\${post}\`, uid); // xem lại = thêm bản trùng «nSeen»
  return redis.llen(\`seen:post:\${post}\`);     // đếm cả lượt trùng «nSeen»
}
export async function top3Naive() { «nRank»
  const all = await redis.hgetall("scores"); // kéo 100.000 field về app «nRank»
  return Object.entries(all).map(([u, p]) => ({ u, p: Number(p) }))
    .sort((a, b) => b.p - a.p).slice(0, 3); // sort lại mỗi request «nRank»
}
export async function saveOtpNaive(uid: string, code: string) { «nOtp»
  await redis.set(\`otp:\${uid}\`, code); «nOtp»
  await redis.expire(\`otp:\${uid}\`, 300); // app chết trước dòng này → OTP sống mãi «nOtp»
}
`,
  },
  java: {
    file: 'NaiveStore.java',
    source: `// NaiveStore.java: ❌ những cách hay viết lúc mới dùng Redis (Spring Data Redis)
void countViewNaive(String post) { «nCount»
  String n = redis.opsForValue().get("views:post:" + post); // server khác cũng đang đọc «nCount»
  redis.opsForValue().set("views:post:" + post, String.valueOf(Long.parseLong(n) + 1)); // ghi đè «nCount»
}
void addToCartNaive(String uid, String sku) throws IOException { «nCart»
  Map<String, Integer> cart = json.readValue(redis.opsForValue().get("cart:" + uid), CART_TYPE); «nCart»
  cart.merge(sku, 1, Integer::sum);
  redis.opsForValue().set("cart:" + uid, json.writeValueAsString(cart)); // ghi lại CẢ giỏ «nCart»
}
void workerPoll() throws InterruptedException { «nPoll»
  while (true) {
    String job = redis.opsForList().rightPop("queue:email"); «nPoll»
    if (job == null) { Thread.sleep(1000); continue; } // hỏi suông mỗi giây «nPoll»
    mailer.send(job);
  }
}
long markSeenNaive(String post, String uid) { «nSeen»
  redis.opsForList().leftPush("seen:post:" + post, uid); // xem lại = thêm bản trùng «nSeen»
  return redis.opsForList().size("seen:post:" + post);  // đếm cả lượt trùng «nSeen»
}
List<Map.Entry<Object, Object>> top3Naive() { «nRank»
  Map<Object, Object> all = redis.opsForHash().entries("scores"); // kéo 100.000 field về app «nRank»
  return all.entrySet().stream() // sort lại mỗi request «nRank»
      .sorted(Comparator.comparingLong(e -> -Long.parseLong((String) e.getValue()))).limit(3).toList(); «nRank»
}
void saveOtpNaive(String uid, String code) { «nOtp»
  redis.opsForValue().set("otp:" + uid, code); «nOtp»
  redis.expire("otp:" + uid, Duration.ofMinutes(5)); // app chết trước dòng này → OTP sống mãi «nOtp»
}
`,
  },
  csharp: {
    file: 'NaiveStore.cs',
    source: `// NaiveStore.cs: ❌ những cách hay viết lúc mới dùng Redis (StackExchange.Redis)
async Task CountViewNaive(string post) { «nCount»
    var n = (long)await db.StringGetAsync($"views:post:{post}"); // server khác cũng đang đọc «nCount»
    await db.StringSetAsync($"views:post:{post}", n + 1);        // ghi đè lượt của server khác «nCount»
}
async Task AddToCartNaive(string uid, string sku) { «nCart»
    var raw = (string?)await db.StringGetAsync($"cart:{uid}") ?? "{}"; «nCart»
    var cart = JsonSerializer.Deserialize<Dictionary<string, int>>(raw)!;
    cart[sku] = cart.GetValueOrDefault(sku) + 1;
    await db.StringSetAsync($"cart:{uid}", JsonSerializer.Serialize(cart)); // ghi lại CẢ giỏ «nCart»
}
async Task WorkerPoll() { «nPoll»
    while (true) {
        var job = await db.ListRightPopAsync("queue:email"); «nPoll»
        if (job.IsNull) { await Task.Delay(1000); continue; } // hỏi suông mỗi giây «nPoll»
        await mailer.Send(job!);
    }
}
async Task<long> MarkSeenNaive(string post, string uid) { «nSeen»
    await db.ListLeftPushAsync($"seen:post:{post}", uid);  // xem lại = thêm bản trùng «nSeen»
    return await db.ListLengthAsync($"seen:post:{post}"); // đếm cả lượt trùng «nSeen»
}
async Task<HashEntry[]> Top3Naive() { «nRank»
    var all = await db.HashGetAllAsync("scores"); // kéo 100.000 field về app «nRank»
    return all.OrderByDescending(e => (long)e.Value).Take(3).ToArray(); // sort lại mỗi request «nRank»
}
async Task SaveOtpNaive(string uid, string code) { «nOtp»
    await db.StringSetAsync($"otp:{uid}", code); «nOtp»
    await db.KeyExpireAsync($"otp:{uid}", TimeSpan.FromMinutes(5)); // app chết trước dòng này → OTP sống mãi «nOtp»
}
`,
  },
  rust: {
    file: 'naive.rs',
    source: `// naive.rs: ❌ những cách hay viết lúc mới dùng Redis (redis-rs, tokio)
async fn count_view_naive(c: &mut Conn, post: &str) -> RedisResult<()> { «nCount»
    let n: Option<i64> = c.get(format!("views:post:{post}")).await?; // server khác cũng đang đọc «nCount»
    c.set(format!("views:post:{post}"), n.unwrap_or(0) + 1).await    // ghi đè lượt của server khác «nCount»
}
async fn add_to_cart_naive(c: &mut Conn, uid: &str, sku: &str) -> RedisResult<()> { «nCart»
    let raw: Option<String> = c.get(format!("cart:{uid}")).await?; «nCart»
    let mut cart: HashMap<String, i64> = raw.map(|s| serde_json::from_str(&s).unwrap()).unwrap_or_default();
    *cart.entry(sku.to_string()).or_default() += 1;
    c.set(format!("cart:{uid}"), serde_json::to_string(&cart).unwrap()).await // ghi lại CẢ giỏ «nCart»
}
async fn worker_poll(c: &mut Conn) -> RedisResult<()> { «nPoll»
    loop {
        let job: Option<String> = c.rpop("queue:email", None).await?; «nPoll»
        let Some(job) = job else { sleep(Duration::from_secs(1)).await; continue }; // hỏi suông mỗi giây «nPoll»
        send_email(&job).await;
    }
}
async fn mark_seen_naive(c: &mut Conn, post: &str, uid: &str) -> RedisResult<i64> { «nSeen»
    c.lpush::<_, _, ()>(format!("seen:post:{post}"), uid).await?; // xem lại = thêm bản trùng «nSeen»
    c.llen(format!("seen:post:{post}")).await                     // đếm cả lượt trùng «nSeen»
}
async fn top3_naive(c: &mut Conn) -> RedisResult<Vec<(String, i64)>> { «nRank»
    let mut all: Vec<(String, i64)> = c.hgetall("scores").await?; // kéo 100.000 field về app «nRank»
    all.sort_by(|a, b| b.1.cmp(&a.1)); // sort lại mỗi request «nRank»
    all.truncate(3);
    Ok(all)
}
async fn save_otp_naive(c: &mut Conn, uid: &str, code: &str) -> RedisResult<()> { «nOtp»
    c.set::<_, _, ()>(format!("otp:{uid}"), code).await?; «nOtp»
    c.expire(format!("otp:{uid}"), 300).await // app chết trước dòng này → OTP sống mãi «nOtp»
}
`,
  },
};

const RIGHT: CodeFile['variants'] = {
  go: {
    file: 'store.go',
    source: `// store.go: mỗi use case một kiểu dữ liệu, một lệnh nguyên tử (go-redis v9)
func countView(ctx context.Context, post string) int64 { «incr»
	return rdb.Incr(ctx, "views:post:"+post).Val() // đọc-cộng-ghi trong 1 lệnh «incr»
}
func addToCart(ctx context.Context, uid, sku string, qty int64) { «cart»
	rdb.HIncrBy(ctx, "cart:"+uid, sku, qty) // chỉ sửa 1 field «cart»
	rdb.Expire(ctx, "cart:"+uid, 30*24*time.Hour) // giỏ bỏ quên 30 ngày thì tự xoá «cartTtl»
}
func enqueue(ctx context.Context, job string) error { «push»
	return rdb.LPush(ctx, "queue:email", job).Err() «push»
}
func workerSimple(ctx context.Context) { «pop»
	for {
		r, err := rdb.BRPop(ctx, 0, "queue:email").Result() // chặn trên Redis tới khi có job «pop»
		if err == nil { sendEmail(r[1]) } // ⚠ chết ở đây là mất job «pop»
	}
}
func workerSafe(ctx context.Context, me string) { «safe»
	for { // job nằm trong processing:<me> cho tới khi gửi xong «safe»
		job, err := rdb.BLMove(ctx, "queue:email", "processing:"+me, "RIGHT", "LEFT", 0).Result() «safe»
		if err == nil { sendEmail(job); rdb.LRem(ctx, "processing:"+me, 1, job) } «safe»
	}
}
func markSeen(ctx context.Context, post, uid string) (bool, int64) { «seen»
	added := rdb.SAdd(ctx, "seen:post:"+post, uid).Val() == 1 // đã có thì trả 0 «seen»
	return added, rdb.SCard(ctx, "seen:post:"+post).Val() «seen»
}
func addPoints(ctx context.Context, user string, pts float64) { «zadd»
	rdb.ZIncrBy(ctx, "lb:week", pts, user) // luôn giữ thứ tự, O(log N) «zadd»
}
func top3(ctx context.Context, me string) ([]redis.Z, int64) { «ztop»
	top := rdb.ZRevRangeWithScores(ctx, "lb:week", 0, 2).Val() «ztop»
	return top, rdb.ZRevRank(ctx, "lb:week", me).Val() + 1 // hạng đếm từ 0 «ztop»
}
func saveOtp(ctx context.Context, uid, code string) bool { «otp»
	return rdb.SetNX(ctx, "otp:"+uid, code, 5*time.Minute).Val() // = SET … EX 300 NX «otp»
}
func cleanupSessions(ctx context.Context) { «scan»
	it := rdb.Scan(ctx, 0, "session:*", 1000).Iterator() // SCAN theo lượt, không phải KEYS «scan»
	for it.Next(ctx) { rdb.Unlink(ctx, it.Val()) } // giải phóng RAM ở thread nền «unlink»
}
`,
  },
  node: {
    file: 'store.ts',
    source: `// store.ts: mỗi use case một kiểu dữ liệu, một lệnh nguyên tử (ioredis)
export const countView = (post: string) => «incr»
  redis.incr(\`views:post:\${post}\`); // đọc-cộng-ghi trong 1 lệnh «incr»
export async function addToCart(uid: string, sku: string, qty: number) { «cart»
  await redis.hincrby(\`cart:\${uid}\`, sku, qty); // chỉ sửa 1 field «cart»
  await redis.expire(\`cart:\${uid}\`, 30 * 86400); // giỏ bỏ quên 30 ngày thì tự xoá «cartTtl»
}
export const enqueue = (job: string) => redis.lpush("queue:email", job); «push»
// blocking: một kết nối riêng cho lệnh chặn, đừng dùng chung với request
export async function workerSimple() { «pop»
  for (;;) {
    const [, job] = (await blocking.brpop("queue:email", 0))!; // chặn tới khi có job «pop»
    await sendEmail(job); // ⚠ chết ở đây là mất job «pop»
  }
}
export async function workerSafe(me: string) { «safe»
  for (;;) { // job nằm trong processing:<me> cho tới khi gửi xong «safe»
    const job = (await blocking.blmove("queue:email", \`processing:\${me}\`, "RIGHT", "LEFT", 0))!; «safe»
    await sendEmail(job); await redis.lrem(\`processing:\${me}\`, 1, job); «safe»
  }
}
export async function markSeen(post: string, uid: string) { «seen»
  const added = await redis.sadd(\`seen:post:\${post}\`, uid); // đã có thì trả 0 «seen»
  return { added: added === 1, viewers: await redis.scard(\`seen:post:\${post}\`) }; «seen»
}
export const addPoints = (user: string, pts: number) => «zadd»
  redis.zincrby("lb:week", pts, user); // luôn giữ thứ tự, O(log N) «zadd»
export async function top3(me: string) { «ztop»
  const top = await redis.zrevrange("lb:week", 0, 2, "WITHSCORES"); «ztop»
  const r = await redis.zrevrank("lb:week", me); // hạng đếm từ 0 «ztop»
  return { top, rank: r === null ? null : r + 1 };
}
export const saveOtp = (uid: string, code: string) => «otp»
  redis.set(\`otp:\${uid}\`, code, "EX", 300, "NX"); // "OK", hoặc null nếu mã cũ còn hạn «otp»
export async function cleanupSessions() { «scan»
  const stream = redis.scanStream({ match: "session:*", count: 1000 }); // SCAN theo lượt «scan»
  for await (const keys of stream) if (keys.length) await redis.unlink(...keys); // giải phóng ở thread nền «unlink»
}
`,
  },
  java: {
    file: 'RedisStore.java',
    source: `// RedisStore.java: mỗi use case một kiểu dữ liệu, một lệnh nguyên tử (Spring Data Redis)
long countView(String post) { «incr»
  return redis.opsForValue().increment("views:post:" + post); // đọc-cộng-ghi trong 1 lệnh «incr»
}
void addToCart(String uid, String sku, long qty) { «cart»
  redis.opsForHash().increment("cart:" + uid, sku, qty); // chỉ sửa 1 field «cart»
  redis.expire("cart:" + uid, Duration.ofDays(30)); // giỏ bỏ quên 30 ngày thì tự xoá «cartTtl»
}
void enqueue(String job) { redis.opsForList().leftPush("queue:email", job); } «push»
void workerSimple() { «pop»
  while (true) { // rightPop có timeout = BRPOP «pop»
    String job = redis.opsForList().rightPop("queue:email", Duration.ofSeconds(30)); «pop»
    if (job != null) mailer.send(job); // ⚠ chết ở đây là mất job «pop»
  }
}
void workerSafe(String me) { «safe»
  while (true) { // move có timeout = BLMOVE: job nằm ở processing:<me> tới khi xong «safe»
    String job = redis.opsForList().move("queue:email", Direction.RIGHT, "processing:" + me, Direction.LEFT, Duration.ofSeconds(30)); «safe»
    if (job != null) { mailer.send(job); redis.opsForList().remove("processing:" + me, 1, job); } «safe»
  }
}
boolean markSeen(String post, String uid) { «seen»
  Long added = redis.opsForSet().add("seen:post:" + post, uid); // đã có thì trả 0 «seen»
  return added != null && added == 1; // đếm người xem: opsForSet().size() = SCARD «seen»
}
void addPoints(String user, double pts) { «zadd»
  redis.opsForZSet().incrementScore("lb:week", user, pts); // luôn giữ thứ tự, O(log N) «zadd»
}
Set<TypedTuple<String>> top3() { «ztop»
  return redis.opsForZSet().reverseRangeWithScores("lb:week", 0, 2); // hạng: reverseRank(...) + 1 «ztop»
}
boolean saveOtp(String uid, String code) { «otp»
  return Boolean.TRUE.equals(redis.opsForValue().setIfAbsent("otp:" + uid, code, Duration.ofMinutes(5))); // SET EX NX «otp»
}
void cleanupSessions() { «scan»
  try (Cursor<String> c = redis.scan(ScanOptions.scanOptions().match("session:*").count(1000).build())) { «scan»
    c.forEachRemaining(redis::unlink); // giải phóng RAM ở thread nền «unlink»
  }
}
`,
  },
  csharp: {
    file: 'RedisStore.cs',
    source: `// RedisStore.cs: mỗi use case một kiểu dữ liệu, một lệnh nguyên tử (StackExchange.Redis)
Task<long> CountView(string post) => «incr»
    db.StringIncrementAsync($"views:post:{post}"); // đọc-cộng-ghi trong 1 lệnh «incr»
async Task AddToCart(string uid, string sku, long qty) { «cart»
    await db.HashIncrementAsync($"cart:{uid}", sku, qty); // chỉ sửa 1 field «cart»
    await db.KeyExpireAsync($"cart:{uid}", TimeSpan.FromDays(30)); // giỏ bỏ quên 30 ngày thì tự xoá «cartTtl»
}
Task Enqueue(string job) => db.ListLeftPushAsync("queue:email", job); «push»
// SE.Redis ghép mọi lệnh vào 1 kết nối nên không có API lệnh chặn:
// worker dùng multiplexer riêng (workerDb), chờ tối đa 2 s mỗi lượt (< AsyncTimeout 5 s)
async Task WorkerSimple() { «pop»
    while (true) {
        var r = await workerDb.ExecuteAsync("BRPOP", "queue:email", 2); «pop»
        if (!r.IsNull) await mailer.Send((string)((RedisResult[])r!)[1]!); // ⚠ chết ở đây là mất job «pop»
    }
}
async Task WorkerSafe(string me) { «safe»
    while (true) { // job nằm ở processing:<me> cho tới khi gửi xong «safe»
        var job = await workerDb.ExecuteAsync("BLMOVE", "queue:email", $"processing:{me}", "RIGHT", "LEFT", 2); «safe»
        if (!job.IsNull) { await mailer.Send((string)job!); await db.ListRemoveAsync($"processing:{me}", (string)job!); } «safe»
    }
}
async Task<(bool, long)> MarkSeen(string post, string uid) { «seen»
    var added = await db.SetAddAsync($"seen:post:{post}", uid); // đã có thì false «seen»
    return (added, await db.SetLengthAsync($"seen:post:{post}")); «seen»
}
Task AddPoints(string user, double pts) => «zadd»
    db.SortedSetIncrementAsync("lb:week", user, pts); // luôn giữ thứ tự, O(log N) «zadd»
async Task<(SortedSetEntry[], long?)> Top3(string me) => ( «ztop»
    await db.SortedSetRangeByRankWithScoresAsync("lb:week", 0, 2, Order.Descending), «ztop»
    await db.SortedSetRankAsync("lb:week", me, Order.Descending) + 1); // hạng đếm từ 0 «ztop»
Task<bool> SaveOtp(string uid, string code) => «otp»
    db.StringSetAsync($"otp:{uid}", code, TimeSpan.FromMinutes(5), When.NotExists); // SET EX NX «otp»
async Task CleanupSessions() { «scan»
    await foreach (var key in server.KeysAsync(pattern: "session:*", pageSize: 1000)) // thư viện dùng SCAN «scan»
        await db.ExecuteAsync("UNLINK", key); // giải phóng RAM ở thread nền «unlink»
}
`,
  },
  rust: {
    file: 'store.rs',
    source: `// store.rs: mỗi use case một kiểu dữ liệu, một lệnh nguyên tử (redis-rs, tokio)
async fn count_view(c: &mut Conn, post: &str) -> RedisResult<i64> { «incr»
    c.incr(format!("views:post:{post}"), 1).await // đọc-cộng-ghi trong 1 lệnh «incr»
}
async fn add_to_cart(c: &mut Conn, uid: &str, sku: &str, qty: i64) -> RedisResult<()> { «cart»
    c.hincr::<_, _, _, ()>(format!("cart:{uid}"), sku, qty).await?; // chỉ sửa 1 field «cart»
    c.expire(format!("cart:{uid}"), 30 * 86_400).await // giỏ bỏ quên 30 ngày thì tự xoá «cartTtl»
}
async fn enqueue(c: &mut Conn, job: &str) -> RedisResult<()> { c.lpush("queue:email", job).await } «push»
async fn worker_simple(c: &mut Conn) -> RedisResult<()> { «pop»
    loop {
        let (_, job): (String, String) = c.brpop("queue:email", 0.0).await?; // chặn tới khi có job «pop»
        send_email(&job).await; // ⚠ chết ở đây là mất job «pop»
    }
}
async fn worker_safe(c: &mut Conn, me: &str) -> RedisResult<()> { «safe»
    loop { // job nằm ở processing:<me> cho tới khi gửi xong «safe»
        let job: String = c.blmove("queue:email", format!("processing:{me}"), Direction::Right, Direction::Left, 0.0).await?; «safe»
        send_email(&job).await;
        c.lrem::<_, _, ()>(format!("processing:{me}"), 1, &job).await?; «safe»
    }
}
async fn mark_seen(c: &mut Conn, post: &str, uid: &str) -> RedisResult<(bool, i64)> { «seen»
    let added: i64 = c.sadd(format!("seen:post:{post}"), uid).await?; // đã có thì trả 0 «seen»
    Ok((added == 1, c.scard(format!("seen:post:{post}")).await?)) «seen»
}
async fn add_points(c: &mut Conn, user: &str, pts: f64) -> RedisResult<f64> { «zadd»
    c.zincr("lb:week", user, pts).await // luôn giữ thứ tự, O(log N) «zadd»
}
async fn top3(c: &mut Conn, me: &str) -> RedisResult<(Vec<(String, f64)>, Option<i64>)> { «ztop»
    let top = c.zrevrange_withscores("lb:week", 0, 2).await?; «ztop»
    let rank: Option<i64> = c.zrevrank("lb:week", me).await?; // hạng đếm từ 0 «ztop»
    Ok((top, rank.map(|r| r + 1)))
}
async fn save_otp(c: &mut Conn, uid: &str, code: &str) -> RedisResult<bool> { «otp»
    let opts = SetOptions::default().conditional_set(ExistenceCheck::NX).with_expiration(SetExpiry::EX(300)); «otp»
    let r: Option<String> = c.set_options(format!("otp:{uid}"), code, opts).await?; // None nếu mã cũ còn hạn «otp»
    Ok(r.is_some())
}
async fn cleanup_sessions(c: &mut Conn, del: &mut Conn) -> RedisResult<()> { «scan»
    let mut it: AsyncIter<String> = c.scan_match("session:*").await?; // SCAN theo lượt, không phải KEYS «scan»
    while let Some(k) = it.next_item().await { del.unlink::<_, ()>(k).await?; } // giải phóng ở thread nền «unlink»
    Ok(())
}
`,
  },
};

const CLI_SH = `# redis-cli: gõ thử từng lệnh trên máy bạn (Redis 7.x)
> TYPE cart:7
hash
> OBJECT ENCODING views:post:7
"int"                                # string chứa số nguyên 64-bit
> INCR views:post:7
(integer) 43
> HINCRBY cart:7 giay 1
(integer) 1
> HGETALL cart:7
1) "ao"  2) "2"  3) "giay"  4) "1"
> EXPIRE cart:7 2592000              # 30 ngày, tính cho CẢ key
(integer) 1
> BRPOP queue:email 0                # 0 = chờ tới khi có job
1) "queue:email"  2) "job:1"
> BLMOVE queue:email processing:w1 RIGHT LEFT 0
"job:1"                              # nằm ở processing:w1 tới khi LREM
> SADD seen:post:7 u1
(integer) 0                          # đã có, không thêm
> SCARD seen:post:7
(integer) 2
> ZINCRBY lb:week 50 an
"1250"
> ZREVRANGE lb:week 0 2 WITHSCORES
1) "an"  2) "1250"  3) "binh"  4) "1180"  5) "chi"  6) "990"
> ZREVRANK lb:week chi
(integer) 2                          # đếm từ 0 → hạng 3
> SET otp:7 739215 EX 300 NX
OK
> TTL otp:7
(integer) 297
> KEYS session:*                     # ❌ quét MỌI key trong một lệnh
> SCAN 0 MATCH session:* COUNT 1000
1) "917504"                          # cursor cho lượt sau, "0" = xong
2) 1) "session:9f2c…"  2) "session:41ab…"  …
> MEMORY USAGE seen:post:viral
(integer) 139586437                  # ~130 MB
> DEL seen:post:viral                # ❌ giải phóng 2 triệu phần tử trên main thread
> UNLINK seen:post:viral             # gỡ khỏi keyspace, giải phóng ở thread nền
(integer) 1
> CONFIG GET save
1) "save"  2) "3600 1 300 100 60 10000"
> CONFIG GET appendonly
1) "appendonly"  2) "no"
> CONFIG SET appendonly yes          # bật AOF, mặc định appendfsync everysec
OK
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
const cli = (...f: string[]) => ref('redis-cli.sh', CLI_SH, ...f);

/* ---------------- Mô phỏng ---------------- */

const DISK: Record<Persist, { sub: string; line1: string; line2: string }> = {
  off: { sub: 'tắt: save "" · appendonly no', line1: 'Không ghi gì xuống đĩa', line2: 'Restart là Redis trống trơn' },
  rdb: { sub: 'RDB: save 3600 1 300 100 60 10000', line1: 'Định kỳ chụp cả RAM → dump.rdb', line2: 'Ảnh chụp gần nhất: 09:59:00' },
  aof: { sub: 'AOF: appendfsync everysec', line1: 'Mỗi lệnh ghi nối vào file AOF', line2: 'fsync mỗi giây · mất tối đa ~1 s' },
};

function build(inputs: Record<string, unknown>) {
  const N = Math.max(1, Math.min(20, Math.round(Number(inputs.keys ?? 10)) || 10));
  const pv = String(inputs.persist ?? 'rdb');
  const persist: Persist = pv === 'off' || pv === 'aof' ? pv : 'rdb';

  const total = N * 1e6;
  const matched = total * 0.4;
  const keysMs = N * 220; // ~0,12 µs/key để quét + ~0,25 µs/key khớp để dựng reply
  const rate = 40_000; // lệnh/giây từ mọi client lúc cao điểm
  const waiting = (rate * keysMs) / 1000;
  const timeouts = keysMs > 1000 ? (rate * (keysMs - 1000)) / 1000 : 0;
  const scanCalls = total / 1000;
  const delMs = 800;

  const blank = (sub: string): Cl => ({ sub, cmd: '', reply: '', tone: 'muted' });
  const r = recorder<S>({
    cl: [blank('app server'), blank('app server'), blank('worker gửi email')],
    act: [],
    queue: [],
    run: '(rảnh, chờ lệnh)',
    runTone: 'muted',
    focus: { key: '', type: '', cap: '', capTone: 'muted', ds: { t: 'none', lines: [] } },
    keys: [],
    keysEmpty: '(chưa có key)',
    tl: { kind: 'idle', ms: 0, label: '', sub: 'rảnh', tone: 'muted' },
    disk: { ...DISK[persist], tone: 'hw', hl: false },
    p99: { text: 'p99 0,3 ms', tone: 'ok' },
  });
  const s = r.state;

  const C = (i: number, cmd: string, reply = '', tone: Tone = 'muted') => {
    s.cl[i].cmd = cmd;
    s.cl[i].reply = reply;
    s.cl[i].tone = tone;
  };
  const Q = (...items: [string, string, Tone][]) => {
    s.queue = items.map(([id, text, tone]) => ({ id, text, tone }));
  };
  const key = (k: string, type: string, ttl = '∞', bad = false) => {
    s.keys.forEach((x) => (x.hl = false));
    const row = s.keys.find((x) => x.k === k);
    if (row) Object.assign(row, { type, ttl, hl: true, bad });
    else s.keys.push({ k, type, ttl, hl: true, bad });
  };
  const focus = (k: string, type: string, ds: DS, cap = '', capTone: Tone = 'muted') => {
    s.focus = { key: k, type, ds, cap, capTone };
  };
  const ops = (sub = 'mỗi lệnh ~1 µs · ~100.000 lệnh/s') => {
    s.tl = { kind: 'ops', ms: 1, label: 'lệnh ngắn nối nhau, không ai phải chờ lâu', sub, tone: 'kernel' };
    s.p99 = { text: 'p99 0,3 ms', tone: 'ok' };
  };

  /* ---------- 1. Mở đầu ---------- */
  r.step(
    {
      title: 'Redis không chỉ là cache GET/SET',
      note: (
        <>
          <p>
            Nhiều người mới chỉ dùng Redis như một cái <code>Map&lt;string, string&gt;</code> từ xa: <code>GET</code>, <code>SET</code> chuỗi JSON,
            còn lại tự xử lý trong app. Nhưng mỗi key trong Redis có <b>một kiểu dữ liệu</b>: <b>string</b>, <b>hash</b>, <b>list</b>,{' '}
            <b>set</b>, <b>sorted set</b> (và vài kiểu nâng cao như stream, HyperLogLog). Mỗi kiểu đi kèm các lệnh chạy <b>ngay trên server</b>,
            ví dụ "cộng 1", "thêm phần tử nếu chưa có", "lấy top 10".
          </p>
          <p>
            Bài này đi qua 6 việc rất hay gặp ở một app bán hàng: đếm lượt xem, giỏ hàng, hàng đợi gửi email, ai đã xem bài, bảng xếp hạng, mã OTP.
            Mỗi việc xem cách viết ngây thơ hỏng ở đâu, rồi chọn đúng kiểu dữ liệu. Cuối bài là 3 cái bẫy vận hành: <code>KEYS *</code>, big key và
            mất dữ liệu khi restart.
          </p>
        </>
      ),
      code: cli('TYPE cart:7'),
      log: log.os(`redis-server 7.2 :6379 · ${N} triệu key · persistence=${persist}`),
    },
    () => {
      focus('', '', {
        t: 'none',
        lines: ['Mỗi key có MỘT kiểu dữ liệu:', 'string · hash · list · set · sorted set', 'Kiểu quyết định lệnh nào dùng được,', 'và lệnh đó tốn bao nhiêu.'],
      });
    },
  );

  r.step(
    {
      title: 'Một main thread chạy lệnh lần lượt',
      note: (
        <>
          <p>
            Hàng trăm kết nối gửi lệnh cùng lúc, nhưng Redis chạy lệnh trên <b>một main thread</b>: vòng lặp sự kiện lấy lệnh đã đến rồi chạy{' '}
            <b>từng lệnh một, chạy xong mới tới lệnh sau</b>. Lệnh thường chỉ tốn vài micro giây trong RAM, nên một instance vẫn xử lý được cỡ
            100.000 lệnh mỗi giây.
          </p>
          <p>
            Hai hệ quả theo ta suốt bài: (1) <b>mỗi lệnh là nguyên tử</b>, không lệnh nào chen vào giữa một lệnh khác, nên không cần khoá;
            (2) <b>một lệnh chậm làm tất cả phải chờ</b>. Lệnh nguyên tử là thứ ta muốn tận dụng, còn lệnh chậm là thứ phải tránh.
          </p>
          <p className="muted">
            Redis 6+ có <code>io-threads</code> để đọc/ghi socket song song, nhưng phần chạy lệnh vẫn là một thread.
          </p>
        </>
      ),
      code: cli('INCR views:post:7'),
      log: log.os('event loop: 4 lệnh sẵn sàng trên 3 kết nối'),
    },
    () => {
      Q(['q1', 'GET views:post:7', 'app'], ['q2', 'HGETALL cart:7', 'net'], ['q3', 'BRPOP queue:email 0', 'dns'], ['q4', 'INCR views:post:7', 'net']);
      s.act = [0, 1, 2];
      C(0, 'GET views:post:7', '(chờ tới lượt)');
      C(1, 'HGETALL cart:7', '(chờ tới lượt)');
      C(2, 'BRPOP queue:email 0', '(chờ tới lượt)');
      s.run = 'lấy lệnh đầu hàng đợi → chạy → trả lời → lệnh kế';
      s.runTone = 'kernel';
      ops();
    },
  );

  /* ---------- 2. Bộ đếm ---------- */
  r.step(
    {
      title: 'Đếm lượt xem kiểu ngây thơ: GET rồi SET',
      note: (
        <>
          <p>
            Bài viết số 7 đang có <b>41</b> lượt xem. Hai người mở bài cùng lúc, request rơi vào hai app server khác nhau. Code ngây thơ: đọc số
            hiện tại bằng <code>GET</code>, cộng 1 trong app, rồi <code>SET</code> lại.
          </p>
          <p>
            Hai lệnh <code>GET</code> đến gần như cùng lúc nên cả hai đều đọc được <b>"41"</b>. Từng lệnh vẫn nguyên tử, nhưng{' '}
            <b>cặp GET + SET thì không</b>: giữa hai lệnh của API-1, lệnh của API-2 chen vào được.
          </p>
        </>
      ),
      code: 'naive:@nCount',
      log: [log.net('API-1 → GET views:post:7 → "41"'), log.net('API-2 → GET views:post:7 → "41"')],
    },
    () => {
      Q(['c1', 'GET views:post:7', 'app'], ['c2', 'GET views:post:7', 'net'], ['c3', 'SET views:post:7 42', 'app'], ['c4', 'SET views:post:7 42', 'net']);
      s.act = [0, 1];
      C(0, 'GET views:post:7', '→ "41"', 'app');
      C(1, 'GET views:post:7', '→ "41"', 'net');
      C(2, '', '');
      s.run = 'GET views:post:7 → "41" (2 lần)';
      key('views:post:7', 'string');
      focus('views:post:7', 'string', { t: 'string', v: '41', tone: 'kernel' }, 'cả hai server đều thấy 41');
    },
  );

  r.step(
    {
      title: 'Hai lần SET 42: mất một lượt xem',
      note: (
        <>
          <p>
            Mỗi server tự tính <code>41 + 1 = 42</code> rồi <code>SET views:post:7 42</code>. Lệnh sau ghi đè lệnh trước: có 2 lượt xem mà số chỉ
            tăng 1. Đây là <b>lost update</b>, cùng loại lỗi với bài <a href="#/lesson/like-counter">đếm lượt thích</a> trong database.
          </p>
          <p>
            Với 2 người thì mất 1 lượt nghe vô hại. Nhưng ở 2.000 lượt xem mỗi giây, khoảng cách GET→SET chỉ cần 0,5 ms là đã có hàng chục cặp
            chồng nhau mỗi giây, và con số trên trang sai lệch mãi mãi. Test trên máy mình (1 server, 1 người) không bao giờ thấy lỗi này.
          </p>
        </>
      ),
      code: 'naive:@nCount',
      log: [log.net('API-1 → SET views:post:7 42 → OK'), log.warn('API-2 → SET views:post:7 42 → OK (ghi đè, mất 1 lượt)')],
    },
    () => {
      s.queue = s.queue.slice(2);
      C(0, 'SET views:post:7 42', '→ OK', 'app');
      C(1, 'SET views:post:7 42', '→ OK (ghi đè!)', 'danger');
      s.run = 'SET views:post:7 42 → OK (2 lần)';
      s.runTone = 'danger';
      focus('views:post:7', 'string', { t: 'string', v: '42', ghost: 'kỳ vọng: 43', tone: 'danger' }, '2 lượt xem nhưng chỉ +1: lost update', 'danger');
    },
  );

  r.step(
    {
      title: 'INCR: đọc, cộng, ghi trong một lệnh',
      note: (
        <>
          <p>
            Sửa bằng <code>INCR views:post:7</code>. Redis tự đọc, cộng 1, ghi lại và trả số mới, tất cả trong <b>một lệnh</b> nên không có
            khe hở nào để lệnh khác chen vào. Hai request cùng lúc cho ra 43 rồi 44, không mất lượt nào, không cần khoá.
          </p>
          <p>
            Value vẫn là kiểu string, nhưng Redis lưu số nguyên 64-bit ngay bên trong (<code>OBJECT ENCODING</code> trả <code>int</code>). Key chưa
            có thì <code>INCR</code> coi như 0. Còn có <code>INCRBY</code>, <code>DECR</code>, <code>INCRBYFLOAT</code>. Đây cũng là nền của{' '}
            <a href="#/lesson/rate-limiting">rate limiting</a>: <code>INCR</code> + <code>EXPIRE</code> theo cửa sổ thời gian.
          </p>
        </>
      ),
      code: 'redis:@incr',
      log: [log.net('API-1 → INCR views:post:7 → (integer) 43'), log.ok('API-2 → INCR views:post:7 → (integer) 44')],
    },
    () => {
      Q(['i1', 'INCR views:post:7', 'app'], ['i2', 'INCR views:post:7', 'net']);
      C(0, 'INCR views:post:7', '→ (integer) 43', 'ok');
      C(1, 'INCR views:post:7', '→ (integer) 44', 'ok');
      s.run = 'INCR → 43, rồi INCR → 44';
      s.runTone = 'ok';
      focus('views:post:7', 'string', { t: 'string', v: '44', tone: 'ok' }, '2 lệnh INCR = đúng +2, không cần khoá', 'ok');
    },
  );

  /* ---------- 3. Giỏ hàng ---------- */
  r.step(
    {
      title: 'Giỏ hàng là một chuỗi JSON: sửa một món phải ghi cả giỏ',
      note: (
        <>
          <p>
            Khách số 7 mở shop trên cả điện thoại lẫn laptop. Giỏ đang là <code>{'{"ao":1}'}</code>, lưu thành một chuỗi JSON. Điện thoại thêm
            đôi giày, laptop tăng áo lên 2. Mỗi bên <code>GET</code> cả chuỗi, sửa trong app, rồi <code>SET</code> lại <b>toàn bộ</b>.
          </p>
          <p>
            Laptop ghi sau nên <code>{'{"ao":2}'}</code> đè lên <code>{'{"ao":1,"giay":1}'}</code>: <b>đôi giày biến mất</b>. Cùng lỗi lost update
            như bộ đếm, chỉ là khó nhận ra hơn vì không có con số nào để so. Thêm nữa, giỏ 50 món thì mỗi lần đổi 1 món phải kéo về và gửi lại cả
            vài KB.
          </p>
        </>
      ),
      code: 'naive:@nCart',
      log: [log.net('phone  → SET cart:7 {"ao":1,"giay":1}'), log.warn('laptop → SET cart:7 {"ao":2} (đè mất giày)')],
    },
    () => {
      Q(['k1', 'GET cart:7', 'app'], ['k2', 'GET cart:7', 'net'], ['k3', 'SET cart:7 {ao,giay}', 'app'], ['k4', 'SET cart:7 {ao:2}', 'net']);
      s.cl[0].sub = 'điện thoại của khách 7';
      s.cl[1].sub = 'laptop của khách 7';
      C(0, 'SET cart:7 {"ao":1,"giay":1}', '→ OK', 'app');
      C(1, 'SET cart:7 {"ao":2}', '→ OK (đè cả giỏ)', 'danger');
      s.run = 'SET cart:7 … (ghi đè cả chuỗi JSON)';
      s.runTone = 'danger';
      key('cart:7', 'string');
      focus('cart:7', 'string', { t: 'string', v: '{"ao":2}', ghost: '{"ao":1,"giay":1}', strike: true, tone: 'danger' }, 'đôi giày bị ghi đè mất', 'danger');
    },
  );

  r.step(
    {
      title: 'Hash: mỗi món một field, sửa field nào chỉ đụng field đó',
      note: (
        <>
          <p>
            Lưu giỏ bằng <b>hash</b>: key <code>cart:7</code>, mỗi field là một mã sản phẩm, value là số lượng.{' '}
            <code>HINCRBY cart:7 giay 1</code> và <code>HINCRBY cart:7 ao 1</code> sửa hai field khác nhau, mỗi lệnh nguyên tử, nên chạy theo thứ tự
            nào cũng ra cùng một kết quả: áo 2, giày 1.
          </p>
          <p>
            Lưu ý: key <code>cart:7</code> cũ đang là string. Gọi <code>HINCRBY</code> lên nó sẽ lỗi{' '}
            <code>WRONGTYPE Operation against a key holding the wrong kind of value</code>. Khi đổi kiểu dữ liệu phải xoá key cũ hoặc đặt tên key
            mới (vd <code>cart:v2:7</code>).
          </p>
        </>
      ),
      code: 'redis:@cart',
      log: [log.net('phone  → HINCRBY cart:7 giay 1 → (integer) 1'), log.ok('laptop → HINCRBY cart:7 ao 1 → (integer) 2')],
    },
    () => {
      Q(['h1', 'HINCRBY cart:7 giay 1', 'app'], ['h2', 'HINCRBY cart:7 ao 1', 'net']);
      C(0, 'HINCRBY cart:7 giay 1', '→ (integer) 1', 'ok');
      C(1, 'HINCRBY cart:7 ao 1', '→ (integer) 2', 'ok');
      s.run = 'HINCRBY: mỗi lệnh sửa đúng một field';
      s.runTone = 'ok';
      key('cart:7', 'hash');
      focus(
        'cart:7',
        'hash',
        { t: 'hash', rows: [{ f: 'ao', v: '2', hl: true, note: '+1 (laptop)' }, { f: 'giay', v: '1', hl: true, note: 'mới (điện thoại)' }] },
        'hai thay đổi đều còn: áo 2, giày 1',
        'ok',
      );
    },
  );

  r.step(
    {
      title: 'HGETALL để hiện giỏ, EXPIRE cho giỏ bỏ quên',
      note: (
        <>
          <p>
            Trang giỏ hàng gọi <code>HGETALL cart:7</code> (giỏ nhỏ nên rẻ), xoá món bằng <code>HDEL</code>, đếm số món bằng <code>HLEN</code>. Mỗi
            lần sửa giỏ ta gia hạn <code>EXPIRE cart:7 2592000</code> (30 ngày): giỏ bị bỏ quên sẽ tự biến mất thay vì nằm trong RAM mãi.
          </p>
          <p>
            TTL tính cho <b>cả key</b>, không cho từng field (Redis 7.4 mới có <code>HEXPIRE</code> cho field). <code>HINCRBY</code> và{' '}
            <code>EXPIRE</code> là hai lệnh riêng; nếu bắt buộc phải đi cùng nhau thì gói trong <code>MULTI</code>/<code>EXEC</code>. Ở đây lỡ thiếu
            EXPIRE một lần cũng vô hại vì lần sửa sau sẽ gia hạn.
          </p>
        </>
      ),
      code: 'redis:@cart,@cartTtl',
      log: [log.net('API-1 → HGETALL cart:7 → ao 2, giay 1'), log.net('API-2 → EXPIRE cart:7 2592000 → (integer) 1')],
    },
    () => {
      Q(['h3', 'HGETALL cart:7', 'app'], ['h4', 'EXPIRE cart:7 2592000', 'net']);
      C(0, 'HGETALL cart:7', '→ ao 2 · giay 1', 'app');
      C(1, 'EXPIRE cart:7 2592000', '→ (integer) 1', 'net');
      s.run = 'HGETALL cart:7 · EXPIRE cart:7 30 ngày';
      s.runTone = 'kernel';
      key('cart:7', 'hash', '30 ngày');
      focus('cart:7', 'hash', { t: 'hash', rows: [{ f: 'ao', v: '2' }, { f: 'giay', v: '1' }] }, 'TTL đặt cho cả key cart:7', 'kernel');
    },
  );

  /* ---------- 4. Hàng đợi ---------- */
  r.step(
    {
      title: 'Hàng đợi email: worker hỏi suông mỗi giây',
      note: (
        <>
          <p>
            Gửi email mất ~2 giây nên ta đẩy ra worker chạy nền. Cách đầu tiên hay nghĩ tới: worker gọi <code>RPOP queue:email</code> liên tục,
            rỗng thì ngủ 1 giây.
          </p>
          <p>
            Hai cái giá: (1) job phải chờ <b>tới 1 giây</b> mới được nhặt; (2) hàng đợi rỗng phần lớn thời gian nên đa số lệnh là hỏi suông. 20
            worker hỏi mỗi giây là 72.000 lệnh vô ích mỗi giờ; giảm thời gian ngủ để nhanh hơn thì số lệnh suông tăng theo.
          </p>
        </>
      ),
      code: 'naive:@nPoll',
      log: [log.net('worker → RPOP queue:email → (nil)'), log.app('worker: không có job, sleep 1s')],
    },
    () => {
      Q(['p1', 'RPOP queue:email', 'dns']);
      s.act = [2];
      C(0, '', '');
      C(1, '', '');
      s.cl[0].sub = 'app server';
      s.cl[1].sub = 'app server';
      C(2, 'RPOP queue:email', '→ (nil) · sleep 1 s', 'muted');
      s.run = 'RPOP queue:email → (nil)';
      s.runTone = 'muted';
      key('queue:email', 'list');
      focus('queue:email', 'list', { t: 'list', items: [] }, 'list rỗng: worker hỏi rồi ngủ, hỏi rồi ngủ', 'muted');
    },
  );

  r.step(
    {
      title: 'BRPOP: worker chờ ngay trên Redis',
      note: (
        <>
          <p>
            <code>BRPOP queue:email 0</code> là bản <b>chặn</b> của RPOP: list rỗng thì Redis giữ kết nối đó lại, không trả lời, cho tới khi có
            phần tử (số 0 nghĩa là chờ mãi). Worker không tốn lệnh nào khi rảnh, và job được nhặt ngay khi vừa vào hàng.
          </p>
          <p>
            Chỉ kết nối của worker bị "treo", main thread của Redis vẫn chạy lệnh khác bình thường. Vì vậy client nên dùng{' '}
            <b>một kết nối riêng</b> cho lệnh chặn, đừng dùng chung kết nối đang phục vụ request web.
          </p>
        </>
      ),
      code: 'redis:@pop',
      log: log.net('worker → BRPOP queue:email 0 (đang chờ…)'),
    },
    () => {
      s.queue = [];
      C(2, 'BRPOP queue:email 0', '(đang chờ trên Redis…)', 'dns');
      s.run = '(rảnh) worker đang chặn ở BRPOP';
      focus('queue:email', 'list', { t: 'list', items: [] }, 'worker chờ sẵn, không tốn lệnh nào', 'kernel');
    },
  );

  r.step(
    {
      title: 'LPUSH vào đầu, worker nhận từ cuối: FIFO',
      note: (
        <>
          <p>
            Hai khách vừa đăng ký: API-1 <code>LPUSH queue:email job:1</code>, API-2 <code>LPUSH queue:email job:2</code>. <code>LPUSH</code> thêm vào
            đầu list, <code>BRPOP</code> lấy từ cuối, nên job vào trước ra trước. Redis giao ngay <code>job:1</code> cho worker đang chờ; list còn{' '}
            <code>job:2</code>.
          </p>
          <p>
            List trong Redis thêm/lấy ở hai đầu tốn O(1), dù list dài cả triệu phần tử. Nhưng truy cập ở giữa (<code>LINDEX</code>,{' '}
            <code>LRANGE</code> rộng) là O(N).
          </p>
        </>
      ),
      code: 'redis:@push',
      log: [log.net('API-1 → LPUSH queue:email job:1 → (integer) 1'), log.ok('worker ← BRPOP → "job:1" (ngay lập tức)')],
    },
    () => {
      Q(['l1', 'LPUSH … job:1', 'app'], ['l2', 'LPUSH … job:2', 'net']);
      s.act = [0, 1, 2];
      C(0, 'LPUSH queue:email job:1', '→ (integer) 1', 'app');
      C(1, 'LPUSH queue:email job:2', '→ (integer) 1', 'net');
      C(2, 'BRPOP queue:email 0', '→ "job:1" · đang gửi', 'ok');
      s.run = 'LPUSH → giao job:1 ngay cho worker đang chờ';
      s.runTone = 'ok';
      focus('queue:email', 'list', { t: 'list', items: [{ id: 'job2', text: 'job:2', tone: 'net' }] }, 'job:1 đã sang worker, còn job:2', 'ok');
    },
  );

  r.step(
    {
      title: 'Worker chết sau khi lấy job: job biến mất',
      note: (
        <>
          <p>
            Worker vừa lấy <code>job:1</code> thì bị kill (deploy, hết RAM). <code>BRPOP</code> đã <b>xoá</b> job khỏi list lúc trả về, Redis không
            biết worker có làm xong hay không. Khách số 1 không bao giờ nhận email chào mừng, và không log nào báo lỗi.
          </p>
          <p>
            Sửa: <code>BLMOVE queue:email processing:w1 RIGHT LEFT 0</code> chuyển job sang list <code>processing:w1</code> trong cùng một lệnh;
            gửi xong mới <code>LREM</code>. Worker chết thì job vẫn nằm trong processing, một tiến trình dọn dẹp đưa nó về hàng. Muốn có ack,
            retry, nhiều nhóm consumer thì dùng <b>Redis Streams</b> (<code>XREADGROUP</code>/<code>XACK</code>), hoặc{' '}
            <a href="#/lesson/job-queue-db">hàng đợi bằng PostgreSQL</a>, <a href="#/lesson/rabbitmq">RabbitMQ</a>.
          </p>
        </>
      ),
      code: 'redis:@safe',
      log: [log.warn('worker: SIGKILL khi đang gửi job:1'), log.warn('job:1 không còn ở đâu cả: mất')],
    },
    () => {
      s.queue = [];
      s.act = [2];
      s.cl[2].dead = true;
      C(2, 'BRPOP queue:email 0', '✗ chết khi đang gửi job:1', 'danger');
      s.cl[2].dead = true;
      s.run = '(Redis không biết job:1 đã xử lý xong chưa)';
      s.runTone = 'danger';
      focus(
        'queue:email',
        'list',
        { t: 'list', items: [{ id: 'job2', text: 'job:2', tone: 'net' }], lost: 'job:1 đã rời list → worker chết → mất' },
        'sửa: BLMOVE sang processing:w1, xong mới LREM',
        'danger',
      );
    },
  );

  /* ---------- 5. Set ---------- */
  r.step(
    {
      title: 'Ai đã xem bài? Lưu bằng list thì bị trùng',
      note: (
        <>
          <p>
            Cần biết "người này đã xem bài 7 chưa" và "bao nhiêu <b>người</b> đã xem". Code ngây thơ <code>LPUSH seen:post:7 u1</code> mỗi lần xem.
            u1 mở bài hai lần → list có <code>u1, u2, u1</code>: <code>LLEN</code> trả 3 nhưng chỉ có 2 người.
          </p>
          <p>
            Muốn kiểm tra "u1 đã xem chưa" thì phải <code>LRANGE seen:post:7 0 -1</code> kéo cả list về rồi tìm: O(N). Bài có 50.000 lượt xem là
            50.000 phần tử chạy qua mạng cho mỗi câu hỏi có/không.
          </p>
        </>
      ),
      code: 'naive:@nSeen',
      log: [log.net('API-1 → LPUSH seen:post:7 u1 → (integer) 3'), log.warn('LLEN = 3, nhưng chỉ có 2 người')],
    },
    () => {
      s.cl[2].dead = false;
      C(2, '', '');
      Q(['s1', 'LPUSH seen:post:7 u1', 'app'], ['s2', 'LLEN seen:post:7', 'net']);
      s.act = [0, 1];
      C(0, 'LPUSH seen:post:7 u1', '→ (integer) 3', 'app');
      C(1, 'LLEN seen:post:7', '→ (integer) 3 ✗', 'danger');
      s.run = 'LPUSH thêm bản trùng, không hỏi gì';
      s.runTone = 'danger';
      key('seen:post:7', 'list');
      focus(
        'seen:post:7',
        'list',
        {
          t: 'list',
          items: [
            { id: 'u1b', text: 'u1', tone: 'danger' },
            { id: 'u2', text: 'u2', tone: 'app' },
            { id: 'u1', text: 'u1', tone: 'app' },
          ],
        },
        '3 phần tử nhưng chỉ 2 người',
        'danger',
      );
    },
  );

  r.step(
    {
      title: 'Set: SADD trả 0 nếu phần tử đã có',
      note: (
        <>
          <p>
            <b>Set</b> là tập không trùng, không thứ tự. <code>SADD seen:post:7 u1</code> trả <b>1</b> nếu vừa thêm, <b>0</b> nếu đã có: một lệnh vừa
            ghi vừa cho biết "lần đầu hay không". <code>SISMEMBER</code> kiểm tra có/không trong O(1), <code>SCARD</code> đếm số người trong O(1).
            Còn có <code>SINTER</code> (bạn chung), <code>SUNION</code>, <code>SDIFF</code>.
          </p>
          <p>
            Giá phải trả là RAM: mỗi phần tử tốn cỡ 50–70 byte. Bài có 2 triệu người xem là ~130 MB cho một key. Nếu chỉ cần <b>đếm xấp xỉ</b>{' '}
            thì dùng HyperLogLog (<code>PFADD</code>/<code>PFCOUNT</code>): 12 KB cố định, sai số ~0,81% (xem{' '}
            <a href="#/lesson/bloom-hll">Bloom filter &amp; HyperLogLog</a>).
          </p>
        </>
      ),
      code: 'redis:@seen',
      log: [log.net('API-1 → SADD seen:post:7 u1 → (integer) 0'), log.ok('API-2 → SCARD seen:post:7 → (integer) 2')],
    },
    () => {
      Q(['s3', 'SADD seen:post:7 u1', 'app'], ['s4', 'SCARD seen:post:7', 'net']);
      C(0, 'SADD seen:post:7 u1', '→ (integer) 0 · đã có', 'ok');
      C(1, 'SCARD seen:post:7', '→ (integer) 2', 'ok');
      s.run = 'SADD u1 → 0 (đã có) · SCARD → 2';
      s.runTone = 'ok';
      key('seen:post:7', 'set');
      focus('seen:post:7', 'set', { t: 'set', members: ['u1', 'u2'], reject: 'SADD u1 → 0: đã có, không thêm' }, 'mỗi người đúng một lần', 'ok');
    },
  );

  /* ---------- 6. Sorted set ---------- */
  r.step(
    {
      title: 'Bảng xếp hạng: HGETALL rồi sort trong app',
      note: (
        <>
          <p>
            Điểm tuần của 100.000 người chơi lưu trong hash <code>scores</code>. Mỗi lần mở trang top 3, app gọi <code>HGETALL scores</code> rồi sort
            trong app. Một lần kéo ~2,5 MB qua mạng, và chính Redis tốn ~30 ms main thread để dựng câu trả lời đó: 30 ms mọi client khác phải chờ.
          </p>
          <p>
            200 lượt mở trang mỗi giây → ~500 MB/s, gấp 4 lần băng thông card mạng 1 Gbit/s (~125 MB/s), và Redis bận 6 giây cho mỗi giây thực:
            không thể chạy nổi. Chỉ để lấy 3 dòng.
          </p>
        </>
      ),
      code: 'naive:@nRank',
      log: [log.net('API-1 → HGETALL scores → 100.000 field (~2,5 MB)'), log.warn('redis: lệnh mất 30 ms, các client khác chờ')],
    },
    () => {
      Q(['z1', 'HGETALL scores', 'app'], ['z2', 'GET views:post:7', 'net'], ['z3', 'SADD seen:post:7 u9', 'net']);
      C(0, 'HGETALL scores', '→ 100.000 field (~2,5 MB)', 'danger');
      C(1, 'GET views:post:7', '(chờ 30 ms…)', 'muted');
      s.run = 'HGETALL scores: dựng reply 100.000 field';
      s.runTone = 'danger';
      key('scores', 'hash');
      focus(
        'scores',
        'hash · 100.000 field',
        { t: 'none', lines: ['Mỗi request: kéo 100.000 field (~2,5 MB)', 'Redis bận ~30 ms cho một lệnh', 'App sort 100.000 phần tử: O(N log N)', '200 req/s → ~500 MB/s qua mạng ✗'] },
        'tốn cả Redis, mạng lẫn app chỉ để lấy top 3',
        'danger',
      );
      s.tl = { kind: 'block', ms: 30, label: 'HGETALL scores ~30 ms: mọi lệnh khác xếp hàng', sub: 'một lệnh O(N) chặn tất cả', tone: 'danger' };
      s.p99 = { text: 'p99 31 ms', tone: 'danger' };
    },
  );

  r.step(
    {
      title: 'Sorted set: ZINCRBY giữ thứ tự sẵn',
      note: (
        <>
          <p>
            <b>Sorted set</b> (ZSET) là set mà mỗi phần tử có một <b>score</b>, luôn được giữ theo thứ tự score. <code>ZINCRBY lb:week 50 an</code>{' '}
            cộng 50 điểm cho An và tự đặt An vào đúng vị trí mới, tốn O(log N): với 100.000 người chỉ cỡ 17 bước.
          </p>
          <p>
            Bên trong là hash table (tra score theo tên, O(1)) cộng <a href="#/lesson/skip-list">skip list</a> (giữ thứ tự). Thứ tự được duy trì{' '}
            <b>lúc ghi</b>, nên lúc đọc không phải sort lại.
          </p>
        </>
      ),
      code: 'redis:@zadd',
      log: log.ok('API-1 → ZINCRBY lb:week 50 an → "1250" (lên hạng 1)'),
    },
    () => {
      Q(['z4', 'ZINCRBY lb:week 50 an', 'app']);
      C(0, 'ZINCRBY lb:week 50 an', '→ "1250"', 'ok');
      C(1, '', '');
      s.run = 'ZINCRBY: cộng điểm rồi chèn lại đúng chỗ, O(log N)';
      s.runTone = 'ok';
      s.keys = s.keys.filter((k) => k.k !== 'scores');
      key('lb:week', 'zset');
      focus(
        'lb:week',
        'sorted set',
        { t: 'zset', rows: [{ m: 'an', s: 1250, hl: true }, { m: 'binh', s: 1180 }, { m: 'chi', s: 990 }, { m: 'dung', s: 760 }] },
        'An +50 → 1250, tự nhảy lên đầu',
        'ok',
      );
      ops();
    },
  );

  r.step(
    {
      title: 'ZREVRANGE lấy top 3, ZREVRANK lấy hạng của tôi',
      note: (
        <>
          <p>
            <code>ZREVRANGE lb:week 0 2 WITHSCORES</code> trả 3 người điểm cao nhất, O(log N + 3): vài chục byte thay vì 2,5 MB.{' '}
            <code>ZREVRANK lb:week chi</code> trả <b>2</b> vì hạng <b>đếm từ 0</b>, nên Chi đứng thứ 3. Quên cộng 1 là lỗi rất hay gặp.
          </p>
          <p>
            Bằng điểm thì Redis xếp theo thứ tự chữ cái của tên phần tử, không phải ai đạt trước. Bài{' '}
            <a href="#/lesson/leaderboard">Bảng xếp hạng</a> đi sâu vào điểm ghép, theo mùa và đồng bộ với database.
          </p>
        </>
      ),
      code: 'redis:@ztop',
      log: [log.net('API-2 → ZREVRANGE lb:week 0 2 WITHSCORES'), log.ok('API-1 → ZREVRANK lb:week chi → (integer) 2 → hạng 3')],
    },
    () => {
      Q(['z5', 'ZREVRANGE lb:week 0 2', 'net'], ['z6', 'ZREVRANK lb:week chi', 'app']);
      s.act = [0, 1];
      C(1, 'ZREVRANGE lb:week 0 2 WITHSCORES', '→ an 1250 · binh 1180 · chi 990', 'ok');
      C(0, 'ZREVRANK lb:week chi', '→ (integer) 2 → hạng 3', 'ok');
      s.run = 'ZREVRANGE 0 2 · ZREVRANK chi';
      focus(
        'lb:week',
        'sorted set',
        { t: 'zset', rows: [{ m: 'an', s: 1250, hl: true }, { m: 'binh', s: 1180, hl: true }, { m: 'chi', s: 990, hl: true }, { m: 'dung', s: 760 }] },
        'top 3 trả về ngay, hạng đếm từ 0',
        'ok',
      );
    },
  );

  /* ---------- 7. TTL ---------- */
  r.step(
    {
      title: 'Mã OTP 5 phút: SET rồi EXPIRE là hai lệnh',
      note: (
        <>
          <p>
            Mã OTP chỉ được sống 5 phút. Code ngây thơ: <code>SET otp:7 739215</code>, rồi dòng sau mới <code>EXPIRE otp:7 300</code>. API-1 bị
            restart (deploy) đúng giữa hai dòng: key đã có mà không có hạn. <code>TTL otp:7</code> trả <b>-1</b> nghĩa là "sống mãi".
          </p>
          <p>
            Một mã OTP không bao giờ hết hạn thì kẻ tấn công có thời gian vô hạn để dò 1 triệu tổ hợp. Một bẫy khác cùng họ: gọi <code>SET</code>{' '}
            lại một key đang có TTL mà không kèm <code>EX</code> sẽ <b>xoá luôn TTL</b> (muốn giữ thì thêm <code>KEEPTTL</code>).
          </p>
        </>
      ),
      code: 'naive:@nOtp',
      log: [log.net('API-1 → SET otp:7 739215 → OK'), log.warn('API-1 restart trước EXPIRE → TTL otp:7 = -1')],
    },
    () => {
      Q(['o1', 'SET otp:7 739215', 'app']);
      s.act = [0];
      C(1, '', '');
      C(0, 'SET otp:7 739215', '✗ restart trước EXPIRE', 'danger');
      s.cl[0].dead = true;
      s.run = 'SET otp:7 739215 (không có hạn)';
      s.runTone = 'danger';
      key('otp:7', 'string', '-1 (mãi)', true);
      focus('otp:7', 'string', { t: 'string', v: '739215', ghost: 'EXPIRE otp:7 300 (không bao giờ tới)', strike: true, tone: 'danger' }, 'TTL -1: mã sống mãi, dò được mãi', 'danger');
    },
  );

  r.step(
    {
      title: 'SET … EX 300 NX: có hạn ngay từ lúc tạo',
      note: (
        <>
          <p>
            <code>SET otp:7 739215 EX 300 NX</code> ghi value <b>và</b> hạn 300 giây trong một lệnh: không có khoảnh khắc nào key tồn tại mà không có
            hạn. <code>NX</code> nghĩa là chỉ ghi nếu key chưa có: bấm "gửi lại mã" liên tục thì lệnh trả <code>(nil)</code>, mã cũ vẫn giữ, không ai
            spam được hàng loạt mã mới.
          </p>
          <p>
            Hết hạn, key biến mất: <code>GET</code> trả <code>(nil)</code>. Redis xoá key hết hạn khi có lệnh chạm vào (lazy) và bằng chu kỳ quét
            ngẫu nhiên ở nền; chi tiết ở bài <a href="#/lesson/redis-cache">Redis cache, TTL &amp; eviction</a>. Luồng đăng nhập OTP đầy đủ (giới hạn
            số lần thử) ở bài <a href="#/lesson/otp-login">OTP login</a>.
          </p>
        </>
      ),
      code: 'redis:@otp',
      log: [log.ok('API-1 → SET otp:7 739215 EX 300 NX → OK'), log.net('API-2 → SET otp:7 … NX → (nil) (mã cũ còn hạn)')],
    },
    () => {
      s.cl[0].dead = false;
      Q(['o2', 'SET otp:7 … EX 300 NX', 'app'], ['o3', 'SET otp:7 … NX', 'net'], ['o4', 'TTL otp:7', 'app']);
      s.act = [0, 1];
      C(0, 'SET otp:7 739215 EX 300 NX', '→ OK · TTL 300', 'ok');
      C(1, 'SET otp:7 518403 EX 300 NX', '→ (nil) · mã cũ còn hạn', 'net');
      s.run = 'SET … EX 300 NX → OK, lần 2 → (nil)';
      s.runTone = 'ok';
      key('otp:7', 'string', '300 s');
      focus('otp:7', 'string', { t: 'string', v: '739215  ·  TTL 300 s', tone: 'ok' }, 'value và hạn được ghi cùng một lúc', 'ok');
    },
  );

  /* ---------- 8. Bẫy: KEYS ---------- */
  r.step(
    {
      title: `Dọn session cũ bằng KEYS session:* trên ${N} triệu key`,
      note: (
        <>
          <p>
            Một job dọn dẹp cần xoá các session định dạng cũ và gọi <code>KEYS session:*</code>. Lệnh này <b>duyệt toàn bộ {N} triệu key</b> trong
            một lần chạy rồi dựng một câu trả lời chứa ~{nf(matched / 1e6)} triệu tên key. Ước lượng ~0,1 µs cho mỗi key duyệt qua và ~0,25 µs cho
            mỗi key khớp: main thread bận khoảng <b>{sec(keysMs)}</b>.
          </p>
          <p>
            Vì chỉ có một main thread, trong {sec(keysMs)} đó <b>không lệnh nào khác được chạy</b>: GET, INCR, BRPOP của mọi app server đều nằm
            trong hàng đợi. Trên máy dev với 200 key, <code>KEYS</code> trả ngay lập tức nên không ai thấy vấn đề.
          </p>
        </>
      ),
      code: cli('KEYS session:*'),
      log: [log.net('cleanup → KEYS session:*'), log.warn(`redis: main thread bận ${sec(keysMs)} quét ${N} triệu key`)],
    },
    () => {
      s.cl[2].sub = 'job dọn dẹp';
      Q(['x0', 'KEYS session:*', 'dns'], ['x1', 'GET views:post:7', 'app'], ['x2', 'HGETALL cart:7', 'net'], ['x3', 'INCR views:post:7', 'app']);
      s.act = [0, 1, 2];
      C(2, 'KEYS session:*', '… đang chạy', 'danger');
      C(0, 'GET views:post:7', '(chờ…)', 'muted');
      C(1, 'HGETALL cart:7', '(chờ…)', 'muted');
      s.run = `KEYS session:*: duyệt ${N}.000.000 key`;
      s.runTone = 'danger';
      s.keys = [
        { k: 'session:*', type: 'string', ttl: '30 phút', hl: true },
        { k: 'views:post:*', type: 'string', ttl: '∞' },
        { k: 'cart:*', type: 'hash', ttl: '30 ngày' },
        { k: 'seen:post:*', type: 'set', ttl: '∞' },
      ];
      focus('(toàn bộ keyspace)', `${N} triệu key`, { t: 'none', lines: [`KEYS duyệt cả ${N} triệu key,`, 'không dừng giữa chừng được,', `rồi trả ~${nf(matched / 1e6)} triệu tên key một lần.`] }, `main thread bận ~${sec(keysMs)}`, 'danger');
      s.tl = { kind: 'block', ms: keysMs, label: `KEYS session:* · ~${sec(keysMs)}`, sub: 'một lệnh O(N) chặn tất cả', tone: 'danger' };
      s.p99 = { text: `p99 ${sec(keysMs)}`, tone: 'danger' };
    },
  );

  r.step(
    {
      title: keysMs > 1000 ? 'Mọi client chờ quá timeout: lỗi hàng loạt' : `Mọi client chờ thêm ${sec(keysMs)}`,
      note: (
        <>
          <p>
            Lúc cao điểm có ~{nf(rate)} lệnh/giây đổ vào. Trong {sec(keysMs)} bị chặn, <b>~{nf(waiting)} lệnh</b> dồn lại trong buffer của các kết
            nối.{' '}
            {keysMs > 1000 ? (
              <>
                App đặt timeout lệnh Redis 1 giây, nên ~{nf(timeouts)} lệnh chờ quá 1 giây bị huỷ phía client: request web trả 500, worker báo lỗi,
                code retry bắn thêm lệnh vào đúng lúc Redis vừa thoát ra.
              </>
            ) : (
              <>
                Chưa lệnh nào vượt timeout 1 giây của app, nhưng mọi request đều chậm thêm {sec(keysMs)}: p99 nhảy từ 0,3 ms lên {sec(keysMs)}. Tăng
                số key lên 10–20 triệu để thấy timeout.
              </>
            )}
          </p>
          <p>
            <code>KEYS</code> sinh ra để gõ tay khi debug trên máy dev. Nhiều đội đổi tên hoặc tắt hẳn nó trên production (
            <code>rename-command KEYS ""</code>, hoặc ACL <code>-@dangerous</code>). <code>SLOWLOG GET</code> sẽ cho thấy thủ phạm.
          </p>
        </>
      ),
      code: cli('KEYS session:*'),
      log:
        keysMs > 1000
          ? [log.warn(`${nf(waiting)} lệnh dồn hàng`), log.warn(`~${nf(timeouts)} lệnh: redis: i/o timeout (1s)`)]
          : [log.warn(`${nf(waiting)} lệnh dồn hàng`), log.app(`p99 Redis: 0,3 ms → ${sec(keysMs)}`)],
    },
    () => {
      const tOut = keysMs > 1000;
      C(0, 'GET views:post:7', tOut ? '✗ i/o timeout (1 s)' : `→ "44" sau ${sec(keysMs)}`, tOut ? 'danger' : 'muted');
      C(1, 'HGETALL cart:7', tOut ? '✗ i/o timeout (1 s)' : `→ trả sau ${sec(keysMs)}`, tOut ? 'danger' : 'muted');
      C(2, 'KEYS session:*', `→ ${nf(matched / 1e6)} triệu tên key`, 'danger');
      Q(['x1', 'GET views:post:7', 'app'], ['x2', 'HGETALL cart:7', 'net'], ['x3', 'INCR views:post:7', 'app'], ['x4', `+${nf(waiting)} lệnh`, 'danger']);
      s.run = `KEYS vừa xong sau ${sec(keysMs)}`;
      focus(
        '(hàng đợi lệnh)',
        `${nf(waiting)} lệnh`,
        {
          t: 'none',
          lines: [`Đổ vào: ~${nf(rate)} lệnh/giây`, `Bị chặn: ${sec(keysMs)} → ~${nf(waiting)} lệnh chờ`, tOut ? `Quá timeout 1 s: ~${nf(timeouts)} lệnh lỗi` : 'Chưa quá timeout 1 s, nhưng rất chậm'],
        },
        tOut ? 'request web lỗi 500 hàng loạt' : 'mọi request chậm thêm cùng một lúc',
        'danger',
      );
      s.tl.label = `KEYS session:* · ~${sec(keysMs)} · ${nf(waiting)} lệnh chờ`;
    },
  );

  r.step(
    {
      title: 'SCAN: chia thành nhiều lượt nhỏ, lệnh khác chen vào giữa',
      note: (
        <>
          <p>
            <code>SCAN 0 MATCH session:* COUNT 1000</code> chỉ duyệt khoảng 1.000 vị trí trong bảng băm rồi trả về một <b>cursor</b>; lượt sau gọi
            tiếp với cursor đó, tới khi cursor về <code>"0"</code>. {N} triệu key cần ~{nf(scanCalls)} lượt, mỗi lượt chỉ chiếm main thread cỡ 0,1–0,2
            ms, nên GET/INCR của người dùng chen vào giữa các lượt. p99 gần như không đổi.
          </p>
          <p>
            Tổng việc không ít đi, chỉ được <b>chia nhỏ</b>. Đổi lại: một key có thể được trả về <b>hai lần</b>, key thêm vào giữa chừng có thể bị
            bỏ sót, và <code>MATCH</code> lọc sau khi duyệt nên một lượt có thể trả 0 key mà cursor chưa về 0. Code phải chịu được những điều đó.
            Kiểu tương tự cho từng key lớn: <code>HSCAN</code>, <code>SSCAN</code>, <code>ZSCAN</code>.
          </p>
        </>
      ),
      code: 'redis:@scan,@unlink',
      log: [log.net('cleanup → SCAN 0 MATCH session:* COUNT 1000 → cursor 917504'), log.ok(`~${nf(scanCalls)} lượt, mỗi lượt ~0,15 ms, p99 vẫn ~1 ms`)],
    },
    () => {
      Q(['y1', 'SCAN 917504 MATCH …', 'dns'], ['y2', 'GET views:post:7', 'app'], ['y3', 'SCAN 3342336 MATCH …', 'dns'], ['y4', 'HGETALL cart:7', 'net']);
      C(2, 'SCAN 0 MATCH session:* COUNT 1000', '→ cursor 917504 + ~400 key', 'dns');
      C(0, 'GET views:post:7', '→ "44" (0,3 ms)', 'ok');
      C(1, 'HGETALL cart:7', '→ ao 2 · giay 1 (0,3 ms)', 'ok');
      s.run = 'SCAN lượt nhỏ ↔ lệnh người dùng xen kẽ';
      s.runTone = 'ok';
      focus(
        '(toàn bộ keyspace)',
        `${N} triệu key`,
        { t: 'none', lines: [`~${nf(scanCalls)} lượt SCAN × ~1.000 key`, 'mỗi lượt ~0,15 ms main thread', 'giữa các lượt: lệnh của người dùng chạy'] },
        'chậm hơn cho job dọn dẹp, êm cho người dùng',
        'ok',
      );
      s.tl = { kind: 'scan', ms: 0.15, label: `${nf(scanCalls)} lượt SCAN xen kẽ lệnh khác`, sub: 'chia nhỏ việc lớn: p99 ~1 ms', tone: 'kernel' };
      s.p99 = { text: 'p99 1 ms', tone: 'ok' };
    },
  );

  /* ---------- 9. Big key ---------- */
  r.step(
    {
      title: 'Big key: một set 2 triệu phần tử',
      note: (
        <>
          <p>
            Bài viết số 99 lên xu hướng: <code>seen:post:viral</code> giờ có <b>2 triệu</b> phần tử, <code>MEMORY USAGE</code> báo ~130 MB cho{' '}
            <b>một key</b>. Mọi lệnh O(N) trên nó đều chặn server: <code>SMEMBERS</code> phải dựng câu trả lời ~30 MB; <code>DEL</code> phải giải
            phóng 2 triệu vùng nhớ nhỏ, cỡ <b>{sec(delMs)}</b> main thread.
          </p>
          <p>
            Big key còn gây hại ở chỗ khác: chuyển slot trong Redis Cluster chậm, replica đồng bộ lâu, một node trong cluster nặng hơn hẳn các node
            còn lại. Ngưỡng hay dùng để cảnh báo: string trên 1 MB, hoặc collection trên vài chục nghìn phần tử.
          </p>
        </>
      ),
      code: cli('MEMORY USAGE', 'DEL seen:post:viral'),
      log: [log.net('cleanup → DEL seen:post:viral'), log.warn(`redis: DEL mất ~${sec(delMs)} (2.000.000 phần tử)`)],
    },
    () => {
      Q(['b1', 'DEL seen:post:viral', 'dns'], ['b2', 'GET views:post:7', 'app'], ['b3', 'INCR views:post:7', 'net']);
      C(2, 'DEL seen:post:viral', `… giải phóng ~${sec(delMs)}`, 'danger');
      C(0, 'GET views:post:7', '(chờ…)', 'muted');
      C(1, 'INCR views:post:7', '(chờ…)', 'muted');
      s.run = 'DEL: free() 2.000.000 phần tử trên main thread';
      s.runTone = 'danger';
      s.keys = [
        { k: 'seen:post:viral', type: 'set', ttl: '~130 MB', hl: true, bad: true },
        { k: 'seen:post:7', type: 'set', ttl: '2 phần tử' },
        { k: 'lb:week', type: 'zset', ttl: '100.000' },
        { k: 'cart:7', type: 'hash', ttl: '2 field' },
      ];
      focus('seen:post:viral', 'set · big key', { t: 'big', n: '2.000.000 phần tử', mem: '~130 MB trong một key' }, `DEL chặn main thread ~${sec(delMs)}`, 'danger');
      s.tl = { kind: 'block', ms: delMs, label: `DEL seen:post:viral · ~${sec(delMs)}`, sub: 'giải phóng bộ nhớ cũng là việc O(N)', tone: 'danger' };
      s.p99 = { text: `p99 ${sec(delMs)}`, tone: 'danger' };
    },
  );

  r.step(
    {
      title: 'UNLINK: gỡ key ngay, giải phóng ở thread nền',
      note: (
        <>
          <p>
            <code>UNLINK seen:post:viral</code> chỉ gỡ key khỏi keyspace (O(1), từ lúc đó không ai đọc được nó nữa), còn việc giải phóng 2 triệu
            phần tử được giao cho một <b>thread nền</b> (lazyfree). Main thread trả lời trong vài micro giây. Có thể bật{' '}
            <code>lazyfree-lazy-user-del yes</code> để <code>DEL</code> tự hành xử như <code>UNLINK</code>.
          </p>
          <p>
            Tốt hơn nữa là đừng để big key xuất hiện: tìm bằng <code>redis-cli --bigkeys</code> / <code>--memkeys</code>; chia nhỏ theo bucket (
            <code>seen:post:99:0</code> … <code>:15</code>); đặt TTL; hoặc đổi sang HyperLogLog khi chỉ cần đếm.
          </p>
        </>
      ),
      code: cli('UNLINK seen:post:viral'),
      log: [log.ok('cleanup → UNLINK seen:post:viral → (integer) 1 (~5 µs)'), log.os(`lazyfree thread: giải phóng 2.000.000 phần tử (~${sec(delMs)}, nền)`)],
    },
    () => {
      Q(['b4', 'UNLINK seen:post:viral', 'dns'], ['b2', 'GET views:post:7', 'app'], ['b3', 'INCR views:post:7', 'net']);
      C(2, 'UNLINK seen:post:viral', '→ (integer) 1 · ~5 µs', 'ok');
      C(0, 'GET views:post:7', '→ "44" (0,3 ms)', 'ok');
      C(1, 'INCR views:post:7', '→ (integer) 45', 'ok');
      s.run = 'UNLINK: gỡ khỏi keyspace, đẩy việc free() ra thread nền';
      s.runTone = 'ok';
      s.keys[0] = { k: 'seen:post:viral', type: '(đã gỡ)', ttl: 'free ở nền', hl: true };
      focus('seen:post:viral', 'set · đã gỡ', { t: 'big', n: 'đang giải phóng ở thread nền', mem: 'main thread đã rảnh tay' }, 'người dùng không thấy gì', 'ok');
      s.tl = { kind: 'unlink', ms: delMs, label: 'main: UNLINK ~5 µs · nền: free() ~0,8 s', sub: 'việc nặng chuyển sang thread nền', tone: 'ok' };
      s.p99 = { text: 'p99 0,4 ms', tone: 'ok' };
    },
  );

  /* ---------- 10. Persistence ---------- */
  const restart: Record<Persist, { lines: string[]; cap: string; tone: Tone; c0: [string, Tone]; c1: [string, Tone]; c2: [string, Tone]; disk: [string, string] }> = {
    off: {
      lines: ['10:02 Redis bị OOM kill, systemd chạy lại', 'persistence tắt → khởi động với 0 key', 'lượt xem, giỏ hàng, job, bảng xếp hạng: mất'],
      cap: 'mọi thứ chỉ nằm trong RAM đã mất',
      tone: 'danger',
      c0: ['→ (nil): lượt xem về 0', 'danger'],
      c1: ['→ (empty array): giỏ trống', 'danger'],
      c2: ['(chờ mãi: job:2 đã mất)', 'danger'],
      disk: ['Không có file nào để nạp lại', 'Khởi động xong sau ~0 s, nhưng trống'],
    },
    rdb: {
      lines: ['10:02 Redis bị OOM kill, systemd chạy lại', 'nạp dump.rdb chụp lúc 09:59:00', 'mọi thay đổi trong 3 phút cuối: mất'],
      cap: 'quay về 3 phút trước: job đã gửi chạy lại',
      tone: 'danger',
      c0: ['→ "39" (số của 09:59)', 'danger'],
      c1: ['→ ao 1 (mất đôi giày)', 'danger'],
      c2: ['→ job đã gửi hiện lại', 'danger'],
      disk: ['Nạp lại dump.rdb (09:59:00)', 'Mất 3 phút ghi cuối cùng'],
    },
    aof: {
      lines: ['10:02 Redis bị OOM kill, systemd chạy lại', 'phát lại file AOF (RDB preamble + lệnh mới)', 'mất tối đa ~1 giây ghi cuối'],
      cap: 'gần như nguyên vẹn, đổi lại tốn ghi đĩa',
      tone: 'ok',
      c0: ['→ "45": còn nguyên', 'ok'],
      c1: ['→ ao 2 · giay 1: còn nguyên', 'ok'],
      c2: ['→ "job:2": tiếp tục đúng chỗ', 'ok'],
      disk: ['Phát lại appendonly.aof', 'Mất ≤ ~1 s (fsync mỗi giây)'],
    },
  };
  const rs = restart[persist];
  r.step(
    {
      title: 'Redis khởi động lại: dữ liệu còn không?',
      note: (
        <>
          <p>
            10:02 máy chủ Redis hết RAM, tiến trình bị OOM killer giết và systemd chạy lại. Redis là kho dữ liệu <b>trong bộ nhớ</b>: thứ gì còn
            sau restart phụ thuộc hoàn toàn vào cấu hình persistence (đang chọn: <b>{persist === 'off' ? 'tắt' : persist === 'rdb' ? 'RDB' : 'AOF'}</b>
            ).
          </p>
          <p>
            {persist === 'off' && (
              <>
                Không có file nào trên đĩa: Redis lên lại với <b>0 key</b>. Với cache thì chấp nhận được (app tự nạp lại từ database). Nhưng ở bài
                này ta đã cất giỏ hàng, hàng đợi email, bảng xếp hạng vào Redis: tất cả biến mất, không có bản nào khác.
              </>
            )}
            {persist === 'rdb' && (
              <>
                RDB là <b>ảnh chụp định kỳ</b>: Redis <code>fork()</code> một tiến trình con ghi cả RAM ra <code>dump.rdb</code>. Ảnh cuối chụp lúc
                09:59:00, nên mọi thay đổi trong 3 phút cuối mất. Tệ hơn mất: các job worker đã lấy ra và gửi sau 09:59 nay xuất hiện lại
                trong hàng đợi: worker gửi lại, khách nhận email lần hai.
              </>
            )}
            {persist === 'aof' && (
              <>
                AOF ghi <b>nối từng lệnh ghi</b> vào file, <code>fsync</code> mỗi giây. Restart thì phát lại file: chỉ mất tối đa khoảng 1 giây
                cuối (trường hợp xấu ~2 s). Đổi lại: ghi đĩa liên tục, file phải được rewrite định kỳ, và khởi động lâu hơn khi dữ liệu lớn.
              </>
            )}
          </p>
        </>
      ),
      code: cli('CONFIG GET save', 'CONFIG GET appendonly'),
      log: [log.warn('kernel: Out of memory: Killed process (redis-server)'), persist === 'aof' ? log.ok('redis: DB loaded from append only file') : persist === 'rdb' ? log.warn('redis: DB loaded from disk (dump.rdb 09:59:00)') : log.warn('redis: không có RDB/AOF, khởi động với 0 key')],
    },
    () => {
      s.cl[2].sub = 'worker gửi email';
      Q(['r1', 'GET views:post:7', 'app'], ['r2', 'HGETALL cart:7', 'net'], ['r3', 'BLMOVE queue:email …', 'dns']);
      C(0, 'GET views:post:7', ...rs.c0);
      C(1, 'HGETALL cart:7', ...rs.c1);
      C(2, 'BLMOVE queue:email …', ...rs.c2);
      s.run = persist === 'off' ? 'khởi động với 0 key' : persist === 'rdb' ? 'nạp dump.rdb (09:59:00)' : 'phát lại appendonly.aof';
      s.runTone = rs.tone;
      if (persist === 'off') {
        s.keys = [];
        s.keysEmpty = '(Redis trống: 0 key)';
      } else {
        s.keys = [
          { k: 'views:post:7', type: 'string', ttl: persist === 'rdb' ? '39 (cũ)' : '45', bad: persist === 'rdb' },
          { k: 'cart:7', type: 'hash', ttl: persist === 'rdb' ? 'thiếu giay' : 'đủ', bad: persist === 'rdb' },
          { k: 'queue:email', type: 'list', ttl: persist === 'rdb' ? 'job cũ sống lại' : 'job:2', bad: persist === 'rdb' },
          { k: 'lb:week', type: 'zset', ttl: persist === 'rdb' ? 'điểm 09:59' : 'đủ', bad: persist === 'rdb' },
        ];
      }
      focus('(sau restart)', persist === 'off' ? 'persistence tắt' : persist.toUpperCase(), { t: 'none', lines: rs.lines }, rs.cap, rs.tone);
      s.tl = { kind: 'idle', ms: 0, label: 'đang nạp dữ liệu: client nhận lỗi LOADING', sub: 'restart', tone: 'muted' };
      s.disk = { ...DISK[persist], line1: rs.disk[0], line2: rs.disk[1], tone: rs.tone === 'ok' ? 'ok' : 'danger', hl: true };
      s.p99 = { text: persist === 'aof' ? 'mất ≤ 1 s dữ liệu' : persist === 'rdb' ? 'mất 3 phút dữ liệu' : 'mất toàn bộ dữ liệu', tone: rs.tone };
    },
  );

  r.step(
    {
      title: 'Chọn persistence theo mức mất dữ liệu chấp nhận được',
      note: (
        <>
          <p>
            Hỏi ngược lại từ dữ liệu: <b>mất thì sao?</b> Cache thuần (nạp lại được từ database) thì tắt persistence cũng được, khởi động nhanh nhất.
            Bộ đếm lượt xem, giỏ hàng: dùng RDB + AOF <code>everysec</code> (cấu hình hay dùng nhất), mất tối đa ~1 giây. Hàng đợi việc quan trọng, tiền,
            đơn hàng: đừng để Redis là nơi duy nhất giữ chúng; nguồn sự thật nên là PostgreSQL (<code>fsync</code> mỗi lần commit), Redis chỉ là bản
            tăng tốc.
          </p>
          <p>
            <code>appendfsync always</code> fsync mỗi lệnh ghi thì gần như không mất gì nhưng chậm đi nhiều lần. Có replica cũng không thay được
            persistence: replica nhận lệnh <b>bất đồng bộ</b>, và master restart với dữ liệu rỗng có thể đồng bộ luôn cái rỗng đó sang replica.
          </p>
        </>
      ),
      code: cli('CONFIG SET appendonly yes'),
      log: log.app('redis.conf: appendonly yes · appendfsync everysec · save 3600 1 300 100 60 10000'),
    },
    () => {
      s.act = [];
      C(0, '', '');
      C(1, '', '');
      C(2, '', '');
      s.queue = [];
      s.run = '(rảnh)';
      s.runTone = 'muted';
      s.keysEmpty = '(chưa có key)';
      s.keys = [
        { k: 'cache (feed, profile)', type: 'tắt', ttl: 'nạp lại từ DB' },
        { k: 'views, cart, lb', type: 'RDB+AOF', ttl: 'mất ≤ 1 s' },
        { k: 'job quan trọng', type: 'Postgres', ttl: 'mất 0' },
      ];
      focus(
        'Mất dữ liệu thì sao?',
        '',
        { t: 'none', lines: ['tắt: restart = trống (chỉ hợp với cache)', 'RDB: mất từ ảnh chụp cuối (phút)', 'AOF everysec: mất ≤ ~1 s', 'always: ~0, nhưng ghi chậm hẳn'] },
        'Redis là bản tăng tốc, không phải sổ cái',
        'kernel',
      );
      s.tl = { kind: 'ops', ms: 1, label: 'fsync AOF chạy ở thread nền mỗi giây', sub: 'chạy lại bình thường', tone: 'kernel' };
      s.disk = { ...DISK.aof, line1: 'RDB + AOF everysec', line2: 'cấu hình hay dùng cho dữ liệu cần giữ', tone: 'ok', hl: true };
      s.p99 = { text: 'p99 0,3 ms', tone: 'ok' };
    },
  );

  /* ---------- 11. Tổng kết ---------- */
  r.step(
    {
      title: 'Tổng kết: chọn kiểu dữ liệu theo câu hỏi cần trả lời',
      note: (
        <>
          <p>
            Đếm → <b>string + INCR</b>. Object nhiều field sửa lẻ → <b>hash + HINCRBY/HSET</b>. Hàng đợi đơn giản → <b>list + LPUSH/BRPOP</b> (cần
            an toàn thì BLMOVE hoặc Streams). Có/không, không trùng → <b>set + SADD/SISMEMBER</b>. Xếp hạng → <b>sorted set + ZINCRBY/ZREVRANGE</b>.
            Có hạn → <b>SET … EX</b> ngay khi tạo.
          </p>
          <p>
            Ba bẫy vận hành đều đến từ "một main thread": lệnh O(N) trên nhiều dữ liệu (<code>KEYS</code>, <code>HGETALL</code> lớn,{' '}
            <code>DEL</code> big key) chặn mọi người; và RAM mất khi restart nếu không bật persistence.
          </p>
          <p>
            Thử đổi Inputs: <b>Số key</b> 1 triệu (chỉ chậm) và 20 triệu (timeout hàng loạt); <b>Persistence</b> tắt / RDB / AOF để xem cùng một sự
            cố cho ra ba kết cục khác nhau.
          </p>
        </>
      ),
      code: cli('TYPE cart:7'),
      log: log.ok('đúng kiểu dữ liệu = đúng lệnh nguyên tử = không race, không chặn'),
    },
    () => {
      s.keys = [
        { k: 'views:post:7', type: 'string', ttl: 'INCR' },
        { k: 'cart:7', type: 'hash', ttl: 'HINCRBY' },
        { k: 'queue:email', type: 'list', ttl: 'LPUSH/BLMOVE' },
        { k: 'seen:post:7', type: 'set', ttl: 'SADD' },
        { k: 'lb:week', type: 'zset', ttl: 'ZINCRBY' },
        { k: 'otp:7', type: 'string', ttl: 'SET EX NX' },
      ];
      focus(
        'Chọn kiểu theo câu hỏi',
        '',
        { t: 'none', lines: ['đếm → INCR · object → hash', 'hàng đợi → list (BLMOVE) / stream', 'không trùng → set · xếp hạng → zset', 'có hạn → SET … EX ngay khi tạo', 'tránh: KEYS, O(N) trên key lớn, DEL big key'] },
        '',
        'muted',
      );
      s.tl = { kind: 'ops', ms: 1, label: 'lệnh ngắn nối nhau, không ai phải chờ lâu', sub: 'mỗi lệnh ~1 µs · ~100.000 lệnh/s', tone: 'kernel' };
      s.disk = { ...DISK[persist], tone: 'hw', hl: false };
    },
  );

  return r.frames;
}

/* ---------------- Hình ---------------- */

const CLIENTS: { title: string; tone: Tone; y: number }[] = [
  { title: 'API-1', tone: 'app', y: 44 },
  { title: 'API-2', tone: 'net', y: 150 },
  { title: 'Worker', tone: 'dns', y: 256 },
];
const X0 = 266;
const Y0 = 162;

function FocusView({ f }: { f: S['focus'] }) {
  const ds = f.ds;
  return (
    <g>
      {f.key && (
        <Label x={X0} y={Y0 + 14} size={13} mono weight={700}>
          {f.key}
        </Label>
      )}
      {f.type && (
        <Label x={X0 + 340} y={Y0 + 14} size={13} anchor="end" tone="kernel">
          {f.type}
        </Label>
      )}
      {ds.t === 'none' &&
        ds.lines.map((l, i) => (
          <Label key={i} x={X0} y={Y0 + 46 + i * 24} size={14}>
            {l}
          </Label>
        ))}
      {ds.t === 'string' && (
        <>
          <g className={`tone-${ds.tone}`}>
            <rect x={X0} y={Y0 + 32} width={330} height={42} rx={8} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.6 }} />
          </g>
          <Label x={X0 + 165} y={Y0 + 58} size={15} mono anchor="middle" weight={700}>
            {ds.v}
          </Label>
          {ds.ghost && (
            <>
              <rect x={X0} y={Y0 + 86} width={330} height={30} rx={8} style={{ fill: 'none', stroke: 'var(--c-danger)', strokeDasharray: '5 4' }} />
              <text x={X0 + 165} y={Y0 + 106} textAnchor="middle" className="label mono tone-danger tone-text" fontSize={12} style={{ textDecoration: ds.strike ? 'line-through' : undefined }}>
                {ds.ghost}
              </text>
            </>
          )}
        </>
      )}
      {ds.t === 'hash' && (
        <>
          <Label x={X0} y={Y0 + 40} size={12} tone="muted">
            field
          </Label>
          <Label x={X0 + 156} y={Y0 + 40} size={12} tone="muted">
            value
          </Label>
          {ds.rows.map((row, i) => {
            const y = Y0 + 48 + i * 30;
            const t: Tone = row.hl ? 'ok' : 'kernel';
            return (
              <g key={row.f} className={`tone-${t}`}>
                <rect x={X0} y={y} width={150} height={25} rx={5} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.3 }} />
                <rect x={X0 + 156} y={y} width={70} height={25} rx={5} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.3 }} />
                <text x={X0 + 10} y={y + 17} className="label mono" fontSize={12}>
                  {row.f}
                </text>
                <text x={X0 + 191} y={y + 17} className="label mono" fontSize={12} textAnchor="middle">
                  {row.v}
                </text>
                {row.note && (
                  <text x={X0 + 236} y={y + 17} className="label tone-ok tone-text" fontSize={12}>
                    {row.note}
                  </text>
                )}
              </g>
            );
          })}
        </>
      )}
      {ds.t === 'list' && (
        <>
          <Label x={X0} y={Y0 + 72} size={13} tone="muted">
            LPUSH →
          </Label>
          <Slots x={X0 + 62} y={Y0 + 52} items={ds.items} capacity={4} slotW={52} slotH={30} tone="kernel" />
          <Label x={X0 + 296} y={Y0 + 72} size={13} tone="muted">
            → pop
          </Label>
          {ds.lost && (
            <Label x={X0} y={Y0 + 120} size={13} tone="danger">
              {ds.lost}
            </Label>
          )}
        </>
      )}
      {ds.t === 'set' && (
        <>
          <ellipse cx={X0 + 150} cy={Y0 + 80} rx={140} ry={42} style={{ fill: 'var(--panel-2)', stroke: 'var(--c-kernel)', strokeDasharray: '6 4', strokeWidth: 1.4 }} />
          {ds.members.map((m, i) => (
            <Pill key={m} x={X0 + 150 + (i - (ds.members.length - 1) / 2) * 70} y={Y0 + 70} text={m} tone="ok" anchor="middle" />
          ))}
          {ds.reject && (
            <Label x={X0 + 150} y={Y0 + 142} size={13} anchor="middle" tone="danger">
              {ds.reject}
            </Label>
          )}
        </>
      )}
      {ds.t === 'zset' && (
        <>
          {(() => {
            const max = Math.max(...ds.rows.map((x) => x.s), 1);
            return ds.rows.map((row, i) => {
              const y = Y0 + 32 + i * 30;
              const w = (180 * row.s) / max;
              const t: Tone = row.hl ? 'ok' : 'kernel';
              return (
                <g key={row.m}>
                  <text x={X0} y={y + 17} className="label" fontSize={13}>
                    #{i + 1}
                  </text>
                  <text x={X0 + 30} y={y + 17} className="label mono" fontSize={12}>
                    {row.m}
                  </text>
                  <g className={`tone-${t}`}>
                    <rect x={X0 + 80} y={y + 3} width={w} height={20} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.3, transition: 'width .4s' }} />
                  </g>
                  <text x={X0 + 86 + w} y={y + 17} className="label mono" fontSize={12}>
                    {row.s}
                  </text>
                </g>
              );
            });
          })()}
        </>
      )}
      {ds.t === 'big' && (
        <>
          {Array.from({ length: 150 }).map((_, i) => (
            <circle
              key={i}
              cx={X0 + 8 + (i % 30) * 11}
              cy={Y0 + 36 + Math.floor(i / 30) * 11}
              r={3.4}
              className={f.capTone === 'ok' ? 'tone-muted' : 'tone-danger'}
              style={{ fill: 'var(--tone)', opacity: f.capTone === 'ok' ? 0.35 : 0.8, transition: 'opacity .4s' }}
            />
          ))}
          <Label x={X0} y={Y0 + 112} size={14} weight={700}>
            {ds.n}
          </Label>
          <Label x={X0} y={Y0 + 134} size={13} tone="muted">
            {ds.mem}
          </Label>
        </>
      )}
      {f.cap && (
        <Label x={X0} y={Y0 + 172} size={13} tone={f.capTone}>
          {f.cap}
        </Label>
      )}
    </g>
  );
}

function Timeline({ tl }: { tl: S['tl'] }) {
  const L = 62; // mép trái của lane
  const W = 520; // bề rộng lane
  const lane = (y: number, h: number) => <rect x={L} y={y} width={W} height={h} rx={4} style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '4 4' }} />;
  const tick = (x: number, i: number, tone: Tone = 'kernel', y = 58, h = 26, w = 3) => (
    <rect key={`t${i}`} x={x} y={y} width={w} height={h} rx={1} className={`tone-${tone}`} style={{ fill: 'var(--tone)', opacity: 0.75 }} />
  );
  let body: ReactNode = null;
  let axis = '';
  if (tl.kind === 'ops') {
    body = Array.from({ length: 52 }).map((_, i) => tick(L + 4 + i * 10, i));
    axis = '≈ 1 ms';
  } else if (tl.kind === 'block') {
    const win = tl.ms * 1.25;
    const bw = (W * tl.ms) / win;
    const pre = Array.from({ length: 3 }).map((_, i) => tick(L + 4 + i * 6, i));
    body = (
      <>
        {pre}
        <g className="tone-danger">
          <rect x={L + 22} y={58} width={bw} height={26} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.6, transition: 'width .4s' }} />
        </g>
        {Array.from({ length: 6 }).map((_, i) => tick(L + 26 + bw + i * 5, 10 + i, 'kernel'))}
      </>
    );
    axis = sec(win);
  } else if (tl.kind === 'scan') {
    body = Array.from({ length: 26 }).map((_, i) => (
      <g key={i}>
        {tick(L + 4 + i * 20, i, 'dns', 58, 26, 7)}
        {tick(L + 14 + i * 20, 100 + i, 'kernel')}
      </g>
    ));
    axis = '≈ 10 ms';
  } else if (tl.kind === 'unlink') {
    body = (
      <>
        {tick(L + 4, 0, 'ok', 58, 26, 3)}
        {Array.from({ length: 50 }).map((_, i) => tick(L + 14 + i * 10, i + 1))}
        <g className="tone-ok">
          <rect x={L + 6} y={94} width={W * 0.8} height={16} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.3 }} />
        </g>
      </>
    );
    axis = sec(tl.ms * 1.25);
  }
  return (
    <Box x={20} y={366} w={600} h={162} title="Main thread của Redis" sub={tl.sub} tone={tl.tone === 'danger' ? 'danger' : 'kernel'}>
      <text x={12} y={76} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
        main
      </text>
      {lane(58, 26)}
      {tl.kind === 'unlink' && (
        <>
          <text x={12} y={107} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
            nền
          </text>
          {lane(94, 16)}
        </>
      )}
      {body}
      <line x1={L} y1={124} x2={L + W} y2={124} style={{ stroke: 'var(--line-2)' }} />
      <text x={L} y={144} className="label mono" fontSize={11} style={{ fill: 'var(--muted)' }}>
        0
      </text>
      {axis && (
        <text x={L + W} y={144} className="label mono" fontSize={11} textAnchor="end" style={{ fill: 'var(--muted)' }}>
          {axis}
        </text>
      )}
      <text x={L + W / 2} y={144} className="label" fontSize={13} textAnchor="middle">
        {tl.label}
      </text>
    </Box>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const rows = s.keys.map((k) => {
    const st = { color: k.bad ? 'var(--c-danger)' : undefined, fontWeight: k.hl ? 700 : undefined };
    return [<span style={st}>{k.k}</span>, <span>{k.type}</span>, <span style={{ color: k.bad ? 'var(--c-danger)' : undefined }}>{k.ttl}</span>];
  });
  const hl = s.keys.map((k, i) => (k.hl ? i : -1)).filter((i) => i >= 0);
  return (
    <Stage label="Redis: các kiểu dữ liệu và lệnh nguyên tử">
      <Label x={20} y={30} size={16} weight={700}>
        Redis · 1 main thread · mỗi key một kiểu dữ liệu
      </Label>
      <Label x={940} y={30} size={12} mono anchor="end" tone={s.p99.tone}>
        {s.p99.text}
      </Label>

      {CLIENTS.map((c, i) => {
        const cl = s.cl[i];
        const on = s.act.includes(i);
        return (
          <g key={c.title}>
            <Wire from={[220, c.y + 48]} to={[250, c.y + 48]} tone={c.tone} arrow="end" active={on} dashed={!on} />
            <Box x={20} y={c.y} w={200} h={96} title={c.title} sub={cl.sub} tone={c.tone} active={on} dashed={cl.dead}>
              {cl.dead && <Pill x={112} y={6} text="✗ chết" tone="danger" solid />}
              <text x={12} y={62} className="label mono" fontSize={11}>
                {cl.cmd}
              </text>
              <text x={12} y={82} className={`label mono tone-${cl.tone} tone-text`} fontSize={11}>
                {cl.reply}
              </text>
            </Box>
          </g>
        );
      })}

      <Box x={250} y={44} w={690} h={310} title="Redis" sub="1 main thread · chạy xong lệnh này mới tới lệnh sau" tone="kernel" />
      <Slots x={258} y={110} items={s.queue} capacity={4} slotW={164} slotH={26} tone="kernel" label="hàng đợi lệnh (trái → phải)" />
      <Label x={266} y={154} size={12} mono tone={s.runTone}>
        ▶ {s.run}
      </Label>
      <FocusView f={s.focus} />
      <Html x={620} y={160} w={308} h={186}>
        <MiniTable tone="kernel" head={['key', 'kiểu', 'TTL / ghi chú']} rows={rows} highlight={hl} empty={s.keysEmpty} />
      </Html>

      <Timeline tl={s.tl} />

      <Box x={640} y={366} w={300} h={162} title="Đĩa · persistence" sub={s.disk.sub} tone={s.disk.tone} active={s.disk.hl}>
        <text x={12} y={74} className="label" fontSize={14}>
          {s.disk.line1}
        </text>
        <text x={12} y={98} className="label" fontSize={14} style={{ fill: 'var(--muted)' }}>
          {s.disk.line2}
        </text>
        <Pill x={12} y={118} text="dump.rdb" tone={s.disk.sub.startsWith('tắt') ? 'muted' : 'hw'} />
        <Pill x={100} y={118} text="appendonly.aof" tone={s.disk.sub.startsWith('AOF') ? 'hw' : 'muted'} />
      </Box>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần biết các kiểu dữ liệu của Redis</h2>
      <p>
        Dùng Redis như một <code>Map&lt;string, string&gt;</code> từ xa (GET/SET chuỗi JSON, mọi logic trong app) dẫn tới ba loại lỗi: <b>race</b>{' '}
        (hai server cùng đọc rồi cùng ghi, mất cập nhật), <b>lãng phí</b> (kéo cả object/cả danh sách về chỉ để sửa hay đọc một phần), và{' '}
        <b>chặn server</b> (một lệnh O(N) trên dữ liệu lớn). Mỗi kiểu dữ liệu của Redis có sẵn các lệnh chạy ngay trên server, mỗi lệnh nguyên tử
        vì Redis chạy lệnh trên một main thread. Chọn đúng kiểu là có luôn "khoá" miễn phí.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          Một tiến trình, dữ liệu trong RAM, <b>một main thread</b> lấy lệnh từ mọi kết nối và chạy lần lượt. Lệnh O(1) tốn cỡ micro giây; độ trễ
          bạn đo ở app (~0,2–0,5 ms) chủ yếu là đường mạng.
        </li>
        <li>
          Mỗi lệnh nguyên tử. Nhiều lệnh cần đi cùng nhau thì dùng <code>MULTI</code>/<code>EXEC</code> (chạy liền một mạch) hoặc script Lua.
          Pipeline chỉ gộp đường đi mạng, <b>không</b> nguyên tử.
        </li>
        <li>
          Lệnh chặn (<code>BRPOP</code>, <code>BLMOVE</code>, <code>XREAD BLOCK</code>) chỉ treo kết nối gọi nó, không treo server. Dùng kết nối
          riêng cho chúng.
        </li>
        <li>
          Redis tự chọn cách lưu gọn cho collection nhỏ (listpack, intset) và chuyển sang hash table / skip list khi lớn lên; xem bằng{' '}
          <code>OBJECT ENCODING key</code>.
        </li>
      </ul>

      <h2>Bảng chọn kiểu dữ liệu</h2>
      <table>
        <thead>
          <tr>
            <th>Việc cần làm</th>
            <th>Kiểu</th>
            <th>Lệnh chính</th>
            <th>Chi phí</th>
            <th>Lưu ý</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Đếm lượt xem, rate limit</td>
            <td>string</td>
            <td>INCR, INCRBY, EXPIRE</td>
            <td>O(1)</td>
            <td>Số nguyên 64-bit; key chưa có coi như 0</td>
          </tr>
          <tr>
            <td>Giỏ hàng, profile nhiều field</td>
            <td>hash</td>
            <td>HSET, HINCRBY, HGET, HDEL, HGETALL</td>
            <td>O(1) mỗi field</td>
            <td>TTL cho cả key (field TTL từ Redis 7.4); HGETALL là O(N)</td>
          </tr>
          <tr>
            <td>Hàng đợi đơn giản, timeline gần nhất</td>
            <td>list</td>
            <td>LPUSH, BRPOP, BLMOVE, LTRIM, LRANGE</td>
            <td>O(1) ở hai đầu</td>
            <td>BRPOP không có ack: worker chết là mất job</td>
          </tr>
          <tr>
            <td>Hàng đợi có ack, nhiều consumer</td>
            <td>stream</td>
            <td>XADD, XREADGROUP, XACK, XAUTOCLAIM</td>
            <td>O(1) ghi</td>
            <td>Có pending list để nhặt lại job treo</td>
          </tr>
          <tr>
            <td>Ai đã xem, tag, bạn chung</td>
            <td>set</td>
            <td>SADD, SISMEMBER, SCARD, SINTER</td>
            <td>O(1) thêm/kiểm tra</td>
            <td>Lớn nhanh: ~50–70 B/phần tử; chỉ cần đếm thì HyperLogLog</td>
          </tr>
          <tr>
            <td>Bảng xếp hạng, hàng đợi theo thời gian</td>
            <td>sorted set</td>
            <td>ZADD, ZINCRBY, ZREVRANGE, ZREVRANK, ZRANGEBYSCORE</td>
            <td>O(log N)</td>
            <td>Hạng đếm từ 0; bằng điểm xếp theo tên phần tử</td>
          </tr>
          <tr>
            <td>OTP, session, khoá ngắn hạn</td>
            <td>string + TTL</td>
            <td>SET … EX … NX, TTL, PERSIST</td>
            <td>O(1)</td>
            <td>SET lại không có EX sẽ xoá TTL (dùng KEEPTTL)</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp và hiểu nhầm</h2>
      <ul>
        <li>
          "Redis đơn luồng nên code của tôi an toàn": từng <b>lệnh</b> an toàn, còn chuỗi GET → tính trong app → SET thì không.
        </li>
        <li>
          Gọi <code>KEYS pattern</code> trong code production (thường để xoá cache theo prefix). Thay bằng <code>SCAN</code> + <code>UNLINK</code>,
          hoặc thiết kế key có version để không cần xoá hàng loạt.
        </li>
        <li>
          Big key: set/hash/zset hàng triệu phần tử, string vài chục MB. <code>DEL</code>, <code>HGETALL</code>, <code>SMEMBERS</code>,{' '}
          <code>LRANGE 0 -1</code> trên chúng chặn server. Chia nhỏ theo bucket, dùng <code>*SCAN</code>, xoá bằng <code>UNLINK</code>.
        </li>
        <li>
          Quên TTL (key sống mãi, RAM tăng tới khi đầy) hoặc đặt TTL bằng lệnh riêng sau khi SET. Xem thêm eviction ở{' '}
          <a href="#/lesson/redis-cache">Redis cache</a>.
        </li>
        <li>
          Dùng BRPOP làm hàng đợi cho việc quan trọng: worker chết sau khi pop là mất job, không ai biết. Dùng BLMOVE + processing list, Streams,
          hoặc <a href="#/lesson/job-queue-db">hàng đợi trong PostgreSQL</a>.
        </li>
        <li>
          Coi Redis là nơi lưu duy nhất cho dữ liệu không được mất mà không bật AOF. Mặc định chỉ có RDB định kỳ: crash là mất vài phút.
        </li>
        <li>
          <code>ZREVRANK</code> đếm từ 0, <code>LRANGE 0 -1</code> nghĩa là "tất cả", <code>BRPOP … 0</code> nghĩa là "chờ mãi": các con số đặc biệt
          rất dễ hiểu nhầm.
        </li>
      </ul>

      <h2>Persistence: RDB và AOF</h2>
      <table>
        <thead>
          <tr>
            <th>Cấu hình</th>
            <th>Cơ chế</th>
            <th>Crash thì mất</th>
            <th>Hợp với</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>save ""</code>, <code>appendonly no</code>
            </td>
            <td>Không ghi đĩa</td>
            <td>Tất cả</td>
            <td>Cache thuần, nạp lại được từ DB</td>
          </tr>
          <tr>
            <td>RDB (mặc định)</td>
            <td>fork() rồi chụp cả RAM ra dump.rdb theo ngưỡng thời gian/số lần ghi</td>
            <td>Từ ảnh chụp cuối (thường vài phút)</td>
            <td>Backup, khởi động nhanh</td>
          </tr>
          <tr>
            <td>AOF everysec</td>
            <td>Ghi nối từng lệnh ghi, fsync mỗi giây ở thread nền</td>
            <td>Thường khoảng 1 s; có thể nhiều hơn nếu fsync/đĩa bị trễ hoặc cấu hình thay đổi</td>
            <td>Bộ đếm, giỏ hàng, hàng đợi phụ</td>
          </tr>
          <tr>
            <td>AOF always</td>
            <td>fsync sau mỗi lệnh ghi</td>
            <td>Gần như 0</td>
            <td>Hiếm khi đáng: chậm đi nhiều lần</td>
          </tr>
        </tbody>
      </table>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`docker run -d --name r -p 6379:6379 redis:7
redis-cli TYPE cart:7 ; redis-cli OBJECT ENCODING cart:7
redis-cli --bigkeys               # tìm key lớn nhất theo từng kiểu (dùng SCAN, an toàn)
redis-cli --memkeys               # theo bộ nhớ
redis-cli MEMORY USAGE seen:post:viral
redis-cli SLOWLOG GET 10          # lệnh chạy lâu gần đây (KEYS, HGETALL lớn…)
redis-cli INFO commandstats       # lệnh nào được gọi nhiều, tốn bao nhiêu µs
redis-cli --latency               # đo độ trễ liên tục; chạy KEYS * ở cửa sổ khác để thấy nó vọt lên
redis-cli INFO persistence        # rdb_last_save_time, aof_enabled…
redis-cli MONITOR                 # xem mọi lệnh (chỉ dùng chốc lát: tốn CPU)`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/redis-cache">Redis cache, TTL &amp; eviction</a>, <a href="#/lesson/like-counter">Đếm lượt thích</a>,{' '}
        <a href="#/lesson/leaderboard">Bảng xếp hạng</a>, <a href="#/lesson/rate-limiting">Rate limiting</a>,{' '}
        <a href="#/lesson/skip-list">Skip list</a> (bên trong sorted set), <a href="#/lesson/bloom-hll">Bloom filter &amp; HyperLogLog</a>,{' '}
        <a href="#/lesson/job-queue-db">Hàng đợi việc bằng PostgreSQL</a>, <a href="#/lesson/event-loop">Event loop</a> (vì sao một thread phục vụ được
        nghìn kết nối).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'redis-data-structures',
  section: 'scale',
  order: 731,
  level: 'Junior',
  title: 'Redis cơ bản: string, hash, list, set & sorted set',
  short: 'Redis cơ bản',
  summary:
    'Redis không chỉ là cache key–value: chọn đúng kiểu dữ liệu cho bộ đếm, giỏ hàng, hàng đợi, tập người đã xem, bảng xếp hạng; lệnh nguyên tử, TTL và vì sao KEYS * làm treo cả server.',
  code: [
    { name: 'naive', lang: 'go', source: '', variants: NAIVE, caption: '❌ Cách ngây thơ: GET/SET rồi xử lý trong app' },
    { name: 'redis', lang: 'go', source: '', variants: RIGHT, caption: 'Đúng kiểu dữ liệu, một lệnh nguyên tử' },
    { name: 'redis-cli.sh', lang: 'shell', source: CLI_SH, caption: 'Gõ thử bằng redis-cli' },
  ],
  inputs: [
    { key: 'keys', label: 'Số key trong Redis (triệu)', type: 'range', min: 1, max: 20, step: 1, hint: 'Quyết định KEYS * chặn server bao lâu' },
    {
      key: 'persist',
      label: 'Persistence',
      type: 'select',
      options: [
        { value: 'off', label: 'Tắt (chỉ RAM)' },
        { value: 'rdb', label: 'RDB: ảnh chụp định kỳ (mặc định)' },
        { value: 'aof', label: 'AOF everysec' },
      ],
      hint: 'Redis bị kill rồi chạy lại thì còn gì',
    },
  ],
  defaults: { keys: 10, persist: 'rdb' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'API-1' },
    { tone: 'net', label: 'API-2' },
    { tone: 'dns', label: 'Worker / job dọn dẹp' },
    { tone: 'kernel', label: 'Redis, main thread' },
    { tone: 'ok', label: 'Đúng, nguyên tử' },
    { tone: 'danger', label: 'Mất cập nhật, bị chặn, mất dữ liệu' },
    { tone: 'hw', label: 'Đĩa' },
  ],
};

export default lesson;
