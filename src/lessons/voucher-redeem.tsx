import type { CSSProperties } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strategy = 'unique' | 'forupdate' | 'redis';
type Kind = 'naive' | Strategy;

interface Ev {
  id: number;
  t: number;
  lane: number;
  text: string;
  res?: string;
  tone: Tone;
}
interface Usage {
  user: string;
  order: number;
  bad?: boolean;
  gone?: boolean;
}
interface LoadV {
  kind: Kind;
  users: number;
  reqs: number;
  used: number;
  over: number;
  dup: number;
  errors: number;
  p99: number;
  dbq: number;
}
interface S {
  head: string;
  phase: { text: string; tone: Tone };
  panel: 'timeline' | 'load' | 'compare';
  lanes: string[];
  evs: Ev[];
  tick: number;
  used: number;
  pending: { by: string; value: number } | null;
  usedHl: boolean;
  usages: Usage[];
  usageTotal: number;
  dup: number;
  rejected: number;
  replayed: number;
  lock: { holder: string | null; waiters: string[] };
  redis: { used: number; users: number } | null;
  load: LoadV | null;
  caption: string;
  verdict: { text: string; tone: Tone } | null;
}

const QUOTA = 1000;
const DISCOUNT = 50000;
const fmt = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const vnd = (n: number) => `${fmt(n)} ₫`;
const p99Text = (ms: number) => (ms >= 2000 ? '≥ 2 s' : `${ms} ms`);

const KIND_NAME: Record<Kind, string> = {
  naive: 'Ngây thơ: SELECT rồi INSERT',
  unique: 'Cách 1: UNIQUE + UPDATE có điều kiện',
  forupdate: 'Cách 2: khoá hàng voucher',
  redis: 'Cách 3: Redis Lua chặn trước',
};

/** Mô hình tải đơn giản (so sánh tương đối): mỗi người gửi trung bình 1,2 request (bấm đúp, 2 tab, retry). */
function loadStats(kind: Kind, users: number): LoadV {
  const k = users / 8000;
  const reqs = Math.round(users * 1.2);
  const base = { kind, users, reqs, used: QUOTA, over: 0, dup: 0, errors: 0 };
  switch (kind) {
    case 'naive': {
      const over = Math.round(4 + 8 * k);
      return { ...base, used: QUOTA + over, over, dup: Math.round(30 * k), p99: Math.round(30 + 40 * k), dbq: reqs * 4 };
    }
    case 'unique':
      return { ...base, p99: Math.round(25 + 35 * k), dbq: reqs * 3 };
    case 'forupdate': {
      const cap = 600; // lượt giữ khoá / giây trên hàng voucher
      const served = Math.min(reqs, cap * 12);
      const p99 = reqs <= cap * 10 ? Math.round(60 + (900 * reqs) / (cap * 10)) : 2000;
      return { ...base, errors: reqs - served, p99, dbq: served * 4 };
    }
    case 'redis':
      return { ...base, p99: Math.round(5 + 4 * k), dbq: QUOTA * 3 };
  }
}

/* ---------------- Code ---------------- */

const VOUCHER: CodeFile['variants'] = {
  go: {
    file: 'voucher.go',
    source: `// voucher.go: đặt hàng kèm mã TET50 (pgx v5 + go-redis v9)
const voucherID = 7 // TET50: giảm 50.000 ₫, tổng 1.000 lượt, mỗi người 1 lần

// ❌ Code ngây thơ: kiểm tra bằng SELECT rồi mới ghi
func redeemNaive(ctx context.Context, userID int64, cart Cart) (int64, error) { «naive»
	var n, used, quota int
	db.QueryRow(ctx, "SELECT count(*) FROM voucher_usages WHERE user_id = $1 AND voucher_id = $2", userID, voucherID).Scan(&n) «nUser»
	db.QueryRow(ctx, "SELECT used, quota FROM vouchers WHERE id = $1", voucherID).Scan(&used, &quota) «nQuota»
	if n > 0 || used >= quota { «nQuota»
		return 0, ErrVoucherRejected «nQuota»
	}
	orderID := createOrder(ctx, userID, cart, 50000)
	db.Exec(ctx, "INSERT INTO voucher_usages (user_id, voucher_id, order_id) VALUES ($1, $2, $3)", userID, voucherID, orderID) «nInsert»
	db.Exec(ctx, "UPDATE vouchers SET used = used + 1 WHERE id = $1", voucherID) «nIncr»
	return orderID, nil
}

// ✅ Cách 1: ràng buộc trong Postgres làm trọng tài, tất cả trong MỘT transaction
func redeem(ctx context.Context, userID int64, idemKey string, cart Cart) (int64, error) { «uq»
	tx, err := db.Begin(ctx) «uqTx»
	if err != nil {
		return 0, err
	}
	defer tx.Rollback(ctx) // return sớm = huỷ hết: đơn, usage, lượt «uqTx»
	var orderID int64
	err = tx.QueryRow(ctx, \`INSERT INTO orders (user_id, idem_key, total, discount) VALUES ($1, $2, $3, 50000) «uqOrder»
		ON CONFLICT (user_id, idem_key) DO NOTHING RETURNING id\`, userID, idemKey, cart.Total).Scan(&orderID) «uqOrder»
	if errors.Is(err, pgx.ErrNoRows) { «uqReplay»
		return replay(ctx, userID, idemKey) // cùng Idempotency-Key: đây là retry, trả lại đơn cũ «uqReplay»
	}
	tag, err := tx.Exec(ctx, \`INSERT INTO voucher_usages (user_id, voucher_id, order_id) VALUES ($1, $2, $3) «uqUsage»
		ON CONFLICT (user_id, voucher_id) DO NOTHING\`, userID, voucherID, orderID) «uqUsage»
	if err == nil && tag.RowsAffected() == 0 { «uqDup»
		return 0, ErrAlreadyUsed // tab khác / request khác đã dùng mã: 409 «uqDup»
	}
	// đụng hàng "nóng" CUỐI CÙNG để giữ khoá ngắn nhất
	tag, err = tx.Exec(ctx, "UPDATE vouchers SET used = used + 1 WHERE id = $1 AND used < quota", voucherID) «uqQuota»
	if err == nil && tag.RowsAffected() == 0 { «uqOut»
		return 0, ErrVoucherExhausted // hết lượt: rollback xoá luôn đơn + usage vừa chèn «uqOut»
	}
	if err != nil {
		return 0, err
	}
	return orderID, tx.Commit(ctx) «uqCommit»
}

// Có cùng Idempotency-Key → trả lại đơn cũ; không có → request khác đã dùng mã
func replay(ctx context.Context, userID int64, idemKey string) (int64, error) { «replay»
	var id int64
	err := db.QueryRow(ctx, "SELECT id FROM orders WHERE user_id = $1 AND idem_key = $2", userID, idemKey).Scan(&id) «replay»
	if errors.Is(err, pgx.ErrNoRows) { «replay»
		return 0, ErrAlreadyUsed «replay»
	}
	return id, err // 200 + Idempotent-Replayed: true «replay»
}

// ✅ Cách 2: khoá hàng voucher, mọi lượt dùng mã này xếp hàng qua đó
func redeemForUpdate(ctx context.Context, userID int64, idemKey string, cart Cart) (int64, error) { «fu»
	tx, err := db.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback(ctx)
	var used, quota int
	tx.QueryRow(ctx, "SELECT used, quota FROM vouchers WHERE id = $1 FOR UPDATE", voucherID).Scan(&used, &quota) // xếp hàng ở đây «fuLock»
	if used >= quota { «fuQuota»
		return 0, ErrVoucherExhausted «fuQuota»
	}
	var exists bool // an toàn chỉ vì MỌI lượt dùng TET50 đều đi qua khoá ở trên
	tx.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM voucher_usages WHERE user_id = $1 AND voucher_id = $2)", userID, voucherID).Scan(&exists) «fuUser»
	if exists { «fuUser»
		return replay(ctx, userID, idemKey) «fuUser»
	}
	var orderID int64
	tx.QueryRow(ctx, "INSERT INTO orders (user_id, idem_key, total, discount) VALUES ($1, $2, $3, 50000) RETURNING id", userID, idemKey, cart.Total).Scan(&orderID) «fuWrite»
	tx.Exec(ctx, "INSERT INTO voucher_usages (user_id, voucher_id, order_id) VALUES ($1, $2, $3)", userID, voucherID, orderID) «fuWrite»
	tx.Exec(ctx, "UPDATE vouchers SET used = used + 1 WHERE id = $1", voucherID) «fuWrite»
	return orderID, tx.Commit(ctx) // nhả khoá cho người kế tiếp «fuCommit»
}

// ✅ Cách 3: Redis chặn trước bằng Lua, Postgres vẫn là trọng tài
var gate, undo = redis.NewScript(gateLua), redis.NewScript(undoLua) // xem voucher.lua

func redeemRedis(ctx context.Context, userID int64, idemKey string, cart Cart) (int64, error) { «rd»
	keys := []string{"voucher:TET50:used", "voucher:TET50:users"}
	res, err := gate.Run(ctx, rdb, keys, userID, 1000).Int() «rdLua»
	if err != nil {
		return 0, ErrTryLater // Redis lỗi: 503, đừng đoán «rdLua»
	}
	switch res {
	case -1:
		return replay(ctx, userID, idemKey) // đã có trong set: retry hoặc tab khác «rdDup»
	case 0:
		return 0, ErrVoucherExhausted // hết lượt, Postgres không bị chạm «rdOut»
	}
	orderID, err := redeem(ctx, userID, idemKey, cart) // vẫn chạy transaction của Cách 1 «rdDb»
	if err != nil {
		undo.Run(ctx, rdb, keys, userID) // ghi DB hỏng: trả lại lượt trong Redis «rdUndo»
	}
	return orderID, err
}

// ❌ Huỷ đơn ngây thơ: hai câu rời, huỷ 2 lần là trả lượt 2 lần
func cancelNaive(ctx context.Context, orderID int64) { «cnNaive»
	db.Exec(ctx, "UPDATE orders SET status = 'cancelled' WHERE id = $1", orderID) «cnNaive»
	db.Exec(ctx, "UPDATE vouchers SET used = used - 1 WHERE id = $1", voucherID) // không biết đã huỷ chưa «cnDecr»
}

// ✅ Huỷ đơn: đổi trạng thái CÓ ĐIỀU KIỆN + trả lượt, trong MỘT transaction
func cancelOrder(ctx context.Context, orderID int64) error { «cancel»
	tx, err := db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, "UPDATE orders SET status = 'cancelled' WHERE id = $1 AND status = 'placed'", orderID) «cClaim»
	if err != nil || tag.RowsAffected() == 0 { «cClaim»
		return err // đã huỷ rồi: lần huỷ thứ hai không trả lượt nữa «cClaim»
	}
	_, err = tx.Exec(ctx, \`WITH d AS (DELETE FROM voucher_usages WHERE order_id = $1 RETURNING voucher_id) «cRefund»
		UPDATE vouchers v SET used = used - 1 FROM d WHERE v.id = d.voucher_id\`, orderID) «cRefund»
	if err != nil {
		return err
	}
	return tx.Commit(ctx) // trạng thái đơn và số lượt: cùng đổi hoặc cùng không «cCommit»
}
`,
  },
  node: {
    file: 'voucher.ts',
    source: `// voucher.ts: đặt hàng kèm mã TET50 (pg + ioredis)
const VOUCHER_ID = 7; // TET50: giảm 50.000 ₫, tổng 1.000 lượt, mỗi người 1 lần

// ❌ Code ngây thơ: kiểm tra bằng SELECT rồi mới ghi
async function redeemNaive(userId: number, cart: Cart) { «naive»
  const u = await db.query("SELECT count(*)::int AS n FROM voucher_usages WHERE user_id = $1 AND voucher_id = $2", [userId, VOUCHER_ID]); «nUser»
  const v = await db.query("SELECT used, quota FROM vouchers WHERE id = $1", [VOUCHER_ID]); «nQuota»
  if (u.rows[0].n > 0 || v.rows[0].used >= v.rows[0].quota) throw new VoucherRejected(); «nQuota»
  const orderId = await createOrder(userId, cart, 50000);
  await db.query("INSERT INTO voucher_usages (user_id, voucher_id, order_id) VALUES ($1, $2, $3)", [userId, VOUCHER_ID, orderId]); «nInsert»
  await db.query("UPDATE vouchers SET used = used + 1 WHERE id = $1", [VOUCHER_ID]); «nIncr»
  return orderId;
}

// ✅ Cách 1: ràng buộc trong Postgres làm trọng tài, tất cả trong MỘT transaction
async function redeem(userId: number, idemKey: string, cart: Cart): Promise<number> { «uq»
  const c = await db.connect();
  try {
    await c.query("BEGIN"); «uqTx»
    const o = await c.query(\`INSERT INTO orders (user_id, idem_key, total, discount) VALUES ($1, $2, $3, 50000) «uqOrder»
      ON CONFLICT (user_id, idem_key) DO NOTHING RETURNING id\`, [userId, idemKey, cart.total]); «uqOrder»
    if (o.rowCount === 0) { await c.query("ROLLBACK"); return replay(userId, idemKey); } // retry cùng key: trả đơn cũ «uqReplay»
    const u = await c.query(\`INSERT INTO voucher_usages (user_id, voucher_id, order_id) VALUES ($1, $2, $3) «uqUsage»
      ON CONFLICT (user_id, voucher_id) DO NOTHING\`, [userId, VOUCHER_ID, o.rows[0].id]); «uqUsage»
    if (u.rowCount === 0) throw new AlreadyUsed();   // tab khác / request khác đã dùng mã: 409 «uqDup»
    // đụng hàng "nóng" CUỐI CÙNG để giữ khoá ngắn nhất
    const q = await c.query("UPDATE vouchers SET used = used + 1 WHERE id = $1 AND used < quota", [VOUCHER_ID]); «uqQuota»
    if (q.rowCount === 0) throw new VoucherExhausted(); // hết lượt: rollback xoá luôn đơn + usage «uqOut»
    await c.query("COMMIT"); «uqCommit»
    return o.rows[0].id;
  } catch (e) {
    await c.query("ROLLBACK"); // lỗi bất kỳ = huỷ hết: đơn, usage, lượt «uqTx»
    throw e;
  } finally {
    c.release();
  }
}

// Có cùng Idempotency-Key → trả lại đơn cũ; không có → request khác đã dùng mã
async function replay(userId: number, idemKey: string): Promise<number> { «replay»
  const r = await db.query("SELECT id FROM orders WHERE user_id = $1 AND idem_key = $2", [userId, idemKey]); «replay»
  if (r.rowCount === 0) throw new AlreadyUsed(); «replay»
  return r.rows[0].id;                                 // 200 + Idempotent-Replayed: true «replay»
}

// ✅ Cách 2: khoá hàng voucher, mọi lượt dùng mã này xếp hàng qua đó
async function redeemForUpdate(userId: number, idemKey: string, cart: Cart) { «fu»
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const v = await c.query("SELECT used, quota FROM vouchers WHERE id = $1 FOR UPDATE", [VOUCHER_ID]); // xếp hàng ở đây «fuLock»
    if (v.rows[0].used >= v.rows[0].quota) throw new VoucherExhausted(); «fuQuota»
    // an toàn chỉ vì MỌI lượt dùng TET50 đều đi qua khoá ở trên
    const u = await c.query("SELECT 1 FROM voucher_usages WHERE user_id = $1 AND voucher_id = $2", [userId, VOUCHER_ID]); «fuUser»
    if (u.rowCount) { await c.query("ROLLBACK"); return replay(userId, idemKey); } «fuUser»
    const o = await c.query("INSERT INTO orders (user_id, idem_key, total, discount) VALUES ($1, $2, $3, 50000) RETURNING id", [userId, idemKey, cart.total]); «fuWrite»
    await c.query("INSERT INTO voucher_usages (user_id, voucher_id, order_id) VALUES ($1, $2, $3)", [userId, VOUCHER_ID, o.rows[0].id]); «fuWrite»
    await c.query("UPDATE vouchers SET used = used + 1 WHERE id = $1", [VOUCHER_ID]); «fuWrite»
    await c.query("COMMIT");                           // nhả khoá cho người kế tiếp «fuCommit»
    return o.rows[0].id;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

// ✅ Cách 3: Redis chặn trước bằng Lua, Postgres vẫn là trọng tài
redis.defineCommand("voucherGate", { numberOfKeys: 2, lua: GATE_LUA });  // xem voucher.lua
redis.defineCommand("voucherUndo", { numberOfKeys: 2, lua: UNDO_LUA });
async function redeemRedis(userId: number, idemKey: string, cart: Cart) { «rd»
  const keys = ["voucher:TET50:used", "voucher:TET50:users"];
  const res = await (redis as any).voucherGate(...keys, userId, 1000); // Redis lỗi → throw → 503 «rdLua»
  if (res === -1) return replay(userId, idemKey);      // đã có trong set: retry hoặc tab khác «rdDup»
  if (res === 0) throw new VoucherExhausted();         // hết lượt, Postgres không bị chạm «rdOut»
  try {
    return await redeem(userId, idemKey, cart);        // vẫn chạy transaction của Cách 1 «rdDb»
  } catch (e) {
    await (redis as any).voucherUndo(...keys, userId); // ghi DB hỏng: trả lại lượt trong Redis «rdUndo»
    throw e;
  }
}

// ❌ Huỷ đơn ngây thơ: hai câu rời, huỷ 2 lần là trả lượt 2 lần
async function cancelNaive(orderId: number) { «cnNaive»
  await db.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [orderId]); «cnNaive»
  await db.query("UPDATE vouchers SET used = used - 1 WHERE id = $1", [VOUCHER_ID]); // không biết đã huỷ chưa «cnDecr»
}

// ✅ Huỷ đơn: đổi trạng thái CÓ ĐIỀU KIỆN + trả lượt, trong MỘT transaction
async function cancelOrder(orderId: number) { «cancel»
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const r = await c.query("UPDATE orders SET status = 'cancelled' WHERE id = $1 AND status = 'placed'", [orderId]); «cClaim»
    if (r.rowCount === 0) { await c.query("ROLLBACK"); return; } // đã huỷ rồi: không trả lượt lần 2 «cClaim»
    await c.query(\`WITH d AS (DELETE FROM voucher_usages WHERE order_id = $1 RETURNING voucher_id) «cRefund»
      UPDATE vouchers v SET used = used - 1 FROM d WHERE v.id = d.voucher_id\`, [orderId]); «cRefund»
    await c.query("COMMIT");                           // trạng thái đơn và số lượt: cùng đổi hoặc cùng không «cCommit»
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
`,
  },
  java: {
    file: 'VoucherService.java',
    source: `// VoucherService.java: đặt hàng kèm mã TET50 (Spring Boot + JdbcTemplate + Spring Data Redis)
@Service
class VoucherService {
  @Autowired JdbcTemplate jdbc;
  @Autowired StringRedisTemplate redis;
  static final long VOUCHER = 7; // TET50: giảm 50.000 ₫, tổng 1.000 lượt, mỗi người 1 lần

  // ❌ Code ngây thơ: kiểm tra bằng SELECT rồi mới ghi
  long redeemNaive(long userId, Cart cart) { «naive»
    int n = jdbc.queryForObject("SELECT count(*) FROM voucher_usages WHERE user_id = ? AND voucher_id = ?", Integer.class, userId, VOUCHER); «nUser»
    var v = jdbc.queryForMap("SELECT used, quota FROM vouchers WHERE id = ?", VOUCHER); «nQuota»
    if (n > 0 || (int) v.get("used") >= (int) v.get("quota")) throw new VoucherRejectedException(); «nQuota»
    long orderId = createOrder(userId, cart, 50000);
    jdbc.update("INSERT INTO voucher_usages (user_id, voucher_id, order_id) VALUES (?, ?, ?)", userId, VOUCHER, orderId); «nInsert»
    jdbc.update("UPDATE vouchers SET used = used + 1 WHERE id = ?", VOUCHER); «nIncr»
    return orderId;
  }

  // ✅ Cách 1: ràng buộc trong Postgres làm trọng tài, tất cả trong MỘT transaction
  @Transactional // RuntimeException → ROLLBACK cả đơn, usage, lượt «uq,uqTx»
  public long redeem(long userId, String idemKey, Cart cart) {
    List<Long> o = jdbc.queryForList(""" «uqOrder»
        INSERT INTO orders (user_id, idem_key, total, discount) VALUES (?, ?, ?, 50000) «uqOrder»
        ON CONFLICT (user_id, idem_key) DO NOTHING RETURNING id""", Long.class, userId, idemKey, cart.total()); «uqOrder»
    if (o.isEmpty()) return replay(userId, idemKey); // cùng Idempotency-Key: đây là retry, trả lại đơn cũ «uqReplay»
    int u = jdbc.update(""" «uqUsage»
        INSERT INTO voucher_usages (user_id, voucher_id, order_id) VALUES (?, ?, ?) «uqUsage»
        ON CONFLICT (user_id, voucher_id) DO NOTHING""", userId, VOUCHER, o.get(0)); «uqUsage»
    if (u == 0) throw new AlreadyUsedException(); // tab khác / request khác đã dùng mã: 409 «uqDup»
    // đụng hàng "nóng" CUỐI CÙNG để giữ khoá ngắn nhất
    int q = jdbc.update("UPDATE vouchers SET used = used + 1 WHERE id = ? AND used < quota", VOUCHER); «uqQuota»
    if (q == 0) throw new VoucherExhaustedException(); // hết lượt: rollback xoá luôn đơn + usage «uqOut»
    return o.get(0);
  } // COMMIT khi hàm trả về «uqCommit»

  // Có cùng Idempotency-Key → trả lại đơn cũ; không có → request khác đã dùng mã
  long replay(long userId, String idemKey) { «replay»
    List<Long> ids = jdbc.queryForList("SELECT id FROM orders WHERE user_id = ? AND idem_key = ?", Long.class, userId, idemKey); «replay»
    if (ids.isEmpty()) throw new AlreadyUsedException(); «replay»
    return ids.get(0); // 200 + Idempotent-Replayed: true «replay»
  }

  // ✅ Cách 2: khoá hàng voucher, mọi lượt dùng mã này xếp hàng qua đó
  @Transactional «fu»
  public long redeemForUpdate(long userId, String idemKey, Cart cart) {
    var v = jdbc.queryForMap("SELECT used, quota FROM vouchers WHERE id = ? FOR UPDATE", VOUCHER); // xếp hàng ở đây «fuLock»
    if ((int) v.get("used") >= (int) v.get("quota")) throw new VoucherExhaustedException(); «fuQuota»
    // an toàn chỉ vì MỌI lượt dùng TET50 đều đi qua khoá ở trên
    boolean exists = jdbc.queryForObject("SELECT EXISTS (SELECT 1 FROM voucher_usages WHERE user_id = ? AND voucher_id = ?)", «fuUser»
        Boolean.class, userId, VOUCHER); «fuUser»
    if (exists) return replay(userId, idemKey); «fuUser»
    long orderId = jdbc.queryForObject("INSERT INTO orders (user_id, idem_key, total, discount) VALUES (?, ?, ?, 50000) RETURNING id", «fuWrite»
        Long.class, userId, idemKey, cart.total()); «fuWrite»
    jdbc.update("INSERT INTO voucher_usages (user_id, voucher_id, order_id) VALUES (?, ?, ?)", userId, VOUCHER, orderId); «fuWrite»
    jdbc.update("UPDATE vouchers SET used = used + 1 WHERE id = ?", VOUCHER); «fuWrite»
    return orderId;
  } // COMMIT: nhả khoá cho người kế tiếp «fuCommit»

  // ✅ Cách 3: Redis chặn trước bằng Lua, Postgres vẫn là trọng tài
  static final RedisScript<Long> GATE = RedisScript.of(new ClassPathResource("voucher.lua"), Long.class);
  long redeemRedis(long userId, String idemKey, Cart cart) { «rd»
    List<String> keys = List.of("voucher:TET50:used", "voucher:TET50:users");
    Long res = redis.execute(GATE, keys, String.valueOf(userId), "1000"); // Redis lỗi → exception → 503 «rdLua»
    if (res == -1) return replay(userId, idemKey); // đã có trong set: retry hoặc tab khác «rdDup»
    if (res == 0) throw new VoucherExhaustedException(); // hết lượt, Postgres không bị chạm «rdOut»
    try {
      return self.redeem(userId, idemKey, cart); // vẫn chạy transaction của Cách 1 (qua proxy) «rdDb»
    } catch (RuntimeException e) {
      redis.execute(UNDO, keys, String.valueOf(userId)); // ghi DB hỏng: trả lại lượt trong Redis «rdUndo»
      throw e;
    }
  }

  // ❌ Huỷ đơn ngây thơ: hai câu rời, huỷ 2 lần là trả lượt 2 lần
  void cancelNaive(long orderId) { «cnNaive»
    jdbc.update("UPDATE orders SET status = 'cancelled' WHERE id = ?", orderId); «cnNaive»
    jdbc.update("UPDATE vouchers SET used = used - 1 WHERE id = ?", VOUCHER); // không biết đã huỷ chưa «cnDecr»
  }

  // ✅ Huỷ đơn: đổi trạng thái CÓ ĐIỀU KIỆN + trả lượt, trong MỘT transaction
  @Transactional «cancel»
  public void cancelOrder(long orderId) {
    int n = jdbc.update("UPDATE orders SET status = 'cancelled' WHERE id = ? AND status = 'placed'", orderId); «cClaim»
    if (n == 0) return; // đã huỷ rồi: lần huỷ thứ hai không trả lượt nữa «cClaim»
    jdbc.update(""" «cRefund»
        WITH d AS (DELETE FROM voucher_usages WHERE order_id = ? RETURNING voucher_id) «cRefund»
        UPDATE vouchers v SET used = used - 1 FROM d WHERE v.id = d.voucher_id""", orderId); «cRefund»
  } // trạng thái đơn và số lượt: cùng COMMIT hoặc cùng ROLLBACK «cCommit»
}
`,
  },
  csharp: {
    file: 'VoucherService.cs',
    source: `// VoucherService.cs: đặt hàng kèm mã TET50 (Npgsql + Dapper + StackExchange.Redis)
public class VoucherService(NpgsqlDataSource ds, IDatabase redis)
{
    const long Voucher = 7; // TET50: giảm 50.000 ₫, tổng 1.000 lượt, mỗi người 1 lần

    // ❌ Code ngây thơ: kiểm tra bằng SELECT rồi mới ghi
    public async Task<long> RedeemNaive(long userId, Cart cart) { «naive»
        await using var db = await ds.OpenConnectionAsync();
        var n = await db.ExecuteScalarAsync<int>("SELECT count(*) FROM voucher_usages WHERE user_id = @userId AND voucher_id = @Voucher", new { userId, Voucher }); «nUser»
        var v = await db.QuerySingleAsync<(int Used, int Quota)>("SELECT used, quota FROM vouchers WHERE id = @Voucher", new { Voucher }); «nQuota»
        if (n > 0 || v.Used >= v.Quota) throw new VoucherRejectedException(); «nQuota»
        var orderId = await CreateOrder(db, userId, cart, 50000);
        await db.ExecuteAsync("INSERT INTO voucher_usages (user_id, voucher_id, order_id) VALUES (@userId, @Voucher, @orderId)", new { userId, Voucher, orderId }); «nInsert»
        await db.ExecuteAsync("UPDATE vouchers SET used = used + 1 WHERE id = @Voucher", new { Voucher }); «nIncr»
        return orderId;
    }

    // ✅ Cách 1: ràng buộc trong Postgres làm trọng tài, tất cả trong MỘT transaction
    public async Task<long> Redeem(long userId, string idemKey, Cart cart) { «uq»
        await using var db = await ds.OpenConnectionAsync();
        await using var tx = await db.BeginTransactionAsync(); // không Commit = huỷ hết: đơn, usage, lượt «uqTx»
        var orderId = await db.QuerySingleOrDefaultAsync<long?>(""" «uqOrder»
            INSERT INTO orders (user_id, idem_key, total, discount) VALUES (@userId, @idemKey, @Total, 50000) «uqOrder»
            ON CONFLICT (user_id, idem_key) DO NOTHING RETURNING id """, new { userId, idemKey, cart.Total }, tx); «uqOrder»
        if (orderId is null) return await Replay(userId, idemKey); // cùng Idempotency-Key: retry, trả lại đơn cũ «uqReplay»
        var u = await db.ExecuteAsync(""" «uqUsage»
            INSERT INTO voucher_usages (user_id, voucher_id, order_id) VALUES (@userId, @Voucher, @orderId) «uqUsage»
            ON CONFLICT (user_id, voucher_id) DO NOTHING """, new { userId, Voucher, orderId }, tx); «uqUsage»
        if (u == 0) throw new AlreadyUsedException(); // tab khác / request khác đã dùng mã: 409 «uqDup»
        // đụng hàng "nóng" CUỐI CÙNG để giữ khoá ngắn nhất
        var q = await db.ExecuteAsync("UPDATE vouchers SET used = used + 1 WHERE id = @Voucher AND used < quota", new { Voucher }, tx); «uqQuota»
        if (q == 0) throw new VoucherExhaustedException(); // hết lượt: rollback xoá luôn đơn + usage «uqOut»
        await tx.CommitAsync(); «uqCommit»
        return orderId.Value;
    }

    // Có cùng Idempotency-Key → trả lại đơn cũ; không có → request khác đã dùng mã
    async Task<long> Replay(long userId, string idemKey) { «replay»
        await using var db = await ds.OpenConnectionAsync();
        var id = await db.QuerySingleOrDefaultAsync<long?>("SELECT id FROM orders WHERE user_id = @userId AND idem_key = @idemKey", new { userId, idemKey }); «replay»
        return id ?? throw new AlreadyUsedException(); // 200 + Idempotent-Replayed: true «replay»
    }

    // ✅ Cách 2: khoá hàng voucher, mọi lượt dùng mã này xếp hàng qua đó
    public async Task<long> RedeemForUpdate(long userId, string idemKey, Cart cart) { «fu»
        await using var db = await ds.OpenConnectionAsync();
        await using var tx = await db.BeginTransactionAsync();
        var v = await db.QuerySingleAsync<(int Used, int Quota)>("SELECT used, quota FROM vouchers WHERE id = @Voucher FOR UPDATE", new { Voucher }, tx); // xếp hàng ở đây «fuLock»
        if (v.Used >= v.Quota) throw new VoucherExhaustedException(); «fuQuota»
        // an toàn chỉ vì MỌI lượt dùng TET50 đều đi qua khoá ở trên
        var exists = await db.ExecuteScalarAsync<bool>("SELECT EXISTS (SELECT 1 FROM voucher_usages WHERE user_id = @userId AND voucher_id = @Voucher)", new { userId, Voucher }, tx); «fuUser»
        if (exists) return await Replay(userId, idemKey); «fuUser»
        var orderId = await db.ExecuteScalarAsync<long>("INSERT INTO orders (user_id, idem_key, total, discount) VALUES (@userId, @idemKey, @Total, 50000) RETURNING id", new { userId, idemKey, cart.Total }, tx); «fuWrite»
        await db.ExecuteAsync("INSERT INTO voucher_usages (user_id, voucher_id, order_id) VALUES (@userId, @Voucher, @orderId)", new { userId, Voucher, orderId }, tx); «fuWrite»
        await db.ExecuteAsync("UPDATE vouchers SET used = used + 1 WHERE id = @Voucher", new { Voucher }, tx); «fuWrite»
        await tx.CommitAsync(); // nhả khoá cho người kế tiếp «fuCommit»
        return orderId;
    }

    // ✅ Cách 3: Redis chặn trước bằng Lua, Postgres vẫn là trọng tài
    static readonly RedisKey[] Keys = { "voucher:TET50:used", "voucher:TET50:users" };
    public async Task<long> RedeemRedis(long userId, string idemKey, Cart cart) { «rd»
        var res = (long)await redis.ScriptEvaluateAsync(GateLua, Keys, new RedisValue[] { userId, 1000 }); // Redis lỗi → exception → 503 «rdLua»
        if (res == -1) return await Replay(userId, idemKey); // đã có trong set: retry hoặc tab khác «rdDup»
        if (res == 0) throw new VoucherExhaustedException(); // hết lượt, Postgres không bị chạm «rdOut»
        try {
            return await Redeem(userId, idemKey, cart); // vẫn chạy transaction của Cách 1 «rdDb»
        } catch {
            await redis.ScriptEvaluateAsync(UndoLua, Keys, new RedisValue[] { userId }); // ghi DB hỏng: trả lại lượt «rdUndo»
            throw;
        }
    }

    // ❌ Huỷ đơn ngây thơ: hai câu rời, huỷ 2 lần là trả lượt 2 lần
    public async Task CancelNaive(long orderId) { «cnNaive»
        await using var db = await ds.OpenConnectionAsync();
        await db.ExecuteAsync("UPDATE orders SET status = 'cancelled' WHERE id = @orderId", new { orderId }); «cnNaive»
        await db.ExecuteAsync("UPDATE vouchers SET used = used - 1 WHERE id = @Voucher", new { Voucher }); // không biết đã huỷ chưa «cnDecr»
    }

    // ✅ Huỷ đơn: đổi trạng thái CÓ ĐIỀU KIỆN + trả lượt, trong MỘT transaction
    public async Task CancelOrder(long orderId) { «cancel»
        await using var db = await ds.OpenConnectionAsync();
        await using var tx = await db.BeginTransactionAsync();
        var n = await db.ExecuteAsync("UPDATE orders SET status = 'cancelled' WHERE id = @orderId AND status = 'placed'", new { orderId }, tx); «cClaim»
        if (n == 0) return; // đã huỷ rồi: lần huỷ thứ hai không trả lượt nữa «cClaim»
        await db.ExecuteAsync(""" «cRefund»
            WITH d AS (DELETE FROM voucher_usages WHERE order_id = @orderId RETURNING voucher_id) «cRefund»
            UPDATE vouchers v SET used = used - 1 FROM d WHERE v.id = d.voucher_id """, new { orderId }, tx); «cRefund»
        await tx.CommitAsync(); // trạng thái đơn và số lượt: cùng đổi hoặc cùng không «cCommit»
    }
}
`,
  },
  rust: {
    file: 'voucher.rs',
    source: `// voucher.rs: đặt hàng kèm mã TET50 (sqlx + redis-rs)
const VOUCHER: i64 = 7; // TET50: giảm 50.000 ₫, tổng 1.000 lượt, mỗi người 1 lần

// ❌ Code ngây thơ: kiểm tra bằng SELECT rồi mới ghi
async fn redeem_naive(db: &PgPool, user_id: i64, cart: &Cart) -> Result<i64, AppError> { «naive»
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM voucher_usages WHERE user_id = $1 AND voucher_id = $2") «nUser»
        .bind(user_id).bind(VOUCHER).fetch_one(db).await?; «nUser»
    let (used, quota): (i32, i32) = sqlx::query_as("SELECT used, quota FROM vouchers WHERE id = $1") «nQuota»
        .bind(VOUCHER).fetch_one(db).await?; «nQuota»
    if n > 0 || used >= quota { return Err(AppError::VoucherRejected); } «nQuota»
    let order_id = create_order(db, user_id, cart, 50000).await?;
    sqlx::query("INSERT INTO voucher_usages (user_id, voucher_id, order_id) VALUES ($1, $2, $3)") «nInsert»
        .bind(user_id).bind(VOUCHER).bind(order_id).execute(db).await?; «nInsert»
    sqlx::query("UPDATE vouchers SET used = used + 1 WHERE id = $1").bind(VOUCHER).execute(db).await?; «nIncr»
    Ok(order_id)
}

// ✅ Cách 1: ràng buộc trong Postgres làm trọng tài, tất cả trong MỘT transaction
async fn redeem(db: &PgPool, user_id: i64, idem_key: &str, cart: &Cart) -> Result<i64, AppError> { «uq»
    let mut tx = db.begin().await?; // return sớm / lỗi → drop → ROLLBACK cả đơn, usage, lượt «uqTx»
    let order_id: Option<i64> = sqlx::query_scalar( «uqOrder»
        "INSERT INTO orders (user_id, idem_key, total, discount) VALUES ($1, $2, $3, 50000) \\ «uqOrder»
         ON CONFLICT (user_id, idem_key) DO NOTHING RETURNING id") «uqOrder»
        .bind(user_id).bind(idem_key).bind(cart.total).fetch_optional(&mut *tx).await?; «uqOrder»
    let Some(order_id) = order_id else { return replay(db, user_id, idem_key).await }; // retry cùng key: đơn cũ «uqReplay»
    let u = sqlx::query("INSERT INTO voucher_usages (user_id, voucher_id, order_id) VALUES ($1, $2, $3) \\ «uqUsage»
         ON CONFLICT (user_id, voucher_id) DO NOTHING") «uqUsage»
        .bind(user_id).bind(VOUCHER).bind(order_id).execute(&mut *tx).await?; «uqUsage»
    if u.rows_affected() == 0 { return Err(AppError::AlreadyUsed); } // tab khác đã dùng mã: 409 «uqDup»
    // đụng hàng "nóng" CUỐI CÙNG để giữ khoá ngắn nhất
    let q = sqlx::query("UPDATE vouchers SET used = used + 1 WHERE id = $1 AND used < quota") «uqQuota»
        .bind(VOUCHER).execute(&mut *tx).await?; «uqQuota»
    if q.rows_affected() == 0 { return Err(AppError::VoucherExhausted); } // hết lượt: rollback đơn + usage «uqOut»
    tx.commit().await?; «uqCommit»
    Ok(order_id)
}

// Có cùng Idempotency-Key → trả lại đơn cũ; không có → request khác đã dùng mã
async fn replay(db: &PgPool, user_id: i64, idem_key: &str) -> Result<i64, AppError> { «replay»
    sqlx::query_scalar("SELECT id FROM orders WHERE user_id = $1 AND idem_key = $2") «replay»
        .bind(user_id).bind(idem_key).fetch_optional(db).await? «replay»
        .ok_or(AppError::AlreadyUsed) // có → 200 + Idempotent-Replayed: true «replay»
}

// ✅ Cách 2: khoá hàng voucher, mọi lượt dùng mã này xếp hàng qua đó
async fn redeem_for_update(db: &PgPool, user_id: i64, idem_key: &str, cart: &Cart) -> Result<i64, AppError> { «fu»
    let mut tx = db.begin().await?;
    let (used, quota): (i32, i32) = sqlx::query_as("SELECT used, quota FROM vouchers WHERE id = $1 FOR UPDATE") // xếp hàng «fuLock»
        .bind(VOUCHER).fetch_one(&mut *tx).await?; «fuLock»
    if used >= quota { return Err(AppError::VoucherExhausted); } «fuQuota»
    // an toàn chỉ vì MỌI lượt dùng TET50 đều đi qua khoá ở trên
    let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM voucher_usages WHERE user_id = $1 AND voucher_id = $2)") «fuUser»
        .bind(user_id).bind(VOUCHER).fetch_one(&mut *tx).await?; «fuUser»
    if exists { return replay(db, user_id, idem_key).await; } «fuUser»
    let order_id: i64 = sqlx::query_scalar("INSERT INTO orders (user_id, idem_key, total, discount) VALUES ($1, $2, $3, 50000) RETURNING id") «fuWrite»
        .bind(user_id).bind(idem_key).bind(cart.total).fetch_one(&mut *tx).await?; «fuWrite»
    sqlx::query("INSERT INTO voucher_usages (user_id, voucher_id, order_id) VALUES ($1, $2, $3)") «fuWrite»
        .bind(user_id).bind(VOUCHER).bind(order_id).execute(&mut *tx).await?; «fuWrite»
    sqlx::query("UPDATE vouchers SET used = used + 1 WHERE id = $1").bind(VOUCHER).execute(&mut *tx).await?; «fuWrite»
    tx.commit().await?; // nhả khoá cho người kế tiếp «fuCommit»
    Ok(order_id)
}

// ✅ Cách 3: Redis chặn trước bằng Lua, Postgres vẫn là trọng tài
async fn redeem_redis(st: &App, user_id: i64, idem_key: &str, cart: &Cart) -> Result<i64, AppError> { «rd»
    let res: i64 = GATE.key("voucher:TET50:used").key("voucher:TET50:users") «rdLua»
        .arg(user_id).arg(1000).invoke_async(&mut st.redis.clone()).await?; // Redis lỗi → 503 «rdLua»
    match res {
        -1 => return replay(&st.db, user_id, idem_key).await, // đã có trong set: retry hoặc tab khác «rdDup»
        0 => return Err(AppError::VoucherExhausted),          // hết lượt, Postgres không bị chạm «rdOut»
        _ => {}
    }
    let r = redeem(&st.db, user_id, idem_key, cart).await; // vẫn chạy transaction của Cách 1 «rdDb»
    if r.is_err() { // ghi DB hỏng: trả lại lượt trong Redis «rdUndo»
        let _: i64 = UNDO.key("voucher:TET50:used").key("voucher:TET50:users").arg(user_id).invoke_async(&mut st.redis.clone()).await?; «rdUndo»
    }
    r
}

// ❌ Huỷ đơn ngây thơ: hai câu rời, huỷ 2 lần là trả lượt 2 lần
async fn cancel_naive(db: &PgPool, order_id: i64) -> sqlx::Result<()> { «cnNaive»
    sqlx::query("UPDATE orders SET status = 'cancelled' WHERE id = $1").bind(order_id).execute(db).await?; «cnNaive»
    sqlx::query("UPDATE vouchers SET used = used - 1 WHERE id = $1").bind(VOUCHER).execute(db).await?; // không biết đã huỷ chưa «cnDecr»
    Ok(())
}

// ✅ Huỷ đơn: đổi trạng thái CÓ ĐIỀU KIỆN + trả lượt, trong MỘT transaction
async fn cancel_order(db: &PgPool, order_id: i64) -> sqlx::Result<()> { «cancel»
    let mut tx = db.begin().await?;
    let n = sqlx::query("UPDATE orders SET status = 'cancelled' WHERE id = $1 AND status = 'placed'") «cClaim»
        .bind(order_id).execute(&mut *tx).await?; «cClaim»
    if n.rows_affected() == 0 { return Ok(()); } // đã huỷ rồi: lần huỷ thứ hai không trả lượt nữa «cClaim»
    sqlx::query("WITH d AS (DELETE FROM voucher_usages WHERE order_id = $1 RETURNING voucher_id) \\ «cRefund»
        UPDATE vouchers v SET used = used - 1 FROM d WHERE v.id = d.voucher_id") «cRefund»
        .bind(order_id).execute(&mut *tx).await?; «cRefund»
    tx.commit().await // trạng thái đơn và số lượt: cùng đổi hoặc cùng không «cCommit»
}
`,
  },
};

const LUA = `-- voucher.lua: cổng chặn trước trong Redis (Redis chạy cả script như MỘT lệnh)
-- KEYS[1] = voucher:TET50:used   (string: số lượt đã phát)
-- KEYS[2] = voucher:TET50:users  (SET: ai đã dùng / đang dùng)
-- ARGV[1] = user_id              ARGV[2] = quota (1000)
if redis.call('SISMEMBER', KEYS[2], ARGV[1]) == 1 then
  return -1                                  -- user đã dùng (hoặc đang dùng) mã
end
local used = tonumber(redis.call('GET', KEYS[1]) or '0')
if used >= tonumber(ARGV[2]) then
  return 0                                   -- hết lượt
end
redis.call('INCR', KEYS[1])
redis.call('SADD', KEYS[2], ARGV[1])
return 1                                     -- qua cổng: giờ mới chạm Postgres

-- undo.lua: gọi khi ghi Postgres thất bại, hoặc sau khi huỷ đơn thành công
-- if redis.call('SREM', KEYS[2], ARGV[1]) == 1 then redis.call('DECR', KEYS[1]) end
-- Đối soát mỗi 5 phút: GET voucher:TET50:used phải = SELECT used FROM vouchers
`;

const SQL = `-- schema.sql (PostgreSQL 16, READ COMMITTED)
CREATE TABLE vouchers (
  id       bigint PRIMARY KEY,
  code     text   NOT NULL UNIQUE,              -- 'TET50'
  discount int    NOT NULL,                     -- 50000
  quota    int    NOT NULL,                     -- 1000 lượt
  used     int    NOT NULL DEFAULT 0
);
CREATE TABLE orders (
  id       bigserial PRIMARY KEY,
  user_id  bigint NOT NULL,
  idem_key text   NOT NULL,                     -- Idempotency-Key của lần bấm "Đặt hàng"
  total    int    NOT NULL,
  discount int    NOT NULL DEFAULT 0,
  status   text   NOT NULL DEFAULT 'placed',    -- placed | cancelled
  UNIQUE (user_id, idem_key)
);
CREATE TABLE voucher_usages (
  user_id    bigint NOT NULL,
  voucher_id bigint NOT NULL REFERENCES vouchers (id),
  order_id   bigint NOT NULL REFERENCES orders (id),
  used_at    timestamptz NOT NULL DEFAULT now()
);

-- ❌ Ngây thơ: kiểm tra bằng SELECT, ghi bằng 2 câu rời
SELECT count(*) FROM voucher_usages WHERE user_id = 501 AND voucher_id = 7;
SELECT used, quota FROM vouchers WHERE id = 7;
INSERT INTO voucher_usages (user_id, voucher_id, order_id) VALUES (501, 7, 9001);
UPDATE vouchers SET used = used + 1 WHERE id = 7;

-- ✅ Mỗi người một lần: ràng buộc, không phải SELECT
ALTER TABLE voucher_usages ADD CONSTRAINT one_use_per_user UNIQUE (user_id, voucher_id);
-- ✅ Lưới an toàn cuối cho tổng lượt (vi phạm → lỗi 23514)
ALTER TABLE vouchers ADD CONSTRAINT used_within_quota CHECK (used BETWEEN 0 AND quota);

-- ✅ Cách 1: ba câu trong MỘT transaction
BEGIN;
INSERT INTO orders (user_id, idem_key, total, discount)
VALUES (501, 'k-7f3a', 350000, 50000)
ON CONFLICT (user_id, idem_key) DO NOTHING RETURNING id;            -- 0 dòng = retry
INSERT INTO voucher_usages (user_id, voucher_id, order_id)
VALUES (501, 7, 9001)
ON CONFLICT (user_id, voucher_id) DO NOTHING;                       -- 0 dòng = đã dùng
UPDATE vouchers SET used = used + 1 WHERE id = 7 AND used < quota;  -- 0 dòng = hết lượt
COMMIT;

-- ✅ Cách 2: khoá hàng voucher trước, rồi mới kiểm tra
SELECT used, quota FROM vouchers WHERE id = 7 FOR UPDATE;

-- ✅ Huỷ đơn: trả lượt trong cùng transaction, và chỉ một lần
BEGIN;
UPDATE orders SET status = 'cancelled' WHERE id = 9001 AND status = 'placed'; -- 0 dòng = đã huỷ
WITH d AS (DELETE FROM voucher_usages WHERE order_id = 9001 RETURNING voucher_id)
UPDATE vouchers v SET used = used - 1 FROM d WHERE v.id = d.voucher_id;
COMMIT;

-- Kiểm tra sau chiến dịch: hai số phải bằng nhau, và không ai dùng 2 lần
SELECT v.used, (SELECT count(*) FROM voucher_usages u WHERE u.voucher_id = v.id) AS rows
FROM vouchers v WHERE v.id = 7;
SELECT user_id, count(*) FROM voucher_usages WHERE voucher_id = 7
GROUP BY user_id HAVING count(*) > 1;
`;

const lineOf = (src: string, needle: string) => src.split('\n').findIndex((l) => l.includes(needle)) + 1;
const Q = (needle: string, end?: string) => `schema.sql:${lineOf(SQL, needle)}${end ? `-${lineOf(SQL, end)}` : ''}`;
const LU = (needle: string, end?: string) => `voucher.lua:${lineOf(LUA, needle)}${end ? `-${lineOf(LUA, end)}` : ''}`;

/* ---------------- Kịch bản ---------------- */

const LANES_TABS = ['Tab 1 · user An · api-1', 'Tab 2 · user An · api-2', '(không ai)'];
const LANES_LAST = ['R1 · user Bình · api-1', 'R2 · user Chi · api-2', 'R3 · user Dũng · api-3'];

function build(inputs: Record<string, unknown>) {
  const strategy: Strategy = inputs.strategy === 'forupdate' || inputs.strategy === 'redis' ? inputs.strategy : 'unique';
  const users = Math.min(10000, Math.max(2000, Number(inputs.users) || 8000));
  const retry = inputs.retry !== false;
  const cancel = inputs.cancel !== false;
  const U = fmt(users);

  const r = recorder<S>({
    head: 'Mã TET50 · giảm 50.000 ₫ · 1.000 lượt',
    phase: { text: 'Bài toán', tone: 'dns' },
    panel: 'load',
    lanes: LANES_TABS,
    evs: [],
    tick: 0,
    used: 0,
    pending: null,
    usedHl: false,
    usages: [],
    usageTotal: 0,
    dup: 0,
    rejected: 0,
    replayed: 0,
    lock: { holder: null, waiters: [] },
    redis: null,
    load: { ...loadStats('unique', users), reqs: 0, used: 0, p99: 0, dbq: 0 },
    caption: `${U} người bấm "Áp dụng" trong 10 giây sau push`,
    verdict: null,
  });
  const s = r.state;
  let eid = 0;
  const ev = (lane: number, text: string, res: string | undefined, tone: Tone, same = false) => {
    if (!same) s.tick++;
    s.evs.push({ id: eid++, t: s.tick, lane, text, res, tone });
  };
  const reset = (used: number, lanes: string[]) => {
    s.panel = 'timeline';
    s.evs = [];
    s.tick = 0;
    s.used = used;
    s.pending = null;
    s.usedHl = false;
    s.usages = [];
    s.usageTotal = used;
    s.dup = 0;
    s.rejected = 0;
    s.replayed = 0;
    s.lock = { holder: null, waiters: [] };
    s.lanes = lanes;
    s.load = null;
    s.verdict = null;
    if (strategy === 'redis' && s.redis) s.redis = { used, users: used };
  };
  const use = (user: string, order: number, bad = false) => {
    s.usageTotal++;
    s.usages.push({ user, order, bad });
  };
  const showLoad = (L: LoadV, panel: 'load' | 'compare' = 'load') => {
    s.panel = panel;
    s.load = L;
    s.used = L.used;
    s.usageTotal = L.used;
    s.pending = null;
    s.usages = [
      { user: 'U' + (L.used - 1), order: 9000 + L.used - 1, bad: L.used - 1 > QUOTA },
      { user: 'U' + L.used, order: 9000 + L.used, bad: L.used > QUOTA },
    ];
    s.lock = { holder: null, waiters: [] };
    s.redis = L.kind === 'redis' ? { used: QUOTA, users: QUOTA } : null;
  };

  /* ======== 1. Bài toán ======== */
  r.step({
    title: 'Bài toán: mã TET50, mỗi người một lần, tổng 1.000 lượt',
    note: (
      <>
        <p>
          Marketing tạo mã <b>TET50</b>: giảm <b>50.000 ₫</b>, <b>mỗi tài khoản dùng một lần</b>, toàn chiến dịch <b>tối đa 1.000 lượt</b> (ngân
          sách 50 triệu). 20:00 gửi push cho 200.000 người; khoảng <b>{U} người</b> bấm "Áp dụng mã" trong 10 giây đầu.
        </p>
        <p>
          Người dùng thật không bấm một lần: họ <b>bấm đúp</b>, mở <b>hai tab</b> (web + app), app tự <b>gửi lại khi timeout</b>. Trung bình mỗi
          người tạo ~1,2 request. Hạ tầng: 3 instance API, Postgres, Redis.
        </p>
        <p>Hai luật nghe rất đơn giản, và cả hai đều sẽ bị phá bởi cùng một kiểu code.</p>
      </>
    ),
    code: Q('CREATE TABLE vouchers', 'used_at'),
    log: log.app(`voucher TET50: quota 1000, 1/user, ${U} users / 10 s`),
  });

  r.step(
    {
      title: 'Code ngây thơ: hai câu SELECT để kiểm tra, rồi ghi',
      note: (
        <>
          <p>
            Bản đầu tiên rất tự nhiên: đếm xem user đã dùng mã chưa, đọc <code>used</code> và <code>quota</code>, nếu ổn thì chèn{' '}
            <code>voucher_usages</code> và tăng <code>used</code>.
          </p>
          <p>
            Cả hai luật được kiểm tra bằng <b>SELECT</b>, tức là bằng dữ liệu <b>đọc trước khi ghi</b>. Hai request chạy song song sẽ cùng đọc thấy
            "chưa dùng, còn lượt". Ta xem hai cảnh: <b>một người mở hai tab</b>, và <b>ba người tranh lượt cuối cùng</b>.
          </p>
        </>
      ),
      code: 'voucher:@naive',
      log: log.app('redeemNaive(): SELECT count → SELECT used → INSERT → UPDATE'),
    },
    (s) => {
      s.phase = { text: 'Code ngây thơ', tone: 'danger' };
      s.head = `Voucher · ${KIND_NAME.naive}`;
      reset(412, LANES_TABS);
      s.caption = '20:00:03 · đã dùng 412/1000';
    },
  );

  r.step(
    {
      title: 'Cảnh 1: An bấm "Đặt hàng" ở hai tab cùng lúc',
      note: (
        <>
          <p>
            An mở giỏ hàng trên cả laptop và điện thoại, áp mã TET50 ở cả hai, rồi bấm "Đặt hàng" gần như cùng lúc (hoặc bấm đúp một nút). Hai
            request tới api-1 và api-2.
          </p>
          <p>Cả hai cùng đếm: An chưa có dòng nào trong voucher_usages → 0. Cả hai cùng thấy used 412 {'<'} 1000.</p>
        </>
      ),
      code: 'voucher:@nUser,@nQuota',
      log: [log.app('Tab1: count usage(An) → 0; used 412'), log.app('Tab2: count usage(An) → 0; used 412')],
    },
    (s) => {
      ev(0, 'SELECT count(*)', '→ 0 chưa dùng ✓', 'kernel');
      ev(1, 'SELECT count(*)', '→ 0 chưa dùng ✓', 'kernel', true);
      ev(0, 'SELECT used, quota', '→ 412 < 1000 ✓', 'kernel');
      ev(1, 'SELECT used, quota', '→ 412 < 1000 ✓', 'kernel', true);
    },
  );

  r.step(
    {
      title: 'Cả hai tab ghi: An dùng mã hai lần',
      note: (
        <>
          <p>
            Tab 1 chèn usage cho đơn #5001, tăng used lên 413. Tab 2 chèn usage cho đơn #5002, used 414. Không có ràng buộc nào ngăn hai dòng{' '}
            <code>(An, TET50)</code>. An được giảm 100.000 ₫ thay vì 50.000 ₫.
          </p>
          <p className="muted">
            Với một người dùng bình thường đây là "may mắn". Với kẻ săn mã, đây là lỗ hổng: script gửi 20 request song song là dùng mã 20 lần.
          </p>
        </>
      ),
      code: 'voucher:@nInsert,@nIncr',
      log: [log.app('Tab1: INSERT usage (An, #5001); used → 413'), log.warn('Tab2: INSERT usage (An, #5002); used → 414 (dùng 2 lần)')],
    },
    (s) => {
      ev(0, 'INSERT usage', '✓ đơn #5001', 'ok');
      ev(1, 'INSERT usage', 'đơn #5002 ✗ lần 2', 'danger');
      ev(0, 'UPDATE used+1', '→ 413', 'kernel');
      ev(1, 'UPDATE used+1', '→ 414', 'kernel');
      s.usageTotal = 412;
      use('An', 5001);
      use('An', 5002, true);
      s.used = 414;
      s.usedHl = true;
      s.dup = 1;
      s.verdict = { text: 'An dùng mã 2 lần ✗', tone: 'danger' };
    },
  );

  r.step(
    {
      title: 'Cảnh 2: used = 999, ba người tranh lượt cuối',
      note: (
        <p>
          Tua tới 20:00:08. Đã dùng 999/1000. Bình, Chi, Dũng (ba người khác nhau, ba instance) bấm "Đặt hàng" cùng lúc. Cả ba đều chưa từng dùng
          mã, và cả ba đều đọc thấy <b>used = 999 {'<'} 1000</b>.
        </p>
      ),
      code: 'voucher:@nUser,@nQuota',
      log: [log.app('R1, R2, R3: count → 0'), log.app('R1, R2, R3: used 999 < 1000 → OK')],
    },
    (s) => {
      reset(999, LANES_LAST);
      s.caption = '20:00:08 · đã dùng 999/1000';
      ev(0, 'SELECT count, used', '→ 0 · 999 ✓', 'kernel');
      ev(1, 'SELECT count, used', '→ 0 · 999 ✓', 'kernel', true);
      ev(2, 'SELECT count, used', '→ 0 · 999 ✓', 'kernel', true);
    },
  );

  r.step(
    {
      title: 'used = 1.002: vượt ngân sách 2 lượt',
      note: (
        <>
          <p>
            Cả ba cùng ghi. used đi 999 → 1000 → 1001 → <b>1002</b>. Câu <code>UPDATE … SET used = used + 1</code> tự nó là nguyên tử (không mất
            lượt đếm nào), nhưng nó <b>không kiểm tra quota</b>. Quota đã được kiểm tra trước đó, bằng một con số cũ.
          </p>
          <p>Ngân sách vượt 100.000 ₫. Nhân với vài trăm mã mỗi tháng, đội tài chính sẽ hỏi.</p>
        </>
      ),
      code: 'voucher:@nInsert,@nIncr',
      log: [log.app('R1: used → 1000'), log.warn('R2: used → 1001 (vượt)'), log.warn('R3: used → 1002 (vượt)')],
    },
    (s) => {
      ev(0, 'INSERT · used+1', '✓ → 1000', 'ok');
      ev(1, 'INSERT · used+1', '→ 1001 ✗', 'danger');
      ev(2, 'INSERT · used+1', '→ 1002 ✗', 'danger');
      use('Bình', 6001);
      use('Chi', 6002, true);
      use('Dũng', 6003, true);
      s.used = 1002;
      s.usedHl = true;
      s.verdict = { text: 'vượt quota 2 lượt ✗', tone: 'danger' };
    },
  );

  const nv = loadStats('naive', users);
  r.step(
    {
      title: `Cả chiến dịch: ${nv.used} lượt, ${nv.dup} người dùng 2 lần`,
      note: (
        <>
          <p>
            Mô phỏng {U} người (≈ {fmt(nv.reqs)} request): used kết thúc ở <b>{fmt(nv.used)}</b>, vượt <b>{nv.over} lượt</b>, và{' '}
            <b>{nv.dup} người</b> dùng mã hai lần, chiếm mất lượt của người khác. Không có lỗi nào trong log: mọi request đều trả 200.
          </p>
          <p>
            Đó là điều đáng sợ nhất của race condition: hệ thống <b>trông khoẻ mạnh</b>, chỉ có số liệu là sai, và người phát hiện thường là kế
            toán, không phải bạn.
          </p>
          <p className="muted">Số liệu từ mô hình đơn giản, để so sánh các cách với nhau.</p>
        </>
      ),
      code: 'voucher:@naive',
      log: log.warn(`naive: used ${nv.used}/1000, ${nv.dup} users × 2`),
    },
    (s) => {
      showLoad(nv);
      s.caption = `${U} người, code ngây thơ`;
      s.verdict = { text: `vượt ${nv.over} · ${nv.dup} người ×2 ✗`, tone: 'danger' };
    },
  );

  r.step(
    {
      title: 'Vì sao: check-then-act, hai lần',
      note: (
        <>
          <p>Cả hai luật đều bị phá theo cùng một cách:</p>
          <ul>
            <li>
              "Mỗi người một lần" kiểm tra bằng <code>SELECT count(*)</code> → hai request cùng thấy 0.
            </li>
            <li>
              "Tổng 1.000 lượt" kiểm tra bằng <code>SELECT used</code> → ba request cùng thấy 999.
            </li>
          </ul>
          <p>
            Sửa đúng nghĩa là: <b>biến điều kiện thành một phần của câu ghi</b>, để Postgres kiểm tra và ghi trong cùng một thao tác. "Mỗi người một
            lần" là việc của <b>UNIQUE</b>. "Tổng 1.000 lượt" là việc của <b>UPDATE … WHERE used {'<'} quota</b>. Và mọi thứ của một lần đặt hàng
            phải nằm trong <b>một transaction</b>.
          </p>
          <p>
            Bạn đang xem: <b>{KIND_NAME[strategy]}</b>.
          </p>
        </>
      ),
      code: Q('Mỗi người một lần', 'used_within_quota'),
      log: log.app('fix: UNIQUE (user_id, voucher_id) + UPDATE … WHERE used < quota'),
    },
    (s) => {
      s.caption = 'Điều kiện phải nằm trong câu ghi, không nằm trong SELECT';
      s.verdict = null;
    },
  );

  /* ======== 2. Cách sửa ======== */
  if (strategy === 'unique') {
    r.step(
      {
        title: 'Cách 1: UNIQUE + UPDATE có điều kiện, trong một transaction',
        note: (
          <>
            <p>Một lần "Đặt hàng" = một transaction gồm ba câu, mỗi câu tự kiểm tra một luật:</p>
            <ol>
              <li>
                <code>INSERT orders … ON CONFLICT (user_id, idem_key) DO NOTHING</code>: chống <b>retry</b> (xem phần sau).
              </li>
              <li>
                <code>INSERT voucher_usages … ON CONFLICT (user_id, voucher_id) DO NOTHING</code>: 0 dòng nghĩa là <b>đã dùng rồi</b>.
              </li>
              <li>
                <code>UPDATE vouchers SET used = used + 1 WHERE id = 7 AND used {'<'} quota</code>: 0 dòng nghĩa là <b>hết lượt</b>.
              </li>
            </ol>
            <p>
              Câu nào trả 0 dòng thì <b>ROLLBACK</b>: đơn và usage vừa chèn biến mất theo. Câu chạm hàng "nóng" (vouchers) để <b>cuối cùng</b>, ngay
              trước COMMIT, để khoá trên hàng đó được giữ ngắn nhất.
            </p>
          </>
        ),
        code: 'voucher:@uq,@uqOrder,@uqUsage,@uqQuota',
        log: log.app('BEGIN; INSERT orders; INSERT usage ON CONFLICT; UPDATE … used < quota; COMMIT'),
      },
      (s) => {
        s.phase = { text: 'Cách 1', tone: 'ok' };
        s.head = `Voucher · ${KIND_NAME.unique}`;
        reset(412, LANES_TABS);
        s.caption = 'Chạy lại cảnh 1: An, hai tab, used 412';
      },
    );

    r.step(
      {
        title: 'Hai tab: tab 2 phải chờ ở UNIQUE, rồi nhận 0 dòng',
        note: (
          <>
            <p>
              Tab 1 chèn usage <code>(An, TET50)</code>. Tab 2 chèn cùng khoá. Vì dòng của Tab 1 <b>chưa commit</b>, Postgres chưa biết nó có tồn
              tại thật không, nên bắt Tab 2 <b>chờ</b> Tab 1 kết thúc.
            </p>
            <p>
              Tab 1 tăng used (413) rồi COMMIT. Lúc đó Tab 2 mới biết dòng đã tồn tại → <code>DO NOTHING</code> → 0 dòng → ROLLBACK (đơn #5002 biến
              mất) → 409 "Bạn đã dùng mã này". Nếu Tab 1 bị rollback (vd hết lượt), Tab 2 sẽ chèn được: không ai mất cơ hội oan.
            </p>
          </>
        ),
        code: 'voucher:@uqUsage,@uqDup',
        log: [log.os('Tab2: INSERT usage waiting for Tab1'), log.ok('Tab1: COMMIT (used 413)'), log.app('Tab2: ON CONFLICT DO NOTHING → 0 rows → 409')],
      },
      (s) => {
        ev(0, 'INSERT order · usage', '✓ #5001, (An, TET50)', 'ok');
        ev(1, 'INSERT order · usage', '⏳ chờ Tab 1 (UNIQUE)', 'muted');
        ev(0, 'UPDATE … < quota', '→ 413 · COMMIT', 'ok');
        ev(1, 'ON CONFLICT', '0 dòng → ROLLBACK', 'dns');
        ev(1, '409 đã dùng mã', 'đơn #5002 bị huỷ', 'dns', true);
        s.usageTotal = 412;
        use('An', 5001);
        s.used = 413;
        s.usedHl = true;
        s.rejected = 1;
        s.verdict = { text: 'An dùng 1 lần ✓', tone: 'ok' };
      },
    );

    r.step(
      {
        title: 'Lượt cuối: R1 giữ khoá hàng vouchers, R2 và R3 chờ',
        note: (
          <>
            <p>
              Cảnh 2, used = 999. Ba người qua được bước usage (họ khác nhau, không đụng UNIQUE). Tới câu cuối: R1 chạy{' '}
              <code>UPDATE … WHERE used {'<'} quota</code> → 999 {'<'} 1000 → used = 1000 (chưa commit), <b>khoá hàng vouchers#7</b>. R2, R3 chạy
              cùng câu → phải chờ.
            </p>
          </>
        ),
        code: 'voucher:@uqQuota',
        log: [log.app('R1: UPDATE … used < quota → 1 row (1000, chưa commit)'), log.os('R2, R3: waiting for lock on vouchers(7)')],
      },
      (s) => {
        reset(999, LANES_LAST);
        s.caption = 'Chạy lại cảnh 2: used 999, ba người';
        ev(0, 'INSERT order · usage', '✓ #6001', 'kernel');
        ev(1, 'INSERT order · usage', '✓ #6002 (chưa commit)', 'kernel', true);
        ev(2, 'INSERT order · usage', '✓ #6003 (chưa commit)', 'kernel', true);
        ev(0, 'UPDATE … < quota', '→ 1000, 🔒 vouchers#7', 'kernel');
        ev(1, 'UPDATE … < quota', '⏳ chờ khoá R1', 'muted');
        ev(2, 'UPDATE … < quota', '⏳ chờ khoá R1', 'muted', true);
        s.pending = { by: 'R1', value: 1000 };
        s.lock = { holder: 'R1', waiters: ['R2', 'R3'] };
      },
    );

    r.step(
      {
        title: 'R1 COMMIT; R2, R3 kiểm lại WHERE → 0 dòng → ROLLBACK',
        note: (
          <>
            <p>
              R1 commit: used = 1000. R2 tỉnh dậy; Postgres <b>đọc lại bản mới nhất</b> của hàng và kiểm lại <code>used {'<'} quota</code>: 1000{' '}
              {'<'} 1000 sai → 0 dòng. App ROLLBACK: đơn #6002 và usage của Chi biến mất. R3 y hệt. Hai người nhận 409 "Mã đã hết lượt".
            </p>
            <p>
              Đúng 1.000. Nhờ <code>CHECK (used BETWEEN 0 AND quota)</code>, kể cả code ở chỗ khác lỡ quên điều kiện cũng sẽ bị Postgres chặn bằng
              lỗi 23514.
            </p>
          </>
        ),
        code: 'voucher:@uqOut,@uqCommit',
        log: [log.ok('R1: COMMIT → used 1000'), log.app('R2: 0 rows → ROLLBACK → 409 exhausted'), log.app('R3: 0 rows → ROLLBACK → 409 exhausted')],
      },
      (s) => {
        ev(0, 'COMMIT', '✓ used = 1000 · 🔓', 'ok');
        ev(1, 'kiểm lại WHERE', '0 dòng → ROLLBACK · 409', 'dns');
        ev(2, 'kiểm lại WHERE', '0 dòng → ROLLBACK · 409', 'dns', true);
        use('Bình', 6001);
        s.used = 1000;
        s.pending = null;
        s.usedHl = true;
        s.lock = { holder: null, waiters: [] };
        s.rejected = 2;
        s.verdict = { text: 'đúng 1.000 lượt ✓', tone: 'ok' };
      },
    );
  }

  if (strategy === 'forupdate') {
    r.step(
      {
        title: 'Cách 2: khoá hàng voucher trước khi kiểm tra',
        note: (
          <>
            <p>
              Giữ nguyên các câu SELECT kiểm tra, nhưng bắt đầu transaction bằng <code>SELECT used, quota FROM vouchers WHERE id = 7 FOR UPDATE</code>.
              Mọi lượt dùng TET50 phải lần lượt đi qua khoá của <b>một hàng</b>.
            </p>
            <p>
              Khi đang giữ khoá đó, câu <code>SELECT EXISTS (… voucher_usages …)</code> trở nên an toàn: không ai khác đang ghi usage cho TET50. Nhưng
              chỉ an toàn <b>nếu mọi đường ghi đều lấy khoá này</b>. Một tool admin chèn usage mà quên FOR UPDATE là lỗ hổng quay lại. Vẫn nên giữ
              UNIQUE.
            </p>
          </>
        ),
        code: 'voucher:@fu,@fuLock,@fuUser',
        log: log.app('BEGIN; SELECT … FROM vouchers WHERE id = 7 FOR UPDATE'),
      },
      (s) => {
        s.phase = { text: 'Cách 2', tone: 'kernel' };
        s.head = `Voucher · ${KIND_NAME.forupdate}`;
        reset(412, LANES_TABS);
        s.caption = 'Chạy lại cảnh 1: An, hai tab, used 412';
      },
    );
    r.step(
      {
        title: 'Hai tab: tab 2 xếp hàng, tới lượt thì thấy An đã dùng',
        note: (
          <p>
            Tab 1 giữ khoá, kiểm tra (chưa dùng, 412 {'<'} 1000), ghi đơn + usage + used 413, COMMIT. Tab 2 lúc đó mới vào được, chạy lại{' '}
            <code>SELECT EXISTS</code> → <b>true</b> → không có đơn nào cùng Idempotency-Key → 409 "Bạn đã dùng mã này".
          </p>
        ),
        code: 'voucher:@fuLock,@fuUser,@fuWrite,@fuCommit',
        log: [log.app('Tab1: FOR UPDATE → check → write → COMMIT'), log.app('Tab2: FOR UPDATE (chờ) → EXISTS = true → 409')],
      },
      (s) => {
        ev(0, 'SELECT … FOR UPDATE', '→ 412, 🔒 vouchers#7', 'kernel');
        ev(1, 'SELECT … FOR UPDATE', '⏳ chờ khoá Tab 1', 'muted');
        ev(0, 'EXISTS? · ghi · COMMIT', '✓ #5001 · used 413 · 🔓', 'ok');
        ev(1, '🔒 → EXISTS (An)?', '→ true · 409', 'dns');
        s.usageTotal = 412;
        use('An', 5001);
        s.used = 413;
        s.usedHl = true;
        s.rejected = 1;
        s.verdict = { text: 'An dùng 1 lần ✓', tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'Lượt cuối: ba người xếp hàng ngay từ câu đầu tiên',
        note: (
          <p>
            Cảnh 2, used = 999. R1 lấy được khoá; R2, R3 chờ <b>ngay ở câu đầu tiên</b>, trước cả khi kiểm tra gì. R1 ghi xong (used 1000) và
            COMMIT. R2 vào, đọc used = 1000 (bản mới nhất), hết lượt → ROLLBACK → 409. R3 y hệt.
          </p>
        ),
        code: 'voucher:@fuLock,@fuQuota',
        log: [log.app('R1: 🔒 → 999 → ghi → COMMIT (1000)'), log.app('R2, R3: 🔒 lần lượt → 1000 ≥ 1000 → 409')],
      },
      (s) => {
        reset(999, LANES_LAST);
        s.caption = 'Chạy lại cảnh 2: used 999, ba người';
        ev(0, 'SELECT … FOR UPDATE', '→ 999, 🔒', 'kernel');
        ev(1, 'SELECT … FOR UPDATE', '⏳ chờ khoá R1', 'muted');
        ev(2, 'SELECT … FOR UPDATE', '⏳ chờ khoá R1', 'muted', true);
        ev(0, 'ghi · COMMIT', '✓ used = 1000 · 🔓', 'ok');
        ev(1, '🔒 → used 1000', 'hết lượt · 409', 'dns');
        ev(2, '🔒 → used 1000', 'hết lượt · 409', 'dns');
        use('Bình', 6001);
        s.used = 1000;
        s.usedHl = true;
        s.rejected = 2;
        s.verdict = { text: 'đúng 1.000 lượt ✓', tone: 'ok' };
      },
    );
  }

  if (strategy === 'redis') {
    r.step(
      {
        title: 'Cách 3: Redis Lua làm cổng chặn, Postgres vẫn làm trọng tài',
        note: (
          <>
            <p>
              Thêm một cổng trước Postgres: script Lua kiểm tra <code>SISMEMBER voucher:TET50:users An</code> và <code>used {'<'} 1000</code>, qua
              thì <code>INCR</code> + <code>SADD</code>. Redis chạy script như một lệnh, không ai chen giữa, nên cổng này tự nó đã đúng.
            </p>
            <p>
              Khác bài flash sale: ở đây sau cổng ta <b>vẫn chạy nguyên transaction của Cách 1</b> (UNIQUE + UPDATE có điều kiện). Redis chỉ để{' '}
              <b>lọc tải</b>: phần lớn request bị từ chối ở Redis, Postgres chỉ nhận ~1.000 lượt hợp lệ, và nếu Redis có sai, Postgres vẫn đúng.
            </p>
          </>
        ),
        code: LU("if redis.call('SISMEMBER'", 'return 1'),
        log: log.app('EVALSHA voucher.lua → (1 | 0 | -1) → transaction Cách 1'),
      },
      (s) => {
        s.phase = { text: 'Cách 3', tone: 'dns' };
        s.head = `Voucher · ${KIND_NAME.redis}`;
        s.redis = { used: 412, users: 412 };
        reset(412, LANES_TABS);
        s.caption = 'Chạy lại cảnh 1: An, hai tab, used 412';
      },
    );
    r.step(
      {
        title: 'Hai tab: script của Tab 2 thấy An đã có trong set',
        note: (
          <p>
            Script Tab 1 chạy trước: An chưa có, 412 {'<'} 1000 → INCR (413), SADD An → 1. Script Tab 2 chạy sau (không bao giờ xen kẽ): An đã có →{' '}
            <b>−1</b>. App tra đơn theo Idempotency-Key của Tab 2, không có → 409 "Bạn đã dùng mã này". Tab 2 chưa hề chạm Postgres.
          </p>
        ),
        code: 'voucher:@rdLua,@rdDup,@replay',
        log: [log.app('Tab1: gate → 1'), log.app('Tab2: gate → -1 → replay? không → 409'), log.ok('Tab1: transaction Cách 1 → COMMIT')],
      },
      (s) => {
        ev(0, 'EVAL voucher.lua', '→ 1 (Redis 413)', 'dns');
        ev(1, 'EVAL voucher.lua', '→ −1 · 409 đã dùng', 'dns');
        ev(0, 'tx Cách 1 · COMMIT', '✓ #5001 · used 413', 'ok');
        s.redis = { used: 413, users: 413 };
        s.usageTotal = 412;
        use('An', 5001);
        s.used = 413;
        s.usedHl = true;
        s.rejected = 1;
        s.verdict = { text: 'An dùng 1 lần ✓', tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'Lượt cuối: chỉ một script trả 1, hai người dừng ở Redis',
        note: (
          <p>
            Redis đang 999. Script của R1: 999 {'<'} 1000 → 1000 → trả 1. R2, R3: 1000 ≥ 1000 → trả 0 → 409 "hết lượt" ngay, ~1 ms. Chỉ R1 đi tiếp
            vào Postgres, nơi transaction Cách 1 cũng thấy 999 {'<'} 1000 và COMMIT.
          </p>
        ),
        code: 'voucher:@rdOut,@rdDb',
        log: [log.app('R1: gate → 1 → tx → COMMIT (1000)'), log.app('R2, R3: gate → 0 → 409 (không chạm Postgres)')],
      },
      (s) => {
        reset(999, LANES_LAST);
        s.redis = { used: 999, users: 999 };
        s.caption = 'Chạy lại cảnh 2: used 999, ba người';
        ev(0, 'EVAL voucher.lua', '→ 1 (Redis 1000)', 'dns');
        ev(1, 'EVAL voucher.lua', '→ 0 · 409 hết lượt', 'dns');
        ev(2, 'EVAL voucher.lua', '→ 0 · 409 hết lượt', 'dns', true);
        ev(0, 'tx Cách 1 · COMMIT', '✓ #6001 · used 1000', 'ok');
        s.redis = { used: 1000, users: 1000 };
        use('Bình', 6001);
        s.used = 1000;
        s.usedHl = true;
        s.rejected = 2;
        s.verdict = { text: 'đúng 1.000 lượt ✓', tone: 'ok' };
      },
    );
  }

  const L = loadStats(strategy, users);
  r.step(
    {
      title: L.errors > 0 ? `${U} người: đúng, nhưng ${fmt(L.errors)} request timeout` : `${U} người: đúng 1.000 lượt, p99 ${L.p99} ms`,
      note: (
        <>
          <p>
            Cả chiến dịch: used dừng đúng ở <b>1.000</b>, <b>0 người</b> dùng hai lần.{' '}
            {strategy === 'unique' && (
              <>
                Mỗi request 3 câu SQL ngắn; hàng vouchers chỉ bị khoá trong khoảnh khắc giữa UPDATE và COMMIT. p99 ~{L.p99} ms. Không thêm thành phần
                nào.
              </>
            )}
            {strategy === 'forupdate' && (
              <>
                Nhưng khoá được giữ suốt 4 câu lệnh của mỗi request, và cả những request "đã dùng"/"hết lượt" cũng phải xếp hàng mới biết.{' '}
                {L.errors > 0 ? (
                  <>
                    Với ≈ {fmt(L.reqs)} request trong 10 giây, hàng đợi vượt sức: <b>{fmt(L.errors)} request timeout</b>, p99 ≥ 2 s.
                  </>
                ) : (
                  <>p99 đã lên {L.p99} ms; tăng số người là bắt đầu timeout.</>
                )}
              </>
            )}
            {strategy === 'redis' && (
              <>
                Phần lớn request dừng ở Redis; Postgres chỉ chạy ~{fmt(L.dbq)} câu cho 1.000 lượt hợp lệ. p99 ~{L.p99} ms.
              </>
            )}
          </p>
        </>
      ),
      code: Q('Kiểm tra sau chiến dịch', 'HAVING count(*) > 1;'),
      log: L.errors > 0 ? log.warn(`${strategy}: ${fmt(L.errors)} timeouts`) : log.ok(`${strategy}: used 1000, 0 dup, p99 ${L.p99} ms`),
    },
    (s) => {
      showLoad(L);
      s.caption = `${U} người, ${KIND_NAME[strategy].split(':')[0]}`;
      s.verdict = L.errors > 0 ? { text: 'đúng nhưng nghẽn', tone: 'kernel' } : { text: 'đúng 1.000 lượt ✓', tone: 'ok' };
    },
  );

  /* ======== Cái giá của từng cách ======== */
  r.step(
    {
      title:
        strategy === 'unique'
          ? 'Cái giá của Cách 1: hàng vouchers là hot row'
          : strategy === 'forupdate'
            ? 'Cái giá của Cách 2: cả trang chờ một hàng'
            : 'Cái giá của Cách 3: Redis và Postgres có thể lệch nhau',
      note:
        strategy === 'unique' ? (
          <>
            <p>
              Mọi lượt dùng thành công đều phải đi qua khoá của <b>một hàng</b> <code>vouchers#7</code>. Vì UPDATE nằm cuối transaction, khoá chỉ
              bị giữ trong một round-trip (UPDATE → COMMIT), khoảng 1 ms: trần ~1.000 lượt/giây, thừa cho 1.000 lượt.
            </p>
            <p>
              Nếu đặt UPDATE <b>lên đầu</b> transaction (trước INSERT order và usage), khoá bị giữ gấp ba lâu. Nếu chiến dịch lớn hơn nhiều (vài
              trăm nghìn lượt trong vài giây), có thể chia quota thành nhiều hàng "bucket" và chọn ngẫu nhiên một bucket, hoặc chuyển sang Cách 3.
            </p>
          </>
        ) : strategy === 'forupdate' ? (
          <>
            <p>
              Khoá được lấy ở câu <b>đầu tiên</b> và giữ tới COMMIT, qua 4 câu lệnh. Mọi request, kể cả request sẽ bị từ chối (đã dùng / hết lượt),
              đều phải xếp hàng mới biết kết quả. Mỗi request đang chờ giữ một connection: pool 3×20 cạn, các API khác cũng chậm theo.
            </p>
            <p>
              Giảm đau: <code>SET LOCAL lock_timeout = '300ms'</code>, kiểm tra nhanh <code>used {'<'} quota</code> bằng một SELECT thường
              <b> trước</b> khi lấy khoá (chỉ để từ chối sớm, quyết định cuối vẫn sau khoá), và giữ UNIQUE để không phụ thuộc hoàn toàn vào khoá.
            </p>
          </>
        ) : (
          <>
            <p>
              Redis đã INCR + SADD nhưng transaction Postgres thất bại (timeout, deploy, mất kết nối)? Code gọi <code>undo.lua</code> (SREM + DECR).
              Nhưng nếu chính API chết trước khi kịp undo, Redis nói "đã dùng 1.000" trong khi Postgres mới 999: một lượt bị treo.
            </p>
            <p>
              Vì vậy cần <b>job đối soát</b> mỗi vài phút: đặt lại <code>voucher:TET50:used</code> = <code>used</code> trong Postgres và dựng lại set
              users từ <code>voucher_usages</code>. Postgres là nguồn sự thật; Redis sai thì chỉ làm từ chối nhầm vài người trong vài phút, không bao
              giờ làm vượt quota.
            </p>
          </>
        ),
      code: strategy === 'unique' ? 'voucher:@uqQuota,@uqCommit' : strategy === 'forupdate' ? 'voucher:@fuLock,@fuCommit' : LU('undo.lua', 'Đối soát'),
      log:
        strategy === 'unique'
          ? log.app('lock vouchers#7 ≈ 1 ms/lượt → trần ≈ 1.000 lượt/s')
          : strategy === 'forupdate'
            ? log.warn('pool 60/60 chờ Lock trên vouchers#7')
            : log.warn('API chết giữa Lua và COMMIT → Redis 1000, Postgres 999 → đối soát'),
    },
    (s) => {
      s.caption =
        strategy === 'unique'
          ? 'Hot row: giữ khoá ngắn nhất có thể'
          : strategy === 'forupdate'
            ? 'Khoá giữ lâu → pool cạn → cả hệ thống chậm'
            : 'Redis là cổng lọc, Postgres là nguồn sự thật';
    },
  );

  /* ======== Retry ======== */
  if (retry) {
    r.step(
      {
        title: 'App gửi lại khi timeout: UNIQUE báo lỗi sai',
        note: (
          <>
            <p>
              Em gửi đơn lúc 20:01. Server tạo đơn #7001 và commit thành công, nhưng mạng 4G chập chờn, response không về kịp; app timeout sau 5
              giây và <b>tự gửi lại</b>.
            </p>
            <p>
              Nếu chỉ có UNIQUE (user_id, voucher_id): lần gửi lại đụng UNIQUE → 409 "Bạn đã dùng mã này". Em thấy màn hình báo lỗi, tưởng đặt hàng
              thất bại, rồi đặt lại không có mã… trong khi đơn #7001 vẫn nằm đó. Đúng về dữ liệu, <b>sai về trải nghiệm</b>.
            </p>
          </>
        ),
        code: 'voucher:@uqUsage,@uqDup',
        log: [log.ok('Em: COMMIT #7001'), log.warn('response lost (timeout 5 s)'), log.warn('retry → UNIQUE → 409 already_used (sai!)')],
      },
      (s) => {
        s.phase = { text: 'Retry', tone: 'danger' };
        reset(640, ['Em · lần 1 · api-1', 'Em · gửi lại · api-3', '(không ai)']);
        if (strategy === 'redis') s.redis = { used: 640, users: 640 };
        s.caption = 'Retry của CHÍNH request đó bị coi là "dùng lần 2"';
        ev(0, 'tx · COMMIT', '✓ đơn #7001', 'ok');
        ev(0, 'response 201', '✗ mất trên đường', 'danger');
        ev(1, 'gửi lại (không key)', 'đụng UNIQUE · 409', 'danger');
        s.usageTotal = 640;
        use('Em', 7001);
        s.used = 641;
        s.rejected = 1;
        s.verdict = { text: 'báo lỗi sai ✗', tone: 'danger' };
      },
    );
    r.step(
      {
        title: 'Idempotency-Key: lần gửi lại nhận đúng đơn #7001',
        note: (
          <>
            <p>
              App sinh một <b>Idempotency-Key</b> (UUID) cho mỗi lần bấm "Đặt hàng" và gửi lại <b>cùng key</b> khi retry. Bảng orders có{' '}
              <code>UNIQUE (user_id, idem_key)</code>.
            </p>
            <p>
              {strategy === 'redis' ? (
                <>
                  Lần gửi lại: script Lua trả −1 (Em đã có trong set) → app tra <code>orders</code> theo (Em, key) → thấy #7001 → trả{' '}
                  <b>200 + Idempotent-Replayed</b>.
                </>
              ) : (
                <>
                  Lần gửi lại: {strategy === 'unique' ? <>câu đầu tiên <code>INSERT orders … ON CONFLICT (user_id, idem_key) DO NOTHING</code></> : <>câu EXISTS thấy Em đã dùng</>} → app tra đơn theo (Em,
                  key) → thấy #7001 → trả <b>200 + Idempotent-Replayed</b>, đúng đơn cũ.
                </>
              )}{' '}
              Còn tab khác (key khác) vẫn nhận 409. Phân biệt được "gửi lại" và "dùng lần hai" là nhờ key.
            </p>
          </>
        ),
        code: strategy === 'unique' ? 'voucher:@uqOrder,@uqReplay,@replay' : strategy === 'forupdate' ? 'voucher:@fuUser,@replay' : 'voucher:@rdDup,@replay',
        log: [log.app('retry (Idempotency-Key k-7f3a)'), log.ok('orders (Em, k-7f3a) → #7001 → 200 replay')],
      },
      (s) => {
        reset(640, ['Em · lần 1 · api-1', 'Em · gửi lại · api-3', '(không ai)']);
        if (strategy === 'redis') s.redis = { used: 641, users: 641 };
        s.caption = 'Cùng key = cùng request: trả lại kết quả cũ';
        ev(0, 'tx (key k-7f3a)', '✓ đơn #7001', 'ok');
        ev(0, 'response 201', '✗ mất trên đường', 'danger');
        ev(1, strategy === 'redis' ? 'EVAL → −1' : strategy === 'unique' ? 'INSERT order (k-7f3a)' : 'EXISTS → true', strategy === 'unique' ? 'trùng key → 0 dòng' : 'đã dùng → tra key', 'dns');
        ev(1, 'SELECT order by key', '200 · #7001 (replay)', 'ok');
        s.usageTotal = 640;
        use('Em', 7001);
        s.used = 641;
        s.replayed = 1;
        s.verdict = { text: 'retry an toàn ✓', tone: 'ok' };
      },
    );
  }

  /* ======== Huỷ đơn ======== */
  if (cancel) {
    r.step(
      {
        title: 'Huỷ đơn ngây thơ: bấm huỷ hai lần, trả lượt hai lần',
        note: (
          <>
            <p>
              Giang huỷ đơn #6500. Code ngây thơ: <code>UPDATE orders SET status = 'cancelled'</code> rồi <code>UPDATE vouchers SET used = used - 1</code>,
              hai câu rời. App gửi lệnh huỷ hai lần (bấm đúp, hoặc user huỷ + CS huỷ cùng lúc): used bị trừ <b>hai lần</b>, 1000 → 998. Thêm một
              người nữa được dùng mã vượt ngân sách.
            </p>
            <p>
              Ngược lại, nếu server chết giữa hai câu, đơn đã huỷ mà lượt <b>không bao giờ được trả</b>. Cả hai lỗi đều do "đổi trạng thái" và "trả
              lượt" không gắn với nhau.
            </p>
          </>
        ),
        code: 'voucher:@cnNaive,@cnDecr',
        log: [log.app('cancel #6500 (lần 1): used → 999'), log.warn('cancel #6500 (lần 2): used → 998 (trả lượt 2 lần)')],
      },
      (s) => {
        s.phase = { text: 'Huỷ đơn', tone: 'danger' };
        reset(1000, ['Huỷ lần 1 · api-1', 'Huỷ lần 2 · api-2', '(không ai)']);
        if (strategy === 'redis') s.redis = { used: 1000, users: 1000 };
        s.caption = 'Huỷ đơn #6500 của Giang, gửi 2 lần';
        s.usages = [{ user: 'Giang', order: 6500 }];
        ev(0, 'UPDATE → cancelled', '✓ 1 dòng', 'kernel');
        ev(1, 'UPDATE → cancelled', '✓ 1 dòng (đã huỷ rồi!)', 'kernel');
        ev(0, 'UPDATE used-1', '→ 999', 'kernel');
        ev(1, 'UPDATE used-1', '→ 998 ✗', 'danger');
        s.used = 998;
        s.usedHl = true;
        s.usages = [{ user: 'Giang', order: 6500, gone: false, bad: true }];
        s.verdict = { text: 'trả lượt 2 lần ✗', tone: 'danger' };
      },
    );
    r.step(
      {
        title: 'Huỷ đúng: đổi trạng thái có điều kiện + trả lượt, cùng transaction',
        note: (
          <>
            <p>
              <code>UPDATE orders SET status = 'cancelled' WHERE id = 6500 AND status = 'placed'</code>: chỉ <b>một</b> lệnh huỷ thắng (1 dòng); lệnh
              kia nhận 0 dòng và dừng, không trả lượt. Người thắng, <b>trong cùng transaction</b>, xoá usage và giảm used bằng một câu CTE.
            </p>
            <p>
              Commit thì cả hai cùng đổi; server chết giữa chừng thì cả hai cùng huỷ. used về <b>999</b>, Giang dùng lại được mã, và một lượt quay về
              cho người tiếp theo.
              {strategy === 'redis' && (
                <>
                  {' '}
                  Sau COMMIT, gọi <code>undo.lua</code> (SREM + DECR) để Redis khớp lại; nếu bước này lỗi, job đối soát 5 phút sẽ sửa.
                </>
              )}
            </p>
          </>
        ),
        code: 'voucher:@cancel,@cClaim,@cRefund,@cCommit',
        log: [log.ok('cancel #6500 (lần 1): 1 row → refund → COMMIT (used 999)'), log.app('cancel #6500 (lần 2): 0 rows → bỏ qua')],
      },
      (s) => {
        reset(1000, ['Huỷ lần 1 · api-1', 'Huỷ lần 2 · api-2', '(không ai)']);
        if (strategy === 'redis') s.redis = { used: 1000, users: 1000 };
        s.caption = 'Chỉ một lệnh huỷ thắng, trả lượt đúng một lần';
        ev(0, "UPDATE … 'placed'", '→ 1 dòng, 🔒 #6500', 'kernel');
        ev(1, "UPDATE … 'placed'", '⏳ chờ khoá #6500', 'muted');
        ev(0, 'DELETE usage · used-1', '→ 999 · COMMIT', 'ok');
        ev(1, 'kiểm lại WHERE', "0 dòng (đã 'cancelled')", 'dns');
        if (strategy === 'redis') {
          ev(0, 'EVAL undo.lua', 'Redis → 999', 'dns');
          s.redis = { used: 999, users: 999 };
        }
        s.used = 999;
        s.usedHl = true;
        s.usages = [{ user: 'Giang', order: 6500, gone: true }];
        s.usageTotal = 999;
        s.verdict = { text: 'trả lượt đúng 1 lần ✓', tone: 'ok' };
      },
    );
  }

  /* ======== So sánh ======== */
  r.step(
    {
      title: `So sánh với ${U} người`,
      note: (
        <>
          <p>
            Ba cách đều đúng. <b>Cách 1</b> đúng và nhanh nhờ đẩy điều kiện vào câu ghi. <b>Cách 2</b> đúng nhưng mọi request xếp hàng qua một hàng,
            kể cả request bị từ chối. <b>Cách 3</b> thêm Redis để lọc tải, nhưng Postgres vẫn giữ nguyên các ràng buộc của Cách 1.
          </p>
          <p>Độ phức tạp phải trả cho Cách 3: undo khi ghi DB lỗi, đồng bộ khi huỷ đơn, job đối soát.</p>
        </>
      ),
      code: Q('Kiểm tra sau chiến dịch', 'HAVING count(*) > 1;'),
      log: log.app('compare: naive / unique / for update / redis'),
    },
    (s) => {
      s.phase = { text: 'So sánh', tone: 'net' };
      s.head = `Voucher · so sánh · ${U} người`;
      showLoad(loadStats(strategy, users), 'compare');
      s.caption = `Đang xem: ${KIND_NAME[strategy]}`;
      s.verdict = null;
    },
  );

  r.step(
    {
      title: 'Chặn bớt từ cửa: rate limit, chống dò mã',
      note: (
        <>
          <p>Ngoài tính đúng, endpoint áp mã là mục tiêu ưa thích của bot:</p>
          <ul>
            <li>
              <b>Rate limit theo user</b> (vd 5 lần áp mã / phút) và theo IP: chặn script gửi 50 request song song, trả 429.
            </li>
            <li>
              <b>Chống dò mã</b>: mã ngắn kiểu TET50 dễ đoán; mã cá nhân nên dài, ngẫu nhiên, và giới hạn số lần nhập sai.
            </li>
            <li>
              <b>Kiểm tra mã ở bước giỏ hàng chỉ để hiển thị</b> ("giảm 50.000 ₫"); quyết định thật chỉ xảy ra trong transaction đặt hàng.
            </li>
            <li>
              Theo dõi: so <code>used</code> với <code>count(*)</code> của voucher_usages mỗi giờ, alert khi lệch.
            </li>
          </ul>
        </>
      ),
      log: log.app('edge: 5 lần áp mã / phút / user · 429 khi vượt'),
    },
    (s) => {
      s.caption = 'Giảm request rác trước khi tới transaction';
    },
  );

  r.step(
    {
      title: 'Chọn cái nào khi nào?',
      note: (
        <ul>
          <li>
            <b>Mặc định: Cách 1.</b> <code>UNIQUE (user_id, voucher_id)</code> cho "mỗi người một lần", <code>UPDATE … WHERE used {'<'} quota</code>{' '}
            cho tổng lượt, <code>CHECK</code> làm lưới cuối, tất cả trong một transaction cùng với đơn hàng. Đủ cho hầu hết chiến dịch.
          </li>
          <li>
            <b>Cách 2</b> khi luật phức tạp phải đọc nhiều thứ rồi mới quyết (vd "mỗi người tối đa 3 lần/tháng, không quá 2 lần/ngày"), lượng request
            vừa phải. Giữ transaction ngắn, có <code>lock_timeout</code>.
          </li>
          <li>
            <b>Cách 3</b> khi mã được phát tới hàng trăm nghìn người cùng lúc và DB đang gánh cả hệ thống. Redis là cổng lọc, không phải nguồn sự thật.
          </li>
          <li>
            Mọi cách: <b>Idempotency-Key</b> cho retry, huỷ đơn <b>có điều kiện + cùng transaction</b>, rate limit theo user cho endpoint áp mã.
          </li>
        </ul>
      ),
      code: 'voucher:@uq',
      log: log.ok('khuyến nghị: UNIQUE + UPDATE … WHERE used < quota + Idempotency-Key'),
    },
    (s) => {
      s.caption = 'Bắt đầu bằng ràng buộc trong DB; thêm Redis khi số liệu bắt buộc';
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            "Mỗi người một lần" và "tổng N lượt" là hai luật <b>bất biến</b>. Bất biến phải được giữ ở nơi ghi dữ liệu (UNIQUE, UPDATE có điều kiện,
            CHECK), không phải ở câu SELECT phía trước. Retry cần Idempotency-Key để không bị nhầm thành "dùng lần hai", và huỷ đơn phải trả lượt
            đúng một lần, trong cùng transaction.
          </p>
          <p>
            Thử đổi <b>Cách sửa</b>, kéo <b>Số người</b> lên 10.000 để thấy FOR UPDATE nghẽn, và tắt/bật <b>Retry</b>, <b>Huỷ đơn</b>.
          </p>
        </>
      ),
      log: log.ok('xong: voucher'),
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
      <rect x={200} y={y - 12} width={270} height={14} rx={7} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)' }} />
      <rect x={200} y={y - 12} width={Math.max(frac > 0 ? 6 : 0, 270 * Math.min(1, frac))} height={14} rx={7} className={`tone-${tone}`} style={{ fill: 'var(--tone)', opacity: 0.85 }} />
      <Label x={480} y={y} size={14} weight={700} tone={tone}>
        {text}
      </Label>
    </g>
  );
}

function LoadPanel({ s }: { s: S }) {
  const L = s.load!;
  const started = L.reqs > 0;
  const bad = L.over > 0 || L.dup > 0;
  // thước đo quota: 0 … 1.050 lượt
  const GX = 40;
  const GW = 480;
  const scale = (n: number) => (GW * Math.min(n, 1050)) / 1050;
  const usedShown = started ? L.used : 0;
  return (
    <>
      <Box
        x={20}
        y={48}
        w={540}
        h={356}
        title={`Cả chiến dịch: ${fmt(L.users)} người trong 10 giây`}
        sub={started ? KIND_NAME[L.kind] : 'chưa mở mã'}
        tone={!started ? 'muted' : bad ? 'danger' : L.errors > 0 ? 'kernel' : 'ok'}
      />
      <Label x={GX} y={120} size={14} tone="muted">
        Lượt đã dùng so với quota 1.000
      </Label>
      <rect x={GX} y={130} width={GW} height={26} rx={8} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)' }} />
      <rect x={GX} y={130} width={scale(Math.min(usedShown, QUOTA))} height={26} rx={8} className="tone-ok" style={{ fill: 'var(--tone)', opacity: 0.85 }} />
      {usedShown > QUOTA && (
        <rect x={GX + scale(QUOTA)} y={130} width={Math.max(6, scale(usedShown) - scale(QUOTA))} height={26} rx={4} className="tone-danger" style={{ fill: 'var(--tone)' }} />
      )}
      <line x1={GX + scale(QUOTA)} x2={GX + scale(QUOTA)} y1={124} y2={162} style={{ stroke: 'var(--text)', strokeWidth: 2, strokeDasharray: '4 3' }} />
      <Label x={GX + scale(QUOTA)} y={178} size={12} anchor="middle" tone="muted">
        quota 1.000
      </Label>
      <Label x={GX} y={178} size={12} tone="muted">
        0
      </Label>
      <Label x={GX} y={212} size={17} weight={700} tone={!started ? 'muted' : bad ? 'danger' : 'ok'}>
        {!started ? 'Chưa ai dùng mã.' : bad ? `used = ${fmt(L.used)}: vượt ${L.over} lượt, ${L.dup} người dùng 2 lần` : `used = ${fmt(L.used)}: đúng quota, không ai dùng 2 lần`}
      </Label>
      {started && (
        <>
          <Bar y={250} label="Vượt quota (lượt)" frac={L.over / 15} text={String(L.over)} tone={L.over ? 'danger' : 'ok'} />
          <Bar y={282} label="Người dùng 2 lần" frac={L.dup / 40} text={String(L.dup)} tone={L.dup ? 'danger' : 'ok'} />
          <Bar y={314} label="Request timeout" frac={L.reqs ? L.errors / L.reqs : 0} text={fmt(L.errors)} tone={L.errors ? 'danger' : 'ok'} />
          <Bar y={346} label="p99 (thang 2 s)" frac={L.p99 / 2000} text={p99Text(L.p99)} tone={L.p99 >= 1000 ? 'danger' : L.p99 >= 300 ? 'kernel' : 'net'} />
          <Label x={GX} y={384} size={14} tone="muted">
            {`≈ ${fmt(L.reqs)} request · ${fmt(L.dbq)} câu SQL · vượt ngân sách ${vnd((L.over) * DISCOUNT)}`}
          </Label>
        </>
      )}
      {!started && (
        <Label x={GX} y={250} size={14} tone="muted">
          {`Sắp có ≈ ${fmt(Math.round(L.users * 1.2))} request (bấm đúp, 2 tab, retry)`}
        </Label>
      )}
    </>
  );
}

const COMPLEX: Record<Kind, string> = { naive: 'thấp', unique: 'thấp', forupdate: 'trung bình', redis: 'cao' };

function ComparePanel({ users, cur }: { users: number; cur: Kind }) {
  const kinds: Kind[] = ['naive', 'unique', 'forupdate', 'redis'];
  const short: Record<Kind, string> = { naive: 'Ngây thơ', unique: '1 · UNIQUE + WHERE', forupdate: '2 · FOR UPDATE', redis: '3 · Redis + Cách 1' };
  return (
    <Html x={20} y={48} w={540} h={356}>
      <div className="minitable tone-net" style={{ height: '100%' }}>
        <div className="minitable-title">So sánh với {fmt(users)} người · quota 1.000 (mô hình đơn giản)</div>
        <table style={{ tableLayout: 'fixed' }}>
          <colgroup>
            <col style={{ width: 140 }} />
            <col style={{ width: 94 }} />
            <col style={{ width: 66 }} />
            <col style={{ width: 72 }} />
            <col style={{ width: 76 }} />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th>Cách</th>
              <th>Đúng?</th>
              <th>p99</th>
              <th>Timeout</th>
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
                  <td style={{ color: L.over || L.dup ? 'var(--c-danger)' : 'var(--c-ok)', fontWeight: 700 }}>{L.over || L.dup ? `✗ +${L.over}` : '✓'}</td>
                  <td style={{ color: L.p99 >= 2000 ? 'var(--c-danger)' : undefined }}>{p99Text(L.p99)}</td>
                  <td style={{ color: L.errors ? 'var(--c-danger)' : undefined }}>{fmt(L.errors)}</td>
                  <td>{fmt(L.dbq)}</td>
                  <td style={{ fontFamily: 'var(--hand)', fontSize: 14 }}>{COMPLEX[k]}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div style={{ padding: '8px 10px', fontSize: 14, lineHeight: 1.45 }}>
          <div>
            <b style={{ color: 'var(--c-ok)' }}>Mặc định:</b> UNIQUE + UPDATE … WHERE used {'<'} quota + CHECK.
          </div>
          <div>
            <b style={{ color: 'var(--c-kernel)' }}>FOR UPDATE:</b> luật phức tạp, tải vừa phải.
          </div>
          <div>
            <b style={{ color: 'var(--c-dns)' }}>Redis:</b> cổng lọc khi tải quá lớn, Postgres vẫn là trọng tài.
          </div>
          <div style={{ color: 'var(--muted)', fontSize: 13 }}>Mọi cách: Idempotency-Key, huỷ đơn trả lượt trong cùng transaction.</div>
        </div>
      </div>
    </Html>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const users = Math.min(10000, Math.max(2000, Number(inputs.users) || 8000));
  const cur: Kind = inputs.strategy === 'forupdate' || inputs.strategy === 'redis' ? inputs.strategy : 'unique';
  const shown = s.usages.slice(-3);
  const before = s.usageTotal - s.usages.filter((u) => !u.gone).length;
  const over = Math.max(0, s.used - QUOTA);

  const tiles: { label: string; value: string; tone: Tone }[] =
    s.panel === 'timeline'
      ? [
          { label: 'used / quota', value: `${fmt(s.used)}/1.000`, tone: s.used > QUOTA ? 'danger' : 'kernel' },
          { label: 'Vượt quota', value: String(over), tone: over ? 'danger' : 'ok' },
          { label: 'Dùng 2 lần', value: String(s.dup), tone: s.dup ? 'danger' : 'ok' },
          { label: 'Từ chối 409', value: String(s.rejected), tone: s.rejected ? 'dns' : 'muted' },
          s.redis
            ? { label: 'Redis used', value: fmt(s.redis.used), tone: 'dns' }
            : { label: 'Đang chờ khoá', value: String(s.lock.waiters.length), tone: s.lock.waiters.length ? 'kernel' : 'muted' },
          { label: 'Vượt ngân sách', value: vnd(over * DISCOUNT), tone: over ? 'danger' : 'muted' },
        ]
      : (() => {
          const L = s.load!;
          const started = L.reqs > 0;
          return [
            { label: 'Request', value: fmt(L.reqs), tone: 'app' as Tone },
            { label: 'used / quota', value: `${fmt(started ? L.used : 0)}/1.000`, tone: (L.used > QUOTA && started ? 'danger' : 'ok') as Tone },
            { label: 'Dùng 2 lần', value: String(started ? L.dup : 0), tone: (L.dup && started ? 'danger' : 'ok') as Tone },
            { label: 'Timeout', value: fmt(started ? L.errors : 0), tone: (L.errors && started ? 'danger' : 'muted') as Tone },
            { label: 'p99', value: started ? p99Text(L.p99) : '–', tone: (L.p99 >= 2000 ? 'danger' : 'net') as Tone },
            { label: 'Vượt ngân sách', value: vnd(started ? L.over * DISCOUNT : 0), tone: (L.over && started ? 'danger' : 'muted') as Tone },
          ];
        })();

  return (
    <Stage label="Mã giảm giá: mỗi người một lần, tổng 1.000 lượt">
      <Label x={20} y={32} size={18} weight={700}>
        {s.head}
      </Label>
      <Pill x={940 - (s.phase.text.length * 6.7 + 14)} y={16} text={s.phase.text} tone={s.phase.tone} solid />

      {s.panel === 'timeline' && <Timeline s={s} />}
      {s.panel === 'load' && s.load && <LoadPanel s={s} />}
      {s.panel === 'compare' && <ComparePanel users={users} cur={cur} />}

      <Html x={576} y={48} w={364} h={82}>
        <MiniTable
          title="Postgres · vouchers"
          tone={s.used > QUOTA ? 'danger' : 'kernel'}
          head={['code', 'used', 'quota']}
          rows={[
            [
              'TET50',
              <b key="u" style={{ color: s.used > QUOTA ? 'var(--c-danger)' : undefined }}>
                {s.used}
                {s.pending && (
                  <span style={{ color: 'var(--c-kernel)', fontWeight: 400 }}>
                    {' '}
                    ({s.pending.by}: {s.pending.value}, chưa commit)
                  </span>
                )}
              </b>,
              '1000',
            ],
          ]}
          highlight={s.usedHl ? [0] : []}
        />
      </Html>

      <Html x={576} y={135} w={364} h={128}>
        <MiniTable
          title={`Postgres · voucher_usages (${fmt(s.usageTotal)} dòng)`}
          tone={s.usages.some((u) => u.bad) ? 'danger' : 'kernel'}
          head={['user', 'voucher', 'order']}
          rows={[
            ...(before > 0 && shown.length < 3
              ? [[<span key="b" style={{ color: 'var(--muted)' }}>…</span>, <span key="b2" style={{ color: 'var(--muted)' }}>{fmt(before)} dòng trước</span>, '']]
              : []),
            ...shown.map((u) => [
              <span key="u" style={{ color: u.bad ? 'var(--c-danger)' : u.gone ? 'var(--muted)' : undefined, textDecoration: u.gone ? 'line-through' : undefined }}>
                {u.user}
                {u.bad ? ' ✗' : ''}
              </span>,
              <span key="v" style={{ textDecoration: u.gone ? 'line-through' : undefined, color: u.gone ? 'var(--muted)' : undefined }}>
                TET50
              </span>,
              <span key="o" style={{ color: u.bad ? 'var(--c-danger)' : u.gone ? 'var(--muted)' : undefined, textDecoration: u.gone ? 'line-through' : undefined }}>
                #{u.order}
                {u.gone ? ' (huỷ)' : ''}
              </span>,
            ]),
          ]}
          empty="(chưa có dòng nào)"
        />
      </Html>

      <Html x={576} y={268} w={364} h={62}>
        <div className={`minitable tone-${s.lock.holder ? 'kernel' : 'muted'}`} style={{ height: '100%' }}>
          <div className="minitable-title">Khoá hàng vouchers#7 (TET50)</div>
          <div style={{ padding: '3px 10px', fontSize: 14, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {s.lock.holder ? (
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

      <Html x={576} y={336} w={364} h={68}>
        <div className={`minitable tone-${s.redis ? 'dns' : 'muted'}`} style={{ height: '100%', opacity: s.redis ? 1 : 0.6 }}>
          <div className="minitable-title">Redis</div>
          {s.redis ? (
            <div style={{ padding: '2px 10px', fontFamily: 'var(--mono)', fontSize: 12, lineHeight: 1.45 }}>
              <div>
                voucher:TET50:used = <b style={{ color: 'var(--c-dns)' }}>{fmt(s.redis.used)}</b>
              </div>
              <div>voucher:TET50:users: {fmt(s.redis.users)} phần tử</div>
            </div>
          ) : (
            <div style={{ padding: '3px 10px', fontSize: 14, color: 'var(--muted)' }}>(cách này không dùng Redis)</div>
          )}
        </div>
      </Html>

      {tiles.map((t, i) => (
        <Html key={i} x={20 + i * 155} y={414} w={147} h={60}>
          <div className={`minitable tone-${t.tone}`} style={{ height: '100%', padding: '3px 10px' }}>
            <div style={{ fontSize: 13, color: 'var(--muted)', whiteSpace: 'nowrap' }}>{t.label}</div>
            <div style={{ fontSize: t.value.length > 9 ? 18 : 22, fontWeight: 700, color: t.tone === 'muted' ? 'var(--text)' : 'var(--tone)', whiteSpace: 'nowrap', lineHeight: 1.35 }}>
              {t.value}
            </div>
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
        Mã TET50 giảm 50.000 ₫, mỗi tài khoản dùng một lần, tổng tối đa 1.000 lượt (ngân sách 50 triệu). Push gửi lúc 20:00, khoảng 8.000 người
        bấm áp mã trong 10 giây đầu. Mỗi người trung bình tạo 1,2 request vì bấm đúp, mở hai tab, hoặc app tự gửi lại khi timeout. Hạ tầng: 3
        instance API, một Postgres, một Redis.
      </p>
      <ul>
        <li>Bất biến 1: một user không có hai lượt dùng cùng một mã.</li>
        <li>Bất biến 2: số lượt dùng không bao giờ vượt 1.000.</li>
        <li>Retry của cùng một request phải nhận lại kết quả cũ, không phải lỗi "đã dùng".</li>
        <li>Đơn bị huỷ thì trả lượt, đúng một lần.</li>
      </ul>

      <h2>Vì sao code ngây thơ hỏng</h2>
      <p>
        Cả hai bất biến được kiểm tra bằng <code>SELECT</code> trước khi ghi. Hai tab của cùng một người cùng đếm được 0 lượt; ba người cùng đọc
        được used = 999. Tất cả cùng ghi. Đây là <b>check-then-act</b>: quyết định dựa trên dữ liệu đã cũ ngay khi được dùng.
      </p>
      <ul>
        <li>
          <code>UPDATE vouchers SET used = used + 1</code> là nguyên tử (không mất lượt đếm), nhưng không kiểm tra quota. Nguyên tử ≠ đúng luật.
        </li>
        <li>Bọc trong transaction ở READ COMMITTED không giúp gì: SELECT thường không khoá, hai transaction vẫn thấy cùng một con số.</li>
        <li>
          Lỗi không ném exception, log sạch, mọi request đều 200. Chỉ có số liệu là sai, và thường được phát hiện bởi đối soát tài chính.
        </li>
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
              <code>UNIQUE (user_id, voucher_id)</code> + <code>ON CONFLICT DO NOTHING</code> + <code>UPDATE … WHERE used {'<'} quota</code> trong 1
              transaction
            </td>
            <td>Đúng</td>
            <td>Tốt: khoá hàng voucher chỉ giữ từ UPDATE tới COMMIT</td>
            <td>Thấp</td>
            <td>Mặc định</td>
          </tr>
          <tr>
            <td>
              <code>SELECT … FROM vouchers FOR UPDATE</code> rồi kiểm tra
            </td>
            <td>Đúng nếu mọi đường ghi đều lấy khoá</td>
            <td>Kém: mọi request xếp hàng, kể cả request bị từ chối</td>
            <td>Trung bình</td>
            <td>Luật phức tạp, tải vừa</td>
          </tr>
          <tr>
            <td>Redis Lua (SISMEMBER + GET/INCR + SADD) chặn trước, sau đó transaction Cách 1</td>
            <td>Đúng (Postgres vẫn là trọng tài)</td>
            <td>Rất cao: Postgres chỉ thấy lượt hợp lệ</td>
            <td>Cao: undo, đồng bộ khi huỷ, đối soát</td>
            <td>Tải rất lớn, DB đang gánh cả hệ thống</td>
          </tr>
        </tbody>
      </table>
      <p>
        Chi tiết Postgres: khi hai transaction chèn cùng một khoá UNIQUE, transaction sau <b>chờ</b> transaction trước kết thúc. Trước commit →
        sau nhận conflict; trước rollback → sau chèn được. Với <code>UPDATE … WHERE used {'<'} quota</code>, transaction phải chờ khoá hàng sẽ
        kiểm lại điều kiện trên bản mới nhất khi được chạy tiếp.
      </p>
      <p className="muted">
        Đơn giản hoá: số liệu tải là mô hình minh hoạ. Bỏ qua thanh toán (coi "đặt hàng" là xong). Xoá dòng usage khi huỷ đơn là một lựa chọn
        nghiệp vụ (cho dùng lại mã); nếu không muốn, giữ dòng với cột <code>cancelled_at</code> và dùng partial unique index.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Kiểm tra bằng SELECT rồi INSERT</b> (hoặc <code>findByUserAndVoucher()</code> của ORM): luôn hỏng khi song song. Dùng UNIQUE và xử
          lý <code>23505</code> / <code>ON CONFLICT</code>.
        </li>
        <li>
          <b>Tăng used ở transaction khác với đơn hàng</b>: đơn lỗi mà lượt vẫn bị trừ, hoặc ngược lại.
        </li>
        <li>
          <b>Retry không có Idempotency-Key</b>: UNIQUE chặn đúng, nhưng người dùng thấy lỗi "đã dùng mã" cho chính đơn của họ.
        </li>
        <li>
          <b>Sinh Idempotency-Key mới mỗi lần gửi lại</b>: key phải gắn với lần bấm "Đặt hàng", không gắn với từng HTTP request.
        </li>
        <li>
          <b>Huỷ đơn không có điều kiện trạng thái</b>: huỷ hai lần trả lượt hai lần. Luôn <code>WHERE status = 'placed'</code> và chỉ trả lượt
          khi được 1 dòng.
        </li>
        <li>
          <b>Đặt câu chạm hàng nóng ở đầu transaction</b>: khoá bị giữ suốt các câu sau. Để <code>UPDATE vouchers</code> cuối cùng.
        </li>
        <li>
          <b>Tin Redis là nguồn sự thật</b>: Redis mất dữ liệu khi restart/failover. Ở bài này Redis chỉ là cổng lọc; Postgres vẫn giữ UNIQUE và
          điều kiện quota.
        </li>
      </ul>

      <h2>Kiểm tra bằng tay</h2>
      <pre>
        <code>{`-- Hai cửa sổ psql: tái hiện "hai tab"
-- Cửa sổ 1                                   -- Cửa sổ 2
BEGIN;
INSERT INTO voucher_usages VALUES (501, 7, 9001)
ON CONFLICT (user_id, voucher_id) DO NOTHING;  -- INSERT 0 1
                                              BEGIN;
                                              INSERT INTO voucher_usages VALUES (501, 7, 9002)
                                              ON CONFLICT (user_id, voucher_id) DO NOTHING;
                                              -- (treo: chờ cửa sổ 1)
COMMIT;
                                              -- INSERT 0 0  → app phải ROLLBACK, trả 409

-- Lượt cuối
UPDATE vouchers SET used = 999 WHERE id = 7;
-- cửa sổ 1: BEGIN; UPDATE vouchers SET used = used + 1 WHERE id = 7 AND used < quota;  -- UPDATE 1
-- cửa sổ 2: BEGIN; UPDATE vouchers SET used = used + 1 WHERE id = 7 AND used < quota;  -- treo
-- cửa sổ 1: COMMIT;   → cửa sổ 2: UPDATE 0`}</code>
      </pre>
      <pre>
        <code>{`# 20 request song song của CÙNG một user, khác Idempotency-Key: đúng 1 cái 2xx
seq 20 | xargs -P20 -I{} curl -s -o /dev/null -w "%{http_code}\\n" -X POST \\
  -H "X-User-Id: 501" -H "Idempotency-Key: tab-{}" \\
  -d '{"voucher":"TET50","cart":"c1"}' localhost:8080/orders | sort | uniq -c

# Cùng key gửi 3 lần: cả 3 trả cùng order id
for i in 1 2 3; do curl -s -X POST -H "X-User-Id: 502" -H "Idempotency-Key: k-1" \\
  -d '{"voucher":"TET50","cart":"c1"}' localhost:8080/orders; echo; done

# k6: 8.000 user khác nhau, rồi kiểm tra
psql -c "SELECT used FROM vouchers WHERE id = 7"
psql -c "SELECT count(*) FROM voucher_usages WHERE voucher_id = 7"
psql -c "SELECT user_id, count(*) FROM voucher_usages WHERE voucher_id = 7 GROUP BY 1 HAVING count(*) > 1"

# Cách 3: Redis phải khớp Postgres
redis-cli GET voucher:TET50:used
redis-cli SCARD voucher:TET50:users`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>Vì sao "SELECT kiểm tra rồi INSERT" hỏng dù đã bọc trong transaction? Đổi sang SERIALIZABLE có giúp không, và cái giá là gì?</li>
        <li>
          <code>ON CONFLICT DO NOTHING</code> khi transaction kia chưa commit thì sao? Nếu nó rollback thì sao?
        </li>
        <li>Phân biệt "client gửi lại" và "client gửi request thứ hai". Idempotency-Key giải quyết thế nào?</li>
        <li>Huỷ đơn có mã giảm giá: làm sao để trả lượt đúng một lần, kể cả khi lệnh huỷ đến hai lần hoặc server chết giữa chừng?</li>
        <li>Mã giới hạn "tối đa 3 lần mỗi người". UNIQUE không còn dùng được, bạn làm gì?</li>
        <li>Khi nào đáng thêm Redis phía trước? Redis và Postgres lệch nhau thì ai đúng?</li>
      </ol>

      <h2>Bài tập tự làm</h2>
      <ol>
        <li>Dựng bảng như schema.sql và API <code>POST /orders</code> nhận <code>voucher</code> + header <code>Idempotency-Key</code>.</li>
        <li>Cài bản ngây thơ, viết test bắn 50 request song song cho 1 user và 50 user khi used = 990. Ghi lại số liệu sai.</li>
        <li>Cài Cách 1, chạy lại test: đúng 1 lượt / user, used dừng ở 1.000.</li>
        <li>Thêm <code>POST /orders/:id/cancel</code>, test 10 lệnh huỷ song song cho cùng một đơn: used chỉ giảm 1.</li>
        <li>Mở rộng luật "tối đa 3 lần/người" bằng bảng đếm <code>(user_id, voucher_id, count)</code> và UPDATE có điều kiện.</li>
        <li>Thêm cổng Redis, tắt Redis giữa test và chứng minh Postgres vẫn giữ đúng hai bất biến.</li>
      </ol>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/api-security/idempotency-key">Idempotency key</a> và <a href="/courses/scalability-reliability/retry-backoff">Retry &amp; backoff</a>.
        </li>
        <li>
          <a href="/courses/database/isolation-levels">Mức cô lập transaction</a>, <a href="/courses/database/write-skew">Write skew</a>,{' '}
          <a href="/courses/database/mvcc">MVCC</a>.
        </li>
        <li>
          <a href="/courses/database/db-deadlock">Deadlock trong DB</a>: khi nhiều transaction khoá nhiều hàng theo thứ tự khác nhau.
        </li>
        <li>
          <a href="/courses/scalability-reliability/redis-cache">Redis</a>, <a href="/courses/api-security/rate-limiting">Rate limiting</a>.
        </li>
        <li>
          Cùng bộ bài toán thực chiến: <a href="/courses/capstone/flash-sale">Flash sale</a>,{' '}
          <a href="/courses/capstone/ticket-booking">Đặt vé xem phim</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'voucher-redeem',
  section: 'capstone',
  order: 912,
  level: 'Junior',
  title: 'Mã giảm giá: mỗi người dùng một lần, tổng 1.000 lượt',
  short: 'Bấm đúp, hai tab, hai server: vì sao check-rồi-ghi luôn hỏng',
  summary: 'Race condition check-then-act, UNIQUE (user, voucher), bộ đếm lượt dùng nguyên tử, idempotency key và hoàn lượt khi đơn bị huỷ.',
  code: [
    { name: 'voucher', lang: 'go', source: '', variants: VOUCHER, caption: 'Code ngây thơ, 3 cách sửa, retry và huỷ đơn' },
    { name: 'schema.sql', lang: 'sql', source: SQL, caption: 'Bảng, ràng buộc và các câu SQL' },
    { name: 'voucher.lua', lang: 'text', source: LUA, caption: 'Script Lua cổng chặn trong Redis (Cách 3)' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Cách sửa',
      type: 'select',
      options: [
        { value: 'unique', label: 'Cách 1: UNIQUE + UPDATE … WHERE used < quota' },
        { value: 'forupdate', label: 'Cách 2: SELECT … FOR UPDATE hàng voucher' },
        { value: 'redis', label: 'Cách 3: Redis Lua chặn trước + Cách 1' },
      ],
    },
    { key: 'users', label: 'Số người áp mã (trong 10 giây)', type: 'range', min: 2000, max: 10000, step: 2000 },
    { key: 'retry', label: 'App tự gửi lại khi timeout', type: 'toggle' },
    { key: 'cancel', label: 'Đơn bị huỷ: hoàn lượt', type: 'toggle' },
  ],
  defaults: { strategy: 'unique', users: 8000, retry: true, cancel: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Request / API' },
    { tone: 'kernel', label: 'Postgres, khoá hàng' },
    { tone: 'dns', label: 'Redis, 409 từ chối' },
    { tone: 'ok', label: 'Lượt hợp lệ' },
    { tone: 'danger', label: 'Vượt quota, dùng 2 lần' },
  ],
};

export default lesson;
