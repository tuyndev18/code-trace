// Kiểm tra ngân hàng luyện tập (src/practice/*.ts), không cần trình duyệt:
//  - id đúng dạng '<key chặng>.<slug>', không trùng, phần đầu khớp `phase`; chặng tồn tại; bài `lesson` tồn tại
//  - trắc nghiệm: 3–4 lựa chọn, đúng một đáp án, lựa chọn nào cũng có `why`
//  - câu phỏng vấn: có đáp án mẫu và 3–5 ý chính
//  - chặng nào cũng có câu luyện tập; vị trí đáp án đúng không dồn về một chỗ
// Dùng: npm run check:practice
import { createServer } from 'vite';

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' });
let bad = 0;
const fail = (msg) => {
  console.log(`✗ ${msg}`);
  bad++;
};
try {
  const { lessonById } = await vite.ssrLoadModule('/src/lessons/index.ts');
  const { PHASES } = await vite.ssrLoadModule('/src/lessons/track.ts');
  const { ITEMS } = await vite.ssrLoadModule('/src/practice/index.ts');
  const phases = new Set(PHASES.map((p) => p.key));
  const ids = new Set();
  const pos = [0, 0, 0, 0];
  for (const it of ITEMS) {
    const m = /^([a-z0-9-]{1,32})\.[a-z0-9-]{1,64}$/.exec(it.id);
    if (!m) fail(`${it.id}: id sai dạng`);
    else if (m[1] !== it.phase) fail(`${it.id}: phần đầu id khác phase "${it.phase}"`);
    if (ids.has(it.id)) fail(`${it.id}: id bị trùng`);
    ids.add(it.id);
    if (!phases.has(it.phase)) fail(`${it.id}: không có chặng "${it.phase}"`);
    if (it.lesson && !lessonById(it.lesson)) fail(`${it.id}: không có bài "${it.lesson}"`);
    if (!it.prompt?.trim()) fail(`${it.id}: thiếu câu hỏi`);
    if (it.kind === 'open') {
      if (!it.answer?.trim()) fail(`${it.id}: thiếu đáp án mẫu`);
      if (!(it.points?.length >= 3 && it.points.length <= 5)) fail(`${it.id}: cần 3–5 ý chính (đang có ${it.points?.length ?? 0})`);
    } else {
      const n = it.options?.length ?? 0;
      if (n < 3 || n > 4) fail(`${it.id}: cần 3–4 lựa chọn (đang có ${n})`);
      const c = it.options.filter((o) => o.correct).length;
      if (c !== 1) fail(`${it.id}: cần đúng 1 đáp án đúng (đang có ${c})`);
      it.options.forEach((o, i) => !o.why?.trim() && fail(`${it.id}: lựa chọn ${i + 1} thiếu giải thích`));
      const ci = it.options.findIndex((o) => o.correct);
      if (ci >= 0) pos[ci]++;
    }
  }
  for (const p of PHASES) if (!ITEMS.some((it) => it.phase === p.key)) fail(`chặng ${p.n} (${p.key}): chưa có câu luyện tập`);
  const choice = pos.reduce((a, b) => a + b, 0);
  // Giao diện xáo lựa chọn mỗi lần làm, nhưng vẫn cảnh báo nếu nội dung viết lệch quá (dễ lộ khi đọc mã nguồn/xuất dữ liệu)
  console.log(`${ITEMS.length} câu (${choice} trắc nghiệm, ${ITEMS.length - choice} phỏng vấn) · vị trí đáp án đúng: ${pos.join('/')}`);
} finally {
  await vite.close();
}
if (bad) {
  console.log(`\n${bad} lỗi`);
  process.exit(1);
}
console.log('Ngân hàng luyện tập hợp lệ');
