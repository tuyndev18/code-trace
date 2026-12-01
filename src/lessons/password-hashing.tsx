import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Mover, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Algo = 'plain' | 'md5' | 'sha256' | 'bcrypt' | 'argon2id';
type Lane = 'U' | 'A' | 'D' | 'X';
type Who = 'an' | 'binh' | 'chi';

interface Msg {
  id: string;
  from: Lane;
  to: Lane;
  text: string;
  tone: Tone;
}
interface Line {
  t: string;
  tone?: Tone;
}
interface Row {
  u: Who;
  shown: string;
  cracked: string;
  crackTone: Tone;
  hl: boolean;
}
interface Check {
  t: string;
  ok: boolean;
}
interface S {
  msgs: Msg[];
  rows: Row[];
  card: { title: string; tone: Tone; lines: Line[] } | null;
  bars: boolean;
  math: Line[];
  checks: Check[];
  verdict: { text: string; tone: Tone } | null;
  xOn: boolean;
}

const PW: Record<Who, string> = { an: 'hoa2024', binh: '123456', chi: '123456' };

/* Giá trị THẬT (tính bằng Node crypto) cho MD5, SHA-256 và argon2id. Chuỗi bcrypt là minh hoạ đúng định dạng. */
const MD5: Record<Who, string> = {
  an: 'ac72e1026c7ebb668a188aef856818d1',
  binh: 'e10adc3949ba59abbe56e057f20f883e',
  chi: 'e10adc3949ba59abbe56e057f20f883e',
};
const SALT: Record<Who, string> = {
  an: '9f1c04aa7be2d3e1c05b6a7d88e1f203',
  binh: '3b7e91d0c4a2f5e6b8d9a0c1e2f30415',
  chi: 'c8d2a1f04e5b6c7d8e9f0a1b2c3d4e5f',
};
const SHA: Record<Who, string> = {
  an: '66c913c44204fe83b491dd9bcb7793d58f0e206b37a440ee50a089284ae20ea4',
  binh: 'dc4dece9b00780c8afbcab7194622935d559f857fa3c8276d73882d91446d090',
  chi: '252f26617308729c75f1a185c8a9b908b5dbab4a4c720653df0e7f0e25a88318',
};
const BC: Record<Who, string> = {
  an: '9hnVXLKLbnqXIxqqdMchQRX3x5s31/sgTRNa8bwST7Xw3VnqRETQo',
  binh: '/AbnbZp/wkgYwloQ1oqh/0fZhNFu7Ao3raHAXK2enZBWpGJJb0YUq',
  chi: 'vTo88iwyTUDskNqzzlxNpw8C.v9jSUO5GVqwBBcFDtMDqPW9jENDu',
};
const BC13_AN = 'LmmveZKGqE/8p1N4XiQHGMr.R2Gjtd5c2lriwCAR5TeobEWm1KOPp';
const AR: Record<Who, { s: string; h: string }> = {
  an: { s: 'e2pWjI4KJJeTeBP6SVWKeQ', h: 'ugPph2SDDAjuIqsQuTLZ/R+y8ftP1SHLRm+Jcgvk5uA' },
  binh: { s: 'CfqEJicGyddYMxvViV4w/A', h: 'EppzlxblSI0ZcTRsUoww/Jkc63pfKPeSEUSYJd/7Gos' },
  chi: { s: '/bpTvP593bT/JAhgvdvQ0w', h: 'Bl/EyNv0JLJohM7GFfjfY3c/PYzWVeUfpVYOnVcgIRw' },
};
const AR128_AN = { s: 'sUC64khMNIoWAIvMqYm2dw', h: 'PySbQqvxql6dW4weTQRhnF7e8asz3fkvaN1zGUd7s3w' };

const ALGO_LABEL: Record<Algo, string> = {
  plain: 'lưu nguyên văn',
  md5: 'MD5 không salt',
  sha256: 'SHA-256 + salt',
  bcrypt: 'bcrypt cost 12',
  argon2id: 'argon2id 64 MiB',
};
const SERVER_COST: Record<Algo, string> = {
  plain: '0',
  md5: '≈ 1 µs',
  sha256: '≈ 1 µs',
  bcrypt: '≈ 200–300 ms',
  argon2id: '≈ 210 ms (đo trên máy dev)',
};

/** Tốc độ đoán trên MỘT GPU cao cấp: cỡ độ lớn, ước lượng từ benchmark hashcat công khai. */
const SPEED: { k: Algo; label: string; v: number; text: string }[] = [
  { k: 'plain', label: 'nguyên văn', v: 0, text: 'không cần bẻ' },
  { k: 'md5', label: 'MD5', v: 1.6e11, text: '~160 tỉ/s' },
  { k: 'sha256', label: 'SHA-256+salt', v: 2.2e10, text: '~22 tỉ/s' },
  { k: 'bcrypt', label: 'bcrypt 12', v: 1.4e3, text: '~1.400/s' },
  { k: 'argon2id', label: 'argon2id 64M', v: 2e2, text: '~vài trăm/s' },
];

function shown(algo: Algo, u: Who): string {
  switch (algo) {
    case 'plain':
      return PW[u];
    case 'md5':
      return MD5[u].slice(0, 28) + '…';
    case 'sha256':
      return `${SALT[u].slice(0, 6)}…:${SHA[u].slice(0, 18)}…`;
    case 'bcrypt':
      return '$2b$12$' + BC[u].slice(0, 20) + '…';
    case 'argon2id':
      return `$argon2id$…p=4$${AR[u].s.slice(0, 9)}…$${AR[u].h.slice(0, 5)}…`;
  }
}

/* ---------------- Code ---------------- */

const AUTH: CodeFile['variants'] = {
  go: {
    file: 'auth.go',
    source: `// auth.go: lưu và kiểm mật khẩu đúng cách (alexedwards/argon2id, x/crypto/bcrypt)
var algo = cmp.Or(os.Getenv("PW_ALGO"), "argon2id") «algo»
var argonParams = &argon2id.Params{Memory: 64 * 1024, Iterations: 3, Parallelism: 4, SaltLength: 16, KeyLength: 32} // 64 MiB «argon»
const bcryptCost = 12 // 2^12 vòng ≈ 250 ms «bcost»
var pepper, _ = base64.StdEncoding.DecodeString(os.Getenv("PASSWORD_PEPPER")) // ở KMS/env, KHÔNG ở DB «pepper»
var dummy = func() string { h, err := hashRaw(rand.Text()); if err != nil { panic(err) }; return h }() // hash hợp lệ, cùng thuật toán/chi phí «dummy»

func pre(pw string) string { // pepper: HMAC trước khi băm «pre»
	m := hmac.New(sha256.New, pepper); m.Write([]byte(norm.NFKC.String(pw))) «pre»
	return base64.StdEncoding.EncodeToString(m.Sum(nil)) «pre»
}

func hashRaw(pw string) (string, error) { // salt 16 byte ngẫu nhiên tự sinh «hash»
	if algo == "argon2id" { return argon2id.CreateHash(pre(pw), argonParams) } «hash»
	b, err := bcrypt.GenerateFromPassword([]byte(pre(pw)), bcryptCost); return string(b), err «hash»
}

func signup(w http.ResponseWriter, r *http.Request) { «signup»
	email, pw := r.FormValue("email"), r.FormValue("password") «signup»
	if utf8.RuneCountInString(pw) < 15 || isPwned(pw) { // hệ thống không bắt buộc MFA: tối thiểu 15 ký tự «weak»
		http.Error(w, "weak_password", 422); return «weak»
	}
	hash, _ := hashRaw(pw)
	db.Exec(ctx, "INSERT INTO users (email, password_hash) VALUES ($1, $2)", email, hash)
	w.WriteHeader(201)
}

func login(w http.ResponseWriter, r *http.Request) { // bọc bởi loginLimiter: rate limit theo IP + email «login»
	pw := r.FormValue("password")
	user, err := findUserByEmail(r.FormValue("email")) «stored»
	stored := dummy; if err == nil { stored = user.PasswordHash } // email lạ vẫn tốn ~cùng thời gian «stored»
	ok := false
	if strings.HasPrefix(stored, "$argon2") { «verify»
		ok, _ = argon2id.ComparePasswordAndHash(pre(pw), stored) // đọc m,t,p + salt từ chuỗi «verify»
	} else { «verify»
		ok = bcrypt.CompareHashAndPassword([]byte(stored), []byte(pre(pw))) == nil // đọc cost + salt từ chuỗi «verify»
	} «verify»
	if err != nil || !ok { http.Error(w, "invalid_credentials", 401); return } «reject»

	if needsRehash(stored) { // tham số cũ → băm lại NGAY lúc này «rehash»
		fresh, _ := hashRaw(pw) // (chỉ lúc login mới có mật khẩu gốc) «rehash»
		db.Exec(ctx, "UPDATE users SET password_hash = $1 WHERE id = $2", fresh, user.ID) «rehash»
	}
	startSession(w, user)
}

func needsRehash(h string) bool { // khác m/t/p, khác cost hay khác thuật toán
	if algo == "argon2id" { p, _, _, err := argon2id.DecodeHash(h); return err != nil || *p != *argonParams }
	cost, err := bcrypt.Cost([]byte(h)); return err != nil || cost < bcryptCost
}
`,
  },
  node: {
    file: 'auth.ts',
    source: `// auth.ts: lưu và kiểm mật khẩu đúng cách (Node.js, npm i argon2 bcrypt)
import crypto from "node:crypto";
import argon2 from "argon2";
import bcrypt from "bcrypt";

const ALGO = process.env.PW_ALGO ?? "argon2id"; «algo»
const ARGON = { type: argon2.argon2id, memoryCost: 65536, timeCost: 3, parallelism: 4 }; // 64 MiB «argon»
const BCRYPT_COST = 12;                                // 2^12 vòng ≈ 250 ms «bcost»
const PEPPER = Buffer.from(process.env.PASSWORD_PEPPER!, "base64"); // ở KMS/env, KHÔNG ở DB «pepper»

const pre = (pw: string) =>                            // pepper: HMAC trước khi băm «pre»
  crypto.createHmac("sha256", PEPPER).update(pw.normalize("NFKC")).digest("base64"); «pre»

function hashRaw(pw: string): Promise<string> {        // salt 16 byte ngẫu nhiên tự sinh «hash»
  return ALGO === "argon2id" ? argon2.hash(pre(pw), ARGON) : bcrypt.hash(pre(pw), BCRYPT_COST); «hash»
}
const DUMMY = await hashRaw(crypto.randomBytes(32).toString("base64")); // hash hợp lệ, cùng thuật toán/chi phí; tạo một lần lúc startup «dummy»

app.post("/signup", async (req, res) => { «signup»
  const pw: string = req.body.password; «signup»
  if (Array.from(pw).length < 15 || (await isPwned(pw))) // không bắt buộc MFA: tối thiểu 15 ký tự Unicode «weak»
    return res.status(422).json({ error: "weak_password" }); «weak»
  const hash = await hashRaw(pw);
  await db.query("INSERT INTO users (email, password_hash) VALUES ($1, $2)", [req.body.email, hash]);
  res.status(201).end();
});

app.post("/login", loginLimiter, async (req, res) => {   // rate limit theo IP + email «login»
  const user = await db.findUserByEmail(req.body.email); «stored»
  const stored = user?.password_hash ?? DUMMY;         // email lạ vẫn tốn ~cùng thời gian «stored»
  const ok = stored.startsWith("$argon2") «verify»
    ? await argon2.verify(stored, pre(req.body.password))    // đọc m,t,p + salt từ chuỗi «verify»
    : await bcrypt.compare(pre(req.body.password), stored);  // đọc cost + salt từ chuỗi «verify»
  if (!user || !ok) return res.status(401).json({ error: "invalid_credentials" }); «reject»

  if (needsRehash(stored)) {                           // tham số cũ → băm lại NGAY lúc này «rehash»
    const fresh = await hashRaw(req.body.password);    // (chỉ lúc login mới có mật khẩu gốc) «rehash»
    await db.query("UPDATE users SET password_hash = $1 WHERE id = $2", [fresh, user.id]); «rehash»
  }
  startSession(res, user);
});

function needsRehash(h: string) {
  if (ALGO === "argon2id") return !h.startsWith("$argon2id$") || argon2.needsRehash(h, ARGON); // không parse hash bcrypt bằng parser Argon2
  return !h.startsWith("$2b$") || bcrypt.getRounds(h) < BCRYPT_COST;
}
`,
  },
  java: {
    file: 'AuthController.java',
    source: `// AuthController.java: lưu và kiểm mật khẩu đúng cách (Spring Security Crypto)
@RestController
class AuthController {
  final String algo = System.getenv().getOrDefault("PW_ALGO", "argon2id"); «algo»
  final Argon2PasswordEncoder argon = new Argon2PasswordEncoder(16, 32, 4, 65536, 3); // salt, hash, p, m = 64 MiB, t «argon»
  final BCryptPasswordEncoder bcrypt = new BCryptPasswordEncoder(12);  // 2^12 vòng ≈ 250 ms «bcost»
  final byte[] pepper = Base64.getDecoder().decode(System.getenv("PASSWORD_PEPPER")); // ở KMS/env, KHÔNG ở DB «pepper»
  final String DUMMY = hashRaw(UUID.randomUUID().toString());         // hash hợp lệ, cùng thuật toán/chi phí; tạo một lần lúc startup «dummy»

  String pre(String pw) {                                             // pepper: HMAC trước khi băm «pre»
    byte[] mac = new HmacUtils(HmacAlgorithms.HMAC_SHA_256, pepper).hmac(Normalizer.normalize(pw, Normalizer.Form.NFKC)); «pre»
    return Base64.getEncoder().encodeToString(mac); «pre»
  }
  String hashRaw(String pw) {                                         // salt 16 byte ngẫu nhiên tự sinh «hash»
    return algo.equals("argon2id") ? argon.encode(pre(pw)) : bcrypt.encode(pre(pw)); «hash»
  }

  @PostMapping("/signup")
  ResponseEntity<?> signup(@RequestBody Creds c) { «signup»
    if (c.password().codePointCount(0, c.password().length()) < 15 || hibp.isPwned(c.password())) // không bắt buộc MFA «weak»
      return ResponseEntity.unprocessableEntity().body(Map.of("error", "weak_password")); «weak»
    jdbc.update("INSERT INTO users (email, password_hash) VALUES (?, ?)", c.email(), hashRaw(c.password()));
    return ResponseEntity.status(201).build();
  }

  @PostMapping("/login")                                              // + loginLimiter: rate limit theo IP + email
  ResponseEntity<?> login(@RequestBody Creds c, HttpSession session) { «login»
    User user = users.findByEmail(c.email()).orElse(null); «stored»
    String stored = user != null ? user.passwordHash() : DUMMY;       // email lạ vẫn tốn ~cùng thời gian «stored»
    boolean ok = stored.startsWith("$argon2") «verify»
        ? argon.matches(pre(c.password()), stored)                    // đọc m,t,p + salt từ chuỗi «verify»
        : bcrypt.matches(pre(c.password()), stored);                  // đọc cost + salt từ chuỗi «verify»
    if (user == null || !ok) return ResponseEntity.status(401).body(Map.of("error", "invalid_credentials")); «reject»

    if (needsRehash(stored)) {                                        // tham số cũ → băm lại NGAY lúc này «rehash»
      String fresh = hashRaw(c.password());                           // (chỉ lúc login mới có mật khẩu gốc) «rehash»
      jdbc.update("UPDATE users SET password_hash = ? WHERE id = ?", fresh, user.id()); «rehash»
    }
    session.setAttribute("uid", user.id());
    return ResponseEntity.noContent().build();
  }

  boolean needsRehash(String h) {                                     // khác m/t/p, khác cost hay khác thuật toán
    return algo.equals("argon2id") ? !h.startsWith("$argon2id") || argon.upgradeEncoding(h)
                                   : !h.startsWith("$2") || bcrypt.upgradeEncoding(h);
  }
}
`,
  },
  csharp: {
    file: 'Auth.cs',
    source: `// Auth.cs: lưu và kiểm mật khẩu đúng cách (Isopoh.Cryptography.Argon2, BCrypt.Net-Next)
var algo = Environment.GetEnvironmentVariable("PW_ALGO") ?? "argon2id"; «algo»
const int ArgonM = 65536, ArgonT = 3, ArgonP = 4;          // 64 MiB «argon»
const int BcryptCost = 12;                                 // 2^12 vòng ≈ 250 ms «bcost»
var pepper = Convert.FromBase64String(Environment.GetEnvironmentVariable("PASSWORD_PEPPER")!); // ở KMS/env, KHÔNG ở DB «pepper»
var Dummy = HashRaw(Convert.ToBase64String(RandomNumberGenerator.GetBytes(32))); // hash hợp lệ, cùng thuật toán/chi phí; tạo lúc startup «dummy»

string Pre(string pw) =>                                   // pepper: HMAC trước khi băm «pre»
    Convert.ToBase64String(HMACSHA256.HashData(pepper, Encoding.UTF8.GetBytes(pw.Normalize(NormalizationForm.FormKC)))); «pre»
string HashRaw(string pw) => algo == "argon2id"            // salt 16 byte ngẫu nhiên tự sinh «hash»
    ? Argon2.Hash(Pre(pw), ArgonT, ArgonM, ArgonP, Argon2Type.HybridAddressing) : BCrypt.HashPassword(Pre(pw), BcryptCost); «hash»

app.MapPost("/signup", async (Creds c, NpgsqlConnection db) => { «signup»
    if (c.Password.EnumerateRunes().Count() < 15 || await hibp.IsPwned(c.Password)) // không bắt buộc MFA «weak»
        return Results.Json(new { error = "weak_password" }, statusCode: 422); «weak»
    await db.ExecuteAsync("INSERT INTO users (email, password_hash) VALUES (@Email, @Hash)", new { c.Email, Hash = HashRaw(c.Password) });
    return Results.StatusCode(201);
});

app.MapPost("/login", async (Creds c, NpgsqlConnection db, HttpContext http) => { «login»
    var user = await db.QuerySingleOrDefaultAsync<User>("SELECT * FROM users WHERE email = @Email", c); «stored»
    var stored = user?.PasswordHash ?? Dummy;              // email lạ vẫn tốn ~cùng thời gian «stored»
    var ok = stored.StartsWith("$argon2") «verify»
        ? Argon2.Verify(stored, Pre(c.Password))           // đọc m,t,p + salt từ chuỗi «verify»
        : BCrypt.Verify(Pre(c.Password), stored);          // đọc cost + salt từ chuỗi «verify»
    if (user is null || !ok) return Results.Json(new { error = "invalid_credentials" }, statusCode: 401); «reject»

    if (NeedsRehash(stored)) {                             // tham số cũ → băm lại NGAY lúc này «rehash»
        var fresh = HashRaw(c.Password);                   // (chỉ lúc login mới có mật khẩu gốc) «rehash»
        await db.ExecuteAsync("UPDATE users SET password_hash = @fresh WHERE id = @Id", new { fresh, user.Id }); «rehash»
    }
    await StartSession(http, user);
    return Results.NoContent();
}).RequireRateLimiting("login");                           // loginLimiter: theo IP + email

bool NeedsRehash(string h) => algo == "argon2id"           // khác m/t/p, khác cost hay khác thuật toán
    ? !h.StartsWith("$argon2id$v=19$m=65536,t=3,p=4$")
    : !h.StartsWith("$2") || BCrypt.PasswordNeedsRehash(h, BcryptCost);
`,
  },
  rust: {
    file: 'auth.rs',
    source: `// auth.rs: lưu và kiểm mật khẩu đúng cách (crates argon2, bcrypt, hmac + axum)
static ALGO: LazyLock<String> = LazyLock::new(|| env::var("PW_ALGO").unwrap_or("argon2id".into())); «algo»
static ARGON: LazyLock<Argon2> = LazyLock::new(|| Argon2::new(Algorithm::Argon2id, Version::V0x13, «argon»
    Params::new(65536, 3, 4, None).unwrap()));             // m = 64 MiB, t = 3, p = 4 «argon»
const BCRYPT_COST: u32 = 12;                               // 2^12 vòng ≈ 250 ms «bcost»
static PEPPER: LazyLock<Vec<u8>> = LazyLock::new(|| B64.decode(env::var("PASSWORD_PEPPER").unwrap()).unwrap()); // ở KMS/env «pepper»
static DUMMY: LazyLock<String> = LazyLock::new(|| hash_raw(&SaltString::generate(&mut OsRng).to_string())); // hash hợp lệ, cùng thuật toán/chi phí «dummy»

fn pre(pw: &str) -> String {                               // pepper: HMAC trước khi băm «pre»
    let mut m = Hmac::<Sha256>::new_from_slice(&PEPPER).unwrap(); «pre»
    m.update(pw.nfkc().collect::<String>().as_bytes()); «pre»
    B64.encode(m.finalize().into_bytes()) «pre»
}
fn hash_raw(pw: &str) -> String {                          // salt 16 byte ngẫu nhiên tự sinh «hash»
    if *ALGO == "argon2id" { ARGON.hash_password(pre(pw).as_bytes(), &SaltString::generate(&mut OsRng)).unwrap().to_string() } «hash»
    else { bcrypt::hash(pre(pw), BCRYPT_COST).unwrap() } «hash»
}

async fn signup(State(db): State<PgPool>, Json(c): Json<Creds>) -> StatusCode { «signup»
    if c.password.chars().count() < 15 || is_pwned(&c.password).await { // không bắt buộc MFA «weak»
        return StatusCode::UNPROCESSABLE_ENTITY; // weak_password «weak»
    }
    sqlx::query("INSERT INTO users (email, password_hash) VALUES ($1, $2)")
        .bind(&c.email).bind(hash_raw(&c.password)).execute(&db).await.unwrap();
    StatusCode::CREATED
}

async fn login(State(db): State<PgPool>, session: Session, Json(c): Json<Creds>) -> StatusCode { // + layer loginLimiter «login»
    let user: Option<User> = sqlx::query_as("SELECT * FROM users WHERE email = $1").bind(&c.email).fetch_optional(&db).await.unwrap(); «stored»
    let stored = user.as_ref().map_or(DUMMY.as_str(), |u| u.password_hash.as_str()); // email lạ vẫn tốn ~cùng thời gian «stored»
    let ok = if stored.starts_with("$argon2") { «verify»
        ARGON.verify_password(pre(&c.password).as_bytes(), &PasswordHash::new(stored).unwrap()).is_ok() // đọc m,t,p + salt «verify»
    } else { bcrypt::verify(pre(&c.password), stored).unwrap_or(false) }; // đọc cost + salt từ chuỗi «verify»
    if user.is_none() || !ok { return StatusCode::UNAUTHORIZED; } // invalid_credentials «reject»

    let user = user.as_ref().unwrap();
    if needs_rehash(stored) {                              // tham số cũ → băm lại NGAY lúc này «rehash»
        let fresh = hash_raw(&c.password);                 // (chỉ lúc login mới có mật khẩu gốc) «rehash»
        sqlx::query("UPDATE users SET password_hash = $1 WHERE id = $2").bind(fresh).bind(user.id).execute(&db).await.unwrap(); «rehash»
    }
    session.insert("uid", user.id).await.unwrap();
    StatusCode::NO_CONTENT
}

fn needs_rehash(h: &str) -> bool {                         // khác m/t/p, khác cost hay khác thuật toán
    if *ALGO == "argon2id" { return !h.starts_with("$argon2id$v=19$m=65536,t=3,p=4$"); }
    !h.starts_with("$2") || h[4..6].parse::<u32>().map_or(true, |c| c < BCRYPT_COST)
}
`,
  },
};

const LEGACY: CodeFile['variants'] = {
  go: {
    file: 'legacy.go',
    source: `// legacy.go: những cách lưu mật khẩu SAI (đừng làm theo) «intro»

// ❌ 1. Lưu nguyên văn: lộ DB = lộ mật khẩu
db.Exec(ctx, "INSERT INTO users (email, password) VALUES ($1, $2)", email, password) «plainStore»
if input == user.Password { login(user) } «plainCheck»

// ❌ 2. MD5 không salt: cùng mật khẩu → cùng hash → tra bảng là ra
md5hex := fmt.Sprintf("%x", md5.Sum([]byte(password))) «md5»
if fmt.Sprintf("%x", md5.Sum([]byte(input))) == user.Hash { login(user) } «md5Check»

// ⚠️ 3. SHA-256 + salt riêng từng user: chặn bảng tính sẵn, nhưng vẫn quá NHANH
salt := make([]byte, 16); rand.Read(salt) «salt»
sha := sha256.Sum256(append(salt, password...)) «sha»
db.Exec(ctx, "INSERT INTO users (email, salt, hash) VALUES ($1, $2, $3)", email, hex.EncodeToString(salt), hex.EncodeToString(sha[:])) «saltStore»

// Kiểm khi login: tính lại với salt đã lưu rồi so
s, _ := hex.DecodeString(user.Salt) «again»
again := sha256.Sum256(append(s, input...)) «again»
if hex.EncodeToString(again[:]) == user.Hash { login(user) } // ❌ == dừng ở byte sai đầu tiên «eq»
if want, _ := hex.DecodeString(user.Hash); subtle.ConstantTimeCompare(again[:], want) == 1 { login(user) } // ✓ «ct»

// Di chuyển sang argon2id KHÔNG cần chờ ai đăng nhập: «migrate»
//   UPDATE users SET hash = argon2id(hash_cũ), algo = 'argon2(md5)'   -- bọc offline, chạy 1 lần «migrate»
// Lúc login: verify(hash, md5(input)) đúng → băm lại argon2id(input) chuẩn
`,
  },
  node: {
    file: 'legacy.ts',
    source: `// legacy.ts: những cách lưu mật khẩu SAI (đừng làm theo) «intro»
import crypto from "node:crypto";

// ❌ 1. Lưu nguyên văn: lộ DB = lộ mật khẩu
await db.query("INSERT INTO users (email, password) VALUES ($1, $2)", [email, password]); «plainStore»
if (input === user.password) login(user); «plainCheck»

// ❌ 2. MD5 không salt: cùng mật khẩu → cùng hash → tra bảng là ra
const md5 = crypto.createHash("md5").update(password).digest("hex"); «md5»
if (crypto.createHash("md5").update(input).digest("hex") === user.hash) login(user); «md5Check»

// ⚠️ 3. SHA-256 + salt riêng từng user: chặn bảng tính sẵn, nhưng vẫn quá NHANH
const salt = crypto.randomBytes(16); «salt»
const sha = crypto.createHash("sha256").update(Buffer.concat([salt, Buffer.from(password)])).digest("hex"); «sha»
await db.query("INSERT INTO users (email, salt, hash) VALUES ($1, $2, $3)", [email, salt.toString("hex"), sha]); «saltStore»

// Kiểm khi login: tính lại với salt đã lưu rồi so
const again = crypto.createHash("sha256") «again»
  .update(Buffer.concat([Buffer.from(user.salt, "hex"), Buffer.from(input)])).digest("hex"); «again»
if (again === user.hash) login(user);                  // ❌ === dừng ở byte sai đầu tiên «eq»
if (crypto.timingSafeEqual(Buffer.from(again, "hex"), Buffer.from(user.hash, "hex"))) login(user); // ✓ «ct»

// Di chuyển sang argon2id KHÔNG cần chờ ai đăng nhập: «migrate»
//   UPDATE users SET hash = argon2id(hash_cũ), algo = 'argon2(md5)'   -- bọc offline, chạy 1 lần «migrate»
// Lúc login: argon2.verify(hash, md5(input)) đúng → băm lại argon2id(input) chuẩn
`,
  },
  java: {
    file: 'Legacy.java',
    source: `// Legacy.java: những cách lưu mật khẩu SAI (đừng làm theo) «intro»

// ❌ 1. Lưu nguyên văn: lộ DB = lộ mật khẩu
jdbc.update("INSERT INTO users (email, password) VALUES (?, ?)", email, password); «plainStore»
if (input.equals(user.password())) login(user); «plainCheck»

// ❌ 2. MD5 không salt: cùng mật khẩu → cùng hash → tra bảng là ra
String md5 = DigestUtils.md5Hex(password); «md5»
if (DigestUtils.md5Hex(input).equals(user.hash())) login(user); «md5Check»

// ⚠️ 3. SHA-256 + salt riêng từng user: chặn bảng tính sẵn, nhưng vẫn quá NHANH
byte[] salt = new byte[16]; new SecureRandom().nextBytes(salt); «salt»
String sha = DigestUtils.sha256Hex(Bytes.concat(salt, password.getBytes(UTF_8))); «sha»
jdbc.update("INSERT INTO users (email, salt, hash) VALUES (?, ?, ?)", email, HexFormat.of().formatHex(salt), sha); «saltStore»

// Kiểm khi login: tính lại với salt đã lưu rồi so
byte[] again = DigestUtils.sha256( «again»
    Bytes.concat(HexFormat.of().parseHex(user.salt()), input.getBytes(UTF_8))); «again»
if (HexFormat.of().formatHex(again).equals(user.hash())) login(user); // ❌ equals dừng ở byte sai đầu tiên «eq»
if (MessageDigest.isEqual(again, HexFormat.of().parseHex(user.hash()))) login(user); // ✓ «ct»

// Di chuyển sang argon2id KHÔNG cần chờ ai đăng nhập: «migrate»
//   UPDATE users SET hash = argon2id(hash_cũ), algo = 'argon2(md5)'   -- bọc offline, chạy 1 lần «migrate»
// Lúc login: argon.matches(md5(input), hash) đúng → băm lại argon2id(input) chuẩn
`,
  },
  csharp: {
    file: 'Legacy.cs',
    source: `// Legacy.cs: những cách lưu mật khẩu SAI (đừng làm theo) «intro»

// ❌ 1. Lưu nguyên văn: lộ DB = lộ mật khẩu
await db.ExecuteAsync("INSERT INTO users (email, password) VALUES (@email, @password)", new { email, password }); «plainStore»
if (input == user.Password) Login(user); «plainCheck»

// ❌ 2. MD5 không salt: cùng mật khẩu → cùng hash → tra bảng là ra
var md5 = Convert.ToHexStringLower(MD5.HashData(Encoding.UTF8.GetBytes(password))); «md5»
if (Convert.ToHexStringLower(MD5.HashData(Encoding.UTF8.GetBytes(input))) == user.Hash) Login(user); «md5Check»

// ⚠️ 3. SHA-256 + salt riêng từng user: chặn bảng tính sẵn, nhưng vẫn quá NHANH
var salt = RandomNumberGenerator.GetBytes(16); «salt»
var sha = Convert.ToHexStringLower(SHA256.HashData([.. salt, .. Encoding.UTF8.GetBytes(password)])); «sha»
await db.ExecuteAsync("INSERT INTO users (email, salt, hash) VALUES (@email, @s, @sha)", new { email, s = Convert.ToHexStringLower(salt), sha }); «saltStore»

// Kiểm khi login: tính lại với salt đã lưu rồi so
var again = SHA256.HashData( «again»
    [.. Convert.FromHexString(user.Salt), .. Encoding.UTF8.GetBytes(input)]); «again»
if (Convert.ToHexStringLower(again) == user.Hash) Login(user); // ❌ == dừng ở ký tự sai đầu tiên «eq»
if (CryptographicOperations.FixedTimeEquals(again, Convert.FromHexString(user.Hash))) Login(user); // ✓ «ct»

// Di chuyển sang argon2id KHÔNG cần chờ ai đăng nhập: «migrate»
//   UPDATE users SET hash = argon2id(hash_cũ), algo = 'argon2(md5)'   -- bọc offline, chạy 1 lần «migrate»
// Lúc login: Argon2.Verify(hash, md5(input)) đúng → băm lại argon2id(input) chuẩn
`,
  },
  rust: {
    file: 'legacy.rs',
    source: `// legacy.rs: những cách lưu mật khẩu SAI (đừng làm theo) «intro»

// ❌ 1. Lưu nguyên văn: lộ DB = lộ mật khẩu
sqlx::query("INSERT INTO users (email, password) VALUES ($1, $2)").bind(email).bind(password).execute(&db).await?; «plainStore»
if input == user.password { login(&user) } «plainCheck»

// ❌ 2. MD5 không salt: cùng mật khẩu → cùng hash → tra bảng là ra
let md5 = format!("{:x}", md5::compute(password)); «md5»
if format!("{:x}", md5::compute(input)) == user.hash { login(&user) } «md5Check»

// ⚠️ 3. SHA-256 + salt riêng từng user: chặn bảng tính sẵn, nhưng vẫn quá NHANH
let salt: [u8; 16] = rand::random(); «salt»
let sha = hex::encode(Sha256::new().chain_update(salt).chain_update(password).finalize()); «sha»
sqlx::query("INSERT INTO users (email, salt, hash) VALUES ($1, $2, $3)") «saltStore»
    .bind(email).bind(hex::encode(salt)).bind(&sha).execute(&db).await?; «saltStore»

// Kiểm khi login: tính lại với salt đã lưu rồi so
let again = Sha256::new() «again»
    .chain_update(hex::decode(&user.salt)?).chain_update(input).finalize(); «again»
if hex::encode(again) == user.hash { login(&user) } // ❌ == dừng ở byte sai đầu tiên «eq»
if bool::from(again.as_slice().ct_eq(&hex::decode(&user.hash)?)) { login(&user) } // ✓ crate subtle «ct»

// Di chuyển sang argon2id KHÔNG cần chờ ai đăng nhập: «migrate»
//   UPDATE users SET hash = argon2id(hash_cũ), algo = 'argon2(md5)'   -- bọc offline, chạy 1 lần «migrate»
// Lúc login: verify_password(md5(input), hash) đúng → băm lại argon2id(input) chuẩn
`,
  },
};

const CRACK_SH = `# crack.sh: kẻ tấn công có bản dump bảng users (minh hoạ với hashcat)
# 0) Nguyên văn: không cần làm gì, thử luôn email + mật khẩu ở trang khác
# 1) Tra bảng có sẵn / rainbow table cho MD5 không salt
grep -F e10adc3949ba59abbe56e057f20f883e md5-lookup.txt   # → 123456
# 2) Từ điển mật khẩu đã lộ (~14 triệu) + luật biến đổi (hoa → Hoa2024!)
hashcat -m 0     md5.txt     leaked.txt -r best64.rule     # MD5
hashcat -m 1420  sha256s.txt leaked.txt -r best64.rule     # sha256($salt.$pass)
hashcat -m 3200  bcrypt.txt  leaked.txt                    # bcrypt $2*$
hashcat -m 34000 argon2.txt  leaked.txt                    # Argon2 (hashcat bản mới)
# 3) Vét cạn mọi chuỗi 7 ký tự a-z0-9 (36^7 ≈ 7,8 · 10^10 chuỗi)
hashcat -m 0 md5.txt -a 3 -1 ?l?d ?1?1?1?1?1?1?1
# Xem tốc độ thật trên GPU của bạn
hashcat -b -m 0 ; hashcat -b -m 3200
`;

const SRC: Record<string, string> = { 'crack.sh': CRACK_SH };
function at(file: string, ...needles: string[]): string {
  const lines = SRC[file].split('\n');
  const nums = needles.map((n) => {
    const i = lines.findIndex((l) => l.includes(n));
    if (i < 0) throw new Error(`không thấy "${n}" trong ${file}`);
    return i + 1;
  });
  return `${file}:${nums.join(',')}`;
}

const L = (t: string, tone?: Tone): Line => ({ t, tone });

/* ---------------- Thẻ "giải phẫu" chuỗi hash ---------------- */

function anatomy(algo: Algo): S['card'] {
  switch (algo) {
    case 'plain':
      return {
        title: 'Cột password chứa gì?',
        tone: 'danger',
        lines: [L('hoa2024', 'danger'), L(''), L('Chính là mật khẩu. Ai đọc được bảng'), L('(DBA, backup, log SQL, kẻ tấn công)'), L('là biết mật khẩu.')],
      };
    case 'md5':
      return {
        title: 'md5("hoa2024")',
        tone: 'kernel',
        lines: [
          L(MD5.an, 'kernel'),
          L(''),
          L('128 bit, 32 ký tự hex, tính trong ~1 µs'),
          L('Tất định: cùng đầu vào → cùng đầu ra'),
          L('→ ai cũng tính trước được cho mọi'),
          L('  mật khẩu phổ biến', 'danger'),
        ],
      };
    case 'sha256':
      return {
        title: 'sha256(salt ‖ "hoa2024")',
        tone: 'kernel',
        lines: [
          L('salt (16 byte ngẫu nhiên, cột riêng):'),
          L(SALT.an, 'dns'),
          L('hash:'),
          L(SHA.an.slice(0, 32), 'kernel'),
          L(SHA.an.slice(32), 'kernel'),
          L('Salt khác nhau → cùng mật khẩu, hash khác', 'ok'),
          L('Nhưng vẫn ~1 µs mỗi lần tính', 'danger'),
        ],
      };
    case 'bcrypt':
      return {
        title: 'bcrypt.hash(pw, 12): một chuỗi 60 ký tự',
        tone: 'ok',
        lines: [
          L('$2b$12$' + BC.an.slice(0, 22), 'ok'),
          L('       ' + BC.an.slice(22), 'ok'),
          L('$2b$   phiên bản thuật toán', 'muted'),
          L('12$    cost: 2^12 = 4.096 vòng khoá', 'dns'),
          L(`${BC.an.slice(0, 6)}…  salt 22 ký tự (16 byte)`, 'dns'),
          L(`${BC.an.slice(22, 28)}…  hash 31 ký tự (23 byte)`, 'kernel'),
          L('→ thuật toán + cost + salt nằm chung 1 cột'),
        ],
      };
    case 'argon2id':
      return {
        title: 'argon2.hash(pw): chuỗi PHC tự mô tả',
        tone: 'ok',
        lines: [
          L('$argon2id$v=19$m=65536,t=3,p=4$', 'ok'),
          L(AR.an.s + '$', 'dns'),
          L(AR.an.h, 'kernel'),
          L('m=65536  64 MiB RAM cho MỖI lần băm', 'dns'),
          L('t=3      3 lượt đi qua vùng nhớ', 'dns'),
          L('p=4      4 làn song song'),
          L('salt 16 byte · hash 32 byte (base64)'),
        ],
      };
  }
}

function verifyCard(algo: Algo, ok: boolean): S['card'] {
  const tail = ok ? L('khớp → đúng mật khẩu ✓', 'ok') : L('không khớp → 401', 'danger');
  switch (algo) {
    case 'plain':
      return { title: 'Kiểm: so thẳng hai chuỗi', tone: 'danger', lines: [L('input        "hoa2024"'), L('user.password "hoa2024"'), L(''), tail] };
    case 'md5':
      return {
        title: 'Kiểm: md5(input) rồi so',
        tone: 'kernel',
        lines: [L('md5("hoa2024") ='), L(MD5.an, 'kernel'), L('cột hash ='), L(MD5.an, 'kernel'), tail],
      };
    case 'sha256':
      return {
        title: 'Kiểm: lấy salt trong DB, tính lại rồi so',
        tone: 'kernel',
        lines: [L('salt = ' + SALT.an.slice(0, 20) + '…', 'dns'), L('sha256(salt ‖ "hoa2024") ='), L(SHA.an.slice(0, 40) + '…', 'kernel'), L('so với cột hash:'), tail],
      };
    case 'bcrypt':
      return {
        title: 'bcrypt.compare(input, stored)',
        tone: 'ok',
        lines: [
          L('1. tách từ chuỗi đã lưu: cost=12, salt=' + BC.an.slice(0, 6) + '…', 'dns'),
          L('2. chạy lại bcrypt(input, cost 12, salt đó)'),
          L('   → 4.096 vòng, ~250 ms'),
          L('3. so 31 ký tự hash, thời gian hằng'),
          L(''),
          tail,
        ],
      };
    case 'argon2id':
      return {
        title: 'argon2.verify(stored, input)',
        tone: 'ok',
        lines: [
          L('1. tách: m=65536 t=3 p=4, salt=' + AR.an.s.slice(0, 8) + '…', 'dns'),
          L('2. chạy lại argon2id(input) với đúng các'),
          L('   tham số đó: cấp 64 MiB, ~210 ms'),
          L('3. so 32 byte kết quả, thời gian hằng'),
          L(''),
          tail,
        ],
      };
  }
}

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const algo: Algo = (['plain', 'md5', 'sha256', 'bcrypt', 'argon2id'] as Algo[]).includes(inputs.algo as Algo)
    ? (inputs.algo as Algo)
    : 'bcrypt';
  const SLOW = algo === 'bcrypt' || algo === 'argon2id';
  const r = recorder<S>({ msgs: [], rows: [], card: null, bars: false, math: [], checks: [], verdict: null, xOn: false });
  const s = r.state;
  let mid = 0;
  const send = (from: Lane, to: Lane, text: string, tone: Tone) => {
    s.msgs.push({ id: `m${mid++}`, from, to, text, tone });
    if (from === 'X' || to === 'X') s.xOn = true;
  };
  const row = (u: Who) => s.rows.find((x) => x.u === u)!;
  const crack = (u: Who, text: string, tone: Tone = 'danger') => {
    const x = row(u);
    x.cracked = text;
    x.crackTone = tone;
  };
  const hl = (...us: Who[]) => s.rows.forEach((x) => (x.hl = us.includes(x.u)));

  // Đoạn code tương ứng với cách băm đang chọn
  const hashRef: Record<Algo, string> = {
    plain: 'legacy:@plainStore',
    md5: 'legacy:@md5',
    sha256: 'legacy:@salt,@sha,@saltStore',
    bcrypt: 'auth:@hash',
    argon2id: 'auth:@hash',
  };
  const verifyRef: Record<Algo, string> = {
    plain: 'legacy:@plainCheck',
    md5: 'legacy:@md5Check',
    sha256: 'legacy:@again,@eq',
    bcrypt: 'auth:@verify',
    argon2id: 'auth:@verify',
  };

  /* ---------- 1. Mở đầu ---------- */
  r.step({
    title: 'Giả định: một ngày nào đó bảng users sẽ bị lộ',
    note: (
      <>
        <p>
          Bản backup để quên trên bucket public, một lỗ SQL injection, một nhân viên cũ còn quyền đọc replica… Lịch sử cho thấy chuyện{' '}
          <b>bảng users bị lộ</b> không phải "nếu" mà là "khi nào". Mục tiêu của bài: kể cả khi kẻ xấu có trọn bảng, chúng{' '}
          <b>không lấy lại được mật khẩu</b>, hoặc phải trả giá quá đắt để làm điều đó.
        </p>
        <p>
          Mật khẩu quan trọng hơn chính tài khoản trên trang của bạn, vì người dùng <b>dùng lại</b> nó ở Gmail, ngân hàng. Cách lưu đang
          chạy trong mô phỏng: <b>{ALGO_LABEL[algo]}</b>. Đổi ở Inputs để so sánh năm cách.
        </p>
      </>
    ),
    code: SLOW ? 'auth:@algo' : 'legacy:@intro',
    log: log.app(`cách lưu mật khẩu: ${ALGO_LABEL[algo]}`),
  });

  /* ---------- 2. Đăng ký ---------- */
  r.step(
    {
      title: 'An đăng ký: POST /signup qua HTTPS',
      note: (
        <>
          <p>
            An gửi email và mật khẩu <code>hoa2024</code> trong body, qua HTTPS (bài <a href="#/lesson/tls-handshake">TLS</a>). Server
            nhận được mật khẩu <b>nguyên văn</b>: đó là điều bình thường, nó cần mật khẩu gốc để băm. Việc của server là đừng bao giờ ghi
            nguyên văn đó xuống đĩa, kể cả trong log request.
          </p>
          {SLOW && (
            <p>
              Code đúng còn kiểm độ dài tối thiểu và tra <code>isPwned</code> (danh sách mật khẩu đã lộ, vd Have I Been Pwned qua
              k-anonymity: chỉ gửi 5 ký tự đầu của SHA-1). Ở bài này giả sử bước đó <b>chưa bật</b>, để xem chuyện gì xảy ra.
            </p>
          )}
        </>
      ),
      code: SLOW ? 'auth:@signup,@weak' : 'legacy:@plainStore',
      log: log.net('→ POST /signup {email: an@shop.vn, password: ••••••}'),
    },
    () => send('U', 'A', 'POST /signup (An)', 'app'),
  );

  /* ---------- 3. Băm ---------- */
  const hashNote: Record<Algo, ReactNode> = {
    plain: (
      <p>
        Server ghi thẳng <code>hoa2024</code> vào cột <code>password</code>. Đơn giản, "tiện" cho chức năng quên mật khẩu gửi lại mật khẩu cũ.
        Đây chính là lỗi: bất kỳ ai đọc được bảng đều đọc được mật khẩu. Nếu trang nào gửi lại cho bạn mật khẩu cũ qua email, họ đang lưu
        kiểu này.
      </p>
    ),
    md5: (
      <>
        <p>
          Server lưu <code>md5("hoa2024")</code>. Hàm băm là <b>một chiều</b>: không có phép "giải MD5". Nghe có vẻ an toàn.
        </p>
        <p>
          Nhưng MD5 được thiết kế để <b>nhanh</b> (băm file hàng GB), và nó <b>tất định</b>: cùng đầu vào luôn ra cùng đầu ra, ở mọi máy, mọi
          năm. Kẻ tấn công không cần đảo ngược, chỉ cần <b>đoán rồi băm thử</b>, hoặc tra bảng đã tính sẵn.
        </p>
      </>
    ),
    sha256: (
      <>
        <p>
          Cải tiến: sinh <b>salt</b> 16 byte ngẫu nhiên cho <b>riêng từng user</b>, băm <code>sha256(salt ‖ mật khẩu)</code>, lưu salt vào
          một cột cạnh hash. Salt không bí mật, nó chỉ cần <b>độc nhất</b>.
        </p>
        <p>SHA-256 mạnh hơn MD5 về mặt mật mã (chống va chạm). Nhưng với mật khẩu, thứ quan trọng không phải va chạm mà là tốc độ.</p>
      </>
    ),
    bcrypt: (
      <>
        <p>
          bcrypt với cost 12 tự sinh salt 16 byte, rồi chạy thuật toán khởi tạo khoá của Blowfish <b>2^12 = 4.096 lần</b>. Một
          lần băm tốn khoảng 200–300 ms CPU: người dùng đăng nhập không để ý, nhưng kẻ đoán hàng tỉ mật khẩu thì có.
        </p>
        <p>
          Kết quả là <b>một chuỗi tự mô tả</b>: phiên bản, cost, salt và hash nằm chung một cột. Lúc kiểm không cần nhớ đã dùng cost bao
          nhiêu. (Chuỗi bcrypt trong bài là minh hoạ đúng định dạng; MD5, SHA-256, argon2id là giá trị thật.)
        </p>
      </>
    ),
    argon2id: (
      <>
        <p>
          Bản argon2 dùng <b>argon2id</b> (thắng Password Hashing Competition 2015, RFC 9106). Ngoài số vòng (
          <code>t=3</code>), nó buộc mỗi lần băm phải <b>cấp và đọc ghi 64 MiB RAM</b> (<code>m=65536</code> KiB) theo thứ tự phụ thuộc vào
          mật khẩu. Đo trên máy dev: ~210 ms.
        </p>
        <p>
          Chi phí bộ nhớ là điểm khác biệt: GPU có hàng nghìn lõi nhưng không có 64 MiB cho mỗi lõi, nên không chạy song song được nhiều lần
          đoán. Chuỗi lưu theo định dạng PHC, tự mô tả như bcrypt.
        </p>
      </>
    ),
  };
  r.step(
    {
      title: `Băm và lưu: ${ALGO_LABEL[algo]}`,
      note: hashNote[algo],
      code: hashRef[algo],
      log: [log.app(`hash("hoa2024") → ${shown(algo, 'an')}`), log.app('INSERT INTO users …')],
    },
    () => {
      send('A', 'D', 'INSERT an + hash', 'hw');
      s.rows = [{ u: 'an', shown: shown(algo, 'an'), cracked: '–', crackTone: 'muted', hl: true }];
      s.card = anatomy(algo);
      s.checks = [
        { t: 'không lưu nguyên văn', ok: algo !== 'plain' },
        { t: 'salt riêng', ok: algo !== 'plain' && algo !== 'md5' },
        { t: 'băm chậm có chủ đích', ok: SLOW },
      ];
    },
  );

  /* ---------- 4. Hai người cùng mật khẩu ---------- */
  const same = algo === 'plain' || algo === 'md5';
  r.step(
    {
      title: 'Bình và Chi cùng chọn "123456"',
      note: same ? (
        <>
          <p>
            Hai người khác nhau, cùng mật khẩu phổ biến nhất thế giới. Nhìn bảng: hai dòng có <b>cột hash giống hệt nhau</b>. Chỉ cần nhìn
            bảng đã biết Bình và Chi dùng chung mật khẩu; bẻ được một người là có luôn người kia. Với cả triệu user, nhóm hash trùng lớn
            nhất gần như chắc chắn là <code>123456</code>.
          </p>
        </>
      ) : (
        <>
          <p>
            Cùng mật khẩu <code>123456</code>, nhưng mỗi người có salt riêng nên hai chuỗi lưu trong bảng <b>hoàn toàn khác nhau</b>. Nhìn
            bảng không đoán được ai trùng mật khẩu với ai, và công sức bẻ người này không dùng lại được cho người kia.
          </p>
          {SLOW && (
            <p>
              Mật khẩu này lẽ ra đã bị <code>isPwned</code> chặn. Giả sử hệ thống chưa bật bước đó: ta sẽ thấy hàm băm chậm cũng không cứu
              được một mật khẩu quá phổ biến.
            </p>
          )}
        </>
      ),
      code: hashRef[algo],
      log: [log.net('→ POST /signup (Bình), POST /signup (Chi)'), same ? log.warn('2 dòng cùng một hash') : log.ok('2 dòng, 2 hash khác nhau')],
    },
    () => {
      send('U', 'A', 'POST /signup (Bình, Chi)', 'app');
      send('A', 'D', 'INSERT binh, chi', 'hw');
      s.rows.push(
        { u: 'binh', shown: shown(algo, 'binh'), cracked: '–', crackTone: 'muted', hl: false },
        { u: 'chi', shown: shown(algo, 'chi'), cracked: '–', crackTone: 'muted', hl: false },
      );
      hl('binh', 'chi');
      s.verdict = same ? { text: 'hash trùng nhau lộ ra', tone: 'danger' } : { text: 'cùng mật khẩu, khác hash', tone: 'ok' };
    },
  );

  /* ---------- 5-6. Đăng nhập ---------- */
  r.step(
    {
      title: 'An đăng nhập: lấy dòng của An từ DB',
      note: (
        <p>
          Đăng nhập là chiều ngược lại: server <b>không giải</b> hash ra mật khẩu (không làm được). Nó lấy chuỗi đã lưu, rồi làm lại đúng
          phép băm với mật khẩu vừa nhập, xem kết quả có khớp không. Vì vậy mọi thứ cần để băm lại (thuật toán, salt, tham số) phải lưu cùng
          hash.
        </p>
      ),
      code: SLOW ? 'auth:@login,@stored' : verifyRef[algo],
      log: [log.net('→ POST /login {an@shop.vn, ••••••}'), log.app('SELECT password_hash FROM users WHERE email = …')],
    },
    () => {
      send('U', 'A', 'POST /login (An)', 'app');
      send('A', 'D', 'SELECT … WHERE email', 'hw');
      send('D', 'A', 'dòng của An', 'hw');
      hl('an');
      s.verdict = null;
      s.checks = [];
    },
  );

  r.step(
    {
      title: 'Kiểm: băm lại mật khẩu vừa nhập với cùng salt và tham số',
      note: SLOW ? (
        <>
          <p>
            <code>{algo === 'bcrypt' ? 'bcrypt verify' : 'argon2 verify'}</code> đọc tham số và salt <b>từ chính chuỗi đã lưu</b>, chạy lại
            phép băm chậm với mật khẩu vừa nhập, rồi so kết quả. Server cũng tốn {algo === 'bcrypt' ? '~250' : '~210'} ms cho việc này: đó là cái
            giá cố ý, trả một lần mỗi lần đăng nhập.
          </p>
          <p>Nhờ chuỗi tự mô tả, user cũ băm với cost 10 và user mới băm với cost 12 vẫn cùng nằm trong một cột, cùng một hàm kiểm.</p>
        </>
      ) : (
        <p>
          {algo === 'plain'
            ? 'So thẳng chuỗi nhập với cột password. Chạy được, và đó là cái bẫy: "chạy được" không có nghĩa là an toàn.'
            : algo === 'md5'
              ? 'Tính md5 của chuỗi vừa nhập, so với cột hash. Mất 1 µs.'
              : 'Đọc salt của An, tính sha256(salt ‖ input), so với cột hash. Mất 1 µs.'}
        </p>
      ),
      code: verifyRef[algo],
      log: log.ok(`verify("hoa2024") → true (${SERVER_COST[algo]})`),
    },
    () => {
      s.card = verifyCard(algo, true);
      s.checks = [{ t: 'kết quả khớp', ok: true }];
    },
  );

  r.step(
    {
      title: 'So sánh thời gian hằng, và email không tồn tại',
      note: (
        <>
          <p>
            Phép so sánh chuỗi thông thường (<code>==</code>, <code>===</code>, <code>equals</code>) dừng ngay ở ký tự sai đầu tiên: sai ở byte 1 trả lời nhanh hơn sai ở byte 30. Với hash mật khẩu,
            kẻ tấn công khó lợi dụng (không điều khiển được hash của chuỗi mình đoán), nhưng với token, chữ ký HMAC hay API key thì đây là lỗ
            thật. Thói quen đúng: so bằng hàm thời gian hằng (Go <code>subtle.ConstantTimeCompare</code>, Node <code>crypto.timingSafeEqual</code>, Java <code>MessageDigest.isEqual</code>, .NET <code>CryptographicOperations.FixedTimeEquals</code>); hàm verify của bcrypt và argon2 đã
            làm sẵn.
          </p>
          <p>
            Một rò rỉ thời gian lớn hơn nhiều: email <b>không tồn tại</b> thì code ngây thơ trả 401 ngay (1 ms), còn email có thật thì phải băm
            (250 ms). Đo thời gian là biết email nào đã đăng ký. Cách chữa: vẫn chạy verify với một hash giả (<code>DUMMY</code>).
          </p>
        </>
      ),
      code: SLOW ? 'auth:@dummy,@stored' : 'legacy:@eq,@ct',
      log: [log.warn('=== : thời gian phụ thuộc vị trí byte sai'), log.ok('timingSafeEqual: luôn so đủ mọi byte')],
    },
    () => {
      s.checks = [
        { t: 'so sánh thời gian hằng', ok: true },
        { t: 'email lạ vẫn băm DUMMY', ok: SLOW },
      ];
    },
  );

  r.step(
    {
      title: 'Sai mật khẩu → 401 chung chung + rate limit',
      note: (
        <p>
          An gõ nhầm. Server trả <code>401 invalid_credentials</code>, không nói "sai mật khẩu" hay "email không tồn tại". Endpoint login có
          <code> loginLimiter</code> riêng (vd 5 lần/phút cho mỗi email và mỗi IP, bài <a href="#/lesson/rate-limiting">Rate limiting</a>):
          tấn công đoán mật khẩu <b>trực tuyến</b> bị chặn ở đây. Phần còn lại của bài nói về tấn công <b>ngoại tuyến</b>, khi kẻ xấu đã có
          bảng và không còn rate limit nào nữa.
        </p>
      ),
      code: SLOW ? 'auth:@login,@reject' : verifyRef[algo],
      log: [log.net('→ POST /login (sai mật khẩu)'), log.warn('← 401 invalid_credentials (4/5 lần còn lại)')],
    },
    () => {
      send('U', 'A', 'POST /login (gõ nhầm)', 'app');
      send('A', 'U', '401 invalid_credentials', 'danger');
      s.card = verifyCard(algo, false);
      s.checks = [
        { t: 'lỗi không lộ email nào tồn tại', ok: true },
        { t: 'rate limit login', ok: true },
      ];
    },
  );

  /* ---------- 9. Lộ dữ liệu ---------- */
  r.step(
    {
      title: 'Sự cố: bản dump bảng users rơi vào tay kẻ xấu',
      note: (
        <>
          <p>
            Kẻ tấn công tải được toàn bộ bảng: email, cột hash, cột salt (nếu có). Giờ hắn ở <b>trên máy của hắn</b>: không rate limit, không
            log, không giới hạn thời gian, có GPU. Câu hỏi duy nhất: mỗi lần đoán tốn bao nhiêu?
          </p>
          <p>
            Biểu đồ bên phải là tốc độ đoán trên <b>một GPU cao cấp</b> cho từng cách lưu, theo thang log. Đây là <b>ước lượng cỡ độ lớn</b>{' '}
            từ các benchmark hashcat công khai; số thật thay đổi theo đời GPU và tham số, nhưng khoảng cách hàng triệu lần giữa nhóm "nhanh" và
            nhóm "chậm" là có thật.
          </p>
        </>
      ),
      code: at('crack.sh', '# crack.sh'),
      log: log.warn('dump: users.csv (3 dòng: email, hash' + (algo === 'sha256' ? ', salt)' : ')')),
    },
    () => {
      send('D', 'X', 'dump bảng users', 'danger');
      s.bars = true;
      s.card = null;
      s.checks = [];
      hl();
      s.verdict = { text: 'dữ liệu đã lộ', tone: 'danger' };
    },
  );

  /* ---------- Tấn công theo từng cách lưu ---------- */
  if (algo === 'plain') {
    r.step(
      {
        title: 'Không cần bẻ: đọc là xong',
        note: (
          <p>
            Không có gì để tính. Ba mật khẩu nằm sẵn trong file. Không thuật toán nào, không GPU nào, thời gian tấn công bằng 0. Mọi lớp bảo vệ
            khác (HTTPS, rate limit, WAF) vô nghĩa ở thời điểm này.
          </p>
        ),
        code: at('crack.sh', '# 0) Nguyên văn'),
        log: log.warn('an: hoa2024 · binh: 123456 · chi: 123456'),
      },
      () => {
        crack('an', 'hoa2024');
        crack('binh', '123456');
        crack('chi', '123456');
        hl('an', 'binh', 'chi');
        s.math = [L('thời gian bẻ: 0', 'danger'), L('3 / 3 mật khẩu lộ', 'danger')];
      },
    );
    r.step(
      {
        title: 'Credential stuffing: thử cặp email + mật khẩu ở trang khác',
        note: (
          <p>
            Thiệt hại lớn nhất không nằm ở trang của bạn. Kẻ tấn công chạy bot thử <code>an@shop.vn / hoa2024</code> trên Gmail, Facebook,
            ngân hàng, ví điện tử. Theo nhiều khảo sát, phần lớn người dùng dùng lại mật khẩu, nên tỉ lệ trúng đủ cao để đây là một ngành
            "kinh doanh". Bạn làm lộ mật khẩu, người dùng mất tài khoản ở nơi khác.
          </p>
        ),
        code: at('crack.sh', '# 0) Nguyên văn'),
        log: log.warn('bot: thử 3 cặp email/mật khẩu trên 50 trang khác'),
      },
      () => {
        send('X', 'X', 'thử login Gmail, ngân hàng…', 'danger');
        s.math = [L('thời gian bẻ: 0', 'danger'), L('3 / 3 mật khẩu lộ', 'danger'), L('→ đem đi thử ở mọi trang khác', 'danger')];
      },
    );
  }

  if (algo === 'md5') {
    r.step(
      {
        title: 'Tra bảng: e10adc39… chính là "123456"',
        note: (
          <>
            <p>
              Dán <code>e10adc3949ba59abbe56e057f20f883e</code> vào công cụ tìm kiếm là ra <code>123456</code> ngay: MD5 của các mật khẩu phổ
              biến đã được tính sẵn và đăng khắp Internet. Bình và Chi lộ trong <b>một lần tra</b>, vì hai dòng cùng hash.
            </p>
            <p>Không salt nghĩa là công sức tính trước của bất kỳ ai, ở bất kỳ năm nào, đều dùng được với bảng của bạn.</p>
          </>
        ),
        code: at('crack.sh', 'grep -F e10adc'),
        log: log.warn('lookup e10adc39… → "123456" (binh, chi)'),
      },
      () => {
        send('X', 'X', 'tra bảng MD5 tính sẵn', 'danger');
        crack('binh', '123456');
        crack('chi', '123456');
        hl('binh', 'chi');
        s.math = [L('e10adc39… → 123456: 1 lần tra, ~0 s', 'danger'), L('2 người cùng hash → lộ cùng lúc', 'danger')];
      },
    );
    r.step(
      {
        title: 'Rainbow table: tính trước một lần, dùng mãi mãi',
        note: (
          <>
            <p>
              Bảng tra đầy đủ "mật khẩu → hash" cho mọi chuỗi 8 ký tự thì quá lớn để lưu. <b>Rainbow table</b> là mẹo đổi thời gian lấy dung
              lượng: chỉ lưu điểm đầu và điểm cuối của các chuỗi băm-rút gọn-băm…, lúc tra thì tính lại một đoạn. Vài trăm GB có thể phủ mọi
              mật khẩu ngắn cho MD5 hay SHA-1 không salt.
            </p>
            <p>
              Mấu chốt: rainbow table chỉ hoạt động khi <b>cùng một mật khẩu luôn cho cùng một hash</b>. Salt phá đúng điểm này. Ngày nay
              GPU đủ nhanh nên kẻ tấn công thường không cần rainbow table nữa, cứ băm thẳng (bước sau).
            </p>
          </>
        ),
        code: at('crack.sh', '# 1) Tra bảng'),
        log: log.app('rainbow table: lưu (đầu chuỗi, cuối chuỗi), tra = tính lại 1 đoạn'),
      },
      () => {
        s.math = [
          L('e10adc39… → 123456: 1 lần tra, ~0 s', 'danger'),
          L('rainbow table: tính 1 lần, dùng cho mọi DB', 'danger'),
          L('không salt ⇒ dùng lại được', 'danger'),
        ];
      },
    );
    r.step(
      {
        title: 'GPU vét cạn "hoa2024" trong nửa giây',
        note: (
          <>
            <p>
              <code>hoa2024</code> không có trong bảng tra phổ biến. Kẻ tấn công cho GPU thử <b>mọi</b> chuỗi 7 ký tự chữ thường + số: 36^7 ≈
              7,8·10^10 chuỗi. Ở ~160 tỉ MD5 mỗi giây, xong trong <b>khoảng 0,5 giây</b>. 8 ký tự: ~18 giây. Thêm chữ hoa và ký tự đặc biệt
              cho 8 ký tự: vài giờ.
            </p>
            <p>MD5 không "bị phá" về mặt toán học ở đây. Nó chỉ đơn giản là quá nhanh cho mục đích lưu mật khẩu.</p>
          </>
        ),
        code: at('crack.sh', 'hashcat -m 0 md5.txt -a 3'),
        log: log.warn('hashcat -m 0 -a 3 ?l?d ×7 → hoa2024 (0,5 s)'),
      },
      () => {
        send('X', 'X', 'GPU: vét cạn 36^7', 'danger');
        crack('an', 'hoa2024');
        hl('an');
        s.math = [
          L('36^7 ≈ 7,8·10^10 chuỗi', 'muted'),
          L('÷ 1,6·10^11 /s ≈ 0,5 giây', 'danger'),
          L('3 / 3 mật khẩu lộ', 'danger'),
        ];
      },
    );
  }

  if (algo === 'sha256') {
    r.step(
      {
        title: 'Salt phá bảng tính sẵn',
        note: (
          <p>
            Tra <code>dc4dece9…</code> trên Internet: không ra gì, vì đó là hash của <code>salt ‖ 123456</code> với một salt chưa ai thấy. Bình
            và Chi có hash khác nhau. Rainbow table, bảng tra, "cùng hash cùng mật khẩu": vô dụng hết. Kẻ tấn công buộc phải{' '}
            <b>tấn công từng user riêng</b>, băm mỗi lần đoán với salt của người đó.
          </p>
        ),
        code: 'legacy:@salt,@sha',
        log: log.ok('lookup dc4dece9… → không có; bảng tính sẵn vô dụng'),
      },
      () => {
        send('X', 'X', 'tra bảng: không thấy', 'muted');
        s.math = [L('bảng tính sẵn: không dùng được', 'ok'), L('phải đoán riêng từng (salt, user)', 'ok')];
      },
    );
    r.step(
      {
        title: 'Nhưng SHA-256 quá nhanh: ~22 tỉ lần đoán mỗi giây',
        note: (
          <>
            <p>
              Salt công khai nằm ngay trong bảng. Với từng user, GPU thử danh sách ~14 triệu mật khẩu đã lộ: mất <b>chưa tới 1 ms</b> mỗi
              user. <code>123456</code> của Bình và Chi rơi ngay. <code>hoa2024</code>: vét cạn 36^7 chuỗi mất ~3,6 giây.
            </p>
            <p>
              Bài học: <b>salt không làm chậm kẻ tấn công</b> khi nhắm một user; nó chỉ ngăn tính trước và ngăn bẻ hàng loạt một lần. Thứ còn
              thiếu là chi phí mỗi lần đoán. Đó là việc của hàm băm chậm có chủ đích.
            </p>
          </>
        ),
        code: at('crack.sh', 'hashcat -m 1420'),
        log: [log.warn('binh: 123456 · chi: 123456 (từ điển, < 1 ms)'), log.warn('an: hoa2024 (vét cạn, ~3,6 s)')],
      },
      () => {
        send('X', 'X', 'GPU: từ điển + vét cạn', 'danger');
        crack('binh', '123456');
        crack('chi', '123456');
        crack('an', 'hoa2024');
        hl('an', 'binh', 'chi');
        s.math = [
          L('từ điển 1,4·10^7 ÷ 2,2·10^10/s < 1 ms/user', 'danger'),
          L('36^7 ÷ 2,2·10^10/s ≈ 3,6 giây', 'danger'),
          L('3 / 3 mật khẩu lộ', 'danger'),
        ];
      },
    );
  }

  if (SLOW) {
    const B = algo === 'bcrypt';
    r.step(
      {
        title: B ? 'Salt nằm trong chuỗi: bảng tính sẵn vô dụng' : 'Salt + memory-hard: 64 MiB cho mỗi lần đoán',
        note: B ? (
          <p>
            Mỗi chuỗi bcrypt có salt riêng, nên như SHA-256 + salt, không có bảng tính sẵn nào dùng được, và phải đoán từng user. Khác biệt
            nằm ở <b>giá mỗi lần đoán</b>: 4.096 vòng khởi tạo khoá Blowfish, truy cập ngẫu nhiên vào bảng S-box 4 KiB. GPU chỉ đạt khoảng{' '}
            <b>~1.400 lần đoán mỗi giây</b> ở cost 12 (ước lượng), chậm hơn MD5 khoảng 100 triệu lần.
          </p>
        ) : (
          <>
            <p>
              Mỗi lần đoán argon2id phải lấp đầy 64 MiB rồi đọc lại theo thứ tự phụ thuộc dữ liệu. Một GPU 24 GB chỉ chứa được tối đa ~380
              lần đoán chạy cùng lúc (24 GiB ÷ 64 MiB), trong khi nó có hơn 10.000 lõi. Phần lớn lõi ngồi chờ, băng thông bộ nhớ là nút cổ
              chai. ASIC chuyên dụng cũng không giúp được nhiều: RAM đắt như nhau với mọi người.
            </p>
            <p>Kết quả: cỡ vài trăm lần đoán mỗi giây trên một GPU (ước lượng thô, phụ thuộc mạnh vào tham số).</p>
          </>
        ),
        code: B ? at('crack.sh', 'hashcat -m 3200') : at('crack.sh', 'hashcat -m 34000'),
        log: log.ok(B ? 'bcrypt cost 12: ~1.400 đoán/s/GPU' : 'argon2id m=64MiB: ~vài trăm đoán/s/GPU'),
      },
      () => {
        send('X', 'X', 'tra bảng: không thấy', 'muted');
        s.math = [L('bảng tính sẵn: không dùng được', 'ok'), L(B ? 'mỗi lần đoán: 4.096 vòng Blowfish' : 'mỗi lần đoán: 64 MiB RAM', 'ok')];
      },
    );
    r.step(
      {
        title: '"123456" vẫn rơi ngay ở lần đoán đầu tiên',
        note: (
          <>
            <p>
              Kẻ tấn công không vét cạn mù quáng, hắn thử <b>mật khẩu phổ biến trước</b>. <code>123456</code> đứng đầu mọi danh sách. Với Bình
              hắn cần đúng <b>1 lần đoán</b>, với Chi cũng 1 lần: tổng cộng chưa tới một giây, dù hàm băm chậm cỡ nào.
            </p>
            <p>
              Hàm băm chậm nhân chi phí mỗi lần đoán, nhưng <b>không cứu được mật khẩu nằm trong top danh sách</b>. Đó là lý do dòng{' '}
              <code>isPwned</code> ở /signup quan trọng ngang với chọn thuật toán: chặn mật khẩu đã lộ ngay từ lúc đăng ký.
            </p>
          </>
        ),
        code: 'auth:@weak',
        log: log.warn('binh: 123456 · chi: 123456 (lần đoán #1)'),
      },
      () => {
        send('X', 'X', 'thử top mật khẩu trước', 'danger');
        crack('binh', '123456');
        crack('chi', '123456');
        hl('binh', 'chi');
        s.math = [...s.math, L('123456 = lần đoán #1 → lộ ngay', 'danger')];
      },
    );
    r.step(
      {
        title: B ? '"hoa2024": nhiều ngày cho MỘT user, không khả thi cho cả bảng' : '"hoa2024": GPU nghẹn vì bộ nhớ',
        note: (
          <>
            <p>
              <code>hoa2024</code> không ở top. Từ điển 14 triệu mật khẩu × 64 luật biến đổi ≈ 9·10^8 lần đoán: ở{' '}
              {B ? '~1.400/s mất khoảng 7 ngày GPU' : '~200/s mất khoảng 2 tháng GPU'} cho <b>một</b> user. Vét cạn 36^7 thì{' '}
              {B ? '~1,8 năm' : '~12 năm'}.
            </p>
            <p>
              Kẻ tấn công nhắm riêng một người quan trọng vẫn có thể bỏ tiền thuê GPU. Nhưng với bảng 1 triệu user, nhân lên là bất khả thi:
              hắn chỉ hái được những mật khẩu yếu nhất. Mật khẩu dài ngẫu nhiên (từ trình quản lý mật khẩu) thì an toàn hẳn.
            </p>
          </>
        ),
        code: B ? at('crack.sh', 'hashcat -m 3200') : at('crack.sh', 'hashcat -m 34000'),
        log: log.ok(B ? 'an: chưa bẻ được (≈ 7 ngày GPU nếu nhắm riêng)' : 'an: chưa bẻ được (≈ 2 tháng GPU nếu nhắm riêng)'),
      },
      () => {
        send('X', 'X', 'từ điển + luật: rất chậm', 'muted');
        crack('an', 'chưa bẻ', 'ok');
        hl('an');
        s.math = [
          L('123456 = lần đoán #1 → lộ ngay', 'danger'),
          L(B ? '9·10^8 ÷ 1.400/s ≈ 7 ngày / user' : '9·10^8 ÷ 200/s ≈ 2 tháng / user', 'ok'),
          L(B ? '36^7 ÷ 1.400/s ≈ 1,8 năm' : '36^7 ÷ 200/s ≈ 12 năm', 'ok'),
        ];
        s.verdict = { text: '1 / 3 an toàn: mật khẩu yếu vẫn lộ', tone: 'dns' };
      },
    );
  }

  /* ---------- Nâng cấp ---------- */
  if (SLOW) {
    const B = algo === 'bcrypt';
    r.step(
      {
        title: B ? 'Hai năm sau: tăng BCRYPT_COST 12 → 13' : 'Hai năm sau: tăng memoryCost 64 → 128 MiB',
        note: (
          <p>
            Phần cứng nhanh dần, nên tham số phải tăng dần. Bạn đổi config và deploy. Hash cũ <b>vẫn kiểm được</b> vì tham số nằm trong chính
            chuỗi hash. Nhưng không thể băm lại hash cũ ngay lúc này: server không có mật khẩu gốc, và cũng không "băm tiếp" một chuỗi bcrypt
            được. Phải chờ từng user đăng nhập.
          </p>
        ),
        code: B ? 'auth:@bcost' : 'auth:@argon',
        log: log.app(B ? 'deploy: BCRYPT_COST = 13' : 'deploy: memoryCost = 131072 (128 MiB)'),
      },
      () => {
        s.verdict = null;
        hl('an');
        s.card = {
          title: 'needsRehash(stored)?',
          tone: 'dns',
          lines: B
            ? [L('stored: $2b$12$' + BC.an.slice(0, 14) + '…'), L('getRounds = 12 < BCRYPT_COST 13'), L('→ true: lần login tới băm lại', 'dns')]
            : [L('stored: $argon2id$v=19$m=65536,t=3,p=4$…'), L('m=65536 ≠ cấu hình mới 131072'), L('→ true: lần login tới băm lại', 'dns')],
        };
      },
    );
    r.step(
      {
        title: 'An đăng nhập: verify xong thì băm lại và UPDATE',
        note: (
          <p>
            Lần đăng nhập đúng tiếp theo là <b>khoảnh khắc duy nhất</b> server có mật khẩu gốc trong tay. Sau khi verify thành công,{' '}
            <code>needsRehash</code> trả true, server băm lại với tham số mới và cập nhật dòng của An. User không hề biết. Người không đăng nhập
            trong nhiều tháng vẫn giữ hash cũ (vẫn an toàn ở mức cũ); nếu cần, sau một hạn định có thể buộc họ đặt lại mật khẩu.
          </p>
        ),
        code: 'auth:@rehash',
        log: [log.ok('verify → true'), log.app(B ? 'UPDATE users SET password_hash = $2b$13$…' : 'UPDATE users SET password_hash = $argon2id$…m=131072…')],
      },
      () => {
        send('U', 'A', 'POST /login (An)', 'app');
        send('A', 'D', 'UPDATE hash (tham số mới)', 'hw');
        row('an').shown = B ? '$2b$13$' + BC13_AN.slice(0, 20) + '…' : `$argon2id$…m=131072…$${AR128_AN.s.slice(0, 6)}…`;
        s.card = B
          ? { title: 'Hash mới của An (cost 13)', tone: 'ok', lines: [L('$2b$13$' + BC13_AN.slice(0, 22), 'ok'), L('       ' + BC13_AN.slice(22), 'ok'), L('cost 13 = 8.192 vòng, chậm gấp đôi'), L('salt mới, hash mới', 'dns')] }
          : { title: 'Hash mới của An (128 MiB)', tone: 'ok', lines: [L('$argon2id$v=19$m=131072,t=3,p=4$', 'ok'), L(AR128_AN.s + '$', 'dns'), L(AR128_AN.h, 'kernel'), L('đo trên máy dev: ~370 ms')] };
      },
    );
  } else {
    r.step(
      {
        title: algo === 'plain' ? 'Chữa cháy: băm ngay mọi mật khẩu bằng argon2id' : 'Chữa cháy: bọc offline argon2id(hash cũ)',
        note:
          algo === 'plain' ? (
            <p>
              Với nguyên văn thì dễ: chạy một job băm toàn bộ cột password bằng argon2id rồi xoá cột cũ, không cần chờ ai đăng nhập. Nhưng
              nhớ dọn cả bản sao: backup cũ, replica, log, bảng tạm.
            </p>
          ) : (
            <>
              <p>
                Đừng đợi user đăng nhập mới nâng cấp: người không đăng nhập sẽ giữ {algo === 'md5' ? 'MD5' : 'SHA-256'} mãi. Thay vào đó chạy
                job một lần: <code>hash = argon2id(hash_cũ)</code>, đánh dấu <code>algo = 'argon2({algo})'</code>. Từ giây đó, cả bảng đã được
                bảo vệ bởi hàm băm chậm, dù chưa ai đăng nhập.
              </p>
              <p>Lúc kiểm: tính {algo === 'md5' ? 'md5(input)' : 'sha256(salt ‖ input)'} trước, rồi argon2.verify trên kết quả đó.</p>
            </>
          ),
        code: 'legacy:@migrate',
        log: log.app(algo === 'plain' ? 'job: UPDATE users SET hash = argon2id(password); DROP password' : `job: UPDATE users SET hash = argon2id(hash), algo = 'argon2(${algo})'`),
      },
      () => {
        send('A', 'D', algo === 'plain' ? 'job: băm mọi dòng' : 'job: bọc argon2id(hash)', 'hw');
        s.verdict = null;
        s.rows.forEach((x) => (x.shown = algo === 'plain' ? `$argon2id$…p=4$${AR[x.u].s.slice(0, 9)}…` : `argon2(${algo}) $argon2id$…${AR[x.u].s.slice(0, 6)}…`));
        hl('an', 'binh', 'chi');
        s.card = anatomy('argon2id');
      },
    );
    if (algo !== 'plain') {
      r.step(
        {
          title: 'An đăng nhập: chuyển từ dạng bọc sang argon2id chuẩn',
          note: (
            <p>
              Khi An đăng nhập đúng, server có mật khẩu gốc: verify theo dạng bọc, rồi băm lại thành <code>argon2id(pre(input))</code> chuẩn
              và UPDATE, bỏ hẳn lớp {algo === 'md5' ? 'MD5' : 'SHA-256'} ở giữa. Đây chính là cơ chế <b>rehash khi đăng nhập</b> của{' '}
              <code>needsRehash</code> trong auth.js.
            </p>
          ),
          code: 'auth:@rehash',
          log: [log.ok(`verify argon2(${algo}(input)) → true`), log.app('UPDATE users SET password_hash = $argon2id$… (chuẩn)')],
        },
        () => {
          send('U', 'A', 'POST /login (An)', 'app');
          send('A', 'D', 'UPDATE hash chuẩn', 'hw');
          row('an').shown = `$argon2id$…p=4$${AR.an.s.slice(0, 9)}…$${AR.an.h.slice(0, 5)}…`;
          hl('an');
        },
      );
    }
    r.step(
      {
        title: 'Đã lộ rồi thì nâng cấp chưa đủ: buộc đổi mật khẩu',
        note: (
          <p>
            Bản dump cũ vẫn nằm trên máy kẻ tấn công với định dạng cũ, và bạn không lấy lại được nó. Mật khẩu đã bẻ coi như mất: đánh dấu mọi
            tài khoản phải đặt lại mật khẩu, huỷ mọi session, thông báo cho người dùng (và cơ quan quản lý nếu luật yêu cầu) để họ đổi mật khẩu
            ở các trang khác đang dùng chung.
          </p>
        ),
        log: log.warn('UPDATE users SET must_reset = true; DEL sess:*'),
      },
      () => {
        s.verdict = { text: 'lộ rồi: buộc đặt lại mật khẩu', tone: 'danger' };
      },
    );
  }

  /* ---------- Pepper ---------- */
  r.step(
    {
      title: 'Pepper: một bí mật KHÔNG nằm trong DB',
      note: (
        <>
          <p>
            Thêm một lớp: trước khi băm, tính <code>HMAC-SHA256(PEPPER, mật khẩu)</code> với <code>PEPPER</code> là khoá bí mật giữ trong
            KMS/secret manager, không bao giờ nằm trong DB hay backup DB. Kẻ chỉ có bản dump DB (kịch bản phổ biến nhất: SQL injection, lộ
            backup) không thể đoán gì cả, vì thiếu một đầu vào.
          </p>
          <p>
            Pepper bổ sung chứ không thay hàm băm chậm: lộ cả server ứng dụng là lộ pepper. Xoay pepper khó (phải giữ phiên bản cũ để kiểm). Một
            lợi ích phụ với bcrypt: HMAC ra 44 ký tự base64, né được giới hạn <b>72 byte</b> của bcrypt. (Các chuỗi hash trong bảng ở bài
            được tính không có pepper cho dễ theo dõi.)
          </p>
        </>
      ),
      code: 'auth:@pre',
      log: log.app('pre(pw) = HMAC-SHA256(PEPPER từ KMS, pw.normalize("NFKC"))'),
    },
    () => {
      s.card = {
        title: 'Lưu gì, ở đâu?',
        tone: 'dns',
        lines: [
          L('DB:   email, password_hash (gồm salt)', 'hw'),
          L('KMS:  PASSWORD_PEPPER (32 byte)', 'dns'),
          L('Code: thuật toán, tham số mặc định'),
          L(''),
          L('Lộ DB  → còn thiếu pepper', 'ok'),
          L('Lộ app → hàm băm chậm vẫn đứng đó', 'ok'),
        ],
      };
      s.checks = [{ t: 'pepper ngoài DB', ok: true }];
      hl();
    },
  );

  /* ---------- Chi phí phía server ---------- */
  r.step(
    {
      title: SLOW ? 'Cái giá phía server: chọn tham số thế nào?' : 'Vậy chọn hàm băm nào?',
      note: SLOW ? (
        <>
          <p>
            Hàm băm chậm làm chậm <b>cả bạn</b>. Một lần băm ~{algo === 'bcrypt' ? '250' : '210'} ms CPU. Trong Node, bcrypt/argon2 chạy trên
            thread pool của libuv (mặc định 4 thread), nên một process chỉ kiểm được khoảng 15–20 lần đăng nhập mỗi giây. Login thành mục tiêu
            DoS rẻ tiền: gửi 1.000 request login là chiếm hết CPU.
          </p>
          <p>
            Quy tắc thực tế: chọn tham số sao cho một lần băm mất <b>khoảng 100–500 ms</b> trên server của bạn, đo lại mỗi năm. Kèm rate limit
            trên /login, và nếu lưu lượng lớn thì tách xác thực ra service riêng để không kéo chậm API khác.
            {algo === 'argon2id' && ' Với argon2id, nhớ tính RAM: 64 MiB × số lần băm đồng thời.'}
          </p>
        </>
      ) : (
        <p>
          Dùng hàm sinh ra cho mật khẩu: <b>argon2id</b> (lựa chọn đầu tiên cho hệ thống mới), <b>bcrypt</b> (cost ≥ 10, phổ biến, đủ tốt),{' '}
          <b>scrypt</b>, hoặc <b>PBKDF2-HMAC-SHA256</b> với hàng trăm nghìn vòng khi cần chuẩn FIPS. Đổi Inputs sang bcrypt hoặc argon2id để
          xem kẻ tấn công bị chặn lại thế nào.
        </p>
      ),
      code: SLOW ? 'auth:@argon,@bcost' : 'auth:@argon',
      log: log.app(`server: ${SERVER_COST[algo]} mỗi lần băm`),
    },
    () => {
      s.checks = [];
    },
  );

  /* ---------- Tổng kết ---------- */
  const lost = s.rows.filter((x) => x.crackTone === 'danger').length;
  r.step(
    {
      title: `Tổng kết: ${ALGO_LABEL[algo]} → ${lost}/3 mật khẩu lộ`,
      note: (
        <>
          <p>
            {algo === 'plain' && 'Lưu nguyên văn: lộ DB là lộ hết, kèm hiệu ứng dây chuyền sang mọi trang khác. '}
            {algo === 'md5' && 'MD5 không salt: tra bảng và GPU bẻ cả ba trong chưa tới một giây. '}
            {algo === 'sha256' && 'Salt chặn bảng tính sẵn nhưng SHA-256 quá nhanh: vẫn lộ cả ba trong vài giây. '}
            {SLOW && 'Hàm băm chậm có salt: mật khẩu tử tế an toàn, nhưng mật khẩu nằm top danh sách vẫn rơi. Phải chặn chúng lúc đăng ký. '}
            Công thức đúng: argon2id (hoặc bcrypt) với salt tự sinh, tham số đo để ~100–500 ms, so sánh thời gian hằng, rehash khi đăng nhập,
            chặn mật khẩu đã lộ, rate limit login, pepper nếu có KMS.
          </p>
          <p>
            Thử đổi <b>cách lưu mật khẩu</b> trong Inputs để so sánh. Câu hỏi tự kiểm tra: vì sao salt không làm chậm kẻ tấn công nhắm vào một
            user, còn cost factor thì có?
          </p>
        </>
      ),
      log: lost === 3 ? log.warn(`kết quả: ${lost}/3 mật khẩu lộ`) : log.ok(`kết quả: ${lost}/3 lộ (chỉ mật khẩu top danh sách)`),
    },
    () => {
      hl();
      s.checks = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const LX: Record<Lane, number> = { U: 75, A: 225, D: 375, X: 520 };
const TOP = 112;
const ROW = 31;
const WIN = 10;
const mono11: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11, lineHeight: 1.45, whiteSpace: 'pre', overflow: 'hidden' };
const NAME: Record<Who, string> = { an: 'an', binh: 'bình', chi: 'chi' };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const algo = (inputs.algo as Algo) ?? 'bcrypt';
  const vis = s.msgs.slice(-WIN);
  const last = s.msgs[s.msgs.length - 1]?.id;
  const cell: CSSProperties = { padding: '2px 5px', whiteSpace: 'nowrap' };
  const maxLog = 11.5;
  return (
    <Stage label="Lưu mật khẩu: hash, salt, bcrypt, argon2">
      <Box x={LX.U - 62} y={14} w={124} h={50} title="Người dùng" sub="An, Bình, Chi" tone="app" />
      <Box x={LX.A - 62} y={14} w={124} h={50} title="API server" sub={ALGO_LABEL[algo]} tone="kernel" />
      <Box x={LX.D - 62} y={14} w={124} h={50} title="Postgres" sub="bảng users" tone="hw" />
      <Box x={LX.X - 62} y={14} w={124} h={50} title="Kẻ tấn công" sub="có GPU, có thời gian" tone="danger" dim={!s.xOn} dashed />
      {(Object.keys(LX) as Lane[]).map((l) => (
        <line
          key={l}
          x1={LX[l]}
          x2={LX[l]}
          y1={66}
          y2={434}
          style={{ stroke: 'var(--line-2)', strokeDasharray: '4 5', opacity: l === 'X' && !s.xOn ? 0.4 : 1 }}
        />
      ))}
      {vis.map((m, i) => {
        if (m.from === m.to) {
          const right = m.from !== 'X';
          return (
            <Mover key={m.id} x={0} y={TOP + i * ROW}>
              <circle cx={LX[m.from]} cy={6} r={4} className={`tone-${m.tone}`} style={{ fill: 'var(--tone)' }} />
              <text x={LX[m.from] + (right ? 10 : -10)} y={11} textAnchor={right ? 'start' : 'end'} className={`label tone-${m.tone} tone-text`} fontSize={13}>
                {m.text}
              </text>
            </Mover>
          );
        }
        const dir = LX[m.to] > LX[m.from] ? 1 : -1;
        return (
          <Mover key={m.id} x={0} y={TOP + i * ROW}>
            <Wire from={[LX[m.from] + 4 * dir, 0]} to={[LX[m.to] - 4 * dir, 12]} arrow="end" tone={m.tone} label={m.text} active={m.id === last} />
          </Mover>
        );
      })}

      {/* Bảng users */}
      <Html x={598} y={14} w={346} h={118}>
        <div className="minitable tone-hw" style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">bảng users (cái kẻ tấn công sẽ có)</div>
          <table>
            <thead>
              <tr>
                <th style={cell}>user</th>
                <th style={cell}>{algo === 'plain' ? 'password' : 'password_hash'}</th>
                <th style={cell}>bẻ được</th>
              </tr>
            </thead>
            <tbody>
              {s.rows.length === 0 ? (
                <tr>
                  <td colSpan={3} className="minitable-empty">
                    (chưa có ai đăng ký)
                  </td>
                </tr>
              ) : (
                s.rows.map((x) => (
                  <tr key={x.u} className={x.hl ? 'is-hl' : undefined}>
                    <td style={cell}>{NAME[x.u]}</td>
                    <td style={{ ...cell, fontFamily: 'var(--mono)', fontSize: 10.5 }}>{x.shown}</td>
                    <td style={{ ...cell, fontFamily: 'var(--mono)', fontSize: 11, fontWeight: 700, color: `var(--c-${x.crackTone === 'muted' ? 'muted' : x.crackTone})` }}>
                      {x.cracked}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Html>

      {/* Thẻ chi tiết */}
      <Html x={598} y={140} w={346} h={150}>
        {s.card ? (
          <div className={`minitable tone-${s.card.tone}`} style={{ height: '100%', boxSizing: 'border-box' }}>
            <div className="minitable-title">{s.card.title}</div>
            <div style={{ padding: '3px 8px' }}>
              {s.card.lines.map((l, i) => (
                <div key={i} style={{ ...mono11, minHeight: 15, color: l.tone ? `var(--c-${l.tone})` : undefined }}>
                  {l.t}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="minitable tone-muted" style={{ height: '100%', boxSizing: 'border-box' }}>
            <div className="minitable-title">Chuỗi hash</div>
            <div style={{ padding: '6px 8px', color: 'var(--muted)' }}>(chưa có gì để xem)</div>
          </div>
        )}
      </Html>

      {/* Kẻ tấn công: tốc độ đoán */}
      <Html x={598} y={298} w={346} h={234}>
        <div className={`minitable tone-${s.bars ? 'danger' : 'muted'}`} style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">Tốc độ đoán trên 1 GPU (ước lượng, thang log)</div>
          {!s.bars ? (
            <div style={{ padding: '6px 8px', color: 'var(--muted)' }}>(kẻ tấn công chưa có dữ liệu)</div>
          ) : (
            <div style={{ padding: '4px 8px' }}>
              {SPEED.map((sp) => {
                const cur = sp.k === algo;
                const w = sp.v ? Math.max(4, (Math.log10(sp.v) / maxLog) * 130) : 0;
                const tone = sp.v > 1e6 || sp.v === 0 ? 'danger' : 'ok';
                return (
                  <div key={sp.k} style={{ display: 'flex', alignItems: 'center', gap: 6, height: 19, opacity: cur ? 1 : 0.55, fontWeight: cur ? 700 : 400 }}>
                    <span style={{ width: 92, fontSize: 12.5, whiteSpace: 'nowrap' }}>
                      {cur ? '▶ ' : ''}
                      {sp.label}
                    </span>
                    <span style={{ width: 130, height: 10, display: 'inline-block', position: 'relative' }}>
                      <span style={{ position: 'absolute', left: 0, top: 0, height: 10, width: w, borderRadius: 3, background: `var(--c-${tone})` }} />
                    </span>
                    <span style={{ fontFamily: 'var(--mono)', fontSize: 11, whiteSpace: 'nowrap', color: `var(--c-${tone})` }}>{sp.text}</span>
                  </div>
                );
              })}
              <div style={{ borderTop: '1px dashed var(--line-2)', marginTop: 4, paddingTop: 3 }}>
                {s.math.length === 0 ? (
                  <div style={{ ...mono11, color: 'var(--muted)' }}>(chưa bắt đầu đoán)</div>
                ) : (
                  s.math.map((l, i) => (
                    <div key={i} style={{ ...mono11, color: l.tone ? `var(--c-${l.tone})` : undefined }}>
                      {l.t}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </Html>

      {/* Trạng thái */}
      <Html x={14} y={442} w={570} h={90}>
        <div className={`minitable tone-${s.verdict?.tone ?? 'muted'}`} style={{ height: '100%', boxSizing: 'border-box', padding: '5px 10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontFamily: 'var(--mono)', fontSize: 12.5, fontWeight: 700, whiteSpace: 'nowrap' }}>⚙ {ALGO_LABEL[algo]}</span>
            <span style={{ color: 'var(--muted)', whiteSpace: 'nowrap' }}>server băm 1 lần: {SERVER_COST[algo]}</span>
            {s.verdict && <span style={{ marginLeft: 'auto', fontWeight: 700, color: `var(--c-${s.verdict.tone})`, whiteSpace: 'nowrap' }}>{s.verdict.text}</span>}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6, alignItems: 'center' }}>
            <span style={{ color: 'var(--muted)' }}>Kiểm tra:</span>
            {s.checks.length === 0 && <span style={{ color: 'var(--muted)' }}>(không có)</span>}
            {s.checks.map((c, i) => (
              <span
                key={i}
                style={{
                  fontFamily: 'var(--mono)',
                  fontSize: 11.5,
                  padding: '1px 8px',
                  borderRadius: 9,
                  border: `1.5px solid var(--c-${c.ok ? 'ok' : 'danger'})`,
                  color: `var(--c-${c.ok ? 'ok' : 'danger'})`,
                }}
              >
                {c.ok ? '✓' : '✗'} {c.t}
              </span>
            ))}
          </div>
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao lưu mật khẩu là chuyện riêng</h2>
      <p>
        Phần lớn dữ liệu chỉ cần mã hoá khi lưu và kiểm soát quyền truy cập. Mật khẩu thì khác: server <b>không bao giờ cần đọc lại</b> mật
        khẩu, chỉ cần kiểm "chuỗi vừa nhập có đúng không". Vì vậy ta lưu kết quả của một hàm <b>một chiều</b>, và thiết kế sao cho khi bảng bị
        lộ, việc tìm lại mật khẩu tốn kém đến mức không đáng. Mã hoá hai chiều (AES) là sai công cụ: lộ khoá là lộ hết.
      </p>
      <p>
        Mật khẩu cũng là dữ liệu của <b>người dùng ở nơi khác</b>: người ta dùng lại mật khẩu. Lộ mật khẩu trên trang của bạn là mở đường cho
        credential stuffing ở Gmail, ngân hàng của họ.
      </p>

      <h2>Ba ý tưởng chồng lên nhau</h2>
      <ol>
        <li>
          <b>Hàm băm một chiều</b>: lưu <code>H(pw)</code>, không lưu <code>pw</code>. Kiểm bằng cách băm lại và so.
        </li>
        <li>
          <b>Salt</b> ngẫu nhiên riêng từng user (≥ 16 byte), lưu công khai cạnh hash: cùng mật khẩu ra hash khác nhau, nên mọi bảng tính sẵn
          (rainbow table) vô dụng và kẻ tấn công phải đoán từng user.
        </li>
        <li>
          <b>Chậm có chủ đích</b> (key stretching): mỗi lần băm tốn hàng trăm ms và, với argon2id/scrypt, hàng chục MiB RAM. Người dùng thật
          trả chi phí đó một lần mỗi lần đăng nhập; kẻ tấn công trả nó cho từng lần đoán trong hàng tỉ lần.
        </li>
      </ol>

      <h2>So sánh</h2>
      <table>
        <thead>
          <tr>
            <th>Cách lưu</th>
            <th>Bảng tính sẵn</th>
            <th>Tốc độ đoán / GPU (ước lượng)</th>
            <th>Đánh giá</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Nguyên văn / mã hoá 2 chiều</td>
            <td>không cần</td>
            <td>vô hạn</td>
            <td>không bao giờ</td>
          </tr>
          <tr>
            <td>MD5 / SHA-1 không salt</td>
            <td>dùng được</td>
            <td>~10^10–10^11 /s</td>
            <td>không bao giờ</td>
          </tr>
          <tr>
            <td>SHA-256 + salt</td>
            <td>chặn</td>
            <td>~10^10 /s</td>
            <td>không đủ</td>
          </tr>
          <tr>
            <td>PBKDF2-SHA256 (600k vòng)</td>
            <td>chặn</td>
            <td>~10^4 /s</td>
            <td>được, khi cần FIPS</td>
          </tr>
          <tr>
            <td>bcrypt cost 10–12</td>
            <td>chặn</td>
            <td>~10^3–10^4 /s</td>
            <td>tốt, phổ biến</td>
          </tr>
          <tr>
            <td>scrypt / argon2id (memory-hard)</td>
            <td>chặn</td>
            <td>~10^2–10^3 /s</td>
            <td>tốt nhất cho hệ thống mới</td>
          </tr>
        </tbody>
      </table>
      <p className="muted">
        Số liệu là cỡ độ lớn cho một GPU cao cấp, suy từ benchmark hashcat công khai; phụ thuộc mạnh vào đời GPU và tham số. Dùng{' '}
        <code>hashcat -b -m &lt;mode&gt;</code> để đo trên phần cứng thật.
      </p>

      <h2>Tham số khuyến nghị (tham khảo OWASP)</h2>
      <ul>
        <li>
          <b>argon2id</b>: tối thiểu <code>m=19 MiB, t=2, p=1</code>; nếu server dư RAM thì tăng m (vd 64 MiB, t=3) và đo để mỗi lần băm
          khoảng 100–500 ms.
        </li>
        <li>
          <b>bcrypt</b>: cost ≥ 10, phổ biến là 12. Nhiều thư viện chỉ dùng <b>72 byte đầu</b>, có thư viện từ chối đầu vào dài hơn; cách xử lý byte NUL cũng phụ thuộc triển khai. Không âm thầm cắt mật khẩu. Với hệ thống legacy có thể pre-hash bằng HMAC
          + base64 để né.
        </li>
        <li>
          <b>scrypt</b>: N=2^17, r=8, p=1. <b>PBKDF2-HMAC-SHA256</b>: ≥ 600.000 vòng.
        </li>
      </ul>
      <pre>
        <code>{`// Node.js: argon2id với thư viện "argon2"
const hash = await argon2.hash(pw, { type: argon2.argon2id, memoryCost: 65536, timeCost: 3, parallelism: 4 });
const ok   = await argon2.verify(hash, pw);
if (ok && argon2.needsRehash(hash, CURRENT)) { /* băm lại + UPDATE */ }

# Python: argon2-cffi
from argon2 import PasswordHasher
ph = PasswordHasher(time_cost=3, memory_cost=65536, parallelism=4)
h = ph.hash(pw); ph.verify(h, pw); ph.check_needs_rehash(h)

// Go: golang.org/x/crypto/bcrypt
h, _ := bcrypt.GenerateFromPassword([]byte(pw), 12)
err := bcrypt.CompareHashAndPassword(h, []byte(pw))   // nil = đúng`}</code>
      </pre>

      <h2>Luồng đầy đủ</h2>
      <ol>
        <li>Đăng ký: nếu không bắt buộc MFA, dùng tối thiểu 15 ký tự; khi có MFA, tối thiểu 8. Cho phép ít nhất 64 ký tự và đếm ký tự Unicode thay vì byte. Chặn mật khẩu phổ biến/đã lộ, băm, lưu chuỗi tự mô tả.</li>
        <li>Đăng nhập: rate limit; tìm user, nếu không có thì vẫn verify với hash giả; verify thời gian hằng; lỗi chung chung.</li>
        <li>Sau verify thành công: nếu tham số/thuật toán cũ thì băm lại và UPDATE.</li>
        <li>Đổi mật khẩu: yêu cầu mật khẩu cũ (hoặc reauth), băm mới, huỷ các session khác (bài <a href="#/lesson/auth-session-jwt">Session vs JWT</a>).</li>
        <li>Quên mật khẩu: gửi token đặt lại ngẫu nhiên, sống ngắn, dùng một lần, lưu <b>hash</b> của token. Không bao giờ gửi mật khẩu.</li>
      </ol>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Dùng MD5/SHA-1/SHA-256 "cho nhanh", kể cả có salt. Nhanh chính là vấn đề.</li>
        <li>Một salt chung cho cả hệ thống (thực chất là pepper lưu sai chỗ): cùng mật khẩu vẫn ra cùng hash.</li>
        <li>Tự chế: <code>md5(sha1(pw) + "abc")</code> lặp 1.000 lần. Không có ai review, và vẫn nhanh hơn bcrypt cả triệu lần.</li>
        <li>Mã hoá mật khẩu bằng AES "để còn gửi lại cho user khi quên". Nếu trang gửi lại được mật khẩu cũ, họ đang lưu sai.</li>
        <li>Ghi body request /login vào log hoặc APM: mật khẩu nguyên văn nằm trong Elasticsearch.</li>
        <li>Gọi <code>bcrypt.hashSync</code> trong handler Node: chặn event loop 250 ms mỗi lần (bài <a href="#/lesson/event-loop">event loop</a>).</li>
        <li>Không rate limit /login: vừa bị đoán mật khẩu trực tuyến, vừa bị DoS bằng chính hàm băm chậm.</li>
        <li>Giới hạn độ dài tối đa quá thấp (16 ký tự) hoặc cấm ký tự đặc biệt: đẩy người dùng về mật khẩu yếu.</li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Di chuyển thuật toán không downtime</b>: bọc offline <code>argon2id(md5_cũ)</code> cho cả bảng ngay lập tức, rồi rehash lên dạng
          chuẩn ở lần login. Đừng đợi user đăng nhập mới bảo vệ họ. Cột <code>algo</code> hoặc tiền tố chuỗi (<code>$2b$</code>,{' '}
          <code>$argon2id$</code>) cho biết cách kiểm.
        </li>
        <li>
          <b>Năng lực tính toán</b>: login là endpoint đắt nhất. 200 ms CPU × 1.000 login/s = 200 lõi. Lên kế hoạch dung lượng, tách
          service xác thực, và coi đợt đăng nhập dồn (sau sự cố, đầu giờ làm việc) là một kịch bản tải. Argon2id còn tốn RAM: 64 MiB × số lần
          băm đồng thời.
        </li>
        <li>
          <b>Pepper</b> nên là HMAC với khoá trong KMS/HSM, có id phiên bản lưu cạnh hash để xoay được. Hoặc mã hoá chuỗi hash bằng khoá KMS
          (dễ xoay hơn: giải mã rồi mã hoá lại, không cần mật khẩu).
        </li>
        <li>
          <b>Giảm phụ thuộc vào mật khẩu</b>: passkey/WebAuthn, đăng nhập qua OIDC (bài <a href="#/lesson/oauth2-oidc">OAuth2 & OIDC</a>),
          MFA. Mật khẩu tốt nhất là mật khẩu bạn không phải lưu.
        </li>
        <li>
          <b>Phát hiện lộ</b>: theo dõi tỉ lệ đăng nhập sai bất thường theo IP/ASN (credential stuffing), đặt "honeytoken" user giả trong bảng:
          hoạt động bất thường trên tài khoản này là tín hiệu cần điều tra, không tự nó chứng minh DB đã bị lộ.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Salt dùng để làm gì? Có cần giữ bí mật không?</b> Làm cho cùng mật khẩu ra hash khác nhau: chặn bảng tính sẵn, buộc tấn công
          từng user. Không cần bí mật, chỉ cần độc nhất và ngẫu nhiên.
        </li>
        <li>
          <b>Đã có salt sao vẫn cần bcrypt?</b> Salt không làm mỗi lần đoán đắt hơn. Với SHA-256, GPU thử hàng tỉ lần/giây cho mỗi user; bcrypt
          và argon2id làm mỗi lần đoán tốn hàng triệu lần hơn.
        </li>
        <li>
          <b>Argon2id hơn bcrypt ở đâu?</b> Memory-hard: mỗi lần đoán cần nhiều RAM, nên GPU/ASIC không song song hoá rẻ được. Có tham số bộ
          nhớ, thời gian, song song điều chỉnh riêng. Không có giới hạn 72 byte.
        </li>
        <li>
          <b>Tăng cost factor thì làm gì với hash cũ?</b> Kiểm vẫn được (cost nằm trong chuỗi). Sau lần đăng nhập đúng tiếp theo, băm lại với
          cost mới và UPDATE.
        </li>
        <li>
          <b>Pepper khác salt thế nào?</b> Salt riêng từng user, lưu trong DB, công khai. Pepper chung, bí mật, nằm ngoài DB (KMS). Pepper bảo vệ
          khi chỉ DB bị lộ.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# MD5 của "123456": dán chuỗi này lên công cụ tìm kiếm
printf '123456' | md5sum            # e10adc3949ba59abbe56e057f20f883e

# Đo thời gian băm bcrypt trên máy bạn (Python)
python3 -c "import bcrypt,time; t=time.time(); bcrypt.hashpw(b'x', bcrypt.gensalt(12)); print(time.time()-t)"

# Node 24.7+ có API argon2 trong crypto; kiểm phiên bản trước khi chạy
node -e "const c=require('crypto');console.time('a');c.argon2Sync('argon2id',{message:'x',nonce:c.randomBytes(16),parallelism:4,tagLength:32,memory:65536,passes:3});console.timeEnd('a')"

# Tốc độ GPU của bạn với từng loại hash
hashcat -b -m 0      # MD5
hashcat -b -m 3200   # bcrypt

-- Kiểm tra DB đang có những định dạng nào
SELECT left(password_hash, 7) AS kind, count(*) FROM users GROUP BY 1;`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/auth-session-jwt">Session vs JWT</a>, <a href="#/lesson/web-security">Bảo mật web</a>,{' '}
        <a href="#/lesson/rate-limiting">Rate limiting</a>, <a href="#/lesson/oauth2-oidc">OAuth2 & OIDC</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'password-hashing',
  section: 'api',
  order: 711,
  level: 'Junior',
  title: 'Lưu mật khẩu: hash, salt, bcrypt & argon2',
  short: 'Lưu mật khẩu',
  summary: 'Vì sao không lưu mật khẩu dạng rõ hay MD5, salt chống rainbow table, và hàm băm chậm có chủ đích.',
  code: [
    { name: 'auth', lang: 'go', source: '', variants: AUTH, caption: 'Cách đúng: argon2id/bcrypt, pepper, rehash khi login' },
    { name: 'legacy', lang: 'go', source: '', variants: LEGACY, caption: 'Những cách sai: nguyên văn, MD5, SHA-256 + salt' },
    { name: 'crack.sh', lang: 'shell', source: CRACK_SH, caption: 'Kẻ tấn công làm gì với bản dump' },
  ],
  inputs: [
    {
      key: 'algo',
      label: 'Cách lưu mật khẩu',
      type: 'select',
      options: [
        { value: 'plain', label: 'Nguyên văn (plaintext)' },
        { value: 'md5', label: 'MD5 không salt' },
        { value: 'sha256', label: 'SHA-256 + salt riêng' },
        { value: 'bcrypt', label: 'bcrypt cost 12' },
        { value: 'argon2id', label: 'argon2id 64 MiB' },
      ],
      hint: 'Tốc độ bẻ là ước lượng cỡ độ lớn cho 1 GPU',
    },
  ],
  defaults: { algo: 'bcrypt' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Request của người dùng' },
    { tone: 'hw', label: 'Postgres / bảng users' },
    { tone: 'kernel', label: 'Giá trị hash' },
    { tone: 'dns', label: 'Salt, tham số, pepper' },
    { tone: 'ok', label: 'An toàn / hàm băm chậm' },
    { tone: 'danger', label: 'Kẻ tấn công / mật khẩu bị lộ' },
  ],
};

export default lesson;
