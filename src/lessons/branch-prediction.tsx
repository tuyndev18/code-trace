import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Pred = 'static-t' | 'static-nt' | '1bit' | '2bit';

interface S {
  hist: { actual: boolean; guess: boolean }[];
  pending: boolean | null;
  ctr: number;
  ctrFrom: number;
  pipe: { ex: string; id: string; iff: string; path: 'T' | 'N' | null; flush: boolean; fixed: boolean };
  correct: number;
  lost: number;
  compare: boolean;
}

const PATTERNS: Record<string, { label: string; kind: 'loop' | 'if'; seq: boolean[]; data?: number[]; tPath: string; nPath: string }> = {
  loop: {
    label: 'Vòng lặp 4 lần, chạy 3 lượt',
    kind: 'loop',
    seq: [1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0].map(Boolean),
    tPath: 'sum += a[i]',
    nPath: 'j++',
  },
  sorted: {
    label: 'if (x >= 128) trên mảng đã sắp xếp',
    kind: 'if',
    data: [12, 40, 77, 90, 101, 120, 130, 155, 170, 200, 230, 250],
    seq: [],
    tPath: 'sum += x',
    nPath: 'x kế tiếp',
  },
  random: {
    label: 'if (x >= 128) trên mảng ngẫu nhiên',
    kind: 'if',
    data: [200, 77, 155, 230, 12, 101, 40, 170, 120, 250, 130, 90],
    seq: [],
    tPath: 'sum += x',
    nPath: 'x kế tiếp',
  },
};
for (const p of Object.values(PATTERNS)) if (p.data) p.seq = p.data.map((x) => x >= 128);

const PRED_NAME: Record<Pred, string> = {
  'static-t': 'Tĩnh: luôn đoán Taken',
  'static-nt': 'Tĩnh: luôn đoán Not taken',
  '1bit': '1-bit: lặp lại lần trước',
  '2bit': '2-bit saturating counter',
};
const PENALTY = 2;
const SHORT: Record<Pred, string> = { 'static-t': 'Luôn Taken', 'static-nt': 'Luôn Not taken', '1bit': '1-bit', '2bit': '2-bit counter' };

const initCtr = (p: Pred) => (p === '2bit' ? 2 : p === '1bit' ? 1 : 0);
function predict(p: Pred, c: number) {
  if (p === 'static-t') return true;
  if (p === 'static-nt') return false;
  if (p === '1bit') return c === 1;
  return c >= 2;
}
function update(p: Pred, c: number, taken: boolean) {
  if (p === '1bit') return taken ? 1 : 0;
  if (p === '2bit') return taken ? Math.min(3, c + 1) : Math.max(0, c - 1);
  return c;
}
function simulate(p: Pred, seq: boolean[]) {
  let c = initCtr(p);
  let ok = 0;
  for (const t of seq) {
    if (predict(p, c) === t) ok++;
    c = update(p, c, t);
  }
  return ok;
}

const BRANCH: CodeFile['variants'] = {
  go: {
    file: 'branch.go',
    source: `// branch.go: hai kiểu nhánh
// (A) Nhánh cuối vòng lặp: vòng trong 4 lần, chạy 3 lượt
func loopSum(a [4]int) (sum int) {
	for j := 0; j < 3; j++ { «loop»
		for i := 0; i < 4; i++ { «loop»
			sum += a[i] «loop»
		} // ← nhánh: i < 4 ? quay lại (T) : thoát (N) «loop,loopbr»
	} «loop»
	return sum
}

// (B) Nhánh if phụ thuộc dữ liệu
func sumBig(data []int) (sum int) {
	for _, x := range data { // data đã sắp xếp hoặc ngẫu nhiên «data»
		if x >= 128 { // ← nhánh: vào thân if (T) hay bỏ qua (N) «data,ifbr»
			sum += x «data»
		} «data»
	} «data»
	return sum
}
`,
  },
  node: {
    file: 'branch.ts',
    source: `// branch.ts: hai kiểu nhánh (Node.js)
// (A) Nhánh cuối vòng lặp: vòng trong 4 lần, chạy 3 lượt
function loopSum(a: number[]): number {
  let sum = 0;
  for (let j = 0; j < 3; j++) { «loop»
    for (let i = 0; i < 4; i++) { «loop»
      sum += a[i]; «loop»
    } // ← nhánh: i < 4 ? quay lại (T) : thoát (N) «loop,loopbr»
  } «loop»
  return sum;
}

// (B) Nhánh if phụ thuộc dữ liệu
function sumBig(data: Int32Array): number {
  let sum = 0;
  for (const x of data) { // data đã sắp xếp hoặc ngẫu nhiên «data»
    if (x >= 128) {       // ← nhánh: vào thân if (T) hay bỏ qua (N) «data,ifbr»
      sum += x; «data»
    } «data»
  } «data»
  return sum;
}
`,
  },
  java: {
    file: 'Branch.java',
    source: `// Branch.java: hai kiểu nhánh (Java 21)
class Branch {
    // (A) Nhánh cuối vòng lặp: vòng trong 4 lần, chạy 3 lượt
    static int loopSum(int[] a) {
        int sum = 0;
        for (int j = 0; j < 3; j++) { «loop»
            for (int i = 0; i < 4; i++) { «loop»
                sum += a[i]; «loop»
            } // ← nhánh: i < 4 ? quay lại (T) : thoát (N) «loop,loopbr»
        } «loop»
        return sum;
    }

    // (B) Nhánh if phụ thuộc dữ liệu
    static long sumBig(int[] data) {
        long sum = 0;
        for (int x : data) {      // data đã sắp xếp hoặc ngẫu nhiên «data»
            if (x >= 128) {       // ← nhánh: vào thân if (T) hay bỏ qua (N) «data,ifbr»
                sum += x; «data»
            } «data»
        } «data»
        return sum;
    }
}
`,
  },
  csharp: {
    file: 'Branch.cs',
    source: `// Branch.cs: hai kiểu nhánh (.NET 8)
static class Branch
{
    // (A) Nhánh cuối vòng lặp: vòng trong 4 lần, chạy 3 lượt
    public static int LoopSum(int[] a)
    {
        int sum = 0;
        for (int j = 0; j < 3; j++) «loop»
            for (int i = 0; i < 4; i++) «loop»
            { «loop»
                sum += a[i]; «loop»
            } // ← nhánh: i < 4 ? quay lại (T) : thoát (N) «loop,loopbr»
        return sum;
    }

    // (B) Nhánh if phụ thuộc dữ liệu
    public static long SumBig(int[] data)
    {
        long sum = 0;
        foreach (int x in data)   // data đã sắp xếp hoặc ngẫu nhiên «data»
            if (x >= 128)         // ← nhánh: vào thân if (T) hay bỏ qua (N) «data,ifbr»
                sum += x; «data»
        return sum;
    }
}
`,
  },
  rust: {
    file: 'branch.rs',
    source: `// branch.rs: hai kiểu nhánh
// (A) Nhánh cuối vòng lặp: vòng trong 4 lần, chạy 3 lượt
fn loop_sum(a: &[i32; 4]) -> i32 {
    let mut sum = 0;
    for _j in 0..3 { «loop»
        for i in 0..4 { «loop»
            sum += a[i]; «loop»
        } // ← nhánh: i < 4 ? quay lại (T) : thoát (N) «loop,loopbr»
    } «loop»
    sum
}

// (B) Nhánh if phụ thuộc dữ liệu
fn sum_big(data: &[u8]) -> u64 {
    let mut sum = 0;
    for &x in data {      // data đã sắp xếp hoặc ngẫu nhiên «data»
        if x >= 128 {     // ← nhánh: vào thân if (T) hay bỏ qua (N) «data,ifbr»
            sum += x as u64; «data»
        } «data»
    } «data»
    sum
}
`,
  },
};

const PREDICTOR: CodeFile['variants'] = {
  go: {
    file: 'predictor.go',
    source: `// predictor.go: bộ đếm 2 bit và vòng mô phỏng
type Predictor interface {
	Predict() bool
	Update(taken bool)
}

// 0: chắc chắn N · 1: hơi N · 2: hơi T · 3: chắc chắn T
type TwoBitCounter struct{ c int } «counter»

func NewTwoBitCounter() *TwoBitCounter { return &TwoBitCounter{c: 2} } «counter»

func (p *TwoBitCounter) Predict() bool { return p.c >= 2 } // 2, 3 → đoán Taken «counter»

func (p *TwoBitCounter) Update(taken bool) {
	if taken {
		p.c = min(3, p.c+1)
	} else {
		p.c = max(0, p.c-1)
	}
}

func run(outcomes []bool, p Predictor, penalty int) int { «run»
	lost := 0
	for _, taken := range outcomes {
		guess := p.Predict() // đoán ngay ở tầng IF «guess»
		// ... CPU nạp lệnh theo hướng đoán, không chờ ...
		if guess != taken { // kết quả thật có ở tầng EX «miss»
			lost += penalty // xả (flush) các lệnh nạp nhầm «miss»
		}
		p.Update(taken) // học từ kết quả thật «update»
	}
	return lost «ret»
}
`,
  },
  node: {
    file: 'predictor.ts',
    source: `// predictor.ts: bộ đếm 2 bit và vòng mô phỏng (Node.js)
interface Predictor {
  predict(): boolean;
  update(taken: boolean): void;
}

// 0: chắc chắn N · 1: hơi N · 2: hơi T · 3: chắc chắn T
class TwoBitCounter implements Predictor { «counter»
  private c = 2; «counter»
  predict() { return this.c >= 2; } // 2, 3 → đoán Taken «counter»
  update(taken: boolean) {
    this.c = taken ? Math.min(3, this.c + 1) : Math.max(0, this.c - 1);
  }
}

function run(outcomes: boolean[], p: Predictor, penalty = 2): number { «run»
  let lost = 0;
  for (const taken of outcomes) {
    const guess = p.predict();   // đoán ngay ở tầng IF «guess»
    // ... CPU nạp lệnh theo hướng đoán, không chờ ...
    if (guess !== taken) {       // kết quả thật có ở tầng EX «miss»
      lost += penalty;           // xả (flush) các lệnh nạp nhầm «miss»
    }
    p.update(taken);             // học từ kết quả thật «update»
  }
  return lost; «ret»
}
`,
  },
  java: {
    file: 'Predictor.java',
    source: `// Predictor.java: bộ đếm 2 bit và vòng mô phỏng (Java 21)
interface Predictor {
    boolean predict();
    void update(boolean taken);

    static int run(boolean[] outcomes, Predictor p, int penalty) { «run»
        int lost = 0;
        for (boolean taken : outcomes) {
            boolean guess = p.predict(); // đoán ngay ở tầng IF «guess»
            // ... CPU nạp lệnh theo hướng đoán, không chờ ...
            if (guess != taken) {        // kết quả thật có ở tầng EX «miss»
                lost += penalty;         // xả (flush) các lệnh nạp nhầm «miss»
            }
            p.update(taken);             // học từ kết quả thật «update»
        }
        return lost; «ret»
    }
}

// 0: chắc chắn N · 1: hơi N · 2: hơi T · 3: chắc chắn T
class TwoBitCounter implements Predictor { «counter»
    private int c = 2; «counter»
    public boolean predict() { return c >= 2; } // 2, 3 → đoán Taken «counter»
    public void update(boolean taken) {
        c = taken ? Math.min(3, c + 1) : Math.max(0, c - 1);
    }
}
`,
  },
  csharp: {
    file: 'Predictor.cs',
    source: `// Predictor.cs: bộ đếm 2 bit và vòng mô phỏng (.NET 8)
interface IPredictor
{
    bool Predict();
    void Update(bool taken);
}

// 0: chắc chắn N · 1: hơi N · 2: hơi T · 3: chắc chắn T
class TwoBitCounter : IPredictor «counter»
{
    int c = 2; «counter»
    public bool Predict() => c >= 2; // 2, 3 → đoán Taken «counter»
    public void Update(bool taken) => c = taken ? Math.Min(3, c + 1) : Math.Max(0, c - 1);
}

static class Sim
{
    public static int Run(IEnumerable<bool> outcomes, IPredictor p, int penalty = 2) «run»
    {
        int lost = 0;
        foreach (bool taken in outcomes)
        {
            bool guess = p.Predict(); // đoán ngay ở tầng IF «guess»
            // ... CPU nạp lệnh theo hướng đoán, không chờ ...
            if (guess != taken)       // kết quả thật có ở tầng EX «miss»
                lost += penalty;      // xả (flush) các lệnh nạp nhầm «miss»
            p.Update(taken);          // học từ kết quả thật «update»
        }
        return lost; «ret»
    }
}
`,
  },
  rust: {
    file: 'predictor.rs',
    source: `// predictor.rs: bộ đếm 2 bit và vòng mô phỏng
trait Predictor {
    fn predict(&self) -> bool;
    fn update(&mut self, taken: bool);
}

// 0: chắc chắn N · 1: hơi N · 2: hơi T · 3: chắc chắn T
struct TwoBitCounter { c: u8 } «counter»

impl TwoBitCounter { fn new() -> Self { Self { c: 2 } } } «counter»

impl Predictor for TwoBitCounter {
    fn predict(&self) -> bool { self.c >= 2 } // 2, 3 → đoán Taken «counter»
    fn update(&mut self, taken: bool) {
        self.c = if taken { (self.c + 1).min(3) } else { self.c.saturating_sub(1) };
    }
}

fn run(outcomes: &[bool], p: &mut impl Predictor, penalty: u32) -> u32 { «run»
    let mut lost = 0;
    for &taken in outcomes {
        let guess = p.predict(); // đoán ngay ở tầng IF «guess»
        // ... CPU nạp lệnh theo hướng đoán, không chờ ...
        if guess != taken {      // kết quả thật có ở tầng EX «miss»
            lost += penalty;     // xả (flush) các lệnh nạp nhầm «miss»
        }
        p.update(taken);         // học từ kết quả thật «update»
    }
    lost «ret»
}
`,
  },
};
const TN = (b: boolean) => (b ? 'T' : 'N');

function build(inputs: Record<string, unknown>) {
  const pred = (String(inputs.predictor ?? '2bit') as Pred) in PRED_NAME ? (String(inputs.predictor ?? '2bit') as Pred) : '2bit';
  const pat = PATTERNS[String(inputs.pattern ?? 'loop')] ?? PATTERNS.loop;
  const seq = pat.seq;
  const brLine = pat.kind === 'loop' ? 'branch:@loopbr' : 'branch:@ifbr';
  const path = (b: boolean) => (b ? pat.tPath : pat.nPath);

  const r = recorder<S>({
    hist: [],
    pending: null,
    ctr: initCtr(pred),
    ctrFrom: initCtr(pred),
    pipe: { ex: '', id: '', iff: '', path: null, flush: false, fixed: false },
    correct: 0,
    lost: 0,
    compare: false,
  });
  const s = r.state;

  r.step(
    {
      title: 'Lệnh rẽ nhánh làm pipeline "mù" 2 chu kỳ',
      note: (
        <>
          <p>
            Trong <a href="#/lesson/cpu-pipeline">pipeline 5 tầng</a>, mỗi chu kỳ CPU phải nạp (IF) một lệnh mới. Nhưng với lệnh rẽ
            nhánh (<code>if</code>, cuối vòng <code>for</code>), CPU chỉ biết <b>đi hướng nào</b> khi nhánh tới tầng EX. Lúc đó đã có 2
            lệnh khác được nạp sau nó.
          </p>
          <p>
            Chờ thì mất 2 chu kỳ cho <i>mỗi</i> nhánh, mà cứ khoảng 5–7 lệnh lại có một nhánh. Nên CPU chọn cách <b>đoán</b>, nạp lệnh
            theo hướng đoán và sửa sai nếu cần.
          </p>
        </>
      ),
      code: brLine,
      log: log.os(`predictor = ${PRED_NAME[pred]}`),
    },
    () => {
      s.pipe = { ex: 'nhánh', id: '?', iff: '?', path: null, flush: false, fixed: false };
    },
  );

  r.step(
    {
      title: `Mẫu nhánh: ${pat.label}`,
      note:
        pat.kind === 'loop' ? (
          <p>
            Nhánh cuối vòng trong <b>quay lại</b> (Taken) 3 lần rồi <b>thoát</b> (Not taken) 1 lần. Lặp 3 lượt: T T T N · T T T N · T
            T T N. Rất đều đặn, dễ đoán.
          </p>
        ) : (
          <p>
            12 phần tử: [{pat.data!.join(', ')}]. Nhánh Taken khi x ≥ 128. Chuỗi kết quả: <code>{seq.map(TN).join(' ')}</code>.{' '}
            {pat === PATTERNS.sorted
              ? 'Đã sắp xếp nên kết quả gom thành hai khối: toàn N rồi toàn T.'
              : 'Dữ liệu ngẫu nhiên nên không có quy luật nào để học.'}
          </p>
        ),
      code: pat.kind === 'loop' ? 'branch:@loop' : 'branch:@data',
    },
    () => {},
  );

  r.step(
    {
      title: `Bộ dự đoán: ${PRED_NAME[pred]}`,
      note:
        pred === '2bit' ? (
          <>
            <p>
              Mỗi nhánh có một <b>bộ đếm 2 bit</b> (0–3) trong bảng của CPU. Giá trị ≥ 2 thì đoán Taken. Taken thật thì +1, Not taken thì
              −1, kẹt ở 0 và 3 (bão hoà).
            </p>
            <p>
              Khi đang ở trạng thái tin chắc, cần <b>hai kết quả ngược liên tiếp</b> để đổi hướng dự đoán. Một lần ngoại lệ (như lần thoát vòng lặp) không làm nó quên thói
              quen. Bắt đầu ở trạng thái 2 (hơi Taken).
            </p>
          </>
        ) : pred === '1bit' ? (
          <p>
            Chỉ nhớ <b>kết quả lần trước</b> và đoán y như vậy. Đơn giản, nhưng mỗi lần mẫu đổi hướng sẽ sai, và thường sai thêm lần nữa
            khi nó đổi lại.
          </p>
        ) : (
          <p>
            Dự đoán <b>tĩnh</b>: không nhớ gì, lần nào cũng đoán {pred === 'static-t' ? 'Taken' : 'Not taken'}. Không tốn phần cứng
            nhưng không thích nghi được với dữ liệu.
          </p>
        ),
      code: pred === '2bit' ? 'predictor:@counter' : 'predictor:@run',
      log: log.os(pred === '2bit' ? 'counter = 2 (hơi Taken)' : pred === '1bit' ? 'last = T' : 'không có trạng thái'),
    },
    () => {
      s.pipe = { ex: '', id: '', iff: '', path: null, flush: false, fixed: false };
    },
  );

  let ctr = initCtr(pred);
  let correct = 0;
  let lost = 0;
  let firstMiss = true;
  seq.forEach((actual, k) => {
    const guess = predict(pred, ctr);
    const ok = guess === actual;
    const next = update(pred, ctr, actual);
    const ctrBefore = ctr;
    const label = pat.kind === 'loop' ? `lượt ${Math.floor(k / 4) + 1}, i=${k % 4}` : `x = ${pat.data![k]}`;

    if (k === 0) {
      r.step(
        {
          title: `Nhánh #1: đoán ${guess ? 'Taken' : 'Not taken'}`,
          note: (
            <p>
              Nhánh vừa được nạp. Bộ dự đoán trả lời ngay trong tầng IF: <b>{guess ? 'Taken' : 'Not taken'}</b>. CPU nạp tiếp lệnh trên
              hướng đó (<code>{path(guess)}</code>) mà không chờ: đây là <b>thực thi suy đoán</b> (speculative execution).
            </p>
          ),
          code: 'predictor:@guess',
          log: log.app(`#1 (${label}): đoán ${TN(guess)}`),
        },
        () => {
          s.pending = guess;
          s.pipe = { ex: 'nhánh #1', id: `${path(guess)}`, iff: `${path(guess)}`, path: guess ? 'T' : 'N', flush: false, fixed: false };
        },
      );
    }

    const missNote =
      firstMiss && !ok ? (
        <>
          <p>
            <b>Đoán sai!</b> Nhánh tới EX mới biết thật là {actual ? 'Taken' : 'Not taken'}. Hai lệnh đã nạp theo hướng{' '}
            {guess ? 'Taken' : 'Not taken'} đang nằm ở IF và ID là <b>sai đường</b>: CPU <b>xả (flush)</b> chúng, biến thành bubble, rồi
            nạp lại từ hướng đúng. Mất {PENALTY} chu kỳ.
          </p>
          <p className="muted">
            Lệnh suy đoán chưa kịp ghi kết quả nên xả là an toàn. (Lỗ hổng Spectre khai thác dấu vết mà chúng để lại trong cache.)
          </p>
        </>
      ) : null;

    const explain = () => {
      if (!ok && missNote) return missNote;
      if (pred === '2bit') {
        const change = next !== ctrBefore ? `bộ đếm ${ctrBefore} → ${next}` : `bộ đếm giữ ${next} (đã bão hoà)`;
        if (ok) return <p>Đoán {TN(guess)}, thật {TN(actual)}: <b>đúng</b>, pipeline chạy liền mạch. {change}.</p>;
        return (
          <p>
            Đoán {TN(guess)}, thật {TN(actual)}: <b>sai</b>, xả 2 lệnh, mất {PENALTY} chu kỳ. {change}.
            {next >= 2 === guess ? ' Vẫn giữ dự đoán cũ cho lần sau: một lần ngoại lệ chưa đủ để đổi ý.' : ' Lần sau sẽ đoán ngược lại.'}
          </p>
        );
      }
      if (pred === '1bit')
        return ok ? (
          <p>Đoán {TN(guess)}, thật {TN(actual)}: <b>đúng</b>.</p>
        ) : (
          <p>
            Đoán {TN(guess)}, thật {TN(actual)}: <b>sai</b>, mất {PENALTY} chu kỳ. Bộ nhớ 1 bit lật sang {TN(actual)}
            {pat.kind === 'loop' && !actual ? ', nên lần đầu của lượt sau cũng sẽ sai.' : '.'}
          </p>
        );
      return ok ? (
        <p>Đoán {TN(guess)}, thật {TN(actual)}: <b>đúng</b>.</p>
      ) : (
        <p>
          Đoán {TN(guess)}, thật {TN(actual)}: <b>sai</b>, mất {PENALTY} chu kỳ. Dự đoán tĩnh không học được gì.
        </p>
      );
    };

    if (!ok) firstMiss = false;
    correct += ok ? 1 : 0;
    lost += ok ? 0 : PENALTY;
    const cNow = correct;
    const lNow = lost;
    r.step(
      {
        title: `Nhánh #${k + 1} (${label}): đoán ${TN(guess)}, thật ${TN(actual)} ${ok ? '✓' : '✗'}`,
        note: explain(),
        code: ok ? brLine : 'predictor:@miss',
        log: ok ? log.ok(`#${k + 1}: ${TN(guess)} = ${TN(actual)} ✓`) : log.warn(`#${k + 1}: đoán ${TN(guess)}, thật ${TN(actual)} → flush`),
      },
      () => {
        s.pending = null;
        s.hist.push({ actual, guess });
        s.ctrFrom = ctrBefore;
        s.ctr = next;
        s.correct = cNow;
        s.lost = lNow;
        s.pipe = ok
          ? { ex: `nhánh #${k + 1}`, id: path(actual), iff: path(actual), path: actual ? 'T' : 'N', flush: false, fixed: false }
          : { ex: `nhánh #${k + 1}`, id: path(guess), iff: path(guess), path: guess ? 'T' : 'N', flush: true, fixed: false };
      },
    );
    if (!ok && missNote) {
      r.step(
        {
          title: 'Nạp lại từ hướng đúng',
          note: (
            <p>
              Sau khi xả, PC được đặt về địa chỉ đúng và IF nạp <code>{path(actual)}</code>. Hai ô trống (bubble) đi tiếp xuống ống, đó
              là {PENALTY} chu kỳ bị mất. CPU hiện đại có ống 15–20 tầng nên mỗi lần đoán sai mất khoảng 15–20 chu kỳ.
            </p>
          ),
          code: 'predictor:@update',
          log: log.os(`PC ← hướng ${TN(actual)}`),
        },
        () => {
          s.pipe = { ex: 'bubble', id: 'bubble', iff: path(actual), path: actual ? 'T' : 'N', flush: false, fixed: true };
        },
      );
    }
    ctr = next;
  });

  const acc = (correct / seq.length) * 100;
  r.step(
    {
      title: `Kết quả: đúng ${correct}/${seq.length} (${acc.toFixed(0)}%), mất ${lost} chu kỳ`,
      note: (
        <>
          <p>
            Bảng bên dưới chạy cả 4 bộ dự đoán trên cùng mẫu nhánh. {pat.kind === 'loop' && 'Với vòng lặp, 2-bit chỉ sai ở lần thoát vòng; 1-bit còn sai thêm ở lần quay lại đầu mỗi lượt.'}
            {pat === PATTERNS.sorted && ' Mảng đã sắp xếp: bộ dự đoán động chỉ sai quanh chỗ đổi khối.'}
            {pat === PATTERNS.random && ' Mảng ngẫu nhiên: không bộ nào đoán tốt hơn tung đồng xu nhiều.'}
          </p>
          <p>
            CPU thật dùng bộ dự đoán dựa trên lịch sử nhiều nhánh (TAGE, perceptron), đạt trên 95% với code thông thường. Thử đổi{' '}
            <b>Bộ dự đoán</b> và <b>Mẫu nhánh</b> trong Inputs, đặc biệt mảng sắp xếp và ngẫu nhiên.
          </p>
        </>
      ),
      code: 'predictor:@ret',
      log: log.ok(`accuracy ${acc.toFixed(0)}%, lost ${lost} cycles`),
    },
    () => {
      s.compare = true;
      s.pipe = { ex: '', id: '', iff: '', path: null, flush: false, fixed: false };
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const SLOT_X = 150;
const SLOT_W = 60;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const predRaw = String(inputs.predictor ?? '2bit') as Pred;
  const pred: Pred = predRaw in PRED_NAME ? predRaw : '2bit';
  const pat = PATTERNS[String(inputs.pattern ?? 'loop')] ?? PATTERNS.loop;
  const seq = pat.seq;
  const n = s.hist.length;
  const acc = n ? (s.correct / n) * 100 : 0;

  return (
    <Stage label="Dự đoán rẽ nhánh">
      <Label x={20} y={30} size={18} weight={700}>
        {PRED_NAME[pred]}
      </Label>
      <Label x={940} y={30} size={14} anchor="end" tone="muted">
        {pat.label}
      </Label>

      {/* Lịch sử */}
      <Box x={20} y={46} w={920} h={140} title="Lịch sử nhánh" tone="app" />
      {['lần', 'đoán', 'thật'].map((t, i) => (
        <text key={t} x={130} y={102 + i * 26} textAnchor="end" fontSize={13} style={{ fill: 'var(--muted)' }}>
          {t}
        </text>
      ))}
      {seq.map((actual, k) => {
        const x = SLOT_X + k * (SLOT_W + 4);
        const h = s.hist[k];
        const pend = k === n && s.pending !== null;
        const ok = h ? h.actual === h.guess : null;
        const tone: Tone = h ? (ok ? 'ok' : 'danger') : pend ? 'kernel' : 'muted';
        return (
          <g key={k} className={`tone-${tone}`}>
            <rect x={x} y={86} width={SLOT_W} height={88} rx={7} style={{ fill: h ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeWidth: k === n - 1 || pend ? 2.5 : 1, strokeDasharray: h || pend ? undefined : '4 4' }} />
            <text x={x + SLOT_W / 2} y={102} textAnchor="middle" fontSize={12} className="mono" style={{ fill: 'var(--muted)' }}>
              #{k + 1}
            </text>
            <text x={x + SLOT_W / 2} y={128} textAnchor="middle" fontSize={15} fontWeight={700} className="mono" style={{ fill: 'var(--text)' }}>
              {h ? TN(h.guess) : pend ? TN(s.pending!) : ''}
            </text>
            <text x={x + SLOT_W / 2} y={154} textAnchor="middle" fontSize={15} fontWeight={700} className="mono" style={{ fill: 'var(--tone)' }}>
              {h ? `${TN(actual)} ${ok ? '✓' : '✗'}` : ''}
            </text>
          </g>
        );
      })}

      {/* Bộ dự đoán */}
      <Box x={20} y={200} w={450} h={176} title="Trạng thái bộ dự đoán" sub={pred === '2bit' ? 'bộ đếm bão hoà 2 bit' : pred === '1bit' ? 'nhớ 1 bit: lần trước' : 'không có trạng thái'} tone="kernel" />
      {pred === '2bit' && <Counter2 c={s.ctr} from={s.ctrFrom} />}
      {pred === '1bit' && <Counter1 c={s.ctr} />}
      {(pred === 'static-t' || pred === 'static-nt') && (
        <g className="tone-kernel">
          <rect x={120} y={270} width={250} height={64} rx={12} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 2 }} />
          <text x={245} y={310} textAnchor="middle" fontSize={20} fontWeight={700} style={{ fill: 'var(--tone)' }}>
            luôn đoán {pred === 'static-t' ? 'Taken' : 'Not taken'}
          </text>
        </g>
      )}

      {/* Pipeline */}
      {!s.compare && (
        <>
          <Box x={490} y={200} w={450} h={176} title="Pipeline lúc nhánh tới EX" sub={s.pipe.path ? `đang nạp theo hướng ${s.pipe.path}` : ''} tone="hw" />
          {(['iff', 'id', 'ex'] as const).map((k, i) => {
            const x = 506 + i * 144;
            const label = k === 'iff' ? 'IF' : k === 'id' ? 'ID' : 'EX';
            const v = s.pipe[k];
            const flushed = s.pipe.flush && k !== 'ex';
            const bubble = v === 'bubble';
            const tone: Tone = flushed || bubble ? 'danger' : k === 'ex' ? 'kernel' : s.pipe.fixed && k === 'iff' ? 'ok' : 'app';
            return (
              <g key={k}>
                <text x={x + 64} y={272} textAnchor="middle" fontSize={13} fontWeight={700} style={{ fill: 'var(--muted)' }}>
                  {label}
                </text>
                <g className={`tone-${v ? tone : 'muted'}`}>
                  <rect x={x} y={280} width={128} height={44} rx={8} style={{ fill: v ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeWidth: 1.6, strokeDasharray: bubble || !v ? '4 4' : undefined }} />
                  <text x={x + 64} y={307} textAnchor="middle" fontSize={12} fontWeight={700} className="mono" style={{ fill: 'var(--tone)' }}>
                    {v}
                  </text>
                  {flushed && <line x1={x + 8} x2={x + 120} y1={302} y2={302} style={{ stroke: 'var(--tone)', strokeWidth: 2.5 }} />}
                </g>
              </g>
            );
          })}
          {s.pipe.flush && <Pill x={715} y={338} text={`FLUSH: mất ${PENALTY} chu kỳ`} tone="danger" anchor="middle" solid />}
          {s.pipe.fixed && <Pill x={715} y={338} text="nạp lại hướng đúng" tone="ok" anchor="middle" solid />}
        </>
      )}

      {/* Thống kê */}
      <Box x={20} y={392} w={920} h={136} title="Thống kê" tone="app" />
      <text x={40} y={452} fontSize={16} className="mono">
        đúng: {s.correct}/{n} {n ? `(${acc.toFixed(0)}%)` : ''}
      </text>
      <text x={40} y={480} fontSize={16} className="mono">
        chu kỳ mất do đoán sai: {s.lost}
      </text>
      <text x={40} y={508} fontSize={13} style={{ fill: 'var(--muted)' }}>
        nếu không đoán mà luôn chờ: {n * PENALTY} chu kỳ cho {n} nhánh
      </text>
      <g transform="translate(520,438)">
        <rect x={0} y={0} width={380} height={18} rx={9} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
        <rect x={0} y={0} width={(380 * acc) / 100} height={18} rx={9} className="tone-ok" style={{ fill: 'var(--tone)', transition: 'width .4s' }} />
        <text x={190} y={42} textAnchor="middle" fontSize={13} style={{ fill: 'var(--muted)' }}>
          độ chính xác
        </text>
      </g>
      {s.compare && (
        <Html x={490} y={200} w={450} h={176}>
          <MiniTable
            title="So sánh 4 bộ dự đoán, cùng mẫu nhánh"
            tone="app"
            head={['Bộ dự đoán', 'Đúng', '%', 'Chu kỳ mất']}
            rows={(Object.keys(PRED_NAME) as Pred[]).map((p) => {
              const ok = simulate(p, seq);
              return [SHORT[p], `${ok}/${seq.length}`, `${((ok / seq.length) * 100).toFixed(0)}%`, (seq.length - ok) * PENALTY];
            })}
            highlight={[(Object.keys(PRED_NAME) as Pred[]).indexOf(pred)]}
          />
        </Html>
      )}
    </Stage>
  );
}

const STATE2 = ['chắc N', 'hơi N', 'hơi T', 'chắc T'];
function Counter2({ c, from }: { c: number; from: number }) {
  const cx = (i: number) => 80 + i * 110;
  return (
    <>
      {STATE2.map((t, i) => {
        const on = i === c;
        const tone: Tone = i >= 2 ? 'ok' : 'danger';
        return (
          <g key={i} className={`tone-${on ? tone : 'muted'}`}>
            <circle cx={cx(i)} cy={300} r={34} style={{ fill: on ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeWidth: on ? 3 : 1.4, transition: 'all .3s' }} />
            <text x={cx(i)} y={298} textAnchor="middle" fontSize={18} fontWeight={700} className="mono" style={{ fill: 'var(--tone)' }}>
              {i}
            </text>
            <text x={cx(i)} y={318} textAnchor="middle" fontSize={12} style={{ fill: 'var(--tone)' }}>
              {t}
            </text>
          </g>
        );
      })}
      {[0, 1, 2].map((i) => (
        <g key={i}>
          <path d={`M${cx(i) + 30},${284} Q${cx(i) + 55},${266} ${cx(i + 1) - 30},${284}`} className="tone-ok" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 1.4, opacity: 0.7 }} markerEnd="url(#arrow-ok)" />
          <path d={`M${cx(i + 1) - 30},${316} Q${cx(i) + 55},${334} ${cx(i) + 30},${316}`} className="tone-danger" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 1.4, opacity: 0.7 }} markerEnd="url(#arrow-danger)" />
        </g>
      ))}
      <text x={245} y={356} textAnchor="middle" fontSize={13} style={{ fill: 'var(--muted)' }}>
        T: sang phải · N: sang trái · ≥ 2 → đoán Taken
        {from !== c ? ` · vừa đổi ${from} → ${c}` : ''}
      </text>
    </>
  );
}
function Counter1({ c }: { c: number }) {
  return (
    <>
      {['N', 'T'].map((t, i) => {
        const on = i === c;
        return (
          <g key={t} className={`tone-${on ? (i ? 'ok' : 'danger') : 'muted'}`}>
            <circle cx={170 + i * 150} cy={296} r={36} style={{ fill: on ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeWidth: on ? 3 : 1.4 }} />
            <text x={170 + i * 150} y={303} textAnchor="middle" fontSize={22} fontWeight={700} className="mono" style={{ fill: 'var(--tone)' }}>
              {t}
            </text>
          </g>
        );
      })}
      <text x={245} y={356} textAnchor="middle" fontSize={13} style={{ fill: 'var(--muted)' }}>
        lần sau đoán y như kết quả lần này
      </text>
    </>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần dự đoán rẽ nhánh?</h2>
      <p>
        Pipeline cần biết lệnh kế tiếp ngay mỗi chu kỳ, nhưng hướng đi của một nhánh chỉ rõ sau vài tầng. CPU hiện đại có ống dài 15–20
        tầng và nạp 4–6 lệnh mỗi chu kỳ, nên chờ nhánh nghĩa là bỏ phí hàng chục lệnh. Bộ dự đoán đoán trước, CPU chạy suy đoán theo
        hướng đó và chỉ phải trả giá khi đoán sai: khoảng 15–20 chu kỳ mỗi lần trên CPU x86/ARM đời mới (số gần đúng, tuỳ đời CPU), so
        với 2 chu kỳ trong mô phỏng 5 tầng.
      </p>

      <h2>Cách hoạt động</h2>
      <table>
        <thead>
          <tr>
            <th>Bộ dự đoán</th>
            <th>Ý tưởng</th>
            <th>Điểm yếu</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Tĩnh (luôn T / luôn N)</td>
            <td>Không cần phần cứng; "nhánh lùi thì Taken" hợp với vòng lặp</td>
            <td>Không học từ dữ liệu</td>
          </tr>
          <tr>
            <td>1-bit</td>
            <td>Lặp lại kết quả lần trước</td>
            <td>Sai 2 lần mỗi lần mẫu đổi hướng tạm thời</td>
          </tr>
          <tr>
            <td>2-bit saturating counter</td>
            <td>4 trạng thái 0–3, ≥ 2 đoán Taken; từ trạng thái tin chắc cần 2 kết quả ngược để đổi hướng</td>
            <td>Không thấy được mẫu như T N T N</td>
          </tr>
          <tr>
            <td>Có lịch sử (gshare, TAGE, perceptron)</td>
            <td>Dùng kết quả các nhánh gần đây làm ngữ cảnh, nên học được cả mẫu T N T N</td>
            <td>Tốn bảng lớn; vẫn bó tay với dữ liệu ngẫu nhiên</td>
          </tr>
        </tbody>
      </table>
      <p>
        Bộ đếm không gắn tên với từng nhánh: CPU lấy vài bit thấp của địa chỉ lệnh nhánh để chọn một ô trong bảng (pattern history
        table). Hai nhánh khác nhau có thể trùng ô (aliasing) và làm nhiễu nhau. Đích nhảy được nhớ riêng trong <b>BTB</b> (branch
        target buffer), còn địa chỉ trả về của <code>return</code> nằm trong một ngăn xếp nhỏ (return stack buffer).
      </p>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>"if trong code luôn đắt." Nhánh đoán đúng gần như miễn phí; chỉ nhánh khó đoán mới đắt.</li>
        <li>
          "Sắp xếp mảng để lọc nhanh hơn." Chỉ đúng một phần: vòng lọc trên mảng đã sắp xếp chạy nhanh hơn vài lần vì nhánh dễ đoán,
          nhưng sắp xếp tốn O(n log n). Chỉ đáng khi lọc nhiều lần trên cùng dữ liệu, hoặc dữ liệu vốn đã có thứ tự (như log theo thời
          gian).
        </li>
        <li>
          "Đoán ngẫu nhiên thì đúng 50%." Bộ đếm có thể còn tệ hơn tung đồng xu với mẫu xen kẽ (thử mẫu ngẫu nhiên: 2-bit chỉ đúng
          5/12).
        </li>
        <li>
          "Thực thi suy đoán không để lại dấu vết." Spectre (2018) cho thấy lệnh bị xả vẫn để lại dấu trong cache và có thể bị đọc
          trộm. Các bản vá (retpoline, IBRS, cô lập trang của kernel) làm system call và context switch chậm đi một chút, phần nào thấy
          được trên server nhiều I/O.
        </li>
      </ul>

      <h2>Liên hệ thực tế với backend</h2>
      <ul>
        <li>
          Phần lớn code backend chờ mạng và DB, nên đoán nhánh hiếm khi là nút thắt. Nó đáng để ý trong vòng lặp nóng xử lý nhiều dữ
          liệu: parse JSON/CSV, nén, lọc và tổng hợp hàng triệu bản ghi, so khớp chuỗi. Đó cũng là lý do database dạng cột (ClickHouse,
          DuckDB) xử lý theo lô và viết code không nhánh.
        </li>
        <li>
          Code nóng có điều kiện ngẫu nhiên: thử viết dạng không nhánh (<code>sum += x * (x &gt;= 128)</code> trong C) hoặc để compiler
          sinh <code>cmov</code>/SIMD. Compiler và JIT (V8, HotSpot) thường đã tự làm; hãy đo trước khi sửa.
        </li>
        <li>
          Gợi ý cho compiler: <code>__builtin_expect</code> / <code>[[likely]]</code> trong C/C++ để xếp đường hay đi liền mạch. JIT
          như HotSpot, V8 tự thu thập profile nhánh lúc chạy nên không cần gợi ý.
        </li>
        <li>
          Benchmark cần dữ liệu giống thật: chạy micro-benchmark (JMH, <code>go test -bench</code>) trên mảng lặp lại hoặc đã sắp xếp
          sẽ cho kết quả đẹp hơn production rất nhiều vì bộ dự đoán học thuộc mẫu.
        </li>
      </ul>
      <pre>
        <code>{`# Đếm số nhánh và tỉ lệ đoán sai (dòng "of all branches")
perf stat -e branches,branch-misses ./app
perf stat -e branches,branch-misses -p <pid> sleep 10   # process đang chạy

# Tìm dòng code gây đoán sai nhiều nhất
perf record -e branch-misses ./app && perf report`}</code>
      </pre>
      <p className="muted">
        Code thông thường có tỉ lệ branch-miss dưới vài phần trăm. Vòng lặp nóng có tỉ lệ 10–20% trở lên là dấu hiệu nhánh phụ thuộc
        dữ liệu khó đoán.
      </p>
      <p>
        Liên quan: <a href="#/lesson/cpu-pipeline">Pipeline & hazard</a>, <a href="#/lesson/instruction-cycle">Chu trình lệnh</a>,{' '}
        <a href="#/lesson/cache-hierarchy">Cache</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'branch-prediction',
  section: 'arch',
  order: 307,
  level: 'Middle',
  title: 'Dự đoán rẽ nhánh',
  short: 'Branch prediction',
  summary: 'CPU đoán trước if sẽ rẽ hướng nào để pipeline không phải chờ. Đoán sai thì phải xả pipeline.',
  code: [
    { name: 'branch', lang: 'go', source: '', variants: BRANCH, caption: 'Hai kiểu nhánh: cuối vòng lặp và if theo dữ liệu' },
    { name: 'predictor', lang: 'go', source: '', variants: PREDICTOR, caption: 'Bộ đếm 2 bit và vòng mô phỏng' },
  ],
  inputs: [
    {
      key: 'predictor',
      label: 'Bộ dự đoán',
      type: 'select',
      options: [
        { value: 'static-t', label: 'Tĩnh: luôn Taken' },
        { value: 'static-nt', label: 'Tĩnh: luôn Not taken' },
        { value: '1bit', label: '1-bit (lần trước)' },
        { value: '2bit', label: '2-bit saturating counter' },
      ],
    },
    {
      key: 'pattern',
      label: 'Mẫu nhánh',
      type: 'select',
      options: [
        { value: 'loop', label: 'Vòng lặp: T T T N × 3' },
        { value: 'sorted', label: 'if trên mảng đã sắp xếp' },
        { value: 'random', label: 'if trên mảng ngẫu nhiên' },
      ],
    },
  ],
  defaults: { predictor: '2bit', pattern: 'loop' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'ok', label: 'Đoán đúng / Taken' },
    { tone: 'danger', label: 'Đoán sai / flush' },
    { tone: 'kernel', label: 'Bộ dự đoán / nhánh' },
    { tone: 'app', label: 'Lệnh nạp suy đoán' },
  ],
};

export default lesson;
