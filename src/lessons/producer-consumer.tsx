import type { ReactNode } from 'react';
import type { CodeFile, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Pill, Slots, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Tid = 'P' | 'C1' | 'C2';
type Op = 'L' | 'C' | 'W' | 'R' | 'M' | 'S' | 'U';
type TState = 'run' | 'ready' | 'mutex' | 'cv' | 'done';
type Variant = 'correct' | 'if' | 'onecv';
type Speed = 'fast-consumer' | 'fast-producer' | 'balanced';

interface Th {
  pc: Op;
  st: TState;
  cv: string | null;
  item: string | null;
  iter: number;
}

interface S {
  variant: Variant;
  cap: number;
  buf: string[];
  count: number;
  owner: Tid | null;
  mq: Tid[];
  cvq: Record<string, Tid[]>;
  th: Record<Tid, Th>;
  cur: Tid | null;
  opText: Record<Tid, string>;
  timeline: { t: Tid; s: string; bad?: boolean; good?: boolean }[];
  total: number;
  bug: null | 'underflow' | 'deadlock';
  produced: number;
}

const PC: CodeFile['variants'] = {
  go: {
    file: 'pc.go',
    source: `// Bounded buffer: 1 mutex + 2 sync.Cond (thực tế Go dùng channel có buffer)
var buf [CAP]Item; var count int «decl»
var mu sync.Mutex «decl,sync»
var notFull, notEmpty = sync.NewCond(&mu), sync.NewCond(&mu) «decl,sync»

func put(x Item) { // producer
	mu.Lock() «pL»
	for count == CAP { // đầy → chờ «pC»
		notFull.Wait() // nhả mu + ngủ; thức dậy thì lấy lại mu «pW»
	}
	push(x); count++ «pM»
	notEmpty.Signal() // báo: có hàng «pS»
	mu.Unlock() «pU»
}

func take() Item { // consumer
	mu.Lock() «cL»
	for count == 0 { // rỗng → chờ «cC»
		notEmpty.Wait() «cW»
	}
	x := pop(); count-- «cM»
	notFull.Signal() // báo: có chỗ trống «cS»
	mu.Unlock() «cU»
	return x
}
`,
  },
  node: {
    file: 'pc.ts',
    source: `// Node: JS chạy trên 1 thread → không cần mutex; "ngủ" = await một Promise.
// Đoạn code giữa hai await chạy liền mạch, tự nó là vùng găng.
const buf: Item[] = []; let count = 0; «decl»
type Q = (() => void)[]; const notFull: Q = [], notEmpty: Q = []; // hàng chờ = các resolve «decl,sync»
const wait = (q: Q) => new Promise<void>((r) => q.push(r)); «decl,sync»
const signal = (q: Q) => q.shift()?.(); // đánh thức 1 người (nếu có)

async function put(x: Item) {                // producer
  // không có lock(): event loop chỉ chạy 1 callback một lúc «pL»
  while (count === CAP)                      // đầy → chờ «pC»
    await wait(notFull);                     // nhường event loop, ngủ tới khi được resolve «pW»
  buf.push(x); count++; «pM»
  signal(notEmpty);                          // báo: có hàng «pS»
} // return (hoặc await kế tiếp) = rời vùng găng «pU»

async function take(): Promise<Item> {       // consumer
  // không có lock() «cL»
  while (count === 0)                        // rỗng → chờ; vẫn phải while: «cC»
    await wait(notEmpty);                    // consumer khác có thể chạy trước khi ta được resume «cW»
  const x = buf.shift()!; count--; «cM»
  signal(notFull);                           // báo: có chỗ trống «cS»
  return x; // rời vùng găng «cU»
}
`,
  },
  java: {
    file: 'BoundedBuffer.java',
    source: `// Bounded buffer: 1 ReentrantLock + 2 Condition (đúng cách ArrayBlockingQueue làm)
final Item[] buf = new Item[CAP]; int count = 0; «decl»
final ReentrantLock m = new ReentrantLock(); «decl,sync»
final Condition notFull = m.newCondition(), notEmpty = m.newCondition(); «decl,sync»

void put(Item x) throws InterruptedException {  // producer
    m.lock(); «pL»
    try {
        while (count == CAP)                    // đầy → chờ «pC»
            notFull.await();                    // nhả m + ngủ; thức dậy thì lấy lại m «pW»
        push(x); count++; «pM»
        notEmpty.signal();                      // báo: có hàng «pS»
    } finally { m.unlock(); } «pU»
}

Item take() throws InterruptedException {       // consumer
    m.lock(); «cL»
    try {
        while (count == 0)                      // rỗng → chờ «cC»
            notEmpty.await(); «cW»
        Item x = pop(); count--; «cM»
        notFull.signal();                       // báo: có chỗ trống «cS»
        return x;
    } finally { m.unlock(); } «cU»
}
`,
  },
  csharp: {
    file: 'BoundedBuffer.cs',
    source: `// Bounded buffer bằng Monitor (thực tế: Channel.CreateBounded / BlockingCollection)
// Monitor chỉ có MỘT hàng chờ cho mỗi object → 2 cv không có sẵn, nên báo bằng PulseAll.
readonly Item[] buf = new Item[CAP]; int count = 0; «decl»
readonly object m = new();                      // vừa là mutex vừa là hàng chờ «decl,sync»

void Put(Item x)                                // producer
{
    Monitor.Enter(m);                           // = lock (m) { ... } «pL»
    while (count == CAP)                        // đầy → chờ «pC»
        Monitor.Wait(m);                        // nhả m + ngủ; thức dậy thì lấy lại m «pW»
    Push(x); count++; «pM»
    Monitor.PulseAll(m);                        // báo: có hàng (ai sai điều kiện tự ngủ lại) «pS»
    Monitor.Exit(m); «pU»
}

Item Take()                                     // consumer
{
    Monitor.Enter(m); «cL»
    while (count == 0)                          // rỗng → chờ «cC»
        Monitor.Wait(m); «cW»
    var x = Pop(); count--; «cM»
    Monitor.PulseAll(m);                        // báo: có chỗ trống «cS»
    Monitor.Exit(m); «cU»
    return x;
}
`,
  },
  rust: {
    file: 'pc.rs',
    source: `// Bounded buffer: Mutex<VecDeque> + 2 Condvar (count = q.len())
struct Buf { q: Mutex<VecDeque<Item>>, «decl,sync»
             not_full: Condvar, not_empty: Condvar } «decl,sync»

impl Buf {
    fn put(&self, x: Item) {                    // producer
        let mut q = self.q.lock().unwrap(); «pL»
        while q.len() == CAP {                  // đầy → chờ «pC»
            q = self.not_full.wait(q).unwrap(); // nhả khóa + ngủ; thức dậy thì lấy lại «pW»
        }
        q.push_back(x); «pM»
        self.not_empty.notify_one();            // báo: có hàng «pS»
    } // guard q bị drop = unlock «pU»

    fn take(&self) -> Item {                    // consumer
        let mut q = self.q.lock().unwrap(); «cL»
        while q.is_empty() {                    // rỗng → chờ «cC»
            q = self.not_empty.wait(q).unwrap(); «cW»
        }
        let x = q.pop_front().unwrap(); «cM»
        self.not_full.notify_one();             // báo: có chỗ trống «cS»
        x
    } // unlock «cU»
}
`,
  },
};

const PC_BUG: CodeFile['variants'] = {
  go: {
    file: 'pc_bug.go',
    source: `// Lỗi A: dùng if thay cho for
func take() Item {
	mu.Lock() «iL»
	if count == 0 { // ❌ chỉ kiểm tra MỘT lần «iC»
		notEmpty.Wait() «iW»
	}
	x := pop(); count-- // có thể lấy từ buffer rỗng «iM»
	notFull.Signal() «iS»
	mu.Unlock() «iU»
	return x
}

// Lỗi B: một sync.Cond chung + Signal
var cv = sync.NewCond(&mu) // dùng cho cả "đầy" lẫn "rỗng" «bdecl»
func put(x Item) {
	mu.Lock() «bpL»
	for count == CAP { cv.Wait() } «bpC,bpW»
	push(x); count++ «bpM»
	cv.Signal() // ❌ có thể đánh thức nhầm «bpS»
	mu.Unlock() «bpU»
}
func take() Item {
	mu.Lock() «bcL»
	for count == 0 { cv.Wait() } «bcC,bcW»
	x := pop(); count-- «bcM»
	cv.Signal() // ❌ có thể đánh thức consumer khác «bcS»
	mu.Unlock() «bcU»
	return x
}
`,
  },
  node: {
    file: 'pc_bug.ts',
    source: `// Lỗi A: dùng if thay cho while
async function take(): Promise<Item> {
  // không có lock() «iL»
  if (count === 0)                       // ❌ chỉ kiểm tra MỘT lần «iC»
    await wait(notEmpty); «iW»
  const x = buf.shift()!; count--;       // có thể lấy từ buffer rỗng (undefined) «iM»
  signal(notFull); «iS»
  return x; «iU»
}

// Lỗi B: một hàng chờ chung + signal
const cv: Q = [];                        // dùng cho cả "đầy" lẫn "rỗng" «bdecl»
async function put(x: Item) {
  // không có lock() «bpL»
  while (count === CAP) await wait(cv); «bpC,bpW»
  buf.push(x); count++; «bpM»
  signal(cv);                            // ❌ có thể đánh thức nhầm «bpS»
} «bpU»
async function take(): Promise<Item> {
  // không có lock() «bcL»
  while (count === 0) await wait(cv); «bcC,bcW»
  const x = buf.shift()!; count--; «bcM»
  signal(cv);                            // ❌ có thể đánh thức consumer khác «bcS»
  return x; // tất cả cùng await: Promise treo mãi «bcU»
}
`,
  },
  java: {
    file: 'BufferBug.java',
    source: `// Lỗi A: dùng if thay cho while
Item take() throws InterruptedException {
    m.lock(); «iL»
    try {
        if (count == 0)                  // ❌ chỉ kiểm tra MỘT lần «iC»
            notEmpty.await(); «iW»
        Item x = pop(); count--;         // có thể lấy từ buffer rỗng «iM»
        notFull.signal(); «iS»
        return x;
    } finally { m.unlock(); } «iU»
}

// Lỗi B: synchronized + wait/notify: mỗi object chỉ có MỘT wait set
final Object lock = new Object();        // dùng cho cả "đầy" lẫn "rỗng" «bdecl»
void put(Item x) throws InterruptedException {
    synchronized (lock) { «bpL»
        while (count == CAP) lock.wait(); «bpC,bpW»
        push(x); count++; «bpM»
        lock.notify();                   // ❌ có thể đánh thức nhầm «bpS»
    } «bpU»
}
Item take() throws InterruptedException {
    synchronized (lock) { «bcL»
        while (count == 0) lock.wait(); «bcC,bcW»
        Item x = pop(); count--; «bcM»
        lock.notify();                   // ❌ có thể đánh thức consumer khác «bcS»
        return x;
    } «bcU»
}
`,
  },
  csharp: {
    file: 'BufferBug.cs',
    source: `// Lỗi A: dùng if thay cho while
Item Take()
{
    Monitor.Enter(m); «iL»
    if (count == 0)                      // ❌ chỉ kiểm tra MỘT lần «iC»
        Monitor.Wait(m); «iW»
    var x = Pop(); count--;              // có thể lấy từ buffer rỗng «iM»
    Monitor.PulseAll(m); «iS»
    Monitor.Exit(m); «iU»
    return x;
}

// Lỗi B: một hàng chờ chung + Pulse (chỉ đánh thức MỘT thread)
readonly object cv = new();              // dùng cho cả "đầy" lẫn "rỗng" «bdecl»
void Put(Item x)
{
    Monitor.Enter(cv); «bpL»
    while (count == CAP) Monitor.Wait(cv); «bpC,bpW»
    Push(x); count++; «bpM»
    Monitor.Pulse(cv);                   // ❌ có thể đánh thức nhầm «bpS»
    Monitor.Exit(cv); «bpU»
}
Item Take()
{
    Monitor.Enter(cv); «bcL»
    while (count == 0) Monitor.Wait(cv); «bcC,bcW»
    var x = Pop(); count--; «bcM»
    Monitor.Pulse(cv);                   // ❌ có thể đánh thức consumer khác «bcS»
    Monitor.Exit(cv); «bcU»
    return x;
}
`,
  },
  rust: {
    file: 'pc_bug.rs',
    source: `// Lỗi A: dùng if thay cho while
fn take(&self) -> Item {
    let mut q = self.q.lock().unwrap(); «iL»
    if q.is_empty() {                    // ❌ chỉ kiểm tra MỘT lần «iC»
        q = self.not_empty.wait(q).unwrap(); «iW»
    }
    let x = q.pop_front().unwrap();      // buffer rỗng → None → panic «iM»
    self.not_full.notify_one(); «iS»
    x
} // unlock «iU»

// Lỗi B: một Condvar chung + notify_one
struct Buf { q: Mutex<VecDeque<Item>>, cv: Condvar } // cv cho cả "đầy" lẫn "rỗng" «bdecl»
fn put(&self, x: Item) {
    let mut q = self.q.lock().unwrap(); «bpL»
    while q.len() == CAP { q = self.cv.wait(q).unwrap(); } «bpC,bpW»
    q.push_back(x); «bpM»
    self.cv.notify_one();                // ❌ có thể đánh thức nhầm «bpS»
} // unlock «bpU»
fn take(&self) -> Item {
    let mut q = self.q.lock().unwrap(); «bcL»
    while q.is_empty() { q = self.cv.wait(q).unwrap(); } «bcC,bcW»
    let x = q.pop_front().unwrap(); «bcM»
    self.cv.notify_one();                // ❌ có thể đánh thức consumer khác «bcS»
    x
} // unlock «bcU»
`,
  },
};

const QUEUE_TXT = `// Go: channel có buffer chính là bounded buffer dựng sẵn
ch := make(chan Job, 2)
go func() { for _, j := range jobs { ch <- j }; close(ch) }() // đầy → ngủ
for j := range ch { handle(j) }                               // rỗng → ngủ

// Java: BlockingQueue (bên trong: ReentrantLock + 2 Condition)
BlockingQueue<Job> q = new ArrayBlockingQueue<>(2);
q.put(job);                                // đầy → chờ
Job j = q.take();                          // rỗng → chờ
boolean ok = q.offer(job, 100, MILLISECONDS); // chờ có hạn → backpressure
`;

// neo trong code: <tiền tố><Op>; R (lấy lại mutex sau khi thức) nằm cùng dòng với W
const ANCH: Record<'goodP' | 'goodC' | 'ifC' | 'oneP' | 'oneC', { file: string; p: string }> = {
  goodP: { file: 'pc', p: 'p' },
  goodC: { file: 'pc', p: 'c' },
  ifC: { file: 'pc_bug', p: 'i' },
  oneP: { file: 'pc_bug', p: 'bp' },
  oneC: { file: 'pc_bug', p: 'bc' },
};

function lineFor(v: Variant, t: Tid, op: Op): string {
  const key = t === 'P' ? (v === 'onecv' ? 'oneP' : 'goodP') : v === 'onecv' ? 'oneC' : v === 'if' ? 'ifC' : 'goodC';
  const A = ANCH[key];
  return `${A.file}:@${A.p}${op === 'R' ? 'W' : op}`;
}

type Tok = Tid | 'spur:C2';

const SCHED: Record<string, Tok[]> = {
  // C1 chờ, P đưa hàng, C2 chen ngang lấy mất, C1 kiểm tra lại
  'correct-fast-consumer': [
    'C1', 'C1', 'C1',
    'P', 'P', 'P', 'P', 'P',
    'C2', 'C2', 'C2', 'C2', 'C2',
    'C1', 'C1', 'C1',
    'P', 'P', 'P', 'P', 'P',
    'C1', 'C1', 'C1', 'C1', 'C1',
  ],
  // P nhanh: lấp đầy buffer rồi phải chờ not_full
  'correct-fast-producer': [
    'P', 'P', 'P', 'P', 'P',
    'P', 'P', 'P', 'P', 'P',
    'P', 'P', 'P',
    'C1', 'C1', 'C1', 'C1', 'C1',
    'P', 'P', 'P', 'P', 'P',
  ],
  // signal không ai nghe, spurious wakeup
  'correct-balanced': [
    'P', 'P', 'P', 'P', 'P',
    'C1', 'C1', 'C1', 'C1', 'C1',
    'C2', 'C2', 'C2',
    'spur:C2',
    'C2', 'C2', 'C2',
    'P', 'P', 'P', 'P', 'P',
    'C2', 'C2', 'C2', 'C2', 'C2',
  ],
  if: ['C1', 'C1', 'C1', 'P', 'P', 'P', 'P', 'P', 'C2', 'C2', 'C2', 'C2', 'C2', 'C1', 'C1'],
  onecv: [
    'C1', 'C1', 'C1',
    'C2', 'C2', 'C2',
    'P', 'P', 'P', 'P', 'P',
    'P', 'P', 'P',
    'C1', 'C1', 'C1', 'C1', 'C1',
    'C1', 'C1', 'C1',
    'C2', 'C2', 'C2',
  ],
};

const SHORT: Record<Op, string> = { L: 'L', C: '?', W: 'W', R: 'R', M: '±', S: 'S', U: 'U' };

function build(inputs: Record<string, unknown>) {
  const variant: Variant = (['correct', 'if', 'onecv'] as const).includes(String(inputs.variant) as Variant)
    ? (String(inputs.variant) as Variant)
    : 'correct';
  const speed: Speed = (['fast-consumer', 'fast-producer', 'balanced'] as const).includes(String(inputs.speed) as Speed)
    ? (String(inputs.speed) as Speed)
    : 'fast-consumer';
  const cap = variant === 'onecv' ? 1 : 2;
  const useWhile = variant !== 'if';
  const cvFull = variant === 'onecv' ? 'cv' : 'not_full';
  const cvEmpty = variant === 'onecv' ? 'cv' : 'not_empty';
  const sched = variant === 'correct' ? SCHED[`correct-${speed}`] : SCHED[variant];

  const th = (): Th => ({ pc: 'L', st: 'ready', cv: null, item: null, iter: 0 });
  const r = recorder<S>({
    variant,
    cap,
    buf: [],
    count: 0,
    owner: null,
    mq: [],
    cvq: variant === 'onecv' ? { cv: [] } : { not_full: [], not_empty: [] },
    th: { P: th(), C1: th(), C2: th() },
    cur: null,
    opText: { P: 'put(#1) sắp chạy', C1: 'take() sắp chạy', C2: 'take() sắp chạy' },
    timeline: [],
    total: 1,
    bug: null,
    produced: 0,
  });
  const s = r.state;

  /* ---------- Mở đầu ---------- */
  r.step({
    title: 'Producer–consumer qua một buffer có giới hạn',
    note: (
      <>
        <p>
          Thread <b>P</b> (producer) sinh việc và gọi <code>put()</code>; hai thread <b>C1, C2</b> (consumer) gọi <code>take()</code> để lấy việc ra
          xử lý. Giữa chúng là một <b>buffer {cap} chỗ</b>. Đây là hình mẫu của rất nhiều thứ: hàng đợi của thread pool, channel trong Go, pipe giữa
          hai tiến trình, consumer của message queue.
        </p>
        <p>
          Hai luật: buffer <b>đầy</b> thì producer phải chờ; buffer <b>rỗng</b> thì consumer phải chờ. "Chờ" phải là <b>ngủ</b> (không tốn CPU),
          không phải vòng lặp quay liên tục hỏi "có chưa?".
        </p>
        <p className="muted">
          {variant === 'correct'
            ? 'Bản này là bản đúng. Lịch chạy của các thread được chọn theo Inputs "tốc độ".'
            : 'Bản này có lỗi. Lịch chạy được chọn cố định để lỗi luôn lộ ra (Inputs "tốc độ" không áp dụng).'}{' '}
          Máy có 1 lõi, mỗi bước là một thao tác của một thread.
        </p>
      </>
    ),
    code: variant === 'onecv' ? 'pc_bug:@bdecl,@bpL,@bpC,@bpW,@bpM,@bpS,@bpU' : 'pc:@decl',
    log: log.os('tạo thread P, C1, C2'),
  });

  r.step({
    title:
      variant === 'onecv'
        ? 'Công cụ: 1 mutex + MỘT condition variable chung'
        : variant === 'if'
          ? 'Công cụ: mutex + 2 condition variable, nhưng kiểm tra bằng if'
          : 'Công cụ: 1 mutex + 2 condition variable',
    note: (
      <>
        <p>
          <b>Mutex</b> <code>m</code> bảo vệ <code>buf</code> và <code>count</code>: mọi lần đọc hay sửa đều phải giữ nó. <b>Condition variable</b>{' '}
          là một hàng chờ để ngủ cho tới khi "có ai báo điều kiện có thể đã đổi". Nó <b>không</b> chứa điều kiện, không nhớ gì cả: chỉ là chỗ để
          ngủ và chỗ để gọi nhau dậy.
        </p>
        {variant === 'onecv' ? (
          <p>
            Bản này dùng <b>một</b> cv chung <code>cv</code> cho cả producer (chờ "không đầy") lẫn consumer (chờ "không rỗng"), và đánh thức bằng{' '}
            <code>signal</code> (chỉ một thread). Buffer chỉ 1 chỗ để lỗi lộ ra nhanh.
          </p>
        ) : (
          <p>
            Hai cv tách biệt: producer ngủ trên <code>not_full</code>, consumer ngủ trên <code>not_empty</code>. Ai làm đổi trạng thái thì báo đúng
            hàng chờ bên kia.
            {variant === 'if' && (
              <>
                {' '}
                Nhưng consumer dùng <code>if (count == 0)</code> thay cho <code>while</code>.
              </>
            )}
          </p>
        )}
      </>
    ),
    code: variant === 'onecv' ? 'pc_bug:@bdecl' : variant === 'if' ? 'pc_bug:@iC,@iW' : 'pc:@sync',
  });

  /* ---------- Thực thi ---------- */
  const seen = { wait: false, lostSignal: false, wake: false, barge: false, recheck: false, relock: false, wrongWake: false };
  const other = (t: Tid) => (t === 'P' ? 'consumer' : 'producer');
  const wakeMutex = () => {
    const w = s.mq.shift();
    if (w) s.th[w].st = 'ready';
    return w;
  };

  for (let i = 0; i < sched.length && !s.bug; i++) {
    const tok = sched[i];
    const notes: ReactNode[] = [];
    const logs: LogEntry[] = [];
    let title = '';
    let bad = false;
    let good = false;

    if (tok === 'spur:C2') {
      const c2 = s.th.C2;
      if (c2.st === 'cv' && c2.cv) {
        s.cvq[c2.cv] = s.cvq[c2.cv].filter((x) => x !== 'C2');
        c2.st = 'ready';
        c2.cv = null;
      }
      s.cur = null;
      s.opText.C2 = 'thức dậy dù không ai signal';
      s.timeline.push({ t: 'C2', s: '⚡' });
      r.step(
        {
          title: 'Spurious wakeup: C2 thức dậy dù không ai gọi',
          note: (
            <>
              <p>
                POSIX cho phép <code>pthread_cond_wait</code> trả về <b>mà không có signal nào</b> (spurious wakeup). Nguyên nhân là chi tiết cài
                đặt: futex bị đánh thức bởi signal của hệ điều hành, hoặc thư viện chọn đánh thức dư cho đơn giản và nhanh. Java{' '}
                <code>Object.wait()</code>, <code>Condition.await()</code> và Rust <code>Condvar::wait</code> cũng có quy định y hệt. Go{' '}
                <code>sync.Cond</code> và Promise của Node không thức dư, nhưng vòng lặp kiểm tra lại vẫn bắt buộc vì lý do chen ngang.
              </p>
              <p>C2 sang READY. Nó sẽ giành lại mutex và quay về đầu vòng kiểm tra.</p>
            </>
          ),
          code: lineFor(variant, 'C2', 'W'),
          log: log.warn('C2: spurious wakeup'),
        },
        () => {},
      );
      continue;
    }

    const t = tok as Tid;
    const me = s.th[t];
    if (me.st !== 'ready' && me.st !== 'run') continue; // lịch không hợp lệ: bỏ qua
    for (const id of ['P', 'C1', 'C2'] as Tid[]) if (s.th[id].st === 'run') s.th[id].st = 'ready';
    me.st = 'run';
    s.cur = t;
    const op = me.pc;
    const code = lineFor(variant, t, op);
    const isP = t === 'P';
    const myCv = isP ? cvFull : cvEmpty;
    const theirCv = isP ? cvEmpty : cvFull;
    const cond = isP ? 'count == CAP' : 'count == 0';

    switch (op) {
      case 'L':
      case 'R': {
        const relock = op === 'R';
        if (s.owner === null) {
          s.owner = t;
          me.pc = relock ? (useWhile ? 'C' : 'M') : 'C';
          title = relock ? `${t}: giành lại mutex sau khi thức` : `${t}: lock(m)`;
          s.opText[t] = relock ? 'giành lại mutex' : 'lock(m)';
          if (!relock) {
            if (isP) me.item = `#${s.produced + 1}`;
            const waitingRelock = (['C1', 'C2'] as Tid[]).find((x) => x !== t && s.th[x].st === 'ready' && s.th[x].pc === 'R');
            if (waitingRelock && !seen.barge) {
              seen.barge = true;
              notes.push(
                <p key="barge">
                  {waitingRelock} đã được đánh thức nhưng <b>chưa kịp chạy</b>, nên {t} (vừa tới) lấy được mutex trước. Mutex không hứa ai được
                  đánh thức thì được vào trước. Hiện tượng "chen ngang" (barging) này hoàn toàn hợp lệ, và rất hay xảy ra trên máy nhiều lõi.
                </p>,
              );
              logs.push(log.warn(`${t} chen ngang trước ${waitingRelock}`));
            }
            notes.push(
              <p key="op">
                {t} vào vùng găng: từ giờ chỉ {t} được đọc và sửa <code>buf</code>, <code>count</code>.
              </p>,
            );
          } else {
            seen.relock = true;
            notes.push(
              <p key="op">
                <code>wait()</code> chưa trả về ngay khi được đánh thức: nó phải <b>lấy lại mutex</b> trước. Giờ {t} giữ mutex, hàm mới
                trả về.{' '}
                {useWhile ? (
                  <>Vì nằm trong vòng <code>while</code>, việc tiếp theo là kiểm tra lại điều kiện.</>
                ) : (
                  <>
                    Vì chỉ là <code>if</code>, {t} <b>đi thẳng xuống</b> lấy hàng, không kiểm tra lại.
                  </>
                )}
              </p>,
            );
          }
          logs.push(log.os(`${t}: lock(m) OK`));
        } else {
          me.st = 'mutex';
          if (!s.mq.includes(t)) s.mq.push(t);
          title = `${t}: mutex đang bị ${s.owner} giữ, ${t} ngủ chờ`;
          s.opText[t] = 'chờ mutex';
          bad = true;
          notes.push(
            <p key="op">
              {s.owner} đang giữ mutex nên {t} ngủ trong hàng chờ của mutex.
            </p>,
          );
          logs.push(log.warn(`${t}: chờ mutex`));
        }
        break;
      }
      case 'C': {
        const full = isP ? s.count >= cap : s.count <= 0;
        me.pc = full ? 'W' : 'M';
        const kw = t !== 'P' && !useWhile ? 'if' : 'while';
        title = `${t}: ${kw} (${cond})? count = ${s.count} → ${full ? 'phải chờ' : 'đi tiếp'}`;
        s.opText[t] = `${kw} (${cond})`;
        notes.push(
          <p key="op">
            {t} kiểm tra điều kiện <b>trong khi giữ mutex</b>: count = {s.count}, buffer {cap} chỗ.{' '}
            {full ? (isP ? 'Buffer đầy, không còn chỗ.' : 'Buffer rỗng, không có gì để lấy.') : isP ? 'Còn chỗ trống.' : 'Có hàng.'}
          </p>,
        );
        if (useWhile && me.cv === null && s.timeline.some((x) => x.t === t && x.s === 'R') && !seen.recheck) {
          // lần kiểm tra lại đầu tiên sau khi thức dậy
          const last = [...s.timeline].reverse().find((x) => x.t === t);
          if (last?.s === 'R') {
            seen.recheck = true;
            good = full;
            notes.push(
              <p key="re">
                {full ? (
                  <>
                    Đây là lúc vòng <code>while</code> cứu chương trình: {t} vừa được đánh thức, nhưng điều kiện <b>vẫn sai</b> (hàng đã bị lấy mất,
                    hoặc thức dậy vô cớ). {t} quay lại ngủ thay vì lấy từ buffer rỗng.
                  </>
                ) : (
                  <>
                    Kiểm tra lại sau khi thức là bắt buộc: được đánh thức chỉ có nghĩa là "điều kiện <i>có thể</i> đã đổi". Lần này điều kiện thật
                    sự đúng.
                  </>
                )}
              </p>,
            );
          }
        }
        logs.push(log.app(`${t}: ${cond}? ${full ? 'đúng → wait' : 'sai → tiếp'}`));
        break;
      }
      case 'W': {
        s.owner = null;
        const woke = wakeMutex();
        me.st = 'cv';
        me.cv = myCv;
        s.cvq[myCv].push(t);
        me.pc = 'R';
        title = `${t}: wait(${myCv}): nhả mutex và ngủ`;
        s.opText[t] = `${myCv}.wait()`;
        notes.push(
          <p key="op">
            {t} gọi <code>wait</code> trên <code>{myCv}</code> (C: <code>pthread_cond_wait</code>). Hàm này làm <b>hai việc trong một bước nguyên tử</b>: nhả mutex và xếp {t}{' '}
            vào hàng chờ của <code>{myCv}</code> rồi ngủ. {woke ? `${woke} đang chờ mutex nên được đánh thức.` : ''}
          </p>,
        );
        if (!seen.wait) {
          seen.wait = true;
          notes.push(
            <p key="why" className="muted">
              Vì sao phải nguyên tử? Nếu nhả mutex rồi mới đi ngủ, {other(t)} có thể chen vào đúng khe hở đó, thay đổi buffer và gọi signal{' '}
              <i>trước khi</i> {t} kịp nằm vào hàng chờ. Signal rơi vào khoảng không, {t} ngủ mãi: đó là lỗi <b>lost wakeup</b> kinh điển.
            </p>,
          );
        }
        logs.push(log.os(`${t}: unlock(m) + ngủ trên ${myCv}`));
        break;
      }
      case 'M': {
        if (isP) {
          s.produced += 1;
          const it = me.item ?? `#${s.produced}`;
          s.buf.push(it);
          s.count += 1;
          me.item = null;
          title = `${t}: push(${it}), count = ${s.count}`;
          s.opText[t] = `push(${it}); count++`;
          notes.push(
            <p key="op">
              {t} đặt {it} vào buffer. count = {s.count}/{cap}.
            </p>,
          );
          logs.push(log.app(`P: push ${it} → count=${s.count}`));
          good = true;
        } else if (s.count <= 0) {
          s.count -= 1;
          me.item = 'rác';
          s.bug = 'underflow';
          bad = true;
          title = `${t}: pop() trên buffer RỖNG → count = ${s.count}`;
          s.opText[t] = 'pop() → rác!';
          notes.push(
            <p key="op">
              ❌ {t} không kiểm tra lại, lấy từ buffer <b>rỗng</b>. <code>count</code> thành <b>{s.count}</b>, chỉ số vòng của buffer lệch, {t} nhận về
              dữ liệu rác (C: rác hoặc lại chính việc C2 vừa lấy; Go/Java/C#/Rust: panic hoặc exception; Node: undefined).
            </p>,
            <p key="why">
              Nguyên nhân: giữa lúc P signal và lúc C1 thật sự chạy lại, C2 đã chen vào lấy mất hàng. <code>if</code> chỉ kiểm tra lúc{' '}
              <i>trước khi</i> ngủ; khi thức dậy, điều kiện đó có thể đã sai. Spurious wakeup cũng dẫn tới đúng lỗi này, kể cả khi chỉ có một
              consumer.
            </p>,
          );
          logs.push(log.warn(`${t}: pop trên buffer rỗng → count=${s.count}`));
        } else {
          const it = s.buf.shift()!;
          s.count -= 1;
          me.item = it;
          title = `${t}: pop() → ${it}, count = ${s.count}`;
          s.opText[t] = `pop() → ${it}; count--`;
          notes.push(
            <p key="op">
              {t} lấy {it} ra khỏi buffer. count = {s.count}/{cap}.
            </p>,
          );
          logs.push(log.app(`${t}: pop ${it} → count=${s.count}`));
          good = true;
        }
        me.pc = 'S';
        break;
      }
      case 'S': {
        const q = s.cvq[theirCv];
        const w = q.shift();
        title = w ? `${t}: signal(&${theirCv}) đánh thức ${w}` : `${t}: signal(&${theirCv}): không ai đang chờ`;
        s.opText[t] = `cond_signal(&${theirCv})`;
        if (w) {
          s.th[w].st = 'ready';
          s.th[w].cv = null;
          const wrong = variant === 'onecv' && (w === 'P') === isP;
          if (wrong) {
            bad = true;
            seen.wrongWake = true;
            notes.push(
              <p key="op">
                ❌ {t} muốn báo cho <b>{other(t)}</b>, nhưng chỉ có một hàng chờ chung <code>cv</code>, và thread đứng đầu là <b>{w}</b>, cùng loại
                với {t}. <code>signal</code> chỉ đánh thức <b>một</b> thread, và lần đánh thức này bị <b>lãng phí</b>: {w} thức dậy, thấy điều kiện của
                nó vẫn sai, lại đi ngủ. Thread thật sự cần dậy ({s.cvq.cv.join(', ') || 'không còn ai'}) vẫn nằm trong hàng chờ.
              </p>,
            );
            logs.push(log.warn(`${t}: signal đánh thức nhầm ${w}`));
          } else {
            notes.push(
              <p key="op">
                {w} đang ngủ trên <code>{theirCv}</code> được chuyển sang <b>READY</b>. Chú ý: nó <b>chưa chạy</b> và {t} vẫn đang giữ mutex. Khi
                được lập lịch, {w} còn phải giành lại mutex.
              </p>,
            );
            logs.push(log.os(`${t}: signal(${theirCv}) → wake ${w}`));
          }
        } else {
          if (!seen.lostSignal) {
            seen.lostSignal = true;
            notes.push(
              <p key="op">
                Hàng chờ <code>{theirCv}</code> trống nên signal này <b>không có tác dụng gì</b> và cũng <b>không được ghi nhớ</b>. Condition variable
                không phải semaphore: không có bộ đếm. Ai tới chờ <i>sau</i> lần signal này sẽ không thấy nó. Vì thế code luôn kiểm tra điều kiện
                (count) dưới mutex trước khi quyết định ngủ, thay vì trông vào signal.
              </p>,
            );
          } else
            notes.push(
              <p key="op">
                Không ai chờ trên <code>{theirCv}</code>, signal không làm gì.
              </p>,
            );
          logs.push(log.os(`${t}: signal(${theirCv}) → không ai chờ`));
        }
        me.pc = 'U';
        break;
      }
      case 'U': {
        s.owner = null;
        const woke = wakeMutex();
        me.pc = 'L';
        me.iter += 1;
        title = `${t}: unlock(m)${isP ? '' : me.item ? `, xử lý ${me.item}` : ''}`;
        s.opText[t] = isP ? 'unlock; sinh việc kế tiếp' : `unlock; xử lý ${me.item ?? ''}`;
        notes.push(
          <p key="op">
            {t} nhả mutex{woke ? `, ${woke} đang chờ mutex được đánh thức` : ''}.{' '}
            {isP ? 'Producer ra ngoài vùng găng để chuẩn bị việc tiếp theo.' : `Consumer xử lý ${me.item ?? 'việc'} bên ngoài vùng găng: không giữ khoá trong lúc làm việc lâu.`}
          </p>,
        );
        if (!isP) me.item = null;
        logs.push(log.os(`${t}: unlock(m)`));
        break;
      }
    }

    s.timeline.push({ t, s: SHORT[op], bad, good });
    r.step({ title, note: <>{notes}</>, code, log: logs });

    if (variant === 'onecv' && (['P', 'C1', 'C2'] as Tid[]).every((x) => s.th[x].st === 'cv')) {
      s.bug = 'deadlock';
      s.cur = null;
      r.step(
        {
          title: 'Cả ba thread đều ngủ: chương trình treo',
          note: (
            <>
              <p>
                P, C1, C2 đều nằm trong hàng chờ <code>cv</code>. Không còn ai thức để gọi <code>signal</code>. Buffer rỗng, producer có việc nhưng
                đang ngủ chờ "không đầy" từ trước, còn lần đánh thức dành cho nó đã bị tiêu vào một consumer. CPU 0%, không lỗi, không log: chương
                trình <b>treo vĩnh viễn</b>.
              </p>
              <p>
                Cách sửa: dùng <b>hai</b> condition variable (mỗi loại thread chờ một hàng riêng, nên signal luôn trúng đúng loại), hoặc dùng{' '}
                broadcast (<code>Broadcast()</code>, <code>notifyAll()</code>, <code>PulseAll</code>, <code>notify_all</code>) để đánh thức tất cả, ai không hợp điều kiện thì tự ngủ lại (đúng nhưng
                tốn hơn).
              </p>
            </>
          ),
          code: 'pc_bug:@bpS,@bcS',
          log: log.warn('DEADLOCK: P, C1, C2 cùng ngủ trên cv'),
        },
        () => {},
      );
    }
  }

  /* ---------- Tổng kết ---------- */
  s.cur = null;
  if (s.bug === 'underflow') {
    r.step({
      title: 'Sửa: thay if bằng while',
      note: (
        <>
          <p>
            Quy tắc không có ngoại lệ: <b>luôn chờ trong vòng while</b>.
          </p>
          <pre>
            <code>{`while (count == 0)
    notEmpty.wait();   // nhả mutex, ngủ, thức dậy thì kiểm tra lại`}</code>
          </pre>
          <p>
            Thức dậy từ <code>wait</code> chỉ là một gợi ý "hãy nhìn lại". Có ba lý do điều kiện vẫn sai: thread khác chen ngang lấy mất, spurious
            wakeup, hoặc broadcast đánh thức nhiều thread mà chỉ một được hàng. Chọn bản <b>đúng</b> trong Inputs để thấy vòng while đưa C1 về ngủ
            lại trong cùng tình huống.
          </p>
        </>
      ),
      code: 'pc:@cC,@cW',
      log: log.ok('while (count == 0) wait()'),
    });
  } else if (s.bug !== 'deadlock') {
    r.step({
      title: `Kết thúc: count = ${s.count}, không mất việc, không ai lấy rỗng`,
      note: (
        <>
          <p>
            {speed === 'fast-producer' &&
              'Producer nhanh hơn: buffer đầy, P ngủ trên not_full mà không tốn CPU, và được consumer đánh thức đúng lúc có chỗ. Đây chính là backpressure: nguồn phát bị làm chậm theo tốc độ của bên xử lý.'}
            {speed === 'fast-consumer' &&
              'Consumer nhanh hơn: chúng ngủ trên not_empty khi không có việc. Khi C2 chen ngang lấy mất hàng, vòng while đưa C1 về ngủ lại thay vì lấy từ buffer rỗng.'}
            {speed === 'balanced' &&
              'Signal gửi khi không ai chờ thì mất, nhưng không sao vì consumer kiểm tra count trước khi ngủ. Spurious wakeup cũng vô hại nhờ vòng while.'}
          </p>
          <p className="muted">
            Ba thao tác đều dưới cùng một mutex: kiểm tra điều kiện, ngủ (nhả mutex nguyên tử), sửa buffer rồi signal.
          </p>
        </>
      ),
      log: log.ok(`count = ${s.count}`),
    });
  }

  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Bounded buffer đúng = <b>mutex</b> bảo vệ trạng thái + <b>hai condition variable</b> (not_full, not_empty) + <b>chờ trong while</b>. Đổi
          trạng thái thì signal hàng chờ bên kia. Trong thực tế hiếm khi bạn tự viết: Go channel, Java <code>BlockingQueue</code>, Python{' '}
          <code>queue.Queue</code> đã làm sẵn đúng như vậy.
        </p>
        <p>
          Thử đổi Inputs: <b>if thay while</b> (lấy từ buffer rỗng), <b>một cv chung</b> (đánh thức nhầm, treo cả ba), hoặc đổi <b>tốc độ</b> ở bản
          đúng để thấy producer phải chờ và spurious wakeup.
        </p>
      </>
    ),
    log: log.ok('mutex + 2 cv + while'),
  });

  const total = Math.max(1, s.timeline.length);
  for (const f of r.frames) f.state.total = total;
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const T_TONE: Record<Tid, Tone> = { P: 'app', C1: 'ok', C2: 'net' };
const ST_TXT: Record<TState, string> = { run: 'CHẠY', ready: 'SẴN SÀNG', mutex: 'CHỜ MUTEX', cv: 'NGỦ (CV)', done: 'XONG' };
const ST_TONE: Record<TState, Tone> = { run: 'ok', ready: 'kernel', mutex: 'danger', cv: 'dns', done: 'muted' };

function ThreadBox({ id, s, x, y }: { id: Tid; s: S; x: number; y: number }) {
  const t = s.th[id];
  const W = 230;
  const pill = ST_TXT[t.st];
  const pw = pill.length * 6.7 + 14;
  const holds = s.owner === id;
  return (
    <>
      <Box
        x={x}
        y={y}
        w={W}
        h={130}
        title={id === 'P' ? 'Producer P' : `Consumer ${id}`}
        sub={id === 'P' ? 'put()' : 'take()'}
        tone={T_TONE[id]}
        active={s.cur === id}
        dim={t.st === 'cv' && s.bug === 'deadlock'}
      />
      <Pill x={x + W - pw - 10} y={y + 10} text={pill} tone={ST_TONE[t.st]} solid={t.st === 'run'} />
      <Label x={x + 14} y={y + 66} size={12} mono weight={s.cur === id ? 700 : 400}>
        {s.cur === id ? '▶ ' : ''}
        {s.opText[id]}
      </Label>
      <Label x={x + 14} y={y + 90} size={13} tone={holds ? 'kernel' : t.st === 'cv' ? 'dns' : 'muted'}>
        {holds ? '🔒 đang giữ mutex' : t.st === 'cv' ? `ngủ trên ${t.cv}` : t.st === 'mutex' ? 'đang chờ mutex' : 'không giữ mutex'}
      </Label>
      <Label x={x + 14} y={y + 114} size={13} tone="muted">
        {t.item ? `trong tay: ${t.item}` : id === 'P' ? `đã sinh: ${s.produced}` : 'trong tay: —'}
      </Label>
    </>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const cvNames = Object.keys(s.cvq);
  const cellW = Math.min(30, 860 / s.total);

  return (
    <Stage label="Producer–consumer với mutex và condition variable">
      <Label x={20} y={30} size={18} weight={700}>
        {s.variant === 'correct' ? 'Bản đúng: while + 2 cv' : s.variant === 'if' ? 'Lỗi: if thay cho while' : 'Lỗi: một cv chung + signal'}
      </Label>
      <Label x={940} y={30} size={16} weight={700} anchor="end" tone={s.bug ? 'danger' : s.cur ? T_TONE[s.cur] : 'muted'}>
        {s.bug === 'deadlock' ? 'cả 3 thread ngủ · treo' : s.bug === 'underflow' ? 'lấy từ buffer rỗng!' : `CPU (1 lõi): ${s.cur ?? '—'}`}
      </Label>

      <ThreadBox id="P" s={s} x={20} y={48} />
      <ThreadBox id="C1" s={s} x={710} y={48} />
      <ThreadBox id="C2" s={s} x={710} y={192} />

      {/* Buffer */}
      <Box x={266} y={48} w={428} h={130} title={`Buffer (CAP = ${s.cap})`} sub="dữ liệu dùng chung" tone="hw" />
      <Slots
        x={286}
        y={102}
        items={s.buf.map((b) => ({ id: 'b' + b, text: b, tone: 'app' as Tone }))}
        capacity={s.cap}
        slotW={80}
        slotH={34}
        tone="hw"
      />
      <Label x={676} y={128} anchor="end" size={20} weight={700} mono tone={s.count < 0 ? 'danger' : undefined}>
        count = {s.count}
      </Label>
      <Label x={676} y={160} anchor="end" size={13} tone="muted">
        {s.count >= s.cap ? 'đầy' : s.count <= 0 ? (s.count < 0 ? 'hỏng!' : 'rỗng') : 'còn chỗ'}
      </Label>

      {/* Mutex */}
      <Box x={20} y={192} w={230} h={134} title="mutex m" sub="bảo vệ buf, count" tone="kernel" active={s.owner !== null} />
      <text x={34} y={262} fontSize={14}>
        giữ bởi:{' '}
        <tspan fontWeight={700} style={{ fill: s.owner ? `var(--c-${T_TONE[s.owner]})` : 'var(--muted)' }}>
          {s.owner ?? '(tự do)'}
        </tspan>
      </text>
      <text x={34} y={290} fontSize={14}>
        hàng chờ:{' '}
        <tspan fontWeight={700} style={{ fill: s.mq.length ? 'var(--c-danger)' : 'var(--muted)' }}>
          {s.mq.length ? s.mq.join(', ') : '(trống)'}
        </tspan>
      </text>

      {/* Condition variables */}
      <Box
        x={266}
        y={192}
        w={428}
        h={134}
        title={cvNames.length === 1 ? 'condition variable (chung)' : 'condition variables'}
        sub="hàng chờ để ngủ · không nhớ signal"
        tone="dns"
        active={cvNames.some((n) => s.cvq[n].length > 0)}
      />
      {cvNames.map((n, i) => {
        const y = 266 + i * 30;
        const q = s.cvq[n];
        return (
          <g key={n}>
            <text x={282} y={y} fontSize={14} className="mono">
              {n}:
            </text>
            {q.length === 0 ? (
              <text x={392} y={y} fontSize={13} style={{ fill: 'var(--muted)' }}>
                (không ai ngủ)
              </text>
            ) : (
              q.map((w, k) => <Pill key={w} x={392 + k * 52} y={y - 15} text={w} tone={T_TONE[w]} solid />)
            )}
          </g>
        );
      })}

      {/* Dòng thời gian */}
      <Label x={20} y={360} size={13} weight={600}>
        Thứ tự thực thi (L lock · ? kiểm tra · W wait · R giành lại mutex · ± push/pop · S signal · U unlock · ⚡ spurious)
      </Label>
      {(['P', 'C1', 'C2'] as Tid[]).map((id, li) => (
        <g key={id}>
          <Label x={22} y={392 + li * 40} size={13} mono weight={700} tone={T_TONE[id]}>
            {id}
          </Label>
          <rect x={60} y={374 + li * 40} width={880} height={30} rx={6} style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '4 4' }} />
        </g>
      ))}
      {s.timeline.map((c, i) => {
        const li = c.t === 'P' ? 0 : c.t === 'C1' ? 1 : 2;
        const x = 64 + i * cellW;
        return (
          <g key={i} className={`tone-${c.bad ? 'danger' : T_TONE[c.t]}`}>
            <rect
              x={x}
              y={377 + li * 40}
              width={cellW - 3}
              height={24}
              rx={4}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: i === s.timeline.length - 1 ? 2.5 : 1.2 }}
            />
            <text x={x + (cellW - 3) / 2} y={393 + li * 40} textAnchor="middle" fontSize={11} fontWeight={700} className="mono">
              {c.s}
            </text>
          </g>
        );
      })}
      <Label x={480} y={516} anchor="middle" size={12} tone="muted">
        ô đỏ = bước sai (lấy từ buffer rỗng, đánh thức nhầm, phải chờ mutex)
      </Label>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần bounded buffer?</h2>
      <p>
        Hai nhóm thread làm việc với tốc độ khác nhau: nhóm sinh việc (nhận request, đọc file, nhận message) và nhóm xử lý việc. Đặt một hàng đợi ở
        giữa để hai bên không phải chờ nhau từng việc một. Hàng đợi phải có <b>giới hạn</b>: nếu không, khi producer nhanh hơn kéo dài, hàng đợi
        phình tới khi hết RAM. Giới hạn biến tình huống đó thành <b>backpressure</b>: producer bị chặn lại, tự động chậm theo consumer.
      </p>
      <p>
        Bạn gặp mẫu này khắp nơi: hàng đợi task của <a href="#/lesson/thread-pool">thread pool</a>, Go channel, pipe <code>a | b</code> (kernel
        chặn <code>write</code> khi pipe buffer 64 KB đầy), socket buffer, consumer của <a href="#/lesson/message-queue">message queue</a>.
      </p>

      <h2>Ba công cụ và vai trò của từng cái</h2>
      <table>
        <thead>
          <tr>
            <th>Công cụ</th>
            <th>Làm gì</th>
            <th>Không làm gì</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Mutex</td>
            <td>Chỉ một thread đọc/sửa buffer và count tại một thời điểm</td>
            <td>Không giúp "chờ tới khi có hàng"</td>
          </tr>
          <tr>
            <td>Condition variable</td>
            <td>Hàng chờ để ngủ; signal đánh thức 1, broadcast đánh thức tất cả</td>
            <td>Không chứa điều kiện, không nhớ signal khi không ai chờ</td>
          </tr>
          <tr>
            <td>Vòng while</td>
            <td>Kiểm tra lại điều kiện mỗi lần thức dậy</td>
            <td>—</td>
          </tr>
        </tbody>
      </table>
      <p>
        <code>pthread_cond_wait(&amp;cv, &amp;m)</code> phải được gọi khi <b>đang giữ</b> <code>m</code>. Nó nhả <code>m</code> và đi ngủ{' '}
        <b>nguyên tử</b>, rồi khi được đánh thức thì <b>giành lại</b> <code>m</code> trước khi trả về. Trên Linux, cả mutex lẫn condvar đều dựng trên{' '}
        <code>futex</code>: không tranh chấp thì không vào kernel; phải ngủ thì gọi <code>futex(FUTEX_WAIT)</code>.
      </p>

      <h2>Ba lỗi kinh điển</h2>
      <table>
        <thead>
          <tr>
            <th>Lỗi</th>
            <th>Chuyện gì xảy ra</th>
            <th>Sửa</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>if</code> thay cho <code>while</code>
            </td>
            <td>Thức dậy nhưng điều kiện đã sai (bị chen ngang, spurious wakeup) → lấy từ buffer rỗng / ghi vào buffer đầy</td>
            <td>Luôn chờ trong while</td>
          </tr>
          <tr>
            <td>Lost wakeup</td>
            <td>
              Kiểm tra điều kiện không giữ mutex, hoặc nhả mutex rồi mới ngủ: signal tới đúng khe hở, không ai nhận, thread ngủ mãi
            </td>
            <td>Kiểm tra và wait dưới cùng một mutex; chỉ dùng cond_wait (nguyên tử)</td>
          </tr>
          <tr>
            <td>Một cv chung + signal</td>
            <td>signal đánh thức nhầm loại thread; lần đánh thức bị tiêu phí, thread cần dậy ngủ tiếp → có thể treo cả hệ thống</td>
            <td>Hai cv riêng, hoặc broadcast / notifyAll</td>
          </tr>
        </tbody>
      </table>
      <p>
        Trong Java, <code>synchronized</code> + <code>wait()</code>/<code>notify()</code> chỉ có <b>một</b> hàng chờ cho mỗi object, đúng như lỗi B.
        Đó là lý do lời khuyên kinh điển là dùng <code>notifyAll()</code>, hoặc tốt hơn là <code>ReentrantLock</code> với hai <code>Condition</code>{' '}
        (chính là cách <code>ArrayBlockingQueue</code> được viết).
      </p>

      <h2>Signal trước hay sau unlock?</h2>
      <p>
        Cả hai đều đúng nếu điều kiện được kiểm tra bằng while. Signal khi còn giữ mutex (như code ở đây) đơn giản và an toàn hơn khi có nhiều
        cv/đối tượng bị huỷ. Signal sau unlock có thể giảm một lần "thức dậy rồi lại chờ mutex", nhưng thư viện hiện đại (glibc, Java) đã tối ưu
        trường hợp đầu.
      </p>

      <h2>Liên hệ: Go channel, BlockingQueue, message queue</h2>
      <ul>
        <li>
          <b>Go</b>: <code>make(chan T, n)</code> là bounded buffer có sẵn: gửi vào channel đầy thì goroutine ngủ, nhận từ channel rỗng thì ngủ.{' '}
          <code>select</code> với <code>default</code> hoặc <code>time.After</code> cho phép thử không chờ hoặc chờ có hạn. Channel không buffer (n =
          0) là điểm hẹn: gửi chờ tới khi có người nhận.
        </li>
        <li>
          <b>Java</b>: <code>put/take</code> chờ vô hạn, <code>offer/poll</code> có timeout, <code>add/remove</code> ném exception. Producer của API
          nên dùng <code>offer</code> có timeout để trả 503 thay vì treo.
        </li>
        <li>
          <b>Hệ phân tán</b>: Kafka, RabbitMQ là producer–consumer giữa các tiến trình. Prefetch/<code>max.poll.records</code> đóng vai trò giới hạn
          buffer phía consumer. Xem <a href="#/lesson/backpressure">Backpressure</a>.
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Đừng tự viết nếu không bắt buộc.</b> Dùng hàng đợi của thư viện chuẩn; code tay với condvar là nơi các lỗi ở trên sống sót qua review
          và test vì chúng chỉ lộ ra dưới tải.
        </li>
        <li>
          <b>Kích thước buffer là quyết định thiết kế</b>: quá nhỏ thì producer và consumer liên tục chờ nhau (throughput giảm); quá lớn thì giấu
          quá tải và tăng latency (việc nằm chờ lâu). Đo thời gian chờ trong hàng đợi.
        </li>
        <li>
          <b>Tắt máy gọn</b>: cần cách báo "hết việc" cho consumer (đóng channel, poison pill, cờ <code>closed</code> + broadcast). Quên bước này là
          consumer ngủ mãi trên cv khi shutdown.
        </li>
        <li>
          <b>Khoá ngắn</b>: chỉ thao tác buffer trong vùng găng; xử lý item sau khi unlock. Giữ mutex trong lúc gọi DB biến cả hệ thống thành đơn
          luồng.
        </li>
        <li>
          Cấu trúc lock-free (ring buffer của LMAX Disruptor, <code>ConcurrentLinkedQueue</code>) tránh mutex bằng CAS, đổi lại phức tạp hơn nhiều.
          Xem <a href="#/lesson/cas-lockfree">CAS &amp; lock-free</a>.
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Chờ bằng vòng lặp bận (<code>while (count == 0) {'{}'}</code> không ngủ): đốt 100% một lõi, và không có memory barrier nên có thể lặp mãi.</li>
        <li>
          Dùng <code>if</code> quanh <code>wait()</code>.
        </li>
        <li>Gọi signal mà không sửa trạng thái dưới mutex, hoặc sửa trạng thái ngoài mutex.</li>
        <li>
          <code>notify()</code> thay vì <code>notifyAll()</code> khi nhiều loại thread chờ trên cùng object.
        </li>
        <li>Hàng đợi không giới hạn giữa hai thành phần có tốc độ khác nhau.</li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>
          <b>Vì sao cond_wait phải gọi trong vòng while?</b> Spurious wakeup và thread khác có thể đổi trạng thái giữa lúc được signal và lúc giành
          lại mutex.
        </li>
        <li>
          <b>Vì sao cond_wait nhận cả mutex?</b> Để nhả mutex và ngủ nguyên tử, tránh lost wakeup.
        </li>
        <li>
          <b>Condition variable khác semaphore thế nào?</b> Semaphore có bộ đếm, nhớ số lần post; cv không nhớ gì, signal khi không ai chờ thì mất.
        </li>
        <li>
          <b>notify và notifyAll khác gì, khi nào notify gây treo?</b> Khi nhiều loại điều kiện dùng chung một hàng chờ.
        </li>
        <li>
          <b>Làm producer–consumer giữa hai service thì sao?</b> Message queue; giới hạn bằng prefetch, độ dài hàng đợi và chính sách khi đầy.
        </li>
      </ol>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Thread đang ngủ ở đâu? (futex = chờ mutex hoặc condvar)
top -H -p <pid>
cat /proc/<pid>/task/<tid>/wchan; echo        # futex_wait_queue
strace -f -e trace=futex -p <pid>             # FUTEX_WAIT / FUTEX_WAKE liên tục
gdb -p <pid> -batch -ex "thread apply all bt" # pthread_cond_wait trong stack

# Java: thread nào chờ trên Condition nào
jstack <pid> | grep -B2 -A8 'WAITING (parking)'

# Bắt race và lỗi đồng bộ
gcc -fsanitize=thread -g pc.c -o pc && ./pc
go test -race ./...

# Pipe là bounded buffer của kernel: writer bị chặn khi 64 KB đầy
yes | (sleep 5; head -c 10)                   # yes ngủ ở pipe_write`}</code>
      </pre>
      <p>
        Nền tảng: <a href="#/lesson/threads-sync">Thread, race condition &amp; mutex</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'producer-consumer',
  section: 'os',
  order: 210,
  level: 'Junior',
  title: 'Producer–consumer với mutex & condition variable',
  short: 'Producer–consumer',
  summary: 'Hàng đợi có giới hạn giữa hai nhóm thread: chờ khi đầy, chờ khi rỗng, và lỗi lost wakeup.',
  code: [
    { name: 'pc', lang: 'go', source: '', variants: PC, caption: 'Bản đúng: mutex + not_full + not_empty + while' },
    { name: 'pc_bug', lang: 'go', source: '', variants: PC_BUG, caption: 'Hai bản lỗi: if thay while, một cv chung' },
    { name: 'queue.go+java', lang: 'text', source: QUEUE_TXT, caption: 'Thực tế: Go channel, Java BlockingQueue' },
  ],
  inputs: [
    {
      key: 'variant',
      label: 'Phiên bản',
      type: 'select',
      options: [
        { value: 'correct', label: 'Đúng: while + 2 condition variable' },
        { value: 'if', label: 'Lỗi: if thay cho while' },
        { value: 'onecv', label: 'Lỗi: một cv chung + signal' },
      ],
    },
    {
      key: 'speed',
      label: 'Tốc độ (bản đúng)',
      type: 'select',
      options: [
        { value: 'fast-consumer', label: 'Consumer nhanh hơn (chen ngang)' },
        { value: 'fast-producer', label: 'Producer nhanh hơn (buffer đầy)' },
        { value: 'balanced', label: 'Cân bằng (spurious wakeup)' },
      ],
      hint: 'Bản lỗi dùng lịch cố định để lỗi luôn xảy ra',
    },
  ],
  defaults: { variant: 'correct', speed: 'fast-consumer' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Producer P' },
    { tone: 'ok', label: 'Consumer C1 / đang chạy' },
    { tone: 'net', label: 'Consumer C2' },
    { tone: 'kernel', label: 'Mutex / sẵn sàng' },
    { tone: 'dns', label: 'Condition variable / đang ngủ' },
    { tone: 'danger', label: 'Lỗi / chờ mutex' },
  ],
};

export default lesson;
