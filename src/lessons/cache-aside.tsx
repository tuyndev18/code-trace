import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Link = 'AC' | 'AD' | 'BC' | 'BD';

interface App {
  status: string;
  tone: Tone;
  line1: string;
  line2: string;
}

interface S {
  t: number;
  cache: { val: number; ttl: number } | null;
  db: number;
  hl: ('cache' | 'db' | 'A' | 'B')[];
  A: App;
  B: App;
  pkt: { key: string; link: Link; text: string; tone: Tone } | null;
  read: { who: string; val: number; db: number } | null;
  hits: number;
  misses: number;
}

const READ: CodeFile['variants'] = {
  go: {
    file: 'read.go',
    source: `// read.go: đọc theo cache-aside (go-redis + pgx)
func GetProduct(ctx context.Context, id int64) (*Product, error) {
	key := fmt.Sprintf("product:%d", id) «key»
	if hit, err := rdb.Get(ctx, key).Bytes(); err == nil { «get»
		var p Product
		return &p, json.Unmarshal(hit, &p) // hit: không chạm DB «hit»
	}
	var p Product
	err := db.QueryRow(ctx, "SELECT id, price FROM products WHERE id=$1", id). «select»
		Scan(&p.ID, &p.Price)
	if err != nil {
		return nil, err
	}
	b, _ := json.Marshal(p)
	rdb.Set(ctx, key, b, 60*time.Second) // TTL 60s «set»
	return &p, nil «ret»
}
`,
  },
  node: {
    file: 'read.ts',
    source: `// read.ts: đọc theo cache-aside (ioredis + pg)
export async function getProduct(id: number): Promise<Product> {
  const key = "product:" + id; «key»
  const hit = await redis.get(key); «get»
  if (hit) return JSON.parse(hit) as Product; // hit: không chạm DB «hit»
  const { rows } = await db.query("SELECT id, price FROM products WHERE id=$1", [id]); «select»
  await redis.set(key, JSON.stringify(rows[0]), "EX", 60); // TTL 60s «set»
  return rows[0]; «ret»
}
`,
  },
  java: {
    file: 'ProductReader.java',
    source: `// ProductReader.java: đọc theo cache-aside (Spring Data Redis + JdbcTemplate)
@Service
@RequiredArgsConstructor
class ProductReader {
  private final StringRedisTemplate redis;
  private final JdbcTemplate jdbc;
  private final ObjectMapper json;

  Product getProduct(long id) throws JsonProcessingException {
    String key = "product:" + id; «key»
    String hit = redis.opsForValue().get(key); «get»
    if (hit != null) return json.readValue(hit, Product.class); // hit: không chạm DB «hit»
    Product row = jdbc.queryForObject("SELECT id, price FROM products WHERE id = ?", «select»
        new DataClassRowMapper<>(Product.class), id);
    redis.opsForValue().set(key, json.writeValueAsString(row), Duration.ofSeconds(60)); // TTL 60s «set»
    return row; «ret»
  }
}
`,
  },
  csharp: {
    file: 'ProductReader.cs',
    source: `// ProductReader.cs: đọc theo cache-aside (StackExchange.Redis + Npgsql/Dapper)
public class ProductReader(IDatabase redis, NpgsqlDataSource db)
{
    public async Task<Product> GetProduct(long id)
    {
        var key = $"product:{id}"; «key»
        RedisValue hit = await redis.StringGetAsync(key); «get»
        if (hit.HasValue) return JsonSerializer.Deserialize<Product>(hit.ToString())!; // hit: không chạm DB «hit»
        await using var conn = await db.OpenConnectionAsync();
        var row = await conn.QuerySingleAsync<Product>( «select»
            "SELECT id, price FROM products WHERE id = @id", new { id });
        await redis.StringSetAsync(key, JsonSerializer.Serialize(row), TimeSpan.FromSeconds(60)); // TTL 60s «set»
        return row; «ret»
    }
}
`,
  },
  rust: {
    file: 'read.rs',
    source: `// read.rs: đọc theo cache-aside (redis-rs + sqlx)
async fn get_product(id: i64, rdb: &mut MultiplexedConnection, db: &PgPool) -> anyhow::Result<Product> {
    let key = format!("product:{id}"); «key»
    let hit: Option<String> = rdb.get(&key).await?; «get»
    if let Some(s) = hit { return Ok(serde_json::from_str(&s)?); } // hit: không chạm DB «hit»
    let row: Product = sqlx::query_as("SELECT id, price FROM products WHERE id = $1") «select»
        .bind(id).fetch_one(db).await?;
    let _: () = rdb.set_ex(&key, serde_json::to_string(&row)?, 60).await?; // TTL 60s «set»
    Ok(row) «ret»
}
`,
  },
};

const WRITE: CodeFile['variants'] = {
  go: {
    file: 'write.go',
    source: `// write.go: ghi DB trước, rồi xử lý cache
func UpdatePrice(ctx context.Context, id, price int64) error {
	_, err := db.Exec(ctx, "UPDATE products SET price=$1 WHERE id=$2", price, id) «update»
	if err != nil {
		return err
	}
	key := fmt.Sprintf("product:%d", id)
	if Strategy == "delete" { «del»
		return rdb.Del(ctx, key).Err() // lần đọc sau tự nạp lại «del»
	}
	b, _ := json.Marshal(Product{ID: id, Price: price}) «set»
	return rdb.Set(ctx, key, b, 60*time.Second).Err() «set»
}
`,
  },
  node: {
    file: 'write.ts',
    source: `// write.ts: ghi DB trước, rồi xử lý cache
export async function updatePrice(id: number, price: number) {
  await db.query("UPDATE products SET price=$1 WHERE id=$2", [price, id]); «update»
  const key = "product:" + id;
  if (STRATEGY === "delete") { «del»
    await redis.del(key); // lần đọc sau tự nạp lại «del»
  } else { «set»
    await redis.set(key, JSON.stringify({ id, price }), "EX", 60); «set»
  }
}
`,
  },
  java: {
    file: 'ProductWriter.java',
    source: `// ProductWriter.java: ghi DB trước, rồi xử lý cache
@Service
@RequiredArgsConstructor
class ProductWriter {
  static final String STRATEGY = "delete"; // hoặc "update"
  private final StringRedisTemplate redis;
  private final JdbcTemplate jdbc;
  private final ObjectMapper json;

  void updatePrice(long id, long price) throws JsonProcessingException {
    jdbc.update("UPDATE products SET price = ? WHERE id = ?", price, id); «update»
    String key = "product:" + id;
    if (STRATEGY.equals("delete")) { «del»
      redis.delete(key); // lần đọc sau tự nạp lại «del»
    } else { «set»
      redis.opsForValue().set(key, json.writeValueAsString(new Product(id, price)), Duration.ofSeconds(60)); «set»
    }
  }
}
`,
  },
  csharp: {
    file: 'ProductWriter.cs',
    source: `// ProductWriter.cs: ghi DB trước, rồi xử lý cache
public class ProductWriter(IDatabase redis, NpgsqlDataSource db)
{
    const string Strategy = "delete"; // hoặc "update"

    public async Task UpdatePrice(long id, long price)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("UPDATE products SET price = @price WHERE id = @id", new { price, id }); «update»
        var key = $"product:{id}";
        if (Strategy == "delete") «del»
            await redis.KeyDeleteAsync(key); // lần đọc sau tự nạp lại «del»
        else «set»
            await redis.StringSetAsync(key, JsonSerializer.Serialize(new Product(id, price)), TimeSpan.FromSeconds(60)); «set»
    }
}
`,
  },
  rust: {
    file: 'write.rs',
    source: `// write.rs: ghi DB trước, rồi xử lý cache
async fn update_price(id: i64, price: i64, rdb: &mut MultiplexedConnection, db: &PgPool) -> anyhow::Result<()> {
    sqlx::query("UPDATE products SET price = $1 WHERE id = $2") «update»
        .bind(price).bind(id).execute(db).await?;
    let key = format!("product:{id}");
    if STRATEGY == "delete" { «del»
        let _: () = rdb.del(&key).await?; // lần đọc sau tự nạp lại «del»
    } else { «set»
        let json = serde_json::to_string(&Product { id, price })?;
        let _: () = rdb.set_ex(&key, json, 60).await?; «set»
    }
    Ok(())
}
`,
  },
};

const IDLE: App = { status: 'rảnh', tone: 'muted', line1: '', line2: '' };

function build(inputs: Record<string, unknown>) {
  const strategy = String(inputs.strategy ?? 'delete') === 'update' ? 'update' : 'delete';
  const race = inputs.race !== false;
  const del = strategy === 'delete';

  const r = recorder<S>({
    t: 0,
    cache: null,
    db: 100,
    hl: [],
    A: { ...IDLE },
    B: { ...IDLE },
    pkt: null,
    read: null,
    hits: 0,
    misses: 0,
  });
  const s = r.state;
  const pk = (key: string, link: Link, text: string, tone: Tone = 'app') => {
    s.pkt = { key, link, text, tone };
  };

  /* ---------- 1. Đọc lần đầu ---------- */
  r.step({
    title: 'Cache rỗng, DB là nguồn sự thật',
    note: (
      <>
        <p>
          Hai instance của cùng một API (<b>App A</b>, <b>App B</b>) dùng chung một Redis và một PostgreSQL. Trang sản phẩm đọc rất nhiều,
          giá hiếm khi đổi. Mỗi lần đọc DB tốn cỡ vài ms và chiếm một connection; đọc Redis trong cùng datacenter cỡ 0,2–0,5 ms (số liệu
          minh hoạ, tuỳ hạ tầng).
        </p>
        <p>
          <b>Cache-aside</b> (lazy loading): ứng dụng tự quản cache. Đọc thì hỏi cache trước; thiếu thì lấy từ DB rồi nhét vào cache. DB luôn
          là <b>nguồn sự thật</b>; cache chỉ là bản sao có thể cũ.
        </p>
      </>
    ),
    log: log.os('redis: 0 keys · postgres: products(42).price = 100k'),
  });

  r.step(
    {
      title: 'A đọc sản phẩm 42: cache miss',
      note: (
        <p>
          A gửi <code>GET product:42</code> tới Redis. Cache rỗng nên trả về <code>nil</code>: <b>cache miss</b>. Lần đọc đầu tiên luôn miss;
          cache "ấm" dần theo thời gian.
        </p>
      ),
      code: 'read:@key,@get',
      log: log.net('A → redis: GET product:42 → nil (miss)'),
    },
    () => {
      s.t = 1;
      s.misses += 1;
      s.A = { status: 'getProduct(42)', tone: 'app', line1: 'cache: miss', line2: '' };
      pk('g1', 'AC', 'GET → nil', 'danger');
      s.hl = ['A', 'cache'];
    },
  );

  r.step(
    {
      title: 'A đọc DB: price = 100k',
      note: <p>Miss thì phải hỏi DB. Câu SELECT trả về giá 100k. Đây là phần chậm mà cache muốn tránh lặp lại.</p>,
      code: 'read:@select',
      log: log.net('A → postgres: SELECT … WHERE id=42 → 100k (5ms)'),
    },
    () => {
      s.t = 6;
      s.A.line1 = 'row.price = 100k';
      pk('q1', 'AD', 'SELECT → 100k', 'hw');
      s.hl = ['A', 'db'];
    },
  );

  r.step(
    {
      title: 'A nạp cache với TTL 60s',
      note: (
        <>
          <p>
            A ghi kết quả vào Redis kèm <b>TTL 60 giây</b>: sau 60 giây Redis tự xoá key. TTL là <b>lưới an toàn</b>: dù có bug nào làm cache
            lệch DB, độ lệch cũng không kéo dài quá 60 giây.
          </p>
        </>
      ),
      code: 'read:@set,@ret',
      log: log.net('A → redis: SET product:42 100k EX 60'),
    },
    () => {
      s.t = 7;
      s.cache = { val: 100, ttl: 60 };
      pk('s1', 'AC', 'SET 100k EX 60', 'app');
      s.hl = ['A', 'cache'];
      s.read = { who: 'A', val: 100, db: s.db };
      s.A = { status: 'trả 100k', tone: 'ok', line1: 'row.price = 100k', line2: 'miss: tốn ~6ms' };
    },
  );

  r.step(
    {
      title: 'B đọc cùng sản phẩm: cache hit',
      note: (
        <p>
          Một giây sau, request khác vào App B. Lệnh <code>GET</code> trả về ngay: <b>cache hit</b>, không chạm DB. Nếu 99% lượt đọc là hit
          thì DB chỉ chịu 1% tải đọc. Đó là toàn bộ lý do tồn tại của cache.
        </p>
      ),
      code: 'read:@get,@hit',
      log: log.ok('B → redis: GET product:42 → 100k (hit, 0.3ms)'),
    },
    () => {
      s.t = 1000;
      s.hits += 1;
      s.cache!.ttl = 59;
      s.A = { ...IDLE };
      s.B = { status: 'trả 100k', tone: 'ok', line1: 'cache: hit', line2: 'không chạm DB' };
      pk('g2', 'BC', 'GET → 100k', 'ok');
      s.hl = ['B', 'cache'];
      s.read = { who: 'B', val: 100, db: s.db };
    },
  );

  /* ---------- 2. Ghi ---------- */
  r.step(
    {
      title: 'Admin đổi giá: B cập nhật DB = 120k',
      note: (
        <>
          <p>
            B chạy <code>updatePrice(42, 120)</code>. Bước đầu luôn là ghi <b>DB</b>, vì DB là nguồn sự thật. Ngay lúc này cache vẫn giữ
            100k: có một khoảnh khắc ngắn cache và DB lệch nhau.
          </p>
        </>
      ),
      code: 'write:@update',
      log: log.net('B → postgres: UPDATE price=120k'),
    },
    () => {
      s.t = 5000;
      s.cache!.ttl = 55;
      s.db = 120;
      s.B = { status: 'updatePrice(42,120)', tone: 'kernel', line1: 'DB đã = 120k', line2: '' };
      pk('u1', 'BD', 'UPDATE 120k', 'hw');
      s.hl = ['B', 'db'];
    },
  );

  r.step(
    {
      title: del ? 'B xoá key trong cache' : 'B ghi đè cache = 120k',
      note: del ? (
        <>
          <p>
            Chiến lược <b>xoá</b> (invalidate): B không tự tính giá trị mới cho cache mà chỉ <code>DEL</code> key. Lần đọc sau sẽ miss và nạp
            giá trị mới nhất từ DB.
          </p>
          <p>
            Ưu điểm: đơn giản, không nạp cache cho dữ liệu không ai đọc, và DEL là idempotent nên thứ tự giữa các writer không quan trọng.
            Nhược điểm: lần đọc ngay sau đó chậm (miss). Lưu ý: DEL phải chạy <b>sau khi transaction đã COMMIT</b>; xoá trước commit thì một
            reader có thể nạp lại giá cũ ngay.
          </p>
        </>
      ) : (
        <>
          <p>
            Chiến lược <b>ghi đè</b> (write-through kiểu tự làm): B <code>SET</code> luôn giá mới vào cache. Lần đọc sau hit ngay, không phải
            chờ DB.
          </p>
          <p>Nhược điểm: nhiều writer chạy song song có thể ghi đè cache sai thứ tự (bật Inputs → Race để xem).</p>
        </>
      ),
      code: del ? 'write:@del' : 'write:@set',
      log: del ? log.net('B → redis: DEL product:42') : log.net('B → redis: SET product:42 120k EX 60'),
    },
    () => {
      s.t = 5002;
      s.cache = del ? null : { val: 120, ttl: 60 };
      s.B = { status: del ? 'DEL cache' : 'SET cache 120k', tone: 'kernel', line1: 'DB đã = 120k', line2: del ? 'cache: đã xoá' : 'cache: 120k' };
      pk('d1', 'BC', del ? 'DEL product:42' : 'SET 120k', 'kernel');
      s.hl = ['B', 'cache'];
    },
  );

  r.step(
    {
      title: del ? 'A đọc lại: miss → nạp 120k' : 'A đọc lại: hit 120k',
      note: del ? (
        <p>
          A đọc: miss (key vừa bị xoá), SELECT ra 120k, SET vào cache. Người dùng thấy giá mới. Với một luồng ghi và một luồng đọc tuần tự,
          mọi thứ đều đúng.
        </p>
      ) : (
        <p>A đọc: hit ngay giá 120k. Người dùng thấy giá mới mà không tốn một lượt đọc DB.</p>
      ),
      code: del ? 'read:@get,@hit,@select,@set,@ret' : 'read:@get,@hit',
      log: del ? log.ok('A: miss → SELECT 120k → SET EX 60') : log.ok('A: hit 120k'),
    },
    () => {
      s.t = 6000;
      if (del) {
        s.misses += 1;
        s.cache = { val: 120, ttl: 60 };
        pk('g3', 'AD', 'SELECT → 120k', 'hw');
        s.A = { status: 'trả 120k', tone: 'ok', line1: 'miss → DB → SET', line2: '' };
        s.hl = ['A', 'db', 'cache'];
      } else {
        s.hits += 1;
        s.cache!.ttl = 59;
        pk('g3', 'AC', 'GET → 120k', 'ok');
        s.A = { status: 'trả 120k', tone: 'ok', line1: 'cache: hit', line2: '' };
        s.hl = ['A', 'cache'];
      }
      s.B = { ...IDLE };
      s.read = { who: 'A', val: 120, db: s.db };
    },
  );

  /* ---------- 3. Race ---------- */
  if (!race) {
    r.step(
      {
        title: 'TTL hết hạn: key tự biến mất',
        note: (
          <p>
            60 giây sau lần SET, Redis tự xoá key. Lưu ý GET <b>không</b> gia hạn TTL: key nóng đến mấy cũng hết hạn đúng giờ. Lần đọc tiếp
            theo miss và nạp lại từ DB. TTL vừa giải phóng bộ nhớ, vừa giới hạn thời gian cache có thể sai.
          </p>
        ),
        log: log.os('redis: product:42 expired'),
      },
      () => {
        s.t = 66000;
        s.cache = null;
        s.A = { ...IDLE };
        s.pkt = null;
        s.hl = ['cache'];
      },
    );
  } else if (del) {
    r.step(
      {
        title: 'Race: key hết hạn, A đọc và bị miss',
        note: (
          <>
            <p>
              Giờ xem trường hợp hai request chạy <b>xen kẽ</b>. Key vừa hết TTL. A đọc sản phẩm 42 và bị miss. Đây là kịch bản kinh điển
              làm cache-aside với chiến lược xoá bị <b>stale</b>.
            </p>
          </>
        ),
        code: 'read:@get',
        log: log.net('A → redis: GET product:42 → nil (miss)'),
      },
      () => {
        s.t = 66000;
        s.cache = null;
        s.misses += 1;
        s.A = { status: 'getProduct(42)', tone: 'app', line1: 'cache: miss', line2: '' };
        pk('g4', 'AC', 'GET → nil', 'danger');
        s.hl = ['A', 'cache'];
        s.read = null;
      },
    );
    r.step(
      {
        title: 'A đọc DB được 120k… rồi bị khựng',
        note: (
          <p>
            A SELECT ra 120k và giữ trong biến cục bộ. Đúng lúc đó tiến trình A bị khựng: GC pause 200 ms, CPU bị tranh, hoặc gói tin tới Redis
            đi chậm. Giá trị A đang cầm <b>có thể trở nên cũ</b> trước khi kịp ghi vào cache.
          </p>
        ),
        code: 'read:@select',
        log: [log.net('A → postgres: SELECT → 120k'), log.warn('A: GC pause …')],
      },
      () => {
        s.t = 66005;
        s.A = { status: 'khựng (GC pause)', tone: 'danger', line1: 'row.price = 120k', line2: 'chưa kịp SET cache' };
        pk('q4', 'AD', 'SELECT → 120k', 'hw');
        s.hl = ['A', 'db'];
      },
    );
    r.step(
      {
        title: 'Trong lúc đó B đổi giá thành 150k',
        note: (
          <p>
            B cập nhật DB = 150k. Biến cục bộ của A (120k) giờ đã <b>cũ</b>, nhưng A không biết.
          </p>
        ),
        code: 'write:@update',
        log: log.net('B → postgres: UPDATE price=150k'),
      },
      () => {
        s.t = 66050;
        s.db = 150;
        s.B = { status: 'updatePrice(42,150)', tone: 'kernel', line1: 'DB đã = 150k', line2: '' };
        pk('u2', 'BD', 'UPDATE 150k', 'hw');
        s.hl = ['B', 'db'];
      },
    );
    r.step(
      {
        title: 'B xoá cache: nhưng cache đang rỗng',
        note: (
          <p>
            B làm đúng quy trình: <code>DEL product:42</code>. Nhưng key đang không tồn tại nên lệnh xoá chẳng có tác dụng gì. Việc "dọn dẹp"
            của B xảy ra <b>trước</b> khi giá trị cũ kịp được ghi vào.
          </p>
        ),
        code: 'write:@del',
        log: log.net('B → redis: DEL product:42 → 0 (không có key)'),
      },
      () => {
        s.t = 66052;
        s.B = { status: 'DEL cache', tone: 'kernel', line1: 'DB đã = 150k', line2: 'DEL → 0 key' };
        pk('d2', 'BC', 'DEL → 0', 'kernel');
        s.hl = ['B', 'cache'];
      },
    );
    r.step(
      {
        title: 'A tỉnh dậy và SET cache = 120k (cũ!)',
        note: (
          <>
            <p>
              A chạy tiếp lệnh ghi cache: <code>SET product:42 120k EX 60</code>. Cache giờ chứa 120k trong khi DB là 150k. Không ai xoá nó nữa:{' '}
              <b>stale</b> cho tới khi TTL hết.
            </p>
            <p>
              Thứ tự gây lỗi: <b>A đọc DB → B ghi DB → B xoá cache → A ghi cache</b>. Hiếm, vì A phải chậm hơn cả một lần ghi DB, nhưng với
              hàng triệu request mỗi ngày, hiếm vẫn là chắc chắn xảy ra.
            </p>
          </>
        ),
        code: 'read:@set',
        log: log.warn('A → redis: SET product:42 120k EX 60 (stale!)'),
      },
      () => {
        s.t = 66210;
        s.cache = { val: 120, ttl: 60 };
        s.A = { status: 'SET cache 120k', tone: 'danger', line1: 'row.price = 120k', line2: 'giá trị đã cũ' };
        s.B = { ...IDLE };
        pk('s4', 'AC', 'SET 120k EX 60', 'danger');
        s.hl = ['A', 'cache'];
      },
    );
  } else {
    r.step(
      {
        title: 'Race: hai admin đổi giá gần như cùng lúc',
        note: (
          <p>
            Một phút sau, key cũ đã hết TTL. Admin 1 (qua App A) đặt giá 130k, admin 2 (qua App B) đặt 150k, cách nhau vài mili giây. A ghi
            DB trước: DB = 130k.
          </p>
        ),
        code: 'write:@update',
        log: log.net('A → postgres: UPDATE price=130k'),
      },
      () => {
        s.t = 66000;
        s.cache = null;
        s.db = 130;
        s.A = { status: 'updatePrice(42,130)', tone: 'kernel', line1: 'DB đã = 130k', line2: '' };
        pk('u3', 'AD', 'UPDATE 130k', 'hw');
        s.hl = ['A', 'db'];
        s.read = null;
      },
    );
    r.step(
      {
        title: 'A bị khựng; B ghi DB = 150k',
        note: (
          <p>
            A bị khựng trước khi kịp cập nhật cache. B ghi DB sau: DB = <b>150k</b>. Theo DB, B là người thắng vì ghi sau cùng.
          </p>
        ),
        code: 'write:@update',
        log: [log.warn('A: GC pause …'), log.net('B → postgres: UPDATE price=150k')],
      },
      () => {
        s.t = 66004;
        s.db = 150;
        s.A = { status: 'khựng (GC pause)', tone: 'danger', line1: 'DB đã = 130k', line2: 'chưa kịp SET cache' };
        s.B = { status: 'updatePrice(42,150)', tone: 'kernel', line1: 'DB đã = 150k', line2: '' };
        pk('u4', 'BD', 'UPDATE 150k', 'hw');
        s.hl = ['A', 'B', 'db'];
      },
    );
    r.step(
      {
        title: 'B SET cache = 150k',
        note: <p>B ghi giá của mình vào cache. Lúc này cache và DB khớp nhau (150k).</p>,
        code: 'write:@set',
        log: log.net('B → redis: SET product:42 150k'),
      },
      () => {
        s.t = 66006;
        s.cache = { val: 150, ttl: 60 };
        s.B = { status: 'SET cache 150k', tone: 'kernel', line1: 'DB đã = 150k', line2: 'cache: 150k' };
        pk('s5', 'BC', 'SET 150k', 'kernel');
        s.hl = ['B', 'cache'];
      },
    );
    r.step(
      {
        title: 'A tỉnh dậy và SET cache = 130k (sai thứ tự!)',
        note: (
          <>
            <p>
              A chạy tiếp và ghi 130k vào cache, đè lên 150k. DB nói 150k, cache nói 130k. Thứ tự ghi vào DB và thứ tự ghi vào cache{' '}
              <b>không giống nhau</b>, vì đó là hai hệ thống riêng và không có gì khoá chúng lại với nhau.
            </p>
            <p>
              Với chiến lược xoá, lỗi này không xảy ra: hai lệnh DEL theo thứ tự nào cũng cho cùng kết quả (key bị xoá). Đó là lý do{' '}
              <b>xoá</b> thường an toàn hơn <b>ghi đè</b>.
            </p>
          </>
        ),
        code: 'write:@set',
        log: log.warn('A → redis: SET product:42 130k (stale!)'),
      },
      () => {
        s.t = 66210;
        s.cache = { val: 130, ttl: 60 };
        s.A = { status: 'SET cache 130k', tone: 'danger', line1: 'ghi đè 150k', line2: 'giá trị đã cũ' };
        s.B = { ...IDLE };
        pk('s6', 'AC', 'SET 130k', 'danger');
        s.hl = ['A', 'cache'];
      },
    );
  }

  if (race) {
    const staleVal = s.cache!.val;
    r.step(
      {
        title: `Mọi lượt đọc trả ${staleVal}k, DB là 150k`,
        note: (
          <>
            <p>
              Hàng nghìn lượt đọc tiếp theo đều <b>hit</b> và nhận giá sai {staleVal}k. Không lỗi, không exception, không log cảnh báo. Chỉ có
              khách hàng thấy giá không khớp lúc thanh toán (vì thanh toán đọc DB).
            </p>
            <p>Thứ duy nhất chấm dứt tình trạng này là TTL hết hạn, hoặc lần cập nhật giá tiếp theo.</p>
          </>
        ),
        code: 'read:@get,@hit',
        log: log.warn(`B: hit ${staleVal}k ≠ DB 150k (stale tới khi TTL hết)`),
      },
      () => {
        s.t = 67000;
        s.hits += 1;
        s.cache!.ttl = 59;
        s.A = { ...IDLE };
        s.B = { status: `trả ${staleVal}k`, tone: 'danger', line1: 'cache: hit', line2: 'nhưng DB = 150k' };
        pk('g7', 'BC', `GET → ${staleVal}k`, 'danger');
        s.hl = ['B', 'cache'];
        s.read = { who: 'B', val: staleVal, db: s.db };
      },
    );
    r.step(
      {
        title: 'Các cách giảm stale',
        note: (
          <ul>
            <li>
              <b>Luôn có TTL</b>: giới hạn thời gian sai tối đa. Dữ liệu càng nhạy cảm, TTL càng ngắn.
            </li>
            <li>
              <b>Xoá thay vì ghi đè</b> khi ghi; <b>delayed double delete</b> (xoá, đợi, xoá lần nữa) chỉ giảm xác suất race.
              Reader hoặc replica chậm hơn thời gian đợi vẫn có thể nạp lại bản cũ sau lần xoá thứ hai.
            </li>
            <li>
              <b>Version/CAS</b>: dùng version tăng dần do DB cấp, chỉ SET nếu mới hơn bản đang có; không coi updated_at từ nhiều đồng hồ
              là thứ tự đáng tin. Khi xoá key phải giữ watermark/tombstone của version, nếu không bản cũ có thể được SET vào key rỗng (Lua script hoặc{' '}
              <code>WATCH</code>/<code>MULTI</code>).
            </li>
            <li>
              <b>Lease</b> (kiểu Facebook memcache): lúc miss, cache cấp một token; DEL làm token mất hiệu lực, nên SET muộn của A bị từ chối.
            </li>
            <li>
              <b>Xoá cache từ CDC</b>: đọc binlog/WAL của DB (Debezium) để xoá cache sau mỗi commit, theo đúng thứ tự commit, và tự thử lại
              nếu Redis lỗi.
            </li>
          </ul>
        ),
        log: log.os('fix: TTL · delete · version · CDC invalidation'),
      },
      () => {
        s.pkt = null;
        s.hl = [];
        s.B = { ...IDLE };
      },
    );
  }

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Cache-aside: <b>đọc</b> thì cache trước, miss thì DB rồi SET kèm TTL; <b>ghi</b> thì DB trước, rồi{' '}
            {del ? 'xoá key' : 'ghi đè key'}. Hit/miss trong bài: {s.hits}/{s.misses}.
          </p>
          <p>
            Cache luôn có thể cũ; câu hỏi chỉ là cũ bao lâu. Thử đổi <b>Chiến lược ghi</b> và bật/tắt <b>Race</b> trong tab Inputs để thấy
            từng kiểu stale xuất hiện thế nào.
          </p>
        </>
      ),
      log: log.ok(`hits=${s.hits} misses=${s.misses}`),
    },
    () => {
      s.pkt = null;
      s.hl = [];
      s.A = { ...IDLE };
      s.B = { ...IDLE };
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const LINKS: Record<Link, [[number, number], [number, number]]> = {
  AC: [
    [250, 115],
    [560, 115],
  ],
  AD: [
    [250, 200],
    [560, 350],
  ],
  BC: [
    [250, 320],
    [560, 190],
  ],
  BD: [
    [250, 400],
    [560, 400],
  ],
};

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const p = s.pkt;
  const mid = (l: Link): [number, number] => {
    const [[x1, y1], [x2, y2]] = LINKS[l];
    const f = l === 'AD' ? 0.62 : l === 'BC' ? 0.38 : 0.5;
    return [x1 + (x2 - x1) * f, y1 + (y2 - y1) * f];
  };
  const stale = s.cache && s.cache.val !== s.db;
  const secs = (s.t / 1000).toFixed(3);
  return (
    <Stage label="Cache-aside với Redis và PostgreSQL">
      <Label x={20} y={30} size={16} weight={700}>
        Cache-aside · product:42
      </Label>
      <Label x={20} y={50} size={13} tone="muted" mono>
        t = {secs}s · hit {s.hits} · miss {s.misses}
      </Label>

      {(Object.keys(LINKS) as Link[]).map((l) => (
        <Wire
          key={l}
          from={LINKS[l][0]}
          to={LINKS[l][1]}
          tone={l.endsWith('C') ? 'kernel' : 'hw'}
          dashed={p?.link !== l}
          active={p?.link === l}
        />
      ))}

      <AppBox x={20} y={66} name="App A" app={s.A} active={s.hl.includes('A')} />
      <AppBox x={20} y={276} name="App B" app={s.B} active={s.hl.includes('B')} />

      <Box x={560} y={40} w={380} h={190} title="Redis (cache)" sub="nhanh, có thể cũ" tone="kernel" active={s.hl.includes('cache')} />
      <Html x={576} y={100} w={348} h={80}>
        <MiniTable
          tone={stale ? 'danger' : 'kernel'}
          head={['key', 'value', 'TTL']}
          rows={s.cache ? [['product:42', `price: ${s.cache.val}k`, `${s.cache.ttl}s`]] : []}
          highlight={s.cache && s.hl.includes('cache') ? [0] : []}
          empty="(không có key)"
        />
      </Html>
      {stale && <Pill x={576} y={196} text={`STALE: cache ${s.cache!.val}k ≠ DB ${s.db}k`} tone="danger" solid />}

      <Box x={560} y={290} w={380} h={160} title="PostgreSQL" sub="nguồn sự thật" tone="hw" active={s.hl.includes('db')} />
      <Html x={576} y={350} w={348} h={80}>
        <MiniTable
          tone="hw"
          head={['id', 'name', 'price']}
          rows={[['42', 'Áo khoác', `${s.db}k`]]}
          highlight={s.hl.includes('db') ? [0] : []}
        />
      </Html>

      {p && <Packet key={p.key} x={mid(p.link)[0]} y={mid(p.link)[1]} layers={[{ text: p.text, tone: p.tone }]} />}

      <Label x={20} y={500} size={14} weight={600}>
        Người dùng vừa thấy:
      </Label>
      {s.read ? (
        <>
          <Label x={168} y={500} size={14} mono>
            {s.read.who} trả {s.read.val}k
          </Label>
          <Pill
            x={290}
            y={486}
            text={s.read.val === s.read.db ? 'khớp DB ✓' : `SAI: DB = ${s.read.db}k`}
            tone={s.read.val === s.read.db ? 'ok' : 'danger'}
            solid
          />
        </>
      ) : (
        <Label x={168} y={500} size={14} tone="muted">
          (chưa có lượt đọc)
        </Label>
      )}
    </Stage>
  );
}

function AppBox({ x, y, name, app, active }: { x: number; y: number; name: string; app: App; active: boolean }) {
  return (
    <Box x={x} y={y} w={230} h={170} title={name} sub="API server" tone={app.tone === 'muted' ? 'app' : app.tone} active={active}>
      <Pill x={12} y={50} text={app.status} tone={app.tone} solid={app.tone !== 'muted'} />
      <text x={12} y={104} className="label" fontSize={14}>
        {app.line1}
      </text>
      <text x={12} y={128} className="label" fontSize={14} style={{ fill: 'var(--muted)' }}>
        {app.line2}
      </text>
    </Box>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần cache?</h2>
      <p>
        Phần lớn hệ thống đọc nhiều hơn ghi hàng chục, hàng trăm lần. Mỗi lượt đọc DB tốn I/O, CPU và một connection trong pool có hạn. Đặt
        một bộ nhớ đệm như Redis phía trước giúp: đọc nhanh hơn ~10 lần, và DB chỉ phải chịu phần miss. Cái giá phải trả: giờ có{' '}
        <b>hai bản dữ liệu</b>, và chúng có thể lệch nhau.
      </p>

      <h2>Cách hoạt động của cache-aside</h2>
      <ul>
        <li>
          <b>Đọc</b>: GET cache → hit thì trả về; miss thì SELECT DB → SET cache kèm TTL → trả về.
        </li>
        <li>
          <b>Ghi</b>: UPDATE DB trước → rồi DEL (hoặc SET) cache.
        </li>
        <li>Cache không tự biết gì về DB. Ứng dụng chịu trách nhiệm giữ hai bên gần khớp nhau.</li>
      </ul>

      <h2>So sánh các chiến lược</h2>
      <table>
        <thead>
          <tr>
            <th>Chiến lược</th>
            <th>Cách làm</th>
            <th>Rủi ro</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Ghi DB → xoá cache</td>
            <td>Phổ biến nhất</td>
            <td>Race hiếm: reader chậm ghi lại giá trị cũ sau khi đã xoá</td>
          </tr>
          <tr>
            <td>Ghi DB → ghi đè cache</td>
            <td>Lần đọc sau hit ngay</td>
            <td>Hai writer song song ghi cache sai thứ tự; nạp cache cho dữ liệu không ai đọc</td>
          </tr>
          <tr>
            <td>Xoá cache → ghi DB</td>
            <td>Có vẻ an toàn hơn</td>
            <td>Tệ hơn: reader chen giữa nạp lại giá trị cũ ngay, rất dễ xảy ra</td>
          </tr>
          <tr>
            <td>Write-through / write-behind</td>
            <td>Cache đứng giữa, tự ghi xuống DB</td>
            <td>Cần thư viện/proxy hỗ trợ; write-behind có thể mất dữ liệu nếu cache chết</td>
          </tr>
        </tbody>
      </table>

      <h2>Trả lời ngắn: xoá hay cập nhật cache khi ghi?</h2>
      <p>
        Mặc định chọn <b>UPDATE DB → COMMIT → DEL key</b>, và <b>mọi key đều có TTL</b>. DEL không phụ thuộc thứ tự giữa các writer, không
        phải tính lại giá trị (giá trị cache thường là kết quả JOIN/serialize, tính sai rất dễ), và không nạp cache cho dữ liệu không ai đọc.
        Race còn lại (reader chậm SET giá trị cũ) hiếm và bị TTL chặn trên. Dữ liệu nào không chịu được vài giây sai thì đừng đọc từ cache.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Không đặt TTL</b>: một lần stale là stale mãi mãi.
        </li>
        <li>
          <b>DEL thất bại sau khi DB đã commit</b> (Redis timeout, app chết): cache sai tới khi hết TTL. Retry DEL, hoặc đưa việc xoá vào{' '}
          <a href="#/lesson/transactional-outbox">outbox</a>/CDC để chắc chắn được thực hiện.
        </li>
        <li>
          <b>Miss rồi đọc từ replica</b>: sau khi ghi primary và DEL, reader miss và SELECT từ replica đang trễ, nạp lại giá cũ với TTL đầy
          đủ. Khi cần read-your-writes, nạp từ primary hoặc đợi replica replay tới LSN yêu cầu. Delayed double delete không bảo đảm đúng vì
          replica lag và reader pause có thể vượt thời gian chờ (xem{' '}
          <a href="#/lesson/replication">Replication</a>).
        </li>
        <li>
          <b>Cache stampede</b>: một key nóng hết hạn, hàng nghìn request cùng miss và cùng đập vào DB. Cách chữa: chỉ cho một request nạp lại
          (khoá <code>SET lock:key 1 NX PX 3000</code> hoặc singleflight trong process, các request khác chờ hoặc trả giá trị cũ), hoặc làm mới
          sớm trước khi hết hạn (probabilistic early refresh, stale-while-revalidate).
        </li>
        <li>
          <b>Nhiều key hết hạn cùng lúc</b> (cache avalanche, ví dụ sau khi warm-up hàng loạt với cùng TTL 60s): thêm độ ngẫu nhiên vào TTL,
          ví dụ 60s ± 10%.
        </li>
        <li>
          <b>Cache cả kết quả "không tồn tại"</b>: nếu không cache giá trị rỗng, ai cố ý hỏi id không có sẽ luôn xuyên thẳng xuống DB
          (cache penetration). Cache giá trị rỗng với TTL ngắn, hoặc chặn bằng Bloom filter.
        </li>
        <li>
          <b>Redis chết là API chết</b>: đặt timeout ngắn cho lệnh Redis (vài chục ms) và coi lỗi cache như miss; nhưng nhớ rằng DB phải chịu
          được toàn bộ tải khi cache mất, hoặc phải có <a href="#/lesson/rate-limiting">rate limit</a>/circuit breaker phía trước.
        </li>
        <li>
          <b>Đọc dữ liệu cần chính xác từ cache</b>: số dư tài khoản, tồn kho khi đặt hàng phải kiểm tra trong DB, trong transaction (ví dụ{' '}
          <code>UPDATE stock SET qty = qty - 1 WHERE id = $1 AND qty &gt; 0</code>). Cache chỉ dùng để hiển thị.
        </li>
      </ul>

      <h2>Quan sát trong thực tế</h2>
      <pre>
        <code>{`# Tỉ lệ hit/miss toàn instance: hit / (hit + miss)
redis-cli INFO stats | grep -E 'keyspace_(hits|misses)|evicted_keys'

# TTL còn lại của một key (-1: không có TTL, -2: không tồn tại)
redis-cli TTL product:42

# Tìm key lớn / key nóng (hotkeys cần maxmemory-policy kiểu LFU)
redis-cli --bigkeys
redis-cli --hotkeys

# Khi đầy bộ nhớ thì loại key nào? Với cache thuần nên dùng allkeys-lru/lfu
redis-cli CONFIG GET maxmemory-policy

# Theo dõi mọi lệnh (chỉ ở dev: MONITOR làm Redis chậm đi rõ rệt)
redis-cli MONITOR`}</code>
      </pre>
      <p>
        Metric nên có trên dashboard: hit ratio theo từng loại key (đo ở app, vì INFO chỉ cho số tổng), p99 latency lệnh Redis, số key bị
        evict, và số lần nạp lại cùng một key trong một giây (dấu hiệu stampede).
      </p>
      <p>
        Xem thêm: <a href="#/lesson/cache-hierarchy">Cache trong CPU</a> (cùng ý tưởng ở tầng phần cứng),{' '}
        <a href="#/lesson/consistent-hashing">Consistent hashing</a> (chia key cho nhiều node cache),{' '}
        <a href="#/lesson/transactional-outbox">Transactional outbox</a> (phát sự kiện để xoá cache tin cậy).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'cache-aside',
  section: 'dist',
  order: 603,
  title: 'Cache-aside',
  short: 'Cache-aside',
  summary: 'Đọc cache trước, miss thì đọc DB rồi ghi cache. Xem cách dữ liệu cũ (stale) xuất hiện.',
  level: 'Middle',
  code: [
    { name: 'read', lang: 'go', source: '', variants: READ, caption: 'Đường đọc' },
    { name: 'write', lang: 'go', source: '', variants: WRITE, caption: 'Đường ghi: chọn xoá hoặc ghi đè cache' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Chiến lược khi ghi',
      type: 'select',
      options: [
        { value: 'delete', label: 'Ghi DB rồi xoá cache (DEL)' },
        { value: 'update', label: 'Ghi DB rồi ghi đè cache (SET)' },
      ],
    },
    { key: 'race', label: 'Có race condition', type: 'toggle', hint: 'Hai request chạy xen kẽ và tạo giá trị stale' },
  ],
  defaults: { strategy: 'delete', race: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Ứng dụng' },
    { tone: 'kernel', label: 'Redis / lệnh tới cache' },
    { tone: 'hw', label: 'PostgreSQL / truy vấn DB' },
    { tone: 'ok', label: 'Hit · dữ liệu đúng' },
    { tone: 'danger', label: 'Miss · stale · khựng' },
  ],
};

export default lesson;
