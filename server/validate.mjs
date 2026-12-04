// Kiểm tra dữ liệu do client gửi lên (params/query/body). Nhỏ gọn, không thêm thư viện.
// Quy ước: hàm is*/valid* trả boolean; route trả 400 + {error} khi không hợp lệ.

export const LESSON_ID = /^[a-z0-9-]{1,64}$/;
/** Mã do trình duyệt sinh cho lượt làm/thao tác (UUID hoặc chuỗi ngẫu nhiên). */
export const CLIENT_ID = /^[a-zA-Z0-9-]{16,64}$/;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PROVIDERS = ['github', 'google'];

export const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Body phải là object (hoặc rỗng khi express.json không chạy vì thiếu Content-Type). */
export const bodyOf = (req) => (isPlainObject(req.body) ? req.body : {});

/** Object chỉ chứa các khoá cho phép. */
export const onlyKeys = (obj, keys) => isPlainObject(obj) && Object.keys(obj).every((k) => keys.includes(k));

/** Chuỗi có độ dài (sau trim với min, nguyên bản với max) trong khoảng. */
export const isText = (v, min, max) => typeof v === 'string' && v.trim().length >= min && v.length <= max;

export const isIntIn = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

export const matches = (re, v) => typeof v === 'string' && re.test(v);

export const badRequest = (res, error = 'invalid input') => res.status(400).json({ error });

/** Middleware: kiểm tra req.params[name] theo regex, sai → 400. */
export const param = (name, re, error = `invalid ${name}`) => (req, res, next) =>
  matches(re, req.params[name]) ? next() : badRequest(res, error);

/** Cắt chuỗi hồ sơ từ nhà cung cấp OAuth; trả null nếu không phải chuỗi. */
export const clip = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : null);

/** Chỉ nhận URL https (ảnh đại diện) để không lưu javascript:/data: vào hồ sơ. */
export function httpsUrl(v, max = 500) {
  if (typeof v !== 'string' || v.length > max) return null;
  try {
    return new URL(v).protocol === 'https:' ? v : null;
  } catch {
    return null;
  }
}
