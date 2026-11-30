import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Agg = 'count' | 'sum' | 'avg';

interface Row {
  id: number;
  city: string;
  total: number;
  status: 'paid' | 'cancel';
}

const ROWS: Row[] = [
  { id: 1, city: 'HN', total: 120, status: 'paid' },
  { id: 2, city: 'SG', total: 80, status: 'paid' },
  { id: 3, city: 'HN', total: 60, status: 'paid' },
  { id: 4, city: 'SG', total: 200, status: 'cancel' },
  { id: 5, city: 'DN', total: 100, status: 'paid' },
  { id: 6, city: 'SG', total: 40, status: 'paid' },
];

const CITY_TONE: Record<string, Tone> = { HN: 'app', SG: 'net', DN: 'dns' };

const AGG_SQL: Record<Agg, string> = { count: 'COUNT(*)', sum: 'SUM(total)', avg: 'AVG(total)' };
/** Điều kiện HAVING cho từng hàm tổng hợp */
const HAVING: Record<Agg, { op: string; x: number; test: (v: number) => boolean }> = {
  count: { op: '>=', x: 2, test: (v) => v >= 2 },
  sum: { op: '>', x: 150, test: (v) => v > 150 },
  avg: { op: '>', x: 70, test: (v) => v > 70 },
};

const PIPE = ['FROM', 'WHERE', 'GROUP BY', 'HAVING', 'SELECT', 'ORDER BY'];

interface S {
  /** -1: giới thiệu; 0..5: mệnh đề đang chạy theo PIPE; 6: xong */
  stage: number;
  loaded: boolean;
  checked: boolean;
  removed: number[];
  cur: number | null;
  placed: Record<number, string>;
  groups: string[];
  agg: Record<string, string>;
  val: Record<string, number>;
  curGroup: string | null;
  verdict: Record<string, 'keep' | 'drop'>;
  result: { city: string; v: number }[];
  hl: number[];
}

const SQL = `SELECT   city, AGG(total) AS v   -- chạy thứ 5
FROM     orders                   -- chạy thứ 1
WHERE    status = 'paid'          -- chạy thứ 2
GROUP BY city                     -- chạy thứ 3
HAVING   AGG(total) >= / > :x     -- chạy thứ 4
ORDER BY v DESC, city;            -- chạy thứ 6

-- AGG = COUNT(*), SUM hoặc AVG (chọn ở tab Thử nghiệm)
`;

const ENGINE: CodeFile['variants'] = {
  go: {
    file: 'engine.go',
    source: `// engine.go: database chạy câu lệnh theo thứ tự logic
rows := scan("orders") // 1. FROM «from»
rows = slices.DeleteFunc(rows, func(r Row) bool { return r.Status != "paid" }) // 2. WHERE «where»
groups := map[string][]Row{} // 3. GROUP BY
for _, r := range rows { «group»
	groups[r.City] = append(groups[r.City], r) «group»
}
var out []Result
for city, g := range groups { «agg»
	v := agg(g) // COUNT / SUM / AVG trên cột total «agg»
	if having && !test(v) { // 4. HAVING «having»
		continue «skip»
	}
	out = append(out, Result{City: city, V: v}) // 5. SELECT «select»
}
slices.SortFunc(out, func(a, b Result) int { // 6. ORDER BY v DESC, city «order»
	return cmp.Or(cmp.Compare(b.V, a.V), cmp.Compare(a.City, b.City)) «order»
}) «order»
`,
  },
  node: {
    file: 'engine.ts',
    source: `// engine.ts: database chạy câu lệnh theo thứ tự logic
let rows = scan("orders"); // 1. FROM «from»
rows = rows.filter((r) => r.status === "paid"); // 2. WHERE «where»
const groups = new Map<string, Row[]>(); // 3. GROUP BY
for (const r of rows) «group»
  groups.set(r.city, [...(groups.get(r.city) ?? []), r]); «group»
const out: { city: string; v: number }[] = [];
for (const [city, g] of groups) { «agg»
  const v = agg(g.map((r) => r.total)); // COUNT / SUM / AVG «agg»
  if (having && !test(v)) // 4. HAVING «having»
    continue; «skip»
  out.push({ city, v }); // 5. SELECT «select»
}
out.sort((a, b) => b.v - a.v || a.city.localeCompare(b.city)); // 6. ORDER BY «order»
`,
  },
  java: {
    file: 'QueryEngine.java',
    source: `// QueryEngine.java: database chạy câu lệnh theo thứ tự logic
List<Row> rows = scan("orders"); // 1. FROM «from»
rows = rows.stream().filter(r -> r.status().equals("paid")).toList(); // 2. WHERE «where»
Map<String, List<Row>> groups = new HashMap<>(); // 3. GROUP BY
for (Row r : rows) «group»
  groups.computeIfAbsent(r.city(), k -> new ArrayList<>()).add(r); «group»
List<Result> out = new ArrayList<>();
for (var e : groups.entrySet()) { «agg»
  double v = agg(e.getValue().stream().mapToDouble(Row::total)); // COUNT / SUM / AVG «agg»
  if (having && !test(v)) // 4. HAVING «having»
    continue; «skip»
  out.add(new Result(e.getKey(), v)); // 5. SELECT «select»
}
out.sort(Comparator.comparingDouble(Result::v).reversed() // 6. ORDER BY «order»
    .thenComparing(Result::city)); «order»
`,
  },
  csharp: {
    file: 'QueryEngine.cs',
    source: `// QueryEngine.cs: database chạy câu lệnh theo thứ tự logic
var rows = Scan("orders"); // 1. FROM «from»
rows = rows.Where(r => r.Status == "paid").ToList(); // 2. WHERE «where»
var groups = new Dictionary<string, List<Row>>(); // 3. GROUP BY
foreach (var r in rows) { «group»
    if (!groups.ContainsKey(r.City)) groups[r.City] = []; «group»
    groups[r.City].Add(r); «group»
}
var output = new List<(string City, double V)>();
foreach (var (city, g) in groups) { «agg»
    var v = Agg(g.Select(r => r.Total)); // COUNT / SUM / AVG «agg»
    if (having && !Test(v)) // 4. HAVING «having»
        continue; «skip»
    output.Add((city, v)); // 5. SELECT «select»
}
var result = output.OrderByDescending(x => x.V).ThenBy(x => x.City).ToList(); // 6. ORDER BY «order»
`,
  },
  rust: {
    file: 'engine.rs',
    source: `// engine.rs: database chạy câu lệnh theo thứ tự logic
let rows = scan("orders"); // 1. FROM «from»
let rows: Vec<Row> = rows.into_iter().filter(|r| r.status == "paid").collect(); // 2. WHERE «where»
let mut groups: HashMap<String, Vec<Row>> = HashMap::new(); // 3. GROUP BY
for r in rows { «group»
    groups.entry(r.city.clone()).or_default().push(r); «group»
}
let mut out = Vec::new();
for (city, g) in groups { «agg»
    let v = agg(g.iter().map(|r| r.total)); // COUNT / SUM / AVG «agg»
    if having && !test(v) { // 4. HAVING «having»
        continue; «skip»
    }
    out.push(Output { city, v }); // 5. SELECT «select»
}
out.sort_by(|a, b| b.v.total_cmp(&a.v).then_with(|| a.city.cmp(&b.city))); // 6. ORDER BY «order»
`,
  },
};

function aggOf(kind: Agg, vals: number[]) {
  const sum = vals.reduce((a, b) => a + b, 0);
  if (kind === 'count') return { v: vals.length, text: `COUNT = ${vals.length}` };
  if (kind === 'sum') return { v: sum, text: `SUM = ${vals.join('+')} = ${sum}` };
  const avg = sum / vals.length;
  return { v: avg, text: vals.length > 1 ? `AVG = ${sum}/${vals.length} = ${fmt(avg)}` : `AVG = ${sum}/1 = ${fmt(avg)}` };
}

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

function parse(inputs: Record<string, unknown>) {
  const a = String(inputs.agg ?? 'sum');
  const kind: Agg = a === 'count' || a === 'avg' ? a : 'sum';
  const having = inputs.having === undefined ? true : Boolean(inputs.having);
  return { kind, having };
}

function build(inputs: Record<string, unknown>) {
  const { kind, having } = parse(inputs);
  const A = AGG_SQL[kind];
  const H = HAVING[kind];
  const hText = `${A} ${H.op} ${H.x}`;

  const r = recorder<S>({
    stage: -1,
    loaded: false,
    checked: false,
    removed: [],
    cur: null,
    placed: {},
    groups: [],
    agg: {},
    val: {},
    curGroup: null,
    verdict: {},
    result: [],
    hl: [],
  });
  const s = r.state;

  r.step({
    title: 'Câu hỏi: mỗi thành phố bán được bao nhiêu?',
    note: (
      <>
        <p>
          Ta muốn một con số cho <b>mỗi thành phố</b>: {kind === 'count' ? 'số đơn' : kind === 'sum' ? 'tổng tiền' : 'giá trị đơn trung bình'}
          , chỉ tính đơn đã thanh toán{having ? `, và chỉ giữ thành phố có ${hText}` : ''}. Đây là việc của <code>GROUP BY</code>.
        </p>
        <p>
          Điều quan trọng đầu tiên: SQL viết <code>SELECT</code> ở dòng đầu, nhưng database <b>chạy nó gần cuối</b>. Thứ tự logic là{' '}
          <b>FROM → WHERE → GROUP BY → HAVING → SELECT → ORDER BY</b> (thanh phía trên sân khấu). Hiểu thứ tự này giải thích được hầu hết
          lỗi GROUP BY.
        </p>
      </>
    ),
    code: 'query.sql:1-6',
    log: log.app(`SELECT city, ${A} … GROUP BY city${having ? ` HAVING ${hText}` : ''}`),
  });

  r.step(
    {
      title: '1. FROM: đọc bảng orders',
      note: (
        <p>
          Bước đầu tiên luôn là lấy dữ liệu nguồn. Bảng <code>orders</code> có 6 hàng, mỗi hàng một đơn hàng với thành phố, số tiền và trạng
          thái. Nếu có JOIN, phép ghép cũng xảy ra ở đây (bài <a href="#/lesson/sql-joins">SQL JOIN</a>).
        </p>
      ),
      code: 'engine:@from',
      log: log.os('scan orders → 6 hàng'),
    },
    () => {
      s.stage = 0;
      s.loaded = true;
    },
  );

  const cancelled = ROWS.filter((x) => x.status !== 'paid');
  r.step(
    {
      title: `2. WHERE: loại đơn bị huỷ (#${cancelled.map((x) => x.id).join(', #')})`,
      note: (
        <>
          <p>
            <code>WHERE status = 'paid'</code> được thử trên <b>từng hàng riêng lẻ</b>. Đơn #{cancelled.map((x) => x.id).join(', #')} có
            status <code>cancel</code> nên bị loại trước khi chia nhóm. Nó sẽ không được tính vào bất kỳ con số nào.
          </p>
          <p className="muted">
            WHERE chạy trước GROUP BY, nên trong WHERE <b>chưa có</b> nhóm nào và không thể dùng COUNT, SUM, AVG.
          </p>
        </>
      ),
      code: 'engine:@where',
      log: log.warn(`WHERE loại ${cancelled.length} hàng, còn ${ROWS.length - cancelled.length}`),
    },
    () => {
      s.stage = 1;
      s.checked = true;
      s.removed = cancelled.map((x) => x.id);
    },
  );

  const kept = ROWS.filter((x) => x.status === 'paid');
  kept.forEach((row, i) => {
    const isNew = !s.groups.includes(row.city);
    r.step(
      {
        title: `3. GROUP BY: đơn #${row.id} vào nhóm ${row.city}${isNew ? ' (nhóm mới)' : ''}`,
        note:
          i === 0 ? (
            <p>
              GROUP BY lấy từng hàng, đọc giá trị cột <code>city</code> làm <b>khoá nhóm</b>. Đơn #{row.id} có city = {row.city}; chưa có nhóm
              nào như vậy nên database tạo nhóm mới. Bên trong, đây thường là một hash table: khoá là city, giá trị là danh sách hàng (hoặc
              bộ đếm đang cộng dồn).
            </p>
          ) : isNew ? (
            <p>
              Đơn #{row.id} có city = {row.city}, chưa có nhóm này, nên tạo nhóm thứ {s.groups.length + 1}. Số nhóm bằng số giá trị khác nhau
              của khoá, không phụ thuộc số hàng.
            </p>
          ) : (
            <p>
              Đơn #{row.id} có city = {row.city}. Nhóm {row.city} đã có, tra hash table ra ngay, chỉ việc thêm hàng vào. Không cần so với các
              nhóm khác.
            </p>
          ),
        code: 'engine:@group',
        log: log.os(`#${row.id} → nhóm ${row.city}${isNew ? ' (mới)' : ''}`),
      },
      () => {
        s.stage = 2;
        s.cur = row.id;
        if (isNew) s.groups.push(row.city);
        s.placed[row.id] = row.city;
      },
    );
  });

  // Hàm tổng hợp trên từng nhóm
  const groupVals: Record<string, number[]> = {};
  for (const row of kept) (groupVals[row.city] ??= []).push(row.total);
  const order = [...new Set(kept.map((x) => x.city))];

  order.forEach((city, gi) => {
    const a = aggOf(kind, groupVals[city]);
    r.step(
      {
        title: `Tính ${A} cho nhóm ${city}: ${fmt(a.v)}`,
        note:
          gi === 0 ? (
            <>
              <p>
                Mỗi nhóm bây giờ được <b>gộp lại thành đúng một hàng</b>. Hàm tổng hợp đi qua các hàng trong nhóm: {a.text}.
              </p>
              <p className="muted">
                {kind === 'count' && 'COUNT(*) đếm số hàng. COUNT(cột) thì chỉ đếm hàng có giá trị khác NULL ở cột đó.'}
                {kind === 'sum' && 'SUM cộng dồn từng giá trị; database chỉ cần giữ một biến tổng cho mỗi nhóm, không cần nhớ cả danh sách.'}
                {kind === 'avg' && 'AVG thực chất giữ hai biến cho mỗi nhóm: tổng và số lượng, rồi chia ở cuối.'}
              </p>
            </>
          ) : (
            <p>
              Nhóm {city} có {groupVals[city].length} hàng: {a.text}.
              {groupVals[city].length === 1 ? ' Nhóm chỉ một hàng vẫn là một nhóm hợp lệ.' : ''}
            </p>
          ),
        code: 'engine:@agg',
        log: log.app(`${city}: ${a.text}`),
      },
      () => {
        s.cur = null;
        s.curGroup = city;
        s.agg[city] = a.text;
        s.val[city] = a.v;
      },
    );
  });

  if (having) {
    order.forEach((city, gi) => {
      const v = s.val[city];
      const ok = H.test(v);
      r.step(
        {
          title: `4. HAVING ${hText}: nhóm ${city} ${ok ? 'được giữ' : 'bị loại'}`,
          note: (
            <>
              <p>
                {fmt(v)} {H.op} {H.x}? <b>{ok ? 'Đúng' : 'Sai'}</b>, nên nhóm {city} {ok ? 'đi tiếp' : 'bị loại cả nhóm'}.
              </p>
              {gi === 0 && (
                <p>
                  HAVING giống WHERE nhưng lọc <b>nhóm</b> thay vì hàng. Nó chạy sau GROUP BY, nên được dùng giá trị tổng hợp như{' '}
                  <code>{A}</code>. Còn WHERE lọc từng hàng trước khi có nhóm.
                </p>
              )}
            </>
          ),
          code: 'engine:@having,@skip',
          log: ok ? log.ok(`HAVING ${city}: ${fmt(v)} ${H.op} ${H.x} ✓`) : log.warn(`HAVING ${city}: ${fmt(v)} ${H.op} ${H.x} ✗ → loại`),
        },
        () => {
          s.stage = 3;
          s.curGroup = city;
          s.verdict[city] = ok ? 'keep' : 'drop';
        },
      );
    });
  } else {
    r.step(
      {
        title: '4. HAVING: không có, mọi nhóm đi tiếp',
        note: (
          <p>
            Câu truy vấn không có HAVING nên cả {order.length} nhóm đều đi tiếp. Bật <b>HAVING</b> ở tab Thử nghiệm để xem lọc nhóm hoạt động
            thế nào, và vì sao điều kiện như <code>{A} {H.op} {H.x}</code> không đặt được trong WHERE.
          </p>
        ),
        code: 'engine:@having',
        log: log.os('HAVING: bỏ qua'),
      },
      () => {
        s.stage = 3;
        s.curGroup = null;
        for (const c of order) s.verdict[c] = 'keep';
      },
    );
  }

  const survivors = order.filter((c) => s.verdict[c] === 'keep');
  r.step(
    {
      title: `5. SELECT: chọn cột city và v (${survivors.length} hàng)`,
      note: (
        <>
          <p>
            Đến lúc này SELECT mới chạy. Mỗi nhóm còn lại thành một hàng với các cột đã liệt kê. Bí danh <code>v</code> cũng mới được đặt tên
            ở đây. Vì vậy <code>WHERE v &gt; 100</code> sẽ báo lỗi "không có cột v": WHERE chạy trước khi v tồn tại.
          </p>
          <p className="muted">
            Sau GROUP BY, SELECT chỉ được dùng cột trong GROUP BY (city) hoặc hàm tổng hợp. Chọn <code>id</code> là vô nghĩa: nhóm HN có hai
            id, lấy cái nào?
          </p>
        </>
      ),
      code: 'engine:@select',
      log: log.app(`SELECT → ${survivors.length} hàng`),
    },
    () => {
      s.stage = 4;
      s.curGroup = null;
      s.result = survivors.map((c) => ({ city: c, v: s.val[c] }));
      s.hl = s.result.map((_, i) => i);
    },
  );

  const sorted = [...s.result].sort((a, b) => b.v - a.v || a.city.localeCompare(b.city));
  const changed = sorted.some((x, i) => x.city !== s.result[i]?.city);
  r.step(
    {
      title: '6. ORDER BY v DESC, city',
      note: (
        <p>
          Cuối cùng mới sắp xếp, nên ORDER BY <b>được</b> dùng bí danh <code>v</code>. {changed ? 'Thứ tự các hàng thay đổi.' : 'Lần này thứ tự đã đúng sẵn.'}{' '}
          Cột <code>city</code> dùng để phá thế hoà khi hai nhóm cùng giá trị. Không có ORDER BY thì database được trả về theo bất kỳ thứ tự
          nào, đừng dựa vào thứ tự "tình cờ".
        </p>
      ),
      code: 'engine:@order',
      log: log.os(`sort: ${sorted.map((x) => `${x.city}=${fmt(x.v)}`).join(', ')}`),
    },
    () => {
      s.stage = 5;
      s.result = sorted;
      s.hl = [];
    },
  );

  r.step(
    {
      title: `Kết quả: ${s.result.length} nhóm từ 6 hàng`,
      note: (
        <>
          <p>
            6 hàng → WHERE còn {kept.length} → GROUP BY thành {order.length} nhóm → HAVING còn {survivors.length} → sắp xếp. Mỗi mệnh đề chỉ
            thấy được những gì các mệnh đề <b>trước nó</b> đã tạo ra.
          </p>
          <p>
            Thử đổi <b>hàm tổng hợp</b> và bật/tắt <b>HAVING</b> ở tab Thử nghiệm: cùng dữ liệu nhưng nhóm bị loại thay đổi. Muốn giữ từng hàng
            mà vẫn có tổng theo nhóm? Xem bài <a href="#/lesson/window-functions">Window function</a>.
          </p>
        </>
      ),
      code: 'query.sql:1-6',
      log: log.ok(`${s.result.length} hàng kết quả`),
    },
    () => {
      s.stage = 6;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TOK_W = 186;
const TOK_H = 30;
const BX = [240, 475, 710];
const BY = 66;
const BW = 225;
const BH = 196;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const { kind, having } = parse(inputs);
  const A = AGG_SQL[kind];
  const H = HAVING[kind];

  const tokenPos = (row: Row, i: number): [number, number] => {
    const g = s.placed[row.id];
    if (g) {
      const gi = s.groups.indexOf(g);
      const k = ROWS.filter((x) => s.placed[x.id] === g).findIndex((x) => x.id === row.id);
      return [BX[gi] + 20, BY + 52 + k * 38];
    }
    return [20, 100 + i * 38];
  };

  const sqlLines = [
    { n: 4, text: `SELECT   city, ${A} AS v` },
    { n: 0, text: 'FROM     orders' },
    { n: 1, text: "WHERE    status = 'paid'" },
    { n: 2, text: 'GROUP BY city' },
    { n: 3, text: having ? `HAVING   ${A} ${H.op} ${H.x}` : '-- (không có HAVING)' },
    { n: 5, text: 'ORDER BY v DESC, city' },
  ];

  return (
    <Stage label="Mô phỏng GROUP BY">
      {/* Thứ tự logic */}
      <Html x={20} y={8} w={920} h={42}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 14, color: 'var(--muted)', marginRight: 4 }}>Thứ tự chạy:</span>
          {PIPE.map((p, i) => {
            const off = p === 'HAVING' && !having;
            const done = i < s.stage;
            const now = i === s.stage;
            return (
              <span
                key={p}
                style={{
                  padding: '3px 10px',
                  borderRadius: 999,
                  fontSize: 14,
                  border: `1.5px solid ${now ? 'var(--c-kernel)' : done ? 'var(--c-ok)' : 'var(--line-2)'}`,
                  background: now ? 'var(--c-kernel)' : 'transparent',
                  color: now ? 'var(--bg)' : done ? 'var(--c-ok)' : 'var(--muted)',
                  textDecoration: off ? 'line-through' : 'none',
                  whiteSpace: 'nowrap',
                }}
              >
                {done && !off ? '✓ ' : ''}
                {i + 1}. {p}
              </span>
            );
          })}
        </div>
      </Html>

      <Label x={20} y={84} size={15} weight={600}>
        Bảng orders
      </Label>
      <Label x={112} y={84} size={13} tone="muted">
        (#id city total status)
      </Label>

      {s.groups.length === 0 && (
        <Box x={BX[0]} y={BY} w={BW * 3 + 20} h={BH} title="Nhóm (theo city)" sub="chưa có nhóm nào" tone="muted" dashed />
      )}
      {s.groups.map((g, gi) => {
        const verdict = s.verdict[g];
        const agg = s.agg[g];
        return (
          <Box
            key={g}
            x={BX[gi]}
            y={BY}
            w={BW}
            h={BH}
            title={`Nhóm ${g}`}
            sub={`city = '${g}'`}
            tone={verdict === 'drop' ? 'danger' : CITY_TONE[g]}
            active={s.curGroup === g || (s.cur !== null && s.placed[s.cur] === g)}
            dim={verdict === 'drop' && s.stage >= 4}
          >
            {agg && (
              <text x={BW / 2} y={BH - 42} textAnchor="middle" fontSize={12.5} fontWeight={700} className="mono">
                {agg}
              </text>
            )}
            {verdict && having && (
              <text x={BW / 2} y={BH - 16} textAnchor="middle" fontSize={15} className={`tone-${verdict === 'keep' ? 'ok' : 'danger'}`} style={{ fill: 'var(--tone)' }}>
                {fmt(s.val[g])} {H.op} {H.x} → {verdict === 'keep' ? 'giữ' : 'loại'}
              </text>
            )}
          </Box>
        );
      })}

      {ROWS.map((row, i) => {
        const [x, y] = tokenPos(row, i);
        const removed = s.removed.includes(row.id);
        const tone: Tone = removed ? 'danger' : CITY_TONE[row.city];
        return (
          <Mover key={row.id} x={x} y={y} visible={s.loaded}>
            <g className={`tone-${tone}`} opacity={removed || (s.stage >= 4 && s.verdict[row.city] === 'drop' && !!s.placed[row.id]) ? 0.45 : 1}>
              <rect
                width={TOK_W}
                height={TOK_H}
                rx={7}
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: s.cur === row.id ? 3 : 1.4 }}
              />
              <text x={10} y={20} fontSize={13} className="mono" style={{ whiteSpace: "pre" }}>
                #{row.id} {row.city} {String(row.total).padStart(3, ' ')} {row.status}
              </text>
              {removed && <line x1={6} x2={TOK_W - 6} y1={15} y2={15} style={{ stroke: 'var(--c-danger)', strokeWidth: 2 }} />}
              {s.checked && !s.placed[row.id] && (
                <text x={TOK_W - 10} y={20} fontSize={14} textAnchor="end" className={`tone-${removed ? 'danger' : 'ok'}`} style={{ fill: 'var(--tone)' }}>
                  {removed ? '✗' : '✓'}
                </text>
              )}
            </g>
          </Mover>
        );
      })}

      {/* Câu SQL, mệnh đề đang chạy được tô */}
      <Html x={20} y={330} w={420} h={196}>
        <div className="minitable tone-kernel" style={{ padding: '6px 0' }}>
          <div style={{ padding: '0 10px 4px', fontSize: 15 }}>Câu truy vấn (mệnh đề đang chạy được tô)</div>
          {sqlLines.map((l) => (
            <div
              key={l.n}
              style={{
                fontFamily: 'var(--mono)',
                fontSize: 13,
                padding: '3px 10px',
                display: 'flex',
                justifyContent: 'space-between',
                background: l.n === s.stage ? 'color-mix(in srgb, var(--c-kernel) 30%, transparent)' : 'transparent',
                opacity: l.n === 3 && !having ? 0.5 : 1,
              }}
            >
              <span>{l.text}</span>
              <span style={{ color: 'var(--muted)' }}>#{l.n + 1}</span>
            </div>
          ))}
        </div>
      </Html>

      <Html x={470} y={330} w={300} h={160}>
        <MiniTable
          title="Kết quả"
          tone="ok"
          head={['city', 'v']}
          rows={s.result.map((x) => [x.city, fmt(x.v)])}
          highlight={s.hl}
          empty={s.stage < 4 ? '(SELECT chưa chạy)' : '(không còn nhóm nào)'}
        />
      </Html>

      <g>
        <Label x={790} y={346} size={15} weight={600}>
          Đếm hàng
        </Label>
        <Pill x={790} y={358} text={`nguồn     ${s.loaded ? 6 : 0}`} tone="muted" />
        <Pill x={790} y={386} text={`sau WHERE ${s.checked ? 6 - s.removed.length : '-'}`} tone={s.stage === 1 ? 'kernel' : 'muted'} />
        <Pill x={790} y={414} text={`số nhóm   ${s.stage >= 2 ? s.groups.length : '-'}`} tone={s.stage === 2 ? 'kernel' : 'muted'} />
        <Pill
          x={790}
          y={442}
          text={`sau HAVING ${s.stage >= 3 ? Object.values(s.verdict).filter((v) => v === 'keep').length : '-'}`}
          tone={s.stage === 3 ? 'kernel' : 'muted'}
        />
      </g>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần GROUP BY?</h2>
      <p>
        Báo cáo nào cũng hỏi "mỗi X có bao nhiêu Y": doanh thu theo ngày, số đơn theo khách, lỗi theo endpoint. Kéo hết hàng về backend rồi
        cộng bằng vòng lặp thì tốn băng thông và bộ nhớ. <code>GROUP BY</code> để database chia nhóm và tính ngay tại chỗ, chỉ trả về một hàng
        cho mỗi nhóm.
      </p>

      <h2>Thứ tự logic của một câu SELECT</h2>
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Mệnh đề</th>
            <th>Làm gì</th>
            <th>Thấy được gì</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>1</td>
            <td>FROM / JOIN</td>
            <td>Lấy hàng nguồn, ghép bảng</td>
            <td>Mọi cột của bảng</td>
          </tr>
          <tr>
            <td>2</td>
            <td>WHERE</td>
            <td>Lọc từng hàng</td>
            <td>Cột của hàng, chưa có nhóm, chưa có bí danh</td>
          </tr>
          <tr>
            <td>3</td>
            <td>GROUP BY</td>
            <td>Chia hàng theo khoá, gộp mỗi nhóm thành 1 hàng</td>
            <td>Khoá nhóm</td>
          </tr>
          <tr>
            <td>4</td>
            <td>HAVING</td>
            <td>Lọc nhóm</td>
            <td>Khoá nhóm + hàm tổng hợp</td>
          </tr>
          <tr>
            <td>5</td>
            <td>SELECT</td>
            <td>Tính các cột đầu ra, đặt bí danh</td>
            <td>Khoá nhóm + hàm tổng hợp</td>
          </tr>
          <tr>
            <td>6</td>
            <td>ORDER BY / LIMIT</td>
            <td>Sắp xếp, cắt bớt</td>
            <td>Cả bí danh của SELECT</td>
          </tr>
        </tbody>
      </table>
      <p>
        Đây là thứ tự <i>logic</i> (ý nghĩa). Planner được phép làm khác (ví dụ đẩy điều kiện xuống sớm hơn) miễn là kết quả giống hệt.
      </p>

      <h2>Bên trong database: hash aggregate và sort aggregate</h2>
      <ul>
        <li>
          <b>HashAggregate</b>: giữ hash table với khoá là giá trị nhóm, giá trị là "trạng thái" (bộ đếm, tổng, tổng + số lượng cho AVG). Mỗi
          hàng chỉ cập nhật một ô. Nhanh khi số nhóm vừa trong bộ nhớ.
        </li>
        <li>
          <b>GroupAggregate</b>: sắp xếp theo khoá trước (hoặc đọc từ index đã sắp sẵn), sau đó các hàng cùng nhóm nằm liền nhau; đi một lượt là
          xong. Hợp khi dữ liệu đã có thứ tự hoặc quá nhiều nhóm. Xem <a href="#/lesson/indexing">Index</a>.
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Dùng hàm tổng hợp trong WHERE.</b> <code>WHERE SUM(total) &gt; 100</code> lỗi, vì WHERE chạy khi chưa có nhóm. Chuyển sang
          HAVING.
        </li>
        <li>
          <b>Lọc hàng bằng HAVING.</b> <code>HAVING status = 'paid'</code> (nếu DB cho phép) lọc sau khi đã gộp, tốn công vô ích. Điều kiện trên
          từng hàng nên đặt ở WHERE.
        </li>
        <li>
          <b>SELECT cột không nằm trong GROUP BY.</b> PostgreSQL báo lỗi, trừ khi cột đó phụ thuộc hàm vào khoá chính đã có trong GROUP BY
          (<code>GROUP BY u.id</code> thì được chọn <code>u.name</code>). MySQL từ 5.7.5 bật <code>ONLY_FULL_GROUP_BY</code> nên cũng báo
          lỗi; bản cũ hoặc khi tắt chế độ này thì lặng lẽ trả về một giá trị bất kỳ trong nhóm.
        </li>
        <li>
          <b>AVG và NULL.</b> AVG, SUM, COUNT(cột) bỏ qua NULL. <code>AVG(x)</code> có thể khác <code>SUM(x) / COUNT(*)</code>. Trong
          PostgreSQL, <code>SUM(int) / COUNT(*)</code> còn là phép chia số nguyên (cắt phần lẻ); <code>AVG</code> trả về numeric.
        </li>
        <li>
          <b>Dựa vào thứ tự "tự nhiên" của GROUP BY.</b> MySQL trước 8.0 ngầm sắp xếp theo khoá nhóm; 8.0 bỏ hành vi này. HashAggregate của
          PostgreSQL trả về thứ tự tuỳ ý. Cần thứ tự thì viết ORDER BY.
        </li>
        <li>
          <b>Nhân bản sau JOIN.</b> GROUP BY sau JOIN một-nhiều có thể cộng một giá trị nhiều lần (bài{' '}
          <a href="#/lesson/sql-joins">SQL JOIN</a>).
        </li>
      </ul>

      <h2>Mẹo viết báo cáo</h2>
      <ul>
        <li>
          <b>Nhiều con số trong một lượt quét</b>: <code>COUNT(*) FILTER (WHERE status = 'cancel')</code> (PostgreSQL) hoặc{' '}
          <code>SUM(status = 'cancel')</code> (MySQL) thay vì chạy nhiều câu GROUP BY.
        </li>
        <li>
          <b>
            <code>COUNT(DISTINCT user_id)</code>
          </b>{' '}
          tốn hơn COUNT thường (phải sắp xếp hoặc băm để khử trùng). Trên bảng rất lớn, cân nhắc số gần đúng (HyperLogLog).
        </li>
        <li>
          <b>
            <code>SELECT COUNT(*) FROM bảng_lớn</code> chậm
          </b>
          : PostgreSQL và InnoDB không lưu sẵn số hàng (do MVCC mỗi transaction có thể thấy số khác), nên phải quét. Chỉ cần con số ước lượng
          thì đọc <code>reltuples</code> trong <code>pg_class</code>.
        </li>
        <li>
          <b>Dashboard gọi liên tục</b>: đừng GROUP BY trên hàng chục triệu hàng mỗi lần mở trang. Tổng hợp trước vào bảng theo ngày/giờ
          hoặc <code>MATERIALIZED VIEW</code> và làm mới định kỳ.
        </li>
      </ul>

      <h2>Index giúp GROUP BY thế nào?</h2>
      <p>
        Với <code>WHERE status = 'paid' GROUP BY city</code>, index <code>(status, city)</code> trả các hàng 'paid' <b>đã sắp theo city</b>,
        nên planner có thể dùng GroupAggregate mà không cần Sort. Thêm cả cột tổng vào index (<code>(status, city, total)</code> hoặc{' '}
        <code>INCLUDE (total)</code>) thì có thể thành <i>Index Only Scan</i>, không chạm vào bảng (bài{' '}
        <a href="#/lesson/indexing">Index</a>). Nhưng nếu WHERE khớp phần lớn bảng, Seq Scan + HashAggregate vẫn thường rẻ nhất.
      </p>
      <p>
        HashAggregate cần bộ nhớ tỉ lệ với <b>số nhóm</b>. Vượt <code>work_mem</code> (nhân <code>hash_mem_multiplier</code>), PostgreSQL 13+
        ghi bớt ra đĩa: trong EXPLAIN ANALYZE sẽ thấy <code>Batches</code> lớn hơn 1 và <code>Disk Usage</code>.
      </p>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`EXPLAIN (ANALYZE, BUFFERS)
SELECT city, SUM(total) FROM orders
WHERE status = 'paid'
GROUP BY city HAVING SUM(total) > 150;
--  HashAggregate  (actual rows=1 loops=1)
--    Group Key: city
--    Filter: (sum(total) > 150)          <- HAVING
--    Rows Removed by Filter: 2
--    Batches: 1  Memory Usage: 24kB
--    ->  Seq Scan on orders  (actual rows=5 loops=1)
--          Filter: (status = 'paid'::text)   <- WHERE
--          Rows Removed by Filter: 1

-- Câu báo cáo nào tốn nhất trong production?
SELECT query, calls, mean_exec_time, rows
FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 10;`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'group-by',
  section: 'db',
  order: 502,
  level: 'Fresher',
  title: 'GROUP BY & hàm tổng hợp',
  short: 'GROUP BY',
  summary: 'Chia hàng thành nhóm, tính COUNT, SUM, AVG, rồi lọc nhóm bằng HAVING.',
  code: [
    { name: 'query.sql', lang: 'sql', source: SQL, caption: 'Thứ tự viết khác thứ tự chạy' },
    { name: 'engine', lang: 'go', source: '', variants: ENGINE, caption: 'Database chạy câu lệnh theo thứ tự logic' },
  ],
  inputs: [
    {
      key: 'agg',
      label: 'Hàm tổng hợp',
      type: 'select',
      options: [
        { value: 'count', label: 'COUNT(*): đếm số đơn' },
        { value: 'sum', label: 'SUM(total): tổng tiền' },
        { value: 'avg', label: 'AVG(total): trung bình' },
      ],
    },
    { key: 'having', label: 'Có HAVING', type: 'toggle', hint: 'COUNT ≥ 2 · SUM > 150 · AVG > 70' },
  ],
  defaults: { agg: 'sum', having: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Nhóm HN' },
    { tone: 'net', label: 'Nhóm SG' },
    { tone: 'dns', label: 'Nhóm DN' },
    { tone: 'kernel', label: 'Mệnh đề đang chạy' },
    { tone: 'danger', label: 'Bị WHERE/HAVING loại' },
  ],
};

export default lesson;
