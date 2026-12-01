import type { CSSProperties } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strategy = 'singleflight' | 'lock' | 'xfetch' | 'swr' | 'jitter';
type Kind = 'naive' | Strategy;
type Panel = 'arch' | 'timeline' | 'chart' | 'hist' | 'compare';

interface Ev {
  id: number;
  t: number;
  lane: number;
  text: string;
  res?: string;
  tone: Tone;
}
interface Key {
  k: string;
  v: string;
  ttl: string;
  tone?: Tone;
}
interface Db {
  cpu: number;
  active: number; // query trang chủ đang chạy
  pool: number; // connection đang dùng (cả cụm)
  wait: number; // request đang chờ connection (cả cụm)
}
interface Tiles {
  hit: string;
  dbq: string;
  p99: string;
  err: string;
}
interface S {
  head: string;
  phase: { text: string; tone: Tone };
  panel: Panel;
  lanes: string[];
  evs: Ev[];
  tick: number;
  keys: Key[];
  db: Db;
  inst: number[]; // query DB đang chạy trên từng instance
  chartKind: Kind | null;
  jitterOn: boolean;
  tiles: Tiles;
  caption: string;
  verdict: { text: string; tone: Tone } | null;
}

const R = 5000; // request/giây vào trang chủ lúc cao điểm
const Q0 = 0.12; // giây: query trang chủ khi DB rảnh
const POOL = 20; // connection / instance
const PT = 2; // giây: chờ pool tối đa
const WIN = 10; // cửa sổ đo p99/lỗi: 10 giây quanh lúc hết hạn
const OTHER = 800; // request/giây của checkout/cart dùng chung pool

const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const dec = (n: number, d = 1) => n.toFixed(d).replace('.', ',');
const msText = (ms: number) => (ms >= 1000 ? `${dec(ms / 1000)} s` : `${Math.round(ms)} ms`);

const KIND_NAME: Record<Kind, string> = {
  naive: 'Ngây thơ: GET → miss → query → SET',
  singleflight: 'Cách 1: singleflight trong process',
  lock: 'Cách 2: khoá Redis + bản cũ',
  xfetch: 'Cách 3: làm mới sớm (XFetch)',
  swr: 'Cách 4: stale-while-revalidate',
  jitter: 'Cách 5: TTL ngẫu nhiên (jitter)',
};
const SHORT: Record<Kind, string> = {
  naive: 'Ngây thơ',
  singleflight: '1 · singleflight',
  lock: '2 · khoá Redis',
  xfetch: '3 · XFetch',
  swr: '4 · SWR',
  jitter: '5 · jitter',
};

interface Cycle {
  kind: Kind;
  n: number;
  cap: number;
  conc: number; // query trang chủ chạy đồng thời lúc đỉnh
  t1: number; // giây tới khi cache có lại
  missed: number; // request thấy miss và đi query DB
  served: number; // query DB thật sự chạy
  failed: number; // 503 vì chờ pool quá 2 s
  brown: number; // giây DB ở 100% CPU
  dbq: number; // số query trang chủ trong 1 chu kỳ 60 s
  attempt: number; // query/giây "muốn" chạy lúc đỉnh
  p99: number; // ms, trong 10 s quanh lúc hết hạn
  err: number; // % lỗi trong 10 s đó (gồm cả checkout dùng chung pool)
  cpu: number; // % CPU DB lúc đỉnh
  cascade: number; // giây checkout/cart cũng lỗi
}

/**
 * Mô hình tay, chỉ để so sánh tương đối:
 *  - P = cap × Q0 query chạy song song mà chưa chậm đi; vượt thì mọi query chậm theo tỉ lệ.
 *  - Request miss trong lúc chưa ai SET lại đều đi query (code ngây thơ không kiểm tra lại cache).
 *  - Ai chờ connection quá 2 s thì 503.
 */
function cycle(kind: Kind, n: number, cap: number): Cycle {
  const C = n * POOL;
  const P = cap * Q0;
  const cpuOf = (conc: number) => Math.min(100, Math.round(8 + (92 * conc) / P));
  const base = { kind, n, cap, failed: 0, brown: 0, cascade: 0 };
  if (kind === 'naive' || kind === 'jitter') {
    const conc = Math.min(C, R * Q0);
    const t1 = Q0 * Math.max(1, conc / P);
    const missed = Math.round(R * t1);
    const served = Math.min(missed, Math.round(C + cap * PT));
    const failed = missed - served;
    const brown = served / cap;
    const cascade = failed > 0 || conc >= C ? Math.max(0, brown - 0.2) : 0;
    const errReq = failed + OTHER * cascade * 0.6;
    return {
      ...base,
      conc,
      t1,
      missed,
      served,
      failed,
      brown,
      cascade,
      dbq: served,
      attempt: R,
      p99: failed > 0 ? 2000 : Math.round((t1 + served / cap) * 1000),
      err: (100 * errReq) / ((R + OTHER) * WIN),
      cpu: 100,
    };
  }
  if (kind === 'singleflight') {
    const t1 = Q0 * Math.max(1, n / P);
    return { ...base, conc: n, t1, missed: Math.round(R * t1), served: n, dbq: n, attempt: n, p99: Math.round(t1 * 1000 + 10), err: 0, cpu: cpuOf(n) };
  }
  if (kind === 'lock') return { ...base, conc: 1, t1: Q0, missed: Math.round(R * Q0), served: 1, dbq: 1, attempt: 1, p99: 8, err: 0, cpu: cpuOf(1) };
  if (kind === 'xfetch') return { ...base, conc: 2, t1: 0, missed: 0, served: 3, dbq: 3, attempt: 2, p99: 12, err: 0, cpu: cpuOf(2) };
  return { ...base, conc: 1, t1: 0, missed: 0, served: 1, dbq: 1, attempt: 1, p99: 9, err: 0, cpu: cpuOf(1) };
}

/* ---------------- Code ---------------- */

const HOME: CodeFile['variants'] = {
  go: {
    file: 'home.go',
    source: `// home.go: GET /api/home với cache Redis (go-redis v9 + pgx v5)
const homeKey = "home:v1"

// ❌ Ngây thơ: cache-aside, TTL cố định 60 s
func homeNaive(ctx context.Context) ([]byte, error) { «naive»
	if b, err := rdb.Get(ctx, homeKey).Bytes(); err == nil { «nGet»
		return b, nil // hit: ~1 ms
	}
	b, err := buildHome(ctx) // miss: query nặng 120 ms trên Postgres «nQuery»
	if err != nil {
		return nil, err
	}
	rdb.Set(ctx, homeKey, b, 60*time.Second) // mọi request miss đều SET lại «nSet»
	return b, nil
}

// ✅ Cách 1: singleflight trong một tiến trình (golang.org/x/sync/singleflight)
var group singleflight.Group «sf»

func homeSF(ctx context.Context) ([]byte, error) {
	if b, err := rdb.Get(ctx, homeKey).Bytes(); err == nil {
		return b, nil
	}
	v, err, _ := group.Do(homeKey, func() (any, error) { // cùng key: 1 goroutine chạy, còn lại chờ chung «sfDo»
		b, err := buildHome(context.WithoutCancel(ctx)) // leader bị huỷ không kéo theo người chờ «sfDo»
		if err == nil {
			rdb.Set(ctx, homeKey, b, 60*time.Second)
		}
		return b, err
	})
	if err != nil {
		return nil, err
	}
	return v.([]byte), nil
}

// ✅ Cách 2: khoá Redis (SET NX PX) + bản cũ để phục vụ trong lúc chờ
var release = redis.NewScript(\`if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end return 0\`) «lkRelease»

func homeLock(ctx context.Context) ([]byte, error) { «lock»
	if b, err := rdb.Get(ctx, homeKey).Bytes(); err == nil {
		return b, nil
	}
	token := uuid.NewString()
	ok, err := rdb.SetNX(ctx, "lock:home", token, 3*time.Second).Result() // cả cụm chỉ 1 request thắng «lkAcquire»
	if err == nil && ok {
		defer release.Run(ctx, rdb, []string{"lock:home"}, token) // chỉ xoá khoá CỦA MÌNH «lkRelease»
		b, err := buildHome(ctx)
		if err != nil {
			return nil, err
		}
		pipe := rdb.TxPipeline()
		pipe.Set(ctx, homeKey, b, 60*time.Second)
		pipe.Set(ctx, homeKey+":stale", b, time.Hour) // bản dự phòng sống lâu «lkStale»
		_, err = pipe.Exec(ctx)
		return b, err
	}
	if b, err := rdb.Get(ctx, homeKey+":stale").Bytes(); err == nil { «lkStale»
		return b, nil // thua khoá: trả bản cũ ngay, không chạm DB «lkStale»
	}
	return waitForKey(ctx, homeKey, 50*time.Millisecond, time.Second) // chưa có bản cũ: đợi 50 ms rồi đọc lại «lkWait»
}

// ✅ Cách 3: làm mới sớm theo xác suất (XFetch). Giá trị lưu kèm delta và expiry
type entry struct { «xf»
	Body   []byte
	Delta  float64 // build mất bao lâu (giây) «xf»
	Expiry float64 // unix giây
}

func homeXFetch(ctx context.Context) ([]byte, error) {
	var e entry
	if b, err := rdb.Get(ctx, homeKey).Bytes(); err == nil && json.Unmarshal(b, &e) == nil {
		now := float64(time.Now().UnixMilli()) / 1000
		if now-e.Delta*beta*math.Log(rand.Float64()) < e.Expiry { // càng gần hạn càng dễ "trúng" «xfGap»
			return e.Body, nil
		}
	}
	start := time.Now() // trúng (hoặc miss thật): tự build lại TRƯỚC khi key hết hạn «xfRefresh»
	body, err := buildHome(ctx)
	if err != nil {
		return nil, err
	}
	nb, _ := json.Marshal(entry{body, time.Since(start).Seconds(), float64(time.Now().Add(time.Minute).UnixMilli()) / 1000})
	rdb.Set(ctx, homeKey, nb, time.Minute) «xfRefresh»
	return body, nil
}

// ✅ Cách 4: stale-while-revalidate: hạn mềm 60 s nằm trong giá trị, hạn cứng 10 phút trên Redis
func homeSWR(ctx context.Context) ([]byte, error) { «swr»
	var e swrEntry
	if b, err := rdb.Get(ctx, homeKey).Bytes(); err == nil && json.Unmarshal(b, &e) == nil {
		if time.Now().After(e.SoftExpiry) { // quá hạn mềm: vẫn trả bản cũ ngay… «swrSoft»
			if ok, _ := rdb.SetNX(ctx, "lock:home", "1", 5*time.Second).Result(); ok { «swrSoft»
				go refreshHome(context.WithoutCancel(ctx)) // …và đúng 1 goroutine làm mới ở nền «swrBg»
			}
		}
		return e.Body, nil
	}
	return homeLock(ctx) // mất hẳn (lần đầu, Redis bị xoá): dùng cách khoá «swr»
}

func refreshHome(ctx context.Context) { «swrBg»
	defer rdb.Del(ctx, "lock:home")
	body, err := buildHome(ctx)
	if err != nil {
		return // DB lỗi: giữ bản cũ tới hạn cứng, lần sau thử lại «swrBg»
	}
	nb, _ := json.Marshal(swrEntry{Body: body, SoftExpiry: time.Now().Add(time.Minute)})
	rdb.Set(ctx, homeKey, nb, 10*time.Minute) «swrBg»
}

// ✅ Cách 5: nhiều key cùng nạp một lúc → TTL ngẫu nhiên ±10% để không hết hạn cùng giây
func ttlJitter(base time.Duration) time.Duration { «jitter»
	return base - base/10 + time.Duration(rand.Int63n(int64(base/5))) «jitter»
}
`,
  },
  node: {
    file: 'home.ts',
    source: `// home.ts: GET /api/home với cache Redis (ioredis + pg)
const HOME = "home:v1";

// ❌ Ngây thơ: cache-aside, TTL cố định 60 s
async function homeNaive(): Promise<string> { «naive»
  const hit = await redis.get(HOME); «nGet»
  if (hit) return hit;                              // hit: ~1 ms
  const body = await buildHome();                   // miss: query nặng 120 ms trên Postgres «nQuery»
  await redis.set(HOME, body, "EX", 60);            // mọi request miss đều SET lại «nSet»
  return body;
}

// ✅ Cách 1: singleflight trong một tiến trình: gom các lời gọi cùng key vào MỘT Promise
const inflight = new Map<string, Promise<string>>(); «sf»
async function homeSF(): Promise<string> {
  const hit = await redis.get(HOME);
  if (hit) return hit;
  let p = inflight.get(HOME); «sfDo»
  if (!p) { «sfDo»
    p = buildHome().then(async (b) => { await redis.set(HOME, b, "EX", 60); return b; }) «sfDo»
      .finally(() => inflight.delete(HOME)); «sfDo»
    inflight.set(HOME, p); «sfDo»
  }
  return p;                                         // người đến sau chờ chung Promise «sfDo»
}

// ✅ Cách 2: khoá Redis (SET NX PX) + bản cũ để phục vụ trong lúc chờ
redis.defineCommand("release", { numberOfKeys: 1, «lkRelease»
  lua: 'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end return 0' }); «lkRelease»
async function homeLock(): Promise<string> { «lock»
  const hit = await redis.get(HOME);
  if (hit) return hit;
  const token = randomUUID();
  if (await redis.set("lock:home", token, "PX", 3000, "NX")) { // cả cụm chỉ 1 request thắng «lkAcquire»
    try {
      const body = await buildHome();
      await redis.multi().set(HOME, body, "EX", 60) «lkStale»
        .set(HOME + ":stale", body, "EX", 3600).exec(); // bản dự phòng sống lâu «lkStale»
      return body;
    } finally {
      await (redis as any).release("lock:home", token); // chỉ xoá khoá CỦA MÌNH «lkRelease»
    }
  }
  const stale = await redis.get(HOME + ":stale"); «lkStale»
  if (stale) return stale;                          // thua khoá: trả bản cũ ngay, không chạm DB «lkStale»
  return waitForKey(HOME, 50, 1000);                // chưa có bản cũ: đợi 50 ms rồi đọc lại «lkWait»
}

// ✅ Cách 3: làm mới sớm theo xác suất (XFetch). Giá trị lưu kèm delta và expiry
type Entry = { body: string; delta: number; expiry: number }; // delta: build mất bao lâu (giây) «xf»
async function homeXFetch(): Promise<string> {
  const raw = await redis.get(HOME);
  if (raw) {
    const e: Entry = JSON.parse(raw);
    if (Date.now() / 1000 - e.delta * BETA * Math.log(Math.random()) < e.expiry) return e.body; // càng gần hạn càng dễ "trúng" «xfGap»
  }
  const t0 = performance.now();                     // trúng: tự build lại TRƯỚC khi key hết hạn «xfRefresh»
  const body = await buildHome();
  const e: Entry = { body, delta: (performance.now() - t0) / 1000, expiry: Date.now() / 1000 + 60 };
  await redis.set(HOME, JSON.stringify(e), "EX", 60); «xfRefresh»
  return body;
}

// ✅ Cách 4: stale-while-revalidate: hạn mềm 60 s trong giá trị, hạn cứng 10 phút trên Redis
async function homeSWR(): Promise<string> { «swr»
  const raw = await redis.get(HOME);
  if (!raw) return homeLock();                      // mất hẳn: dùng cách khoá «swr»
  const e = JSON.parse(raw) as { body: string; softExpiry: number };
  if (Date.now() > e.softExpiry && await redis.set("lock:home", "1", "PX", 5000, "NX")) { // quá hạn mềm «swrSoft»
    void refreshHome();                             // làm mới ở nền, KHÔNG await «swrBg»
  }
  return e.body;                                    // vẫn trả bản cũ ngay «swrSoft»
}
async function refreshHome() { «swrBg»
  try {
    const body = await buildHome();
    await redis.set(HOME, JSON.stringify({ body, softExpiry: Date.now() + 60_000 }), "EX", 600); «swrBg»
  } catch { /* DB lỗi: giữ bản cũ tới hạn cứng */ } finally { await redis.del("lock:home"); } «swrBg»
}

// ✅ Cách 5: nhiều key cùng nạp một lúc → TTL ngẫu nhiên ±10%
const ttlJitter = (base: number) => Math.round(base * (0.9 + Math.random() * 0.2)); «jitter»
`,
  },
  java: {
    file: 'HomeService.java',
    source: `// HomeService.java: GET /api/home (Spring Boot + StringRedisTemplate + JdbcTemplate)
@Service
class HomeService {
  static final String HOME = "home:v1";
  @Autowired StringRedisTemplate redis;

  // ❌ Ngây thơ: cache-aside, TTL cố định 60 s
  String homeNaive() { «naive»
    String hit = redis.opsForValue().get(HOME); «nGet»
    if (hit != null) return hit;                      // hit: ~1 ms
    String body = buildHome();                        // miss: query nặng 120 ms trên Postgres «nQuery»
    redis.opsForValue().set(HOME, body, Duration.ofSeconds(60)); // mọi request miss đều SET lại «nSet»
    return body;
  }

  // ✅ Cách 1: singleflight trong một JVM: gom các lời gọi cùng key vào MỘT CompletableFuture
  final ConcurrentHashMap<String, CompletableFuture<String>> inflight = new ConcurrentHashMap<>(); «sf»
  String homeSF() {
    String hit = redis.opsForValue().get(HOME);
    if (hit != null) return hit;
    CompletableFuture<String> f = inflight.computeIfAbsent(HOME, k -> CompletableFuture.supplyAsync(() -> { «sfDo»
      String b = buildHome();
      redis.opsForValue().set(HOME, b, Duration.ofSeconds(60));
      return b;
    }, pool).whenComplete((b, e) -> inflight.remove(HOME))); «sfDo»
    return f.orTimeout(2, TimeUnit.SECONDS).join();   // người đến sau chờ chung, có hạn «sfDo»
  }

  // ✅ Cách 2: khoá Redis (SET NX PX) + bản cũ để phục vụ trong lúc chờ
  static final RedisScript<Long> RELEASE = RedisScript.of( «lkRelease»
      "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0", Long.class); «lkRelease»
  String homeLock() { «lock»
    String hit = redis.opsForValue().get(HOME);
    if (hit != null) return hit;
    String token = UUID.randomUUID().toString();
    Boolean won = redis.opsForValue().setIfAbsent("lock:home", token, Duration.ofSeconds(3)); // cả cụm 1 người thắng «lkAcquire»
    if (Boolean.TRUE.equals(won)) {
      try {
        String body = buildHome();
        redis.opsForValue().set(HOME, body, Duration.ofSeconds(60));
        redis.opsForValue().set(HOME + ":stale", body, Duration.ofHours(1)); // bản dự phòng sống lâu «lkStale»
        return body;
      } finally {
        redis.execute(RELEASE, List.of("lock:home"), token); // chỉ xoá khoá CỦA MÌNH «lkRelease»
      }
    }
    String stale = redis.opsForValue().get(HOME + ":stale"); «lkStale»
    if (stale != null) return stale;                   // thua khoá: trả bản cũ, không chạm DB «lkStale»
    return waitForKey(HOME, Duration.ofMillis(50), Duration.ofSeconds(1)); // chưa có bản cũ: đợi rồi đọc lại «lkWait»
  }

  // ✅ Cách 3: làm mới sớm theo xác suất (XFetch). Giá trị lưu kèm delta và expiry
  record Entry(String body, double delta, double expiry) {} // delta: build mất bao lâu (giây) «xf»
  String homeXFetch() {
    Entry e = readEntry(redis.opsForValue().get(HOME));
    double now = System.currentTimeMillis() / 1000.0;
    if (e != null && now - e.delta() * BETA * Math.log(ThreadLocalRandom.current().nextDouble()) < e.expiry()) { «xfGap»
      return e.body();                                // càng gần hạn càng dễ "trúng" «xfGap»
    }
    long t0 = System.nanoTime();                      // trúng: tự build lại TRƯỚC khi key hết hạn «xfRefresh»
    String body = buildHome();
    writeEntry(HOME, new Entry(body, (System.nanoTime() - t0) / 1e9, now + 60), Duration.ofSeconds(60)); «xfRefresh»
    return body;
  }

  // ✅ Cách 4: stale-while-revalidate: hạn mềm 60 s trong giá trị, hạn cứng 10 phút trên Redis
  String homeSWR() { «swr»
    SwrEntry e = readSwr(redis.opsForValue().get(HOME));
    if (e == null) return homeLock();                 // mất hẳn: dùng cách khoá «swr»
    if (Instant.now().isAfter(e.softExpiry()) «swrSoft»
        && Boolean.TRUE.equals(redis.opsForValue().setIfAbsent("lock:home", "1", Duration.ofSeconds(5)))) { «swrSoft»
      refresher.execute(this::refreshHome);           // làm mới ở nền (ThreadPoolTaskExecutor) «swrBg»
    }
    return e.body();                                  // vẫn trả bản cũ ngay «swrSoft»
  }
  void refreshHome() { «swrBg»
    try {
      writeSwr(HOME, new SwrEntry(buildHome(), Instant.now().plusSeconds(60)), Duration.ofMinutes(10)); «swrBg»
    } catch (DataAccessException e) {
      // DB lỗi: giữ bản cũ tới hạn cứng «swrBg»
    } finally { redis.delete("lock:home"); }
  }

  // ✅ Cách 5: nhiều key cùng nạp một lúc → TTL ngẫu nhiên ±10%
  static Duration ttlJitter(Duration base) { «jitter»
    return base.multipliedBy(90 + ThreadLocalRandom.current().nextInt(21)).dividedBy(100); «jitter»
  }
}
`,
  },
  csharp: {
    file: 'HomeService.cs',
    source: `// HomeService.cs: GET /api/home (StackExchange.Redis + Npgsql/Dapper)
public class HomeService(IDatabase redis, NpgsqlDataSource ds)
{
    const string Home = "home:v1";

    // ❌ Ngây thơ: cache-aside, TTL cố định 60 s
    public async Task<string> HomeNaive() { «naive»
        var hit = await redis.StringGetAsync(Home); «nGet»
        if (hit.HasValue) return hit!;                    // hit: ~1 ms
        var body = await BuildHome();                     // miss: query nặng 120 ms trên Postgres «nQuery»
        await redis.StringSetAsync(Home, body, TimeSpan.FromSeconds(60)); // mọi request miss đều SET lại «nSet»
        return body;
    }

    // ✅ Cách 1: singleflight trong một process: Lazy<Task> đảm bảo chỉ 1 lần chạy
    static readonly ConcurrentDictionary<string, Lazy<Task<string>>> Inflight = new(); «sf»
    public async Task<string> HomeSF() {
        var hit = await redis.StringGetAsync(Home);
        if (hit.HasValue) return hit!;
        var lazy = Inflight.GetOrAdd(Home, _ => new Lazy<Task<string>>(async () => { «sfDo»
            try {
                var b = await BuildHome();
                await redis.StringSetAsync(Home, b, TimeSpan.FromSeconds(60));
                return b;
            } finally { Inflight.TryRemove(Home, out _); }
        }));
        return await lazy.Value.WaitAsync(TimeSpan.FromSeconds(2)); // người đến sau chờ chung, có hạn «sfDo»
    }

    // ✅ Cách 2: khoá Redis (SET NX PX) + bản cũ để phục vụ trong lúc chờ
    public async Task<string> HomeLock() { «lock»
        var hit = await redis.StringGetAsync(Home);
        if (hit.HasValue) return hit!;
        var token = Guid.NewGuid().ToString();
        if (await redis.LockTakeAsync("lock:home", token, TimeSpan.FromSeconds(3))) { // SET NX PX: cả cụm 1 người thắng «lkAcquire»
            try {
                var body = await BuildHome();
                var tx = redis.CreateTransaction();
                _ = tx.StringSetAsync(Home, body, TimeSpan.FromSeconds(60));
                _ = tx.StringSetAsync(Home + ":stale", body, TimeSpan.FromHours(1)); // bản dự phòng sống lâu «lkStale»
                await tx.ExecuteAsync();
                return body;
            } finally {
                await redis.LockReleaseAsync("lock:home", token); // chỉ xoá khoá CỦA MÌNH (so token) «lkRelease»
            }
        }
        var stale = await redis.StringGetAsync(Home + ":stale"); «lkStale»
        if (stale.HasValue) return stale!;                // thua khoá: trả bản cũ, không chạm DB «lkStale»
        return await WaitForKey(Home, TimeSpan.FromMilliseconds(50), TimeSpan.FromSeconds(1)); // đợi rồi đọc lại «lkWait»
    }

    // ✅ Cách 3: làm mới sớm theo xác suất (XFetch). Giá trị lưu kèm delta và expiry
    record Entry(string Body, double Delta, double Expiry); // Delta: build mất bao lâu (giây) «xf»
    public async Task<string> HomeXFetch() {
        var e = Read<Entry>(await redis.StringGetAsync(Home));
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() / 1000.0;
        if (e is not null && now - e.Delta * Beta * Math.Log(Random.Shared.NextDouble()) < e.Expiry) «xfGap»
            return e.Body;                                // càng gần hạn càng dễ "trúng" «xfGap»
        var sw = Stopwatch.StartNew();                    // trúng: tự build lại TRƯỚC khi key hết hạn «xfRefresh»
        var body = await BuildHome();
        await Write(Home, new Entry(body, sw.Elapsed.TotalSeconds, now + 60), TimeSpan.FromSeconds(60)); «xfRefresh»
        return body;
    }

    // ✅ Cách 4: stale-while-revalidate: hạn mềm 60 s trong giá trị, hạn cứng 10 phút trên Redis
    public async Task<string> HomeSWR() { «swr»
        var e = Read<SwrEntry>(await redis.StringGetAsync(Home));
        if (e is null) return await HomeLock();           // mất hẳn: dùng cách khoá «swr»
        if (DateTimeOffset.UtcNow > e.SoftExpiry «swrSoft»
            && await redis.StringSetAsync("lock:home", "1", TimeSpan.FromSeconds(5), When.NotExists)) { «swrSoft»
            _ = Task.Run(RefreshHome);                    // làm mới ở nền, không await «swrBg»
        }
        return e.Body;                                    // vẫn trả bản cũ ngay «swrSoft»
    }
    async Task RefreshHome() { «swrBg»
        try {
            await Write(Home, new SwrEntry(await BuildHome(), DateTimeOffset.UtcNow.AddSeconds(60)), TimeSpan.FromMinutes(10)); «swrBg»
        } catch (NpgsqlException) { /* DB lỗi: giữ bản cũ tới hạn cứng */ } «swrBg»
        finally { await redis.KeyDeleteAsync("lock:home"); }
    }

    // ✅ Cách 5: nhiều key cùng nạp một lúc → TTL ngẫu nhiên ±10%
    static TimeSpan TtlJitter(TimeSpan b) => b * (0.9 + Random.Shared.NextDouble() * 0.2); «jitter»
}
`,
  },
  rust: {
    file: 'home.rs',
    source: `// home.rs: GET /api/home (redis-rs + sqlx + tokio)
const HOME: &str = "home:v1";

// ❌ Ngây thơ: cache-aside, TTL cố định 60 s
async fn home_naive(r: &mut ConnectionManager, db: &PgPool) -> anyhow::Result<String> { «naive»
    if let Some(hit) = r.get::<_, Option<String>>(HOME).await? { «nGet»
        return Ok(hit);                                // hit: ~1 ms
    }
    let body = build_home(db).await?;                  // miss: query nặng 120 ms trên Postgres «nQuery»
    r.set_ex::<_, _, ()>(HOME, &body, 60).await?;     // mọi request miss đều SET lại «nSet»
    Ok(body)
}

// ✅ Cách 1: gộp lời gọi trong process: moka chỉ chạy MỘT future init cho mỗi key
static LOCAL: Lazy<moka::future::Cache<&'static str, String>> = Lazy::new(|| «sf»
    moka::future::Cache::builder().time_to_live(Duration::from_secs(1)).build()); «sf»
async fn home_sf(r: ConnectionManager, db: PgPool) -> Result<String, Arc<anyhow::Error>> {
    LOCAL.try_get_with(HOME, async move { «sfDo»
        let mut r = r;
        if let Some(hit) = r.get::<_, Option<String>>(HOME).await? { return Ok(hit); }
        let body = build_home(&db).await?;
        r.set_ex::<_, _, ()>(HOME, &body, 60).await?;
        Ok(body)
    }).await                                           // người đến sau chờ chung future đó «sfDo»
}

// ✅ Cách 2: khoá Redis (SET NX PX) + bản cũ để phục vụ trong lúc chờ
static RELEASE: Lazy<redis::Script> = Lazy::new(|| redis::Script::new( «lkRelease»
    r#"if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end return 0"#)); «lkRelease»
async fn home_lock(r: &mut ConnectionManager, db: &PgPool) -> anyhow::Result<String> { «lock»
    if let Some(hit) = r.get::<_, Option<String>>(HOME).await? { return Ok(hit); }
    let token = Uuid::new_v4().to_string();
    let won: Option<String> = redis::cmd("SET").arg("lock:home").arg(&token) «lkAcquire»
        .arg("NX").arg("PX").arg(3000).query_async(r).await?; // cả cụm chỉ 1 request thắng «lkAcquire»
    if won.is_some() {
        let body = build_home(db).await;
        let _: i64 = RELEASE.key("lock:home").arg(&token).invoke_async(r).await?; // chỉ xoá khoá CỦA MÌNH «lkRelease»
        let body = body?;
        redis::pipe().atomic().set_ex(HOME, &body, 60) «lkStale»
            .set_ex(format!("{HOME}:stale"), &body, 3600).query_async::<()>(r).await?; // bản dự phòng sống lâu «lkStale»
        return Ok(body);
    }
    if let Some(stale) = r.get::<_, Option<String>>(format!("{HOME}:stale")).await? { «lkStale»
        return Ok(stale);                              // thua khoá: trả bản cũ, không chạm DB «lkStale»
    }
    wait_for_key(r, HOME, Duration::from_millis(50), Duration::from_secs(1)).await // đợi rồi đọc lại «lkWait»
}

// ✅ Cách 3: làm mới sớm theo xác suất (XFetch). Giá trị lưu kèm delta và expiry
#[derive(Serialize, Deserialize)]
struct Entry { body: String, delta: f64, expiry: f64 } // delta: build mất bao lâu (giây) «xf»
async fn home_xfetch(r: &mut ConnectionManager, db: &PgPool) -> anyhow::Result<String> {
    if let Some(raw) = r.get::<_, Option<String>>(HOME).await? {
        let e: Entry = serde_json::from_str(&raw)?;
        if unix_now() - e.delta * BETA * rand::random::<f64>().ln() < e.expiry { «xfGap»
            return Ok(e.body);                         // càng gần hạn càng dễ "trúng" «xfGap»
        }
    }
    let t0 = Instant::now();                           // trúng: tự build lại TRƯỚC khi key hết hạn «xfRefresh»
    let body = build_home(db).await?;
    let e = Entry { body: body.clone(), delta: t0.elapsed().as_secs_f64(), expiry: unix_now() + 60.0 };
    r.set_ex::<_, _, ()>(HOME, serde_json::to_string(&e)?, 60).await?; «xfRefresh»
    Ok(body)
}

// ✅ Cách 4: stale-while-revalidate: hạn mềm 60 s trong giá trị, hạn cứng 10 phút trên Redis
async fn home_swr(mut r: ConnectionManager, db: PgPool) -> anyhow::Result<String> { «swr»
    let Some(raw) = r.get::<_, Option<String>>(HOME).await? else { return home_lock(&mut r, &db).await }; // mất hẳn «swr»
    let e: SwrEntry = serde_json::from_str(&raw)?;
    if unix_now() > e.soft_expiry { «swrSoft»
        let won: Option<String> = redis::cmd("SET").arg("lock:home").arg(1).arg("NX").arg("PX").arg(5000) «swrSoft»
            .query_async(&mut r).await?;
        if won.is_some() { tokio::spawn(refresh_home(r.clone(), db.clone())); } // làm mới ở nền «swrBg»
    }
    Ok(e.body)                                         // vẫn trả bản cũ ngay «swrSoft»
}
async fn refresh_home(mut r: ConnectionManager, db: PgPool) { «swrBg»
    if let Ok(body) = build_home(&db).await {          // DB lỗi: giữ bản cũ tới hạn cứng «swrBg»
        let e = SwrEntry { body, soft_expiry: unix_now() + 60.0 };
        let _: redis::RedisResult<()> = r.set_ex(HOME, serde_json::to_string(&e).unwrap(), 600).await; «swrBg»
    }
    let _: redis::RedisResult<()> = r.del("lock:home").await;
}

// ✅ Cách 5: nhiều key cùng nạp một lúc → TTL ngẫu nhiên ±10%
fn ttl_jitter(base: u64) -> u64 { base * rand::thread_rng().gen_range(90..=110) / 100 } «jitter»
`,
  },
};

const SQL = `-- home.sql: query dựng trang chủ (PostgreSQL 16), ~120 ms CPU khi DB rảnh
SELECT p.id, p.name, p.price, p.thumb_url, s.sold_24h
FROM products p
JOIN (
  SELECT oi.product_id, sum(oi.qty) AS sold_24h
  FROM order_items oi
  JOIN orders o ON o.id = oi.order_id
  WHERE o.created_at > now() - interval '24 hours'
  GROUP BY oi.product_id
  ORDER BY sum(oi.qty) DESC
  LIMIT 50
) s ON s.product_id = p.id
ORDER BY s.sold_24h DESC;

-- Lúc stampede: bao nhiêu bản sao của CÙNG một query đang chạy?
SELECT count(*) AS copies, max(now() - query_start) AS longest
FROM pg_stat_activity
WHERE state = 'active' AND query LIKE '%sold_24h%';

-- Hàng rào: query trang chủ không được chạy quá 2 s
ALTER ROLE api SET statement_timeout = '2s';

-- Giảm giá của một lần miss: tính sẵn top 50 vào bảng tổng hợp
CREATE MATERIALIZED VIEW home_top AS
SELECT oi.product_id, sum(oi.qty) AS sold_24h
FROM order_items oi JOIN orders o ON o.id = oi.order_id
WHERE o.created_at > now() - interval '24 hours'
GROUP BY oi.product_id ORDER BY 2 DESC LIMIT 50;
CREATE UNIQUE INDEX ON home_top (product_id);
-- job mỗi phút (không khoá người đọc):
REFRESH MATERIALIZED VIEW CONCURRENTLY home_top;
`;

const REDIS = `# redis.txt: quan sát cache bằng redis-cli
TTL home:v1                      # còn bao nhiêu giây; -2 = đã mất
GET lock:home                    # ai đang giữ khoá làm mới (token)
PTTL lock:home                   # khoá còn bao lâu
TTL home:v1:stale                # bản dự phòng (Cách 2)

# Tỉ lệ hit toàn Redis (đếm dồn từ lúc khởi động)
INFO stats                       # keyspace_hits, keyspace_misses

# Key nóng nhất (cần maxmemory-policy *-lfu)
redis-cli --hotkeys

# Xem lệnh đang chạy, CHỈ vài giây trên production
redis-cli MONITOR | grep home:v1

# Mô phỏng hết hạn ngay giờ cao điểm
DEL home:v1

# Khoá làm mới: SET NX PX, nhả bằng Lua (so token rồi mới xoá)
SET lock:home 6f1c-a2 NX PX 3000
EVAL "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0" 1 lock:home 6f1c-a2
`;

const lineOf = (src: string, needle: string) => src.split('\n').findIndex((l) => l.includes(needle)) + 1;
const Q = (needle: string, end?: string) => `home.sql:${lineOf(SQL, needle)}${end ? `-${lineOf(SQL, end)}` : ''}`;
const RD = (needle: string, end?: string) => `redis.txt:${lineOf(REDIS, needle)}${end ? `-${lineOf(REDIS, end)}` : ''}`;

/* ---------------- Kịch bản ---------------- */

function parseStrategy(v: unknown): Strategy {
  return v === 'singleflight' || v === 'xfetch' || v === 'swr' || v === 'jitter' ? v : 'lock';
}
function parseN(v: unknown) {
  return Math.min(12, Math.max(2, Math.round(Number(v) || 6)));
}
function parseCap(v: unknown) {
  return Math.min(400, Math.max(100, Math.round(Number(v) || 200)));
}

const LANES = ['R1 · api-1', 'R2 · api-2', 'R3 · api-1'];
const NORMAL_DB: Db = { cpu: 8, active: 0, pool: 6, wait: 0 };
const NORMAL_TILES: Tiles = { hit: '99,98%', dbq: '50/s', p99: '12 ms', err: '0%' };
const BODY = '{…} 38 KB';

function build(inputs: Record<string, unknown>) {
  const strategy = parseStrategy(inputs.strategy);
  const n = parseN(inputs.instances);
  const cap = parseCap(inputs.dbCap);
  const C = n * POOL;
  const nv = cycle('naive', n, cap);
  const st = cycle(strategy, n, cap);
  const P = Math.round(cap * Q0);

  const r = recorder<S>({
    head: 'Trang chủ shop · 20:00 · giờ cao điểm',
    phase: { text: 'Bài toán', tone: 'dns' },
    panel: 'arch',
    lanes: LANES,
    evs: [],
    tick: 0,
    keys: [{ k: 'home:v1', v: BODY, ttl: '41 s', tone: 'dns' }],
    db: NORMAL_DB,
    inst: Array.from({ length: n }, () => 0),
    chartKind: null,
    jitterOn: false,
    tiles: NORMAL_TILES,
    caption: `${fmt(R)} request/giây · ${n} instance API · pool ${POOL}/instance · Postgres chịu ~${cap} query trang chủ/giây`,
    verdict: null,
  });
  const s = r.state;
  let eid = 0;
  const ev = (lane: number, text: string, res: string | undefined, tone: Tone, same = false) => {
    if (!same) s.tick++;
    s.evs.push({ id: eid++, t: s.tick, lane, text, res, tone });
  };
  const resetTl = () => {
    s.panel = 'timeline';
    s.evs = [];
    s.tick = 0;
    s.verdict = null;
  };
  const instAll = (q: number) => {
    s.inst = Array.from({ length: n }, () => q);
  };

  /* ======== 1. Bài toán ======== */
  r.step({
    title: 'Bài toán: trang chủ 5.000 request/giây, cache 60 giây',
    note: (
      <>
        <p>
          Trang chủ hiện "top 50 bán chạy 24 giờ qua". Câu SQL dựng nó gom hàng triệu dòng <code>order_items</code>: <b>120 ms CPU</b> mỗi lần
          khi DB rảnh. Vì thế kết quả được cache trong Redis ở key <code>home:v1</code>, <b>TTL 60 giây</b>.
        </p>
        <p>
          Giờ cao điểm 20:00: <b>{fmt(R)} request/giây</b> vào trang chủ, chia cho <b>{n} instance API</b>, mỗi instance pool {POOL} connection
          (tổng {C}). Postgres 16 vCPU chạy được khoảng <b>{cap} lần query trang chủ mỗi giây</b> nếu dồn toàn lực, nghĩa là ~{P} query cùng lúc
          mà chưa chậm đi.
        </p>
        <p>
          Cache trúng 99,98%. Postgres chỉ thấy ~50 query/giây (giỏ hàng, đặt hàng). Mọi thứ đều xanh. Cho tới khi key hết hạn.
        </p>
      </>
    ),
    code: Q('home.sql', 'ORDER BY s.sold_24h DESC'),
    log: log.app(`20:00 home rps=${fmt(R)} hit=99.98% db_qps=50 cpu=8%`),
  });

  r.step(
    {
      title: 'Code ngây thơ: cache-aside với TTL cố định',
      note: (
        <>
          <p>
            Mẫu quen thuộc nhất: <code>GET</code> Redis; có thì trả; không có thì chạy query, <code>SET … EX 60</code>, trả về. Đúng về dữ liệu,
            dễ đọc, và đủ tốt cho 95% các key.
          </p>
          <p>
            Chỗ hỏng nằm ở dòng "không có thì chạy query": <b>mọi</b> request thấy miss đều tự chạy query, không ai biết người khác cũng đang làm
            đúng việc đó.
          </p>
        </>
      ),
      code: 'home:@naive',
      log: log.app('homeNaive(): GET → miss → buildHome() → SET EX 60'),
    },
    (s) => {
      s.phase = { text: 'Code ngây thơ', tone: 'danger' };
      s.head = `Trang chủ · ${KIND_NAME.naive}`;
    },
  );

  r.step(
    {
      title: '3 giờ sáng: 50 request/giây, hết hạn không ai thấy',
      note: (
        <>
          <p>
            Lúc vắng khách, key hết hạn, trong 120 ms dựng lại chỉ có <b>50 × 0,12 = 6 request</b> cùng thấy miss. 6 query song song, DB nhún vai.
            Test tải ở staging với 100 request/giây cũng xanh.
          </p>
          <p>
            Số request cùng miss = <b>tốc độ đến × thời gian dựng lại</b>. Ở 5.000 request/giây, con số đó là <b>{fmt(R * Q0)}</b> ngay trong
            120 ms đầu, và thời gian dựng lại còn dài ra khi DB bắt đầu ngộp.
          </p>
        </>
      ),
      log: log.app('03:00 rps=50 → 50 × 0.12 s = 6 concurrent misses'),
    },
    (s) => {
      s.head = 'Trang chủ · 03:00 · vắng khách';
      s.keys = [{ k: 'home:v1', v: '(vừa hết hạn)', ttl: '-2', tone: 'muted' }];
      s.db = { cpu: 12, active: 6, pool: 6, wait: 0 };
      s.inst = Array.from({ length: n }, (_, i) => (i < 6 ? 1 : 0));
      s.tiles = { hit: '99,9%', dbq: '6 query', p99: '140 ms', err: '0%' };
      s.caption = '50 request/giây: 6 request cùng miss, không ai để ý';
    },
  );

  /* ======== 2. Stampede ======== */
  r.step(
    {
      title: '20:00:00.000: home:v1 hết hạn giữa giờ cao điểm',
      note: (
        <>
          <p>
            TTL về 0, Redis xoá key. Ba request tới gần như cùng lúc: R1 và R3 vào api-1, R2 vào api-2. Cả ba <code>GET home:v1</code> → <b>nil</b>.
          </p>
          <p>
            Bảng bên trái là dòng thời gian: mỗi hàng là một thời điểm, mỗi cột là một request. Phía sau ba request này còn hàng nghìn request
            khác đang làm y hệt.
          </p>
        </>
      ),
      code: 'home:@nGet',
      log: log.warn('20:00:00.000 home:v1 expired; GET → (nil) × 3'),
    },
    (s) => {
      resetTl();
      s.head = 'Trang chủ · 20:00:00 · key hết hạn';
      s.keys = [{ k: 'home:v1', v: '(nil)', ttl: '-2', tone: 'danger' }];
      s.db = NORMAL_DB;
      instAll(0);
      s.tiles = NORMAL_TILES;
      s.caption = 'Mỗi cột là một request, đọc từ trên xuống theo thời gian';
      ev(0, 'GET home:v1', '→ nil (miss)', 'danger');
      ev(1, 'GET home:v1', '→ nil (miss)', 'danger', true);
      ev(2, 'GET home:v1', '→ nil (miss)', 'danger', true);
    },
  );

  r.step(
    {
      title: `t2: cả ba cùng chạy query nặng, cùng ${fmt(Math.min(C, R * Q0))} request khác`,
      note: (
        <>
          <p>
            Cả ba gọi <code>buildHome()</code>. Không chỉ ba: trong 120 ms đầu đã có {fmt(R * Q0)} request miss, nhưng pool cả cụm chỉ có {C}{' '}
            connection, nên <b>{fmt(nv.conc)} query giống hệt nhau</b> chạy cùng lúc trên Postgres. Phần còn lại xếp hàng chờ connection.
          </p>
          <p>
            Postgres chỉ chạy hiệu quả ~{P} query loại này cùng lúc. {nv.conc > P ? `Với ${fmt(nv.conc)} query, mỗi query chậm đi ~${dec(nv.conc / P)} lần.` : 'Vừa đủ sức.'}
          </p>
        </>
      ),
      code: 'home:@nQuery',
      log: log.warn(`pg: ${fmt(nv.conc)} × "SELECT … sold_24h" active, cpu=100%`),
    },
    (s) => {
      ev(0, 'SELECT top 50 …', `⏳ chạy (1/${fmt(nv.conc)})`, 'kernel');
      ev(1, 'SELECT top 50 …', '⏳ chạy', 'kernel', true);
      ev(2, 'xin connection', C <= R * Q0 ? '⏳ pool api-1 hết' : '⏳ chạy', 'muted', true);
      s.db = { cpu: 100, active: nv.conc, pool: C, wait: Math.max(0, Math.round(R * Q0) - C) };
      instAll(POOL);
      s.tiles = { hit: '0%', dbq: `${fmt(R)}/s`, p99: '…', err: '…' };
    },
  );

  r.step(
    {
      title: `t3: DB 100% CPU, query 120 ms thành ${msText(nv.t1 * 1000)}`,
      note: (
        <>
          <p>
            Không ai SET lại được cho tới khi query <b>đầu tiên</b> xong. Mà query đầu tiên đang phải chia CPU với {fmt(nv.conc - 1)} bản sao của
            chính nó. Nó xong sau ~<b>{msText(nv.t1 * 1000)}</b> thay vì 120 ms.
          </p>
          <p>
            Trong {msText(nv.t1 * 1000)} đó, {fmt(R)} request/giây tiếp tục tới, tiếp tục miss. Tổng cộng <b>{fmt(nv.missed)} request</b> đã thấy
            miss và cam kết sẽ chạy query. Đây là <b>thundering herd</b>: cả đàn cùng lao vào một chỗ.
          </p>
        </>
      ),
      code: Q('Lúc stampede', "query LIKE '%sold_24h%'"),
      log: log.warn(`first rebuild takes ${msText(nv.t1 * 1000)}; ${fmt(nv.missed)} requests missed meanwhile`),
    },
    (s) => {
      ev(1, 'GET (request mới)', `→ nil × ${fmt(nv.missed)}`, 'danger');
      s.db = { cpu: 100, active: nv.conc, pool: C, wait: Math.max(0, nv.missed - C) };
    },
  );

  r.step(
    {
      title: 't4: R1 xong, SET home:v1. Nhưng hàng nghìn query vẫn phải chạy',
      note: (
        <>
          <p>
            R1 SET lại key lúc ~{msText(nv.t1 * 1000)}. Request <b>mới</b> từ giờ đã hit cache. Nhưng {fmt(nv.missed - 1)} request đã miss trước đó
            vẫn đứng trong hàng chờ connection và <b>không kiểm tra lại cache</b>: tới lượt là chạy query, rồi SET đè lên đúng giá trị đó.
          </p>
          <p>Toàn bộ công việc đó vô ích: chúng tính ra cùng một kết quả mà R1 vừa lưu.</p>
        </>
      ),
      code: 'home:@nSet',
      log: log.app(`R1: SET home:v1 EX 60 at t=${msText(nv.t1 * 1000)}`),
    },
    (s) => {
      ev(0, 'SET home:v1 EX 60', `✓ sau ${msText(nv.t1 * 1000)}`, 'ok');
      ev(1, 'SET home:v1 EX 60', 'lặp lại, vô ích', 'muted', true);
      s.keys = [{ k: 'home:v1', v: BODY, ttl: '60 s', tone: 'dns' }];
    },
  );

  r.step(
    {
      title: nv.failed > 0 ? `t5: R3 chờ connection quá 2 s → 503` : 't5: R3 chạy query muộn, rồi cũng SET đè',
      note: (
        <>
          {nv.failed > 0 ? (
            <p>
              Postgres xả được ~{cap} query/giây. Trong 2 giây chờ tối đa, chỉ ~{fmt(nv.served)} request lấy được connection. R3 và{' '}
              <b>{fmt(nv.failed)} request khác</b> chờ quá 2 s, nhận <b>503</b>. Người dùng thấy trang trắng, bấm F5: thêm request nữa.
            </p>
          ) : (
            <p>
              Lần này pool đủ nhỏ so với sức DB: mọi request đều chờ được tới lượt. Không ai bị 503, nhưng p99 trong lúc đó là{' '}
              <b>{msText(nv.p99)}</b>.
            </p>
          )}
          <p>
            Postgres ở 100% CPU trong <b>~{dec(nv.brown)} giây</b> chỉ để tính đi tính lại một kết quả.
          </p>
        </>
      ),
      log: nv.failed > 0 ? log.warn(`R3: pool timeout 2s → 503 (×${fmt(nv.failed)})`) : log.warn(`p99=${msText(nv.p99)}`),
    },
    (s) => {
      ev(2, nv.failed > 0 ? 'chờ pool > 2 s' : 'SELECT (muộn) · SET', nv.failed > 0 ? '✗ 503' : 'lặp lại', nv.failed > 0 ? 'danger' : 'muted');
      s.tiles = { hit: '—', dbq: `${fmt(R)}/s`, p99: msText(nv.p99), err: `${dec(nv.err)}%` };
      s.verdict = { text: nv.failed > 0 ? `${fmt(nv.failed)} lỗi 503 ✗` : `p99 ${msText(nv.p99)} ✗`, tone: 'danger' };
    },
  );

  r.step(
    {
      title: `Cả chu kỳ: ${fmt(nv.served)} query cho 1 kết quả, ${dec(nv.err)}% lỗi`,
      note: (
        <>
          <p>
            Biểu đồ 10 giây quanh lúc hết hạn. Thanh xanh là query trang chủ Postgres hoàn thành mỗi nửa giây, chạm trần {cap}/giây suốt ~
            {dec(nv.brown)} s. Thanh đỏ là 503.
          </p>
          <p>
            Và chuyện này lặp lại <b>mỗi 60 giây</b>, đúng lúc TTL hết. Người dùng thấy "cứ mỗi phút web lag một lần". Dashboard trung bình theo
            phút gần như không lộ ra: cần nhìn p99 và biểu đồ theo giây.
          </p>
        </>
      ),
      log: log.warn(`per expiry: db_queries=${fmt(nv.served)} 503=${fmt(nv.failed)} cpu100%=${dec(nv.brown)}s`),
    },
    (s) => {
      s.panel = 'chart';
      s.chartKind = 'naive';
      s.db = { cpu: 100, active: Math.min(C, nv.conc), pool: C, wait: Math.max(0, nv.missed - C) };
    },
  );

  r.step(
    {
      title: 'Dây chuyền: checkout dùng chung pool cũng sập',
      note: (
        <>
          <p>
            Pool connection là <b>tài nguyên chung</b>: <code>POST /checkout</code>, <code>/cart</code> (~{OTHER} request/giây) cũng cần connection.
            Trong ~{dec(nv.cascade)} giây pool bị trang chủ chiếm hết, chúng cũng chờ và lỗi. Một key cache hết hạn làm hỏng cả <b>luồng thanh
            toán</b>, nơi mất tiền thật.
          </p>
          <p>
            Retry làm mọi thứ tệ hơn: client thử lại sau 503, LB thử lại sang instance khác. Nếu query trang chủ chậm tới mức vượt{' '}
            <code>statement_timeout</code>, <b>không ai SET được</b> và hệ thống có thể kẹt luôn ở trạng thái quá tải (metastable failure) cho tới
            khi có người can thiệp.
          </p>
          <p className="muted">
            Thêm instance làm tệ hơn: thử kéo "Số instance API" lên 12. Pool tổng lớn hơn → nhiều query song song hơn → mỗi query chậm hơn →
            cửa sổ miss dài hơn.
          </p>
        </>
      ),
      log: log.warn(`checkout: pool wait > 2s for ~${dec(nv.cascade)}s → 503`),
    },
    (s) => {
      s.panel = 'arch';
      s.caption = 'Một key hết hạn → DB 100% → pool chung cạn → checkout lỗi';
    },
  );

  r.step(
    {
      title: 'Vì sao hỏng: nhiều người cùng làm lại một việc, cùng một lúc',
      note: (
        <>
          <p>Stampede cần đủ ba điều kiện, và mỗi cách sửa phá một điều kiện:</p>
          <ul>
            <li>
              <b>Nhiều người cùng làm lại</b> → cho đúng một người làm: singleflight (trong process), khoá Redis (cả cụm).
            </li>
            <li>
              <b>Phải chờ kết quả mới</b> → cho trả bản cũ trong lúc làm lại: stale-while-revalidate, bản dự phòng.
            </li>
            <li>
              <b>Cùng một thời điểm</b> → làm lại trước khi hết hạn (XFetch), hoặc rải thời điểm hết hạn (jitter, cho nhiều key).
            </li>
          </ul>
          <p>
            Bạn đang xem: <b>{KIND_NAME[strategy]}</b>. Đổi "Cách chống" trong Thử nghiệm để xem các cách khác.
          </p>
        </>
      ),
      code: 'home:@naive',
      log: log.app('herd = many × same work × same moment'),
    },
    (s) => {
      s.caption = 'Phá một trong ba điều kiện: nhiều người · phải chờ · cùng lúc';
      s.verdict = null;
    },
  );

  /* ======== 3. Cách sửa ======== */
  const fixHead = (title: string, tone: Tone) => {
    s.phase = { text: SHORT[strategy].replace(/^\d · /, ''), tone };
    s.head = `Trang chủ · ${title}`;
    resetTl();
    s.keys = [{ k: 'home:v1', v: '(nil)', ttl: '-2', tone: 'danger' }];
    s.db = NORMAL_DB;
    instAll(0);
    s.tiles = NORMAL_TILES;
  };

  if (strategy === 'singleflight') {
    r.step(
      {
        title: 'Cách 1: singleflight: trong một process, chỉ một người đi hỏi DB',
        note: (
          <>
            <p>
              Trong mỗi instance, giữ một bảng "việc đang làm" theo key. Request đầu tiên thấy miss trở thành <b>leader</b> và chạy query. Request
              sau thấy đã có người làm thì <b>chờ chung kết quả</b> đó thay vì tự làm.
            </p>
            <p>
              Go có sẵn <code>singleflight.Group</code>; Node dùng một <code>Map</code> các Promise; Java <code>computeIfAbsent</code> với
              CompletableFuture; C# <code>Lazy&lt;Task&gt;</code>; Rust <code>moka</code> <code>try_get_with</code>.
            </p>
          </>
        ),
        code: 'home:@sf,@sfDo',
        log: log.app('singleflight.Do("home:v1", buildHome)'),
      },
      () => {
        fixHead(KIND_NAME.singleflight, 'ok');
        s.caption = 'Chạy lại lúc 20:00:00: R1, R3 cùng api-1, R2 ở api-2';
      },
    );
    r.step(
      {
        title: 't1: R1 thành leader ở api-1, R3 chờ chung, R2 là leader ở api-2',
        note: (
          <>
            <p>
              R1 miss trước, mở "chuyến bay" cho <code>home:v1</code> trong api-1. R3 cũng ở api-1, thấy chuyến bay đang có, <b>đứng chờ</b>. R2 ở
              api-2: bảng của api-2 trống, nên R2 thành leader của api-2.
            </p>
            <p>
              Mỗi instance đúng <b>một</b> query. Cả cụm: <b>{n} query</b> thay vì {fmt(nv.served)}.
            </p>
          </>
        ),
        code: 'home:@sfDo',
        log: [log.app('api-1: R1 leader, R3 waits'), log.app('api-2: R2 leader')],
      },
      () => {
        ev(0, 'GET → nil · Do()', 'leader api-1', 'app');
        ev(1, 'GET → nil · Do()', 'leader api-2', 'app', true);
        ev(2, 'GET → nil · Do()', '⏳ chờ chuyến của R1', 'muted', true);
      },
    );
    r.step(
      {
        title: `t2: ${n} query trên Postgres, ${st.cpu}% CPU`,
        note: (
          <p>
            Mỗi instance gửi đúng 1 query: {n} query song song, DB chạy được ~{P} cùng lúc nên {n <= P ? 'không chậm đi' : `chậm đi ${dec(n / P)} lần`}.
            Các request khác trong lúc này (≈{fmt(st.missed)} request) đều đứng chờ trong RAM, <b>không giữ connection</b>.
          </p>
        ),
        code: 'home:@sfDo',
        log: log.app(`pg: ${n} active home queries, cpu=${st.cpu}%`),
      },
      () => {
        ev(0, 'SELECT top 50 …', '120 ms', 'kernel');
        ev(1, 'SELECT top 50 …', '120 ms', 'kernel', true);
        s.db = { cpu: st.cpu, active: n, pool: n + 6, wait: 0 };
        instAll(1);
        s.tiles = { hit: '—', dbq: `${n} query`, p99: '…', err: '0%' };
      },
    );
    r.step(
      {
        title: `t3: R1 xong, R3 nhận cùng kết quả; R2 SET thêm một lần`,
        note: (
          <>
            <p>
              Sau {msText(st.t1 * 1000)}, leader trả kết quả cho mọi người đang chờ trong instance của nó. R3 không tốn query nào. p99 trong cửa
              sổ này ~<b>{msText(st.p99)}</b>: những ai rơi vào lúc dựng lại phải chờ thêm tối đa 120 ms.
            </p>
            <p>R2 (api-2) cũng SET: {n} lần SET cùng giá trị. Lãng phí nhỏ, vô hại.</p>
          </>
        ),
        code: 'home:@sfDo',
        log: log.ok(`singleflight: ${n} queries per expiry, 0 errors`),
      },
      () => {
        ev(0, 'SET home:v1 EX 60', '✓ trả R1 + R3', 'ok');
        ev(2, '(nhận kết quả của R1)', '✓ 200', 'ok', true);
        ev(1, 'SET home:v1 EX 60', '✓ (lần thứ 2)', 'ok', true);
        s.keys = [{ k: 'home:v1', v: BODY, ttl: '60 s', tone: 'dns' }];
        s.db = { cpu: 8, active: 0, pool: 6, wait: 0 };
        instAll(0);
        s.tiles = { hit: '99,98%', dbq: `${n} query`, p99: msText(st.p99), err: '0%' };
        s.verdict = { text: `${n} query, 0 lỗi ✓`, tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'Cả chu kỳ: biểu đồ gần như phẳng',
        note: (
          <p>
            So với bản ngây thơ (viền đứt), DB chỉ thấy {n} query mỗi lần hết hạn. Không 503, không dây chuyền. Một dòng code thư viện, không cần
            hạ tầng mới.
          </p>
        ),
        log: log.ok(`per expiry: ${n} db queries (naive: ${fmt(nv.served)})`),
      },
      () => {
        s.panel = 'chart';
        s.chartKind = 'singleflight';
      },
    );
    r.step(
      {
        title: 'Cái giá: vẫn N query, ai cũng phải chờ, leader treo thì cả nhóm treo',
        note: (
          <ul>
            <li>
              <b>Chỉ trong một process</b>: 50 pod là 50 query. Với query 2 giây hay DB yếu, chừng đó vẫn có thể là quá nhiều.
            </li>
            <li>
              Người đến sau vẫn <b>phải chờ</b> 120 ms (hoặc lâu hơn nếu DB chậm). Không có bản cũ để trả ngay.
            </li>
            <li>
              Leader treo hoặc bị huỷ (client đóng kết nối) thì cả nhóm lỗi theo: tách context của leader, đặt timeout cho người chờ.
            </li>
            <li>Lỗi cũng bị chia sẻ: query lỗi một lần → mọi người chờ nhận cùng lỗi (tốt: không ai thử lại dồn dập).</li>
          </ul>
        ),
        code: 'home:@sfDo',
        log: log.app('singleflight: per-process only'),
      },
      () => {
        s.panel = 'arch';
      },
    );
  }

  if (strategy === 'lock') {
    r.step(
      {
        title: 'Cách 2: khoá Redis: cả cụm chỉ một người dựng lại, người khác dùng bản cũ',
        note: (
          <>
            <p>
              Request miss thử <code>SET lock:home &lt;token&gt; NX PX 3000</code>: chỉ <b>một</b> request trong cả {n} instance nhận OK. Người
              thắng chạy query. Người thua <b>không chờ</b>: đọc <code>home:v1:stale</code>, một bản sao sống 1 giờ được ghi kèm mỗi lần dựng.
            </p>
            <p>
              Token ngẫu nhiên để lúc nhả khoá chỉ xoá <b>khoá của mình</b> (Lua: GET so token rồi mới DEL), không xoá nhầm khoá của người khác
              nếu khoá mình đã hết hạn.
            </p>
          </>
        ),
        code: 'home:@lock,@lkAcquire,@lkStale',
        log: log.app('SET lock:home <token> NX PX 3000'),
      },
      () => {
        fixHead(KIND_NAME.lock, 'ok');
        s.keys = [
          { k: 'home:v1', v: '(nil)', ttl: '-2', tone: 'danger' },
          { k: 'home:v1:stale', v: BODY, ttl: '3.540 s', tone: 'dns' },
          { k: 'lock:home', v: '(trống)', ttl: '–', tone: 'muted' },
        ];
        s.caption = 'Chạy lại lúc 20:00:00: R1, R3 cùng api-1, R2 ở api-2';
      },
    );
    r.step(
      {
        title: 't1: R1 SET NX → OK (thắng khoá)',
        note: (
          <p>
            R1 miss, gửi <code>SET lock:home 6f1c NX PX 3000</code>. Key chưa tồn tại → Redis ghi và trả <b>OK</b>. Redis xử lý lệnh tuần tự trên
            một luồng, nên trong cùng mili-giây cũng chỉ một lệnh SET NX thắng.
          </p>
        ),
        code: 'home:@lkAcquire',
        log: log.app('R1: SET lock:home 6f1c NX PX 3000 → OK'),
      },
      () => {
        ev(0, 'GET → nil · SET NX', '→ OK, thắng khoá', 'app');
        s.keys = [
          { k: 'home:v1', v: '(nil)', ttl: '-2', tone: 'danger' },
          { k: 'home:v1:stale', v: BODY, ttl: '3.540 s', tone: 'dns' },
          { k: 'lock:home', v: '6f1c (R1)', ttl: '3.000 ms', tone: 'kernel' },
        ];
      },
    );
    r.step(
      {
        title: 't2: R2, R3 SET NX → nil (thua), trả bản cũ trong 3 ms',
        note: (
          <>
            <p>
              R2, R3 và mọi request miss khác nhận <b>nil</b>. Chúng đọc <code>home:v1:stale</code> (dữ liệu cũ hơn ~60 giây) và trả 200 ngay.
              Người dùng không biết có chuyện gì.
            </p>
            <p className="muted">
              Mỗi request miss tốn thêm 2 lệnh Redis (SET NX + GET stale): ~{fmt(R * Q0)} lệnh trong 120 ms. Redis chịu dễ dàng. Muốn bớt nữa thì
              đặt singleflight trước khoá: mỗi instance chỉ 1 request đi thử khoá.
            </p>
          </>
        ),
        code: 'home:@lkStale',
        log: [log.app('R2: SET NX → nil; GET home:v1:stale → 200'), log.app('R3: same')],
      },
      () => {
        ev(1, 'SET NX → nil · GET stale', '✓ 200 bản cũ, 3 ms', 'dns');
        ev(2, 'SET NX → nil · GET stale', '✓ 200 bản cũ, 3 ms', 'dns', true);
        s.tiles = { hit: '100% (cũ)', dbq: '1 query', p99: '…', err: '0%' };
      },
    );
    r.step(
      {
        title: 't3: R1 query một mình: 120 ms, CPU DB nhích nhẹ',
        note: (
          <p>
            Postgres chỉ thấy <b>1 query</b> trang chủ. Nó chạy với tốc độ lúc rảnh: 120 ms. CPU từ 8% lên ~{st.cpu}% trong chớp mắt. Pool gần như
            không bị đụng.
          </p>
        ),
        code: 'home:@lkAcquire',
        log: log.app('pg: 1 active home query, 120 ms'),
      },
      () => {
        ev(0, 'SELECT top 50 …', '120 ms (một mình)', 'kernel');
        s.db = { cpu: st.cpu, active: 1, pool: 7, wait: 0 };
        s.inst = Array.from({ length: n }, (_, i) => (i === 0 ? 1 : 0));
      },
    );
    r.step(
      {
        title: 't4: R1 SET home:v1 + stale, nhả khoá bằng Lua',
        note: (
          <>
            <p>
              R1 ghi <code>home:v1</code> (TTL 60 s) và <code>home:v1:stale</code> (TTL 1 giờ) trong một MULTI, rồi chạy script nhả khoá: chỉ DEL
              nếu giá trị vẫn là <code>6f1c</code>.
            </p>
            <p>
              Kết quả cả chu kỳ: <b>1 query, 0 lỗi, p99 {msText(st.p99)}</b>.
            </p>
          </>
        ),
        code: 'home:@lkStale,@lkRelease',
        log: [log.app('R1: MULTI SET home:v1 EX 60; SET home:v1:stale EX 3600; EXEC'), log.ok('R1: EVAL release → 1')],
      },
      () => {
        ev(0, 'SET home:v1 · nhả khoá', '✓ 200', 'ok');
        s.keys = [
          { k: 'home:v1', v: BODY, ttl: '60 s', tone: 'dns' },
          { k: 'home:v1:stale', v: BODY, ttl: '3.600 s', tone: 'dns' },
          { k: 'lock:home', v: '(đã nhả)', ttl: '–', tone: 'muted' },
        ];
        s.db = NORMAL_DB;
        instAll(0);
        s.tiles = { hit: '99,98%', dbq: '1 query', p99: msText(st.p99), err: '0%' };
        s.verdict = { text: '1 query, 0 lỗi ✓', tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'Cả chu kỳ: một thanh nhỏ duy nhất',
        note: <p>So với bản ngây thơ (viền đứt): {fmt(nv.served)} query → 1 query. Không phụ thuộc số instance: kéo lên 12 instance vẫn là 1.</p>,
        log: log.ok(`per expiry: 1 db query (naive: ${fmt(nv.served)})`),
      },
      () => {
        s.panel = 'chart';
        s.chartKind = 'lock';
      },
    );
    r.step(
      {
        title: 'Cái giá: TTL của khoá, người giữ khoá chết, lần đầu chưa có bản cũ',
        note: (
          <ul>
            <li>
              <b>TTL khoá phải dài hơn thời gian dựng</b>. Query lâu hơn 3 s (DB chậm) → khoá hết hạn → người thứ hai cũng dựng. Đặt TTL rộng
              (vài lần p99 của query) và kèm <code>statement_timeout</code>.
            </li>
            <li>
              <b>Người giữ khoá chết</b> giữa chừng: không ai dựng cho tới khi khoá hết hạn (3 s). Có bản cũ thì người dùng không thấy gì.
            </li>
            <li>
              <b>Lần đầu / sau khi Redis mất dữ liệu</b>: không có bản cũ → người thua phải chờ và đọc lại (50 ms một lần, tối đa 1 s). Đây là
              chỗ duy nhất người dùng chờ.
            </li>
            <li>Thêm một round-trip Redis cho mỗi request miss. Redis chết thì cả cache lẫn khoá đều mất: cần đường lui (singleflight cục bộ).</li>
          </ul>
        ),
        code: 'home:@lkWait',
        log: log.app('lock TTL > rebuild time; stale copy covers holder crash'),
      },
      () => {
        s.panel = 'arch';
      },
    );
  }

  if (strategy === 'xfetch') {
    r.step(
      {
        title: 'Cách 3: XFetch: tự làm mới trước khi hết hạn, theo xác suất',
        note: (
          <>
            <p>
              Lưu kèm giá trị hai số: <b>delta</b> (lần trước dựng mất bao lâu, ở đây 0,12 s) và <b>expiry</b>. Mỗi lần đọc, request tung xúc xắc:
              nếu <code>now − delta·β·ln(rand) ≥ expiry</code> thì <b>tự dựng lại ngay</b>, dù key còn hạn.
            </p>
            <p>
              <code>−ln(rand)</code> thường nhỏ nhưng thỉnh thoảng lớn. Còn xa hạn thì gần như không ai trúng; càng gần hạn càng dễ trúng. Với{' '}
              {fmt(R)} request/giây, người đầu tiên trúng khi còn ~<b>0,77 s</b> (= delta × ln(R × delta)).
            </p>
          </>
        ),
        code: 'home:@xf,@xfGap',
        log: log.app('xfetch: refresh if now - delta*beta*ln(rand) >= expiry (beta=1)'),
      },
      () => {
        fixHead(KIND_NAME.xfetch, 'ok');
        s.keys = [{ k: 'home:v1', v: '{body, Δ 0,12, exp}', ttl: '1 s', tone: 'dns' }];
        s.caption = 'Lúc 19:59:59: key còn 1 giây';
      },
    );
    r.step(
      {
        title: 't1 (còn 0,77 s): R1 "trúng", tự dựng lại. R2, R3 đọc cache bình thường',
        note: (
          <p>
            R1 tính: −0,12 × ln(rand) = 0,79 {'>'} 0,77 giây còn lại → trúng, chạy query. R2 và R3 ra số nhỏ → trả cache như thường. Không ai thấy
            miss.
          </p>
        ),
        code: 'home:@xfGap,@xfRefresh',
        log: [log.app('R1: gap=0.79s ≥ ttl_left=0.77s → refresh early'), log.app('R2, R3: serve cached')],
      },
      () => {
        ev(0, 'GET · tung xúc xắc', 'trúng → dựng lại', 'app');
        ev(1, 'GET · tung xúc xắc', '✓ trả cache', 'ok', true);
        ev(2, 'GET · tung xúc xắc', '✓ trả cache', 'ok', true);
        s.tiles = { hit: '100%', dbq: '1 query', p99: '…', err: '0%' };
      },
    );
    r.step(
      {
        title: 't2: thêm 1–2 request cũng trúng trong 120 ms đó',
        note: (
          <>
            <p>
              Trong 120 ms R1 dựng lại, key vẫn sắp hết hạn, nên vài người khác cũng trúng. Tính toán cho thấy trung bình chỉ thêm{' '}
              <b>e − 1 ≈ 1,7 request</b> (với β = 1), gần như <b>không phụ thuộc</b> số request/giây. Ở đây R3 là người trúng thứ hai.
            </p>
            <p>Tổng: ~3 query mỗi chu kỳ, không cần khoá, không cần Redis làm gì thêm.</p>
          </>
        ),
        code: 'home:@xfGap',
        log: log.app('R3: gap ≥ ttl_left → refresh (duplicate)'),
      },
      () => {
        ev(0, 'SELECT top 50 …', '120 ms', 'kernel');
        ev(2, 'GET · tung xúc xắc', 'trúng → dựng lại (trùng)', 'app', true);
        s.db = { cpu: st.cpu, active: 2, pool: 8, wait: 0 };
        s.inst = Array.from({ length: n }, (_, i) => (i === 0 ? 2 : 0));
        s.tiles = { hit: '100%', dbq: '≈3 query', p99: '…', err: '0%' };
      },
    );
    r.step(
      {
        title: 't3: SET giá trị mới khi key còn ~0,6 s: không ai từng thấy miss',
        note: (
          <p>
            R1 SET giá trị mới với expiry mới. Key <b>chưa bao giờ hết hạn</b>, nên không có cửa sổ miss. Chỉ R1 và R3 phải chờ 120 ms (chúng tự
            dựng trên đường request); p99 không đổi: <b>{msText(st.p99)}</b>.
          </p>
        ),
        code: 'home:@xfRefresh',
        log: log.ok('R1: SET home:v1 (new expiry) at ttl_left=0.65s'),
      },
      () => {
        ev(0, 'SET home:v1 EX 60', '✓ trước hạn 0,65 s', 'ok');
        ev(2, 'SET home:v1 EX 60', '✓ (trùng, vô hại)', 'ok');
        s.keys = [{ k: 'home:v1', v: '{body, Δ 0,12, exp}', ttl: '60 s', tone: 'dns' }];
        s.db = NORMAL_DB;
        instAll(0);
        s.tiles = { hit: '99,99%', dbq: '≈3 query', p99: msText(st.p99), err: '0%' };
        s.verdict = { text: '≈3 query, 0 miss ✓', tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'Cả chu kỳ: vài query, rải trước lúc hết hạn',
        note: <p>So với bản ngây thơ (viền đứt): {fmt(nv.served)} query → ~3. Không khoá, không bản cũ, không tiến trình nền.</p>,
        log: log.ok(`per expiry: ~3 db queries (naive: ${fmt(nv.served)})`),
      },
      () => {
        s.panel = 'chart';
        s.chartKind = 'xfetch';
      },
    );
    r.step(
      {
        title: 'Cái giá: vài bản trùng, người trúng phải chờ, traffic thấp vẫn có thể miss',
        note: (
          <ul>
            <li>Không loại bỏ hẳn trùng lặp: ~2–3 query/chu kỳ. Với query cực nặng có thể muốn thêm khoá.</li>
            <li>
              Người "trúng" dựng lại <b>trên đường request</b>, chịu thêm 120 ms. Có thể đẩy ra nền (trả cache rồi dựng async).
            </li>
            <li>
              Cần lưu <code>delta</code> và <code>expiry</code> trong giá trị: đổi format cache. β {'>'} 1 làm mới sớm hơn (an toàn hơn, nhiều query
              hơn).
            </li>
            <li>Key ít người đọc có thể vẫn hết hạn rồi miss. Không sao: ít người đọc thì không có đàn nào để giẫm.</li>
          </ul>
        ),
        code: 'home:@xf',
        log: log.app('xfetch: probabilistic, no coordination'),
      },
      () => {
        s.panel = 'arch';
      },
    );
  }

  if (strategy === 'swr') {
    r.step(
      {
        title: 'Cách 4: stale-while-revalidate: hạn mềm và hạn cứng',
        note: (
          <>
            <p>
              Tách hai khái niệm: <b>hạn mềm</b> 60 s (lưu trong giá trị: sau mốc này dữ liệu "nên" làm mới) và <b>hạn cứng</b> 10 phút (TTL thật
              trên Redis). Quá hạn mềm, request <b>vẫn trả bản cũ ngay</b>, đồng thời kích hoạt một lần làm mới ở nền.
            </p>
            <p>
              Giống header HTTP <code>Cache-Control: max-age=60, stale-while-revalidate=540</code>. Để chỉ <b>một</b> tiến trình nền chạy, việc
              kích hoạt được canh bằng <code>SET lock:home NX</code>.
            </p>
          </>
        ),
        code: 'home:@swr,@swrSoft',
        log: log.app('swr: soft=60s (in value), hard=600s (Redis TTL)'),
      },
      () => {
        fixHead(KIND_NAME.swr, 'ok');
        s.keys = [
          { k: 'home:v1', v: '{body, soft 20:00:00}', ttl: '540 s', tone: 'kernel' },
          { k: 'lock:home', v: '(trống)', ttl: '–', tone: 'muted' },
        ];
        s.caption = 'Lúc 20:00:00: quá hạn mềm, key vẫn còn trên Redis';
      },
    );
    r.step(
      {
        title: 't1: R1 thấy quá hạn mềm: trả bản cũ + thắng khoá → làm mới nền',
        note: (
          <p>
            R1 đọc được giá trị, thấy <code>softExpiry</code> đã qua. Nó <b>trả bản cũ cho người dùng ngay</b> (3 ms), rồi <code>SET NX</code>{' '}
            thắng khoá và đẩy <code>refreshHome()</code> sang một goroutine/task nền.
          </p>
        ),
        code: 'home:@swrSoft,@swrBg',
        log: log.app('R1: soft expired → 200 stale; SET NX → OK → spawn refresh'),
      },
      () => {
        ev(0, 'GET · quá hạn mềm', '✓ 200 bản cũ + nền', 'dns');
        s.keys = [
          { k: 'home:v1', v: '{body, soft 20:00:00}', ttl: '540 s', tone: 'kernel' },
          { k: 'lock:home', v: '1 (api-1)', ttl: '5.000 ms', tone: 'kernel' },
        ];
      },
    );
    r.step(
      {
        title: 't2: R2, R3 cũng thấy quá hạn mềm: khoá đã có, chỉ trả bản cũ',
        note: (
          <p>
            Mọi request khác thấy quá hạn mềm, thử <code>SET NX</code> → nil (đã có người làm), trả bản cũ. <b>Không ai phải chờ</b>, kể cả R1.
            Đây là khác biệt lớn nhất so với singleflight và khoá: độ trễ không hề nhích.
          </p>
        ),
        code: 'home:@swrSoft',
        log: log.app('R2, R3: soft expired → SET NX nil → 200 stale'),
      },
      () => {
        ev(1, 'GET · quá hạn mềm', '✓ 200 bản cũ', 'dns');
        ev(2, 'GET · quá hạn mềm', '✓ 200 bản cũ', 'dns', true);
        ev(0, '(nền) SELECT top 50 …', '120 ms', 'kernel', true);
        s.db = { cpu: st.cpu, active: 1, pool: 7, wait: 0 };
        s.inst = Array.from({ length: n }, (_, i) => (i === 0 ? 1 : 0));
        s.tiles = { hit: '100% (cũ)', dbq: '1 query', p99: '…', err: '0%' };
      },
    );
    r.step(
      {
        title: 't3: nền SET giá trị mới (hạn mềm +60 s), nhả khoá',
        note: (
          <>
            <p>
              Tiến trình nền ghi giá trị mới, hạn mềm 20:01:00, TTL cứng 10 phút, rồi xoá khoá. Từ giờ mọi người đọc bản mới. Cả chu kỳ:{' '}
              <b>1 query, 0 người chờ</b>.
            </p>
            <p>
              Bonus: nếu DB <b>chết</b> lúc này, refresh lỗi, bản cũ vẫn được phục vụ tới hạn cứng (10 phút). Trang chủ sống sót qua một sự cố DB
              ngắn.
            </p>
          </>
        ),
        code: 'home:@swrBg',
        log: log.ok('bg: SET home:v1 {soft 20:01:00} EX 600; DEL lock:home'),
      },
      () => {
        ev(0, '(nền) SET home:v1', '✓ soft +60 s', 'ok');
        s.keys = [
          { k: 'home:v1', v: '{body, soft 20:01:00}', ttl: '600 s', tone: 'dns' },
          { k: 'lock:home', v: '(đã nhả)', ttl: '–', tone: 'muted' },
        ];
        s.db = NORMAL_DB;
        instAll(0);
        s.tiles = { hit: '99,98%', dbq: '1 query', p99: msText(st.p99), err: '0%' };
        s.verdict = { text: '1 query, 0 chờ ✓', tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'Cả chu kỳ: một thanh nhỏ, p99 không đổi',
        note: <p>So với bản ngây thơ (viền đứt): {fmt(nv.served)} query → 1. Người dùng không bao giờ chờ query trang chủ.</p>,
        log: log.ok(`per expiry: 1 db query (naive: ${fmt(nv.served)})`),
      },
      () => {
        s.panel = 'chart';
        s.chartKind = 'swr';
      },
    );
    r.step(
      {
        title: 'Cái giá: dữ liệu cũ hơn, cần tiến trình nền, vẫn cần khoá',
        note: (
          <ul>
            <li>
              Người dùng có thể thấy dữ liệu cũ tới <b>60 s + thời gian làm mới</b>. Ổn cho "top bán chạy", <b>không</b> ổn cho số dư ví, tồn kho
              lúc thanh toán.
            </li>
            <li>Tiến trình nền phải có timeout, log lỗi, và không bị kill giữa chừng khi pod tắt (graceful shutdown).</li>
            <li>Vẫn cần khoá (hoặc singleflight) để chỉ 1 lần làm mới; và vẫn cần đường lui khi key mất hẳn (lần đầu, Redis restart).</li>
            <li>Key ít người đọc sẽ "làm mới khi có người hỏi": lần đọc đầu sau lâu ngày nhận dữ liệu rất cũ. Giới hạn bằng hạn cứng.</li>
          </ul>
        ),
        code: 'home:@swr',
        log: log.app('swr: bounded staleness, needs bg worker + lock'),
      },
      () => {
        s.panel = 'arch';
      },
    );
  }

  if (strategy === 'jitter') {
    r.step(
      {
        title: 'Cách 5: TTL ngẫu nhiên: thử với một key hot',
        note: (
          <>
            <p>
              Ý tưởng: thay vì TTL đúng 60 s, đặt 54–66 s ngẫu nhiên. Với <b>một</b> key <code>home:v1</code> thì sao? Key vẫn hết hạn, chỉ là vào
              giây 57 thay vì giây 60. Lúc đó vẫn {fmt(R)} request/giây, vẫn {fmt(nv.missed)} request miss.
            </p>
            <p>
              <b>Jitter không chống được stampede trên một key hot.</b> Nó giải quyết một bài toán khác: <b>nhiều key</b> cùng hết hạn một lúc.
            </p>
          </>
        ),
        code: 'home:@jitter',
        log: log.warn('jitter on a single hot key: still expires, still a herd'),
      },
      () => {
        fixHead(KIND_NAME.jitter, 'kernel');
        ev(0, 'GET (TTL 57 s)', '→ nil (miss)', 'danger');
        ev(1, 'GET', '→ nil (miss)', 'danger', true);
        ev(2, 'GET', '→ nil (miss)', 'danger', true);
        ev(0, 'SELECT top 50 …', `⏳ 1/${fmt(nv.conc)}`, 'kernel');
        s.db = { cpu: 100, active: nv.conc, pool: C, wait: Math.max(0, nv.missed - C) };
        instAll(POOL);
        s.tiles = { hit: '0%', dbq: `${fmt(R)}/s`, p99: msText(nv.p99), err: `${dec(nv.err)}%` };
        s.verdict = { text: 'vẫn stampede ✗', tone: 'danger' };
      },
    );
    r.step(
      {
        title: 'Bài toán khác: 20.000 key sản phẩm nạp cùng lúc lúc 20:00',
        note: (
          <>
            <p>
              Mỗi lần deploy, job "warm cache" nạp 20.000 trang sản phẩm vào Redis với <b>TTL 600 s</b>. Tất cả được nạp trong cùng một giây, nên
              tất cả <b>hết hạn trong cùng một giây</b>: 20:10:00.
            </p>
            <p>
              Trang sản phẩm có 3.000 request/giây rải trên 20.000 key. Lúc 20:10:00 gần như mọi request đều miss: <b>~3.000 query/giây</b> dồn vào
              DB, giảm dần trong ~7 giây. Không phải một key hot, mà là <b>đồng loạt</b>.
            </p>
          </>
        ),
        code: 'home:@jitter',
        log: log.warn('20:10:00 20,000 keys expire in the same second → ~3,000 misses/s'),
      },
      () => {
        s.panel = 'hist';
        s.jitterOn = false;
        s.head = 'Trang sản phẩm · 20.000 key · TTL 600 s';
        s.keys = [
          { k: 'product:1', v: '{…} 4 KB', ttl: '600 s', tone: 'kernel' },
          { k: 'product:2', v: '{…} 4 KB', ttl: '600 s', tone: 'kernel' },
          { k: '… 20.000 key', v: '', ttl: '600 s', tone: 'kernel' },
        ];
        s.db = { cpu: 94, active: 60, pool: 60, wait: 0 };
        instAll(10);
        s.tiles = { hit: '0% (1 s)', dbq: '3.000/s', p99: '450 ms', err: '0,4%' };
        s.verdict = { text: '20.000 key cùng giây ✗', tone: 'danger' };
      },
    );
    r.step(
      {
        title: 'Có jitter ±10%: hết hạn rải đều trong 2 phút',
        note: (
          <>
            <p>
              TTL = 600 s × (0,9..1,1). 20.000 key hết hạn rải đều từ 20:09:00 tới 20:11:00: ~<b>170 key/giây</b>. Miss rải đều theo, ~170 query
              nhẹ/giây thay vì 3.000. DB không nhận ra sự khác biệt.
            </p>
            <p>
              Một dòng code, không cần hạ tầng. Nên làm cho <b>mọi</b> cache có nhiều key được nạp theo đợt (warm-up, import, deploy).
            </p>
          </>
        ),
        code: 'home:@jitter',
        log: log.ok('jitter ±10%: ~170 expiries/s spread over 2 min'),
      },
      () => {
        s.jitterOn = true;
        s.keys = [
          { k: 'product:1', v: '{…} 4 KB', ttl: '571 s', tone: 'dns' },
          { k: 'product:2', v: '{…} 4 KB', ttl: '638 s', tone: 'dns' },
          { k: '… 20.000 key', v: '', ttl: '540–660 s', tone: 'dns' },
        ];
        s.db = { cpu: 14, active: 2, pool: 8, wait: 0 };
        instAll(0);
        s.tiles = { hit: '99,4%', dbq: '170/s', p99: '15 ms', err: '0%' };
        s.verdict = { text: 'rải đều ✓', tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'Cái giá: không giúp key hot, phải kết hợp với cách khác',
        note: (
          <ul>
            <li>Key hot đơn lẻ (trang chủ) vẫn cần singleflight / khoá / SWR. Jitter chỉ dời thời điểm.</li>
            <li>TTL thực tế dao động: báo cáo "dữ liệu cũ tối đa bao lâu" phải tính theo TTL lớn nhất (660 s).</li>
            <li>
              Một lần flush toàn bộ Redis (hoặc Redis restart không có persistence) vẫn là đồng loạt miss: jitter không cứu được, cần warm-up từ từ
              và rate limit vào DB.
            </li>
          </ul>
        ),
        code: 'home:@jitter',
        log: log.app('jitter: for many keys; combine with lock/SWR for hot keys'),
      },
      () => {
        s.verdict = null;
      },
    );
  }

  /* ======== 4. So sánh ======== */
  r.step(
    {
      title: `So sánh với ${n} instance, DB ${cap} query/giây`,
      note: (
        <>
          <p>
            Bảng tính lại theo đúng tham số bạn đang chọn. Thử kéo <b>Số instance</b> lên 12: bản ngây thơ và singleflight tệ đi, khoá/SWR không
            đổi. Kéo <b>Sức chịu DB</b> xuống 100: bản ngây thơ gần như toàn lỗi.
          </p>
          <p className="muted">
            Mô hình tay (DB chậm theo tỉ lệ khi quá ~{P} query song song, chờ pool tối đa 2 s), dùng để so sánh tương đối, không phải benchmark.
          </p>
        </>
      ),
      log: log.app(`compare: n=${n}, cap=${cap}/s`),
    },
    (s) => {
      s.panel = 'compare';
      s.head = 'So sánh các cách chống stampede';
      s.caption = 'Mô hình tay: số liệu để so sánh tương đối giữa các cách';
      s.phase = { text: 'So sánh', tone: 'net' };
      s.keys = [{ k: 'home:v1', v: BODY, ttl: '60 s', tone: 'dns' }];
      s.db = NORMAL_DB;
      instAll(0);
      s.tiles = { hit: '99,98%', dbq: `${st.dbq} query`, p99: msText(st.p99), err: '0%' };
      s.verdict = null;
    },
  );

  r.step(
    {
      title: 'Chọn cái nào khi nào',
      note: (
        <>
          <ul>
            <li>
              <b>Key hot, được phép cũ vài chục giây</b> (trang chủ, danh mục, cấu hình): <b>SWR + khoá</b>. Không ai chờ, 1 query, sống sót khi DB
              chập chờn.
            </li>
            <li>
              <b>Key hot, không được trả dữ liệu cũ</b>: <b>khoá Redis + người thua chờ ngắn</b>, thêm singleflight trước khoá để bớt round-trip.
            </li>
            <li>
              <b>Không muốn thêm khoá / Redis cluster phức tạp</b>: <b>XFetch</b> (β = 1) cộng singleflight.
            </li>
            <li>
              <b>Rất nhiều key nạp cùng lúc</b>: <b>jitter</b> TTL, luôn luôn. Rẻ, không có lý do để không làm.
            </li>
            <li>
              Luôn có lưới an toàn: <code>statement_timeout</code>, pool riêng cho đường quan trọng (checkout), và giảm giá của một lần miss
              (materialized view thay vì tính từ bảng gốc).
            </li>
          </ul>
        </>
      ),
      code: Q('Giảm giá của một lần miss', 'REFRESH MATERIALIZED VIEW'),
      log: log.ok('hot+stale ok → SWR+lock; strict → lock; many keys → jitter'),
    },
    (s) => {
      s.phase = { text: 'Khuyến nghị', tone: 'ok' };
    },
  );

  r.step(
    {
      title: 'Vận hành: nhìn gì để biết sắp có stampede',
      note: (
        <>
          <ul>
            <li>
              <b>Tỉ lệ hit theo key / nhóm key</b> (đếm hit/miss trong app, không chỉ INFO stats toàn Redis), và <b>miss/giây</b> theo key hot.
            </li>
            <li>
              <b>Số query trang chủ đang chạy cùng lúc</b> trên Postgres: {'>'} 1 kéo dài là dấu hiệu có đàn.
            </li>
            <li>
              Biểu đồ <b>theo giây</b> cho DB CPU, pool waiting: răng cưa đều đặn mỗi 60 s là chữ ký của stampede.
            </li>
            <li>
              Với khoá/SWR: số lần thắng khoá, thua khoá, số lần trả bản cũ, thời gian làm mới, số lần làm mới lỗi (bản cũ đang già đi).
            </li>
          </ul>
          <p>
            Runbook khi đang bị: (1) tăng TTL của key hot tạm thời / nạp tay giá trị vào Redis; (2) bật feature flag trả bản tĩnh; (3) giới hạn số
            query trang chủ song song (semaphore) để bảo vệ checkout; (4) sau đó mới sửa code.
          </p>
        </>
      ),
      code: RD('redis.txt', 'redis-cli --hotkeys'),
      log: log.app('alert: home_rebuilds_inflight > 1 for 10s; db cpu sawtooth 60s'),
    },
    (s) => {
      s.panel = 'arch';
      s.head = 'Vận hành: metric và runbook';
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Cache-aside với TTL cố định là đúng về dữ liệu nhưng hỏng khi <b>tốc độ đến × thời gian dựng lại</b> lớn. Một key hết hạn biến thành{' '}
            {fmt(nv.served)} query giống hệt nhau, pool chung cạn, checkout lỗi, lặp lại mỗi phút.
          </p>
          <p>
            Chống bằng cách phá một trong ba điều kiện: <b>chỉ một người làm</b> (singleflight, khoá), <b>không ai phải chờ</b> (SWR, bản cũ),{' '}
            <b>không cùng lúc</b> (XFetch, jitter). Thử đổi Cách chống, Số instance và Sức chịu DB để thấy con số thay đổi.
          </p>
        </>
      ),
      log: log.ok('done'),
    },
    (s) => {
      s.panel = 'compare';
      s.head = `Tổng kết · ${KIND_NAME[strategy]}`;
      s.phase = { text: 'Tổng kết', tone: 'ok' };
      s.verdict = { text: `${fmt(nv.served)} → ${strategy === 'jitter' ? fmt(nv.served) : strategy === 'xfetch' ? '≈3' : st.dbq} query`, tone: strategy === 'jitter' ? 'kernel' : 'ok' };
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const LEFT = { x: 20, y: 48, w: 540, h: 356 };
const TL_ROWS = 7;

function Timeline({ s }: { s: S }) {
  const vis = s.evs.slice(-TL_ROWS);
  const last = s.evs[s.evs.length - 1]?.id;
  const cell: CSSProperties = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
  return (
    <Html x={LEFT.x} y={LEFT.y} w={LEFT.w} h={LEFT.h}>
      <div className="minitable tone-app" style={{ height: '100%' }}>
        <div className="minitable-title">Dòng thời gian · mỗi hàng là một thời điểm</div>
        <table style={{ tableLayout: 'fixed' }}>
          <colgroup>
            <col style={{ width: 36 }} />
            <col />
            <col />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th>t</th>
              {s.lanes.map((l, i) => (
                <th key={i} style={{ ...cell, color: 'var(--c-app)' }}>
                  {l}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {vis.length === 0 ? (
              <tr>
                <td colSpan={4} className="minitable-empty">
                  (chưa có request nào)
                </td>
              </tr>
            ) : (
              vis.map((e) => (
                <tr key={e.id} style={{ height: 40, background: e.id === last ? 'color-mix(in srgb, var(--c-app) 12%, transparent)' : undefined }}>
                  <td style={{ color: 'var(--muted)', verticalAlign: 'top' }}>t{e.t}</td>
                  {[0, 1, 2].map((ln) => (
                    <td key={ln} style={{ verticalAlign: 'top' }}>
                      {ln === e.lane && (
                        <div className={`tone-${e.tone}`}>
                          <div style={{ ...cell, fontSize: 11.5, color: 'var(--text)' }}>{e.text}</div>
                          {e.res && (
                            <div style={{ ...cell, fontFamily: 'var(--hand)', fontSize: 13.5, color: e.tone === 'muted' ? 'var(--muted)' : 'var(--tone)', fontWeight: 600 }}>
                              {e.res}
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </Html>
  );
}

function Arch({ s, n }: { s: S; n: number }) {
  const hot = s.db.cpu >= 90;
  const missing = s.keys[0]?.v === '(nil)';
  const rows = Math.min(n, 6);
  const boxH = Math.min(40, Math.floor((300 - (rows - 1) * 6) / rows));
  return (
    <g>
      <Box x={LEFT.x} y={LEFT.y} w={LEFT.w} h={LEFT.h} tone="muted" title="Luồng request" sub={`${fmt(R)} req/s → ${n} instance → Redis / Postgres`} />
      <Box x={36} y={190} w={86} h={66} title="Người dùng" sub={`${fmt(R)}/s`} tone="app" />
      {Array.from({ length: rows }).map((_, i) => {
        const y = 102 + i * (boxH + 6);
        const label = n > 6 ? `api-${i * 2 + 1}, ${i * 2 + 2}` : `api-${i + 1}`;
        return (
          <g key={i}>
            <Wire from={[122, 223]} to={[160, y + boxH / 2]} tone="app" />
            <Box x={160} y={y} w={120} h={boxH} title={label} tone={hot ? 'danger' : 'app'} />
            <Wire from={[280, y + boxH / 2]} to={[380, 150]} tone="dns" />
            <Wire from={[280, y + boxH / 2]} to={[380, 300]} tone={hot ? 'danger' : 'kernel'} />
          </g>
        );
      })}
      <Box x={380} y={104} w={164} h={92} title="Redis" sub={missing ? 'home:v1 = (nil)' : 'home:v1 ✓'} tone={missing ? 'danger' : 'dns'} />
      <Label x={392} y={176} size={13} tone={missing ? 'danger' : 'dns'}>
        {missing ? 'mọi GET đều miss' : 'hit 99,98%'}
      </Label>
      <Box x={380} y={250} w={164} h={110} title="Postgres" sub="16 vCPU" tone={hot ? 'danger' : s.db.cpu >= 50 ? 'kernel' : 'ok'} />
      <Label x={392} y={318} size={13} tone={hot ? 'danger' : 'muted'}>
        {`CPU ${s.db.cpu}%`}
      </Label>
      <Label x={392} y={340} size={13} tone={hot ? 'danger' : 'muted'}>
        {`${fmt(s.db.active)} query trang chủ`}
      </Label>
      <Label x={36} y={392} size={13} tone="muted">
        {`+ checkout/cart ${OTHER}/s dùng chung pool → ${hot && s.db.wait > 0 ? 'đang lỗi theo' : 'bình thường'}`}
      </Label>
    </g>
  );
}

const BUCKETS = 20; // 0,5 s mỗi cột, từ −1 s tới 9 s

function series(kind: Kind, n: number, cap: number) {
  const c = cycle(kind, n, cap);
  const db: number[] = Array(BUCKETS).fill(0);
  const err: number[] = Array(BUCKETS).fill(0);
  const at = (sec: number) => Math.min(BUCKETS - 1, Math.max(0, Math.floor((sec + 1) / 0.5)));
  if (kind === 'naive' || kind === 'jitter') {
    let left = c.served;
    for (let b = at(0); b < BUCKETS && left > 0; b++) {
      const done = Math.min(left, cap * 0.5);
      db[b] = done;
      left -= done;
    }
    if (c.failed > 0) {
      const b0 = at(PT);
      const span = Math.max(1, Math.ceil(c.t1 / 0.5));
      for (let i = 0; i < span; i++) err[Math.min(BUCKETS - 1, b0 + i)] += c.failed / span;
    }
  } else if (kind === 'xfetch') {
    db[at(-0.77)] = 3;
  } else {
    db[at(0)] = c.dbq;
  }
  return { db, err, c };
}

function Chart({ s, n, cap }: { s: S; n: number; cap: number }) {
  const kind = s.chartKind ?? 'naive';
  const cur = series(kind, n, cap);
  const ghost = kind === 'naive' ? null : series('naive', n, cap);
  const X0 = 64;
  const W = 470;
  const bw = W / BUCKETS;
  const top = { y0: 118, h: 108 };
  const bot = { y0: 270, h: 84 };
  const maxDb = cap * 0.5;
  const maxErr = Math.max(1, ...(ghost ?? cur).err);
  return (
    <g>
      <Box x={LEFT.x} y={LEFT.y} w={LEFT.w} h={LEFT.h} tone="net" title="10 giây quanh lúc hết hạn (mỗi cột 0,5 s)" sub={kind === 'naive' ? KIND_NAME.naive : `${KIND_NAME[kind]} · viền đứt: ngây thơ`} />
      <Label x={X0} y={top.y0 - 6} size={12} tone="kernel">
        {`query trang chủ DB xong / 0,5 s (trần ${fmt(maxDb)})`}
      </Label>
      <line x1={X0} x2={X0 + W} y1={top.y0 + 4} y2={top.y0 + 4} className="tone-kernel" style={{ stroke: 'var(--tone)', strokeDasharray: '4 3', opacity: 0.6 }} />
      <Label x={X0 - 6} y={bot.y0 - 6} size={12} tone="danger">
        503 / 0,5 s
      </Label>
      {Array.from({ length: BUCKETS }).map((_, b) => {
        const x = X0 + b * bw + 2;
        const hDb = (v: number) => Math.max(v > 0 ? 3 : 0, (Math.min(v, maxDb) / maxDb) * (top.h - 4));
        const hErr = (v: number) => Math.max(v > 0 ? 3 : 0, (v / maxErr) * bot.h);
        return (
          <g key={b}>
            {ghost && ghost.db[b] > 0 && (
              <rect x={x} y={top.y0 + top.h - hDb(ghost.db[b])} width={bw - 4} height={hDb(ghost.db[b])} className="tone-kernel" style={{ fill: 'none', stroke: 'var(--tone)', strokeDasharray: '3 2', opacity: 0.6 }} />
            )}
            {cur.db[b] > 0 && <rect x={x} y={top.y0 + top.h - hDb(cur.db[b])} width={bw - 4} height={hDb(cur.db[b])} className="tone-kernel" style={{ fill: 'var(--tone)', opacity: 0.85 }} />}
            {ghost && ghost.err[b] > 0 && (
              <rect x={x} y={bot.y0 + bot.h - hErr(ghost.err[b])} width={bw - 4} height={hErr(ghost.err[b])} className="tone-danger" style={{ fill: 'none', stroke: 'var(--tone)', strokeDasharray: '3 2', opacity: 0.6 }} />
            )}
            {cur.err[b] > 0 && <rect x={x} y={bot.y0 + bot.h - hErr(cur.err[b])} width={bw - 4} height={hErr(cur.err[b])} className="tone-danger" style={{ fill: 'var(--tone)', opacity: 0.85 }} />}
          </g>
        );
      })}
      <line x1={X0} x2={X0 + W} y1={top.y0 + top.h} y2={top.y0 + top.h} style={{ stroke: 'var(--line-2)' }} />
      <line x1={X0} x2={X0 + W} y1={bot.y0 + bot.h} y2={bot.y0 + bot.h} style={{ stroke: 'var(--line-2)' }} />
      {[-1, 1, 3, 5, 7].map((t) => (
        <Label key={t} x={X0 + ((t + 1) / 0.5) * bw} y={bot.y0 + bot.h + 16} size={11} anchor="middle" tone="muted">
          {`${t > 0 ? '+' : ''}${t} s`}
        </Label>
      ))}
      <line x1={X0 + 2 * bw} x2={X0 + 2 * bw} y1={top.y0} y2={bot.y0 + bot.h} className="tone-danger" style={{ stroke: 'var(--tone)', strokeDasharray: '2 3' }} />
      <Label x={X0 + 2 * bw} y={bot.y0 + bot.h + 16} size={11} anchor="middle" tone="danger">
        hết hạn
      </Label>
      <Label x={X0 + W} y={top.y0 + 16} size={13} anchor="end" weight={700} tone="kernel">
        {`${kind === 'xfetch' ? '≈3' : fmt(cur.c.served)} query`}
      </Label>
      <Label x={X0 + W} y={bot.y0 + 14} size={13} anchor="end" weight={700} tone={cur.c.failed ? 'danger' : 'ok'}>
        {`${fmt(cur.c.failed)} lỗi 503`}
      </Label>
    </g>
  );
}

function Hist({ s }: { s: S }) {
  const X0 = 64;
  const W = 460;
  const B = 12; // 10 giây mỗi cột: 20:09:00 → 20:11:00
  const bw = W / B;
  const y0 = 120;
  const h = 210;
  const flat = 20000 / B;
  return (
    <g>
      <Box x={LEFT.x} y={LEFT.y} w={LEFT.w} h={LEFT.h} tone={s.jitterOn ? 'ok' : 'danger'} title="Số key hết hạn mỗi 10 giây (20.000 key)" sub={s.jitterOn ? 'TTL 600 s ± 10%: rải đều' : 'TTL đúng 600 s: dồn vào một cột'} />
      {Array.from({ length: B }).map((_, b) => {
        const x = X0 + b * bw + 3;
        const spike = b === 6 ? 20000 : 0;
        const v = s.jitterOn ? flat : spike;
        const hh = (val: number) => Math.max(val > 0 ? 3 : 0, (val / 20000) * h);
        return (
          <g key={b}>
            {s.jitterOn && b === 6 && (
              <rect x={x} y={y0 + h - hh(20000)} width={bw - 6} height={hh(20000)} className="tone-danger" style={{ fill: 'none', stroke: 'var(--tone)', strokeDasharray: '3 2', opacity: 0.6 }} />
            )}
            {v > 0 && <rect x={x} y={y0 + h - hh(v)} width={bw - 6} height={hh(v)} className={`tone-${s.jitterOn ? 'ok' : 'danger'}`} style={{ fill: 'var(--tone)', opacity: 0.85 }} />}
          </g>
        );
      })}
      <line x1={X0} x2={X0 + W} y1={y0 + h} y2={y0 + h} style={{ stroke: 'var(--line-2)' }} />
      {[0, 3, 6, 9, 12].map((b) => (
        <Label key={b} x={X0 + b * bw} y={y0 + h + 16} size={11} anchor="middle" tone="muted">
          {`20:${b < 6 ? '09' : b < 12 ? '10' : '11'}:${String(((b % 6) * 10) % 60).padStart(2, '0')}`}
        </Label>
      ))}
      <Label x={X0 + W} y={y0 + 8} size={14} anchor="end" weight={700} tone={s.jitterOn ? 'ok' : 'danger'}>
        {s.jitterOn ? '~170 key/s → ~170 miss/s' : '20.000 key trong 1 s → ~3.000 miss/s'}
      </Label>
    </g>
  );
}

const COMPLEX: Record<Kind, string> = { naive: 'thấp', singleflight: 'thấp', lock: 'trung bình', xfetch: 'trung bình', swr: 'trung bình+', jitter: 'rất thấp' };
const STALE: Record<Kind, string> = { naive: 'không', singleflight: 'không', lock: 'thua khoá', xfetch: 'không', swr: '≤ 60 s', jitter: 'không' };

function Compare({ n, cap, cur }: { n: number; cap: number; cur: Strategy }) {
  const kinds: Kind[] = ['naive', 'singleflight', 'lock', 'xfetch', 'swr', 'jitter'];
  return (
    <Html x={LEFT.x} y={LEFT.y} w={LEFT.w} h={LEFT.h}>
      <div className="minitable tone-net" style={{ height: '100%' }}>
        <div className="minitable-title">
          Mỗi lần home:v1 hết hạn · {n} instance · DB {cap} query/s
        </div>
        <table style={{ tableLayout: 'fixed' }}>
          <colgroup>
            <col style={{ width: 128 }} />
            <col style={{ width: 70 }} />
            <col style={{ width: 66 }} />
            <col style={{ width: 70 }} />
            <col style={{ width: 96 }} />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th>Cách</th>
              <th>Query DB</th>
              <th>p99</th>
              <th>Lỗi 503</th>
              <th>Dữ liệu cũ</th>
              <th>Phức tạp</th>
            </tr>
          </thead>
          <tbody>
            {kinds.map((k) => {
              const c = cycle(k, n, cap);
              const hl = k === cur;
              return (
                <tr key={k} className={hl ? 'is-hl' : undefined} style={{ height: 34 }}>
                  <td style={{ fontFamily: 'var(--hand)', fontSize: 14, fontWeight: hl ? 700 : 400, whiteSpace: 'nowrap' }}>{SHORT[k]}</td>
                  <td style={{ color: c.dbq > 20 ? 'var(--c-danger)' : 'var(--c-ok)', fontWeight: 700 }}>{k === 'xfetch' ? '≈3' : fmt(c.dbq)}</td>
                  <td style={{ color: c.p99 >= 1000 ? 'var(--c-danger)' : undefined }}>{msText(c.p99)}</td>
                  <td style={{ color: c.failed > 0 ? 'var(--c-danger)' : undefined }}>{fmt(c.failed)}</td>
                  <td style={{ fontSize: 12.5, whiteSpace: 'nowrap' }}>{STALE[k]}</td>
                  <td style={{ fontFamily: 'var(--hand)', fontSize: 14, whiteSpace: 'nowrap' }}>{COMPLEX[k]}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div style={{ padding: '6px 10px', fontSize: 13.5, lineHeight: 1.45 }}>
          <div>
            <b style={{ color: 'var(--c-ok)' }}>Key hot, cũ được:</b> SWR + khoá. <b style={{ color: 'var(--c-kernel)' }}>Không cũ được:</b> khoá + chờ ngắn.
          </div>
          <div>
            <b style={{ color: 'var(--c-dns)' }}>Nhiều key:</b> luôn thêm jitter. Jitter một mình không cứu key hot.
          </div>
        </div>
      </div>
    </Html>
  );
}

function InstGrid({ s, n }: { s: S; n: number }) {
  const cols = 6;
  const w = 56;
  const gap = 4;
  return (
    <g>
      <Label x={576} y={298} size={13} tone="muted">
        {`query DB đang chạy trên mỗi instance (pool ${POOL})`}
      </Label>
      {s.inst.slice(0, n).map((q, i) => {
        const x = 576 + (i % cols) * (w + gap);
        const y = 306 + Math.floor(i / cols) * 50;
        const tone: Tone = q >= POOL ? 'danger' : q > 0 ? 'kernel' : 'muted';
        return (
          <g key={i}>
            <rect x={x} y={y} width={w} height={44} rx={6} className={`tone-${tone}`} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
            <text x={x + w / 2} y={y + 16} textAnchor="middle" className="label" fontSize={11} style={{ fill: 'var(--muted)' }}>
              {`api-${i + 1}`}
            </text>
            <text x={x + w / 2} y={y + 36} textAnchor="middle" className={`label tone-${tone} tone-text`} fontSize={16} fontWeight={700}>
              {q >= POOL ? `${POOL}/${POOL}` : String(q)}
            </text>
          </g>
        );
      })}
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const strategy = parseStrategy(inputs.strategy);
  const n = parseN(inputs.instances);
  const cap = parseCap(inputs.dbCap);
  const dbTone: Tone = s.db.cpu >= 90 ? 'danger' : s.db.cpu >= 50 ? 'kernel' : 'ok';
  const t = s.tiles;
  const tiles: { label: string; value: string; tone: Tone }[] = [
    { label: 'Cache hit', value: t.hit, tone: t.hit.startsWith('0') ? 'danger' : 'dns' },
    { label: 'Query DB', value: t.dbq, tone: t.dbq.includes('/s') && !t.dbq.startsWith('50') && !t.dbq.startsWith('170') ? 'danger' : 'kernel' },
    { label: 'DB CPU', value: `${s.db.cpu}%`, tone: dbTone },
    { label: `Pool (${n}×${POOL})`, value: `${fmt(s.db.pool)}/${n * POOL}`, tone: s.db.wait > 0 ? 'danger' : 'muted' },
    { label: 'p99 (10 s)', value: t.p99, tone: t.p99.endsWith(' s') ? 'danger' : 'net' },
    { label: 'Lỗi 5xx', value: t.err, tone: t.err === '0%' || t.err === '…' ? 'ok' : 'danger' },
  ];
  return (
    <Stage label="Cache stampede trên key trang chủ">
      <Label x={20} y={32} size={18} weight={700}>
        {s.head}
      </Label>
      <Pill x={940 - (s.phase.text.length * 6.7 + 14)} y={16} text={s.phase.text} tone={s.phase.tone} solid />

      {s.panel === 'timeline' && <Timeline s={s} />}
      {s.panel === 'arch' && <Arch s={s} n={n} />}
      {s.panel === 'chart' && <Chart s={s} n={n} cap={cap} />}
      {s.panel === 'hist' && <Hist s={s} />}
      {s.panel === 'compare' && <Compare n={n} cap={cap} cur={strategy} />}

      <Html x={576} y={48} w={364} h={136}>
        <MiniTable
          title="Redis"
          tone={s.keys.some((k) => k.tone === 'danger') ? 'danger' : 'dns'}
          head={['key', 'giá trị', 'TTL']}
          rows={s.keys.map((k) => [
            <span key="k" style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>
              {k.k}
            </span>,
            <span key="v" style={{ color: k.tone === 'danger' ? 'var(--c-danger)' : k.tone === 'muted' ? 'var(--muted)' : undefined, whiteSpace: 'nowrap' }}>
              {k.v}
            </span>,
            <span key="t" style={{ color: k.tone ? `var(--c-${k.tone === 'muted' ? 'app' : k.tone})` : undefined, whiteSpace: 'nowrap' }}>
              {k.ttl}
            </span>,
          ])}
        />
      </Html>

      <Html x={576} y={192} w={364} h={86}>
        <div className={`minitable tone-${dbTone}`} style={{ height: '100%' }}>
          <div className="minitable-title">Postgres · 16 vCPU</div>
          <div style={{ padding: '4px 10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={{ flex: 1, height: 12, borderRadius: 6, background: 'var(--panel-2)', border: '1px solid var(--line-2)', overflow: 'hidden' }}>
                <div className={`tone-${dbTone}`} style={{ width: `${s.db.cpu}%`, height: '100%', background: 'var(--tone)' }} />
              </div>
              <b style={{ fontSize: 14, color: `var(--c-${dbTone})`, width: 44, textAlign: 'right' }}>{s.db.cpu}%</b>
            </div>
            <div style={{ fontSize: 13.5, lineHeight: 1.5, whiteSpace: 'nowrap' }}>
              {fmt(s.db.active)} query trang chủ đang chạy
              {s.db.wait > 0 && <span style={{ color: 'var(--c-danger)' }}> · {fmt(s.db.wait)} chờ pool</span>}
            </div>
          </div>
        </div>
      </Html>

      <InstGrid s={s} n={n} />

      {tiles.map((tl, i) => (
        <Html key={i} x={20 + i * 155} y={414} w={147} h={60}>
          <div className={`minitable tone-${tl.tone}`} style={{ height: '100%', padding: '3px 10px' }}>
            <div style={{ fontSize: 13, color: 'var(--muted)', whiteSpace: 'nowrap' }}>{tl.label}</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--tone)', whiteSpace: 'nowrap', lineHeight: 1.2 }}>{tl.value}</div>
          </div>
        </Html>
      ))}

      <Label x={20} y={508} size={15} tone="muted">
        {s.caption}
      </Label>
      {s.verdict && <Pill x={940 - (s.verdict.text.length * 6.7 + 14)} y={494} text={s.verdict.text} tone={s.verdict.tone} solid />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Bài toán &amp; con số</h2>
      <p>
        Trang chủ dựng từ một query gom "top 50 bán chạy 24 giờ" tốn ~120 ms CPU Postgres. Kết quả cache trong Redis key <code>home:v1</code>, TTL
        60 s. Cao điểm 5.000 request/giây vào trang chủ, 6 instance API, mỗi instance pool 20 connection (tổng 120), Postgres 16 vCPU chạy được
        khoảng 200 lần query đó mỗi giây.
      </p>
      <ul>
        <li>Bình thường: hit 99,98%, Postgres ~50 query/giây, CPU 8%.</li>
        <li>
          Lúc key hết hạn: số request cùng miss = 5.000 × thời gian dựng lại. 120 ms → 600 request; DB ngộp làm thời gian dựng lại dài thành
          0,6 s → 3.000 request.
        </li>
        <li>Mô hình trong bài: ~520 query chạy thật, ~2.500 request 503, DB 100% CPU ~2,6 s, lặp lại mỗi phút.</li>
      </ul>

      <h2>Vì sao code ngây thơ hỏng</h2>
      <p>
        Cache-aside "GET → miss → query → SET" không có điểm nào để các request biết nhau. Mỗi request miss đều tự dựng lại cùng một giá trị. Ba
        điều kiện của một stampede (thundering herd):
      </p>
      <ul>
        <li>
          <b>Nhiều người</b> cùng làm lại một việc (không phối hợp).
        </li>
        <li>
          Họ <b>phải chờ</b> kết quả mới (không có bản cũ để trả).
        </li>
        <li>
          Mọi thứ xảy ra <b>cùng một thời điểm</b> (TTL cố định, hết hạn đồng loạt).
        </li>
      </ul>
      <p>
        Tệ hơn, tải tự khuếch đại: càng nhiều query song song → mỗi query càng chậm → cửa sổ miss càng dài → càng nhiều request miss. Pool connection
        dùng chung nên checkout cũng lỗi. Thêm instance là thêm connection, làm tệ hơn.
      </p>

      <h2>Các cách giải</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Phá điều kiện</th>
            <th>Query DB / lần hết hạn</th>
            <th>Độ phức tạp</th>
            <th>Dùng khi</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Singleflight trong process</td>
            <td>Nhiều người (trong 1 instance)</td>
            <td>= số instance</td>
            <td>Thấp</td>
            <td>Luôn nên có, rẻ; đủ khi ít instance</td>
          </tr>
          <tr>
            <td>Khoá Redis SET NX PX + bản cũ</td>
            <td>Nhiều người (cả cụm), phải chờ</td>
            <td>1</td>
            <td>Trung bình</td>
            <td>Key hot, query nặng, nhiều instance</td>
          </tr>
          <tr>
            <td>XFetch (làm mới sớm xác suất)</td>
            <td>Cùng thời điểm</td>
            <td>≈ 2–3</td>
            <td>Trung bình</td>
            <td>Không muốn phối hợp qua khoá</td>
          </tr>
          <tr>
            <td>Stale-while-revalidate</td>
            <td>Phải chờ (+ khoá cho nhiều người)</td>
            <td>1</td>
            <td>Trung bình+ (tiến trình nền)</td>
            <td>Dữ liệu được phép cũ vài chục giây</td>
          </tr>
          <tr>
            <td>TTL jitter</td>
            <td>Cùng thời điểm (nhiều key)</td>
            <td>Không đổi cho key hot</td>
            <td>Rất thấp</td>
            <td>Nạp nhiều key cùng lúc</td>
          </tr>
        </tbody>
      </table>
      <p>
        Công thức XFetch (Vattani và cộng sự, 2015): làm mới nếu <code>now − δ·β·ln(rand()) ≥ expiry</code>, với δ là thời gian dựng lại lần trước,
        β = 1 mặc định. Người đầu tiên trúng vào khoảng δ·ln(R·δ) giây trước hạn; số người trúng thêm trong lúc dựng ≈ e<sup>1/β</sup> − 1.
      </p>
      <p className="muted">
        Đơn giản hoá: số liệu tải đến từ một mô hình tay (DB chậm theo tỉ lệ khi vượt số query song song hiệu quả, chờ pool tối đa 2 s, bỏ qua
        retry của client), dùng để so sánh các cách với nhau.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Khoá không có TTL</b> (<code>SETNX</code> rồi <code>EXPIRE</code> riêng): tiến trình chết giữa hai lệnh → khoá vĩnh viễn. Dùng{' '}
          <code>SET key val NX PX ms</code> trong một lệnh.
        </li>
        <li>
          <b>Nhả khoá bằng DEL trơn</b>: xoá nhầm khoá của người khác khi khoá mình đã hết hạn. So token bằng Lua.
        </li>
        <li>
          <b>Người thua khoá spin GET liên tục</b> không sleep: tự tạo stampede vào Redis.
        </li>
        <li>
          <b>Singleflight dùng context của leader</b>: client của leader huỷ → mọi người chờ cùng lỗi.
        </li>
        <li>
          <b>Tin rằng jitter chống được key hot</b>. Nó chỉ dời thời điểm.
        </li>
        <li>
          <b>Xoá cache khi deploy / flush Redis giữa giờ cao điểm</b>: stampede trên mọi key cùng lúc.
        </li>
        <li>
          <b>Fallback "Redis lỗi thì đọc DB"</b> cho mọi request: Redis chết là DB chết theo. Cần singleflight cục bộ + giới hạn song song.
        </li>
      </ul>

      <h2>Vận hành</h2>
      <ul>
        <li>
          Metric: hit/miss theo nhóm key (đếm trong app), số lần dựng lại đang chạy (<code>home_rebuild_inflight</code>), thời gian dựng lại,
          thắng/thua khoá, số lần trả bản cũ, tuổi của bản cũ.
        </li>
        <li>
          Postgres: số bản sao của cùng một query đang chạy (<code>pg_stat_activity</code>), CPU theo giây, pool waiting. Răng cưa đều đặn theo chu
          kỳ TTL là chữ ký của stampede.
        </li>
        <li>
          Cảnh báo: <code>home_rebuild_inflight {'>'} 1</code> trong 10 s; tuổi bản cũ {'>'} 5 phút (làm mới nền đang lỗi); DB CPU {'>'} 85%.
        </li>
      </ul>
      <p>
        <b>Runbook "DB nhảy CPU mỗi phút"</b>:
      </p>
      <ol>
        <li>Đối chiếu chu kỳ răng cưa với TTL các key hot (redis-cli --hotkeys, TTL).</li>
        <li>Cầm máu: nạp tay giá trị vào Redis với TTL dài, hoặc bật flag trả trang chủ tĩnh.</li>
        <li>Bảo vệ checkout: giới hạn số query trang chủ song song (semaphore) hoặc pool riêng.</li>
        <li>Sửa: SWR + khoá; giảm giá dựng lại (materialized view); thêm jitter cho các đợt nạp.</li>
      </ol>

      <h2>Kiểm tra bằng tay</h2>
      <pre>
        <code>{`# 1. Tạo tải lên trang chủ (k6, 2.000 rps trong 2 phút)
k6 run -e RATE=2000 home.js      # hoặc: hey -z 2m -q 400 -c 500 http://localhost:8080/api/home

# 2. Trong lúc chạy, ép key hết hạn
redis-cli DEL home:v1

# 3. Đếm số bản sao query đang chạy trên Postgres
psql -c "SELECT count(*) FROM pg_stat_activity WHERE state='active' AND query LIKE '%sold_24h%'"

# 4. Xem khoá và bản cũ (Cách 2)
redis-cli GET lock:home ; redis-cli PTTL lock:home ; redis-cli TTL home:v1:stale

# 5. Hit/miss toàn Redis
redis-cli INFO stats | grep keyspace`}</code>
      </pre>
      <p>
        Để thấy stampede rõ trên máy dev: thêm <code>pg_sleep(0.5)</code> vào query trang chủ, đặt TTL 5 s, chạy <code>hey -c 200</code>. Với bản
        ngây thơ, bước 3 ra hàng chục; với khoá, ra 1.
      </p>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>Cache stampede là gì? Vì sao chỉ xảy ra ở key hot và lúc tải cao?</li>
        <li>Singleflight khác khoá phân tán (Redis) ở đâu? Khi nào singleflight là đủ?</li>
        <li>Viết lệnh Redis lấy khoá an toàn và nhả khoá an toàn. Vì sao phải có token?</li>
        <li>Stale-while-revalidate đánh đổi gì? Dữ liệu nào không được dùng SWR?</li>
        <li>Giải thích công thức XFetch. β lớn hơn 1 thì sao?</li>
        <li>TTL jitter giải quyết vấn đề gì và không giải quyết vấn đề gì?</li>
        <li>Một key cache hết hạn làm sập luồng checkout. Bạn cô lập thế nào?</li>
      </ol>

      <h2>Bài tập tự làm</h2>
      <ol>
        <li>Dựng API + Redis + Postgres (docker compose), endpoint /api/home với query có pg_sleep(0.3), TTL 10 s.</li>
        <li>Chạy k6 1.000 rps, ghi số query/giây trên Postgres và p99 mỗi lần hết hạn.</li>
        <li>Lần lượt cài: singleflight, khoá SET NX PX + bản cũ, SWR. Ghi lại cùng các số đo.</li>
        <li>Chạy 3 instance sau nginx: so singleflight và khoá Redis.</li>
        <li>Kill instance đang giữ khoá giữa lúc dựng (kill -9). Đo bao lâu thì có người dựng lại và người dùng có thấy lỗi không.</li>
        <li>Viết job nạp 10.000 key với và không có jitter; vẽ số key hết hạn theo giây.</li>
      </ol>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/distributed-systems/cache-aside">Cache-aside</a>, <a href="/courses/scalability-reliability/redis-cache">Redis cache</a>,{' '}
          <a href="/courses/scalability-reliability/write-strategies">Chiến lược ghi cache</a>.
        </li>
        <li>
          <a href="/courses/distributed-systems/distributed-lock">Khoá phân tán</a>, <a href="/courses/database/connection-pool">Connection pool</a>.
        </li>
        <li>
          <a href="/courses/networking/http-caching">HTTP caching (stale-while-revalidate)</a>, <a href="/courses/scalability-reliability/cdn">CDN</a>.
        </li>
        <li>
          <a href="/courses/scalability-reliability/circuit-breaker">Circuit breaker</a>,{' '}
          <a href="/courses/scalability-reliability/retry-backoff">Retry &amp; backoff</a>, <a href="/courses/networking/backpressure">Backpressure</a>.
        </li>
        <li>
          Cùng bộ bài toán: <a href="/courses/capstone/slow-api-incident">Sự cố API chậm</a>, <a href="/courses/capstone/flash-sale">Flash sale</a>,{' '}
          <a href="/courses/capstone/deep-pagination">Phân trang sâu</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'cache-stampede',
  section: 'capstone',
  order: 921,
  level: 'Middle',
  title: 'Cache stampede: key hot hết hạn, 5.000 request cùng đập database',
  short: 'Thundering herd, singleflight, khoá làm mới, làm mới sớm và stale-while-revalidate',
  summary:
    'Key trang chủ hết hạn đúng giờ cao điểm làm database sập dây chuyền; so sánh singleflight trong process, khoá Redis, làm mới sớm xác suất, phục vụ dữ liệu cũ và TTL ngẫu nhiên.',
  code: [
    { name: 'home', lang: 'go', source: '', variants: HOME, caption: 'Code ngây thơ và 5 cách chống stampede' },
    { name: 'home.sql', lang: 'sql', source: SQL, caption: 'Query trang chủ, câu quan sát, materialized view' },
    { name: 'redis.txt', lang: 'text', source: REDIS, caption: 'Lệnh redis-cli để quan sát và tái hiện' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Cách chống',
      type: 'select',
      options: [
        { value: 'singleflight', label: 'Cách 1: singleflight trong process' },
        { value: 'lock', label: 'Cách 2: khoá Redis + bản cũ' },
        { value: 'xfetch', label: 'Cách 3: làm mới sớm (XFetch)' },
        { value: 'swr', label: 'Cách 4: stale-while-revalidate' },
        { value: 'jitter', label: 'Cách 5: TTL ngẫu nhiên (jitter)' },
      ],
    },
    { key: 'instances', label: 'Số instance API', type: 'range', min: 2, max: 12, step: 2 },
    { key: 'dbCap', label: 'Sức chịu DB (query trang chủ/giây)', type: 'range', min: 100, max: 400, step: 100 },
  ],
  defaults: { strategy: 'lock', instances: 6, dbCap: 200 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Request / API' },
    { tone: 'dns', label: 'Redis, bản cache' },
    { tone: 'kernel', label: 'Postgres, query' },
    { tone: 'ok', label: 'Đúng, đã sửa' },
    { tone: 'danger', label: 'Miss, quá tải, lỗi' },
  ],
};

export default lesson;
