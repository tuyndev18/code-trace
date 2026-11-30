import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Pill, Slots, Stage, Wire, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Algo = 'token' | 'fixed' | 'sliding' | 'redis';
type Pattern = 'steady' | 'burst' | 'boundary';

const LIMIT = 5;
const WIN = 10; // giây
const RATE = LIMIT / WIN; // 0.5 token / giây

const PATTERNS: Record<Pattern, { t: number; n: number }[]> = {
  steady: Array.from({ length: 12 }, (_, i) => ({ t: i, n: 1 })),
  burst: [
    { t: 0, n: 8 },
    { t: 1, n: 2 },
    { t: 3, n: 1 },
    { t: 6, n: 1 },
    { t: 10, n: 4 },
    { t: 11, n: 3 },
    { t: 16, n: 2 },
  ],
  boundary: [
    { t: 2, n: 1 },
    { t: 9.5, n: 4 },
    { t: 10.5, n: 5 },
    { t: 12, n: 1 },
    { t: 15, n: 1 },
    { t: 18, n: 2 },
  ],
};

const ALGO_NAME: Record<Algo, string> = {
  token: 'Token bucket',
  fixed: 'Fixed window',
  sliding: 'Sliding window counter',
  redis: 'Fixed window trên Redis (3 instance)',
};

interface Seg {
  t: string;
  tone?: Tone;
  hl?: boolean;
}
interface Req {
  id: string;
  t: number;
  ok: boolean | null;
}
interface S {
  now: number | null;
  reqs: Req[];
  /** token bucket */
  tokens: number;
  tokNote: { refill: string; took: string };
  /** fixed window (cũng dùng cho redis): kết quả từng request trong khung hiện tại */
  win: number;
  winMarks: boolean[];
  prevSummary: string;
  /** sliding window counter */
  sl: { prev: number; curr: number; elapsed: number; est: number };
  /** phân tán */
  inst: number[];
  instHl: number[];
  instGhost: (boolean | null)[];
  redisN: number;
  redisOn: boolean;
  /** hiển thị */
  calcTitle: string;
  calc: Seg[][];
  resp: { title: string; tone: Tone; rows: Seg[][] } | null;
  client: { sent: string; got: string; tone: Tone };
  ok: number;
  rej: number;
  ghostOk: number;
  peak: number | null;
  focus: boolean;
}

/* ---------------- Code ---------------- */

const RL: CodeFile['variants'] = {
  go: {
    file: 'ratelimit.go',
    source: `// ratelimit.go: middleware net/http, 5 request / 10 giây cho mỗi user
const Limit, Window = 5, 10 * time.Second «config»
const Rate = Limit / 10.0 // = 0.5 token mỗi giây «config»

type bucket struct{ tokens float64; last time.Time }
type result struct{ ok bool; remaining int; retry time.Duration }
var buckets = map[string]*bucket{} // userID → xô
var counters = map[string]int{}    // "userID:khung" → số request
var mu sync.Mutex

// 1) Token bucket: xô chứa tối đa Limit token, nạp đều Rate
func tokenBucket(key string, now time.Time) result { «tb»
	b, ok := buckets[key] «tb»
	if !ok { b = &bucket{Limit, now}; buckets[key] = b } «tb»
	b.tokens = math.Min(Limit, b.tokens+now.Sub(b.last).Seconds()*Rate) // nạp bù «tb,tbRefill»
	b.last = now «tb»
	if b.tokens >= 1 { «tbTake»
		b.tokens-- // lấy 1 token «tbTake»
		return result{true, int(b.tokens), 0} «tbTake»
	}
	return result{false, 0, time.Duration((1 - b.tokens) / Rate * float64(time.Second))} «tbDeny»
}

// 2) Fixed window: đếm theo khung cố định [0s,10s), [10s,20s), ...
func fixedWindow(key string, now time.Time) result { «fw»
	win := now.UnixMilli() / Window.Milliseconds() «fw,fwWin»
	k := fmt.Sprintf("%s:%d", key, win) «fw,fwWin»
	counters[k]++ // đếm cả request bị chặn «fw,fwCount»
	if n := counters[k]; n <= Limit { «fwOk»
		return result{true, Limit - n, 0} «fwOk»
	}
	return result{false, 0, time.Duration((win+1)*Window.Milliseconds()-now.UnixMilli()) * time.Millisecond} «fwDeny»
}

// 3) Sliding window counter: khung trước tính theo phần còn chồng lên
func slidingWindow(key string, now time.Time) result { «sw»
	win := now.UnixMilli() / Window.Milliseconds() «swEst»
	prev := counters[fmt.Sprintf("%s:%d", key, win-1)] «swEst»
	curr := counters[fmt.Sprintf("%s:%d", key, win)] «swEst»
	elapsed := float64(now.UnixMilli()%Window.Milliseconds()) / float64(Window.Milliseconds()) // 0..1 của khung này «swEst»
	estimate := float64(prev)*(1-elapsed) + float64(curr) «swEst»
	if estimate >= Limit { «swDeny»
		return result{false, 0, Window / Limit} // ước lượng «swDeny»
	}
	counters[fmt.Sprintf("%s:%d", key, win)] = curr + 1 «swOk»
	return result{true, max(0, int(Limit-estimate-1)), 0} «swOk»
}

func RateLimit(algo func(string, time.Time) result, next http.Handler) http.Handler { «mw»
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { «mw»
		mu.Lock(); res := algo(userID(r), time.Now()); mu.Unlock() «mw»
		w.Header().Set("RateLimit-Limit", strconv.Itoa(Limit)) «mw,headers»
		w.Header().Set("RateLimit-Remaining", strconv.Itoa(res.remaining)) «mw,headers»
		if res.ok { next.ServeHTTP(w, r); return } «mw»
		w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(res.retry.Seconds())))) // giây «mw,deny429»
		http.Error(w, \`{"error":"too_many_requests"}\`, http.StatusTooManyRequests) «mw,deny429»
	}) «mw»
}

// mux.Handle("/api/", RateLimit(tokenBucket, api)) // hoặc fixedWindow, slidingWindow «mw»
`,
  },
  node: {
    file: 'ratelimit.ts',
    source: `// ratelimit.ts: middleware Express, 5 request / 10 giây cho mỗi user
const LIMIT = 5, WINDOW_MS = 10_000; «config»
const RATE = LIMIT / WINDOW_MS;          // = 0.5 token mỗi giây «config»
type Result = { ok: boolean; remaining: number; retryMs?: number };
const buckets = new Map<string, { tokens: number; last: number }>(); // userId → xô
const counters = new Map<string, number>(); // "userId:khung" → số request

// 1) Token bucket: xô chứa tối đa LIMIT token, nạp đều RATE
function tokenBucket(key: string, now: number): Result { «tb»
  const b = buckets.get(key) ?? { tokens: LIMIT, last: now }; «tb»
  b.tokens = Math.min(LIMIT, b.tokens + (now - b.last) * RATE); // nạp bù «tb,tbRefill»
  b.last = now; «tb»
  buckets.set(key, b); «tb»
  if (b.tokens >= 1) { «tbTake»
    b.tokens -= 1;                                     // lấy 1 token «tbTake»
    return { ok: true, remaining: Math.floor(b.tokens) }; «tbTake»
  }
  return { ok: false, remaining: 0, retryMs: (1 - b.tokens) / RATE }; «tbDeny»
}

// 2) Fixed window: đếm theo khung cố định [0s,10s), [10s,20s), ...
function fixedWindow(key: string, now: number): Result { «fw»
  const win = Math.floor(now / WINDOW_MS); «fw,fwWin»
  const k = key + ":" + win; «fw,fwWin»
  const n = (counters.get(k) ?? 0) + 1;      // đếm cả request bị chặn «fw,fwCount»
  counters.set(k, n); «fw,fwCount»
  if (n <= LIMIT) return { ok: true, remaining: LIMIT - n }; «fwOk»
  return { ok: false, remaining: 0, retryMs: (win + 1) * WINDOW_MS - now }; «fwDeny»
}

// 3) Sliding window counter: khung trước tính theo phần còn chồng lên
function slidingWindow(key: string, now: number): Result { «sw»
  const win = Math.floor(now / WINDOW_MS); «swEst»
  const prev = counters.get(key + ":" + (win - 1)) ?? 0; «swEst»
  const curr = counters.get(key + ":" + win) ?? 0; «swEst»
  const elapsed = (now % WINDOW_MS) / WINDOW_MS;     // 0..1 của khung này «swEst»
  const estimate = prev * (1 - elapsed) + curr; «swEst»
  if (estimate >= LIMIT) «swDeny»
    return { ok: false, remaining: 0, retryMs: WINDOW_MS / LIMIT }; // ước lượng «swDeny»
  counters.set(key + ":" + win, curr + 1); «swOk»
  return { ok: true, remaining: Math.max(0, Math.floor(LIMIT - estimate - 1)) }; «swOk»
}

function rateLimit(algo: (key: string, now: number) => Result): RequestHandler { «mw»
  return (req, res, next) => { «mw»
    const r = algo(req.user.id, Date.now()); «mw»
    res.set("RateLimit-Limit", String(LIMIT)); «mw,headers»
    res.set("RateLimit-Remaining", String(r.remaining)); «mw,headers»
    if (r.ok) return next(); «mw»
    res.set("Retry-After", String(Math.ceil(r.retryMs! / 1000))); // giây «mw,deny429»
    res.status(429).json({ error: "too_many_requests" }); «mw,deny429»
  }; «mw»
}

app.use("/api", rateLimit(tokenBucket)); // hoặc fixedWindow, slidingWindow «mw»
`,
  },
  java: {
    file: 'RateLimitInterceptor.java',
    source: `// RateLimitInterceptor.java: Spring HandlerInterceptor, 5 request / 10 giây cho mỗi user
@Component
class RateLimitInterceptor implements HandlerInterceptor {
  static final int LIMIT = 5; static final long WINDOW_MS = 10_000; «config»
  static final double RATE = (double) LIMIT / WINDOW_MS;          // = 0.5 token mỗi giây «config»
  record Bucket(double tokens, long last) {}
  record Result(boolean ok, int remaining, long retryMs) {}
  final Map<String, Bucket> buckets = new HashMap<>();    // userId → xô
  final Map<String, Integer> counters = new HashMap<>();  // "userId:khung" → số request

  // 1) Token bucket: xô chứa tối đa LIMIT token, nạp đều RATE
  Result tokenBucket(String key, long now) { «tb»
    Bucket b = buckets.getOrDefault(key, new Bucket(LIMIT, now)); «tb»
    double tokens = Math.min(LIMIT, b.tokens() + (now - b.last()) * RATE); // nạp bù «tb,tbRefill»
    if (tokens >= 1) { «tbTake»
      buckets.put(key, new Bucket(tokens - 1, now));      // lấy 1 token «tbTake»
      return new Result(true, (int) (tokens - 1), 0); «tbTake»
    }
    buckets.put(key, new Bucket(tokens, now)); «tbDeny»
    return new Result(false, 0, (long) ((1 - tokens) / RATE)); «tbDeny»
  }

  // 2) Fixed window: đếm theo khung cố định [0s,10s), [10s,20s), ...
  Result fixedWindow(String key, long now) { «fw»
    long win = now / WINDOW_MS; «fw,fwWin»
    int n = counters.merge(key + ":" + win, 1, Integer::sum);   // đếm cả request bị chặn «fw,fwCount»
    if (n <= LIMIT) return new Result(true, LIMIT - n, 0); «fwOk»
    return new Result(false, 0, (win + 1) * WINDOW_MS - now); «fwDeny»
  }

  // 3) Sliding window counter: khung trước tính theo phần còn chồng lên
  Result slidingWindow(String key, long now) { «sw»
    long win = now / WINDOW_MS; «swEst»
    int prev = counters.getOrDefault(key + ":" + (win - 1), 0); «swEst»
    int curr = counters.getOrDefault(key + ":" + win, 0); «swEst»
    double elapsed = (double) (now % WINDOW_MS) / WINDOW_MS;     // 0..1 của khung này «swEst»
    double estimate = prev * (1 - elapsed) + curr; «swEst»
    if (estimate >= LIMIT) «swDeny»
      return new Result(false, 0, WINDOW_MS / LIMIT);            // ước lượng «swDeny»
    counters.put(key + ":" + win, curr + 1); «swOk»
    return new Result(true, Math.max(0, (int) (LIMIT - estimate - 1)), 0); «swOk»
  }

  @Override
  public synchronized boolean preHandle(HttpServletRequest req, HttpServletResponse res, Object h) throws IOException { «mw»
    Result r = tokenBucket(req.getRemoteUser(), System.currentTimeMillis()); // hoặc fixedWindow, slidingWindow «mw»
    res.setHeader("RateLimit-Limit", String.valueOf(LIMIT)); «mw,headers»
    res.setHeader("RateLimit-Remaining", String.valueOf(r.remaining())); «mw,headers»
    if (r.ok()) return true; «mw»
    res.setHeader("Retry-After", String.valueOf((r.retryMs() + 999) / 1000)); // giây «mw,deny429»
    res.sendError(429, "too_many_requests"); «mw,deny429»
    return false; «mw»
  }
}
`,
  },
  csharp: {
    file: 'RateLimit.cs',
    source: `// RateLimit.cs: middleware ASP.NET Core, 5 request / 10 giây cho mỗi user
const int Limit = 5; const long WindowMs = 10_000; «config»
const double Rate = (double)Limit / WindowMs;         // = 0.5 token mỗi giây «config»
var buckets = new Dictionary<string, (double Tokens, long Last)>(); // userId → xô
var counters = new Dictionary<string, int>();         // "userId:khung" → số request

// 1) Token bucket: xô chứa tối đa Limit token, nạp đều Rate
Result TokenBucket(string key, long now) { «tb»
    var (tokens, last) = buckets.GetValueOrDefault(key, (Limit, now)); «tb»
    tokens = Math.Min(Limit, tokens + (now - last) * Rate); // nạp bù «tb,tbRefill»
    if (tokens >= 1) { «tbTake»
        buckets[key] = (tokens - 1, now);             // lấy 1 token «tbTake»
        return new(true, (int)(tokens - 1), 0); «tbTake»
    }
    buckets[key] = (tokens, now); «tbDeny»
    return new(false, 0, (long)((1 - tokens) / Rate)); «tbDeny»
}

// 2) Fixed window: đếm theo khung cố định [0s,10s), [10s,20s), ...
Result FixedWindow(string key, long now) { «fw»
    var k = $"{key}:{now / WindowMs}"; «fw,fwWin»
    var n = counters[k] = counters.GetValueOrDefault(k) + 1; // đếm cả request bị chặn «fw,fwCount»
    if (n <= Limit) return new(true, Limit - n, 0); «fwOk»
    return new(false, 0, (now / WindowMs + 1) * WindowMs - now); «fwDeny»
}

// 3) Sliding window counter: khung trước tính theo phần còn chồng lên
Result SlidingWindow(string key, long now) { «sw»
    var win = now / WindowMs; «swEst»
    var prev = counters.GetValueOrDefault($"{key}:{win - 1}"); «swEst»
    var curr = counters.GetValueOrDefault($"{key}:{win}"); «swEst»
    var elapsed = (double)(now % WindowMs) / WindowMs; // 0..1 của khung này «swEst»
    var estimate = prev * (1 - elapsed) + curr; «swEst»
    if (estimate >= Limit) «swDeny»
        return new(false, 0, WindowMs / Limit);        // ước lượng «swDeny»
    counters[$"{key}:{win}"] = curr + 1; «swOk»
    return new(true, Math.Max(0, (int)(Limit - estimate - 1)), 0); «swOk»
}

app.UseWhen(ctx => ctx.Request.Path.StartsWithSegments("/api"), api => api.Use(async (ctx, next) => { «mw»
    Result r; «mw»
    lock (counters) r = TokenBucket(ctx.User.Identity!.Name!, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()); // hoặc FixedWindow, SlidingWindow «mw»
    ctx.Response.Headers["RateLimit-Limit"] = Limit.ToString(); «mw,headers»
    ctx.Response.Headers["RateLimit-Remaining"] = r.Remaining.ToString(); «mw,headers»
    if (r.Ok) { await next(); return; } «mw»
    ctx.Response.Headers.RetryAfter = ((r.RetryMs + 999) / 1000).ToString(); // giây «mw,deny429»
    ctx.Response.StatusCode = 429; «mw,deny429»
    await ctx.Response.WriteAsJsonAsync(new { error = "too_many_requests" }); «mw,deny429»
})); «mw»

record Result(bool Ok, int Remaining, long RetryMs);
`,
  },
  rust: {
    file: 'ratelimit.rs',
    source: `// ratelimit.rs: middleware axum, 5 request / 10 giây cho mỗi user
const LIMIT: f64 = 5.0; const WINDOW_MS: u64 = 10_000; «config»
const RATE: f64 = LIMIT / WINDOW_MS as f64;         // = 0.5 token mỗi giây «config»
#[derive(Default)]
struct Limiter { buckets: HashMap<String, (f64, u64)>, counters: HashMap<String, u32> }
struct Res { ok: bool, remaining: u32, retry_ms: u64 }

// 1) Token bucket: xô chứa tối đa LIMIT token, nạp đều RATE
fn token_bucket(st: &mut Limiter, key: &str, now: u64) -> Res { «tb»
    let (tokens, last) = st.buckets.get(key).copied().unwrap_or((LIMIT, now)); «tb»
    let tokens = LIMIT.min(tokens + (now - last) as f64 * RATE); // nạp bù «tb,tbRefill»
    if tokens >= 1.0 { «tbTake»
        st.buckets.insert(key.into(), (tokens - 1.0, now)); // lấy 1 token «tbTake»
        return Res { ok: true, remaining: (tokens - 1.0) as u32, retry_ms: 0 }; «tbTake»
    }
    st.buckets.insert(key.into(), (tokens, now)); «tbDeny»
    Res { ok: false, remaining: 0, retry_ms: ((1.0 - tokens) / RATE) as u64 } «tbDeny»
}

// 2) Fixed window: đếm theo khung cố định [0s,10s), [10s,20s), ...
fn fixed_window(st: &mut Limiter, key: &str, now: u64) -> Res { «fw»
    let win = now / WINDOW_MS; «fw,fwWin»
    let n = st.counters.entry(format!("{key}:{win}")).or_insert(0); «fw,fwCount»
    *n += 1;                                         // đếm cả request bị chặn «fw,fwCount»
    if *n <= LIMIT as u32 { return Res { ok: true, remaining: LIMIT as u32 - *n, retry_ms: 0 }; } «fwOk»
    Res { ok: false, remaining: 0, retry_ms: (win + 1) * WINDOW_MS - now } «fwDeny»
}

// 3) Sliding window counter: khung trước tính theo phần còn chồng lên
fn sliding_window(st: &mut Limiter, key: &str, now: u64) -> Res { «sw»
    let win = now / WINDOW_MS; «swEst»
    let prev = *st.counters.get(&format!("{key}:{}", win - 1)).unwrap_or(&0) as f64; «swEst»
    let curr = *st.counters.get(&format!("{key}:{win}")).unwrap_or(&0); «swEst»
    let elapsed = (now % WINDOW_MS) as f64 / WINDOW_MS as f64; // 0..1 của khung này «swEst»
    let estimate = prev * (1.0 - elapsed) + curr as f64; «swEst»
    if estimate >= LIMIT { «swDeny»
        return Res { ok: false, remaining: 0, retry_ms: WINDOW_MS / 5 }; // ước lượng «swDeny»
    }
    st.counters.insert(format!("{key}:{win}"), curr + 1); «swOk»
    Res { ok: true, remaining: (LIMIT - estimate - 1.0).max(0.0) as u32, retry_ms: 0 } «swOk»
}

async fn rate_limit(State(lim): State<Arc<Mutex<Limiter>>>, user: User, req: Request, next: Next) -> Response { «mw»
    let r = token_bucket(&mut lim.lock().unwrap(), &user.id, now_ms()); // hoặc fixed_window, sliding_window «mw»
    let mut res = if r.ok { next.run(req).await } else { «mw»
        let mut res = (StatusCode::TOO_MANY_REQUESTS, Json(json!({ "error": "too_many_requests" }))).into_response(); «mw,deny429»
        res.headers_mut().insert("Retry-After", r.retry_ms.div_ceil(1000).into()); // giây «mw,deny429»
        res «mw»
    };
    res.headers_mut().insert("RateLimit-Limit", (LIMIT as u32).into()); «mw,headers»
    res.headers_mut().insert("RateLimit-Remaining", r.remaining.into()); «mw,headers»
    res «mw»
}
// Router::new().nest("/api", api).layer(from_fn_with_state(lim, rate_limit)) «mw»
`,
  },
};

const REDIS: CodeFile['variants'] = {
  go: {
    file: 'redislimit.go',
    source: `// redislimit.go: 3 instance API dùng chung bộ đếm trong Redis (go-redis)
var rdb = redis.NewClient(&redis.Options{Addr: os.Getenv("REDIS_ADDR")})
const Limit, WindowMs = 5, 10_000 «config»

// ❌ map trong RAM: mỗi instance đếm riêng → giới hạn thật = 5 × 3
// var counters = map[string]int{} «ram»

// ⚠ INCR rồi PEXPIRE: hai lệnh riêng, KHÔNG nguyên tử
func hitNaive(ctx context.Context, key string) int64 { «naive»
	n, _ := rdb.Incr(ctx, key).Result() // key chưa có → 1 «naive»
	if n == 1 { rdb.PExpire(ctx, key, WindowMs*time.Millisecond) } // crash ở đây → key không TTL «naive»
	return n «naive»
} «naive»

// ✅ Lua: Redis chạy trọn script, không lệnh nào chen vào giữa
var hit = redis.NewScript(\`local n = redis.call("INCR", KEYS[1]) «lua»
  if n == 1 then redis.call("PEXPIRE", KEYS[1], ARGV[1]) end «lua»
  return n\`) «lua»

func limit(next http.Handler) http.Handler { «limit»
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		win := time.Now().UnixMilli() / WindowMs «win»
		n, _ := hit.Run(r.Context(), rdb, []string{fmt.Sprintf("rl:%s:%d", userID(r), win)}, WindowMs).Int64() «hit»
		w.Header().Set("RateLimit-Remaining", strconv.FormatInt(max(0, Limit-n), 10)) «remaining»
		if n <= Limit { next.ServeHTTP(w, r); return } «ok»
		waitMs := (win+1)*WindowMs - time.Now().UnixMilli() «wait»
		w.Header().Set("Retry-After", strconv.FormatInt((waitMs+999)/1000, 10)) «wait»
		http.Error(w, \`{"error":"too_many_requests"}\`, http.StatusTooManyRequests) «deny»
	})
}
`,
  },
  node: {
    file: 'redis-limit.ts',
    source: `// redis-limit.ts: 3 instance API dùng chung bộ đếm trong Redis (ioredis)
import Redis from "ioredis";
const redis = new Redis(process.env.REDIS_URL!);
const LIMIT = 5, WINDOW_MS = 10_000; «config»

// ❌ Map trong RAM: mỗi instance đếm riêng → giới hạn thật = 5 × 3
// const counters = new Map<string, number>(); «ram»

// ⚠ INCR rồi PEXPIRE: hai lệnh riêng, KHÔNG nguyên tử
async function hitNaive(key: string) { «naive»
  const n = await redis.incr(key);                  // key chưa có → 1 «naive»
  if (n === 1) await redis.pexpire(key, WINDOW_MS); // crash ở đây → key không TTL «naive»
  return n; «naive»
} «naive»

// ✅ Lua: Redis chạy trọn script, không lệnh nào chen vào giữa
redis.defineCommand("hit", { numberOfKeys: 1, «lua»
  lua: \`local n = redis.call("INCR", KEYS[1]) «lua»
        if n == 1 then redis.call("PEXPIRE", KEYS[1], ARGV[1]) end «lua»
        return n\`, «lua»
});

async function limit(req: Request, res: Response, next: NextFunction) { «limit»
  const win = Math.floor(Date.now() / WINDOW_MS); «win»
  const n: number = await (redis as any).hit("rl:" + req.user.id + ":" + win, WINDOW_MS); «hit»
  res.set("RateLimit-Remaining", String(Math.max(0, LIMIT - n))); «remaining»
  if (n <= LIMIT) return next(); «ok»
  const waitMs = (win + 1) * WINDOW_MS - Date.now(); «wait»
  res.set("Retry-After", String(Math.ceil(waitMs / 1000))); «wait»
  res.status(429).json({ error: "too_many_requests" }); «deny»
}
`,
  },
  java: {
    file: 'RedisRateLimiter.java',
    source: `// RedisRateLimiter.java: 3 instance API dùng chung bộ đếm trong Redis (Spring Data Redis)
@Component
class RedisRateLimiter implements HandlerInterceptor {
  static final long LIMIT = 5, WINDOW_MS = 10_000; «config»
  @Autowired StringRedisTemplate redis;

  // ❌ Map trong RAM: mỗi instance đếm riêng → giới hạn thật = 5 × 3
  // final Map<String, Integer> counters = new ConcurrentHashMap<>(); «ram»

  // ⚠ INCR rồi PEXPIRE: hai lệnh riêng, KHÔNG nguyên tử
  long hitNaive(String key) { «naive»
    long n = redis.opsForValue().increment(key);                // key chưa có → 1 «naive»
    if (n == 1) redis.expire(key, Duration.ofMillis(WINDOW_MS)); // crash ở đây → key không TTL «naive»
    return n; «naive»
  } «naive»

  // ✅ Lua: Redis chạy trọn script, không lệnh nào chen vào giữa
  static final RedisScript<Long> HIT = RedisScript.of(""" «lua»
      local n = redis.call("INCR", KEYS[1]) «lua»
      if n == 1 then redis.call("PEXPIRE", KEYS[1], ARGV[1]) end «lua»
      return n""", Long.class); «lua»

  @Override
  public boolean preHandle(HttpServletRequest req, HttpServletResponse res, Object h) throws IOException { «limit»
    long win = System.currentTimeMillis() / WINDOW_MS; «win»
    long n = redis.execute(HIT, List.of("rl:" + req.getRemoteUser() + ":" + win), String.valueOf(WINDOW_MS)); «hit»
    res.setHeader("RateLimit-Remaining", String.valueOf(Math.max(0, LIMIT - n))); «remaining»
    if (n <= LIMIT) return true; «ok»
    long waitMs = (win + 1) * WINDOW_MS - System.currentTimeMillis(); «wait»
    res.setHeader("Retry-After", String.valueOf((waitMs + 999) / 1000)); «wait»
    res.sendError(429, "too_many_requests"); «deny»
    return false;
  }
}
`,
  },
  csharp: {
    file: 'RedisLimit.cs',
    source: `// RedisLimit.cs: 3 instance API dùng chung bộ đếm trong Redis (StackExchange.Redis)
var redis = ConnectionMultiplexer.Connect(builder.Configuration["Redis"]!).GetDatabase();
const long Limit = 5, WindowMs = 10_000; «config»

// ❌ Dictionary trong RAM: mỗi instance đếm riêng → giới hạn thật = 5 × 3
// var counters = new Dictionary<string, int>(); «ram»

// ⚠ INCR rồi PEXPIRE: hai lệnh riêng, KHÔNG nguyên tử
async Task<long> HitNaive(string key) { «naive»
    var n = await redis.StringIncrementAsync(key);               // key chưa có → 1 «naive»
    if (n == 1) await redis.KeyExpireAsync(key, TimeSpan.FromMilliseconds(WindowMs)); // crash ở đây → key không TTL «naive»
    return n; «naive»
} «naive»

// ✅ Lua: Redis chạy trọn script, không lệnh nào chen vào giữa
const string Hit = """ «lua»
    local n = redis.call("INCR", KEYS[1]) «lua»
    if n == 1 then redis.call("PEXPIRE", KEYS[1], ARGV[1]) end «lua»
    return n «lua»
    """; «lua»

app.Use(async (ctx, next) => { «limit»
    var win = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() / WindowMs; «win»
    var n = (long)await redis.ScriptEvaluateAsync(Hit, [(RedisKey)$"rl:{ctx.User.Identity!.Name}:{win}"], [WindowMs]); «hit»
    ctx.Response.Headers["RateLimit-Remaining"] = Math.Max(0, Limit - n).ToString(); «remaining»
    if (n <= Limit) { await next(); return; } «ok»
    var waitMs = (win + 1) * WindowMs - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); «wait»
    ctx.Response.Headers.RetryAfter = ((waitMs + 999) / 1000).ToString(); «wait»
    ctx.Response.StatusCode = 429; «deny»
    await ctx.Response.WriteAsJsonAsync(new { error = "too_many_requests" }); «deny»
});
`,
  },
  rust: {
    file: 'redis_limit.rs',
    source: `// redis_limit.rs: 3 instance API dùng chung bộ đếm trong Redis (redis-rs + axum)
const LIMIT: i64 = 5; const WINDOW_MS: i64 = 10_000; «config»

// ❌ HashMap trong RAM: mỗi instance đếm riêng → giới hạn thật = 5 × 3
// static COUNTERS: LazyLock<Mutex<HashMap<String, i64>>> = ...; «ram»

// ⚠ INCR rồi PEXPIRE: hai lệnh riêng, KHÔNG nguyên tử
async fn hit_naive(con: &mut MultiplexedConnection, key: &str) -> RedisResult<i64> { «naive»
    let n: i64 = con.incr(key, 1).await?;                  // key chưa có → 1 «naive»
    if n == 1 { con.pexpire::<_, ()>(key, WINDOW_MS).await?; } // crash ở đây → key không TTL «naive»
    Ok(n) «naive»
} «naive»

// ✅ Lua: Redis chạy trọn script, không lệnh nào chen vào giữa
static HIT: LazyLock<Script> = LazyLock::new(|| Script::new(r#"local n = redis.call("INCR", KEYS[1]) «lua»
    if n == 1 then redis.call("PEXPIRE", KEYS[1], ARGV[1]) end «lua»
    return n"#)); «lua»

async fn limit(State(mut con): State<MultiplexedConnection>, user: User, req: Request, next: Next) -> Response { «limit»
    let win = now_ms() / WINDOW_MS; «win»
    let n: i64 = HIT.key(format!("rl:{}:{win}", user.id)).arg(WINDOW_MS).invoke_async(&mut con).await.unwrap(); «hit»
    let remaining = (LIMIT - n).max(0); «remaining»
    let mut res = if n <= LIMIT { next.run(req).await } else { «ok»
        let wait_ms = (win + 1) * WINDOW_MS - now_ms(); «wait»
        let mut r = (StatusCode::TOO_MANY_REQUESTS, Json(json!({ "error": "too_many_requests" }))).into_response(); «deny»
        r.headers_mut().insert("Retry-After", ((wait_ms + 999) / 1000).into()); «wait»
        r
    };
    res.headers_mut().insert("RateLimit-Remaining", remaining.into()); «remaining»
    res
}
`,
  },
};

const num = (x: number) => String(Math.round(x * 100) / 100);
const g = (t: string, tone?: Tone, hl?: boolean): Seg => ({ t, tone, hl });
const row = (...xs: (string | Seg)[]): Seg[] => xs.map((x) => (typeof x === 'string' ? { t: x } : x));
const sec = (x: number) => `${num(x)}s`;

/** Số request được qua nhiều nhất trong một cửa sổ trượt 10 s bất kỳ. */
function peakOf(reqs: Req[]): number {
  const ts = reqs.filter((q) => q.ok).map((q) => q.t);
  let m = 0;
  for (const a of ts) m = Math.max(m, ts.filter((b) => b >= a && b < a + WIN).length);
  return m;
}

function respRows(ok: boolean, remaining: number, retry: number): S['resp'] {
  return ok
    ? {
        title: 'Response gần nhất',
        tone: 'ok',
        rows: [row(g('HTTP/1.1 200 OK', 'ok')), row('RateLimit-Limit: 5'), row('RateLimit-Remaining: ', g(String(remaining), 'app', true)), row(''), row(g('{ "items": [ … ] }', 'muted'))],
      }
    : {
        title: 'Response gần nhất',
        tone: 'danger',
        rows: [
          row(g('HTTP/1.1 429 Too Many Requests', 'danger')),
          row('RateLimit-Limit: 5'),
          row('RateLimit-Remaining: 0'),
          row('Retry-After: ', g(String(retry), 'danger', true)),
          row(''),
          row(g('{ "error": "too_many_requests" }', 'muted')),
        ],
      };
}

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const algo = (['token', 'fixed', 'sliding', 'redis'].includes(String(inputs.algo)) ? String(inputs.algo) : 'token') as Algo;
  const pattern = (['steady', 'burst', 'boundary'].includes(String(inputs.pattern)) ? String(inputs.pattern) : 'burst') as Pattern;
  const groups = PATTERNS[pattern];
  let rid = 0;
  const r = recorder<S>({
    now: null,
    reqs: groups.flatMap((gr) => Array.from({ length: gr.n }, () => ({ id: `r${rid++}`, t: gr.t, ok: null }))),
    tokens: LIMIT,
    tokNote: { refill: '', took: '' },
    win: 0,
    winMarks: [],
    prevSummary: '',
    sl: { prev: 0, curr: 0, elapsed: 0, est: 0 },
    inst: [0, 0, 0],
    instHl: [],
    instGhost: [null, null, null],
    redisN: 0,
    redisOn: false,
    calcTitle: 'Tính toán ở bước này',
    calc: [row(g('(chưa có request)', 'muted'))],
    resp: null,
    client: { sent: 'chưa gửi', got: '', tone: 'muted' },
    ok: 0,
    rej: 0,
    ghostOk: 0,
    peak: null,
    focus: false,
  });
  const s = r.state;
  const isRedis = algo === 'redis';

  /* ---------- Mở đầu ---------- */
  r.step({
    title: 'Giới hạn: 5 request / 10 giây cho mỗi user',
    note: (
      <>
        <p>
          API <code>/api</code> cho mỗi user tối đa <b>5 request trong 10 giây</b>. Vượt quá thì trả <code>429 Too Many Requests</code>{' '}
          kèm <code>Retry-After</code>, thay vì để một client "ồn ào" (script lỗi lặp vô hạn, bot dò mật khẩu, khách hàng gọi quá đà)
          chiếm hết CPU, connection pool và DB của mọi người khác.
        </p>
        <p>
          Kịch bản: <b>{ALGO_NAME[algo]}</b>, kiểu gửi{' '}
          <b>{pattern === 'steady' ? 'đều đặn 1 request/giây' : pattern === 'burst' ? 'dồn cục (8 request cùng lúc)' : 'dồn sát mốc chuyển khung 10 s'}</b>. Dòng
          thời gian phía trên cho thấy trước các request sẽ tới (chấm rỗng).
        </p>
      </>
    ),
    code: isRedis ? 'redis-limit:@config' : 'ratelimit:@config',
    log: log.app(`limit=5/10s, ${ALGO_NAME[algo]}, pattern=${pattern}`),
  });

  if (algo === 'token') {
    r.step(
      {
        title: 'Token bucket: xô 5 token, nạp 0.5 token/giây',
        note: (
          <>
            <p>
              Mỗi user có một "xô" chứa tối đa <b>5 token</b>. Mỗi request lấy đi 1 token; hết token thì bị 429. Token được nạp lại đều
              đặn <b>0.5 token/giây</b> (5 token mỗi 10 giây), nhưng không bao giờ vượt quá sức chứa.
            </p>
            <p>
              Hai tham số tách bạch: <b>tốc độ trung bình</b> (rate) và <b>độ dồn cho phép</b> (capacity). Không có timer nào chạy nền:
              mỗi khi request tới, code tính bù số token đã "rỉ" vào kể từ lần trước. Chỉ cần lưu 2 số cho mỗi user.
            </p>
          </>
        ),
        code: 'ratelimit:@tb',
        log: log.app('bucket{tokens=5, last=now}'),
      },
      (s) => {
        s.focus = true;
        s.calc = [row('tokens = ', g('5', 'app', true), ' / 5'), row('nạp: ', g('+0.5 token mỗi giây', 'net'))];
      },
    );
  } else if (algo === 'fixed') {
    r.step(
      {
        title: 'Fixed window: đếm trong từng khung 10 giây',
        note: (
          <p>
            Thời gian được cắt thành các khung cố định <code>[0s, 10s)</code>, <code>[10s, 20s)</code>... Mỗi khung có một bộ đếm riêng
            (key <code>"42:0"</code>, <code>"42:1"</code>). Request thứ 6 trở đi trong cùng khung bị 429, chờ tới đầu khung sau. Đơn giản
            nhất: một số nguyên cho mỗi user mỗi khung.
          </p>
        ),
        code: 'ratelimit:@fw',
        log: log.app('counters["42:0"] = 0'),
      },
      (s) => {
        s.focus = true;
        s.calc = [row('khung = floor(t / 10)'), row('cho qua nếu ', g('đếm ≤ 5', 'app', true))];
      },
    );
  } else if (algo === 'sliding') {
    r.step(
      {
        title: 'Sliding window counter: trộn khung trước theo tỉ lệ',
        note: (
          <>
            <p>
              Vẫn đếm theo khung 10 s như fixed window, nhưng khi quyết định thì nhìn vào <b>10 giây vừa qua</b>: lấy số request của khung
              trước nhân với phần còn chồng lên cửa sổ trượt, cộng số của khung này.
            </p>
            <p>
              <code>ước tính = prev × (1 − elapsed) + curr</code>. Ví dụ ở giây 10.5: khung trước còn chồng 95%. Chỉ tốn 2 bộ đếm,
              gần đúng như lưu từng timestamp (sliding log) mà rẻ hơn nhiều.
            </p>
          </>
        ),
        code: 'ratelimit:@sw,@swEst',
        log: log.app('estimate = prev*(1-elapsed) + curr'),
      },
      (s) => {
        s.focus = true;
        s.calc = [row('ước tính = prev × (1 − elapsed) + curr'), row('cho qua nếu ', g('ước tính < 5', 'app', true))];
      },
    );
  } else {
    r.step(
      {
        title: '3 instance sau load balancer: đếm ở đâu?',
        note: (
          <>
            <p>
              API chạy 3 instance (<code>api-1..3</code>), load balancer chia request lần lượt (round-robin). Nếu mỗi instance đếm bằng
              một map/dictionary trong RAM, mỗi cái chỉ thấy khoảng 1/3 số request: giới hạn thực tế thành <b>5 × 3 = 15</b>, và còn đổi
              theo số instance khi autoscale.
            </p>
            <p>
              Cách đúng: một bộ đếm <b>chung</b> trong Redis. Ở đây dùng fixed window, key <code>rl:42:&lt;khung&gt;</code>. Mỗi bước
              bạn sẽ thấy cả hai: Redis quyết định thật, còn chữ "RAM" trong mỗi instance là thứ sẽ xảy ra nếu đếm riêng.
            </p>
          </>
        ),
        code: 'redis-limit:@ram',
        log: log.app('3 instance, Redis dùng chung'),
      },
      (s) => {
        s.focus = true;
        s.redisOn = true;
        s.calc = [row('key = rl:42:', g('floor(t / 10)', 'app')), row('Redis: ', g('INCR', 'kernel', true), ' + ', g('PEXPIRE', 'kernel', true), ' (trong Lua)')];
      },
    );
  }

  r.step(
    {
      title: 'Middleware đứng trước handler, đếm theo user id',
      note: (
        <>
          <p>
            Limiter là một middleware chạy <b>trước</b> handler thật: request bị chặn không chạm tới DB hay logic nghiệp vụ, nên 429 rất
            rẻ. Request được qua thì chuyển tiếp cho handler kế tiếp (<code>next()</code> trong Express, <code>next.ServeHTTP</code> trong Go, <code>return true</code> trong interceptor Spring…); mọi response đều mang <code>RateLimit-Limit</code> và{' '}
            <code>RateLimit-Remaining</code> để client tự biết mình còn bao nhiêu.
          </p>
          <p>
            Key đếm là <code>req.user.id</code> (user đã đăng nhập). Với endpoint chưa đăng nhập như <code>/login</code> thì đếm theo IP
            và theo email đích. Chọn sai key là sai cả giới hạn: đếm theo IP thì cả văn phòng sau một NAT bị chặn chung.
          </p>
        </>
      ),
      code: isRedis ? 'redis-limit:@limit,@win,@hit,@remaining,@ok' : 'ratelimit:@mw',
      log: log.app(isRedis ? 'app.use("/api", limit)' : `app.use("/api", rateLimit(${algo === 'token' ? 'tokenBucket' : algo === 'fixed' ? 'fixedWindow' : 'slidingWindow'}))`),
    },
    (s) => {
      s.focus = false;
    },
  );

  /* ---------- Các đợt request ---------- */
  const tb = { tokens: LIMIT, last: groups[0].t };
  const fixedCounts = new Map<number, number>();
  const slCounts = new Map<number, number>();
  const localCounts = [new Map<number, number>(), new Map<number, number>(), new Map<number, number>()];
  let reqIdx = 0; // để round-robin
  let lastRej: { retry: number; t: number } | null = null;
  let curWin = 0;

  for (const gr of groups) {
    const t = gr.t;
    const win = Math.floor(t / WIN);
    const results: boolean[] = [];
    let retry = 0;
    let remaining = 0;
    const calc: Seg[][] = [];
    let story: ReactNode = null;
    let codeRef = '';
    const newWin = win !== curWin;
    const prevWinSummary = s.winMarks.length ? `khung trước: ${s.winMarks.filter(Boolean).length} qua, ${s.winMarks.filter((x) => !x).length} bị 429` : '';

    if (algo === 'token') {
      const before = tb.tokens;
      const dt = t - tb.last;
      tb.tokens = Math.min(LIMIT, tb.tokens + dt * RATE);
      tb.last = t;
      const refilled = tb.tokens - before;
      const afterRefill = tb.tokens;
      for (let i = 0; i < gr.n; i++) {
        if (tb.tokens >= 1) {
          tb.tokens -= 1;
          results.push(true);
        } else {
          if (!results.some((x) => !x)) retry = Math.ceil((1 - tb.tokens) / RATE);
          results.push(false);
        }
      }
      remaining = Math.floor(tb.tokens);
      const took = results.filter(Boolean).length;
      calc.push(
        row(`trôi qua ${num(dt)}s → nạp `, g(`+${num(refilled)}`, 'net', true), dt * RATE > refilled + 1e-9 ? g(' (xô đã đầy)', 'muted') : ''),
        row('tokens = min(5, ', num(before), ' + ', num(refilled), ') = ', g(num(afterRefill), 'app', true)),
        row(`${gr.n} request, lấy được `, g(String(took), took ? 'kernel' : 'danger'), ' → còn ', g(num(tb.tokens), 'app', true)),
      );
      if (results.some((x) => !x)) calc.push(row(g(`thiếu token: Retry-After = ⌈(1 − ${num(tb.tokens)}) / 0.5⌉ = ${retry}s`, 'danger')));
      story =
        took === gr.n ? (
          <>
            Từ lần trước đã trôi qua {num(dt)} s nên xô được nạp thêm {num(refilled)} token
            {dt * RATE > refilled + 1e-9 ? ' (đã chạm sức chứa 5, phần dư bị bỏ)' : ''}. Đủ token cho cả {gr.n} request.
          </>
        ) : (
          <>
            Xô có {num(afterRefill)} token: {took} request đầu lấy được token, {gr.n - took} request còn lại gặp xô {took ? 'rỗng' : 'chưa đủ 1 token'} và nhận{' '}
            <b>429</b>. Retry-After = {retry} s: đúng thời gian để xô rỉ đủ 1 token.
          </>
        );
      codeRef = took === gr.n ? 'ratelimit:@tbTake' : 'ratelimit:@tbRefill,@tbDeny';
      s.tokNote = { refill: `nạp +${num(refilled)}`, took: took ? `lấy −${took}` : 'không đủ 1 token' };
      s.tokens = tb.tokens;
    } else if (algo === 'fixed') {
      let n = fixedCounts.get(win) ?? 0;
      for (let i = 0; i < gr.n; i++) {
        n++;
        if (n <= LIMIT) results.push(true);
        else {
          if (!results.some((x) => !x)) retry = Math.ceil((win + 1) * WIN - t);
          results.push(false);
        }
      }
      fixedCounts.set(win, n);
      remaining = Math.max(0, LIMIT - n);
      calc.push(
        row(`khung = floor(${num(t)} / 10) = `, g(String(win), 'app', true), `  [${win * WIN}s, ${(win + 1) * WIN}s)`),
        row(`đếm["42:${win}"] = `, g(String(n), n > LIMIT ? 'danger' : 'app', true), ' / 5'),
      );
      if (newWin) calc.unshift(row(g('khung mới → bộ đếm bắt đầu từ 0', 'net')));
      if (results.some((x) => !x)) calc.push(row(g(`vượt 5: Retry-After = ${(win + 1) * WIN} − ${num(t)} = ${retry}s`, 'danger')));
      const okN = results.filter(Boolean).length;
      story = (
        <>
          {newWin && <>Sang khung mới [{win * WIN}s, {(win + 1) * WIN}s): bộ đếm về 0, bất kể khung trước vừa đầy. </>}
          Bộ đếm khung {win} lên {n}. {okN === gr.n ? <>Cả {gr.n} request đều trong giới hạn.</> : <>{okN} request qua, {gr.n - okN} request bị <b>429</b>, phải chờ {retry} s tới đầu khung sau.</>}
          {pattern === 'boundary' && t === 10.5 && (
            <>
              {' '}
              <b>Chú ý:</b> 1 giây trước vừa có 4 request được cho qua, giờ thêm 5 nữa: <b>9 request trong 1 giây</b>, gần gấp đôi giới
              hạn. Đó là điểm yếu kinh điển của fixed window ở mốc chuyển khung.
            </>
          )}
        </>
      );
      codeRef = okN === gr.n ? 'ratelimit:@fwWin,@fwCount,@fwOk' : 'ratelimit:@fwCount,@fwDeny';
    } else if (algo === 'sliding') {
      const prev = slCounts.get(win - 1) ?? 0;
      let curr = slCounts.get(win) ?? 0;
      const elapsed = (t % WIN) / WIN;
      let est = prev * (1 - elapsed) + curr;
      const est0 = est;
      for (let i = 0; i < gr.n; i++) {
        est = prev * (1 - elapsed) + curr;
        if (est >= LIMIT) {
          if (!results.some((x) => !x)) retry = Math.ceil(WIN / LIMIT);
          results.push(false);
        } else {
          curr++;
          results.push(true);
        }
      }
      slCounts.set(win, curr);
      const estAfter = prev * (1 - elapsed) + curr;
      remaining = Math.max(0, Math.floor(LIMIT - estAfter));
      const okN = results.filter(Boolean).length;
      calc.push(
        row(`prev = ${prev}, curr = ${curr - okN}, elapsed = ${num(elapsed)}`),
        row('ước tính = ', `${prev} × ${num(1 - elapsed)} + ${curr - okN} = `, g(num(est0), est0 >= LIMIT ? 'danger' : 'app', true)),
      );
      if (gr.n > 1 || okN === 0) calc.push(row(`sau ${okN} request qua: `, g(num(estAfter), estAfter >= LIMIT ? 'danger' : 'app', true), okN < gr.n ? g(' ≥ 5 → 429', 'danger') : ''));
      story = (
        <>
          Khung trước có {prev} request được cho qua và còn chồng {Math.round((1 - elapsed) * 100)}% lên cửa sổ 10 s tính tới giây {num(t)}, nên đóng
          góp {num(prev * (1 - elapsed))}. {okN === gr.n ? <>Ước tính vẫn dưới 5: cả {gr.n} request qua.</> : <>{okN} qua, {gr.n - okN} bị <b>429</b> vì ước tính chạm 5.</>}
          {pattern === 'boundary' && t === 10.5 && (
            <>
              {' '}
              Cùng tình huống mà fixed window cho lọt 5 request, ở đây chỉ {okN} qua: 4 request lúc 9.5 s vẫn "được nhớ".
            </>
          )}
          {pattern === 'burst' && t === 10 && <> Ngay đầu khung mới, khung trước còn tính đủ 100%: fixed window sẽ cho cả 4 qua, sliding thì không.</>}
        </>
      );
      codeRef = okN === gr.n ? 'ratelimit:@swEst,@swOk' : 'ratelimit:@swEst,@swDeny';
      s.sl = { prev, curr, elapsed, est: estAfter };
    } else {
      let n = fixedCounts.get(win) ?? 0;
      const hit: number[] = [];
      const ghost: (boolean | null)[] = [null, null, null];
      for (let i = 0; i < gr.n; i++) {
        const k = reqIdx++ % 3;
        hit.push(k);
        n++;
        const ln = (localCounts[k].get(win) ?? 0) + 1;
        localCounts[k].set(win, ln);
        ghost[k] = ln <= LIMIT;
        if (ln <= LIMIT) s.ghostOk++;
        if (n <= LIMIT) results.push(true);
        else {
          if (!results.some((x) => !x)) retry = Math.ceil((win + 1) * WIN - t);
          results.push(false);
        }
      }
      fixedCounts.set(win, n);
      remaining = Math.max(0, LIMIT - n);
      s.inst = localCounts.map((m) => m.get(win) ?? 0);
      s.instHl = [...new Set(hit)];
      s.instGhost = ghost;
      s.redisN = n;
      const okN = results.filter(Boolean).length;
      calc.push(
        row(`LB chia: ${hit.map((k) => `api-${k + 1}`).join(', ')}`),
        row(g(`EVALSHA hit 1 rl:42:${win} 10000`, 'kernel'), ' → ', g(String(n), n > LIMIT ? 'danger' : 'app', true)),
        row('nếu đếm trong RAM: ', g(s.inst.map((c, i) => `api-${i + 1}=${c}`).join(' '), 'muted')),
      );
      story = (
        <>
          {newWin && <>Khung mới, key mới <code>rl:42:{win}</code> (key cũ tự hết hạn nhờ PEXPIRE). </>}
          Load balancer chia {gr.n} request cho {s.instHl.map((k) => `api-${k + 1}`).join(', ')}. Mỗi instance chạy script Lua trên{' '}
          <b>cùng một key</b>, nên Redis thấy tổng {n}. {okN === gr.n ? <>Tất cả trong giới hạn.</> : <>{okN} qua, {gr.n - okN} bị <b>429</b>.</>}{' '}
          {s.inst.every((c) => c <= LIMIT) && n > LIMIT && <>Nếu đếm trong RAM, không instance nào vượt 5: tất cả sẽ lọt.</>}
        </>
      );
      codeRef = okN === gr.n ? 'redis-limit:@win,@hit,@remaining,@ok' : 'redis-limit:@win,@hit,@remaining,@wait,@deny';
    }

    if (newWin) {
      s.prevSummary = prevWinSummary;
      s.winMarks = [];
      curWin = win;
    }
    const okN = results.filter(Boolean).length;
    const rejN = gr.n - okN;
    if (rejN) lastRej = { retry, t };

    r.step(
      {
        title: `t = ${sec(t)}: ${gr.n} request → ${okN ? `${okN} qua` : ''}${okN && rejN ? ', ' : ''}${rejN ? `${rejN} bị 429` : ''}`,
        note: <p>{story}</p>,
        code: codeRef,
        log: [log.net(`t=${sec(t)} GET /api ×${gr.n}`), ...(okN ? [log.ok(`200 ×${okN}`)] : []), ...(rejN ? [log.warn(`429 ×${rejN} (Retry-After: ${retry})`)] : [])],
      },
      (s) => {
        s.now = t;
        s.focus = true;
        let k = 0;
        for (const q of s.reqs) if (q.t === t) q.ok = results[k++];
        s.winMarks.push(...results);
        s.ok += okN;
        s.rej += rejN;
        s.calcTitle = `Tính toán lúc t = ${sec(t)}`;
        s.calc = calc;
        s.resp = respRows(rejN === 0, remaining, retry);
        s.client = { sent: `gửi ${gr.n} × GET /api`, got: `nhận ${[okN ? `${okN} × 200` : "", rejN ? `${rejN} × 429` : ""].filter(Boolean).join(", ")}`, tone: rejN ? 'danger' : 'ok' };
      },
    );
  }

  /* ---------- Sau các đợt ---------- */
  r.step(
    {
      title: 'Client nên làm gì với 429 và Retry-After',
      note: (
        <>
          <p>
            {lastRej ? (
              <>
                Lần bị chặn gần nhất (t = {sec(lastRej.t)}) server trả <code>Retry-After: {lastRej.retry}</code>: "thử lại sau {lastRej.retry}{' '}
                giây".
              </>
            ) : (
              <>Kịch bản này không có request nào bị chặn.</>
            )}{' '}
            Client tử tế đọc header này và <b>chờ</b>, thay vì retry ngay lập tức. Retry ngay chỉ tạo thêm request bị chặn và đốt tài nguyên
            của cả hai bên.
          </p>
          <p>
            Khi không có Retry-After, dùng exponential backoff có jitter (bài <a href="#/lesson/retry-backoff">Retry &amp; backoff</a>).
            <code>RateLimit-Remaining</code> cho client biết còn bao nhiêu để tự giảm tốc trước khi chạm trần.
          </p>
        </>
      ),
      code: isRedis ? 'redis-limit:@wait,@deny' : 'ratelimit:@headers,@deny429',
      log: lastRej ? log.app(`client: chờ ${lastRej.retry}s rồi mới gửi lại`) : log.app('không có 429'),
    },
    (s) => {
      s.focus = false;
      if (lastRej) s.resp = respRows(false, 0, lastRej.retry);
      s.calcTitle = 'Client xử lý 429';
      s.calc = [
        row(g('if (res.status === 429) {', 'app')),
        row('  const wait = Number(res.headers.get(', g('"Retry-After"', 'danger'), '))'),
        row('  await sleep(wait * 1000 + jitter())'),
        row(g('}', 'app')),
      ];
    },
  );

  const finalReqs = r.state.reqs;
  const peak = peakOf(finalReqs);
  r.step(
    {
      title: `Đỉnh thực tế: ${peak} request qua trong một cửa sổ 10 s`,
      note: (
        <>
          <p>
            Trượt một cửa sổ 10 giây dọc dòng thời gian và đếm số request được cho qua: lớn nhất là <b>{peak}</b>
            {peak > LIMIT ? <>, vượt con số 5 mà ta tưởng.</> : <>, đúng giới hạn.</>}
          </p>
          <p>
            {algo === 'fixed' &&
              (peak > LIMIT
                ? 'Fixed window chỉ đảm bảo "≤ 5 trong mỗi khung", không phải "≤ 5 trong 10 s bất kỳ". Dồn cuối khung này và đầu khung sau là lọt gần gấp đôi.'
                : 'Lần này không lọt, nhưng thử kiểu gửi "dồn sát mốc chuyển khung" để thấy fixed window lọt gần gấp đôi.')}
            {algo === 'token' &&
              'Token bucket cố ý cho dồn tới 5 rồi cho thêm 0.5/s: trong 10 s bất kỳ có thể lọt tới 5 + 10 × 0.5 = 10. Nó giới hạn tốc độ trung bình và độ dồn, không phải "5 trên mọi cửa sổ". Muốn chặt hơn thì giảm capacity.'}
            {algo === 'sliding' &&
              'Sliding window counter xấp xỉ cửa sổ trượt thật, nên đỉnh sát giới hạn. Sai số nhỏ đến từ giả định request trong khung trước phân bố đều.'}
            {algo === 'redis' &&
              `Redis giữ đúng giới hạn chung cho cả 3 instance. Nếu mỗi instance đếm trong RAM, ${r.state.ghostOk} request sẽ được cho qua thay vì ${r.state.ok}.`}
          </p>
        </>
      ),
      log: log.app(`peak(10s trượt) = ${peak}`),
    },
    (s) => {
      s.peak = peak;
      s.calcTitle = 'Đếm lại trên dòng thời gian';
      s.calc = [
        row('cho qua: ', g(String(s.ok), 'ok', true), '   bị 429: ', g(String(s.rej), 'danger', true)),
        row('đỉnh trong 10 s trượt: ', g(String(peak), peak > LIMIT ? 'danger' : 'ok', true), ' / 5'),
        ...(isRedis ? [row('nếu đếm trong RAM: ', g(`${s.ghostOk} qua`, 'danger', true))] : []),
      ];
    },
  );

  if (isRedis) {
    r.step(
      {
        title: 'Vì sao phải gói INCR + PEXPIRE trong Lua',
        note: (
          <>
            <p>
              Bản <code>hitNaive</code> gửi hai lệnh riêng. INCR thì nguyên tử, nhưng nếu instance chết (deploy, OOM) ngay sau INCR mà
              chưa kịp PEXPIRE, key tồn tại <b>mãi mãi</b> không TTL: rò bộ nhớ Redis, và nếu key không chứa số khung thì user bị chặn
              vĩnh viễn.
            </p>
            <p>
              Script Lua chạy trọn vẹn trong Redis (Redis đơn luồng, không lệnh nào chen giữa) và chỉ tốn 1 round-trip. Cách khác:{' '}
              <code>SET key 0 EX 10 NX</code> rồi <code>INCR</code>, hoặc <code>MULTI/EXEC</code>. Đừng bao giờ <code>GET</code> rồi{' '}
              <code>SET n+1</code>: hai instance đọc cùng số sẽ mất một lượt đếm.
            </p>
          </>
        ),
        code: 'redis-limit:@naive,@lua',
        log: [log.warn('INCR ok, crash trước PEXPIRE → key không TTL'), log.ok('Lua: INCR + PEXPIRE nguyên tử')],
      },
      (s) => {
        s.calcTitle = 'redis-cli MONITOR (rút gọn)';
        s.calc = [
          row(g('"INCR" "rl:42:0"', 'kernel'), g('   ← hitNaive', 'muted')),
          row(g('(instance chết, không có PEXPIRE)', 'danger')),
          row(g('TTL rl:42:0 → -1', 'danger', true), g('  (không bao giờ hết hạn)', 'muted')),
          row(g('"EVALSHA" "…" "1" "rl:42:1" "10000"', 'ok'), g('  ← Lua', 'muted')),
        ];
      },
    );
  }

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <p>
          Token bucket: cho dồn có kiểm soát, giới hạn tốc độ trung bình. Fixed window: rẻ nhất nhưng lọt gấp đôi ở mốc chuyển khung.
          Sliding window counter: gần đúng cửa sổ trượt với 2 bộ đếm. Nhiều instance thì bộ đếm phải nằm chung (Redis) và cập nhật nguyên
          tử. Thử đổi thuật toán và kiểu gửi trong Inputs, nhất là cặp "Fixed window" + "dồn sát mốc chuyển khung".
        </p>
      ),
      log: log.ok(`${ALGO_NAME[algo]}: ${r.state.ok} qua, ${r.state.rej} bị 429, đỉnh ${peak}/10s`),
    },
    (s) => {
      s.calcTitle = 'Kết quả kịch bản này';
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const X0 = 60;
const PX = 43; // px mỗi giây
const tx = (t: number) => X0 + t * PX;

function segStyle(sg: Seg): CSSProperties {
  const st: CSSProperties = {};
  if (sg.tone) st.color = sg.tone === 'muted' ? 'var(--muted)' : `var(--c-${sg.tone})`;
  if (sg.hl) {
    st.background = `color-mix(in srgb, var(--c-${sg.tone ?? 'muted'}) 18%, transparent)`;
    st.borderRadius = 3;
    st.padding = '0 2px';
  }
  return st;
}
function Rows({ rows }: { rows: Seg[][] }) {
  return (
    <div style={{ padding: '6px 9px', fontFamily: 'var(--mono)', fontSize: 12, lineHeight: 1.5 }}>
      {rows.map((r, i) => (
        <div key={i} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minHeight: 9 }}>
          {r.map((sg, j) => (
            <span key={j} style={segStyle(sg)}>
              {sg.t}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

function Timeline({ s, algo }: { s: S; algo: Algo }) {
  const byT = new Map<number, Req[]>();
  for (const q of s.reqs) byT.set(q.t, [...(byT.get(q.t) ?? []), q]);
  const windowed = algo !== 'token';
  return (
    <g>
      <Label x={20} y={20} size={15} weight={600}>
        Dòng thời gian của user 42 · giới hạn 5 request / 10 s
      </Label>
      <rect x={20} y={28} width={920} height={128} rx={10} style={{ fill: 'var(--panel)', stroke: 'var(--line-2)' }} />
      {windowed &&
        [0, 1].map((w) => (
          <g key={w}>
            <rect
              x={tx(w * WIN)}
              y={56}
              width={WIN * PX}
              height={70}
              className={`tone-${w === 0 ? 'app' : 'net'}`}
              style={{ fill: 'var(--tone)', opacity: 0.08 }}
            />
            <text x={tx((w + 1) * WIN) - 6} y={70} textAnchor="end" className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
              khung {w}: [{w * WIN}s, {(w + 1) * WIN}s)
            </text>
          </g>
        ))}
      {!windowed && (
        <text x={tx(20) - 6} y={70} textAnchor="end" className="label" fontSize={12} style={{ fill: 'var(--muted)' }}>
          không có khung: token nạp liên tục 0.5/s
        </text>
      )}
      {algo === 'sliding' && s.now != null && (
        <rect
          x={tx(Math.max(0, s.now - WIN))}
          y={52}
          width={tx(s.now) - tx(Math.max(0, s.now - WIN))}
          height={78}
          rx={4}
          className="tone-dns"
          style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 1.5, strokeDasharray: '5 4', transition: 'all .4s' }}
        />
      )}
      <line x1={X0} x2={tx(20)} y1={128} y2={128} style={{ stroke: 'var(--muted)', strokeWidth: 1.2 }} />
      {Array.from({ length: 11 }, (_, i) => i * 2).map((t) => (
        <g key={t}>
          <line x1={tx(t)} x2={tx(t)} y1={125} y2={131} style={{ stroke: 'var(--muted)' }} />
          <text x={tx(t)} y={146} textAnchor="middle" className="label mono" fontSize={11} style={{ fill: 'var(--muted)' }}>
            {t}s
          </text>
        </g>
      ))}
      {s.now != null && (
        <g style={{ transform: `translateX(${tx(s.now)}px)`, transition: 'transform .4s' }}>
          <line x1={0} x2={0} y1={48} y2={131} className="tone-app" style={{ stroke: 'var(--tone)', strokeWidth: 1.5 }} />
          <text x={0} y={44} textAnchor="middle" className="label tone-app tone-text" fontSize={12} fontWeight={600}>
            t = {num(s.now)}s
          </text>
        </g>
      )}
      {[...byT.entries()].map(([t, qs]) =>
        qs.map((q, i) => {
          const tone = q.ok == null ? 'muted' : q.ok ? 'ok' : 'danger';
          return (
            <circle
              key={q.id}
              cx={tx(t)}
              cy={118 - i * 8}
              r={4.2}
              className={`tone-${tone}`}
              style={{ fill: q.ok == null ? 'var(--panel)' : 'var(--tone)', stroke: 'var(--tone)', strokeWidth: 1.4 }}
            />
          );
        }),
      )}
    </g>
  );
}

function Bucket({ s }: { s: S }) {
  const full = Math.floor(s.tokens + 1e-9);
  const frac = s.tokens - full;
  const coins = Array.from({ length: LIMIT }, (_, i) => i);
  return (
    <g>
      {/* vòi nạp */}
      <rect x={96} y={58} width={44} height={14} rx={4} className="tone-net" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
      <line x1={118} x2={118} y1={72} y2={96} className="tone-net" style={{ stroke: 'var(--tone)', strokeWidth: 2, strokeDasharray: '3 4' }} />
      <text x={150} y={70} className="label tone-net tone-text" fontSize={13}>
        +0.5 token/s
      </text>
      {/* xô */}
      <path d="M40,100 L196,100 L184,282 L52,282 Z" className="tone-app" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 2 }} />
      {coins.map((i) => {
        const has = i < full;
        const part = i === full && frac > 0.01;
        return (
          <g key={i} style={{ opacity: has ? 1 : part ? 0.45 : 0.12, transition: 'opacity .4s' }}>
            <circle cx={118} cy={262 - i * 34} r={14} className="tone-kernel" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 2 }} />
            <text x={118} y={267 - i * 34} textAnchor="middle" className="label mono" fontSize={11}>
              {part ? num(frac) : 'T'}
            </text>
          </g>
        );
      })}
      <text x={214} y={150} className="label" fontSize={15} fontWeight={600}>
        tokens = {num(s.tokens)}
      </text>
      <text x={214} y={172} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
        sức chứa 5
      </text>
      {s.tokNote.refill && (
        <text x={214} y={202} className="label tone-net tone-text" fontSize={13}>
          {s.tokNote.refill}
        </text>
      )}
      {s.tokNote.took && (
        <text x={214} y={222} className="label tone-kernel tone-text" fontSize={13}>
          {s.tokNote.took}
        </text>
      )}
    </g>
  );
}

function FixedViz({ s }: { s: S }) {
  const items = s.winMarks.map((ok, i) => ({ id: `m${i}`, text: ok ? '✓' : '✗', tone: (ok ? 'ok' : 'danger') as Tone }));
  return (
    <g>
      <text x={16} y={70} className="label" fontSize={14}>
        khung hiện tại: đếm = {s.winMarks.length} / 5
      </text>
      <Slots x={16} y={84} items={items} slotW={26} slotH={30} capacity={Math.max(5, items.length)} tone="app" />
      <line x1={16 + 5 * 30 - 2} x2={16 + 5 * 30 - 2} y1={78} y2={122} className="tone-danger" style={{ stroke: 'var(--tone)', strokeWidth: 2, strokeDasharray: '4 3' }} />
      <text x={16 + 5 * 30 - 2} y={138} textAnchor="middle" className="label tone-danger tone-text" fontSize={12}>
        giới hạn 5
      </text>
      <text x={16} y={186} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
        {s.prevSummary || 'khung trước: (chưa có)'}
      </text>
      <text x={16} y={222} className="label" fontSize={13}>
        sang khung mới → đếm lại từ 0
      </text>
      <text x={16} y={244} className="label" fontSize={13}>
        dù khung trước vừa đầy
      </text>
    </g>
  );
}

function SlidingViz({ s }: { s: S }) {
  const w = 1 - s.sl.elapsed;
  const prevItems = Array.from({ length: s.sl.prev }, (_, i) => ({ id: `p${i}`, text: '✓', tone: 'muted' as Tone }));
  const currItems = Array.from({ length: s.sl.curr }, (_, i) => ({ id: `c${i}`, text: '✓', tone: 'ok' as Tone }));
  return (
    <g>
      <text x={16} y={70} className="label" fontSize={14}>
        khung trước: {s.sl.prev} qua · tính {Math.round(w * 100)}%
      </text>
      <g style={{ opacity: 0.35 + 0.65 * w }}>
        <Slots x={16} y={80} items={prevItems} slotW={30} slotH={28} capacity={5} tone="muted" />
      </g>
      <text x={16} y={140} className="label" fontSize={14}>
        khung này: {s.sl.curr} qua
      </text>
      <Slots x={16} y={150} items={currItems} slotW={30} slotH={28} capacity={5} tone="ok" />
      <text x={16} y={222} className="label" fontSize={15} fontWeight={600}>
        ước tính = {num(s.sl.prev * w)} + {s.sl.curr} = {num(s.sl.est)}
      </text>
      <text x={16} y={244} className="label" fontSize={13} style={{ fill: s.sl.est >= LIMIT ? 'var(--c-danger)' : 'var(--muted)' }}>
        {s.sl.est >= LIMIT ? '≥ 5: request tiếp theo bị 429' : 'còn dưới 5: request tiếp theo được qua'}
      </text>
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const algo = (['token', 'fixed', 'sliding', 'redis'].includes(String(inputs.algo)) ? String(inputs.algo) : 'token') as Algo;
  return (
    <Stage label="Rate limiting">
      <Timeline s={s} algo={algo} />

      <Box x={20} y={172} w={160} h={120} title="Client" sub="user 42" tone="app" active={s.focus}>
        <text x={12} y={70} className="box-sub">
          {s.client.sent}
        </text>
        <text x={12} y={92} className="box-sub" style={{ fill: s.client.tone === 'muted' ? 'var(--muted)' : `var(--c-${s.client.tone})` }}>
          {s.client.got}
        </text>
      </Box>

      {algo !== 'redis' ? (
        <>
          <Wire from={[180, 232]} to={[210, 232]} tone="app" arrow="end" active={s.focus} />
          <Box x={212} y={172} w={350} h={298} title="Rate limiter (middleware)" sub={ALGO_NAME[algo]} tone="kernel" active={s.focus}>
            {algo === 'token' && <Bucket s={s} />}
            {algo === 'fixed' && <FixedViz s={s} />}
            {algo === 'sliding' && <SlidingViz s={s} />}
          </Box>
        </>
      ) : (
        <>
          <Label x={24} y={314} size={13} tone="muted">
            LB: round-robin
          </Label>
          {[0, 1, 2].map((k) => {
            const y = 172 + k * 100;
            const gh = s.instGhost[k];
            const hl = s.instHl.includes(k);
            return (
              <g key={k}>
                <Wire from={[180, 232]} to={[212, y + 44]} tone="app" arrow="end" active={hl} />
                <Box x={212} y={y} w={168} h={88} title={`api-${k + 1}`} sub="Node.js" tone="app" active={hl}>
                  <text x={12} y={64} className="box-sub" style={{ fill: gh === false ? 'var(--c-danger)' : 'var(--muted)' }}>
                    RAM: {s.inst[k]}/5 {gh == null ? '' : gh ? '(sẽ cho qua)' : '(sẽ chặn)'}
                  </text>
                </Box>
                <Wire from={[380, y + 44]} to={[408, 320]} tone="kernel" active={hl} />
              </g>
            );
          })}
          <Box x={408} y={232} w={154} h={170} title="Redis" sub="bộ đếm chung" tone="kernel" active={s.instHl.length > 0}>
            <text x={12} y={72} className="box-sub mono" style={{ fontFamily: 'var(--mono)' }}>
              key rl:42:{s.now == null ? 0 : Math.floor(s.now / WIN)}
            </text>
            <text x={12} y={110} className="label" fontSize={28} fontWeight={700} style={{ fill: s.redisN > LIMIT ? 'var(--c-danger)' : 'var(--text)' }}>
              {s.redisN}
            </text>
            <text x={60} y={110} className="label" fontSize={14} style={{ fill: 'var(--muted)' }}>
              / 5
            </text>
            <text x={12} y={146} className="box-sub">
              Lua: INCR + PEXPIRE
            </text>
          </Box>
        </>
      )}

      <Html x={580} y={172} w={360} h={150}>
        <div className="minitable tone-dns" style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">{s.calcTitle}</div>
          <Rows rows={s.calc} />
        </div>
      </Html>
      <Html x={580} y={330} w={360} h={140}>
        {s.resp ? (
          <div className={`minitable tone-${s.resp.tone}`} style={{ height: '100%', boxSizing: 'border-box' }}>
            <div className="minitable-title">{s.resp.title}</div>
            <Rows rows={s.resp.rows} />
          </div>
        ) : (
          <div className="minitable tone-muted" style={{ height: '100%', boxSizing: 'border-box' }}>
            <div className="minitable-title">Response gần nhất</div>
            <Rows rows={[row(g('(chưa có)', 'muted'))]} />
          </div>
        )}
      </Html>

      <Pill x={20} y={492} text={`200 OK: ${s.ok}`} tone="ok" solid={s.ok > 0} />
      <Pill x={130} y={492} text={`429: ${s.rej}`} tone="danger" solid={s.rej > 0} />
      {s.peak != null && <Pill x={220} y={492} text={`đỉnh 10 s trượt: ${s.peak}/5`} tone={s.peak > LIMIT ? 'danger' : 'ok'} solid />}
      {algo === 'redis' && <Pill x={940 - textWidth(`nếu đếm RAM: ${s.ghostOk} qua`) - 14} y={492} text={`nếu đếm RAM: ${s.ghostOk} qua`} tone="muted" />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần rate limiting?</h2>
      <p>
        Một server có tài nguyên hữu hạn: CPU, connection pool tới DB, quota của API bên thứ ba. Không giới hạn thì một client lỗi (vòng
        lặp retry), một bot dò mật khẩu hay một khách hàng lớn chạy batch có thể làm chậm tất cả người khác. Rate limiting biến "sập cho
        mọi người" thành "một client nhận 429". Nó cũng là công cụ kinh doanh: gói Free 60 request/phút, gói Pro 6000.
      </p>

      <h2>So sánh các thuật toán</h2>
      <table>
        <thead>
          <tr>
            <th>Thuật toán</th>
            <th>Lưu gì mỗi key</th>
            <th>Ưu</th>
            <th>Nhược</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Token bucket</td>
            <td>tokens, last</td>
            <td>Cho dồn có kiểm soát; rate và burst tách bạch</td>
            <td>Trong 10 s có thể lọt capacity + rate × 10</td>
          </tr>
          <tr>
            <td>Leaky bucket (hàng đợi)</td>
            <td>hàng đợi, mức nước</td>
            <td>Đầu ra đều tăm tắp (nginx limit_req)</td>
            <td>Request phải chờ trong hàng, tăng latency</td>
          </tr>
          <tr>
            <td>Fixed window</td>
            <td>1 bộ đếm / khung</td>
            <td>Rẻ nhất, dễ làm trên Redis (INCR)</td>
            <td>Lọt gần gấp đôi ở mốc chuyển khung</td>
          </tr>
          <tr>
            <td>Sliding window log</td>
            <td>mọi timestamp (sorted set)</td>
            <td>Chính xác tuyệt đối</td>
            <td>Bộ nhớ tỉ lệ với số request</td>
          </tr>
          <tr>
            <td>Sliding window counter</td>
            <td>2 bộ đếm</td>
            <td>Gần chính xác, rẻ</td>
            <td>Giả định request khung trước phân bố đều</td>
          </tr>
        </tbody>
      </table>

      <h2>Giới hạn theo cái gì (key)?</h2>
      <ul>
        <li>
          <b>User id / API key</b> sau khi xác thực: công bằng nhất cho API. Xem <a href="#/lesson/auth-session-jwt">Session vs JWT</a>.
        </li>
        <li>
          <b>IP</b> cho endpoint chưa đăng nhập (login, đăng ký, quên mật khẩu). Cẩn thận: cả công ty sau một NAT dùng chung một IP (bài{' '}
          <a href="#/lesson/nat">NAT</a>); sau reverse proxy phải lấy IP từ <code>X-Forwarded-For</code> đúng cách (
          <code>app.set("trust proxy", 1)</code>), nếu không mọi request đều mang IP của proxy.
        </li>
        <li>
          <b>Kết hợp</b>: login giới hạn theo cả IP lẫn email đích, để chống dò mật khẩu phân tán nhiều IP.
        </li>
        <li>Endpoint đắt (xuất báo cáo, upload) nên có giới hạn riêng, chặt hơn endpoint đọc rẻ.</li>
      </ul>

      <h2>Phân tán: Redis và các lựa chọn khó</h2>
      <ul>
        <li>Bộ đếm phải chung cho mọi instance và cập nhật nguyên tử: Lua script, hoặc lệnh đơn như INCR.</li>
        <li>
          Redis chết thì sao? <b>Fail open</b> (cho qua hết, giữ dịch vụ sống) thường hợp lý cho API thường; <b>fail closed</b> cho endpoint
          nhạy cảm như login.
        </li>
        <li>Mỗi request thêm 1 round-trip tới Redis (~0.2–1 ms). Rất lớn thì dùng bộ đếm cục bộ + đồng bộ định kỳ, chấp nhận sai số.</li>
        <li>
          Chặn sớm nhất có thể: ở API gateway / reverse proxy (nginx, Envoy, Kong) trước khi request tốn tài nguyên của app. Xem{' '}
          <a href="#/lesson/load-balancing">Load balancing</a> và <a href="#/lesson/stateless-scaling">Scale ngang stateless</a>.
        </li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>Trả 503 hoặc 500 khi bị limit: client sẽ tưởng server hỏng. Đúng là 429 + Retry-After.</li>
        <li>Đếm trong RAM rồi scale lên 10 instance: giới hạn thật thành 10 lần, và thay đổi mỗi lần autoscale.</li>
        <li>Rate limiting thay cho bảo vệ DDoS: lớp mạng (L3/L4) cần CDN/WAF chặn trước; limiter trong app vẫn phải nhận kết nối.</li>
        <li>Client retry ngay khi gặp 429: càng retry càng bị chặn. Tôn trọng Retry-After, thêm jitter (bài <a href="#/lesson/retry-backoff">Retry &amp; backoff</a>).</li>
        <li>
          Quên rằng rate limit khác <a href="#/lesson/backpressure">backpressure</a>: một bên chặn theo client, một bên bảo vệ theo sức
          chứa của chính server.
        </li>
      </ul>

      <h2>Cấu hình và lệnh thực tế</h2>
      <pre>
        <code>{`# nginx: leaky bucket ở reverse proxy, 10 req/s mỗi IP, cho dồn 20
limit_req_zone $binary_remote_addr zone=api:10m rate=10r/s;
location /api/ {
  limit_req zone=api burst=20 nodelay;
  limit_req_status 429;
}

// Thư viện có sẵn: Go golang.org/x/time/rate, Spring Bucket4j, .NET AddRateLimiter, Rust tower_governor
// Express: express-rate-limit, store Redis cho nhiều instance
const { rateLimit } = require("express-rate-limit");
const { RedisStore } = require("rate-limit-redis");
app.use("/api", rateLimit({ windowMs: 60_000, limit: 100,
  standardHeaders: "draft-7", store: new RedisStore({ sendCommand: (...a) => redis.call(...a) }) }));

# Quan sát bộ đếm trong Redis
redis-cli --scan --pattern 'rl:*' | head
redis-cli GET rl:42:173280012 ; redis-cli PTTL rl:42:173280012
redis-cli MONITOR | grep rl:      # chỉ dùng ở dev, rất tốn

# Bắn thử 20 request, đếm mã trả về
for i in $(seq 20); do curl -s -o /dev/null -w "%{http_code}\\n" localhost:3000/api; done | sort | uniq -c`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/redis-cache">Redis</a>, <a href="#/lesson/idempotency-key">Idempotency key</a> (retry an toàn sau
        429), <a href="#/lesson/web-security">Bảo mật web</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'rate-limiting',
  section: 'api',
  order: 705,
  level: 'Junior',
  title: 'Rate limiting: token bucket & sliding window',
  short: 'Rate limiting',
  summary: 'Giới hạn số request mỗi client: token bucket, fixed window, sliding window, trả 429 và Retry-After, đếm phân tán bằng Redis.',
  code: [
    { name: 'ratelimit', lang: 'go', source: '', variants: RL, caption: 'Ba thuật toán trong một middleware HTTP' },
    { name: 'redis-limit', lang: 'go', source: '', variants: REDIS, caption: 'Đếm chung cho nhiều instance bằng Redis + Lua' },
  ],
  inputs: [
    {
      key: 'algo',
      label: 'Thuật toán',
      type: 'select',
      options: [
        { value: 'token', label: 'Token bucket' },
        { value: 'fixed', label: 'Fixed window' },
        { value: 'sliding', label: 'Sliding window counter' },
        { value: 'redis', label: 'Phân tán: 3 instance + Redis' },
      ],
    },
    {
      key: 'pattern',
      label: 'Kiểu gửi request',
      type: 'select',
      options: [
        { value: 'burst', label: 'Dồn cục: 8 request cùng lúc' },
        { value: 'steady', label: 'Đều đặn: 1 request/giây' },
        { value: 'boundary', label: 'Dồn sát mốc chuyển khung 10 s' },
      ],
    },
  ],
  defaults: { algo: 'token', pattern: 'burst' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'ok', label: 'Request được cho qua (200)' },
    { tone: 'danger', label: 'Bị chặn (429)' },
    { tone: 'kernel', label: 'Limiter / token / Redis' },
    { tone: 'net', label: 'Nạp token / khung mới' },
    { tone: 'dns', label: 'Cửa sổ trượt, phép tính' },
    { tone: 'app', label: 'Client / API' },
  ],
};

export default lesson;
