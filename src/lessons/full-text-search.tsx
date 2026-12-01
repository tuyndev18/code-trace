import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Dữ liệu & thuật toán ---------------- */

interface Doc {
  id: number;
  name: string;
}

const DOCS: Doc[] = [
  { id: 1, name: 'Điện thoại Samsung Galaxy chống nước' },
  { id: 2, name: 'Ốp lưng điện thoại iPhone' },
  { id: 3, name: 'Tai nghe Bluetooth chống ồn' },
  { id: 4, name: 'Sạc nhanh cho điện thoại Samsung' },
  { id: 5, name: 'Máy lọc nước Kangaroo' },
  { id: 6, name: 'Điện thoại iPhone 15 chính hãng' },
];

type QKey = 'samsung' | 'nodiac' | 'chong';
const QUERIES: Record<QKey, string> = {
  samsung: 'điện thoại samsung',
  nodiac: 'dien thoai iphone',
  chong: 'chống nước',
};
type Engine = 'pg' | 'es';

const STOP = new Set(['cho', 'va', 'cua']);
const fold = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd');
const tokenize = (t: string) => t.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
function analyze(text: string): string[] {
  return tokenize(fold(text.toLowerCase())).filter((t) => !STOP.has(t));
}

/** term -> danh sách doc id (tăng dần). Dữ liệu ví dụ mọi tf = 1. */
function buildIndex(docs: Doc[]) {
  const idx = new Map<string, number[]>();
  for (const d of docs)
    for (const t of analyze(d.name)) {
      const l = idx.get(t) ?? [];
      if (!l.includes(d.id)) l.push(d.id);
      idx.set(t, l);
    }
  return idx;
}
const tfOf = (term: string, d: Doc) => analyze(d.name).filter((x) => x === term).length;
const K1 = 1.2;
const B = 0.75;
/** BM25 của doc với thống kê tính trên tập `universe` (toàn index, hoặc một shard). */
function bm25(universe: Doc[], terms: string[], d: Doc) {
  const N = universe.length;
  const avgdl = universe.reduce((a, x) => a + analyze(x.name).length, 0) / N;
  const dl = analyze(d.name).length;
  const parts = terms.map((t) => {
    const n = universe.filter((x) => analyze(x.name).includes(t)).length;
    const tf = tfOf(t, d);
    const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
    const norm = K1 * (1 - B + (B * dl) / avgdl);
    return { t, n, idf, part: tf ? (idf * tf * (K1 + 1)) / (tf + norm) : 0 };
  });
  return { dl, avgdl, parts, score: parts.reduce((a, p) => a + p.part, 0) };
}
const shardOf = (id: number) => (id % 2 === 1 ? 0 : 1);

/* ---------------- State ---------------- */

type Panel = 'none' | 'pipeline' | 'index' | 'shards' | 'plan' | 'dual' | 'cdc' | 'pgtx';

interface ScoreRow {
  doc: number;
  dl: number;
  parts: string;
  score: number;
  alt?: number;
}

interface S {
  docMark: Record<number, { text: string; tone: Tone }>;
  docHl: number[];
  panel: Panel;
  pipeline: { label: string; value: string; chips?: boolean }[];
  hlTerms: string[];
  qTokens: string[];
  lists: { term: string; ids: number[] }[];
  inter: number[] | null;
  scores: ScoreRow[];
  scoreTitle: string;
  scoreNote: string;
  plan: string[];
  msg: { text: string; tone: Tone };
  syncStep: number;
}

/* ---------------- Code ---------------- */

const SQL = `-- Cách 1: LIKE có % ở đầu: B-tree vô dụng, phải quét mọi hàng
SELECT id, name FROM products WHERE name ILIKE '%điện thoại samsung%';

-- Cách 2: full-text search trong PostgreSQL
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE FUNCTION f_unaccent(text) RETURNS text      -- cam kết dictionary cố định
  LANGUAGE sql IMMUTABLE AS $$ SELECT public.unaccent('public.unaccent', $1) $$;
ALTER TABLE products ADD COLUMN tsv tsvector
  GENERATED ALWAYS AS (to_tsvector('simple', f_unaccent(name))) STORED;
CREATE INDEX idx_products_tsv ON products USING gin (tsv);

SELECT id, name, ts_rank(tsv, q) AS rank
FROM products, plainto_tsquery('simple', f_unaccent('điện thoại samsung')) q
WHERE tsv @@ q                                      -- dùng GIN index
ORDER BY rank DESC LIMIT 20;
`;

const ENGINE: CodeFile['variants'] = {
  go: {
    file: 'search.go',
    source: `// search.go: analyzer, inverted index, BM25 tự viết (đơn giản hoá)
var stop = map[string]bool{"cho": true, "va": true, "cua": true}

func analyze(text string) []string { «analyze»
	text = strings.ToLower(text) // 1. chữ thường «analyze»
	text = strings.ReplaceAll(stripMarks(text), "đ", "d") // 2. bỏ dấu: điện -> dien «analyze»
	var out []string «analyze»
	for _, t := range strings.FieldsFunc(text, notLetterOrDigit) { // 3. tách theo khoảng trắng, dấu câu «analyze»
		if !stop[t] { // 4. bỏ stopword «analyze»
			out = append(out, t) «analyze»
		} «analyze»
	} «analyze»
	return out «analyze»
} «analyze»

func buildIndex(docs []Doc) map[string][]Posting { «build»
	index := map[string][]Posting{} // term -> posting list «build»
	for _, d := range docs { // doc ID tăng dần «build»
		for pos, term := range analyze(d.Text) { «build»
			index[term] = append(index[term], Posting{d.ID, pos}) «build»
		} «build»
	} «build»
	return index
}

func search(index map[string][]Posting, query string, k int) []Hit {
	terms := analyze(query) // CÙNG analyzer lúc index «q-analyze»
	lists := postingsOf(index, terms) «sort-lists»
	slices.SortFunc(lists, func(a, b []int) int { return len(a) - len(b) }) // ngắn trước «sort-lists»
	result := lists[0] «intersect»
	for _, other := range lists[1:] { // AND: giao, bắt đầu từ list ngắn «intersect»
		result = intersect(result, other) «intersect»
	} «intersect»
	hits := make([]Hit, 0, len(result)) «rank»
	for _, d := range result { «rank»
		hits = append(hits, Hit{Score: bm25(d, terms), Doc: d}) «rank»
	} «rank»
	slices.SortFunc(hits, func(a, b Hit) int { return cmp.Compare(b.Score, a.Score) }) «rank»
	return hits[:min(k, len(hits))] «rank»
}

func bm25(doc int, terms []string) (score float64) { «bm25»
	const k1, b = 1.2, 0.75 «bm25»
	for _, t := range terms { «bm25»
		n, tf := docFreq(t), termFreq(t, doc) «bm25»
		idf := math.Log(1 + (N-n+0.5)/(n+0.5)) // từ hiếm -> idf cao «bm25»
		norm := k1 * (1 - b + b*docLen(doc)/avgdl) // văn bản dài -> bị trừ «bm25»
		score += idf * tf * (k1 + 1) / (tf + norm) // tf bão hoà dần «bm25»
	} «bm25»
	return score «bm25»
} «bm25»
`,
  },
  node: {
    file: 'search.ts',
    source: `// search.ts: analyzer, inverted index, BM25 tự viết (đơn giản hoá)
const STOP = new Set(["cho", "va", "cua"]);

function analyze(text: string): string[] { «analyze»
  text = text.toLowerCase(); // 1. chữ thường «analyze»
  text = text.normalize("NFD").replace(/\\p{M}/gu, "").replace(/đ/g, "d"); // 2. bỏ dấu: điện -> dien «analyze»
  const tokens = text.match(/[\\p{L}\\p{N}]+/gu) ?? []; // 3. tách theo khoảng trắng, dấu câu «analyze»
  return tokens.filter((t) => !STOP.has(t)); // 4. bỏ stopword «analyze»
} «analyze»

function buildIndex(docs: [number, string][]) { «build»
  const index = new Map<string, [number, number][]>(); // term -> posting list «build»
  for (const [docId, text] of docs) // docId tăng dần «build»
    analyze(text).forEach((term, pos) => { «build»
      if (!index.has(term)) index.set(term, []); «build»
      index.get(term)!.push([docId, pos]); «build»
    }); «build»
  return index;
}

function search(index: Index, query: string, k = 10) {
  const terms = analyze(query); // CÙNG analyzer lúc index «q-analyze»
  const lists = terms.map((t) => postings(index, t)).sort((a, b) => a.length - b.length); «sort-lists»
  let result = lists[0]; «intersect»
  for (const other of lists.slice(1)) // AND: giao, bắt đầu từ list ngắn «intersect»
    result = intersect(result, other); «intersect»
  const scored = result.map((d) => ({ score: bm25(d, terms), d })); «rank»
  return scored.sort((a, b) => b.score - a.score).slice(0, k); «rank»
}

function bm25(doc: number, terms: string[], k1 = 1.2, b = 0.75) { «bm25»
  let score = 0; «bm25»
  for (const t of terms) { «bm25»
    const n = docFreq(t), tf = termFreq(t, doc); «bm25»
    const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5)); // từ hiếm -> idf cao «bm25»
    const norm = k1 * (1 - b + (b * docLen(doc)) / avgdl); // văn bản dài -> bị trừ «bm25»
    score += (idf * tf * (k1 + 1)) / (tf + norm); // tf bão hoà dần «bm25»
  } «bm25»
  return score; «bm25»
} «bm25»
`,
  },
  java: {
    file: 'SearchEngine.java',
    source: `// SearchEngine.java: analyzer, inverted index, BM25 tự viết (đơn giản hoá)
static final Set<String> STOP = Set.of("cho", "va", "cua");

List<String> analyze(String text) { «analyze»
  text = text.toLowerCase(); // 1. chữ thường «analyze»
  text = Normalizer.normalize(text, Normalizer.Form.NFD) // 2. bỏ dấu: điện -> dien «analyze»
      .replaceAll("\\\\p{M}", "").replace("đ", "d"); «analyze»
  return Arrays.stream(text.split("[^\\\\p{L}\\\\p{N}]+")) // 3. tách theo khoảng trắng, dấu câu «analyze»
      .filter(t -> !t.isEmpty() && !STOP.contains(t)).toList(); // 4. bỏ stopword «analyze»
} «analyze»

Map<String, List<Posting>> buildIndex(List<Doc> docs) { «build»
  Map<String, List<Posting>> index = new HashMap<>(); // term -> posting list «build»
  for (Doc d : docs) { // doc id tăng dần «build»
    List<String> terms = analyze(d.text()); «build»
    for (int pos = 0; pos < terms.size(); pos++) «build»
      index.computeIfAbsent(terms.get(pos), t -> new ArrayList<>()).add(new Posting(d.id(), pos)); «build»
  } «build»
  return index;
}

List<Hit> search(Map<String, List<Posting>> index, String query, int k) {
  List<String> terms = analyze(query); // CÙNG analyzer lúc index «q-analyze»
  List<List<Integer>> lists = terms.stream().map(t -> postings(index, t)) «sort-lists»
      .sorted(Comparator.comparingInt(List::size)).toList(); «sort-lists»
  List<Integer> result = lists.get(0); «intersect»
  for (List<Integer> other : lists.subList(1, lists.size())) // AND: giao, bắt đầu từ list ngắn «intersect»
    result = intersect(result, other); «intersect»
  return result.stream().map(d -> new Hit(bm25(d, terms), d)) «rank»
      .sorted(Comparator.comparingDouble(Hit::score).reversed()).limit(k).toList(); «rank»
}

double bm25(int doc, List<String> terms) { «bm25»
  double k1 = 1.2, b = 0.75, score = 0; «bm25»
  for (String t : terms) { «bm25»
    double n = docFreq(t), tf = termFreq(t, doc); «bm25»
    double idf = Math.log(1 + (N - n + 0.5) / (n + 0.5)); // từ hiếm -> idf cao «bm25»
    double norm = k1 * (1 - b + b * docLen(doc) / avgdl); // văn bản dài -> bị trừ «bm25»
    score += idf * tf * (k1 + 1) / (tf + norm); // tf bão hoà dần «bm25»
  } «bm25»
  return score; «bm25»
} «bm25»
`,
  },
  csharp: {
    file: 'SearchEngine.cs',
    source: `// SearchEngine.cs: analyzer, inverted index, BM25 tự viết (đơn giản hoá)
static readonly HashSet<string> Stop = ["cho", "va", "cua"];

List<string> Analyze(string text) { «analyze»
    text = text.ToLowerInvariant(); // 1. chữ thường «analyze»
    text = Regex.Replace(text.Normalize(NormalizationForm.FormD), @"\\p{Mn}", "") // 2. bỏ dấu: điện -> dien «analyze»
        .Replace("đ", "d"); «analyze»
    var tokens = Regex.Matches(text, @"\\w+").Select(m => m.Value); // 3. tách theo khoảng trắng, dấu câu «analyze»
    return tokens.Where(t => !Stop.Contains(t)).ToList(); // 4. bỏ stopword «analyze»
} «analyze»

Dictionary<string, List<(int Doc, int Pos)>> BuildIndex(IEnumerable<(int Id, string Text)> docs) { «build»
    var index = new Dictionary<string, List<(int Doc, int Pos)>>(); // term -> posting list «build»
    foreach (var (id, text) in docs) // id tăng dần «build»
        foreach (var (term, pos) in Analyze(text).Select((t, i) => (t, i))) { «build»
            if (!index.ContainsKey(term)) index[term] = []; «build»
            index[term].Add((id, pos)); «build»
        } «build»
    return index;
}

IEnumerable<(double Score, int Doc)> Search(Index index, string query, int k = 10) {
    var terms = Analyze(query); // CÙNG analyzer lúc index «q-analyze»
    var lists = terms.Select(t => Postings(index, t)).OrderBy(l => l.Count).ToList(); «sort-lists»
    var result = lists[0]; «intersect»
    foreach (var other in lists.Skip(1)) // AND: giao, bắt đầu từ list ngắn «intersect»
        result = Intersect(result, other); «intersect»
    return result.Select(d => (Score: Bm25(d, terms), Doc: d)) «rank»
        .OrderByDescending(x => x.Score).Take(k); «rank»
}

double Bm25(int doc, List<string> terms, double k1 = 1.2, double b = 0.75) { «bm25»
    double score = 0; «bm25»
    foreach (var t in terms) { «bm25»
        double n = DocFreq(t), tf = TermFreq(t, doc); «bm25»
        var idf = Math.Log(1 + (N - n + 0.5) / (n + 0.5)); // từ hiếm -> idf cao «bm25»
        var norm = k1 * (1 - b + b * DocLen(doc) / AvgDl); // văn bản dài -> bị trừ «bm25»
        score += idf * tf * (k1 + 1) / (tf + norm); // tf bão hoà dần «bm25»
    } «bm25»
    return score; «bm25»
} «bm25»
`,
  },
  rust: {
    file: 'search.rs',
    source: `// search.rs: analyzer, inverted index, BM25 tự viết (đơn giản hoá)
const STOP: [&str; 3] = ["cho", "va", "cua"];

fn analyze(text: &str) -> Vec<String> { «analyze»
    let text = text.to_lowercase(); // 1. chữ thường «analyze»
    let text: String = text.nfd().filter(|c| !is_combining_mark(*c)).collect(); // 2. bỏ dấu: điện -> dien «analyze»
    let text = text.replace('đ', "d"); «analyze»
    text.split(|c: char| !c.is_alphanumeric()) // 3. tách theo khoảng trắng, dấu câu «analyze»
        .filter(|t| !t.is_empty() && !STOP.contains(t)) // 4. bỏ stopword «analyze»
        .map(String::from).collect() «analyze»
} «analyze»

fn build_index(docs: &[(u32, String)]) -> HashMap<String, Vec<(u32, usize)>> { «build»
    let mut index: HashMap<String, Vec<(u32, usize)>> = HashMap::new(); // term -> posting list «build»
    for (doc_id, text) in docs { // doc_id tăng dần «build»
        for (pos, term) in analyze(text).into_iter().enumerate() { «build»
            index.entry(term).or_default().push((*doc_id, pos)); «build»
        } «build»
    } «build»
    index
}

fn search(index: &Index, query: &str, k: usize) -> Vec<(f64, u32)> {
    let terms = analyze(query); // CÙNG analyzer lúc index «q-analyze»
    let mut lists: Vec<Vec<u32>> = terms.iter().map(|t| postings(index, t)).collect(); «sort-lists»
    lists.sort_by_key(|l| l.len()); «sort-lists»
    let mut result = lists[0].clone(); «intersect»
    for other in &lists[1..] { // AND: giao, bắt đầu từ list ngắn «intersect»
        result = intersect(&result, other); «intersect»
    } «intersect»
    let mut scored: Vec<_> = result.iter().map(|&d| (bm25(d, &terms), d)).collect(); «rank»
    scored.sort_by(|a, b| b.0.total_cmp(&a.0)); «rank»
    scored.truncate(k); «rank»
    scored «rank»
}

fn bm25(doc: u32, terms: &[String]) -> f64 { «bm25»
    let (k1, b) = (1.2, 0.75); «bm25»
    terms.iter().map(|t| { «bm25»
        let (n, tf) = (doc_freq(t), term_freq(t, doc)); «bm25»
        let idf = (1.0 + (N - n + 0.5) / (n + 0.5)).ln(); // từ hiếm -> idf cao «bm25»
        let norm = k1 * (1.0 - b + b * doc_len(doc) / AVGDL); // văn bản dài -> bị trừ «bm25»
        idf * tf * (k1 + 1.0) / (tf + norm) // tf bão hoà dần «bm25»
    }).sum() «bm25»
} «bm25»
`,
  },
};

const ES = `PUT /products
{ "settings": { "number_of_shards": 2,
    "analysis": { "analyzer": { "vi_fold": {
      "tokenizer": "standard",
      "filter": ["lowercase", "asciifolding"] } } } },
  "mappings": { "properties": {
    "name": { "type": "text", "analyzer": "vi_fold" } } } }

GET /products/_search
{ "query": { "match": { "name": {
    "query": "điện thoại samsung", "operator": "and" } } } }

# Đồng bộ từ database sang Elasticsearch
#  ✗ dual write: app ghi DB rồi gọi ES -> lỗi giữa chừng = lệch
#  ✓ CDC: Debezium đọc WAL/binlog -> Kafka -> indexer -> ES
#  ✓ outbox: ghi bảng outbox cùng transaction -> relay -> ES
`;

function lineIn(src: string, needle: string, from = 1): number {
  const lines = src.split('\n');
  for (let i = from - 1; i < lines.length; i++) if (lines[i].includes(needle)) return i + 1;
  return 1;
}
const ref = (file: string, src: string) => (a: string, b?: string) =>
  b ? `${file}:${lineIn(src, a)}-${lineIn(src, b, lineIn(src, a))}` : `${file}:${lineIn(src, a)}`;
const sql = ref('search.sql', SQL);
const es = ref('elastic.txt', ES);

const parseQ = (v: unknown): QKey => (v === 'nodiac' || v === 'chong' ? v : 'samsung');
const parseE = (v: unknown): Engine => (v === 'es' ? 'es' : 'pg');
const f2 = (x: number) => x.toFixed(2);

/* ---------------- build ---------------- */

function build(inputs: Record<string, unknown>) {
  const qk = parseQ(inputs.query);
  const en = parseE(inputs.engine);
  const Q = QUERIES[qk];
  const INDEX = buildIndex(DOCS);
  const terms = analyze(Q);

  const r = recorder<S>({
    docMark: {},
    docHl: [],
    panel: 'none',
    pipeline: [],
    hlTerms: [],
    qTokens: [],
    lists: [],
    inter: null,
    scores: [],
    scoreTitle: 'Điểm',
    scoreNote: '',
    plan: [],
    msg: { text: 'Bấm ▶ để bắt đầu.', tone: 'muted' },
    syncStep: 0,
  });
  const s = r.state;

  r.step({
    title: 'Bài toán: tìm sản phẩm theo từ khoá',
    note: (
      <>
        <p>
          Bảng <code>products</code> có 6 sản phẩm (thực tế: vài triệu). Người dùng gõ <code>"{Q}"</code> vào ô tìm kiếm. Họ mong: kết quả trả về
          trong vài chục ms, gõ không dấu vẫn ra, thứ tự từ không quan trọng, và <b>kết quả liên quan nhất lên đầu</b>.
        </p>
        <p>Engine đang chọn: <b>{en === 'pg' ? 'PostgreSQL (tsvector + GIN)' : 'Elasticsearch'}</b>.</p>
      </>
    ),
    code: sql('Cách 1'),
    log: log.app(`query: "${Q}"`),
  });

  /* LIKE */
  const lq = Q.toLowerCase();
  const likeHits = DOCS.filter((d) => d.name.toLowerCase().includes(lq)).map((d) => d.id);
  s.docMark = Object.fromEntries(DOCS.map((d) => [d.id, likeHits.includes(d.id) ? { text: '✓', tone: 'ok' as Tone } : { text: '✗', tone: 'muted' as Tone }]));
  s.docHl = likeHits;
  s.plan = ['Seq Scan on products', `  Filter: (name ~~* '%${Q}%')`, `  Rows Removed by Filter: ${DOCS.length - likeHits.length}`];
  s.panel = 'plan';
  s.msg = { text: `ILIKE quét ${DOCS.length}/${DOCS.length} hàng, khớp ${likeHits.length}.`, tone: likeHits.length ? 'kernel' : 'danger' };
  r.step({
    title: `Thử LIKE '%…%': quét mọi hàng, khớp ${likeHits.length}`,
    note: (
      <>
        <p>
          <code>ILIKE '%{Q}%'</code> có ký tự đại diện ở <b>đầu</b> chuỗi, nên B-tree (sắp theo chữ cái đầu) không giúp được gì: database đọc{' '}
          <b>mọi hàng</b> và so chuỗi từng hàng (bài <a href="#/lesson/indexing">Index</a>). 5 triệu sản phẩm là vài giây mỗi lần gõ phím.
        </p>
        <p>
          {qk === 'nodiac'
            ? 'Kết quả: 0 hàng. Người dùng gõ không dấu, dữ liệu có dấu, so chuỗi thẳng thì không bao giờ khớp.'
            : qk === 'chong'
              ? 'Kết quả: chỉ sản phẩm có đúng chuỗi "chống nước" liền nhau. Gõ "nước chống" hay "chong nuoc" là trượt.'
              : 'Kết quả đúng 2 hàng, nhưng chỉ vì người dùng gõ đúng dấu và đúng thứ tự từ. Và không có thứ hạng: hàng nào trước?'}
        </p>
      </>
    ),
    code: sql("ILIKE '%"),
    log: likeHits.length ? log.os(`Seq Scan: ${likeHits.length} hàng khớp`) : log.warn('Seq Scan: 0 hàng khớp'),
  });

  s.msg = { text: 'LIKE: chậm (quét hết), không hiểu dấu, không hiểu từ, không xếp hạng.', tone: 'danger' };
  r.step({
    title: 'Bốn vấn đề của LIKE',
    note: (
      <ul>
        <li>
          <b>Chậm</b>: luôn quét cả bảng. (Extension <code>pg_trgm</code> + GIN index giúp LIKE nhanh hơn, nhưng không giải quyết 3 ý dưới.)
        </li>
        <li>
          <b>Không hiểu ngôn ngữ</b>: "Điện" ≠ "dien", không biết đâu là ranh giới từ (<code>'%on%'</code> khớp cả "iPh<b>on</b>e").
        </li>
        <li>
          <b>Phụ thuộc thứ tự</b>: chuỗi phải liền nhau đúng như gõ.
        </li>
        <li>
          <b>Không xếp hạng</b>: không biết sản phẩm nào "liên quan hơn".
        </li>
      </ul>
    ),
    code: sql("ILIKE '%"),
    log: log.warn('cần full-text search'),
  });

  /* Analyzer */
  const d1 = DOCS[0];
  const low = d1.name.toLowerCase();
  const fo = fold(low);
  s.docMark = {};
  s.docHl = [1];
  s.panel = 'pipeline';
  s.pipeline = [
    { label: 'văn bản gốc', value: d1.name },
    { label: '1. lowercase', value: low },
    { label: '2. bỏ dấu (đ → d)', value: fo },
    { label: '3. tách từ (vị trí)', value: analyze(d1.name).map((t, i) => `${t}·${i + 1}`).join(' '), chips: true },
  ];
  s.msg = { text: 'Analyzer biến văn bản thành danh sách "term" đã chuẩn hoá.', tone: 'dns' };
  r.step({
    title: 'Analyzer: chuẩn hoá văn bản thành các term',
    note: (
      <>
        <p>
          Bước đầu của full-text search là <b>analyzer</b>: một dây chuyền biến văn bản thành các <b>term</b>. Ở đây: chuyển chữ thường, bỏ dấu
          tiếng Việt (gồm cả <code>đ → d</code>, vì Unicode không coi đ là "d có dấu"), tách theo khoảng trắng/dấu câu, bỏ stopword.
        </p>
        <p className="muted">
          Tiếng Việt có một khó khăn riêng: "điện thoại" là <i>một</i> từ gồm hai âm tiết. Tách theo khoảng trắng cho ra âm tiết (dien, thoai),
          không phải từ. Mô phỏng dùng âm tiết; hệ thống thật có thể dùng bộ tách từ tiếng Việt (word segmentation) hoặc phrase query dựa vào vị
          trí.
        </p>
      </>
    ),
    code: 'search_engine:@analyze',
    log: log.os(`analyze(d1) → [${analyze(d1.name).join(', ')}]`),
  });

  /* Inverted index */
  s.panel = 'index';
  s.docHl = [];
  s.msg = { text: `${INDEX.size} term, mỗi term trỏ tới danh sách sản phẩm chứa nó (posting list).`, tone: 'dns' };
  r.step({
    title: `Inverted index: ${INDEX.size} term → posting list`,
    note: (
      <>
        <p>
          Chạy analyzer cho mọi sản phẩm, rồi <b>lật ngược</b>: thay vì "sản phẩm → các từ", lưu "từ → các sản phẩm chứa nó". Mỗi danh sách gọi là{' '}
          <b>posting list</b>, sắp theo doc id tăng dần, thường kèm số lần xuất hiện (tf) và vị trí (để tìm cụm từ).
        </p>
        <p>
          Giống mục lục cuối sách: muốn tìm "samsung" thì tra mục lục, không đọc cả cuốn. Từ "cho" bị loại ở bước stopword; "ồn" và "ốp" thành "on",
          "op".
        </p>
      </>
    ),
    code: 'search_engine:@build',
    log: log.os(`index: ${INDEX.size} terms, ${DOCS.length} docs`),
  });

  /* Query analyze */
  s.panel = 'pipeline';
  s.pipeline = [
    { label: 'người dùng gõ', value: Q },
    { label: 'lowercase + bỏ dấu', value: fold(Q.toLowerCase()) },
    { label: 'term truy vấn', value: terms.join(' '), chips: true },
  ];
  s.qTokens = terms;
  s.hlTerms = terms;
  s.msg = { text: `Truy vấn đi qua CÙNG analyzer: [${terms.join(', ')}]`, tone: 'app' };
  r.step({
    title: `Phân tích truy vấn bằng cùng analyzer: [${terms.join(', ')}]`,
    note: (
      <>
        <p>
          Câu truy vấn phải đi qua <b>đúng analyzer đã dùng lúc index</b>.{' '}
          {qk === 'nodiac'
            ? 'Người dùng gõ không dấu "dien thoai iphone"; dữ liệu có dấu, nhưng cả hai đều được chuẩn hoá về "dien thoai iphone", nên khớp.'
            : `"${Q}" thành [${terms.join(', ')}]: gõ có dấu hay không dấu đều ra cùng các term.`}
        </p>
        <p className="muted">
          Lỗi kinh điển: index bằng analyzer bỏ dấu nhưng query bằng analyzer khác (hoặc đổi analyzer mà không reindex) → không ra kết quả nào.
        </p>
      </>
    ),
    code: 'search_engine:@q-analyze',
    log: log.app(`terms = [${terms.join(', ')}]`),
  });

  /* Postings */
  const lists = terms.map((t) => ({ term: t, ids: INDEX.get(t) ?? [] })).sort((a, b) => a.ids.length - b.ids.length);
  s.panel = 'index';
  s.lists = lists;
  s.msg = { text: `Tra ${terms.length} posting list, sắp từ ngắn tới dài.`, tone: 'dns' };
  r.step({
    title: 'Tra posting list của từng term',
    note: (
      <p>
        Mỗi term là một lần tra trực tiếp trong index (hash/cây theo term), không phụ thuộc số sản phẩm. Các list được sắp theo độ dài: term
        hiếm (list ngắn) đứng trước. {lists.map((l) => `${l.term}: ${l.ids.length} doc`).join(', ')}.
      </p>
    ),
    code: 'search_engine:@sort-lists',
    log: log.os(lists.map((l) => `${l.term}→[${l.ids.join(',')}]`).join(' ')),
  });

  /* Intersect */
  let inter = lists[0].ids;
  for (const l of lists.slice(1)) inter = inter.filter((x) => l.ids.includes(x));
  s.inter = inter;
  s.docHl = inter;
  s.docMark = Object.fromEntries(inter.map((id) => [id, { text: '✓', tone: 'ok' as Tone }]));
  s.msg = { text: `AND = giao các posting list → [${inter.join(', ')}]`, tone: 'ok' };
  r.step({
    title: `Giao các danh sách (AND): còn ${inter.length} sản phẩm`,
    note: (
      <>
        <p>
          Truy vấn AND = sản phẩm phải chứa mọi term = <b>giao</b> các posting list. Vì list đã sắp theo doc id, phép giao là đi hai con trỏ song
          song như merge, O(tổng độ dài). Bắt đầu từ list <b>ngắn nhất</b> ({lists[0].term}) nên kết quả trung gian nhỏ ngay từ đầu; engine thật
          còn dùng skip list để nhảy cóc trên list dài.
        </p>
        {qk === 'chong' && (
          <p>
            Lưu ý: "chống" có ở sản phẩm 1 và 3 (chống ồn), "nước" ở 1 và 5 (lọc nước). Giao lại chỉ còn 1. Nếu dùng OR, 3 và 5 cũng ra nhưng điểm
            thấp hơn.
          </p>
        )}
      </>
    ),
    code: 'search_engine:@intersect',
    log: log.ok(`∩ → [${inter.join(', ')}]`),
  });

  /* BM25 */
  const sc = inter
    .map((id) => {
      const d = DOCS.find((x) => x.id === id)!;
      const b = bm25(DOCS, terms, d);
      return { doc: id, dl: b.dl, parts: b.parts.map((p) => f2(p.part)).join(' + '), score: b.score };
    })
    .sort((a, b) => b.score - a.score);
  const idfs = terms.map((t) => {
    const n = INDEX.get(t)?.length ?? 0;
    return { t, n, idf: Math.log(1 + (DOCS.length - n + 0.5) / (n + 0.5)) };
  });
  const avgdl = DOCS.reduce((a, x) => a + analyze(x.name).length, 0) / DOCS.length;
  s.scores = sc;
  s.scoreTitle = 'BM25 (k1=1.2, b=0.75)';
  s.msg = { text: `idf: ${idfs.map((x) => `${x.t}=${f2(x.idf)}`).join(', ')} · avgdl=${f2(avgdl)}`, tone: 'kernel' };
  r.step({
    title: 'Chấm điểm BM25: từ hiếm đáng giá hơn, văn bản ngắn được ưu tiên',
    note: (
      <>
        <p>BM25 cộng điểm của từng term, mỗi phần gồm ba ý:</p>
        <ul>
          <li>
            <b>idf</b>: term càng hiếm càng có giá trị. "{idfs[0].t}" có ở {idfs[0].n}/6 sản phẩm, idf = {f2(idfs[0].idf)}
            {idfs.length > 1 ? `; "${idfs[idfs.length - 1].t}" có ở ${idfs[idfs.length - 1].n}/6, idf = ${f2(idfs[idfs.length - 1].idf)}` : ''}.
          </li>
          <li>
            <b>tf bão hoà</b>: xuất hiện 2 lần tốt hơn 1 lần, nhưng 20 lần không tốt gấp 20 (tham số k1 = 1.2). Chống spam từ khoá.
          </li>
          <li>
            <b>chuẩn hoá độ dài</b>: văn bản dài hơn trung bình (avgdl = {f2(avgdl)} term) bị trừ bớt (b = 0.75). Một từ khớp trong tiêu đề 5 từ
            đáng tin hơn trong mô tả 500 từ.
          </li>
        </ul>
        <p className="muted">Số được làm tròn 2 chữ số. Công thức idf theo Lucene/Elasticsearch: ln(1 + (N − n + 0.5) / (n + 0.5)).</p>
      </>
    ),
    code: 'search_engine:@bm25',
    log: log.os(sc.map((x) => `d${x.doc}=${f2(x.score)}`).join(' ')),
  });

  s.docMark = Object.fromEntries(sc.map((x, i) => [x.doc, { text: `#${i + 1}`, tone: i === 0 ? ('ok' as Tone) : ('app' as Tone) }]));
  s.msg = { text: `Kết quả: ${sc.map((x) => `#${x.doc} (${f2(x.score)})`).join(', ')}`, tone: 'ok' };
  r.step({
    title: `Xếp hạng: sản phẩm ${sc[0].doc} đứng đầu`,
    note: (
      <p>
        {sc.length > 1 ? (
          <>
            Cả {sc.length} sản phẩm đều chứa đủ term, mỗi term 1 lần. Khác biệt chỉ nằm ở <b>độ dài</b>: sản phẩm {sc[0].doc} có {sc[0].dl} term,
            sản phẩm {sc[1].doc} có {sc[1].dl} term, nên {sc[0].doc} được điểm cao hơn. Lấy top-k bằng heap, không cần sắp toàn bộ.
          </>
        ) : (
          <>Chỉ một sản phẩm khớp đủ mọi term. Toàn bộ quá trình đọc vài posting list ngắn, không quét sản phẩm nào khác.</>
        )}
      </p>
    ),
    code: 'search_engine:@rank',
    log: log.ok(`top: d${sc[0].doc}`),
  });

  if (en === 'pg') {
    s.panel = 'pipeline';
    s.pipeline = [
      { label: 'tsv của sp 1', value: "'chong':5 'dien':1 'galaxy':4 'nuoc':6 'samsung':3 'thoai':2" },
      { label: 'GIN: key', value: 'mỗi lexeme → danh sách ctid (posting list / posting tree)' },
      { label: 'tsquery', value: terms.map((t) => `'${t}'`).join(' & '), chips: false },
    ];
    s.msg = { text: 'tsvector = danh sách lexeme đã sắp + vị trí; GIN = inverted index trên cột đó.', tone: 'dns' };
    r.step({
      title: 'PostgreSQL: cột tsvector + GIN index',
      note: (
        <>
          <p>
            PostgreSQL có sẵn full-text search. <code>to_tsvector</code> chạy analyzer (gọi là text search configuration) và lưu kết quả dạng{' '}
            <code>tsvector</code>: các lexeme đã sắp kèm vị trí. Index <b>GIN</b> (Generalized Inverted Index) chính là inverted index: mỗi lexeme
            trỏ tới danh sách ctid của các hàng chứa nó.
          </p>
          <p>
            Không có cấu hình <code>vietnamese</code> có sẵn: dùng <code>'simple'</code> (chỉ lowercase, không stemming, không stopword) kết hợp
            extension <code>unaccent</code> để bỏ dấu. <code>unaccent()</code> là STABLE vì dictionary có thể đổi. Hàm bọc IMMUTABLE trong mẫu
            chỉ hợp lệ khi cam kết cố định dictionary/rules; đổi rules hoặc nâng cấp làm đổi kết quả thì phải tính lại cột STORED và dựng
            lại index. Có thể dùng trigger cập nhật tsvector để không phải đưa ra cam kết IMMUTABLE này.
          </p>
        </>
      ),
      code: sql('CREATE EXTENSION', 'USING gin'),
      log: log.os('CREATE INDEX … USING gin (tsv)'),
    });

    s.panel = 'plan';
    s.plan = [
      'Limit',
      '  -> Sort  (Sort Key: ts_rank(tsv, q) DESC)',
      `     -> Bitmap Heap Scan on products  (rows=${inter.length})`,
      '          Recheck Cond: (tsv @@ q)',
      `          -> Bitmap Index Scan on idx_products_tsv`,
      '               Index Cond: (tsv @@ q)',
    ];
    s.scores = [];
    s.scoreTitle = 'ts_rank (không có idf)';
    s.scoreNote =
      inter.length > 1
        ? `Sản phẩm ${inter.join(', ')}: mỗi term xuất hiện 1 lần → ts_rank (mặc định) gần như bằng nhau. BM25 phân biệt được nhờ độ dài và idf.`
        : `Sản phẩm ${inter[0]} là kết quả duy nhất. ts_rank chỉ nhìn tần suất term trong chính văn bản đó, không có idf toàn cục.`;
    s.msg = { text: 'GIN tìm ctid → đọc heap → ts_rank sắp xếp. ts_rank không phải BM25.', tone: 'kernel' };
    r.step({
      title: 'Kế hoạch thực thi: Bitmap Index Scan trên GIN, rồi ts_rank',
      note: (
        <>
          <p>
            <code>tsv @@ q</code> dùng GIN: lấy posting list của từng lexeme, giao lại thành bitmap các trang, rồi đọc heap (Bitmap Heap Scan,
            bài <a href="#/lesson/query-planner">Query planner</a>). Sau đó tính <code>ts_rank</code> cho từng hàng khớp và sắp xếp.
          </p>
          <p>
            Khác biệt quan trọng: <b>ts_rank không phải BM25</b>. Nó dựa vào tần suất và trọng số (A/B/C/D) của lexeme trong <i>từng</i> văn bản,
            không có idf toàn cục, và mặc định không chia theo độ dài (truyền tham số normalization để bật). Ở ví dụ này các sản phẩm khớp có điểm
            gần như bằng nhau. Muốn BM25 trong PostgreSQL thì dùng extension (vd ParadeDB <code>pg_search</code>) hoặc chuyển sang search engine.
          </p>
          <p className="muted">ts_rank phải tính trên mọi hàng khớp trước khi LIMIT: truy vấn khớp 1 triệu hàng sẽ chậm dù có GIN.</p>
        </>
      ),
      code: sql('SELECT id, name, ts_rank', 'ORDER BY rank'),
      log: log.os('Bitmap Index Scan on idx_products_tsv'),
    });

    s.panel = 'pgtx';
    s.syncStep = 1;
    s.scoreNote = '';
    s.scores = sc;
    s.scoreTitle = 'BM25 (k1=1.2, b=0.75)';
    s.msg = { text: 'Index nằm trong DB: cập nhật cùng transaction, không bao giờ lệch.', tone: 'ok' };
    r.step({
      title: 'Ưu điểm lớn: index cập nhật trong cùng transaction',
      note: (
        <>
          <p>
            Khi <code>UPDATE products SET name = …</code>, cột <code>tsv</code> (generated) và GIN index được cập nhật <b>trong cùng transaction</b>.
            Commit là tìm thấy ngay, rollback là như chưa có gì. Không cần pipeline đồng bộ, không có chuyện "DB một đằng, search một nẻo". JOIN,
            WHERE theo giá, quyền truy cập đều làm trong một câu SQL.
          </p>
          <p className="muted">
            Cái giá: GIN cập nhật đắt (một hàng có nhiều lexeme). PostgreSQL gom vào "pending list" (<code>fastupdate</code>, giới hạn bởi{' '}
            <code>gin_pending_list_limit</code>) rồi gộp sau; truy vấn phải đọc cả pending list.
          </p>
        </>
      ),
      code: sql('GENERATED ALWAYS'),
      log: log.ok('UPDATE + GIN trong cùng transaction'),
    });

    s.msg = { text: 'Postgres FTS: đủ cho vài triệu văn bản và nhu cầu cơ bản.', tone: 'dns' };
    r.step({
      title: 'Khi nào PostgreSQL FTS là đủ, khi nào cần search engine',
      note: (
        <>
          <p>
            <b>Đủ</b> khi: vài triệu văn bản, tìm theo từ khoá + lọc, xếp hạng đơn giản, không muốn vận hành thêm hệ thống. Rất nhiều sản phẩm chạy
            tốt với tsvector + GIN (và <code>pg_trgm</code> cho gõ sai chính tả).
          </p>
          <p>
            <b>Cần Elasticsearch/OpenSearch</b> khi: cần BM25 và tinh chỉnh độ liên quan (boost theo field, function score), facet/aggregation trên
            kết quả, autocomplete, sửa lỗi chính tả, đồng nghĩa, phân tích tiếng Việt tốt hơn, hoặc tải tìm kiếm lớn tới mức muốn tách khỏi DB
            chính. Đổi Inputs sang <b>Elasticsearch</b> để xem.
          </p>
        </>
      ),
      log: log.app('pg FTS vs search engine'),
    });
  } else {
    s.panel = 'shards';
    s.scores = [];
    s.scoreNote = 'Ở Elasticsearch, điểm BM25 được tính riêng tại từng shard (bước sau).';
    s.msg = { text: 'Index 2 shard: mỗi shard là một Lucene index độc lập, có inverted index riêng.', tone: 'dns' };
    r.step({
      title: 'Elasticsearch: index chia thành shard, mỗi shard có inverted index riêng',
      note: (
        <>
          <p>
            Index <code>products</code> có 2 primary shard. Mỗi document được định tuyến tới một shard theo <code>hash(_id) % số shard</code> (mô
            phỏng: sản phẩm lẻ → shard 0, chẵn → shard 1). Mỗi shard là một <b>Lucene index</b> hoàn chỉnh, gồm nhiều segment bất biến, mỗi segment
            có inverted index riêng. Shard có thể nằm trên node khác nhau và có replica.
          </p>
          <p>
            Analyzer <code>vi_fold</code> = tokenizer <code>standard</code> + <code>lowercase</code> + <code>asciifolding</code> (đổi cả đ → d), giống
            analyzer tự viết ở trên.
          </p>
        </>
      ),
      code: es('PUT /products', '"analyzer": "vi_fold"'),
      log: log.os('index products: 2 shards'),
    });

    const local = inter
      .map((id) => {
        const d = DOCS.find((x) => x.id === id)!;
        const shardDocs = DOCS.filter((x) => shardOf(x.id) === shardOf(id));
        const g = bm25(DOCS, terms, d);
        const l = bm25(shardDocs, terms, d);
        return { doc: id, dl: l.dl, parts: `shard ${shardOf(id)}`, score: l.score, alt: g.score };
      })
      .sort((a, b) => b.score - a.score);
    s.scores = local.map((x) => ({ ...x }));
    s.docMark = Object.fromEntries(local.map((x, i) => [x.doc, { text: `#${i + 1}`, tone: i === 0 ? ('ok' as Tone) : ('app' as Tone) }]));
    s.scoreTitle = 'Điểm tính tại từng shard';
    s.msg = { text: 'Query phase: gửi tới mọi shard → mỗi shard trả top-k (id, điểm) → gộp → fetch phase.', tone: 'net' };
    r.step({
      title: 'Scatter-gather: hỏi mọi shard, gộp top-k',
      note: (
        <>
          <p>
            Node nhận request (coordinating node) gửi truy vấn tới <b>một bản sao của mọi shard</b>. <b>Query phase</b>: mỗi shard chạy analyzer,
            giao posting list, chấm BM25 và trả về top-k <i>(doc id, điểm)</i>. Coordinating node gộp thành top-k toàn cục. <b>Fetch phase</b>: lấy{' '}
            <code>_source</code> của đúng k document đó.
          </p>
          <p className="muted">
            <code>match</code> mặc định dùng toán tử OR (khớp bất kỳ term nào, nhiều term hơn thì điểm cao hơn); mô phỏng đặt{' '}
            <code>"operator": "and"</code> cho giống ví dụ trên.
          </p>
        </>
      ),
      code: es('GET /products/_search', '"operator": "and"'),
      log: log.net('query phase → 2 shards; fetch phase → top-k'),
    });

    const flipped = local.length > 1 && sc[0].doc !== local[0].doc;
    s.msg = {
      text: flipped ? `Thứ hạng bị đảo: điểm theo shard khác điểm toàn cục!` : 'Điểm theo shard lệch so với toàn cục (idf tính cục bộ).',
      tone: 'kernel',
    };
    r.step({
      title: 'Bẫy: idf được tính riêng ở từng shard',
      note: (
        <>
          <p>
            Mỗi shard chỉ biết thống kê của chính nó (số document N, n chứa term, avgdl). Ví dụ: "dien" có ở 3/3 sản phẩm của shard 1 nhưng chỉ
            1/3 ở shard 0, nên idf ở hai shard rất khác nhau.{' '}
            {flipped
              ? `Kết quả: thứ hạng bị ĐẢO so với tính toàn cục (cột "toàn cục").`
              : 'Điểm lệch khỏi giá trị toàn cục (cột "toàn cục"), dù thứ hạng ở ví dụ này không đổi.'}
          </p>
          <p>
            Với dữ liệu lớn và phân bố đều, các shard có thống kê gần giống nhau nên sai lệch nhỏ. Dữ liệu ít hoặc lệch (dev/test, routing theo
            tenant) thì dễ thấy kết quả "kỳ lạ". Cách sửa: <code>search_type=dfs_query_then_fetch</code> (thêm một vòng gom thống kê, chậm hơn), hoặc
            dùng 1 shard khi dữ liệu nhỏ.
          </p>
        </>
      ),
      code: es('GET /products/_search'),
      log: log.warn(local.map((x) => `d${x.doc}: shard=${f2(x.score)} global=${f2(x.alt ?? 0)}`).join(' · ')),
    });

    s.panel = 'dual';
    s.syncStep = 1;
    s.msg = { text: 'Dual write: app ghi DB rồi ghi ES. Lỗi ở giữa → hai bên lệch nhau vĩnh viễn.', tone: 'danger' };
    r.step({
      title: 'Giữ ES đồng bộ với DB: dual write là cái bẫy',
      note: (
        <>
          <p>
            Database vẫn là <b>nguồn sự thật</b>; Elasticsearch chỉ là bản sao để tìm kiếm. Cách ngây thơ: trong code, sau khi{' '}
            <code>UPDATE products</code> thì gọi luôn API index của ES. Vấn đề:
          </p>
          <ul>
            <li>DB commit xong, gọi ES timeout hoặc pod bị kill → ES giữ tên cũ mãi mãi.</li>
            <li>Gọi ES trước rồi DB rollback → ES có dữ liệu không tồn tại.</li>
            <li>Hai request sửa cùng sản phẩm, thứ tự tới ES có thể ngược với thứ tự commit → bản cũ đè bản mới.</li>
          </ul>
        </>
      ),
      code: es('dual write'),
      log: log.warn('dual write: DB ✓, ES ✗ timeout → lệch'),
    });

    s.panel = 'cdc';
    s.syncStep = 2;
    s.msg = { text: 'CDC/outbox: đọc thay đổi đã commit theo đúng thứ tự, indexer retry tới khi thành công.', tone: 'ok' };
    r.step({
      title: 'Cách đúng: CDC hoặc transactional outbox',
      note: (
        <>
          <p>
            <b>CDC</b> (bài <a href="#/lesson/cdc">CDC</a>): Debezium đọc WAL (PostgreSQL) hoặc binlog (MySQL), phát mọi thay đổi <b>đã commit</b>{' '}
            vào Kafka theo đúng thứ tự từng khoá. Indexer đọc Kafka và ghi ES, lỗi thì retry; dùng <code>version</code> (vd LSN) với{' '}
            <code>version_type=external</code> để bản cũ không đè bản mới.
          </p>
          <p>
            <b>Outbox</b> (bài <a href="#/lesson/transactional-outbox">Transactional outbox</a>): ghi sự kiện vào bảng outbox trong cùng transaction
            với UPDATE, một relay đẩy sang ES. Cả hai cách đều là <b>eventual consistency</b>: ES chậm hơn DB vài trăm ms tới vài giây.
          </p>
          <p className="muted">
            Ngoài ra ES là <i>near real-time</i>: document mới chỉ tìm thấy sau lần <b>refresh</b> kế tiếp (mặc định mỗi 1 giây với index có người
            truy vấn). Màn hình "vừa sửa xong, tìm lại không thấy" cần đọc từ DB hoặc <code>refresh=wait_for</code>.
          </p>
        </>
      ),
      code: es('✓ CDC', '✓ outbox'),
      log: log.ok('Postgres WAL → Debezium → Kafka → indexer → ES'),
    });
  }

  s.panel = en === 'pg' ? 'plan' : 'cdc';
  s.msg = { text: 'Analyzer → inverted index → giao posting list → BM25. Thử đổi truy vấn và engine.', tone: 'ok' };
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Full-text search = <b>analyzer</b> chuẩn hoá văn bản (bỏ dấu, tách từ) + <b>inverted index</b> (term → posting list) + <b>giao</b> các
          list cho truy vấn + <b>chấm điểm</b> (BM25: idf, tf bão hoà, chuẩn hoá độ dài). PostgreSQL làm được ngay trong DB (GIN, ts_rank);
          Elasticsearch chia shard, có BM25 và nhiều tính năng hơn, nhưng phải đồng bộ bằng CDC/outbox.
        </p>
        <p>
          Thử đổi <b>truy vấn</b> (gõ không dấu, "chống nước") và <b>engine</b> trong Inputs.
        </p>
      </>
    ),
    log: log.ok('xong'),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function Chip({ text, tone, strong }: { text: string; tone: Tone; strong?: boolean }) {
  return (
    <span
      style={{
        display: 'inline-block',
        fontFamily: 'var(--mono)',
        fontSize: 12,
        padding: '1px 7px',
        margin: '2px 4px 2px 0',
        borderRadius: 6,
        border: `1.5px solid var(--c-${tone})`,
        background: strong ? `color-mix(in srgb, var(--c-${tone}) 22%, transparent)` : 'transparent',
        fontWeight: strong ? 700 : 400,
        whiteSpace: 'nowrap',
      }}
    >
      {text}
    </span>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const qk = parseQ(inputs.query);
  const en = parseE(inputs.engine);
  const INDEX = buildIndex(DOCS);

  const panelTitle: Record<Panel, string> = {
    none: '',
    pipeline: 'Analyzer',
    index: 'Inverted index (term → doc id)',
    shards: 'Elasticsearch: 2 shard',
    plan: 'EXPLAIN',
    dual: '',
    cdc: '',
    pgtx: '',
  };

  let panel: ReactNode = null;
  if (s.panel === 'pipeline')
    panel = (
      <div style={{ fontSize: 13.5, lineHeight: 1.35 }}>
        {s.pipeline.map((p, i) => (
          <div key={i} style={{ display: 'flex', gap: 10, alignItems: 'baseline', marginBottom: 7 }}>
            <span style={{ width: 130, flex: 'none', color: 'var(--muted)' }}>{p.label}</span>
            {p.chips ? (
              <span>
                {p.value.split(' ').map((t, j) => (
                  <Chip key={j} text={t} tone="dns" strong />
                ))}
              </span>
            ) : (
              <span style={{ fontFamily: 'var(--mono)', fontSize: 12.5 }}>{p.value}</span>
            )}
          </div>
        ))}
      </div>
    );
  else if (s.panel === 'index')
    panel = (
      <div style={{ lineHeight: 1.25 }}>
        {[...INDEX.entries()].map(([t, ids]) => {
          const hit = s.hlTerms.includes(t);
          return <Chip key={t} text={`${t}: ${ids.join(' ')}`} tone={hit ? 'dns' : 'muted'} strong={hit} />;
        })}
      </div>
    );
  else if (s.panel === 'shards')
    panel = (
      <div style={{ display: 'flex', gap: 12 }}>
        {[0, 1].map((sh) => {
          const docs = DOCS.filter((d) => shardOf(d.id) === sh);
          const idx = buildIndex(docs);
          return (
            <div key={sh} style={{ flex: 1, border: '1.5px dashed var(--line-2)', borderRadius: 8, padding: '4px 8px' }}>
              <div style={{ fontSize: 14 }}>
                shard {sh} · sp {docs.map((d) => d.id).join(', ')}
              </div>
              <div style={{ lineHeight: 1.2 }}>
                {[...idx.entries()]
                  .filter(([t]) => s.hlTerms.includes(t))
                  .map(([t, ids]) => (
                    <Chip key={t} text={`${t}: ${ids.join(' ')} (n=${ids.length}/3)`} tone="dns" strong />
                  ))}
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 2 }}>+ {idx.size - s.hlTerms.filter((t) => idx.has(t)).length} term khác</div>
            </div>
          );
        })}
      </div>
    );
  else if (s.panel === 'plan')
    panel = (
      <pre style={{ margin: 0, fontFamily: 'var(--mono)', fontSize: 12, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{s.plan.join('\n')}</pre>
    );

  const svgPanel = s.panel === 'dual' || s.panel === 'cdc' || s.panel === 'pgtx';

  return (
    <Stage label="Mô phỏng full-text search">
      <Label x={20} y={30} size={16} weight={700}>
        Tìm: "{QUERIES[qk]}"
      </Label>
      <Pill x={940 - ((en === 'pg' ? 'PostgreSQL · GIN' : 'Elasticsearch').length * 6.7 + 14)} y={14} text={en === 'pg' ? 'PostgreSQL · GIN' : 'Elasticsearch'} tone={en === 'pg' ? 'app' : 'net'} />

      <Html x={20} y={44} w={340} h={250}>
        <MiniTable
          title="products"
          tone="hw"
          head={['id', 'name', '']}
          rows={DOCS.map((d) => [
            d.id,
            d.name,
            s.docMark[d.id] ? (
              <b key="m" style={{ color: `var(--c-${s.docMark[d.id].tone})` }}>
                {s.docMark[d.id].text}
              </b>
            ) : (
              ''
            ),
          ])}
          highlight={s.docHl.map((id) => id - 1)}
        />
      </Html>

      {!svgPanel && s.panel !== 'none' && (
        <Html x={380} y={44} w={560} h={250}>
          <div className={`minitable tone-${s.panel === 'plan' ? 'kernel' : 'dns'}`} style={{ padding: '6px 12px', height: '100%', boxSizing: 'border-box' }}>
            <div style={{ fontSize: 15, marginBottom: 6 }}>{panelTitle[s.panel]}</div>
            {panel}
          </div>
        </Html>
      )}

      {s.panel === 'dual' && (
        <>
          <Box x={390} y={110} w={120} h={60} title="App" sub="1. UPDATE" tone="app" />
          <Box x={640} y={52} w={150} h={60} title="PostgreSQL" sub="commit ✓" tone="ok" />
          <Box x={640} y={196} w={150} h={60} title="Elasticsearch" sub="2. index: timeout ✗" tone="danger" active />
          <Wire from={[510, 130]} to={[640, 84]} arrow="end" tone="ok" label="ghi DB" />
          <Wire from={[510, 152]} to={[640, 222]} arrow="end" tone="danger" dashed label="ghi ES" />
          <Label x={810} y={88} size={13} tone="muted">
            tên mới
          </Label>
          <Label x={810} y={232} size={13} tone="danger">
            tên cũ
          </Label>
          <Label x={390} y={286} size={13} tone="muted">
            Không có transaction chung cho DB và ES.
          </Label>
        </>
      )}
      {s.panel === 'cdc' && (
        <>
          <Box x={384} y={56} w={100} h={56} title="App" sub="UPDATE" tone="app" />
          <Box x={524} y={56} w={120} h={56} title="Postgres" sub="WAL" tone="hw" />
          <Box x={684} y={56} w={110} h={56} title="Debezium" sub="CDC" tone="kernel" />
          <Box x={834} y={56} w={100} h={56} title="Kafka" sub="topic" tone="dns" />
          <Box x={834} y={176} w={100} h={56} title="Indexer" sub="retry" tone="net" />
          <Box x={664} y={176} w={130} h={56} title="Elasticsearch" sub="refresh 1s" tone="ok" />
          <Wire from={[484, 84]} to={[524, 84]} arrow="end" tone="app" />
          <Wire from={[644, 84]} to={[684, 84]} arrow="end" tone="hw" />
          <Wire from={[794, 84]} to={[834, 84]} arrow="end" tone="kernel" />
          <Wire from={[884, 112]} to={[884, 176]} arrow="end" tone="dns" />
          <Wire from={[834, 204]} to={[794, 204]} arrow="end" tone="net" />
          <Label x={384} y={150} size={13} tone="muted">
            Chỉ thay đổi đã commit,
          </Label>
          <Label x={384} y={170} size={13} tone="muted">
            đúng thứ tự theo khoá.
          </Label>
          <Label x={384} y={270} size={13} tone="muted">
            Hoặc: bảng outbox + relay (cùng transaction).
          </Label>
        </>
      )}
      {s.panel === 'pgtx' && (
        <>
          <Box x={384} y={50} w={550} h={236} title="PostgreSQL: một transaction" sub="BEGIN … COMMIT" tone="app" />
          <Box x={404} y={110} w={150} h={56} title="UPDATE name" tone="app" />
          <Box x={594} y={110} w={150} h={56} title="heap: hàng mới" tone="hw" />
          <Box x={594} y={200} w={150} h={56} title="tsv (generated)" tone="dns" />
          <Box x={774} y={200} w={140} h={56} title="GIN index" tone="ok" />
          <Wire from={[554, 138]} to={[594, 138]} arrow="end" tone="app" />
          <Wire from={[669, 166]} to={[669, 200]} arrow="end" tone="hw" />
          <Wire from={[744, 228]} to={[774, 228]} arrow="end" tone="dns" />
          <Label x={774} y={140} size={13} tone="muted">
            commit: thấy ngay
          </Label>
        </>
      )}

      {/* Query & posting lists */}
      <Html x={20} y={306} w={440} h={140}>
        <div className="minitable tone-app" style={{ padding: '6px 12px', height: '100%', boxSizing: 'border-box' }}>
          <div style={{ fontSize: 15, marginBottom: 4 }}>Truy vấn</div>
          {s.qTokens.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontSize: 14 }}>(chưa phân tích)</div>
          ) : (
            <>
              <div>
                {s.qTokens.map((t) => (
                  <Chip key={t} text={t} tone="app" strong />
                ))}
              </div>
              {s.lists.map((l) => (
                <div key={l.term} style={{ fontFamily: 'var(--mono)', fontSize: 12, lineHeight: '20px' }}>
                  <span style={{ display: 'inline-block', width: 70 }}>{l.term}</span>→ [{l.ids.join(', ')}]
                </div>
              ))}
              {s.inter && (
                <div style={{ fontFamily: 'var(--mono)', fontSize: 12.5, lineHeight: '20px', color: 'var(--c-ok)', fontWeight: 700 }}>
                  <span style={{ display: 'inline-block', width: 70 }}>∩ AND</span>→ [{s.inter.join(', ')}]
                </div>
              )}
            </>
          )}
        </div>
      </Html>

      {/* Scores */}
      <Html x={480} y={306} w={460} h={140}>
        <div className="minitable tone-kernel" style={{ padding: '6px 12px', height: '100%', boxSizing: 'border-box' }}>
          <div style={{ fontSize: 15, marginBottom: 4 }}>{s.scoreTitle}</div>
          {s.scores.length === 0 ? (
            <div style={{ color: s.scoreNote ? undefined : 'var(--muted)', fontSize: 14, lineHeight: 1.4 }}>{s.scoreNote || '(chưa chấm điểm)'}</div>
          ) : (
            <table style={{ width: '100%', fontFamily: 'var(--mono)', fontSize: 12, borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ color: 'var(--muted)', textAlign: 'left' }}>
                  <th>sp</th>
                  <th>dl</th>
                  <th>{s.scores[0].alt !== undefined ? 'ở đâu' : 'từng term'}</th>
                  <th style={{ textAlign: 'right' }}>điểm</th>
                  {s.scores[0].alt !== undefined && <th style={{ textAlign: 'right' }}>toàn cục</th>}
                </tr>
              </thead>
              <tbody>
                {s.scores.map((x, i) => (
                  <tr key={x.doc} style={{ fontWeight: i === 0 ? 700 : 400 }}>
                    <td>{x.doc}</td>
                    <td>{x.dl}</td>
                    <td>{x.parts}</td>
                    <td style={{ textAlign: 'right' }}>{x.score.toFixed(2)}</td>
                    {x.alt !== undefined && <td style={{ textAlign: 'right', color: 'var(--muted)' }}>{x.alt.toFixed(2)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Html>

      <Html x={20} y={458} w={920} h={64}>
        <div className={`minitable tone-${s.msg.tone}`} style={{ padding: '8px 14px', fontSize: 15.5 }}>
          {s.msg.text}
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao không dùng LIKE?</h2>
      <p>
        <code>WHERE name LIKE '%samsung%'</code> buộc database đọc mọi hàng (B-tree chỉ giúp khi biết phần <i>đầu</i> chuỗi). Ngoài chậm, LIKE không
        hiểu ngôn ngữ: không bỏ dấu, không biết ranh giới từ, phụ thuộc thứ tự, không xếp hạng. Ô tìm kiếm của một sản phẩm thật cần cả bốn thứ
        đó, và cần trả lời trong vài chục ms khi có hàng triệu văn bản.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          <b>Analyzer</b> (lúc index và lúc query, phải giống nhau): char filter (bỏ HTML…), tokenizer (tách từ), token filter (lowercase, bỏ dấu,
          stopword, stemming, synonym).
        </li>
        <li>
          <b>Inverted index</b>: term → posting list (doc id tăng dần, tf, vị trí). Lưu nén (delta encoding) nên rất gọn.
        </li>
        <li>
          <b>Truy vấn</b>: phân tích câu tìm kiếm thành term, lấy posting list, giao (AND) hoặc hợp (OR). Cụm từ chính xác ("điện thoại") dùng vị
          trí: hai term phải đứng liền nhau.
        </li>
        <li>
          <b>Chấm điểm</b>: BM25 (mặc định của Lucene/Elasticsearch/OpenSearch từ ES 5) rồi lấy top-k.
        </li>
      </ol>

      <h2>BM25 trong một dòng</h2>
      <p>
        <code>score = Σ idf(t) · tf·(k1+1) / (tf + k1·(1 − b + b·dl/avgdl))</code>, với <code>idf = ln(1 + (N − n + 0.5)/(n + 0.5))</code>. Từ hiếm
        quan trọng hơn (idf), lặp lại giúp ít dần (k1), văn bản dài bị phạt (b). Trước BM25, Lucene dùng TF-IDF cổ điển: tf không bão hoà nên dễ bị
        spam từ khoá.
      </p>

      <h2>Tiếng Việt</h2>
      <ul>
        <li>
          <b>Bỏ dấu</b>: <code>asciifolding</code> (ES) hoặc <code>unaccent</code> (PostgreSQL), nhớ cả <code>đ → d</code>. Bỏ dấu gây va chạm:
          "bàn", "bán", "bạn" đều thành "ban". Cách phổ biến: index hai field (có dấu và không dấu), truy vấn cả hai và <b>boost</b> field có dấu, để
          người gõ có dấu nhận kết quả chính xác hơn.
        </li>
        <li>
          <b>Tách từ</b>: tiếng Việt viết cách theo âm tiết, một từ có thể gồm 2–3 âm tiết ("điện thoại", "máy lọc nước"). Tokenizer mặc định tách
          theo âm tiết; dùng phrase query/shingle, hoặc plugin tách từ tiếng Việt cho kết quả tốt hơn.
        </li>
        <li>
          PostgreSQL không có sẵn text search configuration cho tiếng Việt: dùng <code>simple</code> + <code>unaccent</code>.
          Nếu bọc IMMUTABLE để tạo generated column/index, phải giữ dictionary cố định và tính lại dữ liệu khi rules thay đổi.
        </li>
      </ul>

      <h2>PostgreSQL FTS và Elasticsearch</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>PostgreSQL (tsvector + GIN)</th>
            <th>Elasticsearch / OpenSearch</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Xếp hạng</td>
            <td>ts_rank / ts_rank_cd, không có idf toàn cục</td>
            <td>BM25, boost theo field, function_score</td>
          </tr>
          <tr>
            <td>Nhất quán</td>
            <td>Cùng transaction với dữ liệu</td>
            <td>Eventual: đồng bộ qua CDC/outbox, refresh ~1s</td>
          </tr>
          <tr>
            <td>Mở rộng</td>
            <td>Theo DB (replica đọc)</td>
            <td>Shard + replica, scatter-gather</td>
          </tr>
          <tr>
            <td>Tính năng</td>
            <td>Cơ bản; pg_trgm cho gõ sai</td>
            <td>Facet/aggregation, autocomplete, fuzzy, synonym, highlight</td>
          </tr>
          <tr>
            <td>Vận hành</td>
            <td>Không thêm hệ thống</td>
            <td>Thêm cluster, pipeline đồng bộ, reindex</td>
          </tr>
        </tbody>
      </table>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>DB là nguồn sự thật, search index là dữ liệu dẫn xuất.</b> Luôn phải dựng lại được từ đầu: reindex vào index mới (
          <code>products_v2</code>), chạy CDC song song, rồi đổi <b>alias</b> <code>products</code> sang index mới một cách nguyên tử. Đổi analyzer
          hay mapping đều cần reindex.
        </li>
        <li>
          <b>Đồng bộ</b>: không dual write. Dùng CDC (Debezium) hoặc transactional outbox, indexer idempotent, dùng external version để chống ghi đè
          ngược thứ tự. Theo dõi độ trễ (lag) của pipeline như một SLO.
        </li>
        <li>
          <b>Shard</b>: số primary shard cố định lúc tạo index (đổi phải split/shrink hoặc reindex). Quá nhiều shard nhỏ tốn heap và làm chậm
          scatter-gather; một shard thường nên vài chục GB. Phân trang sâu (<code>from=10000</code>) tốn kém vì mỗi shard phải trả from+size kết quả;
          dùng <code>search_after</code>.
        </li>
        <li>
          <b>Độ liên quan là sản phẩm</b>: đo bằng dữ liệu (click-through, truy vấn không ra kết quả), dùng <code>explain</code> để hiểu điểm, và
          có bộ truy vấn kiểm thử trước khi đổi analyzer/boost.
        </li>
        <li>
          Gợi ý khi gõ (autocomplete) là bài toán khác: edge n-gram, completion suggester, hoặc trie (bài{' '}
          <a href="#/lesson/search-autocomplete">Search autocomplete</a>).
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Analyzer lúc index và lúc query khác nhau (hoặc đổi analyzer mà không reindex): tìm không ra gì.</li>
        <li>
          Dùng field <code>text</code> để lọc chính xác/sắp xếp: phải dùng <code>keyword</code> (không qua analyzer). Mapping động của ES đoán kiểu
          sai, nên khai báo mapping tường minh.
        </li>
        <li>Dual write từ app sang ES, rồi không hiểu vì sao kết quả tìm kiếm lệch với DB.</li>
        <li>Dùng ES làm nơi lưu dữ liệu duy nhất (không có nguồn để reindex).</li>
        <li>PostgreSQL: gọi <code>to_tsvector(name)</code> trong WHERE mà index lại tạo trên biểu thức khác (khác config, khác hàm) → không dùng được GIN.</li>
        <li>Kiểm thử trên vài document với nhiều shard rồi thấy thứ hạng "kỳ lạ" (idf theo shard).</li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>
          <b>Inverted index là gì, vì sao nhanh?</b> Bảng term → posting list đã sắp; truy vấn chỉ đọc list của vài term và giao chúng, không đụng
          tới văn bản không liên quan.
        </li>
        <li>
          <b>BM25 khác TF-IDF ở đâu?</b> tf bão hoà (k1) và chuẩn hoá độ dài văn bản (b).
        </li>
        <li>
          <b>Đồng bộ dữ liệu từ MySQL/PostgreSQL sang Elasticsearch thế nào?</b> CDC hoặc outbox, indexer idempotent, version để chống đảo thứ tự,
          reindex qua alias.
        </li>
        <li>
          <b>Khi nào chỉ cần PostgreSQL FTS?</b> Dữ liệu vừa phải, nhu cầu cơ bản, cần nhất quán với transaction, không muốn vận hành thêm cluster.
        </li>
        <li>
          <b>Vì sao vừa index xong lại không tìm thấy?</b> ES near real-time: phải chờ refresh (mặc định 1s), hoặc pipeline CDC đang trễ.
        </li>
      </ol>

      <h2>Lệnh thực tế</h2>
      <pre>
        <code>{`-- PostgreSQL
SELECT to_tsvector('simple', f_unaccent('Điện thoại Samsung'));
-- 'dien':1 'samsung':3 'thoai':2
SELECT plainto_tsquery('simple', f_unaccent('điện thoại samsung'));
EXPLAIN ANALYZE SELECT id FROM products
WHERE tsv @@ plainto_tsquery('simple', f_unaccent('điện thoại samsung'));
-- Bitmap Index Scan on idx_products_tsv ...

# Elasticsearch: xem analyzer cắt gì
POST /products/_analyze
{ "analyzer": "vi_fold", "text": "Điện thoại chống nước" }

# Vì sao điểm như vậy?
GET /products/_search
{ "explain": true, "query": { "match": { "name": "điện thoại samsung" } } }

GET _cat/shards/products?v          # shard nằm ở node nào
GET _cat/indices/products?v         # số document, dung lượng
POST /_aliases                       # đổi alias sang index mới sau reindex
{ "actions": [ { "remove": { "index": "products_v1", "alias": "products" } },
               { "add":    { "index": "products_v2", "alias": "products" } } ] }`}</code>
      </pre>
      <p className="muted">
        Đơn giản hoá trong mô phỏng: 6 sản phẩm, mọi tf = 1, không lưu vị trí khi giao, shard theo id lẻ/chẵn thay cho hash, điểm làm tròn; ts_rank
        được mô tả định tính.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'full-text-search',
  section: 'db',
  order: 519,
  level: 'Middle',
  title: 'Full-text search: inverted index & Elasticsearch',
  short: 'Full-text search',
  summary: 'Tách từ, chỉ mục ngược, chấm điểm BM25 và đồng bộ dữ liệu từ database sang Elasticsearch.',
  code: [
    { name: 'search.sql', lang: 'sql', source: SQL, caption: 'LIKE và full-text search trong PostgreSQL' },
    { name: 'search_engine', lang: 'go', source: '', variants: ENGINE, caption: 'Analyzer, inverted index, BM25 tự viết (đơn giản hoá)' },
    { name: 'elastic.txt', lang: 'text', source: ES, caption: 'Elasticsearch: mapping, truy vấn, đồng bộ' },
  ],
  inputs: [
    {
      key: 'query',
      label: 'Truy vấn',
      type: 'select',
      options: [
        { value: 'samsung', label: '"điện thoại samsung"' },
        { value: 'nodiac', label: '"dien thoai iphone" (gõ không dấu)' },
        { value: 'chong', label: '"chống nước"' },
      ],
    },
    {
      key: 'engine',
      label: 'Engine',
      type: 'select',
      options: [
        { value: 'pg', label: 'PostgreSQL: tsvector + GIN' },
        { value: 'es', label: 'Elasticsearch: shard + BM25' },
      ],
    },
  ],
  defaults: { query: 'samsung', engine: 'pg' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'hw', label: 'Dữ liệu gốc' },
    { tone: 'dns', label: 'Analyzer / inverted index' },
    { tone: 'app', label: 'Truy vấn' },
    { tone: 'kernel', label: 'Kế hoạch / điểm' },
    { tone: 'ok', label: 'Khớp / đồng bộ đúng' },
    { tone: 'danger', label: 'Vấn đề' },
  ],
};

export default lesson;
