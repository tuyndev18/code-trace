import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, InputValues, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Packet, Pill, Stage, Wire, textWidth, type PacketLayer } from '../viz/primitives';

/* ================= Số liệu (tính thật, dùng chung cho bước, bảng và file capacity.txt) ================= */

const E = (() => {
  const users = 2_000_000;
  const window = 60; // giây, lúc mở bán
  const joinRps = users / window;
  const naivePerUser = 7; // 1 trang + 6 API (sơ đồ ghế, sự kiện, user, giỏ, gợi ý, giá)
  const naiveRps = (users * naivePerUser) / window;
  const retryX = 3; // F5 + client retry khi thấy 503
  const stormRps = naiveRps * retryX;
  const originPods = 30;
  const podRps = 1_000;
  const originRps = originPods * podRps;
  const pollSec = 15;
  const pollRps = users / pollSec;
  const pageKB = 60;
  const cdnGB = (users * pageKB) / 1e6;
  const cdnGbps = (users * pageKB * 8) / 1e6 / window;
  const pollKB = 0.5;
  const pollGbps = (pollRps * pollKB * 8) / 1e6;
  const seats = 50_000;
  const perOrder = 2.5;
  const orders = seats / perOrder;
  const conv = 0.7; // 70% người được vào mua thành công
  const admitNeeded = orders / conv;
  const capacity = 20_000; // người mua đồng thời backend chịu được
  const session = 180; // giây cho một phiên chọn ghế + trả tiền
  const admitRate = capacity / session;
  const soldOutMin = admitNeeded / admitRate / 60;
  const holdsPeak = 2_000;
  const partCap = 500; // 1 dòng counter: ~2 ms giữ lock → ~500 tx/s
  const hotShare = 0.3;
  const hotRps = holdsPeak * hotShare;
  const seatMapRps = capacity / 3;
  const seatMapOrigin = 7 * 60; // 7 khu × 60 POP × 1 lần/giây
  const apiRps = holdsPeak + admitRate + seatMapOrigin + 120;
  const pods = Math.ceil(apiRps / (podRps * 0.5)) * 2; // 50% tải, ×2 cho mất một AZ
  const shards = 4;
  // chi phí cho một đợt mở bán (2 giờ, gồm làm nóng trước)
  const polls = users * 16;
  const cdnTotalGB = cdnGB + (polls * pollKB) / 1e6;
  const costCdn = cdnTotalGB * 0.08;
  const edgeReqM = (users * (1 + 16 + 3)) / 1e6;
  const costEdge = edgeReqM * 0.6;
  const costApi = pods * 0.17 * 2;
  const costRedis = 6 * 0.35 * 2;
  const costDb = shards * 2 * 1.0 * 2;
  const costKafka = 3;
  const costTotal = costCdn + costEdge + costApi + costRedis + costDb + costKafka;
  const naivePods = stormRps / podRps;
  const costNaive = naivePods * 0.17 * 2;
  return {
    users, window, joinRps, naivePerUser, naiveRps, retryX, stormRps, originPods, podRps, originRps, pollSec, pollRps, pageKB, cdnGB,
    cdnGbps, pollGbps, seats, perOrder, orders, conv, admitNeeded, capacity, session, admitRate, soldOutMin, holdsPeak, partCap, hotShare,
    hotRps, seatMapRps, seatMapOrigin, apiRps, pods, shards, cdnTotalGB, costCdn, edgeReqM, costEdge, costApi, costRedis, costDb, costKafka,
    costTotal, naivePods, costNaive,
  };
})();

const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n % 1e6 ? 1 : 0)} triệu` : n >= 1e3 ? `${fmt(n / 1e3)}k` : fmt(n));
const usd = (n: number) => `$${n < 10 ? n.toFixed(1) : fmt(n)}`;

/* Mô hình công bằng: ai chiếm 20.000 suất đầu? */
function fairShare(fair: Fair, bots: boolean) {
  const humansEarly = E.users * (0.2 / 60) * 5; // người thật bấm trong 0,2 s đầu (dồn đầu ×5)
  const botS = bots ? 2_000 : 200_000; // phiên bot còn sống sau lá chắn
  const fifo = botS / (botS + humansEarly);
  const rnd = botS / (botS + E.users);
  return { botS, humansEarly, share: fair === 'fifo' ? fifo : rnd, fifo, rnd };
}

/* Kho chia theo khu */
interface Sec {
  id: string;
  seats: number;
  share: number;
  shard: string;
}
const SECS: Sec[] = [
  { id: 'A1', seats: 4_000, share: 0.3, shard: 's1' },
  { id: 'A2', seats: 4_000, share: 0.15, shard: 's1' },
  { id: 'B1', seats: 8_000, share: 0.11, shard: 's2' },
  { id: 'B2', seats: 8_000, share: 0.11, shard: 's2' },
  { id: 'C1', seats: 10_000, share: 0.1, shard: 's3' },
  { id: 'C2', seats: 10_000, share: 0.1, shard: 's3' },
  { id: 'D', seats: 6_000, share: 0.13, shard: 's4' },
];
const REDIS_CAP = 60_000; // lượt Lua/giây trên một shard Redis

/** Tải của từng partition (phần trăm sức chịu) theo cách chia kho. */
function loads(inv: Inv, split: boolean): { id: string; rps: number; cap: number }[] {
  if (inv === 'global') return [{ id: 'cả sự kiện', rps: E.holdsPeak, cap: E.partCap }];
  return SECS.map((s) => {
    const rps = E.holdsPeak * s.share;
    const buckets = split && s.id === 'A1' ? 4 : 1;
    const cap = inv === 'redis' ? REDIS_CAP : E.partCap * buckets;
    return { id: s.id, rps, cap };
  });
}

/* ================= Code hiển thị ================= */

const ADMIT: CodeFile['variants'] = {
  go: {
    file: 'admission.go',
    source: `// admission.go: phòng chờ, mở cửa theo nhịp, token, giữ ghế (go-redis v9, pgx v5; rút gọn)
package surge

// POST /queue/join: phát số thứ tự (ghi vào cookie đã ký ở edge)
func (q *Queue) Join(ctx context.Context, uid string, now time.Time) (int64, error) { «join»
	if now.Before(q.openAt) { // trước giờ mở: chỉ ghi danh, lúc T0 bốc thăm «random»
		return 0, q.rdb.ZAddNX(ctx, "q:pre", redis.Z{Score: rand.Float64(), Member: uid}).Err() «random»
	}
	return q.rdb.Incr(ctx, "q:seq").Result() // sau giờ mở: ai đến trước số nhỏ hơn «fifo»
}

// Chỉ leader (lease etcd) chạy, mỗi giây: leaky bucket có phản hồi
func (a *Admitter) Tick(ctx context.Context) { «leak»
	now := strconv.FormatInt(time.Now().Unix(), 10)
	active, _ := a.rdb.ZCount(ctx, "q:active", now, "+inf").Result() // token còn hạn «leak»
	room := min(a.target-active, a.maxPerSec) // không bao giờ vượt 20.000 người mua «leak»
	if room > 0 {
		a.rdb.IncrBy(ctx, "q:serving", room) // "đang phục vụ tới số N", edge đọc «leak»
	}
}

// POST /queue/admit: số của tôi ≤ serving → token hạn 10 phút
func (a *Admitter) Sign(uid string, exp time.Time) string { «sign»
	body := fmt.Sprintf("%s.%s.%d.%s", a.event, uid, exp.Unix(), uuid.NewString()) // jti «sign»
	mac := hmac.New(sha256.New, a.key)
	mac.Write([]byte(body))
	return body + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil)) «sign»
}

// Edge/gateway: kiểm chữ ký, chủ token, hạn; không gọi về origin
func (g *Gate) Verify(ctx context.Context, t Token, sessionUID, device string) error { «verify»
	if !hmac.Equal(t.MAC, g.mac(t.Body)) || t.UID != sessionUID || time.Now().After(t.Exp.Add(5*time.Second)) { «verify»
		return ErrBadToken
	}
	first, _ := g.rdb.SetNX(ctx, "tok:"+t.JTI, device, 15*time.Minute).Result() // máy đầu tiên dùng token «replay»
	if !first && g.rdb.Get(ctx, "tok:"+t.JTI).Val() != device { «replay»
		return ErrReplay «replay»
	}
	return nil
}

// Giữ ghế: route theo khu → shard, trừ counter của bucket, rồi khoá ghế
func (inv *Inventory) Hold(ctx context.Context, sec, seat, uid string) error {
	db := inv.shards[inv.shardOf[sec]] // khu A1 → shard s1 «shard»
	tx, err := db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	tag, _ := tx.Exec(ctx, \`UPDATE section_stock SET left_cnt = left_cnt - 1 «counter»
		WHERE section = $1 AND bucket = $2 AND left_cnt > 0\`, sec, rand.Intn(inv.buckets[sec])) «counter»
	if tag.RowsAffected() == 0 {
		return ErrSoldOut // bucket rỗng: thử bucket khác (lược bỏ)
	}
	tag, _ = tx.Exec(ctx, \`UPDATE seats SET status = 'HELD', holder = $1, held_until = now() + interval '10 minutes' «hold»
		WHERE section = $2 AND seat_no = $3 AND status = 'FREE'\`, uid, sec, seat) «hold»
	if tag.RowsAffected() == 0 {
		return ErrTaken // Rollback trả lại counter «hold»
	}
	return tx.Commit(ctx)
}
`,
  },
  node: {
    file: 'admission.ts',
    source: `// admission.ts: phòng chờ, mở cửa theo nhịp, token, giữ ghế (ioredis, pg; rút gọn)
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

// POST /queue/join: phát số thứ tự (ghi vào cookie đã ký ở edge)
export async function join(uid: string, now = Date.now()): Promise<number> { «join»
  if (now < OPEN_AT) { // trước giờ mở: chỉ ghi danh, lúc T0 bốc thăm «random»
    await redis.zadd('q:pre', 'NX', Math.random(), uid); return 0; «random»
  }
  return redis.incr('q:seq'); // sau giờ mở: ai đến trước số nhỏ hơn «fifo»
}

// Chỉ leader chạy, mỗi giây: leaky bucket có phản hồi
export async function tick() { «leak»
  const active = await redis.zcount('q:active', Math.floor(Date.now() / 1000), '+inf'); // token còn hạn «leak»
  const room = Math.min(TARGET - active, MAX_PER_SEC); // không bao giờ vượt 20.000 người mua «leak»
  if (room > 0) await redis.incrby('q:serving', room); // "đang phục vụ tới số N", edge đọc «leak»
}

// POST /queue/admit: số của tôi ≤ serving → token hạn 10 phút
export function sign(uid: string, exp: number): string { «sign»
  const body = [EVENT, uid, exp, randomUUID()].join('.'); // jti ngẫu nhiên «sign»
  return body + '.' + createHmac('sha256', KEY).update(body).digest('base64url'); «sign»
}

// Edge/gateway: kiểm chữ ký, chủ token, hạn; không gọi về origin
export async function verify(t: Token, sessionUid: string, device: string) { «verify»
  const mac = createHmac('sha256', KEY).update(t.body).digest();
  if (!timingSafeEqual(mac, t.mac) || t.uid !== sessionUid || Date.now() > t.exp * 1000 + 5000) «verify»
    throw new Error('bad token');
  const first = await redis.set(\`tok:\${t.jti}\`, device, 'EX', 900, 'NX'); // máy đầu tiên dùng token «replay»
  if (!first && (await redis.get(\`tok:\${t.jti}\`)) !== device) throw new Error('replay'); «replay»
}

// Giữ ghế: route theo khu → shard, trừ counter của bucket, rồi khoá ghế
export async function hold(sec: string, seat: string, uid: string) {
  const c = await shards[SHARD_OF[sec]].connect(); // khu A1 → shard s1 «shard»
  try {
    await c.query('BEGIN');
    const s = await c.query(\`UPDATE section_stock SET left_cnt = left_cnt - 1 «counter»
      WHERE section = $1 AND bucket = $2 AND left_cnt > 0\`, [sec, rnd(BUCKETS[sec])]); «counter»
    if (s.rowCount === 0) throw new Error('sold out'); // bucket rỗng: thử bucket khác (lược bỏ)
    const h = await c.query(\`UPDATE seats SET status = 'HELD', holder = $1, held_until = now() + interval '10 minutes' «hold»
      WHERE section = $2 AND seat_no = $3 AND status = 'FREE'\`, [uid, sec, seat]); «hold»
    if (h.rowCount === 0) throw new Error('taken'); // ROLLBACK trả lại counter «hold»
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
`,
  },
  java: {
    file: 'AdmissionService.java',
    source: `// AdmissionService.java: phòng chờ, mở cửa theo nhịp, token, giữ ghế (Spring Data Redis, JdbcTemplate)
@Service
public class AdmissionService {
  // POST /queue/join: phát số thứ tự (ghi vào cookie đã ký ở edge)
  public long join(String uid, Instant now) { «join»
    if (now.isBefore(openAt)) { // trước giờ mở: chỉ ghi danh, lúc T0 bốc thăm «random»
      redis.opsForZSet().addIfAbsent("q:pre", uid, Math.random()); return 0; «random»
    }
    return redis.opsForValue().increment("q:seq"); // sau giờ mở: ai đến trước số nhỏ hơn «fifo»
  }

  @Scheduled(fixedRate = 1000) // chỉ leader chạy (ShedLock / lease) «leak»
  public void tick() { «leak»
    long active = redis.opsForZSet().count("q:active", Instant.now().getEpochSecond(), Double.MAX_VALUE); // token còn hạn «leak»
    long room = Math.min(target - active, maxPerSec); // không bao giờ vượt 20.000 người mua «leak»
    if (room > 0) redis.opsForValue().increment("q:serving", room); // "đang phục vụ tới số N" «leak»
  }

  // POST /queue/admit: số của tôi ≤ serving → token hạn 10 phút
  public String sign(String uid, long exp) { «sign»
    String body = String.join(".", event, uid, Long.toString(exp), UUID.randomUUID().toString()); // jti «sign»
    return body + "." + Base64.getUrlEncoder().withoutPadding().encodeToString(hmac(body)); «sign»
  }

  // Edge/gateway: kiểm chữ ký, chủ token, hạn; không gọi về origin
  public void verify(Token t, String sessionUid, String device) { «verify»
    if (!MessageDigest.isEqual(t.mac(), hmac(t.body())) || !t.uid().equals(sessionUid) «verify»
        || Instant.now().isAfter(t.exp().plusSeconds(5))) throw new BadTokenException();
    Boolean first = redis.opsForValue().setIfAbsent("tok:" + t.jti(), device, Duration.ofMinutes(15)); «replay»
    if (!Boolean.TRUE.equals(first) && !device.equals(redis.opsForValue().get("tok:" + t.jti()))) «replay»
      throw new ReplayException(); «replay»
  }

  // Giữ ghế: DataSource đã route theo khu (A1 → shard s1) «shard»
  @Transactional
  public void hold(String sec, String seat, String uid) {
    int n = jdbc.update("UPDATE section_stock SET left_cnt = left_cnt - 1 " + «counter»
        "WHERE section = ? AND bucket = ? AND left_cnt > 0", sec, rnd.nextInt(buckets.get(sec))); «counter»
    if (n == 0) throw new SoldOutException(); // bucket rỗng: thử bucket khác (lược bỏ)
    n = jdbc.update("UPDATE seats SET status = 'HELD', holder = ?, held_until = now() + interval '10 minutes' " + «hold»
        "WHERE section = ? AND seat_no = ? AND status = 'FREE'", uid, sec, seat); «hold»
    if (n == 0) throw new TakenException(); // exception → rollback, trả lại counter «hold»
  }
}
`,
  },
  csharp: {
    file: 'Admission.cs',
    source: `// Admission.cs: phòng chờ, mở cửa theo nhịp, token, giữ ghế (StackExchange.Redis, Npgsql + Dapper)
public class Admission(IDatabase redis, ShardMap shards, byte[] key)
{
    // POST /queue/join: phát số thứ tự (ghi vào cookie đã ký ở edge)
    public async Task<long> JoinAsync(string uid, DateTimeOffset now) «join»
    {
        if (now < OpenAt) { // trước giờ mở: chỉ ghi danh, lúc T0 bốc thăm «random»
            await redis.SortedSetAddAsync("q:pre", uid, Random.Shared.NextDouble(), SortedSetWhen.NotExists); return 0; «random»
        }
        return await redis.StringIncrementAsync("q:seq"); // sau giờ mở: ai đến trước số nhỏ hơn «fifo»
    }

    // BackgroundService, chỉ leader chạy, mỗi giây: leaky bucket có phản hồi
    public async Task TickAsync() «leak»
    {
        var active = await redis.SortedSetLengthAsync("q:active", DateTimeOffset.UtcNow.ToUnixTimeSeconds(), double.PositiveInfinity); «leak»
        var room = Math.Min(Target - active, MaxPerSec); // không bao giờ vượt 20.000 người mua «leak»
        if (room > 0) await redis.StringIncrementAsync("q:serving", room); // "đang phục vụ tới số N" «leak»
    }

    // POST /queue/admit: số của tôi ≤ serving → token hạn 10 phút
    public string Sign(string uid, long exp) «sign»
    {
        var body = string.Join('.', Event, uid, exp, Guid.NewGuid().ToString("N")); // jti «sign»
        return body + "." + Base64Url.EncodeToString(HMACSHA256.HashData(key, Encoding.UTF8.GetBytes(body))); «sign»
    }

    // Edge/gateway: kiểm chữ ký, chủ token, hạn; không gọi về origin
    public async Task VerifyAsync(Token t, string sessionUid, string device) «verify»
    {
        if (!CryptographicOperations.FixedTimeEquals(t.Mac, Mac(t.Body)) || t.Uid != sessionUid «verify»
            || DateTimeOffset.UtcNow > t.Exp.AddSeconds(5)) throw new BadTokenException();
        var first = await redis.StringSetAsync("tok:" + t.Jti, device, TimeSpan.FromMinutes(15), When.NotExists); «replay»
        if (!first && await redis.StringGetAsync("tok:" + t.Jti) != device) «replay»
            throw new ReplayException(); «replay»
    }

    // Giữ ghế: route theo khu → shard, trừ counter của bucket, rồi khoá ghế
    public async Task HoldAsync(string sec, string seat, string uid)
    {
        await using var db = await shards.OpenAsync(sec); // khu A1 → shard s1 «shard»
        await using var tx = await db.BeginTransactionAsync();
        var n = await db.ExecuteAsync(@"UPDATE section_stock SET left_cnt = left_cnt - 1 «counter»
            WHERE section = @sec AND bucket = @b AND left_cnt > 0", new { sec, b = Random.Shared.Next(Buckets[sec]) }, tx); «counter»
        if (n == 0) throw new SoldOutException(); // bucket rỗng: thử bucket khác (lược bỏ)
        n = await db.ExecuteAsync(@"UPDATE seats SET status = 'HELD', holder = @uid, held_until = now() + interval '10 minutes' «hold»
            WHERE section = @sec AND seat_no = @seat AND status = 'FREE'", new { uid, sec, seat }, tx); «hold»
        if (n == 0) throw new TakenException(); // không Commit → rollback, trả lại counter «hold»
        await tx.CommitAsync();
    }
}
`,
  },
  rust: {
    file: 'admission.rs',
    source: `// admission.rs: phòng chờ, mở cửa theo nhịp, token, giữ ghế (redis-rs async, sqlx; rút gọn)
// POST /queue/join: phát số thứ tự (ghi vào cookie đã ký ở edge)
pub async fn join(r: &mut MultiplexedConnection, uid: &str, now: i64) -> RedisResult<i64> { «join»
    if now < OPEN_AT { // trước giờ mở: chỉ ghi danh, lúc T0 bốc thăm «random»
        redis::cmd("ZADD").arg("q:pre").arg("NX").arg(rand::random::<f64>()).arg(uid).query_async::<()>(r).await?; «random»
        return Ok(0);
    }
    r.incr("q:seq", 1).await // sau giờ mở: ai đến trước số nhỏ hơn «fifo»
}

// Chỉ leader chạy, mỗi giây: leaky bucket có phản hồi
pub async fn tick(r: &mut MultiplexedConnection) -> RedisResult<()> { «leak»
    let active: i64 = r.zcount("q:active", now_secs(), "+inf").await?; // token còn hạn «leak»
    let room = (TARGET - active).min(MAX_PER_SEC); // không bao giờ vượt 20.000 người mua «leak»
    if room > 0 { r.incr::<_, _, ()>("q:serving", room).await?; } // "đang phục vụ tới số N" «leak»
    Ok(())
}

// POST /queue/admit: số của tôi ≤ serving → token hạn 10 phút
pub fn sign(key: &[u8], uid: &str, exp: i64) -> String { «sign»
    let body = format!("{EVENT}.{uid}.{exp}.{}", Uuid::new_v4().simple()); // jti «sign»
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("key");
    mac.update(body.as_bytes());
    format!("{body}.{}", URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())) «sign»
}

// Edge/gateway: kiểm chữ ký, chủ token, hạn; không gọi về origin
pub async fn verify(r: &mut MultiplexedConnection, t: &Token, session_uid: &str, device: &str) -> Result<(), Deny> { «verify»
    if !t.mac_ok(KEY) || t.uid != session_uid || now_secs() > t.exp + 5 { return Err(Deny::BadToken); } «verify»
    let key = format!("tok:{}", t.jti);
    let first: Option<String> = redis::cmd("SET").arg(&key).arg(device).arg("NX").arg("EX").arg(900).query_async(r).await?; «replay»
    if first.is_none() && r.get::<_, String>(&key).await? != device { return Err(Deny::Replay); } «replay»
    Ok(())
}

// Giữ ghế: pool = shard của khu (A1 → s1), trừ counter của bucket, rồi khoá ghế
pub async fn hold(pool: &PgPool, sec: &str, seat: &str, uid: &str, bucket: i32) -> Result<(), HoldErr> { «shard»
    let mut tx = pool.begin().await?;
    let n = sqlx::query("UPDATE section_stock SET left_cnt = left_cnt - 1 WHERE section = $1 AND bucket = $2 AND left_cnt > 0") «counter»
        .bind(sec).bind(bucket).execute(&mut *tx).await?.rows_affected(); «counter»
    if n == 0 { return Err(HoldErr::SoldOut); } // bucket rỗng: thử bucket khác (lược bỏ)
    let n = sqlx::query("UPDATE seats SET status = 'HELD', holder = $1, held_until = now() + interval '10 minutes' WHERE section = $2 AND seat_no = $3 AND status = 'FREE'") «hold»
        .bind(uid).bind(sec).bind(seat).execute(&mut *tx).await?.rows_affected(); «hold»
    if n == 0 { return Err(HoldErr::Taken); } // tx bị drop → rollback, trả lại counter «hold»
    tx.commit().await?;
    Ok(())
}
`,
  },
};

const SQL = `-- inventory.sql: kho ghế chia theo khu (PostgreSQL 15). Mỗi shard giữ vài khu.
CREATE TABLE seats (
  event_id   bigint NOT NULL,
  section    text   NOT NULL,              -- A1, A2, B1 … quyết định shard
  seat_no    text   NOT NULL,
  status     text   NOT NULL DEFAULT 'FREE', -- FREE | HELD | SOLD
  holder     text,
  held_until timestamptz,
  PRIMARY KEY (event_id, section, seat_no)
) PARTITION BY LIST (section);
CREATE TABLE seats_a1 PARTITION OF seats FOR VALUES IN ('A1');
CREATE TABLE seats_a2 PARTITION OF seats FOR VALUES IN ('A2');
CREATE INDEX ON seats (held_until) WHERE status = 'HELD';

-- Counter từng khu. Khu nóng chia nhiều bucket để không dồn vào MỘT dòng
CREATE TABLE section_stock (
  section  text NOT NULL,
  bucket   int  NOT NULL,
  left_cnt int  NOT NULL CHECK (left_cnt >= 0),
  PRIMARY KEY (section, bucket)
);
INSERT INTO section_stock VALUES
  ('A1', 0, 1000), ('A1', 1, 1000), ('A1', 2, 1000), ('A1', 3, 1000),
  ('A2', 0, 4000), ('B1', 0, 8000);

-- Giữ ghế: chỉ thành công nếu ghế còn FREE (compare-and-set trên một dòng)
UPDATE seats SET status = 'HELD', holder = $1, held_until = now() + interval '10 minutes'
WHERE event_id = $2 AND section = $3 AND seat_no = $4 AND status = 'FREE';

-- Trả tiền xong: HELD → SOLD, chỉ khi vẫn là của mình và chưa hết hạn
UPDATE seats SET status = 'SOLD'
WHERE event_id = $1 AND section = $2 AND seat_no = $3
  AND status = 'HELD' AND holder = $4 AND held_until > now();

-- Job nhả ghế hết hạn (mỗi 5 s), trả counter (đơn giản hoá: về bucket 0)
WITH freed AS (
  UPDATE seats SET status = 'FREE', holder = NULL, held_until = NULL
  WHERE status = 'HELD' AND held_until < now()
  RETURNING section
)
UPDATE section_stock st SET left_cnt = st.left_cnt + f.n
FROM (SELECT section, count(*) AS n FROM freed GROUP BY section) f
WHERE st.section = f.section AND st.bucket = 0;

-- Sơ đồ ghế: đọc từ replica, cache 2 s ở edge
SELECT section, sum(left_cnt) AS left_cnt FROM section_stock GROUP BY section;
`;

const CAP = `# capacity.txt: ước lượng cho đợt mở bán (số được tính trong code bài học)
người vào trong ${E.window} s ......... ${fmt(E.users)}
  bấm vào hàng ................. ${fmt(E.joinRps)} req/s
  hỏi vị trí mỗi ${E.pollSec} s .......... ${fmt(E.pollRps)} req/s   → phải trả từ CDN
  trang phòng chờ ${E.pageKB} KB ........ ${fmt(E.cdnGB)} GB, ~${Math.round(E.cdnGbps)} Gbps trong phút đầu

kiến trúc ngây thơ (${E.naivePerUser} request/người) . ${fmt(E.naiveRps)} req/s
  × ${E.retryX} vì F5 và retry ........... ${fmt(E.stormRps)} req/s
  origin chịu (${E.originPods} pod × ${fmt(E.podRps)}) .... ${fmt(E.originRps)} req/s

ghế ......................... ${fmt(E.seats)}  (${E.perOrder} vé/đơn → ${fmt(E.orders)} đơn)
người mua cùng lúc ............ ${fmt(E.capacity)}
phiên mua trung bình .......... ${E.session} s
nhịp mở cửa = ${fmt(E.capacity)} / ${E.session} ... ${Math.round(E.admitRate)} người/s
cần cho vào (${E.conv * 100}% mua được) .. ${fmt(E.admitNeeded)} người → hết vé sau ~${E.soldOutMin.toFixed(1)} phút

giữ ghế lúc đỉnh .............. ${fmt(E.holdsPeak)}/s, khu A1 chiếm ${E.hotShare * 100}% = ${fmt(E.hotRps)}/s
một dòng counter chịu ......... ~${E.partCap} tx/s (lock ~2 ms)
sơ đồ ghế ..................... ${fmt(E.seatMapRps)} req/s → cache 2 s, origin ~${E.seatMapOrigin}/s
Booking API ................... ~${fmt(E.apiRps)} req/s → ${E.pods} pod (50% tải, chịu mất 1 AZ)

# config.yaml (rút gọn)
admission:  { target_active: 20000, max_per_sec: 400, token_ttl: 10m, leeway: 5s }
hold:       { ttl: 10m, sweep_every: 5s, max_tickets_per_account: 4 }
inventory:  { shards: ${E.shards}, buckets: { A1: 4, default: 1 } }
edge:       { pow_difficulty: 18, serving_json_ttl: 1s, seatmap_ttl: 2s }
`;

const lineOf = (src: string, needle: string) => {
  const i = src.split('\n').findIndex((l) => l.includes(needle));
  if (i < 0) throw new Error(`không thấy "${needle}"`);
  return i + 1;
};
const sq = (a: string, b?: string) => `inventory.sql:${lineOf(SQL, a)}${b ? `-${lineOf(SQL, b)}` : ''}`;
const cp = (a: string, b?: string) => `capacity.txt:${lineOf(CAP, a)}${b ? `-${lineOf(CAP, b)}` : ''}`;

const EST_ROWS = [
  { what: 'Vào hàng', calc: `${k(E.users)} / ${E.window} s`, val: `${fmt(E.joinRps)} req/s`, so: 'Không request nào trong số này được chạm DB' },
  { what: 'Hỏi vị trí', calc: `${k(E.users)} / ${E.pollSec} s`, val: `${fmt(E.pollRps)} req/s`, so: 'Trả từ CDN: vị trí = số của tôi − số đang phục vụ' },
  { what: 'Băng thông', calc: `${k(E.users)} × ${E.pageKB} KB`, val: `${fmt(E.cdnGB)} GB, ~${Math.round(E.cdnGbps)} Gbps`, so: 'Chỉ CDN chịu nổi; origin chỉ ~1 Gbps' },
  { what: 'Sức chứa', calc: `${fmt(E.capacity)} người / ${E.session} s`, val: `${Math.round(E.admitRate)} người/s`, so: 'Mở cửa đúng nhịp này: leaky bucket' },
  { what: 'Hết vé', calc: `${fmt(E.orders)} đơn / ${E.conv * 100}% / ${Math.round(E.admitRate)}`, val: `~${E.soldOutMin.toFixed(1)} phút`, so: '1,97 triệu người sẽ không mua được: báo sớm' },
  { what: 'Giữ ghế', calc: `${fmt(E.holdsPeak)}/s × ${E.hotShare * 100}% khu A1`, val: `${fmt(E.hotRps)}/s vào 1 khu`, so: `Một dòng counter chịu ~${E.partCap}/s: phải chia` },
  { what: 'Số máy', calc: `~${fmt(E.apiRps)} req/s / 500`, val: `${E.pods} pod, ${E.shards} shard DB`, so: 'Nhỏ, vì đã chặn ở cửa' },
];

/* ================= Mô hình ================= */

type Fair = 'fifo' | 'random';
type Inv = 'global' | 'section' | 'redis';
type Incident = 'none' | 'hot' | 'replay' | 'queue';
type N = 'users' | 'edge' | 'queue' | 'bot' | 'api' | 'admit' | 'inv' | 'pay';
type ViewK = 'req' | 'est' | 'naive' | 'arch' | 'fair' | 'invd' | 'botd' | 'cost' | 'talk';

interface Stat {
  text: string;
  tone: Tone;
}
interface Metric {
  k: string;
  v: string;
  tone: Tone;
}
interface S {
  phase: number;
  view: ViewK;
  req: number;
  est: number;
  naive: number;
  shown: N[];
  hl: N[];
  bad: N[];
  pills: Partial<Record<N, Stat[]>>;
  pkt: null | { key: string; at: N; layers: PacketLayer[]; caption?: string };
  metrics: Metric[];
  split: boolean;
  invOn: boolean;
  dive: number;
  cost: number;
  talk: number;
  status: Stat;
}

const PHASES = ['Yêu cầu', 'Ước lượng', 'Ngây thơ', 'Kiến trúc', 'Đi sâu', 'Sự cố', 'Chi phí', 'Phỏng vấn'];
const FAIR_LABEL: Record<Fair, string> = { fifo: 'FIFO: ai đến trước vào trước', random: 'Bốc thăm người đến trước giờ mở' };
const INV_LABEL: Record<Inv, string> = {
  global: 'Một counter cho cả sự kiện',
  section: 'Counter theo khu, shard theo khu',
  redis: 'Counter + giữ ghế trong Redis cluster',
};

function build(inputs: InputValues) {
  const fair: Fair = inputs.fair === 'fifo' ? 'fifo' : 'random';
  const inv: Inv = inputs.inv === 'global' || inputs.inv === 'redis' ? (inputs.inv as Inv) : 'section';
  const bots = inputs.bots !== false;
  const incident: Incident = (['none', 'hot', 'replay', 'queue'] as const).includes(inputs.incident as Incident)
    ? (inputs.incident as Incident)
    : 'hot';
  const fs = fairShare(fair, bots);

  const r = recorder<S>({
    phase: 0,
    view: 'req',
    req: 0,
    est: 0,
    naive: 0,
    shown: [],
    hl: [],
    bad: [],
    pills: {},
    pkt: null,
    metrics: [],
    split: false,
    invOn: false,
    dive: 0,
    cost: 0,
    talk: 0,
    status: { text: 'Đề bài: 50.000 ghế, 2 triệu người, mở bán lúc 10:00', tone: 'muted' },
  });
  const s = r.state;
  const st = (text: string, tone: Tone = 'muted') => {
    s.status = { text, tone };
  };
  const show = (...n: N[]) => n.forEach((x) => !s.shown.includes(x) && s.shown.push(x));
  const go = (at: N, key: string, layers: PacketLayer[], caption?: string) => {
    s.pkt = { key, at, layers, caption };
  };
  const met = (...rows: [string, string, Tone?][]) => {
    s.metrics = rows.map(([kk, v, t]) => ({ k: kk, v, tone: t ?? 'muted' }));
  };
  const step = (opts: Parameters<typeof r.step>[0], fn?: () => void) =>
    r.step(opts, () => {
      s.hl = [];
      s.pkt = null;
      fn?.();
    });

  /* ================= 1. Yêu cầu ================= */
  step(
    {
      title: 'Đề bài: 50.000 ghế, 2 triệu người, cùng một phút',
      note: (
        <>
          <p>
            Concert lớn nhất năm, sân vận động <b>50.000 ghế</b>. Mở bán lúc 10:00. Dữ liệu đợt trước cho thấy khoảng <b>2 triệu người</b> sẽ vào
            trong phút đầu tiên. Đội backend đo được: hệ thống đặt vé chịu tốt khoảng <b>20.000 người mua cùng lúc</b>.
          </p>
          <p>
            Tỷ lệ cung/cầu là 1 ghế cho 40 người. Nghĩa là <b>phần lớn người dùng sẽ không mua được vé</b>, dù hệ thống hoàn hảo. Việc của ta là:
            không sập, không bán lố, công bằng, và báo cho người không mua được thật sớm.
          </p>
        </>
      ),
      code: cp('người vào trong'),
      log: log.app('event=concert-2026 seats=50000 expected_users=2M capacity=20k'),
    },
    () => {
      s.req = 0;
    },
  );
  step(
    {
      title: 'Yêu cầu chức năng',
      note: (
        <>
          <p>
            Người dùng vào <b>phòng chờ</b>, nhận <b>số thứ tự</b>, tới lượt thì được vào trang mua. Trong trang mua: xem sơ đồ ghế, <b>giữ ghế 10
            phút</b>, trả tiền, nhận vé. Mỗi tài khoản tối đa <b>4 vé</b>.
          </p>
          <p>Ngoài phạm vi: bán lại vé, in vé, check-in ở cổng, định giá động.</p>
        </>
      ),
      log: log.app('chức năng: waiting room, admission, seat map, hold 10m, pay, 4 vé/tài khoản'),
    },
    () => {
      s.req = 1;
    },
  );
  step(
    {
      title: 'Yêu cầu phi chức năng: SLO cho 10 phút quan trọng nhất năm',
      note: (
        <>
          <p>
            <b>Không bán lố</b> (0 ghế bán hai lần, đây là ràng buộc cứng). Phòng chờ <b>sẵn sàng 99,99%</b> trong cửa sổ mở bán. Người đã được vào:
            giữ ghế <b>p99 &lt; 300 ms</b>. <b>Công bằng</b>: thứ tự vào không phụ thuộc mạng nhanh hay có bot. Ai không mua được phải biết trong vài
            phút, không phải chờ cả giờ.
          </p>
          <p>
            Chú ý đánh đổi: phòng chờ chọn <b>sẵn sàng</b> (cho xem vị trí hơi cũ cũng được), còn kho ghế chọn <b>nhất quán</b> (thà từ chối giữ ghế
            còn hơn bán trùng).
          </p>
        </>
      ),
      log: log.app('SLO: oversell=0, waiting room 99.99%, hold p99<300ms, fairness'),
    },
    () => {
      s.req = 2;
      st('Phòng chờ: ưu tiên sẵn sàng. Kho ghế: ưu tiên nhất quán', 'app');
    },
  );

  /* ================= 2. Ước lượng ================= */
  step(
    {
      title: `Ước lượng: ${fmt(E.joinRps)} người/giây vào hàng, ${fmt(E.pollRps)} lượt hỏi vị trí/giây`,
      note: (
        <>
          <p>
            2 triệu người trong 60 giây là ~{fmt(E.joinRps)} request/giây chỉ để <b>vào hàng</b>. Sau đó mỗi người hỏi "tới lượt tôi chưa?" mỗi{' '}
            {E.pollSec} giây: thêm ~{fmt(E.pollRps)} request/giây, kéo dài nhiều phút.
          </p>
          <p>
            Hai con số này lớn hơn sức chịu của origin ({fmt(E.originRps)} req/s) nhiều lần. Kết luận đầu tiên: <b>câu hỏi vị trí phải được trả
            lời mà không chạm origin</b>.
          </p>
        </>
      ),
      code: cp('bấm vào hàng', 'hỏi vị trí'),
      log: log.app(`join ≈ ${fmt(E.joinRps)}/s, poll ≈ ${fmt(E.pollRps)}/s`),
    },
    () => {
      s.phase = 1;
      s.view = 'est';
      s.est = 2;
      st('Origin chỉ chịu 30.000 req/s. Phần lớn tải phải dừng ở CDN', 'danger');
    },
  );
  step(
    {
      title: `Băng thông ~${Math.round(E.cdnGbps)} Gbps, mở cửa ${Math.round(E.admitRate)} người/giây`,
      note: (
        <>
          <p>
            Trang phòng chờ {E.pageKB} KB × 2 triệu = ~{fmt(E.cdnGB)} GB trong một phút, ~{Math.round(E.cdnGbps)} Gbps. Chỉ CDN mới chịu nổi.
          </p>
          <p>
            Backend chịu {fmt(E.capacity)} người mua cùng lúc, mỗi phiên ~{E.session} giây. Theo định luật Little (L = λ × W), nhịp cho vào bền vững là{' '}
            <b>
              λ = {fmt(E.capacity)} / {E.session} ≈ {Math.round(E.admitRate)} người/giây
            </b>
            . Cần cho vào ~{fmt(E.admitNeeded)} người để bán hết {fmt(E.orders)} đơn: <b>hết vé sau ~{E.soldOutMin.toFixed(1)} phút</b>.
          </p>
        </>
      ),
      code: cp('trang phòng chờ', 'cần cho vào'),
      log: log.app(`admit λ = ${Math.round(E.admitRate)}/s, sold out ≈ ${E.soldOutMin.toFixed(1)} min`),
    },
    () => {
      s.est = 5;
      st(`Sau ~${E.soldOutMin.toFixed(1)} phút, 1,97 triệu người còn trong hàng phải được báo "hết vé"`, 'app');
    },
  );
  step(
    {
      title: `Ghi kho: ${fmt(E.holdsPeak)} lượt giữ ghế/giây, khu A1 chiếm ${E.hotShare * 100}%`,
      note: (
        <>
          <p>
            Lúc đỉnh có ~{fmt(E.holdsPeak)} lượt giữ ghế/giây (người được vào bấm ghế, bị trùng thì bấm lại). Khu A1 sát sân khấu hút{' '}
            {E.hotShare * 100}% lượt bấm: ~{fmt(E.hotRps)}/s dồn vào một nhóm dòng.
          </p>
          <p>
            Một dòng counter trong Postgres chịu khoảng {E.partCap} transaction/giây (mỗi transaction giữ row lock ~2 ms). Vậy riêng khu A1 đã vượt.
            Còn lại thì nhỏ: ~{fmt(E.apiRps)} req/s cho Booking API, {E.pods} pod là thừa sức.
          </p>
        </>
      ),
      code: cp('giữ ghế lúc đỉnh', 'Booking API'),
      log: log.app(`holds ${fmt(E.holdsPeak)}/s, A1 ${fmt(E.hotRps)}/s > ${E.partCap}/s per row`),
    },
    () => {
      s.est = 7;
      st('Bài toán thật không phải 2 triệu request, mà là vài trăm request/giây vào cùng một dòng', 'app');
    },
  );

  /* ================= 3. Ngây thơ ================= */
  step(
    {
      title: 'Kiến trúc ngây thơ: load balancer, API autoscale, một Postgres',
      note: (
        <>
          <p>
            Bản đầu tiên ai cũng nghĩ tới: mọi người vào thẳng trang mua, load balancer chia cho {E.originPods} pod API (bật autoscale), một
            Postgres với bảng <code>seats</code>, giữ ghế bằng <code>SELECT … FOR UPDATE</code>.
          </p>
          <p>Với 2.000 người dùng thử, nó chạy rất tốt. Giờ cho 2 triệu người bấm cùng lúc.</p>
        </>
      ),
      log: log.app('naive: LB → 30 API pods (HPA) → 1 Postgres (max_connections=500)'),
    },
    () => {
      s.phase = 2;
      s.view = 'naive';
      s.naive = 0;
      st('Thử với 2 triệu người', 'muted');
    },
  );
  step(
    {
      title: `10:00:05 · ${fmt(E.naiveRps)} req/s đập vào origin chịu ${fmt(E.originRps)}`,
      note: (
        <>
          <p>
            Mỗi người mở trang gọi {E.naivePerUser} request (trang, sơ đồ ghế, thông tin sự kiện, user, giỏ, gợi ý, giá):{' '}
            <b>{fmt(E.naiveRps)} req/s</b>, gấp {Math.round(E.naiveRps / E.originRps)} lần sức chịu. Hàng đợi trong mỗi pod dài ra, latency lên 10, 20,
            30 giây.
          </p>
          <p>
            Postgres có 500 kết nối. {E.originPods} pod × pool 20 = 600 kết nối muốn mở: pool cạn, request xếp hàng chờ kết nối rồi timeout.
          </p>
        </>
      ),
      log: [log.warn(`rps ${fmt(E.naiveRps)} > ${fmt(E.originRps)}`), log.warn('pg: FATAL sorry, too many clients already')],
    },
    () => {
      s.naive = 1;
      st('p99 30 s, 503 bắt đầu xuất hiện', 'danger');
    },
  );
  step(
    {
      title: `10:00:30 · F5 nhân ba tải: ${fmt(E.stormRps)} req/s, autoscale chưa kịp`,
      note: (
        <>
          <p>
            Người dùng thấy trang trắng thì bấm F5; app tự retry khi gặp 503. Tải thành <b>{fmt(E.stormRps)} req/s</b>. Autoscale cần 3–5 phút để
            thêm pod, và pod mới cũng chỉ mở thêm kết nối vào <b>cùng một DB</b> đã quá tải.
          </p>
          <p>
            Trong DB, hàng nghìn transaction cùng chờ row lock trên vài ghế khu A1. Một vài người giữ được ghế; đa số nhận timeout sau khi đã thấy ghế
            "còn trống" trên màn hình.
          </p>
        </>
      ),
      log: [log.warn(`retry storm: ${fmt(E.stormRps)} req/s`), log.warn('hpa: scaling 30 → 90 (ETA 4m)'), log.warn('pg: lock wait > 20s on seats')],
    },
    () => {
      s.naive = 2;
      st('Thêm máy không cứu được: điểm nghẽn là một DB và vài dòng nóng', 'danger');
    },
  );
  step(
    {
      title: 'Kết luận: không được để 2 triệu người chạm tới origin',
      note: (
        <>
          <p>
            Ba bài học từ bản ngây thơ: (1) phần lớn tải là <b>chờ</b>, không phải <b>mua</b>, nên phải chờ ở nơi rẻ nhất (CDN). (2) Cửa vào phải có{' '}
            <b>nhịp</b> do backend quyết định, không do người dùng quyết định. (3) Kho ghế phải <b>chia nhỏ</b> để không dồn vào vài dòng.
          </p>
          <p>Với {fmt(E.stormRps)} req/s, scale origin cần ~{fmt(E.naivePods)} pod và DB vẫn không chịu nổi. Ta dựng lại từng hộp một.</p>
        </>
      ),
      log: log.app('cần: waiting room ở edge + admission có nhịp + kho chia nhỏ'),
    },
    () => {
      s.naive = 3;
      st('Thiết kế lại: chờ ở CDN, vào theo nhịp, kho chia theo khu', 'ok');
    },
  );

  /* ================= 4. Kiến trúc ================= */
  step(
    {
      title: 'Hộp 1: phòng chờ tĩnh trên CDN',
      note: (
        <>
          <p>
            Trang phòng chờ là HTML/JS <b>tĩnh</b> trên CDN, cache lâu. 2 triệu lượt tải trang không tới origin. Một <b>edge worker</b> (chạy ở
            POP của CDN) đọc cookie của người dùng để biết họ đang ở phòng chờ hay đã có token.
          </p>
          <p>
            Vị trí trong hàng được tính ngay ở edge: <code>vị trí = số của tôi − số đang phục vụ</code>. "Số đang phục vụ" là một file JSON vài byte,
            CDN cache 1 giây. {fmt(E.pollRps)} lượt hỏi/giây thành <b>~60 request/giây</b> về origin (mỗi POP 1 lần/giây).
          </p>
        </>
      ),
      code: cp('edge:'),
      log: log.net('GET /waiting-room → CDN HIT (60 KB) · GET /serving.json → HIT (ttl 1s)'),
    },
    () => {
      s.phase = 3;
      s.view = 'arch';
      show('users', 'edge');
      s.hl = ['users', 'edge'];
      s.pills = { users: [{ text: '2.000.000', tone: 'app' }], edge: [{ text: 'HTML tĩnh, cache', tone: 'net' }, { text: 'serving.json 1s', tone: 'net' }] };
      go('edge', 'p-room', ['GET', '/waiting-room'], 'CDN HIT');
      met(['Người trong phòng chờ', k(E.users), 'app'], ['Request tới origin', '~60/s', 'ok'], ['CDN', `~${Math.round(E.cdnGbps)} Gbps`, 'net']);
      st('Chờ ở nơi rẻ nhất: CDN trả 99,99% request', 'ok');
    },
  );
  step(
    {
      title: fair === 'fifo' ? 'Hộp 2: queue phát số thứ tự theo giờ đến' : 'Hộp 2: queue ghi danh trước giờ mở, bốc thăm lúc 10:00',
      note: (
        <>
          <p>
            Vào hàng là một lệnh Redis rất rẻ. Số thứ tự được edge ghi vào <b>cookie có chữ ký</b>, nên kể cả khi Redis mất dữ liệu, người dùng vẫn giữ
            số của mình.
          </p>
          {fair === 'fifo' ? (
            <p>
              Bạn đang chọn <b>FIFO</b>: <code>INCR q:seq</code>, ai tới trước số nhỏ hơn. Đơn giản, dễ giải thích, nhưng thưởng cho người có mạng
              nhanh và cho bot (xem phần Đi sâu).
            </p>
          ) : (
            <p>
              Bạn đang chọn <b>bốc thăm</b>: ai vào từ 9:45 tới 10:00 chỉ được <b>ghi danh</b> (<code>ZADD q:pre</code> với điểm ngẫu nhiên). Đúng
              10:00 xếp hạng theo điểm đó. Ai tới sau 10:00 thì xếp FIFO phía sau. Không ai được lợi vì bấm sớm hơn 50 ms.
            </p>
          )}
        </>
      ),
      code: fair === 'fifo' ? 'admission:@join,@fifo' : 'admission:@join,@random',
      log: log.app(fair === 'fifo' ? 'INCR q:seq → 184233' : 'ZADD q:pre NX 0.7313 u:8812 → rank lúc T0'),
    },
    () => {
      show('queue');
      s.hl = ['edge', 'queue'];
      s.pills.queue = [{ text: fair === 'fifo' ? 'INCR q:seq' : 'ZADD q:pre (rand)', tone: 'dns' }];
      go('queue', 'p-join', ['POST', '/queue/join'], fair === 'fifo' ? 'số #184.233' : 'ghi danh, chờ bốc thăm');
      met(['Người trong phòng chờ', k(E.users), 'app'], ['Vào hàng', `${fmt(E.joinRps)}/s`, 'dns'], ['Request tới origin', `~${fmt(E.joinRps)}/s (Redis)`, 'dns']);
      st('Số thứ tự nằm trong cookie đã ký: Redis chết cũng không mất lượt', 'app');
    },
  );
  step(
    {
      title: `Hộp 3: admission mở cửa ${Math.round(E.admitRate)} người/giây (leaky bucket có phản hồi)`,
      note: (
        <>
          <p>
            Một tiến trình <b>admission</b> (chỉ một leader, giữ lease trong etcd) chạy mỗi giây: đếm số token còn hạn (người đang mua), lấy{' '}
            <code>chỗ trống = 20.000 − đang mua</code>, giới hạn bởi tốc độ tối đa, rồi tăng <code>q:serving</code>.
          </p>
          <p>
            Đây là <b>leaky bucket</b>: nước (người) chảy ra đều đặn dù đổ vào ồ ạt. Có phản hồi: nếu người mua chậm (thanh toán lỗi), số đang mua
            cao, cửa tự hẹp lại. Không cần đoán trước {Math.round(E.admitRate)}/s; hệ thống tự tìm ra.
          </p>
        </>
      ),
      code: 'admission:@leak',
      log: log.app(`tick: active=19,889 room=111 → INCRBY q:serving 111`),
    },
    () => {
      show('admit');
      s.hl = ['queue', 'admit'];
      s.pills.admit = [{ text: `+${Math.round(E.admitRate)} người/s`, tone: 'kernel' }];
      go('admit', 'p-tick', ['tick', 'serving += 111']);
      met(['Người trong phòng chờ', k(E.users - 3000), 'app'], ['Đang phục vụ tới', '#3.000', 'kernel'], ['Người mua đang hoạt động', '19.889 / 20.000', 'ok']);
      st('Backend quyết định nhịp vào, không phải người dùng', 'ok');
    },
  );
  step(
    {
      title: 'Token ký HMAC: edge tự kiểm, không cần hỏi origin',
      note: (
        <>
          <p>
            Tới lượt, người dùng gọi <code>/queue/admit</code> một lần và nhận <b>admission token</b>: <code>event.uid.exp.jti.mac</code>, hạn 10
            phút. Từ đó mọi request vào trang mua đều kèm token.
          </p>
          <p>
            Edge kiểm chữ ký HMAC, hạn dùng (cho lệch đồng hồ 5 giây) và token có đúng của user đang đăng nhập không. Không gọi DB, không gọi origin:{' '}
            <b>stateless</b>. Ai không có token hợp lệ bị đẩy về phòng chờ ngay ở edge.
          </p>
        </>
      ),
      code: 'admission:@sign,@verify',
      log: [log.app('admit u:8812 → token exp=10:14:05 jti=7f3c…'), log.net('edge: HMAC ok, uid ok, exp ok → pass')],
    },
    () => {
      s.hl = ['admit', 'edge', 'users'];
      s.pills.edge = [{ text: 'HTML tĩnh, cache', tone: 'net' }, { text: 'kiểm token HMAC', tone: 'ok' }];
      go('users', 'p-tok', [{ text: 'token', tone: 'ok' }, 'exp 10 min'], 'event.uid.exp.jti.mac');
      st('Người không có token không bao giờ chạm Booking API', 'ok');
    },
  );
  step(
    {
      title:
        inv === 'global'
          ? 'Hộp 4: Booking API và một counter cho cả sự kiện'
          : inv === 'redis'
            ? 'Hộp 4: Booking API và kho trong Redis cluster'
            : 'Hộp 4: Booking API và kho chia theo khu, mỗi khu một shard',
      note: (
        <>
          <p>
            Booking API stateless, {E.pods} pod chia trên 3 AZ. Chỉ {fmt(E.capacity)} người có token nên tải nhỏ và đoán được.
          </p>
          {inv === 'global' ? (
            <p>
              Bạn đang chọn <b>một counter cho cả sự kiện</b>: mọi lượt giữ ghế đều trừ cùng một dòng <code>event_stock</code>. Đơn giản, nhưng mọi
              transaction xếp hàng sau một row lock.
            </p>
          ) : inv === 'redis' ? (
            <p>
              Bạn đang chọn <b>Redis cluster</b>: mỗi khu một key counter (hash tag <code>{'{A1}'}</code> để cùng slot), giữ ghế bằng Lua script nguyên
              tử, TTL 10 phút. DB chỉ ghi khi trả tiền.
            </p>
          ) : (
            <p>
              Bạn đang chọn <b>chia theo khu</b>: ghế và counter của khu A1, A2 ở shard s1, khu B ở s2… Mỗi khu có dòng counter riêng trong{' '}
              <code>section_stock</code>, nên 7 khu là 7 dòng khoá độc lập.
            </p>
          )}
        </>
      ),
      code: inv === 'section' ? 'admission:@shard,@counter' : inv === 'redis' ? 'admission:@shard' : 'admission:@counter',
      log: log.app(`inventory: ${INV_LABEL[inv]}`),
    },
    () => {
      show('api', 'inv');
      s.invOn = true;
      s.hl = ['edge', 'api', 'inv'];
      s.pills.api = [{ text: `${E.pods} pod · 3 AZ`, tone: 'app' }];
      go('api', 'p-map', [{ text: 'token', tone: 'ok' }, 'GET /seatmap']);
      met(
        ['Người mua đang hoạt động', '20.000', 'ok'],
        ['Request tới Booking API', `~${fmt(E.apiRps)}/s`, 'app'],
        ['Ghế còn', fmt(E.seats), 'kernel'],
      );
      st(inv === 'global' ? 'Một dòng counter cho 2.000 lượt/s: sẽ thấy vấn đề ở phần Đi sâu' : 'Mỗi khu là một đơn vị khoá riêng', inv === 'global' ? 'danger' : 'app');
    },
  );
  step(
    {
      title: 'Giữ ghế 10 phút: UPDATE … WHERE status = \'FREE\'',
      note: (
        <>
          <p>
            Giữ ghế là <b>compare-and-set</b> trên một dòng: <code>UPDATE seats SET status='HELD' … WHERE seat_no=… AND status='FREE'</code>. Hai người
            bấm cùng ghế: Postgres khoá dòng, người thứ hai chờ, thấy status đã là HELD, <b>0 dòng bị sửa</b>, trả "ghế vừa có người giữ".
          </p>
          <p>
            Counter của khu bị trừ trong <b>cùng transaction</b>; ghế đã có người thì rollback trả lại counter. Không có cách nào bán lố: ràng buộc nằm
            trong DB, không nằm trong code.
          </p>
        </>
      ),
      code: inv === 'redis' ? sq('Giữ ghế: chỉ thành công', "AND status = 'FREE';") : 'admission:@hold',
      log: [log.app('UPDATE seats … A1-07-12 status=FREE → 1 row'), log.app('UPDATE seats … A1-07-12 status=FREE → 0 rows (taken)')],
    },
    () => {
      s.hl = ['api', 'inv'];
      go('inv', 'p-hold', ['HOLD', 'A1-07-12'], 'held_until = 10:14');
      met(['Ghế còn', fmt(E.seats - 1), 'kernel'], ['Giữ ghế/giây', fmt(E.holdsPeak), 'app'], ['Bán lố', '0', 'ok']);
      st('Ràng buộc "không bán lố" nằm trong một câu UPDATE có điều kiện', 'ok');
    },
  );
  step(
    {
      title: 'Hộp 5: trả tiền qua Kafka, hết hạn thì nhả ghế',
      note: (
        <>
          <p>
            Trả tiền chậm (1–5 giây, phụ thuộc cổng thanh toán) nên tách khỏi luồng giữ ghế: API ghi đơn và đẩy sự kiện vào Kafka, payment service xử
            lý, thành công thì <code>HELD → SOLD</code> nếu <b>vẫn là của mình và chưa hết hạn</b>.
          </p>
          <p>
            Một job mỗi 5 giây nhả ghế HELD đã quá <code>held_until</code> và trả counter. Người bỏ giữa chừng không giam ghế quá 10 phút. Admission
            thấy số đang mua giảm thì mở cửa thêm.
          </p>
        </>
      ),
      code: sq('Trả tiền xong', 'WHERE st.section'),
      log: [log.app('kafka: order.created o:551 → payment'), log.ok('payment ok → SOLD'), log.app('sweeper: freed 37 seats')],
    },
    () => {
      show('pay');
      s.hl = ['api', 'pay', 'inv'];
      s.pills.pay = [{ text: 'HELD → SOLD', tone: 'ok' }, { text: 'quá hạn → FREE', tone: 'muted' }];
      go('pay', 'p-pay', ['order.created', 'o:551']);
      met(['Đơn đã trả', '1.204', 'ok'], ['Ghế nhả lại (hết hạn)', '37', 'muted'], ['Bán lố', '0', 'ok']);
      st('Thanh toán chậm không giữ kết nối DB của luồng giữ ghế', 'app');
    },
  );
  step(
    {
      title: 'Hộp 6: lá chắn bot ngay trước cửa vào hàng',
      note: (
        <>
          <p>
            Bot muốn hai thứ: vào hàng nhiều lần (nhiều số) và đứng đầu hàng. Ta chặn ở <b>trước</b> queue: bắt giải <b>proof-of-work</b> nhỏ
            (~1 giây CPU trên điện thoại), kiểm <b>vân tay thiết bị</b> và uy tín IP, và mỗi tài khoản đã xác thực OTP chỉ có <b>một</b> số.
          </p>
          <p>
            Lá chắn {bots ? <b>đang bật</b> : <b>đang tắt</b>} (đổi trong Inputs). Chi tiết ở phần Đi sâu 3.
          </p>
        </>
      ),
      code: cp('edge:'),
      log: bots ? log.ok('bot shield: PoW + fingerprint + 1 slot/account') : log.warn('bot shield: OFF'),
    },
    () => {
      show('bot');
      s.hl = ['users', 'bot', 'queue'];
      s.pills.bot = bots ? [{ text: 'PoW · OTP', tone: 'ok' }, { text: 'chặn 99% bot', tone: 'ok' }] : [{ text: 'TẮT', tone: 'danger' }];
      go('bot', 'p-pow', ['PoW', 'nonce=88213']);
      met(
        ['Phiên bot vào được hàng', fmt(fs.botS), bots ? 'ok' : 'danger'],
        ['Người thật bị hỏi captcha', bots ? '~0,5%' : '0', 'muted'],
        ['Đang phục vụ tới', '#3.111', 'kernel'],
      );
      st('Kiến trúc đủ 6 hộp. Giờ đi sâu vào 3 chỗ khó', 'ok');
    },
  );

  /* ================= 5. Đi sâu ================= */
  step(
    {
      title: 'Đi sâu 1: công bằng nghĩa là gì?',
      note: (
        <>
          <p>
            "Ai đến trước vào trước" nghe công bằng, nhưng lúc 10:00:00 có 30.000 người bấm trong cùng một giây. Ai đứng trước nhau được quyết định bởi
            <b> độ trễ mạng</b> (cáp quang gần POP: 10 ms; 4G ở tỉnh: 150 ms) và bởi <b>bot</b> bắn request đúng 10:00:00.000.
          </p>
          <p>
            Cách khác: mở phòng chờ từ 9:45, ai vào trong 15 phút đó đều có <b>cơ hội như nhau</b> (bốc thăm). Đang chọn: <b>{FAIR_LABEL[fair]}</b>.
          </p>
        </>
      ),
      code: fair === 'fifo' ? 'admission:@fifo' : 'admission:@random',
      log: log.app(`fairness = ${fair}`),
    },
    () => {
      s.phase = 4;
      s.view = 'fair';
      s.dive = 0;
      st('Công bằng là một lựa chọn sản phẩm, phải nói rõ với người phỏng vấn', 'app');
    },
  );
  step(
    {
      title: `Ai chiếm 20.000 suất đầu? Bot: ${(fs.share * 100).toFixed(1)}%`,
      note: (
        <>
          <p>
            Mô hình đơn giản: {k(fs.humansEarly)} người thật bấm trong 0,2 giây đầu, {fmt(fs.botS)} phiên bot {bots ? 'lọt qua lá chắn' : '(không có lá chắn)'}{' '}
            đều bấm trong 0,2 giây đó.
          </p>
          <p>
            {fair === 'fifo' ? (
              <>
                Với FIFO, bot chiếm <b>{(fs.fifo * 100).toFixed(1)}%</b> suất đầu.{' '}
                {bots ? 'Lá chắn giúp nhiều, nhưng giữa người thật thì người mạng nhanh vẫn luôn thắng.' : 'Gần như toàn bộ vé đẹp vào tay phe vé chợ đen.'}
              </>
            ) : (
              <>
                Với bốc thăm, bot chỉ chiếm đúng tỷ lệ của chúng trong số người ghi danh: <b>{(fs.rnd * 100).toFixed(1)}%</b>. Bấm nhanh không còn lợi
                thế; muốn nhiều suất thì phải có nhiều tài khoản thật, và đó là việc của lá chắn bot.
              </>
            )}
          </p>
        </>
      ),
      log: log.app(`bot share of first 20k: fifo=${(fs.fifo * 100).toFixed(1)}% random=${(fs.rnd * 100).toFixed(1)}%`),
    },
    () => {
      s.dive = 1;
      st(
        fair === 'random' ? 'Bốc thăm + lá chắn bot: tốc độ mạng không còn quyết định ai được vé' : 'FIFO: tốc độ mạng và bot quyết định thứ tự',
        fair === 'random' ? 'ok' : 'danger',
      );
    },
  );
  const ld = loads(inv, false);
  const worst = ld.reduce((a, b) => (b.rps / b.cap > a.rps / a.cap ? b : a));
  step(
    {
      title: `Đi sâu 2: kho ghế · ${INV_LABEL[inv]}`,
      note: (
        <>
          {inv === 'global' && (
            <p>
              Mọi lượt giữ ghế trừ <b>một dòng</b>. Row lock giữ ~2 ms mỗi transaction → tối đa ~{E.partCap} lượt/giây cho <b>cả sân</b>. Nhu cầu là{' '}
              {fmt(E.holdsPeak)}/s: hàng chờ lock dài ra vô hạn, p99 lên hàng chục giây, connection pool cạn.
            </p>
          )}
          {inv === 'section' && (
            <p>
              Mỗi khu một dòng counter, các khu ở các shard khác nhau. 7 khu × ~{E.partCap}/s ≈ {fmt(7 * E.partCap)} lượt/s tổng. Nhưng tải không đều:
              khu A1 nhận {fmt(E.hotRps)}/s, vượt sức một dòng. Các khu khác dưới 60%.
            </p>
          )}
          {inv === 'redis' && (
            <p>
              Counter và giữ ghế trong Redis: một Lua script <code>DECR</code> counter + <code>SET seat NX PX 600000</code>, nguyên tử. Một shard Redis
              chạy ~{k(REDIS_CAP)} script/giây, thừa sức. Cái giá: Redis failover có thể mất vài trăm ms ghi gần nhất (replication bất đồng bộ), nên DB
              vẫn phải có <code>UNIQUE (event_id, seat_no)</code> trên bảng vé khi trả tiền.
            </p>
          )}
          <p>
            Partition nóng nhất: <b>{worst.id}</b> ở {Math.round((worst.rps / worst.cap) * 100)}% sức chịu.
          </p>
        </>
      ),
      code: inv === 'redis' ? 'admission:@shard' : sq('CREATE TABLE section_stock', "('A2', 0, 4000)"),
      log: log.app(`hottest partition ${worst.id}: ${fmt(worst.rps)}/s vs cap ${fmt(worst.cap)}/s`),
    },
    () => {
      s.view = 'invd';
      s.dive = 0;
      st(
        worst.rps > worst.cap ? `Partition ${worst.id} quá tải ${Math.round((worst.rps / worst.cap) * 100)}%` : 'Mọi partition dưới sức chịu',
        worst.rps > worst.cap ? 'danger' : 'ok',
      );
    },
  );
  step(
    {
      title: 'So sánh ba cách chia kho bằng số',
      note: (
        <>
          <p>
            Thông lượng giữ ghế tối đa của cả hệ thống bị chặn bởi partition nóng nhất: <code>max = sức một partition / tỷ lệ tải của nó</code>. Một
            counter: {E.partCap}/s. Theo khu: {E.partCap} / 30% ≈ {fmt(E.partCap / E.hotShare)}/s (khu A1 quyết định). Redis: {k(REDIS_CAP / E.hotShare)}
            /s.
          </p>
          <p>
            Lựa chọn thực tế: <b>chia theo khu trên Postgres</b>, khu nóng chia thêm bucket. Vẫn giữ ACID, đủ nhanh cho {fmt(E.holdsPeak)}/s. Redis chỉ
            đáng khi cần hàng chục nghìn lượt/giây và chấp nhận đối soát với DB.
          </p>
        </>
      ),
      log: log.app(`max holds/s: global=${E.partCap} section=${fmt(E.partCap / E.hotShare)} redis=${k(REDIS_CAP / E.hotShare)}`),
    },
    () => {
      s.dive = 1;
      st('Thông lượng bị chặn bởi partition nóng nhất, không bởi tổng số máy', 'app');
    },
  );
  step(
    {
      title: bots ? 'Đi sâu 3: chống bot nhiều lớp, mỗi lớp lọc một kiểu' : 'Đi sâu 3: không có lá chắn bot thì sao?',
      note: (
        <>
          <p>
            Không lớp nào chặn được hết bot. Mỗi lớp làm bot <b>đắt hơn</b>: proof-of-work buộc 200.000 phiên bot đốt ~55 giờ CPU trong một phút; vân
            tay thiết bị và uy tín IP lọc trình duyệt headless và proxy rẻ; OTP điện thoại giới hạn mỗi người <b>một số</b>; giới hạn{' '}
            <b>4 vé/tài khoản</b> và gom theo thẻ/địa chỉ giới hạn lượng vé mỗi nhóm.
          </p>
          <p>
            Lá chắn {bots ? 'đang bật' : 'đang tắt'}: {fmt(fs.botS)} phiên bot vào được hàng. Giá phải trả: ~0,5% người thật bị hỏi captcha, điện thoại
            cũ chờ PoW lâu hơn 1–2 giây.
          </p>
        </>
      ),
      code: cp('edge:'),
      log: bots ? log.ok(`bots in queue: ${fmt(fs.botS)} / 200,000`) : log.warn('bots in queue: 200,000 / 200,000'),
    },
    () => {
      s.view = 'botd';
      st(bots ? 'Bot không bị chặn hết, chỉ bị làm cho đắt' : 'Không lá chắn: bot có 200.000 phiên trong hàng', bots ? 'ok' : 'danger');
    },
  );
  step(
    {
      title: 'Giảm cấp có chủ đích khi quá tải',
      note: (
        <>
          <p>
            Khi p99 giữ ghế vượt 300 ms, ta <b>chủ động tắt bớt</b> thay vì để cả hệ thống chậm: tắt gợi ý sự kiện khác; sơ đồ ghế chuyển sang{' '}
            <b>chỉ đọc</b> từ cache 2 giây (có thể hơi cũ); khu nóng chuyển sang <b>"chọn giúp tôi ghế tốt nhất"</b> thay vì bấm từng ghế (bớt tranh
            chấp cùng một ghế); admission giảm nhịp.
          </p>
          <p>Mỗi công tắc là một feature flag đã diễn tập trước. Không ai sửa code lúc 10:01.</p>
        </>
      ),
      code: cp('edge:'),
      log: [log.warn('p99 hold 340ms > 300ms'), log.app('flags: recommendations=off seatmap=cached best_available[A1]=on')],
    },
    () => {
      s.view = 'arch';
      s.hl = ['api', 'edge'];
      s.pills.api = [{ text: 'gợi ý: TẮT', tone: 'muted' }, { text: 'A1: chọn giúp', tone: 'kernel' }];
      s.pills.edge = [{ text: 'HTML tĩnh, cache', tone: 'net' }, { text: 'sơ đồ ghế cache 2s', tone: 'net' }];
      met(['p99 giữ ghế', '340 → 180 ms', 'ok'], ['Request tới Booking API', `~${fmt(E.apiRps * 0.7)}/s`, 'app'], ['Bán lố', '0', 'ok']);
      st('Tắt thứ phụ để giữ thứ chính: giữ ghế và trả tiền', 'ok');
    },
  );

  /* ================= 6. Sự cố ================= */
  const resetPills = () => {
    s.pills = {
      users: [{ text: '2.000.000', tone: 'app' }],
      edge: [{ text: 'HTML tĩnh, cache', tone: 'net' }, { text: 'kiểm token HMAC', tone: 'ok' }],
      queue: [{ text: fair === 'fifo' ? 'INCR q:seq' : 'ZADD q:pre (rand)', tone: 'dns' }],
      admit: [{ text: `+${Math.round(E.admitRate)} người/s`, tone: 'kernel' }],
      api: [{ text: `${E.pods} pod · 3 AZ`, tone: 'app' }],
      pay: [{ text: 'HELD → SOLD', tone: 'ok' }],
      bot: bots ? [{ text: 'PoW · OTP', tone: 'ok' }] : [{ text: 'TẮT', tone: 'danger' }],
    };
  };
  if (incident === 'none') {
    step(
      {
        title: 'Sự cố: chọn một kịch bản trong Inputs',
        note: (
          <>
            <p>
              Bài này có ba kịch bản lỗi: <b>khu nóng</b> (hot partition), <b>token bị chia sẻ</b> (replay), và <b>queue chết</b> giữa đợt mở bán. Chọn
              trong Inputs → "Sự cố" để xem từng bước.
            </p>
            <p>Mỗi kịch bản trả lời một câu người phỏng vấn hay hỏi: "nếu X chết thì sao?".</p>
          </>
        ),
        log: log.app('incident = none'),
      },
      () => {
        s.phase = 5;
        resetPills();
        st('Hệ thống ổn định. Thử bật một sự cố', 'muted');
      },
    );
  }
  if (incident === 'hot') {
    const before = loads(inv, false).find((x) => x.id === 'A1' || x.id === 'cả sự kiện')!;
    step(
      {
        title: `Sự cố: khu A1 nóng, ${fmt(E.hotRps)} lượt/giây`,
        note: (
          <>
            <p>
              10:00:40. Danh sách ghế A1 lan trên mạng xã hội, ai vào cũng bấm A1. Dòng counter A1 nhận {fmt(before.id === 'A1' ? E.hotRps : E.holdsPeak)}
              /s, sức chịu {fmt(before.cap)}/s.{' '}
              {inv === 'redis'
                ? 'Với Redis, shard chứa A1 vẫn dưới 2% CPU: sự cố này gần như không xảy ra. Điểm yếu của Redis nằm ở chỗ khác (failover mất ghi).'
                : 'Transaction xếp hàng chờ row lock, p99 giữ ghế khu A1 lên 2,4 giây, pool kết nối của shard s1 cạn dần.'}
            </p>
            <p>
              Nguy hiểm nhất: shard s1 còn chứa khu A2. <b>Khu nóng kéo chết hàng xóm</b> cùng shard.
            </p>
          </>
        ),
        log: [log.warn(`A1 holds ${fmt(E.hotRps)}/s, row lock wait p99 2.4s`), log.warn('shard s1 pool 95/100')],
      },
      () => {
        s.phase = 5;
        s.view = 'arch';
        resetPills();
        s.bad = inv === 'redis' ? [] : ['inv'];
        s.hl = ['inv'];
        met(['p99 giữ ghế A1', inv === 'redis' ? '4 ms' : '2.400 ms', inv === 'redis' ? 'ok' : 'danger'], ['p99 giữ ghế khu khác', '35 ms', 'ok'], ['Pool shard s1', inv === 'redis' ? '12/100' : '95/100', inv === 'redis' ? 'ok' : 'danger']);
        st(inv === 'redis' ? 'Redis chịu được khu nóng' : 'Một dòng nóng kéo chậm cả shard', inv === 'redis' ? 'ok' : 'danger');
      },
    );
    step(
      {
        title: 'Chẩn đoán: một partition, không phải cả hệ thống',
        note: (
          <>
            <p>
              Dashboard theo <b>từng khu</b> (không phải trung bình toàn hệ thống) cho thấy: chỉ A1 đỏ. Trung bình p99 toàn hệ thống trông "ổn", đây là lý
              do phải có metric theo partition.
            </p>
            <p>
              Giảm nhẹ ngay: bật <b>"chọn giúp tôi"</b> cho A1 (bớt tranh cùng ghế), và edge trả 429 có <code>Retry-After</code> cho A1 thay vì để
              request treo. Không giảm nhịp admission của cả sân vì các khu khác vẫn khoẻ.
            </p>
          </>
        ),
        code: cp('hold:', 'inventory:'),
        log: [log.app('metric: hold_latency_p99{section="A1"} = 2.4s, others < 50ms'), log.app('flag best_available[A1]=on')],
      },
      () => {
        s.hl = ['inv', 'api'];
        s.pills.api = [{ text: 'A1: chọn giúp', tone: 'kernel' }, { text: 'A1: 429 + Retry', tone: 'danger' }];
        st('Chặn ảnh hưởng trong một khu, không phạt cả sân', 'app');
      },
    );
    step(
      {
        title: 'Sửa gốc: chia counter A1 thành 4 bucket',
        note: (
          <>
            <p>
              Thay một dòng <code>(A1, 0, 4000)</code> bằng bốn dòng <code>(A1, 0..3, 1000)</code>. Mỗi lượt giữ chọn ngẫu nhiên một bucket; bucket rỗng
              thì thử bucket khác. Sức chịu A1 thành 4 × {E.partCap} = {fmt(4 * E.partCap)}/s. Tổng số ghế còn = tổng 4 bucket.
            </p>
            <p>
              Đây là kỹ thuật <b>chia nhỏ khoá nóng</b> (giống counter shard trong DynamoDB). Đánh đổi: đọc "còn bao nhiêu" phải cộng nhiều dòng, và khi
              gần hết vé có thể báo hết ở bucket này trong khi bucket khác còn vài ghế. Chuẩn bị sẵn từ trước, vì đổi schema lúc 10:01 là quá muộn.
            </p>
          </>
        ),
        code: sq('Counter từng khu', "('A1', 0, 1000)"),
        log: log.ok(`A1: 4 buckets → cap ${fmt(4 * E.partCap)}/s, p99 2.4s → 40ms`),
      },
      () => {
        s.split = true;
        s.bad = [];
        s.hl = ['inv'];
        met(['p99 giữ ghế A1', inv === 'redis' ? '4 ms' : '40 ms', 'ok'], ['Pool shard s1', '22/100', 'ok'], ['Bán lố', '0', 'ok']);
        st('Khoá nóng → chia thành nhiều khoá. Chuẩn bị từ trước, không sửa lúc cháy', 'ok');
      },
    );
  }
  if (incident === 'replay') {
    step(
      {
        title: 'Sự cố: một token bị chia sẻ cho 300 máy',
        note: (
          <>
            <p>
              10:01. Một người được vào, copy token và cookie dán vào nhóm chat "săn vé". 300 máy khác cùng dùng một token để vượt phòng chờ. Chữ ký HMAC{' '}
              <b>vẫn hợp lệ</b>: token là thật, chỉ có người dùng là sai.
            </p>
            <p>Nếu edge chỉ kiểm chữ ký, 300 người vừa nhảy qua 2 triệu người đang xếp hàng.</p>
          </>
        ),
        log: log.warn('jti=7f3c… seen from 300 devices in 20s'),
      },
      () => {
        s.phase = 5;
        s.view = 'arch';
        resetPills();
        s.bad = ['edge'];
        s.hl = ['users', 'edge'];
        go('edge', 'p-replay', [{ text: 'token 7f3c', tone: 'danger' }, '× 300 máy']);
        met(['Máy dùng token 7f3c…', '300', 'danger'], ['Chữ ký HMAC', 'hợp lệ', 'muted'], ['Người xếp hàng bị vượt', k(E.users), 'danger']);
        st('Chữ ký đúng không có nghĩa là người dùng đúng', 'danger');
      },
    );
    step(
      {
        title: 'Gateway: token gắn với tài khoản và máy đầu tiên dùng nó',
        note: (
          <>
            <p>
              Hai lớp kiểm thêm: (1) <code>uid</code> trong token phải trùng user đang đăng nhập (300 người dùng tài khoản khác bị chặn ngay, không cần
              Redis). (2) Lần đầu token được dùng, edge ghi <code>SET tok:jti device NX EX 900</code>; máy khác dùng cùng jti → <b>từ chối</b>.
            </p>
            <p>
              Lệnh <code>SET … NX</code> là nguyên tử, nên dù 300 máy gửi cùng mili giây, chỉ một máy thắng. 299 máy bị đưa về cuối phòng chờ.
            </p>
          </>
        ),
        code: 'admission:@verify,@replay',
        log: [log.ok('tok:7f3c… NX → OK (device d-01)'), log.warn('tok:7f3c… exists, device d-77 ≠ d-01 → 403 replay ×299')],
      },
      () => {
        s.bad = [];
        s.hl = ['edge'];
        s.pills.edge = [{ text: 'uid khớp session', tone: 'ok' }, { text: 'jti → 1 máy', tone: 'ok' }];
        go('edge', 'p-replay', [{ text: 'token 7f3c', tone: 'danger' }, '403 ×299']);
        met(['Máy dùng token 7f3c…', '1', 'ok'], ['Bị từ chối', '299', 'ok'], ['Người xếp hàng bị vượt', '0', 'ok']);
        st('Token: ký để không giả được, gắn chủ để không mượn được', 'ok');
      },
    );
    step(
      {
        title: 'Thêm: hạn ngắn, lệch đồng hồ, và giới hạn theo tài khoản',
        note: (
          <>
            <p>
              Token chỉ sống 10 phút; edge cho lệch đồng hồ ±5 giây (máy edge chạy NTP, nhưng <b>clock skew</b> vẫn có). Nếu skew lớn hơn, người dùng
              thấy token "hết hạn" sớm: đó là lý do <code>exp</code> do server cấp, không do client gửi.
            </p>
            <p>
              Lưới an toàn cuối cùng nằm ở DB: <b>4 vé/tài khoản</b> kiểm khi giữ ghế. Kể cả khi token bị lách, một tài khoản vẫn không gom được 300 vé.
            </p>
          </>
        ),
        code: cp('admission:', 'hold:'),
        log: log.app('token_ttl=10m leeway=5s max_tickets_per_account=4'),
      },
      () => {
        s.hl = ['edge', 'inv'];
        st('Nhiều lớp: chữ ký → chủ → máy → hạn mức tài khoản', 'ok');
      },
    );
  }
  if (incident === 'queue') {
    step(
      {
        title: 'Sự cố: Redis primary của queue chết lúc 10:00:40',
        note: (
          <>
            <p>
              Node primary của queue mất. Lệnh <code>INCR q:seq</code> và <code>INCRBY q:serving</code> lỗi trong ~15 giây chờ replica được bầu làm
              primary. Một số lệnh đã ghi vào primary cũ nhưng <b>chưa kịp sao chép</b> (replication bất đồng bộ) sẽ mất.
            </p>
            <p>Câu hỏi thiết kế: lúc queue chết, cửa vào nên <b>mở toang</b> hay <b>đóng lại</b>?</p>
          </>
        ),
        log: [log.warn('redis q-primary: connection refused'), log.warn('sentinel: failover started')],
      },
      () => {
        s.phase = 5;
        s.view = 'arch';
        resetPills();
        s.bad = ['queue', 'admit'];
        s.hl = ['queue'];
        s.pills.queue = [{ text: 'primary chết', tone: 'danger' }];
        met(['Queue', 'đang failover', 'danger'], ['Đang phục vụ tới', '#4.440 (đứng yên)', 'danger'], ['Người trong phòng chờ', k(E.users - 4440), 'app']);
        st('Queue mất 15 giây. Mở cửa hay đóng cửa?', 'danger');
      },
    );
    step(
      {
        title: 'Fail closed: phòng chờ vẫn đứng, chỉ tạm dừng mở cửa',
        note: (
          <>
            <p>
              <b>Fail open</b> (queue chết thì cho mọi người vào) nghĩa là 2 triệu người lao vào Booking API: lặp lại đúng thảm hoạ của bản ngây thơ. Vì
              vậy ta <b>fail closed</b>: admission ngừng tăng <code>q:serving</code>, người đã có token vẫn mua bình thường.
            </p>
            <p>
              Phòng chờ là trang tĩnh trên CDN, <code>serving.json</code> cũ vẫn được cache: người dùng chỉ thấy số đứng yên 15 giây. Số thứ tự của họ
              nằm trong <b>cookie có chữ ký</b>, không mất.
            </p>
          </>
        ),
        code: 'admission:@leak',
        log: [log.app('admission: redis error → skip tick (fail closed)'), log.net('CDN: serving.json stale-while-revalidate')],
      },
      () => {
        s.hl = ['edge', 'admit', 'api'];
        s.pills.admit = [{ text: 'tạm dừng', tone: 'danger' }];
        s.pills.api = [{ text: 'người có token: OK', tone: 'ok' }];
        met(['Người mua đang hoạt động', '19.700 (vẫn mua)', 'ok'], ['Đang phục vụ tới', '#4.440 (đứng yên)', 'danger'], ['Lỗi thấy được', 'không', 'ok']);
        st('Chết queue = chậm 15 giây, không phải sập', 'ok');
      },
    );
    step(
      {
        title: 'Failover xong: mở cửa lại theo nhịp cũ, không mở bù',
        note: (
          <>
            <p>
              Replica lên làm primary. Admission chạy lại, nhưng <b>không mở bù</b> 15 giây bị lỡ (sẽ là 1.665 người cùng lúc). Nó vẫn chỉ lấp chỗ trống
              tới 20.000 như cũ. Vài số <code>q:seq</code> có thể bị cấp trùng do mất ghi; vì số nằm trong cookie kèm uid, hai người trùng số vẫn phân
              biệt được, chỉ là cùng được vào một lượt.
            </p>
            <p>
              Bài học: thành phần nào cũng chết được; câu hỏi là nó chết thì <b>hỏng theo hướng nào</b>. Ở đây hỏng theo hướng chậm, không theo hướng sập
              hay bán lố.
            </p>
          </>
        ),
        code: 'admission:@leak,@join',
        log: log.ok('redis failover done (15s), admission resumed at λ≈111/s'),
      },
      () => {
        s.bad = [];
        s.hl = ['queue', 'admit'];
        s.pills.queue = [{ text: 'primary mới', tone: 'ok' }];
        s.pills.admit = [{ text: `+${Math.round(E.admitRate)} người/s`, tone: 'kernel' }];
        met(['Queue', 'đã phục hồi', 'ok'], ['Đang phục vụ tới', '#4.551', 'kernel'], ['Người mua đang hoạt động', '19.889 / 20.000', 'ok']);
        st('Hỏng theo hướng an toàn: chậm lại, không ùa vào', 'ok');
      },
    );
  }

  /* ================= 7. Chi phí ================= */
  step(
    {
      title: `Chi phí một đợt mở bán: ~${usd(E.costTotal)}`,
      note: (
        <>
          <p>
            Tính cho 2 giờ (làm nóng trước 1 giờ + mở bán). Phần lớn là CDN và edge, vì đó là nơi 2 triệu người đứng chờ. Backend nhỏ vì chỉ phục vụ
            20.000 người.
          </p>
          <p>
            So với scale origin cho {fmt(E.stormRps)} req/s: ~{fmt(E.naivePods)} pod (~{usd(E.costNaive)}) mà DB vẫn sập. Tiền không phải vấn đề; chi phí
            thật là <b>load test 2 triệu người ảo</b> và đội trực.
          </p>
        </>
      ),
      log: log.app(`cost/sale ≈ ${usd(E.costTotal)} (CDN ${usd(E.costCdn)}, edge ${usd(E.costEdge)}, DB ${usd(E.costDb)})`),
    },
    () => {
      s.phase = 6;
      s.view = 'cost';
      s.cost = 0;
      st('Chặn ở cửa rẻ hơn mở rộng phía sau hàng chục lần', 'ok');
    },
  );
  step(
    {
      title: 'Bảng đánh đổi: mỗi lựa chọn đổi lấy gì',
      note: (
        <>
          <p>
            Mỗi quyết định trong bài có giá. Phòng chờ làm trải nghiệm chậm hơn cho người may mắn. Bốc thăm khó giải thích hơn FIFO. Chia kho làm phép
            "còn bao nhiêu" phức tạp hơn. Fail closed nghĩa là có lúc không ai được vào.
          </p>
          <p>Khi phỏng vấn, nói ra cái giá trước khi người phỏng vấn hỏi.</p>
        </>
      ),
      log: log.app('trade-offs: queue vs latency, random vs FIFO, partition vs simplicity, fail closed vs open'),
    },
    () => {
      s.cost = 1;
    },
  );

  /* ================= 8. Phỏng vấn ================= */
  step(
    {
      title: 'Nếu phỏng vấn: 6 ý cần nói',
      note: (
        <>
          <p>
            Thứ tự trình bày: tách <b>chịu tải</b> (2 triệu) khỏi <b>bán đúng</b> (50.000 ghế) → phòng chờ ở CDN → admission có nhịp + token ký →
            kho chia theo khu, giữ ghế TTL → chống bot, công bằng → sự cố và giảm cấp.
          </p>
          <p>Mỗi ý kèm một con số đã ước lượng. Con số làm thiết kế đáng tin hơn mọi tên công nghệ.</p>
        </>
      ),
      log: log.app('talking points ready'),
    },
    () => {
      s.phase = 7;
      s.view = 'talk';
      s.talk = 6;
      st('Con số + đánh đổi + sự cố = câu trả lời Senior', 'ok');
    },
  );
  step(
    {
      title: 'Tổng kết: thử đổi Inputs',
      note: (
        <>
          <p>
            Bạn vừa xem: <b>{FAIR_LABEL[fair]}</b>, kho <b>{INV_LABEL[inv]}</b>, lá chắn bot <b>{bots ? 'bật' : 'tắt'}</b>, sự cố{' '}
            <b>{incident === 'none' ? 'không có' : incident === 'hot' ? 'khu nóng' : incident === 'replay' ? 'token bị chia sẻ' : 'queue chết'}</b>.
          </p>
          <p>
            Thử: FIFO + tắt lá chắn để thấy bot chiếm vé; kho "một counter" để thấy cổ chai; sự cố "queue chết" để thấy vì sao fail closed.
          </p>
        </>
      ),
      log: log.ok('done'),
    },
    () => {
      s.view = 'arch';
      resetPills();
      s.bad = [];
      s.hl = ['edge', 'admit', 'inv'];
      met(['Ghế đã bán', fmt(E.seats), 'ok'], ['Bán lố', '0', 'ok'], ['Thời gian hết vé', `~${E.soldOutMin.toFixed(1)} phút`, 'app']);
      st('2 triệu người chờ ở CDN, 20.000 người mua, 50.000 ghế, 0 bán lố', 'ok');
    },
  );

  return r.frames;
}

/* ================= Hiển thị ================= */

const G: Record<N, [number, number, number, number]> = {
  users: [10, 150, 110, 110],
  edge: [130, 60, 150, 130],
  queue: [130, 210, 150, 110],
  bot: [130, 340, 150, 110],
  api: [295, 60, 140, 130],
  admit: [295, 210, 140, 110],
  inv: [450, 60, 165, 260],
  pay: [450, 340, 165, 110],
};
const AT: Record<N, [number, number]> = {
  users: [65, 290],
  edge: [205, 196],
  queue: [205, 326],
  bot: [205, 335],
  api: [365, 196],
  admit: [365, 326],
  inv: [532, 330],
  pay: [532, 335],
};
const WIRES: [N, N, [number, number], [number, number], Tone][] = [
  ['users', 'edge', [120, 175], [130, 150], 'app'],
  ['users', 'bot', [120, 240], [130, 370], 'app'],
  ['bot', 'queue', [205, 340], [205, 320], 'dns'],
  ['edge', 'queue', [205, 190], [205, 210], 'dns'],
  ['queue', 'admit', [280, 265], [295, 265], 'kernel'],
  ['admit', 'edge', [310, 210], [280, 182], 'kernel'],
  ['edge', 'api', [280, 110], [295, 110], 'app'],
  ['api', 'inv', [435, 110], [450, 110], 'app'],
  ['inv', 'pay', [532, 320], [532, 340], 'ok'],
];

function clampX(x: number, layers: PacketLayer[], caption?: string) {
  const w = Math.max(layers.reduce((a, l) => a + textWidth(typeof l === 'string' ? l : l.text) + 12, 0) + 6, caption ? textWidth(caption) + 12 : 0);
  return Math.min(Math.max(x, w / 2 + 6), 954 - w / 2);
}

const card = (tone: Tone, on = true): CSSProperties => ({
  border: `${on ? 2 : 1.5}px solid var(--c-${tone})`,
  borderRadius: 12,
  padding: '6px 12px',
  background: 'var(--panel)',
  opacity: on ? 1 : 0.35,
});
const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11.5 };
const th: CSSProperties = { textAlign: 'left', padding: '3px 7px', color: 'var(--muted)', fontWeight: 400 };
const td: CSSProperties = { padding: '4px 7px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };

function PhaseBar({ phase }: { phase: number }) {
  return (
    <Html x={10} y={6} w={940} h={36}>
      <div style={{ display: 'flex', gap: 5, alignItems: 'center', whiteSpace: 'nowrap' }}>
        {PHASES.map((ph, i) => {
          const done = i < phase;
          const now = i === phase;
          return (
            <span
              key={ph}
              style={{
                padding: '2px 8px',
                borderRadius: 999,
                fontSize: 13.5,
                border: `1.5px solid ${now ? 'var(--c-dns)' : done ? 'var(--c-ok)' : 'var(--line-2)'}`,
                background: now ? 'var(--c-dns)' : 'transparent',
                color: now ? 'var(--bg)' : done ? 'var(--c-ok)' : 'var(--muted)',
              }}
            >
              {done ? '✓ ' : ''}
              {i + 1}. {ph}
            </span>
          );
        })}
      </div>
    </Html>
  );
}

function ReqView({ req }: { req: number }) {
  const ul: CSSProperties = { margin: '4px 0 0', paddingLeft: 18 };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={card('dns')}>
          <b>Đề bài:</b> "Thiết kế hệ thống mở bán vé cho concert 50.000 ghế. Khoảng 2 triệu người vào trong phút đầu. Backend chịu được 20.000
          người mua cùng lúc. Không được bán lố, không được sập, phải công bằng."
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.15fr 0.8fr', gap: 10 }}>
          <div style={card('app', req >= 1)}>
            <b>Chức năng</b>
            <ul style={ul}>
              <li>Phòng chờ + số thứ tự</li>
              <li>Tới lượt → vào trang mua</li>
              <li>Xem sơ đồ ghế theo khu</li>
              <li>Giữ ghế 10 phút, trả tiền</li>
              <li>Tối đa 4 vé / tài khoản</li>
            </ul>
          </div>
          <div style={card('kernel', req >= 2)}>
            <b>Phi chức năng (SLO)</b>
            <ul style={ul}>
              <li>Bán lố = 0 (cứng)</li>
              <li>Phòng chờ sẵn sàng 99,99%</li>
              <li>Giữ ghế p99 &lt; 300 ms</li>
              <li>Thứ tự không phụ thuộc mạng/bot</li>
              <li>Báo "hết vé" trong vài phút</li>
            </ul>
          </div>
          <div style={card('muted', req >= 1)}>
            <b>Ngoài phạm vi</b>
            <ul style={ul}>
              <li>Bán lại vé</li>
              <li>In vé, check-in cổng</li>
              <li>Định giá động</li>
            </ul>
          </div>
        </div>
        <div style={{ ...card('ok', req >= 2), fontSize: 14 }}>
          <b>Nên hỏi lại:</b> bao nhiêu khu, khu nào hot? giữ ghế bao lâu? có cho chọn ghế hay chỉ "ghế tốt nhất"? ai được ưu tiên (thẻ hội viên)?
          bot đợt trước chiếm bao nhiêu? cổng thanh toán chịu bao nhiêu giao dịch/giây?
        </div>
      </div>
    </Html>
  );
}

function EstView({ n }: { n: number }) {
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ ...card('dns'), padding: '6px 10px' }}>
        <div style={{ marginBottom: 4 }}>
          <b>Giả định:</b> 2 triệu người / 60 s · hỏi vị trí mỗi 15 s · 50.000 ghế, 2,5 vé/đơn · 20.000 người mua cùng lúc, phiên 180 s
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 95 }}>Đại lượng</th>
              <th style={{ ...th, width: 235 }}>Phép tính</th>
              <th style={{ ...th, width: 190 }}>Kết quả</th>
              <th style={th}>→ Hệ quả thiết kế</th>
            </tr>
          </thead>
          <tbody>
            {EST_ROWS.map((row, i) => (
              <tr key={row.what} style={{ opacity: i < n ? 1 : 0.15 }}>
                <td style={td}>{row.what}</td>
                <td style={{ ...td, fontFamily: 'var(--mono)', fontSize: 12 }}>{row.calc}</td>
                <td style={{ ...td, fontWeight: 700 }}>{row.val}</td>
                <td style={td}>{row.so}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Html>
  );
}

function Bar({ label, v, max, tone, text }: { label: string; v: number; max: number; tone: Tone; text: string }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '108px 1fr', gap: 8, alignItems: 'center', margin: '3px 0' }}>
      <span style={{ fontSize: 13.5 }}>{label}</span>
      <div style={{ position: 'relative', height: 20, borderRadius: 6, background: 'var(--panel-2)' }}>
        <div style={{ width: `${Math.min(100, (v / max) * 100)}%`, height: '100%', borderRadius: 6, background: `var(--c-${tone})`, opacity: 0.75 }} />
        <span style={{ position: 'absolute', left: 6, top: 1, ...mono, fontWeight: 700 }}>{text}</span>
      </div>
    </div>
  );
}

function NaiveView({ n }: { n: number }) {
  const bad = n >= 1;
  const timeline: [string, string, Tone][] = [
    ['10:00:00', 'Mở bán. 2 triệu người bấm vào trang mua', 'app'],
    ['10:00:05', `${k(E.naiveRps)} req/s, p99 lên 30 s, pool DB cạn`, 'danger'],
    ['10:00:30', `F5 + retry: ${k(E.stormRps)} req/s, HPA cần 4 phút`, 'danger'],
    ['10:00:30', 'DB: hàng nghìn transaction chờ lock ghế A1', 'danger'],
    ['10:05', 'Đã sập 5 phút. Vẫn còn 48.000 ghế. Lên báo', 'danger'],
  ];
  const shownT = n === 0 ? 1 : n === 1 ? 2 : 5;
  return (
    <>
      <Wire from={[150, 140]} to={[180, 140]} tone={bad ? 'danger' : 'app'} arrow="end" active={bad} />
      <Wire from={[300, 140]} to={[330, 140]} tone={bad ? 'danger' : 'app'} arrow="end" active={bad} />
      <Wire from={[405, 220]} to={[405, 260]} tone={bad ? 'danger' : 'kernel'} arrow="end" active={bad} />
      <Box x={20} y={90} w={130} h={100} title="2 triệu người" sub="bấm cùng lúc" tone="app" active={n === 0}>
        {n >= 2 && <Pill x={10} y={52} text="F5 ×3" tone="danger" />}
      </Box>
      <Box x={180} y={90} w={120} h={100} title="LB" sub="chia đều" tone="net" />
      <Box x={330} y={60} w={150} h={160} title={`API × ${E.originPods}`} sub="autoscale 3–5 phút" tone={bad ? 'danger' : 'app'} active={bad}>
        {n >= 1 && <Pill x={10} y={52} text="CPU 100%" tone="danger" />}
        {n >= 1 && <Pill x={10} y={78} text="p99 30 s" tone="danger" />}
        {n >= 2 && <Pill x={10} y={104} text="503 · timeout" tone="danger" solid />}
      </Box>
      <Box x={330} y={260} w={150} h={120} title="Postgres" sub="max 500 kết nối" tone={bad ? 'danger' : 'kernel'} active={bad}>
        {n >= 1 && <Pill x={10} y={52} text="kết nối 500/500" tone="danger" />}
        {n >= 2 && <Pill x={10} y={78} text="lock wait 20 s" tone="danger" />}
      </Box>
      <Html x={20} y={395} w={460} h={62}>
        <div style={{ ...card(n >= 3 ? 'ok' : 'muted'), fontSize: 14 }}>
          {n >= 3 ? (
            <>
              <b>Bài học:</b> chờ ở CDN · vào theo nhịp · kho chia nhỏ
            </>
          ) : (
            <>Mọi người đi thẳng tới origin. Không có gì đứng giữa.</>
          )}
        </div>
      </Html>
      <Html x={500} y={52} w={445} h={408}>
        <div style={{ display: 'grid', gap: 10 }}>
          <div style={card(bad ? 'danger' : 'muted')}>
            <b>Nhu cầu và sức chịu (req/s)</b>
            <Bar label="Sức chịu origin" v={E.originRps} max={E.stormRps} tone="ok" text={fmt(E.originRps)} />
            <Bar label="Nhu cầu" v={n >= 1 ? E.naiveRps : 0} max={E.stormRps} tone="danger" text={n >= 1 ? fmt(E.naiveRps) : '…'} />
            <Bar label="Kèm F5, retry" v={n >= 2 ? E.stormRps : 0} max={E.stormRps} tone="danger" text={n >= 2 ? fmt(E.stormRps) : '…'} />
          </div>
          <div style={card('muted')}>
            <b>Diễn biến</b>
            {timeline.slice(0, shownT).map(([t, txt, tone], i) => (
              <div key={i} style={{ display: 'grid', gridTemplateColumns: '72px 1fr', gap: 6, marginTop: 3 }}>
                <span style={{ ...mono, color: 'var(--muted)' }}>{t}</span>
                <span style={{ color: `var(--c-${tone})` }}>{txt}</span>
              </div>
            ))}
          </div>
        </div>
      </Html>
    </>
  );
}

function InvTable({ inv, split }: { inv: Inv; split: boolean }) {
  const ld = loads(inv, split);
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', ...mono, fontSize: 11 }}>
      <thead>
        <tr style={{ color: 'var(--muted)' }}>
          <td style={{ padding: '1px 3px' }}>khu</td>
          <td style={{ padding: '1px 3px' }}>shard</td>
          <td style={{ padding: '1px 3px', textAlign: 'right' }}>tải</td>
        </tr>
      </thead>
      <tbody>
        {ld.map((x) => {
          const p = Math.round((x.rps / x.cap) * 100);
          const sec = SECS.find((q) => q.id === x.id);
          return (
            <tr key={x.id} style={{ borderTop: '1px solid var(--line-2)' }}>
              <td style={{ padding: '1px 3px' }}>
                {x.id}
                {split && x.id === 'A1' ? '×4' : ''}
              </td>
              <td style={{ padding: '1px 3px' }}>{inv === 'redis' ? 'redis' : sec ? sec.shard : 'db'}</td>
              <td style={{ padding: '1px 3px', textAlign: 'right', fontWeight: 700, color: p > 100 ? 'var(--c-danger)' : p > 70 ? 'var(--c-kernel)' : 'var(--c-ok)' }}>
                {p}%
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function FairView({ fair, bots, dive }: { fair: Fair; bots: boolean; dive: number }) {
  const on = fairShare(fair, bots);
  const off = fairShare(fair, !bots);
  const row = (label: string, share: number, hl: boolean) => (
    <div style={{ margin: '6px 0', opacity: hl ? 1 : 0.55 }}>
      <div style={{ fontSize: 14 }}>
        {hl ? '▶ ' : ''}
        {label}
      </div>
      <div style={{ display: 'flex', height: 22, borderRadius: 6, overflow: 'hidden', border: '1px solid var(--line-2)' }}>
        <div style={{ width: `${(1 - share) * 100}%`, background: 'var(--c-ok)', opacity: 0.7 }} />
        <div style={{ width: `${share * 100}%`, background: 'var(--c-danger)', opacity: 0.8 }} />
      </div>
      <div style={{ ...mono, display: 'flex', justifyContent: 'space-between' }}>
        <span>người thật {((1 - share) * 100).toFixed(1)}%</span>
        <span style={{ color: 'var(--c-danger)' }}>bot {(share * 100).toFixed(1)}%</span>
      </div>
    </div>
  );
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
        <div style={{ display: 'grid', gap: 10, alignContent: 'start' }}>
          <div style={card('app', fair === 'fifo')}>
            <b>FIFO</b>: số = thứ tự request tới Redis. Lúc 10:00:00.000 ai có RTT 10 ms đứng trước người RTT 150 ms. Bot bắn đúng mili giây đầu.
          </div>
          <div style={card('ok', fair === 'random')}>
            <b>Bốc thăm</b>: 9:45–10:00 chỉ ghi danh. 10:00 xếp hạng theo điểm ngẫu nhiên. Sau 10:00 xếp FIFO phía sau. Vào sớm hơn 50 ms không có
            lợi.
          </div>
          <div style={{ ...card('muted'), fontSize: 14 }}>
            Mô hình: {k(on.humansEarly)} người thật bấm trong 0,2 s đầu; bot còn sống: {fmt(on.botS)} ({bots ? 'có' : 'không'} lá chắn). Đơn giản hoá:
            mọi bot bấm trong 0,2 s đầu.
          </div>
        </div>
        <div style={{ ...card('dns', dive >= 1), alignSelf: 'start' }}>
          <b>Ai chiếm 20.000 suất đầu?</b>
          {row(`FIFO, ${bots ? 'có' : 'không'} lá chắn`, on.fifo, fair === 'fifo')}
          {row(`Bốc thăm, ${bots ? 'có' : 'không'} lá chắn`, on.rnd, fair === 'random')}
          {row(`FIFO, ${!bots ? 'có' : 'không'} lá chắn (so sánh)`, off.fifo, false)}
        </div>
      </div>
    </Html>
  );
}

function InvDeep({ inv, dive }: { inv: Inv; dive: number }) {
  const ld = loads(inv, false);
  const maxOf = (i: Inv) => {
    if (i === 'global') return E.partCap;
    if (i === 'redis') return REDIS_CAP / E.hotShare;
    return E.partCap / E.hotShare;
  };
  const opts: Inv[] = ['global', 'section', 'redis'];
  const top = 12_000;
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '1.05fr 1fr', gap: 12 }}>
        <div style={card('kernel')}>
          <b>{INV_LABEL[inv]}</b>: tải từng partition lúc đỉnh ({fmt(E.holdsPeak)} lượt/s)
          <div style={{ marginTop: 6 }}>
            {ld.map((x) => {
              const p = x.rps / x.cap;
              const tone: Tone = p > 1 ? 'danger' : p > 0.7 ? 'kernel' : 'ok';
              return (
                <div key={x.id} style={{ display: 'grid', gridTemplateColumns: '84px 1fr 104px', gap: 6, alignItems: 'center', margin: '3px 0' }}>
                  <span style={mono}>{x.id}</span>
                  <div style={{ height: 16, borderRadius: 5, background: 'var(--panel-2)', overflow: 'hidden' }}>
                    <div style={{ width: `${Math.min(100, p * 100)}%`, height: '100%', background: `var(--c-${tone})`, opacity: 0.75 }} />
                  </div>
                  <span style={{ ...mono, color: `var(--c-${tone})`, fontWeight: 700 }}>
                    {fmt(x.rps)}/{k(x.cap)} {Math.round(p * 100)}%
                  </span>
                </div>
              );
            })}
          </div>
        </div>
        <div style={{ display: 'grid', gap: 10, alignContent: 'start' }}>
          <div style={card('dns', dive >= 1)}>
            <b>Thông lượng giữ ghế tối đa (lượt/s)</b>
            {opts.map((o) => (
              <Bar
                key={o}
                label={o === 'global' ? 'Một counter' : o === 'section' ? 'Theo khu' : 'Redis'}
                v={Math.min(maxOf(o), top)}
                max={top}
                tone={maxOf(o) >= E.holdsPeak ? 'ok' : 'danger'}
                text={`${k(maxOf(o))}${o === inv ? ' ◀' : ''}`}
              />
            ))}
            <div style={{ ...mono, color: 'var(--muted)', marginTop: 4 }}>nhu cầu lúc đỉnh: {fmt(E.holdsPeak)}/s</div>
          </div>
          <div style={{ ...card('muted', dive >= 1), fontSize: 13.5 }}>
            <b>Đổi lại:</b> một counter đơn giản nhất · theo khu: ACID, cần route theo khu · Redis: nhanh nhất, nhưng failover có thể mất ghi, phải đối
            soát với DB khi trả tiền.
          </div>
        </div>
      </div>
    </Html>
  );
}

function BotDeep({ bots }: { bots: boolean }) {
  const layers: [string, number, string][] = [
    ['Phiên bot tới cửa', 200_000, '5.000 máy, proxy dân cư'],
    ['Sau proof-of-work', 60_000, '~1 s CPU/phiên, bot phải trả tiền CPU'],
    ['Sau vân tay + IP', 15_000, 'lọc headless, datacenter IP'],
    ['Sau OTP: 1 số/người', 2_000, 'cần SIM thật cho mỗi số'],
  ];
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr', gap: 12 }}>
        <div style={card(bots ? 'ok' : 'danger')}>
          <b>Phễu lọc bot</b> ({bots ? 'đang bật' : 'đang tắt: mọi phiên đều lọt'})
          {layers.map(([l, v, why], i) => {
            const val = bots ? v : 200_000;
            return (
              <div key={l} style={{ marginTop: 6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14 }}>
                  <span>
                    {i + 1}. {l}
                  </span>
                  <b style={mono}>{fmt(val)}</b>
                </div>
                <div style={{ height: 14, borderRadius: 5, background: 'var(--panel-2)', overflow: 'hidden' }}>
                  <div style={{ width: `${Math.max(1.5, (val / 200_000) * 100)}%`, height: '100%', background: 'var(--c-danger)', opacity: 0.7 }} />
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>{why}</div>
              </div>
            );
          })}
        </div>
        <div style={{ display: 'grid', gap: 10, alignContent: 'start' }}>
          <div style={card('app')}>
            <b>Giá phải trả của người thật</b>
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              <li>~0,5% bị hỏi captcha</li>
              <li>Điện thoại cũ chờ PoW thêm 1–2 s</li>
              <li>Phải đăng nhập + OTP trước giờ mở</li>
            </ul>
          </div>
          <div style={card('kernel')}>
            <b>Lớp cuối ở DB</b>: 4 vé/tài khoản, gom theo thẻ và địa chỉ giao vé. Bot lọt qua mọi lớp vẫn bị giới hạn số vé.
          </div>
        </div>
      </div>
    </Html>
  );
}

const COST_ROWS: [string, string, number][] = [
  ['CDN egress', `${fmt(E.cdnTotalGB)} GB × $0,08`, E.costCdn],
  ['Edge worker', `${fmt(E.edgeReqM)} triệu req × $0,6/triệu`, E.costEdge],
  ['Booking API', `${E.pods} pod × 2 h`, E.costApi],
  ['Redis (queue, token)', '6 node × 2 h', E.costRedis],
  ['Postgres', `${E.shards} shard + replica × 2 h`, E.costDb],
  ['Kafka + payment', 'managed, 2 h', E.costKafka],
];
const TRADE: [string, string, string][] = [
  ['Phòng chờ', 'Origin chỉ thấy 20.000 người', 'Người may mắn cũng phải qua phòng chờ; thêm hạ tầng edge'],
  ['Bốc thăm', 'Mạng nhanh, bot không có lợi', 'Khó giải thích; người đến 9:59 = người đến 9:45'],
  ['Kho theo khu', `~${fmt(E.partCap / E.hotShare)} giữ/s, vẫn ACID`, 'Route theo khu; khu nóng phải chia bucket'],
  ['Token HMAC', 'Edge kiểm không cần DB', 'Không thu hồi được trước hạn (trừ danh sách chặn jti)'],
  ['Fail closed', 'Không bao giờ ùa vào backend', 'Queue chết = không ai được vào trong lúc đó'],
  ['Lá chắn bot', 'Bot đắt hơn 100 lần', '0,5% người thật bị phiền'],
];

function CostView({ n }: { n: number }) {
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '0.85fr 1.15fr', gap: 12 }}>
        <div style={card('ok')}>
          <b>Chi phí một đợt mở bán (2 giờ)</b>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5, marginTop: 4 }}>
            <tbody>
              {COST_ROWS.map(([a, b, c]) => (
                <tr key={a}>
                  <td style={td}>{a}</td>
                  <td style={{ ...td, ...mono, fontSize: 11 }}>{b}</td>
                  <td style={{ ...td, textAlign: 'right', fontWeight: 700 }}>{usd(c)}</td>
                </tr>
              ))}
              <tr>
                <td style={{ ...td, fontWeight: 700 }}>Tổng</td>
                <td style={td} />
                <td style={{ ...td, textAlign: 'right', fontWeight: 700, color: 'var(--c-ok)' }}>{usd(E.costTotal)}</td>
              </tr>
            </tbody>
          </table>
          <div style={{ fontSize: 13.5, marginTop: 6, color: 'var(--c-danger)' }}>
            Scale origin thay vì chặn: ~{fmt(E.naivePods)} pod ≈ {usd(E.costNaive)}, và DB vẫn sập.
          </div>
        </div>
        <div style={card('dns', n >= 1)}>
          <b>Đánh đổi</b>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5, marginTop: 4 }}>
            <thead>
              <tr>
                <th style={th}>Quyết định</th>
                <th style={th}>Được</th>
                <th style={th}>Mất</th>
              </tr>
            </thead>
            <tbody>
              {TRADE.map(([a, b, c]) => (
                <tr key={a}>
                  <td style={{ ...td, fontWeight: 700 }}>{a}</td>
                  <td style={td}>{b}</td>
                  <td style={td}>{c}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Html>
  );
}

const TALK: [string, string][] = [
  ['Tách hai bài toán', 'Chịu 2 triệu người chờ ≠ bán đúng 50.000 ghế. Chỉ 20.000 người được vào trong.'],
  ['Chờ ở CDN', 'Trang tĩnh + vị trí = số của tôi − số đang phục vụ. 133k req/s thành ~60 req/s.'],
  ['Mở cửa theo nhịp', 'Leaky bucket có phản hồi theo số người đang mua. Token HMAC, edge kiểm.'],
  ['Kho chia nhỏ', 'Counter theo khu, khu nóng chia bucket. Giữ ghế = UPDATE có điều kiện + TTL.'],
  ['Công bằng, chống bot', 'Bốc thăm người đến trước giờ mở. PoW, vân tay, OTP, 4 vé/tài khoản.'],
  ['Hỏng theo hướng an toàn', 'Queue chết → fail closed. Quá tải → tắt gợi ý, cache sơ đồ ghế.'],
];

function TalkView({ n }: { n: number }) {
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
        {TALK.map(([t, d], i) => (
          <div key={t} style={card(i % 2 ? 'app' : 'dns', i < n)}>
            <b>
              {i + 1}. {t}
            </b>
            <div style={{ fontSize: 14 }}>{d}</div>
          </div>
        ))}
      </div>
    </Html>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const fair: Fair = inputs.fair === 'fifo' ? 'fifo' : 'random';
  const inv: Inv = inputs.inv === 'global' || inputs.inv === 'redis' ? (inputs.inv as Inv) : 'section';
  const bots = inputs.bots !== false;
  const on = (n: N) => s.shown.includes(n);
  const h = (n: N) => s.hl.includes(n);
  const bad = (n: N) => s.bad.includes(n);
  const p = s.pkt;
  const box = (n: N, title: string, sub: string, tone: Tone, children?: ReactNode) => {
    if (!on(n)) return null;
    const [x, y, w, hh] = G[n];
    return (
      <Box key={n} x={x} y={y} w={w} h={hh} title={title} sub={sub} tone={bad(n) ? 'danger' : tone} active={h(n) || bad(n)}>
        {children}
      </Box>
    );
  };
  const pills = (n: N) => (s.pills[n] ?? []).map((pl, i) => <Pill key={i} x={10} y={50 + i * 26} text={pl.text} tone={pl.tone} />);

  return (
    <Stage label="Mở bán vé concert cho 2 triệu người">
      <PhaseBar phase={s.phase} />
      {s.view === 'req' && <ReqView req={s.req} />}
      {s.view === 'est' && <EstView n={s.est} />}
      {s.view === 'naive' && <NaiveView n={s.naive} />}
      {s.view === 'fair' && <FairView fair={fair} bots={bots} dive={s.dive} />}
      {s.view === 'invd' && <InvDeep inv={inv} dive={s.dive} />}
      {s.view === 'botd' && <BotDeep bots={bots} />}
      {s.view === 'cost' && <CostView n={s.cost} />}
      {s.view === 'talk' && <TalkView n={s.talk} />}
      {s.view === 'arch' && (
        <>
          {WIRES.map(([a, b, f, t, tone]) =>
            on(a) && on(b) ? <Wire key={a + b} from={f} to={t} tone={tone} arrow="end" active={h(a) && h(b)} /> : null,
          )}
          {box('users', 'Người mua', '2 triệu / 60 s', 'app', pills('users'))}
          {box('edge', 'CDN + edge', 'phòng chờ tĩnh', 'net', pills('edge'))}
          {box('queue', 'Queue', 'Redis · số thứ tự', 'dns', pills('queue'))}
          {box('bot', 'Lá chắn bot', 'PoW · vân tay · OTP', 'dns', pills('bot'))}
          {box('api', 'Booking API', 'stateless', 'app', pills('api'))}
          {box('admit', 'Admission', 'leaky bucket', 'kernel', pills('admit'))}
          {box(
            'inv',
            'Kho ghế',
            inv === 'global' ? '1 counter' : inv === 'redis' ? 'Redis cluster' : 'chia theo khu',
            'kernel',
            s.invOn ? (
              <Html x={6} y={46} w={153} h={208}>
                <InvTable inv={inv} split={s.split} />
              </Html>
            ) : null,
          )}
          {box('pay', 'Kafka → Payment', 'đơn · nhả ghế', 'ok', pills('pay'))}
          <Html x={630} y={60} w={320} h={390}>
            <div style={{ display: 'grid', gap: 8 }}>
              <MiniTable
                title="Số đo lúc này"
                tone="muted"
                head={[]}
                rows={s.metrics.map((m) => [m.k, <b style={{ color: `var(--c-${m.tone})` }}>{m.v}</b>])}
                empty="(chưa có số)"
              />
              <div style={{ ...card('muted'), fontSize: 13.5 }}>
                <div>
                  Công bằng: <b>{fair === 'fifo' ? 'FIFO' : 'bốc thăm'}</b>
                </div>
                <div>
                  Kho: <b>{INV_LABEL[inv]}</b>
                </div>
                <div>
                  Lá chắn bot: <b style={{ color: bots ? 'var(--c-ok)' : 'var(--c-danger)' }}>{bots ? 'bật' : 'tắt'}</b>
                </div>
              </div>
            </div>
          </Html>
          {p && <Packet key={p.key} x={clampX(AT[p.at][0], p.layers, p.caption)} y={AT[p.at][1]} layers={p.layers} caption={p.caption} />}
        </>
      )}
      <Html x={10} y={466} w={940} h={70}>
        <div
          style={{
            borderTop: '1.5px dashed var(--line-2)',
            paddingTop: 6,
            fontSize: 15,
            color: s.status.tone === 'muted' ? 'var(--text)' : `var(--c-${s.status.tone})`,
          }}
        >
          {s.status.text}
        </div>
      </Html>
    </Stage>
  );
}

/* ================= Giải thích ================= */

function Explain() {
  return (
    <>
      <h2>1. Yêu cầu và SLO</h2>
      <p>
        Concert 50.000 ghế, ~2 triệu người trong phút đầu, backend chịu 20.000 người mua cùng lúc. Tỷ lệ 40 người tranh một ghế: hệ thống hoàn hảo vẫn
        làm 97% người thất vọng. Mục tiêu là họ thất vọng <b>nhanh, công bằng</b>, và không ai bị bán trùng ghế.
      </p>
      <ul>
        <li>
          <b>Chức năng</b>: phòng chờ có số thứ tự, vào trang mua khi tới lượt, sơ đồ ghế theo khu, giữ ghế 10 phút, trả tiền, tối đa 4 vé/tài khoản.
        </li>
        <li>
          <b>SLO</b>: bán lố = 0; phòng chờ sẵn sàng 99,99% trong cửa sổ mở bán; giữ ghế p99 &lt; 300 ms; thứ tự không phụ thuộc tốc độ mạng hay bot;
          báo hết vé trong vài phút.
        </li>
        <li>
          <b>Nhất quán ở đâu</b>: phòng chờ chọn sẵn sàng (vị trí cũ 1 giây không sao); kho ghế chọn nhất quán mạnh (thà từ chối còn hơn bán trùng).
        </li>
      </ul>

      <h2>2. Ước lượng</h2>
      <table>
        <thead>
          <tr>
            <th>Đại lượng</th>
            <th>Phép tính</th>
            <th>Kết quả</th>
            <th>Hệ quả</th>
          </tr>
        </thead>
        <tbody>
          {EST_ROWS.map((r) => (
            <tr key={r.what}>
              <td>{r.what}</td>
              <td>
                <code>{r.calc}</code>
              </td>
              <td>{r.val}</td>
              <td>{r.so}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Nhịp mở cửa dùng định luật Little: số người trong hệ thống L = λ × W. Muốn L ≤ 20.000 với W = 180 s thì λ ≈ 111 người/s. Admission không cần
        biết con số này trước: nó đo L thật (số token còn hạn) và lấp chỗ trống.
      </p>

      <h2>3. Kiến trúc ngây thơ và chỗ gãy</h2>
      <p>
        LB → API autoscale → một Postgres, giữ ghế bằng <code>SELECT … FOR UPDATE</code>. Gãy ở ba chỗ: (1) {fmt(E.naiveRps)} req/s gấp{' '}
        {Math.round(E.naiveRps / E.originRps)} lần sức chịu, F5 nhân ba; (2) autoscale mất phút, còn sự cố diễn ra trong giây; (3) mọi pod mới đều đổ
        vào cùng một DB và cùng vài dòng ghế nóng. Thêm máy không sửa được điểm nghẽn ở dữ liệu.
      </p>

      <h2>4. Kiến trúc đề xuất</h2>
      <ol>
        <li>
          <b>CDN + edge</b>: trang phòng chờ tĩnh; edge worker đọc cookie số thứ tự (có chữ ký) và <code>serving.json</code> (cache 1 s) để tính vị
          trí. Origin không thấy lượt hỏi vị trí nào.
        </li>
        <li>
          <b>Lá chắn bot</b> trước cửa vào hàng: proof-of-work, vân tay thiết bị, uy tín IP, OTP (một tài khoản một số).
        </li>
        <li>
          <b>Queue</b> (Redis): <code>INCR</code> cho FIFO, hoặc <code>ZADD</code> điểm ngẫu nhiên cho người ghi danh trước giờ mở.
        </li>
        <li>
          <b>Admission</b> (một leader giữ lease trong etcd): mỗi giây tăng <code>q:serving</code> đủ để lấp chỗ trống tới 20.000; cấp{' '}
          <b>token HMAC</b> hạn 10 phút khi người dùng tới lượt.
        </li>
        <li>
          <b>Booking API</b> stateless sau edge; chỉ người có token mới tới được.
        </li>
        <li>
          <b>Kho ghế</b>: Postgres chia theo khu (partition + shard), counter từng khu trong <code>section_stock</code>, khu nóng chia bucket; giữ ghế
          bằng <code>UPDATE … WHERE status = 'FREE'</code> + <code>held_until</code>.
        </li>
        <li>
          <b>Kafka → Payment</b>: trả tiền bất đồng bộ; <code>HELD → SOLD</code> chỉ khi còn hạn và đúng chủ; job nhả ghế quá hạn mỗi 5 s.
        </li>
      </ol>

      <h2>5. Đi sâu</h2>
      <h3>Công bằng: FIFO hay bốc thăm</h3>
      <p>
        FIFO ở quy mô này thực chất là "ai có RTT thấp hơn" và "ai có bot". Bốc thăm cho người ghi danh trong cửa sổ trước giờ mở (rồi FIFO cho người
        tới muộn) loại bỏ lợi thế mili giây. Với mô hình trong bài: FIFO không lá chắn, bot chiếm ~86% suất đầu; bốc thăm + lá chắn, ~0,1%.
      </p>
      <h3>Kho: một counter, theo khu, hay Redis</h3>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Giữ ghế tối đa</th>
            <th>Đúng đắn</th>
            <th>Khi nào dùng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Một counter / sự kiện</td>
            <td>~{E.partCap}/s</td>
            <td>ACID</td>
            <td>Sự kiện nhỏ, vài nghìn vé</td>
          </tr>
          <tr>
            <td>Counter theo khu, shard theo khu</td>
            <td>~{fmt(E.partCap / E.hotShare)}/s (bị chặn bởi khu nóng), hơn nữa khi chia bucket</td>
            <td>ACID trong một shard</td>
            <td>Mặc định cho sân vận động</td>
          </tr>
          <tr>
            <td>Redis cluster + Lua</td>
            <td>~{k(REDIS_CAP / E.hotShare)}/s</td>
            <td>Failover có thể mất ghi gần nhất → UNIQUE ở DB khi trả tiền + đối soát</td>
            <td>Flash sale hàng chục nghìn lượt/s, chấp nhận xin lỗi hiếm hoi</td>
          </tr>
        </tbody>
      </table>
      <h3>Chống bot</h3>
      <p>
        Không có lớp nào hoàn hảo; mục tiêu là làm bot <b>đắt</b>. PoW làm mỗi phiên tốn CPU; vân tay và IP lọc công cụ rẻ; OTP buộc có SIM thật; hạn
        mức 4 vé/tài khoản và gom theo thẻ/địa chỉ là lưới cuối trong DB.
      </p>

      <h2>6. Kịch bản lỗi</h2>
      <ul>
        <li>
          <b>Khu nóng</b>: metric theo từng khu (không trung bình), bật "chọn giúp tôi", 429 + <code>Retry-After</code> cho khu đó, chia bucket (chuẩn
          bị trước).
        </li>
        <li>
          <b>Token bị chia sẻ</b>: uid trong token phải khớp session; <code>SET tok:jti device NX</code> gắn token với máy đầu tiên; hạn ngắn, leeway
          lệch đồng hồ 5 s.
        </li>
        <li>
          <b>Queue chết</b>: fail closed (ngừng mở cửa, người đã có token vẫn mua), phòng chờ tĩnh vẫn đứng, số thứ tự nằm trong cookie ký; sau failover
          mở lại theo nhịp cũ, không mở bù.
        </li>
        <li>
          <b>Mất một AZ</b>: API chạy 3 AZ với 50% tải; Postgres primary có replica đồng bộ ở AZ khác (RPO = 0 cho ghế), failover ~30 s; trong lúc đó
          admission tự hẹp cửa vì người mua không hoàn tất.
        </li>
      </ul>

      <h2>7. Chi phí và đánh đổi</h2>
      <p>
        Một đợt mở bán tốn ~{usd(E.costTotal)} hạ tầng, phần lớn ở CDN/edge. Chi phí thật là load test với hàng triệu người dùng ảo, diễn tập sự cố
        (game day) và người trực. Bảng đánh đổi đầy đủ nằm trong mô phỏng ở bước "Chi phí".
      </p>

      <h2>Vận hành: số cần nhìn</h2>
      <ul>
        <li>Số người đang mua (token còn hạn) so với mục tiêu 20.000; tốc độ tăng <code>q:serving</code>.</li>
        <li>p99 giữ ghế <b>theo từng khu</b>; lock wait và pool của từng shard.</li>
        <li>Tỷ lệ token bị từ chối (chữ ký, uid, replay) theo POP; tỷ lệ captcha.</li>
        <li>Ghế HELD quá hạn chưa nhả; tỷ lệ trả tiền thành công; bán lố (phải luôn 0: truy vấn đối soát).</li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>"Autoscale sẽ lo."</b> Autoscale tính bằng phút; đợt mở bán tính bằng giây. Và nó không scale được một dòng counter.
        </li>
        <li>
          <b>Phòng chờ gọi về origin để hỏi vị trí.</b> 133.000 req/s chỉ để trả lời "chưa tới lượt".
        </li>
        <li>
          <b>Kiểm tồn kho trong cache rồi mới ghi DB.</b> Check-then-act: cache nói còn, DB đã hết. Ràng buộc phải nằm trong câu ghi.
        </li>
        <li>
          <b>Fail open khi queue lỗi.</b> Biến sự cố nhỏ thành sập toàn bộ.
        </li>
        <li>
          <b>Chỉ nhìn p99 trung bình toàn hệ thống.</b> Khu nóng chìm trong trung bình.
        </li>
      </ul>

      <h2>Kiểm tra bằng tay</h2>
      <pre>
        <code>{`# Redis: mô phỏng queue và nhịp mở cửa
redis-cli INCR q:seq
redis-cli ZADD q:pre NX 0.7313 u:8812
redis-cli INCRBY q:serving 111
redis-cli SET tok:7f3c d-01 NX EX 900      # lần 2 với d-77 → (nil)

-- Postgres: hai phiên giữ cùng ghế, phiên 2 nhận UPDATE 0
UPDATE seats SET status='HELD', holder='u1', held_until=now()+interval '10 minutes'
WHERE event_id=1 AND section='A1' AND seat_no='07-12' AND status='FREE';

-- Đối soát: không ghế nào SOLD hai lần (phải 0 dòng)
SELECT seat_no, count(*) FROM tickets GROUP BY seat_no HAVING count(*) > 1;

# k6: 50.000 người ảo hỏi vị trí (phải trả từ CDN, origin gần như 0)
k6 run --vus 50000 --duration 2m poll-serving.js`}</code>
      </pre>

      <h2>Nếu phỏng vấn</h2>
      <ol>
        {TALK.map(([t, d]) => (
          <li key={t}>
            <b>{t}</b>: {d}
          </li>
        ))}
      </ol>
      <p>
        Câu hỏi hay gặp tiếp theo: "Người dùng có hai tab thì sao?" (một số theo tài khoản, tab thứ hai dùng chung cookie). "Thu hồi token thế nào?"
        (danh sách chặn jti ở edge, hạn ngắn). "Làm sao biết 20.000 là đúng?" (load test, rồi để admission tự điều chỉnh theo p99).
      </p>

      <h2>Bài tập tự làm</h2>
      <p>
        Viết design doc cho đợt mở bán của bạn: ước lượng theo số thật, chọn cách chia kho, kế hoạch load test (k6 với 100.000 người ảo đánh vào
        phòng chờ ở CDN và 20.000 người ảo đánh vào Booking API), danh sách feature flag giảm cấp và runbook cho ba sự cố trong bài.
      </p>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/capstone/flash-sale">Flash sale</a> và <a href="/courses/capstone/ticket-booking">Đặt vé</a>: cùng bài toán ở quy mô một
          DB.
        </li>
        <li>
          <a href="/courses/api-security/rate-limiting">Rate limiting</a>, <a href="/courses/system-design/rate-limiter-design">Rate limiter</a>: leaky
          bucket và token bucket.
        </li>
        <li>
          <a href="/courses/scalability-reliability/cdn">CDN</a>, <a href="/courses/scalability-reliability/load-leveling">Load leveling</a>,{' '}
          <a href="/courses/networking/backpressure">Backpressure</a>.
        </li>
        <li>
          <a href="/courses/database/sharding">Sharding</a>, <a href="/courses/distributed-systems/consistent-hashing">Consistent hashing</a>,{' '}
          <a href="/courses/distributed-systems/distributed-lock">Distributed lock</a> (lease cho leader admission).
        </li>
        <li>
          <a href="/courses/capstone/live-comments">Bình luận livestream</a>, <a href="/courses/capstone/ride-dispatch">Điều phối xe</a>: các bài
          Senior cùng chặng.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'ticket-surge',
  section: 'capstone',
  order: 930,
  level: 'Senior',
  title: 'Mở bán vé concert: 2 triệu người vào cùng một phút',
  short: 'Phòng chờ, cấp token vào cửa, chia kho theo khu, chống bot và giữ hệ thống sống',
  summary:
    'Hệ thống chỉ chịu 20.000 người mua cùng lúc: phòng chờ trên CDN, cấp token theo tốc độ, kho chia theo khu và shard, giữ ghế TTL, chống bot, giảm cấp khi quá tải và đo công bằng.',
  code: [
    { name: 'admission', lang: 'go', source: '', variants: ADMIT, caption: 'Vào hàng, mở cửa theo nhịp, token HMAC, kiểm replay, giữ ghế theo khu' },
    { name: 'inventory.sql', lang: 'sql', source: SQL, caption: 'Ghế partition theo khu, counter chia bucket, giữ/bán/nhả ghế' },
    { name: 'capacity.txt', lang: 'text', source: CAP, caption: 'Ước lượng (tính trong code) và cấu hình' },
  ],
  inputs: [
    {
      key: 'fair',
      label: 'Công bằng',
      type: 'select',
      options: [
        { value: 'random', label: 'Bốc thăm người đến trước giờ mở' },
        { value: 'fifo', label: 'FIFO: ai đến trước vào trước' },
      ],
    },
    {
      key: 'inv',
      label: 'Chia kho ghế',
      type: 'select',
      options: [
        { value: 'section', label: 'Counter theo khu, shard theo khu' },
        { value: 'global', label: 'Một counter cho cả sự kiện' },
        { value: 'redis', label: 'Redis cluster + Lua' },
      ],
    },
    { key: 'bots', label: 'Lá chắn bot (PoW, vân tay, OTP)', type: 'toggle', hint: 'Tắt: 200.000 phiên bot vào hàng' },
    {
      key: 'incident',
      label: 'Sự cố',
      type: 'select',
      options: [
        { value: 'hot', label: 'Khu A1 nóng (hot partition)' },
        { value: 'replay', label: 'Token bị chia sẻ cho 300 máy' },
        { value: 'queue', label: 'Redis của queue chết' },
        { value: 'none', label: 'Không có' },
      ],
    },
  ],
  defaults: { fair: 'random', inv: 'section', bots: true, incident: 'hot' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Người dùng, Booking API' },
    { tone: 'net', label: 'CDN / edge' },
    { tone: 'dns', label: 'Queue, lá chắn bot, giai đoạn hiện tại' },
    { tone: 'kernel', label: 'Admission, kho ghế' },
    { tone: 'ok', label: 'Thanh toán, an toàn' },
    { tone: 'danger', label: 'Quá tải, bot, sự cố' },
  ],
};

export default lesson;
