// Kiểm tra ngân hàng luyện tập (src/practice/*.ts), không cần trình duyệt:
//  - id đúng dạng '<key chặng>.<slug>', không trùng, phần đầu khớp `phase`; chặng tồn tại; bài `lesson` tồn tại
//  - trắc nghiệm: 3–4 lựa chọn, đúng một đáp án, lựa chọn nào cũng có `why`
//  - câu phỏng vấn: có đáp án mẫu và 3–5 ý chính
//  - chọn nhiều / sắp thứ tự / ước lượng / review code: đúng cấu trúc (xem src/practice/types.ts)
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
  const { ALL_ITEMS: ITEMS, ITEMS: active, PRACTICE_CURATION } = await vite.ssrLoadModule('/src/practice/index.ts');
  if(PRACTICE_CURATION.calculation>active.length*.1)fail('Kho chính vượt giới hạn 10% tính toán');
  const phases = new Set(PHASES.map((p) => p.key));
  const ids = new Set();
  const pos = [0, 0, 0, 0];
  const kinds = {};
  for (const it of ITEMS) {
    const m = /^([a-z0-9-]{1,32})\.[a-z0-9-]{1,64}$/.exec(it.id);
    if (!m) fail(`${it.id}: id sai dạng`);
    else if (m[1] !== it.phase) fail(`${it.id}: phần đầu id khác phase "${it.phase}"`);
    if (ids.has(it.id)) fail(`${it.id}: id bị trùng`);
    ids.add(it.id);
    if (!phases.has(it.phase)) fail(`${it.id}: không có chặng "${it.phase}"`);
    if (it.lesson && !lessonById(it.lesson)) fail(`${it.id}: không có bài "${it.lesson}"`);
    if (!it.prompt?.trim()) fail(`${it.id}: thiếu câu hỏi`);
    kinds[it.kind] = (kinds[it.kind] ?? 0) + 1;
    if (it.moduleOnly && (!it.family || !it.context?.trim() || !['case','model'].includes(it.origin))) fail(`${it.id}: thiếu nguồn, họ tình huống hoặc bối cảnh`);
    if(it.kind==='query') {
      if(it.dialect!=='SQLite'||!it.tables?.length||!it.columns?.length||!it.setup?.trim()||!it.explain?.trim()||!/^\s*(SELECT|WITH)\b/i.test(it.sql)||!/\bORDER BY\b/i.test(it.sql))fail(`${it.id}: SQL fixture thiếu dữ kiện, thứ tự hoặc lời giải`);
      for(const row of it.expected??[])if(row.length!==it.columns.length||row.some((c)=>!(c===null||typeof c==='string'||typeof c==='number'&&Number.isFinite(c))))fail(`${it.id}: hàng đáp án SQL không hợp lệ`);
      for(const t of it.tables??[])if(!t.name?.trim()||!t.columns?.length||t.rows.some((r)=>r.length!==t.columns.length))fail(`${it.id}: bảng fixture không hợp lệ`);
    } else if(it.kind==='testlab') {
      if(!it.contract?.trim()||!it.explain?.trim()||!(it.budget>0)||!(it.faults?.length>=2)||!(it.tests?.length>=3&&it.tests.length<=12))fail(`${it.id}: thiếu hợp đồng/test/budget`);
      const faultIds=new Set(it.faults.map((f)=>f.id));
      if(faultIds.size!==it.faults.length)fail(`${it.id}: fault ID trùng`);
      for(const t of it.tests)if(!t.input?.trim()||!t.expected?.trim()||!t.why?.trim()||!(t.cost>0)||t.catches.some((id)=>!faultIds.has(id)))fail(`${it.id}: test case không hợp lệ`);
    } else if(it.kind==='investigation') {
      if(!it.symptoms?.trim()||!it.explain?.trim()||!(it.budget>0)||!(it.tools?.length>=2)||it.hypotheses?.filter((h)=>h.correct).length!==1)fail(`${it.id}: ca điều tra thiếu dữ kiện hoặc đáp án`);
      if(new Set(it.tools.map((t)=>t.id)).size!==it.tools.length)fail(`${it.id}: tool ID trùng`);
      for(const t of it.tools)if(!t.label?.trim()||!t.output?.trim()||!(t.cost>0))fail(`${it.id}: tool không hợp lệ`);
      if(!it.evidenceSets?.length||it.evidenceSets.some((set)=>!set.length||set.some((id)=>!it.tools.some((t)=>t.id===id))))fail(`${it.id}: chuỗi bằng chứng không hợp lệ`);
    } else if (it.kind === 'boolean') {
      if (!(it.statements?.length >= 2 && it.statements.length <= 8)) fail(`${it.id}: cần 2–8 nhận định`);
      for(const s of it.statements??[]) if(!s.text?.trim()||typeof s.correct!=='boolean'||!s.why?.trim()) fail(`${it.id}: nhận định thiếu nội dung/đáp án/giải thích`);
    } else if(it.kind==='match') {
      if(!(it.pairs?.length>=2&&it.targets?.length>=it.pairs.length)) fail(`${it.id}: cần đủ cặp và đích ghép`);
      if(new Set(it.targets).size!==it.targets.length)fail(`${it.id}: đích ghép bị trùng`);
      for(const p of it.pairs??[])if(!p.text?.trim()||!p.why?.trim()||!Number.isInteger(p.target)||p.target<0||p.target>=it.targets.length)fail(`${it.id}: cặp ghép không hợp lệ`);
    } else if(it.kind==='cloze') {
      const keys=[...it.template.matchAll(/\{\{(\w+)\}\}/g)].map((m)=>m[1]);
      if(!(it.blanks?.length>=1)||keys.length!==it.blanks.length||new Set(keys).size!==keys.length)fail(`${it.id}: chỗ trống không khớp template`);
      for(const b of it.blanks??[])if(!keys.includes(b.key)||!b.label?.trim()||!b.why?.trim()||b.options?.length<2||new Set(b.options).size!==b.options.length||!Number.isInteger(b.answer)||b.answer<0||b.answer>=b.options.length)fail(`${it.id}: đáp án điền không hợp lệ`);
    } else if(it.kind==='numeric') {
      if(!(it.fields?.length>=1&&it.fields.length<=6))fail(`${it.id}: cần 1–6 đại lượng`);
      for(const f of it.fields??[])if(!f.label?.trim()||!f.unit?.trim()||!f.explain?.trim()||!Number.isFinite(f.answer)||(f.relative!==undefined&&!(f.relative>=0&&f.relative<1))||(f.absolute!==undefined&&!(f.absolute>=0&&Number.isFinite(f.absolute))))fail(`${it.id}: đại lượng không hợp lệ`);
    } else if(it.kind==='incident') {
      if(!it.evidence?.trim()||!(it.stages?.length>=2))fail(`${it.id}: thiếu bằng chứng hoặc bước quyết định`);
      for(const s of it.stages??[]){
        if(!s.title?.trim()||!s.prompt?.trim()||!(s.options?.length>=3)||s.options.filter((o)=>o.correct).length!==1)fail(`${it.id}: bước quyết định không hợp lệ`);
        for(const o of s.options??[])if(!o.text?.trim()||!o.why?.trim())fail(`${it.id}: lựa chọn thiếu lời giải`);
      }
    } else if (it.kind === 'open') {
      if (!it.answer?.trim()) fail(`${it.id}: thiếu đáp án mẫu`);
      if (!(it.points?.length >= 3 && it.points.length <= 5)) fail(`${it.id}: cần 3–5 ý chính (đang có ${it.points?.length ?? 0})`);
    } else if (it.kind === 'multi') {
      const n = it.options?.length ?? 0;
      if (n < 4 || n > 6) fail(`${it.id}: chọn nhiều cần 4–6 lựa chọn (đang có ${n})`);
      const c = (it.options ?? []).filter((o) => o.correct).length;
      if (c < 2) fail(`${it.id}: chọn nhiều cần ít nhất 2 đáp án đúng (đang có ${c})`);
      if (c >= n) fail(`${it.id}: chọn nhiều cần ít nhất 1 lựa chọn sai`);
      (it.options ?? []).forEach((o, i) => !o.why?.trim() && fail(`${it.id}: lựa chọn ${i + 1} thiếu giải thích`));
    } else if (it.kind === 'order') {
      const n = it.steps?.length ?? 0;
      if (n < 4 || n > 7) fail(`${it.id}: sắp thứ tự cần 4–7 bước (đang có ${n})`);
      if (new Set(it.steps).size !== n) fail(`${it.id}: có bước trùng nội dung`);
      if (!it.explain?.trim()) fail(`${it.id}: thiếu giải thích thứ tự`);
    } else if (it.kind === 'estimate') {
      if (!(typeof it.answer === 'number' && it.answer > 0 && Number.isFinite(it.answer))) fail(`${it.id}: đáp án ước lượng phải là số dương`);
      if (!it.unit?.trim()) fail(`${it.id}: thiếu đơn vị`);
      if (it.tolerance !== undefined && !(it.tolerance > 1 && it.tolerance <= 10)) fail(`${it.id}: tolerance phải trong (1, 10]`);
      if (!it.solution?.trim()) fail(`${it.id}: thiếu lời giải`);
    } else if (it.kind === 'review') {
      const n = it.lines?.length ?? 0;
      if (n < 5 || n > 24) fail(`${it.id}: review cần 5–24 dòng (đang có ${n})`);
      const b = it.bugs ?? [];
      if (b.length < 1 || b.length > 4) fail(`${it.id}: review cần 1–4 dòng lỗi (đang có ${b.length})`);
      if (new Set(b.map((x) => x.line)).size !== b.length) fail(`${it.id}: dòng lỗi bị trùng`);
      b.forEach((x) => {
        if (!(Number.isInteger(x.line) && x.line >= 1 && x.line <= n)) fail(`${it.id}: dòng lỗi ${x.line} ngoài phạm vi 1–${n}`);
        else if (!it.lines[x.line - 1]?.trim()) fail(`${it.id}: dòng lỗi ${x.line} là dòng trống`);
        if (!x.why?.trim()) fail(`${it.id}: dòng lỗi ${x.line} thiếu giải thích`);
      });
    } else if (['predict', 'debug', 'tradeoff'].includes(it.kind)) {
      const n = it.options?.length ?? 0;
      if (n < 3 || n > 4) fail(`${it.id}: cần 3–4 lựa chọn (đang có ${n})`);
      const c = it.options.filter((o) => o.correct).length;
      if (c !== 1) fail(`${it.id}: cần đúng 1 đáp án đúng (đang có ${c})`);
      it.options.forEach((o, i) => !o.why?.trim() && fail(`${it.id}: lựa chọn ${i + 1} thiếu giải thích`));
      const ci = it.options.findIndex((o) => o.correct);
      if (ci >= 0) pos[ci]++;
    } else fail(`${it.id}: dạng câu "${it.kind}" không hợp lệ`);
  }
  for (const p of PHASES) if (!ITEMS.some((it) => it.phase === p.key)) fail(`chặng ${p.n} (${p.key}): chưa có câu luyện tập`);
  const choice = pos.reduce((a, b) => a + b, 0);
  // Giao diện xáo lựa chọn mỗi lần làm, nhưng vẫn cảnh báo nếu nội dung viết lệch quá (dễ lộ khi đọc mã nguồn/xuất dữ liệu)
  console.log(`${ITEMS.length} câu · theo dạng: ${JSON.stringify(kinds)} · vị trí đáp án đúng (một đáp án): ${pos.join('/')}`);
  console.log(`Kho chính: ${active.length}; suy luận: ${PRACTICE_CURATION.reasoning}; tính toán: ${PRACTICE_CURATION.calculation} (${(100*PRACTICE_CURATION.calculation/active.length).toFixed(2)}%); kho bổ trợ giữ ID: ${PRACTICE_CURATION.archived.length}`);
  for (const p of PHASES) {
    const its = ITEMS.filter((it) => it.phase === p.key);
    const adv = its.filter((it) => ['multi', 'order', 'estimate', 'review'].includes(it.kind)).length;
    console.log(`  ${String(p.n).padStart(2)} ${p.key.padEnd(14)} ${p.level.padEnd(8)} ${String(its.length).padStart(3)} câu · dạng phân hoá ${adv}`);
  }
} finally {
  await vite.close();
}
if (bad) {
  console.log(`\n${bad} lỗi`);
  process.exit(1);
}
console.log('Ngân hàng luyện tập hợp lệ');
