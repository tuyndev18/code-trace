import type { CSSProperties } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strategy = 'atomic' | 'forupdate' | 'redis';
type Kind = 'naive' | Strategy;

interface Ev {
  id: number;
  t: number;
  lane: number;
  text: string;
  res?: string;
  tone: Tone;
}
interface Order {
  id: number;
  user: string;
  bad?: boolean;
}
interface Load {
  kind: Kind;
  users: number;
  done: number;
  sold: number;
  over: number;
  left: number;
  errors: number;
  p99: number;
  dbq: number;
  rops: number;
}
interface S {
  head: string;
  phase: { text: string; tone: Tone };
  panel: 'timeline' | 'load' | 'compare';
  lanes: string[];
  evs: Ev[];
  tick: number;
  stock: number;
  pending: { by: string; value: number } | null;
  stockHl: boolean;
  orders: Order[];
  total: number;
  lock: { holder: string | null; waiters: string[] };
  redis: { stock: number; buyers: number; stream: number; hl: boolean } | null;
  rejected: number;
  dbq: number;
  load: Load | null;
  caption: string;
  verdict: { text: string; tone: Tone } | null;
}

const STOCK = 100;
const fmt = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const p99Text = (ms: number) => (ms >= 2000 ? '≥ 2 s' : `${ms} ms`);

const KIND_NAME: Record<Kind, string> = {
  naive: 'Ngây thơ: SELECT rồi UPDATE',
  atomic: 'Cách 1: UPDATE có điều kiện',
  forupdate: 'Cách 2: SELECT … FOR UPDATE',
  redis: 'Cách 3: Redis Lua + hàng đợi',
};

/**
 * Mô hình tải rất đơn giản (để so sánh tương đối, không phải benchmark):
 * Postgres 8 vCPU, round-trip app↔DB ~0,5 ms, 3 instance × pool 20 connection, chờ connection tối đa 2 s.
 */
function loadStats(kind: Kind, users: number): Load {
  const k = users / 50000;
  const base = { kind, users, done: users, sold: STOCK, over: 0, left: 0, errors: 0, rops: 0 };
  switch (kind) {
    case 'naive': {
      const over = Math.round(10 + 37 * k);
      return { ...base, sold: STOCK + over, over, p99: Math.round(40 + 60 * k), dbq: users + 2 * (STOCK + over) };
    }
    case 'atomic':
      return { ...base, p99: Math.round(20 + 50 * k), dbq: users + STOCK };
    case 'forupdate': {
      const cap = 1500; // lượt giữ khoá / giây trên MỘT hàng
      const served = Math.min(users, cap * 12);
      const p99 = users <= cap * 10 ? Math.round(80 + (900 * users) / (cap * 10)) : 2000;
      return { ...base, errors: users - served, p99, dbq: served * 2 + STOCK * 2 };
    }
    case 'redis':
      return { ...base, p99: Math.round(6 + 6 * k), dbq: STOCK * 2, rops: users + STOCK };
  }
}

/* ---------------- Code ---------------- */

const ORDER: CodeFile['variants'] = {
  go: {
    file: 'order.go',
    source: `// order.go: mua hàng flash sale (pgx v5 + go-redis v9)
//go:embed reserve.lua
var reserveLua string
var reserve = redis.NewScript(reserveLua)

const productID = 42

// ❌ Code ngây thơ: đọc, kiểm tra trong app, rồi mới trừ
func buyNaive(ctx context.Context, userID int64) error { «naive»
	var stock int
	db.QueryRow(ctx, "SELECT stock FROM products WHERE id = $1", productID).Scan(&stock) «nRead»
	if stock <= 0 { «nCheck»
		return ErrSoldOut «nCheck»
	}
	// khe hở: request khác cũng vừa đọc được stock > 0 «nGap»
	db.Exec(ctx, "UPDATE products SET stock = stock - 1 WHERE id = $1", productID) «nUpdate»
	_, err := db.Exec(ctx, "INSERT INTO orders (product_id, user_id) VALUES ($1, $2)", productID, userID) «nInsert»
	return err
}

// ✅ Cách 1: kiểm tra + trừ trong MỘT câu UPDATE có điều kiện
func buyAtomic(ctx context.Context, userID int64) error { «atomic»
	tx, err := db.Begin(ctx) «aTx»
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) // lỗi, return sớm, mất kết nối → hoàn tác cả hai câu «aRollback»
	var left int
	err = tx.QueryRow(ctx, \`UPDATE products SET stock = stock - 1 «aUpdate»
		WHERE id = $1 AND stock > 0 RETURNING stock\`, productID).Scan(&left) «aUpdate»
	if errors.Is(err, pgx.ErrNoRows) { «aZero»
		return ErrSoldOut // 0 dòng: hết hàng «aZero»
	}
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, "INSERT INTO orders (product_id, user_id) VALUES ($1, $2)", productID, userID) «aInsert»
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" { // UNIQUE (product_id, user_id) «aDup»
		return ErrAlreadyBought // defer Rollback → UPDATE cũng được hoàn tác «aDup»
	}
	if err != nil {
		return err
	}
	return tx.Commit(ctx) // nhả khoá hàng ở đây «aCommit»
}

// ✅ Cách 2: khoá hàng trước bằng SELECT … FOR UPDATE
func buyForUpdate(ctx context.Context, userID int64) error { «fu»
	tx, err := db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var stock int
	err = tx.QueryRow(ctx, "SELECT stock FROM products WHERE id = $1 FOR UPDATE", productID).Scan(&stock) // xếp hàng chờ khoá «fuLock»
	if err != nil {
		return err
	}
	if stock <= 0 { // xếp hàng xong mới biết là hết «fuCheck»
		return ErrSoldOut «fuCheck»
	}
	tx.Exec(ctx, "UPDATE products SET stock = stock - 1 WHERE id = $1", productID) «fuUpdate»
	if _, err := tx.Exec(ctx, "INSERT INTO orders (product_id, user_id) VALUES ($1, $2)", productID, userID); err != nil { «fuInsert»
		return err
	}
	return tx.Commit(ctx) // nhả khoá cho người kế tiếp «fuCommit»
}

// ✅ Cách 3: trừ trước trong Redis (Lua), ghi Postgres sau qua hàng đợi
func buyRedis(ctx context.Context, userID int64) (int, error) { «rd»
	keys := []string{"sale:{42}:stock", "sale:{42}:buyers", "orders:{42}"}
	res, err := reserve.Run(ctx, rdb, keys, userID, time.Now().Unix(), productID).Int() «rdLua»
	if err != nil {
		return 503, err // Redis lỗi: từ chối, đừng đoán «rdDown»
	}
	switch res {
	case 0:
		return 409, ErrSoldOut «rdZero»
	case -1:
		return 409, ErrAlreadyBought «rdDup»
	}
	// XADD đã nằm trong Lua cùng DECR; không có khe hở giữa hai lệnh mạng «rdQueue»
	return 202, nil // "đã giữ hàng, đơn đang được tạo" «rdAccept»
}

// Worker đọc stream "orders" rồi ghi Postgres. At-least-once → phải idempotent
func saveOrder(ctx context.Context, productID, userID int64) error { «wk»
	_, err := db.Exec(ctx, \`WITH o AS ( «wkInsert»
		INSERT INTO orders (product_id, user_id) VALUES ($1, $2) «wkInsert»
		ON CONFLICT (product_id, user_id) DO NOTHING RETURNING 1) «wkInsert»
	UPDATE products SET stock = stock - 1 WHERE id = $1 AND EXISTS (SELECT 1 FROM o)\`, «wkInsert»
		productID, userID) «wkInsert»
	return err
}
`,
  },
  node: {
    file: 'order.ts',
    source: `// order.ts: mua hàng flash sale (pg + ioredis)
import { Pool } from "pg";
import Redis from "ioredis";
const db = new Pool({ max: 20 });                // mỗi instance 20 connection
const redis = new Redis();
redis.defineCommand("reserve", { numberOfKeys: 3, lua: readFileSync("reserve.lua", "utf8") });
const PRODUCT = 42;

// ❌ Code ngây thơ: đọc, kiểm tra trong app, rồi mới trừ
async function buyNaive(userId: number) { «naive»
  const { rows } = await db.query("SELECT stock FROM products WHERE id = $1", [PRODUCT]); «nRead»
  if (rows[0].stock <= 0) throw new SoldOut(); «nCheck»
  // khe hở: request khác cũng vừa đọc được stock > 0 «nGap»
  await db.query("UPDATE products SET stock = stock - 1 WHERE id = $1", [PRODUCT]); «nUpdate»
  await db.query("INSERT INTO orders (product_id, user_id) VALUES ($1, $2)", [PRODUCT, userId]); «nInsert»
}

// ✅ Cách 1: kiểm tra + trừ trong MỘT câu UPDATE có điều kiện
async function buyAtomic(userId: number) { «atomic»
  const c = await db.connect();                  // cả transaction phải dùng CÙNG connection
  try {
    await c.query("BEGIN"); «aTx»
    const r = await c.query( «aUpdate»
      "UPDATE products SET stock = stock - 1 WHERE id = $1 AND stock > 0 RETURNING stock", [PRODUCT]); «aUpdate»
    if (r.rowCount === 0) throw new SoldOut();   // 0 dòng: hết hàng «aZero»
    await c.query("INSERT INTO orders (product_id, user_id) VALUES ($1, $2)", [PRODUCT, userId]); «aInsert»
    await c.query("COMMIT");                     // nhả khoá hàng ở đây «aCommit»
  } catch (e: any) {
    await c.query("ROLLBACK");                   // lỗi / mất kết nối → hoàn tác cả hai câu «aRollback»
    if (e.code === "23505") throw new AlreadyBought(); // UNIQUE (product_id, user_id) «aDup»
    throw e;
  } finally {
    c.release();
  }
}

// ✅ Cách 2: khoá hàng trước bằng SELECT … FOR UPDATE
async function buyForUpdate(userId: number) { «fu»
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const { rows } = await c.query(              // xếp hàng chờ khoá ở đây «fuLock»
      "SELECT stock FROM products WHERE id = $1 FOR UPDATE", [PRODUCT]); «fuLock»
    if (rows[0].stock <= 0) throw new SoldOut(); // xếp hàng xong mới biết là hết «fuCheck»
    await c.query("UPDATE products SET stock = stock - 1 WHERE id = $1", [PRODUCT]); «fuUpdate»
    await c.query("INSERT INTO orders (product_id, user_id) VALUES ($1, $2)", [PRODUCT, userId]); «fuInsert»
    await c.query("COMMIT");                     // nhả khoá cho người kế tiếp «fuCommit»
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

// ✅ Cách 3: trừ trước trong Redis (Lua), ghi Postgres sau qua hàng đợi
async function buyRedis(userId: number): Promise<number> { «rd»
  let r: number;
  try {
    r = await (redis as any).reserve("sale:{42}:stock", "sale:{42}:buyers", "orders:{42}", userId, Math.floor(Date.now() / 1000), PRODUCT); «rdLua»
  } catch {
    return 503;                                  // Redis lỗi: từ chối, đừng đoán «rdDown»
  }
  if (r === 0) return 409;                       // hết hàng «rdZero»
  if (r === -1) return 409;                      // đã giữ 1 suất rồi «rdDup»
  // Lua đã XADD vào orders:{42} cùng DECR, không publish riêng sau reserve «rdQueue»
  return 202;                                    // đã giữ hàng, đơn đang được tạo «rdAccept»
}

// Worker đọc stream "orders" rồi ghi Postgres. At-least-once → phải idempotent
async function saveOrder(productId: number, userId: number) { «wk»
  await db.query(\`WITH o AS ( «wkInsert»
      INSERT INTO orders (product_id, user_id) VALUES ($1, $2) «wkInsert»
      ON CONFLICT (product_id, user_id) DO NOTHING RETURNING 1) «wkInsert»
    UPDATE products SET stock = stock - 1 WHERE id = $1 AND EXISTS (SELECT 1 FROM o)\`, [productId, userId]); «wkInsert»
}
`,
  },
  java: {
    file: 'OrderService.java',
    source: `// OrderService.java: mua hàng flash sale (Spring Boot + JdbcTemplate + Spring Data Redis)
@Service
class OrderService {
  @Autowired JdbcTemplate jdbc;
  @Autowired StringRedisTemplate redis;
  static final long PRODUCT = 42;
  static final RedisScript<Long> RESERVE = RedisScript.of(new ClassPathResource("reserve.lua"), Long.class);

  // ❌ Code ngây thơ: đọc, kiểm tra trong app, rồi mới trừ
  void buyNaive(long userId) { «naive»
    int stock = jdbc.queryForObject("SELECT stock FROM products WHERE id = ?", Integer.class, PRODUCT); «nRead»
    if (stock <= 0) throw new SoldOutException(); «nCheck»
    // khe hở: request khác cũng vừa đọc được stock > 0 «nGap»
    jdbc.update("UPDATE products SET stock = stock - 1 WHERE id = ?", PRODUCT); «nUpdate»
    jdbc.update("INSERT INTO orders (product_id, user_id) VALUES (?, ?)", PRODUCT, userId); «nInsert»
  }

  // ✅ Cách 1: kiểm tra + trừ trong MỘT câu UPDATE có điều kiện
  @Transactional // Spring mở BEGIN, hàm trả về thì COMMIT «atomic,aTx»
  public void buyAtomic(long userId) {
    // RuntimeException / mất kết nối → ROLLBACK cả hai câu «aRollback»
    int n = jdbc.update("UPDATE products SET stock = stock - 1 WHERE id = ? AND stock > 0", PRODUCT); «aUpdate»
    if (n == 0) throw new SoldOutException(); // 0 dòng: hết hàng «aZero»
    try {
      jdbc.update("INSERT INTO orders (product_id, user_id) VALUES (?, ?)", PRODUCT, userId); «aInsert»
    } catch (DuplicateKeyException e) { // 23505: UNIQUE (product_id, user_id) «aDup»
      throw new AlreadyBoughtException(); // ném tiếp → UPDATE cũng bị hoàn tác «aDup»
    }
  } // COMMIT khi hàm trả về: nhả khoá hàng ở đây «aCommit»

  // ✅ Cách 2: khoá hàng trước bằng SELECT … FOR UPDATE
  @Transactional «fu»
  public void buyForUpdate(long userId) {
    int stock = jdbc.queryForObject( // xếp hàng chờ khoá ở đây «fuLock»
        "SELECT stock FROM products WHERE id = ? FOR UPDATE", Integer.class, PRODUCT); «fuLock»
    if (stock <= 0) throw new SoldOutException(); // xếp hàng xong mới biết là hết «fuCheck»
    jdbc.update("UPDATE products SET stock = stock - 1 WHERE id = ?", PRODUCT); «fuUpdate»
    jdbc.update("INSERT INTO orders (product_id, user_id) VALUES (?, ?)", PRODUCT, userId); «fuInsert»
  } // COMMIT: nhả khoá cho người kế tiếp «fuCommit»

  // ✅ Cách 3: trừ trước trong Redis (Lua), ghi Postgres sau qua hàng đợi
  ResponseEntity<?> buyRedis(long userId) { «rd»
    Long r;
    try {
      r = redis.execute(RESERVE, List.of("sale:{42}:stock", "sale:{42}:buyers", "orders:{42}"), «rdLua»
          String.valueOf(userId), String.valueOf(Instant.now().getEpochSecond()), "42"); «rdLua»
    } catch (RedisConnectionFailureException e) {
      return ResponseEntity.status(503).build(); // Redis lỗi: từ chối, đừng đoán «rdDown»
    }
    if (r == 0) return ResponseEntity.status(409).body("sold_out"); «rdZero»
    if (r == -1) return ResponseEntity.status(409).body("already_bought"); «rdDup»
    // Lua đã XADD orders:{42} cùng DECR, không publish riêng sau reserve «rdQueue»
    return ResponseEntity.accepted().build(); // 202: đã giữ hàng, đơn đang được tạo «rdAccept»
  }

  // Worker đọc stream "orders" rồi ghi Postgres. At-least-once → phải idempotent
  void saveOrder(long product, long user) { «wk»
    jdbc.update(""" «wkInsert»
        WITH o AS (INSERT INTO orders (product_id, user_id) VALUES (?, ?) «wkInsert»
                   ON CONFLICT (product_id, user_id) DO NOTHING RETURNING 1) «wkInsert»
        UPDATE products SET stock = stock - 1 WHERE id = ? AND EXISTS (SELECT 1 FROM o)""", product, user, product); «wkInsert»
  }
}
`,
  },
  csharp: {
    file: 'OrderService.cs',
    source: `// OrderService.cs: mua hàng flash sale (Npgsql + Dapper + StackExchange.Redis)
public class OrderService(NpgsqlDataSource ds, IDatabase redis)
{
    const long Product = 42;
    static readonly string ReserveLua = File.ReadAllText("reserve.lua");

    // ❌ Code ngây thơ: đọc, kiểm tra trong app, rồi mới trừ
    public async Task BuyNaive(long userId) { «naive»
        await using var db = await ds.OpenConnectionAsync();
        var stock = await db.ExecuteScalarAsync<int>("SELECT stock FROM products WHERE id = @Product", new { Product }); «nRead»
        if (stock <= 0) throw new SoldOutException(); «nCheck»
        // khe hở: request khác cũng vừa đọc được stock > 0 «nGap»
        await db.ExecuteAsync("UPDATE products SET stock = stock - 1 WHERE id = @Product", new { Product }); «nUpdate»
        await db.ExecuteAsync("INSERT INTO orders (product_id, user_id) VALUES (@Product, @userId)", new { Product, userId }); «nInsert»
    }

    // ✅ Cách 1: kiểm tra + trừ trong MỘT câu UPDATE có điều kiện
    public async Task BuyAtomic(long userId) { «atomic»
        await using var db = await ds.OpenConnectionAsync();
        await using var tx = await db.BeginTransactionAsync(); «aTx»
        // chưa Commit mà có exception / mất kết nối → Dispose tự ROLLBACK cả hai câu «aRollback»
        var left = await db.QuerySingleOrDefaultAsync<int?>( «aUpdate»
            "UPDATE products SET stock = stock - 1 WHERE id = @Product AND stock > 0 RETURNING stock", new { Product }, tx); «aUpdate»
        if (left is null) throw new SoldOutException(); // 0 dòng: hết hàng «aZero»
        try {
            await db.ExecuteAsync("INSERT INTO orders (product_id, user_id) VALUES (@Product, @userId)", new { Product, userId }, tx); «aInsert»
        } catch (PostgresException e) when (e.SqlState == PostgresErrorCodes.UniqueViolation) { // 23505 «aDup»
            throw new AlreadyBoughtException(); // chưa Commit → UPDATE cũng được hoàn tác «aDup»
        }
        await tx.CommitAsync(); // nhả khoá hàng ở đây «aCommit»
    }

    // ✅ Cách 2: khoá hàng trước bằng SELECT … FOR UPDATE
    public async Task BuyForUpdate(long userId) { «fu»
        await using var db = await ds.OpenConnectionAsync();
        await using var tx = await db.BeginTransactionAsync();
        var stock = await db.ExecuteScalarAsync<int>( // xếp hàng chờ khoá ở đây «fuLock»
            "SELECT stock FROM products WHERE id = @Product FOR UPDATE", new { Product }, tx); «fuLock»
        if (stock <= 0) throw new SoldOutException(); // xếp hàng xong mới biết là hết «fuCheck»
        await db.ExecuteAsync("UPDATE products SET stock = stock - 1 WHERE id = @Product", new { Product }, tx); «fuUpdate»
        await db.ExecuteAsync("INSERT INTO orders (product_id, user_id) VALUES (@Product, @userId)", new { Product, userId }, tx); «fuInsert»
        await tx.CommitAsync(); // nhả khoá cho người kế tiếp «fuCommit»
    }

    // ✅ Cách 3: trừ trước trong Redis (Lua), ghi Postgres sau qua hàng đợi
    public async Task<IResult> BuyRedis(long userId) { «rd»
        long r;
        try {
            r = (long)await redis.ScriptEvaluateAsync(ReserveLua, «rdLua»
                new RedisKey[] { "sale:{42}:stock", "sale:{42}:buyers", "orders:{42}" }, new RedisValue[] { userId, DateTimeOffset.UtcNow.ToUnixTimeSeconds(), Product }); «rdLua»
        } catch (RedisConnectionException) {
            return Results.StatusCode(503); // Redis lỗi: từ chối, đừng đoán «rdDown»
        }
        if (r == 0) return Results.Conflict("sold_out"); «rdZero»
        if (r == -1) return Results.Conflict("already_bought"); «rdDup»
        // Lua đã XADD orders:{42} cùng DECR, không publish riêng sau reserve «rdQueue»
        return Results.Accepted(); // 202: đã giữ hàng, đơn đang được tạo «rdAccept»
    }

    // Worker đọc stream "orders" rồi ghi Postgres. At-least-once → phải idempotent
    public async Task SaveOrder(long product, long user) { «wk»
        await using var db = await ds.OpenConnectionAsync();
        await db.ExecuteAsync(""" «wkInsert»
            WITH o AS (INSERT INTO orders (product_id, user_id) VALUES (@product, @user) «wkInsert»
                       ON CONFLICT (product_id, user_id) DO NOTHING RETURNING 1) «wkInsert»
            UPDATE products SET stock = stock - 1 WHERE id = @product AND EXISTS (SELECT 1 FROM o) «wkInsert»
            """, new { product, user });
    }
}
`,
  },
  rust: {
    file: 'order.rs',
    source: `// order.rs: mua hàng flash sale (sqlx + redis-rs)
const PRODUCT: i64 = 42;
static RESERVE: Lazy<redis::Script> = Lazy::new(|| redis::Script::new(include_str!("reserve.lua")));

// ❌ Code ngây thơ: đọc, kiểm tra trong app, rồi mới trừ
async fn buy_naive(db: &PgPool, user_id: i64) -> Result<(), AppError> { «naive»
    let stock: i32 = sqlx::query_scalar("SELECT stock FROM products WHERE id = $1") «nRead»
        .bind(PRODUCT).fetch_one(db).await?; «nRead»
    if stock <= 0 { return Err(AppError::SoldOut); } «nCheck»
    // khe hở: request khác cũng vừa đọc được stock > 0 «nGap»
    sqlx::query("UPDATE products SET stock = stock - 1 WHERE id = $1").bind(PRODUCT).execute(db).await?; «nUpdate»
    sqlx::query("INSERT INTO orders (product_id, user_id) VALUES ($1, $2)") «nInsert»
        .bind(PRODUCT).bind(user_id).execute(db).await?; «nInsert»
    Ok(())
}

// ✅ Cách 1: kiểm tra + trừ trong MỘT câu UPDATE có điều kiện
async fn buy_atomic(db: &PgPool, user_id: i64) -> Result<(), AppError> { «atomic»
    let mut tx = db.begin().await?; «aTx»
    // return sớm / lỗi / mất kết nối → tx bị drop → ROLLBACK cả hai câu «aRollback»
    let left: Option<i32> = sqlx::query_scalar( «aUpdate»
        "UPDATE products SET stock = stock - 1 WHERE id = $1 AND stock > 0 RETURNING stock") «aUpdate»
        .bind(PRODUCT).fetch_optional(&mut *tx).await?; «aUpdate»
    if left.is_none() { return Err(AppError::SoldOut); } // 0 dòng: hết hàng «aZero»
    let ins = sqlx::query("INSERT INTO orders (product_id, user_id) VALUES ($1, $2)") «aInsert»
        .bind(PRODUCT).bind(user_id).execute(&mut *tx).await; «aInsert»
    if let Err(sqlx::Error::Database(e)) = &ins { «aDup»
        if e.is_unique_violation() { return Err(AppError::AlreadyBought); } // 23505 → drop tx → rollback «aDup»
    }
    ins?;
    tx.commit().await?; // nhả khoá hàng ở đây «aCommit»
    Ok(())
}

// ✅ Cách 2: khoá hàng trước bằng SELECT … FOR UPDATE
async fn buy_for_update(db: &PgPool, user_id: i64) -> Result<(), AppError> { «fu»
    let mut tx = db.begin().await?;
    let stock: i32 = sqlx::query_scalar("SELECT stock FROM products WHERE id = $1 FOR UPDATE") // chờ khoá «fuLock»
        .bind(PRODUCT).fetch_one(&mut *tx).await?; «fuLock»
    if stock <= 0 { return Err(AppError::SoldOut); } // xếp hàng xong mới biết là hết «fuCheck»
    sqlx::query("UPDATE products SET stock = stock - 1 WHERE id = $1").bind(PRODUCT).execute(&mut *tx).await?; «fuUpdate»
    sqlx::query("INSERT INTO orders (product_id, user_id) VALUES ($1, $2)") «fuInsert»
        .bind(PRODUCT).bind(user_id).execute(&mut *tx).await?; «fuInsert»
    tx.commit().await?; // nhả khoá cho người kế tiếp «fuCommit»
    Ok(())
}

// ✅ Cách 3: trừ trước trong Redis (Lua), ghi Postgres sau qua hàng đợi
async fn buy_redis(con: &mut MultiplexedConnection, user_id: i64) -> StatusCode { «rd»
    let res: redis::RedisResult<i64> = RESERVE.key("sale:{42}:stock").key("sale:{42}:buyers").key("orders:{42}") «rdLua»
        .arg(user_id).arg(unix_now()).arg(PRODUCT).invoke_async(con).await; «rdLua»
    let Ok(res) = res else { return StatusCode::SERVICE_UNAVAILABLE }; // Redis lỗi: từ chối, đừng đoán «rdDown»
    match res {
        0 => return StatusCode::CONFLICT,  // hết hàng «rdZero»
        -1 => return StatusCode::CONFLICT, // đã giữ 1 suất rồi «rdDup»
        _ => {}
    }
    // Lua đã XADD orders:{42} cùng DECR, không publish riêng sau reserve «rdQueue»
    StatusCode::ACCEPTED // 202: đã giữ hàng, đơn đang được tạo «rdAccept»
}

// Worker đọc stream "orders" rồi ghi Postgres. At-least-once → phải idempotent
async fn save_order(db: &PgPool, product: i64, user: i64) -> sqlx::Result<()> { «wk»
    sqlx::query("WITH o AS (INSERT INTO orders (product_id, user_id) VALUES ($1, $2) \\ «wkInsert»
        ON CONFLICT (product_id, user_id) DO NOTHING RETURNING 1) \\ «wkInsert»
        UPDATE products SET stock = stock - 1 WHERE id = $1 AND EXISTS (SELECT 1 FROM o)") «wkInsert»
        .bind(product).bind(user).execute(db).await?; «wkInsert»
    Ok(())
}
`,
  },
};

const LUA = `-- reserve.lua: Redis chạy cả script như MỘT lệnh (đơn luồng, không ai chen giữa)
-- KEYS[1] = sale:{42}:stock   (string: số suất còn)
-- KEYS[2] = sale:{42}:buyers  (ZSET: user → thời điểm giữ suất)
-- KEYS[3] = orders:{42} (stream); cả ba key cùng hash slot {42}
-- ARGV[1] = user_id, ARGV[2] = now (unix giây), ARGV[3] = product_id
local kind = redis.call('TYPE', KEYS[3]).ok
if kind ~= 'none' and kind ~= 'stream' then return redis.error_reply('invalid stream type') end
if redis.call('ZSCORE', KEYS[2], ARGV[1]) then
  return -1                          -- người này đã giữ 1 suất rồi
end
local stock = tonumber(redis.call('GET', KEYS[1]) or '0')
if stock <= 0 then
  return 0                           -- hết hàng: trả về ngay, Postgres không hề biết
end
redis.call('DECR', KEYS[1])
redis.call('ZADD', KEYS[2], ARGV[2], ARGV[1])
redis.call('XADD', KEYS[3], '*', 'product', ARGV[3], 'user', ARGV[1])
return 1                             -- giữ suất thành công

-- Nạp trước giờ mở bán (redis-cli):
--   SET sale:{42}:stock 100
--   DEL sale:{42}:buyers
-- Đối soát: đọc pending stream và reclaim message của worker chết; không tự hoàn kho chỉ vì quá 120s.
-- Muốn huỷ reservation: cần trạng thái/generation bền trong DB để chặn message cũ trước khi trả suất.
`;

const SQL = `-- schema.sql (PostgreSQL 16, mức cô lập mặc định READ COMMITTED)
CREATE TABLE products (
  id    bigint PRIMARY KEY,
  name  text   NOT NULL,
  stock int    NOT NULL
);
CREATE TABLE orders (
  id         bigserial   PRIMARY KEY,
  product_id bigint      NOT NULL REFERENCES products (id),
  user_id    bigint      NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO products VALUES (42, 'Tai nghe X1 (flash sale)', 100);

-- ❌ Ngây thơ: hai câu riêng, khe hở ở giữa
SELECT stock FROM products WHERE id = 42;             -- app: if stock > 0 …
UPDATE products SET stock = stock - 1 WHERE id = 42;

-- ✅ Cách 1: điều kiện nằm TRONG câu UPDATE (1 dòng = mua được, 0 dòng = hết)
UPDATE products SET stock = stock - 1
WHERE id = 42 AND stock > 0
RETURNING stock;

-- Cách 1, gọn hơn: trừ kho + tạo đơn trong 1 round-trip
WITH s AS (
  UPDATE products SET stock = stock - 1 WHERE id = 42 AND stock > 0 RETURNING id
)
INSERT INTO orders (product_id, user_id) SELECT id, 1001 FROM s;

-- ✅ Cách 2: khoá hàng trước, giữ khoá tới hết transaction
BEGIN;
SET LOCAL lock_timeout = '200ms';                     -- đừng chờ vô hạn
SELECT stock FROM products WHERE id = 42 FOR UPDATE;  -- người sau chờ ở đây
UPDATE products SET stock = stock - 1 WHERE id = 42;
INSERT INTO orders (product_id, user_id) VALUES (42, 1001);
COMMIT;                                               -- nhả khoá

-- Chống bấm đúp: mỗi người 1 đơn cho mỗi sản phẩm
ALTER TABLE orders ADD CONSTRAINT one_per_user UNIQUE (product_id, user_id);
-- Lưới an toàn cuối: kho không bao giờ âm (vi phạm → lỗi 23514)
ALTER TABLE products ADD CONSTRAINT stock_not_negative CHECK (stock >= 0);

-- Cách 3: đối soát Redis với Postgres (job mỗi phút)
SELECT user_id FROM orders
WHERE product_id = 42 AND user_id = ANY ($1);         -- $1 = user giữ suất > 120 s

-- Kiểm tra sau đợt sale
SELECT p.stock, (SELECT count(*) FROM orders o WHERE o.product_id = p.id) AS sold
FROM products p WHERE p.id = 42;                      -- stock + sold phải = 100
SELECT user_id, count(*) FROM orders WHERE product_id = 42
GROUP BY user_id HAVING count(*) > 1;                 -- ai mua 2 lần?

-- Quan sát hàng đợi khoá khi đang chạy tải
SELECT pid, wait_event_type, wait_event, now() - query_start AS waited, left(query, 40)
FROM pg_stat_activity WHERE wait_event_type = 'Lock';
`;

/** Số dòng (1-based) đầu tiên chứa đoạn chữ, để trỏ code SQL/Lua không bị lệch khi sửa file. */
const lineOf = (src: string, needle: string) => src.split('\n').findIndex((l) => l.includes(needle)) + 1;
const Q = (needle: string, end?: string) => `schema.sql:${lineOf(SQL, needle)}${end ? `-${lineOf(SQL, end)}` : ''}`;
const LU = (needle: string, end?: string) => `reserve.lua:${lineOf(LUA, needle)}${end ? `-${lineOf(LUA, end)}` : ''}`;

/* ---------------- Kịch bản ---------------- */

const LANES_ABC = ['R1 · user A · api-1', 'R2 · user B · api-2', 'R3 · user C · api-3'];

function build(inputs: Record<string, unknown>) {
  const strategy: Strategy = inputs.strategy === 'forupdate' || inputs.strategy === 'redis' ? inputs.strategy : 'atomic';
  const users = Math.min(50000, Math.max(10000, Number(inputs.users) || 50000));
  const doubleClick = inputs.doubleClick !== false;
  const crash = inputs.crash === true;
  const FU = strategy === 'forupdate';
  const U = fmt(users);

  const r = recorder<S>({
    head: 'Flash sale · tai nghe X1 · 99.000 ₫',
    phase: { text: 'Bài toán', tone: 'dns' },
    panel: 'load',
    lanes: LANES_ABC,
    evs: [],
    tick: 0,
    stock: STOCK,
    pending: null,
    stockHl: false,
    orders: [],
    total: 0,
    lock: { holder: null, waiters: [] },
    redis: null,
    rejected: 0,
    dbq: 0,
    load: { ...loadStats('atomic', users), done: 0, sold: 0, left: STOCK, p99: 0, dbq: 0 },
    caption: `${U} người · 3 instance API · 1 Postgres · 1 Redis`,
    verdict: null,
  });
  const s = r.state;
  let eid = 0;
  const ev = (lane: number, text: string, res: string | undefined, tone: Tone, same = false) => {
    if (!same) s.tick++;
    s.evs.push({ id: eid++, t: s.tick, lane, text, res, tone });
  };
  const reset = (stock: number, total: number, lanes = LANES_ABC) => {
    s.panel = 'timeline';
    s.evs = [];
    s.tick = 0;
    s.stock = stock;
    s.pending = null;
    s.stockHl = false;
    s.total = total;
    s.orders = [];
    s.lock = { holder: null, waiters: [] };
    s.rejected = 0;
    s.dbq = 0;
    s.lanes = lanes;
    s.load = null;
    s.verdict = null;
  };
  const order = (user: string, bad = false) => {
    s.total++;
    s.orders.push({ id: s.total, user, bad });
  };
  /** Bảng bên phải phản ánh kết quả cả đợt sale khi xem panel tải / so sánh. */
  const showLoad = (L: Load, panel: 'load' | 'compare' = 'load') => {
    s.panel = panel;
    s.load = L;
    s.stock = STOCK - L.sold;
    s.pending = null;
    s.stockHl = false;
    s.total = L.sold;
    s.orders = [
      { id: L.sold - 1, user: 'U' + (L.sold - 1), bad: L.sold - 1 > STOCK },
      { id: L.sold, user: 'U' + L.sold, bad: L.sold > STOCK },
    ];
    s.lock = { holder: null, waiters: [] };
    s.redis = L.kind === 'redis' ? { stock: 0, buyers: STOCK, stream: 0, hl: false } : null;
  };

  /* ======== 1. Bài toán ======== */
  r.step(
    {
      title: 'Bài toán: 100 tai nghe, 50.000 người, 10 giây',
      note: (
        <>
          <p>
            Shop mở flash sale lúc 12:00: <b>100 tai nghe</b> giá 99.000 ₫, mỗi người mua tối đa 1 cái. Marketing gửi push cho cả triệu
            người. Trong <b>10 giây đầu</b> có khoảng <b>{U} người</b> bấm "Mua ngay".
          </p>
          <p>
            Hạ tầng rất bình thường: <b>3 instance API</b> sau load balancer, mỗi instance có pool 20 connection tới <b>một Postgres</b>,
            thêm <b>một Redis</b>. Trung bình {fmt(Math.round(users / 10))} request/giây, giây đầu còn dồn hơn.
          </p>
          <p>
            Yêu cầu nghiệp vụ chỉ có hai câu: <b>không bán quá 100 cái</b> và <b>mỗi người một cái</b>. Nghe dễ. Ta sẽ xem vì sao code đầu
            tiên gần như ai cũng viết lại hỏng đúng ở đây.
          </p>
        </>
      ),
      code: Q('CREATE TABLE products', "INSERT INTO products"),
      log: log.app(`sale #42: stock=100, ${U} users / 10 s, 3 × api, pool 3×20`),
    },
  );

  r.step(
    {
      title: 'Code ngây thơ: đọc tồn kho, kiểm tra, trừ, tạo đơn',
      note: (
        <>
          <p>
            Đây là phiên bản junior hay viết đầu tiên, và nó đọc rất hợp lý: đọc <code>stock</code>, nếu còn hàng thì trừ 1 và tạo đơn.
          </p>
          <p>
            Vấn đề nằm ở chỗ <b>"kiểm tra"</b> (trong code app) và <b>"trừ"</b> (trong Postgres) là <b>hai bước rời nhau</b>. Giữa hai bước
            đó, request khác hoàn toàn có thể chen vào. Kiểu lỗi này có tên: <b>check-then-act</b> (kiểm tra rồi mới làm).
          </p>
        </>
      ),
      code: 'order:@naive',
      log: log.app('buyNaive(): SELECT → if → UPDATE → INSERT'),
    },
    (s) => {
      s.phase = { text: 'Code ngây thơ', tone: 'danger' };
      s.head = `Flash sale · ${KIND_NAME.naive}`;
      reset(STOCK, 0, ['R1 · user A · máy dev', '(không ai)', '(không ai)']);
      s.caption = 'Thử trên máy dev: một request, không ai tranh';
    },
  );

  r.step(
    {
      title: 'Test trên máy dev: một người mua, chạy đúng',
      note: (
        <>
          <p>
            Bạn chạy app trên máy mình, bấm "Mua" một lần: <code>SELECT</code> thấy 100, qua <code>if</code>, <code>UPDATE</code> còn 99, tạo
            đơn #1. Bấm thêm vài lần cũng đúng. Unit test cũng xanh.
          </p>
          <p>
            Đúng, vì <b>chỉ có một request tại một thời điểm</b>. Race condition không bao giờ hiện ra khi không có ai chạy song song. Đó là
            lý do loại bug này thường chỉ lộ ra đúng ngày sale.
          </p>
        </>
      ),
      code: 'order:@nRead,@nCheck,@nUpdate,@nInsert',
      log: [log.app('A: SELECT stock → 100'), log.app('A: UPDATE stock → 99, INSERT order #1'), log.ok('201 Created')],
    },
    (s) => {
      ev(0, 'SELECT stock', '→ 100', 'kernel');
      ev(0, 'if 100 > 0', '✓ còn hàng', 'app');
      ev(0, 'UPDATE stock-1', '→ stock = 99', 'kernel');
      ev(0, 'INSERT orders', '✓ đơn #1 · 201', 'ok');
      s.stock = 99;
      s.stockHl = true;
      order('A');
      s.dbq = 3;
      s.verdict = { text: 'máy dev: đúng ✓', tone: 'ok' };
    },
  );

  r.step(
    {
      title: '12:00:02 trên production: kho còn 1, ba request tới cùng lúc',
      note: (
        <>
          <p>
            Tua tới giây thứ 2 của đợt sale. 99 cái đã bán, <b>kho còn đúng 1</b>. Ba người A, B, C bấm mua gần như cùng một mili-giây. Load
            balancer chia đều: R1 vào api-1, R2 vào api-2, R3 vào api-3. Ba tiến trình khác nhau, ba connection DB khác nhau.
          </p>
          <p>
            Bảng bên trái là <b>dòng thời gian</b>: mỗi hàng là một thời điểm, mỗi cột là một request. Đọc từ trên xuống là thứ tự Postgres
            thật sự nhận các câu lệnh.
          </p>
        </>
      ),
      code: 'order:@naive',
      log: log.net('t=2.000s POST /products/42/buy × 3 (A, B, C)'),
    },
    (s) => {
      reset(1, 99);
      s.caption = 'Giây thứ 2: kho còn 1, A, B, C bấm cùng lúc';
      ev(0, 'POST /buy', 'api-1 nhận', 'app');
      ev(1, 'POST /buy', 'api-2 nhận', 'app', true);
      ev(2, 'POST /buy', 'api-3 nhận', 'app', true);
    },
  );

  r.step(
    {
      title: 't2: R1 đọc tồn kho → 1',
      note: (
        <p>
          R1 chạy <code>SELECT stock FROM products WHERE id = 42</code>, nhận 1. Câu SELECT thường <b>không khoá gì cả</b>: Postgres dùng
          MVCC, đọc một snapshot và cho người khác đọc/ghi thoải mái.
        </p>
      ),
      code: 'order:@nRead',
      log: log.app('R1: SELECT stock → 1'),
    },
    (s) => {
      ev(0, 'SELECT stock', '→ 1', 'kernel');
      s.dbq += 1;
    },
  );

  r.step(
    {
      title: 't3, t4: R2 và R3 cũng đọc → vẫn là 1',
      note: (
        <>
          <p>
            R2 và R3 chạy đúng câu đó. R1 chưa ghi gì, nên cả hai cũng thấy <b>stock = 1</b>. Kể cả khi R1 đã UPDATE nhưng chưa COMMIT, ở
            mức mặc định <b>READ COMMITTED</b> R2 và R3 vẫn chỉ thấy bản đã commit, tức là 1.
          </p>
          <p>Ba request, ba bản sao của cùng một con số, nằm trong RAM của ba tiến trình khác nhau.</p>
        </>
      ),
      code: 'order:@nRead',
      log: [log.app('R2: SELECT stock → 1'), log.app('R3: SELECT stock → 1')],
    },
    (s) => {
      ev(1, 'SELECT stock', '→ 1', 'kernel');
      ev(2, 'SELECT stock', '→ 1', 'kernel');
      s.dbq += 2;
    },
  );

  r.step(
    {
      title: 't5: cả ba qua được if (stock > 0)',
      note: (
        <>
          <p>
            Mỗi request kiểm tra <b>bản sao của riêng nó</b>: 1 {'>'} 0, còn hàng. Cả ba cùng quyết định "mua được". Đây chính là khe hở:
            quyết định dựa trên một con số <b>có thể đã cũ</b> ngay lúc nó được dùng.
          </p>
          <p className="muted">
            Thêm <code>synchronized</code> / mutex trong code cũng không cứu được: nó chỉ chặn trong một tiến trình, còn ở đây là ba instance.
          </p>
        </>
      ),
      code: 'order:@nCheck,@nGap',
      log: log.warn('R1, R2, R3: if 1 > 0 → mua'),
    },
    (s) => {
      ev(0, 'if 1 > 0', '✓ mua', 'app');
      ev(1, 'if 1 > 0', '✓ mua', 'app', true);
      ev(2, 'if 1 > 0', '✓ mua', 'app', true);
    },
  );

  r.step(
    {
      title: 't6: R1 trừ kho và tạo đơn #100',
      note: (
        <p>
          R1 chạy <code>UPDATE … SET stock = stock - 1</code>: còn 0. Rồi tạo đơn #100. Tới đây vẫn đúng: cái tai nghe cuối cùng về tay A.
        </p>
      ),
      code: 'order:@nUpdate,@nInsert',
      log: [log.app('R1: UPDATE stock → 0'), log.app('R1: INSERT order #100')],
    },
    (s) => {
      ev(0, 'UPDATE stock-1', '→ stock = 0', 'kernel');
      ev(0, 'INSERT orders', '✓ đơn #100', 'ok');
      s.stock = 0;
      s.stockHl = true;
      order('A');
      s.dbq += 2;
    },
  );

  r.step(
    {
      title: 't8: R2 trừ tiếp → stock = −1, đơn #101',
      note: (
        <>
          <p>
            R2 đã "kiểm tra xong" từ t5, nên nó cứ thế trừ: <b>0 − 1 = −1</b>. Postgres không phản đối gì, vì bảng không có ràng buộc nào cấm
            số âm. Đơn #101 được tạo cho B. Bán vượt 1 cái.
          </p>
          <p className="muted">
            Nếu code tính <code>newStock = stock - 1</code> trong app rồi <code>SET stock = $newStock</code> (kiểu ORM hay làm), stock vẫn là 0
            đẹp đẽ, nhưng vẫn có 3 đơn. Lỗi còn khó thấy hơn: đó là <b>lost update</b>.
          </p>
        </>
      ),
      code: 'order:@nUpdate,@nInsert',
      log: [log.warn('R2: UPDATE stock → −1'), log.warn('R2: INSERT order #101 (bán vượt)')],
    },
    (s) => {
      ev(1, 'UPDATE stock-1', '→ stock = −1 ✗', 'danger');
      ev(1, 'INSERT orders', 'đơn #101 ✗', 'danger');
      s.stock = -1;
      order('B', true);
      s.dbq += 2;
    },
  );

  r.step(
    {
      title: 't10: R3 → stock = −2, đơn #102',
      note: <p>R3 làm y hệt: stock −2, đơn #102 cho C. Ba người cùng nhận email "Đặt hàng thành công" cho một cái tai nghe.</p>,
      code: 'order:@nUpdate,@nInsert',
      log: [log.warn('R3: UPDATE stock → −2'), log.warn('R3: INSERT order #102 (bán vượt)')],
    },
    (s) => {
      ev(2, 'UPDATE stock-1', '→ stock = −2 ✗', 'danger');
      ev(2, 'INSERT orders', 'đơn #102 ✗', 'danger');
      s.stock = -2;
      order('C', true);
      s.dbq += 2;
      s.verdict = { text: 'bán vượt 2 cái ✗', tone: 'danger' };
    },
  );

  r.step(
    {
      title: `Chạy đủ ${U} người: bán vượt ${loadStats('naive', users).over} cái`,
      note: (
        <>
          <p>
            Đó mới là 3 request. Với {U} người trong 10 giây, lúc kho chạm 0 luôn có vài chục request đang đứng giữa <code>SELECT</code> và{' '}
            <code>UPDATE</code>. Mô phỏng cho ra <b>{loadStats('naive', users).sold} đơn cho 100 cái</b>. Ô đỏ là khách sẽ nhận email xin
            lỗi và voucher đền bù.
          </p>
          <p>
            Càng nhiều instance, càng nhiều connection, càng nhiều request song song → <b>càng bán vượt nhiều</b>. Scale ngang làm bug này tệ
            hơn chứ không đỡ hơn.
          </p>
          <p className="muted">
            Số liệu từ một mô hình đơn giản (Postgres 8 vCPU, round-trip 0,5 ms, pool 3×20). Dùng để so sánh các cách với nhau, không phải
            benchmark.
          </p>
        </>
      ),
      code: 'order:@naive',
      log: log.warn(`naive: ${loadStats('naive', users).sold} orders / 100 stock`),
    },
    (s) => {
      showLoad(loadStats('naive', users));
      s.caption = `${U} người, code ngây thơ`;
      s.verdict = { text: `bán vượt ${loadStats('naive', users).over} cái ✗`, tone: 'danger' };
    },
  );

  r.step(
    {
      title: 'Vì sao hỏng: kiểm tra và hành động không nguyên tử',
      note: (
        <>
          <p>
            Mấu chốt: <b>quyết định</b> (stock {'>'} 0?) được đưa ra trên dữ liệu <b>đọc trước đó</b>, còn <b>hành động</b> (trừ) xảy ra sau.
            Không có gì đảm bảo dữ liệu không đổi ở giữa. Bọc hai câu trong <code>BEGIN … COMMIT</code> cũng <b>không</b> sửa được: ở READ
            COMMITTED, SELECT thường vẫn không khoá hàng.
          </p>
          <p>Có hai hướng sửa, và mọi cách bên dưới đều thuộc một trong hai:</p>
          <ul>
            <li>
              Cho DB tự <b>kiểm tra và trừ trong cùng một thao tác nguyên tử</b> (Cách 1, Cách 3 làm trong Redis).
            </li>
            <li>
              <b>Khoá</b> dữ liệu trước khi đọc, để không ai chen vào giữa (Cách 2).
            </li>
          </ul>
          <p>
            Trong phần Thử nghiệm, chọn "Cách sửa" để xem từng cách. Bạn đang xem: <b>{KIND_NAME[strategy]}</b>.
          </p>
        </>
      ),
      code: 'order:@nGap',
      log: log.app('check-then-act: đọc → quyết định → ghi, không có gì giữ nguyên dữ liệu ở giữa'),
    },
    (s) => {
      s.caption = 'Check-then-act: dữ liệu đổi giữa lúc kiểm tra và lúc ghi';
    },
  );

  /* ======== 2. Cách sửa ======== */
  if (strategy === 'atomic') {
    r.step(
      {
        title: 'Cách 1: gộp kiểm tra và trừ vào MỘT câu UPDATE',
        note: (
          <>
            <p>
              Đưa điều kiện vào trong câu lệnh: <code>UPDATE products SET stock = stock - 1 WHERE id = 42 AND stock {'>'} 0 RETURNING stock</code>.
              Giờ <b>Postgres</b> kiểm tra và trừ trong cùng một thao tác, trên bản mới nhất của hàng, khi đang giữ khoá hàng.
            </p>
            <p>
              Kết quả chỉ có hai khả năng: <b>1 dòng</b> (mua được, biết luôn số còn lại) hoặc <b>0 dòng</b> (hết hàng, trả 409). Không còn
              bước "đọc rồi quyết định" trong app.
            </p>
          </>
        ),
        code: 'order:@atomic,@aUpdate,@aZero',
        log: log.app('UPDATE … WHERE id = 42 AND stock > 0 RETURNING stock'),
      },
      (s) => {
        s.phase = { text: 'Cách 1', tone: 'ok' };
        s.head = `Flash sale · ${KIND_NAME.atomic}`;
        reset(1, 99);
        s.caption = 'Chạy lại cảnh cũ: kho còn 1, A, B, C cùng lúc';
      },
    );

    r.step(
      {
        title: 't1: R1 UPDATE … AND stock > 0 → 1 dòng, giữ khoá hàng',
        note: (
          <>
            <p>
              R1 tới trước. Postgres tìm hàng id 42, thấy stock = 1 thoả <code>stock {'>'} 0</code>, ghi bản mới stock = 0 và{' '}
              <b>khoá hàng đó</b> (row lock) cho tới khi transaction của R1 kết thúc. R1 nhận về 1 dòng.
            </p>
            <p>Bản mới chưa commit, người khác chưa thấy. Nhưng khoá thì có tác dụng ngay.</p>
          </>
        ),
        code: 'order:@aTx,@aUpdate',
        log: log.app('R1: BEGIN; UPDATE … → 1 row (stock 0, chưa commit)'),
      },
      (s) => {
        ev(0, 'UPDATE … stock > 0', '→ 1 dòng, 🔒 hàng 42', 'kernel');
        s.pending = { by: 'R1', value: 0 };
        s.lock.holder = 'R1';
        s.dbq += 1;
      },
    );

    r.step(
      {
        title: 't2: R2, R3 chạy cùng câu UPDATE → phải chờ khoá',
        note: (
          <>
            <p>
              R2 và R3 cũng muốn sửa hàng 42. Hàng đang bị R1 khoá, nên Postgres bắt hai câu UPDATE <b>đứng chờ</b>. Đây là điều code ngây thơ
              thiếu: một chỗ buộc mọi người xếp hàng <b>đúng lúc ghi</b>.
            </p>
            <p className="muted">
              Trong <code>pg_stat_activity</code>, R2 và R3 hiện <code>wait_event_type = Lock</code>, <code>wait_event = transactionid</code>.
            </p>
          </>
        ),
        code: 'order:@aUpdate',
        log: [log.os('R2: UPDATE … waiting for ShareLock on transaction (R1)'), log.os('R3: waiting…')],
      },
      (s) => {
        ev(1, 'UPDATE … stock > 0', '⏳ chờ khoá của R1', 'muted');
        ev(2, 'UPDATE … stock > 0', '⏳ chờ khoá của R1', 'muted', true);
        s.lock.waiters = ['R2', 'R3'];
        s.dbq += 2;
      },
    );

    r.step(
      {
        title: 't3: R1 tạo đơn #100 rồi COMMIT → nhả khoá',
        note: (
          <p>
            Trong cùng transaction, R1 chèn đơn #100 rồi <code>COMMIT</code>. stock = 0 chính thức có hiệu lực, khoá hàng được nhả. Thời gian
            giữ khoá chỉ là 2 round-trip (UPDATE → INSERT → COMMIT), khoảng 1–2 ms.
          </p>
        ),
        code: 'order:@aInsert,@aCommit',
        log: [log.app('R1: INSERT order #100'), log.ok('R1: COMMIT → nhả khoá hàng 42')],
      },
      (s) => {
        ev(0, 'INSERT · COMMIT', '✓ đơn #100 · 🔓', 'ok');
        s.stock = 0;
        s.pending = null;
        s.stockHl = true;
        order('A');
        s.lock.holder = null;
        s.dbq += 2;
      },
    );

    r.step(
      {
        title: 't4: R2, R3 tỉnh dậy, Postgres kiểm lại WHERE → 0 dòng',
        note: (
          <>
            <p>
              Đây là chi tiết quan trọng của Postgres ở READ COMMITTED: khi một UPDATE phải chờ hàng bị khoá, lúc được chạy tiếp nó{' '}
              <b>đọc lại bản mới nhất</b> của hàng đó và <b>kiểm tra lại điều kiện WHERE</b>. Bản mới có stock = 0, không thoả{' '}
              <code>stock {'>'} 0</code>, nên câu UPDATE cập nhật <b>0 dòng</b>.
            </p>
            <p>App thấy 0 dòng → trả 409 "Hết hàng". Không ai bị bán vượt, không cần retry.</p>
          </>
        ),
        code: 'order:@aZero',
        log: [log.app('R2: UPDATE → 0 rows → 409 sold_out'), log.app('R3: UPDATE → 0 rows → 409 sold_out')],
      },
      (s) => {
        ev(1, 'kiểm lại WHERE', '0 dòng → 409 hết', 'dns');
        ev(2, 'kiểm lại WHERE', '0 dòng → 409 hết', 'dns', true);
        s.lock.waiters = [];
        s.rejected = 2;
        s.verdict = { text: 'đúng 100 đơn ✓', tone: 'ok' };
      },
    );

    r.step(
      {
        title: `${U} người: đúng 100 đơn, p99 ${loadStats('atomic', users).p99} ms`,
        note: (
          <>
            <p>
              Chạy lại cả đợt sale: <b>đúng 100 đơn</b>, kho về 0, không ô đỏ nào. Sau khi hết hàng, câu UPDATE thấy stock = 0 ngay trên
              snapshot nên trả 0 dòng mà <b>không cần khoá</b>: hàng nghìn request "hết hàng" mỗi giây vẫn rẻ.
            </p>
            <p>
              Mỗi request chỉ tốn 1 câu lệnh. Không đổi kiến trúc, không thêm thành phần. Đây là cách nên thử <b>đầu tiên</b>.
            </p>
          </>
        ),
        code: Q('Cách 1: điều kiện', 'RETURNING stock;'),
        log: log.ok(`atomic: 100 orders, p99 ≈ ${loadStats('atomic', users).p99} ms`),
      },
      (s) => {
        showLoad(loadStats('atomic', users));
        s.caption = `${U} người, UPDATE có điều kiện`;
      },
    );

    r.step(
      {
        title: 'Cái giá: một "hot row" mà ai cũng phải xếp hàng',
        note: (
          <>
            <p>
              100 lượt mua thành công đều phải lần lượt đi qua khoá của <b>cùng một hàng</b>. Nếu mỗi lượt giữ khoá 2 ms, trần là khoảng{' '}
              <b>500 lượt mua/giây</b> cho sản phẩm này. Với 100 cái thì thừa sức. Với 100.000 vé concert thì bắt đầu chật.
            </p>
            <p>Hai mẹo giảm thời gian giữ khoá:</p>
            <ul>
              <li>
                Gộp trừ kho + tạo đơn thành <b>một câu</b> bằng CTE (<code>WITH s AS (UPDATE …) INSERT …</code>): một round-trip thay vì ba.
              </li>
              <li>
                Không gọi API ngoài (thanh toán, gửi email) <b>khi đang giữ transaction</b>.
              </li>
            </ul>
          </>
        ),
        code: Q('Cách 1, gọn hơn', 'SELECT id, 1001 FROM s;'),
        log: log.app('lock hold ≈ 2 ms → trần ≈ 500 lượt mua/s trên 1 hàng'),
      },
      (s) => {
        s.caption = 'Hot row: các lượt mua thành công đi qua khoá lần lượt';
      },
    );
  }

  if (strategy === 'forupdate') {
    r.step(
      {
        title: 'Cách 2: khoá hàng trước bằng SELECT … FOR UPDATE',
        note: (
          <>
            <p>
              Giữ nguyên cấu trúc code ngây thơ, chỉ thêm hai thứ: bọc trong <b>transaction</b>, và đọc bằng{' '}
              <code>SELECT stock … FOR UPDATE</code>. FOR UPDATE <b>khoá hàng ngay lúc đọc</b>; ai khác muốn FOR UPDATE / UPDATE hàng đó phải
              chờ tới khi transaction này COMMIT hoặc ROLLBACK.
            </p>
            <p>Đây là "khoá bi quan" (pessimistic lock): giả định sẽ có tranh chấp nên khoá trước cho chắc.</p>
          </>
        ),
        code: 'order:@fu,@fuLock',
        log: log.app('BEGIN; SELECT stock … FOR UPDATE'),
      },
      (s) => {
        s.phase = { text: 'Cách 2', tone: 'kernel' };
        s.head = `Flash sale · ${KIND_NAME.forupdate}`;
        reset(1, 99);
        s.caption = 'Chạy lại cảnh cũ: kho còn 1, A, B, C cùng lúc';
      },
    );

    r.step(
      {
        title: 't1: R1 SELECT … FOR UPDATE → 1, giữ khoá',
        note: (
          <p>
            R1 đọc được stock = 1 <b>và</b> giữ khoá hàng 42. Từ giờ tới lúc R1 COMMIT, không ai sửa hay khoá được hàng này. Con số 1 mà R1
            đang cầm sẽ không bị ai làm cũ.
          </p>
        ),
        code: 'order:@fuLock',
        log: log.app('R1: SELECT … FOR UPDATE → 1 (🔒 hàng 42)'),
      },
      (s) => {
        ev(0, 'SELECT … FOR UPDATE', '→ 1, 🔒 hàng 42', 'kernel');
        s.lock.holder = 'R1';
        s.dbq += 2;
      },
    );

    r.step(
      {
        title: 't2: R2, R3 cũng SELECT … FOR UPDATE → xếp hàng',
        note: (
          <p>
            R2 và R3 chạy cùng câu, bị chặn ngay ở bước <b>đọc</b>. Khác với code ngây thơ, giờ không ai đọc được con số trong lúc R1 đang
            quyết định. Mỗi request đang chờ vẫn <b>giữ một connection</b> của pool.
          </p>
        ),
        code: 'order:@fuLock',
        log: [log.os('R2: waiting for lock on products(42)'), log.os('R3: waiting…')],
      },
      (s) => {
        ev(1, 'SELECT … FOR UPDATE', '⏳ chờ khoá của R1', 'muted');
        ev(2, 'SELECT … FOR UPDATE', '⏳ chờ khoá của R1', 'muted', true);
        s.lock.waiters = ['R2', 'R3'];
        s.dbq += 2;
      },
    );

    r.step(
      {
        title: 't3–t5: R1 kiểm tra, trừ, tạo đơn #100, COMMIT',
        note: (
          <p>
            R1 kiểm tra <code>1 {'>'} 0</code> trong app, UPDATE còn 0, INSERT đơn #100, COMMIT. Khoá được giữ suốt <b>3 round-trip</b> giữa
            app và DB (SELECT → UPDATE → INSERT → COMMIT), cộng thời gian app xử lý ở giữa.
          </p>
        ),
        code: 'order:@fuCheck,@fuUpdate,@fuInsert,@fuCommit',
        log: [log.app('R1: UPDATE stock → 0; INSERT order #100'), log.ok('R1: COMMIT → nhả khoá')],
      },
      (s) => {
        ev(0, 'if 1 > 0 · UPDATE', '→ stock = 0', 'kernel');
        ev(0, 'INSERT · COMMIT', '✓ đơn #100 · 🔓', 'ok');
        s.stock = 0;
        s.stockHl = true;
        order('A');
        s.lock.holder = null;
        s.dbq += 3;
      },
    );

    r.step(
      {
        title: 't6: R2 nhận khoá, đọc bản mới nhất: 0 → ROLLBACK, 409',
        note: (
          <>
            <p>
              Khoá được nhả, R2 chạy tiếp. Ở READ COMMITTED, SELECT … FOR UPDATE đã phải chờ sẽ trả về <b>bản mới nhất đã commit</b> của hàng:
              stock = 0. App thấy hết hàng, ROLLBACK, trả 409. Sau đó tới lượt R3, y hệt.
            </p>
            <p>Đúng 100 đơn. Nhưng để ý: R2 và R3 phải <b>xếp hàng chỉ để biết là đã hết</b>.</p>
          </>
        ),
        code: 'order:@fuCheck',
        log: [log.app('R2: → 0 → ROLLBACK → 409'), log.app('R3: → 0 → ROLLBACK → 409')],
      },
      (s) => {
        ev(1, '🔒 → stock = 0', 'ROLLBACK · 409 hết', 'dns');
        ev(2, '🔒 → stock = 0', 'ROLLBACK · 409 hết', 'dns');
        s.lock.waiters = [];
        s.rejected = 2;
        s.dbq += 4;
        s.verdict = { text: 'đúng 100 đơn ✓', tone: 'ok' };
      },
    );

    const fu = loadStats('forupdate', users);
    r.step(
      {
        title: fu.errors > 0 ? `${U} người: đúng, nhưng ${fmt(fu.errors)} request timeout` : `${U} người: đúng, p99 ${fu.p99} ms`,
        note: (
          <>
            <p>
              FOR UPDATE khoá hàng <b>trước</b> khi biết còn hàng hay không. Nên kể cả sau khi đã hết, cả {U} request vẫn phải lần lượt đi qua
              khoá của hàng 42. Mỗi lượt giữ khoá ~0,7 ms → trần khoảng <b>1.500 request/giây</b> cho cả đợt sale, trong khi khách đổ vào{' '}
              {fmt(Math.round(users / 10))}/giây.
            </p>
            <p>
              {fu.errors > 0 ? (
                <>
                  Hàng đợi dài ra, 60 connection đều đang chờ khoá, request mới chờ connection quá 2 s thì timeout:{' '}
                  <b>{fmt(fu.errors)} lỗi</b>. Kết quả vẫn đúng 100 đơn, nhưng trải nghiệm rất tệ.
                </>
              ) : (
                <>
                  Với {U} người, hàng đợi vẫn xả kịp nên chưa có timeout, nhưng p99 đã lên <b>{fu.p99} ms</b>. Tăng số người lên là sập.
                </>
              )}
            </p>
          </>
        ),
        code: 'order:@fuLock',
        log: fu.errors > 0 ? log.warn(`forupdate: ${fmt(fu.errors)} timeouts, p99 ≥ 2 s`) : log.warn(`forupdate: p99 ≈ ${fu.p99} ms`),
      },
      (s) => {
        showLoad(fu);
        s.caption = `${U} người, SELECT … FOR UPDATE`;
        s.verdict = fu.errors > 0 ? { text: 'đúng nhưng nghẽn ✗', tone: 'danger' } : { text: 'đúng, nhưng chậm', tone: 'kernel' };
      },
    );

    r.step(
      {
        title: 'Pool cạn: cả trang web chậm theo',
        note: (
          <>
            <p>
              Tác hại lan ra ngoài: 60 connection của pool đều đang <b>đứng chờ một hàng</b>. Trang chủ, đăng nhập, xem giỏ hàng… cũng cần
              connection, và cũng phải chờ. Một sản phẩm flash sale kéo chậm cả hệ thống.
            </p>
            <p>
              Nhìn thấy bằng <code>pg_stat_activity</code>: hàng chục session <code>wait_event_type = 'Lock'</code>, còn pool của app báo
              "connection timeout".
            </p>
          </>
        ),
        code: Q('Quan sát hàng đợi khoá', "FROM pg_stat_activity"),
        log: log.warn('pool 60/60 busy (waiting on Lock) → /login, /cart timeout'),
      },
      (s) => {
        s.caption = 'Pool 60/60 connection đang chờ khoá hàng 42';
      },
    );

    r.step(
      {
        title: 'Giảm đau: AND stock > 0, lock_timeout',
        note: (
          <>
            <p>
              Sửa nhỏ mà hiệu quả lớn: <code>SELECT … WHERE id = 42 AND stock {'>'} 0 FOR UPDATE</code>. FOR UPDATE chỉ khoá những hàng{' '}
              <b>được trả về</b>; khi stock đã là 0, hàng không thoả WHERE nên không bị khoá, request "hết hàng" về ngay. Lúc này bạn gần như
              đã viết lại Cách 1.
            </p>
            <p>
              Thêm <code>SET LOCAL lock_timeout = '200ms'</code> để request không đứng chờ mãi, và giữ transaction thật ngắn. FOR UPDATE hợp
              khi cần <b>đọc rồi tính toán phức tạp</b> trên hàng đó (vd kiểm tra nhiều điều kiện nghiệp vụ), không hợp cho một phép trừ đơn
              giản.
            </p>
          </>
        ),
        code: Q('Cách 2: khoá hàng trước', 'COMMIT;'),
        log: log.app("SET LOCAL lock_timeout = '200ms'; … AND stock > 0 FOR UPDATE"),
      },
      (s) => {
        s.caption = 'FOR UPDATE: đúng, nhưng giữ khoá lâu hơn Cách 1';
      },
    );
  }

  if (strategy === 'redis') {
    r.step(
      {
        title: 'Cách 3: trừ trước trong Redis, ghi Postgres sau',
        note: (
          <>
            <p>
              Ý tưởng: để Postgres khỏi phải đỡ {U} request, chuyển phần "còn hàng không?" sang <b>Redis</b>. Trước giờ sale, nạp{' '}
              <code>SET sale:{42}:stock 100</code>. Mỗi request chạy một <b>script Lua</b>: kiểm tra đã mua chưa, còn hàng không, rồi DECR.
            </p>
            <p>
              Redis xử lý lệnh <b>trên một luồng, từng lệnh một</b>; một script Lua chạy trọn vẹn như một lệnh, không ai chen vào giữa. Nên
              "kiểm tra + trừ" trong script là nguyên tử, giống câu UPDATE có điều kiện nhưng nhanh hơn nhiều (vài chục nghìn lượt/giây).
            </p>
          </>
        ),
        code: LU('if redis.call', 'return 1'),
        log: log.app('SET sale:{42}:stock 100 · SCRIPT LOAD reserve.lua'),
      },
      (s) => {
        s.phase = { text: 'Cách 3', tone: 'dns' };
        s.head = `Flash sale · ${KIND_NAME.redis}`;
        reset(1, 99);
        s.redis = { stock: 1, buyers: 99, stream: 0, hl: true };
        s.caption = 'Kho còn 1 (cả Redis lẫn Postgres), A, B, C cùng lúc';
      },
    );

    r.step(
      {
        title: 't1: R1 EVAL reserve.lua → 1 (giữ được suất)',
        note: (
          <p>
            Script của R1 chạy: A chưa có trong <code>sale:{42}:buyers</code>, stock = 1 {'>'} 0 → <code>DECR</code> còn 0,{' '}
            <code>ZADD</code> A vào buyers kèm thời điểm. Trả về 1. Tất cả trong một bước, ~0,1 ms.
          </p>
        ),
        code: 'order:@rd,@rdLua',
        log: log.app('R1: EVALSHA reserve → 1 (stock 0, buyers +A)'),
      },
      (s) => {
        ev(0, 'EVAL reserve.lua', '→ 1, Redis còn 0', 'dns');
        s.redis = { stock: 0, buyers: 100, stream: 0, hl: true };
      },
    );

    r.step(
      {
        title: 't2: R2, R3 EVAL → 0, trả 409 ngay, không chạm Postgres',
        note: (
          <>
            <p>
              Script của R2 chạy <b>sau</b> script của R1 (không bao giờ xen kẽ), thấy stock = 0 → trả 0 → app trả 409. R3 y hệt. Không câu
              SQL nào được gửi.
            </p>
            <p>
              Đây là điểm mạnh lớn nhất: {fmt(users - STOCK)} request "hết hàng" chỉ tốn Redis, <b>Postgres gần như không biết có đợt sale</b>.
            </p>
          </>
        ),
        code: 'order:@rdZero',
        log: [log.app('R2: EVALSHA → 0 → 409'), log.app('R3: EVALSHA → 0 → 409')],
      },
      (s) => {
        ev(1, 'EVAL reserve.lua', '→ 0 · 409 hết', 'dns');
        ev(2, 'EVAL reserve.lua', '→ 0 · 409 hết', 'dns');
        s.rejected = 2;
      },
    );

    r.step(
      {
        title: 't3: R1 đẩy đơn vào hàng đợi, trả 202',
        note: (
          <>
            <p>
              R1 chưa ghi Postgres. Script Lua đã <code>XADD</code> vào stream cùng thao tác giữ suất; API chỉ trả <b>202 Accepted</b> sau khi script thành công: "bạn đã
              giữ được hàng, đơn đang được tạo". App client hiện màn hình chờ và hỏi lại trạng thái đơn sau 1–2 giây.
            </p>
            <p className="muted">Đổi trải nghiệm: khách không nhận "đặt hàng thành công" ngay, mà nhận "đã giữ suất".</p>
          </>
        ),
        code: 'order:@rdQueue,@rdAccept',
        log: log.app('R1: XADD orders {product:42, user:A} → 202'),
      },
      (s) => {
        ev(0, 'XADD orders', '202 đã giữ suất', 'app');
        s.redis = { stock: 0, buyers: 100, stream: 1, hl: true };
      },
    );

    r.step(
      {
        title: 't4: worker ghi Postgres, idempotent',
        note: (
          <>
            <p>
              Một worker đọc stream và ghi Postgres <b>theo nhịp của nó</b> (vd 200 đơn/giây), không theo nhịp khách bấm. Câu SQL tạo đơn với{' '}
              <code>ON CONFLICT (product_id, user_id) DO NOTHING</code> và chỉ trừ stock nếu thật sự chèn được.
            </p>
            <p>
              Vì sao phải idempotent? Hàng đợi giao <b>ít nhất một lần</b> (at-least-once): worker chết sau khi INSERT mà chưa ACK thì message
              được giao lại. Chạy lại không được tạo đơn thứ hai.
            </p>
          </>
        ),
        code: 'order:@wk,@wkInsert',
        log: [log.app('worker: XREADGROUP orders → {42, A}'), log.ok('INSERT … ON CONFLICT DO NOTHING; stock → 0; XACK')],
      },
      (s) => {
        ev(2, 'worker: INSERT', '✓ đơn #100 (Postgres)', 'ok');
        s.stock = 0;
        s.stockHl = true;
        order('A');
        s.dbq += 1;
        s.redis = { stock: 0, buyers: 100, stream: 0, hl: false };
        s.verdict = { text: 'đúng 100 đơn ✓', tone: 'ok' };
      },
    );

    r.step(
      {
        title: `${U} người: p99 ${loadStats('redis', users).p99} ms, Postgres chỉ thấy 200 câu lệnh`,
        note: (
          <>
            <p>
              Cả đợt: {fmt(users + STOCK)} lệnh Redis, chỉ <b>200 câu SQL</b> (100 đơn × INSERT + UPDATE). p99 khoảng{' '}
              {loadStats('redis', users).p99} ms. Postgres rảnh để phục vụ phần còn lại của web.
            </p>
            <p>Đây là cách các sàn lớn làm. Nhưng nó mang theo một vấn đề mới: giờ có <b>hai nơi</b> cùng giữ "số hàng còn lại".</p>
          </>
        ),
        code: 'order:@rd',
        log: log.ok(`redis: ${fmt(users + STOCK)} Redis ops, 200 SQL, p99 ≈ ${loadStats('redis', users).p99} ms`),
      },
      (s) => {
        showLoad(loadStats('redis', users));
        s.caption = `${U} người, Redis Lua + hàng đợi`;
      },
    );
  }

  /* ======== Bấm đúp ======== */
  if (doubleClick) {
    const lanesDc = ['R1 · user A · click 1', 'R2 · user A · click 2', 'R3 · (không ai)'];
    if (strategy !== 'redis') {
      r.step(
        {
          title: 'Khách A bấm đúp: hai request, hai cái tai nghe',
          note: (
            <>
              <p>
                Giây thứ 1, kho còn 50. Mạng lag, A bấm "Mua" hai lần (hoặc app tự retry). Hai request của <b>cùng một người</b> tới hai
                instance. {strategy === 'atomic' ? 'Câu UPDATE có điều kiện' : 'FOR UPDATE'} chỉ bảo vệ <b>tồn kho</b>: còn hàng thì cả hai
                đều mua được. A nhận 2 cái, vi phạm "mỗi người một cái".
              </p>
              <p>
                Đây là lỗi check-then-act thứ hai: "A đã mua chưa?" mà kiểm bằng <code>SELECT count(*)</code> trước khi INSERT thì cũng hỏng y
                như cũ.
              </p>
            </>
          ),
          code: strategy === 'atomic' ? 'order:@aUpdate,@aInsert' : 'order:@fuLock,@fuInsert',
          log: [log.net('A: POST /buy × 2 (double-click)'), log.warn('2 orders for user A')],
        },
        (s) => {
          s.phase = { text: 'Bấm đúp', tone: 'danger' };
          reset(50, 50, lanesDc);
          s.caption = 'Kho còn 50, A bấm hai lần';
          ev(0, FU ? 'SELECT … FOR UPDATE' : 'UPDATE … stock > 0', FU ? '→ 50, 🔒' : '→ 49, 🔒', 'kernel');
          ev(1, FU ? 'SELECT … FOR UPDATE' : 'UPDATE … stock > 0', '⏳ chờ khoá R1', 'muted');
          ev(0, 'INSERT · COMMIT', '✓ đơn #51 (A)', 'ok');
          ev(1, FU ? '🔒 49 · UPDATE → 48' : 'UPDATE → 48', '✓ đơn #52 (A) ✗', 'danger');
          s.stock = 48;
          order('A');
          order('A', true);
          s.dbq = 6;
          s.verdict = { text: 'A mua 2 cái ✗', tone: 'danger' };
        },
      );
      r.step(
        {
          title: 'Thêm UNIQUE (product_id, user_id): lần 2 bị chặn, kho được trả lại',
          note: (
            <>
              <p>
                Thêm ràng buộc <code>UNIQUE (product_id, user_id)</code> trên orders. R2 trừ kho xong, tới INSERT thì Postgres báo{' '}
                <code>23505 unique_violation</code> (R2 phải chờ R1 commit rồi mới biết chắc là trùng).
              </p>
              <p>
                Vì UPDATE và INSERT nằm <b>trong cùng một transaction</b>, lỗi → <b>ROLLBACK</b> → kho tự quay lại 49. App bắt mã 23505 và trả
                409 "Bạn đã mua rồi". Không cần SELECT kiểm tra trước: để ràng buộc trong DB làm trọng tài.
              </p>
            </>
          ),
          code: strategy === 'atomic' ? 'order:@aDup,@aRollback' : 'order:@fuInsert',
          log: [log.warn('R2: INSERT → 23505 unique_violation'), log.ok('R2: ROLLBACK → stock 49, 409 already_bought')],
        },
        (s) => {
          reset(50, 50, lanesDc);
          s.caption = 'Có UNIQUE (product_id, user_id)';
          ev(0, FU ? 'SELECT … FOR UPDATE' : 'UPDATE … stock > 0', FU ? '→ 50, 🔒' : '→ 49, 🔒', 'kernel');
          ev(1, FU ? 'SELECT … FOR UPDATE' : 'UPDATE … stock > 0', '⏳ chờ khoá R1', 'muted');
          ev(0, 'INSERT · COMMIT', '✓ đơn #51 (A)', 'ok');
          ev(1, FU ? '🔒 49 · UPDATE → 48' : 'UPDATE → 48', '(chưa commit)', 'kernel');
          ev(1, 'INSERT orders', '23505 trùng (A)', 'danger');
          ev(1, 'ROLLBACK', '→ kho về 49 · 409', 'dns');
          s.stock = 49;
          s.stockHl = true;
          order('A');
          s.rejected = 1;
          s.dbq = 8;
          s.verdict = { text: 'mỗi người 1 cái ✓', tone: 'ok' };
        },
      );
    } else {
      r.step(
        {
          title: 'Khách A bấm đúp: script Lua chặn lần 2',
          note: (
            <>
              <p>
                A bấm hai lần. Script Lua kiểm <code>ZSCORE sale:{42}:buyers A</code> <b>trong cùng script</b> với DECR: lần 1 giữ suất, lần 2
                thấy A đã có → trả −1 → 409 "Bạn đã mua rồi", kho Redis không bị trừ thêm.
              </p>
              <p>
                Postgres vẫn giữ <code>UNIQUE (product_id, user_id)</code> làm lưới an toàn cuối: worker có nhận message trùng (giao lại) thì{' '}
                <code>ON CONFLICT DO NOTHING</code> bỏ qua.
              </p>
            </>
          ),
          code: LU("if redis.call('ZSCORE'", 'return -1'),
          log: [log.app('A click 1: EVALSHA → 1'), log.app('A click 2: EVALSHA → -1 → 409 already_bought')],
        },
        (s) => {
          s.phase = { text: 'Bấm đúp', tone: 'dns' };
          reset(50, 50, lanesDc);
          s.redis = { stock: 50, buyers: 50, stream: 0, hl: true };
          s.caption = 'Kho còn 50, A bấm hai lần';
          ev(0, 'EVAL reserve.lua', '→ 1, Redis còn 49', 'dns');
          ev(1, 'EVAL reserve.lua', 'ZSCORE có A → −1', 'dns');
          ev(1, '409 đã mua', 'kho Redis giữ 49', 'ok', true);
          ev(0, 'XADD orders', '202 · worker tạo #51', 'ok');
          s.redis = { stock: 49, buyers: 51, stream: 0, hl: true };
          s.stock = 49;
          order('A');
          s.rejected = 1;
          s.dbq = 1;
          s.verdict = { text: 'mỗi người 1 cái ✓', tone: 'ok' };
        },
      );
    }
  }

  /* ======== Server chết giữa chừng ======== */
  if (crash) {
    if (strategy !== 'redis') {
      r.step(
        {
          title: 'api-1 chết sau UPDATE, trước INSERT: Postgres tự hoàn tác',
          note: (
            <>
              <p>
                Kho còn 10. R1 đang ở giữa transaction ({FU ? 'đã khoá hàng' : 'đã trừ kho xuống 9'}, chưa commit) thì api-1 bị OOM kill. Kết nối
                TCP tới Postgres đứt, Postgres thấy session chết và <b>huỷ transaction</b>: mọi thay đổi chưa commit bị bỏ, khoá được nhả, kho vẫn là
                10. R2 đang chờ khoá được chạy tiếp như không có gì xảy ra.
              </p>
              <p>
                Đó là lý do UPDATE và INSERT phải nằm <b>trong một transaction</b>. Nếu chạy hai câu autocommit riêng (như bản ngây thơ), kho
                đã mất 1 suất mà không có đơn nào: "lạc mất" hàng.
              </p>
            </>
          ),
          code: strategy === 'atomic' ? 'order:@aTx,@aRollback' : 'order:@fuLock,@fuCommit',
          log: [log.app('R1: UPDATE → 9 (chưa commit)'), log.warn('api-1 killed (OOM)'), log.ok('Postgres: backend gone → ROLLBACK, stock 10')],
        },
        (s) => {
          s.phase = { text: 'Server chết', tone: 'danger' };
          reset(10, 90, ['R1 · user D · api-1', 'R2 · user E · api-2', '(không ai)']);
          s.caption = 'api-1 chết giữa transaction';
          ev(0, strategy === 'atomic' ? 'UPDATE … stock > 0' : 'SELECT … FOR UPDATE', strategy === 'atomic' ? '→ 9, 🔒 (chưa commit)' : '→ 10, 🔒', 'kernel');
          ev(1, FU ? 'SELECT … FOR UPDATE' : 'UPDATE … stock > 0', '⏳ chờ khoá R1', 'muted');
          ev(0, '💥 api-1 chết', 'TCP đứt', 'danger');
          ev(0, 'Postgres ROLLBACK', '🔓 kho vẫn 10', 'ok');
          ev(1, FU ? '🔒 → 10 · UPDATE' : 'UPDATE chạy tiếp', '→ 9 · đơn #91 (E)', 'ok');
          s.stock = 9;
          s.stockHl = true;
          order('E');
          s.dbq = 5;
          s.verdict = { text: 'không mất suất nào ✓', tone: 'ok' };
        },
      );
    } else {
      r.step(
        {
          title: 'api-1 chết sau Lua: message đã có trong stream',
          note: (
            <>
              <p>
                Kho còn 1. Script của D giảm stock, ghi buyers và XADD trong cùng lượt thực thi trên Redis. api-1 bị kill trước khi trả
                202, nhưng message đã nằm trong stream. D nhận lỗi mạng; worker vẫn có việc để tiếp tục.
              </p>
              <p>
                Nếu tách XADD thành lời gọi sau Lua thì crash giữa hai lời gọi sẽ làm mất việc. Gộp trong script đóng khe hở đó, nhưng
                không biến Redis và Postgres thành một transaction và không tự bảo đảm dữ liệu sống qua mọi Redis failover.
              </p>
            </>
          ),
          code: 'order:@rdLua,@rdQueue',
          log: [log.app('D: Lua DECR + ZADD + XADD → 1'), log.warn('api-1 killed trước response'), log.app('stream còn message D để worker xử lý')],
        },
        (s) => {
          s.phase = { text: 'Server chết', tone: 'danger' };
          reset(1, 99, ['R1 · user D · api-1', 'R2 · user E · api-2', 'job đối soát']);
          s.redis = { stock: 1, buyers: 99, stream: 0, hl: true };
          s.caption = 'API chết, nhưng message đã được ghi trong Redis';
          ev(0, 'EVAL reserve.lua', '→ 1, Redis còn 0', 'dns');
          ev(0, '💥 api-1 chết', 'message đã có', 'danger');
          ev(1, 'EVAL reserve.lua', '→ 0 · 409 hết', 'dns');
          s.redis = { stock: 0, buyers: 100, stream: 1, hl: true };
          s.rejected = 1;
          s.verdict = { text: 'chờ worker xử lý', tone: 'kernel' };
        },
      );
      r.step(
        {
          title: 'Worker tiếp tục từ message đã ghi',
          note: (
            <>
              <p>
                Worker đọc stream và tạo đơn cho D. Nếu worker trước đã nhận message rồi chết, consumer khác reclaim pending message
                sau thời gian phù hợp. UNIQUE chặn đơn trùng; CHECK stock không âm là chốt cuối khi Redis đã mất dữ liệu.
              </p>
              <p>
                Không tự INCR trả suất chỉ vì DB chưa có đơn sau 120 giây: worker có thể chỉ đang chậm. Muốn huỷ, phải ghi trạng thái và
                generation của reservation bền, cho worker kiểm trong transaction trước khi tạo đơn, rồi mới trả suất. UNIQUE theo user
                không ngăn hai user khác nhau cùng được hứa một suất.
              </p>
            </>
          ),
          code: 'order:@wk,@wkInsert',
          log: [log.app('worker: đọc hoặc reclaim message D'), log.ok('tạo đơn D + trừ kho trong cùng statement; XACK sau commit')],
        },
        (s) => {
          s.caption = 'Worker tạo đơn D từ message đã ghi trước crash';
          ev(2, 'XREADGROUP / XAUTOCLAIM', '→ D', 'dns');
          ev(2, 'INSERT + UPDATE', 'đơn D · stock 0', 'kernel');
          ev(2, 'COMMIT rồi XACK', '✓ đủ 100 đơn', 'ok');
          s.stock = 0;
          order('D');
          s.redis = { stock: 0, buyers: 100, stream: 0, hl: true };
          s.dbq = 1;
          s.verdict = { text: 'đã khớp lại ✓', tone: 'ok' };
        },
      );
    }
  }

  if (strategy === 'redis') {
    r.step(
      {
        title: 'Cái giá của Cách 3: hai nguồn sự thật',
        note: (
          <>
            <p>Nhanh nhất, nhưng bạn phải trả bằng độ phức tạp:</p>
            <ul>
              <li>
                <b>Redis mất dữ liệu</b>: mặc định AOF <code>appendfsync everysec</code> có thể mất ~1 giây ghi; failover sang replica
                (replicate bất đồng bộ) có thể mất vài DECR. Phải nạp lại stock từ Postgres và đối soát.
              </li>
              <li>
                <b>Redis chết giữa sale</b>: code trả 503 thay vì "tạm bỏ qua Redis, vào thẳng DB", vì vào thẳng DB với {U} request là sập DB.
              </li>
              <li>
                <b>Trải nghiệm 202 + polling</b>, worker, hàng đợi, job đối soát, dashboard theo dõi độ lệch: thêm 4 thứ phải vận hành.
              </li>
            </ul>
          </>
        ),
        code: 'order:@rdDown',
        log: log.app('trade-off: tốc độ ↔ 2 nguồn sự thật + đối soát'),
      },
      (s) => {
        s.phase = { text: 'Cách 3', tone: 'dns' };
        s.caption = 'Nhanh nhất, nhưng thêm Redis, queue, worker, đối soát';
        s.verdict = null;
      },
    );
  }

  /* ======== 3. So sánh ======== */
  r.step(
    {
      title: `So sánh bốn cách với ${U} người`,
      note: (
        <>
          <p>
            Cùng một đợt sale, cùng {U} người. Bảng bên trái đặt cạnh nhau: có đúng không, p99, bao nhiêu request lỗi, Postgres phải chạy bao
            nhiêu câu, và độ phức tạp phải vận hành.
          </p>
          <p>
            Để ý: <b>Cách 1 và Cách 3 đều đúng</b>. Khác nhau ở chỗ ai chịu tải: Cách 1 bắt Postgres đỡ mọi request (rẻ, vì mỗi câu ngắn), Cách
            3 để Redis đỡ và Postgres chỉ thấy 100 đơn.
          </p>
        </>
      ),
      code: Q('Kiểm tra sau đợt sale', 'GROUP BY user_id'),
      log: log.app('compare: naive / atomic / for update / redis'),
    },
    (s) => {
      s.phase = { text: 'So sánh', tone: 'net' };
      s.head = `Flash sale · so sánh · ${U} người`;
      showLoad(loadStats(strategy, users), 'compare');
      s.caption = `Đang xem: ${KIND_NAME[strategy]}`;
      s.verdict = null;
    },
  );

  r.step(
    {
      title: 'Chặn bớt từ cửa: rate limit, phòng chờ',
      note: (
        <>
          <p>Cách nào thì cũng nên giảm số request tới được API ngay từ đầu:</p>
          <ul>
            <li>
              <b>Rate limit theo user</b> (vd 1 request / 2 giây cho endpoint mua): chặn bot và người bấm liên tục, trả 429.
            </li>
            <li>
              <b>Phòng chờ</b> (waiting room): cho từng đợt 2.000 người vào trang mua, số còn lại thấy "Bạn đang ở vị trí 12.345". Tải lên DB
              thành đều đặn.
            </li>
            <li>
              Trang sản phẩm, ảnh, số "còn lại ~" để ở <b>CDN / cache</b>, cập nhật vài giây một lần, không đọc DB mỗi lần xem.
            </li>
            <li>
              Nút "Mua" <b>disable sau khi bấm</b> cho đỡ request thừa, nhưng đừng bao giờ coi đó là biện pháp chống trùng.
            </li>
          </ul>
        </>
      ),
      log: log.app('edge: rate limit 1 req/2 s/user · waiting room 2.000/đợt · CDN'),
    },
    (s) => {
      s.caption = 'Giảm tải từ cửa, rồi mới tới chuyện khoá';
    },
  );

  r.step(
    {
      title: 'Chọn cái nào khi nào?',
      note: (
        <>
          <ul>
            <li>
              <b>Mặc định: Cách 1</b> (UPDATE có điều kiện + UNIQUE + transaction). Một câu SQL, đúng tuyệt đối, chịu được vài nghìn
              request/giây trên một Postgres bình thường. Đa số flash sale của shop vừa và nhỏ dừng ở đây là đủ.
            </li>
            <li>
              <b>Cách 2 (FOR UPDATE)</b> khi phải đọc hàng, tính toán nhiều điều kiện nghiệp vụ trong app rồi mới ghi. Giữ transaction thật
              ngắn, thêm <code>lock_timeout</code>, và thêm điều kiện lọc vào câu FOR UPDATE.
            </li>
            <li>
              <b>Cách 3 (Redis + queue)</b> khi lượng request vượt sức một hàng Postgres (hàng chục nghìn/giây), hoặc DB đang phục vụ cả hệ
              thống. Chấp nhận thêm worker, đối soát và giám sát độ lệch.
            </li>
            <li>
              Cách nào cũng cần: <b>UNIQUE</b> cho "mỗi người một lần", <b>transaction</b> bao quanh trừ kho + tạo đơn, <b>rate limit</b> ở
              cửa.
            </li>
          </ul>
        </>
      ),
      code: 'order:@atomic',
      log: log.ok('khuyến nghị: bắt đầu bằng UPDATE … WHERE stock > 0'),
    },
    (s) => {
      s.caption = 'Bắt đầu bằng Cách 1, chỉ lên Cách 3 khi số liệu bắt buộc';
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Bán vượt kho không phải do Postgres "lỗi", mà do code tách <b>kiểm tra</b> và <b>hành động</b> thành hai bước. Sửa bằng cách đưa
            điều kiện vào thao tác nguyên tử (UPDATE có WHERE, Lua trong Redis), hoặc khoá trước khi đọc (FOR UPDATE), và để ràng buộc trong DB
            (UNIQUE, CHECK) làm trọng tài cuối cùng.
          </p>
          <p>
            Thử đổi <b>Cách sửa</b>, kéo <b>Số người</b> xuống 10.000 để thấy FOR UPDATE chưa nghẽn, bật <b>Server chết giữa chừng</b> để so
            transaction trong Postgres với Redis + queue.
          </p>
        </>
      ),
      log: log.ok('xong: flash sale'),
    },
    (s) => {
      s.phase = { text: 'Tổng kết', tone: 'ok' };
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const WIN = 7;

function Timeline({ s }: { s: S }) {
  const vis = s.evs.slice(-WIN);
  const last = s.evs[s.evs.length - 1]?.id;
  const cell: CSSProperties = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
  return (
    <Html x={20} y={48} w={540} h={356}>
      <div className="minitable tone-app" style={{ height: '100%' }}>
        <div className="minitable-title">Dòng thời gian · mỗi hàng là một thời điểm</div>
        <table style={{ tableLayout: 'fixed' }}>
          <colgroup>
            <col style={{ width: 40 }} />
            <col />
            <col />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th>t</th>
              {s.lanes.map((l, i) => (
                <th key={i} style={{ ...cell, color: l.startsWith('(') ? 'var(--muted)' : 'var(--c-app)' }}>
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

function Bar({ y, label, frac, text, tone }: { y: number; label: string; frac: number; text: string; tone: Tone }) {
  return (
    <g>
      <Label x={40} y={y} size={14}>
        {label}
      </Label>
      <rect x={170} y={y - 12} width={300} height={14} rx={7} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)' }} />
      <rect x={170} y={y - 12} width={Math.max(frac > 0 ? 6 : 0, 300 * frac)} height={14} rx={7} className={`tone-${tone}`} style={{ fill: 'var(--tone)', opacity: 0.85 }} />
      <Label x={480} y={y} size={14} weight={700} tone={tone}>
        {text}
      </Label>
    </g>
  );
}

function LoadPanel({ s }: { s: S }) {
  const L = s.load!;
  const sold = L.done === 0 ? 0 : L.sold;
  const ok = Math.min(sold, STOCK);
  const over = Math.max(0, sold - STOCK);
  const COLS = 20;
  const CW = 21;
  const GAP = 3;
  const cells = STOCK + Math.min(over, 60);
  const x0 = 290 - (COLS * (CW + GAP) - GAP) / 2;
  const y0 = 112;
  const rows = Math.ceil(cells / COLS);
  const yl = y0 + Math.max(rows, 5) * (CW + GAP) + 22;
  const kindTone: Tone = L.kind === 'naive' ? 'danger' : L.kind === 'forupdate' && L.errors > 0 ? 'kernel' : 'ok';
  return (
    <>
      <Box x={20} y={48} w={540} h={356} title={`Chạy thử: ${fmt(L.users)} người trong 10 giây`} sub={L.done === 0 ? 'chưa mở bán' : KIND_NAME[L.kind]} tone={L.done === 0 ? 'muted' : kindTone} />
      {Array.from({ length: Math.max(rows, 5) * COLS }).map((_, i) => {
        if (i >= cells && i >= STOCK) return null;
        const cx = x0 + (i % COLS) * (CW + GAP);
        const cy = y0 + Math.floor(i / COLS) * (CW + GAP);
        const filled = i < ok || (i >= STOCK && i < STOCK + over);
        const bad = i >= STOCK;
        return (
          <rect
            key={i}
            x={cx}
            y={cy}
            width={CW}
            height={CW}
            rx={4}
            className={`tone-${bad ? 'danger' : 'ok'}`}
            style={{
              fill: filled ? 'var(--tone)' : 'var(--tone-bg)',
              stroke: 'var(--tone)',
              strokeWidth: 1.2,
              strokeDasharray: filled ? undefined : '3 2',
              opacity: filled ? 0.85 : 0.7,
            }}
          />
        );
      })}
      <line x1={x0 - 6} x2={x0 + COLS * (CW + GAP)} y1={y0 + 5 * (CW + GAP) - 1.5} y2={y0 + 5 * (CW + GAP) - 1.5} style={{ stroke: 'var(--line-2)', strokeDasharray: '5 4' }} />
      <Label x={x0 - 6} y={y0 - 8} size={13} tone="muted">
        kho có 100 suất (mỗi ô 1 suất)
      </Label>
      <g>
        <rect x={60} y={yl - 11} width={13} height={13} rx={3} className="tone-ok" style={{ fill: 'var(--tone)', opacity: 0.85 }} />
        <Label x={80} y={yl} size={13}>
          bán đúng
        </Label>
        <rect x={160} y={yl - 11} width={13} height={13} rx={3} className="tone-danger" style={{ fill: 'var(--tone)', opacity: 0.85 }} />
        <Label x={180} y={yl} size={13}>
          bán vượt
        </Label>
        <rect x={260} y={yl - 11} width={13} height={13} rx={3} className="tone-ok" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeDasharray: '3 2' }} />
        <Label x={280} y={yl} size={13}>
          còn trong kho
        </Label>
      </g>
      <Label x={40} y={yl + 34} size={16} weight={700} tone={L.done === 0 ? 'muted' : over > 0 ? 'danger' : 'ok'}>
        {L.done === 0
          ? 'Chưa ai mua. 100 ô trống, 0 đơn.'
          : over > 0
            ? `${fmt(sold)} đơn cho 100 cái: ${over} khách sẽ nhận email xin lỗi`
            : `${fmt(sold)} đơn cho 100 cái: không ai bị bán vượt`}
      </Label>
      <Label x={40} y={yl + 58} size={14} tone="muted">
        {L.done === 0
          ? `Sắp có ${fmt(L.users)} request trong 10 giây (~${fmt(Math.round(L.users / 10))}/s)`
          : `p99 ${p99Text(L.p99)} · ${fmt(L.errors)} lỗi · ${fmt(L.dbq)} câu SQL${L.rops ? ` · ${fmt(L.rops)} lệnh Redis` : ''}`}
      </Label>
      {L.done > 0 && rows <= 5 && (
        <>
          <Bar y={yl + 86} label="p99 (thang 2 s)" frac={Math.min(1, L.p99 / 2000)} text={p99Text(L.p99)} tone={L.p99 >= 1000 ? 'danger' : L.p99 >= 300 ? 'kernel' : 'ok'} />
          <Bar y={yl + 114} label="Request lỗi" frac={L.errors / L.users} text={`${Math.round((100 * L.errors) / L.users)}%`} tone={L.errors ? 'danger' : 'ok'} />
        </>
      )}
    </>
  );
}

const COMPLEX: Record<Kind, string> = { naive: 'thấp', atomic: 'thấp', forupdate: 'trung bình', redis: 'cao' };

function ComparePanel({ s, users, cur }: { s: S; users: number; cur: Kind }) {
  const kinds: Kind[] = ['naive', 'atomic', 'forupdate', 'redis'];
  const short: Record<Kind, string> = { naive: 'Ngây thơ', atomic: '1 · UPDATE … WHERE', forupdate: '2 · FOR UPDATE', redis: '3 · Redis + queue' };
  return (
    <Html x={20} y={48} w={540} h={356}>
      <div className="minitable tone-net" style={{ height: '100%' }}>
        <div className="minitable-title">So sánh với {fmt(users)} người · 100 suất (mô hình đơn giản)</div>
        <table style={{ tableLayout: 'fixed' }}>
          <colgroup>
            <col style={{ width: 142 }} />
            <col style={{ width: 82 }} />
            <col style={{ width: 66 }} />
            <col style={{ width: 66 }} />
            <col style={{ width: 82 }} />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th>Cách</th>
              <th>Đúng?</th>
              <th>p99</th>
              <th>Lỗi</th>
              <th>Câu SQL</th>
              <th>Phức tạp</th>
            </tr>
          </thead>
          <tbody>
            {kinds.map((k) => {
              const L = loadStats(k, users);
              const hl = k === cur;
              return (
                <tr key={k} className={hl ? 'is-hl' : undefined} style={{ height: 38 }}>
                  <td style={{ fontFamily: 'var(--hand)', fontSize: 14, fontWeight: hl ? 700 : 400 }}>{short[k]}</td>
                  <td style={{ color: L.over > 0 ? 'var(--c-danger)' : 'var(--c-ok)', fontWeight: 700 }}>{L.over > 0 ? `✗ +${L.over}` : '✓'}</td>
                  <td style={{ color: L.p99 >= 2000 ? 'var(--c-danger)' : undefined }}>{p99Text(L.p99)}</td>
                  <td style={{ color: L.errors > 0 ? 'var(--c-danger)' : undefined }}>{L.errors > 0 ? fmt(L.errors) : '0'}</td>
                  <td>{fmt(L.dbq)}</td>
                  <td style={{ fontFamily: 'var(--hand)', fontSize: 14 }}>{COMPLEX[k]}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div style={{ padding: '8px 10px', fontSize: 14, lineHeight: 1.45 }}>
          <div>
            <b style={{ color: 'var(--c-ok)' }}>Mặc định:</b> Cách 1 + UNIQUE + transaction.
          </div>
          <div>
            <b style={{ color: 'var(--c-kernel)' }}>FOR UPDATE:</b> khi cần đọc rồi tính nhiều điều kiện.
          </div>
          <div>
            <b style={{ color: 'var(--c-dns)' }}>Redis + queue:</b> khi tải vượt sức một hàng Postgres.
          </div>
          <div style={{ color: 'var(--muted)', fontSize: 13 }}>Mọi cách: rate limit ở cửa, UNIQUE (product_id, user_id).</div>
        </div>
      </div>
    </Html>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const users = Math.min(50000, Math.max(10000, Number(inputs.users) || 50000));
  const cur: Kind = inputs.strategy === 'forupdate' || inputs.strategy === 'redis' ? inputs.strategy : 'atomic';
  const shown = s.total > 3 ? s.orders.slice(-2) : s.orders.slice(-3);
  const before = s.total - shown.length;
  const stockTone: Tone = s.stock < 0 ? 'danger' : 'kernel';

  const tiles: { label: string; value: string; tone: Tone }[] =
    s.panel === 'timeline'
      ? [
          { label: 'Đơn đã tạo', value: fmt(s.total), tone: s.total > STOCK ? 'danger' : 'app' },
          { label: 'Tồn kho (DB)', value: String(s.stock), tone: s.stock < 0 ? 'danger' : 'kernel' },
          { label: 'Bán vượt', value: String(Math.max(0, s.total - STOCK)), tone: s.total > STOCK ? 'danger' : 'ok' },
          { label: 'Từ chối 409', value: String(s.rejected), tone: s.rejected ? 'dns' : 'muted' },
          s.redis
            ? { label: 'Redis còn', value: String(s.redis.stock), tone: 'dns' }
            : { label: 'Đang chờ khoá', value: String(s.lock.waiters.length), tone: s.lock.waiters.length ? 'kernel' : 'muted' },
          { label: 'Câu SQL', value: String(s.dbq), tone: 'muted' },
        ]
      : (() => {
          const L = s.load!;
          const sold = L.done === 0 ? 0 : L.sold;
          return [
            { label: 'Request', value: fmt(L.done), tone: 'app' as Tone },
            { label: 'Đơn tạo', value: fmt(sold), tone: (sold > STOCK ? 'danger' : 'ok') as Tone },
            { label: 'Bán vượt', value: String(L.done ? L.over : 0), tone: (L.over > 0 && L.done ? 'danger' : 'ok') as Tone },
            { label: 'Lỗi / timeout', value: fmt(L.done ? L.errors : 0), tone: (L.errors > 0 && L.done ? 'danger' : 'muted') as Tone },
            { label: 'p99', value: L.done ? p99Text(L.p99) : '–', tone: (L.p99 >= 2000 ? 'danger' : 'net') as Tone },
            { label: 'Câu SQL', value: fmt(L.done ? L.dbq : 0), tone: 'muted' as Tone },
          ];
        })();

  return (
    <Stage label="Flash sale: chống bán vượt kho">
      <Label x={20} y={32} size={18} weight={700}>
        {s.head}
      </Label>
      <Pill x={940 - (s.phase.text.length * 6.7 + 14)} y={16} text={s.phase.text} tone={s.phase.tone} solid />

      {s.panel === 'timeline' && <Timeline s={s} />}
      {s.panel === 'load' && s.load && <LoadPanel s={s} />}
      {s.panel === 'compare' && <ComparePanel s={s} users={users} cur={cur} />}

      {/* products */}
      <Html x={576} y={48} w={364} h={82}>
        <MiniTable
          title="Postgres · products"
          tone={stockTone}
          head={['id', 'name', 'stock']}
          rows={[
            [
              '42',
              'Tai nghe X1',
              <b key="st" style={{ color: s.stock < 0 ? 'var(--c-danger)' : undefined }}>
                {s.stock}
                {s.pending && (
                  <span style={{ color: 'var(--c-kernel)', fontWeight: 400 }}>
                    {' '}
                    ({s.pending.by}: {s.pending.value}, chưa commit)
                  </span>
                )}
              </b>,
            ],
          ]}
          highlight={s.stockHl ? [0] : []}
        />
      </Html>

      {/* orders */}
      <Html x={576} y={135} w={364} h={128}>
        <MiniTable
          title={`Postgres · orders (${fmt(s.total)} đơn)`}
          tone={s.orders.some((o) => o.bad) ? 'danger' : 'kernel'}
          head={['id', 'product', 'user']}
          rows={[
            ...(before > 0 ? [[<span key="b" style={{ color: 'var(--muted)' }}>…</span>, <span key="b2" style={{ color: 'var(--muted)' }}>{fmt(before)} đơn trước</span>, '']] : []),
            ...shown.map((o) => [
              <span key="i" style={{ color: o.bad ? 'var(--c-danger)' : undefined, fontWeight: o.bad ? 700 : 400 }}>#{o.id}</span>,
              '42',
              <span key="u" style={{ color: o.bad ? 'var(--c-danger)' : undefined }}>
                {o.user}
                {o.bad ? ' ✗' : ''}
              </span>,
            ]),
          ]}
          highlight={[]}
          empty="(chưa có đơn)"
        />
      </Html>

      {/* khoá */}
      <Html x={576} y={268} w={364} h={62}>
        <div className={`minitable tone-${s.lock.holder ? 'kernel' : 'muted'}`} style={{ height: '100%' }}>
          <div className="minitable-title">Khoá hàng products#42</div>
          <div style={{ padding: '3px 10px', fontSize: 14, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {s.redis && !s.lock.holder ? (
              <span style={{ color: 'var(--muted)' }}>Không ai tranh khoá: request không chạm Postgres</span>
            ) : s.lock.holder ? (
              <>
                <b style={{ color: 'var(--c-kernel)' }}>🔒 {s.lock.holder} giữ</b>
                {s.lock.waiters.length > 0 && <span style={{ color: 'var(--c-danger)' }}> · ⏳ chờ: {s.lock.waiters.join(', ')}</span>}
              </>
            ) : (
              <span style={{ color: 'var(--muted)' }}>không ai giữ khoá</span>
            )}
          </div>
        </div>
      </Html>

      {/* redis */}
      <Html x={576} y={336} w={364} h={68}>
        <div className={`minitable tone-${s.redis ? 'dns' : 'muted'}`} style={{ height: '100%', opacity: s.redis ? 1 : 0.6 }}>
          <div className="minitable-title">Redis</div>
          {s.redis ? (
            <div style={{ padding: '2px 10px', fontFamily: 'var(--mono)', fontSize: 12, lineHeight: 1.45 }}>
              <div>
                sale:{42}:stock = <b style={{ color: 'var(--c-dns)' }}>{s.redis.stock}</b> · buyers: {s.redis.buyers}
              </div>
              <div>stream orders: {s.redis.stream} message</div>
            </div>
          ) : (
            <div style={{ padding: '3px 10px', fontSize: 14, color: 'var(--muted)' }}>(cách này không dùng Redis)</div>
          )}
        </div>
      </Html>

      {/* chỉ số */}
      {tiles.map((t, i) => (
        <Html key={i} x={20 + i * 155} y={414} w={147} h={60}>
          <div className={`minitable tone-${t.tone}`} style={{ height: '100%', padding: '3px 10px' }}>
            <div style={{ fontSize: 13, color: 'var(--muted)', whiteSpace: 'nowrap' }}>{t.label}</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: t.tone === 'muted' ? 'var(--text)' : 'var(--tone)', whiteSpace: 'nowrap', lineHeight: 1.2 }}>{t.value}</div>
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
      <h2>Bài toán & con số</h2>
      <p>
        Flash sale 100 tai nghe, mỗi người mua tối đa 1 cái, khoảng 50.000 người bấm "Mua" trong 10 giây đầu. Hạ tầng của một team nhỏ: 3
        instance API sau load balancer, mỗi instance pool 20 connection, một Postgres, một Redis, có thể thêm một hàng đợi đơn giản (Redis
        Stream). Hai yêu cầu cứng: <b>không bán quá 100</b> và <b>mỗi người một cái</b>.
      </p>
      <ul>
        <li>Trung bình 5.000 request/giây, giây đầu tiên có thể 15.000–20.000.</li>
        <li>100 lượt mua thành công, 49.900 lượt "hết hàng". Phần lớn công việc là <b>từ chối cho nhanh</b>.</li>
        <li>Mọi lượt mua thành công đều đụng vào <b>cùng một hàng</b> <code>products#42</code>: một hot row.</li>
      </ul>

      <h2>Vì sao code ngây thơ hỏng</h2>
      <p>
        Code ngây thơ đọc <code>stock</code>, kiểm tra trong app, rồi mới <code>UPDATE</code>. Ba request đọc cùng lúc đều thấy 1, đều qua{' '}
        <code>if</code>, đều trừ: kho âm 2, ba đơn cho một cái. Đây là race condition kiểu <b>check-then-act</b>.
      </p>
      <ul>
        <li>
          Ở READ COMMITTED (mặc định của Postgres), <code>SELECT</code> thường không khoá gì. Bọc trong <code>BEGIN … COMMIT</code> không thay đổi
          điều đó.
        </li>
        <li>
          Mutex/<code>synchronized</code> trong app chỉ có tác dụng trong một tiến trình. Có 3 instance là vô dụng.
        </li>
        <li>
          Nếu code tính <code>newStock</code> trong app rồi <code>SET stock = $1</code>, kho vẫn hiện 0 nhưng có 3 đơn: <b>lost update</b>, còn khó
          phát hiện hơn.
        </li>
        <li>Test một mình trên máy dev luôn đúng. Lỗi chỉ hiện ra khi có nhiều request thật sự song song.</li>
      </ul>

      <h2>Các cách giải</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>Đúng?</th>
            <th>Thông lượng</th>
            <th>Độ phức tạp</th>
            <th>Dùng khi</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>UPDATE … WHERE stock {'>'} 0</code> + UNIQUE
            </td>
            <td>Đúng</td>
            <td>Tốt. Hot row ~500–2.000 lượt mua/s, lượt "hết hàng" rất rẻ</td>
            <td>Thấp: 1 câu SQL</td>
            <td>Mặc định cho hầu hết shop</td>
          </tr>
          <tr>
            <td>
              <code>SELECT … FOR UPDATE</code>
            </td>
            <td>Đúng</td>
            <td>Kém nhất: mọi request xếp hàng qua khoá, kể cả khi đã hết</td>
            <td>Trung bình</td>
            <td>Cần đọc rồi tính nhiều điều kiện trước khi ghi; giữ tx ngắn, có lock_timeout</td>
          </tr>
          <tr>
            <td>Redis Lua + hàng đợi + worker</td>
            <td>DB có CHECK/UNIQUE; reserve + enqueue cùng Lua; worker idempotent</td>
            <td>Rất cao: Redis đỡ hết, Postgres chỉ thấy 100 đơn</td>
            <td>Cao: 2 nguồn sự thật, worker, job đối soát, 202 + polling</td>
            <td>Tải vượt sức một hàng Postgres, hoặc DB phục vụ cả hệ thống</td>
          </tr>
        </tbody>
      </table>
      <p>
        Chi tiết quan trọng của Postgres: khi <code>UPDATE … WHERE stock {'>'} 0</code> phải chờ một hàng đang bị khoá, lúc được chạy tiếp nó{' '}
        <b>đọc lại bản mới nhất và kiểm tra lại WHERE</b>. Vì thế người tới sau nhận 0 dòng thay vì trừ xuống âm. Còn{' '}
        <code>SELECT … FOR UPDATE</code> chỉ khoá những hàng <b>được trả về</b>, nên thêm <code>AND stock {'>'} 0</code> sẽ giúp các request "hết
        hàng" không phải xếp hàng.
      </p>
      <p className="muted">
        Đơn giản hoá trong mô phỏng: số liệu tải đến từ một mô hình tuyến tính (round-trip 0,5 ms, pool 3×20, chờ connection tối đa 2 s), chỉ để
        so sánh tương đối. Thanh toán được bỏ qua: thực tế giữ hàng rồi mới thanh toán, xem bài đặt vé ở dưới.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Kiểm tra "đã mua chưa" bằng SELECT</b> trước khi INSERT: cùng lỗi check-then-act. Dùng <code>UNIQUE (product_id, user_id)</code> và
          bắt mã <code>23505</code>.
        </li>
        <li>
          <b>Trừ kho và tạo đơn ở hai transaction khác nhau</b> (autocommit từng câu): server chết ở giữa là mất suất. Một transaction, hoặc một
          câu CTE.
        </li>
        <li>
          <b>Gọi API thanh toán / gửi email khi đang giữ transaction</b>: khoá hot row bị giữ hàng trăm ms, thông lượng rơi thẳng đứng.
        </li>
        <li>
          <b>Cache số tồn kho rồi quyết định theo cache</b>: cache chỉ để hiển thị "còn ~12 cái", không bao giờ để quyết định bán.
        </li>
        <li>
          <b>Redis chết thì "fallback" thẳng vào DB</b>: 50.000 request dồn vào Postgres, sập cả hai. Trả 503 và để client thử lại có backoff.
        </li>
        <li>
          <b>Dùng DECR rồi mới kiểm tra âm</b> (DECR → nếu {'<'} 0 thì INCR lại): đúng về số lượng nhưng kho Redis nhảy âm, các bảng theo dõi báo
          sai, và dễ quên INCR khi lỗi. Lua kiểm tra trước rồi mới trừ thì gọn hơn.
        </li>
        <li>
          Không có <code>CHECK (stock {'>='} 0)</code>: thêm vào như lưới an toàn cuối cùng. Code sai thì nhận lỗi 23514 thay vì bán vượt âm thầm.
        </li>
      </ul>

      <h2>Kiểm tra bằng tay</h2>
      <p>Tái hiện race bằng hai cửa sổ psql (mỗi cửa sổ là một connection):</p>
      <pre>
        <code>{`-- chuẩn bị
UPDATE products SET stock = 1 WHERE id = 42;

-- Cửa sổ 1                                    -- Cửa sổ 2
BEGIN;
UPDATE products SET stock = stock - 1
 WHERE id = 42 AND stock > 0 RETURNING stock;  -- → 0
                                               BEGIN;
                                               UPDATE products SET stock = stock - 1
                                                WHERE id = 42 AND stock > 0 RETURNING stock;
                                               -- (treo, đang chờ khoá)
COMMIT;
                                               -- → UPDATE 0  (kiểm lại WHERE trên bản mới)

-- Trong lúc cửa sổ 2 đang treo, cửa sổ 3 xem ai chờ ai:
SELECT pid, wait_event_type, wait_event, pg_blocking_pids(pid), left(query, 40)
FROM pg_stat_activity WHERE wait_event_type = 'Lock';`}</code>
      </pre>
      <p>Tạo tải thật bằng k6 (mỗi virtual user là một người mua khác nhau):</p>
      <pre>
        <code>{`// sale.js — chạy: k6 run sale.js
import http from 'k6/http';
export const options = { scenarios: { sale: {
  executor: 'shared-iterations', vus: 300, iterations: 20000, maxDuration: '30s' } } };
export default function () {
  const user = __VU * 100000 + __ITER;
  http.post('http://localhost:8080/products/42/buy', null, { headers: { 'X-User-Id': String(user) } });
}

# Sau khi chạy: kho + số đơn phải bằng 100, không ai có 2 đơn
psql -c "SELECT stock, (SELECT count(*) FROM orders WHERE product_id = 42) AS sold FROM products WHERE id = 42"
psql -c "SELECT user_id, count(*) FROM orders WHERE product_id = 42 GROUP BY 1 HAVING count(*) > 1"

# Bấm đúp: 5 request cùng user một lúc, chỉ 1 được 2xx
seq 5 | xargs -P5 -I{} curl -s -o /dev/null -w "%{http_code}\\n" -X POST \\
  -H "X-User-Id: 7" localhost:8080/products/42/buy

# Cách 3: xem Redis
redis-cli GET sale:{42}:stock
redis-cli ZCARD sale:{42}:buyers
redis-cli XLEN orders
redis-cli XPENDING orders workers      # message đã giao nhưng chưa ACK`}</code>
      </pre>
      <p>
        Để thấy bản ngây thơ bán vượt trên máy dev, thêm <code>sleep 20 ms</code> giữa SELECT và UPDATE: khe hở rộng ra, chỉ cần{' '}
        <code>hey -n 2000 -c 100</code> là thấy kho âm.
      </p>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>Vì sao bọc SELECT + UPDATE trong một transaction ở READ COMMITTED vẫn bán vượt? Đổi sang SERIALIZABLE thì sao?</li>
        <li>
          <code>UPDATE … WHERE stock {'>'} 0</code> chạy song song: chuyện gì xảy ra với request thứ hai khi request đầu commit?
        </li>
        <li>FOR UPDATE và UPDATE có điều kiện khác nhau thế nào về thời gian giữ khoá? Vì sao FOR UPDATE nghẽn sau khi đã hết hàng?</li>
        <li>Một hot row chịu được bao nhiêu lượt ghi/giây? Làm sao tăng (gộp round-trip, chia kho thành nhiều hàng, Redis)?</li>
        <li>Dùng Redis trừ kho trước: những trường hợp nào làm Redis và Postgres lệch nhau? Bạn đối soát thế nào?</li>
        <li>Vì sao worker ghi đơn phải idempotent? Hàng đợi at-least-once nghĩa là gì?</li>
        <li>Người dùng bấm đúp. Chặn ở client, ở API, hay ở DB? Chỗ nào là chốt cuối cùng?</li>
      </ol>

      <h2>Bài tập tự làm</h2>
      <p>Dựng một mini flash sale chạy được trên máy:</p>
      <ol>
        <li>Postgres + Redis bằng docker compose; bảng <code>products</code>, <code>orders</code> như file schema.sql.</li>
        <li>
          API <code>POST /products/:id/buy</code> với 3 phiên bản: <code>?mode=naive</code>, <code>atomic</code>, <code>redis</code>. Chạy 3
          instance sau nginx.
        </li>
        <li>Viết script k6 20.000 user, chạy từng mode, ghi lại: số đơn, số user có 2 đơn, p95/p99, lỗi.</li>
        <li>Thêm worker đọc Redis Stream bằng consumer group, kill worker giữa chừng (kill -9) và chứng minh không có đơn trùng.</li>
        <li>Viết job đối soát: so <code>ZCARD sale:{42}:buyers</code> với <code>count(*)</code> trong orders, reclaim message pending. Chỉ trả suất khi đã huỷ reservation bền và chặn được worker cũ.</li>
        <li>Thêm rate limit 1 request/2 s mỗi user bằng Redis, đo lại.</li>
      </ol>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/database/isolation-levels">Mức cô lập transaction</a> và <a href="/courses/database/mvcc">MVCC</a>: vì sao SELECT
          thường không khoá.
        </li>
        <li>
          <a href="/courses/database/write-skew">Write skew</a>: một dạng check-then-act khác mà UNIQUE không chặn được.
        </li>
        <li>
          <a href="/courses/database/db-deadlock">Deadlock trong DB</a> và <a href="/courses/database/connection-pool">Connection pool</a>: khi
          khoá giữ lâu làm cạn pool.
        </li>
        <li>
          <a href="/courses/scalability-reliability/redis-cache">Redis</a>, <a href="/courses/distributed-systems/message-queue">Message queue</a>,{' '}
          <a href="/courses/scalability-reliability/load-leveling">San tải bằng hàng đợi</a>.
        </li>
        <li>
          <a href="/courses/api-security/rate-limiting">Rate limiting</a> và <a href="/courses/api-security/idempotency-key">Idempotency key</a>.
        </li>
        <li>
          Cùng bộ bài toán thực chiến: <a href="/courses/capstone/ticket-booking">Đặt vé xem phim</a>,{' '}
          <a href="/courses/capstone/voucher-redeem">Mã giảm giá</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'flash-sale',
  section: 'capstone',
  order: 910,
  level: 'Middle',
  title: 'Flash sale: 100 sản phẩm, 50.000 người bấm mua',
  short: 'Chống bán vượt kho khi cả nghìn request cùng trừ một dòng tồn kho',
  summary:
    'Đi từ code ngây thơ bị bán vượt kho tới UPDATE có điều kiện, khoá hàng, Redis DECR/Lua, hàng đợi đơn và chống đặt trùng: đo từng cách bằng số liệu.',
  code: [
    { name: 'order', lang: 'go', source: '', variants: ORDER, caption: 'Code ngây thơ và 3 cách sửa' },
    { name: 'schema.sql', lang: 'sql', source: SQL, caption: 'Bảng, câu SQL của từng cách, câu kiểm tra' },
    { name: 'reserve.lua', lang: 'text', source: LUA, caption: 'Script Lua giữ suất trong Redis (Cách 3)' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Cách sửa',
      type: 'select',
      options: [
        { value: 'atomic', label: 'Cách 1: UPDATE … WHERE stock > 0' },
        { value: 'forupdate', label: 'Cách 2: SELECT … FOR UPDATE' },
        { value: 'redis', label: 'Cách 3: Redis Lua + hàng đợi' },
      ],
    },
    { key: 'users', label: 'Số người bấm mua (trong 10 giây)', type: 'range', min: 10000, max: 50000, step: 10000 },
    { key: 'doubleClick', label: 'Khách bấm đúp (2 request cùng user)', type: 'toggle' },
    { key: 'crash', label: 'Server chết giữa chừng', type: 'toggle', hint: 'api-1 bị kill giữa lúc trừ kho' },
  ],
  defaults: { strategy: 'atomic', users: 50000, doubleClick: true, crash: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Request / API' },
    { tone: 'kernel', label: 'Postgres, khoá hàng' },
    { tone: 'dns', label: 'Redis, 409 từ chối' },
    { tone: 'ok', label: 'Đúng: đơn hợp lệ' },
    { tone: 'danger', label: 'Bán vượt, đơn trùng, lỗi' },
  ],
};

export default lesson;
