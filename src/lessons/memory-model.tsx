import type { ReactNode } from 'react';
import type { CodeFile, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Mover, Pill, Stage, Wire, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Scn = 'flag' | 'dcl' | 'counter';
type Sync = 'none' | 'atomic' | 'mutex';
type Arch = 'x86' | 'arm';

interface SbTok {
  id: string;
  core: 'A' | 'B';
  v: string;
  text: string;
  at: 'sb' | 'mem';
}
interface Ev {
  id: string;
  lane: 'A' | 'B';
  text: string;
  tone: Tone;
}
interface Edge {
  from: string;
  to: string;
  kind: 'po' | 'sw' | 'race';
}
interface MemRow {
  name: string;
  val: string;
  tone: Tone;
}

interface S {
  aCode: string[];
  bCode: string[];
  aPc: number[];
  bPc: number[];
  aReg: string[];
  bReg: string[];
  aState: string;
  bState: string;
  sb: SbTok[];
  mem: MemRow[];
  compTitle: string;
  comp: string[];
  compTone: Tone;
  evs: Ev[];
  edges: Edge[];
  verdict: { lines: string[]; tone: Tone } | null;
  lock: 'A' | 'B' | null;
  hl: string[];
}

const ARCH_LABEL: Record<Arch, string> = { x86: 'x86-64 (TSO)', arm: 'ARM64 (Graviton, Apple M)' };
const SYNC_LABEL: Record<Sync, string> = { none: 'không đồng bộ', atomic: 'atomic / volatile', mutex: 'mutex' };
const SCN_LABEL: Record<Scn, string> = { flag: 'Cờ báo hiệu', dcl: 'Double-checked locking', counter: 'Bộ đếm count++' };

/* ---------------- Code 5 ngôn ngữ ---------------- */

const FLAG: CodeFile['variants'] = {
  go: {
    file: 'signal.go',
    source: `// signal.go: cờ báo hiệu giữa 2 goroutine (Go memory model, bản 2022)
var (
	data   int
	ready  bool        // SAI: biến thường, 2 goroutine cùng đụng = data race
	readyA atomic.Bool // atomic của Go là seq-cst, tạo happens-before
	mu     sync.Mutex
)

// --- không đồng bộ ---
func writer() { data = 42; ready = true } «data,ready»
func reader() {
	for !ready { } // compiler được phép đọc ready một lần rồi lặp mãi «spin»
	fmt.Println(data) // có thể in 0 «read»
}

// --- atomic ---
func writerA() { data = 42; readyA.Store(true) } // ghi phía trên "đi theo" Store «rel»
func readerA() {
	for !readyA.Load() { runtime.Gosched() } // Load thấy true ⇒ thấy data = 42 «acq»
	fmt.Println(data) «reada»
}

// --- mutex ---
func writerM() { mu.Lock(); data = 42; ready = true; mu.Unlock() } «lockw»
func readerM() {
	for { mu.Lock(); r := ready; mu.Unlock(); if r { break } } «lockr»
	fmt.Println(data) «readm»
}
`,
  },
  node: {
    file: 'signal.ts',
    source: `// signal.ts: JS chỉ chia sẻ bộ nhớ qua SharedArrayBuffer + worker_threads.
// Code Node thường không chia sẻ biến giữa các thread nên rất hiếm gặp lỗi này.
const m = new Int32Array(new SharedArrayBuffer(8));
const DATA = 0, READY = 1;

// --- không đồng bộ: đọc/ghi thường vào SAB không có thứ tự ---
function writer() { m[DATA] = 42; m[READY] = 1; } «data,ready»
function reader() {
  while (m[READY] === 0) {} // JIT được phép đọc một lần rồi lặp mãi «spin»
  console.log(m[DATA]); // có thể in 0 «read»
}

// --- Atomics: seq-cst, tạo happens-before ---
function writerA() { m[DATA] = 42; Atomics.store(m, READY, 1); } «rel»
function readerA() {
  while (Atomics.load(m, READY) === 0) {} «acq»
  console.log(m[DATA]); // chắc chắn 42 «reada»
}

// --- chờ kiểu khoá: Atomics.wait/notify (futex), không đốt CPU ---
function writerM() { m[DATA] = 42; Atomics.store(m, READY, 1); Atomics.notify(m, READY); } «lockw»
function readerM() {
  while (Atomics.load(m, READY) === 0) Atomics.wait(m, READY, 0); «lockr»
  console.log(m[DATA]); «readm»
}
`,
  },
  java: {
    file: 'Signal.java',
    source: `// Signal.java: cờ báo hiệu giữa 2 thread (Java Memory Model, JSR-133)
int data;
boolean ready;                 // SAI: field thường
volatile boolean readyV;       // volatile: ghi = release, đọc = acquire (thực ra seq-cst)
final Object lock = new Object();

void writer() { data = 42; ready = true; } «data,ready»
void reader() {
    while (!ready) { }  // JIT C2 đọc ready một lần rồi lặp mãi «spin»
    System.out.println(data); // có thể in 0 «read»
}

void writerA() { data = 42; readyV = true; } «rel»
void readerA() {
    while (!readyV) Thread.onSpinWait(); «acq»
    System.out.println(data); // chắc chắn 42 «reada»
}

void writerM() { synchronized (lock) { data = 42; ready = true; } } «lockw»
void readerM() {
    while (true) { synchronized (lock) { if (ready) break; } } «lockr»
    System.out.println(data); «readm»
}
`,
  },
  csharp: {
    file: 'Signal.cs',
    source: `// Signal.cs: .NET memory model
int data;
bool ready;                    // SAI: field thường
readonly object gate = new();

void Writer() { data = 42; ready = true; } «data,ready»
void Reader() {
    while (!ready) { }  // JIT bản Release đọc ready một lần rồi lặp mãi «spin»
    Console.WriteLine(data); // có thể in 0 «read»
}

void WriterA() { data = 42; Volatile.Write(ref ready, true); } // release «rel»
void ReaderA() {
    while (!Volatile.Read(ref ready)) Thread.SpinWait(1); // acquire «acq»
    Console.WriteLine(data); // chắc chắn 42 «reada»
}

void WriterM() { lock (gate) { data = 42; ready = true; } } «lockw»
void ReaderM() {
    while (true) { lock (gate) { if (ready) break; } } «lockr»
    Console.WriteLine(data); «readm»
}
`,
  },
  rust: {
    file: 'signal.rs',
    source: `// signal.rs: Rust an toàn không cho data race: biến thường chia sẻ thì không biên dịch.
// Gần nhất với "không đồng bộ" là atomic Relaxed: không rách giá trị, nhưng không có thứ tự.
use std::sync::{atomic::{AtomicBool, AtomicU32, Ordering::*}, Mutex};
static DATA: AtomicU32 = AtomicU32::new(0);
static READY: AtomicBool = AtomicBool::new(false);
static M: Mutex<(u32, bool)> = Mutex::new((0, false));

fn writer() { DATA.store(42, Relaxed); READY.store(true, Relaxed); } «data,ready»
fn reader() {
    while !READY.load(Relaxed) {} // không treo, nhưng không kéo DATA theo «spin»
    println!("{}", DATA.load(Relaxed)); // ARM: có thể in 0 «read»
}

fn writer_a() { DATA.store(42, Relaxed); READY.store(true, Release); } «rel»
fn reader_a() {
    while !READY.load(Acquire) { std::hint::spin_loop(); } «acq»
    println!("{}", DATA.load(Relaxed)); // chắc chắn 42 «reada»
}

fn writer_m() { *M.lock().unwrap() = (42, true); } «lockw»
fn reader_m() {
    let d = loop { let g = M.lock().unwrap(); if g.1 { break g.0; } }; «lockr»
    println!("{d}"); «readm»
}
`,
  },
};

const SINGLETON: CodeFile['variants'] = {
  go: {
    file: 'config.go',
    source: `// config.go: khởi tạo lười đúng một lần
var (
	inst *Config // SAI: check 1 đọc không khoá = data race «decl»
	mu   sync.Mutex
)
// sửa kiểu DCL: inst atomic.Pointer[Config], check 1 dùng Load(), công bố bằng Store() «decl»

func GetBroken() *Config {
	if inst == nil { // check 1, không khoá «check1»
		mu.Lock() «lock»
		defer mu.Unlock() «lock»
		if inst == nil { // check 2, có khoá «check2»
			inst = &Config{Port: 5432, URL: "db:5432"} // cấp phát + ghi field + công bố «new»
		}
	}
	return inst
}

// Đúng và gọn: sync.OnceValue (Go 1.21+), đường nhanh chỉ là một atomic load
var GetConfig = sync.OnceValue(func() *Config { «once»
	return &Config{Port: 5432, URL: "db:5432"} «once»
}) «once»
`,
  },
  node: {
    file: 'config.ts',
    source: `// config.ts: JS chạy trên một thread nên không có object "dở dang" giữa hai thread
let inst: Config | null = null; // mỗi worker_thread có bản riêng, không chia sẻ «decl»

export function getConfig(): Config {
  if (inst === null) { // tại một thời điểm chỉ một đoạn JS chạy «check1,check2»
    inst = new Config(5432, "db:5432"); // không ai thấy object dở dang «new»
  }
  return inst; «once»
}

// Bẫy của Node là bản async: 2 request cùng await sẽ khởi tạo 2 lần «lock»
let pending: Promise<Config> | null = null;
export const getConfigAsync = () => (pending ??= loadConfigFromVault()); // giữ Promise «lock»
`,
  },
  java: {
    file: 'ConfigHolder.java',
    source: `// ConfigHolder.java
private static Config inst;    // SAI. DCL đúng cần: private static volatile Config inst; «decl»
private static final Object LOCK = new Object();

static Config getBroken() {
    if (inst == null) {                      // check 1, không khoá «check1»
        synchronized (LOCK) { «lock»
            if (inst == null)                // check 2, có khoá «check2»
                inst = new Config(5432, "db:5432"); // alloc + constructor + công bố «new»
        } «lock»
    }
    return inst;
}

// Đúng và gọn nhất: holder class, JVM khởi tạo class đúng một lần và an toàn
private static final class Holder { static final Config INST = new Config(5432, "db:5432"); } «once»
static Config get() { return Holder.INST; } «once»
`,
  },
  csharp: {
    file: 'ConfigProvider.cs',
    source: `// ConfigProvider.cs
static Config? inst;           // SAI. DCL đúng cần volatile hoặc Volatile.Read/Write «decl»
static readonly object Gate = new();

static Config GetBroken() {
    if (inst == null) {                      // check 1, không khoá «check1»
        lock (Gate) { «lock»
            if (inst == null)                // check 2, có khoá «check2»
                inst = new Config(5432, "db:5432"); // alloc + constructor + công bố «new»
        } «lock»
    }
    return inst;
}

// Đúng: Lazy<T>, mặc định LazyThreadSafetyMode.ExecutionAndPublication
static readonly Lazy<Config> Cfg = new(() => new Config(5432, "db:5432")); «once»
static Config Get() => Cfg.Value; «once»
`,
  },
  rust: {
    file: 'config.rs',
    source: `// config.rs: Rust an toàn không cho viết DCL hỏng; OnceLock làm đúng sẵn
use std::sync::OnceLock;
static CONFIG: OnceLock<Config> = OnceLock::new(); «decl,once»

fn get() -> &'static Config {
    // check 1: load Acquire; chưa có thì mới khoá và khởi tạo «check1»
    CONFIG.get_or_init(|| { «lock,check2»
        Config { port: 5432, url: "db:5432".into() } // ghi xong mới công bố (Release) «new»
    }) «once»
}

// Tự viết bằng AtomicPtr mà công bố với Relaxed thì hỏng y như Java/C#:
// phải store(ptr, Release) và load(Acquire).
`,
  },
};

const COUNTER: CodeFile['variants'] = {
  go: {
    file: 'counter.go',
    source: `// counter.go: 2 goroutine, mỗi cái tăng 1 000 000 lần
var (
	n  int64
	na atomic.Int64
	mu sync.Mutex
)

func incNaive()  { n++ }                         // load, add, store: mất cập nhật «inc»
func incAtomic() { na.Add(1) }                   // amd64: LOCK XADD · arm64: LDADDAL «atomic»
func incMutex()  { mu.Lock(); n++; mu.Unlock() } «mutex»

func main() {
	var wg sync.WaitGroup
	for range 2 {
		wg.Add(1)
		go func() { defer wg.Done(); for range 1_000_000 { incNaive() } }()
	}
	wg.Wait()
	fmt.Println(n) // mong 2 000 000, thực tế thường ít hơn
}
`,
  },
  node: {
    file: 'counter.ts',
    source: `// counter.ts: JS thường chạy 1 thread nên n++ an toàn; chỉ SharedArrayBuffer mới có race
const c = new BigInt64Array(new SharedArrayBuffer(8));

function incNaive() { c[0]++; }                 // 2 worker: đọc-cộng-ghi thường, mất cập nhật «inc»
function incAtomic() { Atomics.add(c, 0, 1n); } // một lệnh RMW atomic «atomic»
// JS không có Mutex sẵn: dựng bằng Atomics.compareExchange + Atomics.wait/notify «mutex»
`,
  },
  java: {
    file: 'Counter.java',
    source: `// Counter.java
long n;
volatile long nv;                          // volatile KHÔNG làm ++ thành atomic
final AtomicLong na = new AtomicLong();    // nhiều thread cùng tăng: cân nhắc LongAdder
final Object lock = new Object();

void incNaive()    { n++; }                // load, add, store: mất cập nhật «inc»
void incVolatile() { nv++; }               // vẫn mất cập nhật «inc»
void incAtomic()   { na.incrementAndGet(); } // x86: LOCK XADD «atomic»
void incMutex()    { synchronized (lock) { n++; } } «mutex»
`,
  },
  csharp: {
    file: 'Counter.cs',
    source: `// Counter.cs
long n;
readonly object gate = new();

void IncNaive()  => n++;                          // load, add, store: mất cập nhật «inc»
void IncAtomic() => Interlocked.Increment(ref n); // x86: LOCK XADD «atomic»
void IncMutex()  { lock (gate) { n++; } } «mutex»

// Parallel.For(0, 2_000_000, _ => IncNaive()); → thường < 2 000 000
`,
  },
  rust: {
    file: 'counter.rs',
    source: `// counter.rs: \`n += 1\` trên biến dùng chung giữa thread thì không biên dịch được
use std::sync::{atomic::{AtomicU64, Ordering::Relaxed}, Mutex};
static N: AtomicU64 = AtomicU64::new(0);
static M: Mutex<u64> = Mutex::new(0);

fn inc_naive() { let v = N.load(Relaxed); N.store(v + 1, Relaxed); } // tách đôi: vẫn mất «inc»
fn inc_atomic() { N.fetch_add(1, Relaxed); } // một lệnh RMW; Relaxed đủ cho bộ đếm thuần «atomic»
fn inc_mutex() { *M.lock().unwrap() += 1; } «mutex»
`,
  },
};

/* ---------------- Mô phỏng ---------------- */

function build(inputs: Record<string, unknown>) {
  const sv = String(inputs.scenario ?? 'flag');
  const scn: Scn = sv === 'dcl' || sv === 'counter' ? sv : 'flag';
  const yv = String(inputs.sync ?? 'none');
  const sync: Sync = yv === 'atomic' || yv === 'mutex' ? yv : 'none';
  const arch: Arch = String(inputs.arch ?? 'x86') === 'arm' ? 'arm' : 'x86';
  const ARM = arch === 'arm';

  const r = recorder<S>({
    aCode: [],
    bCode: [],
    aPc: [],
    bPc: [],
    aReg: [],
    bReg: [],
    aState: 'chưa chạy',
    bState: 'chưa chạy',
    sb: [],
    mem: [],
    compTitle: 'chưa tối ưu',
    comp: [],
    compTone: 'muted',
    evs: [],
    edges: [],
    verdict: null,
    lock: null,
    hl: [],
  });
  const s = r.state;
  const file = scn === 'flag' ? 'flag' : scn === 'dcl' ? 'singleton' : 'counter';

  const step = (title: string, note: ReactNode, code: string, logs: LogEntry[], hl: string[] = []) => {
    s.hl = hl;
    r.step({ title, note, code: `${file}:${code}`, log: logs });
    s.sb = s.sb.filter((t) => t.at === 'sb');
  };
  const setMem = (name: string, val: string, tone: Tone = 'ok') => {
    const row = s.mem.find((m) => m.name === name);
    if (row) {
      row.val = val;
      row.tone = tone;
    }
  };
  const push = (core: 'A' | 'B', v: string, text: string) => s.sb.push({ id: `${core}-${v}-${s.sb.length}-${text}`, core, v, text, at: 'sb' });
  const drain = (core: 'A' | 'B', v: string, val: string) => {
    const t = s.sb.find((x) => x.core === core && x.v === v && x.at === 'sb');
    if (t) t.at = 'mem';
    setMem(v, val);
  };
  const ev = (id: string, lane: 'A' | 'B', text: string, tone: Tone = 'app') => s.evs.push({ id, lane, text, tone });
  const edge = (from: string, to: string, kind: Edge['kind']) => s.edges.push({ from, to, kind });

  if (scn === 'flag') flag();
  else if (scn === 'dcl') dcl();
  else counter();
  return r.frames;

  /* =================== Kịch bản 1: cờ báo hiệu =================== */
  function flag() {
    const anchorW = sync === 'none' ? '@data,@ready' : sync === 'atomic' ? '@rel' : '@lockw';
    const anchorWait = sync === 'none' ? '@spin' : sync === 'atomic' ? '@acq' : '@lockr';
    const anchorRead = sync === 'none' ? '@read' : sync === 'atomic' ? '@reada' : '@readm';
    if (sync === 'none') {
      s.aCode = ['data = 42', 'ready = true'];
      s.bCode = ['while (!ready) { }', 'print(data)'];
    } else if (sync === 'atomic') {
      s.aCode = ['data = 42', 'ready.store(true, release)'];
      s.bCode = ['while (!ready.load(acquire)) {}', 'print(data)'];
    } else {
      s.aCode = ['lock(m)', 'data = 42', 'ready = true', 'unlock(m)'];
      s.bCode = ['loop {', '  lock(m); r = ready; unlock(m)', '  if r { break }', '}', 'print(data)'];
    }
    s.mem = [
      { name: 'data', val: '0', tone: 'muted' },
      { name: 'ready', val: 'false', tone: 'muted' },
    ];
    s.aReg = ['data, ready: chưa ghi'];
    s.bReg = ['chưa đọc gì'];

    step(
      'Hai thread, một cờ báo hiệu',
      <>
        <p>
          Thread A chuẩn bị dữ liệu (<code>data = 42</code>) rồi bật cờ <code>ready</code>. Thread B chờ cờ bật rồi đọc <code>data</code>. Mẫu
          này có khắp nơi: worker báo kết quả xong, cờ <code>shutdown</code>, nạp lại cấu hình rồi báo cho các thread khác.
        </p>
        <p>
          Đọc code theo thứ tự thì B chắc chắn in 42. Câu hỏi của bài: <b>hai lõi CPU có nhìn thấy các lệnh ghi theo đúng thứ tự đó không?</b>{' '}
          Cách đồng bộ: <b>{SYNC_LABEL[sync]}</b>, kiến trúc <b>{ARCH_LABEL[arch]}</b>.
        </p>
      </>,
      anchorW,
      [log.app(`scenario=flag sync=${sync} arch=${arch}`)],
    );

    step(
      'Mỗi lõi có store buffer và cache riêng',
      <>
        <p>
          Lệnh ghi không đi thẳng vào bộ nhớ chung. Nó vào <b>store buffer</b> của lõi trước, để lõi chạy tiếp ngay thay vì đợi giành quyền sở
          hữu cache line (vài chục tới hơn 100 ns nếu line đang nằm ở lõi khác). Chỉ khi xả từ store buffer vào L1, giá trị mới thấy được với lõi
          khác (cache giữ nhất quán từ đó, xem <a href="#/lesson/cache-hierarchy">Cache</a>).
        </p>
        <p>
          {ARM ? (
            <>
              <b>ARM64</b> có mô hình bộ nhớ yếu: phần cứng được phép đảo gần như mọi cặp truy cập bộ nhớ (ghi–ghi, đọc–đọc, đọc–ghi, ghi–đọc)
              nếu chúng khác địa chỉ, trừ khi có lệnh rào (<code>dmb</code>) hay lệnh có ngữ nghĩa acquire/release (<code>ldar</code>/
              <code>stlr</code>).
            </>
          ) : (
            <>
              <b>x86-64</b> dùng mô hình TSO: store buffer xả theo thứ tự FIFO, nên các lệnh ghi hiện ra với lõi khác đúng thứ tự; đọc cũng không
              bị đảo với đọc. Đảo duy nhất được phép: một lệnh đọc "vượt" lệnh ghi đứng trước nó (ghi còn nằm trong store buffer).
            </>
          )}
        </p>
      </>,
      anchorW,
      [log.os(ARM ? 'arm64: weakly ordered (cần ldar/stlr/dmb)' : 'x86-64: TSO, chỉ StoreLoad bị đảo')],
      ['A', 'B'],
    );

    if (sync === 'none') {
      s.compTitle = 'được phép tối ưu như code đơn luồng';
      s.compTone = 'danger';
      s.comp = ['// B, sau tối ưu (hoist):', 'r = ready', 'if (!r) { for (;;) {} }', '// A: được đảo 2 lệnh ghi:', 'ready = true; data = 42'];
    } else if (sync === 'atomic') {
      s.compTitle = 'bị ràng buộc bởi acquire/release';
      s.compTone = 'ok';
      s.comp = ARM
        ? ['A: str w1,[data]', '   stlr w2,[ready]  // release', 'B: ldar w0,[ready]  // mỗi vòng', '   ldr  w3,[data]', 'không được đảo qua stlr/ldar']
        : ['A: mov [data],42', '   xchg [ready],1   // seq-cst', 'B: mov eax,[ready] // mỗi vòng', '   mov ebx,[data]', 'compiler không được đảo/hoist'];
    } else {
      s.compTitle = 'lock/unlock là rào chắn';
      s.compTone = 'ok';
      s.comp = ['lock(): acquire (CAS + rào)', 'unlock(): release', 'compiler không được đưa', 'truy cập bộ nhớ ra ngoài', 'vùng lock … unlock'];
    }
    step(
      sync === 'none' ? 'Compiler nhìn code như thể chỉ có một thread' : sync === 'atomic' ? 'Compiler gặp atomic: phải giữ thứ tự' : 'Compiler gặp lock/unlock: không được đưa lệnh ra ngoài',
      sync === 'none' ? (
        <>
          <p>
            Mọi ngôn ngữ đều cho compiler/JIT giả định: <b>chương trình không có data race</b>. Với giả định đó, vòng{' '}
            <code>while (!ready) {'{}'}</code> không tự ghi <code>ready</code>, nên compiler được phép đọc nó <b>một lần</b> rồi biến thành vòng
            lặp vô hạn (hoist ra khỏi vòng lặp). JIT C2 của Java, RyuJIT của .NET bản Release, compiler Go đều làm kiểu tối ưu này.
          </p>
          <p>
            Tương tự, <code>data = 42</code> và <code>ready = true</code> không phụ thuộc nhau, nên compiler được phép đổi thứ tự hai lệnh ghi.
          </p>
        </>
      ) : sync === 'atomic' ? (
        <>
          <p>
            Ghi atomic với ngữ nghĩa <b>release</b>: mọi lệnh đọc/ghi đứng <i>trước</i> nó không được dời xuống sau nó. Đọc atomic với{' '}
            <b>acquire</b>: mọi lệnh đứng <i>sau</i> không được dời lên trước. Và đọc atomic phải thực sự đọc lại mỗi vòng.
          </p>
          <p>
            Go <code>atomic</code>, Java <code>volatile</code>, JS <code>Atomics</code> mặc định là seq-cst (mạnh hơn release/acquire); C#{' '}
            <code>Volatile.Read/Write</code> là acquire/release; Rust cho chọn <code>Ordering</code>.
          </p>
        </>
      ) : (
        <>
          <p>
            <code>lock()</code> có ngữ nghĩa acquire, <code>unlock()</code> có ngữ nghĩa release. Compiler và CPU không được đưa lệnh đọc/ghi
            bên trong vùng khoá ra ngoài. Nhờ vậy mọi thứ A ghi trước <code>unlock</code> đều thấy được với ai <code>lock</code> sau đó.
          </p>
        </>
      ),
      anchorWait,
      [sync === 'none' ? log.warn('compiler: hoist load of ready out of loop') : log.ok('compiler: giữ thứ tự quanh atomic/lock')],
      ['comp'],
    );

    if (sync === 'mutex') {
      s.lock = 'A';
      s.aPc = [0, 1];
      ev('a0', 'A', 'lock m');
      ev('a1', 'A', 'W data=42');
      edge('a0', 'a1', 'po');
    } else {
      s.aPc = [0];
      ev('a1', 'A', 'W data=42');
    }
    push('A', 'data', 'data=42');
    s.aReg = ['data=42 trong store buffer'];
    s.aState = 'đang chạy';
    step(
      sync === 'mutex' ? 'A: lock(m), data = 42 → store buffer' : 'A: data = 42 → nằm trong store buffer',
      <>
        <p>
          Lệnh ghi vào store buffer của lõi 1. Lõi 1 tự đọc <code>data</code> sẽ thấy 42 (store forwarding), nhưng lõi 2 vẫn thấy 0 trong bộ
          nhớ chung. Line chứa <code>data</code> đang ở trạng thái Shared trong cache lõi 2, nên lõi 1 phải gửi yêu cầu huỷ bản của lõi 2 và chờ
          trả lời trước khi xả.
        </p>
      </>,
      anchorW,
      [log.os('core1: store data=42 → store buffer (chờ RFO)')],
      ['A', 'sbA'],
    );

    s.aPc = sync === 'mutex' ? [2] : [1];
    push('A', 'ready', 'ready=1');
    ev('a2', 'A', sync === 'atomic' ? 'W ready=1 rel' : 'W ready=1');
    edge('a1', 'a2', 'po');
    s.aReg = ['data=42, ready=1', 'cả hai trong store buffer'];
    step(
      sync === 'atomic' ? 'A: ready.store(true, release)' : 'A: ready = true → store buffer',
      <>
        <p>
          {sync === 'atomic'
            ? ARM
              ? 'Lệnh stlr (store-release) chỉ được hiện ra với lõi khác sau khi mọi lệnh ghi trước nó đã hiện ra.'
              : 'Trên x86, Go/Java dùng xchg (hoặc mov + lock add) cho ghi seq-cst: lệnh này xả cả store buffer, nên data chắc chắn hiện ra trước.'
            : 'Store buffer giờ có hai mục. Line chứa ready đã nằm sẵn trong cache lõi 1 (trạng thái Exclusive), nên mục này có thể xả ngay, không phải chờ ai.'}
        </p>
      </>,
      anchorW,
      [log.os(sync === 'atomic' ? (ARM ? 'core1: stlr [ready], 1' : 'core1: xchg [ready], 1') : 'core1: store ready=1 → store buffer')],
      ['A', 'sbA'],
    );

    s.bPc = sync === 'mutex' ? [1] : [0];
    s.bReg = ['r = ready → false'];
    s.bState = 'đang chờ';
    ev('b1', 'B', sync === 'atomic' ? 'R ready=0 acq' : 'R ready=0', 'muted');
    step(
      'B đọc ready lần đầu: false',
      <>
        <p>
          Lõi 2 đọc bộ nhớ chung: hai lệnh ghi của A vẫn nằm trong store buffer, nên B thấy <code>ready = false</code>. Đúng như mong đợi,
          chưa có gì sai.{' '}
          {sync === 'mutex' ? 'B phải chờ khoá vì A đang giữ m; khi vào được, B đọc ready.' : ''}
        </p>
      </>,
      anchorWait,
      [log.os('core2: load ready → 0')],
      ['B', 'mem'],
    );

    const reorderHw = ARM && sync === 'none';
    if (reorderHw) {
      drain('A', 'ready', 'true');
      setMem('data', '0', 'danger');
    } else {
      drain('A', 'data', '42');
      drain('A', 'ready', 'true');
    }
    if (sync === 'mutex') {
      s.aPc = [3];
      s.lock = null;
      ev('a3', 'A', 'unlock m', 'ok');
      edge('a2', 'a3', 'po');
    }
    s.aReg = reorderHw ? ['ready=1 đã xả', 'data=42 vẫn chờ RFO'] : ['đã xả: data=42, ready=1'];
    step(
      reorderHw ? 'Store buffer xả KHÔNG theo thứ tự: ready ra trước' : sync === 'mutex' ? 'A: unlock(m), store buffer xả theo thứ tự' : 'Store buffer xả theo thứ tự: data rồi ready',
      reorderHw ? (
        <>
          <p>
            Trên ARM, mục <code>ready</code> xả ngay vì line của nó đã thuộc lõi 1, còn <code>data</code> phải chờ lõi 2 xác nhận huỷ line.
            Kết quả: trong bộ nhớ chung <b>ready = true nhưng data vẫn = 0</b>. Phần cứng hoàn toàn được phép làm vậy vì hai địa chỉ khác nhau
            và không có rào chắn.
          </p>
        </>
      ) : (
        <>
          <p>
            {ARM
              ? sync === 'atomic'
                ? 'stlr bắt data phải hiện ra trước ready: lõi 1 chờ xác nhận huỷ line của data rồi mới cho ready hiện ra.'
                : 'unlock là release (stlr hoặc dmb + str): mọi ghi trong vùng khoá hiện ra trước khi khoá được nhả.'
              : 'x86 xả store buffer theo FIFO: data hiện ra trước, ready sau. Ở tầng phần cứng, thứ tự ghi được giữ.'}
          </p>
        </>
      ),
      anchorW,
      reorderHw ? [log.warn('core1: drain ready=1 (line E) trước data=42 (chờ invalidate ack)')] : [log.os('core1: drain data=42, ready=1')],
      ['sbA', 'mem'],
    );

    if (sync === 'none') {
      s.bReg = ['r (thanh ghi) = false', 'không đọc lại ready nữa'];
      s.bState = 'lặp mãi, 100% CPU';
      s.verdict = { lines: ['B treo: vòng lặp vô hạn', 'dù ready đã = true', 'trong bộ nhớ chung'], tone: 'danger' };
      step(
        'Bản đã hoist: B lặp mãi dù ready đã là true',
        <>
          <p>
            Bộ nhớ chung đã có <code>ready = true</code>, nhưng bản biên dịch của B chỉ đọc <code>ready</code> một lần vào thanh ghi rồi lặp vô
            hạn. Thread B ăn 100% một lõi, không bao giờ in gì. Lỗi này chỉ hiện ở bản build tối ưu (Release, JIT đã nóng), bản debug lại chạy
            đúng: kiểu "chạy trên máy tôi thì được".
          </p>
        </>,
        '@spin',
        [log.warn('thread B: RUNNABLE, 100% CPU, không tiến triển')],
        ['B', 'verdict'],
      );

      s.verdict = null;
      s.bPc = [0, 1];
      if (ARM) {
        s.bReg = ['r = ready → true', 'data → 0 (!)'];
        s.bState = 'in 0';
        ev('b2', 'B', 'R ready=1');
        ev('b3', 'B', 'R data → 0', 'danger');
        edge('b1', 'b2', 'po');
        edge('b2', 'b3', 'po');
        s.verdict = { lines: ['B in 0', 'thấy ready mới, data cũ', 'phần cứng ARM đảo thứ tự'], tone: 'danger' };
      } else {
        s.bReg = ['r = ready → true', 'data → 42'];
        s.bState = 'in 42 (may mắn)';
        ev('b2', 'B', 'R ready=1');
        ev('b3', 'B', 'R data → 42', 'muted');
        edge('b1', 'b2', 'po');
        edge('b2', 'b3', 'po');
        s.verdict = { lines: ['B in 42… lần này', 'nhờ TSO và compiler', 'chưa đảo 2 lệnh ghi'], tone: 'muted' };
      }
      step(
        ARM ? 'Giả sử không hoist: B thấy ready = true nhưng data = 0' : 'Giả sử không hoist: B in 42, nhưng là nhờ may',
        ARM ? (
          <>
            <p>
              Nếu compiler không hoist (bản debug, hoặc thân vòng lặp có lời gọi hàm), B đọc lại và thấy <code>ready = true</code>, rồi đọc{' '}
              <code>data</code> từ cache của mình: <b>0</b>. ARM còn được phép đảo cả hai lệnh đọc của B (đọc data trước khi đọc ready), cũng ra 0.
            </p>
            <p>Đây là lỗi thật khi chuyển service từ x86 sang Graviton hay Apple Silicon: code "chạy ổn nhiều năm" bắt đầu ra giá trị lạ.</p>
          </>
        ) : (
          <>
            <p>
              Nếu compiler không hoist, B đọc lại, thấy <code>ready = true</code>, rồi đọc <code>data = 42</code>. Ra đúng, nhưng chỉ vì (1) x86
              không đảo ghi–ghi và đọc–đọc, (2) compiler <i>chưa</i> đảo hai lệnh ghi của A. Ngôn ngữ không hứa điều (2).
            </p>
          </>
        ),
        '@spin,@read',
        [ARM ? log.warn('thread B: printed 0') : log.app('thread B: printed 42')],
        ['B', 'verdict'],
      );

      if (ARM) {
        drain('A', 'data', '42');
        s.aReg = ['đã xả nốt data=42'];
        step(
          'data = 42 mới hiện ra: quá muộn',
          <>
            <p>
              Vài chục nano giây sau, lõi 2 xác nhận huỷ line, <code>data = 42</code> xả vào bộ nhớ chung. B đã in 0 và đi tiếp. Khoảng cửa sổ
              rất ngắn, nên lỗi hiếm: có thể một lần trên vài triệu lần chạy, đủ để lọt qua test và xuất hiện ở production dưới tải.
            </p>
          </>,
          '@data,@ready',
          [log.os('core1: drain data=42 (muộn)')],
          ['mem', 'sbA'],
        );
      } else {
        s.compTitle = 'nếu compiler đảo 2 lệnh ghi của A';
        s.comp = ['// A sau khi đảo (hợp lệ):', 'ready = true', 'data = 42', '// B có thể thấy:', 'ready=1, data=0 → in 0'];
        s.verdict = { lines: ['có thể in 0', 'compiler đảo ghi, x86', 'cũng không cứu được'], tone: 'danger' };
        step(
          'Compiler được phép đảo hai lệnh ghi của A',
          <>
            <p>
              Hai lệnh ghi không phụ thuộc nhau, nên compiler/JIT có quyền đặt <code>ready = true</code> trước (ví dụ để gộp với một lệnh ghi
              khác cùng cache line). Khi đó, ngay cả trên x86, B có thể thấy <code>ready = 1</code> mà <code>data</code> vẫn 0. TSO chỉ giữ thứ
              tự <i>những lệnh đã được phát ra</i>, không cấm compiler sắp lại trước đó.
            </p>
          </>,
          '@data,@ready',
          [log.warn('compiler: stores reordered (hợp lệ khi không có đồng bộ)')],
          ['comp', 'verdict'],
        );
      }
    } else {
      if (sync === 'mutex') {
        s.lock = 'B';
        s.bPc = [1];
        ev('b0', 'B', 'lock m', 'ok');
        ev('b2', 'B', 'R ready=1');
        edge('a3', 'b0', 'sw');
        edge('b0', 'b2', 'po');
        s.evs = s.evs.filter((e) => e.id !== 'b1');
      } else {
        s.bPc = [0];
        ev('b2', 'B', 'R ready=1 acq', 'ok');
        edge('b1', 'b2', 'po');
        edge('a2', 'b2', 'sw');
      }
      s.bReg = ['r = ready → true'];
      s.bState = 'thoát vòng chờ';
      step(
        sync === 'mutex' ? 'B: lock(m) sau khi A unlock → thấy ready = true' : 'B đọc ready (acquire) lần nữa: true',
        sync === 'mutex' ? (
          <>
            <p>
              B lấy được khoá <i>sau</i> khi A nhả. Quy tắc: <code>unlock(m)</code> <b>synchronizes-with</b> lần <code>lock(m)</code> kế tiếp.
              Mọi thứ A làm trước unlock đều thấy được với B sau lock.
            </p>
          </>
        ) : (
          <>
            <p>
              Lần đọc lại thấy <code>ready = true</code>. Vì đây là lệnh đọc acquire thấy đúng giá trị do lệnh ghi release viết ra, hai lệnh{' '}
              <b>synchronizes-with</b> nhau (mũi tên xanh). {ARM ? 'ldar' : 'Lệnh mov trên x86'} cũng cấm mọi lệnh đọc phía sau chạy trước nó.
            </p>
          </>
        ),
        anchorWait,
        [log.ok(sync === 'mutex' ? 'core2: lock(m) acquired' : `core2: ${ARM ? 'ldar' : 'mov'} ready → 1`)],
        ['B', 'hb'],
      );

      s.bPc = sync === 'mutex' ? [4] : [1];
      if (sync === 'mutex') {
        ev('b3', 'B', 'R data → 42', 'ok');
        edge('b2', 'b3', 'po');
        s.lock = null;
      } else {
        ev('b3', 'B', 'R data → 42', 'ok');
        edge('b2', 'b3', 'po');
      }
      s.bReg = ['r = ready → true', 'data → 42'];
      s.bState = 'in 42';
      s.verdict = { lines: ['B in 42: luôn luôn', 'trên mọi CPU,', 'mọi tối ưu hợp lệ'], tone: 'ok' };
      step(
        'B đọc data: chắc chắn 42',
        <>
          <p>
            Chuỗi <b>W data</b> → (thứ tự chương trình) → <b>{sync === 'mutex' ? 'unlock' : 'W ready (release)'}</b> → (synchronizes-with) →{' '}
            <b>{sync === 'mutex' ? 'lock' : 'R ready (acquire)'}</b> → (thứ tự chương trình) → <b>R data</b>. Happens-before có tính bắc cầu,
            nên lệnh ghi data <i>xảy ra trước</i> lệnh đọc data: B phải thấy 42.
          </p>
        </>,
        anchorRead,
        [log.ok('thread B: printed 42')],
        ['B', 'hb', 'verdict'],
      );

      s.compTitle = 'nếu đặt data = 42 SAU ready';
      s.compTone = 'danger';
      s.comp = ['ready.store(true, release)', 'data = 42   // nằm sau rel', '// không được bảo vệ:', '// B có thể in 0'];
      step(
        sync === 'mutex' ? 'Nếu ghi data ngoài vùng khoá thì sao?' : 'Release chỉ bảo vệ những gì ghi TRƯỚC nó',
        sync === 'mutex' ? (
          <>
            <p>
              Nếu A ghi <code>data = 42</code> <i>sau</i> <code>unlock</code>, hoặc B đọc <code>data</code> mà không qua lần lock thấy{' '}
              <code>ready</code>, chuỗi happens-before bị đứt và lại có data race. Khoá chỉ bảo vệ dữ liệu khi <b>mọi</b> truy cập tới dữ liệu đó
              đều đi qua cùng một khoá.
            </p>
          </>
        ) : (
          <>
            <p>
              Lỗi hay gặp sau khi đã "dùng atomic": ghi dữ liệu <i>sau</i> lệnh release (hoặc ghi thêm field sau khi đã bật cờ). Những lệnh ghi
              đó không nằm trong chuỗi happens-before, nên B vẫn có thể thấy giá trị cũ. Quy tắc: chuẩn bị xong <b>tất cả</b>, release{' '}
              <b>cuối cùng</b>; bên đọc acquire <b>trước tiên</b>.
            </p>
          </>
        ),
        anchorW,
        [log.warn('ghi sau release: không được đảm bảo thấy')],
        ['comp'],
      );
      s.compTone = 'ok';
      s.compTitle = 'bị ràng buộc bởi acquire/release';
    }

    if (sync === 'none') {
      edge('a1', 'b3', 'race');
      edge('a2', 'b2', 'race');
    }
    step(
      'Vẽ quan hệ happens-before',
      sync === 'none' ? (
        <>
          <p>
            Không có cạnh nào nối thread A sang thread B: không có atomic, không có khoá. Hai cặp truy cập cùng biến, ít nhất một là ghi, không
            có happens-before giữa chúng = <b>data race</b> (đường đỏ).
          </p>
          <p>
            Hậu quả theo từng ngôn ngữ: C/C++ và Rust <code>unsafe</code> coi là <b>hành vi không xác định</b>. Java đảm bảo không "bịa" ra giá trị
            (chỉ thấy 0 hoặc 42) nhưng không đảm bảo thứ tự. Go (memory model 2022) nói chương trình có race với một từ máy thì đọc ra một giá trị
            đã từng được ghi, nhưng race trên interface, slice, map có thể làm hỏng bộ nhớ và crash.
          </p>
        </>
      ) : (
        <>
          <p>
            <b>Happens-before</b> là thứ tự bộ phận do ngôn ngữ định nghĩa: thứ tự chương trình trong một thread (mũi tên xám) cộng với cạnh{' '}
            <b>synchronizes-with</b> giữa hai thread (mũi tên xanh: release → acquire, unlock → lock, đóng channel → nhận từ channel,{' '}
            <code>Thread.start</code> → thread con…), rồi lấy bắc cầu.
          </p>
          <p>
            Hai truy cập cùng biến mà có happens-before thì không có race, và lệnh đọc phải thấy lệnh ghi gần nhất "trước" nó. Đây là cách chứng
            minh code đúng, thay cho việc nghĩ về store buffer.
          </p>
        </>
      ),
      anchorRead,
      [sync === 'none' ? log.warn('race: W data (A) ↔ R data (B), W ready ↔ R ready') : log.ok('W data →hb→ R data')],
      ['hb'],
    );

    step(
      'Mã máy thật của từng cách',
      <>
        <p>
          {ARM ? (
            <>
              <b>ARM64</b>: ghi thường <code>str</code>, đọc thường <code>ldr</code>. Release/seq-cst store = <code>stlr</code>, acquire/seq-cst
              load = <code>ldar</code> (Go, Java volatile, Rust SeqCst đều ra cặp này trên ARMv8). Mutex: <code>ldaxr/stlxr</code> hoặc{' '}
              <code>casal</code> (ARMv8.1 LSE), tranh chấp thì <code>futex</code>.
            </>
          ) : (
            <>
              <b>x86-64</b>: acquire load và release store đều chỉ là <code>mov</code> (TSO đã đủ mạnh); thứ còn cấm là compiler đảo lệnh.
              Seq-cst store (Go atomic, Java volatile, JS Atomics) cần thêm rào chặn StoreLoad: <code>xchg</code> hoặc{' '}
              <code>mov + lock add [rsp],0</code>. Mutex: <code>lock cmpxchg</code>, tranh chấp thì <code>futex</code>.
            </>
          )}
        </p>
        <p className="muted">
          Vì acquire/release gần như miễn phí trên x86, code thiếu đồng bộ vẫn chạy "đúng" ở đó, còn ARM thì không. Kiểm tra trên cả hai kiến trúc nếu
          bạn deploy cả hai.
        </p>
      </>,
      anchorW,
      [log.os(ARM ? 'objdump: stlr w1, [x0] · ldar w0, [x0]' : 'objdump: xchg %eax,(ready) · mov (ready),%eax')],
      ['comp'],
    );

    step(
      'Chi phí',
      <>
        <p>
          {sync === 'none'
            ? 'Bỏ đồng bộ không phải là tối ưu: kết quả sai thì nhanh bao nhiêu cũng vô nghĩa. '
            : sync === 'atomic'
              ? 'Atomic là cách rẻ nhất để báo hiệu: acquire load trên x86 là một mov; seq-cst store tốn cỡ 20–30 chu kỳ vì phải xả store buffer. '
              : 'Mutex không tranh chấp cỡ 15–25 ns (một CAS lấy, một lệnh nhả). Khi tranh chấp, thread phải ngủ qua futex: vài µs. '}
          Đắt nhất trong mọi trường hợp là <b>tranh chấp</b>: nhiều lõi cùng ghi một cache line làm line chạy qua lại giữa các lõi, mỗi lần 50–100
          ns.
        </p>
        <p>
          Với cờ báo hiệu, vòng chờ bận (spin) cũng tốn một lõi; chờ lâu thì nên dùng channel, condition variable, <code>CountDownLatch</code> hay{' '}
          <code>Atomics.wait</code> để thread ngủ.
        </p>
      </>,
      anchorWait,
      [log.app(sync === 'mutex' ? 'mutex: ~20 ns không tranh chấp, µs khi tranh chấp' : 'atomic load ≈ mov · seq-cst store ≈ 20–30 chu kỳ')],
      [],
    );

    step(
      'Những thứ khác cũng tạo happens-before',
      <>
        <p>
          Không chỉ atomic và mutex. <b>Go</b>: gửi vào channel xảy ra trước khi nhận xong; <code>close(ch)</code> trước lần nhận thấy kênh đã đóng;{' '}
          <code>wg.Done()</code> trước khi <code>wg.Wait()</code> trả về; lệnh <code>go f()</code> trước khi f chạy. <b>Java</b>:{' '}
          <code>Thread.start()</code>, <code>join()</code>, <code>BlockingQueue.put → take</code>, hoàn thành <code>Future</code> → <code>get()</code>.{' '}
          <b>C#</b>: <code>await</code> một Task đã xong, <code>lock</code>. <b>Rust</b>: <code>JoinHandle::join</code>, gửi/nhận <code>mpsc</code>.
        </p>
        <p>
          Vì vậy thay cho cờ tự chế, gửi kết quả qua channel/queue vừa đúng vừa dễ đọc: "share memory by communicating".
        </p>
      </>,
      anchorRead,
      [log.ok('ch <- v  →hb→  v := <-ch')],
      [],
    );

    toolsStep(anchorRead, '@spin');
    archStep(anchorW);
    fixStep(anchorWait);
    summary(anchorRead);
  }

  /* =================== Kịch bản 2: double-checked locking =================== */
  function dcl() {
    if (sync === 'mutex') {
      s.aCode = ['lock(m)', 'if (inst == null)', '  inst = new Config()', 'unlock(m)', 'return inst'];
    } else {
      s.aCode = [
        sync === 'atomic' ? 'volatile Config inst' : 'Config inst  // thường',
        'if (inst == null) {      // 1',
        '  lock(m)',
        '  if (inst == null)      // 2',
        '    inst = new Config()',
        '  unlock(m)',
        '}',
        'return inst',
      ];
    }
    s.bCode = [...s.aCode];
    const off = sync === 'mutex' ? -1 : 0;
    const L = (i: number) => i + off;
    s.mem = [
      { name: 'inst', val: 'null', tone: 'muted' },
      { name: 'obj.port', val: '—', tone: 'muted' },
      { name: 'obj.url', val: '—', tone: 'muted' },
    ];
    s.aReg = ['chưa gọi get()'];
    s.bReg = ['chưa gọi get()'];

    step(
      'Khởi tạo lười: hai thread cùng gọi getConfig() lần đầu',
      <>
        <p>
          Config đắt (đọc file, gọi Vault) nên chỉ tạo khi cần lần đầu, và chỉ tạo <b>một lần</b>. Double-checked locking (DCL): kiểm tra không
          khoá cho nhanh; nếu chưa có thì khoá, kiểm tra lại, rồi tạo. Sau lần đầu, mọi lời gọi chỉ là một lệnh đọc.
        </p>
        <p>
          Hai request đầu tiên sau khi deploy chạm vào đúng lúc này. Cách đồng bộ: <b>{SYNC_LABEL[sync]}</b>
          {sync === 'atomic' ? <> (<code>volatile</code> cho biến inst)</> : sync === 'mutex' ? ' (luôn khoá, bỏ check 1)' : ''}, kiến trúc{' '}
          <b>{ARCH_LABEL[arch]}</b>.
        </p>
      </>,
      '@decl',
      [log.app(`scenario=dcl sync=${sync} arch=${arch}`)],
    );

    s.compTitle = 'new Config() = 3 việc';
    s.compTone = sync === 'none' ? 'danger' : 'ok';
    s.comp =
      sync === 'none'
        ? ['p = alloc()   // port=0,url=null', 'p.port = 5432', 'p.url = "db:5432"', 'inst = p      // công bố', '→ được phép đưa lên trước!']
        : sync === 'atomic'
          ? ['p = alloc()', 'p.port = 5432', 'p.url = "db:5432"', 'inst = p  // volatile: release', '→ không được đưa lên trước']
          : ['p = alloc()', 'p.port = 5432; p.url = …', 'inst = p', 'unlock(m)  // release', 'B chỉ đọc sau lock(m)'];
    step(
      'new Config() không phải một lệnh',
      <>
        <p>
          <code>inst = new Config(5432, "db:5432")</code> gồm: cấp phát vùng nhớ (mọi field = 0/null), chạy constructor ghi field, rồi gán địa chỉ
          vào <code>inst</code> (<b>công bố</b>). Sau khi inline constructor, đó chỉ là vài lệnh ghi không phụ thuộc nhau.
        </p>
        <p>
          {sync === 'none'
            ? 'Không có đồng bộ, compiler/JIT được phép đặt lệnh công bố lên trước các lệnh ghi field, và CPU ARM được phép cho chúng hiện ra theo thứ tự khác.'
            : sync === 'atomic'
              ? 'Ghi volatile là release: mọi lệnh ghi field phía trên phải hiện ra trước khi inst khác null với thread khác.'
              : 'Mọi truy cập inst đều nằm trong khoá, nên thứ tự bên trong khoá không quan trọng với thread khác.'}
        </p>
      </>,
      '@new',
      [log.app('new = alloc + <init> + publish')],
      ['comp'],
    );

    if (sync === 'mutex') {
      s.lock = 'A';
      s.aPc = [L(1), L(2)];
      ev('a0', 'A', 'lock m', 'ok');
      s.aReg = ['đã giữ khoá m', 'inst == null → tạo'];
    } else {
      s.aPc = [L(1)];
      ev('a0', 'A', 'R inst=null', 'muted');
      s.aReg = ['check 1: inst == null'];
    }
    s.aState = 'đang chạy';
    step(
      sync === 'mutex' ? 'A: lock(m) rồi mới kiểm tra' : 'A: check 1 (không khoá) → inst == null',
      <>
        <p>
          {sync === 'mutex'
            ? 'Bản luôn khoá: mọi lời gọi get() đều lock(m), kể cả khi inst đã có. Đơn giản và đúng.'
            : 'A đọc inst không khoá, thấy null, nên đi tiếp vào nhánh khởi tạo.'}
        </p>
      </>,
      sync === 'mutex' ? '@lock' : '@check1',
      [log.app(`A: ${sync === 'mutex' ? 'lock(m)' : 'inst == null'}`)],
      ['A'],
    );

    if (sync !== 'mutex') {
      s.lock = 'A';
      s.aPc = [L(2), L(3)];
      ev('a1', 'A', 'lock m', 'ok');
      edge('a0', 'a1', 'po');
      s.aReg = ['giữ khoá m', 'check 2: inst == null'];
      step(
        'A: lấy khoá, check 2 vẫn null',
        <>
          <p>
            Check 2 cần thiết: nếu hai thread cùng thấy null ở check 1, thread thứ hai vào khoá sau sẽ thấy object đã có và không tạo lần nữa.
            Bỏ check 2 là tạo Config hai lần.
          </p>
        </>,
        '@lock,@check2',
        [log.app('A: lock(m) · inst == null')],
        ['A'],
      );
    }

    s.aPc = [sync === 'mutex' ? L(2) : L(4)];
    setMem('obj.port', '0', 'danger');
    setMem('obj.url', 'null', 'danger');
    push('A', 'obj.port', 'port=5432');
    push('A', 'obj.url', 'url=db:5432');
    push('A', 'inst', 'inst=0x7f3a');
    s.aReg = ['alloc @0x7f3a', 'port, url, inst trong store buffer'];
    step(
      'A: cấp phát @0x7f3a, ghi field và công bố (còn trong store buffer)',
      <>
        <p>
          Object đã có trong bộ nhớ với field mặc định (port = 0, url = null). Ba lệnh ghi (port, url, inst) đang nằm trong store buffer của lõi
          1, chưa ai khác thấy.
        </p>
      </>,
      '@new',
      [log.os('core1: alloc 0x7f3a · 3 stores buffered')],
      ['A', 'sbA', 'mem'],
    );

    if (sync === 'none') {
      drain('A', 'inst', '0x7f3a');
      const aw = sync === 'none' ? 'W inst (công bố)' : '';
      ev('a2', 'A', aw, 'danger');
      edge('a1', 'a2', 'po');
      s.aReg = ['inst đã hiện ra', 'port, url vẫn chờ'];
      step(
        ARM ? 'ARM: lệnh ghi inst hiện ra trước các field' : 'JIT đưa lệnh công bố lên trước constructor',
        ARM ? (
          <>
            <p>
              Line chứa <code>inst</code> đã thuộc lõi 1 nên xả ngay; line của object vừa cấp phát phải chờ. Kết quả: thread khác đã thấy{' '}
              <code>inst = 0x7f3a</code> trong khi port, url vẫn là 0 và null. Phần cứng ARM được phép làm vậy, kể cả khi compiler giữ đúng thứ tự.
            </p>
          </>
        ) : (
          <>
            <p>
              x86 không đảo ghi–ghi, nhưng JIT/compiler thì được phép: sau khi inline constructor, nó có thể phát lệnh <code>inst = p</code> trước
              các lệnh ghi field. Trên HotSpot x86 hiện nay hiếm thấy, nhưng Java Memory Model cho phép và đã có JIT làm thật; trên ARM thì phần
              cứng tự làm.
            </p>
          </>
        ),
        '@new',
        [log.warn('core1: inst=0x7f3a visible, fields not yet')],
        ['sbA', 'mem'],
      );
    } else {
      drain('A', 'obj.port', '5432');
      drain('A', 'obj.url', 'db:5432');
      drain('A', 'inst', '0x7f3a');
      ev('a2', 'A', 'W port, url', 'app');
      ev('a3', 'A', sync === 'atomic' ? 'W inst (rel)' : 'W inst', sync === 'atomic' ? 'ok' : 'app');
      edge(sync === 'mutex' ? 'a0' : 'a1', 'a2', 'po');
      edge('a2', 'a3', 'po');
      s.aReg = ['port, url, inst đã hiện ra', 'theo đúng thứ tự'];
      step(
        sync === 'atomic' ? 'Ghi volatile (release): field hiện ra trước inst' : 'Store buffer xả (thứ tự không quan trọng vì B phải chờ khoá)',
        <>
          <p>
            {sync === 'atomic'
              ? ARM
                ? 'stlr cho inst chỉ hiện ra sau khi port và url đã hiện ra. Thread nào thấy inst khác null cũng sẽ thấy object đầy đủ, miễn là nó đọc inst bằng acquire.'
                : 'Trên x86, ghi volatile của Java là mov + lock add (rào StoreLoad); quan trọng hơn, JIT bị cấm đưa lệnh công bố lên trước lệnh ghi field.'
              : 'Ngay cả nếu thứ tự hiện ra bị đảo, không ai đọc inst ngoài khoá, nên không ai thấy trạng thái dở dang.'}
          </p>
        </>,
        '@new',
        [log.os('core1: drain port=5432, url=db:5432, inst=0x7f3a')],
        ['sbA', 'mem'],
      );
    }

    if (sync === 'none') {
      s.bPc = [L(1), L(7)];
      ev('b0', 'B', 'R inst=0x7f3a', 'danger');
      s.bReg = ['check 1: inst != null', '→ bỏ qua khoá, return'];
      s.bState = 'dùng object';
      step(
        'B: check 1 thấy inst != null → bỏ qua khoá, dùng luôn',
        <>
          <p>
            B tới đúng lúc. Check 1 không khoá thấy <code>inst = 0x7f3a</code>, nên B <b>không</b> lấy khoá và trả object về ngay. Khoá của A
            không bảo vệ được B, vì B không hề đi qua nó.
          </p>
        </>,
        '@check1',
        [log.app('B: inst != null → return 0x7f3a')],
        ['B'],
      );

      s.bPc = [L(7)];
      ev('b1', 'B', 'R port → 0', 'danger');
      edge('b0', 'b1', 'po');
      s.bReg = ['cfg.port → 0', 'cfg.url → null'];
      s.bState = 'lỗi';
      s.verdict = { lines: ['B dùng object dở dang:', 'connect("null:0")', '→ NPE / ECONNREFUSED'], tone: 'danger' };
      step(
        'B đọc cfg.port → 0, cfg.url → null',
        <>
          <p>
            Object B nhận được là thật, nhưng field chưa được ghi (theo góc nhìn của lõi 2). B kết nối tới port 0, hoặc gọi phương thức trên url
            null: <code>NullPointerException</code> trong vài request đầu tiên sau deploy, rồi tự hết. Kiểu lỗi không ai tái hiện được.
          </p>
        </>,
        '@check1',
        [log.warn('B: java.lang.NullPointerException: url is null'), log.warn('B: dial tcp :0: connection refused')],
        ['B', 'verdict', 'mem'],
      );

      drain('A', 'obj.port', '5432');
      drain('A', 'obj.url', 'db:5432');
      s.lock = null;
      s.aPc = [L(5)];
      ev('a3', 'A', 'unlock m', 'ok');
      edge('a2', 'a3', 'po');
      s.aReg = ['field đã hiện ra', 'unlock(m)'];
      step(
        'Field của A hiện ra, A unlock: quá muộn',
        <>
          <p>
            Port và url xả vào bộ nhớ chung, A nhả khoá. <code>unlock</code> là release, nhưng release chỉ có tác dụng với ai <b>acquire cùng
            khoá</b>. B chưa từng lock, nên không có cạnh happens-before nào từ A sang B.
          </p>
        </>,
        '@lock',
        [log.os('core1: drain port, url · unlock(m)')],
        ['mem', 'A'],
      );
    } else if (sync === 'atomic') {
      s.lock = null;
      s.aPc = [L(5)];
      ev('a4', 'A', 'unlock m', 'ok');
      s.evs = s.evs.filter((e) => e.id !== 'a4');
      s.aReg = ['unlock(m)', 'return inst'];
      s.bPc = [L(1)];
      ev('b0', 'B', 'R inst (acq)', 'ok');
      edge('a3', 'b0', 'sw');
      s.bReg = ['check 1: đọc volatile', 'inst = 0x7f3a'];
      s.bState = 'bỏ qua khoá';
      step(
        'B: check 1 đọc volatile (acquire) → thấy 0x7f3a',
        <>
          <p>
            Đọc volatile là acquire. Nó thấy giá trị do lệnh ghi release của A viết ra, nên hai lệnh <b>synchronizes-with</b>. B bỏ qua khoá
            như bản hỏng, nhưng lần này có cạnh happens-before nối sang A.
          </p>
          <p className="muted">
            Nếu B đọc sớm hơn và thấy null, B sẽ vào khoá, chờ A unlock, check 2 thấy inst khác null: cũng đúng, qua cạnh unlock → lock.
          </p>
        </>,
        '@check1',
        [log.ok(`B: ${ARM ? 'ldar' : 'mov'} inst → 0x7f3a`)],
        ['B', 'hb'],
      );

      s.bPc = [L(7)];
      ev('b1', 'B', 'R port → 5432', 'ok');
      edge('b0', 'b1', 'po');
      s.bReg = ['cfg.port → 5432', 'cfg.url → db:5432'];
      s.bState = 'đúng';
      s.verdict = { lines: ['B thấy object đầy đủ', 'port=5432, url=db:5432'], tone: 'ok' };
      step(
        'B đọc cfg.port → 5432',
        <>
          <p>
            W port →(chương trình)→ W inst (release) →(sync-with)→ R inst (acquire) →(chương trình)→ R port. Bắc cầu: lệnh ghi port xảy ra trước
            lệnh đọc port, B phải thấy 5432.
          </p>
        </>,
        '@check1',
        [log.ok('B: connect db:5432')],
        ['B', 'verdict', 'hb'],
      );

      step(
        'Sau lần đầu: chi phí chỉ là một lệnh đọc acquire',
        <>
          <p>
            Mỗi lời gọi sau đó chỉ đọc volatile một lần: trên x86 là một <code>mov</code> thường, trên ARM là <code>ldar</code>, rẻ hơn khoá rất
            nhiều. Mẹo trong code Java: chép <code>inst</code> vào biến cục bộ rồi dùng biến đó, để chỉ đọc volatile một lần thay vì hai.
          </p>
        </>,
        '@check1',
        [log.app('get(): 1 volatile read (~1 ns)')],
        [],
      );
    } else {
      s.bPc = [L(1)];
      s.bReg = ['lock(m): chờ A nhả khoá'];
      s.bState = 'chờ khoá';
      step(
        'B: lock(m) → phải chờ A',
        <>
          <p>
            B gọi get() và đứng chờ ở <code>lock(m)</code> vì A đang giữ. Chờ ngắn thì spin vài vòng, lâu thì ngủ qua futex.
          </p>
        </>,
        '@lock',
        [log.app('B: lock(m) contended → wait')],
        ['B'],
      );

      s.lock = 'B';
      s.aPc = [L(4)];
      ev('a4', 'A', 'unlock m', 'ok');
      edge('a3', 'a4', 'po');
      ev('b0', 'B', 'lock m', 'ok');
      edge('a4', 'b0', 'sw');
      s.bPc = [L(2), L(5)];
      ev('b1', 'B', 'R port → 5432', 'ok');
      edge('b0', 'b1', 'po');
      s.bReg = ['inst != null', 'cfg.port → 5432'];
      s.bState = 'đúng';
      s.verdict = { lines: ['B thấy object đầy đủ', 'nhưng mọi lời gọi đều khoá'], tone: 'ok' };
      step(
        'A unlock → B lock: thấy object đầy đủ',
        <>
          <p>
            <code>unlock(m)</code> của A synchronizes-with <code>lock(m)</code> của B. Mọi lệnh ghi field trong khoá xảy ra trước mọi lệnh đọc của
            B sau khi lấy khoá.
          </p>
        </>,
        '@lock',
        [log.ok('B: lock(m) acquired · port=5432')],
        ['B', 'hb', 'verdict'],
      );

      step(
        'Cái giá: mọi lời gọi đều qua khoá',
        <>
          <p>
            Sau khi Config đã có, mỗi lời gọi vẫn lock/unlock. Không tranh chấp thì cỡ 20 ns, chấp nhận được. Nhưng nếu 32 thread gọi get() hàng
            triệu lần mỗi giây, cache line của khoá chạy qua lại giữa các lõi, mỗi lần 50–100 ns, và khoá thành nút cổ chai. Đó là lý do người ta
            nghĩ ra DCL, và cũng là lý do DCL hay bị viết sai.
          </p>
        </>,
        '@lock',
        [log.warn('32 threads × get(): lock contention trên một cache line')],
        [],
      );
    }

    step(
      'Vẽ happens-before',
      sync === 'none' ? (
        <>
          <p>
            Lệnh ghi field (A) và lệnh đọc field (B) không có cạnh nào nối: data race. Đáng chú ý: A <i>có</i> dùng khoá, nhưng khoá chỉ tạo cạnh
            với thread nào cũng lấy khoá đó. Check 1 là lối tắt đi vòng qua khoá.
          </p>
        </>
      ) : (
        <>
          <p>
            Có đường đi từ lệnh ghi field của A tới lệnh đọc field của B qua cạnh synchronizes-with (
            {sync === 'atomic' ? 'ghi volatile → đọc volatile' : 'unlock → lock'}). Đó là bằng chứng đúng, không phụ thuộc kiến trúc hay compiler.
          </p>
        </>
      ),
      '@check1',
      [sync === 'none' ? log.warn('race: W port (A) ↔ R port (B)') : log.ok('W port →hb→ R port')],
      ['hb'],
    );
    if (sync === 'none') edge('a2', 'b1', 'race');

    step(
      'Java: field final cứu được một phần',
      <>
        <p>
          Java có quy tắc riêng cho <code>final</code> (JLS 17.5): nếu <code>port</code> và <code>url</code> là <code>final</code>, thread nào
          thấy được tham chiếu tới object cũng thấy giá trị final đã ghi trong constructor, kể cả khi công bố qua data race. Object bất biến (
          <code>record</code>) vì thế an toàn hơn nhiều.
        </p>
        <p>
          Nhưng chỉ đúng cho field final và những gì chúng trỏ tới lúc constructor xong. Go, C#, Rust không có quy tắc tương tự cho field thường:
          đừng dựa vào nó, hãy công bố cho đúng.
        </p>
      </>,
      '@decl',
      [log.app('record Config(int port, String url) — mọi field đều final')],
      [],
    );

    step(
      'Cách đúng và gọn trong từng ngôn ngữ',
      <>
        <ul>
          <li>
            <b>Go</b>: <code>sync.Once</code>, <code>sync.OnceValue</code> (Go 1.21+). Đường nhanh là một atomic load.
          </li>
          <li>
            <b>Java</b>: holder class (JVM khởi tạo class đúng một lần, có khoá sẵn), hoặc DCL với <code>volatile</code>.
          </li>
          <li>
            <b>C#</b>: <code>Lazy&lt;T&gt;</code> (mặc định ExecutionAndPublication) hoặc <code>LazyInitializer.EnsureInitialized</code>.
          </li>
          <li>
            <b>Rust</b>: <code>OnceLock</code>, <code>LazyLock</code> (1.80+). Bản hỏng không viết được bằng code an toàn.
          </li>
          <li>
            <b>Node</b>: một thread nên không có vấn đề này; bẫy là khởi tạo async bị gọi hai lần, giữ <code>Promise</code> thay vì kết quả.
          </li>
        </ul>
      </>,
      '@once',
      [log.ok('dùng thư viện chuẩn thay vì tự viết DCL')],
      [],
    );

    step(
      'Bỏ check 2 thì sao?',
      <>
        <p>
          A và B cùng thấy null ở check 1, lần lượt vào khoá. Không có check 2, B tạo Config <b>lần thứ hai</b>, ghi đè inst. Hai phiên bản Config
          cùng tồn tại: hai connection pool, hai bộ đếm, hoặc gọi API đắt hai lần lúc khởi động. Đây là lỗi logic, không phải lỗi memory model,
          nhưng hay đi kèm.
        </p>
      </>,
      '@check2',
      [log.warn('Config initialized twice (pool size ×2)')],
      [],
    );

    step(
      'Vì sao bug này sống sót qua review và test',
      <>
        <ul>
          <li>Cửa sổ lỗi chỉ vài chục nano giây, và chỉ ở lần khởi tạo đầu tiên.</li>
          <li>Trên x86, phần cứng không đảo ghi–ghi; chỉ JIT mới có thể gây lỗi, mà JIT hiếm khi làm.</li>
          <li>Unit test chạy một thread. Muốn bắt phải chạy hàng triệu lần với nhiều thread, hoặc dùng công cụ.</li>
        </ul>
        <p>Chuyển sang ARM, khởi động nhiều pod cùng lúc dưới tải: lỗi bắt đầu xuất hiện trong log.</p>
      </>,
      '@check1',
      [log.app('xác suất thấp × số lần deploy × số pod = sẽ xảy ra')],
      [],
    );

    if (sync === 'mutex') {
      step(
        'Đổi sang RWMutex/ReadWriteLock cho nhanh?',
        <>
          <p>
            Mọi lời gọi chỉ đọc inst nên nghe có vẻ hợp với khoá đọc. Nhưng lấy khoá đọc vẫn là một lệnh atomic <b>ghi</b> vào bộ đếm người đọc của
            khoá: 32 lõi cùng lấy khoá đọc vẫn tranh nhau một cache line. Sau khi khởi tạo xong, cách rẻ nhất là một lệnh đọc acquire: đúng thứ mà{' '}
            <code>sync.Once</code>, <code>Lazy&lt;T&gt;</code>, <code>OnceLock</code> làm ở đường nhanh.
          </p>
        </>,
        '@lock,@once',
        [log.app('RLock(): atomic add trên readerCount → vẫn tranh cache line')],
        [],
      );
    }

    toolsStep('@check1', '@new');
    archStep('@new');
    fixStep('@once');
    summary('@once');
  }

  /* =================== Kịch bản 3: bộ đếm =================== */
  function counter() {
    if (sync === 'none') {
      s.aCode = ['r1 = count      // load', 'r1 = r1 + 1     // add', 'count = r1      // store'];
    } else if (sync === 'atomic') {
      s.aCode = ['count.fetch_add(1)', ARM ? '// ldaddal (ARMv8.1 LSE)' : '// lock xadd [count], 1'];
    } else {
      s.aCode = ['lock(m)', 'r1 = count', 'count = r1 + 1', 'unlock(m)'];
    }
    s.bCode = s.aCode.map((l) => l.replace('r1', 'r2').replace('r1', 'r2'));
    s.mem = [{ name: 'count', val: '0', tone: 'muted' }];
    s.aReg = ['r1 = ?'];
    s.bReg = ['r2 = ?'];

    step(
      'Hai thread cùng tăng một bộ đếm',
      <>
        <p>
          Bộ đếm request, số đơn đã xử lý, số lần retry… Hai thread mỗi cái gọi <code>count++</code>; mong đợi count = 2. Ở quy mô thật: hai thread
          mỗi cái tăng 1 000 000 lần, mong 2 000 000. Cách đồng bộ: <b>{SYNC_LABEL[sync]}</b>, kiến trúc <b>{ARCH_LABEL[arch]}</b>.
        </p>
        <p className="muted">
          Bài <a href="#/lesson/cas-lockfree">CAS & lock-free</a> đi sâu vào vòng CAS; ở đây tập trung vào vì sao <code>++</code> mất cập nhật và vì
          sao <code>volatile</code> không cứu được.
        </p>
      </>,
      sync === 'none' ? '@inc' : sync === 'atomic' ? '@atomic' : '@mutex',
      [log.app(`scenario=counter sync=${sync} arch=${arch}`)],
    );

    s.compTitle = sync === 'none' ? 'count++ thành 3 lệnh' : sync === 'atomic' ? 'một lệnh RMW không chia cắt' : 'đọc-cộng-ghi trong vùng khoá';
    s.compTone = sync === 'none' ? 'danger' : 'ok';
    s.comp =
      sync === 'none'
        ? ARM
          ? ['ldr  x1, [count]', 'add  x1, x1, #1', 'str  x1, [count]', '// 3 lệnh, xen vào giữa được']
          : ['mov  rax, [count]', 'add  rax, 1', 'mov  [count], rax', '// (hoặc add [count],1 không lock:', '//  vẫn không atomic giữa các lõi)']
        : sync === 'atomic'
          ? ARM
            ? ['ldaddal x1, x0, [count]', '// ARMv8.0: vòng ldaxr/stlxr', '// thử lại nếu bị chen']
            : ['lock xadd [count], rax', '// LOCK: giữ cache line', '// suốt đọc-cộng-ghi']
          : ['lock(m)    // CAS + acquire', 'r = count; count = r + 1', 'unlock(m)  // release'];
    step(
      sync === 'none' ? 'count++ là ba thao tác' : sync === 'atomic' ? 'fetch_add: một lệnh đọc-sửa-ghi không chia cắt' : 'count++ bên trong khoá',
      sync === 'none' ? (
        <>
          <p>
            <code>count++</code> trông như một thao tác, nhưng CPU làm ba việc: đọc vào thanh ghi, cộng, ghi lại. Giữa đọc và ghi, lõi khác có thể
            đọc cùng giá trị cũ. Ngay cả lệnh x86 <code>add [mem], 1</code> (một lệnh) cũng không atomic giữa các lõi nếu thiếu tiền tố{' '}
            <code>lock</code>.
          </p>
        </>
      ) : sync === 'atomic' ? (
        <>
          <p>
            {ARM ? (
              <>
                ARMv8.1 có lệnh <code>ldadd</code> (LSE): cộng ngay tại cache. ARMv8.0 dùng vòng <code>ldaxr</code>/<code>stlxr</code>: đọc độc
                quyền, ghi có điều kiện, bị chen thì thử lại. Go, Java, .NET chọn LSE khi CPU có (Graviton 2 trở lên đều có).
              </>
            ) : (
              <>
                <code>lock xadd</code>: tiền tố <code>lock</code> giữ cache line ở trạng thái độc quyền suốt đọc-cộng-ghi, không lõi nào chen vào
                giữa được. Lệnh có lock cũng là rào chắn toàn phần.
              </>
            )}
          </p>
        </>
      ) : (
        <>
          <p>
            Ba thao tác vẫn là ba, nhưng chỉ một thread được ở trong vùng khoá tại một thời điểm. unlock (release) → lock (acquire) bảo đảm thread
            sau thấy giá trị thread trước ghi.
          </p>
        </>
      ),
      sync === 'none' ? '@inc' : sync === 'atomic' ? '@atomic' : '@mutex',
      [log.os(s.comp[0])],
      ['comp'],
    );

    if (sync === 'none') {
      s.aPc = [0];
      s.aReg = ['r1 = count → 0'];
      s.aState = 'đang chạy';
      ev('a1', 'A', 'R count=0', 'muted');
      step(
        'A: r1 = count → 0',
        <p>A đọc count vào thanh ghi r1: 0.</p>,
        '@inc',
        [log.os('core1: load count → 0')],
        ['A', 'mem'],
      );

      s.bPc = [0];
      s.bReg = ['r2 = count → 0'];
      s.bState = 'đang chạy';
      ev('b1', 'B', 'R count=0', 'muted');
      step(
        'B: r2 = count → 0 (cùng lúc)',
        <p>
          Gần như cùng lúc, B cũng đọc count: vẫn 0, vì A chưa ghi gì. Hai thread giờ cùng cầm giá trị cũ. Đây là khe hở <b>read-modify-write</b>.
        </p>,
        '@inc',
        [log.os('core2: load count → 0')],
        ['B', 'mem'],
      );

      s.aPc = [1, 2];
      s.aReg = ['r1 = 0 + 1 = 1', 'count = 1 → store buffer'];
      push('A', 'count', 'count=1');
      ev('a2', 'A', 'W count=1');
      edge('a1', 'a2', 'po');
      step(
        'A: cộng 1, ghi count = 1',
        <p>A tính 1 và ghi. Lệnh ghi vào store buffer của lõi 1.</p>,
        '@inc',
        [log.os('core1: store count=1')],
        ['A', 'sbA'],
      );

      s.bPc = [1, 2];
      s.bReg = ['r2 = 0 + 1 = 1', 'count = 1 → store buffer'];
      push('B', 'count', 'count=1');
      ev('b2', 'B', 'W count=1');
      edge('b1', 'b2', 'po');
      step(
        'B: cộng 1, ghi count = 1',
        <p>B cũng tính từ 0, ra 1, và ghi. B không biết A đã tăng.</p>,
        '@inc',
        [log.os('core2: store count=1')],
        ['B', 'sbB'],
      );

      drain('A', 'count', '1');
      drain('B', 'count', '1');
      setMem('count', '1', 'danger');
      s.verdict = { lines: ['count = 1, mong 2', 'mất một lần tăng', '(lost update)'], tone: 'danger' };
      step(
        'Cả hai xả: count = 1. Mất một lần tăng',
        <>
          <p>
            Hai lệnh ghi lần lượt vào bộ nhớ chung, cả hai đều ghi 1. Lần tăng của A bị ghi đè: <b>lost update</b>. Không có lỗi, không có exception,
            chỉ có con số sai. Trên x86 hay ARM đều vậy: đây là lỗi atomicity, không phải lỗi thứ tự.
          </p>
        </>,
        '@inc',
        [log.warn('count = 1 (mong 2)')],
        ['mem', 'verdict'],
      );

      step(
        'Chạy 1 000 000 lần mỗi thread',
        <>
          <p>
            Kết quả mỗi lần chạy một khác: 1 183 402, 1 529 977, 1 041 556… Cũng có thể ra <b>đúng 1 000 000</b>: compiler thấy vòng lặp chỉ tăng
            một biến thường, giữ count trong thanh ghi suốt vòng lặp và ghi một lần ở cuối (<code>count += 1 000 000</code>), nên một thread ghi
            đè toàn bộ công sức của thread kia.
          </p>
          <p>Thỉnh thoảng còn ra đúng 2 000 000: khi hai thread không chạy chồng nhau (máy rảnh, vòng ngắn). Test "đã pass" không chứng minh gì.</p>
        </>,
        '@inc',
        [log.warn('run1: 1183402 · run2: 1529977 · run3: 1000000')],
        ['verdict'],
      );
    } else if (sync === 'atomic') {
      s.aPc = [0];
      s.aReg = [ARM ? 'ldaddal: giành line count' : 'lock xadd: giành line count'];
      s.aState = 'đang chạy';
      ev('a1', 'A', 'RMW 0 → 1', 'ok');
      step(
        'A: fetch_add giành cache line độc quyền',
        <p>Lõi 1 lấy cache line chứa count ở trạng thái Modified và khoá nó trong suốt lệnh.</p>,
        '@atomic',
        [log.os(ARM ? 'core1: ldaddal [count]' : 'core1: lock xadd [count]')],
        ['A', 'mem'],
      );

      s.bPc = [0];
      s.bReg = ['fetch_add: chờ cache line', '(lõi 1 đang giữ)'];
      s.bState = 'chờ line';
      step(
        'B: fetch_add cùng lúc → phải chờ line',
        <p>
          Lõi 2 cũng muốn line đó. Yêu cầu của nó bị hoãn tới khi lệnh của lõi 1 xong. Không ai đọc được giá trị "giữa chừng".
        </p>,
        '@atomic',
        [log.os('core2: RFO count → chờ core1')],
        ['B'],
      );

      setMem('count', '1');
      s.aReg = ['count: 0 → 1 (trả về 0)'];
      s.aState = 'xong';
      step(
        'A xong: count = 1',
        <p>Lệnh của A hoàn tất, count = 1, line được nhả cho lõi 2.</p>,
        '@atomic',
        [log.os('core1: count 0 → 1')],
        ['A', 'mem'],
      );

      setMem('count', '2');
      ev('b1', 'B', 'RMW 1 → 2', 'ok');
      edge('a1', 'b1', 'sw');
      s.bReg = ['count: 1 → 2 (trả về 1)'];
      s.bState = 'xong';
      step(
        'B: line sang lõi 2, 1 → 2',
        <p>
          Lõi 2 nhận line với giá trị mới nhất (1) và cộng thành 2. Mọi thao tác RMW trên cùng một biến atomic xếp thành một thứ tự duy nhất (
          <i>modification order</i>), mỗi cái đọc đúng giá trị cái trước ghi.
        </p>,
        '@atomic',
        [log.os('core2: count 1 → 2')],
        ['B', 'mem'],
      );

      s.verdict = { lines: ['count = 2: đúng', 'không mất lần nào'], tone: 'ok' };
      step(
        'Kết quả đúng: 2',
        <p>Hai lần tăng đều còn. Đúng trên mọi kiến trúc, mọi mức tối ưu.</p>,
        '@atomic',
        [log.ok('count = 2')],
        ['verdict'],
      );

      step(
        '1 000 000 lần mỗi thread: đúng, nhưng chậm hơn bạn nghĩ',
        <>
          <p>
            Luôn ra đúng 2 000 000. Nhưng mỗi lần tăng, cache line phải chuyển giữa hai lõi: cỡ 20–100 ns khi tranh chấp, so với ~1 ns khi một lõi
            tự tăng biến của mình. 2 triệu lần ≈ 40–200 ms thay vì ~2 ms. Với 32 lõi cùng tăng một bộ đếm, nó thành điểm nghẽn của cả service.
          </p>
        </>,
        '@atomic',
        [log.app('2 000 000 · ~60 ns/op khi tranh chấp')],
        ['verdict'],
      );
    } else {
      s.lock = 'A';
      s.aPc = [0, 1];
      s.aReg = ['giữ khoá m', 'r1 = count → 0'];
      s.aState = 'trong khoá';
      ev('a0', 'A', 'lock m', 'ok');
      ev('a1', 'A', 'R 0 · W 1', 'app');
      edge('a0', 'a1', 'po');
      step(
        'A: lock(m), đọc count → 0',
        <p>A lấy khoá rồi mới đọc. Từ đây tới unlock, không thread nào khác vào được vùng này.</p>,
        '@mutex',
        [log.os('core1: lock(m) · load count → 0')],
        ['A'],
      );

      s.bPc = [0];
      s.bReg = ['lock(m): chờ A'];
      s.bState = 'chờ khoá';
      step(
        'B: lock(m) → phải chờ',
        <p>
          B muốn vào nhưng A đang giữ khoá. Mutex hiện đại spin một chút rồi cho thread ngủ trên <code>futex</code>; đánh thức lại tốn vài µs.
        </p>,
        '@mutex',
        [log.os('core2: lock(m) contended → futex_wait')],
        ['B'],
      );

      s.aPc = [2, 3];
      push('A', 'count', 'count=1');
      drain('A', 'count', '1');
      s.lock = null;
      ev('a2', 'A', 'unlock m', 'ok');
      edge('a1', 'a2', 'po');
      s.aReg = ['count = 1', 'unlock(m): release'];
      s.aState = 'xong';
      step(
        'A: ghi count = 1, unlock (release)',
        <p>unlock là release: lệnh ghi count = 1 hiện ra trước khi khoá được nhả. Sau đó B được đánh thức.</p>,
        '@mutex',
        [log.os('core1: store count=1 · unlock(m) → futex_wake')],
        ['A', 'mem'],
      );

      s.lock = 'B';
      s.bPc = [1, 2, 3];
      setMem('count', '2');
      ev('b0', 'B', 'lock m', 'ok');
      ev('b1', 'B', 'R 1 · W 2', 'app');
      ev('b2', 'B', 'unlock m', 'ok');
      edge('a2', 'b0', 'sw');
      edge('b0', 'b1', 'po');
      edge('b1', 'b2', 'po');
      s.bReg = ['r2 = count → 1', 'count = 2, unlock'];
      s.bState = 'xong';
      step(
        'B: lock → đọc 1 → ghi 2 → unlock',
        <p>B lấy khoá (acquire), chắc chắn thấy 1, ghi 2.</p>,
        '@mutex',
        [log.os('core2: lock(m) · count 1 → 2 · unlock(m)')],
        ['B', 'mem'],
      );
      s.lock = null;

      s.verdict = { lines: ['count = 2: đúng', 'nhưng có lúc phải ngủ'], tone: 'ok' };
      step(
        'Kết quả đúng: 2',
        <p>Đúng trên mọi kiến trúc. Khoá đắt hơn atomic, nhưng bảo vệ được cả một nhóm thao tác chứ không chỉ một biến.</p>,
        '@mutex',
        [log.ok('count = 2')],
        ['verdict'],
      );

      step(
        '1 000 000 lần mỗi thread: đúng, chậm nhất trong ba cách',
        <>
          <p>
            Luôn ra 2 000 000. Không tranh chấp: ~20 ns mỗi lần. Hai thread tranh nhau liên tục: thread thường xuyên phải ngủ/thức qua futex, mỗi lần
            vài µs; tổng có thể lên hàng trăm ms tới vài giây, chậm hơn atomic nhiều lần. Dùng khoá khi cần cập nhật <b>nhiều biến cùng lúc</b>,
            không phải cho một bộ đếm.
          </p>
        </>,
        '@mutex',
        [log.app('2 000 000 · chậm hơn atomic nhiều lần khi tranh chấp')],
        ['verdict'],
      );
    }

    step(
      'volatile không làm ++ thành atomic',
      <>
        <p>
          Hiểu nhầm kinh điển trong Java/C#: khai báo <code>volatile long count</code> rồi <code>count++</code>. Volatile bảo đảm <b>thấy</b> giá trị
          mới nhất và <b>thứ tự</b>, nhưng ++ vẫn là đọc rồi ghi hai lần riêng. Hai thread vẫn cùng đọc 5, cùng ghi 6. Cần{' '}
          <code>AtomicLong</code>, <code>Interlocked.Increment</code>, <code>atomic.Int64.Add</code>.
        </p>
        <p className="muted">Visibility (thấy được) và atomicity (không bị chen giữa) là hai đảm bảo khác nhau.</p>
      </>,
      sync === 'none' ? '@inc' : sync === 'atomic' ? '@atomic' : '@mutex',
      [log.warn('volatile long n; n++ → vẫn mất cập nhật')],
      [],
    );

    if (sync === 'none') {
      edge('a1', 'b2', 'race');
      edge('b1', 'a2', 'race');
    }
    step(
      'Vẽ happens-before',
      sync === 'none' ? (
        <>
          <p>
            Bốn truy cập, hai ghi, không cạnh nào nối hai thread: data race. Ngôn ngữ không hứa gì về kết quả (C/C++: hành vi không xác định).
          </p>
        </>
      ) : sync === 'atomic' ? (
        <>
          <p>
            Thao tác atomic không bao giờ tạo data race. Lần RMW của B <b>đọc giá trị</b> do lần RMW của A ghi; nếu thao tác có ngữ nghĩa release/
            acquire (mặc định ở Go/Java/C#), đó cũng là một cạnh synchronizes-with.
          </p>
        </>
      ) : (
        <>
          <p>unlock của A synchronizes-with lock của B, nên đọc-ghi của A xảy ra trước đọc-ghi của B. Không có race.</p>
        </>
      ),
      sync === 'none' ? '@inc' : sync === 'atomic' ? '@atomic' : '@mutex',
      [sync === 'none' ? log.warn('race: A ↔ B trên count') : log.ok('không có data race')],
      ['hb'],
    );

    step(
      'Bộ đếm cần ordering nào?',
      <>
        <p>
          Bộ đếm thuần (metrics, thống kê) chỉ cần <b>atomicity</b>: Rust dùng <code>fetch_add(1, Relaxed)</code>, rẻ nhất trên ARM. Nhưng nếu bộ
          đếm dùng làm tín hiệu ("đếm đủ N worker xong thì đọc kết quả của chúng"), lệnh tăng phải là release và lệnh đọc là acquire, nếu không
          kết quả của worker có thể chưa hiện ra. Go/Java/C# không cho chọn: atomic luôn đủ mạnh.
        </p>
      </>,
      sync === 'atomic' ? '@atomic' : sync === 'mutex' ? '@mutex' : '@inc',
      [log.app('metrics: Relaxed · tín hiệu: Release/Acquire')],
      [],
    );

    step(
      'Nhiều lõi cùng tăng: chia nhỏ bộ đếm',
      <>
        <p>
          Một biến atomic mà 32 lõi cùng tăng là một cache line chạy vòng quanh 32 lõi. Cách làm: mỗi lõi/thread tăng ô riêng (đệm đủ 64 byte để
          tránh false sharing, xem <a href="#/lesson/cache-hierarchy">Cache</a>), khi đọc thì cộng các ô. Java có sẵn <code>LongAdder</code>; nhiều
          thư viện metrics (Prometheus client) làm tương tự.
        </p>
      </>,
      sync === 'atomic' ? '@atomic' : sync === 'mutex' ? '@mutex' : '@inc',
      [log.app('LongAdder: cells[] theo thread, sum() khi đọc')],
      [],
    );

    step(
      'Rust và Node: lỗi này bị chặn từ gốc',
      <>
        <p>
          <b>Rust</b> an toàn không biên dịch <code>count += 1</code> trên biến dùng chung giữa các thread: kiểu dữ liệu phải là{' '}
          <code>AtomicU64</code> hoặc nằm trong <code>Mutex</code> (trait <code>Send</code>/<code>Sync</code>). Bản "tách đôi" load rồi store trong
          code mẫu vẫn biên dịch được vì mỗi lệnh đều atomic, và vẫn mất cập nhật: compiler chặn data race, không chặn lỗi logic.
        </p>
        <p>
          <b>Node</b>: code JS chạy trên một thread nên <code>n++</code> an toàn; chỉ khi chia <code>SharedArrayBuffer</code> cho worker_threads mới
          cần <code>Atomics.add</code>. Nhưng nhiều tiến trình Node (cluster, nhiều pod) cùng tăng một bộ đếm trong Redis/DB thì lại là bài toán lost
          update ở tầng khác: dùng <code>INCR</code> hoặc <code>UPDATE … SET n = n + 1</code>.
        </p>
      </>,
      sync === 'none' ? '@inc' : sync === 'atomic' ? '@atomic' : '@mutex',
      [log.app('Rust: error[E0596]/E0277 khi chia sẻ biến thường giữa thread')],
      [],
    );

    step(
      'Cách tốt nhất: không chia sẻ',
      <>
        <p>
          Bộ đếm theo request (số query, số lần retry) để trong biến cục bộ của request, không cần đồng bộ. Bộ đếm toàn cục thì mỗi worker đếm riêng
          rồi gộp định kỳ, hoặc gửi qua channel cho một goroutine duy nhất giữ số. Không có dữ liệu dùng chung thì không có data race để bàn.
        </p>
      </>,
      sync === 'none' ? '@inc' : sync === 'atomic' ? '@atomic' : '@mutex',
      [log.app('local count → gộp mỗi 1 s')],
      [],
    );

    toolsStep(sync === 'none' ? '@inc' : sync === 'atomic' ? '@atomic' : '@mutex', '@inc');
    archStep(sync === 'none' ? '@inc' : sync === 'atomic' ? '@atomic' : '@mutex');
    fixStep(sync === 'atomic' ? '@atomic' : sync === 'mutex' ? '@mutex' : '@atomic');
    summary(sync === 'none' ? '@inc' : sync === 'atomic' ? '@atomic' : '@mutex');
  }

  /* =================== Các bước chung cuối bài =================== */
  function toolsStep(code: string, raceCode: string) {
    step(
      'Công cụ bắt lỗi: đừng tin mắt',
      <>
        <ul>
          <li>
            <b>Go</b>: <code>go test -race</code> / <code>go run -race</code> (dựa trên ThreadSanitizer): chậm 2–20 lần, tốn 5–10 lần bộ nhớ, chỉ
            bắt race <i>thật sự xảy ra</i> trong lần chạy đó. Bật trong CI cho test có goroutine.
          </li>
          <li>
            <b>C/C++/Rust</b>: ThreadSanitizer (<code>-fsanitize=thread</code>; Rust nightly <code>-Zsanitizer=thread</code>), cho code{' '}
            <code>unsafe</code>/FFI. Rust an toàn đã chặn data race lúc biên dịch.
          </li>
          <li>
            <b>Java</b>: <b>jcstress</b> chạy đoạn code hàng triệu lần trên nhiều thread và đếm từng kết quả, vd{' '}
            <code>(ready=1, data=0)</code> là "ACCEPTABLE_INTERESTING". Có sẵn mẫu cho DCL.
          </li>
          <li>
            <b>.NET</b>: không có race detector chuẩn; dùng stress test nhiều thread, hoặc Microsoft Coyote để thử có hệ thống các thứ tự xen kẽ.
          </li>
        </ul>
      </>,
      raceCode,
      sync === 'none'
        ? [log.warn('WARNING: DATA RACE'), log.warn('Write at 0x00c000012078 by goroutine 7: main.writer()'), log.warn('Previous read at 0x00c000012078 by goroutine 8: main.reader()')]
        : [log.ok('go test -race ./... ok (không có race)')],
      [],
    );
    void code;
  }

  function archStep(code: string) {
    step(
      ARM ? 'ARM64: lỗi hiện ra thật' : 'x86 che lỗi, ARM thì không',
      ARM ? (
        <>
          <p>
            Graviton (AWS), Ampere, Apple Silicon đều là ARM64. Code thiếu đồng bộ chạy ổn nhiều năm trên x86 có thể bắt đầu lỗi khi chuyển sang
            đây, vì phần cứng ARM thực sự đảo thứ tự ghi–ghi và đọc–đọc. Trước khi chuyển kiến trúc: chạy race detector, jcstress, và soát mọi
            "cờ tự chế".
          </p>
        </>
      ) : (
        <>
          <p>
            x86 (TSO) chỉ đảo ghi→đọc, nên nhiều code thiếu đồng bộ "tình cờ đúng" về phần cứng; thứ còn lại là compiler. Đổi Inputs sang ARM để
            thấy cùng đoạn code hỏng ở tầng phần cứng. Nếu team chạy cả x86 lẫn Graviton, đừng coi kết quả test trên x86 là bằng chứng.
          </p>
        </>
      ),
      code,
      [log.os(ARM ? 'uname -m → aarch64' : 'uname -m → x86_64')],
      [],
    );
  }

  function fixStep(code: string) {
    const what: Record<Scn, ReactNode> = {
      flag: (
        <>
          Cờ báo hiệu: <code>atomic.Bool</code> (Go), <code>volatile</code>/<code>AtomicBoolean</code> (Java), <code>Volatile.Write/Read</code>{' '}
          (C#), <code>AtomicBool</code> Release/Acquire (Rust), <code>Atomics.store/load</code> (JS). Tốt hơn nữa: đừng tự chế cờ, dùng channel,{' '}
          <code>CountDownLatch</code>, <code>CompletableFuture</code>, <code>TaskCompletionSource</code>.
        </>
      ),
      dcl: (
        <>
          Khởi tạo một lần: <code>sync.OnceValue</code>, holder class, <code>Lazy&lt;T&gt;</code>, <code>OnceLock</code>. Chỉ tự viết DCL khi đã đo
          thấy cần, và luôn với <code>volatile</code>/acquire-release.
        </>
      ),
      counter: (
        <>
          Bộ đếm: <code>atomic.Int64</code>, <code>AtomicLong</code>/<code>LongAdder</code>, <code>Interlocked</code>, <code>AtomicU64</code>,{' '}
          <code>Atomics.add</code>. Cập nhật nhiều biến cùng lúc thì dùng mutex. Không chia sẻ được thì càng tốt: mỗi worker đếm riêng rồi gộp.
        </>
      ),
    };
    step(
      sync === 'none' ? 'Sửa thế nào' : 'Chọn đúng công cụ',
      <>
        <p>{what[scn]}</p>
        <p className="muted">
          Thứ tự ưu tiên: không chia sẻ (mỗi thread dữ liệu riêng, truyền qua channel/queue) → cấu trúc có sẵn của thư viện → mutex → atomic tự
          viết. Càng xuống dưới càng dễ sai.
        </p>
      </>,
      code,
      [log.ok('share memory by communicating')],
      [],
    );
  }

  function summary(code: string) {
    const tip: Record<Sync, string> = {
      none: 'Đổi Đồng bộ sang atomic hoặc mutex để thấy cạnh happens-before xuất hiện, rồi đổi Kiến trúc để so x86 với ARM.',
      atomic: 'Đổi Đồng bộ về "không đồng bộ" để thấy lỗi, hoặc sang mutex để so cách tạo happens-before.',
      mutex: 'Thử atomic để thấy cách rẻ hơn cho một biến, hoặc "không đồng bộ" trên ARM để thấy phần cứng đảo lệnh.',
    };
    step(
      'Tổng kết',
      <>
        <ul>
          <li>
            Compiler và CPU được phép sắp lại lệnh và trì hoãn lệnh ghi (store buffer), miễn là <b>một thread</b> không nhận ra. Thread khác thì
            có thể nhận ra.
          </li>
          <li>
            Ngôn ngữ chỉ hứa đúng khi có <b>happens-before</b>: thứ tự chương trình + synchronizes-with (release→acquire, unlock→lock, channel…).
            Không có thì là data race.
          </li>
          <li>x86 che bớt lỗi (TSO), ARM thì không; compiler thì không che ở đâu cả.</li>
          <li>volatile/atomic cho visibility và thứ tự; atomic RMW mới cho ++ đúng; mutex bảo vệ cả nhóm thao tác.</li>
        </ul>
        <p>{tip[sync]}</p>
      </>,
      code,
      [log.ok(`${SCN_LABEL[scn]} · ${SYNC_LABEL[sync]} · ${arch}`)],
      ['hb'],
    );
  }
}

/* ---------------- Hiển thị ---------------- */

const LANE_Y: Record<'A' | 'B', number> = { A: 446, B: 506 };
const EV_X = (k: number) => 118 + k * 146;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const sv = String(inputs.scenario ?? 'flag');
  const scn: Scn = sv === 'dcl' || sv === 'counter' ? sv : 'flag';
  const yv = String(inputs.sync ?? 'none');
  const sync: Sync = yv === 'atomic' || yv === 'mutex' ? yv : 'none';
  const arch: Arch = String(inputs.arch ?? 'x86') === 'arm' ? 'arm' : 'x86';
  const hl = (k: string) => s.hl.includes(k);

  const memY = (name: string) => 106 + Math.max(0, s.mem.findIndex((m) => m.name === name)) * 30;
  const sbPos = (t: SbTok): [number, number] => {
    if (t.at === 'mem') return [560, memY(t.v) - 5];
    const list = s.sb.filter((x) => x.core === t.core && x.at === 'sb');
    const i = list.findIndex((x) => x.id === t.id);
    const bx = t.core === 'A' ? 20 : 650;
    return [bx + 58 + i * 90, 296];
  };

  const evPos = (id: string): [number, number, number] | null => {
    const e = s.evs.find((x) => x.id === id);
    if (!e) return null;
    const k = s.evs.filter((x) => x.lane === e.lane).indexOf(e);
    return [EV_X(k), LANE_Y[e.lane], textWidth(e.text) + 14];
  };

  const core = (who: 'A' | 'B') => {
    const x = who === 'A' ? 20 : 650;
    const code = who === 'A' ? s.aCode : s.bCode;
    const pc = who === 'A' ? s.aPc : s.bPc;
    const reg = who === 'A' ? s.aReg : s.bReg;
    const st = who === 'A' ? s.aState : s.bState;
    const bad = st.includes('mãi') || st.includes('lỗi') || st === 'in 0';
    return (
      <g key={who}>
        <Box
          x={x}
          y={40}
          w={290}
          h={330}
          title={`Lõi ${who === 'A' ? 1 : 2} · thread ${who}`}
          sub={`${arch === 'arm' ? 'ARM64' : 'x86-64'} · ${st}`}
          tone={bad ? 'danger' : who === 'A' ? 'app' : 'net'}
          active={hl(who)}
        />
        {code.map((line, i) => (
          <g key={i}>
            {pc.includes(i) && (
              <rect x={x + 10} y={88 + i * 19} width={270} height={18} rx={4} className="tone-hw" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
            )}
            <text x={x + 16} y={101 + i * 19} fontSize={12} className="mono" style={{ fill: pc.includes(i) ? 'var(--text)' : 'var(--muted)', whiteSpace: 'pre' }}>
              {line}
            </text>
          </g>
        ))}
        <Label x={x + 14} y={274} size={11} tone="muted" mono>
          store buffer
        </Label>
        {[0, 1, 2].map((i) => (
          <rect key={i} x={x + 16 + i * 90} y={283} width={84} height={26} rx={6} style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '3 3' }} />
        ))}
        {reg.map((t, i) => (
          <Label key={i} x={x + 14} y={336 + i * 18} size={12} mono>
            {t}
          </Label>
        ))}
      </g>
    );
  };

  return (
    <Stage label="Memory model: store buffer, sắp lại lệnh và happens-before">
      <Label x={20} y={26} size={16} weight={700}>
        {SCN_LABEL[scn]} · {SYNC_LABEL[sync]} · {ARCH_LABEL[arch]}
      </Label>
      {s.lock && (
        <Label x={940} y={26} size={14} weight={700} anchor="end" mono tone="ok">
          khoá m: thread {s.lock}
        </Label>
      )}

      {core('A')}
      {core('B')}

      {/* Bộ nhớ chung */}
      <Box x={330} y={40} w={300} h={170} title="Bộ nhớ chung (cache nhất quán)" sub="giá trị lõi khác nhìn thấy" tone="hw" active={hl('mem')} />
      {s.mem.map((m) => {
        const y = memY(m.name);
        return (
          <g key={m.name}>
            <text x={346} y={y} fontSize={13} className="mono" fontWeight={700}>
              {m.name}
            </text>
            <g className={`tone-${m.tone}`}>
              <rect x={460} y={y - 17} width={156} height={24} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
              <text x={538} y={y} textAnchor="middle" fontSize={13} className="mono" fontWeight={700}>
                {m.val}
              </text>
            </g>
          </g>
        );
      })}

      {/* Compiler */}
      <Box x={330} y={222} w={300} h={148} title="Compiler / JIT" sub={s.compTitle} tone={s.compTone} active={hl('comp')} />
      {s.comp.map((l, i) => (
        <text key={i} x={344} y={280 + i * 17} fontSize={11} className="mono label" style={{ whiteSpace: 'pre' }}>
          {l}
        </text>
      ))}

      {/* Token trong store buffer */}
      {s.sb.map((t) => {
        const [x, y] = sbPos(t);
        return (
          <Mover key={t.id} x={x} y={y}>
            <g className={`tone-${t.core === 'A' ? 'app' : 'net'}`}>
              <rect x={-41} y={-12} width={82} height={24} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.6 }} />
              <text x={0} y={4} textAnchor="middle" fontSize={11} className="mono" fontWeight={700}>
                {t.text}
              </text>
            </g>
          </Mover>
        );
      })}

      {/* Happens-before */}
      <Box x={20} y={382} w={660} h={150} title="Happens-before" sub="xám: thứ tự chương trình · xanh: synchronizes-with · đỏ: race" tone="dns" active={hl('hb')} />
      <Label x={36} y={LANE_Y.A + 5} size={14} weight={700} tone="app">
        A
      </Label>
      <Label x={36} y={LANE_Y.B + 5} size={14} weight={700} tone="net">
        B
      </Label>
      {s.edges.map((e, i) => {
        const a = evPos(e.from);
        const b = evPos(e.to);
        if (!a || !b) return null;
        if (e.kind === 'po') return <Wire key={i} from={[a[0] + a[2] / 2 + 2, a[1]]} to={[b[0] - b[2] / 2 - 2, b[1]]} tone="muted" arrow="end" />;
        const down = a[1] < b[1];
        return (
          <Wire
            key={i}
            from={[a[0], a[1] + (down ? 11 : -11)]}
            to={[b[0], b[1] + (down ? -11 : 11)]}
            tone={e.kind === 'sw' ? 'ok' : 'danger'}
            arrow={e.kind === 'sw' ? 'end' : 'none'}
            dashed={e.kind === 'race'}
            active
          />
        );
      })}
      {s.evs.map((e) => {
        const p = evPos(e.id)!;
        return <Pill key={e.id} x={p[0]} y={p[1] - 10} text={e.text} tone={e.tone} anchor="middle" />;
      })}

      {/* Kết quả */}
      <Box x={692} y={382} w={248} h={150} title="Kết quả" tone={s.verdict ? s.verdict.tone : 'muted'} active={hl('verdict')} dashed={!s.verdict} />
      {(s.verdict?.lines ?? ['(chưa có)']).map((t, i) => (
        <Label key={i} x={706} y={436 + i * 22} size={14} weight={i === 0 ? 700 : 500} tone={s.verdict ? s.verdict.tone : 'muted'}>
          {t}
        </Label>
      ))}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần memory model?</h2>
      <p>
        Một thread đơn lẻ luôn thấy code của mình chạy đúng thứ tự viết. Nhưng để chạy nhanh, compiler sắp lại và gộp lệnh, giữ biến trong thanh
        ghi; CPU chạy lệnh không theo thứ tự và để lệnh ghi chờ trong store buffer. Tất cả đều vô hình với chính thread đó, nhưng thread khác thì
        nhìn thấy. <b>Memory model</b> là hợp đồng của ngôn ngữ: khi nào một lệnh ghi ở thread này chắc chắn được thread kia thấy.
      </p>

      <h2>Cách hoạt động</h2>
      <h3>Ba nguồn gây "đọc thấy giá trị cũ"</h3>
      <ul>
        <li>
          <b>Compiler/JIT</b>: hoist lệnh đọc ra khỏi vòng lặp, đảo các lệnh ghi không phụ thuộc nhau, gộp nhiều lần ghi thành một.
        </li>
        <li>
          <b>Store buffer</b>: lệnh ghi chờ ở lõi mình trước khi tới cache dùng chung; lõi khác chưa thấy.
        </li>
        <li>
          <b>Phần cứng đảo thứ tự</b>: x86 (TSO) cho phép đọc vượt một lệnh ghi trước đó tới địa chỉ khác; atomic, fence và vùng nhớ đặc biệt có quy tắc riêng. ARM64, POWER cho đảo gần như mọi cặp truy cập khác địa chỉ.
        </li>
      </ul>
      <h3>Happens-before</h3>
      <p>
        Ngôn ngữ không bắt bạn nghĩ về store buffer. Nó định nghĩa <b>happens-before</b>: thứ tự chương trình trong mỗi thread, cộng các cạnh{' '}
        <b>synchronizes-with</b> giữa thread, lấy bắc cầu. Cạnh synchronizes-with có từ: ghi release → đọc acquire thấy giá trị đó (atomic,
        volatile), unlock → lock kế tiếp, gửi channel → nhận, <code>Thread.start()</code> → code của thread con, kết thúc thread →{' '}
        <code>join()</code>. Hai truy cập cùng biến, ít nhất một là ghi, không có happens-before giữa chúng = <b>data race</b>.
      </p>

      <h2>So sánh các công cụ</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Thấy được (visibility)</th>
            <th>Giữ thứ tự</th>
            <th>++ không mất</th>
            <th>Chi phí</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Biến thường</td>
            <td>không hứa</td>
            <td>không</td>
            <td>không</td>
            <td>0</td>
          </tr>
          <tr>
            <td>Java/C# volatile</td>
            <td>có</td>
            <td>có (acquire/release; Java: seq-cst)</td>
            <td>không</td>
            <td>x86: đọc ≈ mov</td>
          </tr>
          <tr>
            <td>Atomic (Go, Java Atomic*, Rust, Interlocked)</td>
            <td>có</td>
            <td>có (Rust: tuỳ Ordering)</td>
            <td>có (RMW)</td>
            <td>RMW 10–100 ns khi tranh chấp</td>
          </tr>
          <tr>
            <td>Mutex</td>
            <td>có</td>
            <td>có</td>
            <td>có, cho cả nhóm biến</td>
            <td>~20 ns; µs khi phải ngủ</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Biến bool đọc/ghi là atomic rồi, khỏi cần đồng bộ"</b>. Không rách giá trị không có nghĩa là thấy được và đúng thứ tự: compiler vẫn
          hoist, CPU vẫn đảo.
        </li>
        <li>
          <b>"volatile là atomic"</b>. Volatile của Java/C# không làm <code>count++</code> đúng. <code>volatile</code> trong C/C++ còn yếu hơn:
          không tạo happens-before, chỉ dành cho I/O ánh xạ bộ nhớ.
        </li>
        <li>
          <b>"Chạy test 1 000 lần không lỗi"</b>. Race có cửa sổ nano giây và phụ thuộc kiến trúc; dùng <code>-race</code>, TSan, jcstress.
        </li>
        <li>
          <b>"Thêm sleep là hết"</b>. Sleep không tạo happens-before; nó chỉ làm lỗi hiếm hơn.
        </li>
        <li>
          <b>DCL không volatile</b>: object được công bố trước khi constructor ghi xong.
        </li>
        <li>
          <b>Ghi dữ liệu sau khi đã bật cờ</b>: release chỉ bảo vệ những gì ghi trước nó.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`go test -race ./...                 # Go: bật trong CI
go build -race && ./app             # chạy thử bản có race detector
RUSTFLAGS=-Zsanitizer=thread cargo +nightly test   # Rust unsafe/FFI
clang -fsanitize=thread -g main.c   # C/C++
# Java: jcstress (OpenJDK Code Tools)
java -jar jcstress.jar -t DCL       # đếm kết quả (ready=1,data=0)…
objdump -d app | grep -E 'xchg|lock|ldar|stlr|dmb'   # xem rào chắn thật`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/threads-sync">Thread & đồng bộ</a>, <a href="#/lesson/cas-lockfree">CAS & lock-free</a>,{' '}
        <a href="#/lesson/cache-hierarchy">Cache & false sharing</a>, <a href="#/lesson/cpu-pipeline">Pipeline CPU</a> (vì sao CPU chạy lệnh
        không theo thứ tự), <a href="#/lesson/green-threads">Goroutine & virtual thread</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'memory-model',
  section: 'runtime',
  order: 406,
  level: 'Middle',
  title: 'Memory model: visibility, reordering & happens-before',
  short: 'Memory model',
  summary:
    'Thread A ghi xong mà thread B vẫn đọc giá trị cũ: CPU và compiler được phép sắp lại lệnh; atomic/volatile và mutex tạo quan hệ happens-before, cùng lỗi double-checked locking kinh điển.',
  code: [
    { name: 'flag', lang: 'go', source: '', variants: FLAG, caption: 'Cờ báo hiệu: không đồng bộ, atomic, mutex' },
    { name: 'singleton', lang: 'go', source: '', variants: SINGLETON, caption: 'Khởi tạo một lần: DCL hỏng và cách đúng' },
    { name: 'counter', lang: 'go', source: '', variants: COUNTER, caption: 'Bộ đếm count++: mất cập nhật, atomic, mutex' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'flag', label: 'Cờ báo hiệu (data + ready)' },
        { value: 'dcl', label: 'Double-checked locking (singleton)' },
        { value: 'counter', label: 'Bộ đếm count++' },
      ],
    },
    {
      key: 'sync',
      label: 'Đồng bộ',
      type: 'select',
      options: [
        { value: 'none', label: 'Không đồng bộ' },
        { value: 'atomic', label: 'atomic / volatile' },
        { value: 'mutex', label: 'mutex' },
      ],
    },
    {
      key: 'arch',
      label: 'Kiến trúc',
      type: 'select',
      options: [
        { value: 'x86', label: 'x86-64 (TSO)' },
        { value: 'arm', label: 'ARM64 (bộ nhớ yếu)' },
      ],
    },
  ],
  defaults: { scenario: 'flag', sync: 'none', arch: 'x86' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Thread A / lệnh ghi' },
    { tone: 'net', label: 'Thread B' },
    { tone: 'hw', label: 'Bộ nhớ chung / dòng đang chạy' },
    { tone: 'ok', label: 'Có đồng bộ (synchronizes-with)' },
    { tone: 'danger', label: 'Data race / giá trị sai' },
  ],
};

export default lesson;
