import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Html, Label, MiniTable, Mover, Pill, Stage, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type DS = 'bloom' | 'hll';
type Size = 'small' | 'mid' | 'large';

interface Query {
  code: string;
  bits: string;
  res: string;
  tone: Tone;
}
interface Panel {
  title: string;
  lines: string[];
  tone: Tone;
}
interface S {
  /* Bloom */
  bits: number[];
  added: string[];
  cur: { code: string; pos: number[]; kind: 'add' | 'query' | 'del' } | null;
  /** Bit đang xét: 1 = đã bật, 0 = gặp 0. */
  zeroAt: number | null;
  /** Bit vừa được bật mới ở bước này (trước đó là 0). */
  fresh: number[];
  qs: Query[];
  /* HLL */
  regs: number[];
  hcur: { id: string; hash: number; idx: number; rho: number; old: number } | null;
  hchanged: number[];
  /* Chung */
  phase: string;
  panels: Panel[];
}

const BLOOM_M: Record<Size, number> = { small: 16, mid: 32, large: 64 };
const HLL_M: Record<Size, number> = { small: 16, mid: 64, large: 256 };
const COUPONS = ['SALE10', 'TET25', 'FREESHIP', 'VIP50', 'NOEL24', 'BLACKFRI', 'HE2025', 'APP15', 'NEWUSER', 'FLASH99'];
const ABSENT = ['GIAM50', 'SALE11', 'TET26', 'VIP51', 'XMAS', 'KM2024', 'ABC123', 'FREE100'];

/* Băm 32 bit: FNV-1a rồi trộn kiểu murmur3 fmix32. */
function fnv(s: string, seed = 2166136261) {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}
function fmix(h: number) {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}
/** k vị trí bit bằng double hashing: (h1 + i·h2) mod m. */
function bloomPos(code: string, k: number, m: number) {
  const h1 = fmix(fnv(code));
  const h2 = (fmix(fnv(code, 0x9747b28c)) | 1) >>> 0;
  return Array.from({ length: k }, (_, i) => ((h1 % m) + i * (h2 % m)) % m);
}
const pct = (x: number) => (x >= 0.1 ? `${(x * 100).toFixed(0)}%` : x >= 0.001 ? `${(x * 100).toFixed(1).replace('.', ',')}%` : `${(x * 100).toFixed(2).replace('.', ',')}%`);
const nf = (n: number) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const f2 = (x: number) => x.toFixed(2).replace('.', ',');

/* HLL */
const hllHash = (id: string) => fmix((fnv(id) ^ 0xe586a553) >>> 0);
function hllSplit(h: number, b: number) {
  const idx = h >>> (32 - b);
  const w = (h << b) >>> 0;
  const rho = w === 0 ? 32 - b + 1 : Math.clz32(w) + 1;
  return { idx, rho: Math.min(rho, 32 - b + 1) };
}
function alpha(m: number) {
  if (m === 16) return 0.673;
  if (m === 32) return 0.697;
  if (m === 64) return 0.709;
  return 0.7213 / (1 + 1.079 / m);
}
function estimate(regs: number[]) {
  const m = regs.length;
  const z = regs.reduce((a, r) => a + Math.pow(2, -r), 0);
  const raw = (alpha(m) * m * m) / z;
  const zeros = regs.filter((r) => r === 0).length;
  const lc = zeros > 0 ? m * Math.log(m / zeros) : null;
  const useLc = raw <= 2.5 * m && lc !== null;
  return { z, raw, zeros, lc, est: useLc ? (lc as number) : raw, useLc };
}
function addAll(regs: number[], ids: string[], b: number) {
  for (const id of ids) {
    const { idx, rho } = hllSplit(hllHash(id), b);
    if (rho > regs[idx]) regs[idx] = rho;
  }
}
const uid = (i: number) => `u:${1000 + i}`;

/* ---------------- Code ---------------- */

const ALGO = `# Bloom filter: m bit, k hàm băm
h1, h2 = hash(x)                       # double hashing (Kirsch–Mitzenmacher)
pos(i) = (h1 + i·h2) mod m             # i = 0..k-1
add(x):   for i in 0..k-1: bit[pos(i)] = 1
check(x): for i in 0..k-1:
            if bit[pos(i)] == 0: return KHÔNG_CÓ     # chắc chắn
          return CÓ_THỂ_CÓ                            # có thể là dương tính giả
p ≈ (1 − e^(−k·n/m))^k                 # tỉ lệ dương tính giả sau n phần tử
k_tối_ưu = (m/n)·ln2      m/n = −ln p / (ln2)²   (p = 1% → 9,6 bit/phần tử)

# HyperLogLog: m register (Redis: m = 16384, mỗi register 6 bit)
add(x):  h = hash(x)
         j = b bit đầu của h            # b = log2(m): chọn register
         ρ = số bit 0 dẫn đầu của phần còn lại + 1
         M[j] = max(M[j], ρ)
count(): Z = Σ 2^(−M[j])                # trung bình điều hoà
         E = α_m · m² / Z
         nếu E ≤ 2,5·m và còn V register = 0: E = m · ln(m/V)
merge(A, B): M[j] = max(A[j], B[j])     # PFMERGE
sai số chuẩn ≈ 1,04 / √m                # m = 16384 → 0,81%
`;

function ln(needle: string) {
  return ALGO.split('\n').findIndex((l) => l.includes(needle)) + 1;
}
const AL = (a: string, b?: string) => `algo.txt:${ln(a)}${b ? `-${ln(b)}` : ''}`;

const APP: CodeFile['variants'] = {
  go: {
    file: 'coupons.go',
    source: `// coupons.go: Bloom chặn mã giảm giá rác + HLL đếm user (go-redis v9, RedisBloom)
func setup(ctx context.Context) error { «reserve»
	// 1 triệu mã, sai 1% → ~9,6 bit/mã ≈ 1,2 MB, k = 7 «reserve»
	return rdb.BFReserve(ctx, "bf:coupons", 0.01, 1_000_000).Err() «reserve»
}
func createCoupon(ctx context.Context, code string, pct int) error { «add»
	if err := rdb.BFAdd(ctx, "bf:coupons", code).Err(); err != nil { return err } // thêm TRƯỚC khi ghi DB «add»
	_, err := db.Exec(ctx, "INSERT INTO coupons(code, pct) VALUES ($1, $2)", code, pct) «add»
	return err «add»
}
func findCoupon(ctx context.Context, code string) (*Coupon, error) { «exists»
	ok, err := rdb.BFExists(ctx, "bf:coupons", code).Result() «exists»
	if err == nil && !ok { «nope»
		return nil, ErrNotFound // chắc chắn không có: không chạm DB «nope»
	} «nope»
	return queryCoupon(ctx, code) // "có thể có" hoặc Redis lỗi: hỏi DB «maybe»
}
func trackVisit(ctx context.Context, userID string) { «pfadd»
	rdb.PFAdd(ctx, "uv:"+time.Now().Format("2006-01-02"), userID) // ≤ 12 KB/ngày «pfadd»
}
func dailyUV(ctx context.Context, day string) (int64, error) { «pfcount»
	return rdb.PFCount(ctx, "uv:"+day).Result() // sai số chuẩn 0,81% «pfcount»
}
func weeklyUV(ctx context.Context, days []string) (int64, error) { «pfmerge»
	keys := make([]string, len(days)) «pfmerge»
	for i, d := range days { keys[i] = "uv:" + d } «pfmerge»
	if err := rdb.PFMerge(ctx, "uv:week", keys...).Err(); err != nil { return 0, err } «pfmerge»
	return rdb.PFCount(ctx, "uv:week").Result() // max từng register «pfmerge»
}
`,
  },
  node: {
    file: 'coupons.ts',
    source: `// coupons.ts: Bloom chặn mã giảm giá rác + HLL đếm user (ioredis + RedisBloom, pg)
export async function setup() { «reserve»
  await redis.call("BF.RESERVE", "bf:coupons", "0.01", "1000000"); // 1 triệu mã, 1% ≈ 1,2 MB «reserve»
}
export async function createCoupon(code: string, pct: number) { «add»
  await redis.call("BF.ADD", "bf:coupons", code);                // thêm TRƯỚC khi ghi DB «add»
  await pool.query("INSERT INTO coupons(code, pct) VALUES ($1, $2)", [code, pct]); «add»
}
export async function findCoupon(code: string) { «exists»
  const ok = await redis.call("BF.EXISTS", "bf:coupons", code).catch(() => 1); // Redis lỗi: coi như "có thể" «exists»
  if (ok === 0) return null;                                     // chắc chắn không có: không chạm DB «nope»
  const { rows } = await pool.query("SELECT * FROM coupons WHERE code = $1", [code]); // có thể có «maybe»
  return rows[0] ?? null;                                         // ~1% tới đây mà không có «maybe»
}
export const trackVisit = (userId: string) => «pfadd»
  redis.pfadd(\`uv:\${new Date().toISOString().slice(0, 10)}\`, userId); // ≤ 12 KB/ngày «pfadd»
export const dailyUV = (day: string) => «pfcount»
  redis.pfcount(\`uv:\${day}\`);                                  // sai số chuẩn 0,81% «pfcount»
export async function weeklyUV(days: string[]) { «pfmerge»
  await redis.pfmerge("uv:week", ...days.map((d) => \`uv:\${d}\`)); // max từng register «pfmerge»
  return redis.pfcount("uv:week"); «pfmerge»
}
`,
  },
  java: {
    file: 'CouponService.java',
    source: `// CouponService.java: Bloom chặn mã rác + HLL đếm user (Spring Data Redis + RedisBloom)
@Service
public class CouponService {
    private final StringRedisTemplate redis; private final JdbcTemplate jdbc;
    public CouponService(StringRedisTemplate redis, JdbcTemplate jdbc) { this.redis = redis; this.jdbc = jdbc; }
    private Object bf(String cmd, String... args) { // lệnh module: gửi thô
        return redis.execute((RedisCallback<Object>) c -> c.execute(cmd, Arrays.stream(args).map(String::getBytes).toArray(byte[][]::new)));
    }
    public void setup() { bf("BF.RESERVE", "bf:coupons", "0.01", "1000000"); } // 1 triệu mã, 1% ≈ 1,2 MB «reserve»
    public void create(String code, int pct) { «add»
        bf("BF.ADD", "bf:coupons", code);                                    // thêm TRƯỚC khi ghi DB «add»
        jdbc.update("INSERT INTO coupons(code, pct) VALUES (?, ?)", code, pct); «add»
    }
    public Optional<Coupon> find(String code) { «exists»
        Object ok; try { ok = bf("BF.EXISTS", "bf:coupons", code); } catch (DataAccessException e) { ok = 1L; } «exists»
        if (Long.valueOf(0).equals(ok)) return Optional.empty();            // chắc chắn không có «nope»
        return jdbc.query("SELECT * FROM coupons WHERE code = ?", COUPON, code).stream().findFirst(); // có thể có «maybe»
    }
    public void trackVisit(String userId) { «pfadd»
        redis.opsForHyperLogLog().add("uv:" + LocalDate.now(), userId);       // ≤ 12 KB/ngày «pfadd»
    }
    public long dailyUV(LocalDate d) { return redis.opsForHyperLogLog().size("uv:" + d); } // sai số 0,81% «pfcount»
    public long weeklyUV(List<LocalDate> days) { «pfmerge»
        redis.opsForHyperLogLog().union("uv:week", days.stream().map(d -> "uv:" + d).toArray(String[]::new)); «pfmerge»
        return redis.opsForHyperLogLog().size("uv:week"); «pfmerge»
    }
}
`,
  },
  csharp: {
    file: 'CouponService.cs',
    source: `// CouponService.cs: Bloom chặn mã rác + HLL đếm user (StackExchange.Redis + RedisBloom, Dapper)
public class CouponService(IConnectionMultiplexer mux, NpgsqlDataSource pg)
{
    private readonly IDatabase r = mux.GetDatabase();

    public Task Setup() => r.ExecuteAsync("BF.RESERVE", "bf:coupons", 0.01, 1_000_000); // 1 triệu mã, 1% ≈ 1,2 MB «reserve»
    public async Task Create(string code, int pct) { «add»
        await r.ExecuteAsync("BF.ADD", "bf:coupons", code);                 // thêm TRƯỚC khi ghi DB «add»
        await using var c = await pg.OpenConnectionAsync(); «add»
        await c.ExecuteAsync("INSERT INTO coupons(code, pct) VALUES (@code, @pct)", new { code, pct }); «add»
    }
    public async Task<Coupon?> Find(string code) { «exists»
        var ok = 1;
        try { ok = (int)await r.ExecuteAsync("BF.EXISTS", "bf:coupons", code); } catch (RedisException) { } «exists»
        if (ok == 0) return null;                                            // chắc chắn không có «nope»
        await using var c = await pg.OpenConnectionAsync(); «maybe»
        return await c.QuerySingleOrDefaultAsync<Coupon>("SELECT * FROM coupons WHERE code = @code", new { code }); // có thể có «maybe»
    }
    public Task TrackVisit(string userId) => «pfadd»
        r.HyperLogLogAddAsync($"uv:{DateTime.UtcNow:yyyy-MM-dd}", userId);  // ≤ 12 KB/ngày «pfadd»
    public Task<long> DailyUV(string day) => «pfcount»
        r.HyperLogLogLengthAsync($"uv:{day}");                               // sai số chuẩn 0,81% «pfcount»
    public async Task<long> WeeklyUV(string[] days) { «pfmerge»
        await r.HyperLogLogMergeAsync("uv:week", days.Select(d => (RedisKey)$"uv:{d}").ToArray()); «pfmerge»
        return await r.HyperLogLogLengthAsync("uv:week"); «pfmerge»
    }
}
`,
  },
  rust: {
    file: 'coupons.rs',
    source: `// coupons.rs: Bloom chặn mã rác + HLL đếm user (redis-rs + RedisBloom, sqlx)
pub async fn setup(r: &mut Conn) -> RedisResult<()> { «reserve»
    redis::cmd("BF.RESERVE").arg("bf:coupons").arg(0.01).arg(1_000_000).query_async(r).await // ≈ 1,2 MB «reserve»
}
pub async fn create(r: &mut Conn, db: &PgPool, code: &str, pct: i32) -> anyhow::Result<()> { «add»
    redis::cmd("BF.ADD").arg("bf:coupons").arg(code).query_async::<bool>(r).await?; // thêm TRƯỚC khi ghi DB «add»
    sqlx::query("INSERT INTO coupons(code, pct) VALUES ($1, $2)").bind(code).bind(pct).execute(db).await?; «add»
    Ok(())
}
pub async fn find(r: &mut Conn, db: &PgPool, code: &str) -> sqlx::Result<Option<Coupon>> { «exists»
    let ok: bool = redis::cmd("BF.EXISTS").arg("bf:coupons").arg(code).query_async(r).await.unwrap_or(true); «exists»
    if !ok { return Ok(None); } // chắc chắn không có: không chạm DB «nope»
    sqlx::query_as("SELECT * FROM coupons WHERE code = $1").bind(code).fetch_optional(db).await // có thể có «maybe»
}
pub async fn track_visit(r: &mut Conn, user_id: &str) -> RedisResult<()> { «pfadd»
    let key = format!("uv:{}", chrono::Utc::now().format("%Y-%m-%d")); «pfadd»
    r.pfadd(key, user_id).await // ≤ 12 KB/ngày «pfadd»
}
pub async fn daily_uv(r: &mut Conn, day: &str) -> RedisResult<u64> { «pfcount»
    r.pfcount(format!("uv:{day}")).await // sai số chuẩn 0,81% «pfcount»
}
pub async fn weekly_uv(r: &mut Conn, days: &[&str]) -> RedisResult<u64> { «pfmerge»
    let keys: Vec<String> = days.iter().map(|d| format!("uv:{d}")).collect(); «pfmerge»
    let _: () = r.pfmerge("uv:week", keys).await?; «pfmerge»
    r.pfcount("uv:week").await «pfmerge»
}
`,
  },
};

/* ---------------- Build ---------------- */

function sizeOf(inputs: Record<string, unknown>): Size {
  const v = String(inputs.size);
  return v === 'small' || v === 'large' ? v : 'mid';
}

function build(inputs: Record<string, unknown>) {
  const ds: DS = String(inputs.ds) === 'hll' ? 'hll' : 'bloom';
  const size = sizeOf(inputs);
  const k = Math.max(1, Math.min(4, Math.round(Number(inputs.k ?? 3)) || 3));
  const n = Math.max(4, Math.min(10, Math.round(Number(inputs.n ?? 6)) || 6));
  return ds === 'bloom' ? buildBloom(BLOOM_M[size], k, n) : buildHll(HLL_M[size], n);
}

function buildBloom(m: number, k: number, n: number) {
  const r = recorder<S>({
    bits: Array(m).fill(0),
    added: [],
    cur: null,
    zeroAt: null,
    fresh: [],
    qs: [],
    regs: [],
    hcur: null,
    hchanged: [],
    phase: 'bài toán',
    panels: [],
  });
  const s = r.state;
  const items = COUPONS.slice(0, n);
  const pos = (c: string) => bloomPos(c, k, m);
  const allTxt = k === 1 ? 'bit duy nhất là 1' : `cả ${k} bit đều 1`;
  const fpTheory = (nn: number) => Math.pow(1 - Math.exp((-k * nn) / m), k);
  const kOpt = (m / n) * Math.LN2;

  r.step({
    title: 'Cache penetration: bot dò mã giảm giá không tồn tại',
    note: (
      <>
        <p>
          Trang thanh toán có ô nhập mã giảm giá. Một bot thử 5.000 mã ngẫu nhiên mỗi giây. Mã nào cũng không có trong cache (cache chỉ chứa mã
          thật), nên cả 5.000 truy vấn/giây xuyên xuống PostgreSQL. Mỗi truy vấn chỉ 1–2 ms, nhưng cộng lại là 5–10 lõi CPU của DB chỉ để trả lời
          "không có".
        </p>
        <p>
          Cache cả kết quả rỗng (xem <a href="#/lesson/cache-aside">cache-aside</a>) không cứu được, vì mỗi mã rác chỉ được thử một lần. Cần một
          cấu trúc nhỏ, nằm trong RAM, trả lời được câu "mã này <b>chắc chắn không có</b>" mà không cần lưu hết các mã: Bloom filter.
        </p>
      </>
    ),
    code: 'app:@exists,@maybe',
    log: [log.warn('pg: 5.000 SELECT/s "WHERE code = $1" → 0 rows'), log.warn('pg: CPU 78%')],
  });

  r.step(
    {
      title: `Bloom filter: ${m} bit toàn 0 và k = ${k} hàm băm`,
      note: (
        <>
          <p>
            Bloom filter chỉ là một mảng <b>m = {m} bit</b>, ban đầu toàn 0, cộng <b>k = {k}</b> hàm băm. Mỗi hàm băm biến một mã thành một vị
            trí trong mảng. Không lưu bản thân mã, nên dù mã dài 8 hay 80 ký tự, mỗi phần tử chỉ tốn vài bit.
          </p>
          <p>
            Thư viện thật không chạy k hàm băm khác nhau: băm một lần ra h1, h2 rồi lấy vị trí thứ i = (h1 + i·h2) mod m (double hashing).
            Chất lượng gần như k hàm độc lập mà rẻ hơn nhiều.
          </p>
        </>
      ),
      code: AL('# Bloom filter', 'pos(i) = (h1'),
      log: log.os(`BF: m=${m} bit, k=${k}`),
    },
    (st) => {
      st.phase = 'thêm mã';
    },
  );

  items.forEach((code, idx) => {
    const p = pos(code);
    const before = [...s.bits];
    const newly = [...new Set(p)].filter((b) => before[b] === 0);
    const reused = [...new Set(p)].filter((b) => before[b] === 1);
    const ones = new Set([...before.flatMap((v, i) => (v ? [i] : [])), ...p]).size;
    r.step(
      {
        title: `BF.ADD ${code} → bật bit ${p.join(', ')}`,
        note: (
          <>
            <p>
              Băm <b>{code}</b> ra {k} vị trí: {p.join(', ')}. Bật cả {k} bit lên 1.{' '}
              {reused.length > 0
                ? `Bit ${reused.join(', ')} đã là 1 từ mã trước: hai mã dùng chung bit, đó là mầm của dương tính giả.`
                : 'Cả các bit này đều đang là 0.'}
              {new Set(p).size < p.length ? ' Hai hàm băm trùng vị trí: mã này thực chất chỉ chiếm ít bit hơn k.' : ''}
            </p>
            <p className="muted">
              Sau {idx + 1} mã: {ones}/{m} bit là 1 ({pct(ones / m)}). Lý thuyết: tỉ lệ bit 1 ≈ 1 − e<sup>−kn/m</sup> ={' '}
              {pct(1 - Math.exp((-k * (idx + 1)) / m))}.
              {idx === 0 ? ' Mã thật cũng được INSERT vào DB như bình thường; filter chỉ là lớp chặn phía trước.' : ''}
            </p>
          </>
        ),
        code: idx === 0 ? 'app:@add' : AL('add(x):   for i'),
        log: log.app(`BF.ADD bf:coupons ${code} → (integer) ${newly.length > 0 ? 1 : 0}`),
      },
      (st) => {
        st.added.push(code);
        st.cur = { code, pos: p, kind: 'add' };
        st.fresh = newly;
        st.zeroAt = null;
        p.forEach((b) => (st.bits[b] = 1));
      },
    );
  });

  // Truy vấn
  const allOnes = (c: string) => pos(c).every((b) => s.bits[b] === 1);
  const present = items[Math.min(1, n - 1)];
  r.step(
    {
      title: `BF.EXISTS ${present}: ${allTxt} → "có thể có"`,
      note: (
        <>
          <p>
            Khách nhập mã thật <b>{present}</b>. Kiểm tra {k} bit {pos(present).join(', ')}: tất cả là 1. Bloom filter chỉ dám nói{' '}
            <b>"có thể có"</b>, vì các bit này cũng có thể do mã khác bật. Ứng dụng đi tiếp: hỏi cache rồi DB như cũ.
          </p>
          <p className="muted">Mã đã thêm thì luôn trả "có thể có": Bloom filter không bao giờ âm tính giả (với điều kiện mọi mã đều đã được BF.ADD).</p>
        </>
      ),
      code: 'app:@exists,@maybe',
      log: [log.app(`BF.EXISTS bf:coupons ${present} → (integer) 1`), log.os(`pg: SELECT … code='${present}' → 1 row`)],
    },
    (st) => {
      st.phase = 'kiểm tra';
      st.cur = { code: present, pos: pos(present), kind: 'query' };
      st.fresh = [];
      st.zeroAt = null;
      st.qs.push({ code: present, bits: pos(present).map((b) => `${b}:1`).join(' '), res: 'có thể → DB: có', tone: 'ok' });
    },
  );

  const cands = [...ABSENT, ...Array.from({ length: 600 }, (_, i) => `KM${String(i).padStart(3, '0')}`)];
  const no = cands.find((c) => !allOnes(c));
  if (no) {
    const p = pos(no);
    const z = p.find((b) => s.bits[b] === 0)!;
    r.step(
      {
        title: `BF.EXISTS ${no}: bit ${z} là 0 → chắc chắn không có`,
        note: (
          <>
            <p>
              Bot thử <b>{no}</b>. Vị trí {p.join(', ')}; bit <b>{z}</b> đang là 0. Nếu {no} từng được thêm thì bit này phải là 1, nên câu trả lời
              là <b>chắc chắn không có</b>. Trả 404 ngay, không chạm cache lẫn DB.
            </p>
            <p>
              Đây là toàn bộ giá trị của Bloom filter: phần lớn mã rác bị chặn ở bước này, trong RAM, khoảng 1 µs trong Redis (cộng một vòng mạng).
              Kiểm tra dừng ngay ở bit 0 đầu tiên, không cần xem hết {k} bit.
            </p>
          </>
        ),
        code: 'app:@exists,@nope',
        log: log.ok(`BF.EXISTS bf:coupons ${no} → (integer) 0   → 404, DB không bị hỏi`),
      },
      (st) => {
        st.cur = { code: no, pos: p, kind: 'query' };
        st.zeroAt = z;
        st.qs.push({ code: no, bits: p.map((b) => `${b}:${s.bits[b]}`).join(' '), res: 'chắc chắn không', tone: 'kernel' });
      },
    );
  }

  const fp = cands.find((c) => c !== no && allOnes(c));
  const tried = fp ? cands.indexOf(fp) + 1 : cands.length;
  const ones = s.bits.filter((b) => b === 1).length;
  if (fp) {
    const p = pos(fp);
    r.step(
      {
        title: `Dương tính giả: ${fp} không có, nhưng ${allTxt}`,
        note: (
          <>
            <p>
              Thử lần lượt {tried} mã không tồn tại, tới <b>{fp}</b> thì cả {k} bit {p.join(', ')} đều đã bị các mã khác bật. Filter trả "có thể
              có", ứng dụng hỏi DB và nhận 0 dòng. Kết quả cuối vẫn <b>đúng</b> (404), chỉ tốn một truy vấn DB thừa.
            </p>
            <p>
              Đó là hợp đồng của Bloom filter: được phép nói nhầm "có" với một tỉ lệ nhỏ đã biết trước, không bao giờ nói nhầm "không". Hiện{' '}
              {ones}/{m} bit là 1, nên mã ngẫu nhiên trúng cả {k} bit với xác suất ≈ ({ones}/{m})<sup>{k}</sup> = {pct(Math.pow(ones / m, k))}.
            </p>
          </>
        ),
        code: 'app:@maybe',
        log: [log.warn(`BF.EXISTS bf:coupons ${fp} → (integer) 1   (false positive)`), log.os(`pg: SELECT … code='${fp}' → 0 rows`)],
      },
      (st) => {
        st.cur = { code: fp, pos: p, kind: 'query' };
        st.zeroAt = null;
        st.qs.push({ code: fp, bits: p.map((b) => `${b}:1`).join(' '), res: 'có thể → DB: không', tone: 'danger' });
      },
    );
  } else {
    r.step(
      {
        title: `Thử ${tried} mã rác: chưa gặp dương tính giả nào`,
        note: (
          <>
            <p>
              Thử {tried} mã không tồn tại, mã nào cũng gặp ít nhất một bit 0. Filter còn thưa: {ones}/{m} bit là 1, xác suất một mã ngẫu nhiên
              trúng cả {k} bit ≈ ({ones}/{m})<sup>{k}</sup> = {pct(Math.pow(ones / m, k))}.
            </p>
            <p>
              Dương tính giả vẫn có thể xảy ra, chỉ là hiếm. Thử giảm <b>m</b> hoặc tăng <b>số mã</b> trong Inputs để thấy filter đầy dần và bắt đầu
              nói nhầm "có thể có".
            </p>
          </>
        ),
        code: 'app:@maybe',
        log: log.ok(`${tried} mã rác → 0 false positive`),
      },
      (st) => {
        st.cur = null;
        st.zeroAt = null;
      },
    );
  }

  // Đo tỉ lệ dương tính giả
  const probes = Array.from({ length: 2000 }, (_, i) => `Q${i}`);
  const measured = probes.filter(allOnes).length / probes.length;
  r.step(
    {
      title: `Tỉ lệ dương tính giả: công thức ${pct(fpTheory(n))}, đo được ${pct(measured)}`,
      note: (
        <>
          <p>
            Công thức p ≈ (1 − e<sup>−kn/m</sup>)<sup>k</sup> với n = {n}, m = {m}, k = {k} cho <b>{pct(fpTheory(n))}</b>. Thử 2.000 mã ngẫu nhiên
            trên đúng filter này: <b>{Math.round(measured * 2000)}</b> mã lọt, tức {pct(measured)}. Với m nhỏ như mô phỏng, số đo dao động quanh
            công thức; với hàng triệu bit thì khớp rất sát.
          </p>
          <p>
            Ý nghĩa vận hành: bot bắn 5.000 mã rác/giây thì chỉ ~{nf(5000 * measured)} truy vấn/giây còn xuống DB. Tỉ lệ này tăng khi filter đầy
            dần, nên phải chọn m theo số phần tử <i>tối đa</i> sẽ thêm, không phải số hiện tại.
          </p>
        </>
      ),
      code: AL('p ≈ (1 − e^(−k·n/m))^k'),
      log: log.os(`FP: theory=${pct(fpTheory(n))} measured=${pct(measured)} (2000 probes)`),
    },
    (st) => {
      st.cur = null;
      st.phase = 'đo';
    },
  );

  const ks = Array.from({ length: 12 }, (_, i) => i + 1);
  const fpk = (kk: number) => Math.pow(1 - Math.exp((-kk * n) / m), kk);
  const best = ks.reduce((a, b) => (fpk(b) < fpk(a) ? b : a));
  r.step(
    {
      title: `k tối ưu = (m/n)·ln2 = ${f2(kOpt)}: k = ${k} đang ${Math.abs(k - kOpt) < 0.75 ? 'gần tối ưu' : k < kOpt ? 'quá ít' : 'quá nhiều'}`,
      note: (
        <>
          <p>
            k ít quá: mỗi lần kiểm tra chỉ có vài bit, dễ trúng cả. k nhiều quá: mỗi mã bật nhiều bit, filter đầy nhanh. Điểm cân bằng là k = (m/n)·ln2
            ≈ {f2(kOpt)}, lúc đó khoảng một nửa số bit là 1. Với m = {m}, n = {n}: k = 1 → {pct(fpk(1))}, k = 2 → {pct(fpk(2))}, k = 4 → {pct(fpk(4))}, k
            = 6 → {pct(fpk(6))}; tốt nhất ở k = {best} ({pct(fpk(best))}).
          </p>
          <p className="muted">
            Mỗi hàm băm thêm một lần đọc bit ngẫu nhiên (thường là một cache miss). Thư viện thường tự tính k từ tỉ lệ sai mong muốn, bạn chỉ khai
            báo capacity và error rate.
          </p>
        </>
      ),
      code: AL('k_tối_ưu = (m/n)·ln2'),
      log: log.os(`k_opt=(m/n)ln2=${f2(kOpt)} → FP(k=${best})=${pct(fpk(best))}`),
    },
    (st) => {
      st.panels = [
        { title: 'FP theo k', lines: [...ks.slice(0, 6), ...(best > 6 ? [best] : [])].map((kk) => `k=${kk}: ${pct(fpk(kk))}${kk === k ? '  ← đang dùng' : kk === best ? '  ← tối ưu' : ''}`), tone: 'dns' },
      ];
    },
  );

  r.step(
    {
      title: 'Kích thước thật: 1 triệu mã, sai 1% → ~1,2 MB, k = 7',
      note: (
        <>
          <p>
            Ở k tối ưu, số bit cần cho mỗi phần tử là m/n = −ln p / (ln2)². p = 1% → <b>9,6 bit/phần tử</b>, k = 7. 1 triệu mã → 9,6 triệu bit ≈{' '}
            <b>1,2 MB</b>. p = 0,1% → 14,4 bit/phần tử, ~1,8 MB, k = 10. Mỗi lần giảm sai 10 lần chỉ tốn thêm ~4,8 bit/phần tử.
          </p>
          <p>
            So với lưu chính các mã (1 triệu × ~10 byte + chi phí hash set ≈ 50–80 MB trong Redis) thì nhỏ hơn vài chục lần. Trong RedisBloom:{' '}
            <code>BF.RESERVE bf:coupons 0.01 1000000</code> tính sẵn m và k.
          </p>
        </>
      ),
      code: 'app:@reserve',
      log: log.app('BF.RESERVE bf:coupons 0.01 1000000 → OK'),
    },
    (st) => {
      st.panels = [{ title: 'Kích thước theo tỉ lệ sai', lines: ['1%    → 9,6 bit/pt, k=7', '0,1%  → 14,4 bit/pt, k=10', '0,01% → 19,2 bit/pt, k=13', '1 triệu × 9,6 bit ≈ 1,2 MB'], tone: 'app' }];
    },
  );

  // Không xoá được
  let shared: { a: string; b: string; bit: number } | null = null;
  for (const a of items) {
    for (const b of items) {
      if (a === b) continue;
      const pb = pos(b);
      const bit = pos(a).find((x) => pb.includes(x));
      if (bit !== undefined) {
        shared = { a, b, bit };
        break;
      }
    }
    if (shared) break;
  }
  if (shared) {
    const sh = shared;
    r.step(
      {
        title: `Không xoá được: tắt bit ${sh.bit} của ${sh.a} làm ${sh.b} "biến mất"`,
        note: (
          <>
            <p>
              Mã <b>{sh.a}</b> hết hạn, thử xoá bằng cách tắt các bit của nó. Nhưng bit <b>{sh.bit}</b> cũng thuộc <b>{sh.b}</b>. Tắt đi thì BF.EXISTS{' '}
              {sh.b} gặp bit 0 → "chắc chắn không có": khách cầm mã hợp lệ bị từ chối. Đó là <b>âm tính giả</b>, đúng thứ Bloom filter hứa không
              bao giờ xảy ra.
            </p>
            <p>
              Muốn xoá: <b>counting Bloom filter</b> (mỗi ô là bộ đếm 4 bit thay vì 1 bit, tốn gấp ~4 lần) hoặc <b>cuckoo filter</b> (RedisBloom:{' '}
              <code>CF.ADD</code>/<code>CF.DEL</code>, lưu fingerprint, xoá được, còn gọn hơn Bloom khi tỉ lệ sai &lt; 3%). Cách thường gặp nhất: cứ
              để mã hết hạn nằm đó và dựng lại filter định kỳ.
            </p>
          </>
        ),
        code: AL('check(x): for i', 'return CÓ_THỂ_CÓ'),
        log: log.warn(`setbit ${sh.bit}=0 → BF.EXISTS ${sh.b} → 0  (false negative!)`),
      },
      (st) => {
        st.phase = 'xoá?';
        st.panels = [];
        st.cur = { code: sh.b, pos: pos(sh.b), kind: 'del' };
        st.zeroAt = sh.bit;
        st.bits[sh.bit] = 0;
        st.qs.push({ code: sh.b, bits: pos(sh.b).map((b) => `${b}:${b === sh.bit ? 0 : 1}`).join(' '), res: 'âm tính giả!', tone: 'danger' });
      },
    );
  } else {
    r.step(
      {
        title: 'Không xoá được: các mã có thể dùng chung bit',
        note: (
          <>
            <p>
              Filter còn thưa nên {n} mã ở đây chưa dùng chung bit nào. Nhưng khi đầy dần (tới ~50% bit là 1 ở k tối ưu), gần như mọi bit đều thuộc
              nhiều mã. Tắt bit của một mã đã hết hạn có thể làm mã khác trả "chắc chắn không có": <b>âm tính giả</b>, khách cầm mã hợp lệ bị từ chối.
            </p>
            <p>
              Muốn xoá: <b>counting Bloom filter</b> (bộ đếm 4 bit thay vì 1 bit, tốn ~4 lần) hoặc <b>cuckoo filter</b> (<code>CF.ADD</code>/
              <code>CF.DEL</code> trong RedisBloom). Cách thường gặp nhất: để mã hết hạn nằm đó và dựng lại filter định kỳ.
            </p>
          </>
        ),
        code: AL('check(x): for i', 'return CÓ_THỂ_CÓ'),
        log: log.warn('Bloom filter: không có thao tác xoá'),
      },
      (st) => {
        st.phase = 'xoá?';
        st.panels = [];
        st.cur = null;
      },
    );
  }

  const bitsNow = [...s.bits];
  if (shared) bitsNow[shared.bit] = 1;
  const fresh = ['FLASH50', 'SUMMER30', 'BTS20', 'QUOCKHANH', 'LUCKY88', 'MEGA70'].find((c) => pos(c).some((b) => bitsNow[b] === 0)) ?? 'FLASH50';
  const freshZero = pos(fresh).some((b) => bitsNow[b] === 0);
  r.step(
    {
      title: 'Sự cố thật: âm tính giả vì quên BF.ADD',
      note: (
        <>
          <p>
            Kịch bản hay gặp: filter được dựng từ bảng <code>coupons</code> lúc 02:00. 09:00 marketing tạo mã <b>{fresh}</b> qua trang admin, code
            chỉ INSERT vào DB. Khách nhập {fresh} → {freshZero ? 'filter trả "chắc chắn không có" → 404' : 'lần này filter may mắn trả "có thể có", nhưng phần lớn mã mới sẽ gặp bit 0 → 404'}. Bloom filter không sai; hệ thống sai vì filter{' '}
            <b>thiếu phần tử</b>.
          </p>
          <p>
            Phòng: mọi đường ghi đều BF.ADD <i>trước</i> khi commit vào DB (thêm thừa chỉ gây dương tính giả, vô hại); khi Redis lỗi thì cho qua và
            hỏi DB (fail-open); dựng lại filter định kỳ rồi đổi tên nguyên tử; có metric "BF nói không, nhưng DB có" bằng cách lấy mẫu kiểm tra.
          </p>
        </>
      ),
      code: 'app:@add',
      log: [log.app(`admin: INSERT coupons ${fresh} (không BF.ADD)`), log.warn(`BF.EXISTS bf:coupons ${fresh} → ${freshZero ? 0 : 1}${freshZero ? ' → 404 cho mã hợp lệ' : ''}`)],
    },
    (st) => {
      if (shared) st.bits[shared.bit] = 1;
      st.cur = { code: fresh, pos: pos(fresh), kind: 'query' };
      const p = pos(fresh);
      const z = p.find((b) => st.bits[b] === 0);
      st.zeroAt = z ?? null;
      st.qs.push({ code: fresh, bits: p.map((b) => `${b}:${st.bits[b]}`).join(' '), res: z !== undefined ? 'không (DB có!)' : 'có thể (may mắn)', tone: 'danger' });
    },
  );

  r.step(
    {
      title: 'Vượt capacity: RedisBloom tự thêm lớp, mỗi lần tra hỏi mọi lớp',
      note: (
        <>
          <p>
            Bloom filter không lớn lên được: thêm quá số phần tử dự tính thì tỉ lệ sai vọt lên (thử kéo <b>số mã</b> lên 10 với m = 16). RedisBloom
            xử lý bằng <b>scalable Bloom filter</b>: khi đầy, tạo thêm một filter con lớn gấp <code>EXPANSION</code> lần (mặc định 2) với tỉ lệ sai
            chặt hơn, phần tử mới vào lớp mới.
          </p>
          <p>
            Cái giá: BF.EXISTS phải hỏi lần lượt mọi lớp, và tổng tỉ lệ sai cộng dồn. Ước lượng đúng capacity từ đầu (cộng dư 30–50%) hoặc dùng{' '}
            <code>NONSCALING</code> để BF.ADD báo lỗi khi đầy, thay vì âm thầm chậm dần. <code>BF.INFO</code> cho biết số lớp và số phần tử.
          </p>
        </>
      ),
      code: 'app:@reserve',
      log: log.app('BF.INFO bf:coupons → Number of filters: 1, Expansion rate: 2'),
    },
    (st) => {
      st.cur = null;
      st.zeroAt = null;
      st.panels = [{ title: 'BF.INFO bf:coupons', lines: ['Capacity: 1000000', 'Size: ~1,2 MB', 'Number of filters: 1', 'Items inserted: …', 'Expansion rate: 2'], tone: 'muted' }];
    },
  );

  r.step(
    {
      title: 'Đặt filter ở đâu: RedisBloom dùng chung hay trong process',
      note: (
        <>
          <p>
            <b>Trong process</b> (Guava <code>BloomFilter</code>, thư viện bits-and-blooms của Go…): kiểm tra mất ~100 ns, không tốn vòng mạng. Nhưng
            mỗi instance giữ một bản, phải tự nạp lại khi khởi động và khi có mã mới; 20 pod là 20 bản có thể lệch nhau.
          </p>
          <p>
            <b>RedisBloom</b>: một bản dùng chung, BF.ADD thấy ngay ở mọi instance, đổi lại mỗi lần kiểm tra là một vòng mạng (~0,3 ms) và thêm một
            phụ thuộc. Với chặn bot ở trang thanh toán, một vòng Redis vẫn rẻ hơn rất nhiều so với một truy vấn DB.
          </p>
        </>
      ),
      code: 'app:@exists',
      log: log.os('in-process check ~100 ns · RedisBloom ~0,3 ms (RTT)'),
    },
    (st) => {
      st.panels = [];
    },
  );

  r.step({
    title: 'Ở đâu nữa: LSM-tree, kiểm tra username, crawler',
    note: (
      <>
        <p>
          <b>LSM-tree</b> (RocksDB, Cassandra, LevelDB): mỗi SSTable có Bloom filter, đọc một key không tồn tại thì bỏ qua các file chắc chắn không
          chứa nó thay vì đọc đĩa. RocksDB thường cấu hình 10 bit/key ≈ 1% sai (xem <a href="#/lesson/lsm-tree">LSM-tree</a>).
        </p>
        <p>
          <b>Username đã dùng?</b> Kiểm tra nhanh khi gõ: "chắc chắn chưa ai dùng" thì cho qua ngay, "có thể đã dùng" thì hỏi DB, và ràng buộc
          UNIQUE trong DB vẫn là chốt chặn cuối. <b>Crawler</b>: URL đã thăm chưa, chấp nhận bỏ sót 1% trang để tiết kiệm hàng chục GB RAM.
        </p>
      </>
    ),
    code: AL('check(x): for i', 'return CÓ_THỂ_CÓ'),
    log: log.os('rocksdb: bloom_bits_per_key=10 → ~1% FP'),
  });

  r.step({
    title: `Tổng kết: ${m} bit, ${n} mã, k = ${k} → dương tính giả ~${pct(measured)}`,
    note: (
      <>
        <p>
          Bloom filter trả lời "chắc chắn không" hoặc "có thể có" với m bit và k hàm băm, không lưu phần tử. Đổi một tỉ lệ dương tính giả nhỏ,
          tính trước được, lấy bộ nhớ: ~9,6 bit/phần tử cho 1%. Không xoá được, không liệt kê được, và chỉ đúng nếu mọi phần tử đều được thêm vào.
        </p>
        <p>
          Thử ở tab <b>Inputs</b>: giảm <b>m</b> xuống 16 và tăng <b>số mã</b> lên 10 để thấy filter bão hoà; đổi <b>k</b> để thấy k = 1 và k = 4 đều
          có thể tệ hơn k tối ưu; chọn <b>HyperLogLog</b> để xem bài toán đếm số phần tử khác nhau.
        </p>
      </>
    ),
    code: 'app:@exists,@nope,@maybe',
    log: log.ok(`m=${m} n=${n} k=${k}: FP≈${pct(measured)}`),
  });

  return r.frames;
}

function buildHll(m: number, n: number) {
  const b = Math.log2(m);
  const N = n * 1000;
  const r = recorder<S>({
    bits: [],
    added: [],
    cur: null,
    zeroAt: null,
    fresh: [],
    qs: [],
    regs: Array(m).fill(0),
    hcur: null,
    hchanged: [],
    phase: 'bài toán',
    panels: [],
  });
  const s = r.state;
  const se = 1.04 / Math.sqrt(m);
  const memB = Math.ceil((m * 6) / 8);

  r.step(
    {
      title: 'Đếm user khác nhau mỗi ngày: SET chính xác tốn hàng trăm MB',
      note: (
        <>
          <p>
            Dashboard cần DAU: số user <b>khác nhau</b> truy cập mỗi ngày. Cách chính xác: <code>SADD uv:2025-06-01 &lt;userId&gt;</code> rồi{' '}
            <code>SCARD</code>. Với 10 triệu user/ngày, mỗi phần tử trong set của Redis tốn cỡ 50–70 byte (chuỗi id + mục hash table), tức{' '}
            <b>500–700 MB mỗi ngày</b>; giữ 90 ngày theo từng trang thì không ai trả nổi.
          </p>
          <p>
            Thường ta không cần con số chính xác tới từng người: 10.012.345 hay 10.05 triệu không đổi quyết định nào. HyperLogLog đổi sai số ~1% lấy
            bộ nhớ <b>cố định 12 KB</b>, bất kể 1 nghìn hay 1 tỉ user.
          </p>
        </>
      ),
      code: 'app:@pfadd',
      log: log.warn('MEMORY USAGE uv:set:2025-06-01 → ~620 MB (10M members)'),
    },
    (st) => {
      st.panels = [
        { title: 'SET chính xác', lines: ['10 triệu user/ngày', '≈ 50–70 B mỗi user', '≈ 500–700 MB/ngày'], tone: 'danger' },
        { title: 'HyperLogLog (Redis)', lines: ['16.384 register × 6 bit', '= 12 KB/ngày, cố định', 'sai số chuẩn 0,81%'], tone: 'ok' },
      ];
    },
  );

  r.step({
    title: 'Trực giác: chuỗi số 0 dài nhất ≈ log₂(số phần tử)',
    note: (
      <>
        <p>
          Băm mỗi user thành một dãy bit trông như ngẫu nhiên. Xác suất hash bắt đầu bằng ít nhất ρ−1 số 0 là 1/2<sup>ρ−1</sup>. Thấy một hash
          mở đầu bằng 10 số 0 thì nhiều khả năng đã băm khoảng 2<sup>10</sup> ≈ 1.000 phần tử khác nhau. Phần tử trùng cho cùng hash, nên đếm
          trùng không làm số này tăng.
        </p>
        <p>
          Chỉ nhớ <b>một con số</b> (độ dài lớn nhất) thay vì cả danh sách: đó là lý do bộ nhớ không tăng theo n. Nhưng một con số thì quá may rủi:
          một hash xui xẻo có 20 số 0 là ước lượng nhảy lên 1 triệu.
        </p>
      </>
    ),
    code: AL('ρ = số bit 0 dẫn đầu'),
    log: log.os('P(ρ ≥ r) = 2^-(r-1)'),
  });

  r.step(
    {
      title: `Chia ra ${m} register: ${b} bit đầu chọn register, phần còn lại đếm số 0`,
      note: (
        <>
          <p>
            Để bớt may rủi, chia thành <b>m = {m}</b> nhóm (register). {b} bit đầu của hash (log₂{m} = {b}) chọn register j, {32 - b} bit còn lại dùng
            để đếm: ρ = số bit 0 dẫn đầu + 1. Register j giữ <b>max</b> ρ đã thấy. Mỗi register là một "thí nghiệm" độc lập trên khoảng n/m phần tử.
          </p>
          <p className="muted">
            Mô phỏng dùng hash 32 bit. Redis dùng MurmurHash64A 64 bit: 14 bit thấp chọn 1 trong 16.384 register, đếm số 0 trên 50 bit còn lại (từ
            phía bit thấp), cùng nguyên lý.
          </p>
        </>
      ),
      code: AL('add(x):  h = hash(x)', 'M[j] = max(M[j], ρ)'),
      log: log.os(`HLL: m=${m} registers, b=${b} index bits`),
    },
    (st) => {
      st.phase = 'PFADD';
      st.panels = [];
    },
  );

  const detail = [uid(1), uid(2), uid(3), uid(4), uid(1), uid(5)];
  const seen = new Set<string>();
  detail.forEach((id, i) => {
    const h = hllHash(id);
    const { idx, rho } = hllSplit(h, b);
    const old = s.regs[idx];
    const dup = seen.has(id);
    seen.add(id);
    const changed = rho > old;
    const zeros = rho - 1;
    r.step(
      {
        title: `PFADD ${id}${dup ? ' (lần 2)' : ''} → register ${idx}: ρ = ${rho}${changed ? `, ${old} → ${rho}` : ', không đổi'}`,
        note: (
          <>
            <p>
              hash({id}) = <code>{h.toString(2).padStart(32, '0').slice(0, 16)}…</code>. {b} bit đầu = {idx} → register <b>{idx}</b>. Phần còn lại mở
              đầu bằng {zeros} số 0 rồi tới bit 1 → ρ = {zeros} + 1 = <b>{rho}</b>.{' '}
              {changed ? `Register ${idx} đang giữ ${old} < ${rho} nên cập nhật thành ${rho}: PFADD trả 1.` : `Register ${idx} đang giữ ${old} ≥ ${rho}, giữ nguyên: PFADD trả 0.`}
            </p>
            {dup ? (
              <p>
                <b>{id}</b> đã thêm ở trên: cùng hash, cùng register, cùng ρ, nên không có gì đổi. HyperLogLog tự loại trùng mà không cần nhớ ai đã
                vào: thứ SET chính xác phải tốn hàng trăm MB để làm.
              </p>
            ) : i === 0 ? (
              <p className="muted">Đa số hash có ρ nhỏ (1 với xác suất 1/2, 2 với 1/4…). Register chỉ tăng khi gặp hash "hiếm" hơn mọi lần trước.</p>
            ) : null}
          </>
        ),
        code: i === 0 ? 'app:@pfadd' : AL('j = b bit đầu', 'M[j] = max(M[j], ρ)'),
        log: log.app(`PFADD uv ${id} → (integer) ${changed ? 1 : 0}`),
      },
      (st) => {
        st.hcur = { id, hash: h, idx, rho, old };
        st.hchanged = changed ? [idx] : [];
        if (changed) st.regs[idx] = rho;
        const e = estimate(st.regs);
        st.panels = [
          { title: 'Đã gọi PFADD', lines: [`${i + 1} lần`, `${seen.size} user khác nhau`], tone: 'app' },
          { title: 'PFCOUNT lúc này', lines: [`≈ ${f2(e.est)}`, e.useLc ? `linear counting: ${e.zeros}/${m} reg = 0` : 'công thức HLL'], tone: 'ok' },
        ];
      },
    );
  });

  const ids = Array.from({ length: N }, (_, i) => uid(i + 1));
  const day1 = Array(m).fill(0);
  addAll(day1, ids, b);
  const e1 = estimate(day1);
  const err1 = (e1.est - N) / N;
  r.step(
    {
      title: `Thêm tiếp tới ${nf(N)} user khác nhau: ${m} register, ${memB} byte`,
      note: (
        <>
          <p>
            Cả ngày có {nf(N)} user khác nhau (nhiều người vào nhiều lần, nhưng HLL không quan tâm). Mỗi register giờ giữ ρ lớn nhất trong khoảng{' '}
            {nf(N / m)} phần tử rơi vào nó: giá trị cỡ log₂({nf(N / m)}) ≈ {f2(Math.log2(N / m))}, cộng thêm phần may rủi. Register đang có giá trị từ{' '}
            {Math.min(...day1)} tới {Math.max(...day1)}.
          </p>
          <p className="muted">
            Bộ nhớ không đổi từ đầu tới giờ: {m} register × 6 bit = {memB} byte. Thêm 10 triệu user nữa vẫn là {memB} byte.
          </p>
        </>
      ),
      code: AL('M[j] = max(M[j], ρ)'),
      log: log.app(`PFADD × ${nf(N)} ids (registers min=${Math.min(...day1)} max=${Math.max(...day1)})`),
    },
    (st) => {
      st.regs = day1;
      st.hcur = null;
      st.hchanged = [];
      st.panels = [
        { title: 'Đã thêm', lines: [`${nf(N)} user khác nhau`, `register: ${Math.min(...day1)}…${Math.max(...day1)}`], tone: 'app' },
        { title: 'Bộ nhớ', lines: [`${m} × 6 bit = ${memB} B`, 'không đổi khi thêm user'], tone: 'ok' },
      ];
    },
  );

  r.step(
    {
      title: `PFCOUNT ≈ ${nf(e1.est)} (thật: ${nf(N)}, lệch ${err1 >= 0 ? '+' : ''}${(err1 * 100).toFixed(1).replace('.', ',')}%)`,
      note: (
        <>
          <p>
            Không lấy trung bình cộng các register (một giá trị lớn bất thường kéo lệch hết), mà dùng <b>trung bình điều hoà</b>: Z = Σ 2<sup>−M[j]</sup>{' '}
            = {e1.z.toPrecision(3).replace('.', ',')}, rồi E = α·m²/Z = {f2(alpha(m))} × {m}² / {e1.z.toPrecision(3).replace('.', ',')} ≈ <b>{nf(e1.raw)}</b>. Hằng số α_m sửa độ lệch hệ thống của công thức.
          </p>
          <p>
            {e1.useLc
              ? `E ≤ 2,5·m và còn ${e1.zeros} register bằng 0, nên dùng linear counting: m·ln(m/V) = ${nf(e1.est)} (chính xác hơn khi n nhỏ).`
              : `E lớn hơn 2,5·m = ${nf(2.5 * m)} nên dùng thẳng, không cần hiệu chỉnh vùng nhỏ (linear counting chỉ dùng khi còn nhiều register = 0).`}{' '}
            Kết quả lệch {(Math.abs(err1) * 100).toFixed(1).replace('.', ',')}% so với {nf(N)}; sai số chuẩn lý thuyết với m = {m} là 1,04/√{m} ={' '}
            {pct(se)}.
          </p>
        </>
      ),
      code: AL('count(): Z = Σ', 'nếu E ≤ 2,5·m'),
      log: log.ok(`PFCOUNT uv → (integer) ${Math.round(e1.est)}   (true ${N})`),
    },
    (st) => {
      st.phase = 'PFCOUNT';
      st.panels = [
        { title: 'Ước lượng', lines: [`Z = Σ2^-M = ${e1.z.toPrecision(3).replace('.', ',')}`, `E = α·m²/Z ≈ ${nf(e1.raw)}`, `PFCOUNT ≈ ${nf(e1.est)}`], tone: 'app' },
        { title: 'So với thật', lines: [`thật: ${nf(N)}`, `lệch: ${err1 >= 0 ? '+' : ''}${(err1 * 100).toFixed(1).replace('.', ',')}%`, `sai số chuẩn: ${pct(se)}`], tone: Math.abs(err1) <= 2 * se ? 'ok' : 'danger' },
        { title: 'Bộ nhớ', lines: [`${m} × 6 bit = ${memB} B`, `SET: ~${nf((N * 60) / 1024)} KB`], tone: 'muted' },
      ];
    },
  );

  r.step(
    {
      title: `Sai số chuẩn 1,04/√m: m = ${m} → ${pct(se)}; Redis m = 16.384 → 0,81%`,
      note: (
        <>
          <p>
            Sai số chuẩn là độ lệch chuẩn tương đối: khoảng 68% lần đếm nằm trong ±{pct(se)}, 95% trong ±{pct(2 * se)}. Muốn sai số giảm một nửa phải
            tăng m gấp 4: bộ nhớ đổi lấy độ chính xác theo căn bậc hai.
          </p>
          <p>
            m = 16 → 26%, m = 256 → 6,5%, m = 1.024 → 3,25%, m = 16.384 → <b>0,81%</b> với 12 KB. Báo cáo "10,0 triệu DAU" thì hiểu là 9,84–10,16
            triệu (±2σ). Đủ cho dashboard, không đủ cho tính tiền theo từng user.
          </p>
        </>
      ),
      code: AL('sai số chuẩn ≈ 1,04'),
      log: log.os(`stderr(m=${m}) = ${pct(se)}`),
    },
    (st) => {
      st.panels = [
        { title: 'm → sai số chuẩn', lines: ['16 → 26%', '256 → 6,5%', '1.024 → 3,25%', '16.384 → 0,81%'], tone: 'dns' },
        { title: 'Bộ nhớ (6 bit/reg)', lines: ['16 → 12 B', '256 → 192 B', '1.024 → 768 B', '16.384 → 12 KB'], tone: 'muted' },
      ];
    },
  );

  r.step(
    {
      title: 'Redis HLL: 12 KB dense, sparse khi còn nhỏ, PFCOUNT có cache',
      note: (
        <>
          <p>
            Redis cố định m = 16.384 register × 6 bit = 12.288 byte (+16 byte header) ở dạng <b>dense</b>. Key mới bắt đầu ở dạng <b>sparse</b>{' '}
            (mã hoá chạy dài các register 0), chỉ vài trăm byte cho vài trăm user; vượt <code>hll-sparse-max-bytes</code> (mặc định 3.000) thì đổi sang
            dense. Hàng triệu key HLL ít user nhờ vậy vẫn rẻ.
          </p>
          <p>
            PFCOUNT trên một key lưu kết quả vào header và chỉ tính lại khi có PFADD làm đổi register, nên đếm lặp lại rất rẻ (và vì ghi cache này mà
            PFCOUNT được Redis xếp vào lệnh ghi). PFCOUNT nhiều key thì phải gộp tạm 16.384 register mỗi lần gọi: đắt hơn nhiều.
          </p>
        </>
      ),
      code: 'app:@pfcount',
      log: [log.app('MEMORY USAGE uv:2025-06-01 → 12304'), log.app('OBJECT ENCODING → "raw"  (HLL là chuỗi "HYLL…")')],
    },
    (st) => {
      st.panels = [
        { title: 'dense', lines: ['16.384 × 6 bit', '= 12.288 B + header'], tone: 'app' },
        { title: 'sparse', lines: ['key còn ít user', 'vài trăm byte', '≤ 3.000 B rồi đổi'], tone: 'ok' },
      ];
    },
  );

  // PFMERGE
  const ids2 = Array.from({ length: N }, (_, i) => uid(N / 2 + i + 1));
  const day2 = Array(m).fill(0);
  addAll(day2, ids2, b);
  const e2 = estimate(day2);
  const merged = day1.map((v, i) => Math.max(v, day2[i]));
  const em = estimate(merged);
  const trueU = N + N / 2;
  const changedIdx = merged.flatMap((v, i) => (v > day1[i] ? [i] : []));
  r.step(
    {
      title: `PFMERGE hai ngày: max từng register → ≈ ${nf(em.est)} (thật ${nf(trueU)})`,
      note: (
        <>
          <p>
            Ngày 2 cũng có {nf(N)} user, một nửa trùng ngày 1. Cộng PFCOUNT hai ngày: {nf(e1.est)} + {nf(e2.est)} = <b>{nf(e1.est + e2.est)}</b>, đếm trùng
            mất {nf(N / 2)} người. <code>PFMERGE uv:2d uv:d1 uv:d2</code> lấy max từng register ({changedIdx.length} register lấy giá trị từ ngày 2,
            tô tím), và đó chính là HLL của <b>hợp</b> hai tập: ≈ <b>{nf(em.est)}</b>, thật là {nf(trueU)}.
          </p>
          <p className="muted">
            Đây là siêu năng lực của HLL: gộp được mà không mất thêm độ chính xác. Lưu HLL theo giờ, gộp ra ngày/tuần/tháng tuỳ ý; thứ SET chính xác
            phải gộp hàng trăm MB mới làm được.
          </p>
        </>
      ),
      code: 'app:@pfmerge',
      log: log.ok(`PFMERGE → PFCOUNT ≈ ${Math.round(em.est)} (sum of days ${Math.round(e1.est + e2.est)})`),
    },
    (st) => {
      st.phase = 'PFMERGE';
      st.regs = merged;
      st.hchanged = changedIdx;
      st.panels = [
        { title: 'Từng ngày', lines: [`ngày 1 ≈ ${nf(e1.est)}`, `ngày 2 ≈ ${nf(e2.est)}`, `cộng = ${nf(e1.est + e2.est)} ✗`], tone: 'danger' },
        { title: 'PFMERGE (hợp)', lines: [`≈ ${nf(em.est)}`, `thật: ${nf(trueU)}`, `lệch ${(((em.est - trueU) / trueU) * 100).toFixed(1).replace('.', ',')}%`], tone: 'ok' },
      ];
    },
  );

  const inter = e1.est + e2.est - em.est;
  const trueI = N / 2;
  r.step(
    {
      title: `Giao hai tập: ${nf(e1.est)} + ${nf(e2.est)} − ${nf(em.est)} ≈ ${nf(inter)} (thật ${nf(trueI)})`,
      note: (
        <>
          <p>
            HLL không có phép giao. Cách hay được dùng: |A∩B| = |A| + |B| − |A∪B|. Ở đây ra {nf(inter)} so với thật {nf(trueI)}. Sai số tuyệt đối
            của ba số hạng (mỗi cái cỡ {pct(se)} của vài nghìn) cộng dồn vào một kết quả nhỏ hơn nhiều.
          </p>
          <p>
            Khi giao chỉ là 1% của mỗi tập ("bao nhiêu user vừa xem quảng cáo vừa mua"), sai số có thể lớn hơn chính kết quả, thậm chí ra số âm.
            Cần giao chính xác hơn thì dùng cấu trúc khác (MinHash, theta sketch) hoặc đếm chính xác trên kho dữ liệu.
          </p>
        </>
      ),
      code: AL('merge(A, B)'),
      log: log.warn(`|A∩B| ≈ ${Math.round(inter)} vs true ${trueI}`),
    },
    (st) => {
      st.hchanged = [];
      st.panels = [
        { title: 'Giao = A + B − hợp', lines: [`≈ ${nf(inter)}`, `thật: ${nf(trueI)}`, `lệch ${(((inter - trueI) / trueI) * 100).toFixed(0)}%`], tone: Math.abs(inter - trueI) / trueI > 0.1 ? 'danger' : 'dns' },
      ];
    },
  );

  r.step(
    {
      title: 'Sự cố thật: HLL theo từng khách hàng, id chưa chuẩn hoá, xoá dữ liệu',
      note: (
        <>
          <p>
            <b>Bùng bộ nhớ</b>: mỗi tenant × mỗi trang × mỗi ngày một key HLL. 200.000 key dense × 12 KB = 2,4 GB, mà phần lớn key ít user lẽ ra ở
            dạng sparse; tăng <code>hll-sparse-max-bytes</code> quá cao thì PFADD trên sparse lại tốn CPU. Đo bằng <code>MEMORY USAGE</code> trên mẫu
            key.
          </p>
          <p>
            <b>Đếm sai vì id</b>: "User@Mail.com" và "user@mail.com" là hai hash khác nhau → đếm hai lần. Chuẩn hoá trước khi PFADD. <b>Không xoá được</b>{' '}
            một user khỏi HLL: yêu cầu xoá dữ liệu cá nhân thì chỉ có thể xoá cả key; hash cũng không phải ẩn danh hoá.
          </p>
        </>
      ),
      code: 'app:@pfadd',
      log: log.warn('INFO memory: used_memory 2.4G (hll keys: 200k)'),
    },
    (st) => {
      st.panels = [
        { title: '200k key dense', lines: ['200.000 × 12 KB', '≈ 2,4 GB'], tone: 'danger' },
        { title: 'Chuẩn hoá id', lines: ['lowercase, trim', 'id nội bộ thay email'], tone: 'ok' },
      ];
    },
  );

  r.step(
    {
      title: 'Chọn gì: SET chính xác, Bloom filter hay HyperLogLog',
      note: (
        <>
          <p>
            <b>SET</b>: hỏi được "có x không", đếm chính xác, liệt kê, xoá; bộ nhớ tăng theo n. <b>Bloom filter</b>: chỉ hỏi "x có thể có không", ~10
            bit/phần tử, không đếm được, không liệt kê. <b>HyperLogLog</b>: chỉ đếm số phần tử khác nhau, 12 KB cố định, gộp được, không hỏi được
            từng phần tử.
          </p>
          <p>
            Câu hỏi quyết định: cần trả lời <i>câu gì</i> và sai bao nhiêu thì chấp nhận được. Đếm view theo quảng cáo (xem{' '}
            <a href="#/lesson/ad-click-aggregation">tổng hợp click quảng cáo</a>) dùng HLL cho "unique users", nhưng tính tiền theo click thì phải đếm
            chính xác.
          </p>
        </>
      ),
      code: AL('# HyperLogLog'),
      log: log.os('SET: O(n) RAM · Bloom: ~10 bit/item · HLL: 12 KB'),
    },
    (st) => {
      st.panels = [
        { title: 'SET', lines: ['có x? · đếm đúng', 'liệt kê · xoá', 'RAM ∝ n'], tone: 'app' },
        { title: 'Bloom', lines: ['có x? (sai 1 chiều)', '~10 bit/phần tử', 'không đếm, không xoá'], tone: 'kernel' },
        { title: 'HyperLogLog', lines: ['đếm khác nhau', '12 KB, gộp được', 'sai số ~0,81%'], tone: 'ok' },
      ];
    },
  );

  r.step({
    title: `Tổng kết: ${m} register, ${nf(N)} user → ước lượng ${nf(e1.est)} (lệch ${(err1 * 100).toFixed(1).replace('.', ',')}%)`,
    note: (
      <>
        <p>
          HyperLogLog băm phần tử, dùng vài bit đầu chọn register, giữ số 0 dẫn đầu lớn nhất, rồi ước lượng bằng trung bình điều hoà. Bộ nhớ cố định,
          tự loại trùng, gộp bằng max; sai số chuẩn 1,04/√m. Redis: PFADD/PFCOUNT/PFMERGE, 12 KB, 0,81%.
        </p>
        <p>
          Thử ở tab <b>Inputs</b>: đổi <b>kích thước</b> (16 → 256 register) để thấy sai số giảm theo √m; đổi <b>số phần tử</b> để thấy bộ nhớ
          đứng yên còn sai số dao động quanh 1,04/√m; chọn <b>Bloom filter</b> để xem bài toán "đã thấy chưa?".
        </p>
      </>
    ),
    code: 'app:@pfadd,@pfcount,@pfmerge',
    log: log.ok(`HLL m=${m}: est ${Math.round(e1.est)} / true ${N}`),
  }, (st) => {
    st.regs = day1;
    st.panels = [];
    st.phase = 'tổng kết';
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function PanelBox({ p }: { p: Panel }) {
  return (
    <div className={`minitable tone-${p.tone}`} style={{ padding: '6px 10px', fontSize: 13.5, height: '100%' }}>
      <div style={{ fontWeight: 600, marginBottom: 3 }}>{p.title}</div>
      {p.lines.map((l, i) => (
        <div key={i} className="mono" style={{ fontSize: 12, lineHeight: 1.5 }}>
          {l}
        </div>
      ))}
    </div>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const ds: DS = String(inputs.ds) === 'hll' ? 'hll' : 'bloom';
  return ds === 'bloom' ? <BloomView frame={frame} inputs={inputs} /> : <HllView frame={frame} inputs={inputs} />;
}

function BloomView({ frame, inputs }: { frame: ViewProps<S>['frame']; inputs: ViewProps<S>['inputs'] }) {
  const s = frame.state;
  const m = BLOOM_M[sizeOf(inputs)];
  const k = Math.max(1, Math.min(4, Math.round(Number(inputs.k ?? 3)) || 3));
  const cols = Math.min(m, 32);
  const rows = m / cols;
  const pitch = Math.min(50, 864 / cols);
  const cw = pitch - 4;
  const x0 = (960 - cols * pitch) / 2 + 2;
  const y0 = rows > 1 ? 150 : 170;
  const rowGap = 62;
  const cell = (i: number) => ({ x: x0 + (i % cols) * pitch, y: y0 + Math.floor(i / cols) * rowGap });
  const ones = s.bits.filter((v) => v === 1).length;
  const cur = s.cur;
  const tokW = cur ? Math.max(90, textWidth(cur.code, 14) + 24) : 90;
  const tokTone: Tone = cur?.kind === 'add' ? 'app' : cur?.kind === 'del' ? 'danger' : 'kernel';
  const n = s.added.length;
  const fpNow = Math.pow(ones / m, k);

  return (
    <Stage label="Mô phỏng Bloom filter">
      <Label x={20} y={30} size={18} weight={700}>
        Bloom filter · m = {m} bit · k = {k}
      </Label>
      <Pill x={940 - textWidth(s.phase) - 14} y={14} text={s.phase} tone="app" solid />

      {cur &&
        cur.pos.map((b, i) => {
          const c = cell(b);
          const isZero = s.zeroAt === b;
          const t: Tone = isZero ? 'danger' : cur.kind === 'add' ? 'app' : s.bits[b] ? 'ok' : 'danger';
          return (
            <line
              key={`w${i}-${b}`}
              x1={480}
              y1={104}
              x2={c.x + cw / 2}
              y2={c.y - 3}
              markerEnd={`url(#arrow-${t})`}
              className={`tone-${t}`}
              style={{ stroke: 'var(--tone)', strokeWidth: isZero ? 2.6 : 1.6, opacity: 0.85 }}
            />
          );
        })}
      {cur && (
        <Mover key="tok" x={480} y={84}>
          <g className={`tone-${tokTone}`}>
            <rect x={-tokW / 2} y={-18} width={tokW} height={36} rx={9} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 2 }} />
            <text x={0} y={5} textAnchor="middle" fontSize={14} fontWeight={700} className="mono">
              {cur.code}
            </text>
          </g>
        </Mover>
      )}
      {cur && (
        <Label x={480 + tokW / 2 + 12} y={89} size={12} tone="muted" mono>
          {`h → ${cur.pos.join(', ')}`}
        </Label>
      )}

      {s.bits.map((v, i) => {
        const c = cell(i);
        const hot = cur?.pos.includes(i);
        const isZero = s.zeroAt === i;
        const fresh = s.fresh.includes(i);
        const t: Tone = isZero ? 'danger' : fresh ? 'app' : v ? 'kernel' : 'muted';
        return (
          <g key={`b${i}`} className={`tone-${t}`}>
            <rect
              x={c.x}
              y={c.y}
              width={cw}
              height={30}
              rx={4}
              style={{
                fill: v ? 'var(--tone)' : 'var(--tone-bg)',
                fillOpacity: v ? 0.75 : 1,
                stroke: 'var(--tone)',
                strokeWidth: hot || isZero ? 2.8 : 1.2,
              }}
            />
            <text x={c.x + cw / 2} y={c.y + 20} textAnchor="middle" fontSize={13} fontWeight={700} className="mono" style={{ fill: v ? 'var(--bg)' : 'var(--muted)' }}>
              {v}
            </text>
            <text x={c.x + cw / 2} y={c.y + 44} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
              {i}
            </text>
          </g>
        );
      })}

      <Html x={20} y={290} w={250} h={240}>
        <div className="minitable tone-app" style={{ padding: '6px 10px', height: '100%' }}>
          <div style={{ fontSize: 14.5, fontWeight: 600 }}>Đã BF.ADD: {n} mã</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
            {s.added.map((c) => (
              <span key={c} className="mono" style={{ fontSize: 11.5, padding: '1px 6px', border: '1px solid var(--tone)', borderRadius: 8 }}>
                {c}
              </span>
            ))}
          </div>
          <div style={{ marginTop: 8, fontSize: 13.5 }}>
            Bit 1: <b className="mono">{ones}</b>/{m} ({pct(ones / m)})
          </div>
          <div style={{ fontSize: 13.5 }}>
            Mã lạ trúng cả {k} bit: <b className="mono">{pct(fpNow)}</b>
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>= (bit 1 / m)^k</div>
        </div>
      </Html>
      <Html x={284} y={290} w={406} h={240}>
        <MiniTable
          title="BF.EXISTS"
          tone="kernel"
          head={['mã', 'bit:giá trị', 'kết quả']}
          rows={s.qs.slice(-5).map((q) => [<span key="c" style={{ whiteSpace: 'nowrap' }}>{q.code}</span>, q.bits, <span key="r" style={{ color: `var(--c-${q.tone})`, fontWeight: 600 }}>{q.res}</span>])}
          empty="(chưa kiểm tra)"
        />
      </Html>
      <Html x={704} y={290} w={236} h={240}>
        {s.panels.length ? (
          <PanelBox p={s.panels[0]} />
        ) : (
          <PanelBox
            p={{
              title: 'Công thức',
              lines: [
                `n=${n}, m=${m}, k=${k}`,
                `p ≈ (1−e^(−kn/m))^k`,
                `  = ${pct(Math.pow(1 - Math.exp((-k * n) / m), k))}`,
                `k tối ưu = (m/n)·ln2`,
                `  = ${n ? f2((m / n) * Math.LN2) : '–'}`,
              ],
              tone: 'muted',
            }}
          />
        )}
      </Html>
    </Stage>
  );
}

function HllView({ frame, inputs }: { frame: ViewProps<S>['frame']; inputs: ViewProps<S>['inputs'] }) {
  const s = frame.state;
  const m = HLL_M[sizeOf(inputs)];
  const b = Math.log2(m);
  const cols = Math.min(m, m === 256 ? 32 : 16);
  const rowsN = m / cols;
  const pitch = Math.min(52, 864 / cols);
  const cw = pitch - 4;
  const rowH = m === 256 ? 26 : 34;
  const ch = rowH - 4;
  const x0 = (960 - cols * pitch) / 2 + 2;
  const gy = 150;
  const gridBottom = gy + rowsN * rowH;
  const py = Math.max(gridBottom + 22, 300);
  const ph = 530 - py;
  const maxR = Math.max(1, ...s.regs);
  const hc = s.hcur;
  const bitsStr = hc ? hc.hash.toString(2).padStart(32, '0') : '';
  const bx = 330;
  const bp = 18;
  const panels = s.panels;

  return (
    <Stage label="Mô phỏng HyperLogLog">
      <Label x={20} y={30} size={18} weight={700}>
        HyperLogLog · m = {m} register · 6 bit mỗi register
      </Label>
      <Pill x={940 - textWidth(s.phase) - 14} y={14} text={s.phase} tone="app" solid />

      {hc && (
        <>
          <Mover key="tok" x={160} y={78}>
            <g className="tone-app">
              <rect x={-120} y={-20} width={240} height={40} rx={9} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 2 }} />
              <text x={0} y={5} textAnchor="middle" fontSize={14} fontWeight={700} className="mono">
                {`PFADD uv ${hc.id}`}
              </text>
            </g>
          </Mover>
          <Label x={bx} y={56} size={11} tone="muted" mono>
            hash 32 bit
          </Label>
          {bitsStr.split('').map((ch, i) => {
            const zone: Tone = i < b ? 'dns' : i < b + hc.rho - 1 ? 'danger' : i === b + hc.rho - 1 ? 'ok' : 'muted';
            return (
              <g key={`hb${i}`} className={`tone-${zone}`}>
                <rect x={bx + i * bp} y={64} width={bp - 2} height={22} rx={3} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: zone === 'muted' ? 0.8 : 1.6 }} />
                <text x={bx + i * bp + (bp - 2) / 2} y={79} textAnchor="middle" fontSize={11} className="mono">
                  {ch}
                </text>
              </g>
            );
          })}
          <Label x={bx} y={104} size={12} tone="dns" mono>
            {`${b} bit đầu → register j = ${hc.idx}`}
          </Label>
          <Label x={bx + 300} y={104} size={12} tone="danger" mono>
            {`${hc.rho - 1} số 0 rồi bit 1 → ρ = ${hc.rho}`}
          </Label>
        </>
      )}

      <Label x={x0} y={gy - 10} size={12} tone="muted" mono>
        {`register M[0..${m - 1}] (giữ max ρ)`}
      </Label>
      {s.regs.map((v, i) => {
        const x = x0 + (i % cols) * pitch;
        const y = gy + Math.floor(i / cols) * rowH;
        const cur = hc?.idx === i;
        const chg = s.hchanged.includes(i);
        const t: Tone = chg ? (s.phase === 'PFMERGE' ? 'dns' : 'ok') : cur ? 'kernel' : 'net';
        return (
          <g key={`r${i}`} className={`tone-${t}`}>
            <rect
              x={x}
              y={y}
              width={cw}
              height={ch}
              rx={4}
              style={{
                fill: 'var(--tone)',
                fillOpacity: v === 0 ? 0.04 : 0.12 + (0.55 * v) / maxR,
                stroke: 'var(--tone)',
                strokeWidth: cur || chg ? 2.6 : 1,
              }}
            />
            <text x={x + cw / 2} y={y + ch / 2 + 4} textAnchor="middle" fontSize={m === 256 ? 10 : 12} fontWeight={600} className="mono" style={{ fill: v ? 'var(--text)' : 'var(--muted)' }}>
              {v}
            </text>
          </g>
        );
      })}

      {panels.map((p, i) => {
        const w = (920 - (panels.length - 1) * 14) / panels.length;
        return (
          <Html key={`p${i}-${p.title}`} x={20 + i * (w + 14)} y={py} w={w} h={Math.min(ph, 170)}>
            <PanelBox p={p} />
          </Html>
        );
      })}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain(): ReactNode {
  return (
    <>
      <h2>Vì sao cần?</h2>
      <p>
        Hai câu hỏi rất hay gặp ở quy mô lớn: <b>"đã thấy x chưa?"</b> (mã giảm giá có tồn tại không, username đã dùng chưa, URL đã crawl chưa) và{' '}
        <b>"có bao nhiêu phần tử khác nhau?"</b> (DAU, số IP khác nhau, số sản phẩm được xem). Trả lời chính xác cần lưu mọi phần tử: hàng trăm MB tới
        hàng chục GB. Cấu trúc dữ liệu xác suất trả lời gần đúng, với sai số biết trước, trong vài KB tới vài MB.
      </p>

      <h2>Cách hoạt động</h2>
      <h3>Bloom filter</h3>
      <ul>
        <li>Mảng m bit toàn 0 và k hàm băm (thực tế: double hashing từ 2 giá trị băm).</li>
        <li>Thêm x: bật k bit tại các vị trí băm. Kiểm tra x: có bit nào 0 → chắc chắn không có; tất cả 1 → có thể có.</li>
        <li>
          Dương tính giả p ≈ (1 − e<sup>−kn/m</sup>)<sup>k</sup>; k tối ưu = (m/n)·ln2; ở k tối ưu, m/n = −ln p/(ln2)²: 1% → 9,6 bit/phần tử, 0,1% → 14,4.
        </li>
        <li>Không xoá được (dùng counting Bloom hoặc cuckoo filter), không đếm, không liệt kê.</li>
      </ul>
      <h3>HyperLogLog</h3>
      <ul>
        <li>m register. Băm x; b = log₂m bit đầu chọn register j; ρ = số bit 0 dẫn đầu của phần còn lại + 1; M[j] = max(M[j], ρ).</li>
        <li>
          Ước lượng E = α<sub>m</sub>·m² / Σ2<sup>−M[j]</sup> (trung bình điều hoà); vùng nhỏ dùng linear counting m·ln(m/V). Redis từ bản 5 dùng bộ
          ước lượng cải tiến của Otmar Ertl, cùng ý tưởng nhưng không cần các mốc hiệu chỉnh.
        </li>
        <li>Sai số chuẩn ≈ 1,04/√m. Gộp hai HLL = max từng register (PFMERGE), không mất độ chính xác.</li>
        <li>Redis: 16.384 register × 6 bit = 12 KB dense, sparse khi còn nhỏ; sai số chuẩn 0,81%.</li>
      </ul>

      <h2>So sánh</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>SET chính xác</th>
            <th>Bloom filter</th>
            <th>HyperLogLog</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Trả lời</td>
            <td>có x? đếm, liệt kê</td>
            <td>chắc chắn không / có thể có</td>
            <td>số phần tử khác nhau (xấp xỉ)</td>
          </tr>
          <tr>
            <td>Bộ nhớ cho 10 triệu phần tử</td>
            <td>~500–700 MB (Redis SET)</td>
            <td>~12 MB với 1% sai</td>
            <td>12 KB</td>
          </tr>
          <tr>
            <td>Sai</td>
            <td>không</td>
            <td>dương tính giả, không có âm tính giả</td>
            <td>±0,81% (1σ), hai chiều</td>
          </tr>
          <tr>
            <td>Xoá phần tử</td>
            <td>có</td>
            <td>không (cuckoo/counting thì có)</td>
            <td>không</td>
          </tr>
          <tr>
            <td>Gộp nhiều tập</td>
            <td>SUNION, tốn O(n)</td>
            <td>OR từng bit (cùng m, k)</td>
            <td>max từng register (PFMERGE)</td>
          </tr>
          <tr>
            <td>Lệnh Redis</td>
            <td>SADD, SISMEMBER, SCARD</td>
            <td>BF.RESERVE, BF.ADD, BF.EXISTS (RedisBloom)</td>
            <td>PFADD, PFCOUNT, PFMERGE</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          "Bloom filter không bao giờ âm tính giả" chỉ đúng khi mọi phần tử đều đã được thêm. Filter dựng từ snapshot, quên BF.ADD ở một đường ghi,
          hay tắt bit để "xoá" đều gây âm tính giả: từ chối mã hợp lệ.
        </li>
        <li>Chọn m theo số phần tử hiện tại thay vì tối đa: filter đầy dần, tỉ lệ sai tăng âm thầm. Theo dõi BF.INFO và tỉ lệ "BF nói có, DB nói không".</li>
        <li>Dùng Bloom filter thay cho ràng buộc UNIQUE: filter chỉ là lớp lọc nhanh, quyết định cuối vẫn ở DB.</li>
        <li>Cộng PFCOUNT của từng ngày để ra số tuần: đếm trùng. Dùng PFMERGE hoặc PFCOUNT nhiều key.</li>
        <li>Lấy giao bằng A + B − (A∪B) khi giao rất nhỏ: sai số còn lớn hơn kết quả.</li>
        <li>Không chuẩn hoá id trước khi PFADD/BF.ADD: hoa/thường, khoảng trắng tạo ra phần tử "khác nhau".</li>
        <li>Quên rằng HLL nhỏ ở dạng sparse: benchmark với 100 user rồi tính bộ nhớ cho 1 triệu key sẽ sai, mỗi key đủ lớn là 12 KB.</li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`redis-cli PFADD uv:2025-06-01 u:1 u:2 u:3      # (integer) 1
redis-cli PFCOUNT uv:2025-06-01                 # (integer) 3
redis-cli MEMORY USAGE uv:2025-06-01            # nhỏ (sparse) → ~12 KB (dense)
redis-cli CONFIG GET hll-sparse-max-bytes       # 3000
redis-cli PFMERGE uv:week uv:2025-06-0{1..7}

# RedisBloom (Redis Stack, hoặc có sẵn trong Redis 8)
redis-cli BF.RESERVE bf:coupons 0.01 1000000
redis-cli BF.ADD bf:coupons SALE10
redis-cli BF.EXISTS bf:coupons GIAM50           # 0 = chắc chắn không
redis-cli BF.INFO bf:coupons                    # capacity, số lớp, số phần tử`}</code>
      </pre>
      <ul>
        <li>
          LSM: RocksDB <code>BlockBasedTableOptions::filter_policy = NewBloomFilterPolicy(10)</code>; Cassandra <code>bloom_filter_fp_chance</code>. Xem{' '}
          <a href="#/lesson/lsm-tree">LSM-tree</a>.
        </li>
        <li>
          Thư viện trong process: Guava <code>BloomFilter.create(funnel, 1_000_000, 0.01)</code>, Go <code>bits-and-blooms/bloom</code>; HLL:
          ClickHouse <code>uniq()</code>/<code>uniqHLL12()</code>, PostgreSQL extension <code>postgresql-hll</code>, Spark{' '}
          <code>approx_count_distinct</code>.
        </li>
        <li>
          Liên quan: <a href="#/lesson/hash-table">hash table</a> (cùng nền tảng băm), <a href="#/lesson/cache-aside">cache-aside</a> và{' '}
          <a href="#/lesson/cache-stampede">cache stampede</a> (bảo vệ DB khỏi truy vấn thừa), <a href="#/lesson/ad-click-aggregation">tổng hợp click quảng cáo</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'bloom-hll',
  section: 'dsa',
  order: 806,
  level: 'Middle',
  title: 'Bloom filter & HyperLogLog',
  short: 'Bloom & HLL',
  summary:
    'Trả lời "đã thấy chưa?" và "có bao nhiêu phần tử khác nhau?" cho hàng tỉ phần tử chỉ với vài KB: đánh đổi độ chính xác lấy bộ nhớ, dương tính giả và sai số.',
  code: [
    { name: 'app', lang: 'go', source: '', variants: APP, caption: 'Code ứng dụng: chặn mã rác bằng Bloom, đếm user bằng HLL' },
    { name: 'algo.txt', lang: 'text', source: ALGO, caption: 'Thuật toán và công thức' },
  ],
  inputs: [
    {
      key: 'ds',
      label: 'Cấu trúc',
      type: 'select',
      options: [
        { value: 'bloom', label: 'Bloom filter (đã thấy chưa?)' },
        { value: 'hll', label: 'HyperLogLog (bao nhiêu khác nhau?)' },
      ],
    },
    {
      key: 'size',
      label: 'Kích thước m',
      type: 'select',
      options: [
        { value: 'small', label: 'Nhỏ: Bloom 16 bit · HLL 16 register' },
        { value: 'mid', label: 'Vừa: Bloom 32 bit · HLL 64 register' },
        { value: 'large', label: 'Lớn: Bloom 64 bit · HLL 256 register' },
      ],
    },
    { key: 'k', label: 'Số hàm băm k (Bloom)', type: 'range', min: 1, max: 4, hint: 'Chỉ dùng cho Bloom filter' },
    { key: 'n', label: 'Số phần tử thêm vào', type: 'range', min: 4, max: 10, hint: 'Bloom: số mã · HLL: nghìn user khác nhau' },
  ],
  defaults: { ds: 'bloom', size: 'mid', k: 3, n: 6 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Phần tử đang thêm / bit vừa bật' },
    { tone: 'kernel', label: 'Bit đã là 1 / phần tử đang kiểm tra' },
    { tone: 'danger', label: 'Bit 0 chặn lại / sai' },
    { tone: 'dns', label: 'Bit chọn register / register lấy từ PFMERGE' },
    { tone: 'net', label: 'Register HLL' },
  ],
};

export default lesson;
