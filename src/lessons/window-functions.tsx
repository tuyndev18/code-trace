import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Fn = 'row_number' | 'rank' | 'dense_rank' | 'sum_rows' | 'sum_range';

interface Row {
  id: number;
  name: string;
  dept: string;
  amount: number;
}

const ROWS: Row[] = [
  { id: 1, name: 'An', dept: 'IT', amount: 300 },
  { id: 2, name: 'Dũng', dept: 'Sales', amount: 400 },
  { id: 3, name: 'Bình', dept: 'IT', amount: 500 },
  { id: 4, name: 'Em', dept: 'Sales', amount: 200 },
  { id: 5, name: 'Chi', dept: 'IT', amount: 300 },
  { id: 6, name: 'Hoa', dept: 'Sales', amount: 400 },
];
const DEPTS = ['IT', 'Sales'];
const DEPT_TONE: Record<string, Tone> = { IT: 'app', Sales: 'net' };

const FN_SQL: Record<Fn, string> = {
  row_number: 'ROW_NUMBER()',
  rank: 'RANK()',
  dense_rank: 'DENSE_RANK()',
  sum_rows: 'SUM(amount)',
  sum_range: 'SUM(amount)',
};
const FRAME_SQL: Record<Fn, string> = {
  row_number: '',
  rank: '',
  dense_rank: '',
  sum_rows: ' ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW',
  sum_range: '',
};
const FN_LINES: Record<Fn, string> = {
  row_number: '@rn',
  rank: '@rank',
  dense_rank: '@dense',
  sum_rows: '@sum',
  sum_range: '@sum',
};
const isSum = (f: Fn) => f === 'sum_rows' || f === 'sum_range';

interface S {
  /** 0 bảng gốc, 1 so sánh với GROUP BY, 2 đã chia partition, 3 đã sắp trong partition, 4 đang tính, 5 ghép lại, 6 lọc */
  phase: number;
  cur: number | null;
  frame: number[];
  values: Record<number, number>;
  calc: string[];
  /** Hàng được tô ở bước lọc */
  pick: number[];
}

const SQL = `SELECT name, dept, amount,
       FN(...) OVER (
         PARTITION BY dept        -- chia nhóm, KHÔNG gộp hàng
         ORDER BY amount DESC     -- thứ tự trong từng nhóm
         [ROWS/RANGE ...]         -- khung: hàng nào được "nhìn thấy"
       ) AS v
FROM sales;
`;

const WINDOW: CodeFile['variants'] = {
  go: {
    file: 'window.go',
    source: `func window(rows []*Row, fn string) []*Row {
	parts := map[string][]*Row{} «part»
	for _, r := range rows { // PARTITION BY dept «part»
		parts[r.Dept] = append(parts[r.Dept], r) «part»
	}
	for _, p := range parts {
		sort.SliceStable(p, func(i, j int) bool { return p[i].Amount > p[j].Amount }) // ORDER BY amount DESC «sort»
		for k, r := range p { // tính cho TỪNG hàng «each»
			tie := k > 0 && p[k-1].Amount == r.Amount «rank,dense»
			switch fn {
			case "ROW_NUMBER": «rn»
				r.V = k + 1 «rn»
			case "RANK": «rank»
				if tie { r.V = p[k-1].V } else { r.V = k + 1 } «rank»
			case "DENSE_RANK": «dense»
				if tie { r.V = p[k-1].V } else if k > 0 { r.V = p[k-1].V + 1 } else { r.V = 1 } «dense»
			default: // SUM(amount) OVER (...) «sum»
				r.V = 0 «sum»
				for _, x := range frameRows(p, k) { r.V += x.Amount } // ROWS: p[0..k]; RANGE: + hàng hoà «sum»
			}
		}
	}
	return rows // vẫn đủ mọi hàng «ret»
}
`,
  },
  node: {
    file: 'window.ts',
    source: `function window(rows: Row[], fn: WindowFn): Row[] {
  const parts = new Map<string, Row[]>(); «part»
  for (const r of rows)                                 // PARTITION BY dept «part»
    parts.set(r.dept, [...(parts.get(r.dept) ?? []), r]); «part»
  for (const p of parts.values()) {
    p.sort((a, b) => b.amount - a.amount);              // ORDER BY amount DESC «sort»
    p.forEach((r, k) => {                               // tính cho TỪNG hàng «each»
      const tie = k > 0 && p[k - 1].amount === r.amount; «rank,dense»
      if (fn === "ROW_NUMBER") «rn»
        r.v = k + 1; «rn»
      else if (fn === "RANK") «rank»
        r.v = tie ? p[k - 1].v : k + 1; «rank»
      else if (fn === "DENSE_RANK") «dense»
        r.v = tie ? p[k - 1].v : k ? p[k - 1].v + 1 : 1; «dense»
      else                                              // SUM(amount) OVER (...) «sum»
        r.v = frameRows(p, k).reduce((s, x) => s + x.amount, 0); // ROWS: p[0..k]; RANGE: + hàng hoà «sum»
    });
  }
  return rows;                                          // vẫn đủ mọi hàng «ret»
}
`,
  },
  java: {
    file: 'Window.java',
    source: `static List<Row> window(List<Row> rows, WindowFn fn) {
  Map<String, List<Row>> parts = rows.stream() «part»
      .collect(groupingBy(Row::dept, LinkedHashMap::new, toList()));   // PARTITION BY dept «part»
  for (List<Row> p : parts.values()) {
    p.sort(comparingInt(Row::amount).reversed());       // ORDER BY amount DESC «sort»
    for (int k = 0; k < p.size(); k++) {                // tính cho TỪNG hàng «each»
      Row r = p.get(k);
      boolean tie = k > 0 && p.get(k - 1).amount() == r.amount(); «rank,dense»
      r.v = switch (fn) {
        case ROW_NUMBER -> k + 1; «rn»
        case RANK -> tie ? p.get(k - 1).v : k + 1; «rank»
        case DENSE_RANK -> tie ? p.get(k - 1).v : (k > 0 ? p.get(k - 1).v + 1 : 1); «dense»
        case SUM ->                                     // SUM(amount) OVER (...) «sum»
            frameRows(p, k).stream().mapToInt(Row::amount).sum(); // ROWS: p[0..k]; RANGE: + hàng hoà «sum»
      };
    }
  }
  return rows;                                          // vẫn đủ mọi hàng «ret»
}
`,
  },
  csharp: {
    file: 'Window.cs',
    source: `static List<Row> Window(List<Row> rows, WindowFn fn) {
    var parts = rows.GroupBy(r => r.Dept);              // PARTITION BY dept «part»
    foreach (var g in parts) {
        var p = g.OrderByDescending(r => r.Amount).ToList(); // ORDER BY amount DESC «sort»
        for (var k = 0; k < p.Count; k++) {             // tính cho TỪNG hàng «each»
            var r = p[k];
            var tie = k > 0 && p[k - 1].Amount == r.Amount; «rank,dense»
            r.V = fn switch {
                WindowFn.RowNumber => k + 1, «rn»
                WindowFn.Rank => tie ? p[k - 1].V : k + 1, «rank»
                WindowFn.DenseRank => tie ? p[k - 1].V : (k > 0 ? p[k - 1].V + 1 : 1), «dense»
                _ =>                                    // SUM(amount) OVER (...) «sum»
                    FrameRows(p, k).Sum(x => x.Amount), // ROWS: p[0..k]; RANGE: + hàng hoà «sum»
            };
        }
    }
    return rows;                                        // vẫn đủ mọi hàng «ret»
}
`,
  },
  rust: {
    file: 'window.rs',
    source: `fn window(rows: &mut [Row], f: WindowFn) {
    let mut parts: BTreeMap<String, Vec<usize>> = BTreeMap::new(); «part»
    for (i, r) in rows.iter().enumerate() {            // PARTITION BY dept «part»
        parts.entry(r.dept.clone()).or_default().push(i); «part»
    }
    for p in parts.values_mut() {
        p.sort_by_key(|&i| Reverse(rows[i].amount));   // ORDER BY amount DESC «sort»
        for k in 0..p.len() {                          // tính cho TỪNG hàng «each»
            let (r, prev) = (p[k], if k > 0 { Some(p[k - 1]) } else { None });
            let tie = prev.is_some_and(|j| rows[j].amount == rows[r].amount); «rank,dense»
            rows[r].v = match f {
                WindowFn::RowNumber => k as i64 + 1, «rn»
                WindowFn::Rank => if tie { rows[prev.unwrap()].v } else { k as i64 + 1 }, «rank»
                WindowFn::DenseRank => match prev { «dense»
                    Some(j) => if tie { rows[j].v } else { rows[j].v + 1 }, None => 1 }, «dense»
                WindowFn::Sum(frame) =>                // SUM(amount) OVER (...) «sum»
                    frame_rows(rows, p, k, frame).map(|j| rows[j].amount).sum(), // ROWS: p[0..k]; RANGE: + hàng hoà «sum»
            };
        }
    }
    // rows vẫn đủ mọi hàng, mỗi hàng có thêm cột v «ret»
}
`,
  },
};

const parseFn = (inputs: Record<string, unknown>): Fn => {
  const f = String(inputs.fn ?? 'rank');
  return (['row_number', 'rank', 'dense_rank', 'sum_rows', 'sum_range'] as string[]).includes(f) ? (f as Fn) : 'rank';
};

/** Các hàng trong partition, đã sắp theo amount giảm dần (ổn định theo id). */
const sortedPart = (dept: string) => ROWS.filter((r) => r.dept === dept).sort((a, b) => b.amount - a.amount || a.id - b.id);

function build(inputs: Record<string, unknown>) {
  const fn = parseFn(inputs);
  const F = FN_SQL[fn];
  const r = recorder<S>({ phase: 0, cur: null, frame: [], values: {}, calc: [], pick: [] });
  const s = r.state;

  r.step({
    title: 'Bảng sales: 6 nhân viên, 2 phòng',
    note: (
      <>
        <p>
          Câu hỏi:{' '}
          {isSum(fn) ? (
            <>
              "doanh số <b>cộng dồn</b> trong từng phòng, từ người bán nhiều nhất trở xuống".
            </>
          ) : (
            <>
              "mỗi nhân viên <b>đứng thứ mấy</b> trong phòng của mình".
            </>
          )}{' '}
          Câu trả lời phải là một con số gắn vào <b>từng hàng</b>, nhưng lại phụ thuộc vào các hàng khác cùng phòng.
        </p>
        <p className="muted">Để ý: An và Chi cùng 300, Dũng và Hoa cùng 400. Các trường hợp hoà này sẽ làm các hàm khác nhau ra kết quả khác nhau.</p>
      </>
    ),
    code: 'query.sql:1-7',
    log: log.app(`${F} OVER (PARTITION BY dept ORDER BY amount DESC${FRAME_SQL[fn]})`),
  });

  const totals = DEPTS.map((d) => ROWS.filter((x) => x.dept === d).reduce((a, b) => a + b.amount, 0));
  r.step(
    {
      title: 'Vì sao không dùng GROUP BY?',
      note: (
        <p>
          <code>GROUP BY dept</code> sẽ <b>gộp</b> mỗi phòng thành 1 hàng: chỉ còn 2 hàng (IT {totals[0]}, Sales {totals[1]}), mất hết tên
          nhân viên (bài <a href="#/lesson/group-by">GROUP BY</a>). Window function cũng chia nhóm, nhưng <b>giữ nguyên cả 6 hàng</b> và chỉ
          thêm một cột mới. Mỗi hàng "nhìn qua cửa sổ" sang các hàng cùng nhóm để tính giá trị của mình.
        </p>
      ),
      code: 'window:@ret',
      log: log.os(`GROUP BY → 2 hàng · window → 6 hàng`),
    },
    () => {
      s.phase = 1;
      s.calc = [`GROUP BY dept → 2 hàng:`, `IT ${totals[0]} · Sales ${totals[1]}`, `Window → vẫn 6 hàng + cột v`];
    },
  );

  r.step(
    {
      title: 'PARTITION BY dept: chia thành 2 cửa sổ',
      note: (
        <p>
          Các hàng được chia theo <code>dept</code> thành hai <b>partition</b>. Hàm window chỉ nhìn thấy các hàng trong partition của chính
          nó: hạng của An chỉ so với người phòng IT, không liên quan phòng Sales. Không có PARTITION BY thì cả bảng là một partition.
        </p>
      ),
      code: 'window:@part',
      log: log.os('partition IT: 3 hàng · Sales: 3 hàng'),
    },
    () => {
      s.phase = 2;
      s.calc = ['IT: An, Bình, Chi', 'Sales: Dũng, Em, Hoa', '(chưa sắp xếp)'];
    },
  );

  r.step(
    {
      title: 'ORDER BY amount DESC: sắp xếp trong từng partition',
      note: (
        <>
          <p>
            Mỗi partition được sắp riêng, người bán nhiều nhất lên đầu. Thứ tự này quyết định "hàng trước" và "hàng sau", thứ mà ROW_NUMBER,
            RANK hay tổng cộng dồn cần.
          </p>
          <p className="muted">
            An và Chi hoà 300. SQL không hứa ai đứng trước. Ở đây An (id nhỏ hơn) đứng trước, nhưng trên database thật thứ tự giữa hai người
            hoà có thể đổi giữa các lần chạy. Thêm cột phá hoà (<code>ORDER BY amount DESC, id</code>) nếu cần kết quả ổn định.
          </p>
        </>
      ),
      code: 'window:@sort',
      log: log.os('sort mỗi partition theo amount DESC'),
    },
    () => {
      s.phase = 3;
      s.calc = DEPTS.map((d) => `${d}: ${sortedPart(d).map((x) => x.amount).join(' ≥ ')}`);
    },
  );

  const fnNote: Record<Fn, ReactNode> = {
    row_number: (
      <>
        <b>ROW_NUMBER()</b> đánh số 1, 2, 3… theo thứ tự, không quan tâm hoà: hai người cùng 300 vẫn nhận 2 và 3.
      </>
    ),
    rank: (
      <>
        <b>RANK()</b>: người hoà nhận cùng hạng, và hạng sau <b>nhảy cóc</b> (1, 1, 3) như bảng xếp hạng thể thao.
      </>
    ),
    dense_rank: (
      <>
        <b>DENSE_RANK()</b>: người hoà cùng hạng, hạng sau <b>không nhảy</b> (1, 1, 2).
      </>
    ),
    sum_rows: (
      <>
        <b>SUM(amount)</b> với khung <code>ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW</code>: cộng từ hàng đầu partition tới{' '}
        <b>đúng hàng hiện tại</b>. Đó là tổng cộng dồn (running total).
      </>
    ),
    sum_range: (
      <>
        <b>SUM(amount)</b> có ORDER BY nhưng không ghi khung, nên dùng khung <b>mặc định</b>:{' '}
        <code>RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW</code>. RANGE tính theo <i>giá trị</i>, nên các hàng hoà với hàng hiện tại
        (peer) cũng nằm trong khung. Đây là cái bẫy hay gặp.
      </>
    ),
  };

  r.step(
    {
      title: `Hàm ${F}: mỗi hàng tính từ cửa sổ của nó`,
      note: (
        <p>
          {fnNote[fn]} Bây giờ đi qua từng hàng. Khung viền đứt nét cho biết hàng nào đang được nhìn tới khi tính giá trị của hàng hiện tại.
        </p>
      ),
      code: `window:@each,${FN_LINES[fn]}`,
    },
    () => {
      s.phase = 4;
      s.calc = [];
    },
  );

  for (const d of DEPTS) {
    const P = sortedPart(d);
    P.forEach((row, k) => {
      const prev = k > 0 ? P[k - 1] : null;
      const tie = !!prev && prev.amount === row.amount;
      let v = 0;
      let frame: number[] = [];
      let calc: string[] = [];
      let note: ReactNode = null;
      if (fn === 'row_number') {
        v = k + 1;
        frame = [row.id];
        calc = [`vị trí trong partition = ${k + 1}`, `ROW_NUMBER = ${v}`];
        note = tie ? (
          <p>
            {row.name} hoà với {prev!.name} ({row.amount}), nhưng ROW_NUMBER không quan tâm: cứ đếm tiếp, ra {v}. Hai lần chạy khác nhau có thể
            đổi chỗ {prev!.name} và {row.name}.
          </p>
        ) : (
          <p>
            {row.name} đứng thứ {k + 1} trong partition {d}, nên ROW_NUMBER = {v}.
          </p>
        );
      } else if (fn === 'rank' || fn === 'dense_rank') {
        const pv = prev ? s.values[prev.id] : 0;
        v = k === 0 ? 1 : tie ? pv : fn === 'rank' ? k + 1 : pv + 1;
        frame = prev ? [prev.id, row.id] : [row.id];
        calc = !prev
          ? ['hàng đầu partition', `${fn === 'rank' ? 'RANK' : 'DENSE_RANK'} = 1`]
          : tie
            ? [`${row.amount} = ${prev.amount} (hoà với ${prev.name})`, `giữ hạng ${pv}`]
            : fn === 'rank'
              ? [`${row.amount} < ${prev.amount}: không hoà`, `RANK = vị trí = ${k + 1}`]
              : [`${row.amount} < ${prev.amount}: không hoà`, `DENSE_RANK = ${pv} + 1 = ${v}`];
        note = !prev ? (
          <p>
            {row.name} đứng đầu partition {d}, hạng 1.
          </p>
        ) : tie ? (
          <p>
            {row.name} có {row.amount}, bằng {prev.name} ngay phía trên. Hai người là <b>peer</b> (hoà theo ORDER BY), nên nhận cùng hạng {pv}.
          </p>
        ) : fn === 'rank' ? (
          <p>
            {row.name} ({row.amount}) thấp hơn {prev.name}. RANK = vị trí của hàng = {k + 1}
            {k + 1 !== pv + 1 ? `, không phải ${pv + 1}: vì có hai người hoà phía trên nên hạng ${pv + 1} bị bỏ qua.` : '.'}
          </p>
        ) : (
          <p>
            {row.name} ({row.amount}) thấp hơn {prev.name}. DENSE_RANK chỉ cộng thêm 1 vào hạng trước: {pv} + 1 = {v}
            {k + 1 !== v ? `, dù đây là hàng thứ ${k + 1}.` : '.'}
          </p>
        );
      } else {
        let end = k;
        if (fn === 'sum_range') while (end + 1 < P.length && P[end + 1].amount === row.amount) end++;
        const fr = P.slice(0, end + 1);
        frame = fr.map((x) => x.id);
        v = fr.reduce((a, b) => a + b.amount, 0);
        calc = [`khung: ${fr.map((x) => x.name).join(', ')}`, `${fr.map((x) => x.amount).join(' + ')} = ${v}`];
        note =
          fn === 'sum_range' && end > k ? (
            <p>
              Khung RANGE kéo tới <b>hàng hoà cuối cùng</b>: {P[end].name} cũng có {row.amount} nên được tính vào tổng của {row.name}, dù đứng
              sau. Kết quả {v}, không phải {P.slice(0, k + 1).reduce((a, b) => a + b.amount, 0)} như ta tưởng.
            </p>
          ) : fn === 'sum_range' && tie ? (
            <p>
              {row.name} hoà với {prev!.name}, nên có cùng khung và cùng tổng {v}. Với RANGE, các peer luôn nhận cùng giá trị.
            </p>
          ) : k === 0 ? (
            <p>
              Hàng đầu partition {d}: khung chỉ có chính {row.name}, tổng = {v}.
              {d !== DEPTS[0] && ' Sang partition mới nên tổng bắt đầu lại từ 0.'}
            </p>
          ) : (
            <p>
              Khung mở rộng thêm một hàng: tổng của {row.name} = tổng trước + {row.amount} = {v}.
            </p>
          );
      }
      const val = v;
      r.step(
        {
          title: `${d} · ${row.name} (${row.amount}): v = ${val}`,
          note: (
            <>
              {k === 0 && d !== DEPTS[0] && !isSum(fn) && <p>Sang partition {d}: bộ đếm hạng bắt đầu lại từ 1.</p>}
              {note}
            </>
          ),
          code: `window:@each,${FN_LINES[fn]}`,
          log: log.app(`${row.name}: v = ${val}`),
        },
        () => {
          s.cur = row.id;
          s.frame = frame;
          s.values[row.id] = val;
          s.calc = calc;
        },
      );
    });
  }

  r.step(
    {
      title: 'Kết quả: vẫn đủ 6 hàng, thêm cột v',
      note: (
        <p>
          Mỗi hàng giữ nguyên các cột gốc và có thêm <code>v</code>. Bảng kết quả bên phải hiện theo thứ tự id gốc: window function{' '}
          <b>không</b> sắp xếp đầu ra. ORDER BY bên trong OVER(...) chỉ dùng để tính v; muốn kết quả có thứ tự thì thêm ORDER BY ở cuối câu.
        </p>
      ),
      code: 'window:@ret',
      log: log.ok('6 hàng vào, 6 hàng ra'),
    },
    () => {
      s.phase = 5;
      s.cur = null;
      s.frame = [];
      s.calc = [];
    },
  );

  const pick = isSum(fn) ? ROWS.filter((x) => s.values[x.id] <= 800) : ROWS.filter((x) => s.values[x.id] === 1);
  const cond = isSum(fn) ? 'v <= 800' : 'v = 1';
  r.step(
    {
      title: `Lọc theo v: phải bọc trong subquery (${cond})`,
      note: (
        <>
          <p>
            Window function chạy <b>sau</b> WHERE, GROUP BY và HAVING (ngay trước ORDER BY cuối), nên <code>WHERE {cond}</code> trong cùng câu sẽ
            lỗi. Cách làm: tính v trong subquery (hoặc CTE) rồi lọc ở ngoài:{' '}
            <code>SELECT * FROM (…) t WHERE {cond}</code>.
          </p>
          <p>
            {isSum(fn)
              ? `Ở đây giữ được ${pick.length} hàng: ${pick.map((x) => x.name).join(', ')}.`
              : `Đây là mẫu "top 1 mỗi nhóm" rất hay dùng. Với ${F} giữ được ${pick.length} hàng: ${pick.map((x) => x.name).join(', ')}.`}
            {fn === 'rank' || fn === 'dense_rank' ? ' Người hoà hạng 1 đều được giữ; với ROW_NUMBER chỉ đúng một người mỗi phòng.' : ''}
          </p>
        </>
      ),
      code: 'query.sql:1-7',
      log: log.ok(`${cond} → ${pick.length} hàng`),
    },
    () => {
      s.phase = 6;
      s.pick = pick.map((x) => x.id);
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <p>
          PARTITION BY chia nhóm mà không gộp, ORDER BY xếp thứ tự trong nhóm, khung quyết định hàng nào được nhìn thấy. Thử đổi <b>Hàm</b> ở
          tab Thử nghiệm: so RANK với DENSE_RANK ở phòng Sales, và so hai kiểu SUM ở phòng IT để thấy khung RANGE mặc định làm An và Chi cùng
          ra 1100.
        </p>
      ),
      code: 'query.sql:2-6',
    },
    () => {
      s.phase = 7;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TW = 190; // rộng token
const VW = 62; // ô giá trị
const TH = 30;
const PX = 318;
const PW = 340;
const PY0 = [74, 290];
const PH = 196;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const fn = parseFn(inputs);

  const pos = (row: Row): [number, number] => {
    const i = ROWS.indexOf(row);
    if (s.phase < 2 || s.phase >= 5) return [20, 92 + i * 40];
    const di = DEPTS.indexOf(row.dept);
    const list = s.phase >= 3 ? sortedPart(row.dept) : ROWS.filter((x) => x.dept === row.dept);
    const k = list.indexOf(row);
    return [PX + 22, PY0[di] + 52 + k * 40];
  };

  // khung (frame) bao các hàng đang được nhìn tới
  let bracket: { x: number; y: number; h: number } | null = null;
  if (s.frame.length && s.phase === 4) {
    const ys = s.frame.map((id) => pos(ROWS.find((x) => x.id === id)!)[1]);
    const y1 = Math.min(...ys) - 5;
    const y2 = Math.max(...ys) + TH + 5;
    bracket = { x: PX + 14, y: y1, h: y2 - y1 };
  }

  const sqlText = `SELECT name, dept, amount, ${FN_SQL[fn]} OVER (PARTITION BY dept ORDER BY amount DESC${FRAME_SQL[fn]}) AS v FROM sales`;

  const parts = [
    { key: 'p', label: 'PARTITION BY dept', desc: 'chia nhóm, không gộp', on: s.phase === 2 },
    { key: 'o', label: 'ORDER BY amount DESC', desc: 'thứ tự trong nhóm', on: s.phase === 3 },
    {
      key: 'f',
      label: fn === 'sum_rows' ? 'ROWS … CURRENT ROW' : fn === 'sum_range' ? 'RANGE (mặc định)' : 'khung (không dùng)',
      desc: isSum(fn) ? 'hàng nào được cộng' : 'hàm xếp hạng bỏ qua khung',
      on: s.phase === 4,
    },
  ];

  return (
    <Stage label="Mô phỏng window function">
      <Html x={20} y={8} w={920} h={54}>
        <div className="minitable tone-kernel" style={{ padding: '5px 10px', fontFamily: 'var(--mono)', fontSize: 12.5, lineHeight: 1.45 }}>
          {sqlText}
        </div>
      </Html>

      {s.phase < 2 || s.phase >= 5 ? (
        <Label x={20} y={84} size={15} weight={600}>
          {s.phase >= 5 ? 'Đầu ra (thứ tự gốc)' : 'Bảng sales'}
        </Label>
      ) : (
        <Html x={20} y={84} w={280} h={190}>
          <div className="minitable tone-muted" style={{ padding: '6px 10px' }}>
            <div style={{ fontSize: 15, marginBottom: 4 }}>Ba phần của OVER (…)</div>
            {parts.map((p) => (
              <div
                key={p.key}
                style={{
                  padding: '3px 6px',
                  borderRadius: 6,
                  marginBottom: 3,
                  background: p.on ? 'color-mix(in srgb, var(--c-kernel) 30%, transparent)' : 'transparent',
                }}
              >
                <div style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>{p.label}</div>
                <div style={{ fontSize: 13, color: 'var(--muted)' }}>{p.desc}</div>
              </div>
            ))}
          </div>
        </Html>
      )}

      {s.phase >= 5 && (
        <Html x={PX} y={74} w={PW} h={300}>
          <div className="minitable tone-kernel" style={{ padding: '8px 12px' }}>
            {s.phase === 5 ? (
              <>
                <div style={{ fontSize: 16, marginBottom: 6 }}>Số hàng</div>
                <div style={{ fontSize: 15, lineHeight: 1.7 }}>
                  GROUP BY dept: <b>2</b> hàng (mất tên từng người)
                  <br />
                  Window function: <b>6</b> hàng + cột v
                </div>
                <div style={{ fontSize: 13.5, color: 'var(--muted)', marginTop: 8 }}>
                  ORDER BY trong OVER(…) chỉ để tính v, không sắp xếp đầu ra.
                </div>
              </>
            ) : (
              <>
                <div style={{ fontSize: 16, marginBottom: 6 }}>Lọc theo v: bọc trong subquery</div>
                <pre style={{ margin: 0, fontFamily: 'var(--mono)', fontSize: 12.5, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
                  {`SELECT * FROM (
  SELECT name, dept, amount,
    ${FN_SQL[fn]} OVER (...) AS v
  FROM sales
) t
WHERE ${isSum(fn) ? 'v <= 800' : 'v = 1'};`}
                </pre>
                <div style={{ fontSize: 13.5, color: 'var(--muted)', marginTop: 8 }}>
                  WHERE chạy trước window function, nên không lọc v trực tiếp được.
                </div>
              </>
            )}
          </div>
        </Html>
      )}

      {s.phase < 5 && DEPTS.map((d, di) => (
        <Box
          key={d}
          x={PX}
          y={PY0[di]}
          w={PW}
          h={PH}
          title={`Partition ${d}`}
          sub={s.phase >= 3 && s.phase < 5 ? 'sắp theo amount ↓' : `dept = '${d}'`}
          tone={DEPT_TONE[d]}
          dashed={s.phase < 2 || s.phase >= 5}
          dim={s.phase < 2 || s.phase >= 5}
          active={s.cur !== null && ROWS.find((x) => x.id === s.cur)?.dept === d}
        />
      ))}

      {bracket && (
        <g className="tone-kernel">
          <rect
            x={bracket.x}
            y={bracket.y}
            width={TW + VW + 16}
            height={bracket.h}
            rx={8}
            style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2, strokeDasharray: '6 4', transition: 'all var(--dur)' }}
          />
          <text x={bracket.x + TW + VW + 22} y={bracket.y + 16} fontSize={13} style={{ fill: 'var(--tone)' }}>
            khung
          </text>
        </g>
      )}

      {ROWS.map((row) => {
        const [x, y] = pos(row);
        const v = s.values[row.id];
        const cur = s.cur === row.id;
        const picked = s.phase === 6 && s.pick.includes(row.id);
        const faded = s.phase === 6 && !picked;
        return (
          <Mover key={row.id} x={x} y={y}>
            <g className={`tone-${DEPT_TONE[row.dept]}`} opacity={faded ? 0.4 : 1}>
              <rect
                width={TW}
                height={TH}
                rx={7}
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: cur || picked ? 3 : 1.4 }}
              />
              <text x={10} y={20} fontSize={13} className="mono" style={{ whiteSpace: "pre" }}>
                {row.name.padEnd(5, ' ')} {row.dept.padEnd(5, ' ')} {String(row.amount).padStart(3, ' ')}
              </text>
            </g>
            <g className={`tone-${v !== undefined ? 'ok' : 'muted'}`} opacity={faded ? 0.4 : 1}>
              <rect
                x={TW + 6}
                width={VW}
                height={TH}
                rx={7}
                style={{
                  fill: v !== undefined ? 'var(--tone-bg)' : 'transparent',
                  stroke: 'var(--tone)',
                  strokeDasharray: v !== undefined ? undefined : '4 3',
                  strokeWidth: cur ? 2.5 : 1.3,
                }}
              />
              <text x={TW + 6 + VW / 2} y={20} fontSize={13} textAnchor="middle" fontWeight={700} className="mono">
                {v !== undefined ? v : 'v?'}
              </text>
            </g>
          </Mover>
        );
      })}

      {/* Bảng tính / kết quả bên phải */}
      {s.phase < 5 ? (
        <Html x={680} y={74} w={260} h={196}>
          <div className="minitable tone-kernel" style={{ padding: '8px 12px', minHeight: 120 }}>
            <div style={{ fontSize: 15, marginBottom: 6 }}>
              {s.phase === 4 && s.cur !== null ? `Đang tính cho ${ROWS.find((x) => x.id === s.cur)!.name}` : 'Ghi chú'}
            </div>
            {s.calc.length === 0 && <div style={{ color: 'var(--muted)', fontSize: 14 }}>(chưa tính gì)</div>}
            {s.calc.map((c, i) => (
              <div
                key={i}
                style={{
                  fontFamily: 'var(--mono)',
                  fontSize: 12.5,
                  marginBottom: 4,
                  whiteSpace: 'normal',
                  fontWeight: i === s.calc.length - 1 && s.phase === 4 ? 700 : 400,
                }}
              >
                {c}
              </div>
            ))}
          </div>
        </Html>
      ) : null}

      <Html x={680} y={s.phase < 5 ? 290 : 74} w={260} h={220}>
        <MiniTable
          title={`Đầu ra: ${Object.keys(s.values).length}/6 hàng có v`}
          tone="ok"
          head={['name', 'dept', 'amount', 'v']}
          rows={ROWS.map((x) => [x.name, x.dept, x.amount, s.values[x.id] ?? '·'])}
          highlight={
            s.phase === 6
              ? ROWS.map((x, i) => (s.pick.includes(x.id) ? i : -1)).filter((i) => i >= 0)
              : s.cur !== null
                ? [ROWS.findIndex((x) => x.id === s.cur)]
                : []
          }
        />
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần window function?</h2>
      <p>
        Nhiều câu hỏi cần giá trị <i>theo nhóm</i> nhưng vẫn muốn giữ <i>từng hàng</i>: xếp hạng trong nhóm, tổng cộng dồn theo ngày, so sánh với
        hàng trước (<code>LAG</code>), phần trăm trên tổng nhóm. GROUP BY gộp mất hàng; tự JOIN bảng với chính nó thì vừa khó đọc vừa chậm.
        Window function giải quyết gọn trong một câu.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          <b>PARTITION BY</b> chia hàng thành các nhóm độc lập (giống GROUP BY nhưng không gộp).
        </li>
        <li>
          <b>ORDER BY</b> sắp các hàng trong từng nhóm.
        </li>
        <li>
          <b>Khung (frame)</b> chọn ra tập hàng mà hàm nhìn thấy khi tính cho hàng hiện tại: <code>ROWS</code> đếm theo vị trí,{' '}
          <code>RANGE</code> theo giá trị (gồm cả hàng hoà).
        </li>
        <li>Hàm chạy cho từng hàng trên khung của nó, kết quả thành một cột mới.</li>
      </ol>
      <p>
        Bên trong, database thường sắp xếp theo (PARTITION BY, ORDER BY) rồi đi một lượt, giữ trạng thái chạy (bộ đếm, tổng). Nếu có index trên
        đúng các cột đó, bước sắp xếp được bỏ qua (bài <a href="#/lesson/indexing">Index</a>).
      </p>

      <h2>So sánh các hàm xếp hạng</h2>
      <table>
        <thead>
          <tr>
            <th>amount</th>
            <th>ROW_NUMBER</th>
            <th>RANK</th>
            <th>DENSE_RANK</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>400</td>
            <td>1</td>
            <td>1</td>
            <td>1</td>
          </tr>
          <tr>
            <td>400</td>
            <td>2</td>
            <td>1</td>
            <td>1</td>
          </tr>
          <tr>
            <td>200</td>
            <td>3</td>
            <td>3</td>
            <td>2</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Khung mặc định là RANGE.</b> Có ORDER BY trong OVER thì khung mặc định là{' '}
          <code>RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW</code>, nên <code>SUM(x) OVER (ORDER BY d)</code> cộng luôn các hàng cùng
          giá trị d. Không có ORDER BY thì khung là <i>cả partition</i> (mọi hàng nhận cùng một tổng). Muốn cộng dồn đúng từng hàng, ghi rõ{' '}
          <code>ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW</code>. Các hàm xếp hạng (ROW_NUMBER, RANK…) bỏ qua khung.
        </li>
        <li>
          <b>Lọc trong WHERE.</b> <code>WHERE ROW_NUMBER() OVER (…) = 1</code> lỗi vì window chạy sau WHERE. Dùng subquery/CTE (một số DB có{' '}
          <code>QUALIFY</code>).
        </li>
        <li>
          <b>ROW_NUMBER với dữ liệu hoà.</b> Không có cột phá hoà thì kết quả không ổn định giữa các lần chạy, phân trang có thể lặp/mất hàng.
        </li>
        <li>
          <b>Nghĩ ORDER BY trong OVER sắp xếp đầu ra.</b> Không. Đầu ra chỉ có thứ tự khi có ORDER BY ở cuối câu.
        </li>
      </ul>

      <h2>Ví dụ thực tế</h2>
      <pre>
        <code>{`-- Đơn hàng mới nhất của mỗi user
SELECT * FROM (
  SELECT o.*, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY created_at DESC, id DESC) AS rn
  FROM orders o
) t WHERE rn = 1;

-- Doanh thu theo ngày + cộng dồn trong tháng
SELECT day, revenue,
       SUM(revenue) OVER (PARTITION BY date_trunc('month', day)
                          ORDER BY day ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS mtd
FROM daily_revenue;

-- So với tổng nhóm, so với hàng trước
SELECT name, dept, amount,
       round(100.0 * amount / SUM(amount) OVER (PARTITION BY dept), 1) AS pct,
       amount - LAG(amount) OVER (PARTITION BY dept ORDER BY amount DESC) AS gap
FROM sales;`}</code>
      </pre>

      <h2>Hiệu năng trong production</h2>
      <p>
        Window function cần dữ liệu đã sắp theo <code>(PARTITION BY, ORDER BY)</code>. Không có index phù hợp, database phải Sort toàn bộ
        hàng khớp WHERE, có thể tràn ra đĩa khi vượt <code>work_mem</code> (<code>Sort Method: external merge</code>). Ví dụ "đơn mới nhất
        của mỗi user" nên có index <code>(user_id, created_at DESC)</code>.
      </p>
      <pre>
        <code>{`EXPLAIN (ANALYZE, BUFFERS)
SELECT name, dept, amount,
       RANK() OVER (PARTITION BY dept ORDER BY amount DESC) AS v
FROM sales;
--  WindowAgg  (actual rows=6 loops=1)
--    ->  Sort  (actual rows=6 loops=1)
--          Sort Key: dept, amount DESC
--          Sort Method: quicksort  Memory: 25kB
--          ->  Seq Scan on sales  (actual rows=6 loops=1)`}</code>
      </pre>
      <ul>
        <li>
          <b>Top-N mỗi nhóm khi số nhóm ít mà mỗi nhóm rất nhiều hàng</b>: <code>ROW_NUMBER()</code> vẫn phải đọc mọi hàng. Thay bằng{' '}
          <code>LATERAL (… ORDER BY created_at DESC LIMIT 3)</code> trên index <code>(user_id, created_at DESC)</code>: mỗi user chỉ đọc vài
          mục index. PostgreSQL còn có <code>DISTINCT ON (user_id)</code> cho top-1. Từ PostgreSQL 15, lọc <code>rn &lt;= N</code> ở ngoài có
          thể giúp WindowAgg dừng sớm.
        </li>
        <li>
          <b>Phân trang bằng ROW_NUMBER hay OFFSET</b> vẫn phải tính hết các trang trước. Trang sâu thì dùng keyset pagination (
          <code>WHERE (created_at, id) &lt; (…) ORDER BY created_at DESC, id DESC LIMIT 20</code>).
        </li>
        <li>
          <b>MySQL</b> chỉ có window function từ 8.0; MariaDB từ 10.2.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'window-functions',
  section: 'db',
  order: 504,
  level: 'Junior',
  title: 'Window function',
  short: 'Window function',
  summary: 'ROW_NUMBER, RANK, SUM OVER: tính toán trên một cửa sổ hàng mà không gộp mất hàng.',
  code: [
    { name: 'query.sql', lang: 'sql', source: SQL, caption: 'Cấu trúc một window function' },
    { name: 'window', lang: 'go', source: '', variants: WINDOW, caption: 'Database tính window function thế nào (đơn giản hoá)' },
  ],
  inputs: [
    {
      key: 'fn',
      label: 'Hàm',
      type: 'select',
      options: [
        { value: 'row_number', label: 'ROW_NUMBER(): đánh số liên tục' },
        { value: 'rank', label: 'RANK(): hoà cùng hạng, nhảy cóc' },
        { value: 'dense_rank', label: 'DENSE_RANK(): hoà cùng hạng, không nhảy' },
        { value: 'sum_rows', label: 'SUM cộng dồn (ROWS)' },
        { value: 'sum_range', label: 'SUM cộng dồn (khung mặc định RANGE)' },
      ],
    },
  ],
  defaults: { fn: 'rank' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Partition IT' },
    { tone: 'net', label: 'Partition Sales' },
    { tone: 'kernel', label: 'Khung đang xét / mệnh đề đang chạy' },
    { tone: 'ok', label: 'Giá trị v đã tính' },
  ],
};

export default lesson;
