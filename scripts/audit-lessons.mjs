// Kiểm tra tự động mọi bài học: duyệt TỪNG BƯỚC với mặc định và với từng giá trị của mỗi tham số (Thử nghiệm),
// báo: lỗi JS, chữ ra ngoài sân khấu, chữ bị nén mạnh (tràn khung), bảng HTML bị cắt, chữ đè chữ.
//
// Cách dùng (cần dev server đang chạy):
//   npm run dev -- --port 5181
//   node scripts/audit-lessons.mjs                 # tất cả bài
//   node scripts/audit-lessons.mjs tcp-udp dns     # vài bài
//   BASE=http://localhost:5173 node scripts/audit-lessons.mjs
//   DEFAULTS_ONLY=1 node scripts/audit-lessons.mjs # chỉ tham số mặc định (nhanh)
//
// Cần Microsoft Edge hoặc Chrome đã cài (dùng playwright-core, không tải trình duyệt riêng).
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.BASE ?? 'http://localhost:5181';
const only = process.argv.slice(2);
const vite = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error' });
let ids;
try {
  const { LESSONS } = await vite.ssrLoadModule('/src/lessons/index.ts');
  ids = LESSONS.filter(l => !l.draft).map(l => l.id);
} finally { await vite.close(); }
if (only.length) ids = ids.filter((i) => only.includes(i));
if (only.some(id => !ids.includes(id))) throw new Error(`Unregistered lesson: ${only.filter(id => !ids.includes(id)).join(', ')}`);
if (process.env.AUDIT_PREFIX) ids = ids.filter(id => id.startsWith(process.env.AUDIT_PREFIX));
if (!ids.length) throw new Error('No lessons selected for browser audit');
const fast = process.env.FAST === '1'; // Geometry-only: disable movement, then wait for layout frames.

const channel = process.env.BROWSER ?? (process.platform === 'win32' ? 'msedge' : 'chrome');
const browser = await chromium.launch({ channel });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
await page.addInitScript(() => localStorage.setItem('theme', 'light'));
let jsErrors = [];
page.on('pageerror', (e) => jsErrors.push(e.message));

/** Kiểm tra bố cục chữ ở bước hiện tại (chạy trong trình duyệt). */
function inspect() {
  const out = [];
  const svg = document.querySelector('svg.stage');
  if (!svg) return ['không thấy sân khấu'];
  const sr = svg.getBoundingClientRect();
  const txt = (el) => (el.textContent || '').trim().slice(0, 40);
  const hidden = (el) => {
    for (let n = el; n && n !== svg; n = n.parentElement) if (getComputedStyle(n).opacity === '0') return true;
    return false;
  };
  const texts = [...svg.querySelectorAll('text')].filter((t) => t.getBoundingClientRect().width > 0 && (t.textContent || '').trim() && !hidden(t));
  for (const t of texts) {
    const r = t.getBoundingClientRect();
    if (r.right > sr.right + 1 || r.left < sr.left - 1 || r.bottom > sr.bottom + 1 || r.top < sr.top - 1) out.push(`chữ ra ngoài sân khấu: "${txt(t)}"`);
    if (t.hasAttribute('data-fit')) {
      const nat = t.getNumberOfChars() ? t.getSubStringLength(0, t.getNumberOfChars()) : 0;
      const tl = Number(t.getAttribute('textLength'));
      if (nat && tl / nat < 0.72) out.push(`chữ tràn khung, bị nén ${Math.round((tl / nat) * 100)}%: "${txt(t)}"`);
    }
  }
  svg.querySelectorAll('foreignObject').forEach((fo) => {
    const d = fo.firstElementChild;
    if (d && (d.scrollHeight > d.clientHeight + 2 || d.scrollWidth > d.clientWidth + 2)) out.push(`bảng/HTML bị cắt: "${txt(d)}"`);
  });
  const still = texts.filter((t) => !t.closest('.packet, .mover, .slot-item'));
  const rs = still.map((t) => t.getBoundingClientRect());
  for (let i = 0; i < still.length; i++)
    for (let j = i + 1; j < still.length; j++) {
      const a = rs[i], c = rs[j];
      const ox = Math.min(a.right, c.right) - Math.max(a.left, c.left);
      const oy = Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top);
      if (ox > 4 && oy > Math.min(a.height, c.height) * 0.45) out.push(`chữ đè nhau: "${txt(still[i])}" × "${txt(still[j])}"`);
    }
  return out;
}

async function openLesson(id) {
  await page.goto(`${BASE}/#/lesson/${id}`);
  if (fast) await page.addStyleTag({ content: '*, *::before, *::after { animation: none !important; transition: none !important; }' });
  // Trang bài mở ở phần Tổng quan: bấm sang phần Mô phỏng
  await page.waitForSelector('.part-step, .draft-card', { timeout: 10000 }).catch(() => {});
  await page.evaluate(() => [...document.querySelectorAll('.part-step')].find((b) => /Mô phỏng/.test(b.textContent || ''))?.click());
  await page.waitForSelector('svg.stage', { timeout: 10000 }).catch(() => {});
  await page.waitForSelector('.tl-step', { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(fast ? 50 : 500);
}

/** Đi qua mọi bước bằng cách bấm dải bước, xác nhận bộ đếm "Bước i/n" trước khi kiểm tra. */
async function walk(issues, label) {
  const n = await page.evaluate(() => document.querySelectorAll('.tl-step').length);
  let reached = 0;
  for (let i = 0; i < n; i++) {
    await page.evaluate((j) => document.querySelectorAll('.tl-step')[j]?.click(), i);
    const ok = await page
      .waitForFunction((k) => (document.querySelector('.note-step')?.textContent || '').includes(`Bước ${k}/`), i + 1, { timeout: 3000 })
      .then(() => true)
      .catch(() => false);
    if (!ok) {
      issues.set(`[${label}] không chuyển được tới bước ${i + 1}`, [i + 1]);
      continue;
    }
    reached++;
    if (fast) await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    else await page.waitForTimeout(950); // chờ animation di chuyển xong
    for (const s of await page.evaluate(inspect)) {
      const k = `[${label}] ${s}`;
      if (!issues.has(k)) issues.set(k, []);
      issues.get(k).push(i + 1);
    }
  }
  return { n, reached };
}

/** Đọc các tham số trong tab Thử nghiệm: select (mọi option) và checkbox (bật/tắt). */
async function readInputs() {
  await page.evaluate(() => [...document.querySelectorAll('.side-tabs button')].find((b) => /Thử nghiệm/.test(b.textContent || ''))?.click());
  await page.waitForTimeout(200);
  return page.evaluate(() =>
    [...document.querySelectorAll('.input-row')].map((row) => {
      const sel = row.querySelector('select');
      const chk = row.querySelector('input[type=checkbox]');
      const rng = row.querySelector('input[type=range]');
      const label = row.querySelector('label')?.textContent?.trim() ?? '';
      if (sel) return { kind: 'select', id: sel.id, label, values: [...sel.options].map((o) => o.value), current: sel.value };
      if (chk) return { kind: 'toggle', id: chk.id, label, values: [!chk.checked], current: chk.checked };
      if (rng) return { kind: 'range', id: rng.id, label, values: [rng.min, rng.max].filter((v) => v !== rng.value), current: rng.value };
      return null;
    }).filter(Boolean),
  );
}

async function setInput(inp, value) {
  await page.evaluate(() => [...document.querySelectorAll('.side-tabs button')].find((b) => /Thử nghiệm/.test(b.textContent || ''))?.click());
  if (inp.kind === 'select') await page.selectOption(`#${inp.id}`, String(value));
  else if (inp.kind === 'toggle') await page.click(`#${inp.id}`);
  else await page.evaluate(({ id, value }) => {
    const el = document.getElementById(id);
    if (!(el instanceof HTMLInputElement)) throw new Error(`Missing range ${id}`);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(value));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, { id: inp.id, value });
  await page.waitForTimeout(300);
}

const report = {};
let totalIssues = 0;
for (const id of ids) {
  jsErrors = [];
  await openLesson(id);
  if (await page.evaluate(() => !!document.querySelector('.draft-card'))) {
    console.log(`· ${id} (sắp có, bỏ qua)`);
    continue;
  }
  const issues = new Map();
  const base = await walk(issues, 'mặc định');
  let variants = 1;
  if (!process.env.DEFAULTS_ONLY) {
    const inputs = await readInputs();
    for (const inp of inputs) {
      for (const v of inp.values) {
        if (inp.kind === 'select' && v === inp.current) continue;
        try {
          await openLesson(id); // về mặc định trước mỗi biến thể
          await setInput(inp, v);
          await walk(issues, `${inp.label}=${v}`);
          variants++;
        } catch (e) {
          issues.set(`không đặt được ${inp.label}=${v}: ${String(e.message).split('\n')[0]}`, [0]);
        }
      }
    }
  }
  const lines = [...issues].map(([k, v]) => `${k} @bước ${v.slice(0, 6).join(',')}${v.length > 6 ? '…' : ''}`);
  const errs = [...new Set(jsErrors)];
  const n = lines.length + errs.length;
  totalIssues += n;
  report[id] = { steps: base.n, variants, errors: errs, issues: lines };
  console.log(`${n ? '✗' : '✓'} ${id} (${base.n} bước, ${variants} biến thể)${n ? ` ${n} vấn đề` : ''}`);
  for (const e of errs) console.log(`   JS: ${e}`);
  for (const s of lines.slice(0, 15)) console.log(`   - ${s}`);
}
const reportPath = process.env.AUDIT_REPORT ?? path.join(ROOT, 'audit-report.json');
fs.writeFileSync(reportPath, JSON.stringify(report, null, 1));
console.log(`\nTổng: ${Object.keys(report).length} bài, ${totalIssues} vấn đề. Chi tiết: ${reportPath}`);
await browser.close();
process.exit(totalIssues ? 1 : 0);
