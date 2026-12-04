import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Scenario = 'log' | 'bisect' | 'answer';
type Target = 'mid' | 'low' | 'none';

const fmt = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const pad = (n: number) => String(n).padStart(2, '0');

/* ---- 1) File log: 1.000.800 dòng, đã sắp theo thời gian ---- */
/** 00:00–08:00: 5 dòng/giây · 08:00–22:00: 16 dòng/giây · 22:00–24:00: 7 dòng/giây */
const N_LOG = 144_000 + 806_400 + 50_400;
function secOf(i: number) {
  if (i < 144_000) return Math.floor(i / 5);
  if (i < 950_400) return 28_800 + Math.floor((i - 144_000) / 16);
  return 79_200 + Math.floor((i - 950_400) / 7);
}
const hms = (s: number) => (s >= 86_400 ? '24:00:00' : `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`);
const LOG_T: Record<Target, number> = { mid: 50_580, low: 0, none: 86_400 };

/* ---- 2) git bisect: commit 0 = v2.3.0 (tốt), 1000 = HEAD (hỏng) ---- */
const N_COMMIT = 1000;
const BAD: Record<Target, number> = { mid: 612, low: 3, none: 1000 };
const hash = (i: number) => (i === 0 ? 'v2.3.0' : ((Math.imul(i + 7, 2654435761) >>> 0) % 0xfffffff).toString(16).padStart(7, '0'));

/* ---- 3) Tìm trên đáp án: số worker ---- */
/** 12 job/giây mỗi worker, DB tranh chấp 3% mỗi worker thêm vào: trần ≈ 400 job/giây. */
const rate = (w: number) => (12 * w) / (1 + 0.03 * (w - 1));
const BACKLOG: Record<Target, number> = { mid: 720_000, low: 36_000, none: 1_500_000 };
const W_MAX = 129;
const W_BUG = 32;

interface Probe {
  k: number;
  lo: number;
  hi: number;
  mid: number;
  /** true: pred đúng; 'eq': bản lỗi gặp giá trị bằng; flaky: test báo sai */
  ok: boolean | 'eq';
  flaky?: boolean;
}

interface Run {
  lo0: number;
  hi0: number;
  probes: Probe[];
  result: number;
  correct: number;
}

function simulate(sc: Scenario, tg: Target, bug: boolean): Run {
  const probes: Probe[] = [];
  if (sc === 'log') {
    const T = LOG_T[tg];
    const correct = firstTrue(0, N_LOG, (i) => secOf(i) >= T);
    if (bug) {
      // Bản lỗi: tìm nhị phân "kinh điển" so bằng, trả về dòng bằng bất kỳ hoặc -1
      let lo = 0;
      let hi = N_LOG - 1;
      let k = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const s = secOf(mid);
        k++;
        if (s === T) {
          probes.push({ k, lo, hi: hi + 1, mid, ok: 'eq' });
          return { lo0: 0, hi0: N_LOG, probes, result: mid, correct };
        }
        probes.push({ k, lo, hi: hi + 1, mid, ok: s > T });
        if (s < T) lo = mid + 1;
        else hi = mid - 1;
      }
      return { lo0: 0, hi0: N_LOG, probes, result: -1, correct };
    }
    return { lo0: 0, hi0: N_LOG, probes: trace(0, N_LOG, (i) => secOf(i) >= T, probes), result: correct, correct };
  }
  if (sc === 'bisect') {
    const bad = BAD[tg];
    let flakyUsed = !bug;
    const res = { lo0: 1, hi0: N_COMMIT, probes, result: 0, correct: bad };
    let lo = 1;
    let hi = N_COMMIT;
    let k = 0;
    while (lo < hi) {
      const mid = lo + Math.floor((hi - lo) / 2);
      let ok = mid >= bad;
      let flaky = false;
      if (ok && !flakyUsed) {
        ok = false;
        flaky = true;
        flakyUsed = true;
      }
      probes.push({ k: ++k, lo, hi, mid, ok, flaky });
      if (ok) hi = mid;
      else lo = mid + 1;
    }
    res.result = lo;
    return res;
  }
  const need = BACKLOG[tg];
  const pred = (w: number) => rate(w) * 3600 >= need;
  const correct = firstTrue(1, W_MAX, pred);
  const hi0 = bug ? W_BUG : W_MAX;
  trace(1, hi0, pred, probes);
  return { lo0: 1, hi0, probes, result: firstTrue(1, hi0, pred), correct };
}

function firstTrue(lo: number, hi: number, ok: (i: number) => boolean) {
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (ok(mid)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
function trace(lo: number, hi: number, ok: (i: number) => boolean, out: Probe[]) {
  let k = 0;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    const p = ok(mid);
    out.push({ k: ++k, lo, hi, mid, ok: p });
    if (p) hi = mid;
    else lo = mid + 1;
  }
  return out;
}

/* ---------------- Code ---------------- */

const SEARCH: CodeFile['variants'] = {
  go: {
    file: 'search.go',
    source: `// firstTrue trả về i nhỏ nhất trong [lo, hi) mà ok(i) đúng; không có thì trả về hi.
// Điều kiện: ok đơn điệu, dạng sai…sai đúng…đúng.
func firstTrue(lo, hi int, ok func(int) bool) int { «sig»
	for lo < hi { «loop»
		mid := lo + (hi-lo)/2 // (lo+hi)/2 có thể tràn số «mid»
		if ok(mid) { «pred»
			hi = mid // mid có thể là đáp án: giữ lại «left»
		} else {
			lo = mid + 1 // mid chắc chắn sai: bỏ luôn «right»
		}
	}
	return lo // lúc này lo == hi «ret»
}

// 1) Dòng log đầu tiên từ 14:03:00 (lines đã sắp theo thời gian)
i := firstTrue(0, len(lines), func(k int) bool { return !lines[k].At.Before(from) }) «log»
if i == len(lines) { «check»
	return nil // không có dòng nào từ mốc đó «check»
}
// 3) Số worker nhỏ nhất xử lý hết backlog trong 1 giờ
w := firstTrue(1, 129, func(k int) bool { return throughput(k)*3600 >= backlog }) «answer»
if w == 129 { «nocap»
	return errors.New("thêm worker không đủ: DB là nút cổ chai") «nocap»
}
`,
  },
  node: {
    file: 'search.ts',
    source: `// firstTrue: i nhỏ nhất trong [lo, hi) mà ok(i) đúng; không có thì trả về hi.
// Điều kiện: ok đơn điệu, dạng false…false true…true.
export function firstTrue(lo: number, hi: number, ok: (i: number) => boolean): number { «sig»
  while (lo < hi) { «loop»
    const mid = lo + Math.floor((hi - lo) / 2); // đừng dùng >> 1: hỏng khi > 2^31 «mid»
    if (ok(mid)) { «pred»
      hi = mid; // mid có thể là đáp án «left»
    } else {
      lo = mid + 1; // mid chắc chắn sai «right»
    }
  }
  return lo; «ret»
}

// 1) Dòng log đầu tiên từ 14:03:00 (lines đã sắp theo thời gian)
const i = firstTrue(0, lines.length, (k) => lines[k].at >= from); «log»
if (i === lines.length) return null; // không có dòng nào «check»
// 3) Số worker nhỏ nhất xử lý hết backlog trong 1 giờ
const w = firstTrue(1, 129, (k) => throughput(k) * 3600 >= backlog); «answer»
if (w === 129) throw new Error("thêm worker không đủ: DB là nút cổ chai"); «nocap»
`,
  },
  java: {
    file: 'Search.java',
    source: `// firstTrue: i nhỏ nhất trong [lo, hi) mà ok(i) đúng; không có thì trả về hi.
// Điều kiện: ok đơn điệu, dạng false…false true…true.
static long firstTrue(long lo, long hi, LongPredicate ok) { «sig»
    while (lo < hi) { «loop»
        long mid = lo + (hi - lo) / 2; // hoặc (lo + hi) >>> 1 «mid»
        if (ok.test(mid)) { «pred»
            hi = mid; // mid có thể là đáp án «left»
        } else {
            lo = mid + 1; // mid chắc chắn sai «right»
        }
    }
    return lo; «ret»
}

// 1) Dòng log đầu tiên từ 14:03:00 (List<LogLine> đã sắp theo thời gian)
int i = (int) firstTrue(0, lines.size(), k -> !lines.get((int) k).at().isBefore(from)); «log»
if (i == lines.size()) return Optional.empty(); «check»
// 3) Số worker nhỏ nhất xử lý hết backlog trong 1 giờ
long w = firstTrue(1, 129, k -> throughput(k) * 3600 >= backlog); «answer»
if (w == 129) throw new IllegalStateException("thêm worker không đủ: DB là nút cổ chai"); «nocap»
`,
  },
  csharp: {
    file: 'Search.cs',
    source: `// FirstTrue: i nhỏ nhất trong [lo, hi) mà ok(i) đúng; không có thì trả về hi.
// Điều kiện: ok đơn điệu, dạng false…false true…true.
static long FirstTrue(long lo, long hi, Func<long, bool> ok) { «sig»
    while (lo < hi) { «loop»
        var mid = lo + (hi - lo) / 2; // (lo + hi) / 2 có thể tràn «mid»
        if (ok(mid)) { «pred»
            hi = mid; // mid có thể là đáp án «left»
        } else {
            lo = mid + 1; // mid chắc chắn sai «right»
        }
    }
    return lo; «ret»
}

// 1) Dòng log đầu tiên từ 14:03:00 (lines đã sắp theo thời gian)
var i = (int)FirstTrue(0, lines.Count, k => lines[(int)k].At >= from); «log»
if (i == lines.Count) return Results.NoContent(); «check»
// 3) Số worker nhỏ nhất xử lý hết backlog trong 1 giờ
var w = FirstTrue(1, 129, k => Throughput(k) * 3600 >= backlog); «answer»
if (w == 129) throw new InvalidOperationException("thêm worker không đủ: DB là nút cổ chai"); «nocap»
`,
  },
  rust: {
    file: 'search.rs',
    source: `/// i nhỏ nhất trong [lo, hi) mà ok(i) đúng; không có thì trả về hi.
/// Điều kiện: ok đơn điệu, dạng false…false true…true.
fn first_true(mut lo: u64, mut hi: u64, ok: impl Fn(u64) -> bool) -> u64 { «sig»
    while lo < hi { «loop»
        let mid = lo + (hi - lo) / 2; «mid»
        if ok(mid) { «pred»
            hi = mid; // mid có thể là đáp án «left»
        } else {
            lo = mid + 1; // mid chắc chắn sai «right»
        }
    }
    lo «ret»
}

// 1) Dòng log đầu tiên từ 14:03:00 (có sẵn: lines.partition_point(|l| l.at < from))
let i = first_true(0, lines.len() as u64, |k| lines[k as usize].at >= from) as usize; «log»
if i == lines.len() { return Ok(None); } «check»
// 3) Số worker nhỏ nhất xử lý hết backlog trong 1 giờ
let w = first_true(1, 129, |k| throughput(k) * 3600.0 >= backlog); «answer»
if w == 129 { bail!("thêm worker không đủ: DB là nút cổ chai"); } «nocap»
`,
  },
};

const BISECT_SH = `# TestCheckoutTotal đỏ trên main; tag v2.3.0 (1.000 commit trước) còn xanh
git bisect start
git bisect bad HEAD                    # mốc chắc chắn hỏng
git bisect good v2.3.0                 # mốc chắc chắn tốt
# Bisecting: 499 revisions left to test after this (roughly 9 steps)

# exit 0 = good, 1..127 = bad (trừ 125), 125 = skip (không build được)
git bisect run sh -c 'go build ./... || exit 125; go test ./checkout -run TestCheckoutTotal -count=1'

# <hash> is the first bad commit
git show --stat <hash>                 # xem thủ phạm sửa gì
git bisect log > bisect.log            # lưu để người khác replay
git bisect reset                       # quay về nhánh ban đầu
`;

function shLine(needle: string) {
  const i = BISECT_SH.split('\n').findIndex((l) => l.includes(needle));
  if (i < 0) throw new Error(`bisect.sh: không thấy "${needle}"`);
  return i + 1;
}
const SH = (...needles: string[]) => `bisect.sh:${needles.map(shLine).join(',')}`;

/* ---------------- State ---------------- */

interface S {
  phase: 'intro' | 'setup' | 'loop' | 'done';
  lo: number;
  hi: number;
  mid: number | null;
  hist: Probe[];
  check: string[];
  checkTone: Tone;
  result: number | null;
  showTruth: boolean;
}

function parse(inputs: Record<string, unknown>) {
  const sc: Scenario = inputs.scenario === 'bisect' || inputs.scenario === 'answer' ? inputs.scenario : 'log';
  const tg: Target = inputs.target === 'low' || inputs.target === 'none' ? inputs.target : 'mid';
  const bug = Boolean(inputs.bug);
  return { sc, tg, bug };
}

/** Nhãn của một vị trí trong không gian tìm: [chính, phụ]. */
function valOf(sc: Scenario, tg: Target, i: number): [string, string] {
  if (sc === 'log') return i >= N_LOG ? [`#${fmt(i)}`, 'hết file'] : [`#${fmt(i)}`, hms(secOf(i))];
  if (sc === 'bisect') return [`#${i}`, i >= N_COMMIT ? 'HEAD' : hash(i)];
  void tg;
  return i >= W_MAX ? [`${i} worker`, 'vượt quota'] : [`${i} worker`, `${Math.round(rate(i))} job/s`];
}

const TITLE: Record<Scenario, string> = {
  log: 'lower_bound: dòng log đầu tiên từ một mốc giờ',
  bisect: 'git bisect: commit đầu tiên làm test hỏng',
  answer: 'Tìm trên đáp án: số worker nhỏ nhất',
};

function checkLines(sc: Scenario, tg: Target, p: Probe, bug: boolean): string[] {
  if (sc === 'log') {
    const T = LOG_T[tg];
    const s = secOf(p.mid);
    if (bug) {
      if (p.ok === 'eq') return [`lines[${fmt(p.mid)}].ts = ${hms(s)}`, `${hms(s)} == ${hms(T)} → return mid`, 'dừng ngay, không tìm tiếp sang trái'];
      return [
        `lines[${fmt(p.mid)}].ts = ${hms(s)}`,
        `${hms(s)} ${s < T ? '<' : '>'} ${hms(T)}`,
        s < T ? `lo = mid + 1 = ${fmt(p.mid + 1)}` : `hi = mid - 1 = ${fmt(p.mid - 1)}`,
      ];
    }
    return [
      `lines[${fmt(p.mid)}].ts = ${hms(s)}`,
      `${hms(s)} ≥ ${hms(T)} ? → ${p.ok ? 'ĐÚNG' : 'SAI'}`,
      p.ok ? `hi = mid = ${fmt(p.mid)}` : `lo = mid + 1 = ${fmt(p.mid + 1)}`,
    ];
  }
  if (sc === 'bisect') {
    return [
      `git checkout ${hash(p.mid)}   (commit #${p.mid})`,
      p.flaky ? 'go test → ok   (flaky! commit này thật ra hỏng)' : `go test ./checkout → ${p.ok ? 'FAIL' : 'ok'}`,
      p.ok ? `git bisect bad   → hi = ${p.mid}` : `git bisect good  → lo = ${p.mid + 1}`,
    ];
  }
  const r = rate(p.mid);
  return [
    `load test 10 phút với ${p.mid} worker → ${Math.round(r)} job/s`,
    `${Math.round(r)} × 3600 = ${fmt(Math.round(r * 3600))} ≥ ${fmt(BACKLOG[tg])} ? → ${p.ok ? 'ĐÚNG' : 'SAI'}`,
    p.ok ? `hi = mid = ${p.mid}` : `lo = mid + 1 = ${p.mid + 1}`,
  ];
}

const LOG_TIPS: ReactNode[] = [
  null,
  <>
    Công thức <code>lo + (hi - lo) / 2</code> thay vì <code>(lo + hi) / 2</code>: ở đây số nhỏ nên vô hại, nhưng khi tìm theo <b>byte offset</b>{' '}
    trong file 3 GB thì <code>lo + hi</code> vượt 2³¹ − 1, int32 tràn thành số âm. Lỗi này từng nằm trong <code>Arrays.binarySearch</code> của
    Java gần 10 năm.
  </>,
  <>Mỗi lần thử bỏ đi một nửa: 1.000.800 → 500.400 → 250.200 → … Sau 20 lần chỉ còn 1 ứng viên, vì 2²⁰ ≈ 1,05 triệu.</>,
  <>
    Để ý <code>hi = mid</code> chứ không phải <code>mid - 1</code>: khi pred đúng, chính mid có thể là dòng đầu tiên, nên phải giữ nó trong
    khoảng.
  </>,
  <>
    Ngược lại <code>lo = mid + 1</code>: pred sai nghĩa là mid còn trước mốc, chắc chắn không phải đáp án. Quên <code>+ 1</code> là vòng lặp có
    thể đứng yên mãi khi <code>hi = lo + 1</code>.
  </>,
  <>Bất biến của vòng lặp: mọi dòng trước lo đều trước mốc; dòng hi (nếu có) đã ở từ mốc trở đi. Đáp án luôn nằm trong [lo, hi].</>,
  <>Khoảng đang thu về một vùng chỉ vài nghìn dòng quanh 14:03. Quét tuần tự từ đầu file tới đây phải đọc gần nửa triệu dòng.</>,
  <>Mỗi lần thử chỉ đọc đúng một dòng. Trên file thật đó là một lần seek + đọc 4 KB, vài chục micro giây trên SSD.</>,
];

const BISECT_TIPS: ReactNode[] = [
  null,
  <>
    Mỗi lần thử phải checkout, build và chạy test, tầm 3 phút. Thử lần lượt từng commit có thể mất cả ngày; chia đôi chỉ cần khoảng 10 lần, tức
    nửa tiếng.
  </>,
  <>
    Git chọn commit ở giữa theo <b>đồ thị</b>, không phải theo số thứ tự: với lịch sử có nhánh merge, nó chọn commit chia đôi số commit có thể là
    thủ phạm.
  </>,
  <>Bất biến: mọi commit trước lo đều xanh, commit hi đã đỏ. Thủ phạm nằm trong (lo − 1, hi].</>,
  <>
    Commit không build được (lỗi không liên quan) thì <code>git bisect skip</code> hoặc script trả về exit code 125: git chọn commit khác gần
    đó.
  </>,
];

const ANSWER_TIPS: ReactNode[] = [
  null,
  <>
    Không gian tìm không phải mảng có sẵn mà là <b>các giá trị cấu hình</b>. Chỉ cần một điều: thêm worker thì throughput không giảm, nên
    "xong kịp" có dạng sai…sai đúng…đúng.
  </>,
  <>
    Throughput không tăng tuyến tính: mỗi worker thêm vào làm DB tranh chấp thêm 3%. Vì vậy không thể lấy 720.000 / 3600 / 12 = 17 worker rồi
    xong chuyện.
  </>,
  <>Mỗi lần thử là một load test 10 phút trên staging. Thử từ 1 lên tới đáp án là cả buổi chiều; chia đôi chỉ khoảng 7 lần.</>,
];

function build(inputs: Record<string, unknown>) {
  const { sc, tg, bug } = parse(inputs);
  const run = simulate(sc, tg, bug);
  const r = recorder<S>({
    phase: 'intro',
    lo: run.lo0,
    hi: run.hi0,
    mid: null,
    hist: [],
    check: [],
    checkTone: 'muted',
    result: null,
    showTruth: false,
  });
  const n0 = run.hi0 - run.lo0;
  const maxSteps = Math.ceil(Math.log2(n0 + 1));

  /* --- Mở đầu --- */
  const intro: Record<Scenario, ReactNode> = {
    log: (
      <>
        <p>
          14:05, alert báo tỉ lệ lỗi 5xx tăng vọt từ khoảng 14:03. Bạn cần đọc log <b>từ 14:03:00</b> trong file <code>access.log</code> 2,1 GB,
          1.000.800 dòng, đã sắp theo thời gian (log ghi thêm vào cuối nên luôn tăng dần).
        </p>
        <p>
          <code>grep</code> phải đọc cả file. Vì file đã sắp, ta tìm <b>dòng đầu tiên có thời điểm ≥ {hms(LOG_T[tg])}</b> (lower_bound) bằng cách
          chia đôi: tối đa {maxSteps} lần đọc một dòng.
        </p>
      </>
    ),
    bisect: (
      <>
        <p>
          Sáng thứ Hai, <code>TestCheckoutTotal</code> đỏ trên main. Bản release <code>v2.3.0</code> cách đây 1.000 commit vẫn xanh. Không ai nhớ
          commit nào gây ra, và đọc diff của 1.000 commit là không thể.
        </p>
        <p>
          Lịch sử commit cũng là một dãy đã "sắp": các commit trước thủ phạm xanh, từ thủ phạm trở đi đỏ. <code>git bisect</code> chia đôi dãy
          đó: khoảng {maxSteps} lần chạy test thay vì 1.000.
        </p>
      </>
    ),
    answer: (
      <>
        <p>
          Mỗi đêm 23:00 job đối soát đẩy <b>{fmt(BACKLOG[tg])} job</b> vào hàng đợi, phải xong trước 00:00 để báo cáo sáng hôm sau đúng giờ.
          Quota cluster cho tối đa 128 worker. Cần <b>bao nhiêu worker là đủ</b>? Thừa thì tốn tiền và làm DB quá tải, thiếu thì trễ hạn.
        </p>
        <p>
          Đây là <b>tìm kiếm trên đáp án</b>: không có mảng nào cả, ta chia đôi khoảng giá trị 1..128 của chính câu trả lời.
        </p>
      </>
    ),
  };
  r.step(
    {
      title: TITLE[sc],
      note: intro[sc],
      code: sc === 'bisect' ? SH('# TestCheckoutTotal') : sc === 'log' ? 'search:@log' : 'search:@answer',
      log:
        sc === 'log'
          ? log.warn('alert: http_5xx_rate > 5% từ ~14:03')
          : sc === 'bisect'
            ? log.warn('CI: TestCheckoutTotal FAIL trên main')
            : log.app(`backlog ${fmt(BACKLOG[tg])} job, hạn 60 phút`),
    },
    (s) => {
      s.check =
        sc === 'log'
          ? [`file: ${fmt(N_LOG)} dòng, 00:00:00 → 23:59:59`, `cần: dòng đầu tiên có ts ≥ ${hms(LOG_T[tg])}`, 'grep ^.*14:03 → đọc cả 2,1 GB']
          : sc === 'bisect'
            ? ['v2.3.0 (#0): xanh   ·   HEAD (#1000): đỏ', 'cần: commit đầu tiên làm test đỏ', 'thử từng commit: tới 1.000 lần chạy test']
            : [`backlog ${fmt(BACKLOG[tg])} job trong 3600 giây`, `cần ≥ ${Math.round(BACKLOG[tg] / 3600)} job/s`, 'quota: 1..128 worker'];
    },
  );

  const predText: Record<Scenario, ReactNode> = {
    log: (
      <>
        <code>ok(i) = lines[i].ts ≥ {hms(LOG_T[tg])}</code>
      </>
    ),
    bisect: (
      <>
        <code>ok(i) = test đỏ ở commit i</code>
      </>
    ),
    answer: (
      <>
        <code>ok(w) = throughput(w) × 3600 ≥ {fmt(BACKLOG[tg])}</code>
      </>
    ),
  };
  r.step(
    {
      title: 'Điều kiện để chia đôi: câu hỏi đúng/sai đơn điệu',
      note: (
        <>
          <p>
            Tìm kiếm nhị phân không cần "mảng số đã sắp". Nó cần một câu hỏi có/không {predText[sc]} mà câu trả lời theo thứ tự luôn có dạng{' '}
            <b>sai…sai đúng…đúng</b>: một khi đã đúng thì đúng mãi. Ta tìm <b>chỗ chuyển</b> từ sai sang đúng.
          </p>
          <p className="muted">
            Nếu điều kiện không đơn điệu (log không sắp, test flaky, throughput giảm khi thêm worker) thì chia đôi có thể ra kết quả sai mà
            không báo lỗi gì.
          </p>
        </>
      ),
      code: 'search:@sig',
    },
    (s) => {
      s.check = [
        sc === 'log' ? 'ok(i): ts[i] ≥ mốc' : sc === 'bisect' ? 'ok(i): test đỏ ở commit i' : 'ok(w): xong kịp trong 1 giờ',
        'sai sai sai … sai ĐÚNG đúng đúng … đúng',
        '                    ↑ tìm vị trí này',
      ];
    },
  );

  const setupNote: Record<Scenario, ReactNode> = {
    log: (
      <>
        <p>
          Khoảng nửa mở <code>[lo, hi) = [0, {fmt(N_LOG)})</code>: lo là dòng đầu, hi là <b>một vị trí sau dòng cuối</b>. Nếu không dòng nào
          thoả, hàm trả về đúng hi = {fmt(N_LOG)}, nghĩa là "không có". Không cần giá trị đặc biệt như −1.
        </p>
      </>
    ),
    bisect: (
      <>
        <p>
          <code>git bisect bad HEAD</code> và <code>git bisect good v2.3.0</code> chốt hai đầu. Thủ phạm nằm trong commit #1 … #1000 (chính HEAD
          cũng có thể là thủ phạm). Ta tìm trong <code>[1, 1000)</code>; không commit nào trong đó đỏ thì đáp án là hi = #1000 = HEAD.
        </p>
      </>
    ),
    answer: bug ? (
      <>
        <p>
          Bản đang chạy viết <code>firstTrue(1, {W_BUG}, …)</code>: ai đó nghĩ "32 worker là nhiều lắm rồi". Nếu đáp án thật lớn hơn, hàm trả về{' '}
          <b>{W_BUG}</b> (giá trị "không có") và code gọi dùng luôn số đó.
        </p>
      </>
    ) : (
      <>
        <p>
          Khoảng <code>[1, {W_MAX})</code>: thử từ 1 tới 128 worker (quota). Trả về {W_MAX} nghĩa là ngay cả 128 worker cũng không kịp.
        </p>
      </>
    ),
  };
  r.step(
    {
      title: `Đặt hai đầu: [${fmt(run.lo0)}, ${fmt(run.hi0)})`,
      note: (
        <>
          {setupNote[sc]}
          <p className="muted">
            {fmt(n0)} ứng viên → tối đa ⌈log₂({fmt(n0)} + 1)⌉ = <b>{maxSteps}</b> lần thử.
          </p>
        </>
      ),
      code: sc === 'bisect' ? SH('git bisect start', 'git bisect bad HEAD', 'git bisect good v2.3.0') : sc === 'log' ? 'search:@log,@sig' : 'search:@answer,@sig',
      log: sc === 'bisect' ? log.os('Bisecting: 499 revisions left to test after this (roughly 9 steps)') : log.app(`lo = ${run.lo0}, hi = ${run.hi0}`),
    },
    (s) => {
      s.phase = 'setup';
      s.check = [`lo = ${fmt(run.lo0)}   hi = ${fmt(run.hi0)}`, `${fmt(n0)} ứng viên`, `tối đa ${maxSteps} lần thử`];
    },
  );

  /* --- Vòng lặp --- */
  const tips = sc === 'log' ? LOG_TIPS : sc === 'bisect' ? BISECT_TIPS : ANSWER_TIPS;
  run.probes.forEach((p) => {
    const lines = checkLines(sc, tg, p, bug);
    const nextLo = p.ok === false ? p.mid + 1 : p.lo;
    const nextHi = p.ok === true ? p.mid : p.hi;
    const left = p.ok === 'eq' ? 0 : nextHi - nextLo;
    const tip = tips[p.k];
    let body: ReactNode;
    if (p.ok === 'eq') {
      body = (
        <p>
          Bản lỗi so <code>==</code> và gặp một dòng đúng {hms(LOG_T[tg])} ở #{fmt(p.mid)}, liền <b>trả về ngay</b>. Nhưng mỗi giây có{' '}
          {LOG_T[tg] >= 28_800 && LOG_T[tg] < 79_200 ? 16 : LOG_T[tg] < 28_800 ? 5 : 7} dòng log; dòng này chưa chắc là dòng đầu tiên của giây
          đó.
        </p>
      );
    } else if (p.flaky) {
      body = (
        <p>
          Commit #{p.mid} <b>thật ra đã hỏng</b>, nhưng test flaky (phụ thuộc thời gian/thứ tự chạy) lại xanh lần này. Bisect tin kết quả và
          đánh dấu <code>good</code>: toàn bộ nửa trái, nơi có thủ phạm thật, bị bỏ đi. Từ đây mọi lần thử sau đều "đúng" nhưng kết quả cuối sẽ
          sai.
        </p>
      );
    } else if (p.k === 1) {
      body = (
        <>
          <p>
            Thử ở giữa: <code>mid = lo + (hi − lo) / 2 = {fmt(p.mid)}</code>. Kết quả {p.ok ? 'ĐÚNG' : 'SAI'}{' '}
            {p.ok ? (
              <>
                nên chỗ chuyển nằm ở mid hoặc bên trái: <code>hi = mid</code>.
              </>
            ) : (
              <>
                nên chỗ chuyển nằm hẳn bên phải mid: <code>lo = mid + 1</code>.
              </>
            )}
          </p>
          <p>
            Một lần thử, bỏ được {fmt(p.hi - p.lo - left)} ứng viên. Còn <b>{fmt(left)}</b>.
          </p>
        </>
      );
    } else {
      body = (
        <>
          <p>
            mid = {fmt(p.mid)} → {p.ok ? 'ĐÚNG, giữ nửa trái (gồm mid)' : 'SAI, bỏ nửa trái (gồm mid)'}. Còn <b>{fmt(left)}</b> ứng viên sau{' '}
            {p.k} lần thử.
          </p>
          {tip && <p className="muted">{tip}</p>}
        </>
      );
    }
    r.step(
      {
        title: `Lần thử ${p.k}: mid = ${valOf(sc, tg, p.mid).join(' · ')}`,
        note: body,
        code:
          sc === 'bisect'
            ? SH('git bisect run')
            : p.ok === true
              ? 'search:@mid,@pred,@left'
              : p.ok === 'eq'
                ? 'search:@mid,@pred'
                : 'search:@mid,@pred,@right',
        log:
          sc === 'bisect'
            ? p.ok
              ? log.warn(`${hash(p.mid)}: FAIL → bad`)
              : p.flaky
                ? log.warn(`${hash(p.mid)}: ok (flaky) → good`)
                : log.ok(`${hash(p.mid)}: ok → good`)
            : log.app(`#${p.k}: mid=${fmt(p.mid)} → ${p.ok === 'eq' ? '== mốc, return' : p.ok ? 'đúng' : 'sai'}`),
      },
      (s) => {
        s.phase = 'loop';
        s.mid = p.mid;
        s.hist.push(p);
        s.check = lines;
        s.checkTone = p.flaky || p.ok === 'eq' ? 'danger' : p.ok ? 'ok' : 'app';
        if (p.ok !== 'eq') {
          s.lo = nextLo;
          s.hi = nextHi;
        }
      },
    );
  });

  /* --- Kết quả --- */
  const res = run.result;
  const wrong = res !== run.correct;
  const [rv, rs] = res < 0 ? ['-1', 'không tìm thấy'] : valOf(sc, tg, res);
  const [cv, cs] = valOf(sc, tg, run.correct);
  let resultNote: ReactNode;
  if (sc === 'log') {
    if (bug) {
      resultNote =
        res < 0 ? (
          <p>
            Bản lỗi trả về <b>−1</b>: "không có dòng nào". Đúng là không có dòng nào lúc {hms(LOG_T[tg])}, nhưng câu hỏi thật là "từ mốc đó trở
            đi", và hàm lower_bound đúng sẽ trả về {cv}. Với mốc 14:03 mà giây đó không có request nào, bản so bằng cũng báo −1 dù sau đó có cả
            triệu dòng.
          </p>
        ) : wrong ? (
          <p>
            Bản lỗi trả về {rv} ({rs}), nhưng dòng đầu tiên của giây đó là <b>{cv}</b>. Đọc log từ {rv} là <b>bỏ sót {fmt(res - run.correct)}{' '}
            dòng</b> ngay đầu sự cố, đúng những dòng quan trọng nhất.
          </p>
        ) : (
          <p>
            Lần này bản lỗi trả về đúng {rv}, nhưng chỉ do may: mid rơi đúng dòng đầu của giây. Đổi mốc khác là lệch.
          </p>
        );
    } else if (tg === 'none') {
      resultNote = (
        <p>
          lo == hi == <b>{fmt(N_LOG)}</b> = <code>len(lines)</code>: không có dòng nào từ {hms(LOG_T[tg])} trở đi. Code gọi phải kiểm{' '}
          <code>i == len(lines)</code> trước khi đọc <code>lines[i]</code>, không thì panic <i>index out of range</i>.
        </p>
      );
    } else {
      resultNote = (
        <p>
          lo == hi == <b>{rv}</b>: dòng đầu tiên có ts ≥ {hms(LOG_T[tg])}.{' '}
          {res > 0 ? (
            <>
              Dòng ngay trước (#{fmt(res - 1)}) là {hms(secOf(res - 1))}, đúng là còn trước mốc.
            </>
          ) : (
            <>Đó là dòng đầu file: mọi dòng đều từ mốc trở đi, pred đúng ở mọi lần thử nên hi lùi dần về 0.</>
          )}{' '}
          Mất {run.probes.length} lần đọc thay vì {fmt(Math.max(res, 1))} nếu quét từ đầu.
        </p>
      );
    }
  } else if (sc === 'bisect') {
    resultNote = wrong ? (
      <p>
        Bisect báo <b>{rs} (#{res})</b> là "first bad commit". Sai: thủ phạm thật là {cs} (#{run.correct}). Chỉ một kết quả flaky ở lần thử
        đầu đã đẩy cả cuộc tìm sang nửa phải. Nhóm sẽ revert nhầm một commit vô tội và test vẫn đỏ.
      </p>
    ) : res === N_COMMIT ? (
      <p>
        Mọi commit thử trong [1, 1000) đều xanh, lo chạy tới <b>1000 = HEAD</b>: chính commit mới nhất (vừa merge sáng nay) là thủ phạm. Bisect
        vẫn mất {run.probes.length} lần để khẳng định điều đó; nếu nghi commit mới nhất, chạy test ở <code>HEAD~1</code> trước.
      </p>
    ) : (
      <p>
        <code>{cs} is the first bad commit</code>: #{res} đỏ, #{res - 1} xanh. Mất {run.probes.length} lần chạy test (~
        {run.probes.length * 3} phút) thay vì tối đa 1.000 lần.
      </p>
    );
  } else {
    const ok = rate(res) * 3600 >= BACKLOG[tg];
    resultNote = wrong ? (
      <p>
        Hàm trả về <b>{res}</b> vì không có giá trị nào trong [1, {W_BUG}) đạt yêu cầu: {res} chính là "không có". Code gọi không kiểm mà dùng
        luôn: {res} worker chỉ xử lý {fmt(Math.round(rate(Math.min(res, W_MAX)) * 3600))} job/giờ, {ok ? 'đủ' : 'thiếu'}{' '}
        {fmt(Math.abs(BACKLOG[tg] - Math.round(rate(Math.min(res, W_MAX)) * 3600)))} job. Đáp án thật: {run.correct >= W_MAX ? 'không có trong quota' : `${run.correct} worker`}.
      </p>
    ) : res >= W_MAX ? (
      <p>
        lo == hi == <b>{W_MAX}</b>: ngay cả 128 worker cũng chỉ được {Math.round(rate(128))} job/s × 3600 = {fmt(Math.round(rate(128) * 3600))}{' '}
        job, chưa tới {fmt(BACKLOG[tg])}. Throughput tiệm cận trần ~400 job/s vì DB: thêm worker vô ích, phải tối ưu truy vấn hoặc gom batch.
      </p>
    ) : (
      <p>
        <b>{res} worker</b>: {Math.round(rate(res))} job/s × 3600 = {fmt(Math.round(rate(res) * 3600))} ≥ {fmt(BACKLOG[tg])}.
        {res > 1 && (
          <>
            {' '}
            {res - 1} worker chỉ được {fmt(Math.round(rate(res - 1) * 3600))}, không kịp.
          </>
        )}{' '}
        Thực tế cộng thêm 20–30% dự phòng cho ngày backlog tăng.
      </p>
    );
  }
  r.step(
    {
      title: `Kết quả: ${rv} (${rs})${wrong ? ' · SAI' : ''}`,
      note: resultNote,
      code: sc === 'bisect' ? SH('is the first bad commit') : 'search:@ret',
      log: wrong ? log.warn(`trả về ${rv}, đúng phải là ${cv}`) : log.ok(`đáp án: ${rv} (${rs})`),
    },
    (s) => {
      s.phase = 'done';
      s.mid = null;
      s.result = res;
      s.lo = res < 0 ? run.correct : res;
      s.hi = res < 0 ? run.correct : res;
      s.showTruth = wrong;
      s.checkTone = wrong ? 'danger' : 'ok';
      s.check = [`lo == hi == ${rv}`, rs, wrong ? `đúng phải là ${cv} (${cs})` : `${run.probes.length} lần thử / tối đa ${maxSteps}`];
    },
  );

  /* --- Kiểm trường hợp "không có" --- */
  const sentinel: Record<Scenario, ReactNode> = {
    log: (
      <p>
        Hàm luôn trả về một số trong [0, {fmt(N_LOG)}]. Giá trị {fmt(N_LOG)} nghĩa là "không có dòng nào". Mọi chỗ gọi phải kiểm{' '}
        <code>i == len(lines)</code> trước khi đọc. Đây là nguồn panic số một khi dùng <code>sort.Search</code> hay{' '}
        <code>partition_point</code>.
      </p>
    ),
    bisect: (
      <p>
        Nếu kết quả là HEAD, chạy lại test ở <code>HEAD~1</code> để chắc nó xanh. Nếu mốc <code>good</code> thật ra cũng đỏ (test phụ thuộc dữ
        liệu ngày giờ, môi trường CI đổi), git sẽ báo ngay ở bước đầu: <i>"The merge base … is bad"</i>.
      </p>
    ),
    answer: (
      <p>
        Trả về {W_MAX} nghĩa là "không có trong quota". Luôn kiểm <code>w == {W_MAX}</code> và kiểm lại <code>ok(w)</code> trước khi dùng kết
        quả để cấu hình: hàm tìm kiếm không báo lỗi, nó chỉ trả về hi.
      </p>
    ),
  };
  r.step(
    {
      title: 'Xử lý trường hợp "không có"',
      note: sentinel[sc],
      code: sc === 'bisect' ? SH('git show --stat') : sc === 'log' ? 'search:@check' : 'search:@nocap',
    },
    (s) => {
      s.check =
        sc === 'log'
          ? ['if i == len(lines) {', '    return nil  // không có dòng nào', '}']
          : sc === 'bisect'
            ? ['git checkout <hash>^ && go test   → phải xanh', 'git checkout <hash>   && go test   → phải đỏ', '']
            : [`if w == ${W_MAX} → báo lỗi, đừng cấu hình`, 'assert ok(w)  // kiểm lại trước khi dùng', ''];
    },
  );

  /* --- Bước riêng theo kịch bản --- */
  if (sc === 'log') {
    r.step(
      {
        title: 'Trên file thật: chia đôi theo byte offset',
        note: (
          <>
            <p>
              File log không có sẵn mảng <code>lines</code>. Cách làm: chia đôi trên <b>byte offset</b> [0, 2,1 GB): seek tới mid, bỏ phần dòng
              dở, đọc dòng kế tiếp lấy timestamp. Khoảng 31 lần seek, mỗi lần đọc một trang 4 KB: tổng chưa tới 1 MB đọc so với 2,1 GB của grep.
            </p>
            <p className="muted">
              Lệnh <code>look</code> trên Linux làm việc này với file đã sắp theo tiền tố. Với log nén theo giờ (<code>access.log.14.gz</code>),
              tên file đã là "index" sẵn: chọn đúng file trước rồi mới tìm.
            </p>
          </>
        ),
        code: 'search:@mid',
      },
      (s) => {
        s.check = ['seek(mid); skip đến \\n; đọc 1 dòng', '~31 lần seek cho 2,1 GB', 'offset là int64: đừng dùng int32'];
        s.checkTone = 'muted';
      },
    );
  } else if (sc === 'bisect') {
    r.step(
      {
        title: 'git bisect run: để máy tự chia đôi',
        note: (
          <>
            <p>
              Thay vì gõ <code>good</code>/<code>bad</code> 10 lần, <code>git bisect run &lt;lệnh&gt;</code> tự checkout, chạy lệnh và đọc exit
              code: 0 là good, 1–127 (trừ 125) là bad, 125 là skip. <code>-count=1</code> tắt cache test của Go để mỗi commit chạy thật.
            </p>
            <p className="muted">Test chạy lâu thì chỉ chạy đúng test đang hỏng, không chạy cả bộ.</p>
          </>
        ),
        code: SH('# exit 0 = good', 'git bisect run'),
        log: log.os('git bisect run sh -c "go build ./... || exit 125; go test …"'),
      },
      (s) => {
        s.check = ['exit 0     → good', 'exit 1..127 (≠125) → bad', 'exit 125   → skip (không build được)'];
        s.checkTone = 'muted';
      },
    );
  } else {
    r.step(
      {
        title: 'Vì sao không thử lần lượt 1, 2, 3, …',
        note: (
          <>
            <p>
              Mỗi lần đánh giá ok(w) là một load test 10 phút. Thử lần lượt tới {run.correct >= W_MAX ? 128 : run.correct} worker là{' '}
              {Math.round(((run.correct >= W_MAX ? 128 : run.correct) * 10) / 60)} giờ; chia đôi chỉ {run.probes.length} lần, khoảng{' '}
              {run.probes.length * 10} phút.
            </p>
            <p className="muted">
              Cùng mẫu này: chọn batch size lớn nhất không vượt RAM, timeout nhỏ nhất mà p99 vẫn qua, số shard ít nhất chịu được tải.
            </p>
          </>
        ),
        code: 'search:@answer',
      },
      (s) => {
        s.check = [`tuần tự: tới ${run.correct >= W_MAX ? 128 : run.correct} lần × 10 phút`, `chia đôi: ${run.probes.length} lần × 10 phút`, ''];
        s.checkTone = 'muted';
      },
    );
    r.step(
      {
        title: 'Kiểm lại giả định đơn điệu',
        note: (
          <>
            <p>
              Chia đôi chỉ đúng khi "thêm worker không bao giờ làm chậm đi". Thực tế có lúc sai: quá nhiều worker làm DB khoá lẫn nhau, connection
              pool cạn, throughput <b>giảm</b>. Khi đó đường cong có đỉnh, và chia đôi có thể nhảy qua vùng tốt.
            </p>
            <p className="muted">
              Trước khi tin kết quả, đo thêm vài điểm thưa (8, 32, 64, 128 worker) để chắc đường cong không đi xuống.
            </p>
          </>
        ),
        code: 'search:@pred',
      },
      (s) => {
        s.check = [8, 32, 64, 128].map((w) => `${w} worker → ${Math.round(rate(w))} job/s`).reduce<string[]>((a, t, i) => (i % 2 ? [...a.slice(0, -1), a[a.length - 1] + ' · ' + t] : [...a, t]), []).concat('tăng dần ✓ (nhưng chậm lại: DB)');
        s.checkTone = 'muted';
      },
    );
  }

  /* --- Sửa lỗi --- */
  if (bug) {
    const fix: Record<Scenario, ReactNode> = {
      log: (
        <p>
          Đừng dùng bản "tìm giá trị bằng" cho câu hỏi "từ mốc trở đi". Dùng lower_bound: <code>sort.Search</code> (Go),{' '}
          <code>partition_point</code> (Rust), <code>bisect_left</code> (Python), hoặc hàm <code>firstTrue</code> bên phải. Nó trả về{' '}
          <b>{cv}</b>, dòng đầu tiên của giây {hms(LOG_T[tg])}, và trả về len khi không có.
        </p>
      ),
      bisect: (
        <p>
          Test flaky phá vỡ giả định đơn điệu. Cách sửa trong script bisect: chạy test nhiều lần, chỉ coi là good khi xanh cả 5 lần (
          <code>go test -count=5</code>), hoặc sửa test flaky trước. Sau khi có kết quả, luôn kiểm <code>&lt;hash&gt;^</code> xanh và{' '}
          <code>&lt;hash&gt;</code> đỏ. Đáp án đúng: <b>{cs}</b>.
        </p>
      ),
      answer: (
        <p>
          Cận trên phải là giá trị chắc chắn đủ (hoặc quota thật, 128), và luôn kiểm <code>ok(w)</code> của kết quả trước khi dùng. Với{' '}
          <code>firstTrue(1, {W_MAX}, …)</code>, đáp án là{' '}
          <b>{run.correct >= W_MAX ? 'không có trong quota: phải tối ưu DB' : `${run.correct} worker`}</b>.
        </p>
      ),
    };
    r.step(
      {
        title: 'Sửa lỗi và so lại',
        note: fix[sc],
        code: sc === 'bisect' ? SH('git bisect run') : 'search:@sig,@left,@right',
        log: log.ok(`đáp án đúng: ${cv} (${cs})`),
      },
      (s) => {
        s.result = run.correct;
        s.lo = run.correct;
        s.hi = run.correct;
        s.showTruth = false;
        s.checkTone = 'ok';
        s.check = [`đáp án đúng: ${cv}`, cs, 'đã kiểm: ok(đáp án) đúng, ok(đáp án − 1) sai'];
      },
    );
  }

  r.step(
    {
      title: 'Tự kiểm chứng',
      note:
        sc === 'log' ? (
          <ul>
            <li>
              So với cách chậm nhưng chắc: <code>grep -n -m1 ' 14:03:' access.log</code> phải ra cùng số dòng (nếu giây đó có log).
            </li>
            <li>
              Viết test cho hàm tìm với các mốc: trước dòng đầu, đúng dòng đầu, giữa, sau dòng cuối, file rỗng, nhiều dòng cùng giây.
            </li>
            <li>Kiểm hai dòng kề: lines[i−1] &lt; mốc ≤ lines[i].</li>
          </ul>
        ) : sc === 'bisect' ? (
          <ul>
            <li>
              <code>git checkout &lt;hash&gt;^ &amp;&amp; go test …</code> xanh, <code>git checkout &lt;hash&gt; &amp;&amp; go test …</code> đỏ.
            </li>
            <li>
              Thử revert ngay trên main: <code>git revert &lt;hash&gt;</code> rồi chạy test, phải xanh trở lại.
            </li>
            <li>
              <code>git bisect log</code> để xem lại từng quyết định good/bad; một dòng sai là biết ngay vì sao lạc.
            </li>
          </ul>
        ) : (
          <ul>
            <li>Load test lại đúng w và w − 1 trên staging: w kịp, w − 1 không kịp.</li>
            <li>Theo dõi lần chạy thật đầu tiên: thời gian xử lý, CPU và số kết nối DB, có còn dư địa không.</li>
            <li>Đặt alert khi backlog tăng quá mức mà w hiện tại chịu được.</li>
          </ul>
        ),
      code: sc === 'bisect' ? SH('git bisect log', 'git bisect reset') : 'search:@ret',
    },
    (s) => {
      s.check = sc === 'log' ? ['lines[i-1].ts < mốc ≤ lines[i].ts', 'test: rỗng, đầu, cuối, trùng giây', ''] : s.check;
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Một khuôn cho mọi bài: tìm <b>vị trí đầu tiên</b> mà câu hỏi đơn điệu chuyển từ sai sang đúng, trong khoảng nửa mở [lo, hi), với{' '}
            <code>hi = mid</code> khi đúng và <code>lo = mid + 1</code> khi sai. n ứng viên cần khoảng log₂ n lần thử: 1 triệu dòng log ~ 20, 1.000
            commit ~ 10, 128 cấu hình ~ 7.
          </p>
          <p className="muted">
            Thử ở tab Thử nghiệm: đổi kịch bản, đổi giá trị cần tìm (sát đầu, không có), hoặc bật lỗi hay gặp.
          </p>
        </>
      ),
      code: 'search:@sig,@loop,@mid,@pred,@left,@right,@ret',
      log: log.ok(`xong sau ${run.probes.length} lần thử`),
    },
    (s) => {
      s.phase = 'done';
    },
  );
  return r.frames;
}

/* ---------------- Vẽ ---------------- */

const BX0 = 40;
const BX1 = 920;
const BW = BX1 - BX0;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const { sc, tg, bug } = parse(inputs);
  const run = simulate(sc, tg, bug);
  const lo0 = run.lo0;
  const hi0 = run.hi0;
  const span = Math.max(1, hi0 - lo0);
  const ox = (v: number) => BX0 + (BW * (Math.min(Math.max(v, lo0), hi0) - lo0)) / span;
  const lo = s.lo;
  const hi = s.hi;
  const winX0 = ox(lo);
  const winX1 = Math.max(ox(hi), winX0 + 3);
  const last = s.phase === 'loop' && s.hist.length ? s.hist[s.hist.length - 1] : null;
  /** Khoảng đang phóng to: trong vòng lặp là khoảng TRƯỚC khi cập nhật (để thấy mid và nửa bị loại). */
  const zlo = last ? last.lo : lo;
  const zhi = last ? last.hi : hi;
  const n = zhi - zlo;
  const zx = (v: number) => BX0 + (BW * (v - zlo)) / Math.max(1, n);
  const cutX0 = last ? (last.ok === false ? BX0 : zx(last.mid + (last.ok === 'eq' ? 0 : 1))) : 0;
  const cutX1 = last ? (last.ok === false ? zx(last.mid + 1) : last.ok === 'eq' ? cutX0 : BX1) : 0;
  const maxSteps = Math.ceil(Math.log2(span + 1));
  const tries = s.hist.length;
  const [l0a, l0b] = valOf(sc, tg, lo0);
  const [h0a, h0b] = valOf(sc, tg, hi0);
  const pill = `lần thử ${tries} / tối đa ${maxSteps}`;
  const pw = textWidth(pill) + 14;
  const truthX = s.showTruth ? ox(run.correct) : null;

  return (
    <Stage label="Tìm kiếm nhị phân: khoảng tìm thu hẹp một nửa mỗi lần thử">
      <Label x={20} y={30} size={18} weight={700}>
        {TITLE[sc]}
      </Label>
      <Pill x={940 - pw} y={14} text={pill} tone={s.phase === 'done' ? 'ok' : 'kernel'} />

      {/* Tổng quan */}
      <Label x={BX0} y={62} size={13} tone="muted">
        toàn bộ không gian tìm: {fmt(span)} ứng viên
      </Label>
      <g className="tone-muted">
        <rect x={BX0} y={70} width={BW} height={24} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1 }} />
      </g>
      {s.phase !== 'intro' && (
        <>
          <g className="tone-app">
            <rect x={BX0} y={70} width={Math.max(0, winX0 - BX0)} height={24} rx={6} style={{ fill: 'var(--tone)', opacity: 0.25 }} />
          </g>
          <g className="tone-ok">
            <rect x={winX1} y={70} width={Math.max(0, BX1 - winX1)} height={24} rx={6} style={{ fill: 'var(--tone)', opacity: 0.3 }} />
          </g>
          <g className={`tone-${s.phase === 'done' ? 'ok' : 'kernel'}`}>
            <rect
              x={winX0}
              y={67}
              width={winX1 - winX0}
              height={30}
              rx={4}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 2, transition: 'all var(--dur, .4s)' }}
            />
          </g>
        </>
      )}
      {truthX !== null && (
        <g className="tone-danger">
          <path d={`M${truthX - 7},62 L${truthX + 7},62 L${truthX},70 z`} style={{ fill: 'var(--tone)' }} />
        </g>
      )}
      <Label x={BX0} y={114} size={12} mono tone="muted">
        {l0a} · {l0b}
      </Label>
      <Label x={BX1} y={114} size={12} mono tone="muted" anchor="end">
        {h0a} · {h0b} (hi)
      </Label>
      {s.phase !== 'intro' && (
        <g className="tone-muted">
          <line x1={ox(zlo)} y1={98} x2={BX0} y2={146} style={{ stroke: 'var(--tone)', strokeDasharray: '4 4' }} />
          <line x1={Math.max(ox(zhi), ox(zlo) + 3)} y1={98} x2={BX1} y2={146} style={{ stroke: 'var(--tone)', strokeDasharray: '4 4' }} />
        </g>
      )}

      {/* Phóng to khoảng [lo, hi) */}
      {s.phase === 'intro' ? (
        <Label x={480} y={180} size={15} anchor="middle" tone="muted">
          chưa đặt lo, hi
        </Label>
      ) : (
        <>
          <g className={`tone-${s.phase === 'done' ? 'ok' : 'kernel'}`}>
            <rect x={BX0} y={148} width={BW} height={38} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.6 }} />
          </g>
          {n > 1 &&
            n <= 40 &&
            Array.from({ length: n - 1 }).map((_, i) => (
              <line key={i} x1={zx(zlo + i + 1)} y1={150} x2={zx(zlo + i + 1)} y2={184} style={{ stroke: 'var(--line-2)' }} />
            ))}
          {last && cutX1 > cutX0 && (
            <g className={`tone-${last.ok === false ? 'app' : 'ok'}`}>
              <rect x={cutX0} y={150} width={cutX1 - cutX0} height={34} style={{ fill: 'var(--tone)', opacity: 0.22 }} />
            </g>
          )}
          {s.mid !== null && n > 0 && (
            <g className={`tone-${s.checkTone}`}>
              <rect
                x={zx(s.mid)}
                y={148}
                width={Math.max(3, BW / Math.max(1, n))}
                height={38}
                style={{ fill: 'var(--tone)', opacity: 0.55 }}
              />
            </g>
          )}
          {s.phase === 'done' || n === 0 ? (
            <Label x={480} y={173} size={15} anchor="middle" weight={700}>
              {s.result !== null && s.result < 0 ? 'return −1' : `lo == hi == ${valOf(sc, tg, lo).join(' · ')}`}
            </Label>
          ) : (
            <Label x={480} y={139} size={13} anchor="middle" tone="muted">
              {last ? `[lo, hi): ${fmt(n)} → còn ${fmt(Math.max(0, hi - lo))} ứng viên` : `[lo, hi): ${fmt(n)} ứng viên`}
            </Label>
          )}
          {s.phase !== 'done' && n > 0 && (
            <>
              <Label x={BX0} y={208} size={12} mono>
                lo = {valOf(sc, tg, zlo)[0]}
              </Label>
              <Label x={BX0} y={224} size={12} mono tone="muted">
                {valOf(sc, tg, zlo)[1]}
              </Label>
              <Label x={BX1} y={208} size={12} mono anchor="end">
                hi = {valOf(sc, tg, zhi)[0]}
              </Label>
              <Label x={BX1} y={224} size={12} mono tone="muted" anchor="end">
                {valOf(sc, tg, zhi)[1]}
              </Label>
            </>
          )}
          {s.mid !== null && s.phase === 'loop' && (
            <>
              <Label x={480} y={208} size={12} mono anchor="middle" tone={s.checkTone}>
                mid = {valOf(sc, tg, s.mid)[0]}
              </Label>
              <Label x={480} y={224} size={12} mono anchor="middle" tone="muted">
                {valOf(sc, tg, s.mid)[1]}
              </Label>
            </>
          )}
        </>
      )}

      {/* Kiểm tra pred */}
      <Box
        x={20}
        y={244}
        w={450}
        h={160}
        title={s.phase === 'loop' ? 'ok(mid)?' : s.phase === 'done' ? 'Kết quả' : 'Bài toán'}
        tone={s.checkTone}
      />
      {s.check.map((t, i) => (
        <Label key={i} x={34} y={296 + i * 28} size={12} mono tone={i === 2 && s.phase === 'loop' ? s.checkTone : undefined}>
          {t}
        </Label>
      ))}

      {/* Lịch sử */}
      <Html x={490} y={244} w={450} h={196}>
        <MiniTable
          title="Các lần thử (mới nhất ở dưới)"
          tone="kernel"
          head={['#', 'lo', 'mid', 'hi', 'ok(mid)']}
          rows={s.hist.slice(-4).map((p) => [
            p.k,
            fmt(p.lo),
            fmt(p.mid),
            fmt(p.hi),
            <span style={{ color: p.flaky || p.ok === 'eq' ? 'var(--c-danger)' : p.ok ? 'var(--c-ok)' : 'var(--c-app)' }}>
              {p.ok === 'eq' ? '== → return' : p.flaky ? 'sai (flaky)' : p.ok ? 'đúng' : 'sai'}
            </span>,
          ])}
          highlight={s.phase === 'loop' ? [Math.min(s.hist.length, 4) - 1] : []}
          empty="(chưa thử lần nào)"
        />
      </Html>

      {/* Đếm */}
      <Box x={20} y={420} w={920} h={106} title="Vì sao nhanh" tone="muted" />
      <Label x={34} y={476} size={14}>
        đã thử: {tries} lần
      </Label>
      <Label x={250} y={476} size={14}>
        còn lại: {fmt(Math.max(0, hi - lo))} ứng viên
      </Label>
      <Label x={540} y={476} size={14}>
        quét tuần tự tới đáp án: {fmt(Math.max(1, run.correct - lo0 + 1))} lần
      </Label>
      <Label x={34} y={504} size={13} tone="muted">
        {sc === 'log'
          ? 'mỗi lần thử = đọc 1 dòng (1 lần seek)'
          : sc === 'bisect'
            ? 'mỗi lần thử = checkout + build + test ≈ 3 phút'
            : 'mỗi lần thử = 1 load test 10 phút'}
        {`  ·  log₂(${fmt(span)}) ≈ ${Math.log2(span).toFixed(1)}`}
      </Label>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần tìm kiếm nhị phân?</h2>
      <p>
        Mỗi khi dữ liệu đã có thứ tự, ta có thể hỏi "ở giữa thì sao?" và bỏ đi một nửa. n ứng viên chỉ cần khoảng log₂ n lần hỏi: 1 triệu → 20,
        1 tỉ → 30. Backend gặp nó hằng ngày dù ít khi tự viết: index B-tree của database, <code>git bisect</code>, tìm trong log, chọn cấu hình.
        Xem <a href="#/lesson/big-o">Big-O</a> để so với quét tuần tự O(n).
      </p>

      <h2>Cách hoạt động: một khuôn cho mọi bài</h2>
      <ul>
        <li>
          Phát biểu bài toán thành câu hỏi có/không <code>ok(i)</code> <b>đơn điệu</b>: sai…sai đúng…đúng.
        </li>
        <li>
          Khoảng nửa mở <code>[lo, hi)</code>; <code>hi</code> là giá trị "không có".
        </li>
        <li>
          <code>mid = lo + (hi − lo) / 2</code>; đúng thì <code>hi = mid</code>, sai thì <code>lo = mid + 1</code>; dừng khi <code>lo == hi</code>.
        </li>
        <li>Kết quả là vị trí đầu tiên mà ok đúng, hoặc hi nếu không có.</li>
      </ul>

      <h2>Ba bài toán, một khuôn</h2>
      <table>
        <thead>
          <tr>
            <th>Bài toán</th>
            <th>Không gian tìm</th>
            <th>ok(i)</th>
            <th>Số lần thử</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Dòng log đầu tiên từ 14:03</td>
            <td>1.000.800 dòng</td>
            <td>ts[i] ≥ 14:03:00</td>
            <td>20</td>
          </tr>
          <tr>
            <td>Commit làm test hỏng</td>
            <td>1.000 commit</td>
            <td>test đỏ ở commit i</td>
            <td>10</td>
          </tr>
          <tr>
            <td>Số worker tối thiểu</td>
            <td>1..128 worker</td>
            <td>xong backlog trong 1 giờ</td>
            <td>7</td>
          </tr>
          <tr>
            <td>Index B-tree</td>
            <td>các khoá trong một trang</td>
            <td>key[i] ≥ khoá cần tìm</td>
            <td>~8 mỗi trang</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Tìm "bằng" khi cần "đầu tiên ≥".</b> Bản kinh điển <code>if a[mid] == x return mid</code> trả về <i>một</i> phần tử bằng, không phải
          phần tử đầu tiên, và trả −1 khi không có giá trị bằng dù phía sau còn dữ liệu.
        </li>
        <li>
          <b>Off-by-one.</b> <code>hi = mid - 1</code> trong lower_bound làm mất đáp án; <code>lo = mid</code> (quên +1) làm vòng lặp đứng yên khi{' '}
          <code>hi = lo + 1</code>.
        </li>
        <li>
          <b>Tràn số ở mid.</b> <code>(lo + hi) / 2</code> tràn int32 khi lo + hi &gt; 2.147.483.647 (byte offset của file &gt; 1 GB). Trong
          JavaScript, <code>(lo + hi) &gt;&gt; 1</code> cũng hỏng vì <code>&gt;&gt;</code> ép về int32.
        </li>
        <li>
          <b>Quên kiểm "không có".</b> Đọc <code>lines[i]</code> khi <code>i == len</code> là panic.
        </li>
        <li>
          <b>Điều kiện không đơn điệu.</b> Test flaky, log không sắp hẳn (nhiều máy ghi chung một file, đồng hồ lệch), throughput giảm khi quá tải:
          chia đôi trả kết quả sai mà không báo lỗi.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          Thư viện chuẩn đã có lower_bound: Go <code>sort.Search</code>/<code>slices.BinarySearch</code>, Rust <code>partition_point</code>, Java{' '}
          <code>Collections.binarySearch</code> (trả về <code>-(điểm chèn) - 1</code> khi không thấy), C# <code>List.BinarySearch</code> (trả về
          bù bit của điểm chèn), Python <code>bisect_left</code>.
        </li>
        <li>
          Database: index B-tree tìm trong từng trang bằng chia đôi rồi đi xuống trang con (bài <a href="#/lesson/btree">B-tree</a> và{' '}
          <a href="#/lesson/indexing">Index</a>). Truy vấn <code>WHERE ts &gt;= '14:03'</code> chính là lower_bound trên index.
        </li>
        <li>
          Git: <code>git bisect</code> (bài <a href="#/lesson/git-basics">Git cơ bản</a>). Hợp nhất là commit nhỏ, mỗi commit build được: bisect
          mới chỉ ra đúng thủ phạm.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Thử bisect trên repo của bạn với một test cụ thể
git bisect start HEAD v2.3.0
git bisect run sh -c 'go build ./... || exit 125; go test ./checkout -run TestCheckoutTotal -count=1'
git bisect log; git bisect reset

# Tìm dòng đầu tiên theo tiền tố trong file đã sắp (dùng chia đôi, không quét)
look '2026-12-04T14:03' access.log | head

# PostgreSQL: lower_bound trên index
EXPLAIN SELECT * FROM logs WHERE ts >= '2026-12-04 14:03' ORDER BY ts LIMIT 100;
-- Index Scan using logs_ts_idx … Index Cond: (ts >= …)`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'binary-search',
  section: 'dsa',
  order: 807,
  level: 'Fresher',
  title: 'Tìm kiếm nhị phân',
  short: 'lower_bound, bisect, tìm đáp án',
  summary:
    'Tìm kiếm nhị phân trong việc thật: tìm theo mốc thời gian trong log đã sắp, git bisect tìm commit lỗi, và tìm kiếm trên đáp án để chọn cấu hình.',
  code: [
    { name: 'search', lang: 'go', source: '', variants: SEARCH, caption: 'Một hàm firstTrue dùng cho mọi kịch bản' },
    { name: 'bisect.sh', lang: 'shell', source: BISECT_SH, caption: 'git bisect tìm commit làm test hỏng' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'log', label: 'Log: dòng đầu tiên từ 14:03' },
        { value: 'bisect', label: 'git bisect: commit làm test hỏng' },
        { value: 'answer', label: 'Tìm đáp án: số worker tối thiểu' },
      ],
    },
    {
      key: 'target',
      label: 'Giá trị cần tìm',
      type: 'select',
      options: [
        { value: 'mid', label: 'Ở giữa khoảng' },
        { value: 'low', label: 'Sát đầu khoảng' },
        { value: 'none', label: 'Không có trong khoảng' },
      ],
      hint: 'log: 14:03 / 00:00 / 24:00 · bisect: #612 / #3 / HEAD · worker: 720k / 36k / 1,5 triệu job',
    },
    {
      key: 'bug',
      label: 'Gài lỗi hay gặp',
      type: 'toggle',
      hint: 'log: so bằng (==) · bisect: test flaky · worker: cận trên quá nhỏ',
    },
  ],
  defaults: { scenario: 'log', target: 'mid', bug: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'kernel', label: 'Khoảng [lo, hi) đang xét' },
    { tone: 'app', label: 'Đã loại: ok sai' },
    { tone: 'ok', label: 'Đã loại: ok đúng · kết quả' },
    { tone: 'danger', label: 'Lỗi / đáp án thật khi bị lệch' },
  ],
};

export default lesson;
