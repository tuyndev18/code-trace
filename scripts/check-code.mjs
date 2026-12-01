// Kiểm tra code mẫu của bài học (không cần trình duyệt):
//  - file code ứng dụng (js/py/ts…) phải có đủ 5 bản ngôn ngữ backend trong `variants`
//  - mọi neo `@x` được tham chiếu trong các frame phải có trong CẢ 5 bản
//  - tham chiếu số dòng (file một ngôn ngữ) không vượt quá số dòng của file
// Dùng: node scripts/check-code.mjs [id ...]      (không có id → kiểm tra mọi bài)
import { createServer } from 'vite';

const LANGS = ['go', 'node', 'java', 'csharp', 'rust'];
const APP_LANGS = new Set(['js', 'ts', 'py', 'go', 'java', 'csharp', 'rust']);
const ANCHOR_RE = /\s*«([\w\-,]+)»\s*$/;

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' });
const { LESSONS } = await vite.ssrLoadModule('/src/lessons/index.ts');
const byId = new Map(LESSONS.map(l => [l.id, l]));
const ids = process.argv.slice(2).length ? process.argv.slice(2) : [...byId.keys()];

function anchorsOf(src) {
  const set = new Set();
  for (const line of src.replace(/\n$/, '').split('\n')) {
    const m = line.match(ANCHOR_RE);
    if (m) m[1].split(',').forEach((a) => set.add(a));
  }
  return set;
}

function combos(lesson) {
  const base = { ...(lesson.defaults ?? {}) };
  const out = [base];
  for (const d of lesson.inputs ?? []) {
    const vals = d.type === 'select' ? d.options.map((o) => o.value) : d.type === 'toggle' ? [true, false] : [d.min, d.max, Math.round((d.min + d.max) / 2)];
    for (const v of vals) out.push({ ...base, [d.key]: v });
  }
  return out;
}

let bad = 0;
for (const id of ids) {
  const issues = [];
  let lesson;
  try {
    lesson = byId.get(id);
    if (!lesson) throw new Error('lesson id is not registered');
  } catch (e) {
    console.log(`✗ ${id}: không load được: ${e.message.split('\n')[0]}`);
    bad++;
    continue;
  }
  if (!lesson || lesson.draft) continue;
  const files = new Map(lesson.code.map((f) => [f.name, f]));
  for (const f of lesson.code) {
    if (f.variants) {
      const miss = LANGS.filter((l) => !f.variants[l]?.source?.trim());
      if (miss.length) issues.push(`${f.name}: thiếu bản ${miss.join(', ')}`);
    } else if (APP_LANGS.has(f.lang)) issues.push(`${f.name}: code ứng dụng lang=${f.lang} chưa có variants 5 ngôn ngữ`);
  }
  const seen = new Set();
  for (const inp of combos(lesson)) {
    let frames;
    try {
      frames = lesson.build(inp);
    } catch (e) {
      issues.push(`build(${JSON.stringify(inp)}) lỗi: ${e.message}`);
      continue;
    }
    for (const fr of frames) {
      const c = fr.code;
      if (!c) continue;
      const key = JSON.stringify(c);
      if (seen.has(key)) continue;
      seen.add(key);
      const f = files.get(c.file);
      if (!f) {
        issues.push(`bước "${fr.title}": không có file "${c.file}"`);
        continue;
      }
      if (f.variants) {
        if (!c.anchors?.length) issues.push(`bước "${fr.title}": file nhiều ngôn ngữ "${c.file}" phải trỏ bằng @neo`);
        for (const l of LANGS) {
          const v = f.variants[l];
          if (!v) continue;
          const have = anchorsOf(v.source);
          const miss = (c.anchors ?? []).filter((a) => !have.has(a));
          if (miss.length) issues.push(`${c.file}/${l}: thiếu neo ${miss.map((a) => '@' + a).join(', ')}`);
        }
      } else {
        const n = f.source.replace(/\n$/, '').split('\n').length;
        const over = c.lines.filter((x) => x < 1 || x > n);
        if (over.length) issues.push(`bước "${fr.title}": dòng ${over.join(',')} ngoài file ${c.file} (${n} dòng)`);
        if (c.anchors?.length) issues.push(`bước "${fr.title}": file một ngôn ngữ "${c.file}" dùng @neo`);
      }
    }
  }
  const uniq = [...new Set(issues)];
  if (uniq.length) {
    bad++;
    console.log(`✗ ${id}\n   ${uniq.slice(0, 12).join('\n   ')}${uniq.length > 12 ? `\n   … +${uniq.length - 12}` : ''}`);
  } else console.log(`✓ ${id}`);
}
await vite.close();
console.log(bad ? `\n${bad} bài có vấn đề` : '\nOK');
process.exit(bad ? 1 : 0);
