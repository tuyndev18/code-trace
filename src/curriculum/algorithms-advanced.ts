import { integer, numbers } from './types';
import type { Cell, LabInput, LabLesson, SceneKind, TraceEdge, TraceFrame, TraceNode } from './types';

// Independently authored, bounded teaching models. Every frame is an immutable
// snapshot of the algorithm, so seeking backward never re-executes a mutation.
type Inputs = Record<string, string>;
const input = (key: string, label: string, value: string, hint?: string): LabInput => ({ key, label, default: value, hint });
const numeric = (key: string, label: string, value: number, min: number, max: number): LabInput => ({ key, label, default: String(value), type: 'number', min, max });
function trace() {
  const frames: TraceFrame[] = [];
  return { frames, add(title: string, explanation: string, line: number, data: Partial<TraceFrame> = {}) {
    frames.push(structuredClone({ title, explanation, line, ...data }));
  } };
}
interface Config {
  id: string; group: string; title: string; subtitle: string; kind: SceneKind;
  summary: string; tags: string[]; code: string; inputs: LabInput[];
  presets: LabLesson['presets']; build: LabLesson['build'];
  idea: string; invariant: string; trap: string;
  question: string; options: string[]; answer: number; feedback: string;
  difficulty?: LabLesson['difficulty']; minutes?: number;
}
function lesson(c: Config): LabLesson {
  return { id: c.id, group: c.group, track: 'algorithms', title: c.title,
    subtitle: c.subtitle, summary: c.summary, kind: c.kind, tags: c.tags,
    difficulty: c.difficulty ?? 'Trung bình', minutes: c.minutes ?? 12,
    code: c.code, inputs: c.inputs, presets: c.presets, build: c.build,
    explain: [{ title: 'Ý tưởng cần nắm', body: c.idea }, { title: 'Điều luôn đúng', body: c.invariant }, { title: 'Thử và kiểm chứng', body: c.trap }],
    challenge: { question: c.question, options: c.options, answer: c.answer, explanation: c.feedback } };
}
const positive = (raw: string, max = 12) => {
  const a = numbers(raw, max);
  if (a.some(n => n <= 0)) throw new Error('Các giá trị phải là số nguyên dương.');
  return a;
};
const characters = (raw: string, max = 20, allowEmpty = false) => {
  const chars = Array.from(raw);
  if ((!allowEmpty && !chars.length) || chars.length > max) throw new Error(`Nhập ${allowEmpty ? 'tối đa' : 'từ 1 đến'} ${max} ký tự Unicode.`);
  return chars;
};
const stringsInputs = [input('text', 'Chuỗi văn bản', 'ababcabcabababd', 'Tối đa 20 ký tự; phân biệt chữ hoa và chữ thường.'), input('pattern', 'Mẫu cần tìm', 'ababd', 'Từ 1 đến 10 ký tự.')];
const stringPresets = [
  { label: 'Mẫu xuất hiện', values: { text: 'ababcabcabababd', pattern: 'ababd' } },
  { label: 'Tiền tố lặp', values: { text: 'aaaaab', pattern: 'aaab' } },
  { label: 'Không tìm thấy', values: { text: 'abcabc', pattern: 'abd' } },
];

const kmp = lesson({
  id: 'kmp', group: 'strings', title: 'KMP', subtitle: 'Nhớ phần đã khớp', kind: 'table',
  summary: 'Xây bảng tiền tố rồi tìm mẫu, giữ lại phần đã biết khi hai ký tự không khớp.', tags: ['Chuỗi', 'O(n + m)', 'Tiền tố'],
  inputs: stringsInputs, presets: stringPresets,
  code: `function find(text: string[], pattern: string[]) {
  const lps = Array(pattern.length).fill(0);
  for (let i = 1, j = 0; i < pattern.length;) {
    if (pattern[i] === pattern[j]) lps[i++] = ++j;
    else if (j > 0) j = lps[j - 1];
    else i++;
  }
  for (let i = 0, j = 0; i < text.length;) {
    if (text[i] === pattern[j]) { i++; j++; }
    else if (j > 0) j = lps[j - 1];
    else i++;
    if (j === pattern.length) return i - j;
  }
  return -1;
}`,
  build(v) {
    const text = characters(v.text), pattern = characters(v.pattern, 10), lps = pattern.map(() => 0), t = trace();
    let comparisons = 0;
    const rows = () => [{ label: 'Văn bản', values: text }, { label: 'Mẫu', values: pattern }, { label: 'LPS', values: lps }];
    t.add('Bắt đầu từ bảng tiền tố', 'lps[i] lưu độ dài tiền tố thực sự cũng là hậu tố của đoạn mẫu kết thúc tại i.', 2, { rows: rows() });
    for (let i = 1, j = 0; i < pattern.length;) {
      comparisons++;
      if (pattern[i] === pattern[j]) {
        lps[i] = ++j;
        t.add(`LPS[${i}] = ${j}`, 'Tiền tố và hậu tố cùng dài thêm một ký tự.', 4, { rows: rows(), stats: { 'So sánh': comparisons } });
        i++;
      } else if (j > 0) {
        j = lps[j - 1];
        t.add(`Rút tiền tố về ${j}`, 'Thử biên ngắn hơn đã biết; chưa cần tăng i.', 5, { rows: rows(), stats: { 'So sánh': comparisons } });
      } else {
        t.add(`LPS[${i}] vẫn bằng 0`, 'Không có tiền tố khác rỗng phù hợp tại vị trí này.', 6, { rows: rows() });
        i++;
      }
    }
    for (let i = 0, j = 0; i < text.length;) {
      comparisons++;
      const ti = i, pj = j;
      if (text[i] === pattern[j]) {
        i++; j++;
        t.add(`Khớp ký tự tại ${ti}`, `Đã khớp liên tiếp ${j} ký tự.`, 9, { rows: [{ label: 'Văn bản', values: text, active: [ti] }, { label: 'Mẫu', values: pattern, active: [pj] }, { label: 'LPS', values: lps }], stats: { i, j, 'So sánh': comparisons } });
      } else if (j > 0) {
        j = lps[j - 1];
        t.add('Dùng lại biên đã biết', `Giữ i = ${i}; j lùi về ${j} thay vì so lại từ đầu.`, 10, { rows: rows(), stats: { i, j, 'So sánh': comparisons } });
      } else {
        i++;
        t.add('Bỏ vị trí không thể bắt đầu mẫu', `Ký tự ${text[ti]} khác ${pattern[0]}; tăng i.`, 11, { rows: rows(), stats: { i, j, 'So sánh': comparisons } });
      }
      if (j === pattern.length) {
        t.add(`Tìm thấy tại chỉ số ${i - j}`, 'Mọi ký tự của mẫu đã khớp. Chỉ số dùng quy ước bắt đầu từ 0.', 12, { rows: rows(), result: i - j, stats: { 'So sánh': comparisons } });
        return t.frames;
      }
    }
    t.add('Không có mẫu trong văn bản', 'Con trỏ văn bản đã đến cuối; không tồn tại lần khớp đầy đủ.', 14, { rows: rows(), result: -1, stats: { 'So sánh': comparisons } });
    return t.frames;
  },
  idea: 'Khi đã khớp j ký tự rồi gặp sai khác, một phần đuôi của đoạn vừa khớp có thể chính là đầu của mẫu. Bảng LPS cho biết chính xác phần nào còn dùng được.',
  invariant: 'i không bao giờ lùi. j mô tả độ dài mẫu đang khớp ngay trước i; mỗi lần lùi j đều chuyển sang một biên nhỏ hơn.',
  trap: 'Thử văn bản aaaaab với mẫu aaab. Theo dõi các bước j giảm trong khi i đứng yên. Độ phức tạp tính cả xây LPS là O(n + m), bộ nhớ O(m).',
  question: 'Sau một lần không khớp khi j > 0, KMP làm gì?', options: ['Đưa i về đầu văn bản', 'Giữ i, đặt j = lps[j − 1]', 'Luôn tăng cả i và j'], answer: 1, feedback: 'Biên của phần đã khớp giúp giữ nguyên vị trí văn bản và thử một tiền tố ngắn hơn.'
});

const rabinKarp = lesson({
  id: 'rabin-karp', group: 'strings', title: 'Rabin–Karp', subtitle: 'Trượt một dấu vân tay', kind: 'table',
  summary: 'Cập nhật rolling hash cho từng cửa sổ và kiểm tra ký tự khi dấu vân tay trùng nhau.', tags: ['Rolling hash', 'Xác minh', 'Chuỗi'],
  inputs: stringsInputs, presets: stringPresets,
  code: `function search(text: string[], pattern: string[]) {
  const base = 31, mod = 101, m = pattern.length;
  const hash = (s: string[]) => s.reduce((h, c) => (h * base + c.codePointAt(0)!) % mod, 0);
  const power = base ** (m - 1) % mod; // use modular multiplication for large m
  const wanted = hash(pattern);
  let h = hash(text.slice(0, m));
  for (let i = 0; i + m <= text.length; i++) {
    if (h === wanted && text.slice(i, i + m).join('') === pattern.join('')) return i;
    if (i + m < text.length) {
      h = ((h - text[i].codePointAt(0)! * power) % mod + mod) % mod;
      h = (h * base + text[i + m].codePointAt(0)!) % mod;
    }
  }
  return -1;
}`,
  build(v) {
    const text = characters(v.text), pattern = characters(v.pattern, 10), t = trace(), mod = 101, base = 31, m = pattern.length;
    const hash = (a: string[]) => a.reduce((h, c) => (h * base + c.codePointAt(0)!) % mod, 0);
    const wanted = hash(pattern); let power = 1;
    for (let i = 1; i < m; i++) power = power * base % mod;
    let h = hash(text.slice(0, m));
    t.add('Tạo dấu vân tay của mẫu', `Hash mẫu = ${wanted}, cơ số 31, modulo 101. Hash nhỏ giúp quan sát nhưng có thể va chạm.`, 5, { rows: [{ label: 'Mẫu', values: pattern }], stats: { 'Hash mẫu': wanted } });
    for (let i = 0; i + m <= text.length; i++) {
      const window = text.slice(i, i + m), equal = window.join('') === pattern.join('');
      t.add(`Cửa sổ [${i}, ${i + m})`, h === wanted ? 'Hash trùng: phải so ký tự trước khi kết luận.' : 'Hash khác: chắc chắn không phải mẫu.', 8, { rows: [{ label: 'Văn bản', values: text, active: Array.from({ length: m }, (_, j) => i + j) }, { label: 'Cửa sổ', values: window }, { label: 'Mẫu', values: pattern }], stats: { 'Hash cửa sổ': h, 'Hash mẫu': wanted } });
      if (h === wanted && equal) { t.add(`Khớp tại ${i}`, 'Đã kiểm tra chuỗi thực tế, loại bỏ khả năng va chạm hash.', 8, { values: window, result: i }); return t.frames; }
      if (i + m < text.length) {
        h = ((h - text[i].codePointAt(0)! * power) % mod + mod) % mod;
        t.add('Bỏ đóng góp ký tự đầu', `Hash còn lại = ${h}. Cộng modulo trước khi lấy dư để không có số âm.`, 10, { values: window, stats: { Hash: h } });
        h = (h * base + text[i + m].codePointAt(0)!) % mod;
        t.add('Đưa ký tự tiếp theo vào', `Nhân cơ số rồi cộng mã ký tự ${text[i + m]}: hash mới = ${h}.`, 11, { values: text.slice(i + 1, i + m + 1), stats: { Hash: h } });
      }
    }
    t.add('Không tìm thấy', 'Đã kiểm tra hết các cửa sổ đủ độ dài.', 14, { values: text, result: -1 }); return t.frames;
  },
  idea: 'Một phép trượt bỏ đóng góp của ký tự đầu, dịch các trọng số rồi thêm ký tự mới. Không phải tính lại hash từ đầu cửa sổ.',
  invariant: 'Ở đầu mỗi vòng, h là hash của đúng m ký tự bắt đầu tại i. Hash khác chứng minh chuỗi khác; hash bằng chưa chứng minh chuỗi bằng.',
  trap: 'Hash modulo nhỏ cố ý dễ va chạm để nhấn mạnh bước xác minh. Trung bình tìm kiếm gần O(n + m); nếu nhiều va chạm và so mẫu dài, xấu nhất O(nm).',
  question: 'Hai cửa sổ có cùng hash có chắc bằng nhau?', options: ['Có, vì hash là duy nhất', 'Chỉ khi độ dài khác nhau', 'Không, cần so lại ký tự'], answer: 2, feedback: 'Không gian giá trị hash hữu hạn nên nhiều chuỗi có thể cho cùng hash.'
});

const suffixArray = lesson({
  id: 'suffix-array', group: 'strings', title: 'Suffix Array', subtitle: 'Sắp xếp mọi hậu tố', kind: 'table',
  summary: 'Tạo thứ tự hậu tố của một chuỗi rồi thu hẹp vị trí bắt đầu bằng tìm kiếm nhị phân.', tags: ['Hậu tố', 'Binary search', 'Chỉ mục'],
  inputs: [input('text', 'Chuỗi nguồn', 'banana', 'Tối đa 14 ký tự.'), input('pattern', 'Tiền tố cần tìm', 'ana', 'Tối đa 10 ký tự.')],
  presets: [{ label: 'Banana', values: { text: 'banana', pattern: 'ana' } }, { label: 'Ký tự lặp', values: { text: 'aaaaa', pattern: 'aa' } }, { label: 'Không có', values: { text: 'banana', pattern: 'xyz' } }],
  code: `function suffixSearch(text: string[], pattern: string[]) {
  const sa = Array.from({ length: text.length }, (_, i) => i);
  sa.sort((a, b) => text.slice(a).join('') < text.slice(b).join('') ? -1 : text.slice(a).join('') > text.slice(b).join('') ? 1 : 0);
  let lo = 0, hi = sa.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (text.slice(sa[mid]).join('') < pattern.join('')) lo = mid + 1;
    else hi = mid;
  }
  const hits: number[] = [];
  for (let i = lo; i < sa.length && text.slice(sa[i]).join('').startsWith(pattern.join('')); i++) hits.push(sa[i]);
  return hits;
}`,
  build(v) {
    const text = characters(v.text, 14), pattern = characters(v.pattern, 10).join(''), sa: number[] = [], t = trace();
    for (let i = 0; i < text.length; i++) { sa.push(i); t.add(`Tạo hậu tố từ ${i}`, `Hậu tố mới: “${text.slice(i).join('')}”. Lưu chỉ số bắt đầu thay cho bản sao toàn chuỗi.`, 2, { rows: sa.map(j => ({ label: String(j), values: [text.slice(j).join('')] })) }); }
    sa.sort((a, b) => text.slice(a).join('') < text.slice(b).join('') ? -1 : text.slice(a).join('') > text.slice(b).join('') ? 1 : 0);
    const rows = () => sa.map((j, index) => ({ label: `SA[${index}] = ${j}`, values: [text.slice(j).join('')] }));
    t.add('Thứ tự từ điển', 'Mọi hậu tố có cùng tiền tố nằm liền nhau trong bảng này.', 3, { rows: rows(), values: sa });
    let lo = 0, hi = sa.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1, suffix = text.slice(sa[mid]).join('');
      t.add(`Kiểm tra hậu tố ở hàng ${mid}`, `So “${suffix}” với “${pattern}”; tìm hàng đầu tiên không nhỏ hơn mẫu.`, 6, { rows: rows(), values: sa, active: [mid], pointers: { lo, hi: hi - 1, mid } });
      if (suffix < pattern) lo = mid + 1; else hi = mid;
    }
    const hits: number[] = [];
    for (let i = lo; i < sa.length && text.slice(sa[i]).join('').startsWith(pattern); i++) { hits.push(sa[i]); t.add(`Tìm thấy tại ${sa[i]}`, 'Hậu tố này bắt đầu bằng mẫu; tiếp tục xét hàng kế bên.', 11, { rows: rows(), values: sa, active: [i], stats: { 'Số vị trí': hits.length } }); }
    t.add(hits.length ? 'Các vị trí bắt đầu đã tìm được' : 'Không có hậu tố phù hợp', `Kết quả theo thứ tự hậu tố: ${hits.join(', ') || 'rỗng'}.`, 12, { rows: rows(), result: hits }); return t.frames;
  },
  idea: 'Suffix array chứa các chỉ số bắt đầu của hậu tố, được sắp theo từ điển. Một lần xây chỉ mục có thể phục vụ nhiều truy vấn mẫu trên cùng văn bản.',
  invariant: 'Mọi hậu tố bắt đầu bằng một mẫu nằm trong một đoạn liên tục. Lower bound tìm đầu đoạn; quét tiếp để thu tất cả lần xuất hiện.',
  trap: 'Bản minh họa sắp trực tiếp các hậu tố: so chuỗi có thể tốn O(n), nên không gán chi phí O(n log n) cho toàn bộ cách xây này. Truy vấn cũng tính chi phí so ký tự của mẫu.',
  question: 'Suffix array lưu gì?', options: ['Các chỉ số bắt đầu hậu tố theo thứ tự từ điển', 'Một bản sao văn bản cho từng ký tự', 'Tần suất xuất hiện của từng chữ'], answer: 0, feedback: 'Chỉ số đủ để truy cập hậu tố trong văn bản gốc, không cần nhân bản mọi chuỗi.'
});

const nQueens = lesson({
  id: 'n-queens', group: 'backtracking', title: 'N-Queens', subtitle: 'Đặt, thử, quay lui', kind: 'grid',
  summary: 'Đặt từng hàng một quân hậu, loại nhánh khi cột hoặc đường chéo bị chiếm.', tags: ['Quay lui', 'Ràng buộc', 'Bàn cờ'],
  inputs: [numeric('n', 'Kích thước bàn cờ', 4, 1, 6)],
  presets: [{ label: '4 quân hậu', values: { n: '4' } }, { label: 'Không có nghiệm', values: { n: '3' } }, { label: '6 quân hậu', values: { n: '6' } }],
  code: `function solve(n: number) {
  const positions = Array(n).fill(-1);
  function place(row: number): boolean {
    if (row === n) return true;
    for (let col = 0; col < n; col++) {
      const safe = positions.slice(0, row).every((c, r) => c !== col && Math.abs(c - col) !== row - r);
      if (!safe) continue;
      positions[row] = col;
      if (place(row + 1)) return true;
      positions[row] = -1;
    }
    return false;
  }
  return place(0) ? positions : [];
}`,
  build(v) {
    const n = integer(v.n, 1, 6, 'N'), pos = Array(n).fill(-1) as number[], t = trace(); let attempts = 0;
    const board = () => Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => pos[r] === c ? '♛' : '·'));
    t.add('Bàn cờ trống', 'Mỗi hàng sẽ có đúng một quân hậu. Ta dừng khi tìm được nghiệm đầu tiên.', 2, { matrix: board() });
    function place(row: number): boolean {
      if (row === n) return true;
      for (let col = 0; col < n; col++) {
        attempts++;
        const safe = pos.slice(0, row).every((c, r) => c !== col && Math.abs(c - col) !== row - r);
        t.add(`Thử hàng ${row}, cột ${col}`, safe ? 'Không trùng cột hoặc đường chéo với các hậu trước.' : 'Ô này bị một hậu trước đó tấn công; bỏ nhánh.', 6, { matrix: board(), cells: [[row, col]], stats: { 'Lần thử': attempts } });
        if (!safe) continue;
        pos[row] = col;
        t.add('Đặt hậu và xuống hàng tiếp', 'Các hàng trước vẫn hợp lệ; chỉ mở rộng phần nghiệm mới.', 8, { matrix: board(), cells: [[row, col]] });
        if (place(row + 1)) return true;
        pos[row] = -1;
        t.add(`Quay lại hàng ${row}`, 'Nhánh dưới không có nghiệm. Gỡ lựa chọn để thử cột tiếp theo.', 10, { matrix: board(), cells: [[row, col]] });
      }
      return false;
    }
    const solved = place(0);
    t.add(solved ? 'Một cách đặt hợp lệ' : 'Không tồn tại cách đặt', solved ? 'Không có hai hậu chung cột hay đường chéo. Đổi N để so số lần thử.' : 'Mọi nhánh đã được loại theo ràng buộc.', 14, { matrix: board(), result: solved ? pos : [], stats: { 'Lần thử': attempts } }); return t.frames;
  },
  idea: 'Một lựa chọn tốt ở hàng hiện tại có thể làm hàng sau hết chỗ đặt. Quay lui phục hồi trạng thái rồi thử lựa chọn kế tiếp, thay vì giữ quyết định sai.',
  invariant: 'Trước khi xét hàng r, các hàng nhỏ hơn r có đúng một hậu và không tấn công nhau. Mỗi phép đặt duy trì bất biến này.',
  trap: 'Thử N = 3 để thấy hết nhánh không đồng nghĩa tìm được nghiệm. Mô phỏng chỉ tìm nghiệm đầu tiên; việc liệt kê mọi nghiệm đòi tiếp tục tìm sau khi đặt đủ.',
  question: 'Khi một hàng không còn ô hợp lệ, bước tiếp theo là gì?', options: ['Đặt tạm một hậu bị tấn công', 'Gỡ hậu ở hàng trước và thử cột khác', 'Bỏ qua hàng đó'], answer: 1, feedback: 'Gỡ quyết định trước giúp mở một nhánh mới, đồng thời phục hồi trạng thái hợp lệ.'
});

const permutations = lesson({
  id: 'permutations', group: 'backtracking', title: 'Permutations', subtitle: 'Chọn và hoàn tác', kind: 'stack',
  summary: 'Xây hoán vị từng vị trí, đánh dấu phần tử đã dùng và loại kết quả trùng.', tags: ['Quay lui', 'Hoán vị', 'O(n·n!)'],
  inputs: [input('values', 'Các số cần hoán vị', '1, 2, 3', 'Tối đa 5 phần tử; hỗ trợ giá trị trùng.')],
  presets: [{ label: 'Ba phần tử', values: { values: '1,2,3' } }, { label: 'Có số trùng', values: { values: '1,1,2' } }, { label: 'Một phần tử', values: { values: '7' } }],
  code: `function permutations(values: number[]) {
  values.sort((a, b) => a - b);
  const used = values.map(() => false), path: number[] = [], out: number[][] = [];
  function visit() {
    if (path.length === values.length) { out.push([...path]); return; }
    for (let i = 0; i < values.length; i++) {
      if (used[i] || (i > 0 && values[i] === values[i - 1] && !used[i - 1])) continue;
      used[i] = true; path.push(values[i]);
      visit();
      path.pop(); used[i] = false;
    }
  }
  visit();
  return out;
}`,
  build(v) {
    const a = numbers(v.values, 5).sort((x, y) => x - y), used = a.map(() => false), path: number[] = [], out: number[][] = [], t = trace();
    const state = () => ({ values: path, rows: [{ label: 'Đầu vào đã sắp', values: a, active: used.flatMap((yes, i) => yes ? [i] : []) }, { label: '8 kết quả gần nhất', values: out.slice(-8).map(p => p.join(' · ')) }], stats: { 'Hoán vị': out.length } });
    t.add('Bắt đầu từ tiền tố rỗng', 'Sắp trước để nhận biết các lựa chọn có giá trị trùng.', 3, state());
    function visit() {
      if (path.length === a.length) { out.push([...path]); t.add('Ghi một hoán vị', 'Đã dùng mỗi chỉ số đúng một lần. Sao chép path trước khi hoàn tác.', 5, state()); return; }
      for (let i = 0; i < a.length; i++) {
        if (used[i] || (i > 0 && a[i] === a[i - 1] && !used[i - 1])) continue;
        used[i] = true; path.push(a[i]); t.add(`Chọn ${a[i]}`, `Tiền tố hiện tại dài ${path.length}. Chỉ số ${i} đã được dùng.`, 8, state());
        visit(); path.pop(); used[i] = false;
        t.add(`Hoàn tác ${a[i]}`, 'Gỡ phần tử cuối và trả chỉ số về trạng thái chưa dùng.', 10, state());
      }
    }
    visit(); t.add(`Tìm được ${out.length} hoán vị khác nhau`, 'Mọi nhánh hợp lệ đã được duyệt. Các giá trị trùng không tạo kết quả lặp.', 14, { ...state(), result: out.map(p => p.join(',')) }); return t.frames;
  },
  idea: 'Mỗi độ sâu chọn một phần tử còn trống. Sau khi duyệt toàn bộ nhánh con, hoàn tác đúng hai thay đổi: path và cờ used.',
  invariant: 'path chỉ chứa các chỉ số đã đánh dấu used. Hai phần tử cùng giá trị được lấy theo thứ tự chỉ số để tránh sinh lại cùng một hoán vị.',
  trap: 'Với n giá trị phân biệt có n! kết quả; sao chép mỗi kết quả dài n nên tổng chi phí O(n·n!). Thử 1,1,2 để kiểm chứng chỉ có 3 kết quả.',
  question: 'Vì sao cần sao chép path khi ghi kết quả?', options: ['Để thay đổi thứ tự đầu vào', 'Để không bị các bước pop sau đó sửa kết quả cũ', 'Vì mọi mảng đều bất biến'], answer: 1, feedback: 'path tiếp tục được sửa khi quay lui; lưu cùng tham chiếu sẽ làm mất nội dung đã ghi.'
});

const sudoku = lesson({
  id: 'sudoku-solver', group: 'backtracking', title: 'Sudoku Solver', subtitle: 'Bản thực hành 4 × 4', kind: 'grid',
  summary: 'Giải Sudoku 4 × 4 bằng ràng buộc hàng, cột, ô vuông 2 × 2 và quay lui.', tags: ['Quay lui', 'Ràng buộc', '4 × 4'],
  inputs: [input('board', 'Bàn cờ 4 × 4', '1..4.4....4.4..1', '16 ký tự: 1–4 là ô cố định, dấu chấm là ô trống. Có thể ngăn hàng bằng khoảng trắng.')],
  presets: [{ label: 'Có lời giải', values: { board: '1..4.4....4.4..1' } }, { label: 'Gần hoàn tất', values: { board: '123434122143432.' } }, { label: 'Đã giải xong', values: { board: '1234341221434321' } }],
  code: `function solve(board: number[][]): boolean {
  const valid = (r: number, c: number, d: number) =>
    !board[r].includes(d) && !board.some(row => row[c] === d) &&
    !board.slice(r - r % 2, r - r % 2 + 2).some(row => row.slice(c - c % 2, c - c % 2 + 2).includes(d));
  const r = board.findIndex(row => row.includes(0));
  if (r < 0) return true;
  const c = board[r].indexOf(0);
  for (let d = 1; d <= 4; d++) {
    if (!valid(r, c, d)) continue;
    board[r][c] = d;
    if (solve(board)) return true;
    board[r][c] = 0;
  }
  return false;
}`,
  build(v) {
    const raw = v.board.replace(/[\s/|]+/g, '');
    if (!/^[1-4.0]{16}$/.test(raw)) throw new Error('Bàn Sudoku 4 × 4 cần đúng 16 ký tự trong 1–4, 0 hoặc dấu chấm.');
    const board = Array.from({ length: 4 }, (_, r) => Array.from({ length: 4 }, (_, c) => Number(raw[r * 4 + c].replace('.', '0')))), t = trace();
    const matrix = () => board.map(row => row.map(n => n || '·'));
    const valid = (r: number, c: number, d: number) => !board[r].includes(d) && !board.some(row => row[c] === d) && !board.slice(r - r % 2, r - r % 2 + 2).some(row => row.slice(c - c % 2, c - c % 2 + 2).includes(d));
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) if (board[r][c]) {
      const d = board[r][c]; board[r][c] = 0; const ok = valid(r, c, d); board[r][c] = d;
      if (!ok) throw new Error(`Ô cố định hàng ${r + 1}, cột ${c + 1} mâu thuẫn với hàng, cột hoặc khối 2 × 2.`);
    }
    let tries = 0;
    t.add('Kiểm tra bàn cờ đầu vào', 'Các ô cố định hợp lệ. Mỗi hàng, cột và khối 2 × 2 phải chứa đủ 1–4.', 2, { matrix: matrix() });
    function solve(): boolean {
      const r = board.findIndex(row => row.includes(0)); if (r < 0) return true;
      const c = board[r].indexOf(0);
      for (let d = 1; d <= 4; d++) {
        tries++;
        if (!valid(r, c, d)) { t.add(`Loại ${d} ở (${r + 1}, ${c + 1})`, 'Số này đã có trong hàng, cột hoặc khối 2 × 2.', 9, { matrix: matrix(), cells: [[r, c]], stats: { 'Lần thử': tries } }); continue; }
        board[r][c] = d;
        t.add(`Điền thử ${d}`, 'Lựa chọn hợp lệ cục bộ; tiếp tục để kiểm tra các ô còn lại.', 10, { matrix: matrix(), cells: [[r, c]] });
        if (solve()) return true;
        board[r][c] = 0; t.add('Quay lui và xóa ô thử', 'Nhánh này không thể hoàn tất; phục hồi ô trống.', 12, { matrix: matrix(), cells: [[r, c]] });
      }
      return false;
    }
    const solved = solve();
    t.add(solved ? 'Bàn Sudoku đã hoàn tất' : 'Không có lời giải', solved ? 'Các ô cố định được giữ nguyên và mọi ràng buộc đều thỏa.' : 'Đã xét hết các nhánh phù hợp với các ô cố định.', solved ? 6 : 14, { matrix: matrix(), result: solved ? board.flat() : 'Không có lời giải', stats: { 'Lần thử': tries } }); return t.frames;
  },
  idea: 'Đây là biến thể nhỏ 4 × 4 để đọc hết quá trình. Chọn ô trống, thử 1–4, kiểm tra ba loại ràng buộc rồi đệ quy; cùng nguyên lý dùng được cho Sudoku 9 × 9.',
  invariant: 'Mọi ô đã điền thỏa quy tắc của hàng, cột và khối. Quay lui chỉ xóa ô thử, tuyệt đối không xóa ô cố định ban đầu.',
  trap: 'Một số hợp lệ tại một ô chưa đảm bảo toàn bàn có nghiệm. Thử bàn gần hoàn tất, rồi tạo hai số cố định trùng hàng để thấy lỗi được chặn trước khi giải.',
  question: 'Lựa chọn hợp lệ cục bộ có luôn thuộc lời giải cuối?', options: ['Có', 'Không, có thể khiến ô sau hết lựa chọn', 'Chỉ sai khi ô đó đã cố định'], answer: 1, feedback: 'Quay lui cần thiết vì ràng buộc ở các ô sau có thể bác bỏ một lựa chọn hiện tại.'
});

const fibonacci = lesson({
  id: 'fibonacci', group: 'dp', title: 'Fibonacci & Memoization', subtitle: 'Mỗi bài toán con một lần', kind: 'array',
  summary: 'Đếm cache hit trong đệ quy có nhớ và quan sát bảng Fibonacci được điền dần.', tags: ['Memoization', 'O(n)', 'Đệ quy'],
  inputs: [numeric('n', 'Chỉ số Fibonacci', 8, 0, 18)],
  presets: [{ label: 'F(8)', values: { n: '8' } }, { label: 'Trường hợp gốc', values: { n: '0' } }, { label: 'Nhiều kết quả dùng lại', values: { n: '12' } }],
  code: `function fibonacci(n: number, memo = new Map<number, number>()): number {
  if (n < 2) return n;
  if (memo.has(n)) return memo.get(n)!;
  const left = fibonacci(n - 1, memo);
  const right = fibonacci(n - 2, memo);
  const result = left + right;
  memo.set(n, result);
  return result;
}`,
  build(v) {
    const n = integer(v.n, 0, 18, 'N'), memo = new Map<number, number>(), t = trace(); let calls = 0, hits = 0;
    const values = () => Array.from({ length: n + 1 }, (_, i) => i < 2 ? i : memo.get(i) ?? '·');
    function fib(k: number): number {
      calls++; t.add(`Gọi F(${k})`, k < 2 ? 'Đây là trường hợp gốc.' : 'Tra bộ nhớ trước khi mở thêm hai lời gọi.', 1, { values: values(), active: [k], stats: { 'Lời gọi': calls, 'Cache hit': hits } });
      if (k < 2) { t.add(`F(${k}) = ${k}`, 'Quy ước F(0) = 0, F(1) = 1.', 2, { values: values(), active: [k] }); return k; }
      if (memo.has(k)) { hits++; t.add(`Đọc lại F(${k})`, 'Không tính lại hai nhánh con của kết quả đã nhớ.', 3, { values: values(), active: [k], stats: { 'Cache hit': hits } }); return memo.get(k)!; }
      const left = fib(k - 1), right = fib(k - 2), answer = left + right;
      memo.set(k, answer); t.add(`Nhớ F(${k}) = ${answer}`, `Cộng ${left} + ${right}, rồi lưu để lời gọi sau dùng lại.`, 7, { values: values(), active: [k], done: [...memo.keys()] }); return answer;
    }
    const answer = fib(n); t.add(`F(${n}) = ${answer}`, 'Mỗi chỉ số lớn hơn 1 được tính mới tối đa một lần; chi phí tăng tuyến tính theo n.', 8, { values: values(), result: answer, stats: { 'Lời gọi': calls, 'Cache hit': hits } }); return t.frames;
  },
  idea: 'Đệ quy thuần liên tục gặp lại cùng F(k). Memoization gắn mỗi k với kết quả đã tính, biến cây lời gọi lặp thành các bài toán con dùng chung.',
  invariant: 'Một mục trong memo chỉ được ghi sau khi cả hai bài toán con đã có kết quả đúng. Cache hit có thể trả ngay.',
  trap: 'Bảng số nhìn giống tabulation, nhưng thứ tự ở đây đến từ đệ quy từ trên xuống. Bộ nhớ gồm memo và call stack đều O(n).',
  question: 'Memoization loại bỏ phần chi phí nào?', options: ['Các phép cộng cần thiết để tạo kết quả mới', 'Tính lại cùng bài toán con', 'Mọi lời gọi hàm'], answer: 1, feedback: 'Vẫn có lời gọi đọc cache, nhưng mỗi F(k) chỉ mở các nhánh con một lần.'
});

const coinChange = lesson({
  id: 'coin-change', group: 'dp', title: 'Coin Change', subtitle: 'Ít đồng nhất, không đoán tham lam', kind: 'array',
  summary: 'Xây số đồng tối thiểu cho từng tổng và thử trường hợp greedy không tối ưu.', tags: ['Quy hoạch động', 'O(amount·coins)', 'Tối ưu'],
  inputs: [input('coins', 'Mệnh giá', '1,3,4', 'Tối đa 6 mệnh giá nguyên dương.'), numeric('amount', 'Tổng cần đổi', 6, 0, 30)],
  presets: [{ label: 'Greedy gặp sai', values: { coins: '1,3,4', amount: '6' } }, { label: 'Không đổi được', values: { coins: '4,6', amount: '7' } }, { label: 'Tổng bằng 0', values: { coins: '2,5', amount: '0' } }],
  code: `function minCoins(coins: number[], amount: number) {
  const dp = Array(amount + 1).fill(Infinity);
  dp[0] = 0;
  for (let sum = 1; sum <= amount; sum++) {
    for (const coin of coins) {
      if (coin <= sum) dp[sum] = Math.min(dp[sum], dp[sum - coin] + 1);
    }
  }
  return Number.isFinite(dp[amount]) ? dp[amount] : -1;
}`,
  build(v) {
    const coins = [...new Set(positive(v.coins, 6))], amount = integer(v.amount, 0, 30, 'Tổng'), dp = Array(amount + 1).fill(Infinity) as number[], t = trace(); dp[0] = 0;
    const values = () => dp.map(n => Number.isFinite(n) ? n : '∞');
    t.add('Tổng 0 cần 0 đồng', 'Những tổng khác chưa biết cách tạo; đánh dấu ∞.', 3, { values: values(), rows: [{ label: 'Mệnh giá', values: coins }] });
    for (let sum = 1; sum <= amount; sum++) for (const coin of coins) if (coin <= sum) {
      const before = dp[sum], candidate = dp[sum - coin] + 1; dp[sum] = Math.min(before, candidate);
      t.add(`Tổng ${sum}, thử đồng ${coin}`, candidate < before ? `Cải thiện đáp án bằng cách thêm một đồng ${coin} vào tổng ${sum - coin}.` : 'Ứng viên này không cải thiện số đồng ít nhất đã biết.', 6, { values: values(), active: [sum, sum - coin], pointers: { sum }, stats: { 'Đồng đang thử': coin } });
    }
    const result = Number.isFinite(dp[amount]) ? dp[amount] : -1;
    t.add(result < 0 ? 'Không thể đổi chính xác' : `Cần ít nhất ${result} đồng`, 'Mọi lựa chọn đồng cuối cùng đã được xét ở mỗi tổng.', 9, { values: values(), result }); return t.frames;
  },
  idea: 'Xét đồng cuối cùng của một lời giải: nếu là c thì phần trước phải tạo được sum − c. Lấy nhỏ nhất trên mọi c để tránh chọn tham lam sai.',
  invariant: 'Khi xử lý tổng sum, mọi dp ở tổng nhỏ hơn đã tối ưu. Mệnh giá dương bảo đảm chuyển trạng thái luôn đi về tổng nhỏ hơn.',
  trap: 'Với 1,3,4 và tổng 6, greedy lấy 4+1+1 trong khi tối ưu là 3+3. ∞ là tổng chưa đạt được, không phải 0 đồng.',
  question: 'Với mệnh giá 1,3,4 và tổng 6, đáp án tối ưu là?', options: ['3 đồng', '2 đồng', '1 đồng'], answer: 1, feedback: 'Hai đồng 3 tạo tổng 6. Chọn đồng lớn nhất trước có thể bỏ lỡ lời giải này.'
});

function stringDP(mode: 'lcs' | 'edit'): LabLesson {
  const isLcs = mode === 'lcs';
  return lesson({ id: isLcs ? 'longest-common-subsequence' : 'edit-distance', group: 'dp', title: isLcs ? 'Longest Common Subsequence' : 'Edit Distance', subtitle: isLcs ? 'Giữ thứ tự, cho phép bỏ qua' : 'Biến chuỗi này thành chuỗi kia', kind: 'grid',
    summary: isLcs ? 'Điền bảng hai chiều để tìm độ dài dãy con chung dài nhất.' : 'Đếm ít nhất số phép chèn, xóa, thay cần để biến đổi hai chuỗi.', tags: ['Quy hoạch động', 'O(n·m)', isLcs ? 'Dãy con' : 'Levenshtein'],
    inputs: [input('a', 'Chuỗi A', isLcs ? 'ABCBDAB' : 'kitten', 'Tối đa 10 ký tự.'), input('b', 'Chuỗi B', isLcs ? 'BDCABA' : 'sitting', 'Tối đa 10 ký tự.')],
    presets: [{ label: 'Ví dụ chuẩn', values: { a: isLcs ? 'ABCBDAB' : 'kitten', b: isLcs ? 'BDCABA' : 'sitting' } }, { label: 'Hai chuỗi giống nhau', values: { a: 'trace', b: 'trace' } }, { label: 'Không có ký tự chung', values: { a: 'abc', b: 'xyz' } }],
    code: isLcs ? `function lcs(a: string[], b: string[]) {
  const dp = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1] + 1
        : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  return dp[a.length][b.length];
}` : `function distance(a: string[], b: string[]) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => i === 0 ? j : j === 0 ? i : 0));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[a.length][b.length];
}`,
    build(v) {
      const a = characters(v.a, 10, true), b = characters(v.b, 10, true), dp = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => isLcs ? 0 : i === 0 ? j : j === 0 ? i : 0)), t = trace();
      const matrix = () => [['∅', '∅', ...b], ...dp.map((row, i) => [i ? a[i - 1] : '∅', ...row])];
      t.add('Khởi tạo hàng và cột rỗng', isLcs ? 'Dãy con chung với chuỗi rỗng có độ dài 0.' : 'Biến chuỗi dài i thành rỗng cần i lần xóa; chiều ngược lại cần chèn.', 2, { matrix: matrix() });
      for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
        const equal = a[i - 1] === b[j - 1];
        dp[i][j] = isLcs ? equal ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]) : equal ? dp[i - 1][j - 1] : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
        t.add(`dp[${i}][${j}] = ${dp[i][j]}`, equal ? `“${a[i - 1]}” bằng “${b[j - 1]}”: dùng ô chéo ${isLcs ? 'và cộng 1' : 'không thêm chi phí'}.` : isLcs ? 'Khác ký tự: chọn tốt hơn giữa bỏ cuối A hoặc bỏ cuối B.' : 'Khác ký tự: chọn ít nhất giữa xóa, chèn và thay, rồi cộng 1.', equal ? 6 : 7, { matrix: matrix(), cells: [[i + 1, j + 1]], stats: { 'Tiền tố A': i, 'Tiền tố B': j } });
      }
      const result = dp[a.length][b.length]; t.add(`${isLcs ? 'Độ dài LCS' : 'Khoảng cách chỉnh sửa'} = ${result}`, 'Ô góc phải dưới giải bài toán trên toàn bộ hai chuỗi.', 10, { matrix: matrix(), cells: [[a.length + 1, b.length + 1]], result }); return t.frames;
    },
    idea: isLcs ? 'Mỗi ô xét hai tiền tố. Nếu ký tự cuối bằng nhau, kéo dài một dãy con chung; nếu khác, bỏ một trong hai ký tự cuối và chọn đáp án dài hơn.' : 'Mỗi ô giải việc biến tiền tố A thành tiền tố B. Ba láng giềng tương ứng xóa, chèn, thay; ký tự bằng nhau đi chéo không mất phí.',
    invariant: 'Một ô chỉ phụ thuộc ô ở hàng trên, cột trước và đường chéo trước. Đi theo hàng từ trái sang phải bảo đảm các phụ thuộc đã được tính.',
    trap: isLcs ? 'Dãy con được phép bỏ ký tự giữa chừng, khác với chuỗi con liên tiếp. Thử ABC và AC: LCS dài 2.' : 'Khoảng cách là số thao tác, không phải số vị trí đang khác. Chèn một ký tự có thể dịch cả đoạn mà chỉ tốn một thao tác.',
    question: isLcs ? 'ABC và AC có LCS dài bao nhiêu?' : 'Biến abc thành abxc cần ít nhất bao nhiêu thao tác?',
    options: ['1', '2', '3'], answer: isLcs ? 1 : 0, feedback: isLcs ? 'Chọn A rồi C, giữ nguyên thứ tự và bỏ B.' : 'Chèn x vào giữa b và c là đủ.' });
}

const knapsack = lesson({
  id: 'knapsack', group: 'dp', title: '0/1 Knapsack', subtitle: 'Mỗi món chỉ lấy một lần', kind: 'grid',
  summary: 'So sánh lấy hoặc bỏ từng món để tối đa giá trị trong giới hạn trọng lượng.', tags: ['Quy hoạch động', '0/1', 'O(n·W)'],
  inputs: [input('weights', 'Trọng lượng từng món', '2,3,4,5', 'Tối đa 8 số nguyên dương.'), input('values', 'Giá trị tương ứng', '3,4,5,8'), numeric('capacity', 'Sức chứa', 8, 0, 24)],
  presets: [{ label: 'Bốn món', values: { weights: '2,3,4,5', values: '3,4,5,8', capacity: '8' } }, { label: 'Không món nào vừa', values: { weights: '3,5', values: '8,12', capacity: '2' } }, { label: 'Không được lấy lặp', values: { weights: '2', values: '5', capacity: '6' } }],
  code: `function knapsack(weights: number[], values: number[], capacity: number) {
  const dp = Array.from({ length: weights.length + 1 }, () => Array(capacity + 1).fill(0));
  for (let i = 1; i <= weights.length; i++) {
    for (let c = 0; c <= capacity; c++) {
      dp[i][c] = dp[i - 1][c];
      if (weights[i - 1] <= c)
        dp[i][c] = Math.max(dp[i][c], values[i - 1] + dp[i - 1][c - weights[i - 1]]);
    }
  }
  return dp[weights.length][capacity];
}`,
  build(v) {
    const weights = positive(v.weights, 8), values = numbers(v.values, 8), capacity = integer(v.capacity, 0, 24, 'Sức chứa'), t = trace();
    if (weights.length !== values.length || values.some(n => n < 0)) throw new Error('Số trọng lượng phải bằng số giá trị; giá trị không âm.');
    const dp = Array.from({ length: weights.length + 1 }, () => Array(capacity + 1).fill(0));
    const matrix = () => [['Món / W', ...Array.from({ length: capacity + 1 }, (_, i) => i)], ...dp.map((row, i) => [i, ...row])];
    t.add('Chưa xét món nào', 'Với 0 món, mọi sức chứa đều đạt giá trị 0.', 2, { matrix: matrix() });
    for (let i = 1; i <= weights.length; i++) for (let c = 0; c <= capacity; c++) {
      const w = weights[i - 1], value = values[i - 1], take = w <= c ? value + dp[i - 1][c - w] : -1;
      dp[i][c] = Math.max(dp[i - 1][c], take);
      t.add(`Món ${i}, sức chứa ${c}`, w > c ? `Món nặng ${w}, chưa vừa: giữ kết quả hàng trước.` : `Bỏ được ${dp[i - 1][c]}, lấy được ${take}: chọn ${dp[i][c]}. Phần còn lại lấy từ hàng trước.`, w > c ? 5 : 7, { matrix: matrix(), cells: [[i + 1, c + 1]], stats: { 'Trọng lượng món': w, 'Giá trị món': value } });
    }
    const result = dp[weights.length][capacity]; t.add(`Giá trị tối đa: ${result}`, 'Dùng hàng trước trong nhánh lấy bảo đảm một món không xuất hiện nhiều lần.', 10, { matrix: matrix(), result }); return t.frames;
  },
  idea: 'Chia lời giải theo quyết định với món i: bỏ nó, hoặc lấy nó rồi giải phần sức chứa còn lại bằng các món trước. Chọn nhánh có giá trị lớn hơn.',
  invariant: 'dp[i][c] chỉ dùng i món đầu tiên, mỗi món tối đa một lần, tổng trọng lượng không quá c.',
  trap: 'Thử một món nặng 2, giá trị 5 và sức chứa 6: đáp án vẫn là 5. Dùng nhầm cùng hàng theo chiều tăng sẽ biến bài 0/1 thành lấy món không giới hạn.',
  question: 'Khi lấy món i trong bảng hai chiều, phải đọc phần còn lại ở đâu?', options: ['Cùng hàng i', 'Hàng i − 1', 'Hàng cuối'], answer: 1, feedback: 'Hàng trước loại món i khỏi các lựa chọn còn lại, nên không thể lấy nó lần thứ hai.'
});

const intervalScheduling = lesson({
  id: 'interval-scheduling', group: 'greedy', title: 'Interval Scheduling', subtitle: 'Kết thúc sớm để chừa chỗ', kind: 'table',
  summary: 'Chọn nhiều cuộc hẹn không chồng nhau bằng thứ tự kết thúc tăng dần.', tags: ['Greedy', 'O(n log n)', 'Khoảng thời gian'],
  inputs: [input('intervals', 'Các khoảng bắt đầu–kết thúc', '0-3,1-2,3-5,2-4,5-7', 'Tối đa 12 khoảng; thời điểm nguyên 0–99, bắt đầu < kết thúc.')],
  presets: [{ label: 'Lịch đan xen', values: { intervals: '0-3,1-2,3-5,2-4,5-7' } }, { label: 'Hẹn dài che hết', values: { intervals: '0-10,1-2,2-3,3-4' } }, { label: 'Sát biên vẫn hợp lệ', values: { intervals: '0-2,2-4,4-6' } }],
  code: `function schedule(intervals: [number, number][]) {
  intervals.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  let end = -Infinity;
  const selected: [number, number][] = [];
  for (const interval of intervals) {
    if (interval[0] < end) continue;
    selected.push(interval);
    end = interval[1];
  }
  return selected;
}`,
  build(v) {
    const tokens = v.intervals.split(/[,;]+/).map(s => s.trim()).filter(Boolean);
    if (!tokens.length || tokens.length > 12) throw new Error('Nhập từ 1 đến 12 khoảng dạng 1-3, 3-5.');
    const intervals = tokens.map(s => { const m = /^(\d{1,2})\s*-\s*(\d{1,2})$/.exec(s); if (!m || +m[1] >= +m[2]) throw new Error('Mỗi khoảng cần 0 ≤ bắt đầu < kết thúc ≤ 99.'); return [+m[1], +m[2]] as [number, number]; });
    intervals.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    const selected: string[] = [], t = trace(); let end = -Infinity;
    const rows = () => [{ label: 'Theo giờ kết thúc', values: intervals.map(([a, b]) => `[${a}, ${b})`) }, { label: 'Đã chọn', values: selected }];
    t.add('Sắp theo giờ kết thúc', 'Khoảng kết thúc sớm nhất để lại nhiều chỗ nhất cho phần lịch còn lại. Dùng khoảng nửa mở [start,end).', 2, { rows: rows() });
    for (const [a, b] of intervals) {
      if (a < end) { t.add(`Bỏ [${a}, ${b})`, `Bắt đầu ${a} sớm hơn lúc rảnh ${end}; hai cuộc hẹn chồng nhau.`, 6, { rows: rows(), stats: { 'Rảnh từ': end } }); continue; }
      selected.push(`[${a},${b})`); end = b;
      t.add(`Nhận [${a}, ${b})`, 'Cuộc hẹn này vừa lịch. Cập nhật mốc rảnh sang giờ kết thúc mới.', 8, { rows: rows(), stats: { 'Rảnh từ': end, 'Số cuộc hẹn': selected.length } });
    }
    t.add(`Chọn được ${selected.length} cuộc hẹn`, 'Kết quả tối đa về số lượng, khi mỗi cuộc hẹn có giá trị ngang nhau.', 10, { rows: rows(), result: selected }); return t.frames;
  },
  idea: 'Có thể thay cuộc hẹn đầu của một lịch tối ưu bằng cuộc hẹn kết thúc sớm nhất mà không làm mất chỗ của các hẹn sau. Lặp lại lập luận trên phần lịch còn lại.',
  invariant: 'Các khoảng đã chọn không chồng nhau. end luôn là thời điểm kết thúc của khoảng vừa chọn gần nhất.',
  trap: 'Chọn hẹn bắt đầu sớm nhất có thể lấy ngay [0,10) và bỏ lỡ nhiều hẹn ngắn. Thuật toán này tối ưu số hẹn, không giải bài mỗi hẹn có trọng số lợi nhuận khác nhau.',
  question: 'Nếu các cuộc hẹn có giá trị bằng nhau, nên ưu tiên cuộc nào?', options: ['Bắt đầu sớm nhất', 'Dài nhất', 'Kết thúc sớm nhất'], answer: 2, feedback: 'Kết thúc sớm nhất giữ lại ít nhất nhiều khả năng cho phần còn lại như mọi lựa chọn đầu khác.'
});

interface HuffNode { id: string; weight: number; symbol?: string; left?: HuffNode; right?: HuffNode; }
function huffScene(forest: HuffNode[]): { nodes: TraceNode[]; edges: TraceEdge[] } {
  const nodes: TraceNode[] = [], edges: TraceEdge[] = []; let leaf = 0;
  const leaves = forest.reduce((n, root) => n + count(root), 0);
  function count(node: HuffNode): number { return node.left && node.right ? count(node.left) + count(node.right) : 1; }
  function draw(node: HuffNode, depth: number): number {
    let x: number;
    if (node.left && node.right) {
      const leftX = draw(node.left, depth + 1), rightX = draw(node.right, depth + 1); x = (leftX + rightX) / 2;
      edges.push({ from: node.id, to: node.left.id, label: '0' }, { from: node.id, to: node.right.id, label: '1' });
    } else x = leaves === 1 ? 360 : 35 + leaf++ * (660 / (leaves - 1));
    nodes.push({ id: node.id, label: `${node.symbol ?? 'Σ'}:${node.weight}`, x, y: 35 + depth * 45 }); return x;
  }
  for (const root of forest) draw(root, 0);
  return { nodes, edges };
}
const huffmanCoding = lesson({
  id: 'huffman-coding', group: 'greedy', title: 'Huffman Coding', subtitle: 'Gộp hai tần suất nhỏ nhất', kind: 'graph',
  summary: 'Tạo cây mã tiền tố bằng cách gộp hai nhóm ít xuất hiện nhất ở mỗi bước.', tags: ['Greedy', 'Mã tiền tố', 'Tần suất'],
  inputs: [input('frequencies', 'Tần suất A, B, C…', '5,9,12,13,16,45', 'Tối đa 8 tần suất nguyên dương.')],
  presets: [{ label: 'Sáu ký hiệu', values: { frequencies: '5,9,12,13,16,45' } }, { label: 'Tần suất bằng nhau', values: { frequencies: '3,3,3,3' } }, { label: 'Chỉ một ký hiệu', values: { frequencies: '10' } }],
  code: `function huffman(frequencies: number[]) {
  const queue = frequencies.map((weight, i) => ({ weight, symbol: String.fromCharCode(65 + i) }));
  while (queue.length > 1) {
    queue.sort((a, b) => a.weight - b.weight);
    const left = queue.shift()!, right = queue.shift()!;
    const parent = { weight: left.weight + right.weight, left, right };
    queue.push(parent);
  }
  return queue[0];
}`,
  build(v) {
    const f = positive(v.frequencies, 8), forest: HuffNode[] = f.map((weight, i) => ({ id: `h${i}`, weight, symbol: String.fromCharCode(65 + i) })), t = trace(); let next = f.length;
    t.add('Mỗi ký hiệu là một lá', 'Trọng số bằng số lần xuất hiện. Hàng đợi luôn lấy được hai trọng số nhỏ nhất.', 2, { ...huffScene(forest), values: forest.map(n => n.weight) });
    while (forest.length > 1) {
      forest.sort((a, b) => a.weight - b.weight || a.id.localeCompare(b.id));
      const left = forest.shift()!, right = forest.shift()!;
      t.add(`Lấy ${left.weight} và ${right.weight}`, 'Hai nhóm nhẹ nhất sẽ làm hai nhánh con chung một nút.', 5, { ...huffScene([left, right, ...forest]), values: [left.weight, right.weight], active: [0, 1] });
      const parent = { id: `h${next++}`, weight: left.weight + right.weight, left, right }; forest.push(parent);
      t.add(`Gộp thành ${parent.weight}`, 'Mỗi lần gộp tăng thêm một bit cho mọi ký hiệu trong hai nhóm này.', 7, { ...huffScene(forest), values: forest.map(n => n.weight) });
    }
    const codes: string[] = []; let cost = 0;
    function visit(node: HuffNode, prefix: string) {
      if (node.symbol) { const code = prefix || '0'; codes.push(`${node.symbol} = ${code}`); cost += node.weight * code.length; return; }
      visit(node.left!, prefix + '0'); visit(node.right!, prefix + '1');
    }
    visit(forest[0], '');
    t.add('Đọc mã theo đường từ gốc tới lá', 'Nhánh trái là 0, nhánh phải là 1. Không mã của lá nào là tiền tố của mã lá khác; trường hợp một ký hiệu dùng mã 0.', 9, { ...huffScene(forest), rows: [{ label: 'Mã ký hiệu', values: codes }], stats: { 'Tổng bit theo tần suất': cost }, result: cost }); return t.frames;
  },
  idea: 'Ký hiệu hiếm có thể chịu mã dài, còn ký hiệu phổ biến nên gần gốc. Gộp hai tần suất nhỏ nhất biến chúng thành một bài toán nhỏ hơn.',
  invariant: 'Mỗi cây trong hàng đợi đại diện một nhóm ký hiệu rời nhau; trọng số gốc bằng tổng tần suất các lá. Chỉ lá mang ký hiệu nên mã là mã tiền tố.',
  trap: 'Các tần suất bằng nhau có thể tạo nhiều cây tối ưu khác nhau. Mô phỏng dùng sắp xếp lại hàng đợi để dễ đọc; triển khai min-heap đạt O(k log k).',
  question: 'Trong mã Huffman, ký hiệu thường xuyên xuất hiện có xu hướng nhận mã nào?', options: ['Ngắn hơn', 'Luôn đúng 8 bit', 'Dài hơn'], answer: 0, feedback: 'Mã ngắn cho ký hiệu phổ biến giảm tổng số bit có trọng số theo tần suất.'
});

const jumpGame = lesson({
  id: 'jump-game', group: 'greedy', title: 'Jump Game', subtitle: 'Giữ biên xa nhất với tới', kind: 'array',
  summary: 'Quét mảng một lần để biết có thể tới cuối khi mỗi số là độ nhảy tối đa.', tags: ['Greedy', 'O(n)', 'Biên đạt tới'],
  inputs: [input('values', 'Độ nhảy tối đa mỗi vị trí', '2,3,1,1,4', 'Tối đa 16 số không âm.')],
  presets: [{ label: 'Đi tới cuối', values: { values: '2,3,1,1,4' } }, { label: 'Bị chặn', values: { values: '3,2,1,0,4' } }, { label: 'Đã ở đích', values: { values: '0' } }],
  code: `function canReachEnd(jumps: number[]) {
  let farthest = 0;
  for (let i = 0; i < jumps.length; i++) {
    if (i > farthest) return false;
    farthest = Math.max(farthest, i + jumps[i]);
    if (farthest >= jumps.length - 1) return true;
  }
  return true;
}`,
  build(v) {
    const a = numbers(v.values), t = trace(); if (a.some(n => n < 0)) throw new Error('Độ nhảy phải không âm.'); let farthest = 0;
    t.add('Bắt đầu tại chỉ số 0', 'farthest là vị trí xa nhất có thể chạm tới từ các ô đã xét.', 2, { values: a, pointers: { farthest } });
    for (let i = 0; i < a.length; i++) {
      if (i > farthest) { t.add(`Không tới được ô ${i}`, `Biên chỉ ở ${farthest}. Không được dùng sức nhảy của một ô chưa tới được.`, 4, { values: a, active: [i], pointers: { farthest }, result: 'false' }); return t.frames; }
      farthest = Math.max(farthest, i + a[i]);
      t.add(`Xét ô ${i}: nhảy tối đa ${a[i]}`, `Biên xa nhất trở thành ${farthest}; mọi ô từ 0 đến biên đều tới được.`, 5, { values: a, active: [i], done: Array.from({ length: Math.min(farthest + 1, a.length) }, (_, k) => k), pointers: { farthest: Math.min(farthest, a.length - 1) }, stats: { 'Biên thật': farthest } });
      if (farthest >= a.length - 1) { t.add('Có thể tới cuối', 'Biên đã phủ đích, không cần quét các ô còn lại.', 6, { values: a, done: a.map((_, i) => i), result: 'true' }); return t.frames; }
    }
    t.add('Có thể tới cuối', 'Toàn bộ các vị trí cần thiết đã được kiểm tra.', 8, { values: a, result: 'true' }); return t.frames;
  },
  idea: 'Không cần liệt kê mọi đường nhảy. Hợp các ô có thể đến là một đoạn liên tiếp, nên chỉ giữ đầu phải xa nhất của đoạn.',
  invariant: 'Trước khi xử lý i, farthest là biên từ mọi vị trí đã xét và tới được. Nếu i lớn hơn biên, không có đường nào bắc qua khoảng trống.',
  trap: 'Một số 0 không tự động làm thua: có thể nhảy qua nó. Thử 2,0,1 rồi 1,0,1 để đối chiếu. Bài này chỉ hỏi tới được, không hỏi ít lần nhảy nhất.',
  question: 'Trong [2,0,1], số 0 ở giữa có chặn mọi đường không?', options: ['Có', 'Không, có thể nhảy từ ô 0 tới ô 2', 'Phải đi lùi để vượt qua'], answer: 1, feedback: 'Độ nhảy tối đa 2 cho phép bỏ qua ô giữa.'
});

const fractionalKnapsack = lesson({
  id: 'fractional-knapsack', group: 'greedy', title: 'Fractional Knapsack', subtitle: 'Lấy theo giá trị mỗi đơn vị', kind: 'table',
  summary: 'Sắp theo tỷ lệ giá trị/trọng lượng và chia nhỏ món cuối khi sức chứa còn ít.', tags: ['Greedy', 'Chia nhỏ', 'O(n log n)'],
  inputs: [input('weights', 'Trọng lượng', '10,20,30'), input('values', 'Giá trị tương ứng', '60,100,120'), numeric('capacity', 'Sức chứa', 50, 0, 99)],
  presets: [{ label: 'Phải chia món cuối', values: { weights: '10,20,30', values: '60,100,120', capacity: '50' } }, { label: 'Chỉ lấy một phần', values: { weights: '10', values: '60', capacity: '3' } }, { label: 'Đủ chỗ lấy hết', values: { weights: '2,3', values: '5,9', capacity: '10' } }],
  code: `function fractional(weights: number[], values: number[], capacity: number) {
  const items = weights.map((weight, i) => ({ weight, value: values[i], ratio: values[i] / weight }));
  items.sort((a, b) => b.ratio - a.ratio);
  let total = 0;
  for (const item of items) {
    const amount = Math.min(capacity, item.weight);
    total += amount * item.ratio;
    capacity -= amount;
    if (capacity === 0) break;
  }
  return total;
}`,
  build(v) {
    const weights = positive(v.weights, 10), values = numbers(v.values, 10), capacity = integer(v.capacity, 0, 99, 'Sức chứa'), t = trace();
    if (weights.length !== values.length || values.some(n => n < 0)) throw new Error('Trọng lượng và giá trị cần cùng số phần tử; giá trị không âm.');
    const items = weights.map((w, i) => ({ id: i, w, value: values[i], ratio: values[i] / w })).sort((a, b) => b.ratio - a.ratio || a.id - b.id);
    let left = capacity, total = 0; const picked: string[] = [];
    const rows = () => [{ label: 'Món', values: items.map(i => `#${i.id + 1}`) }, { label: 'Giá trị / trọng lượng', values: items.map(i => Number(i.ratio.toFixed(3))) }, { label: 'Đã lấy', values: picked }];
    t.add('Xếp theo giá trị trên một đơn vị', 'Được phép lấy một phần tùy ý của mỗi món, nên mỗi đơn vị sức chứa nên dành cho tỷ lệ cao nhất.', 3, { rows: rows(), stats: { 'Sức chứa còn': left } });
    for (const item of items) {
      if (!left) break;
      const amount = Math.min(left, item.w); total += amount * item.ratio; left -= amount; picked.push(`#${item.id + 1}: ${amount}/${item.w}`);
      t.add(`Lấy ${amount}/${item.w} món ${item.id + 1}`, `Nhận thêm ${Number((amount * item.ratio).toFixed(4))} giá trị. ${amount < item.w ? 'Món này được chia nhỏ.' : 'Đã lấy toàn bộ món.'}`, 8, { rows: rows(), stats: { 'Sức chứa còn': left, 'Tổng giá trị': Number(total.toFixed(4)) } });
    }
    t.add(`Giá trị tối đa: ${Number(total.toFixed(4))}`, 'Tỷ lệ sắp giảm dần bảo đảm không có phần đã lấy nào đáng đổi lấy phần tỷ lệ thấp hơn.', 11, { rows: rows(), result: Number(total.toFixed(6)), stats: { 'Sức chứa chưa dùng': left } }); return t.frames;
  },
  idea: 'Nếu một đơn vị sức chứa đang dành cho tỷ lệ thấp trong khi còn món tỷ lệ cao, đổi chúng sẽ tăng giá trị. Sắp tỷ lệ giảm dần loại bỏ khả năng cải thiện đó.',
  invariant: 'Phần đã lấy luôn dùng các tỷ lệ cao nhất trong phần hàng còn lại. Sức chứa được giảm theo đúng trọng lượng thực lấy.',
  trap: 'Greedy theo tỷ lệ chỉ tối ưu khi được chia món. Cùng dữ liệu nhưng cấm chia trở thành 0/1 knapsack và cần lập luận khác.',
  question: 'Điều kiện nào giúp cách lấy theo tỷ lệ tối ưu?', options: ['Mọi giá trị phải bằng nhau', 'Được lấy một phần của món', 'Mỗi món phải được lấy nguyên'], answer: 1, feedback: 'Khả năng chia nhỏ cho phép trao đổi từng đơn vị sức chứa theo tỷ lệ giá trị.'
});

interface WeightedEdge { a: number; b: number; w: number; }
const vertex = (i: number) => String.fromCharCode(65 + i);
function graphInput(v: Inputs, negative = false): { n: number; edges: WeightedEdge[]; start: number } {
  const n = integer(v.n, 2, 8, 'Số đỉnh'), chunks = v.edges.split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
  if (!chunks.length || chunks.length > 20) throw new Error('Nhập từ 1 đến 20 cạnh, ví dụ A-B:4, B-C:2.');
  const edges = chunks.map(s => {
    const match = /^([A-H])\s*[-→>]\s*([A-H])(?:\s*:\s*(-?\d{1,2}))?$/i.exec(s);
    if (!match) throw new Error('Cạnh cần dạng A-B:4; tên đỉnh từ A đến H.');
    const a = match[1].toUpperCase().charCodeAt(0) - 65, b = match[2].toUpperCase().charCodeAt(0) - 65, w = match[3] === undefined ? 1 : Number(match[3]);
    if (a >= n || b >= n) throw new Error(`Với ${n} đỉnh, chỉ dùng tên A đến ${vertex(n - 1)}.`);
    if (!negative && w < 0) throw new Error('Thuật toán này cần trọng số không âm. Dùng Bellman–Ford cho cạnh âm.');
    return { a, b, w };
  });
  const start = (v.start ?? 'A').trim().toUpperCase().charCodeAt(0) - 65;
  if (!/^[A-H]$/i.test((v.start ?? 'A').trim()) || start >= n) throw new Error('Đỉnh bắt đầu phải có trong đồ thị.');
  return { n, edges, start };
}
function graphScene(n: number, edges: WeightedEdge[], active: number[] = [], done: number[] = [], distances?: number[], activeEdge = -1, directed = true) {
  const nodes: TraceNode[] = Array.from({ length: n }, (_, i) => ({ id: vertex(i), label: `${vertex(i)}${distances ? `:${Number.isFinite(distances[i]) ? distances[i] : '∞'}` : ''}`,
    x: 360 + Math.cos(i * 2 * Math.PI / n - Math.PI / 2) * 240, y: 200 + Math.sin(i * 2 * Math.PI / n - Math.PI / 2) * 145,
    tone: active.includes(i) ? 'active' : done.includes(i) ? 'done' : undefined }));
  return { nodes, edges: edges.map((e, i) => ({ from: vertex(e.a), to: vertex(e.b), label: String(e.w), active: i === activeEdge, directed })) };
}
const weightedInputs = [numeric('n', 'Số đỉnh A, B, C…', 5, 2, 8), input('edges', 'Cạnh có hướng và trọng số', 'A-B:4,A-C:2,C-B:1,B-D:5,C-D:8,D-E:2', 'Cạnh A-B:4 đi từ A tới B, trọng số 4. Tối đa 20 cạnh.'), input('start', 'Đỉnh bắt đầu', 'A')];
const graphPresets = [
  { label: 'Đường vòng tốt hơn', values: { n: '5', edges: 'A-B:4,A-C:2,C-B:1,B-D:5,C-D:8,D-E:2', start: 'A' } },
  { label: 'Đỉnh không tới được', values: { n: '4', edges: 'A-B:2,B-C:3', start: 'A' } },
  { label: 'Trọng số bằng 0', values: { n: '3', edges: 'A-B:0,B-C:2,A-C:5', start: 'A' } },
];

const dijkstra = lesson({
  id: 'dijkstra', group: 'graph', title: 'Dijkstra', subtitle: 'Chốt đỉnh gần nhất chưa xét', kind: 'graph',
  summary: 'Tìm đường ngắn nhất từ một nguồn trên đồ thị có hướng, trọng số không âm.', tags: ['Đường đi ngắn', 'Không âm', 'Relaxation'],
  inputs: weightedInputs, presets: graphPresets,
  code: `function dijkstra(n: number, edges: Edge[], source: number) {
  const dist = Array(n).fill(Infinity), done = Array(n).fill(false);
  dist[source] = 0;
  for (let round = 0; round < n; round++) {
    const u = dist.reduce((best, d, i) => !done[i] && (best < 0 || d < dist[best]) ? i : best, -1);
    if (u < 0 || !Number.isFinite(dist[u])) break;
    done[u] = true;
    for (const { a, b, w } of edges) {
      if (a === u) dist[b] = Math.min(dist[b], dist[u] + w);
    }
  }
  return dist;
}`,
  build(v) {
    const { n, edges, start } = graphInput(v), dist = Array(n).fill(Infinity) as number[], done = new Set<number>(), t = trace(); dist[start] = 0;
    t.add(`Nguồn ${vertex(start)} có khoảng cách 0`, 'Các đỉnh khác chưa có đường đi đã biết, ký hiệu ∞.', 3, graphScene(n, edges, [start], [], dist));
    for (let round = 0; round < n; round++) {
      let u = -1;
      for (let i = 0; i < n; i++) if (!done.has(i) && (u < 0 || dist[i] < dist[u])) u = i;
      if (u < 0 || !Number.isFinite(dist[u])) { t.add('Phần còn lại không tới được', 'Không còn đỉnh chưa chốt có khoảng cách hữu hạn; dừng.', 6, graphScene(n, edges, [], [...done], dist)); break; }
      done.add(u);
      t.add(`Chốt ${vertex(u)} ở khoảng cách ${dist[u]}`, 'Vì trọng số không âm, đi vòng qua các đỉnh xa hơn không thể làm khoảng cách này nhỏ đi.', 7, { ...graphScene(n, edges, [u], [...done], dist), stats: { 'Đã chốt': done.size } });
      for (const [index, e] of edges.entries()) if (e.a === u) {
        const candidate = dist[u] + e.w, better = candidate < dist[e.b]; if (better) dist[e.b] = candidate;
        t.add(`Nới cạnh ${vertex(e.a)} → ${vertex(e.b)}`, better ? `Tìm được đường tốt hơn: ${dist[u]} + ${e.w} = ${candidate}.` : `Ứng viên ${candidate} không tốt hơn đường đã biết.`, 9, graphScene(n, edges, [e.b], [...done], dist, index));
      }
    }
    const result = dist.map(n => Number.isFinite(n) ? n : '∞');
    t.add('Khoảng cách ngắn nhất từ nguồn', 'Đỉnh ∞ không có đường đi từ nguồn trong đồ thị có hướng đã nhập. Bản này chọn min bằng quét O(V² + E).', 12, { ...graphScene(n, edges, [], [...done], dist), result }); return t.frames;
  },
  idea: 'Luôn lấy đỉnh chưa chốt có khoảng cách tạm nhỏ nhất, sau đó thử đi qua nó để cải thiện các đỉnh kề. Trọng số không âm là điều kiện của bước chốt.',
  invariant: 'Khoảng cách một đỉnh đã chốt là tối ưu. Khoảng cách tạm của đỉnh khác là độ dài một đường đi thực sự từ nguồn, hoặc ∞ nếu chưa có.',
  trap: 'Đồ thị ở đây có hướng: A-B không tự thêm B-A. Bản dễ đọc dùng quét chọn min O(V² + E); dùng priority queue có thể đạt O((V+E) log V).',
  question: 'Vì sao không dùng quy tắc chốt của Dijkstra cho cạnh âm?', options: ['Cạnh âm có thể tạo đường tốt hơn qua đỉnh xét sau', 'Mọi đồ thị có cạnh âm đều có chu trình âm', 'Vì không thể cộng số âm'], answer: 0, feedback: 'Một đỉnh xa hơn có thể đi qua cạnh âm để quay lại cải thiện đỉnh vừa chốt.'
});

const bellmanFord = lesson({
  id: 'bellman-ford', group: 'graph', title: 'Bellman–Ford', subtitle: 'Nới cạnh đến khi ổn định', kind: 'graph',
  summary: 'Tìm đường ngắn nhất có cạnh âm và phát hiện chu trình âm tới được từ nguồn.', tags: ['Cạnh âm', 'O(V·E)', 'Chu trình âm'], difficulty: 'Nâng cao',
  inputs: weightedInputs.map(i => i.key === 'edges' ? { ...i, default: 'A-B:4,A-C:5,B-C:-2,C-D:3,D-E:1', hint: 'Cạnh có hướng; cho phép trọng số âm từ −99 đến 99.' } : i),
  presets: [{ label: 'Cạnh âm hợp lệ', values: { n: '5', edges: 'A-B:4,A-C:5,B-C:-2,C-D:3,D-E:1', start: 'A' } }, { label: 'Chu trình âm tới được', values: { n: '3', edges: 'A-B:1,B-C:-3,C-B:1', start: 'A' } }, { label: 'Chu trình âm bị tách', values: { n: '4', edges: 'A-B:2,C-D:-3,D-C:1', start: 'A' } }],
  code: `function bellmanFord(n: number, edges: Edge[], source: number) {
  const dist = Array(n).fill(Infinity); dist[source] = 0;
  for (let pass = 1; pass < n; pass++) {
    let changed = false;
    for (const { a, b, w } of edges) {
      if (Number.isFinite(dist[a]) && dist[a] + w < dist[b]) {
        dist[b] = dist[a] + w; changed = true;
      }
    }
    if (!changed) break;
  }
  const negativeCycle = edges.some(({ a, b, w }) => Number.isFinite(dist[a]) && dist[a] + w < dist[b]);
  return { dist, negativeCycle };
}`,
  build(v) {
    const { n, edges, start } = graphInput(v, true), dist = Array(n).fill(Infinity) as number[], t = trace(); dist[start] = 0;
    t.add(`Bắt đầu từ ${vertex(start)}`, 'Cạnh âm được phép; ta chưa chốt vĩnh viễn đỉnh nào.', 2, graphScene(n, edges, [start], [], dist));
    for (let pass = 1; pass < n; pass++) {
      let changed = false;
      t.add(`Lượt nới cạnh ${pass}`, 'Một đường đi đơn có tối đa V − 1 cạnh. Mỗi lượt tăng khả năng lan truyền khoảng cách.', 3, { ...graphScene(n, edges, [], [], dist), stats: { Lượt: pass } });
      for (const [index, e] of edges.entries()) {
        const better = Number.isFinite(dist[e.a]) && dist[e.a] + e.w < dist[e.b];
        if (better) { dist[e.b] = dist[e.a] + e.w; changed = true; }
        t.add(`${vertex(e.a)} → ${vertex(e.b)} (${e.w})`, better ? `Cải thiện khoảng cách ${vertex(e.b)} thành ${dist[e.b]}.` : 'Không có cải thiện, hoặc đầu cạnh chưa tới được từ nguồn.', better ? 7 : 6, { ...graphScene(n, edges, [e.a, e.b], [], dist, index), stats: { Lượt: pass } });
      }
      if (!changed) { t.add('Không còn thay đổi', 'Khoảng cách đã ổn định, có thể dừng sớm.', 10, graphScene(n, edges, [], [], dist)); break; }
    }
    const bad = edges.findIndex(e => Number.isFinite(dist[e.a]) && dist[e.a] + e.w < dist[e.b]);
    t.add(bad >= 0 ? 'Phát hiện chu trình âm tới được' : 'Không có chu trình âm tới được', bad >= 0 ? 'Sau V − 1 lượt vẫn còn cạnh cải thiện. Không có khoảng cách ngắn nhất hữu hạn cho các đỉnh bị chu trình tác động.' : 'Cạnh ở thành phần không tới được không chứng minh chu trình âm liên quan tới nguồn.', 12, { ...graphScene(n, edges, [], [], dist, bad), result: bad >= 0 ? 'Chu trình âm' : dist.map(n => Number.isFinite(n) ? n : '∞') }); return t.frames;
  },
  idea: 'Thay vì chốt đỉnh, Bellman–Ford liên tục nới mọi cạnh. Nếu không có chu trình âm tác động, một đường đi ngắn nhất có thể lấy dạng đường đơn dài tối đa V − 1 cạnh.',
  invariant: 'Mỗi khoảng cách hữu hạn là độ dài một đường đi từ nguồn. Sau đủ lượt, mọi đường đi đơn đã có cơ hội cải thiện kết quả.',
  trap: 'Chu trình âm chỉ đáng báo cho truy vấn nguồn nếu đi tới được nó. Thử chu trình âm C-D-C khi nguồn A chỉ nối tới B: thuật toán không báo nhầm.',
  question: 'Sau V − 1 lượt vẫn còn cạnh nới được từ một đỉnh hữu hạn, điều gì được chứng minh?', options: ['Có cạnh trọng số 0', 'Có chu trình âm tới được từ nguồn', 'Đồ thị không liên thông'], answer: 1, feedback: 'Một cải thiện vượt giới hạn đường đơn đòi lặp đỉnh; nếu còn giảm tổng chi phí thì chu trình tương ứng có trọng số âm.'
});

const mst = lesson({
  id: 'minimum-spanning-tree', group: 'graph', title: 'Minimum Spanning Tree', subtitle: 'Kruskal và tập hợp rời nhau', kind: 'graph',
  summary: 'Lấy cạnh nhẹ nhất không tạo chu trình để nối các thành phần của đồ thị vô hướng.', tags: ['Kruskal', 'Union-Find', 'O(E log E)'],
  inputs: [numeric('n', 'Số đỉnh A, B, C…', 5, 2, 8), input('edges', 'Các cạnh vô hướng', 'A-B:4,A-C:2,B-C:1,B-D:5,C-D:8,D-E:2', 'A-B:4 là cạnh hai chiều. Cho phép trọng số âm.')],
  presets: [{ label: 'Đồ thị liên thông', values: { n: '5', edges: 'A-B:4,A-C:2,B-C:1,B-D:5,C-D:8,D-E:2' } }, { label: 'Hai thành phần', values: { n: '4', edges: 'A-B:2,C-D:3' } }, { label: 'Cạnh âm', values: { n: '3', edges: 'A-B:-2,B-C:3,A-C:5' } }],
  code: `function kruskal(n: number, edges: Edge[]) {
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => parent[x] === x ? x : parent[x] = find(parent[x]);
  edges.sort((x, y) => x.w - y.w);
  const selected: Edge[] = [];
  for (const edge of edges) {
    const a = find(edge.a), b = find(edge.b);
    if (a === b) continue;
    parent[a] = b;
    selected.push(edge);
  }
  return selected;
}`,
  build(v) {
    const { n, edges } = graphInput(v, true), sorted = edges.map((e, index) => ({ ...e, index })).sort((a, b) => a.w - b.w || a.index - b.index), parent = Array.from({ length: n }, (_, i) => i), selected: number[] = [], t = trace(); let cost = 0;
    const find = (x: number): number => parent[x] === x ? x : parent[x] = find(parent[x]);
    const scene = (activeEdge = -1) => ({ ...graphScene(n, edges, [], [], undefined, activeEdge, false), rows: [{ label: 'Cạnh đã nhận', values: selected.map(i => `${vertex(edges[i].a)}—${vertex(edges[i].b)}:${edges[i].w}`) }], stats: { 'Tổng trọng số': cost, 'Số cạnh nhận': selected.length } });
    t.add('Sắp cạnh nhẹ trước', 'Ban đầu mỗi đỉnh là một thành phần riêng. Đồ thị này được hiểu là vô hướng.', 4, scene());
    for (const edge of sorted) {
      const a = find(edge.a), b = find(edge.b);
      if (a === b) { t.add(`Bỏ ${vertex(edge.a)}—${vertex(edge.b)}`, 'Hai đầu đã nối được với nhau; nhận cạnh này sẽ tạo chu trình.', 8, scene(edge.index)); continue; }
      parent[a] = b; selected.push(edge.index); cost += edge.w;
      t.add(`Nhận cạnh trọng số ${edge.w}`, `Nối hai thành phần qua ${vertex(edge.a)}—${vertex(edge.b)}.`, 10, scene(edge.index));
    }
    const connected = selected.length === n - 1;
    t.add(connected ? `Cây khung nhỏ nhất: ${cost}` : `Rừng khung nhỏ nhất: ${cost}`, connected ? 'Đã nối toàn bộ đỉnh bằng V − 1 cạnh và không có chu trình.' : 'Đồ thị không liên thông: không tồn tại một cây phủ tất cả đỉnh. Kết quả là rừng tối ưu cho từng thành phần.', 12, { ...scene(), result: cost }); return t.frames;
  },
  idea: 'Xét cạnh từ nhẹ tới nặng. Nếu nó nối hai thành phần khác nhau, đó là lựa chọn an toàn để mở rộng một rừng khung tối ưu.',
  invariant: 'Tập cạnh đã nhận luôn không có chu trình. Union-Find biểu diễn đúng các thành phần đang được nối bởi tập cạnh đó.',
  trap: 'Cây khung nhỏ nhất tối ưu tổng trọng số của mạng nối, khác với đường ngắn nhất từ một nguồn. Đồ thị không liên thông chỉ có rừng khung.',
  question: 'Kruskal bỏ một cạnh khi nào?', options: ['Khi hai đầu đã thuộc cùng thành phần', 'Khi trọng số của nó âm', 'Khi không nối trực tiếp với nguồn A'], answer: 0, feedback: 'Nối hai đỉnh đã có đường đi trong rừng sẽ tạo chu trình.'
});

const topo = lesson({
  id: 'topological-sort', group: 'graph', title: 'Topological Sort', subtitle: 'Làm sau khi đủ phụ thuộc', kind: 'graph',
  summary: 'Dùng bậc vào và hàng đợi để sắp công việc trên DAG, đồng thời nhận biết chu trình.', tags: ['DAG', 'Kahn', 'O(V + E)'],
  inputs: [numeric('n', 'Số công việc A, B, C…', 6, 2, 8), input('edges', 'Quan hệ phải làm trước', 'A-C,B-C,B-D,C-E,D-F,E-F', 'A-C nghĩa là A phải xong trước C. Tối đa 20 quan hệ.')],
  presets: [{ label: 'Lịch phụ thuộc', values: { n: '6', edges: 'A-C,B-C,B-D,C-E,D-F,E-F' } }, { label: 'Có chu trình', values: { n: '3', edges: 'A-B,B-C,C-A' } }, { label: 'Công việc độc lập', values: { n: '4', edges: 'A-C' } }],
  code: `function topological(n: number, edges: Edge[]) {
  const indegree = Array(n).fill(0), adjacent = Array.from({ length: n }, () => [] as number[]);
  for (const { a, b } of edges) { indegree[b]++; adjacent[a].push(b); }
  const queue = indegree.flatMap((d, i) => d === 0 ? [i] : []), order: number[] = [];
  for (let head = 0; head < queue.length; head++) {
    const u = queue[head]; order.push(u);
    for (const next of adjacent[u]) {
      if (--indegree[next] === 0) queue.push(next);
    }
  }
  return order.length === n ? order : null;
}`,
  build(v) {
    const { n, edges } = graphInput(v), indegree = Array(n).fill(0) as number[], adjacent = Array.from({ length: n }, () => [] as number[]), t = trace();
    for (const e of edges) { indegree[e.b]++; adjacent[e.a].push(e.b); }
    const queue = indegree.flatMap((d, i) => d === 0 ? [i] : []), order: number[] = [];
    const scene = (active: number[] = []) => ({ ...graphScene(n, edges, active, order), rows: [{ label: 'Bậc vào', values: indegree.map((d, i) => `${vertex(i)}:${d}`) }, { label: 'Hàng đợi sẵn sàng', values: queue.filter(i => !order.includes(i)).map(vertex) }, { label: 'Thứ tự', values: order.map(vertex) }] });
    t.add('Đếm phụ thuộc chưa hoàn tất', 'Bậc vào 0 nghĩa là công việc không chờ công việc nào trong phần đồ thị còn lại.', 4, scene());
    for (let head = 0; head < queue.length; head++) {
      const u = queue[head]; order.push(u); t.add(`Hoàn tất ${vertex(u)}`, 'Lấy một công việc đã sẵn sàng ra khỏi hàng đợi.', 6, scene([u]));
      for (const next of adjacent[u]) {
        indegree[next]--;
        if (indegree[next] === 0) queue.push(next);
        t.add(`Gỡ phụ thuộc ${vertex(u)} → ${vertex(next)}`, indegree[next] === 0 ? `${vertex(next)} đã hết phụ thuộc, đưa vào hàng đợi.` : `${vertex(next)} còn chờ ${indegree[next]} phụ thuộc khác.`, 8, scene([next]));
      }
    }
    const valid = order.length === n;
    t.add(valid ? 'Đã sắp đủ mọi công việc' : 'Phát hiện phụ thuộc vòng', valid ? 'Với mọi cạnh u → v, u đứng trước v trong kết quả.' : 'Hàng đợi hết nhưng còn đỉnh chưa xử lý: các phụ thuộc còn lại chứa chu trình.', 11, { ...scene(), result: valid ? order.map(vertex) : 'Có chu trình' }); return t.frames;
  },
  idea: 'Mỗi công việc chỉ được đưa vào hàng đợi khi mọi điều kiện tiên quyết đã được gỡ. Đây là thuật toán Kahn cho đồ thị có hướng không chu trình.',
  invariant: 'Bậc vào đếm các cạnh từ những đỉnh chưa xử lý. Một đỉnh được xuất kết quả đúng lúc số phụ thuộc còn lại bằng 0.',
  trap: 'DAG có thể có nhiều thứ tự topo đúng. Nếu xử lý được ít hơn V đỉnh, đừng trả phần thứ tự đó như lời giải hoàn chỉnh.',
  question: 'Hàng đợi rỗng nhưng còn công việc chưa xử lý có nghĩa là gì?', options: ['Các công việc còn lại đều độc lập', 'Đồ thị còn một chu trình phụ thuộc', 'Chỉ cần sắp tên theo bảng chữ cái'], answer: 1, feedback: 'Trong đồ thị hữu hạn không chu trình luôn có đỉnh bậc vào 0; không còn đỉnh như vậy chứng tỏ có vòng.'
});

const bits = (value: number) => (value & 255).toString(2).padStart(8, '0').split('');
const bitwise = lesson({
  id: 'bitwise-basics', group: 'bit-manipulation', title: 'Bitwise Basics', subtitle: 'Tám bit, từng phép toán', kind: 'table',
  summary: 'Đọc AND, OR, XOR, NOT và dịch bit với một mô hình số nguyên không dấu 8 bit.', tags: ['AND / OR / XOR', 'Bit', '8 bit'], difficulty: 'Cơ bản',
  inputs: [numeric('a', 'Số A', 45, 0, 255), numeric('b', 'Số B', 27, 0, 255), { key: 'operation', label: 'Phép toán', default: 'and', type: 'select', options: [{ value: 'and', label: 'AND (&)' }, { value: 'or', label: 'OR (|)' }, { value: 'xor', label: 'XOR (^)' }, { value: 'not', label: 'NOT (~A), giữ 8 bit' }, { value: 'left', label: 'Dịch trái A' }, { value: 'right', label: 'Dịch phải A' }] }, numeric('shift', 'Số bit dịch', 1, 0, 7)],
  presets: [{ label: 'Hai mẫu xen nhau', values: { a: '45', b: '27', operation: 'and', shift: '1' } }, { label: 'XOR chính nó', values: { a: '45', b: '45', operation: 'xor' } }, { label: 'Tràn khỏi 8 bit', values: { a: '200', operation: 'left', shift: '1' } }],
  code: `function apply8(a: number, b: number, operation: string, shift: number) {
  switch (operation) {
    case 'and': return a & b;
    case 'or': return a | b;
    case 'xor': return a ^ b;
    case 'not': return (~a) & 255;
    case 'left': return (a << shift) & 255;
    case 'right': return a >>> shift;
    default: throw new Error('Unknown operation');
  }
}`,
  build(v) {
    const a = integer(v.a, 0, 255, 'A'), b = integer(v.b, 0, 255, 'B'), shift = integer(v.shift, 0, 7, 'Số bit dịch'), operation = v.operation, t = trace();
    const operations: Record<string, { value: number; line: number; name: string }> = { and: { value: a & b, line: 3, name: 'AND' }, or: { value: a | b, line: 4, name: 'OR' }, xor: { value: a ^ b, line: 5, name: 'XOR' }, not: { value: ~a & 255, line: 6, name: 'NOT' }, left: { value: a << shift & 255, line: 7, name: `Dịch trái ${shift}` }, right: { value: a >>> shift, line: 8, name: `Dịch phải ${shift}` } };
    if (!operations[operation]) throw new Error('Chọn một phép toán bit hợp lệ.');
    const selected = operations[operation], out: Cell[] = Array(8).fill('·'), resultBits = bits(selected.value);
    const rows = () => [{ label: `A = ${a}`, values: bits(a) }, { label: `B = ${b}`, values: bits(b) }, { label: 'Kết quả', values: out }];
    t.add('Biểu diễn 8 bit', 'Cột trái là bit 7, cột phải là bit 0. Mọi kết quả được hiểu là số không dấu 0–255.', 1, { rows: rows() });
    for (let i = 7; i >= 0; i--) {
      out[i] = resultBits[i];
      const rule = operation === 'and' ? 'Chỉ bằng 1 nếu cả hai bit bằng 1.' : operation === 'or' ? 'Bằng 1 nếu ít nhất một bit bằng 1.' : operation === 'xor' ? 'Bằng 1 nếu hai bit khác nhau.' : operation === 'not' ? 'Đảo 0 thành 1 và 1 thành 0, rồi giữ lại đúng 8 bit.' : 'Dịch vị trí các bit; các vị trí trống được điền 0. Bit vượt biên 8 bit bị bỏ.';
      t.add(`${selected.name}: bit ${7 - i} = ${resultBits[i]}`, rule, selected.line, { rows: rows().map(row => ({ ...row, active: [i] })) });
    }
    t.add(`Kết quả thập phân: ${selected.value}`, 'Ghép các bit theo trọng số 128,64,32,16,8,4,2,1.', selected.line, { rows: rows(), result: selected.value }); return t.frames;
  },
  idea: 'Một số nguyên là tổng các lũy thừa của 2 có bit bằng 1. Phép toán bit xử lý từng cột theo quy tắc logic.',
  invariant: 'Mô phỏng cố định độ rộng 8 bit không dấu. Phép NOT và dịch trái luôn có mặt nạ 255 để cắt phần nằm ngoài độ rộng này.',
  trap: 'Trong JavaScript, toán tử bit thông thường dùng số nguyên 32 bit có dấu. Kết quả 8 bit trong bài này đến từ mặt nạ rõ ràng, không phải hành vi mặc định của mọi ngôn ngữ.',
  question: 'Với mọi số nguyên A, A XOR A bằng bao nhiêu?', options: ['A', '0', '255'], answer: 1, feedback: 'Mỗi cặp bit giống nhau cho XOR bằng 0, nên toàn bộ kết quả là 0.'
});

const bitTricks = lesson({
  id: 'bit-tricks', group: 'bit-manipulation', title: 'Bit Tricks', subtitle: 'Mặt nạ và bit 1 thấp nhất', kind: 'table',
  summary: 'Đặt, xóa, kiểm tra bit; đếm bit 1 bằng n & (n − 1) và kiểm tra lũy thừa của hai.', tags: ['Mặt nạ', 'Popcount', 'Power of two'],
  inputs: [numeric('n', 'Số không dấu 8 bit', 44, 0, 255), numeric('index', 'Chỉ số bit từ phải', 2, 0, 7), { key: 'operation', label: 'Thao tác', default: 'count', type: 'select', options: [{ value: 'count', label: 'Đếm bit 1' }, { value: 'set', label: 'Đặt bit' }, { value: 'clear', label: 'Xóa bit' }, { value: 'test', label: 'Kiểm tra bit' }, { value: 'power', label: 'Là lũy thừa của 2?' }] }],
  presets: [{ label: 'Đếm 3 bit 1', values: { n: '44', index: '2', operation: 'count' } }, { label: 'Số 0', values: { n: '0', operation: 'power' } }, { label: 'Một bit duy nhất', values: { n: '128', operation: 'power' } }],
  code: `function bitTool(n: number, index: number, operation: string) {
  const mask = 1 << index;
  if (operation === 'set') return n | mask;
  if (operation === 'clear') return n & ~mask;
  if (operation === 'test') return (n & mask) !== 0;
  if (operation === 'power') return n > 0 && (n & (n - 1)) === 0;
  let count = 0;
  while (n !== 0) {
    n &= n - 1;
    count++;
  }
  return count;
}`,
  build(v) {
    const n = integer(v.n, 0, 255, 'N'), index = integer(v.index, 0, 7, 'Chỉ số bit'), op = v.operation, mask = 1 << index, t = trace(); let value = n;
    t.add('Đọc số và tạo mặt nạ', `1 << ${index} = ${mask}, chỉ bit ${index} được bật trong mặt nạ.`, 2, { rows: [{ label: `n = ${n}`, values: bits(n) }, { label: 'Mặt nạ', values: bits(mask) }] });
    let result: Cell;
    if (op === 'count') {
      let count = 0;
      while (value) {
        const before = value, minus = value - 1; value &= minus; count++;
        t.add(`Xóa bit 1 thấp nhất, đếm = ${count}`, `${before} & ${minus} = ${value}. Mỗi vòng bỏ đúng một bit 1.`, 9, { rows: [{ label: 'n trước', values: bits(before) }, { label: 'n − 1', values: bits(minus) }, { label: 'n sau', values: bits(value) }], stats: { 'Đã đếm': count } });
      }
      result = count; t.add(`Có ${count} bit 1`, 'Số vòng lặp bằng số bit 1, không phải giá trị n.', 12, { values: bits(n), result });
    } else {
      const outcomes: Record<string, { value: Cell; line: number; explanation: string }> = {
        set: { value: n | mask, line: 3, explanation: 'OR với mặt nạ bật bit được chọn; các bit khác được giữ.' },
        clear: { value: n & ~mask, line: 4, explanation: 'AND với mặt nạ đảo tắt bit được chọn, giữ các bit còn lại.' },
        test: { value: String((n & mask) !== 0), line: 5, explanation: 'AND khác 0 nếu bit được chọn đang bật.' },
        power: { value: String(n > 0 && (n & n - 1) === 0), line: 6, explanation: 'Lũy thừa của 2 dương có đúng một bit 1. Cần loại n = 0 trước.' },
      };
      const o = outcomes[op]; if (!o) throw new Error('Chọn thao tác bit hợp lệ.'); result = o.value;
      t.add(`Kết quả: ${result}`, o.explanation, o.line, { rows: [{ label: 'n', values: bits(n) }, { label: op === 'power' ? 'n & (n − 1)' : 'Kết quả bit', values: bits(typeof result === 'number' ? result : op === 'power' ? n & n - 1 : n & mask) }], result });
    }
    return t.frames;
  },
  idea: 'n − 1 đảo bit 1 thấp nhất thành 0 và các bit 0 phía sau thành 1. AND nó với n vì thế xóa đúng bit 1 thấp nhất.',
  invariant: 'Sau k vòng đếm, đã xóa đúng k bit 1 của số gốc; mọi bit 1 còn lại giữ nguyên vị trí.',
  trap: '0 & (0 − 1) cũng bằng 0, nhưng 0 không phải lũy thừa của hai dương. Kiểm tra n > 0 là một phần của công thức, không được bỏ.',
  question: 'Vì sao cần điều kiện n > 0 khi kiểm tra lũy thừa của 2?', options: ['Để loại 0 vốn cũng thỏa n & (n − 1) = 0', 'Để chuyển số sang thập phân', 'Để công thức nhanh hơn đúng hai lần'], answer: 0, feedback: 'Điều kiện một bit 1 chỉ có ý nghĩa sau khi loại trường hợp không có bit 1 nào.'
});

const twoSum = lesson({
  id: 'two-sum', group: 'classic-problems', title: 'Two Sum', subtitle: 'Tìm phần bù trong một lượt', kind: 'table',
  summary: 'Lưu số đã gặp cùng chỉ số để tìm hai phần tử khác nhau có tổng bằng mục tiêu.', tags: ['Hash map', 'O(n) trung bình', 'Phần bù'],
  inputs: [input('values', 'Dãy số', '7,2,11,15,4'), numeric('target', 'Tổng mục tiêu', 9, -999, 999)],
  presets: [{ label: 'Cặp đơn giản', values: { values: '7,2,11,15,4', target: '9' } }, { label: 'Hai số bằng nhau', values: { values: '3,3', target: '6' } }, { label: 'Không có đáp án', values: { values: '1,2,4', target: '8' } }],
  code: `function twoSum(values: number[], target: number) {
  const seen = new Map<number, number>();
  for (let i = 0; i < values.length; i++) {
    const needed = target - values[i];
    if (seen.has(needed)) return [seen.get(needed)!, i];
    seen.set(values[i], i);
  }
  return [];
}`,
  build(v) {
    const a = numbers(v.values), target = integer(v.target, -999, 999, 'Mục tiêu'), seen = new Map<number, number>(), t = trace();
    const rows = () => [{ label: 'Giá trị đã gặp', values: [...seen.keys()] }, { label: 'Chỉ số tương ứng', values: [...seen.values()] }];
    t.add('Bảng tra ban đầu rỗng', 'Chỉ lưu các phần tử nằm trước vị trí đang xét.', 2, { values: a, rows: rows() });
    for (let i = 0; i < a.length; i++) {
      const needed = target - a[i];
      t.add(`Ô ${i}: cần ${needed}`, `${target} − ${a[i]} = ${needed}. Tra bảng trước khi lưu phần tử hiện tại.`, 4, { values: a, active: [i], rows: rows(), stats: { 'Phần bù': needed } });
      if (seen.has(needed)) { const first = seen.get(needed)!; t.add(`Cặp chỉ số [${first}, ${i}]`, `${a[first]} + ${a[i]} = ${target}. Hai chỉ số khác nhau.`, 5, { values: a, done: [first, i], rows: rows(), result: [first, i] }); return t.frames; }
      seen.set(a[i], i); t.add(`Nhớ ${a[i]} ở chỉ số ${i}`, 'Phần tử này có thể là phần bù của một phần tử xuất hiện sau.', 6, { values: a, active: [i], rows: rows() });
    }
    t.add('Không có cặp hợp lệ', 'Mọi phần tử đã được xét mà chưa có phần bù trong phần trước.', 8, { values: a, rows: rows(), result: [] }); return t.frames;
  },
  idea: 'Với x hiện tại, chỉ cần biết target − x đã xuất hiện chưa. Hash map trả cả thông tin tồn tại và vị trí của phần bù.',
  invariant: 'Trước vòng i, bảng chỉ chứa các giá trị ở chỉ số nhỏ hơn i. Điều này ngăn dùng một phần tử hai lần.',
  trap: 'Với [3,3], mục tiêu 6, lần gặp 3 thứ hai phải tìm được 3 thứ nhất. Nếu lưu trước khi tra, có thể trả hai lần cùng chỉ số.',
  question: 'Nên tra phần bù trước hay sau khi lưu phần tử hiện tại?', options: ['Trước, để không ghép phần tử với chính nó', 'Sau, luôn đúng như nhau', 'Không cần tra khi có số trùng'], answer: 0, feedback: 'Tra trước bảo đảm chỉ số tìm được thuộc phần đã đi qua.'
});

const lruCache = lesson({
  id: 'lru-cache', group: 'classic-problems', title: 'LRU Cache', subtitle: 'Loại mục lâu chưa dùng nhất', kind: 'array',
  summary: 'Theo dõi thứ tự truy cập và thu hồi mục ít được dùng gần đây khi cache đầy.', tags: ['Cache', 'Thứ tự truy cập', 'LRU'],
  inputs: [numeric('capacity', 'Số mục tối đa', 2, 1, 6), input('operations', 'Chuỗi thao tác', 'A=1,B=2,?A,C=3,?B,D=4,?C,?D', 'A=1 để put, ?A để get; tên 1–6 ký tự chữ/số; tối đa 20 thao tác.')],
  presets: [{ label: 'Đọc để làm mới', values: { capacity: '2', operations: 'A=1,B=2,?A,C=3,?B' } }, { label: 'Cập nhật khóa cũ', values: { capacity: '2', operations: 'A=1,B=2,A=9,C=3' } }, { label: 'Cache một ô', values: { capacity: '1', operations: 'A=1,?A,B=2,?A,?B' } }],
  code: `class LRU {
  constructor(public capacity: number, public entries = new Map<string, number>()) {}
  get(key: string) {
    if (!this.entries.has(key)) return -1;
    const value = this.entries.get(key)!;
    this.entries.delete(key); this.entries.set(key, value);
    return value;
  }
  put(key: string, value: number) {
    this.entries.delete(key); this.entries.set(key, value);
    if (this.entries.size > this.capacity) {
      this.entries.delete(this.entries.keys().next().value!);
    }
  }
}`,
  build(v) {
    const capacity = integer(v.capacity, 1, 6, 'Sức chứa'), ops = v.operations.split(/[,;]+/).map(s => s.trim()).filter(Boolean), cache = new Map<string, number>(), t = trace();
    if (!ops.length || ops.length > 20) throw new Error('Dùng từ 1 đến 20 thao tác dạng A=1 hoặc ?A.');
    const parsed = ops.map(s => { const get = /^\?([A-Za-z0-9]{1,6})$/.exec(s), put = /^([A-Za-z0-9]{1,6})=(-?\d{1,3})$/.exec(s); if (!get && !put) throw new Error('Thao tác cần dạng A=1 hoặc ?A; khóa dài tối đa 6 ký tự chữ/số.'); return get ? { key: get[1], value: null } : { key: put![1], value: Number(put![2]) }; });
    const outputs: Cell[] = []; let hits = 0, misses = 0;
    const state = () => ({ values: [...cache.keys()].reverse(), rows: [{ label: 'Mới dùng → lâu chưa dùng', values: [...cache.entries()].reverse().map(([k, value]) => `${k}=${value}`) }, { label: 'Kết quả get', values: outputs.slice(-10) }], stats: { Hit: hits, Miss: misses, 'Số mục': cache.size } });
    t.add('Cache trống', 'Thứ tự hiển thị từ mới dùng nhất ở trái tới lâu chưa dùng nhất ở phải.', 2, state());
    for (const op of parsed) {
      if (op.value === null) {
        if (!cache.has(op.key)) { misses++; outputs.push(-1); t.add(`get(${op.key}) → miss`, 'Khóa không tồn tại; get không tạo thêm mục cache.', 4, state()); }
        else { const value = cache.get(op.key)!; cache.delete(op.key); cache.set(op.key, value); hits++; outputs.push(value); t.add(`get(${op.key}) → ${value}`, 'Đọc thành công đưa khóa về đầu thứ tự mới dùng.', 6, state()); }
      } else {
        cache.delete(op.key); cache.set(op.key, op.value);
        t.add(`put(${op.key}, ${op.value})`, 'Xóa vị trí cũ nếu có, rồi đặt khóa thành mới dùng nhất.', 10, state());
        if (cache.size > capacity) { const victim = cache.keys().next().value!; cache.delete(victim); t.add(`Loại ${victim}`, 'Cache vượt sức chứa: thu hồi khóa lâu chưa truy cập nhất.', 12, state()); }
      }
    }
    t.add('Trạng thái cache cuối cùng', 'Cập nhật khóa cũ cũng làm mới thứ tự; get miss không thay đổi thứ tự.', 14, { ...state(), result: [...cache.keys()].reverse() }); return t.frames;
  },
  idea: 'LRU dùng lần truy cập gần nhất để chọn mục bị loại. Thứ tự thay đổi sau get trúng hoặc put, không dựa riêng vào thời điểm chèn ban đầu.',
  invariant: 'Mỗi khóa xuất hiện tối đa một lần trong thứ tự. Sau khi hoàn tất mỗi thao tác, số khóa không vượt capacity.',
  trap: 'Bản TypeScript dùng thứ tự chèn của Map để minh họa cơ chế. Cách triển khai kinh điển để bảo đảm get/put O(1) là hash map kết hợp danh sách liên kết đôi; chuẩn JavaScript không cam kết Map là O(1) xấu nhất.',
  question: 'Sau put A, put B, get A, put C với sức chứa 2, khóa nào bị loại?', options: ['A', 'B', 'C'], answer: 1, feedback: 'get A làm A mới dùng hơn B, nên B trở thành mục lâu chưa dùng nhất.'
});

const rainWater = lesson({
  id: 'trapping-rain-water', group: 'classic-problems', title: 'Trapping Rain Water', subtitle: 'Giữ hai biên cao nhất', kind: 'bars',
  summary: 'Dùng hai con trỏ để tính lượng nước, mỗi lần chốt cột phía có biên thấp hơn.', tags: ['Hai con trỏ', 'O(n)', 'O(1) phụ trợ'],
  inputs: [input('heights', 'Chiều cao các cột', '0,1,0,2,1,0,1,3,2,1,2,1', 'Tối đa 16 số nguyên từ 0 đến 99.')],
  presets: [{ label: 'Nhiều hốc', values: { heights: '0,1,0,2,1,0,1,3,2,1,2,1' } }, { label: 'Một lòng chảo', values: { heights: '4,0,0,4' } }, { label: 'Tăng dần', values: { heights: '0,1,2,3,4' } }],
  code: `function trapped(heights: number[]) {
  let left = 0, right = heights.length - 1;
  let leftMax = 0, rightMax = 0, total = 0;
  while (left <= right) {
    if (leftMax <= rightMax) {
      leftMax = Math.max(leftMax, heights[left]);
      total += leftMax - heights[left++];
    } else {
      rightMax = Math.max(rightMax, heights[right]);
      total += rightMax - heights[right--];
    }
  }
  return total;
}`,
  build(v) {
    const a = numbers(v.heights), t = trace(), water = a.map(() => 0), settled: number[] = [];
    if (a.some(n => n < 0 || n > 99)) throw new Error('Chiều cao phải từ 0 đến 99.');
    let left = 0, right = a.length - 1, leftMax = 0, rightMax = 0, total = 0;
    const state = () => ({ values: a, done: settled, pointers: { left, right }, rows: [{ label: 'Nước tại từng cột', values: water }], stats: { leftMax, rightMax, 'Tổng nước': total } });
    t.add('Hai con trỏ từ hai đầu', 'Theo dõi tường cao nhất đã gặp ở mỗi phía; lượng nước chưa được tính ở cột nào.', 3, state());
    while (left <= right) {
      let at: number, side: string, line: number;
      if (leftMax <= rightMax) { at = left; side = 'trái'; line = 7; leftMax = Math.max(leftMax, a[left]); water[left] = leftMax - a[left]; total += water[left]; left++; }
      else { at = right; side = 'phải'; line = 10; rightMax = Math.max(rightMax, a[right]); water[right] = rightMax - a[right]; total += water[right]; right--; }
      settled.push(at);
      t.add(`Chốt cột ${at} từ ${side}`, `Cột này giữ ${water[at]} đơn vị nước. Khi hai biên đã biết, phía biên thấp hơn không cần biết chính xác tường xa hơn.`, line, { ...state(), active: [at] });
    }
    t.add(`Tổng nước = ${total}`, 'Mỗi cột được tính đúng một lần. Thuật toán chỉ cần hai con trỏ và hai cực đại; hàng nước trong hình chỉ để giải thích.', 13, { values: a, done: settled, rows: [{ label: 'Nước', values: water }], stats: { 'Tổng nước': total }, result: total }); return t.frames;
  },
  idea: 'Nước ở cột i bằng min(cao nhất bên trái, cao nhất bên phải) trừ chiều cao cột. Hai con trỏ chốt dần phía có biên thấp hơn, vì biên cao hơn đã đủ để giữ mức đó.',
  invariant: 'Các cột đã chốt có lượng nước cuối cùng. leftMax và rightMax là cực đại của các đoạn đã xử lý từ hai đầu.',
  trap: 'Dãy tăng dần giữ 0 nước dù có nhiều cột cao. Với 4,0,0,4, hai cột giữa mỗi cột giữ 4, tổng bằng 8; độ rộng cột được giả định là 1.',
  question: 'Với chiều cao [4,0,0,4], tổng nước giữ được là?', options: ['4', '8', '16'], answer: 1, feedback: 'Hai cột giữa có đáy 0, hai tường cao 4, mỗi cột giữ 4 đơn vị.'
});

const threeSum = lesson({
  id: 'three-sum', group: 'classic-problems', title: '3Sum', subtitle: 'Cố định một, đi hai đầu', kind: 'array',
  summary: 'Sắp mảng rồi dùng hai con trỏ để tìm mọi bộ ba khác nhau có tổng bằng 0.', tags: ['Hai con trỏ', 'O(n²)', 'Bỏ trùng'],
  inputs: [input('values', 'Dãy số', '-1,0,1,2,-1,-4', 'Tối đa 16 số nguyên; tìm tổng bằng 0.')],
  presets: [{ label: 'Có số trùng', values: { values: '-1,0,1,2,-1,-4' } }, { label: 'Toàn số 0', values: { values: '0,0,0,0' } }, { label: 'Không có bộ ba', values: { values: '1,2,3,4' } }],
  code: `function threeSum(values: number[]) {
  values.sort((a, b) => a - b);
  const out: number[][] = [];
  for (let i = 0; i < values.length - 2; i++) {
    if (i > 0 && values[i] === values[i - 1]) continue;
    let left = i + 1, right = values.length - 1;
    while (left < right) {
      const sum = values[i] + values[left] + values[right];
      if (sum < 0) left++;
      else if (sum > 0) right--;
      else {
        out.push([values[i], values[left], values[right]]);
        const a = values[left], b = values[right];
        while (left < right && values[left] === a) left++;
        while (left < right && values[right] === b) right--;
      }
    }
  }
  return out;
}`,
  build(v) {
    const a = numbers(v.values).sort((x, y) => x - y), out: number[][] = [], t = trace();
    const rows = () => [{ label: 'Bộ ba đã tìm', values: out.map(r => r.join(' + ')) }];
    t.add('Sắp xếp mảng', 'Giá trị tăng dần cho phép suy ra hướng di chuyển để tăng hoặc giảm tổng.', 2, { values: a });
    for (let i = 0; i < a.length - 2; i++) {
      if (i > 0 && a[i] === a[i - 1]) { t.add(`Bỏ gốc trùng ${a[i]}`, 'Gốc bằng lần trước sẽ sinh cùng các bộ giá trị.', 5, { values: a, active: [i], rows: rows() }); continue; }
      let left = i + 1, right = a.length - 1;
      while (left < right) {
        const sum = a[i] + a[left] + a[right];
        t.add(`${a[i]} + ${a[left]} + ${a[right]} = ${sum}`, sum < 0 ? 'Tổng còn nhỏ: tăng con trỏ trái.' : sum > 0 ? 'Tổng còn lớn: giảm con trỏ phải.' : 'Tổng bằng 0, ghi bộ ba rồi bỏ các giá trị trùng ở hai phía.', 8, { values: a, active: [i, left, right], pointers: { i, left, right }, rows: rows(), stats: { Tổng: sum } });
        if (sum < 0) left++;
        else if (sum > 0) right--;
        else {
          out.push([a[i], a[left], a[right]]);
          t.add('Ghi một bộ ba mới', 'Các vị trí khác nhau do i < left < right.', 12, { values: a, done: [i, left, right], rows: rows() });
          const x = a[left], y = a[right];
          while (left < right && a[left] === x) left++;
          while (left < right && a[right] === y) right--;
        }
      }
    }
    t.add(`Tìm được ${out.length} bộ ba khác nhau`, 'Kết quả là bộ giá trị, không phải chỉ số trong mảng đầu vào.', 19, { values: a, rows: rows(), result: out.map(r => r.join(',')) }); return t.frames;
  },
  idea: 'Cố định số đầu rồi giải bài hai số còn lại trên đoạn đã sắp. Tổng nhỏ thì tăng trái; tổng lớn thì giảm phải. Mỗi gốc chỉ tốn một lượt quét.',
  invariant: 'Ba vị trí luôn khác nhau. Khi bỏ một đầu con trỏ, tính đơn điệu của mảng đã sắp chứng minh không mất bộ ba có tổng bằng 0.',
  trap: 'Bỏ trùng theo giá trị để [0,0,0,0] chỉ tạo một kết quả. Vì sắp lại mảng, đừng trình bày vị trí trong hình như chỉ số gốc của dữ liệu đầu vào.',
  question: 'Khi tổng đang nhỏ hơn 0 trong mảng tăng dần, cần di chuyển con trỏ nào?', options: ['Tăng con trỏ trái', 'Giảm con trỏ phải', 'Giảm cả hai con trỏ'], answer: 0, feedback: 'Tăng con trỏ trái là hướng có thể tăng tổng. Giảm phải chỉ làm tổng nhỏ hơn hoặc giữ nguyên.'
});

export const ADVANCED_ALGORITHMS: LabLesson[] = [
  kmp, rabinKarp, suffixArray,
  nQueens, permutations, sudoku,
  fibonacci, coinChange, stringDP('lcs'), stringDP('edit'), knapsack,
  intervalScheduling, huffmanCoding, jumpGame, fractionalKnapsack,
  dijkstra, bellmanFord, mst, topo,
  bitwise, bitTricks,
  twoSum, lruCache, rainWater, threeSum,
];
