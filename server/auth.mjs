// Đăng nhập bằng GitHub (OAuth 2.0) hoặc Google (OpenID Connect, có PKCE + nonce) và quản lý phiên bằng cookie HttpOnly.
// Một tài khoản có thể liên kết nhiều cách đăng nhập (bảng identities).
import crypto from 'node:crypto';
import { Router } from 'express';
import { config, githubConfigured, googleConfigured } from './config.mjs';
import { db, tx } from './db.mjs';
import { clip, httpsUrl } from './validate.mjs';
import { securityLog } from './seclog.mjs';

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const b64url = (buf) => Buffer.from(buf).toString('base64url');

/** Đọc cookie từ header (không cần thêm thư viện). Giá trị mã hoá sai hoặc quá dài coi như không có (không ném lỗi → 500). */
export function readCookie(req, name) {
  const raw = req.headers.cookie ?? '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      const value = part.slice(i + 1).trim();
      if (value.length > 512) return undefined;
      try {
        return decodeURIComponent(value);
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export function setCookie(res, name, value, maxAgeSec) {
  const attrs = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (config.cookieSecure) attrs.push('Secure');
  res.append('Set-Cookie', attrs.join('; '));
}

/** Chỉ cho quay về đường dẫn nội bộ của app ("/courses/...") để tránh open redirect. */
function safeReturn(v) {
  return typeof v === 'string' && v.length <= 512 && /^\/(?!\/)[\w\-/]*$/.test(v) ? v : '/';
}

/** Xoá cookie với cùng thuộc tính (Path, HttpOnly, SameSite, Secure) như lúc đặt. */
export const clearCookie = (res, name) => setCookie(res, name, '', 0);

/** code/state do nhà cung cấp OAuth trả về: chỉ ký tự an toàn, độ dài hợp lý. */
const OAUTH_CODE = /^[\w\-./~+=%]{1,2048}$/;
const OAUTH_STATE = /^[\w-]{16,64}$/;

/** Token phiên từ cookie (tên mới, hoặc tên cũ trước khi có tiền tố __Host-). */
function sessionToken(req) {
  const { cookieName, legacyCookieName } = config.session;
  const current = readCookie(req, cookieName);
  if (current || legacyCookieName === cookieName) return { token: current, legacy: false };
  const old = readCookie(req, legacyCookieName);
  return { token: old, legacy: Boolean(old) };
}

/** Xoá cookie phiên (cả tên cũ lẫn tên mới). */
export function clearSessionCookies(res) {
  clearCookie(res, config.session.cookieName);
  if (config.session.legacyCookieName !== config.session.cookieName) clearCookie(res, config.session.legacyCookieName);
}

/** Middleware: gắn req.user nếu cookie phiên hợp lệ (chưa quá hạn tuyệt đối và chưa bỏ không quá idleDays). */
export function loadUser(req, res, next) {
  const { token, legacy } = sessionToken(req);
  if (token) {
    const hash = sha256(token);
    const row = db
      .prepare(
        `SELECT u.id, u.login, u.name, u.email, u.avatar_url, u.last_lesson
           FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ? AND s.expires_at > datetime('now')
            AND COALESCE(s.last_seen_at, s.created_at) > datetime('now', ?)`,
      )
      .get(hash, `-${config.session.idleDays} days`);
    if (row) {
      req.user = row;
      req.sessionHash = hash;
      if (legacy) {
        // Chuyển cookie cũ sang tên __Host-, giữ nguyên hạn còn lại của phiên
        const left = db.prepare("SELECT CAST((julianday(expires_at) - julianday('now')) * 86400 AS INTEGER) AS s FROM sessions WHERE token_hash = ?").get(hash)?.s ?? 0;
        if (left > 0) setCookie(res, config.session.cookieName, token, left);
        clearCookie(res, config.session.legacyCookieName);
      }
      // Ghi "lần cuối dùng" cho trang Thiết bị đăng nhập; tối đa 5 phút một lần để không ghi DB ở mọi request
      db.prepare(
        `UPDATE sessions SET last_seen_at = datetime('now')
          WHERE token_hash = ? AND (last_seen_at IS NULL OR last_seen_at < datetime('now', '-5 minutes'))`,
      ).run(hash);
    }
  }
  next();
}

export function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'unauthenticated' });
  next();
}

/** Trang lỗi ngắn gọn, có nút quay lại app. */
function fail(res, status, msg) {
  securityLog('auth_failure', res.req, { status, reason: String(msg).slice(0, 160) });
  res.locals.audited = true;
  res
    .status(status)
    .type('html')
    .send(
      `<!doctype html><meta charset="utf-8"><title>Đăng nhập thất bại</title><body style="font-family:system-ui;max-width:520px;margin:15vh auto;padding:0 16px"><h2>Đăng nhập thất bại</h2><p>${msg}</p><p><a href="${config.appUrl}/">← Quay lại CodeTrace</a></p></body>`,
    );
}

/** Bước 1 chung: tạo state (và PKCE/nonce cho Google), lưu lại, đặt cookie state. */
function beginOAuth(req, res, provider) {
  const state = b64url(crypto.randomBytes(24));
  const verifier = provider === 'google' ? b64url(crypto.randomBytes(32)) : null;
  const nonce = provider === 'google' ? b64url(crypto.randomBytes(16)) : null;
  // ?link=1 khi đang đăng nhập: liên kết thêm cách đăng nhập này vào tài khoản hiện tại
  const linkUserId = req.query.link === '1' && req.user ? req.user.id : null;
  db.prepare('INSERT INTO oauth_states (state, return_to, provider, code_verifier, nonce, link_user_id) VALUES (?, ?, ?, ?, ?, ?)').run(
    state,
    safeReturn(req.query.return),
    provider,
    verifier,
    nonce,
    linkUserId,
  );
  // Cookie state: callback chỉ chấp nhận nếu đúng trình duyệt đã bắt đầu đăng nhập (chống login CSRF)
  setCookie(res, config.session.oauthStateCookie, state, 600);
  return { state, verifier, nonce };
}

/** Bước 2 chung: kiểm tra state ở callback, trả về bản ghi đã lưu (hoặc null). */
function takeState(req, res, provider) {
  const { state } = req.query;
  const cookieState = readCookie(req, config.session.oauthStateCookie);
  clearCookie(res, config.session.oauthStateCookie);
  if (typeof state !== 'string' || !OAUTH_STATE.test(state) || state !== cookieState) return null;
  const saved = db
    .prepare("SELECT * FROM oauth_states WHERE state = ? AND provider = ? AND created_at > datetime('now', '-10 minutes')")
    .get(state, provider);
  db.prepare('DELETE FROM oauth_states WHERE state = ?').run(state);
  return saved ?? null;
}

/**
 * Hoàn tất đăng nhập: tìm tài khoản theo (provider, subject), tạo mới nếu chưa có,
 * hoặc gắn danh tính vào tài khoản đang đăng nhập (chế độ liên kết). Trả về đường dẫn quay về.
 */
function completeLogin(req, res, saved, provider, rawSubject, raw) {
  // Hồ sơ từ nhà cung cấp vẫn là dữ liệu bên ngoài: giới hạn độ dài, ảnh đại diện chỉ nhận https
  const subject = String(rawSubject).slice(0, 255);
  const profile = {
    login: clip(raw.login, 100) ?? `${provider}-${subject.slice(-6)}`,
    name: clip(raw.name, 200),
    email: clip(raw.email, 320),
    avatarUrl: httpsUrl(raw.avatarUrl),
  };
  const token = crypto.randomBytes(32).toString('base64url');
  const linking = Boolean(saved.link_user_id);
  const result = tx(() => {
    const ident = db.prepare('SELECT user_id FROM identities WHERE provider = ? AND subject = ?').get(provider, subject);
    let userId;
    if (linking) {
      if (ident && ident.user_id !== saved.link_user_id) return { error: 'Tài khoản này đã được liên kết với một hồ sơ CodeTrace khác.' };
      userId = saved.link_user_id;
      if (!ident) db.prepare('INSERT INTO identities (provider, subject, user_id, email) VALUES (?, ?, ?, ?)').run(provider, subject, userId, profile.email);
    } else if (ident) {
      userId = ident.user_id;
    } else {
      // Không tự gộp tài khoản theo email: email ở mỗi nhà cung cấp chưa chắc đã được xác minh.
      // Muốn dùng chung một hồ sơ thì đăng nhập trước rồi "Liên kết" ở trang Hồ sơ học tập.
      userId = Number(
        db
          .prepare('INSERT INTO users (login, name, email, avatar_url) VALUES (?, ?, ?, ?)')
          .run(profile.login, profile.name, profile.email, profile.avatarUrl).lastInsertRowid,
      );
      db.prepare('INSERT INTO identities (provider, subject, user_id, email) VALUES (?, ?, ?, ?)').run(provider, subject, userId, profile.email);
    }
    // Bổ sung thông tin còn thiếu, không ghi đè thông tin người dùng đã có
    db.prepare(
      `UPDATE users SET name = COALESCE(name, ?), email = COALESCE(email, ?), avatar_url = COALESCE(avatar_url, ?),
         last_login_at = datetime('now') WHERE id = ?`,
    ).run(profile.name, profile.email, profile.avatarUrl, userId);
    if (!linking) {
      db.prepare(`INSERT INTO sessions (token_hash, user_id, expires_at, user_agent, last_seen_at) VALUES (?, ?, datetime('now', ?), ?, datetime('now'))`).run(
        sha256(token),
        userId,
        `+${config.session.maxAgeDays} days`,
        String(req.headers['user-agent'] ?? '').slice(0, 200),
      );
    }
    return { userId };
  });
  if (result.error) return fail(res, 409, result.error);
  securityLog(linking ? 'auth_link' : 'auth_success', req, { provider, userId: result.userId });
  if (!linking) setCookie(res, config.session.cookieName, token, config.session.maxAgeDays * 86400);
  res.redirect(config.appUrl + saved.return_to);
}

export const authRouter = Router();

/* ---------------- GitHub ---------------- */

authRouter.get('/github', (req, res) => {
  if (!githubConfigured()) return fail(res, 503, 'Chưa cấu hình GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET trong .env.');
  const { state } = beginOAuth(req, res, 'github');
  const url = new URL('https://github.com/login/oauth/authorize');
  url.searchParams.set('client_id', config.github.clientId);
  url.searchParams.set('redirect_uri', config.github.callbackUrl);
  url.searchParams.set('scope', 'read:user');
  url.searchParams.set('state', state);
  url.searchParams.set('allow_signup', 'true');
  res.redirect(url.toString());
});

authRouter.get('/github/callback', async (req, res) => {
  const saved = takeState(req, res, 'github');
  if (!saved || typeof req.query.code !== 'string' || !OAUTH_CODE.test(req.query.code)) return fail(res, 400, 'Yêu cầu đăng nhập không hợp lệ hoặc đã hết hạn. Hãy thử lại.');
  try {
    // Đổi code lấy access token (kênh server ↔ GitHub, client_secret không bao giờ tới trình duyệt)
    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: config.github.clientId,
        client_secret: config.github.clientSecret,
        code: req.query.code,
        redirect_uri: config.github.callbackUrl,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const tokenJson = await tokenRes.json();
    if (!tokenJson.access_token) throw new Error(tokenJson.error_description ?? 'không nhận được access token');
    const userRes = await fetch('https://api.github.com/user', {
      headers: { Authorization: `Bearer ${tokenJson.access_token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'CodeTrace' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!userRes.ok) throw new Error(`GitHub /user trả về ${userRes.status}`);
    const gh = await userRes.json();
    // Không lưu access token của GitHub: chỉ cần danh tính để đăng nhập
    completeLogin(req, res, saved, 'github', String(gh.id), {
      login: gh.login,
      name: gh.name ?? null,
      email: null,
      avatarUrl: gh.avatar_url ?? null,
    });
  } catch (e) {
    console.error('[auth] GitHub callback lỗi:', e.message);
    fail(res, 502, 'Không đăng nhập được với GitHub. Hãy thử lại sau.');
  }
});

/* ---------------- Google (OpenID Connect) ---------------- */

authRouter.get('/google', (req, res) => {
  if (!googleConfigured()) return fail(res, 503, 'Chưa cấu hình GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET trong .env.');
  const { state, verifier, nonce } = beginOAuth(req, res, 'google');
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', config.google.clientId);
  url.searchParams.set('redirect_uri', config.google.callbackUrl);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', state);
  url.searchParams.set('nonce', nonce);
  // PKCE: kể cả khi code bị lộ, kẻ tấn công không đổi được ra token vì không có code_verifier
  url.searchParams.set('code_challenge', b64url(crypto.createHash('sha256').update(verifier).digest()));
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('prompt', 'select_account');
  res.redirect(url.toString());
});

/** Giải mã phần payload của ID token (JWT). */
function decodeJwtPayload(jwt) {
  const part = String(jwt).split('.')[1];
  if (!part) throw new Error('ID token sai định dạng');
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

authRouter.get('/google/callback', async (req, res) => {
  const saved = takeState(req, res, 'google');
  if (req.query.error) return fail(res, 400, 'Bạn đã huỷ đăng nhập với Google.');
  if (!saved || typeof req.query.code !== 'string' || !OAUTH_CODE.test(req.query.code)) return fail(res, 400, 'Yêu cầu đăng nhập không hợp lệ hoặc đã hết hạn. Hãy thử lại.');
  try {
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: req.query.code,
        client_id: config.google.clientId,
        client_secret: config.google.clientSecret,
        redirect_uri: config.google.callbackUrl,
        grant_type: 'authorization_code',
        code_verifier: saved.code_verifier,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const tokenJson = await tokenRes.json();
    if (!tokenJson.id_token) throw new Error(tokenJson.error_description ?? tokenJson.error ?? 'không nhận được id_token');
    // ID token nhận trực tiếp từ token endpoint của Google qua TLS, đã xác thực bằng client_secret,
    // nên theo OpenID Connect Core (mục 3.1.3.7) có thể dựa vào TLS thay cho kiểm tra chữ ký.
    // Vẫn kiểm tra đủ các claim bắt buộc:
    const c = decodeJwtPayload(tokenJson.id_token);
    const now = Math.floor(Date.now() / 1000);
    if (!['https://accounts.google.com', 'accounts.google.com'].includes(c.iss)) throw new Error('iss không hợp lệ');
    if (c.aud !== config.google.clientId) throw new Error('aud không khớp client_id');
    if (typeof c.exp !== 'number' || c.exp < now - 60) throw new Error('ID token đã hết hạn');
    if (c.nonce !== saved.nonce) throw new Error('nonce không khớp');
    if (!c.sub) throw new Error('thiếu sub');
    const email = c.email_verified ? c.email ?? null : null; // chỉ lưu email đã được Google xác minh
    completeLogin(req, res, saved, 'google', String(c.sub), {
      login: email ? email.split('@')[0] : `google-${String(c.sub).slice(-6)}`,
      name: c.name ?? null,
      email,
      avatarUrl: c.picture ?? null,
    });
  } catch (e) {
    console.error('[auth] Google callback lỗi:', e.message);
    fail(res, 502, 'Không đăng nhập được với Google. Hãy thử lại sau.');
  }
});

authRouter.post('/logout', (req, res) => {
  const { token } = sessionToken(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
  if (req.user) securityLog('logout', req);
  clearSessionCookies(res);
  res.json({ ok: true });
});
