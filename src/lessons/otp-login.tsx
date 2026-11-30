import type { Lesson, CodeFile, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Level = 'ttl' | 'attempts' | 'full';
type Store = 'redis' | 'pg';
type Viz = 'flow' | 'sms' | 'rng' | 'brute' | 'race' | 'cost' | 'limits';

interface Cell {
  t: string;
  tone?: Tone;
}
interface Row {
  t: string;
  c: (Cell | null)[];
}
interface Stat {
  v: string;
  tone: Tone;
}
interface KV {
  k: string;
  v: string;
  ttl: string;
  hl?: boolean;
  tone?: Tone;
}
interface S {
  phase: string;
  mode: 'sim' | 'compare';
  rows: Row[];
  lanes: string[];
  storeTitle: string;
  store: KV[];
  viz: Viz;
  sms: string;
  tried: number; // số mã đã thử (trên 1.000.000)
  bruteSub: string; // ghi chú thay thế (khi mỗi mã là một lần xổ số mới)
  race: ('try' | 'block')[];
  raceNote: string;
  cost: { sms: number; note: string };
  rules: Record<RuleKey, boolean>;
  stats: { perCode: Stat; p: Stat; t50: Stat; sms: Stat; money: Stat; lan: Stat };
}

type RuleKey = 'csprng' | 'hmac' | 'ttl' | 'once' | 'ct' | 'att' | 'cd' | 'day' | 'ip';
const RULES: { k: RuleKey; t: string }[] = [
  { k: 'csprng', t: 'Mã từ CSPRNG' },
  { k: 'hmac', t: 'Chỉ lưu HMAC' },
  { k: 'ttl', t: 'TTL 5 phút' },
  { k: 'once', t: 'Dùng một lần' },
  { k: 'ct', t: 'So thời gian hằng' },
  { k: 'att', t: '≤ 5 lần thử (atomic)' },
  { k: 'cd', t: 'Cooldown gửi lại 60 s' },
  { k: 'day', t: '≤ 5 mã/ngày mỗi số' },
  { k: 'ip', t: '≤ 5 lần gửi/phút mỗi IP' },
];

const SPACE = 1_000_000;
const SMS_COST = 800; // ₫ mỗi tin
const PHONE = '0901…567';
const CODE = '482913';
const HASH = '9f2c…e1';
const BOT_IPS = 50;
const BUDGET = 6000; // SMS/giờ: ngưỡng ngắt tự động

const fmt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const money = (vnd: number) =>
  vnd >= 1e9
    ? `${(vnd / 1e9).toFixed(1).replace('.', ',')} tỷ ₫`
    : vnd >= 1e6
      ? `${(vnd / 1e6).toFixed(1).replace('.', ',')} triệu ₫`
      : `${fmt(vnd)} ₫`;
function dur(sec: number) {
  if (!isFinite(sec)) return '∞';
  if (sec < 90) return `${Math.round(sec)} giây`;
  if (sec < 5400) return `${Math.round(sec / 60)} phút`;
  if (sec < 172800) return `${(sec / 3600).toFixed(1).replace('.', ',')} giờ`;
  if (sec < 86400 * 730) return `${Math.round(sec / 86400)} ngày`;
  return `${Math.round(sec / (86400 * 365))} năm`;
}
const pct = (p: number) => (p >= 0.995 ? '~100%' : p >= 0.01 ? `${(p * 100).toFixed(1).replace('.', ',')}%` : p >= 1e-4 ? `${(p * 100).toFixed(3).replace('.', ',')}%` : `${(p * 100).toFixed(4).replace('.', ',')}%`);

/** Thời gian và chi phí để bot có 50% cơ hội đoán trúng, theo mức phòng thủ. */
function attack(level: Level | 'naive', r: number) {
  if (level === 'naive') {
    return { perCode: 'vô hạn', pCode: 1, t50: 500_000 / r, codes50: 1, cost50: 0 };
  }
  if (level === 'ttl') {
    const tries = Math.min(SPACE, r * 300);
    const p = tries / SPACE;
    const codes = p >= 1 ? 1 : Math.ceil(Math.log(0.5) / Math.log(1 - p));
    return { perCode: fmt(tries), pCode: p, t50: codes * 300, codes50: codes, cost50: codes * SMS_COST };
  }
  if (level === 'attempts') {
    const p = 5 / SPACE;
    const codes = Math.ceil(Math.LN2 / p);
    return { perCode: '5', pCode: p, t50: (codes * 6) / r, codes50: codes, cost50: codes * SMS_COST };
  }
  const pDay = 25 / SPACE;
  return { perCode: '5', pCode: 5 / SPACE, t50: (Math.LN2 / pDay) * 86400, codes50: Math.ceil(Math.LN2 / pDay) * 5, cost50: 0 };
}
/** Số SMS bot ép server gửi trong 1 giờ (SMS pumping). */
const pumpPerHour = (level: Level | 'naive', r: number) => (level === 'full' ? Math.min(BUDGET, BOT_IPS * 5 * 60, r * 3600) : r * 3600);

/* ---------------- Code ---------------- */

const OTP: CodeFile['variants'] = {
  go: {
    file: 'otp.go',
    source: `// otp.go: đăng nhập bằng OTP qua SMS (pgx + go-redis)

// ❌ Ngây thơ: PRNG thường, lưu mã rõ, không hạn, ai gọi cũng gửi
func sendNaive(ctx context.Context, phone string) error {
	code := fmt.Sprintf("%06d", mrand.Intn(1_000_000)) // math/rand: đoán được «nRand»
	_, err := db.Exec(ctx, "INSERT INTO otps (phone, code) VALUES ($1, $2)", phone, code) // mã rõ, không hạn «nStore»
	if err != nil { return err }
	return sms.Send(ctx, phone, "Ma dang nhap: "+code) // không giới hạn ai gọi, gọi bao nhiêu «nSms»
}

func verifyNaive(ctx context.Context, phone, code string) (bool, error) {
	var attempts int // "vá" vội: đọc số lần thử rồi mới tăng
	db.QueryRow(ctx, "SELECT attempts FROM otps WHERE phone = $1 ORDER BY created_at DESC LIMIT 1", phone).Scan(&attempts) «nAttRead»
	if attempts >= 5 { return false, errTooMany } «nAttRead»
	var ok bool
	db.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM otps WHERE phone = $1 AND code = $2)", phone, code).Scan(&ok) «nCheck»
	db.Exec(ctx, "UPDATE otps SET attempts = attempts + 1 WHERE phone = $1", phone) // quá muộn «nAttWrite»
	return ok, nil // mã cũ vẫn đúng mãi, dùng lại được «nCheck»
}

// ✅ Gửi mã: giới hạn trước, sinh mã sau
func sendOTP(ctx context.Context, phone, ip string) error {
	if n := incrWindow(ctx, "rl:ip:"+ip, time.Minute); n > 5 { return errTooFast } // ≤ 5 lần/phút mỗi IP «rlIp»
	if ok, _ := rdb.SetNX(ctx, "otp:cd:"+phone, 1, 60*time.Second).Result(); !ok { «cooldown»
		return errWait60 // còn trong 60 s cooldown: không gửi «cooldown»
	}
	if n := incrWindow(ctx, "otp:day:"+phone, 24*time.Hour); n > 5 { return errDaily } // ≤ 5 mã/ngày mỗi số «rlPhone»
	n, _ := crand.Int(crand.Reader, big.NewInt(1_000_000)) // crypto/rand: CSPRNG «cRand»
	code := fmt.Sprintf("%06d", n.Int64()) «cRand»
	pipe := rdb.TxPipeline() «store»
	pipe.HSet(ctx, "otp:"+phone, "h", otpHMAC(phone, code), "attempts", 0) // không lưu mã rõ «store»
	pipe.Expire(ctx, "otp:"+phone, 5*time.Minute) // TTL 5 phút «store»
	if _, err := pipe.Exec(ctx); err != nil { return err } «store»
	return sms.Send(ctx, phone, "Ma dang nhap: "+code+" (het han sau 5 phut)") «sms»
}

func otpHMAC(phone, code string) string { «hmac»
	m := hmac.New(sha256.New, otpSecret) // khoá bí mật của server, không nằm trong Redis/DB «hmac»
	m.Write([]byte(phone + ":" + code)) «hmac»
	return hex.EncodeToString(m.Sum(nil))
}

// Chỉ tăng nếu mã còn sống (EXISTS), atomic trong Redis
var attScript = redis.NewScript(\`if redis.call('EXISTS', KEYS[1]) == 0 then return -1 end «attIncr»
return redis.call('HINCRBY', KEYS[1], 'attempts', 1)\`) «attIncr»

// ✅ Xác minh: đếm TRƯỚC, so sau, đúng thì xoá
func verifyOTP(ctx context.Context, phone, code string) (bool, error) {
	n, err := attScript.Run(ctx, rdb, []string{"otp:" + phone}).Int64() «attIncr»
	if err != nil || n == -1 { return false, errExpired } // hết hạn / chưa gửi «attIncr»
	if n > 5 { rdb.Del(ctx, "otp:"+phone); return false, errTooMany } // lần thứ 6: huỷ mã «attLock»
	want, err := rdb.HGet(ctx, "otp:"+phone, "h").Result() «getHash»
	if err != nil { return false, errExpired } «getHash»
	if !hmac.Equal([]byte(want), []byte(otpHMAC(phone, code))) { return false, nil } // so thời gian hằng «ctCompare»
	deleted, _ := rdb.Del(ctx, "otp:"+phone).Result() // dùng một lần «oneTime»
	return deleted == 1, nil // 2 request đúng cùng lúc: chỉ 1 được đăng nhập «oneTime»
}

// ✅ Cùng logic, lưu mã trong Postgres (giới hạn gửi vẫn dùng Redis)
func saveOTPPg(ctx context.Context, phone, h string) error {
	_, err := db.Exec(ctx, \`INSERT INTO otp_codes (phone, code_hash, expires_at) «pgSave»
		VALUES ($1, $2, now() + interval '5 minutes') ON CONFLICT (phone) DO UPDATE «pgSave»
		SET code_hash = EXCLUDED.code_hash, attempts = 0, expires_at = EXCLUDED.expires_at\`, phone, h) «pgSave»
	return err
}

func verifyOTPPg(ctx context.Context, phone, code string) (bool, error) {
	var want string
	var n int
	err := db.QueryRow(ctx, \`UPDATE otp_codes SET attempts = attempts + 1 «pgAtt»
		WHERE phone = $1 AND expires_at > now() RETURNING code_hash, attempts\`, phone).Scan(&want, &n) «pgAtt»
	if errors.Is(err, pgx.ErrNoRows) { return false, errExpired } «pgAtt»
	if n > 5 { return false, errTooMany } «pgAtt»
	if !hmac.Equal([]byte(want), []byte(otpHMAC(phone, code))) { return false, nil } «pgCmp»
	tag, err := db.Exec(ctx, "DELETE FROM otp_codes WHERE phone = $1 AND code_hash = $2", phone, want) «pgDel»
	return tag.RowsAffected() == 1, err // dùng một lần «pgDel»
}
`,
  },
  node: {
    file: 'otp.ts',
    source: `// otp.ts: đăng nhập bằng OTP qua SMS (pg + ioredis)
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

// ❌ Ngây thơ: PRNG thường, lưu mã rõ, không hạn, ai gọi cũng gửi
async function sendNaive(phone: string) {
  const code = String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0"); // đoán được «nRand»
  await pool.query("INSERT INTO otps (phone, code) VALUES ($1, $2)", [phone, code]); // mã rõ, không hạn «nStore»
  await sms.send(phone, \`Ma dang nhap: \${code}\`); // không giới hạn ai gọi, gọi bao nhiêu «nSms»
}

async function verifyNaive(phone: string, code: string): Promise<boolean> {
  const a = await pool.query("SELECT attempts FROM otps WHERE phone = $1 ORDER BY created_at DESC LIMIT 1", [phone]); «nAttRead»
  if (a.rows[0]?.attempts >= 5) throw new TooMany(); // "vá" vội: đọc rồi mới tăng «nAttRead»
  const r = await pool.query("SELECT 1 FROM otps WHERE phone = $1 AND code = $2", [phone, code]); «nCheck»
  await pool.query("UPDATE otps SET attempts = attempts + 1 WHERE phone = $1", [phone]); // quá muộn «nAttWrite»
  return r.rowCount! > 0; // mã cũ vẫn đúng mãi, dùng lại được «nCheck»
}

// ✅ Gửi mã: giới hạn trước, sinh mã sau
async function sendOTP(phone: string, ip: string) {
  if ((await incrWindow(\`rl:ip:\${ip}\`, 60)) > 5) throw new TooFast(); // ≤ 5 lần/phút mỗi IP «rlIp»
  const ok = await redis.set(\`otp:cd:\${phone}\`, "1", "EX", 60, "NX"); «cooldown»
  if (ok !== "OK") throw new Wait60(); // còn trong 60 s cooldown: không gửi «cooldown»
  if ((await incrWindow(\`otp:day:\${phone}\`, 86400)) > 5) throw new Daily(); // ≤ 5 mã/ngày mỗi số «rlPhone»
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0"); // CSPRNG của node:crypto «cRand»
  await redis.multi() «store»
    .hset(\`otp:\${phone}\`, "h", otpHmac(phone, code), "attempts", 0) // không lưu mã rõ «store»
    .expire(\`otp:\${phone}\`, 300) // TTL 5 phút «store»
    .exec(); «store»
  await sms.send(phone, \`Ma dang nhap: \${code} (het han sau 5 phut)\`); «sms»
}

const otpHmac = (phone: string, code: string) => «hmac»
  createHmac("sha256", OTP_SECRET).update(\`\${phone}:\${code}\`).digest("hex"); // khoá bí mật của server «hmac»

// Chỉ tăng nếu mã còn sống (EXISTS), atomic trong Redis
const ATT_LUA = \`if redis.call('EXISTS', KEYS[1]) == 0 then return -1 end «attIncr»
return redis.call('HINCRBY', KEYS[1], 'attempts', 1)\`; «attIncr»

// ✅ Xác minh: đếm TRƯỚC, so sau, đúng thì xoá
async function verifyOTP(phone: string, code: string): Promise<boolean> {
  const n = Number(await redis.eval(ATT_LUA, 1, \`otp:\${phone}\`)); «attIncr»
  if (n === -1) throw new Expired(); // hết hạn / chưa gửi «attIncr»
  if (n > 5) { await redis.del(\`otp:\${phone}\`); throw new TooMany(); } // lần thứ 6: huỷ mã «attLock»
  const want = await redis.hget(\`otp:\${phone}\`, "h"); «getHash»
  if (want === null) throw new Expired(); «getHash»
  const got = otpHmac(phone, code);
  if (!timingSafeEqual(Buffer.from(want, "hex"), Buffer.from(got, "hex"))) return false; // so thời gian hằng «ctCompare»
  const deleted = await redis.del(\`otp:\${phone}\`); // dùng một lần «oneTime»
  return deleted === 1; // 2 request đúng cùng lúc: chỉ 1 được đăng nhập «oneTime»
}

// ✅ Cùng logic, lưu mã trong Postgres (giới hạn gửi vẫn dùng Redis)
async function saveOTPPg(phone: string, h: string) {
  await pool.query(\`INSERT INTO otp_codes (phone, code_hash, expires_at) «pgSave»
    VALUES ($1, $2, now() + interval '5 minutes') ON CONFLICT (phone) DO UPDATE «pgSave»
    SET code_hash = EXCLUDED.code_hash, attempts = 0, expires_at = EXCLUDED.expires_at\`, [phone, h]); «pgSave»
}

async function verifyOTPPg(phone: string, code: string): Promise<boolean> {
  const r = await pool.query(\`UPDATE otp_codes SET attempts = attempts + 1 «pgAtt»
    WHERE phone = $1 AND expires_at > now() RETURNING code_hash, attempts\`, [phone]); «pgAtt»
  if (r.rowCount === 0) throw new Expired(); «pgAtt»
  if (r.rows[0].attempts > 5) throw new TooMany(); «pgAtt»
  const want = r.rows[0].code_hash as string;
  if (!timingSafeEqual(Buffer.from(want, "hex"), Buffer.from(otpHmac(phone, code), "hex"))) return false; «pgCmp»
  const d = await pool.query("DELETE FROM otp_codes WHERE phone = $1 AND code_hash = $2", [phone, want]); «pgDel»
  return d.rowCount === 1; // dùng một lần «pgDel»
}
`,
  },
  java: {
    file: 'OtpService.java',
    source: `// OtpService.java: đăng nhập bằng OTP qua SMS (JdbcTemplate + Spring Data Redis)
@Service
@RequiredArgsConstructor
class OtpService {
  private final JdbcTemplate jdbc;
  private final StringRedisTemplate redis;
  private static final SecureRandom RNG = new SecureRandom();

  // ❌ Ngây thơ: PRNG thường, lưu mã rõ, không hạn, ai gọi cũng gửi
  void sendNaive(String phone) {
    String code = String.format("%06d", new Random().nextInt(1_000_000)); // java.util.Random: đoán được «nRand»
    jdbc.update("INSERT INTO otps (phone, code) VALUES (?, ?)", phone, code); // mã rõ, không hạn «nStore»
    sms.send(phone, "Ma dang nhap: " + code); // không giới hạn ai gọi, gọi bao nhiêu «nSms»
  }

  boolean verifyNaive(String phone, String code) {
    Integer attempts = jdbc.queryForObject( «nAttRead»
        "SELECT attempts FROM otps WHERE phone = ? ORDER BY created_at DESC LIMIT 1", Integer.class, phone); «nAttRead»
    if (attempts != null && attempts >= 5) throw new TooManyAttempts(); // "vá" vội: đọc rồi mới tăng «nAttRead»
    Boolean ok = jdbc.queryForObject("SELECT EXISTS (SELECT 1 FROM otps WHERE phone = ? AND code = ?)", «nCheck»
        Boolean.class, phone, code); «nCheck»
    jdbc.update("UPDATE otps SET attempts = attempts + 1 WHERE phone = ?", phone); // quá muộn «nAttWrite»
    return Boolean.TRUE.equals(ok); // mã cũ vẫn đúng mãi, dùng lại được «nCheck»
  }

  // ✅ Gửi mã: giới hạn trước, sinh mã sau
  void sendOtp(String phone, String ip) {
    if (incrWindow("rl:ip:" + ip, Duration.ofMinutes(1)) > 5) throw new TooFast(); // ≤ 5 lần/phút mỗi IP «rlIp»
    Boolean ok = redis.opsForValue().setIfAbsent("otp:cd:" + phone, "1", Duration.ofSeconds(60)); «cooldown»
    if (!Boolean.TRUE.equals(ok)) throw new Wait60(); // còn trong 60 s cooldown: không gửi «cooldown»
    if (incrWindow("otp:day:" + phone, Duration.ofDays(1)) > 5) throw new DailyLimit(); // ≤ 5 mã/ngày mỗi số «rlPhone»
    String code = String.format("%06d", RNG.nextInt(1_000_000)); // SecureRandom: CSPRNG «cRand»
    redis.executePipelined((RedisCallback<Object>) c -> { «store»
      c.hashCommands().hMSet(("otp:" + phone).getBytes(), Map.of("h".getBytes(), otpHmac(phone, code).getBytes(), «store»
          "attempts".getBytes(), "0".getBytes())); // không lưu mã rõ «store»
      c.keyCommands().expire(("otp:" + phone).getBytes(), 300); // TTL 5 phút «store»
      return null; «store»
    }); «store»
    sms.send(phone, "Ma dang nhap: " + code + " (het han sau 5 phut)"); «sms»
  }

  String otpHmac(String phone, String code) { «hmac»
    return new HmacUtils(HmacAlgorithms.HMAC_SHA_256, otpSecret).hmacHex(phone + ":" + code); // khoá bí mật «hmac»
  }

  // Chỉ tăng nếu mã còn sống (EXISTS), atomic trong Redis
  static final RedisScript<Long> ATT = RedisScript.of(""" «attIncr»
      if redis.call('EXISTS', KEYS[1]) == 0 then return -1 end
      return redis.call('HINCRBY', KEYS[1], 'attempts', 1)""", Long.class); «attIncr»

  // ✅ Xác minh: đếm TRƯỚC, so sau, đúng thì xoá
  boolean verifyOtp(String phone, String code) {
    long n = redis.execute(ATT, List.of("otp:" + phone)); «attIncr»
    if (n == -1) throw new Expired(); // hết hạn / chưa gửi «attIncr»
    if (n > 5) { redis.delete("otp:" + phone); throw new TooManyAttempts(); } // lần thứ 6: huỷ mã «attLock»
    Object want = redis.opsForHash().get("otp:" + phone, "h"); «getHash»
    if (want == null) throw new Expired(); «getHash»
    if (!MessageDigest.isEqual(want.toString().getBytes(), otpHmac(phone, code).getBytes())) return false; // so thời gian hằng «ctCompare»
    return Boolean.TRUE.equals(redis.delete("otp:" + phone)); // dùng một lần: chỉ 1 request xoá được «oneTime»
  }

  // ✅ Cùng logic, lưu mã trong Postgres (giới hạn gửi vẫn dùng Redis)
  void saveOtpPg(String phone, String h) {
    jdbc.update(""" «pgSave»
        INSERT INTO otp_codes (phone, code_hash, expires_at) VALUES (?, ?, now() + interval '5 minutes')
        ON CONFLICT (phone) DO UPDATE
        SET code_hash = EXCLUDED.code_hash, attempts = 0, expires_at = EXCLUDED.expires_at""", phone, h); «pgSave»
  }

  @Transactional
  boolean verifyOtpPg(String phone, String code) {
    var rows = jdbc.queryForList(""" «pgAtt»
        UPDATE otp_codes SET attempts = attempts + 1
        WHERE phone = ? AND expires_at > now() RETURNING code_hash, attempts""", phone); «pgAtt»
    if (rows.isEmpty()) throw new Expired(); «pgAtt»
    if ((Integer) rows.get(0).get("attempts") > 5) throw new TooManyAttempts(); «pgAtt»
    String want = (String) rows.get(0).get("code_hash");
    if (!MessageDigest.isEqual(want.getBytes(), otpHmac(phone, code).getBytes())) return false; «pgCmp»
    return jdbc.update("DELETE FROM otp_codes WHERE phone = ? AND code_hash = ?", phone, want) == 1; // dùng một lần «pgDel»
  }
}
`,
  },
  csharp: {
    file: 'OtpService.cs',
    source: `// OtpService.cs: đăng nhập bằng OTP qua SMS (Npgsql + Dapper + StackExchange.Redis)
public class OtpService(NpgsqlDataSource ds, IDatabase redis, ISms sms, byte[] otpSecret)
{
    // ❌ Ngây thơ: PRNG thường, lưu mã rõ, không hạn, ai gọi cũng gửi
    public async Task SendNaive(string phone) {
        var code = new Random().Next(1_000_000).ToString("D6"); // System.Random: đoán được «nRand»
        await using var db = await ds.OpenConnectionAsync();
        await db.ExecuteAsync("INSERT INTO otps (phone, code) VALUES (@phone, @code)", new { phone, code }); // mã rõ «nStore»
        await sms.Send(phone, $"Ma dang nhap: {code}"); // không giới hạn ai gọi, gọi bao nhiêu «nSms»
    }

    public async Task<bool> VerifyNaive(string phone, string code) {
        await using var db = await ds.OpenConnectionAsync();
        var attempts = await db.ExecuteScalarAsync<int?>( «nAttRead»
            "SELECT attempts FROM otps WHERE phone = @phone ORDER BY created_at DESC LIMIT 1", new { phone }); «nAttRead»
        if (attempts >= 5) throw new TooManyAttempts(); // "vá" vội: đọc rồi mới tăng «nAttRead»
        var ok = await db.ExecuteScalarAsync<bool>( «nCheck»
            "SELECT EXISTS (SELECT 1 FROM otps WHERE phone = @phone AND code = @code)", new { phone, code }); «nCheck»
        await db.ExecuteAsync("UPDATE otps SET attempts = attempts + 1 WHERE phone = @phone", new { phone }); // quá muộn «nAttWrite»
        return ok; // mã cũ vẫn đúng mãi, dùng lại được «nCheck»
    }

    // ✅ Gửi mã: giới hạn trước, sinh mã sau
    public async Task SendOtp(string phone, string ip) {
        if (await IncrWindow($"rl:ip:{ip}", TimeSpan.FromMinutes(1)) > 5) throw new TooFast(); // ≤ 5 lần/phút mỗi IP «rlIp»
        if (!await redis.StringSetAsync($"otp:cd:{phone}", 1, TimeSpan.FromSeconds(60), When.NotExists)) «cooldown»
            throw new Wait60(); // còn trong 60 s cooldown: không gửi «cooldown»
        if (await IncrWindow($"otp:day:{phone}", TimeSpan.FromDays(1)) > 5) throw new DailyLimit(); // ≤ 5 mã/ngày «rlPhone»
        var code = RandomNumberGenerator.GetInt32(0, 1_000_000).ToString("D6"); // CSPRNG «cRand»
        var tx = redis.CreateTransaction(); «store»
        _ = tx.HashSetAsync($"otp:{phone}", [new("h", OtpHmac(phone, code)), new("attempts", 0)]); // không lưu mã rõ «store»
        _ = tx.KeyExpireAsync($"otp:{phone}", TimeSpan.FromMinutes(5)); // TTL 5 phút «store»
        await tx.ExecuteAsync(); «store»
        await sms.Send(phone, $"Ma dang nhap: {code} (het han sau 5 phut)"); «sms»
    }

    string OtpHmac(string phone, string code) => «hmac»
        Convert.ToHexString(HMACSHA256.HashData(otpSecret, Encoding.UTF8.GetBytes($"{phone}:{code}"))); // khoá bí mật «hmac»

    // Chỉ tăng nếu mã còn sống (EXISTS), atomic trong Redis
    const string AttLua = """ «attIncr»
        if redis.call('EXISTS', KEYS[1]) == 0 then return -1 end
        return redis.call('HINCRBY', KEYS[1], 'attempts', 1) """; «attIncr»

    // ✅ Xác minh: đếm TRƯỚC, so sau, đúng thì xoá
    public async Task<bool> VerifyOtp(string phone, string code) {
        var n = (long)await redis.ScriptEvaluateAsync(AttLua, [(RedisKey)$"otp:{phone}"]); «attIncr»
        if (n == -1) throw new Expired(); // hết hạn / chưa gửi «attIncr»
        if (n > 5) { await redis.KeyDeleteAsync($"otp:{phone}"); throw new TooManyAttempts(); } // lần thứ 6: huỷ mã «attLock»
        var want = await redis.HashGetAsync($"otp:{phone}", "h"); «getHash»
        if (want.IsNull) throw new Expired(); «getHash»
        var same = CryptographicOperations.FixedTimeEquals( // so thời gian hằng «ctCompare»
            Encoding.ASCII.GetBytes(want.ToString()), Encoding.ASCII.GetBytes(OtpHmac(phone, code))); «ctCompare»
        if (!same) return false;
        return await redis.KeyDeleteAsync($"otp:{phone}"); // dùng một lần: chỉ 1 request xoá được «oneTime»
    }

    // ✅ Cùng logic, lưu mã trong Postgres (giới hạn gửi vẫn dùng Redis)
    public async Task SaveOtpPg(NpgsqlConnection db, string phone, string h) =>
        await db.ExecuteAsync(""" «pgSave»
            INSERT INTO otp_codes (phone, code_hash, expires_at) VALUES (@phone, @h, now() + interval '5 minutes')
            ON CONFLICT (phone) DO UPDATE
            SET code_hash = EXCLUDED.code_hash, attempts = 0, expires_at = EXCLUDED.expires_at """, new { phone, h }); «pgSave»

    public async Task<bool> VerifyOtpPg(string phone, string code) {
        await using var db = await ds.OpenConnectionAsync();
        var row = await db.QuerySingleOrDefaultAsync<(string Hash, int Attempts)?>(""" «pgAtt»
            UPDATE otp_codes SET attempts = attempts + 1
            WHERE phone = @phone AND expires_at > now() RETURNING code_hash, attempts """, new { phone }); «pgAtt»
        if (row is null) throw new Expired(); «pgAtt»
        if (row.Value.Attempts > 5) throw new TooManyAttempts(); «pgAtt»
        if (!CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(row.Value.Hash), «pgCmp»
                Encoding.ASCII.GetBytes(OtpHmac(phone, code)))) return false; «pgCmp»
        var del = await db.ExecuteAsync("DELETE FROM otp_codes WHERE phone = @phone AND code_hash = @h", «pgDel»
            new { phone, h = row.Value.Hash }); «pgDel»
        return del == 1; // dùng một lần «pgDel»
    }
}
`,
  },
  rust: {
    file: 'otp.rs',
    source: `// otp.rs: đăng nhập bằng OTP qua SMS (sqlx + redis-rs, anyhow::Result)

// ❌ Ngây thơ: PRNG thường, lưu mã rõ, không hạn, ai gọi cũng gửi
async fn send_naive(db: &PgPool, phone: &str) -> Result<()> {
    let code = format!("{:06}", fastrand::u32(..1_000_000)); // wyrand: nhanh nhưng đoán được «nRand»
    sqlx::query("INSERT INTO otps (phone, code) VALUES ($1, $2)").bind(phone).bind(&code).execute(db).await?; // mã rõ «nStore»
    sms::send(phone, &format!("Ma dang nhap: {code}")).await // không giới hạn ai gọi, gọi bao nhiêu «nSms»
}

async fn verify_naive(db: &PgPool, phone: &str, code: &str) -> Result<bool> {
    let attempts: Option<i32> = sqlx::query_scalar( «nAttRead»
        "SELECT attempts FROM otps WHERE phone = $1 ORDER BY created_at DESC LIMIT 1").bind(phone).fetch_optional(db).await?; «nAttRead»
    if attempts.unwrap_or(0) >= 5 { bail!("too many attempts"); } // "vá" vội: đọc rồi mới tăng «nAttRead»
    let ok: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM otps WHERE phone = $1 AND code = $2)") «nCheck»
        .bind(phone).bind(code).fetch_one(db).await?; «nCheck»
    sqlx::query("UPDATE otps SET attempts = attempts + 1 WHERE phone = $1").bind(phone).execute(db).await?; // quá muộn «nAttWrite»
    Ok(ok) // mã cũ vẫn đúng mãi, dùng lại được «nCheck»
}

// ✅ Gửi mã: giới hạn trước, sinh mã sau
async fn send_otp(r: &mut ConnectionManager, phone: &str, ip: &str) -> Result<()> {
    if incr_window(r, &format!("rl:ip:{ip}"), 60).await? > 5 { bail!(TooFast); } // ≤ 5 lần/phút mỗi IP «rlIp»
    let ok: Option<String> = redis::cmd("SET").arg(format!("otp:cd:{phone}")).arg(1) «cooldown»
        .arg("EX").arg(60).arg("NX").query_async(r).await?; «cooldown»
    if ok.is_none() { bail!(Wait60); } // còn trong 60 s cooldown: không gửi «cooldown»
    if incr_window(r, &format!("otp:day:{phone}"), 86_400).await? > 5 { bail!(Daily); } // ≤ 5 mã/ngày mỗi số «rlPhone»
    let code = format!("{:06}", OsRng.gen_range(0..1_000_000)); // OsRng: CSPRNG của hệ điều hành «cRand»
    let key = format!("otp:{phone}");
    let _: () = redis::pipe().atomic() «store»
        .hset_multiple(&key, &[("h", otp_hmac(phone, &code)), ("attempts", "0".into())]) // không lưu mã rõ «store»
        .expire(&key, 300) // TTL 5 phút «store»
        .query_async(r).await?; «store»
    sms::send(phone, &format!("Ma dang nhap: {code} (het han sau 5 phut)")).await «sms»
}

fn otp_hmac(phone: &str, code: &str) -> String { «hmac»
    let mut m = Hmac::<Sha256>::new_from_slice(&OTP_SECRET).unwrap(); // khoá bí mật của server «hmac»
    m.update(format!("{phone}:{code}").as_bytes()); «hmac»
    hex::encode(m.finalize().into_bytes())
}

// Chỉ tăng nếu mã còn sống (EXISTS), atomic trong Redis
static ATT: LazyLock<Script> = LazyLock::new(|| Script::new(r#" «attIncr»
if redis.call('EXISTS', KEYS[1]) == 0 then return -1 end
return redis.call('HINCRBY', KEYS[1], 'attempts', 1)"#)); «attIncr»

// ✅ Xác minh: đếm TRƯỚC, so sau, đúng thì xoá
async fn verify_otp(r: &mut ConnectionManager, phone: &str, code: &str) -> Result<bool> {
    let key = format!("otp:{phone}");
    let n: i64 = ATT.key(&key).invoke_async(r).await?; «attIncr»
    if n == -1 { bail!(Expired); } // hết hạn / chưa gửi «attIncr»
    if n > 5 { let _: () = r.del(&key).await?; bail!(TooMany); } // lần thứ 6: huỷ mã «attLock»
    let want: Option<String> = r.hget(&key, "h").await?; «getHash»
    let Some(want) = want else { bail!(Expired) }; «getHash»
    if !bool::from(want.as_bytes().ct_eq(otp_hmac(phone, code).as_bytes())) { return Ok(false); } // subtle: thời gian hằng «ctCompare»
    let deleted: i64 = r.del(&key).await?; // dùng một lần «oneTime»
    Ok(deleted == 1) // 2 request đúng cùng lúc: chỉ 1 được đăng nhập «oneTime»
}

// ✅ Cùng logic, lưu mã trong Postgres (giới hạn gửi vẫn dùng Redis)
async fn save_otp_pg(db: &PgPool, phone: &str, h: &str) -> Result<()> {
    sqlx::query("INSERT INTO otp_codes (phone, code_hash, expires_at) \\ «pgSave»
        VALUES ($1, $2, now() + interval '5 minutes') ON CONFLICT (phone) DO UPDATE \\ «pgSave»
        SET code_hash = EXCLUDED.code_hash, attempts = 0, expires_at = EXCLUDED.expires_at").bind(phone).bind(h).execute(db).await?; «pgSave»
    Ok(())
}

async fn verify_otp_pg(db: &PgPool, phone: &str, code: &str) -> Result<bool> {
    let row: Option<(String, i32)> = sqlx::query_as("UPDATE otp_codes SET attempts = attempts + 1 \\ «pgAtt»
        WHERE phone = $1 AND expires_at > now() RETURNING code_hash, attempts").bind(phone).fetch_optional(db).await?; «pgAtt»
    let Some((want, n)) = row else { bail!(Expired) }; «pgAtt»
    if n > 5 { bail!(TooMany); } «pgAtt»
    if !bool::from(want.as_bytes().ct_eq(otp_hmac(phone, code).as_bytes())) { return Ok(false); } «pgCmp»
    let del = sqlx::query("DELETE FROM otp_codes WHERE phone = $1 AND code_hash = $2").bind(phone).bind(&want).execute(db).await?; «pgDel»
    Ok(del.rows_affected() == 1) // dùng một lần «pgDel»
}
`,
  },
};

const SQL = `-- otp.sql (PostgreSQL)
-- ❌ Bảng ngây thơ: mã rõ, không hạn, mỗi lần gửi thêm một dòng
CREATE TABLE otps (
  phone       text        NOT NULL,
  code        text        NOT NULL,
  attempts    int         NOT NULL DEFAULT 0,   -- thêm vào sau, khi bị dò mã
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ✅ Mỗi số điện thoại tối đa MỘT mã đang sống
CREATE TABLE otp_codes (
  phone       text        PRIMARY KEY,
  code_hash   text        NOT NULL,             -- HMAC-SHA256(secret, phone:code), hex
  attempts    int         NOT NULL DEFAULT 0,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Gửi mã mới: ghi đè mã cũ, reset số lần thử
INSERT INTO otp_codes (phone, code_hash, expires_at)
VALUES ($1, $2, now() + interval '5 minutes')
ON CONFLICT (phone) DO UPDATE
  SET code_hash = EXCLUDED.code_hash, attempts = 0, expires_at = EXCLUDED.expires_at;

-- Xác minh 1: tăng số lần thử TRƯỚC khi so. UPDATE khoá dòng → request song song xếp hàng
UPDATE otp_codes SET attempts = attempts + 1
 WHERE phone = $1 AND expires_at > now()
RETURNING code_hash, attempts;

-- Xác minh 2: đúng mã → xoá. Chỉ request nào xoá được dòng (1 row) mới được đăng nhập
DELETE FROM otp_codes WHERE phone = $1 AND code_hash = $2;

-- Dọn mã hết hạn (pg_cron mỗi phút); Redis thì TTL tự lo
DELETE FROM otp_codes WHERE expires_at < now();

-- Theo dõi: số nào đang bị dò?
SELECT phone, attempts, expires_at - now() AS con_lai FROM otp_codes WHERE attempts >= 3 ORDER BY attempts DESC;
`;

/* ---------------- Kịch bản ---------------- */

const LEVEL_NAME: Record<Level, string> = {
  ttl: 'Mức 1: TTL + dùng 1 lần',
  attempts: 'Mức 2: + giới hạn 5 lần thử',
  full: 'Mức 3: + cooldown, giới hạn gửi',
};
const parseLevel = (v: unknown): Level => (v === 'ttl' || v === 'attempts' ? v : 'full');
const parseStore = (v: unknown): Store => (v === 'pg' ? 'pg' : 'redis');
const st = (v: string, tone: Tone = 'muted'): Stat => ({ v, tone });
const NONE: Record<RuleKey, boolean> = { csprng: false, hmac: false, ttl: false, once: false, ct: false, att: false, cd: false, day: false, ip: false };

function build(inputs: Record<string, unknown>) {
  const level = parseLevel(inputs.level);
  const store = parseStore(inputs.store);
  const rate = Math.max(10, Math.min(500, Number(inputs.bot ?? 200) || 200));
  const isPg = store === 'pg';
  const otpKey = isPg ? `dòng ${PHONE}` : `otp:${PHONE}`;

  const r = recorder<S>({
    phase: '① Bài toán',
    mode: 'sim',
    rows: [],
    lanes: LANES,
    storeTitle: 'Postgres · otps (ngây thơ)',
    store: [],
    viz: 'flow',
    sms: '',
    tried: 0,
    bruteSub: '',
    race: [],
    raceNote: '',
    cost: { sms: 0, note: '' },
    rules: { ...NONE },
    stats: {
      perCode: st('–'),
      p: st('–'),
      t50: st('–'),
      sms: st('0'),
      money: st('0 ₫'),
      lan: st('chưa đăng nhập'),
    },
  });
  const row = (t: string, ...c: (Cell | null)[]) => r.state.rows.push({ t, c });
  const C = (t: string, tone?: Tone): Cell => ({ t, tone });

  /* ---------- ① Bài toán ---------- */
  r.step(
    {
      title: 'Đăng nhập bằng số điện thoại, không mật khẩu',
      note: (
        <>
          <p>
            App giao đồ ăn muốn đăng nhập bằng số điện thoại: nhập số, nhận SMS có <b>mã 6 số</b>, nhập mã là vào. Con số thật: khoảng{' '}
            <b>50.000 lượt đăng nhập mỗi ngày</b>, mỗi tin SMS brandname tốn khoảng <b>{SMS_COST} ₫</b>. Hệ thống: 3 instance API, Postgres, Redis.
          </p>
          <p>
            Phía bên kia là một kẻ tấn công có botnet, bắn được khoảng <b>{rate} request mỗi giây</b>. Nó muốn hai thứ: chiếm tài khoản bằng
            cách <b>dò mã</b>, hoặc bắt bạn <b>gửi SMS hộ</b> tới các số nó kiếm tiền được (SMS pumping).
          </p>
        </>
      ),
      log: log.app(`50.000 đăng nhập/ngày · SMS ${SMS_COST} ₫ · bot ${rate} req/s`),
    },
    (s) => {
      s.stats.sms = st('~50.000/ngày', 'app');
      s.stats.money = st(`~${money(50000 * SMS_COST)}/ngày`, 'app');
    },
  );

  /* ---------- ② Ngây thơ ---------- */
  r.step(
    {
      title: 'Code ngây thơ: sinh mã, lưu, gửi SMS',
      note: (
        <>
          <p>
            Bản đầu tiên: lấy số ngẫu nhiên 6 chữ số, <code>INSERT INTO otps (phone, code)</code>, gọi nhà mạng gửi SMS. Xác minh thì{' '}
            <code>SELECT</code> xem có dòng nào khớp số điện thoại và mã không.
          </p>
          <p>Chạy thử với điện thoại của chính mình: nhận được mã, nhập đúng, vào được. Mọi thứ "chạy".</p>
        </>
      ),
      code: 'otp:@nRand,@nStore,@nSms',
      log: log.app(`INSERT INTO otps (phone, code) VALUES ('${PHONE}', '${CODE}')`),
    },
    (s) => {
      s.phase = '② Code ngây thơ';
      s.viz = 'sms';
      s.sms = `Ma dang nhap: ${CODE}`;
      row('0 s', C('POST /otp/send', 'app'), null, C(`INSERT ${CODE} → SMS`, 'app'));
      s.store = [{ k: `otps[${PHONE}]`, v: `code=${CODE}, attempts=0`, ttl: 'không hạn', hl: true, tone: 'danger' }];
      s.stats.sms = st('1', 'app');
      s.stats.money = st(`${SMS_COST} ₫`, 'app');
    },
  );

  r.step(
    {
      title: 'Lan nhập mã, đăng nhập thành công',
      note: (
        <p>
          Lan nhập <code>{CODE}</code>. Server tìm thấy dòng khớp, cấp session. Luồng chuẩn chạy đúng, test tự động cũng pass. Nhưng test
          chỉ kiểm "người tốt làm đúng". Giờ ta đóng vai kẻ xấu và gõ vào từng chỗ hở.
        </p>
      ),
      code: 'otp:@nCheck',
      log: log.ok(`verify ${PHONE} ${CODE} → khớp → session`),
    },
    (s) => {
      row('25 s', C(`verify ${CODE}`, 'app'), null, C('khớp → session ✓', 'ok'));
      s.store[0].hl = false;
      s.stats.lan = st('đã đăng nhập', 'ok');
    },
  );

  r.step(
    {
      title: 'Lỗ 1: Math.random() không dành cho bảo mật',
      note: (
        <>
          <p>
            <code>Math.random()</code>, <code>math/rand</code>, <code>java.util.Random</code>, <code>System.Random</code> là PRNG cho mô phỏng,
            game, xáo bài. Chúng nhanh, nhưng trạng thái bên trong nhỏ: có công cụ công khai khôi phục trạng thái của V8 từ vài giá trị liên
            tiếp, rồi đoán luôn các giá trị kế tiếp. Kẻ tấn công tự xin vài mã cho số của mình là có đủ "vài giá trị" đó.
          </p>
          <p>
            Mã OTP phải lấy từ <b>CSPRNG</b>: <code>crypto.randomInt</code>, <code>crypto/rand</code>, <code>SecureRandom</code>,{' '}
            <code>RandomNumberGenerator</code>, <code>OsRng</code>.
          </p>
        </>
      ),
      code: 'otp:@nRand',
      log: log.warn('mã sinh bằng PRNG thường: có thể đoán từ các mã trước'),
    },
    (s) => {
      s.viz = 'rng';
    },
  );

  r.step(
    {
      title: 'Lỗ 2: mã không hết hạn, dùng lại được mãi',
      note: (
        <>
          <p>
            Ba ngày sau, ai cầm điện thoại của Lan (hoặc đọc được SMS trên màn hình khoá) nhập lại <code>{CODE}</code>: vẫn vào được. Dòng trong
            bảng không bao giờ bị xoá, không có hạn. Mỗi lần gửi lại thêm một dòng mới, và <b>mọi mã cũ đều còn đúng</b>.
          </p>
          <p>Mã cũng nằm dạng chữ rõ trong DB: ai đọc được backup DB là đăng nhập được vào mọi tài khoản đang có mã.</p>
        </>
      ),
      code: 'otp.sql:3-8',
      log: log.warn(`3 ngày sau: verify ${CODE} → vẫn khớp`),
    },
    (s) => {
      row('3 ngày', C('(máy Lan bị mượn)', 'muted'), C(`verify ${CODE}`, 'danger'), C('khớp → session ✗', 'danger'));
      s.store = [
        { k: `otps[${PHONE}]`, v: `code=${CODE}`, ttl: '3 ngày, vẫn sống', hl: true, tone: 'danger' },
        { k: `otps[${PHONE}]`, v: 'code=771204', ttl: '2 ngày, vẫn sống', tone: 'danger' },
      ];
    },
  );

  const nv = attack('naive', rate);
  r.step(
    {
      title: `Lỗ 3: dò mã, ${rate} lần thử mỗi giây`,
      note: (
        <>
          <p>
            Mã 6 số chỉ có <b>1.000.000</b> khả năng. Không giới hạn số lần thử, bot gửi <code>000000, 000001, …</code> với tốc độ {rate}{' '}
            request/giây. Trung bình sau <b>{dur(nv.t50)}</b> là có 50% cơ hội trúng, sau {dur(nv.t50 * 2)} thì chắc chắn trúng.
          </p>
          <p>Không có TTL nên bot không vội: mã của Lan đứng yên chờ bị dò. Mỗi request sai chỉ là một dòng log 401 lẫn trong hàng nghìn dòng khác.</p>
        </>
      ),
      code: 'otp:@nCheck',
      log: log.warn(`bot: ${rate} verify/s → 50% trúng sau ${dur(nv.t50)}`),
    },
    (s) => {
      s.viz = 'brute';
      s.tried = Math.min(SPACE, rate * 600);
      row('+0 s', null, C('verify 000000…', 'danger'), C('401 (không giới hạn)', 'danger'));
      row('+10 ph', null, C(`đã thử ${fmt(Math.min(SPACE, rate * 600))}`, 'danger'), C('401…', 'danger'));
      s.stats.perCode = st('vô hạn', 'danger');
      s.stats.p = st(`${pct(Math.min(1, (rate * 600) / SPACE))} / 10 ph`, 'danger');
      s.stats.t50 = st(dur(nv.t50), 'danger');
      s.stats.lan = st('nguy hiểm', 'danger');
    },
  );

  r.step(
    {
      title: 'Vá vội: đếm số lần thử… nhưng đọc trước, tăng sau',
      note: (
        <>
          <p>
            Bản vá đầu tiên của junior: thêm cột <code>attempts</code>. Mỗi lần verify: <b>SELECT attempts</b>, nếu ≥ 5 thì từ chối; so mã;{' '}
            <b>UPDATE attempts + 1</b>. Test tuần tự: lần thứ 6 bị chặn. Có vẻ ổn.
          </p>
          <p>
            Nhưng đây lại là mẫu "đọc rồi mới ghi" (check-then-act). Giữa SELECT và UPDATE có khoảng hở, và bot không gửi tuần tự: nó gửi{' '}
            <b>100 request cùng lúc</b>.
          </p>
        </>
      ),
      code: 'otp:@nAttRead,@nAttWrite',
      log: log.app('SELECT attempts → so mã → UPDATE attempts + 1'),
    },
    (s) => {
      s.viz = 'race';
      s.race = [];
      s.raceNote = 'chưa chạy';
      s.rows = [];
      s.store = [{ k: `otps[${PHONE}]`, v: `code=${CODE}, attempts=0`, ttl: 'không hạn', hl: true, tone: 'danger' }];
    },
  );

  r.step(
    {
      title: '100 request song song: cả 100 đều được so mã',
      note: (
        <>
          <p>
            Cả 100 request chạy <code>SELECT attempts</code> gần như cùng lúc, trước khi request nào kịp UPDATE. Tất cả đều đọc được{' '}
            <b>0</b>, tất cả đều qua cửa kiểm tra, tất cả đều được so mã. Sau đó 100 câu UPDATE đẩy <code>attempts</code> lên 100, nhưng đã muộn.
          </p>
          <p>
            "Giới hạn 5 lần" thành "giới hạn 5 đợt": mỗi đợt bao nhiêu request song song cũng được. Đây là race condition kinh điển, giống hệt
            lỗi bán quá số vé hay đếm like bị mất.
          </p>
        </>
      ),
      code: 'otp:@nAttRead,@nCheck,@nAttWrite',
      log: [log.warn('100 × SELECT attempts → 0 (cùng lúc)'), log.warn('100 mã được so, attempts = 100 (quá muộn)')],
    },
    (s) => {
      s.race = Array.from({ length: 100 }, () => 'try' as const);
      s.raceNote = '100/100 request được so mã';
      s.lanes = RACE_LANES;
      row('0 ms', C('SELECT attempts → 0', 'danger'), C('SELECT attempts → 0', 'danger'), C('× 98: cũng đọc 0', 'danger'));
      row('2 ms', C('so mã: sai', 'danger'), C('so mã: sai', 'danger'), C('× 98: so mã', 'danger'));
      row('3 ms', C('UPDATE → 1', 'muted'), C('UPDATE → 2', 'muted'), C('… → 100 (muộn)', 'muted'));
      s.store = [{ k: `otps[${PHONE}]`, v: `code=${CODE}, attempts=100`, ttl: 'không hạn', hl: true, tone: 'danger' }];
      s.stats.perCode = st('100 mỗi đợt', 'danger');
    },
  );

  const pumpNaive = pumpPerHour('naive', rate);
  r.step(
    {
      title: 'Lỗ 4: spam SMS, bạn trả tiền',
      note: (
        <>
          <p>
            <code>/otp/send</code> ai gọi cũng gửi. Bot gọi {rate} lần mỗi giây với các số điện thoại khác nhau (thường là đầu số quốc tế giá
            cao mà kẻ gian chia tiền cước với nhà mạng: <b>SMS pumping</b>). Một giờ là <b>{fmt(pumpNaive)} tin</b>, khoảng{' '}
            <b>{money(pumpNaive * SMS_COST)}</b> tính theo giá {SMS_COST} ₫ (đầu số quốc tế còn đắt hơn nhiều).
          </p>
          <p>
            Biến thể khác: bot gửi liên tục tới <b>một</b> số của nạn nhân (SMS bombing), điện thoại Lan rung không ngừng. Cả hai đều không cần
            đoán mã nào cả.
          </p>
        </>
      ),
      code: 'otp:@nSms',
      log: log.warn(`1 giờ: ${fmt(pumpNaive)} SMS ≈ ${money(pumpNaive * SMS_COST)}`),
    },
    (s) => {
      s.viz = 'cost';
      s.cost = { sms: pumpNaive, note: '1 giờ, không giới hạn' };
      s.lanes = LANES;
      s.rows = [];
      row('1 giờ', null, C(`${fmt(pumpNaive)} × /otp/send`, 'danger'), C(`${fmt(pumpNaive)} SMS gửi đi`, 'danger'));
      s.stats.sms = st(`${fmt(pumpNaive)}/giờ`, 'danger');
      s.stats.money = st(`${money(pumpNaive * SMS_COST)}/giờ`, 'danger');
    },
  );

  /* ---------- ③ Nền chung ---------- */
  r.step(
    {
      title: 'Nền chung: CSPRNG, chỉ lưu HMAC, TTL 5 phút',
      note: (
        <>
          <p>
            Mọi mức phòng thủ đều bắt đầu từ ba điều: sinh mã bằng <b>CSPRNG</b>; <b>không lưu mã rõ</b>, chỉ lưu{' '}
            <code>HMAC-SHA256(secret, phone:code)</code>; mã sống đúng <b>5 phút</b>.
          </p>
          <p>
            Vì sao HMAC mà không SHA-256 trần? Không gian mã chỉ có 1 triệu: lộ DB là kẻ gian băm thử 1 triệu mã trong chưa tới một giây. HMAC
            cần thêm khoá bí mật nằm ở server (biến môi trường, secret manager), không nằm cùng chỗ với dữ liệu. bcrypt ở đây là thừa: mã chỉ
            sống 5 phút.
          </p>
          <p>
            {isPg ? (
              <>
                Bản Postgres: bảng <code>otp_codes</code> có <code>phone PRIMARY KEY</code>, gửi lại thì <code>ON CONFLICT DO UPDATE</code> ghi
                đè mã cũ. Mỗi số chỉ có <b>một</b> mã đang sống.
              </>
            ) : (
              <>
                Bản Redis: <code>HSET otp:{'{phone}'} h … attempts 0</code> rồi <code>EXPIRE 300</code> trong cùng một MULTI. Hết 5 phút Redis tự
                xoá, không cần job dọn. Gửi lại thì ghi đè: mỗi số chỉ có <b>một</b> mã đang sống.
              </>
            )}
          </p>
        </>
      ),
      code: isPg ? 'otp:@cRand,@hmac,@pgSave' : 'otp:@cRand,@hmac,@store',
      log: isPg
        ? log.app(`INSERT otp_codes (${PHONE}, ${HASH}, now()+5m) ON CONFLICT DO UPDATE`)
        : log.app(`HSET otp:${PHONE} h ${HASH} attempts 0; EXPIRE 300`),
    },
    (s) => {
      s.phase = `③ ${LEVEL_NAME[level]}`;
      s.rows = [];
      s.viz = 'sms';
      s.sms = `Ma dang nhap: ${CODE} (het han sau 5 phut)`;
      s.rules = { ...NONE, csprng: true, hmac: true, ttl: true };
      s.storeTitle = isPg ? 'Postgres otp_codes (+ Redis cho giới hạn)' : 'Redis';
      s.lanes = LANES;
      s.store = [{ k: otpKey, v: `h=${HASH}, attempts=0`, ttl: isPg ? 'expires +5 ph' : 'TTL 300 s', hl: true, tone: 'ok' }];
      row('0 s', C('POST /otp/send', 'app'), null, C(isPg ? 'UPSERT otp_codes' : 'HSET + EXPIRE 300', 'ok'));
      s.stats = {
        perCode: st('–'),
        p: st('–'),
        t50: st('–'),
        sms: st('1', 'app'),
        money: st(`${SMS_COST} ₫`, 'app'),
        lan: st('chờ nhập mã', 'app'),
      };
    },
  );

  r.step(
    {
      title: 'Xác minh: so bằng thời gian hằng, đúng thì xoá ngay',
      note: (
        <>
          <p>
            Server tính HMAC của mã Lan nhập rồi so với HMAC đã lưu bằng hàm <b>so thời gian hằng</b> (<code>hmac.Equal</code>,{' '}
            <code>timingSafeEqual</code>, <code>MessageDigest.isEqual</code>, <code>FixedTimeEquals</code>, <code>subtle</code>). Phép so{' '}
            <code>==</code> thường dừng ở byte khác đầu tiên; đo thời gian phản hồi đủ nhiều lần có thể đoán dần từng byte.
          </p>
          <p>
            Đúng mã thì <b>xoá</b> mã ngay (dùng một lần). Nếu hai request đúng mã tới cùng lúc, chỉ request nào xoá được ({' '}
            {isPg ? 'DELETE trả về 1 dòng' : 'DEL trả về 1'}) mới được cấp session. Nhập lại mã cũ: không còn gì để so.
          </p>
        </>
      ),
      code: isPg ? 'otp:@pgCmp,@pgDel' : 'otp:@getHash,@ctCompare,@oneTime',
      log: [log.ok(`verify ${CODE}: HMAC khớp → ${isPg ? 'DELETE 1 dòng' : 'DEL → 1'} → session`), log.warn(`nhập lại ${CODE} → hết hạn / không còn`)],
    },
    (s) => {
      s.rules.once = true;
      s.rules.ct = true;
      row('25 s', C(`verify ${CODE}`, 'app'), null, C(isPg ? 'khớp → DELETE ✓' : 'khớp → DEL ✓', 'ok'));
      row('3 ngày', null, C(`verify ${CODE}`, 'danger'), C('401 không còn mã', 'ok'));
      s.store = [{ k: otpKey, v: '(đã xoá)', ttl: '–', hl: true, tone: 'muted' }];
      s.stats.lan = st('đã đăng nhập', 'ok');
    },
  );

  const at = attack(level, rate);
  if (level === 'ttl') {
    r.step(
      {
        title: `Có TTL: mỗi mã bot chỉ có 5 phút, tức ${at.perCode} lần thử`,
        note: (
          <>
            <p>
              Không có giới hạn số lần thử, nhưng mã chết sau 5 phút. Với {rate} request/giây, trong 5 phút bot thử được{' '}
              <b>{at.perCode}</b> mã, xác suất trúng mỗi mã là <b>{pct(at.pCode)}</b>.
            </p>
            <p>
              Hết 5 phút, bot tự gọi <code>/otp/send</code> cho số của Lan để có mã mới, rồi dò tiếp. Cần khoảng <b>{fmt(at.codes50)} mã</b>{' '}
              là có 50% trúng: mất khoảng <b>{dur(at.t50)}</b>. Chậm hơn bản ngây thơ, nhưng vẫn là "được".
            </p>
          </>
        ),
        code: isPg ? 'otp.sql:20-23' : 'otp:@store',
        log: log.warn(`TTL 5 phút: ${at.perCode} lần thử/mã → 50% trúng sau ${dur(at.t50)}`),
      },
      (s) => {
        s.viz = 'brute';
        s.tried = Math.min(SPACE, rate * 300);
        s.rows = [];
        row('0–5 ph', null, C(`thử ${at.perCode} mã`, 'danger'), C('401… (không đếm)', 'danger'));
        row('5 ph', null, C('POST /otp/send Lan', 'danger'), C('mã mới → dò tiếp', 'danger'));
        s.store = [{ k: otpKey, v: 'h=3b7a…, attempts=—', ttl: isPg ? 'expires +5 ph' : 'TTL 300 s', hl: true, tone: 'danger' }];
        s.stats.perCode = st(at.perCode, 'danger');
        s.stats.p = st(`${pct(at.pCode)} / mã`, 'danger');
        s.stats.t50 = st(dur(at.t50), 'danger');
        s.stats.lan = st('vẫn dò được', 'danger');
      },
    );
    const pump = pumpPerHour('ttl', rate);
    r.step(
      {
        title: 'Vẫn hỏng: spam SMS nguyên vẹn, Lan bị dội tin nhắn',
        note: (
          <>
            <p>
              TTL và dùng một lần làm mã an toàn hơn, nhưng không đụng tới chuyện <b>ai được gọi /otp/send bao nhiêu lần</b>. SMS pumping vẫn là{' '}
              {fmt(pump)} tin mỗi giờ, khoảng {money(pump * SMS_COST)}. Và mỗi lần bot xin mã mới để dò tiếp, điện thoại Lan lại nhận một tin.
            </p>
            <p>Mức này mới chỉ "đúng về mặt mã". Chọn mức 2 hoặc 3 trong Thử nghiệm để chặn tiếp.</p>
          </>
        ),
        code: 'otp:@sms',
        log: log.warn(`1 giờ: ${fmt(pump)} SMS ≈ ${money(pump * SMS_COST)}`),
      },
      (s) => {
        s.viz = 'cost';
        s.cost = { sms: pump, note: '1 giờ, chưa giới hạn gửi' };
        row('1 giờ', null, C(`${fmt(pump)} × /otp/send`, 'danger'), C('gửi hết', 'danger'));
        s.stats.sms = st(`${fmt(pump)}/giờ`, 'danger');
        s.stats.money = st(`${money(pump * SMS_COST)}/giờ`, 'danger');
      },
    );
  } else {
    r.step(
      {
        title: 'Đếm số lần thử TRƯỚC khi so, bằng một lệnh atomic',
        note: isPg ? (
          <>
            <p>
              Đảo thứ tự: <b>tăng attempts trước</b>, so mã sau. Một câu <code>UPDATE … SET attempts = attempts + 1 … RETURNING</code> làm
              cả hai việc "tăng" và "đọc giá trị mới". UPDATE lấy khoá dòng, nên 100 request song song phải <b>xếp hàng</b>: request thứ k nhận
              đúng <code>attempts = k</code>.
            </p>
            <p>
              Điều kiện <code>expires_at &gt; now()</code> nằm ngay trong WHERE: mã hết hạn thì 0 dòng, không cần đọc riêng. Ai nhận{' '}
              <code>attempts &gt; 5</code> thì bị từ chối mà không được so.
            </p>
          </>
        ) : (
          <>
            <p>
              Đảo thứ tự: <b>tăng attempts trước</b>, so mã sau. <code>HINCRBY</code> trả về giá trị mới sau khi cộng, và Redis chạy từng lệnh
              một trên một luồng: 100 request song song nhận lần lượt 1, 2, 3 … 100. Không ai đọc được "0" cũ.
            </p>
            <p>
              Gói trong script Lua với <code>EXISTS</code>: nếu mã đã hết hạn thì trả −1 thay vì để HINCRBY tạo ra một hash rác không có TTL.
              Ai nhận số &gt; 5 thì bị từ chối mà không được so, và lần thứ 6 xoá luôn mã.
            </p>
          </>
        ),
        code: isPg ? 'otp:@pgAtt' : 'otp:@attIncr,@attLock',
        log: log.app(isPg ? 'UPDATE otp_codes SET attempts = attempts + 1 … RETURNING attempts' : 'EVAL att.lua → HINCRBY attempts 1'),
      },
      (s) => {
        s.rules.att = true;
        s.viz = 'race';
        s.race = [];
        s.raceNote = 'chưa chạy';
        s.rows = [];
        s.store = [{ k: otpKey, v: 'h=3b7a…, attempts=0', ttl: isPg ? 'expires +5 ph' : 'TTL 300 s', hl: true, tone: 'ok' }];
      },
    );

    r.step(
      {
        title: '100 request song song: chỉ 5 được so mã',
        note: (
          <>
            <p>
              Bot lại bắn 100 request cùng lúc. Lần này 5 request đầu nhận attempts = 1…5 và được so mã (đều sai). Request thứ 6 nhận 6 →{' '}
              {isPg ? 'bị từ chối' : 'bị từ chối và mã bị xoá'}; 94 request còn lại {isPg ? 'cũng bị từ chối' : 'thấy mã không còn'}.
            </p>
            <p>
              Xác suất trúng mỗi mã giờ là 5 / 1.000.000 = <b>{pct(5 / SPACE)}</b>. Muốn thử tiếp, bot buộc phải xin mã mới.
            </p>
          </>
        ),
        code: isPg ? 'otp:@pgAtt,@pgCmp' : 'otp:@attIncr,@attLock,@ctCompare',
        log: [log.ok('#1…#5: attempts 1…5 → so mã (sai)'), log.ok('#6…#100: attempts > 5 → 429, không so')],
      },
      (s) => {
        s.race = Array.from({ length: 100 }, (_, i) => (i < 5 ? 'try' : 'block'));
        s.raceNote = '5/100 được so mã, 95 bị chặn';
        s.lanes = RACE_LANES;
        row('0 ms', C('→ attempts 1: so', 'app'), C('→ attempts 2: so', 'app'), C('#3…#5: so', 'app'));
        row('1 ms', C('#6 → 6: chặn', 'ok'), C('#7 → 7: chặn', 'ok'), C('#8…#100: chặn', 'ok'));
        s.store = [{ k: otpKey, v: isPg ? 'h=3b7a…, attempts=100' : '(lần 6: đã xoá)', ttl: '–', hl: true, tone: 'ok' }];
        s.stats.perCode = st('5', 'ok');
        s.stats.p = st(`${pct(5 / SPACE)} / mã`, 'ok');
      },
    );

    r.step(
      {
        title: 'Lan xin mã mới, gõ nhầm một lần, vẫn vào được',
        note: (
          <>
            <p>
              Mã cũ đã bị huỷ sau đợt tấn công, nên Lan bấm "gửi lại" để nhận mã mới. Đây là cái giá của giới hạn lần thử: bot không đoán được
              mã, nhưng có thể <b>đốt</b> lượt thử của Lan. Vì thế cửa gửi mã cũng cần giới hạn (mức 3).
            </p>
            <p>
              Giới hạn 5 lần là để người thật có chỗ sai: Lan gõ <code>482931</code> (attempts = 1, sai), gõ lại <code>{CODE}</code>{' '}
              (attempts = 2, đúng) → xoá mã, cấp session. Thông báo nên nói "còn 3 lần thử", nhưng <b>không</b> nói sai ở chữ số nào.
            </p>
          </>
        ),
        code: isPg ? 'otp:@pgAtt,@pgCmp,@pgDel' : 'otp:@attIncr,@ctCompare,@oneTime',
        log: [log.app('verify 482931 → attempts 1 → sai (còn 4 lần)'), log.ok(`verify ${CODE} → attempts 2 → khớp → session`)],
      },
      (s) => {
        s.rows = [];
        s.lanes = LANES;
        row('20 s', C('verify 482931', 'app'), null, C('attempts 1: sai', 'app'));
        row('31 s', C(`verify ${CODE}`, 'app'), null, C('attempts 2: khớp ✓', 'ok'));
        s.store = [{ k: otpKey, v: '(đã xoá sau khi dùng)', ttl: '–', hl: true, tone: 'muted' }];
        s.viz = 'sms';
        s.stats.lan = st('đã đăng nhập', 'ok');
      },
    );

    if (level === 'attempts') {
      r.step(
        {
          title: 'Vẫn hỏng: xin mã mới là có thêm 5 lần thử',
          note: (
            <>
              <p>
                Không có cooldown, không giới hạn số lần gửi: bot gọi <code>/otp/send</code> cho số của Lan, thử 5 lần, gọi lại, thử 5 lần…
                Mỗi vòng 6 request. Cần khoảng <b>{fmt(at.codes50)} mã</b> để có 50% trúng: mất khoảng <b>{dur(at.t50)}</b> ở {rate} req/s.
              </p>
              <p>
                Và mỗi mã là một tin SMS <b>bạn trả tiền</b>: khoảng <b>{money(at.cost50)}</b> chỉ để bot dò một tài khoản. Lan thì nhận{' '}
                {fmt(at.codes50)} tin nhắn.
              </p>
            </>
          ),
          code: 'otp:@sms',
          log: log.warn(`dò 50%: ${fmt(at.codes50)} mã, ${dur(at.t50)}, tốn ${money(at.cost50)}`),
        },
        (s) => {
          s.viz = 'brute';
          s.tried = SPACE / 2;
          s.bruteSub = `${fmt(at.codes50 * 5)} lần thử trên ${fmt(at.codes50)} mã khác nhau → 50% trúng`;
          s.rows = [];
          row('vòng 1', null, C('send + 5 verify', 'danger'), C('mã mới, 5 lần', 'danger'));
          row(`× ${fmt(at.codes50)}`, null, C('lặp lại', 'danger'), C(`${fmt(at.codes50)} SMS`, 'danger'));
          s.stats.t50 = st(dur(at.t50), 'danger');
          s.stats.sms = st(fmt(at.codes50), 'danger');
          s.stats.money = st(money(at.cost50), 'danger');
          s.stats.lan = st('vẫn dò được', 'danger');
        },
      );
      const pump = pumpPerHour('attempts', rate);
      r.step(
        {
          title: 'Spam SMS cũng vẫn nguyên',
          note: (
            <p>
              Giới hạn lần thử bảo vệ <b>mã</b>, không bảo vệ <b>ví tiền</b>. Bot gửi tới các số khác nhau: {fmt(pump)} SMS mỗi giờ, khoảng{' '}
              {money(pump * SMS_COST)}. Thứ còn thiếu là giới hạn ở cửa <code>/otp/send</code>: chọn mức 3 để xem.
            </p>
          ),
          code: 'otp:@sms',
          log: log.warn(`1 giờ: ${fmt(pump)} SMS ≈ ${money(pump * SMS_COST)}`),
        },
        (s) => {
          s.viz = 'cost';
          s.cost = { sms: pump, note: '1 giờ, chưa giới hạn gửi' };
          s.stats.sms = st(`${fmt(pump)}/giờ`, 'danger');
          s.stats.money = st(`${money(pump * SMS_COST)}/giờ`, 'danger');
        },
      );
    } else {
      r.step(
        {
          title: 'Cooldown gửi lại 60 giây: SET … NX EX 60',
          note: (
            <>
              <p>
                Trước khi gửi, <code>SET otp:cd:{'{phone}'} 1 NX EX 60</code>. NX nghĩa là chỉ đặt nếu key chưa có, và việc "kiểm tra + đặt"
                là <b>một lệnh atomic</b>. 10 request gửi song song cho cùng số: đúng 1 request nhận OK, 9 request nhận nil → 429 "thử lại sau".
              </p>
              <p>
                Đừng làm cooldown bằng <code>SELECT last_sent_at</code> rồi mới gửi: đó lại là check-then-act, request song song lọt qua hết.
                (Ở bản Postgres, phần giới hạn gửi vẫn đặt ở Redis vì đây đúng là việc Redis làm tốt.)
              </p>
            </>
          ),
          code: 'otp:@cooldown',
          log: [log.ok(`SET otp:cd:${PHONE} 1 NX EX 60 → OK (gửi)`), log.warn('9 request còn lại → nil → 429 Retry-After')],
        },
        (s) => {
          s.rules.cd = true;
          s.viz = 'limits';
          s.rows = [];
          row('0 s', C('send → OK, SMS', 'ok'), C('10 × send song song', 'danger'), C('1 OK, 9 × 429', 'ok'));
          row('20 s', C('"gửi lại" → 429', 'app'), null, C('còn 40 s', 'app'));
          s.store = [
            { k: otpKey, v: 'h=5d1c…, attempts=0', ttl: isPg ? 'expires +5 ph' : 'TTL 300 s' },
            { k: `otp:cd:${PHONE}`, v: '1', ttl: 'TTL 60 s', hl: true, tone: 'ok' },
          ];
        },
      );
      r.step(
        {
          title: 'Tối đa 5 mã mỗi ngày cho một số, 5 lần gửi mỗi phút cho một IP',
          note: (
            <>
              <p>
                <code>INCR otp:day:{'{phone}'}</code> (lần đầu đặt <code>EXPIRE 86400</code>) chặn mã thứ 6 trong ngày. Kết hợp 5 lần thử mỗi
                mã: bot chỉ có <b>25 lần thử mỗi ngày</b> cho một tài khoản. Xác suất trúng mỗi ngày {pct(25 / SPACE)}; cần khoảng{' '}
                <b>{dur(at.t50)}</b> để có 50% cơ hội.
              </p>
              <p>
                <code>INCR rl:ip:{'{ip}'}</code> với cửa sổ 1 phút chặn một IP gửi quá 5 lần. Đây là fixed window counter đơn giản; bài Rate
                limiting có các thuật toán mượt hơn.
              </p>
            </>
          ),
          code: 'otp:@rlPhone,@rlIp',
          log: [log.ok(`INCR otp:day:${PHONE} → 5 (mã cuối trong ngày)`), log.ok('INCR rl:ip:203.0.113.7 → 6 → 429')],
        },
        (s) => {
          s.rules.day = true;
          s.rules.ip = true;
          row('ngày', null, C('mã thứ 6 → 429', 'ok'), C('25 lần thử/ngày', 'ok'));
          s.store = [
            { k: otpKey, v: 'h=5d1c…, attempts=0', ttl: isPg ? 'expires +5 ph' : 'TTL 300 s' },
            { k: `otp:cd:${PHONE}`, v: '1', ttl: 'TTL 60 s' },
            { k: `otp:day:${PHONE}`, v: '5', ttl: 'TTL 24 h', hl: true, tone: 'ok' },
            { k: 'rl:ip:203.0.113.7', v: '6', ttl: 'TTL 60 s', hl: true, tone: 'ok' },
          ];
          s.stats.t50 = st(dur(at.t50), 'ok');
          s.stats.p = st(`${pct(25 / SPACE)} / ngày`, 'ok');
          s.stats.lan = st('an toàn', 'ok');
        },
      );
      const pump = pumpPerHour('full', rate);
      r.step(
        {
          title: 'SMS pumping: giới hạn theo số thôi là chưa đủ',
          note: (
            <>
              <p>
                Bot pumping dùng <b>mỗi lần một số khác</b>, nên cooldown và giới hạn theo số không chặn được nó. Thứ chặn được là giới hạn
                theo <b>IP</b> (botnet {BOT_IPS} IP × 5/phút = {fmt(BOT_IPS * 5 * 60)} tin/giờ), chỉ cho phép đầu số di động Việt Nam, và một{' '}
                <b>ngân sách toàn cục</b>: vượt {fmt(BUDGET)} tin/giờ (gấp 3 lần bình thường) thì bật captcha và báo động.
              </p>
              <p>
                Thiệt hại tối đa còn khoảng <b>{money(pump * SMS_COST)}</b> mỗi giờ trước khi người trực nhận cảnh báo, thay vì{' '}
                {money(pumpNaive * SMS_COST)}.
              </p>
            </>
          ),
          code: 'otp:@rlIp,@cooldown,@rlPhone',
          log: log.ok(`trần ${fmt(pump)} SMS/giờ ≈ ${money(pump * SMS_COST)} rồi captcha + cảnh báo`),
        },
        (s) => {
          s.viz = 'cost';
          s.cost = { sms: pump, note: `trần ${fmt(BUDGET)} tin/giờ, rồi captcha` };
          s.stats.sms = st(`≤ ${fmt(pump)}/giờ`, 'ok');
          s.stats.money = st(`≤ ${money(pump * SMS_COST)}/giờ`, 'ok');
        },
      );
      r.step(
        {
          title: 'Không tiết lộ, có dấu vết',
          note: (
            <>
              <ul>
                <li>
                  <code>/otp/send</code> trả cùng một câu "Nếu số hợp lệ, mã đã được gửi" dù số có tài khoản hay không: bot không dùng được API
                  để dò ai là khách hàng.
                </li>
                <li>Sau 5 lần sai, mã bị huỷ; số lần sai liên tiếp nhiều ngày thì gắn cờ tài khoản và thông báo cho chủ số.</li>
                <li>
                  Log mọi lần gửi/thử với phone, IP, kết quả (không log mã!). Dashboard: SMS/giờ, tỉ lệ verify thành công. Tỉ lệ thành công tụt
                  mạnh là dấu hiệu pumping.
                </li>
              </ul>
            </>
          ),
          code: 'otp:@attLock',
          log: log.app('send → 200 "nếu số hợp lệ, mã đã được gửi" (luôn như nhau)'),
        },
        (s) => {
          s.viz = 'limits';
        },
      );
    }
  }

  /* ---------- ④ So sánh ---------- */
  r.step(
    {
      title: 'So sánh các mức phòng thủ',
      note: (
        <>
          <p>
            Bảng tính với bot {rate} request/giây. "Dò 50%" là thời gian để bot có 50% cơ hội chiếm <b>một</b> tài khoản; "SMS/giờ" là số tin
            bot ép bạn gửi khi pumping. Các con số là mô hình đơn giản hoá (bot không bị nhà mạng chặn, không tính captcha), đủ để thấy thứ bậc.
          </p>
          <p>
            Chú ý mức 2: <b>an toàn hơn về mã nhưng tốn tiền hơn</b>, vì cách duy nhất để dò tiếp là ép bạn gửi thêm SMS. Bảo mật OTP là bài toán
            của cả hai cửa: <code>/verify</code> và <code>/send</code>.
          </p>
        </>
      ),
      log: log.app('so sánh: ngây thơ, mức 1, mức 2, mức 3'),
    },
    (s) => {
      s.phase = '④ So sánh và chọn';
      s.mode = 'compare';
    },
  );
  r.step(
    {
      title: 'Chọn cái nào khi nào?',
      note: (
        <>
          <ul>
            <li>
              <b>Luôn luôn</b> (không phải lựa chọn): CSPRNG, chỉ lưu HMAC, TTL 5 phút, dùng một lần, so thời gian hằng, đếm lần thử atomic
              trước khi so.
            </li>
            <li>
              <b>Luôn luôn ở cửa gửi</b>: cooldown 60 s bằng SET NX, giới hạn theo số/ngày, theo IP, ngân sách SMS toàn cục có cảnh báo.
            </li>
            <li>
              <b>Redis hay Postgres?</b> Redis hợp nhất: TTL tự xoá, HINCRBY/SET NX atomic, nhẹ. Postgres cũng đúng (UPDATE … RETURNING khoá
              dòng) nếu bạn chưa có Redis, nhưng cần job dọn mã hết hạn; còn rate limit thì vẫn nên đặt ở Redis.
            </li>
            <li>Tải lớn hoặc không muốn tự lo: dịch vụ verify của nhà cung cấp SMS (họ lo cả pumping), nhưng vẫn phải rate limit ở phía bạn.</li>
          </ul>
          <p>Thử đổi "Mức phòng thủ", "Lưu mã ở" và kéo "Tốc độ bot" để so sánh.</p>
        </>
      ),
      log: log.ok(`đã chọn: ${LEVEL_NAME[level]} · lưu ở ${isPg ? 'Postgres' : 'Redis'}`),
    },
    () => {},
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TL_MAX = 6;
const LANES = ['Lan (người dùng)', 'Bot (203.0.113.7)', 'Server'];
const RACE_LANES = ['Bot request #1', 'Bot request #2', 'Request #3 … #100'];

function Tile({ label, s }: { label: string; s: Stat }) {
  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        border: `1.5px solid var(--c-${s.tone})`,
        background: `color-mix(in srgb, var(--c-${s.tone}) 10%, transparent)`,
        borderRadius: 10,
        padding: '4px 8px',
      }}
    >
      <div style={{ fontSize: 12.5, color: 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</div>
      <div style={{ fontSize: 16, fontWeight: 700, color: `var(--c-${s.tone})`, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {s.v}
      </div>
    </div>
  );
}

const cellEl = (c: Cell | null) => (c ? <span style={{ color: c.tone ? `var(--c-${c.tone})` : undefined }}>{c.t}</span> : '');

function Compare({ rate }: { rate: number }) {
  const lv: { name: string; key: Level | 'naive'; tone: Tone; note: string }[] = [
    { name: 'Ngây thơ', key: 'naive', tone: 'danger', note: 'mã đoán được, dùng lại mãi' },
    { name: 'Mức 1 · TTL + 1 lần', key: 'ttl', tone: 'danger', note: 'dò được, spam SMS' },
    { name: 'Mức 2 · + 5 lần thử', key: 'attempts', tone: 'app', note: 'xin mã mới để dò tiếp' },
    { name: 'Mức 3 · + giới hạn gửi', key: 'full', tone: 'ok', note: 'botnet lớn: cần captcha' },
  ];
  const th = { textAlign: 'left' as const, padding: '4px 6px', fontWeight: 400, color: 'var(--muted)', fontSize: 13.5, whiteSpace: 'nowrap' as const };
  const td = { padding: '6px 6px', borderTop: '1px solid color-mix(in srgb, var(--c-dns) 25%, transparent)' };
  return (
    <div className="minitable tone-dns" style={{ padding: '4px 8px 8px' }}>
      <div style={{ fontSize: 15.5, padding: '2px 2px 6px' }}>
        Bot {rate} request/giây · mã 6 số (1.000.000 khả năng) · SMS {SMS_COST} ₫/tin
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead>
          <tr>
            <th style={th}>Mức</th>
            <th style={th}>Thử mỗi mã</th>
            <th style={th}>Dò 50% (1 tài khoản)</th>
            <th style={th}>Tiền SMS để dò</th>
            <th style={th}>SMS/giờ (pumping)</th>
            <th style={th}>Còn hở</th>
          </tr>
        </thead>
        <tbody>
          {lv.map((l) => {
            const a = attack(l.key, rate);
            const pump = pumpPerHour(l.key, rate);
            return (
              <tr key={l.key}>
                <td style={{ ...td, fontWeight: 700, color: `var(--c-${l.tone})` }}>{l.name}</td>
                <td style={{ ...td, whiteSpace: 'nowrap' }}>{a.perCode}</td>
                <td style={{ ...td, whiteSpace: 'nowrap', color: a.t50 > 86400 * 365 ? 'var(--c-ok)' : 'var(--c-danger)' }}>{dur(a.t50)}</td>
                <td style={{ ...td, whiteSpace: 'nowrap' }}>{l.key === 'full' ? 'không khả thi' : a.cost50 ? money(a.cost50) : '0 ₫'}</td>
                <td style={{ ...td, whiteSpace: 'nowrap', color: l.key === 'full' ? 'var(--c-ok)' : 'var(--c-danger)' }}>
                  {fmt(pump)} · {money(pump * SMS_COST)}
                </td>
                <td style={td}>{l.note}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div style={{ fontSize: 13.5, color: 'var(--muted)', padding: '8px 2px 0', lineHeight: 1.4 }}>
        Redis hay Postgres đều đúng nếu bước "tăng attempts" là một lệnh atomic: HINCRBY trong Lua, hoặc UPDATE … RETURNING (khoá dòng). Sai là
        khi đọc attempts rồi mới tăng.
      </div>
    </div>
  );
}

function VizArea({ s }: { s: S }) {
  const X = 20;
  const Y = 290;
  if (s.viz === 'sms') {
    return (
      <g>
        <Box x={X} y={Y} w={250} h={148} title="Điện thoại của Lan" sub="tin nhắn mới nhất" tone="app" />
        <Html x={X + 14} y={Y + 52} w={222} h={84}>
          <div className="minitable tone-app" style={{ padding: '6px 10px', fontFamily: 'var(--mono)', fontSize: 12.5, lineHeight: 1.45, height: '100%' }}>
            {s.sms || '(chưa có tin)'}
          </div>
        </Html>
        <Box x={X + 270} y={Y} w={270} h={148} title="Luồng đăng nhập" sub="POST /otp/send → SMS" tone="muted">
          <text x={12} y={78} className="label" fontSize={13.5}>
            POST /otp/verify (phone, mã)
          </text>
          <text x={12} y={102} className="label" fontSize={13.5}>
            khớp → session, cookie
          </text>
          <text x={12} y={126} className="label tone-muted tone-text" fontSize={12.5}>
            sai → 401, đếm một lần thử
          </text>
        </Box>
      </g>
    );
  }
  if (s.viz === 'rng') {
    return (
      <g>
        <Box x={X} y={Y} w={540} h={148} title="PRNG thường vs CSPRNG" sub="cùng ra 6 chữ số, khác nhau ở chỗ đoán được hay không" tone="danger">
          <text x={12} y={78} className="label mono" fontSize={12}>
            Math.random(): 482913, 771204, 105338 → ?
          </text>
          <text x={12} y={100} className="label tone-danger tone-text" fontSize={13}>
            khôi phục trạng thái từ vài mã → đoán mã kế tiếp
          </text>
          <text x={12} y={126} className="label tone-ok tone-text" fontSize={13}>
            crypto.randomInt / SecureRandom / OsRng: không đoán được
          </text>
        </Box>
      </g>
    );
  }
  if (s.viz === 'brute') {
    const W = 500;
    const f = Math.min(1, s.tried / SPACE);
    return (
      <g>
        <Box x={X} y={Y} w={540} h={148} title="Không gian mã: 000000 … 999999" sub={s.bruteSub || `bot đã thử ${fmt(s.tried)} mã (${pct(f)})`} tone="danger" />
        <rect x={X + 20} y={Y + 62} width={W} height={30} rx={6} className="tone-muted" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 1.4 }} />
        <rect
          x={X + 20}
          y={Y + 62}
          width={Math.max(3, W * f)}
          height={30}
          rx={6}
          className="tone-danger"
          style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.4 }}
        />
        <Label x={X + 20} y={Y + 120} size={13} tone="muted">
          0
        </Label>
        <Label x={X + 520} y={Y + 120} size={13} tone="muted" anchor="end">
          1.000.000
        </Label>
        <Label x={X + 270} y={Y + 120} size={13} anchor="middle">
          mỗi ô thử là một request /otp/verify
        </Label>
      </g>
    );
  }
  if (s.viz === 'race') {
    return (
      <g>
        <Box x={X} y={Y} w={540} h={148} title="100 request verify bắn cùng lúc" sub={s.raceNote} tone="kernel" />
        {s.race.length === 0 ? (
          <Label x={X + 20} y={Y + 90} size={14} tone="muted">
            (đỏ = được so mã, xanh = bị chặn trước khi so)
          </Label>
        ) : (
          s.race.map((c, i) => (
            <rect
              key={i}
              x={X + 16 + (i % 25) * 20.5}
              y={Y + 52 + Math.floor(i / 25) * 22}
              width={17}
              height={17}
              rx={4}
              className={`tone-${c === 'try' ? 'danger' : 'ok'}`}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.2 }}
            />
          ))
        )}
      </g>
    );
  }
  if (s.viz === 'cost') {
    const max = 1_800_000;
    const W = 500;
    const f = Math.min(1, Math.log10(1 + s.cost.sms) / Math.log10(1 + max));
    const bad = s.cost.sms > BUDGET;
    return (
      <g>
        <Box x={X} y={Y} w={540} h={148} title="Hoá đơn SMS (thang log)" sub={s.cost.note} tone={bad ? 'danger' : 'ok'} />
        <rect x={X + 20} y={Y + 62} width={W} height={30} rx={6} className="tone-muted" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 1.4 }} />
        <rect
          x={X + 20}
          y={Y + 62}
          width={Math.max(3, W * f)}
          height={30}
          rx={6}
          className={`tone-${bad ? 'danger' : 'ok'}`}
          style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.4 }}
        />
        <Label x={X + 20} y={Y + 120} size={14} weight={700} tone={bad ? 'danger' : 'ok'}>
          {fmt(s.cost.sms)} tin × {SMS_COST} ₫ = {money(s.cost.sms * SMS_COST)}
        </Label>
      </g>
    );
  }
  if (s.viz === 'limits') {
    const items = ['IP ≤ 5/phút', 'cooldown 60 s', '≤ 5 mã/ngày', 'TTL 5 phút', '≤ 5 lần thử', 'dùng 1 lần'];
    return (
      <g>
        <Box x={X} y={Y} w={540} h={148} title="Các lớp chặn theo thứ tự request đi qua" sub="rẻ nhất, chặn nhiều nhất đứng trước" tone="ok" />
        {items.map((t, i) => (
          <Pill key={t} x={X + 16 + (i % 3) * 172} y={Y + 58 + Math.floor(i / 3) * 40} text={`${i + 1}. ${t}`} tone="ok" />
        ))}
      </g>
    );
  }
  return (
    <g>
      <Box x={X} y={Y} w={540} h={148} title="Hệ thống" sub="3 instance API · Postgres · Redis · nhà cung cấp SMS" tone="muted">
        <text x={12} y={80} className="label" fontSize={14}>
          POST /otp/send (phone) → SMS 6 số
        </text>
        <text x={12} y={104} className="label" fontSize={14}>
          POST /otp/verify (phone, mã) → session
        </text>
        <text x={12} y={128} className="label tone-muted tone-text" fontSize={13}>
          hai cửa, hai kiểu tấn công: dò mã và spam SMS
        </text>
      </Box>
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const level = parseLevel(inputs.level);
  const rate = Math.max(10, Math.min(500, Number(inputs.bot ?? 200) || 200));
  const tag = LEVEL_NAME[level];
  const rows = s.rows.slice(-TL_MAX);
  return (
    <Stage label="Đăng nhập bằng OTP">
      <Label x={20} y={30} size={18} weight={700}>
        {s.phase}
      </Label>
      <Pill x={940 - (tag.length * 6.7 + 14)} y={14} text={tag} tone="dns" />

      {s.mode === 'compare' ? (
        <Html x={20} y={44} w={920} h={396}>
          <Compare rate={rate} />
        </Html>
      ) : (
        <>
          <Html x={20} y={44} w={540} h={238}>
            <MiniTable
              title="Dòng thời gian"
              head={['t', ...s.lanes]}
              rows={rows.map((r) => [r.t, ...r.c.map(cellEl)])}
              highlight={rows.length ? [rows.length - 1] : []}
              tone="app"
              empty="(chưa có request)"
            />
          </Html>
          <VizArea s={s} />

          <Html x={576} y={44} w={364} h={206}>
            <MiniTable
              title={s.storeTitle}
              head={['key / dòng', 'giá trị', 'hạn']}
              rows={s.store.map((k) => [k.k, <span style={{ color: k.tone ? `var(--c-${k.tone})` : undefined }}>{k.v}</span>, k.ttl])}
              highlight={s.store.map((k, i) => (k.hl ? i : -1)).filter((i) => i >= 0)}
              tone={s.storeTitle.startsWith('Redis') ? 'hw' : 'kernel'}
              empty="(trống)"
            />
          </Html>
          <Html x={576} y={258} w={364} h={180}>
            <div className="minitable tone-muted" style={{ padding: '4px 10px 6px', height: '100%' }}>
              <div style={{ fontSize: 15, paddingBottom: 4 }}>Các lớp phòng thủ đang bật</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: 10, rowGap: 3, fontSize: 13.5 }}>
                {RULES.map((rl) => (
                  <div key={rl.k} style={{ color: s.rules[rl.k] ? 'var(--c-ok)' : 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {s.rules[rl.k] ? '✓' : '✗'} {rl.t}
                  </div>
                ))}
              </div>
            </div>
          </Html>
        </>
      )}

      <Html x={20} y={452} w={920} h={76}>
        <div style={{ display: 'flex', gap: 8, height: '100%' }}>
          <Tile label="Lần thử mỗi mã" s={s.stats.perCode} />
          <Tile label="Xác suất bot trúng" s={s.stats.p} />
          <Tile label="Dò 50% mất" s={s.stats.t50} />
          <Tile label="SMS gửi" s={s.stats.sms} />
          <Tile label="Tiền SMS" s={s.stats.money} />
          <Tile label="Tài khoản Lan" s={s.stats.lan} />
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Bài toán &amp; con số</h2>
      <p>
        Đăng nhập bằng số điện thoại: nhập số, nhận SMS có mã 6 số, nhập mã là vào. App có khoảng 50.000 lượt đăng nhập mỗi ngày, mỗi SMS tốn
        khoảng 800 ₫, chạy trên 3 instance API với Postgres và Redis. Kẻ tấn công có botnet bắn vài trăm request mỗi giây.
      </p>
      <ul>
        <li>
          Mã 6 số = 10<sup>6</sup> = 1.000.000 khả năng. Không giới hạn lần thử, 200 request/giây dò hết trong khoảng 83 phút.
        </li>
        <li>
          Giới hạn 5 lần thử: xác suất trúng mỗi mã là 5 / 10<sup>6</sup> = 0,0005%. Thêm giới hạn 5 mã/ngày: 25 lần thử/ngày, cần khoảng 76
          năm để có 50% cơ hội.
        </li>
        <li>Không giới hạn /otp/send: 200 request/giây là 720.000 SMS mỗi giờ, khoảng 576 triệu ₫.</li>
      </ul>

      <h2>Vì sao code ngây thơ hỏng</h2>
      <ol>
        <li>
          <b>PRNG thường</b> (<code>Math.random</code>, <code>math/rand</code>, <code>java.util.Random</code>): đủ ngẫu nhiên để xáo bài, nhưng
          trạng thái khôi phục được từ vài giá trị đầu ra. Mã OTP cần CSPRNG.
        </li>
        <li>
          <b>Mã rõ, không hạn, dùng lại được</b>: SMS cũ trên màn hình khoá, backup DB bị lộ, log in ra mã… đều thành chìa khoá vĩnh viễn.
        </li>
        <li>
          <b>Không giới hạn lần thử</b>: 1 triệu khả năng là quá nhỏ trước một con bot.
        </li>
        <li>
          <b>Giới hạn kiểu đọc-rồi-tăng</b>: <code>SELECT attempts</code>, kiểm tra, so mã, <code>UPDATE attempts + 1</code>. 100 request song song
          cùng đọc 0, cùng qua cửa. Đây là race condition check-then-act, cùng họ với oversell và lost update.
        </li>
        <li>
          <b>Không giới hạn cửa gửi</b>: bot không cần đoán mã vẫn làm bạn mất tiền (SMS pumping) hoặc khủng bố một người dùng (SMS bombing).
        </li>
      </ol>

      <h2>Các cách giải</h2>
      <table>
        <thead>
          <tr>
            <th>Mức</th>
            <th>Thêm gì</th>
            <th>Đúng/an toàn</th>
            <th>Chi phí, độ phức tạp</th>
            <th>Khi nào đủ</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>1 · TTL + dùng 1 lần</td>
            <td>CSPRNG, HMAC, TTL 5 phút, xoá khi đúng, so thời gian hằng</td>
            <td>mã không bị dùng lại, nhưng vẫn dò được</td>
            <td>thấp</td>
            <td>không bao giờ đủ một mình</td>
          </tr>
          <tr>
            <td>2 · + 5 lần thử</td>
            <td>tăng attempts atomic TRƯỚC khi so (HINCRBY / UPDATE … RETURNING)</td>
            <td>mỗi mã chỉ 5 lần, nhưng xin mã mới là thử tiếp</td>
            <td>thấp</td>
            <td>chưa đủ: bot đổi tiền SMS lấy lần thử</td>
          </tr>
          <tr>
            <td>3 · + giới hạn gửi</td>
            <td>cooldown 60 s (SET NX EX), 5 mã/ngày/số, 5 lần gửi/phút/IP, ngân sách SMS toàn cục</td>
            <td>dò không khả thi, thiệt hại pumping có trần</td>
            <td>vừa (vài key Redis, dashboard)</td>
            <td>mặc định cho production</td>
          </tr>
        </tbody>
      </table>
      <p>
        <b>Redis hay Postgres để lưu mã?</b> Cả hai đều đúng nếu bước tăng attempts là một lệnh atomic. Redis: <code>HSET</code> +{' '}
        <code>EXPIRE</code> trong MULTI, script Lua <code>EXISTS</code> + <code>HINCRBY</code>, <code>DEL</code> trả 1 cho đúng một request.
        Postgres: <code>phone PRIMARY KEY</code>, <code>INSERT … ON CONFLICT DO UPDATE</code> khi gửi,{' '}
        <code>UPDATE … SET attempts = attempts + 1 WHERE … AND expires_at &gt; now() RETURNING</code> khi thử (UPDATE khoá dòng nên các request
        song song xếp hàng), <code>DELETE</code> trả 1 dòng cho đúng một request. Postgres cần thêm job dọn mã hết hạn.
      </p>
      <p>
        Đơn giản hoá trong mô phỏng: bot không bị nhà mạng chặn, không có captcha, mỗi vòng "xin mã + 5 lần thử" tốn 6 request, botnet có 50 IP.
        Số thật sẽ khác, nhưng thứ bậc giữa các mức thì không đổi.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>So mã bằng <code>==</code> trên chuỗi: rò rỉ thời gian. Dùng hàm so thời gian hằng, và so HMAC chứ không so mã rõ.</li>
        <li>Lưu SHA-256(code) trần: 1 triệu khả năng, lộ DB là dò ngược trong tích tắc. Dùng HMAC với khoá bí mật ở ngoài DB.</li>
        <li>Đếm lần thử theo IP thay vì theo số điện thoại: botnet đổi IP liên tục. Phải đếm trên chính mã (theo số).</li>
        <li>Reset attempts khi gửi lại mà không có cooldown và giới hạn gửi: biến giới hạn 5 lần thành vô hạn.</li>
        <li>
          <code>HINCRBY</code> trên key đã hết hạn: Redis tạo hash mới <b>không có TTL</b>, rác tích dần. Kiểm tra <code>EXISTS</code> trong cùng
          script Lua.
        </li>
        <li>In mã ra log ("sent OTP 482913 to …"): ai đọc được log là đăng nhập được.</li>
        <li>Trả lỗi khác nhau cho "số chưa đăng ký" và "đã gửi": cho bot một API dò danh sách khách hàng miễn phí.</li>
        <li>Mã 4 số cho "tiện": chỉ 10.000 khả năng, 5 lần thử mỗi mã là 0,05%, đủ để bot kiên nhẫn trúng.</li>
        <li>
          Quên rằng giới hạn cũng là công cụ tấn công: bot cố tình đốt 5 lần thử, hay 5 mã/ngày, của Lan để khoá Lan ngoài cửa. Giới hạn theo
          IP và captcha ở cửa gửi giúp giảm, và nên có đường hỗ trợ (gọi tổng đài, email) khi người dùng bị khoá.
        </li>
      </ul>

      <h2>Kiểm tra bằng tay</h2>
      <pre>
        <code>{`# Redis: xem mã, TTL, số lần thử của một số
redis-cli HGETALL otp:0901234567
redis-cli TTL otp:0901234567          # 300 → giảm dần → -2 khi hết hạn
redis-cli TTL otp:cd:0901234567       # cooldown còn bao lâu
redis-cli GET otp:day:0901234567      # số mã đã gửi hôm nay

# Tái hiện race của bản "đọc rồi tăng": 50 request verify sai cùng lúc
seq 50 | xargs -P50 -I{} curl -s -o /dev/null -w "%{http_code}\\n" \\
  -X POST localhost:8080/otp/verify -H 'Content-Type: application/json' \\
  -d '{"phone":"0901234567","code":"000000"}' | sort | uniq -c
#   bản ngây thơ: 50 × 401 (cả 50 được so)   bản đúng: 5 × 401, 45 × 429

-- Postgres: sau load test, attempts phải đúng bằng số request
SELECT phone, attempts, expires_at - now() AS con_lai FROM otp_codes WHERE phone = '0901234567';

# Cooldown: 10 request gửi song song cho cùng số → đúng 1 lần 200
seq 10 | xargs -P10 -I{} curl -s -o /dev/null -w "%{http_code}\\n" \\
  -X POST localhost:8080/otp/send -d '{"phone":"0901234567"}' | sort | uniq -c

# Load test cửa gửi bằng k6 với số ngẫu nhiên (chỉ chạy với SMS provider giả!)
k6 run --vus 50 --duration 30s send.js`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>Mã OTP 6 số, giới hạn 5 lần thử: xác suất bot đoán trúng là bao nhiêu? Bot làm gì để tăng xác suất, và bạn chặn thế nào?</li>
        <li>Vì sao "SELECT attempts rồi UPDATE attempts + 1" vẫn bị vượt? Sửa bằng Redis và bằng Postgres thế nào?</li>
        <li>Lưu mã OTP thế nào? Vì sao HMAC mà không phải SHA-256 trần hay bcrypt?</li>
        <li>SMS pumping là gì? Vì sao cooldown theo số điện thoại không chặn được nó?</li>
        <li>Hai request verify đúng mã tới cùng lúc: làm sao chỉ một request được cấp session?</li>
        <li>Thiết kế key Redis và TTL cho: mã, cooldown, giới hạn theo ngày, giới hạn theo IP.</li>
      </ol>

      <h2>Bài tập tự làm</h2>
      <ol>
        <li>Viết <code>POST /otp/send</code> và <code>POST /otp/verify</code> với một SMS provider giả (in ra console, nhưng không in mã ra log thật).</li>
        <li>Cài bản "đọc rồi tăng" và viết test bắn 50 request song song chứng minh nó bị vượt.</li>
        <li>Sửa bằng script Lua (Redis) và bằng <code>UPDATE … RETURNING</code> (Postgres); test lại phải ra đúng 5 lần so.</li>
        <li>Thêm cooldown SET NX EX 60, giới hạn 5 mã/ngày/số và 5 lần gửi/phút/IP; trả 429 kèm <code>Retry-After</code>.</li>
        <li>Thêm metric <code>otp_sent_total</code>, <code>otp_verify_total{'{result}'}</code> và một cảnh báo khi SMS/giờ vượt 3 lần trung bình.</li>
      </ol>

      <h2>Liên kết bài khác</h2>
      <ul>
        <li>
          <a href="/courses/api-security/rate-limiting">Rate limiting</a> và{' '}
          <a href="/courses/system-design/rate-limiter-design">Thiết kế rate limiter</a>: các thuật toán giới hạn mượt hơn fixed window.
        </li>
        <li>
          <a href="/courses/api-security/password-hashing">Băm mật khẩu</a>: vì sao mật khẩu cần bcrypt/argon2 còn OTP 5 phút thì HMAC là đủ.
        </li>
        <li>
          <a href="/courses/api-security/auth-session-jwt">Session và JWT</a>: cấp phiên sau khi verify thành công.
        </li>
        <li>
          <a href="/courses/scalability-reliability/redis-cache">Redis</a>: TTL, SET NX, Lua script.
        </li>
        <li>
          <a href="/courses/database/isolation-levels">Mức cô lập transaction</a>: vì sao đọc-rồi-ghi bị race ở READ COMMITTED.
        </li>
        <li>
          <a href="/courses/api-security/idempotency-key">Idempotency key</a>: cùng kỹ thuật "chỉ một request thắng" bằng ràng buộc atomic.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'otp-login',
  section: 'capstone',
  order: 917,
  level: 'Junior',
  title: 'Đăng nhập bằng OTP: gửi mã, chống dò mã và spam SMS',
  short: 'TTL, giới hạn số lần thử, cooldown gửi lại và lưu mã an toàn',
  summary:
    'Sinh mã ngẫu nhiên an toàn, lưu hash có TTL, giới hạn 5 lần thử, cooldown gửi lại, chống spam SMS theo số điện thoại và IP.',
  code: [
    { name: 'otp', lang: 'go', source: '', variants: OTP, caption: 'Gửi và xác minh OTP: ngây thơ, Redis, Postgres' },
    { name: 'otp.sql', lang: 'sql', source: SQL, caption: 'Bảng otps (ngây thơ) và otp_codes; câu lệnh atomic' },
  ],
  inputs: [
    {
      key: 'level',
      label: 'Mức phòng thủ',
      type: 'select',
      options: [
        { value: 'ttl', label: '1 · TTL 5 phút + dùng một lần' },
        { value: 'attempts', label: '2 · + tối đa 5 lần thử (atomic)' },
        { value: 'full', label: '3 · + cooldown 60 s, giới hạn theo số và IP' },
      ],
    },
    {
      key: 'store',
      label: 'Lưu mã ở',
      type: 'select',
      options: [
        { value: 'redis', label: 'Redis (HSET + EXPIRE, Lua)' },
        { value: 'pg', label: 'Postgres (UPDATE … RETURNING)' },
      ],
    },
    { key: 'bot', label: 'Tốc độ bot (request/giây)', type: 'range', min: 10, max: 500, step: 10, hint: 'Botnet càng mạnh, mức thiếu giới hạn càng lộ' },
  ],
  defaults: { level: 'full', store: 'redis', bot: 200 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Người dùng thật, request bình thường' },
    { tone: 'danger', label: 'Bot, lỗ hổng, tiền mất' },
    { tone: 'ok', label: 'Bị chặn đúng, an toàn' },
    { tone: 'hw', label: 'Redis' },
    { tone: 'kernel', label: 'Postgres' },
    { tone: 'dns', label: 'Mức phòng thủ đang chọn' },
  ],
};

export default lesson;
