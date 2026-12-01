// Chụp hình mô phỏng (svg.stage) của một bài ở một bước cụ thể, có thể đặt tham số.
//   node scripts/shot-stage.mjs <lesson-id> <out.png> [bước=1] [key=value ...]
//   vd: node scripts/shot-stage.mjs kafka out/kafka-5.png 5 consumers=3 theme=dark
// Cần dev server (BASE mặc định http://localhost:5181) và Edge/Chrome đã cài.
import { chromium } from 'playwright-core';

const [id, out, stepArg = '1', ...kv] = process.argv.slice(2);
if (!id || !out) {
  console.error('Cách dùng: node scripts/shot-stage.mjs <lesson-id> <out.png> [bước] [key=value ...]');
  process.exit(2);
}
const BASE = process.env.BASE ?? 'http://localhost:5181';
const opts = Object.fromEntries(kv.map((s) => s.split('=')));
const theme = opts.theme ?? 'light';
delete opts.theme;

const browser = await chromium.launch({ channel: process.env.BROWSER ?? (process.platform === 'win32' ? 'msedge' : 'chrome') });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
await page.goto(`${BASE}/#/lesson/${id}`);
// Trang bài mở ở phần Tổng quan: bấm sang phần Mô phỏng
await page.waitForSelector('.part-step, .draft-card', { timeout: 10000 }).catch(() => {});
await page.evaluate(() => [...document.querySelectorAll('.part-step')].find((b) => /Mô phỏng/.test(b.textContent || ''))?.click());
await page.waitForSelector('svg.stage', { timeout: 10000 });

// Đặt tham số trong tab "Thử nghiệm"
if (Object.keys(opts).length) {
  await page.evaluate(() => [...document.querySelectorAll('.side-tabs button')].find((b) => /Thử nghiệm/.test(b.textContent || ''))?.click());
  for (const [k, v] of Object.entries(opts)) {
    const sel = `#in-${k}`;
    const kind = await page.evaluate((s) => {
      const el = document.querySelector(s);
      return el ? (el.tagName === 'SELECT' ? 'select' : el.type) : null;
    }, sel);
    if (kind === 'select') await page.selectOption(sel, v);
    else if (kind === 'checkbox') {
      const want = v === 'true' || v === '1' || v === 'on';
      if ((await page.isChecked(sel)) !== want) await page.click(sel);
    } else if (kind === 'range') await page.evaluate(({ selector, value }) => {
      const el = document.querySelector(selector);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, { selector: sel, value: v });
    else if (kind) await page.fill(sel, v);
    else console.error(`Không thấy tham số "${k}"`);
  }
  await page.waitForTimeout(300);
}

// Nhảy tới bước cần chụp; trang có thể tự tải lại (hot reload) và reset về bước 1, nên kiểm tra lại ngay trước khi chụp
const step = Number(stepArg);
const atStep = () => page.evaluate((k) => (document.querySelector('.note-step')?.textContent || '').includes(`Bước ${k}/`), step);
let ok = false;
for (let attempt = 0; attempt < 4 && !ok; attempt++) {
  await page.waitForSelector('.tl-step', { timeout: 10000 }).catch(() => {});
  await page.evaluate((i) => document.querySelectorAll('.tl-step')[i]?.click(), step - 1);
  await page.waitForTimeout(1000); // chờ animation xong
  ok = await atStep();
}
const total = await page.evaluate(() => document.querySelectorAll('.tl-step').length);
await (await page.$('svg.stage')).screenshot({ path: out });
console.log(JSON.stringify({ step: ok ? step : 'KHÔNG TỚI ĐƯỢC', total, errors }));
await browser.close();
