import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strategy = 'through' | 'back' | 'around';
type At = 'app-cache' | 'cache-app' | 'cache-db' | 'app-db' | 'db-cache' | 'job-db';

interface Entry {
  key: string;
  val: string;
  dirty?: boolean;
}

interface WriteRec {
  label: string;
  ms: number;
}

interface S {
  app: { status: string; tone: Tone };
  cacheUp: boolean;
  cache: Entry[];
  db: Entry[];
  writes: WriteRec[];
  dbWrites: number;
  lost: number;
  misses: number;
  reader: { text: string; tone: Tone } | null;
  pkts: { key: string; at: At; text: string; tone: Tone }[];
  hl: string[];
  verdict: { text: string; tone: Tone } | null;
}

const CACHE: CodeFile['variants'] = {
  go: {
    file: 'cache.go',
    source: `// cache.go: lớp cache đứng trước DB (rút gọn), go-redis
// --- write-through: ghi đồng bộ cả DB và cache rồi mới trả lời
func WriteThrough(ctx context.Context, key, val string) error { «through»
	if err := dbUpdate(ctx, key, val); err != nil { // DB trước: DB lỗi thì cache không bẩn «through»
		return err
	}
	return rdb.Set(ctx, key, val, 0).Err() // độ trễ = DB + cache «through»
}

// --- write-back (write-behind): ghi cache, trả lời ngay, DB ghi sau
func WriteBack(ctx context.Context, key, val string) error { «back»
	if err := rdb.Set(ctx, key, val, 0).Err(); err != nil { «back»
		return err
	}
	dirty.Store(key, struct{}{}) // nhớ: DB chưa có bản này; độ trễ = chỉ cache «back»
	return nil
}

func flushLoop(ctx context.Context) { // flush định kỳ, gộp nhiều lần ghi «flush»
	for range time.Tick(5 * time.Second) { // cache sập trước khi flush → mất «flush,crash»
		dirty.Range(func(k, _ any) bool { «flush»
			dirty.Delete(k)
			val, _ := rdb.Get(ctx, k.(string)).Result()
			dbUpdate(ctx, k.(string), val) «flush»
			return true
		})
	}
}

// --- write-around: chỉ ghi DB, xoá bản cũ trong cache
func WriteAround(ctx context.Context, key, val string) error { «around»
	if err := dbUpdate(ctx, key, val); err != nil { «around»
		return err
	}
	return rdb.Del(ctx, key).Err() // lần đọc sau sẽ miss rồi nạp lại «around»
}

// đọc: chung cho cả ba
func Read(ctx context.Context, key string) (string, error) { «read»
	if hit, err := rdb.Get(ctx, key).Result(); err == nil { «get»
		return hit, nil «hit»
	}
	val, err := dbSelect(ctx, key) // miss: đọc DB rồi nạp cache «miss»
	if err != nil {
		return "", err
	}
	rdb.Set(ctx, key, val, 300*time.Second) «miss»
	return val, nil «miss»
}
`,
  },
  node: {
    file: 'cache.ts',
    source: `// cache.ts: lớp cache đứng trước DB (rút gọn), ioredis + pg
const dirty = new Set<string>();

// --- write-through: ghi đồng bộ cả DB và cache rồi mới trả lời
export async function writeThrough(key: string, val: string) { «through»
  await dbUpdate(key, val); // DB trước: DB lỗi thì cache không bẩn «through»
  await redis.set(key, val); «through»
  return "OK"; // độ trễ = DB + cache «through»
}

// --- write-back (write-behind): ghi cache, trả lời ngay, DB ghi sau
export async function writeBack(key: string, val: string) { «back»
  await redis.set(key, val); «back»
  dirty.add(key); // nhớ: DB chưa có bản này «back»
  return "OK"; // độ trễ = chỉ cache «back»
}
setInterval(async () => { // flush định kỳ, gộp nhiều lần ghi «flush»
  const keys = [...dirty]; dirty.clear(); «flush»
  for (const k of keys) await dbUpdate(k, (await redis.get(k))!); «flush»
}, 5000); // cache sập trước khi flush → mất «crash»

// --- write-around: chỉ ghi DB, xoá bản cũ trong cache
export async function writeAround(key: string, val: string) { «around»
  await dbUpdate(key, val); «around»
  await redis.del(key); // lần đọc sau sẽ miss rồi nạp lại «around»
  return "OK";
}

// đọc: chung cho cả ba
export async function read(key: string) { «read»
  const hit = await redis.get(key); «get»
  if (hit !== null) return hit; «hit»
  const val = await dbSelect(key); // miss: đọc DB rồi nạp cache «miss»
  await redis.set(key, val, "EX", 300); «miss»
  return val; «miss»
}
`,
  },
  java: {
    file: 'CacheLayer.java',
    source: `// CacheLayer.java: lớp cache đứng trước DB (rút gọn), Spring Data Redis
@Service
@RequiredArgsConstructor
class CacheLayer {
  private final StringRedisTemplate redis;
  private final KvRepository db;
  private final Set<String> dirty = ConcurrentHashMap.newKeySet();

  // --- write-through: ghi đồng bộ cả DB và cache rồi mới trả lời
  String writeThrough(String key, String val) { «through»
    db.update(key, val); // DB trước: DB lỗi thì cache không bẩn «through»
    redis.opsForValue().set(key, val); «through»
    return "OK"; // độ trễ = DB + cache «through»
  }

  // --- write-back (write-behind): ghi cache, trả lời ngay, DB ghi sau
  String writeBack(String key, String val) { «back»
    redis.opsForValue().set(key, val); «back»
    dirty.add(key); // nhớ: DB chưa có bản này «back»
    return "OK"; // độ trễ = chỉ cache «back»
  }

  @Scheduled(fixedRate = 5000) // flush định kỳ; cache sập trước khi flush → mất «flush,crash»
  void flush() { «flush»
    for (String k : List.copyOf(dirty)) { dirty.remove(k); db.update(k, redis.opsForValue().get(k)); } «flush»
  }

  // --- write-around: chỉ ghi DB, xoá bản cũ trong cache
  String writeAround(String key, String val) { «around»
    db.update(key, val); «around»
    redis.delete(key); // lần đọc sau sẽ miss rồi nạp lại «around»
    return "OK";
  }

  // đọc: chung cho cả ba
  String read(String key) { «read»
    String hit = redis.opsForValue().get(key); «get»
    if (hit != null) return hit; «hit»
    String val = db.select(key); // miss: đọc DB rồi nạp cache «miss»
    redis.opsForValue().set(key, val, Duration.ofSeconds(300)); «miss»
    return val; «miss»
  }
}
`,
  },
  csharp: {
    file: 'CacheLayer.cs',
    source: `// CacheLayer.cs: lớp cache đứng trước DB (rút gọn), StackExchange.Redis
public class CacheLayer(IDatabase redis, KvRepository db) : BackgroundService
{
    readonly ConcurrentDictionary<string, byte> dirty = new();

    // --- write-through: ghi đồng bộ cả DB và cache rồi mới trả lời
    public async Task<string> WriteThrough(string key, string val) «through»
    {
        await db.UpdateAsync(key, val); // DB trước: DB lỗi thì cache không bẩn «through»
        await redis.StringSetAsync(key, val); «through»
        return "OK"; // độ trễ = DB + cache «through»
    }

    // --- write-back (write-behind): ghi cache, trả lời ngay, DB ghi sau
    public async Task<string> WriteBack(string key, string val) «back»
    {
        await redis.StringSetAsync(key, val); «back»
        dirty[key] = 1; // nhớ: DB chưa có bản này «back»
        return "OK"; // độ trễ = chỉ cache «back»
    }

    protected override async Task ExecuteAsync(CancellationToken ct) // flush định kỳ, gộp nhiều lần ghi «flush»
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(5)); // cache sập trước khi flush → mất «crash»
        while (await timer.WaitForNextTickAsync(ct)) «flush»
            foreach (var k in dirty.Keys) «flush»
                if (dirty.TryRemove(k, out _)) await db.UpdateAsync(k, (await redis.StringGetAsync(k)).ToString()); «flush»
    }

    // --- write-around: chỉ ghi DB, xoá bản cũ trong cache
    public async Task<string> WriteAround(string key, string val) «around»
    {
        await db.UpdateAsync(key, val); «around»
        await redis.KeyDeleteAsync(key); // lần đọc sau sẽ miss rồi nạp lại «around»
        return "OK";
    }

    // đọc: chung cho cả ba
    public async Task<string> Read(string key) «read»
    {
        var hit = await redis.StringGetAsync(key); «get»
        if (hit.HasValue) return hit.ToString(); «hit»
        var val = await db.SelectAsync(key); // miss: đọc DB rồi nạp cache «miss»
        await redis.StringSetAsync(key, val, TimeSpan.FromSeconds(300)); «miss»
        return val; «miss»
    }
}
`,
  },
  rust: {
    file: 'cache.rs',
    source: `// cache.rs: lớp cache đứng trước DB (rút gọn), redis-rs + sqlx
// --- write-through: ghi đồng bộ cả DB và cache rồi mới trả lời
async fn write_through(c: &mut Ctx, key: &str, val: &str) -> anyhow::Result<&'static str> { «through»
    db_update(&c.db, key, val).await?; // DB trước: DB lỗi thì cache không bẩn «through»
    let _: () = c.rdb.set(key, val).await?; «through»
    Ok("OK") // độ trễ = DB + cache «through»
}

// --- write-back (write-behind): ghi cache, trả lời ngay, DB ghi sau
async fn write_back(c: &mut Ctx, key: &str, val: &str) -> anyhow::Result<&'static str> { «back»
    let _: () = c.rdb.set(key, val).await?; «back»
    c.dirty.lock().unwrap().insert(key.to_string()); // nhớ: DB chưa có bản này «back»
    Ok("OK") // độ trễ = chỉ cache «back»
}

async fn flush_loop(mut c: Ctx) -> anyhow::Result<()> { // flush định kỳ, gộp nhiều lần ghi «flush»
    let mut tick = tokio::time::interval(Duration::from_secs(5)); // cache sập trước khi flush → mất «crash»
    loop {
        tick.tick().await;
        let keys = std::mem::take(&mut *c.dirty.lock().unwrap()); «flush»
        for k in keys { let v: String = c.rdb.get(&k).await?; db_update(&c.db, &k, &v).await?; } «flush»
    }
}

// --- write-around: chỉ ghi DB, xoá bản cũ trong cache
async fn write_around(c: &mut Ctx, key: &str, val: &str) -> anyhow::Result<&'static str> { «around»
    db_update(&c.db, key, val).await?; «around»
    let _: () = c.rdb.del(key).await?; // lần đọc sau sẽ miss rồi nạp lại «around»
    Ok("OK")
}

// đọc: chung cho cả ba
async fn read(c: &mut Ctx, key: &str) -> anyhow::Result<String> { «read»
    let hit: Option<String> = c.rdb.get(key).await?; «get»
    if let Some(v) = hit { return Ok(v); } «hit»
    let val = db_select(&c.db, key).await?; // miss: đọc DB rồi nạp cache «miss»
    let _: () = c.rdb.set_ex(key, &val, 300).await?; «miss»
    Ok(val) «miss»
}
`,
  },
};

const NAME: Record<Strategy, string> = { through: 'Write-through', back: 'Write-back (write-behind)', around: 'Write-around' };
const DB_MS = 8;
const CACHE_MS = 1;

function build(inputs: Record<string, unknown>) {
  const st = (['through', 'back', 'around'].includes(String(inputs.strategy)) ? String(inputs.strategy) : 'through') as Strategy;
  const crash = inputs.crash !== false;
  const W = st === 'through' ? 'cache:@through' : st === 'back' ? 'cache:@back' : 'cache:@around';
  const ackMs = st === 'back' ? CACHE_MS : DB_MS + CACHE_MS;

  const r = recorder<S>({
    app: { status: 'rảnh', tone: 'muted' },
    cacheUp: true,
    cache: [
      { key: 'product:7', val: '100' },
      { key: 'product:9', val: '50' },
    ],
    db: [
      { key: 'product:7', val: '100' },
      { key: 'product:9', val: '50' },
    ],
    writes: [],
    dbWrites: 0,
    lost: 0,
    misses: 0,
    reader: null,
    pkts: [],
    hl: [],
    verdict: null,
  });
  const s = r.state;
  const setC = (key: string, val: string, dirty = false) => {
    const e = s.cache.find((x) => x.key === key);
    if (e) {
      e.val = val;
      e.dirty = dirty;
    } else s.cache.push({ key, val, dirty });
  };
  const delC = (key: string) => {
    s.cache = s.cache.filter((x) => x.key !== key);
  };
  const setD = (key: string, val: string) => {
    const e = s.db.find((x) => x.key === key);
    if (e) e.val = val;
    s.dbWrites += 1;
  };
  const getC = (key: string) => s.cache.find((x) => x.key === key)?.val;
  const getD = (key: string) => s.db.find((x) => x.key === key)?.val ?? '?';

  /** Một lần ghi theo chiến lược đang chọn. */
  const write = (label: string, key: string, val: string, title: string, note: ReactNode) => {
    r.step(
      {
        title,
        note,
        code: W,
        log:
          st === 'back'
            ? log.app(`${label}: SET ${key}=${val} (dirty) → OK ${ackMs} ms`)
            : st === 'through'
              ? log.app(`${label}: UPDATE DB, SET cache ${key}=${val} → OK ${ackMs} ms`)
              : log.app(`${label}: UPDATE DB ${key}=${val}, DEL cache → OK ${ackMs} ms`),
      },
      () => {
        s.app = { status: `${label} OK · ${ackMs} ms`, tone: 'ok' };
        s.writes.push({ label, ms: ackMs });
        if (st === 'through') {
          setD(key, val);
          setC(key, val);
          s.pkts = [
            { key: `${label}-a`, at: 'app-cache', text: `SET ${val}`, tone: 'app' },
            { key: `${label}-b`, at: 'cache-db', text: 'UPDATE (sync)', tone: 'hw' },
          ];
          s.hl = ['app', 'cache', 'db'];
        } else if (st === 'back') {
          setC(key, val, true);
          s.pkts = [{ key: `${label}-a`, at: 'app-cache', text: `SET ${val}`, tone: 'app' }];
          s.hl = ['app', 'cache'];
        } else {
          setD(key, val);
          delC(key);
          s.pkts = [
            { key: `${label}-a`, at: 'app-db', text: `UPDATE ${val}`, tone: 'hw' },
            { key: `${label}-b`, at: 'app-cache', text: `DEL`, tone: 'danger' },
          ];
          s.hl = ['app', 'db', 'cache'];
        }
      },
    );
  };

  /* ---------- 1. Bối cảnh ---------- */
  r.step({
    title: 'Cache đứng trước DB: ghi thế nào?',
    note: (
      <>
        <p>
          Shop có Redis đứng trước PostgreSQL để đọc giá sản phẩm nhanh. Đọc thì đã rõ (xem <a href="#/lesson/cache-aside">Cache-aside</a>). Câu
          hỏi của bài này là <b>khi ghi</b>: ghi vào đâu trước, trả lời người dùng lúc nào, và DB với cache lệch nhau bao lâu?
        </p>
        <p>
          Ba lần ghi giống nhau sẽ được chạy với chiến lược <b>{NAME[st]}</b>, rồi {crash ? <b>node cache sập</b> : 'chạy bình thường'}. Theo dõi
          bốn con số ở góc dưới: độ trễ ghi, số lệnh ghi DB, số lần ghi bị mất, số cache miss.
        </p>
      </>
    ),
    log: log.os(`strategy=${st}, crash=${crash}`),
  });

  r.step(
    {
      title: `Quy tắc của ${NAME[st]}`,
      note:
        st === 'through' ? (
          <p>
            Mỗi lần ghi đi qua <b>cả hai</b>: ghi DB (bền, ~{DB_MS} ms vì fsync), rồi ghi cache (~{CACHE_MS} ms), xong mới trả <code>OK</code>.
            Cache luôn có bản mới nhất, không bao giờ "nóng" ít hơn DB. Cái giá: mọi lần ghi chịu độ trễ của DB.
          </p>
        ) : st === 'back' ? (
          <p>
            Chỉ ghi vào cache, đánh dấu <b>dirty</b>, trả <code>OK</code> ngay (~{CACHE_MS} ms). Một tiến trình nền <b>flush</b> các key dirty
            xuống DB mỗi 5 giây, gộp nhiều lần ghi của cùng key thành một. Nhanh nhất, nhưng trong 5 giây đó dữ liệu <b>chỉ nằm trong RAM</b> của
            cache.
          </p>
        ) : (
          <p>
            Ghi thẳng xuống DB, <b>bỏ qua</b> cache (chỉ DEL key cũ để cache không giữ giá cũ). Cache chỉ được nạp khi có ai <b>đọc</b>. Hợp với
            dữ liệu ghi nhiều mà ít khi đọc lại ngay: log, lịch sử, dữ liệu import hàng loạt.
          </p>
        ),
      code: W,
      log: log.os(`${NAME[st]}: ack sau ${st === 'back' ? 'cache' : 'DB'}`),
    },
    () => {
      s.hl = ['cache', 'db'];
    },
  );

  r.step(
    {
      title: 'Ban đầu: cache ấm, khớp với DB',
      note: (
        <p>
          Redis đang giữ <code>product:7 = 100</code> và <code>product:9 = 50</code>, đúng như PostgreSQL. Mọi lượt đọc đều hit, DB gần như chỉ
          phục vụ ghi. Redis ở đây chạy kiểu cache thuần: không AOF, không replica, vì "mất thì nạp lại từ DB". Giả định đó chỉ đúng khi DB luôn
          có bản mới nhất; hãy xem chiến lược ghi có giữ được nó không.
        </p>
      ),
      code: 'cache:@read,@get,@hit,@miss',
      log: log.os('cache: 2 key, hit ratio 100%'),
    },
    () => {
      s.hl = ['cache', 'db'];
    },
  );

  write(
    'W1',
    'product:7',
    '120',
    'W1: đổi giá product:7 thành 120',
    st === 'through' ? (
      <p>
        Cache layer UPDATE PostgreSQL trước, chờ commit, rồi SET Redis. Thứ tự này có chủ ý: nếu DB lỗi thì cache không bị ghi giá mà DB không
        có. Người dùng chờ {DB_MS} + {CACHE_MS} = <b>{ackMs} ms</b>.
      </p>
    ) : st === 'back' ? (
      <p>
        SET Redis <code>product:7 = 120</code>, đánh dấu dirty, trả OK sau <b>{ackMs} ms</b>. DB vẫn là 100. Hai nơi đang <b>lệch nhau</b>, và
        nơi có giá mới chỉ là RAM.
      </p>
    ) : (
      <p>
        UPDATE PostgreSQL, rồi DEL <code>product:7</code> khỏi Redis. Trả OK sau <b>{ackMs} ms</b>. Cache giờ không có key này; DB là nơi duy
        nhất có giá mới, và đó là nơi bền.
      </p>
    ),
  );

  write(
    'W2',
    'product:7',
    '125',
    'W2: sửa lại product:7 = 125',
    st === 'back' ? (
      <p>
        Admin gõ nhầm, sửa ngay thành 125. Lại chỉ SET Redis. Key vẫn dirty: khi flush, DB chỉ cần nhận <b>một</b> lệnh UPDATE với giá cuối 125,
        bỏ qua 120. Đó là <b>gộp ghi (write coalescing)</b>, lợi thế lớn của write-back với key bị ghi liên tục (bộ đếm view, like).
      </p>
    ) : (
      <p>
        Admin gõ nhầm, sửa ngay thành 125. Lại một vòng {st === 'through' ? 'DB + cache' : 'DB + DEL'} đầy đủ, thêm một lệnh ghi DB nữa.{' '}
        {st === 'through' ? 'Mỗi lần ghi là một lần ghi DB, kể cả khi lần sau đè ngay lần trước.' : 'Cache vẫn trống key này.'}
      </p>
    ),
  );

  write(
    'W3',
    'product:9',
    '55',
    'W3: product:9 = 55',
    <p>
      Lần ghi thứ ba, key khác.{' '}
      {st === 'back'
        ? 'Giờ có hai key dirty trong Redis mà DB chưa biết.'
        : st === 'through'
          ? 'Ba lần ghi, ba lệnh ghi DB, cache và DB khớp nhau từng giây.'
          : 'Ba lần ghi, ba lệnh ghi DB, và cache mất cả hai key.'}
    </p>,
  );

  r.step(
    {
      title: `Người dùng cảm thấy: ${ackMs} ms mỗi lần ghi`,
      note: (
        <>
          <p>
            Ba lần ghi, mỗi lần {ackMs} ms.{' '}
            {st === 'back'
              ? 'Gần bằng tốc độ RAM qua mạng. Nhưng con số này đẹp vì nó chưa tính phần việc thật sự (ghi bền xuống đĩa), phần đó bị dời ra sau.'
              : 'Phần lớn là thời gian DB ghi WAL và fsync. Đó là cái giá của việc "OK nghĩa là đã lưu bền".'}
          </p>
          <p className="muted">
            Ở p99, DB còn chậm hơn nhiều (checkpoint, tranh khoá, đĩa bận). Write-through và write-around kéo cả đuôi độ trễ đó vào mỗi lần ghi;
            write-back che nó đi khỏi người dùng.
          </p>
        </>
      ),
      log: log.os(`ack latency: ${ackMs} ms × 3`),
    },
    () => {
      s.pkts = [];
      s.hl = ['metrics'];
    },
  );

  /* ---------- 2. Đọc ---------- */
  const hit9 = getC('product:9');
  r.step(
    {
      title: hit9 ? 'Khách xem product:9: cache hit' : 'Khách xem product:9: cache miss',
      note: hit9 ? (
        <p>
          Redis có <code>product:9 = {hit9}</code>, trả về trong ~{CACHE_MS} ms. {st === 'back' ? 'Đúng giá mới, dù DB vẫn là 50: người đọc qua cache thấy mọi thứ ổn.' : 'Cache và DB khớp nhau.'}
        </p>
      ) : (
        <p>
          Write-around đã DEL key, nên lần đọc đầu tiên sau khi ghi là <b>miss</b>: đọc DB ({DB_MS} ms) rồi nạp lại cache. Với dữ liệu vừa ghi
          xong đã đọc ngay (hồ sơ người dùng vừa sửa), write-around làm mỗi lần ghi kèm thêm một lần miss.
        </p>
      ),
      code: hit9 ? 'cache:@get,@hit' : 'cache:@get,@hit,@miss',
      log: hit9 ? log.ok(`GET product:9 → hit ${hit9}`) : log.warn('GET product:9 → miss → DB 55 → SET cache'),
    },
    () => {
      s.app = { status: 'GET product:9', tone: 'app' };
      if (hit9) {
        s.pkts = [{ key: 'r9', at: 'cache-app', text: `hit ${hit9}`, tone: 'ok' }];
        s.hl = ['app', 'cache'];
      } else {
        s.misses += 1;
        setC('product:9', getD('product:9'));
        s.pkts = [
          { key: 'r9', at: 'cache-app', text: 'miss', tone: 'danger' },
          { key: 'r9b', at: 'db-cache', text: 'SELECT 55', tone: 'hw' },
        ];
        s.hl = ['app', 'cache', 'db'];
      }
      s.reader = null;
    },
  );

  const db7 = getD('product:7');
  r.step(
    {
      title: 'Job báo cáo đọc thẳng DB',
      note:
        st === 'back' ? (
          <>
            <p>
              Job đối soát giá chạy SQL trực tiếp trên PostgreSQL (hay một <a href="#/lesson/replication">replica</a>, hay pipeline{' '}
              <a href="#/lesson/cdc">CDC</a>): thấy <code>product:7 = 100</code>. Sai: giá thật đã là 125 từ mấy giây trước.
            </p>
            <p>
              Với write-back, DB <b>không còn là nguồn sự thật</b> trong khoảng chờ flush. Mọi thứ đọc DB mà không đi qua cache (báo cáo, service
              khác, backup) đều thấy dữ liệu cũ.
            </p>
          </>
        ) : (
          <p>
            Job đối soát giá chạy SQL trực tiếp trên PostgreSQL: thấy <code>product:7 = {db7}</code>, đúng. Với {NAME[st]}, DB luôn có bản mới nhất
            ngay khi người dùng nhận OK.
          </p>
        ),
      log: st === 'back' ? log.warn(`report: SELECT product:7 → ${db7} (cache: 125)`) : log.ok(`report: SELECT product:7 → ${db7}`),
    },
    () => {
      s.reader = { text: `Báo cáo đọc DB: product:7 = ${db7}`, tone: st === 'back' ? 'danger' : 'ok' };
      s.pkts = [{ key: 'job', at: 'job-db', text: 'SELECT', tone: 'hw' }];
      s.hl = ['db', 'job'];
    },
  );

  /* ---------- 3. Sự cố ---------- */
  if (crash) {
    const dirtyN = s.cache.filter((e) => e.dirty).length;
    r.step(
      {
        title: 'Node Redis sập trước lần flush',
        note: (
          <>
            <p>
              Redis bị OOM-kill (hoặc VM bị thu hồi). Cấu hình của nó là cache thuần: không AOF, không replica. Toàn bộ RAM mất.
            </p>
            {st === 'back' ? (
              <p>
                {dirtyN} key dirty (<code>product:7 = 125</code>, <code>product:9 = 55</code>) <b>chưa từng tới DB</b>. Ba lần ghi mà người dùng đã
                nhận OK giờ <b>biến mất</b>. Timer flush chạy sau đó cũng không còn gì để flush.
              </p>
            ) : (
              <p>
                Cache mất sạch, nhưng mọi lần ghi đã nằm trong DB trước khi người dùng nhận OK. <b>Không mất gì</b>: chỉ mất phần "nóng" của cache.
              </p>
            )}
          </>
        ),
        code: st === 'back' ? 'cache:@crash' : undefined,
        log: st === 'back' ? log.warn(`redis: killed, ${dirtyN} key dirty chưa flush → MẤT 3 lần ghi`) : log.warn('redis: killed, cache trống (DB đủ dữ liệu)'),
      },
      () => {
        s.cacheUp = false;
        if (st === 'back') s.lost = 3;
        s.cache = [];
        s.app = { status: 'redis: connection refused', tone: 'danger' };
        s.pkts = [];
        s.reader = null;
        s.hl = ['cache'];
      },
    );
    r.step(
      {
        title: 'Redis chạy lại, khách xem product:7',
        note:
          st === 'back' ? (
            <>
              <p>
                Cache trống, miss, đọc DB: <b>100</b>. Khách thấy giá cũ, admin thấy giá mình vừa sửa đã "tự quay lại". Không có lỗi nào trong log
                ứng dụng: lần ghi đã được xác nhận OK.
              </p>
              <p>
                Muốn dùng write-back an toàn hơn: bật persistence (AOF <code>appendfsync everysec</code>, mất tối đa ~1 s), có replica, flush
                thường xuyên hơn. Nhưng bản chất vẫn là <b>đánh đổi độ bền lấy tốc độ</b>.
              </p>
            </>
          ) : (
            <p>
              Cache trống nên lần đọc đầu là miss, đọc DB được <b>125</b>, đúng giá, rồi nạp lại cache. Cái giá của sự cố chỉ là một đợt miss tăng
              vọt và DB chịu tải đọc cao trong lúc cache "ấm" lại. Với cache lớn, đợt này có thể đủ để làm DB quá tải (xem cache stampede trong bài{' '}
              <a href="#/lesson/redis-cache">Redis cache</a>).
            </p>
          ),
        code: 'cache:@get,@hit,@miss',
        log: st === 'back' ? log.warn('GET product:7 → miss → DB 100 (giá 125 đã mất)') : log.ok(`GET product:7 → miss → DB ${db7}`),
      },
      () => {
        s.cacheUp = true;
        s.misses += 1;
        setC('product:7', getD('product:7'));
        s.app = { status: `GET product:7 = ${getD('product:7')}`, tone: st === 'back' ? 'danger' : 'ok' };
        s.pkts = [
          { key: 'r7', at: 'cache-app', text: 'miss', tone: 'danger' },
          { key: 'r7b', at: 'db-cache', text: `SELECT ${getD('product:7')}`, tone: 'hw' },
        ];
        s.verdict = st === 'back' ? { text: 'MẤT 3 LẦN GHI', tone: 'danger' } : { text: 'KHÔNG MẤT GÌ', tone: 'ok' };
        s.hl = ['app', 'cache', 'db'];
      },
    );
  } else if (st === 'back') {
    r.step(
      {
        title: 'Timer flush: 3 lần ghi → 2 lệnh UPDATE',
        note: (
          <p>
            5 giây trôi qua, tiến trình flush lấy các key dirty và ghi xuống DB: <code>product:7 = 125</code> (gộp W1, W2) và{' '}
            <code>product:9 = 55</code>. DB chỉ nhận <b>2</b> lệnh ghi cho 3 lần ghi của người dùng. Từ giờ DB và cache khớp nhau, cho tới lần ghi kế
            tiếp.
          </p>
        ),
        code: 'cache:@flush',
        log: log.ok('flush: UPDATE product:7=125, product:9=55 (2 lệnh cho 3 lần ghi)'),
      },
      () => {
        for (const e of s.cache) {
          if (e.dirty) {
            setD(e.key, e.val);
            e.dirty = false;
          }
        }
        s.reader = null;
        s.pkts = [{ key: 'flush', at: 'cache-db', text: 'flush ×2', tone: 'hw' }];
        s.verdict = { text: 'ỔN (nhờ không sập)', tone: 'kernel' };
        s.hl = ['cache', 'db'];
      },
    );
  } else {
    r.step(
      {
        title: 'Không có gì phải flush',
        note: (
          <p>
            Với {NAME[st]}, mọi lần ghi đã tới DB trước khi trả OK. Không có trạng thái "chưa lưu" nào nằm trong RAM. Bật <b>Cache sập</b> trong
            Inputs để thấy sự khác biệt rõ nhất với write-back.
          </p>
        ),
        log: log.ok('DB = nguồn sự thật, luôn đầy đủ'),
      },
      () => {
        s.reader = null;
        s.pkts = [];
        s.verdict = { text: 'NHẤT QUÁN', tone: 'ok' };
        s.hl = ['db'];
      },
    );
  }
  if (!crash) {
    const c7 = getC('product:7');
    r.step(
      {
        title: c7 ? 'Khách xem product:7: hit, đúng giá' : 'Khách xem product:7: miss rồi nạp lại',
        note: c7 ? (
          <p>
            Cache có <code>product:7 = {c7}</code>, khớp DB. Khi không có sự cố, cả ba chiến lược đều cho người dùng thấy đúng giá; khác nhau nằm ở
            độ trễ ghi, tải DB và chuyện gì xảy ra <b>khi có sự cố</b>.
          </p>
        ) : (
          <p>
            Key đã bị DEL khi ghi, nên lần đọc này miss, đọc DB được <b>{getD('product:7')}</b> và nạp lại cache. Đúng giá, nhưng tốn thêm một lượt
            DB. Bật <b>Cache sập</b> để so khi có sự cố.
          </p>
        ),
        code: c7 ? 'cache:@get,@hit' : 'cache:@get,@hit,@miss',
        log: c7 ? log.ok(`GET product:7 → hit ${c7}`) : log.warn(`GET product:7 → miss → DB ${getD('product:7')}`),
      },
      () => {
        s.app = { status: 'GET product:7', tone: 'app' };
        if (c7) s.pkts = [{ key: 'r7', at: 'cache-app', text: `hit ${c7}`, tone: 'ok' }];
        else {
          s.misses += 1;
          setC('product:7', getD('product:7'));
          s.pkts = [
            { key: 'r7', at: 'cache-app', text: 'miss', tone: 'danger' },
            { key: 'r7b', at: 'db-cache', text: `SELECT ${getD('product:7')}`, tone: 'hw' },
          ];
        }
        s.hl = ['app', 'cache'];
      },
    );
  }

  r.step(
    {
      title: 'Khi ghi nhiều: 1.000 lần tăng view của một bài',
      note: (
        <p>
          Thử hình dung key <code>views:post:42</code> bị tăng 1.000 lần trong 5 giây.{' '}
          {st === 'back' ? (
            <>
              Write-back: 1.000 lệnh INCR trong Redis, <b>1</b> lệnh UPDATE xuống DB. Mất vài lượt view khi sập là chấp nhận được. Đây là chỗ
              write-back toả sáng.
            </>
          ) : st === 'through' ? (
            <>
              Write-through: <b>1.000</b> lệnh UPDATE xuống DB, mỗi lệnh chờ fsync, cùng một dòng nên còn tranh khoá. Cache chẳng giúp gì cho tải
              ghi.
            </>
          ) : (
            <>
              Write-around: <b>1.000</b> lệnh UPDATE và 1.000 lệnh DEL. Ai đọc key này giữa chừng thì miss liên tục. Không hợp cho dữ liệu nóng bị
              ghi liên tục.
            </>
          )}
        </p>
      ),
      log: log.os(`1.000 lần ghi → ${st === 'back' ? '1' : '1.000'} lệnh ghi DB`),
    },
    () => {
      s.pkts = [];
      s.hl = st === 'back' ? ['cache'] : ['db'];
    },
  );

  r.step(
    {
      title: 'Bẫy khi tự cài đặt',
      note:
        st === 'through' ? (
          <p>
            Hai bước "UPDATE DB rồi SET cache" không nguyên tử. DB commit xong mà SET cache lỗi (timeout) thì cache giữ giá cũ tới hết TTL. Hai
            request ghi chen nhau có thể để cache giữ giá của request <b>đến trước</b>. Cách giảm rủi ro: luôn có TTL, hoặc thay SET bằng DEL (biến
            thành cache-aside), hoặc cập nhật cache từ <a href="#/lesson/cdc">CDC</a> theo đúng thứ tự commit.
          </p>
        ) : st === 'back' ? (
          <p>
            Ngoài rủi ro mất dữ liệu: flush có thể <b>lỗi</b> (DB từ chối vì ràng buộc) khi người dùng đã nhận OK từ lâu, không còn ai để báo lỗi.
            Thứ tự flush không theo thứ tự ghi, nên ràng buộc khoá ngoại giữa các bảng có thể vỡ. Và nhiều instance cache cùng flush thì phải tránh
            ghi đè lẫn nhau. Thường nên để sản phẩm có sẵn lo phần này (Hazelcast MapStore, Ehcache write-behind, Redis Gears) thay vì tự viết.
          </p>
        ) : (
          <p>
            Race cổ điển: request đọc miss, đọc DB được giá <b>cũ</b>, đúng lúc đó request ghi UPDATE DB rồi DEL cache, sau đó request đọc mới SET giá
            cũ vào cache. Cache giữ giá cũ tới hết TTL. Giảm rủi ro bằng TTL ngắn, DEL lần hai sau một khoảng trễ ngắn (delayed double delete),
            hoặc lease/version khi nạp cache.
          </p>
        ),
      code: W,
      log: log.warn('hai hệ thống, hai lệnh ghi: luôn có khe hở'),
    },
    () => {
      s.hl = [];
    },
  );

  r.step(
    {
      title: 'Bảng điểm của chiến lược này',
      note: (
        <p>
          {NAME[st]}: độ trễ ghi {ackMs} ms mỗi lần, {s.dbWrites} lệnh ghi DB cho 3 lần ghi, {s.lost} lần ghi bị mất, {s.misses} cache miss.{' '}
          {st === 'through'
            ? 'Nhất quán và bền, đổi lại ghi chậm và cache chứa cả dữ liệu ít ai đọc.'
            : st === 'back'
              ? 'Nhanh nhất và đỡ tải DB nhất, đổi lại DB cũ trong lúc chờ flush và có thể mất dữ liệu.'
              : 'Bền, không làm bẩn cache bằng dữ liệu ít đọc, đổi lại miss ngay sau khi ghi.'}
        </p>
      ),
      log: log.os(`${st}: ${ackMs} ms/ghi, ${s.dbWrites} DB writes, mất ${s.lost}, miss ${s.misses}`),
    },
    () => {
      s.hl = ['metrics'];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            <b>Write-through</b> ghi cả hai rồi mới trả lời: nhất quán, bền, chậm. <b>Write-back</b> chỉ ghi cache rồi flush sau: nhanh, gộp được ghi,
            nhưng DB cũ và có thể mất khi cache sập. <b>Write-around</b> chỉ ghi DB và xoá cache: bền, giữ cache sạch, nhưng đọc ngay sau ghi sẽ
            miss.
          </p>
          <p>
            Thử đổi <b>Chiến lược ghi</b> và bật/tắt <b>Cache sập</b> trong Inputs, so bốn con số ở góc dưới.
          </p>
        </>
      ),
      log: s.lost ? log.warn(`kết quả: mất ${s.lost} lần ghi`) : log.ok('kết quả: không mất dữ liệu'),
    },
    () => {
      s.pkts = [];
      s.hl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const PKT: Record<At, [number, number]> = {
  'app-cache': [305, 100],
  'cache-app': [305, 140],
  'cache-db': [655, 110],
  'db-cache': [655, 150],
  'app-db': [475, 262],
  'job-db': [810, 290],
};

function Metric({ x, y, label, value, tone }: { x: number; y: number; label: string; value: string; tone: Tone }) {
  return (
    <g>
      <text x={x} y={y} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
        {label}
      </text>
      <text x={x} y={y + 26} fontSize={22} fontWeight={700} className={`label tone-text tone-${tone}`}>
        {value}
      </text>
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const st = String(inputs.strategy ?? 'through') as Strategy;
  const h = (k: string) => s.hl.includes(k);
  const has = (a: At) => s.pkts.some((p) => p.at === a);
  const avg = s.writes.length ? s.writes.reduce((a, b) => a + b.ms, 0) / s.writes.length : 0;
  return (
    <Stage label="So sánh chiến lược ghi khi có cache">
      <Label x={20} y={28} size={16} weight={700}>
        {NAME[st] ?? NAME.through}
      </Label>

      {/* Dây */}
      <Wire from={[280, 110]} to={[330, 110]} tone="app" arrow="both" active={has('app-cache') || has('cache-app')} />
      <Wire from={[630, 130]} to={[680, 130]} tone="hw" arrow="both" active={has('cache-db') || has('db-cache')} />
      <Wire from={[150, 190]} to={[810, 242]} tone="hw" arrow="end" bend={90} dashed={st !== 'around'} active={has('app-db')} />
      <Wire from={[810, 330]} to={[810, 244]} tone="hw" arrow="end" active={has('job-db')} />

      <Box x={20} y={44} w={260} h={146} title="App" sub="POST /products/:id/price" tone="app" active={h('app')}>
        <Pill x={12} y={56} text={s.app.status} tone={s.app.tone} solid={s.app.tone !== 'muted'} />
        <text x={12} y={118} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
          {st === 'back' ? 'OK khi cache đã nhận' : 'OK khi DB đã commit'}
        </text>
      </Box>

      <Box x={330} y={44} w={300} h={196} title="Redis (cache)" sub="RAM · không AOF" tone="kernel" active={h('cache')} dashed={!s.cacheUp}>
        {!s.cacheUp && <Pill x={150} y={12} text="SẬP · mất RAM" tone="danger" solid />}
      </Box>
      <Html x={342} y={96} w={276} h={136}>
        <MiniTable
          tone="kernel"
          head={['key', 'giá', '']}
          rows={s.cache.map((e) => [e.key, e.val, e.dirty ? <b key="d" style={{ color: 'var(--c-danger)' }}>dirty</b> : ''])}
          empty={s.cacheUp ? '(không có key)' : '(mất sạch)'}
        />
      </Html>

      <Box x={680} y={44} w={260} h={196} title="PostgreSQL" sub="nguồn sự thật (bền)" tone="hw" active={h('db')} />
      <Html x={692} y={96} w={236} h={136}>
        <MiniTable tone="hw" head={['key', 'giá']} rows={s.db.map((e) => [e.key, e.val])} />
      </Html>

      {/* Chỉ số */}
      <Box x={20} y={300} w={470} h={220} title="Bảng điểm" tone={s.verdict?.tone ?? 'muted'} active={h('metrics')}>
        <Metric x={14} y={58} label="độ trễ ghi TB" value={s.writes.length ? `${avg.toFixed(0)} ms` : '–'} tone="app" />
        <Metric x={130} y={58} label="lệnh ghi DB" value={String(s.dbWrites)} tone="hw" />
        <Metric x={240} y={58} label="lần ghi mất" value={String(s.lost)} tone={s.lost ? 'danger' : 'ok'} />
        <Metric x={350} y={58} label="cache miss" value={String(s.misses)} tone={s.misses ? 'kernel' : 'ok'} />
        {s.writes.map((w, i) => (
          <g key={w.label} className="tone-app">
            <text x={14} y={136 + i * 22} className="mono" fontSize={11}>
              {w.label}
            </text>
            <rect x={46} y={126 + i * 22} width={Math.max(4, w.ms * 22)} height={13} rx={3} style={{ fill: 'var(--tone)', opacity: 0.8 }} />
            <text x={54 + w.ms * 22} y={136 + i * 22} className="mono" fontSize={11}>
              {w.ms} ms
            </text>
          </g>
        ))}
        {s.verdict && <Pill x={300} y={186} text={s.verdict.text} tone={s.verdict.tone} solid />}
      </Box>

      <Box x={520} y={330} w={420} h={190} title="Job báo cáo" sub="đọc thẳng DB, không qua cache" tone="net" active={h('job')}>
        <text x={12} y={70} className="label" fontSize={14}>
          {s.reader?.text ?? '(chưa chạy)'}
        </text>
        {s.reader && (
          <text x={12} y={96} fontSize={14} fontWeight={700} className={`label tone-text tone-${s.reader.tone}`}>
            {s.reader.tone === 'danger' ? '✗ cũ: cache đang là 125' : '✓ đúng giá mới nhất'}
          </text>
        )}
        <text x={12} y={150} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
          replica, CDC, backup, service khác cũng đọc DB
        </text>
      </Box>

      {s.pkts.map((p) => (
        <Packet key={p.key} x={PKT[p.at][0]} y={PKT[p.at][1]} layers={[{ text: p.text, tone: p.tone }]} />
      ))}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao phải chọn chiến lược ghi?</h2>
      <p>
        Khi có cache, mỗi dữ liệu tồn tại ở <b>hai nơi</b>. Đọc thì dễ: hỏi cache trước, miss thì hỏi DB. Ghi thì phải trả lời ba câu: ghi vào
        đâu trước, xác nhận với người dùng khi nào, và nơi còn lại được cập nhật lúc nào. Mỗi cách trả lời đổi lấy một thứ khác nhau giữa{' '}
        <b>độ trễ</b>, <b>nhất quán</b> và <b>độ bền</b>.
      </p>

      <h2>Cách hoạt động</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Write-through</th>
            <th>Write-back / write-behind</th>
            <th>Write-around</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Ghi vào</td>
            <td>DB và cache, đồng bộ</td>
            <td>Cache; DB sau (flush)</td>
            <td>Chỉ DB (xoá key cache)</td>
          </tr>
          <tr>
            <td>Trả OK khi</td>
            <td>Cả hai xong</td>
            <td>Cache xong</td>
            <td>DB xong</td>
          </tr>
          <tr>
            <td>Độ trễ ghi</td>
            <td>DB + cache</td>
            <td>Chỉ cache (nhanh nhất)</td>
            <td>DB</td>
          </tr>
          <tr>
            <td>DB có bản mới nhất?</td>
            <td>Luôn</td>
            <td>Không, trong lúc chờ flush</td>
            <td>Luôn</td>
          </tr>
          <tr>
            <td>Mất dữ liệu khi cache sập</td>
            <td>Không</td>
            <td>Có (phần chưa flush)</td>
            <td>Không</td>
          </tr>
          <tr>
            <td>Đọc ngay sau ghi</td>
            <td>Hit</td>
            <td>Hit</td>
            <td>Miss</td>
          </tr>
          <tr>
            <td>Tải ghi lên DB</td>
            <td>Mỗi lần ghi</td>
            <td>Gộp, ít hơn nhiều</td>
            <td>Mỗi lần ghi</td>
          </tr>
          <tr>
            <td>Hợp với</td>
            <td>Dữ liệu đọc nhiều ngay sau ghi, cần đúng</td>
            <td>Bộ đếm, metric, dữ liệu chấp nhận mất ít</td>
            <td>Log, lịch sử, import hàng loạt</td>
          </tr>
        </tbody>
      </table>
      <p className="muted">
        Số trong mô phỏng (DB 8 ms, Redis 1 ms) chỉ để so tương đối. Thực tế Redis cùng mạng thường dưới 1 ms, một UPDATE có fsync vài ms tới
        vài chục ms tuỳ đĩa và tải.
      </p>
      <p>
        Trong thực tế backend, <b>cache-aside + xoá key khi ghi</b> (xem <a href="#/lesson/cache-aside">Cache-aside</a>) gần như chính là
        write-around ở phía ghi, và là mặc định phổ biến nhất với Redis. Write-through và write-back "thật" thường do một lớp cache làm hộ: AWS
        DAX (write-through cho DynamoDB), Hazelcast/Ehcache với MapStore, cache trong CPU và trong page cache của hệ điều hành (write-back).
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Write-back cho dữ liệu tiền</b>: số dư, đơn hàng, tồn kho không được nằm chỉ trong RAM. Mất 5 giây đơn hàng là sự cố nghiêm trọng.
        </li>
        <li>
          <b>Quên rằng có người đọc DB trực tiếp</b>: báo cáo, replica, CDC, backup. Với write-back, tất cả đều thấy dữ liệu cũ.
        </li>
        <li>
          <b>Write-through không có TTL</b>: một lần SET cache lỗi sau khi DB commit để lại giá trị sai vĩnh viễn. Luôn có TTL làm lưới an toàn.
        </li>
        <li>
          <b>Ghi cache trước rồi mới ghi DB</b> (trong write-through): DB lỗi thì cache có dữ liệu không tồn tại trong DB.
        </li>
        <li>
          <b>Tin rằng Redis "có persistence" là đủ cho write-back</b>: RDB snapshot mấy phút một lần; AOF <code>everysec</code> vẫn mất tới ~1 s;{' '}
          <code>appendfsync always</code> an toàn hơn nhưng chậm đi rất nhiều, và replica bất đồng bộ vẫn có thể mất dữ liệu khi failover.
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          Chọn theo <b>từng loại dữ liệu</b>, không theo cả hệ thống: write-back cho bộ đếm view (INCR rồi flush mỗi phút), write-around/cache-aside
          cho hồ sơ, đơn hàng; write-through khi đọc ngay sau ghi là luồng chính.
        </li>
        <li>
          Write-back trong RAM tiến trình (gom batch rồi ghi) cũng là write-back: cần graceful shutdown để flush trước khi tắt (xem{' '}
          <a href="#/lesson/graceful-shutdown">Graceful shutdown</a>), và chấp nhận mất khi bị SIGKILL.
        </li>
        <li>
          Nếu cần cả "ghi nhanh" lẫn "không mất", thứ bạn cần thường là <b>log bền</b> (Kafka, WAL) chứ không phải cache:{' '}
          <a href="#/lesson/load-leveling">đưa vào hàng đợi</a> rồi xử lý sau, hoặc DB với group commit.
        </li>
        <li>
          Cập nhật cache từ <a href="#/lesson/cdc">CDC</a> giúp có một nguồn thay đổi. Consumer vẫn phải giữ thứ tự theo key hoặc so version, xử lý trùng và không để event cũ ghi đè cache mới.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Redis: persistence đang bật thế nào?
redis-cli CONFIG GET appendonly          # yes/no
redis-cli CONFIG GET appendfsync         # always | everysec | no
redis-cli INFO persistence               # rdb_last_save_time, aof_enabled
redis-cli INFO stats | grep keyspace     # keyspace_hits / keyspace_misses

# Đo tỉ lệ hit trước và sau khi đổi chiến lược
redis-cli INFO stats | awk -F: '/keyspace_(hits|misses)/{print $1, $2}'

# Mô phỏng sập: cache mất RAM
docker kill -s KILL redis && docker start redis`}</code>
      </pre>
      <pre>
        <code>{`// Write-back có chủ đích chấp nhận mất lượt view; không dùng cho tiền/tồn kho
await redis.incr(\`views:\${postId}\`);
setInterval(async () => {
  for await (const key of redis.scanIterator({ MATCH: "views:*" })) {
    const n = Number(await redis.getDel(key));       // lấy và xoá nguyên tử
    if (n) await db.query("UPDATE posts SET views = views + $1 WHERE id = $2", [n, key.slice(6)]);
  }
}, 60_000);   // GETDEL xong mà DB lỗi/process chết cũng mất batch; 60 s không phải giới hạn mất dữ liệu tuyệt đối`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Write-through và write-back khác nhau thế nào? Khi nào dùng cái nào?</b> Through ghi cả hai rồi mới trả lời: bền, chậm. Back trả lời sau
          khi ghi cache, flush sau: nhanh, gộp ghi, có thể mất. Back cho dữ liệu chịu mất được và ghi rất nhiều.
        </li>
        <li>
          <b>Write-around có nhược điểm gì?</b> Đọc ngay sau ghi bị miss; race đọc–ghi có thể nạp giá cũ vào cache.
        </li>
        <li>
          <b>Cache sập thì mỗi chiến lược mất gì?</b> Through và around: không mất dữ liệu, chỉ mất độ "nóng" (DB chịu tải đọc tăng vọt). Back: mất mọi
          lần ghi chưa flush.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'write-strategies',
  section: 'scale',
  order: 729,
  level: 'Middle',
  title: 'Write-through, write-back & write-around',
  short: 'Chiến lược ghi cache',
  summary: 'So sánh các cách ghi khi có cache: độ nhất quán, độ trễ ghi và rủi ro mất dữ liệu.',
  code: [{ name: 'cache', lang: 'go', source: '', variants: CACHE, caption: 'Ba cách ghi và một cách đọc' }],
  inputs: [
    {
      key: 'strategy',
      label: 'Chiến lược ghi',
      type: 'select',
      options: [
        { value: 'through', label: 'Write-through (ghi cả hai, đồng bộ)' },
        { value: 'back', label: 'Write-back (ghi cache, flush sau)' },
        { value: 'around', label: 'Write-around (ghi DB, xoá cache)' },
      ],
    },
    { key: 'crash', label: 'Cache sập trước khi flush', type: 'toggle', hint: 'Redis mất RAM sau 3 lần ghi' },
  ],
  defaults: { strategy: 'through', crash: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'App · độ trễ ghi' },
    { tone: 'kernel', label: 'Redis cache · miss' },
    { tone: 'hw', label: 'PostgreSQL · lệnh ghi DB' },
    { tone: 'net', label: 'Người đọc DB trực tiếp' },
    { tone: 'ok', label: 'Hit · nhất quán' },
    { tone: 'danger', label: 'Dirty · mất dữ liệu · DEL' },
  ],
};

export default lesson;
