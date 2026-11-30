import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type StageKey = 'parse' | 'rewrite' | 'plan' | 'exec' | 'analyze';
type StatsMode = 'none' | 'class' | 'mcv' | 'hist' | 'cust';

interface CostItem {
  label: string;
  cost: number;
  win?: boolean;
}

interface PlanRow {
  depth: number;
  node: string;
  cost: number;
  est: number;
  act: number | null;
  loops: number | null;
  hl?: boolean;
}

interface S {
  stage: StageKey | null;
  passed: StageKey[];
  statsMode: StatsMode;
  /** Thống kê planner đang dùng là bản mới (sau ANALYZE) hay bản cũ. */
  fresh: boolean;
  costs: { title: string; items: CostItem[]; foot: string } | null;
  plan: PlanRow[] | null;
  planTitle: string;
  msg: string;
  msgTone: Tone;
  clock: string | null;
}

/* Số liệu của ví dụ (làm tròn cho dễ nhìn) */
const N = 1_000_000; // hàng trong orders sau khi nạp
const PAGES = 10_000; // trang heap hiện tại của orders
const CUST_N = 50_000;
const CUST_PAGES = 500;
const VN = 10_000; // ước lượng customers.country = 'VN'
const VN_ACT = 9_987;
const PENDING_ACT = 600_800;
const JOIN_ACT = 119_950;

const STALE_MCV: [string, number][] = [
  ['shipped', 0.7],
  ['delivered', 0.25],
  ['cancelled', 0.048],
  ['pending', 0.002],
];
const FRESH_MCV: [string, number][] = [
  ['pending', 0.6008],
  ['shipped', 0.28],
  ['delivered', 0.1],
  ['cancelled', 0.0192],
];
const HIST = [0, 40, 90, 150, 220, 300, 420, 600, 1000, 1600, 20000];

/* Mô hình chi phí đơn giản hoá (cùng công thức với file code planner) */
const SEQ = 1;
const RND = 4;
const CT = 0.01;
const CI = 0.005;
const CO = 0.0025;
const LOOKUP = 0.35; // một lần tra customers_pkey, giả định trang index đã nằm trong cache
const CUST_SORTED = 1800; // quét toàn bộ customers theo thứ tự khoá chính

const seqCost = PAGES * SEQ + N * (CT + CO);
const idxCost = (e: number) => (e / 300 + e) * RND + e * (CI + CT);
const bmpCost = (e: number) => {
  const p = PAGES * (1 - Math.exp(-e / PAGES));
  const per = RND - (RND - SEQ) * Math.sqrt(p / PAGES);
  return (e / 300) * RND + p * per + e * (CI + CT + CO);
};
const custSeq = CUST_PAGES * SEQ + CUST_N * (CT + CO);
const nlCost = (oc: number, or: number) => oc + or * LOOKUP;
const hashCost = (oc: number, or: number) =>
  or < VN ? custSeq + oc + or * 0.02 + VN * 0.0125 : oc + custSeq + VN * 0.02 + or * 0.0125;
const sortCost = (r: number) => r * Math.log2(Math.max(2, r)) * 2 * CO;
const mergeCost = (oc: number, or: number) => oc + sortCost(or) + CUST_SORTED + (or + CUST_N) * CO;

const fmt = (n: number) => Math.round(n).toLocaleString('vi-VN');

const SQL = `-- 02:00 nạp lô 600.000 đơn "pending" chuyển từ hệ thống cũ
COPY orders FROM '/data/legacy_orders.csv' WITH (FORMAT csv);

-- 02:01 job báo cáo chạy truy vấn này
EXPLAIN (ANALYZE, BUFFERS)
SELECT c.name, o.total
FROM orders o
JOIN customers c ON c.id = o.customer_id
WHERE o.status = 'pending'
  AND c.country = 'VN';

-- Planner lấy thống kê ở đâu?
SELECT reltuples, relpages FROM pg_class WHERE relname = 'orders';
SELECT n_distinct, most_common_vals, most_common_freqs, histogram_bounds
FROM pg_stats WHERE tablename = 'orders' AND attname = 'status';

-- Thống kê đã cũ chưa?
SELECT last_analyze, last_autoanalyze, n_mod_since_analyze
FROM pg_stat_user_tables WHERE relname = 'orders';

-- Lấy mẫu lại, ghi vào pg_statistic
ANALYZE orders;
`;

const PLANNER: CodeFile['variants'] = {
  go: {
    file: 'planner.go',
    source: `const SeqPage, RandomPage = 1.0, 4.0 // seq_page_cost, random_page_cost
const CPUTuple, CPUIndex, CPUOp = 0.01, 0.005, 0.0025

func tableRows(t *Table) float64 { «rows»
	// reltuples/relpages chụp lúc ANALYZE; số trang hiện tại đọc từ file «rows»
	return t.RelTuples / t.RelPages * t.CurrentPages «rows»
} «rows»
func eqSelectivity(st *Stats, v string) float64 { // WHERE col = v «eq»
	if f, ok := st.MCV[v]; ok { «eq»
		return f // có trong MCV: dùng tần suất đã đo «eq»
	} «eq»
	rest := 1 - sum(st.MCFreqs) - st.NullFrac «eq»
	return rest / (st.NDistinct - float64(len(st.MCV))) «eq»
} «eq»
func rangeSelectivity(st *Stats, x float64) float64 { // WHERE col > x «range»
	b := st.HistogramBounds // mỗi khoảng chứa số hàng như nhau «range»
	i := bucketOf(b, x) «range»
	frac := (x - b[i]) / (b[i+1] - b[i]) // nội suy tuyến tính trong khoảng «range»
	return 1 - (float64(i)+frac)/float64(len(b)-1) «range»
} «range»
func seqScan(t *Table) float64 { return t.Pages*SeqPage + t.Rows*(CPUTuple+CPUOp) } «scan»
func indexScan(est float64) float64 { // mỗi hàng: 1 lần nhảy ngẫu nhiên vào heap «scan»
	return (est/300+est)*RandomPage + est*(CPUIndex+CPUTuple) «scan»
} «scan»
func bitmapScan(t *Table, est float64) float64 { // gom TID theo trang, đọc heap theo thứ tự «scan»
	pages := t.Pages * (1 - math.Exp(-est/t.Pages)) «scan»
	perPage := RandomPage - (RandomPage-SeqPage)*math.Sqrt(pages/t.Pages) «scan»
	return est/300*RandomPage + pages*perPage + est*(CPUIndex+CPUTuple+CPUOp) «scan»
} «scan»
func joinRows(outer, inner Rel, ndOuter, ndInner float64) float64 { «join-rows»
	return outer.Rows * inner.Rows / math.Max(ndOuter, ndInner) «join-rows»
} «join-rows»
func joinCost(method string, outer, inner Rel) float64 { «join-cost»
	switch method { «join-cost»
	case "nested_loop": // tra inner một lần cho MỖI hàng outer «join-cost»
		return outer.Cost + outer.Rows*inner.LookupCost «join-cost»
	case "hash": // inner = bên nhỏ hơn, dựng bảng băm «join-cost»
		return outer.Cost + inner.Cost + inner.Rows*0.02 + outer.Rows*0.0125 «join-cost»
	default: // merge: hai bên phải sắp theo khoá join «join-cost»
		return outer.Cost + sortCost(outer.Rows) + inner.SortedCost + (outer.Rows+inner.Rows)*CPUOp «join-cost»
	} «join-cost»
} «join-cost»
// plan(): thử mọi cách quét × cách join × thứ tự bảng, lấy rẻ nhất theo ƯỚC LƯỢNG
`,
  },
  node: {
    file: 'planner.ts',
    source: `const SEQ_PAGE = 1.0, RANDOM_PAGE = 4.0;            // seq_page_cost, random_page_cost
const CPU_TUPLE = 0.01, CPU_INDEX = 0.005, CPU_OP = 0.0025;

function tableRows(t: Table): number { «rows»
  // reltuples/relpages chụp lúc ANALYZE; số trang hiện tại đọc từ file «rows»
  return (t.reltuples / t.relpages) * t.currentPages; «rows»
} «rows»
function eqSelectivity(st: Stats, value: string): number { // WHERE col = value «eq»
  const i = st.mostCommonVals.indexOf(value); «eq»
  if (i >= 0) return st.mostCommonFreqs[i];      // có trong MCV: dùng tần suất đã đo «eq»
  const rest = 1 - sum(st.mostCommonFreqs) - st.nullFrac; «eq»
  return rest / (st.nDistinct - st.mostCommonVals.length); «eq»
} «eq»
function rangeSelectivity(st: Stats, x: number): number { // WHERE col > x «range»
  const b = st.histogramBounds;                  // mỗi khoảng chứa số hàng như nhau «range»
  const i = bucketOf(b, x); «range»
  const frac = (x - b[i]) / (b[i + 1] - b[i]);   // nội suy tuyến tính trong khoảng «range»
  return 1 - (i + frac) / (b.length - 1); «range»
} «range»
const seqScan = (t: Table) => t.pages * SEQ_PAGE + t.rows * (CPU_TUPLE + CPU_OP); «scan»
const indexScan = (est: number) =>               // mỗi hàng: 1 lần nhảy ngẫu nhiên vào heap «scan»
  (est / 300 + est) * RANDOM_PAGE + est * (CPU_INDEX + CPU_TUPLE); «scan»
function bitmapScan(t: Table, est: number): number { // gom TID theo trang, đọc heap theo thứ tự «scan»
  const pages = t.pages * (1 - Math.exp(-est / t.pages)); «scan»
  const perPage = RANDOM_PAGE - (RANDOM_PAGE - SEQ_PAGE) * Math.sqrt(pages / t.pages); «scan»
  return (est / 300) * RANDOM_PAGE + pages * perPage + est * (CPU_INDEX + CPU_TUPLE + CPU_OP); «scan»
} «scan»
const joinRows = (outer: Rel, inner: Rel, ndOuter: number, ndInner: number) => «join-rows»
  (outer.rows * inner.rows) / Math.max(ndOuter, ndInner); «join-rows»
function joinCost(method: JoinMethod, outer: Rel, inner: Rel): number { «join-cost»
  switch (method) { «join-cost»
    case "nested_loop": // tra inner một lần cho MỖI hàng outer «join-cost»
      return outer.cost + outer.rows * inner.lookupCost; «join-cost»
    case "hash":        // inner = bên nhỏ hơn, dựng bảng băm «join-cost»
      return outer.cost + inner.cost + inner.rows * 0.02 + outer.rows * 0.0125; «join-cost»
    case "merge":       // hai bên phải sắp theo khoá join «join-cost»
      return outer.cost + sortCost(outer.rows) + inner.sortedCost + (outer.rows + inner.rows) * CPU_OP; «join-cost»
  } «join-cost»
} «join-cost»
// plan(): thử mọi cách quét × cách join × thứ tự bảng, lấy rẻ nhất theo ƯỚC LƯỢNG
`,
  },
  java: {
    file: 'Planner.java',
    source: `static final double SEQ_PAGE = 1.0, RANDOM_PAGE = 4.0;           // seq_page_cost, random_page_cost
static final double CPU_TUPLE = 0.01, CPU_INDEX = 0.005, CPU_OP = 0.0025;

static double tableRows(Table t) { «rows»
  // reltuples/relpages chụp lúc ANALYZE; số trang hiện tại đọc từ file «rows»
  return t.reltuples() / t.relpages() * t.currentPages(); «rows»
} «rows»
static double eqSelectivity(Stats st, String value) {   // WHERE col = value «eq»
  Double f = st.mcv().get(value); «eq»
  if (f != null) return f;                              // có trong MCV: dùng tần suất đã đo «eq»
  double rest = 1 - st.mcvFreqSum() - st.nullFrac(); «eq»
  return rest / (st.nDistinct() - st.mcv().size()); «eq»
} «eq»
static double rangeSelectivity(Stats st, double x) {    // WHERE col > x «range»
  double[] b = st.histogramBounds();                    // mỗi khoảng chứa số hàng như nhau «range»
  int i = bucketOf(b, x); «range»
  double frac = (x - b[i]) / (b[i + 1] - b[i]);         // nội suy tuyến tính trong khoảng «range»
  return 1 - (i + frac) / (b.length - 1); «range»
} «range»
static double seqScan(Table t) { return t.pages() * SEQ_PAGE + t.rows() * (CPU_TUPLE + CPU_OP); } «scan»
static double indexScan(double est) {                   // mỗi hàng: 1 lần nhảy ngẫu nhiên vào heap «scan»
  return (est / 300 + est) * RANDOM_PAGE + est * (CPU_INDEX + CPU_TUPLE); «scan»
} «scan»
static double bitmapScan(Table t, double est) {         // gom TID theo trang, đọc heap theo thứ tự «scan»
  double pages = t.pages() * (1 - Math.exp(-est / t.pages())); «scan»
  double perPage = RANDOM_PAGE - (RANDOM_PAGE - SEQ_PAGE) * Math.sqrt(pages / t.pages()); «scan»
  return est / 300 * RANDOM_PAGE + pages * perPage + est * (CPU_INDEX + CPU_TUPLE + CPU_OP); «scan»
} «scan»
static double joinRows(Rel outer, Rel inner, double ndOuter, double ndInner) { «join-rows»
  return outer.rows() * inner.rows() / Math.max(ndOuter, ndInner); «join-rows»
} «join-rows»
static double joinCost(JoinMethod m, Rel outer, Rel inner) { «join-cost»
  return switch (m) { «join-cost»
    case NESTED_LOOP -> outer.cost() + outer.rows() * inner.lookupCost();   // tra inner cho MỖI hàng outer «join-cost»
    case HASH -> outer.cost() + inner.cost() + inner.rows() * 0.02 + outer.rows() * 0.0125; // inner nhỏ, dựng bảng băm «join-cost»
    case MERGE -> outer.cost() + sortCost(outer.rows()) + inner.sortedCost() «join-cost»
        + (outer.rows() + inner.rows()) * CPU_OP;                          // hai bên phải sắp theo khoá join «join-cost»
  }; «join-cost»
} «join-cost»
// plan(): thử mọi cách quét × cách join × thứ tự bảng, lấy rẻ nhất theo ƯỚC LƯỢNG
`,
  },
  csharp: {
    file: 'Planner.cs',
    source: `const double SeqPage = 1.0, RandomPage = 4.0;            // seq_page_cost, random_page_cost
const double CpuTuple = 0.01, CpuIndex = 0.005, CpuOp = 0.0025;

static double TableRows(Table t) => «rows»
    // reltuples/relpages chụp lúc ANALYZE; số trang hiện tại đọc từ file «rows»
    t.RelTuples / t.RelPages * t.CurrentPages; «rows»
static double EqSelectivity(Stats st, string value) {    // WHERE col = value «eq»
    if (st.Mcv.TryGetValue(value, out var f)) «eq»
        return f;                                        // có trong MCV: dùng tần suất đã đo «eq»
    var rest = 1 - st.Mcv.Values.Sum() - st.NullFrac; «eq»
    return rest / (st.NDistinct - st.Mcv.Count); «eq»
} «eq»
static double RangeSelectivity(Stats st, double x) {     // WHERE col > x «range»
    var b = st.HistogramBounds;                          // mỗi khoảng chứa số hàng như nhau «range»
    int i = BucketOf(b, x); «range»
    var frac = (x - b[i]) / (b[i + 1] - b[i]);           // nội suy tuyến tính trong khoảng «range»
    return 1 - (i + frac) / (b.Length - 1); «range»
} «range»
static double SeqScan(Table t) => t.Pages * SeqPage + t.Rows * (CpuTuple + CpuOp); «scan»
static double IndexScan(double est) =>                   // mỗi hàng: 1 lần nhảy ngẫu nhiên vào heap «scan»
    (est / 300 + est) * RandomPage + est * (CpuIndex + CpuTuple); «scan»
static double BitmapScan(Table t, double est) {          // gom TID theo trang, đọc heap theo thứ tự «scan»
    var pages = t.Pages * (1 - Math.Exp(-est / t.Pages)); «scan»
    var perPage = RandomPage - (RandomPage - SeqPage) * Math.Sqrt(pages / t.Pages); «scan»
    return est / 300 * RandomPage + pages * perPage + est * (CpuIndex + CpuTuple + CpuOp); «scan»
} «scan»
static double JoinRows(Rel outer, Rel inner, double ndOuter, double ndInner) => «join-rows»
    outer.Rows * inner.Rows / Math.Max(ndOuter, ndInner); «join-rows»
static double JoinCost(JoinMethod m, Rel outer, Rel inner) => m switch { «join-cost»
    JoinMethod.NestedLoop => outer.Cost + outer.Rows * inner.LookupCost,  // tra inner cho MỖI hàng outer «join-cost»
    JoinMethod.Hash => outer.Cost + inner.Cost + inner.Rows * 0.02 + outer.Rows * 0.0125, // inner nhỏ, dựng bảng băm «join-cost»
    JoinMethod.Merge => outer.Cost + SortCost(outer.Rows) + inner.SortedCost «join-cost»
        + (outer.Rows + inner.Rows) * CpuOp,                              // hai bên phải sắp theo khoá join «join-cost»
}; «join-cost»
// Plan(): thử mọi cách quét × cách join × thứ tự bảng, lấy rẻ nhất theo ƯỚC LƯỢNG
`,
  },
  rust: {
    file: 'planner.rs',
    source: `const SEQ_PAGE: f64 = 1.0; const RANDOM_PAGE: f64 = 4.0; // seq_page_cost, random_page_cost
const CPU_TUPLE: f64 = 0.01; const CPU_INDEX: f64 = 0.005; const CPU_OP: f64 = 0.0025;

fn table_rows(t: &Table) -> f64 { «rows»
    // reltuples/relpages chụp lúc ANALYZE; số trang hiện tại đọc từ file «rows»
    t.reltuples / t.relpages * t.current_pages «rows»
} «rows»
fn eq_selectivity(st: &Stats, value: &str) -> f64 {     // WHERE col = value «eq»
    if let Some(f) = st.mcv.get(value) { «eq»
        return *f;                                      // có trong MCV: dùng tần suất đã đo «eq»
    } «eq»
    let rest = 1.0 - st.mcv.values().sum::<f64>() - st.null_frac; «eq»
    rest / (st.n_distinct - st.mcv.len() as f64) «eq»
} «eq»
fn range_selectivity(st: &Stats, x: f64) -> f64 {       // WHERE col > x «range»
    let b = &st.histogram_bounds;                       // mỗi khoảng chứa số hàng như nhau «range»
    let i = bucket_of(b, x); «range»
    let frac = (x - b[i]) / (b[i + 1] - b[i]);          // nội suy tuyến tính trong khoảng «range»
    1.0 - (i as f64 + frac) / (b.len() - 1) as f64 «range»
} «range»
fn seq_scan(t: &Table) -> f64 { t.pages * SEQ_PAGE + t.rows * (CPU_TUPLE + CPU_OP) } «scan»
fn index_scan(est: f64) -> f64 {                        // mỗi hàng: 1 lần nhảy ngẫu nhiên vào heap «scan»
    (est / 300.0 + est) * RANDOM_PAGE + est * (CPU_INDEX + CPU_TUPLE) «scan»
} «scan»
fn bitmap_scan(t: &Table, est: f64) -> f64 {            // gom TID theo trang, đọc heap theo thứ tự «scan»
    let pages = t.pages * (1.0 - (-est / t.pages).exp()); «scan»
    let per_page = RANDOM_PAGE - (RANDOM_PAGE - SEQ_PAGE) * (pages / t.pages).sqrt(); «scan»
    est / 300.0 * RANDOM_PAGE + pages * per_page + est * (CPU_INDEX + CPU_TUPLE + CPU_OP) «scan»
} «scan»
fn join_rows(outer: &Rel, inner: &Rel, nd_outer: f64, nd_inner: f64) -> f64 { «join-rows»
    outer.rows * inner.rows / nd_outer.max(nd_inner) «join-rows»
} «join-rows»
fn join_cost(m: JoinMethod, outer: &Rel, inner: &Rel) -> f64 { «join-cost»
    match m { «join-cost»
        JoinMethod::NestedLoop => outer.cost + outer.rows * inner.lookup_cost, // tra inner cho MỖI hàng outer «join-cost»
        JoinMethod::Hash => outer.cost + inner.cost + inner.rows * 0.02 + outer.rows * 0.0125, // inner nhỏ, dựng bảng băm «join-cost»
        JoinMethod::Merge => outer.cost + sort_cost(outer.rows) + inner.sorted_cost «join-cost»
            + (outer.rows + inner.rows) * CPU_OP,                              // hai bên phải sắp theo khoá join «join-cost»
    } «join-cost»
} «join-cost»
// plan(): thử mọi cách quét × cách join × thứ tự bảng, lấy rẻ nhất theo ƯỚC LƯỢNG
`,
  },
};

function lineIn(src: string, needle: string, from = 1): number {
  const lines = src.split('\n');
  for (let i = from - 1; i < lines.length; i++) if (lines[i].includes(needle)) return i + 1;
  return 1;
}
const sql = (a: string, b?: string) =>
  b ? `query.sql:${lineIn(SQL, a)}-${lineIn(SQL, b, lineIn(SQL, a))}` : `query.sql:${lineIn(SQL, a)}`;

const isStale = (inputs: Record<string, unknown>) => String(inputs.stats ?? 'stale') !== 'fresh';

function build(inputs: Record<string, unknown>) {
  const stale = isStale(inputs);
  const r = recorder<S>({
    stage: null,
    passed: [],
    statsMode: 'none',
    fresh: !stale,
    costs: null,
    plan: null,
    planTitle: 'EXPLAIN',
    msg: '',
    msgTone: 'muted',
    clock: null,
  });
  const s = r.state;
  const go = (st: StageKey) => {
    if (s.stage && s.stage !== st && !s.passed.includes(s.stage)) s.passed.push(s.stage);
    s.stage = st;
  };

  /* ---- Bước 0: bối cảnh ---- */
  r.step(
    {
      title: 'Bối cảnh: vừa nạp 600.000 đơn "pending" vào orders',
      note: (
        <>
          <p>
            Lúc 02:00, một job chuyển dữ liệu từ hệ thống cũ nạp <b>600.000 đơn</b> trạng thái <code>pending</code> vào bảng{' '}
            <code>orders</code>. Bảng tăng từ 400.000 lên <b>1.000.000</b> hàng, và <code>pending</code> từ chỗ hiếm (0,2%) trở thành trạng
            thái phổ biến nhất (60%).
          </p>
          <p>
            Một phút sau, job báo cáo chạy câu JOIN ở trên. Câu SQL chỉ nói <i>muốn gì</i>, không nói <i>làm thế nào</i>. Việc chọn cách làm
            là của <b>query planner</b>, và planner chỉ biết về dữ liệu qua <b>thống kê</b>.{' '}
            {stale ? (
              <>
                Ở kịch bản này, lần <code>ANALYZE</code> gần nhất là lúc 01:00, <b>trước</b> khi nạp.
              </>
            ) : (
              <>
                Ở kịch bản này, job nạp dữ liệu chạy <code>ANALYZE orders</code> ngay sau <code>COPY</code>.
              </>
            )}
          </p>
        </>
      ),
      code: sql('COPY orders'),
      log: log.app('COPY 600000 → orders (400k → 1M hàng)'),
    },
    () => {
      s.msg = stale
        ? 'Thống kê của orders: chụp lúc 01:00, trước khi nạp lô 600.000 hàng.'
        : 'Thống kê của orders: ANALYZE chạy ngay sau khi nạp xong.';
      s.msgTone = stale ? 'kernel' : 'ok';
    },
  );

  /* ---- Bước 1: parser ---- */
  r.step(
    {
      title: 'Parser: chuỗi SQL → cây cú pháp',
      note: (
        <>
          <p>
            Bước đầu chỉ là đọc chữ. Parser tách SQL thành token và dựng <b>parse tree</b>: một <code>SelectStmt</code> gồm danh sách cột,
            mệnh đề FROM là một <code>JoinExpr</code>, và WHERE là một biểu thức <code>AND</code> hai vế. Sai cú pháp (thiếu dấu phẩy, viết
            nhầm <code>FORM</code>) bị báo ngay ở đây.
          </p>
          <p className="muted">
            Parser chưa biết bảng <code>orders</code> có tồn tại không: nó chỉ kiểm tra ngữ pháp. Nguyên lý giống bài{' '}
            Lexer &amp; parser.
          </p>
        </>
      ),
      code: sql('SELECT c.name', "AND c.country = 'VN'"),
      log: log.os('parse: SelectStmt { JoinExpr, BoolExpr AND }'),
    },
    () => {
      go('parse');
      s.msg = "SelectStmt → targetList [c.name, o.total] · from JoinExpr(o, c) · where AND(o.status = 'pending', c.country = 'VN')";
      s.msgTone = 'app';
    },
  );

  /* ---- Bước 2: analyzer + rewriter ---- */
  r.step(
    {
      title: 'Analyzer & rewriter: gắn tên với bảng thật, mở view',
      note: (
        <>
          <p>
            Analyzer tra <b>system catalog</b>: <code>orders</code> là bảng nào (oid), cột <code>status</code> kiểu gì, hằng{' '}
            <code>'pending'</code> phải ép sang kiểu nào, user có quyền SELECT không. Kết quả là một <b>query tree</b> đã gắn nghĩa.
          </p>
          <p>
            Rewriter áp dụng các <i>rule</i>: nếu <code>customers</code> là một view, định nghĩa của view được chép vào đây như một truy vấn
            con, và planner sẽ tối ưu cả khối. Vì vậy view thường không làm chậm truy vấn: nó chỉ là SQL được dán vào.
          </p>
        </>
      ),
      code: sql('FROM orders o', 'JOIN customers'),
      log: log.os('analyze: orders → oid 16412, customers → oid 16398'),
    },
    () => {
      go('rewrite');
      s.msg = 'Query tree: RangeTable [orders o, customers c] · join qual c.id = o.customer_id · 2 điều kiện lọc';
    },
  );

  /* ---- Bước 3: số hàng của bảng ---- */
  r.step(
    {
      title: 'Planner: bảng orders có bao nhiêu hàng?',
      note: (
        <>
          <p>
            Planner bắt đầu bằng <code>pg_class</code>: <code>reltuples</code> và <code>relpages</code> được ghi ở lần ANALYZE (hoặc VACUUM)
            gần nhất.{' '}
            {stale ? (
              <>
                Giá trị đó đã cũ: <b>400.000 hàng / 4.000 trang</b>.
              </>
            ) : (
              <>
                Giá trị vừa được cập nhật: <b>1.000.000 hàng / 10.000 trang</b>.
              </>
            )}
          </p>
          <p>
            Nhưng PostgreSQL không tin mù quáng: nó đọc <b>số trang hiện tại</b> của file (10.000) và nhân với mật độ hàng/trang đã đo. Kết
            quả <b>~1.000.000 hàng</b>{stale ? ', vẫn đúng dù thống kê cũ' : ''}. Kích thước bảng gần như luôn đúng; thứ dễ sai hơn nhiều là{' '}
            <i>phân bố giá trị</i> bên trong.
          </p>
        </>
      ),
      code: 'planner:@rows',
      log: log.os(stale ? 'reltuples=400000 relpages=4000 · hiện 10000 trang → ~1.000.000' : 'reltuples=1000000 relpages=10000'),
    },
    () => {
      go('plan');
      s.statsMode = 'class';
      s.msg = `rows(orders) = reltuples / relpages × số trang hiện tại = ${stale ? '400.000 / 4.000' : '1.000.000 / 10.000'} × 10.000 = 1.000.000`;
      s.msgTone = 'dns';
    },
  );

  /* ---- Bước 4: MCV ---- */
  const estO = stale ? N * 0.002 : N * 0.6008;
  const mcv = stale ? STALE_MCV : FRESH_MCV;
  r.step(
    {
      title: `Ước lượng status = 'pending': ${fmt(estO)} hàng`,
      note: (
        <>
          <p>
            Thống kê của từng cột nằm trong <code>pg_stats</code>. Với <code>status</code>: <code>n_distinct = 4</code>, và danh sách{' '}
            <b>giá trị phổ biến nhất</b> (<code>most_common_vals</code>) kèm tần suất (<code>most_common_freqs</code>). <code>'pending'</code>{' '}
            có trong MCV nên selectivity chính là tần suất đã đo:{' '}
            <b>{stale ? '0,002' : '0,6008'}</b>.
          </p>
          <p>
            Ước lượng: 1.000.000 × {stale ? '0,002' : '0,6008'} = <b>{fmt(estO)} hàng</b>.{' '}
            {stale ? (
              <>
                Thực tế có 600.800 hàng. Planner không biết điều đó: với nó, pending vẫn là trạng thái hiếm như lúc 01:00.
              </>
            ) : (
              <>Đúng với thực tế, vì mẫu được lấy sau khi nạp.</>
            )}
          </p>
          <p className="muted">
            Giá trị không có trong MCV thì planner chia đều phần tần suất còn lại cho các giá trị khác (nhánh cuối của hàm selectivity cho phép <code>=</code>).
          </p>
        </>
      ),
      code: 'planner:@eq',
      log: stale ? log.warn(`sel(pending) = 0.002 → rows = ${fmt(estO)}`) : log.ok(`sel(pending) = 0.6008 → rows = ${fmt(estO)}`),
    },
    () => {
      s.statsMode = 'mcv';
      s.msg = `rows(o.status = 'pending') = 1.000.000 × ${mcv.find((m) => m[0] === 'pending')![1].toLocaleString('vi-VN')} = ${fmt(estO)}`;
      s.msgTone = stale ? 'danger' : 'ok';
    },
  );

  /* ---- Bước 5: histogram ---- */
  r.step(
    {
      title: 'Còn điều kiện khoảng thì sao? Histogram',
      note: (
        <>
          <p>
            Câu của chúng ta không lọc theo <code>total</code>, nhưng đây là lúc tốt để xem planner xử lý <code>WHERE total &gt; 1300</code>{' '}
            thế nào. Cột <code>total</code> có <code>histogram_bounds</code>: 11 mốc chia các giá trị thành <b>10 khoảng chứa số hàng bằng
            nhau</b> (mỗi khoảng 10%), nên khoảng hẹp là nơi dữ liệu dày.
          </p>
          <p>
            1300 nằm trong khoảng thứ 9 [1000, 1600), ở giữa khoảng. Nội suy tuyến tính: đã qua 8,5 / 10 khoảng, phần còn lại là{' '}
            <b>15%</b> → khoảng 150.000 hàng.
          </p>
          <p className="muted">
            Đơn giản hoá: PostgreSQL loại các giá trị MCV khỏi histogram và cộng phần MCV riêng; cột total gần như không lặp giá trị nên ở đây
            histogram phủ toàn bộ.
          </p>
        </>
      ),
      code: 'planner:@range',
      log: log.os('total > 1300: khoảng [1000,1600), frac 0.5 → sel 0.15'),
    },
    () => {
      s.statsMode = 'hist';
      s.msg = 'sel(total > 1300) = 1 − (8 + 0,5) / 10 = 0,15 → ~150.000 hàng';
      s.msgTone = 'dns';
    },
  );

  /* ---- Bước 6: customers + join selectivity ---- */
  const estJ = (estO * VN) / CUST_N;
  r.step(
    {
      title: `customers: 'VN' ~${fmt(VN)} hàng · JOIN ra ~${fmt(estJ)} hàng`,
      note: (
        <>
          <p>
            Bảng <code>customers</code> không đổi nên thống kê của nó vẫn đúng: 50.000 hàng, <code>country = 'VN'</code> chiếm 0,20 →{' '}
            <b>10.000</b> hàng. Cột <code>id</code> có <code>n_distinct = -1</code>: số âm nghĩa là "tỉ lệ so với số hàng", -1 là mọi hàng
            khác nhau (khoá chính).
          </p>
          <p>
            Số hàng sau JOIN = rows(o) × rows(c) / max(n_distinct của hai cột join) = {fmt(estO)} × 10.000 / 50.000 ={' '}
            <b>{fmt(estJ)}</b>. Công thức giả định hai điều kiện <b>độc lập</b> nhau: không biết khách VN có hay đặt đơn pending hơn không.
          </p>
        </>
      ),
      code: 'planner:@join-rows',
      log: log.os(`rows(c.country='VN') = ${fmt(VN)} · rows(join) = ${fmt(estJ)}`),
    },
    () => {
      s.statsMode = 'cust';
      s.msg = `rows(join) = ${fmt(estO)} × ${fmt(VN)} / max(48.000, 50.000) = ${fmt(estJ)}`;
      s.msgTone = 'dns';
    },
  );

  /* ---- Bước 7..9: chọn đường truy cập + join ---- */
  const planSteps = (est: number, again: boolean) => {
    const sc = seqCost;
    const ic = idxCost(est);
    const bc = bmpCost(est);
    const best = Math.min(sc, ic, bc);
    const bestName = best === sc ? 'Seq Scan' : best === bc ? 'Bitmap Heap Scan' : 'Index Scan';
    r.step(
      {
        title: `${again ? 'Lập lại kế hoạch: ' : ''}quét orders bằng cách nào? → ${bestName}`,
        note:
          est < 50_000 ? (
            <>
              <p>
                Có index <code>idx_orders_status</code>. Planner tính chi phí cho cả ba cách (đơn vị tuỳ ý, mốc là "đọc 1 trang tuần tự = 1"):
              </p>
              <ul>
                <li>
                  <b>Seq Scan</b>: đọc đủ 10.000 trang và kiểm tra 1 triệu hàng ≈ {fmt(sc)}, không phụ thuộc số hàng khớp.
                </li>
                <li>
                  <b>Index Scan</b>: mỗi hàng khớp là một lần nhảy ngẫu nhiên (random_page_cost = 4) ≈ {fmt(ic)}.
                </li>
                <li>
                  <b>Bitmap Scan</b>: gom con trỏ thành bitmap theo trang, đọc mỗi trang heap một lần, theo thứ tự ≈ <b>{fmt(bc)}</b>.
                </li>
              </ul>
              <p>
                Với chỉ ~2.000 hàng rải rác, Bitmap thắng. Mọi con số đều đúng <i>nếu</i> ước lượng 2.000 đúng.
              </p>
            </>
          ) : (
            <>
              <p>Cùng ba cách, nhưng giờ planner tin rằng có ~600.800 hàng khớp (60% bảng):</p>
              <ul>
                <li>
                  <b>Index Scan</b>: 600.800 lần nhảy ngẫu nhiên ≈ {fmt(ic)}. Đắt khủng khiếp.
                </li>
                <li>
                  <b>Bitmap Scan</b>: bitmap phủ gần như mọi trang, cộng thêm đọc 60% index ≈ {fmt(bc)}.
                </li>
                <li>
                  <b>Seq Scan</b>: đọc tuần tự 10.000 trang một lượt ≈ <b>{fmt(sc)}</b>. Rẻ nhất.
                </li>
              </ul>
              <p>
                Điều kiện khớp phần lớn bảng thì index không giúp gì (xem câu F trong bài <a href="#/lesson/indexing">Index</a>).
              </p>
            </>
          ),
        code: 'planner:@scan',
        log: log.os(`orders: seq ${fmt(sc)} · index ${fmt(ic)} · bitmap ${fmt(bc)} → ${bestName}`),
      },
      () => {
        go('plan');
        s.costs = {
          title: `Quét orders (ước lượng ${fmt(est)} hàng)`,
          items: [
            { label: 'Seq Scan', cost: sc, win: best === sc },
            { label: 'Index Scan idx_orders_status', cost: ic, win: best === ic },
            { label: 'Bitmap Heap Scan', cost: bc, win: best === bc },
          ],
          foot: 'seq_page_cost 1 · random_page_cost 4 · cpu_tuple_cost 0,01',
        };
        s.msg = `Chọn ${bestName} cho orders: chi phí ${fmt(best)} (rẻ nhất trong 3).`;
        s.msgTone = 'kernel';
      },
    );

    const estJoin = (est * VN) / CUST_N;
    const nl = nlCost(best, est);
    const hj = hashCost(best, est);
    const mj = mergeCost(best, est);
    const nlRev = custSeq + VN * sc;
    const bestJ = Math.min(nl, hj, mj, nlRev);
    const jName = bestJ === nl ? 'Nested Loop' : bestJ === hj ? 'Hash Join' : 'Merge Join';
    const buildO = est < VN;
    r.step(
      {
        title: `${again ? 'Lập lại: ' : ''}thứ tự & cách JOIN → ${jName}`,
        note:
          jName === 'Nested Loop' ? (
            <>
              <p>
                Có hai bảng thì có hai thứ tự, và ba phương pháp. Planner tính hết rồi lấy rẻ nhất:
              </p>
              <ul>
                <li>
                  <b>Nested Loop, orders ngoài</b>: với mỗi đơn (~2.000), tra <code>customers_pkey</code> một lần (~0,35/lần) ≈{' '}
                  <b>{fmt(nl)}</b>.
                </li>
                <li>
                  <b>Hash Join</b>: dựng bảng băm từ bên <i>nhỏ hơn</i>, ở đây là orders (2.000 &lt; 10.000) ≈ {fmt(hj)}.
                </li>
                <li>
                  <b>Merge Join</b>: phải sắp orders theo customer_id ≈ {fmt(mj)}.
                </li>
                <li>
                  <b>Nested Loop, customers ngoài</b>: 10.000 lần quét orders (không có index trên customer_id) ≈ {fmt(nlRev)}. Thứ tự sai có
                  thể đắt gấp hàng chục nghìn lần.
                </li>
              </ul>
              <p>Ít hàng ở vòng ngoài là đất diễn của Nested Loop: không phải dựng gì, tra thẳng bằng khoá chính.</p>
            </>
          ) : (
            <>
              <p>Với ~600.800 hàng ở phía orders, bảng xếp hạng đổi hẳn:</p>
              <ul>
                <li>
                  <b>Nested Loop, orders ngoài</b>: 600.800 lần tra khoá chính ≈ {fmt(nl)}.
                </li>
                <li>
                  <b>Hash Join</b>: dựng bảng băm từ customers VN (10.000 hàng, bên nhỏ hơn), rồi quét orders một lượt và dò bảng băm ≈{' '}
                  <b>{fmt(hj)}</b>.
                </li>
                <li>
                  <b>Merge Join</b>: phải sắp 600.800 hàng ≈ {fmt(mj)}.
                </li>
                <li>
                  <b>Nested Loop, customers ngoài</b>: ≈ {fmt(nlRev)}.
                </li>
              </ul>
              <p>
                Hash Join thắng: mỗi bảng chỉ đọc một lần. Chi tiết ba thuật toán ở bài <a href="#/lesson/join-algorithms">Thuật toán JOIN</a>.
              </p>
            </>
          ),
        code: 'planner:@join-cost',
        log: log.os(`NL ${fmt(nl)} · Hash ${fmt(hj)} · Merge ${fmt(mj)} → ${jName}`),
      },
      () => {
        s.costs = {
          title: `JOIN (ước lượng ${fmt(estJoin)} hàng kết quả)`,
          items: [
            { label: 'Nested Loop (orders ngoài)', cost: nl, win: bestJ === nl },
            { label: `Hash Join (băm ${buildO ? 'orders' : 'customers'})`, cost: hj, win: bestJ === hj },
            { label: 'Merge Join (sắp orders)', cost: mj, win: bestJ === mj },
            { label: 'Nested Loop (customers ngoài)', cost: nlRev, win: false },
          ],
          foot: 'Hai bảng → 2 thứ tự × 3 phương pháp. Nhiều bảng → quy hoạch động.',
        };
        s.msg = `Chọn ${jName}: ${fmt(bestJ)}. Thứ tự sai (customers ngoài) đắt gấp ${fmt(nlRev / bestJ)} lần.`;
        s.msgTone = 'kernel';
      },
    );

    const planRows: PlanRow[] =
      jName === 'Nested Loop'
        ? [
            { depth: 0, node: 'Nested Loop', cost: nl, est: Math.max(1, estJoin), act: null, loops: null },
            { depth: 1, node: 'Bitmap Heap Scan on orders o', cost: bc, est, act: null, loops: null },
            { depth: 2, node: 'Bitmap Index Scan on idx_orders_status', cost: (est / 300) * RND + est * CI, est, act: null, loops: null },
            { depth: 1, node: 'Index Scan using customers_pkey on c', cost: LOOKUP, est: 1, act: null, loops: null },
          ]
        : [
            { depth: 0, node: 'Hash Join', cost: hj, est: estJoin, act: null, loops: null },
            { depth: 1, node: 'Seq Scan on orders o', cost: sc, est, act: null, loops: null },
            { depth: 1, node: 'Hash', cost: custSeq + VN * 0.02, est: VN, act: null, loops: null },
            { depth: 2, node: 'Seq Scan on customers c', cost: custSeq, est: VN, act: null, loops: null },
          ];
    r.step(
      {
        title: `Kế hoạch cuối: ${jName}${jName === 'Nested Loop' ? ' + Bitmap Scan' : ' + Seq Scan'}`,
        note: (
          <>
            <p>
              Đây là thứ <code>EXPLAIN</code> (không ANALYZE) in ra: một <b>cây</b>, đọc từ trong ra ngoài, từ dưới lên. Mỗi node có{' '}
              <code>cost</code> (ước lượng, tính cả các node con) và <code>rows</code> (số hàng ước lượng node đó trả về{' '}
              <b>mỗi lần chạy</b>). Chưa có gì được thực thi.
            </p>
            {jName === 'Nested Loop' ? (
              <p>
                Node <code>Index Scan using customers_pkey</code> có rows = 1: mỗi lần nó được gọi, nó tra đúng một khách hàng. Nó sẽ được
                gọi bao nhiêu lần? Bằng số hàng của vòng ngoài, mà planner tin là 2.000.
              </p>
            ) : (
              <p>
                Node <code>Hash</code> nằm dưới Hash Join: chạy trước để dựng bảng băm từ customers VN, sau đó Seq Scan orders mới bắt đầu dò.
              </p>
            )}
          </>
        ),
        code: sql('EXPLAIN (ANALYZE'),
        log: log.ok(`plan: ${jName} (cost ${fmt(bestJ)}, rows ${fmt(estJoin)})`),
      },
      () => {
        s.costs = null;
        s.plan = planRows;
        s.planTitle = 'EXPLAIN (chỉ ước lượng)';
        s.msg = 'Planner xong việc. Executor nhận cây kế hoạch và bắt đầu chạy từ các node lá.';
        s.msgTone = 'ok';
      },
    );
    return { jName, nl, hj, bestJ, est };
  };

  const first = planSteps(estO, false);

  if (stale) {
    /* ---- Thực thi kế hoạch xấu ---- */
    r.step(
      {
        title: 'Executor: Bitmap Index Scan trả về 600.800 con trỏ, không phải 2.000',
        note: (
          <>
            <p>
              Node lá chạy trước: tra <code>idx_orders_status</code> lấy mọi TID có status = pending. Thực tế ra <b>600.800</b>, gấp{' '}
              <b>300 lần</b> ước lượng.
            </p>
            <p>
              Bitmap lớn hơn <code>work_mem</code> (mặc định 4MB) nên trở thành <b>lossy</b>: chỉ nhớ "trang nào có hàng khớp" chứ không nhớ
              hàng nào, và Bitmap Heap Scan phải kiểm tra lại điều kiện (<code>Recheck Cond</code>) cho mọi hàng trên trang. Nhưng kế hoạch đã
              chốt, executor không đổi ý giữa chừng: PostgreSQL không có tối ưu thích ứng lúc chạy.
            </p>
          </>
        ),
        code: sql("WHERE o.status = 'pending'"),
        log: log.warn('Bitmap Index Scan: actual rows=600800 (ước lượng 2000)'),
      },
      () => {
        go('exec');
        s.planTitle = 'EXPLAIN ANALYZE (đang chạy…)';
        s.plan![2].act = PENDING_ACT;
        s.plan![2].loops = 1;
        s.plan![2].hl = true;
        s.plan![1].act = PENDING_ACT;
        s.plan![1].loops = 1;
        s.plan![1].hl = true;
        s.statsMode = 'mcv';
        s.clock = '0,4 s';
        s.msg = 'Heap Blocks: exact=2.140 lossy=7.860 · Recheck Cond: (status = \'pending\')';
        s.msgTone = 'danger';
      },
    );

    r.step(
      {
        title: 'Nested Loop: tra customers_pkey 600.800 lần',
        note: (
          <>
            <p>
              Với mỗi hàng từ vòng ngoài, Nested Loop gọi lại node Index Scan bên trong. Planner tính 2.000 lần; thực tế là <b>600.800 lần</b>.
              Mỗi lần là một lượt đi xuống B-tree và một lần đọc trang heap của customers. Khi các trang đó không còn nằm hết trong cache,
              mỗi lần tra có thể là một lần đọc ngẫu nhiên từ đĩa.
            </p>
            <p>
              Đây chính là <a href="#/lesson/n-plus-one">N+1</a> nhưng xảy ra bên trong database: một vòng lặp nhỏ được nhân với một con số
              lớn hơn dự tính hàng trăm lần.
            </p>
          </>
        ),
        code: sql('JOIN customers'),
        log: log.warn('Index Scan customers_pkey: loops=600800 (ước lượng 2000)'),
      },
      () => {
        s.plan![1].hl = false;
        s.plan![2].hl = false;
        s.plan![3].act = JOIN_ACT / PENDING_ACT;
        s.plan![3].loops = PENDING_ACT;
        s.plan![3].hl = true;
        s.costs = {
          title: 'Ước lượng so với thực tế (600.800 hàng)',
          items: [
            { label: 'Nested Loop: planner tính', cost: first.nl },
            { label: 'Nested Loop: chạy thật', cost: nlCost(bmpCost(PENDING_ACT), PENDING_ACT) },
            { label: 'Hash Join nếu biết đúng', cost: hashCost(seqCost, PENDING_ACT), win: true },
          ],
          foot: 'Cùng công thức, chỉ thay số hàng thật vào.',
        };
        s.clock = '11,4 s';
        s.msg = `Index Scan customers_pkey: loops = 600.800 · chi phí thật ≈ ${fmt(nlCost(bmpCost(PENDING_ACT), PENDING_ACT))} thay vì ${fmt(first.nl)}`;
        s.msgTone = 'danger';
      },
    );

    r.step(
      {
        title: 'Xong sau 11,4 giây. Đọc EXPLAIN ANALYZE',
        note: (
          <>
            <p>
              <code>EXPLAIN ANALYZE</code> chạy thật và in cạnh mỗi ước lượng con số thực tế: <code>actual rows</code> và <code>loops</code>.
              Quy tắc đọc:
            </p>
            <ul>
              <li>
                <code>rows</code> và <code>actual rows</code> đều là <b>trung bình mỗi lần chạy</b>. Tổng = rows × loops. Inner Index Scan trả
                0,20 hàng/lần × 600.800 lần = 119.950 hàng.
              </li>
              <li>
                Tìm node <b>sâu nhất</b> có ước lượng lệch lớn (từ 10 lần trở lên). Sai lệch ở dưới lan lên mọi node phía trên. Ở đây:{' '}
                <code>Bitmap Index Scan</code>, 2.000 so với 600.800.
              </li>
            </ul>
            <p className="muted">
              Thời gian là số minh hoạ. Từ PostgreSQL 18, rows thực tế được in với 2 chữ số thập phân (0,20); bản cũ làm tròn thành 0, rất dễ
              đọc nhầm.
            </p>
          </>
        ),
        code: sql('EXPLAIN (ANALYZE'),
        log: log.warn('Execution Time: 11 400 ms · rows 400 est vs 119950 actual'),
      },
      () => {
        s.plan![3].hl = false;
        s.plan![0].act = JOIN_ACT;
        s.plan![0].loops = 1;
        s.plan![2].hl = true;
        s.planTitle = 'EXPLAIN ANALYZE';
        s.msg = 'Lệch ước lượng 300× ở node lá → kéo theo sai phương pháp JOIN → 11,4 s thay vì dưới 1 s.';
        s.msgTone = 'danger';
      },
    );

    r.step(
      {
        title: 'Chẩn đoán: thống kê đã cũ',
        note: (
          <>
            <p>
              <code>pg_stat_user_tables</code> cho thấy: <code>last_autoanalyze = 01:00</code>, <code>n_mod_since_analyze = 600.000</code>.
              Gần như toàn bộ bảng đã thay đổi kể từ lần lấy mẫu cuối.
            </p>
            <p>
              Autovacuum sẽ tự ANALYZE khi số hàng thay đổi vượt <code>50 + 0,1 × reltuples</code> = 50 + 40.000 = <b>40.050</b>. Ngưỡng đã
              vượt từ lâu, nhưng autovacuum chỉ ghé mỗi database theo chu kỳ (<code>autovacuum_naptime</code> = 1 phút) và các worker có thể
              đang bận bảng khác. Job báo cáo chạy ngay sau khi nạp nên lọt vào khe hở đó.
            </p>
          </>
        ),
        code: sql('SELECT last_analyze', 'FROM pg_stat_user_tables'),
        log: log.warn('n_mod_since_analyze=600000 > ngưỡng 40050, chưa autoanalyze'),
      },
      () => {
        s.plan![2].hl = false;
        s.statsMode = 'mcv';
        s.clock = null;
        s.msg = 'last_autoanalyze 01:00 · n_mod_since_analyze 600.000 · ngưỡng autoanalyze 40.050';
        s.msgTone = 'kernel';
      },
    );

    r.step(
      {
        title: 'ANALYZE orders: lấy mẫu 30.000 hàng, cập nhật pg_statistic',
        note: (
          <>
            <p>
              <code>ANALYZE</code> không đọc hết bảng: nó lấy mẫu ngẫu nhiên <b>300 × default_statistics_target</b> hàng (mặc định 100 → 30.000
              hàng), tính lại <code>null_frac</code>, <code>n_distinct</code>, MCV, histogram, <code>correlation</code> rồi ghi vào{' '}
              <code>pg_statistic</code>. Với bảng 1 triệu hàng mất chưa tới một giây, và chỉ giữ khoá nhẹ (không chặn đọc/ghi).
            </p>
            <p>
              MCV mới: <code>pending</code> lên đầu với tần suất <b>0,6008</b>.
            </p>
          </>
        ),
        code: sql('ANALYZE orders'),
        log: log.ok('ANALYZE orders: sampled 30000 rows, MCV updated'),
      },
      () => {
        go('analyze');
        s.fresh = true;
        s.statsMode = 'mcv';
        s.plan = null;
        s.costs = null;
        s.planTitle = 'EXPLAIN';
        s.msg = "pending: 0,002 → 0,6008 · reltuples 400.000 → 1.000.000 · relpages 4.000 → 10.000";
        s.msgTone = 'ok';
      },
    );

    const second = planSteps(N * 0.6008, true);

    r.step(
      {
        title: 'Chạy lại: Seq Scan + Hash Join, 0,9 giây',
        note: (
          <>
            <p>
              Executor chạy node <code>Hash</code> trước: quét customers, giữ 9.987 khách VN trong bảng băm (vừa trong <code>work_mem</code>,{' '}
              <code>Batches: 1</code>). Rồi Seq Scan orders đọc tuần tự 10.000 trang, mỗi hàng pending dò bảng băm một lần (phép O(1)).
            </p>
            <p>
              Mỗi bảng chỉ đọc đúng một lượt. Không còn 600.800 lần tra ngẫu nhiên. Cùng câu SQL, cùng index, cùng dữ liệu: nhanh hơn{' '}
              <b>~12 lần</b>, chỉ vì planner có thống kê đúng.
            </p>
          </>
        ),
        code: sql('SELECT c.name', "AND c.country = 'VN'"),
        log: log.ok(`Hash Join: actual rows=${fmt(JOIN_ACT)} · Execution Time: 0,9 s`),
      },
      () => {
        go('exec');
        s.planTitle = 'EXPLAIN ANALYZE';
        const p = s.plan!;
        p[0].act = JOIN_ACT;
        p[0].loops = 1;
        p[1].act = PENDING_ACT;
        p[1].loops = 1;
        p[2].act = VN_ACT;
        p[2].loops = 1;
        p[3].act = VN_ACT;
        p[3].loops = 1;
        s.clock = '0,9 s';
        s.msg = `Ước lượng ≈ thực tế ở mọi node. Chi phí ước lượng ${fmt(second.bestJ)}. Rows Removed by Filter (orders): 399.200`;
        s.msgTone = 'ok';
      },
    );

    r.step(
      {
        title: 'Ước lượng không cần chính xác, chỉ cần đúng bậc độ lớn',
        note: (
          <>
            <p>
              customers VN: ước lượng 10.000, thực tế 9.987. JOIN: 120.160 so với 119.950. Lệch vài phần trăm là chuyện bình thường, vì
              thống kê lấy từ mẫu. Planner chỉ cần đúng <b>bậc độ lớn</b> để chọn đúng phương pháp.
            </p>
            <p>
              Lệch 10 lần trở lên mới là dấu hiệu cần điều tra: thống kê cũ, cột tương quan nhau (planner nhân selectivity như thể độc lập), hàm
              bọc cột, hoặc giá trị lệch phân bố mạnh (một tenant chiếm 90% dữ liệu).
            </p>
          </>
        ),
        code: sql('EXPLAIN (ANALYZE'),
        log: log.ok('est/actual: 10000/9987, 120160/119950'),
      },
      () => {
        s.plan![2].hl = true;
        s.plan![0].hl = true;
        s.msg = 'Đọc EXPLAIN ANALYZE: so rows với actual rows ở từng node, bắt đầu từ node sâu nhất.';
        s.msgTone = 'ok';
      },
    );
  } else {
    /* ---- Kịch bản thống kê mới ---- */
    r.step(
      {
        title: 'Executor: dựng bảng băm customers VN, quét orders một lượt',
        note: (
          <>
            <p>
              Node <code>Hash</code> chạy trước: Seq Scan customers, giữ 9.987 khách VN trong bảng băm (vừa trong <code>work_mem</code>,{' '}
              <code>Batches: 1</code>). Sau đó Seq Scan orders đọc tuần tự 10.000 trang; mỗi đơn pending dò bảng băm một lần.
            </p>
            <p className="muted">
              Nếu bảng băm vượt <code>work_mem</code>, Hash Join chia thành nhiều batch và ghi tạm ra đĩa (<code>Batches: 8</code>). Vẫn đúng,
              chỉ chậm hơn. Planner chọn bên nhỏ hơn để băm chính là để tránh điều này.
            </p>
          </>
        ),
        code: sql('JOIN customers'),
        log: log.os('Hash: Buckets 16384, Batches 1 · Seq Scan orders'),
      },
      () => {
        go('exec');
        s.planTitle = 'EXPLAIN ANALYZE (đang chạy…)';
        const p = s.plan!;
        p[3].act = VN_ACT;
        p[3].loops = 1;
        p[2].act = VN_ACT;
        p[2].loops = 1;
        p[2].hl = true;
        p[3].hl = true;
        s.clock = '0,05 s';
        s.msg = 'Hash: 9.987 khách VN trong bảng băm · Memory Usage ~700kB';
        s.msgTone = 'app';
      },
    );

    r.step(
      {
        title: 'Xong sau 0,9 giây. Đọc EXPLAIN ANALYZE',
        note: (
          <>
            <p>
              <code>EXPLAIN ANALYZE</code> chạy thật và in cạnh mỗi ước lượng con số thực tế. Quy tắc đọc:
            </p>
            <ul>
              <li>
                <code>rows</code> và <code>actual rows</code> là <b>trung bình mỗi lần chạy</b>; tổng = rows × loops. Ở kế hoạch này mọi node
                chạy 1 lần.
              </li>
              <li>
                So từng cặp, từ node sâu nhất đi lên. Ở đây ước lượng gần đúng ở mọi node (10.000 so với 9.987): kế hoạch đáng tin.
              </li>
              <li>
                <code>Rows Removed by Filter: 399.200</code> ở Seq Scan orders: đọc 1 triệu, giữ 600.800. Chấp nhận được vì giữ lại tới 60%.
              </li>
            </ul>
            <p className="muted">Thời gian là số minh hoạ.</p>
          </>
        ),
        code: sql('EXPLAIN (ANALYZE'),
        log: log.ok(`Hash Join: actual rows=${fmt(JOIN_ACT)} · Execution Time: 0,9 s`),
      },
      () => {
        const p = s.plan!;
        p[2].hl = false;
        p[3].hl = false;
        p[1].act = PENDING_ACT;
        p[1].loops = 1;
        p[0].act = JOIN_ACT;
        p[0].loops = 1;
        p[1].hl = true;
        s.planTitle = 'EXPLAIN ANALYZE';
        s.clock = '0,9 s';
        s.msg = 'Ước lượng ≈ thực tế ở mọi node: 600.800/600.800, 10.000/9.987, 120.160/119.950.';
        s.msgTone = 'ok';
      },
    );

    const staleEst = N * 0.002;
    const staleNl = nlCost(bmpCost(staleEst), staleEst);
    const realNl = nlCost(bmpCost(PENDING_ACT), PENDING_ACT);
    r.step(
      {
        title: 'Nếu quên ANALYZE thì sao?',
        note: (
          <>
            <p>
              Với thống kê cũ (pending = 0,002), planner sẽ ước lượng 2.000 hàng, chọn <b>Bitmap Scan + Nested Loop</b> với chi phí ước lượng{' '}
              {fmt(staleNl)}. Chạy thật thì vòng trong bị gọi 600.800 lần: chi phí thật ≈ <b>{fmt(realNl)}</b>, gấp ~
              {fmt(realNl / first.bestJ)} lần kế hoạch hiện tại, và thời gian thực có thể lên hơn 10 giây.
            </p>
            <p>
              Chọn Inputs <b>Thống kê = cũ</b> để xem toàn bộ diễn biến. Bài học: sau mỗi lần nạp hoặc xoá dữ liệu lớn, hãy tự chạy{' '}
              <code>ANALYZE</code>, đừng chờ autovacuum.
            </p>
          </>
        ),
        code: sql('ANALYZE orders'),
        log: log.warn(`thống kê cũ → Nested Loop, chi phí thật ≈ ${fmt(realNl)}`),
      },
      () => {
        s.plan![1].hl = false;
        s.costs = {
          title: 'Cùng câu SQL, hai bộ thống kê',
          items: [
            { label: 'Hash Join (thống kê mới, thật)', cost: first.bestJ, win: true },
            { label: 'Nested Loop (thống kê cũ, ước lượng)', cost: staleNl },
            { label: 'Nested Loop (thống kê cũ, thật)', cost: realNl },
          ],
          foot: 'Kế hoạch tốt hay xấu phụ thuộc vào ước lượng số hàng.',
        };
        s.msg = 'Kế hoạch "rẻ" theo ước lượng sai có thể là kế hoạch đắt nhất trong thực tế.';
        s.msgTone = 'kernel';
      },
    );

    r.step(
      {
        title: 'Khi nào thống kê được làm mới?',
        note: (
          <>
            <p>
              Autovacuum tự ANALYZE một bảng khi số hàng thay đổi kể từ lần trước vượt <code>autovacuum_analyze_threshold</code> (50) +{' '}
              <code>autovacuum_analyze_scale_factor</code> (0,1) × reltuples. Với bảng 1 triệu hàng: khoảng 100.050 thay đổi.
            </p>
            <p>
              Với bảng 1 tỉ hàng, ngưỡng là 100 triệu: một ngày dữ liệu mới có thể chưa đủ để kích hoạt, và các truy vấn "hôm nay" bị ước lượng
              sai. Bảng lớn thường được chỉnh riêng: <code>ALTER TABLE orders SET (autovacuum_analyze_scale_factor = 0.01)</code>.
            </p>
          </>
        ),
        code: sql('SELECT last_analyze', 'FROM pg_stat_user_tables'),
        log: log.os('ngưỡng autoanalyze = 50 + 0.1 × reltuples'),
      },
      () => {
        go('analyze');
        s.costs = null;
        s.statsMode = 'class';
        s.msg = 'ngưỡng = 50 + 0,1 × 1.000.000 = 100.050 hàng thay đổi';
        s.msgTone = 'dns';
      },
    );
  }

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            SQL → parser → analyzer/rewriter → <b>planner</b> → executor. Planner ước lượng số hàng từ thống kê (reltuples, n_distinct, MCV,
            histogram), đổi ra chi phí theo mô hình (trang tuần tự, trang ngẫu nhiên, CPU), thử các cách quét, thứ tự và phương pháp join, rồi
            chọn rẻ nhất. Ước lượng sai thì "rẻ nhất" có thể là tệ nhất.
          </p>
          <p>
            Khi truy vấn chậm: <code>EXPLAIN (ANALYZE, BUFFERS)</code>, tìm node sâu nhất có <code>rows</code> lệch xa <code>actual rows</code>
            , rồi hỏi vì sao. Đổi Inputs <b>Thống kê</b> để so hai kịch bản.
          </p>
        </>
      ),
      log: log.ok(stale ? 'stale: NL 11,4 s → ANALYZE → Hash Join 0,9 s' : 'fresh: Hash Join 0,9 s'),
    },
    () => {
      s.stage = null;
      s.passed = [];
      s.costs = null;
      if (s.plan) s.plan.forEach((p) => (p.hl = false));
      s.msg = 'Kế hoạch tốt = ước lượng đúng bậc độ lớn. Sau khi nạp dữ liệu lớn: ANALYZE.';
      s.msgTone = 'ok';
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const STAGES: { key: StageKey; title: string; sub: string; tone: Tone }[] = [
  { key: 'parse', title: 'Parser', sub: 'SQL → parse tree', tone: 'app' },
  { key: 'rewrite', title: 'Analyzer / Rewriter', sub: 'tên → bảng thật, mở view', tone: 'app' },
  { key: 'plan', title: 'Planner', sub: 'thống kê → chi phí', tone: 'kernel' },
  { key: 'exec', title: 'Executor', sub: 'chạy cây kế hoạch', tone: 'net' },
  { key: 'analyze', title: 'ANALYZE', sub: 'lấy mẫu → pg_statistic', tone: 'dns' },
];

function StatsPanel({ s }: { s: S }) {
  const mcv = s.fresh ? FRESH_MCV : STALE_MCV;
  const mono = { fontFamily: 'var(--mono)', fontSize: 12 } as const;
  let body: ReactNode;
  if (s.statsMode === 'none') {
    body = <div style={{ color: 'var(--muted)' }}>(planner chưa đọc thống kê)</div>;
  } else if (s.statsMode === 'class') {
    body = (
      <div style={{ ...mono, lineHeight: '22px' }}>
        <div>pg_class (orders)</div>
        <div>
          reltuples = <b>{s.fresh ? '1.000.000' : '400.000'}</b>
        </div>
        <div>
          relpages = <b>{s.fresh ? '10.000' : '4.000'}</b>
        </div>
        <div>
          số trang hiện tại = <b>10.000</b>
        </div>
        <div style={{ marginTop: 6, fontFamily: 'var(--hand)', fontSize: 14 }}>
          ⇒ ước lượng {s.fresh ? '1.000.000 / 10.000' : '400.000 / 4.000'} × 10.000 = <b>1.000.000 hàng</b>
        </div>
      </div>
    );
  } else if (s.statsMode === 'mcv') {
    body = (
      <div>
        <div style={{ ...mono, marginBottom: 4 }}>pg_stats orders.status · n_distinct = 4</div>
        {mcv.map(([v, f]) => (
          <div
            key={v}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              ...mono,
              lineHeight: '24px',
              padding: '0 4px',
              borderRadius: 4,
              background: v === 'pending' ? 'color-mix(in srgb, var(--c-dns) 22%, transparent)' : 'transparent',
              fontWeight: v === 'pending' ? 700 : 400,
            }}
          >
            <span style={{ width: 70 }}>{v}</span>
            <span style={{ flex: 1, height: 10, background: 'var(--line-2)', borderRadius: 3, position: 'relative' }}>
              <span
                style={{
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  bottom: 0,
                  width: `${Math.max(1.5, f * 100)}%`,
                  background: 'var(--c-dns)',
                  borderRadius: 3,
                }}
              />
            </span>
            <span style={{ width: 52, textAlign: 'right' }}>{f.toLocaleString('vi-VN')}</span>
          </div>
        ))}
        <div style={{ marginTop: 4, fontSize: 13.5, color: 'var(--muted)' }}>
          most_common_vals / most_common_freqs
        </div>
      </div>
    );
  } else if (s.statsMode === 'hist') {
    const max = HIST.length - 1;
    body = (
      <div>
        <div style={{ ...mono, marginBottom: 6 }}>orders.total · histogram_bounds (10 khoảng)</div>
        <div style={{ display: 'flex', gap: 2, alignItems: 'flex-end', height: 60 }}>
          {HIST.slice(0, max).map((b, i) => {
            const hit = i === 8;
            const after = i > 8;
            return (
              <div
                key={b}
                style={{
                  flex: 1,
                  height: 50,
                  borderRadius: 3,
                  background: after
                    ? 'var(--c-dns)'
                    : hit
                      ? 'linear-gradient(90deg, var(--line-2) 50%, var(--c-dns) 50%)'
                      : 'var(--line-2)',
                }}
              />
            );
          })}
        </div>
        <div style={{ ...mono, fontSize: 10.5, marginTop: 4, lineHeight: '15px', overflowWrap: 'anywhere' }}>
          {'{' + HIST.join(', ') + '}'}
        </div>
        <div style={{ marginTop: 6, fontSize: 14 }}>
          total &gt; 1300: khoảng [1000, 1600), qua 8,5/10 → sel = <b>0,15</b>
        </div>
      </div>
    );
  } else {
    body = (
      <div style={{ ...mono, lineHeight: '22px' }}>
        <div>customers: reltuples = 50.000</div>
        <div>
          country MCV: VN <b>0,20</b>, US 0,15, JP 0,12…
        </div>
        <div>customers.id: n_distinct = -1 (duy nhất)</div>
        <div>orders.customer_id: n_distinct ≈ 48.000</div>
        <div style={{ marginTop: 6, fontFamily: 'var(--hand)', fontSize: 14 }}>
          ⇒ 'VN' ≈ <b>10.000</b> hàng · sel(join) = 1 / 50.000
        </div>
      </div>
    );
  }
  return (
    <div className="minitable tone-dns" style={{ padding: '6px 10px', height: '100%' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
        <span style={{ fontSize: 15 }}>Thống kê</span>
        <span style={{ fontSize: 13, color: s.fresh ? 'var(--c-ok)' : 'var(--c-danger)' }}>
          {s.fresh ? 'mới (sau khi nạp)' : 'cũ: ANALYZE lúc 01:00'}
        </span>
      </div>
      {body}
    </div>
  );
}

function CostPanel({ s }: { s: S }) {
  if (!s.costs)
    return (
      <div className="minitable tone-kernel" style={{ padding: '6px 10px', height: '100%' }}>
        <div style={{ fontSize: 15, marginBottom: 6 }}>Chi phí ước lượng</div>
        <div style={{ color: 'var(--muted)', fontSize: 14 }}>(chưa so sánh phương án nào)</div>
      </div>
    );
  const max = Math.max(...s.costs.items.map((i) => i.cost));
  return (
    <div className="minitable tone-kernel" style={{ padding: '6px 10px', height: '100%' }}>
      <div style={{ fontSize: 15, marginBottom: 6 }}>{s.costs.title}</div>
      {s.costs.items.map((it) => (
        <div
          key={it.label}
          style={{
            padding: '2px 6px',
            marginBottom: 4,
            borderRadius: 6,
            background: it.win ? 'color-mix(in srgb, var(--c-ok) 22%, transparent)' : 'transparent',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 14, lineHeight: '19px' }}>
            <span style={{ whiteSpace: 'nowrap', fontWeight: it.win ? 700 : 400 }}>
              {it.win ? '✓ ' : ''}
              {it.label}
            </span>
            <span style={{ fontFamily: 'var(--mono)', fontSize: 12, fontWeight: it.win ? 700 : 400, whiteSpace: 'nowrap' }}>
              {fmt(it.cost)}
            </span>
          </div>
          <div style={{ height: 5, background: 'var(--line-2)', borderRadius: 3, marginTop: 2 }}>
            <div
              style={{
                height: 5,
                borderRadius: 3,
                width: `${Math.max(2, (Math.log10(it.cost) / Math.log10(max)) * 100)}%`,
                background: it.win ? 'var(--c-ok)' : 'var(--c-kernel)',
              }}
            />
          </div>
        </div>
      ))}
      <div style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 2 }}>{s.costs.foot} (thanh: thang log)</div>
    </div>
  );
}

const fmtRows = (n: number) => (n < 10 && n % 1 !== 0 ? n.toLocaleString('vi-VN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : fmt(n));

function PlanPanel({ s }: { s: S }) {
  const cell = { padding: '2px 8px', whiteSpace: 'nowrap' as const, textAlign: 'right' as const };
  return (
    <div className="minitable tone-net" style={{ padding: '6px 10px', height: '100%' }}>
      <div style={{ fontSize: 15, marginBottom: 2 }}>{s.planTitle}</div>
      {!s.plan ? (
        <div style={{ color: 'var(--muted)', fontSize: 14 }}>(chưa có kế hoạch)</div>
      ) : (
        <table style={{ fontSize: 11.5 }}>
          <thead>
            <tr>
              <th>node</th>
              <th style={{ textAlign: 'right' }}>cost</th>
              <th style={{ textAlign: 'right' }}>rows ước lượng</th>
              <th style={{ textAlign: 'right' }}>actual rows</th>
              <th style={{ textAlign: 'right' }}>loops</th>
            </tr>
          </thead>
          <tbody>
            {s.plan.map((p, i) => {
              const ratio = p.act === null ? 1 : Math.max(p.act, 0.01) / Math.max(p.est, 0.01);
              const bad = p.act !== null && (ratio > 10 || ratio < 0.1) && !(p.est === 1 && p.act < 1);
              return (
                <tr key={i} className={p.hl ? 'is-hl' : undefined}>
                  <td style={{ padding: '2px 8px', whiteSpace: 'nowrap', paddingLeft: 8 + p.depth * 16 }}>
                    {p.depth > 0 ? '→ ' : ''}
                    {p.node}
                  </td>
                  <td style={cell}>{p.cost < 10 ? p.cost.toLocaleString('vi-VN') : fmt(p.cost)}</td>
                  <td style={cell}>{fmt(p.est)}</td>
                  <td style={{ ...cell, color: bad ? 'var(--c-danger)' : p.act === null ? 'var(--muted)' : 'var(--c-ok)', fontWeight: bad ? 700 : 400 }}>
                    {p.act === null ? '—' : fmtRows(p.act)}
                  </td>
                  <td style={{ ...cell, color: p.loops !== null && p.loops > 1 ? 'var(--c-danger)' : undefined, fontWeight: p.loops !== null && p.loops > 1 ? 700 : 400 }}>
                    {p.loops === null ? '—' : fmt(p.loops)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  return (
    <Stage label="Mô phỏng query planner">
      <Html x={20} y={8} w={920} h={58}>
        <div className="minitable tone-app" style={{ padding: '5px 12px', fontFamily: 'var(--mono)', fontSize: 12.5, lineHeight: '19px' }}>
          <div>SELECT c.name, o.total FROM orders o JOIN customers c ON c.id = o.customer_id</div>
          <div>
            WHERE o.status = <b>'pending'</b> AND c.country = 'VN';
            <span style={{ fontFamily: 'var(--hand)', fontSize: 14, color: 'var(--muted)', marginLeft: 16 }}>
              orders: 1.000.000 hàng · customers: 50.000 hàng
            </span>
          </div>
        </div>
      </Html>

      {STAGES.map((st, i) => {
        const y = 78 + i * 76;
        const active = s.stage === st.key;
        const passed = s.passed.includes(st.key);
        return (
          <g key={st.key}>
            <Box
              x={20}
              y={y}
              w={190}
              h={62}
              title={st.title}
              sub={st.sub}
              tone={active || passed ? st.tone : 'muted'}
              active={active}
              dim={!active && !passed}
              dashed={st.key === 'analyze' && !active}
            />
            {i < 3 && <Wire from={[115, y + 62]} to={[115, y + 76]} arrow="end" tone={passed ? st.tone : 'muted'} />}
          </g>
        );
      })}
      <Wire from={[210, 412]} to={[226, 220]} dashed tone="dns" arrow="end" active={s.stage === 'analyze'} />

      <Html x={226} y={76} w={340} h={226}>
        <StatsPanel s={s} />
      </Html>
      <Html x={580} y={76} w={360} h={226}>
        <CostPanel s={s} />
      </Html>
      <Html x={226} y={310} w={714} h={154}>
        <PlanPanel s={s} />
      </Html>

      <Html x={20} y={472} w={920} h={58}>
        <div className={`minitable tone-${s.msgTone}`} style={{ padding: '6px 12px', height: '100%', fontSize: 15, lineHeight: '20px' }}>
          {s.msg || 'Bấm ▶ để bắt đầu.'}
        </div>
      </Html>
      {s.clock && <Pill x={20} y={448} text={`⏱ ${s.clock}`} tone={s.msgTone === 'danger' ? 'danger' : 'ok'} solid />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần query planner?</h2>
      <p>
        SQL là ngôn ngữ <b>khai báo</b>: bạn nói muốn kết quả gì, không nói đọc bảng nào trước, dùng index nào, nối bằng thuật toán nào. Một câu
        JOIN 3 bảng có hàng trăm kế hoạch khả dĩ, và kế hoạch tốt nhất với kế hoạch tệ nhất có thể chênh nhau hàng nghìn lần. Query planner
        (optimizer) là phần của database chọn kế hoạch. PostgreSQL, MySQL, SQL Server, Oracle đều dùng <b>tối ưu dựa trên chi phí</b>{' '}
        (cost-based): ước lượng chi phí từng phương án rồi chọn rẻ nhất.
      </p>
      <p>
        Hiểu planner giúp bạn trả lời câu hỏi kinh điển trong production: <i>"Hôm qua API này chạy 50 ms, hôm nay 12 giây, code không đổi gì"</i>.
      </p>

      <h2>Đường đi của một câu truy vấn (PostgreSQL)</h2>
      <ol>
        <li>
          <b>Parser</b>: kiểm tra ngữ pháp, dựng parse tree. Chưa đụng tới catalog.
        </li>
        <li>
          <b>Analyzer</b>: tra system catalog để gắn tên với bảng/cột thật, kiểu dữ liệu, quyền.
        </li>
        <li>
          <b>Rewriter</b>: áp rule, mở view thành truy vấn con.
        </li>
        <li>
          <b>Planner</b>: sinh các đường truy cập (seq scan, index scan, bitmap…), các thứ tự và phương pháp join, ước lượng chi phí, chọn rẻ
          nhất.
        </li>
        <li>
          <b>Executor</b>: chạy cây kế hoạch theo mô hình "kéo": node cha gọi node con lấy từng hàng.
        </li>
      </ol>

      <h2>Thống kê: planner biết gì về dữ liệu</h2>
      <table>
        <thead>
          <tr>
            <th>Thống kê</th>
            <th>Ở đâu</th>
            <th>Dùng để</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>reltuples</code>, <code>relpages</code>
            </td>
            <td>pg_class</td>
            <td>Số hàng, số trang (nhân với số trang hiện tại để cập nhật)</td>
          </tr>
          <tr>
            <td>
              <code>null_frac</code>
            </td>
            <td>pg_stats</td>
            <td>
              <code>IS NULL</code> / <code>IS NOT NULL</code>
            </td>
          </tr>
          <tr>
            <td>
              <code>n_distinct</code>
            </td>
            <td>pg_stats</td>
            <td>Số giá trị khác nhau (số âm = tỉ lệ theo số hàng). Dùng cho GROUP BY và JOIN</td>
          </tr>
          <tr>
            <td>
              <code>most_common_vals</code> / <code>freqs</code>
            </td>
            <td>pg_stats</td>
            <td>
              Điều kiện <code>=</code> trên giá trị phổ biến, nhận ra dữ liệu lệch
            </td>
          </tr>
          <tr>
            <td>
              <code>histogram_bounds</code>
            </td>
            <td>pg_stats</td>
            <td>
              Điều kiện khoảng (<code>&lt;</code>, <code>&gt;</code>, BETWEEN) trên các giá trị ngoài MCV
            </td>
          </tr>
          <tr>
            <td>
              <code>correlation</code>
            </td>
            <td>pg_stats</td>
            <td>Thứ tự vật lý có khớp thứ tự cột không: quyết định Index Scan đọc trang tuần tự hay ngẫu nhiên</td>
          </tr>
        </tbody>
      </table>
      <p>
        <code>ANALYZE</code> lấy mẫu 300 × <code>default_statistics_target</code> hàng (mặc định 30.000), nên chạy nhanh cả với bảng hàng trăm
        triệu hàng. MCV giữ tối đa <code>default_statistics_target</code> giá trị, histogram có chừng đó khoảng.
      </p>

      <h2>Từ thống kê tới số hàng ước lượng</h2>
      <ul>
        <li>
          <code>col = 'x'</code>: x có trong MCV → dùng tần suất; không có → chia đều phần còn lại cho các giá trị khác.
        </li>
        <li>
          <code>col &gt; x</code>: tìm khoảng histogram chứa x, nội suy tuyến tính.
        </li>
        <li>
          <code>A AND B</code>: <b>nhân</b> hai selectivity, giả định độc lập. Sai khi cột tương quan (city = 'Hà Nội' AND district = 'Cầu Giấy':
          biết district là biết city). Ước lượng bị thấp đi nhiều lần.
        </li>
        <li>
          JOIN trên <code>a.x = b.y</code>: rows(a) × rows(b) / max(n_distinct(x), n_distinct(y)).
        </li>
        <li>
          Biểu thức không có thống kê (<code>lower(email) = …</code>, <code>json-&gt;&gt;'k' = …</code>): dùng hằng số mặc định (khoảng 0,5%
          cho <code>=</code>, 33% cho so sánh khoảng). Tạo index trên biểu thức thì ANALYZE sẽ thu thập thống kê cho biểu thức đó.
        </li>
      </ul>

      <h2>Mô hình chi phí</h2>
      <p>
        Đơn vị chi phí là tuỳ ý, mốc là <code>seq_page_cost = 1</code> (đọc một trang tuần tự). Các tham số chính:{' '}
        <code>random_page_cost = 4</code>, <code>cpu_tuple_cost = 0.01</code>, <code>cpu_index_tuple_cost = 0.005</code>,{' '}
        <code>cpu_operator_cost = 0.0025</code>, cộng <code>effective_cache_size</code> (planner giả định bao nhiêu dữ liệu đã nằm trong cache).
        Trong <code>EXPLAIN</code>, <code>cost=0.29..8.31</code> là chi phí khởi động (trước hàng đầu tiên) và chi phí tổng.
      </p>
      <p className="muted">
        Mô phỏng dùng công thức đơn giản hoá (file code planner) với số làm tròn. Planner thật còn tính correlation, cache qua nhiều vòng lặp, chi phí
        khởi động, song song (parallel workers)… Thứ tự lớn nhỏ giữa các phương án thì giống.
      </p>
      <p>
        Trên SSD, chênh lệch đọc ngẫu nhiên và tuần tự nhỏ hơn đĩa quay nhiều, nên nhiều hệ thống đặt <code>random_page_cost = 1.1</code> để
        planner bớt "sợ" index.
      </p>

      <h2>Chọn đường truy cập và phương pháp JOIN</h2>
      <table>
        <thead>
          <tr>
            <th>Lựa chọn</th>
            <th>Thắng khi</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Seq Scan</td>
            <td>Lấy phần lớn bảng, bảng nhỏ, hoặc không có index phù hợp</td>
          </tr>
          <tr>
            <td>Index Scan</td>
            <td>Rất ít hàng, cần thứ tự của index (ORDER BY … LIMIT), hoặc là vòng trong của Nested Loop</td>
          </tr>
          <tr>
            <td>Bitmap Heap Scan</td>
            <td>Lượng hàng vừa phải rải rác nhiều trang; kết hợp nhiều index bằng BitmapAnd/BitmapOr</td>
          </tr>
          <tr>
            <td>Nested Loop</td>
            <td>Vòng ngoài ít hàng, vòng trong tra được bằng index</td>
          </tr>
          <tr>
            <td>Hash Join</td>
            <td>Hai bên đều lớn, điều kiện bằng; bên nhỏ vừa work_mem</td>
          </tr>
          <tr>
            <td>Merge Join</td>
            <td>Hai bên đã sắp theo khoá join sẵn (từ index), hoặc kết quả cần sắp</td>
          </tr>
        </tbody>
      </table>
      <p>
        Chi tiết hơn: bài <a href="#/lesson/indexing">Index</a>, <a href="#/lesson/btree">B-tree</a>,{' '}
        <a href="#/lesson/join-algorithms">Thuật toán JOIN</a>. Thứ tự join: PostgreSQL thử bằng quy hoạch động khi số bảng ≤{' '}
        <code>join_collapse_limit</code> (8); từ <code>geqo_threshold</code> (12) bảng trở lên chuyển sang thuật toán di truyền (GEQO) để không
        nổ tổ hợp.
      </p>

      <h2>Đọc EXPLAIN ANALYZE</h2>
      <pre>
        <code>{`Nested Loop  (cost=37.0..5697 rows=400) (actual time=3.1..11380 rows=119950 loops=1)
  ->  Bitmap Heap Scan on orders o  (cost=37.0..4997 rows=2000)
                                    (actual time=3.0..1450 rows=600800 loops=1)
        Recheck Cond: (status = 'pending'::text)
        Rows Removed by Index Recheck: 314400
        Heap Blocks: exact=2140 lossy=7860
        ->  Bitmap Index Scan on idx_orders_status  (cost=0..37 rows=2000)
                                    (actual time=2.9..2.9 rows=600800 loops=1)
  ->  Index Scan using customers_pkey on customers c  (cost=0.29..0.35 rows=1)
                                    (actual time=0.015..0.015 rows=0.20 loops=600800)
        Index Cond: (id = o.customer_id)
        Filter: (country = 'VN'::text)
Execution Time: 11402 ms`}</code>
      </pre>
      <ul>
        <li>Đọc từ trong ra ngoài. Node thụt sâu nhất chạy trước.</li>
        <li>
          <code>rows</code> (ước lượng) và <code>actual rows</code> là trung bình <b>mỗi vòng</b>. Thời gian thực của node ≈ actual time × loops:
          0,015 ms × 600.800 ≈ 9 giây.
        </li>
        <li>Tìm node sâu nhất có rows lệch actual rows từ 10 lần trở lên: đó là gốc rễ, các node trên chỉ là hệ quả.</li>
        <li>
          <code>Rows Removed by Filter</code> lớn: đọc nhiều mà bỏ nhiều, thiếu index hoặc index sai cột. <code>Buffers: read</code> lớn: dữ
          liệu không nằm trong cache.
        </li>
        <li>
          <code>EXPLAIN ANALYZE</code> <b>chạy thật</b> câu lệnh. Với UPDATE/DELETE hãy bọc trong <code>BEGIN; … ROLLBACK;</code>.
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>ANALYZE sau mỗi lần nạp/xoá lớn</b>, ngay trong job ETL. Autovacuum chỉ ANALYZE khi số thay đổi vượt{' '}
          <code>50 + 0.1 × reltuples</code>, và còn phải chờ tới lượt. Bảng tạm (temporary table) <b>không bao giờ</b> được autovacuum xử lý: tự
          ANALYZE nếu JOIN với nó. Trước PostgreSQL 18, <code>pg_upgrade</code> không mang thống kê sang bản mới: chạy{' '}
          <code>vacuumdb --all --analyze-in-stages</code> ngay sau khi nâng cấp.
        </li>
        <li>
          <b>Bảng rất lớn</b>: giảm <code>autovacuum_analyze_scale_factor</code> cho riêng bảng đó (0.01 hoặc thấp hơn), nếu không dữ liệu mới
          nhất (thứ được truy vấn nhiều nhất) luôn nằm ngoài histogram: <code>created_at &gt; now() - interval '1 hour'</code> bị ước lượng gần
          bằng 0.
        </li>
        <li>
          <b>Cột phân bố lệch</b> (vài tenant chiếm phần lớn dữ liệu): tăng độ chi tiết riêng cho cột,{' '}
          <code>ALTER TABLE orders ALTER COLUMN tenant_id SET STATISTICS 1000; ANALYZE orders;</code>.
        </li>
        <li>
          <b>Cột tương quan</b>: <code>CREATE STATISTICS st_city_district (dependencies, ndistinct, mcv) ON city, district FROM addresses;</code>{' '}
          rồi ANALYZE. Planner thôi nhân selectivity như thể độc lập.
        </li>
        <li>
          <b>Prepared statement và generic plan</b>: với <code>plan_cache_mode = auto</code>, 5 lần đầu PostgreSQL lập kế hoạch riêng theo giá
          trị tham số, sau đó có thể chuyển sang một <i>generic plan</i> dùng chung. Với dữ liệu lệch, generic plan tối ưu cho "giá trị trung
          bình" có thể rất tệ cho tenant lớn. Driver (JDBC, pgx, node-postgres với named statements) dùng prepared statement ngầm. Thử{' '}
          <code>SET plan_cache_mode = force_custom_plan</code> khi điều tra.
        </li>
        <li>
          <b>Phát hiện plan regression</b>: <code>pg_stat_statements</code> (theo dõi mean_exec_time theo thời gian) và <code>auto_explain</code>{' '}
          (<code>auto_explain.log_min_duration = '500ms'</code>, <code>log_analyze = on</code>) để có kế hoạch thật của câu chậm ngay trong log,
          không cần tái hiện.
        </li>
        <li>
          <b>Đừng tắt planner bằng tay ở production.</b> <code>SET enable_nestloop = off</code> hữu ích để thử nghiệm trong một session, không
          phải cách sửa. Sửa gốc: thống kê, index, cách viết truy vấn. PostgreSQL không có hint chính thức; extension <code>pg_hint_plan</code>{' '}
          là lựa chọn cuối.
        </li>
      </ul>

      <h2>MySQL khác gì?</h2>
      <ul>
        <li>
          Cũng là optimizer dựa trên chi phí. InnoDB lưu thống kê bền vững (<code>innodb_stats_persistent</code>), lấy mẫu theo số trang (
          <code>innodb_stats_persistent_sample_pages</code>, mặc định 20) và tự tính lại khi khoảng 10% bảng thay đổi. Chạy tay bằng{' '}
          <code>ANALYZE TABLE orders;</code>.
        </li>
        <li>
          Với điều kiện khoảng/IN trên cột có index, MySQL thường "lặn" thẳng vào index để đếm (<i>index dive</i>, tới{' '}
          <code>eq_range_index_dive_limit</code> = 200 giá trị) thay vì chỉ dựa vào thống kê.
        </li>
        <li>
          Histogram (MySQL 8.0+) cho cột <b>không có index</b>: <code>ANALYZE TABLE orders UPDATE HISTOGRAM ON status WITH 64 BUCKETS;</code>.
          Histogram không tự cập nhật theo mặc định: nhớ chạy lại sau khi dữ liệu đổi nhiều.
        </li>
        <li>
          <code>EXPLAIN FORMAT=TREE</code> và <code>EXPLAIN ANALYZE</code> (8.0.18+) hiển thị cây kế hoạch với số hàng ước lượng và thực tế. Hash
          join có từ 8.0.18; trước đó chỉ có nested loop (kèm block nested loop).
        </li>
        <li>
          MySQL có hint chính thức: <code>SELECT /*+ JOIN_ORDER(c, o) NO_INDEX(o idx_orders_status) */ …</code>, và index hint{' '}
          <code>FORCE INDEX</code>, <code>IGNORE INDEX</code>. Dùng tiết kiệm: hint đúng hôm nay có thể sai khi dữ liệu lớn lên.
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Chỉ chạy <code>EXPLAIN</code> rồi kết luận.</b> EXPLAIN chỉ có ước lượng; thiếu ANALYZE thì không thấy được chỗ ước lượng sai.
        </li>
        <li>
          <b>Thử trên máy dev với 1.000 hàng.</b> Planner chọn Seq Scan cho bảng nhỏ là đúng. Kế hoạch phụ thuộc dữ liệu: cần dữ liệu cỡ
          production (hoặc ít nhất thống kê tương tự) để tái hiện.
        </li>
        <li>
          <b>Thấy Seq Scan là thêm index.</b> Nếu truy vấn lấy 60% bảng, Seq Scan là lựa chọn đúng. Đọc rows và Rows Removed by Filter trước khi
          kết luận.
        </li>
        <li>
          <b>Bọc cột trong hàm hoặc ép kiểu</b>: <code>WHERE date(created_at) = …</code> vừa mất index vừa mất thống kê (ước lượng bằng hằng số).
        </li>
        <li>
          <b>Đọc nhầm rows trong vòng lặp</b>: <code>rows=1 loops=500000</code> nghĩa là 500.000 hàng, không phải 1.
        </li>
        <li>
          <b>Nạp dữ liệu xong chạy báo cáo ngay</b> trong cùng job, không ANALYZE ở giữa: đúng kịch bản của bài này.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>
          <b>Cùng câu SQL, hôm qua nhanh hôm nay chậm, code không đổi. Bạn điều tra thế nào?</b> So kế hoạch cũ/mới (auto_explain,
          pg_stat_statements), chạy EXPLAIN (ANALYZE, BUFFERS), tìm node lệch rows; kiểm tra last_autoanalyze, n_mod_since_analyze, dữ liệu vừa
          nạp, generic plan của prepared statement, cache lạnh sau restart.
        </li>
        <li>
          <b>Vì sao planner không dùng index dù có?</b> Điều kiện kém chọn lọc, ước lượng sai, cột bị bọc hàm/ép kiểu, collation, bảng quá nhỏ,
          hoặc random_page_cost cao so với phần cứng.
        </li>
        <li>
          <b>Nested Loop, Hash Join, Merge Join: khi nào dùng cái nào?</b> NL khi vòng ngoài nhỏ và vòng trong có index; Hash khi hai bên lớn,
          điều kiện bằng; Merge khi hai bên đã có thứ tự.
        </li>
        <li>
          <b>rows=10 nhưng actual rows=1.000.000: nguyên nhân có thể là gì?</b> Thống kê cũ, cột tương quan, giá trị lệch phân bố, biểu thức
          không có thống kê, generic plan.
        </li>
        <li>
          <b>ANALYZE và VACUUM khác nhau thế nào?</b> ANALYZE cập nhật thống kê cho planner; VACUUM dọn phiên bản hàng chết (bài{' '}
          <a href="#/lesson/mvcc">MVCC</a>). <code>VACUUM ANALYZE</code> làm cả hai.
        </li>
      </ol>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`-- Thống kê planner đang dùng
SELECT attname, null_frac, n_distinct, most_common_vals, most_common_freqs,
       histogram_bounds, correlation
FROM pg_stats WHERE tablename = 'orders';

-- Thống kê có cũ không?
SELECT relname, last_analyze, last_autoanalyze, n_mod_since_analyze, n_live_tup
FROM pg_stat_user_tables ORDER BY n_mod_since_analyze DESC LIMIT 10;

-- Chạy thật, có số trang đọc
EXPLAIN (ANALYZE, BUFFERS, SETTINGS) SELECT ...;

-- Thử giả thuyết trong MỘT session (không dùng ở production)
SET enable_nestloop = off;  EXPLAIN ANALYZE SELECT ...;  RESET enable_nestloop;

-- Tham số chi phí
SHOW random_page_cost; SHOW effective_cache_size; SHOW default_statistics_target;

-- Log kế hoạch của mọi câu chậm hơn 500 ms
LOAD 'auto_explain';
SET auto_explain.log_min_duration = '500ms';
SET auto_explain.log_analyze = on;

-- MySQL
ANALYZE TABLE orders;
EXPLAIN ANALYZE SELECT ...;     -- 8.0.18+
EXPLAIN FORMAT=TREE SELECT ...;`}</code>
      </pre>
      <p>
        Dán kết quả EXPLAIN ANALYZE vào công cụ trực quan hoá (ví dụ explain.dalibo.com hoặc explain.depesz.com) để thấy ngay node tốn thời
        gian nhất và chỗ ước lượng lệch.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'query-planner',
  section: 'db',
  order: 517,
  level: 'Middle',
  title: 'Query planner & đọc EXPLAIN',
  short: 'Query planner',
  summary:
    'Database chọn kế hoạch thực thi dựa trên thống kê: seq scan, index scan, thứ tự join, và vì sao thống kê cũ làm truy vấn chậm.',
  code: [
    { name: 'query.sql', lang: 'sql', source: SQL, caption: 'Nạp dữ liệu, truy vấn báo cáo, thống kê và ANALYZE' },
    { name: 'planner', lang: 'go', source: '', variants: PLANNER, caption: 'Planner ước lượng số hàng và chi phí (đơn giản hoá)' },
  ],
  inputs: [
    {
      key: 'stats',
      label: 'Thống kê của orders',
      type: 'select',
      options: [
        { value: 'stale', label: 'Cũ: ANALYZE trước khi nạp 600.000 hàng' },
        { value: 'fresh', label: 'Mới: ANALYZE ngay sau khi nạp' },
      ],
    },
  ],
  defaults: { stats: 'stale' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Câu SQL / parser' },
    { tone: 'kernel', label: 'Planner & chi phí ước lượng' },
    { tone: 'dns', label: 'Thống kê (pg_class, pg_stats, ANALYZE)' },
    { tone: 'net', label: 'Executor / cây kế hoạch' },
    { tone: 'ok', label: 'Phương án được chọn / ước lượng khớp' },
    { tone: 'danger', label: 'Ước lượng lệch nhiều' },
  ],
};

export default lesson;
