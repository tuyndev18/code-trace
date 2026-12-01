import type { CSSProperties } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Mover, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Attack = 'none' | 'leak' | 'csrf';
type Lane = 'B' | 'C' | 'G' | 'X';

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
interface Chip {
  t: string;
  tone: Tone;
}
interface SessRow {
  who: string;
  state: string;
  verifier: string;
  tone?: Tone;
}
interface CodeRow {
  code: string;
  user: string;
  challenge: string;
  st: string;
  tone?: Tone;
}
interface S {
  msgs: Msg[];
  card: { title: string; tone: Tone; lines: Line[] } | null;
  sess: SessRow[];
  codes: CodeRow[];
  holds: Record<'B' | 'C' | 'X', Chip[]>;
  checks: { t: string; ok: boolean }[];
  verdict: { text: string; tone: Tone } | null;
  xOn: boolean;
}

/* Giá trị thật: verifier ngẫu nhiên, challenge = BASE64URL(SHA256(verifier)) */
const STATE_V = 'ZZ-1XylTdhZaUaZL';
const STATE_A = 'HkqLJE7YrAa7jGOY';
const VER_V = 'aX8mzG8XfbEZ44XECs5nSBRvfQOz03w34kYii4IBVI4';
const CH_V = 'Ge-ml9c8ZL_UOru7aRMKi5FewU04Wfio2MqD1swdOsc';
const VER_A = 'OvUT1Hn3CJkx7tcm071yIiCfUUmWqvA7oOz4_4uzKgQ';
const CH_A = 'U2yQxShSof_-I-7opkd_44dPWOUMlGxruK1F7bLlmtg';
const CODE_V = '4/0AeaYSHBq7c';
const CODE_A = '4/0AdQt8qhX2m';
const CLIENT_ID = 'shop-vn.apps.googleusercontent.com';
const sh = (v: string, n = 8) => v.slice(0, n) + '…';

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'client.go',
    source: `// client.go: backend của shop.vn, OAuth client "confidential" (x/oauth2 + coreos/go-oidc + scs)
var conf = &oauth2.Config{ClientID: clientID, ClientSecret: clientSecret, Endpoint: google.Endpoint,
	RedirectURL: "https://shop.vn/callback", Scopes: []string{oidc.ScopeOpenID, "email", "profile"}}
var idVerifier = provider.Verifier(&oidc.Config{ClientID: clientID}) // provider: discovery của accounts.google.com

app.Get("/login/google", func(w http.ResponseWriter, r *http.Request) { «login»
	state := rand.Text()                  // crypto/rand, chống CSRF «gen»
	verifier := oauth2.GenerateVerifier() // PKCE: bí mật của lần đăng nhập này «gen»
	nonce := rand.Text()                  // gắn ID token với phiên này «gen»
	sessions.Put(r.Context(), "oauth", OAuthTx{state, verifier, nonce}) // lưu phía server «gen»
	http.Redirect(w, r, conf.AuthCodeURL(state, oidc.Nonce(nonce),
		oauth2.S256ChallengeOption(verifier)), http.StatusFound) // chỉ gửi đi bản hash (S256) «gen»
})

app.Get("/callback", func(w http.ResponseWriter, r *http.Request) { «callback»
	saved, ok := sessions.Pop(r.Context(), "oauth").(OAuthTx) // dùng một lần rồi xoá «saved»
	if !ok || r.URL.Query().Get("state") != saved.State { «stateCheck»
		http.Error(w, "state không khớp", http.StatusBadRequest) «stateCheck»
		return
	}
	tok, err := conf.Exchange(r.Context(), r.URL.Query().Get("code"), // back-channel, kèm client_secret «exchange»
		oauth2.VerifierOption(saved.Verifier)) // code_verifier «exchange»
	if err != nil { // vd invalid_grant «tokErr»
		http.Error(w, err.Error(), http.StatusUnauthorized) «tokErr»
		return
	}
	idTok, err := idVerifier.Verify(r.Context(), tok.Extra("id_token").(string)) // chữ ký (JWKS) + iss/aud/exp «verifyId»
	if err != nil || idTok.Nonce != saved.Nonce { // nonce «verifyId»
		http.Error(w, "id_token không hợp lệ", http.StatusUnauthorized)
		return
	}
	var c struct{ Email string }
	idTok.Claims(&c)
	user := db.UpsertUser(r.Context(), idTok.Issuer, idTok.Subject, c.Email) «user»
	sessions.RenewToken(r.Context()) // session id MỚI: chống fixation «user»
	sessions.Put(r.Context(), "userId", user.ID) «user»
	http.Redirect(w, r, "/", http.StatusFound) «user»
})

func getGoogleProfile(ctx context.Context, tok *oauth2.Token) (*http.Response, error) { // gọi API (resource server) «userinfo»
	return conf.Client(ctx, tok).Get("https://openidconnect.googleapis.com/v1/userinfo") // tự gắn Authorization: Bearer «userinfo»
}
`,
  },
  node: {
    file: 'client.ts',
    source: `// client.ts: backend của shop.vn, OAuth client "confidential" (Express + express-session + jose)
const GOOGLE_JWKS = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

app.get("/login/google", (req, res) => { «login»
  const state = b64url(crypto.randomBytes(16));      // chống CSRF «gen»
  const verifier = b64url(crypto.randomBytes(32));   // PKCE: bí mật của lần đăng nhập này «gen»
  const challenge = b64url(sha256(verifier));        // chỉ gửi đi bản hash «gen»
  const nonce = b64url(crypto.randomBytes(16));      // gắn ID token với phiên này «gen»
  req.session.oauth = { state, verifier, nonce };    // lưu phía server «gen»
  res.redirect("https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
    response_type: "code", client_id: CLIENT_ID, redirect_uri: "https://shop.vn/callback",
    scope: "openid email profile", state, nonce,
    code_challenge: challenge, code_challenge_method: "S256",
  }));
});

app.get("/callback", async (req, res) => { «callback»
  const saved = req.session.oauth;                    // dùng một lần rồi xoá «saved»
  delete req.session.oauth; «saved»
  if (!saved || req.query.state !== saved.state) «stateCheck»
    return res.status(400).send("state không khớp"); «stateCheck»
  const r = await fetch("https://oauth2.googleapis.com/token", {  // back-channel «exchange»
    method: "POST", «exchange»
    body: new URLSearchParams({ «exchange»
      grant_type: "authorization_code", code: String(req.query.code), «exchange»
      redirect_uri: "https://shop.vn/callback", «exchange»
      client_id: CLIENT_ID, client_secret: CLIENT_SECRET, «exchange»
      code_verifier: saved.verifier, «exchange»
    }), «exchange»
  });
  const tok = await r.json();         // { access_token, id_token, expires_in, ... } «tokErr»
  if (!r.ok) return res.status(401).send(tok.error);  // vd invalid_grant «tokErr»
  const { payload: claims } = await jwtVerify(tok.id_token, GOOGLE_JWKS, { // chữ ký (JWKS) + exp «verifyId»
    issuer: "https://accounts.google.com", audience: CLIENT_ID });           // iss/aud «verifyId»
  if (claims.nonce !== saved.nonce) return res.status(401).send("nonce không khớp"); «verifyId»
  const user = await db.upsertUser({ iss: claims.iss, sub: claims.sub, email: claims.email }); «user»
  req.session.regenerate(() => { req.session.userId = user.id; res.redirect("/"); }); // session id MỚI «user»
});

async function getGoogleProfile(accessToken: string) { // gọi API (resource server) «userinfo»
  const r = await fetch("https://openidconnect.googleapis.com/v1/userinfo", «userinfo»
    { headers: { Authorization: \`Bearer \${accessToken}\` } }); «userinfo»
  return r.json();
}
`,
  },
  java: {
    file: 'GoogleLoginController.java',
    source: `// GoogleLoginController.java: backend shop.vn, OAuth client "confidential" (Spring Boot + Nimbus OAuth SDK)
// (Spring Security oauth2Login() làm sẵn các bước này; ở đây viết tay để thấy từng bước)
@GetMapping("/login/google") «login»
RedirectView login(HttpSession session) {
  var state = new State();                // chống CSRF «gen»
  var verifier = new CodeVerifier();      // PKCE: bí mật của lần đăng nhập này «gen»
  var nonce = new Nonce();                // gắn ID token với phiên này «gen»
  session.setAttribute("oauth", new OAuthTx(state, verifier, nonce)); // lưu phía server «gen»
  URI url = new AuthenticationRequest.Builder(ResponseType.CODE, new Scope("openid", "email", "profile"),
          CLIENT_ID, REDIRECT_URI).endpointURI(GOOGLE_AUTH).state(state).nonce(nonce)
      .codeChallenge(verifier, CodeChallengeMethod.S256).build().toURI(); // chỉ gửi đi bản hash «gen»
  return new RedirectView(url.toString());
}

@GetMapping("/callback") «callback»
RedirectView callback(@RequestParam String code, @RequestParam String state, HttpServletRequest req) throws Exception {
  var saved = (OAuthTx) req.getSession().getAttribute("oauth"); // dùng một lần rồi xoá «saved»
  req.getSession().removeAttribute("oauth"); «saved»
  if (saved == null || !saved.state().getValue().equals(state)) «stateCheck»
    throw new ResponseStatusException(BAD_REQUEST, "state không khớp"); «stateCheck»
  var tokenReq = new TokenRequest(GOOGLE_TOKEN, new ClientSecretPost(CLIENT_ID, CLIENT_SECRET), // back-channel «exchange»
      new AuthorizationCodeGrant(new AuthorizationCode(code), REDIRECT_URI, saved.verifier())); // + code_verifier «exchange»
  var resp = OIDCTokenResponseParser.parse(tokenReq.toHTTPRequest().send()); «exchange»
  if (!resp.indicatesSuccess())           // vd invalid_grant «tokErr»
    throw new ResponseStatusException(UNAUTHORIZED, resp.toErrorResponse().getErrorObject().getCode()); «tokErr»
  var tokens = ((OIDCTokenResponse) resp.toSuccessResponse()).getOIDCTokens();
  var claims = idTokenValidator.validate(tokens.getIDToken(), saved.nonce()); // chữ ký (JWKS) + iss/aud/exp/nonce «verifyId»
  var user = users.upsert(claims.getIssuer().getValue(), claims.getSubject().getValue(), claims.getStringClaim("email")); «user»
  req.getSession().invalidate();                          // session id MỚI: chống fixation «user»
  req.getSession(true).setAttribute("userId", user.id()); «user»
  return new RedirectView("/"); «user»
}

Map<?, ?> getGoogleProfile(String accessToken) {          // gọi API (resource server) «userinfo»
  return rest.get().uri("https://openidconnect.googleapis.com/v1/userinfo") «userinfo»
      .headers(h -> h.setBearerAuth(accessToken)).retrieve().body(Map.class); «userinfo»
}
// idTokenValidator = new IDTokenValidator(new Issuer("https://accounts.google.com"), CLIENT_ID, JWSAlgorithm.RS256, GOOGLE_JWKS_URL)
`,
  },
  csharp: {
    file: 'GoogleLogin.cs',
    source: `// GoogleLogin.cs: backend shop.vn, OAuth client "confidential" (ASP.NET Core + Duende.IdentityModel)
// (AddOpenIdConnect() làm sẵn các bước này; ở đây viết tay để thấy từng bước)
static string Rand(int n) => Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(n));

app.MapGet("/login/google", (HttpContext http) => «login»
{
    var state = Rand(16);                 // chống CSRF «gen»
    var verifier = Rand(32);              // PKCE: bí mật của lần đăng nhập này «gen»
    var challenge = Base64Url.EncodeToString(SHA256.HashData(Encoding.ASCII.GetBytes(verifier))); // chỉ gửi đi bản hash «gen»
    var nonce = Rand(16);                 // gắn ID token với phiên này «gen»
    http.Session.SetString("oauth", JsonSerializer.Serialize(new OAuthTx(state, verifier, nonce))); // lưu phía server «gen»
    return Results.Redirect(new RequestUrl("https://accounts.google.com/o/oauth2/v2/auth").CreateAuthorizeUrl(
        clientId: ClientId, responseType: "code", redirectUri: "https://shop.vn/callback", scope: "openid email profile",
        state: state, nonce: nonce, codeChallenge: challenge, codeChallengeMethod: "S256"));
});

app.MapGet("/callback", async (string code, string state, HttpContext http, HttpClient client) => «callback»
{
    var saved = JsonSerializer.Deserialize<OAuthTx>(http.Session.GetString("oauth") ?? "null"); // dùng một lần rồi xoá «saved»
    http.Session.Remove("oauth"); «saved»
    if (saved is null || state != saved.State) «stateCheck»
        return Results.BadRequest("state không khớp"); «stateCheck»
    var tok = await client.RequestAuthorizationCodeTokenAsync(new AuthorizationCodeTokenRequest // back-channel «exchange»
    {
        Address = "https://oauth2.googleapis.com/token", ClientId = ClientId, ClientSecret = ClientSecret, «exchange»
        Code = code, RedirectUri = "https://shop.vn/callback", CodeVerifier = saved.Verifier, «exchange»
    });
    if (tok.IsError) return Results.Unauthorized(); // tok.Error, vd invalid_grant «tokErr»
    var v = await new JsonWebTokenHandler().ValidateTokenAsync(tok.IdentityToken, new TokenValidationParameters «verifyId»
    {
        ValidIssuer = "https://accounts.google.com", ValidAudience = ClientId, «verifyId»
        ConfigurationManager = googleOidcConfig, // JWKS lấy từ discovery «verifyId»
    });
    if (!v.IsValid || (string)v.Claims["nonce"] != saved.Nonce) return Results.Unauthorized(); «verifyId»
    var user = await db.UpsertUser((string)v.Claims["iss"], (string)v.Claims["sub"], (string)v.Claims["email"]); «user»
    await http.SignInAsync(new ClaimsPrincipal(new ClaimsIdentity( // cookie đăng nhập MỚI: chống fixation «user»
        [new Claim("uid", user.Id.ToString())], CookieAuthenticationDefaults.AuthenticationScheme))); «user»
    return Results.Redirect("/"); «user»
});

static async Task<JsonElement?> GetGoogleProfile(HttpClient client, string accessToken) => // gọi API (resource server) «userinfo»
    (await client.GetUserInfoAsync(new UserInfoRequest «userinfo»
        { Address = "https://openidconnect.googleapis.com/v1/userinfo", Token = accessToken })).Json; // Bearer «userinfo»
`,
  },
  rust: {
    file: 'client.rs',
    source: `// client.rs: backend shop.vn, OAuth client "confidential" (axum + openidconnect + tower-sessions)
async fn login(State(app): State<App>, session: Session) -> ApiResult<Redirect> { «login»
    let (challenge, verifier) = PkceCodeChallenge::new_random_sha256(); // PKCE: gửi hash, giữ verifier «gen»
    let (url, state, nonce) = app.oidc «gen»
        .authorize_url(CoreAuthenticationFlow::AuthorizationCode, CsrfToken::new_random, Nonce::new_random) // state chống CSRF + nonce «gen»
        .add_scope(Scope::new("email".into())).add_scope(Scope::new("profile".into())) // openid có sẵn
        .set_pkce_challenge(challenge)
        .url();
    session.insert("oauth", OAuthTx { state, verifier, nonce }).await?; // lưu phía server «gen»
    Ok(Redirect::to(url.as_str()))
}

async fn callback(State(app): State<App>, session: Session, Query(q): Query<CallbackQuery>) -> ApiResult<Redirect> { «callback»
    let saved: Option<OAuthTx> = session.remove("oauth").await?;     // dùng một lần rồi xoá «saved»
    let Some(saved) = saved.filter(|s| s.state.secret() == &q.state) else { «stateCheck»
        return Err(ApiError::bad_request("state không khớp")); «stateCheck»
    };
    let tok = app.oidc.exchange_code(AuthorizationCode::new(q.code))? // back-channel, kèm client_secret «exchange»
        .set_pkce_verifier(saved.verifier) // code_verifier «exchange»
        .request_async(&app.http).await «exchange»
        .map_err(|e| ApiError::unauthorized(e.to_string()))?;          // vd invalid_grant «tokErr»
    let id_token = tok.id_token().ok_or(ApiError::unauthorized("thiếu id_token"))?;
    let claims = id_token.claims(&app.oidc.id_token_verifier(), &saved.nonce)?; // chữ ký (JWKS) + iss/aud/exp/nonce «verifyId»
    let email = claims.email().map(|e| e.as_str());
    let user = app.db.upsert_user(claims.issuer().as_str(), claims.subject().as_str(), email).await?; «user»
    session.cycle_id().await?;                                         // session id MỚI: chống fixation «user»
    session.insert("user_id", user.id).await?; «user»
    Ok(Redirect::to("/")) «user»
}

async fn get_google_profile(app: &App, access_token: &str) -> reqwest::Result<Value> { // gọi API (resource server) «userinfo»
    app.http.get("https://openidconnect.googleapis.com/v1/userinfo").bearer_auth(access_token) «userinfo»
        .send().await?.json().await
}
`,
  },
};

const FLOW = `# flow.txt: các message trên dây (rút gọn)

# (1) Trình duyệt → Google: FRONT-CHANNEL, mọi thứ nằm trên URL
GET https://accounts.google.com/o/oauth2/v2/auth
    ?response_type=code&client_id=${CLIENT_ID}
    &redirect_uri=https://shop.vn/callback&scope=openid%20email%20profile
    &state=${STATE_V}&nonce=n-8Xq2pL
    &code_challenge=${CH_V}
    &code_challenge_method=S256

# (2) Google → trình duyệt → shop.vn: FRONT-CHANNEL
HTTP/1.1 302 Found
Location: https://shop.vn/callback?code=${CODE_V}…&state=${STATE_V}

# (3) shop.vn → Google: BACK-CHANNEL, server nói chuyện với server qua TLS
POST https://oauth2.googleapis.com/token
grant_type=authorization_code&code=${CODE_V}…
&redirect_uri=https://shop.vn/callback&client_id=…&client_secret=GOCSPX-…
&code_verifier=${VER_V}

# (4) Google → shop.vn
{ "access_token": "ya29.a0AfB_…", "expires_in": 3599, "token_type": "Bearer",
  "scope": "openid email profile", "id_token": "eyJhbGciOiJSUzI1NiIs…" }

# (5) shop.vn → API (resource server)
GET https://openidconnect.googleapis.com/v1/userinfo
Authorization: Bearer ya29.a0AfB_…
`;

const SRC: Record<string, string> = { 'flow.txt': FLOW };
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
const L = (t: string, tone?: Tone): Line => ({ t, tone });
const chip = (t: string, tone: Tone): Chip => ({ t, tone });

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const attack: Attack = inputs.attack === 'leak' ? 'leak' : inputs.attack === 'csrf' ? 'csrf' : 'none';
  const pkce = inputs.pkce !== false;
  const stOn = inputs.state !== false;
  const nonceOn = inputs.nonce !== false;

  const r = recorder<S>({
    msgs: [],
    card: null,
    sess: [],
    codes: [],
    holds: { B: [], C: [chip('secret', 'kernel')], X: [] },
    checks: [],
    verdict: null,
    xOn: false,
  });
  const s = r.state;
  let mid = 0;
  const send = (from: Lane, to: Lane, text: string, tone: Tone) => {
    s.msgs.push({ id: `m${mid++}`, from, to, text, tone });
    if (from === 'X' || to === 'X') s.xOn = true;
  };
  const hold = (who: 'B' | 'C' | 'X', t: string, tone: Tone) => {
    if (!s.holds[who].some((c) => c.t === t)) s.holds[who].push(chip(t, tone));
  };
  const authUrl = (state: string, ch: string): Line[] => [
    L('https://accounts.google.com/o/oauth2/v2/auth', 'net'),
    L('?response_type=code&nonce=n-8Xq2pL'),
    L(`&client_id=${CLIENT_ID}`),
    L('&redirect_uri=https://shop.vn/callback'),
    L('&scope=openid email profile'),
    stOn ? L(`&state=${state}`, 'app') : L('(không có state)', 'danger'),
    pkce ? L(`&code_challenge=${sh(ch, 30)}`, 'dns') : L('(không có code_challenge)', 'danger'),
    ...(pkce ? [L('&code_challenge_method=S256', 'dns')] : []),
  ];

  /* ---------- 1. Mở đầu ---------- */
  r.step({
    title: 'Đăng nhập bằng Google: bốn vai trong OAuth 2.0',
    note: (
      <>
        <p>
          shop.vn muốn cho người dùng bấm "Đăng nhập bằng Google" thay vì tạo mật khẩu mới. Nguyên tắc vàng: <b>shop.vn không bao giờ thấy mật
          khẩu Google</b>. Nó chỉ nhận một token do Google cấp, với quyền hạn giới hạn mà người dùng đã đồng ý.
        </p>
        <p>
          Bốn vai: <b>resource owner</b> (người dùng), <b>client</b> (shop.vn, có backend giữ client_secret), <b>authorization server</b>{' '}
          (accounts.google.com, cấp token) và <b>resource server</b> (API của Google). OAuth 2.0 lo việc <b>uỷ quyền</b>;{' '}
          <b>OpenID Connect</b> (OIDC) thêm lớp <b>đăng nhập</b> bằng ID token.
        </p>
        {attack !== 'none' && (
          <p>
            Kịch bản lần này: <b>{attack === 'leak' ? 'authorization code bị lộ' : 'CSRF: kẻ tấn công ép nạn nhân đăng nhập vào tài khoản của hắn'}</b>
            , PKCE {pkce ? 'bật' : 'tắt'}, kiểm state {stOn ? 'bật' : 'tắt'}, kiểm nonce {nonceOn ? 'bật' : 'tắt'}.
          </p>
        )}
      </>
    ),
    code: 'client:@login',
    log: log.app(`flow: authorization code${pkce ? ' + PKCE' : ''}${stOn ? ' + state' : ''}, tấn công: ${attack}`),
  }, (st) => {
    st.card = {
      title: 'Ai là ai',
      tone: 'muted',
      lines: [
        L('resource owner   người dùng (an@gmail.com)', 'app'),
        L('client           shop.vn (backend có secret)', 'kernel'),
        L('authorization    accounts.google.com', 'net'),
        L('  server         → cấp code, token'),
        L('resource server  API của Google (userinfo...)', 'net'),
        L(''),
        L('OAuth 2.0 = uỷ quyền (access token)'),
        L('OIDC      = đăng nhập (ID token: bạn là ai)', 'dns'),
      ],
    };
  });

  /* ================= CSRF: kẻ tấn công đi trước ================= */
  if (attack === 'csrf') {
    r.step(
      {
        title: 'Kẻ tấn công bắt đầu đăng nhập shop.vn bằng Google của HẮN',
        note: (
          <p>
            Hắn bấm "Đăng nhập bằng Google" trên shop.vn bằng trình duyệt của mình. shop.vn tạo cho <b>phiên của hắn</b>{' '}
            {stOn || pkce ? (
              <>
                {stOn && <>state = {sh(STATE_A)}</>}
                {stOn && pkce && ', '}
                {pkce && <>code_verifier = {sh(VER_A)}</>}
              </>
            ) : (
              'một phiên trống (không state, không PKCE)'
            )}{' '}
            và chuyển hướng sang Google như bình thường.
          </p>
        ),
        code: 'client:@gen',
        log: [log.warn('evil: GET shop.vn/login/google'), log.app('shop.vn: phiên của evil: state_A, verifier_A')],
      },
      (st) => {
        send('X', 'C', 'GET /login/google', 'danger');
        send('C', 'X', '302 → Google', 'kernel');
        st.sess = [{ who: 'kẻ tấn công', state: stOn ? sh(STATE_A) : '—', verifier: pkce ? sh(VER_A) : '—', tone: 'danger' }];
      },
    );
    r.step(
      {
        title: 'Hắn đăng nhập Google (evil@gmail.com), lấy code nhưng không dùng',
        note: (
          <>
            <p>
              Hắn đăng nhập Google bằng tài khoản <b>của chính hắn</b> và bấm đồng ý. Google cấp code {CODE_A} gắn với evil@gmail.com
              {pkce && <> và với challenge {sh(CH_A)} của phiên hắn</>}.
            </p>
            <p>
              Google redirect về <code>shop.vn/callback?code=…</code>, nhưng hắn <b>chặn lại</b> không cho trình duyệt mở URL đó. Code còn
              nguyên, chưa dùng, sống khoảng một phút.
            </p>
          </>
        ),
        code: at('flow.txt', 'Location: https://shop.vn/callback'),
        log: [log.warn('evil đăng nhập Google, đồng ý'), log.warn(`Google cấp ${CODE_A} (evil@gmail.com)`)],
      },
      (st) => {
        send('X', 'G', 'đăng nhập + đồng ý', 'danger');
        send('G', 'X', '302 callback?code=A', 'net');
        st.codes = [{ code: sh(CODE_A, 9), user: 'evil@gmail', challenge: pkce ? sh(CH_A, 7) : '—', st: 'chưa dùng', tone: 'danger' }];
        hold('X', 'code của hắn', 'danger');
        st.card = {
          title: 'URL hắn giữ lại, không mở',
          tone: 'danger',
          lines: [L('https://shop.vn/callback', 'kernel'), L(`?code=${CODE_A}…`, 'danger'), stOn ? L(`&state=${STATE_A}`, 'app') : L('(không có state)')],
        };
      },
    );
    r.step(
      {
        title: 'Gài bẫy: nạn nhân mở URL callback chứa code của kẻ tấn công',
        note: (
          <p>
            Hắn nhét URL đó vào một trang web (thẻ <code>&lt;img&gt;</code>, iframe, hay link "nhận voucher"). Nạn nhân, đang có phiên shop.vn,
            mở trang. Trình duyệt nạn nhân gửi <code>GET shop.vn/callback?code={CODE_A}…</code> kèm cookie phiên của <b>nạn nhân</b>. Phiên
            này không hề có lần đăng nhập Google nào đang chờ.
          </p>
        ),
        code: 'client:@callback',
        log: [log.warn('evil gửi link cho nạn nhân'), log.net(`nạn nhân → GET /callback?code=${CODE_A}…`)],
      },
      (st) => {
        send('X', 'B', 'link: shop.vn/callback?code=A…', 'danger');
        send('B', 'C', 'GET /callback?code=A', 'danger');
        st.sess = [{ who: 'nạn nhân', state: '(không có)', verifier: '(không có)', tone: 'app' }, ...st.sess];
        hold('B', 'code lạ', 'danger');
      },
    );
    if (stOn) {
      r.step(
        {
          title: 'state không khớp phiên nạn nhân → 400, dừng',
          note: (
            <>
              <p>
                shop.vn so <code>state</code> trên URL với state lưu trong <b>phiên của người đang gửi request</b>. Phiên nạn nhân không có
                state nào đang chờ, nên không khớp: <b>400</b>. Code của kẻ tấn công không bao giờ được đổi lấy token.
              </p>
              <p>
                Đó là lý do state phải <b>ngẫu nhiên, gắn với phiên</b> và chỉ dùng một lần. Một hằng số hay giá trị đoán được thì vô dụng.
              </p>
            </>
          ),
          code: 'client:@stateCheck',
          log: log.ok('state trên URL ≠ state trong phiên → 400'),
        },
        (st) => {
          send('C', 'B', '400 state không khớp', 'ok');
          st.checks = [{ t: 'state khớp phiên', ok: false }];
          st.verdict = { text: 'CSRF bị chặn bởi state', tone: 'ok' };
        },
      );
    } else {
      r.step(
        {
          title: 'Không kiểm state: callback được chấp nhận',
          note: (
            <p>
              Bỏ dòng kiểm state, shop.vn không có cách nào biết request callback này không phải tiếp nối một lần đăng nhập do chính nạn nhân
              bắt đầu. Nó đi tiếp sang bước đổi code lấy token.
            </p>
          ),
          code: 'client:@saved',
          log: log.warn('không kiểm state → tiếp tục'),
        },
        (st) => {
          st.checks = [{ t: 'kiểm state', ok: false }];
          st.verdict = { text: 'lớp phòng thủ 1 đã mất', tone: 'danger' };
        },
      );
      r.step(
        {
          title: pkce ? 'Đổi code: phiên nạn nhân không có verifier khớp → invalid_grant' : 'Đổi code thành công: token của evil@gmail.com',
          note: pkce ? (
            <>
              <p>
                shop.vn gửi code cùng code_verifier lấy từ <b>phiên nạn nhân</b>, nhưng phiên này không có verifier nào (hoặc có một cái khác).
                Google tính SHA256 của thứ nhận được, không ra challenge {sh(CH_A)} đã gắn với code: <b>invalid_grant</b>.
              </p>
              <p>PKCE, ngoài chống lộ code, còn là lớp chống CSRF thứ hai: code chỉ đổi được trong đúng phiên đã khởi tạo nó.</p>
            </>
          ) : (
            <p>
              Không PKCE, Google chỉ kiểm code, redirect_uri và client_secret. Tất cả hợp lệ, vì chính shop.vn đang gửi. Google trả token của{' '}
              <b>evil@gmail.com</b>.
            </p>
          ),
          code: 'client:@exchange,@tokErr',
          log: pkce ? [log.net('shop.vn → POST /token (verifier của phiên nạn nhân)'), log.ok('← 400 invalid_grant')] : [log.net('shop.vn → POST /token'), log.warn('← 200 token của evil@gmail.com')],
        },
        (st) => {
          send('C', 'G', pkce ? 'POST /token code=A + ?' : 'POST /token code=A', 'kernel');
          if (pkce) {
            send('G', 'C', '400 invalid_grant', 'ok');
            st.checks = [
              { t: 'kiểm state', ok: false },
              { t: 'SHA256(verifier) = challenge', ok: false },
            ];
            st.codes[0].st = 'bị từ chối';
            st.verdict = { text: 'CSRF bị chặn bởi PKCE', tone: 'ok' };
          } else {
            send('G', 'C', '200 token (evil@gmail)', 'danger');
            st.codes[0].st = 'đã dùng';
            st.checks = [
              { t: 'code hợp lệ', ok: true },
              { t: 'client_secret đúng', ok: true },
            ];
            st.verdict = { text: 'shop.vn nhận token của kẻ tấn công', tone: 'danger' };
          }
        },
      );
      if (!pkce && nonceOn) {
        r.step({
          title: 'Nonce không thuộc phiên nạn nhân → từ chối đăng nhập',
          note: <p>ID token được ký hợp lệ nhưng mang nonce của phiên kẻ tấn công. Phiên nạn nhân không có nonce đang chờ tương ứng. Backend từ chối trước khi tạo phiên đăng nhập. Với OIDC, kiểm nonce vẫn chặn login CSRF khi state và PKCE bị tắt; PKCE còn ngăn việc cấp token sai phiên ngay tại token endpoint.</p>,
          code: 'client:@verifyId',
          log: log.ok('nonce ID token ≠ nonce phiên nạn nhân → 401'),
        }, (st) => {
          send('C', 'B', '401 nonce không khớp', 'ok');
          st.checks = [{ t: 'nonce khớp phiên', ok: false }];
          st.verdict = { text: 'CSRF bị chặn bởi nonce', tone: 'ok' };
        });
      } else if (!pkce) {
        r.step(
          {
            title: 'Nạn nhân bị đăng nhập vào tài khoản của kẻ tấn công',
            note: (
              <>
                <p>
                  shop.vn chỉ kiểm chữ ký và các claim chung, đã bỏ kiểm nonce gắn với phiên trong thử nghiệm này, rồi gắn phiên của <b>nạn nhân</b> với tài khoản <b>của kẻ tấn công</b>. Nạn
                  nhân thấy mình "đang đăng nhập", không để ý tên góc màn hình.
                </p>
                <p>
                  Nạn nhân lưu thẻ thanh toán, địa chỉ nhà, lịch sử tìm kiếm... tất cả rơi vào tài khoản của hắn. Sau đó hắn đăng nhập bình thường
                  và đọc hết. Đây gọi là <b>login CSRF</b>.
                </p>
              </>
            ),
            code: 'client:@user',
            log: [log.warn('phiên nạn nhân = tài khoản evil@gmail.com'), log.warn('nạn nhân lưu thẻ → evil đọc được')],
          },
          (st) => {
            send('C', 'B', '302 / (đăng nhập: evil)', 'danger');
            send('B', 'C', 'POST /cards (thẻ của nạn nhân)', 'app');
            send('X', 'C', 'xem /cards', 'danger');
            hold('X', 'thẻ nạn nhân', 'danger');
            st.verdict = { text: 'login CSRF thành công', tone: 'danger' };
          },
        );
      }
    }
  } else {
    /* ================= Luồng chuẩn (và leak) ================= */
    r.step(
      {
        title: pkce ? 'shop.vn tạo state, code_verifier và code_challenge' : 'shop.vn chuẩn bị (không PKCE)',
        note: (
          <>
            <p>Người dùng bấm nút. Backend shop.vn sinh vài giá trị ngẫu nhiên và cất vào <b>phiên phía server</b>:</p>
            <ul>
              {stOn && (
                <li>
                  <b>state</b>: sẽ đi ra và quay về qua URL; khi quay về phải khớp với phiên, chứng tỏ callback là tiếp nối lần đăng nhập do
                  chính người này bắt đầu (chống CSRF).
                </li>
              )}
              {pkce && (
                <li>
                  <b>code_verifier</b>: 32 byte ngẫu nhiên, <b>không rời server</b> cho tới bước đổi token. Chỉ gửi đi bản băm{' '}
                  <b>code_challenge = BASE64URL(SHA256(verifier))</b>. Biết challenge không suy ngược ra verifier được.
                </li>
              )}
              <li>
                <b>nonce</b>: sẽ được Google chép vào ID token, để shop.vn biết ID token đó sinh ra cho đúng lần đăng nhập này.
              </li>
            </ul>
            {!pkce && <p className="muted">PKCE đang tắt trong Inputs: không có verifier/challenge.</p>}
          </>
        ),
        code: 'client:@gen',
        log: log.app(`state=${stOn ? sh(STATE_V) : '—'} verifier=${pkce ? sh(VER_V) : '—'} challenge=${pkce ? sh(CH_V) : '—'}`),
      },
      (st) => {
        st.sess = [{ who: 'nạn nhân', state: stOn ? sh(STATE_V) : '—', verifier: pkce ? sh(VER_V) : '—', tone: 'app' }];
        if (pkce) hold('C', 'verifier', 'dns');
        st.card = pkce
          ? {
              title: 'PKCE: verifier ở lại, chỉ hash đi ra ngoài',
              tone: 'dns',
              lines: [
                L('code_verifier (bí mật, lưu trong phiên):'),
                L(VER_V, 'dns'),
                L(''),
                L('SHA256 → 32 byte → base64url ='),
                L('code_challenge (gửi qua URL):'),
                L(CH_V, 'net'),
                L(''),
                stOn ? L(`state = ${STATE_V}`, 'app') : L('state: (không dùng)', 'danger'),
              ],
            }
          : {
              title: 'Không PKCE',
              tone: 'danger',
              lines: [L('không có code_verifier / code_challenge'), L('→ ai cầm code + client credential là đổi được'), L(''), stOn ? L(`state = ${STATE_V}`, 'app') : L('state: (không dùng)', 'danger')],
            };
      },
    );

    r.step(
      {
        title: '302 → accounts.google.com/…/auth?…',
        note: (
          <>
            <p>
              shop.vn trả <b>302</b>; trình duyệt tự đi tới trang uỷ quyền của Google với các tham số trên URL. Đây là <b>front-channel</b>:
              mọi thứ đi qua trình duyệt, nằm trong thanh địa chỉ, lịch sử, có thể cả log. Vì vậy ở đây chỉ có thứ không bí mật: client_id,
              state, challenge. Tuyệt đối không có client_secret hay verifier.
            </p>
            <p>
              <code>redirect_uri</code> phải khớp <b>chính xác</b> một URL đã đăng ký trước với Google. Nếu không, kẻ tấn công chỉ cần đổi nó
              thành domain của hắn là code bay về tay hắn.
            </p>
          </>
        ),
        code: span('flow.txt', 'GET https://accounts.google.com/o/oauth2/v2/auth', '&code_challenge_method=S256'),
        log: [log.net('← 302 Location: accounts.google.com/o/oauth2/v2/auth?…'), log.net('→ GET /o/oauth2/v2/auth (Google)')],
      },
      (st) => {
        send('C', 'B', '302 → Google', 'kernel');
        send('B', 'G', 'GET /auth?client_id…&state…', 'app');
        if (stOn) hold('B', 'state', 'app');
        if (pkce) hold('B', 'challenge', 'net');
        st.card = { title: 'URL trình duyệt đang mở', tone: 'net', lines: authUrl(STATE_V, CH_V) };
      },
    );

    r.step(
      {
        title: 'Người dùng đăng nhập ở chính trang Google',
        note: (
          <p>
            Thanh địa chỉ là <code>accounts.google.com</code>, có khoá TLS: người dùng nhập mật khẩu (và 2FA) <b>cho Google</b>. shop.vn không
            thấy, không lưu, không chịu trách nhiệm về mật khẩu đó. Nếu đã đăng nhập Google từ trước, bước này được bỏ qua.
          </p>
        ),
        log: log.net('Google: đăng nhập an@gmail.com (mật khẩu + 2FA)'),
      },
      () => {
        send('G', 'B', 'trang đăng nhập Google', 'net');
        send('B', 'G', 'mật khẩu + 2FA', 'app');
      },
    );

    r.step(
      {
        title: 'Màn hình đồng ý: shop.vn xin những quyền gì?',
        note: (
          <p>
            Google hiện: "shop.vn muốn xem địa chỉ email và thông tin hồ sơ của bạn". Đó chính là <code>scope</code> trên URL. Scope{' '}
            <code>openid</code> biến đây thành đăng nhập OIDC (sẽ có ID token). Xin ít quyền nhất có thể: xin cả Gmail hay Drive chỉ để đăng
            nhập thì người dùng sẽ bỏ đi, và token bị lộ sẽ nguy hiểm hơn nhiều.
          </p>
        ),
        code: at('flow.txt', '&redirect_uri=https://shop.vn/callback&scope=openid%20email%20profile'),
        log: log.app('consent: openid email profile → Cho phép'),
      },
      (st) => {
        send('G', 'B', 'shop.vn xin: email, hồ sơ', 'net');
        send('B', 'G', 'Cho phép', 'app');
        st.card = {
          title: 'Màn hình đồng ý (consent)',
          tone: 'net',
          lines: [L('shop.vn muốn truy cập tài khoản Google'), L('của bạn: an@gmail.com'), L(''), L('✓ Xem địa chỉ email (email)', 'ok'), L('✓ Xem thông tin hồ sơ (profile)', 'ok'), L('✓ Liên kết bạn với thông tin cá nhân (openid)', 'ok'), L(''), L('[ Huỷ ]   [ Cho phép ]', 'app')],
        };
      },
    );

    r.step(
      {
        title: 'Google cấp authorization code, ghi nhớ challenge',
        note: (
          <>
            <p>
              Google tạo một <b>authorization code</b>: chuỗi ngẫu nhiên, sống rất ngắn (~1 phút), <b>chỉ dùng được một lần</b>. Phía Google ghi
              lại code này thuộc về ai, cho client nào, redirect_uri nào{pkce && <>, và quan trọng nhất là <b>code_challenge</b> đi kèm</>}.
            </p>
            <p>
              Code bản thân nó <b>không phải token</b>, không gọi được API nào. Nó là một "phiếu lấy hàng" chỉ đổi được ở quầy /token với đúng
              điều kiện.
            </p>
          </>
        ),
        log: log.app(`Google: code=${CODE_V}… user=an@gmail challenge=${pkce ? sh(CH_V) : '—'}`),
      },
      (st) => {
        st.codes = [{ code: sh(CODE_V, 9), user: 'an@gmail', challenge: pkce ? sh(CH_V, 7) : '—', st: 'chưa dùng', tone: 'ok' }];
      },
    );

    if (attack === 'none') {
      r.step(
        {
          title: '302 về https://shop.vn/callback?code=…&state=…',
          note: (
            <p>
              Google redirect trình duyệt về <code>redirect_uri</code> kèm <code>code</code> {stOn && <>và đúng <code>state</code> lúc nãy</>}.
              Code đi qua <b>front-channel</b>: nó nằm trên URL, trong lịch sử trình duyệt, có thể trong log của proxy. Thiết kế của OAuth chấp
              nhận điều đó, vì code một mình gần như vô dụng (xem kịch bản "code bị lộ" trong Inputs).
            </p>
          ),
          code: span('flow.txt', 'HTTP/1.1 302 Found', 'Location: https://shop.vn/callback'),
          log: [log.net(`← 302 Location: shop.vn/callback?code=${CODE_V}…`), log.net('→ GET shop.vn/callback?code=…&state=…')],
        },
        (st) => {
          send('G', 'B', '302 → callback?code', 'net');
          send('B', 'C', 'GET /callback?code&state', 'app');
          hold('B', 'code', 'danger');
          st.card = {
            title: 'URL callback (front-channel)',
            tone: 'kernel',
            lines: [L('https://shop.vn/callback', 'kernel'), L(`?code=${CODE_V}…`, 'danger'), stOn ? L(`&state=${STATE_V}`, 'app') : L('(không có state)', 'danger'), L(''), L('code sống ~60 s, dùng 1 lần'), L('một mình code thì chưa gọi được API nào')],
          };
        },
      );
      r.step(
        {
          title: stOn ? 'Kiểm state: khớp với phiên' : 'Không kiểm state (đang tắt)',
          note: stOn ? (
            <p>
              shop.vn lấy state đã lưu trong phiên (rồi xoá luôn, dùng một lần) và so với state trên URL: <b>khớp</b>. Callback này đúng là kết
              quả của lần đăng nhập người này vừa bắt đầu, không phải do trang lạ nào gài vào.
            </p>
          ) : (
            <p>
              Bỏ bước kiểm state thì callback nào cũng được chấp nhận, kể cả callback do kẻ khác gài (thử kịch bản CSRF trong Inputs).{' '}
              {pkce ? 'May là PKCE vẫn còn là lớp chặn thứ hai.' : 'Không có PKCE thì cũng không còn lớp nào khác.'}
            </p>
          ),
          code: stOn ? 'client:@saved,@stateCheck' : 'client:@saved',
          log: stOn ? log.ok(`state ${sh(STATE_V)} == phiên ✓`) : log.warn('bỏ qua kiểm state'),
        },
        (st) => {
          st.checks = [{ t: stOn ? 'state khớp phiên' : 'kiểm state', ok: stOn }];
          if (stOn) st.sess[0].state = sh(STATE_V) + ' ✓';
        },
      );
      r.step(
        {
          title: 'Back-channel: POST /token với code + verifier + secret',
          note: (
            <>
              <p>
                Giờ backend shop.vn gọi <b>thẳng</b> tới <code>oauth2.googleapis.com/token</code>, server với server qua TLS, <b>không</b> đi qua
                trình duyệt. Body gồm code, redirect_uri, client_id, <b>client_secret</b>
                {pkce && (
                  <>
                    {' '}
                    và <b>code_verifier</b> gốc
                  </>
                )}
                .
              </p>
              <p>Đây là <b>back-channel</b>: không có gì trong request hay response này lọt vào URL, lịch sử hay extension của trình duyệt.</p>
            </>
          ),
          code: 'client:@exchange',
          log: log.net(`shop.vn → POST /token code=${CODE_V}…${pkce ? ` verifier=${sh(VER_V)}` : ''}`),
        },
        (st) => {
          send('C', 'G', pkce ? 'POST /token +verifier' : 'POST /token code+secret', 'kernel');
          st.checks = [];
          st.card = {
            title: 'POST https://oauth2.googleapis.com/token',
            tone: 'kernel',
            lines: [
              L('grant_type=authorization_code'),
              L(`code=${CODE_V}…`),
              L('redirect_uri=https://shop.vn/callback'),
              L(`client_id=${CLIENT_ID}`),
              L('client_secret=GOCSPX-•••••••• (bí mật)', 'kernel'),
              pkce ? L('code_verifier=', 'dns') : L('(không có code_verifier)', 'danger'),
              ...(pkce ? [L('  ' + VER_V, 'dns')] : []),
            ],
          };
        },
      );
      r.step(
        {
          title: 'Google kiểm tra rồi đánh dấu code đã dùng',
          note: (
            <>
              <p>Google kiểm lần lượt:</p>
              <ul>
                <li>code tồn tại, chưa hết hạn, <b>chưa dùng</b>; code dùng lại phải bị từ chối. Việc thu hồi token đã cấp phụ thuộc nhà cung cấp;</li>
                <li>client_id + client_secret đúng, và code được cấp cho <b>đúng client này</b>;</li>
                <li>redirect_uri giống hệt lúc xin code;</li>
                {pkce && (
                  <li>
                    <b>BASE64URL(SHA256(code_verifier)) == code_challenge</b> đã lưu: {sh(CH_V, 14)} ✓. Chỉ ai giữ verifier gốc mới qua được bước
                    này.
                  </li>
                )}
              </ul>
            </>
          ),
          log: log.ok(`code hợp lệ${pkce ? ', SHA256(verifier) == challenge' : ''} → đánh dấu đã dùng`),
        },
        (st) => {
          st.checks = [
            { t: 'code chưa dùng', ok: true },
            { t: 'client_secret', ok: true },
            { t: 'redirect_uri', ok: true },
            ...(pkce ? [{ t: 'SHA256(verifier)=challenge', ok: true }] : []),
          ];
          st.codes[0].st = 'đã dùng';
          st.codes[0].tone = 'muted';
        },
      );
      r.step(
        {
          title: 'Nhận access_token + id_token',
          note: (
            <>
              <p>Google trả về JSON (chỉ cho backend shop.vn):</p>
              <ul>
                <li>
                  <b>access_token</b>: "chìa khoá" để gọi API của Google trong phạm vi scope đã đồng ý, sống ~1 giờ. Với client, nó là chuỗi mờ:
                  đừng parse.
                </li>
                <li>
                  <b>id_token</b>: một JWT ký RS256, <b>dành cho shop.vn đọc</b>, nói "người vừa đăng nhập là ai".
                </li>
                <li>
                  <b>refresh_token</b>: chỉ có nếu xin <code>access_type=offline</code>, để lấy access token mới khi người dùng không có mặt.
                </li>
              </ul>
            </>
          ),
          code: span('flow.txt', '{ "access_token": "ya29', '"id_token"'),
          log: log.ok('← 200 {access_token, id_token, expires_in: 3599}'),
        },
        (st) => {
          send('G', 'C', '200 {access, id_token}', 'ok');
          hold('C', 'access', 'ok');
          hold('C', 'id_token', 'ok');
          st.checks = [];
          st.card = {
            title: 'Response của /token (back-channel)',
            tone: 'ok',
            lines: [
              L('{'),
              L('  "access_token": "ya29.a0AfB_byC…",', 'ok'),
              L('  "expires_in": 3599,'),
              L('  "token_type": "Bearer",'),
              L('  "scope": "openid email profile",'),
              L('  "id_token": "eyJhbGciOiJSUzI1NiIsImtpZCI6…"', 'dns'),
              L('}'),
            ],
          };
        },
      );
      r.step(
        {
          title: 'Kiểm ID token: chữ ký, iss, aud, exp, nonce',
          note: (
            <>
              <p>
                ID token là JWT (xem bài <a href="#/lesson/auth-session-jwt">Session vs JWT</a>), nhưng ký <b>RS256</b>: shop.vn tải public key
                của Google từ <code>https://www.googleapis.com/oauth2/v3/certs</code> (JWKS, chọn theo <code>kid</code>) để kiểm chữ ký. Rồi kiểm:{' '}
                <code>iss</code> là Google, <code>aud</code> là <b>client_id của mình</b> (không phải token cấp cho app khác), <code>exp</code> còn
                hạn; {nonceOn ? <><code>nonce</code> khớp nonce đang chờ trong phiên.</> : <>thử nghiệm này bỏ kiểm <code>nonce</code>, làm mất một lớp chống tiêm ID token.</>}
              </p>
              <p>
                Định danh người dùng là cặp <b>(iss, sub)</b>, không phải email: email có thể đổi, có thể chưa xác minh, và hai nhà cung cấp khác
                nhau có thể cùng một email.
              </p>
            </>
          ),
          code: 'client:@verifyId',
          log: nonceOn ? log.ok('id_token: chữ ký RS256 ✓ iss ✓ aud ✓ exp ✓ nonce ✓') : log.warn('id_token: chữ ký/iss/aud/exp ✓; bỏ kiểm nonce'),
        },
        (st) => {
          st.checks = [
            { t: 'chữ ký (JWKS)', ok: true },
            { t: 'iss', ok: true },
            { t: 'aud = client_id', ok: true },
            { t: 'exp', ok: true },
            { t: 'kiểm nonce', ok: nonceOn },
          ];
          st.card = {
            title: 'Payload của id_token (đã kiểm chữ ký)',
            tone: 'dns',
            lines: [
              L('"iss": "https://accounts.google.com"', 'net'),
              L('"sub": "110248495921238986420"   ← định danh', 'dns'),
              L(`"aud": "${CLIENT_ID}"`, 'kernel'),
              L('"email": "an@gmail.com"'),
              L('"email_verified": true'),
              L('"name": "Trần An"'),
              L('"nonce": "n-8Xq2pL"               ← khớp phiên', 'app'),
              L('"iat": 1795921260, "exp": 1795924860'),
            ],
          };
        },
      );
      r.step(
        {
          title: 'Tạo user theo (iss, sub), mở phiên riêng của shop.vn',
          note: (
            <p>
              shop.vn tìm user theo <code>(iss, sub)</code>, chưa có thì tạo. Sau đó nó mở <b>phiên riêng của mình</b> (session cookie mới,
              regenerate để chống fixation) và redirect về trang chủ. Từ đây trình duyệt nói chuyện với shop.vn bằng cookie của shop.vn, không
              gửi token Google nào cả. Trình duyệt chưa từng thấy access token.
            </p>
          ),
          code: 'client:@user',
          log: [log.app('upsert user (iss, sub=1102…)'), log.ok('← 302 / Set-Cookie: sid=… (phiên của shop.vn)')],
        },
        (st) => {
          send('C', 'B', '302 / + cookie sid shop.vn', 'ok');
          hold('B', 'cookie phiên', 'ok');
          st.checks = [];
          st.verdict = { text: 'đã đăng nhập: an@gmail.com', tone: 'ok' };
        },
      );
      r.step(
        {
          title: 'Gọi API Google bằng access token',
          note: (
            <>
              <p>
                Khi cần dữ liệu (ảnh đại diện, lịch...), backend gọi API với <code>Authorization: Bearer ya29…</code>. Resource server kiểm token và
                scope rồi trả dữ liệu.
              </p>
              <p>
                Phân biệt rõ: <b>access token</b> dành cho <b>API</b> (resource server), <b>ID token</b> dành cho <b>client</b>. Đừng gửi ID
                token tới API làm credential, và đừng dùng access token để kết luận "người này là ai".
              </p>
            </>
          ),
          code: 'client:@userinfo',
          log: [log.net('shop.vn → GET /v1/userinfo (Bearer ya29…)'), log.ok('← 200 {sub, email, picture}')],
        },
        (st) => {
          send('C', 'G', 'GET /userinfo + Bearer', 'kernel');
          send('G', 'C', '200 {email, picture}', 'ok');
          st.checks = [
            { t: 'access token hợp lệ', ok: true },
            { t: 'scope có profile', ok: true },
          ];
        },
      );
    } else {
      /* ---------- leak ---------- */
      r.step(
        {
          title: 'Redirect bị chặn: kẻ tấn công lấy được code',
          note: (
            <>
              <p>
                Google redirect về <code>shop.vn/callback?code=…</code>, nhưng một <b>extension độc</b> trong trình duyệt nạn nhân đọc được URL,
                gửi code cho kẻ tấn công rồi chặn request (nạn nhân thấy lỗi, bấm đăng nhập lại). Code cũng có thể lộ qua open redirect, header{' '}
                <code>Referer</code>, log của proxy, hay trên mobile là app độc đăng ký trùng custom scheme.
              </p>
              <p>Hắn có trong tay: code còn hạn, chưa dùng{stOn && <>, và cả state của nạn nhân</>}. Hắn làm được gì?</p>
            </>
          ),
          code: at('flow.txt', 'Location: https://shop.vn/callback'),
          log: [log.net(`← 302 callback?code=${CODE_V}…`), log.warn('extension độc gửi code cho evil.example')],
        },
        (st) => {
          send('G', 'B', '302 → callback?code', 'net');
          send('B', 'X', `code ${sh(CODE_V, 7)} lọt ra ngoài`, 'danger');
          hold('B', 'code', 'danger');
          hold('X', 'code nạn nhân', 'danger');
          if (stOn) hold('X', 'state', 'danger');
          st.card = {
            title: 'Kẻ tấn công nhận được',
            tone: 'danger',
            lines: [
              L(`code  = ${CODE_V}…  (của an@gmail)`, 'danger'),
              stOn ? L(`state = ${STATE_V}`, 'app') : L('state = (không có)'),
              L(''),
              L('KHÔNG có: client_secret', 'ok'),
              pkce ? L('KHÔNG có: code_verifier (nằm ở server)', 'ok') : L('(PKCE tắt: không cần verifier)', 'danger'),
            ],
          };
          st.verdict = { text: 'code đã lộ', tone: 'danger' };
        },
      );
      r.step(
        {
          title: 'Thử 1: tự mang code tới /token → bị từ chối',
          note: (
            <>
              <p>
                Hắn gửi thẳng code tới <code>/token</code>. shop.vn là <b>confidential client</b>: muốn đổi code phải có <b>client_secret</b>, thứ
                chỉ nằm trên server shop.vn. Google trả <b>invalid_client</b>.
                {pkce && <> Kể cả có secret, hắn còn thiếu code_verifier.</>}
              </p>
              <p>
                Lưu ý: app mobile và SPA là <b>public client</b>, không giữ được secret (ai cũng giải nén app ra được). Với chúng,{' '}
                {pkce ? 'PKCE là thứ duy nhất chặn bước này.' : 'không có PKCE thì bước này THÀNH CÔNG: kẻ tấn công lấy được token. Đó là lý do PKCE ra đời.'}
              </p>
            </>
          ),
          code: span('flow.txt', 'POST https://oauth2.googleapis.com/token', '&code_verifier='),
          log: [log.warn(`evil → POST /token code=${CODE_V}… (không secret)`), log.ok('← 401 invalid_client')],
        },
        (st) => {
          send('X', 'G', 'POST /token code (no secret)', 'danger');
          send('G', 'X', '401 invalid_client', 'ok');
          st.checks = [{ t: 'client_secret', ok: false }, ...(pkce ? [{ t: 'code_verifier', ok: false }] : [])];
          st.verdict = { text: 'không đổi trực tiếp được', tone: 'ok' };
        },
      );
      r.step(
        {
          title: 'Thử 2: nhờ chính shop.vn đổi code (code injection)',
          note: (
            <>
              <p>
                Hắn không có secret, nhưng shop.vn có. Mẹo: hắn tự bấm "Đăng nhập bằng Google" trên shop.vn. shop.vn tạo cho <b>phiên của hắn</b>{' '}
                {stOn && <>state_A = {sh(STATE_A)}</>}
                {stOn && pkce && ', '}
                {pkce && <>verifier_A = {sh(VER_A)}</>}
                {!stOn && !pkce && 'một phiên chờ đăng nhập'}. Hắn bỏ qua Google, chuẩn bị gọi callback bằng code <b>của nạn nhân</b>.
              </p>
            </>
          ),
          code: 'client:@gen',
          log: [log.warn('evil: GET shop.vn/login/google'), log.app('shop.vn: phiên evil có state_A, verifier_A')],
        },
        (st) => {
          send('X', 'C', 'GET /login/google', 'danger');
          send('C', 'X', '302 → Google (bỏ qua)', 'kernel');
          st.sess = [...st.sess, { who: 'kẻ tấn công', state: stOn ? sh(STATE_A) : '—', verifier: pkce ? sh(VER_A) : '—', tone: 'danger' }];
          st.checks = [];
          st.verdict = null;
        },
      );
      r.step(
        {
          title: stOn ? 'Gọi callback với code nạn nhân + state CỦA HẮN: state khớp!' : 'Gọi callback với code của nạn nhân',
          note: stOn ? (
            <p>
              <code>GET shop.vn/callback?code={CODE_V}…&amp;state={sh(STATE_A)}</code> kèm cookie phiên của hắn. State trên URL là state_A, đúng
              bằng state trong phiên của hắn: <b>khớp</b>. State chống được CSRF, nhưng <b>không</b> chống được code injection, vì kẻ tấn công dùng
              phiên hợp lệ của chính hắn.
            </p>
          ) : (
            <p>
              <code>GET shop.vn/callback?code={CODE_V}…</code> kèm cookie phiên của hắn. Không kiểm state, nên shop.vn đi tiếp. (Có kiểm cũng vậy
              thôi: hắn sẽ dùng state của phiên chính hắn.)
            </p>
          ),
          code: 'client:@saved,@stateCheck',
          log: log.warn(`evil → GET /callback?code=${CODE_V}… (state_A)`),
        },
        (st) => {
          send('X', 'C', 'GET /callback?code=NẠN NHÂN', 'danger');
          st.checks = [{ t: stOn ? 'state khớp (phiên hắn)' : 'kiểm state', ok: stOn }];
          st.card = {
            title: 'Request kẻ tấn công gửi tới shop.vn',
            tone: 'danger',
            lines: [L('GET https://shop.vn/callback', 'kernel'), L(`?code=${CODE_V}…   ← của nạn nhân`, 'danger'), stOn ? L(`&state=${STATE_A}   ← của hắn`, 'app') : L('(không state)'), L('Cookie: sid=<phiên của kẻ tấn công>')],
          };
        },
      );
      r.step(
        {
          title: pkce ? 'shop.vn đổi code bằng verifier_A → invalid_grant' : 'shop.vn đổi code thành công: token của NẠN NHÂN',
          note: pkce ? (
            <>
              <p>
                shop.vn gửi tới /token: code của nạn nhân + client_secret + <b>verifier_A</b> (lấy từ phiên hắn). Google tính SHA256(verifier_A) ={' '}
                {sh(CH_A, 12)}, khác challenge {sh(CH_V, 12)} đã gắn với code: <b>400 invalid_grant</b>.
              </p>
              <p>
                Code bị ràng buộc với đúng phiên đã khởi tạo nó. Lộ code mà không có verifier (nằm yên trên server shop.vn, trong phiên nạn nhân) thì
                code chỉ là rác.
              </p>
            </>
          ) : (
            <p>
              Không PKCE, Google chỉ kiểm code, client_secret, redirect_uri: tất cả hợp lệ vì chính shop.vn đang gọi. Google trả access token và ID
              token <b>của an@gmail.com</b>.
            </p>
          ),
          code: 'client:@exchange,@tokErr',
          log: pkce
            ? [log.net('shop.vn → POST /token (verifier_A)'), log.ok(`SHA256(verifier_A)=${sh(CH_A)} ≠ ${sh(CH_V)} → 400 invalid_grant`)]
            : [log.net('shop.vn → POST /token'), log.warn('← 200 token của an@gmail.com')],
        },
        (st) => {
          send('C', 'G', pkce ? 'POST /token + verifier_A' : 'POST /token code nạn nhân', 'kernel');
          if (pkce) {
            send('G', 'C', '400 invalid_grant', 'ok');
            send('C', 'X', '401 đăng nhập thất bại', 'ok');
            st.checks = [
              { t: 'client_secret', ok: true },
              { t: 'SHA256(verifier_A) = challenge', ok: false },
            ];
            st.codes[0].st = 'bị từ chối';
            st.card = {
              title: 'Google so PKCE',
              tone: 'ok',
              lines: [L('challenge lưu cùng code (của nạn nhân):'), L(CH_V, 'net'), L(''), L('SHA256(verifier_A) mà shop.vn gửi lên:'), L(CH_A, 'danger'), L(''), L('≠  → 400 invalid_grant', 'ok')],
            };
            st.verdict = { text: 'PKCE chặn code injection', tone: 'ok' };
          } else {
            send('G', 'C', '200 token của an@gmail', 'danger');
            st.checks = [
              { t: 'code chưa dùng', ok: true },
              { t: 'client_secret', ok: true },
            ];
            st.codes[0].st = 'đã dùng';
            st.verdict = { text: 'shop.vn nhận token của nạn nhân', tone: 'danger' };
          }
        },
      );
      if (!pkce && nonceOn) {
        r.step({
          title: 'ID token có nonce của nạn nhân → từ chối phiên của kẻ tấn công',
          note: <p>Chữ ký, issuer và audience đều đúng, nhưng nonce trong ID token không bằng nonce_A đã lưu trong phiên kẻ tấn công. Backend trả 401, không gắn danh tính nạn nhân vào phiên đó. PKCE chặn sớm tại token endpoint; nonce chặn việc chấp nhận ID token sai phiên. Với OAuth không có ID token, không thể dựa vào lớp nonce này.</p>,
          code: 'client:@verifyId',
          log: log.ok('nonce ID token ≠ nonce_A → 401; không tạo phiên'),
        }, (st) => {
          send('C', 'X', '401 nonce không khớp', 'ok');
          st.checks = [{ t: 'nonce khớp phiên', ok: false }];
          st.verdict = { text: 'nonce chặn đăng nhập sai phiên', tone: 'ok' };
        });
      } else if (!pkce) {
        r.step(
          {
            title: 'Kẻ tấn công đăng nhập shop.vn với danh tính nạn nhân',
            note: (
              <p>
                Chữ ký ID token hợp lệ, <code>sub</code> là của an@gmail.com, nhưng thử nghiệm đã bỏ kiểm nonce. shop.vn gắn <b>phiên của kẻ tấn công</b> với tài khoản nạn nhân: hắn xem được
                đơn hàng, địa chỉ, có khi đặt hàng bằng thẻ đã lưu. Trong toàn bộ vụ này hắn không cần mật khẩu, không cần client_secret, chỉ một
                code bị lộ.
              </p>
            ),
            code: 'client:@user',
            log: log.warn('phiên evil = tài khoản an@gmail.com'),
          },
          (st) => {
            send('C', 'X', '302 / (đăng nhập: an@gmail)', 'danger');
            hold('X', 'phiên nạn nhân', 'danger');
            st.verdict = { text: 'chiếm tài khoản thành công', tone: 'danger' };
          },
        );
      }
    }
  }

  /* ---------- Tổng kết ---------- */
  const sum =
    attack === 'none'
      ? 'Code đi front-channel nhưng vô dụng một mình; token đi back-channel, không chạm trình duyệt. ID token cho biết ai đăng nhập, access token để gọi API.'
      : attack === 'leak'
        ? pkce
          ? 'Lộ code mà có PKCE: không đổi trực tiếp được (thiếu secret và verifier), tiêm vào shop.vn cũng không được (verifier sai). State không giúp gì ở kịch bản này.'
          : nonceOn
            ? 'Thiếu PKCE: token endpoint đã cấp token sai phiên, nhưng nonce không khớp nên shop.vn từ chối đăng nhập. State một mình không chặn được code injection.'
            : 'Thiếu cả PKCE và kiểm nonce: kẻ tấn công nhờ shop.vn đổi code rồi chiếm tài khoản; state của phiên hắn vẫn khớp.'
        : stOn || pkce || nonceOn
          ? `Login CSRF bị chặn bởi ${stOn ? 'state' : pkce ? 'PKCE' : 'nonce trong ID token'}.`
          : 'Thiếu state, PKCE và kiểm nonce: nạn nhân bị đăng nhập vào tài khoản kẻ tấn công.';
  r.step(
    {
      title: 'Tổng kết: kẻ tấn công làm được gì, không làm được gì',
      note: (
        <>
          <p>{sum}</p>
          <p>
            Khuyến nghị bảo mật OAuth trong RFC 9700: <b>dùng authorization code + PKCE</b>, kể cả confidential client; kiểm
            state (hoặc dựa vào PKCE + nonce); redirect_uri khớp tuyệt đối; không dùng implicit flow (token trên URL). Thử đổi kịch bản tấn công,
            bật/tắt PKCE, state và kiểm nonce trong Inputs. Code mẫu giữ đầy đủ các bước kiểm tra; tắt input là mô phỏng bỏ bước đó.
          </p>
        </>
      ),
      log: log.ok('xong'),
    },
    (st) => {
      st.checks = [];
      const leakCan = attack === 'leak' && !pkce && !nonceOn;
      const csrfCan = attack === 'csrf' && !pkce && !stOn && !nonceOn;
      st.card = {
        title: 'Lộ authorization code: kẻ tấn công…',
        tone: 'muted',
        lines: [
          L('✗ đọc được access token (đi back-channel)', 'ok'),
          L('✗ tự đổi code (thiếu client_secret)', 'ok'),
          pkce ? L('✗ tiêm code (verifier sai)', 'ok') : nonceOn ? L('✗ đăng nhập (nonce sai phiên)', 'ok') : L('✓ tiêm code (thiếu PKCE + nonce)', 'danger'),
          L('✗ dùng code lần 2 (code dùng một lần)', 'ok'),
          L('✗ dùng code sau ~60 giây (hết hạn)', 'ok'),
          L(''),
          L(
            attack === 'none' ? 'Kịch bản này: không có tấn công' : leakCan || csrfCan ? 'Kịch bản này: tấn công THÀNH CÔNG' : 'Kịch bản này: tấn công bị chặn',
            attack === 'none' ? 'muted' : leakCan || csrfCan ? 'danger' : 'ok',
          ),
        ],
      };
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const LX: Record<Lane, number> = { B: 72, C: 218, G: 364, X: 510 };
const TOP = 112;
const ROW = 31;
const WIN = 10;

const mono11: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 11, lineHeight: 1.5, whiteSpace: 'pre', overflow: 'hidden', textOverflow: 'ellipsis' };
const cell: CSSProperties = { padding: '2px 6px', whiteSpace: 'nowrap' };

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const vis = s.msgs.slice(-WIN);
  const last = s.msgs[s.msgs.length - 1]?.id;
  const who: { k: 'B' | 'C' | 'X'; label: string }[] = [
    { k: 'B', label: 'Trình duyệt' },
    { k: 'C', label: 'shop.vn' },
    { k: 'X', label: 'Kẻ tấn công' },
  ];
  return (
    <Stage label="OAuth 2.0 authorization code + PKCE">
      <Box x={LX.B - 62} y={14} w={124} h={50} title="Trình duyệt" sub="người dùng" tone="app" />
      <Box x={LX.C - 62} y={14} w={124} h={50} title="shop.vn" sub="client (backend)" tone="kernel" />
      <Box x={LX.G - 62} y={14} w={124} h={50} title="Google" sub="auth server + API" tone="net" />
      <Box x={LX.X - 62} y={14} w={124} h={50} title="Kẻ tấn công" sub="evil.example" tone="danger" dim={!s.xOn} dashed />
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

      {/* Thẻ chi tiết */}
      <Html x={590} y={14} w={354} h={170}>
        {s.card && (
          <div className={`minitable tone-${s.card.tone}`} style={{ height: '100%', boxSizing: 'border-box' }}>
            <div className="minitable-title">{s.card.title}</div>
            <div style={{ padding: '3px 8px' }}>
              {s.card.lines.map((l, i) => (
                <div key={i} style={{ ...mono11, minHeight: 16, color: l.tone ? `var(--c-${l.tone})` : undefined }}>
                  {l.t}
                </div>
              ))}
            </div>
          </div>
        )}
      </Html>

      {/* Phiên của shop.vn */}
      <Html x={590} y={190} w={354} h={108}>
        <div className="minitable tone-kernel" style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">shop.vn: phiên đang chờ đăng nhập (server)</div>
          <table>
            <thead>
              <tr>
                <th style={cell}>phiên</th>
                <th style={cell}>state</th>
                <th style={cell}>code_verifier</th>
              </tr>
            </thead>
            <tbody>
              {s.sess.length === 0 ? (
                <tr>
                  <td colSpan={3} className="minitable-empty">
                    (chưa có)
                  </td>
                </tr>
              ) : (
                s.sess.map((x, i) => (
                  <tr key={i}>
                    <td style={{ ...cell, color: x.tone ? `var(--c-${x.tone})` : undefined, fontFamily: 'var(--hand)', fontSize: 14 }}>{x.who}</td>
                    <td style={cell}>{x.state}</td>
                    <td style={cell}>{x.verifier}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Html>

      {/* Code Google đã cấp */}
      <Html x={590} y={304} w={354} h={108}>
        <div className="minitable tone-net" style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">Google: authorization code đã cấp</div>
          <table>
            <thead>
              <tr>
                <th style={cell}>code</th>
                <th style={cell}>tài khoản</th>
                <th style={cell}>challenge</th>
                <th style={cell}>trạng thái</th>
              </tr>
            </thead>
            <tbody>
              {s.codes.length === 0 ? (
                <tr>
                  <td colSpan={4} className="minitable-empty">
                    (chưa có)
                  </td>
                </tr>
              ) : (
                s.codes.map((c, i) => (
                  <tr key={i}>
                    <td style={cell}>{c.code}</td>
                    <td style={{ ...cell, color: c.user.startsWith('evil') ? 'var(--c-danger)' : undefined }}>{c.user}</td>
                    <td style={cell}>{c.challenge}</td>
                    <td style={{ ...cell, color: c.st === 'chưa dùng' ? 'var(--c-ok)' : c.st === 'bị từ chối' ? 'var(--c-danger)' : 'var(--muted)' }}>{c.st}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Html>

      {/* Ai giữ gì */}
      <Html x={590} y={420} w={354} h={112}>
        <div className="minitable tone-muted" style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">Ai đang giữ gì?</div>
          <div style={{ padding: '3px 8px', display: 'flex', flexDirection: 'column', gap: 3 }}>
            {who.map((w) => (
              <div key={w.k} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 3 }}>
                <span style={{ width: 80, flex: 'none', color: 'var(--muted)', fontSize: 13.5, whiteSpace: 'nowrap' }}>{w.label}</span>
                {s.holds[w.k].length === 0 && <span style={{ color: 'var(--muted)', fontSize: 13 }}>–</span>}
                {s.holds[w.k].map((c, i) => (
                  <span
                    key={i}
                    style={{
                      fontFamily: 'var(--mono)',
                      fontSize: 10.5,
                      padding: '0 5px',
                      borderRadius: 8,
                      border: `1.3px solid var(--c-${c.tone})`,
                      color: `var(--c-${c.tone})`,
                    }}
                  >
                    {c.t}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      </Html>

      {/* Kiểm tra + kết quả */}
      <Html x={14} y={442} w={562} h={90}>
        <div className={`minitable tone-${s.verdict?.tone ?? 'muted'}`} style={{ height: '100%', boxSizing: 'border-box', padding: '5px 10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ color: 'var(--muted)' }}>front-channel: qua trình duyệt (URL) · back-channel: server ↔ server</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
            <span style={{ color: 'var(--muted)' }}>Kết quả:</span>
            <span style={{ fontWeight: 700, color: s.verdict ? `var(--c-${s.verdict.tone})` : 'var(--muted)' }}>{s.verdict ? s.verdict.text : '…'}</span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 4, alignItems: 'center' }}>
            <span style={{ color: 'var(--muted)' }}>Kiểm tra:</span>
            {s.checks.length === 0 && <span style={{ color: 'var(--muted)' }}>(không có)</span>}
            {s.checks.map((c, i) => (
              <span
                key={i}
                style={{
                  fontFamily: 'var(--mono)',
                  fontSize: 11,
                  padding: '0 7px',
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
      <h2>Vì sao cần OAuth?</h2>
      <p>
        Ngày xưa, muốn một app đọc danh bạ Gmail của bạn, app đó xin luôn mật khẩu Gmail. App biết mật khẩu thì làm được <b>mọi thứ</b>, mãi mãi,
        và bạn không thu hồi được trừ khi đổi mật khẩu. OAuth 2.0 thay mật khẩu bằng <b>token có phạm vi (scope) và thời hạn</b>, do chính nhà
        cung cấp cấp ra sau khi bạn đồng ý, thu hồi được bất cứ lúc nào. OpenID Connect xây thêm trên OAuth để trả lời câu hỏi "người này là ai"
        bằng ID token: ví dụ "Đăng nhập bằng Google/Apple". GitHub OAuth Apps dùng access token gọi API người dùng, không cung cấp ID token OIDC cho luồng này.
      </p>

      <h2>Authorization code flow + PKCE, từng bước</h2>
      <ol>
        <li>
          Client sinh <code>state</code>, <code>nonce</code>, <code>code_verifier</code>; tính <code>code_challenge = BASE64URL(SHA256(verifier))</code>.
        </li>
        <li>Redirect trình duyệt tới <code>/authorize</code> với client_id, redirect_uri, scope, state, nonce, code_challenge.</li>
        <li>Người dùng đăng nhập ở nhà cung cấp và đồng ý scope.</li>
        <li>Nhà cung cấp redirect về <code>redirect_uri?code=…&amp;state=…</code>.</li>
        <li>Client kiểm state, rồi POST (back-channel) tới <code>/token</code>: code, redirect_uri, client credential, code_verifier.</li>
        <li>Nhà cung cấp kiểm code (chưa dùng, còn hạn, đúng client, đúng redirect_uri) và SHA256(verifier) == challenge; trả access_token, id_token, (refresh_token).</li>
        <li>Client kiểm ID token (chữ ký JWKS, iss, aud, exp, nonce), tạo phiên riêng; gọi API bằng access token khi cần.</li>
      </ol>

      <h2>Front-channel vs back-channel</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Front-channel (qua trình duyệt)</th>
            <th>Back-channel (server ↔ server)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Mang gì</td>
            <td>client_id, state, challenge, code</td>
            <td>client_secret, code_verifier, access/ID/refresh token</td>
          </tr>
          <tr>
            <td>Có thể lộ qua</td>
            <td>lịch sử, log proxy, Referer, extension, app độc trên mobile</td>
            <td>gần như không (TLS, không qua người dùng)</td>
          </tr>
          <tr>
            <td>Nguyên tắc</td>
            <td>chỉ đặt thứ vô dụng nếu bị lộ</td>
            <td>đặt mọi thứ bí mật</td>
          </tr>
        </tbody>
      </table>
      <p>
        Implicit flow cũ (<code>response_type=token</code>) đưa access token lên URL fragment, dễ lộ qua lịch sử, script hoặc extension. Fragment không được gửi trong HTTP Referer. RFC 9700 khuyên tránh luồng này; ưu tiên code flow với PKCE.
      </p>

      <h2>state, PKCE, nonce: chống cái gì?</h2>
      <table>
        <thead>
          <tr>
            <th>Tham số</th>
            <th>Gắn với</th>
            <th>Chặn</th>
            <th>Không chặn</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>state</td>
            <td>phiên trình duyệt của người bắt đầu đăng nhập</td>
            <td>login CSRF (callback do trang lạ gài)</td>
            <td>code injection (kẻ tấn công dùng state của phiên hắn)</td>
          </tr>
          <tr>
            <td>PKCE</td>
            <td>code ↔ verifier trong phiên đã xin code</td>
            <td>dùng code bị lộ (tự đổi hoặc tiêm vào client), và cả login CSRF</td>
            <td>token đã bị lộ sau khi cấp</td>
          </tr>
          <tr>
            <td>nonce</td>
            <td>ID token ↔ phiên</td>
            <td>phát lại / tiêm ID token, login CSRF khi nonce gắn với phiên và được kiểm</td>
            <td>-</td>
          </tr>
        </tbody>
      </table>

      <h2>Access token vs ID token vs refresh token</h2>
      <ul>
        <li>
          <b>Access token</b>: cho resource server (API). Client coi là chuỗi mờ. Có thể là JWT hoặc không. Thời hạn ngắn (phút–giờ).
        </li>
        <li>
          <b>ID token</b>: luôn là JWT, cho client đọc. Kiểm <code>aud</code> = client_id của mình. Không dùng để gọi API.
        </li>
        <li>
          <b>Refresh token</b>: để lấy access token mới không cần người dùng; lưu kỹ ở server, xoay vòng (bài{' '}
          <a href="#/lesson/auth-session-jwt">Session vs JWT</a>).
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Không kiểm state, hoặc state là hằng số / đoán được.</li>
        <li>Đăng ký redirect_uri dạng wildcard, hoặc có open redirect trên domain của mình: kẻ tấn công lái code về tay hắn.</li>
        <li>Định danh user bằng email thay vì (iss, sub), hoặc tin email chưa xác minh: chiếm tài khoản qua nhà cung cấp khác.</li>
        <li>Không kiểm <code>aud</code> của ID token: token cấp cho app khác cũng được chấp nhận.</li>
        <li>Đưa access token xuống frontend rồi lưu localStorage; mô hình BFF (backend giữ token, trình duyệt chỉ có cookie phiên) an toàn hơn.</li>
        <li>Xin scope quá rộng "để sau này dùng".</li>
        <li>Nhầm access token với bằng chứng danh tính: ưu tiên OIDC; với provider chỉ có OAuth như GitHub, backend phải gọi API danh tính của provider theo đúng tài liệu.</li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Tạo verifier + challenge PKCE trong shell
verifier=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')
challenge=$(printf %s "$verifier" | openssl dgst -sha256 -binary | openssl base64 | tr '+/' '-_' | tr -d '=')

# Cấu hình OIDC của Google: endpoint, JWKS, thuật toán hỗ trợ
curl -s https://accounts.google.com/.well-known/openid-configuration | jq

# Public key để kiểm chữ ký ID token
curl -s https://www.googleapis.com/oauth2/v3/certs | jq '.keys[].kid'

# DevTools → Network, bật "Preserve log": xem chuỗi 302 /auth → /callback`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/auth-session-jwt">Session vs JWT</a>, <a href="#/lesson/tls-handshake">TLS</a>,{' '}
        <a href="#/lesson/web-security">Bảo mật web</a>, <a href="#/lesson/rest-api-design">Thiết kế REST API</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'oauth2-oidc',
  section: 'api',
  order: 703,
  level: 'Middle',
  title: 'OAuth 2.0 & OpenID Connect: đăng nhập bằng Google',
  short: 'OAuth2 & OIDC',
  summary:
    'Authorization code flow với PKCE: redirect, code, đổi lấy access token, ID token, và vì sao không đưa token qua URL.',
  code: [
    { name: 'client', lang: 'go', source: '', variants: CLIENT, caption: 'Backend shop.vn (OAuth client)' },
    { name: 'flow.txt', lang: 'text', source: FLOW, caption: 'Các message trên dây' },
  ],
  inputs: [
    {
      key: 'attack',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'none', label: 'Đăng nhập bình thường' },
        { value: 'leak', label: 'Authorization code bị lộ' },
        { value: 'csrf', label: 'Login CSRF (gài callback)' },
      ],
    },
    { key: 'pkce', label: 'Dùng PKCE', type: 'toggle' },
    { key: 'state', label: 'Kiểm tra state', type: 'toggle' },
    { key: 'nonce', label: 'Kiểm tra nonce ID token', type: 'toggle', hint: 'Nonce phải khớp giao dịch đăng nhập đang chờ trong phiên' },
  ],
  defaults: { attack: 'none', pkce: true, state: true, nonce: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Trình duyệt / state' },
    { tone: 'kernel', label: 'shop.vn (client)' },
    { tone: 'net', label: 'Google (auth server, API)' },
    { tone: 'dns', label: 'PKCE / ID token' },
    { tone: 'ok', label: 'Thành công / bị chặn đúng' },
    { tone: 'danger', label: 'Kẻ tấn công / bị lộ' },
  ],
};

export default lesson;
