import type { CSSProperties } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strategy = 'pg' | 'redis' | 'version';
type Kind = 'naive' | Strategy;
type Ending = 'pay' | 'abandon' | 'late';

interface Ev {
  id: number;
  t: number;
  lane: number;
  text: string;
  res?: string;
  tone: Tone;
}
/** Trạng thái ghế E8 (ghế "nóng" của bài). */
interface Hot {
  st: 'free' | 'held' | 'booked' | 'double' | 'expired';
  by: string;
}
interface Row {
  tbl: string;
  user: string;
  info: string;
  tone: Tone;
}
interface LoadT {
  kind: Kind;
  sold: number;
  double: number;
  ghost: number;
  refunds: number;
  idle: number;
  conflicts: number;
  p99: number;
}
interface S {
  head: string;
  phase: { text: string; tone: Tone };
  panel: 'timeline' | 'load' | 'compare';
  map: 'live' | 'naive' | 'fixed';
  lanes: string[];
  evs: Ev[];
  tick: number;
  hot: Hot;
  rows: Row[];
  rkey: { v: string; ttl: string } | null;
  clock: number;
  until: number | null;
  tickets: number;
  rejected: number;
  refunds: number;
  load: LoadT | null;
  caption: string;
  verdict: { text: string; tone: Tone } | null;
}

const SEATS = 96;
const ROWS = ['A', 'B', 'C', 'D', 'E', 'F'];
const COLS = 16;
const HOT = 'E8';
const fmt = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const pad = (n: number) => String(n).padStart(2, '0');
/** Giây kể từ 19:00:00 → "19:mm:ss". */
const clk = (sec: number) => `${19 + Math.floor(sec / 3600)}:${pad(Math.floor((sec % 3600) / 60))}:${pad(sec % 60)}`;
const isBooked = (r: number, c: number) => (r * 7 + c * 3) % 5 === 0;

const KIND_NAME: Record<Kind, string> = {
  naive: 'Ngây thơ: SELECT rồi UPDATE',
  pg: 'Cách 1: seat_holds + expires_at',
  redis: 'Cách 2: Redis SET NX PX',
  version: 'Cách 3: optimistic version',
};

/** Tỉ lệ khách thanh toán lâu hơn thời gian giữ (OTP ngân hàng, ví điện tử chậm…): số minh hoạ. */
const LATE_RATE: Record<number, number> = { 5: 0.08, 10: 0.01, 15: 0.002 };

function loadStats(kind: Kind, holdMin: number): LoadT {
  const late = Math.round(SEATS * (LATE_RATE[holdMin] ?? 0.01));
  const base = { kind, sold: SEATS, double: 0, ghost: 0, refunds: late, idle: 40 * holdMin, conflicts: 900 };
  switch (kind) {
    case 'naive':
      return { ...base, sold: 85, double: 7, ghost: 18, refunds: 0, idle: 18 * 120, conflicts: 0, p99: 10 };
    case 'pg':
      return { ...base, p99: 12 };
    case 'redis':
      return { ...base, p99: 4 };
    case 'version':
      return { ...base, p99: 16, conflicts: 960 };
  }
}

/* ---------------- Code ---------------- */

const BOOKING: CodeFile['variants'] = {
  go: {
    file: 'booking.go',
    source: `// booking.go: giữ ghế 10 phút & xác nhận vé (pgx v5 + go-redis v9)
const holdFor = 10 * time.Minute

// ❌ Code ngây thơ: đọc trạng thái ghế rồi mới giữ, không có hạn giữ
func holdNaive(ctx context.Context, show, seat string, user int64) error { «naive»
	var status string
	db.QueryRow(ctx, "SELECT status FROM seats WHERE show_id = $1 AND seat_id = $2", show, seat).Scan(&status) «nRead»
	if status != "available" { «nCheck»
		return ErrSeatTaken «nCheck»
	}
	_, err := db.Exec(ctx, "UPDATE seats SET status = 'held', held_by = $3 WHERE show_id = $1 AND seat_id = $2", show, seat, user) «nHold»
	return err
}
func confirmNaive(ctx context.Context, show, seat string, user int64, payID string) error { «nConfirm»
	_, err := db.Exec(ctx, "INSERT INTO bookings (show_id, seat_id, user_id, payment_id) VALUES ($1, $2, $3, $4)", «nConfirm»
		show, seat, user, payID) // không kiểm tra gì: ai trả tiền cũng có vé «nConfirm»
	return err
}

// ✅ Cách 1: seat_holds có PRIMARY KEY (show_id, seat_id) + expires_at
func holdPG(ctx context.Context, show, seat string, user int64) error { «pg»
	var until time.Time
	err := db.QueryRow(ctx, \`INSERT INTO seat_holds (show_id, seat_id, user_id, expires_at) «pgHold»
		VALUES ($1, $2, $3, now() + interval '10 minutes') «pgHold»
		ON CONFLICT (show_id, seat_id) DO UPDATE «pgHold»
		SET user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at «pgHold»
		WHERE seat_holds.expires_at < now() -- chỉ lấy lại được hold ĐÃ hết hạn «pgHold»
		RETURNING expires_at\`, show, seat, user).Scan(&until) «pgHold»
	if errors.Is(err, pgx.ErrNoRows) { «pgTaken»
		return ErrSeatTaken // 0 dòng: người khác đang giữ, còn hạn «pgTaken»
	}
	return err
}
func confirmPG(ctx context.Context, show, seat string, user int64, payID string) error { «pgConfirm»
	tag, err := db.Exec(ctx, \`WITH h AS ( «pgConfirm»
		DELETE FROM seat_holds WHERE show_id = $1 AND seat_id = $2 «pgConfirm»
		AND user_id = $3 AND expires_at > now() RETURNING show_id, seat_id, user_id) «pgConfirm»
		INSERT INTO bookings (show_id, seat_id, user_id, payment_id) «pgConfirm»
		SELECT show_id, seat_id, user_id, $4 FROM h\`, show, seat, user, payID) «pgConfirm»
	if err == nil && tag.RowsAffected() == 0 { «pgLate»
		return refund(ctx, payID) // hold hết hạn / đã về tay người khác «pgLate»
	}
	return err
}

// ✅ Cách 2: Redis SET NX PX: key tự biến mất sau 10 phút
func holdRedis(ctx context.Context, show, seat string, user int64) error { «rd»
	ok, err := rdb.SetNX(ctx, "hold:"+show+":"+seat, user, holdFor).Result() // SET … NX PX 600000 «rdHold»
	if err != nil {
		return err
	}
	if !ok { «rdTaken»
		return ErrSeatTaken // key đã có: người khác đang giữ «rdTaken»
	}
	return nil
}
var markSoldIfMine = redis.NewScript(\`if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('SET', KEYS[1], 'sold') return 1 end return 0\`)

func confirmRedis(ctx context.Context, show, seat string, user int64, payID string) error { «rdConfirm»
	n, _ := markSoldIfMine.Run(ctx, rdb, []string{"hold:" + show + ":" + seat}, user).Int() // GET == mình → ghi 'sold', bỏ TTL «rdConfirm»
	if n == 0 { «rdLate»
		return refund(ctx, payID) // TTL đã hết, hoặc key là của người khác «rdLate»
	}
	_, err := db.Exec(ctx, "INSERT INTO bookings (show_id, seat_id, user_id, payment_id) VALUES ($1, $2, $3, $4)", «rdBook»
		show, seat, user, payID) // UNIQUE (show_id, seat_id): chặn nếu Redis từng mất key «rdBook»
	return err
}

// ✅ Cách 3: optimistic locking bằng cột version
func holdVersion(ctx context.Context, show, seat string, user int64) error { «ver»
	var status string
	var version int
	var until *time.Time
	db.QueryRow(ctx, "SELECT status, version, hold_until FROM seats WHERE show_id = $1 AND seat_id = $2", show, seat). «vRead»
		Scan(&status, &version, &until) «vRead»
	if status == "booked" || (status == "held" && until.After(time.Now())) {
		return ErrSeatTaken
	}
	tag, err := db.Exec(ctx, \`UPDATE seats SET status = 'held', held_by = $3, «vHold»
		hold_until = now() + interval '10 minutes', version = version + 1 «vHold»
		WHERE show_id = $1 AND seat_id = $2 AND version = $4\`, show, seat, user, version) «vHold»
	if err == nil && tag.RowsAffected() == 0 { «vTaken»
		return ErrSeatTaken // version đã đổi: ai đó vừa ghi trước mình «vTaken»
	}
	return err
}
func confirmVersion(ctx context.Context, show, seat string, user int64, payID string) error { «vConfirm»
	tag, err := db.Exec(ctx, \`WITH s AS ( «vConfirm»
		UPDATE seats SET status = 'booked', version = version + 1 «vConfirm»
		WHERE show_id = $1 AND seat_id = $2 AND held_by = $3 AND status = 'held' AND hold_until > now() «vConfirm»
		RETURNING show_id, seat_id) «vConfirm»
		INSERT INTO bookings (show_id, seat_id, user_id, payment_id) SELECT show_id, seat_id, $3, $4 FROM s\`, «vConfirm»
		show, seat, user, payID) «vConfirm»
	if err == nil && tag.RowsAffected() == 0 { «vLate»
		return refund(ctx, payID) // hết giờ giữ / ghế đã về tay người khác «vLate»
	}
	return err
}
// Job mỗi 30 giây: nhả ghế giữ quá hạn để sơ đồ ghế hiện đúng
func releaseExpired(ctx context.Context) error { «vJob»
	_, err := db.Exec(ctx, \`UPDATE seats SET status = 'available', held_by = NULL, hold_until = NULL, «vJob»
		version = version + 1 WHERE status = 'held' AND hold_until < now()\`) «vJob»
	return err
}
`,
  },
  node: {
    file: 'booking.ts',
    source: `// booking.ts: giữ ghế 10 phút & xác nhận vé (pg + ioredis)
const HOLD_MS = 10 * 60 * 1000;

// ❌ Code ngây thơ: đọc trạng thái ghế rồi mới giữ, không có hạn giữ
async function holdNaive(show: string, seat: string, user: number) { «naive»
  const { rows } = await db.query( «nRead»
    "SELECT status FROM seats WHERE show_id = $1 AND seat_id = $2", [show, seat]); «nRead»
  if (rows[0].status !== "available") throw new SeatTaken(); «nCheck»
  await db.query("UPDATE seats SET status = 'held', held_by = $3 WHERE show_id = $1 AND seat_id = $2", «nHold»
    [show, seat, user]); «nHold»
}
async function confirmNaive(show: string, seat: string, user: number, payId: string) { «nConfirm»
  await db.query("INSERT INTO bookings (show_id, seat_id, user_id, payment_id) VALUES ($1, $2, $3, $4)", «nConfirm»
    [show, seat, user, payId]); // không kiểm tra gì: ai trả tiền cũng có vé «nConfirm»
}

// ✅ Cách 1: seat_holds có PRIMARY KEY (show_id, seat_id) + expires_at
async function holdPg(show: string, seat: string, user: number) { «pg»
  const r = await db.query(\`INSERT INTO seat_holds (show_id, seat_id, user_id, expires_at) «pgHold»
      VALUES ($1, $2, $3, now() + interval '10 minutes') «pgHold»
    ON CONFLICT (show_id, seat_id) DO UPDATE «pgHold»
      SET user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at «pgHold»
      WHERE seat_holds.expires_at < now() -- chỉ lấy lại được hold ĐÃ hết hạn «pgHold»
    RETURNING expires_at\`, [show, seat, user]); «pgHold»
  if (r.rowCount === 0) throw new SeatTaken(); // người khác đang giữ, còn hạn «pgTaken»
  return r.rows[0].expires_at;
}
async function confirmPg(show: string, seat: string, user: number, payId: string) { «pgConfirm»
  const r = await db.query(\`WITH h AS ( «pgConfirm»
      DELETE FROM seat_holds WHERE show_id = $1 AND seat_id = $2 «pgConfirm»
        AND user_id = $3 AND expires_at > now() RETURNING show_id, seat_id, user_id) «pgConfirm»
    INSERT INTO bookings (show_id, seat_id, user_id, payment_id) «pgConfirm»
    SELECT show_id, seat_id, user_id, $4 FROM h\`, [show, seat, user, payId]); «pgConfirm»
  if (r.rowCount === 0) await refund(payId); // hold hết hạn / đã về tay người khác «pgLate»
}

// ✅ Cách 2: Redis SET NX PX: key tự biến mất sau 10 phút
async function holdRedis(show: string, seat: string, user: number) { «rd»
  const ok = await redis.set(\`hold:\${show}:\${seat}\`, String(user), "PX", HOLD_MS, "NX"); «rdHold»
  if (ok !== "OK") throw new SeatTaken(); // key đã có: người khác đang giữ «rdTaken»
}
const MARK_SOLD_IF_MINE = "if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('SET', KEYS[1], 'sold') return 1 end return 0";
async function confirmRedis(show: string, seat: string, user: number, payId: string) { «rdConfirm»
  const mine = await redis.eval(MARK_SOLD_IF_MINE, 1, \`hold:\${show}:\${seat}\`, String(user)); // GET == mình → ghi 'sold', bỏ TTL «rdConfirm»
  if (mine === 0) return refund(payId); // TTL đã hết, hoặc key là của người khác «rdLate»
  await db.query("INSERT INTO bookings (show_id, seat_id, user_id, payment_id) VALUES ($1, $2, $3, $4)", «rdBook»
    [show, seat, user, payId]); // UNIQUE (show_id, seat_id): chặn nếu Redis từng mất key «rdBook»
}

// ✅ Cách 3: optimistic locking bằng cột version
async function holdVersion(show: string, seat: string, user: number) { «ver»
  const { rows: [s] } = await db.query( «vRead»
    "SELECT status, version, hold_until FROM seats WHERE show_id = $1 AND seat_id = $2", [show, seat]); «vRead»
  if (s.status === "booked" || (s.status === "held" && s.hold_until > new Date())) throw new SeatTaken();
  const r = await db.query(\`UPDATE seats SET status = 'held', held_by = $3, «vHold»
      hold_until = now() + interval '10 minutes', version = version + 1 «vHold»
    WHERE show_id = $1 AND seat_id = $2 AND version = $4\`, [show, seat, user, s.version]); «vHold»
  if (r.rowCount === 0) throw new SeatTaken(); // version đã đổi: ai đó vừa ghi trước mình «vTaken»
}
async function confirmVersion(show: string, seat: string, user: number, payId: string) { «vConfirm»
  const r = await db.query(\`WITH s AS ( «vConfirm»
      UPDATE seats SET status = 'booked', version = version + 1 «vConfirm»
      WHERE show_id = $1 AND seat_id = $2 AND held_by = $3 «vConfirm»
        AND status = 'held' AND hold_until > now() RETURNING show_id, seat_id) «vConfirm»
    INSERT INTO bookings (show_id, seat_id, user_id, payment_id) SELECT show_id, seat_id, $3, $4 FROM s\`, «vConfirm»
    [show, seat, user, payId]); «vConfirm»
  if (r.rowCount === 0) await refund(payId); // hết giờ giữ / ghế đã về tay người khác «vLate»
}
// Job mỗi 30 giây: nhả ghế giữ quá hạn để sơ đồ ghế hiện đúng
async function releaseExpired() { «vJob»
  await db.query(\`UPDATE seats SET status = 'available', held_by = NULL, hold_until = NULL, «vJob»
    version = version + 1 WHERE status = 'held' AND hold_until < now()\`); «vJob»
}
`,
  },
  java: {
    file: 'BookingService.java',
    source: `// BookingService.java: giữ ghế 10 phút & xác nhận vé (Spring Boot + JdbcTemplate + Spring Data Redis)
@Service
class BookingService {
  @Autowired JdbcTemplate jdbc;
  @Autowired StringRedisTemplate redis;
  static final Duration HOLD = Duration.ofMinutes(10);

  // ❌ Code ngây thơ: đọc trạng thái ghế rồi mới giữ, không có hạn giữ
  void holdNaive(String show, String seat, long user) { «naive»
    String status = jdbc.queryForObject("SELECT status FROM seats WHERE show_id = ? AND seat_id = ?", «nRead»
        String.class, show, seat); «nRead»
    if (!"available".equals(status)) throw new SeatTakenException(); «nCheck»
    jdbc.update("UPDATE seats SET status = 'held', held_by = ? WHERE show_id = ? AND seat_id = ?", user, show, seat); «nHold»
  }
  void confirmNaive(String show, String seat, long user, String payId) { «nConfirm»
    jdbc.update("INSERT INTO bookings (show_id, seat_id, user_id, payment_id) VALUES (?, ?, ?, ?)", «nConfirm»
        show, seat, user, payId); // không kiểm tra gì: ai trả tiền cũng có vé «nConfirm»
  }

  // ✅ Cách 1: seat_holds có PRIMARY KEY (show_id, seat_id) + expires_at
  void holdPg(String show, String seat, long user) { «pg»
    List<Timestamp> r = jdbc.queryForList(""" «pgHold»
        INSERT INTO seat_holds (show_id, seat_id, user_id, expires_at) «pgHold»
        VALUES (?, ?, ?, now() + interval '10 minutes') «pgHold»
        ON CONFLICT (show_id, seat_id) DO UPDATE «pgHold»
          SET user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at «pgHold»
          WHERE seat_holds.expires_at < now() -- chỉ lấy lại được hold ĐÃ hết hạn «pgHold»
        RETURNING expires_at""", Timestamp.class, show, seat, user); «pgHold»
    if (r.isEmpty()) throw new SeatTakenException(); // 0 dòng: người khác đang giữ, còn hạn «pgTaken»
  }
  void confirmPg(String show, String seat, long user, String payId) { «pgConfirm»
    int n = jdbc.update(""" «pgConfirm»
        WITH h AS (DELETE FROM seat_holds WHERE show_id = ? AND seat_id = ? «pgConfirm»
                     AND user_id = ? AND expires_at > now() RETURNING show_id, seat_id, user_id) «pgConfirm»
        INSERT INTO bookings (show_id, seat_id, user_id, payment_id) «pgConfirm»
        SELECT show_id, seat_id, user_id, ? FROM h""", show, seat, user, payId); «pgConfirm»
    if (n == 0) payments.refund(payId); // hold hết hạn / đã về tay người khác «pgLate»
  }

  // ✅ Cách 2: Redis SET NX PX: key tự biến mất sau 10 phút
  void holdRedis(String show, String seat, long user) { «rd»
    Boolean ok = redis.opsForValue().setIfAbsent("hold:" + show + ":" + seat, String.valueOf(user), HOLD); // SET NX PX «rdHold»
    if (!Boolean.TRUE.equals(ok)) throw new SeatTakenException(); // key đã có: người khác đang giữ «rdTaken»
  }
  static final RedisScript<Long> MARK_SOLD_IF_MINE = RedisScript.of(
      "if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('SET', KEYS[1], 'sold') return 1 end return 0", Long.class);
  void confirmRedis(String show, String seat, long user, String payId) { «rdConfirm»
    Long mine = redis.execute(MARK_SOLD_IF_MINE, List.of("hold:" + show + ":" + seat), String.valueOf(user)); // GET == mình → ghi 'sold', bỏ TTL «rdConfirm»
    if (mine == 0) { payments.refund(payId); return; } // TTL đã hết, hoặc key là của người khác «rdLate»
    jdbc.update("INSERT INTO bookings (show_id, seat_id, user_id, payment_id) VALUES (?, ?, ?, ?)", «rdBook»
        show, seat, user, payId); // UNIQUE (show_id, seat_id): chặn nếu Redis từng mất key «rdBook»
  }

  // ✅ Cách 3: optimistic locking bằng cột version
  void holdVersion(String show, String seat, long user) { «ver»
    Seat s = jdbc.queryForObject("SELECT status, version, hold_until FROM seats WHERE show_id = ? AND seat_id = ?", «vRead»
        SEAT_ROW, show, seat); «vRead»
    if (s.booked() || s.heldAndNotExpired()) throw new SeatTakenException();
    int n = jdbc.update(""" «vHold»
        UPDATE seats SET status = 'held', held_by = ?, hold_until = now() + interval '10 minutes', «vHold»
               version = version + 1 «vHold»
        WHERE show_id = ? AND seat_id = ? AND version = ?""", user, show, seat, s.version()); «vHold»
    if (n == 0) throw new SeatTakenException(); // version đã đổi: ai đó vừa ghi trước mình «vTaken»
  }
  void confirmVersion(String show, String seat, long user, String payId) { «vConfirm»
    int n = jdbc.update(""" «vConfirm»
        WITH s AS (UPDATE seats SET status = 'booked', version = version + 1 «vConfirm»
                   WHERE show_id = ? AND seat_id = ? AND held_by = ? «vConfirm»
                     AND status = 'held' AND hold_until > now() RETURNING show_id, seat_id, held_by) «vConfirm»
        INSERT INTO bookings (show_id, seat_id, user_id, payment_id) «vConfirm»
        SELECT show_id, seat_id, held_by, ? FROM s""", show, seat, user, payId); «vConfirm»
    if (n == 0) payments.refund(payId); // hết giờ giữ / ghế đã về tay người khác «vLate»
  }
  @Scheduled(fixedDelay = 30_000) // nhả ghế giữ quá hạn để sơ đồ ghế hiện đúng «vJob»
  void releaseExpired() {
    jdbc.update("UPDATE seats SET status = 'available', held_by = NULL, hold_until = NULL, " + «vJob»
        "version = version + 1 WHERE status = 'held' AND hold_until < now()"); «vJob»
  }
}
`,
  },
  csharp: {
    file: 'BookingService.cs',
    source: `// BookingService.cs: giữ ghế 10 phút & xác nhận vé (Npgsql + Dapper + StackExchange.Redis)
public class BookingService(NpgsqlDataSource db, IDatabase redis, Payments payments)
{
    static readonly TimeSpan Hold = TimeSpan.FromMinutes(10);

    // ❌ Code ngây thơ: đọc trạng thái ghế rồi mới giữ, không có hạn giữ
    public async Task HoldNaive(string show, string seat, long user) { «naive»
        await using var c = await db.OpenConnectionAsync();
        var status = await c.ExecuteScalarAsync<string>( «nRead»
            "SELECT status FROM seats WHERE show_id = @show AND seat_id = @seat", new { show, seat }); «nRead»
        if (status != "available") throw new SeatTakenException(); «nCheck»
        await c.ExecuteAsync("UPDATE seats SET status = 'held', held_by = @user WHERE show_id = @show AND seat_id = @seat", «nHold»
            new { show, seat, user }); «nHold»
    }
    public async Task ConfirmNaive(string show, string seat, long user, string payId) { «nConfirm»
        await using var c = await db.OpenConnectionAsync();
        await c.ExecuteAsync("INSERT INTO bookings (show_id, seat_id, user_id, payment_id) VALUES (@show, @seat, @user, @payId)", «nConfirm»
            new { show, seat, user, payId }); // không kiểm tra gì: ai trả tiền cũng có vé «nConfirm»
    }

    // ✅ Cách 1: seat_holds có PRIMARY KEY (show_id, seat_id) + expires_at
    public async Task HoldPg(string show, string seat, long user) { «pg»
        await using var c = await db.OpenConnectionAsync();
        var until = await c.QuerySingleOrDefaultAsync<DateTime?>(""" «pgHold»
            INSERT INTO seat_holds (show_id, seat_id, user_id, expires_at) «pgHold»
            VALUES (@show, @seat, @user, now() + interval '10 minutes') «pgHold»
            ON CONFLICT (show_id, seat_id) DO UPDATE «pgHold»
              SET user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at «pgHold»
              WHERE seat_holds.expires_at < now() -- chỉ lấy lại được hold ĐÃ hết hạn «pgHold»
            RETURNING expires_at """, new { show, seat, user }); «pgHold»
        if (until is null) throw new SeatTakenException(); // 0 dòng: người khác đang giữ, còn hạn «pgTaken»
    }
    public async Task ConfirmPg(string show, string seat, long user, string payId) { «pgConfirm»
        await using var c = await db.OpenConnectionAsync();
        var n = await c.ExecuteAsync(""" «pgConfirm»
            WITH h AS (DELETE FROM seat_holds WHERE show_id = @show AND seat_id = @seat «pgConfirm»
                         AND user_id = @user AND expires_at > now() RETURNING show_id, seat_id, user_id) «pgConfirm»
            INSERT INTO bookings (show_id, seat_id, user_id, payment_id) «pgConfirm»
            SELECT show_id, seat_id, user_id, @payId FROM h """, new { show, seat, user, payId }); «pgConfirm»
        if (n == 0) await payments.Refund(payId); // hold hết hạn / đã về tay người khác «pgLate»
    }

    // ✅ Cách 2: Redis SET NX PX: key tự biến mất sau 10 phút
    public async Task HoldRedis(string show, string seat, long user) { «rd»
        var ok = await redis.StringSetAsync($"hold:{show}:{seat}", user, Hold, When.NotExists); // SET NX PX «rdHold»
        if (!ok) throw new SeatTakenException(); // key đã có: người khác đang giữ «rdTaken»
    }
    const string MarkSoldIfMine = "if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('SET', KEYS[1], 'sold') return 1 end return 0";
    public async Task ConfirmRedis(string show, string seat, long user, string payId) { «rdConfirm»
        var mine = (long)await redis.ScriptEvaluateAsync(MarkSoldIfMine, new RedisKey[] { $"hold:{show}:{seat}" }, new RedisValue[] { user }); // GET == mình → ghi 'sold', bỏ TTL «rdConfirm»
        if (mine == 0) { await payments.Refund(payId); return; } // TTL đã hết, hoặc key là của người khác «rdLate»
        await using var c = await db.OpenConnectionAsync();
        await c.ExecuteAsync("INSERT INTO bookings (show_id, seat_id, user_id, payment_id) VALUES (@show, @seat, @user, @payId)", «rdBook»
            new { show, seat, user, payId }); // UNIQUE (show_id, seat_id): chặn nếu Redis từng mất key «rdBook»
    }

    // ✅ Cách 3: optimistic locking bằng cột version
    public async Task HoldVersion(string show, string seat, long user) { «ver»
        await using var c = await db.OpenConnectionAsync();
        var s = await c.QuerySingleAsync<Seat>( «vRead»
            "SELECT status, version, hold_until FROM seats WHERE show_id = @show AND seat_id = @seat", new { show, seat }); «vRead»
        if (s.Status == "booked" || (s.Status == "held" && s.HoldUntil > DateTime.UtcNow)) throw new SeatTakenException();
        var n = await c.ExecuteAsync(""" «vHold»
            UPDATE seats SET status = 'held', held_by = @user, hold_until = now() + interval '10 minutes', «vHold»
                   version = version + 1 «vHold»
            WHERE show_id = @show AND seat_id = @seat AND version = @v """, new { show, seat, user, v = s.Version }); «vHold»
        if (n == 0) throw new SeatTakenException(); // version đã đổi: ai đó vừa ghi trước mình «vTaken»
    }
    public async Task ConfirmVersion(string show, string seat, long user, string payId) { «vConfirm»
        await using var c = await db.OpenConnectionAsync();
        var n = await c.ExecuteAsync(""" «vConfirm»
            WITH s AS (UPDATE seats SET status = 'booked', version = version + 1 «vConfirm»
                       WHERE show_id = @show AND seat_id = @seat AND held_by = @user «vConfirm»
                         AND status = 'held' AND hold_until > now() RETURNING show_id, seat_id) «vConfirm»
            INSERT INTO bookings (show_id, seat_id, user_id, payment_id) «vConfirm»
            SELECT show_id, seat_id, @user, @payId FROM s """, new { show, seat, user, payId }); «vConfirm»
        if (n == 0) await payments.Refund(payId); // hết giờ giữ / ghế đã về tay người khác «vLate»
    }
    // BackgroundService gọi mỗi 30 giây: nhả ghế giữ quá hạn
    public async Task ReleaseExpired() { «vJob»
        await using var c = await db.OpenConnectionAsync();
        await c.ExecuteAsync("UPDATE seats SET status = 'available', held_by = NULL, hold_until = NULL, " + «vJob»
            "version = version + 1 WHERE status = 'held' AND hold_until < now()"); «vJob»
    }
}
`,
  },
  rust: {
    file: 'booking.rs',
    source: `// booking.rs: giữ ghế 10 phút & xác nhận vé (sqlx + redis-rs)
const HOLD_MS: u64 = 10 * 60 * 1000;

// ❌ Code ngây thơ: đọc trạng thái ghế rồi mới giữ, không có hạn giữ
async fn hold_naive(db: &PgPool, show: &str, seat: &str, user: i64) -> Result<(), AppError> { «naive»
    let status: String = sqlx::query_scalar("SELECT status FROM seats WHERE show_id = $1 AND seat_id = $2") «nRead»
        .bind(show).bind(seat).fetch_one(db).await?; «nRead»
    if status != "available" { return Err(AppError::SeatTaken); } «nCheck»
    sqlx::query("UPDATE seats SET status = 'held', held_by = $3 WHERE show_id = $1 AND seat_id = $2") «nHold»
        .bind(show).bind(seat).bind(user).execute(db).await?; «nHold»
    Ok(())
}
async fn confirm_naive(db: &PgPool, show: &str, seat: &str, user: i64, pay_id: &str) -> sqlx::Result<()> { «nConfirm»
    sqlx::query("INSERT INTO bookings (show_id, seat_id, user_id, payment_id) VALUES ($1, $2, $3, $4)") «nConfirm»
        .bind(show).bind(seat).bind(user).bind(pay_id).execute(db).await?; // ai trả tiền cũng có vé «nConfirm»
    Ok(())
}

// ✅ Cách 1: seat_holds có PRIMARY KEY (show_id, seat_id) + expires_at
async fn hold_pg(db: &PgPool, show: &str, seat: &str, user: i64) -> Result<(), AppError> { «pg»
    let until: Option<DateTime<Utc>> = sqlx::query_scalar( «pgHold»
        "INSERT INTO seat_holds (show_id, seat_id, user_id, expires_at) \\ «pgHold»
         VALUES ($1, $2, $3, now() + interval '10 minutes') \\ «pgHold»
         ON CONFLICT (show_id, seat_id) DO UPDATE \\ «pgHold»
         SET user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at \\ «pgHold»
         WHERE seat_holds.expires_at < now() RETURNING expires_at") // chỉ lấy lại được hold ĐÃ hết hạn «pgHold»
        .bind(show).bind(seat).bind(user).fetch_optional(db).await?; «pgHold»
    if until.is_none() { return Err(AppError::SeatTaken); } // 0 dòng: người khác đang giữ, còn hạn «pgTaken»
    Ok(())
}
async fn confirm_pg(db: &PgPool, show: &str, seat: &str, user: i64, pay_id: &str) -> Result<(), AppError> { «pgConfirm»
    let r = sqlx::query("WITH h AS (DELETE FROM seat_holds WHERE show_id = $1 AND seat_id = $2 \\ «pgConfirm»
          AND user_id = $3 AND expires_at > now() RETURNING show_id, seat_id, user_id) \\ «pgConfirm»
        INSERT INTO bookings (show_id, seat_id, user_id, payment_id) SELECT show_id, seat_id, user_id, $4 FROM h") «pgConfirm»
        .bind(show).bind(seat).bind(user).bind(pay_id).execute(db).await?; «pgConfirm»
    if r.rows_affected() == 0 { refund(pay_id).await?; } // hold hết hạn / đã về tay người khác «pgLate»
    Ok(())
}

// ✅ Cách 2: Redis SET NX PX: key tự biến mất sau 10 phút
async fn hold_redis(con: &mut MultiplexedConnection, show: &str, seat: &str, user: i64) -> Result<(), AppError> { «rd»
    let ok: Option<String> = redis::cmd("SET").arg(format!("hold:{show}:{seat}")).arg(user) «rdHold»
        .arg("NX").arg("PX").arg(HOLD_MS).query_async(con).await?; // SET … NX PX 600000 «rdHold»
    if ok.is_none() { return Err(AppError::SeatTaken); } // key đã có: người khác đang giữ «rdTaken»
    Ok(())
}
static MARK_SOLD_IF_MINE: Lazy<redis::Script> = Lazy::new(|| redis::Script::new(
    "if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('SET', KEYS[1], 'sold') return 1 end return 0"));
async fn confirm_redis(st: &App, show: &str, seat: &str, user: i64, pay_id: &str) -> Result<(), AppError> { «rdConfirm»
    let mine: i64 = MARK_SOLD_IF_MINE.key(format!("hold:{show}:{seat}")).arg(user) «rdConfirm»
        .invoke_async(&mut st.redis.clone()).await?; // GET == mình → ghi 'sold', bỏ TTL «rdConfirm»
    if mine == 0 { return refund(pay_id).await; } // TTL đã hết, hoặc key là của người khác «rdLate»
    sqlx::query("INSERT INTO bookings (show_id, seat_id, user_id, payment_id) VALUES ($1, $2, $3, $4)") «rdBook»
        .bind(show).bind(seat).bind(user).bind(pay_id).execute(&st.db).await?; // UNIQUE chặn nếu Redis mất key «rdBook»
    Ok(())
}

// ✅ Cách 3: optimistic locking bằng cột version
async fn hold_version(db: &PgPool, show: &str, seat: &str, user: i64) -> Result<(), AppError> { «ver»
    let s: Seat = sqlx::query_as("SELECT status, version, hold_until FROM seats WHERE show_id = $1 AND seat_id = $2") «vRead»
        .bind(show).bind(seat).fetch_one(db).await?; «vRead»
    if s.is_booked() || s.is_held_now() { return Err(AppError::SeatTaken); }
    let r = sqlx::query("UPDATE seats SET status = 'held', held_by = $3, \\ «vHold»
        hold_until = now() + interval '10 minutes', version = version + 1 \\ «vHold»
        WHERE show_id = $1 AND seat_id = $2 AND version = $4") «vHold»
        .bind(show).bind(seat).bind(user).bind(s.version).execute(db).await?; «vHold»
    if r.rows_affected() == 0 { return Err(AppError::SeatTaken); } // version đã đổi: ai đó vừa ghi trước «vTaken»
    Ok(())
}
async fn confirm_version(db: &PgPool, show: &str, seat: &str, user: i64, pay_id: &str) -> Result<(), AppError> { «vConfirm»
    let r = sqlx::query("WITH s AS (UPDATE seats SET status = 'booked', version = version + 1 \\ «vConfirm»
          WHERE show_id = $1 AND seat_id = $2 AND held_by = $3 \\ «vConfirm»
            AND status = 'held' AND hold_until > now() RETURNING show_id, seat_id) \\ «vConfirm»
        INSERT INTO bookings (show_id, seat_id, user_id, payment_id) SELECT show_id, seat_id, $3, $4 FROM s") «vConfirm»
        .bind(show).bind(seat).bind(user).bind(pay_id).execute(db).await?; «vConfirm»
    if r.rows_affected() == 0 { refund(pay_id).await?; } // hết giờ giữ / ghế đã về tay người khác «vLate»
    Ok(())
}
// tokio::spawn + interval 30 giây: nhả ghế giữ quá hạn
async fn release_expired(db: &PgPool) -> sqlx::Result<()> { «vJob»
    sqlx::query("UPDATE seats SET status = 'available', held_by = NULL, hold_until = NULL, \\ «vJob»
        version = version + 1 WHERE status = 'held' AND hold_until < now()").execute(db).await?; «vJob»
    Ok(())
}
`,
  },
};

const SQL = `-- schema.sql (PostgreSQL 16)
-- Ghế của từng suất chiếu (bản ngây thơ và Cách 3 dùng bảng này)
CREATE TABLE seats (
  show_id    text   NOT NULL,
  seat_id    text   NOT NULL,                       -- 'E8'
  status     text   NOT NULL DEFAULT 'available',   -- available | held | booked
  held_by    bigint,
  hold_until timestamptz,
  version    int    NOT NULL DEFAULT 0,             -- Cách 3
  PRIMARY KEY (show_id, seat_id)
);
-- Vé đã thanh toán
CREATE TABLE bookings (
  id         bigserial PRIMARY KEY,
  show_id    text   NOT NULL,
  seat_id    text   NOT NULL,
  user_id    bigint NOT NULL,
  payment_id text   NOT NULL UNIQUE
);

-- ❌ Ngây thơ: đọc rồi mới ghi, không có hạn giữ
SELECT status FROM seats WHERE show_id = 'S1' AND seat_id = 'E8';
UPDATE seats SET status = 'held', held_by = 1001 WHERE show_id = 'S1' AND seat_id = 'E8';

-- Chốt chặn cuối cho MỌI cách: một ghế một vé
ALTER TABLE bookings ADD CONSTRAINT one_ticket_per_seat UNIQUE (show_id, seat_id);

-- ✅ Cách 1: mỗi ghế tối đa MỘT dòng giữ chỗ, có hạn
CREATE TABLE seat_holds (
  show_id    text        NOT NULL,
  seat_id    text        NOT NULL,
  user_id    bigint      NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (show_id, seat_id)
);
INSERT INTO seat_holds (show_id, seat_id, user_id, expires_at)
VALUES ('S1', 'E8', 1001, now() + interval '10 minutes')
ON CONFLICT (show_id, seat_id) DO UPDATE
  SET user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at
  WHERE seat_holds.expires_at < now()                -- chỉ lấy lại hold ĐÃ hết hạn
RETURNING user_id;                                   -- 0 dòng = người khác đang giữ

-- Xác nhận sau thanh toán: xoá hold CÒN HẠN của mình + ghi vé, trong 1 câu
WITH h AS (
  DELETE FROM seat_holds
  WHERE show_id = 'S1' AND seat_id = 'E8' AND user_id = 1001 AND expires_at > now()
  RETURNING show_id, seat_id, user_id
)
INSERT INTO bookings (show_id, seat_id, user_id, payment_id)
SELECT show_id, seat_id, user_id, 'pay_77' FROM h;   -- 0 dòng = trễ hạn → hoàn tiền

-- Sơ đồ ghế: hold đã hết hạn coi như ghế trống
SELECT seat_id, 'held' AS st FROM seat_holds WHERE show_id = 'S1' AND expires_at > now()
UNION ALL
SELECT seat_id, 'booked' FROM bookings WHERE show_id = 'S1';
-- Dọn rác định kỳ (không ảnh hưởng tính đúng)
DELETE FROM seat_holds WHERE expires_at < now() - interval '1 hour';

-- ✅ Cách 3: optimistic locking bằng version
SELECT status, version, hold_until FROM seats WHERE show_id = 'S1' AND seat_id = 'E8';
UPDATE seats SET status = 'held', held_by = 1001,
       hold_until = now() + interval '10 minutes', version = version + 1
WHERE show_id = 'S1' AND seat_id = 'E8' AND version = 7;   -- 0 dòng = ai đó vừa ghi
-- Job nhả ghế quá hạn, mỗi 30 giây
UPDATE seats SET status = 'available', held_by = NULL, hold_until = NULL, version = version + 1
WHERE status = 'held' AND hold_until < now();
CREATE INDEX seats_held_until ON seats (hold_until) WHERE status = 'held';

-- Kiểm tra: ghế nào có 2 vé? (phải luôn rỗng)
SELECT show_id, seat_id, count(*) FROM bookings GROUP BY 1, 2 HAVING count(*) > 1;
`;

const lineOf = (src: string, needle: string) => src.split('\n').findIndex((l) => l.includes(needle)) + 1;
const Q = (needle: string, end?: string) => `schema.sql:${lineOf(SQL, needle)}${end ? `-${lineOf(SQL, end)}` : ''}`;

/* ---------------- Kịch bản ---------------- */

const LANES = ['A · user 1001 · api-1', 'B · user 2002 · api-2', 'PSP / job nền'];

function build(inputs: Record<string, unknown>) {
  const strategy: Strategy = inputs.strategy === 'redis' || inputs.strategy === 'version' ? inputs.strategy : 'pg';
  const ending: Ending = inputs.ending === 'pay' || inputs.ending === 'abandon' ? inputs.ending : 'late';
  const holdMin = [5, 10, 15].includes(Number(inputs.holdMin)) ? Number(inputs.holdMin) : 10;
  const HOLD = holdMin * 60;

  const r = recorder<S>({
    head: 'Đặt vé · suất 19:30 · phòng 3 · 96 ghế',
    phase: { text: 'Bài toán', tone: 'dns' },
    panel: 'timeline',
    map: 'live',
    lanes: LANES,
    evs: [],
    tick: 0,
    hot: { st: 'free', by: '' },
    rows: [],
    rkey: null,
    clock: 0,
    until: null,
    tickets: 0,
    rejected: 0,
    refunds: 0,
    load: null,
    caption: '3.000 người mở sơ đồ ghế trong phút đầu mở bán',
    verdict: null,
  });
  const s = r.state;
  let eid = 0;
  const ev = (lane: number, text: string, res: string | undefined, tone: Tone, same = false) => {
    if (!same) s.tick++;
    s.evs.push({ id: eid++, t: s.tick, lane, text, res, tone });
  };
  const reset = () => {
    s.panel = 'timeline';
    s.map = 'live';
    s.evs = [];
    s.tick = 0;
    s.hot = { st: 'free', by: '' };
    s.rows = [];
    s.rkey = null;
    s.clock = 0;
    s.until = null;
    s.tickets = 0;
    s.rejected = 0;
    s.refunds = 0;
    s.load = null;
    s.verdict = null;
  };
  const showLoad = (L: LoadT, panel: 'load' | 'compare' = 'load') => {
    s.panel = panel;
    s.load = L;
    s.map = L.kind === 'naive' ? 'naive' : 'fixed';
  };

  /* ======== 1. Bài toán ======== */
  r.step({
    title: 'Bài toán: 96 ghế, 3.000 người, giữ ghế 10 phút',
    note: (
      <>
        <p>
          Rạp mở bán vé suất chiếu sớm 19:30 của một phim bom tấn. Phòng 3 có <b>96 ghế</b> (6 hàng × 16), khoảng 1/3 đã có người đặt trước.
          Lúc 19:00 mở bán, <b>3.000 người</b> mở sơ đồ ghế trong phút đầu, ai cũng nhắm hàng E ở giữa.
        </p>
        <p>
          Luồng nghiệp vụ: chọn ghế → <b>giữ ghế {holdMin} phút</b> để thanh toán → thanh toán xong thì ra vé. Hạ tầng: 3 instance API, một
          Postgres, một Redis, một cổng thanh toán (PSP) gọi webhook về khi khách trả tiền xong.
        </p>
        <p>
          Ba yêu cầu: <b>một ghế một vé</b>; ghế đang có người giữ thì người khác không lấy được; ai giữ rồi bỏ đi thì ghế phải{' '}
          <b>tự trống lại</b> sau {holdMin} phút.
        </p>
      </>
    ),
    code: Q('CREATE TABLE seats', 'PRIMARY KEY (show_id, seat_id)'),
    log: log.app(`show S1: 96 seats, hold ${holdMin} min, 3 × api`),
  });

  r.step(
    {
      title: 'Code ngây thơ: đọc trạng thái ghế, còn trống thì giữ',
      note: (
        <>
          <p>
            Bản đầu tiên: <code>SELECT status</code>, nếu <code>available</code> thì <code>UPDATE … SET status = 'held'</code>. Thanh toán xong
            thì <code>INSERT INTO bookings</code>.
          </p>
          <p>
            Có hai lỗ hổng. Lỗ thứ nhất quen thuộc: <b>check-then-act</b>, kiểm tra và ghi là hai bước rời. Lỗ thứ hai: trạng thái{' '}
            <code>held</code> <b>không có hạn</b>. Ai giữ rồi đóng tab thì ghế bị giữ mãi mãi.
          </p>
        </>
      ),
      code: 'booking:@naive,@nConfirm',
      log: log.app('holdNaive(): SELECT status → if → UPDATE held'),
    },
    (s) => {
      s.phase = { text: 'Code ngây thơ', tone: 'danger' };
      s.head = `Đặt vé · ${KIND_NAME.naive}`;
      s.rows = [{ tbl: 'seats', user: '–', info: 'available', tone: 'muted' }];
      s.caption = 'Ghế E8 (khung tím) đang trống';
    },
  );

  r.step(
    {
      title: '19:00:01: A và B cùng bấm ghế E8',
      note: (
        <p>
          A (api-1) và B (api-2) cùng bấm E8 trong cùng một trăm mili-giây. Sơ đồ ghế của cả hai đều đang hiện E8 trống, vì họ tải sơ đồ cùng
          lúc. Hai request song song, hai connection DB.
        </p>
      ),
      code: 'booking:@naive',
      log: log.net('19:00:01 POST /shows/S1/seats/E8/hold × 2 (A, B)'),
    },
    (s) => {
      s.clock = 1;
      s.caption = 'A và B cùng bấm E8 lúc 19:00:01';
      ev(0, 'POST /hold E8', 'api-1 nhận', 'app');
      ev(1, 'POST /hold E8', 'api-2 nhận', 'app', true);
    },
  );

  r.step(
    {
      title: 't2: cả hai SELECT status → available',
      note: (
        <p>
          A đọc: available. B đọc ngay sau: vẫn available, vì A chưa ghi gì. Cả hai qua được <code>if</code>. Y hệt chuyện ba người cùng thấy
          "kho còn 1" trong bài flash sale.
        </p>
      ),
      code: 'booking:@nRead,@nCheck',
      log: [log.app('A: SELECT status → available'), log.app('B: SELECT status → available')],
    },
    (s) => {
      ev(0, 'SELECT status', '→ available ✓', 'kernel');
      ev(1, 'SELECT status', '→ available ✓', 'kernel', true);
    },
  );

  r.step(
    {
      title: 't3, t4: A giữ ghế, rồi B ghi đè',
      note: (
        <>
          <p>
            A chạy <code>UPDATE … SET status = 'held', held_by = A</code>. Ngay sau đó B chạy câu y hệt với <code>held_by = B</code>. Câu của B{' '}
            <b>không có điều kiện gì</b> nên ghi đè lên của A. Đây là <b>lost update</b>: việc giữ ghế của A biến mất không dấu vết.
          </p>
          <p>Cả A và B đều nhận về màn hình "Đã giữ ghế E8, vui lòng thanh toán trong 10 phút".</p>
        </>
      ),
      code: 'booking:@nHold',
      log: [log.app('A: UPDATE held_by = A → 1 row'), log.warn('B: UPDATE held_by = B → 1 row (ghi đè A)')],
    },
    (s) => {
      ev(0, 'UPDATE held_by=A', '✓ "đã giữ E8"', 'ok');
      ev(1, 'UPDATE held_by=B', '✓ "đã giữ E8" ✗', 'danger');
      s.hot = { st: 'held', by: 'B' };
      s.rows = [{ tbl: 'seats', user: 'B', info: 'held (đè lên A)', tone: 'danger' }];
    },
  );

  r.step(
    {
      title: '19:03, 19:04: cả hai thanh toán, cả hai có vé',
      note: (
        <>
          <p>
            A trả tiền lúc 19:03, PSP gọi webhook về, server chèn vé cho A. B trả lúc 19:04, server chèn vé cho B. Bảng <code>bookings</code>{' '}
            không có ràng buộc gì về ghế, nên cả hai dòng đều vào. Hai người, hai mã QR, <b>một ghế E8</b>.
          </p>
          <p>Tối đó, ở rạp, nhân viên phải xử lý tranh cãi. Một khách được hoàn tiền kèm lời xin lỗi.</p>
        </>
      ),
      code: 'booking:@nConfirm',
      log: [log.app('19:03 webhook A paid → INSERT booking A'), log.warn('19:04 webhook B paid → INSERT booking B (trùng ghế)')],
    },
    (s) => {
      s.clock = 240;
      s.caption = 'Hai người trả tiền, hai vé cho một ghế';
      ev(2, 'webhook: A đã trả', '→ INSERT vé A', 'ok');
      ev(2, 'webhook: B đã trả', '→ INSERT vé B ✗', 'danger');
      s.hot = { st: 'double', by: 'A+B' };
      s.tickets = 2;
      s.rows = [
        { tbl: 'seats', user: 'B', info: 'held', tone: 'kernel' },
        { tbl: 'bookings', user: 'A', info: 'pay_11 · vé E8', tone: 'ok' },
        { tbl: 'bookings', user: 'B', info: 'pay_12 · vé E8 ✗', tone: 'danger' },
      ];
      s.verdict = { text: '2 vé cho ghế E8 ✗', tone: 'danger' };
    },
  );

  r.step(
    {
      title: 'Lỗi thứ hai: giữ rồi bỏ đi, ghế bị khoá mãi mãi',
      note: (
        <>
          <p>
            Khách C chọn ghế E9, tới bước thanh toán thì đổi ý, đóng tab. <code>status = 'held'</code> không có hạn, không có job nào dọn. Ghế E9
            hiện "đang có người giữ" cho tới giờ chiếu: một <b>ghế ma</b>.
          </p>
          <p>Với suất chiếu hot, cứ 4 người giữ ghế thì có 1 người bỏ ngang. Rạp mất tiền thật vì những ghế không ai trả tiền nhưng không ai mua được.</p>
        </>
      ),
      code: 'booking:@nHold',
      log: log.warn('C: held E9, đóng tab → E9 "held" vĩnh viễn'),
    },
    (s) => {
      s.clock = 600;
      ev(1, '(C) UPDATE E9 held', 'rồi đóng tab', 'kernel');
      ev(2, '19:10 … 19:30', 'E9 vẫn "held" ✗', 'danger');
      s.caption = 'Không có hạn giữ: E9 bị giữ tới giờ chiếu';
    },
  );

  r.step(
    {
      title: 'Cả suất chiếu: 7 ghế bán trùng, 18 ghế ma',
      note: (
        <>
          <p>
            Mô phỏng cả đợt mở bán với 3.000 người: <b>7 ghế bị bán cho 2 người</b> (đỏ) và <b>18 ghế bị giữ mãi</b> không ai mua được (cam,
            nét đứt). Rạp bán được 85 vé cho 78 ghế thật, 18 ghế trống suốt buổi chiếu.
          </p>
          <p className="muted">Số liệu từ một mô hình đơn giản để so sánh các cách, không phải đo thật.</p>
        </>
      ),
      code: 'booking:@naive',
      log: log.warn('naive: 7 double-booked, 18 ghost holds'),
    },
    (s) => {
      showLoad(loadStats('naive', holdMin));
      s.caption = '3.000 người, code ngây thơ';
      s.verdict = { text: '7 ghế bán trùng ✗', tone: 'danger' };
    },
  );

  r.step(
    {
      title: 'Cần gì để sửa?',
      note: (
        <>
          <p>Ba thứ, cách nào cũng phải có đủ:</p>
          <ol>
            <li>
              <b>Giữ ghế nguyên tử</b>: chỉ một người thắng, người sau biết ngay là thua. Không đọc-rồi-ghi.
            </li>
            <li>
              <b>Hạn giữ</b>: lượt giữ tự hết sau {holdMin} phút, không phụ thuộc người dùng có quay lại hay không.
            </li>
            <li>
              <b>Xác nhận có điều kiện</b>: lúc thanh toán về, chỉ ra vé nếu <b>chính người đó</b> vẫn đang giữ ghế <b>còn hạn</b>. Cộng thêm{' '}
              <code>UNIQUE (show_id, seat_id)</code> trên bookings làm chốt chặn cuối.
            </li>
          </ol>
          <p>
            Bạn đang xem: <b>{KIND_NAME[strategy]}</b>. Đổi "Cách sửa" trong phần Thử nghiệm để xem hai cách còn lại.
          </p>
        </>
      ),
      code: Q('Chốt chặn cuối', 'one_ticket_per_seat'),
      log: log.app('cần: giữ nguyên tử + hạn giữ + xác nhận có điều kiện'),
    },
    (s) => {
      s.caption = 'Giữ nguyên tử · có hạn · xác nhận có điều kiện';
    },
  );

  /* ======== 2. Cách sửa: giữ ghế ======== */
  const holdTxt: Record<Strategy, string> = { pg: 'INSERT … ON CONFLICT', redis: 'SET hold NX PX', version: 'UPDATE … version=7' };
  const okRes: Record<Strategy, string> = { pg: `→ 1 dòng, tới ${clk(1 + HOLD).slice(0, 5)}`, redis: `→ OK, TTL ${HOLD} s`, version: '→ 1 dòng (v8)' };
  const lostRes: Record<Strategy, string> = { pg: '→ 0 dòng · 409', redis: '→ nil · 409', version: '→ 0 dòng · 409' };
  const holdCode: Record<Strategy, string> = { pg: 'booking:@pgHold', redis: 'booking:@rdHold', version: 'booking:@vHold' };
  const takenCode: Record<Strategy, string> = { pg: 'booking:@pgTaken', redis: 'booking:@rdTaken', version: 'booking:@vTaken' };
  const holdRow = (who: string, until: number, ver = 8): Row =>
    strategy === 'pg'
      ? { tbl: 'seat_holds', user: who, info: `hết hạn ${clk(until)}`, tone: 'kernel' }
      : strategy === 'version'
        ? { tbl: 'seats', user: who, info: `held tới ${clk(until).slice(0, 5)} · v${ver}`, tone: 'kernel' }
        : { tbl: 'bookings', user: '–', info: '(chưa có vé)', tone: 'muted' };
  const setHold = (who: string, at: number, ver = 8) => {
    s.hot = { st: 'held', by: who };
    s.until = at + HOLD;
    s.rows = [holdRow(who, at + HOLD, ver)];
    if (strategy === 'redis') s.rkey = { v: who === 'A' ? '1001' : '2002', ttl: `${HOLD} s` };
  };

  if (strategy === 'pg') {
    r.step(
      {
        title: 'Cách 1: bảng seat_holds, mỗi ghế tối đa một dòng',
        note: (
          <>
            <p>
              Tách việc "giữ ghế" ra bảng <code>seat_holds</code> với <b>PRIMARY KEY (show_id, seat_id)</b> và cột <code>expires_at</code>.
              Giữ ghế = <code>INSERT</code>. Khoá chính đảm bảo một ghế chỉ có một dòng giữ, bất kể bao nhiêu instance cùng chèn.
            </p>
            <p>
              Mẹo quan trọng: <code>ON CONFLICT … DO UPDATE … WHERE seat_holds.expires_at {'<'} now()</code>. Nếu dòng cũ <b>đã hết hạn</b>, ta
              ghi đè luôn (lấy lại ghế); nếu còn hạn, câu lệnh trả <b>0 dòng</b>. Kiểm tra hạn và giành ghế nằm trong <b>một câu</b>.
            </p>
          </>
        ),
        code: Q('CREATE TABLE seat_holds', 'RETURNING user_id;'),
        log: log.app('seat_holds: PRIMARY KEY (show_id, seat_id), expires_at'),
      },
      (s) => {
        s.phase = { text: 'Cách 1', tone: 'ok' };
        s.head = `Đặt vé · ${KIND_NAME.pg}`;
        reset();
        s.caption = 'Chạy lại: A và B cùng bấm E8 lúc 19:00:01';
      },
    );
  }
  if (strategy === 'redis') {
    r.step(
      {
        title: 'Cách 2: Redis SET hold:S1:E8 <user> NX PX',
        note: (
          <>
            <p>
              Giữ ghế = <code>SET hold:S1:E8 1001 NX PX {HOLD * 1000}</code>. <b>NX</b>: chỉ đặt nếu key chưa tồn tại. <b>PX</b>: key tự xoá sau{' '}
              {HOLD * 1000} ms. Redis chạy từng lệnh một trên một luồng, nên trong hai lệnh SET NX tới cùng lúc, chỉ đúng một lệnh trả OK.
            </p>
            <p>
              Hạn giữ có sẵn nhờ TTL: <b>không cần job nhả ghế</b>. Vé đã thanh toán vẫn ghi vào Postgres (bảng bookings có UNIQUE).
            </p>
          </>
        ),
        code: 'booking:@rd,@rdHold',
        log: log.app(`SET hold:S1:E8 <user> NX PX ${HOLD * 1000}`),
      },
      (s) => {
        s.phase = { text: 'Cách 2', tone: 'dns' };
        s.head = `Đặt vé · ${KIND_NAME.redis}`;
        reset();
        s.rows = [{ tbl: 'bookings', user: '–', info: '(chưa có vé E8)', tone: 'muted' }];
        s.caption = 'Chạy lại: A và B cùng bấm E8 lúc 19:00:01';
      },
    );
  }
  if (strategy === 'version') {
    r.step(
      {
        title: 'Cách 3: optimistic locking bằng cột version',
        note: (
          <>
            <p>
              Giữ bảng <code>seats</code> như cũ, thêm cột <code>version</code>. Đọc ghế kèm version, rồi UPDATE với điều kiện{' '}
              <code>WHERE … AND version = $đã_đọc</code>, đồng thời tăng version. Nếu ai đó đã ghi vào hàng này sau khi mình đọc, version đã
              khác, câu UPDATE trả <b>0 dòng</b>: mình biết là thua.
            </p>
            <p>"Optimistic": không khoá khi đọc, cứ lạc quan làm, tới lúc ghi mới kiểm tra có ai chen vào không.</p>
          </>
        ),
        code: 'booking:@ver,@vRead,@vHold',
        log: log.app('SELECT status, version → UPDATE … WHERE version = $v'),
      },
      (s) => {
        s.phase = { text: 'Cách 3', tone: 'kernel' };
        s.head = `Đặt vé · ${KIND_NAME.version}`;
        reset();
        s.rows = [{ tbl: 'seats', user: '–', info: 'available · v7', tone: 'muted' }];
        s.caption = 'Chạy lại: A và B cùng bấm E8 lúc 19:00:01';
      },
    );
    r.step(
      {
        title: 't1: A và B cùng đọc: available, version 7',
        note: (
          <p>
            Cả hai đọc như bản ngây thơ, nhưng lần này nhớ thêm <b>version = 7</b>. Đọc không khoá gì, nên không ai phải chờ ai ở bước này.
          </p>
        ),
        code: 'booking:@vRead',
        log: [log.app('A: SELECT → available, v7'), log.app('B: SELECT → available, v7')],
      },
      (s) => {
        s.clock = 1;
        ev(0, 'SELECT status, ver', '→ available, v7', 'kernel');
        ev(1, 'SELECT status, ver', '→ available, v7', 'kernel', true);
      },
    );
  }

  r.step(
    {
      title: `A: ${holdTxt[strategy]} → thắng, giữ tới ${clk(1 + HOLD)}`,
      note:
        strategy === 'pg' ? (
          <p>
            A chèn dòng <code>(S1, E8, A, {clk(1 + HOLD)})</code>. Chưa có dòng nào cho E8 nên chèn được, <code>RETURNING</code> trả 1 dòng.
            A thấy "Đã giữ ghế, thanh toán trong {holdMin} phút".
          </p>
        ) : strategy === 'redis' ? (
          <p>
            Lệnh SET NX của A tới Redis trước: key chưa có → đặt <code>hold:S1:E8 = 1001</code> với TTL {HOLD} giây, trả <b>OK</b>.
          </p>
        ) : (
          <p>
            A gửi UPDATE trước: version vẫn là 7, khớp → ghi <code>held_by = A</code>, <code>hold_until = {clk(1 + HOLD)}</code>, version lên{' '}
            <b>8</b>. 1 dòng.
          </p>
        ),
      code: holdCode[strategy],
      log: log.ok(`A: ${holdTxt[strategy]} → giữ E8 tới ${clk(1 + HOLD)}`),
    },
    (s) => {
      s.clock = 1;
      s.caption = `A giữ E8, hạn tới ${clk(1 + HOLD)}`;
      ev(0, holdTxt[strategy], okRes[strategy], 'ok');
      setHold('A', 1);
    },
  );

  r.step(
    {
      title: `B: ${holdTxt[strategy]} → thua, 409 "ghế vừa có người chọn"`,
      note: (
        <>
          {strategy === 'pg' ? (
            <p>
              B chèn cùng khoá chính → đụng dòng của A → nhánh <code>DO UPDATE … WHERE expires_at {'<'} now()</code>. Hold của A còn hạn, điều kiện
              sai, không cập nhật gì: <b>0 dòng</b>. (Nếu A chưa commit, câu của B sẽ chờ A xong rồi mới quyết định, không bao giờ cả hai cùng
              thắng.)
            </p>
          ) : strategy === 'redis' ? (
            <p>
              Lệnh SET NX của B tới sau, key đã có → Redis trả <b>nil</b>, không ghi gì. Không có khe hở nào giữa "kiểm tra" và "ghi": NX làm cả
              hai trong một lệnh.
            </p>
          ) : (
            <p>
              B gửi UPDATE với <code>version = 7</code>. Hàng đang bị A sửa thì B chờ; A xong, Postgres kiểm lại WHERE trên bản mới: version giờ là
              8 ≠ 7 → <b>0 dòng</b>. B biết có người vừa ghi trước mình.
            </p>
          )}
          <p>
            App trả <b>409</b>, sơ đồ ghế tải lại, E8 hiện màu "đang giữ". B chọn ghế khác ngay, thay vì phát hiện ra lúc đã trả tiền.
          </p>
        </>
      ),
      code: takenCode[strategy],
      log: log.app(`B: ${holdTxt[strategy]} ${lostRes[strategy]} sold_to_other`),
    },
    (s) => {
      s.caption = 'B nhận 409 ngay, chọn ghế khác';
      ev(1, holdTxt[strategy], lostRes[strategy], 'dns');
      s.rejected = 1;
      s.verdict = { text: 'chỉ A giữ E8 ✓', tone: 'ok' };
    },
  );

  /* ======== 3. Kết thúc: thanh toán / bỏ đi / trễ ======== */
  const confirmCode: Record<Strategy, string> = { pg: 'booking:@pgConfirm', redis: 'booking:@rdConfirm,@rdBook', version: 'booking:@vConfirm' };
  const lateCode: Record<Strategy, string> = { pg: 'booking:@pgLate', redis: 'booking:@rdLate', version: 'booking:@vLate' };
  const confirmTxt: Record<Strategy, string> = { pg: 'DELETE hold · INSERT vé', redis: 'EVAL GET==me→sold', version: 'UPDATE … booked' };
  const bookedRows = (who: string, extra: Row[] = []): Row[] => [
    ...(strategy === 'version' ? [{ tbl: 'seats', user: who, info: 'booked · v' + (who === 'A' ? 9 : 11), tone: 'ok' as Tone }] : []),
    ...(strategy === 'pg' ? [{ tbl: 'seat_holds', user: '–', info: '(đã xoá khi ra vé)', tone: 'muted' as Tone }] : []),
    { tbl: 'bookings', user: who, info: `pay_${who === 'A' ? 11 : 12} · vé E8`, tone: 'ok' },
    ...extra,
  ];

  if (ending === 'pay') {
    r.step(
      {
        title: '19:04: A thanh toán xong, xác nhận có điều kiện → ra vé',
        note: (
          <>
            <p>
              PSP gọi webhook "A đã trả". Server <b>không</b> cứ thế INSERT vé, mà xác nhận có điều kiện:{' '}
              {strategy === 'pg' ? (
                <>
                  xoá đúng dòng hold <b>của A</b>, <b>còn hạn</b>, và chèn vé trong <b>một câu</b> (CTE <code>WITH h AS (DELETE … RETURNING)</code>
                  ). 1 dòng → có vé.
                </>
              ) : strategy === 'redis' ? (
                <>
                  script Lua kiểm <code>GET hold:S1:E8 == 1001</code> rồi mới ghi đè key thành <code>sold</code> và bỏ TTL (không đụng tới hold của người khác), sau đó INSERT vé
                  vào Postgres.
                </>
              ) : (
                <>
                  <code>UPDATE seats SET status = 'booked' WHERE held_by = A AND hold_until {'>'} now()</code> và chèn vé trong cùng một câu CTE. 1
                  dòng → có vé.
                </>
              )}
            </p>
            <p>Ghế E8 chuyển sang "đã bán". Không ai khác giữ được nó nữa.</p>
          </>
        ),
        code: confirmCode[strategy],
        log: [log.net('19:04 webhook payment.succeeded (A, pay_11)'), log.ok('confirm → 1 row → vé E8 cho A')],
      },
      (s) => {
        s.clock = 240;
        s.caption = 'Tiền về trong hạn: ra vé cho A';
        ev(2, 'webhook: A đã trả', confirmTxt[strategy], 'app');
        ev(2, '→ 1 dòng', '✓ vé E8 cho A', 'ok', true);
        s.hot = { st: 'booked', by: 'A' };
        s.until = null;
        s.rkey = strategy === 'redis' ? { v: 'sold', ttl: 'không hết hạn' } : null;
        s.tickets = 1;
        s.rows = bookedRows('A');
        s.verdict = { text: '1 ghế 1 vé ✓', tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'B thử lại E8: ghế đã bán',
        note: (
          <p>
            B vẫn cố bấm E8 lần nữa và bị từ chối.{' '}
            {strategy === 'redis' ? (
              <>
                Chỗ dễ sai của Cách 2: nếu lúc ra vé ta <code>DEL</code> key hold, thì một lệnh SET NX sau đó sẽ <b>thành công</b> vì Redis không còn
                nhớ gì về E8. Vì thế script xác nhận ghi đè key thành <code>sold</code> và bỏ TTL: key tồn tại mãi, SET NX của B trả nil. Và
                nếu Redis có quên, <code>UNIQUE (show_id, seat_id)</code> trong Postgres vẫn chặn lúc ra vé.
              </>
            ) : (
              <>Sơ đồ ghế đọc từ bookings và hold còn hạn, nên E8 hiện "đã bán" và nút bấm bị khoá.</>
            )}
          </p>
        ),
        code: strategy === 'redis' ? 'booking:@rdBook' : Q('Sơ đồ ghế', "SELECT seat_id, 'booked'"),
        log: log.app('B: hold E8 → sold → 409'),
      },
      (s) => {
        s.clock = 300;
        s.caption = 'Ghế đã bán: không ai giữ lại được';
        ev(1, strategy === 'redis' ? 'SET hold NX PX' : 'hold E8 lần 2', strategy === 'redis' ? '→ nil (sold) · 409' : '→ đã bán · 409', 'dns');
        s.rejected = 2;
      },
    );
  }

  if (ending === 'abandon' || ending === 'late') {
    const exp = 1 + HOLD;
    r.step(
      {
        title: ending === 'abandon' ? 'A đóng tab, không thanh toán' : 'A thanh toán chậm: kẹt ở màn hình OTP ngân hàng',
        note:
          ending === 'abandon' ? (
            <p>
              A đổi ý, đóng tab. Không có request nào báo "tôi bỏ ghế". Hệ thống phải tự nhả ghế khi hết hạn, không trông chờ người dùng.
            </p>
          ) : (
            <p>
              A bấm thanh toán lúc 19:08, được chuyển sang trang ngân hàng, SMS OTP tới chậm. A chờ, nhập lại, rồi mới xong. Tiền thì chưa trừ,
              còn đồng hồ giữ ghế vẫn chạy.
            </p>
          ),
        code: holdCode[strategy],
        log: log.app(ending === 'abandon' ? 'A: (đóng tab)' : '19:08 A → trang ngân hàng, chờ OTP…'),
      },
      (s) => {
        s.clock = ending === 'abandon' ? 120 : 480;
        s.caption = ending === 'abandon' ? 'A bỏ đi: hệ thống phải tự nhả ghế' : 'A kẹt ở OTP, đồng hồ giữ ghế vẫn chạy';
        s.verdict = null;
        ev(0, ending === 'abandon' ? '(đóng tab)' : 'chuyển sang ngân hàng', ending === 'abandon' ? 'không báo gì' : '⏳ chờ OTP…', 'muted');
        if (strategy === 'redis') s.rkey = { v: '1001', ttl: `${exp - s.clock} s` };
      },
    );

    if (strategy === 'version') {
      r.step(
        {
          title: `${clk(exp + 30)}: job nhả ghế quá hạn chạy`,
          note: (
            <>
              <p>
                Cột <code>hold_until</code> chỉ là một con số, nó không tự làm gì cả. Vì sơ đồ ghế đọc <code>status</code>, cần một job chạy mỗi
                30 giây: <code>UPDATE seats SET status = 'available' … WHERE status = 'held' AND hold_until {'<'} now()</code>. Có index một phần
                trên <code>hold_until</code> nên job chạy nhanh.
              </p>
              <p>Job cũng tăng version, nên ai đang cầm version cũ sẽ ghi hụt, đúng như mong muốn.</p>
            </>
          ),
          code: 'booking:@vJob',
          log: log.app(`${clk(exp + 30)} releaseExpired: 1 row (E8 → available, v9)`),
        },
        (s) => {
          s.clock = exp + 30;
          s.caption = 'Job nhả ghế quá hạn';
          ev(2, 'job: release expired', '→ E8 available, v9', 'kernel');
          s.hot = { st: 'free', by: '' };
          s.until = null;
          s.rows = [{ tbl: 'seats', user: '–', info: 'available · v9', tone: 'muted' }];
        },
      );
    } else {
      r.step(
        {
          title: `${clk(exp)}: hold của A hết hạn`,
          note:
            strategy === 'pg' ? (
              <>
                <p>
                  Không có gì "chạy" lúc này cả. Dòng của A vẫn nằm trong seat_holds, chỉ là <code>expires_at</code> đã qua. Mọi câu đọc đều coi
                  nó là ghế trống (<code>WHERE expires_at {'>'} now()</code>), và câu giữ ghế được phép ghi đè nó.
                </p>
                <p>
                  Tính đúng <b>không phụ thuộc vào job</b>. Job dọn dẹp (<code>DELETE … WHERE expires_at {'<'} now() - 1 hour</code>) chỉ để bảng
                  không phình.
                </p>
              </>
            ) : (
              <p>
                TTL về 0, Redis xoá key <code>hold:S1:E8</code> (xoá lười khi có người đọc tới, cộng một vòng quét định kỳ; với người dùng thì
                key coi như biến mất đúng lúc). Không cần job nào.
              </p>
            ),
          code: strategy === 'pg' ? Q('Sơ đồ ghế', 'Dọn rác') : 'booking:@rdHold',
          log: log.app(`${clk(exp)} hold A expired`),
        },
        (s) => {
          s.clock = exp;
          s.caption = 'Hết hạn giữ: ghế coi như trống';
          ev(2, strategy === 'pg' ? 'expires_at < now()' : 'TTL = 0', strategy === 'pg' ? '→ coi như trống' : '→ key bị xoá', 'kernel');
          s.hot = { st: strategy === 'pg' ? 'expired' : 'free', by: strategy === 'pg' ? 'A' : '' };
          s.until = null;
          s.rkey = null;
          if (strategy === 'pg') s.rows = [{ tbl: 'seat_holds', user: 'A', info: `hết hạn ${clk(exp)} (cũ)`, tone: 'muted' }];
        },
      );
    }

    const bAt = exp + 60;
    r.step(
      {
        title: `${clk(bAt)}: B thử lại E8 → lần này giữ được`,
        note: (
          <p>
            B quay lại sơ đồ, thấy E8 trống. {strategy === 'pg' ? (
              <>
                Câu INSERT của B đụng dòng cũ của A, nhưng lần này <code>expires_at {'<'} now()</code> đúng → nhánh DO UPDATE ghi đè: dòng giờ là
                của B, hạn mới {clk(bAt + HOLD)}.
              </>
            ) : strategy === 'redis' ? (
              <>SET NX của B thành công vì key đã không còn.</>
            ) : (
              <>B đọc được version 9, UPDATE với version = 9 → khớp → giữ được, version lên 10.</>
            )}{' '}
            Ghế không bị "chết" vì một người bỏ ngang.
          </p>
        ),
        code: holdCode[strategy],
        log: log.ok(`B: ${holdTxt[strategy]} → giữ E8 tới ${clk(bAt + HOLD)}`),
      },
      (s) => {
        s.clock = bAt;
        ev(1, strategy === 'version' ? 'UPDATE … version=9' : holdTxt[strategy], strategy === 'pg' ? '→ ghi đè hold cũ ✓' : '✓ giữ được', 'ok');
        setHold('B', bAt, 10);
        s.caption = 'B giữ được E8 sau khi hold của A hết hạn';
      },
    );

    if (ending === 'late') {
      const lateAt = exp + 120;
      r.step(
        {
          title: `${clk(lateAt)}: tiền của A về, nhưng ghế đã là của B`,
          note: (
            <>
              <p>
                PSP gọi webhook: A đã trả tiền. Nếu server cứ thế INSERT vé (như bản ngây thơ) thì lại có 2 vé cho E8. Xác nhận có điều kiện
                chặn được:{' '}
                {strategy === 'pg' ? (
                  <>
                    <code>DELETE … WHERE user_id = A AND expires_at {'>'} now()</code> không tìm thấy dòng nào (dòng giờ là của B) → CTE chèn{' '}
                    <b>0 vé</b>.
                  </>
                ) : strategy === 'redis' ? (
                  <>
                    script thấy <code>GET hold:S1:E8</code> = 2002, không phải 1001 → trả 0, không xoá gì, không chèn vé.
                  </>
                ) : (
                  <>
                    <code>UPDATE … WHERE held_by = A AND hold_until {'>'} now()</code> không khớp (held_by giờ là B) → <b>0 vé</b>.
                  </>
                )}
              </p>
              <p>
                Server gọi PSP <b>hoàn tiền</b> cho A và gửi email: "Thanh toán về sau khi hết giờ giữ ghế, chúng tôi đã hoàn tiền, mời chọn ghế
                khác". Hoàn tiền tự động phải là một nhánh <b>được thiết kế sẵn</b>, không phải ngoại lệ hiếm.
              </p>
            </>
          ),
          code: lateCode[strategy],
          log: [log.net(`${clk(lateAt)} webhook payment.succeeded (A, pay_11)`), log.warn('confirm → 0 rows → refund pay_11')],
        },
        (s) => {
          s.clock = lateAt;
          ev(2, 'webhook: A đã trả', `${confirmTxt[strategy].split(' ')[0]} → 0 dòng`, 'dns');
          ev(2, 'PSP refund pay_11', '↩ hoàn tiền A', 'kernel', true);
          s.refunds = 1;
          s.caption = 'Tiền của A về trễ: không ra vé, hoàn tiền';
          s.verdict = { text: 'không vé trùng · hoàn 1 ✓', tone: 'ok' };
        },
      );
    }

    const payAt = bAt + 180;
    r.step(
      {
        title: `${clk(payAt)}: B thanh toán trong hạn → vé E8 cho B`,
        note: (
          <p>
            B trả tiền trong hạn giữ. Xác nhận có điều kiện thành công: 1 dòng, vé E8 thuộc về B. Cuối cùng: <b>một ghế, một vé</b>
            {ending === 'late' ? ', và A được hoàn tiền tự động' : ''}.
          </p>
        ),
        code: confirmCode[strategy],
        log: log.ok(`${clk(payAt)} confirm B → 1 row → vé E8 cho B`),
      },
      (s) => {
        s.clock = payAt;
        s.caption = 'B trả đúng hạn: một ghế, một vé';
        ev(2, 'webhook: B đã trả', confirmTxt[strategy], 'app');
        ev(2, '→ 1 dòng', '✓ vé E8 cho B', 'ok', true);
        s.hot = { st: 'booked', by: 'B' };
        s.until = null;
        s.rkey = strategy === 'redis' ? { v: 'sold', ttl: 'không hết hạn' } : null;
        s.tickets = 1;
        s.rows = bookedRows('B');
        s.verdict = { text: ending === 'late' ? '1 vé · A được hoàn tiền ✓' : '1 ghế 1 vé ✓', tone: 'ok' };
      },
    );
  }

  /* ======== Cái giá riêng của từng cách ======== */
  if (strategy === 'pg') {
    r.step(
      {
        title: 'Cách 1: mọi thứ trong Postgres, một câu cho mỗi việc',
        note: (
          <>
            <p>
              Ưu: một nguồn sự thật, giữ ghế và ra vé đều là <b>một câu SQL nguyên tử</b>, hạn giữ được kiểm tại thời điểm ghi nên không phụ
              thuộc job. Đúng ngay cả khi server chết giữa chừng.
            </p>
            <p>
              Nhược: mỗi lần giữ ghế là một lần ghi vào Postgres (3.000 người → vài nghìn câu INSERT trong một phút: vẫn nhẹ). Sơ đồ ghế phải
              nhớ lọc <code>expires_at {'>'} now()</code>, quên là hiện sai.
            </p>
          </>
        ),
        code: Q('Sơ đồ ghế', 'Dọn rác'),
        log: log.app('pg: 1 câu / lượt giữ, đúng không cần job'),
      },
      (s) => {
        s.caption = 'Một nguồn sự thật: Postgres';
      },
    );
  }
  if (strategy === 'redis') {
    r.step(
      {
        title: 'Cách 2: nhanh, TTL miễn phí, nhưng Redis có thể quên',
        note: (
          <>
            <p>
              Ưu: SET NX PX chỉ ~0,1 ms, hạn giữ tự động. Sơ đồ ghế lấy bằng một lệnh <code>MGET</code> 96 key.
            </p>
            <p>
              Nhược: Redis mất key khi restart không persist, hoặc khi failover sang replica chưa kịp nhận lệnh SET. Lúc đó hai người có thể cùng
              "giữ" E8. Vì vậy <code>UNIQUE (show_id, seat_id)</code> trên bookings là <b>bắt buộc</b>: người thanh toán sau sẽ bị chặn lúc ra vé
              và được hoàn tiền. Ngoài ra luôn xoá hold bằng script "GET == mình thì DEL", đừng <code>DEL</code> thẳng: có thể xoá nhầm hold của
              người khác sau khi TTL của mình đã hết.
            </p>
          </>
        ),
        code: 'booking:@rdConfirm,@rdBook',
        log: log.app('redis: nhanh, nhưng cần UNIQUE ở Postgres làm chốt'),
      },
      (s) => {
        s.caption = 'Redis giữ chỗ, Postgres giữ vé';
      },
    );
  }
  if (strategy === 'version') {
    r.step(
      {
        title: 'Cách 3: không khoá khi đọc, nhưng cần retry và job',
        note: (
          <>
            <p>
              Ưu: một bảng, không thêm thành phần nào, mẫu "đọc → sửa → ghi kèm version" dùng được cho mọi thực thể có nhiều trường (giỏ hàng, hồ
              sơ người dùng, sửa bài viết) chứ không riêng ghế.
            </p>
            <p>
              Nhược: hai round-trip cho mỗi lần giữ; khi tranh nhiều, nhiều người ghi hụt (409) và phải thử lại; cần job nhả ghế cho sơ đồ hiện
              đúng. Với riêng bài toán giữ ghế, điều kiện <code>WHERE status = 'available'</code> cũng đủ, version mạnh hơn khi bạn sửa{' '}
              <b>nhiều trường</b> dựa trên dữ liệu đã đọc.
            </p>
          </>
        ),
        code: 'booking:@vHold,@vJob',
        log: log.app('version: 2 round-trip, retry khi 0 dòng, job 30 s'),
      },
      (s) => {
        s.caption = 'Optimistic: không chờ khoá, chấp nhận ghi hụt';
      },
    );
  }

  r.step(
    {
      title: `Cả suất chiếu với ${KIND_NAME[strategy].split(':')[0]}: 0 ghế bán trùng`,
      note: (
        <>
          <p>
            Chạy lại 3.000 người: <b>0 ghế bán trùng, 0 ghế ma</b>, bán hết 96 vé. Khoảng {fmt(loadStats(strategy, holdMin).conflicts)} lượt bấm
            nhận 409 "ghế vừa có người chọn": đó là hành vi đúng, chỉ cần UI xử lý mượt (tải lại sơ đồ, gợi ý ghế bên cạnh).
          </p>
          <p>
            Với hạn giữ {holdMin} phút: khoảng <b>{loadStats(strategy, holdMin).refunds} khách</b> thanh toán trễ phải hoàn tiền, và ghế bị giữ
            bởi người bỏ ngang tổng cộng ~{fmt(loadStats(strategy, holdMin).idle)} ghế·phút.
          </p>
        </>
      ),
      code: Q('Kiểm tra: ghế nào có 2 vé', 'HAVING count(*) > 1'),
      log: log.ok(`${strategy}: 0 double, ${loadStats(strategy, holdMin).refunds} refunds, p99 ${loadStats(strategy, holdMin).p99} ms`),
    },
    (s) => {
      showLoad(loadStats(strategy, holdMin));
      s.caption = `3.000 người, hạn giữ ${holdMin} phút`;
      s.verdict = { text: '0 ghế bán trùng ✓', tone: 'ok' };
    },
  );

  /* ======== 4. So sánh ======== */
  r.step(
    {
      title: 'So sánh ba cách',
      note: (
        <>
          <p>Cả ba cách đều đúng nếu làm đủ ba thứ: giữ nguyên tử, có hạn, xác nhận có điều kiện. Khác nhau ở chỗ hạn giữ được thực thi thế nào:</p>
          <ul>
            <li>
              <b>Cách 1</b>: kiểm hạn <b>lúc ghi</b> (WHERE expires_at), không cần job.
            </li>
            <li>
              <b>Cách 2</b>: Redis tự xoá key theo TTL.
            </li>
            <li>
              <b>Cách 3</b>: job quét định kỳ đổi status, cộng điều kiện hold_until lúc xác nhận.
            </li>
          </ul>
        </>
      ),
      code: Q('Chốt chặn cuối', 'one_ticket_per_seat'),
      log: log.app('compare: pg / redis / version'),
    },
    (s) => {
      s.phase = { text: 'So sánh', tone: 'net' };
      s.head = 'Đặt vé · so sánh các cách';
      showLoad(loadStats(strategy, holdMin), 'compare');
      s.caption = `Đang xem: ${KIND_NAME[strategy]}`;
      s.verdict = null;
    },
  );

  r.step(
    {
      title: 'Giữ ghế bao lâu? 5, 10 hay 15 phút',
      note: (
        <>
          <p>Thời gian giữ là một đánh đổi nghiệp vụ, không phải chi tiết kỹ thuật:</p>
          <ul>
            <li>
              <b>Ngắn</b> (5 phút): ghế quay vòng nhanh, nhưng nhiều người thanh toán trễ phải hoàn tiền ({loadStats('pg', 5).refunds} người).
            </li>
            <li>
              <b>Dài</b> (15 phút): ít hoàn tiền, nhưng người bỏ ngang chiếm ghế lâu, suất hot bán chậm.
            </li>
          </ul>
          <p>
            Mẹo hay dùng: hiện đồng hồ đếm ngược trên màn hình thanh toán, và <b>gia hạn</b> thêm 2–3 phút khi PSP báo "đang xử lý" (một câu
            UPDATE expires_at có điều kiện user_id = mình).
          </p>
        </>
      ),
      log: log.app(`hold ${holdMin} min: ${loadStats('pg', holdMin).refunds} refunds, ${fmt(loadStats('pg', holdMin).idle)} seat-min idle`),
    },
    (s) => {
      s.caption = 'Hạn giữ: ít hoàn tiền ↔ ghế quay vòng nhanh';
    },
  );

  r.step(
    {
      title: 'Chọn cái nào khi nào?',
      note: (
        <ul>
          <li>
            <b>Mặc định: Cách 1</b> (seat_holds + ON CONFLICT … WHERE expired + xác nhận bằng CTE + UNIQUE). Một Postgres, đúng tuyệt đối, không
            cần job. Hợp với rạp, nhà xe, đặt bàn, đặt lịch khám.
          </li>
          <li>
            <b>Cách 2 (Redis)</b> khi sơ đồ chỗ rất lớn và rất nóng (concert hàng chục nghìn ghế mở bán cùng giây), cần giảm tải Postgres. Bắt buộc
            giữ UNIQUE ở bookings và có nhánh hoàn tiền.
          </li>
          <li>
            <b>Cách 3 (version)</b> khi bản ghi có nhiều trường được sửa sau khi đọc, tranh chấp ít. Với giữ ghế, nó chạy được nhưng không gọn bằng
            Cách 1.
          </li>
          <li>
            Cách nào cũng cần: <b>webhook thanh toán idempotent</b> (PSP gọi lại nhiều lần), <b>nhánh hoàn tiền tự động</b>, UI xử lý 409 mượt.
          </li>
        </ul>
      ),
      code: 'booking:@pg',
      log: log.ok('khuyến nghị: seat_holds + ON CONFLICT … WHERE expires_at < now()'),
    },
    (s) => {
      s.caption = 'Bắt đầu với Cách 1; Redis khi sơ đồ quá nóng';
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Đặt chỗ có thời hạn = <b>giữ nguyên tử</b> + <b>hạn giữ</b> + <b>xác nhận có điều kiện</b>, với UNIQUE làm chốt chặn cuối. Thiếu một
            trong ba là có vé trùng, ghế ma, hoặc khách trả tiền xong mới biết mất ghế.
          </p>
          <p>
            Thử đổi <b>Kết thúc</b> sang "A bỏ đi" hoặc "A trả đúng hạn", đổi <b>Cách sửa</b> để xem TTL của Redis và job nhả ghế, và kéo{' '}
            <b>Thời gian giữ</b> để thấy số người bị hoàn tiền thay đổi.
          </p>
        </>
      ),
      log: log.ok('xong: đặt vé'),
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
                <th key={i} style={{ ...cell, color: i === 2 ? 'var(--c-net)' : 'var(--c-app)' }}>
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
      <rect x={230} y={y - 12} width={240} height={14} rx={7} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)' }} />
      <rect x={230} y={y - 12} width={Math.max(frac > 0 ? 6 : 0, 240 * Math.min(1, frac))} height={14} rx={7} className={`tone-${tone}`} style={{ fill: 'var(--tone)', opacity: 0.85 }} />
      <Label x={480} y={y} size={14} weight={700} tone={tone}>
        {text}
      </Label>
    </g>
  );
}

function LoadPanel({ s }: { s: S }) {
  const L = s.load!;
  const naive = L.kind === 'naive';
  return (
    <>
      <Box x={20} y={48} w={540} h={356} title="Cả đợt mở bán: 3.000 người, 96 ghế" sub={KIND_NAME[L.kind]} tone={naive ? 'danger' : 'ok'} />
      <Label x={40} y={124} size={17} weight={700} tone={naive ? 'danger' : 'ok'}>
        {naive ? `${L.sold} vé cho ${SEATS - L.ghost} ghế thật · ${L.ghost} ghế bỏ trống` : `${L.sold} vé cho ${SEATS} ghế · không ai bị trùng`}
      </Label>
      <Label x={40} y={150} size={14} tone="muted">
        Sơ đồ bên phải là kết quả cuối đợt mở bán
      </Label>
      <Bar y={194} label="Ghế bán cho 2 người" frac={L.double / 12} text={String(L.double)} tone={L.double ? 'danger' : 'ok'} />
      <Bar y={228} label="Ghế ma (giữ mãi)" frac={L.ghost / 24} text={String(L.ghost)} tone={L.ghost ? 'danger' : 'ok'} />
      <Bar y={262} label="Hoàn tiền vì trả trễ" frac={L.refunds / 12} text={String(L.refunds)} tone={L.refunds > 3 ? 'kernel' : 'ok'} />
      <Bar y={296} label="409 ghế vừa bị lấy" frac={L.conflicts / 1200} text={fmt(L.conflicts)} tone="dns" />
      <Bar y={330} label="p99 giữ ghế" frac={L.p99 / 40} text={`${L.p99} ms`} tone="net" />
      <Label x={40} y={378} size={14} tone="muted">
        {naive ? 'Không có hạn giữ: ghế ma chiếm chỗ tới giờ chiếu.' : `Ghế bị người bỏ ngang chiếm: ~${fmt(L.idle)} ghế·phút`}
      </Label>
    </>
  );
}

const COMPLEX: Record<Kind, string> = { naive: 'thấp', pg: 'thấp', redis: 'trung bình', version: 'trung bình' };
const EXPIRY: Record<Kind, string> = { naive: 'không có', pg: 'WHERE lúc ghi', redis: 'TTL tự xoá', version: 'job 30 s' };

function ComparePanel({ cur, holdMin }: { cur: Kind; holdMin: number }) {
  const kinds: Kind[] = ['naive', 'pg', 'redis', 'version'];
  const short: Record<Kind, string> = { naive: 'Ngây thơ', pg: '1 · seat_holds', redis: '2 · Redis NX PX', version: '3 · version' };
  return (
    <Html x={20} y={48} w={540} h={356}>
      <div className="minitable tone-net" style={{ height: '100%' }}>
        <div className="minitable-title">So sánh · 3.000 người · hạn giữ {holdMin} phút</div>
        <table style={{ tableLayout: 'fixed' }}>
          <colgroup>
            <col style={{ width: 128 }} />
            <col style={{ width: 92 }} />
            <col style={{ width: 120 }} />
            <col style={{ width: 66 }} />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th>Cách</th>
              <th>Bán trùng</th>
              <th>Hết hạn giữ</th>
              <th>p99</th>
              <th>Phức tạp</th>
            </tr>
          </thead>
          <tbody>
            {kinds.map((k) => {
              const L = loadStats(k, holdMin);
              const hl = k === cur;
              return (
                <tr key={k} className={hl ? 'is-hl' : undefined} style={{ height: 34 }}>
                  <td style={{ fontFamily: 'var(--hand)', fontSize: 14, fontWeight: hl ? 700 : 400 }}>{short[k]}</td>
                  <td style={{ color: L.double ? 'var(--c-danger)' : 'var(--c-ok)', fontWeight: 700 }}>{L.double ? `✗ ${L.double} ghế` : '✓ 0'}</td>
                  <td style={{ fontFamily: 'var(--hand)', fontSize: 14, color: k === 'naive' ? 'var(--c-danger)' : undefined }}>{EXPIRY[k]}</td>
                  <td>{L.p99} ms</td>
                  <td style={{ fontFamily: 'var(--hand)', fontSize: 14 }}>{COMPLEX[k]}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div style={{ padding: '6px 10px 2px', fontSize: 14 }}>Thời gian giữ ghế (cách đúng bất kỳ):</div>
        <table style={{ tableLayout: 'fixed' }}>
          <thead>
            <tr>
              <th>Giữ</th>
              <th>Trả trễ → hoàn tiền</th>
              <th>Ghế·phút bị chiếm</th>
            </tr>
          </thead>
          <tbody>
            {[5, 10, 15].map((h) => {
              const L = loadStats('pg', h);
              return (
                <tr key={h} className={h === holdMin ? 'is-hl' : undefined}>
                  <td>{h} phút</td>
                  <td>{L.refunds} người</td>
                  <td>{fmt(L.idle)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Html>
  );
}

function SeatMap({ s }: { s: S }) {
  const CW = 16;
  const GAP = 4;
  const x0 = 606;
  const y0 = 78;
  const naiveDouble = new Set(['E6', 'E7', 'E9', 'D8', 'D9', 'F8', 'C8']);
  const naiveGhost = new Set(['A3', 'A12', 'B5', 'B10', 'B14', 'C2', 'C6', 'C11', 'C15', 'D1', 'D4', 'D12', 'E2', 'E13', 'E16', 'F5', 'F10', 'F15']);
  return (
    <>
      <Box x={576} y={48} w={364} h={152} title="Sơ đồ ghế · suất 19:30 · S1" tone="net" />
      {ROWS.map((rw, ri) => (
        <g key={rw}>
          <Label x={590} y={y0 + ri * (CW + GAP) + 12} size={11} tone="muted" mono>
            {rw}
          </Label>
          {Array.from({ length: COLS }).map((_, ci) => {
            const id = `${rw}${ci + 1}`;
            let st: string;
            if (s.map === 'naive') st = naiveDouble.has(id) ? 'double' : naiveGhost.has(id) ? 'ghost' : 'booked';
            else if (s.map === 'fixed') st = 'booked';
            else st = id === HOT ? s.hot.st : id === 'E9' && s.evs.some((e) => e.text.startsWith('(C)')) ? 'ghost' : isBooked(ri, ci) ? 'other' : 'free';
            const tone: Tone =
              st === 'double' ? 'danger' : st === 'held' || st === 'ghost' || st === 'expired' ? 'kernel' : st === 'booked' ? 'ok' : 'muted';
            const filled = st === 'double' || st === 'held' || st === 'booked' || st === 'other';
            const x = x0 + ci * (CW + GAP);
            const y = y0 + ri * (CW + GAP);
            return (
              <g key={id}>
                <rect
                  x={x}
                  y={y}
                  width={CW}
                  height={CW}
                  rx={4}
                  className={`tone-${tone}`}
                  style={{
                    fill: filled ? 'var(--tone)' : 'var(--tone-bg)',
                    stroke: 'var(--tone)',
                    strokeWidth: 1.1,
                    strokeDasharray: st === 'ghost' || st === 'expired' || st === 'free' ? '3 2' : undefined,
                    opacity: st === 'other' ? 0.35 : filled ? 0.85 : 0.75,
                  }}
                />
                {id === HOT && s.map === 'live' && (
                  <rect x={x - 3} y={y - 3} width={CW + 6} height={CW + 6} rx={6} className="tone-dns" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2 }} />
                )}
              </g>
            );
          })}
        </g>
      ))}
    </>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const cur: Kind = inputs.strategy === 'redis' || inputs.strategy === 'version' ? inputs.strategy : 'pg';
  const holdMin = [5, 10, 15].includes(Number(inputs.holdMin)) ? Number(inputs.holdMin) : 10;
  const usesRedis = s.head.includes('Redis') || (cur === 'redis' && s.panel !== 'timeline');
  const hotText =
    s.hot.st === 'free' ? 'trống' : s.hot.st === 'held' ? `${s.hot.by} đang giữ` : s.hot.st === 'booked' ? `đã bán cho ${s.hot.by}` : s.hot.st === 'double' ? 'bán cho cả A và B ✗' : 'hold cũ đã hết hạn';

  const tiles: { label: string; value: string; tone: Tone }[] =
    s.panel === 'timeline'
      ? [
          { label: 'Vé cho ghế E8', value: String(s.tickets), tone: s.tickets > 1 ? 'danger' : s.tickets ? 'ok' : 'muted' },
          { label: 'Bán trùng', value: String(Math.max(0, s.tickets - 1)), tone: s.tickets > 1 ? 'danger' : 'ok' },
          { label: 'Bị từ chối 409', value: String(s.rejected), tone: s.rejected ? 'dns' : 'muted' },
          { label: 'Đồng hồ', value: clk(s.clock), tone: 'net' },
          { label: 'Giữ tới', value: s.until !== null ? clk(s.until) : '–', tone: s.until !== null ? 'kernel' : 'muted' },
          { label: 'Hoàn tiền', value: String(s.refunds), tone: s.refunds ? 'kernel' : 'muted' },
        ]
      : (() => {
          const L = s.load!;
          return [
            { label: 'Vé bán ra', value: String(L.sold), tone: 'app' as Tone },
            { label: 'Ghế bán trùng', value: String(L.double), tone: (L.double ? 'danger' : 'ok') as Tone },
            { label: 'Ghế ma', value: String(L.ghost), tone: (L.ghost ? 'danger' : 'ok') as Tone },
            { label: 'Hoàn tiền', value: String(L.refunds), tone: (L.refunds ? 'kernel' : 'muted') as Tone },
            { label: 'p99 giữ ghế', value: `${L.p99} ms`, tone: 'net' as Tone },
            { label: '409 ghế bị lấy', value: fmt(L.conflicts), tone: 'dns' as Tone },
          ];
        })();

  return (
    <Stage label="Đặt vé: giữ ghế có thời hạn">
      <Label x={20} y={32} size={18} weight={700}>
        {s.head}
      </Label>
      <Pill x={940 - (s.phase.text.length * 6.7 + 14)} y={16} text={s.phase.text} tone={s.phase.tone} solid />

      {s.panel === 'timeline' && <Timeline s={s} />}
      {s.panel === 'load' && s.load && <LoadPanel s={s} />}
      {s.panel === 'compare' && <ComparePanel cur={cur} holdMin={holdMin} />}

      <SeatMap s={s} />

      <Html x={576} y={206} w={364} h={130}>
        <MiniTable
          title={s.map === 'live' ? `Postgres · ghế E8: ${hotText}` : 'Postgres · kết quả cuối'}
          tone={s.rows.some((r) => r.tone === 'danger') ? 'danger' : 'kernel'}
          head={['bảng', 'user', 'trạng thái']}
          rows={
            s.map === 'live'
              ? s.rows.map((r) => [r.tbl, r.user, <span key="i" style={{ color: r.tone === 'muted' ? 'var(--muted)' : `var(--c-${r.tone})` }}>{r.info}</span>])
              : [
                  ['bookings', '–', `${s.load?.sold ?? 0} vé`],
                  ['trùng ghế', '–', <span key="d" style={{ color: s.load?.double ? 'var(--c-danger)' : 'var(--c-ok)' }}>{s.load?.double ?? 0} ghế</span>],
                ]
          }
          empty="(chưa có dòng nào cho E8)"
        />
      </Html>

      <Html x={576} y={342} w={364} h={62}>
        <div className={`minitable tone-${usesRedis ? 'dns' : 'muted'}`} style={{ height: '100%', opacity: usesRedis ? 1 : 0.6 }}>
          <div className="minitable-title">Redis</div>
          {usesRedis ? (
            <div style={{ padding: '4px 10px', fontFamily: 'var(--mono)', fontSize: 12.5 }}>
              {s.rkey ? (
                <>
                  hold:S1:E8 = <b style={{ color: 'var(--c-dns)' }}>{s.rkey.v}</b> · TTL {s.rkey.ttl}
                </>
              ) : (
                <span style={{ color: 'var(--muted)' }}>(không có key hold:S1:E8)</span>
              )}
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
        Bán vé một suất chiếu: phòng 96 ghế, khoảng 3.000 người mở sơ đồ ghế trong phút đầu, ai cũng muốn hàng giữa. Người dùng chọn ghế, hệ thống
        giữ ghế 10 phút để thanh toán, cổng thanh toán (PSP) gọi webhook về khi tiền đã trừ. Hạ tầng: 3 instance API, Postgres, Redis.
      </p>
      <ul>
        <li>Một ghế chỉ được bán cho một người.</li>
        <li>Ghế đang giữ thì người khác không giữ được, và biết ngay (409) chứ không phải đợi tới lúc trả tiền.</li>
        <li>Giữ rồi bỏ đi thì sau 10 phút ghế tự trống, không cần ai bấm "huỷ".</li>
        <li>Tiền về sau khi hết hạn giữ: không ra vé trùng, tự động hoàn tiền.</li>
      </ul>

      <h2>Vì sao code ngây thơ hỏng</h2>
      <ul>
        <li>
          <b>Check-then-act</b>: <code>SELECT status</code> rồi <code>UPDATE</code>. Hai người cùng đọc "available", cùng UPDATE; người sau ghi
          đè người trước (lost update). Cả hai nhận "đã giữ ghế".
        </li>
        <li>
          <b>Xác nhận không điều kiện</b>: webhook thanh toán về là INSERT vé, không kiểm ai đang giữ ghế. Hai người trả tiền, hai vé.
        </li>
        <li>
          <b>Không có hạn giữ</b>: <code>status = 'held'</code> không bao giờ tự trở lại <code>available</code>. Người bỏ ngang tạo ra ghế ma.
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
              <code>seat_holds</code> + <code>ON CONFLICT … DO UPDATE … WHERE expires_at {'<'} now()</code>
            </td>
            <td>Đúng, không phụ thuộc job</td>
            <td>Tốt: 1 câu SQL mỗi lượt giữ</td>
            <td>Thấp</td>
            <td>Mặc định: rạp, nhà xe, đặt bàn, đặt lịch</td>
          </tr>
          <tr>
            <td>
              Redis <code>SET key user NX PX 600000</code> + UNIQUE ở bookings
            </td>
            <td>Đúng nếu giữ UNIQUE làm chốt (Redis có thể mất key)</td>
            <td>Rất cao, sơ đồ ghế bằng MGET</td>
            <td>Trung bình: 2 nơi lưu, script nhả hold an toàn</td>
            <td>Sơ đồ rất lớn, rất nóng (concert)</td>
          </tr>
          <tr>
            <td>
              Optimistic <code>version</code> + job nhả ghế
            </td>
            <td>Đúng</td>
            <td>Khá: 2 round-trip, ghi hụt khi tranh nhiều</td>
            <td>Trung bình: retry + job</td>
            <td>Bản ghi nhiều trường, tranh chấp ít</td>
          </tr>
        </tbody>
      </table>
      <p>
        Chi tiết Postgres: <code>INSERT … ON CONFLICT</code> với hai người chèn cùng khoá chính cùng lúc thì người sau <b>chờ</b> người trước
        commit rồi mới đi nhánh DO UPDATE, nên không bao giờ cả hai cùng "thắng". Điều kiện <code>WHERE</code> của nhánh DO UPDATE được kiểm trên
        dòng hiện có: hold còn hạn thì câu lệnh trả 0 dòng.
      </p>
      <p className="muted">
        Đơn giản hoá: số liệu tải (409, hoàn tiền, ghế·phút) đến từ một mô hình minh hoạ. Đồng hồ giữa các máy được coi là đồng bộ; thực tế nên
        dùng <code>now()</code> của Postgres hoặc TTL của Redis thay vì giờ của app server.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Dùng giờ của app server</b> để so hạn giữ: 3 instance lệch giờ vài giây là kết quả khác nhau. Để DB (<code>now()</code>) hoặc Redis
          (TTL) quyết định.
        </li>
        <li>
          <b>Xoá hold Redis bằng DEL thẳng</b>: nếu TTL của mình đã hết và người khác đã giữ, DEL xoá luôn hold của họ. Phải "GET == mình thì DEL"
          trong một script Lua.
        </li>
        <li>
          <b>Gọi PSP khi đang giữ transaction / khoá</b>: thanh toán mất 30 giây tới vài phút. Giữ chỗ bằng dữ liệu có hạn (hold), không bằng
          khoá DB.
        </li>
        <li>
          <b>Quên nhánh hoàn tiền</b>: tiền về trễ là chuyện chắc chắn xảy ra mỗi ngày, không phải hiếm. Phải tự động, có log, có idempotency theo{' '}
          <code>payment_id</code>.
        </li>
        <li>
          <b>Webhook không idempotent</b>: PSP gửi lại webhook khi không nhận được 200. <code>payment_id UNIQUE</code> trên bookings để lần gọi
          thứ hai không tạo vé thứ hai.
        </li>
        <li>
          <b>Sơ đồ ghế quên lọc hold hết hạn</b>: ghế đã trống mà vẫn hiện "đang giữ". Với Cách 1, mọi câu đọc phải có{' '}
          <code>expires_at {'>'} now()</code>.
        </li>
      </ul>

      <h2>Kiểm tra bằng tay</h2>
      <p>Tái hiện tranh ghế bằng hai cửa sổ psql:</p>
      <pre>
        <code>{`-- Cửa sổ 1                                     -- Cửa sổ 2
BEGIN;
INSERT INTO seat_holds VALUES ('S1','E8',1001, now() + interval '10 minutes')
ON CONFLICT (show_id, seat_id) DO UPDATE
  SET user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at
  WHERE seat_holds.expires_at < now()
RETURNING user_id;          -- 1001
                                                BEGIN;
                                                INSERT … ('S1','E8',2002, …) ON CONFLICT … RETURNING user_id;
                                                -- (treo: chờ cửa sổ 1)
COMMIT;
                                                -- → 0 dòng: ghế đã có người giữ còn hạn

-- Giả lập hết hạn rồi thử lại
UPDATE seat_holds SET expires_at = now() - interval '1 second' WHERE seat_id = 'E8';
-- chạy lại INSERT của 2002 → 1 dòng, user_id = 2002`}</code>
      </pre>
      <pre>
        <code>{`# Redis: giữ ghế, xem TTL, thử giữ lần hai
redis-cli SET hold:S1:E8 1001 NX PX 600000     # OK
redis-cli SET hold:S1:E8 2002 NX PX 600000     # (nil)
redis-cli PTTL hold:S1:E8                       # 599412
redis-cli MGET hold:S1:E7 hold:S1:E8 hold:S1:E9 # sơ đồ một hàng

# 200 người tranh 1 ghế, chỉ 1 người được 2xx
seq 200 | xargs -P50 -I{} curl -s -o /dev/null -w "%{http_code}\\n" \\
  -X POST -H "X-User-Id: {}" localhost:8080/shows/S1/seats/E8/hold | sort | uniq -c

# k6: 3.000 người chọn ngẫu nhiên hàng E trong 60 giây, rồi kiểm tra
psql -c "SELECT seat_id, count(*) FROM bookings WHERE show_id='S1' GROUP BY 1 HAVING count(*) > 1"`}</code>
      </pre>
      <p>
        Để thấy bản ngây thơ hỏng trên máy dev: thêm <code>sleep 50 ms</code> giữa SELECT và UPDATE, rồi chạy lệnh xargs ở trên.
      </p>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>Thiết kế luồng giữ ghế 10 phút. Ai/cái gì nhả ghế khi người dùng bỏ đi?</li>
        <li>
          <code>ON CONFLICT DO NOTHING</code> và <code>ON CONFLICT DO UPDATE … WHERE</code> khác nhau thế nào ở bài này?
        </li>
        <li>Tiền về sau khi hold đã hết hạn và ghế đã có người khác giữ: hệ thống làm gì? Nếu ghế vẫn còn trống thì sao?</li>
        <li>Vì sao xoá lock/hold trong Redis phải kiểm giá trị trước khi DEL?</li>
        <li>Optimistic và pessimistic locking: khi nào chọn cái nào? Ví dụ ngoài đặt vé.</li>
        <li>Redis failover làm mất key hold. Hậu quả? Chốt chặn nào cứu?</li>
        <li>Chọn thời gian giữ 5 hay 15 phút dựa trên số liệu gì?</li>
      </ol>

      <h2>Bài tập tự làm</h2>
      <ol>
        <li>Dựng API: <code>GET /shows/:id/seats</code>, <code>POST /shows/:id/seats/:seat/hold</code>, webhook <code>POST /payments/webhook</code>.</li>
        <li>Cài Cách 1 với hạn giữ 60 giây (cho dễ thử). Viết test: 100 goroutine/Promise cùng giữ một ghế, đúng 1 thành công.</li>
        <li>Viết test "tiền về trễ": giữ, chờ 61 giây, người khác giữ, gửi webhook của người đầu → phải hoàn tiền, không có vé.</li>
        <li>Thêm endpoint gia hạn hold khi PSP báo "processing" (UPDATE có điều kiện user_id = mình).</li>
        <li>Cài thêm Cách 2 bằng Redis, tắt Redis giữa chừng (<code>docker stop</code>) và chứng minh UNIQUE ở bookings vẫn chặn vé trùng.</li>
        <li>Làm sơ đồ ghế cập nhật gần thời gian thực (polling 2 giây hoặc WebSocket) và đo số 409 giảm bao nhiêu.</li>
      </ol>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/database/isolation-levels">Mức cô lập transaction</a>, <a href="/courses/database/mvcc">MVCC</a>,{' '}
          <a href="/courses/database/write-skew">Write skew</a>.
        </li>
        <li>
          <a href="/courses/distributed-systems/distributed-lock">Distributed lock</a>: SET NX PX, fencing token, vì sao phải kiểm giá trị trước khi
          xoá.
        </li>
        <li>
          <a href="/courses/scalability-reliability/redis-cache">Redis</a> và <a href="/courses/database/indexing">Index</a> (partial index cho job nhả
          ghế).
        </li>
        <li>
          <a href="/courses/api-security/idempotency-key">Idempotency key</a> cho webhook thanh toán,{' '}
          <a href="/courses/system-design/payment-system">Hệ thống thanh toán</a>.
        </li>
        <li>
          Cùng bộ bài toán thực chiến: <a href="/courses/capstone/flash-sale">Flash sale</a>,{' '}
          <a href="/courses/capstone/voucher-redeem">Mã giảm giá</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'ticket-booking',
  section: 'capstone',
  order: 911,
  level: 'Junior',
  title: 'Đặt vé xem phim: hai người cùng chọn một ghế',
  short: 'Giữ ghế có thời hạn, chống đặt trùng ghế, tự nhả ghế khi hết giờ',
  summary:
    'Giữ ghế 10 phút bằng TTL, UNIQUE constraint, optimistic locking, job nhả ghế hết hạn và trải nghiệm khi ghế vừa bị người khác lấy.',
  code: [
    { name: 'booking', lang: 'go', source: '', variants: BOOKING, caption: 'Code ngây thơ và 3 cách giữ ghế / ra vé' },
    { name: 'schema.sql', lang: 'sql', source: SQL, caption: 'Bảng ghế, giữ chỗ, vé và các câu SQL' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Cách sửa',
      type: 'select',
      options: [
        { value: 'pg', label: 'Cách 1: seat_holds + expires_at (Postgres)' },
        { value: 'redis', label: 'Cách 2: Redis SET NX PX' },
        { value: 'version', label: 'Cách 3: optimistic version + job' },
      ],
    },
    {
      key: 'ending',
      label: 'Kết thúc',
      type: 'select',
      options: [
        { value: 'late', label: 'A trả tiền SAU khi hết giờ giữ' },
        { value: 'abandon', label: 'A bỏ đi, không trả tiền' },
        { value: 'pay', label: 'A trả tiền đúng hạn' },
      ],
    },
    { key: 'holdMin', label: 'Thời gian giữ ghế (phút)', type: 'range', min: 5, max: 15, step: 5 },
  ],
  defaults: { strategy: 'pg', ending: 'late', holdMin: 10 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Request của khách' },
    { tone: 'kernel', label: 'Ghế đang giữ, Postgres' },
    { tone: 'dns', label: 'Ghế đang xem, Redis, 409' },
    { tone: 'ok', label: 'Vé hợp lệ' },
    { tone: 'danger', label: 'Bán trùng, ghế ma' },
    { tone: 'muted', label: 'Ghế trống / đã bán trước' },
  ],
};

export default lesson;
