import type { ReactNode } from 'react';
import type { CodeFile, Lesson, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Html, Label, MiniTable, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Preset = 'noindex' | 'prefix' | 'both' | 'skip' | 'covering' | 'lowsel';

interface Row {
  rid: string;
  id: number;
  name: string;
  city: string;
  age: number;
}

/** Heap: hàng nằm theo thứ tự chèn, không theo cột nào. */
const HEAP: Row[] = [
  { rid: 'r1', id: 1, name: 'An', city: 'HN', age: 31 },
  { rid: 'r2', id: 2, name: 'Bình', city: 'SG', age: 25 },
  { rid: 'r3', id: 3, name: 'Chi', city: 'HN', age: 22 },
  { rid: 'r4', id: 4, name: 'Dũng', city: 'DN', age: 30 },
  { rid: 'r5', id: 5, name: 'Em', city: 'HN', age: 27 },
  { rid: 'r6', id: 6, name: 'Giang', city: 'SG', age: 30 },
];
const NEW_ROW: Row = { rid: 'r7', id: 7, name: 'Hà', city: 'HN', age: 26 };

interface Entry {
  city: string;
  age: number;
  rid: string;
}
const indexOf = (rows: Row[]): Entry[] =>
  rows
    .map((r) => ({ city: r.city, age: r.age, rid: r.rid }))
    .sort((a, b) => a.city.localeCompare(b.city) || a.age - b.age);

const INDEX = indexOf(HEAP);

interface QueryDef {
  /** Danh sách cột của SELECT */
  sel: string;
  where: string;
  line: number;
  useIndex: boolean;
  /** Index chứa đủ cột cần trả về → Index Only Scan, không đọc heap */
  covering?: boolean;
  /** Index dùng được nhưng planner chọn Seq Scan vì khớp quá nhiều hàng */
  costly?: boolean;
  pred: (r: { name?: string; city: string; age: number }) => boolean;
  /** Khoá tìm nhị phân (chỉ khi dùng index) */
  key?: (string | number)[];
  plan: string[];
}

const Q: Record<Preset, QueryDef> = {
  noindex: {
    sel: '*',
    where: "name = 'Chi'",
    line: 4,
    useIndex: false,
    pred: (r) => r.name === 'Chi',
    plan: ['Seq Scan on users', "  Filter: (name = 'Chi')"],
  },
  prefix: {
    sel: '*',
    where: "city = 'HN'",
    line: 5,
    useIndex: true,
    pred: (r) => r.city === 'HN',
    key: ['HN'],
    plan: ['Index Scan using idx_city_age on users', "  Index Cond: (city = 'HN')"],
  },
  both: {
    sel: '*',
    where: "city = 'HN' AND age >= 25",
    line: 6,
    useIndex: true,
    pred: (r) => r.city === 'HN' && r.age >= 25,
    key: ['HN', 25],
    plan: ['Index Scan using idx_city_age on users', "  Index Cond: ((city = 'HN') AND (age >= 25))"],
  },
  skip: {
    sel: '*',
    where: 'age = 30',
    line: 7,
    useIndex: false,
    pred: (r) => r.age === 30,
    plan: ['Seq Scan on users', '  Filter: (age = 30)'],
  },
  covering: {
    sel: 'city, age',
    where: "city = 'HN'",
    line: 8,
    useIndex: true,
    covering: true,
    pred: (r) => r.city === 'HN',
    key: ['HN'],
    plan: ['Index Only Scan using idx_city_age on users', "  Index Cond: (city = 'HN')"],
  },
  lowsel: {
    sel: '*',
    where: "city >= 'HN'",
    line: 9,
    useIndex: false,
    costly: true,
    pred: (r) => r.city >= 'HN',
    plan: ['Seq Scan on users', "  Filter: (city >= 'HN')"],
  },
};

/** Mô tả cột liên quan của một hàng heap khi nó không khớp (dùng trong ghi chú Seq Scan). */
const describe = (p: Preset, r: Row) => (p === 'noindex' ? `name = '${r.name}'` : p === 'skip' ? `age = ${r.age}` : `city = '${r.city}'`);

interface S {
  rows: Row[];
  heapMark: Record<string, string>;
  heapHl: string[];
  idxMark: Record<number, string>;
  idxHl: number[];
  lo: number | null;
  hi: number | null;
  heapReads: number;
  idxReads: number;
  found: string[];
  msg: string;
  msgTone: 'ok' | 'muted' | 'kernel' | 'danger';
  showPlan: boolean;
  analyzed: boolean;
  pointer: string | null;
  scale: boolean;
}

const SQL = `CREATE INDEX idx_city_age ON users (city, age);

-- Chọn 1 trong 6 câu (tab Thử nghiệm)
SELECT * FROM users WHERE name = 'Chi';               -- A
SELECT * FROM users WHERE city = 'HN';                -- B
SELECT * FROM users WHERE city = 'HN' AND age >= 25;  -- C
SELECT * FROM users WHERE age = 30;                   -- D
SELECT city, age FROM users WHERE city = 'HN';        -- E
SELECT * FROM users WHERE city >= 'HN';               -- F

EXPLAIN (ANALYZE, BUFFERS) SELECT ...;  -- kế hoạch + số trang đọc

INSERT INTO users VALUES (7, 'Hà', 'HN', 26);  -- ghi heap + index
`;

const EXECUTOR: CodeFile['variants'] = {
  go: {
    file: 'executor.go',
    source: `// executor.go: Seq Scan và Index Scan (đơn giản hoá)
func seqScan(heap []Row, pred func(Row) bool, emit func(any)) {
	for _, row := range heap { // đọc MỌI hàng «scan»
		if pred(row) { «scan»
			emit(row) «emit»
		}
	}
}

func indexScan(index []Entry, heap map[RowID]Row, key Key, pred func(Key) bool, emit func(any)) {
	lo, hi := 0, len(index) // tìm nhị phân mục đầu tiên >= key «bsearch»
	for lo < hi { «bsearch»
		mid := (lo + hi) / 2 «bsearch»
		if index[mid].Key.Less(key) { «go-right»
			lo = mid + 1 «go-right»
		} else { «go-left»
			hi = mid «go-left»
		}
	}
	for _, e := range index[lo:] { // quét tiếp theo thứ tự đã sắp «range»
		if !pred(e.Key) { // hết vùng khớp → dừng sớm «stop»
			break «stop»
		}
		if coversQuery { «covering»
			emit(e.Key) // Index Only Scan: khỏi về heap «covering»
		} else { «heap»
			emit(heap[e.RowID]) // theo con trỏ về heap «heap»
		}
	}
}
`,
  },
  node: {
    file: 'executor.ts',
    source: `// executor.ts: Seq Scan và Index Scan (đơn giản hoá)
function* seqScan(heap: Row[], pred: (r: Row) => boolean) {
  for (const row of heap) // đọc MỌI hàng «scan»
    if (pred(row)) «scan»
      yield row; «emit»
}

function* indexScan(index: Entry[], heap: Map<RowId, Row>, key: Key, pred: (k: Key) => boolean) {
  let lo = 0, hi = index.length; // tìm nhị phân mục đầu tiên >= key «bsearch»
  while (lo < hi) { «bsearch»
    const mid = (lo + hi) >> 1; «bsearch»
    if (less(index[mid].key, key)) lo = mid + 1; «go-right»
    else hi = mid; «go-left»
  }
  for (const e of index.slice(lo)) { // quét tiếp theo thứ tự đã sắp «range»
    if (!pred(e.key)) break; // hết vùng khớp → dừng sớm «stop»
    if (coversQuery) yield e.key; // Index Only Scan: khỏi về heap «covering»
    else yield heap.get(e.rowId)!; // theo con trỏ về heap «heap»
  }
}
`,
  },
  java: {
    file: 'Executor.java',
    source: `// Executor.java: Seq Scan và Index Scan (đơn giản hoá)
void seqScan(List<Row> heap, Predicate<Row> pred, Consumer<Object> emit) {
  for (Row row : heap) // đọc MỌI hàng «scan»
    if (pred.test(row)) «scan»
      emit.accept(row); «emit»
}

void indexScan(List<Entry> index, Map<RowId, Row> heap, Key key, Predicate<Key> pred, Consumer<Object> emit) {
  int lo = 0, hi = index.size(); // tìm nhị phân mục đầu tiên >= key «bsearch»
  while (lo < hi) { «bsearch»
    int mid = (lo + hi) >>> 1; «bsearch»
    if (index.get(mid).key().compareTo(key) < 0) lo = mid + 1; «go-right»
    else hi = mid; «go-left»
  }
  for (Entry e : index.subList(lo, index.size())) { // quét tiếp theo thứ tự đã sắp «range»
    if (!pred.test(e.key())) break; // hết vùng khớp → dừng sớm «stop»
    if (coversQuery) emit.accept(e.key()); // Index Only Scan: khỏi về heap «covering»
    else emit.accept(heap.get(e.rowId())); // theo con trỏ về heap «heap»
  }
}
`,
  },
  csharp: {
    file: 'Executor.cs',
    source: `// Executor.cs: Seq Scan và Index Scan (đơn giản hoá)
IEnumerable<Row> SeqScan(List<Row> heap, Func<Row, bool> pred) {
    foreach (var row in heap) // đọc MỌI hàng «scan»
        if (pred(row)) «scan»
            yield return row; «emit»
}

IEnumerable<object> IndexScan(List<Entry> index, Dictionary<RowId, Row> heap, Key key, Func<Key, bool> pred) {
    int lo = 0, hi = index.Count; // tìm nhị phân mục đầu tiên >= key «bsearch»
    while (lo < hi) { «bsearch»
        int mid = (lo + hi) / 2; «bsearch»
        if (index[mid].Key.CompareTo(key) < 0) lo = mid + 1; «go-right»
        else hi = mid; «go-left»
    }
    foreach (var e in index.Skip(lo)) { // quét tiếp theo thứ tự đã sắp «range»
        if (!pred(e.Key)) yield break; // hết vùng khớp → dừng sớm «stop»
        if (coversQuery) yield return e.Key; // Index Only Scan: khỏi về heap «covering»
        else yield return heap[e.RowId]; // theo con trỏ về heap «heap»
    }
}
`,
  },
  rust: {
    file: 'executor.rs',
    source: `// executor.rs: Seq Scan và Index Scan (đơn giản hoá)
fn seq_scan(heap: &[Row], pred: impl Fn(&Row) -> bool, mut emit: impl FnMut(Out)) {
    for row in heap { // đọc MỌI hàng «scan»
        if pred(row) { «scan»
            emit(Out::Row(row.clone())); «emit»
        }
    }
}

fn index_scan(index: &[Entry], heap: &HashMap<RowId, Row>, key: &Key,
              pred: impl Fn(&Key) -> bool, mut emit: impl FnMut(Out)) {
    let (mut lo, mut hi) = (0, index.len()); // tìm nhị phân mục đầu tiên >= key «bsearch»
    while lo < hi { «bsearch»
        let mid = (lo + hi) / 2; «bsearch»
        if index[mid].key < *key { lo = mid + 1 } «go-right»
        else { hi = mid } «go-left»
    }
    for e in &index[lo..] { // quét tiếp theo thứ tự đã sắp «range»
        if !pred(&e.key) { break; } // hết vùng khớp → dừng sớm «stop»
        if COVERS_QUERY { emit(Out::Key(e.key.clone())) } // Index Only Scan: khỏi về heap «covering»
        else { emit(Out::Row(heap[&e.row_id].clone())) } // theo con trỏ về heap «heap»
    }
}
`,
  },
};

const parsePreset = (inputs: Record<string, unknown>): Preset => {
  const p = String(inputs.query ?? 'prefix');
  return p === 'noindex' || p === 'both' || p === 'skip' || p === 'covering' || p === 'lowsel' ? p : 'prefix';
};

/** So sánh mục index với khoá (chỉ so các cột có trong khoá). <0 nếu mục nhỏ hơn khoá. */
function cmpKey(e: Entry, key: (string | number)[]) {
  const c = e.city.localeCompare(String(key[0]));
  if (c !== 0 || key.length < 2) return c;
  return e.age - Number(key[1]);
}
const fmtKey = (key: (string | number)[]) => `(${key.map((k) => (typeof k === 'string' ? `'${k}'` : k)).join(', ')})`;
const fmtEntry = (e: Entry) => `('${e.city}', ${e.age})`;

function build(inputs: Record<string, unknown>) {
  const preset = parsePreset(inputs);
  const q = Q[preset];
  const r = recorder<S>({
    rows: HEAP.map((x) => ({ ...x })),
    heapMark: {},
    heapHl: [],
    idxMark: {},
    idxHl: [],
    lo: null,
    hi: null,
    heapReads: 0,
    idxReads: 0,
    found: [],
    msg: '',
    msgTone: 'muted',
    showPlan: false,
    analyzed: false,
    pointer: null,
    scale: false,
  });
  const s = r.state;

  r.step({
    title: 'Bảng users nằm trên đĩa theo thứ tự chèn',
    note: (
      <>
        <p>
          Hàng của bảng được lưu trong <b>heap</b>: hàng nào chèn trước nằm trước. Mỗi hàng có một địa chỉ vật lý (ở đây gọi là{' '}
          <code>rowid</code> r1…r6; PostgreSQL gọi là <code>ctid</code>, dạng (trang, vị trí)). Heap không sắp theo cột nào cả, nên muốn tìm{' '}
          <code>city = 'HN'</code> thì không biết bắt đầu từ đâu.
        </p>
        <p>
          Câu truy vấn: <code>
            SELECT {q.sel} FROM users WHERE {q.where}
          </code>
          .
        </p>
      </>
    ),
    code: `query.sql:${q.line}`,
    log: log.app(`WHERE ${q.where}`),
  });

  r.step({
    title: 'Index idx_city_age: bản sao đã sắp xếp + con trỏ',
    note: (
      <>
        <p>
          Index trên <code>(city, age)</code> là một cấu trúc <b>riêng</b>: mỗi mục chứa giá trị khoá và con trỏ về hàng trong heap. Các mục
          được sắp theo <b>city trước</b>, cùng city thì theo <b>age</b>. Giống danh bạ điện thoại sắp theo họ, cùng họ thì theo tên.
        </p>
        <p className="muted">
          Index thật là một cây B-tree (bài <a href="#/lesson/btree">B-tree</a>) để tìm kiếm và chèn đều nhanh. Ở đây vẽ phẳng các lá của
          cây cho dễ nhìn.
        </p>
      </>
    ),
    code: 'query.sql:1',
    log: log.os('idx_city_age: 6 mục, sắp theo (city, age)'),
  });

  // Planner
  const planNote: Record<Preset, ReactNode> = {
    noindex: (
      <p>
        Planner tìm index có cột <code>name</code> ở đầu. Không có. Index <code>(city, age)</code> sắp theo city, hoàn toàn vô dụng khi tìm
        theo tên. Chỉ còn cách <b>Seq Scan</b>: đọc từng hàng trong heap và kiểm tra.
      </p>
    ),
    prefix: (
      <p>
        <code>city</code> là cột <b>đầu tiên</b> của index, nên mọi mục có city = 'HN' nằm <b>liền nhau</b> trong index. Planner chọn{' '}
        <b>Index Scan</b>: tìm nhị phân tới mục 'HN' đầu tiên, rồi đọc tiếp cho tới khi hết 'HN'. Đây là quy tắc <b>tiền tố trái nhất</b>{' '}
        (leftmost prefix): index (a, b) dùng được cho điều kiện trên a.
      </p>
    ),
    both: (
      <p>
        Điều kiện có cả <code>city</code> (cột 1, so bằng) và <code>age</code> (cột 2, so khoảng). Trong vùng city = 'HN', các mục đã sắp
        theo age, nên có thể nhảy thẳng tới ('HN', 25) và đọc tiếp. Index (a, b) dùng được trọn vẹn cho <code>a = ? AND b &gt;= ?</code>.
      </p>
    ),
    skip: (
      <p>
        Có index chứa <code>age</code>, nhưng age là cột <b>thứ hai</b>. Các mục age = 30 nằm rải rác: ('DN', 30) ở đầu, ('SG', 30) ở cuối,
        vì index sắp theo city trước. Giống tìm mọi người tên "Lan" trong danh bạ sắp theo họ: phải lật hết. Vi phạm quy tắc tiền tố trái
        nhất nên planner chọn <b>Seq Scan</b>.{' '}
        <span className="muted">
          (Mô phỏng theo hành vi kinh điển. PostgreSQL 18 và MySQL 8.0.13+ có <i>skip scan</i>: nếu city chỉ có vài giá trị, planner có thể
          nhảy lần lượt tới ('DN', 30), ('HN', 30), ('SG', 30). Với city nhiều giá trị thì vẫn cần index riêng trên age.)
        </span>
      </p>
    ),
    covering: (
      <p>
        Giống câu B, nhưng chỉ <code>SELECT city, age</code>: cả hai cột đều nằm sẵn trong index. Planner chọn <b>Index Only Scan</b>: tìm
        trong index và trả kết quả luôn, <b>không theo con trỏ về heap</b>. Đây là <i>covering index</i>, kỹ thuật tối ưu rất hiệu quả cho
        các truy vấn nóng.
      </p>
    ),
    lowsel: (
      <p>
        <code>city &gt;= 'HN'</code> dùng được index (city là cột đầu, các mục khớp nằm liền nhau). Nhưng planner ước lượng từ thống kê rằng
        điều kiện khớp khoảng <b>5/6 bảng</b>. Đi qua index rồi nhảy sang heap cho từng hàng (đọc ngẫu nhiên) còn đắt hơn đọc tuần tự cả
        bảng một lượt. Planner <b>cố ý bỏ qua index</b> và chọn Seq Scan. Index chỉ có lợi khi điều kiện đủ <i>chọn lọc</i>.
      </p>
    ),
  };
  r.step(
    {
      title: `Planner: ${
        q.covering
          ? 'dùng Index Only Scan'
          : q.useIndex
            ? 'dùng Index Scan'
            : q.costly
              ? 'index dùng được nhưng không đáng → Seq Scan'
              : 'không dùng được index → Seq Scan'
      }`,
      note: planNote[preset],
      code: `query.sql:11`,
      log: q.covering
        ? log.ok('plan: Index Only Scan idx_city_age')
        : q.useIndex
          ? log.ok(`plan: Index Scan idx_city_age`)
          : q.costly
            ? log.os('plan: Seq Scan users (ước lượng khớp ~83% bảng)')
            : log.warn('plan: Seq Scan users'),
    },
    () => {
      s.showPlan = true;
      if (preset === 'lowsel') {
        s.idxHl = INDEX.map((e, i) => (q.pred(e) ? i : -1)).filter((i) => i >= 0);
        s.idxMark = Object.fromEntries(s.idxHl.map((i) => [i, 'khớp']));
        s.msg = `city >= 'HN' khớp ${s.idxHl.length}/6 mục: đi qua index rồi nhảy sang heap còn đắt hơn đọc tuần tự.`;
        s.msgTone = 'kernel';
      } else if (preset === 'skip') {
        s.idxHl = INDEX.map((e, i) => (e.age === 30 ? i : -1)).filter((i) => i >= 0);
        s.idxMark = Object.fromEntries(s.idxHl.map((i) => [i, 'age=30']));
        s.msg = 'age = 30 nằm ở mục 0 và mục 5: không liền nhau, không tìm nhị phân được.';
        s.msgTone = 'danger';
      } else {
        s.msg = q.useIndex ? `Khoá tìm kiếm: ${fmtKey(q.key!)}` : 'Không có index bắt đầu bằng name.';
        s.msgTone = q.useIndex ? 'kernel' : 'danger';
      }
    },
  );

  if (!q.useIndex) {
    HEAP.forEach((row, i) => {
      const ok = q.pred(row);
      r.step(
        {
          title: `Seq Scan: hàng ${row.rid} (${row.name}, ${row.city}, ${row.age}) ${ok ? '✓ khớp' : '✗'}`,
          note:
            i === 0 ? (
              <p>
                Đọc hàng đầu tiên của heap và thử điều kiện <code>{q.where}</code>. {ok ? 'Khớp!' : 'Không khớp, bỏ qua.'} Database không biết
                các hàng khác ra sao, nên phải đọc tiếp.
              </p>
            ) : ok && q.costly ? (
              <p>
                {row.rid} khớp. Ở câu này hầu hết các hàng đều khớp, nên đọc tuần tự từng trang chính là việc cần làm; index không bớt được
                bao nhiêu.
              </p>
            ) : ok ? (
              <p>
                {row.rid} khớp. Nhưng dù đã tìm thấy, Seq Scan <b>vẫn phải đọc hết</b> bảng: không có gì đảm bảo các hàng phía sau không khớp.
              </p>
            ) : i === HEAP.length - 1 ? (
              <p>Hàng cuối cùng. Seq Scan luôn đọc đủ 6/6 hàng, bất kể kết quả có mấy hàng.</p>
            ) : (
              <p>
                {row.rid}: {describe(preset, row)}, không khớp. Tốn một lần đọc mà không được gì.
              </p>
            ),
          code: ok ? 'executor:@scan,@emit' : 'executor:@scan',
          log: ok ? log.ok(`${row.rid} khớp`) : undefined,
        },
        () => {
          s.idxHl = [];
          s.idxMark = {};
          s.heapReads++;
          s.heapMark[row.rid] = ok ? '✓' : '✗';
          s.heapHl = [row.rid];
          if (ok) s.found.push(row.rid);
          s.msg = `đọc ${row.rid}: ${q.where} → ${ok ? 'đúng' : 'sai'}`;
          s.msgTone = ok ? 'ok' : 'muted';
        },
      );
    });
  } else {
    const key = q.key!;
    let lo = 0;
    let hi = INDEX.length;
    let first = true;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      const e = INDEX[mid];
      const less = cmpKey(e, key) < 0;
      const curLo = lo;
      const curHi = hi;
      const nlo = less ? mid + 1 : lo;
      const nhi = less ? hi : mid;
      r.step(
        {
          title: `Tìm nhị phân: mục ${mid} ${fmtEntry(e)} ${less ? '<' : '≥'} ${fmtKey(key)} → ${less ? `lo = ${mid + 1}` : `hi = ${mid}`}`,
          note: first ? (
            <p>
              Index đã sắp xếp nên không cần đọc từ đầu. Xét mục <b>giữa</b> vùng [{curLo}, {curHi}): mục {mid} là {fmtEntry(e)}.{' '}
              {less
                ? `Nhỏ hơn khoá, nên mọi mục bên trái cũng nhỏ hơn: bỏ nửa trái.`
                : `Lớn hơn hoặc bằng khoá, nên mục khớp đầu tiên nằm ở đây hoặc bên trái: bỏ nửa phải.`}{' '}
              Mỗi bước loại một nửa.
            </p>
          ) : (
            <p>
              Vùng còn [{curLo}, {curHi}). Mục giữa là {mid}: {fmtEntry(e)} {less ? 'nhỏ hơn' : 'không nhỏ hơn'} {fmtKey(key)}, nên{' '}
              {less ? `lo = ${mid + 1}` : `hi = ${mid}`}.{nlo >= nhi ? ` lo = hi = ${nlo}: tìm xong, mục ${nlo} là điểm bắt đầu.` : ''}
            </p>
          ),
          code: less ? 'executor:@bsearch,@go-right' : 'executor:@bsearch,@go-left',
          log: log.os(`bsearch mid=${mid} ${fmtEntry(e)} → [${nlo}, ${nhi})`),
        },
        () => {
          s.idxReads++;
          s.lo = nlo;
          s.hi = nhi;
          s.idxMark = { [mid]: 'mid' };
          s.idxHl = [mid];
          s.msg = `mid = ${mid}: ${fmtEntry(e)} ${less ? '<' : '≥'} ${fmtKey(key)}  → vùng còn [${nlo}, ${nhi})`;
          s.msgTone = 'kernel';
        },
      );
      lo = nlo;
      hi = nhi;
      first = false;
    }
    // Quét khoảng
    let k = lo;
    let firstScan = true;
    while (k <= INDEX.length) {
      const e = INDEX[k];
      const ok = !!e && q.pred(e);
      const kk = k;
      if (ok) {
        const row = HEAP.find((x) => x.rid === e.rid)!;
        r.step(
          {
            title: q.covering ? `Mục ${kk} ${fmtEntry(e)} khớp → trả thẳng từ index` : `Mục ${kk} ${fmtEntry(e)} khớp → theo con trỏ tới ${e.rid}`,
            note: q.covering ? (
              firstScan ? (
                <>
                  <p>
                    Mục {kk} thoả điều kiện. Câu này chỉ cần <code>city, age</code>, và cả hai đã có ngay trong mục index, nên database trả kết
                    quả luôn mà <b>không sang heap</b>. Không có lần đọc ngẫu nhiên nào.
                  </p>
                  <p className="muted">
                    PostgreSQL vẫn tra <i>visibility map</i>: nếu trang heap chứa hàng này chưa được VACUUM đánh dấu "mọi hàng đều thấy được"
                    (vì MVCC), nó phải sang heap kiểm tra (Heap Fetches &gt; 0). InnoDB thì kiểm tra trên chính trang index phụ.
                  </p>
                </>
              ) : (
                <p>
                  Mục kế tiếp {fmtEntry(e)} vẫn khớp. Lại trả thẳng từ index; heap vẫn chưa bị đọc lần nào.
                </p>
              )
            ) : firstScan ? (
              <p>
                Mục {kk} thoả điều kiện. Index chỉ chứa (city, age), mà truy vấn cần <code>SELECT *</code>, nên database theo con trỏ{' '}
                <b>{e.rid}</b> sang heap để lấy cả hàng ({row.name}). Mỗi lần nhảy sang heap là một lần đọc ngẫu nhiên, có thể là một trang đĩa
                khác.
              </p>
            ) : (
              <p>
                Mục kế tiếp {fmtEntry(e)} vẫn khớp, vì các mục khớp nằm liền nhau. Theo con trỏ lấy hàng {e.rid} ({row.name}).
              </p>
            ),
            code: q.covering ? 'executor:@range,@stop,@covering' : 'executor:@range,@stop,@heap',
            log: q.covering ? log.ok(`idx[${kk}] → ${fmtEntry(e)} (không đọc heap)`) : log.ok(`idx[${kk}] → heap ${e.rid} (${row.name})`),
          },
          () => {
            s.lo = null;
            s.hi = null;
            s.idxReads++;
            s.idxMark = { ...Object.fromEntries(Object.entries(s.idxMark).filter(([, v]) => v === '✓')), [kk]: '✓' };
            s.idxHl = [kk];
            s.found.push(e.rid);
            if (q.covering) {
              s.heapHl = [];
              s.pointer = null;
              s.msg = `idx[${kk}] ${fmtEntry(e)} → trả về ngay, không cần heap`;
            } else {
              s.heapReads++;
              s.heapMark[e.rid] = '✓';
              s.heapHl = [e.rid];
              s.pointer = e.rid;
              s.msg = `idx[${kk}] ${fmtEntry(e)} → con trỏ ${e.rid} → đọc hàng ${row.name}`;
            }
            s.msgTone = 'ok';
          },
        );
        firstScan = false;
        k++;
      } else {
        r.step(
          {
            title: e ? `Mục ${kk} ${fmtEntry(e)} không khớp → DỪNG` : 'Hết index → dừng',
            note: (
              <p>
                {e
                  ? `${fmtEntry(e)} đã ra khỏi vùng ${q.where}. Vì index đã sắp xếp, mọi mục phía sau cũng không khớp, nên dừng ngay. `
                  : 'Đã tới cuối index. '}
                Tổng cộng chỉ đọc {s.idxReads + (e ? 1 : 0)} mục index và {s.heapReads} hàng heap.{' '}
                {q.covering
                  ? 'Heap không bị đọc lần nào: đó là sức mạnh của covering index.'
                  : `Hàng ${HEAP.filter((x) => !s.found.includes(x.rid))
                      .map((x) => x.rid)
                      .join(', ')} không bao giờ bị đụng tới.`}
              </p>
            ),
            code: 'executor:@stop',
            log: log.os(`dừng ở idx[${kk}]`),
          },
          () => {
            if (e) {
              s.idxReads++;
              s.idxMark = { ...Object.fromEntries(Object.entries(s.idxMark).filter(([, v]) => v === '✓')), [kk]: 'stop' };
              s.idxHl = [kk];
            }
            s.heapHl = [];
            s.pointer = null;
            s.msg = e ? `idx[${kk}] ${fmtEntry(e)}: ngoài vùng → break` : 'hết index';
            s.msgTone = 'danger';
          },
        );
        break;
      }
    }
  }

  // EXPLAIN ANALYZE
  r.step(
    {
      title: `EXPLAIN ANALYZE: ${s.found.length} hàng, đọc ${s.heapReads} hàng heap${q.useIndex ? ` + ${s.idxReads} mục index` : ''}`,
      note: (
        <>
          <p>
            <code>EXPLAIN</code> cho xem kế hoạch, <code>EXPLAIN ANALYZE</code> chạy thật và ghi số liệu thực tế; thêm <code>BUFFERS</code>{' '}
            để thấy số trang đọc từ cache (<code>shared hit</code>) và từ đĩa (<code>read</code>). Đây là công cụ số một để biết truy vấn có
            dùng index hay không.
          </p>
          <p className="muted">
            {q.covering
              ? 'Thấy "Index Only Scan" và "Heap Fetches: 0" nghĩa là toàn bộ kết quả lấy từ index. Heap Fetches lớn nghĩa là visibility map chưa được VACUUM cập nhật: index-only scan mất phần lớn lợi thế.'
              : q.useIndex
                ? 'Thấy "Index Scan" / "Index Cond" nghĩa là index được dùng để thu hẹp vùng đọc.'
                : q.costly
                  ? `"Rows Removed by Filter: ${HEAP.length - s.found.length}": đọc ${HEAP.length} hàng, giữ ${s.found.length}. Seq Scan ở đây không phải lỗi; nó là lựa chọn đúng khi điều kiện khớp phần lớn bảng.`
                  : `Thấy "Seq Scan" + "Rows Removed by Filter: ${HEAP.length - s.found.length}" nghĩa là phải đọc rồi bỏ đi ${HEAP.length - s.found.length} hàng. Bảng càng lớn càng tốn.`}
          </p>
        </>
      ),
      code: 'query.sql:11',
      log: log.ok(`actual rows=${s.found.length}, heap reads=${s.heapReads}`),
    },
    () => {
      s.analyzed = true;
      s.heapHl = [];
      s.idxHl = [];
      s.pointer = null;
      s.msg = `Kết quả: ${s.found.join(', ') || '(không có)'}`;
      s.msgTone = 'ok';
    },
  );

  const N = 1_000_000;
  const k = s.found.length;
  r.step(
    {
      title: 'Phóng to: nếu bảng có 1 triệu hàng',
      note: (
        <p>
          {q.useIndex ? (
            <>
              Tìm nhị phân trên 1 triệu mục chỉ cần khoảng log₂(1.000.000) ≈ <b>20</b> phép so sánh (B-tree còn ít hơn: 3–4 trang). Cộng thêm số
              hàng khớp{q.covering ? ', đọc liền nhau ngay trong index, không lần nào sang heap' : ''}. Seq Scan thì phải đọc đủ{' '}
              <b>1.000.000</b> hàng. Đó là chênh lệch hàng nghìn lần trong tiêu đề bài, <i>với điều kiện</i> kết quả chỉ là một phần nhỏ của
              bảng.
            </>
          ) : q.costly ? (
            <>
              Với 1 triệu hàng, điều kiện này vẫn khớp khoảng <b>830.000</b> hàng. Index không bớt được việc: vẫn phải lấy 830.000 hàng, mà mỗi
              hàng qua index là một lần nhảy ngẫu nhiên sang heap. Đọc tuần tự 1.000.000 hàng rẻ hơn. Kinh nghiệm: điều kiện khớp quá vài phần
              trăm bảng thì planner thường chọn Bitmap Heap Scan hoặc Seq Scan.
            </>
          ) : (
            <>
              Seq Scan đọc <b>1.000.000</b> hàng dù kết quả chỉ vài hàng. Nếu có index phù hợp
              {preset === 'skip' ? ' (ví dụ index trên (age), hoặc đổi thành (age, city))' : ' trên (name)'}, con số đó chỉ còn khoảng 20 bước +
              số hàng khớp.
            </>
          )}
        </p>
      ),
      log: log.os(q.useIndex ? `~20 bước + ${k} hàng vs ${N.toLocaleString('vi-VN')}` : `${N.toLocaleString('vi-VN')} hàng phải đọc`),
    },
    () => {
      s.scale = true;
      s.msg = q.covering
        ? `1 triệu hàng: ~20 bước tìm + ${k} mục index liền nhau, 0 lần đọc heap`
        : q.useIndex
          ? `1 triệu hàng: ~20 bước tìm + ${k} lần đọc heap`
          : q.costly
            ? '1 triệu hàng: khớp ~830.000 → Seq Scan vẫn rẻ nhất'
            : '1 triệu hàng: đọc 1.000.000 hàng';
      s.msgTone = q.useIndex ? 'ok' : q.costly ? 'kernel' : 'danger';
    },
  );

  const pos = indexOf([...HEAP, NEW_ROW]).findIndex((e) => e.rid === NEW_ROW.rid);
  r.step(
    {
      title: "Cái giá: INSERT ('Hà', HN, 26) phải ghi cả index",
      note: (
        <>
          <p>
            Index không miễn phí. Hàng mới vào trang heap nào còn chỗ (ở đây là cuối, r7), nhưng trong index nó phải chen vào <b>đúng chỗ</b>{' '}
            để giữ thứ tự: mục {pos}, giữa ('HN', 22) và ('HN', 27). Mỗi index là thêm một lần ghi (và WAL) cho mỗi INSERT, thêm dung lượng,
            thêm trang chiếm RAM cache.
          </p>
          <p className="muted">
            UPDATE trong PostgreSQL tạo phiên bản hàng mới nên thường cũng phải thêm mục vào <i>mọi</i> index; ngoại lệ là HOT update (không
            đổi cột nào có index và trang còn chỗ). DELETE chỉ đánh dấu hàng, mục index được VACUUM dọn sau. Vì vậy chỉ tạo index cho truy vấn
            thật sự cần, và định kỳ xoá index không ai dùng.
          </p>
        </>
      ),
      code: 'query.sql:13',
      log: log.warn(`INSERT → heap r7 + index mục ${pos}`),
    },
    () => {
      s.rows = [...HEAP, NEW_ROW].map((x) => ({ ...x }));
      s.heapHl = ['r7'];
      s.idxHl = [pos];
      s.heapMark = { r7: '+' };
      s.idxMark = { [pos]: '+' };
      s.scale = false;
      s.msg = `heap: nối r7 vào cuối · index: chèn vào vị trí ${pos}`;
      s.msgTone = 'kernel';
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <p>
          Index = bản sao đã sắp xếp của vài cột + con trỏ về hàng. Nó biến "đọc hết" thành "nhảy tới đúng chỗ rồi đọc một đoạn liền". Index
          tổng hợp (a, b) dùng được cho <code>a</code>, cho <code>a</code> và <code>b</code>, nhưng (trừ skip scan) không cho riêng{' '}
          <code>b</code>. Index chứa đủ cột thì khỏi về heap (câu E). Và index chỉ đáng dùng khi điều kiện đủ chọn lọc (câu F). Thử cả 6 câu ở
          tab Thử nghiệm và so số hàng phải đọc.
        </p>
      ),
      code: `query.sql:${q.line}`,
    },
    () => {
      s.heapHl = [];
      s.idxHl = [];
      s.msg = `${q.covering ? 'Index Only Scan' : q.useIndex ? 'Index Scan' : 'Seq Scan'}: ${s.found.length} hàng kết quả`;
      s.msgTone = 'ok';
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const preset = parsePreset(inputs);
  const q = Q[preset];
  const idx = indexOf(s.rows);
  const muted = (inRange: boolean, x: ReactNode) => (inRange ? x : <span style={{ opacity: 0.35 }}>{x}</span>);
  const inRange = (i: number) => s.lo === null || s.hi === null || (i >= s.lo && i < s.hi);
  const markColor = (m: string) =>
    m === '✓' ? 'var(--c-ok)' : m === '✗' || m === 'stop' ? 'var(--c-danger)' : m === '+' ? 'var(--c-kernel)' : 'var(--c-dns)';

  const cols: { name: string; state: 'use' | 'skip' | 'idle' | 'block' | 'cover' | 'costly' }[] =
    preset === 'covering'
      ? [
          { name: 'city', state: 'use' },
          { name: 'age', state: 'cover' },
        ]
      : preset === 'lowsel'
        ? [
            { name: 'city', state: 'costly' },
            { name: 'age', state: 'idle' },
          ]
        : preset === 'prefix'
      ? [
          { name: 'city', state: 'use' },
          { name: 'age', state: 'idle' },
        ]
      : preset === 'both'
        ? [
            { name: 'city', state: 'use' },
            { name: 'age', state: 'use' },
          ]
        : preset === 'skip'
          ? [
              { name: 'city', state: 'block' },
              { name: 'age', state: 'skip' },
            ]
          : [
              { name: 'city', state: 'idle' },
              { name: 'age', state: 'idle' },
            ];
  const colStyle: Record<string, { c: string; t: string }> = {
    use: { c: 'var(--c-ok)', t: 'dùng được' },
    idle: { c: 'var(--line-2)', t: 'không cần' },
    block: { c: 'var(--c-danger)', t: 'thiếu điều kiện' },
    skip: { c: 'var(--c-danger)', t: 'bị chặn' },
    cover: { c: 'var(--c-ok)', t: 'trả về từ index' },
    costly: { c: 'var(--c-kernel)', t: 'được, nhưng không đáng' },
  };

  const plan = [...q.plan];
  if (s.analyzed) {
    plan[0] += ` (actual rows=${s.found.length})`;
    if (!q.useIndex) plan.push(`  Rows Removed by Filter: ${HEAP.length - s.found.length}`);
    if (q.covering) plan.push('  Heap Fetches: 0');
    plan.push(`  -- đọc: ${s.heapReads} hàng heap${q.useIndex ? `, ${s.idxReads} mục index` : ''}`);
  }

  return (
    <Stage label="Mô phỏng index">
      <Label x={20} y={30} size={15} mono weight={600}>
        SELECT {q.sel} FROM users WHERE {q.where};
      </Label>

      <Html x={20} y={44} w={400} h={250}>
        <MiniTable
          title="users (heap, thứ tự chèn)"
          tone="app"
          head={['', 'rowid', 'id', 'name', 'city', 'age']}
          rows={s.rows.map((x) => [
            <b key="m" style={{ color: markColor(s.heapMark[x.rid] ?? '') }}>
              {s.heapMark[x.rid] ?? ''}
            </b>,
            x.rid,
            x.id,
            x.name,
            x.city,
            x.age,
          ])}
          highlight={s.heapHl.map((rid) => s.rows.findIndex((x) => x.rid === rid)).filter((i) => i >= 0)}
        />
      </Html>

      {q.useIndex && !q.covering && (
      <Wire
        from={[478, 150]}
        to={[424, 150]}
        arrow="end"
        tone="dns"
        active={!!s.pointer}
        label={s.pointer ? `→ ${s.pointer}` : ''}
      />
      )}

      <Html x={482} y={44} w={256} h={250}>
        <MiniTable
          title="idx_city_age (city, age)"
          tone="dns"
          head={['#', '', 'city', 'age', '→ row']}
          rows={idx.map((e, i) => [
            muted(inRange(i), i),
            <b key="m" style={{ color: markColor(s.idxMark[i] ?? '') }}>
              {s.idxMark[i] ?? ''}
            </b>,
            muted(inRange(i), e.city),
            muted(inRange(i), e.age),
            muted(inRange(i), e.rid),
          ])}
          highlight={s.idxHl}
        />
      </Html>

      <Html x={750} y={44} w={190} h={250}>
        <div className="minitable tone-muted" style={{ padding: '8px 12px' }}>
          <div style={{ fontSize: 15, marginBottom: 6 }}>Chi phí đã tốn</div>
          <div style={{ fontSize: 14, lineHeight: 1.7 }}>
            Hàng heap đã đọc: <b className="mono">{s.heapReads}</b>
            <br />
            Mục index đã đọc: <b className="mono">{s.idxReads}</b>
            <br />
            Hàng khớp: <b className="mono">{s.found.length}</b>
          </div>
          {s.lo !== null && s.hi !== null && (
            <div style={{ marginTop: 6, fontSize: 13.5, color: 'var(--c-dns)' }}>
              Vùng tìm: [{s.lo}, {s.hi})
            </div>
          )}
          <div style={{ marginTop: 8, fontSize: 13, color: 'var(--muted)' }}>
            {s.scale
              ? q.useIndex
                ? '1 triệu hàng: ~20 bước'
                : '1 triệu hàng: đọc cả 1.000.000'
              : q.useIndex
                ? 'Index: tìm nhị phân + đọc đoạn liền'
                : 'Seq Scan: đọc mọi hàng'}
          </div>
        </div>
      </Html>

      <Html x={20} y={306} w={480} h={140}>
        <div className="minitable tone-kernel" style={{ padding: '6px 12px' }}>
          <div style={{ fontSize: 15, marginBottom: 4 }}>{s.analyzed ? 'EXPLAIN ANALYZE' : 'EXPLAIN'}</div>
          {s.showPlan ? (
            <pre style={{ margin: 0, fontFamily: 'var(--mono)', fontSize: 12, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{plan.join('\n')}</pre>
          ) : (
            <div style={{ color: 'var(--muted)', fontSize: 14 }}>(planner chưa chọn kế hoạch)</div>
          )}
        </div>
      </Html>

      <Html x={520} y={306} w={420} h={140}>
        <div className="minitable tone-dns" style={{ padding: '6px 12px' }}>
          <div style={{ fontSize: 15, marginBottom: 6 }}>Quy tắc tiền tố trái nhất: index (city, age)</div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'stretch' }}>
            {cols.map((c, i) => (
              <div
                key={c.name}
                style={{
                  flex: 1,
                  border: `2px solid ${colStyle[c.state].c}`,
                  borderRadius: 8,
                  padding: '4px 8px',
                  textAlign: 'center',
                }}
              >
                <div style={{ fontFamily: 'var(--mono)', fontSize: 13 }}>
                  {i + 1}. {c.name}
                </div>
                <div style={{ fontSize: 13, color: colStyle[c.state].c }}>{colStyle[c.state].t}</div>
              </div>
            ))}
          </div>
          <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 6 }}>
            {preset === 'noindex'
              ? 'Điều kiện trên name: index này không chứa name.'
              : preset === 'skip'
                ? 'Không có điều kiện trên cột 1 nên không dùng được cột 2.'
                : preset === 'both'
                  ? 'city = (bằng) rồi age >= (khoảng): dùng cả hai cột.'
                  : preset === 'covering'
                    ? 'Lọc bằng cột 1; mọi cột SELECT đều có trong index.'
                    : preset === 'lowsel'
                      ? 'Dùng được cột 1 nhưng khớp 5/6 hàng: Seq Scan rẻ hơn.'
                      : 'Chỉ cần cột 1; cột 2 không ảnh hưởng.'}
          </div>
        </div>
      </Html>

      <Html x={20} y={458} w={920} h={64}>
        <div className={`minitable tone-${s.msgTone}`} style={{ padding: '8px 14px' }}>
          <span className="mono" style={{ fontFamily: 'var(--mono)', fontSize: 14 }}>
            {s.msg || 'Bấm ▶ để bắt đầu.'}
          </span>
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần index?</h2>
      <p>
        Không có index, mọi truy vấn có WHERE đều phải đọc toàn bộ bảng (Seq Scan). Với 1.000 hàng thì không sao; với 100 triệu hàng thì một
        request API có thể mất vài chục giây và chiếm hết I/O của database. Index cho phép nhảy thẳng tới vùng dữ liệu cần, nên số hàng phải
        đọc tỷ lệ với <i>kết quả</i> chứ không với <i>kích thước bảng</i>.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          Index là một cấu trúc riêng (thường là <a href="#/lesson/btree">B+ tree</a>) chứa giá trị các cột được đánh index, sắp xếp, kèm con
          trỏ tới hàng trong heap (PostgreSQL: <code>ctid</code>; InnoDB: giá trị khoá chính).
        </li>
        <li>Tìm: đi từ gốc cây xuống lá, mỗi tầng loại phần lớn khả năng, tương tự tìm nhị phân. Khoảng 3–4 trang cho hàng triệu hàng.</li>
        <li>Quét khoảng: các mục khớp nằm liền nhau ở tầng lá, đọc tiếp tới khi ra khỏi khoảng.</li>
        <li>Lấy hàng: theo con trỏ về heap, trừ khi index đã chứa đủ mọi cột cần (covering index).</li>
      </ul>

      <h2>Ba kiểu quét dùng index trong PostgreSQL</h2>
      <table>
        <thead>
          <tr>
            <th>Node trong EXPLAIN</th>
            <th>Làm gì</th>
            <th>Khi nào planner chọn</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Index Scan</td>
            <td>Đi theo index, với mỗi mục nhảy sang heap lấy hàng</td>
            <td>Khớp rất ít hàng, hoặc cần đúng thứ tự của index (ORDER BY … LIMIT)</td>
          </tr>
          <tr>
            <td>Bitmap Index Scan + Bitmap Heap Scan</td>
            <td>Gom mọi con trỏ thành bitmap theo trang, rồi đọc heap theo thứ tự trang</td>
            <td>Khớp vừa phải (khoảng vài phần trăm bảng), hoặc kết hợp nhiều index bằng AND/OR</td>
          </tr>
          <tr>
            <td>Index Only Scan</td>
            <td>Trả kết quả từ index, chỉ sang heap khi trang chưa "all-visible"</td>
            <td>Index chứa đủ cột của SELECT, WHERE, ORDER BY (câu E)</td>
          </tr>
        </tbody>
      </table>
      <p>
        Khớp phần lớn bảng (câu F) thì Seq Scan thắng: đọc tuần tự rẻ hơn hàng trăm nghìn lần nhảy ngẫu nhiên. Planner ước lượng số hàng
        khớp (<b>selectivity</b>) từ thống kê trong <code>pg_stats</code> (giá trị phổ biến, histogram), nên thống kê cũ có thể làm nó chọn sai.
      </p>

      <h2>Index tổng hợp: thứ tự cột</h2>
      <table>
        <thead>
          <tr>
            <th>Điều kiện</th>
            <th>Index (city, age) dùng được?</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>city = 'HN'</code>
            </td>
            <td>Có (cột 1)</td>
          </tr>
          <tr>
            <td>
              <code>city = 'HN' AND age &gt;= 25</code>
            </td>
            <td>Có, cả hai cột giới hạn vùng quét</td>
          </tr>
          <tr>
            <td>
              <code>city = 'HN' ORDER BY age LIMIT 10</code>
            </td>
            <td>Có, đọc theo thứ tự index, không cần Sort, dừng sau 10 mục</td>
          </tr>
          <tr>
            <td>
              <code>age = 30</code>
            </td>
            <td>Thường là không (thiếu cột 1). PostgreSQL 18 / MySQL 8.0.13+ có thể skip scan nếu city ít giá trị</td>
          </tr>
          <tr>
            <td>
              <code>city &gt; 'A' AND age = 30</code>
            </td>
            <td>Chỉ city giới hạn vùng quét; age được kiểm tra trên từng mục index (vẫn rẻ hơn kiểm tra ở heap)</td>
          </tr>
        </tbody>
      </table>
      <ul>
        <li>
          <b>Cột so bằng (<code>=</code>) đặt trước</b>, cột so khoảng hoặc ORDER BY đặt sau. Sau cột so khoảng, các cột phía sau không còn
          liền nhau.
        </li>
        <li>
          Không có công thức "cột chọn lọc nhất luôn đứng đầu". Hãy xuất phát từ <b>các truy vấn thật</b>: cột nào luôn có mặt với dấu bằng thì
          đứng đầu, để một index phục vụ nhiều câu.
        </li>
        <li>
          Đã có <code>(city, age)</code> thì index riêng <code>(city)</code> là thừa. Nhưng <code>(age, city)</code> là một index khác hẳn.
        </li>
        <li>
          Covering: thêm cột chỉ để trả về bằng <code>INCLUDE</code> (PostgreSQL 11+):{' '}
          <code>CREATE INDEX ON orders (user_id, created_at) INCLUDE (total)</code>. Index phụ của InnoDB luôn chứa sẵn khoá chính.
        </li>
      </ul>

      <h2>Trả lời câu hỏi của chặng</h2>
      <p>
        <b>Index (city, age) có giúp <code>WHERE age = 30</code> không?</b> Về cơ bản là không: các mục age = 30 rải rác dưới mỗi city, không
        tìm nhị phân được, nên planner chọn Seq Scan (câu D). Ngoại lệ: skip scan (PostgreSQL 18, MySQL 8.0.13+) khi city có rất ít giá trị;
        hoặc khi chỉ cần <code>COUNT(*)</code> thì PostgreSQL có thể quét toàn bộ index (nhỏ hơn bảng). Nếu truy vấn theo age là truy vấn nóng,
        tạo index <code>(age)</code> hoặc <code>(age, city)</code>.
      </p>

      <h2>Khi nào planner bỏ qua index</h2>
      <ul>
        <li>
          <b>Bọc cột trong hàm.</b> <code>WHERE lower(email) = …</code> hay <code>WHERE date(created_at) = …</code> không dùng được index trên
          cột gốc. Viết lại thành khoảng (<code>created_at &gt;= … AND created_at &lt; …</code>) hoặc tạo index trên biểu thức.
        </li>
        <li>
          <b>Ép kiểu ngầm.</b> MySQL so cột <code>varchar</code> với số (<code>WHERE phone = 0912…</code>) phải ép kiểu từng hàng, mất index.
          Truyền tham số đúng kiểu.
        </li>
        <li>
          <b>LIKE '%abc'.</b> Ký tự đại diện ở đầu làm mất thứ tự, B-tree vô dụng (cần trigram index <code>pg_trgm</code>).{' '}
          <code>LIKE 'abc%'</code> dùng được B-tree, nhưng ở PostgreSQL chỉ khi collation là <code>C</code> hoặc index tạo với{' '}
          <code>text_pattern_ops</code>.
        </li>
        <li>
          <b>Điều kiện kém chọn lọc.</b> <code>WHERE is_active = true</code> khớp 90% bảng: planner (đúng) chọn Seq Scan. Nếu hay truy vấn
          phần hiếm (<code>is_active = false</code>), dùng <i>partial index</i>: <code>CREATE INDEX … WHERE NOT is_active</code>.
        </li>
        <li>
          <b>Thống kê cũ.</b> Sau khi nạp lô dữ liệu lớn, chạy <code>ANALYZE</code>; nếu không planner có thể đoán sai số hàng.
        </li>
        <li>
          <b>OR trên nhiều cột.</b> <code>a = 1 OR b = 2</code> cần index riêng trên từng cột để BitmapOr, hoặc viết lại bằng UNION.
        </li>
      </ul>

      <h2>Lỗi hay gặp khi vận hành</h2>
      <ul>
        <li>
          <b>Quá nhiều index.</b> Mỗi INSERT phải ghi mọi index, UPDATE không HOT cũng vậy; bảng ghi nhiều sẽ chậm và tốn RAM cache. Xem{' '}
          <a href="#/lesson/lsm-tree">LSM tree</a> cho cách tối ưu ghi.
        </li>
        <li>
          <b>Quên index cho khoá ngoại.</b> PostgreSQL không tự tạo index cho cột FK. <code>orders.user_id</code> không có index thì JOIN và
          DELETE user đều phải quét orders (bài <a href="#/lesson/join-algorithms">Thuật toán JOIN</a>).
        </li>
        <li>
          <b>Tạo index trên bảng đang chạy.</b> <code>CREATE INDEX</code> thường chặn mọi lệnh ghi vào bảng tới khi xong. Production dùng{' '}
          <code>CREATE INDEX CONCURRENTLY</code> (chậm hơn, không chặn ghi; nếu lỗi sẽ để lại index INVALID cần xoá).
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM users WHERE city = 'HN' AND age >= 25;
--  Index Scan using idx_city_age on users
--      (cost=0.43..452.10 rows=120 width=48)
--      (actual time=0.031..0.420 rows=118 loops=1)
--    Index Cond: ((city = 'HN'::text) AND (age >= 25))
--    Buffers: shared hit=118 read=4
--  Execution Time: 0.470 ms

EXPLAIN (ANALYZE, BUFFERS) SELECT city, age FROM users WHERE city = 'HN';
--  Index Only Scan using idx_city_age on users (actual rows=... loops=1)
--    Heap Fetches: 0          -- lớn? chạy VACUUM users

-- Câu nào tốn thời gian nhất? (extension pg_stat_statements)
SELECT query, calls, mean_exec_time, shared_blks_read
FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 10;

-- Index nào không ai dùng (chỉ tốn chỗ và tốn ghi)?
SELECT relname, indexrelname, idx_scan,
       pg_size_pretty(pg_relation_size(indexrelid)) AS size
FROM pg_stat_user_indexes WHERE idx_scan = 0;

-- MySQL: EXPLAIN ... cột "type" (ALL = full scan, ref/range = dùng index),
-- "key" (index được chọn), "Extra: Using index" (covering)`}</code>
      </pre>
      <p>
        Lưu ý: với bảng rất nhỏ như ví dụ (6 hàng), planner thật thường chọn Seq Scan vì đọc 1 trang còn rẻ hơn tra index. Mô phỏng giả định bảng
        đủ lớn để index có lợi. Một truy vấn chậm trong production: tìm nó bằng <code>pg_stat_statements</code>, đo bằng{' '}
        <code>EXPLAIN (ANALYZE, BUFFERS)</code>, so <code>rows</code> ước lượng với <code>actual rows</code>, rồi mới quyết định thêm index.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'indexing',
  section: 'db',
  order: 505,
  level: 'Junior',
  title: 'Index: vì sao truy vấn nhanh lên 1000 lần',
  short: 'Index',
  summary: 'Full table scan so với tra index. Index tổng hợp và thứ tự cột quan trọng thế nào.',
  code: [
    { name: 'query.sql', lang: 'sql', source: SQL, caption: 'Index và 4 câu truy vấn mẫu' },
    { name: 'executor', lang: 'go', source: '', variants: EXECUTOR, caption: 'Seq Scan và Index Scan (đơn giản hoá)' },
  ],
  inputs: [
    {
      key: 'query',
      label: 'Câu truy vấn',
      type: 'select',
      options: [
        { value: 'noindex', label: "A: name = 'Chi' (không có index)" },
        { value: 'prefix', label: "B: city = 'HN' (cột 1 của index)" },
        { value: 'both', label: "C: city = 'HN' AND age >= 25" },
        { value: 'skip', label: 'D: age = 30 (bỏ qua cột 1)' },
        { value: 'covering', label: "E: SELECT city, age … city = 'HN' (covering)" },
        { value: 'lowsel', label: "F: city >= 'HN' (khớp 5/6 bảng)" },
      ],
    },
  ],
  defaults: { query: 'prefix' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Heap (dữ liệu bảng)' },
    { tone: 'dns', label: 'Index / con trỏ' },
    { tone: 'kernel', label: 'Kế hoạch thực thi' },
    { tone: 'ok', label: 'Hàng khớp' },
    { tone: 'danger', label: 'Không dùng được / dừng' },
  ],
};

export default lesson;
