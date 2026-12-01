// Tạo file giữ chỗ (stub) cho các bài mới và dựng lại src/lessons/index.ts.
//   node scripts/new-lesson-stubs.mjs <file.tsv>
// Mỗi dòng TSV: id <TAB> section <TAB> order <TAB> stage|- <TAB> title <TAB> short <TAB> summary
// Bài đã có file sẽ được bỏ qua. Chạy không đối số để chỉ dựng lại index.ts.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'src/lessons');
const q = (s) => JSON.stringify(s).replace(/^"|"$/g, '').replace(/'/g, "\\'");

const tsv = process.argv[2];
if (tsv) {
  for (const line of fs.readFileSync(tsv, 'utf8').split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('#')) continue;
    const [id, section, order, stage, title, short, summary] = line.split('\t');
    const file = path.join(DIR, `${id}.tsx`);
    if (fs.existsSync(file)) {
      console.log(`bỏ qua (đã có): ${id}`);
      continue;
    }
    const st = stage && stage !== '-' ? `, ${Number(stage)}` : '';
    fs.writeFileSync(
      file,
      `import { stub } from './_stub';\n\nexport default stub('${id}', '${section}', ${Number(order)}, '${q(title)}', '${q(short)}', '${q(summary)}'${st});\n`,
    );
    console.log(`tạo: ${id}`);
  }
}

// Dựng lại registry
const ids = fs
  .readdirSync(DIR)
  .filter((f) => f.endsWith('.tsx') && !f.startsWith('_'))
  .map((f) => f.slice(0, -4))
  .sort();
const varName = (id) => id.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
const hasApplied = fs.existsSync(path.join(DIR, 'applied', 'index.ts'));
const out = [
  "import type { Lesson } from '../engine/types';",
  ...(hasApplied ? ["import { APPLIED_LESSONS } from './applied';"] : []),
  ...ids.map((id) => `import ${varName(id)} from './${id}';`),
  '',
  '/** Danh sách mọi bài học. Thêm bài mới: tạo file src/lessons/<id>.tsx rồi chạy node scripts/new-lesson-stubs.mjs. */',
  'export const LESSONS: Lesson[] = [',
  ...(hasApplied ? ['  ...APPLIED_LESSONS,'] : []),
  ...ids.map((id) => `  ${varName(id)},`),
  '].sort((a, b) => a.order - b.order);',
  '',
  'export const lessonById = (id: string) => LESSONS.find((l) => l.id === id);',
  '',
];
fs.writeFileSync(path.join(DIR, 'index.ts'), out.join('\n'));
console.log(`index.ts: ${ids.length} bài trực tiếp${hasApplied ? ' + nhóm thực chiến nâng cao' : ''}`);
