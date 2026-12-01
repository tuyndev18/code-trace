/**
 * Chấm điểm các dạng câu luyện tập. Hàm thuần, không phụ thuộc giao diện.
 * Mọi hàm trả về `result` (0 sai / 1 đúng một phần / 2 đúng) và `score` trong [0, 1] để lưu lên server.
 */
import type { Cell, InvestigationItem, PracticeKind, QueryItem, TestLabItem } from './types';

export interface Grade {
  result: 0 | 1 | 2;
  score: number;
}

/** Chấm nhiều ô; đủ ô đúng mới đạt hoàn toàn. Ô trống hoặc không hữu hạn luôn sai. */
export function gradeAnswers(correct: boolean[]): Grade {
  const score = correct.length ? correct.filter(Boolean).length / correct.length : 0;
  return { result: score === 1 ? 2 : score >= 0.5 ? 1 : 0, score: Math.round(score * 100) / 100 };
}

export function numericCorrect(value: number, expected: number, relative = 0.01, absolute = 0.01): boolean {
  return Number.isFinite(value) && Math.abs(value - expected) <= Math.max(absolute, Math.abs(expected) * relative) + 1e-9;
}

/** Ô tính ngân sách dùng dấu thập phân tường minh, không đoán dấu phân nhóm. */
export function parseDecimal(raw: string): number {
  const text=raw.trim().replace(',', '.');
  if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return NaN;
  const value=Number(text);
  return Number.isFinite(value)?value:NaN;
}

const round2 = (x: number) => Math.round(x * 100) / 100;

/**
 * Chọn nhiều / review code: (số đúng chọn được − số chọn nhầm) / tổng số đúng, không âm.
 * Đúng hoàn toàn chỉ khi chọn khớp tuyệt đối; đúng một phần khi điểm ≥ 0.5.
 */
export function gradeSet(picked: Iterable<number>, correct: Iterable<number>): Grade & { hits: number; wrong: number; missed: number } {
  const p = new Set(picked);
  const c = new Set(correct);
  let hits = 0;
  for (const x of p) if (c.has(x)) hits++;
  const wrong = p.size - hits;
  const missed = c.size - hits;
  const score = c.size ? Math.max(0, (hits - wrong) / c.size) : 0;
  const result = c.size > 0 && wrong === 0 && missed === 0 ? 2 : score >= 0.5 ? 1 : 0;
  return { result, score: round2(score), hits, wrong, missed };
}

/** Độ dài dãy con tăng dài nhất (O(n log n)). */
function lis(a: number[]): number {
  const tails: number[] = [];
  for (const x of a) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = x;
  }
  return tails.length;
}

/**
 * Sắp thứ tự. `answer` là dãy chỉ số bước (theo thứ tự đúng 0..n-1) người học đã xếp.
 * Điểm = độ dài dãy con tăng dài nhất / n: đặt lệch một bước vẫn giữ phần lớn điểm.
 */
export function gradeOrder(answer: number[]): Grade & { keep: number } {
  const n = answer.length;
  const keep = lis(answer);
  const exact = n > 0 && answer.every((x, i) => x === i);
  const score = n ? keep / n : 0;
  return { result: exact ? 2 : score >= 0.6 ? 1 : 0, score: round2(exact ? 1 : score), keep };
}

/**
 * Ước lượng: so tỉ lệ lệch giữa số người học nhập và đáp án.
 * Trong hệ số `tol` → đúng; trong `tol²` → đúng một phần. Điểm giảm tuyến tính theo log tỉ lệ.
 */
export function gradeEstimate(value: number, answer: number, tol = 2): Grade & { ratio: number } {
  if (!(value > 0) || !Number.isFinite(value)) return { result: 0, score: 0, ratio: Infinity };
  const ratio = Math.max(value / answer, answer / value);
  // k = số "nấc" lệch: 0 = trúng, 1 = biên đúng (lệch tol lần), 2 = biên đúng một phần (lệch tol² lần)
  const k = Math.log(ratio) / Math.log(tol) - 1e-9;
  const result = k <= 1 ? 2 : k <= 2 ? 1 : 0;
  // điểm: 1 trong vùng đúng; 0.75 → 0.5 trong vùng một phần; 0.5 → 0 trong hai nấc tiếp theo
  const score = k <= 1 ? 1 : k <= 2 ? 0.75 - 0.25 * (k - 1) : Math.max(0, 0.5 - 0.25 * (k - 2));
  return { result, score: round2(score), ratio };
}

/**
 * Đọc số người học gõ: chấp nhận "12000", "12.000", "12,000", "1.2e4", "12k", "3,5 triệu", "2 tỷ", "1.5M", "40%"…
 * Trả về NaN nếu không hiểu.
 */
export function parseNumber(raw: string): number {
  let s = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s) return NaN;
  const mult: [RegExp, number][] = [
    [/\s*(nghìn tỷ|nghìn tỉ)$/, 1e12],
    [/\s*(tỷ|tỉ|b|bn)$/, 1e9],
    [/\s*(triệu|tr|m)$/, 1e6],
    [/\s*(nghìn|ngàn|k)$/, 1e3],
    [/\s*%$/, 1],
  ];
  let m = 1;
  for (const [re, f] of mult)
    if (re.test(s)) {
      s = s.replace(re, '');
      m = f;
      break;
    }
  s = s.replace(/\s/g, '');
  if (/^\d{1,3}([.,]\d{3})+$/.test(s)) s = s.replace(/[.,]/g, ''); // 12.000 / 12,000 / 1.200.000
  else s = s.replace(',', '.'); // 3,5 → 3.5
  const n = Number(s);
  return Number.isFinite(n) ? n * m : NaN;
}

/** Hiển thị số gọn kiểu Việt: 12 000, 3,5 triệu, 1,2 tỷ. */
export function fmtNumber(x: number): string {
  if (!Number.isFinite(x)) return '—';
  const a = Math.abs(x);
  const f = (v: number, unit: string) => `${v.toLocaleString('vi-VN', { maximumFractionDigits: v < 10 ? 2 : 1 })} ${unit}`;
  if (a >= 1e12) return f(x / 1e12, 'nghìn tỷ');
  if (a >= 1e9) return f(x / 1e9, 'tỷ');
  if (a >= 1e6) return f(x / 1e6, 'triệu');
  return x.toLocaleString('vi-VN', { maximumFractionDigits: a < 10 ? 3 : a < 1000 ? 1 : 0 });
}

/** Nhãn + icon từng dạng câu (dùng chung cho thẻ câu hỏi, trang Lộ trình, Ôn tập). */
export const KIND_META: Record<PracticeKind, { icon: string; label: string; hint: string }> = {
  predict: { icon: '🔮', label: 'Dự đoán', hint: 'Cho một tình huống, đoán điều gì xảy ra' },
  debug: { icon: '🐞', label: 'Tìm lỗi', hint: 'Từ triệu chứng, log, số liệu tìm nguyên nhân' },
  tradeoff: { icon: '⚖️', label: 'Chọn phương án', hint: 'Chọn cách hợp nhất cho một yêu cầu cụ thể' },
  multi: { icon: '☑️', label: 'Chọn nhiều', hint: 'Chọn tất cả đáp án đúng, không biết trước có mấy cái' },
  order: { icon: '🔢', label: 'Sắp thứ tự', hint: 'Xếp các bước, sự kiện theo đúng trình tự' },
  estimate: { icon: '🧮', label: 'Ước lượng', hint: 'Tính nhanh một con số từ giả định hợp lý' },
  review: { icon: '🔍', label: 'Review code', hint: 'Đánh dấu những dòng code, cấu hình có lỗi' },
  open: { icon: '🗣', label: 'Phỏng vấn', hint: 'Tự trả lời rồi đối chiếu đáp án mẫu' },
  boolean: { icon: '◈', label: 'Đúng / Sai', hint: 'Đánh giá từng nhận định và kiểm chứng giả định' },
  match: { icon: '⇄', label: 'Ghép cặp', hint: 'Ghép bằng chứng với ý nghĩa hoặc cơ chế phù hợp' },
  cloze: { icon: '⌨', label: 'Điền bản vá', hint: 'Hoàn thiện code, SQL hoặc cấu hình theo hợp đồng' },
  numeric: { icon: '∑', label: 'Tính ngân sách', hint: 'Tính nhiều đại lượng và kiểm tra đơn vị, ngưỡng tài nguyên' },
  incident: { icon: '⌁', label: 'Xử lý sự cố', hint: 'Chẩn đoán, khắc phục và chọn bằng chứng kiểm chứng' },
  query: { icon: '▤', label: 'Đọc kết quả SQL', hint: 'Suy luận bảng kết quả từ dữ liệu, NULL, JOIN và window' },
  testlab: { icon: '⚑', label: 'Thiết kế kiểm thử', hint: 'Chọn bộ test đủ phát hiện lỗi trong ngân sách' },
  investigation: { icon: '⌕', label: 'Điều tra bằng chứng', hint: 'Chọn phép đo, mở log rồi chứng minh kết luận' },
};

/** Thứ tự hiển thị các dạng câu. */
export const KIND_ORDER: PracticeKind[] = ['predict', 'debug', 'tradeoff', 'multi', 'order', 'estimate', 'review', 'boolean', 'match', 'cloze', 'numeric', 'incident', 'query', 'testlab', 'investigation', 'open'];

/** Dạng câu "phân hoá": không đoán mò được bằng loại trừ. */
export const ADVANCED_KINDS = new Set<PracticeKind>(['multi', 'order', 'estimate', 'review', 'query', 'testlab', 'investigation']);

function cellMatches(raw:string,cell:Cell):boolean {
  if(cell===null)return raw.trim().toUpperCase()==='NULL';
  if(typeof cell==='number')return numericCorrect(parseDecimal(raw),cell,1e-9,1e-9);
  return cell===''?raw.trim()==="''":raw===cell;
}
export function gradeQuery(item:QueryItem,rows:string[][]):Grade {
  if(item.expected.length===0)return {result:rows.length===0?2:0,score:rows.length===0?1:0};
  const denominator=Math.max(rows.length,item.expected.length)*item.columns.length;
  let hits=0;
  for(let r=0;r<item.expected.length;r++)for(let c=0;c<item.columns.length;c++)if(rows[r]?.[c]!==undefined&&cellMatches(rows[r][c],item.expected[r][c]))hits++;
  const exact=rows.length===item.expected.length&&rows.every((r)=>r.length===item.columns.length)&&hits===denominator;
  const score=denominator?hits/denominator:0;
  return {result:exact?2:score>=.5?1:0,score:round2(score)};
}
export function gradeTestLab(item:TestLabItem,picked:Iterable<number>):Grade & {cost:number;covered:string[]} {
  const indexes=[...new Set(picked)];
  if(indexes.some((i)=>!Number.isInteger(i)||!item.tests[i]))return {result:0,score:0,cost:0,covered:[]};
  const cost=indexes.reduce((n,i)=>n+item.tests[i].cost,0);
  const covered=[...new Set(indexes.flatMap((i)=>item.tests[i].catches))].filter((id)=>item.faults.some((f)=>f.id===id));
  const grade=cost>item.budget?{result:0 as const,score:0}:gradeAnswers(item.faults.map((f)=>covered.includes(f.id)));
  return {...grade,cost,covered};
}
export function gradeInvestigation(item:InvestigationItem,picked:Iterable<string>,hypothesis:number):Grade & {cost:number;supported:boolean} {
  const ids=[...new Set(picked)],cost=ids.reduce((n,id)=>n+(item.tools.find((t)=>t.id===id)?.cost??0),0);
  const invalid=ids.some((id)=>!item.tools.some((t)=>t.id===id));
  const supported=item.evidenceSets.some((set)=>set.every((id)=>ids.includes(id)));
  if(invalid||cost>item.budget||!Number.isInteger(hypothesis)||!item.hypotheses[hypothesis]?.correct)return {result:0,score:0,cost,supported};
  return {result:supported?2:1,score:supported?1:.5,cost,supported};
}
