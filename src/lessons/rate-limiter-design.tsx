import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Packet, Pill, Stage, Wire, textWidth, type PacketLayer } from '../viz/primitives';

/* ---------------- Code hiển thị ---------------- */



const LUA = `-- limiter.lua: chạy NGUYÊN TỬ trong Redis (EVALSHA), mọi gateway dùng chung
-- KEYS[1] = "rl:{api_key}"   ({...} là hash tag: mọi key của 1 client cùng slot)
-- ARGV = limit, window_ms, request_id
local limit, win = tonumber(ARGV[1]), tonumber(ARGV[2])
local t = redis.call("TIME")                  -- đồng hồ của Redis, không tin gateway
local now = t[1] * 1000 + math.floor(t[2] / 1000)

-- (A) Fixed window: 1 counter cho mỗi cửa sổ
local function fixed()
  local k = KEYS[1] .. ":" .. math.floor(now / win)
  local n = redis.call("INCR", k)
  if n == 1 then redis.call("PEXPIRE", k, win) end
  return { n <= limit and 1 or 0, math.max(0, limit - n), win - now % win }
end

-- (B) Sliding log: mỗi request 1 phần tử ZSET (chính xác, tốn RAM)
local function sliding_log()
  redis.call("ZREMRANGEBYSCORE", KEYS[1], 0, now - win)  -- bỏ cái đã quá hạn
  local n = redis.call("ZCARD", KEYS[1])
  if n >= limit then return { 0, 0, win } end            -- reset: cận trên
  redis.call("ZADD", KEYS[1], now, now .. ":" .. ARGV[3])
  redis.call("PEXPIRE", KEYS[1], win)
  return { 1, limit - n - 1, win }
end

-- (C) Sliding window counter: 2 counter + nội suy
local function sliding_counter()
  local cur = math.floor(now / win)
  local kc, kp = KEYS[1] .. ":" .. cur, KEYS[1] .. ":" .. (cur - 1)
  local c = tonumber(redis.call("GET", kc) or "0")
  local p = tonumber(redis.call("GET", kp) or "0")
  local est = p * (1 - (now % win) / win) + c   -- phần cửa sổ trước còn "lọt" vào
  if est + 1 > limit then return { 0, 0, win - now % win } end
  redis.call("INCR", kc)
  redis.call("PEXPIRE", kc, 2 * win)            -- giữ thêm 1 cửa sổ để làm "prev"
  return { 1, math.floor(limit - est - 1), win - now % win }
end

-- (D) Token bucket: {tokens, ts} trong 1 hash, nạp lại theo thời gian
local function token_bucket()
  local rate = limit / win                      -- token mỗi ms
  local b = redis.call("HMGET", KEYS[1], "tokens", "ts")
  local tokens = tonumber(b[1]) or limit
  tokens = math.min(limit, tokens + (now - (tonumber(b[2]) or now)) * rate)
  local ok = tokens >= 1
  if ok then tokens = tokens - 1 end
  redis.call("HSET", KEYS[1], "tokens", tokens, "ts", now)
  redis.call("PEXPIRE", KEYS[1], win)
  return { ok and 1 or 0, math.floor(tokens), math.ceil(math.max(0, 1 - tokens) / rate) }
end

-- thực tế: mỗi thuật toán là 1 script riêng, nạp 1 lần bằng SCRIPT LOAD
return sliding_counter()
`;

const EST: CodeFile['variants'] = {
  go: {
    file: 'estimate.go',
    source: `// estimate.go: ước lượng cho rate limiter dùng chung của API gateway
package main

import "fmt"

func main() {
	const gateways = 40                       // số node gateway (gộp mọi region) «load»
	const peakRPS = 400_000                   // request/s toàn hệ thống lúc cao điểm «load»
	perGateway := peakRPS / gateways          // ≈ 10,000 req/s mỗi node «load»
	redisOps := peakRPS * 1                   // mỗi request = 1 lần EVALSHA «load»
	const opsPerShard = 80_000                // script ngắn: ~80k/s/shard (để dư) «load»
	shards := float64(redisOps) / opsPerShard // ≈ 5 shard primary (+ replica) «load»

	const activeKeys = 10_000_000             // api_key + user + IP hoạt động mỗi phút «mem»
	const counterBytes = 2 * 64               // 2 counter (cửa sổ này + trước) ~64 B «mem»
	memCounter := activeKeys * counterBytes   // ≈ 1.3 GB: nhỏ «mem»
	const limit = 100                         // luật phổ biến: 100 request/phút «mem»
	logBytes := limit * 40                    // sliding log: 1 phần tử ZSET ~40 B «mem»
	memLog := activeKeys * logBytes           // ≈ 40 GB (trường hợp xấu): đắt ~30 lần «mem»

	const budgetMs = 2                        // limiter được thêm tối đa ~2 ms p99 «latency»
	const redisRTTMs = 0.5                    // gateway và Redis cùng AZ «latency»
	const redisTimeoutMs = 5                  // quá 5 ms coi như Redis lỗi «latency»
	fmt.Println(perGateway, shards, memCounter, memLog, budgetMs, redisRTTMs, redisTimeoutMs)
}
`,
  },
  node: {
    file: 'estimate.ts',
    source: `// estimate.ts: ước lượng cho rate limiter dùng chung của API gateway
const gateways = 40;                        // số node gateway (gộp mọi region) «load»
const peakRps = 400_000;                    // request/s toàn hệ thống lúc cao điểm «load»
const perGateway = peakRps / gateways;      // ≈ 10,000 req/s mỗi node «load»
const redisOps = peakRps * 1;               // mỗi request = 1 lần EVALSHA «load»
const opsPerShard = 80_000;                 // script ngắn: ~80k/s/shard (để dư) «load»
const shards = redisOps / opsPerShard;      // ≈ 5 shard primary (+ replica) «load»

const activeKeys = 10_000_000;              // api_key + user + IP hoạt động mỗi phút «mem»
const counterBytes = 2 * 64;                // 2 counter (cửa sổ này + trước) ~64 B «mem»
const memCounter = activeKeys * counterBytes; // ≈ 1.3 GB: nhỏ «mem»
const limit = 100;                          // luật phổ biến: 100 request/phút «mem»
const logBytes = limit * 40;                // sliding log: 1 phần tử ZSET ~40 B «mem»
const memLog = activeKeys * logBytes;       // ≈ 40 GB (trường hợp xấu): đắt ~30 lần «mem»

const budgetMs = 2;                         // limiter được thêm tối đa ~2 ms p99 «latency»
const redisRttMs = 0.5;                     // gateway và Redis cùng AZ «latency»
const redisTimeoutMs = 5;                   // quá 5 ms coi như Redis lỗi «latency»
console.log({ perGateway, shards, memCounter, memLog, budgetMs, redisRttMs, redisTimeoutMs });
`,
  },
  java: {
    file: 'Estimate.java',
    source: `// Estimate.java: ước lượng cho rate limiter dùng chung của API gateway
public class Estimate {
  public static void main(String[] args) {
    int gateways = 40;                        // số node gateway (gộp mọi region) «load»
    double peakRps = 400_000;                 // request/s toàn hệ thống lúc cao điểm «load»
    double perGateway = peakRps / gateways;   // ≈ 10,000 req/s mỗi node «load»
    double redisOps = peakRps * 1;            // mỗi request = 1 lần EVALSHA «load»
    double opsPerShard = 80_000;              // script ngắn: ~80k/s/shard (để dư) «load»
    double shards = redisOps / opsPerShard;   // ≈ 5 shard primary (+ replica) «load»

    double activeKeys = 10_000_000;           // api_key + user + IP hoạt động mỗi phút «mem»
    int counterBytes = 2 * 64;                // 2 counter (cửa sổ này + trước) ~64 B «mem»
    double memCounter = activeKeys * counterBytes; // ≈ 1.3 GB: nhỏ «mem»
    int limit = 100;                          // luật phổ biến: 100 request/phút «mem»
    int logBytes = limit * 40;                // sliding log: 1 phần tử ZSET ~40 B «mem»
    double memLog = activeKeys * logBytes;    // ≈ 40 GB (trường hợp xấu): đắt ~30 lần «mem»

    double budgetMs = 2;                      // limiter được thêm tối đa ~2 ms p99 «latency»
    double redisRttMs = 0.5;                  // gateway và Redis cùng AZ «latency»
    double redisTimeoutMs = 5;                // quá 5 ms coi như Redis lỗi «latency»
    System.out.printf("%.0f %.1f %.1e %.1e %.1f/%.1f/%.0f%n", perGateway, shards, memCounter, memLog, budgetMs, redisRttMs, redisTimeoutMs);
  }
}
`,
  },
  csharp: {
    file: 'Estimate.cs',
    source: `// Estimate.cs: ước lượng cho rate limiter dùng chung của API gateway
int gateways = 40;                          // số node gateway (gộp mọi region) «load»
double peakRps = 400_000;                   // request/s toàn hệ thống lúc cao điểm «load»
double perGateway = peakRps / gateways;     // ≈ 10,000 req/s mỗi node «load»
double redisOps = peakRps * 1;              // mỗi request = 1 lần EVALSHA «load»
double opsPerShard = 80_000;                // script ngắn: ~80k/s/shard (để dư) «load»
double shards = redisOps / opsPerShard;     // ≈ 5 shard primary (+ replica) «load»

double activeKeys = 10_000_000;             // api_key + user + IP hoạt động mỗi phút «mem»
int counterBytes = 2 * 64;                  // 2 counter (cửa sổ này + trước) ~64 B «mem»
double memCounter = activeKeys * counterBytes; // ≈ 1.3 GB: nhỏ «mem»
int limit = 100;                            // luật phổ biến: 100 request/phút «mem»
int logBytes = limit * 40;                  // sliding log: 1 phần tử ZSET ~40 B «mem»
double memLog = activeKeys * logBytes;      // ≈ 40 GB (trường hợp xấu): đắt ~30 lần «mem»

double budgetMs = 2;                        // limiter được thêm tối đa ~2 ms p99 «latency»
double redisRttMs = 0.5;                    // gateway và Redis cùng AZ «latency»
double redisTimeoutMs = 5;                  // quá 5 ms coi như Redis lỗi «latency»
Console.WriteLine($"{perGateway:N0} req/s/node, {shards:F1} shard, {memCounter:E1} B vs {memLog:E1} B, {budgetMs}/{redisRttMs}/{redisTimeoutMs} ms");
`,
  },
  rust: {
    file: 'estimate.rs',
    source: `// estimate.rs: ước lượng cho rate limiter dùng chung của API gateway
fn main() {
    let gateways = 40.0;                      // số node gateway (gộp mọi region) «load»
    let peak_rps = 400_000.0;                 // request/s toàn hệ thống lúc cao điểm «load»
    let per_gateway = peak_rps / gateways;    // ≈ 10,000 req/s mỗi node «load»
    let redis_ops = peak_rps * 1.0;           // mỗi request = 1 lần EVALSHA «load»
    let ops_per_shard = 80_000.0;             // script ngắn: ~80k/s/shard (để dư) «load»
    let shards = redis_ops / ops_per_shard;   // ≈ 5 shard primary (+ replica) «load»

    let active_keys = 10_000_000.0;           // api_key + user + IP hoạt động mỗi phút «mem»
    let counter_bytes = 2.0 * 64.0;           // 2 counter (cửa sổ này + trước) ~64 B «mem»
    let mem_counter = active_keys * counter_bytes; // ≈ 1.3 GB: nhỏ «mem»
    let limit = 100.0;                        // luật phổ biến: 100 request/phút «mem»
    let log_bytes = limit * 40.0;             // sliding log: 1 phần tử ZSET ~40 B «mem»
    let mem_log = active_keys * log_bytes;    // ≈ 40 GB (trường hợp xấu): đắt ~30 lần «mem»

    let budget_ms = 2.0;                      // limiter được thêm tối đa ~2 ms p99 «latency»
    let redis_rtt_ms = 0.5;                   // gateway và Redis cùng AZ «latency»
    let redis_timeout_ms = 5.0;               // quá 5 ms coi như Redis lỗi «latency»
    println!("{per_gateway} {shards} {mem_counter:.1e} {mem_log:.1e} {budget_ms}/{redis_rtt_ms}/{redis_timeout_ms}");
}
`,
  },
};

const GW: CodeFile['variants'] = {
  go: {
    file: 'gateway.go',
    source: `// gateway.go: middleware rate limit chạy trong MỖI node API gateway (go-redis)
var limiter = redis.NewScript(limiterLua) // Run(): EVALSHA, tự nạp lại nếu NOSCRIPT

func RateLimit(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { «entry»
		rule := rules.Match(r) // luật cache trong RAM, đổi thì được push «entry,match,deny»
		id := rule.ClientID(r) // IP, user hoặc API key tuỳ rule.By «entry,deny»
		if until, ok := denyCache.Get(id); ok && until.After(time.Now()) { // đã biết đang bị chặn? «deny»
			reject(w, time.Until(until)) «deny»
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Millisecond)
		defer cancel()
		res, err := limiter.Run(ctx, rdb, []string{"rl:{" + id + "}"}, «eval,evalfull»
			rule.Limit, rule.Window.Milliseconds(), requestID(r)).Int64Slice() «evalfull»
		if err != nil { // Redis chậm / chết / breaker mở «catch»
			if rule.Fail == FailClosed { «closed»
				reject(w, time.Second) «closed»
				return
			}
			localFallback(w, r, next, rule, id) // fail open, nhưng có giới hạn «fallback»
			return
		}
		allowed, remaining, resetMs := res[0] == 1, res[1], res[2] «headers»
		w.Header().Set("RateLimit-Limit", strconv.Itoa(rule.Limit)) «headers»
		w.Header().Set("RateLimit-Remaining", strconv.FormatInt(remaining, 10)) «headers»
		w.Header().Set("RateLimit-Reset", strconv.FormatInt((resetMs+999)/1000, 10)) «headers»
		if allowed { «headers»
			next.ServeHTTP(w, r) // đi tiếp tới backend «headers»
			return
		}
		wait := time.Duration(resetMs) * time.Millisecond
		denyCache.Set(id, time.Now().Add(wait)) // khỏi hỏi Redis tới lúc reset «denyset»
		reject(w, wait)
	})
}

func reject(w http.ResponseWriter, wait time.Duration) { «reject»
	w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(wait.Seconds())))) // client nên chờ bao lâu «reject»
	w.WriteHeader(http.StatusTooManyRequests) «reject»
	json.NewEncoder(w).Encode(map[string]string{"error": "rate_limited"}) «reject»
}

// SAI: đọc rồi ghi là 2 lệnh rời nhau → race giữa các gateway
func naiveAllow(ctx context.Context, id string, limit int) bool { «naive»
	n, _ := rdb.Get(ctx, "rl:"+id).Int() // gw1 đọc 4, gw2 cũng đọc 4 «naive»
	if n >= limit { «naive»
		return false
	}
	rdb.Incr(ctx, "rl:"+id) // cả hai INCR → 6 > limit 5 «naiveincr»
	return true
}

// Redis lỗi: mỗi gateway tự giới hạn limit / số gateway (xấp xỉ)
func localFallback(w http.ResponseWriter, r *http.Request, next http.Handler, rule Rule, id string) { «local»
	share := max(1, (rule.Limit+fleet.Size()-1)/fleet.Size()) «local»
	if localBucket(id, share, rule.Window).Allow() { // golang.org/x/time/rate «local»
		next.ServeHTTP(w, r) «local»
		return
	}
	reject(w, rule.Window) «local»
}

// Phương án khác: đếm cục bộ, mỗi 100 ms mới đồng bộ lên Redis «batch»
func syncLoop(ctx context.Context) { «batch»
	for range time.Tick(100 * time.Millisecond) { «batch»
		for id, n := range pending.Drain() { «batch»
			rdb.IncrBy(ctx, fmt.Sprintf("rl:{%s}:%d", id, win()), n) «batch»
		}
	}
}
`,
  },
  node: {
    file: 'gateway.ts',
    source: `// gateway.ts: middleware rate limit chạy trong MỖI node API gateway (express + ioredis)
redis.defineCommand("rateLimit", { numberOfKeys: 1, lua: LIMITER_LUA }); // ioredis tự dùng EVALSHA

export async function rateLimit(req: Request, res: Response, next: NextFunction) { «entry»
  const rule = rules.match(req);                     // luật cache trong RAM, đổi thì được push «entry,match,deny»
  const id = rule.by === "ip" ? req.ip : rule.by === "user" ? req.userId : req.apiKey; «entry,deny»
  const until = denyCache.get(id);                   // đã biết đang bị chặn? «deny»
  if (until > Date.now()) return reject(res, until - Date.now()); «deny»

  let r: [number, number, number];
  try {
    r = await withTimeout(redis.rateLimit("rl:{" + id + "}", «eval,evalfull»
                          rule.limit, rule.windowMs, req.id), 5); «evalfull»
  } catch (err) {                                    // Redis chậm / chết / breaker mở «catch»
    if (rule.fail === "closed") return reject(res, 1000); «closed»
    return localFallback(req, res, next, rule, id);  // fail open, nhưng có giới hạn «fallback»
  }
  const [allowed, remaining, resetMs] = r; «headers»
  res.set("RateLimit-Limit", String(rule.limit)); «headers»
  res.set("RateLimit-Remaining", String(remaining)); «headers»
  res.set("RateLimit-Reset", String(Math.ceil(resetMs / 1000))); «headers»
  if (allowed) return next();                        // đi tiếp tới backend «headers»
  denyCache.set(id, Date.now() + resetMs);           // khỏi hỏi Redis tới lúc reset «denyset»
  return reject(res, resetMs);
}

function reject(res: Response, waitMs: number) { «reject»
  res.set("Retry-After", String(Math.ceil(waitMs / 1000))); // client nên chờ bao lâu «reject»
  return res.status(429).json({ error: "rate_limited" }); «reject»
}

// SAI: đọc rồi ghi là 2 lệnh rời nhau → race giữa các gateway
async function naiveAllow(id: string, limit: number) { «naive»
  const n = Number(await redis.get("rl:" + id));     // gw1 đọc 4, gw2 cũng đọc 4 «naive»
  if (n >= limit) return false; «naive»
  await redis.incr("rl:" + id);                      // cả hai INCR → 6 > limit 5 «naiveincr»
  return true;
}

// Redis lỗi: mỗi gateway tự giới hạn limit / số gateway (xấp xỉ)
function localFallback(req: Request, res: Response, next: NextFunction, rule: Rule, id: string) { «local»
  const share = Math.max(1, Math.ceil(rule.limit / fleet.size())); «local»
  if (localBucket(id, share, rule.windowMs).take()) return next(); «local»
  return reject(res, rule.windowMs); «local»
}

// Phương án khác: đếm cục bộ, mỗi 100 ms mới đồng bộ lên Redis «batch»
setInterval(() => { «batch»
  for (const [id, n] of pending.drain()) redis.incrby("rl:{" + id + "}:" + win(), n); «batch»
}, 100); «batch»
`,
  },
  java: {
    file: 'RateLimitInterceptor.java',
    source: `// RateLimitInterceptor.java: chạy trong MỖI node API gateway (Spring MVC + Spring Data Redis)
// LIMITER = RedisScript.of(limiterLua, List.class): execute() dùng EVALSHA
public boolean preHandle(HttpServletRequest req, HttpServletResponse res, Object h) throws Exception { «entry»
  Rule rule = rules.match(req);                      // luật cache trong RAM, đổi thì được push «entry,match,deny»
  String id = rule.clientId(req);                    // IP, user hoặc API key tuỳ rule.by «entry,deny»
  Long until = denyCache.getIfPresent(id);           // Caffeine: đã biết đang bị chặn? «deny»
  if (until != null && until > System.currentTimeMillis()) return reject(res, until - System.currentTimeMillis()); «deny»

  List<Long> r;
  try {
    r = redis.execute(LIMITER, List.of("rl:{" + id + "}"), // timeout 5 ms đặt ở Lettuce client «eval,evalfull»
        String.valueOf(rule.limit()), String.valueOf(rule.windowMs()), requestId(req)); «evalfull»
  } catch (DataAccessException err) {                // Redis chậm / chết / breaker mở «catch»
    if (rule.fail() == Fail.CLOSED) return reject(res, 1000); «closed»
    return localFallback(res, rule, id);             // fail open, nhưng có giới hạn «fallback»
  }
  boolean allowed = r.get(0) == 1; «headers»
  long remaining = r.get(1), resetMs = r.get(2); «headers»
  res.setHeader("RateLimit-Limit", String.valueOf(rule.limit())); «headers»
  res.setHeader("RateLimit-Remaining", String.valueOf(remaining)); «headers»
  res.setHeader("RateLimit-Reset", String.valueOf((resetMs + 999) / 1000)); «headers»
  if (allowed) return true;                          // đi tiếp tới backend «headers»
  denyCache.put(id, System.currentTimeMillis() + resetMs); // khỏi hỏi Redis tới lúc reset «denyset»
  return reject(res, resetMs);
}

boolean reject(HttpServletResponse res, long waitMs) throws IOException { «reject»
  res.setHeader("Retry-After", String.valueOf((waitMs + 999) / 1000)); // client nên chờ bao lâu «reject»
  res.sendError(429, "rate_limited"); «reject»
  return false;
}

// SAI: đọc rồi ghi là 2 lệnh rời nhau → race giữa các gateway
boolean naiveAllow(String id, int limit) { «naive»
  String v = redis.opsForValue().get("rl:" + id);    // gw1 đọc 4, gw2 cũng đọc 4 «naive»
  if (v != null && Integer.parseInt(v) >= limit) return false; «naive»
  redis.opsForValue().increment("rl:" + id);         // cả hai INCR → 6 > limit 5 «naiveincr»
  return true;
}

// Redis lỗi: mỗi gateway tự giới hạn limit / số gateway (xấp xỉ)
boolean localFallback(HttpServletResponse res, Rule rule, String id) throws IOException { «local»
  int share = Math.max(1, (int) Math.ceil((double) rule.limit() / fleet.size())); «local»
  if (localBucket(id, share, rule.windowMs()).tryConsume(1)) return true; // Bucket4j «local»
  return reject(res, rule.windowMs()); «local»
}

// Phương án khác: đếm cục bộ, mỗi 100 ms mới đồng bộ lên Redis «batch»
@Scheduled(fixedRate = 100) «batch»
void flush() { «batch»
  pending.drain().forEach((id, n) -> redis.opsForValue().increment("rl:{" + id + "}:" + win(), n)); «batch»
}
`,
  },
  csharp: {
    file: 'RateLimitMiddleware.cs',
    source: `// RateLimitMiddleware.cs: chạy trong MỖI node API gateway (StackExchange.Redis)
app.Use(async (HttpContext ctx, RequestDelegate next) => «entry»
{
    var rule = rules.Match(ctx.Request);               // luật cache trong RAM, đổi thì được push «entry,match,deny»
    var id = rule.ClientId(ctx);                       // IP, user hoặc API key tuỳ rule.By «entry,deny»
    if (denyCache.TryGetValue(id, out DateTime until) && until > DateTime.UtcNow) // đã biết đang bị chặn? «deny»
    {
        await Reject(ctx, until - DateTime.UtcNow); «deny»
        return;
    }
    RedisResult[] r;
    try
    {
        r = (RedisResult[])(await db.ScriptEvaluateAsync(limiterSha, [(RedisKey)("rl:{" + id + "}")], «eval,evalfull»
                [rule.Limit, rule.WindowMs, ctx.TraceIdentifier]))!; // EVALSHA, timeout 5 ms «evalfull»
    }
    catch (Exception e) when (e is RedisException or TimeoutException) // Redis chậm / chết / breaker mở «catch»
    {
        if (rule.Fail == Fail.Closed) { await Reject(ctx, TimeSpan.FromSeconds(1)); return; } «closed»
        await LocalFallback(ctx, next, rule, id);      // fail open, nhưng có giới hạn «fallback»
        return;
    }
    var (allowed, remaining, resetMs) = ((long)r[0] == 1, (long)r[1], (long)r[2]); «headers»
    ctx.Response.Headers["RateLimit-Limit"] = rule.Limit.ToString(); «headers»
    ctx.Response.Headers["RateLimit-Remaining"] = remaining.ToString(); «headers»
    ctx.Response.Headers["RateLimit-Reset"] = ((resetMs + 999) / 1000).ToString(); «headers»
    if (allowed) { await next(ctx); return; }          // đi tiếp tới backend «headers»
    denyCache.Set(id, DateTime.UtcNow.AddMilliseconds(resetMs)); // khỏi hỏi Redis tới lúc reset «denyset»
    await Reject(ctx, TimeSpan.FromMilliseconds(resetMs));
});

static async Task Reject(HttpContext ctx, TimeSpan wait) «reject»
{
    ctx.Response.Headers.RetryAfter = Math.Ceiling(wait.TotalSeconds).ToString(); // client nên chờ bao lâu «reject»
    ctx.Response.StatusCode = StatusCodes.Status429TooManyRequests; «reject»
    await ctx.Response.WriteAsJsonAsync(new { error = "rate_limited" }); «reject»
}

// SAI: đọc rồi ghi là 2 lệnh rời nhau → race giữa các gateway
async Task<bool> NaiveAllow(string id, int limit) «naive»
{
    var n = (long?)await db.StringGetAsync("rl:" + id) ?? 0; // gw1 đọc 4, gw2 cũng đọc 4 «naive»
    if (n >= limit) return false; «naive»
    await db.StringIncrementAsync("rl:" + id);         // cả hai INCR → 6 > limit 5 «naiveincr»
    return true;
}

// Redis lỗi: mỗi gateway tự giới hạn limit / số gateway (xấp xỉ)
async Task LocalFallback(HttpContext ctx, RequestDelegate next, Rule rule, string id) «local»
{
    var share = Math.Max(1, (int)Math.Ceiling((double)rule.Limit / fleet.Size)); «local»
    if (LocalLimiter(id, share, rule.Window).AttemptAcquire().IsAcquired) { await next(ctx); return; } «local»
    await Reject(ctx, rule.Window); «local»
}

// Phương án khác: đếm cục bộ, mỗi 100 ms mới đồng bộ lên Redis «batch»
using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(100)); «batch»
while (await timer.WaitForNextTickAsync()) «batch»
    foreach (var (id, n) in pending.Drain()) _ = db.StringIncrementAsync("rl:{" + id + "}:" + Win(), n); «batch»
`,
  },
  rust: {
    file: 'gateway.rs',
    source: `// gateway.rs: middleware rate limit chạy trong MỖI node API gateway (axum + redis-rs)
// gw.script = redis::Script::new(LIMITER_LUA): invoke_async() dùng EVALSHA
async fn rate_limit(State(gw): State<Gw>, req: Request, next: Next) -> Response { «entry»
    let rule = gw.rules.match_req(&req);               // luật cache trong RAM, đổi thì được push «entry,match,deny»
    let id = rule.client_id(&req);                     // IP, user hoặc API key tuỳ rule.by «entry,deny»
    if let Some(until) = gw.deny_cache.get(&id).filter(|u| *u > Instant::now()) { // đã biết đang bị chặn? «deny»
        return reject(until - Instant::now()); «deny»
    }
    let mut con = gw.redis.clone();
    let call = gw.script.key(format!("rl:{{{id}}}")) «eval,evalfull»
        .arg(rule.limit).arg(rule.window_ms).arg(request_id(&req)).invoke_async::<(i64, i64, u64)>(&mut con); «evalfull»
    let (allowed, remaining, reset_ms) = match timeout(Duration::from_millis(5), call).await { «headers»
        Ok(Ok(r)) => r,
        _ => {                                         // Redis chậm / chết / breaker mở «catch»
            if rule.fail == Fail::Closed { return reject(Duration::from_secs(1)); } «closed»
            return local_fallback(&gw, req, next, &rule, &id).await; // fail open, nhưng có giới hạn «fallback»
        }
    };
    if allowed == 1 { «headers»
        let mut res = next.run(req).await;             // đi tiếp tới backend «headers»
        let h = res.headers_mut(); «headers»
        h.insert("RateLimit-Limit", rule.limit.into()); «headers»
        h.insert("RateLimit-Remaining", remaining.into()); «headers»
        h.insert("RateLimit-Reset", reset_ms.div_ceil(1000).into()); «headers»
        return res;
    }
    gw.deny_cache.insert(id, Instant::now() + Duration::from_millis(reset_ms)); // khỏi hỏi Redis tới lúc reset «denyset»
    reject(Duration::from_millis(reset_ms))
}

fn reject(wait: Duration) -> Response { «reject»
    let retry = wait.as_secs_f64().ceil().to_string(); // client nên chờ bao lâu «reject»
    (StatusCode::TOO_MANY_REQUESTS, [("Retry-After", retry)], Json(json!({ "error": "rate_limited" }))).into_response() «reject»
}

// SAI: đọc rồi ghi là 2 lệnh rời nhau → race giữa các gateway
async fn naive_allow(con: &mut MultiplexedConnection, id: &str, limit: i64) -> RedisResult<bool> { «naive»
    let n: Option<i64> = con.get(format!("rl:{id}")).await?; // gw1 đọc 4, gw2 cũng đọc 4 «naive»
    if n.unwrap_or(0) >= limit { return Ok(false); } «naive»
    let _: i64 = con.incr(format!("rl:{id}"), 1).await?;  // cả hai INCR → 6 > limit 5 «naiveincr»
    Ok(true)
}

// Redis lỗi: mỗi gateway tự giới hạn limit / số gateway (xấp xỉ)
async fn local_fallback(gw: &Gw, req: Request, next: Next, rule: &Rule, id: &str) -> Response { «local»
    let share = (rule.limit as usize).div_ceil(gw.fleet.size()).max(1); «local»
    if gw.local_bucket(id, share, rule.window()).check().is_ok() { return next.run(req).await; } // governor «local»
    reject(rule.window()) «local»
}

// Phương án khác: đếm cục bộ, mỗi 100 ms mới đồng bộ lên Redis «batch»
let mut tick = tokio::time::interval(Duration::from_millis(100)); «batch»
loop { «batch»
    tick.tick().await; «batch»
    for (id, n) in pending.drain() { let _: () = con.incr(format!("rl:{{{id}}}:{}", win()), n).await?; } «batch»
}
`,
  },
};

const SRC: Record<string, string> = { 'limiter.lua': LUA };

/** Tìm số dòng theo nội dung. 'a..b' = khoảng từ dòng chứa a tới dòng chứa b. */
function at(file: string, ...needles: string[]): string {
  const lines = SRC[file].split('\n');
  const find = (n: string, from = 0) => {
    const i = lines.findIndex((l, k) => k >= from && l.includes(n));
    if (i < 0) throw new Error(`${file}: không thấy "${n}"`);
    return i + 1;
  };
  const parts = needles.map((n) => {
    if (!n.includes('..')) return String(find(n));
    const [a, b] = n.split('..');
    const x = find(a);
    return `${x}-${find(b, x - 1)}`;
  });
  return `${file}:${parts.join(',')}`;
}

/* ---------------- Số liệu (tính thật) ---------------- */

const E = (() => {
  const gateways = 40;
  const peak = 400_000;
  const perGw = peak / gateways;
  const shards = Math.ceil(peak / 80_000);
  const keys = 10e6;
  const memCounter = keys * 128;
  const memLog = keys * 100 * 40;
  const bw = peak * 150;
  return { gateways, peak, perGw, shards, keys, memCounter, memLog, ratio: memLog / memCounter, bw };
})();
const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)));
const gb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);

const EST_ROWS = [
  { what: 'Tải vào', calc: `${k(E.peak)} req/s ÷ ${E.gateways} gateway`, val: `≈ ${k(E.perGw)} req/s mỗi node`, so: 'Limiter phải nằm TRONG gateway, không thêm một hop mạng nữa' },
  { what: 'Redis ops', calc: `${k(E.peak)} EVALSHA/s ÷ 80k/shard`, val: `≈ ${E.shards} shard primary`, so: 'Redis Cluster, chia theo key; mỗi shard có replica' },
  { what: 'RAM counter', calc: `${E.keys / 1e6} triệu key × 2 × 64 B`, val: `≈ ${gb(E.memCounter)}`, so: 'Fixed/sliding counter: rẻ, vừa vài node' },
  { what: 'RAM sliding log', calc: `${E.keys / 1e6} triệu × 100 × 40 B`, val: `≈ ${gb(E.memLog)} (×${Math.round(E.ratio)})`, so: 'Chính xác nhưng đắt: chỉ dùng cho luật nhỏ, quan trọng' },
  { what: 'Độ trễ', calc: 'RTT 0.5 ms + script ~0.05 ms', val: '≈ 0.6 ms p50, budget 2 ms', so: 'Cùng AZ, giữ kết nối sẵn, timeout 5 ms' },
  { what: 'Băng thông Redis', calc: `${k(E.peak)}/s × ~150 B`, val: `≈ ${Math.round(E.bw / 1e6)} MB/s`, so: 'Không phải nút thắt' },
];

/* ---------------- Mô phỏng thuật toán ---------------- */

type Algo = 'fixed' | 'log' | 'sliding' | 'token';
const LIMIT = 5;
const WIN = 10;
const RATE = LIMIT / WIN;
const TIMES = [1, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 19, 24, 27];

interface Dec {
  t: number;
  ok: boolean;
  v: string;
}

function simulate(algo: Algo): Dec[] {
  const out: Dec[] = [];
  const cnt: Record<number, number> = {};
  const acc: number[] = [];
  let tokens = LIMIT;
  let last = 0;
  for (const t of TIMES) {
    const w = Math.floor(t / WIN);
    if (algo === 'fixed') {
      const n = (cnt[w] ?? 0) + 1; // INCR luôn chạy
      cnt[w] = n;
      out.push({ t, ok: n <= LIMIT, v: String(n) });
    } else if (algo === 'log') {
      const n = acc.filter((a) => a > t - WIN).length;
      const ok = n < LIMIT;
      if (ok) acc.push(t);
      out.push({ t, ok, v: String(n + (ok ? 1 : 0)) });
    } else if (algo === 'sliding') {
      const f = (t % WIN) / WIN;
      const est = (cnt[w - 1] ?? 0) * (1 - f) + (cnt[w] ?? 0);
      const ok = est + 1 <= LIMIT + 1e-9;
      if (ok) cnt[w] = (cnt[w] ?? 0) + 1;
      out.push({ t, ok, v: est.toFixed(1) });
    } else {
      tokens = Math.min(LIMIT, tokens + (t - last) * RATE);
      last = t;
      const ok = tokens >= 1;
      if (ok) tokens -= 1;
      out.push({ t, ok, v: tokens.toFixed(1) });
    }
  }
  return out;
}
const SIM: Record<Algo, Dec[]> = { fixed: simulate('fixed'), log: simulate('log'), sliding: simulate('sliding'), token: simulate('token') };

/** Số request được cho qua nhiều nhất trong một khoảng 10 s bất kỳ. */
function maxIn(decs: Dec[]) {
  const ok = decs.filter((d) => d.ok).map((d) => d.t);
  let best = 0;
  let from = 0;
  for (const a of ok) {
    const n = ok.filter((b) => b >= a && b < a + WIN).length;
    if (n > best) {
      best = n;
      from = a;
    }
  }
  return { best, from };
}

interface AlgoMeta {
  name: string;
  short: string;
  value: string;
  how: ReactNode;
  mem: string;
  lua: string;
  keysBefore: string[][];
  keysAfter: string[][];
  remaining: number;
  reset: number;
}

const AM: Record<Algo, AlgoMeta> = {
  fixed: {
    name: 'Fixed window counter',
    short: 'fixed window',
    value: 'số trên mỗi chấm = counter của cửa sổ sau INCR',
    how: (
      <>
        Chia thời gian thành các ô 10 s cố định. Mỗi ô một counter: <code>INCR</code>, nếu &gt; 5 thì chặn. Đơn giản nhất, 1 key, 1 lệnh.
      </>
    ),
    mem: '1 counter',
    lua: '(A) Fixed window',
    keysBefore: [['rl:{k42}:1', '4', 'cửa sổ hiện tại']],
    keysAfter: [['rl:{k42}:1', '5', 'INCR → 5 ≤ 5']],
    remaining: 0,
    reset: 4,
  },
  log: {
    name: 'Sliding log',
    short: 'sliding log',
    value: 'số trên mỗi chấm = số request đã nhận trong 10 s gần nhất',
    how: (
      <>
        Lưu <b>thời điểm của từng request</b> được nhận (ZSET). Mỗi request mới: xoá các mốc cũ hơn 10 s, đếm phần còn lại. Chính xác tuyệt
        đối, nhưng RAM tỉ lệ với limit.
      </>
    ),
    mem: 'limit phần tử',
    lua: '(B) Sliding log',
    keysBefore: [['rl:{k42}', 'ZSET 4', '8.1 9.0 12.5 14.2']],
    keysAfter: [['rl:{k42}', 'ZSET 5', '+ 16.0']],
    remaining: 0,
    reset: 10,
  },
  sliding: {
    name: 'Sliding window counter',
    short: 'sliding counter',
    value: 'số trên mỗi chấm = ước lượng prev × phần còn lại + cur',
    how: (
      <>
        Giữ 2 counter: cửa sổ trước (<i>prev</i>) và hiện tại (<i>cur</i>). Ước lượng số request trong 10 s gần nhất ={' '}
        <code>prev × (1 − đã trôi/10) + cur</code>. Giả định request của cửa sổ trước rải đều. Rẻ như fixed, mượt gần như log.
      </>
    ),
    mem: '2 counter',
    lua: '(C) Sliding window counter',
    keysBefore: [
      ['rl:{k42}:0', '5', 'prev (×0.4)'],
      ['rl:{k42}:1', '2', 'cur'],
    ],
    keysAfter: [
      ['rl:{k42}:0', '5', 'prev (×0.4)'],
      ['rl:{k42}:1', '3', 'est 4.0 + 1 ≤ 5'],
    ],
    remaining: 0,
    reset: 4,
  },
  token: {
    name: 'Token bucket',
    short: 'token bucket',
    value: 'số trên mỗi chấm = token còn lại sau request',
    how: (
      <>
        Xô chứa tối đa 5 token, nạp lại 0.5 token/s. Mỗi request lấy 1 token, hết token thì chặn. Lưu <code>{'{tokens, ts}'}</code>, nạp bù
        "lười" khi có request. Cho phép <b>burst</b> tới dung tích xô.
      </>
    ),
    mem: '2 số (hash)',
    lua: '(D) Token bucket',
    keysBefore: [['rl:{k42}', 'tokens 1.3', 'ts 14.0 s']],
    keysAfter: [['rl:{k42}', 'tokens 0.3', 'ts 16.0 s']],
    remaining: 0,
    reset: 2,
  },
};
const ALGOS: Algo[] = ['fixed', 'log', 'sliding', 'token'];

/* ---------------- Mô hình ---------------- */

type Node = 'client' | 'lb' | 'gw1' | 'gw2' | 'redis' | 'backend' | 'rules';

interface Stat {
  text: string;
  tone: Tone;
}
interface Pk {
  key: string;
  at: Node;
  layers: PacketLayer[];
  caption?: string;
  dy?: number;
}

interface S {
  phase: number;
  view: 'req' | 'est' | 'api' | 'arch' | 'algo';
  req: number;
  est: number;
  apiHl: 'rules' | 'keys';
  shown: Node[];
  hl: Node[];
  pkts: Pk[];
  gw1: Stat[];
  gw2: Stat[];
  keys: string[][];
  keyHl: number;
  keyTone: Tone;
  down: boolean;
  hdr: string[][];
  hdrTone: Tone;
  ok: number;
  deny: number;
  mode: string;
  algoN: number;
  algoTable: boolean;
  status: Stat;
}

const PHASES = ['Yêu cầu', 'Ước lượng', 'API', 'Kiến trúc', 'Thuật toán', 'Nguyên tử', 'Luồng', 'Sự cố'];

function build(inputs: Record<string, unknown>) {
  const raw = String(inputs.algo ?? 'sliding');
  const algo: Algo = raw === 'fixed' || raw === 'log' || raw === 'token' ? raw : 'sliding';
  const down = inputs.down === true;
  const M = AM[algo];
  const sim = SIM[algo];
  const mx = maxIn(sim);
  const nOk = sim.filter((d) => d.ok).length;

  const r = recorder<S>({
    phase: 0,
    view: 'req',
    req: 0,
    est: 0,
    apiHl: 'rules',
    shown: [],
    hl: [],
    pkts: [],
    gw1: [],
    gw2: [],
    keys: [],
    keyHl: -1,
    keyTone: 'kernel',
    down: false,
    hdr: [],
    hdrTone: 'muted',
    ok: 0,
    deny: 0,
    mode: 'bình thường',
    algoN: 0,
    algoTable: false,
    status: { text: 'Bắt đầu: hỏi rõ giới hạn cái gì, theo ai, chặt tới mức nào', tone: 'muted' },
  });
  const s = r.state;
  const st = (text: string, tone: Tone = 'muted') => {
    s.status = { text, tone };
  };

  /* ================= 1. Yêu cầu ================= */
  r.step({
    title: 'Đề bài: rate limiter cho cả đội API gateway',
    note: (
      <>
        <p>
          <i>"Công ty có 40 node API gateway ở nhiều region. Thiết kế dịch vụ giới hạn request: mỗi API key tối đa N request mỗi phút."</i>{' '}
          Khác với bài <a href="#/lesson/rate-limiting">Rate limiting</a> (thuật toán trên một máy), khó khăn ở đây là{' '}
          <b>nhiều máy cùng đếm chung một con số</b> mà vẫn nhanh.
        </p>
        <p>
          Bạn đang xem thuật toán <b>{M.name}</b>, Redis {down ? <b>bị sập giữa chừng</b> : <b>hoạt động bình thường</b>}. Đổi trong Inputs.
        </p>
      </>
    ),
    log: log.app('đề bài: distributed rate limiter'),
  });

  r.step(
    {
      title: 'Yêu cầu chức năng',
      note: (
        <>
          <p>
            Giới hạn theo nhiều <b>chiều</b>: theo API key (gói trả phí), theo user, theo IP (chưa đăng nhập, chống brute-force login). Luật
            khác nhau cho từng endpoint, sửa được mà không cần deploy lại.
          </p>
          <p>
            Khi chặn: trả <code>429 Too Many Requests</code> cùng header cho biết còn bao nhiêu lượt và bao giờ thử lại. Client tử tế dựa vào
            đó để tự giảm tốc thay vì thử lại dồn dập.
          </p>
        </>
      ),
      log: log.app('chức năng: luật theo key/user/IP, 429 + headers'),
    },
    () => {
      s.req = 1;
    },
  );

  r.step(
    {
      title: 'Yêu cầu phi chức năng: nhanh, gần đúng, không thành điểm chết',
      note: (
        <>
          <p>
            Limiter nằm trên <b>mọi</b> request, nên nó chỉ được thêm ~1–2 ms. Nó cần <b>đủ chính xác</b> (vượt 1–2% trong chốc lát chấp
            nhận được, vượt gấp đôi thì không) và <b>không được trở thành lý do cả hệ thống sập</b>: limiter chết thì API vẫn phải chạy.
          </p>
          <p>
            Ba yêu cầu này kéo về ba hướng khác nhau: chính xác tuyệt đối cần một chỗ đếm tập trung, nhanh thì muốn đếm tại chỗ, sẵn sàng thì
            không muốn phụ thuộc vào chỗ tập trung. Cả bài là chuyện cân ba thứ đó.
          </p>
        </>
      ),
      log: log.app('phi chức năng: +≤2ms, gần đúng, fail-safe'),
    },
    () => {
      s.req = 2;
      st('Nhanh ↔ chính xác ↔ sẵn sàng: ba lực kéo nhau', 'app');
    },
  );

  /* ================= 2. Ước lượng ================= */
  r.step(
    {
      title: `Ước lượng: ${k(E.peak)} req/s → ${E.shards} shard Redis`,
      note: (
        <>
          <p>
            Cao điểm {k(E.peak)} request/s chia cho {E.gateways} gateway là ~{k(E.perGw)}/s mỗi node. Nếu mỗi request hỏi Redis một lần, Redis
            nhận {k(E.peak)} lệnh/s. Một script Lua ngắn chạy được vài trăm nghìn lần/s trên một shard trong điều kiện lý tưởng; lấy 80k/s để dư
            an toàn → <b>~{E.shards} shard</b>.
          </p>
          <p>
            Kết luận: một Redis đơn lẻ không đủ và cũng là điểm chết; cần <b>Redis Cluster</b> chia theo key.
          </p>
        </>
      ),
      code: 'estimate:@load',
      log: log.app(`redis ≈ ${k(E.peak)} ops/s → ${E.shards} shard`),
    },
    () => {
      s.phase = 1;
      s.view = 'est';
      s.est = 2;
    },
  );

  r.step(
    {
      title: 'Ước lượng: RAM quyết định thuật toán',
      note: (
        <>
          <p>
            Mỗi phút có ~10 triệu key đang hoạt động. Thuật toán dùng counter cần ~128 byte/key → <b>{gb(E.memCounter)}</b>. Sliding log lưu
            từng timestamp: với luật 100/phút, trường hợp xấu là 100 phần tử/key → <b>{gb(E.memLog)}</b>, gấp ~{Math.round(E.ratio)} lần.
          </p>
          <p>Đây là ví dụ điển hình của việc con số ước lượng loại bỏ một lựa chọn trước cả khi bàn tới độ chính xác.</p>
        </>
      ),
      code: 'estimate:@mem',
      log: log.app(`counter ≈ ${gb(E.memCounter)} · log ≈ ${gb(E.memLog)}`),
    },
    () => {
      s.est = 4;
      st('Counter rẻ hơn log ~30 lần RAM', 'app');
    },
  );

  r.step(
    {
      title: 'Ước lượng: ngân sách độ trễ',
      note: (
        <>
          <p>
            Round-trip tới Redis cùng availability zone ~0.5 ms, script chạy vài chục micro giây. Vậy p50 ~0.6 ms, vừa ngân sách 2 ms. Nhưng
            nếu Redis ở region khác (RTT 30–80 ms) thì không thể: <b>mỗi region cần Redis riêng</b> (xem phần Scale).
          </p>
          <p>
            Timeout phải ngắn (5 ms), không phải mặc định vài giây của client Redis. Limiter chờ 2 giây thì chính nó đã là sự cố.
          </p>
        </>
      ),
      code: 'estimate:@latency',
      log: log.ok('latency ≈ 0.6ms p50, timeout 5ms'),
    },
    () => {
      s.est = 6;
      st('Đủ số liệu: Redis Cluster cùng AZ, thuật toán dạng counter, timeout ngắn', 'ok');
    },
  );

  /* ================= 3. API & dữ liệu ================= */
  r.step(
    {
      title: 'Luật và response 429',
      note: (
        <>
          <p>
            Luật là dữ liệu cấu hình: khớp endpoint, đếm theo chiều nào, bao nhiêu trong bao lâu, và <b>khi Redis lỗi thì mở hay đóng</b>.
            Gateway nạp luật vào RAM, có thay đổi thì được đẩy xuống (không đọc DB mỗi request).
          </p>
          <p>
            Response mang header <code>RateLimit-Limit/Remaining/Reset</code> (nhiều API dùng tiền tố <code>X-RateLimit-</code>; IETF đang
            chuẩn hoá dưới dạng <code>RateLimit-Policy</code> + <code>RateLimit</code>) và <code>Retry-After</code> (chuẩn HTTP, RFC 9110).
          </p>
        </>
      ),
      code: 'gateway:@reject',
      log: log.app('rules.yaml + 429 {RateLimit-*, Retry-After}'),
    },
    () => {
      s.phase = 2;
      s.view = 'api';
      s.apiHl = 'rules';
      st('Luật là dữ liệu cấu hình; 429 luôn kèm thông tin để client tự chờ', 'app');
    },
  );

  r.step(
    {
      title: 'Dữ liệu trong Redis: key và hash tag',
      note: (
        <>
          <p>
            Key có dạng <code>rl:{'{k42}'}:&lt;số cửa sổ&gt;</code>. Phần trong ngoặc nhọn là <b>hash tag</b>: Redis Cluster chỉ băm phần đó
            để chọn slot, nên mọi key của cùng một client nằm trên <b>cùng một shard</b>, và một script được phép chạm nhiều key của nó.
          </p>
          <p>
            Mọi key đều có TTL (<code>PEXPIRE</code>), nên dữ liệu tự dọn: không cần job xoá, RAM tỉ lệ với số client đang hoạt động chứ không
            phải tổng số client.
          </p>
        </>
      ),
      code: at('limiter.lua', 'KEYS[1] = ..local now ='),
      log: log.app('key rl:{api_key}:window · TTL tự dọn'),
    },
    () => {
      s.apiHl = 'keys';
      st('Hash tag giữ mọi key của một client trên cùng shard', 'app');
    },
  );

  /* ================= 4. Kiến trúc ================= */
  r.step(
    {
      title: 'Kiến trúc: limiter là middleware trong gateway',
      note: (
        <>
          <p>
            Request đi qua LB tới một trong 40 gateway (sơ đồ vẽ 2). Rate limit chạy ngay trong gateway như một middleware, <b>trước</b> khi
            chuyển tiếp tới backend. Tách limiter thành một service riêng sẽ thêm một hop mạng cho mọi request, không đáng.
          </p>
          <p>
            Vấn đề: LB rải request của cùng API key k42 lên nhiều gateway. Nếu mỗi gateway tự đếm trong RAM, k42 được 5 lượt{' '}
            <b>ở mỗi gateway</b>, tức tới 5 × 40 = 200.
          </p>
        </>
      ),
      code: 'gateway:@entry',
      log: log.app('+ client, LB, gateway ×40'),
    },
    () => {
      s.phase = 3;
      s.view = 'arch';
      s.shown = ['client', 'lb', 'gw1', 'gw2'];
      s.hl = ['client', 'lb', 'gw1', 'gw2'];
      s.gw1 = [{ text: 'đếm riêng: k42 = 3', tone: 'danger' }];
      s.gw2 = [{ text: 'đếm riêng: k42 = 4', tone: 'danger' }];
      st('Đếm riêng mỗi máy: limit thực tế = limit × số gateway', 'danger');
    },
  );

  r.step(
    {
      title: 'Thêm Redis Cluster: một chỗ đếm chung',
      note: (
        <>
          <p>
            Trạng thái (counter) chuyển ra Redis, gateway trở lại <b>stateless</b>. Redis phù hợp vì: thao tác trong RAM dưới 1 ms, có{' '}
            <code>INCR</code> nguyên tử, có TTL, và chạy được script Lua nguyên tử.
          </p>
          <p>
            {E.shards} shard primary, mỗi shard 1 replica. Mất một vài counter khi failover không phải thảm hoạ: tệ nhất là một client được
            vượt limit trong một cửa sổ.
          </p>
        </>
      ),
      code: 'gateway:@eval',
      log: log.app(`+ Redis Cluster ${E.shards} shard + replica`),
    },
    () => {
      s.shown.push('redis');
      s.hl = ['gw1', 'gw2', 'redis'];
      s.gw1 = [];
      s.gw2 = [];
      s.keys = M.keysBefore.map((x) => [...x]);
      st('Mọi gateway cùng đếm vào một chỗ', 'ok');
    },
  );

  r.step(
    {
      title: 'Thêm rules service và backend',
      note: (
        <>
          <p>
            Rules service lưu luật (DB nhỏ + UI cho đội vận hành) và đẩy thay đổi xuống gateway (pub/sub hoặc poll mỗi vài giây). Gateway luôn
            dùng bản trong RAM: rules service chết thì gateway vẫn chạy với luật cũ.
          </p>
          <p>
            Backend chỉ nhận request đã qua limiter. Mục tiêu cuối cùng của cả hệ thống là <b>bảo vệ backend</b> và chia công bằng tài nguyên
            giữa các khách hàng.
          </p>
        </>
      ),
      code: 'gateway:@match',
      log: log.app('+ rules service (push), backend'),
    },
    () => {
      s.shown.push('rules', 'backend');
      s.hl = ['rules', 'backend', 'gw1', 'gw2'];
      st('Đủ thành phần. Câu hỏi tiếp: Redis đếm bằng thuật toán nào?', 'ok');
    },
  );

  /* ================= 5. Thuật toán ================= */
  r.step(
    {
      title: `Thuật toán: ${M.name}`,
      note: (
        <>
          <p>
            Để so sánh công bằng, ta dùng luật nhỏ cho dễ nhìn: <b>{LIMIT} request / {WIN} giây</b>, và cùng một dòng {TIMES.length} request của
            client k42 (giây thứ {TIMES.join(', ')}). Đổi Inputs để chạy cùng dòng request với thuật toán khác.
          </p>
          <p>{M.how}</p>
        </>
      ),
      code: at('limiter.lua', M.lua),
      log: log.app(`algo = ${M.short}, luật ${LIMIT}/${WIN}s`),
    },
    () => {
      s.phase = 4;
      s.view = 'algo';
      s.algoN = 0;
    },
  );

  const firstBlock = TIMES.filter((t) => t < WIN).length;
  r.step(
    {
      title: `${firstBlock} request đầu: ${sim.slice(0, firstBlock).filter((d) => d.ok).length} được qua`,
      note: (
        <p>
          Trong 10 giây đầu, client gửi {firstBlock} request, dồn về cuối cửa sổ (giây 7, 8, 9). Mọi thuật toán đều cho qua đủ 5 lượt đầu tiên.
          Khác biệt chỉ lộ ra ở <b>ranh giới</b> giữa hai cửa sổ.
        </p>
      ),
      code: at('limiter.lua', M.lua),
      log: log.app(sim.slice(0, firstBlock).map((d) => `t=${d.t}:${d.ok ? '✓' : '✗'}`).join(' ')),
    },
    () => {
      s.algoN = firstBlock;
    },
  );

  const midBlock = TIMES.filter((t) => t < 16).length;
  const boundaryNote: Record<Algo, ReactNode> = {
    fixed: (
      <p>
        Giây thứ 10, cửa sổ mới bắt đầu, counter về 0. Client bắn tiếp 5 request ở giây 10–14 và <b>đều được qua</b>. Nhìn khoảng từ giây{' '}
        {mx.from} tới {mx.from + WIN}: {mx.best} request lọt qua trong 10 giây, gần gấp đôi luật. Đây là lỗi kinh điển của fixed window:{' '}
        <b>burst ở ranh giới</b>.
      </p>
    ),
    log: (
      <p>
        Sliding log không có ranh giới: ở mỗi request nó nhìn đúng 10 giây gần nhất. Giây 10, 12, 13, 14 bị chặn vì 10 giây trước đó đã có 5
        request; giây 11 được qua vì mốc giây 1 vừa rơi khỏi cửa sổ. Trong bất kỳ khoảng 10 giây nào cũng không quá {mx.best} request.
      </p>
    ),
    sliding: (
      <p>
        Ở giây 10, cửa sổ hiện tại trống nhưng cửa sổ trước có 5 request, tính trọn: ước lượng 5.0 → chặn. Càng về sau phần của cửa sổ trước
        càng nhỏ dần (×0.9, ×0.8…), nên lượt mới được nhả ra <b>từ từ</b> thay vì dồn một lúc. Dải sáng là "10 giây gần nhất" của request cuối.
      </p>
    ),
    token: (
      <p>
        Xô đầy 5 token, tiêu dần nhưng cứ mỗi giây được nạp 0.5 token. Nhờ vậy giây 10–15 vẫn qua hết, token chỉ chạm 0 ở giây 15. Token bucket
        không giữ "≤ 5 trong mọi 10 giây": nó giữ <b>tốc độ trung bình</b> 0.5/s và cho phép burst tới dung tích xô.
      </p>
    ),
  };
  r.step(
    {
      title: 'Qua ranh giới cửa sổ: chỗ các thuật toán khác nhau',
      note: boundaryNote[algo],
      code: at('limiter.lua', M.lua),
      log: algo === 'fixed' ? log.warn(`${mx.best} request qua trong 10s (luật: ${LIMIT})`) : log.app(`tối đa ${mx.best} request trong 10s bất kỳ`),
    },
    () => {
      s.algoN = midBlock;
    },
  );

  r.step(
    {
      title: 'So sánh bốn thuật toán trên cùng dòng request',
      note: (
        <>
          <p>
            Bảng dưới chạy cả bốn thuật toán trên cùng {TIMES.length} request. Cột "tối đa / 10 s" là số request lọt qua trong khoảng 10 giây
            tệ nhất: fixed window để lọt nhiều nhất, sliding log đúng tuyệt đối, sliding counter lệch ít.
          </p>
          <p>
            Lựa chọn mặc định hợp lý cho gateway: <b>sliding window counter</b> (rẻ như fixed, sai số nhỏ; Cloudflare từng công bố chỉ
            ~0.003% request bị quyết định sai trên lưu lượng thật) hoặc <b>token bucket</b> khi muốn cho phép burst có kiểm soát.
          </p>
        </>
      ),
      code: at('limiter.lua', M.lua),
      log: log.ok(`${M.short}: ${nOk}/${TIMES.length} qua, tối đa ${mx.best}/10s`),
    },
    () => {
      s.algoN = TIMES.length;
      s.algoTable = true;
      st(`${M.name}: ${nOk} qua, ${TIMES.length - nOk} bị chặn, tối đa ${mx.best} trong 10 s`, algo === 'fixed' ? 'danger' : 'ok');
    },
  );

  /* ================= 6. Nguyên tử ================= */
  r.step(
    {
      title: 'Race: hai gateway cùng đọc counter = 4',
      note: (
        <>
          <p>
            Cách ngây thơ: <code>GET</code> counter, so với limit, rồi <code>INCR</code>. Hai request của k42 tới gw1 và gw2 cùng lúc. Cả hai{' '}
            <code>GET</code> và cùng thấy <b>4</b> (còn 1 lượt).
          </p>
          <p>Mỗi gateway đều đúng theo góc nhìn của nó; cái sai là khoảng hở giữa lúc đọc và lúc ghi.</p>
        </>
      ),
      code: 'gateway:@naive',
      log: [log.net('gw1: GET rl:k42 → 4'), log.net('gw2: GET rl:k42 → 4')],
    },
    () => {
      s.phase = 5;
      s.view = 'arch';
      s.hl = ['gw1', 'gw2', 'redis'];
      s.keys = [['rl:k42', '4', 'cách ngây thơ']];
      s.keyHl = 0;
      s.keyTone = 'kernel';
      s.gw1 = [{ text: 'GET → 4 < 5 ✓', tone: 'app' }];
      s.gw2 = [{ text: 'GET → 4 < 5 ✓', tone: 'app' }];
      s.pkts = [
        { key: 'r1', at: 'redis', layers: [{ text: 'gw1', tone: 'app' }, { text: 'GET → 4', tone: 'kernel' }], dy: -26 },
        { key: 'r2', at: 'redis', layers: [{ text: 'gw2', tone: 'app' }, { text: 'GET → 4', tone: 'kernel' }], dy: 4 },
      ];
      st('Đọc rồi mới ghi: hai bên cùng thấy "còn 1 lượt"');
    },
  );

  r.step(
    {
      title: 'Cả hai INCR: counter = 6, vượt limit',
      note: (
        <>
          <p>
            Cả hai cùng quyết định "cho qua" rồi <code>INCR</code>: counter thành <b>6</b>. Với 40 gateway và một client bắn song song, lượt vượt
            có thể lớn hơn nhiều. Đây chính là <b>lost update</b> (check-then-act) bạn đã gặp ở DB, chỉ là trên Redis.
          </p>
          <p className="muted">
            <code>WATCH/MULTI/EXEC</code> sửa được nhưng phải thử lại khi xung đột, đúng lúc tải cao nhất. Lua gọn hơn.
          </p>
        </>
      ),
      code: 'gateway:@naiveincr',
      log: log.warn('rl:k42 = 6 > 5: race condition'),
    },
    () => {
      s.keys = [['rl:k42', '6', 'vượt limit!']];
      s.keyTone = 'danger';
      s.gw1 = [{ text: 'INCR → 5, cho qua', tone: 'danger' }];
      s.gw2 = [{ text: 'INCR → 6, cho qua', tone: 'danger' }];
      s.pkts = [
        { key: 'r1', at: 'redis', layers: [{ text: 'gw1', tone: 'app' }, { text: 'INCR → 5', tone: 'danger' }], dy: -26 },
        { key: 'r2', at: 'redis', layers: [{ text: 'gw2', tone: 'app' }, { text: 'INCR → 6', tone: 'danger' }], dy: 4 },
      ];
      st('Check-then-act không nguyên tử → vượt limit', 'danger');
    },
  );

  r.step(
    {
      title: 'Sửa: gộp đọc-tính-ghi vào một script Lua',
      note: (
        <>
          <p>
            Redis thực thi lệnh trên <b>một luồng</b>; một script Lua chạy trọn vẹn, không lệnh nào chen vào giữa. Đọc, tính, ghi nằm trong
            cùng một script nên hai gateway buộc phải đi lần lượt: gw1 nhận lượt cuối, gw2 thấy 5 và bị chặn.
          </p>
          <p>
            Script lấy giờ bằng <code>redis.call("TIME")</code> thay vì nhận giờ từ gateway: 40 máy có đồng hồ lệch nhau vài ms tới vài giây, còn
            Redis là một đồng hồ duy nhất cho mỗi key. <code>EVALSHA</code> chỉ gửi mã băm của script, không gửi lại cả đoạn code.
          </p>
        </>
      ),
      code: at('limiter.lua', 'local t = redis.call("TIME")', M.lua),
      log: [log.ok('gw1: EVALSHA → allowed'), log.ok('gw2: EVALSHA → denied (đi sau)')],
    },
    () => {
      s.keys = M.keysAfter.map((x) => [...x]);
      s.keyHl = s.keys.length - 1;
      s.keyTone = 'ok';
      s.gw1 = [{ text: 'EVALSHA → 1 (qua)', tone: 'ok' }];
      s.gw2 = [{ text: 'EVALSHA → 0 (chặn)', tone: 'danger' }];
      s.pkts = [
        { key: 'r1', at: 'redis', layers: [{ text: 'gw1', tone: 'app' }, { text: 'EVALSHA ✓', tone: 'ok' }], dy: -26 },
        { key: 'r2', at: 'redis', layers: [{ text: 'gw2', tone: 'app' }, { text: 'EVALSHA ✗', tone: 'danger' }], dy: 4 },
      ];
      st('Một script = một thao tác nguyên tử, không còn khe hở', 'ok');
    },
  );

  /* ================= 7. Luồng request ================= */
  r.step(
    {
      title: 'Request đi vào: client k42 → LB → gateway #1',
      note: (
        <p>
          Giờ chạy đầy đủ một request ở giây 16 (cửa sổ 10–20, đã trôi 6 s). Gateway khớp luật <code>/v1/search</code> theo api_key, kiểm tra
          deny cache cục bộ (trống), rồi hỏi Redis.
        </p>
      ),
      code: 'gateway:@deny',
      log: log.net('GET /v1/search  X-API-Key: k42'),
    },
    () => {
      s.phase = 6;
      s.keys = M.keysBefore.map((x) => [...x]);
      s.keyHl = -1;
      s.keyTone = 'kernel';
      s.gw1 = [{ text: 'luật: 5 / 10s theo api_key', tone: 'app' }];
      s.gw2 = [];
      s.hl = ['client', 'lb', 'gw1'];
      s.pkts = [{ key: 'q1', at: 'gw1', layers: [{ text: 'GET', tone: 'app' }, { text: '/v1/search', tone: 'net' }], caption: 'k42' }];
      st('Luồng chính: một request được cho qua', 'app');
    },
  );

  r.step(
    {
      title: 'EVALSHA: Redis trả {cho qua, còn 0}',
      note: (
        <>
          <p>
            Một round-trip ~0.5 ms. Script ({M.short}) đọc trạng thái, quyết định, ghi lại, trả về ba số:{' '}
            <code>
              {'{'}1, {M.remaining}, {M.reset * 1000}
              {'}'}
            </code>{' '}
            = cho qua, còn {M.remaining} lượt, reset sau {M.reset} s.
          </p>
          <p className="muted">
            Gateway giữ sẵn pool kết nối tới mọi shard và có thể pipeline nhiều lệnh trên một kết nối, nên chi phí chủ yếu chỉ là RTT.
          </p>
        </>
      ),
      code: 'gateway:@evalfull',
      log: log.ok(`EVALSHA → {1, ${M.remaining}, ${M.reset * 1000}}`),
    },
    () => {
      s.hl = ['gw1', 'redis'];
      s.keys = M.keysAfter.map((x) => [...x]);
      s.keyHl = s.keys.length - 1;
      s.keyTone = 'ok';
      s.pkts = [{ key: 'q1', at: 'redis', layers: [{ text: 'EVALSHA', tone: 'kernel' }, { text: '→ 1', tone: 'ok' }], caption: '~0.5 ms' }];
    },
  );

  r.step(
    {
      title: 'Cho qua tới backend, kèm header',
      note: (
        <p>
          Gateway gắn <code>RateLimit-Remaining: {M.remaining}</code> và <code>RateLimit-Reset: {M.reset}</code> vào response, rồi chuyển tiếp.
          Client đọc được rằng nó vừa dùng lượt cuối, nên có thể tự chậm lại trước khi bị chặn.
        </p>
      ),
      code: 'gateway:@headers',
      log: log.ok(`200 · RateLimit-Remaining: ${M.remaining}`),
    },
    () => {
      s.hl = ['gw1', 'backend'];
      s.keyHl = -1;
      s.ok = 1;
      s.hdr = [
        ['HTTP', '200'],
        ['Limit', String(LIMIT)],
        ['Remaining', String(M.remaining)],
        ['Reset', `${M.reset} s`],
      ];
      s.hdrTone = 'ok';
      s.gw1 = [{ text: 'cho qua ✓', tone: 'ok' }];
      s.pkts = [{ key: 'q1', at: 'backend', layers: [{ text: 'GET', tone: 'app' }, { text: '/v1/search', tone: 'net' }], caption: 'đã qua limiter' }];
    },
  );

  r.step(
    {
      title: `Request kế tiếp: 429, Retry-After: ${M.reset}`,
      note: (
        <>
          <p>
            Cùng giây đó, k42 gửi thêm một request, LB đưa vào gw1. Script trả <code>{'{0, 0, …}'}</code>. Gateway trả{' '}
            <code>429 Too Many Requests</code> với <code>Retry-After: {M.reset}</code> và <b>không</b> gọi backend.
          </p>
          <p>
            Gateway ghi nhớ "k42 bị chặn tới lúc reset" vào <b>deny cache</b> cục bộ: các request tiếp theo của k42 trên máy này bị chặn ngay,
            không tốn round-trip Redis. Client đang spam thường gửi rất nhiều, nên cache này cắt được phần lớn tải lên Redis đúng lúc cần.
          </p>
        </>
      ),
      code: 'gateway:@denyset,@reject',
      log: log.warn(`429 · Retry-After: ${M.reset}`),
    },
    () => {
      s.hl = ['client', 'gw1', 'redis'];
      s.deny = 1;
      s.hdr = [
        ['HTTP', '429'],
        ['Remaining', '0'],
        ['Retry-After', String(M.reset)],
      ];
      s.hdrTone = 'danger';
      s.gw1 = [
        { text: 'EVALSHA → 0 (chặn)', tone: 'danger' },
        { text: `deny cache: k42 ${M.reset}s`, tone: 'kernel' },
      ];
      s.pkts = [{ key: 'q2', at: 'client', layers: [{ text: '429', tone: 'danger' }, { text: `Retry-After ${M.reset}`, tone: 'net' }] }];
      st('Bị chặn: trả 429 rẻ, backend không hề biết', 'danger');
    },
  );

  r.step(
    {
      title: 'Phương án khác: đếm cục bộ, đồng bộ mỗi 100 ms',
      note: (
        <>
          <p>
            Muốn bỏ hẳn round-trip khỏi đường nóng? Mỗi gateway đếm trong RAM rồi cứ 100 ms <code>INCRBY</code> phần chênh lên Redis, đọc lại
            tổng. Độ trễ ~0, Redis nhận ít lệnh hơn hàng chục lần.
          </p>
          <p>
            Cái giá: trong 100 ms đó các gateway <b>không thấy nhau</b>. Ở hình, gw1 cho qua 3, gw2 cho qua 2 trong khi Redis đã có 4: sau khi
            đồng bộ tổng là 9. Sai số tối đa ≈ số gateway × tốc độ một key × chu kỳ đồng bộ. Hợp cho luật lớn (10 000/phút), tệ cho luật nhỏ
            (5 lượt đăng nhập).
          </p>
        </>
      ),
      code: 'gateway:@batch',
      log: log.warn('local +3, +2 → sync → 9 > 5 (vượt tạm thời)'),
    },
    () => {
      s.hl = ['gw1', 'gw2', 'redis'];
      s.gw1 = [{ text: 'local k42: +3 (chưa sync)', tone: 'kernel' }];
      s.gw2 = [{ text: 'local k42: +2 (chưa sync)', tone: 'kernel' }];
      s.keys = [['rl:{k42}:1', '4 → 9', 'sau INCRBY']];
      s.keyHl = 0;
      s.keyTone = 'danger';
      s.pkts = [
        { key: 's1', at: 'redis', layers: [{ text: 'gw1', tone: 'app' }, { text: 'INCRBY 3', tone: 'kernel' }], dy: -26 },
        { key: 's2', at: 'redis', layers: [{ text: 'gw2', tone: 'app' }, { text: 'INCRBY 2', tone: 'kernel' }], dy: 4 },
      ];
      st('Nhanh hơn nhưng vượt limit tạm thời: đánh đổi độ chính xác lấy độ trễ', 'kernel');
    },
  );

  /* ================= 8. Sự cố ================= */
  if (down) {
    r.step(
      {
        title: 'Shard Redis chết: EVALSHA timeout sau 5 ms',
        note: (
          <>
            <p>
              Primary của shard chứa <code>rl:{'{k42}'}</code> mất kết nối. Gateway gửi EVALSHA và không nhận được trả lời; sau <b>5 ms</b>{' '}
              client Redis bỏ cuộc và ném lỗi. Nếu để timeout mặc định (vài giây), mọi request của mọi client trên shard đó treo theo: limiter
              biến thành nguyên nhân sự cố.
            </p>
          </>
        ),
        code: 'gateway:@catch',
        log: log.warn('EVALSHA timeout 5ms: shard 3 không phản hồi'),
      },
      () => {
        s.phase = 7;
        s.down = true;
        s.mode = 'Redis lỗi';
        s.hl = ['gw1', 'gw2', 'redis'];
        s.keys = [];
        s.keyHl = -1;
        s.gw1 = [{ text: 'EVALSHA: timeout 5 ms ✗', tone: 'danger' }];
        s.gw2 = [{ text: 'EVALSHA: timeout 5 ms ✗', tone: 'danger' }];
        s.pkts = [{ key: 'd1', at: 'redis', layers: [{ text: 'EVALSHA', tone: 'kernel' }, { text: 'timeout', tone: 'danger' }], caption: '5 ms' }];
        st('Redis chết: limiter phải quyết định ngay, không được treo', 'danger');
      },
    );

    r.step(
      {
        title: 'Fail open có giới hạn: circuit breaker + limit cục bộ',
        note: (
          <>
            <p>
              Sau vài lỗi liên tiếp, <a href="#/lesson/circuit-breaker">circuit breaker</a> mở: gateway ngừng gọi shard đó (không tốn 5 ms mỗi
              request nữa). Với luật <code>fail: open</code>, request vẫn được cho qua nhưng qua một limit cục bộ{' '}
              <code>limit / số gateway</code>: LB rải đều thì tổng xấp xỉ limit cũ.
            </p>
            <p>
              Fail open hợp lý cho API thường: chặn nhầm toàn bộ khách hàng trả tiền chỉ vì hạ tầng đếm bị hỏng là cái giá lớn hơn việc vài
              client vượt limit một lúc.
            </p>
          </>
        ),
        code: 'gateway:@fallback,@local',
        log: log.ok('breaker OPEN → fallback local 3/10s mỗi gateway'),
      },
      () => {
        s.mode = 'fail open (local)';
        s.ok = 2;
        s.hl = ['gw1', 'backend'];
        s.gw1 = [
          { text: 'breaker: OPEN', tone: 'danger' },
          { text: 'local k42: 1/3 → qua', tone: 'ok' },
        ];
        s.gw2 = [
          { text: 'breaker: OPEN', tone: 'danger' },
          { text: 'local k42: 0/3', tone: 'ok' },
        ];
        s.hdr = [
          ['HTTP', '200'],
          ['chế độ', 'fallback'],
        ];
        s.hdrTone = 'kernel';
        s.pkts = [{ key: 'd1', at: 'backend', layers: [{ text: 'GET', tone: 'app' }, { text: '/v1/search', tone: 'net' }], caption: 'fail open' }];
        st('Fail open: API sống tiếp, limit chỉ còn xấp xỉ', 'ok');
      },
    );

    r.step(
      {
        title: 'Fail closed cho luật nhạy cảm: /v1/login',
        note: (
          <>
            <p>
              Luật <code>POST /v1/login</code> (theo IP, 10/phút) đặt <code>fail: closed</code>. Nếu mở, kẻ tấn công chỉ cần chờ Redis gặp sự
              cố là được thử mật khẩu không giới hạn. Ở đây chặn nhầm người dùng thật vài phút ít hại hơn để lọt một đợt brute-force.
            </p>
            <p>
              Không có câu trả lời chung "open hay closed": quyết định <b>theo từng luật</b>, ghi trong cấu hình, và được duyệt cùng đội bảo
              mật.
            </p>
          </>
        ),
        code: 'gateway:@closed',
        log: log.warn('POST /v1/login → 429 (fail closed)'),
      },
      () => {
        s.mode = 'login: fail closed';
        s.deny = 2;
        s.hl = ['client', 'gw2'];
        s.gw2 = [
          { text: 'breaker: OPEN', tone: 'danger' },
          { text: '/login → fail closed', tone: 'danger' },
        ];
        s.hdr = [
          ['HTTP', '429'],
          ['Retry-After', '1'],
          ['luật', 'login'],
        ];
        s.hdrTone = 'danger';
        s.pkts = [{ key: 'd2', at: 'client', layers: [{ text: '429', tone: 'danger' }, { text: 'POST /login', tone: 'app' }], caption: 'fail closed' }];
        st('Fail closed: an toàn trước, tiện lợi sau, chỉ cho luật bảo mật', 'danger');
      },
    );

    r.step(
      {
        title: 'Redis hồi phục: replica lên primary, breaker đóng lại',
        note: (
          <>
            <p>
              Redis Cluster tự đưa replica lên làm primary sau vài giây. Breaker chuyển sang <b>half-open</b>, cho vài request thử; thành công
              thì đóng lại, mọi thứ quay về đếm chung.
            </p>
            <p className="muted">
              Replica nhận dữ liệu bất đồng bộ nên có thể thiếu vài lần INCR cuối: vài client được thêm vài lượt trong cửa sổ hiện tại. Với
              rate limit, sai số tạm thời như vậy chấp nhận được (khác hẳn với tiền, xem <a href="#/lesson/payment-system">Thanh toán</a>).
            </p>
          </>
        ),
        code: 'gateway:@eval',
        log: log.ok('failover xong · breaker CLOSED'),
      },
      () => {
        s.down = false;
        s.mode = 'bình thường';
        s.hl = ['gw1', 'gw2', 'redis'];
        s.keys = M.keysBefore.map((x) => [...x]);
        s.keyTone = 'kernel';
        s.gw1 = [{ text: 'breaker: CLOSED', tone: 'ok' }];
        s.gw2 = [{ text: 'breaker: CLOSED', tone: 'ok' }];
        s.pkts = [{ key: 'd3', at: 'redis', layers: [{ text: 'EVALSHA', tone: 'kernel' }, { text: '→ ok', tone: 'ok' }], caption: 'probe' }];
        st('Hồi phục: counter có thể thiếu vài lượt, chấp nhận được', 'ok');
      },
    );
  } else {
    r.step(
      {
        title: 'Câu hỏi bắt buộc: nếu Redis chết thì sao?',
        note: (
          <>
            <p>
              Người phỏng vấn gần như chắc chắn hỏi câu này. Hai lựa chọn: <b>fail open</b> (cho qua, có thể kèm limit cục bộ thô) hoặc{' '}
              <b>fail closed</b> (chặn hết). Cùng với đó: timeout ngắn (5 ms) và circuit breaker để không mỗi request đều chờ một Redis đã chết.
            </p>
            <p>
              Bật <b>Redis sập</b> trong Inputs để xem từng bước: timeout, breaker mở, fallback cục bộ cho API thường, fail closed cho đăng
              nhập, rồi hồi phục.
            </p>
          </>
        ),
        code: 'gateway:@catch,@closed,@fallback',
        log: log.app('fail open hay fail closed? → theo từng luật'),
      },
      () => {
        s.phase = 7;
        s.pkts = [];
        s.hl = ['redis'];
        s.gw1 = [];
        s.gw2 = [];
        s.keys = M.keysBefore.map((x) => [...x]);
        s.keyHl = -1;
        s.keyTone = 'kernel';
        st('Bật "Redis sập" để xem limiter xử lý sự cố', 'app');
      },
    );
  }

  r.step(
    {
      title: 'Đi sâu: điểm nghẽn và cách gỡ',
      note: (
        <ul>
          <li>
            <b>Hot key</b>: một client lớn gửi 50k req/s, mọi lệnh dồn vào một shard. Chữa: deny cache cục bộ, hoặc chia key thành vài
            sub-counter (<code>rl:{'{k42}'}:w:0..3</code>) cộng lại, hoặc đếm cục bộ + sync cho riêng key đó.
          </li>
          <li>
            <b>Nhiều region</b>: không gọi Redis xuyên đại dương. Mỗi region một Redis, chia limit theo tỉ lệ lưu lượng (vd 60/40), hoặc chấp
            nhận limit toàn cầu xấp xỉ bằng đồng bộ bất đồng bộ.
          </li>
          <li>
            <b>Nhiều luật trên một request</b> (theo IP và theo key): gộp trong một script để chỉ một round-trip.
          </li>
          <li>
            <b>Client thử lại dồn dập</b> sau 429: Retry-After + exponential backoff có jitter ở SDK (bài{' '}
            <a href="#/lesson/retry-backoff">Retry & backoff</a>).
          </li>
        </ul>
      ),
      log: log.app('deep dive: hot key, multi-region, nhiều luật, retry storm'),
    },
    () => {
      s.phase = 7;
      s.pkts = [];
      s.hl = ['redis', 'gw1', 'gw2'];
      s.gw1 = [];
      s.gw2 = [];
      st('Mỗi điểm nghẽn một cách gỡ cụ thể', 'app');
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Yêu cầu (nhanh, gần đúng, không thành điểm chết) → ước lượng ({k(E.peak)} req/s → {E.shards} shard; counter {gb(E.memCounter)} so
            với log {gb(E.memLog)}) → luật + header 429 → middleware trong gateway + Redis Cluster dùng chung → thuật toán → script Lua nguyên tử
            → deny cache → xử lý khi Redis chết.
          </p>
          <p>
            Bạn đã xem <b>{M.name}</b> ({nOk}/{TIMES.length} request qua, tối đa {mx.best} trong 10 s){' '}
            {down ? 'với Redis sập giữa chừng' : 'với Redis bình thường'}. Đổi Inputs để so sánh.
          </p>
        </>
      ),
      log: log.ok('thiết kế xong: distributed rate limiter'),
    },
    () => {
      s.hl = [];
      st(`Đang xem: ${M.short}${down ? ' + Redis sập' : ''}. Đổi Inputs để so sánh`, 'ok');
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const G: Record<Node, [number, number, number, number]> = {
  client: [15, 200, 105, 100],
  lb: [140, 200, 82, 100],
  gw1: [245, 52, 215, 180],
  gw2: [245, 275, 215, 180],
  redis: [490, 52, 255, 180],
  backend: [490, 245, 255, 92],
  rules: [490, 350, 255, 105],
};
const AT: Record<Node, [number, number]> = {
  client: [67, 280],
  lb: [181, 280],
  gw1: [352, 205],
  gw2: [352, 430],
  redis: [617, 200],
  backend: [617, 318],
  rules: [617, 435],
};
const WIRES: [Node, Node, [number, number], [number, number], number][] = [
  ['client', 'lb', [120, 250], [140, 250], 0],
  ['lb', 'gw1', [222, 235], [245, 160], 0],
  ['lb', 'gw2', [222, 265], [245, 340], 0],
  ['gw1', 'redis', [460, 120], [490, 120], 0],
  ['gw2', 'redis', [460, 295], [490, 215], 0],
  ['gw1', 'backend', [460, 215], [490, 275], 0],
  ['gw2', 'backend', [460, 320], [490, 310], 0],
  ['gw2', 'rules', [460, 410], [490, 410], 0],
];

function clampX(x: number, layers: PacketLayer[], caption?: string) {
  const w = Math.max(
    layers.reduce((a, l) => a + textWidth(typeof l === 'string' ? l : l.text) + 12, 0) + 6,
    caption ? textWidth(caption) + 12 : 0,
  );
  return Math.min(Math.max(x, w / 2 + 6), 954 - w / 2);
}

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
                padding: '2px 9px',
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

const card = (tone: Tone, on = true): CSSProperties => ({
  border: `${on ? 2 : 1.5}px solid var(--c-${tone})`,
  borderRadius: 12,
  padding: '6px 12px',
  background: 'var(--panel)',
  opacity: on ? 1 : 0.35,
});
const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 12 };

function ReqView({ req }: { req: number }) {
  const ul: CSSProperties = { margin: '4px 0 0', paddingLeft: 18 };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={card('dns')}>
          <b>Đề bài:</b> "40 node API gateway ở nhiều region. Mỗi API key tối đa N request/phút, mỗi IP tối đa M lần đăng nhập/phút. Thiết kế
          bộ giới hạn dùng chung."
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.8fr', gap: 10 }}>
          <div style={card('app', req >= 1)}>
            <b>Chức năng</b>
            <ul style={ul}>
              <li>Giới hạn theo API key / user / IP</li>
              <li>Luật riêng cho từng endpoint</li>
              <li>Sửa luật không cần deploy</li>
              <li>429 + header Remaining / Reset</li>
              <li>Retry-After để client tự chờ</li>
            </ul>
          </div>
          <div style={card('kernel', req >= 2)}>
            <b>Phi chức năng</b>
            <ul style={ul}>
              <li>Thêm ≤ 1–2 ms p99 cho mỗi request</li>
              <li>Đủ chính xác: không vượt gấp đôi</li>
              <li>Đúng trên NHIỀU gateway cùng lúc</li>
              <li>Limiter lỗi ≠ API chết</li>
              <li>Chịu ~400k req/s lúc cao điểm</li>
            </ul>
          </div>
          <div style={card('muted', req >= 1)}>
            <b>Ngoài phạm vi</b>
            <ul style={ul}>
              <li>Chống DDoS tầng mạng (L3/L4)</li>
              <li>Tính tiền theo lượt gọi</li>
              <li>Hàng đợi request bị chặn</li>
            </ul>
          </div>
        </div>
        <div style={{ ...card('ok', req >= 2), fontSize: 14 }}>
          <b>Câu hỏi nên hỏi lại:</b> giới hạn theo chiều nào? vượt một chút có sao không? limit toàn cầu hay theo region? khi hạ tầng đếm hỏng
          thì cho qua hay chặn? client là SDK của mình hay bên thứ ba?
        </div>
      </div>
    </Html>
  );
}

function EstView({ n }: { n: number }) {
  const th: CSSProperties = { textAlign: 'left', padding: '4px 8px', color: 'var(--muted)', fontWeight: 400 };
  const td: CSSProperties = { padding: '5px 8px', borderTop: '1px solid var(--line-2)', verticalAlign: 'top' };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ ...card('dns'), padding: '6px 10px' }}>
        <div style={{ marginBottom: 4 }}>
          <b>Giả định:</b> 40 gateway · cao điểm 400k req/s · 10 triệu key hoạt động mỗi phút · luật phổ biến 100/phút
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 120 }}>Đại lượng</th>
              <th style={{ ...th, width: 240 }}>Phép tính</th>
              <th style={{ ...th, width: 210 }}>Kết quả</th>
              <th style={th}>→ Hệ quả thiết kế</th>
            </tr>
          </thead>
          <tbody>
            {EST_ROWS.map((row, i) => (
              <tr
                key={row.what}
                style={{
                  opacity: i < n ? 1 : 0.15,
                  background: i >= n - 2 && i < n ? 'color-mix(in srgb, var(--c-dns) 14%, transparent)' : undefined,
                }}
              >
                <td style={td}>{row.what}</td>
                <td style={{ ...td, fontFamily: 'var(--mono)', fontSize: 12 }}>{row.calc}</td>
                <td style={{ ...td, fontWeight: 700 }}>{row.val}</td>
                <td style={td}>{row.so}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ ...card('muted'), marginTop: 10, fontSize: 14 }}>
        <b>Mẹo:</b> limiter nằm trên mọi request, nên "QPS của limiter = QPS của cả hệ thống". Hỏi ngay: mỗi request tốn mấy round-trip, mấy
        byte RAM cho mỗi key, và mỗi key sống bao lâu.
      </div>
    </Html>
  );
}

function ApiView({ hl }: { hl: 'rules' | 'keys' }) {
  const pre: CSSProperties = { ...mono, whiteSpace: 'pre', lineHeight: 1.5, margin: '4px 0 0' };
  return (
    <Html x={15} y={52} w={930} h={408}>
      <div style={{ display: 'grid', gridTemplateColumns: '1.15fr 1fr', gap: 12 }}>
        <div style={card('app', hl === 'rules')}>
          <b>rules.yaml</b> <span style={{ color: 'var(--muted)' }}>(rules service → đẩy xuống gateway)</span>
          <div style={pre}>
            {`- match: POST /v1/login   by: ip       10/phút    fail: closed
- match: /v1/search       by: api_key  100/phút   fail: open
- match: /v1/*            by: user_id  1000/giờ   fail: open`}
          </div>
          <div style={{ marginTop: 10 }}>
            <b>Khi bị chặn</b>
          </div>
          <div style={pre}>
            {`HTTP/1.1 429 Too Many Requests
RateLimit-Limit: 100
RateLimit-Remaining: 0
RateLimit-Reset: 23        ← giây tới khi có lượt mới
Retry-After: 23            ← chuẩn HTTP (RFC 9110)
{"error": "rate_limited"}`}
          </div>
          <div style={{ marginTop: 8, fontSize: 14, color: 'var(--muted)' }}>Request được qua cũng mang RateLimit-* để client tự điều tốc.</div>
        </div>
        <div style={card('kernel', hl === 'keys')}>
          <b>Key trong Redis Cluster</b>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 6, ...mono }}>
            <tbody>
              {[
                ['fixed', 'rl:{k42}:171', 'STRING'],
                ['log', 'rl:{k42}', 'ZSET ts'],
                ['sliding', 'rl:{k42}:171 + :170', '2 STRING'],
                ['token', 'rl:{k42}', 'HASH tokens,ts'],
              ].map((c) => (
                <tr key={c[0]}>
                  <td style={{ padding: '2px 4px', fontWeight: 700 }}>{c[0]}</td>
                  <td style={{ padding: '2px 4px' }}>{c[1]}</td>
                  <td style={{ padding: '2px 4px', color: 'var(--muted)' }}>{c[2]}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ marginTop: 8, fontSize: 14 }}>
            <span style={mono}>{'{k42}'}</span> = hash tag: Cluster chỉ băm phần trong ngoặc → mọi key của k42 cùng slot, một script chạm
            được tất cả.
          </div>
          <div style={{ marginTop: 8, fontSize: 14 }}>
            Mọi key có <span style={mono}>PEXPIRE</span>: tự biến mất khi client ngừng gọi.
          </div>
          <div style={{ marginTop: 8, fontSize: 14, color: 'var(--muted)' }}>Không có DB nào khác: trạng thái chỉ sống vài phút.</div>
        </div>
      </div>
    </Html>
  );
}

/* --- Timeline thuật toán --- */
const TX0 = 60;
const TX1 = 740;
const tx = (t: number) => TX0 + ((TX1 - TX0) * t) / 30;

function AlgoView({ s, algo }: { s: S; algo: Algo }) {
  const M = AM[algo];
  const sim = SIM[algo];
  const shown = sim.slice(0, s.algoN);
  const last = shown[shown.length - 1];
  const mx = maxIn(sim);
  const okN = shown.filter((d) => d.ok).length;
  const showWindows = algo === 'fixed' || algo === 'sliding';
  return (
    <>
      <Html x={15} y={50} w={930} h={58}>
        <div style={{ ...card('dns'), fontSize: 14, padding: '4px 12px' }}>
          <b>{M.name}</b> · luật {LIMIT} request / {WIN} s · client k42 · {M.value}
        </div>
      </Html>
      {showWindows &&
        [0, 1, 2].map((w) => (
          <g key={w}>
            <rect
              x={tx(w * WIN)}
              y={118}
              width={tx(WIN) - tx(0)}
              height={110}
              style={{ fill: w % 2 ? 'color-mix(in srgb, var(--c-net) 8%, transparent)' : 'color-mix(in srgb, var(--c-net) 3%, transparent)', stroke: 'var(--line-2)', strokeDasharray: '4 4' }}
            />
            <text x={tx(w * WIN) + 8} y={136} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
              cửa sổ {w}: [{w * WIN}s, {(w + 1) * WIN}s)
            </text>
          </g>
        ))}
      {!showWindows && (
        <text x={TX0} y={136} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
          {algo === 'log' ? 'không có cửa sổ cố định: mỗi request nhìn đúng 10 s ngay trước nó' : 'xô 5 token, nạp 0.5 token/s, không có cửa sổ'}
        </text>
      )}
      {last && algo !== 'token' && algo !== 'fixed' && (
        <rect
          x={tx(Math.max(0, last.t - WIN))}
          y={160}
          width={tx(last.t) - tx(Math.max(0, last.t - WIN))}
          height={56}
          rx={6}
          style={{ fill: 'color-mix(in srgb, var(--c-dns) 16%, transparent)', stroke: 'var(--c-dns)' }}
        />
      )}
      <line x1={TX0} y1={240} x2={TX1} y2={240} style={{ stroke: 'var(--line-2)', strokeWidth: 1.5 }} />
      {[0, 5, 10, 15, 20, 25, 30].map((t) => (
        <g key={t}>
          <line x1={tx(t)} y1={236} x2={tx(t)} y2={244} style={{ stroke: 'var(--line-2)' }} />
          <text x={tx(t)} y={258} textAnchor="middle" className="label mono" fontSize={11} style={{ fill: 'var(--muted)' }}>
            {t}s
          </text>
        </g>
      ))}
      {shown.map((d, i) => (
        <g key={i}>
          <circle cx={tx(d.t)} cy={200} r={9} style={{ fill: `var(--c-${d.ok ? 'ok' : 'danger'})`, opacity: 0.85 }} />
          <text x={tx(d.t)} y={204} textAnchor="middle" className="label" fontSize={11} style={{ fill: 'var(--bg)' }}>
            {d.ok ? '✓' : '✗'}
          </text>
          <text x={tx(d.t)} y={i % 2 ? 296 : 278} textAnchor="middle" className="label mono" fontSize={10.5} style={{ fill: `var(--c-${d.ok ? 'ok' : 'danger'})` }}>
            {d.v}
          </text>
        </g>
      ))}
      <Html x={758} y={112} w={190} h={196}>
        <div style={{ display: 'grid', gap: 8 }}>
          <MiniTable
            title="Kết quả"
            tone={algo === 'fixed' && s.algoN >= 11 ? 'danger' : 'ok'}
            head={[]}
            rows={[
              ['đã gửi', String(shown.length)],
              ['cho qua', String(okN)],
              ['bị chặn', String(shown.length - okN)],
              ['max / 10s', s.algoN >= TIMES.length ? String(mx.best) : '…'],
            ]}
          />
          <MiniTable title="Trạng thái / key" tone="kernel" head={[]} rows={[[M.mem]]} />
        </div>
      </Html>
      <Html x={15} y={312} w={930} h={150}>
        {s.algoTable ? (
          <div style={{ ...card('muted'), padding: '4px 10px' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
              <thead>
                <tr style={{ color: 'var(--muted)', textAlign: 'left' }}>
                  <th style={{ fontWeight: 400, padding: '2px 6px' }}>Thuật toán</th>
                  <th style={{ fontWeight: 400, padding: '2px 6px' }}>qua / chặn</th>
                  <th style={{ fontWeight: 400, padding: '2px 6px' }}>tối đa / 10 s</th>
                  <th style={{ fontWeight: 400, padding: '2px 6px' }}>RAM mỗi key</th>
                  <th style={{ fontWeight: 400, padding: '2px 6px' }}>Đặc điểm</th>
                </tr>
              </thead>
              <tbody>
                {ALGOS.map((a) => {
                  const d = SIM[a];
                  const ok = d.filter((x) => x.ok).length;
                  const sel = a === algo;
                  return (
                    <tr key={a} style={{ background: sel ? 'color-mix(in srgb, var(--c-dns) 16%, transparent)' : undefined, fontWeight: sel ? 700 : 400 }}>
                      <td style={{ padding: '2px 6px' }}>{AM[a].name}</td>
                      <td style={{ padding: '2px 6px', fontFamily: 'var(--mono)', fontSize: 12 }}>
                        {ok} / {d.length - ok}
                      </td>
                      <td style={{ padding: '2px 6px', fontFamily: 'var(--mono)', fontSize: 12, color: maxIn(d).best > LIMIT ? 'var(--c-danger)' : 'var(--c-ok)' }}>
                        {maxIn(d).best}
                      </td>
                      <td style={{ padding: '2px 6px' }}>{AM[a].mem}</td>
                      <td style={{ padding: '2px 6px' }}>
                        {a === 'fixed'
                          ? 'burst ×2 ở ranh giới'
                          : a === 'log'
                            ? 'chính xác, đắt RAM'
                            : a === 'sliding'
                              ? 'xấp xỉ tốt, rẻ'
                              : 'giữ tốc độ TB, cho burst'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div style={{ ...card('muted'), fontSize: 14 }}>
            <b>Cách hoạt động:</b> {M.how}
          </div>
        )}
      </Html>
    </>
  );
}

function SidePanel({ s, algo }: { s: S; algo: Algo }) {
  return (
    <Html x={760} y={52} w={190} h={408}>
      <div style={{ display: 'grid', gap: 8 }}>
        <MiniTable
          title="Luật đang áp"
          tone="app"
          head={[]}
          rows={[
            ['limit', `${LIMIT} / ${WIN} s`],
            ['theo', 'api_key'],
            ['algo', AM[algo].short],
          ]}
        />
        <MiniTable title="Response (RateLimit-*)" tone={s.hdrTone} head={[]} rows={s.hdr} empty="(chưa có)" />
        <MiniTable
          title="Đếm"
          tone="ok"
          head={[]}
          rows={[
            ['cho qua', String(s.ok)],
            ['bị chặn (429)', String(s.deny)],
          ]}
        />
        <MiniTable title="Chế độ" tone={s.mode === 'bình thường' ? 'muted' : 'danger'} head={[]} rows={[[s.mode]]} />
      </div>
    </Html>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const raw = String(inputs.algo ?? 'sliding');
  const algo: Algo = raw === 'fixed' || raw === 'log' || raw === 'token' ? raw : 'sliding';
  const on = (n: Node) => s.shown.includes(n);
  const h = (n: Node) => s.hl.includes(n);
  const box = (n: Node, title: string, sub: string, tone: Tone, children?: ReactNode, extra?: { dashed?: boolean; dim?: boolean }) => {
    if (!on(n)) return null;
    const [x, y, w, hh] = G[n];
    return (
      <Box key={n} x={x} y={y} w={w} h={hh} title={title} sub={sub} tone={tone} active={h(n)} dashed={extra?.dashed} dim={extra?.dim}>
        {children}
      </Box>
    );
  };
  const pills = (arr: Stat[]) => arr.map((pl, i) => <Pill key={i} x={10} y={50 + i * 26} text={pl.text} tone={pl.tone} />);

  return (
    <Stage label="Thiết kế rate limiter phân tán">
      <PhaseBar phase={s.phase} />
      {s.view === 'req' && <ReqView req={s.req} />}
      {s.view === 'est' && <EstView n={s.est} />}
      {s.view === 'api' && <ApiView hl={s.apiHl} />}
      {s.view === 'algo' && <AlgoView s={s} algo={algo} />}
      {s.view === 'arch' && (
        <>
          {WIRES.map(([a, b, f, t, bend]) =>
            on(a) && on(b) ? (
              <Wire
                key={a + b}
                from={f}
                to={t}
                bend={bend}
                tone={b === 'redis' ? (s.down ? 'danger' : 'kernel') : b === 'rules' ? 'dns' : 'net'}
                dashed={b === 'redis' && s.down}
                active={h(a) && h(b)}
              />
            ) : null,
          )}
          {box('client', 'Client', 'api_key k42', 'app')}
          {box('lb', 'LB', 'L4 / L7', 'net')}
          {box('gw1', 'Gateway #1', 'middleware rateLimit', 'app', pills(s.gw1))}
          {box('gw2', 'Gateway #2', '… tổng cộng 40 node', 'app', pills(s.gw2))}
          {box(
            'redis',
            'Redis Cluster',
            s.down ? '✗ primary shard 3 mất kết nối' : `${E.shards} shard + replica · Lua`,
            s.down ? 'danger' : 'kernel',
            <Html x={8} y={46} w={239} h={128}>
              {s.down ? (
                <div style={{ ...mono, color: 'var(--c-danger)', paddingTop: 20, textAlign: 'center' }}>không phản hồi</div>
              ) : (
                <table style={{ width: '100%', borderCollapse: 'collapse', ...mono, whiteSpace: 'nowrap' }}>
                  <tbody>
                    {s.keys.map((rw, i) => (
                      <tr
                        key={i}
                        style={{
                          borderTop: '1px solid color-mix(in srgb, var(--c-kernel) 30%, transparent)',
                          background: i === s.keyHl ? `color-mix(in srgb, var(--c-${s.keyTone}) 25%, transparent)` : undefined,
                        }}
                      >
                        <td style={{ padding: '2px 3px' }}>{rw[0]}</td>
                        <td style={{ padding: '2px 3px', fontWeight: 700 }}>{rw[1]}</td>
                        <td style={{ padding: '2px 3px', color: 'var(--muted)', fontSize: 10.5 }}>{rw[2]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Html>,
            { dashed: s.down },
          )}
          {box('backend', 'Backend API', 'chỉ nhận request đã qua limiter', 'ok')}
          {box(
            'rules',
            'Rules service',
            'luật + đẩy thay đổi xuống gateway',
            'dns',
            <Html x={8} y={46} w={239} h={52}>
              <div style={{ ...mono, fontSize: 11, lineHeight: 1.45 }}>
                <div>/v1/search · api_key · 5/10s · open</div>
                <div>/v1/login · ip · 10/phút · closed</div>
              </div>
            </Html>,
          )}
          {s.pkts.map((p) => (
            <Packet key={p.key} x={clampX(AT[p.at][0], p.layers, p.caption)} y={AT[p.at][1] + (p.dy ?? 0)} layers={p.layers} caption={p.caption} />
          ))}
          <SidePanel s={s} algo={algo} />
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

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>1. Làm rõ yêu cầu</h2>
      <p>
        Rate limiter phân tán là câu hỏi system design ngắn nhưng rất "đánh đổi": nó nằm trên đường đi của <b>mọi</b> request, nên vừa phải
        nhanh, vừa phải đúng trên nhiều máy, vừa không được trở thành điểm chết. Trước khi vẽ, chốt:
      </p>
      <ul>
        <li>
          <b>Giới hạn theo chiều nào</b>: API key (gói trả phí), user, IP (chưa đăng nhập), hay tổ hợp. Mỗi endpoint một luật.
        </li>
        <li>
          <b>Chính xác tới đâu</b>: vượt 1–2% trong chốc lát thường chấp nhận được; vượt gấp đôi thì không.
        </li>
        <li>
          <b>Phạm vi</b>: limit toàn cầu hay theo region? Có cần hàng đợi cho request bị chặn không (thường là không: trả 429 và để client tự
          chờ)?
        </li>
        <li>
          <b>Khi hạ tầng đếm hỏng</b>: cho qua (fail open) hay chặn (fail closed)?
        </li>
      </ul>

      <h2>2. Ước lượng</h2>
      <table>
        <thead>
          <tr>
            <th>Đại lượng</th>
            <th>Phép tính</th>
            <th>Kết quả</th>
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
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Hai con số dẫn dắt thiết kế: <b>số lệnh Redis mỗi giây bằng đúng QPS của cả hệ thống</b> (vì vậy cần Redis Cluster và deny cache), và{' '}
        <b>RAM mỗi key</b> (loại sliding log khỏi luật lớn).
      </p>

      <h2>3. API và dữ liệu</h2>
      <pre>
        <code>{`# luật (rules service, đẩy xuống gateway)
- match: POST /v1/login   by: ip       10/phút    fail: closed
- match: /v1/search       by: api_key  100/phút   fail: open

# response
200 OK                      RateLimit-Limit: 100  RateLimit-Remaining: 37  RateLimit-Reset: 23
429 Too Many Requests       RateLimit-Remaining: 0  Retry-After: 23

# Redis: key có hash tag, luôn có TTL
rl:{k42}:171  → 37          (fixed / sliding counter)
rl:{k42}      → ZSET ts     (sliding log)
rl:{k42}      → HASH {tokens, ts}   (token bucket)`}</code>
      </pre>
      <p>
        Header: nhiều API dùng <code>X-RateLimit-Limit/Remaining/Reset</code>; IETF đang chuẩn hoá thành <code>RateLimit-Policy</code> và{' '}
        <code>RateLimit</code> (bản nháp đã đổi tên vài lần). <code>Retry-After</code> là header chuẩn của HTTP. Quan trọng hơn tên header là{' '}
        <b>có</b> thông tin để client tự điều tốc.
      </p>

      <h2>4. Kiến trúc</h2>
      <p>
        Client → LB → <b>API gateway</b> (middleware rate limit chạy trong tiến trình) → Redis Cluster (trạng thái dùng chung) → backend. Rules
        service lưu luật và đẩy xuống gateway; gateway luôn đọc luật từ RAM. Đặt limiter <b>trong</b> gateway thay vì một service riêng để
        không thêm một hop mạng cho mọi request. Liên quan: <a href="#/lesson/api-gateway">API gateway</a>,{' '}
        <a href="#/lesson/stateless-scaling">Stateless scaling</a>, <a href="#/lesson/redis-cache">Redis</a>.
      </p>

      <h2>5. Đi sâu: chọn thuật toán</h2>
      <table>
        <thead>
          <tr>
            <th>Thuật toán</th>
            <th>Trạng thái</th>
            <th>Độ chính xác</th>
            <th>Khi nào dùng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Fixed window</td>
            <td>1 counter</td>
            <td>Burst tới ~2× ở ranh giới cửa sổ</td>
            <td>Hạn mức thô theo ngày/giờ (quota), nơi burst không quan trọng</td>
          </tr>
          <tr>
            <td>Sliding log</td>
            <td>1 timestamp mỗi request</td>
            <td>Chính xác tuyệt đối</td>
            <td>Luật nhỏ, quan trọng (OTP, đăng nhập)</td>
          </tr>
          <tr>
            <td>Sliding window counter</td>
            <td>2 counter</td>
            <td>Xấp xỉ, sai số nhỏ (giả định request cửa sổ trước rải đều)</td>
            <td>Mặc định tốt cho API gateway</td>
          </tr>
          <tr>
            <td>Token bucket</td>
            <td>tokens + timestamp</td>
            <td>Giữ tốc độ trung bình, cho burst tới dung tích</td>
            <td>Khi muốn cho phép burst có kiểm soát (AWS, Stripe dùng biến thể này)</td>
          </tr>
          <tr>
            <td>Leaky bucket</td>
            <td>hàng đợi</td>
            <td>Đầu ra đều tuyệt đối</td>
            <td>Làm mượt lưu lượng ra (gọi API bên thứ ba), ít dùng để chặn</td>
          </tr>
        </tbody>
      </table>
      <p>
        Trên dòng 14 request ở mô phỏng: fixed window để lọt {maxIn(SIM.fixed).best} request trong một khoảng 10 giây (luật là {LIMIT}), sliding
        log đúng {maxIn(SIM.log).best}, sliding counter {maxIn(SIM.sliding).best}, token bucket {maxIn(SIM.token).best} (vì nó vốn cho burst 5
        cộng phần nạp lại). Xem thêm <a href="#/lesson/rate-limiting">Rate limiting</a> cho từng thuật toán trên một máy.
      </p>

      <h2>6. Đi sâu: tính nguyên tử</h2>
      <p>
        <code>GET</code> rồi <code>INCR</code> là check-then-act: hai gateway cùng đọc 4, cùng cho qua, counter thành 6. Cách sửa:
      </p>
      <ul>
        <li>
          <b>Script Lua</b> (<code>EVAL/EVALSHA</code>, hoặc <code>FUNCTION</code> ở Redis 7): Redis chạy script trọn vẹn trên một luồng, không
          lệnh nào chen vào. Lựa chọn phổ biến nhất.
        </li>
        <li>
          <b>INCR trước, so sau</b> (fixed window): <code>INCR</code> tự nó nguyên tử; nếu kết quả &gt; limit thì chặn. Đủ cho thuật toán chỉ có
          một counter.
        </li>
        <li>
          <b>WATCH/MULTI/EXEC</b>: optimistic, phải thử lại khi xung đột, tệ đúng lúc tải cao.
        </li>
      </ul>
      <p>
        Lấy giờ bằng <code>redis.call("TIME")</code> trong script: 40 gateway có đồng hồ lệch nhau, còn mỗi key chỉ có một Redis primary.
      </p>

      <h2>7. Đánh đổi: độ trễ và độ chính xác</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Độ trễ thêm</th>
            <th>Sai số</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Mỗi request 1 EVALSHA</td>
            <td>~0.5 ms (1 RTT)</td>
            <td>~0 (trừ sai số của thuật toán)</td>
          </tr>
          <tr>
            <td>+ deny cache cục bộ</td>
            <td>0 cho client đang bị chặn</td>
            <td>Không thêm (chỉ cache quyết định "chặn" tới lúc reset)</td>
          </tr>
          <tr>
            <td>Đếm cục bộ, sync mỗi 100 ms</td>
            <td>~0</td>
            <td>≈ số gateway × tốc độ key × chu kỳ sync</td>
          </tr>
          <tr>
            <td>Chỉ đếm cục bộ (limit / N)</td>
            <td>0</td>
            <td>Lớn khi LB rải không đều; hợp làm fallback</td>
          </tr>
        </tbody>
      </table>

      <h2>8. Sự cố: Redis chết</h2>
      <ul>
        <li>
          <b>Timeout ngắn</b> (vài ms) và <a href="#/lesson/circuit-breaker">circuit breaker</a>: không để mọi request chờ một Redis đã chết.
        </li>
        <li>
          <b>Fail open</b> (kèm limit cục bộ thô <code>limit / số gateway</code>) cho API thông thường: limiter hỏng không được kéo API sập.
        </li>
        <li>
          <b>Fail closed</b> cho luật bảo mật (đăng nhập, OTP, reset mật khẩu): không cho kẻ tấn công cơ hội brute-force khi hạ tầng có sự cố.
        </li>
        <li>
          Failover sang replica mất vài giây và có thể mất vài INCR cuối (replication bất đồng bộ): vài client được thêm vài lượt. Chấp nhận
          được với rate limit; theo dõi bằng metric "đang ở chế độ fallback".
        </li>
      </ul>

      <h2>9. Điểm nghẽn khác</h2>
      <ul>
        <li>
          <b>Hot key</b>: một khách hàng lớn dồn mọi lệnh vào một shard → deny cache, chia sub-counter, hoặc đếm cục bộ + sync cho riêng key đó.
        </li>
        <li>
          <b>Đa region</b>: Redis riêng mỗi region, chia limit theo tỉ lệ lưu lượng; limit toàn cầu chính xác tuyệt đối gần như luôn quá đắt.
        </li>
        <li>
          <b>Retry storm</b>: client thử lại ngay khi nhận 429 → SDK phải tôn trọng Retry-After và dùng backoff có jitter (
          <a href="#/lesson/retry-backoff">Retry & backoff</a>).
        </li>
      </ul>

      <h2>Đơn giản hoá trong mô phỏng</h2>
      <ul>
        <li>Luật {LIMIT} request / {WIN} giây và 2 gateway thay cho 100/phút và 40 gateway, để nhìn được từng request.</li>
        <li>
          Script tạo key bên trong (<code>KEYS[1] .. ":" .. cur</code>). Chạy được trên Cluster nhờ hash tag, nhưng đúng chuẩn thì mọi key nên
          được truyền qua <code>KEYS</code>.
        </li>
        <li>Độ trễ, số shard, RAM là số tròn để nhẩm; hãy đo trên hạ tầng của bạn bằng <code>redis-benchmark</code>.</li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Mỗi gateway tự đếm là đủ."</b> LB rải request nên limit thực tế bị nhân với số gateway.
        </li>
        <li>
          <b>"Dùng INCR thì luôn an toàn."</b> Chỉ khi quyết định dựa trên kết quả của chính lệnh INCR đó. GET rồi INCR là race.
        </li>
        <li>
          <b>"Rate limit chống được DDoS."</b> Nó chống lạm dụng ở tầng ứng dụng. Lũ lưu lượng tầng mạng phải chặn sớm hơn (CDN, WAF, nhà cung
          cấp mạng).
        </li>
        <li>
          <b>"Fail closed cho an toàn."</b> Với API thông thường, fail closed nghĩa là một sự cố Redis biến thành sự cố toàn bộ sản phẩm.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Xem header rate limit của một API thật
curl -sI https://api.github.com/users/octocat | grep -i ratelimit

# Thử script sliding counter trên Redis local
redis-cli SCRIPT LOAD "$(cat limiter.lua)"
redis-cli EVALSHA <sha> 1 "rl:{k42}" 5 10000 req-1

# Xem key và TTL
redis-cli --scan --pattern 'rl:*' | head
redis-cli PTTL "rl:{k42}:171"

# Độ trễ thực tế tới Redis
redis-cli --latency -h redis.internal`}</code>
      </pre>
      <p>
        Bài liên quan trong chặng: <a href="#/lesson/url-shortener">URL shortener</a>, <a href="#/lesson/notification-system">Hệ thống thông
        báo</a>, <a href="#/lesson/payment-system">Thanh toán</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'rate-limiter-design',
  section: 'design',
  level: 'Senior',
  order: 764,
  title: 'System design: rate limiter phân tán',
  short: 'Thiết kế rate limiter',
  summary: 'Thiết kế dịch vụ giới hạn request cho nhiều API gateway: thuật toán, lưu trạng thái trong Redis, độ chính xác và độ trễ.',
  code: [
    { name: 'estimate', lang: 'go', source: '', variants: EST, caption: 'Ước lượng tải, RAM, độ trễ' },
    { name: 'limiter.lua', lang: 'text', source: LUA, caption: 'Script Lua chạy nguyên tử trong Redis' },
    { name: 'gateway', lang: 'go', source: '', variants: GW, caption: 'Middleware trong API gateway' },
  ],
  inputs: [
    {
      key: 'algo',
      label: 'Thuật toán',
      type: 'select',
      options: [
        { value: 'sliding', label: 'Sliding window counter (Lua)' },
        { value: 'fixed', label: 'Fixed window counter' },
        { value: 'log', label: 'Sliding log (ZSET)' },
        { value: 'token', label: 'Token bucket' },
      ],
    },
    { key: 'down', label: 'Redis sập giữa chừng', type: 'toggle', hint: 'Xem timeout, circuit breaker, fail open / fail closed' },
  ],
  defaults: { algo: 'sliding', down: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Client / gateway / request' },
    { tone: 'kernel', label: 'Redis (trạng thái dùng chung)' },
    { tone: 'net', label: 'Load balancer' },
    { tone: 'dns', label: 'Luật / bước hiện tại' },
    { tone: 'ok', label: 'Cho qua / backend' },
    { tone: 'danger', label: 'Bị chặn (429) / race / Redis lỗi' },
  ],
};

export default lesson;
