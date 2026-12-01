import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Scn = 'counter' | 'aba' | 'aba-tag' | 'db-naive' | 'db-version';
type TSt = 'run' | 'idle' | 'pre' | 'ok' | 'fail' | 'done';

interface Th {
  id: string;
  title: string;
  sub: string;
  tone: Tone;
  st: TSt;
  regs: [string, string][];
  hl: number[];
}

type NSt = 'in' | 'out' | 'freed' | 'lost';
interface Node {
  id: string;
  next: string | null;
  st: NSt;
}

interface S {
  kind: 'counter' | 'aba' | 'db';
  th: Th[];
  cur: string | null;
  flow: null | { from: string; dir: 'read' | 'cas'; ok?: boolean; label: string };
  /* counter */
  counter: number;
  owner: string | null;
  attempts: { t: string; ok: boolean }[];
  /* aba */
  top: string | null;
  tag: number;
  tagged: boolean;
  nodes: Node[];
  hist: [string, string, string][];
  alloc: string[];
  topBad: boolean;
  /* db */
  stock: number;
  version: number;
  orders: string[];
  sql: { who: string; text: string; res: string; bad?: boolean; good?: boolean }[];
  verdict: null | { ok: boolean; text: string };
}

const COUNTER: CodeFile['variants'] = {
  go: {
    file: 'counter.go',
    source: `// counter.go: sync/atomic
var counter atomic.Int64

func incCAS() { «incCas»
	for { «incCas»
		old := counter.Load() // đọc «incCas,load»
		next := old + 1       // tính trên bản sao «incCas,compute»
		if counter.CompareAndSwap(old, next) { // x86: lock cmpxchg «incCas,cmpx»
			return «incCas»
		} // thất bại: thread khác vừa ghi → đọc lại, thử lại «incCas,retry»
	} «incCas»
} «incCas»

func incAdd() { «xadd»
	counter.Add(1) // x86: lock xadd, không bao giờ thất bại «xadd»
} «xadd»

// CAS(addr, expected, new) làm NGUYÊN TỬ: «def»
//   if *addr == expected { *addr = new; return true } «def»
//   return false «def»
`,
  },
  node: {
    file: 'counter.ts',
    source: `// counter.ts: Atomics trên SharedArrayBuffer (chia sẻ giữa các worker_threads;
// JS trong 1 thread thì không cần CAS vì không ai chen vào giữa)
const counter = new Int32Array(new SharedArrayBuffer(4));

function incCas() { «incCas»
  for (;;) { «incCas»
    const old = Atomics.load(counter, 0);   // đọc «incCas,load»
    const next = old + 1;                   // tính trên bản sao «incCas,compute»
    if (Atomics.compareExchange(counter, 0, old, next) === old) return; // x86: lock cmpxchg «incCas,cmpx»
    // thất bại: worker khác vừa ghi → đọc lại, thử lại «incCas,retry»
  } «incCas»
} «incCas»

function incAdd() { «xadd»
  Atomics.add(counter, 0, 1);               // x86: lock xadd, không bao giờ thất bại «xadd»
} «xadd»

// compareExchange(arr, i, expected, new) làm NGUYÊN TỬ: «def»
//   const cur = arr[i]; if (cur === expected) arr[i] = new; «def»
//   return cur;  // === expected nghĩa là thành công «def»
`,
  },
  java: {
    file: 'Counter.java',
    source: `// Counter.java: java.util.concurrent.atomic
final AtomicInteger counter = new AtomicInteger();

void incCas() { «incCas»
    int old, next; «incCas»
    do { «incCas»
        old = counter.get();                    // đọc «incCas,load»
        next = old + 1;                         // tính trên bản sao «incCas,compute»
    } while (!counter.compareAndSet(old, next)); // x86: lock cmpxchg «incCas,cmpx»
    // thất bại → vòng do…while đọc lại, thử lại «incCas,retry»
} «incCas»

void incAdd() { «xadd»
    counter.incrementAndGet();                  // x86: lock xadd, không bao giờ thất bại «xadd»
} «xadd»

// compareAndSet(expected, new) làm NGUYÊN TỬ: «def»
//   if (value == expected) { value = new; return true; } «def»
//   return false; «def»
`,
  },
  csharp: {
    file: 'Counter.cs',
    source: `// Counter.cs: System.Threading.Interlocked
int counter = 0;

void IncCas() «incCas»
{ «incCas»
    int old, next; «incCas»
    do «incCas»
    { «incCas»
        old = Volatile.Read(ref counter);       // đọc «incCas,load»
        next = old + 1;                         // tính trên bản sao «incCas,compute»
    } while (Interlocked.CompareExchange(ref counter, next, old) != old); // x86: lock cmpxchg «incCas,cmpx»
    // thất bại → vòng do…while đọc lại, thử lại «incCas,retry»
} «incCas»

void IncAdd() «xadd»
{ «xadd»
    Interlocked.Increment(ref counter);         // x86: lock xadd, không bao giờ thất bại «xadd»
} «xadd»

// CompareExchange(ref loc, value, comparand) làm NGUYÊN TỬ: «def»
//   var cur = loc; if (cur == comparand) loc = value; «def»
//   return cur;  // == comparand nghĩa là thành công «def»
`,
  },
  rust: {
    file: 'counter.rs',
    source: `// counter.rs: std::sync::atomic
static COUNTER: AtomicI32 = AtomicI32::new(0);

fn inc_cas() { «incCas»
    let mut old = COUNTER.load(Relaxed);        // đọc «incCas,load»
    loop { «incCas»
        let next = old + 1;                     // tính trên bản sao «incCas,compute»
        match COUNTER.compare_exchange_weak(old, next, AcqRel, Relaxed) { // x86: lock cmpxchg «incCas,cmpx»
            Ok(_) => return, «incCas»
            Err(cur) => old = cur,              // thất bại: old = giá trị hiện tại, thử lại «incCas,retry»
        } «incCas»
    } «incCas»
} «incCas»

fn inc_add() { «xadd»
    COUNTER.fetch_add(1, Relaxed);              // x86: lock xadd, không bao giờ thất bại «xadd»
} «xadd»

// compare_exchange(expected, new) làm NGUYÊN TỬ: «def»
//   if *v == expected { *v = new; Ok(expected) } «def»
//   else { Err(*v) } «def»
`,
  },
};

const STACK: CodeFile['variants'] = {
  go: {
    file: 'stack.go',
    source: `// stack.go: Treiber stack bằng atomic.Pointer (Go 1.19+)
type node struct { val int; next *node } «decl»
var top atomic.Pointer[node] «decl»

func pop() *node { «pop»
	for { «pop»
		old := top.Load() // (1) đọc đỉnh «pop,popRead»
		if old == nil { return nil } «pop»
		next := old.next // (2) đọc phần tử kế «pop,popNext»
		if top.CompareAndSwap(old, next) { // (3) so sánh con trỏ «pop,popCas»
			return old «pop,popRet»
		} «pop»
	} «pop»
} «pop»

func push(n *node) { «push»
	for { «push»
		old := top.Load() «push»
		n.next = old «push»
		if top.CompareAndSwap(old, n) { return } «push»
	} «push»
} «push»

// GC: node chỉ bị thu hồi khi không ai còn trỏ tới → không có con trỏ treo. «fix»
// ABA vẫn xảy ra nếu TÁI DÙNG node (sync.Pool, free-list). Sửa: luôn push node «fix»
// mới, hoặc ghép (index, version) vào 1 uint64 rồi CAS bằng atomic.Uint64. «fix»
`,
  },
  node: {
    file: 'stack.ts',
    source: `// stack.ts: giữa các worker_threads chỉ chia sẻ được số (SharedArrayBuffer),
// nên node là chỉ số trong mảng; -1 = rỗng
const sab = new SharedArrayBuffer(4 * (1 + N)); «decl»
const top = new Int32Array(sab, 0, 1), next = new Int32Array(sab, 4, N); «decl»

function pop(): number { «pop»
  for (;;) { «pop»
    const old = Atomics.load(top, 0);           // (1) đọc đỉnh «pop,popRead»
    if (old === -1) return -1; «pop»
    const nxt = Atomics.load(next, old);        // (2) đọc phần tử kế «pop,popNext»
    if (Atomics.compareExchange(top, 0, old, nxt) === old) // (3) so sánh chỉ số «pop,popCas»
      return old; «pop,popRet»
  } «pop»
} «pop»

function push(n: number) { «push»
  for (;;) { «push»
    const old = Atomics.load(top, 0); «push»
    Atomics.store(next, n, old); «push»
    if (Atomics.compareExchange(top, 0, old, n) === old) return; «push»
  } «push»
} «push»

// Chỉ số được tái dùng → ABA y như con trỏ trong C. Sửa: top = (tag << 16) | index, «fix»
// mỗi CAS thành công tăng tag; compareExchange so sánh cả 32 bit. «fix»
`,
  },
  java: {
    file: 'TreiberStack.java',
    source: `// TreiberStack.java: AtomicReference.compareAndSet (x86: lock cmpxchg)
static final class Node { final int val; Node next; Node(int v) { val = v; } } «decl»
final AtomicReference<Node> top = new AtomicReference<>(); «decl»

Node pop() { «pop»
    while (true) { «pop»
        Node old = top.get();                   // (1) đọc đỉnh «pop,popRead»
        if (old == null) return null; «pop»
        Node next = old.next;                   // (2) đọc phần tử kế «pop,popNext»
        if (top.compareAndSet(old, next))       // (3) so sánh THAM CHIẾU «pop,popCas»
            return old; «pop,popRet»
    } «pop»
} «pop»

void push(Node n) { «push»
    Node old; «push»
    do { old = top.get(); n.next = old; } «push»
    while (!top.compareAndSet(old, n)); «push»
} «push»

// GC chặn con trỏ treo, nhưng tái dùng node (pool) vẫn gây ABA. Sửa bằng stamp: «fix»
// AtomicStampedReference<Node> top; top.compareAndSet(old, next, stamp, stamp + 1) «fix»
`,
  },
  csharp: {
    file: 'TreiberStack.cs',
    source: `// TreiberStack.cs: Interlocked.CompareExchange (x86: lock cmpxchg)
class Node { public int Val; public Node? Next; } «decl»
Node? top; «decl»

Node? Pop() «pop»
{ «pop»
    while (true) «pop»
    { «pop»
        var old = Volatile.Read(ref top);       // (1) đọc đỉnh «pop,popRead»
        if (old == null) return null; «pop»
        var next = old.Next;                    // (2) đọc phần tử kế «pop,popNext»
        if (Interlocked.CompareExchange(ref top, next, old) == old) // (3) so sánh tham chiếu «pop,popCas»
            return old; «pop,popRet»
    } «pop»
} «pop»

void Push(Node n) «push»
{ «push»
    Node? old; «push»
    do { old = Volatile.Read(ref top); n.Next = old; } «push»
    while (Interlocked.CompareExchange(ref top, n, old) != old); «push»
} «push»

// GC chặn con trỏ treo; ABA chỉ còn khi tái dùng node (pool). Sửa: mỗi lần đổi top «fix»
// tạo object (node, version) MỚI rồi CAS tham chiếu tới object đó. «fix»
`,
  },
  rust: {
    file: 'stack.rs',
    source: `// stack.rs: AtomicPtr + compare_exchange_weak (x86: lock cmpxchg); cần unsafe
struct Node { val: i32, next: *mut Node } «decl»
static TOP: AtomicPtr<Node> = AtomicPtr::new(ptr::null_mut()); «decl»

fn pop() -> *mut Node { «pop»
    loop { «pop»
        let old = TOP.load(Acquire);            // (1) đọc đỉnh «pop,popRead»
        if old.is_null() { return old; } «pop»
        let next = unsafe { (*old).next };      // (2) đọc phần tử kế «pop,popNext»
        if TOP.compare_exchange_weak(old, next, AcqRel, Acquire).is_ok() { // (3) so sánh con trỏ «pop,popCas»
            return old; «pop,popRet»
        } «pop»
    } «pop»
} «pop»

fn push(n: *mut Node) { «push»
    loop { «push»
        let old = TOP.load(Relaxed); «push»
        unsafe { (*n).next = old; } «push»
        if TOP.compare_exchange_weak(old, n, Release, Relaxed).is_ok() { return; } «push»
    } «push»
} «push»

// Không có GC → ABA và use-after-free y như C. Sửa: crossbeam-epoch (chỉ free khi «fix»
// không thread nào còn đọc), hoặc ghép tag vào các bit cao không dùng của con trỏ. «fix»
`,
  },
};

const ORDER_SQL = `-- ❌ Đọc rồi ghi: lost update / bán quá số lượng
SELECT stock FROM products WHERE id = 1;          -- app thấy 1
-- app: if (stock > 0) { newStock = stock - 1 }
UPDATE products SET stock = 0 WHERE id = 1;       -- ghi giá trị app tự tính
INSERT INTO orders(product_id) VALUES (1);

-- ✅ Optimistic locking: cột version đóng vai "expected" của CAS
SELECT stock, version FROM products WHERE id = 1; -- 1, v7
UPDATE products
   SET stock = stock - 1, version = version + 1
 WHERE id = 1 AND version = 7;                    -- 0 dòng → có người sửa trước
INSERT INTO orders(product_id) VALUES (1);

-- Cách khác: UPDATE ... SET stock = stock - 1 WHERE id = 1 AND stock > 0;
--            SELECT ... FOR UPDATE   (khóa bi quan, giống mutex)
`;

/* ---------------- Mô phỏng ---------------- */

type R = ReturnType<typeof recorder<S>>;

function T(s: S, id: string) {
  return s.th.find((t) => t.id === id)!;
}
function setReg(th: Th, k: string, v: string) {
  const i = th.regs.findIndex((x) => x[0] === k);
  if (i >= 0) th.regs[i][1] = v;
  else th.regs.push([k, v]);
  if (!th.hl.includes(i >= 0 ? i : th.regs.length - 1)) th.hl.push(i >= 0 ? i : th.regs.length - 1);
}
function focus(s: S, id: string | null) {
  s.cur = id;
  for (const t of s.th) {
    t.hl = [];
    if (t.st === 'run') t.st = 'idle';
  }
  if (id) {
    const t = T(s, id);
    if (t.st === 'idle') t.st = 'run';
  }
}

/* ---------- Bộ đếm với CAS ---------- */
function scnCounter(r: R) {
  const s = r.state;
  const ids = ['T1', 'T2', 'T3'];
  const tones: Tone[] = ['app', 'net', 'dns'];
  s.th = ids.map((id, i) => ({
    id,
    title: `Lõi ${i} · ${id}`,
    sub: 'inc_cas()',
    tone: tones[i],
    st: 'idle',
    regs: [
      ['old (expected)', '—'],
      ['new', '—'],
      ['CAS', '—'],
      ['số lần thử', '0'],
    ],
    hl: [],
  }));
  const tries: Record<string, number> = { T1: 0, T2: 0, T3: 0 };
  const old: Record<string, number> = { T1: 0, T2: 0, T3: 0 };

  r.step({
    title: 'Ba lõi CPU cùng tăng một biến đếm',
    note: (
      <>
        <p>
          Ba thread chạy <b>thật sự song song</b> trên ba lõi, mỗi thread muốn tăng <code>counter</code> lên 1. Ở bài{' '}
          <a href="#/lesson/threads-sync">Thread &amp; mutex</a>, <code>counter++</code> thường (LOAD, ADD, STORE) làm mất cập nhật, và cách sửa là
          mutex: thread đến sau phải <b>ngủ</b> chờ.
        </p>
        <p>
          Bài này dùng cách khác, không khoá: mỗi thread tính giá trị mới trên bản sao, rồi dùng lệnh <b>CAS</b> để ghi vào, <i>chỉ khi</i> không ai
          đổi giá trị trong lúc đó.
        </p>
      </>
    ),
    code: 'counter:@incCas',
    log: log.os('3 thread trên 3 lõi: inc_cas()'),
  });

  r.step({
    title: 'CAS: so sánh và hoán đổi trong một lệnh nguyên tử',
    note: (
      <>
        <p>
          <code>CAS(addr, expected, new)</code>: nếu ô nhớ đang bằng <code>expected</code> thì ghi <code>new</code> và báo thành công; nếu không
          thì <b>không ghi gì</b>, báo thất bại và trả về giá trị hiện tại. Cả phép so sánh lẫn phép ghi xảy ra như <b>một bước không thể chen
          vào</b>.
        </p>
        <p className="muted">
          x86 có lệnh <code>lock cmpxchg</code>; ARM dùng cặp LL/SC (<code>ldaxr</code>/<code>stlxr</code>) hoặc lệnh <code>cas</code> (ARMv8.1). Code
          của bạn gọi nó qua <code>atomic.Int64.CompareAndSwap</code> (Go), <code>Atomics.compareExchange</code> (Node),{' '}
          <code>AtomicInteger.compareAndSet</code> (Java), <code>Interlocked.CompareExchange</code> (C#), <code>compare_exchange</code> (Rust).
        </p>
      </>
    ),
    code: 'counter:@def',
  });

  r.step({
    title: 'Vì sao CPU làm được việc đó nguyên tử?',
    note: (
      <p>
        Mỗi lõi có cache riêng. Giao thức <b>cache coherence</b> (MESI) bảo đảm tại mỗi thời điểm chỉ <b>một lõi</b> được giữ dòng cache (64 byte)
        chứa <code>counter</code> ở trạng thái "độc quyền, được ghi". Lệnh CAS giành quyền độc quyền đó, so sánh, ghi, rồi mới nhả. Lõi khác muốn
        CAS phải chờ dòng cache được chuyển sang: các CAS trên cùng một địa chỉ bị <b>xếp hàng ở mức phần cứng</b>, mất cỡ vài chục tới hơn trăm
        chu kỳ mỗi lần chuyển.
      </p>
    ),
    code: 'counter:@cmpx',
  });

  r.step(
    {
      title: 'Cả ba cùng đọc: old = 0',
      note: (
        <p>
          Ba lõi cùng lúc đọc <code>counter</code> vào biến <code>old</code> của mình. Ai cũng thấy <b>0</b>. Đọc không cần độc quyền nên ba lõi
          cùng giữ bản sao dòng cache ở trạng thái "chia sẻ".
        </p>
      ),
      code: 'counter:@load',
      log: log.app('T1, T2, T3: old = 0'),
    },
    (st) => {
      focus(st, null);
      for (const id of ids) {
        const th = T(st, id);
        th.st = 'run';
        setReg(th, 'old (expected)', '0');
      }
      st.flow = { from: 'all', dir: 'read', label: 'đọc 0' };
    },
  );

  r.step(
    {
      title: 'Mỗi thread tính new = old + 1 = 1',
      note: (
        <p>
          Phép cộng làm trên <b>biến cục bộ</b>, không đụng tới bộ nhớ dùng chung. Đây là phần "lạc quan" (optimistic): cứ làm như không ai tranh
          chấp, rồi kiểm tra ở bước cuối.
        </p>
      ),
      code: 'counter:@compute',
      log: log.app('new = 1 (cả ba)'),
    },
    (st) => {
      st.flow = null;
      for (const id of ids) {
        const th = T(st, id);
        th.hl = [];
        setReg(th, 'new', '1');
      }
    },
  );

  const cas = (id: string, title: string) => {
    tries[id] += 1;
    const exp = old[id];
    const ok = s.counter === exp;
    const before = s.counter;
    r.step(
      {
        title,
        note: ok ? (
          <p>
            Lõi của {id} giành được dòng cache. <code>counter</code> đang bằng <b>{exp}</b> đúng như {id} mong đợi, nên CAS ghi <b>{exp + 1}</b> và
            trả về <b>true</b>. {id} xong việc sau {tries[id]} lần thử.
          </p>
        ) : (
          <>
            <p>
              {id} gọi <code>CAS(&amp;counter, {exp}, {exp + 1})</code>, nhưng <code>counter</code> giờ là <b>{before}</b> (thread khác vừa ghi).
              CAS <b>không ghi gì</b>, trả về false và cập nhật <code>old = {before}</code>.
            </p>
            <p>
              Không có gì bị hỏng: {id} chỉ phí công tính một lần. Vòng lặp CAS đưa nó về tính lại <code>new = {before + 1}</code>.
            </p>
          </>
        ),
        code: 'counter:@cmpx,@retry',
        log: ok ? log.ok(`${id}: CAS(${exp}→${exp + 1}) ✓`) : log.warn(`${id}: CAS(${exp}→${exp + 1}) ✗ thấy ${before}`),
      },
      (st) => {
        focus(st, id);
        const th = T(st, id);
        st.owner = id;
        st.attempts.push({ t: id, ok });
        setReg(th, 'số lần thử', String(tries[id]));
        if (ok) {
          st.counter = exp + 1;
          th.st = 'ok';
          setReg(th, 'CAS', `✓ ghi ${exp + 1}`);
        } else {
          old[id] = before;
          th.st = 'fail';
          setReg(th, 'CAS', `✗ thấy ${before}`);
          setReg(th, 'old (expected)', String(before));
        }
        st.flow = { from: id, dir: 'cas', ok, label: ok ? `CAS ${exp}→${exp + 1} ✓` : `CAS ${exp}→${exp + 1} ✗` };
      },
    );
  };
  const recompute = (id: string, title: string) => {
    r.step(
      {
        title,
        note: (
          <p>
            {id} lặp lại vòng: <code>new = old + 1 = {old[id] + 1}</code>. Vẫn chỉ là việc trên thanh ghi, rất rẻ.
          </p>
        ),
        code: 'counter:@compute',
        log: log.app(`${id}: new = ${old[id] + 1}`),
      },
      (st) => {
        focus(st, id);
        const th = T(st, id);
        th.st = 'run';
        setReg(th, 'new', String(old[id] + 1));
        setReg(th, 'CAS', '—');
        st.flow = null;
      },
    );
  };

  old.T1 = 0;
  old.T2 = 0;
  old.T3 = 0;
  cas('T1', 'T1: CAS(0 → 1) thành công');
  cas('T2', 'T2: CAS(0 → 1) thất bại, counter đã là 1');
  cas('T3', 'T3: CAS(0 → 1) cũng thất bại');
  recompute('T2', 'T2 thử lại: new = 2');
  cas('T2', 'T2: CAS(1 → 2) thành công');
  recompute('T3', 'T3 thử lại: new = 2');
  cas('T3', 'T3: CAS(1 → 2) lại thất bại');
  recompute('T3', 'T3 thử lần ba: new = 3');
  cas('T3', 'T3: CAS(2 → 3) thành công');

  r.step(
    {
      title: 'Kết quả: counter = 3, đúng, nhưng tốn 6 lần CAS',
      note: (
        <>
          <p>
            Không mất cập nhật nào. Không thread nào phải <b>ngủ</b>, không có context switch, và không thể có deadlock vì không ai giữ khoá. Tính
            chất này gọi là <b>lock-free</b>: tại mọi thời điểm, ít nhất một thread chắc chắn tiến lên (CAS thất bại của bạn nghĩa là CAS của người
            khác đã thành công).
          </p>
          <p>
            Cái giá: 3 lần tăng tốn <b>6 lần CAS</b>. Với N thread tranh cùng một ô nhớ, tệ nhất là N + (N−1) + … + 1 lần thử, và dòng cache bị
            chuyền qua lại giữa các lõi liên tục (cache line ping-pong). Một thread kém may có thể thua mãi (lock-free không hứa công bằng).
          </p>
        </>
      ),
      log: log.ok('counter = 3 sau 6 CAS (3 thất bại)'),
    },
    (st) => {
      focus(st, null);
      st.flow = null;
      st.owner = null;
    },
  );

  r.step({
    title: 'So với mutex',
    note: (
      <>
        <table>
          <thead>
            <tr>
              <th></th>
              <th>Mutex</th>
              <th>CAS loop</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Khi tranh chấp</td>
              <td>Thread đến sau ngủ (futex), tốn context switch µs</td>
              <td>Thread thử lại ngay, tốn CPU nhưng không ngủ</td>
            </tr>
            <tr>
              <td>Thread giữ khoá bị preempt</td>
              <td>Mọi thread khác chờ theo</td>
              <td>Không ai bị chặn</td>
            </tr>
            <tr>
              <td>Bảo vệ được</td>
              <td>Đoạn code nhiều bước bất kỳ</td>
              <td>Một ô nhớ (8 hoặc 16 byte)</td>
            </tr>
            <tr>
              <td>Độ khó</td>
              <td>Dễ</td>
              <td>Rất khó khi cấu trúc dữ liệu phức tạp (xem ABA)</td>
            </tr>
          </tbody>
        </table>
        <p className="muted">
          Thực tế mutex của Linux (futex) cũng dùng CAS bên trong: khi không tranh chấp, lock chỉ là một CAS ở user space, không vào kernel.
        </p>
      </>
    ),
    code: 'counter:@incCas',
  });

  r.step({
    title: 'Chỉ cần cộng? Dùng fetch_add',
    note: (
      <p>
        Với phép cộng đơn thuần, fetch-and-add (<code>Add</code>, <code>Atomics.add</code>, <code>incrementAndGet</code>,{' '}
        <code>Interlocked.Increment</code>, <code>fetch_add</code>) thành <code>lock xadd</code> trên x86: <b>một</b> lệnh nguyên tử, không bao giờ
        thất bại, không vòng lặp. Vòng CAS chỉ cần
        khi giá trị mới phụ thuộc logic phức tạp (cập nhật max, đổi con trỏ sang một object mới, trạng thái máy). Đếm cực nhiều từ nhiều lõi?{' '}
        <code>LongAdder</code> chia thành nhiều ô riêng cho từng lõi rồi cộng lại khi đọc.
      </p>
    ),
    code: 'counter:@xadd',
  });

  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          CAS = "ghi nếu chưa ai đổi". Mẫu dùng: đọc → tính trên bản sao → CAS → thất bại thì đọc lại và thử lại. Không ngủ, không deadlock, nhưng
          lãng phí khi tranh chấp cao.
        </p>
        <p>
          Đổi Inputs sang <b>ABA</b> để thấy chỗ CAS bị lừa, hoặc <b>Optimistic locking</b> để thấy đúng ý tưởng này trong database.
        </p>
      </>
    ),
    log: log.ok('CAS: optimistic, lock-free'),
  });
}

/* ---------- ABA với stack lock-free ---------- */
function scnAba(r: R, tagged: boolean) {
  const s = r.state;
  s.tagged = tagged;
  s.top = 'A';
  s.tag = 0;
  s.nodes = [
    { id: 'A', next: 'B', st: 'in' },
    { id: 'B', next: 'C', st: 'in' },
    { id: 'C', next: null, st: 'in' },
  ];
  s.hist = [['bắt đầu', 'A', tagged ? '0' : '']];
  s.th = [
    {
      id: 'T1',
      title: 'Thread T1',
      sub: 'pop()',
      tone: 'app',
      st: 'idle',
      regs: tagged
        ? [
            ['old', '—'],
            ['tag đọc được', '—'],
            ['next', '—'],
          ]
        : [
            ['old', '—'],
            ['next', '—'],
          ],
      hl: [],
    },
    { id: 'T2', title: 'Thread T2', sub: 'pop, pop, free, push', tone: 'net', st: 'idle', regs: [['đang làm', '—']], hl: [] },
  ];
  const N = (id: string) => s.nodes.find((n) => n.id === id)!;
  const hist = (when: string) => s.hist.push([when, s.top ?? 'NULL', tagged ? String(s.tag) : '']);

  r.step({
    title: tagged ? 'Stack lock-free, bản có tag (version)' : 'Stack lock-free (Treiber stack)',
    note: (
      <>
        <p>
          Một stack liên kết A → B → C, con trỏ <code>top</code> trỏ vào A. Không có mutex: <code>pop</code> và <code>push</code> chỉ dùng CAS trên{' '}
          <code>top</code>. Đây là cấu trúc lock-free kinh điển (Treiber, 1986), nền của nhiều free-list và memory pool.
        </p>
        {tagged ? (
          <p>
            Bản này ghép <code>top</code> với một <b>tag</b> (bộ đếm phiên bản) thành một cặp 16 byte. Mỗi lần CAS thành công, tag tăng 1. CAS so
            sánh <b>cả hai</b>.
          </p>
        ) : (
          <p>Hãy xem một kịch bản xen kẽ làm CAS "thành công" mà kết quả lại sai.</p>
        )}
      </>
    ),
    code: 'stack:@decl',
    log: log.os('top → A → B → C'),
  });

  r.step({
    title: 'pop(): đọc top, đọc next, CAS(top, old, next)',
    note: (
      <p>
        <code>pop</code> đọc <code>old = top</code>, đọc <code>next = old-&gt;next</code>, rồi <code>CAS(&amp;top, old, next)</code>: "nếu top vẫn là
        old thì đặt top = next". Ý đồ: nếu top vẫn y nguyên, coi như không ai đụng vào stack trong lúc mình chuẩn bị.
      </p>
    ),
    code: 'stack:@pop',
  });

  r.step({
    title: 'push(): cùng một mẫu, CAS(top, old, n)',
    note: (
      <p>
        <code>push</code> làm ngược lại: trỏ <code>n-&gt;next</code> vào đỉnh hiện tại, rồi CAS đặt <code>top = n</code> nếu top chưa đổi. Thất bại
        thì đọc lại top và thử lại. Không ai chờ ai: một thread bị dừng giữa chừng không chặn được thread khác.
      </p>
    ),
    code: 'stack:@push',
  });

  r.step(
    {
      title: `T1: old = top = A${tagged ? ' (tag 0)' : ''}`,
      note: <p>T1 bắt đầu pop: đọc đỉnh stack là A{tagged ? ', kèm tag = 0' : ''}.</p>,
      code: 'stack:@popRead',
      log: log.app(`T1: old = A${tagged ? ', tag 0' : ''}`),
    },
    (st) => {
      focus(st, 'T1');
      setReg(T(st, 'T1'), 'old', 'A');
      if (tagged) setReg(T(st, 'T1'), 'tag đọc được', '0');
      st.flow = { from: 'T1', dir: 'read', label: 'đọc top' };
    },
  );

  r.step(
    {
      title: 'T1: next = A->next = B',
      note: <p>T1 đọc A-&gt;next = B. Nó định đặt top = B. Chỉ còn bước CAS.</p>,
      code: 'stack:@popNext',
      log: log.app('T1: next = B'),
    },
    (st) => {
      T(st, 'T1').hl = [];
      setReg(T(st, 'T1'), 'next', 'B');
      st.flow = null;
    },
  );

  r.step(
    {
      title: 'T1 bị preempt ngay trước CAS',
      note: (
        <p>
          Hết time slice (hoặc một ngắt, một page fault). T1 bị gỡ khỏi CPU <b>giữa</b> bước (2) và (3), trong tay là hai con trỏ A và B. Với lock-free
          code, điều này không gây chặn ai, nhưng thế giới có thể thay đổi rất nhiều trước khi T1 chạy lại.
        </p>
      ),
      code: 'stack:@popNext,@popCas',
      log: log.os('T1 bị preempt'),
    },
    (st) => {
      focus(st, null);
      T(st, 'T1').st = 'pre';
    },
  );

  r.step(
    {
      title: 'T2: pop() lấy A',
      note: <p>T2 pop bình thường: CAS(top, A, B) thành công. A ra khỏi stack, top = B.</p>,
      code: 'stack:@popCas,@popRet',
      log: log.app('T2: pop → A, top = B'),
    },
    (st) => {
      focus(st, 'T2');
      setReg(T(st, 'T2'), 'đang làm', 'pop() → A');
      N('A').st = 'out';
      st.top = 'B';
      st.tag += 1;
      hist('T2 pop A');
      st.flow = { from: 'T2', dir: 'cas', ok: true, label: 'CAS ✓' };
    },
  );

  r.step(
    {
      title: 'T2: pop() lấy B',
      note: <p>T2 pop thêm lần nữa: top = C. Stack giờ chỉ còn C.</p>,
      code: 'stack:@popCas,@popRet',
      log: log.app('T2: pop → B, top = C'),
    },
    (st) => {
      T(st, 'T2').hl = [];
      setReg(T(st, 'T2'), 'đang làm', 'pop() → B');
      N('B').st = 'out';
      st.top = 'C';
      st.tag += 1;
      hist('T2 pop B');
    },
  );

  r.step(
    {
      title: 'T2: trả B về (free / pool), B được dùng cho việc khác',
      note: (
        <>
          <p>
            T2 xử lý xong B và <code>free(B)</code>. Vùng nhớ đó trả về allocator và có thể được cấp ngay cho một object khác. Mọi con trỏ cũ trỏ vào
            B giờ là <b>con trỏ treo</b> (dangling). T1 đang cầm đúng một con trỏ như vậy trong biến <code>next</code>.
          </p>
          <p className="muted">
            Đó là chuyện của C và Rust <code>unsafe</code>. Go/Java/C# có GC nên không có con trỏ treo, nhưng nếu B được trả về pool (hay một chỉ số
            mảng được tái dùng, như bản Node) thì B cũng đã thuộc về việc khác: kết quả sai y hệt.
          </p>
        </>
      ),
      log: log.warn('free(B) / trả pool: B không còn hợp lệ'),
    },
    (st) => {
      setReg(T(st, 'T2'), 'đang làm', 'free(B)');
      N('B').st = 'freed';
      N('B').next = null;
      st.alloc.push('B: đã free, cấp lại cho object khác');
      st.flow = null;
    },
  );

  r.step(
    {
      title: `T2: push(A) trở lại, top = A${tagged ? ' (tag 3)' : ''}`,
      note: (
        <>
          <p>
            T2 đưa node A trở lại stack (dùng lại node cũ, hoặc allocator tình cờ trả về đúng địa chỉ của A, chuyện rất hay xảy ra với memory pool
            và free-list). A-&gt;next = C, top = A.
          </p>
          <p>
            Nhìn từ bên ngoài, top đã đi <b>A → B → C → A</b>. Giá trị của <code>top</code> lại giống hệt lúc T1 đọc.
            {tagged && (
              <>
                {' '}
                Nhưng tag đã tăng từ 0 lên <b>3</b>.
              </>
            )}
          </p>
        </>
      ),
      code: 'stack:@push',
      log: log.app(`T2: push(A), top = A${tagged ? ', tag 3' : ''}`),
    },
    (st) => {
      setReg(T(st, 'T2'), 'đang làm', 'push(A)');
      N('A').st = 'in';
      N('A').next = 'C';
      st.top = 'A';
      st.tag += 1;
      hist('T2 push A');
      st.flow = { from: 'T2', dir: 'cas', ok: true, label: 'CAS ✓' };
    },
  );

  if (!tagged) {
    r.step(
      {
        title: 'T1 chạy lại: CAS(top, A, B) THÀNH CÔNG',
        note: (
          <>
            <p>
              T1 tiếp tục đúng chỗ dừng: <code>CAS(&amp;top, A, B)</code>. Top đang là A, đúng như mong đợi, nên CAS thành công và đặt{' '}
              <b>top = B</b>.
            </p>
            <p>
              Đây là <b>vấn đề ABA</b>: CAS chỉ so sánh <b>giá trị</b> (một địa chỉ), không biết giá trị đó đã đổi sang B, sang C rồi quay về A. "Giống
              hệt" không có nghĩa là "chưa ai đụng vào".
            </p>
          </>
        ),
        code: 'stack:@popCas',
        log: log.warn('T1: CAS(top, A, B) ✓ (sai!)'),
      },
      (st) => {
        focus(st, 'T1');
        T(st, 'T1').st = 'ok';
        setReg(T(st, 'T1'), 'old', 'A ✓ khớp');
        st.top = 'B';
        st.topBad = true;
        N('A').st = 'out';
        N('C').st = 'lost';
        hist('T1 CAS A→B');
        st.flow = { from: 'T1', dir: 'cas', ok: true, label: 'CAS A→B ✓ ?!' };
      },
    );

    r.step(
      {
        title: 'Stack hỏng: top trỏ vào vùng nhớ đã free, C bị mất',
        note: (
          <p>
            <code>top</code> giờ trỏ vào B, một vùng nhớ đã được trả lại và có thể đang là dữ liệu của object khác. Node C, phần tử hợp lệ duy nhất
            còn lại, <b>không còn ai trỏ tới</b>: bị rò rỉ và mất khỏi stack. T1 nhận A và tưởng mọi thứ ổn.
          </p>
        ),
        log: log.warn('top → B (đã free), C mất'),
      },
      (st) => {
        focus(st, null);
        st.flow = null;
      },
    );

    r.step(
      {
        title: 'Lần pop tiếp theo đọc rác',
        note: (
          <p>
            Thread kế tiếp gọi <code>pop</code> sẽ đọc <code>B-&gt;next</code> từ vùng nhớ đã bị dùng cho việc khác: một con trỏ rác. Kết quả có thể là
            segfault ngay, hoặc tệ hơn là chạy tiếp với dữ liệu sai và hỏng ở một chỗ không liên quan vài phút sau. Lỗi kiểu này gần như không thể
            tái hiện khi debug vì phụ thuộc chính xác vào thời điểm preempt.
          </p>
        ),
        code: 'stack:@popNext',
        log: log.warn('pop(): next = B->next → rác'),
      },
      (st) => {
        st.alloc.push('pop() sau đó: đọc B->next = rác');
      },
    );

    r.step({
      title: 'Cách sửa ABA',
      note: (
        <ul>
          <li>
            <b>Tag/version</b>: ghép con trỏ với bộ đếm, CAS cả hai (cmpxchg16b). Chọn kịch bản <b>ABA có tag</b> để xem.
          </li>
          <li>
            <b>Không tái sử dụng bộ nhớ khi còn người có thể đang đọc</b>: hazard pointers, epoch-based reclamation, RCU trong kernel Linux.
          </li>
          <li>
            <b>Ngôn ngữ có GC</b> (Java, Go): node A không thể bị free và tái cấp phát khi T1 còn giữ tham chiếu, nên ABA kiểu con trỏ hiếm hơn
            nhiều. Nhưng ABA về <i>giá trị</i> vẫn có (số dư 100 → 50 → 100); Java có <code>AtomicStampedReference</code> cho trường hợp đó.
          </li>
        </ul>
      ),
      code: 'stack:@fix',
    });
  } else {
    r.step(
      {
        title: 'T1 chạy lại: CAS({A, 0}, …) THẤT BẠI vì tag = 3',
        note: (
          <>
            <p>
              T1 gọi CAS với expected = <b>(A, tag 0)</b>. Top đang là <b>(A, tag 3)</b>: con trỏ giống nhưng tag khác, nên CAS <b>thất bại</b>. Đúng
              như mong muốn: có người đã đụng vào stack, các giá trị T1 đang cầm (đặc biệt <code>next = B</code>) không còn đáng tin.
            </p>
          </>
        ),
        code: 'stack:@popCas',
        log: log.ok('T1: CAS((A,0) → (B,1)) ✗ tag khác'),
      },
      (st) => {
        focus(st, 'T1');
        T(st, 'T1').st = 'fail';
        setReg(T(st, 'T1'), 'tag đọc được', '0 ≠ 3 ✗');
        st.flow = { from: 'T1', dir: 'cas', ok: false, label: 'CAS (A,0) ✗' };
      },
    );

    r.step(
      {
        title: 'T1 thử lại: old = (A, tag 3), next = C',
        note: (
          <p>
            Vòng lặp đưa T1 về đầu: đọc lại top = (A, 3), next = A-&gt;next = <b>C</b> (giá trị mới, đúng). Không còn dùng con trỏ
            B đã bị free.
          </p>
        ),
        code: 'stack:@popRead,@popNext',
        log: log.app('T1: old = A (tag 3), next = C'),
      },
      (st) => {
        T(st, 'T1').st = 'run';
        T(st, 'T1').hl = [];
        setReg(T(st, 'T1'), 'old', 'A');
        setReg(T(st, 'T1'), 'tag đọc được', '3');
        setReg(T(st, 'T1'), 'next', 'C');
        st.flow = { from: 'T1', dir: 'read', label: 'đọc lại top' };
      },
    );

    r.step(
      {
        title: 'T1: CAS((A,3) → (C,4)) thành công',
        note: <p>Lần này không ai chen ngang. Top = C, tag = 4. T1 nhận A. Stack đúng: chỉ còn C.</p>,
        code: 'stack:@popCas,@popRet',
        log: log.ok('T1: CAS ✓, top = C (tag 4)'),
      },
      (st) => {
        T(st, 'T1').st = 'ok';
        st.top = 'C';
        st.tag += 1;
        N('A').st = 'out';
        hist('T1 CAS A→C');
        st.flow = { from: 'T1', dir: 'cas', ok: true, label: 'CAS (A,3) ✓' };
      },
    );

    r.step(
      {
        title: 'Vì sao tag hoạt động, và giới hạn của nó',
        note: (
          <>
            <p>
              Tag tăng sau <b>mọi</b> thay đổi, nên "A ở thời điểm 0" và "A ở thời điểm 3" là hai giá trị khác nhau với CAS. Cần CPU hỗ trợ CAS 16
              byte (x86-64 có <code>cmpxchg16b</code>), hoặc nhét tag vào các bit cao không dùng của con trỏ 64 bit.
            </p>
            <p className="muted">
              Tag 64 bit gần như không bao giờ quay vòng. Tag giải quyết ABA cho CAS, nhưng không giải quyết việc T1 <i>đọc</i>{' '}
              <code>old-&gt;next</code> từ một node đã bị free trước khi CAS; cài đặt thật cần thêm cơ chế thu hồi bộ nhớ an toàn (hazard pointer,
              epoch).
            </p>
          </>
        ),
        code: 'stack:@fix',
      },
      (st) => {
        focus(st, null);
        st.flow = null;
      },
    );
  }

  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          CAS trả lời câu hỏi "giá trị có còn bằng X không?", không trả lời "có ai đã sửa nó không?". Khi giá trị có thể đi A → B → A, cần thêm một
          bộ đếm phiên bản. Ý tưởng "so sánh version thay vì so sánh nội dung" chính là optimistic locking trong database.
        </p>
        <p>
          Thử Inputs: {tagged ? <b>ABA (không tag)</b> : <b>ABA có tag</b>}, hoặc <b>Optimistic locking (version)</b>.
        </p>
      </>
    ),
    log: log.ok(tagged ? 'tag: ABA bị phát hiện' : 'ABA: CAS bị lừa'),
  });
}

/* ---------- Database: lost update và optimistic locking ---------- */
function scnDb(r: R, versioned: boolean) {
  const s = r.state;
  s.stock = 1;
  s.version = 7;
  const mkRegs = (): [string, string][] =>
    versioned
      ? [
          ['stock đã đọc', '—'],
          ['version đã đọc', '—'],
          ['stock > 0 ?', '—'],
          ['UPDATE', '—'],
        ]
      : [
          ['stock đã đọc', '—'],
          ['stock > 0 ?', '—'],
          ['UPDATE', '—'],
        ];
  s.th = [
    { id: 'A', title: 'Request A', sub: 'POST /orders · máy 1', tone: 'app', st: 'idle', regs: mkRegs(), hl: [] },
    { id: 'B', title: 'Request B', sub: 'POST /orders · máy 2', tone: 'net', st: 'idle', regs: mkRegs(), hl: [] },
  ];
  const sql = (who: string, text: string, res: string, extra?: { bad?: boolean; good?: boolean }) => s.sql.push({ who, text, res, ...extra });

  r.step({
    title: versioned ? 'Optimistic locking: cột version làm "expected"' : 'Hai request cùng mua món hàng cuối cùng',
    note: (
      <>
        <p>
          Bảng <code>products</code> còn <b>1</b> sản phẩm. Hai request mua hàng tới gần như cùng lúc, xử lý trên hai instance khác nhau của
          service. Mutex trong bộ nhớ vô dụng ở đây: hai instance là hai tiến trình trên hai máy. Chỗ chung duy nhất là database.
        </p>
        <p>
          {versioned ? (
            <>
              Bảng có thêm cột <code>version</code>. Mỗi lần sửa dòng, version tăng 1, và lệnh UPDATE chỉ có hiệu lực nếu version vẫn là giá trị đã
              đọc. Đây chính là CAS, làm ở mức dòng dữ liệu.
            </>
          ) : (
            <>Code dùng kiểu phổ biến nhất: đọc số lượng, kiểm tra trong app, rồi ghi số lượng mới.</>
          )}
        </p>
      </>
    ),
    code: versioned ? 'order.sql:7-12' : 'order.sql:1-5',
    log: log.app('stock = 1, 2 request mua'),
  });

  r.step({
    title: 'Code của endpoint đặt hàng',
    note: (
      <>
        <pre>
          <code>{versioned
            ? `BEGIN;
SELECT stock, version ...      -- đọc
if (stock <= 0) return 409;
UPDATE ... WHERE version = ?;  -- 0 dòng → ROLLBACK, thử lại
INSERT INTO orders ...;
COMMIT;`
            : `BEGIN;
SELECT stock ...               -- đọc
if (stock <= 0) return 409;    -- kiểm tra trong app
UPDATE ... SET stock = ?;      -- ghi giá trị app tính
INSERT INTO orders ...;
COMMIT;`}</code>
        </pre>
        <p>Mỗi request chạy trong một giao dịch riêng, ở mức cô lập mặc định READ COMMITTED.</p>
      </>
    ),
    code: versioned ? 'order.sql:8-12' : 'order.sql:2-5',
  });

  r.step(
    {
      title: 'A và B cùng BEGIN',
      note: (
        <p>
          Hai kết nối, hai giao dịch. Giao dịch bảo đảm mỗi request thấy dữ liệu đã commit và ghi "tất cả hoặc không gì cả", nhưng ở READ COMMITTED
          nó <b>không</b> bảo đảm dữ liệu bạn vừa đọc vẫn đúng khi bạn ghi.
        </p>
      ),
      log: log.app('A: BEGIN · B: BEGIN'),
    },
    (st) => {
      sql('A', 'BEGIN', 'ok');
      sql('B', 'BEGIN', 'ok');
    },
  );

  r.step(
    {
      title: 'A: SELECT',
      note: (
        <p>
          A đọc dòng sản phẩm: stock = 1{versioned ? ', version = 7' : ''}. Giao dịch ở mức mặc định READ COMMITTED: SELECT thường{' '}
          <b>không khoá</b> gì cả.
        </p>
      ),
      code: versioned ? 'order.sql:8' : 'order.sql:2',
      log: log.app(`A: stock = 1${versioned ? ', v7' : ''}`),
    },
    (st) => {
      focus(st, 'A');
      setReg(T(st, 'A'), 'stock đã đọc', '1');
      if (versioned) setReg(T(st, 'A'), 'version đã đọc', '7');
      sql('A', versioned ? 'SELECT stock, version FROM products WHERE id=1' : 'SELECT stock FROM products WHERE id=1', versioned ? '1, v7' : '1');
      st.flow = { from: 'A', dir: 'read', label: 'SELECT' };
    },
  );

  r.step(
    {
      title: 'B: SELECT, cũng thấy stock = 1',
      note: <p>B đọc đúng lúc đó, trước khi A kịp ghi gì. B cũng thấy stock = 1{versioned ? ', version = 7' : ''}. Giống hệt hai thread cùng LOAD.</p>,
      code: versioned ? 'order.sql:8' : 'order.sql:2',
      log: log.app(`B: stock = 1${versioned ? ', v7' : ''}`),
    },
    (st) => {
      focus(st, 'B');
      setReg(T(st, 'B'), 'stock đã đọc', '1');
      if (versioned) setReg(T(st, 'B'), 'version đã đọc', '7');
      sql('B', versioned ? 'SELECT stock, version FROM products WHERE id=1' : 'SELECT stock FROM products WHERE id=1', versioned ? '1, v7' : '1');
      st.flow = { from: 'B', dir: 'read', label: 'SELECT' };
    },
  );

  r.step(
    {
      title: 'Cả hai kiểm tra stock > 0 trong app: đều qua',
      note: (
        <p>
          Kiểm tra nằm trong code ứng dụng, dựa trên giá trị đã đọc. Cả hai đều thấy 1 &gt; 0. Từ đây, kiểm tra đó có thể đã <b>lỗi thời</b>: không
          có gì bảo đảm dòng dữ liệu còn như lúc đọc.
        </p>
      ),
      code: 'order.sql:3',
      log: log.app('A, B: stock > 0 ✓'),
    },
    (st) => {
      focus(st, null);
      st.flow = null;
      setReg(T(st, 'A'), 'stock > 0 ?', '✓');
      setReg(T(st, 'B'), 'stock > 0 ?', '✓');
    },
  );

  if (!versioned) {
    r.step(
      {
        title: 'A: UPDATE stock = 0',
        note: <p>A ghi giá trị mà app tự tính: 1 − 1 = 0. Lệnh UPDATE khoá dòng này tới khi A commit.</p>,
        code: 'order.sql:4',
        log: log.app('A: UPDATE stock = 0 → 1 row'),
      },
      (st) => {
        focus(st, 'A');
        setReg(T(st, 'A'), 'UPDATE', '1 dòng ✓');
        st.stock = 0;
        sql('A', 'UPDATE products SET stock=0 WHERE id=1', '1 row');
        st.flow = { from: 'A', dir: 'cas', ok: true, label: 'UPDATE' };
      },
    );

    r.step(
      {
        title: 'A: INSERT order, COMMIT',
        note: <p>A tạo đơn hàng và commit. Mọi thứ đúng, nếu chỉ có một mình A.</p>,
        code: 'order.sql:5',
        log: log.ok('A: order #1001, COMMIT'),
      },
      (st) => {
        T(st, 'A').st = 'ok';
        st.orders.push('#1001 (A)');
        sql('A', 'INSERT INTO orders ...; COMMIT', 'ok', { good: true });
        st.flow = null;
      },
    );

    r.step(
      {
        title: 'B: UPDATE stock = 0 cũng khớp',
        note: (
          <p>
            B ghi <code>stock = 0</code>, giá trị nó tính từ lần đọc cũ. WHERE chỉ có <code>id = 1</code> nên khớp, UPDATE thành công. B ghi đè lên
            kết quả của A mà không ai nhận ra, vì cả hai đều ghi 0. (Nếu A chưa commit, B chỉ phải chờ khoá dòng, rồi vẫn ghi đè y như vậy.)
          </p>
        ),
        code: 'order.sql:4',
        log: log.warn('B: UPDATE stock = 0 → 1 row'),
      },
      (st) => {
        focus(st, 'B');
        setReg(T(st, 'B'), 'UPDATE', '1 dòng (sai!)');
        sql('B', 'UPDATE products SET stock=0 WHERE id=1', '1 row', { bad: true });
        st.flow = { from: 'B', dir: 'cas', ok: true, label: 'UPDATE' };
      },
    );

    r.step(
      {
        title: 'B: INSERT order, COMMIT',
        note: <p>B tạo đơn hàng thứ hai và commit. Database không báo lỗi gì: mọi câu lệnh đều hợp lệ.</p>,
        code: 'order.sql:5',
        log: log.warn('B: order #1002 (bán quá!)'),
      },
      (st) => {
        T(st, 'B').st = 'ok';
        st.orders.push('#1002 (B)');
        sql('B', 'INSERT INTO orders ...; COMMIT', 'ok', { bad: true });
        st.flow = null;
      },
    );

    r.step(
      {
        title: 'Kết quả: 1 sản phẩm, 2 đơn hàng',
        note: (
          <>
            <p>
              Kho ghi 0, nhưng có <b>hai</b> đơn hàng cho một món. Đây là <b>lost update</b>, cùng hình dạng với <code>counter++</code> trên hai
              thread: đọc, tính trong "thanh ghi" (bộ nhớ app), ghi đè.
            </p>
            <p>
              Giao dịch không cứu được: mỗi giao dịch tự nó đều hợp lệ. READ COMMITTED (mặc định của PostgreSQL, Oracle, SQL Server) cho phép kiểu xen
              kẽ này. Ghi giá trị tuyệt đối (<code>stock = 0</code>) do app tính ra còn che mất dấu vết.
            </p>
          </>
        ),
        log: log.warn('stock = 0, orders = 2'),
      },
      (st) => {
        focus(st, null);
        st.flow = null;
        st.verdict = { ok: false, text: '1 sản phẩm · 2 đơn hàng: bán quá' };
      },
    );

    r.step({
      title: 'Nâng mức cô lập có cứu được không?',
      note: (
        <>
          <p>
            Tuỳ database. PostgreSQL ở <b>REPEATABLE READ</b> phát hiện B đang sửa một dòng đã bị giao dịch khác sửa sau khi B bắt đầu, và báo lỗi{' '}
            <code>could not serialize access due to concurrent update</code>: app phải thử lại, giống CAS thất bại. MySQL InnoDB ở REPEATABLE READ
            thì <b>không</b>: UPDATE đọc bản mới nhất và ghi đè, lost update vẫn xảy ra.
          </p>
          <p className="muted">Đừng dựa vào mặc định của database để chống lost update: hãy làm rõ trong câu lệnh.</p>
        </>
      ),
    });

    r.step({
      title: 'Vì sao test không bắt được',
      note: (
        <p>
          Lỗi chỉ xảy ra khi hai request rơi đúng vào khe hở giữa SELECT và UPDATE, thường chỉ vài ms. Test tuần tự không bao giờ thấy; production
          trong đợt flash sale thấy hàng loạt. Muốn tái hiện: gửi song song nhiều request (<code>hey</code>, <code>k6</code>) rồi đối chiếu tồn kho
          với số đơn.
        </p>
      ),
    });

    r.step({
      title: 'Ba cách sửa, ba ý tưởng quen thuộc',
      note: (
        <table>
          <thead>
            <tr>
              <th>Cách</th>
              <th>SQL</th>
              <th>Tương đương</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Cập nhật nguyên tử</td>
              <td>
                <code>SET stock = stock - 1 WHERE id = 1 AND stock &gt; 0</code>, kiểm tra số dòng
              </td>
              <td>fetch_add</td>
            </tr>
            <tr>
              <td>Khoá bi quan</td>
              <td>
                <code>SELECT … FOR UPDATE</code> rồi mới kiểm tra và ghi
              </td>
              <td>mutex</td>
            </tr>
            <tr>
              <td>Khoá lạc quan</td>
              <td>
                <code>WHERE id = 1 AND version = 7</code>, 0 dòng thì thử lại
              </td>
              <td>CAS</td>
            </tr>
          </tbody>
        </table>
      ),
      code: 'order.sql:14-15',
    });
  } else {
    r.step(
      {
        title: 'A: UPDATE … WHERE version = 7 → 1 dòng',
        note: (
          <p>
            A gửi <code>UPDATE … SET stock = stock - 1, version = version + 1 WHERE id = 1 AND version = 7</code>. Dòng đang ở version 7, khớp: stock = 0,
            version = 8. Database trả về <b>1 row affected</b>, tương đương CAS trả true.
          </p>
        ),
        code: 'order.sql:9-11',
        log: log.ok('A: UPDATE ... version=7 → 1 row'),
      },
      (st) => {
        focus(st, 'A');
        setReg(T(st, 'A'), 'UPDATE', '1 dòng ✓');
        st.stock = 0;
        st.version = 8;
        sql('A', 'UPDATE products SET stock=stock-1, version=version+1 WHERE id=1 AND version=7', '1 row', { good: true });
        st.flow = { from: 'A', dir: 'cas', ok: true, label: 'version=7 ✓' };
      },
    );

    r.step(
      {
        title: 'A: INSERT order, COMMIT',
        note: <p>A tạo đơn hàng trong cùng giao dịch và commit. Version 8 giờ hiển thị cho mọi giao dịch khác.</p>,
        code: 'order.sql:12',
        log: log.ok('A: order #1001, COMMIT'),
      },
      (st) => {
        T(st, 'A').st = 'ok';
        st.orders.push('#1001 (A)');
        sql('A', 'INSERT INTO orders ...; COMMIT', 'ok', { good: true });
        st.flow = null;
      },
    );

    r.step(
      {
        title: 'B: UPDATE … WHERE version = 7 → 0 dòng',
        note: (
          <>
            <p>
              B gửi đúng câu lệnh đó với version 7 nó đã đọc. Dòng giờ là version 8: điều kiện WHERE <b>không khớp</b>, không có gì được ghi.{' '}
              <b>0 rows affected</b>, tương đương CAS trả false.
            </p>
            <p className="muted">
              Nếu A chưa commit, PostgreSQL bắt UPDATE của B chờ khoá dòng, rồi đánh giá lại WHERE trên phiên bản mới sau khi A commit: kết quả vẫn 0
              dòng.
            </p>
          </>
        ),
        code: 'order.sql:9-11',
        log: log.warn('B: UPDATE ... version=7 → 0 rows'),
      },
      (st) => {
        focus(st, 'B');
        T(st, 'B').st = 'fail';
        setReg(T(st, 'B'), 'UPDATE', '0 dòng ✗');
        sql('B', 'UPDATE products SET stock=stock-1, version=version+1 WHERE id=1 AND version=7', '0 rows', { bad: true });
        st.flow = { from: 'B', dir: 'cas', ok: false, label: 'version=7 ✗' };
      },
    );

    r.step(
      {
        title: 'B: 0 dòng nghĩa là xung đột → ROLLBACK, thử lại',
        note: (
          <p>
            App <b>bắt buộc</b> phải kiểm tra số dòng bị ảnh hưởng. JPA/Hibernate với <code>@Version</code> tự làm việc này và ném{' '}
            <code>OptimisticLockException</code>. B rollback giao dịch (chưa có gì được ghi) và chạy lại từ đầu, giống vòng <code>do … while</code> của
            CAS.
          </p>
        ),
        log: log.app('B: OptimisticLockException → retry'),
      },
      (st) => {
        sql('B', 'ROLLBACK', 'retry');
        st.flow = null;
      },
    );

    r.step(
      {
        title: 'B thử lại: SELECT → stock = 0, version = 8',
        note: <p>Lần đọc mới thấy trạng thái thật: hết hàng.</p>,
        code: 'order.sql:8',
        log: log.app('B: stock = 0, v8'),
      },
      (st) => {
        T(st, 'B').st = 'run';
        T(st, 'B').hl = [];
        setReg(T(st, 'B'), 'stock đã đọc', '0');
        setReg(T(st, 'B'), 'version đã đọc', '8');
        setReg(T(st, 'B'), 'UPDATE', '—');
        sql('B', 'SELECT stock, version FROM products WHERE id=1', '0, v8');
        st.flow = { from: 'B', dir: 'read', label: 'SELECT' };
      },
    );

    r.step(
      {
        title: 'B: stock > 0? Không → trả 409 "hết hàng"',
        note: <p>Kiểm tra trong app giờ dựa trên dữ liệu mới, và trả lời đúng: hết hàng. Không có đơn thứ hai.</p>,
        log: log.ok('B: 409 Conflict, hết hàng'),
      },
      (st) => {
        T(st, 'B').st = 'done';
        T(st, 'B').hl = [];
        setReg(T(st, 'B'), 'stock > 0 ?', '✗ hết hàng');
        st.flow = null;
        st.verdict = { ok: true, text: '1 sản phẩm · 1 đơn hàng · B nhận 409' };
      },
    );

    r.step({
      title: 'Thử lại bao nhiêu lần?',
      note: (
        <p>
          Giới hạn số lần (ví dụ 3), có backoff ngắn ngẫu nhiên, rồi báo 409 cho client. Toàn bộ giao dịch phải chạy lại từ đầu, kể cả lần đọc, vì mọi
          quyết định đều dựa trên dữ liệu cũ. Nếu trong giao dịch có tác dụng phụ ra bên ngoài (gọi cổng thanh toán, gửi email), hãy đặt chúng{' '}
          <b>sau</b> commit hoặc qua outbox, nếu không mỗi lần thử lại sẽ lặp lại tác dụng phụ.
        </p>
      ),
    });

    r.step({
      title: 'Ánh xạ sang CAS, và khi nào không nên dùng',
      note: (
        <>
          <table>
            <thead>
              <tr>
                <th>CAS</th>
                <th>Optimistic locking</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>expected</td>
                <td>version đã đọc</td>
              </tr>
              <tr>
                <td>so sánh</td>
                <td>
                  <code>WHERE version = ?</code>
                </td>
              </tr>
              <tr>
                <td>hoán đổi</td>
                <td>
                  <code>SET …, version = version + 1</code>
                </td>
              </tr>
              <tr>
                <td>CAS false → thử lại</td>
                <td>0 dòng → rollback, đọc lại, thử lại</td>
              </tr>
            </tbody>
          </table>
          <p>
            Hợp khi xung đột <b>hiếm</b> (sửa hồ sơ, giỏ hàng, form chỉnh sửa lâu: còn dùng được qua HTTP bằng ETag + <code>If-Match</code>). Khi một
            dòng bị tranh chấp dữ dội (tồn kho flash sale, số dư ví nóng), phần lớn request sẽ thử lại liên tục: dùng cập nhật nguyên tử hoặc khoá bi
            quan.
          </p>
        </>
      ),
      code: 'order.sql:9-11',
    });
  }

  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Đọc → kiểm tra → ghi mà không có gì bảo vệ là lost update, ở mọi tầng: thanh ghi CPU, biến trong RAM, dòng trong database. Optimistic
          locking là CAS ở mức dòng: ghi kèm điều kiện "chưa ai đổi version", thất bại thì đọc lại và thử lại.
        </p>
        <p>
          Thử Inputs: {versioned ? <b>Đọc rồi ghi (lost update)</b> : <b>Optimistic locking (version)</b>}, hoặc quay về <b>Bộ đếm CAS</b>. Xem thêm{' '}
          <a href="#/lesson/isolation-levels">Isolation levels</a> và <a href="#/lesson/mvcc">MVCC</a>.
        </p>
      </>
    ),
    log: versioned ? log.ok('version: không bán quá') : log.warn('lost update: bán quá'),
  });
}

function build(inputs: Record<string, unknown>) {
  const v = String(inputs.scenario ?? 'counter');
  const scn: Scn = (['counter', 'aba', 'aba-tag', 'db-naive', 'db-version'] as const).includes(v as Scn) ? (v as Scn) : 'counter';
  const r = recorder<S>({
    kind: scn === 'counter' ? 'counter' : scn.startsWith('aba') ? 'aba' : 'db',
    th: [],
    cur: null,
    flow: null,
    counter: 0,
    owner: null,
    attempts: [],
    top: null,
    tag: 0,
    tagged: false,
    nodes: [],
    hist: [],
    alloc: [],
    topBad: false,
    stock: 1,
    version: 7,
    orders: [],
    sql: [],
    verdict: null,
  });
  if (scn === 'counter') scnCounter(r);
  else if (scn === 'aba') scnAba(r, false);
  else if (scn === 'aba-tag') scnAba(r, true);
  else if (scn === 'db-naive') scnDb(r, false);
  else scnDb(r, true);
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const ST_TXT: Record<TSt, string> = { run: 'CHẠY', idle: 'CHỜ', pre: 'BỊ PREEMPT', ok: 'THÀNH CÔNG', fail: 'THẤT BẠI', done: 'XONG' };
const ST_TONE: Record<TSt, Tone> = { run: 'ok', idle: 'muted', pre: 'kernel', ok: 'ok', fail: 'danger', done: 'muted' };

function ThreadBox({ th, x, y, w, h, active }: { th: Th; x: number; y: number; w: number; h: number; active: boolean }) {
  const pill = ST_TXT[th.st];
  const pw = pill.length * 6.7 + 14;
  return (
    <>
      <Box x={x} y={y} w={w} h={h} title={th.title} sub={th.sub} tone={th.tone} active={active} dim={th.st === 'pre'} />
      <Pill x={x + w - pw - 10} y={y + 10} text={pill} tone={ST_TONE[th.st]} solid={th.st !== 'idle'} />
      <Html x={x + 10} y={y + 48} w={w - 20} h={h - 56}>
        <MiniTable head={['biến', 'giá trị']} rows={th.regs} highlight={th.hl} tone={th.tone} />
      </Html>
    </>
  );
}

function CounterView({ s }: { s: S }) {
  const xs = [20, 340, 660];
  const cellW = 40;
  return (
    <>
      {s.th.map((th, i) => (
        <ThreadBox key={th.id} th={th} x={xs[i]} y={44} w={280} h={186} active={s.cur === th.id || th.st === 'run'} />
      ))}
      <Box x={300} y={262} w={360} h={110} title="RAM · dòng cache chứa counter" sub={s.owner ? `đang thuộc độc quyền: lõi của ${s.owner}` : 'các lõi cùng đọc (chia sẻ)'} tone="hw" active={!!s.flow} />
      <text x={480} y={350} textAnchor="middle" fontSize={24} fontWeight={700} className="mono">
        counter = {s.counter}
      </text>
      {s.flow &&
        (s.flow.from === 'all'
          ? xs.map((x, i) => <Wire key={i} from={[480, 262]} to={[x + 140, 232]} tone="hw" arrow="end" active />)
          : (() => {
              const i = s.th.findIndex((t) => t.id === s.flow!.from);
              return (
                <Wire
                  from={[xs[i] + 140, 232]}
                  to={[480, 262]}
                  tone={s.flow.ok ? 'ok' : 'danger'}
                  arrow="end"
                  active
                  label={s.flow.label}
                />
              );
            })())}
      <Label x={20} y={404} size={13} weight={600}>
        Các lần CAS (✓ thành công · ✗ thất bại, phải thử lại)
      </Label>
      {s.th.map((th, li) => (
        <g key={th.id}>
          <Label x={22} y={434 + li * 32} size={13} mono weight={700} tone={th.tone}>
            {th.id}
          </Label>
          <rect x={60} y={418 + li * 32} width={420} height={26} rx={6} style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '4 4' }} />
        </g>
      ))}
      {s.attempts.map((a, i) => {
        const li = s.th.findIndex((t) => t.id === a.t);
        const x = 64 + i * (cellW + 4);
        return (
          <g key={i} className={`tone-${a.ok ? 'ok' : 'danger'}`}>
            <rect x={x} y={420 + li * 32} width={cellW} height={22} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
            <text x={x + cellW / 2} y={435 + li * 32} textAnchor="middle" fontSize={12} fontWeight={700} className="mono">
              {a.ok ? '✓' : '✗'}
            </text>
          </g>
        );
      })}
      <Box x={520} y={398} w={420} h={126} title="Đếm" tone="muted" dashed>
        <text x={14} y={62} fontSize={15}>
          số lần tăng: {s.counter} · số lần CAS: {s.attempts.length}
        </text>
        <text x={14} y={88} fontSize={15} style={{ fill: 'var(--c-danger)' }}>
          CAS thất bại (công phí): {s.attempts.filter((a) => !a.ok).length}
        </text>
        <text x={14} y={112} fontSize={13} style={{ fill: 'var(--muted)' }}>
          không thread nào ngủ · 0 context switch
        </text>
      </Box>
    </>
  );
}

const NODE_X: Record<string, number> = { A: 440, B: 600, C: 760 };
const NODE_Y = 120;

function AbaView({ s }: { s: S }) {
  const t1 = s.th[0];
  const t2 = s.th[1];
  const nodeTone = (n: Node): Tone => (n.st === 'freed' ? 'danger' : n.st === 'lost' ? 'muted' : n.st === 'out' ? 'kernel' : 'app');
  const nodeSub = (n: Node) => (n.st === 'freed' ? 'đã free!' : n.st === 'lost' ? 'bị mất' : n.st === 'out' ? 'đã pop' : `next → ${n.next ?? 'NULL'}`);
  return (
    <>
      <ThreadBox th={t1} x={20} y={44} w={250} h={176} active={s.cur === 'T1'} />
      <ThreadBox th={t2} x={20} y={234} w={250} h={118} active={s.cur === 'T2'} />

      <Box x={290} y={44} w={650} h={176} title="Stack dùng chung" sub={s.tagged ? 'top = {con trỏ, tag}' : 'top = con trỏ'} tone="muted" dashed />
      <g className={`tone-${s.topBad ? 'danger' : 'dns'}`}>
        <rect x={306} y={NODE_Y} width={104} height={62} rx={8} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 2 }} />
        <text x={318} y={NODE_Y + 24} fontSize={16} fontWeight={700}>
          top
        </text>
        <text x={318} y={NODE_Y + 46} fontSize={13} className="mono">
          {s.top ?? 'NULL'}
          {s.tagged ? ` · tag ${s.tag}` : ''}
        </text>
      </g>
      {s.nodes.map((n) => {
        const x = NODE_X[n.id];
        const tone = nodeTone(n);
        return (
          <g key={n.id} className={`tone-${tone}`}>
            <rect
              x={x}
              y={NODE_Y}
              width={120}
              height={62}
              rx={8}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeDasharray: n.st === 'freed' || n.st === 'lost' ? '5 4' : undefined, opacity: n.st === 'out' ? 0.75 : 1 }}
            />
            <text x={x + 12} y={NODE_Y + 24} fontSize={16} fontWeight={700}>
              node {n.id}
            </text>
            <text x={x + 12} y={NODE_Y + 46} fontSize={13} style={{ fill: tone === 'danger' ? 'var(--c-danger)' : 'var(--muted)' }}>
              {nodeSub(n)}
            </text>
          </g>
        );
      })}
      {s.top && NODE_X[s.top] && (
        <Wire
          from={[410, NODE_Y + 22]}
          to={[NODE_X[s.top], NODE_Y + 22]}
          tone={s.topBad ? 'danger' : 'dns'}
          arrow="end"
          bend={NODE_X[s.top] - 410 > 60 ? -100 : 0}
        />
      )}
      {s.nodes
        .filter((n) => n.st === 'in' && n.next && NODE_X[n.next])
        .map((n) => {
          const x1 = NODE_X[n.id] + 120;
          const x2 = NODE_X[n.next!];
          return <Wire key={n.id} from={[x1, NODE_Y + 40]} to={[x2, NODE_Y + 40]} tone="app" arrow="end" bend={x2 - x1 > 60 ? 90 : 0} />;
        })}

      <Html x={290} y={234} w={330} h={290}>
        <MiniTable
          title="Lịch sử của top"
          tone="dns"
          head={s.tagged ? ['sau khi', 'top', 'tag'] : ['sau khi', 'top']}
          rows={s.hist.map((h) => (s.tagged ? h : [h[0], h[1]]))}
          highlight={[s.hist.length - 1]}
        />
      </Html>
      <Box x={636} y={234} w={304} h={118} title="Bộ cấp phát / pool" sub="node đã free hoặc trả về pool" tone="danger" active={s.alloc.length > 0} dim={s.alloc.length === 0} />
      {s.alloc.slice(-2).map((a, i) => (
        <Label key={i} x={650} y={302 + i * 22} size={12} tone="danger">
          {a}
        </Label>
      ))}
      <Box x={20} y={366} w={250} h={158} title="T1 nghĩ gì" tone="app" dashed />
      <Label x={34} y={420} size={13}>
        {t1.st === 'pre' ? 'đang ngủ, tay cầm old=A, next=B' : t1.st === 'ok' && s.topBad ? '"top vẫn là A, chắc chưa ai đụng"' : t1.st === 'fail' ? '"tag khác: có người đã sửa"' : t1.st === 'ok' ? '"pop thành công, lấy A"' : '"đọc top để pop"'}
      </Label>
      <Label x={34} y={448} size={13} tone="muted">
        CAS chỉ so sánh giá trị hiện tại,
      </Label>
      <Label x={34} y={470} size={13} tone="muted">
        không thấy lịch sử A → B → C → A.
      </Label>
      <Box x={636} y={366} w={304} h={158} title="Kết luận" tone={s.topBad ? 'danger' : 'ok'} dashed />
      <Label x={650} y={420} size={14} tone={s.topBad ? 'danger' : 'ok'}>
        {s.topBad ? 'top → node đã free, C bị mất' : s.tagged ? 'tag tăng sau mỗi thay đổi' : 'stack đang đúng'}
      </Label>
      <Label x={650} y={446} size={13} tone="muted">
        {s.tagged ? 'CAS so (ptr, tag) cùng lúc' : 'CAS so mỗi con trỏ'}
      </Label>
    </>
  );
}

function DbView({ s }: { s: S }) {
  const [a, b] = s.th;
  const versioned = a.regs.some((r) => r[0].startsWith('version'));
  return (
    <>
      <ThreadBox th={a} x={20} y={44} w={270} h={186} active={s.cur === 'A'} />
      <ThreadBox th={b} x={20} y={240} w={270} h={186} active={s.cur === 'B'} />
      <Html x={312} y={44} w={300} h={110}>
        <MiniTable
          title="products"
          tone="hw"
          head={versioned ? ['id', 'stock', 'version'] : ['id', 'stock']}
          rows={[versioned ? ['1', String(s.stock), String(s.version)] : ['1', String(s.stock)]]}
          highlight={s.flow ? [0] : []}
        />
      </Html>
      <Html x={632} y={44} w={308} h={110}>
        <MiniTable title="orders" tone={s.orders.length > 1 ? 'danger' : 'hw'} head={['đơn hàng']} rows={s.orders.map((o) => [o])} empty="(chưa có)" />
      </Html>
      {s.flow && (
        <Wire
          from={s.flow.from === 'A' ? [290, 120] : [290, 300]}
          to={[312, 100]}
          tone={s.flow.dir === 'read' ? 'hw' : s.flow.ok ? 'ok' : 'danger'}
          arrow="end"
          active
        />
      )}
      <Box x={312} y={168} w={628} h={250} title="Câu lệnh gửi tới database" tone="muted" dashed />
      {s.sql.slice(-8).map((q, i) => (
        <g key={i}>
          <text x={326} y={222 + i * 24} fontSize={11.5} className="mono" style={{ fill: q.who === 'A' ? 'var(--c-app)' : 'var(--c-net)' }}>
            {q.who}&gt; {q.text}
          </text>
          <text
            x={928}
            y={222 + i * 24}
            fontSize={11.5}
            textAnchor="end"
            className="mono"
            fontWeight={700}
            style={{ fill: q.bad ? 'var(--c-danger)' : q.good ? 'var(--c-ok)' : 'var(--muted)' }}
          >
            {q.res}
          </text>
        </g>
      ))}
      <Box x={20} y={436} w={920} h={88} title="Kết quả" tone={s.verdict ? (s.verdict.ok ? 'ok' : 'danger') : 'muted'} dashed={!s.verdict} />
      <Label x={36} y={502} size={16} weight={700} tone={s.verdict ? (s.verdict.ok ? 'ok' : 'danger') : 'muted'}>
        {s.verdict ? s.verdict.text : `tồn kho: ${s.stock} · số đơn: ${s.orders.length}`}
      </Label>
    </>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const scn = String(inputs.scenario ?? 'counter');
  const head: Record<string, string> = {
    counter: 'Bộ đếm atomic: vòng CAS dưới tranh chấp',
    aba: 'Vấn đề ABA: stack lock-free',
    'aba-tag': 'ABA được sửa bằng tag (version)',
    'db-naive': 'Database: đọc rồi ghi (lost update)',
    'db-version': 'Database: optimistic locking với version',
  };
  return (
    <Stage label="CAS, atomic và lock-free">
      <Label x={20} y={28} size={17} weight={700}>
        {head[scn] ?? head.counter}
      </Label>
      {s.kind === 'counter' && <CounterView s={s} />}
      {s.kind === 'aba' && <AbaView s={s} />}
      {s.kind === 'db' && <DbView s={s} />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>CAS là gì?</h2>
      <p>
        <b>Compare-and-swap</b> là một lệnh của CPU: "nếu ô nhớ này đang bằng <i>expected</i> thì ghi <i>new</i> vào, báo thành công; nếu không thì
        để yên, báo thất bại". Toàn bộ diễn ra nguyên tử: không lõi nào khác chen vào giữa phép so sánh và phép ghi. Gần như mọi công cụ đồng bộ
        (mutex, semaphore, hàng đợi lock-free, atomic counter, reference counting) đều được xây trên CAS hoặc các lệnh họ hàng (fetch-add, swap,
        LL/SC).
      </p>
      <pre>
        <code>{`// Mẫu dùng CAS (optimistic): đọc → tính → ghi-nếu-chưa-ai-đổi → thất bại thì làm lại
do {
    old = load(&x);
    new = f(old);              // f thuần tuý, không side effect
} while (!CAS(&x, old, new));`}</code>
      </pre>
      <p>
        Lưu ý <code>f</code> có thể chạy nhiều lần, nên không được có tác dụng phụ (gửi email, ghi log quan trọng) bên trong vòng lặp.
      </p>

      <h2>Bên dưới: cache coherence</h2>
      <p>
        Mỗi lõi có cache riêng; giao thức MESI giữ chúng nhất quán. Để ghi (hoặc CAS) một ô nhớ, lõi phải giữ dòng cache 64 byte chứa nó ở trạng
        thái độc quyền, buộc các lõi khác huỷ bản sao. Vì vậy CAS trên một biến "nóng" bị nhiều lõi tranh nhau chậm đi rất nhiều: dòng cache liên
        tục chạy qua lại giữa các lõi. Hiện tượng liên quan: <b>false sharing</b>, hai biến độc lập nằm chung một dòng cache cũng tranh nhau như thế
        (sửa bằng padding, <code>@Contended</code> trong Java).
      </p>

      <h2>CAS hay mutex?</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Mutex</th>
            <th>Atomic / CAS</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Phạm vi bảo vệ</td>
            <td>Đoạn code bất kỳ, nhiều biến</td>
            <td>Một ô nhớ 8 (hoặc 16) byte</td>
          </tr>
          <tr>
            <td>Không tranh chấp</td>
            <td>Một CAS (futex fast path)</td>
            <td>Một lệnh atomic</td>
          </tr>
          <tr>
            <td>Tranh chấp cao</td>
            <td>Thread ngủ, công bằng hơn, tốn context switch</td>
            <td>Thử lại liên tục, đốt CPU, có thể đói</td>
          </tr>
          <tr>
            <td>Chủ khoá bị preempt / chết</td>
            <td>Mọi người chờ</td>
            <td>Không ai bị chặn</td>
          </tr>
          <tr>
            <td>Độ khó viết đúng</td>
            <td>Vừa phải</td>
            <td>Bộ đếm: dễ. Cấu trúc dữ liệu: rất khó (ABA, thu hồi bộ nhớ, memory ordering)</td>
          </tr>
        </tbody>
      </table>
      <p>
        Quy tắc thực tế: biến đếm, cờ, con trỏ cấu hình thay nguyên khối → atomic. Còn lại → mutex, hoặc dùng cấu trúc concurrent của thư viện (
        <code>ConcurrentHashMap</code>, <code>sync.Map</code>, <code>ConcurrentLinkedQueue</code>), đã được kiểm chứng kỹ.
      </p>

      <h2>Lock-free, wait-free, và memory ordering</h2>
      <ul>
        <li>
          <b>Lock-free</b>: hệ thống luôn tiến lên (ít nhất một thread thành công), dù từng thread có thể thua mãi.
        </li>
        <li>
          <b>Wait-free</b>: mọi thread đều xong trong số bước hữu hạn. <code>fetch_add</code> trên x86 là wait-free; vòng CAS thì không.
        </li>
        <li>
          Atomic còn là <b>rào chắn thứ tự bộ nhớ</b>: ghi dữ liệu rồi CAS cờ với ordering release, bên kia đọc cờ với acquire thì chắc chắn thấy
          dữ liệu. Thứ tự mặc định <code>seq_cst</code> an toàn nhất; nới lỏng (<code>relaxed</code>) chỉ khi bạn biết rõ mình đang làm gì.{' '}
          <code>volatile</code> trong C không phải atomic.
        </li>
      </ul>

      <h2>ABA</h2>
      <p>
        CAS so sánh <i>giá trị</i>, không so sánh <i>lịch sử</i>. Nếu giá trị đi A → B → A trong lúc thread của bạn đang chuẩn bị, CAS vẫn thành công
        dựa trên những giả định đã lỗi thời. Nguy hiểm nhất với con trỏ trong ngôn ngữ tự quản lý bộ nhớ (C, C++, Rust unsafe), vì node có thể bị free
        rồi tái cấp phát đúng địa chỉ đó. Cách xử lý: tag/version đi kèm (CAS 16 byte), hazard pointers, epoch-based reclamation, RCU; trong Java/Go
        GC đã chặn phần lớn trường hợp con trỏ, còn ABA về giá trị dùng <code>AtomicStampedReference</code> hoặc version.
      </p>

      <h2>Cùng ý tưởng trong database và HTTP</h2>
      <ul>
        <li>
          <b>Optimistic locking</b>: <code>UPDATE … SET …, version = version + 1 WHERE id = ? AND version = ?</code>; kiểm tra số dòng; 0 dòng thì thử
          lại hoặc báo xung đột. JPA <code>@Version</code>, Rails <code>lock_version</code>, Django thường tự viết.
        </li>
        <li>
          <b>Cập nhật nguyên tử</b> (<code>SET stock = stock - 1 WHERE stock &gt; 0</code>) là fetch_add của database: không cần đọc trước.
        </li>
        <li>
          <b>HTTP</b>: <code>ETag</code> + <code>If-Match</code> → 412 Precondition Failed khi tài nguyên đã đổi. Redis: <code>WATCH</code>/
          <code>MULTI</code>/<code>EXEC</code>. etcd/Consul/DynamoDB: conditional write theo revision. S3: conditional write <code>If-None-Match</code>.
        </li>
      </ul>
      <p>
        Xem thêm <a href="#/lesson/isolation-levels">Isolation levels</a>, <a href="#/lesson/mvcc">MVCC</a>, <a href="#/lesson/write-skew">Write skew</a>{' '}
        (khi kiểm tra đọc một dòng nhưng ghi dòng khác thì version của một dòng không đủ).
      </p>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Optimistic hay pessimistic</b> là câu hỏi về tần suất xung đột. Hiếm → optimistic (không giữ khoá từ lúc đọc; UPDATE trong DB vẫn lấy khoá khi ghi). Thường xuyên → pessimistic hoặc thiết
          kế lại để tránh điểm nóng (chia nhỏ tồn kho thành nhiều "xô", hàng đợi tuần tự hoá theo key).
        </li>
        <li>
          <b>Retry phải có giới hạn</b> và backoff có jitter, kể cả với CAS trong vòng lặp CPU (pause/yield) lẫn optimistic locking qua mạng.
        </li>
        <li>
          <b>Đo tranh chấp</b>: tỉ lệ CAS thất bại, số <code>OptimisticLockException</code>/giây, số lần thử lại trung bình. Tăng đột biến là dấu hiệu
          có điểm nóng.
        </li>
        <li>
          Thấy code tự viết cấu trúc lock-free trong service nghiệp vụ, hãy hỏi đã có benchmark chứng minh mutex là nút cổ chai chưa. Thường là chưa.
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          Đọc atomic rồi ghi atomic riêng lẻ (<code>if (x.get() == 0) x.set(1)</code>): mỗi thao tác nguyên tử nhưng cả cụm thì không. Dùng{' '}
          <code>compareAndSet(0, 1)</code>.
        </li>
        <li>Optimistic locking nhưng quên kiểm tra số dòng bị ảnh hưởng: không khác gì không có version.</li>
        <li>Version lấy từ form cũ trên client nhưng server lại đọc version mới từ DB trước khi UPDATE: mất tác dụng.</li>
        <li>Tác dụng phụ trong vòng CAS (gửi message, tăng metric) chạy nhiều lần.</li>
        <li>Tưởng <code>volatile</code> (C/C++) làm phép toán nguyên tử.</li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>
          <b>CAS hoạt động thế nào và vì sao nguyên tử?</b> Lệnh CPU so sánh-và-ghi trong một bước; phần cứng giữ độc quyền dòng cache trong lúc thực
          hiện.
        </li>
        <li>
          <b>AtomicInteger.incrementAndGet nhanh hơn synchronized vì sao? Khi nào không?</b> Không ngủ, không context switch; dưới tranh chấp rất cao
          thì cache line ping-pong, dùng LongAdder.
        </li>
        <li>
          <b>ABA là gì, sửa thế nào?</b> Giá trị quay về như cũ đánh lừa CAS; thêm version/tag, hazard pointers, GC.
        </li>
        <li>
          <b>Optimistic và pessimistic locking trong DB khác nhau thế nào? Chọn khi nào?</b> Version + retry khi xung đột hiếm; FOR UPDATE khi xung
          đột thường xuyên hoặc retry đắt.
        </li>
        <li>
          <b>Chống bán quá số lượng tồn kho?</b> UPDATE có điều kiện <code>stock &gt; 0</code> và kiểm tra số dòng, hoặc version, hoặc khoá dòng.
        </li>
      </ol>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Xem lệnh máy mà atomic sinh ra
gcc -O2 -S counter.c -o - | grep -E 'lock|cmpxchg|xadd'
objdump -d ./a.out | grep -E 'lock (cmpxchg|xadd)'

# Tranh chấp dòng cache giữa các lõi (false/true sharing)
perf c2c record -- ./bench && perf c2c report
perf stat -e cycles,instructions,cache-misses ./bench

# Java: thread đang quay CAS hay đang ngủ chờ lock?
jstack <pid> | grep -A3 'BLOCKED\\|parking'
top -H -p <pid>      # thread ăn 100% CPU mà không làm gì có ích: spin/CAS loop

# PostgreSQL: số dòng bị ảnh hưởng là kết quả của "CAS"
UPDATE products SET stock = stock - 1, version = version + 1
 WHERE id = 1 AND version = 7;      -- UPDATE 0  → xung đột
SELECT xmin, * FROM products WHERE id = 1;   -- xmin: id giao dịch đã ghi phiên bản này`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'cas-lockfree',
  section: 'os',
  order: 211,
  level: 'Middle',
  title: 'CAS, atomic & lock-free',
  short: 'CAS & atomic',
  summary: 'Compare-and-swap ở mức CPU, bộ đếm atomic, optimistic locking với version và vấn đề ABA.',
  code: [
    { name: 'counter', lang: 'go', source: '', variants: COUNTER, caption: 'Bộ đếm: vòng CAS và fetch_add' },
    { name: 'stack', lang: 'go', source: '', variants: STACK, caption: 'Stack lock-free (Treiber) và vấn đề ABA' },
    { name: 'order.sql', lang: 'text', source: ORDER_SQL, caption: 'Cùng ý tưởng trong database' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'counter', label: 'Bộ đếm: vòng CAS, 3 lõi tranh nhau' },
        { value: 'aba', label: 'ABA: stack lock-free bị lừa' },
        { value: 'aba-tag', label: 'ABA có tag (cách sửa)' },
        { value: 'db-naive', label: 'DB: đọc rồi ghi (lost update)' },
        { value: 'db-version', label: 'DB: optimistic locking (version)' },
      ],
    },
  ],
  defaults: { scenario: 'counter' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'ok', label: 'CAS thành công / đang chạy' },
    { tone: 'danger', label: 'CAS thất bại / dữ liệu hỏng' },
    { tone: 'hw', label: 'Bộ nhớ / bảng dùng chung' },
    { tone: 'dns', label: 'Con trỏ top' },
    { tone: 'kernel', label: 'Bị preempt / đã pop' },
  ],
};

export default lesson;
