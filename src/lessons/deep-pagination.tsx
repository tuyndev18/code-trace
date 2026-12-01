import type { CSSProperties } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strategy = 'cap' | 'deferred' | 'keyset';
type Method = 'offset' | 'deferred' | 'keyset';
type Idx = 'none' | 'category' | 'wrong' | 'composite' | 'covering';
type Panel = 'arch' | 'explain' | 'curve' | 'walk' | 'idx' | 'shift' | 'count' | 'compare';
type Shift = 'tie' | 'insert' | 'delete';

const N = 20_000_000; // dòng trong products
const CAT = 2_000_000; // dòng của category 7
const PAGE = 20;
const MAX_PAGE = 500;
const USERS = 300; // request/giây vào trang danh sách (trang 1–5)
const BOT = 6; // request/giây crawler đi trang sâu
const VCPU = 8;
const POOLT = 80; // 4 instance × 20
const BASE = 1.2; // core: phần tải còn lại của shop
const DEPTHS = [1, 100, 5000, 50000];

const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const dec = (n: number, d = 1) => n.toFixed(d).replace('.', ',');
const msText = (ms: number) => (ms < 1 ? `${dec(ms, 2)} ms` : ms < 10 ? `${dec(ms)} ms` : ms < 1000 ? `${Math.round(ms)} ms` : `${dec(ms / 1000)} s`);
const msTone = (ms: number): Tone => (ms >= 500 ? 'danger' : ms >= 50 ? 'kernel' : 'ok');

interface Plan {
  ms: number;
  idxRows: number; // mục index đã đọc
  heapRows: number; // tuple heap đã đọc
  node: string;
  sortNote: string | null;
  buffers: number;
}

/**
 * Mô hình tay (Postgres 16, dữ liệu nằm phần lớn trong RAM), chỉ để so sánh tương đối:
 *  - Index Scan: ~1,6 µs mỗi dòng (mục index + nhảy sang heap + kiểm tra MVCC).
 *  - Index Only Scan: ~0,25 µs mỗi mục (0,3 µs với index phủ, rộng hơn).
 *  - Không có index đúng: quét/sort cả danh mục hoặc cả bảng.
 */
function plan(m: Method, page: number, idx: Idx): Plan {
  const off = (page - 1) * PAGE;
  const need = off + PAGE;
  const big = need > 10000;
  const sortCost = m === 'keyset' ? 1 : big ? need * 0.0009 : 2;
  const sortNote = m === 'keyset' ? 'top-N heapsort · 20 dòng' : big ? `external merge · Disk ${fmt(Math.max(1, need * 0.00011))} MB` : `top-N heapsort · ${fmt(need)} dòng`;
  if (idx === 'none') return { ms: 2600 + sortCost, idxRows: 0, heapRows: N, node: 'Parallel Seq Scan on products', sortNote, buffers: 1_150_000 };
  if (idx === 'category') return { ms: 1400 + sortCost, idxRows: CAT, heapRows: CAT, node: 'Bitmap Heap Scan on products', sortNote, buffers: 415_000 };
  if (idx === 'wrong') {
    if (m === 'keyset') return { ms: 0.8, idxRows: 210, heapRows: 21, node: 'Index Scan using idx_price_cat', sortNote: null, buffers: 26 };
    return { ms: 0.3 + need * 10 * 0.00025 + need * 0.0016, idxRows: need * 10, heapRows: need, node: 'Index Scan using idx_price_cat', sortNote: null, buffers: Math.ceil((need * 10) / 300) + need };
  }
  if (idx === 'composite') {
    if (m === 'keyset') return { ms: 0.35, idxRows: 21, heapRows: 21, node: 'Index Scan using idx_cat_price_id', sortNote: null, buffers: 25 };
    if (m === 'deferred')
      return { ms: 0.45 + need * 0.00025, idxRows: need, heapRows: PAGE, node: 'Index Only Scan using idx_cat_price_id', sortNote: null, buffers: Math.ceil(need / 300) + 3 + PAGE * 4 };
    return { ms: 0.3 + need * 0.0016, idxRows: need, heapRows: need, node: 'Index Scan using idx_cat_price_id', sortNote: null, buffers: Math.ceil(need / 300) + need };
  }
  if (m === 'keyset') return { ms: 0.25, idxRows: 21, heapRows: 0, node: 'Index Only Scan using idx_cat_price_id_cov', sortNote: null, buffers: 5 };
  return {
    ms: 0.3 + need * 0.0003 + (m === 'deferred' ? 0.1 : 0),
    idxRows: need,
    heapRows: m === 'deferred' ? PAGE : 0,
    node: 'Index Only Scan using idx_cat_price_id_cov',
    sortNote: null,
    buffers: Math.ceil(need / 110) + 3 + (m === 'deferred' ? PAGE * 4 : 0),
  };
}

interface Load {
  cpu: number;
  busy: number; // core đang bận
  used: number; // connection đang dùng (cả cụm)
  wait: number; // request chờ connection
  p99: number; // ms, người dùng trang 1–5
  err: number; // %
}

function load(m: Method, page: number, idx: Idx, bot = BOT): Load {
  const u = plan(m, 1, idx);
  const d = plan(m, page, idx);
  const busy = BASE + (USERS * u.ms) / 1000 + (bot * d.ms) / 1000;
  const util = busy / VCPU;
  const base = 25 + u.ms * 2;
  if (util >= 1) {
    return { cpu: 100, busy, used: POOLT, wait: Math.round(Math.min(900, (util - 1) * 300)), p99: 3000, err: Math.min(95, Math.round((1 - 1 / util) * 100)) };
  }
  const used = Math.min(POOLT, Math.round((USERS * (u.ms + 8) + bot * (d.ms + 8)) / 1000) + 4);
  const p99 = util >= 0.8 ? base * (1 + (util - 0.8) * 40) : base + (util > 0.5 ? 20 : 0);
  return { cpu: Math.max(9, Math.round(util * 100)), busy, used, wait: 0, p99: Math.round(p99), err: 0 };
}

const METHOD_OF: Record<Strategy, Method> = { cap: 'offset', deferred: 'deferred', keyset: 'keyset' };
const NAME: Record<Strategy, string> = {
  cap: 'Cách 1: OFFSET + chặn trang 500',
  deferred: 'Cách 2: deferred join',
  keyset: 'Cách 3: keyset (cursor)',
};
const IDX_NAME: Record<Idx, string> = {
  none: '(không)',
  category: 'idx_cat',
  wrong: 'idx_price_cat',
  composite: 'idx_cat_price_id',
  covering: 'idx_cat_price_id_cov',
};
const IDX_COLS: Record<Idx, string> = {
  none: 'không có',
  category: '(category_id)',
  wrong: '(price, category_id)',
  composite: '(category_id, price, id)',
  covering: '+ INCLUDE (name, thumb)',
};
const IDX_SIZE: Record<Idx, string> = { none: '—', category: '0,45 GB', wrong: '0,6 GB', composite: '0,8 GB', covering: '3,2 GB' };
const COUNT_MS: Record<Idx, number> = { none: 2600, category: 190, wrong: 2400, composite: 240, covering: 600 };
const CAP_MS: Record<Idx, number> = { none: 15, category: 4, wrong: 25, composite: 2, covering: 3 };

/* ---------------- Code ---------------- */

const CATALOG: CodeFile['variants'] = {
  go: {
    file: 'catalog.go',
    source: `// catalog.go: GET /products?cat=7&sort=price (net/http + pgx v5 + go-redis v9)
const pageSize = 20

// ❌ Ngây thơ: LIMIT/OFFSET theo số trang + tổng số trang
func listOffset(ctx context.Context, cat, page int) (*Page, error) { «naive»
	key := fmt.Sprintf("count:cat:%d", cat)
	total, err := rdb.Get(ctx, key).Int64() «nCount»
	if err == redis.Nil { // miss: đếm 2 triệu dòng (~240 ms) rồi cache 10 phút «nCount»
		db.QueryRow(ctx, "SELECT count(*) FROM products WHERE category_id = $1", cat).Scan(&total) «nCount»
		rdb.Set(ctx, key, total, 10*time.Minute)
	}
	rows, _ := db.Query(ctx, \`SELECT id, name, price, thumb_url FROM products
		WHERE category_id = $1 ORDER BY price, id
		LIMIT $2 OFFSET $3\`, cat, pageSize, (page-1)*pageSize) // trang 50.000: đọc 1.000.000 dòng rồi bỏ «nOffset»
	items, err := pgx.CollectRows(rows, pgx.RowToStructByName[Item])
	return &Page{Items: items, Total: total, Pages: (total + pageSize - 1) / pageSize}, err
}

// ✅ Cách 1: chặn độ sâu, OFFSET tối đa 10.000
const maxPage = 500 «guard»

func checkPage(page int) error { «guard»
	if page < 1 || page > maxPage {
		return ErrPageTooDeep // 400: "hãy lọc thêm hoặc đổi chiều sắp xếp" «guard»
	}
	return nil
}

// ✅ Cách 2: deferred join: OFFSET chạy trên index (chỉ lấy id), heap chỉ đọc 20 dòng
const deferredSQL = \`SELECT p.id, p.name, p.price, p.thumb_url «deferred»
FROM (SELECT id, price FROM products WHERE category_id = $1
      ORDER BY price, id LIMIT $2 OFFSET $3) k «deferred»
JOIN products p ON p.id = k.id
ORDER BY k.price, k.id\`

// ✅ Cách 3: keyset: cursor = (price, id) của dòng cuối trang trước
type Cursor struct { «cursor»
	Price string \`json:"p"\` // numeric giữ dạng chuỗi, không qua float64 «cursor»
	ID    int64  \`json:"i"\`
}

func listKeyset(ctx context.Context, cat int, after Cursor) (*Page, error) { «keyset»
	rows, _ := db.Query(ctx, \`SELECT id, name, price, thumb_url FROM products
		WHERE category_id = $1 AND (price, id) > ($2::numeric, $3) «kNext»
		ORDER BY price, id LIMIT $4\`, cat, after.Price, after.ID, pageSize+1) // lấy 21 dòng «hasMore»
	items, err := pgx.CollectRows(rows, pgx.RowToStructByName[Item])
	if err != nil {
		return nil, err
	}
	p := &Page{HasMore: len(items) > pageSize} // có dòng thứ 21 → còn trang sau, không cần COUNT «hasMore»
	if p.HasMore {
		items = items[:pageSize]
		last := items[pageSize-1]
		p.Next = sign(Cursor{last.Price, last.ID}) // base64url + HMAC: client không sửa được «cursor»
	}
	p.Items = items
	return p, nil
}

// Trang trước: đi ngược index từ dòng ĐẦU trang hiện tại, rồi đảo lại thứ tự
const prevSQL = \`SELECT * FROM ( «kPrev»
  SELECT id, name, price, thumb_url FROM products
  WHERE category_id = $1 AND (price, id) < ($2::numeric, $3)
  ORDER BY price DESC, id DESC LIMIT $4) t «kPrev»
ORDER BY price, id\`

// ✅ Đếm có trần: tối đa 10.001 dòng rồi hiện "10.000+"
const countCapSQL = \`SELECT count(*) FROM ( «countCap»
  SELECT 1 FROM products WHERE category_id = $1 LIMIT 10001) t\` «countCap»
`,
  },
  node: {
    file: 'catalog.ts',
    source: `// catalog.ts: GET /products?cat=7&sort=price (express + pg + ioredis)
const PAGE = 20;

// ❌ Ngây thơ: LIMIT/OFFSET theo số trang + tổng số trang
async function listOffset(cat: number, page: number) { «naive»
  let total = Number(await redis.get(\`count:cat:\${cat}\`)); «nCount»
  if (!total) { // miss: đếm 2 triệu dòng (~240 ms) rồi cache 10 phút «nCount»
    const r = await pool.query("SELECT count(*)::int AS n FROM products WHERE category_id = $1", [cat]); «nCount»
    total = r.rows[0].n;
    await redis.set(\`count:cat:\${cat}\`, total, "EX", 600);
  }
  const { rows } = await pool.query(
    \`SELECT id, name, price, thumb_url FROM products
     WHERE category_id = $1 ORDER BY price, id
     LIMIT $2 OFFSET $3\`, [cat, PAGE, (page - 1) * PAGE]); // trang 50.000: đọc 1.000.000 dòng rồi bỏ «nOffset»
  return { items: rows, total, pages: Math.ceil(total / PAGE) };
}

// ✅ Cách 1: chặn độ sâu, OFFSET tối đa 10.000
const MAX_PAGE = 500; «guard»
function checkPage(page: number) { «guard»
  if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE)
    throw new HttpError(400, "Trang quá sâu: hãy lọc thêm"); «guard»
}

// ✅ Cách 2: deferred join: OFFSET chạy trên index (chỉ lấy id), heap chỉ đọc 20 dòng
const DEFERRED_SQL = \`SELECT p.id, p.name, p.price, p.thumb_url «deferred»
FROM (SELECT id, price FROM products WHERE category_id = $1
      ORDER BY price, id LIMIT $2 OFFSET $3) k «deferred»
JOIN products p ON p.id = k.id
ORDER BY k.price, k.id\`;

// ✅ Cách 3: keyset: cursor = (price, id) của dòng cuối trang trước
type Cursor = { p: string; i: string }; // pg trả numeric/bigint dạng chuỗi: giữ nguyên, đừng ép Number «cursor»

async function listKeyset(cat: number, after: Cursor) { «keyset»
  const { rows } = await pool.query(
    \`SELECT id, name, price, thumb_url FROM products
     WHERE category_id = $1 AND (price, id) > ($2::numeric, $3::bigint) «kNext»
     ORDER BY price, id LIMIT $4\`, [cat, after.p, after.i, PAGE + 1]); // lấy 21 dòng «hasMore»
  const hasMore = rows.length > PAGE; // có dòng thứ 21 → còn trang sau, không cần COUNT «hasMore»
  const items = rows.slice(0, PAGE);
  const last = items[items.length - 1];
  return { items, hasMore, next: hasMore ? sign({ p: last.price, i: last.id }) : null }; // base64url + HMAC «cursor»
}

// Trang trước: đi ngược index từ dòng ĐẦU trang hiện tại, rồi đảo lại thứ tự
const PREV_SQL = \`SELECT * FROM ( «kPrev»
  SELECT id, name, price, thumb_url FROM products
  WHERE category_id = $1 AND (price, id) < ($2::numeric, $3::bigint)
  ORDER BY price DESC, id DESC LIMIT $4) t «kPrev»
ORDER BY price, id\`;

// ✅ Đếm có trần: tối đa 10.001 dòng rồi hiện "10.000+"
const COUNT_CAP_SQL = \`SELECT count(*)::int AS n FROM ( «countCap»
  SELECT 1 FROM products WHERE category_id = $1 LIMIT 10001) t\`; «countCap»
`,
  },
  java: {
    file: 'CatalogService.java',
    source: `// CatalogService.java: GET /products?cat=7&sort=price (Spring Boot + JdbcTemplate)
@Service
class CatalogService {
  static final int PAGE = 20;
  @Autowired JdbcTemplate jdbc;
  @Autowired StringRedisTemplate redis;

  // ❌ Ngây thơ: LIMIT/OFFSET theo số trang + tổng số trang
  Page listOffset(int cat, int page) { «naive»
    String key = "count:cat:" + cat;
    String cached = redis.opsForValue().get(key); «nCount»
    long total = cached != null ? Long.parseLong(cached) «nCount»
        : jdbc.queryForObject("SELECT count(*) FROM products WHERE category_id = ?", Long.class, cat); // ~240 ms «nCount»
    if (cached == null) redis.opsForValue().set(key, String.valueOf(total), Duration.ofMinutes(10));
    List<Item> items = jdbc.query("""
        SELECT id, name, price, thumb_url FROM products
        WHERE category_id = ? ORDER BY price, id
        LIMIT ? OFFSET ?""", ITEM, cat, PAGE, (page - 1) * PAGE); // trang 50.000: đọc 1.000.000 dòng rồi bỏ «nOffset»
    return new Page(items, total, (total + PAGE - 1) / PAGE);
  }

  // ✅ Cách 1: chặn độ sâu, OFFSET tối đa 10.000
  static final int MAX_PAGE = 500; «guard»
  static void checkPage(int page) { «guard»
    if (page < 1 || page > MAX_PAGE)
      throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Trang quá sâu: hãy lọc thêm"); «guard»
  }

  // ✅ Cách 2: deferred join: OFFSET chạy trên index (chỉ lấy id), heap chỉ đọc 20 dòng
  static final String DEFERRED_SQL = """
      SELECT p.id, p.name, p.price, p.thumb_url «deferred»
      FROM (SELECT id, price FROM products WHERE category_id = ?
            ORDER BY price, id LIMIT ? OFFSET ?) k «deferred»
      JOIN products p ON p.id = k.id
      ORDER BY k.price, k.id""";

  // ✅ Cách 3: keyset: cursor = (price, id) của dòng cuối trang trước
  record Cursor(BigDecimal p, long i) {} // BigDecimal: không mất chính xác như double «cursor»

  Page listKeyset(int cat, Cursor after) { «keyset»
    List<Item> rows = jdbc.query("""
        SELECT id, name, price, thumb_url FROM products
        WHERE category_id = ? AND (price, id) > (?, ?) «kNext»
        ORDER BY price, id LIMIT ?""", ITEM, cat, after.p(), after.i(), PAGE + 1); // lấy 21 dòng «hasMore»
    boolean hasMore = rows.size() > PAGE; // có dòng thứ 21 → còn trang sau, không cần COUNT «hasMore»
    List<Item> items = hasMore ? rows.subList(0, PAGE) : rows;
    Item last = items.isEmpty() ? null : items.get(items.size() - 1);
    String next = hasMore ? cursors.sign(new Cursor(last.price(), last.id())) : null; // base64url + HMAC «cursor»
    return Page.keyset(items, hasMore, next);
  }

  // Trang trước: đi ngược index từ dòng ĐẦU trang hiện tại, rồi đảo lại thứ tự
  static final String PREV_SQL = """
      SELECT * FROM ( «kPrev»
        SELECT id, name, price, thumb_url FROM products
        WHERE category_id = ? AND (price, id) < (?, ?)
        ORDER BY price DESC, id DESC LIMIT ?) t «kPrev»
      ORDER BY price, id""";

  // ✅ Đếm có trần: tối đa 10.001 dòng rồi hiện "10.000+"
  static final String COUNT_CAP_SQL = """
      SELECT count(*) FROM ( «countCap»
        SELECT 1 FROM products WHERE category_id = ? LIMIT 10001) t"""; «countCap»
}
`,
  },
  csharp: {
    file: 'CatalogService.cs',
    source: `// CatalogService.cs: GET /products?cat=7&sort=price (ASP.NET Core + Npgsql + Dapper)
public class CatalogService(NpgsqlDataSource ds, IDatabase redis, CursorSigner cursors)
{
    const int PageSize = 20;

    // ❌ Ngây thơ: LIMIT/OFFSET theo số trang + tổng số trang
    public async Task<PageDto> ListOffset(int cat, int page) { «naive»
        await using var db = await ds.OpenConnectionAsync();
        var cached = await redis.StringGetAsync($"count:cat:{cat}"); «nCount»
        long total = cached.HasValue ? (long)cached «nCount»
            : await db.ExecuteScalarAsync<long>("SELECT count(*) FROM products WHERE category_id = @cat", new { cat }); // ~240 ms «nCount»
        if (!cached.HasValue) await redis.StringSetAsync($"count:cat:{cat}", total, TimeSpan.FromMinutes(10));
        var items = await db.QueryAsync<Item>("""
            SELECT id, name, price, thumb_url FROM products
            WHERE category_id = @cat ORDER BY price, id
            LIMIT @size OFFSET @off
            """, new { cat, size = PageSize, off = (page - 1) * PageSize }); // trang 50.000: đọc 1.000.000 dòng rồi bỏ «nOffset»
        return new PageDto(items.AsList(), total, (total + PageSize - 1) / PageSize);
    }

    // ✅ Cách 1: chặn độ sâu, OFFSET tối đa 10.000
    const int MaxPage = 500; «guard»
    static void CheckPage(int page) { «guard»
        if (page is < 1 or > MaxPage)
            throw new BadHttpRequestException("Trang quá sâu: hãy lọc thêm"); // 400 «guard»
    }

    // ✅ Cách 2: deferred join: OFFSET chạy trên index (chỉ lấy id), heap chỉ đọc 20 dòng
    const string DeferredSql = """
        SELECT p.id, p.name, p.price, p.thumb_url «deferred»
        FROM (SELECT id, price FROM products WHERE category_id = @cat
              ORDER BY price, id LIMIT @size OFFSET @off) k «deferred»
        JOIN products p ON p.id = k.id
        ORDER BY k.price, k.id
        """;

    // ✅ Cách 3: keyset: cursor = (price, id) của dòng cuối trang trước
    public record Cursor(decimal P, long I); // decimal: không mất chính xác như double «cursor»

    public async Task<PageDto> ListKeyset(int cat, Cursor after) { «keyset»
        await using var db = await ds.OpenConnectionAsync();
        var rows = (await db.QueryAsync<Item>("""
            SELECT id, name, price, thumb_url FROM products
            WHERE category_id = @cat AND (price, id) > (@p, @i) «kNext»
            ORDER BY price, id LIMIT @lim
            """, new { cat, p = after.P, i = after.I, lim = PageSize + 1 })).AsList(); // lấy 21 dòng «hasMore»
        var hasMore = rows.Count > PageSize; // có dòng thứ 21 → còn trang sau, không cần COUNT «hasMore»
        var items = rows.Take(PageSize).ToList();
        var next = hasMore ? cursors.Sign(new Cursor(items[^1].Price, items[^1].Id)) : null; // base64url + HMAC «cursor»
        return PageDto.Keyset(items, hasMore, next);
    }

    // Trang trước: đi ngược index từ dòng ĐẦU trang hiện tại, rồi đảo lại thứ tự
    const string PrevSql = """
        SELECT * FROM ( «kPrev»
          SELECT id, name, price, thumb_url FROM products
          WHERE category_id = @cat AND (price, id) < (@p, @i)
          ORDER BY price DESC, id DESC LIMIT @lim) t «kPrev»
        ORDER BY price, id
        """;

    // ✅ Đếm có trần: tối đa 10.001 dòng rồi hiện "10.000+"
    const string CountCapSql = """
        SELECT count(*) FROM ( «countCap»
          SELECT 1 FROM products WHERE category_id = @cat LIMIT 10001) t «countCap»
        """;
}
`,
  },
  rust: {
    file: 'catalog.rs',
    source: `// catalog.rs: GET /products?cat=7&sort=price (axum + sqlx + redis-rs)
const PAGE: i64 = 20;

// ❌ Ngây thơ: LIMIT/OFFSET theo số trang + tổng số trang
async fn list_offset(db: &PgPool, r: &mut ConnectionManager, cat: i32, page: i64) -> anyhow::Result<PageDto> { «naive»
    let key = format!("count:cat:{cat}");
    let total: i64 = match r.get::<_, Option<i64>>(&key).await? { «nCount»
        Some(n) => n,
        None => { // miss: đếm 2 triệu dòng (~240 ms) rồi cache 10 phút «nCount»
            let n: i64 = sqlx::query_scalar("SELECT count(*) FROM products WHERE category_id = $1")
                .bind(cat).fetch_one(db).await?; «nCount»
            r.set_ex::<_, _, ()>(&key, n, 600).await?;
            n
        }
    };
    let items: Vec<Item> = sqlx::query_as(
        "SELECT id, name, price, thumb_url FROM products
         WHERE category_id = $1 ORDER BY price, id
         LIMIT $2 OFFSET $3")
        .bind(cat).bind(PAGE).bind((page - 1) * PAGE) // trang 50.000: đọc 1.000.000 dòng rồi bỏ «nOffset»
        .fetch_all(db).await?;
    Ok(PageDto { items, total: Some(total), pages: Some((total + PAGE - 1) / PAGE), ..Default::default() })
}

// ✅ Cách 1: chặn độ sâu, OFFSET tối đa 10.000
const MAX_PAGE: i64 = 500; «guard»
fn check_page(page: i64) -> Result<(), ApiError> { «guard»
    if !(1..=MAX_PAGE).contains(&page) {
        return Err(ApiError::BadRequest("Trang quá sâu: hãy lọc thêm")); // 400 «guard»
    }
    Ok(())
}

// ✅ Cách 2: deferred join: OFFSET chạy trên index (chỉ lấy id), heap chỉ đọc 20 dòng
const DEFERRED_SQL: &str = "SELECT p.id, p.name, p.price, p.thumb_url «deferred»
FROM (SELECT id, price FROM products WHERE category_id = $1
      ORDER BY price, id LIMIT $2 OFFSET $3) k «deferred»
JOIN products p ON p.id = k.id
ORDER BY k.price, k.id";

// ✅ Cách 3: keyset: cursor = (price, id) của dòng cuối trang trước
#[derive(Serialize, Deserialize)]
struct Cursor { p: BigDecimal, i: i64 } // BigDecimal: không mất chính xác như f64 «cursor»

async fn list_keyset(db: &PgPool, cat: i32, after: Cursor) -> anyhow::Result<PageDto> { «keyset»
    let mut items: Vec<Item> = sqlx::query_as(
        "SELECT id, name, price, thumb_url FROM products
         WHERE category_id = $1 AND (price, id) > ($2, $3) «kNext»
         ORDER BY price, id LIMIT $4")
        .bind(cat).bind(&after.p).bind(after.i).bind(PAGE + 1) // lấy 21 dòng «hasMore»
        .fetch_all(db).await?;
    let has_more = items.len() as i64 > PAGE; // có dòng thứ 21 → còn trang sau, không cần COUNT «hasMore»
    items.truncate(PAGE as usize);
    let next = match (has_more, items.last()) {
        (true, Some(l)) => Some(sign(&Cursor { p: l.price.clone(), i: l.id })), // base64url + HMAC «cursor»
        _ => None,
    };
    Ok(PageDto { items, has_more, next, ..Default::default() })
}

// Trang trước: đi ngược index từ dòng ĐẦU trang hiện tại, rồi đảo lại thứ tự
const PREV_SQL: &str = "SELECT * FROM ( «kPrev»
  SELECT id, name, price, thumb_url FROM products
  WHERE category_id = $1 AND (price, id) < ($2, $3)
  ORDER BY price DESC, id DESC LIMIT $4) t «kPrev»
ORDER BY price, id";

// ✅ Đếm có trần: tối đa 10.001 dòng rồi hiện "10.000+"
const COUNT_CAP_SQL: &str = "SELECT count(*) FROM ( «countCap»
  SELECT 1 FROM products WHERE category_id = $1 LIMIT 10001) t"; «countCap»
`,
  },
};

const SQL = `-- catalog.sql: PostgreSQL 16 · 20 triệu sản phẩm
CREATE TABLE products (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  category_id int           NOT NULL,
  name        text          NOT NULL,
  price       numeric(12,2) NOT NULL,  -- NOT NULL: keyset khỏi lo NULL
  thumb_url   text,
  description text,                    -- ~1 KB, nằm ở TOAST
  updated_at  timestamptz   NOT NULL DEFAULT now()
);
-- 20.000.000 dòng · heap ~9 GB · category 7 có 2.000.000 dòng

-- Query ngây thơ ở trang 50.000
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, name, price, thumb_url FROM products
WHERE category_id = 7
ORDER BY price, id
LIMIT 20 OFFSET 999980;

-- Index: cột lọc bằng (=) trước, rồi đúng các cột ORDER BY, cuối là id
CREATE INDEX CONCURRENTLY idx_cat_price_id
  ON products (category_id, price, id);
-- Sai thứ tự: phải lướt qua cả các danh mục khác
CREATE INDEX CONCURRENTLY idx_price_cat ON products (price, category_id);
-- Index phủ: thêm cột trả về để Index Only Scan (không đọc heap)
CREATE INDEX CONCURRENTLY idx_cat_price_id_cov
  ON products (category_id, price, id) INCLUDE (name, thumb_url);
VACUUM (ANALYZE) products;  -- visibility map mới → Heap Fetches: 0

-- Deferred join: OFFSET trên index (chỉ id), heap chỉ 20 dòng
SELECT p.id, p.name, p.price, p.thumb_url
FROM (SELECT id, price FROM products WHERE category_id = 7
      ORDER BY price, id LIMIT 20 OFFSET 999980) k
JOIN products p ON p.id = k.id
ORDER BY k.price, k.id;

-- Keyset: trang sau dòng cuối (price, id) = (1290000.00, 8812345)
SELECT id, name, price, thumb_url FROM products
WHERE category_id = 7 AND (price, id) > (1290000.00, 8812345)
ORDER BY price, id
LIMIT 21;

-- Keyset: trang trước dòng đầu, đi ngược index rồi đảo lại
SELECT * FROM (
  SELECT id, name, price, thumb_url FROM products
  WHERE category_id = 7 AND (price, id) < (1250000.00, 7700001)
  ORDER BY price DESC, id DESC LIMIT 20
) t ORDER BY price, id;

-- Đếm: chính xác (đắt) / có trần / ước lượng
SELECT count(*) FROM products WHERE category_id = 7;
SELECT count(*) FROM (SELECT 1 FROM products WHERE category_id = 7 LIMIT 10001) t;
EXPLAIN (FORMAT JSON) SELECT 1 FROM products WHERE category_id = 7; -- "Plan Rows"
SELECT reltuples::bigint FROM pg_class WHERE relname = 'products';

-- Vận hành: query nào ăn nhiều thời gian DB nhất
SELECT calls, round(mean_exec_time) AS avg_ms, rows, left(query, 60)
FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 5;
ALTER ROLE api SET statement_timeout = '2s';
`;

const lineOf = (src: string, needle: string) => src.split('\n').findIndex((l) => l.includes(needle)) + 1;
const Q = (needle: string, end?: string) => `catalog.sql:${lineOf(SQL, needle)}${end ? `-${lineOf(SQL, end)}` : ''}`;

/* ---------------- State ---------------- */

interface Cur {
  m: Method;
  page: number;
  idx: Idx;
  back?: boolean;
}
interface Arch {
  bot: number;
  page: number;
  note: string;
}
interface S {
  head: string;
  phase: { text: string; tone: Tone };
  panel: Panel;
  req: { line: string; sub: string; tone: Tone };
  cur: Cur | null;
  db: Load;
  arch: Arch;
  pageTile: string;
  shift: Shift;
  idxHl: Idx;
  hl: Strategy | 'naive';
  caption: string;
  verdict: { text: string; tone: Tone } | null;
}

function parseMethod(v: unknown): Strategy {
  return v === 'cap' || v === 'deferred' ? v : 'keyset';
}
function parsePage(v: unknown): number {
  const n = Number(v);
  return DEPTHS.includes(n) ? n : 50000;
}
function parseIdx(v: unknown): Idx {
  return v === 'none' || v === 'category' || v === 'wrong' || v === 'covering' ? v : 'composite';
}

const CURSOR = 'eyJwIjoiMTI5MDAwMC4wMCIsImkiOjg4MTIzNDV9.Hk3';

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const strategy = parseMethod(inputs.method);
  const page = parsePage(inputs.depth);
  const idx = parseIdx(inputs.index);
  const off = (page - 1) * PAGE;
  const p1 = plan('offset', 1, idx);
  const pN = plan('offset', page, idx);
  const nv = load('offset', page, idx);
  const calm = load('offset', 1, idx, 0);
  const goodIdx = idx === 'composite' || idx === 'covering';
  const ratio = pN.ms / p1.ms;
  const m = METHOD_OF[strategy];
  const effPage = strategy === 'cap' ? Math.min(page, MAX_PAGE) : page;
  const fx = plan(m, effPage, idx);
  const fl = load(m, effPage, idx);

  const r = recorder<S>({
    head: 'Catalog · danh mục Điện thoại · 2.000.000 sản phẩm',
    phase: { text: 'Bài toán', tone: 'dns' },
    panel: 'arch',
    req: { line: 'GET /products?cat=7&sort=price&page=1', sub: 'trang 1 · 20 sản phẩm rẻ nhất', tone: 'app' },
    cur: null,
    db: calm,
    arch: { bot: 0, page: 1, note: `${USERS} req/s vào trang danh sách, 95% ở trang 1–5` },
    pageTile: '1',
    shift: 'insert',
    idxHl: idx,
    hl: 'naive',
    caption: `20 triệu sản phẩm · 4 instance API · pool 4×20 · Postgres 8 vCPU + replica · index: ${IDX_COLS[idx]}`,
    verdict: null,
  });

  /* ======== 1. Bài toán ======== */
  r.step({
    title: 'Bài toán: 20 triệu sản phẩm, lọc theo danh mục, sắp theo giá',
    note: (
      <>
        <p>
          Bảng <code>products</code> có <b>20.000.000 dòng</b> (heap ~9 GB). Danh mục 7 "Điện thoại &amp; phụ kiện" có <b>2.000.000</b> sản phẩm,
          tức <b>100.000 trang</b> nếu mỗi trang 20 sản phẩm. Người dùng lọc theo danh mục và sắp theo giá tăng dần.
        </p>
        <p>
          Production: {USERS} request/giây vào trang danh sách (95% ở trang 1–5), 4 instance API sau load balancer, mỗi instance pool 20 connection
          (tổng {POOLT}). Postgres 16, 8 vCPU, 64 GB RAM, một replica. Redis giữ số đếm. Prometheus + Grafana + tracing.
        </p>
        <p>
          Index đang có trên bảng: <code>{IDX_COLS[idx]}</code> (đổi ở ô "Index" trong Thử nghiệm). Lúc bình thường DB chỉ dùng ~{calm.cpu}% CPU.
        </p>
      </>
    ),
    code: Q('CREATE TABLE products', 'category 7 có'),
    log: log.app(`listing rps=${USERS} db_cpu=${calm.cpu}% p99=${msText(calm.p99)}`),
  });

  r.step(
    {
      title: 'Code ngây thơ: LIMIT 20 OFFSET (page − 1) × 20',
      note: (
        <>
          <p>
            Cách ai cũng viết đầu tiên: URL có <code>?page=N</code>, SQL dùng <code>LIMIT 20 OFFSET (N−1)×20</code>, UI hiện "Trang N / 100.000" nhờ
            một số đếm cache trong Redis 10 phút. Đúng về dữ liệu, dễ làm nút "Trang cuối", dễ nhảy tới trang bất kỳ.
          </p>
          <p>
            Chỗ hỏng: <code>OFFSET</code> không phải "nhảy tới". Nó là "<b>tạo ra rồi vứt đi</b>" N dòng đầu.
          </p>
        </>
      ),
      code: 'catalog:@naive,@nOffset',
      log: log.app('listOffset(cat=7, page) → LIMIT 20 OFFSET (page-1)*20'),
    },
    (s) => {
      s.phase = { text: 'Code ngây thơ', tone: 'danger' };
      s.head = 'Catalog · code ngây thơ: OFFSET';
    },
  );

  /* ======== 2. OFFSET bằng con số ======== */
  r.step(
    {
      title: `Trang 1: ${msText(p1.ms)}`,
      note: (
        <>
          {goodIdx || idx === 'wrong' ? (
            <p>
              Trang 1 rất rẻ: Postgres đi xuống index tới đầu danh mục 7, đọc 20 dòng theo thứ tự giá rồi dừng (node <code>Limit</code> ngắt sớm).{' '}
              <b>{msText(p1.ms)}</b>, ~{fmt(p1.buffers)} buffer. Test trên staging với trang 1–3 đều xanh.
            </p>
          ) : (
            <p>
              Với index <code>{IDX_COLS[idx]}</code>, ngay trang 1 đã <b>{msText(p1.ms)}</b>: không có thứ tự (category_id, price) sẵn trong index nên
              Postgres phải đọc {idx === 'none' ? 'cả 20 triệu dòng' : 'cả 2 triệu dòng của danh mục'} rồi sort, chỉ để lấy 20 dòng. {USERS}{' '}
              request/giây × {msText(p1.ms)} là quá sức 8 vCPU. Hãy để ý phần Index phía sau.
            </p>
          )}
          <p className="muted">Bên trái là kết quả EXPLAIN (ANALYZE, BUFFERS) rút gọn, số liệu từ mô hình tay của bài.</p>
        </>
      ),
      code: Q('EXPLAIN (ANALYZE, BUFFERS)', 'LIMIT 20 OFFSET 999980'),
      log: log.app(`page=1 offset=0 → ${msText(p1.ms)}`),
    },
    (s) => {
      s.panel = 'explain';
      s.cur = { m: 'offset', page: 1, idx };
      s.req = { line: 'GET /products?cat=7&sort=price&page=1', sub: 'OFFSET 0 · LIMIT 20', tone: 'app' };
      s.pageTile = '1';
    },
  );

  r.step(
    {
      title: `Trang ${fmt(page)}: ${msText(pN.ms)}`,
      note: (
        <>
          <p>
            Cùng câu SQL, chỉ khác <code>OFFSET {fmt(off)}</code>. Postgres phải tạo ra <b>{fmt(off + PAGE)} dòng</b> theo đúng thứ tự, đếm, vứt{' '}
            {fmt(off)} dòng đầu và trả 20 dòng cuối.
            {goodIdx || idx === 'wrong' ? (
              <>
                {' '}
                Với Index Scan, mỗi dòng bị vứt vẫn tốn một lần đọc mục index, một lần nhảy sang heap đọc tuple và kiểm tra MVCC (tuple này có nhìn
                thấy được với transaction hiện tại không).
              </>
            ) : null}
          </p>
          <p>
            Kết quả: <b>{msText(pN.ms)}</b>, gấp <b>{fmt(ratio)} lần</b> trang 1, ~{fmt(pN.buffers)} buffer. Một request trang sâu tốn bằng{' '}
            {fmt(ratio)} request trang 1.
          </p>
        </>
      ),
      code: Q('EXPLAIN (ANALYZE, BUFFERS)', 'LIMIT 20 OFFSET 999980'),
      log: pN.ms >= 500 ? log.warn(`page=${page} offset=${off} → ${msText(pN.ms)} (×${fmt(ratio)})`) : log.app(`page=${page} offset=${off} → ${msText(pN.ms)}`),
    },
    (s) => {
      s.cur = { m: 'offset', page, idx };
      s.req = { line: `GET /products?cat=7&sort=price&page=${page}`, sub: `OFFSET ${fmt(off)} · LIMIT 20`, tone: pN.ms >= 500 ? 'danger' : 'app' };
      s.pageTile = fmt(page);
    },
  );

  r.step(
    {
      title: 'Thời gian tăng tuyến tính theo độ sâu',
      note: (
        <>
          <p>
            Biểu đồ log: mỗi vạch là ×10. Cột đỏ là OFFSET ở 4 độ sâu với index đang chọn. Trang 100 vẫn ổn, trang 5.000 bắt đầu đau, trang 50.000
            là {msText(plan('offset', 50000, idx).ms)}. Chi phí <b>O(offset)</b>: sâu gấp 10 thì chậm gấp ~10.
          </p>
          <p>
            Cột cam và xanh là hai cách sửa ở phần sau (deferred join, keyset), để bạn thấy trước cái đích. Keyset nằm ngang: trang nào cũng như trang
            1.
          </p>
        </>
      ),
      log: log.app('cost(OFFSET) = O(offset + limit)'),
    },
    (s) => {
      s.panel = 'curve';
      s.hl = 'naive';
    },
  );

  r.step(
    {
      title: 'Vì sao: B-tree không biết "dòng thứ 1.000.000" nằm đâu',
      note: (
        <>
          <p>
            B-tree của Postgres sắp xếp theo khoá, nhưng <b>không lưu số thứ tự</b> (không có "đếm dòng" ở các node). Muốn tới dòng thứ 1.000.000
            chỉ có cách đi xuống mục đầu tiên của danh mục 7 rồi lướt dọc các trang lá, từng mục một.
          </p>
          <p>
            Tệ hơn, <code>OFFSET</code> được áp ở node <code>Limit</code>, <b>sau</b> khi node bên dưới đã đọc tuple từ heap. Thanh đỏ trên là các mục
            index đã lướt; thanh đỏ dưới là các lần đọc heap. Cả hai đều bị vứt.
          </p>
        </>
      ),
      log: log.app(`walk ${fmt(pN.idxRows)} index entries + ${fmt(pN.heapRows)} heap fetches, keep 20`),
    },
    (s) => {
      s.panel = 'walk';
    },
  );

  /* ======== 3. Sự cố ======== */
  const sat = nv.err > 0;
  r.step(
    {
      title: `10:00: crawler ${BOT} request/giây đi trang ${fmt(page)}`,
      note: (
        <>
          <p>
            Một crawler so sánh giá (và vài người dùng bấm "Trang cuối") đi tuần tự từ trang {fmt(page)} trở đi, {BOT} luồng, mỗi luồng 1 request/giây.
            Chỉ {BOT} request/giây, so với {USERS} của người dùng thật: không ai lo.
          </p>
          <p>
            Nhưng mỗi request của nó tốn {msText(pN.ms)} CPU DB. {BOT} × {msText(pN.ms)} = <b>{dec((BOT * pN.ms) / 1000)} core</b> bận liên tục, cộng
            phần còn lại thành <b>{dec(nv.busy)} / {VCPU} core</b>.
          </p>
        </>
      ),
      log: sat ? log.warn(`10:00 bot rps=${BOT} page≈${page}; db busy=${dec(nv.busy)}/${VCPU} cores`) : log.app(`10:00 bot rps=${BOT} page≈${page}; db busy=${dec(nv.busy)}/${VCPU} cores`),
    },
    (s) => {
      s.panel = 'arch';
      s.phase = { text: 'Sự cố', tone: 'danger' };
      s.head = `10:00 · crawler đi trang ${fmt(page)}`;
      s.arch = { bot: BOT, page, note: `1 request trang ${fmt(page)} ≈ ${fmt(ratio)} request trang 1` };
      s.db = { ...nv, used: Math.min(nv.used, 60), wait: 0, p99: Math.min(nv.p99, 400), err: 0 };
      s.req = { line: `GET /products?cat=7&sort=price&page=${page}`, sub: `crawler · ${BOT} req/s`, tone: 'danger' };
    },
  );

  r.step(
    {
      title: sat ? `10:04: DB ${nv.cpu}% CPU, pool cạn, ${nv.err}% request lỗi` : `10:04: ở độ sâu này DB vẫn chịu được (${nv.cpu}% CPU)`,
      note: sat ? (
        <>
          <p>
            CPU cần {dec(nv.busy)} core, máy có {VCPU}: mọi query chậm theo, kể cả query trang 1. Theo định luật Little, connection bị giữ = tốc độ đến ×
            thời gian giữ: query chậm hơn → giữ connection lâu hơn → pool {POOLT} connection <b>cạn</b>, ~{fmt(nv.wait)} request xếp hàng chờ.
          </p>
          <p>
            Request chờ quá 3 s (timeout của pool) nhận <b>503</b>. p99 của người dùng bình thường ở trang 1: <b>{msText(nv.p99)}</b>. Lỗi{' '}
            <b>{nv.err}%</b>. Dashboard RED đỏ khắp nơi, dù chẳng ai deploy gì.
          </p>
        </>
      ) : (
        <>
          <p>
            Ở trang {fmt(page)}, mỗi request chỉ tốn {msText(pN.ms)}. {BOT} request/giây cộng thêm {dec((BOT * pN.ms) / 1000, 2)} core: DB vẫn {nv.cpu}%,
            p99 {msText(nv.p99)}. OFFSET chưa phải vấn đề ở độ sâu này.
          </p>
          <p className="muted">Chọn "Độ sâu trang" = 50.000 trong Thử nghiệm để thấy sự cố thật.</p>
        </>
      ),
      code: Q('Vận hành', 'ORDER BY total_exec_time DESC'),
      log: sat ? log.warn(`10:04 pool ${POOLT}/${POOLT} waiting=${nv.wait} p99=${msText(nv.p99)} 5xx=${nv.err}%`) : log.ok(`10:04 db_cpu=${nv.cpu}% p99=${msText(nv.p99)}`),
    },
    (s) => {
      s.head = sat ? '10:04 · DB bão hoà, pool cạn' : '10:04 · vẫn ổn';
      s.db = nv;
      s.verdict = sat ? { text: `${nv.err}% lỗi 503 ✗`, tone: 'danger' } : { text: 'chịu được ✓', tone: 'ok' };
    },
  );

  r.step(
    {
      title: 'Những cách cứu sai: tăng pool, thêm API, đẩy sang replica, cache trang',
      note: (
        <ul>
          <li>
            <b>Tăng pool / thêm instance API</b>: thêm connection = thêm query song song trên cùng 8 vCPU. CPU đã 100% thì chỉ dài hàng chờ hơn.
          </li>
          <li>
            <b>Đẩy trang danh sách sang replica</b>: replica cũng 8 vCPU, cũng sập; replay WAL chậm lại, <b>replication lag</b> tăng, người dùng thấy giá
            cũ.
          </li>
          <li>
            <b>Cache từng trang trong Redis</b>: 100.000 trang × mọi tổ hợp lọc/sắp xếp. Crawler đi tuần tự, mỗi trang chỉ hỏi một lần: tỉ lệ hit ≈ 0.
          </li>
          <li>
            <b>Thêm index</b>: index đúng làm trang 1 nhanh, nhưng OFFSET vẫn phải lướt {fmt(off)} mục. Index không đổi được độ phức tạp O(offset).
          </li>
        </ul>
      ),
      log: log.warn('more pool / more pods / replica / page cache: none fixes O(offset)'),
    },
    (s) => {
      s.head = 'Vì sao các cách cứu quen tay không ăn thua';
      s.verdict = null;
    },
  );

  const mit = load('offset', page, idx, 1);
  r.step(
    {
      title: 'Cầm máu: rate limit trang sâu, statement_timeout 2 s',
      note: (
        <>
          <p>
            Trong lúc sự cố, cần dừng chảy máu trước khi sửa code: (1) rate limit theo IP/User-Agent cho <code>page {'>'} 500</code> ở gateway, crawler
            còn 1 request/giây; (2) <code>ALTER ROLE api SET statement_timeout = '2s'</code> để một query không giữ CPU và connection mãi; (3){' '}
            <code>robots.txt</code> chặn <code>?page=</code> sâu.
          </p>
          <p>
            Sau cầm máu: DB {mit.cpu}% CPU, p99 {msText(mit.p99)}{mit.err > 0 ? `, vẫn ${mit.err}% lỗi` : ''}. Gốc rễ vẫn còn: một request trang sâu vẫn
            tốn {msText(pN.ms)}.
          </p>
        </>
      ),
      code: Q('ALTER ROLE api'),
      log: [log.app('gateway: limit 1 rps/ip for page>500'), log.app("ALTER ROLE api SET statement_timeout='2s'")],
    },
    (s) => {
      s.head = '10:12 · cầm máu';
      s.phase = { text: 'Cầm máu', tone: 'kernel' };
      s.arch = { bot: 1, page, note: 'crawler bị rate limit còn 1 req/s' };
      s.req = { line: `GET /products?cat=7&sort=price&page=${page}`, sub: 'crawler · 1 req/s (rate limit)', tone: 'kernel' };
      s.db = mit;
      s.verdict = mit.err > 0 ? { text: `còn ${mit.err}% lỗi`, tone: 'danger' } : { text: 'tạm ổn', tone: 'kernel' };
    },
  );

  /* ======== 4. Index ======== */
  r.step(
    {
      title: 'Index đúng: (category_id, price, id): lọc bằng trước, sắp xếp sau',
      note: (
        <>
          <p>Quy tắc cho index phục vụ "lọc + sắp xếp + phân trang":</p>
          <ol>
            <li>
              Cột lọc bằng <code>=</code> đứng đầu (<code>category_id</code>): mọi dòng danh mục 7 nằm liền nhau trong index.
            </li>
            <li>
              Tiếp theo đúng các cột <code>ORDER BY</code>, đúng thứ tự và chiều (<code>price</code>): trong khối đó, mục đã sắp theo giá, khỏi sort.
            </li>
            <li>
              Cuối cùng một cột duy nhất (<code>id</code>) để phá hoà khi giá trùng: thứ tự xác định, và cursor keyset sau này cần nó.
            </li>
          </ol>
          <p>
            Bảng bên trái tính cho trang {fmt(page)}. Index đúng giúp trang 1 còn {msText(plan('offset', 1, 'composite').ms)}, nhưng OFFSET trang sâu vẫn{' '}
            {msText(plan('offset', page, 'composite').ms)}.
          </p>
        </>
      ),
      code: Q('Index: cột lọc bằng', 'ON products (category_id, price, id);'),
      log: log.app('CREATE INDEX CONCURRENTLY idx_cat_price_id ON products (category_id, price, id)'),
    },
    (s) => {
      s.panel = 'idx';
      s.idxHl = 'composite';
      s.phase = { text: 'Index', tone: 'kernel' };
      s.head = 'Chọn index cho WHERE category_id = 7 ORDER BY price, id';
      s.arch = { bot: 0, page: 1, note: '' };
      s.db = calm;
      s.cur = { m: 'offset', page, idx: 'composite' };
      s.req = { line: `GET /products?cat=7&sort=price&page=${page}`, sub: 'cùng query, thử từng index', tone: 'kernel' };
      s.pageTile = fmt(page);
      s.verdict = null;
    },
  );

  r.step(
    {
      title: 'Sai thứ tự (price, category_id): lướt qua cả danh mục khác',
      note: (
        <>
          <p>
            Index bắt đầu bằng <code>price</code> thì mục của mọi danh mục trộn lẫn theo giá. Danh mục 7 chiếm 10%: muốn gặp {fmt(off + PAGE)} dòng của
            nó phải lướt ~<b>{fmt((off + PAGE) * 10)}</b> mục. Thứ tự (price, id) cũng không có sẵn nên cần thêm <code>Incremental Sort</code>.
          </p>
          <p>
            Danh mục càng hiếm càng tệ: danh mục chiếm 0,1% thì gấp 1.000 lần. Kiểm tra bằng <code>EXPLAIN</code>: thấy <code>Index Cond</code> chỉ có
            cột thứ hai, hoặc <code>Rows Removed by Filter</code> lớn, là dấu hiệu sai thứ tự.
          </p>
        </>
      ),
      code: Q('Sai thứ tự', 'idx_price_cat ON'),
      log: log.warn(`idx (price, category_id): ${fmt((off + PAGE) * 10)} entries for page ${page}`),
    },
    (s) => {
      s.idxHl = 'wrong';
      s.cur = { m: 'offset', page, idx: 'wrong' };
    },
  );

  r.step(
    {
      title: 'Index phủ INCLUDE: Index Only Scan, nhưng index to gấp 4',
      note: (
        <>
          <p>
            Thêm <code>INCLUDE (name, thumb_url)</code>: mọi cột SELECT đều có trong index, Postgres dùng <b>Index Only Scan</b>, không đọc heap (nếu
            visibility map mới: chạy <code>VACUUM</code> đều, xem <code>Heap Fetches</code> trong EXPLAIN). OFFSET trang {fmt(page)} còn{' '}
            {msText(plan('offset', page, 'covering').ms)}.
          </p>
          <p>
            Cái giá: index {IDX_SIZE.covering} thay vì {IDX_SIZE.composite} (chiếm RAM của shared_buffers), mỗi lần đổi tên/ảnh phải ghi cả index (mất
            HOT update), và vẫn là O(offset): sâu gấp đôi thì chậm gấp đôi.
          </p>
        </>
      ),
      code: Q('Index phủ', 'VACUUM (ANALYZE)'),
      log: log.app(`covering index: ${IDX_SIZE.covering}, Index Only Scan, still walks ${fmt(off + PAGE)} entries`),
    },
    (s) => {
      s.idxHl = 'covering';
      s.cur = { m: 'offset', page, idx: 'covering' };
    },
  );

  /* ======== 5. Cách sửa ======== */
  const fixHead = (tone: Tone) => {
    s0().phase = { text: NAME[strategy].replace(/^Cách \d: /, ''), tone };
    s0().head = NAME[strategy];
    s0().hl = strategy;
    s0().arch = { bot: 0, page: 1, note: '' };
    s0().db = calm;
    s0().verdict = null;
  };
  const s0 = () => r.state;
  const fixNote = !goodIdx ? (
    <p className="muted">
      Index đang chọn là <code>{IDX_COLS[idx]}</code>: số liệu bên dưới tính theo index đó. Cách này phát huy hết khi có (category_id, price, id).
    </p>
  ) : null;

  if (strategy === 'cap') {
    const p500 = plan('offset', MAX_PAGE, idx);
    r.step(
      {
        title: 'Cách 1: chặn độ sâu, tối đa trang 500',
        note: (
          <>
            <p>
              Giữ OFFSET, nhưng không cho đi quá trang {MAX_PAGE} (OFFSET ≤ 10.000). Trang sâu hơn trả <b>400</b> kèm gợi ý "lọc thêm hoặc đổi chiều sắp
              xếp". Google, Amazon, Elasticsearch (<code>max_result_window</code> = 10.000) đều làm vậy.
            </p>
            <p>
              Người thật gần như không bao giờ đi quá trang 20. Người cần "đắt nhất" thì sắp giá giảm dần: trang 1 của chiều ngược lại chính là trang cuối.
            </p>
            {fixNote}
          </>
        ),
        code: 'catalog:@guard',
        log: page > MAX_PAGE ? log.warn(`page=${page} > ${MAX_PAGE} → 400 Bad Request`) : log.app(`page=${page} ≤ ${MAX_PAGE} → OK`),
      },
      () => {
        fixHead('ok');
        const s = s0();
        s.panel = 'explain';
        s.cur = { m: 'offset', page: effPage, idx };
        s.req = { line: `GET /products?cat=7&sort=price&page=${page}`, sub: page > MAX_PAGE ? '400 Bad Request · trang quá sâu' : 'trong giới hạn', tone: page > MAX_PAGE ? 'danger' : 'ok' };
        s.pageTile = page > MAX_PAGE ? '400 ✗' : fmt(page);
      },
    );
    r.step(
      {
        title: `Trường hợp xấu nhất giờ là trang 500: ${msText(p500.ms)}`,
        note: (
          <p>
            Bên trái là đường đi ở trang {MAX_PAGE}: lướt {fmt(p500.idxRows)} mục rồi dừng. Chi phí vẫn O(offset), nhưng offset bị chặn trên nên trường hợp
            xấu nhất có giới hạn: {msText(p500.ms)}. Đó là mục tiêu thật của cách này: biến "không giới hạn" thành "có giới hạn".
          </p>
        ),
        code: 'catalog:@guard',
        log: log.app(`worst case: page ${MAX_PAGE} → ${msText(p500.ms)}`),
      },
      () => {
        const s = s0();
        s.panel = 'walk';
        s.cur = { m: 'offset', page: MAX_PAGE, idx };
        s.req = { line: `GET /products?cat=7&sort=price&page=${MAX_PAGE}`, sub: 'trang sâu nhất được phép', tone: 'kernel' };
        s.pageTile = fmt(MAX_PAGE);
      },
    );
    r.step(
      {
        title: `Tải với crawler: ${fl.cpu}% CPU, p99 ${msText(fl.p99)}`,
        note: (
          <p>
            Crawler giờ chỉ lấy được tới trang {MAX_PAGE}; request sâu hơn trả 400 trong 1 ms ở tầng API, không chạm DB. DB {fl.cpu}% CPU
            {fl.err > 0 ? `, vẫn ${fl.err}% lỗi vì index đang chọn quá yếu` : ', không lỗi'}.
          </p>
        ),
        log: fl.err > 0 ? log.warn(`cap: db_cpu=${fl.cpu}% 5xx=${fl.err}%`) : log.ok(`cap: db_cpu=${fl.cpu}% p99=${msText(fl.p99)}`),
      },
      () => {
        const s = s0();
        s.panel = 'arch';
        s.arch = { bot: BOT, page: effPage, note: `trang > ${MAX_PAGE} → 400, không chạm DB` };
        s.db = fl;
        s.verdict = fl.err > 0 ? { text: `${fl.err}% lỗi ✗`, tone: 'danger' } : { text: '0 lỗi ✓', tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'Cái giá: mất trang sâu, vẫn lặp/sót dòng',
        note: (
          <ul>
            <li>Người dùng (và SEO) không tới được sản phẩm thứ 10.001 trở đi bằng cách lật trang: cần bộ lọc tốt (giá, hãng) và sitemap riêng.</li>
            <li>Vẫn là OFFSET: dữ liệu đổi giữa hai lần bấm trang thì lặp hoặc sót dòng (xem phần sau).</li>
            <li>Rẻ nhất để làm: 3 dòng code. Nên có ngay cả khi dùng cách khác, như một hàng rào.</li>
          </ul>
        ),
        code: 'catalog:@guard',
        log: log.app('cap: bounded worst case, no deep pages'),
      },
      () => {
        s0().verdict = null;
      },
    );
  }

  if (strategy === 'deferred') {
    r.step(
      {
        title: 'Cách 2: deferred join: OFFSET trên index, đọc heap đúng 20 dòng',
        note: (
          <>
            <p>
              Tách làm hai: subquery chỉ <code>SELECT id, price</code> (cột nằm sẵn trong index (category_id, price, id)) nên chạy bằng{' '}
              <b>Index Only Scan</b>, lướt {fmt(off + PAGE)} mục mà <b>không đọc heap</b>. Lấy được 20 id rồi mới JOIN về bảng để đọc name, thumb_url.
            </p>
            <p>
              Trang {fmt(page)}: {msText(pN.ms)} → <b>{msText(fx.ms)}</b>. Heap chỉ bị đọc {fmt(fx.heapRows)} lần. Vẫn giữ được <code>?page=N</code> và
              nút nhảy trang.
            </p>
            {fixNote}
          </>
        ),
        code: 'catalog:@deferred',
        log: log.app(`deferred join page=${page}: ${msText(fx.ms)} (naive ${msText(pN.ms)})`),
      },
      () => {
        fixHead('ok');
        const s = s0();
        s.panel = 'explain';
        s.cur = { m: 'deferred', page, idx };
        s.req = { line: `GET /products?cat=7&sort=price&page=${page}`, sub: 'subquery id → JOIN 20 dòng', tone: 'kernel' };
        s.pageTile = fmt(page);
      },
    );
    r.step(
      {
        title: 'Vẫn lướt cả triệu mục index, nhưng không chạm heap',
        note: (
          <p>
            Thanh index vẫn đỏ: O(offset) không đổi. Thanh heap gần như trống: chỉ 20 lần đọc ở cuối. Mỗi mục index rẻ hơn ~6 lần một dòng Index Scan,
            nên chậm vẫn chậm, chỉ ít hơn. Index Only Scan cần visibility map mới: bảng cập nhật giá liên tục mà autovacuum chậm thì{' '}
            <code>Heap Fetches</code> tăng lại.
          </p>
        ),
        code: Q('Deferred join', 'ORDER BY k.price, k.id;'),
        log: log.app(`index-only walk ${fmt(fx.idxRows)} entries, heap fetch ${fx.heapRows}`),
      },
      () => {
        s0().panel = 'walk';
      },
    );
    r.step(
      {
        title: `Tải với crawler: ${fl.cpu}% CPU, p99 ${msText(fl.p99)}`,
        note: (
          <p>
            {BOT} request/giây × {msText(fx.ms)} = {dec((BOT * fx.ms) / 1000, 2)} core. DB {fl.cpu}% CPU
            {fl.err > 0 ? `, vẫn ${fl.err}% lỗi` : ', không lỗi'}. Đủ cho độ sâu này, nhưng ở 100.000 trang hay khi có 10 crawler thì lại chạm trần.
          </p>
        ),
        log: fl.err > 0 ? log.warn(`deferred: db_cpu=${fl.cpu}% 5xx=${fl.err}%`) : log.ok(`deferred: db_cpu=${fl.cpu}% p99=${msText(fl.p99)}`),
      },
      () => {
        const s = s0();
        s.panel = 'arch';
        s.arch = { bot: BOT, page, note: `1 request trang ${fmt(page)} ≈ ${fmt(fx.ms / plan('deferred', 1, idx).ms)} request trang 1` };
        s.db = fl;
        s.verdict = fl.err > 0 ? { text: `${fl.err}% lỗi ✗`, tone: 'danger' } : { text: '0 lỗi ✓', tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'Cái giá: vẫn tuyến tính, cần đúng index, vẫn lặp/sót dòng',
        note: (
          <ul>
            <li>Vẫn O(offset): chỉ đổi hằng số. Kết hợp với chặn độ sâu nếu crawler có thể đi tới trang 100.000.</li>
            <li>
              Chỉ có lợi khi index chứa mọi cột subquery cần (lọc, sắp xếp, id). Với index khác, Postgres vẫn phải đọc heap: deferred join vô ích.
            </li>
            <li>Vẫn là OFFSET: dữ liệu đổi giữa hai lần bấm trang thì lặp hoặc sót dòng.</li>
            <li>ORM nào cũng sinh OFFSET thẳng: phải viết SQL tay cho endpoint này.</li>
          </ul>
        ),
        code: 'catalog:@deferred',
        log: log.app('deferred join: smaller constant, same O(offset)'),
      },
      () => {
        s0().verdict = null;
      },
    );
  }

  if (strategy === 'keyset') {
    const kb = plan('keyset', page, idx);
    r.step(
      {
        title: 'Cách 3: keyset: nhớ (price, id) của dòng cuối',
        note: (
          <>
            <p>
              Đừng hỏi "trang thứ mấy", hãy hỏi "<b>sau dòng nào</b>". Trang trước kết thúc ở (price 1.290.000, id 8812345)? Trang sau là{' '}
              <code>WHERE category_id = 7 AND (price, id) {'>'} (1290000, 8812345) ORDER BY price, id LIMIT 21</code>.
            </p>
            <p>
              Server trả về <code>next</code> là cursor đã mã hoá (base64url của JSON, ký HMAC để client không sửa tuỳ ý). Client gửi lại nguyên cursor
              đó. Ở độ sâu tương đương trang {fmt(page)}: <b>{msText(fx.ms)}</b>, bằng trang 1.
            </p>
            {fixNote}
          </>
        ),
        code: 'catalog:@keyset,@kNext,@cursor',
        log: log.app(`keyset after (1290000.00, 8812345) → ${msText(fx.ms)}`),
      },
      () => {
        fixHead('ok');
        const s = s0();
        s.panel = 'explain';
        s.cur = { m: 'keyset', page, idx };
        s.req = { line: `GET /products?cat=7&sort=price&after=${CURSOR}`, sub: 'cursor = (1.290.000, 8812345) · LIMIT 21', tone: 'ok' };
        s.pageTile = 'cursor';
      },
    );
    r.step(
      {
        title: 'Đi thẳng xuống B-tree: vài trang index, rồi đọc 21 mục',
        note: (
          <>
            <p>
              Điều kiện <code>(price, id) {'>'} (…)</code> là một <b>Index Cond</b> dạng so sánh bộ (row comparison): Postgres dùng nó để đi từ gốc B-tree
              xuống thẳng lá chứa vị trí đó (cây 20 triệu mục chỉ sâu 3–4 tầng), rồi đọc tiếp 21 mục. Không có gì để vứt.
            </p>
            <p className="muted">
              Viết <code>price {'>'} $1 OR (price = $1 AND id {'>'} $2)</code> cũng đúng nghĩa, nhưng planner thường không dùng nó làm điểm bắt đầu
              index. Dạng bộ <code>(price, id) {'>'} ($1, $2)</code> thì dùng được.
            </p>
          </>
        ),
        code: Q('Keyset: trang sau', 'LIMIT 21;'),
        log: log.ok(`descend btree → read ${fx.idxRows} entries (no discard)`),
      },
      () => {
        s0().panel = 'walk';
      },
    );
    r.step(
      {
        title: 'Vì sao cursor phải có id: giá trùng nhau',
        note: (
          <>
            <p>
              Demo 3 dòng/trang. Trang 1 kết thúc ở C (150k). D cũng 150k. Nếu cursor chỉ có giá: <code>price {'>'} 150k</code> bỏ qua luôn D. Hàng nghìn
              điện thoại cùng giá 4.990.000: cursor chỉ có giá sẽ <b>sót cả loạt</b>.
            </p>
            <p>
              Thêm id (duy nhất) vào ORDER BY, vào index và vào cursor: <code>(price, id) {'>'} (150k, 13)</code> trả D, E, F. Thứ tự giờ là toàn phần.
            </p>
          </>
        ),
        code: 'catalog:@kNext',
        log: log.warn('cursor by price only → skips ties; use (price, id)'),
      },
      () => {
        const s = s0();
        s.panel = 'shift';
        s.shift = 'tie';
      },
    );
    r.step(
      {
        title: 'LIMIT 21: biết "còn trang sau" mà không cần COUNT',
        note: (
          <p>
            Lấy 21 dòng, trả 20. Có dòng thứ 21 thì <code>hasMore = true</code> và tạo <code>next</code>. UI hiện "Xem thêm" thay cho "Trang N / 100.000":
            không cần <code>COUNT(*)</code> trên 2 triệu dòng, không cần cache số đếm.
          </p>
        ),
        code: 'catalog:@hasMore',
        log: log.app('LIMIT 21 → hasMore without COUNT(*)'),
      },
      () => {
        const s = s0();
        s.panel = 'explain';
      },
    );
    r.step(
      {
        title: 'Trang trước: đi ngược index từ dòng đầu, rồi đảo lại',
        note: (
          <>
            <p>
              Cursor <code>prev</code> lưu (price, id) của dòng <b>đầu</b> trang hiện tại. Query đảo cả điều kiện lẫn chiều:{' '}
              <code>(price, id) {'<'} (…) ORDER BY price DESC, id DESC LIMIT 20</code>, rồi sắp lại tăng dần (trong SQL hoặc trong app).
            </p>
            <p>
              B-tree đọc được hai chiều (<code>Index Scan Backward</code>) nên không cần index thứ hai. Nhưng nếu ORDER BY trộn chiều (price DESC, id ASC)
              thì so sánh bộ không còn đúng, và index phải khai báo đúng chiều đó.
            </p>
          </>
        ),
        code: 'catalog:@kPrev',
        log: log.app(`prev page: Index Scan Backward · ${msText(kb.ms)}`),
      },
      () => {
        const s = s0();
        s.panel = 'walk';
        s.cur = { m: 'keyset', page, idx, back: true };
        s.req = { line: `GET /products?cat=7&sort=price&before=${CURSOR}`, sub: 'trang trước · đi ngược index', tone: 'ok' };
      },
    );
    r.step(
      {
        title: `Tải với crawler: ${fl.cpu}% CPU, p99 ${msText(fl.p99)}`,
        note: (
          <p>
            Crawler đi tới đâu cũng tốn như trang 1: {BOT} × {msText(fx.ms)} ≈ 0 core. DB {fl.cpu}% CPU{fl.err > 0 ? `, vẫn ${fl.err}% lỗi vì index` : ''}.
            Thêm 10 crawler cũng không sao: chi phí không phụ thuộc độ sâu.
          </p>
        ),
        log: fl.err > 0 ? log.warn(`keyset: db_cpu=${fl.cpu}% 5xx=${fl.err}%`) : log.ok(`keyset: db_cpu=${fl.cpu}% p99=${msText(fl.p99)}`),
      },
      () => {
        const s = s0();
        s.panel = 'arch';
        s.cur = { m: 'keyset', page, idx };
        s.arch = { bot: BOT, page, note: 'mọi độ sâu tốn như trang 1' };
        s.db = fl;
        s.verdict = fl.err > 0 ? { text: `${fl.err}% lỗi ✗`, tone: 'danger' } : { text: '0 lỗi ✓', tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'Cái giá: không nhảy tới trang N, cursor gắn với sắp xếp',
        note: (
          <ul>
            <li>
              Không có "Trang 37": chỉ Trước / Sau / Xem thêm. "Trang cuối" = trang đầu của chiều ngược lại. UI và SEO phải đổi theo.
            </li>
            <li>Mỗi kiểu sắp xếp cần một index phù hợp và cursor chứa đúng các cột sắp xếp + id. Đổi sắp xếp là bỏ cursor cũ.</li>
            <li>Cột sắp xếp nên NOT NULL (NULL làm so sánh bộ trả NULL); kiểu numeric giữ dạng chuỗi/decimal, đừng qua float.</li>
            <li>Cursor là API công khai: ký HMAC, có version, kiểm tra hợp lệ; đừng để lộ cấu trúc nội bộ hoặc cho client ghép SQL.</li>
          </ul>
        ),
        code: 'catalog:@cursor',
        log: log.app('keyset: O(limit), no random page access'),
      },
      () => {
        s0().verdict = null;
      },
    );
  }

  /* ======== 6. Dữ liệu đổi giữa hai trang ======== */
  r.step(
    {
      title: 'Dữ liệu đổi giữa hai lần bấm: OFFSET lặp dòng',
      note: (
        <>
          <p>
            Người dùng xem trang 1 (A, B, C). Trong lúc đó shop thêm sản phẩm X giá 90k: nó chen lên đầu. Bấm trang 2: <code>OFFSET 3</code> giờ bắt đầu từ
            C, người dùng thấy <b>C hai lần</b>. Danh mục 2 triệu sản phẩm, giá đổi liên tục: chuyện này xảy ra mỗi phút.
          </p>
          <p>
            Keyset hỏi "sau (150k, 13)": X đứng trước cursor nên không ảnh hưởng, trang 2 vẫn là D, E, F. Deferred join và chặn độ sâu vẫn là OFFSET nên
            dính lỗi này y hệt.
          </p>
        </>
      ),
      log: log.warn('insert before cursor: OFFSET 3 → C again (duplicate)'),
    },
    (s) => {
      s.panel = 'shift';
      s.shift = 'insert';
      s.phase = { text: 'Dữ liệu đổi', tone: 'kernel' };
      s.head = 'Thêm một dòng giữa hai lần bấm trang';
      s.verdict = null;
      s.cur = null;
      s.pageTile = '2';
      s.req = { line: 'GET /products?cat=7&sort=price&page=2&size=3', sub: 'demo nhỏ: 3 dòng mỗi trang', tone: 'kernel' };
      s.db = calm;
      s.arch = { bot: 0, page: 1, note: '' };
    },
  );

  r.step(
    {
      title: 'Xoá (hoặc đổi giá) một dòng: OFFSET bỏ sót',
      note: (
        <>
          <p>
            Lần này B bị xoá (hết hàng, hoặc đổi giá nhảy sang chỗ khác). Mọi dòng phía sau lùi lên một bậc. <code>OFFSET 3</code> bắt đầu từ E: người dùng{' '}
            <b>không bao giờ thấy D</b>. Với crawler đồng bộ dữ liệu, sót dòng còn tệ hơn lặp.
          </p>
          <p>
            Keyset vẫn trả D, E, F. Nó không "chụp ảnh" dữ liệu (dòng mới chen trước cursor sẽ không hiện), nhưng tránh dịch vị trí chỉ khi khoá sắp xếp của các dòng không đổi. Nếu giá của một dòng nhảy qua cursor, keyset vẫn có thể lặp hoặc sót dòng đó. Muốn ảnh tĩnh thật sự thì phải giữ snapshot (transaction REPEATABLE READ hoặc export riêng), đắt hơn nhiều.
          </p>
        </>
      ),
      log: log.warn('delete before cursor: OFFSET 3 → skips D'),
    },
    (s) => {
      s.shift = 'delete';
      s.head = 'Xoá một dòng giữa hai lần bấm trang';
    },
  );

  /* ======== 7. Đếm ======== */
  r.step(
    {
      title: `"Trang N / 100.000": COUNT(*) tốn ${msText(COUNT_MS[idx])} mỗi lần`,
      note: (
        <>
          <p>
            Postgres không lưu sẵn số dòng: MVCC làm mỗi transaction có thể thấy một số khác nhau, nên <code>count(*)</code> phải đếm thật (
            {msText(COUNT_MS[idx])} với index đang chọn). Cache Redis 10 phút cứu được danh mục phổ biến, nhưng lọc thêm hãng × khoảng giá × đánh giá là
            hàng nghìn tổ hợp: cache miss liên tục.
          </p>
          <p>
            Các lựa chọn: <b>đếm có trần</b> (<code>LIMIT 10001</code> → "10.000+"), <b>ước lượng</b> từ planner (<code>EXPLAIN</code> → "Plan Rows",
            sai 5–20%, hiện "khoảng 2 triệu"), hoặc <b>bỏ tổng</b> và chỉ trả <code>hasMore</code>.
          </p>
        </>
      ),
      code: Q('Đếm: chính xác', "relname = 'products'"),
      log: log.app(`count(*) cat=7: ${msText(COUNT_MS[idx])}; capped: ${msText(CAP_MS[idx])}; estimate: 0.1 ms`),
    },
    (s) => {
      s.panel = 'count';
      s.phase = { text: 'Đếm', tone: 'dns' };
      s.head = 'Tổng số trang: đếm chính xác có đáng không?';
      s.pageTile = '—';
      s.req = { line: 'SELECT count(*) FROM products WHERE category_id = 7', sub: 'để hiện "Trang N / 100.000"', tone: 'dns' };
    },
  );

  /* ======== 8. So sánh ======== */
  r.step(
    {
      title: `So sánh với index ${IDX_COLS[idx]}`,
      note: (
        <>
          <p>
            Bảng tính lại theo index bạn chọn. Thử đổi "Index" sang <code>không có</code>: mọi cách đều chậm, vì không có thứ tự sẵn để đi theo. Đổi sang
            index phủ: OFFSET nhanh hơn nhưng vẫn tăng theo độ sâu.
          </p>
          <p className="muted">Mô hình tay (dữ liệu nóng trong RAM, Postgres 16), dùng để so sánh tương đối, không phải benchmark.</p>
        </>
      ),
      log: log.app(`compare at index ${IDX_NAME[idx]}`),
    },
    (s) => {
      s.panel = 'compare';
      s.phase = { text: 'So sánh', tone: 'net' };
      s.head = 'So sánh các cách phân trang';
      s.cur = { m, page: effPage, idx };
      s.pageTile = strategy === 'keyset' ? 'cursor' : strategy === 'cap' && page > MAX_PAGE ? '400 ✗' : fmt(page);
      s.req = {
        line: strategy === 'keyset' ? `GET /products?cat=7&sort=price&after=${CURSOR}` : `GET /products?cat=7&sort=price&page=${page}`,
        sub: NAME[strategy],
        tone: 'ok',
      };
      s.db = fl;
    },
  );

  r.step(
    {
      title: 'Chọn cái nào khi nào',
      note: (
        <ul>
          <li>
            <b>Feed, "Xem thêm", infinite scroll, API cho đối tác, job đồng bộ</b>: <b>keyset</b>. Nhanh ở mọi độ sâu; muốn tránh lặp/sót phải có khoá sắp xếp ổn định hoặc snapshot.
          </li>
          <li>
            <b>Trang quản trị cần "Trang 37"</b>, dữ liệu vừa phải: OFFSET + <b>chặn độ sâu</b> + index đúng; thêm deferred join nếu trang sâu vẫn chậm.
          </li>
          <li>
            <b>Luôn luôn</b>: index (cột lọc =, cột sắp xếp, id), chặn độ sâu như hàng rào, <code>statement_timeout</code>, rate limit trang sâu.
          </li>
          <li>
            <b>Tổng số</b>: bỏ hẳn, hoặc đếm có trần / ước lượng. Đừng <code>COUNT(*)</code> mỗi request.
          </li>
          <li>Tìm kiếm full-text nhiều bộ lọc: chuyển sang công cụ tìm kiếm (Elasticsearch/OpenSearch với search_after), vẫn là keyset.</li>
        </ul>
      ),
      code: 'catalog:@keyset',
      log: log.ok('feeds/API → keyset; admin → OFFSET + cap; always index + timeout'),
    },
    (s) => {
      s.phase = { text: 'Khuyến nghị', tone: 'ok' };
    },
  );

  r.step(
    {
      title: 'Vận hành: nhìn gì, cảnh báo gì',
      note: (
        <>
          <ul>
            <li>
              Histogram latency theo <b>nhóm độ sâu trang</b> (1–10, 10–100, {'>'} 100) hoặc theo <code>offset</code>: p99 trung bình che mất cái đuôi.
            </li>
            <li>
              <code>pg_stat_statements</code>: query OFFSET lớn nằm top <code>total_exec_time</code> dù <code>calls</code> nhỏ.
            </li>
            <li>
              Pool: <code>pool_wait_count</code>, thời gian chờ connection. CPU DB theo giây. Request/giây theo User-Agent/IP ở trang sâu.
            </li>
            <li>
              Index Only Scan: <code>Heap Fetches</code> và tuổi autovacuum của <code>products</code>.
            </li>
          </ul>
          <p>
            Runbook "CPU DB tăng mà không ai deploy": (1) top query trong <code>pg_stat_statements</code> / <code>pg_stat_activity</code>; (2) thấy OFFSET
            lớn → tìm nguồn (IP, UA) và rate limit ở gateway; (3) đặt <code>statement_timeout</code>; (4) sau đó mới chặn độ sâu / chuyển keyset.
          </p>
        </>
      ),
      code: Q('Vận hành', "statement_timeout = '2s'"),
      log: log.app('alert: listing p99{depth>100} > 500ms for 5m; db cpu > 85%'),
    },
    (s) => {
      s.panel = 'arch';
      s.head = 'Vận hành: metric và runbook';
      s.phase = { text: 'Vận hành', tone: 'net' };
      s.arch = { bot: BOT, page, note: 'đo latency theo độ sâu trang, không chỉ trung bình' };
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            OFFSET tốn O(offset): Postgres tạo rồi vứt mọi dòng phía trước, index không đổi được điều đó. Ở trang {fmt(page)} một request tốn{' '}
            {msText(pN.ms)}; vài request/giây từ crawler là đủ làm cạn pool. Thêm nữa, OFFSET lặp và sót dòng khi dữ liệu đổi.
          </p>
          <p>
            Sửa: index đúng thứ tự (lọc =, sắp xếp, id) là nền; keyset với cursor (price, id) cho chi phí không đổi theo độ sâu; chặn độ sâu và deferred
            join khi cần giữ số trang; bỏ hoặc ước lượng COUNT. Thử đổi Cách, Độ sâu trang và Index.
          </p>
        </>
      ),
      log: log.ok('done'),
    },
    (s) => {
      s.panel = 'compare';
      s.phase = { text: 'Tổng kết', tone: 'ok' };
      s.head = `Tổng kết · ${NAME[strategy]}`;
      s.db = fl;
      s.verdict = { text: `${msText(pN.ms)} → ${strategy === 'cap' && page > MAX_PAGE ? '400' : msText(fx.ms)}`, tone: fx.ms < 50 || (strategy === 'cap' && page > MAX_PAGE) ? 'ok' : 'kernel' };
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const LEFT = { x: 20, y: 48, w: 540, h: 356 };
const ellipsis: CSSProperties = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
const MCOL: Record<Method, Tone> = { offset: 'danger', deferred: 'kernel', keyset: 'ok' };
const MLABEL: Record<Method, string> = { offset: 'OFFSET', deferred: 'deferred join', keyset: 'keyset' };

type Line = [string, Tone?];

function explainLines(m: Method, page: number, idx: Idx): Line[] {
  const p = plan(m, page, idx);
  const off = (page - 1) * PAGE;
  const L: Line[] = [];
  const lim = m === 'keyset' ? 'LIMIT 21' : `LIMIT 20 OFFSET ${fmt(off)}`;
  const big = (n: number): Tone | undefined => (n >= 100000 ? 'danger' : n >= 5000 ? 'kernel' : undefined);
  const ordered = idx === 'wrong' || idx === 'composite' || idx === 'covering';
  if (!ordered) {
    L.push([`Limit (actual rows=20)  ${lim}`]);
    L.push(['  -> Sort  Sort Key: price, id']);
    L.push([`       Sort Method: ${p.sortNote ?? ''}`, p.sortNote?.startsWith('external') ? 'danger' : undefined]);
    if (idx === 'none') {
      L.push(['       -> Gather  Workers Launched: 2']);
      L.push(['            -> Parallel Seq Scan on products']);
      L.push([`                 Filter: (category_id = 7)${m === 'keyset' ? ' AND ROW(…) > …' : ''}`]);
      L.push(['                 Rows Removed by Filter: 6.000.000 ×3', 'danger']);
    } else {
      L.push(['       -> Bitmap Heap Scan on products']);
      L.push(['            Recheck Cond: (category_id = 7)']);
      if (m === 'keyset') L.push(['            Filter: (ROW(price, id) > ROW(…))']);
      L.push(['            Heap Blocks: exact=410.000', 'danger']);
      L.push(['            -> Bitmap Index Scan on idx_cat  rows=2.000.000', 'danger']);
    }
  } else if (m === 'deferred' && idx !== 'wrong') {
    L.push(['Nested Loop (actual rows=20)']);
    L.push([`  -> Limit  ${lim}`]);
    L.push([`       -> Index Only Scan using ${IDX_NAME[idx]}`]);
    L.push(['            Index Cond: (category_id = 7)']);
    L.push([`            actual rows=${fmt(p.idxRows)}  Heap Fetches: 0`, big(p.idxRows)]);
    L.push(['  -> Index Scan using products_pkey on products p']);
    L.push(['       Index Cond: (id = k.id)  loops=20', 'ok']);
  } else {
    const only = idx === 'covering';
    L.push([`Limit (actual rows=20)  ${lim}`]);
    if (idx === 'wrong') L.push(['  -> Incremental Sort  Sort Key: price, id']);
    L.push([`  -> ${only ? 'Index Only Scan' : 'Index Scan'} using ${IDX_NAME[idx]}`]);
    if (idx === 'wrong') {
      L.push([`       Index Cond: ${m === 'keyset' ? '(price >= …) AND ' : ''}(category_id = 7)`]);
      L.push([`       lướt ${fmt(p.idxRows)} mục để gặp ${fmt(p.heapRows)} dòng cat 7`, big(p.idxRows)]);
    } else {
      L.push([`       Index Cond: (category_id = 7)${m === 'keyset' ? ' AND (ROW(price, id) > ROW(…))' : ''}`, m === 'keyset' ? 'ok' : undefined]);
      L.push([`       actual rows=${fmt(p.idxRows)}${only ? '  Heap Fetches: 0' : ''}`, big(p.idxRows)]);
    }
  }
  if (m === 'deferred' && !(idx === 'composite' || idx === 'covering')) L.push(['-- index không đủ cột: deferred join không giúp', 'muted']);
  L.push([`Buffers: shared hit+read=${fmt(p.buffers)}`, big(p.buffers)]);
  L.push([`Execution Time: ${msText(p.ms)}`, msTone(p.ms)]);
  return L;
}

function ExplainPanel({ cur }: { cur: Cur }) {
  const lines = explainLines(cur.m, cur.page, cur.idx);
  return (
    <Html x={LEFT.x} y={LEFT.y} w={LEFT.w} h={LEFT.h}>
      <div className="minitable tone-kernel" style={{ height: '100%' }}>
        <div className="minitable-title" style={ellipsis}>
          EXPLAIN (ANALYZE, BUFFERS) · {MLABEL[cur.m]} · {cur.m === 'keyset' ? 'sau cursor' : `trang ${fmt(cur.page)}`} · {IDX_NAME[cur.idx]}
        </div>
        <div style={{ padding: '8px 12px', fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: '21px' }}>
          {lines.map(([t, tone], i) => (
            <div
              key={i}
              className={tone ? `tone-${tone}` : undefined}
              style={{ ...ellipsis, whiteSpace: 'pre', color: tone === 'muted' ? 'var(--muted)' : tone ? 'var(--tone)' : 'var(--text)', fontWeight: tone && tone !== 'muted' ? 700 : 400 }}
            >
              {t}
            </div>
          ))}
        </div>
      </div>
    </Html>
  );
}

function Curve({ idx, page, hl }: { idx: Idx; page: number; hl: Method | null }) {
  const X0 = 96;
  const W = 440;
  const yTop = 120;
  const yBot = 330;
  const H = yBot - yTop;
  const y = (ms: number) => yBot - ((Math.log10(Math.max(0.1, ms)) + 1) / 5) * H;
  const gw = W / DEPTHS.length;
  const methods: Method[] = ['offset', 'deferred', 'keyset'];
  const sel = DEPTHS.indexOf(page);
  return (
    <g>
      <Box x={LEFT.x} y={LEFT.y} w={LEFT.w} h={LEFT.h} tone="net" title="Thời gian 1 query theo độ sâu trang (thang log)" sub={`index ${IDX_COLS[idx]}`} />
      {methods.map((mm, i) => (
        <g key={mm}>
          <rect x={300 + i * 86} y={92} width={10} height={10} className={`tone-${MCOL[mm]}`} style={{ fill: 'var(--tone)' }} />
          <Label x={314 + i * 86} y={101} size={12} tone={MCOL[mm]}>
            {MLABEL[mm]}
          </Label>
        </g>
      ))}
      {sel >= 0 && <rect x={X0 + sel * gw + 4} y={yTop - 6} width={gw - 8} height={H + 6} rx={6} className="tone-net" style={{ fill: 'var(--tone-bg)', opacity: 0.7 }} />}
      {[0.1, 1, 10, 100, 1000, 10000].map((v) => (
        <g key={v}>
          <line x1={X0} x2={X0 + W} y1={y(v)} y2={y(v)} style={{ stroke: 'var(--line-2)', strokeDasharray: v === 0.1 ? undefined : '3 4' }} />
          <Label x={X0 - 8} y={y(v) + 4} size={11} anchor="end" tone="muted">
            {v < 1 ? '0,1 ms' : v < 1000 ? `${v} ms` : `${v / 1000} s`}
          </Label>
        </g>
      ))}
      {DEPTHS.map((d, gi) => (
        <g key={d}>
          {methods.map((mm, mi) => {
            const ms = plan(mm, d, idx).ms;
            const x = X0 + gi * gw + 14 + mi * 26;
            const top = y(ms);
            const on = hl === null || hl === mm;
            return (
              <rect
                key={mm}
                x={x}
                y={top}
                width={22}
                height={Math.max(2, yBot - top)}
                className={`tone-${MCOL[mm]}`}
                style={{ fill: 'var(--tone)', opacity: on ? 0.9 : 0.3 }}
              />
            );
          })}
          <Label x={X0 + gi * gw + gw / 2} y={yBot + 18} size={12} anchor="middle" tone={gi === sel ? 'net' : 'muted'} weight={gi === sel ? 700 : 500}>
            {`trang ${fmt(d)}`}
          </Label>
        </g>
      ))}
      {sel >= 0 && (
        <Label x={40} y={384} size={13} tone="net">
          {`Trang ${fmt(page)}: OFFSET ${msText(plan('offset', page, idx).ms)} · deferred ${msText(plan('deferred', page, idx).ms)} · keyset ${msText(plan('keyset', page, idx).ms)}`}
        </Label>
      )}
    </g>
  );
}

function Walk({ cur }: { cur: Cur }) {
  const p = plan(cur.m, cur.page, cur.idx);
  const off = (cur.page - 1) * PAGE;
  const X0 = 110;
  const X1 = 530;
  const W = X1 - X0;
  const ordered = cur.idx === 'wrong' || cur.idx === 'composite' || cur.idx === 'covering';
  const scale = cur.idx === 'wrong' ? N : CAT;
  const pos = cur.idx === 'wrong' ? X0 + (W * Math.min(N, off * 10)) / N : X0 + (W * off) / CAT;
  const keyset = cur.m === 'keyset' && ordered;
  const redIdxW = !ordered ? (cur.idx === 'none' ? 0 : W) : keyset ? 0 : Math.max(off > 0 ? 2 : 0, (W * Math.min(scale, p.idxRows - PAGE)) / scale);
  const yIdx = 206;
  const yHeap = 270;
  const heapScale = cur.idx === 'none' ? N : CAT;
  const heapRed = p.heapRows > 21 ? Math.max(2, (W * Math.min(heapScale, p.heapRows)) / heapScale) : 0;
  const start = keyset ? pos : X0;
  const internal = Math.min(2, Math.floor(((start - X0) / W) * 3));
  const nodes = [X0 + W / 6, X0 + W / 2, X0 + (5 * W) / 6];
  const tone: Tone = keyset ? 'ok' : 'danger';
  const markX = Math.min(X1 - 50, Math.max(X0 + 50, pos));
  return (
    <g>
      <Box
        x={LEFT.x}
        y={LEFT.y}
        w={LEFT.w}
        h={LEFT.h}
        tone={keyset ? 'ok' : 'danger'}
        title={cur.idx === 'wrong' ? 'Index (price, category_id) · 20 triệu mục, mọi danh mục' : cur.idx === 'none' ? 'Không có index: đọc cả bảng 20 triệu dòng rồi sort' : cur.idx === 'category' ? 'Index (category_id): 2.000.000 mục, không theo giá' : 'Danh mục 7 · 2.000.000 mục, sắp theo (price, id)'}
        sub={`${MLABEL[cur.m]}${cur.back ? ' · trang trước (đi ngược)' : ''} · ${cur.m === 'keyset' ? 'sau cursor' : `OFFSET ${fmt(off)}`} · ${IDX_NAME[cur.idx]}`}
      />
      {ordered && (
        <g>
          <rect x={X0 + W / 2 - 30} y={102} width={60} height={24} rx={5} className={`tone-${tone}`} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
          <Label x={X0 + W / 2} y={119} size={12} anchor="middle">
            root
          </Label>
          {nodes.map((nx, i) => (
            <g key={i}>
              <line x1={X0 + W / 2} y1={126} x2={nx} y2={146} style={{ stroke: i === internal ? `var(--c-${tone})` : 'var(--line-2)', strokeWidth: i === internal ? 2.5 : 1 }} />
              <rect x={nx - 34} y={146} width={68} height={22} rx={5} style={{ fill: 'var(--panel-2)', stroke: i === internal ? `var(--c-${tone})` : 'var(--line-2)' }} />
              <Label x={nx} y={161} size={11} anchor="middle" tone="muted">
                nội bộ
              </Label>
            </g>
          ))}
          <line x1={nodes[internal]} y1={168} x2={start} y2={yIdx} style={{ stroke: `var(--c-${tone})`, strokeWidth: 2.5 }} />
        </g>
      )}
      <Label x={36} y={yIdx + 18} size={13} weight={700}>
        Index
      </Label>
      <rect x={X0} y={yIdx} width={W} height={26} rx={4} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)' }} />
      {redIdxW > 0 && <rect x={X0} y={yIdx} width={redIdxW} height={26} rx={4} className="tone-danger" style={{ fill: 'var(--tone)', opacity: 0.75 }} />}
      {ordered && <rect x={Math.min(X1 - 5, pos)} y={yIdx - 3} width={5} height={32} className="tone-ok" style={{ fill: 'var(--tone)' }} />}
      {cur.back && <Wire from={[pos, yIdx + 13]} to={[Math.max(X0 + 4, pos - 40), yIdx + 13]} tone="ok" arrow="end" />}
      {ordered && (
        <Label x={markX} y={yIdx + 46} size={12} anchor="middle" tone={tone} weight={700}>
          {cur.idx === 'wrong' ? `mục thứ ${fmt(Math.min(N, off * 10))}` : `vị trí ${fmt(off)}`}
        </Label>
      )}
      {cur.idx === 'none' && (
        <Label x={X0 + 10} y={yIdx + 18} size={12} tone="muted">
          không có index phù hợp: bỏ qua
        </Label>
      )}
      <Label x={36} y={yHeap + 18} size={13} weight={700}>
        Heap
      </Label>
      <rect x={X0} y={yHeap} width={W} height={26} rx={4} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)' }} />
      {heapRed > 0 && <rect x={X0} y={yHeap} width={heapRed} height={26} rx={4} className="tone-danger" style={{ fill: 'var(--tone)', opacity: 0.75 }} />}
      {p.heapRows > 0 && p.heapRows <= 21 && <rect x={Math.min(X1 - 5, pos)} y={yHeap - 3} width={5} height={32} className="tone-ok" style={{ fill: 'var(--tone)' }} />}
      {p.heapRows === 0 && (
        <Label x={X0 + 10} y={yHeap + 18} size={12} tone="ok">
          0 lần đọc heap (Index Only Scan)
        </Label>
      )}
      <Label x={36} y={330} size={14} tone={p.idxRows > 5000 ? 'danger' : 'ok'}>
        {cur.idx === 'none' ? 'Index: không dùng' : `Index: đọc ${fmt(p.idxRows)} mục`}
      </Label>
      <Label x={300} y={330} size={14} tone={p.heapRows > 5000 ? 'danger' : 'ok'}>
        {`Heap: đọc ${fmt(p.heapRows)} dòng`}
      </Label>
      <Label x={36} y={356} size={14} tone="muted">
        {keyset ? `Đi xuống cây 3–4 tầng, đọc ${p.idxRows} mục, không vứt gì` : `Vứt ${fmt(Math.max(0, (ordered ? off : p.heapRows) - (ordered ? 0 : PAGE)))} dòng, trả 20`}
      </Label>
      <Label x={36} y={384} size={16} weight={700} tone={msTone(p.ms)}>
        {`≈ ${msText(p.ms)} mỗi request${p.sortNote && !ordered ? ` · sort: ${p.sortNote}` : ''}`}
      </Label>
    </g>
  );
}

interface Item {
  n: string;
  p: number;
  i: number;
}
const BASE_ITEMS: Item[] = [
  { n: 'A', p: 100, i: 11 },
  { n: 'B', p: 120, i: 12 },
  { n: 'C', p: 150, i: 13 },
  { n: 'D', p: 150, i: 14 },
  { n: 'E', p: 180, i: 15 },
  { n: 'F', p: 200, i: 16 },
  { n: 'G', p: 210, i: 17 },
  { n: 'H', p: 250, i: 18 },
];

function ShiftPanel({ mode }: { mode: Shift }) {
  const X: Item = { n: 'X', p: 90, i: 99 };
  const rows: { it: Item; tag?: 'new' | 'del' }[] =
    mode === 'insert'
      ? [{ it: X, tag: 'new' }, ...BASE_ITEMS.map((it) => ({ it }))]
      : mode === 'delete'
        ? BASE_ITEMS.map((it) => ({ it, tag: it.n === 'B' ? ('del' as const) : undefined }))
        : BASE_ITEMS.map((it) => ({ it }));
  const live = rows.filter((r) => r.tag !== 'del').map((r) => r.it);
  const page1 = ['A', 'B', 'C'];
  const wrong = mode === 'tie' ? live.filter((it) => it.p > 150).slice(0, 3) : live.slice(3, 6);
  const right = live.filter((it) => it.p > 150 || (it.p === 150 && it.i > 13)).slice(0, 3);
  const dup = wrong.filter((it) => page1.includes(it.n)).map((it) => it.n);
  const miss = right.filter((it) => !wrong.some((w) => w.n === it.n)).map((it) => it.n);
  const chip = (it: Item, tone: Tone) => (
    <span
      key={it.n}
      className={`tone-${tone}`}
      style={{ display: 'inline-block', padding: '1px 8px', marginRight: 6, borderRadius: 6, border: '1px solid var(--tone)', background: 'var(--tone-bg)', fontFamily: 'var(--mono)', fontSize: 12.5 }}
    >
      {it.n} {it.p}k
    </span>
  );
  const box = (title: string, items: Item[], tone: Tone, verdict: string, bad: string[]) => (
    <div className={`minitable tone-${tone}`} style={{ marginBottom: 10 }}>
      <div className="minitable-title" style={ellipsis}>
        {title}
      </div>
      <div style={{ padding: '6px 10px' }}>
        <div>{items.map((it) => chip(it, bad.includes(it.n) ? 'danger' : tone === 'danger' ? 'app' : tone))}</div>
        <div style={{ fontFamily: 'var(--hand)', fontSize: 14, marginTop: 4, color: `var(--c-${tone === 'app' ? 'app' : tone})`, fontWeight: 700 }}>{verdict}</div>
      </div>
    </div>
  );
  const cap = mode === 'tie' ? 'Không đổi dữ liệu, chỉ có giá trùng' : mode === 'insert' ? 'Thêm X (90k) sau khi xem trang 1' : 'Xoá B sau khi xem trang 1';
  return (
    <Html x={LEFT.x} y={LEFT.y} w={LEFT.w} h={LEFT.h}>
      <div className="minitable tone-kernel" style={{ height: '100%' }}>
        <div className="minitable-title" style={ellipsis}>
          Demo 3 dòng/trang · {cap}
        </div>
        <div style={{ display: 'flex', gap: 12, padding: '8px 10px' }}>
          <div style={{ width: 196 }}>
            <table style={{ tableLayout: 'fixed', width: '100%' }}>
              <thead>
                <tr>
                  <th style={{ width: 52 }}>sp</th>
                  <th>price</th>
                  <th style={{ width: 40 }}>id</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ it, tag }) => {
                  const seen = page1.includes(it.n) && tag !== 'del';
                  return (
                    <tr key={it.n} style={{ height: 28, background: seen ? 'color-mix(in srgb, var(--c-app) 12%, transparent)' : undefined }}>
                      <td
                        style={{
                          fontFamily: 'var(--hand)',
                          fontSize: 14,
                          fontWeight: 700,
                          color: tag === 'new' ? 'var(--c-ok)' : tag === 'del' ? 'var(--muted)' : undefined,
                          textDecoration: tag === 'del' ? 'line-through' : undefined,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {it.n}
                        {tag === 'new' ? ' mới' : ''}
                      </td>
                      <td style={{ textDecoration: tag === 'del' ? 'line-through' : undefined, color: tag === 'del' ? 'var(--muted)' : undefined }}>{it.p}k</td>
                      <td style={{ color: 'var(--muted)' }}>{it.i}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            {box('Trang 1 (đã xem)', BASE_ITEMS.slice(0, 3), 'app', 'cursor = (150k, 13)', [])}
            {box(
              mode === 'tie' ? 'Trang 2 · price > 150k' : 'Trang 2 · OFFSET 3',
              wrong,
              'danger',
              dup.length ? `✗ lặp ${dup.join(', ')}` : miss.length ? `✗ sót ${miss.join(', ')}` : '✓',
              dup,
            )}
            {box('Trang 2 · (price, id) > (150k, 13)', right, 'ok', '✓ không lặp, không sót', [])}
          </div>
        </div>
      </div>
    </Html>
  );
}

function IdxPanel({ page, hl, cur }: { page: number; hl: Idx; cur: Idx }) {
  const list: Idx[] = ['none', 'category', 'wrong', 'composite', 'covering'];
  const cell = (ms: number) => <span style={{ color: `var(--c-${msTone(ms)})`, fontWeight: 700 }}>{msText(ms)}</span>;
  return (
    <Html x={LEFT.x} y={LEFT.y} w={LEFT.w} h={LEFT.h}>
      <div className="minitable tone-kernel" style={{ height: '100%' }}>
        <div className="minitable-title">Index nào, trang {fmt(page)}, danh mục 2 triệu dòng</div>
        <table style={{ tableLayout: 'fixed' }}>
          <colgroup>
            <col style={{ width: 212 }} />
            <col style={{ width: 70 }} />
            <col />
            <col />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th>Index</th>
              <th>Cỡ</th>
              <th>Trang 1</th>
              <th>OFFSET</th>
              <th>Keyset</th>
            </tr>
          </thead>
          <tbody>
            {list.map((k) => (
              <tr key={k} className={k === hl ? 'is-hl' : undefined} style={{ height: 36 }}>
                <td style={{ ...ellipsis, fontFamily: 'var(--mono)', fontSize: 12, fontWeight: k === hl ? 700 : 400 }}>
                  {IDX_COLS[k]}
                  {k === cur ? ' •' : ''}
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>{IDX_SIZE[k]}</td>
                <td>{cell(plan('offset', 1, k).ms)}</td>
                <td>{cell(plan('offset', page, k).ms)}</td>
                <td>{cell(plan('keyset', page, k).ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{ padding: '8px 12px', fontSize: 13.5, lineHeight: 1.5 }}>
          <div>
            <b style={{ color: 'var(--c-kernel)' }}>Thứ tự cột:</b> lọc bằng (=) → các cột ORDER BY → id.
          </div>
          <div>
            <b style={{ color: 'var(--c-danger)' }}>OFFSET</b> vẫn tăng theo độ sâu với mọi index. <span style={{ color: 'var(--muted)' }}>• = index đang chọn</span>
          </div>
        </div>
      </div>
    </Html>
  );
}

function CountPanel({ idx }: { idx: Idx }) {
  const rows: [string, string, string, string, Tone][] = [
    ['COUNT(*) chính xác', msText(COUNT_MS[idx]), 'tuyệt đối', 'mỗi tổ hợp lọc', 'danger'],
    ['Cache Redis 10 phút', '0,3 ms (hit)', 'cũ ≤ 10 phút', 'miss vẫn đếm thật', 'kernel'],
    ['Đếm có trần 10.001', msText(CAP_MS[idx]), '"10.000+"', 'đủ cho UI', 'ok'],
    ['Ước lượng planner', '0,1 ms', 'sai 5–20%', '"khoảng 2 triệu"', 'ok'],
    ['Bỏ tổng, has_more', '0', 'còn / hết', 'keyset, Xem thêm', 'ok'],
  ];
  return (
    <Html x={LEFT.x} y={LEFT.y} w={LEFT.w} h={LEFT.h}>
      <div className="minitable tone-dns" style={{ height: '100%' }}>
        <div className="minitable-title">Hiện "tổng số" thế nào · danh mục 7 · index {IDX_NAME[idx]}</div>
        <table style={{ tableLayout: 'fixed' }}>
          <colgroup>
            <col style={{ width: 160 }} />
            <col style={{ width: 96 }} />
            <col style={{ width: 120 }} />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th>Cách</th>
              <th>Thời gian</th>
              <th>Độ chính xác</th>
              <th>Ghi chú</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([a, b, c, d, t]) => (
              <tr key={a} style={{ height: 38 }}>
                <td style={{ fontFamily: 'var(--hand)', fontSize: 14, whiteSpace: 'nowrap' }}>{a}</td>
                <td style={{ color: `var(--c-${t})`, fontWeight: 700, whiteSpace: 'nowrap' }}>{b}</td>
                <td style={{ ...ellipsis, fontSize: 12.5 }}>{c}</td>
                <td style={{ ...ellipsis, fontFamily: 'var(--hand)', fontSize: 14 }}>{d}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{ padding: '8px 12px', fontSize: 13.5, lineHeight: 1.5 }}>
          <div>
            {USERS} req/s × COUNT(*) {msText(COUNT_MS[idx])} = <b style={{ color: 'var(--c-danger)' }}>{fmt((USERS * COUNT_MS[idx]) / 1000)} core</b>: không
            bao giờ đếm thật mỗi request.
          </div>
          <div style={{ color: 'var(--muted)' }}>MVCC: mỗi transaction thấy số dòng khác nhau, nên Postgres không lưu sẵn count.</div>
        </div>
      </div>
    </Html>
  );
}

function ComparePanel({ idx, cur }: { idx: Idx; cur: Strategy }) {
  type K = 'naive' | Strategy;
  const kinds: K[] = ['naive', 'cap', 'deferred', 'keyset'];
  const short: Record<K, string> = { naive: 'Ngây thơ OFFSET', cap: '1 · chặn trang 500', deferred: '2 · deferred join', keyset: '3 · keyset' };
  const at = (k: K, d: number): { t: string; tone: Tone } => {
    if (k === 'cap' && d > MAX_PAGE) return { t: '400', tone: 'muted' };
    const ms = plan(k === 'naive' || k === 'cap' ? 'offset' : k, d, idx).ms;
    return { t: msText(ms), tone: msTone(ms) };
  };
  const jump: Record<K, string> = { naive: '✓', cap: '≤ 500', deferred: '✓', keyset: '✗' };
  const stable: Record<K, string> = { naive: '✗', cap: '✗', deferred: '✗', keyset: '✓' };
  const cx: Record<K, string> = { naive: 'thấp', cap: 'thấp', deferred: 'vừa', keyset: 'vừa+' };
  return (
    <Html x={LEFT.x} y={LEFT.y} w={LEFT.w} h={LEFT.h}>
      <div className="minitable tone-net" style={{ height: '100%' }}>
        <div className="minitable-title">1 query · index {IDX_COLS[idx]}</div>
        <table style={{ tableLayout: 'fixed' }}>
          <colgroup>
            <col style={{ width: 128 }} />
            <col style={{ width: 66 }} />
            <col style={{ width: 66 }} />
            <col style={{ width: 66 }} />
            <col style={{ width: 62 }} />
            <col style={{ width: 66 }} />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th>Cách</th>
              <th>Trang 1</th>
              <th>5.000</th>
              <th>50.000</th>
              <th>Nhảy</th>
              <th>Ổn định</th>
              <th>Phức tạp</th>
            </tr>
          </thead>
          <tbody>
            {kinds.map((k) => (
              <tr key={k} className={k === cur ? 'is-hl' : undefined} style={{ height: 38 }}>
                <td style={{ fontFamily: 'var(--hand)', fontSize: 14, fontWeight: k === cur ? 700 : 400, whiteSpace: 'nowrap' }}>{short[k]}</td>
                {[1, 5000, 50000].map((d) => {
                  const v = at(k, d);
                  return (
                    <td key={d} style={{ color: `var(--c-${v.tone === 'muted' ? 'app' : v.tone})`, fontWeight: 700, whiteSpace: 'nowrap', fontSize: 12 }}>
                      {v.t}
                    </td>
                  );
                })}
                <td style={{ whiteSpace: 'nowrap' }}>{jump[k]}</td>
                <td style={{ color: stable[k] === '✓' ? 'var(--c-ok)' : 'var(--c-danger)' }}>{stable[k]}</td>
                <td style={{ fontFamily: 'var(--hand)', fontSize: 14, whiteSpace: 'nowrap' }}>{cx[k]}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{ padding: '8px 12px', fontSize: 13.5, lineHeight: 1.5 }}>
          <div>
            <b style={{ color: 'var(--c-ok)' }}>Feed, API, đồng bộ:</b> keyset. <b style={{ color: 'var(--c-kernel)' }}>Cần số trang:</b> OFFSET + chặn + deferred.
          </div>
          <div>
            <b style={{ color: 'var(--c-dns)' }}>Luôn:</b> index (lọc =, sắp xếp, id), statement_timeout, bỏ COUNT(*).
          </div>
        </div>
      </div>
    </Html>
  );
}

function ArchPanel({ s }: { s: S }) {
  const hot = s.db.cpu >= 90;
  const pdb: Tone = hot ? 'danger' : s.db.cpu >= 60 ? 'kernel' : 'ok';
  const per = Math.round(s.db.used / 4);
  return (
    <g>
      <Box x={LEFT.x} y={LEFT.y} w={LEFT.w} h={LEFT.h} tone="muted" title="Catalog API" sub="người dùng + crawler → LB → 4 API → Postgres" />
      <Box x={34} y={104} w={124} h={56} title="Người dùng" sub={`${USERS} req/s · trang 1–5`} tone="app" />
      <Box x={34} y={236} w={124} h={56} title="Crawler" sub={s.arch.bot ? `${s.arch.bot} req/s` : 'chưa có'} tone={s.arch.bot ? 'danger' : 'muted'} dim={!s.arch.bot} />
      {s.arch.bot > 0 && (
        <Label x={40} y={310} size={12} tone="danger">
          {`→ trang ${fmt(s.arch.page)}`}
        </Label>
      )}
      <Box x={184} y={172} w={56} h={52} title="LB" tone="net" />
      <Wire from={[158, 132]} to={[184, 190]} tone="app" />
      <Wire from={[158, 264]} to={[184, 208]} tone={s.arch.bot ? 'danger' : 'muted'} dashed={!s.arch.bot} />
      {[0, 1, 2, 3].map((i) => {
        const y = 92 + i * 56;
        return (
          <g key={i}>
            <Wire from={[240, 198]} to={[266, y + 23]} tone="net" />
            <Box x={266} y={y} w={106} h={46} title={`api-${i + 1}`} sub={`pool ${Math.min(20, per)}/20`} tone={s.db.wait > 0 ? 'danger' : 'app'} />
            <Wire from={[372, y + 23]} to={[398, 150]} tone={hot ? 'danger' : 'kernel'} />
          </g>
        );
      })}
      <Box x={398} y={92} w={146} h={130} title="Postgres primary" sub="8 vCPU · 64 GB" tone={pdb} />
      <Label x={410} y={160} size={13} tone={pdb} weight={700}>
        {`CPU ${s.db.cpu}%`}
      </Label>
      <Label x={410} y={182} size={12.5} tone="muted">
        {`${dec(Math.min(99, s.db.busy))} core cần`}
      </Label>
      <Label x={410} y={204} size={12.5} tone={s.db.wait > 0 ? 'danger' : 'muted'}>
        {s.db.wait > 0 ? `${fmt(s.db.wait)} chờ connection` : 'không ai chờ'}
      </Label>
      <Box x={398} y={234} w={146} h={50} title="Replica" sub="đọc báo cáo · lag 0,2 s" tone="muted" />
      <Box x={398} y={294} w={146} h={50} title="Redis" sub="count:cat:7 · TTL 10 phút" tone="dns" />
      <Label x={34} y={388} size={13} tone={s.arch.bot ? 'danger' : 'muted'}>
        {s.arch.note}
      </Label>
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const strategy = parseMethod(inputs.method);
  const page = parsePage(inputs.depth);
  const idx = parseIdx(inputs.index);
  const p = s.cur ? plan(s.cur.m, s.cur.page, s.cur.idx) : null;
  const blocked = s.pageTile === '400 ✗';
  const dbTone: Tone = s.db.cpu >= 90 ? 'danger' : s.db.cpu >= 60 ? 'kernel' : 'ok';
  const bar = p ? Math.max(2, Math.min(100, ((Math.log10(Math.max(0.1, p.ms)) + 1) / 5) * 100)) : 0;
  const tiles: { label: string; value: string; tone: Tone }[] = [
    { label: 'Trang', value: s.pageTile, tone: blocked ? 'danger' : s.pageTile === 'cursor' ? 'ok' : 'app' },
    { label: 'Dòng đọc / request', value: blocked ? '0' : p ? fmt(Math.max(p.idxRows, p.heapRows)) : '—', tone: p && Math.max(p.idxRows, p.heapRows) > 5000 ? 'danger' : 'kernel' },
    { label: 'Thời gian query', value: p ? (blocked ? '0 (400)' : msText(p.ms)) : '—', tone: p && !blocked ? msTone(p.ms) : 'muted' },
    { label: 'DB CPU', value: `${s.db.cpu}%`, tone: dbTone },
    { label: `Pool (4×20)`, value: `${s.db.used}/${POOLT}`, tone: s.db.wait > 0 ? 'danger' : 'muted' },
    { label: 'p99 · lỗi', value: `${msText(s.db.p99)} · ${s.db.err}%`, tone: s.db.err > 0 ? 'danger' : s.db.p99 >= 300 ? 'kernel' : 'net' },
  ];
  return (
    <Stage label="Phân trang sâu trên 20 triệu sản phẩm">
      <Label x={20} y={32} size={18} weight={700}>
        {s.head}
      </Label>
      <Pill x={940 - (s.phase.text.length * 6.7 + 14)} y={16} text={s.phase.text} tone={s.phase.tone} solid />

      {s.panel === 'arch' && <ArchPanel s={s} />}
      {s.panel === 'explain' && s.cur && <ExplainPanel cur={s.cur} />}
      {s.panel === 'curve' && <Curve idx={idx} page={page} hl={null} />}
      {s.panel === 'walk' && s.cur && <Walk cur={s.cur} />}
      {s.panel === 'idx' && <IdxPanel page={page} hl={s.idxHl} cur={idx} />}
      {s.panel === 'shift' && <ShiftPanel mode={s.shift} />}
      {s.panel === 'count' && <CountPanel idx={idx} />}
      {s.panel === 'compare' && <ComparePanel idx={idx} cur={strategy} />}

      <Html x={576} y={48} w={364} h={84}>
        <div className={`minitable tone-${s.req.tone}`} style={{ height: '100%' }}>
          <div className="minitable-title">Request</div>
          <div style={{ padding: '4px 10px' }}>
            <div style={{ ...ellipsis, fontFamily: 'var(--mono)', fontSize: 11.5 }}>{s.req.line}</div>
            <div style={{ ...ellipsis, fontFamily: 'var(--hand)', fontSize: 14, color: 'var(--tone)', fontWeight: 700 }}>{s.req.sub}</div>
          </div>
        </div>
      </Html>

      <Html x={576} y={140} w={364} h={138}>
        <div className={`minitable tone-${p ? msTone(p.ms) : 'muted'}`} style={{ height: '100%' }}>
          <div className="minitable-title">Postgres làm gì cho 1 request</div>
          {blocked ? (
            <div style={{ padding: '10px', fontSize: 13.5, lineHeight: 1.5 }}>
              <b style={{ color: 'var(--c-ok)' }}>400 ngay ở API, không chạm DB.</b>
              <div style={{ color: 'var(--muted)' }}>Bên trái: trang 500, sâu nhất được phép.</div>
            </div>
          ) : p && s.cur ? (
            <div style={{ padding: '4px 10px', fontSize: 13.5, lineHeight: 1.45 }}>
              <div style={{ ...ellipsis, fontFamily: 'var(--mono)', fontSize: 11 }}>{p.node}</div>
              <div style={{ display: 'flex', justifyContent: 'space-between', whiteSpace: 'nowrap' }}>
                <span>
                  index: <b>{fmt(p.idxRows)}</b> mục
                </span>
                <span>
                  heap: <b>{fmt(p.heapRows)}</b> dòng
                </span>
              </div>
              <div style={{ ...ellipsis, color: 'var(--muted)' }}>
                {s.cur.m === 'keyset' ? 'bắt đầu ngay sau cursor, trả 20' : `vứt ${fmt((s.cur.page - 1) * PAGE)} dòng, trả 20`}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 2 }}>
                <div style={{ flex: 1, height: 12, borderRadius: 6, background: 'var(--panel-2)', border: '1px solid var(--line-2)', overflow: 'hidden' }}>
                  <div className={`tone-${msTone(p.ms)}`} style={{ width: `${bar}%`, height: '100%', background: 'var(--tone)' }} />
                </div>
                <b style={{ fontSize: 14, color: `var(--c-${msTone(p.ms)})`, width: 64, textAlign: 'right', whiteSpace: 'nowrap' }}>{msText(p.ms)}</b>
              </div>
            </div>
          ) : (
            <div style={{ padding: '10px', fontSize: 13.5, color: 'var(--muted)' }}>(bước này không chạy query)</div>
          )}
        </div>
      </Html>

      <Html x={576} y={286} w={364} h={110}>
        <div className={`minitable tone-${dbTone}`} style={{ height: '100%' }}>
          <div className="minitable-title">Postgres primary · 8 vCPU · cả cụm</div>
          <div style={{ padding: '4px 10px', fontSize: 13.5, lineHeight: 1.55 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={{ flex: 1, height: 12, borderRadius: 6, background: 'var(--panel-2)', border: '1px solid var(--line-2)', overflow: 'hidden' }}>
                <div className={`tone-${dbTone}`} style={{ width: `${s.db.cpu}%`, height: '100%', background: 'var(--tone)' }} />
              </div>
              <b style={{ fontSize: 14, color: `var(--c-${dbTone})`, width: 44, textAlign: 'right' }}>{s.db.cpu}%</b>
            </div>
            <div style={{ whiteSpace: 'nowrap' }}>
              cần {dec(Math.min(99, s.db.busy))} / {VCPU} core
            </div>
            <div style={{ whiteSpace: 'nowrap' }}>
              pool {s.db.used}/{POOLT} dùng
              {s.db.wait > 0 && <span style={{ color: 'var(--c-danger)' }}> · {fmt(s.db.wait)} chờ</span>}
            </div>
          </div>
        </div>
      </Html>

      {tiles.map((tl, i) => (
        <Html key={i} x={20 + i * 155} y={414} w={147} h={60}>
          <div className={`minitable tone-${tl.tone}`} style={{ height: '100%', padding: '3px 10px' }}>
            <div style={{ fontSize: 13, color: 'var(--muted)', whiteSpace: 'nowrap' }}>{tl.label}</div>
            <div style={{ fontSize: 21, fontWeight: 700, color: 'var(--tone)', whiteSpace: 'nowrap', lineHeight: 1.2 }}>{tl.value}</div>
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
        Bảng <code>products</code> 20 triệu dòng (heap ~9 GB), danh mục 7 có 2 triệu sản phẩm = 100.000 trang × 20. Trang danh sách lọc{' '}
        <code>category_id = 7</code>, sắp <code>price</code> tăng dần. 300 request/giây (95% ở trang 1–5), 4 instance API × pool 20, Postgres 16 8 vCPU
        + một replica, Redis cache số đếm.
      </p>
      <ul>
        <li>Với index (category_id, price, id): trang 1 ~0,3 ms; trang 5.000 ~160 ms; trang 50.000 (OFFSET 999.980) ~1,6 s.</li>
        <li>Một crawler 6 request/giây ở trang 50.000 cần ~9,6 core CPU: hơn cả máy 8 vCPU. Pool cạn, người dùng trang 1 cũng nhận 503.</li>
        <li>Keyset: mọi độ sâu ~0,35 ms. Deferred join: trang 50.000 ~250 ms.</li>
      </ul>

      <h2>Vì sao code ngây thơ hỏng</h2>
      <p>
        <code>LIMIT 20 OFFSET 999980</code> không "nhảy tới" dòng 999.981. Executor của Postgres tạo ra từng dòng theo thứ tự (Index Scan: đọc mục
        index, đọc tuple ở heap, kiểm tra visibility MVCC), node <code>Limit</code> đếm và vứt 999.980 dòng đầu. B-tree không lưu số thứ tự trong node
        nên không có đường tắt. Chi phí O(offset + limit).
      </p>
      <p>
        Hai lỗi đúng đắn đi kèm: dữ liệu đổi giữa hai lần bấm trang làm OFFSET <b>lặp</b> (dòng mới chen lên trước) hoặc <b>sót</b> (dòng phía trước bị
        xoá/đổi giá). Và nếu ORDER BY không có cột duy nhất (chỉ <code>price</code>), thứ tự giữa các dòng cùng giá không xác định: cùng một trang có
        thể ra kết quả khác nhau giữa hai lần gọi.
      </p>

      <h2>Các cách giải</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Chi phí trang sâu</th>
            <th>Nhảy trang N</th>
            <th>Lặp/sót khi dữ liệu đổi</th>
            <th>Độ phức tạp</th>
            <th>Dùng khi</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Index đúng (category_id, price, id)</td>
            <td>Trang 1 nhanh, trang sâu vẫn O(offset)</td>
            <td>—</td>
            <td>—</td>
            <td>Thấp</td>
            <td>Luôn luôn, là nền cho mọi cách</td>
          </tr>
          <tr>
            <td>OFFSET + chặn độ sâu</td>
            <td>Có trần (trang 500 ~16 ms)</td>
            <td>Tới trang 500</td>
            <td>Có</td>
            <td>Rất thấp</td>
            <td>Trang quản trị; hàng rào cho mọi API</td>
          </tr>
          <tr>
            <td>Deferred join</td>
            <td>O(offset) nhưng chỉ index-only (~6× rẻ hơn)</td>
            <td>Có</td>
            <td>Có</td>
            <td>Vừa (SQL tay)</td>
            <td>Cần giữ số trang, độ sâu vừa phải</td>
          </tr>
          <tr>
            <td>Keyset (cursor)</td>
            <td>O(limit), không phụ thuộc độ sâu</td>
            <td>Không (chỉ trước/sau)</td>
            <td>Tránh dịch vị trí; vẫn lặp/sót nếu khoá sắp xếp thay đổi</td>
            <td>Vừa+ (cursor, index theo sắp xếp)</td>
            <td>Feed, infinite scroll, API công khai, job đồng bộ</td>
          </tr>
          <tr>
            <td>Index phủ INCLUDE</td>
            <td>Bỏ đọc heap, vẫn O(offset)</td>
            <td>—</td>
            <td>—</td>
            <td>Thấp, nhưng index to gấp ~4</td>
            <td>Query đọc nhiều, ít cột, bảng ít ghi</td>
          </tr>
        </tbody>
      </table>
      <p>
        Đếm tổng: <code>COUNT(*)</code> trên 2 triệu dòng tốn ~240 ms vì MVCC buộc Postgres đếm thật. Thay bằng đếm có trần (
        <code>LIMIT 10001</code> → "10.000+"), ước lượng planner (<code>EXPLAIN</code> → Plan Rows, hoặc <code>pg_class.reltuples</code> cho cả bảng),
        hoặc bỏ tổng và trả <code>hasMore</code> (lấy LIMIT + 1 dòng).
      </p>
      <p className="muted">
        Đơn giản hoá: số liệu từ mô hình tay (dữ liệu nóng trong RAM, ~1,6 µs mỗi dòng Index Scan, ~0,25 µs mỗi mục Index Only Scan, crawler đều 6
        request/giây), để so sánh tương đối giữa các cách, không phải benchmark.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>ORDER BY không có cột duy nhất</b>: <code>ORDER BY price</code> → thứ tự các dòng cùng giá thay đổi giữa hai lần query; keyset theo
          price sót cả loạt.
        </li>
        <li>
          <b>Viết điều kiện keyset bằng OR</b> (<code>price {'>'} $1 OR (price = $1 AND id {'>'} $2)</code>): đúng nghĩa nhưng planner khó dùng làm
          điểm bắt đầu index. Dùng so sánh bộ <code>(price, id) {'>'} ($1, $2)</code>, mọi cột cùng chiều.
        </li>
        <li>
          <b>Trộn chiều sắp xếp</b> (<code>price DESC, id ASC</code>) mà vẫn dùng so sánh bộ: sai kết quả. Đổi id cùng chiều, hoặc viết điều kiện tách
          và tạo index đúng chiều.
        </li>
        <li>
          <b>Cột sắp xếp cho phép NULL</b>: <code>(NULL, 5) {'>'} (…)</code> ra NULL, dòng biến mất. Đặt NOT NULL hoặc <code>COALESCE</code> nhất quán
          cả index lẫn query.
        </li>
        <li>
          <b>Giá trị cursor qua float</b>: 1290000.10 thành 1290000.0999… → lặp/sót dòng. Giữ numeric dạng chuỗi/decimal.
        </li>
        <li>
          <b>Cursor là JSON trần</b>: client sửa được, lộ cấu trúc. Ký HMAC, có version, trả 400 khi không hợp lệ.
        </li>
        <li>
          <b>Index sai thứ tự</b> (price, category_id) hoặc thiếu id: thấy Incremental Sort, Rows Removed by Filter lớn trong EXPLAIN.
        </li>
        <li>
          <b>COUNT(*) mỗi request</b> để hiện "Trang x / y".
        </li>
      </ul>

      <h2>Vận hành</h2>
      <ul>
        <li>
          Metric: histogram latency endpoint danh sách theo nhóm độ sâu (<code>page_bucket</code> label: 1–10, 10–100, {'>'} 100); request/giây theo
          User-Agent/IP ở trang sâu; pool wait; CPU DB theo giây.
        </li>
        <li>
          Postgres: <code>pg_stat_statements</code> (query OFFSET lớn đứng đầu total_exec_time dù ít calls), <code>pg_stat_activity</code> (bao nhiêu
          query đang chạy lâu hơn 1 s), <code>Heap Fetches</code> và tuổi autovacuum nếu dựa vào Index Only Scan.
        </li>
        <li>
          Cảnh báo: p99 danh sách {'>'} 500 ms trong 5 phút; pool wait {'>'} 0 kéo dài; CPU DB {'>'} 85%; một IP {'>'} 1 request/giây vào trang {'>'}{' '}
          500.
        </li>
      </ul>
      <p>
        <b>Runbook "CPU DB tăng, không ai deploy"</b>:
      </p>
      <ol>
        <li>Xem top query (pg_stat_statements / pg_stat_activity), tìm OFFSET lớn.</li>
        <li>Truy nguồn: log gateway theo IP/UA, độ sâu trang.</li>
        <li>Cầm máu: rate limit trang sâu, robots.txt, statement_timeout 2 s cho role api.</li>
        <li>Sửa: chặn độ sâu ngay; lên kế hoạch keyset cho API/feed; bỏ COUNT(*).</li>
      </ol>

      <h2>Kiểm tra bằng tay</h2>
      <pre>
        <code>{`# 1. Sinh dữ liệu: 2 triệu sản phẩm cho danh mục 7
psql -c "INSERT INTO products (category_id, name, price)
  SELECT 7, 'sp ' || g, (random()*5000000)::numeric(12,2) FROM generate_series(1, 2000000) g"
psql -c "CREATE INDEX idx_cat_price_id ON products (category_id, price, id); VACUUM ANALYZE products"

# 2. So sánh trang nông và trang sâu
psql -c "EXPLAIN (ANALYZE, BUFFERS) SELECT id, name, price FROM products
  WHERE category_id = 7 ORDER BY price, id LIMIT 20 OFFSET 0"
psql -c "EXPLAIN (ANALYZE, BUFFERS) SELECT id, name, price FROM products
  WHERE category_id = 7 ORDER BY price, id LIMIT 20 OFFSET 999980"

# 3. Keyset ở cùng độ sâu: lấy (price, id) của dòng 999.980 rồi hỏi "sau nó"
psql -c "EXPLAIN (ANALYZE, BUFFERS) SELECT id, name, price FROM products
  WHERE category_id = 7 AND (price, id) > (2499990.12, 1234567) ORDER BY price, id LIMIT 21"

# 4. Tải: 20 luồng đi trang sâu, xem p99 trang 1 cùng lúc
hey -z 60s -c 20 "http://localhost:8080/products?cat=7&page=50000" &
hey -z 60s -c 50 "http://localhost:8080/products?cat=7&page=1"

# 5. Tái hiện lặp dòng: mở trang 1, chèn sản phẩm rẻ nhất, mở trang 2
curl "localhost:8080/products?cat=7&page=1&size=3"
psql -c "INSERT INTO products (category_id, name, price) VALUES (7, 'X', 0.01)"
curl "localhost:8080/products?cat=7&page=2&size=3"   # dòng cuối trang 1 xuất hiện lại`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>Vì sao OFFSET 1.000.000 chậm kể cả khi có index? Chi phí tăng theo gì?</li>
        <li>Viết query keyset cho ORDER BY price, id. Vì sao cần id? Vì sao dùng so sánh bộ?</li>
        <li>Thiết kế index cho WHERE category_id = ? AND brand = ? ORDER BY price DESC, id DESC.</li>
        <li>Keyset làm trang trước thế nào? Làm "Trang cuối" thế nào?</li>
        <li>Deferred join là gì, khi nào có lợi, khi nào vô ích?</li>
        <li>Vì sao COUNT(*) trên Postgres đắt? Các cách hiện tổng số mà không đếm mỗi request?</li>
        <li>OFFSET lặp/sót dòng khi nào? Keyset có cho "ảnh chụp" nhất quán không?</li>
      </ol>

      <h2>Bài tập tự làm</h2>
      <ol>
        <li>Dựng Postgres + API (docker compose), sinh 2 triệu sản phẩm, endpoint /products dùng OFFSET.</li>
        <li>Đo latency trang 1, 100, 5.000, 50.000 với không index, index (category_id), (category_id, price, id), index phủ.</li>
        <li>Cài chặn trang 500, deferred join và keyset (next + prev, cursor ký HMAC). Đo lại.</li>
        <li>Chạy hey 20 luồng vào trang sâu song song 50 luồng trang 1: so p99 trang 1 giữa OFFSET và keyset.</li>
        <li>Viết test tái hiện lặp/sót dòng khi chèn/xoá giữa hai trang; thử cả cập nhật price qua cursor để thấy giới hạn của keyset khi khoá sắp xếp thay đổi.</li>
        <li>Thay "Trang x / y" bằng đếm có trần và bằng ước lượng EXPLAIN; so thời gian.</li>
      </ol>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/database/indexing">Index</a>, <a href="/courses/database/btree">B-tree</a>,{' '}
          <a href="/courses/database/query-planner">Query planner &amp; EXPLAIN</a>, <a href="/courses/database/mvcc">MVCC</a>.
        </li>
        <li>
          <a href="/courses/database/connection-pool">Connection pool</a>, <a href="/courses/database/replication">Replication</a>,{' '}
          <a href="/courses/scalability-reliability/redis-cache">Redis cache</a>.
        </li>
        <li>
          <a href="/courses/api-security/rest-api-design">Thiết kế REST API</a>, <a href="/courses/api-security/rate-limiting">Rate limiting</a>.
        </li>
        <li>
          Cùng bộ bài toán: <a href="/courses/capstone/slow-api-incident">Sự cố API chậm</a>, <a href="/courses/capstone/cache-stampede">Cache stampede</a>,{' '}
          <a href="/courses/capstone/data-export">Xuất dữ liệu lớn</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'deep-pagination',
  section: 'capstone',
  order: 924,
  level: 'Middle',
  title: 'Phân trang 20 triệu sản phẩm có lọc và sắp xếp',
  short: 'OFFSET 1.000.000 chậm thế nào: keyset, index phủ, đếm ước lượng',
  summary:
    'Trang càng sâu càng chậm vì OFFSET; keyset pagination với cursor, index đúng thứ tự lọc + sắp xếp, COUNT(*) đắt thay bằng ước lượng, dữ liệu thay đổi giữa hai trang.',
  code: [
    { name: 'catalog', lang: 'go', source: '', variants: CATALOG, caption: 'OFFSET ngây thơ, chặn độ sâu, deferred join, keyset (sau/trước), đếm có trần' },
    { name: 'catalog.sql', lang: 'sql', source: SQL, caption: 'Schema, EXPLAIN, các index, keyset, đếm, quan sát' },
  ],
  inputs: [
    {
      key: 'method',
      label: 'Cách sửa',
      type: 'select',
      options: [
        { value: 'cap', label: 'Cách 1: OFFSET + chặn trang 500' },
        { value: 'deferred', label: 'Cách 2: deferred join' },
        { value: 'keyset', label: 'Cách 3: keyset (cursor)' },
      ],
    },
    {
      key: 'depth',
      label: 'Độ sâu trang',
      type: 'select',
      options: [
        { value: '1', label: 'Trang 1' },
        { value: '100', label: 'Trang 100' },
        { value: '5000', label: 'Trang 5.000' },
        { value: '50000', label: 'Trang 50.000 (OFFSET 999.980)' },
      ],
    },
    {
      key: 'index',
      label: 'Index',
      type: 'select',
      options: [
        { value: 'none', label: 'Không có index' },
        { value: 'category', label: '(category_id)' },
        { value: 'wrong', label: '(price, category_id): sai thứ tự' },
        { value: 'composite', label: '(category_id, price, id)' },
        { value: 'covering', label: '(category_id, price, id) INCLUDE (name, thumb)' },
      ],
    },
  ],
  defaults: { method: 'keyset', depth: '50000', index: 'composite' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Request / API' },
    { tone: 'kernel', label: 'Postgres, index' },
    { tone: 'danger', label: 'Đọc rồi vứt, quá tải' },
    { tone: 'ok', label: 'Keyset, đã sửa' },
    { tone: 'dns', label: 'Redis, đếm' },
  ],
};

export default lesson;
