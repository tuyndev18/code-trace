// Kiểm tra cấu hình lúc khởi động. Chỉ báo TÊN biến và vấn đề, không bao giờ in giá trị.
// Các vấn đề này không chặn server (đăng nhập chỉ bị ẩn khi thiếu OAuth) nhưng được ghi to vào log lỗi + nhật ký bảo mật.
import { config } from './config.mjs';
import { securityLog } from './seclog.mjs';

const MIN_SECRET = 32;

export function checkConfig() {
  const production = process.env.NODE_ENV === 'production';
  const problems = [];
  for (const [name, p] of [['GITHUB', config.github], ['GOOGLE', config.google]]) {
    if (Boolean(p.clientId) !== Boolean(p.clientSecret)) problems.push(`${name}_CLIENT_ID và ${name}_CLIENT_SECRET phải cùng có hoặc cùng trống`);
    else if (p.clientSecret && p.clientSecret.length < MIN_SECRET) problems.push(`${name}_CLIENT_SECRET ngắn hơn ${MIN_SECRET} ký tự (nghi sai/yếu)`);
  }
  if (production) {
    if (!config.appUrl.startsWith('https://')) problems.push('APP_URL không phải https:// ở production');
    if (!config.cookieSecure) problems.push('cookie phiên không có Secure ở production (COOKIE_SECURE=false?)');
    if (!config.github.clientId && !config.google.clientId) problems.push('chưa cấu hình cách đăng nhập nào (GitHub/Google)');
  }
  if (!(config.session.maxAgeDays >= 1 && config.session.maxAgeDays <= 90)) problems.push('SESSION_DAYS nên trong khoảng 1..90');
  for (const p of problems) console.error(`⚠ [config] ${p}`);
  if (problems.length) securityLog('config_warning', null, { problems });
  return problems;
}
