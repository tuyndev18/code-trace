// Sinh bộ icon + ảnh chia sẻ (Open Graph) từ public/favicon.svg vào public/.
//   node scripts/gen-icons.mjs
// Cần Edge (Windows) hoặc Chrome; đổi bằng BROWSER=chrome|msedge. Chỉ chạy lại khi đổi logo hoặc ảnh chia sẻ.
//
// Kết quả (đã commit, build không cần chạy lại):
//   favicon.ico             16/32/48 px cho trình duyệt cũ và /favicon.ico
//   apple-touch-icon.png    180 px, nền tràn viền (iOS tự bo góc)
//   icon-192.png, icon-512.png       icon PWA bo góc
//   icon-maskable-512.png   icon PWA "maskable": nền tràn viền, logo nằm trong vùng an toàn 80%
//   og-image.png            1200×630 cho Facebook/Zalo/Slack/X khi chia sẻ link
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUB = path.join(ROOT, 'public');
const svg = fs.readFileSync(path.join(PUB, 'favicon.svg'), 'utf8');

// Tách nền và hình logo từ favicon.svg để ghép biến thể tràn viền / maskable
const defs = svg.match(/<defs>[\s\S]*?<\/defs>/)[0];
const mark = svg.replace(/^[\s\S]*?<rect[^>]*\/>/, '').replace(/<\/svg>\s*$/, '');
const fullBleed = (scale) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${defs}<rect width="64" height="64" fill="url(#g)"/>` +
  `<g transform="translate(32 32) scale(${scale}) translate(-32 -32)">${mark}</g></svg>`;

const dataUrl = (s) => `data:image/svg+xml;base64,${Buffer.from(s).toString('base64')}`;

const browser = await chromium.launch({ channel: process.env.BROWSER ?? (process.platform === 'win32' ? 'msedge' : 'chrome') });
const page = await browser.newPage();

async function png(svgText, size) {
  // Viewport cố định (Chromium không chụp được viewport quá nhỏ như 16px), chỉ cắt đúng vùng ảnh
  await page.setViewportSize({ width: 512, height: 512 });
  await page.setContent(`<html><body style="margin:0;background:transparent"><img src="${dataUrl(svgText)}" width="${size}" height="${size}" style="display:block"></body></html>`);
  await page.locator('img').evaluate((img) => img.decode());
  return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}

const write = (name, buf) => {
  fs.writeFileSync(path.join(PUB, name), buf);
  console.log(`  public/${name}  ${(buf.length / 1024).toFixed(1)} KB`);
};

write('apple-touch-icon.png', await png(fullBleed(0.9), 180));
write('icon-192.png', await png(svg, 192));
write('icon-512.png', await png(svg, 512));
write('icon-maskable-512.png', await png(fullBleed(0.72), 512));

// favicon.ico: nhiều ảnh PNG gói trong container ICO (hợp lệ từ Windows Vista / mọi trình duyệt hiện đại)
const sizes = [16, 32, 48];
const pngs = [];
for (const s of sizes) pngs.push(await png(svg, s));
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
sizes.forEach((s, i) => {
  const e = 6 + 16 * i;
  header.writeUInt8(s, e);
  header.writeUInt8(s, e + 1);
  header.writeUInt16LE(1, e + 4); // color planes
  header.writeUInt16LE(32, e + 6); // bits per pixel
  header.writeUInt32LE(pngs[i].length, e + 8);
  header.writeUInt32LE(offset, e + 12);
  offset += pngs[i].length;
});
write('favicon.ico', Buffer.concat([header, ...pngs]));

// Ảnh Open Graph
await page.setViewportSize({ width: 1200, height: 630 });
await page.setContent(`<!doctype html><html><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:wght@500;700;800&family=JetBrains+Mono:wght@500&display=swap" rel="stylesheet">
<style>
  * { box-sizing: border-box; margin: 0; }
  body { width: 1200px; height: 630px; font-family: 'Be Vietnam Pro', 'Segoe UI', sans-serif; color: #0f172a;
    background: #ffffff; background-image: radial-gradient(rgba(15,23,42,.07) 1.2px, transparent 1.2px); background-size: 26px 26px;
    padding: 72px 80px; display: flex; flex-direction: column; position: relative; overflow: hidden; }
  .brand { display: flex; align-items: center; gap: 18px; font-size: 40px; font-weight: 800; letter-spacing: -0.5px; }
  .brand img { width: 72px; height: 72px; }
  h1 { margin-top: 56px; font-size: 64px; line-height: 1.12; font-weight: 800; letter-spacing: -1.5px; max-width: 900px; }
  h1 em { font-style: normal; color: #2563eb; }
  p { margin-top: 24px; font-size: 28px; line-height: 1.45; color: #475569; max-width: 860px; font-weight: 500; }
  .tags { margin-top: auto; display: flex; gap: 12px; flex-wrap: wrap; font-family: 'JetBrains Mono', monospace; font-size: 20px; }
  .tags span { padding: 8px 16px; border-radius: 999px; background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe; }
  svg.trace { position: absolute; right: -40px; top: 40px; width: 420px; opacity: .14; }
</style></head><body>
  <svg class="trace" viewBox="0 0 64 64"><path d="M12 43 23 25 34 40 47 22" fill="none" stroke="#2563eb" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="47" cy="22" r="6.5" fill="#2563eb"/></svg>
  <div class="brand"><img src="${dataUrl(svg)}">CodeTrace</div>
  <h1>Hiểu hệ thống bằng mắt, <em>không bằng trí nhớ.</em></h1>
  <p>Học Backend qua mô phỏng trực quan: tua từng bước, code, hình và log luôn khớp với nhau.</p>
  <div class="tags"><span>Networking</span><span>Hệ điều hành</span><span>Database</span><span>Distributed systems</span><span>System design</span></div>
</body></html>`);
await page.waitForLoadState('networkidle').catch(() => {});
await page.evaluate(() => document.fonts.ready);
write('og-image.png', await page.screenshot({ type: 'png' }));

await browser.close();
