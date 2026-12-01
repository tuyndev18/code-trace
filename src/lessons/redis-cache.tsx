import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Slots, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Policy = 'allkeys-lru' | 'allkeys-lfu' | 'noeviction';
type Mark = 'new' | 'hit' | 'evict' | 'exp' | 'lock' | 'oom' | null;

interface KeyRow {
  k: string;
  v: string;
  /** Thời điểm hết hạn (giây mô phỏng), null = không có TTL. */
  exp: number | null;
  last: number;
  freq: number;
  mark: Mark;
}

interface Seg {
  tone: Tone;
  n: number;
}

interface S {
  t: number;
  policy: Policy;
  max: number;
  keys: KeyRow[];
  queue: { id: string; text: string; tone?: Tone }[];
  running: string;
  runTone: Tone;
  pkt: { key: string; link: 'AR' | 'AD'; text: string; tone: Tone } | null;
  hl: ('app' | 'redis' | 'db' | 'users')[];
  app: { status: string; tone: Tone; line1: string; line2: string };
  users: Seg[] | null;
  usersNote: string;
  jitter: boolean;
  db: { active: number; wait: number; p99: number };
  st: { hits: number; misses: number; evicted: number; expired: number; dbq: number };
}

/* ---------------- Code ---------------- */

const CACHE: CodeFile['variants'] = {
  go: {
    file: 'cache.go',
    source: `// cache.go: đọc feed trang chủ (key nóng nhất hệ thống), go-redis
var protect = os.Getenv("STAMPEDE_GUARD") == "on"

func GetFeed(ctx context.Context) (Feed, error) {
	if hit, err := rdb.Get(ctx, "home:feed").Bytes(); err == nil { «get»
		return decode(hit) // ~0.3 ms «hit»
	}
	if !protect { «noguard»
		feed, err := loadFeed(ctx) // ~120 ms, MỌI request miss đều chạy «dbq»
		if err == nil {
			rdb.Set(ctx, "home:feed", encode(feed), ttl(60*time.Second)) «set»
		}
		return feed, err
	}
	// single-flight: chỉ 1 request được đi DB
	ok, _ := rdb.SetNX(ctx, "lock:home:feed", me, 5*time.Second).Result() «lock»
	if !ok { «wait»
		time.Sleep(50 * time.Millisecond) // người khác đang nạp «wait»
		return GetFeed(ctx) «wait»
	}
	defer unlockIfMine(ctx, "lock:home:feed", me) // Lua: GET == me thì mới DEL «unlock»
	feed, err := loadFeed(ctx) «dbq2»
	if err == nil {
		rdb.Set(ctx, "home:feed", encode(feed), ttl(60*time.Second)) «set2»
	}
	return feed, err
}

// jitter: 60s ± 10% để các key không hết hạn cùng một giây
func ttl(base time.Duration) time.Duration { «jitter»
	return time.Duration(float64(base) * (0.9 + rand.Float64()*0.2)) «jitter»
}

// làm mới sớm: TTL còn < 10s thì 1 request nạp lại ở nền
func RefreshAhead(ctx context.Context) { «ahead»
	if d, _ := rdb.TTL(ctx, "home:feed").Result(); d < 10*time.Second { «ahead»
		go refreshUnderLock(context.WithoutCancel(ctx), "home:feed") «ahead»
	}
}
`,
  },
  node: {
    file: 'cache.ts',
    source: `// cache.ts: đọc feed trang chủ (key nóng nhất hệ thống), ioredis + pg
const PROTECT = process.env.STAMPEDE_GUARD === "on";

export async function getFeed(): Promise<Feed> {
  const hit = await redis.get("home:feed"); «get»
  if (hit) return JSON.parse(hit); // ~0.3 ms «hit»
  if (!PROTECT) { «noguard»
    const { rows } = await db.query(FEED_SQL); // ~120 ms, MỌI request miss đều chạy «dbq»
    await redis.set("home:feed", JSON.stringify(rows), "EX", ttl(60)); «set»
    return rows;
  }
  // single-flight: chỉ 1 request được đi DB
  const ok = await redis.set("lock:home:feed", ME, "PX", 5000, "NX"); «lock»
  if (!ok) { await sleep(50); return getFeed(); } // người khác đang nạp «wait»
  try {
    const { rows } = await db.query(FEED_SQL); «dbq2»
    await redis.set("home:feed", JSON.stringify(rows), "EX", ttl(60)); «set2»
    return rows;
  } finally { «unlock»
    await unlockIfMine("lock:home:feed", ME); // Lua: GET == ME thì mới DEL «unlock»
  }
}

// jitter: 60s ± 10% để các key không hết hạn cùng một giây
const ttl = (base: number) => Math.round(base * (0.9 + Math.random() * 0.2)); «jitter»

// làm mới sớm: TTL còn < 10s thì 1 request nạp lại ở nền
export async function refreshAhead() { «ahead»
  if ((await redis.ttl("home:feed")) < 10) void refreshUnderLock("home:feed"); «ahead»
}
`,
  },
  java: {
    file: 'FeedCache.java',
    source: `// FeedCache.java: đọc feed trang chủ (key nóng nhất hệ thống), Spring Data Redis
@Service
@RequiredArgsConstructor
class FeedCache {
  @Value("\${stampede.guard:false}") boolean protect;
  private final StringRedisTemplate redis;
  private final FeedRepository db;
  private final String me = UUID.randomUUID().toString();

  Feed getFeed() throws InterruptedException {
    String hit = redis.opsForValue().get("home:feed"); «get»
    if (hit != null) return Feed.parse(hit); // ~0.3 ms «hit»
    if (!protect) { «noguard»
      Feed feed = db.loadFeed(); // ~120 ms, MỌI request miss đều chạy «dbq»
      redis.opsForValue().set("home:feed", feed.toJson(), ttl(60)); «set»
      return feed;
    }
    // single-flight: chỉ 1 request được đi DB
    Boolean ok = redis.opsForValue().setIfAbsent("lock:home:feed", me, Duration.ofMillis(5000)); «lock»
    if (!Boolean.TRUE.equals(ok)) { Thread.sleep(50); return getFeed(); } // người khác đang nạp «wait»
    try {
      Feed feed = db.loadFeed(); «dbq2»
      redis.opsForValue().set("home:feed", feed.toJson(), ttl(60)); «set2»
      return feed;
    } finally { «unlock»
      redis.execute(UNLOCK_IF_MINE, List.of("lock:home:feed"), me); // Lua: GET == me thì mới DEL «unlock»
    }
  }

  // jitter: 60s ± 10% để các key không hết hạn cùng một giây
  static Duration ttl(int base) { «jitter»
    return Duration.ofSeconds(Math.round(base * (0.9 + ThreadLocalRandom.current().nextDouble() * 0.2))); «jitter»
  }

  // làm mới sớm: TTL còn < 10s thì 1 request nạp lại ở nền
  @Async void refreshAhead() { «ahead»
    if (redis.getExpire("home:feed") < 10) refreshUnderLock("home:feed"); «ahead»
  }
}
`,
  },
  csharp: {
    file: 'FeedCache.cs',
    source: `// FeedCache.cs: đọc feed trang chủ (key nóng nhất hệ thống), StackExchange.Redis
public class FeedCache(IDatabase redis, FeedRepository db)
{
    static readonly bool Protect = Environment.GetEnvironmentVariable("STAMPEDE_GUARD") == "on";
    readonly string me = Guid.NewGuid().ToString();

    public async Task<Feed> GetFeed()
    {
        var hit = await redis.StringGetAsync("home:feed"); «get»
        if (hit.HasValue) return Feed.Parse(hit.ToString()); // ~0.3 ms «hit»
        if (!Protect) «noguard»
        {
            var feed = await db.LoadFeedAsync(); // ~120 ms, MỌI request miss đều chạy «dbq»
            await redis.StringSetAsync("home:feed", feed.ToJson(), Ttl(60)); «set»
            return feed;
        }
        // single-flight: chỉ 1 request được đi DB
        var ok = await redis.StringSetAsync("lock:home:feed", me, TimeSpan.FromSeconds(5), When.NotExists); «lock»
        if (!ok) { await Task.Delay(50); return await GetFeed(); } // người khác đang nạp «wait»
        try
        {
            var feed = await db.LoadFeedAsync(); «dbq2»
            await redis.StringSetAsync("home:feed", feed.ToJson(), Ttl(60)); «set2»
            return feed;
        }
        finally «unlock»
        {
            await redis.LockReleaseAsync("lock:home:feed", me); // GET == me thì mới DEL (nguyên tử) «unlock»
        }
    }

    // jitter: 60s ± 10% để các key không hết hạn cùng một giây
    static TimeSpan Ttl(int b) => TimeSpan.FromSeconds(Math.Round(b * (0.9 + Random.Shared.NextDouble() * 0.2))); «jitter»

    // làm mới sớm: TTL còn < 10s thì 1 request nạp lại ở nền
    public async Task RefreshAhead() «ahead»
    {
        if (await redis.KeyTimeToLiveAsync("home:feed") < TimeSpan.FromSeconds(10)) _ = RefreshUnderLock("home:feed"); «ahead»
    }
}
`,
  },
  rust: {
    file: 'cache.rs',
    source: `// cache.rs: đọc feed trang chủ (key nóng nhất hệ thống), redis-rs + sqlx
static PROTECT: LazyLock<bool> = LazyLock::new(|| std::env::var("STAMPEDE_GUARD").as_deref() == Ok("on"));

async fn get_feed(rdb: &mut MultiplexedConnection, db: &PgPool) -> anyhow::Result<Feed> {
    loop {
        let hit: Option<String> = rdb.get("home:feed").await?; «get»
        if let Some(s) = hit { return Ok(serde_json::from_str(&s)?); } // ~0.3 ms «hit»
        if !*PROTECT { «noguard»
            let feed = load_feed(db).await?; // ~120 ms, MỌI request miss đều chạy «dbq»
            let _: () = rdb.set_ex("home:feed", serde_json::to_string(&feed)?, ttl(60)).await?; «set»
            return Ok(feed);
        }
        // single-flight: chỉ 1 request được đi DB
        let ok: Option<String> = redis::cmd("SET").arg("lock:home:feed").arg(ME.as_str()) «lock»
            .arg("NX").arg("PX").arg(5000).query_async(rdb).await?; «lock»
        if ok.is_none() { sleep(Duration::from_millis(50)).await; continue; } // người khác đang nạp «wait»
        let res = async {
            let feed = load_feed(db).await?; «dbq2»
            let _: () = rdb.set_ex("home:feed", serde_json::to_string(&feed)?, ttl(60)).await?; «set2»
            anyhow::Ok(feed)
        }.await;
        unlock_if_mine(rdb, "lock:home:feed").await; // Lua: GET == ME thì mới DEL, kể cả khi lỗi «unlock»
        return res;
    }
}

// jitter: 60s ± 10% để các key không hết hạn cùng một giây
fn ttl(base: u64) -> u64 { (base as f64 * rand::random_range(0.9..1.1)).round() as u64 } «jitter»

// làm mới sớm: TTL còn < 10s thì 1 request nạp lại ở nền
async fn refresh_ahead(rdb: &mut MultiplexedConnection) -> redis::RedisResult<()> { «ahead»
    let left: i64 = rdb.ttl("home:feed").await?; «ahead»
    if left < 10 { tokio::spawn(refresh_under_lock("home:feed")); } «ahead»
    Ok(())
}
`,
  },
};

const CLI_SH = `# redis-cli: các lệnh trong bài (gõ thử trên máy bạn)
> SET user:1 '{"name":"An"}' EX 300
OK
> GET user:1
"{\\"name\\":\\"An\\"}"
> SET product:7 '{"name":"Áo khoác"}' EX 600
> SET home:feed '[...20 bài...]' EX 60
> SET cart:9 '["3 món"]' EX 10
> TTL cart:9
(integer) 8
> GET cart:9                       # 11 giây sau
(nil)
> SET report:c '...' EX 600        # RAM đã đầy 5/5
OK                                 # noeviction: (error) OOM command not allowed
> INFO stats
evicted_keys:1  expired_keys:1  keyspace_hits:3  keyspace_misses:1
> OBJECT FREQ product:7            # chỉ chạy khi policy là *-lfu
(integer) 12                       # bộ đếm log 0–255, không phải số lượt thật
`;

const CONF = `# redis.conf (rút gọn)
maxmemory 100mb               # bài mô phỏng: "vừa đủ 5 key"
maxmemory-policy allkeys-lru  # hoặc allkeys-lfu / noeviction
# khác: volatile-lru, volatile-lfu, volatile-ttl, allkeys-random
maxmemory-samples 5           # LRU/LFU xấp xỉ: lấy mẫu 5 key rồi chọn
lfu-log-factor 10             # bộ đếm LFU tăng theo logarit
lfu-decay-time 1              # mỗi phút không ai đọc: đếm giảm dần
hz 10                         # 10 lần/giây quét ngẫu nhiên key có TTL
io-threads 1                  # thread phụ chỉ đọc/ghi socket, lệnh vẫn 1 thread
`;

/** Tìm số dòng theo đoạn chữ để không phải đếm tay. */
function ref(file: string, src: string, ...frags: string[]) {
  const lines = src.split('\n');
  const nums = frags.map((raw) => {
    // "đoạn@2" = lần xuất hiện thứ 2
    const m = /^([\s\S]*)@(\d+)$/.exec(raw);
    const f = m ? m[1] : raw;
    let n = m ? Number(m[2]) : 1;
    const i = lines.findIndex((l) => l.includes(f) && --n === 0);
    if (i < 0) throw new Error(`${file}: không thấy "${raw}"`);
    return i + 1;
  });
  return `${file}:${nums.join(',')}`;
}
const cli = (...f: string[]) => ref('redis-cli.sh', CLI_SH, ...f);
const conf = (...f: string[]) => ref('redis.conf', CONF, ...f);

/* ---------------- Mô phỏng ---------------- */

function pickVictim(keys: KeyRow[], policy: Policy): KeyRow | null {
  const live = keys.filter((k) => k.mark !== 'evict' && !k.k.startsWith('lock:'));
  if (policy === 'noeviction' || live.length === 0) return null;
  const sorted = [...live].sort((a, b) => (policy === 'allkeys-lru' ? a.last - b.last : a.freq - b.freq || a.last - b.last));
  return sorted[0];
}

function build(inputs: Record<string, unknown>) {
  const pv = String(inputs.policy ?? 'allkeys-lru');
  const policy: Policy = pv === 'allkeys-lfu' || pv === 'noeviction' ? pv : 'allkeys-lru';
  const protect = inputs.protect === true;
  const lru = policy === 'allkeys-lru';
  const lfu = policy === 'allkeys-lfu';

  const r = recorder<S>({
    t: 0,
    policy,
    max: 5,
    keys: [],
    queue: [],
    running: '(rảnh, chờ epoll_wait)',
    runTone: 'muted',
    pkt: null,
    hl: ['redis'],
    app: { status: 'rảnh', tone: 'muted', line1: '', line2: '' },
    users: null,
    usersNote: '',
    jitter: false,
    db: { active: 0, wait: 0, p99: 5 },
    st: { hits: 0, misses: 0, evicted: 0, expired: 0, dbq: 0 },
  });
  const s = r.state;
  const clearMarks = () => {
    s.keys = s.keys.filter((k) => k.mark !== 'evict' && k.mark !== 'exp' && k.mark !== 'oom');
    s.keys.forEach((k) => (k.mark = null));
  };
  const key = (name: string) => s.keys.find((k) => k.k === name);
  const app = (status: string, tone: Tone, line1 = '', line2 = '') => {
    s.app = { status, tone, line1, line2 };
  };

  /* ---------- 1. Redis là gì ---------- */
  r.step({
    title: 'Redis: một tiến trình, dữ liệu nằm trong RAM',
    note: (
      <>
        <p>
          Redis là một <b>key-value store trong bộ nhớ</b>. Mọi key và value nằm trong RAM của một tiến trình <code>redis-server</code>, nên
          đọc/ghi chỉ tốn vài micro giây. Thời gian bạn đo được ở app (~0,2–0,5 ms) gần như toàn là thời gian đi mạng.
        </p>
        <p>
          RAM thì có hạn và đắt hơn đĩa nhiều. Vì vậy hai câu hỏi lớn của bài: <b>key sống bao lâu</b> (TTL) và <b>khi RAM đầy thì vứt key
          nào</b> (eviction). Ở đây giả sử <code>maxmemory</code> chỉ đủ chứa <b>5 key</b> để dễ nhìn.
        </p>
      </>
    ),
    code: conf('maxmemory 100mb'),
    log: log.os('redis-server :6379 · maxmemory=5 key (mô phỏng) · policy=' + policy),
  });

  r.step(
    {
      title: 'Nhiều client, một hàng đợi, một thread',
      note: (
        <>
          <p>
            Hàng trăm kết nối gửi lệnh tới cùng lúc, nhưng Redis chạy lệnh trên <b>một main thread</b>: một vòng lặp sự kiện dùng{' '}
            <code>epoll</code> lấy lệnh đã sẵn sàng rồi chạy <b>lần lượt từng lệnh một</b>.
          </p>
          <p>
            Hệ quả 1: mỗi lệnh là <b>nguyên tử</b>. <code>INCR</code> từ 100 client không bao giờ mất lượt cộng, không cần khoá. Hệ quả 2:{' '}
            <b>một lệnh chậm chặn tất cả</b>. <code>KEYS *</code> trên 10 triệu key, hay <code>DEL</code> một set khổng lồ, làm mọi client khác
            đứng chờ. Dùng <code>SCAN</code> và <code>UNLINK</code> thay thế.
          </p>
          <p className="muted">
            Từ Redis 6, <code>io-threads</code> chỉ giúp đọc/ghi socket song song; phần chạy lệnh vẫn là một thread.
          </p>
        </>
      ),
      code: conf('io-threads 1'),
      log: log.os('event loop: 3 lệnh sẵn sàng trên 3 socket'),
    },
    () => {
      s.queue = [
        { id: 'c1', text: 'SET user:1 …', tone: 'app' },
        { id: 'c2', text: 'GET user:1', tone: 'app' },
        { id: 'c3', text: 'INCR views', tone: 'app' },
      ];
      s.hl = ['redis', 'app'];
      app('gửi 3 lệnh', 'app', '3 kết nối tới :6379', 'lệnh xếp hàng ở Redis');
    },
  );

  /* ---------- 2. SET / GET / TTL ---------- */
  r.step(
    {
      title: 'SET user:1 … EX 300',
      note: (
        <>
          <p>
            Main thread lấy lệnh đầu hàng đợi: ghi key <code>user:1</code> với <b>TTL 300 giây</b> (<code>EX 300</code>). Redis lưu thời điểm hết
            hạn tuyệt đối cạnh key, không chạy một bộ đếm giờ riêng cho từng key.
          </p>
          <p>Gần như mọi key cache đều nên có TTL: TTL vừa giới hạn thời gian dữ liệu có thể cũ, vừa trả lại RAM cho dữ liệu không ai đọc.</p>
        </>
      ),
      code: cli('SET user:1', 'OK'),
      log: log.net('app → redis: SET user:1 {...} EX 300 → OK'),
    },
    () => {
      s.queue = s.queue.slice(1);
      s.running = "SET user:1 '{\"name\":\"An\"}' EX 300";
      s.runTone = 'app';
      s.keys.push({ k: 'user:1', v: '{name:An}', exp: 300, last: 0, freq: 1, mark: 'new' });
      s.pkt = { key: 'p1', link: 'AR', text: 'SET user:1 EX 300', tone: 'app' };
      s.hl = ['app', 'redis'];
      app('SET user:1', 'app', 'lưu profile vào cache', '');
    },
  );

  r.step(
    {
      title: 'GET user:1 → hit, ~0,3 ms',
      note: (
        <p>
          Lệnh kế tiếp đọc lại key: <b>hit</b>. Mỗi lần đọc, Redis cập nhật "lần cuối dùng" và bộ đếm tần suất của key; hai con số này quyết
          định ai bị đuổi khi RAM đầy. So với ~5 ms cho một câu SELECT đơn giản, cache nhanh hơn khoảng 10–20 lần và không tốn connection DB.
        </p>
      ),
      code: cli('GET user:1', '"{\\"name'),
      log: log.ok('GET user:1 → hit (0.3ms)'),
    },
    () => {
      clearMarks();
      s.t = 0.1;
      s.queue = [];
      s.running = 'GET user:1  (rồi INCR views)';
      const u = key('user:1')!;
      u.freq = 2;
      u.last = 0.1;
      u.mark = 'hit';
      s.st.hits += 1;
      s.pkt = { key: 'p2', link: 'AR', text: '← {name:An}', tone: 'ok' };
      app('nhận user:1', 'ok', 'hit: không chạm DB', '');
    },
  );

  r.step(
    {
      title: 'Thêm vài key với TTL khác nhau',
      note: (
        <>
          <p>
            Ứng dụng cache thêm: sản phẩm 7 (TTL 10 phút), <b>feed trang chủ</b> (TTL 60 giây, key nóng nhất), giỏ hàng tạm (TTL 10 giây). TTL
            chọn theo mức chấp nhận dữ liệu cũ: giá sản phẩm cũ vài phút không sao, feed cũ một phút không sao, giỏ hàng thì nên ngắn.
          </p>
          <p>RAM đang dùng 4/5.</p>
        </>
      ),
      code: cli('SET product:7', 'SET home:feed', 'SET cart:9'),
      log: [log.net('SET product:7 EX 600 · SET home:feed EX 60 · SET cart:9 EX 10'), log.os('used_memory: 4/5')],
    },
    () => {
      clearMarks();
      s.t = 2;
      s.running = 'SET cart:9 \'["3 món"]\' EX 10';
      s.queue = [];
      s.keys.push(
        { k: 'product:7', v: '{Áo khoác}', exp: 602, last: 2, freq: 1, mark: 'new' },
        { k: 'home:feed', v: '[20 bài]', exp: 62, last: 2, freq: 1, mark: 'new' },
        { k: 'cart:9', v: '[3 món]', exp: 12, last: 2, freq: 1, mark: 'new' },
      );
      s.pkt = { key: 'p3', link: 'AR', text: 'SET ×3 (EX 600/60/10)', tone: 'app' };
      app('nạp cache', 'app', 'product, feed, cart', '');
    },
  );

  r.step(
    {
      title: 't = 12s: cart:9 hết hạn… nhưng có thể vẫn nằm trong RAM',
      note: (
        <>
          <p>
            TTL về 0. Redis <b>không</b> xoá key đúng khoảnh khắc đó. Có hai cơ chế:
          </p>
          <ul>
            <li>
              <b>Lazy (thụ động)</b>: khi có lệnh chạm vào key, Redis kiểm tra hạn trước; quá hạn thì xoá và coi như không có.
            </li>
            <li>
              <b>Active (chủ động)</b>: 10 lần mỗi giây (<code>hz 10</code>) lấy ngẫu nhiên 20 key có TTL, xoá key quá hạn; nếu hơn 25% mẫu đã
              hết hạn thì lặp lại ngay.
            </li>
          </ul>
          <p>Nhờ vậy client không bao giờ đọc được key quá hạn, còn RAM được dọn dần mà không tốn CPU quét toàn bộ.</p>
        </>
      ),
      code: conf('hz 10'),
      log: log.os('cart:9: TTL = 0 (chờ lazy/active expire)'),
    },
    () => {
      clearMarks();
      s.t = 12;
      s.running = '(rảnh, chờ epoll_wait)';
      s.runTone = 'muted';
      key('cart:9')!.mark = 'exp';
      s.pkt = null;
      s.hl = ['redis'];
      app('rảnh', 'muted');
    },
  );

  r.step(
    {
      title: 'GET cart:9 → (nil), key bị xoá luôn',
      note: (
        <p>
          Client hỏi <code>cart:9</code>. Redis thấy đã quá hạn nên xoá ngay (lazy expire) và trả <code>(nil)</code>. Với ứng dụng, đây là{' '}
          <b>cache miss</b>: phải lấy lại từ nguồn gốc nếu còn cần. <code>expired_keys</code> trong <code>INFO stats</code> tăng 1.
        </p>
      ),
      code: cli('GET cart:9', '(nil)'),
      log: [log.net('GET cart:9 → (nil)'), log.os('expired_keys: 1 · used_memory: 3/5')],
    },
    () => {
      s.t = 13;
      s.running = 'GET cart:9 → quá hạn → xoá';
      s.runTone = 'kernel';
      s.st.misses += 1;
      s.st.expired += 1;
      s.pkt = { key: 'p4', link: 'AR', text: 'GET cart:9 → (nil)', tone: 'danger' };
      s.hl = ['app', 'redis'];
      app('cache miss', 'danger', 'cart:9 không còn', '');
    },
  );

  /* ---------- 3. Eviction ---------- */
  r.step(
    {
      title: '40 giây traffic thật',
      note: (
        <>
          <p>
            Thời gian trôi. <code>home:feed</code> được đọc liên tục (mỗi trang chủ một lần). <code>product:7</code> đang khuyến mãi nên được xem
            80 lần trong 15 giây đầu, rồi im lặng 25 giây. <code>user:1</code> thỉnh thoảng được đọc.
          </p>
          <p className="muted">
            Cột <b>đếm</b> là số lượt đọc cho dễ hình dung. Redis thật lưu bộ đếm logarit 8 bit (0–255), tăng chậm dần và giảm theo thời gian
            (<code>lfu-decay-time</code>), để key từng nóng rồi nguội không chiếm chỗ mãi.
          </p>
        </>
      ),
      log: log.ok('keyspace_hits tăng đều · used_memory 3/5'),
    },
    () => {
      clearMarks();
      s.t = 40;
      s.running = 'GET home:feed (liên tục)';
      s.runTone = 'ok';
      const u = key('user:1')!;
      u.freq = 6;
      u.last = 37;
      const p = key('product:7')!;
      p.freq = 80;
      p.last = 15;
      const f = key('home:feed')!;
      f.freq = 4000;
      f.last = 40;
      f.mark = 'hit';
      s.st.hits += 4085;
      s.queue = [
        { id: 'f1', text: 'GET home:feed', tone: 'ok' },
        { id: 'f2', text: 'GET home:feed', tone: 'ok' },
        { id: 'f3', text: 'GET user:1', tone: 'ok' },
      ];
      s.pkt = { key: 'p5', link: 'AR', text: 'GET home:feed → hit', tone: 'ok' };
      app('phục vụ trang chủ', 'ok', 'feed: hit liên tục', '');
    },
  );

  r.step(
    {
      title: 'Job báo cáo đọc lướt 2 key: RAM đầy 5/5',
      note: (
        <p>
          Một job xuất báo cáo chạy qua, mỗi dữ liệu chỉ cần <b>một lần</b>, nhưng vẫn đi qua cache và nạp <code>report:a</code>,{' '}
          <code>report:b</code>. Đây là kiểu truy cập "quét một lượt" (scan): hai key này <b>vừa mới dùng</b> nhưng sẽ không ai đọc lại. RAM giờ
          đầy: 5/5.
        </p>
      ),
      log: [log.net('SET report:a · SET report:b'), log.warn('used_memory 5/5 = maxmemory')],
    },
    () => {
      clearMarks();
      s.keys.push(
        { k: 'report:a', v: 'csv…', exp: 638, last: 38, freq: 1, mark: 'new' },
        { k: 'report:b', v: 'csv…', exp: 639, last: 39, freq: 1, mark: 'new' },
      );
      s.queue = [{ id: 'r3', text: 'SET report:c …', tone: 'kernel' }];
      s.running = 'SET report:b …';
      s.runTone = 'kernel';
      s.pkt = { key: 'p6', link: 'AR', text: 'SET report:a, report:b', tone: 'kernel' };
      app('job báo cáo', 'kernel', 'đọc mỗi dòng 1 lần', '');
      s.t = 40;
    },
  );

  const before = s.keys.map((k) => `${k.k}(${k.freq}, ${40 - k.last}s)`).join(' ');
  const victim1 = pickVictim(s.keys, policy);
  r.step(
    {
      title:
        policy === 'noeviction'
          ? 'SET report:c → (error) OOM'
          : `SET report:c → vượt maxmemory → đuổi ${victim1!.k}`,
      note:
        policy === 'noeviction' ? (
          <>
            <p>
              Với <code>noeviction</code>, Redis <b>từ chối mọi lệnh ghi</b> làm tăng bộ nhớ: <code>OOM command not allowed when used memory
              &gt; 'maxmemory'</code>. Lệnh đọc vẫn chạy. Job báo cáo nhận lỗi.
            </p>
            <p>
              Hợp lý khi Redis là <b>kho dữ liệu chính</b> (queue, session không được mất): thà báo lỗi còn hơn âm thầm xoá dữ liệu. Với cache
              thuần thì đây là lựa chọn tệ: cache đầy đồng nghĩa ứng dụng ghi lỗi liên tục.
            </p>
          </>
        ) : lru ? (
          <>
            <p>
              Thêm key mới sẽ vượt <code>maxmemory</code>, nên trước khi chạy lệnh Redis phải đuổi bớt. <b>allkeys-lru</b> chọn key{' '}
              <b>lâu không được dùng nhất</b>: <code>product:7</code> (25 giây chưa ai đọc).
            </p>
            <p>
              Trớ trêu: đây là sản phẩm đang hot với 80 lượt đọc, còn <code>report:a</code>, <code>report:b</code> chỉ dùng một lần lại được giữ vì
              chúng <b>vừa mới</b> được chạm. LRU dễ bị một lượt quét "xả" mất dữ liệu nóng.
            </p>
            <p className="muted">
              Redis không giữ danh sách LRU chính xác (tốn RAM). Nó lấy mẫu <code>maxmemory-samples</code> = 5 key và đuổi key tệ nhất trong mẫu,
              cộng thêm một "bể ứng viên" nhỏ, nên kết quả rất gần LRU thật.
            </p>
          </>
        ) : (
          <>
            <p>
              Thêm key mới sẽ vượt <code>maxmemory</code>, nên Redis phải đuổi bớt. <b>allkeys-lfu</b> chọn key <b>ít được dùng nhất</b>:{' '}
              <code>report:a</code> (đếm 1, cũ hơn <code>report:b</code>).
            </p>
            <p>
              <code>product:7</code> dù 25 giây chưa ai đọc vẫn được giữ nhờ 80 lượt trước đó. LFU chống được kiểu quét một lượt, đổi lại key mới
              cần thời gian "tích điểm" trước khi được coi là nóng.
            </p>
            <p className="muted">
              Cũng như LRU, Redis lấy mẫu 5 key rồi chọn key có bộ đếm thấp nhất; bộ đếm giảm dần theo <code>lfu-decay-time</code>.
            </p>
          </>
        ),
      code: policy === 'noeviction' ? cli('SET report:c', 'OK  ') : conf('maxmemory-policy', 'maxmemory-samples'),
      log:
        policy === 'noeviction'
          ? [log.net('SET report:c'), log.warn("(error) OOM command not allowed when used memory > 'maxmemory'")]
          : [log.os(`ứng viên (đếm, idle): ${before}`), log.warn(`${policy}: evict ${victim1!.k}`), log.net('SET report:c → OK')],
    },
    () => {
      clearMarks();
      s.queue = [];
      s.pkt = { key: 'p7', link: 'AR', text: policy === 'noeviction' ? '← (error) OOM' : 'SET report:c → OK', tone: policy === 'noeviction' ? 'danger' : 'kernel' };
      if (victim1) {
        victim1.mark = 'evict';
        s.st.evicted += 1;
        s.keys.push({ k: 'report:c', v: 'csv…', exp: 640, last: 40, freq: 1, mark: 'new' });
        s.running = `SET report:c → evict ${victim1.k}`;
        s.runTone = 'danger';
        app('job báo cáo', 'kernel', 'SET report:c → OK', '');
      } else {
        s.keys.push({ k: 'report:c', v: '(không ghi)', exp: null, last: 40, freq: 0, mark: 'oom' });
        s.running = 'SET report:c → OOM, từ chối';
        s.runTone = 'danger';
        app('lỗi OOM', 'danger', 'job báo cáo thất bại', 'đọc vẫn bình thường');
      }
    },
  );

  // Khách mở product:7
  if (lru) {
    r.step(
      {
        title: 'Khách mở product:7 → miss, phải đọc DB',
        note: (
          <p>
            Một khách vào trang sản phẩm 7. Key vừa bị đuổi nên <b>miss</b>, ứng dụng phải SELECT từ PostgreSQL (~5 ms, chiếm một connection).
            Nếu sản phẩm này đang có hàng nghìn người xem, mỗi lần bị đuổi nhầm là một đợt tải dồn xuống DB.
          </p>
        ),
        log: [log.net('GET product:7 → (nil)'), log.net('app → postgres: SELECT … WHERE id=7 (5ms)')],
      },
      () => {
        clearMarks();
        s.t = 45;
        s.st.misses += 1;
        s.st.dbq += 1;
        s.db = { active: 1, wait: 0, p99: 5 };
        s.running = 'GET product:7 → (nil)';
        s.runTone = 'danger';
        s.pkt = { key: 'p8', link: 'AD', text: 'SELECT product 7', tone: 'hw' };
        s.hl = ['app', 'db'];
        app('cache miss', 'danger', 'product:7 bị đuổi', '→ đọc DB 5 ms');
        key('home:feed')!.last = 45;
      },
    );
    const victim2 = pickVictim(s.keys, policy)!;
    r.step(
      {
        title: `Nạp lại product:7 lại đẩy ${victim2.k} ra`,
        note: (
          <p>
            Ứng dụng SET lại <code>product:7</code>. RAM vẫn đầy nên LRU lại đuổi key lâu không dùng nhất lúc này: <code>{victim2.k}</code>. Ba key
            báo cáo vô dụng vẫn ngồi yên trong RAM. Đây là hiện tượng <b>cache pollution</b>. Nếu workload có nhiều lượt quét kiểu này, hãy thử{' '}
            <b>allkeys-lfu</b> (đổi trong Inputs), hoặc cho job báo cáo đọc thẳng DB/replica, không đi qua cache.
          </p>
        ),
        log: [log.warn(`allkeys-lru: evict ${victim2.k}`), log.net('SET product:7 EX 600 → OK')],
      },
      () => {
        clearMarks();
        s.t = 45.01;
        victim2.mark = 'evict';
        s.st.evicted += 1;
        s.keys.push({ k: 'product:7', v: '{Áo khoác}', exp: 645, last: 45, freq: 1, mark: 'new' });
        s.db = { active: 0, wait: 0, p99: 5 };
        s.running = `SET product:7 → evict ${victim2.k}`;
        s.runTone = 'danger';
        s.pkt = { key: 'p9', link: 'AR', text: 'SET product:7 EX 600', tone: 'app' };
        s.hl = ['app', 'redis'];
        app('nạp lại cache', 'app', 'SET product:7', '');
      },
    );
  } else {
    r.step(
      {
        title: 'Khách mở product:7 → hit',
        note: (
          <p>
            Khách vào trang sản phẩm 7: <b>hit</b>, không chạm DB. {lfu ? 'LFU đã giữ đúng key nóng và đuổi key quét một lượt.' : 'noeviction không đuổi gì nên dữ liệu nóng còn nguyên, nhưng cái giá là job báo cáo bị lỗi ghi.'}{' '}
            {lfu ? 'Đổi Inputs sang allkeys-lru để xem LRU đuổi nhầm product:7 thế nào.' : ''}
          </p>
        ),
        log: log.ok('GET product:7 → hit'),
      },
      () => {
        clearMarks();
        s.t = 45;
        s.st.hits += 1;
        const p = key('product:7')!;
        p.freq += 1;
        p.last = 45;
        p.mark = 'hit';
        key('home:feed')!.last = 45;
        s.running = 'GET product:7 → hit';
        s.runTone = 'ok';
        s.pkt = { key: 'p8', link: 'AR', text: '← {Áo khoác}', tone: 'ok' };
        s.hl = ['app', 'redis'];
        app('trả trang sản phẩm', 'ok', 'product:7: hit', '');
      },
    );
  }

  /* ---------- 4. Stampede ---------- */
  r.step(
    {
      title: 'home:feed: 100 request mỗi giây, đều hit',
      note: (
        <>
          <p>
            Giờ nhìn vào key nóng nhất. Trang chủ nhận khoảng <b>100 request/giây</b>, tất cả đều đọc <code>home:feed</code> và đều hit. DB gần
            như rảnh: câu query dựng feed khá nặng (~120 ms, JOIN nhiều bảng) nhưng chỉ chạy một lần mỗi phút.
          </p>
          <p>TTL của feed còn 1 giây. Chuyện gì xảy ra khi nó về 0?</p>
        </>
      ),
      code: 'cache:@get,@hit',
      log: log.ok('100 req/s · home:feed hit 100% · DB idle'),
    },
    () => {
      clearMarks();
      s.t = 61;
      key('home:feed')!.last = 61;
      key('home:feed')!.mark = 'hit';
      s.users = [{ tone: 'ok', n: 100 }];
      s.usersNote = '100/100 hit cache';
      s.running = 'GET home:feed ×100/s';
      s.runTone = 'ok';
      s.queue = [
        { id: 'h1', text: 'GET home:feed', tone: 'ok' },
        { id: 'h2', text: 'GET home:feed', tone: 'ok' },
        { id: 'h3', text: 'GET home:feed', tone: 'ok' },
      ];
      s.pkt = { key: 'p10', link: 'AR', text: 'GET home:feed → hit', tone: 'ok' };
      s.hl = ['users', 'app', 'redis'];
      app('getFeed()', 'ok', 'hit · 0,3 ms', 'DB không bị chạm');
    },
  );

  r.step(
    {
      title: 't = 62s: home:feed hết hạn',
      note: (
        <p>
          TTL 60 giây của feed kết thúc. Key biến mất (lazy expire ở lệnh GET kế tiếp). Trong cùng mili giây đó có hàng chục request đang gọi{' '}
          <code>getFeed()</code>.
        </p>
      ),
      log: log.os('home:feed expired · expired_keys +1'),
    },
    () => {
      clearMarks();
      s.t = 62;
      key('home:feed')!.mark = 'exp';
      s.st.expired += 1;
      s.pkt = null;
      s.queue = [];
      s.running = '(feed vừa hết hạn)';
      s.runTone = 'kernel';
      s.users = [{ tone: 'muted', n: 100 }];
      s.usersNote = '100 request đang tới';
      s.hl = ['redis', 'users'];
      app('getFeed()', 'kernel', 'TTL feed = 0', '');
    },
  );

  r.step(
    {
      title: '100 request cùng miss',
      note: (
        <p>
          Tất cả 100 request gọi <code>GET home:feed</code> gần như cùng lúc và đều nhận <code>(nil)</code>. Mỗi request tự cho rằng "mình cần
          nạp lại cache". Không ai biết những request khác cũng đang nghĩ y hệt.
        </p>
      ),
      code: 'cache:@get,@noguard',
      log: log.warn('GET home:feed → (nil) ×100'),
    },
    () => {
      clearMarks();
      s.t = 62.001;
      s.st.misses += 100;
      s.users = [{ tone: 'danger', n: 100 }];
      s.usersNote = '100/100 miss';
      s.running = 'GET home:feed → (nil) ×100';
      s.runTone = 'danger';
      s.queue = [
        { id: 'm1', text: 'GET home:feed', tone: 'danger' },
        { id: 'm2', text: 'GET home:feed', tone: 'danger' },
        { id: 'm3', text: 'GET home:feed', tone: 'danger' },
      ];
      s.pkt = { key: 'p11', link: 'AR', text: '← (nil) ×100', tone: 'danger' };
      s.hl = ['users', 'app', 'redis'];
      app('100 × cache miss', 'danger', 'ai cũng muốn nạp lại', '');
    },
  );

  if (!protect) {
    r.step(
      {
        title: 'Cache stampede: 100 query nặng cùng đập vào DB',
        note: (
          <>
            <p>
              Không có cơ chế phối hợp, cả 100 request chạy cùng một câu query 120 ms. Pool chỉ có 20 connection: 20 query chạy, <b>80 request xếp
              hàng</b> chờ connection. 20 query nặng song song tranh CPU/IO nên mỗi query chậm đi nhiều lần.
            </p>
            <p>
              Đây là <b>cache stampede</b> (thundering herd, dog-piling): một key nóng hết hạn biến cache 100% hit thành 100 lần đọc DB trong một
              khoảnh khắc. Tệ nhất là các API <b>khác</b> dùng chung DB cũng chậm theo.
            </p>
          </>
        ),
        code: 'cache:@dbq',
        log: [log.net('app → postgres: FEED_SQL ×100'), log.warn('pool: 20 active, 80 waiting · p99 120ms → 2400ms')],
      },
      () => {
        s.t = 62.3;
        s.st.dbq += 100;
        s.db = { active: 20, wait: 80, p99: 2400 };
        s.users = [
          { tone: 'kernel', n: 20 },
          { tone: 'danger', n: 80 },
        ];
        s.usersNote = '20 đang query · 80 chờ pool';
        s.running = '(Redis rảnh, DB quá tải)';
        s.runTone = 'muted';
        s.queue = [];
        s.pkt = { key: 'p12', link: 'AD', text: 'FEED_SQL ×100', tone: 'danger' };
        s.hl = ['app', 'db', 'users'];
        app('chờ DB', 'danger', '20 query + 80 chờ pool', 'p99 2,4 s');
      },
    );
    r.step(
      {
        title: 'Timeout, retry: tải còn tăng thêm',
        note: (
          <p>
            Request chờ pool quá 2 giây bị timeout, trả 503. Client và load balancer <b>retry</b>, tạo thêm request mới, lại miss, lại xếp hàng.
            Feed chưa kịp nạp lại nên vòng lặp tự khuếch đại. Hệ thống có thể "ngã" chỉ vì một key hết hạn.
          </p>
        ),
        code: 'cache:@dbq',
        log: [log.warn('30 × pool timeout (2000ms) → 503'), log.warn('client retry ×30 → lại miss')],
      },
      () => {
        s.t = 64.3;
        s.db = { active: 20, wait: 90, p99: 3100 };
        s.users = [
          { tone: 'kernel', n: 20 },
          { tone: 'danger', n: 50 },
          { tone: 'hw', n: 30 },
        ];
        s.usersNote = '30 timeout 503 · đang retry';
        s.pkt = { key: 'p13', link: 'AD', text: 'retry ×30', tone: 'danger' };
        app('503 + retry', 'danger', '30 request timeout', 'retry đổ thêm tải');
      },
    );
    r.step(
      {
        title: '100 lần SET cùng một giá trị',
        note: (
          <p>
            Cuối cùng các query xong dần và <b>mỗi</b> request lại SET <code>home:feed</code> với cùng nội dung: 99 lần ghi là thừa. Tổng cộng DB
            đã chạy 100+ query cho đúng một kết quả. Cache có lại, mọi thứ yên… cho tới lần hết hạn tiếp theo, 60 giây sau.
          </p>
        ),
        code: 'cache:@set',
        log: [log.net('SET home:feed ×100 (99 lần thừa)'), log.os('DB: 130 query cho 1 kết quả')],
      },
      () => {
        clearMarks();
        s.t = 66;
        s.st.dbq += 30;
        s.db = { active: 0, wait: 0, p99: 5 };
        s.keys.push({ k: 'home:feed', v: '[20 bài]', exp: 126, last: 66, freq: 1, mark: 'new' });
        s.users = [
          { tone: 'ok', n: 70 },
          { tone: 'hw', n: 30 },
        ];
        s.usersNote = '70 xong (chậm) · 30 lỗi 503';
        s.running = 'SET home:feed ×100';
        s.runTone = 'kernel';
        s.queue = [
          { id: 's1', text: 'SET home:feed', tone: 'kernel' },
          { id: 's2', text: 'SET home:feed', tone: 'kernel' },
          { id: 's3', text: 'SET home:feed', tone: 'kernel' },
        ];
        s.pkt = { key: 'p14', link: 'AR', text: 'SET home:feed ×100', tone: 'kernel' };
        s.hl = ['app', 'redis'];
        app('nạp lại xong', 'kernel', '100 lần SET giống nhau', '30 request đã lỗi');
      },
    );
    r.step(
      {
        title: 'Ba cách chống stampede',
        note: (
          <>
            <ul>
              <li>
                <b>Lock / single-flight</b>: chỉ request đầu tiên lấy được khoá <code>SET lock NX PX</code> mới đi DB; số còn lại chờ một chút rồi
                đọc lại cache (hoặc trả bản cũ).
              </li>
              <li>
                <b>Làm mới sớm</b> (refresh-ahead): khi TTL còn ít, một request nạp lại ở nền, key nóng không bao giờ thật sự hết hạn.
              </li>
              <li>
                <b>TTL có jitter</b>: cộng trừ ngẫu nhiên vào TTL để hàng nghìn key không cùng hết hạn một giây.
              </li>
            </ul>
            <p>
              Bật <b>Chống stampede</b> trong Inputs để xem từng cách chạy. Bước sau xem jitter.
            </p>
          </>
        ),
        code: 'cache:@lock,@jitter,@ahead',
        log: log.ok('fix: single-flight lock · refresh-ahead · TTL jitter'),
      },
      () => {
        clearMarks();
        s.pkt = null;
        s.queue = [];
        s.running = '(rảnh)';
        s.runTone = 'muted';
        s.users = [{ tone: 'ok', n: 100 }];
        s.usersNote = 'đã ổn… tới lần hết hạn sau';
        s.hl = [];
        app('rảnh', 'muted');
      },
    );
  } else {
    r.step(
      {
        title: 'Single-flight: chỉ 1 request lấy được lock',
        note: (
          <>
            <p>
              Mỗi request thử <code>SET lock:home:feed ME NX PX 5000</code>. <code>NX</code> = chỉ ghi nếu key chưa tồn tại. Vì Redis chạy lệnh
              tuần tự trên một thread, trong 100 lệnh SET NX đúng <b>một</b> lệnh trả <code>OK</code>, 99 lệnh còn lại nhận <code>(nil)</code>.
            </p>
            <p>
              <code>PX 5000</code> là lưới an toàn: nếu request giữ khoá chết giữa chừng, khoá tự hết hạn sau 5 giây, không kẹt vĩnh viễn.
            </p>
          </>
        ),
        code: 'cache:@lock',
        log: [log.net('SET lock:home:feed req#1 NX PX 5000 → OK'), log.net('SET lock:home:feed … NX → (nil) ×99')],
      },
      () => {
        clearMarks();
        s.t = 62.002;
        s.keys.push({ k: 'lock:home:feed', v: 'req#1', exp: 67, last: 62, freq: 1, mark: 'lock' });
        s.users = [
          { tone: 'app', n: 1 },
          { tone: 'muted', n: 99 },
        ];
        s.usersNote = '1 giữ lock · 99 chờ';
        s.running = 'SET lock:home:feed NX ×100 → 1 OK';
        s.runTone = 'app';
        s.queue = [];
        s.pkt = { key: 'p12', link: 'AR', text: 'SET lock NX PX 5000', tone: 'app' };
        s.hl = ['app', 'redis', 'users'];
        app('req#1 giữ lock', 'app', '99 request: (nil)', '→ sleep 50ms rồi thử lại');
      },
    );
    r.step(
      {
        title: 'Chỉ 1 query tới DB; 99 request chờ 50 ms',
        note: (
          <>
            <p>
              Request giữ khoá chạy query feed: DB chỉ thấy <b>1 query</b> thay vì 100. 99 request kia <code>sleep(50)</code> rồi gọi lại{' '}
              <code>getFeed()</code>: lần đầu vẫn miss, lấy khoá thất bại, lại chờ.
            </p>
            <p className="muted">
              Biến thể: thay vì chờ, trả ngay <b>bản cũ</b> (stale-while-revalidate). Muốn vậy phải giữ bản cũ lâu hơn TTL "logic", ví dụ lưu{' '}
              <code>{'{ data, softExpire }'}</code> trong value và đặt TTL thật dài hơn.
            </p>
          </>
        ),
        code: 'cache:@wait,@dbq2',
        log: [log.net('req#1 → postgres: FEED_SQL (120ms)'), log.os('99 req: sleep 50ms → GET → nil → chờ tiếp')],
      },
      () => {
        clearMarks();
        s.t = 62.1;
        s.st.dbq += 1;
        s.db = { active: 1, wait: 0, p99: 120 };
        s.users = [
          { tone: 'app', n: 1 },
          { tone: 'muted', n: 99 },
        ];
        s.usersNote = '99 đang chờ 50 ms';
        s.running = 'GET home:feed → (nil) (99 lần thử lại)';
        s.runTone = 'muted';
        s.pkt = { key: 'p13', link: 'AD', text: 'FEED_SQL ×1', tone: 'hw' };
        s.hl = ['app', 'db'];
        app('req#1 đọc DB', 'app', '1 query · 120 ms', 'DB khoẻ');
      },
    );
    r.step(
      {
        title: 'req#1 SET feed (TTL có jitter), rồi nhả lock',
        note: (
          <>
            <p>
              Query xong, req#1 SET <code>home:feed</code> với TTL <code>ttl(60)</code> = 60 giây ± 10% (lần này ra 64 giây), rồi nhả khoá trong{' '}
              <code>finally</code> (Go: <code>defer</code>), để kể cả khi query lỗi khoá vẫn được nhả.
            </p>
            <p>
              Nhả khoá phải <b>kiểm tra chủ</b>: chỉ DEL nếu value vẫn là <code>req#1</code> (Lua script chạy nguyên tử). Nếu req#1 chậm quá 5
              giây, khoá đã hết hạn và có thể đang thuộc request khác; DEL mù sẽ xoá nhầm khoá của người ta.
            </p>
          </>
        ),
        code: 'cache:@set2,@unlock',
        log: [log.net('SET home:feed EX 64'), log.net('EVAL unlock (GET==req#1 → DEL) → 1')],
      },
      () => {
        clearMarks();
        s.t = 62.13;
        s.keys = s.keys.filter((k) => k.k !== 'lock:home:feed');
        s.keys.push({ k: 'home:feed', v: '[20 bài]', exp: 126, last: 62.13, freq: 1, mark: 'new' });
        s.db = { active: 0, wait: 0, p99: 120 };
        s.users = [
          { tone: 'ok', n: 1 },
          { tone: 'muted', n: 99 },
        ];
        s.usersNote = 'req#1 xong · 99 sắp thử lại';
        s.running = 'SET home:feed EX 64 · EVAL unlock';
        s.runTone = 'app';
        s.pkt = { key: 'p14', link: 'AR', text: 'SET feed EX 64 + unlock', tone: 'app' };
        s.hl = ['app', 'redis'];
        app('req#1 trả feed', 'ok', 'cache đã có lại', '');
      },
    );
    r.step(
      {
        title: '99 request thử lại: hit',
        note: (
          <p>
            Lượt thử lại tiếp theo của 99 request đều <b>hit</b>. Tổng cộng: <b>1 query DB</b> thay vì 100+, độ trễ thêm cho người dùng chỉ là vài
            chục mili giây chờ. Không có timeout, không có retry dây chuyền.
          </p>
        ),
        code: 'cache:@get,@hit',
        log: log.ok('GET home:feed → hit ×99 · DB: 1 query'),
      },
      () => {
        clearMarks();
        s.t = 62.15;
        s.st.hits += 99;
        key('home:feed')!.mark = 'hit';
        key('home:feed')!.freq = 100;
        s.users = [{ tone: 'ok', n: 100 }];
        s.usersNote = '100/100 xong · 1 query DB';
        s.running = 'GET home:feed → hit ×99';
        s.runTone = 'ok';
        s.pkt = { key: 'p15', link: 'AR', text: 'GET home:feed → hit ×99', tone: 'ok' };
        s.hl = ['users', 'app', 'redis'];
        app('getFeed()', 'ok', '99 × hit sau 50 ms', '');
      },
    );
    r.step(
      {
        title: 'Làm mới sớm: key nóng không bao giờ hết hạn',
        note: (
          <>
            <p>
              Tốt hơn nữa là đừng để key nóng hết hạn. Khi TTL còn dưới 10 giây, một request (vẫn qua lock) <b>nạp lại ở nền</b> và SET đè với TTL
              mới, trong khi mọi người vẫn đọc bản hiện tại. Người dùng không bao giờ gặp miss.
            </p>
            <p className="muted">
              Biến thể xác suất (XFetch): mỗi request tự tung đồng xu, xác suất làm mới tăng dần khi gần hết hạn và khi query càng đắt; không cần
              lock mà vẫn hiếm khi có hai request cùng làm mới.
            </p>
          </>
        ),
        code: 'cache:@ahead',
        log: [log.os('t=118s: TTL home:feed = 8s < 10s'), log.net('refresh ở nền → SET home:feed EX 61'), log.ok('không request nào miss')],
      },
      () => {
        clearMarks();
        s.t = 118;
        const f = key('home:feed')!;
        f.exp = 179;
        f.last = 118;
        f.freq = 5700;
        f.mark = 'new';
        s.st.hits += 5600;
        s.st.dbq += 1;
        s.db = { active: 1, wait: 0, p99: 120 };
        s.users = [{ tone: 'ok', n: 100 }];
        s.usersNote = 'vẫn 100% hit khi làm mới';
        s.running = 'SET home:feed EX 61 (nền)';
        s.runTone = 'app';
        s.pkt = { key: 'p16', link: 'AD', text: 'FEED_SQL (nền)', tone: 'hw' };
        s.hl = ['app', 'db', 'redis'];
        app('refreshAhead()', 'app', 'TTL còn 8 s → nạp nền', 'người dùng vẫn hit');
      },
    );
  }

  r.step(
    {
      title: 'Jitter: đừng để nghìn key hết hạn cùng một giây',
      note: (
        <>
          <p>
            Stampede không chỉ xảy ra với một key. Sau một lần deploy hoặc flush, ứng dụng nạp lại <b>1000 key</b> trong cùng một giây, đều{' '}
            <code>EX 60</code>. Đúng 60 giây sau chúng hết hạn cùng lúc: 1000 lần miss dồn vào một giây (biểu đồ trên).
          </p>
          <p>
            Với <code>ttl(60)</code> = 60 ± 10%, thời điểm hết hạn trải đều ra 54–66 giây: khoảng 80 miss mỗi giây, DB xử lý thoải mái (biểu đồ
            dưới). Một dòng code, hiệu quả rất lớn.
          </p>
        </>
      ),
      code: 'cache:@jitter',
      log: log.ok('EX 60 → spike 1000 miss/s · EX 54–66 → ~80 miss/s'),
    },
    () => {
      clearMarks();
      s.jitter = true;
      s.pkt = null;
      s.queue = [];
      s.db = { active: 0, wait: 0, p99: protect ? 120 : 5 };
      s.running = '(rảnh)';
      s.runTone = 'muted';
      s.hl = ['users'];
      app('rảnh', 'muted');
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Redis chạy lệnh trên <b>một thread</b> nên mỗi lệnh nguyên tử, nhưng lệnh chậm chặn mọi người. Key hết hạn theo TTL (lazy + active),
            RAM đầy thì <b>{policy}</b> quyết định số phận: {lru && 'LRU đuổi key lâu không dùng, dễ bị quét một lượt làm bẩn.'}
            {lfu && 'LFU giữ key được đọc nhiều, chống quét một lượt.'}
            {policy === 'noeviction' && 'noeviction từ chối ghi, hợp với Redis làm kho chính, không hợp với cache.'}
          </p>
          <p>
            Key nóng hết hạn gây <b>stampede</b>: {protect ? 'với lock chỉ 1 query đi DB' : '100 query đập vào DB cùng lúc'}. Ba lớp phòng thủ: lock
            single-flight, làm mới sớm, TTL có jitter. Thử đổi <b>Eviction policy</b> và bật/tắt <b>Chống stampede</b> trong Inputs.
          </p>
        </>
      ),
      log: log.ok(`hits=${s.st.hits} misses=${s.st.misses} evicted=${s.st.evicted} expired=${s.st.expired} db_queries=${s.st.dbq}`),
    },
    () => {
      s.hl = [];
      s.pkt = null;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const LINKS = {
  AR: { from: [250, 120] as [number, number], to: [440, 120] as [number, number] },
  AD: { from: [250, 220] as [number, number], to: [440, 455] as [number, number] },
};

const MARK_COLOR: Record<string, string> = {
  new: 'var(--c-app)',
  hit: 'var(--c-ok)',
  evict: 'var(--c-danger)',
  exp: 'var(--c-kernel)',
  lock: 'var(--c-dns)',
  oom: 'var(--c-danger)',
};

function fmtAgo(sec: number) {
  const d = Math.max(0, Math.round(sec));
  return d === 0 ? 'vừa xong' : `${d}s trước`;
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const p = s.pkt;
  const used = s.keys.filter((k) => k.mark !== 'evict' && k.mark !== 'oom' && k.mark !== 'exp').length;
  const full = used >= s.max;
  const rows = s.keys.map((k) => {
    const c = k.mark ? MARK_COLOR[k.mark] : undefined;
    const strike = k.mark === 'evict' || k.mark === 'exp' || k.mark === 'oom';
    const st = { color: c, textDecoration: strike ? 'line-through' : undefined, fontWeight: k.mark ? 700 : undefined };
    const ttl =
      k.mark === 'oom'
        ? 'OOM'
        : k.mark === 'evict'
          ? 'evicted'
          : k.exp == null
            ? '∞'
            : k.exp - s.t <= 0
              ? 'hết hạn'
              : `${Math.ceil(k.exp - s.t)}s`;
    return [
      <span style={st}>{k.k}</span>,
      <span style={{ color: strike ? 'var(--muted)' : undefined }}>{k.v}</span>,
      <span style={{ color: k.mark === 'exp' || k.mark === 'evict' || k.mark === 'oom' ? c : undefined }}>{ttl}</span>,
      k.mark === 'oom' ? '' : fmtAgo(s.t - k.last),
      k.mark === 'oom' ? '' : String(k.freq),
    ];
  });
  const hlRows = s.keys.map((k, i) => (k.mark === 'hit' || k.mark === 'new' || k.mark === 'lock' ? i : -1)).filter((i) => i >= 0);

  // Lưới chấm người dùng
  const dots: Tone[] = [];
  (s.users ?? []).forEach((g) => {
    for (let i = 0; i < g.n; i++) dots.push(g.tone);
  });

  const mid = (l: 'AR' | 'AD'): [number, number] => {
    const { from, to } = LINKS[l];
    return [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
  };

  return (
    <Stage label="Redis: TTL, eviction và cache stampede">
      <Label x={20} y={30} size={16} weight={700}>
        Redis · 1 thread · dữ liệu trong RAM
      </Label>
      <Label x={20} y={50} size={12} tone="muted" mono>
        t={s.t.toFixed(s.t % 1 ? 2 : 0)}s · hit {s.st.hits} · miss {s.st.misses} · evict {s.st.evicted} · DB {s.st.dbq}
      </Label>

      <Wire from={LINKS.AR.from} to={LINKS.AR.to} tone="kernel" arrow="both" active={p?.link === 'AR'} dashed={p?.link !== 'AR'} />
      <Wire from={LINKS.AD.from} to={LINKS.AD.to} tone="hw" arrow="both" active={p?.link === 'AD'} dashed={p?.link !== 'AD'} />

      {/* App */}
      <Box x={20} y={60} w={230} h={190} title="API server" sub="getFeed() · getProduct()" tone="app" active={s.hl.includes('app')}>
        <Pill x={12} y={52} text={s.app.status} tone={s.app.tone} solid={s.app.tone !== 'muted'} />
        <text x={12} y={110} className="label" fontSize={14}>
          {s.app.line1}
        </text>
        <text x={12} y={134} className="label" fontSize={14} style={{ fill: 'var(--muted)' }}>
          {s.app.line2}
        </text>
      </Box>

      {/* Người dùng / biểu đồ jitter */}
      {!s.jitter ? (
        <Box
          x={20}
          y={270}
          w={230}
          h={255}
          title="100 người dùng"
          sub={s.users ? s.usersNote : '(chưa dùng tới)'}
          tone="app"
          dim={!s.users}
          active={s.hl.includes('users')}
        >
          {Array.from({ length: 100 }).map((_, i) => {
            const t = dots[i] ?? 'muted';
            return (
              <circle
                key={i}
                cx={25 + (i % 10) * 20}
                cy={70 + Math.floor(i / 10) * 17}
                r={5.5}
                className={`tone-${t}`}
                style={{ fill: t === 'muted' ? 'var(--tone-bg)' : 'var(--tone)', stroke: 'var(--tone)', strokeWidth: 1.2, transition: 'fill .3s' }}
              />
            );
          })}
        </Box>
      ) : (
        <JitterChart />
      )}

      {/* Redis */}
      <Box x={440} y={60} w={500} h={330} title="Redis" sub="main thread · event loop" tone="kernel" active={s.hl.includes('redis')}>
        <Pill x={500 - 12 - (`maxmemory-policy ${s.policy}`.length * 6.7 + 14)} y={8} text={`maxmemory-policy ${s.policy}`} tone="kernel" />
        <text x={332} y={49} className="label" fontSize={13} textAnchor="end">
          RAM {used}/{s.max}
        </text>
        <rect x={340} y={38} width={148} height={13} rx={4} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
        <rect
          x={340}
          y={38}
          width={(148 * Math.min(used, s.max)) / s.max}
          height={13}
          rx={4}
          style={{ fill: full ? 'var(--c-danger)' : 'var(--c-kernel)', opacity: 0.75, transition: 'width .4s' }}
        />
      </Box>
      <Slots x={456} y={136} items={s.queue} capacity={3} slotW={150} slotH={28} tone="kernel" label="hàng đợi lệnh → chạy lần lượt" />
      <Label x={456} y={190} size={12} mono tone={s.runTone}>
        ▶ {s.running}
      </Label>
      <Html x={456} y={200} w={470} h={180}>
        <MiniTable tone="kernel" head={['key', 'value', 'TTL', 'lần cuối', 'đếm']} rows={rows} highlight={hlRows} empty="(chưa có key)" />
      </Html>

      {/* DB */}
      <Box x={440} y={405} w={500} h={122} title="PostgreSQL" sub="pool 20 kết nối · FEED_SQL ~120 ms" tone="hw" active={s.hl.includes('db')}>
        {Array.from({ length: 20 }).map((_, i) => (
          <rect
            key={i}
            x={12 + i * 14}
            y={56}
            width={11}
            height={22}
            rx={2}
            className={i < s.db.active ? (s.db.wait > 0 ? 'tone-danger' : 'tone-hw') : 'tone-muted'}
            style={{ fill: i < s.db.active ? 'var(--tone)' : 'none', stroke: 'var(--tone)', strokeWidth: 1 }}
          />
        ))}
        <text x={12} y={104} className="label mono" fontSize={12}>
          đang chạy {s.db.active}/20 · chờ pool {s.db.wait}
        </text>
        <text x={488} y={104} className={`label mono tone-${s.db.p99 > 500 ? 'danger' : 'muted'} tone-text`} fontSize={12} textAnchor="end">
          p99 {s.db.p99} ms
        </text>
        {s.db.wait > 0 && <Pill x={310} y={57} text={`+${s.db.wait} request chờ`} tone="danger" solid />}
      </Box>

      {p && <Packet key={p.key} x={mid(p.link)[0]} y={mid(p.link)[1]} layers={[{ text: p.text, tone: p.tone }]} />}
    </Stage>
  );
}

function JitterChart() {
  const secs = Array.from({ length: 13 }, (_, i) => 54 + i);
  const spread = [70, 78, 74, 81, 79, 76, 83, 77, 80, 75, 78, 72, 77];
  const H = 56;
  const bar = (v: number) => Math.max(2, (v / 1000) * H);
  return (
    <g className="box tone-app fit-box" transform="translate(20,270)">
      <rect className="fit-frame" width={230} height={255} rx={10} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.6 }} />
      <text x={12} y={21} className="box-title">
        Số key hết hạn mỗi giây
      </text>
      <text x={12} y={38} className="box-sub">
        1000 key nạp cùng lúc
      </text>
      <text x={12} y={60} className="label mono" fontSize={11}>
        EX 60
      </text>
      {secs.map((t, i) => {
        const v = t === 60 ? 1000 : 0;
        return (
          <rect
            key={`a${t}`}
            x={14 + i * 16}
            y={128 - bar(v)}
            width={12}
            height={bar(v)}
            className={v ? 'tone-danger' : 'tone-muted'}
            style={{ fill: 'var(--tone)', opacity: v ? 0.9 : 0.35 }}
          />
        );
      })}
      <text x={128} y={90} className="label tone-danger tone-text" fontSize={12.5}>
        1000 miss/giây
      </text>
      <line x1={12} y1={129} x2={218} y2={129} style={{ stroke: 'var(--line-2)' }} />
      <text x={12} y={158} className="label mono" fontSize={11}>
        EX 60 ± 10%
      </text>
      {secs.map((t, i) => (
        <rect
          key={`b${t}`}
          x={14 + i * 16}
          y={226 - bar(spread[i]) * 3}
          width={12}
          height={bar(spread[i]) * 3}
          className="tone-ok"
          style={{ fill: 'var(--tone)', opacity: 0.85 }}
        />
      ))}
      <text x={128} y={186} className="label tone-ok tone-text" fontSize={12.5}>
        ~80 miss/giây
      </text>
      <line x1={12} y1={227} x2={218} y2={227} style={{ stroke: 'var(--line-2)' }} />
      <text x={12} y={244} className="label mono" fontSize={10.5} style={{ fill: 'var(--muted)' }}>
        giây 54 … 60 … 66
      </text>
    </g>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao Redis nhanh, và vì sao điều đó có giá</h2>
      <p>
        Redis phục vụ dữ liệu chủ yếu từ RAM; lệnh thông thường được thực thi trên <b>main thread</b>, trong khi I/O, persistence và giải phóng bộ nhớ có thể dùng thread nền. Cache hit không cần đọc đĩa, nhưng vẫn có chi phí hệ điều hành và mạng. Throughput và latency phải đo theo lệnh, kích thước dữ liệu, phiên bản và tải. Cái giá:
      </p>
      <ul>
        <li>
          <b>RAM có hạn</b>: phải chọn TTL và chính sách đuổi key (eviction) hợp lý.
        </li>
        <li>
          <b>Một lệnh chậm chặn tất cả</b>: <code>KEYS *</code>, <code>SMEMBERS</code> trên set triệu phần tử, <code>DEL</code> key khổng lồ, Lua
          script chạy lâu. Dùng <code>SCAN</code>, <code>UNLINK</code>, chia nhỏ dữ liệu.
        </li>
        <li>
          <b>Muốn dùng nhiều core</b> thì chạy nhiều instance (Redis Cluster chia 16384 slot), không phải thêm thread.
        </li>
      </ul>

      <h2>TTL hoạt động thế nào</h2>
      <p>
        <code>SET k v EX 60</code> (hoặc <code>EXPIRE k 60</code>) lưu thời điểm hết hạn. Key quá hạn bị xoá theo hai đường: <b>lazy</b> khi có
        lệnh chạm vào, và <b>active</b> khi chu kỳ nền (<code>hz</code>) lấy mẫu ngẫu nhiên các key có TTL. Client không bao giờ đọc được key quá
        hạn, nhưng RAM có thể chưa được trả ngay. Lưu ý: <code>SET</code> lại một key mà không có <code>EX</code> sẽ <b>xoá TTL cũ</b>, key thành
        bất tử (dùng <code>KEEPTTL</code> nếu muốn giữ).
      </p>

      <h2>Eviction policy: so sánh</h2>
      <table>
        <thead>
          <tr>
            <th>Policy</th>
            <th>Đuổi key nào</th>
            <th>Hợp với</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>noeviction (mặc định)</td>
            <td>Không đuổi, lệnh ghi lỗi OOM</td>
            <td>Redis làm kho chính: queue, session, rate limit</td>
          </tr>
          <tr>
            <td>allkeys-lru</td>
            <td>Lâu không được dùng nhất, trong mọi key</td>
            <td>Cache chung, truy cập có tính "gần đây"</td>
          </tr>
          <tr>
            <td>allkeys-lfu</td>
            <td>Ít được dùng nhất (bộ đếm có giảm dần)</td>
            <td>Cache có key nóng ổn định, có job quét một lượt</td>
          </tr>
          <tr>
            <td>volatile-lru / volatile-lfu</td>
            <td>Như trên nhưng chỉ trong các key có TTL</td>
            <td>Redis vừa làm cache (có TTL) vừa lưu dữ liệu bền (không TTL)</td>
          </tr>
          <tr>
            <td>volatile-ttl</td>
            <td>Key sắp hết hạn nhất</td>
            <td>Khi TTL phản ánh độ quan trọng</td>
          </tr>
          <tr>
            <td>allkeys-random</td>
            <td>Ngẫu nhiên</td>
            <td>Truy cập đều, không có key nóng</td>
          </tr>
        </tbody>
      </table>
      <p>
        Cả LRU và LFU trong Redis đều <b>xấp xỉ</b>: lấy mẫu <code>maxmemory-samples</code> key rồi chọn ứng viên tệ nhất. Tăng lên 10 thì gần
        chính xác hơn, tốn CPU hơn. Bài <a href="#/lesson/page-replacement">Thay trang (page replacement)</a> cho thấy cùng bài toán LRU/LFU ở tầng
        hệ điều hành.
      </p>

      <h2>Cache stampede và cách chống</h2>
      <p>
        Key nóng hết hạn → mọi request đồng thời cùng miss → cùng chạy query đắt → DB quá tải, timeout, retry khuếch đại. Ba lớp phòng thủ thường
        dùng cùng nhau:
      </p>
      <ol>
        <li>
          <b>Single-flight / lock</b>: <code>SET lock:k token NX PX 5000</code>; ai lấy được thì nạp, người khác chờ ngắn rồi đọc lại hoặc trả bản
          cũ. Nhả khoá bằng Lua so sánh token. Trong một tiến trình, gộp các promise trùng key (single-flight) đã giảm 100 request xuống 1 query
          cho mỗi instance.
        </li>
        <li>
          <b>Làm mới sớm / stale-while-revalidate</b>: lưu "hạn mềm" trong value, TTL thật dài hơn; quá hạn mềm thì một request làm mới ở nền,
          những người khác vẫn đọc bản cũ.
        </li>
        <li>
          <b>Jitter TTL</b>: <code>EX = base × (0.9 … 1.1)</code> để các key nạp cùng lúc không hết hạn cùng lúc.
        </li>
      </ol>
      <p>
        Khoá Redis đơn giản ở trên chỉ dùng để <b>giảm tải</b>, không đảm bảo loại trừ tuyệt đối. Khi cần đúng đắn tuyệt đối, xem{' '}
        <a href="#/lesson/distributed-lock">Distributed lock</a> (fencing token).
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          Để mặc định <code>noeviction</code> cho Redis làm cache: RAM đầy là mọi lệnh SET lỗi, app ném exception hàng loạt.
        </li>
        <li>
          Dùng <code>volatile-*</code> nhưng quên đặt TTL: không có key nào đủ điều kiện để đuổi, kết quả giống noeviction.
        </li>
        <li>
          Không đặt <code>maxmemory</code>: Redis ăn hết RAM máy, bị OOM killer của Linux giết (xem <a href="#/lesson/virtual-memory">Bộ nhớ ảo</a>
          ).
        </li>
        <li>Cache cả job batch/báo cáo đi qua cùng instance: đẩy dữ liệu nóng ra (cache pollution).</li>
        <li>
          Gọi <code>KEYS pattern</code> trong code production để xoá cache theo prefix: chặn Redis vài giây. Dùng <code>SCAN</code> +{' '}
          <code>UNLINK</code>, hoặc đặt version vào tên key.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`redis-cli INFO memory | grep -E "used_memory_human|maxmemory_human|maxmemory_policy"
redis-cli INFO stats  | grep -E "evicted_keys|expired_keys|keyspace_hits|keyspace_misses"
redis-cli CONFIG SET maxmemory-policy allkeys-lfu
redis-cli --hotkeys          # cần policy *-lfu: tìm key nóng
redis-cli --bigkeys          # tìm key lớn (ứng viên làm chặn thread)
redis-cli SLOWLOG GET 10     # lệnh chạy chậm gần đây
redis-cli --latency          # đo độ trễ tới server`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/cache-aside">Cache-aside</a> (đọc/ghi cache và dữ liệu cũ), <a href="#/lesson/cdn">CDN</a> (cache ở
        biên mạng), <a href="#/lesson/event-loop">Event loop &amp; epoll</a> (vì sao một thread phục vụ được nghìn kết nối),{' '}
        <a href="#/lesson/connection-pool">Connection pool</a> (vì sao 100 query cùng lúc làm pool cạn),{' '}
        <a href="#/lesson/consistent-hashing">Consistent hashing</a> (chia key cho nhiều node).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'redis-cache',
  section: 'scale',
  order: 721,
  level: 'Middle',
  title: 'Redis: cache, TTL & eviction',
  short: 'Redis cache',
  summary: 'Redis lưu trong RAM với TTL. Khi đầy thì đuổi key theo LRU/LFU. Xem cache stampede và cách chống.',
  code: [
    { name: 'cache', lang: 'go', source: '', variants: CACHE, caption: 'Đọc feed: không bảo vệ vs single-flight lock' },
    { name: 'redis-cli.sh', lang: 'shell', source: CLI_SH, caption: 'Lệnh Redis trong bài' },
    { name: 'redis.conf', lang: 'text', source: CONF, caption: 'Cấu hình bộ nhớ & eviction' },
  ],
  inputs: [
    {
      key: 'policy',
      label: 'Eviction policy',
      type: 'select',
      options: [
        { value: 'allkeys-lru', label: 'allkeys-lru (lâu không dùng)' },
        { value: 'allkeys-lfu', label: 'allkeys-lfu (ít dùng nhất)' },
        { value: 'noeviction', label: 'noeviction (từ chối ghi)' },
      ],
      hint: 'Khi RAM chạm maxmemory thì đuổi key nào',
    },
    { key: 'protect', label: 'Chống stampede (lock + làm mới sớm)', type: 'toggle', hint: 'Tắt: 100 request cùng đập vào DB khi key nóng hết hạn' },
  ],
  defaults: { policy: 'allkeys-lru', protect: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Ứng dụng · key mới ghi' },
    { tone: 'kernel', label: 'Redis · hàng đợi lệnh' },
    { tone: 'hw', label: 'PostgreSQL · query' },
    { tone: 'ok', label: 'Cache hit' },
    { tone: 'danger', label: 'Miss · evict · quá tải' },
    { tone: 'dns', label: 'Lock' },
  ],
};

export default lesson;
