import type { ReactNode } from 'react';
import type { CodeFile, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Label, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Algo = 'fifo' | 'lru' | 'opt' | 'clock';

interface Col {
  frames: (number | null)[];
  fault: boolean;
  slot: number;
  victim: number | null;
  /** Clock: các trang được "cơ hội thứ hai" (bit R bị xoá) trước khi tìm ra nạn nhân. */
  spared?: number[];
}

interface AlgoState {
  algo: Algo;
  cols: Col[];
  faults: number;
  aux: string;
}

interface S {
  pos: number;
  algos: AlgoState[];
  reveal: boolean;
  chart: Record<Algo, number[]>;
}

const ALGO_NAME: Record<Algo, string> = { fifo: 'FIFO', lru: 'LRU', opt: 'OPT', clock: 'Clock' };
const ALGO_TONE: Record<Algo, Tone> = { fifo: 'kernel', lru: 'net', opt: 'dns', clock: 'hw' };
const ALGO_RULE: Record<Algo, string> = {
  fifo: 'đuổi trang vào RAM sớm nhất',
  lru: 'đuổi trang lâu nhất chưa được dùng',
  opt: 'đuổi trang lâu nhất nữa mới cần tới',
  clock: 'kim quay vòng qua các frame; trang có bit R = 1 được xoá bit và tha (cơ hội thứ hai), trang đầu tiên có bit R = 0 bị đuổi',
};

const PRESETS: Record<string, number[]> = {
  classic: [7, 0, 1, 2, 0, 3, 0, 4, 2, 3, 0, 3, 2, 1, 2, 0, 1, 7, 0, 1],
  belady: [1, 2, 3, 4, 1, 2, 5, 1, 2, 3, 4, 5],
  loop: [1, 2, 3, 4, 1, 2, 3, 4, 1, 2, 3, 4],
  locality: [1, 2, 1, 3, 1, 2, 4, 1, 2, 1, 5, 1, 2, 1, 3],
};

const REPL: CodeFile['variants'] = {
  go: {
    file: 'replacement.go',
    source: `// replacement.go: đếm page fault; chooseVictim là chiến lược đuổi trang
type Pager struct {
	frames                     []int
	loadedAt, lastUsed, refBit map[int]int
	hand                       int
}

func (m *Pager) Run(refs []int, nFrames int, chooseVictim func(t int, refs []int) int) (faults int) { «run»
	for t, page := range refs { «run»
		if slices.Contains(m.frames, page) { «hit»
			m.onHit(page, t) // LRU: lastUsed = t · Clock: bit R = 1 «hit»
			continue «hit»
		}
		faults++ // page fault (ghi loadedAt, lastUsed, bit R) «fault»
		if len(m.frames) < nFrames { «free»
			m.frames = append(m.frames, page) // còn frame trống, khỏi đuổi ai «free»
		} else { «evict»
			victim := chooseVictim(t, refs) «evict»
			m.frames[slices.Index(m.frames, victim)] = page «evict»
		}
	}
	return faults «ret»
}

func (m *Pager) FIFO(t int, refs []int) int { // trang vào RAM sớm nhất «fifo»
	return slices.MinFunc(m.frames, func(a, b int) int { return m.loadedAt[a] - m.loadedAt[b] }) «fifo»
}
func (m *Pager) LRU(t int, refs []int) int { // trang lâu nhất chưa được dùng «lru»
	return slices.MinFunc(m.frames, func(a, b int) int { return m.lastUsed[a] - m.lastUsed[b] }) «lru»
}
func (m *Pager) OPT(t int, refs []int) int { // trang lâu nhất nữa mới cần (nhìn tương lai!) «opt»
	nextUse := func(p int) int { «opt»
		if i := slices.Index(refs[t+1:], p); i >= 0 { «opt»
			return t + 1 + i «opt»
		} «opt»
		return math.MaxInt // không bao giờ dùng lại = vô cùng «opt»
	} «opt»
	return slices.MaxFunc(m.frames, func(a, b int) int { return cmp.Compare(nextUse(a), nextUse(b)) }) «opt»
}
func (m *Pager) Clock(t int, refs []int) int { // xấp xỉ LRU: bit R + kim quay vòng «clock»
	for m.refBit[m.frames[m.hand]] == 1 { // bit R = 1: tha, cho cơ hội thứ hai «clock»
		m.refBit[m.frames[m.hand]] = 0 «clock»
		m.hand = (m.hand + 1) % len(m.frames) «clock»
	} «clock»
	victim := m.frames[m.hand] // bit R = 0: đuổi trang này «clock»
	m.hand = (m.hand + 1) % len(m.frames) «clock»
	return victim «clock»
}
`,
  },
  node: {
    file: 'replacement.ts',
    source: `// replacement.ts: đếm page fault; chooseVictim là chiến lược đuổi trang
const loadedAt = new Map<number, number>(), lastUsed = new Map<number, number>();
const refBit = new Map<number, 0 | 1>();
let hand = 0;
type Chooser = (frames: number[], t: number, refs: number[]) => number;

function run(refs: number[], nFrames: number, chooseVictim: Chooser): number { «run»
  const frames: number[] = []; «run»
  let faults = 0; «run»
  for (const [t, page] of refs.entries()) { «run»
    if (frames.includes(page)) { «hit»
      onHit(page, t); // LRU: lastUsed = t · Clock: bit R = 1 «hit»
      continue; «hit»
    }
    faults++; // page fault (ghi loadedAt, lastUsed, bit R) «fault»
    if (frames.length < nFrames) { «free»
      frames.push(page); // còn frame trống, khỏi đuổi ai «free»
    } else { «evict»
      const victim = chooseVictim(frames, t, refs); «evict»
      frames[frames.indexOf(victim)] = page; «evict»
    }
  }
  return faults; «ret»
}

// phần tử có key nhỏ nhất (ngang nhau → lấy phần tử đứng trước)
const minBy = (xs: number[], key: (p: number) => number) => xs.reduce((a, b) => (key(b) < key(a) ? b : a));

const fifo: Chooser = (frames) => minBy(frames, (p) => loadedAt.get(p)!); // vào RAM sớm nhất «fifo»
const lru: Chooser = (frames) => minBy(frames, (p) => lastUsed.get(p)!); // lâu nhất chưa dùng «lru»
const opt: Chooser = (frames, t, refs) => { // lâu nhất nữa mới cần (nhìn tương lai!) «opt»
  const nextUse = (p: number) => { const i = refs.indexOf(p, t + 1); return i < 0 ? Infinity : i; }; «opt»
  return minBy(frames, (p) => -nextUse(p)); // nextUse lớn nhất «opt»
}; «opt»
const clock: Chooser = (frames) => { // xấp xỉ LRU: bit R + kim quay vòng «clock»
  while (refBit.get(frames[hand])) { // bit R = 1: tha, cho cơ hội thứ hai «clock»
    refBit.set(frames[hand], 0); «clock»
    hand = (hand + 1) % frames.length; «clock»
  } «clock»
  const victim = frames[hand]; // bit R = 0: đuổi trang này «clock»
  hand = (hand + 1) % frames.length; «clock»
  return victim; «clock»
}; «clock»
`,
  },
  java: {
    file: 'Replacement.java',
    source: `// Replacement.java (Java 21): đếm page fault; chooser là chiến lược đuổi trang
interface Chooser { int victim(List<Integer> frames, int t, int[] refs); }
Map<Integer, Integer> loadedAt = new HashMap<>(), lastUsed = new HashMap<>(), refBit = new HashMap<>();
int hand = 0;

int run(int[] refs, int nFrames, Chooser chooser) { «run»
    var frames = new ArrayList<Integer>(); «run»
    int faults = 0; «run»
    for (int t = 0; t < refs.length; t++) { «run»
        int page = refs[t]; «run»
        if (frames.contains(page)) { «hit»
            onHit(page, t); // LRU: lastUsed = t · Clock: bit R = 1 «hit»
            continue; «hit»
        }
        faults++; // page fault (ghi loadedAt, lastUsed, bit R) «fault»
        if (frames.size() < nFrames) { «free»
            frames.add(page); // còn frame trống, khỏi đuổi ai «free»
        } else { «evict»
            int victim = chooser.victim(frames, t, refs); «evict»
            frames.set(frames.indexOf(victim), page); «evict»
        }
    }
    return faults; «ret»
}

Chooser fifo = (f, t, refs) -> Collections.min(f, Comparator.comparing(loadedAt::get)); // vào RAM sớm nhất «fifo»
Chooser lru = (f, t, refs) -> Collections.min(f, Comparator.comparing(lastUsed::get)); // lâu nhất chưa dùng «lru»
Chooser opt = (f, t, refs) -> Collections.max(f, Comparator.comparingInt(p -> nextUse(refs, t, p))); «opt»
int nextUse(int[] refs, int t, int p) { // lần dùng kế tiếp: nhìn tương lai! «opt»
    for (int i = t + 1; i < refs.length; i++) if (refs[i] == p) return i; «opt»
    return Integer.MAX_VALUE; // không bao giờ dùng lại = vô cùng «opt»
} «opt»
Chooser clock = (f, t, refs) -> { // xấp xỉ LRU: bit R + kim quay vòng «clock»
    while (refBit.get(f.get(hand)) == 1) { // bit R = 1: tha, cho cơ hội thứ hai «clock»
        refBit.put(f.get(hand), 0); «clock»
        hand = (hand + 1) % f.size(); «clock»
    } «clock»
    int victim = f.get(hand); // bit R = 0: đuổi trang này «clock»
    hand = (hand + 1) % f.size(); «clock»
    return victim; «clock»
}; «clock»
`,
  },
  csharp: {
    file: 'Replacement.cs',
    source: `// Replacement.cs: đếm page fault; chooseVictim là chiến lược đuổi trang
var loadedAt = new Dictionary<int, int>();
var lastUsed = new Dictionary<int, int>();
var refBit = new Dictionary<int, bool>();
int hand = 0;

int Run(int[] refs, int nFrames, Func<List<int>, int, int[], int> chooseVictim) «run»
{
    var frames = new List<int>(); «run»
    int faults = 0; «run»
    for (int t = 0; t < refs.Length; t++) «run»
    {
        int page = refs[t]; «run»
        if (frames.Contains(page)) «hit»
        {
            OnHit(page, t); // LRU: lastUsed = t · Clock: bit R = 1 «hit»
            continue; «hit»
        }
        faults++; // page fault (ghi loadedAt, lastUsed, bit R) «fault»
        if (frames.Count < nFrames) «free»
            frames.Add(page); // còn frame trống, khỏi đuổi ai «free»
        else «evict»
            frames[frames.IndexOf(chooseVictim(frames, t, refs))] = page; «evict»
    }
    return faults; «ret»
}

int Fifo(List<int> f, int t, int[] refs) => f.MinBy(p => loadedAt[p]); // vào RAM sớm nhất «fifo»
int Lru(List<int> f, int t, int[] refs) => f.MinBy(p => lastUsed[p]);  // lâu nhất chưa dùng «lru»
int Opt(List<int> f, int t, int[] refs) => f.MaxBy(p =>               // xa nhất mới cần (nhìn tương lai!) «opt»
    Array.IndexOf(refs, p, t + 1) is var i and >= 0 ? i : int.MaxValue); // không dùng lại = vô cùng «opt»
int Clock(List<int> f, int t, int[] refs) // xấp xỉ LRU: bit R + kim quay vòng «clock»
{
    while (refBit[f[hand]]) // bit R = 1: tha, cho cơ hội thứ hai «clock»
    {
        refBit[f[hand]] = false; «clock»
        hand = (hand + 1) % f.Count; «clock»
    }
    int victim = f[hand]; // bit R = 0: đuổi trang này «clock»
    hand = (hand + 1) % f.Count; «clock»
    return victim; «clock»
}
`,
  },
  rust: {
    file: 'replacement.rs',
    source: `// replacement.rs: đếm page fault; choose_victim là chiến lược đuổi trang
struct Pager { loaded_at: HashMap<u32, usize>, last_used: HashMap<u32, usize>, ref_bit: HashMap<u32, bool>, hand: usize }
type Chooser = fn(&mut Pager, &[u32], usize, &[u32]) -> u32;

impl Pager {
    fn run(&mut self, refs: &[u32], n_frames: usize, choose_victim: Chooser) -> usize { «run»
        let (mut frames, mut faults) = (Vec::new(), 0); «run»
        for (t, &page) in refs.iter().enumerate() { «run»
            if frames.contains(&page) { «hit»
                self.on_hit(page, t); // LRU: last_used = t · Clock: bit R = 1 «hit»
                continue; «hit»
            }
            faults += 1; // page fault (ghi loaded_at, last_used, bit R) «fault»
            if frames.len() < n_frames { «free»
                frames.push(page); // còn frame trống, khỏi đuổi ai «free»
            } else { «evict»
                let victim = choose_victim(self, &frames, t, refs); «evict»
                let i = frames.iter().position(|&p| p == victim).unwrap(); «evict»
                frames[i] = page; «evict»
            }
        }
        faults «ret»
    }

    fn fifo(&mut self, f: &[u32], _t: usize, _refs: &[u32]) -> u32 { // vào RAM sớm nhất «fifo»
        *f.iter().min_by_key(|p| self.loaded_at[*p]).unwrap() «fifo»
    }
    fn lru(&mut self, f: &[u32], _t: usize, _refs: &[u32]) -> u32 { // lâu nhất chưa dùng «lru»
        *f.iter().min_by_key(|p| self.last_used[*p]).unwrap() «lru»
    }
    fn opt(&mut self, f: &[u32], t: usize, refs: &[u32]) -> u32 { // xa nhất mới cần (nhìn tương lai!) «opt»
        let next_use = |p: u32| refs[t + 1..].iter().position(|&r| r == p).unwrap_or(usize::MAX); «opt»
        *f.iter().min_by_key(|&&p| Reverse(next_use(p))).unwrap() // next_use lớn nhất «opt»
    }
    fn clock(&mut self, f: &[u32], _t: usize, _refs: &[u32]) -> u32 { // xấp xỉ LRU: bit R + kim «clock»
        while self.ref_bit[&f[self.hand]] { // bit R = 1: tha, cho cơ hội thứ hai «clock»
            self.ref_bit.insert(f[self.hand], false); «clock»
            self.hand = (self.hand + 1) % f.len(); «clock»
        } «clock»
        let victim = f[self.hand]; // bit R = 0: đuổi trang này «clock»
        self.hand = (self.hand + 1) % f.len(); «clock»
        victim «clock»
    }
}
`,
  },
};

const VICTIM_LINES: Record<Algo, string> = { fifo: '@evict,@fifo', lru: '@evict,@lru', opt: '@evict,@opt', clock: '@evict,@clock' };

/** Mô phỏng một thuật toán, trả về từng cột và mô tả trạng thái phụ. */
function simulate(algo: Algo, refs: number[], n: number) {
  const frames: (number | null)[] = Array(n).fill(null);
  const loaded: Record<number, number> = {};
  const last: Record<number, number> = {};
  const cols: Col[] = [];
  const auxs: string[] = [];
  const R: Record<number, number> = {};
  let hand = 0;
  let faults = 0;
  const nextUse = (p: number, t: number) => {
    const i = refs.indexOf(p, t + 1);
    return i < 0 ? Infinity : i;
  };
  refs.forEach((p, t) => {
    const hitSlot = frames.indexOf(p);
    let col: Col;
    if (hitSlot >= 0) {
      last[p] = t;
      R[p] = 1;
      col = { frames: [...frames], fault: false, slot: hitSlot, victim: null };
    } else {
      faults += 1;
      let slot = frames.indexOf(null);
      let victim: number | null = null;
      const spared: number[] = [];
      if (slot >= 0) hand = (slot + 1) % n;
      else if (algo === 'clock') {
        while (R[frames[hand] as number]) {
          R[frames[hand] as number] = 0;
          spared.push(frames[hand] as number);
          hand = (hand + 1) % n;
        }
        slot = hand;
        victim = frames[hand];
        hand = (hand + 1) % n;
      } else {
        const live = frames as number[];
        let pick: number;
        if (algo === 'fifo') pick = [...live].sort((a, b) => loaded[a] - loaded[b])[0];
        else if (algo === 'lru') pick = [...live].sort((a, b) => last[a] - last[b])[0];
        else pick = [...live].sort((a, b) => nextUse(b, t) - nextUse(a, t) || loaded[a] - loaded[b])[0];
        slot = frames.indexOf(pick);
        victim = pick;
      }
      frames[slot] = p;
      loaded[p] = t;
      last[p] = t;
      R[p] = 1;
      col = { frames: [...frames], fault: true, slot, victim, spared };
    }
    cols.push(col);
    const live = frames.filter((x): x is number => x !== null);
    let aux: string;
    if (algo === 'fifo') aux = `thứ tự vào: ${[...live].sort((a, b) => loaded[a] - loaded[b]).join(' → ')}  (bên trái bị đuổi trước)`;
    else if (algo === 'lru') aux = `cũ → mới: ${[...live].sort((a, b) => last[a] - last[b]).join(' → ')}  (bên trái bị đuổi trước)`;
    else if (algo === 'clock')
      aux = `kim ở f${hand} · bit R: ${frames.map((x, i) => (x === null ? `f${i} trống` : `${x}=${R[x] ?? 0}`)).join(', ')}`;
    else
      aux = `dùng lại lúc: ${live
        .map((x) => {
          const nu = nextUse(x, t);
          return `${x}@${nu === Infinity ? '∞' : `t${nu}`}`;
        })
        .join(', ')}`;
    auxs.push(aux);
  });
  return { cols, faults, auxs };
}

function countFaults(algo: Algo, refs: number[], n: number) {
  return simulate(algo, refs, n).faults;
}

function build(inputs: Record<string, unknown>) {
  const mode = String(inputs.algo ?? 'all');
  const n = Number(inputs.frames ?? 3);
  const presetKey = String(inputs.preset ?? 'classic');
  const refs = PRESETS[presetKey] ?? PRESETS.classic;
  const algos: Algo[] = mode === 'all' ? ['fifo', 'lru', 'opt'] : [mode as Algo];

  const sims = Object.fromEntries(algos.map((a) => [a, simulate(a, refs, n)])) as Record<Algo, ReturnType<typeof simulate>>;
  const chart = Object.fromEntries(
    (['fifo', 'lru', 'opt', 'clock'] as Algo[]).map((a) => [a, [1, 2, 3, 4, 5, 6].map((k) => countFaults(a, refs, k))]),
  ) as Record<Algo, number[]>;

  const r = recorder<S>({
    pos: -1,
    algos: algos.map((a) => ({ algo: a, cols: [], faults: 0, aux: '(RAM trống)' })),
    reveal: false,
    chart,
  });
  const s = r.state;

  r.step({
    title: `RAM có ${n} frame, tiến trình dùng ${new Set(refs).size} trang khác nhau`,
    note: (
      <>
        <p>
          Tiến trình truy cập các trang theo <b>chuỗi tham chiếu</b> ở trên cùng (mỗi số là một trang ảo). RAM chỉ chứa được <b>{n}</b> trang
          cùng lúc. Trang được dùng mà không có trong RAM là <b>page fault</b>: kernel phải đọc nó từ đĩa, tốn cỡ mili giây (xem bài{' '}
          <a href="#/lesson/virtual-memory">Bộ nhớ ảo</a>).
        </p>
        <p>
          Khi RAM đã đầy, muốn nạp trang mới thì phải <b>đuổi</b> một trang ra. Chọn đuổi trang nào chính là thuật toán thay trang. Mục tiêu:
          càng ít page fault càng tốt.
        </p>
      </>
    ),
    code: 'replacement:@run',
    log: log.os(`frames=${n}, refs=${refs.length}`),
  });
  r.step({
    title: mode === 'all' ? 'Ba thuật toán chạy song song trên cùng chuỗi' : `Thuật toán: ${ALGO_NAME[mode as Algo]}`,
    note: (
      <>
        <ul>
          {algos.map((a) => (
            <li key={a}>
              <b>{ALGO_NAME[a]}</b>: {ALGO_RULE[a]}.
              {a === 'opt' && ' Không làm được trong thực tế vì phải biết trước tương lai, nhưng là mốc tốt nhất để so sánh.'}
              {a === 'lru' && ' Dựa vào quá khứ để đoán tương lai: trang vừa dùng có lẽ sắp dùng tiếp.'}
              {a === 'fifo' && ' Đơn giản nhất: chỉ cần một hàng đợi.'}
              {a === 'clock' &&
                ' Đây là cách OS thật xấp xỉ LRU: phần cứng chỉ bật bit "accessed" (R) khi trang được dùng, kernel không phải ghi thời điểm của từng lần truy cập.'}
            </li>
          ))}
        </ul>
        <p>
          Mỗi cột trong bảng là trạng thái RAM <i>sau</i> một lần tham chiếu. Ô đỏ là trang vừa nạp (lỗi trang), ô xanh là trúng (hit).
        </p>
      </>
    ),
    code: mode === 'all' ? 'replacement:@fifo,@lru,@opt' : `replacement:${VICTIM_LINES[mode as Algo].split(',')[1]}`,
  });

  refs.forEach((p, t) => {
    const parts: ReactNode[] = [];
    const logs: LogEntry[] = [];
    const lines = new Set<string>();
    const short: string[] = [];
    for (const a of algos) {
      const c = sims[a].cols[t];
      const name = ALGO_NAME[a];
      if (!c.fault) {
        short.push(`${name} trúng`);
        lines.add('@hit');
        parts.push(
          <li key={a}>
            <b>{name}</b>: trang {p} đã có trong RAM, <span style={{ color: 'var(--c-ok)' }}>hit</span>.
            {a === 'lru'
              ? ` Cập nhật: ${p} giờ là trang mới dùng nhất.`
              : a === 'fifo'
                ? ' Thứ tự hàng đợi không đổi (FIFO không quan tâm hit).'
                : a === 'clock'
                  ? ` Phần cứng bật bit R của trang ${p} lên 1; kim không di chuyển.`
                  : ''}
          </li>,
        );
        logs.push(log.ok(`${name}: t=${t} trang ${p} hit`));
      } else if (c.victim === null) {
        short.push(`${name} lỗi`);
        lines.add('@fault,@free');
        parts.push(
          <li key={a}>
            <b>{name}</b>: <span style={{ color: 'var(--c-danger)' }}>page fault</span>, còn frame trống nên nạp {p} vào frame {c.slot}.
          </li>,
        );
        logs.push(log.warn(`${name}: t=${t} trang ${p} fault (frame trống)`));
      } else {
        short.push(`${name} lỗi`);
        lines.add(VICTIM_LINES[a]);
        lines.add('@fault');
        let why = '';
        const prevAux = t > 0 ? sims[a].auxs[t - 1] : '';
        if (a === 'fifo') why = `trang ${c.victim} vào RAM sớm nhất (${prevAux.split('  ')[0]})`;
        else if (a === 'lru') why = `trang ${c.victim} lâu nhất chưa dùng (${prevAux.split('  ')[0]})`;
        else if (a === 'clock')
          why = c.spared?.length
            ? `kim gặp ${c.spared.join(', ')} có bit R = 1 nên xoá bit (tha) và đi tiếp; tới ${c.victim} thì bit R = 0`
            : `kim đang chỉ vào ${c.victim} và bit R của nó = 0`;
        else {
          const nu = refs.indexOf(c.victim, t + 1);
          why = nu < 0 ? `trang ${c.victim} không bao giờ được dùng lại` : `trang ${c.victim} mãi tới t=${nu} mới cần, xa nhất`;
        }
        parts.push(
          <li key={a}>
            <b>{name}</b>: <span style={{ color: 'var(--c-danger)' }}>page fault</span>, RAM đầy. Đuổi <b>{c.victim}</b> vì {why}.
          </li>,
        );
        logs.push(log.warn(`${name}: t=${t} trang ${p} fault, đuổi ${c.victim}`));
      }
    }
    r.step(
      {
        title: `t=${t}: trang ${p} · ${short.join(' · ')}`,
        note: (
          <>
            <ul>{parts}</ul>
            {algos.length > 1 && (
              <p className="muted">
                Số lỗi tới giờ: {algos.map((a) => `${ALGO_NAME[a]} ${sims[a].cols.slice(0, t + 1).filter((c) => c.fault).length}`).join(' · ')}
              </p>
            )}
          </>
        ),
        code: `replacement:${[...lines].join(',')}`,
        log: logs,
      },
      () => {
        s.pos = t;
        for (const st of s.algos) {
          const sim = sims[st.algo];
          st.cols = sim.cols.slice(0, t + 1);
          st.faults = st.cols.filter((c) => c.fault).length;
          st.aux = sim.auxs[t];
        }
      },
    );
  });

  // Belady
  const bAlgo = (['fifo', 'clock'] as Algo[]).find(
    (a) => algos.includes(a) && [1, 2, 3, 4, 5].some((k) => chart[a][k] > chart[a][k - 1]),
  );
  const anomaly = bAlgo ? [1, 2, 3, 4, 5].find((k) => chart[bAlgo][k] > chart[bAlgo][k - 1]) : undefined;
  if (bAlgo && anomaly !== undefined) {
    const bn = ALGO_NAME[bAlgo];
    const bc = chart[bAlgo];
    r.step(
      {
        title: `Belady: ${bn} với ${anomaly + 1} frame lại lỗi nhiều hơn với ${anomaly} frame`,
        note: (
          <>
            <p>
              Biểu đồ dưới đếm số page fault khi chạy lại cùng chuỗi với 1 tới 6 frame. Lẽ thường: thêm RAM thì ít lỗi hơn. Nhưng với {bn} và
              chuỗi này, <b>{anomaly} frame → {bc[anomaly - 1]} lỗi</b>, còn <b>{anomaly + 1} frame → {bc[anomaly]} lỗi</b>. Đây là{' '}
              <b>dị thường Belady</b> (Belady's anomaly).
            </p>
            <p>
              Nguyên nhân: {bn} đuổi theo thời điểm nạp{bAlgo === 'clock' ? ' (bit R chỉ hoãn việc đuổi)' : ''}, không theo thứ tự dùng gần
              nhất, nên tập trang trong RAM khi có k+1 frame <i>không nhất thiết</i> chứa tập trang khi có k frame. LRU và OPT có tính chất
              “stack”: RAM lớn hơn luôn chứa mọi thứ RAM nhỏ hơn đang chứa, nên không bao giờ bị dị thường này.
            </p>
          </>
        ),
        code: bAlgo === 'clock' ? 'replacement:@clock' : 'replacement:@fifo',
        log: log.warn(`Belady: ${bn} ${anomaly} frame=${bc[anomaly - 1]} lỗi, ${anomaly + 1} frame=${bc[anomaly]} lỗi`),
      },
      () => {
        s.reveal = true;
      },
    );
  }

  const best = [...algos].sort((a, b) => sims[a].faults - sims[b].faults)[0];
  r.step(
    {
      title:
        algos.length > 1
          ? `Tổng kết: ${algos.map((a) => `${ALGO_NAME[a]} ${sims[a].faults}`).join(' · ')} lỗi`
          : `Tổng kết: ${ALGO_NAME[algos[0]]} có ${sims[algos[0]].faults} page fault`,
      note: (
        <>
          <p>
            Trên {refs.length} lần tham chiếu với {n} frame:{' '}
            {algos.map((a, i) => (
              <span key={a}>
                {i > 0 ? ', ' : ''}
                <b>{ALGO_NAME[a]}</b> {sims[a].faults} lỗi
              </span>
            ))}
            . {algos.length > 1 ? `${ALGO_NAME[best]} ít lỗi nhất.` : ''} OPT là giới hạn dưới không ai vượt được; LRU thường gần OPT vì chương
            trình thật có <b>tính cục bộ</b> (vừa dùng thì sắp dùng lại).
          </p>
          {presetKey === 'loop' && n < 4 && (
            <p>
              Chuỗi vòng lặp là ác mộng của LRU: lặp qua 4 trang mà RAM chỉ có {n} frame thì trang bị đuổi luôn là trang sắp cần tiếp theo,
              nên <b>mọi</b> lần tham chiếu đều lỗi ({chart.lru[n - 1]}/{refs.length}; FIFO và Clock cũng vậy), trong khi OPT chỉ lỗi{' '}
              {chart.opt[n - 1]}. Đây là lý do database có chính sách riêng cho full table scan thay vì LRU thuần.
            </p>
          )}
          <p>
            Thử đổi <b>Inputs</b>: chuỗi <i>“Belady”</i> với 3 rồi 4 frame chỉ chạy FIFO (hoặc Clock), chuỗi <i>“vòng lặp”</i> để thấy LRU
            thua, hoặc chọn <i>Clock</i> để xem cách kernel thật xấp xỉ LRU.
          </p>
        </>
      ),
      code: 'replacement:@ret',
      log: log.ok(algos.map((a) => `${ALGO_NAME[a]}=${sims[a].faults}`).join(' ')),
    },
    () => {
      s.reveal = true;
    },
  );
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const n = Number(inputs.frames ?? 3);
  const refs = PRESETS[String(inputs.preset ?? 'classic')] ?? PRESETS.classic;
  const A = s.algos.length;
  const x0 = 150;
  const cw = Math.min(44, 780 / refs.length);
  const single = A === 1;
  const ch = single ? 30 : n <= 3 ? 22 : n === 4 ? 18 : 15;
  const blockH = 26 + n * ch + 12;
  const gy = 86;
  const panelY = gy + A * blockH + 6;

  return (
    <Stage label="Thuật toán thay trang">
      <Label x={20} y={42} size={14} weight={700}>
        Chuỗi tham chiếu
      </Label>
      {refs.map((p, t) => {
        const cur = t === s.pos;
        const done = t < s.pos;
        return (
          <g key={t} className={`tone-${cur ? 'app' : 'muted'}`}>
            <rect
              x={x0 + t * cw}
              y={22}
              width={cw - 4}
              height={28}
              rx={5}
              style={{
                fill: cur ? 'var(--tone)' : 'var(--tone-bg)',
                stroke: 'var(--tone)',
                strokeWidth: cur ? 2 : 1,
                opacity: done ? 0.55 : 1,
              }}
            />
            <text
              x={x0 + t * cw + (cw - 4) / 2}
              y={41}
              textAnchor="middle"
              fontSize={14}
              fontWeight={700}
              className="mono"
              style={{ fill: cur ? 'var(--bg)' : 'var(--text)' }}
            >
              {p}
            </text>
            <text x={x0 + t * cw + (cw - 4) / 2} y={64} textAnchor="middle" fontSize={9.5} className="mono" style={{ fill: 'var(--muted)' }}>
              {t}
            </text>
          </g>
        );
      })}

      {s.algos.map((st, ai) => {
        const top = gy + ai * blockH;
        const tone = ALGO_TONE[st.algo];
        return (
          <g key={st.algo}>
            <rect
              x={14}
              y={top}
              width={932}
              height={blockH - 6}
              rx={10}
              className={`tone-${tone}`}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.2, opacity: 0.9 }}
            />
            <Label x={26} y={top + 22} size={17} weight={700} tone={tone}>
              {ALGO_NAME[st.algo]}
            </Label>
            <Label x={26} y={top + 42} size={13}>
              lỗi: {st.faults}
            </Label>
            {Array.from({ length: n }).map((_, row) => (
              <text
                key={row}
                x={140}
                y={top + 26 + row * ch + ch / 2 + 4}
                textAnchor="end"
                fontSize={10}
                className="mono"
                style={{ fill: 'var(--muted)' }}
              >
                f{row}
              </text>
            ))}
            {st.cols.map((c, t) => {
              const cx = x0 + t * cw;
              return (
                <g key={t}>
                  <text
                    x={cx + (cw - 4) / 2}
                    y={top + 18}
                    textAnchor="middle"
                    fontSize={11}
                    fontWeight={700}
                    className="mono"
                    style={{ fill: c.fault ? 'var(--c-danger)' : 'var(--c-ok)' }}
                  >
                    {c.fault ? 'F' : '✓'}
                  </text>
                  {c.frames.map((v, row) => {
                    const isNew = c.fault && row === c.slot;
                    const isHit = !c.fault && row === c.slot;
                    return (
                      <g key={row} className={`tone-${isNew ? 'danger' : isHit ? 'ok' : 'muted'}`}>
                        <rect
                          x={cx}
                          y={top + 26 + row * ch}
                          width={cw - 4}
                          height={ch - 3}
                          rx={3}
                          style={{
                            fill: isNew || isHit ? 'var(--tone-bg)' : 'var(--bg)',
                            stroke: 'var(--tone)',
                            strokeWidth: isNew || isHit ? 1.8 : 0.8,
                            opacity: t === s.pos ? 1 : 0.85,
                          }}
                        />
                        {v !== null && (
                          <text
                            x={cx + (cw - 4) / 2}
                            y={top + 26 + row * ch + (ch - 3) / 2 + 4}
                            textAnchor="middle"
                            fontSize={Math.min(13, ch - 5)}
                            fontWeight={isNew || isHit ? 700 : 400}
                            className="mono"
                          >
                            {v}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </g>
              );
            })}
            {s.pos >= 0 && (
              <line
                x1={x0 + s.pos * cw - 2}
                x2={x0 + s.pos * cw + cw - 2}
                y1={top + blockH - 10}
                y2={top + blockH - 10}
                style={{ stroke: 'var(--c-app)', strokeWidth: 3 }}
              />
            )}
          </g>
        );
      })}

      {/* Bảng phụ: trạng thái bên trong của từng thuật toán */}
      <Label x={20} y={panelY + 18} size={13} weight={600}>
        Thuật toán đang “nhớ” gì
      </Label>
      {s.algos.map((st, i) => (
        <text key={st.algo} x={20} y={panelY + 40 + i * 20} fontSize={12.5}>
          <tspan fontWeight={700} style={{ fill: `var(--c-${ALGO_TONE[st.algo]})` }}>
            {ALGO_NAME[st.algo]}
          </tspan>
          <tspan className="mono" fontSize={11}>
            {'  '}
            {st.aux}
          </tspan>
        </text>
      ))}

      <Chart s={s} x={540} y={panelY} w={400} h={Math.min(535 - panelY, 170)} n={n} />
    </Stage>
  );
}

function Chart({ s, x, y, w, h, n }: { s: S; x: number; y: number; w: number; h: number; n: number }) {
  if (!s.reveal) {
    return (
      <Label x={x + w} y={y + 18} size={12.5} tone="muted" anchor="end">
        Biểu đồ “số lỗi theo số frame” hiện ở cuối bài
      </Label>
    );
  }
  const algos = s.algos.map((a) => a.algo);
  const max = Math.max(...algos.flatMap((a) => s.chart[a]), 1);
  const plotTop = y + 30;
  const plotH = h - 54;
  const gw = (w - 30) / 6;
  const bw = Math.min(16, (gw - 8) / algos.length);
  return (
    <g>
      <Label x={x} y={y + 18} size={13} weight={600}>
        Số page fault theo số frame (1–6)
      </Label>
      <line x1={x + 20} x2={x + w} y1={plotTop + plotH} y2={plotTop + plotH} style={{ stroke: 'var(--line-2)' }} />
      {[1, 2, 3, 4, 5, 6].map((k, gi) => {
        const gx = x + 26 + gi * gw;
        return (
          <g key={k}>
            {k === n && (
              <rect
                x={gx - 4}
                y={plotTop - 4}
                width={bw * algos.length + 8}
                height={plotH + 4}
                rx={4}
                style={{ fill: 'none', stroke: 'var(--c-app)', strokeDasharray: '3 3' }}
              />
            )}
            {algos.map((a, ai) => {
              const v = s.chart[a][k - 1];
              const bh = (v / max) * (plotH - 14);
              return (
                <g key={a} className={`tone-${ALGO_TONE[a]}`}>
                  <rect
                    x={gx + ai * bw}
                    y={plotTop + plotH - bh}
                    width={bw - 2}
                    height={bh}
                    rx={2}
                    style={{ fill: 'var(--tone)', opacity: 0.85 }}
                  />
                  {algos.length === 1 && (
                    <text x={gx + ai * bw + (bw - 2) / 2} y={plotTop + plotH - bh - 3} textAnchor="middle" fontSize={10} className="mono">
                      {v}
                    </text>
                  )}
                </g>
              );
            })}
            <text
              x={gx + (bw * algos.length) / 2}
              y={plotTop + plotH + 14}
              textAnchor="middle"
              fontSize={11}
              className="mono"
              style={{ fill: 'var(--muted)' }}
            >
              {k}
            </text>
          </g>
        );
      })}
      {algos.length > 1 && (
        <text x={x + w} y={y + 18} textAnchor="end" fontSize={11} className="mono">
          {algos.map((a) => (
            <tspan key={a} style={{ fill: `var(--c-${ALGO_TONE[a]})` }} fontWeight={700}>
              {' '}
              ■ {ALGO_NAME[a]}
            </tspan>
          ))}
        </text>
      )}
    </g>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần thay trang?</h2>
      <p>
        Tổng bộ nhớ ảo của mọi tiến trình thường lớn hơn RAM. Kernel chỉ giữ trong RAM những trang đang được dùng; khi cần nạp trang mới mà RAM
        đầy, nó phải chọn một trang “nạn nhân” để đẩy ra. Nếu trang đó bị sửa (dirty), kernel còn phải ghi nó xuống đĩa trước. Chọn sai nạn nhân
        thì vài lệnh sau lại phải đọc nó về: mỗi lần là một <b>page fault</b> tốn cỡ mili giây.
      </p>

      <h2>Bốn thuật toán</h2>
      <table>
        <thead>
          <tr>
            <th>Thuật toán</th>
            <th>Đuổi trang nào</th>
            <th>Ưu điểm</th>
            <th>Nhược điểm</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>FIFO</td>
            <td>Vào RAM sớm nhất</td>
            <td>Cực đơn giản, chỉ cần một hàng đợi</td>
            <td>Đuổi cả trang đang dùng liên tục; bị dị thường Belady</td>
          </tr>
          <tr>
            <td>LRU</td>
            <td>Lâu nhất chưa dùng</td>
            <td>Gần OPT với chương trình có tính cục bộ</td>
            <td>Theo dõi chính xác thứ tự dùng của mọi trang rất tốn; thua đậm với vòng lặp lớn hơn RAM</td>
          </tr>
          <tr>
            <td>OPT (Belady)</td>
            <td>Lâu nhất nữa mới dùng</td>
            <td>Ít lỗi nhất có thể</td>
            <td>Cần biết tương lai, chỉ dùng làm mốc so sánh</td>
          </tr>
          <tr>
            <td>Clock (second chance)</td>
            <td>Trang đầu tiên kim gặp có bit R = 0</td>
            <td>Rẻ: phần cứng tự bật bit R, kernel chỉ quét khi cần đuổi</td>
            <td>Chỉ xấp xỉ LRU; không phải thuật toán “stack” nên vẫn có thể gặp Belady</td>
          </tr>
        </tbody>
      </table>
      <p>
        Kết quả với chuỗi kinh điển <code>7 0 1 2 0 3 0 4 2 3 0 3 2 1 2 0 1 7 0 1</code> và 3 frame: FIFO 15, Clock 14, LRU 12, OPT 9 lỗi
        (trong tổng số lỗi có 6 “cold miss” bắt buộc do lần đầu chạm 6 trang khác nhau; chúng không nhất thiết là 6 lỗi đầu).
      </p>

      <h2>Dị thường Belady</h2>
      <p>
        Với chuỗi <code>1 2 3 4 1 2 5 1 2 3 4 5</code>, FIFO lỗi 9 lần khi có 3 frame nhưng 10 lần khi có 4 frame. Thêm RAM mà chậm hơn! LRU và
        OPT là các thuật toán “stack”: tập trang trong RAM với k frame luôn là tập con của tập trang với k+1 frame, nên chúng không bao giờ bị
        dị thường này. Clock cũng có thể bị: với chuỗi này, Clock lỗi 9 lần với 3 frame và 10 lần với 4 frame.
      </p>

      <h2>OS thật làm gì?</h2>
      <p>
        Không OS nào cài LRU chính xác: phải cập nhật danh sách ở <i>mỗi</i> lần truy cập bộ nhớ thì quá đắt. Thay vào đó phần cứng bật{' '}
        <b>bit accessed</b> trong PTE mỗi khi trang được dùng, và kernel dùng các biến thể của <b>Clock</b> (second chance): quét vòng tròn,
        trang có bit = 1 thì xoá bit và cho “cơ hội thứ hai”, trang có bit = 0 thì đuổi (biến thể phổ biến xét thêm bit dirty để ưu tiên đuổi trang sạch). Linux dùng các danh sách active/inactive tách riêng cho trang file và trang anonymous (từ 6.1 có thêm MGLRU),
        dựa trên ý tưởng tương tự. Mô phỏng ở đây đơn giản hoá: một tiến trình, số frame cố định, không phân biệt trang sạch/bẩn.
      </p>
      <p>
        Điểm quan trọng với backend: phần lớn RAM “đang dùng” trên server là <b>page cache</b> (nội dung file vừa đọc/ghi). Khi thiếu RAM,
        kernel đuổi trang page cache sạch trước (rẻ: chỉ cần bỏ, lần sau đọc lại từ file), rồi mới tới trang anonymous (heap, stack) phải ghi
        ra swap. Trang bẩn phải được ghi xuống đĩa trước khi đuổi, nên ghi nhiều mà RAM ít thì đuổi trang cũng chậm theo. Xem{' '}
        <a href="#/lesson/file-system">File system</a>.
      </p>

      <h2>Liên hệ backend</h2>
      <ul>
        <li>
          Cùng bài toán xuất hiện ở mọi tầng cache: Redis (<code>maxmemory-policy allkeys-lru</code>, <code>allkeys-lfu</code>), buffer pool của
          PostgreSQL/MySQL, CDN. Xem <a href="#/lesson/cache-aside">Cache-aside</a>. Redis cũng không chạy LRU chính xác: nó lấy mẫu vài key
          (<code>maxmemory-samples</code>, mặc định 5) rồi đuổi key cũ nhất trong mẫu.
        </li>
        <li>
          PostgreSQL <code>shared_buffers</code> dùng đúng ý tưởng Clock (“clock sweep” với bộ đếm <code>usage_count</code> 0–5 thay cho 1 bit
          R), và cho seq scan lớn dùng một <i>ring buffer</i> nhỏ riêng để không xả cache.
        </li>
        <li>
          Khi tập trang đang dùng (working set) lớn hơn RAM, máy rơi vào <b>thrashing</b>: gần như mọi truy cập đều page fault, CPU rảnh mà mọi
          thứ cực chậm. Trong container, giới hạn <code>memory.max</code> của cgroup tính cả page cache: chạm giới hạn thì kernel đuổi trang
          trong cgroup đó, đuổi không kịp thì OOM killer giết tiến trình (Kubernetes báo <code>OOMKilled</code>).
        </li>
        <li>
          Full table scan có thể “xả” sạch cache LRU. MySQL InnoDB chèn trang mới đọc vào giữa danh sách LRU (midpoint insertion) để scan không
          đẩy trang nóng ra ngoài.
        </li>
      </ul>
      <pre>
        <code>{`# Theo dõi swap-in/swap-out mỗi giây (cột si, so) và page cache (cột cache)
vmstat 1
free -h                              # buff/cache: RAM đang làm page cache
sar -B 1                             # majflt/s, pgscank/s: kernel phải quét để đuổi trang
grep -E 'pgmajfault|pswpin|pswpout' /proc/vmstat
grep -E 'Active|Inactive' /proc/meminfo   # các danh sách LRU của Linux

# Page fault của một tiến trình
ps -o pid,min_flt,maj_flt,cmd -p <pid>

# Redis: chính sách đuổi và số key đã bị đuổi
redis-cli CONFIG GET maxmemory-policy
redis-cli INFO stats | grep evicted_keys`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'page-replacement',
  section: 'os',
  order: 206,
  level: 'Middle',
  title: 'Thay trang: FIFO, LRU, OPT',
  short: 'Thay trang',
  summary: 'RAM đầy, cần đuổi một trang ra. Chọn sai trang thì page fault tăng vọt.',
  code: [{ name: 'replacement', lang: 'go', source: '', variants: REPL, caption: 'Đếm page fault với 3 cách chọn trang để đuổi' }],
  inputs: [
    {
      key: 'algo',
      label: 'Thuật toán',
      type: 'select',
      options: [
        { value: 'all', label: 'So sánh cả ba' },
        { value: 'fifo', label: 'FIFO' },
        { value: 'lru', label: 'LRU' },
        { value: 'opt', label: 'OPT (tối ưu)' },
        { value: 'clock', label: 'Clock (second chance, OS thật)' },
      ],
    },
    { key: 'frames', label: 'Số frame RAM', type: 'range', min: 2, max: 5 },
    {
      key: 'preset',
      label: 'Chuỗi tham chiếu',
      type: 'select',
      options: [
        { value: 'classic', label: 'Kinh điển: 7 0 1 2 0 3 0 4 …' },
        { value: 'belady', label: 'Belady: 1 2 3 4 1 2 5 1 2 3 4 5' },
        { value: 'loop', label: 'Vòng lặp: 1 2 3 4 1 2 3 4 …' },
        { value: 'locality', label: 'Cục bộ: trang 1, 2 dùng liên tục' },
      ],
    },
  ],
  defaults: { algo: 'all', frames: 3, preset: 'classic' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'danger', label: 'Page fault: trang vừa nạp' },
    { tone: 'ok', label: 'Hit' },
    { tone: 'kernel', label: 'FIFO' },
    { tone: 'net', label: 'LRU' },
    { tone: 'dns', label: 'OPT' },
    { tone: 'hw', label: 'Clock' },
  ],
};

export default lesson;
