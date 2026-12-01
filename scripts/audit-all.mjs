// Chạy audit-lessons.mjs theo lô (mỗi lô một trình duyệt mới) để tránh trình duyệt hết bộ nhớ khi chạy hơn 100 bài.
//   node scripts/audit-all.mjs [kích-thước-lô=10] [từ-bài-id]
import { spawnSync } from 'child_process';
import { createServer } from 'vite';

const size = Number(process.argv[2] ?? 10);
const from = process.argv[3];
const vite = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error' });
let ids;
try {
  const { LESSONS } = await vite.ssrLoadModule('/src/lessons/index.ts');
  ids = LESSONS.filter(l => !l.draft).map(l => l.id).sort();
} finally { await vite.close(); }
if (from) ids = ids.slice(Math.max(0, ids.indexOf(from)));

const failed = [];
let ok = 0;
for (let i = 0; i < ids.length; i += size) {
  const batch = ids.slice(i, i + size);
  console.log(`… lô ${i / size + 1}: ${batch[0]} → ${batch[batch.length - 1]}`);
  const r = spawnSync(process.execPath, ['scripts/audit-lessons.mjs', ...batch], { encoding: 'utf8', timeout: 15 * 60 * 1000 });
  const out = (r.stdout ?? '') + (r.stderr ?? '');
  for (const line of out.split('\n')) {
    if (/^✓ /.test(line)) ok++;
    if (/^[✓✗·] |^ {3}/.test(line)) console.log(line);
    if (/^✗ /.test(line)) failed.push(line.split(' ')[1]);
  }
  const done = new Set(out.split('\n').filter((l) => /^[✓✗·] /.test(l)).map((l) => l.split(' ')[1]));
  const missing = batch.filter((id) => !done.has(id));
  if (missing.length) {
    console.log(`! lô dừng giữa chừng, chưa kiểm: ${missing.join(' ')}`);
    failed.push(...missing);
  }
}
console.log(`\nĐạt: ${ok}/${ids.length}${failed.length ? `. Cần xem: ${failed.join(' ')}` : ''}`);
process.exit(failed.length ? 1 : 0);
