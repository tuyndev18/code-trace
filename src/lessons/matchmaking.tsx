import type { ReactNode } from 'react';
import type { CodeFile, InputValues, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Mover, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strat = 'naive' | 'zrem' | 'lua' | 'worker';
type Incident = 'none' | 'noAccept' | 'leave';
type Lane = 0 | 1 | 2;

interface P {
  name: string;
  mmr: number;
  wait: number;
  tone: Tone;
}
interface Ev {
  id: string;
  lane: Lane;
  row: number;
  t: string;
  text: string;
  res?: string;
  tone: Tone;
}
interface M {
  id: string;
  pair: string;
  diff: number;
  status: string;
  tone: Tone;
}
interface S {
  mode: 'intro' | 'run' | 'compare' | 'choose';
  queue: P[];
  win: { center: string; w: number } | null;
  evs: Ev[];
  matches: M[];
  matchHl: number[];
  panel: 'chart' | 'table';
  chartAt: number | null; // thời gian chờ của Dũng đang đánh dấu trên biểu đồ
  stats: { matched: number; dup: number; stuck: number };
  verdict: { text: string; tone: Tone } | null;
}

const MMR: Record<string, number> = { Hoa: 1380, Khải: 1400, Duy: 1475, Chi: 1490, An: 1500, Bình: 1520, Em: 1880, Lan: 1900, Giang: 2210, Dũng: 2350 };
const STRAT_LABEL: Record<Strat, string> = {
  naive: 'Cách 1: SELECT rồi ghép',
  zrem: 'Cách 2: ZSET + ZREM giành',
  lua: 'Cách 3: Lua nguyên tử',
  worker: 'Cách 4: một worker ghép',
};
const winOf = (wait: number, widen: boolean) => (widen ? Math.min(200, 50 + 5 * wait) : 50);

/* ---------------- Code ---------------- */

const MM: CodeFile['variants'] = {
  go: {
    file: 'matchmaking.go',
    source: `// matchmaking.go: vào hàng đợi và ghép cặp, 4 phiên bản (pgx v5 + go-redis v9)

// ❌ 1) Ngây thơ: tìm bằng SELECT rồi ghép, không khoá gì
func joinNaive(ctx context.Context, p Player) (*Match, error) { «naive»
	db.Exec(ctx, "INSERT INTO queue (player_id, mmr) VALUES ($1, $2)", p.ID, p.MMR) «nInsert»
	var oppID, oppMMR int
	err := db.QueryRow(ctx, \`SELECT player_id, mmr FROM queue WHERE player_id <> $1 «nFind»
		AND abs(mmr - $2) <= $3 ORDER BY joined_at LIMIT 1\`, p.ID, p.MMR, window(0)).Scan(&oppID, &oppMMR) «nFind»
	if errors.Is(err, pgx.ErrNoRows) { return nil, nil } // chưa có ai: chờ lượt sau
	var m Match
	db.QueryRow(ctx, "INSERT INTO matches (player_a, player_b, mmr_diff) VALUES ($1, $2, $3) RETURNING id", «nMatch»
		p.ID, oppID, abs(p.MMR-oppMMR)).Scan(&m.ID) «nMatch»
	db.Exec(ctx, "DELETE FROM queue WHERE player_id IN ($1, $2)", p.ID, oppID) // không kiểm số dòng «nDelete»
	return &m, nil
}
func cancelNaive(ctx context.Context, id int) { db.Exec(ctx, "DELETE FROM queue WHERE player_id = $1", id) } // 0 dòng? kệ «nCancel»

// Khoảng MMR nới dần theo thời gian chờ: ±50 lúc đầu, +5 mỗi giây, tối đa ±200
func window(waitSec int) int { return min(200, 50+5*waitSec) } «window»

// 2) Redis ZSET + ZREM để "giành" đối thủ
func joinZrem(ctx context.Context, p Player) (*Match, error) { «zrem»
	me := fmt.Sprint("p:", p.ID)
	rdb.ZAdd(ctx, "mm:queue", redis.Z{Score: float64(p.MMR), Member: me}) «zAdd»
	for try := 0; try < 3; try++ {
		cands, _ := rdb.ZRangeByScore(ctx, "mm:queue", &redis.ZRangeBy{ «zFind»
			Min: fmt.Sprint(p.MMR - 50), Max: fmt.Sprint(p.MMR + 50)}).Result() «zFind»
		opp := pickOther(cands, me)
		if opp == "" { return nil, nil }
		if rdb.ZRem(ctx, "mm:queue", opp).Val() == 1 { // ZREM nguyên tử: chỉ MỘT người nhận 1 «zClaim»
			rdb.ZRem(ctx, "mm:queue", me) // ⚠ bỏ qua kết quả: lỡ ai đã giành MÌNH thì sao? «zSelf»
			return createMatch(ctx, me, opp)
		}
	}
	return nil, nil
}
func cancelZrem(ctx context.Context, id int) { rdb.ZRem(ctx, "mm:queue", fmt.Sprint("p:", id)) } // 0? kệ «zCancel»

// 3) Lua: kiểm mình còn trong hàng + chọn đối thủ + ZREM CẢ HAI trong một bước nguyên tử
var matchScript = redis.NewScript(matchLua) // nội dung: match.lua, gọi bằng EVALSHA «lLoad»
func joinLua(ctx context.Context, p Player, waitSec int) ([]any, error) { «lua»
	id := rdb.Incr(ctx, "mm:seq").Val()
	return matchScript.Run(ctx, rdb, «lCall»
		[]string{"mm:queue", "mm:inmatch", fmt.Sprint("mm:match:", id)}, «lCall»
		fmt.Sprint("p:", p.ID), p.MMR, window(waitSec), id, time.Now().Add(10*time.Second).UnixMilli()).Slice() // nil = chưa ai hợp «lCall»
}

// 4) MỘT worker ghép cho cả hệ thống, 4 lần mỗi giây; API chỉ ZADD rồi trả 202
func matcherLoop(ctx context.Context) { «worker»
	for range time.Tick(250 * time.Millisecond) {
		if !isLeader(ctx) { continue } // SET mm:leader <host> NX PX 3000, gia hạn bằng Lua so khớp chủ «wLeader»
		q, _ := rdb.ZRangeWithScores(ctx, "mm:queue", 0, -1).Result() // cả hàng, đã sắp theo MMR «wTick»
		joined, _ := rdb.HGetAll(ctx, "mm:joined").Result()
		for _, pair := range pairGreedy(q, joined, window) { // người chờ lâu nhất chọn trước, lấy MMR gần nhất «wPair»
			createMatchAtomic(ctx, pair) // Lua: ZREM cả hai NẾU cả hai còn trong hàng (phòng người vừa huỷ) «wCommit»
		}
	}
}

// Hết 10 s mà chưa đủ 2 người chấp nhận: người đã bấm về lại hàng, người AFK bị phạt 5 phút
func sweepExpired(ctx context.Context, m PendingMatch) { «sweep»
	requeueScript.Run(ctx, rdb, []string{"mm:queue", "mm:inmatch", m.Key}, m.Accepted, m.AcceptedMMR, m.AFK) «sweep»
	rdb.Set(ctx, "mm:ban:"+m.AFK, 1, 5*time.Minute) «sweep»
}

// Bấm "Huỷ tìm trận": nếu vừa bị ghép thì huỷ trận và trả đối thủ về hàng
func cancel(ctx context.Context, id int) (string, error) { «cancel»
	return cancelScript.Run(ctx, rdb, []string{"mm:queue", "mm:inmatch"}, fmt.Sprint("p:", id)).Text() «cancel»
}
`,
  },
  node: {
    file: 'matchmaking.ts',
    source: `// matchmaking.ts: vào hàng đợi và ghép cặp, 4 phiên bản (pg + ioredis)

// ❌ 1) Ngây thơ: tìm bằng SELECT rồi ghép, không khoá gì
async function joinNaive(p: Player) { «naive»
  await pool.query("INSERT INTO queue (player_id, mmr) VALUES ($1, $2)", [p.id, p.mmr]); «nInsert»
  const { rows: [opp] } = await pool.query( «nFind»
    "SELECT player_id, mmr FROM queue WHERE player_id <> $1 AND abs(mmr - $2) <= $3 ORDER BY joined_at LIMIT 1", «nFind»
    [p.id, p.mmr, window(0)]); «nFind»
  if (!opp) return null;                                     // chưa có ai: chờ lượt sau
  const { rows: [m] } = await pool.query( «nMatch»
    "INSERT INTO matches (player_a, player_b, mmr_diff) VALUES ($1, $2, $3) RETURNING id", «nMatch»
    [p.id, opp.player_id, Math.abs(p.mmr - opp.mmr)]); «nMatch»
  await pool.query("DELETE FROM queue WHERE player_id IN ($1, $2)", [p.id, opp.player_id]); // không kiểm số dòng «nDelete»
  return m;
}
const cancelNaive = (id: number) => pool.query("DELETE FROM queue WHERE player_id = $1", [id]); // 0 dòng? kệ «nCancel»

// Khoảng MMR nới dần theo thời gian chờ: ±50 lúc đầu, +5 mỗi giây, tối đa ±200
const window = (waitSec: number) => Math.min(200, 50 + 5 * waitSec); «window»

// 2) Redis ZSET + ZREM để "giành" đối thủ
async function joinZrem(p: Player) { «zrem»
  const me = \`p:\${p.id}\`;
  await redis.zadd("mm:queue", p.mmr, me); «zAdd»
  for (let attempt = 0; attempt < 3; attempt++) {
    const cands = await redis.zrangebyscore("mm:queue", p.mmr - 50, p.mmr + 50); «zFind»
    const opp = cands.find((c) => c !== me);
    if (!opp) return null;
    if ((await redis.zrem("mm:queue", opp)) === 1) {         // ZREM nguyên tử: chỉ MỘT người nhận 1 «zClaim»
      await redis.zrem("mm:queue", me);                      // ⚠ bỏ qua kết quả: lỡ ai đã giành MÌNH? «zSelf»
      return createMatch(me, opp);
    }
  }
  return null;
}
const cancelZrem = (id: number) => redis.zrem("mm:queue", \`p:\${id}\`); // 0? kệ «zCancel»

// 3) Lua: kiểm mình còn trong hàng + chọn đối thủ + ZREM CẢ HAI trong một bước nguyên tử
redis.defineCommand("mmMatch", { numberOfKeys: 3, lua: MATCH_LUA }); // nội dung: match.lua, chạy bằng EVALSHA «lLoad»
async function joinLua(p: Player, waitSec: number) { «lua»
  const id = await redis.incr("mm:seq");
  return redis.mmMatch("mm:queue", "mm:inmatch", \`mm:match:\${id}\`, «lCall»
    \`p:\${p.id}\`, p.mmr, window(waitSec), id, Date.now() + 10_000); // null = chưa có ai hợp «lCall»
}

// 4) MỘT worker ghép cho cả hệ thống, 4 lần mỗi giây; API chỉ ZADD rồi trả 202
function matcherLoop() { «worker»
  setInterval(async () => {
    if (!(await isLeader())) return;      // SET mm:leader <host> NX PX 3000, gia hạn bằng Lua so khớp chủ «wLeader»
    const q = await redis.zrange("mm:queue", 0, -1, "WITHSCORES"); // cả hàng, đã sắp theo MMR «wTick»
    const joined = await redis.hgetall("mm:joined");
    for (const pair of pairGreedy(q, joined, window)) {     // người chờ lâu nhất chọn trước, lấy MMR gần nhất «wPair»
      await createMatchAtomic(pair);                         // Lua: ZREM cả hai NẾU cả hai còn trong hàng «wCommit»
    }
  }, 250);
}

// Hết 10 s mà chưa đủ 2 người chấp nhận: người đã bấm về lại hàng, người AFK bị phạt 5 phút
async function sweepExpired(m: PendingMatch) { «sweep»
  await redis.mmRequeue("mm:queue", "mm:inmatch", m.key, m.accepted, m.acceptedMmr, m.afk); «sweep»
  await redis.set(\`mm:ban:\${m.afk}\`, 1, "EX", 300); «sweep»
}

// Bấm "Huỷ tìm trận": nếu vừa bị ghép thì huỷ trận và trả đối thủ về hàng
const cancel = (id: number) => redis.mmCancel("mm:queue", "mm:inmatch", \`p:\${id}\`); «cancel»
`,
  },
  java: {
    file: 'MatchmakingService.java',
    source: `// MatchmakingService.java: vào hàng đợi và ghép cặp, 4 phiên bản (JdbcTemplate + Spring Data Redis)

// ❌ 1) Ngây thơ: tìm bằng SELECT rồi ghép, không khoá gì
Long joinNaive(Player p) { «naive»
  jdbc.update("INSERT INTO queue (player_id, mmr) VALUES (?, ?)", p.id(), p.mmr()); «nInsert»
  var opp = jdbc.query("SELECT player_id, mmr FROM queue WHERE player_id <> ? AND abs(mmr - ?) <= ? " + «nFind»
      "ORDER BY joined_at LIMIT 1", OPP, p.id(), p.mmr(), window(0)); «nFind»
  if (opp.isEmpty()) return null;                                  // chưa có ai: chờ lượt sau
  Long id = jdbc.queryForObject("INSERT INTO matches (player_a, player_b, mmr_diff) VALUES (?, ?, ?) RETURNING id", «nMatch»
      Long.class, p.id(), opp.get(0).id(), Math.abs(p.mmr() - opp.get(0).mmr())); «nMatch»
  jdbc.update("DELETE FROM queue WHERE player_id IN (?, ?)", p.id(), opp.get(0).id()); // không kiểm số dòng «nDelete»
  return id;
}
void cancelNaive(long id) { jdbc.update("DELETE FROM queue WHERE player_id = ?", id); } // 0 dòng? kệ «nCancel»

// Khoảng MMR nới dần theo thời gian chờ: ±50 lúc đầu, +5 mỗi giây, tối đa ±200
static int window(int waitSec) { return Math.min(200, 50 + 5 * waitSec); } «window»

// 2) Redis ZSET + ZREM để "giành" đối thủ
String joinZrem(Player p) { «zrem»
  var z = redis.opsForZSet(); String me = "p:" + p.id();
  z.add("mm:queue", me, p.mmr()); «zAdd»
  for (int attempt = 0; attempt < 3; attempt++) {
    var cands = z.rangeByScore("mm:queue", p.mmr() - 50, p.mmr() + 50); «zFind»
    var opp = cands.stream().filter(c -> !c.equals(me)).findFirst();
    if (opp.isEmpty()) return null;
    if (z.remove("mm:queue", opp.get()) == 1) {                   // ZREM nguyên tử: chỉ MỘT người nhận 1 «zClaim»
      z.remove("mm:queue", me);                                   // ⚠ bỏ qua kết quả: lỡ ai đã giành MÌNH? «zSelf»
      return createMatch(me, opp.get());
    }
  }
  return null;
}
void cancelZrem(long id) { redis.opsForZSet().remove("mm:queue", "p:" + id); } // 0? kệ «zCancel»

// 3) Lua: kiểm mình còn trong hàng + chọn đối thủ + ZREM CẢ HAI trong một bước nguyên tử
static final RedisScript<List> MATCH = RedisScript.of(new ClassPathResource("match.lua"), List.class); // EVALSHA «lLoad»
List<?> joinLua(Player p, int waitSec) { «lua»
  long id = redis.opsForValue().increment("mm:seq");
  return redis.execute(MATCH, List.of("mm:queue", "mm:inmatch", "mm:match:" + id), «lCall»
      "p:" + p.id(), String.valueOf(p.mmr()), String.valueOf(window(waitSec)), String.valueOf(id), «lCall»
      String.valueOf(System.currentTimeMillis() + 10_000));       // null = chưa có ai hợp «lCall»
}

// 4) MỘT worker ghép cho cả hệ thống, 4 lần mỗi giây; API chỉ ZADD rồi trả 202
@Scheduled(fixedDelay = 250) «worker»
void matcherTick() {
  if (!isLeader()) return;             // SET mm:leader <host> NX PX 3000, gia hạn bằng Lua so khớp chủ «wLeader»
  var q = redis.opsForZSet().rangeWithScores("mm:queue", 0, -1); // cả hàng, đã sắp theo MMR «wTick»
  var joined = redis.<String, String>opsForHash().entries("mm:joined");
  for (var pair : pairGreedy(q, joined)) {                          // người chờ lâu nhất chọn trước «wPair»
    createMatchAtomic(pair);                                        // Lua: ZREM cả hai NẾU cả hai còn trong hàng «wCommit»
  }
}

// Hết 10 s mà chưa đủ 2 người chấp nhận: người đã bấm về lại hàng, người AFK bị phạt 5 phút
void sweepExpired(PendingMatch m) { «sweep»
  redis.execute(REQUEUE, List.of("mm:queue", "mm:inmatch", m.key()), m.accepted(), m.acceptedMmr(), m.afk()); «sweep»
  redis.opsForValue().set("mm:ban:" + m.afk(), "1", Duration.ofMinutes(5)); «sweep»
}

// Bấm "Huỷ tìm trận": nếu vừa bị ghép thì huỷ trận và trả đối thủ về hàng
String cancel(long id) { return redis.execute(CANCEL, List.of("mm:queue", "mm:inmatch"), "p:" + id); } «cancel»
`,
  },
  csharp: {
    file: 'Matchmaking.cs',
    source: `// Matchmaking.cs: vào hàng đợi và ghép cặp, 4 phiên bản (Dapper/Npgsql + StackExchange.Redis)

// ❌ 1) Ngây thơ: tìm bằng SELECT rồi ghép, không khoá gì
async Task<long?> JoinNaive(Player p) { «naive»
    await db.ExecuteAsync("INSERT INTO queue (player_id, mmr) VALUES (@Id, @Mmr)", p); «nInsert»
    var opp = await db.QueryFirstOrDefaultAsync<Opp>( «nFind»
        "SELECT player_id AS Id, mmr FROM queue WHERE player_id <> @Id AND abs(mmr - @Mmr) <= @W ORDER BY joined_at LIMIT 1", «nFind»
        new { p.Id, p.Mmr, W = Window(0) }); «nFind»
    if (opp is null) return null;                                  // chưa có ai: chờ lượt sau
    var id = await db.ExecuteScalarAsync<long>( «nMatch»
        "INSERT INTO matches (player_a, player_b, mmr_diff) VALUES (@a, @b, @d) RETURNING id", «nMatch»
        new { a = p.Id, b = opp.Id, d = Math.Abs(p.Mmr - opp.Mmr) }); «nMatch»
    await db.ExecuteAsync("DELETE FROM queue WHERE player_id IN (@a, @b)", new { a = p.Id, b = opp.Id }); // không kiểm số dòng «nDelete»
    return id;
}
Task CancelNaive(long id) => db.ExecuteAsync("DELETE FROM queue WHERE player_id = @id", new { id }); // 0 dòng? kệ «nCancel»

// Khoảng MMR nới dần theo thời gian chờ: ±50 lúc đầu, +5 mỗi giây, tối đa ±200
static int Window(int waitSec) => Math.Min(200, 50 + 5 * waitSec); «window»

// 2) Redis ZSET + ZREM để "giành" đối thủ
async Task<string?> JoinZrem(Player p) { «zrem»
    var me = $"p:{p.Id}";
    await redis.SortedSetAddAsync("mm:queue", me, p.Mmr); «zAdd»
    for (var attempt = 0; attempt < 3; attempt++) {
        var cands = await redis.SortedSetRangeByScoreAsync("mm:queue", p.Mmr - 50, p.Mmr + 50); «zFind»
        var opp = cands.Select(c => c.ToString()).FirstOrDefault(c => c != me);
        if (opp is null) return null;
        if (await redis.SortedSetRemoveAsync("mm:queue", opp)) {       // ZREM nguyên tử: chỉ MỘT người nhận true «zClaim»
            await redis.SortedSetRemoveAsync("mm:queue", me);          // ⚠ bỏ qua kết quả: lỡ ai đã giành MÌNH? «zSelf»
            return await CreateMatch(me, opp);
        }
    }
    return null;
}
Task CancelZrem(long id) => redis.SortedSetRemoveAsync("mm:queue", $"p:{id}"); // false? kệ «zCancel»

// 3) Lua: kiểm mình còn trong hàng + chọn đối thủ + ZREM CẢ HAI trong một bước nguyên tử
static readonly string MatchLua = File.ReadAllText("match.lua"); // SE.Redis tự dùng EVALSHA «lLoad»
async Task<RedisResult> JoinLua(Player p, int waitSec) { «lua»
    var id = await redis.StringIncrementAsync("mm:seq");
    return await redis.ScriptEvaluateAsync(MatchLua, «lCall»
        new RedisKey[] { "mm:queue", "mm:inmatch", $"mm:match:{id}" }, «lCall»
        new RedisValue[] { $"p:{p.Id}", p.Mmr, Window(waitSec), id, DateTimeOffset.UtcNow.AddSeconds(10).ToUnixTimeMilliseconds() }); // null = chưa ai hợp «lCall»
}

// 4) MỘT worker ghép cho cả hệ thống, 4 lần mỗi giây; API chỉ ZADD rồi trả 202
class MatcherWorker(IDatabase redis) : BackgroundService { «worker»
    protected override async Task ExecuteAsync(CancellationToken ct) {
        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(250));
        while (await timer.WaitForNextTickAsync(ct)) {
            if (!await IsLeader()) continue;  // SET mm:leader <host> NX PX 3000, gia hạn bằng Lua so khớp chủ «wLeader»
            var q = await redis.SortedSetRangeByRankWithScoresAsync("mm:queue", 0, -1); // cả hàng, đã sắp theo MMR «wTick»
            var joined = await redis.HashGetAllAsync("mm:joined");
            foreach (var pair in PairGreedy(q, joined))                // người chờ lâu nhất chọn trước «wPair»
                await CreateMatchAtomic(pair);                          // Lua: ZREM cả hai NẾU cả hai còn trong hàng «wCommit»
        }
    }
}

// Hết 10 s mà chưa đủ 2 người chấp nhận: người đã bấm về lại hàng, người AFK bị phạt 5 phút
async Task SweepExpired(PendingMatch m) { «sweep»
    await redis.ScriptEvaluateAsync(RequeueLua, new RedisKey[] { "mm:queue", "mm:inmatch", m.Key }, new RedisValue[] { m.Accepted, m.AcceptedMmr, m.Afk }); «sweep»
    await redis.StringSetAsync($"mm:ban:{m.Afk}", 1, TimeSpan.FromMinutes(5)); «sweep»
}

// Bấm "Huỷ tìm trận": nếu vừa bị ghép thì huỷ trận và trả đối thủ về hàng
Task<RedisResult> Cancel(long id) => «cancel»
    redis.ScriptEvaluateAsync(CancelLua, new RedisKey[] { "mm:queue", "mm:inmatch" }, new RedisValue[] { $"p:{id}" }); «cancel»
`,
  },
  rust: {
    file: 'matchmaking.rs',
    source: `// matchmaking.rs: vào hàng đợi và ghép cặp, 4 phiên bản (sqlx + redis-rs)

// ❌ 1) Ngây thơ: tìm bằng SELECT rồi ghép, không khoá gì
async fn join_naive(db: &PgPool, p: &Player) -> sqlx::Result<Option<i64>> { «naive»
    sqlx::query("INSERT INTO queue (player_id, mmr) VALUES ($1, $2)").bind(p.id).bind(p.mmr).execute(db).await?; «nInsert»
    let opp: Option<(i64, i32)> = sqlx::query_as( «nFind»
        "SELECT player_id, mmr FROM queue WHERE player_id <> $1 AND abs(mmr - $2) <= $3 ORDER BY joined_at LIMIT 1") «nFind»
        .bind(p.id).bind(p.mmr).bind(window(0)).fetch_optional(db).await?; «nFind»
    let Some((opp_id, opp_mmr)) = opp else { return Ok(None) }; // chưa có ai: chờ lượt sau
    let id: i64 = sqlx::query_scalar("INSERT INTO matches (player_a, player_b, mmr_diff) VALUES ($1, $2, $3) RETURNING id") «nMatch»
        .bind(p.id).bind(opp_id).bind((p.mmr - opp_mmr).abs()).fetch_one(db).await?; «nMatch»
    sqlx::query("DELETE FROM queue WHERE player_id IN ($1, $2)").bind(p.id).bind(opp_id).execute(db).await?; // không kiểm số dòng «nDelete»
    Ok(Some(id))
}
async fn cancel_naive(db: &PgPool, id: i64) { let _ = sqlx::query("DELETE FROM queue WHERE player_id = $1").bind(id).execute(db).await; } // 0 dòng? kệ «nCancel»

// Khoảng MMR nới dần theo thời gian chờ: ±50 lúc đầu, +5 mỗi giây, tối đa ±200
fn window(wait_sec: i32) -> i32 { (50 + 5 * wait_sec).min(200) } «window»

// 2) Redis ZSET + ZREM để "giành" đối thủ
async fn join_zrem(r: &mut MultiplexedConnection, p: &Player) -> redis::RedisResult<Option<String>> { «zrem»
    let me = format!("p:{}", p.id);
    r.zadd::<_, _, _, ()>("mm:queue", &me, p.mmr).await?; «zAdd»
    for _ in 0..3 {
        let cands: Vec<String> = r.zrangebyscore("mm:queue", p.mmr - 50, p.mmr + 50).await?; «zFind»
        let Some(opp) = cands.into_iter().find(|c| *c != me) else { return Ok(None) };
        if r.zrem::<_, _, i32>("mm:queue", &opp).await? == 1 { // ZREM nguyên tử: chỉ MỘT người nhận 1 «zClaim»
            let _: i32 = r.zrem("mm:queue", &me).await?;       // ⚠ bỏ qua kết quả: lỡ ai đã giành MÌNH? «zSelf»
            return create_match(r, &me, &opp).await.map(Some);
        }
    }
    Ok(None)
}
async fn cancel_zrem(r: &mut MultiplexedConnection, id: i64) { let _: redis::RedisResult<i32> = r.zrem("mm:queue", format!("p:{id}")).await; } // 0? kệ «zCancel»

// 3) Lua: kiểm mình còn trong hàng + chọn đối thủ + ZREM CẢ HAI trong một bước nguyên tử
static MATCH: Lazy<redis::Script> = Lazy::new(|| redis::Script::new(include_str!("match.lua"))); // EVALSHA «lLoad»
async fn join_lua(r: &mut MultiplexedConnection, p: &Player, wait_sec: i32) -> redis::RedisResult<Option<(String, i32)>> { «lua»
    let id: i64 = r.incr("mm:seq", 1).await?;
    MATCH.key("mm:queue").key("mm:inmatch").key(format!("mm:match:{id}")) «lCall»
        .arg(format!("p:{}", p.id)).arg(p.mmr).arg(window(wait_sec)).arg(id).arg(now_ms() + 10_000) «lCall»
        .invoke_async(r).await // None = chưa có ai hợp «lCall»
}

// 4) MỘT worker ghép cho cả hệ thống, 4 lần mỗi giây; API chỉ ZADD rồi trả 202
async fn matcher_loop(mut r: MultiplexedConnection) { «worker»
    let mut tick = tokio::time::interval(Duration::from_millis(250));
    loop {
        tick.tick().await;
        if !is_leader(&mut r).await { continue; } // SET mm:leader <host> NX PX 3000, gia hạn bằng Lua so khớp chủ «wLeader»
        let q: Vec<(String, f64)> = r.zrange_withscores("mm:queue", 0, -1).await.unwrap_or_default(); // cả hàng, đã sắp theo MMR «wTick»
        let joined: HashMap<String, i64> = r.hgetall("mm:joined").await.unwrap_or_default();
        for pair in pair_greedy(&q, &joined, window) { // người chờ lâu nhất chọn trước, lấy MMR gần nhất «wPair»
            let _ = create_match_atomic(&mut r, pair).await; // Lua: ZREM cả hai NẾU cả hai còn trong hàng «wCommit»
        }
    }
}

// Hết 10 s mà chưa đủ 2 người chấp nhận: người đã bấm về lại hàng, người AFK bị phạt 5 phút
async fn sweep_expired(r: &mut MultiplexedConnection, m: &PendingMatch) -> redis::RedisResult<()> { «sweep»
    REQUEUE.key("mm:queue").key("mm:inmatch").key(&m.key).arg(&m.accepted).arg(m.accepted_mmr).arg(&m.afk).invoke_async::<()>(r).await?; «sweep»
    r.set_ex(format!("mm:ban:{}", m.afk), 1, 300).await «sweep»
}

// Bấm "Huỷ tìm trận": nếu vừa bị ghép thì huỷ trận và trả đối thủ về hàng
async fn cancel(r: &mut MultiplexedConnection, id: i64) -> redis::RedisResult<String> { «cancel»
    CANCEL.key("mm:queue").key("mm:inmatch").arg(format!("p:{id}")).invoke_async(r).await «cancel»
}
`,
  },
};

const LUA = `-- match.lua: ghép cặp NGUYÊN TỬ trong Redis (EVALSHA, mọi instance API dùng chung)
-- KEYS: 1 mm:queue (ZSET, score = MMR) · 2 mm:inmatch (HASH người → trận) · 3 mm:match:<id>
-- ARGV: 1 người chơi · 2 MMR · 3 khoảng ± · 4 mã trận · 5 hạn chấp nhận (unix ms)
local me, mmr, w = ARGV[1], tonumber(ARGV[2]), tonumber(ARGV[3])
if not redis.call('ZSCORE', KEYS[1], me) then
  return nil                                -- mình đã được ghép hoặc đã huỷ
end
local c = redis.call('ZRANGEBYSCORE', KEYS[1], mmr - w, mmr + w, 'WITHSCORES', 'LIMIT', 0, 50)
local best, bestDiff = nil, w + 1
for i = 1, #c, 2 do
  local d = math.abs(tonumber(c[i + 1]) - mmr)
  if c[i] ~= me and d < bestDiff then best, bestDiff = c[i], d end
end
if not best then return nil end             -- chưa có ai hợp: vẫn nằm trong hàng
redis.call('ZREM', KEYS[1], me, best)       -- lấy CẢ HAI ra trong cùng một bước
redis.call('HSET', KEYS[2], me, ARGV[4], best, ARGV[4])
redis.call('HSET', KEYS[3], me, 'pending', best, 'pending', 'deadline', ARGV[5])
return { best, tostring(bestDiff) }

-- cancel.lua: bấm "Huỷ tìm trận"
-- KEYS: 1 mm:queue · 2 mm:inmatch          ARGV: 1 người chơi
if redis.call('ZREM', KEYS[1], ARGV[1]) == 1 then
  return 'left'                             -- còn trong hàng: rời đi sạch sẽ
end
local m = redis.call('HGET', KEYS[2], ARGV[1])
if m then return 'in_match:' .. m end       -- vừa bị ghép: app huỷ trận, trả đối thủ về hàng
return 'not_found'

-- requeue.lua: hết 10 s chưa đủ 2 người chấp nhận (worker quét các trận quá hạn)
-- KEYS: 1 mm:queue · 2 mm:inmatch · 3 mm:match:<id>   ARGV: 1 người đã chấp nhận · 2 MMR · 3 người AFK
redis.call('DEL', KEYS[3])
redis.call('HDEL', KEYS[2], ARGV[1], ARGV[3])
redis.call('ZADD', KEYS[1], ARGV[2], ARGV[1])  -- về lại hàng; giờ vào hàng cũ vẫn nằm trong mm:joined
return 'requeued'

-- Thử bằng redis-cli:
-- redis-cli EVAL "$(cat match.lua)" 3 mm:queue mm:inmatch mm:match:71 p:Bình 1520 50 71 1796032810000
-- redis-cli SLOWLOG GET 5        (script chạy lâu sẽ chặn MỌI lệnh khác)
`;

const SQL = `-- schema.sql: hàng đợi và trận đấu bằng Postgres (bản ngây thơ) (PostgreSQL)
CREATE TABLE queue (
  player_id bigint PRIMARY KEY,
  mmr       int    NOT NULL,
  joined_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON queue (mmr);
CREATE TABLE matches (
  id         bigserial PRIMARY KEY,
  player_a   bigint NOT NULL,
  player_b   bigint NOT NULL,
  mmr_diff   int    NOT NULL,
  status     text   NOT NULL DEFAULT 'pending',   -- pending → accepted / cancelled
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ❌ Tìm đối thủ: SELECT không khoá gì, hai instance thấy cùng một người
SELECT player_id, mmr FROM queue
WHERE player_id <> $1 AND abs(mmr - $2) <= $3      -- abs(...) không dùng được index (mmr)
ORDER BY joined_at LIMIT 1;
INSERT INTO matches (player_a, player_b, mmr_diff) VALUES ($1, $4, $5);
DELETE FROM queue WHERE player_id IN ($1, $4);     -- xoá được 1 dòng? code không kiểm

-- Phát hiện ghép trùng: một người nằm trong 2 trận pending
SELECT p, COUNT(*) FROM (
  SELECT player_a AS p FROM matches WHERE status = 'pending'
  UNION ALL SELECT player_b FROM matches WHERE status = 'pending') t
GROUP BY p HAVING COUNT(*) > 1;

-- Sửa chỉ bằng Postgres: khoá đối thủ, bỏ qua dòng người khác đang giữ
BEGIN;
SELECT player_id, mmr FROM queue
WHERE player_id <> $1 AND mmr BETWEEN $2 - $3 AND $2 + $3   -- dùng được index
ORDER BY joined_at LIMIT 1
FOR UPDATE SKIP LOCKED;
DELETE FROM queue WHERE player_id IN ($1, $4) RETURNING player_id;  -- phải đủ 2 dòng, không thì ROLLBACK
INSERT INTO matches (player_a, player_b, mmr_diff) VALUES ($1, $4, $5);
COMMIT;
`;

const lineOf = (src: string, needle: string) => src.split('\n').findIndex((l) => l.includes(needle)) + 1;
const sq = (a: string, b?: string) => `schema.sql:${lineOf(SQL, a)}${b ? `-${lineOf(SQL, b)}` : ''}`;
const lu = (a: string, b?: string) => `match.lua:${lineOf(LUA, a)}${b ? `-${lineOf(LUA, b)}` : ''}`;

/* ---------------- Kịch bản ---------------- */

function build(inputs: InputValues) {
  const strat = (['naive', 'zrem', 'lua', 'worker'].includes(String(inputs.strategy)) ? inputs.strategy : 'naive') as Strat;
  const widen = inputs.widen !== false;
  const incident = (['none', 'noAccept', 'leave'].includes(String(inputs.incident)) ? inputs.incident : 'none') as Incident;
  const safe = strat === 'lua' || strat === 'worker';
  const redisQ = strat !== 'naive';

  const qp = (name: string, wait: number, tone: Tone = 'muted'): P => ({ name, mmr: MMR[name], wait, tone });
  const r = recorder<S>({
    mode: 'intro',
    queue: [qp('Hoa', 3), qp('An', 8), qp('Em', 2), qp('Giang', 6), qp('Dũng', 14)],
    win: null,
    evs: [],
    matches: [],
    matchHl: [],
    panel: 'chart',
    chartAt: null,
    stats: { matched: 0, dup: 0, stuck: 0 },
    verdict: null,
  });
  const s = r.state;
  let nid = 0;
  let row = -1;
  let mid = 71;
  const ev = (lane: Lane, t: string, text: string, res: string | undefined, tone: Tone, same = false) => {
    if (!same) row++;
    s.evs.push({ id: `e${nid++}`, lane, row, t, text, res, tone });
  };
  const add = (name: string, wait = 0, tone: Tone = 'app') => {
    if (!s.queue.some((p) => p.name === name)) s.queue.push(qp(name, wait, tone));
  };
  const rm = (...names: string[]) => {
    s.queue = s.queue.filter((p) => !names.includes(p.name));
  };
  const tone = (name: string, t: Tone) => {
    const p = s.queue.find((q) => q.name === name);
    if (p) p.tone = t;
  };
  const match = (a: string, b: string, status: string, t: Tone = 'kernel') => {
    s.matches.push({ id: `#${mid++}`, pair: `${a} – ${b}`, diff: Math.abs(MMR[a] - MMR[b]), status, tone: t });
    s.matchHl = [s.matches.length - 1];
    s.stats.matched++;
  };
  const step = (opts: Parameters<typeof r.step>[0], fn?: (s: S) => void) =>
    r.step(opts, (st) => {
      st.matchHl = [];
      st.queue.forEach((p) => {
        if (p.tone === 'app' || p.tone === 'ok') p.tone = 'muted';
      });
      fn?.(st);
    });

  /* ---------- 1. Bài toán ---------- */
  step({
    title: 'Bài toán: ghép trận 1 đấu 1 cân sức trong vài giây',
    note: (
      <>
        <p>
          Game đối kháng 1v1 có xếp hạng. Mỗi người có <b>MMR</b> (điểm kỹ năng, 800 tới 2.400, phần lớn nằm trong khoảng 1.300 tới 1.700). Giờ cao
          điểm: <b>6.000 người đang tìm trận</b>, <b>200 người vào hàng mỗi giây</b>. Hệ thống: <b>3 instance API</b>, Postgres, Redis.
        </p>
        <p>
          Sếp giao bốn yêu cầu: ghép trong khoảng <b>10 giây</b>; hai người chênh MMR <b>càng ít càng tốt</b> (lý tưởng ≤ 100); <b>không ai bị ghép
          vào hai trận</b>; cả hai phải bấm <b>Chấp nhận trong 10 giây</b>, ai không bấm thì người kia được quay lại hàng.
        </p>
      </>
    ),
    code: redisQ ? lu('KEYS: 1 mm:queue') : sq('CREATE TABLE queue', 'CREATE INDEX ON queue'),
    log: log.app('6.000 người trong hàng · 200 lượt vào/giây · 3 instance API'),
  });

  /* ---------- 2. Hàng đợi ---------- */
  step(
    {
      title: 'Hàng đợi lúc 20:00:00',
      note: (
        <>
          <p>
            Năm người đang chờ (ta chỉ nhìn một lát cắt nhỏ của 6.000 người). Hàng được sắp theo MMR.{' '}
            {redisQ ? (
              <>
                Ở đây hàng đợi là một Redis ZSET <code>mm:queue</code> với score = MMR, cộng một HASH <code>mm:joined</code> lưu giờ vào hàng.
              </>
            ) : (
              <>
                Ở đây hàng đợi là bảng <code>queue</code> trong Postgres (player_id, mmr, joined_at).
              </>
            )}
          </p>
          <p>
            Để ý hai người: <b>An</b> (1.500) đã chờ 8 giây, và <b>Dũng</b> (2.350, một trong những người giỏi nhất server) đã chờ 14 giây vì gần
            như không có ai cùng trình.
          </p>
        </>
      ),
      code: redisQ ? lu('KEYS: 1 mm:queue', 'ARGV: 1 người chơi') : sq('CREATE TABLE queue', 'CREATE INDEX ON queue'),
      log: log.app('queue: Hoa 1380, An 1500, Em 1880, Giang 2210, Dũng 2350'),
    },
    (st) => {
      st.mode = 'run';
    },
  );

  /* ---------- 3. Code ---------- */
  const intro: Record<Strat, { title: string; note: ReactNode; code: string }> = {
    naive: {
      title: 'Code ngây thơ: INSERT, SELECT đối thủ, INSERT trận, DELETE',
      code: 'matchmaking:@naive,@nInsert,@nFind,@nMatch,@nDelete',
      note: (
        <>
          <p>
            Phiên bản đầu tiên rất tự nhiên: người chơi bấm "Tìm trận", API chèn họ vào bảng <code>queue</code>, tìm người chờ lâu nhất có MMR chênh
            không quá 50, tạo trận, xoá cả hai khỏi hàng. Test với 2 người trên máy dev: hoàn hảo.
          </p>
          <p>Ba instance API chạy đúng đoạn code này, cùng lúc, trên cùng một bảng.</p>
        </>
      ),
    },
    zrem: {
      title: 'Cách 2: Redis ZSET, dùng ZREM để "giành" đối thủ',
      code: 'matchmaking:@zrem,@zAdd,@zFind,@zClaim,@zSelf',
      note: (
        <>
          <p>
            Chuyển hàng đợi sang Redis ZSET (score = MMR): tìm theo khoảng bằng <code>ZRANGEBYSCORE</code> rất nhanh. Để không giành nhau, dùng một mẹo:{' '}
            <code>ZREM</code> trả về <b>1</b> nếu xoá được, <b>0</b> nếu phần tử không còn. Redis chạy từng lệnh một, nên hai instance cùng ZREM một
            người thì <b>chỉ một bên nhận 1</b>. Ai nhận 1 thì người đó là của mình.
          </p>
          <p>Nghe chắc chắn. Nhưng để ý dòng xoá chính mình khỏi hàng: kết quả của nó bị bỏ qua.</p>
        </>
      ),
    },
    lua: {
      title: 'Cách 3: một Lua script làm trọn việc ghép',
      code: 'matchmaking:@lua,@lLoad,@lCall',
      note: (
        <>
          <p>
            Cách 2 chỉ giành được <b>đối thủ</b> một cách nguyên tử, còn <b>bản thân mình</b> thì không. Cần một thao tác "lấy cả hai hoặc không lấy
            ai". Redis cho ta đúng thứ đó: <b>Lua script</b>. Redis chạy cả script như <b>một lệnh duy nhất</b>: không lệnh nào khác chen vào giữa.
          </p>
          <p>
            Script <code>match.lua</code>: kiểm mình còn trong hàng, tìm người gần MMR nhất trong khoảng, <code>ZREM</code> cả hai, ghi trận. Mọi
            instance gọi cùng một script bằng <code>EVALSHA</code>.
          </p>
        </>
      ),
    },
    worker: {
      title: 'Cách 4: API chỉ xếp hàng, một worker ghép cho cả hệ thống',
      code: 'matchmaking:@worker,@wLeader,@wTick,@wPair,@wCommit',
      note: (
        <>
          <p>
            Đổi hẳn cách nghĩ: API <b>không ghép</b>. Nó chỉ <code>ZADD</code> người chơi vào hàng và trả <code>202 Accepted</code>; client chờ kết quả
            qua WebSocket. Một <b>matcher worker duy nhất</b> cứ 250 ms đọc toàn bộ hàng và ghép cặp.
          </p>
          <p>
            Chỉ có một nơi ghép, nên không còn ai tranh giành. Và vì worker nhìn thấy <b>cả hàng</b> cùng lúc, nó chọn được cặp <b>tốt nhất</b> chứ
            không phải cặp "ai đến trước".
          </p>
        </>
      ),
    },
  };
  step({ title: intro[strat].title, note: intro[strat].note, code: intro[strat].code, log: log.app(`chiến lược: ${STRAT_LABEL[strat]}`) });

  /* ---------- 4. Cuộc đua ---------- */
  if (strat === 'naive') {
    step(
      {
        title: 't=0 ms · Bình (1.520) vào ở api-1, Chi (1.490) vào ở api-2',
        note: (
          <p>
            Cùng một mili giây, hai người bấm "Tìm trận". Load balancer đưa Bình vào <code>api-1</code>, Chi vào <code>api-2</code>. Mỗi instance chèn
            người của mình vào bảng <code>queue</code>.
          </p>
        ),
        code: 'matchmaking:@nInsert',
        log: [log.app('api-1: INSERT queue (Bình, 1520)'), log.app('api-2: INSERT queue (Chi, 1490)')],
      },
      () => {
        ev(0, '0ms', 'INSERT queue (Bình, 1520)', 'Bình vào hàng', 'app');
        ev(1, '0ms', 'INSERT queue (Chi, 1490)', 'Chi vào hàng', 'app', true);
        add('Bình', 0, 'app');
        add('Chi', 0, 'app');
      },
    );
    step(
      {
        title: 't=2 ms · api-1 tìm đối thủ cho Bình: An',
        note: (
          <p>
            api-1 chạy <code>SELECT … WHERE abs(mmr - 1520) &lt;= 50 ORDER BY joined_at LIMIT 1</code>. Trong khoảng ±50 có Chi, An (và chính Bình,
            bị loại). An chờ lâu nhất: <b>chọn An</b>. Câu SELECT không khoá gì cả.
          </p>
        ),
        code: 'matchmaking:@nFind',
        log: log.app('api-1: SELECT … abs(mmr-1520) <= 50 → An'),
      },
      (st) => {
        ev(0, '2ms', 'SELECT … abs(mmr-1520) <= 50', '→ An (chờ lâu nhất)', 'kernel');
        st.win = { center: 'Bình', w: 50 };
        tone('An', 'app');
      },
    );
    step(
      {
        title: 't=2 ms · api-2 tìm đối thủ cho Chi: cũng là An',
        note: (
          <p>
            Cùng lúc, api-2 chạy câu tương tự cho Chi (1.490 ± 50). An vẫn đang nằm trong bảng, vẫn chờ lâu nhất: <b>chọn An</b>. Hai instance vừa
            "nhìn thấy" cùng một người, và không ai biết bên kia cũng đang nhìn.
          </p>
        ),
        code: 'matchmaking:@nFind',
        log: log.warn('api-2: SELECT … abs(mmr-1490) <= 50 → An (trùng!)'),
      },
      (st) => {
        ev(1, '2ms', 'SELECT … abs(mmr-1490) <= 50', '→ An (cũng là An!)', 'danger');
        st.win = { center: 'Chi', w: 50 };
        tone('An', 'danger');
      },
    );
    step(
      {
        title: 't=4 ms · Hai trận được tạo, cùng có An',
        note: (
          <p>
            api-1 chèn trận #71 (An – Bình). api-2 chèn trận #72 (An – Chi). Bảng <code>matches</code> không có ràng buộc nào ngăn một người nằm ở hai
            trận pending.
          </p>
        ),
        code: 'matchmaking:@nMatch',
        log: [log.app('api-1: INSERT matches #71 (An, Bình)'), log.warn('api-2: INSERT matches #72 (An, Chi)')],
      },
      (st) => {
        ev(0, '4ms', 'INSERT matches (An, Bình)', 'trận #71 · Δ20', 'kernel');
        ev(1, '4ms', 'INSERT matches (An, Chi)', 'trận #72 · Δ10', 'danger', true);
        st.win = null;
        match('An', 'Bình', 'chờ chấp nhận');
        match('An', 'Chi', 'chờ chấp nhận', 'danger');
        st.matchHl = [0, 1];
        st.stats.dup = 1;
      },
    );
    step(
      {
        title: 't=5 ms · DELETE: một bên xoá được 2 dòng, bên kia 1 dòng',
        note: (
          <p>
            api-1 xoá (Bình, An): 2 dòng. api-2 xoá (Chi, An): chỉ 1 dòng, vì An đã bị xoá. Con số "1" này chính là dấu hiệu duy nhất cho thấy có
            chuyện, nhưng code không kiểm <code>rowsAffected</code>. Cả hai trả về "Đã tìm thấy trận".
          </p>
        ),
        code: 'matchmaking:@nDelete',
        log: [log.app('api-1: DELETE queue IN (Bình, An) → 2'), log.warn('api-2: DELETE queue IN (Chi, An) → 1 (bỏ qua)')],
      },
      () => {
        ev(0, '5ms', 'DELETE queue IN (Bình, An)', 'DELETE 2', 'kernel');
        ev(1, '5ms', 'DELETE queue IN (Chi, An)', 'DELETE 1 (An đã mất) · kệ', 'danger', true);
        rm('An', 'Bình', 'Chi');
      },
    );
    step(
      {
        title: 'An nhận hai thông báo "Đã tìm thấy trận"',
        note: (
          <p>
            Điện thoại của An hiện hai popup chồng nhau. An bấm Chấp nhận ở cái đầu tiên (#71, với Bình). Trận #72 vẫn ở trạng thái pending: Chi bấm
            Chấp nhận và ngồi chờ một đối thủ <b>không bao giờ tới</b>.
          </p>
        ),
        log: log.warn('push → An ×2; An chấp nhận #71; #72: Chi chờ An'),
      },
      (st) => {
        ev(2, '1s', 'Push: An nhận 2 popup "Đã tìm thấy trận"', 'An vào #71 · Chi ngồi chờ #72 một mình', 'danger');
        st.matches[0].status = 'đang đấu';
        st.matches[0].tone = 'ok';
        st.matches[1].status = 'Chi chờ An…';
      },
    );
    step(
      {
        title: 'Chi chờ 60 giây rồi bị đá về sảnh',
        note: (
          <>
            <p>
              Sau 60 giây, game server huỷ phòng #72 vì thiếu người. Chi về sảnh, mất 1 phút, phải tìm trận lại từ đầu, mất luôn vị trí ưu tiên. Ticket
              support: "game toàn ghép lỗi".
            </p>
            <p>
              Và đây chỉ là <b>một</b> lần. Ở 200 lượt vào/giây, cứ 5 ms lại có một lượt tìm. Phần đông người chơi nằm trong khoảng 1.300 tới 1.700, nên
              hai lượt tìm cùng nhắm vào một người là chuyện <b>xảy ra liên tục</b>, không phải hiếm.
            </p>
          </>
        ),
        code: sq('Phát hiện ghép trùng', 'GROUP BY p HAVING'),
        log: log.warn('#72 cancelled sau 60 s · Chi về sảnh'),
      },
      (st) => {
        ev(2, '61s', 'Game server: #72 thiếu người → huỷ phòng', 'Chi mất 61 giây, về sảnh', 'danger');
        st.matches[1].status = 'huỷ (thiếu người)';
        st.stats.stuck = 1;
        st.verdict = { text: 'An bị ghép 2 trận ✗', tone: 'danger' };
      },
    );
    step(
      {
        title: 'Vì sao? Kiểm-rồi-làm trên dữ liệu dùng chung',
        note: (
          <>
            <p>
              Đây là cùng một lỗi với "đọc số dư rồi trừ" hay "đọc tồn kho rồi bán": <b>check-then-act</b>. Bước "kiểm" (SELECT thấy An còn trong hàng)
              và bước "làm" (tạo trận, xoá An) là hai bước rời. Giữa chúng, instance khác cũng kiểm và cũng thấy An.
            </p>
            <p>
              Một biến <code>Set</code> trong RAM để đánh dấu "An đang được ghép" cũng vô dụng: Bình và Chi ở <b>hai process khác nhau</b>. Thứ quyết
              định ai được An phải nằm ở <b>chỗ dùng chung</b>: database hoặc Redis, và phải là một thao tác nguyên tử.
            </p>
          </>
        ),
        code: sq('❌ Tìm đối thủ', 'DELETE FROM queue WHERE player_id IN ($1, $4);'),
        log: log.app('check-then-act: SELECT (kiểm) và DELETE (làm) tách rời'),
      },
      () => {
        ev(2, '', 'SELECT không khoá · 3 instance cùng đọc một bảng', '200 lượt vào/giây → trùng liên tục', 'dns');
      },
    );
    step(
      {
        title: 'Sửa chỉ bằng Postgres: FOR UPDATE SKIP LOCKED',
        note: (
          <>
            <p>
              Nếu chưa muốn dùng Redis, Postgres làm được: trong một transaction, <code>SELECT … FOR UPDATE SKIP LOCKED</code> khoá người được chọn và{' '}
              <b>bỏ qua</b> những người đang bị transaction khác khoá (thay vì đứng chờ). Rồi <code>DELETE … WHERE player_id IN (me, opp) RETURNING</code>{' '}
              phải trả về đủ <b>2 dòng</b>, không thì ROLLBACK (nghĩa là chính mình vừa bị người khác ghép).
            </p>
            <p>
              Đúng, và đủ cho vài trăm lượt/giây. Cái giá: mỗi lượt tìm là một transaction giữ khoá, hàng đợi nóng (6.000 người, ghi xoá liên tục) tạo
              nhiều dead tuple cho VACUUM. Phần tiếp theo của bài đi theo hướng Redis: đổi <b>Cách làm</b> để xem.
            </p>
          </>
        ),
        code: sq('Sửa chỉ bằng Postgres', 'COMMIT;'),
        log: log.app('FOR UPDATE SKIP LOCKED + DELETE … RETURNING phải đủ 2 dòng'),
      },
      () => {
        ev(2, '', 'FOR UPDATE SKIP LOCKED + DELETE … RETURNING 2 dòng', 'đúng · mỗi lượt tìm giữ 1 transaction', 'dns');
      },
    );
  } else if (strat === 'zrem') {
    step(
      {
        title: 't=0 ms · Bình và Chi ZADD vào mm:queue',
        note: <p>api-1 thêm Bình (score 1.520), api-2 thêm Chi (score 1.490). ZSET tự giữ thứ tự theo score.</p>,
        code: 'matchmaking:@zAdd',
        log: [log.app('api-1: ZADD mm:queue 1520 p:Bình'), log.app('api-2: ZADD mm:queue 1490 p:Chi')],
      },
      () => {
        ev(0, '0ms', 'ZADD mm:queue 1520 Bình', 'Bình vào hàng', 'app');
        ev(1, '0ms', 'ZADD mm:queue 1490 Chi', 'Chi vào hàng', 'app', true);
        add('Bình', 0, 'app');
        add('Chi', 0, 'app');
      },
    );
    step(
      {
        title: 't=1 ms · Cả hai tìm trong ±50: cả hai chọn An',
        note: (
          <p>
            <code>ZRANGEBYSCORE mm:queue 1470 1570</code> (cho Bình) và <code>1440 1540</code> (cho Chi) đều trả về [Chi, An, Bình]. Mỗi bên bỏ chính
            mình ra, chọn An. Giống bản ngây thơ, nhưng lần này có bước giành bằng ZREM.
          </p>
        ),
        code: 'matchmaking:@zFind',
        log: [log.app('api-1: ZRANGEBYSCORE 1470 1570 → [Chi, An, Bình] → An'), log.app('api-2: ZRANGEBYSCORE 1440 1540 → [Chi, An, Bình] → An')],
      },
      (st) => {
        ev(0, '1ms', 'ZRANGEBYSCORE mm:queue 1470 1570', '[Chi, An, Bình] → chọn An', 'dns');
        ev(1, '1ms', 'ZRANGEBYSCORE mm:queue 1440 1540', '[Chi, An, Bình] → chọn An', 'dns', true);
        st.win = { center: 'Bình', w: 50 };
        tone('An', 'app');
      },
    );
    step(
      {
        title: 't=2 ms · ZREM An: api-1 nhận 1, api-2 nhận 0',
        note: (
          <p>
            Hai lệnh <code>ZREM mm:queue An</code> tới Redis gần như cùng lúc. Redis xử lý từng lệnh một: lệnh tới trước xoá được (trả 1), lệnh sau
            không còn gì để xoá (trả 0). <b>api-1 giành được An</b> và tạo trận #71. api-2 biết mình thua, thử lại. Phần này hoạt động đúng.
          </p>
        ),
        code: 'matchmaking:@zClaim',
        log: [log.ok('api-1: ZREM mm:queue An → 1 (giành được)'), log.app('api-2: ZREM mm:queue An → 0 (thua, thử lại)')],
      },
      (st) => {
        ev(0, '2ms', 'ZREM mm:queue An', '→ 1 ✓ giành được An', 'ok');
        ev(1, '2ms', 'ZREM mm:queue An', '→ 0: người khác lấy rồi', 'dns', true);
        rm('An');
        st.win = null;
        match('An', 'Bình', 'chờ chấp nhận');
      },
    );
    step(
      {
        title: 't=3 ms · api-2 thử lại: chọn Bình, ZREM Bình → 1',
        note: (
          <p>
            api-2 tìm lại cho Chi: trong ±50 giờ còn [Chi, Bình]. <b>Bình vẫn đang nằm trong hàng</b>, vì api-1 chưa kịp xoá Bình. api-2 ZREM Bình →
            1, giành được, rồi xoá chính Chi (→ 1) và tạo trận #72 (Chi – Bình).
          </p>
        ),
        code: 'matchmaking:@zFind,@zClaim',
        log: [log.app('api-2: ZRANGEBYSCORE → [Chi, Bình] → Bình'), log.warn('api-2: ZREM Bình → 1 · trận #72 (Chi, Bình)')],
      },
      (st) => {
        ev(1, '3ms', 'thử lại → Bình · ZREM mm:queue Bình', '→ 1 ✓ · ZREM Chi → 1 · trận #72', 'danger');
        st.win = { center: 'Chi', w: 50 };
        rm('Bình', 'Chi');
        match('Chi', 'Bình', 'chờ chấp nhận', 'danger');
        st.stats.dup = 1;
      },
    );
    step(
      {
        title: 't=4 ms · api-1 xoá chính Bình: ZREM → 0, code bỏ qua',
        note: (
          <>
            <p>
              api-1 giờ mới xoá Bình khỏi hàng: <code>ZREM mm:queue Bình</code> trả <b>0</b>. Đó là tín hiệu "ai đó đã giành Bình rồi", nhưng code bỏ
              qua kết quả. Bình giờ nằm ở <b>hai trận</b>: #71 với An và #72 với Chi.
            </p>
            <p>ZREM chỉ giúp ta giành <b>đối thủ</b> nguyên tử. Bản thân mình cũng là "đối thủ" của người khác, và mình không được bảo vệ.</p>
          </>
        ),
        code: 'matchmaking:@zSelf',
        log: log.warn('api-1: ZREM mm:queue Bình → 0 (bỏ qua!) → Bình ở #71 và #72'),
      },
      (st) => {
        ev(0, '4ms', 'ZREM mm:queue Bình (xoá mình)', '→ 0 · code bỏ qua!', 'danger');
        st.win = null;
        st.matchHl = [0, 1];
      },
    );
    step(
      {
        title: 'Kết quả: Bình bị ghép hai trận',
        note: (
          <p>
            Bình nhận hai popup, chọn #71 với An. Trận #72: Chi chờ Bình 60 giây rồi bị đá về sảnh. Ít xảy ra hơn bản ngây thơ (cần ba người dây chuyền),
            nhưng ở 200 lượt vào/giây, "ít" nghĩa là vẫn vài lần mỗi phút.
          </p>
        ),
        log: log.warn('#72 thiếu Bình → huỷ sau 60 s'),
      },
      (st) => {
        ev(2, '61s', 'Bình ở #71 (An) và #72 (Chi)', 'Chi chờ 60 s rồi bị đá về sảnh', 'danger');
        st.matches[0].status = 'đang đấu';
        st.matches[0].tone = 'ok';
        st.matches[1].status = 'huỷ (thiếu Bình)';
        st.stats.stuck = 1;
        st.verdict = { text: 'Bình bị ghép 2 trận ✗', tone: 'danger' };
      },
    );
    step(
      {
        title: 'Vá tiếp bằng tay? Thêm cửa sổ hở mới',
        note: (
          <>
            <p>
              Có thể kiểm: nếu <code>ZREM mình</code> trả 0 thì trả An về hàng (<code>ZADD An</code>) và huỷ trận. Nhưng giữa ZREM An và ZADD An, An{' '}
              <b>biến mất</b> khỏi hàng vài ms (người khác tìm không thấy An). Nếu api-1 chết đúng lúc đó, An <b>mất hẳn</b> khỏi hàng và chờ mãi.
            </p>
            <p>
              Mỗi bản vá thêm một round-trip và một trường hợp cần nghĩ. Thứ ta cần thật sự là "lấy <b>cả hai</b> ra, hoặc không lấy ai", trong{' '}
              <b>một bước</b>. Đổi sang cách 3.
            </p>
          </>
        ),
        code: 'matchmaking:@zClaim,@zSelf',
        log: log.app('cần: ZREM cả hai người trong MỘT thao tác nguyên tử'),
      },
      () => {
        ev(2, '', 'Vá: ZREM mình = 0 → ZADD trả An lại', 'thêm cửa sổ hở · crash giữa chừng = mất An', 'dns');
      },
    );
  } else if (strat === 'lua') {
    step(
      {
        title: 't=0 ms · Bình và Chi vào hàng',
        note: (
          <p>
            api-1 thêm Bình, api-2 thêm Chi: <code>ZADD mm:queue</code> và <code>HSET mm:joined</code> (giờ vào hàng, để tính khoảng MMR theo thời gian
            chờ).
          </p>
        ),
        code: 'matchmaking:@lua',
        log: [log.app('api-1: ZADD mm:queue 1520 p:Bình'), log.app('api-2: ZADD mm:queue 1490 p:Chi')],
      },
      () => {
        ev(0, '0ms', 'ZADD mm:queue 1520 Bình', 'Bình vào hàng', 'app');
        ev(1, '0ms', 'ZADD mm:queue 1490 Chi', 'Chi vào hàng', 'app', true);
        add('Bình', 0, 'app');
        add('Chi', 0, 'app');
      },
    );
    step(
      {
        title: 'Bên trong match.lua',
        note: (
          <>
            <p>Đọc script từ trên xuống:</p>
            <ol>
              <li>
                <code>ZSCORE</code> mình: không còn trong hàng nghĩa là mình <b>đã bị ghép</b> (hoặc đã huỷ) → dừng. Đây là chỗ cách 2 thiếu.
              </li>
              <li>
                <code>ZRANGEBYSCORE</code> trong khoảng ±w, tối đa 50 ứng viên, chọn người gần MMR nhất.
              </li>
              <li>
                <code>ZREM</code> <b>cả hai</b>, ghi <code>mm:inmatch</code> và <code>mm:match:&lt;id&gt;</code> với hạn chấp nhận.
              </li>
            </ol>
            <p>
              Redis chạy cả script này như <b>một lệnh</b>. Trong lúc nó chạy, mọi lệnh khác (kể cả script của instance khác) phải xếp hàng. Không có "ở
              giữa" để ai chen vào.
            </p>
          </>
        ),
        code: lu('local me, mmr, w', "return { best, tostring(bestDiff) }"),
        log: log.app('match.lua: ZSCORE mình → tìm → ZREM cả hai → ghi trận (nguyên tử)'),
      },
      () => {
        ev(2, '', 'match.lua: ZSCORE mình → tìm gần nhất → ZREM cả hai', 'Redis chạy cả script như MỘT lệnh', 'dns');
      },
    );
    step(
      {
        title: 't=1 ms · Script của Bình chạy trước: ghép An – Bình',
        note: (
          <p>
            api-1 gọi <code>EVALSHA match.lua … p:Bình 1520 50</code>. Bình còn trong hàng. Trong 1.470–1.570 có An (chênh 20) và Chi (chênh 30): chọn{' '}
            <b>An</b>. Script xoá cả An và Bình, tạo trận #71. Tất cả xảy ra trước khi Redis nhận lệnh tiếp theo.
          </p>
        ),
        code: lu("redis.call('ZREM', KEYS[1], me, best)", "redis.call('HSET', KEYS[3]"),
        log: log.ok('api-1: EVALSHA match.lua (Bình) → [An, 20] · trận #71'),
      },
      (st) => {
        ev(0, '1ms', 'EVALSHA match.lua (Bình, ±50)', '→ An, Δ20 · ZREM An, Bình · #71', 'ok');
        st.win = { center: 'Bình', w: 50 };
        rm('An', 'Bình');
        match('An', 'Bình', 'chờ chấp nhận');
      },
    );
    step(
      {
        title: 't=1 ms · Script của Chi chạy ngay sau: chưa có ai, Chi ở lại',
        note: (
          <p>
            Script của api-2 (cho Chi) tới sau vài micro giây, phải chờ script của Bình chạy xong. Khi tới lượt: Chi còn trong hàng ✓, nhưng trong
            1.440–1.540 không còn ai (An, Bình đã đi). Script trả <code>nil</code>: Chi <b>tiếp tục chờ</b>, không bị ghép nhầm vào đâu.
          </p>
        ),
        code: lu('if not best then return nil end'),
        log: log.app('api-2: EVALSHA match.lua (Chi) → nil (chưa có ai hợp)'),
      },
      (st) => {
        ev(1, '1ms', 'EVALSHA match.lua (Chi, ±50)', '→ nil: không còn ai trong ±50', 'dns');
        st.win = { center: 'Chi', w: 50 };
        tone('Chi', 'app');
      },
    );
    step(
      {
        title: 't=2,3 s · Duy (1.475) vào: ghép Chi – Duy',
        note: (
          <p>
            2,3 giây sau, Duy vào qua <code>api-3</code>. Script của Duy tìm trong 1.425–1.525: có Chi (chênh 15). Trận #72 (Chi – Duy). Chi chờ 2,3
            giây, mỗi người đúng một trận.
          </p>
        ),
        code: 'matchmaking:@lCall',
        log: log.ok('api-3: EVALSHA match.lua (Duy) → [Chi, 15] · trận #72'),
      },
      (st) => {
        add('Duy', 0, 'app');
        ev(2, '2,3s', 'api-3: Duy (1475) vào → EVALSHA match.lua', '→ Chi, Δ15 · trận #72 · Chi chờ 2,3 s', 'ok');
        st.win = { center: 'Duy', w: 50 };
        rm('Duy', 'Chi');
        match('Chi', 'Duy', 'chờ chấp nhận');
        st.verdict = { text: 'mỗi người đúng 1 trận ✓', tone: 'ok' };
      },
    );
    step(
      {
        title: 'Vì sao đúng, và cái giá của nó',
        note: (
          <>
            <p>
              Redis thực thi lệnh trên <b>một luồng</b>, và một script là một lệnh. Đúng với 3 hay 30 instance API, không cần lock phân tán, không có
              khoá nào bị "bỏ quên" khi instance chết.
            </p>
            <p>
              Cái giá: trong lúc script chạy, Redis <b>không làm gì khác</b>. Script này đọc tối đa 50 ứng viên, mất khoảng 20–50 µs; 200 lần/giây là
              dưới 1% CPU. Đừng bao giờ viết script lặp qua cả hàng 6.000 người hay gọi lệnh chậm bên trong.
            </p>
          </>
        ),
        code: lu('-- redis-cli SLOWLOG'),
        log: log.ok('~30 µs/script × 200 lần/s ≈ 0,6% CPU Redis'),
      },
      (st) => {
        st.win = null;
        ev(2, '', 'Redis đơn luồng: script không bị chen ngang', '~30 µs/lần · 200 lần/s ≈ 0,6% CPU', 'ok');
      },
    );
  } else {
    step(
      {
        title: 't=0 ms · Bình, Chi vào hàng, API trả 202',
        note: (
          <p>
            api-1 và api-2 chỉ làm <code>ZADD mm:queue</code> + <code>HSET mm:joined</code>, rồi trả <code>202 Accepted</code> ngay. Client mở WebSocket
            chờ thông báo "Đã tìm thấy trận". API nhẹ và nhanh, không bao giờ tranh giành gì.
          </p>
        ),
        code: 'matchmaking:@worker',
        log: [log.app('api-1: ZADD Bình → 202'), log.app('api-2: ZADD Chi → 202')],
      },
      () => {
        ev(0, '0ms', 'ZADD mm:queue 1520 Bình', '202 Accepted · chờ qua WebSocket', 'app');
        ev(1, '0ms', 'ZADD mm:queue 1490 Chi', '202 Accepted · chờ qua WebSocket', 'app', true);
        add('Bình', 0, 'app');
        add('Chi', 0, 'app');
      },
    );
    step(
      {
        title: 'Chỉ một worker được ghép: khoá leader trong Redis',
        note: (
          <>
            <p>
              Chạy worker trên 2 máy cho an toàn, nhưng chỉ <b>một</b> được làm việc: <code>SET mm:leader worker-1 NX PX 3000</code>. Ai đặt được là
              leader, phải gia hạn mỗi giây. Nếu worker-1 chết, khoá hết hạn sau 3 giây và worker-2 lên thay.
            </p>
            <p>
              Gia hạn phải kiểm "khoá còn là của mình không" (bằng Lua so sánh giá trị), nếu không một leader cũ chạy chậm có thể gia hạn khoá của
              leader mới.
            </p>
          </>
        ),
        code: 'matchmaking:@wLeader',
        log: [log.ok('worker-1: SET mm:leader NX PX 3000 → OK (leader)'), log.app('worker-2: SET NX → nil (dự phòng)')],
      },
      () => {
        ev(2, '', 'worker-1: SET mm:leader NX PX 3000 → OK', 'là leader · worker-2 đứng chờ dự phòng', 'kernel');
      },
    );
    step(
      {
        title: 't=250 ms · Tick: đọc cả hàng một lần',
        note: (
          <p>
            Mỗi 250 ms, leader đọc <code>ZRANGE mm:queue 0 -1 WITHSCORES</code>: toàn bộ hàng, đã sắp theo MMR, cùng giờ vào hàng. Với 6.000 người, lệnh
            này mất khoảng 1–2 ms. Worker ghép trong RAM của nó.
          </p>
        ),
        code: 'matchmaking:@wTick',
        log: log.app('tick: ZRANGE mm:queue 0 -1 → 7 người'),
      },
      () => {
        ev(2, '250ms', 'tick: ZRANGE mm:queue 0 -1 WITHSCORES', '7 người, đã sắp theo MMR', 'kernel');
      },
    );
    step(
      {
        title: 'Người chờ lâu nhất chọn trước, lấy người gần MMR nhất',
        note: (
          <>
            <p>
              Thuật toán tham lam đơn giản: duyệt theo thời gian chờ giảm dần. <b>Dũng</b> (chờ 14 s, khoảng ±{winOf(14, widen)}): Giang chênh 140, chưa
              đủ gần. <b>An</b> (chờ 8 s, ±{winOf(8, widen)}): Chi chênh 10, Bình chênh 20 → <b>chọn Chi</b>.
            </p>
            <p>
              So với cách 3: ở đó Bình "đến trước" nên lấy mất An (chênh 20). Worker nhìn cả hàng nên ra cặp <b>sát hơn</b> (chênh 10). Đó là lợi thế về
              công bằng của việc ghép theo lô.
            </p>
          </>
        ),
        code: 'matchmaking:@wPair',
        log: [log.app(`Dũng ±${winOf(14, widen)}: Giang Δ140 → bỏ qua`), log.ok(`An ±${winOf(8, widen)}: Chi Δ10, Bình Δ20 → Chi`)],
      },
      (st) => {
        ev(2, '250ms', `Dũng (14 s, ±${winOf(14, widen)}): Giang Δ140`, 'chưa đủ gần → bỏ qua', 'dns');
        ev(2, '250ms', `An (8 s, ±${winOf(8, widen)}): Chi Δ10, Bình Δ20`, '→ chọn Chi (gần nhất)', 'ok');
        st.win = { center: 'An', w: winOf(8, widen) };
        tone('Chi', 'app');
      },
    );
    step(
      {
        title: 'Ghi trận: Lua ZREM cả hai, nếu cả hai còn trong hàng',
        note: (
          <p>
            Worker là nơi ghép duy nhất, nhưng người chơi vẫn có thể <b>huỷ</b> qua API bất kỳ lúc nào. Nên bước ghi vẫn dùng script nguyên tử: chỉ
            ZREM An và Chi nếu <b>cả hai</b> còn trong hàng, rồi tạo trận #71. Bình chưa có ai hợp, chờ tick sau.
          </p>
        ),
        code: 'matchmaking:@wCommit',
        log: log.ok('createMatchAtomic(An, Chi) → trận #71 · Δ10'),
      },
      (st) => {
        ev(2, '251ms', 'createMatchAtomic: ZREM An, Chi', 'trận #71 · An – Chi · Δ10', 'ok');
        st.win = null;
        rm('An', 'Chi');
        match('An', 'Chi', 'chờ chấp nhận');
        tone('Bình', 'muted');
        st.verdict = { text: 'không race, cặp sát hơn ✓', tone: 'ok' };
      },
    );
    step(
      {
        title: 'Cái giá của một worker duy nhất',
        note: (
          <>
            <p>
              Thêm tối đa <b>250 ms</b> độ trễ (chờ tick). Phải có leader election và dự phòng: nếu leader chết, 3 giây không ai được ghép. Một vòng
              lặp phải xử lý cả hàng: 6.000 người mỗi 250 ms là dễ, 600.000 người thì phải chia hàng theo khu vực / chế độ chơi, mỗi phần một worker.
            </p>
            <p>Đổi lại: logic ghép nằm một chỗ, dễ test, dễ thay thuật toán (ghép theo lô, cân bằng nhiều tiêu chí) mà không lo race.</p>
          </>
        ),
        code: 'matchmaking:@wLeader,@wTick',
        log: log.app('+≤250 ms độ trễ · cần leader + dự phòng · 1 worker cho mỗi phần hàng'),
      },
      () => {
        ev(2, '', 'Một nơi ghép duy nhất → không race', 'trễ ≤ 250 ms · cần leader + dự phòng', 'dns');
      },
    );
  }

  /* ---------- 5. Nới khoảng MMR ---------- */
  const trigger = strat === 'worker' ? 'tick của worker' : 'client gọi lại /queue/search mỗi 2 giây';
  if (widen) {
    step(
      {
        title: 'Dũng (2.350) chờ 14 giây: khoảng MMR nới dần',
        note: (
          <>
            <p>
              Dũng gần như không có ai cùng trình: người gần nhất là Giang (2.210), chênh <b>140</b>. Với khoảng cố định ±50, Dũng sẽ chờ mãi. Nên khoảng
              được <b>nới theo thời gian chờ</b>: ±50 lúc đầu, +5 mỗi giây, tối đa ±200. Ở giây 14, Dũng tìm trong ±120: vẫn chưa tới Giang.
            </p>
            <p>Việc tìm lại được kích hoạt bởi {trigger}, mỗi lần dùng khoảng mới.</p>
          </>
        ),
        code: 'matchmaking:@window',
        log: log.app('Dũng: chờ 14 s → ±120 · Giang Δ140 → chưa ghép'),
      },
      (st) => {
        st.win = { center: 'Dũng', w: 120 };
        st.chartAt = 14;
        tone('Dũng', 'app');
        ev(2, '14s', 'Dũng: chờ 14 s → khoảng ±120 · Giang Δ140', 'chưa ghép · khoảng tiếp tục nới', 'dns');
      },
    );
    step(
      {
        title: 't=18 s · ±140 chạm tới Giang: ghép Dũng – Giang',
        note: (
          <p>
            Giây 18: khoảng của Dũng là ±140, Giang (chênh 140) vừa lọt vào. Trận #{mid} (Dũng – Giang). Chênh lệch lớn hơn lý tưởng, nhưng một trận hơi
            lệch tốt hơn nhiều so với một người chơi giỏi nhất server bỏ game vì chờ.
          </p>
        ),
        code: 'matchmaking:@window',
        log: log.ok(`t=18 s: Dũng ±140 → Giang · trận #${mid} · Δ140`),
      },
      (st) => {
        st.win = { center: 'Dũng', w: 140 };
        st.chartAt = 18;
        ev(2, '18s', 'Dũng: chờ 18 s → khoảng ±140 → Giang', `trận #${mid} · Δ140 (chấp nhận được)`, 'ok');
        rm('Dũng', 'Giang');
        match('Dũng', 'Giang', 'chờ chấp nhận');
      },
    );
  } else {
    step(
      {
        title: 'Dũng (2.350) chờ với khoảng cố định ±50',
        note: (
          <p>
            Người gần Dũng nhất là Giang (2.210), chênh <b>140</b>. Khoảng cố định ±50 không bao giờ chạm tới. Dù {trigger}, kết quả vẫn là "chưa có ai
            hợp". 14 giây, 30 giây, 60 giây…
          </p>
        ),
        code: 'matchmaking:@window',
        log: log.warn('Dũng: ±50 cố định · Giang Δ140 → không bao giờ ghép'),
      },
      (st) => {
        st.win = { center: 'Dũng', w: 50 };
        st.chartAt = 30;
        tone('Dũng', 'danger');
        st.queue.forEach((p) => {
          if (p.name === 'Dũng') p.wait = 30;
        });
        ev(2, '14s', 'Dũng: khoảng cố định ±50 · Giang Δ140', 'không bao giờ đủ gần', 'danger');
      },
    );
    step(
      {
        title: 't=90 s · Dũng thoát game',
        note: (
          <p>
            Sau 90 giây, Dũng tắt game. Giang (2.210) cũng đang chờ lâu vì lý do tương tự. Những người ở hai đầu bảng MMR, thường là người chơi trung
            thành nhất, lại là người chịu thiệt nhất với khoảng cố định.
          </p>
        ),
        code: 'matchmaking:@window',
        log: log.warn('t=90 s: Dũng thoát game'),
      },
      (st) => {
        st.win = null;
        st.chartAt = 90;
        ev(2, '90s', 'Dũng bấm Thoát sau 90 giây chờ', 'người giỏi nhất server bỏ đi', 'danger');
        rm('Dũng');
        st.stats.stuck++;
      },
    );
  }
  step(
    {
      title: 'Đánh đổi: công bằng hay thời gian chờ',
      note: (
        <>
          <p>
            Khoảng hẹp = trận cân sức nhưng chờ lâu, khoảng rộng = chờ ngắn nhưng trận lệch. Bảng bên phải là ước lượng trên 6.000 người (phân bố MMR
            dạng chuông, đơn giản hoá):
          </p>
          <ul>
            <li>
              Cố định ±50: chênh trung bình 18, nhưng <b>4% người chờ quá 60 giây</b> (hai đầu bảng).
            </li>
            <li>
              Nới ±50 → ±200: chênh trung bình 31, p95 chờ 14 giây, <b>không ai quá 30 giây</b>.
            </li>
            <li>Cố định ±200: chờ rất ngắn, nhưng chênh trung bình 65: người mới gặp cao thủ.</li>
          </ul>
          <p>Không có đáp án đúng tuyệt đối: đây là quyết định sản phẩm, backend phải đưa ra con số để quyết.</p>
        </>
      ),
      code: 'matchmaking:@window',
      log: log.app('±50: Δ18, 4% chờ > 60 s · nới: Δ31, p95 14 s · ±200: Δ65'),
    },
    (st) => {
      st.win = null;
      st.panel = 'table';
    },
  );

  /* ---------- 6. Sự cố ---------- */
  if (incident === 'noAccept') {
    step(
      {
        title: 'Lan (1.900) vào, ghép với Em: cả hai phải bấm Chấp nhận trong 10 s',
        note: (
          <p>
            Lan vào hàng, được ghép với Em (1.880, chênh 20): trận #{mid}. Cả hai nhận popup "Đã tìm thấy trận, Chấp nhận trong 10 giây". Em bấm ngay.
            Lan vừa đặt điện thoại xuống đi pha mì.
          </p>
        ),
        code: safe ? lu("redis.call('HSET', KEYS[3]") : 'matchmaking:@nMatch',
        log: [log.app(`trận #${mid}: Em – Lan, hạn chấp nhận 10 s`), log.ok('Em: accepted'), log.app('Lan: (không phản hồi)')],
      },
      (st) => {
        st.panel = 'chart';
        add('Lan', 0, 'app');
        rm('Lan', 'Em');
        match('Em', 'Lan', 'chờ chấp nhận');
        ev(0, '20s', 'Em bấm Chấp nhận', 'Em: accepted ✓', 'ok');
        ev(1, '20s', 'Lan: không phản hồi (AFK)', 'Lan: pending…', 'dns', true);
      },
    );
    step(
      {
        title: safe ? 'Hết 10 giây: worker dọn trận, Em về lại hàng' : 'Hết 10 giây: không ai dọn, Em kẹt',
        note: safe ? (
          <>
            <p>
              Worker quét các trận quá hạn (<code>deadline</code> trong <code>mm:match:{mid - 1}</code>). Trận #{mid - 1} chưa đủ 2 người chấp nhận:
              chạy <code>requeue.lua</code>. Em về lại hàng với <b>giờ vào hàng cũ</b> (vẫn còn trong <code>mm:joined</code>), nên khoảng MMR của Em
              tiếp tục rộng và Em được ưu tiên. Lan bị phạt không được tìm trận trong 5 phút (<code>SET mm:ban:Lan 1 EX 300</code>).
            </p>
          </>
        ) : (
          <>
            <p>
              Code {strat === 'naive' ? 'ngây thơ' : 'cách 2'} không có khái niệm "hạn chấp nhận". Trận #{mid - 1} nằm ở pending mãi. Em đã rời hàng, màn
              hình hiện "Đang chờ đối thủ…" vô thời hạn. Em phải tắt app mở lại, và tìm lại từ đầu.
            </p>
            <p>Thiếu một trạng thái có hạn chót và một tiến trình dọn dẹp: đó là phần lớn độ phức tạp thật của ghép trận.</p>
          </>
        ),
        code: safe ? 'matchmaking:@sweep' : 'matchmaking:@nMatch',
        log: safe ? [log.ok(`sweep: #${mid - 1} quá hạn → requeue.lua → Em về hàng`), log.app('SET mm:ban:Lan 1 EX 300')] : log.warn(`#${mid - 1} pending mãi · Em kẹt`),
      },
      (st) => {
        if (safe) {
          ev(2, '30s', `sweeper: #${mid - 1} quá hạn → requeue.lua`, 'Em về hàng (giữ giờ vào cũ) · Lan phạt 5 phút', 'ok');
          add('Em', 30, 'ok');
          st.matches[st.matches.length - 1].status = 'huỷ · Em về hàng';
          st.matches[st.matches.length - 1].tone = 'muted';
        } else {
          ev(2, '30s', 'không có hạn chót, không có ai dọn', 'Em kẹt ở "Đang chờ đối thủ…"', 'danger');
          st.matches[st.matches.length - 1].status = 'pending mãi';
          st.matches[st.matches.length - 1].tone = 'danger';
          st.stats.stuck++;
        }
        st.matchHl = [st.matches.length - 1];
      },
    );
  } else if (incident === 'leave') {
    const res1 = strat === 'naive' ? 'DELETE queue Hoa → 0 dòng' : strat === 'zrem' ? 'ZREM mm:queue Hoa → 0' : 'cancel.lua → "in_match:' + mid + '"';
    step(
      {
        title: 'Khải (1.400) vào đúng lúc Hoa bấm "Huỷ tìm trận"',
        note: (
          <p>
            Hoa (1.380) chờ lâu quá, bấm Huỷ. Cùng mili giây đó, Khải (1.400) vào hàng và được ghép với Hoa (chênh 20): trận #{mid}. Lệnh huỷ của Hoa tới
            server <b>sau</b> khi Hoa đã bị lấy ra khỏi hàng: {res1}.
          </p>
        ),
        code: strat === 'naive' ? 'matchmaking:@nCancel' : strat === 'zrem' ? 'matchmaking:@zCancel' : 'matchmaking:@cancel',
        log: [log.app(`trận #${mid}: Hoa – Khải`), log.app(`Hoa huỷ: ${res1}`)],
      },
      (st) => {
        st.panel = 'chart';
        add('Khải', 0, 'app');
        rm('Khải', 'Hoa');
        ev(0, '20s', 'Khải (1400) vào → ghép với Hoa', `trận #${mid} · Δ20`, 'kernel');
        match('Hoa', 'Khải', 'chờ chấp nhận');
        ev(1, '20s', 'Hoa bấm "Huỷ tìm trận"', res1, safe ? 'dns' : 'danger', true);
      },
    );
    step(
      {
        title: safe ? 'Huỷ an toàn: huỷ trận, trả Khải về đầu hàng' : 'API báo "Đã huỷ", nhưng trận vẫn còn',
        note: safe ? (
          <p>
            <code>cancel.lua</code> thấy Hoa không còn trong hàng nhưng đang ở trận #{mid - 1}. App huỷ trận đó, đưa Khải về hàng với giờ vào cũ, và báo
            Hoa: "Bạn vừa được ghép, huỷ lúc này tính là bỏ trận" (hoặc cho Hoa vào trận luôn, tuỳ thiết kế). Không ai bị bỏ lại.
          </p>
        ) : (
          <p>
            Code huỷ chỉ xoá Hoa khỏi hàng; xoá được 0 dòng thì kệ, vẫn trả "Đã huỷ". Màn hình Hoa về sảnh. Nhưng trận #{mid - 1} vẫn tồn tại: Khải bấm
            Chấp nhận và chờ một người đã đi. Hai thao tác (ghép và huỷ) chạm vào cùng một người mà không ai kiểm kết quả của nhau.
          </p>
        ),
        code: safe ? lu('local m = redis.call', "return 'not_found'") : strat === 'naive' ? 'matchmaking:@nCancel' : 'matchmaking:@zCancel',
        log: safe ? log.ok(`#${mid - 1} huỷ · Khải về hàng (ưu tiên)`) : log.warn(`#${mid - 1}: Khải chờ Hoa mãi`),
      },
      (st) => {
        if (safe) {
          ev(2, '20s', `huỷ #${mid - 1} · Khải về hàng (giữ giờ vào cũ)`, 'Hoa: "huỷ lúc này = bỏ trận"', 'ok');
          add('Khải', 0, 'ok');
          st.matches[st.matches.length - 1].status = 'huỷ · Khải về hàng';
          st.matches[st.matches.length - 1].tone = 'muted';
        } else {
          ev(2, '80s', 'Hoa đã về sảnh · trận vẫn pending', 'Khải chờ Hoa 60 s rồi bị đá', 'danger');
          st.matches[st.matches.length - 1].status = 'Khải chờ Hoa…';
          st.matches[st.matches.length - 1].tone = 'danger';
          st.stats.stuck++;
        }
        st.matchHl = [st.matches.length - 1];
      },
    );
  }

  /* ---------- 7. Còn hỏng ở đâu ---------- */
  const still: Record<Strat, ReactNode> = {
    naive: null,
    zrem: (
      <ul>
        <li>Giành đối thủ nguyên tử, nhưng không giành chính mình: chuỗi ba người vẫn ghép trùng.</li>
        <li>Mỗi lượt tìm 3–4 round-trip tới Redis; mỗi bản vá thêm round-trip và cửa sổ hở.</li>
        <li>Không có hạn chấp nhận, không có huỷ an toàn (thử Inputs "Sự cố").</li>
      </ul>
    ),
    lua: (
      <ul>
        <li>Ghép kiểu "ai đến trước được trước": không tối ưu toàn cục (Bình lấy An chênh 20, trong khi An – Chi chỉ chênh 10).</li>
        <li>Người đang chờ chỉ được ghép khi có lượt tìm mới (client gọi lại mỗi 2 giây): thêm tải và thêm trễ.</li>
        <li>Script phải ngắn: Redis đứng yên trong lúc script chạy. Hàng rất lớn thì chia key theo khu vực / chế độ / bucket MMR.</li>
      </ul>
    ),
    worker: (
      <ul>
        <li>Trễ thêm tới 250 ms, cần leader election và theo dõi worker (không có leader = không ai được ghép).</li>
        <li>Một vòng lặp có giới hạn: hàng hàng trăm nghìn người phải chia theo khu vực / chế độ, mỗi phần một worker.</li>
        <li>Thêm một thành phần phải deploy và giám sát, nhưng logic ghép tập trung, dễ thay đổi và dễ test nhất.</li>
      </ul>
    ),
  };
  if (strat !== 'naive') {
    step(
      {
        title: safe ? `${strat === 'lua' ? 'Cách 3' : 'Cách 4'} còn giới hạn gì?` : 'Cách này còn hỏng ở đâu?',
        note: still[strat],
        log: log.app(`giới hạn của ${STRAT_LABEL[strat]}`),
      },
      (st) => {
        st.panel = 'chart';
      },
    );
  }

  /* ---------- 8. So sánh ---------- */
  step(
    {
      title: 'So sánh 4 cách',
      note: (
        <p>
          Cùng một tình huống: An chờ sẵn, Bình và Chi vào cùng lúc ở hai instance. "Round-trip" là số lần gọi Redis/DB cho một lượt tìm. Đổi Inputs
          để xem từng ô xảy ra thế nào.
        </p>
      ),
      log: log.app('so sánh: ghép trùng, chất lượng cặp, độ trễ, độ phức tạp'),
    },
    (st) => {
      st.mode = 'compare';
    },
  );
  step(
    {
      title: 'Chọn cách nào, khi nào?',
      note: (
        <>
          <p>
            <b>Mới bắt đầu, vài trăm người online</b>: Postgres với <code>FOR UPDATE SKIP LOCKED</code> là đủ, khỏi thêm thành phần. <b>Hàng nghìn người,
            nhiều instance</b>: Lua script trong Redis (cách 3), đơn giản và nhanh. <b>Cần chất lượng cặp tốt, luật ghép phức tạp</b> (đội 5 người, vai
            trò, ping): một matcher worker theo lô (cách 4), chia hàng theo khu vực/chế độ.
          </p>
          <p>Dù cách nào: khoảng MMR nới dần theo thời gian chờ, hạn chấp nhận 10 giây có tiến trình dọn, và huỷ phải kiểm "mình đã bị ghép chưa".</p>
        </>
      ),
      log: log.ok('nhỏ → SKIP LOCKED · vừa → Lua · luật phức tạp → worker'),
    },
    (st) => {
      st.mode = 'choose';
    },
  );
  step(
    {
      title: 'Tổng kết',
      note: (
        <p>
          Ghép trận là một bài toán <b>giành tài nguyên dùng chung</b> (người chơi trong hàng) giữa nhiều process. Quy tắc giống mọi bài khác: thao tác
          "kiểm và lấy" phải nguyên tử ở nơi dùng chung, và phải lấy <b>tất cả</b> những gì mình cần trong cùng một bước. Thử đổi <b>Cách làm</b>, tắt{' '}
          <b>Nới khoảng MMR</b>, và chọn từng <b>Sự cố</b>.
        </p>
      ),
      log: log.ok('nguyên tử · lấy cả hai · có hạn chót · huỷ có kiểm'),
    },
    (st) => {
      st.mode = 'run';
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TOK_X0 = 30;
const TOK_DX = 72;
const TOK_W = 64;
const TOK_Y = 48;
const LANE_X = [62, 342];
const LANE_W = 274;
const ROW0 = 182;
const ROW_H = 36;
const WIN = 7;

function EvCard({ ev }: { ev: Ev }) {
  const x = ev.lane === 2 ? LANE_X[0] : LANE_X[ev.lane];
  const w = ev.lane === 2 ? LANE_X[1] + LANE_W - LANE_X[0] : LANE_W;
  const h = ev.res ? 32 : 20;
  return (
    <g className={`fit-box tone-${ev.tone}`}>
      <rect className="fit-frame" x={x} y={0} width={w} height={h} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.3 }} />
      <text x={x + 8} y={13} className="mono" fontSize={11}>
        {ev.text}
      </text>
      {ev.res && (
        <text x={x + 8} y={27} fontSize={13} style={{ fill: 'var(--tone)' }}>
          {ev.res}
        </text>
      )}
    </g>
  );
}

function Chart({ at, widen }: { at: number | null; widen: boolean }) {
  const X0 = 660;
  const Y0 = 400;
  const XS = 8.5; // px mỗi giây (0..30 s)
  const YS = 0.6; // px mỗi điểm MMR (0..200)
  const px = (t: number) => X0 + Math.min(30, t) * XS;
  const py = (w: number) => Y0 - w * YS;
  const pts = Array.from({ length: 31 }, (_, t) => `${px(t)},${py(winOf(t, true))}`).join(' ');
  const cur = at === null ? null : winOf(Math.min(at, 30), widen);
  return (
    <>
      <Box x={630} y={214} w={314} h={218} title="Khoảng MMR theo thời gian chờ" tone="muted">
        <g />
      </Box>
      <line x1={X0} y1={Y0} x2={X0 + 268} y2={Y0} style={{ stroke: 'var(--line-2)' }} />
      <line x1={X0} y1={Y0} x2={X0} y2={py(215)} style={{ stroke: 'var(--line-2)' }} />
      <polyline points={pts} className="tone-dns" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: widen ? 2.5 : 1.2, opacity: widen ? 1 : 0.45 }} />
      <line x1={X0} y1={py(50)} x2={X0 + 255} y2={py(50)} className="tone-kernel" style={{ stroke: 'var(--tone)', strokeWidth: widen ? 1.2 : 2.5, opacity: widen ? 0.45 : 1 }} />
      <line x1={X0} y1={py(140)} x2={X0 + 255} y2={py(140)} className="tone-danger" style={{ stroke: 'var(--tone)', strokeDasharray: '5 4', strokeWidth: 1 }} />
      <text x={X0 + 6} y={py(140) - 5} fontSize={12} className="tone-danger" style={{ fill: 'var(--tone)' }}>
        Dũng–Giang chênh 140
      </text>
      <text x={X0 + 6} y={py(50) + 14} fontSize={12} className="tone-kernel" style={{ fill: 'var(--tone)' }}>
        cố định ±50
      </text>
      <text x={X0 + 268} y={py(200) - 6} fontSize={12} textAnchor="end" className="tone-dns" style={{ fill: 'var(--tone)' }}>
        nới tới ±200
      </text>
      <text x={X0 + 268} y={Y0 + 16} fontSize={12} textAnchor="end" style={{ fill: 'var(--muted)' }}>
        chờ (giây) → 30
      </text>
      <text x={X0 - 4} y={Y0 + 16} fontSize={12} style={{ fill: 'var(--muted)' }}>
        0
      </text>
      {cur !== null && at !== null && (
        <g className={`tone-${cur >= 140 ? 'ok' : 'app'}`}>
          <circle cx={px(at)} cy={py(cur)} r={5.5} style={{ fill: 'var(--tone)' }} />
          <text
            x={px(at) - 8}
            y={py(cur) + 18}
            fontSize={12}
            textAnchor="end"
            style={{ fill: 'var(--tone)', stroke: 'var(--bg-2)', strokeWidth: 4, paintOrder: 'stroke', strokeLinejoin: 'round' }}
          >
            Dũng {at} s: ±{cur}
          </text>
        </g>
      )}
    </>
  );
}

function Tradeoff() {
  return (
    <Html x={630} y={214} w={314} h={218}>
      <MiniTable
        title="Công bằng ↔ thời gian chờ (6.000 người)"
        head={['khoảng', 'Δ TB', 'p95 chờ', '> 60 s']}
        rows={[
          ['cố định ±50', '18', '41 s', '4%'],
          ['±50 → ±200', '31', '14 s', '0%'],
          ['cố định ±200', '65', '3 s', '0%'],
        ]}
        highlight={[1]}
        tone="dns"
      />
      <div style={{ fontSize: 13, color: 'var(--muted)', padding: '6px 4px', lineHeight: 1.35 }}>
        Ước lượng mô phỏng, phân bố MMR hình chuông quanh 1.500. Δ = chênh MMR của cặp.
      </div>
    </Html>
  );
}

function CompareTable() {
  const head = ['Cách', 'Bình + Chi cùng lúc', 'Cặp tạo ra', 'Round-trip', 'Độ trễ', 'Hạn chấp nhận, huỷ', 'Phức tạp'];
  const rows: [string, Tone, string[]][] = [
    ['1. SELECT rồi ghép', 'danger', ['An ở 2 trận', 'An–Bình + An–Chi', '4 (DB)', '~5 ms', 'không có', 'thấp']],
    ['2. ZSET + ZREM giành', 'dns', ['Bình ở 2 trận (chuỗi 3 người)', 'An–Bình + Chi–Bình', '3–4', '~2 ms', 'không có', 'thấp']],
    ['3. Lua nguyên tử', 'kernel', ['✓ mỗi người 1 trận', 'An–Bình (Δ20), Chi chờ Duy', '1', '~1 ms', 'cancel.lua, requeue.lua', 'vừa']],
    ['4. Một worker ghép', 'ok', ['✓ mỗi người 1 trận', 'An–Chi (Δ10), cặp sát hơn', '1 (worker)', '≤ 250 ms', 'sweeper trong worker', 'cao hơn']],
  ];
  return (
    <Html x={16} y={12} w={928} h={420}>
      <div className="minitable tone-muted" style={{ height: '100%' }}>
        <div className="minitable-title">An (1.500) chờ sẵn · Bình (1.520) vào ở api-1 · Chi (1.490) vào ở api-2, cùng một mili giây</div>
        <table style={{ fontFamily: 'var(--hand)', fontSize: 15 }}>
          <thead>
            <tr>
              {head.map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([name, t, cells]) => (
              <tr key={name}>
                <td style={{ padding: '20px 8px', color: `var(--c-${t})`, fontWeight: 700 }}>{name}</td>
                {cells.map((c, j) => (
                  <td key={j} style={{ padding: '20px 8px' }}>
                    {c}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Html>
  );
}

function ChooseCards() {
  const cards: { tone: Tone; title: string; lines: string[] }[] = [
    { tone: 'kernel', title: 'Vài trăm người online', lines: ['Postgres là đủ', 'FOR UPDATE SKIP LOCKED', 'DELETE … RETURNING đủ 2 dòng'] },
    { tone: 'dns', title: 'Hàng nghìn người, nhiều API', lines: ['Redis ZSET + Lua nguyên tử', 'kiểm mình + ZREM cả hai', '1 round-trip mỗi lượt tìm'] },
    { tone: 'ok', title: 'Luật ghép phức tạp', lines: ['matcher worker theo lô', 'leader lock + dự phòng', 'chia hàng theo khu vực/chế độ'] },
  ];
  return (
    <>
      {cards.map((c, i) => (
        <Box key={c.title} x={16 + i * 312} y={20} w={300} h={170} title={c.title} tone={c.tone}>
          {c.lines.map((l, j) => (
            <text key={j} x={14} y={62 + j * 30} fontSize={14.5}>
              {l}
            </text>
          ))}
        </Box>
      ))}
      <Box x={16} y={214} w={924} h={210} title="Con số để nhớ" tone="muted">
        {[
          '200 lượt vào/giây → mỗi 5 ms một lượt tìm: hai lượt nhắm cùng một người là chuyện thường, không phải hiếm.',
          'Lua script ~20–50 µs; Redis đứng yên trong lúc đó → giữ script ngắn, tối đa vài chục ứng viên.',
          'Khoảng MMR: ±50 lúc đầu, +5 mỗi giây, tối đa ±200 → không ai chờ quá ~30 giây.',
          'Chấp nhận trong 10 s; AFK phạt 5 phút; người đã bấm về hàng với giờ vào cũ.',
        ].map((l, j) => (
          <text key={j} x={14} y={66 + j * 36} fontSize={15}>
            • {l}
          </text>
        ))}
      </Box>
    </>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const strat = (inputs.strategy as Strat) ?? 'naive';
  const widen = inputs.widen !== false;
  const incident = (inputs.incident as Incident) ?? 'none';
  const st = s.stats;
  const incLabel: Record<Incident, string> = { none: 'không có sự cố', noAccept: 'có người không chấp nhận', leave: 'huỷ đúng lúc được ghép' };

  const bottom = (
    <>
      <Pill x={16} y={448} text={`trận đã tạo: ${st.matched}`} tone={st.matched ? 'kernel' : 'muted'} />
      <Pill x={146} y={448} text={`ghép trùng: ${st.dup}`} tone={st.dup ? 'danger' : 'muted'} solid={st.dup > 0} />
      <Pill x={264} y={448} text={`kẹt / bỏ game: ${st.stuck}`} tone={st.stuck ? 'danger' : 'muted'} />
      <Pill x={16} y={484} text={STRAT_LABEL[strat]} tone="app" solid />
      <Pill x={16 + STRAT_LABEL[strat].length * 6.7 + 24} y={484} text={widen ? 'khoảng nới dần' : 'khoảng cố định ±50'} tone="muted" />
      <Pill x={410} y={448} text={incLabel[incident]} tone="muted" />
      {s.verdict && <Pill x={944 - (s.verdict.text.length * 6.7 + 14)} y={484} text={s.verdict.text} tone={s.verdict.tone} solid />}
    </>
  );
  if (s.mode === 'compare' || s.mode === 'choose') {
    return (
      <Stage label="So sánh các cách ghép trận">
        {s.mode === 'compare' ? <CompareTable /> : <ChooseCards />}
        {bottom}
      </Stage>
    );
  }

  const q = [...s.queue].sort((a, b) => a.mmr - b.mmr);
  const idx = (n: string) => q.findIndex((p) => p.name === n);
  let bracket: { x1: number; x2: number; label: string } | null = null;
  if (s.win) {
    const c = MMR[s.win.center];
    const inRange = q.map((p, i) => (Math.abs(p.mmr - c) <= s.win!.w ? i : -1)).filter((i) => i >= 0);
    const ci = idx(s.win.center);
    const ids = inRange.length ? inRange : ci >= 0 ? [ci] : [];
    if (ids.length) {
      bracket = {
        x1: TOK_X0 + Math.min(...ids) * TOK_DX - 5,
        x2: TOK_X0 + Math.max(...ids) * TOK_DX + TOK_W + 5,
        label: `±${s.win.w} quanh ${s.win.center} ${c}`,
      };
    }
  }
  const lastRow = s.evs.length ? s.evs[s.evs.length - 1].row : -1;
  const first = Math.max(0, lastRow - WIN + 1);
  const vis = s.evs.filter((e) => e.row >= first);
  const laneNames = strat === 'worker' ? ['api-1 (chỉ ZADD)', 'api-2 (chỉ ZADD)'] : ['api-1', 'api-2'];

  return (
    <Stage label="Ghép trận theo MMR">
      <Box
        x={16}
        y={8}
        w={600}
        h={146}
        title={strat === 'naive' ? 'Hàng đợi: bảng queue (Postgres), sắp theo MMR' : 'Hàng đợi: mm:queue (Redis ZSET, score = MMR)'}
        tone={strat === 'naive' ? 'kernel' : 'dns'}
      >
        <g />
      </Box>
      {bracket && (
        <g className="tone-app">
          <rect x={bracket.x1} y={TOK_Y - 6} width={bracket.x2 - bracket.x1} height={74} rx={8} style={{ fill: 'none', stroke: 'var(--tone)', strokeDasharray: '6 4', strokeWidth: 1.6 }} />
          <text x={Math.min(Math.max((bracket.x1 + bracket.x2) / 2, 110), 520)} y={TOK_Y + 86} fontSize={13} textAnchor="middle" style={{ fill: 'var(--tone)' }}>
            {bracket.label}
          </text>
        </g>
      )}
      {q.map((p, i) => (
        <Mover key={p.name} x={TOK_X0 + i * TOK_DX} y={TOK_Y}>
          <g className={`tone-${p.tone}`}>
            <rect width={TOK_W} height={40} rx={8} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.5 }} />
            <text x={TOK_W / 2} y={17} fontSize={14} textAnchor="middle">
              {p.name}
            </text>
            <text x={TOK_W / 2} y={33} fontSize={11} textAnchor="middle" className="mono" style={{ fill: 'var(--muted)' }}>
              {p.mmr}
            </text>
            <text x={TOK_W / 2} y={56} fontSize={12} textAnchor="middle" style={{ fill: 'var(--muted)' }}>
              chờ {p.wait} s
            </text>
          </g>
        </Mover>
      ))}

      {s.mode === 'intro' ? (
        <Html x={16} y={166} w={600} h={266}>
          <div className="minitable tone-app" style={{ height: '100%' }}>
            <div className="minitable-title">Yêu cầu</div>
            <div style={{ padding: '8px 12px', fontSize: 16, lineHeight: 1.6 }}>
              <div>• 6.000 người đang tìm trận · 200 người vào hàng mỗi giây</div>
              <div>• 3 instance API · Postgres · Redis</div>
              <div>
                • Ghép trong <b>~10 giây</b>, chênh MMR <b>càng ít càng tốt</b>
              </div>
              <div>
                • <b>Không ai bị ghép vào hai trận</b>
              </div>
              <div>
                • Chấp nhận trong <b>10 giây</b>, người bị bỏ lại được về hàng
              </div>
            </div>
          </div>
        </Html>
      ) : (
        <>
          {laneNames.map((n, i) => (
            <text key={n} x={LANE_X[i] + 4} y={174} fontSize={13.5} style={{ fill: 'var(--muted)' }}>
              {n}
            </text>
          ))}
          {vis.map((e) => (
            <Mover key={e.id} x={0} y={ROW0 + (e.row - first) * ROW_H}>
              <text x={16} y={13} className="mono" fontSize={10.5} style={{ fill: 'var(--muted)' }}>
                {e.t}
              </text>
              <EvCard ev={e} />
            </Mover>
          ))}
        </>
      )}

      <Html x={630} y={8} w={314} h={198}>
        <div className={`minitable tone-${st.dup ? 'danger' : 'kernel'}`}>
          <div className="minitable-title">{strat === 'naive' ? 'matches (Postgres)' : 'Trận đã ghép (mm:match:*)'}</div>
          <table style={{ tableLayout: 'fixed', fontFamily: 'var(--hand)', fontSize: 13.5 }}>
            <colgroup>
              <col style={{ width: 40 }} />
              <col style={{ width: 104 }} />
              <col style={{ width: 38 }} />
              <col />
            </colgroup>
            <thead>
              <tr>
                <th>trận</th>
                <th>người chơi</th>
                <th>Δ</th>
                <th>trạng thái</th>
              </tr>
            </thead>
            <tbody>
              {s.matches.length === 0 ? (
                <tr>
                  <td colSpan={4} className="minitable-empty">
                    (chưa có trận nào)
                  </td>
                </tr>
              ) : (
                s.matches.slice(-5).map((m, i, arr) => (
                  <tr key={m.id} className={s.matchHl.includes(s.matches.length - arr.length + i) ? 'is-hl' : undefined}>
                    <td style={{ padding: '3px 6px' }}>{m.id}</td>
                    <td style={{ padding: '3px 6px', whiteSpace: 'nowrap' }}>{m.pair}</td>
                    <td style={{ padding: '3px 6px' }}>{m.diff}</td>
                    <td style={{ padding: '3px 6px', whiteSpace: 'nowrap', color: `var(--c-${m.tone})` }}>{m.status}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Html>
      {s.panel === 'table' ? <Tradeoff /> : <Chart at={s.chartAt} widen={widen} />}

      {bottom}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Bài toán &amp; con số</h2>
      <p>
        Game đối kháng 1v1 có xếp hạng. Giờ cao điểm: 6.000 người đang tìm trận, 200 người vào hàng mỗi giây, MMR từ 800 tới 2.400 (phần lớn
        1.300–1.700). Hạ tầng: 3 instance API, Postgres, Redis. Yêu cầu: ghép trong khoảng 10 giây, chênh MMR nhỏ, <b>không ai ở hai trận</b>, chấp
        nhận trong 10 giây, huỷ tìm trận không để lại "trận ma".
      </p>
      <p>
        Đơn giản hoá: mô phỏng chỉ nhìn một lát cắt vài người trong hàng; con số trong bảng đánh đổi là ước lượng cho phân bố MMR hình chuông, không
        phải đo từ game thật.
      </p>

      <h2>Vì sao code ngây thơ hỏng</h2>
      <ul>
        <li>
          <b>Check-then-act</b>: SELECT tìm thấy An (kiểm) và DELETE An (làm) là hai bước rời. Hai instance cùng kiểm, cùng thấy An, cùng ghép An.
        </li>
        <li>SELECT ở READ COMMITTED không khoá dòng; biến trong RAM không dùng chung giữa các instance.</li>
        <li>
          Không kiểm <code>rowsAffected</code> của DELETE: dấu hiệu duy nhất của race bị bỏ qua.
        </li>
        <li>
          ZREM giành đối thủ là nguyên tử, nhưng <b>bản thân mình</b> cũng có thể bị người khác giành: phải lấy <b>cả hai</b> trong một bước.
        </li>
        <li>Không có hạn chấp nhận và tiến trình dọn: một người AFK làm người kia kẹt mãi.</li>
        <li>Khoảng MMR cố định: người ở hai đầu bảng không bao giờ được ghép.</li>
      </ul>

      <h2>Các cách giải</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Đúng (không ghép trùng)</th>
            <th>Chất lượng cặp</th>
            <th>Độ trễ / throughput</th>
            <th>Độ phức tạp</th>
            <th>Khi nào dùng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>1. SELECT rồi ghép</td>
            <td>✗</td>
            <td>ai đến trước</td>
            <td>~5 ms, 4 câu SQL</td>
            <td>thấp</td>
            <td>không dùng khi có &gt; 1 instance</td>
          </tr>
          <tr>
            <td>1b. Postgres FOR UPDATE SKIP LOCKED</td>
            <td>✓ (nếu kiểm DELETE … RETURNING đủ 2 dòng)</td>
            <td>ai đến trước</td>
            <td>vài trăm lượt/s</td>
            <td>thấp</td>
            <td>game nhỏ, chưa có Redis</td>
          </tr>
          <tr>
            <td>2. ZSET + ZREM giành</td>
            <td>✗ chuỗi 3 người</td>
            <td>ai đến trước</td>
            <td>~2 ms, 3–4 round-trip</td>
            <td>thấp</td>
            <td>không nên</td>
          </tr>
          <tr>
            <td>3. Lua nguyên tử</td>
            <td>✓</td>
            <td>ai đến trước, gần MMR nhất trong khoảng</td>
            <td>~1 ms, 1 round-trip; hàng nghìn lượt/s</td>
            <td>vừa</td>
            <td>mặc định tốt cho đa số game</td>
          </tr>
          <tr>
            <td>4. Matcher worker theo lô</td>
            <td>✓</td>
            <td>tốt nhất (nhìn cả hàng)</td>
            <td>+≤ 250 ms; một worker cho mỗi phần hàng</td>
            <td>cao hơn</td>
            <td>luật ghép phức tạp, đội nhiều người</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Bỏ qua giá trị trả về của ZREM / DELETE: đó là thông tin "ai thắng" duy nhất bạn có.</li>
        <li>
          Lua script lặp qua cả hàng hoặc gọi lệnh chậm (<code>KEYS</code>, <code>ZRANGE 0 -1</code> trên hàng lớn): Redis đứng yên, mọi request khác
          timeout.
        </li>
        <li>
          Dùng key không khai báo trong <code>KEYS</code> bên trong script: chạy được trên một Redis, vỡ khi lên Redis Cluster.
        </li>
        <li>
          <code>abs(mmr - $2) &lt;= $3</code> trong SQL không dùng được index; viết <code>mmr BETWEEN $2 - $3 AND $2 + $3</code>.
        </li>
        <li>Requeue người đã chấp nhận với giờ vào hàng mới: họ mất ưu tiên, bị phạt oan vì lỗi của người khác.</li>
        <li>Leader lock không có TTL, hoặc gia hạn không kiểm chủ: worker chết là cả hệ thống ngừng ghép, hoặc hai leader cùng chạy.</li>
        <li>Huỷ tìm trận chỉ xoá khỏi hàng mà không xem mình đã bị ghép chưa: đối thủ chờ một người đã đi.</li>
      </ul>

      <h2>Kiểm tra bằng tay</h2>
      <pre>
        <code>{`# Redis: dựng hàng và gọi script như các instance
redis-cli ZADD mm:queue 1500 p:An 1520 p:Bình 1490 p:Chi
redis-cli SCRIPT LOAD "$(cat match.lua)"                 # → sha
redis-cli EVALSHA <sha> 3 mm:queue mm:inmatch mm:match:71 p:Bình 1520 50 71 1796032810000
redis-cli EVALSHA <sha> 3 mm:queue mm:inmatch mm:match:72 p:Chi 1490 50 72 1796032810000   # → (nil)
redis-cli ZRANGE mm:queue 0 -1 WITHSCORES
redis-cli HGETALL mm:inmatch
redis-cli SLOWLOG GET 5

-- Postgres: phát hiện người nằm trong 2 trận pending
SELECT p, COUNT(*) FROM (SELECT player_a p FROM matches WHERE status = 'pending'
  UNION ALL SELECT player_b FROM matches WHERE status = 'pending') t GROUP BY p HAVING COUNT(*) > 1;

# Tái hiện race: 50 người cùng MMR vào hàng cùng lúc qua 3 instance
seq 1 50 | xargs -P 50 -I{} curl -s -X POST localhost:8080/queue \\
     -H 'Content-Type: application/json' -d '{"player_id":{},"mmr":1500}'
# rồi đếm: mỗi player_id phải xuất hiện tối đa 1 lần trong các trận pending

# k6: 200 lượt vào/giây trong 60 giây, đo p95 thời gian tới "match_found"
k6 run --vus 300 --duration 60s matchmaking.js`}</code>
      </pre>
      <p>
        Để race dễ lộ ở local: thêm <code>sleep(20ms)</code> giữa bước tìm và bước ghép của bản ngây thơ, chạy 3 instance (
        <code>PORT=8081/8082/8083</code>) sau nginx round-robin.
      </p>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>Hai instance cùng chọn một người làm đối thủ. Vì sao? Sửa bằng Postgres thế nào? Bằng Redis thế nào?</li>
        <li>Vì sao "ZREM đối thủ trả 1 thì là của mình" vẫn chưa đủ? Vẽ ví dụ ba người.</li>
        <li>Lua script trong Redis nguyên tử nhờ đâu? Cái giá là gì? Giới hạn gì khi dùng Redis Cluster?</li>
        <li>Một matcher worker duy nhất so với ghép ngay trong API: đánh đổi về độ trễ, chất lượng cặp, độ tin cậy?</li>
        <li>Thiết kế luồng "chấp nhận trong 10 giây": lưu trạng thái ở đâu, ai dọn, người đã bấm có mất ưu tiên không?</li>
        <li>Bạn chọn công thức nới khoảng MMR thế nào? Đo bằng chỉ số gì để biết nó đúng?</li>
      </ol>

      <h2>Bài tập tự làm</h2>
      <ol>
        <li>Viết API <code>POST /queue</code> theo cách 1 với Postgres, chạy 3 instance, viết script bắn 50 người cùng lúc và đếm ghép trùng.</li>
        <li>Sửa bằng <code>FOR UPDATE SKIP LOCKED</code> + <code>DELETE … RETURNING</code>; chạy lại, xác nhận 0 ghép trùng.</li>
        <li>Chuyển sang Redis: viết <code>match.lua</code>, <code>cancel.lua</code>, <code>requeue.lua</code> và test từng script bằng redis-cli.</li>
        <li>Thêm luồng chấp nhận 10 giây và một sweeper; test: một người không bấm, người kia phải về hàng với giờ vào cũ.</li>
        <li>Viết matcher worker theo lô với leader lock; so sánh chênh MMR trung bình và p95 thời gian chờ với cách 3 trên cùng dữ liệu giả.</li>
        <li>Nâng cao: ghép đội 5v5 (cân tổng MMR hai đội) trong worker.</li>
      </ol>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/distributed-systems/distributed-lock">Distributed lock</a>: leader lock của worker, SET NX PX và gia hạn an toàn.
        </li>
        <li>
          <a href="/courses/scalability-reliability/redis-cache">Redis</a>: ZSET, đơn luồng, vì sao một lệnh là nguyên tử.
        </li>
        <li>
          <a href="/courses/database/isolation-levels">Isolation levels</a> và <a href="/courses/database/write-skew">Write skew</a>: check-then-act
          trong database.
        </li>
        <li>
          <a href="/courses/distributed-systems/message-queue">Message queue</a>: API chỉ xếp hàng, worker xử lý bất đồng bộ.
        </li>
        <li>
          <a href="/courses/networking/websocket">WebSocket</a>: báo "Đã tìm thấy trận" về client.
        </li>
        <li>
          <a href="/courses/capstone/leaderboard">Bảng xếp hạng game</a>: cũng dùng Redis ZSET, nhưng cho bài toán đọc.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'matchmaking',
  section: 'capstone',
  order: 915,
  level: 'Middle',
  title: 'Ghép trận game: tìm đối thủ cân sức trong vài giây',
  short: 'Hàng đợi theo MMR, nới dần khoảng cách, không ghép một người hai lần',
  summary:
    'Hàng đợi theo mức điểm, nới khoảng MMR theo thời gian chờ, ghép nguyên tử bằng Redis để không ai bị ghép hai trận, xác nhận vào trận và xử lý người bỏ.',
  code: [
    { name: 'matchmaking', lang: 'go', source: '', variants: MM, caption: '4 phiên bản: SELECT rồi ghép → ZREM giành → Lua → worker; chấp nhận, huỷ' },
    { name: 'match.lua', lang: 'text', source: LUA, caption: 'Lua chạy trong Redis: ghép nguyên tử, huỷ, trả về hàng' },
    { name: 'schema.sql', lang: 'sql', source: SQL, caption: 'Bảng queue/matches, câu phát hiện ghép trùng, bản sửa SKIP LOCKED' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Cách làm',
      type: 'select',
      options: [
        { value: 'naive', label: '1. Ngây thơ: SELECT đối thủ rồi ghép' },
        { value: 'zrem', label: '2. Redis ZSET + ZREM để giành đối thủ' },
        { value: 'lua', label: '3. Lua script: lấy cả hai trong một bước' },
        { value: 'worker', label: '4. Một matcher worker ghép theo lô' },
      ],
    },
    { key: 'widen', label: 'Nới khoảng MMR theo thời gian chờ', type: 'toggle', hint: 'Tắt: khoảng cố định ±50' },
    {
      key: 'incident',
      label: 'Sự cố',
      type: 'select',
      options: [
        { value: 'none', label: 'Không có' },
        { value: 'noAccept', label: 'Một người không bấm Chấp nhận (10 s)' },
        { value: 'leave', label: 'Huỷ tìm trận đúng lúc được ghép' },
      ],
    },
  ],
  defaults: { strategy: 'naive', widen: true, incident: 'none' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Người chơi đang tìm / khoảng MMR' },
    { tone: 'kernel', label: 'Postgres, trận vừa tạo' },
    { tone: 'dns', label: 'Redis, chờ, thua khi giành' },
    { tone: 'ok', label: 'Ghép đúng, dọn dẹp đúng' },
    { tone: 'danger', label: 'Ghép trùng, kẹt, bỏ game' },
  ],
};

export default lesson;
