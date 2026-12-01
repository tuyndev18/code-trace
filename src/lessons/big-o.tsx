import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Algo = 'linear' | 'binary' | 'nested' | 'hashset' | 'nplus1';
type Case = 'worst' | 'avg';

interface Row {
  title: string;
  head: string[];
  rows: string[][];
  hl: number[];
}

interface S {
  phase: 'intro' | 'demo' | 'scale' | 'wrap';
  /** Dãy trên (mã đã có / hash set). Rỗng = không vẽ. */
  rowA: string[];
  aLabel: string;
  /** '' | 'cmp' (đang so) | 'seen' (đã so) | 'hit' | 'off' (bị loại) | 'set' (đã vào set) */
  aMark: string[];
  rowB: string[];
  bLabel: string;
  bMark: string[];
  lo: number;
  hi: number;
  mid: number;
  /** Bộ đếm thao tác trong demo n = 8. */
  ops: number;
  opsUnit: string;
  formula: string;
  /** Vòng lồng nhau: số ô đã so ở mỗi hàng (8 hàng × 8 cột), −1 = không vẽ lưới. */
  grid: number[];
  gridHit: number[];
  /** N+1: số query đã gửi, ô đang gửi. */
  db: number;
  wireB: number;
  wireA: number;
  /** Điểm đo của thuật toán đang chọn. */
  pts: { n: number; ops: number; sec: number }[];
  curN: number;
  showAll: boolean;
  table: Row;
  panel: { k: string; v: string; tone?: Tone }[];
  verdict: { text: string; tone: Tone } | null;
}

const ALGO: Record<Algo, { name: string; big: string; tone: Tone; unit: string }> = {
  linear: { name: 'Tìm tuyến tính', big: 'O(n)', tone: 'app', unit: 'so sánh' },
  binary: { name: 'Tìm nhị phân', big: 'O(log n)', tone: 'ok', unit: 'so sánh' },
  nested: { name: 'Hai vòng lồng nhau', big: 'O(n²)', tone: 'kernel', unit: 'so sánh' },
  hashset: { name: 'Hash set', big: 'O(n)', tone: 'dns', unit: 'thao tác băm' },
  nplus1: { name: 'N+1 query DB', big: 'O(n)', tone: 'hw', unit: 'query' },
};
const ORDER: Algo[] = ['binary', 'linear', 'hashset', 'nplus1', 'nested'];

/** Giả định: 1 thao tác trong RAM ≈ 10 ns (10^8 thao tác/giây), 1 round-trip DB ≈ 1 ms. */
const RAM_OP = 1e-8;
const DB_OP = 1e-3;
const TIMEOUT = 30;

function opsOf(a: Algo, n: number, c: Case): number {
  switch (a) {
    case 'linear':
      return c === 'worst' ? n : (n + 1) / 2;
    case 'binary':
      return c === 'worst' ? Math.floor(Math.log2(n)) + 1 : Math.max(1, Math.log2(n) - 1);
    case 'nested':
      return c === 'worst' ? n * n : (n * (n + 1)) / 2;
    case 'hashset':
      return 2 * n;
    case 'nplus1':
      return n;
  }
}
const secOf = (a: Algo, n: number, c: Case) => opsOf(a, n, c) * (a === 'nplus1' ? DB_OP : RAM_OP);

const SUP = '⁰¹²³⁴⁵⁶⁷⁸⁹';
function fmtInt(x: number): string {
  const r = Math.round(x);
  if (r >= 1e10) {
    const e = Math.floor(Math.log10(r));
    const m = r / 10 ** e;
    const ms = Math.abs(m - 1) < 0.05 ? '' : `${m.toFixed(1).replace('.', ',')}·`;
    return `${ms}10${String(e)
      .split('')
      .map((d) => SUP[Number(d)])
      .join('')}`;
  }
  return String(r).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}
function dec(v: number) {
  return v < 10 ? v.toFixed(1).replace('.', ',') : fmtInt(v);
}
function fmtTime(sec: number): string {
  if (sec < 1e-6) return `${Math.max(1, Math.round(sec * 1e9))} ns`;
  if (sec < 1e-3) return `${dec(sec * 1e6)} µs`;
  if (sec < 1) return `${dec(sec * 1e3)} ms`;
  if (sec < 60) return `${dec(sec)} s`;
  if (sec < 3600) return `${dec(sec / 60)} phút`;
  if (sec < 86400) return `${dec(sec / 3600)} giờ`;
  return `${dec(sec / 86400)} ngày`;
}
const fmtN = (n: number) => fmtInt(n);
function verdictOf(sec: number): { text: string; tone: Tone } {
  if (sec > TIMEOUT) return { text: '✗ vượt timeout 30 s', tone: 'danger' };
  if (sec > 0.2) return { text: '⚠ chậm thấy rõ', tone: 'kernel' };
  return { text: '✓ ổn', tone: 'ok' };
}

/* Dữ liệu demo n = 8 */
const EXIST = ['412', '087', '935', '260', '758', '143', '621', '390'];
const SORTED = [...EXIST].sort();
const IN_WORST = ['118', '204', '333', '475', '519', '688', '702', '846'];
const IN_AVG = ['260', '935', '412', '143', '758', '087', '390', '621'];

/* ---------------- Code ---------------- */

const LOOKUP: CodeFile['variants'] = {
  go: {
    file: 'lookup.go',
    source: `// GET /orders/{code}/exists: mã này đã có chưa?
// Cách 1: quét tuần tự, xấu nhất so sánh n lần → O(n)
func existsLinear(codes []string, x string) bool { «linear»
	for _, c := range codes { «scan»
		if c == x { «cmp»
			return true «lhit»
		}
	}
	return false // đã so hết n phần tử «lmiss»
}

// Cách 2: mảng ĐÃ SẮP XẾP, mỗi bước loại nửa còn lại → O(log n)
func existsBinary(sorted []string, x string) bool { «binary»
	lo, hi := 0, len(sorted)-1 «binary»
	for lo <= hi { «loop»
		mid := lo + (hi-lo)/2 «mid»
		switch { «mid»
		case sorted[mid] == x: «bhit»
			return true «bhit»
		case sorted[mid] < x: «right»
			lo = mid + 1 // bỏ nửa trái «right»
		default: «left»
			hi = mid - 1 // bỏ nửa phải «left»
		}
	}
	return false «bmiss»
}
`,
  },
  node: {
    file: 'lookup.ts',
    source: `// GET /orders/:code/exists: mã này đã có chưa?
// Cách 1: quét tuần tự, xấu nhất so sánh n lần → O(n)
function existsLinear(codes: string[], x: string): boolean { «linear»
  for (const c of codes) { «scan»
    if (c === x) { «cmp»
      return true; «lhit»
    }
  }
  return false; // đã so hết n phần tử «lmiss»
}

// Cách 2: mảng ĐÃ SẮP XẾP, mỗi bước loại nửa còn lại → O(log n)
function existsBinary(sorted: string[], x: string): boolean { «binary»
  let lo = 0, hi = sorted.length - 1; «binary»
  while (lo <= hi) { «loop»
    const mid = (lo + hi) >>> 1; «mid»
    if (sorted[mid] === x) return true; «bhit»
    if (sorted[mid] < x) lo = mid + 1; // bỏ nửa trái «right»
    else hi = mid - 1;                 // bỏ nửa phải «left»
  }
  return false; «bmiss»
}
`,
  },
  java: {
    file: 'OrderLookup.java',
    source: `// GET /orders/{code}/exists: mã này đã có chưa?
// Cách 1: quét tuần tự, xấu nhất so sánh n lần → O(n)
static boolean existsLinear(List<String> codes, String x) { «linear»
    for (String c : codes) { «scan»
        if (c.equals(x)) { «cmp»
            return true; «lhit»
        }
    }
    return false; // đã so hết n phần tử «lmiss»
}

// Cách 2: list ĐÃ SẮP XẾP, mỗi bước loại nửa còn lại → O(log n)
// (giống Collections.binarySearch, viết ra để thấy từng bước)
static boolean existsBinary(List<String> sorted, String x) { «binary»
    int lo = 0, hi = sorted.size() - 1; «binary»
    while (lo <= hi) { «loop»
        int mid = (lo + hi) >>> 1; «mid»
        int c = sorted.get(mid).compareTo(x); «mid»
        if (c == 0) return true; «bhit»
        if (c < 0) lo = mid + 1; // bỏ nửa trái «right»
        else hi = mid - 1;       // bỏ nửa phải «left»
    }
    return false; «bmiss»
}
`,
  },
  csharp: {
    file: 'OrderLookup.cs',
    source: `// GET /orders/{code}/exists: mã này đã có chưa?
// Cách 1: quét tuần tự, xấu nhất so sánh n lần → O(n)
static bool ExistsLinear(List<string> codes, string x) «linear»
{
    foreach (var c in codes) «scan»
        if (c == x) «cmp»
            return true; «lhit»
    return false; // đã so hết n phần tử «lmiss»
}

// Cách 2: list ĐÃ SẮP XẾP (ordinal), mỗi bước loại nửa còn lại → O(log n)
static bool ExistsBinary(List<string> sorted, string x) «binary»
{
    int lo = 0, hi = sorted.Count - 1; «binary»
    while (lo <= hi) «loop»
    {
        int mid = lo + (hi - lo) / 2; «mid»
        int c = string.CompareOrdinal(sorted[mid], x); «mid»
        if (c == 0) return true; «bhit»
        if (c < 0) lo = mid + 1; // bỏ nửa trái «right»
        else hi = mid - 1;       // bỏ nửa phải «left»
    }
    return false; «bmiss»
}
`,
  },
  rust: {
    file: 'lookup.rs',
    source: `// GET /orders/{code}/exists: mã này đã có chưa?
// Cách 1: quét tuần tự, xấu nhất so sánh n lần → O(n)
fn exists_linear(codes: &[String], x: &str) -> bool { «linear»
    for c in codes { «scan»
        if c == x { «cmp»
            return true; «lhit»
        }
    }
    false // đã so hết n phần tử «lmiss»
}

// Cách 2: slice ĐÃ SẮP XẾP, mỗi bước loại nửa còn lại → O(log n)
fn exists_binary(sorted: &[String], x: &str) -> bool { «binary»
    let (mut lo, mut hi) = (0, sorted.len()); // nửa mở [lo, hi) «binary»
    while lo < hi { «loop»
        let mid = lo + (hi - lo) / 2; «mid»
        match sorted[mid].as_str().cmp(x) { «mid»
            Ordering::Equal => return true, «bhit»
            Ordering::Less => lo = mid + 1, // bỏ nửa trái «right»
            Ordering::Greater => hi = mid,  // bỏ nửa phải «left»
        }
    }
    false «bmiss»
}
`,
  },
};

const IMPORT: CodeFile['variants'] = {
  go: {
    file: 'import.go',
    source: `// POST /orders/import: trong lô n mã, mã nào đã tồn tại?
// Cách 3: slices.Contains là một vòng lặp ẩn → O(n²)
func existingNested(existing, incoming []string) (dup []string) { «nested»
	for _, x := range incoming { // n lần «outer»
		if slices.Contains(existing, x) { // mỗi lần quét tới n phần tử «inner»
			dup = append(dup, x)
		}
	}
	return
}

// Cách 4: dựng hash set một lần O(n), mỗi lần tra O(1) trung bình
func existingSet(existing, incoming []string) (dup []string) { «hashset»
	set := make(map[string]struct{}, len(existing)) «build»
	for _, c := range existing { set[c] = struct{}{} } «build»
	for _, x := range incoming { «probe»
		if _, ok := set[x]; ok { dup = append(dup, x) } «probe»
	}
	return
}

// Cách 5 (N+1): mỗi mã một round-trip tới DB, O(n) nhưng ~1 ms mỗi bước
func existingDB(ctx context.Context, db *sql.DB, incoming []string) (dup []string, err error) { «nplus1»
	for _, x := range incoming { «dbloop»
		var ok bool
		err = db.QueryRowContext(ctx, \`SELECT EXISTS(SELECT 1 FROM orders WHERE code = $1)\`, x).Scan(&ok) «query»
		if err != nil { return nil, err }
		if ok { dup = append(dup, x) }
	}
	return
}
`,
  },
  node: {
    file: 'import.ts',
    source: `// POST /orders/import: trong lô n mã, mã nào đã tồn tại?
// Cách 3: includes() là một vòng lặp ẩn → O(n²)
function existingNested(existing: string[], incoming: string[]): string[] { «nested»
  return incoming.filter( // n lần «outer»
    (x) => existing.includes(x), // mỗi lần quét tới n phần tử «inner»
  );
}

// Cách 4: dựng Set một lần O(n), mỗi lần tra O(1) trung bình
function existingSet(existing: string[], incoming: string[]): string[] { «hashset»
  const set = new Set(existing); «build»
  return incoming.filter((x) => set.has(x)); «probe»
}

// Cách 5 (N+1): mỗi mã một round-trip tới DB, O(n) nhưng ~1 ms mỗi bước
async function existingDb(pool: Pool, incoming: string[]): Promise<string[]> { «nplus1»
  const dup: string[] = [];
  for (const x of incoming) { «dbloop»
    const { rows } = await pool.query( «query»
      "SELECT EXISTS(SELECT 1 FROM orders WHERE code = $1) AS ok", [x]); «query»
    if (rows[0].ok) dup.push(x);
  }
  return dup;
}
`,
  },
  java: {
    file: 'OrderImportService.java',
    source: `// POST /orders/import: trong lô n mã, mã nào đã tồn tại?
// Cách 3: ArrayList.contains là một vòng lặp ẩn → O(n²)
List<String> existingNested(List<String> existing, List<String> incoming) { «nested»
    List<String> dup = new ArrayList<>();
    for (String x : incoming)                  // n lần «outer»
        if (existing.contains(x)) dup.add(x);  // mỗi lần quét tới n phần tử «inner»
    return dup;
}

// Cách 4: HashSet dựng một lần O(n), mỗi lần tra O(1) trung bình
List<String> existingSet(List<String> existing, List<String> incoming) { «hashset»
    Set<String> set = new HashSet<>(existing); «build»
    return incoming.stream().filter(set::contains).toList(); «probe»
}

// Cách 5 (N+1): mỗi mã một round-trip tới DB, O(n) nhưng ~1 ms mỗi bước
List<String> existingDb(List<String> incoming) { «nplus1»
    return incoming.stream() «dbloop»
        .filter(x -> jdbc.queryForObject( «query»
            "SELECT EXISTS(SELECT 1 FROM orders WHERE code = ?)", Boolean.class, x)) «query»
        .toList();
}
`,
  },
  csharp: {
    file: 'OrderImport.cs',
    source: `// POST /orders/import: trong lô n mã, mã nào đã tồn tại?
// Cách 3: List.Contains là một vòng lặp ẩn → O(n²)
static List<string> ExistingNested(List<string> existing, List<string> incoming) «nested»
{
    var dup = new List<string>();
    foreach (var x in incoming)                // n lần «outer»
        if (existing.Contains(x)) dup.Add(x);  // mỗi lần quét tới n phần tử «inner»
    return dup;
}

// Cách 4: HashSet dựng một lần O(n), mỗi lần tra O(1) trung bình
static List<string> ExistingSet(List<string> existing, List<string> incoming) «hashset»
{
    var set = new HashSet<string>(existing); «build»
    return incoming.Where(set.Contains).ToList(); «probe»
}

// Cách 5 (N+1): mỗi mã một round-trip tới DB, O(n) nhưng ~1 ms mỗi bước
static async Task<List<string>> ExistingDb(NpgsqlDataSource db, List<string> incoming) «nplus1»
{
    var dup = new List<string>();
    foreach (var x in incoming) «dbloop»
    {
        await using var cmd = db.CreateCommand("SELECT EXISTS(SELECT 1 FROM orders WHERE code = $1)"); «query»
        cmd.Parameters.AddWithValue(x); «query»
        if ((bool)(await cmd.ExecuteScalarAsync())!) dup.Add(x); «query»
    }
    return dup;
}
`,
  },
  rust: {
    file: 'import.rs',
    source: `// POST /orders/import: trong lô n mã, mã nào đã tồn tại?
// Cách 3: slice.contains là một vòng lặp ẩn → O(n²)
fn existing_nested(existing: &[String], incoming: &[String]) -> Vec<String> { «nested»
    incoming.iter() // n lần «outer»
        .filter(|x| existing.contains(*x)) // mỗi lần quét tới n phần tử «inner»
        .cloned().collect()
}

// Cách 4: HashSet dựng một lần O(n), mỗi lần tra O(1) trung bình
fn existing_set(existing: &[String], incoming: &[String]) -> Vec<String> { «hashset»
    let set: HashSet<&str> = existing.iter().map(String::as_str).collect(); «build»
    incoming.iter().filter(|x| set.contains(x.as_str())).cloned().collect() «probe»
}

// Cách 5 (N+1): mỗi mã một round-trip tới DB, O(n) nhưng ~1 ms mỗi bước
async fn existing_db(pool: &PgPool, incoming: &[String]) -> sqlx::Result<Vec<String>> { «nplus1»
    let mut dup = Vec::new();
    for x in incoming { «dbloop»
        let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM orders WHERE code = $1)") «query»
            .bind(x).fetch_one(pool).await?; «query»
        if ok { dup.push(x.clone()); }
    }
    Ok(dup)
}
`,
  },
};

/* ---------------- Build ---------------- */

const SEQ = [10, 100, 1000, 1e4, 1e5, 1e6, 1e7];

function build(inputs: Record<string, unknown>) {
  const algo = (String(inputs.algo ?? 'nested') as Algo) in ALGO ? (String(inputs.algo ?? 'nested') as Algo) : 'nested';
  const cas: Case = inputs.case === 'avg' ? 'avg' : 'worst';
  const nmax = Number(inputs.nmax ?? 1e6);
  const A = ALGO[algo];
  const isLookup = algo === 'linear' || algo === 'binary';
  const file = isLookup ? 'lookup' : 'import';
  const main = `${file}:@${algo}`;
  const unit = A.unit;
  const seq = SEQ.filter((n) => n <= nmax);
  const emptyTable: Row = { title: '', head: [], rows: [], hl: [] };

  const r = recorder<S>({
    phase: 'intro',
    rowA: [],
    aLabel: '',
    aMark: [],
    rowB: [],
    bLabel: '',
    bMark: [],
    lo: -1,
    hi: -1,
    mid: -1,
    ops: 0,
    opsUnit: unit,
    formula: '',
    grid: [],
    gridHit: [],
    db: 0,
    wireB: -1,
    wireA: -1,
    pts: [],
    curN: 0,
    showAll: false,
    table: emptyTable,
    panel: [],
    verdict: null,
  });
  const s = r.state;
  const trace: string[][] = [];
  const setTrace = (title: string) => {
    s.table = { title, head: ['#', 'việc', 'kết quả'], rows: trace.slice(-6), hl: [Math.min(trace.length, 6) - 1] };
  };

  /* 1. Giới thiệu */
  r.step(
    {
      title: `Bài toán: ${isLookup ? 'mã đơn này đã có chưa?' : 'lô mã nhập vào, mã nào đã có?'}`,
      note: (
        <>
          <p>
            {isLookup ? (
              <>
                API <code>GET /orders/{'{code}'}/exists</code> nhận <b>một</b> mã đơn và trả lời nó đã tồn tại chưa. Service giữ sẵn danh sách{' '}
                <b>n</b> mã đơn trong RAM.
              </>
            ) : (
              <>
                API <code>POST /orders/import</code> nhận một lô <b>n</b> mã đơn (vd file CSV của đối tác) và phải báo mã nào đã có trong hệ
                thống, cũng khoảng <b>n</b> đơn.
              </>
            )}{' '}
            Bạn đang xem cách <b>{A.name}</b>, độ phức tạp <b>{A.big}</b>.
          </p>
          <p>
            Big-O không đo giây. Nó trả lời: <i>khi n tăng gấp 10, số thao tác tăng gấp bao nhiêu?</i> Ta sẽ đếm thao tác thật trên n = 8,
            rồi cho n lớn dần tới {fmtN(nmax)} và quy ra thời gian để thấy lúc nào API vượt timeout 30 giây.
          </p>
        </>
      ),
      code: main,
      log: log.app(`algo=${algo} (${A.big}) case=${cas} nmax=${fmtN(nmax)}`),
    },
    (st) => {
      st.panel = [
        { k: 'Cách', v: `${A.name} · ${A.big}`, tone: A.tone },
        { k: 'Trường hợp', v: cas === 'worst' ? 'xấu nhất' : 'trung bình' },
        { k: 'Timeout API', v: '30 s' },
      ];
    },
  );

  /* 2. Dữ liệu demo */
  r.step(
    {
      title: 'Thử tay với n = 8',
      note: (
        <>
          <p>
            Trước khi nói chuyện triệu phần tử, chạy tay trên 8 mã để đếm từng thao tác.{' '}
            {algo === 'binary'
              ? 'Tìm nhị phân chỉ đúng khi mảng đã sắp xếp, nên dãy trên là 8 mã theo thứ tự tăng dần.'
              : isLookup
                ? 'Dãy trên là 8 mã đã có, theo thứ tự chèn vào (không sắp xếp).'
                : 'Dãy trên là 8 mã đã có trong hệ thống, dãy dưới là lô 8 mã đối tác gửi lên.'}
          </p>
          <p>
            {cas === 'worst'
              ? isLookup
                ? 'Trường hợp xấu nhất: mã cần tìm KHÔNG có, nên thuật toán phải làm hết việc mới dám trả lời "không".'
                : 'Trường hợp xấu nhất: không mã nào trong lô tồn tại, nên mỗi mã phải so với toàn bộ danh sách.'
              : isLookup
                ? 'Trường hợp trung bình: mã có tồn tại, nằm ở vị trí bất kỳ, nên trung bình phải đi khoảng nửa đường.'
                : 'Trường hợp trung bình: mọi mã trong lô đều đã có (đối tác gửi lại file cũ), nằm ở vị trí bất kỳ.'}
          </p>
        </>
      ),
      code: main,
      log: log.app(`n=8 demo, unit=${unit}`),
    },
    (st) => {
      st.phase = 'demo';
      if (algo === 'binary') {
        st.rowA = [...EXIST];
        st.aLabel = '8 mã đã có (chưa sắp xếp)';
      } else if (algo === 'nplus1') {
        st.rowA = [];
        st.aLabel = '';
      } else {
        st.rowA = [...EXIST];
        st.aLabel = '8 mã đã có (existing)';
      }
      st.aMark = st.rowA.map(() => '');
      if (isLookup) {
        st.rowB = [cas === 'worst' ? (algo === 'binary' ? '980' : '500') : algo === 'binary' ? '143' : '260'];
        st.bLabel = 'mã cần tìm x';
      } else {
        st.rowB = cas === 'worst' ? [...IN_WORST] : [...IN_AVG];
        st.bLabel = 'lô nhập vào (incoming)';
      }
      st.bMark = st.rowB.map(() => '');
      st.formula = '';
      if (algo === 'nested') {
        st.grid = Array(8).fill(0);
        st.gridHit = Array(8).fill(-1);
      }
      st.table = { title: 'Vết chạy (n = 8)', head: ['#', 'việc', 'kết quả'], rows: [], hl: [] };
    },
  );

  /* 3. Demo từng thuật toán */
  if (algo === 'linear') {
    const x = s.rowB[0];
    const hitAt = EXIST.indexOf(x);
    const last = hitAt >= 0 ? hitAt : 7;
    const show = (i: number) => {
      s.aMark = s.aMark.map((m, j) => (j < i ? 'seen' : j === i ? (EXIST[j] === x ? 'hit' : 'cmp') : m));
      s.ops = i + 1;
    };
    const idxs = last === 7 ? [0, 1, 6, 7] : [0, 1, 2, 3];
    for (const i of idxs) {
      if (last === 7 && i === 6) {
        for (let j = 2; j <= 6; j++) trace.push([String(j + 1), `${EXIST[j]} == ${x}?`, 'không']);
        show(6);
        setTrace('Vết chạy (n = 8)');
        r.step({
          title: 'So tiếp phần tử 3 → 7',
          note: (
            <p>
              Không có đường tắt: dãy không sắp xếp nên vị trí của x có thể ở bất kỳ đâu. Vòng lặp đi tiếp từng ô một. Đã {s.ops} lần so
              sánh mà vẫn chưa thấy.
            </p>
          ),
          code: 'lookup:@scan,@cmp',
          log: log.app(`compare #3..#7: miss`),
        });
        continue;
      }
      const hit = EXIST[i] === x;
      trace.push([String(i + 1), `${EXIST[i]} == ${x}?`, hit ? 'CÓ' : 'không']);
      show(i);
      setTrace('Vết chạy (n = 8)');
      const isLast = i === last;
      if (isLast && !hit) s.formula = `xấu nhất: f(n) = n = 8`;
      if (hit) s.formula = `trung bình ≈ (n+1)/2 = 4,5`;
      r.step({
        title: hit ? `So lần ${i + 1}: thấy ${x}` : isLast ? `So lần 8: hết dãy, trả "không có"` : `So lần ${i + 1}: ${EXIST[i]} ≠ ${x}`,
        note: hit ? (
          <p>
            Thấy ở ô thứ {i + 1} sau <b>{s.ops}</b> lần so sánh. Mã nằm ở vị trí ngẫu nhiên thì trung bình phải so khoảng (n+1)/2 lần: với n = 8
            là 4,5. Trung bình vẫn tỉ lệ với n, nên vẫn là O(n).
          </p>
        ) : isLast ? (
          <p>
            Phải so đủ <b>8/8</b> phần tử mới dám trả lời "không có". Đây là trường hợp xấu nhất: <b>f(n) = n</b>. Chính trường hợp này hay gặp
            trong thực tế, vì phần lớn mã kiểm tra là mã mới.
          </p>
        ) : (
          <p>
            Lấy phần tử thứ {i + 1} ra so với x. Mỗi lần so là một <b>thao tác</b>. Ta không đo giây vì giây phụ thuộc máy; số thao tác thì
            máy nào cũng như nhau.
          </p>
        ),
        code: hit ? 'lookup:@cmp,@lhit' : isLast ? 'lookup:@lmiss' : 'lookup:@scan,@cmp',
        log: hit ? log.ok(`found at index ${i}, comparisons=${s.ops}`) : isLast ? log.warn(`not found, comparisons=${s.ops}`) : log.app(`compare #${i + 1}`),
      });
    }
  }

  if (algo === 'binary') {
    const x = s.rowB[0];
    r.step(
      {
        title: 'Điều kiện: mảng phải sắp xếp',
        note: (
          <>
            <p>
              Sắp xếp 8 mã theo thứ tự tăng dần. Nhờ có thứ tự, nhìn một phần tử ở giữa là biết x nằm bên trái hay bên phải, và bỏ hẳn nửa
              kia.
            </p>
            <p className="muted">
              Sắp xếp tốn O(n log n), chỉ đáng khi làm một lần rồi tra nhiều lần. Trong DB, B-tree index chính là "mảng đã sắp" luôn được giữ
              sẵn.
            </p>
          </>
        ),
        code: 'lookup:@binary',
        log: log.app('sort once: O(n log n)'),
      },
      (st) => {
        st.rowA = [...SORTED];
        st.aLabel = '8 mã đã sắp xếp tăng dần';
        st.aMark = st.rowA.map(() => '');
        st.lo = 0;
        st.hi = 7;
      },
    );
    let lo = 0;
    let hi = 7;
    let k = 0;
    while (lo <= hi && k < 6) {
      const mid = lo + Math.floor((hi - lo) / 2);
      const v = SORTED[mid];
      k++;
      s.lo = lo;
      s.hi = hi;
      s.mid = mid;
      s.ops = k;
      s.aMark = s.aMark.map((m, j) => (j < lo || j > hi ? 'off' : j === mid ? (v === x ? 'hit' : 'cmp') : ''));
      const res = v === x ? 'CÓ' : v < x ? `${v} < x → bỏ trái` : `${v} > x → bỏ phải`;
      trace.push([String(k), `giữa [${lo}..${hi}] = ${v}`, res]);
      setTrace('Vết chạy (n = 8)');
      const nlo = v < x ? mid + 1 : lo;
      const nhi = v > x ? mid - 1 : hi;
      const end = v !== x && nlo > nhi;
      if (v === x) s.formula = `trung bình ≈ log₂(n) − 1 ≈ 2`;
      else if (end) s.formula = `xấu nhất: ⌊log₂ n⌋ + 1 = 4`;
      r.step({
        title: v === x ? `Lần ${k}: giữa là ${v}: thấy!` : end ? `Lần ${k}: khoảng rỗng, không có` : `Lần ${k}: giữa = ${v}, ${v < x ? 'bỏ nửa trái' : 'bỏ nửa phải'}`,
        note:
          v === x ? (
            <p>
              Thấy x sau <b>{k}</b> lần so sánh. Mỗi lần so, vùng tìm còn một nửa: 8 → 4 → 2 → 1. Số bước là số lần chia đôi n cho tới 1, tức
              log₂ n.
            </p>
          ) : end ? (
            <>
              <p>
                lo &gt; hi: vùng tìm đã rỗng, chắc chắn không có x. Tốn <b>{k}</b> lần so sánh cho n = 8. Tìm tuyến tính sẽ phải so cả 8.
              </p>
              <p className="muted">
                Với 1 triệu phần tử, tìm nhị phân chỉ cần khoảng 20 lần (2²⁰ ≈ 1 triệu); 1 tỉ phần tử: khoảng 30 lần.
              </p>
            </>
          ) : (
            <p>
              Vùng tìm đang là [{lo}..{hi}] ({hi - lo + 1} phần tử). Phần tử giữa là {v}, {v < x ? 'nhỏ hơn' : 'lớn hơn'} x nên x chỉ có thể
              nằm ở {v < x ? 'bên phải' : 'bên trái'}. Một lần so loại được {v < x ? mid - lo + 1 : hi - mid + 1} phần tử.
            </p>
          ),
        code: v === x ? 'lookup:@mid,@bhit' : end ? 'lookup:@bmiss' : v < x ? 'lookup:@mid,@right' : 'lookup:@mid,@left',
        log: v === x ? log.ok(`found, comparisons=${k}`) : end ? log.warn(`not found, comparisons=${k}`) : log.app(`mid=${mid} (${v}) ${v < x ? 'lo=' + (mid + 1) : 'hi=' + (mid - 1)}`),
      });
      if (v === x) break;
      lo = nlo;
      hi = nhi;
      if (end) {
        s.lo = lo;
        s.hi = hi;
        break;
      }
    }
  }

  if (algo === 'nested') {
    const inc = s.rowB;
    const rowCount = (i: number) => {
      const p = EXIST.indexOf(inc[i]);
      return p >= 0 ? p + 1 : 8;
    };
    const doRow = (i: number) => {
      const c = rowCount(i);
      s.grid[i] = c;
      s.gridHit[i] = EXIST.indexOf(inc[i]);
      s.ops += c;
      return c;
    };
    // Hàng 0
    let c = doRow(0);
    s.bMark = s.bMark.map((_, j) => (j === 0 ? 'cmp' : ''));
    s.aMark = EXIST.map((_, j) => (j < c - 1 ? 'seen' : j === c - 1 ? (s.gridHit[0] >= 0 ? 'hit' : 'cmp') : ''));
    trace.push(['1', `${inc[0]}: quét existing`, s.gridHit[0] >= 0 ? `thấy sau ${c}` : `${c} so sánh, không có`]);
    setTrace('Vết chạy (n = 8)');
    r.step({
      title: `Mã 1/8 (${inc[0]}): quét ${c} phần tử`,
      note: (
        <>
          <p>
            Vòng ngoài lấy mã đầu tiên của lô. <code>contains()</code> trông như một lời gọi vô hại, nhưng bên trong là một vòng lặp quét
            danh sách existing từ đầu: {s.gridHit[0] >= 0 ? `thấy ở ô ${c}, dừng sớm` : `so đủ ${c} phần tử mới biết không có`}.
          </p>
          <p className="muted">Lưới 8×8 góc dưới: mỗi hàng là một mã của lô, mỗi ô tô màu là một lần so sánh.</p>
        </>
      ),
      code: 'import:@outer,@inner',
      log: log.app(`row 1: ${c} comparisons`),
    });
    c = doRow(1);
    s.bMark = s.bMark.map((_, j) => (j < 1 ? 'seen' : j === 1 ? 'cmp' : ''));
    s.aMark = EXIST.map((_, j) => (j < c - 1 ? 'seen' : j === c - 1 ? (s.gridHit[1] >= 0 ? 'hit' : 'cmp') : ''));
    trace.push(['2', `${inc[1]}: quét lại từ đầu`, s.gridHit[1] >= 0 ? `thấy sau ${c}` : `${c} so sánh, không có`]);
    setTrace('Vết chạy (n = 8)');
    r.step({
      title: `Mã 2/8 (${inc[1]}): lại quét từ đầu`,
      note: (
        <p>
          Mã thứ hai lại quét existing từ đầu: vòng trong không nhớ gì từ lần trước. Tổng đã <b>{s.ops}</b> lần so sánh cho 2 mã.{' '}
          {cas === 'worst' ? 'Mỗi mã tốn đúng n = 8 lần.' : 'Dừng sớm khi thấy, nhưng trung bình vẫn tốn khoảng n/2.'}
        </p>
      ),
      code: 'import:@outer,@inner',
      log: log.app(`row 2: ${c} comparisons, total=${s.ops}`),
    });
    for (let i = 2; i < 8; i++) doRow(i);
    s.bMark = s.bMark.map(() => 'seen');
    s.aMark = EXIST.map(() => 'seen');
    trace.push(['3–8', '6 mã còn lại, mỗi mã quét lại', `tổng ${s.ops}`]);
    setTrace('Vết chạy (n = 8)');
    s.formula = cas === 'worst' ? 'f(n) = n × n = 64' : 'f(n) ≈ n × (n+1)/2 = 36';
    r.step({
      title: `Cả lô: ${s.ops} lần so sánh cho 8 mã`,
      note: (
        <>
          <p>
            8 mã × {cas === 'worst' ? '8' : 'trung bình 4,5'} lần so = <b>{s.ops}</b>. Lưới 8×8 {cas === 'worst' ? 'tô kín' : 'tô hơn nửa'}:
            số ô của lưới tăng theo <b>n²</b>. n gấp đôi thì lưới gấp bốn.
          </p>
          <p className="muted">
            Đây là lỗi O(n²) phổ biến nhất trong code backend: <code>list.contains</code>, <code>indexOf</code>, <code>find</code> nằm trong một
            vòng <code>for</code>. Đọc code thấy một vòng, chạy thật là hai.
          </p>
        </>
      ),
      code: 'import:@nested,@outer,@inner',
      log: log.warn(`8 codes → ${s.ops} comparisons`),
    });
  }

  if (algo === 'hashset') {
    const inc = s.rowB;
    s.aMark = EXIST.map(() => 'set');
    s.aLabel = 'HashSet: 8 mã đã băm vào bucket';
    s.ops = 8;
    trace.push(['1–8', 'băm 8 mã existing vào set', '8 thao tác']);
    setTrace('Vết chạy (n = 8)');
    r.step({
      title: 'Dựng hash set: 8 thao tác',
      note: (
        <>
          <p>
            Duyệt existing <b>một lần</b>, băm từng mã ra chỉ số bucket và cất vào set: 8 thao tác cho 8 mã, tức O(n). Từ giờ hỏi "mã x có
            không" không cần quét nữa: băm x ra đúng bucket rồi xem ở đó.
          </p>
          <p className="muted">
            Cách băm, va chạm, resize bên trong xem bài <a href="#/lesson/hash-table">Hash table</a>.
          </p>
        </>
      ),
      code: 'import:@hashset,@build',
      log: log.app('build set: 8 inserts'),
    });
    const probe = (i: number) => {
      const at = EXIST.indexOf(inc[i]);
      s.ops += 1;
      s.wireB = i;
      s.wireA = at;
      s.bMark = s.bMark.map((m, j) => (j < i ? 'seen' : j === i ? (at >= 0 ? 'hit' : 'cmp') : m));
      s.aMark = EXIST.map((_, j) => (j === at ? 'hit' : 'set'));
      return at;
    };
    let at = probe(0);
    trace.push(['9', `set.has(${inc[0]})`, at >= 0 ? 'CÓ' : 'không']);
    setTrace('Vết chạy (n = 8)');
    r.step({
      title: `Tra mã 1 (${inc[0]}): 1 bước, ${at >= 0 ? 'có' : 'không có'}`,
      note: (
        <p>
          <code>set.has({inc[0]})</code>: băm {inc[0]} ra bucket, nhìn vào đó, xong. Không quan tâm set có 8 hay 8 triệu phần tử: trung bình chỉ
          một vài lần so sánh, tức <b>O(1)</b>. So với vòng lồng nhau phải quét {cas === 'worst' ? 8 : EXIST.indexOf(inc[0]) + 1} phần tử cho
          cùng câu hỏi.
        </p>
      ),
      code: 'import:@probe',
      log: at >= 0 ? log.ok(`has(${inc[0]}) = true`) : log.app(`has(${inc[0]}) = false`),
    });
    for (let i = 1; i < 8; i++) at = probe(i);
    s.wireB = -1;
    s.wireA = -1;
    s.bMark = s.bMark.map(() => 'seen');
    s.aMark = EXIST.map(() => 'set');
    trace.push(['10–16', '7 lần set.has còn lại', `tổng ${s.ops}`]);
    setTrace('Vết chạy (n = 8)');
    s.formula = 'f(n) = n (dựng) + n (tra) = 2n = 16';
    r.step({
      title: `Cả lô: ${s.ops} thao tác thay vì ${cas === 'worst' ? 64 : 36}`,
      note: (
        <p>
          Dựng set 8 + tra 8 = <b>16</b> thao tác. Công thức f(n) = 2n: n gấp 10 thì việc gấp 10, không phải gấp 100. Cái giá: set tốn thêm bộ
          nhớ tỉ lệ với n, và mỗi thao tác băm đắt hơn một phép so sánh chuỗi ngắn (vài chục ns so với vài ns).
        </p>
      ),
      code: 'import:@hashset,@build,@probe',
      log: log.ok(`8 codes → ${s.ops} ops`),
    });
  }

  if (algo === 'nplus1') {
    const inc = s.rowB;
    const send = (i: number) => {
      s.db = i + 1;
      s.ops = i + 1;
      s.wireB = i;
      s.bMark = s.bMark.map((m, j) => (j < i ? 'seen' : j === i ? 'cmp' : m));
    };
    for (const i of [0, 1]) {
      send(i);
      trace.push([String(i + 1), `SELECT EXISTS(… code='${inc[i]}')`, `${cas === 'worst' ? 'f' : 't'} · ~1 ms`]);
      setTrace('Vết chạy (n = 8)');
      r.step({
        title: `Query ${i + 1}/8: hỏi DB về ${inc[i]}`,
        note:
          i === 0 ? (
            <>
              <p>
                Không giữ danh sách trong RAM mà hỏi thẳng PostgreSQL cho từng mã. Bản thân DB tra rất nhanh nhờ index (B-tree, O(log n), vài
                chục µs). Nhưng mỗi câu là một <b>round-trip</b>: gửi qua mạng, DB parse, chạy, trả về: khoảng <b>0,5–1 ms</b> trong cùng data
                center.
              </p>
              <p className="muted">1 ms = 1.000.000 ns, gấp 100.000 lần một phép so sánh trong RAM (~10 ns).</p>
            </>
          ) : (
            <p>
              Mã thứ hai, lại một round-trip. Số thao tác chỉ là n (O(n), nghe rất ổn) nhưng <b>hằng số</b> của mỗi thao tác khổng lồ. Đây là
              mẫu <a href="#/lesson/n-plus-one">N+1 query</a>.
            </p>
          ),
        code: 'import:@dbloop,@query',
        log: log.app(`query #${i + 1}: 1 round-trip`),
      });
    }
    for (let i = 2; i < 8; i++) send(i);
    s.wireB = -1;
    s.bMark = s.bMark.map(() => 'seen');
    trace.push(['3–8', '6 query còn lại', `tổng ${s.db} query`]);
    setTrace('Vết chạy (n = 8)');
    s.formula = 'f(n) = n query × ~1 ms = 8 ms';
    r.step({
      title: '8 mã → 8 round-trip ≈ 8 ms',
      note: (
        <p>
          8 query ≈ <b>8 ms</b>. Cùng lô 8 mã, vòng lồng nhau trong RAM tốn 64 × 10 ns ≈ <b>0,6 µs</b>, nhanh hơn hơn chục nghìn lần. Big-O của
          N+1 (O(n)) "đẹp hơn" O(n²), nhưng Big-O bỏ hằng số; ở n nhỏ và vừa, hằng số mới là thứ quyết định.
        </p>
      ),
      code: 'import:@nplus1,@dbloop,@query',
      log: log.warn('8 codes → 8 round-trips ≈ 8 ms'),
    });
  }

  /* 4. Tổng kết demo → công thức */
  const f8 = opsOf(algo, 8, cas);
  r.step(
    {
      title: `Đếm được: f(n) cho ${A.name}`,
      note: (
        <>
          <p>
            Từ vết chạy với n = 8, viết số thao tác thành hàm của n:{' '}
            <b>
              {algo === 'linear'
                ? cas === 'worst'
                  ? 'f(n) = n'
                  : 'f(n) ≈ (n+1)/2'
                : algo === 'binary'
                  ? cas === 'worst'
                    ? 'f(n) = ⌊log₂ n⌋ + 1'
                    : 'f(n) ≈ log₂ n − 1'
                  : algo === 'nested'
                    ? cas === 'worst'
                      ? 'f(n) = n²'
                      : 'f(n) ≈ n(n+1)/2'
                    : algo === 'hashset'
                      ? 'f(n) = 2n'
                      : 'f(n) = n query'}
            </b>
            . Big-O chỉ giữ <b>số hạng tăng nhanh nhất</b> và bỏ hằng số: {A.big}.
          </p>
          <p>
            Bước tiếp theo: thay n = 10, 100, 1.000… vào f(n). Không cần chạy thật, chỉ cần nhân: đó là sức mạnh của việc đếm thao tác thay vì
            bấm giờ.
          </p>
        </>
      ),
      code: main,
      log: log.app(`f(8) = ${fmtInt(f8)}`),
    },
    (st) => {
      st.wireB = -1;
      st.wireA = -1;
    },
  );

  /* 5. Quy ra thời gian */
  r.step(
    {
      title: 'Quy đổi: 10 ns mỗi thao tác RAM, 1 ms mỗi query',
      note: (
        <>
          <p>
            CPU hiện đại chạy vài tỉ lệnh đơn giản mỗi giây, nhưng một "thao tác" của ta (so sánh hai chuỗi, băm một chuỗi, nhảy tới phần tử kế
            tiếp và thỉnh thoảng trượt cache) tốn nhiều lệnh. Ước lượng thận trọng và dễ nhớ: <b>~10⁸ thao tác/giây</b>, tức 10 ns mỗi thao tác.
          </p>
          <p>
            Một round-trip DB: <b>~1 ms</b>. Timeout của API (load balancer, gateway): <b>30 s</b>. Đường đỏ đứt trên biểu đồ là mốc đó. Cả hai
            trục theo thang log: trục ngang mỗi vạch gấp 10 lần, trục dọc mỗi vạch gấp 100 đến 1000 lần.
          </p>
        </>
      ),
      code: main,
      log: log.os('assume: 1 op ≈ 10 ns (1e8 op/s), 1 DB round-trip ≈ 1 ms, timeout 30 s'),
    },
    (st) => {
      st.phase = 'scale';
      st.table = { title: `Đo theo n · ${A.name}`, head: ['n', unit, 'thời gian', 'kết quả'], rows: [], hl: [] };
    },
  );

  /* 6. Tăng n */
  let crossed = false;
  let prev: { n: number; ops: number; sec: number } | null = null;
  for (const n of seq) {
    const ops = opsOf(algo, n, cas);
    const sec = secOf(algo, n, cas);
    const v = verdictOf(sec);
    s.pts.push({ n, ops, sec });
    s.curN = n;
    s.table = {
      title: `Đo theo n · ${A.name}`,
      head: ['n', unit, 'thời gian', 'kết quả'],
      rows: s.pts.map((p) => [fmtN(p.n), fmtInt(p.ops), fmtTime(p.sec), verdictOf(p.sec).text.split(' ')[0]]),
      hl: [s.pts.length - 1],
    };
    s.panel = [
      { k: 'n', v: fmtN(n) },
      { k: unit, v: fmtInt(ops), tone: A.tone },
      { k: 'thời gian ≈', v: fmtTime(sec), tone: v.tone },
      ...(prev ? [{ k: 'n ×10 → việc ×', v: dec(ops / prev.ops) }] : []),
    ];
    s.verdict = v;
    const ratio = prev ? ops / prev.ops : 0;
    const firstCross = sec > TIMEOUT && !crossed;
    if (sec > TIMEOUT) crossed = true;
    r.step({
      title: `n = ${fmtN(n)}: ${fmtInt(ops)} ${unit} ≈ ${fmtTime(sec)}`,
      note: (
        <>
          <p>
            Với n = <b>{fmtN(n)}</b>, {A.name} cần <b>{fmtInt(ops)}</b> {unit}, quy ra khoảng <b>{fmtTime(sec)}</b>.
            {prev && (
              <>
                {' '}
                n tăng 10 lần thì số thao tác tăng <b>{dec(ratio)} lần</b>
                {algo === 'binary'
                  ? ': chỉ thêm khoảng 3,3 bước, vì log₂ 10 ≈ 3,3.'
                  : algo === 'nested'
                    ? ': bình phương của 10.'
                    : ': tăng đúng theo n.'}
              </>
            )}
          </p>
          {n === 10 && (
            <p className="muted">
              Với 10 phần tử, cách nào cũng xong trong chớp mắt{algo === 'nplus1' ? ' (trừ N+1: đã 10 ms vì 10 round-trip)' : ''}. Đây là lý do code
              kém vẫn qua được unit test và môi trường dev với vài chục bản ghi.
            </p>
          )}
          {firstCross ? (
            <p>
              <b>Vượt timeout 30 s.</b> Gateway cắt request, client nhận 504 rồi thường <i>retry</i>: thêm một request y hệt chiếm CPU đúng lúc
              server đang quá tải. Ngưỡng này nằm khoảng n ≈{' '}
              {fmtN(algo === 'nplus1' ? TIMEOUT / DB_OP : Math.round(Math.sqrt(TIMEOUT / RAM_OP / (cas === 'worst' ? 1 : 0.5))))}.
            </p>
          ) : sec > TIMEOUT ? (
            <p>
              Đã quá timeout từ trước; request này không bao giờ trả lời được.{' '}
              {algo === 'nplus1'
                ? 'Mua máy mạnh hơn không giúp gì: thời gian là chờ mạng và DB, không phải CPU.'
                : 'Máy nhanh gấp đôi chỉ đẩy ngưỡng n lên √2 ≈ 1,4 lần, vì việc tăng theo n².'}
            </p>
          ) : sec > 0.2 ? (
            <p>
              Chưa timeout nhưng người dùng đã thấy chậm.{' '}
              {isLookup
                ? `Tệ hơn: đây là thời gian CPU cho MỘT request. 1.000 request/giây × ${fmtTime(sec)} = cần ${dec(1000 * sec)} lõi CPU chỉ để tìm.`
                : 'Request giữ một worker/connection suốt thời gian đó, các request khác phải xếp hàng.'}
            </p>
          ) : isLookup && sec > 1e-3 ? (
            <p className="muted">
              Nhanh với một request, nhưng nhân với tải: 1.000 request/giây × {fmtTime(sec)} = {dec(1000 * sec)} giây CPU mỗi giây, tức{' '}
              {dec(1000 * sec)} lõi chỉ để quét mảng.
            </p>
          ) : null}
        </>
      ),
      code: main,
      log: sec > TIMEOUT ? log.warn(`n=${fmtN(n)} → ${fmtTime(sec)} > 30s timeout (504)`) : log.app(`n=${fmtN(n)} → ${fmtInt(ops)} ops ≈ ${fmtTime(sec)}`),
    });
    prev = { n, ops, sec };
  }

  /* 7. Đọc biểu đồ log–log */
  const slope = algo === 'nested' ? 2 : algo === 'binary' ? 0 : 1;
  r.step(
    {
      title: 'Đọc biểu đồ: độ dốc chính là số mũ',
      note: (
        <>
          <p>
            Trên thang log–log, f(n) = c·n<sup>k</sup> thành một đường thẳng có <b>độ dốc k</b>: O(n) dốc 1 (n ×10 → thời gian ×10), O(n²) dốc 2
            (×10 → ×100), O(log n) gần như nằm ngang. Hằng số c chỉ <b>tịnh tiến</b> đường lên xuống, không đổi độ dốc.
          </p>
          <p>
            Đường của {A.name} dốc {slope === 0 ? 'gần 0' : slope}. Hai đường cùng dốc mà cách nhau xa (hash set và N+1 đều O(n)) là hai thuật
            toán cùng Big-O khác hằng số: N+1 chậm hơn khoảng 50.000 lần ở mọi n.
          </p>
        </>
      ),
      code: main,
      log: log.app(`slope ≈ ${slope} on log-log`),
    },
    (st) => {
      st.curN = 0;
      st.verdict = null;
      st.panel = [
        { k: 'O(log n)', v: 'dốc ≈ 0', tone: 'ok' },
        { k: 'O(n)', v: 'dốc 1: ×10 → ×10', tone: 'app' },
        { k: 'O(n²)', v: 'dốc 2: ×10 → ×100', tone: 'kernel' },
      ];
    },
  );

  /* 8. Bỏ hằng số, xấu nhất vs trung bình */
  const big = seq[seq.length - 1];
  const w = opsOf(algo, big, 'worst');
  const av = opsOf(algo, big, 'avg');
  r.step(
    {
      title: 'Vì sao bỏ hằng số, và vì sao xét trường hợp xấu nhất',
      note: (
        <>
          <p>
            Tại n = {fmtN(big)}: xấu nhất {fmtInt(w)}, trung bình {fmtInt(av)} {unit}
            {w !== av ? `, chênh khoảng ${dec(w / av)} lần` : ' (như nhau: cách này không dừng sớm được)'}. Chênh lệch kiểu "gấp 2" là{' '}
            <b>hằng số</b>: nó không đổi khi n tăng, nên Big-O bỏ đi. Trong khi đó n² với n tăng 10 lần lại chênh 100 lần, và tiếp tục nở ra.
          </p>
          <p>
            Lên kế hoạch thì dùng <b>trường hợp xấu nhất</b>: dữ liệu thật thường rơi đúng vào đó (mã mới chưa từng có, lô không có trùng), còn
            kẻ xấu thì cố tình gửi đúng input tệ nhất. Trường hợp tốt nhất (thấy ngay ô đầu) gần như vô nghĩa.
          </p>
        </>
      ),
      code: main,
      log: log.app(`worst=${fmtInt(w)} avg=${fmtInt(av)} at n=${fmtN(big)}`),
    },
    (st) => {
      st.panel = [
        { k: 'xấu nhất', v: fmtInt(w), tone: 'danger' },
        { k: 'trung bình', v: fmtInt(av), tone: A.tone },
        { k: 'Big-O', v: A.big },
      ];
    },
  );

  /* 9. So sánh tất cả tại nmax */
  r.step(
    {
      title: `Cả 5 cách tại n = ${fmtN(big)}`,
      note: (
        <>
          <p>
            Bảng dưới đặt 5 cách cạnh nhau ở n = {fmtN(big)} (trường hợp {cas === 'worst' ? 'xấu nhất' : 'trung bình'}). Hai câu hỏi khác nhau:
            tìm <b>một</b> mã (tuyến tính, nhị phân) và kiểm tra <b>cả lô</b> n mã (lồng nhau, hash set, N+1). Tra một mã bằng hash set chỉ tốn
            O(1); bảng tính cho cả lô gồm cả bước dựng set.
          </p>
          <p>
            {big >= 1e5
              ? 'Ở quy mô này, khác biệt giữa O(n) và O(n²) là "vài chục ms" với "hàng giờ": không phần cứng nào bù được.'
              : 'Ở n còn nhỏ thế này mọi cách trong RAM đều nhanh; hãy tăng "n lớn nhất" để thấy các đường tách xa nhau.'}
          </p>
        </>
      ),
      code: main,
      log: log.app(`compare all at n=${fmtN(big)}`),
    },
    (st) => {
      st.showAll = true;
      st.curN = big;
      st.table = {
        title: `So sánh tại n = ${fmtN(big)}`,
        head: ['cách', 'Big-O', 'thao tác', 'thời gian'],
        rows: ORDER.map((a) => [ALGO[a].name, ALGO[a].big, fmtInt(opsOf(a, big, cas)), fmtTime(secOf(a, big, cas))]),
        hl: [ORDER.indexOf(algo)],
      };
      st.panel = ORDER.filter((a) => a !== 'linear' && a !== 'binary').map((a) => ({
        k: ALGO[a].name,
        v: `${fmtTime(secOf(a, big, cas))} ${verdictOf(secOf(a, big, cas)).text.split(' ')[0]}`,
        tone: ALGO[a].tone,
      }));
      st.verdict = null;
    },
  );

  /* 10. N+1 vs O(n²) */
  const crossN = cas === 'worst' ? DB_OP / RAM_OP : (2 * DB_OP) / RAM_OP;
  r.step(
    {
      title: 'O(n) gọi DB còn tệ hơn O(n²) trong RAM',
      note: (
        <>
          <p>
            N+1 tốn n × 1 ms; vòng lồng nhau tốn {cas === 'worst' ? 'n²' : 'n²/2'} × 10 ns. Hai bên bằng nhau khi n ≈ <b>{fmtN(crossN)}</b>. Với
            mọi lô nhỏ hơn thế (gần như mọi lô thật), O(n) "đẹp" lại <b>chậm hơn</b> O(n²) "xấu": ở n = 1.000, N+1 mất 1 s còn lồng nhau chỉ{' '}
            {fmtTime(secOf('nested', 1000, cas))}.
          </p>
          <p>
            Bài học: Big-O so sánh <i>tốc độ tăng</i>, không so sánh thời gian ở một n cụ thể. Một lần I/O (mạng, đĩa) đắt bằng hàng trăm nghìn
            thao tác RAM. Cách đúng là gom thành <b>1 query</b>: <code>SELECT code FROM orders WHERE code = ANY($1)</code> với cả mảng mã, DB dùng
            index cho từng mã: 1 round-trip, vài chục ms cho 10.000 mã.
          </p>
        </>
      ),
      code: 'import:@nplus1,@query',
      log: log.warn(`N+1 slower than in-RAM O(n²) while n < ${fmtN(crossN)}`),
    },
    (st) => {
      st.table = {
        title: 'N+1 (DB) vs lồng nhau (RAM)',
        head: ['n', 'N+1: n × 1 ms', `lồng nhau: ${cas === 'worst' ? 'n²' : 'n²/2'} × 10 ns`, 'nhanh hơn'],
        rows: [100, 1000, 1e4, 1e5, 1e6].map((n) => {
          const a = secOf('nplus1', n, cas);
          const b = secOf('nested', n, cas);
          return [fmtN(n), fmtTime(a), fmtTime(b), a < b ? 'N+1' : a > b ? 'lồng nhau' : 'ngang'];
        }),
        hl: [],
      };
      st.panel = [
        { k: 'N+1', v: 'O(n), hằng số ~1 ms', tone: 'hw' },
        { k: 'Lồng nhau', v: 'O(n²), hằng số ~10 ns', tone: 'kernel' },
        { k: 'Điểm giao', v: `n ≈ ${fmtN(crossN)}` },
      ];
    },
  );

  /* 11. Bộ nhớ */
  r.step(
    {
      title: 'Còn một trục nữa: bộ nhớ',
      note: (
        <>
          <p>
            Big-O cũng đo <b>bộ nhớ phụ</b>. Tìm tuyến tính, nhị phân, lồng nhau: O(1) phụ, chỉ vài biến chỉ số. Hash set: <b>O(n)</b> phụ, mỗi mã
            còn tốn thêm con trỏ, hash, ô trống dự phòng. Với 1 triệu mã ngắn, set trong Go/Java chiếm cỡ <b>vài chục MB</b>; 100 triệu mã thì
            không còn nằm vừa RAM của một pod.
          </p>
          <p>
            Đó là đánh đổi kinh điển: <b>đổi bộ nhớ lấy thời gian</b>. Khi dữ liệu quá lớn cho RAM, ta để DB giữ cấu trúc tra nhanh trên đĩa (
            <a href="#/lesson/btree">B-tree index</a>, O(log n)) và gửi cả lô trong một query.
          </p>
        </>
      ),
      code: algo === 'hashset' || algo === 'nested' || algo === 'nplus1' ? 'import:@hashset,@build' : main,
      log: log.app('space: linear/binary/nested O(1) extra, hash set O(n) extra'),
    },
    (st) => {
      st.showAll = false;
      st.panel = [
        { k: 'Tuyến tính, nhị phân', v: 'O(1) phụ', tone: 'app' },
        { k: 'Lồng nhau', v: 'O(1) phụ', tone: 'kernel' },
        { k: 'Hash set', v: 'O(n) phụ', tone: 'dns' },
      ];
    },
  );

  /* 12. Đo thật */
  r.step({
    title: 'Kiểm chứng: đo ở 2–3 cỡ n rồi xem tỉ lệ',
    note: (
      <>
        <p>
          Không cần đoán. Benchmark cùng hàm ở n = 10.000 và 100.000: thời gian ×10 là O(n), ×100 là O(n²), gần như không đổi là O(log n) hoặc
          O(1). Công cụ: <code>go test -bench</code>, JMH (Java), BenchmarkDotNet (C#), criterion (Rust), <code>mitata</code>/<code>tinybench</code>{' '}
          (Node).
        </p>
        <p className="muted">
          Trên production, dấu hiệu O(n²) là p99 tăng vọt khi một khách hàng lớn gửi lô to, trong khi p50 vẫn đẹp. Profiler (pprof, async-profiler)
          sẽ chỉ thẳng vào <code>contains</code>/<code>indexOf</code> nằm trong vòng lặp.
        </p>
      </>
    ),
    code: main,
    log: log.app('benchmark at n=1e4, 1e5 → compare ratio'),
  });

  /* 13. Tổng kết */
  const last = s.pts[s.pts.length - 1];
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            {A.name} ({A.big}), trường hợp {cas === 'worst' ? 'xấu nhất' : 'trung bình'}: tại n = {fmtN(last.n)} tốn {fmtInt(last.ops)} {unit} ≈{' '}
            <b>{fmtTime(last.sec)}</b>
            {last.sec > TIMEOUT ? ', vượt xa timeout' : ''}. Ba điều cần mang theo: đếm thao tác thay vì đoán giây; nhìn tốc độ tăng chứ đừng nhìn n
            nhỏ; và một thao tác I/O đắt bằng 100.000 thao tác RAM.
          </p>
          <p>
            Thử đổi <b>Inputs</b>: chọn "Hai vòng lồng nhau" với n lớn nhất 10.000 (vẫn ổn) rồi 1.000.000 (hàng giờ); chọn "N+1" để thấy O(n) vượt
            timeout; đổi sang "trung bình" để thấy Big-O không đổi dù số thao tác giảm một nửa.
          </p>
        </>
      ),
      code: main,
      log: log.ok(`done: ${A.name} n=${fmtN(last.n)} → ${fmtTime(last.sec)}`),
    },
    (st) => {
      st.phase = 'wrap';
      st.curN = last.n;
      st.verdict = verdictOf(last.sec);
      st.table = {
        title: `Đo theo n · ${A.name}`,
        head: ['n', unit, 'thời gian', 'kết quả'],
        rows: st.pts.map((p) => [fmtN(p.n), fmtInt(p.ops), fmtTime(p.sec), verdictOf(p.sec).text.split(' ')[0]]),
        hl: [st.pts.length - 1],
      };
      st.panel = [
        { k: 'Cách', v: `${A.name} · ${A.big}`, tone: A.tone },
        { k: `n = ${fmtN(last.n)}`, v: fmtTime(last.sec), tone: verdictOf(last.sec).tone },
      ];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const PX0 = 545;
const PX1 = 920;
const PY0 = 84;
const PY1 = 340;
const LOGN0 = 1;
const LOGN1 = 7;
const LOGT0 = -8;
const LOGT1 = 6;
const lx = (n: number) => PX0 + ((Math.log10(n) - LOGN0) / (LOGN1 - LOGN0)) * (PX1 - PX0);
const ly = (sec: number) => {
  const v = Math.min(LOGT1, Math.max(LOGT0, Math.log10(Math.max(sec, 1e-12))));
  return PY1 - ((v - LOGT0) / (LOGT1 - LOGT0)) * (PY1 - PY0);
};

function curve(a: Algo, c: Case) {
  const pts: string[] = [];
  for (let i = 0; i <= 48; i++) {
    const n = 10 ** (LOGN0 + ((LOGN1 - LOGN0) * i) / 48);
    const ops = a === 'binary' ? (c === 'worst' ? Math.log2(n) + 1 : Math.max(1, Math.log2(n) - 1)) : opsOf(a, n, c);
    const sec = ops * (a === 'nplus1' ? DB_OP : RAM_OP);
    pts.push(`${lx(n).toFixed(1)},${ly(sec).toFixed(1)}`);
  }
  return `M${pts.join(' L')}`;
}

const CELL_W = 42;
const CELL_GAP = 6;
const ROW_X = 40;

function markStyle(m: string, base: Tone): { tone: Tone; fill: string; width: number; op: number } {
  switch (m) {
    case 'cmp':
      return { tone: 'kernel', fill: 'var(--tone-bg)', width: 2.5, op: 1 };
    case 'hit':
      return { tone: 'ok', fill: 'var(--tone-bg)', width: 2.5, op: 1 };
    case 'seen':
      return { tone: 'muted', fill: 'transparent', width: 1.2, op: 0.55 };
    case 'off':
      return { tone: 'muted', fill: 'transparent', width: 1, op: 0.3 };
    case 'set':
      return { tone: 'dns', fill: 'var(--tone-bg)', width: 1.5, op: 1 };
    default:
      return { tone: base, fill: 'var(--tone-bg)', width: 1.3, op: 1 };
  }
}

function CellRow({ y, items, marks, base, label }: { y: number; items: string[]; marks: string[]; base: Tone; label: string }) {
  return (
    <g>
      <Label x={ROW_X} y={y - 8} size={12} tone="muted">
        {label}
      </Label>
      {items.map((it, i) => {
        const st = markStyle(marks[i] ?? '', base);
        return (
          <g key={i} className={`tone-${st.tone}`} opacity={st.op}>
            <rect
              x={ROW_X + i * (CELL_W + CELL_GAP)}
              y={y}
              width={CELL_W}
              height={30}
              rx={6}
              style={{ fill: st.fill, stroke: 'var(--tone)', strokeWidth: st.width, transition: 'all .3s' }}
            />
            <text x={ROW_X + i * (CELL_W + CELL_GAP) + CELL_W / 2} y={y + 19.5} textAnchor="middle" fontSize={12} className="mono">
              {it}
            </text>
          </g>
        );
      })}
    </g>
  );
}

const cx = (i: number) => ROW_X + i * (CELL_W + CELL_GAP) + CELL_W / 2;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const algo = (String(inputs.algo ?? 'nested') as Algo) in ALGO ? (String(inputs.algo ?? 'nested') as Algo) : 'nested';
  const cas: Case = inputs.case === 'avg' ? 'avg' : 'worst';
  const A = ALGO[algo];
  const yA = 100;
  const yB = algo === 'nplus1' ? 190 : 180;

  return (
    <Stage label="Big-O: số thao tác và thời gian khi n tăng">
      <Label x={20} y={30} size={18} weight={700}>
        {A.name} · {A.big}
      </Label>
      <Label x={940} y={30} size={14} anchor="end" tone="muted">
        {cas === 'worst' ? 'trường hợp xấu nhất' : 'trường hợp trung bình'} · 1 thao tác ≈ 10 ns · 1 query ≈ 1 ms
      </Label>

      {/* Demo n = 8 */}
      <Box x={20} y={48} w={440} h={240} title="Chạy tay với n = 8" tone={A.tone} dim={s.phase !== 'demo' && s.phase !== 'intro'} />
      {s.phase === 'intro' && (
        <Label x={240} y={175} anchor="middle" size={15} tone="muted">
          bấm ▶ để bắt đầu đếm thao tác
        </Label>
      )}
      {s.phase !== 'intro' && (
        <g opacity={s.phase === 'demo' ? 1 : 0.45}>
          {s.rowA.length > 0 && <CellRow y={yA} items={s.rowA} marks={s.aMark} base="muted" label={s.aLabel} />}
          {algo === 'binary' &&
            s.lo >= 0 &&
            s.rowA.map((_, i) => {
              const tags = [i === s.lo && 'lo', i === s.mid && 'mid', i === s.hi && 'hi'].filter(Boolean).join(',');
              return tags ? (
                <text key={i} x={cx(i)} y={yA + 46} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
                  {tags}
                </text>
              ) : null;
            })}
          {algo === 'nplus1' && (
            <>
              <Box x={300} y={82} w={150} h={64} title="PostgreSQL" sub="orders (có index)" tone="hw" active={s.wireB >= 0} />
              <Label x={ROW_X} y={108} size={13}>
                mỗi mã = 1 round-trip
              </Label>
              <Label x={ROW_X} y={130} size={13} tone="muted">
                ≈ 1 ms qua mạng
              </Label>
              {s.wireB >= 0 && <Wire from={[cx(s.wireB), yB - 2]} to={[372, 148]} tone="hw" arrow="end" active />}
            </>
          )}
          {s.rowB.length > 0 && <CellRow y={yB} items={s.rowB} marks={s.bMark} base="app" label={s.bLabel} />}
          {algo === 'hashset' && s.wireB >= 0 && s.wireA >= 0 && (
            <Wire from={[cx(s.wireB), yB - 2]} to={[cx(s.wireA), yA + 32]} tone="ok" arrow="end" active />
          )}
          <Label x={ROW_X} y={250} size={22} weight={700} mono tone={A.tone}>
            {fmtInt(s.ops)} {s.opsUnit}
          </Label>
          {s.formula && (
            <Label x={ROW_X} y={274} size={12} tone="muted" mono>
              {s.formula}
            </Label>
          )}
          {algo === 'nested' && s.grid.length === 8 && (
            <g>
              {Array.from({ length: 64 }).map((_, k) => {
                const i = Math.floor(k / 8);
                const j = k % 8;
                const filled = j < s.grid[i];
                const hit = s.gridHit[i] === j && filled;
                return (
                  <rect
                    key={k}
                    x={364 + j * 8}
                    y={212 + i * 8}
                    width={7}
                    height={7}
                    className={`tone-${hit ? 'ok' : filled ? 'kernel' : 'muted'}`}
                    style={{ fill: filled ? 'var(--tone)' : 'transparent', stroke: 'var(--tone)', strokeWidth: 0.6, opacity: filled ? 0.85 : 0.4 }}
                  />
                );
              })}
            </g>
          )}
        </g>
      )}

      {/* Biểu đồ */}
      <Box x={480} y={48} w={460} h={330} title="Thời gian theo n (thang log–log)" tone="muted" />
      <line x1={PX0} y1={PY1} x2={PX1} y2={PY1} style={{ stroke: 'var(--line-2)' }} />
      <line x1={PX0} y1={PY0} x2={PX0} y2={PY1} style={{ stroke: 'var(--line-2)' }} />
      {[
        [1e-8, '10 ns'],
        [1e-6, '1 µs'],
        [1e-3, '1 ms'],
        [1, '1 s'],
        [3600, '1 giờ'],
        [86400, '1 ngày'],
      ].map(([v, t]) => (
        <g key={t as string}>
          <line x1={PX0} x2={PX1} y1={ly(v as number)} y2={ly(v as number)} style={{ stroke: 'var(--line-2)', strokeDasharray: '2 5', opacity: 0.7 }} />
          <text x={PX0 - 5} y={ly(v as number) + 4} textAnchor="end" fontSize={10.5} className="mono" style={{ fill: 'var(--muted)' }}>
            {t}
          </text>
        </g>
      ))}
      {SEQ.map((n) => (
        <text key={n} x={lx(n)} y={PY1 + 15} textAnchor="middle" fontSize={10.5} className="mono" style={{ fill: 'var(--muted)' }}>
          {n >= 1e6 ? `${n / 1e6}M` : n >= 1e3 ? `${n / 1e3}k` : n}
        </text>
      ))}
      <text x={PX1} y={PY1 + 31} textAnchor="end" fontSize={11} style={{ fill: 'var(--muted)' }}>
        n (số phần tử) →
      </text>
      {/* Timeout */}
      <line x1={PX0} x2={PX1} y1={ly(TIMEOUT)} y2={ly(TIMEOUT)} className="tone-danger" style={{ stroke: 'var(--tone)', strokeWidth: 1.8, strokeDasharray: '7 4' }} />
      <Label x={PX0 + 6} y={ly(TIMEOUT) + 15} size={12} tone="danger">
        timeout API 30 s
      </Label>
      {/* Đường cong */}
      {ORDER.map((a) => {
        const sel = a === algo;
        const strong = sel || s.showAll;
        return (
          <path
            key={a}
            d={curve(a, cas)}
            className={`tone-${ALGO[a].tone}`}
            style={{
              fill: 'none',
              stroke: 'var(--tone)',
              strokeWidth: sel ? 3 : strong ? 2 : 1.2,
              opacity: strong ? 1 : 0.3,
              strokeDasharray: strong ? undefined : '4 4',
            }}
          />
        );
      })}
      {/* Chú thích đường */}
      <rect x={PX0 + 3} y={88} width={178} height={78} rx={6} style={{ fill: 'var(--bg)', opacity: 0.85 }} />
      {ORDER.slice()
        .reverse()
        .map((a, i) => (
          <g key={a} className={`tone-${ALGO[a].tone}`}>
            <line x1={PX0 + 8} x2={PX0 + 26} y1={98 + i * 15} y2={98 + i * 15} style={{ stroke: 'var(--tone)', strokeWidth: a === algo ? 3 : 2 }} />
            <text x={PX0 + 31} y={102 + i * 15} fontSize={11} fontWeight={a === algo ? 700 : 400} style={{ fill: 'var(--text)' }}>
              {ALGO[a].big} {ALGO[a].name.toLowerCase()}
            </text>
          </g>
        ))}
      {/* Điểm đo */}
      {(s.showAll ? ORDER.map((a) => ({ a, n: s.curN, sec: secOf(a, s.curN, cas) })) : s.pts.map((p) => ({ a: algo, n: p.n, sec: p.sec }))).map(
        (p) =>
          p.n > 0 && (
            <circle
              key={`${p.a}-${p.n}`}
              cx={lx(p.n)}
              cy={ly(p.sec)}
              r={p.n === s.curN ? 6 : 4}
              className={`tone-${p.sec > TIMEOUT ? 'danger' : ALGO[p.a].tone}`}
              style={{ fill: p.n === s.curN ? 'var(--tone)' : 'var(--bg)', stroke: 'var(--tone)', strokeWidth: 2 }}
            />
          ),
      )}
      {s.curN > 0 && <line x1={lx(s.curN)} x2={lx(s.curN)} y1={PY0} y2={PY1} style={{ stroke: 'var(--muted)', strokeDasharray: '3 4', opacity: 0.6 }} />}

      {/* Bảng */}
      <Html x={20} y={300} w={440} h={232}>
        <MiniTable
          title={s.table.title || 'Vết chạy'}
          head={s.table.head.length ? s.table.head : ['#', 'việc', 'kết quả']}
          rows={s.table.rows}
          highlight={s.table.hl}
          tone={A.tone}
          empty="(chưa có)"
        />
      </Html>

      {/* Bảng số */}
      <Html x={480} y={390} w={460} h={142}>
        <div className={`minitable tone-${A.tone}`} style={{ padding: '8px 12px', fontSize: 13 }}>
          {s.panel.map((p, i) => (
            <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, lineHeight: '22px' }}>
              <span style={{ color: 'var(--muted)' }}>{p.k}</span>
              <b className="mono" style={{ color: p.tone ? `var(--c-${p.tone})` : undefined }}>
                {p.v}
              </b>
            </div>
          ))}
          {s.verdict && (
            <div style={{ marginTop: 4, fontWeight: 700, color: `var(--c-${s.verdict.tone})` }}>{s.verdict.text}</div>
          )}
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần Big-O?</h2>
      <p>
        Code chạy ngon với 100 bản ghi trên máy dev, lên production với 1 triệu bản ghi thì treo. Lý do hiếm khi là "máy yếu", mà là{' '}
        <b>tốc độ tăng</b> của khối lượng việc: n tăng 1.000 lần thì việc tăng 1.000 lần (chấp nhận được) hay 1.000.000 lần (thảm hoạ)? Big-O là
        ngôn ngữ để nói và ước lượng điều đó <i>trước khi</i> chạy, chỉ bằng cách đọc code.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>Đếm thao tác</b> cơ bản (so sánh, phép băm, một lượt vòng lặp, một query) thành hàm f(n) của kích thước đầu vào n.
        </li>
        <li>
          <b>Giữ số hạng tăng nhanh nhất, bỏ hằng số</b>: f(n) = 3n² + 50n + 7 thành O(n²). Lý do: khi n lớn, n² lấn át mọi thứ còn lại, còn hằng
          số chỉ phụ thuộc máy và ngôn ngữ.
        </li>
        <li>
          <b>Mặc định nói về trường hợp xấu nhất</b>. Trung bình hữu ích khi dữ liệu thật sự ngẫu nhiên; trường hợp tốt nhất gần như không dùng để
          lập kế hoạch.
        </li>
        <li>
          <b>Vòng lặp lồng nhau nhân với nhau</b>, các bước nối tiếp cộng với nhau. Một vòng lặp gọi <code>contains</code>/<code>indexOf</code>/
          <code>includes</code> trên list là hai vòng lồng nhau.
        </li>
        <li>
          <b>Bộ nhớ cũng có Big-O</b>: hash set tốn O(n) bộ nhớ phụ để đổi lấy tra cứu O(1).
        </li>
      </ul>

      <h2>Bảng quy đổi nên thuộc</h2>
      <p>Giả định ~10⁸ thao tác đơn giản/giây (10 ns mỗi thao tác), thời gian xử lý n phần tử:</p>
      <table>
        <thead>
          <tr>
            <th>Độ phức tạp</th>
            <th>Ví dụ backend</th>
            <th>n = 1.000</th>
            <th>n = 1 triệu</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>O(1)</td>
            <td>tra hash map, đọc phần tử mảng theo chỉ số</td>
            <td>10 ns</td>
            <td>10 ns</td>
          </tr>
          <tr>
            <td>O(log n)</td>
            <td>tìm nhị phân, tra B-tree index</td>
            <td>~0,1 µs</td>
            <td>~0,2 µs</td>
          </tr>
          <tr>
            <td>O(n)</td>
            <td>quét một lượt, dựng hash set</td>
            <td>10 µs</td>
            <td>10 ms</td>
          </tr>
          <tr>
            <td>O(n log n)</td>
            <td>sắp xếp, merge join</td>
            <td>~0,1 ms</td>
            <td>~0,2 s</td>
          </tr>
          <tr>
            <td>O(n²)</td>
            <td>vòng lồng nhau, contains trong for</td>
            <td>10 ms</td>
            <td>~2,8 giờ</td>
          </tr>
          <tr>
            <td>O(2ⁿ)</td>
            <td>thử mọi tập con</td>
            <td>không bao giờ xong</td>
            <td>không bao giờ xong</td>
          </tr>
        </tbody>
      </table>
      <p>
        Mẹo ước lượng nhanh: trong 1 giây làm được ~10⁸ thao tác. O(n²) chịu được tới n ≈ 10⁴, O(n log n) tới vài triệu, O(n) tới khoảng 10⁸.
      </p>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>"O(n) luôn nhanh hơn O(n²)".</b> Sai ở n nhỏ, và sai hẳn khi hằng số khác nhau cỡ 10⁵ như N+1 query (1 ms) so với so sánh trong RAM
          (10 ns). Big-O nói về tốc độ tăng, không phải thời gian tuyệt đối.
        </li>
        <li>
          <b>Vòng lặp ẩn.</b> <code>list.contains</code>, <code>array.includes</code>, <code>indexOf</code>, <code>list.remove(0)</code>, nối chuỗi
          trong vòng lặp ở một số ngôn ngữ, <code>ORDER BY</code> không có index… đều là O(n) núp sau một lời gọi.
        </li>
        <li>
          <b>Test với dữ liệu nhỏ.</b> 50 bản ghi thì O(n²) và O(n) đều xong dưới 1 ms. Hãy test thêm ở cỡ dữ liệu production, hoặc ít nhất đo ở hai
          cỡ để xem tỉ lệ.
        </li>
        <li>
          <b>Nghĩ tìm nhị phân dùng được mọi lúc.</b> Nó cần dữ liệu đã sắp xếp; sắp xếp tốn O(n log n). Chỉ đáng khi sắp một lần, tra nhiều lần.
        </li>
        <li>
          <b>Quên bộ nhớ.</b> Đổi O(n²) lấy O(n) bằng hash set là đúng, nhưng 100 triệu phần tử trong một map có thể làm pod bị OOM-kill.
        </li>
        <li>
          <b>Nghĩ hash map luôn O(1).</b> Đó là trung bình. Hàm băm tồi hoặc input bị cố ý làm va chạm sẽ biến nó thành O(n): xem{' '}
          <a href="#/lesson/hash-table">Hash table</a>.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          <b>Database.</b> Không có index, <code>WHERE code = $1</code> là quét toàn bảng O(n); có <a href="#/lesson/indexing">index B-tree</a> thì
          O(log n). Hash join, merge join, nested loop join trong <a href="#/lesson/join-algorithms">thuật toán join</a> chính là bài toán "lô mã nào
          đã có" ở quy mô bảng. <code>EXPLAIN ANALYZE</code> cho thấy DB chọn cách nào và mất bao lâu.
        </li>
        <li>
          <b>N+1 query.</b> Vòng lặp gọi DB/HTTP cho từng phần tử là O(n) round-trip. Gom thành một query (<code>= ANY($1)</code>, <code>IN (…)</code>,
          JOIN) hoặc batch. Xem <a href="#/lesson/n-plus-one">N+1 query</a>.
        </li>
        <li>
          <b>Cấu trúc dữ liệu đúng việc.</b> Kiểm tra "có trong tập không" → hash set; cần thứ tự, khoảng → cây/B-tree; top-k → heap (
          <a href="#/lesson/heap-topk">Heap & top-k</a>).
        </li>
      </ul>
      <pre>
        <code>{`# Đo tỉ lệ thời gian ở hai cỡ n
go test -bench=Existing -benchtime=3x ./...      # Go
dotnet run -c Release   # BenchmarkDotNet, [Params(10_000, 100_000)]
cargo bench             # criterion
# Tìm vòng lặp nóng trên production
go tool pprof http://localhost:6060/debug/pprof/profile?seconds=30
asprof -d 30 -f flame.html <pid>                 # async-profiler (Java)
# Xem DB quét hay dùng index
EXPLAIN ANALYZE SELECT 1 FROM orders WHERE code = 'D-260';`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'big-o',
  section: 'dsa',
  order: 801,
  level: 'Fresher',
  title: 'Độ phức tạp thuật toán: Big-O khi dữ liệu tăng 1000 lần',
  short: 'Big-O',
  summary:
    'Đếm số thao tác của tìm tuyến tính, tìm nhị phân, hai vòng lặp lồng nhau khi n tăng: vì sao code chạy tốt với 100 bản ghi lại treo với 1 triệu.',
  code: [
    { name: 'lookup', lang: 'go', source: '', variants: LOOKUP, caption: 'Tìm một mã: tuyến tính O(n) và nhị phân O(log n)' },
    { name: 'import', lang: 'go', source: '', variants: IMPORT, caption: 'Kiểm tra cả lô: lồng nhau O(n²), hash set O(n), N+1 query' },
  ],
  inputs: [
    {
      key: 'algo',
      label: 'Cách làm',
      type: 'select',
      options: [
        { value: 'linear', label: 'Tìm 1 mã: tuyến tính O(n)' },
        { value: 'binary', label: 'Tìm 1 mã: nhị phân O(log n)' },
        { value: 'nested', label: 'Cả lô: hai vòng lồng nhau O(n²)' },
        { value: 'hashset', label: 'Cả lô: hash set O(n)' },
        { value: 'nplus1', label: 'Cả lô: N+1 query DB O(n)' },
      ],
    },
    {
      key: 'nmax',
      label: 'n lớn nhất (thang log)',
      type: 'select',
      options: [
        { value: '10000', label: '10.000' },
        { value: '1000000', label: '1.000.000' },
        { value: '10000000', label: '10.000.000' },
      ],
    },
    {
      key: 'case',
      label: 'Dữ liệu',
      type: 'select',
      options: [
        { value: 'worst', label: 'Xấu nhất: mã chưa có' },
        { value: 'avg', label: 'Trung bình: mã có, vị trí bất kỳ' },
      ],
    },
  ],
  defaults: { algo: 'nested', nmax: '1000000', case: 'worst' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Tìm tuyến tính O(n)' },
    { tone: 'ok', label: 'Tìm nhị phân O(log n) / tìm thấy' },
    { tone: 'kernel', label: 'Lồng nhau O(n²) / đang so' },
    { tone: 'dns', label: 'Hash set O(n)' },
    { tone: 'hw', label: 'N+1 query DB' },
    { tone: 'danger', label: 'Timeout 30 s' },
  ],
};

export default lesson;
