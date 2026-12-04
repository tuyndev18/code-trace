// Nhật ký bảo mật: JSON lines, chỉ ghi nối (append), xoay vòng theo kích thước (mặc định 5MB × 3 file cũ).
// Không bao giờ ghi mật khẩu/token/cookie/query string/body. Các sự kiện lặp (geo, rate limit, validate)
// được gộp: mỗi khoá tối đa 1 dòng/phút, kèm số lần đã bỏ qua.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, config } from './config.mjs';

// Mặc định logs/security.log. Khi DB nằm ngoài thư mục dự án (script kiểm thử dùng DB tạm) thì ghi cạnh DB đó,
// để test không trộn vào nhật ký thật. SECURITY_LOG đặt tường minh thì luôn thắng.
const dbOutside = !path.resolve(config.databasePath).toLowerCase().startsWith(path.resolve(ROOT).toLowerCase() + path.sep);
const FILE = process.env.SECURITY_LOG
  ? path.resolve(ROOT, process.env.SECURITY_LOG)
  : dbOutside ? path.join(path.dirname(config.databasePath), 'security.log') : path.join(ROOT, 'logs', 'security.log');
const MAX_BYTES = Math.max(64 * 1024, Number(process.env.SECURITY_LOG_MAX_BYTES) || 5 * 1024 * 1024);
const KEEP = 3;

let size = -1;
let broken = false;

function rotate() {
  for (let i = KEEP - 1; i >= 1; i--) {
    try { fs.renameSync(`${FILE}.${i}`, `${FILE}.${i + 1}`); } catch { /* chưa có */ }
  }
  try { fs.renameSync(FILE, `${FILE}.1`); } catch { /* chưa có */ }
  size = 0;
}

function write(line) {
  if (broken) return;
  try {
    if (size < 0) {
      fs.mkdirSync(path.dirname(FILE), { recursive: true });
      try { size = fs.statSync(FILE).size; } catch { size = 0; }
    }
    const bytes = Buffer.byteLength(line);
    if (size + bytes > MAX_BYTES) rotate();
    fs.appendFileSync(FILE, line);
    size += bytes;
  } catch (e) {
    broken = true; // không để lỗi ghi log làm hỏng request; báo một lần
    console.error('[seclog] không ghi được nhật ký bảo mật:', e.code ?? e.message);
  }
}

const PATH_MAX = 200;
/** Thông tin request an toàn để ghi: IP thật, CF-Ray, method, path (bỏ query). */
export function requestInfo(req) {
  const ip = req?.clientIp ?? req?.ip ?? req?.socket?.remoteAddress ?? null;
  const ray = req?.get?.('cf-ray');
  const country = req?.get?.('cf-ipcountry');
  return {
    ip,
    ray: typeof ray === 'string' ? ray.slice(0, 40) : undefined,
    country: typeof country === 'string' ? country.slice(0, 4) : undefined,
    method: req?.method,
    path: typeof req?.originalUrl === 'string' ? req.originalUrl.split('?')[0].slice(0, PATH_MAX) : undefined,
    user: req?.user?.id,
  };
}

const throttle = new Map(); // key → { until, suppressed }
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of throttle) if (v.until <= now && !v.suppressed) throttle.delete(k);
}, 5 * 60_000).unref();

/**
 * Ghi một sự kiện. throttleKey (tuỳ chọn): gộp sự kiện cùng khoá, tối đa 1 dòng/phút.
 * extra: chỉ truyền dữ liệu không nhạy cảm (lý do, mã trạng thái, user id…).
 */
export function securityLog(event, req, extra = {}, throttleKey) {
  let suppressed;
  if (throttleKey) {
    const now = Date.now();
    const t = throttle.get(throttleKey);
    if (t && t.until > now) { t.suppressed++; return; }
    suppressed = t?.suppressed || undefined;
    throttle.set(throttleKey, { until: now + 60_000, suppressed: 0 });
    if (throttle.size > 20_000) throttle.delete(throttle.keys().next().value);
  }
  const entry = { ts: new Date().toISOString(), event, ...(req ? requestInfo(req) : {}), ...extra, ...(suppressed ? { suppressed } : {}) };
  write(JSON.stringify(entry) + '\n');
}

export const SECURITY_LOG_FILE = FILE;
