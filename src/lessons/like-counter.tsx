import type { CSSProperties } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Fix = 'count' | 'sharded' | 'redis';
type Viz = 'none' | 'gap' | 'lock' | 'shards' | 'redis' | 'count';
interface Cell {
  t: string;
  tone?: Tone;
}
interface Row {
  t: string;
  c: (Cell | null)[];
}
interface Stat {
  v: string;
  tone: Tone;
}
interface S {
  phase: string;
  mode: 'sim' | 'compare';
  lanes: string[];
  rows: Row[];
  posts: { count: number; lock: string; hl: boolean };
  likes: { uid: string; note: string; tone?: Tone }[];
  likesTotal: number | null;
  redis: { k: string; v: string; hl?: boolean }[];
  viz: Viz;
  queue: string[];
  holder: string;
  shards: number[];
  shardHl: number[];
  vizNote: string;
  stats: { truth: Stat; shown: Stat; diff: Stat; p99: Stat; pool: Stat; dbw: Stat };
}

const BASE = 1204;
const HOLD = 4; // ms: thời gian giữ khoá dòng mỗi transaction (UPDATE → COMMIT, gồm fsync)
const MU = 1000 / HOLD; // 250 commit/giây trên MỘT dòng
const POOL = 60; // 3 instance × 20 kết nối
const GAP = 1.5; // ms: khoảng hở giữa SELECT và UPDATE trong code ngây thơ
const SHARDS = 16;

const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const shortNum = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace('.', ',')} Tr` : n >= 1000 ? `${(n / 1000).toFixed(1).replace('.', ',')}K` : String(n);
const ms = (x: number) => (x < 10 ? `${x.toFixed(1).replace('.', ',')} ms` : `${Math.round(x)} ms`);

/** Mô hình xếp hàng rất đơn giản (M/D/1) cho một dòng bị tranh chấp. */
function hot(lps: number) {
  const rho = lps / MU;
  if (rho >= 0.97) {
    return { rho, over: true, p99: 'timeout 5 s', p99ms: 5000, pool: POOL, backlog: Math.round(lps - MU) };
  }
  const wq = (rho * HOLD) / (2 * (1 - rho));
  const p99ms = HOLD + 2 + 4.6 * wq;
  const pool = Math.max(1, Math.ceil((lps * (wq + HOLD + 2)) / 1000));
  return { rho, over: false, p99: ms(p99ms), p99ms, pool, backlog: 0 };
}
const lostFrac = (lps: number) => 1 - Math.exp(-(lps * GAP) / 1000);

/* ---------------- Code ---------------- */

const LIKES: CodeFile['variants'] = {
  go: {
    file: 'likes.go',
    source: `// likes.go: POST /posts/{id}/like, từ ngây thơ tới chịu tải (pgx + go-redis)

// ❌ Ngây thơ 1: đọc, cộng trong app, ghi lại
func likeNaive(ctx context.Context, postID int64) error {
	var n int64
	err := db.QueryRow(ctx, "SELECT like_count FROM posts WHERE id = $1", postID).Scan(&n) «rmwRead»
	if err != nil { return err }
	n++ // khoảng hở: request khác cũng đang cầm giá trị cũ «rmwGap»
	_, err = db.Exec(ctx, "UPDATE posts SET like_count = $1 WHERE id = $2", n, postID) «rmwWrite»
	return err
}

// ⚠️ Ngây thơ 2: để Postgres tự cộng. Không mất like, nhưng mọi like xếp hàng trên MỘT dòng
func likeAtomic(ctx context.Context, postID int64) error {
	_, err := db.Exec(ctx, "UPDATE posts SET like_count = like_count + 1 WHERE id = $1", postID) «atomic»
	return err
}

// ✅ Nền chung: bảng likes là nguồn sự thật, PRIMARY KEY chặn like trùng
func insertLike(ctx context.Context, tx pgx.Tx, postID, userID int64) (bool, error) {
	tag, err := tx.Exec(ctx, \`INSERT INTO likes (post_id, user_id) VALUES ($1, $2) «insLike»
		ON CONFLICT (post_id, user_id) DO NOTHING\`, postID, userID) «insLike»
	return tag.RowsAffected() == 1, err // false: đã like rồi (double-click, retry) «insLike»
}

// Cách 1: không giữ bộ đếm. Ghi chỉ là INSERT, đọc thì COUNT(*) + cache 10 giây
func countLikes(ctx context.Context, postID int64) (int64, error) {
	key := fmt.Sprintf("likecache:%d", postID)
	if n, err := rdb.Get(ctx, key).Int64(); err == nil { «countCache»
		return n, nil // cache hit: không đụng DB «countCache»
	}
	var n int64
	err := db.QueryRow(ctx, "SELECT count(*) FROM likes WHERE post_id = $1", postID).Scan(&n) «countSql»
	rdb.Set(ctx, key, n, 10*time.Second) // số cũ tối đa 10 giây «countSet»
	return n, err
}

// Cách 2: bộ đếm chia 16 dòng, mỗi like cộng vào một dòng ngẫu nhiên
func likeSharded(ctx context.Context, postID, userID int64) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { «shTx»
		ok, err := insertLike(ctx, tx, postID, userID) «shTx»
		if err != nil || !ok { return err } // trùng → không cộng «shTx»
		_, err = tx.Exec(ctx, "UPDATE post_like_shards SET cnt = cnt + 1 WHERE post_id = $1 AND shard = $2", «shUpd»
			postID, rand.IntN(16)) «shUpd»
		return err
	})
}

// Cách 3: đếm trong Redis, flush xuống Postgres theo lô
var incrScript = redis.NewScript(\` «lua»
  if redis.call('EXISTS', KEYS[1]) == 1 then redis.call('INCRBY', KEYS[1], ARGV[1]) end «lua»
  return redis.call('INCRBY', KEYS[2], ARGV[1])\`) // KEYS: likes (hiển thị), pending (chờ flush) «lua»

func likeRedis(ctx context.Context, postID, userID int64) error {
	var ok bool
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) (e error) { ok, e = insertLike(ctx, tx, postID, userID); return }) «rdIns»
	if err != nil || !ok { return err } // trùng → không đếm «rdIns»
	keys := []string{fmt.Sprintf("post:%d:likes", postID), fmt.Sprintf("post:%d:pending", postID)}
	return incrScript.Run(ctx, rdb, keys, 1).Err() // vài micro giây, không khoá dòng nào «rdIncr»
}

// Flusher: chạy mỗi 5 giây, gom phần chênh thành MỘT câu UPDATE
func flushLikes(ctx context.Context, postID int64) error {
	delta, err := rdb.GetDel(ctx, fmt.Sprintf("post:%d:pending", postID)).Int64() // lấy và xoá, atomic «flushGet»
	if err != nil || delta == 0 { return nil } «flushGet»
	_, err = db.Exec(ctx, "UPDATE posts SET like_count = like_count + $1 WHERE id = $2", delta, postID) «flushUpd»
	return err // chết ở giữa = mất delta, job đối soát sẽ sửa «flushUpd»
}

// Đọc số like: Redis trước; miss (Redis vừa restart) thì nạp lại, chấp nhận gần đúng
func readLikes(ctx context.Context, postID int64) int64 {
	key := fmt.Sprintf("post:%d:likes", postID)
	if n, err := rdb.Get(ctx, key).Int64(); err == nil { return n } «rdRead»
	var n int64
	db.QueryRow(ctx, "SELECT like_count FROM posts WHERE id = $1", postID).Scan(&n) «rdWarm»
	p, _ := rdb.Get(ctx, fmt.Sprintf("post:%d:pending", postID)).Int64() «rdWarm»
	rdb.SetNX(ctx, key, n+p, time.Hour) «rdWarm»
	return n + p
}

// Bỏ like: chỉ trừ khi thật sự xoá được một dòng
func unlike(ctx context.Context, postID, userID int64) error {
	tag, err := db.Exec(ctx, "DELETE FROM likes WHERE post_id = $1 AND user_id = $2", postID, userID) «unDel»
	if err != nil || tag.RowsAffected() == 0 { return err } // chưa like → không trừ «unDel»
	keys := []string{fmt.Sprintf("post:%d:likes", postID), fmt.Sprintf("post:%d:pending", postID)}
	return incrScript.Run(ctx, rdb, keys, -1).Err() // pending có thể âm «unDec»
}
`,
  },
  node: {
    file: 'likes.ts',
    source: `// likes.ts: POST /posts/:id/like, từ ngây thơ tới chịu tải (pg + ioredis)

// ❌ Ngây thơ 1: đọc, cộng trong app, ghi lại
async function likeNaive(postId: number) {
  const { rows } = await pool.query("SELECT like_count FROM posts WHERE id = $1", [postId]); «rmwRead»
  const n = Number(rows[0].like_count) + 1; // khoảng hở: request khác cũng đang cầm giá trị cũ «rmwGap»
  await pool.query("UPDATE posts SET like_count = $1 WHERE id = $2", [n, postId]); «rmwWrite»
}

// ⚠️ Ngây thơ 2: để Postgres tự cộng. Không mất like, nhưng mọi like xếp hàng trên MỘT dòng
async function likeAtomic(postId: number) {
  await pool.query("UPDATE posts SET like_count = like_count + 1 WHERE id = $1", [postId]); «atomic»
}

// ✅ Nền chung: bảng likes là nguồn sự thật, PRIMARY KEY chặn like trùng
async function insertLike(c: PoolClient, postId: number, userId: number): Promise<boolean> {
  const r = await c.query( «insLike»
    "INSERT INTO likes (post_id, user_id) VALUES ($1, $2) ON CONFLICT (post_id, user_id) DO NOTHING", «insLike»
    [postId, userId]); «insLike»
  return r.rowCount === 1; // false: đã like rồi (double-click, retry) «insLike»
}

async function inTx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try { await c.query("BEGIN"); const v = await fn(c); await c.query("COMMIT"); return v; }
  catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
}

// Cách 1: không giữ bộ đếm. Ghi chỉ là INSERT, đọc thì COUNT(*) + cache 10 giây
async function countLikes(postId: number): Promise<number> {
  const hit = await redis.get(\`likecache:\${postId}\`); «countCache»
  if (hit !== null) return Number(hit); // cache hit: không đụng DB «countCache»
  const { rows } = await pool.query("SELECT count(*) AS n FROM likes WHERE post_id = $1", [postId]); «countSql»
  await redis.set(\`likecache:\${postId}\`, rows[0].n, "EX", 10); // số cũ tối đa 10 giây «countSet»
  return Number(rows[0].n);
}

// Cách 2: bộ đếm chia 16 dòng, mỗi like cộng vào một dòng ngẫu nhiên
async function likeSharded(postId: number, userId: number) {
  await inTx(async (c) => { «shTx»
    if (!(await insertLike(c, postId, userId))) return; // trùng → không cộng «shTx»
    await c.query("UPDATE post_like_shards SET cnt = cnt + 1 WHERE post_id = $1 AND shard = $2", «shUpd»
      [postId, Math.floor(Math.random() * 16)]); «shUpd»
  });
}

// Cách 3: đếm trong Redis, flush xuống Postgres theo lô
const INCR_LUA = \` «lua»
  if redis.call('EXISTS', KEYS[1]) == 1 then redis.call('INCRBY', KEYS[1], ARGV[1]) end «lua»
  return redis.call('INCRBY', KEYS[2], ARGV[1])\`; // KEYS: likes (hiển thị), pending (chờ flush) «lua»

async function likeRedis(postId: number, userId: number) {
  const isNew = await inTx((c) => insertLike(c, postId, userId)); «rdIns»
  if (!isNew) return; // trùng → không đếm «rdIns»
  await redis.eval(INCR_LUA, 2, \`post:\${postId}:likes\`, \`post:\${postId}:pending\`, 1); // vài µs, không khoá dòng nào «rdIncr»
}

// Flusher: chạy mỗi 5 giây, gom phần chênh thành MỘT câu UPDATE
async function flushLikes(postId: number) {
  const delta = Number(await redis.getdel(\`post:\${postId}:pending\`)); // lấy và xoá, atomic «flushGet»
  if (!delta) return; «flushGet»
  await pool.query("UPDATE posts SET like_count = like_count + $1 WHERE id = $2", [delta, postId]); «flushUpd»
} // chết ở giữa = mất delta, job đối soát sẽ sửa «flushUpd»

// Đọc số like: Redis trước; miss (Redis vừa restart) thì nạp lại, chấp nhận gần đúng
async function readLikes(postId: number): Promise<number> {
  const hit = await redis.get(\`post:\${postId}:likes\`); «rdRead»
  if (hit !== null) return Number(hit); «rdRead»
  const { rows } = await pool.query("SELECT like_count FROM posts WHERE id = $1", [postId]); «rdWarm»
  const n = Number(rows[0].like_count) + Number((await redis.get(\`post:\${postId}:pending\`)) ?? 0); «rdWarm»
  await redis.set(\`post:\${postId}:likes\`, n, "EX", 3600, "NX"); «rdWarm»
  return n;
}

// Bỏ like: chỉ trừ khi thật sự xoá được một dòng
async function unlike(postId: number, userId: number) {
  const r = await pool.query("DELETE FROM likes WHERE post_id = $1 AND user_id = $2", [postId, userId]); «unDel»
  if (r.rowCount === 0) return; // chưa like → không trừ «unDel»
  await redis.eval(INCR_LUA, 2, \`post:\${postId}:likes\`, \`post:\${postId}:pending\`, -1); // pending có thể âm «unDec»
}
`,
  },
  java: {
    file: 'LikeService.java',
    source: `// LikeService.java: like bài viết, từ ngây thơ tới chịu tải (JdbcTemplate + Spring Data Redis)
@Service
@RequiredArgsConstructor
class LikeService {
  private final JdbcTemplate jdbc;
  private final StringRedisTemplate redis;
  private final TransactionTemplate tx;

  // ❌ Ngây thơ 1: đọc, cộng trong app, ghi lại
  void likeNaive(long postId) {
    long n = jdbc.queryForObject("SELECT like_count FROM posts WHERE id = ?", Long.class, postId); «rmwRead»
    n = n + 1; // khoảng hở: request khác cũng đang cầm giá trị cũ «rmwGap»
    jdbc.update("UPDATE posts SET like_count = ? WHERE id = ?", n, postId); «rmwWrite»
  }

  // ⚠️ Ngây thơ 2: để Postgres tự cộng. Không mất like, nhưng mọi like xếp hàng trên MỘT dòng
  void likeAtomic(long postId) {
    jdbc.update("UPDATE posts SET like_count = like_count + 1 WHERE id = ?", postId); «atomic»
  }

  // ✅ Nền chung: bảng likes là nguồn sự thật, PRIMARY KEY chặn like trùng
  boolean insertLike(long postId, long userId) {
    int n = jdbc.update(""" «insLike»
        INSERT INTO likes (post_id, user_id) VALUES (?, ?)
        ON CONFLICT (post_id, user_id) DO NOTHING""", postId, userId); «insLike»
    return n == 1; // false: đã like rồi (double-click, retry) «insLike»
  }

  // Cách 1: không giữ bộ đếm. Ghi chỉ là INSERT, đọc thì COUNT(*) + cache 10 giây
  long countLikes(long postId) {
    String hit = redis.opsForValue().get("likecache:" + postId); «countCache»
    if (hit != null) return Long.parseLong(hit); // cache hit: không đụng DB «countCache»
    long n = jdbc.queryForObject("SELECT count(*) FROM likes WHERE post_id = ?", Long.class, postId); «countSql»
    redis.opsForValue().set("likecache:" + postId, Long.toString(n), Duration.ofSeconds(10)); // cũ tối đa 10 giây «countSet»
    return n;
  }

  // Cách 2: bộ đếm chia 16 dòng, mỗi like cộng vào một dòng ngẫu nhiên
  void likeSharded(long postId, long userId) {
    tx.executeWithoutResult(st -> { «shTx»
      if (!insertLike(postId, userId)) return; // trùng → không cộng «shTx»
      jdbc.update("UPDATE post_like_shards SET cnt = cnt + 1 WHERE post_id = ? AND shard = ?", «shUpd»
          postId, ThreadLocalRandom.current().nextInt(16)); «shUpd»
    });
  }

  // Cách 3: đếm trong Redis, flush xuống Postgres theo lô
  static final RedisScript<Long> INCR = RedisScript.of(""" «lua»
      if redis.call('EXISTS', KEYS[1]) == 1 then redis.call('INCRBY', KEYS[1], ARGV[1]) end «lua»
      return redis.call('INCRBY', KEYS[2], ARGV[1])""", Long.class); // KEYS: likes, pending «lua»

  void likeRedis(long postId, long userId) {
    Boolean isNew = tx.execute(st -> insertLike(postId, userId)); «rdIns»
    if (!Boolean.TRUE.equals(isNew)) return; // trùng → không đếm «rdIns»
    redis.execute(INCR, List.of("post:" + postId + ":likes", "post:" + postId + ":pending"), "1"); // vài µs «rdIncr»
  }

  @Scheduled(fixedDelay = 5000) // Flusher: mỗi 5 giây, gom phần chênh thành MỘT câu UPDATE
  void flushLikes() {
    for (long postId : hotPostIds()) {
      String d = redis.opsForValue().getAndDelete("post:" + postId + ":pending"); // lấy và xoá, atomic «flushGet»
      if (d == null || d.equals("0")) continue; «flushGet»
      jdbc.update("UPDATE posts SET like_count = like_count + ? WHERE id = ?", Long.parseLong(d), postId); «flushUpd»
    } // chết ở giữa = mất delta, job đối soát sẽ sửa «flushUpd»
  }

  // Đọc số like: Redis trước; miss (Redis vừa restart) thì nạp lại, chấp nhận gần đúng
  long readLikes(long postId) {
    String hit = redis.opsForValue().get("post:" + postId + ":likes"); «rdRead»
    if (hit != null) return Long.parseLong(hit); «rdRead»
    long n = jdbc.queryForObject("SELECT like_count FROM posts WHERE id = ?", Long.class, postId); «rdWarm»
    String p = redis.opsForValue().get("post:" + postId + ":pending"); «rdWarm»
    n += p == null ? 0 : Long.parseLong(p); «rdWarm»
    redis.opsForValue().setIfAbsent("post:" + postId + ":likes", Long.toString(n), Duration.ofHours(1)); «rdWarm»
    return n;
  }

  // Bỏ like: chỉ trừ khi thật sự xoá được một dòng
  void unlike(long postId, long userId) {
    int n = jdbc.update("DELETE FROM likes WHERE post_id = ? AND user_id = ?", postId, userId); «unDel»
    if (n == 0) return; // chưa like → không trừ «unDel»
    redis.execute(INCR, List.of("post:" + postId + ":likes", "post:" + postId + ":pending"), "-1"); // pending có thể âm «unDec»
  }
}
`,
  },
  csharp: {
    file: 'LikeService.cs',
    source: `// LikeService.cs: like bài viết, từ ngây thơ tới chịu tải (Npgsql + Dapper + StackExchange.Redis)
public class LikeService(NpgsqlDataSource ds, IDatabase redis)
{
    // ❌ Ngây thơ 1: đọc, cộng trong app, ghi lại
    public async Task LikeNaive(long postId) {
        await using var db = await ds.OpenConnectionAsync();
        var n = await db.ExecuteScalarAsync<long>("SELECT like_count FROM posts WHERE id = @postId", new { postId }); «rmwRead»
        n = n + 1; // khoảng hở: request khác cũng đang cầm giá trị cũ «rmwGap»
        await db.ExecuteAsync("UPDATE posts SET like_count = @n WHERE id = @postId", new { n, postId }); «rmwWrite»
    }

    // ⚠️ Ngây thơ 2: để Postgres tự cộng. Không mất like, nhưng mọi like xếp hàng trên MỘT dòng
    public async Task LikeAtomic(long postId) {
        await using var db = await ds.OpenConnectionAsync();
        await db.ExecuteAsync("UPDATE posts SET like_count = like_count + 1 WHERE id = @postId", new { postId }); «atomic»
    }

    // ✅ Nền chung: bảng likes là nguồn sự thật, PRIMARY KEY chặn like trùng
    static async Task<bool> InsertLike(NpgsqlConnection db, NpgsqlTransaction tx, long postId, long userId) =>
        await db.ExecuteAsync(""" «insLike»
            INSERT INTO likes (post_id, user_id) VALUES (@postId, @userId)
            ON CONFLICT (post_id, user_id) DO NOTHING """, new { postId, userId }, tx) == 1; // false: đã like rồi «insLike»

    // Cách 1: không giữ bộ đếm. Ghi chỉ là INSERT, đọc thì COUNT(*) + cache 10 giây
    public async Task<long> CountLikes(long postId) {
        var hit = await redis.StringGetAsync($"likecache:{postId}"); «countCache»
        if (hit.HasValue) return (long)hit; // cache hit: không đụng DB «countCache»
        await using var db = await ds.OpenConnectionAsync();
        var n = await db.ExecuteScalarAsync<long>("SELECT count(*) FROM likes WHERE post_id = @postId", new { postId }); «countSql»
        await redis.StringSetAsync($"likecache:{postId}", n, TimeSpan.FromSeconds(10)); // cũ tối đa 10 giây «countSet»
        return n;
    }

    // Cách 2: bộ đếm chia 16 dòng, mỗi like cộng vào một dòng ngẫu nhiên
    public async Task LikeSharded(long postId, long userId) {
        await using var db = await ds.OpenConnectionAsync();
        await using var tx = await db.BeginTransactionAsync(); «shTx»
        if (!await InsertLike(db, tx, postId, userId)) return; // trùng → không cộng «shTx»
        await db.ExecuteAsync("UPDATE post_like_shards SET cnt = cnt + 1 WHERE post_id = @postId AND shard = @s", «shUpd»
            new { postId, s = Random.Shared.Next(16) }, tx); «shUpd»
        await tx.CommitAsync();
    }

    // Cách 3: đếm trong Redis, flush xuống Postgres theo lô
    const string IncrLua = """ «lua»
        if redis.call('EXISTS', KEYS[1]) == 1 then redis.call('INCRBY', KEYS[1], ARGV[1]) end «lua»
        return redis.call('INCRBY', KEYS[2], ARGV[1]) """; // KEYS: likes (hiển thị), pending (chờ flush) «lua»
    static RedisKey[] Keys(long id) => [$"post:{id}:likes", $"post:{id}:pending"];

    public async Task LikeRedis(long postId, long userId) {
        await using var db = await ds.OpenConnectionAsync();
        await using var tx = await db.BeginTransactionAsync(); «rdIns»
        if (!await InsertLike(db, tx, postId, userId)) return; // trùng → không đếm «rdIns»
        await tx.CommitAsync(); «rdIns»
        await redis.ScriptEvaluateAsync(IncrLua, Keys(postId), [1]); // vài µs, không khoá dòng nào «rdIncr»
    }

    // Flusher: chạy mỗi 5 giây (BackgroundService), gom phần chênh thành MỘT câu UPDATE
    public async Task FlushLikes(long postId) {
        var d = await redis.StringGetDeleteAsync($"post:{postId}:pending"); // lấy và xoá, atomic «flushGet»
        if (!d.HasValue || (long)d == 0) return; «flushGet»
        await using var db = await ds.OpenConnectionAsync();
        await db.ExecuteAsync("UPDATE posts SET like_count = like_count + @d WHERE id = @postId", new { d = (long)d, postId }); «flushUpd»
    } // chết ở giữa = mất delta, job đối soát sẽ sửa «flushUpd»

    // Đọc số like: Redis trước; miss (Redis vừa restart) thì nạp lại, chấp nhận gần đúng
    public async Task<long> ReadLikes(long postId) {
        var hit = await redis.StringGetAsync($"post:{postId}:likes"); «rdRead»
        if (hit.HasValue) return (long)hit; «rdRead»
        await using var db = await ds.OpenConnectionAsync();
        var n = await db.ExecuteScalarAsync<long>("SELECT like_count FROM posts WHERE id = @postId", new { postId }); «rdWarm»
        n += (long?)await redis.StringGetAsync($"post:{postId}:pending") ?? 0; «rdWarm»
        await redis.StringSetAsync($"post:{postId}:likes", n, TimeSpan.FromHours(1), When.NotExists); «rdWarm»
        return n;
    }

    // Bỏ like: chỉ trừ khi thật sự xoá được một dòng
    public async Task Unlike(long postId, long userId) {
        await using var db = await ds.OpenConnectionAsync();
        var n = await db.ExecuteAsync("DELETE FROM likes WHERE post_id = @postId AND user_id = @userId", new { postId, userId }); «unDel»
        if (n == 0) return; // chưa like → không trừ «unDel»
        await redis.ScriptEvaluateAsync(IncrLua, Keys(postId), [-1]); // pending có thể âm «unDec»
    }
}
`,
  },
  rust: {
    file: 'likes.rs',
    source: `// likes.rs: like bài viết, từ ngây thơ tới chịu tải (sqlx + redis-rs, anyhow::Result)

// ❌ Ngây thơ 1: đọc, cộng trong app, ghi lại
async fn like_naive(db: &PgPool, post_id: i64) -> Result<()> {
    let n: i64 = sqlx::query_scalar("SELECT like_count FROM posts WHERE id = $1") «rmwRead»
        .bind(post_id).fetch_one(db).await?; «rmwRead»
    let n = n + 1; // khoảng hở: request khác cũng đang cầm giá trị cũ «rmwGap»
    sqlx::query("UPDATE posts SET like_count = $1 WHERE id = $2").bind(n).bind(post_id).execute(db).await?; «rmwWrite»
    Ok(())
}

// ⚠️ Ngây thơ 2: để Postgres tự cộng. Không mất like, nhưng mọi like xếp hàng trên MỘT dòng
async fn like_atomic(db: &PgPool, post_id: i64) -> Result<()> {
    sqlx::query("UPDATE posts SET like_count = like_count + 1 WHERE id = $1").bind(post_id).execute(db).await?; «atomic»
    Ok(())
}

// ✅ Nền chung: bảng likes là nguồn sự thật, PRIMARY KEY chặn like trùng
async fn insert_like(tx: &mut PgConnection, post_id: i64, user_id: i64) -> Result<bool> {
    let r = sqlx::query("INSERT INTO likes (post_id, user_id) VALUES ($1, $2) \\ «insLike»
        ON CONFLICT (post_id, user_id) DO NOTHING").bind(post_id).bind(user_id).execute(tx).await?; «insLike»
    Ok(r.rows_affected() == 1) // false: đã like rồi (double-click, retry) «insLike»
}

// Cách 1: không giữ bộ đếm. Ghi chỉ là INSERT, đọc thì COUNT(*) + cache 10 giây
async fn count_likes(db: &PgPool, r: &mut ConnectionManager, post_id: i64) -> Result<i64> {
    let key = format!("likecache:{post_id}");
    if let Some(n) = r.get::<_, Option<i64>>(&key).await? { return Ok(n); } // cache hit «countCache»
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM likes WHERE post_id = $1") «countSql»
        .bind(post_id).fetch_one(db).await?; «countSql»
    let _: () = r.set_ex(&key, n, 10).await?; // số cũ tối đa 10 giây «countSet»
    Ok(n)
}

// Cách 2: bộ đếm chia 16 dòng, mỗi like cộng vào một dòng ngẫu nhiên
async fn like_sharded(db: &PgPool, post_id: i64, user_id: i64) -> Result<()> {
    let mut tx = db.begin().await?; «shTx»
    if !insert_like(&mut tx, post_id, user_id).await? { return Ok(()); } // trùng → không cộng «shTx»
    sqlx::query("UPDATE post_like_shards SET cnt = cnt + 1 WHERE post_id = $1 AND shard = $2") «shUpd»
        .bind(post_id).bind(rand::random_range(0..16i16)).execute(&mut *tx).await?; «shUpd»
    tx.commit().await?;
    Ok(())
}

// Cách 3: đếm trong Redis, flush xuống Postgres theo lô
static INCR: LazyLock<Script> = LazyLock::new(|| Script::new(r#" «lua»
  if redis.call('EXISTS', KEYS[1]) == 1 then redis.call('INCRBY', KEYS[1], ARGV[1]) end «lua»
  return redis.call('INCRBY', KEYS[2], ARGV[1])"#)); // KEYS: likes (hiển thị), pending (chờ flush) «lua»

async fn like_redis(db: &PgPool, r: &mut ConnectionManager, post_id: i64, user_id: i64) -> Result<()> {
    let mut tx = db.begin().await?; «rdIns»
    if !insert_like(&mut tx, post_id, user_id).await? { return Ok(()); } // trùng → không đếm «rdIns»
    tx.commit().await?; «rdIns»
    let _: i64 = INCR.key(format!("post:{post_id}:likes")).key(format!("post:{post_id}:pending")) «rdIncr»
        .arg(1).invoke_async(r).await?; // vài µs, không khoá dòng nào «rdIncr»
    Ok(())
}

// Flusher: chạy mỗi 5 giây (tokio::time::interval), gom phần chênh thành MỘT câu UPDATE
async fn flush_likes(db: &PgPool, r: &mut ConnectionManager, post_id: i64) -> Result<()> {
    let delta: Option<i64> = r.get_del(format!("post:{post_id}:pending")).await?; // lấy và xoá, atomic «flushGet»
    let Some(delta) = delta.filter(|d| *d != 0) else { return Ok(()) }; «flushGet»
    sqlx::query("UPDATE posts SET like_count = like_count + $1 WHERE id = $2") «flushUpd»
        .bind(delta).bind(post_id).execute(db).await?; // chết ở giữa = mất delta, đối soát sẽ sửa «flushUpd»
    Ok(())
}

// Đọc số like: Redis trước; miss (Redis vừa restart) thì nạp lại, chấp nhận gần đúng
async fn read_likes(db: &PgPool, r: &mut ConnectionManager, post_id: i64) -> Result<i64> {
    let key = format!("post:{post_id}:likes");
    if let Some(n) = r.get::<_, Option<i64>>(&key).await? { return Ok(n); } «rdRead»
    let n: i64 = sqlx::query_scalar("SELECT like_count FROM posts WHERE id = $1").bind(post_id).fetch_one(db).await?; «rdWarm»
    let p: Option<i64> = r.get(format!("post:{post_id}:pending")).await?; «rdWarm»
    let _: () = redis::cmd("SET").arg(&key).arg(n + p.unwrap_or(0)).arg("EX").arg(3600).arg("NX").query_async(r).await?; «rdWarm»
    Ok(n + p.unwrap_or(0))
}

// Bỏ like: chỉ trừ khi thật sự xoá được một dòng
async fn unlike(db: &PgPool, r: &mut ConnectionManager, post_id: i64, user_id: i64) -> Result<()> {
    let del = sqlx::query("DELETE FROM likes WHERE post_id = $1 AND user_id = $2") «unDel»
        .bind(post_id).bind(user_id).execute(db).await?; «unDel»
    if del.rows_affected() == 0 { return Ok(()); } // chưa like → không trừ «unDel»
    let _: i64 = INCR.key(format!("post:{post_id}:likes")).key(format!("post:{post_id}:pending")) «unDec»
        .arg(-1).invoke_async(r).await?; // pending có thể âm «unDec»
    Ok(())
}
`,
  },
};

const SQL = `-- likes.sql (PostgreSQL)
CREATE TABLE posts (
  id          bigint PRIMARY KEY,
  title       text   NOT NULL,
  like_count  bigint NOT NULL DEFAULT 0   -- số hiển thị: chỉ là dữ liệu dẫn xuất
);

-- Nguồn sự thật: mỗi (bài, người) tối đa một dòng
CREATE TABLE likes (
  post_id     bigint      NOT NULL REFERENCES posts (id),
  user_id     bigint      NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)          -- chặn like trùng, và là index cho count(*)
);

-- Cách 2: bộ đếm chia 16 dòng cho mỗi bài
CREATE TABLE post_like_shards (
  post_id  bigint   NOT NULL REFERENCES posts (id),
  shard    smallint NOT NULL,             -- 0..15
  cnt      bigint   NOT NULL DEFAULT 0,   -- có thể âm (unlike rơi vào shard khác)
  PRIMARY KEY (post_id, shard)
);
INSERT INTO post_like_shards (post_id, shard) SELECT 42, g FROM generate_series(0, 15) AS g;
SELECT coalesce(sum(cnt), 0) AS like_count FROM post_like_shards WHERE post_id = 42;
UPDATE post_like_shards SET cnt = cnt - 1 WHERE post_id = 42 AND shard = 7;  -- unlike: shard bất kỳ

-- Cách 1: đếm khi đọc (index-only scan trên PRIMARY KEY nếu visibility map còn mới)
SELECT count(*) FROM likes WHERE post_id = 42;

-- Đối soát định kỳ: tính lại từ nguồn sự thật
UPDATE posts p SET like_count = (SELECT count(*) FROM likes l WHERE l.post_id = p.id)
 WHERE p.id = 42;

-- Nhìn thấy hot row: ai đang chờ khoá dòng?
SELECT pid, wait_event_type, wait_event, now() - query_start AS waited, left(query, 50) AS q
  FROM pg_stat_activity WHERE wait_event_type = 'Lock';
`;

/* ---------------- Kịch bản ---------------- */

const FIX_NAME: Record<Fix, string> = {
  count: 'Cách 1: COUNT(*) + cache',
  sharded: 'Cách 2: 16 dòng đếm',
  redis: 'Cách 3: Redis + flush lô',
};
const parseFix = (v: unknown): Fix => (v === 'count' || v === 'sharded' ? v : 'redis');

const st = (v: string, tone: Tone = 'muted'): Stat => ({ v, tone });

function build(inputs: Record<string, unknown>) {
  const fix = parseFix(inputs.fix);
  const perMin = Math.max(2000, Math.min(60000, Number(inputs.rate ?? 20000) || 20000));
  const lps = perMin / 60;
  const dup = inputs.dup === true;
  const cName = dup ? 'C (An bấm lần 2)' : 'C (user 11)';
  const people = dup ? 2 : 3; // số người khác nhau trong 3 request
  const h1 = hot(lps);

  const r = recorder<S>({
    phase: '① Bài toán',
    mode: 'sim',
    lanes: ['A (user 7)', 'B (user 9)', cName],
    rows: [],
    posts: { count: BASE, lock: '–', hl: false },
    likes: [],
    likesTotal: null,
    redis: [],
    viz: 'none',
    queue: [],
    holder: '',
    shards: [],
    shardHl: [],
    vizNote: '',
    stats: {
      truth: st(fmt(BASE)),
      shown: st(fmt(BASE)),
      diff: st('0'),
      p99: st('–'),
      pool: st(`0/${POOL}`),
      dbw: st('–'),
    },
  });
  const row = (t: string, ...c: (Cell | null)[]) => r.state.rows.push({ t, c });
  const C = (t: string, tone?: Tone): Cell => ({ t, tone });
  const setTruth = (s: S, truth: number, shown: number) => {
    s.stats.truth = st(fmt(truth), 'ok');
    s.stats.shown = st(fmt(shown), shown === truth ? 'ok' : 'danger');
    const d = shown - truth;
    s.stats.diff = st(d === 0 ? '0' : d > 0 ? `+${fmt(d)}` : `−${fmt(-d)}`, d === 0 ? 'ok' : 'danger');
  };

  /* ---------- ① Bài toán ---------- */
  r.step(
    {
      title: `Bài viết hot: ${fmt(perMin)} like mỗi phút`,
      note: (
        <>
          <p>
            Một bài viết (post 42) đang viral. Lúc cao điểm có <b>{fmt(perMin)} like mỗi phút</b>, tức khoảng <b>{Math.round(lps)} like mỗi
            giây</b>, dồn vào <b>cùng một bài</b>. Hệ thống của bạn rất "junior-friendly": 3 instance API sau load balancer, một Postgres,
            một Redis. Mỗi instance có pool 20 kết nối DB, tổng <b>{POOL} kết nối</b>.
          </p>
          <p>
            Yêu cầu nghiệp vụ nghe đơn giản: mỗi người like một bài tối đa một lần, bỏ like được, và màn hình hiện số like "đủ đúng". Ta sẽ
            viết bản đầu tiên như một junior hay viết, cho chạy, xem nó hỏng ở đâu, rồi sửa từng bước.
          </p>
        </>
      ),
      log: log.app(`post 42: ${fmt(perMin)} like/phút ≈ ${Math.round(lps)} like/s · 3 instance · pool ${POOL}`),
    },
    (s) => {
      s.stats.dbw = st(`${Math.round(lps)}/s`, 'app');
    },
  );

  r.step(
    {
      title: 'Thiết kế đầu tiên: một cột like_count',
      note: (
        <>
          <p>
            Bản đầu tiên chỉ có bảng <code>posts</code> với cột <code>like_count</code>. Không có bảng ghi "ai đã like". Trang chủ đọc thẳng
            cột này để hiện số. Nhìn thì gọn: một dòng, một số.
          </p>
          <p>
            Hãy để ý hai câu hỏi ta chưa trả lời được: <i>"Nhiều request cùng cộng một lúc thì sao?"</i> và <i>"Người này đã like chưa?"</i>
          </p>
        </>
      ),
      code: 'likes.sql:2-6',
      log: log.app(`SELECT like_count FROM posts WHERE id = 42 → ${BASE}`),
    },
    (s) => {
      s.posts.hl = true;
    },
  );

  /* ---------- ② Code ngây thơ 1: đọc-cộng-ghi ---------- */
  r.step(
    {
      title: 'Code ngây thơ: SELECT, cộng 1 trong app, UPDATE',
      note: (
        <>
          <p>
            Handler đầu tiên: đọc <code>like_count</code>, cộng 1 bằng code ứng dụng, ghi số mới xuống. Chạy thử bằng tay, bấm một lần, số
            tăng 1. Test pass. Deploy.
          </p>
          <p>
            Vấn đề nằm ở <b>khoảng hở</b> giữa câu SELECT và câu UPDATE (khoảng {ms(GAP)}: một vòng mạng tới DB và quay lại). Trong khoảng
            đó, giá trị trong biến <code>n</code> của bạn có thể đã cũ.
          </p>
        </>
      ),
      code: 'likes:@rmwRead,@rmwGap,@rmwWrite',
      log: log.app('likeNaive: SELECT → n+1 → UPDATE SET like_count = n'),
    },
    (s) => {
      s.phase = '② Code ngây thơ: đọc, cộng, ghi';
      s.posts.hl = false;
      s.viz = 'gap';
      s.vizNote = 'SELECT … (khoảng hở 1,5 ms) … UPDATE';
    },
  );

  r.step(
    {
      title: `t = 0 ms: A, B${dup ? ' và lần bấm thứ 2 của An' : ', C'} cùng đọc ${fmt(BASE)}`,
      note: (
        <>
          <p>
            Ba request tới gần như cùng lúc, mỗi cái chạy ở một instance (hoặc một goroutine/thread khác nhau). Cả ba câu SELECT đều thấy{' '}
            <b>{fmt(BASE)}</b>. Ở mức <b>READ COMMITTED</b> (mặc định của Postgres) đây là hành vi đúng: SELECT đọc bản đã commit mới nhất
            và <b>không khoá</b> gì cả.
          </p>
          {dup && (
            <p>
              Request C không phải người thứ ba: đó là An bấm đúp (double-click), hoặc app tự retry sau khi mạng chập chờn. Code này không
              hề biết An đã like rồi.
            </p>
          )}
        </>
      ),
      code: 'likes:@rmwRead',
      log: [log.app(`A, B, C: SELECT like_count → ${BASE}`)],
    },
    () => {
      row('0,0', C(`SELECT → ${BASE}`), C(`SELECT → ${BASE}`), null);
      row('0,2', C(`n = ${BASE + 1}`), C(`n = ${BASE + 1}`), C(`SELECT → ${BASE}`));
    },
  );

  r.step(
    {
      title: `Cả ba cùng ghi ${fmt(BASE + 1)}: hai lượt like biến mất`,
      note: (
        <>
          <p>
            A ghi <code>like_count = {BASE + 1}</code>. B ghi đè cũng <code>{BASE + 1}</code>. C cũng vậy. Mỗi câu UPDATE đều "thành công",
            không có lỗi nào trong log. Nhưng ba lượt bấm chỉ làm số tăng 1.
          </p>
          <p>
            Đây là <b>lost update</b>: cập nhật của người này bị người kia ghi đè vì cả hai tính toán trên cùng một giá trị cũ. Mức
            READ COMMITTED không chặn được, vì ở góc nhìn của DB, mỗi câu lệnh riêng lẻ đều hợp lệ.
          </p>
        </>
      ),
      code: 'likes:@rmwWrite',
      log: [log.app(`A: UPDATE like_count = ${BASE + 1}`), log.warn(`B, C: UPDATE like_count = ${BASE + 1} (ghi đè)`)],
    },
    (s) => {
      row('1,5', C(`UPDATE = ${BASE + 1} ✓`, 'ok'), C(`UPDATE = ${BASE + 1}`, 'danger'), C(`n = ${BASE + 1}`));
      row('1,7', null, null, C(`UPDATE = ${BASE + 1}`, 'danger'));
      s.posts.count = BASE + 1;
      s.posts.hl = true;
      setTruth(s, BASE + people, BASE + 1);
    },
  );

  const lostPct = lostFrac(lps);
  r.step(
    {
      title: `Phóng to: 1 phút với ${Math.round(lps)} like/s`,
      note: (
        <>
          <p>
            Với {Math.round(lps)} request mỗi giây, xác suất một request khác chen vào khoảng hở {ms(GAP)} là khoảng{' '}
            <b>{Math.round(lostPct * 100)}%</b> (ước lượng thô: <code>1 − e^(−λ·hở)</code>). Sau một phút, {fmt(perMin)} người like nhưng số
            hiển thị chỉ tăng khoảng <b>{fmt(perMin * (1 - lostPct))}</b>.
          </p>
          <p>
            Nguy hiểm nhất: <b>không có lỗi nào</b>. Không exception, không log đỏ. Bạn chỉ phát hiện khi có người so số like với danh sách
            người đã like, hoặc khi chạy load test có kiểm tra kết quả.
          </p>
        </>
      ),
      code: 'likes:@rmwGap',
      log: log.warn(`ước lượng: mất ~${Math.round(lostPct * 100)}% lượt like mỗi phút`),
    },
    (s) => {
      s.posts.hl = false;
      s.posts.count = BASE + Math.round(perMin * (1 - lostPct));
      setTruth(s, BASE + perMin, s.posts.count);
      s.stats.p99 = st('~6 ms', 'ok');
      s.stats.pool = st(`${Math.max(1, Math.ceil((lps * 6) / 1000))}/${POOL}`, 'ok');
    },
  );

  /* ---------- ② Code ngây thơ 2: UPDATE +1 ---------- */
  r.step(
    {
      title: 'Sửa nhanh: để Postgres tự cộng (like_count + 1)',
      note: (
        <>
          <p>
            Bản sửa đầu tiên: bỏ SELECT, viết <code>UPDATE posts SET like_count = like_count + 1</code>. Phép cộng giờ chạy <b>bên trong DB</b>
            , trên giá trị mới nhất.
          </p>
          <p>
            Vì sao đúng? Trong Postgres, UPDATE lấy <b>khoá ghi trên dòng</b> (row lock) và giữ tới khi transaction commit. Request thứ hai
            muốn sửa cùng dòng phải <b>chờ</b>. Khi người trước commit, Postgres (ở READ COMMITTED) đọc lại bản mới nhất của dòng rồi mới
            tính <code>like_count + 1</code>. Không còn ai cộng trên số cũ.
          </p>
        </>
      ),
      code: 'likes:@atomic',
      log: log.app('likeAtomic: UPDATE posts SET like_count = like_count + 1 WHERE id = 42'),
    },
    (s) => {
      s.phase = '② Sửa nhanh: UPDATE +1 (hot row)';
      s.rows = [];
      s.posts.count = BASE;
      setTruth(s, BASE, BASE);
      s.stats.p99 = st('–');
      s.stats.pool = st(`0/${POOL}`);
      s.viz = 'lock';
      s.vizNote = '';
    },
  );

  r.step(
    {
      title: 'A giữ khoá dòng 42, B và C xếp hàng',
      note: (
        <>
          <p>
            A chạy UPDATE trước, giữ khoá dòng <code>posts.id = 42</code>. B và C gửi UPDATE gần như cùng lúc và bị <b>chặn</b>: trong{' '}
            <code>pg_stat_activity</code> bạn sẽ thấy chúng ở <code>wait_event_type = Lock</code>, <code>wait_event = transactionid</code>.
          </p>
          <p>
            Trong lúc chờ, mỗi request vẫn <b>giữ một kết nối DB</b> của pool. Kết nối đó không làm gì, chỉ ngồi đợi.
          </p>
        </>
      ),
      code: 'likes:@atomic',
      log: [log.app('A: UPDATE … (giữ khoá dòng 42)'), log.warn('B, C: chờ khoá (wait_event = transactionid)')],
    },
    (s) => {
      row('0,0', C('UPDATE +1 🔒', 'app'), C('UPDATE ⏳ chờ', 'danger'), C('UPDATE ⏳ chờ', 'danger'));
      s.holder = 'A';
      s.queue = ['B', 'C'];
      s.posts.lock = 'A giữ · 2 chờ';
      s.posts.hl = true;
      s.stats.pool = st(`3/${POOL}`, 'app');
    },
  );

  const atomicShown = BASE + 3;
  r.step(
    {
      title: `Lần lượt commit: ${fmt(BASE + 1)} → ${fmt(BASE + 2)} → ${fmt(BASE + 3)}`,
      note: (
        <>
          <p>
            A commit ở t ≈ {HOLD} ms, nhả khoá. B được chạy, đọc lại bản mới ({BASE + 1}) và ghi {BASE + 2}. Rồi tới C. Không mất lượt nào.
            Nhưng để ý: ba request <b>chạy nối đuôi</b>, không song song. Dòng 42 giờ là một cái cổng chỉ cho một người qua mỗi lần.
          </p>
          <p>
            Mỗi lượt giữ khoá khoảng <b>{HOLD} ms</b> (UPDATE, vòng mạng để gửi COMMIT, ghi WAL và fsync). Vậy một dòng chỉ chịu được tối đa
            khoảng <b>{MU} like mỗi giây</b>, dù máy DB có 32 core.
          </p>
        </>
      ),
      code: 'likes:@atomic',
      log: [log.ok(`A commit → ${BASE + 1}`), log.ok(`B commit → ${BASE + 2}`), log.ok(`C commit → ${BASE + 3}`)],
    },
    (s) => {
      row(`${HOLD}`, C(`COMMIT → ${BASE + 1}`, 'ok'), C('UPDATE +1 🔒', 'app'), C('⏳ chờ', 'danger'));
      row(`${2 * HOLD}`, null, C(`COMMIT → ${BASE + 2}`, 'ok'), C('UPDATE +1 🔒', 'app'));
      row(`${3 * HOLD}`, null, null, C(`COMMIT → ${BASE + 3}`, 'ok'));
      s.holder = '';
      s.queue = [];
      s.posts.lock = '–';
      s.posts.count = atomicShown;
      setTruth(s, BASE + people, atomicShown);
      s.stats.pool = st(`0/${POOL}`, 'ok');
      s.stats.p99 = st(`${3 * HOLD} ms`, 'app');
    },
  );

  r.step(
    {
      title: dup ? 'Double-click: An được đếm hai lần' : 'Còn một lỗ: ai đã like?',
      note: dup ? (
        <>
          <p>
            Số tăng 3, nhưng chỉ có <b>2 người</b> like. Lượt bấm thứ hai của An (double-click, hoặc app retry khi timeout) được cộng như một
            like mới. Ngược lại, khi An bỏ like thì code trừ 1 dù An có thể chưa từng like.
          </p>
          <p>
            Phép cộng atomic chỉ giải quyết chuyện "cộng cho đúng". Nó không trả lời được <i>"người này đã like chưa?"</i>. Muốn idempotent
            (bấm nhiều lần = một lần) thì phải <b>lưu từng lượt like</b> và để DB chặn trùng.
          </p>
        </>
      ) : (
        <>
          <p>
            Lần này 3 người khác nhau nên số đúng. Nhưng nếu An bấm đúp, hoặc app retry khi timeout, code vẫn cộng thêm 1. Khi An bỏ like, code
            trừ 1 dù An có thể chưa từng like. Màn hình cũng không biết tô đỏ trái tim cho ai.
          </p>
          <p>
            Phép cộng atomic chỉ giải quyết "cộng cho đúng". Muốn idempotent (bấm nhiều lần = một lần) thì phải <b>lưu từng lượt like</b> và
            để DB chặn trùng. Bật "Bấm like hai lần" để xem lỗi này.
          </p>
        </>
      ),
      code: 'likes:@atomic',
      log: dup ? log.warn(`2 người, like_count +3 (An bị đếm 2 lần)`) : log.warn('không có bảng likes: không chặn được like trùng'),
    },
    (s) => {
      s.posts.hl = true;
      if (dup) s.rows[s.rows.length - 1].c[2] = C(`+1 (trùng!) → ${BASE + 3}`, 'danger');
    },
  );

  r.step(
    {
      title: h1.over ? `${Math.round(lps)} like/s trên MỘT dòng: hàng đợi khoá phình ra` : `${Math.round(lps)} like/s: hàng đợi khoá còn ngắn`,
      note: h1.over ? (
        <>
          <p>
            Dòng 42 chỉ cho qua khoảng {MU} commit mỗi giây, mà like tới {Math.round(lps)} mỗi giây. Mỗi giây có thêm khoảng{' '}
            <b>{h1.backlog} request</b> phải xếp hàng chờ khoá. Hàng đợi không bao giờ ngắn lại chừng nào bài còn hot.
          </p>
          <p>
            Đây là <b>hot row</b>: tải không chia đều cho nhiều dòng mà dồn vào một chỗ. Thêm CPU, thêm instance API đều vô ích, vì nút thắt là
            khoá trên đúng một dòng.
          </p>
        </>
      ) : (
        <>
          <p>
            Dòng 42 cho qua khoảng {MU} commit mỗi giây. Với {Math.round(lps)} like/s, dòng bận khoảng <b>{Math.round(h1.rho * 100)}%</b> thời
            gian, thời gian chờ khoá p99 khoảng <b>{h1.p99}</b>. Vẫn ổn.
          </p>
          <p>
            Nhưng khi tải vượt khoảng {MU} like/s, hàng đợi sẽ phình ra không giới hạn. Kéo thanh "Like mỗi phút" lên trên 15.000 để thấy
            hot row thật sự.
          </p>
        </>
      ),
      code: 'likes.sql:35-36',
      log: h1.over
        ? log.warn(`cần ${Math.round(lps)} commit/s, dòng 42 chỉ cho ~${MU}/s → +${h1.backlog} chờ mỗi giây`)
        : log.ok(`dòng 42 bận ${Math.round(h1.rho * 100)}%, p99 chờ khoá ${h1.p99}`),
    },
    (s) => {
      s.posts.hl = true;
      s.rows = [];
      row('0 s', C(`${Math.round(lps)} UPDATE/s`, 'app'), C(`dòng 42: ${MU}/s`, h1.over ? 'danger' : 'ok'), C(h1.over ? `+${h1.backlog} chờ/s` : 'hàng ngắn', h1.over ? 'danger' : 'ok'));
      if (h1.over) {
        s.holder = 'tx#1';
        s.queue = ['#2', '#3', '#4', '#5', '#6', '#7', '…'];
        s.posts.lock = `giữ · ${h1.backlog}+ chờ`;
        s.vizNote = `+${h1.backlog} request chờ mỗi giây`;
        s.stats.p99 = st('tăng dần…', 'danger');
        s.stats.pool = st(`${Math.min(POOL, h1.backlog)}/${POOL}`, 'danger');
      } else {
        s.holder = 'tx#1';
        s.queue = h1.rho > 0.5 ? ['#2'] : [];
        s.posts.lock = `bận ${Math.round(h1.rho * 100)}%`;
        s.vizNote = `dòng bận ${Math.round(h1.rho * 100)}% thời gian`;
        s.stats.p99 = st(h1.p99, 'ok');
        s.stats.pool = st(`${h1.pool}/${POOL}`, 'ok');
      }
      s.stats.dbw = st(`${Math.round(lps)}/s`, h1.over ? 'danger' : 'app');
    },
  );

  r.step(
    {
      title: h1.over ? 'Pool cạn: cả trang chủ chậm theo' : 'Chưa cháy, nhưng đã thấy giới hạn',
      note: h1.over ? (
        <>
          <p>
            Chỉ sau chưa tới một giây, <b>{POOL}/{POOL} kết nối</b> đều đang giữ một UPDATE đứng chờ khoá. Request <code>GET /feed</code>,{' '}
            <code>POST /comments</code>, kể cả health check có đụng DB cũng không lấy được kết nối. Sau 5 giây chờ pool, chúng nhận lỗi timeout.
          </p>
          <p>
            Một bài viết hot đã kéo sập <b>toàn bộ app</b>. Đây là bài học quan trọng: một chỗ tranh chấp nhỏ, cộng với pool kết nối dùng
            chung, thành sự cố lan rộng. p99 của like lên tới <b>{h1.p99}</b>, khoảng {h1.backlog} request/s bị lỗi.
          </p>
        </>
      ) : (
        <>
          <p>
            Ở {Math.round(lps)} like/s hệ thống vẫn chịu được: cần khoảng <b>{h1.pool}</b> kết nối cùng lúc, p99 khoảng {h1.p99}. Nhưng
            ta đã biết trần: khoảng {MU} like/s cho mỗi bài. Một bài viral gấp đôi hôm nay là pool cạn, và các API khác chết theo.
          </p>
          <p>Và lỗi like trùng vẫn còn. Phần tiếp theo sửa cả hai.</p>
        </>
      ),
      code: 'likes:@atomic',
      log: h1.over
        ? [log.warn(`pool ${POOL}/${POOL}: GET /feed chờ kết nối…`), log.warn('timeout acquiring connection after 5000 ms')]
        : log.app(`pool cần ~${h1.pool}/${POOL} kết nối`),
    },
    (s) => {
      if (h1.over) {
        row('1 s', C('GET /feed ⏳ pool', 'danger'), C('POST /comment ⏳', 'danger'), C('health ⏳', 'danger'));
        row('5 s', C('timeout 5 s ✗', 'danger'), C('timeout 5 s ✗', 'danger'), C('503', 'danger'));
        s.stats.p99 = st(h1.p99, 'danger');
        s.stats.pool = st(`${POOL}/${POOL}`, 'danger');
      }
    },
  );

  /* ---------- ③ Nền chung: bảng likes ---------- */
  const likeRows = (s: S) => {
    s.likes = [
      { uid: '7', note: 'mới ✓', tone: 'ok' },
      { uid: '9', note: 'mới ✓', tone: 'ok' },
      dup ? { uid: '7', note: 'trùng → 0 dòng', tone: 'danger' } : { uid: '11', note: 'mới ✓', tone: 'ok' },
    ];
    s.likesTotal = BASE + people;
  };
  r.step(
    {
      title: 'Nền chung: bảng likes với PRIMARY KEY (post_id, user_id)',
      note: (
        <>
          <p>
            Mọi cách sửa đều bắt đầu từ đây: lưu <b>từng lượt like</b> thành một dòng. <code>PRIMARY KEY (post_id, user_id)</code> đảm bảo mỗi
            người tối đa một dòng cho mỗi bài. <code>INSERT … ON CONFLICT DO NOTHING</code> trả về số dòng chèn được: 1 là like mới, 0 là
            trùng.
          </p>
          <p>
            {dup ? (
              <>
                Lần bấm thứ hai của An trả về <b>0 dòng</b>: không cộng gì cả. Nếu hai lần bấm của An tới cùng lúc, câu INSERT thứ hai chờ
                câu thứ nhất commit rồi mới thấy trùng, nên vẫn đúng.
              </>
            ) : (
              <>Ba INSERT là ba dòng khác nhau nên không ai chờ ai (khác với UPDATE cùng một dòng).</>
            )}{' '}
            Bảng này là <b>nguồn sự thật</b>. Con số đếm chỉ là dữ liệu dẫn xuất: sai thì tính lại được.
          </p>
        </>
      ),
      code: 'likes:@insLike',
      log: dup ? [log.ok('A, B: INSERT → 1 dòng'), log.warn('C (An lần 2): ON CONFLICT → 0 dòng, bỏ qua')] : log.ok('A, B, C: INSERT → 1 dòng mỗi cái'),
    },
    (s) => {
      s.phase = `③ ${FIX_NAME[fix]}`;
      s.rows = [];
      s.holder = '';
      s.queue = [];
      s.posts = { count: BASE, lock: '–', hl: false };
      s.viz = 'none';
      s.vizNote = '';
      row('0,0', C('INSERT → 1 dòng', 'ok'), C('INSERT → 1 dòng', 'ok'), dup ? C('INSERT → 0 (trùng)', 'danger') : C('INSERT → 1 dòng', 'ok'));
      likeRows(s);
      s.stats.truth = st(fmt(BASE + people), 'ok');
      s.stats.shown = st(fmt(BASE), 'muted');
      s.stats.diff = st('chưa đếm', 'muted');
      s.stats.p99 = st('~3 ms', 'ok');
      s.stats.pool = st(`3/${POOL}`, 'ok');
      s.stats.dbw = st(`${Math.round(lps)} INSERT/s`, 'ok');
    },
  );

  const truth = BASE + people;
  const finalCount = truth;

  /* ---------- ③ Cách sửa ---------- */
  if (fix === 'count') {
    r.step(
      {
        title: 'Cách 1: bỏ luôn bộ đếm, COUNT(*) khi cần',
        note: (
          <>
            <p>
              Cách đơn giản nhất: không giữ cột <code>like_count</code> nữa. Ghi chỉ là một câu INSERT vào bảng likes. Khi cần số like thì{' '}
              <code>SELECT count(*) FROM likes WHERE post_id = 42</code>. Không còn dòng nào bị tranh chấp lúc ghi, và số luôn đúng tuyệt
              đối.
            </p>
            <p>
              Postgres đếm bằng cách quét phần index <code>(post_id, …)</code> của PRIMARY KEY (index-only scan nếu visibility map còn mới,
              tức VACUUM chạy đều).
            </p>
          </>
        ),
        code: 'likes.sql:28',
        log: log.app(`SELECT count(*) FROM likes WHERE post_id = 42 → ${truth}`),
      },
      (s) => {
        s.viz = 'count';
        s.vizNote = `${fmt(truth)} entry · ~0,1 ms`;
        row('0,5', C('đọc: count(*)', 'app'), C(`→ ${fmt(truth)}`, 'ok'), null);
        s.posts.lock = 'không dùng';
        setTruth(s, truth, truth);
        s.stats.dbw = st(`${Math.round(lps)} INSERT/s`, 'ok');
      },
    );
    r.step(
      {
        title: 'Nhưng bài có 1,2 triệu like thì COUNT(*) chậm',
        note: (
          <>
            <p>
              Hôm nay bài có {fmt(truth)} like, đếm mất chưa tới 1 ms. Một tuần sau bài có <b>1,2 triệu</b> like: mỗi lần đếm phải duyệt 1,2
              triệu entry của index, cỡ <b>50–100 ms</b> CPU của DB.
            </p>
            <p>
              Bài viral thì cũng được <b>xem</b> nhiều: giả sử 5.000 lượt xem mỗi giây, mỗi lượt xem một COUNT(*). 5.000 × 80 ms = 400 giây
              CPU mỗi giây. Không DB nào chịu nổi. Ghi thì rẻ, nhưng đọc thành nút thắt.
            </p>
          </>
        ),
        code: 'likes.sql:28',
        log: log.warn('1,2 triệu like × 5.000 lượt xem/s → count(*) ~80 ms mỗi lần'),
      },
      (s) => {
        s.vizNote = '1,2 triệu entry · ~80 ms';
        row('7 ngày', C('5.000 view/s', 'app'), C('count(*) ~80 ms', 'danger'), C('DB CPU 100%', 'danger'));
        s.stats.p99 = st('đọc ~80 ms', 'danger');
      },
    );
    r.step(
      {
        title: 'Cache con số 10 giây trong Redis',
        note: (
          <>
            <p>
              Cache-aside: đọc <code>likecache:42</code> trong Redis trước. Miss thì COUNT(*) một lần rồi <code>SET … EX 10</code>. Mỗi 10 giây,
              mỗi instance chỉ đếm khoảng một lần thay vì 5.000 lần mỗi giây.
            </p>
            <p>
              Cái giá: số hiển thị <b>cũ tối đa 10 giây</b>. Khi key vừa hết hạn, vài request có thể cùng miss và cùng đếm (cache stampede).
              Với 3 instance thì vài câu COUNT cùng lúc vẫn chịu được; nếu cần, dùng <code>SET lock NX PX</code> để chỉ một request đếm.
            </p>
          </>
        ),
        code: 'likes:@countCache,@countSql,@countSet',
        log: [log.app('GET likecache:42 → (nil)'), log.app(`count(*) → ${truth}; SET likecache:42 ${truth} EX 10`)],
      },
      (s) => {
        s.redis = [{ k: 'likecache:42', v: `${truth} (TTL 10 s)`, hl: true }];
        row('+0,1 s', C('GET → hit', 'ok'), C('GET → hit', 'ok'), C('GET → hit', 'ok'));
        s.stats.p99 = st('đọc ~0,3 ms', 'ok');
        s.stats.shown = st(`${fmt(truth)} (≤10 s)`, 'app');
      },
    );
    r.step(
      {
        title: 'Hiển thị "1,2K": người xem không cần số chính xác',
        note: (
          <>
            <p>
              Người xem thấy <b>{shortNum(truth)}</b> hay <b>1,2 Tr</b>, không ai đếm từng đơn vị. Đó là lý do ta dám cache 10 giây. Riêng
              người vừa bấm like thì cần thấy phản hồi ngay: app tự cộng 1 trên màn hình (optimistic UI), còn trạng thái "tim đỏ" thì đọc
              từ bảng likes theo <code>(post_id, user_id)</code>, rất rẻ vì đúng PRIMARY KEY.
            </p>
          </>
        ),
        code: 'likes:@countCache',
        log: log.app(`hiển thị: ${shortNum(truth)}`),
      },
      (s) => {
        s.redis[0].hl = false;
        s.stats.shown = st(shortNum(truth), 'ok');
      },
    );
    r.step(
      {
        title: 'Bỏ like: chỉ là xoá một dòng',
        note: (
          <p>
            <code>DELETE FROM likes WHERE post_id = 42 AND user_id = 9</code>. Không có bộ đếm nào để trừ, nên không có cách nào trừ sai.
            Cache hết hạn sau tối đa 10 giây là số đúng trở lại. Bấm bỏ like hai lần thì lần thứ hai xoá 0 dòng: idempotent tự nhiên.
          </p>
        ),
        code: 'likes:@unDel',
        log: log.ok('DELETE likes (42, 9) → 1 dòng; lần 2 → 0 dòng'),
      },
      (s) => {
        row('+3 s', null, C('DELETE → 1 dòng', 'app'), null);
        s.likes[1] = { uid: '9', note: 'đã xoá', tone: 'muted' };
        s.likesTotal = truth - 1;
        s.stats.truth = st(fmt(truth - 1), 'ok');
        s.stats.shown = st(`${fmt(truth)} (cũ ≤10 s)`, 'app');
        s.stats.diff = st('+1 tạm thời', 'app');
      },
    );
    r.step(
      {
        title: 'Cái giá của cách 1',
        note: (
          <>
            <p>
              <b>Được:</b> code ít nhất, luôn đúng, không hot row khi ghi ({Math.round(lps)} INSERT/s vào các dòng khác nhau là việc nhẹ với
              Postgres).
            </p>
            <p>
              <b>Mất:</b> chi phí đọc tăng theo số like của bài; phải có cache; số cũ vài giây. Hợp với bài có tới vài chục nghìn like. Bài
              hàng triệu like thì nên giữ một bộ đếm riêng: cách 2 hoặc 3.
            </p>
          </>
        ),
        log: log.ok('cách 1: đúng tuyệt đối, đọc tốn theo số like'),
      },
      (s) => {
        s.redis = [{ k: 'likecache:42', v: `${truth - 1} (đã làm mới)` }];
        setTruth(s, truth - 1, truth - 1);
        s.stats.shown = st(shortNum(truth - 1), 'ok');
      },
    );
  } else if (fix === 'sharded') {
    const sh = Array.from({ length: SHARDS }, (_, i) => 73 + ((i * 7) % 5));
    const sumSh = sh.reduce((a, b) => a + b, 0);
    sh[0] += BASE - sumSh; // tổng ban đầu đúng bằng BASE
    const h16 = hot(lps / SHARDS);
    r.step(
      {
        title: 'Cách 2: chia bộ đếm thành 16 dòng',
        note: (
          <>
            <p>
              Hot row là vì mọi like cùng sửa <b>một</b> dòng. Vậy chia ra: bảng <code>post_like_shards</code> có 16 dòng cho mỗi bài. Mỗi
              like chọn ngẫu nhiên một dòng để cộng 1. Số like thật = tổng 16 dòng.
            </p>
            <p>
              Lúc khởi tạo, ta chia {fmt(BASE)} like hiện có vào các shard (tổng vẫn bằng {fmt(BASE)}). Đây là kỹ thuật "sharded counter",
              chạy được ngay trên một Postgres, không cần thêm hạ tầng.
            </p>
          </>
        ),
        code: 'likes.sql:17-23',
        log: log.app('INSERT 16 dòng (post_id = 42, shard 0..15)'),
      },
      (s) => {
        s.viz = 'shards';
        s.shards = [...sh];
        s.vizNote = `tổng = ${fmt(BASE)}`;
        s.posts.lock = 'không dùng';
        s.stats.shown = st(fmt(BASE), 'muted');
      },
    );
    r.step(
      {
        title: dup ? 'A → shard 3, B → shard 11, An lần 2 bị chặn' : 'A → shard 3, B → shard 11, C trùng shard 3',
        note: (
          <>
            <p>
              Trong <b>cùng một transaction</b>: INSERT vào likes, nếu chèn được thì UPDATE một shard ngẫu nhiên. A rơi vào shard 3, B vào
              shard 11: hai dòng khác nhau, <b>không ai chờ ai</b>.
            </p>
            <p>
              {dup
                ? 'Lần bấm thứ hai của An: INSERT trả 0 dòng nên transaction không UPDATE shard nào.'
                : `C cũng rơi vào shard 3, nên phải chờ A commit (khoảng ${HOLD} ms). Va chạm vẫn có, nhưng hiếm hơn 16 lần.`}{' '}
              Vì INSERT và UPDATE cùng transaction, không bao giờ có like được lưu mà không được đếm, hay ngược lại.
            </p>
          </>
        ),
        code: 'likes:@shTx,@shUpd',
        log: dup
          ? [log.ok('A: shard 3 +1 · B: shard 11 +1'), log.warn('An lần 2: ON CONFLICT → không cộng')]
          : [log.ok('A: shard 3 +1 · B: shard 11 +1'), log.app(`C: shard 3 → chờ A ~${HOLD} ms rồi +1`)],
      },
      (s) => {
        row('0,1', C('shard 3 +1 🔒', 'app'), C('shard 11 +1 🔒', 'app'), dup ? C('bỏ qua (trùng)', 'muted') : C('shard 3 ⏳ chờ A', 'danger'));
        row(`${HOLD}`, C('COMMIT', 'ok'), C('COMMIT', 'ok'), dup ? null : C('shard 3 +1 🔒', 'app'));
        if (!dup) row(`${2 * HOLD}`, null, null, C('COMMIT', 'ok'));
        s.shards[3] += 1;
        s.shards[11] += 1;
        if (!dup) s.shards[3] += 1;
        s.shardHl = [3, 11];
        s.vizNote = `tổng = ${fmt(truth)}`;
      },
    );
    r.step(
      {
        title: 'Đọc: SUM 16 dòng',
        note: (
          <>
            <p>
              <code>SELECT sum(cnt) FROM post_like_shards WHERE post_id = 42</code> đọc đúng 16 dòng qua PRIMARY KEY: dưới 1 ms, và không tăng
              theo số like (khác cách 1). Đọc không cần khoá: MVCC cho phép đọc trong lúc người khác đang UPDATE.
            </p>
            <p>Muốn nhẹ hơn nữa thì vẫn cache con số vài giây trong Redis cho trang chủ.</p>
          </>
        ),
        code: 'likes.sql:24',
        log: log.ok(`SELECT sum(cnt) → ${truth}`),
      },
      (s) => {
        s.shardHl = [];
        s.posts.count = truth;
        setTruth(s, truth, truth);
        s.stats.p99 = st(`ghi ${h16.p99}`, 'ok');
      },
    );
    r.step(
      {
        title: `${Math.round(lps)} like/s chia 16: mỗi dòng ~${Math.round(lps / SHARDS)} like/s`,
        note: (
          <>
            <p>
              Mỗi shard chỉ nhận khoảng <b>{Math.round(lps / SHARDS)} like/s</b>, tức bận khoảng {Math.round(h16.rho * 100)}% thời gian. Thời
              gian chờ khoá p99 còn khoảng <b>{h16.p99}</b>, pool cần khoảng {h16.pool * SHARDS > POOL ? POOL : Math.max(1, Math.ceil((lps * 8) / 1000))}{' '}
              kết nối. Trần lý thuyết mới: khoảng {fmt(MU * SHARDS)} like/s cho một bài.
            </p>
            <p>
              Nhưng mỗi like vẫn là <b>một transaction ghi xuống Postgres</b> (INSERT + UPDATE + COMMIT + fsync WAL). {Math.round(lps)}{' '}
              transaction/s là nhẹ; 20.000/s thì disk và WAL thành giới hạn kế tiếp.
            </p>
          </>
        ),
        code: 'likes:@shUpd',
        log: log.ok(`mỗi shard ~${Math.round(lps / SHARDS)}/s, p99 chờ khoá ${h16.p99}`),
      },
      (s) => {
        s.shards = s.shards.map((v, i) => v + Math.round(perMin / SHARDS) + ((i * 5) % 3) - 1);
        const tot = s.shards.reduce((a, b) => a + b, 0);
        s.vizNote = `+${fmt(perMin)} like trong 1 phút`;
        s.posts.count = tot;
        setTruth(s, tot, tot);
        s.likesTotal = tot;
        s.stats.p99 = st(h16.p99, h16.over ? 'danger' : 'ok');
        s.stats.pool = st(`${Math.min(POOL, Math.max(1, Math.ceil((lps * 8) / 1000)))}/${POOL}`, 'ok');
        s.stats.dbw = st(`${Math.round(lps)} tx/s`, 'app');
      },
    );
    r.step(
      {
        title: 'Bỏ like: trừ 1 vào shard bất kỳ',
        note: (
          <>
            <p>
              DELETE dòng trong likes; nếu xoá được 1 dòng thì <code>cnt = cnt − 1</code> ở một shard ngẫu nhiên (không cần đúng shard lúc
              like). Một shard có thể xuống <b>số âm</b>, không sao: chỉ tổng là có ý nghĩa.
            </p>
            <p>Nếu DELETE trả 0 dòng (chưa like, hoặc bấm bỏ like hai lần) thì không trừ gì.</p>
          </>
        ),
        code: 'likes.sql:25',
        log: log.ok('DELETE likes (42, 9) → 1 dòng; shard 7 −1'),
      },
      (s) => {
        s.shards[7] -= 1;
        s.shardHl = [7];
        s.posts.count -= 1;
        s.likesTotal = (s.likesTotal ?? 0) - 1;
        s.likes[1] = { uid: '9', note: 'đã xoá', tone: 'muted' };
        setTruth(s, s.posts.count, s.posts.count);
        row('+1 phút', null, C('DELETE + shard 7 −1', 'app'), null);
      },
    );
    r.step(
      {
        title: 'Cái giá của cách 2',
        note: (
          <>
            <p>
              <b>Được:</b> vẫn chỉ dùng Postgres, số luôn đúng ngay (cùng transaction với bảng likes), tranh chấp giảm 16 lần.
            </p>
            <p>
              <b>Mất:</b> thêm một bảng, phải chọn số shard (bài thường 1 shard là đủ, bài hot cần 16 hoặc 64), mỗi like vẫn là một commit
              xuống DB. Nếu muốn bớt cả số lần ghi thì cần gộp ghi theo lô: cách 3.
            </p>
          </>
        ),
        log: log.ok('cách 2: đúng ngay, tranh chấp ÷16, vẫn 1 commit mỗi like'),
      },
      (s) => {
        s.shardHl = [];
      },
    );
  } else {
    const pend5 = Math.round(lps * 5);
    r.step(
      {
        title: 'Cách 3: INSERT likes, rồi đếm trong Redis',
        note: (
          <>
            <p>
              Ghi vào bảng likes như cũ (rẻ, không tranh chấp). Nếu INSERT chèn được 1 dòng, gọi Redis cộng 1 vào hai key:{' '}
              <code>post:42:likes</code> (số để hiển thị) và <code>post:42:pending</code> (phần chưa ghi xuống DB). Không còn ai UPDATE dòng{' '}
              <code>posts.id = 42</code> mỗi lần like.
            </p>
            <p>
              Redis chạy lệnh trên <b>một luồng</b>, từng lệnh một, nên INCR không bao giờ bị lost update. Mỗi lệnh mất vài micro giây: một
              Redis thường chịu cả trăm nghìn INCR mỗi giây.
            </p>
          </>
        ),
        code: 'likes:@rdIns,@rdIncr',
        log: dup
          ? [log.ok('A, B: INSERT 1 dòng → EVAL +1'), log.warn('An lần 2: INSERT 0 dòng → không gọi Redis')]
          : log.ok('A, B, C: INSERT 1 dòng → EVAL +1'),
      },
      (s) => {
        s.viz = 'redis';
        row('0,1', C('EVAL +1', 'app'), C('EVAL +1', 'app'), dup ? C('bỏ qua (trùng)', 'muted') : C('EVAL +1', 'app'));
        s.redis = [
          { k: 'post:42:likes', v: fmt(truth), hl: true },
          { k: 'post:42:pending', v: String(people), hl: true },
        ];
        s.posts.lock = 'không khoá';
        s.vizNote = `pending = ${people}`;
        s.stats.shown = st(fmt(truth), 'ok');
        s.stats.diff = st('0', 'ok');
        s.stats.dbw = st(`${Math.round(lps)} INSERT/s`, 'ok');
      },
    );
    r.step(
      {
        title: 'Script Lua: hai key, một bước atomic',
        note: (
          <>
            <p>
              Hai lệnh INCRBY được gói trong một <b>script Lua</b>. Redis chạy cả script như một lệnh duy nhất: không request nào chen vào giữa,
              không bao giờ có trạng thái "đã cộng likes mà chưa cộng pending".
            </p>
            <p>
              Dòng <code>EXISTS</code>: chỉ cộng vào key hiển thị nếu key đó đang có. Nếu Redis vừa restart và mất key, INCR sẽ tạo key mới
              bằng 1 và trang chủ hiện "1 like" cho một bài 1,2 triệu like. Thà để key vắng, lần đọc sau sẽ nạp lại từ DB.
            </p>
          </>
        ),
        code: 'likes:@lua',
        log: log.app('EVAL incr.lua 2 post:42:likes post:42:pending 1'),
      },
      (s) => {
        s.redis.forEach((k) => (k.hl = false));
      },
    );
    r.step(
      {
        title: `${Math.round(lps)} like/s: không ai chờ khoá nữa`,
        note: (
          <>
            <p>
              Mỗi like giờ là một INSERT (dòng riêng) và một lệnh Redis. Thời gian xử lý p99 khoảng <b>3 ms</b>, gần như không đổi dù tải tăng
              gấp 10. Pool chỉ cần vài kết nối. Trong 5 giây, pending tích lại khoảng <b>{fmt(pend5)}</b>.
            </p>
            <p>
              Dòng <code>posts.id = 42</code> không còn bị sửa mỗi lần like, nên không còn hot row. Nó chỉ được sửa bởi flusher, mỗi 5 giây
              một lần.
            </p>
          </>
        ),
        code: 'likes:@rdIncr',
        log: log.ok(`5 s: pending = ${fmt(pend5)}, p99 ~3 ms, không chờ khoá`),
      },
      (s) => {
        s.rows = [];
        row('0–5 s', C(`${fmt(pend5)} INSERT`, 'ok'), C(`${fmt(pend5)} EVAL`, 'ok'), C('0 UPDATE posts', 'ok'));
        s.redis = [
          { k: 'post:42:likes', v: fmt(truth + pend5 - people), hl: true },
          { k: 'post:42:pending', v: fmt(pend5), hl: true },
        ];
        s.likesTotal = truth + pend5 - people;
        s.vizNote = `pending = ${fmt(pend5)}`;
        s.stats.truth = st(fmt(truth + pend5 - people), 'ok');
        s.stats.shown = st(fmt(truth + pend5 - people), 'ok');
        s.stats.p99 = st('~3 ms', 'ok');
        s.stats.pool = st(`${Math.max(2, Math.ceil((lps * 3) / 1000))}/${POOL}`, 'ok');
      },
    );
    const afterFlush = truth + pend5 - people;
    r.step(
      {
        title: `t = 5 s: flusher gom ${fmt(pend5)} like thành MỘT câu UPDATE`,
        note: (
          <>
            <p>
              Mỗi 5 giây, một job nền gọi <code>GETDEL post:42:pending</code>: lấy giá trị và xoá key <b>trong một lệnh atomic</b>. Like tới ngay
              sau đó sẽ INCR vào key mới (bắt đầu từ 0), không bị lẫn vào lô vừa lấy.
            </p>
            <p>
              Rồi <code>UPDATE posts SET like_count = like_count + {pend5}</code>: một lần giữ khoá mỗi 5 giây thay vì {fmt(pend5)} lần. Cột{' '}
              <code>like_count</code> trong DB chậm hơn thực tế tối đa khoảng 5 giây.
            </p>
            <p>
              Chạy trên 3 instance thì flusher cũng chạy 3 bản; nhờ GETDEL atomic, chỉ một bản lấy được delta, hai bản kia nhận nil.
            </p>
          </>
        ),
        code: 'likes:@flushGet,@flushUpd',
        log: [log.app(`GETDEL post:42:pending → ${pend5}`), log.ok(`UPDATE posts SET like_count = like_count + ${pend5}`)],
      },
      (s) => {
        row('5 s', C('flusher: GETDEL', 'app'), C(`UPDATE +${fmt(pend5)}`, 'ok'), C('khoá ~4 ms / 5 s', 'ok'));
        s.redis = [
          { k: 'post:42:likes', v: fmt(afterFlush) },
          { k: 'post:42:pending', v: '(đã xoá)', hl: true },
        ];
        s.posts.count = afterFlush;
        s.posts.hl = true;
        s.posts.lock = 'flusher, 4 ms';
        s.vizNote = 'flush mỗi 5 s';
        s.stats.dbw = st(`${Math.round(lps)} INSERT/s`, 'ok');
      },
    );
    r.step(
      {
        title: `Đọc số: GET trong Redis, hiện "${shortNum(afterFlush)}"`,
        note: (
          <>
            <p>
              Trang chủ đọc <code>GET post:42:likes</code>: một lệnh, dưới 1 ms, không đụng DB. Hiển thị dạng rút gọn{' '}
              <b>{shortNum(afterFlush)}</b>.
            </p>
            <p>
              Nếu key vắng (Redis vừa restart, hoặc bài lâu không ai xem), đọc <code>like_count</code> từ DB cộng pending rồi{' '}
              <code>SET … NX</code>. Con số lúc này có thể lệch vài like: chấp nhận được với một số hiển thị.
            </p>
          </>
        ),
        code: 'likes:@rdRead,@rdWarm',
        log: log.app(`GET post:42:likes → ${afterFlush} → "${shortNum(afterFlush)}"`),
      },
      (s) => {
        s.posts.hl = false;
        s.posts.lock = '–';
        s.redis = [
          { k: 'post:42:likes', v: fmt(afterFlush), hl: true },
          { k: 'post:42:pending', v: '(trống)' },
        ];
        s.stats.shown = st(shortNum(afterFlush), 'ok');
      },
    );
    r.step(
      {
        title: 'Bỏ like: DELETE, rồi cộng −1',
        note: (
          <p>
            Bỏ like dùng chính script đó với tham số <code>-1</code>, nhưng <b>chỉ khi</b> DELETE xoá được một dòng. Bấm bỏ like hai lần thì
            lần hai xoá 0 dòng, không trừ thêm. Pending có thể âm (nhiều người bỏ like hơn like trong 5 giây); flusher cộng số âm vẫn đúng.
          </p>
        ),
        code: 'likes:@unDel,@unDec',
        log: log.ok('DELETE likes (42, 9) → 1 dòng → EVAL −1'),
      },
      (s) => {
        row('6 s', null, C('DELETE → EVAL −1', 'app'), null);
        s.likes[1] = { uid: '9', note: 'đã xoá', tone: 'muted' };
        s.likesTotal = afterFlush - 1;
        s.redis = [
          { k: 'post:42:likes', v: fmt(afterFlush - 1), hl: true },
          { k: 'post:42:pending', v: '-1', hl: true },
        ];
        setTruth(s, afterFlush - 1, afterFlush - 1);
        s.stats.shown = st(fmt(afterFlush - 1), 'ok');
      },
    );
    const lost = Math.round(lps * 3);
    r.step(
      {
        title: 'Sự cố: Redis restart, mất pending của 3 giây',
        note: (
          <>
            <p>
              Redis không bật AOF và bị restart ở giây thứ 8: <b>{fmt(lost)}</b> like trong pending chưa kịp flush thì mất. Cột{' '}
              <code>like_count</code> trong DB thiếu {fmt(lost)}. Nhưng bảng <b>likes vẫn đủ</b>: mỗi like đã được INSERT trước khi đụng tới
              Redis.
            </p>
            <p>
              Vì vậy chỉ cần một <b>job đối soát</b> (mỗi đêm, hoặc mỗi vài phút cho bài hot) tính lại <code>like_count</code> từ bảng likes.
              Flusher chết giữa GETDEL và UPDATE cũng mất delta theo cách tương tự, và cũng được sửa như vậy. Bật AOF{' '}
              <code>appendfsync everysec</code> thì chỉ mất tối đa khoảng 1 giây.
            </p>
          </>
        ),
        code: 'likes.sql:31-32',
        log: [log.warn(`Redis restart: mất pending ${lost}`), log.ok(`đối soát: like_count = count(*) → ${afterFlush - 1 + lost}`)],
      },
      (s) => {
        const tr = afterFlush - 1 + lost;
        row('8 s', C('Redis restart ✗', 'danger'), C(`mất pending ${fmt(lost)}`, 'danger'), C('likes vẫn đủ ✓', 'ok'));
        row('đêm', C('job đối soát', 'app'), C('count(*) từ likes', 'app'), C(`= ${fmt(tr)} ✓`, 'ok'));
        s.likesTotal = tr;
        s.redis = [
          { k: 'post:42:likes', v: `${fmt(tr)} (nạp lại)`, hl: true },
          { k: 'post:42:pending', v: '(trống)' },
        ];
        s.posts.count = tr;
        s.posts.hl = true;
        setTruth(s, tr, tr);
        s.vizNote = 'đối soát từ bảng likes';
      },
    );
  }

  /* ---------- ④ So sánh ---------- */
  r.step(
    {
      title: `So sánh các cách ở ${fmt(perMin)} like/phút`,
      note: (
        <>
          <p>
            Bảng bên trên tính cho tải hiện tại ({Math.round(lps)} like/s). Thời gian chờ khoá là ước lượng từ mô hình xếp hàng đơn giản (mỗi
            commit giữ khoá {HOLD} ms), đủ để so sánh thứ bậc, không thay được load test thật.
          </p>
          <p>
            Hai cột quan trọng nhất là "đúng không" và "chặn trùng không": chỉ khi có bảng likes với PRIMARY KEY thì mới đúng cả hai. Còn lại là
            chọn chỗ để trả giá: đọc chậm, thêm bảng, hay thêm Redis và chấp nhận trễ.
          </p>
        </>
      ),
      log: log.app('so sánh 5 cách'),
    },
    (s) => {
      s.phase = '④ So sánh và chọn';
      s.mode = 'compare';
      s.posts.hl = false;
    },
  );

  r.step(
    {
      title: 'Chọn cái nào khi nào?',
      note: (
        <>
          <ul>
            <li>
              <b>Luôn luôn</b>: bảng likes + <code>PRIMARY KEY (post_id, user_id)</code> + <code>ON CONFLICT DO NOTHING</code>. Đây là nguồn
              sự thật, chặn like trùng và cho phép đối soát.
            </li>
            <li>
              <b>App nhỏ, bài vài nghìn like</b>: cách 1 (COUNT + cache) hoặc UPDATE +1 cùng transaction với INSERT. Đơn giản là thắng.
            </li>
            <li>
              <b>Có bài hot, chỉ muốn dùng Postgres</b>: cách 2, 16 dòng đếm.
            </li>
            <li>
              <b>Bài viral, hàng nghìn like/s</b>: cách 3, Redis + flush lô + job đối soát.
            </li>
          </ul>
          <p>Thử đổi "Cách sửa", kéo "Like mỗi phút" lên 60.000 hoặc xuống 2.000, và bật "Bấm like hai lần" để so sánh.</p>
        </>
      ),
      log: log.ok(`đã chọn: ${FIX_NAME[fix]}`),
    },
    (s) => {
      setTruth(s, finalCount, finalCount);
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TL_MAX = 6;

function Tile({ label, s }: { label: string; s: Stat }) {
  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        border: `1.5px solid var(--c-${s.tone})`,
        background: `color-mix(in srgb, var(--c-${s.tone}) 10%, transparent)`,
        borderRadius: 10,
        padding: '4px 8px',
      }}
    >
      <div style={{ fontSize: 12.5, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</div>
      <div style={{ fontSize: 17, fontWeight: 700, color: `var(--c-${s.tone})`, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {s.v}
      </div>
    </div>
  );
}

const cellEl = (c: Cell | null) => (c ? <span style={{ color: c.tone ? `var(--c-${c.tone})` : undefined }}>{c.t}</span> : '');

function Compare({ lps }: { lps: number }) {
  const h1 = hot(lps);
  const h16 = hot(lps / SHARDS);
  const lost = Math.round(lostFrac(lps) * 100);
  const rows: { name: string; ok: string; dup: string; p99: string; dbw: string; lag: string; cx: string; fail: string; tone: Tone }[] = [
    { name: 'Đọc → +1 → ghi (app)', ok: `✗ mất ~${lost}%`, dup: '✗', p99: '~6 ms', dbw: `UPDATE ${Math.round(lps)}/s`, lag: '0', cx: 'thấp', fail: 'luôn sai khi song song', tone: 'danger' },
    { name: 'UPDATE +1 (một dòng)', ok: '✓', dup: '✗', p99: h1.p99, dbw: `UPDATE ${Math.round(lps)}/s`, lag: '0', cx: 'thấp', fail: `> ~${MU} like/s: pool cạn`, tone: h1.over ? 'danger' : 'app' },
    { name: '1 · likes + COUNT + cache', ok: '✓', dup: '✓', p99: '~3 ms ghi', dbw: `INSERT ${Math.round(lps)}/s`, lag: '≤ 10 s', cx: 'thấp', fail: 'bài triệu like: đếm chậm', tone: 'ok' },
    { name: '2 · likes + 16 dòng đếm', ok: '✓', dup: '✓', p99: h16.p99, dbw: `tx ${Math.round(lps)}/s`, lag: '0', cx: 'vừa', fail: `> ~${fmt(MU * SHARDS)} like/s`, tone: 'ok' },
    { name: '3 · likes + Redis, flush 5 s', ok: '✓ (đối soát)', dup: '✓', p99: '~3 ms', dbw: `INSERT ${Math.round(lps)}/s`, lag: 'DB ≤ 5 s', cx: 'cao', fail: 'Redis mất pending', tone: 'ok' },
  ];
  const th: CSSProperties = { textAlign: 'left', padding: '4px 6px', fontWeight: 400, color: 'var(--muted)', fontSize: 13.5, whiteSpace: 'nowrap' };
  const td: CSSProperties = { padding: '5px 6px', borderTop: '1px solid color-mix(in srgb, var(--c-dns) 25%, transparent)' };
  return (
    <div className="minitable tone-dns" style={{ padding: '4px 8px 8px' }}>
      <div style={{ fontSize: 15.5, padding: '2px 2px 6px' }}>
        Ở {fmt(lps * 60)} like/phút ({Math.round(lps)}/s) · 3 instance · pool {POOL} · mỗi commit giữ khoá ~{HOLD} ms
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead>
          <tr>
            <th style={th}>Cách</th>
            <th style={th}>Đúng?</th>
            <th style={th}>Chặn trùng</th>
            <th style={th}>p99 like</th>
            <th style={th}>Ghi DB</th>
            <th style={th}>Số trễ</th>
            <th style={th}>Phức tạp</th>
            <th style={th}>Hỏng khi</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <td style={{ ...td, fontWeight: 700, color: `var(--c-${r.tone})` }}>{r.name}</td>
              <td style={{ ...td, color: r.ok.startsWith('✗') ? 'var(--c-danger)' : 'var(--c-ok)' }}>{r.ok}</td>
              <td style={{ ...td, color: r.dup === '✗' ? 'var(--c-danger)' : 'var(--c-ok)' }}>{r.dup}</td>
              <td style={{ ...td, fontFamily: 'var(--mono)', fontSize: 12, whiteSpace: 'nowrap' }}>{r.p99}</td>
              <td style={{ ...td, fontFamily: 'var(--mono)', fontSize: 12, whiteSpace: 'nowrap' }}>{r.dbw}</td>
              <td style={{ ...td, whiteSpace: 'nowrap' }}>{r.lag}</td>
              <td style={td}>{r.cx}</td>
              <td style={td}>{r.fail}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function VizArea({ s }: { s: S }) {
  const X = 20;
  const Y = 290;
  if (s.viz === 'gap') {
    return (
      <g>
        <Box x={X} y={Y} w={540} h={148} title="Khoảng hở của đọc → cộng → ghi" sub="mọi request đều có thể chen vào giữa" tone="danger" />
        <Pill x={X + 20} y={Y + 62} text="SELECT like_count" tone="app" />
        <Wire from={[X + 160, Y + 72]} to={[X + 280, Y + 72]} arrow="end" tone="danger" dashed label="hở 1,5 ms" />
        <Pill x={X + 290} y={Y + 62} text="UPDATE = n + 1" tone="app" />
        <Label x={X + 20} y={Y + 118} size={14} tone="danger">
          A, B, C đều đọc {fmt(BASE)} trước khi ai kịp ghi → ghi đè lẫn nhau
        </Label>
      </g>
    );
  }
  if (s.viz === 'lock') {
    return (
      <g>
        <Box x={X} y={Y} w={540} h={148} title="Khoá trên dòng posts.id = 42" sub={s.vizNote || 'mỗi UPDATE phải giữ khoá tới khi COMMIT'} tone="kernel" />
        <Label x={X + 20} y={Y + 76} size={14}>
          giữ khoá:
        </Label>
        <Pill x={X + 90} y={Y + 62} text={s.holder ? `🔒 ${s.holder}` : '(trống)'} tone={s.holder ? 'kernel' : 'muted'} solid={!!s.holder} />
        <Label x={X + 20} y={Y + 118} size={14}>
          đang chờ:
        </Label>
        {s.queue.length === 0 ? (
          <Label x={X + 90} y={Y + 118} size={14} tone="muted">
            (không ai)
          </Label>
        ) : (
          s.queue.map((q, i) => <Pill key={i} x={X + 90 + i * 54} y={Y + 104} text={`⏳${q}`} tone="danger" />)
        )}
      </g>
    );
  }
  if (s.viz === 'shards') {
    const cw = 62;
    return (
      <g>
        <Box x={X} y={Y} w={540} h={148} title="post_like_shards (post 42)" sub={s.vizNote} tone="net" />
        {s.shards.map((v, i) => {
          const cx = X + 16 + (i % 8) * (cw + 3);
          const cy = Y + 50 + Math.floor(i / 8) * 46;
          const hl = s.shardHl.includes(i);
          return (
            <g key={i}>
              <rect
                x={cx}
                y={cy}
                width={cw}
                height={40}
                rx={6}
                className={`tone-${hl ? 'app' : 'net'}`}
                style={{ fill: hl ? 'var(--tone-bg)' : 'none', stroke: 'var(--tone)', strokeWidth: hl ? 2.2 : 1.2 }}
              />
              <text x={cx + 5} y={cy + 13} className="label tone-muted tone-text" fontSize={10.5}>
                #{i}
              </text>
              <text x={cx + cw / 2} y={cy + 32} textAnchor="middle" className="label mono" fontSize={12}>
                {fmt(v)}
              </text>
            </g>
          );
        })}
      </g>
    );
  }
  if (s.viz === 'redis') {
    return (
      <g>
        <Box x={X} y={Y} w={170} h={148} title="API ×3" sub="INSERT likes" tone="app">
          <text x={12} y={78} className="label" fontSize={13}>
            rồi EVAL +1
          </text>
          <text x={12} y={100} className="label tone-muted tone-text" fontSize={12.5}>
            ~3 ms mỗi like
          </text>
        </Box>
        <Wire from={[X + 172, Y + 74]} to={[X + 218, Y + 74]} arrow="end" tone="app" />
        <Box x={X + 222} y={Y} w={150} h={148} title="Redis" sub="1 luồng, atomic" tone="hw">
          <text x={12} y={78} className="label mono" fontSize={11}>
            likes · pending
          </text>
          <text x={12} y={100} className="label tone-muted tone-text" fontSize={12.5}>
            {s.vizNote}
          </text>
        </Box>
        <Wire from={[X + 374, Y + 74]} to={[X + 412, Y + 74]} arrow="end" tone="kernel" dashed />
        <Box x={X + 416} y={Y} w={124} h={148} title="Postgres" sub="posts.like_count" tone="kernel">
          <text x={12} y={78} className="label" fontSize={13}>
            1 UPDATE
          </text>
          <text x={12} y={100} className="label tone-muted tone-text" fontSize={12.5}>
            mỗi 5 giây
          </text>
        </Box>
      </g>
    );
  }
  if (s.viz === 'count') {
    return (
      <g>
        <Box x={X} y={Y} w={250} h={148} title="Postgres: likes" sub="PRIMARY KEY (post_id, user_id)" tone="kernel">
          <text x={12} y={78} className="label" fontSize={13}>
            count(*) quét index
          </text>
          <text x={12} y={100} className="label tone-muted tone-text" fontSize={12.5}>
            {s.vizNote}
          </text>
        </Box>
        <Wire from={[X + 252, Y + 74]} to={[X + 300, Y + 74]} arrow="end" tone="kernel" />
        <Box x={X + 304} y={Y} w={236} h={148} title="Redis: likecache:42" sub="cache-aside, TTL 10 s" tone="hw">
          <text x={12} y={78} className="label" fontSize={13}>
            hit: &lt; 1 ms
          </text>
          <text x={12} y={100} className="label tone-muted tone-text" fontSize={12.5}>
            miss: đếm lại 1 lần
          </text>
        </Box>
      </g>
    );
  }
  return (
    <g>
      <Box x={X} y={Y} w={540} h={148} title="Hệ thống" sub="3 instance API · Postgres · Redis" tone="muted">
        <text x={12} y={80} className="label" fontSize={14}>
          LB → API-1, API-2, API-3 → pool 20 kết nối mỗi instance
        </text>
        <text x={12} y={104} className="label tone-muted tone-text" fontSize={13}>
          mọi like của post 42 cùng chạm một dòng trong posts
        </text>
      </Box>
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const fix = parseFix(inputs.fix);
  const perMin = Math.max(2000, Math.min(60000, Number(inputs.rate ?? 20000) || 20000));
  const tag = FIX_NAME[fix];
  const rows = s.rows.slice(-TL_MAX);
  return (
    <Stage label="Đếm like cho bài viết hot">
      <Label x={20} y={30} size={18} weight={700}>
        {s.phase}
      </Label>
      <Pill x={940 - (tag.length * 6.7 + 14)} y={14} text={tag} tone="dns" />

      {s.mode === 'compare' ? (
        <Html x={20} y={44} w={920} h={396}>
          <Compare lps={perMin / 60} />
        </Html>
      ) : (
        <>
          <Html x={20} y={44} w={540} h={238}>
            <MiniTable
              title="Dòng thời gian: 3 request cùng lúc (t tính bằng ms)"
              head={['t', ...s.lanes]}
              rows={rows.map((r) => [r.t, ...r.c.map(cellEl)])}
              highlight={rows.length ? [rows.length - 1] : []}
              tone="app"
              empty="(chưa có request)"
            />
          </Html>
          <VizArea s={s} />

          <Html x={576} y={44} w={364} h={90}>
            <MiniTable
              title="posts"
              head={['id', 'like_count', 'khoá dòng']}
              rows={[['42', fmt(s.posts.count), s.posts.lock]]}
              highlight={s.posts.hl ? [0] : []}
              tone="kernel"
            />
          </Html>
          <Html x={576} y={142} w={364} h={150}>
            <MiniTable
              title={s.likesTotal === null ? 'likes (chưa có bảng này)' : `likes · ${fmt(s.likesTotal)} dòng (3 dòng mới nhất)`}
              head={['post_id', 'user_id', 'INSERT']}
              rows={s.likes.map((l) => ['42', l.uid, <span style={{ color: l.tone ? `var(--c-${l.tone})` : undefined }}>{l.note}</span>])}
              tone={s.likesTotal === null ? 'muted' : 'ok'}
              empty={s.likesTotal === null ? '(không biết ai đã like)' : '(trống)'}
            />
          </Html>
          <Html x={576} y={300} w={364} h={138}>
            <MiniTable
              title="Redis"
              head={['key', 'giá trị']}
              rows={s.redis.map((k) => [k.k, k.v])}
              highlight={s.redis.map((k, i) => (k.hl ? i : -1)).filter((i) => i >= 0)}
              tone={s.redis.length ? "hw" : "muted"}
              empty="(chưa dùng)"
            />
          </Html>
        </>
      )}

      <Html x={20} y={452} w={920} h={76}>
        <div style={{ display: 'flex', gap: 8, height: '100%' }}>
          <Tile label="Like thật (người)" s={s.stats.truth} />
          <Tile label="Số hiển thị" s={s.stats.shown} />
          <Tile label="Lệch" s={s.stats.diff} />
          <Tile label="Thời gian like p99" s={s.stats.p99} />
          <Tile label={`Pool DB (${POOL})`} s={s.stats.pool} />
          <Tile label="Ghi DB" s={s.stats.dbw} />
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Bài toán &amp; con số</h2>
      <p>
        Bài viết 42 đang viral: 20.000 like mỗi phút, khoảng 333 like mỗi giây, dồn vào cùng một bài. Hạ tầng là thứ một team nhỏ hay có: 3
        instance API, một Postgres, một Redis, pool 20 kết nối mỗi instance (tổng 60). Yêu cầu: mỗi người like tối đa một lần, bỏ like được,
        số like hiển thị "đủ đúng", và quan trọng nhất là <b>bài hot không được kéo sập cả app</b>.
      </p>
      <p>
        Con số cần nhớ: một transaction UPDATE + COMMIT giữ khoá dòng khoảng vài ms (vòng mạng app ↔ DB, ghi WAL, fsync). Bài này dùng 4 ms,
        nên một dòng chỉ chịu khoảng <b>250 lượt cập nhật mỗi giây</b>, bất kể máy DB mạnh cỡ nào.
      </p>

      <h2>Vì sao code ngây thơ hỏng</h2>
      <p>
        <b>Lỗi 1: đọc → cộng trong app → ghi (lost update).</b> Hai request cùng SELECT thấy 1.204, cùng tính 1.205, cùng ghi 1.205. Ở mức
        READ COMMITTED mặc định, SELECT không khoá gì, nên Postgres không có lý do để chặn. Không có exception nào: số chỉ âm thầm sai.
      </p>
      <p>
        <b>Lỗi 2: UPDATE like_count = like_count + 1 (hot row).</b> Câu này đúng: UPDATE lấy khoá dòng, request sau chờ, và khi được chạy thì
        Postgres đánh giá lại biểu thức trên bản mới nhất của dòng. Nhưng mọi like giờ <b>xếp hàng một</b> trên dòng 42. Vượt quá khoảng 250
        like/s, hàng đợi khoá dài ra mãi. Mỗi request đứng chờ vẫn giữ một kết nối của pool. 60 kết nối cạn trong chưa tới một giây, và{' '}
        <code>GET /feed</code> của mọi người khác cũng timeout.
      </p>
      <p>
        <b>Lỗi 3: không có bảng likes.</b> Double-click, app retry khi timeout, hay người dùng bấm like trên hai thiết bị đều được cộng như
        like mới. Bỏ like thì trừ cả khi người đó chưa like. Không trả lời được "người này đã like chưa".
      </p>

      <h2>Các cách giải</h2>
      <p>
        Nền chung cho mọi cách: bảng <code>likes</code> với <code>PRIMARY KEY (post_id, user_id)</code>, ghi bằng{' '}
        <code>INSERT … ON CONFLICT (post_id, user_id) DO NOTHING</code> và chỉ đếm khi chèn được đúng 1 dòng. Đặt <code>post_id</code> lên trước
        để cùng một index phục vụ cả chặn trùng lẫn <code>count(*) WHERE post_id = ?</code>.
      </p>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Đúng</th>
            <th>Chịu tải ghi (1 bài)</th>
            <th>Độ phức tạp</th>
            <th>Khi nào dùng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>UPDATE +1 cùng transaction với INSERT likes</td>
            <td>đúng ngay</td>
            <td>~250/s (hot row)</td>
            <td>thấp</td>
            <td>đa số app: bài nào cũng chỉ vài like mỗi giây</td>
          </tr>
          <tr>
            <td>1 · Chỉ bảng likes, COUNT(*) + cache</td>
            <td>đúng, số hiển thị cũ ≤ TTL</td>
            <td>rất cao (INSERT dòng riêng)</td>
            <td>thấp</td>
            <td>bài tới vài chục nghìn like</td>
          </tr>
          <tr>
            <td>2 · Sharded counter (N dòng)</td>
            <td>đúng ngay</td>
            <td>~250 × N /s</td>
            <td>vừa</td>
            <td>muốn chỉ dùng Postgres, có bài hot</td>
          </tr>
          <tr>
            <td>3 · Redis INCR + flush theo lô</td>
            <td>gần đúng, đối soát định kỳ</td>
            <td>hàng chục nghìn/s</td>
            <td>cao</td>
            <td>bài viral, cần số cập nhật tức thì</td>
          </tr>
        </tbody>
      </table>
      <p>
        Lưu ý cách 3: thứ tự là <b>INSERT likes trước, rồi mới gọi Redis</b>. Redis có mất gì thì nguồn sự thật vẫn đủ, job đối soát sẽ tính lại.
        Đảo ngược thứ tự (đếm trong Redis trước, ghi DB sau, hoặc chỉ lưu người like trong một Redis <code>SET</code> bằng <code>SADD</code>) thì
        Redis thành nguồn sự thật, và bạn phải lo persistence của Redis nghiêm túc hơn nhiều. <code>SADD post:42:likers user</code> trả về 1/0
        nên cũng chặn trùng được, nhưng một set hàng triệu phần tử tốn hàng chục MB RAM cho mỗi bài.
      </p>
      <p>
        Đơn giản hoá trong mô phỏng: thời gian giữ khoá cố định 4 ms, mô hình xếp hàng M/D/1, tỉ lệ mất like ước lượng bằng{' '}
        <code>1 − e^(−λ·1,5 ms)</code>. Số thật phụ thuộc phần cứng, <code>synchronous_commit</code>, độ trễ mạng; hãy đo bằng load test.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          Sửa lost update bằng <code>SELECT … FOR UPDATE</code> rồi cộng trong app: đúng, nhưng giữ khoá lâu hơn cả UPDATE +1 (thêm một vòng
          mạng), hot row còn tệ hơn.
        </li>
        <li>
          Đếm bằng <code>SELECT count(*)</code> trên mỗi lượt xem trang mà không cache: ổn lúc dev với 10 like, sập khi bài có triệu like.
        </li>
        <li>Gọi INCR trước khi INSERT likes thành công: double-click được đếm hai lần, rollback cũng không trừ lại.</li>
        <li>
          Flusher dùng <code>GET</code> rồi <code>SET key 0</code>: like tới giữa hai lệnh bị mất. Dùng <code>GETDEL</code> (Redis 6.2+) hoặc
          script Lua.
        </li>
        <li>
          Dùng <code>INCR</code> trên key hiển thị đã hết hạn: Redis tạo key mới bằng 1, trang chủ hiện "1 like" cho bài viral. Dùng script có{' '}
          <code>EXISTS</code> hoặc nạp lại khi đọc.
        </li>
        <li>Không có job đối soát: sai lệch nhỏ (Redis restart, flusher chết) tích dần thành sai lệch lớn.</li>
        <li>
          Đặt <code>statement_timeout</code>/<code>lock_timeout</code> quá dài: request đứng chờ khoá giữ kết nối lâu hơn, pool cạn nhanh
          hơn. Đặt <code>lock_timeout = '500ms'</code> để fail nhanh còn hơn treo cả app.
        </li>
      </ul>

      <h2>Kiểm tra bằng tay</h2>
      <p>Tái hiện lost update trong 2 cửa sổ psql:</p>
      <pre>
        <code>{`-- cửa sổ 1                                   -- cửa sổ 2
BEGIN;
SELECT like_count FROM posts WHERE id = 42;   -- 1204
                                              BEGIN;
                                              SELECT like_count FROM posts WHERE id = 42;  -- 1204
UPDATE posts SET like_count = 1205 WHERE id = 42;
COMMIT;
                                              UPDATE posts SET like_count = 1205 WHERE id = 42;
                                              COMMIT;   -- 2 like, số chỉ tăng 1`}</code>
      </pre>
      <p>Tái hiện hot row: chạy song song UPDATE +1 và nhìn hàng chờ khoá.</p>
      <pre>
        <code>{`# pgbench: 50 client cùng UPDATE một dòng trong 30 giây
echo "UPDATE posts SET like_count = like_count + 1 WHERE id = 42;" > hot.sql
pgbench -n -c 50 -j 4 -T 30 -f hot.sql mydb       # để ý "latency average" và tps

-- trong lúc chạy, ở psql khác:
SELECT wait_event_type, wait_event, count(*) FROM pg_stat_activity
 WHERE datname = 'mydb' GROUP BY 1, 2 ORDER BY 3 DESC;    -- Lock / transactionid chiếm đa số

# Load test qua API bằng k6 (mỗi VU là một user khác nhau)
k6 run -e URL=http://localhost:8080 --vus 200 --duration 60s like.js
# like.js: http.post(\`\${__ENV.URL}/posts/42/like\`, null, { headers: { 'X-User': String(__VU) } })

# Sau load test: số đếm có khớp bảng likes không?
psql -c "SELECT p.like_count, (SELECT count(*) FROM likes WHERE post_id = 42) AS truth FROM posts p WHERE id = 42"

# Redis
redis-cli GET post:42:likes
redis-cli GET post:42:pending
redis-cli --latency            # INCR thường < 1 ms
redis-cli MONITOR | head -20   # xem EVAL / GETDEL chạy (chỉ dùng ở máy dev)`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>Vì sao <code>UPDATE … SET n = n + 1</code> không bị lost update ở READ COMMITTED, còn SELECT rồi UPDATE thì bị?</li>
        <li>Hot row là gì? Tại sao thêm instance API không giúp gì, thậm chí làm tệ hơn?</li>
        <li>Một bài có 10 triệu like: bạn hiển thị số like trên feed thế nào để không quét 10 triệu dòng mỗi lần xem?</li>
        <li>Thiết kế API like/unlike sao cho bấm nhiều lần, retry khi timeout vẫn đúng (idempotent)?</li>
        <li>Đếm trong Redis rồi flush: nếu Redis restart thì mất gì, phát hiện và sửa thế nào?</li>
        <li>Sharded counter: chọn số shard thế nào? Đọc tổng có nhất quán không khi đang có người ghi?</li>
      </ol>

      <h2>Bài tập tự làm</h2>
      <ol>
        <li>Dựng Postgres + Redis bằng docker compose. Viết API <code>POST /posts/:id/like</code> và <code>DELETE /posts/:id/like</code>.</li>
        <li>Cài bản ngây thơ (SELECT → +1 → UPDATE). Chạy k6 200 VU trong 30 giây, so <code>like_count</code> với số request thành công.</li>
        <li>Chuyển sang UPDATE +1, chạy lại; ghi lại p99 và số kết nối đang chờ khoá trong <code>pg_stat_activity</code>.</li>
        <li>Thêm bảng likes và <code>ON CONFLICT DO NOTHING</code>; viết test gửi 5 request song song cùng user, kiểm tra chỉ đếm 1.</li>
        <li>Cài cách 2 và cách 3. Vẽ biểu đồ p99 theo tải (50, 200, 500, 1.000 like/s) cho cả ba cách.</li>
        <li>Thêm job đối soát chạy mỗi 5 phút cho các bài có like trong 1 giờ qua; giết Redis giữa chừng và chứng minh số được sửa lại.</li>
      </ol>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/database/isolation-levels">Mức cô lập transaction</a>: vì sao READ COMMITTED không chặn lost update kiểu
          đọc-rồi-ghi.
        </li>
        <li>
          <a href="/courses/database/mvcc">MVCC</a>: đọc không chặn ghi, và UPDATE tạo phiên bản dòng mới.
        </li>
        <li>
          <a href="/courses/database/connection-pool">Connection pool</a>: vì sao request chờ khoá làm cạn pool.
        </li>
        <li>
          <a href="/courses/database/indexing">Index</a>: PRIMARY KEY (post_id, user_id) phục vụ cả chặn trùng và đếm.
        </li>
        <li>
          <a href="/courses/scalability-reliability/redis-cache">Redis cache</a> và{' '}
          <a href="/courses/distributed-systems/cache-aside">Cache-aside</a>: cache con số đếm có TTL.
        </li>
        <li>
          <a href="/courses/api-security/idempotency-key">Idempotency key</a>: cùng ý tưởng "bấm nhiều lần = một lần".
        </li>
        <li>
          <a href="/courses/database/db-deadlock">Deadlock trong DB</a>: chuyện gì xảy ra khi nhiều transaction cùng chờ khoá.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'like-counter',
  section: 'capstone',
  order: 916,
  level: 'Middle',
  title: 'Đếm like cho bài viết hot: 20.000 like mỗi phút',
  short: 'Một dòng bị tranh chấp: gộp ghi, đếm trong Redis và chấp nhận trễ',
  summary:
    'Hot row lock contention, UPDATE count+1 vs bảng likes, đếm trong Redis rồi flush theo lô, chống like trùng và hiển thị số gần đúng.',
  code: [
    { name: 'likes', lang: 'go', source: '', variants: LIKES, caption: 'Handler like: ngây thơ, UPDATE +1, và 3 cách sửa' },
    { name: 'likes.sql', lang: 'sql', source: SQL, caption: 'Bảng posts, likes, shards; đếm, đối soát, xem khoá' },
  ],
  inputs: [
    {
      key: 'fix',
      label: 'Cách sửa',
      type: 'select',
      options: [
        { value: 'count', label: '1 · Chỉ bảng likes, COUNT(*) + cache' },
        { value: 'sharded', label: '2 · Chia bộ đếm 16 dòng' },
        { value: 'redis', label: '3 · Đếm trong Redis, flush lô 5 s' },
      ],
    },
    { key: 'rate', label: 'Like mỗi phút (bài hot)', type: 'range', min: 2000, max: 60000, step: 2000, hint: 'Trên ~15.000/phút thì một dòng không chịu nổi' },
    { key: 'dup', label: 'Bấm like hai lần (double-click / retry)', type: 'toggle', hint: 'Request C là An bấm lần nữa' },
  ],
  defaults: { fix: 'redis', rate: 20000, dup: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Request, API' },
    { tone: 'kernel', label: 'Postgres, khoá dòng' },
    { tone: 'danger', label: 'Redis / lỗi, chờ khoá, mất like' },
    { tone: 'net', label: 'Shard đếm' },
    { tone: 'ok', label: 'Đúng, không tranh chấp' },
    { tone: 'dns', label: 'Cách sửa đang chọn' },
  ],
};

export default lesson;
