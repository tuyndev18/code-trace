// Chèn sẵn meta SEO theo từng trang vào index.html trước khi trả về.
// Bot không chạy JavaScript (Facebook, Zalo, Slack, X, một phần Bing…) nhờ vậy vẫn thấy đúng tiêu đề, mô tả,
// canonical của từng bài. Dữ liệu lấy từ dist/seo.json do plugin scripts/vite-plugin-seo.ts sinh lúc build.
//
// Trang không có trong seo.json (đường dẫn sai, link kiểu cũ) trả mã 404 + noindex, nhưng vẫn kèm app
// để router trên trình duyệt hiện trang "Không tìm thấy" hoặc tự chuyển link cũ sang đường dẫn mới.
import fs from 'node:fs';
import path from 'node:path';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Thay content="" của thẻ meta có thuộc tính attr="key". */
const setMeta = (html, attr, key, value) =>
  html.replace(new RegExp(`(<meta\\s+${attr}="${key}"\\s+content=")[^"]*(")`), `$1${esc(value)}$2`);

export function render(html, data, reqPath) {
  const p = reqPath.replace(/\/+$/, '') || '/';
  const meta = data.pages[p];
  if (!meta) return { status: 404, html: setMeta(html, 'name', 'robots', 'noindex, follow') };

  const url = data.site + p;
  let out = html.replace(/<title>[^<]*<\/title>/, `<title>${esc(meta.title)}</title>`);
  out = out.replace(/(<link\s+rel="canonical"\s+href=")[^"]*(")/, `$1${esc(url)}$2`);
  out = setMeta(out, 'name', 'description', meta.description);
  out = setMeta(out, 'name', 'robots', meta.noindex ? 'noindex, follow' : 'index, follow');
  out = setMeta(out, 'property', 'og:type', meta.type ?? 'website');
  out = setMeta(out, 'property', 'og:title', meta.title);
  out = setMeta(out, 'property', 'og:description', meta.description);
  out = setMeta(out, 'property', 'og:url', url);
  out = setMeta(out, 'name', 'twitter:title', meta.title);
  out = setMeta(out, 'name', 'twitter:description', meta.description);
  return { status: 200, html: out };
}

/** Middleware trả index.html đã chèn meta. Đọc lại file khi bản build đổi (autobuild thay dist/ lúc server đang chạy). */
export function spaHandler(dist) {
  const indexFile = path.join(dist, 'index.html');
  const seoFile = path.join(dist, 'seo.json');
  let cache = { key: '', html: '', data: null };

  const load = () => {
    const key = [indexFile, seoFile].map((f) => (fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0)).join(':');
    if (key !== cache.key) {
      const html = fs.readFileSync(indexFile, 'utf8');
      let data = null;
      try {
        data = JSON.parse(fs.readFileSync(seoFile, 'utf8'));
      } catch {
        /* bản build cũ chưa có seo.json: trả index.html nguyên bản */
      }
      cache = { key, html, data };
    }
    return cache;
  };

  return (req, res, next) => {
    let c;
    try {
      c = load();
    } catch (e) {
      return next(e);
    }
    res.set('Cache-Control', 'no-cache');
    if (!c.data) return res.type('html').send(c.html);
    const { status, html } = render(c.html, c.data, req.path);
    res.status(status).type('html').send(html);
  };
}
