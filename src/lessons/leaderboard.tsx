import type { ReactNode } from 'react';
import type { CodeFile, InputValues, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strat = 'scan' | 'index' | 'zset' | 'zsetPlus';

interface Bar {
  exists: boolean;
  frac: number; // phần dữ liệu bị đọc (0..1)
  path: number; // > 0: vẽ đường tìm kiếm log N thay vì tô
  label: string;
  caption: string;
  tone: Tone;
}
interface Row {
  r: string;
  name: string;
  score: string;
  tone?: Tone;
}
interface S {
  mode: 'intro' | 'run' | 'compare' | 'choose';
  phone: { rows: Row[]; me: string; meTone: Tone; foot: string; footTone: Tone };
  heap: Bar;
  idx: Bar;
  zset: Bar;
  cmd: { title: string; lines: string[]; tone: Tone };
  cost: { top: string; rank: string; upd: string; topRows: string; rankRows: string };
  load: { on: boolean; pg: number; redis: number | null };
  verdict: { text: string; tone: Tone } | null;
}

const CORES = 8;
const nf = (n: number) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const ms = (x: number) => (x >= 100 ? `${nf(x)} ms` : x >= 10 ? `${Math.round(x)} ms` : `${x.toFixed(1).replace('.', ',')} ms`);
const cores = (c: number) => (c >= 10 ? nf(c) : c >= 1 ? c.toFixed(1).replace('.', ',') : c.toFixed(2).replace('.', ','));

/** Mô hình chi phí đơn giản hoá (1 core Postgres, bảng hẹp, dữ liệu nằm trong RAM). */
function model(N: number) {
  const V = Math.max(50, Math.round(N / 1000)); // lượt mở bảng xếp hạng / giây giờ cao điểm
  const U = Math.max(75, Math.round(N * 0.0015)); // lượt cập nhật điểm / giây
  const myRank = Math.max(2, Math.round(N * 0.40617));
  const scanTop = N * 0.000125;
  const scanRank = N * 0.0001;
  const idxTop = 0.4;
  const idxRankMe = 0.3 + myRank * 0.00008;
  const idxRankAvg = 0.3 + (N / 2) * 0.00008;
  const steps = Math.ceil(Math.log2(N));
  const zTop = 0.25;
  const zRank = 0.2;
  const pg = {
    scan: (V * (scanTop + scanRank) + U * 0.1) / 1000,
    index: (V * (idxTop + idxRankAvg) + U * 0.15) / 1000,
    zset: (V * 0.5 + U * 0.1) / 1000,
    zsetPlus: (3 * 0.5 + U * 0.1) / 1000,
  };
  const redis = { zset: (2 * V + U) * 0.001, zsetPlus: (V + U + 3) * 0.001 };
  const memMB = Math.max(1, Math.round((N * 100) / 1e6));
  return { V, U, myRank, scanTop, scanRank, idxTop, idxRankMe, idxRankAvg, steps, zTop, zRank, pg, redis, memMB };
}

const STRAT_LABEL: Record<Strat, string> = {
  scan: 'Cách 1: quét bảng',
  index: 'Cách 2: index trên score',
  zset: 'Cách 3: Redis ZSET',
  zsetPlus: 'Cách 4: ZSET đầy đủ',
};

/* ---------------- Code ---------------- */

const LB: CodeFile['variants'] = {
  go: {
    file: 'leaderboard.go',
    source: `// leaderboard.go: top 100 + hạng của tôi, 4 phiên bản (pgx v5 + go-redis v9)

// ❌ 1) Quét bảng: chưa có index trên score
func topNaive(ctx context.Context) ([]Entry, error) { «topSql»
	rows, _ := db.Query(ctx, "SELECT id, name, score FROM players ORDER BY score DESC LIMIT 100") «topSql»
	return pgx.CollectRows(rows, pgx.RowToStructByName[Entry])
}
func rankNaive(ctx context.Context, id int64) (rank int64, err error) { «rankSql»
	err = db.QueryRow(ctx, \`SELECT COUNT(*) + 1 FROM players «rankSql»
		WHERE score > (SELECT score FROM players WHERE id = $1)\`, id).Scan(&rank) «rankSql»
	return
}

// 2) Cùng ý tưởng SQL, có index (score DESC, updated_at, id) và thứ tự phụ khi bằng điểm
func topIndexed(ctx context.Context) ([]Entry, error) { «topIdx»
	rows, _ := db.Query(ctx, \`SELECT id, name, score FROM players «topIdx»
		ORDER BY score DESC, updated_at, id LIMIT 100\`) // Index Scan, dừng sau 100 dòng «topIdx»
	return pgx.CollectRows(rows, pgx.RowToStructByName[Entry])
}
func rankIndexed(ctx context.Context, me Player) (rank int64, err error) { «rankIdx»
	// Index Only Scan qua MỌI người đứng trên mình: chi phí tăng theo hạng
	err = db.QueryRow(ctx, \`SELECT COUNT(*) + 1 FROM players WHERE score > $1 «rankIdx»
		OR (score = $1 AND (updated_at, id) < ($2, $3))\`, me.Score, me.UpdatedAt, me.ID).Scan(&rank) «rankIdx»
	return
}

// 3) Redis sorted set
func addScoreZ(ctx context.Context, id, delta int64) error { «zWrite»
	db.Exec(ctx, "UPDATE players SET score = score + $2, updated_at = now() WHERE id = $1", id, delta) «zWrite»
	return rdb.ZIncrBy(ctx, "leaderboard", float64(delta), fmt.Sprint("p:", id)).Err() // ⚠ retry = cộng 2 lần «zIncr»
}
func topZ(ctx context.Context) ([]redis.Z, error) { «zTop»
	return rdb.ZRevRangeWithScores(ctx, "leaderboard", 0, 99).Result() // O(log N + 100) «zTop»
}
func rankZ(ctx context.Context, id int64) (int64, error) { «zRank»
	r, err := rdb.ZRevRank(ctx, "leaderboard", fmt.Sprint("p:", id)).Result() // O(log N), đếm từ 0 «zRank»
	return r + 1, err // redis.Nil nếu Redis mất dữ liệu «zRank»
}

// 4) ZSET đầy đủ: điểm ghép, key theo mùa, cache top-100 1 giây, rebuild
const season = "lb:s12"
func composite(score int64, at time.Time) float64 { «pComposite»
	return float64(score)*1e10 + float64(9_999_999_999-at.Unix()) // bằng điểm: ai đạt trước đứng trên «pComposite»
}
func addScore(ctx context.Context, id, delta int64) error { «pWrite»
	var score int64; var at time.Time
	db.QueryRow(ctx, \`UPDATE players SET score = score + $2, updated_at = now() «pWrite»
		WHERE id = $1 RETURNING score, updated_at\`, id, delta).Scan(&score, &at) «pWrite»
	m := redis.Z{Score: composite(score, at), Member: fmt.Sprint("p:", id)}
	if rebuilding.Load() { rdb.ZAddGT(ctx, season+":tmp", m) } // ghi kép trong lúc rebuild «pDual»
	return rdb.ZAddGT(ctx, season, m).Err() // giá trị tuyệt đối + GT: retry an toàn «pWrite»
}
func startSeason(ctx context.Context, end time.Time) { «pKey»
	rdb.ExpireAt(ctx, season, end.Add(30*24*time.Hour)) // hết mùa 30 ngày thì Redis tự xoá «pKey»
}
var topMu sync.Mutex; var topVal []redis.Z; var topAt time.Time
func top(ctx context.Context) ([]redis.Z, error) { «pTop»
	topMu.Lock(); defer topMu.Unlock()
	if time.Since(topAt) < time.Second { return topVal, nil } // cache 1 giây trong RAM «pTop»
	v, err := rdb.ZRevRangeWithScores(ctx, season, 0, 99).Result() «pTop»
	if err != nil || len(v) == 0 { return topFromPostgres(ctx) } // Redis trống: dùng index «pFallback»
	topVal, topAt = v, time.Now()
	return v, nil
}
func rank(ctx context.Context, id int64) (int64, bool) { «pRank»
	r, err := rdb.ZRevRank(ctx, season, fmt.Sprint("p:", id)).Result() «pRank»
	if err != nil { return 0, false } // UI hiện "đang cập nhật hạng" thay vì 500 «pFallback»
	return r + 1, true «pRank»
}
func rebuild(ctx context.Context) error { «pRebuild»
	rebuilding.Store(true); defer rebuilding.Store(false)
	tmp, lastID := season+":tmp", int64(0)
	for { // keyset pagination theo lô 10.000, không OFFSET «pRebuild»
		rows, _ := db.Query(ctx, "SELECT id, score, updated_at FROM players WHERE id > $1 ORDER BY id LIMIT 10000", lastID) «pRebuild»
		batch, _ := pgx.CollectRows(rows, pgx.RowToStructByPos[Player])
		if len(batch) == 0 { break }
		pipe := rdb.Pipeline() «pRebuild»
		for _, p := range batch { pipe.ZAddGT(ctx, tmp, redis.Z{Score: composite(p.Score, p.UpdatedAt), Member: fmt.Sprint("p:", p.ID)}) } «pRebuild»
		pipe.Exec(ctx); lastID = batch[len(batch)-1].ID «pRebuild»
	}
	return rdb.Rename(ctx, tmp, season).Err() // đổi tên nguyên tử: không ai thấy bảng dở dang «pSwap»
}
`,
  },
  node: {
    file: 'leaderboard.ts',
    source: `// leaderboard.ts: top 100 + hạng của tôi, 4 phiên bản (pg + ioredis)

// ❌ 1) Quét bảng: chưa có index trên score
async function topNaive() { «topSql»
  return (await pool.query("SELECT id, name, score FROM players ORDER BY score DESC LIMIT 100")).rows; «topSql»
}
async function rankNaive(id: number) { «rankSql»
  const { rows } = await pool.query( «rankSql»
    "SELECT COUNT(*) + 1 AS rank FROM players WHERE score > (SELECT score FROM players WHERE id = $1)", [id]); «rankSql»
  return Number(rows[0].rank);
}

// 2) Cùng ý tưởng SQL, có index (score DESC, updated_at, id) và thứ tự phụ khi bằng điểm
async function topIndexed() { «topIdx»
  return (await pool.query( «topIdx»
    "SELECT id, name, score FROM players ORDER BY score DESC, updated_at, id LIMIT 100")).rows; // dừng sau 100 «topIdx»
}
async function rankIndexed(me: Player) { «rankIdx»
  // Index Only Scan qua MỌI người đứng trên mình: chi phí tăng theo hạng
  const { rows } = await pool.query(\`SELECT COUNT(*) + 1 AS rank FROM players WHERE score > $1 «rankIdx»
     OR (score = $1 AND (updated_at, id) < ($2, $3))\`, [me.score, me.updatedAt, me.id]); «rankIdx»
  return Number(rows[0].rank);
}

// 3) Redis sorted set
async function addScoreZ(id: number, delta: number) { «zWrite»
  await pool.query("UPDATE players SET score = score + $2, updated_at = now() WHERE id = $1", [id, delta]); «zWrite»
  await redis.zincrby("leaderboard", delta, \`p:\${id}\`);       // ⚠ retry = cộng 2 lần «zIncr»
}
const topZ = () => redis.zrevrange("leaderboard", 0, 99, "WITHSCORES"); // O(log N + 100) «zTop»
async function rankZ(id: number) { «zRank»
  const r = await redis.zrevrank("leaderboard", \`p:\${id}\`); // O(log N), đếm từ 0 «zRank»
  return r === null ? null : r + 1;                            // null nếu Redis mất dữ liệu «zRank»
}

// 4) ZSET đầy đủ: điểm ghép, key theo mùa, cache top-100 1 giây, rebuild
const SEASON = "lb:s12";
const composite = (score: number, at: Date) => «pComposite»
  score * 1e10 + (9_999_999_999 - Math.floor(at.getTime() / 1000)); // bằng điểm: ai đạt trước đứng trên «pComposite»
async function addScore(id: number, delta: number) { «pWrite»
  const { rows: [p] } = await pool.query( «pWrite»
    "UPDATE players SET score = score + $2, updated_at = now() WHERE id = $1 RETURNING score, updated_at", [id, delta]); «pWrite»
  const c = composite(Number(p.score), p.updated_at);
  if (rebuilding) await redis.zadd(\`\${SEASON}:tmp\`, "GT", c, \`p:\${id}\`); // ghi kép khi rebuild «pDual»
  await redis.zadd(SEASON, "GT", c, \`p:\${id}\`);             // giá trị tuyệt đối + GT: retry an toàn «pWrite»
}
async function startSeason(end: Date) { «pKey»
  await redis.expireat(SEASON, Math.floor(end.getTime() / 1000) + 30 * 86400); // hết mùa 30 ngày thì tự xoá «pKey»
}
let topCache = { at: 0, val: [] as string[] };
async function top() { «pTop»
  if (Date.now() - topCache.at < 1000) return topCache.val;    // cache 1 giây trong RAM «pTop»
  const val = await redis.zrevrange(SEASON, 0, 99, "WITHSCORES"); «pTop»
  if (val.length === 0) return topFromPostgres();              // Redis trống: dùng index «pFallback»
  topCache = { at: Date.now(), val };
  return val;
}
async function rank(id: number) { «pRank»
  const r = await redis.zrevrank(SEASON, \`p:\${id}\`).catch(() => null); «pRank»
  return r === null ? { updating: true } : { rank: r + 1 };    // UI hiện "đang cập nhật hạng" «pFallback,pRank»
}
async function rebuild() { «pRebuild»
  rebuilding = true;
  let lastId = 0;
  for (;;) {                                                   // keyset pagination, không OFFSET «pRebuild»
    const { rows } = await pool.query( «pRebuild»
      "SELECT id, score, updated_at FROM players WHERE id > $1 ORDER BY id LIMIT 10000", [lastId]); «pRebuild»
    if (rows.length === 0) break;
    const pipe = redis.pipeline(); «pRebuild»
    for (const p of rows) pipe.zadd(\`\${SEASON}:tmp\`, "GT", composite(Number(p.score), p.updated_at), \`p:\${p.id}\`); «pRebuild»
    await pipe.exec(); lastId = rows[rows.length - 1].id; «pRebuild»
  }
  await redis.rename(\`\${SEASON}:tmp\`, SEASON);                // đổi tên nguyên tử «pSwap»
  rebuilding = false;
}
`,
  },
  java: {
    file: 'LeaderboardService.java',
    source: `// LeaderboardService.java: top 100 + hạng của tôi, 4 phiên bản (JdbcTemplate + Spring Data Redis)

// ❌ 1) Quét bảng: chưa có index trên score
List<Entry> topNaive() { «topSql»
  return jdbc.query("SELECT id, name, score FROM players ORDER BY score DESC LIMIT 100", ENTRY); «topSql»
}
long rankNaive(long id) { «rankSql»
  return jdbc.queryForObject("SELECT COUNT(*) + 1 FROM players " + «rankSql»
      "WHERE score > (SELECT score FROM players WHERE id = ?)", Long.class, id); «rankSql»
}

// 2) Cùng ý tưởng SQL, có index (score DESC, updated_at, id) và thứ tự phụ khi bằng điểm
List<Entry> topIndexed() { «topIdx»
  return jdbc.query("SELECT id, name, score FROM players ORDER BY score DESC, updated_at, id LIMIT 100", ENTRY); «topIdx»
}
long rankIndexed(Player me) { «rankIdx»
  // Index Only Scan qua MỌI người đứng trên mình: chi phí tăng theo hạng
  return jdbc.queryForObject("SELECT COUNT(*) + 1 FROM players WHERE score > ? " + «rankIdx»
      "OR (score = ? AND (updated_at, id) < (?, ?))", Long.class, me.score(), me.score(), me.updatedAt(), me.id()); «rankIdx»
}

// 3) Redis sorted set
void addScoreZ(long id, long delta) { «zWrite»
  jdbc.update("UPDATE players SET score = score + ?, updated_at = now() WHERE id = ?", delta, id); «zWrite»
  redis.opsForZSet().incrementScore("leaderboard", "p:" + id, delta); // ⚠ retry = cộng 2 lần «zIncr»
}
Set<TypedTuple<String>> topZ() { «zTop»
  return redis.opsForZSet().reverseRangeWithScores("leaderboard", 0, 99); // O(log N + 100) «zTop»
}
Long rankZ(long id) { «zRank»
  Long r = redis.opsForZSet().reverseRank("leaderboard", "p:" + id); // O(log N), đếm từ 0 «zRank»
  return r == null ? null : r + 1;                                    // null nếu Redis mất dữ liệu «zRank»
}

// 4) ZSET đầy đủ: điểm ghép, key theo mùa, cache top-100 1 giây, rebuild
static final String SEASON = "lb:s12";
static double composite(long score, Instant at) { «pComposite»
  return score * 1e10 + (9_999_999_999L - at.getEpochSecond()); // bằng điểm: ai đạt trước đứng trên «pComposite»
}
void addScore(long id, long delta) { «pWrite»
  var p = jdbc.queryForMap("UPDATE players SET score = score + ?, updated_at = now() WHERE id = ? RETURNING score, updated_at", «pWrite»
      delta, id); «pWrite»
  double c = composite((Long) p.get("score"), ((Timestamp) p.get("updated_at")).toInstant());
  if (rebuilding.get()) zaddGt(SEASON + ":tmp", "p:" + id, c);      // ghi kép khi rebuild «pDual»
  zaddGt(SEASON, "p:" + id, c);                                      // giá trị tuyệt đối + GT: retry an toàn «pWrite»
}
void zaddGt(String key, String member, double score) {
  redis.execute((RedisCallback<Boolean>) c -> c.zSetCommands().zAdd(key.getBytes(), score, member.getBytes(), ZAddArgs.empty().gt()));
}
void startSeason(Instant end) { «pKey»
  redis.expireAt(SEASON, end.plus(Duration.ofDays(30)));            // hết mùa 30 ngày thì tự xoá «pKey»
}
private final Cache<String, Set<TypedTuple<String>>> topCache = «pTop»
    Caffeine.newBuilder().expireAfterWrite(Duration.ofSeconds(1)).build(); // cache 1 giây trong RAM «pTop»
Object top() { «pTop»
  var v = topCache.get("top100", k -> redis.opsForZSet().reverseRangeWithScores(SEASON, 0, 99)); «pTop»
  return (v == null || v.isEmpty()) ? topFromPostgres() : v;         // Redis trống: dùng index «pFallback»
}
Optional<Long> rank(long id) { «pRank»
  try { return Optional.ofNullable(redis.opsForZSet().reverseRank(SEASON, "p:" + id)).map(r -> r + 1); } «pRank»
  catch (RedisConnectionFailureException e) { return Optional.empty(); } // UI: "đang cập nhật hạng" «pFallback»
}
void rebuild() { «pRebuild»
  rebuilding.set(true);
  long lastId = 0;
  while (true) {                                                     // keyset pagination, không OFFSET «pRebuild»
    var batch = jdbc.query("SELECT id, score, updated_at FROM players WHERE id > ? ORDER BY id LIMIT 10000", PLAYER, lastId); «pRebuild»
    if (batch.isEmpty()) break;
    redis.executePipelined((RedisCallback<Object>) c -> { «pRebuild»
      for (var p : batch) c.zSetCommands().zAdd((SEASON + ":tmp").getBytes(), composite(p.score(), p.updatedAt()), ("p:" + p.id()).getBytes(), ZAddArgs.empty().gt()); «pRebuild»
      return null; });
    lastId = batch.get(batch.size() - 1).id(); «pRebuild»
  }
  redis.rename(SEASON + ":tmp", SEASON);                             // đổi tên nguyên tử «pSwap»
  rebuilding.set(false);
}
`,
  },
  csharp: {
    file: 'Leaderboard.cs',
    source: `// Leaderboard.cs: top 100 + hạng của tôi, 4 phiên bản (Dapper/Npgsql + StackExchange.Redis)

// ❌ 1) Quét bảng: chưa có index trên score
Task<IEnumerable<Entry>> TopNaive() => «topSql»
    db.QueryAsync<Entry>("SELECT id, name, score FROM players ORDER BY score DESC LIMIT 100"); «topSql»
Task<long> RankNaive(long id) => «rankSql»
    db.ExecuteScalarAsync<long>("SELECT COUNT(*) + 1 FROM players " + «rankSql»
        "WHERE score > (SELECT score FROM players WHERE id = @id)", new { id }); «rankSql»

// 2) Cùng ý tưởng SQL, có index (score DESC, updated_at, id) và thứ tự phụ khi bằng điểm
Task<IEnumerable<Entry>> TopIndexed() => «topIdx»
    db.QueryAsync<Entry>("SELECT id, name, score FROM players ORDER BY score DESC, updated_at, id LIMIT 100"); «topIdx»
Task<long> RankIndexed(Player me) => // Index Only Scan qua MỌI người đứng trên: chi phí tăng theo hạng «rankIdx»
    db.ExecuteScalarAsync<long>("SELECT COUNT(*) + 1 FROM players WHERE score > @Score " + «rankIdx»
        "OR (score = @Score AND (updated_at, id) < (@UpdatedAt, @Id))", me); «rankIdx»

// 3) Redis sorted set
async Task AddScoreZ(long id, long delta) { «zWrite»
    await db.ExecuteAsync("UPDATE players SET score = score + @delta, updated_at = now() WHERE id = @id", new { id, delta }); «zWrite»
    await redis.SortedSetIncrementAsync("leaderboard", $"p:{id}", delta); // ⚠ retry = cộng 2 lần «zIncr»
}
Task<SortedSetEntry[]> TopZ() => «zTop»
    redis.SortedSetRangeByRankWithScoresAsync("leaderboard", 0, 99, Order.Descending); // O(log N + 100) «zTop»
async Task<long?> RankZ(long id) { «zRank»
    var r = await redis.SortedSetRankAsync("leaderboard", $"p:{id}", Order.Descending); // O(log N), đếm từ 0 «zRank»
    return r + 1;                                                    // null nếu Redis mất dữ liệu «zRank»
}

// 4) ZSET đầy đủ: điểm ghép, key theo mùa, cache top-100 1 giây, rebuild
const string Season = "lb:s12";
static double Composite(long score, DateTimeOffset at) => «pComposite»
    score * 1e10 + (9_999_999_999 - at.ToUnixTimeSeconds());        // bằng điểm: ai đạt trước đứng trên «pComposite»
async Task AddScore(long id, long delta) { «pWrite»
    var p = await db.QuerySingleAsync<(long Score, DateTime UpdatedAt)>( «pWrite»
        "UPDATE players SET score = score + @delta, updated_at = now() WHERE id = @id RETURNING score, updated_at", new { id, delta }); «pWrite»
    var c = Composite(p.Score, p.UpdatedAt);
    if (rebuilding) await redis.SortedSetAddAsync($"{Season}:tmp", $"p:{id}", c, SortedSetWhen.GreaterThan); // ghi kép «pDual»
    await redis.SortedSetAddAsync(Season, $"p:{id}", c, SortedSetWhen.GreaterThan); // tuyệt đối + GT: retry an toàn «pWrite»
}
Task StartSeason(DateTime end) => «pKey»
    redis.KeyExpireAsync(Season, end.AddDays(30));                   // hết mùa 30 ngày thì tự xoá «pKey»
async Task<object> Top() => await cache.GetOrCreateAsync("top100", async e => { «pTop»
    e.AbsoluteExpirationRelativeToNow = TimeSpan.FromSeconds(1);     // cache 1 giây trong RAM «pTop»
    var v = await redis.SortedSetRangeByRankWithScoresAsync(Season, 0, 99, Order.Descending); «pTop»
    return v.Length > 0 ? (object)v : await TopFromPostgres();       // Redis trống: dùng index «pFallback»
});
async Task<long?> Rank(long id) { «pRank»
    try { return await redis.SortedSetRankAsync(Season, $"p:{id}", Order.Descending) + 1; } «pRank»
    catch (RedisConnectionException) { return null; }               // UI: "đang cập nhật hạng" «pFallback»
}
async Task Rebuild() { «pRebuild»
    rebuilding = true; long lastId = 0;
    while (true) {                                                   // keyset pagination, không OFFSET «pRebuild»
        var batch = (await db.QueryAsync<Player>("SELECT id, score, updated_at FROM players WHERE id > @lastId ORDER BY id LIMIT 10000", new { lastId })).ToList(); «pRebuild»
        if (batch.Count == 0) break;
        var b = redis.CreateBatch(); «pRebuild»
        var tasks = batch.Select(p => b.SortedSetAddAsync($"{Season}:tmp", $"p:{p.Id}", Composite(p.Score, p.UpdatedAt), SortedSetWhen.GreaterThan)).ToList(); «pRebuild»
        b.Execute(); await Task.WhenAll(tasks); lastId = batch[^1].Id; «pRebuild»
    }
    await redis.KeyRenameAsync($"{Season}:tmp", Season);            // đổi tên nguyên tử «pSwap»
    rebuilding = false;
}
`,
  },
  rust: {
    file: 'leaderboard.rs',
    source: `// leaderboard.rs: top 100 + hạng của tôi, 4 phiên bản (sqlx + redis-rs)

// ❌ 1) Quét bảng: chưa có index trên score
async fn top_naive(db: &PgPool) -> sqlx::Result<Vec<Entry>> { «topSql»
    sqlx::query_as("SELECT id, name, score FROM players ORDER BY score DESC LIMIT 100").fetch_all(db).await «topSql»
}
async fn rank_naive(db: &PgPool, id: i64) -> sqlx::Result<i64> { «rankSql»
    sqlx::query_scalar("SELECT COUNT(*) + 1 FROM players \\ «rankSql»
        WHERE score > (SELECT score FROM players WHERE id = $1)").bind(id).fetch_one(db).await «rankSql»
}

// 2) Cùng ý tưởng SQL, có index (score DESC, updated_at, id) và thứ tự phụ khi bằng điểm
async fn top_indexed(db: &PgPool) -> sqlx::Result<Vec<Entry>> { «topIdx»
    sqlx::query_as("SELECT id, name, score FROM players ORDER BY score DESC, updated_at, id LIMIT 100") «topIdx»
        .fetch_all(db).await // Index Scan, dừng sau 100 dòng «topIdx»
}
async fn rank_indexed(db: &PgPool, me: &Player) -> sqlx::Result<i64> { «rankIdx»
    // Index Only Scan qua MỌI người đứng trên mình: chi phí tăng theo hạng
    sqlx::query_scalar("SELECT COUNT(*) + 1 FROM players WHERE score > $1 \\ «rankIdx»
        OR (score = $1 AND (updated_at, id) < ($2, $3))").bind(me.score).bind(me.updated_at).bind(me.id).fetch_one(db).await «rankIdx»
}

// 3) Redis sorted set
async fn add_score_z(db: &PgPool, r: &mut MultiplexedConnection, id: i64, delta: i64) -> anyhow::Result<()> { «zWrite»
    sqlx::query("UPDATE players SET score = score + $2, updated_at = now() WHERE id = $1").bind(id).bind(delta).execute(db).await?; «zWrite»
    r.zincr::<_, _, _, f64>("leaderboard", format!("p:{id}"), delta).await?; // ⚠ retry = cộng 2 lần «zIncr»
    Ok(())
}
async fn top_z(r: &mut MultiplexedConnection) -> redis::RedisResult<Vec<(String, f64)>> { «zTop»
    r.zrevrange_withscores("leaderboard", 0, 99).await // O(log N + 100) «zTop»
}
async fn rank_z(r: &mut MultiplexedConnection, id: i64) -> redis::RedisResult<Option<i64>> { «zRank»
    let rank: Option<i64> = r.zrevrank("leaderboard", format!("p:{id}")).await?; // O(log N), đếm từ 0 «zRank»
    Ok(rank.map(|x| x + 1)) // None nếu Redis mất dữ liệu «zRank»
}

// 4) ZSET đầy đủ: điểm ghép, key theo mùa, cache top-100 1 giây, rebuild
const SEASON: &str = "lb:s12";
fn composite(score: i64, at: DateTime<Utc>) -> f64 { «pComposite»
    score as f64 * 1e10 + (9_999_999_999 - at.timestamp()) as f64 // bằng điểm: ai đạt trước đứng trên «pComposite»
}
async fn add_score(st: &App, id: i64, delta: i64) -> anyhow::Result<()> { «pWrite»
    let (score, at): (i64, DateTime<Utc>) = sqlx::query_as( «pWrite»
        "UPDATE players SET score = score + $2, updated_at = now() WHERE id = $1 RETURNING score, updated_at") «pWrite»
        .bind(id).bind(delta).fetch_one(&st.db).await?;
    let mut r = st.redis.clone(); let m = format!("p:{id}");
    if st.rebuilding.load(Relaxed) { redis::cmd("ZADD").arg(format!("{SEASON}:tmp")).arg("GT").arg(composite(score, at)).arg(&m).query_async::<()>(&mut r).await?; } // ghi kép «pDual»
    redis::cmd("ZADD").arg(SEASON).arg("GT").arg(composite(score, at)).arg(&m).query_async::<()>(&mut r).await?; // tuyệt đối + GT «pWrite»
    Ok(())
}
async fn start_season(r: &mut MultiplexedConnection, end: DateTime<Utc>) -> redis::RedisResult<()> { «pKey»
    r.expire_at(SEASON, (end + Duration::days(30)).timestamp()).await // hết mùa 30 ngày thì tự xoá «pKey»
}
async fn top(st: &App) -> anyhow::Result<Vec<(String, f64)>> { «pTop»
    if let Some(v) = st.top_cache.get("top100").await { return Ok(v); } // moka cache, TTL 1 giây «pTop»
    let v: Vec<(String, f64)> = st.redis.clone().zrevrange_withscores(SEASON, 0, 99).await?; «pTop»
    if v.is_empty() { return top_from_postgres(&st.db).await; } // Redis trống: dùng index «pFallback»
    st.top_cache.insert("top100", v.clone()).await;
    Ok(v)
}
async fn rank(st: &App, id: i64) -> Option<i64> { «pRank»
    let r: Option<i64> = st.redis.clone().zrevrank(SEASON, format!("p:{id}")).await.ok()?; «pRank»
    r.map(|x| x + 1) // None → UI hiện "đang cập nhật hạng" «pFallback,pRank»
}
async fn rebuild(st: &App) -> anyhow::Result<()> { «pRebuild»
    st.rebuilding.store(true, Relaxed);
    let (tmp, mut last_id) = (format!("{SEASON}:tmp"), 0_i64);
    loop { // keyset pagination theo lô 10.000, không OFFSET «pRebuild»
        let batch: Vec<Player> = sqlx::query_as("SELECT id, score, updated_at FROM players WHERE id > $1 ORDER BY id LIMIT 10000") «pRebuild»
            .bind(last_id).fetch_all(&st.db).await?;
        let Some(last) = batch.last() else { break };
        let mut pipe = redis::pipe(); «pRebuild»
        for p in &batch { pipe.cmd("ZADD").arg(&tmp).arg("GT").arg(composite(p.score, p.updated_at)).arg(format!("p:{}", p.id)).ignore(); } «pRebuild»
        pipe.query_async::<()>(&mut st.redis.clone()).await?; last_id = last.id; «pRebuild»
    }
    st.redis.clone().rename::<_, _, ()>(&tmp, SEASON).await?; // đổi tên nguyên tử «pSwap»
    st.rebuilding.store(false, Relaxed);
    Ok(())
}
`,
  },
};

const SQL = `-- schema.sql: bảng người chơi và các câu truy vấn bảng xếp hạng (PostgreSQL)
CREATE TABLE players (
  id         bigint PRIMARY KEY,
  name       text   NOT NULL,
  score      bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()   -- lúc đạt điểm hiện tại
);
-- 2.000.000 người chơi giả để tự thử
INSERT INTO players
SELECT g, 'p' || g, (random() * 12000)::int, now() - random() * interval '30 days'
FROM generate_series(1, 2000000) g;
ANALYZE players;

-- Sau mỗi trận: cộng điểm (3.000 lần/giây giờ cao điểm)
UPDATE players SET score = score + $2, updated_at = now() WHERE id = $1 RETURNING score, updated_at;

-- ❌ 1) Chưa có index trên score
EXPLAIN ANALYZE SELECT id, name, score FROM players ORDER BY score DESC LIMIT 100;
--  Limit  (actual time=248.1..248.2 rows=100)
--    ->  Sort  Sort Key: score DESC  Sort Method: top-N heapsort  Memory: 39kB
--          ->  Seq Scan on players  (rows=2000000)
--  Execution Time: 250 ms
EXPLAIN ANALYZE SELECT COUNT(*) + 1 FROM players WHERE score > 4210;
--  Aggregate -> Seq Scan on players  Filter: (score > 4210)  Rows Removed by Filter: 1187660
--  Execution Time: 200 ms
-- Đừng: RANK() trên cả bảng chỉ để lấy hạng của một người (sort 2 triệu dòng)
SELECT rank FROM (SELECT id, RANK() OVER (ORDER BY score DESC) AS rank FROM players) t WHERE id = 812;

-- 2) Index khớp với ORDER BY, kèm thứ tự phụ khi bằng điểm
CREATE INDEX CONCURRENTLY players_rank_idx ON players (score DESC, updated_at, id);
EXPLAIN ANALYZE SELECT id, name, score FROM players ORDER BY score DESC, updated_at, id LIMIT 100;
--  Limit -> Index Scan using players_rank_idx on players (rows=100)
--  Execution Time: 0.4 ms
EXPLAIN ANALYZE SELECT COUNT(*) + 1 FROM players WHERE score > 4210;   -- có index
--  Aggregate -> Index Only Scan using players_rank_idx  (rows=812339)
--        Heap Fetches: 412000          ← trang chưa "all-visible" vì UPDATE liên tục
--  Execution Time: 65 ms               ← tăng theo hạng của người hỏi

-- Ý tưởng khác: đếm theo khoảng điểm → hạng xấp xỉ, nhưng mỗi bucket thành hot row
CREATE TABLE score_buckets (bucket int PRIMARY KEY, players bigint NOT NULL);

-- 4) Rebuild ZSET từ nguồn sự thật: keyset pagination, không OFFSET
SELECT id, score, updated_at FROM players WHERE id > $1 ORDER BY id LIMIT 10000;

-- Câu nào đang ăn CPU? (extension pg_stat_statements)
SELECT left(query, 50), calls, round(mean_exec_time) AS ms,
       round(100 * total_exec_time / SUM(total_exec_time) OVER ()) AS pct
FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 5;
`;

const REDIS = `# redis.txt: lệnh Redis cho bảng xếp hạng (redis-cli)
ZADD lb:s12 12480 p:7 12310 p:21 9850 p:10 9850 p:9 9120 p:3   # O(log N) mỗi phần tử
ZREVRANGE lb:s12 0 99 WITHSCORES        # top 100: O(log N + 100)
ZREVRANK lb:s12 p:812                   # hạng, đếm từ 0: O(log N)
ZSCORE lb:s12 p:812
ZCARD lb:s12                            # 2000000
MEMORY USAGE lb:s12                     # ~200 MB cho 2 triệu thành viên
ZINCRBY lb:s12 120 p:812                # ⚠ không idempotent: retry = cộng 2 lần

# Bằng điểm: ZSET xếp theo tên member → ZREVRANGE trả "p:9" trước "p:10"
ZREVRANGE lb:s12 2 3                    # p:9, p:10 (sai: p:10 đạt 9850 trước)
# Điểm ghép = score * 1e10 + (9999999999 - giây_unix_lúc_đạt_điểm)
ZADD lb:s12 GT 98508203967199 p:10      # 9850 điểm, đạt lúc 1796032800
ZADD lb:s12 GT 98508203967019 p:9       # 9850 điểm, đạt sau đó 3 phút
EXPIREAT lb:s12 1801267200              # hết mùa + 30 ngày: Redis tự xoá
UNLINK lb:s11                           # xoá key lớn ở thread nền (DEL chặn Redis)

# Rebuild: nạp vào key tạm theo lô (pipeline), rồi đổi tên nguyên tử
ZADD lb:s12:tmp GT 98508203967199 p:10  # ... 2 triệu lệnh, lô 10.000
RENAME lb:s12:tmp lb:s12

# Persistence và đo đạc
CONFIG GET appendonly                   # AOF bật thì restart không mất dữ liệu
INFO persistence
redis-cli --latency
redis-benchmark -t zadd -n 100000 -q
`;

const lineOf = (src: string, needle: string) => src.split('\n').findIndex((l) => l.includes(needle)) + 1;
const sq = (a: string, b?: string) => `schema.sql:${lineOf(SQL, a)}${b ? `-${lineOf(SQL, b)}` : ''}`;
const rd = (a: string, b?: string) => `redis.txt:${lineOf(REDIS, a)}${b ? `-${lineOf(REDIS, b)}` : ''}`;

/* ---------------- Kịch bản ---------------- */

const TOP: [string, number][] = [
  ['Linh', 12480],
  ['Quân', 12310],
  ['Tú', 9850],
  ['Hà', 9850],
  ['Bảo', 9120],
];
function phoneRows(order: 'ok' | 'swap', hl?: number[]): Row[] {
  const list = order === 'ok' ? TOP : [TOP[0], TOP[1], TOP[3], TOP[2], TOP[4]];
  return list.map(([n, sc], i) => ({ r: `#${i + 1}`, name: n, score: nf(sc), tone: hl?.includes(i) ? 'danger' : undefined }));
}

function build(inputs: InputValues) {
  const strat = (['scan', 'index', 'zset', 'zsetPlus'].includes(String(inputs.strategy)) ? inputs.strategy : 'scan') as Strat;
  const nK = Math.min(2000, Math.max(10, Number(inputs.players) || 2000));
  const N = nK * 1000;
  const loss = inputs.redisLoss === true;
  const m = model(N);
  const isZ = strat === 'zset' || strat === 'zsetPlus';
  const hasIdx = strat === 'index' || strat === 'zsetPlus';
  const pgNeed = m.pg[strat];

  const bar = (label: string, exists: boolean, tone: Tone): Bar => ({ exists, frac: 0, path: 0, label, caption: exists ? 'chưa đọc' : '(không dùng)', tone });
  const r = recorder<S>({
    mode: 'intro',
    phone: { rows: phoneRows('ok'), me: 'Minh · 4.210 điểm · hạng ?', meTone: 'muted', foot: 'chưa tải', footTone: 'muted' },
    heap: bar(`Postgres players (heap) · ${nf(N)} dòng`, true, 'kernel'),
    idx: bar(hasIdx ? 'Index (score DESC, updated_at, id)' : 'Index trên score: chưa có', hasIdx, 'net'),
    zset: bar(isZ ? `Redis ZSET ${strat === 'zsetPlus' ? 'lb:s12' : 'leaderboard'} · ~${nf(m.memMB)} MB` : 'Redis ZSET: không dùng', isZ, 'dns'),
    cmd: { title: 'Lệnh đang chạy', lines: ['(chưa chạy gì)'], tone: 'muted' },
    cost: { top: '–', rank: '–', upd: '–', topRows: '–', rankRows: '–' },
    load: { on: false, pg: 0, redis: null },
    verdict: null,
  });
  const step = (opts: Parameters<typeof r.step>[0], fn?: (s: S) => void) =>
    r.step(opts, (s) => {
      s.heap.frac = 0;
      s.heap.path = 0;
      s.idx.frac = 0;
      s.idx.path = 0;
      s.zset.frac = 0;
      s.zset.path = 0;
      fn?.(s);
    });
  const cmd = (s: S, title: string, lines: string[], tone: Tone = 'kernel') => {
    s.cmd = { title, lines, tone };
  };
  const meLine = `Minh · 4.210 điểm · hạng #${nf(m.myRank)}`;

  /* ---------- 1. Bài toán ---------- */
  step({
    title: 'Bài toán: bảng xếp hạng của một game mobile',
    note: (
      <>
        <p>
          Game của bạn có <b>{nf(N)} người chơi</b> trong mùa giải 12. Sau mỗi trận, điểm được cộng. Màn hình "Bảng xếp hạng" cần hai thứ:{' '}
          <b>top 100</b> và <b>hạng của chính mình</b> ("bạn đứng thứ 812.340").
        </p>
        <p>
          Giờ cao điểm (tối thứ 7, cuối mùa): <b>{nf(m.V)} lượt mở bảng xếp hạng/giây</b> và <b>{nf(m.U)} lượt cộng điểm/giây</b>. Hạ tầng: 3
          instance API, 1 PostgreSQL <b>{CORES} core</b>, 1 Redis. Mục tiêu: màn hình mở dưới 100 ms, và không được làm chậm việc ghi điểm.
        </p>
      </>
    ),
    code: sq('CREATE TABLE players', 'updated_at timestamptz'),
    log: log.app(`players: ${nf(N)} dòng · ${nf(m.V)} lượt xem/s · ${nf(m.U)} lượt ghi/s`),
  });

  /* ---------- 2. Ghi điểm ---------- */
  step(
    {
      title: 'Đường ghi: mỗi trận xong, cộng điểm',
      note: (
        <>
          <p>
            Ghi thì đơn giản: <code>UPDATE players SET score = score + $2, updated_at = now() WHERE id = $1</code>. Tìm theo primary key, khoảng 0,1
            ms CPU. <b>Postgres là nguồn sự thật</b> của điểm số: mọi thứ khác (index, Redis, cache) chỉ là bản sao để đọc nhanh.
          </p>
          <p>Cột <code>updated_at</code> ghi lúc đạt điểm hiện tại. Lát nữa ta cần nó để xử lý hai người bằng điểm.</p>
        </>
      ),
      code: sq('Sau mỗi trận', 'UPDATE players SET score'),
      log: log.app('UPDATE players SET score = score + 120 WHERE id = 812 → 0,1 ms'),
    },
    (s) => {
      s.mode = 'run';
      s.heap.frac = 1 / N;
      s.heap.caption = 'ghi 1 dòng theo primary key';
      s.cost.upd = ms(hasIdx ? 0.15 : 0.1);
      cmd(s, 'Ghi điểm sau trận', ['UPDATE players SET score = score + 120, updated_at = now() WHERE id = 812;', '-- Index Scan using players_pkey · 1 dòng · ~0.1 ms']);
    },
  );

  /* ---------- 3. Code ---------- */
  const intro: Record<Strat, { title: string; note: ReactNode; code: string }> = {
    scan: {
      title: 'Code ngây thơ: ORDER BY LIMIT và COUNT(*)',
      code: 'leaderboard:@topSql,@rankSql',
      note: (
        <>
          <p>
            Phiên bản đầu tiên, viết trong 10 phút: top 100 là <code>ORDER BY score DESC LIMIT 100</code>, hạng của tôi là "đếm xem bao nhiêu người
            hơn điểm mình, cộng 1". Chạy trên máy dev với 1.000 người chơi: 2 ms. Hoàn hảo.
          </p>
          <p>Bảng chỉ có primary key trên <code>id</code>. Chưa ai nghĩ tới index trên <code>score</code>.</p>
        </>
      ),
    },
    index: {
      title: 'Cách 2: thêm index (score DESC, updated_at, id)',
      code: 'leaderboard:@topIdx,@rankIdx',
      note: (
        <>
          <p>
            Phản xạ đúng đầu tiên khi query chậm: xem <code>EXPLAIN</code>, thấy Seq Scan, thêm index. Index B-tree trên{' '}
            <code>(score DESC, updated_at, id)</code> giữ người chơi <b>đã sắp xếp sẵn</b> theo đúng thứ tự của bảng xếp hạng. Hai cột sau là{' '}
            <b>thứ tự phụ</b>: bằng điểm thì ai đạt trước đứng trên, rồi tới id cho chắc chắn duy nhất.
          </p>
          <p>
            Tạo bằng <code>CREATE INDEX CONCURRENTLY</code> để không khoá bảng trong lúc game đang chạy. Với {nf(N)} dòng, mất khoảng vài giây.
          </p>
        </>
      ),
    },
    zset: {
      title: 'Cách 3: Redis sorted set (ZSET)',
      code: 'leaderboard:@zWrite,@zTop,@zRank',
      note: (
        <>
          <p>
            Redis có sẵn một cấu trúc sinh ra cho bảng xếp hạng: <b>sorted set</b>. Bên trong là một <b>skiplist</b> (danh sách nhiều tầng, tìm kiếm
            O(log N)) cộng một hash table (member → score). Mỗi nút skiplist còn nhớ "span" (số phần tử nó nhảy qua), nên Redis tính được{' '}
            <b>hạng</b> trong O(log N) mà không cần đếm.
          </p>
          <p>
            Postgres vẫn là nguồn sự thật. Sau khi UPDATE thành công, ta cập nhật thêm ZSET <code>leaderboard</code>. Đọc thì chỉ hỏi Redis.
          </p>
        </>
      ),
    },
    zsetPlus: {
      title: 'Cách 4: ZSET đầy đủ cho production',
      code: 'leaderboard:@pComposite,@pWrite,@pTop,@pRank',
      note: (
        <>
          <p>Cách 3 nhanh nhưng còn bốn lỗ: bằng điểm xếp sai, ZINCRBY retry cộng hai lần, không có mùa giải, và Redis mất dữ liệu là trắng bảng. Cách 4 vá cả bốn:</p>
          <ul>
            <li>
              <b>Điểm ghép</b> score × 10¹⁰ + (10¹⁰ − 1 − giây lúc đạt điểm): bằng điểm thì ai đạt trước đứng trên.
            </li>
            <li>
              Ghi bằng <b>ZADD … GT</b> với giá trị tuyệt đối lấy từ <code>UPDATE … RETURNING</code>: retry vô hại.
            </li>
            <li>
              Key theo mùa <code>lb:s12</code> có <b>EXPIREAT</b>, cache top-100 <b>1 giây</b>, và <b>rebuild</b> từ Postgres khi Redis mất dữ liệu.
            </li>
          </ul>
        </>
      ),
    },
  };
  step(
    { title: intro[strat].title, note: intro[strat].note, code: intro[strat].code, log: log.app(`chiến lược: ${STRAT_LABEL[strat]}`) },
    (s) => {
      if (strat === 'index') cmd(s, 'Tạo index', ['CREATE INDEX CONCURRENTLY players_rank_idx ON players (score DESC, updated_at, id);', `-- ${nf(N)} dòng → index ~${nf(Math.max(1, Math.round(N * 40 / 1e6)))} MB`], 'net');
      if (isZ) {
        cmd(s, 'Nạp ZSET', [`ZADD ${strat === 'zsetPlus' ? 'lb:s12' : 'leaderboard'} 12480 p:7 12310 p:21 9850 p:10 9850 p:9 ...`, `ZCARD → ${nf(N)} · MEMORY USAGE → ~${nf(m.memMB)} MB`], 'dns');
        s.zset.caption = `${nf(N)} thành viên, đã sắp xếp sẵn`;
      }
    },
  );

  /* ---------- 4. Chạy theo chiến lược ---------- */
  if (strat === 'scan') {
    step(
      {
        title: `Top 100: Seq Scan cả ${nf(N)} dòng`,
        note: (
          <>
            <p>
              <code>EXPLAIN ANALYZE</code> nói thật: không có index nào giúp sắp xếp theo <code>score</code>, nên Postgres phải{' '}
              <b>đọc từng dòng</b> của bảng (Seq Scan), rồi mới chọn ra 100 dòng cao nhất. Khoảng <b>{ms(m.scanTop)}</b> cho một lần mở màn hình.
            </p>
          </>
        ),
        code: sq('EXPLAIN ANALYZE SELECT id, name, score FROM players ORDER BY score DESC LIMIT 100;', '--  Execution Time: 250 ms'),
        log: log.warn(`Seq Scan on players rows=${nf(N)} → ${ms(m.scanTop)}`),
      },
      (s) => {
        s.heap.frac = 1;
        s.heap.caption = `đọc ${nf(N)} dòng · ${ms(m.scanTop)}`;
        s.cost.top = ms(m.scanTop);
        s.cost.topRows = nf(N);
        s.phone.foot = `top 100 tải trong ${ms(m.scanTop)}`;
        s.phone.footTone = 'danger';
        cmd(s, 'EXPLAIN ANALYZE top 100', [
          'SELECT id, name, score FROM players ORDER BY score DESC LIMIT 100;',
          `Limit  (actual time=${m.scanTop.toFixed(1)} rows=100)`,
          '  ->  Sort  Sort Key: score DESC  Sort Method: top-N heapsort  Memory: 39kB',
          `        ->  Seq Scan on players  (rows=${N})`,
          `Execution Time: ${m.scanTop.toFixed(1)} ms`,
        ]);
      },
    );
    step(
      {
        title: 'Top-N heapsort: không sort hết, nhưng vẫn đọc hết',
        note: (
          <>
            <p>
              Postgres khá thông minh: với <code>LIMIT 100</code>, nó không sort cả {nf(N)} dòng mà giữ một <b>heap 100 phần tử</b> (39 kB), đọc tới
              đâu so tới đó. Bộ nhớ nhỏ, không tràn ra đĩa.
            </p>
            <p>
              Nhưng thuật toán thông minh cỡ nào cũng phải <b>nhìn qua từng dòng</b> một lần, vì dòng cuối cùng biết đâu lại có điểm cao nhất. Chi phí
              tỉ lệ với N: gấp đôi người chơi, gấp đôi thời gian.
            </p>
          </>
        ),
        code: sq('->  Sort  Sort Key'),
        log: log.app('top-N heapsort: O(N log 100), bộ nhớ 39 kB, nhưng vẫn O(N) dòng đọc'),
      },
      (s) => {
        s.heap.frac = 1;
        s.heap.caption = `heap 100 phần tử, nhưng vẫn đọc ${nf(N)} dòng`;
      },
    );
    step(
      {
        title: `Hạng của Minh: COUNT(*) lại quét ${nf(N)} dòng`,
        note: (
          <>
            <p>
              <code>SELECT COUNT(*) + 1 FROM players WHERE score &gt; 4210</code>. Không có index trên score, Postgres lại Seq Scan, lọc bỏ những
              người thấp điểm hơn. Thêm <b>{ms(m.scanRank)}</b>. Minh đứng thứ <b>{nf(m.myRank)}</b>.
            </p>
            <p>Một lần mở màn hình = hai lần quét toàn bảng.</p>
          </>
        ),
        code: sq('EXPLAIN ANALYZE SELECT COUNT(*) + 1 FROM players WHERE score > 4210;', '--  Execution Time: 200 ms'),
        log: log.warn(`COUNT(*) WHERE score > 4210 → Seq Scan ${nf(N)} dòng → ${ms(m.scanRank)}`),
      },
      (s) => {
        s.heap.frac = 1;
        s.heap.caption = `đọc ${nf(N)} dòng · ${ms(m.scanRank)}`;
        s.cost.rank = ms(m.scanRank);
        s.cost.rankRows = nf(N);
        s.phone.me = meLine;
        s.phone.meTone = 'app';
        s.phone.foot = `màn hình tải trong ${ms(m.scanTop + m.scanRank)}`;
        cmd(s, 'EXPLAIN ANALYZE hạng của Minh', [
          'SELECT COUNT(*) + 1 FROM players WHERE score > 4210;',
          'Aggregate',
          `  ->  Seq Scan on players  Filter: (score > 4210)  Rows Removed by Filter: ${N - m.myRank + 1}`,
          `Execution Time: ${m.scanRank.toFixed(1)} ms   → rank = ${m.myRank}`,
        ]);
      },
    );
    step(
      {
        title: 'Viết bằng RANK() OVER có nhanh hơn? Còn tệ hơn',
        note: (
          <>
            <p>
              Một biến thể hay gặp: <code>SELECT rank FROM (SELECT id, RANK() OVER (ORDER BY score DESC) …) t WHERE id = 812</code>. Nhìn "chuyên
              nghiệp" hơn, nhưng window function phải tính hạng cho <b>tất cả</b> {nf(N)} người rồi mới lọc ra Minh: sort toàn bộ, không có LIMIT để
              cứu. Thường tràn <code>work_mem</code> và sort trên đĩa.
            </p>
            <p>Window function rất hay cho báo cáo, không phải cho request realtime trên bảng lớn.</p>
          </>
        ),
        code: sq('Đừng: RANK()', 'SELECT rank FROM'),
        log: log.warn('RANK() OVER: Sort Method: external merge Disk: ~40 MB → chậm hơn COUNT(*)'),
      },
      (s) => {
        s.heap.frac = 1;
        s.heap.caption = `sort toàn bộ ${nf(N)} dòng (có thể trên đĩa)`;
        cmd(s, 'EXPLAIN RANK() OVER', [
          'SELECT rank FROM (SELECT id, RANK() OVER (ORDER BY score DESC) AS rank FROM players) t WHERE id = 812;',
          'Subquery Scan on t  Filter: (t.id = 812)',
          '  ->  WindowAgg',
          '        ->  Sort  Sort Method: external merge  Disk: 40960kB',
          `              ->  Seq Scan on players  (rows=${N})`,
        ], 'danger');
      },
    );
    step(
      {
        title: `Một lần mở màn hình = ${ms(m.scanTop + m.scanRank)} CPU`,
        note: (
          <p>
            Cộng lại: {ms(m.scanTop)} cho top 100 và {ms(m.scanRank)} cho hạng của tôi. Đó không chỉ là thời gian chờ, mà là{' '}
            <b>{ms(m.scanTop + m.scanRank)} CPU</b> mà Postgres phải bỏ ra cho mỗi lượt xem. Đặt con số này cạnh tải giờ cao điểm.
          </p>
        ),
        log: log.app(`chi phí/lượt xem = ${ms(m.scanTop + m.scanRank)} CPU Postgres`),
      },
      (s) => {
        s.heap.frac = 1;
        s.heap.caption = `2 lần quét mỗi lượt xem`;
        cmd(s, 'Một lượt mở màn hình', [
          `GET /leaderboard?me=812  →  topNaive() ${m.scanTop.toFixed(1)} ms  +  rankNaive(812) ${m.scanRank.toFixed(1)} ms`,
          `= ${(m.scanTop + m.scanRank).toFixed(1)} ms giữ 1 connection và 1 core Postgres`,
        ]);
      },
    );
    step(
      {
        title: `Giờ cao điểm: ${nf(m.V)} lượt/giây cần ≈ ${cores(pgNeed)} core`,
        note:
          pgNeed > CORES ? (
            <>
              <p>
                {nf(m.V)} lượt/giây × {ms(m.scanTop + m.scanRank)} = <b>{cores(pgNeed)} giây CPU mỗi giây</b>, tức cần khoảng {cores(pgNeed)} core. Postgres
                có {CORES}. Không phải chậm một chút: <b>thiếu {Math.round(pgNeed / CORES)} lần</b>.
              </p>
              <p>
                Query xếp hàng chờ CPU. Pool 3 instance × 20 = 60 connection kín hết. Request mới chờ connection, timeout sau 5 giây. Màn hình bảng xếp
                hạng quay vòng mãi.
              </p>
            </>
          ) : (
            <p>
              {nf(m.V)} lượt/giây × {ms(m.scanTop + m.scanRank)} = {cores(pgNeed)} core. Postgres có {CORES} core: <b>vẫn chịu được</b> ở quy mô này.
              Kéo "Số người chơi" lên 2.000 nghìn để xem chuyện gì xảy ra.
            </p>
          ),
        log: pgNeed > CORES ? log.warn(`cần ${cores(pgNeed)} core, có ${CORES} → quá tải ${Math.round(pgNeed / CORES)}×`) : log.ok(`cần ${cores(pgNeed)} core / ${CORES}`),
      },
      (s) => {
        s.load = { on: true, pg: pgNeed, redis: null };
        cmd(s, 'Tính tải giờ cao điểm', [
          `đọc:  ${nf(m.V)} lượt/s × (${m.scanTop.toFixed(1)} + ${m.scanRank.toFixed(1)}) ms = ${nf(m.V * (m.scanTop + m.scanRank))} ms CPU mỗi giây`,
          `ghi:  ${nf(m.U)} UPDATE/s × 0.1 ms = ${nf(m.U * 0.1)} ms CPU mỗi giây`,
          `tổng ≈ ${cores(pgNeed)} core   ·   Postgres có ${CORES} core   ·   pool: 3 instance × 20 = 60 connection`,
          pgNeed > CORES ? `→ thiếu ${Math.round(pgNeed / CORES)} lần: hàng đợi dài ra vô hạn, request timeout sau 5 s` : '→ còn dư sức',
        ], pgNeed > CORES ? 'danger' : 'ok');
        if (pgNeed > CORES) {
          s.phone.foot = 'timeout sau 5 s…';
          s.phone.footTone = 'danger';
          s.phone.me = 'Minh · hạng: (lỗi tải)';
          s.phone.meTone = 'danger';
        }
      },
    );
    step(
      {
        title: 'Hiệu ứng domino: ghi điểm cũng chậm theo',
        note: (
          <>
            <p>
              {pgNeed > CORES ? 'Tệ nhất không phải màn hình bảng xếp hạng chậm. ' : 'Ở quy mô này chưa xảy ra, nhưng hãy hình dung khi Postgres quá tải. '}
              Cùng một Postgres còn đang nhận {nf(m.U)} lượt cộng điểm/giây. Những câu UPDATE 0,1 ms sẽ phải chờ CPU và chờ connection cùng với hàng
              nghìn câu quét bảng.
            </p>
            <p>
              Game server gửi kết quả trận, timeout, retry, tải còn tăng thêm. Một màn hình "phụ" kéo sập <b>tính năng chính</b> của game. Bài học:
              query đọc nặng phải được cô lập khỏi đường ghi quan trọng.
            </p>
          </>
        ),
        log: pgNeed > CORES ? log.warn('UPDATE players p99: 0,1 ms → 3.000 ms (chờ CPU + connection)') : log.app('ở quy mô này UPDATE vẫn ổn'),
      },
      (s) => {
        s.cost.upd = pgNeed > CORES ? '3 s (p99)' : ms(0.1);
        cmd(s, 'Game server báo kết quả trận', pgNeed > CORES ? [
          'UPDATE players SET score = score + 120 WHERE id = 812;   -- bình thường 0.1 ms',
          'wait_event_type = Client/ClientRead … chờ connection trống trong pool (60/60 đang bận)',
          'p99 = 3.000 ms → game server timeout 2 s → retry → thêm tải',
        ] : ['UPDATE players SET score = score + 120 WHERE id = 812;   -- 0.1 ms, chưa bị ảnh hưởng'], pgNeed > CORES ? 'danger' : 'kernel');
        if (pgNeed > CORES) s.verdict = { text: 'Postgres quá tải, kéo sập cả ghi điểm ✗', tone: 'danger' };
      },
    );
    step(
      {
        title: 'Tìm thủ phạm bằng pg_stat_statements',
        note: (
          <p>
            Trong sự cố thật, bạn không có sơ đồ này. Bạn có <code>pg_stat_statements</code>: sắp theo <code>total_exec_time</code>, hai câu bảng xếp
            hạng chiếm gần như toàn bộ thời gian CPU của database, dù số lần gọi chỉ ngang câu UPDATE.
          </p>
        ),
        code: sq('Câu nào đang ăn CPU', 'FROM pg_stat_statements'),
        log: log.app('pg_stat_statements: ORDER BY score LIMIT 100 · 55%, COUNT(*) WHERE score > · 44%'),
      },
      (s) => {
        cmd(s, 'pg_stat_statements (top theo total_exec_time)', [
          'query                                               | calls/s | ms   | pct',
          `SELECT id, name, score FROM players ORDER BY score… | ${m.V}    | ${Math.round(m.scanTop)}  | 55`,
          `SELECT COUNT(*) + 1 FROM players WHERE score > …    | ${m.V}    | ${Math.round(m.scanRank)}  | 44`,
          `UPDATE players SET score = score + $2 …             | ${m.U}    | 0    | 1`,
        ]);
      },
    );
    step(
      {
        title: 'Bằng điểm: Tú và Hà đổi chỗ giữa hai lần tải',
        note: (
          <>
            <p>
              Tú và Hà cùng 9.850 điểm. <code>ORDER BY score DESC</code> không nói gì về thứ tự khi bằng nhau, nên Postgres trả theo thứ tự nó gặp: lần
              này Tú trước, lần sau (sau một UPDATE, một parallel scan) Hà trước. Người chơi thấy hạng mình "nhảy" dù không chơi trận nào.
            </p>
            <p>
              Tệ hơn với phân trang <code>LIMIT 100 OFFSET 100</code>: cùng một người có thể xuất hiện ở cả trang 1 và trang 2, hoặc biến mất. Luôn
              thêm <b>thứ tự phụ</b> để ORDER BY là duy nhất: <code>ORDER BY score DESC, updated_at, id</code>.
            </p>
          </>
        ),
        code: 'leaderboard:@topSql',
        log: log.warn('ORDER BY score DESC không duy nhất → thứ tự bằng điểm không ổn định'),
      },
      (s) => {
        s.phone.rows = phoneRows('swap', [2, 3]);
        cmd(s, 'Hai lần chạy cùng một câu', ['lần 1: #3 Tú 9850 · #4 Hà 9850', 'lần 2: #3 Hà 9850 · #4 Tú 9850   ← cùng dữ liệu, thứ tự khác'], 'danger');
      },
    );
    step(
      {
        title: 'Cache kết quả 60 giây có cứu được không? Một nửa',
        note: (
          <>
            <p>
              Ý tưởng tiếp theo: cache top 100 trong Redis 60 giây. Với top 100 thì <b>tuyệt vời</b>: mọi người xem cùng một danh sách, mỗi phút chỉ
              quét bảng một lần.
            </p>
            <p>
              Nhưng "hạng của tôi" là <b>riêng từng người</b>: {nf(N)} key khác nhau, và hạng đổi sau mỗi trận. Người vừa chơi xong muốn thấy hạng mới
              ngay, đó là lý do họ mở màn hình. Tỉ lệ cache hit rất thấp: vẫn {nf(m.V)} câu COUNT(*)/giây. Cache giấu bớt vấn đề, không giải quyết nó.
            </p>
          </>
        ),
        log: log.app(`cache top-100: ${nf(m.V)} → 1 query/phút · hạng của tôi: vẫn ${nf(m.V)} COUNT(*)/s`),
      },
      (s) => {
        s.phone.rows = phoneRows('swap');
        s.load = { on: true, pg: (m.V * m.scanRank + m.U * 0.1) / 1000, redis: null };
        cmd(s, 'Ước tính sau khi cache top 100', [
          `top 100:       ${m.V} lượt/s → 1 lần quét / 60 s`,
          `hạng của tôi:  ${m.V} lượt/s × ${m.scanRank.toFixed(0)} ms = ${cores((m.V * m.scanRank) / 1000)} core   ← vẫn là vấn đề`,
        ], 'dns');
      },
    );
    step(
      {
        title: 'Thêm read replica? Cần quá nhiều',
        note: (
          <p>
            Đẩy đọc sang replica: mỗi replica cũng chỉ {CORES} core. Cần ≈ {cores(pgNeed)} core nghĩa là khoảng{' '}
            <b>{Math.max(1, Math.ceil(pgNeed / CORES))} replica</b>, chưa kể replica bị trễ vài trăm ms nên hạng hiển thị có thể cũ. Khi phải mua phần
            cứng gấp hàng chục lần cho một màn hình, vấn đề nằm ở <b>thuật toán</b>, không ở phần cứng.
          </p>
        ),
        log: log.app(`${cores(pgNeed)} core / ${CORES} core mỗi replica ≈ ${Math.max(1, Math.ceil(pgNeed / CORES))} replica`),
      },
      (s) => {
        s.load = { on: true, pg: pgNeed, redis: null };
      },
    );
    const small = model(10_000);
    step(
      {
        title: 'Khi nào code ngây thơ vẫn ổn?',
        note: (
          <>
            <p>
              Với 10.000 người chơi: mỗi lượt xem tốn {ms(small.scanTop + small.scanRank)}, giờ cao điểm khoảng {nf(small.V)} lượt/giây → {cores(small.pg.scan)}{' '}
              core. Hoàn toàn ổn. Code ngây thơ <b>không sai</b>, nó chỉ <b>không scale</b>: chi phí tỉ lệ với N.
            </p>
            <p>
              Kéo thanh "Số người chơi" để thấy điểm gãy. Đừng tối ưu sớm cho 2 triệu người khi game mới có 2.000, nhưng phải biết con số nào sẽ
              làm nó gãy, và đo trước khi tới đó.
            </p>
          </>
        ),
        log: log.app(`10.000 người: ${ms(small.scanTop + small.scanRank)}/lượt · ${cores(small.pg.scan)} core`),
      },
      (s) => {
        s.heap.frac = 1;
        s.heap.caption = `chi phí ∝ N: ${nf(N)} dòng → ${ms(m.scanTop + m.scanRank)}`;
      },
    );
  } else if (strat === 'index') {
    step(
      {
        title: 'Top 100: Index Scan, dừng sau 100 mục',
        note: (
          <>
            <p>
              Index đã sắp xếp sẵn đúng thứ tự <code>ORDER BY score DESC, updated_at, id</code>. Postgres chỉ việc đi từ đầu index, lấy 100 mục, theo
              con trỏ tới 100 dòng trong bảng, rồi <b>dừng</b>. Không sort, không quét. Khoảng <b>{ms(m.idxTop)}</b>, bất kể có bao nhiêu người chơi.
            </p>
          </>
        ),
        code: sq('EXPLAIN ANALYZE SELECT id, name, score FROM players ORDER BY score DESC, updated_at, id LIMIT 100;', '--  Execution Time: 0.4 ms'),
        log: log.ok(`Index Scan using players_rank_idx rows=100 → ${ms(m.idxTop)}`),
      },
      (s) => {
        s.idx.frac = 100 / N;
        s.idx.caption = `đọc 100 mục đầu · ${ms(m.idxTop)}`;
        s.heap.frac = 100 / N;
        s.heap.caption = 'đọc 100 dòng theo con trỏ từ index';
        s.cost.top = ms(m.idxTop);
        s.cost.topRows = '100';
        s.phone.foot = `top 100 tải trong ${ms(m.idxTop)}`;
        s.phone.footTone = 'ok';
        cmd(s, 'EXPLAIN ANALYZE top 100', [
          'SELECT id, name, score FROM players ORDER BY score DESC, updated_at, id LIMIT 100;',
          'Limit  (actual time=0.02..0.38 rows=100)',
          '  ->  Index Scan using players_rank_idx on players  (rows=100)',
          'Execution Time: 0.4 ms',
        ], 'ok');
      },
    );
    step(
      {
        title: 'Bằng điểm: thứ tự ổn định nhờ thứ tự phụ',
        note: (
          <p>
            Tú và Hà cùng 9.850. Tú đạt lúc 10:00, Hà lúc 10:03. Nhờ <code>updated_at</code> trong ORDER BY (và trong index), Tú luôn đứng trên, ở
            mọi lần tải, ở mọi trang. Cột <code>id</code> cuối cùng đảm bảo thứ tự <b>duy nhất</b> kể cả khi hai người đạt điểm cùng một micro giây.
          </p>
        ),
        code: 'leaderboard:@topIdx',
        log: log.ok('ORDER BY score DESC, updated_at, id → thứ tự duy nhất, ổn định'),
      },
      (s) => {
        s.phone.rows = phoneRows('ok', []);
      },
    );
    step(
      {
        title: 'Hạng của Linh (#1): đếm 0 người, 0,3 ms',
        note: (
          <p>
            Hạng của tôi vẫn là <code>COUNT(*)</code> những người đứng trên. Với Linh, người đứng đầu, Postgres nhảy vào index tại vị trí 12.480 điểm và
            thấy không ai phía trên: gần như tức thì.
          </p>
        ),
        code: 'leaderboard:@rankIdx',
        log: log.ok('COUNT(*) WHERE score > 12480 → Index Only Scan 0 mục → 0,3 ms'),
      },
      (s) => {
        s.idx.frac = 1 / N;
        s.idx.caption = 'đếm 0 mục phía trên Linh · 0,3 ms';
        cmd(s, 'Hạng của Linh', ['SELECT COUNT(*) + 1 FROM players WHERE score > 12480 OR (score = 12480 AND …);', 'Aggregate -> Index Only Scan using players_rank_idx (rows=0)   Execution Time: 0.3 ms'], 'ok');
      },
    );
    step(
      {
        title: `Hạng của Minh (#${nf(m.myRank)}): đếm ${nf(m.myRank)} mục`,
        note: (
          <>
            <p>
              Với Minh thì khác. Index giúp Postgres <b>không phải đọc bảng</b> (Index Only Scan), nhưng nó vẫn phải <b>đếm từng mục</b> từ đầu index
              tới vị trí của Minh: {nf(m.myRank)} mục, khoảng <b>{ms(m.idxRankMe)}</b>.
            </p>
            <p>
              B-tree của Postgres không lưu "có bao nhiêu mục bên trái nút này", nên không có cách nào nhảy thẳng tới hạng. Chi phí tăng theo hạng:
              người càng yếu, câu hỏi càng đắt. Mà đa số người chơi nằm ở giữa bảng.
            </p>
          </>
        ),
        code: sq('-- có index', '--  Execution Time: 65 ms'),
        log: log.warn(`Index Only Scan rows=${nf(m.myRank)} → ${ms(m.idxRankMe)}`),
      },
      (s) => {
        s.idx.frac = m.myRank / N;
        s.idx.caption = `đếm ${nf(m.myRank)} mục phía trên Minh · ${ms(m.idxRankMe)}`;
        s.cost.rank = `0,3→${ms(m.idxRankMe)}`;
        s.cost.rankRows = `0→${nf(m.myRank)}`;
        s.phone.me = meLine;
        s.phone.meTone = 'app';
        s.phone.foot = `hạng của tôi: ${ms(m.idxRankMe)}`;
        s.phone.footTone = m.idxRankMe > 20 ? 'dns' : 'ok';
        cmd(s, 'EXPLAIN ANALYZE hạng của Minh', [
          'SELECT COUNT(*) + 1 FROM players WHERE score > 4210 OR (score = 4210 AND (updated_at, id) < (…));',
          'Aggregate',
          `  ->  Index Only Scan using players_rank_idx  (rows=${m.myRank - 1})`,
          `Execution Time: ${m.idxRankMe.toFixed(1)} ms   ← tăng tuyến tính theo hạng`,
        ], 'dns');
      },
    );
    step(
      {
        title: `Giờ cao điểm: hạng trung bình ≈ N/2 → ${cores(pgNeed)} core`,
        note:
          pgNeed > CORES ? (
            <>
              <p>
                Người hỏi hạng có hạng trung bình khoảng {nf(N / 2)}: mỗi câu ~{ms(m.idxRankAvg)}. × {nf(m.V)} lượt/giây = <b>{cores(pgNeed)} core</b>.
                Tốt hơn {Math.round(m.pg.scan / pgNeed)} lần so với không có index, nhưng vẫn gấp <b>{Math.round(pgNeed / CORES)} lần</b> {CORES} core đang
                có.
              </p>
              <p>Index giải quyết xong top 100. "Hạng của tôi" thì chỉ được chia nhỏ ra, không được giải quyết.</p>
            </>
          ) : (
            <p>
              Mỗi câu hạng trung bình ~{ms(m.idxRankAvg)} × {nf(m.V)} lượt/giây = {cores(pgNeed)} core trên {CORES}: <b>ổn</b> ở quy mô này. Index là đủ
              cho game vài chục nghìn người.
            </p>
          ),
        log: pgNeed > CORES ? log.warn(`cần ${cores(pgNeed)} core / ${CORES}`) : log.ok(`cần ${cores(pgNeed)} core / ${CORES}`),
      },
      (s) => {
        s.idx.frac = 0.5;
        s.idx.caption = `trung bình đếm ${nf(N / 2)} mục mỗi lượt`;
        s.load = { on: true, pg: pgNeed, redis: null };
        cmd(s, 'Tính tải giờ cao điểm', [
          `top 100:  ${nf(m.V)} lượt/s × 0.4 ms = ${nf(m.V * 0.4)} ms CPU mỗi giây`,
          `hạng:     ${nf(m.V)} lượt/s × ${m.idxRankAvg.toFixed(1)} ms (đếm trung bình ${nf(N / 2)} mục) = ${nf(m.V * m.idxRankAvg)} ms CPU mỗi giây`,
          `ghi:      ${nf(m.U)} UPDATE/s × 0.15 ms = ${nf(m.U * 0.15)} ms CPU mỗi giây`,
          `tổng ≈ ${cores(pgNeed)} core / có ${CORES}`,
        ], pgNeed > CORES ? 'danger' : 'ok');
        if (pgNeed > CORES) s.verdict = { text: 'top 100 ✓ · hạng của tôi vẫn quá tải', tone: 'dns' };
        else s.verdict = { text: 'đủ cho quy mô này ✓', tone: 'ok' };
      },
    );
    step(
      {
        title: 'Index Only Scan mà vẫn đọc bảng: Heap Fetches',
        note: (
          <>
            <p>
              Index Only Scan chỉ "only" khi trang dữ liệu được đánh dấu <b>all-visible</b> trong visibility map. Với {nf(m.U)} UPDATE mỗi giây, rất nhiều
              trang vừa bị sửa và chưa được VACUUM đánh dấu lại. Postgres phải đọc bảng để kiểm tra dòng nào còn hiệu lực: <code>Heap Fetches</code>{' '}
              cao, thời gian có thể gấp 2–3 lần ước tính.
            </p>
            <p>Bảng được ghi liên tục là kẻ thù của Index Only Scan.</p>
          </>
        ),
        code: sq('Heap Fetches'),
        log: log.warn(`Heap Fetches: ~${nf(m.myRank * 0.5)} → chậm hơn 2–3×`),
      },
      (s) => {
        s.idx.frac = m.myRank / N;
        s.heap.frac = (m.myRank * 0.5) / N;
        s.heap.caption = `Heap Fetches ~${nf(m.myRank * 0.5)} dòng (trang chưa all-visible)`;
        s.idx.caption = `đếm ${nf(m.myRank)} mục`;
      },
    );
    step(
      {
        title: 'Cái giá phía ghi: mỗi UPDATE sửa cả index',
        note: (
          <>
            <p>
              Cột <code>score</code> giờ nằm trong index, nên mỗi lần cộng điểm, Postgres không dùng được <b>HOT update</b> (cập nhật tại chỗ không đụng
              index). Nó phải chèn mục mới vào index, mục cũ thành rác chờ VACUUM. {nf(m.U)} lần/giây: index phình nhanh, autovacuum làm việc liên tục.
            </p>
            <p>Chi phí ghi tăng từ ~0,1 lên ~0,15 ms. Chấp nhận được, nhưng index không miễn phí.</p>
          </>
        ),
        code: sq('Sau mỗi trận', 'UPDATE players SET score'),
        log: log.app('UPDATE score: không HOT → ghi thêm index, tăng bloat'),
      },
      (s) => {
        s.idx.frac = 1 / N;
        s.idx.caption = 'mỗi UPDATE: chèn 1 mục index mới';
        s.cost.upd = ms(0.15);
      },
    );
    step(
      {
        title: 'Ý tưởng SQL khác: đếm theo khoảng điểm',
        note: (
          <>
            <p>
              Có thể giữ bảng <code>score_buckets(bucket, players)</code>: số người trong mỗi khoảng 100 điểm. Hạng ≈ tổng số người ở các bucket cao
              hơn + đếm trong bucket của mình. Đọc rất nhanh.
            </p>
            <p>
              Nhưng mỗi lần cộng điểm phải trừ một bucket, cộng một bucket: vài bucket quanh điểm trung bình thành <b>hot row</b> với {nf(m.U)} UPDATE/giây
              tranh khoá. Kết quả còn là xấp xỉ. Làm được, nhưng tự xây lại một nửa cái Redis đã có sẵn.
            </p>
          </>
        ),
        code: sq('Ý tưởng khác', 'CREATE TABLE score_buckets'),
        log: log.app('score_buckets: đọc nhanh, ghi tranh khoá, kết quả xấp xỉ'),
      },
    );
  } else {
    // ZSET (3) và ZSET đầy đủ (4)
    const plus = strat === 'zsetPlus';
    const key = plus ? 'lb:s12' : 'leaderboard';
    if (plus) {
      step(
        {
          title: 'Điểm ghép: bằng điểm thì ai đạt trước đứng trên',
          note: (
            <>
              <p>
                ZSET chỉ có một con số để sắp xếp. Khi hai score bằng nhau, Redis xếp theo <b>tên member</b> theo thứ tự từ điển. Muốn "ai đạt trước
                đứng trên" thì phải nhét thời gian vào chính con số đó:
              </p>
              <p>
                <code>composite = score × 10¹⁰ + (9.999.999.999 − giây_unix_lúc_đạt)</code>. Đạt càng sớm, phần đuôi càng lớn, xếp càng cao. Score
                tối đa 99.999 → giá trị ~10¹⁵, vẫn nằm trong 2⁵³ ≈ 9 × 10¹⁵ mà kiểu double biểu diễn chính xác. Đọc điểm thật:{' '}
                <code>floor(composite / 10¹⁰)</code>.
              </p>
            </>
          ),
          code: 'leaderboard:@pComposite',
          log: log.app('Tú: 9850×1e10 + 8203967199 > Hà: 9850×1e10 + 8203967019'),
        },
        (s) => {
          s.phone.rows = phoneRows('ok');
          cmd(s, 'Điểm ghép trong ZSET', [
            'p:10 (Tú)  9850 điểm, đạt 10:00:00 → 98508203967199',
            'p:9  (Hà)  9850 điểm, đạt 10:03:00 → 98508203967019   ← nhỏ hơn → xếp dưới',
          ], 'dns');
        },
      );
      step(
        {
          title: 'Ghi điểm: UPDATE … RETURNING rồi ZADD GT',
          note: (
            <>
              <p>
                Postgres cộng điểm và trả về <b>giá trị mới</b> (<code>RETURNING score, updated_at</code>). Ta ghi giá trị <b>tuyệt đối</b> đó vào Redis
                bằng <code>ZADD lb:s12 GT …</code>: chỉ cập nhật nếu giá trị mới <b>lớn hơn</b> giá trị đang có.
              </p>
              <p>
                Gửi lại hai lần? Lần hai không đổi gì. Hai request về cùng một người đến lệch thứ tự? Giá trị cũ không ghi đè được giá trị mới (vì điểm
                trong mùa chỉ tăng). Redis và Postgres không bao giờ trôi xa nhau.
              </p>
            </>
          ),
          code: 'leaderboard:@pWrite',
          log: [log.app('UPDATE … RETURNING score=4330, updated_at=…'), log.app('ZADD lb:s12 GT 43308203966500 p:812 → 1')],
        },
        (s) => {
          s.heap.frac = 1 / N;
          s.heap.caption = 'UPDATE 1 dòng · RETURNING giá trị mới';
          s.zset.path = m.steps;
          s.zset.caption = `ZADD GT: ~${m.steps} bước trong skiplist`;
          s.cost.upd = '0,1+0,2 ms';
          cmd(s, 'Đường ghi', ['UPDATE players SET score = score + 120, updated_at = now() WHERE id = 812 RETURNING score, updated_at;', 'ZADD lb:s12 GT 43308203966500 p:812     -- tuyệt đối, retry vô hại'], 'dns');
        },
      );
      step(
        {
          title: 'Key theo mùa: lb:s12 tự hết hạn',
          note: (
            <>
              <p>
                Mỗi mùa một key: <code>lb:s12</code>, mùa sau <code>lb:s13</code>. Lúc mở mùa, đặt <code>EXPIREAT</code> = hết mùa + 30 ngày (để còn xem
                lại bảng cũ). Không cần job xoá 2 triệu phần tử.
              </p>
              <p>
                Nếu phải xoá tay một ZSET lớn, dùng <code>UNLINK</code> thay vì <code>DEL</code>: DEL giải phóng {nf(m.memMB)} MB ngay trên thread chính,
                chặn mọi lệnh khác vài trăm ms.
              </p>
            </>
          ),
          code: rd('EXPIREAT lb:s12', 'UNLINK lb:s11'),
          log: log.app('EXPIREAT lb:s12 1801267200 · UNLINK lb:s11'),
        },
        (s) => {
          cmd(s, 'Vòng đời key', ['lb:s11  → hết mùa, EXPIREAT đã tới → Redis tự xoá', 'lb:s12  → mùa hiện tại, TTL còn 61 ngày', 'lb:s13  → tạo khi mở mùa mới'], 'dns');
        },
      );
    } else {
      step(
        {
          title: 'Ghi điểm: UPDATE Postgres rồi ZINCRBY',
          note: (
            <>
              <p>
                Mỗi trận: <code>UPDATE players</code> ở Postgres (nguồn sự thật), sau đó <code>ZINCRBY leaderboard 120 p:812</code> để cộng điểm trong
                ZSET. ZINCRBY là O(log N): tìm phần tử, gỡ ra, chèn lại đúng vị trí.
              </p>
              <p>Thứ tự quan trọng: ghi DB trước. Nếu ghi Redis trước mà DB lỗi, bảng xếp hạng hiện điểm không có thật.</p>
            </>
          ),
          code: 'leaderboard:@zWrite,@zIncr',
          log: [log.app('UPDATE players … WHERE id=812'), log.app('ZINCRBY leaderboard 120 p:812 → 4330')],
        },
        (s) => {
          s.heap.frac = 1 / N;
          s.heap.caption = 'UPDATE 1 dòng';
          s.zset.path = m.steps;
          s.zset.caption = `ZINCRBY: ~${m.steps} bước trong skiplist`;
          s.cost.upd = '0,1+0,2 ms';
          cmd(s, 'Đường ghi', ['UPDATE players SET score = score + 120, updated_at = now() WHERE id = 812;', 'ZINCRBY leaderboard 120 p:812'], 'dns');
        },
      );
    }
    step(
      {
        title: plus ? 'Top 100: ZREVRANGE + cache 1 giây trong RAM' : 'Top 100: ZREVRANGE 0 99',
        note: plus ? (
          <>
            <p>
              <code>ZREVRANGE lb:s12 0 99 WITHSCORES</code> mất ~{ms(m.zTop)}. Nhưng {nf(m.V)} lượt/giây đều hỏi <b>cùng một danh sách</b>. Mỗi
              instance API giữ kết quả trong RAM <b>1 giây</b>: cả hệ thống chỉ gọi Redis 3 lần/giây cho top 100, thay vì {nf(m.V)}.
            </p>
            <p>
              Cái giá: top 100 có thể cũ tối đa 1 giây. Với một bảng xếp hạng, không ai nhận ra. Tên người chơi cũng cache cùng (một câu{' '}
              <code>WHERE id = ANY($1)</code> mỗi giây).
            </p>
          </>
        ) : (
          <>
            <p>
              <code>ZREVRANGE leaderboard 0 99 WITHSCORES</code>: đi từ đầu skiplist, lấy 100 phần tử. O(log N + 100), khoảng <b>{ms(m.zTop)}</b> tính cả
              đường mạng. Tên người chơi lấy bằng một câu theo primary key: <code>SELECT id, name FROM players WHERE id = ANY($1)</code>.
            </p>
          </>
        ),
        code: plus ? 'leaderboard:@pTop' : 'leaderboard:@zTop',
        log: plus ? log.ok(`cache 1 s: ${nf(m.V)} lượt/s → 3 ZREVRANGE/s`) : log.ok(`ZREVRANGE 0 99 → ${ms(m.zTop)}`),
      },
      (s) => {
        s.zset.frac = 100 / N;
        s.zset.caption = plus ? 'đọc 100 phần tử, 3 lần/giây (cache)' : `đọc 100 phần tử đầu · ${ms(m.zTop)}`;
        s.cost.top = plus ? '~0 (cache)' : ms(m.zTop);
        s.cost.topRows = '100';
        s.phone.foot = `top 100 tải trong ${ms(plus ? 0.05 : m.zTop)}`;
        s.phone.footTone = 'ok';
        cmd(s, 'Top 100', [`ZREVRANGE ${key} 0 99 WITHSCORES`, '1) "p:7"  2) "12480"  3) "p:21"  4) "12310"  ...', plus ? '→ lưu vào RAM của instance, hết hạn sau 1 giây' : `→ ${m.zTop} ms, rồi SELECT name ... WHERE id = ANY($1)`], 'dns');
      },
    );
    step(
      {
        title: `Hạng của Minh: ZREVRANK, ~${m.steps} bước`,
        note: (
          <>
            <p>
              <code>ZREVRANK {key} p:812</code> trả về <b>{nf(m.myRank - 1)}</b> (đếm từ 0), nên hạng hiển thị là {nf(m.myRank)}. Redis đi xuống skiplist
              khoảng log₂({nf(N)}) ≈ <b>{m.steps} bước</b>, cộng dồn "span" của các nút đã nhảy qua: không cần đếm từng người.
            </p>
            <p>
              Hạng #1 hay hạng #{nf(N)} đều tốn như nhau: ~{ms(m.zRank)}. Đây chính là thứ index B-tree của Postgres không làm được.
            </p>
          </>
        ),
        code: plus ? 'leaderboard:@pRank' : 'leaderboard:@zRank',
        log: log.ok(`ZREVRANK ${key} p:812 → ${m.myRank - 1} (${m.steps} bước, ${ms(m.zRank)})`),
      },
      (s) => {
        s.zset.path = m.steps;
        s.zset.caption = `~${m.steps} bước bất kể hạng · ${ms(m.zRank)}`;
        s.cost.rank = ms(m.zRank);
        s.cost.rankRows = `~${m.steps} nút`;
        s.phone.me = meLine;
        s.phone.meTone = 'app';
        cmd(s, 'Hạng của tôi', [`ZREVRANK ${key} p:812`, `(integer) ${m.myRank - 1}      → hạng hiển thị = ${m.myRank}`, `ZSCORE ${key} p:812  → ${plus ? '42108203966500 → floor(/1e10) = 4210' : '4210'}`], 'dns');
      },
    );
    step(
      {
        title: `Giờ cao điểm: Redis ~${Math.max(1, Math.round(m.redis[strat]))}% một core`,
        note: (
          <>
            <p>
              Redis nhận {plus ? `${nf(m.V)} ZREVRANK + ${nf(m.U)} ZADD + 3 ZREVRANGE` : `${nf(m.V)} ZREVRANGE + ${nf(m.V)} ZREVRANK + ${nf(m.U)} ZINCRBY`}{' '}
              mỗi giây. Mỗi lệnh vài micro giây: tổng khoảng <b>{Math.max(1, Math.round(m.redis[strat]))}% của một core</b>. Một instance Redis xử lý cỡ
              100.000 lệnh đơn giản mỗi giây.
            </p>
            <p>
              Postgres chỉ còn lo ghi điểm{plus ? '' : ' và tra tên cho top 100'}: ≈ {cores(pgNeed)} core trên {CORES}. Đường ghi quan trọng được giải
              phóng.
            </p>
          </>
        ),
        log: log.ok(`Postgres ${cores(pgNeed)} core · Redis ~${Math.max(1, Math.round(m.redis[strat]))}%`),
      },
      (s) => {
        s.load = { on: true, pg: pgNeed, redis: m.redis[strat] };
        const ops = plus ? m.V + m.U + 3 : 2 * m.V + m.U;
        cmd(s, 'Tính tải giờ cao điểm', [
          plus
            ? `Redis: ${nf(m.V)} ZREVRANK + ${nf(m.U)} ZADD + 3 ZREVRANGE = ${nf(ops)} lệnh/s × ~10 µs ≈ ${Math.max(1, Math.round(m.redis[strat]))}% một core`
            : `Redis: ${nf(m.V)} ZREVRANGE + ${nf(m.V)} ZREVRANK + ${nf(m.U)} ZINCRBY = ${nf(ops)} lệnh/s × ~10 µs ≈ ${Math.max(1, Math.round(m.redis[strat]))}% một core`,
          plus ? `Postgres: ${nf(m.U)} UPDATE/s × 0.1 ms + tra tên 3 lần/s ≈ ${cores(pgNeed)} core` : `Postgres: ${nf(m.U)} UPDATE/s + ${nf(m.V)} lần tra tên theo PK ≈ ${cores(pgNeed)} core`,
          'redis-benchmark trên máy thường: ~100.000 lệnh ZADD/ZREVRANK mỗi giây với 1 core',
        ], 'ok');
        s.verdict = plus ? { text: 'nhanh, đúng thứ tự, chịu được sự cố ✓', tone: 'ok' } : { text: 'nhanh ✓ (còn lỗ: bằng điểm, retry, mất dữ liệu)', tone: 'dns' };
      },
    );
    if (!plus) {
      step(
        {
          title: 'Bằng điểm: Redis xếp theo tên member',
          note: (
            <>
              <p>
                Tú (<code>p:10</code>) và Hà (<code>p:9</code>) cùng 9.850. ZSET xếp các score bằng nhau theo member, thứ tự từ điển. Với ZREVRANGE (đảo
                ngược), <code>"p:9"</code> &gt; <code>"p:10"</code> (vì ký tự '9' &gt; '1'), nên <b>Hà đứng trên Tú</b>, dù Tú đạt 9.850 trước 3 phút.
              </p>
              <p>Thứ tự ổn định (luôn như vậy) nhưng sai luật chơi. Sửa bằng điểm ghép: cách 4.</p>
            </>
          ),
          code: rd('Bằng điểm', 'ZREVRANGE lb:s12 2 3'),
          log: log.warn('ZREVRANGE: p:9 (Hà) trước p:10 (Tú) dù Tú đạt trước'),
        },
        (s) => {
          s.phone.rows = phoneRows('swap', [2, 3]);
          cmd(s, 'Bằng điểm trong ZSET', ['ZREVRANGE leaderboard 2 3 WITHSCORES', '1) "p:9"   2) "9850"    ← Hà, đạt lúc 10:03', '3) "p:10"  4) "9850"    ← Tú, đạt lúc 10:00 (lẽ ra đứng trên)'], 'danger');
        },
      );
      step(
        {
          title: 'ZINCRBY + retry = cộng điểm hai lần',
          note: (
            <>
              <p>
                Mạng chập chờn: ZINCRBY đã chạy trên Redis, nhưng reply bị mất, client timeout và <b>retry</b>. Minh được +240 thay vì +120 trong Redis,
                còn Postgres chỉ +120. Hai nơi lệch nhau vĩnh viễn, và không ai biết.
              </p>
              <p>
                ZINCRBY không idempotent. Cách 4 ghi <b>giá trị tuyệt đối</b> lấy từ Postgres (<code>UPDATE … RETURNING</code>) bằng ZADD: gửi bao nhiêu
                lần cũng ra cùng một kết quả.
              </p>
            </>
          ),
          code: 'leaderboard:@zIncr',
          log: [log.warn('ZINCRBY → timeout (reply mất) → retry → +240'), log.warn('Postgres 4330 ≠ Redis 4450')],
        },
        (s) => {
          s.phone.rows = phoneRows('swap');
          cmd(s, 'Redis và Postgres lệch nhau', ['ZINCRBY leaderboard 120 p:812  → (timeout, reply mất)', 'ZINCRBY leaderboard 120 p:812  → "4450"   ← retry', 'Postgres: SELECT score FROM players WHERE id = 812 → 4330'], 'danger');
        },
      );
    }
    /* Redis mất dữ liệu */
    if (loss) {
      step(
        {
          title: 'Sự cố: Redis restart, không bật persistence',
          note: (
            <>
              <p>
                Redis bị OOM-kill và khởi động lại. Không bật AOF/RDB (hoặc file snapshot đã cũ): ZSET <code>{key}</code> <b>trống rỗng</b>.
              </p>
              <p>
                {plus
                  ? 'Code cách 4 thấy ZREVRANGE trả rỗng / ZREVRANK lỗi: top 100 chuyển sang đọc từ index Postgres (0,4 ms, vẫn giữ index cho mục đích này), hạng của tôi hiện "đang cập nhật". Màn hình không vỡ.'
                  : 'Code cách 3 trả về danh sách rỗng, ZREVRANK trả nil: app hiện "Bạn chưa có hạng" cho mọi người. Không có kế hoạch rebuild: phải ai đó viết script lúc 2 giờ sáng.'}
              </p>
            </>
          ),
          code: plus ? 'leaderboard:@pFallback' : 'leaderboard:@zRank',
          log: [log.warn(`redis: restart · ZCARD ${key} → 0`), plus ? log.ok('fallback: top 100 từ Postgres index, rank = "đang cập nhật"') : log.warn('ZREVRANK → (nil) cho mọi người')],
        },
        (s) => {
          s.zset.caption = 'TRỐNG sau restart (ZCARD = 0)';
          s.zset.tone = 'danger';
          s.phone.rows = plus ? phoneRows('ok') : [];
          s.phone.me = plus ? 'Minh · hạng: đang cập nhật…' : 'Minh · bạn chưa có hạng';
          s.phone.meTone = plus ? 'dns' : 'danger';
          s.phone.foot = plus ? 'top 100 lấy từ Postgres (dự phòng)' : 'bảng xếp hạng trống!';
          s.phone.footTone = plus ? 'dns' : 'danger';
          if (plus) {
            s.idx.frac = 100 / N;
            s.idx.caption = 'dự phòng: top 100 từ index · 0,4 ms';
          }
          s.verdict = plus ? { text: 'đang rebuild, màn hình vẫn chạy', tone: 'dns' } : { text: 'bảng xếp hạng trống ✗', tone: 'danger' };
          cmd(s, 'Sau restart', [`ZCARD ${key}  → (integer) 0`, `ZREVRANK ${key} p:812  → (nil)`, 'INFO persistence → aof_enabled:0, rdb_last_save_time: 6 giờ trước'], 'danger');
        },
      );
      if (plus) {
        const batches = Math.ceil(N / 10000);
        const secs = Math.max(1, Math.round(batches * 0.15));
        step(
          {
            title: `Rebuild: ${nf(batches)} lô × 10.000 dòng vào key tạm`,
            note: (
              <>
                <p>
                  Job rebuild quét Postgres theo <b>keyset pagination</b> (<code>WHERE id &gt; $last ORDER BY id LIMIT 10000</code>, không OFFSET vì OFFSET
                  càng về sau càng chậm), gửi ZADD theo <b>pipeline</b> vào <code>lb:s12:tmp</code>. {nf(batches)} lô, khoảng {secs} giây.
                </p>
                <p>
                  Trong lúc đó vẫn có người chơi xong trận: đường ghi <b>ghi kép</b> vào cả <code>lb:s12:tmp</code>. Nhờ <code>GT</code>, bản chụp cũ từ
                  lô rebuild không ghi đè được điểm mới hơn, dù thứ tự tới là gì.
                </p>
              </>
            ),
            code: 'leaderboard:@pRebuild,@pDual',
            log: [log.app(`rebuild: ${nf(batches)} lô, pipeline ZADD GT → lb:s12:tmp`), log.app('ghi mới: ZADD GT vào cả lb:s12 và lb:s12:tmp')],
          },
          (s) => {
            s.heap.frac = 1;
            s.heap.caption = `quét theo id, lô 10.000 · ~${secs} s`;
            s.zset.caption = 'lb:s12:tmp đang được nạp…';
            s.zset.frac = 0.6;
            s.zset.tone = 'dns';
            cmd(s, 'Rebuild', ['SELECT id, score, updated_at FROM players WHERE id > $1 ORDER BY id LIMIT 10000;', 'pipeline: ZADD lb:s12:tmp GT <điểm ghép> p:<id>   × 10.000', `... lô ${Math.round(batches * 0.6)}/${batches}`], 'dns');
          },
        );
        step(
          {
            title: 'RENAME lb:s12:tmp lb:s12: đổi một phát',
            note: (
              <>
                <p>
                  Nạp xong, <code>RENAME</code> key tạm thành key thật. RENAME là một lệnh nguyên tử: người đọc thấy hoặc bảng trống, hoặc bảng đầy đủ,
                  không bao giờ thấy bảng mới nạp một nửa (hạng của mọi người sẽ sai lệch lung tung).
                </p>
                <p>
                  Phòng bệnh hơn chữa: bật <code>appendonly yes</code> để restart không mất dữ liệu, nhưng vẫn giữ job rebuild. Redis là bản sao, luôn
                  phải tái tạo được từ nguồn sự thật.
                </p>
              </>
            ),
            code: rd('RENAME lb:s12:tmp', 'INFO persistence'),
            log: log.ok('RENAME lb:s12:tmp lb:s12 → bảng đầy đủ, tắt fallback'),
          },
          (s) => {
            s.zset.frac = 0;
            s.zset.caption = `${nf(N)} thành viên, đã khôi phục`;
            s.zset.tone = 'dns';
            s.phone.me = meLine;
            s.phone.meTone = 'app';
            s.phone.foot = 'top 100 từ Redis (cache 1 s)';
            s.phone.footTone = 'ok';
            s.verdict = { text: 'khôi phục xong, không ai thấy bảng dở ✓', tone: 'ok' };
            cmd(s, 'Đổi tên nguyên tử', ['RENAME lb:s12:tmp lb:s12   → OK', `ZCARD lb:s12              → ${N}`, 'CONFIG SET appendonly yes   → phòng lần sau'], 'ok');
          },
        );
      }
    } else {
      step(
        {
          title: 'Nếu Redis mất dữ liệu thì sao?',
          note: plus ? (
            <p>
              Cách 4 đã chuẩn bị: top 100 rơi về index Postgres, hạng hiện "đang cập nhật", job rebuild nạp lại vào key tạm theo lô rồi{' '}
              <code>RENAME</code>. Bật toggle "Redis restart mất dữ liệu" để xem từng bước.
            </p>
          ) : (
            <p>
              Cách 3 không có kế hoạch: Redis restart mà không bật AOF là bảng xếp hạng trống, mọi người "chưa có hạng". Bật toggle "Redis restart mất
              dữ liệu" để xem, rồi so với cách 4.
            </p>
          ),
          code: rd('CONFIG GET appendonly', 'INFO persistence'),
          log: log.app('Redis là bản sao: phải luôn rebuild được từ Postgres'),
        },
        (s) => {
          cmd(s, 'Kiểm tra persistence', ['CONFIG GET appendonly   → "no"   ← restart là mất hết', 'INFO persistence        → rdb_last_save_time ...'], plus ? 'dns' : 'danger');
        },
      );
    }
  }

  /* SQL + Redis mất dữ liệu: không ảnh hưởng */
  if (!isZ && loss) {
    step(
      {
        title: 'Redis restart? Cách này không dùng Redis',
        note: (
          <p>
            Cách {strat === 'scan' ? '1' : '2'} chỉ dùng Postgres nên Redis mất dữ liệu không ảnh hưởng gì. Đó là điểm cộng của sự đơn giản: ít thành
            phần, ít kiểu hỏng. Nhưng {pgNeed > CORES ? 'database thì vẫn đang quá tải.' : 'ở quy mô lớn, database sẽ là nút thắt.'}
          </p>
        ),
        log: log.app('không có Redis → không có sự cố Redis'),
      },
    );
  }

  /* ---------- Còn hỏng ở đâu ---------- */
  const still: Record<Strat, ReactNode> = {
    scan: null,
    index: (
      <ul>
        <li>
          Top 100: <b>giải quyết xong</b> (0,4 ms, không phụ thuộc N).
        </li>
        <li>
          Hạng của tôi: vẫn <b>O(hạng)</b>. Ở {nf(N)} người, giờ cao điểm cần {cores(pgNeed)} core.
        </li>
        <li>Mỗi UPDATE thêm chi phí index, Index Only Scan bị Heap Fetches làm chậm.</li>
        <li>Phù hợp: game dưới vài chục nghìn người, hoặc bảng xếp hạng không cần hạng cá nhân realtime.</li>
      </ul>
    ),
    zset: (
      <ul>
        <li>Bằng điểm xếp theo tên member: sai luật "ai đạt trước đứng trên".</li>
        <li>ZINCRBY không idempotent: retry sau timeout cộng hai lần, Redis lệch Postgres.</li>
        <li>Một key "leaderboard" cho mọi mùa: hết mùa phải xoá tay 2 triệu phần tử.</li>
        <li>Redis mất dữ liệu: bảng trống, không có rebuild.</li>
        <li>{nf(m.V)} ZREVRANGE/giây cho cùng một danh sách: lãng phí, cache 1 giây là đủ.</li>
      </ul>
    ),
    zsetPlus: (
      <ul>
        <li>Hai nơi lưu trữ: phải giữ đường ghi DB → Redis đúng thứ tự, và có job rebuild được test định kỳ.</li>
        <li>Nếu ghi DB thành công mà ZADD lỗi (Redis down), Redis thiếu điểm đó tới khi rebuild. Có thể đẩy ZADD qua outbox/queue để retry.</li>
        <li>Một ZSET 2 triệu phần tử ~{nf(m.memMB)} MB: ổn. 200 triệu thì cần chia (theo server, theo khu vực): bài toán cấp Middle/Senior.</li>
        <li>Top 100 cũ tối đa 1 giây: phải chấp nhận được về mặt sản phẩm.</li>
      </ul>
    ),
  };
  if (strat !== 'scan') {
    step(
      {
        title: strat === 'zsetPlus' ? 'Cách 4 còn giới hạn gì?' : 'Cách này còn hỏng ở đâu?',
        note: still[strat],
        log: log.app(`giới hạn của ${STRAT_LABEL[strat]}`),
      },
      (s) => {
        s.zset.tone = 'dns';
      },
    );
  }

  /* ---------- So sánh ---------- */
  step(
    {
      title: `So sánh 4 cách ở ${nf(N)} người chơi`,
      note: (
        <p>
          Bảng tính theo đúng số người chơi đang chọn ({nf(N)}) và tải giờ cao điểm {nf(m.V)} lượt xem + {nf(m.U)} lượt ghi mỗi giây. Kéo thanh "Số
          người chơi" xuống 10 nghìn: mọi cách đều ổn. Kéo lên 2 triệu: chỉ ZSET sống sót.
        </p>
      ),
      log: log.app('so sánh: latency, core Postgres, bằng điểm, sự cố Redis'),
    },
    (s) => {
      s.mode = 'compare';
    },
  );
  step(
    {
      title: 'Chọn cách nào, khi nào?',
      note: (
        <>
          <p>
            <b>Dưới ~50.000 người chơi</b>: SQL + index (cách 2) là đủ, ít thành phần nhất. <b>Hàng trăm nghìn tới vài triệu</b>, cần hạng cá nhân
            realtime: Redis ZSET theo kiểu cách 4.
          </p>
          <p>
            Dù chọn gì: Postgres là nguồn sự thật, Redis là bản sao có thể dựng lại; ORDER BY luôn có thứ tự phụ; ghi vào cache bằng giá trị tuyệt đối,
            không bằng phép cộng.
          </p>
        </>
      ),
      log: log.ok('nhỏ → index; lớn + hạng realtime → ZSET; luôn rebuild được'),
    },
    (s) => {
      s.mode = 'choose';
    },
  );
  step(
    {
      title: 'Tổng kết',
      note: (
        <p>
          Hai câu hỏi nghe giống nhau nhưng khác hẳn: "top 100" chỉ cần đầu danh sách đã sắp xếp (index là đủ), còn "tôi đứng thứ mấy" cần đếm nhanh
          vị trí (cần cấu trúc lưu sẵn số đếm như skiplist của ZSET). Thử đổi <b>Cách làm</b>, kéo <b>Số người chơi</b>, và bật{' '}
          <b>Redis restart mất dữ liệu</b>.
        </p>
      ),
      log: log.ok('top-N: index · rank: ZSET · luôn có kế hoạch rebuild'),
    },
    (s) => {
      s.mode = 'run';
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function BarView({ b, y }: { b: Bar; y: number }) {
  const X = 292;
  const W = 306;
  const fill = b.frac > 0 ? Math.max(3, Math.min(1, b.frac) * W) : 0;
  return (
    <g>
      <text x={X} y={y} fontSize={13.5} style={{ fill: b.exists ? 'var(--text)' : 'var(--muted)' }}>
        {b.label}
      </text>
      <g className={`tone-${b.tone}`}>
        <rect
          x={X}
          y={y + 7}
          width={W}
          height={18}
          rx={4}
          style={{ fill: b.exists ? 'var(--tone-bg)' : 'none', stroke: b.exists ? 'var(--tone)' : 'var(--line-2)', strokeDasharray: b.exists ? undefined : '5 4' }}
        />
        {fill > 0 && <rect x={X} y={y + 7} width={fill} height={18} rx={4} style={{ fill: 'var(--tone)', opacity: 0.75 }} />}
        {b.path > 0 &&
          Array.from({ length: Math.min(b.path, 24) }).map((_, i, arr) => (
            <circle key={i} cx={X + 8 + (i * (W - 16)) / Math.max(1, arr.length - 1)} cy={y + 16} r={3.2} style={{ fill: 'var(--tone)' }} />
          ))}
      </g>
      <text x={X} y={y + 42} fontSize={12.5} style={{ fill: 'var(--muted)' }}>
        {b.caption}
      </text>
    </g>
  );
}

function Gauge({ label, val, max, y, tone }: { label: string; val: number; max: number; y: number; tone: Tone }) {
  const W = 290;
  const w = Math.max(3, Math.min(1, val / max) * W);
  return (
    <div style={{ marginTop: y }}>
      <div style={{ fontSize: 14 }}>{label}</div>
      <div style={{ height: 12, borderRadius: 6, border: '1px solid var(--line-2)', width: W, overflow: 'hidden', marginTop: 2 }}>
        <div style={{ width: w, height: '100%', background: `var(--c-${tone})` }} />
      </div>
    </div>
  );
}

function CompareTable({ N }: { N: number }) {
  const m = model(N);
  const over = (c: number) => (c > CORES ? 'danger' : 'ok');
  const rows: { name: string; tone: Tone; cells: string[]; pgTone: Tone }[] = [
    { name: '1. Quét bảng', tone: 'danger', cells: [ms(m.scanTop), ms(m.scanRank), `${cores(m.pg.scan)} core`, 'không ổn định', 'không liên quan', 'thấp'], pgTone: over(m.pg.scan) },
    { name: '2. Index score', tone: 'net', cells: [ms(m.idxTop), `0,3 → ${ms(m.idxRankMe)} (tăng theo hạng)`, `${cores(m.pg.index)} core`, '✓ thứ tự phụ', 'không liên quan', 'thấp'], pgTone: over(m.pg.index) },
    { name: '3. Redis ZSET', tone: 'dns', cells: [ms(m.zTop), `${ms(m.zRank)} mọi hạng`, `${cores(m.pg.zset)} core · Redis ${Math.max(1, Math.round(m.redis.zset))}%`, '✗ theo tên member', '✗ bảng trống', 'vừa'], pgTone: over(m.pg.zset) },
    { name: '4. ZSET đầy đủ', tone: 'ok', cells: ['~0 (cache 1 s)', `${ms(m.zRank)} mọi hạng`, `${cores(m.pg.zsetPlus)} core · Redis ${Math.max(1, Math.round(m.redis.zsetPlus))}%`, '✓ điểm ghép', '✓ fallback + rebuild', 'cao hơn'], pgTone: over(m.pg.zsetPlus) },
  ];
  const head = ['Cách', 'Top 100', 'Hạng của tôi', `Postgres cần (có ${CORES})`, 'Bằng điểm', 'Redis mất dữ liệu', 'Phức tạp'];
  return (
    <Html x={16} y={12} w={928} h={420}>
      <div className="minitable tone-muted" style={{ height: '100%' }}>
        <div className="minitable-title">
          {nf(N)} người chơi · giờ cao điểm {nf(m.V)} lượt xem/s + {nf(m.U)} lượt ghi/s
        </div>
        <table style={{ fontFamily: 'var(--hand)', fontSize: 15 }}>
          <thead>
            <tr>
              {head.map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.name}>
                <td style={{ padding: '24px 8px', color: `var(--c-${r.tone})`, fontWeight: 700 }}>{r.name}</td>
                {r.cells.map((c, j) => (
                  <td key={j} style={{ padding: '24px 8px', color: j === 2 ? `var(--c-${r.pgTone})` : undefined, fontWeight: j === 2 ? 700 : 400 }}>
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
    { tone: 'net', title: 'Game nhỏ (< 50.000 người)', lines: ['SQL + index (score DESC, …)', 'COUNT(*) cho hạng vẫn rẻ', 'ít thành phần, ít sự cố'] },
    { tone: 'dns', title: 'Triệu người, hạng realtime', lines: ['Redis ZSET: rank O(log N)', 'điểm ghép, ZADD GT tuyệt đối', 'key theo mùa + EXPIREAT'] },
    { tone: 'ok', title: 'Luôn luôn', lines: ['Postgres là nguồn sự thật', 'Redis rebuild được (key tạm + RENAME)', 'cache top-100 1 giây'] },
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
          'Seq Scan ~0,1 µs/dòng: 2 triệu dòng ≈ 200–250 ms CPU mỗi câu. Nhân với số lượt xem mỗi giây trước khi deploy.',
          'B-tree tìm vị trí O(log N) nhưng ĐẾM vị trí là O(hạng): index không cho "hạng của tôi" nhanh.',
          'ZSET: ZREVRANK ~21 bước cho 2 triệu phần tử · ~100 byte/phần tử → 2 triệu ≈ 200 MB RAM.',
          'Double chính xác tới 2⁵³ ≈ 9 × 10¹⁵: score × 10¹⁰ + thời gian vẫn vừa.',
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
  const strat = (inputs.strategy as Strat) ?? 'scan';
  const nK = Math.min(2000, Math.max(10, Number(inputs.players) || 2000));
  const N = nK * 1000;
  const m = model(N);

  const bottom = (
    <>
      <Pill x={16} y={448} text={STRAT_LABEL[strat]} tone="app" solid />
      <Pill x={16 + STRAT_LABEL[strat].length * 6.7 + 24} y={448} text={`${nf(N)} người chơi`} tone="muted" />
      <Pill x={16} y={484} text={`${nf(m.V)} lượt xem/s`} tone="muted" />
      <Pill x={16 + `${nf(m.V)} lượt xem/s`.length * 6.7 + 24} y={484} text={`${nf(m.U)} lượt ghi/s`} tone="muted" />
      {s.verdict && <Pill x={944 - (s.verdict.text.length * 6.7 + 14)} y={484} text={s.verdict.text} tone={s.verdict.tone} solid />}
    </>
  );
  if (s.mode === 'compare' || s.mode === 'choose') {
    return (
      <Stage label="So sánh các cách làm bảng xếp hạng">
        {s.mode === 'compare' ? <CompareTable N={N} /> : <ChooseCards />}
        {bottom}
      </Stage>
    );
  }

  const pgTone: Tone = s.load.pg > CORES ? 'danger' : s.load.pg > CORES * 0.6 ? 'dns' : 'ok';
  return (
    <Stage label="Bảng xếp hạng game">
      {/* Điện thoại */}
      <Html x={12} y={8} w={252} h={244}>
        <div className="minitable tone-app" style={{ height: '100%' }}>
          <div className="minitable-title">🏆 Mùa 12 · Top 100</div>
          <div style={{ padding: '2px 10px', fontSize: 14.5, lineHeight: 1.5 }}>
            {s.phone.rows.length === 0 ? (
              <div style={{ color: 'var(--c-danger)', padding: '30px 0', textAlign: 'center' }}>(danh sách trống)</div>
            ) : (
              s.phone.rows.map((r) => (
                <div key={r.name} style={{ display: 'flex', gap: 8, color: r.tone ? `var(--c-${r.tone})` : undefined }}>
                  <span style={{ width: 28, color: 'var(--muted)' }}>{r.r}</span>
                  <span style={{ flex: 1 }}>{r.name}</span>
                  <span style={{ fontFamily: 'var(--mono)', fontSize: 12.5 }}>{r.score}</span>
                </div>
              ))
            )}
            {s.phone.rows.length > 0 && <div style={{ color: 'var(--muted)' }}>…</div>}
            <div style={{ borderTop: '1px dashed var(--line-2)', marginTop: 4, paddingTop: 4, color: `var(--c-${s.phone.meTone})` }}>{s.phone.me}</div>
            <div style={{ fontSize: 13, color: `var(--c-${s.phone.footTone})` }}>{s.phone.foot}</div>
          </div>
        </div>
      </Html>

      {/* Dữ liệu bị chạm vào */}
      <Box x={278} y={8} w={336} h={244} title="Dữ liệu bị đọc mỗi lần" tone="muted">
        <g />
      </Box>
      <BarView b={s.heap} y={66} />
      <BarView b={s.idx} y={128} />
      <BarView b={s.zset} y={190} />

      {/* Chi phí */}
      <Html x={628} y={8} w={316} h={128}>
        <MiniTable
          title="Chi phí mỗi thao tác"
          head={['thao tác', 'latency', 'đọc']}
          rows={[
            ['Top 100', s.cost.top, s.cost.topRows],
            ['Hạng tôi', s.cost.rank, s.cost.rankRows],
            ['Ghi điểm', s.cost.upd, '1'],
          ]}
          tone="net"
        />
      </Html>
      <Html x={628} y={142} w={316} h={110}>
        <div className={`minitable tone-${s.load.on ? pgTone : 'muted'}`} style={{ height: '100%' }}>
          <div className="minitable-title">Giờ cao điểm</div>
          <div style={{ padding: '2px 10px' }}>
            {s.load.on ? (
              <>
                <Gauge label={`Postgres cần ≈ ${cores(s.load.pg)} core / có ${CORES}`} val={s.load.pg} max={CORES} y={0} tone={pgTone} />
                {s.load.redis !== null ? (
                  <Gauge label={`Redis ≈ ${Math.max(1, Math.round(s.load.redis))}% một core`} val={s.load.redis} max={100} y={4} tone="dns" />
                ) : (
                  <div style={{ fontSize: 13.5, color: 'var(--muted)', marginTop: 6 }}>Redis: không dùng</div>
                )}
              </>
            ) : (
              <div style={{ fontSize: 14, color: 'var(--muted)', marginTop: 6 }}>
                {nf(m.V)} lượt xem/s · {nf(m.U)} lượt ghi/s
                <br />
                (chưa tính tải)
              </div>
            )}
          </div>
        </div>
      </Html>

      {/* Lệnh đang chạy */}
      <Html x={12} y={262} w={932} h={172}>
        <div className={`minitable tone-${s.cmd.tone}`} style={{ height: '100%' }}>
          <div className="minitable-title">{s.cmd.title}</div>
          <div style={{ padding: '4px 10px', fontFamily: 'var(--mono)', fontSize: 12, lineHeight: 1.6, whiteSpace: 'pre' }}>
            {s.cmd.lines.map((l, i) => (
              <div key={i}>{l}</div>
            ))}
          </div>
        </div>
      </Html>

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
        Game mobile, 2.000.000 người chơi trong một mùa. Màn hình bảng xếp hạng cần <b>top 100</b> và <b>hạng của tôi</b>. Giờ cao điểm: ~2.000 lượt
        mở bảng xếp hạng/giây, ~3.000 lượt cộng điểm/giây. Hạ tầng của junior: 3 instance API, 1 Postgres 8 core, 1 Redis.
      </p>
      <p>
        Đơn giản hoá trong mô phỏng: chi phí CPU ước lượng cho bảng hẹp nằm trọn trong RAM (Seq Scan ~0,1 µs/dòng, đếm index ~0,08 µs/mục), tải tỉ lệ
        với số người chơi. Con số thật phụ thuộc phần cứng, nhưng <b>hình dạng</b> (tỉ lệ với N, với hạng, hay log N) thì không.
      </p>

      <h2>Vì sao code ngây thơ hỏng</h2>
      <ul>
        <li>
          <code>ORDER BY score DESC LIMIT 100</code> không có index: Seq Scan cả bảng. Top-N heapsort tiết kiệm bộ nhớ, không tiết kiệm việc đọc.
        </li>
        <li>
          <code>COUNT(*) WHERE score &gt; mine</code>: lại quét cả bảng. Có index thì đỡ, nhưng vẫn phải <b>đếm</b> từng mục phía trên: O(hạng).
        </li>
        <li>Chi phí mỗi request nhân với số request mỗi giây: 450 ms × 2.000 = 900 core. Không có phần cứng nào cứu được.</li>
        <li>Query đọc nặng chạy chung database với đường ghi quan trọng: một màn hình phụ kéo sập tính năng chính.</li>
        <li>ORDER BY không duy nhất: thứ tự bằng điểm thay đổi giữa các lần tải, phân trang OFFSET bị lặp/mất người.</li>
      </ul>

      <h2>Các cách giải</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Đúng</th>
            <th>Top 100</th>
            <th>Hạng của tôi</th>
            <th>Độ phức tạp</th>
            <th>Khi nào dùng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>1. Quét bảng</td>
            <td>đúng, thứ tự bằng điểm không ổn định</td>
            <td>O(N)</td>
            <td>O(N)</td>
            <td>thấp</td>
            <td>vài nghìn người, công cụ nội bộ</td>
          </tr>
          <tr>
            <td>2. Index (score DESC, updated_at, id)</td>
            <td>✓</td>
            <td>O(log N + 100)</td>
            <td>O(hạng)</td>
            <td>thấp</td>
            <td>dưới ~50.000 người, hoặc chỉ cần top-N</td>
          </tr>
          <tr>
            <td>3. Redis ZSET cơ bản</td>
            <td>sai thứ tự bằng điểm, ZINCRBY retry lệch</td>
            <td>O(log N + 100)</td>
            <td>O(log N)</td>
            <td>vừa</td>
            <td>prototype</td>
          </tr>
          <tr>
            <td>4. ZSET + điểm ghép + mùa + cache 1 s + rebuild</td>
            <td>✓</td>
            <td>~0 (cache)</td>
            <td>O(log N)</td>
            <td>cao hơn</td>
            <td>hàng trăm nghìn tới vài chục triệu người</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Quên thứ tự phụ trong ORDER BY: bằng điểm nhảy lung tung, phân trang lặp người.</li>
        <li>
          Dùng <code>OFFSET</code> lớn để phân trang hoặc rebuild: <code>OFFSET 1.000.000</code> vẫn phải đọc qua 1 triệu dòng. Dùng keyset (
          <code>WHERE id &gt; $last</code>).
        </li>
        <li>Ghi Redis trước, DB sau: DB lỗi thì bảng xếp hạng có điểm ma.</li>
        <li>ZINCRBY khi có retry: cộng hai lần. Ghi giá trị tuyệt đối với ZADD (GT nếu điểm chỉ tăng).</li>
        <li>
          Quên ZREVRANK đếm từ 0, hoặc dùng ZRANK (tăng dần) thay cho ZREVRANK: người đứng đầu thấy mình hạng 2.000.000.
        </li>
        <li>
          <code>DEL</code> một ZSET 2 triệu phần tử trên thread chính: Redis đứng vài trăm ms. Dùng <code>UNLINK</code> hoặc để <code>EXPIREAT</code>.
        </li>
        <li>Không bật AOF và không có job rebuild: Redis restart là mất bảng xếp hạng.</li>
        <li>Điểm ghép vượt 2⁵³: double mất chính xác, hai người khác điểm thành "bằng nhau".</li>
      </ul>

      <h2>Kiểm tra bằng tay</h2>
      <pre>
        <code>{`-- Postgres: tạo 2 triệu người chơi (xem tab Code: schema.sql) rồi so EXPLAIN
\\timing on
EXPLAIN (ANALYZE, BUFFERS) SELECT id, name, score FROM players ORDER BY score DESC LIMIT 100;
CREATE INDEX CONCURRENTLY players_rank_idx ON players (score DESC, updated_at, id);
EXPLAIN (ANALYZE, BUFFERS) SELECT COUNT(*) + 1 FROM players WHERE score > 4210;   -- để ý Heap Fetches
SELECT relname, n_tup_hot_upd, n_tup_upd FROM pg_stat_user_tables WHERE relname = 'players';

# Redis: nạp 2 triệu phần tử bằng pipeline rồi đo
psql -Atc "SELECT 'ZADD lb:test ' || score || ' p:' || id FROM players" | redis-cli --pipe
redis-cli ZCARD lb:test
redis-cli MEMORY USAGE lb:test
redis-cli ZREVRANK lb:test p:812
redis-cli --latency-history -i 5

# Tải: 200 kết nối, 30 giây vào API bảng xếp hạng
hey -z 30s -c 200 http://localhost:8080/leaderboard?me=812
k6 run -e URL=http://localhost:8080/leaderboard lb.js     # so p95 giữa các cách`}</code>
      </pre>
      <p>
        Thử thêm: chạy song song một script UPDATE 3.000 dòng/giây (<code>pgbench -f update.sql -R 3000</code>) trong lúc bắn tải đọc, và xem p99 của
        UPDATE thay đổi thế nào giữa cách 1 và cách 4.
      </p>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>Vì sao có index trên score rồi mà "hạng của tôi" vẫn chậm với người chơi ở giữa bảng?</li>
        <li>Redis tính ZREVRANK trong O(log N) bằng cách nào? Skiplist lưu thêm gì?</li>
        <li>Hai người bằng điểm, ai đạt trước đứng trên: làm sao với SQL? Với ZSET?</li>
        <li>Vì sao không nên dùng ZINCRBY khi đường ghi có retry? Thay bằng gì?</li>
        <li>Redis mất dữ liệu lúc giờ cao điểm: hệ thống của bạn hiển thị gì, và khôi phục thế nào mà người dùng không thấy bảng dở dang?</li>
        <li>Bảng xếp hạng theo mùa: tạo, hết hạn và xoá key thế nào để không chặn Redis?</li>
      </ol>

      <h2>Bài tập tự làm</h2>
      <ol>
        <li>Tạo bảng 2 triệu người chơi, viết API <code>GET /leaderboard?me=</code> theo cách 1. Đo p95 bằng hey ở 50 kết nối.</li>
        <li>Thêm index, đo lại. Viết bảng: hạng của người #10, #10.000, #1.000.000 mất bao lâu.</li>
        <li>Chuyển sang Redis ZSET: script nạp ban đầu, đường ghi UPDATE … RETURNING + ZADD GT, đọc ZREVRANGE + ZREVRANK.</li>
        <li>Cài điểm ghép và viết test: hai người bằng điểm, người đạt trước phải đứng trên.</li>
        <li>
          Viết job rebuild (keyset, pipeline, key tạm, RENAME). Thử: <code>redis-cli FLUSHALL</code> giữa lúc bắn tải, xác nhận API không trả 500 và
          bảng tự khôi phục.
        </li>
        <li>Nâng cao: thêm bảng xếp hạng theo tuần bằng key <code>lb:w48</code> và gộp nhiều tuần bằng <code>ZUNIONSTORE</code>.</li>
      </ol>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/database/indexing">Index</a>, <a href="/courses/database/btree">B-tree</a> và{' '}
          <a href="/courses/database/query-planner">Query planner</a>: đọc EXPLAIN, vì sao Seq Scan.
        </li>
        <li>
          <a href="/courses/database/window-functions">Window functions</a>: RANK() hay cho báo cáo, không cho request realtime.
        </li>
        <li>
          <a href="/courses/scalability-reliability/redis-cache">Redis cache</a> và <a href="/courses/distributed-systems/cache-aside">Cache-aside</a>:
          Redis là bản sao, Postgres là nguồn sự thật.
        </li>
        <li>
          <a href="/courses/database/mvcc">MVCC</a>: vì sao UPDATE liên tục làm Index Only Scan phải đọc bảng.
        </li>
        <li>
          <a href="/courses/database/connection-pool">Connection pool</a>: query chậm làm cạn pool, kéo theo cả đường ghi.
        </li>
        <li>
          <a href="/courses/capstone/like-counter">Bộ đếm like</a>: một bài thực chiến khác về ghi nhiều vào Redis và đồng bộ về Postgres.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'leaderboard',
  section: 'capstone',
  order: 914,
  level: 'Middle',
  title: 'Bảng xếp hạng game realtime: top 100 và hạng của tôi',
  short: 'ORDER BY LIMIT, index, Redis sorted set và hạng của người thứ 2 triệu',
  summary:
    'So sánh quét bảng, index và Redis ZSET; tính hạng của một người, xử lý điểm bằng nhau, bảng theo mùa và cache top-N.',
  code: [
    { name: 'leaderboard', lang: 'go', source: '', variants: LB, caption: '4 phiên bản: quét bảng → index → ZSET → ZSET đầy đủ' },
    { name: 'schema.sql', lang: 'sql', source: SQL, caption: 'Bảng players, EXPLAIN của từng cách, rebuild, pg_stat_statements' },
    { name: 'redis.txt', lang: 'shell', source: REDIS, caption: 'Lệnh redis-cli: ZADD, ZREVRANGE, ZREVRANK, điểm ghép, RENAME' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Cách làm',
      type: 'select',
      options: [
        { value: 'scan', label: '1. Ngây thơ: ORDER BY + COUNT(*), không index' },
        { value: 'index', label: '2. Index (score DESC, updated_at, id)' },
        { value: 'zset', label: '3. Redis ZSET cơ bản' },
        { value: 'zsetPlus', label: '4. ZSET: điểm ghép, mùa, cache 1 s, rebuild' },
      ],
    },
    { key: 'players', label: 'Số người chơi (nghìn)', type: 'range', min: 10, max: 2000, step: 10, hint: 'Tải giờ cao điểm tỉ lệ theo số người chơi' },
    { key: 'redisLoss', label: 'Redis restart mất dữ liệu', type: 'toggle', hint: 'Redis không bật AOF, khởi động lại với ZSET trống' },
  ],
  defaults: { strategy: 'scan', players: 2000, redisLoss: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Màn hình người chơi' },
    { tone: 'kernel', label: 'Postgres: bảng players' },
    { tone: 'net', label: 'Index B-tree' },
    { tone: 'dns', label: 'Redis ZSET' },
    { tone: 'ok', label: 'Nhanh, đủ tải' },
    { tone: 'danger', label: 'Quá tải, sai thứ tự, mất dữ liệu' },
  ],
};

export default lesson;
