// Lớp bảo vệ HTTP dùng chung: header bảo mật, giới hạn tần suất (rate limit) trong bộ nhớ,
// xác định IP thật của người dùng sau Cloudflare tunnel, và xử lý lỗi không lộ stack.
import net from 'node:net';
import { config } from './config.mjs';
import { securityLog } from './seclog.mjs';

/* ---------------- IP người dùng ---------------- */

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * IP của người dùng. Mọi request production đi qua cloudflared trên cùng máy (kết nối từ loopback),
 * nên chỉ tin CF-Connecting-IP khi socket đến từ loopback; ngược lại dùng req.ip
 * (trust proxy = 'loopback' nên X-Forwarded-For từ nơi khác bị bỏ qua).
 */
export function clientIp(req) {
  const remote = req.socket?.remoteAddress ?? '';
  if (LOOPBACK.has(remote)) {
    const cf = req.get('cf-connecting-ip');
    if (typeof cf === 'string' && cf.length <= 45 && net.isIP(cf.trim())) return cf.trim();
  }
  return req.ip ?? remote ?? 'unknown';
}

/** Middleware đầu chuỗi: tính IP thật một lần (req.clientIp) để log/rate limit dùng chung. */
export function identifyClient(req, _res, next) {
  req.clientIp = clientIp(req);
  next();
}

/* ---------------- Geo allowlist ---------------- */

/**
 * GEO_ALLOW: danh sách mã quốc gia (CF-IPCountry), mặc định "VN". "*" hoặc chuỗi rỗng (đặt tường minh) = tắt.
 * GEO_ALLOW_PATHS: tiền tố đường dẫn được miễn (vd. "/robots.txt,/sitemap.xml"), mặc định không có.
 * Chỉ đọc CF-IPCountry khi socket đến từ loopback (cloudflared). Không có header (gọi trực tiếp, test) → cho qua.
 * XX (không rõ) và T1 (Tor) bị chặn trừ khi được liệt kê.
 */
const geoRaw = process.env.GEO_ALLOW === undefined ? 'VN' : process.env.GEO_ALLOW;
const GEO_ALLOW = geoRaw.trim() === '' || geoRaw.trim() === '*' ? null : new Set(geoRaw.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean));
const GEO_EXEMPT = (process.env.GEO_ALLOW_PATHS ?? '').split(',').map((s) => s.trim()).filter((s) => s.startsWith('/'));
export const geoConfig = { allow: GEO_ALLOW ? [...GEO_ALLOW] : '*', exempt: GEO_EXEMPT };

export function geoGuard(req, res, next) {
  if (!GEO_ALLOW || !LOOPBACK.has(req.socket?.remoteAddress ?? '')) return next();
  const raw = req.get('cf-ipcountry');
  if (raw === undefined) return next();
  const country = String(raw).trim().toUpperCase();
  if (GEO_ALLOW.has(country) || GEO_EXEMPT.some((p) => req.path === p || req.path.startsWith(p.endsWith('/') ? p : p + '/'))) return next();
  securityLog('geo_block', req, { country: country.slice(0, 4) }, `geo|${req.clientIp}`);
  res.set('Cache-Control', 'no-store');
  if (req.path.startsWith('/api/')) return res.status(403).json({ error: 'not available in your region' });
  res.status(403).type('text/plain; charset=utf-8').send('CodeTrace is not available in your region.');
}

/* ---------------- Giới hạn request ---------------- */

const URL_MAX = 4096;
/** URL quá dài → 414 (trước khi router/regex phải xử lý). */
export function urlGuard(req, res, next) {
  if ((req.originalUrl ?? req.url).length > URL_MAX) {
    securityLog('validation_reject', req, { status: 414, reason: 'url too long' }, `414|${req.clientIp}`);
    return res.status(414).json({ error: 'URI too long' });
  }
  next();
}

/** API/auth trả dữ liệu cá nhân: không cho trình duyệt/proxy lưu cache. Không phục vụ source map. */
export function noStore(_req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}
export function blockSourceMaps(req, res, next) {
  if (/\.map$/i.test(req.path)) return res.status(404).type('text/plain').send('Not found');
  next();
}

/**
 * Ghi nhật ký cho phản hồi bất thường: 400/403/413/414/429 (validate, CSRF, rate limit) và 5xx.
 * Lý do lấy từ trường "error" của JSON trả về (đã là thông điệp ngắn do server soạn, không phải payload).
 */
export function auditResponses(req, res, next) {
  const json = res.json.bind(res);
  res.json = (body) => {
    if (body && typeof body.error === 'string') res.locals.auditReason = body.error.slice(0, 160);
    return json(body);
  };
  res.on('finish', () => {
    const s = res.statusCode;
    if (s < 400 || s === 401 || s === 404 || res.locals.audited) return;
    if (s === 414) return; // đã ghi ở urlGuard
    const event = s >= 500 ? 'server_error' : s === 429 ? 'rate_limit' : s === 403 ? 'forbidden' : 'validation_reject';
    const route = (req.baseUrl ?? '') + (req.route?.path ?? '');
    securityLog(event, req, { status: s, route: route || undefined, reason: res.locals.auditReason }, s >= 500 ? undefined : `${event}|${req.clientIp}|${req.path}`);
  });
  next();
}

/* ---------------- Rate limit ---------------- */

const buckets = new Map(); // key → { count, resetAt }
const MAX_KEYS = 50_000;
/** Hệ số nhân mọi giới hạn (vd. RATE_LIMIT_SCALE=20 cho script kiểm thử tự động gửi request dồn dập). */
const SCALE = Math.max(1, Number(process.env.RATE_LIMIT_SCALE) || 1);

setInterval(() => {
  const now = Date.now();
  for (const [key, b] of buckets) if (b.resetAt <= now) buckets.delete(key);
}, 60_000).unref();

/**
 * Giới hạn số request trong một cửa sổ thời gian cố định.
 *   name   : tên nhóm (để các nhóm không dùng chung bộ đếm)
 *   by     : 'ip' | 'user' (user: theo tài khoản nếu đã đăng nhập, không thì theo IP)
 *   methods: chỉ đếm các method này (mặc định: mọi method)
 */
export function rateLimit({ name, windowMs, max: baseMax, by = 'ip', methods, html = false }) {
  const max = baseMax * SCALE;
  return (req, res, next) => {
    if (methods && !methods.includes(req.method)) return next();
    const who = by === 'user' && req.user ? `u:${req.user.id}` : `ip:${clientIp(req)}`;
    const key = `${name}|${who}`;
    const now = Date.now();
    let b = buckets.get(key);
    if (!b || b.resetAt <= now) {
      if (!b && buckets.size >= MAX_KEYS) buckets.delete(buckets.keys().next().value); // chặn tràn bộ nhớ
      b = { count: 0, resetAt: now + windowMs };
      buckets.set(key, b);
    }
    b.count++;
    if (b.count > max) {
      const retry = Math.max(1, Math.ceil((b.resetAt - now) / 1000));
      res.set('Retry-After', String(retry));
      const message = `Bạn thao tác quá nhanh. Thử lại sau ${retry} giây.`;
      if (html) return res.status(429).type('text/plain; charset=utf-8').send(message);
      return res.status(429).json({ error: message });
    }
    next();
  };
}

/* ---------------- Header bảo mật ---------------- */

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  // 'unsafe-inline' cho style: thuộc tính style do React/thư viện sinh; không cho phép script inline.
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  // Ảnh đại diện GitHub/Google (https), data:/blob: cho ảnh/tải xuống sinh ở trình duyệt
  "img-src 'self' data: blob: https:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const HSTS = config.appUrl.startsWith('https://');

export function securityHeaders(_req, res, next) {
  res.set({
    'Content-Security-Policy': CSP,
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  });
  if (HSTS) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}

/* ---------------- Lỗi ---------------- */

/** Trả JSON gọn, không bao giờ lộ stack. Lỗi của body-parser (JSON sai, quá lớn) là lỗi 4xx của client. */
export function errorHandler(err, req, res, _next) {
  if (res.headersSent) return res.end();
  const status = Number(err?.status ?? err?.statusCode);
  if (status >= 400 && status < 500) {
    const error =
      err.type === 'entity.too.large' ? 'request body too large'
      : err.type === 'entity.parse.failed' ? 'invalid JSON body'
      : err.expose && typeof err.message === 'string' ? err.message.slice(0, 200)
      : 'bad request';
    return res.status(status).json({ error });
  }
  console.error('[server]', req.method, req.path, err);
  res.status(500).json({ error: 'internal error' });
}
