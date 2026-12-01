import type { CSSProperties, ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Mover, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Mode = 'naive' | 'safe';
type Attack = 'dbleak' | 'enum' | 'host' | 'reuse';
type Lane = 'U' | 'A' | 'D' | 'X';
type CK = 'limit' | 'same' | 'rand' | 'hash' | 'ttl' | 'base' | 'ref' | 'once' | 'revoke' | 'notify';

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
  user: string;
  tok: string;
  exp: string;
  used: string;
  hl?: boolean;
  bad?: boolean;
}
interface S {
  msgs: Msg[];
  rows: Row[];
  card: { title: string; tone: Tone; lines: Line[] } | null;
  checks: Partial<Record<CK, boolean>>;
  verdict: { text: string; tone: Tone } | null;
  gain: { text: string; tone: Tone } | null;
  xOn: boolean;
}

const CHECKS: { k: CK; t: string }[] = [
  { k: 'limit', t: 'Giới hạn tần suất (email + IP)' },
  { k: 'same', t: 'Phản hồi giống hệt, cả thời gian' },
  { k: 'rand', t: 'Token 32 byte từ CSPRNG' },
  { k: 'hash', t: 'DB chỉ lưu sha256(token)' },
  { k: 'ttl', t: 'Hết hạn sau 30 phút' },
  { k: 'base', t: 'Link dựng từ BASE_URL' },
  { k: 'ref', t: 'Referrer-Policy: no-referrer' },
  { k: 'once', t: 'Dùng một lần, nguyên tử' },
  { k: 'revoke', t: 'Huỷ mọi phiên và link khác' },
  { k: 'notify', t: 'Email báo "mật khẩu vừa đổi"' },
];

const MODES: Mode[] = ['naive', 'safe'];
const ATTACKS: Attack[] = ['dbleak', 'enum', 'host', 'reuse'];
const MODE_LABEL: Record<Mode, string> = { naive: 'cách ngây thơ', safe: 'cách an toàn' };
const ATTACK_LABEL: Record<Attack, string> = {
  dbleak: 'lộ bảng DB',
  enum: 'dò email tồn tại',
  host: 'giả Host header',
  reuse: 'dùng lại link cũ',
};
const X_SUB: Record<Attack, string> = {
  dbleak: 'đọc được DB (SQLi)',
  enum: 'có 1 triệu email',
  host: 'gửi request tuỳ ý',
  reuse: 'nhặt được link cũ',
};

/* Giá trị THẬT (node:crypto). 10:00:00 ngày 30/11/2026 (+07) = 1796007600. */
const T0 = 1796007600;
const NAIVE_TOK = '400a255965cf6c4f606cf5b99c83fe06'; // md5('lan@shop.vn' + 1796007600)
const NAIVE_TOK_B = '4c77747da7eb102a4999ee9f17fec43e'; // md5('binh@shop.vn' + 1796009400)
const TOK = '6StTkPP4DY_i39U6JumZmfM_6lzHJIgfgI4N0_T5Fa8';
const TOK_H = '4f74b43cee6e41c5c8df11b4646dbd42f0e48fd80c7ccf854b540502cdf0e227';
const TOK_B_H = '28ba11680655ace83ea7257ca1050851ef500490251bf0a11564d2c179d9141f';
const cut = (h: string, n = 8) => h.slice(0, n) + '…';

/* ---------------- Code ---------------- */

const FORGOT: CodeFile['variants'] = {
  go: {
    file: 'forgot.go',
    source: `// forgot.go: POST /password/forgot — trả lời giống nhau cho mọi email, việc thật làm ở job nền
func forgot(w http.ResponseWriter, r *http.Request) { «forgot»
	email := strings.ToLower(strings.TrimSpace(r.FormValue("email"))) «forgot»
	ipOK := limiter.Allow(r.Context(), "fp:ip:"+clientIP(r), 20, time.Hour)  // ≤ 20 lần/giờ mỗi IP «limit»
	emailOK := limiter.Allow(r.Context(), "fp:email:"+email, 3, time.Hour) // ≤ 3 mail/giờ mỗi email «limit»
	if ipOK && emailOK { «enqueue»
		jobs.Enqueue(r.Context(), "send_password_reset", email) // INSERT vào bảng jobs, ~2 ms «enqueue»
	}
	w.WriteHeader(http.StatusAccepted) // 202 cho MỌI trường hợp, kể cả khi bị limit «respond»
	io.WriteString(w, \`{"message":"Nếu email có tài khoản, bạn sẽ nhận được link đặt lại."}\`) «respond»
}

func sendPasswordReset(ctx context.Context, email string) error { // worker chạy job «job»
	u, err := users.ByEmail(ctx, email) «lookup»
	if errors.Is(err, pgx.ErrNoRows) { return nil } // không có tài khoản: im lặng «lookup»
	raw := make([]byte, 32); rand.Read(raw) // 256 bit từ crypto/rand «token»
	token := base64.RawURLEncoding.EncodeToString(raw) // 43 ký tự, chỉ nằm trong email «token»
	sum := sha256.Sum256([]byte(token)) // DB chỉ giữ hash «store»
	_, err = db.Exec(ctx, \`INSERT INTO password_resets (token_hash, user_id, expires_at) «store»
		VALUES ($1, $2, now() + interval '30 minutes')\`, sum[:], u.ID) «store»
	if err != nil { return err }
	link := cfg.BaseURL + "/reset?token=" + token // BASE_URL cấu hình, KHÔNG lấy từ Host «link»
	return mailer.Send(ctx, u.Email, "Đặt lại mật khẩu", resetTemplate(link)) «send»
}
`,
  },
  node: {
    file: 'forgot.ts',
    source: `// forgot.ts: POST /password/forgot — trả lời giống nhau cho mọi email, việc thật làm ở job nền
import { createHash, randomBytes } from "node:crypto";

app.post("/password/forgot", async (req, res) => { «forgot»
  const email = String(req.body.email ?? "").trim().toLowerCase(); «forgot»
  const ipOk = await limiter.allow(\`fp:ip:\${req.ip}\`, 20, 3600);     // ≤ 20 lần/giờ mỗi IP «limit»
  const emailOk = await limiter.allow(\`fp:email:\${email}\`, 3, 3600); // ≤ 3 mail/giờ mỗi email «limit»
  if (ipOk && emailOk) await jobs.enqueue("send_password_reset", { email }); // INSERT vào bảng jobs, ~2 ms «enqueue»
  res.status(202).json({ message: "Nếu email có tài khoản, bạn sẽ nhận được link đặt lại." }); // MỌI trường hợp «respond»
});

jobs.handle("send_password_reset", async ({ email }) => { // worker «job»
  const user = await users.byEmail(email); «lookup»
  if (!user) return; // không có tài khoản: im lặng «lookup»
  const token = randomBytes(32).toString("base64url"); // 256 bit, chỉ nằm trong email «token»
  const tokenHash = createHash("sha256").update(token).digest(); // DB chỉ giữ hash «store»
  await db.query( «store»
    "INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '30 minutes')", «store»
    [tokenHash, user.id]); «store»
  const link = \`\${process.env.BASE_URL}/reset?token=\${token}\`; // KHÔNG dùng req.headers.host «link»
  await mailer.send(user.email, "Đặt lại mật khẩu", resetTemplate(link)); «send»
});
`,
  },
  java: {
    file: 'ForgotController.java',
    source: `// ForgotController.java: POST /password/forgot — trả lời giống nhau cho mọi email, việc thật làm ở job nền
@RestController
class ForgotController {
  @PostMapping("/password/forgot")
  ResponseEntity<?> forgot(@RequestBody ForgotReq req, HttpServletRequest http) { «forgot»
    String email = req.email().trim().toLowerCase(Locale.ROOT); «forgot»
    boolean ipOk = limiter.allow("fp:ip:" + http.getRemoteAddr(), 20, Duration.ofHours(1)); // ≤ 20 lần/giờ mỗi IP «limit»
    boolean emailOk = limiter.allow("fp:email:" + email, 3, Duration.ofHours(1));         // ≤ 3 mail/giờ mỗi email «limit»
    if (ipOk && emailOk) jobs.enqueue("send_password_reset", email); // INSERT vào bảng jobs, ~2 ms «enqueue»
    return ResponseEntity.accepted().body(Map.of("message", "Nếu email có tài khoản, bạn sẽ nhận được link đặt lại.")); «respond»
  }

  @JobHandler("send_password_reset") // worker «job»
  void sendReset(String email) throws GeneralSecurityException {
    Optional<User> user = users.findByEmail(email); «lookup»
    if (user.isEmpty()) return; // không có tài khoản: im lặng «lookup»
    byte[] raw = new byte[32]; rng.nextBytes(raw); // SecureRandom, 256 bit «token»
    String token = Base64.getUrlEncoder().withoutPadding().encodeToString(raw); «token»
    byte[] hash = MessageDigest.getInstance("SHA-256").digest(token.getBytes(US_ASCII)); // DB chỉ giữ hash «store»
    jdbc.update("INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, now() + interval '30 minutes')", «store»
        hash, user.get().id()); «store»
    String link = props.baseUrl() + "/reset?token=" + token; // KHÔNG dùng request.getServerName() «link»
    mailer.send(user.get().email(), "Đặt lại mật khẩu", resetTemplate(link)); «send»
  }
}
`,
  },
  csharp: {
    file: 'Forgot.cs',
    source: `// Forgot.cs: POST /password/forgot — trả lời giống nhau cho mọi email, việc thật làm ở job nền
app.MapPost("/password/forgot", async (ForgotReq req, HttpContext http, IJobQueue jobs) => { «forgot»
    var email = req.Email.Trim().ToLowerInvariant(); «forgot»
    var ipOk = await limiter.AllowAsync($"fp:ip:{http.Connection.RemoteIpAddress}", 20, TimeSpan.FromHours(1)); // ≤ 20 lần/giờ mỗi IP «limit»
    var emailOk = await limiter.AllowAsync($"fp:email:{email}", 3, TimeSpan.FromHours(1));                   // ≤ 3 mail/giờ mỗi email «limit»
    if (ipOk && emailOk) await jobs.EnqueueAsync("send_password_reset", email); // INSERT vào bảng jobs, ~2 ms «enqueue»
    return Results.Accepted(value: new { message = "Nếu email có tài khoản, bạn sẽ nhận được link đặt lại." }); // MỌI trường hợp «respond»
});

async Task SendPasswordReset(string email, NpgsqlConnection db) { // worker «job»
    var user = await db.QuerySingleOrDefaultAsync<User>("SELECT * FROM users WHERE email = @email", new { email }); «lookup»
    if (user is null) return; // không có tài khoản: im lặng «lookup»
    var token = Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(32)); // 256 bit, chỉ nằm trong email «token»
    var hash = SHA256.HashData(Encoding.ASCII.GetBytes(token)); // DB chỉ giữ hash «store»
    await db.ExecuteAsync("INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (@hash, @Id, now() + interval '30 minutes')", «store»
        new { hash, user.Id }); «store»
    var link = $"{config["BaseUrl"]}/reset?token={token}"; // KHÔNG dùng Request.Host «link»
    await mailer.SendAsync(user.Email, "Đặt lại mật khẩu", ResetTemplate(link)); «send»
}
`,
  },
  rust: {
    file: 'forgot.rs',
    source: `// forgot.rs: POST /password/forgot — trả lời giống nhau cho mọi email, việc thật làm ở job nền
async fn forgot(State(app): State<App>, ClientIp(ip): ClientIp, Json(req): Json<ForgotReq>) -> impl IntoResponse { «forgot»
    let email = req.email.trim().to_lowercase(); «forgot»
    let ip_ok = app.limiter.allow(&format!("fp:ip:{ip}"), 20, Duration::from_secs(3600)).await; // ≤ 20 lần/giờ mỗi IP «limit»
    let email_ok = app.limiter.allow(&format!("fp:email:{email}"), 3, Duration::from_secs(3600)).await; // ≤ 3 mail/giờ «limit»
    if ip_ok && email_ok { app.jobs.enqueue("send_password_reset", &email).await.ok(); } // INSERT vào bảng jobs «enqueue»
    (StatusCode::ACCEPTED, Json(json!({ "message": "Nếu email có tài khoản, bạn sẽ nhận được link đặt lại." }))) «respond»
}

async fn send_password_reset(app: &App, email: &str) -> anyhow::Result<()> { // worker «job»
    let Some(user) = users::by_email(&app.db, email).await? else { return Ok(()) }; // không có tài khoản: im lặng «lookup»
    let mut raw = [0u8; 32]; OsRng.fill_bytes(&mut raw); // 256 bit từ CSPRNG «token»
    let token = URL_SAFE_NO_PAD.encode(raw); // 43 ký tự, chỉ nằm trong email «token»
    let hash = Sha256::digest(token.as_bytes()); // DB chỉ giữ hash «store»
    sqlx::query("INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '30 minutes')") «store»
        .bind(hash.as_slice()).bind(user.id).execute(&app.db).await?; «store»
    let link = format!("{}/reset?token={token}", app.cfg.base_url); // KHÔNG dùng header Host «link»
    app.mailer.send(&user.email, "Đặt lại mật khẩu", &reset_template(&link)).await «send»
}
`,
  },
};

const RESET: CodeFile['variants'] = {
  go: {
    file: 'reset.go',
    source: `// reset.go: trang đặt lại + POST /password/reset — token dùng một lần, nguyên tử
func resetPage(w http.ResponseWriter, r *http.Request) { // GET /reset?token=… «page»
	w.Header().Set("Referrer-Policy", "no-referrer") // token không lọt sang site khác qua Referer «referrer»
	w.Header().Set("Cache-Control", "no-store") «referrer»
	renderResetForm(w, r.URL.Query().Get("token")) // trang tối giản, không nhúng script bên thứ ba «page»
}

func resetPassword(w http.ResponseWriter, r *http.Request) { «resetH»
	ctx := r.Context(); sum := sha256.Sum256([]byte(r.FormValue("token"))) «resetH»
	tx, _ := db.Begin(ctx); defer tx.Rollback(ctx)
	var uid int64
	err := tx.QueryRow(ctx, \`UPDATE password_resets SET used_at = now() «consume»
		WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id\`, sum[:]).Scan(&uid) «consume»
	if err != nil { http.Error(w, "invalid_or_expired_token", 400); return } // sai, hết hạn, đã dùng: cùng một lỗi «expired»
	hash, _ := argon2id.CreateHash(r.FormValue("password"), argonParams) «newpw»
	tx.Exec(ctx, "UPDATE users SET password_hash = $1 WHERE id = $2", hash, uid) «newpw»
	tx.Exec(ctx, "DELETE FROM sessions WHERE user_id = $1", uid) // đăng xuất mọi thiết bị «revoke»
	tx.Exec(ctx, "UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", uid) «revoke»
	tx.Exec(ctx, "UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL", uid) // huỷ link khác «revoke»
	jobs.EnqueueTx(ctx, tx, "notify_password_changed", uid) // email "mật khẩu vừa đổi", cùng transaction «notify»
	if err := tx.Commit(ctx); err != nil { http.Error(w, "internal", 500); return }
	w.WriteHeader(http.StatusNoContent)
}
`,
  },
  node: {
    file: 'reset.ts',
    source: `// reset.ts: trang đặt lại + POST /password/reset — token dùng một lần, nguyên tử
app.get("/reset", (req, res) => { «page»
  res.set("Referrer-Policy", "no-referrer"); // token không lọt sang site khác qua Referer «referrer»
  res.set("Cache-Control", "no-store"); «referrer»
  res.render("reset-form", { token: req.query.token }); // trang tối giản, không nhúng script bên thứ ba «page»
});

app.post("/password/reset", async (req, res) => { «resetH»
  const tokenHash = createHash("sha256").update(String(req.body.token)).digest(); «resetH»
  const ok = await db.tx(async (tx) => {
    const { rows } = await tx.query( «consume»
      "UPDATE password_resets SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id", [tokenHash]); «consume»
    if (rows.length === 0) return false; // sai, hết hạn, đã dùng: cùng một kết quả «expired»
    const uid = rows[0].user_id;
    await tx.query("UPDATE users SET password_hash = $1 WHERE id = $2", [await argon2.hash(req.body.password, ARGON), uid]); «newpw»
    await tx.query("DELETE FROM sessions WHERE user_id = $1", [uid]); // đăng xuất mọi thiết bị «revoke»
    await tx.query("UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [uid]); «revoke»
    await tx.query("UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL", [uid]); // huỷ link khác «revoke»
    await jobs.enqueue("notify_password_changed", { uid }, { tx }); // email "mật khẩu vừa đổi", cùng transaction «notify»
    return true;
  });
  ok ? res.status(204).end() : res.status(400).json({ error: "invalid_or_expired_token" }); «expired»
});
`,
  },
  java: {
    file: 'ResetController.java',
    source: `// ResetController.java: trang đặt lại + POST /password/reset — token dùng một lần, nguyên tử
@Controller
class ResetController {
  @GetMapping("/reset")
  String page(@RequestParam String token, Model m, HttpServletResponse res) { «page»
    res.setHeader("Referrer-Policy", "no-referrer"); // token không lọt sang site khác qua Referer «referrer»
    res.setHeader("Cache-Control", "no-store"); «referrer»
    m.addAttribute("token", token); return "reset-form"; // không nhúng script bên thứ ba «page»
  }

  @PostMapping("/password/reset") @Transactional
  ResponseEntity<?> reset(@RequestBody ResetReq req) throws GeneralSecurityException { «resetH»
    byte[] th = MessageDigest.getInstance("SHA-256").digest(req.token().getBytes(US_ASCII)); «resetH»
    List<Long> ids = jdbc.queryForList( «consume»
        "UPDATE password_resets SET used_at = now() WHERE token_hash = ? AND used_at IS NULL AND expires_at > now() RETURNING user_id", Long.class, th); «consume»
    if (ids.isEmpty()) return ResponseEntity.badRequest().body(Map.of("error", "invalid_or_expired_token")); // cùng một lỗi «expired»
    long uid = ids.get(0);
    jdbc.update("UPDATE users SET password_hash = ? WHERE id = ?", argon.encode(req.password()), uid); «newpw»
    jdbc.update("DELETE FROM sessions WHERE user_id = ?", uid); // đăng xuất mọi thiết bị «revoke»
    jdbc.update("UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = ? AND revoked_at IS NULL", uid); «revoke»
    jdbc.update("UPDATE password_resets SET used_at = now() WHERE user_id = ? AND used_at IS NULL", uid); // huỷ link khác «revoke»
    jobs.enqueue("notify_password_changed", uid); // cùng transaction: email "mật khẩu vừa đổi" «notify»
    return ResponseEntity.noContent().build();
  }
}
`,
  },
  csharp: {
    file: 'Reset.cs',
    source: `// Reset.cs: trang đặt lại + POST /password/reset — token dùng một lần, nguyên tử
app.MapGet("/reset", (string token, HttpContext http) => { «page»
    http.Response.Headers["Referrer-Policy"] = "no-referrer"; // token không lọt sang site khác qua Referer «referrer»
    http.Response.Headers.CacheControl = "no-store"; «referrer»
    return Results.Content(ResetForm(token), "text/html"); // không nhúng script bên thứ ba «page»
});

app.MapPost("/password/reset", async (ResetReq req, NpgsqlConnection db, IJobQueue jobs) => { «resetH»
    var th = SHA256.HashData(Encoding.ASCII.GetBytes(req.Token)); «resetH»
    await using var tx = await db.BeginTransactionAsync();
    var uid = await db.QuerySingleOrDefaultAsync<long?>( «consume»
        "UPDATE password_resets SET used_at = now() WHERE token_hash = @th AND used_at IS NULL AND expires_at > now() RETURNING user_id", new { th }, tx); «consume»
    if (uid is null) return Results.BadRequest(new { error = "invalid_or_expired_token" }); // cùng một lỗi «expired»
    await db.ExecuteAsync("UPDATE users SET password_hash = @h WHERE id = @uid", new { h = HashArgon2id(req.Password), uid }, tx); «newpw»
    await db.ExecuteAsync("DELETE FROM sessions WHERE user_id = @uid", new { uid }, tx); // đăng xuất mọi thiết bị «revoke»
    await db.ExecuteAsync("UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = @uid AND revoked_at IS NULL", new { uid }, tx); «revoke»
    await db.ExecuteAsync("UPDATE password_resets SET used_at = now() WHERE user_id = @uid AND used_at IS NULL", new { uid }, tx); // huỷ link khác «revoke»
    await jobs.EnqueueAsync("notify_password_changed", uid, tx); // email "mật khẩu vừa đổi", cùng transaction «notify»
    await tx.CommitAsync();
    return Results.NoContent();
});
`,
  },
  rust: {
    file: 'reset.rs',
    source: `// reset.rs: trang đặt lại + POST /password/reset — token dùng một lần, nguyên tử
async fn reset_page(Query(q): Query<TokenQuery>) -> impl IntoResponse { «page»
    ([(header::REFERRER_POLICY, "no-referrer"), // token không lọt sang site khác qua Referer «referrer»
      (header::CACHE_CONTROL, "no-store")], «referrer»
     Html(reset_form(&q.token))) // không nhúng script bên thứ ba «page»
}

async fn reset_password(State(app): State<App>, Json(req): Json<ResetReq>) -> Result<StatusCode, ApiError> { «resetH»
    let th = Sha256::digest(req.token.as_bytes()); «resetH»
    let mut tx = app.db.begin().await?;
    let uid: Option<i64> = sqlx::query_scalar( «consume»
        "UPDATE password_resets SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id") «consume»
        .bind(th.as_slice()).fetch_optional(&mut *tx).await?; «consume»
    let Some(uid) = uid else { return Err(ApiError::BadRequest("invalid_or_expired_token")) }; // cùng một lỗi «expired»
    sqlx::query("UPDATE users SET password_hash = $1 WHERE id = $2").bind(hash_argon2id(&req.password)?).bind(uid).execute(&mut *tx).await?; «newpw»
    sqlx::query("DELETE FROM sessions WHERE user_id = $1").bind(uid).execute(&mut *tx).await?; // đăng xuất mọi thiết bị «revoke»
    sqlx::query("UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL").bind(uid).execute(&mut *tx).await?; «revoke»
    sqlx::query("UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL").bind(uid).execute(&mut *tx).await?; // huỷ link khác «revoke»
    app.jobs.enqueue_tx(&mut tx, "notify_password_changed", uid).await?; // email "mật khẩu vừa đổi", cùng transaction «notify»
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
`,
  },
};

const NAIVE: CodeFile['variants'] = {
  go: {
    file: 'naive.go',
    source: `// naive.go: quên mật khẩu kiểu "chạy được là được" (ĐỪNG làm theo)
func forgotNaive(w http.ResponseWriter, r *http.Request) {
	u, err := users.ByEmail(r.Context(), r.FormValue("email")) «nLookup»
	if err != nil { http.Error(w, "Email không tồn tại", 404); return } // lộ email nào có tài khoản «nLookup»
	token := fmt.Sprintf("%x", md5.Sum([]byte(u.Email+strconv.FormatInt(time.Now().Unix(), 10)))) // đoán được «nToken»
	db.Exec(r.Context(), "INSERT INTO password_resets (token, user_id) VALUES ($1, $2)", token, u.ID) // nguyên văn, không hạn «nStore»
	link := "https://" + r.Host + "/reset?token=" + token // Host do client gửi lên «nLink»
	mailer.Send(r.Context(), u.Email, "Đặt lại mật khẩu", link) // SMTP ngay trong request: ~800 ms «nSend»
	io.WriteString(w, \`{"message":"Đã gửi email đặt lại mật khẩu"}\`) «nRespond»
}

func resetPageNaive(w http.ResponseWriter, r *http.Request) { // trang có script analytics, không Referrer-Policy «nPage»
	renderResetForm(w, r.URL.Query().Get("token")) «nPage»
}

func resetNaive(w http.ResponseWriter, r *http.Request) {
	var uid int64
	err := db.QueryRow(r.Context(), "SELECT user_id FROM password_resets WHERE token = $1", r.FormValue("token")).Scan(&uid) // không hạn, không "đã dùng" «nConsume»
	if err != nil { http.Error(w, "invalid token", 400); return } «nConsume»
	hash, _ := argon2id.CreateHash(r.FormValue("password"), argonParams) «nUpdate»
	db.Exec(r.Context(), "UPDATE users SET password_hash = $1 WHERE id = $2", hash, uid) // phiên cũ vẫn sống «nUpdate»
	w.WriteHeader(http.StatusNoContent)
}
`,
  },
  node: {
    file: 'naive.ts',
    source: `// naive.ts: quên mật khẩu kiểu "chạy được là được" (ĐỪNG làm theo)
app.post("/password/forgot", async (req, res) => {
  const user = await users.byEmail(req.body.email); «nLookup»
  if (!user) return res.status(404).json({ error: "Email không tồn tại" }); // lộ email nào có tài khoản «nLookup»
  const token = createHash("md5").update(user.email + Math.floor(Date.now() / 1000)).digest("hex"); // đoán được «nToken»
  await db.query("INSERT INTO password_resets (token, user_id) VALUES ($1, $2)", [token, user.id]); // nguyên văn, không hạn «nStore»
  const link = \`https://\${req.headers.host}/reset?token=\${token}\`; // Host do client gửi lên «nLink»
  await mailer.send(user.email, "Đặt lại mật khẩu", link); // SMTP ngay trong request: ~800 ms «nSend»
  res.json({ message: "Đã gửi email đặt lại mật khẩu" }); «nRespond»
});

app.get("/reset", (req, res) => «nPage»
  res.render("reset-form", { token: req.query.token })); // trang có script analytics, không Referrer-Policy «nPage»

app.post("/password/reset", async (req, res) => {
  const { rows } = await db.query("SELECT user_id FROM password_resets WHERE token = $1", [req.body.token]); // không hạn, không "đã dùng" «nConsume»
  if (rows.length === 0) return res.status(400).json({ error: "invalid token" }); «nConsume»
  const hash = await argon2.hash(req.body.password); «nUpdate»
  await db.query("UPDATE users SET password_hash = $1 WHERE id = $2", [hash, rows[0].user_id]); // phiên cũ vẫn sống «nUpdate»
  res.status(204).end();
});
`,
  },
  java: {
    file: 'NaiveResetController.java',
    source: `// NaiveResetController.java: quên mật khẩu kiểu "chạy được là được" (ĐỪNG làm theo)
@PostMapping("/password/forgot")
ResponseEntity<?> forgot(@RequestBody ForgotReq req, HttpServletRequest http) {
  User u = users.findByEmail(req.email()).orElse(null); «nLookup»
  if (u == null) return ResponseEntity.status(404).body(Map.of("error", "Email không tồn tại")); // lộ email nào có tài khoản «nLookup»
  String token = DigestUtils.md5Hex(u.email() + Instant.now().getEpochSecond()); // đoán được «nToken»
  jdbc.update("INSERT INTO password_resets (token, user_id) VALUES (?, ?)", token, u.id()); // nguyên văn, không hạn «nStore»
  String link = "https://" + http.getHeader("Host") + "/reset?token=" + token; // Host do client gửi lên «nLink»
  mailer.send(u.email(), "Đặt lại mật khẩu", link); // SMTP ngay trong request: ~800 ms «nSend»
  return ResponseEntity.ok(Map.of("message", "Đã gửi email đặt lại mật khẩu")); «nRespond»
}

@GetMapping("/reset") // trang có script analytics, không Referrer-Policy «nPage»
String page(@RequestParam String token, Model m) { m.addAttribute("token", token); return "reset-form"; } «nPage»

@PostMapping("/password/reset")
ResponseEntity<?> reset(@RequestBody ResetReq req) {
  List<Long> ids = jdbc.queryForList("SELECT user_id FROM password_resets WHERE token = ?", Long.class, req.token()); // không hạn, không "đã dùng" «nConsume»
  if (ids.isEmpty()) return ResponseEntity.badRequest().body(Map.of("error", "invalid token")); «nConsume»
  jdbc.update("UPDATE users SET password_hash = ? WHERE id = ?", argon.encode(req.password()), ids.get(0)); // phiên cũ vẫn sống «nUpdate»
  return ResponseEntity.noContent().build();
}
`,
  },
  csharp: {
    file: 'NaiveReset.cs',
    source: `// NaiveReset.cs: quên mật khẩu kiểu "chạy được là được" (ĐỪNG làm theo)
app.MapPost("/password/forgot", async (ForgotReq req, HttpContext http, NpgsqlConnection db) => {
    var u = await db.QuerySingleOrDefaultAsync<User>("SELECT * FROM users WHERE email = @Email", req); «nLookup»
    if (u is null) return Results.NotFound(new { error = "Email không tồn tại" }); // lộ email nào có tài khoản «nLookup»
    var token = Convert.ToHexStringLower(MD5.HashData(Encoding.UTF8.GetBytes(u.Email + DateTimeOffset.UtcNow.ToUnixTimeSeconds()))); // đoán được «nToken»
    await db.ExecuteAsync("INSERT INTO password_resets (token, user_id) VALUES (@token, @Id)", new { token, u.Id }); // nguyên văn, không hạn «nStore»
    var link = $"https://{http.Request.Host}/reset?token={token}"; // Host do client gửi lên «nLink»
    await mailer.SendAsync(u.Email, "Đặt lại mật khẩu", link); // SMTP ngay trong request: ~800 ms «nSend»
    return Results.Ok(new { message = "Đã gửi email đặt lại mật khẩu" }); «nRespond»
});

app.MapGet("/reset", (string token) => «nPage»
    Results.Content(ResetForm(token), "text/html")); // trang có script analytics, không Referrer-Policy «nPage»

app.MapPost("/password/reset", async (ResetReq req, NpgsqlConnection db) => {
    var uid = await db.QuerySingleOrDefaultAsync<long?>("SELECT user_id FROM password_resets WHERE token = @Token", req); // không hạn, không "đã dùng" «nConsume»
    if (uid is null) return Results.BadRequest(new { error = "invalid token" }); «nConsume»
    await db.ExecuteAsync("UPDATE users SET password_hash = @h WHERE id = @uid", new { h = HashArgon2id(req.Password), uid }); // phiên cũ vẫn sống «nUpdate»
    return Results.NoContent();
});
`,
  },
  rust: {
    file: 'naive.rs',
    source: `// naive.rs: quên mật khẩu kiểu "chạy được là được" (ĐỪNG làm theo)
async fn forgot_naive(State(app): State<App>, headers: HeaderMap, Json(req): Json<ForgotReq>) -> Response {
    let Some(u) = users::by_email(&app.db, &req.email).await.unwrap() else { «nLookup»
        return (StatusCode::NOT_FOUND, "Email không tồn tại").into_response() }; // lộ email nào có tài khoản «nLookup»
    let token = format!("{:x}", md5::compute(format!("{}{}", u.email, now_unix()))); // đoán được «nToken»
    sqlx::query("INSERT INTO password_resets (token, user_id) VALUES ($1, $2)").bind(&token).bind(u.id).execute(&app.db).await.unwrap(); // không hạn «nStore»
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or_default(); // Host do client gửi lên «nLink»
    app.mailer.send(&u.email, "Đặt lại mật khẩu", &format!("https://{host}/reset?token={token}")).await.unwrap(); // SMTP ~800 ms «nLink,nSend»
    Json(json!({ "message": "Đã gửi email đặt lại mật khẩu" })).into_response() «nRespond»
}

async fn reset_page_naive(Query(q): Query<TokenQuery>) -> Html<String> { // có script analytics, không Referrer-Policy «nPage»
    Html(reset_form(&q.token)) «nPage»
}

async fn reset_naive(State(app): State<App>, Json(req): Json<ResetReq>) -> StatusCode {
    let uid: Option<i64> = sqlx::query_scalar("SELECT user_id FROM password_resets WHERE token = $1") // không hạn, không "đã dùng" «nConsume»
        .bind(&req.token).fetch_optional(&app.db).await.unwrap(); «nConsume»
    let Some(uid) = uid else { return StatusCode::BAD_REQUEST };
    sqlx::query("UPDATE users SET password_hash = $1 WHERE id = $2").bind(hash_argon2id(&req.password)).bind(uid).execute(&app.db).await.unwrap(); // phiên cũ vẫn sống «nUpdate»
    StatusCode::NO_CONTENT
}
`,
  },
};

const SCHEMA = `-- schema.sql: bảng token đặt lại mật khẩu (PostgreSQL)
CREATE TABLE password_resets (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     bigint      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  bytea       NOT NULL UNIQUE,   -- sha256(token); token thật chỉ nằm trong email
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,          -- now() + 30 phút
  used_at     timestamptz                    -- NULL = chưa dùng
);
CREATE INDEX ON password_resets (user_id) WHERE used_at IS NULL;

-- Dùng token: MỘT câu lệnh. Hai request song song cùng token: dòng bị khoá,
-- bên thứ hai chờ rồi kiểm lại WHERE, thấy used_at đã có → 0 dòng.
UPDATE password_resets SET used_at = now()
 WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()
RETURNING user_id;

-- Dọn rác định kỳ (cron/job)
DELETE FROM password_resets WHERE expires_at < now() - interval '7 days';

-- ❌ Bản ngây thơ: token nguyên văn, không hạn, không dấu "đã dùng"
-- CREATE TABLE password_resets (token text PRIMARY KEY, user_id bigint);
`;

const SRC: Record<string, string> = { 'schema.sql': SCHEMA };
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

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const mode: Mode = MODES.includes(inputs.mode as Mode) ? (inputs.mode as Mode) : 'safe';
  const attack: Attack = ATTACKS.includes(inputs.attack as Attack) ? (inputs.attack as Attack) : 'dbleak';
  const SAFE = mode === 'safe';
  const r = recorder<S>({ msgs: [], rows: [], card: null, checks: {}, verdict: null, gain: null, xOn: false });
  let mid = 0;
  const send = (s: S, from: Lane, to: Lane, text: string, tone: Tone) => {
    s.msgs.push({ id: `m${mid++}`, from, to, text, tone });
    if (from === 'X' || to === 'X') s.xOn = true;
  };
  const ck = (s: S, k: CK) => (s.checks[k] = SAFE);
  const lanRow = (s: S) => s.rows.find((x) => x.user === 'lan');
  let outcome: { text: string; tone: Tone } = { text: '', tone: 'ok' };

  /* ---------- 1. Mở đầu ---------- */
  r.step(
    {
      title: 'Link đặt lại mật khẩu = chìa khoá vào tài khoản',
      note: (
        <>
          <p>
            Ai cầm link đặt lại mật khẩu là đổi được mật khẩu, <b>không cần biết mật khẩu cũ</b>. Nên token trong link phải được bảo vệ ngang mật
            khẩu, thậm chí hơn: nó đi qua email, nằm trong lịch sử trình duyệt, có thể lọt vào log. Mật khẩu có lưu bằng argon2id đẹp tới đâu
            thì một luồng quên mật khẩu lỏng lẻo vẫn là cửa sau mở toang.
          </p>
          <p>
            Mô phỏng chạy trọn luồng của Lan (lan@shop.vn) theo <b>{MODE_LABEL[mode]}</b>, rồi cho kẻ tấn công thử đòn{' '}
            <b>{ATTACK_LABEL[attack]}</b>. Đổi Inputs để so hai cách và bốn đòn.
          </p>
        </>
      ),
      log: log.app(`luồng quên mật khẩu: ${MODE_LABEL[mode]} · đòn: ${ATTACK_LABEL[attack]}`),
    },
    (s) => {
      s.card = {
        title: 'Luồng đầy đủ',
        tone: 'muted',
        lines: [
          L('1. POST /password/forgot {email}'),
          L('2. sinh token, lưu, gửi email chứa link'),
          L('3. người dùng bấm link: GET /reset?token=…'),
          L('4. POST /password/reset {token, mật khẩu mới}'),
          L('5. kiểm token → đổi mật khẩu → dọn dẹp'),
          L(''),
          L('mỗi bước đều có một cách làm hỏng', 'danger'),
        ],
      };
    },
  );

  /* ---------- 2. Yêu cầu ---------- */
  r.step(
    {
      title: 'Lan bấm "Quên mật khẩu"',
      note: (
        <p>
          10:00:00, Lan nhập email và gửi <code>POST /password/forgot</code>. Request đi qua load balancer tới API, kèm header{' '}
          <code>Host: shop.vn</code> do trình duyệt điền. Từ đây có hai câu hỏi API phải trả lời cẩn thận: có cho phép gửi không, và trả lời
          người gọi thế nào.
        </p>
      ),
      code: SAFE ? 'forgot:@forgot' : 'naive:@nLookup',
      log: log.net('→ POST /password/forgot  Host: shop.vn  {"email":"lan@shop.vn"}'),
    },
    (s) => {
      send(s, 'U', 'A', 'POST /forgot (lan@)', 'app');
      s.card = { title: 'Request', tone: 'app', lines: [L('POST /password/forgot HTTP/1.1'), L('Host: shop.vn'), L('Content-Type: application/json'), L(''), L('{"email":"lan@shop.vn"}', 'app')] };
    },
  );

  /* ---------- 3–8. Phát hành token ---------- */
  if (SAFE) {
    r.step(
      {
        title: 'Rate limit: 3 email/giờ mỗi địa chỉ, 20 lần/giờ mỗi IP',
        note: (
          <>
            <p>
              Endpoint này gửi email ra ngoài và không cần đăng nhập: ai cũng gọi được. Không giới hạn thì bot dùng nó để <b>dội bom hộp thư</b>{' '}
              nạn nhân, đốt hạn mức của dịch vụ gửi mail, kéo domain của bạn vào danh sách spam, và dò email hàng loạt. Hai bộ đếm: theo email
              (bảo vệ nạn nhân) và theo IP (chặn dò quy mô lớn). Bài <a href="#/lesson/rate-limiting">Rate limiting</a>.
            </p>
            <p>Khi vượt hạn mức, vẫn trả đúng câu trả lời như mọi lần: trả 429 riêng cho một email sẽ lại tiết lộ thông tin.</p>
          </>
        ),
        code: 'forgot:@limit',
        log: log.ok('rl fp:email:lan@shop.vn 1/3 · fp:ip:113.161.x.x 1/20'),
      },
      (s) => {
        send(s, 'A', 'A', 'limit: 1/3 ✓', 'kernel');
        ck(s, 'limit');
        s.card = { title: 'Bộ đếm trong Redis (cửa sổ 1 giờ)', tone: 'kernel', lines: [L('fp:email:lan@shop.vn    1 / 3', 'ok'), L('fp:ip:113.161.x.x       1 / 20', 'ok'), L(''), L('vượt → KHÔNG gửi mail, nhưng vẫn trả 202', 'muted')] };
      },
    );
    r.step(
      {
        title: 'Chưa tra user: đẩy job rồi trả 202 ngay',
        note: (
          <>
            <p>
              Handler không trả lời câu hỏi "email này có tài khoản không". Nó chỉ ghi một job vào hàng đợi (~2 ms) và trả{' '}
              <b>202 cùng một câu</b>: "Nếu email có tài khoản, bạn sẽ nhận được link". Email có hay không, bị limit hay không: status, body và{' '}
              <b>thời gian phản hồi</b> đều như nhau.
            </p>
            <p>
              Thời gian quan trọng không kém nội dung: nếu email tồn tại mà handler gửi SMTP ngay (800 ms), còn email lạ trả về sau 5 ms, thì đồng
              hồ đã nói thay cho bạn. Việc chậm để cho worker (bài <a href="#/lesson/job-queue-db">Job queue</a>).
            </p>
          </>
        ),
        code: 'forgot:@enqueue,@respond',
        log: [log.app('INSERT INTO jobs (kind, payload) VALUES (\'send_password_reset\', …)'), log.net('← 202 {"message":"Nếu email có tài khoản…"} (4 ms)')],
      },
      (s) => {
        send(s, 'A', 'D', 'INSERT job', 'hw');
        send(s, 'A', 'U', '202 (4 ms)', 'kernel');
        ck(s, 'same');
        s.card = { title: 'Response (giống hệt cho MỌI email)', tone: 'ok', lines: [L('HTTP/1.1 202 Accepted'), L('{"message":"Nếu email có tài khoản, bạn'), L(' sẽ nhận được link đặt lại."}'), L(''), L('thời gian: ~4 ms, có hay không có tài khoản', 'ok')] };
      },
    );
    r.step(
      {
        title: 'Worker: tra user, không có thì im lặng',
        note: (
          <p>
            Vài trăm mili giây sau, worker lấy job ra và tra <code>users</code>. Không có tài khoản: kết thúc, không gửi gì (một số hệ thống gửi
            email "có người yêu cầu đặt lại, nhưng địa chỉ này chưa đăng ký", cũng được, miễn là xảy ra ở job nền). Lan có tài khoản id 7, đi tiếp.
          </p>
        ),
        code: 'forgot:@job,@lookup',
        log: log.app("worker: SELECT id FROM users WHERE email = 'lan@shop.vn' → 7"),
      },
      (s) => {
        send(s, 'A', 'D', 'worker: SELECT user', 'hw');
        s.card = { title: 'Worker', tone: 'kernel', lines: [L('job send_password_reset {email: lan@shop.vn}'), L('users → id = 7', 'ok'), L(''), L('không có user → return, không lỗi', 'muted')] };
      },
    );
    r.step(
      {
        title: 'Sinh token: 32 byte từ CSPRNG',
        note: (
          <>
            <p>
              <code>randomBytes(32)</code> lấy 256 bit từ bộ sinh số ngẫu nhiên mật mã của hệ điều hành, mã hoá base64url thành 43 ký tự dùng được
              trong URL. Có 2<sup>256</sup> khả năng: không ai đoán, không ai dò nổi, kể cả biết chính xác thời điểm sinh.
            </p>
            <p>
              Không dùng <code>Math.random</code>, UUID v1 (chứa thời gian và MAC), id tự tăng, hay hash của dữ liệu có sẵn. Đừng dùng mã 6 chữ số
              cho link: 10<sup>6</sup> khả năng chỉ ổn khi kèm giới hạn số lần thử như OTP (bài <a href="#/lesson/otp-login">OTP</a>).
            </p>
          </>
        ),
        code: 'forgot:@token',
        log: log.app(`token = randomBytes(32).base64url = ${cut(TOK, 12)} (43 ký tự)`),
      },
      (s) => {
        send(s, 'A', 'A', 'randomBytes(32)', 'kernel');
        ck(s, 'rand');
        s.card = { title: 'Token (chỉ tồn tại trong RAM và email)', tone: 'dns', lines: [L(TOK, 'dns'), L(''), L('32 byte · 256 bit · 43 ký tự base64url'), L('2^256 ≈ 1,2·10^77 khả năng', 'ok')] };
      },
    );
    r.step(
      {
        title: 'Lưu sha256(token), hạn 30 phút',
        note: (
          <>
            <p>
              DB chỉ giữ <code>sha256(token)</code>, cùng <code>user_id</code>, <code>expires_at = now() + 30 phút</code> và <code>used_at = NULL</code>
              . Token thật chỉ nằm trong email. Ai đọc được bảng (SQL injection, backup, replica) cũng không có link dùng được.
            </p>
            <p>
              Vì sao SHA-256 là đủ, không cần argon2id như mật khẩu? Mật khẩu ít khả năng nên cần hàm băm chậm để chống dò. Token đã có 256 bit
              ngẫu nhiên: không có gì để dò. Hàm băm nhanh còn cho phép tra thẳng bằng chỉ mục <code>UNIQUE</code> (bài{' '}
              <a href="#/lesson/crypto-basics">Hash, HMAC & chữ ký</a>).
            </p>
          </>
        ),
        code: 'forgot:@store',
        log: log.app(`INSERT password_resets (token_hash=\\x${cut(TOK_H, 8)}, user_id=7, expires_at=10:30:00)`),
      },
      (s) => {
        send(s, 'A', 'D', 'INSERT sha256, 30′', 'hw');
        ck(s, 'hash');
        ck(s, 'ttl');
        s.rows = [{ user: 'lan', tok: 'sha256 ' + cut(TOK_H, 10), exp: '10:30', used: '—', hl: true }];
        s.card = { title: 'Dòng mới trong password_resets', tone: 'hw', lines: [L('token_hash  \\x' + TOK_H.slice(0, 30)), L('            ' + TOK_H.slice(30)), L('user_id     7'), L('expires_at  2026-11-30 10:30:00+07', 'ok'), L('used_at     NULL')] };
      },
    );
    r.step(
      {
        title: 'Link dựng từ BASE_URL, gửi email',
        note: (
          <p>
            Link được ghép từ <code>BASE_URL=https://shop.vn</code> trong cấu hình, <b>không</b> từ header <code>Host</code> của request (header đó
            do client điền, sửa được). Email nói rõ: link hết hạn sau 30 phút, chỉ dùng một lần, và "nếu không phải bạn yêu cầu, bỏ qua email
            này".
          </p>
        ),
        code: 'forgot:@link,@send',
        log: log.app(`mail → lan@shop.vn: https://shop.vn/reset?token=${cut(TOK, 10)}`),
      },
      (s) => {
        send(s, 'A', 'U', '✉ link shop.vn', 'app');
        ck(s, 'base');
        s.card = { title: '✉ Hộp thư của Lan', tone: 'app', lines: [L('Đặt lại mật khẩu shop.vn'), L('https://shop.vn/reset?token=', 'app'), L('  ' + TOK, 'dns'), L('Link hết hạn sau 30 phút, chỉ dùng 1 lần.'), L('Không phải bạn yêu cầu? Bỏ qua email này.', 'muted')] };
      },
    );
  } else {
    r.step(
      {
        title: 'Không giới hạn: ai gọi bao nhiêu cũng được',
        note: (
          <p>
            Endpoint gửi email ra ngoài, không cần đăng nhập, không bộ đếm nào. Một bot gửi 10.000 request cho email của Lan là Lan nhận 10.000
            email; hoá đơn dịch vụ gửi mail và uy tín domain của bạn trả giá. Bot cũng dò được hàng triệu email mỗi giờ (xem đòn "dò email").
          </p>
        ),
        log: log.warn('không rate limit trên /password/forgot'),
      },
      (s) => {
        send(s, 'A', 'A', 'không giới hạn', 'danger');
        ck(s, 'limit');
        s.card = { title: 'Bộ đếm', tone: 'danger', lines: [L('(không có)', 'danger'), L(''), L('10.000 request → 10.000 email tới hộp thư Lan'), L('→ bị đánh dấu spam, hết hạn mức SES', 'danger')] };
      },
    );
    r.step(
      {
        title: 'Tra user ngay: không có thì 404 "Email không tồn tại"',
        note: (
          <p>
            Trông rất "thân thiện": người gõ nhầm email biết ngay. Nhưng cùng câu trả lời đó cho kẻ tấn công biết email nào <b>là khách hàng</b>{' '}
            của bạn. Lan có tài khoản (id 7), nên lần này đi tiếp.
          </p>
        ),
        code: 'naive:@nLookup',
        log: log.app("SELECT * FROM users WHERE email = 'lan@shop.vn' → id 7"),
      },
      (s) => {
        send(s, 'A', 'D', 'SELECT user', 'hw');
        ck(s, 'same');
        s.card = { title: 'Hai nhánh trả lời khác nhau', tone: 'danger', lines: [L('có tài khoản   → tiếp tục, 200 "Đã gửi email"'), L('không có       → 404 "Email không tồn tại"', 'danger'), L(''), L('→ ai cũng hỏi được: email có tài khoản?', 'danger')] };
      },
    );
    r.step(
      {
        title: 'Token = md5(email + giây hiện tại)',
        note: (
          <>
            <p>
              Trông ngẫu nhiên: <code>{NAIVE_TOK}</code>. Nhưng đầu vào hoàn toàn đoán được: email (kẻ tấn công biết) và Unix time tính bằng giây.
              Kẻ tấn công tự bấm "quên mật khẩu" cho email nạn nhân, ghi lại giờ server trong header <code>Date</code>, rồi thử md5 cho vài giây
              quanh đó: <b>3 lần thử</b> là trúng.
            </p>
            <p>Hash không tạo ra ngẫu nhiên: hash của thứ đoán được vẫn đoán được.</p>
          </>
        ),
        code: 'naive:@nToken',
        log: log.warn(`token = md5("lan@shop.vn${T0}") = ${NAIVE_TOK}`),
      },
      (s) => {
        send(s, 'A', 'A', 'md5(email+giây)', 'danger');
        ck(s, 'rand');
        s.card = {
          title: 'Kẻ tấn công tính lại được',
          tone: 'danger',
          lines: [L('md5("lan@shop.vn1796007599") = 2125d700…'), L('md5("lan@shop.vn1796007600") = 400a2559…  ✓', 'danger'), L('md5("lan@shop.vn1796007601") = 39058c8b…'), L(''), L('không gian thật: ~3 khả năng, không phải 2^128', 'danger')],
        };
      },
    );
    r.step(
      {
        title: 'Lưu token nguyên văn, không hạn, không dấu "đã dùng"',
        note: (
          <p>
            Bảng chỉ có <code>(token, user_id)</code>. Token nằm nguyên văn trong DB, sống mãi, dùng lại bao nhiêu lần cũng được. Bảng này giờ là
            một danh sách "link đăng nhập vĩnh viễn" cho mọi user từng quên mật khẩu.
          </p>
        ),
        code: 'naive:@nStore',
        log: log.warn(`INSERT password_resets (token='${cut(NAIVE_TOK, 8)}', user_id=7)`),
      },
      (s) => {
        send(s, 'A', 'D', 'INSERT token thô', 'danger');
        ck(s, 'hash');
        ck(s, 'ttl');
        s.rows = [{ user: 'lan', tok: cut(NAIVE_TOK, 16), exp: '∞', used: '—', hl: true, bad: true }];
        s.card = { title: 'Dòng mới trong password_resets', tone: 'danger', lines: [L('token    ' + NAIVE_TOK, 'danger'), L('user_id  7'), L(''), L('không expires_at, không used_at', 'danger')] };
      },
    );
    r.step(
      {
        title: 'Link dựng từ Host header, gửi SMTP ngay trong request',
        note: (
          <>
            <p>
              <code>"https://" + req.Host + "/reset?token=" + token</code>: Host là header <b>client tự điền</b>. Lần này Lan gửi{' '}
              <code>shop.vn</code> nên link đúng; xem đòn "giả Host header" để thấy điều gì xảy ra khi người gửi là kẻ tấn công.
            </p>
            <p>Gửi email đồng bộ qua SMTP mất ~800 ms, và chỉ xảy ra khi email tồn tại.</p>
          </>
        ),
        code: 'naive:@nLink,@nSend',
        log: log.app(`SMTP → lan@shop.vn: https://shop.vn/reset?token=${cut(NAIVE_TOK, 8)} (812 ms)`),
      },
      (s) => {
        send(s, 'A', 'U', '✉ SMTP (812 ms)', 'app');
        ck(s, 'base');
        s.card = { title: '✉ Hộp thư của Lan', tone: 'app', lines: [L('Đặt lại mật khẩu shop.vn'), L('https://shop.vn/reset?token=', 'app'), L('  ' + NAIVE_TOK, 'danger'), L(''), L('"shop.vn" lấy từ Host của request', 'danger')] };
      },
    );
    r.step(
      {
        title: '200 "Đã gửi email" sau 815 ms',
        note: (
          <p>
            Response tới sau khi SMTP xong: 815 ms. Với email không tồn tại, response là 404 sau 6 ms. Hai tín hiệu tiết lộ cùng một bí mật: nội
            dung và thời gian.
          </p>
        ),
        code: 'naive:@nRespond',
        log: log.net('← 200 {"message":"Đã gửi email đặt lại mật khẩu"} (815 ms)'),
      },
      (s) => {
        send(s, 'A', 'U', '200 (815 ms)', 'kernel');
      },
    );
  }

  /* ---------- 9–14. Dùng token ---------- */
  r.step(
    {
      title: 'Lan bấm link: GET /reset?token=…',
      note: SAFE ? (
        <>
          <p>
            Trang đặt lại trả về kèm <code>Referrer-Policy: no-referrer</code> và <code>Cache-Control: no-store</code>, và không nhúng script bên
            thứ ba (analytics, chat widget, font từ CDN lạ). Token nằm trong URL: mọi request phụ từ trang này mà mang header <code>Referer</code>{' '}
            đầy đủ sẽ mang theo cả token.
          </p>
          <p>Một cách khác: đặt token trong fragment (<code>/reset#token=…</code>): fragment không gửi lên server, không đi theo Referer.</p>
        </>
      ) : (
        <p>
          Trang đặt lại dùng chung layout với cả site: có Google Analytics, pixel quảng cáo, widget chat. Không đặt <code>Referrer-Policy</code>. Mỗi
          script gọi ra ngoài đều có thể mang theo URL đầy đủ, gồm cả token (qua Referer hoặc chính script đọc <code>location.href</code>).
        </p>
      ),
      code: SAFE ? 'reset:@page,@referrer' : 'naive:@nPage',
      log: log.net(`→ GET /reset?token=${cut(SAFE ? TOK : NAIVE_TOK, 8)} (10:06)`),
    },
    (s) => {
      send(s, 'U', 'A', 'GET /reset?token=…', 'app');
      ck(s, 'ref');
      s.card = SAFE
        ? { title: 'Response headers', tone: 'ok', lines: [L('HTTP/1.1 200 OK'), L('Referrer-Policy: no-referrer', 'ok'), L('Cache-Control: no-store', 'ok'), L('Content-Security-Policy: default-src \'self\'', 'ok'), L(''), L('<form> mật khẩu mới </form>')] }
        : { title: 'Trang /reset tải những gì?', tone: 'danger', lines: [L('<script src="https://analytics.example/a.js">', 'danger'), L('<img src="https://ads.example/pixel">', 'danger'), L(''), L('Referer: https://shop.vn/reset?token=400a2559…', 'danger'), L('→ token nằm trong log của bên thứ ba', 'danger')] };
    },
  );
  r.step(
    {
      title: 'Nhập mật khẩu mới: POST /password/reset',
      note: (
        <p>
          10:07, Lan gõ mật khẩu mới. Trang gửi token và mật khẩu trong <b>body</b> của POST (không đặt lại vào URL). Server nên kiểm mật khẩu mới
          như lúc đăng ký: đủ dài, không nằm trong danh sách đã lộ.
        </p>
      ),
      code: SAFE ? 'reset:@resetH' : 'naive:@nConsume',
      log: log.net('→ POST /password/reset {"token":"…","password":"••••••••"}'),
    },
    (s) => {
      send(s, 'U', 'A', 'POST /reset', 'app');
    },
  );
  r.step(
    {
      title: SAFE ? 'Một câu UPDATE: tìm theo hash, kiểm hạn, đánh dấu đã dùng' : 'SELECT theo token nguyên văn',
      note: SAFE ? (
        <>
          <p>
            Server băm token nhận được rồi chạy <b>một</b> câu: <code>UPDATE … SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL AND
            expires_at &gt; now() RETURNING user_id</code>. Ra một dòng: hợp lệ và đã được "tiêu" ngay. Ra 0 dòng: sai, hết hạn hoặc đã dùng, cùng
            một lỗi 400.
          </p>
          <p>
            Không tách thành SELECT rồi UPDATE: giữa hai câu, request thứ hai cùng token cũng SELECT thấy hợp lệ. Một câu UPDATE có điều kiện thì
            Postgres khoá dòng, bên đến sau kiểm lại WHERE và nhận 0 dòng.
          </p>
        </>
      ) : (
        <p>
          <code>SELECT user_id FROM password_resets WHERE token = $1</code>: có dòng là hợp lệ. Không kiểm hạn, không đánh dấu đã dùng. Token của
          Lan vẫn dùng được ngày mai, năm sau, và bởi bất kỳ ai có nó.
        </p>
      ),
      code: SAFE ? 'reset:@consume,@expired' : 'naive:@nConsume',
      log: SAFE ? log.ok('UPDATE 1 → user_id = 7 (used_at = 10:07:12)') : log.warn("SELECT user_id … WHERE token = '400a2559…' → 7"),
    },
    (s) => {
      send(s, 'A', 'D', SAFE ? 'UPDATE…RETURNING' : 'SELECT token', SAFE ? 'hw' : 'danger');
      ck(s, 'once');
      const row = lanRow(s);
      if (row && SAFE) row.used = '10:07';
      s.card = SAFE
        ? { title: 'schema.sql — dùng token nguyên tử', tone: 'hw', lines: [L('UPDATE password_resets SET used_at = now()'), L(' WHERE token_hash = sha256($token)'), L('   AND used_at IS NULL', 'ok'), L('   AND expires_at > now()', 'ok'), L('RETURNING user_id;   → 7 (1 dòng)', 'ok')] }
        : { title: 'Kiểm token', tone: 'danger', lines: [L('SELECT user_id FROM password_resets'), L(' WHERE token = \'400a2559…\';   → 7'), L(''), L('hạn? không kiểm · đã dùng? không kiểm', 'danger')] };
    },
  );
  r.step(
    {
      title: 'Băm mật khẩu mới bằng argon2id',
      note: (
        <p>
          Cả hai cách đều làm đúng bước này: băm mật khẩu mới bằng argon2id rồi UPDATE <code>users</code> (bài{' '}
          <a href="#/lesson/password-hashing">Lưu mật khẩu</a>). Điều đáng nói: luồng ngây thơ có hash mật khẩu chuẩn chỉnh mà vẫn mất tài khoản,
          vì cửa sau nằm ở chỗ khác.
        </p>
      ),
      code: SAFE ? 'reset:@newpw' : 'naive:@nUpdate',
      log: log.app('UPDATE users SET password_hash = $argon2id$v=19$m=65536,t=3,p=4$… WHERE id = 7'),
    },
    (s) => {
      send(s, 'A', 'D', 'UPDATE users', 'hw');
      s.card = { title: 'users.password_hash (id 7)', tone: 'ok', lines: [L('$argon2id$v=19$m=65536,t=3,p=4$', 'ok'), L('cZ3k…$Yq9…', 'muted'), L(''), L('~200 ms CPU, đúng chuẩn ở cả hai cách')] };
    },
  );
  r.step(
    {
      title: SAFE ? 'Cùng transaction: huỷ mọi phiên, refresh token và link khác' : 'Không đụng tới phiên đang mở',
      note: SAFE ? (
        <p>
          Người dùng đặt lại mật khẩu thường vì nghi tài khoản bị lộ. Nếu kẻ tấn công đang giữ một phiên đăng nhập, đổi mật khẩu mà không huỷ phiên
          thì hắn vẫn ở lại. Trong cùng transaction: xoá mọi session, thu hồi mọi refresh token (bài{' '}
          <a href="#/lesson/auth-session-jwt">Session vs JWT</a>), và đánh dấu mọi link đặt lại khác của user là đã dùng.
        </p>
      ) : (
        <p>
          Mật khẩu đã đổi, nhưng mọi session và refresh token cũ vẫn sống. Nếu Lan đổi mật khẩu vì nghi có người lạ đăng nhập, người đó vẫn ở
          trong tài khoản. Các link reset cũ khác (nếu có) cũng vẫn dùng được.
        </p>
      ),
      code: SAFE ? 'reset:@revoke' : 'naive:@nUpdate',
      log: SAFE ? log.ok('DELETE 3 sessions · UPDATE 2 refresh_tokens · UPDATE 0 password_resets') : log.warn('sessions của user 7: 3 phiên vẫn hoạt động'),
    },
    (s) => {
      if (SAFE) send(s, 'A', 'D', 'DELETE sessions…', 'hw');
      else send(s, 'A', 'A', 'phiên cũ còn sống', 'danger');
      ck(s, 'revoke');
      s.card = SAFE
        ? { title: 'Dọn dẹp (cùng transaction)', tone: 'ok', lines: [L('DELETE FROM sessions            → 3 dòng', 'ok'), L('UPDATE refresh_tokens revoked   → 2 dòng', 'ok'), L('UPDATE password_resets used_at   → 0 dòng', 'ok'), L(''), L('access token JWT còn sống ≤ 15 phút', 'muted')] }
        : { title: 'Phiên của user 7', tone: 'danger', lines: [L('laptop Lan        10:07   (mới)'), L('điện thoại Lan    hôm qua'), L('Chrome / Windows  3 ngày trước  ← ai đây?', 'danger'), L(''), L('cả ba vẫn hoạt động', 'danger')] };
    },
  );
  r.step(
    {
      title: SAFE ? 'Email thông báo: "Mật khẩu vừa được đổi"' : 'Không báo gì',
      note: SAFE ? (
        <p>
          Job thông báo được ghi trong cùng transaction nên chỉ chạy khi việc đổi mật khẩu thật sự commit. Nếu người đổi không phải Lan, cô biết
          ngay và liên hệ hỗ trợ, thay vì phát hiện sau một tuần. Email này <b>không</b> chứa link đặt lại nào.
        </p>
      ) : (
        <p>Không có email thông báo. Nếu người vừa đổi mật khẩu là kẻ tấn công, Lan chỉ biết khi không đăng nhập được nữa.</p>
      ),
      code: SAFE ? 'reset:@notify' : undefined,
      log: SAFE ? log.ok('mail → lan@shop.vn: "Mật khẩu của bạn vừa được đổi lúc 10:07"') : log.warn('(không có thông báo)'),
    },
    (s) => {
      if (SAFE) send(s, 'A', 'U', '✉ "vừa đổi mật khẩu"', 'app');
      else send(s, 'A', 'A', 'không thông báo', 'muted');
      ck(s, 'notify');
      s.verdict = { text: 'Lan đã đổi mật khẩu', tone: 'ok' };
    },
  );

  /* ---------- Tấn công ---------- */
  const startX = () => {
    const s = r.state;
    s.verdict = null;
    s.rows.forEach((x) => (x.hl = false));
  };
  startX();

  if (attack === 'dbleak') {
    r.step(
      {
        title: 'Kẻ tấn công bấm "Quên mật khẩu" cho email của Bình (admin)',
        note: (
          <p>
            10:30, kẻ tấn công nhắm vào Bình, quản trị viên của shop. Hắn không cần biết gì ngoài email của Bình: tự gửi yêu cầu đặt lại. Server
            sinh token và gửi link vào hộp thư của Bình, nơi hắn không đọc được. Nhưng token cũng được ghi vào DB.
          </p>
        ),
        code: SAFE ? 'forgot:@store' : 'naive:@nStore',
        log: log.warn('→ POST /password/forgot {"email":"binh@shop.vn"} (từ IP lạ)'),
      },
      (s) => {
        send(s, 'X', 'A', 'POST /forgot (binh@)', 'danger');
        send(s, 'A', 'D', SAFE ? 'INSERT sha256' : 'INSERT token thô', SAFE ? 'hw' : 'danger');
        s.rows.push(
          SAFE
            ? { user: 'bình', tok: 'sha256 ' + cut(TOK_B_H, 10), exp: '11:00', used: '—', hl: true }
            : { user: 'bình', tok: cut(NAIVE_TOK_B, 16), exp: '∞', used: '—', hl: true, bad: true },
        );
        s.card = { title: 'Kẻ tấn công muốn gì?', tone: 'danger', lines: [L('token trong link gửi cho Bình'), L('→ đổi mật khẩu admin → vào trang quản trị', 'danger'), L(''), L('hộp thư Bình: không đọc được'), L('bảng password_resets: …?', 'danger')] };
      },
    );
    r.step(
      {
        title: 'Đọc bảng password_resets qua một lỗi SQL injection',
        note: (
          <p>
            Một endpoint báo cáo cũ nối chuỗi SQL (bài <a href="#/lesson/web-security">Bảo mật web</a>). Kẻ tấn công dùng nó đọc{' '}
            <code>password_resets</code>. Kịch bản tương tự: file backup để lộ, replica cấp cho team analytics, nhân viên có quyền đọc DB.
          </p>
        ),
        log: log.warn("GET /reports?q=' UNION SELECT token…, user_id FROM password_resets --"),
      },
      (s) => {
        send(s, 'X', 'D', 'SELECT * (SQLi)', 'danger');
        s.card = SAFE
          ? { title: 'Kẻ tấn công đọc được', tone: 'kernel', lines: [L('bình  token_hash = \\x' + TOK_B_H.slice(0, 26)), L('                   ' + TOK_B_H.slice(26), 'muted'), L(''), L('chỉ có hash: token thật nằm trong email', 'ok')] }
          : { title: 'Kẻ tấn công đọc được', tone: 'danger', lines: [L('bình  token = ' + NAIVE_TOK_B, 'danger'), L('lan   token = ' + NAIVE_TOK + ' (đã dùng, vẫn sống)', 'danger'), L(''), L('chính là thứ cần đặt vào link', 'danger')] };
      },
    );
    if (SAFE) {
      r.step(
        {
          title: 'Thử dùng hash làm token → server băm lần nữa → không khớp',
          note: (
            <>
              <p>
                Hắn gửi hash làm token: server tính <code>sha256(hash)</code>, ra một giá trị khác, UPDATE trả 0 dòng → 400. Muốn ngược từ hash ra
                token phải thử 2<sup>256</sup> khả năng. Trong 30 phút, rồi token cũng hết hạn.
              </p>
            </>
          ),
          code: 'reset:@consume,@expired',
          log: log.ok('UPDATE … WHERE token_hash = sha256(\'28ba1168…\') → 0 dòng → 400'),
        },
        (s) => {
          send(s, 'X', 'A', 'POST /reset (hash)', 'danger');
          send(s, 'A', 'X', '400 invalid_or_expired', 'ok');
          s.verdict = { text: 'chặn: chỉ lộ hash', tone: 'ok' };
          s.gain = { text: 'Kẻ tấn công có: 2 giá trị hash vô dụng', tone: 'ok' };
        },
      );
      r.step(
        {
          title: 'Lưu hash: cùng lý do với mật khẩu, khác tốc độ băm',
          note: (
            <p>
              Nguyên tắc chung cho mọi bí mật dùng để xác thực (token đặt lại, API key, refresh token): DB chỉ lưu thứ <b>không dùng được</b> nếu bị
              đọc. Bí mật ngẫu nhiên 256 bit thì SHA-256 là đủ; bí mật do người chọn (mật khẩu) thì cần argon2id. Dọn dòng hết hạn định kỳ để bảng
              không phình.
            </p>
          ),
          code: at('schema.sql', 'token_hash  bytea', 'DELETE FROM password_resets'),
          log: log.app('token reset · API key · refresh token → lưu sha256; mật khẩu → argon2id'),
        },
        (s) => {
          s.card = { title: 'Lưu gì cho từng loại bí mật?', tone: 'ok', lines: [L('mật khẩu (người chọn)     → argon2id'), L('token reset (32 byte)     → sha256'), L('API key, refresh token    → sha256'), L('secret webhook, khoá AES  → KMS (cần dùng lại)'), L(''), L('quy tắc: lộ DB ≠ lộ thứ dùng được', 'ok')] };
        },
      );
      outcome = { text: 'lộ DB nhưng không mất tài khoản nào', tone: 'ok' };
    } else {
      r.step(
        {
          title: 'Dán token vào link → đổi mật khẩu admin',
          note: (
            <>
              <p>
                <code>POST /password/reset {'{'}token: "{cut(NAIVE_TOK_B, 8)}", password: "…"{'}'}</code> → 204. Kẻ tấn công vào trang quản trị bằng
                tài khoản Bình. Mật khẩu của Bình được băm bằng argon2id cẩn thận, chẳng giúp gì.
              </p>
              <p>
                Thậm chí không cần SQL injection: biết thời điểm mình gửi yêu cầu (header <code>Date</code> trả về), hắn tính{' '}
                <code>md5("binh@shop.vn1796009400")</code> trong vài lần thử.
              </p>
            </>
          ),
          code: 'naive:@nConsume,@nUpdate',
          log: log.warn(`POST /password/reset token=${cut(NAIVE_TOK_B, 8)} → 204 (tài khoản admin bị chiếm)`),
        },
        (s) => {
          send(s, 'X', 'A', 'POST /reset (token)', 'danger');
          send(s, 'A', 'X', '204: đã đổi', 'danger');
          s.verdict = { text: 'mất tài khoản admin', tone: 'danger' };
          s.gain = { text: 'Kẻ tấn công có: quyền admin + link vĩnh viễn của Lan', tone: 'danger' };
        },
      );
      outcome = { text: 'lộ DB = mất mọi tài khoản từng đặt lại mật khẩu', tone: 'danger' };
    }
  } else if (attack === 'enum') {
    r.step(
      {
        title: 'Kẻ tấn công thử một danh sách email',
        note: (
          <p>
            Hắn có 1 triệu email từ một vụ lộ dữ liệu ở trang khác và muốn biết ai là khách của shop.vn: để gửi email lừa đảo đúng người ("Đơn hàng
            của bạn ở shop.vn bị huỷ…"), để thử mật khẩu đã lộ (credential stuffing), hoặc vì chính việc "có tài khoản" đã nhạy cảm (phòng khám,
            ứng dụng hẹn hò).
          </p>
        ),
        code: SAFE ? 'forgot:@respond' : 'naive:@nLookup',
        log: log.warn('→ POST /password/forgot × 1.000.000 email'),
      },
      (s) => {
        send(s, 'X', 'A', 'forgot an@, ghost@…', 'danger');
      },
    );
    r.step(
      {
        title: SAFE ? 'Mọi email: 202, cùng body, ~4 ms' : 'Câu trả lời khác nhau: 200 vs 404',
        note: SAFE ? (
          <p>
            <code>lan@shop.vn</code> (có tài khoản) và <code>ghost@mail.vn</code> (không có) nhận cùng status 202, cùng body từng byte, cùng thời gian
            ~4 ms vì handler chỉ ghi một job. Phần khác nhau (gửi mail hay không) xảy ra sau, ở worker, kẻ tấn công không nhìn thấy.
          </p>
        ) : (
          <p>
            <code>lan@shop.vn</code> → 200 "Đã gửi email" sau 815 ms. <code>ghost@mail.vn</code> → 404 "Email không tồn tại" sau 6 ms. Mỗi request là
            một câu trả lời có/không chính xác.
          </p>
        ),
        code: SAFE ? 'forgot:@enqueue,@respond' : 'naive:@nLookup,@nRespond',
        log: SAFE ? log.ok('lan@ → 202 (4 ms) · ghost@ → 202 (4 ms)') : log.warn('lan@ → 200 (815 ms) · ghost@ → 404 (6 ms)'),
      },
      (s) => {
        send(s, 'A', 'X', SAFE ? '202 / 202' : '200 / 404', SAFE ? 'ok' : 'danger');
        s.card = SAFE
          ? { title: 'Kẻ tấn công so sánh', tone: 'ok', lines: [L('email          mã   body            thời gian'), L('lan@shop.vn    202  "Nếu email…"    4 ms'), L('ghost@mail.vn  202  "Nếu email…"    4 ms'), L(''), L('không phân biệt được', 'ok')] }
          : { title: 'Kẻ tấn công so sánh', tone: 'danger', lines: [L('email          mã   body             thời gian'), L('lan@shop.vn    200  "Đã gửi email"   815 ms', 'danger'), L('ghost@mail.vn  404  "Không tồn tại"  6 ms', 'danger'), L(''), L('→ lan@shop.vn LÀ khách hàng', 'danger')] };
      },
    );
    if (SAFE) {
      r.step(
        {
          title: 'Rate limit làm chậm dò hàng loạt',
          note: (
            <>
              <p>
                Dù có kênh rò nào sót lại, 20 request/giờ mỗi IP biến 1 triệu email thành 50.000 giờ-IP: phải thuê hàng nghìn IP. Kết hợp CAPTCHA khi
                lưu lượng bất thường. Nhớ các cửa khác cũng phải kín: trang đăng ký báo "email đã được dùng" lộ y hệt; cách chữa là luôn trả "kiểm
                tra email để hoàn tất" và gửi thư phù hợp.
              </p>
            </>
          ),
          code: 'forgot:@limit',
          log: log.ok('fp:ip:45.x.x.x 21/20 → không gửi mail, vẫn 202'),
        },
        (s) => {
          s.verdict = { text: 'chặn: không dò được email', tone: 'ok' };
          s.gain = { text: 'Kẻ tấn công có: 0 thông tin, 20 lần thử/giờ mỗi IP', tone: 'ok' };
        },
      );
      outcome = { text: 'không ai biết email nào có tài khoản', tone: 'ok' };
    } else {
      r.step(
        {
          title: 'Sửa câu chữ thôi chưa đủ: đồng hồ vẫn nói',
          note: (
            <>
              <p>
                Giả sử ai đó sửa nhanh để cả hai trả 200 "Nếu email có tài khoản…". Nhánh có tài khoản vẫn gửi SMTP đồng bộ 800 ms, nhánh kia trả về
                ngay. Đo thời gian là phân biệt được, kể cả qua Internet: chênh 800 ms lớn hơn nhiều so với nhiễu mạng.
              </p>
              <p>Muốn kín phải đưa phần khác nhau ra khỏi request: job nền. Và không có rate limit, bot dò 1 triệu email trong vài giờ.</p>
            </>
          ),
          code: 'naive:@nSend',
          log: log.warn('đã sửa thông báo: lan@ 200 (815 ms) · ghost@ 200 (6 ms) → vẫn lộ'),
        },
        (s) => {
          s.verdict = { text: 'lộ danh sách khách hàng', tone: 'danger' };
          s.gain = { text: 'Kẻ tấn công có: danh sách email là khách của shop', tone: 'danger' };
        },
      );
      outcome = { text: 'lộ danh sách khách hàng qua nội dung và thời gian', tone: 'danger' };
    }
  } else if (attack === 'host') {
    r.step(
      {
        title: 'Kẻ tấn công gửi yêu cầu cho email Lan, kèm Host: evil.example',
        note: (
          <p>
            Hắn tự gửi <code>POST /password/forgot</code> với email của Lan, nhưng sửa header thành <code>Host: evil.example</code> (hoặc thêm{' '}
            <code>X-Forwarded-Host</code>). Request vẫn tới được API nếu load balancer chuyển mọi Host về app (virtual host mặc định), hoặc nếu
            framework được cấu hình tin <code>X-Forwarded-Host</code>.
          </p>
        ),
        code: SAFE ? 'forgot:@forgot' : 'naive:@nLink',
        log: log.warn('→ POST /password/forgot  Host: evil.example  {"email":"lan@shop.vn"}'),
      },
      (s) => {
        send(s, 'X', 'A', 'forgot lan@, Host: evil', 'danger');
      },
    );
    if (SAFE) {
      r.step(
        {
          title: 'Link vẫn là https://shop.vn: Host bị bỏ qua',
          note: (
            <p>
              Worker ghép link từ <code>BASE_URL</code> nên header Host không có đường đi vào email. Lan nhận một email đặt lại hợp lệ, trỏ đúng
              shop.vn, mà cô không yêu cầu. Lớp thứ hai: reverse proxy chỉ nhận danh sách Host cho phép, còn lại trả 421/400 trước khi tới app.
            </p>
          ),
          code: 'forgot:@link',
          log: log.ok('mail → lan@shop.vn: https://shop.vn/reset?token=… (BASE_URL)'),
        },
        (s) => {
          send(s, 'A', 'U', '✉ link shop.vn', 'app');
          s.card = { title: '✉ Email Lan nhận được', tone: 'ok', lines: [L('https://shop.vn/reset?token=…', 'ok'), L(''), L('Host: evil.example → bị bỏ qua', 'ok'), L('nginx: server_name shop.vn; Host lạ → 444', 'muted')] };
        },
      );
      r.step(
        {
          title: 'Lan bỏ qua email lạ, token tự hết hạn',
          note: (
            <p>
              Email nói "không phải bạn yêu cầu thì bỏ qua". Token nằm trong hộp thư Lan, kẻ tấn công không có. 30 phút sau nó hết hạn. Rate limit
              theo email ngăn hắn dội hàng trăm email như vậy vào hộp thư Lan.
            </p>
          ),
          log: log.ok('11:00 token hết hạn, chưa ai dùng'),
        },
        (s) => {
          send(s, 'U', 'U', 'bỏ qua email', 'muted');
          s.verdict = { text: 'chặn: link luôn trỏ shop.vn', tone: 'ok' };
          s.gain = { text: 'Kẻ tấn công có: không gì cả', tone: 'ok' };
        },
      );
      outcome = { text: 'Host header không ảnh hưởng tới link', tone: 'ok' };
    } else {
      r.step(
        {
          title: 'Server dựng link từ Host: https://evil.example/reset?token=…',
          note: (
            <p>
              Code ghép <code>"https://" + req.Host</code>, nên email gửi tới Lan chứa link trỏ về <b>evil.example</b> với token <b>thật</b>. Email
              do chính mail server của shop.vn gửi: qua SPF, DKIM, không có dấu hiệu lừa đảo nào ngoài tên miền trong link.
            </p>
          ),
          code: 'naive:@nLink,@nSend',
          log: log.warn(`SMTP → lan@shop.vn: https://evil.example/reset?token=${cut(NAIVE_TOK, 8)}`),
        },
        (s) => {
          send(s, 'A', 'U', '✉ link evil.example', 'danger');
          s.card = { title: '✉ Email Lan nhận được (thật, từ shop.vn)', tone: 'danger', lines: [L('From: no-reply@shop.vn  (SPF ✓ DKIM ✓)'), L('Đặt lại mật khẩu shop.vn'), L('https://evil.example/reset?token=', 'danger'), L('  ' + NAIVE_TOK, 'danger')] };
        },
      );
      r.step(
        {
          title: 'Lan bấm link: token bay về server kẻ tấn công',
          note: (
            <p>
              Lan nghĩ mình vừa bấm nhầm "quên mật khẩu", hoặc tò mò bấm thử. Chỉ cần trình duyệt mở link, token đã nằm trong access log của
              evil.example. Không cần Lan nhập gì.
            </p>
          ),
          log: log.warn(`evil.example access.log: GET /reset?token=${cut(NAIVE_TOK, 8)}`),
        },
        (s) => {
          send(s, 'U', 'X', 'GET evil/reset?token', 'danger');
        },
      );
      r.step(
        {
          title: 'Kẻ tấn công dùng token trên shop.vn thật → 204',
          note: (
            <p>
              Token thật, không hạn, chưa dùng: <code>POST https://shop.vn/password/reset</code> → 204. Tài khoản Lan đổi chủ; phiên cũ của Lan
              không bị huỷ nên cô còn chưa nhận ra.
            </p>
          ),
          code: 'naive:@nConsume',
          log: log.warn('POST /password/reset (từ IP kẻ tấn công) → 204'),
        },
        (s) => {
          send(s, 'X', 'A', 'POST /reset (token)', 'danger');
          send(s, 'A', 'X', '204: đã đổi', 'danger');
          s.verdict = { text: 'mất tài khoản Lan', tone: 'danger' };
          s.gain = { text: 'Kẻ tấn công có: tài khoản Lan, qua chính email của shop', tone: 'danger' };
        },
      );
      outcome = { text: 'Host header poisoning: email thật chứa link giả', tone: 'danger' };
    }
  } else {
    r.step(
      {
        title: SAFE ? 'Trang reset không để token lọt ra ngoài' : 'Token lọt sang analytics qua Referer',
        note: SAFE ? (
          <p>
            Với <code>Referrer-Policy: no-referrer</code> và không có script bên thứ ba, không request nào từ trang /reset mang URL ra ngoài. Nhưng
            link vẫn còn ở chỗ khác: hộp thư của Lan, lịch sử trình duyệt trên máy tính dùng chung ở văn phòng.
          </p>
        ) : (
          <p>
            Lúc Lan mở trang /reset, script analytics gửi URL đầy đủ (gồm token) về server của bên thứ ba qua header Referer. Token giờ nằm trong
            log của một công ty khác, nơi nhiều nhân viên đọc được, lưu nhiều tháng.
          </p>
        ),
        code: SAFE ? 'reset:@referrer' : 'naive:@nPage',
        log: SAFE ? log.ok('trang /reset: 0 request ra domain khác') : log.warn(`analytics.example: Referer https://shop.vn/reset?token=${cut(NAIVE_TOK, 8)}`),
      },
      (s) => {
        if (!SAFE) send(s, 'U', 'X', 'Referer: …?token=', 'danger');
        else send(s, 'U', 'U', 'link còn trong hộp thư', 'muted');
      },
    );
    r.step(
      {
        title: '3 ngày sau: ai đó mở lại link cũ',
        note: SAFE ? (
          <p>
            Đồng nghiệp dùng chung máy mở lịch sử trình duyệt, bấm lại link. Server băm token, chạy UPDATE: <code>used_at</code> đã có (và{' '}
            <code>expires_at</code> đã qua) → 0 dòng → 400 "invalid_or_expired_token". Link chỉ sống tới lần dùng đầu tiên, tối đa 30 phút.
          </p>
        ) : (
          <p>
            Người có token (nhân viên bên analytics, người đọc log, đồng nghiệp dùng chung máy) gửi <code>POST /password/reset</code> với token cũ.
            Token không hạn, chưa bao giờ bị đánh dấu đã dùng → 204. Mật khẩu của Lan bị đổi lần nữa, bởi người khác.
          </p>
        ),
        code: SAFE ? 'reset:@consume,@expired' : 'naive:@nConsume',
        log: SAFE ? log.ok('UPDATE … AND used_at IS NULL AND expires_at > now() → 0 dòng → 400') : log.warn('SELECT … WHERE token = \'400a2559…\' → 7 → 204'),
      },
      (s) => {
        send(s, 'X', 'A', 'POST /reset (link cũ)', 'danger');
        send(s, 'A', 'X', SAFE ? '400 expired' : '204: đã đổi', SAFE ? 'ok' : 'danger');
        if (SAFE) {
          s.verdict = { text: 'chặn: link đã dùng / hết hạn', tone: 'ok' };
          s.gain = { text: 'Kẻ tấn công có: một link chết', tone: 'ok' };
        } else {
          s.verdict = { text: 'mất tài khoản Lan', tone: 'danger' };
          s.gain = { text: 'Kẻ tấn công có: link dùng mãi mãi', tone: 'danger' };
        }
      },
    );
    if (SAFE) {
      r.step(
        {
          title: 'Hai tab bấm cùng lúc: chỉ một bên thắng',
          note: (
            <p>
              Trường hợp biên: hai request cùng token tới cùng một mili giây. Cả hai chạy cùng câu UPDATE; Postgres khoá dòng cho bên đến trước,
              bên sau <b>chờ</b>, rồi kiểm lại điều kiện WHERE trên phiên bản mới của dòng: <code>used_at</code> không còn NULL → 0 dòng. Nếu code
              tách SELECT rồi UPDATE, cả hai đều thấy "hợp lệ" và cùng đổi mật khẩu.
            </p>
          ),
          code: at('schema.sql', 'Dùng token: MỘT câu lệnh', 'RETURNING user_id;'),
          log: log.ok('tx A: UPDATE 1 · tx B: chờ khoá → kiểm lại WHERE → UPDATE 0'),
        },
        (s) => {
          s.card = { title: 'Hai request song song, cùng token', tone: 'ok', lines: [L('tx A  UPDATE … used_at IS NULL → khoá, 1'), L('tx B  UPDATE …  (chờ A commit)'), L('tx A  COMMIT'), L('tx B  kiểm lại WHERE: used_at ≠ NULL → 0 dòng', 'ok'), L(''), L('SELECT rồi UPDATE riêng → cả hai thắng', 'danger')] };
        },
      );
      outcome = { text: 'link chỉ dùng được một lần, trong 30 phút', tone: 'ok' };
    } else {
      outcome = { text: 'link cũ dùng được mãi mãi', tone: 'danger' };
    }
  }

  /* ---------- Kết ---------- */
  r.step(
    {
      title: 'So sánh hai cách',
      note: (
        <p>
          Mười điều kiện ở bảng bên phải, mỗi điều kiện chặn một đòn cụ thể. Cách ngây thơ "chạy được": người dùng thật vẫn đổi được mật khẩu, test
          thủ công vẫn xanh. Mọi lỗ hổng đều chỉ lộ ra khi có người cố ý.
        </p>
      ),
      code: at('schema.sql', 'CREATE TABLE password_resets', 'used_at     timestamptz'),
      log: log.app(`${MODE_LABEL[mode]}: ${SAFE ? 10 : 0}/10 điều kiện đạt`),
    },
    (s) => {
      s.card = {
        title: 'Ngây thơ → an toàn',
        tone: SAFE ? 'ok' : 'danger',
        lines: [
          L('md5(email+giờ)     → 32 byte CSPRNG'),
          L('token thô trong DB → sha256(token)'),
          L('dùng mãi           → 30 phút, UPDATE nguyên tử'),
          L('404 "không tồn tại" → 202 như nhau, job nền'),
          L('https:// + Host    → BASE_URL cấu hình'),
          L('script bên thứ ba  → no-referrer, CSP'),
          L('giữ phiên cũ       → huỷ phiên + refresh token'),
          L('im lặng            → email "vừa đổi mật khẩu"'),
        ],
      };
    },
  );
  r.step(
    {
      title: `Tổng kết: ${MODE_LABEL[mode]} trước đòn "${ATTACK_LABEL[attack]}"`,
      note: (
        <>
          <p>
            Kết quả: <b>{outcome.text}</b>. Luồng quên mật khẩu an toàn gồm: token 32 byte từ CSPRNG, DB chỉ lưu hash kèm hạn 30 phút; phản hồi
            giống hệt nhau và gửi mail ở job nền; rate limit theo email và IP; link từ BASE_URL; trang reset không để token lọt qua Referer; tiêu
            token bằng một câu UPDATE có điều kiện; đổi mật khẩu bằng argon2id rồi huỷ mọi phiên và báo cho người dùng.
          </p>
          <p>
            Thử đổi <b>Cách làm</b> và <b>Tấn công</b> trong Inputs: cùng một luồng "chạy được", mỗi đòn khai thác một lỗ khác nhau. Câu hỏi tự
            kiểm tra: vì sao token đặt lại chỉ cần SHA-256, còn mật khẩu phải dùng argon2id?
          </p>
        </>
      ),
      log: outcome.tone === 'ok' ? log.ok(`kết quả: ${outcome.text}`) : log.warn(`kết quả: ${outcome.text}`),
    },
    (s) => {
      s.verdict = { text: outcome.text, tone: outcome.tone };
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

function Panel({ title, tone, children }: { title: ReactNode; tone: Tone; children: ReactNode }) {
  return (
    <div className={`minitable tone-${tone}`} style={{ height: '100%', boxSizing: 'border-box' }}>
      <div className="minitable-title">{title}</div>
      {children}
    </div>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const mode: Mode = MODES.includes(inputs.mode as Mode) ? (inputs.mode as Mode) : 'safe';
  const attack: Attack = ATTACKS.includes(inputs.attack as Attack) ? (inputs.attack as Attack) : 'dbleak';
  const vis = s.msgs.slice(-WIN);
  const last = s.msgs[s.msgs.length - 1]?.id;
  const cell: CSSProperties = { padding: '2px 6px', whiteSpace: 'nowrap' };
  return (
    <Stage label="Quên mật khẩu: token đặt lại an toàn">
      <Box x={LX.U - 62} y={14} w={124} h={50} title="Lan" sub="trình duyệt + email" tone="app" />
      <Box x={LX.A - 62} y={14} w={124} h={50} title="API server" sub={MODE_LABEL[mode]} tone={mode === 'safe' ? 'kernel' : 'danger'} />
      <Box x={LX.D - 62} y={14} w={124} h={50} title="Postgres" sub="password_resets" tone="hw" />
      <Box x={LX.X - 62} y={14} w={124} h={50} title="Kẻ tấn công" sub={X_SUB[attack]} tone="danger" dim={!s.xOn} dashed />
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

      {/* Bảng password_resets */}
      <Html x={598} y={14} w={346} h={112}>
        <div className={`minitable tone-${mode === 'safe' ? 'hw' : 'danger'}`} style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">password_resets (thứ kẻ đọc DB thấy)</div>
          <table>
            <thead>
              <tr>
                <th style={cell}>user</th>
                <th style={cell}>{mode === 'safe' ? 'token_hash' : 'token'}</th>
                <th style={cell}>hết hạn</th>
                <th style={cell}>đã dùng</th>
              </tr>
            </thead>
            <tbody>
              {s.rows.length === 0 ? (
                <tr>
                  <td colSpan={4} className="minitable-empty">
                    (trống)
                  </td>
                </tr>
              ) : (
                s.rows.map((x) => (
                  <tr key={x.user} className={x.hl ? 'is-hl' : undefined}>
                    <td style={cell}>{x.user}</td>
                    <td style={{ ...cell, fontFamily: 'var(--mono)', fontSize: 10.5, color: x.bad ? 'var(--c-danger)' : undefined }}>{x.tok}</td>
                    <td style={{ ...cell, color: x.exp === '∞' ? 'var(--c-danger)' : undefined }}>{x.exp}</td>
                    <td style={cell}>{x.used}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Html>

      {/* Thẻ chi tiết */}
      <Html x={598} y={134} w={346} h={176}>
        {s.card ? (
          <Panel title={s.card.title} tone={s.card.tone}>
            <div style={{ padding: '3px 8px' }}>
              {s.card.lines.map((l, i) => (
                <div key={i} style={{ ...mono11, minHeight: 16, color: l.tone ? `var(--c-${l.tone})` : undefined }}>
                  {l.t}
                </div>
              ))}
            </div>
          </Panel>
        ) : (
          <Panel title="Chi tiết" tone="muted">
            <div style={{ padding: '6px 8px', color: 'var(--muted)' }}>(chưa có)</div>
          </Panel>
        )}
      </Html>

      {/* Mười điều kiện */}
      <Html x={598} y={318} w={346} h={214}>
        <Panel title="10 điều kiện của luồng an toàn" tone={mode === 'safe' ? 'ok' : 'danger'}>
          <div style={{ padding: '2px 8px' }}>
            {CHECKS.map((c) => {
              const v = s.checks[c.k];
              const tone = v === undefined ? 'muted' : v ? 'ok' : 'danger';
              return (
                <div key={c.k} style={{ display: 'flex', gap: 6, alignItems: 'center', height: 18, fontSize: 13.5, color: `var(--c-${tone})`, opacity: v === undefined ? 0.6 : 1, whiteSpace: 'nowrap' }}>
                  <span style={{ width: 14, fontWeight: 700 }}>{v === undefined ? '·' : v ? '✓' : '✗'}</span>
                  <span>{c.t}</span>
                </div>
              );
            })}
          </div>
        </Panel>
      </Html>

      {/* Trạng thái */}
      <Html x={14} y={442} w={570} h={90}>
        <div className={`minitable tone-${s.verdict?.tone ?? 'muted'}`} style={{ height: '100%', boxSizing: 'border-box', padding: '6px 10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontFamily: 'var(--mono)', fontSize: 12.5, fontWeight: 700, whiteSpace: 'nowrap' }}>⚙ {MODE_LABEL[mode]}</span>
            <span style={{ color: 'var(--muted)', whiteSpace: 'nowrap' }}>đòn: {ATTACK_LABEL[attack]}</span>
            {s.verdict && <span style={{ marginLeft: 'auto', fontWeight: 700, color: `var(--c-${s.verdict.tone})`, whiteSpace: 'nowrap' }}>{s.verdict.text}</span>}
          </div>
          <div style={{ marginTop: 8, color: s.gain ? `var(--c-${s.gain.tone})` : 'var(--muted)', whiteSpace: 'nowrap', overflow: 'hidden' }}>
            {s.gain ? s.gain.text : s.xOn ? 'Kẻ tấn công đang thử…' : 'Kẻ tấn công chưa ra tay.'}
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
      <h2>Vì sao luồng quên mật khẩu hay là chỗ hở</h2>
      <p>
        Đó là con đường duy nhất vào tài khoản <b>không cần mật khẩu</b>. Nó chạm vào nhiều hệ thống (DB, email, trình duyệt, proxy), được viết
        một lần lúc ra mắt rồi ít ai xem lại, và lúc test thủ công thì cách nào cũng "chạy". Kết quả: rất nhiều vụ chiếm tài khoản không bẻ mật
        khẩu nào cả, chỉ đi qua cửa này.
      </p>

      <h2>Luồng an toàn</h2>
      <ol>
        <li>
          <b>POST /password/forgot</b>: chuẩn hoá email, rate limit theo email (≈ 3/giờ) và IP, ghi job, trả <b>202 cùng một câu</b> cho mọi trường
          hợp. Không tra user trong request.
        </li>
        <li>
          <b>Worker</b>: tra user (không có thì thôi), sinh token 32 byte từ CSPRNG, lưu <code>sha256(token)</code> + <code>user_id</code> +{' '}
          <code>expires_at</code> (15–30 phút), gửi link dựng từ <code>BASE_URL</code>.
        </li>
        <li>
          <b>GET /reset</b>: <code>Referrer-Policy: no-referrer</code>, <code>Cache-Control: no-store</code>, không script bên thứ ba (hoặc đặt token
          trong fragment <code>#token=…</code>).
        </li>
        <li>
          <b>POST /password/reset</b>, trong một transaction: <code>UPDATE … SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL AND
          expires_at &gt; now() RETURNING user_id</code>; kiểm độ mạnh mật khẩu mới; băm argon2id; xoá session, thu hồi refresh token, vô hiệu
          các link khác; ghi job email "mật khẩu vừa đổi".
        </li>
      </ol>
      <pre>
        <code>{SCHEMA}</code>
      </pre>

      <h2>Ngây thơ vs an toàn</h2>
      <table>
        <thead>
          <tr>
            <th>Chỗ</th>
            <th>Ngây thơ</th>
            <th>Hậu quả</th>
            <th>An toàn</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Sinh token</td>
            <td>md5(email + thời gian), số 6 chữ số, UUID v1</td>
            <td>Đoán được, dò được</td>
            <td>32 byte CSPRNG</td>
          </tr>
          <tr>
            <td>Lưu</td>
            <td>Token nguyên văn</td>
            <td>Lộ DB = chiếm mọi tài khoản đang có link</td>
            <td>sha256(token)</td>
          </tr>
          <tr>
            <td>Vòng đời</td>
            <td>Không hạn, dùng nhiều lần</td>
            <td>Link cũ trong log/hộp thư là chìa khoá vĩnh viễn</td>
            <td>15–30 phút, UPDATE nguyên tử</td>
          </tr>
          <tr>
            <td>Phản hồi</td>
            <td>404 "Email không tồn tại", SMTP đồng bộ</td>
            <td>Dò được ai là khách hàng</td>
            <td>202 như nhau, job nền</td>
          </tr>
          <tr>
            <td>Link</td>
            <td>https:// + Host header</td>
            <td>Email thật chứa link về domain kẻ tấn công</td>
            <td>BASE_URL cấu hình</td>
          </tr>
          <tr>
            <td>Sau khi đổi</td>
            <td>Giữ phiên, không báo</td>
            <td>Kẻ đang trong tài khoản vẫn ở lại</td>
            <td>Huỷ phiên + email thông báo</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Hash token bằng SHA-256 là yếu, phải dùng bcrypt"</b>: không cần. Token 256 bit ngẫu nhiên không có từ điển để dò; hàm băm chậm chỉ
          cần cho bí mật ít khả năng như mật khẩu. SHA-256 còn cho tra trực tiếp bằng chỉ mục.
        </li>
        <li>
          <b>"Thông báo chung là đủ chống dò email"</b>: thời gian phản hồi vẫn lộ nếu nhánh có tài khoản làm thêm việc (SMTP, băm). Đưa việc đó
          ra job nền. Và đừng quên trang đăng ký, trang đăng nhập cũng có thể lộ y hệt.
        </li>
        <li>
          <b>SELECT rồi UPDATE</b> để kiểm và tiêu token: hai request song song đều qua. Dùng một câu UPDATE có điều kiện.
        </li>
        <li>
          <b>Tin <code>X-Forwarded-Host</code></b> hoặc Host trong mọi request: chỉ tin header từ proxy của mình, và dựng URL tuyệt đối từ cấu hình.
        </li>
        <li>
          <b>Gửi mật khẩu mới qua email</b> thay vì link: mật khẩu nằm nguyên văn trong hộp thư mãi mãi.
        </li>
        <li>
          <b>Token sống 24 giờ hoặc vài ngày "cho tiện"</b>: cửa sổ tấn công dài ra vô ích. 15–30 phút là đủ cho người thật.
        </li>
        <li>
          <b>Đăng nhập luôn sau khi đặt lại</b> mà không hỏi gì thêm khi tài khoản bật 2FA: link reset trở thành cách vượt 2FA. Sau khi đổi, vẫn
          yêu cầu bước 2FA.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`# Thử Host header poisoning trên môi trường test của bạn
curl -s -X POST https://staging.shop.vn/password/forgot \\
  -H 'Host: evil.example' -H 'Content-Type: application/json' \\
  -d '{"email":"test@shop.vn"}'
# rồi xem link trong email test (Mailpit/MailHog)

# So thời gian phản hồi giữa email có và không có tài khoản
for e in test@shop.vn khongco@mail.vn; do
  curl -s -o /dev/null -w "$e %{http_code} %{time_total}s\\n" -X POST \\
    -H 'Content-Type: application/json' -d "{\\"email\\":\\"$e\\"}" https://staging.shop.vn/password/forgot
done

-- Token nào đang còn hiệu lực?
SELECT user_id, created_at, expires_at FROM password_resets
 WHERE used_at IS NULL AND expires_at > now();

# Header của trang reset
curl -sI 'https://staging.shop.vn/reset?token=x' | grep -i -E 'referrer-policy|cache-control'`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/password-hashing">Lưu mật khẩu</a>, <a href="#/lesson/otp-login">Đăng nhập OTP</a>,{' '}
        <a href="#/lesson/crypto-basics">Hash, HMAC & chữ ký</a>, <a href="#/lesson/auth-session-jwt">Session vs JWT</a>,{' '}
        <a href="#/lesson/rate-limiting">Rate limiting</a>, <a href="#/lesson/job-queue-db">Job queue trên DB</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'password-reset',
  section: 'capstone',
  order: 919,
  level: 'Junior',
  title: 'Quên mật khẩu: token đặt lại an toàn',
  short: 'Quên mật khẩu',
  summary:
    'Gửi link đặt lại mật khẩu qua email: token ngẫu nhiên đủ dài, chỉ lưu hash, có hạn, dùng một lần, không để lộ email có tồn tại hay không, và đăng xuất mọi phiên sau khi đổi.',
  code: [
    { name: 'forgot', lang: 'go', source: '', variants: FORGOT, caption: 'Cách an toàn: nhận yêu cầu + job gửi link' },
    { name: 'reset', lang: 'go', source: '', variants: RESET, caption: 'Cách an toàn: trang reset + tiêu token nguyên tử' },
    { name: 'naive', lang: 'go', source: '', variants: NAIVE, caption: 'Cách ngây thơ (đừng làm theo)' },
    { name: 'schema.sql', lang: 'sql', source: SCHEMA, caption: 'Bảng password_resets (PostgreSQL)' },
  ],
  inputs: [
    {
      key: 'mode',
      label: 'Cách làm',
      type: 'select',
      options: [
        { value: 'naive', label: 'Ngây thơ' },
        { value: 'safe', label: 'An toàn' },
      ],
    },
    {
      key: 'attack',
      label: 'Tấn công',
      type: 'select',
      options: [
        { value: 'dbleak', label: 'Lộ bảng DB' },
        { value: 'enum', label: 'Dò email tồn tại' },
        { value: 'host', label: 'Giả Host header' },
        { value: 'reuse', label: 'Dùng lại link cũ' },
      ],
    },
  ],
  defaults: { mode: 'safe', attack: 'dbleak' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Lan / email' },
    { tone: 'kernel', label: 'API server' },
    { tone: 'hw', label: 'Postgres' },
    { tone: 'dns', label: 'Token bí mật' },
    { tone: 'ok', label: 'Điều kiện đạt / bị chặn' },
    { tone: 'danger', label: 'Kẻ tấn công / lỗ hổng' },
  ],
};

export default lesson;
