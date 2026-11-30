// Kiểm tra lộ trình (src/lessons/track.ts) và cấp độ bài học, không cần trình duyệt:
//  - mọi bài có cấp độ hợp lệ (Fresher / Junior / Middle / Senior)
//  - id bài trong lộ trình đều tồn tại; key chặng không trùng; chặng xếp theo cấp độ tăng dần
//  - bài cốt lõi của chặng có cùng cấp độ với chặng
//  - mọi bài đều nằm trong lộ trình (cốt lõi hoặc đọc thêm)
// Dùng: npm run check:track
import { createServer } from 'vite';

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' });
let bad = 0;
const fail = (msg) => {
  console.log(`✗ ${msg}`);
  bad++;
};
try {
  const { LEVELS, LEVEL_RANK } = await vite.ssrLoadModule('/src/engine/types.ts');
  const { LESSONS, lessonById } = await vite.ssrLoadModule('/src/lessons/index.ts');
  const { PHASES } = await vite.ssrLoadModule('/src/lessons/track.ts');
  const valid = new Set(LEVELS.map((l) => l.id));

  for (const l of LESSONS) if (!valid.has(l.level)) fail(`${l.id}: cấp độ "${l.level}" không hợp lệ`);

  const keys = new Set();
  const inTrack = new Set();
  let prevRank = 0;
  for (const p of PHASES) {
    if (keys.has(p.key)) fail(`chặng ${p.n}: key "${p.key}" bị trùng`);
    keys.add(p.key);
    if (!valid.has(p.level)) fail(`chặng ${p.n}: cấp độ "${p.level}" không hợp lệ`);
    if (LEVEL_RANK[p.level] < prevRank) fail(`chặng ${p.n} (${p.level}) đứng sau chặng có cấp độ cao hơn`);
    prevRank = LEVEL_RANK[p.level];
    for (const id of [...p.core, ...(p.extra ?? [])]) {
      if (!lessonById(id)) fail(`chặng ${p.n}: không có bài "${id}"`);
      inTrack.add(id);
    }
    for (const id of p.core) {
      const l = lessonById(id);
      if (l && l.level !== p.level) fail(`chặng ${p.n} (${p.level}): bài cốt lõi "${id}" lại là ${l.level}`);
    }
  }
  for (const l of LESSONS) if (!l.draft && !inTrack.has(l.id)) fail(`bài "${l.id}" chưa nằm trong chặng nào của lộ trình`);

  const count = Object.fromEntries(LEVELS.map((lv) => [lv.id, LESSONS.filter((l) => l.level === lv.id).length]));
  const phases = Object.fromEntries(LEVELS.map((lv) => [lv.id, PHASES.filter((p) => p.level === lv.id).length]));
  console.log('Số bài theo cấp độ:', count);
  console.log('Số chặng theo cấp độ:', phases);
} finally {
  await vite.close();
}
console.log(bad ? `\n${bad} lỗi` : '\nLộ trình và cấp độ hợp lệ');
process.exit(bad ? 1 : 0);
