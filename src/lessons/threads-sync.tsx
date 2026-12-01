import type { ReactNode } from 'react';
import type { CodeFile, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Tid = 'T1' | 'T2';
type OpKind = 'lock' | 'unlock' | 'load' | 'add' | 'store' | 'work';

interface Op {
  k: OpKind;
  m?: string;
  iter: number;
  text: string;
  short: string;
}

interface Th {
  pc: number;
  reg: number | null;
  loaded: number | null;
  state: 'ready' | 'running' | 'blocked' | 'done';
  waitFor: string | null;
}

interface S {
  mode: 'counter' | 'deadlock';
  threads: Record<Tid, Th>;
  counter: number;
  stores: number;
  lost: number;
  locks: Record<string, { owner: Tid | null; waiters: Tid[] }>;
  cpu: Tid | null;
  timeline: { th: Tid; short: string; bad?: boolean; good?: boolean }[];
  total: number;
  flow: null | { th: Tid; dir: 'load' | 'store'; val: number };
  deadlock: boolean;
  acct: { A: number; B: number };
}

const COUNTER: CodeFile['variants'] = {
  go: {
    file: 'counter.go',
    source: `// counter.go: 2 goroutine cùng tăng 1 biến (runtime chạy chúng trên OS thread tạo bằng clone())
var counter int // biến dùng chung
var mu sync.Mutex

func worker(wg *sync.WaitGroup) {
	defer wg.Done()
	for i := 0; i < 2; i++ {
		if useMutex { mu.Lock() } «lock»
		counter++ // 1 dòng = đọc-sửa-ghi: LOAD, ADD, STORE «inc»
		if useMutex { mu.Unlock() } «unlock»
	}
}

func main() {
	var wg sync.WaitGroup
	wg.Add(2) «spawn»
	go worker(&wg) «spawn»
	go worker(&wg) «spawn»
	wg.Wait() «spawn»
	fmt.Println("counter =", counter) // mong đợi 4 «print»
}
// go run -race . → "WARNING: DATA RACE"
`,
  },
  node: {
    file: 'counter.ts',
    source: `// counter.ts: JS của bạn chạy trên 1 thread nên counter++ thường KHÔNG race.
// Muốn 2 thread thật chung bộ nhớ: worker_threads + SharedArrayBuffer.
import { Worker, isMainThread, workerData } from "node:worker_threads";

if (isMainThread) {
  const sab = new SharedArrayBuffer(8); // [0] = counter, [1] = khóa (0 tự do, 1 bị giữ)
  const ws = [1, 2].map(() => new Worker(new URL(import.meta.url), { workerData: sab })); // mỗi Worker = 1 OS thread «spawn»
  await Promise.all(ws.map((w) => new Promise((ok) => w.on("exit", ok)))); «spawn»
  console.log("counter =", new Int32Array(sab)[0]); // mong đợi 4 «print»
} else {
  const a = new Int32Array(workerData);
  for (let i = 0; i < 2; i++) {
    if (USE_MUTEX) while (Atomics.compareExchange(a, 1, 0, 1) !== 0) Atomics.wait(a, 1, 1); // lock; ngủ bằng futex «lock»
    a[0]++; // đọc-sửa-ghi, KHÔNG nguyên tử (nguyên tử: Atomics.add) «inc»
    if (USE_MUTEX) { Atomics.store(a, 1, 0); Atomics.notify(a, 1, 1); } // unlock + đánh thức 1 thread «unlock»
  }
}
`,
  },
  java: {
    file: 'Counter.java',
    source: `// Counter.java
public class Counter {
    static int counter = 0;                     // biến dùng chung của 2 thread
    static final ReentrantLock m = new ReentrantLock();

    static void worker() {
        for (int i = 0; i < 2; i++) {
            if (USE_MUTEX) m.lock();            // hoặc synchronized (obj) { ... } «lock»
            counter++;                          // bytecode: getstatic, iadd, putstatic «inc»
            if (USE_MUTEX) m.unlock();          // code thật: đặt trong finally «unlock»
        }
    }

    public static void main(String[] args) throws InterruptedException {
        Thread t1 = new Thread(Counter::worker), t2 = new Thread(Counter::worker); «spawn»
        t1.start(); t2.start();                 // mỗi Thread = 1 OS thread (pthread_create) «spawn»
        t1.join(); t2.join(); «spawn»
        System.out.println("counter = " + counter); // mong đợi 4 «print»
    }
}
`,
  },
  csharp: {
    file: 'Counter.cs',
    source: `// Counter.cs
int counter = 0;                                // biến dùng chung của 2 thread
object m = new();

void Worker()
{
    for (int i = 0; i < 2; i++)
    {
        if (UseMutex) Monitor.Enter(m);         // = lock (m) { ... } «lock»
        counter++;                              // đọc-sửa-ghi; nguyên tử: Interlocked.Increment «inc»
        if (UseMutex) Monitor.Exit(m); «unlock»
    }
}

var t1 = new Thread(Worker); var t2 = new Thread(Worker); «spawn»
t1.Start(); t2.Start();                         // mỗi Thread = 1 OS thread «spawn»
t1.Join(); t2.Join(); «spawn»
Console.WriteLine($"counter = {counter}");      // mong đợi 4 «print»
`,
  },
  rust: {
    file: 'counter.rs',
    source: `// counter.rs: Rust an toàn KHÔNG biên dịch nếu 2 thread cùng sửa một i32 trần.
// Để thấy lost update, tách đọc và ghi bằng atomic load + store (race logic).
use std::sync::{atomic::{AtomicI32, Ordering::Relaxed}, Mutex};
use std::thread;

static COUNTER: AtomicI32 = AtomicI32::new(0);
static M: Mutex<()> = Mutex::new(());

fn worker() {
    for _ in 0..2 {
        let g = if USE_MUTEX { Some(M.lock().unwrap()) } else { None }; // lock «lock»
        let v = COUNTER.load(Relaxed); COUNTER.store(v + 1, Relaxed); // đọc-sửa-ghi tách rời «inc»
        drop(g);                                // unlock = drop guard «unlock»
    }
}

fn main() {
    let t1 = thread::spawn(worker); «spawn»
    let t2 = thread::spawn(worker);             // mỗi thread = 1 OS thread (pthread_create) «spawn»
    t1.join().unwrap(); t2.join().unwrap(); «spawn»
    println!("counter = {}", COUNTER.load(Relaxed)); // mong đợi 4 «print»
}
`,
  },
};

const COUNTER_S = `; counter++ khi biên dịch không tối ưu (gcc -O0, x86-64)
mov  eax, [counter]    ; LOAD : đọc RAM vào thanh ghi
add  eax, 1            ; ADD  : cộng trong thanh ghi
mov  [counter], eax    ; STORE: ghi thanh ghi về RAM
`;

const TRANSFER: CodeFile['variants'] = {
  go: {
    file: 'transfer.go',
    source: `// transfer.go: mỗi tài khoản một mutex
var lockA, lockB sync.Mutex

func t1() { // chuyển 100 từ A sang B
	lockA.Lock() «t1lock1»
	lockB.Lock() «t1lock2»
	moveMoney(&A, &B, 100) «t1move»
	lockB.Unlock() «t1unlock1»
	lockA.Unlock() «t1unlock2»
}

func t2() { // chuyển 50 từ B sang A
	first, second := &lockB, &lockA
	if sameOrder { first, second = &lockA, &lockB }
	first.Lock() «t2lock1»
	second.Lock() «t2lock2»
	moveMoney(&B, &A, 50) «t2move»
	lockA.Unlock() «t2unlock1»
	lockB.Unlock() «t2unlock2»
}
// Go chỉ báo "all goroutines are asleep" khi MỌI goroutine kẹt; server thật thì treo im lặng
`,
  },
  node: {
    file: 'transfer.ts',
    source: `// transfer.ts: JS 1 thread, nhưng 2 hàm async xen kẽ ở mỗi await → vẫn deadlock được
import { Mutex } from "async-mutex";
const lockA = new Mutex(), lockB = new Mutex();

async function t1() {                    // chuyển 100 từ A sang B
  await lockA.acquire(); «t1lock1»
  await lockB.acquire(); «t1lock2»
  await moveMoney(A, B, 100); «t1move»
  lockB.release(); «t1unlock1»
  lockA.release(); «t1unlock2»
}

async function t2() {                    // chuyển 50 từ B sang A
  const [first, second] = SAME_ORDER ? [lockA, lockB] : [lockB, lockA];
  await first.acquire(); «t2lock1»
  await second.acquire(); «t2lock2»
  await moveMoney(B, A, 50); «t2move»
  lockA.release(); «t2unlock1»
  lockB.release(); «t2unlock2»
}
// không thread nào ngủ: 2 Promise treo mãi, request chờ tới timeout
`,
  },
  java: {
    file: 'Transfer.java',
    source: `// Transfer.java: mỗi tài khoản một ReentrantLock
final ReentrantLock lockA = new ReentrantLock(), lockB = new ReentrantLock();

void t1() {                              // chuyển 100 từ A sang B
    lockA.lock(); «t1lock1»
    lockB.lock(); «t1lock2»
    moveMoney(A, B, 100); «t1move»
    lockB.unlock(); «t1unlock1»
    lockA.unlock(); «t1unlock2»
}

void t2() {                              // chuyển 50 từ B sang A
    ReentrantLock first = SAME_ORDER ? lockA : lockB, second = SAME_ORDER ? lockB : lockA;
    first.lock(); «t2lock1»
    second.lock(); «t2lock2»
    moveMoney(B, A, 50); «t2move»
    lockA.unlock(); «t2unlock1»
    lockB.unlock(); «t2unlock2»
}
// jstack <pid> → "Found one Java-level deadlock"
`,
  },
  csharp: {
    file: 'Transfer.cs',
    source: `// Transfer.cs: Monitor.Enter/Exit = từ khóa lock (...)
object lockA = new(), lockB = new();

void T1()                                // chuyển 100 từ A sang B
{
    Monitor.Enter(lockA); «t1lock1»
    Monitor.Enter(lockB); «t1lock2»
    MoveMoney(A, B, 100); «t1move»
    Monitor.Exit(lockB); «t1unlock1»
    Monitor.Exit(lockA); «t1unlock2»
}

void T2()                                // chuyển 50 từ B sang A
{
    var (first, second) = SameOrder ? (lockA, lockB) : (lockB, lockA);
    Monitor.Enter(first); «t2lock1»
    Monitor.Enter(second); «t2lock2»
    MoveMoney(B, A, 50); «t2move»
    Monitor.Exit(lockA); «t2unlock1»
    Monitor.Exit(lockB); «t2unlock2»
}
`,
  },
  rust: {
    file: 'transfer.rs',
    source: `// transfer.rs: mỗi tài khoản một Mutex (unlock = drop guard)
static LOCK_A: Mutex<()> = Mutex::new(());
static LOCK_B: Mutex<()> = Mutex::new(());

fn t1() {                                // chuyển 100 từ A sang B
    let ga = LOCK_A.lock().unwrap(); «t1lock1»
    let gb = LOCK_B.lock().unwrap(); «t1lock2»
    move_money(&A, &B, 100); «t1move»
    drop(gb); «t1unlock1»
    drop(ga); «t1unlock2»
}

fn t2() {                                // chuyển 50 từ B sang A
    let (first, second) = if SAME_ORDER { (&LOCK_A, &LOCK_B) } else { (&LOCK_B, &LOCK_A) };
    let g1 = first.lock().unwrap(); «t2lock1»
    let g2 = second.lock().unwrap(); «t2lock2»
    move_money(&B, &A, 50); «t2move»
    let (ga, gb) = if SAME_ORDER { (g1, g2) } else { (g2, g1) };
    drop(ga); «t2unlock1»
    drop(gb); «t2unlock2»
}
`,
  },
};

const T1_ANCH = ['t1lock1', 't1lock2', 't1move', 't1unlock1', 't1unlock2'];
const T2_ANCH = ['t2lock1', 't2lock2', 't2move', 't2unlock1', 't2unlock2'];

const CODE_REF: Record<OpKind, string> = {
  lock: 'counter:@lock',
  unlock: 'counter:@unlock',
  load: 'counter.s:2',
  add: 'counter.s:3',
  store: 'counter.s:4',
  work: 'transfer:@t1move',
};

function counterProgram(mutex: boolean): Op[] {
  const ops: Op[] = [];
  for (let i = 0; i < 2; i++) {
    if (mutex) ops.push({ k: 'lock', m: 'm', iter: i, text: 'lock(m)', short: 'LK' });
    ops.push({ k: 'load', iter: i, text: 'LOAD  eax ← counter', short: 'L' });
    ops.push({ k: 'add', iter: i, text: 'ADD   eax ← eax + 1', short: 'A' });
    ops.push({ k: 'store', iter: i, text: 'STORE counter ← eax', short: 'S' });
    if (mutex) ops.push({ k: 'unlock', m: 'm', iter: i, text: 'unlock(m)', short: 'UL' });
  }
  return ops;
}

function transferProgram(t: Tid, same: boolean): Op[] {
  const first = t === 'T1' || same ? 'A' : 'B';
  const second = first === 'A' ? 'B' : 'A';
  const unl = t === 'T1' ? ['B', 'A'] : ['A', 'B'];
  return [
    { k: 'lock', m: first, iter: 0, text: `lock(lock_${first})`, short: `L${first}` },
    { k: 'lock', m: second, iter: 0, text: `lock(lock_${second})`, short: `L${second}` },
    { k: 'work', iter: 0, text: t === 'T1' ? 'move A → B: 100' : 'move B → A: 50', short: 'W' },
    { k: 'unlock', m: unl[0], iter: 0, text: `unlock(lock_${unl[0]})`, short: `U${unl[0]}` },
    { k: 'unlock', m: unl[1], iter: 0, text: `unlock(lock_${unl[1]})`, short: `U${unl[1]}` },
  ];
}

const SCHEDULE: Record<string, Tid[]> = {
  'race-0': ['T1', 'T2', 'T2', 'T2', 'T1', 'T1', 'T1', 'T1', 'T2', 'T1', 'T2', 'T2'],
  'race-1': ['T1', 'T1', 'T2', 'T1', 'T1', 'T1', 'T2', 'T2', 'T2', 'T1', 'T2', 'T2'],
  'lucky-0': ['T1', 'T1', 'T1', 'T2', 'T2', 'T2', 'T1', 'T1', 'T1', 'T2', 'T2', 'T2'],
  'lucky-1': [...Array(5).fill('T1'), ...Array(5).fill('T2'), ...Array(5).fill('T1'), ...Array(5).fill('T2')],
  deadlock: ['T1', 'T2', 'T1', 'T2'],
};

function programs(scenario: string, mutex: boolean, same: boolean): Record<Tid, Op[]> {
  if (scenario === 'deadlock') return { T1: transferProgram('T1', same), T2: transferProgram('T2', same) };
  return { T1: counterProgram(mutex), T2: counterProgram(mutex) };
}

function build(inputs: Record<string, unknown>) {
  const scenario = String(inputs.scenario ?? 'race');
  const mutex = Boolean(inputs.mutex ?? false);
  const same = Boolean(inputs.order ?? false);
  const dl = scenario === 'deadlock';
  const prog = programs(scenario, mutex, same);
  const sched = dl ? SCHEDULE.deadlock : SCHEDULE[`${scenario}-${mutex ? 1 : 0}`] ?? SCHEDULE['race-0'];
  const lockNames = dl ? ['A', 'B'] : ['m'];

  const th = (): Th => ({ pc: 0, reg: null, loaded: null, state: 'ready', waitFor: null });
  const r = recorder<S>({
    mode: dl ? 'deadlock' : 'counter',
    threads: { T1: th(), T2: th() },
    counter: 0,
    stores: 0,
    lost: 0,
    locks: Object.fromEntries(lockNames.map((n) => [n, { owner: null, waiters: [] }])),
    cpu: null,
    timeline: [],
    total: 1,
    flow: null,
    deadlock: false,
    acct: { A: 500, B: 300 },
  });
  const s = r.state;
  const other = (t: Tid): Tid => (t === 'T1' ? 'T2' : 'T1');
  const runnable = (t: Tid) => s.threads[t].state === 'ready' || s.threads[t].state === 'running';

  /* ---------- Mở đầu ---------- */
  if (!dl) {
    r.step({
      title: 'Hai thread, một biến counter',
      note: (
        <>
          <p>
            Tiến trình có <b>hai thread</b> cùng chạy hàm <code>worker()</code>. Mỗi thread tăng <code>counter</code> 2 lần, nên kết quả
            mong đợi là <b>4</b>. Hai thread dùng chung bộ nhớ (cùng thấy biến <code>counter</code>), nhưng mỗi thread có{' '}
            <b>thanh ghi và stack riêng</b>.
          </p>
          <p>
            Máy có 1 lõi CPU: tại mỗi thời điểm chỉ một thread chạy. OS có thể ngắt thread bất cứ lúc nào (ngắt timer) và chuyển sang thread
            kia. Mutex: <b>{mutex ? 'bật' : 'tắt'}</b>.
          </p>
        </>
      ),
      code: 'counter:@spawn',
      log: log.os('tạo 2 thread (clone)'),
    });
    r.step({
      title: 'counter++ không phải 1 bước',
      note: (
        <>
          <p>
            Trong code, <code>counter++</code> trông như một thao tác. Nhưng bản chất nó là <b>đọc-sửa-ghi</b>; ở mọi ngôn ngữ,
            compiler/JIT sinh ra <b>3 lệnh máy</b> (file <code>counter.s</code> là bản x86 của <code>gcc -O0</code>): <b>LOAD</b> (đọc RAM vào thanh ghi), <b>ADD</b> (cộng trong thanh
            ghi), <b>STORE</b> (ghi lại RAM).
          </p>
          <p>
            OS có thể ngắt thread <i>giữa</i> hai lệnh bất kỳ. Nếu thread kia chen vào đúng lúc, cả hai có thể đọc cùng một giá trị cũ. Đó
            là <b>race condition</b>.
          </p>
          <p className="muted">
            Kể cả khi bật tối ưu và compiler gộp thành một lệnh <code>add [counter], 1</code>, trên máy nhiều lõi CPU vẫn đọc rồi mới ghi, lõi
            khác chen vào được. Chỉ lệnh có tiền tố <code>lock</code> (như <code>lock xadd</code> mà
            <code>atomic.AddInt64</code>, <code>AtomicInteger</code>, <code>Interlocked.Increment</code> sinh ra) mới nguyên tử. Safe Rust
            không cho biên dịch kiểu data race này.
          </p>
        </>
      ),
      code: 'counter.s:2-4',
    });
  } else {
    r.step({
      title: 'Hai thread, hai khóa',
      note: (
        <>
          <p>
            Một ngân hàng có hai tài khoản A và B, mỗi tài khoản có một mutex riêng. Thread T1 chuyển 100 từ A sang B; T2 đồng thời chuyển 50
            từ B sang A. Muốn chuyển tiền an toàn, thread phải giữ <b>cả hai khóa</b>.
          </p>
          <p>
            {same ? (
              <>
                Bạn đã bật <b>khóa theo cùng thứ tự</b>: cả hai thread đều khóa A rồi mới khóa B.
              </>
            ) : (
              <>
                T1 khóa A rồi B; T2 khóa <b>B rồi A</b>, theo thứ tự “tự nhiên” của nó. Xem chuyện gì xảy ra.
              </>
            )}
          </p>
        </>
      ),
      code: 'transfer:@t1lock1,@t1lock2,@t2lock1,@t2lock2',
      log: log.os('tạo 2 thread (clone)'),
    });
  }

  /* ---------- Chạy từng lệnh ---------- */
  let last: Tid | null = null;
  let si = 0;
  let guard = 0;
  while (guard++ < 60) {
    if (prog.T1.length === s.threads.T1.pc && prog.T2.length === s.threads.T2.pc) break;
    if (!runnable('T1') && !runnable('T2')) break;

    let want: Tid;
    if (si < sched.length) want = sched[si++];
    else want = last && runnable(other(last)) ? other(last) : (last ?? 'T1');
    const notes: ReactNode[] = [];
    const logs: LogEntry[] = [];
    let t: Tid = want;
    if (!runnable(t)) {
      const why = s.threads[t].state === 'done' ? `${t} đã xong` : `${t} đang ngủ chờ khóa`;
      t = other(t);
      notes.push(
        <p key="sub" className="muted">
          Scheduler muốn chạy {want} nhưng {why}, nên chạy {t}.
        </p>,
      );
    }
    const me = s.threads[t];
    const op: Op = prog[t][me.pc];
    const switched = last !== null && last !== t;
    if (switched) {
      notes.unshift(
        <p key="cs">
          <b>Context switch</b>: OS ngắt {last} và cho {t} chạy. Thanh ghi của {last} được cất vào cấu trúc thread (TCB; trên Linux là <code>task_struct</code>) của nó; thanh ghi của{' '}
          {t} được nạp lại đúng như lúc nó bị ngắt.
        </p>,
      );
      logs.push(log.os(`context switch ${last} → ${t}`));
    }

    let title = '';
    let bad = false;
    let good = false;
    let advance = true;
    let code = CODE_REF[op.k];
    if (dl) {
      // mọi lệnh của kịch bản deadlock (kể cả 'work') trỏ đúng neo trong t1() / t2()
      const idx = prog[t].indexOf(op);
      code = `transfer:@${(t === 'T1' ? T1_ANCH : T2_ANCH)[idx]}`;
    }

    const mutate = () => {
      s.cpu = t;
      for (const id of ['T1', 'T2'] as Tid[]) if (s.threads[id].state === 'running') s.threads[id].state = 'ready';
      me.state = 'running';
      s.flow = null;
    };
    mutate();

    switch (op.k) {
      case 'load': {
        me.reg = s.counter;
        me.loaded = s.counter;
        s.flow = { th: t, dir: 'load', val: s.counter };
        title = `${t}: LOAD đọc counter = ${s.counter} vào eax`;
        notes.push(
          <p key="op">
            {t} đọc <code>counter</code> từ RAM vào thanh ghi <code>eax</code> <i>của riêng nó</i>: eax = <b>{s.counter}</b>.
          </p>,
        );
        const o = s.threads[other(t)];
        if (o.loaded !== null && o.reg !== null) {
          notes.push(
            <p key="warn">
              ⚠ {other(t)} cũng đang cầm bản sao <b>{o.loaded}</b> trong eax của nó và <b>chưa ghi lại</b>. Hai thread đang cùng làm việc trên
              một giá trị: một trong hai lần ++ sắp bị mất.
            </p>,
          );
          logs.push(log.warn(`${t} và ${other(t)} cùng giữ bản sao counter=${o.loaded}`));
        }
        logs.push(log.app(`${t}: LOAD eax=${s.counter}`));
        break;
      }
      case 'add': {
        me.reg = (me.reg ?? 0) + 1;
        title = `${t}: ADD → eax = ${me.reg}`;
        notes.push(
          <p key="op">
            {t} cộng 1 <b>trong thanh ghi</b>: eax = {me.reg}. RAM vẫn là <b>{s.counter}</b>; thread kia chưa thấy gì.
          </p>,
        );
        logs.push(log.app(`${t}: ADD eax=${me.reg}`));
        break;
      }
      case 'store': {
        const before = s.counter;
        const lostHere = me.loaded !== null && before !== me.loaded;
        s.counter = me.reg ?? 0;
        s.stores += 1;
        s.flow = { th: t, dir: 'store', val: s.counter };
        if (lostHere) {
          s.lost += 1;
          bad = true;
          title = `${t}: STORE ghi ${s.counter}, xoá mất lần ++ của ${other(t)}`;
          notes.push(
            <p key="op">
              {t} ghi eax = <b>{s.counter}</b> xuống RAM. Nhưng trong lúc {t} bị ngắt, {other(t)} đã ghi counter thành <b>{before}</b>. {t}{' '}
              tính dựa trên giá trị cũ <b>{me.loaded}</b> nên ghi đè mất kết quả của {other(t)}.
            </p>,
            <p key="lost">
              Đây là <b>lost update</b>: đã có {s.stores} lần STORE nhưng counter chỉ là {s.counter}.
            </p>,
          );
          logs.push(log.warn(`${t}: STORE ${s.counter} đè ${before} → lost update`));
        } else {
          title = `${t}: STORE ghi counter = ${s.counter}`;
          notes.push(
            <p key="op">
              {t} ghi eax = <b>{s.counter}</b> xuống RAM. Từ giờ thread kia mới thấy giá trị mới.
              {mutex ? ' Vì đang giữ mutex nên không ai chen vào được giữa LOAD và STORE.' : ''}
            </p>,
          );
          logs.push(log.app(`${t}: STORE counter=${s.counter}`));
        }
        me.loaded = null;

        break;
      }
      case 'lock': {
        const L: { owner: Tid | null; waiters: Tid[] } = s.locks[op.m!];
        const lname = dl ? `lock_${op.m}` : 'mutex';
        if (L.owner === null) {
          L.owner = t;
          me.waitFor = null;
          good = true;
          title = `${t}: lock(${dl ? `lock_${op.m}` : 'm'}) thành công`;
          notes.push(
            <p key="op">
              {lname} đang tự do nên {t} lấy được khóa. {dl ? (
                <>
                  {t} giờ giữ {Object.entries(s.locks)
                    .filter(([, v]) => v.owner === t)
                    .map(([k]) => `lock_${k}`)
                    .join(' và ')}
                  .
                </>
              ) : (
                <>
                  Từ đây tới <code>unlock</code> là <b>vùng găng</b> (critical section): chỉ một thread được ở trong đó.
                </>
              )}
            </p>,
          );
          logs.push(log.ok(`${t}: lock(${op.m}) OK`));
        } else {
          advance = false;
          bad = true;
          me.state = 'blocked';
          me.waitFor = op.m!;
          if (!L.waiters.includes(t)) L.waiters.push(t);
          title = `${t}: lock(${dl ? `lock_${op.m}` : 'm'}) bị chặn, ${t} ngủ`;
          notes.push(
            <p key="op">
              {lname} đang bị <b>{L.owner}</b> giữ. {t} không vào được: kernel đưa {t} vào hàng chờ của khóa và cho nó <b>ngủ (BLOCKED)</b>.
              Thread ngủ không tốn CPU; nó sẽ được đánh thức khi khóa được mở.
            </p>,
          );
          logs.push(log.warn(`${t}: lock(${op.m}) đang bị ${L.owner} giữ → BLOCKED`));
        }
        break;
      }
      case 'unlock': {
        const L = s.locks[op.m!];
        L.owner = null;
        const woke = L.waiters.shift();
        title = `${t}: unlock(${dl ? `lock_${op.m}` : 'm'})${woke ? `, đánh thức ${woke}` : ''}`;
        if (woke) {
          s.threads[woke].state = 'ready';
          s.threads[woke].waitFor = null;
        }
        notes.push(
          <p key="op">
            {t} mở khóa{dl ? ` lock_${op.m}` : ''}.{' '}
            {woke
              ? `${woke} đang ngủ trong hàng chờ nên được đánh thức (READY). Khi được chạy, nó sẽ thử lock lại.`
              : 'Không ai chờ, khóa trở về trạng thái tự do.'}
          </p>,
        );
        logs.push(log.os(`${t}: unlock(${op.m})${woke ? ` → wake ${woke}` : ''}`));
        break;
      }
      case 'work': {
        if (t === 'T1') {
          s.acct.A -= 100;
          s.acct.B += 100;
        } else {
          s.acct.B -= 50;
          s.acct.A += 50;
        }
        good = true;
        title = `${t}: giữ cả hai khóa, chuyển tiền`;
        notes.push(
          <p key="op">
            {t} giữ cả lock_A và lock_B nên an toàn đọc và sửa cả hai số dư: A = {s.acct.A}, B = {s.acct.B}. Không thread nào khác chen vào được
            giữa chừng.
          </p>,
        );
        logs.push(log.app(`${t}: A=${s.acct.A} B=${s.acct.B}`));
        break;
      }
    }

    s.timeline.push({ th: t, short: advance ? op.short : `${op.short}✗`, bad, good });
    if (advance) {
      me.pc += 1;
      if (me.pc >= prog[t].length) {
        me.state = 'done';
        notes.push(
          <p key="done" className="muted">
            {t} chạy hết hàm, kết thúc.
          </p>,
        );
      }
    }
    last = t;

    r.step({ title, note: <>{notes}</>, code, log: logs });

    // Deadlock: cả hai đều ngủ chờ nhau
    if (dl && s.threads.T1.state === 'blocked' && s.threads.T2.state === 'blocked') {
      s.deadlock = true;
      s.cpu = null;
      r.step(
        {
          title: 'Deadlock: hai thread chờ nhau mãi mãi',
          note: (
            <>
              <p>
                T1 giữ <b>lock_A</b> và chờ <b>lock_B</b>. T2 giữ <b>lock_B</b> và chờ <b>lock_A</b>. Không ai mở khóa vì cả hai đều đang ngủ.
                Mũi tên đỏ khép thành một <b>vòng tròn chờ</b> (wait-for cycle).
              </p>
              <p>
                CPU rảnh, chương trình không crash, không báo lỗi. Nó chỉ <b>treo</b>. Đây là kiểu lỗi khó chịu nhất trên production: request
                cứ chờ tới khi timeout.
              </p>
            </>
          ),
          code: 'transfer:@t1lock2,@t2lock2',
          log: log.warn('DEADLOCK: T1→lock_B(T2) , T2→lock_A(T1)'),
        },
        () => {},
      );
      break;
    }
  }

  /* ---------- Tổng kết ---------- */
  s.cpu = null;
  s.flow = null;
  if (!dl) {
    const ok = s.counter === 4;
    r.step({
      title: ok ? `Kết thúc: counter = ${s.counter}, đúng` : `Kết thúc: counter = ${s.counter} thay vì 4`,
      note: (
        <>
          {ok ? (
            <p>
              Kết quả đúng.{' '}
              {mutex
                ? 'Mutex bảo đảm LOAD-ADD-STORE của một thread chạy trọn vẹn trước khi thread kia được đọc counter. Cái giá: thread kia phải ngủ chờ, và mỗi lần lock/unlock tốn thêm chút thời gian.'
                : 'Nhưng chỉ vì may: OS tình cờ không ngắt thread nào giữa LOAD và STORE. Chạy lại một triệu lần, sẽ có lần sai. Đó là lý do race condition rất khó tái hiện khi debug.'}
            </p>
          ) : (
            <p>
              Có {s.stores} lần STORE nhưng mất <b>{s.lost}</b> lần cập nhật. Không dòng code nào sai cú pháp; lỗi nằm ở <b>thứ tự xen kẽ</b>{' '}
              (interleaving) giữa các lệnh máy của hai thread.
            </p>
          )}
          <p>
            Thử đổi <b>Inputs</b>: {mutex ? 'tắt mutex để thấy lost update' : 'bật mutex với cùng kịch bản để thấy thread phải chờ nhau'}, hoặc
            chọn kịch bản <i>deadlock</i> để thấy mặt trái của việc dùng nhiều khóa.
          </p>
        </>
      ),
      code: 'counter:@print',
      log: ok ? log.ok(`counter = ${s.counter}`) : log.warn(`counter = ${s.counter} (mong đợi 4)`),
    });
  } else {
    r.step({
      title: s.deadlock ? 'Tổng kết: deadlock cần đủ 4 điều kiện' : 'Kết thúc: cả hai giao dịch xong',
      note: s.deadlock ? (
        <>
          <p>
            Deadlock xảy ra khi có đủ: (1) khóa độc quyền, (2) giữ khóa này trong lúc chờ khóa khác, (3) không ai giật khóa của ai, (4) chờ
            vòng tròn. Phá một điều kiện là hết deadlock.
          </p>
          <p>
            Cách phổ biến nhất: <b>mọi thread khóa theo cùng một thứ tự</b> (ví dụ theo id tài khoản tăng dần), phá điều kiện (4). Bật{' '}
            <b>“Khóa theo cùng thứ tự”</b> trong Inputs để thấy.
          </p>
        </>
      ) : (
        <>
          <p>
            Vì cả hai thread đều khóa A trước, thread tới sau bị chặn ngay ở khóa <i>đầu tiên</i>, khi nó chưa giữ gì. Không thể có chuyện giữ
            một khóa rồi chờ khóa kia theo vòng tròn. Số dư cuối: A = {s.acct.A}, B = {s.acct.B} (tổng vẫn 800).
          </p>
          <p>Thử tắt tuỳ chọn này để thấy deadlock, hoặc chọn kịch bản counter để xem race condition.</p>
        </>
      ),
      code: s.deadlock ? 'transfer:@t2lock1,@t2lock2' : 'transfer:@' + T2_ANCH.join(',@'),
      log: s.deadlock ? log.warn('chương trình treo') : log.ok(`A=${s.acct.A} B=${s.acct.B}`),
    });
  }

  const total = Math.max(1, s.timeline.length);
  for (const f of r.frames) f.state.total = total;
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TX: Record<Tid, number> = { T1: 20, T2: 680 };
const TW = 260;
const CX = 380;
const CW = 200;

function stateTone(st: Th['state']): Tone {
  return st === 'running' ? 'ok' : st === 'blocked' ? 'danger' : st === 'done' ? 'muted' : 'kernel';
}

function ThreadBox({ id, s, prog, tone }: { id: Tid; s: S; prog: Op[]; tone: Tone }) {
  const t = s.threads[id];
  const x = TX[id];
  const running = s.cpu === id;
  const holds = Object.entries(s.locks)
    .filter(([, v]) => v.owner === id)
    .map(([k]) => (s.mode === 'deadlock' ? `lock_${k}` : 'm'));
  return (
    <>
      <Box
        x={x}
        y={48}
        w={TW}
        h={310}
        title={`Thread ${id}`}
        sub={s.mode === 'counter' ? 'worker()' : id === 'T1' ? 'chuyển A → B' : 'chuyển B → A'}
        tone={tone}
        active={running}
        dim={t.state === 'done' && !running}
      />
      <Pill x={x + TW - 12 - (t.state.length * 6.7 + 14)} y={58} text={t.state.toUpperCase()} tone={stateTone(t.state)} solid={running} />
      {s.mode === 'counter' ? (
        <>
          <Label x={x + 16} y={107} size={18} mono weight={700}>
            eax = {t.reg ?? '–'}
          </Label>
          {!running && t.reg !== null && (
            <Label x={x + 140} y={106} size={12} tone="muted">
              (cất trong TCB)
            </Label>
          )}
        </>
      ) : (
        <Label x={x + 16} y={106} size={13} tone={t.waitFor ? 'danger' : 'muted'}>
          giữ: {holds.length ? holds.join(', ') : '(không)'}
          {t.waitFor ? ` · chờ: lock_${t.waitFor}` : ''}
        </Label>
      )}
      <line x1={x + 12} x2={x + TW - 12} y1={118} y2={118} style={{ stroke: 'var(--line-2)', strokeDasharray: '3 4' }} />
      {prog.map((op, i) => {
        const y = 140 + i * 22;
        const cur = i === t.pc && t.state !== 'done';
        const done = i < t.pc;
        const sep = i > 0 && op.iter !== prog[i - 1].iter;
        return (
          <g key={i}>
            {sep && <line x1={x + 30} x2={x + TW - 20} y1={y - 15} y2={y - 15} style={{ stroke: 'var(--line-2)', strokeDasharray: '2 4' }} />}
            {cur && (
              <rect
                x={x + 10}
                y={y - 14}
                width={TW - 20}
                height={20}
                rx={4}
                className={`tone-${t.state === 'blocked' ? 'danger' : tone}`}
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }}
              />
            )}
            <text x={x + 18} y={y} fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
              {cur ? '▶' : done ? '✓' : ''}
            </text>
            <text
              x={x + 36}
              y={y}
              fontSize={12}
              className="mono"
              fontWeight={cur ? 700 : 400}
              style={{ fill: done ? 'var(--muted)' : 'var(--text)' }}
            >
              {op.text}
            </text>
            {s.mode === 'counter' && (i === 0 || sep) && (
              <text x={x + TW - 16} y={y} fontSize={11} textAnchor="end" className="mono" style={{ fill: 'var(--muted)' }}>
                i={op.iter}
              </text>
            )}
          </g>
        );
      })}
    </>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const scenario = String(inputs.scenario ?? 'race');
  const mutex = Boolean(inputs.mutex ?? false);
  const same = Boolean(inputs.order ?? false);
  const prog = programs(scenario, mutex, same);
  const dl = s.mode === 'deadlock';
  const tTone: Record<Tid, Tone> = { T1: 'app', T2: 'net' };
  const cellW = Math.min(40, 860 / s.total);

  const lockBox = (name: string, y: number, title: string, sub: string, dim?: boolean) => {
    const L = s.locks[name];
    return (
      <Box x={CX} y={y} w={CW} h={120} title={title} sub={sub} tone="dns" dim={dim} active={!!L?.owner}>
        {L && (
          <>
            <text x={12} y={70} fontSize={14}>
              giữ bởi:{' '}
              <tspan fontWeight={700} style={{ fill: L.owner ? `var(--c-${tTone[L.owner]})` : 'var(--muted)' }}>
                {L.owner ?? '(tự do)'}
              </tspan>
            </text>
            <text x={12} y={96} fontSize={14}>
              hàng chờ:{' '}
              <tspan fontWeight={700} style={{ fill: L.waiters.length ? 'var(--c-danger)' : 'var(--muted)' }}>
                {L.waiters.length ? L.waiters.join(', ') : '(trống)'}
              </tspan>
            </text>
          </>
        )}
      </Box>
    );
  };

  // Mũi tên giữ / chờ (deadlock)
  const lockY: Record<string, number> = { A: 108, B: 258 };
  const edgeX = (id: Tid) => (id === 'T1' ? TX.T1 + TW : TX.T2);
  const lockEdge = (id: Tid) => (id === 'T1' ? CX : CX + CW);

  return (
    <Stage label="Thread, race condition và mutex">
      <Label x={20} y={30} size={18} weight={700}>
        {dl ? `Hai khóa · ${same ? 'cùng thứ tự' : 'ngược thứ tự'}` : `counter++ · ${mutex ? 'có mutex' : 'không mutex'}`}
      </Label>
      <Label x={940} y={30} size={16} weight={700} anchor="end" tone={s.deadlock ? 'danger' : s.cpu ? tTone[s.cpu] : 'muted'}>
        {s.deadlock ? 'CPU rảnh · chương trình treo' : `CPU (1 lõi): ${s.cpu ?? '—'}`}
      </Label>

      <ThreadBox id="T1" s={s} prog={prog.T1} tone={tTone.T1} />
      <ThreadBox id="T2" s={s} prog={prog.T2} tone={tTone.T2} />

      {!dl ? (
        <>
          <Box x={CX} y={48} w={CW} h={120} title="RAM" sub="bộ nhớ dùng chung" tone="hw" active={!!s.flow}>
            <text x={CW / 2} y={86} textAnchor="middle" fontSize={22} fontWeight={700} className="mono">
              counter = {s.counter}
            </text>
            <text x={CW / 2} y={108} textAnchor="middle" fontSize={13} style={{ fill: s.lost ? 'var(--c-danger)' : 'var(--muted)' }}>
              {s.stores} lần STORE · mất {s.lost}
            </text>
          </Box>
          {lockBox('m', 196, 'mutex m', mutex ? 'lock / unlock' : '(không dùng)', !mutex)}
          {s.flow && (
            <Wire
              from={s.flow.dir === 'load' ? [s.flow.th === 'T1' ? CX : CX + CW, 108] : [edgeX(s.flow.th), 84]}
              to={s.flow.dir === 'load' ? [edgeX(s.flow.th), 84] : [s.flow.th === 'T1' ? CX : CX + CW, 108]}
              tone={s.flow.dir === 'load' ? 'hw' : 'app'}
              arrow="end"
              active
              label={`${s.flow.dir === 'load' ? 'đọc' : 'ghi'} ${s.flow.val}`}
            />
          )}
          {mutex &&
            (['T1', 'T2'] as Tid[]).map((id) => {
              const L = s.locks.m;
              if (L.owner === id)
                return <Wire key={id} from={[lockEdge(id), 256]} to={[edgeX(id), 256]} tone="dns" arrow="end" label="giữ" />;
              if (L.waiters.includes(id))
                return <Wire key={id} from={[edgeX(id), 290]} to={[lockEdge(id), 290]} tone="danger" arrow="end" dashed label="chờ" />;
              return null;
            })}
        </>
      ) : (
        <>
          {lockBox('A', 48, 'lock_A', 'khóa tài khoản A')}
          {lockBox('B', 198, 'lock_B', 'khóa tài khoản B')}
          {(['T1', 'T2'] as Tid[]).flatMap((id) =>
            (['A', 'B'] as const).map((k) => {
              const L = s.locks[k];
              const dy = id === 'T1' ? -14 : 14;
              if (L.owner === id)
                return (
                  <Wire
                    key={id + k}
                    from={[lockEdge(id), lockY[k] + dy]}
                    to={[edgeX(id), lockY[k] + dy]}
                    tone="dns"
                    arrow="end"
                    label="giữ"
                    active={s.deadlock}
                  />
                );
              if (L.waiters.includes(id))
                return (
                  <Wire
                    key={id + k}
                    from={[edgeX(id), lockY[k] + dy + 16]}
                    to={[lockEdge(id), lockY[k] + dy + 16]}
                    tone="danger"
                    arrow="end"
                    dashed
                    active={s.deadlock}
                    label="chờ"
                  />
                );
              return null;
            }),
          )}
          <text x={CX + CW / 2} y={346} textAnchor="middle" fontSize={15} className="mono">
            A = {s.acct.A} · B = {s.acct.B}
          </text>
        </>
      )}

      {/* Dòng thời gian */}
      <Label x={20} y={386} size={13} weight={600}>
        Thứ tự CPU thực thi (mỗi ô là một lệnh; ✗ = bị chặn)
      </Label>
      {(['T1', 'T2'] as Tid[]).map((id, li) => (
        <g key={id}>
          <Label x={22} y={416 + li * 38} size={13} mono weight={700} tone={tTone[id]}>
            {id}
          </Label>
          <rect
            x={60}
            y={398 + li * 38}
            width={880}
            height={30}
            rx={6}
            style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '4 4' }}
          />
        </g>
      ))}
      {s.timeline.map((c, i) => {
        const li = c.th === 'T1' ? 0 : 1;
        const x = 64 + i * cellW;
        return (
          <g key={i} className={`tone-${c.bad ? 'danger' : tTone[c.th]}`}>
            <rect
              x={x}
              y={401 + li * 38}
              width={cellW - 3}
              height={24}
              rx={4}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: i === s.timeline.length - 1 ? 2.5 : 1.2 }}
            />
            <text x={x + (cellW - 3) / 2} y={417 + li * 38} textAnchor="middle" fontSize={10.5} fontWeight={700} className="mono">
              {c.short}
            </text>
          </g>
        );
      })}
      <Label x={480} y={510} anchor="middle" size={12} tone="muted">
        {dl
          ? 'LA/LB = lock(lock_A/B) · W = chuyển tiền · UA/UB = unlock'
          : 'L = LOAD · A = ADD · S = STORE · LK = lock(m) · UL = unlock(m)'}
      </Label>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Thread là gì, và vì sao lại rắc rối?</h2>
      <p>
        Một tiến trình có thể có nhiều <b>thread</b>. Các thread dùng chung bộ nhớ (biến toàn cục, heap, file đang mở) nhưng mỗi thread có{' '}
        <b>thanh ghi, program counter và stack riêng</b>. Dùng chung bộ nhớ là ưu điểm (trao đổi dữ liệu không tốn gì) và cũng là nguồn gốc của
        mọi rắc rối: hai thread có thể sửa cùng một biến cùng lúc.
      </p>

      <h2>Tiến trình hay thread?</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Tiến trình</th>
            <th>Thread</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Bộ nhớ</td>
            <td>Không gian địa chỉ riêng (page table riêng)</td>
            <td>Chung heap, biến toàn cục, fd; stack riêng</td>
          </tr>
          <tr>
            <td>Trao đổi dữ liệu</td>
            <td>Pipe/socket thường cần copy/serialize; shared memory đọc trực tiếp nhưng vẫn phải đồng bộ</td>
            <td>Đọc thẳng biến chung: rẻ nhưng phải đồng bộ</td>
          </tr>
          <tr>
            <td>Một bên crash</td>
            <td>Chỉ chết tiến trình đó</td>
            <td>Segfault ở một thread giết cả tiến trình</td>
          </tr>
          <tr>
            <td>Chi phí tạo / chuyển</td>
            <td>Đắt hơn: <code>fork</code>, đổi page table, TLB có thể bị xoá</td>
            <td>Rẻ hơn, nhưng vẫn tốn (xem phần thread pool)</td>
          </tr>
          <tr>
            <td>Ví dụ</td>
            <td>PostgreSQL (1 tiến trình/kết nối), nginx worker, Node cluster/PM2</td>
            <td>Tomcat/Spring, MySQL (1 thread/kết nối), Go runtime</td>
          </tr>
        </tbody>
      </table>
      <p>
        Trên Linux cả hai đều là <i>task</i> tạo bằng <code>clone()</code>; khác nhau ở chỗ có chia sẻ bộ nhớ (<code>CLONE_VM</code>) hay
        không. Chọn tiến trình khi cần cô lập lỗi hoặc tận dụng nhiều lõi cho runtime đơn luồng (Node, Python có GIL); chọn thread khi cần chia
        sẻ nhiều dữ liệu trong bộ nhớ và chấp nhận cái giá đồng bộ. Xem thêm <a href="#/lesson/virtual-memory">Bộ nhớ ảo</a>.
      </p>

      <h2>Race condition</h2>
      <p>
        <code>counter++</code> là 3 lệnh máy: LOAD, ADD, STORE. OS (hoặc lõi CPU khác trên máy nhiều lõi) có thể chen vào giữa bất kỳ hai lệnh
        nào. Nếu hai thread cùng LOAD trước khi bên nào STORE, một lần cộng sẽ bị ghi đè: <b>lost update</b>.
      </p>
      <table>
        <thead>
          <tr>
            <th>Bước</th>
            <th>T1</th>
            <th>T2</th>
            <th>counter (RAM)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>1</td>
            <td>LOAD → eax=0</td>
            <td></td>
            <td>0</td>
          </tr>
          <tr>
            <td>2</td>
            <td></td>
            <td>LOAD → eax=0</td>
            <td>0</td>
          </tr>
          <tr>
            <td>3</td>
            <td></td>
            <td>ADD, STORE</td>
            <td>1</td>
          </tr>
          <tr>
            <td>4</td>
            <td>ADD, STORE</td>
            <td></td>
            <td>
              <b>1</b> (lẽ ra 2)
            </td>
          </tr>
        </tbody>
      </table>
      <p>
        Lỗi này phụ thuộc thời điểm, nên chạy thử 100 lần đều đúng rồi lần 101 sai. Thêm <code>printf</code> để debug còn có thể làm lỗi biến
        mất (vì đổi nhịp chạy). Người ta gọi đó là <i>heisenbug</i>.
      </p>

      <h2>Mutex: chỉ một thread trong vùng găng</h2>
      <p>
        Đoạn code đọc-sửa-ghi dữ liệu dùng chung gọi là <b>vùng găng</b> (critical section). Mutex bảo đảm tại mỗi thời điểm chỉ một thread ở
        trong đó: thread tới sau gọi <code>lock()</code> sẽ bị kernel cho <b>ngủ</b> tới khi chủ khóa gọi <code>unlock()</code>. Bên trong, mutex
        dùng lệnh nguyên tử của CPU (như <code>lock cmpxchg</code> trên x86) để tự nó không bị race; trên Linux, khi không có tranh chấp nó còn
        không cần vào kernel (futex).
      </p>
      <p>
        Với một biến đếm đơn giản, lệnh nguyên tử (<code>atomic_fetch_add</code>, <code>AtomicInteger</code>) rẻ hơn mutex. Mutex cần khi vùng
        găng gồm nhiều thao tác phải đi cùng nhau, như chuyển tiền giữa hai tài khoản.
      </p>
      <pre>
        <code>{`// Cách 1: mutex (bảo vệ được cả đoạn nhiều thao tác)
pthread_mutex_lock(&m);  counter++;  pthread_mutex_unlock(&m);

// Cách 2: atomic (x86 sinh ra 1 lệnh "lock xadd", không cần ngủ)
#include <stdatomic.h>
atomic_int counter = 0;
atomic_fetch_add(&counter, 1);

// Cách 3: mỗi thread đếm biến riêng, cuối cùng cộng lại
//         (không tranh chấp gì cả, nhanh nhất khi đếm rất nhiều)`}</code>
      </pre>
      <p>
        <code>volatile</code> <b>không</b> sửa được race: nó chỉ bắt compiler đọc lại RAM mỗi lần, không làm đọc-sửa-ghi thành nguyên tử. Mutex
        và atomic còn đảm bảo <i>khả năng nhìn thấy</i> (memory ordering): giá trị ghi trước <code>unlock</code> chắc chắn được thread sau{' '}
        <code>lock</code> thấy.
      </p>
      <p>
        Mutex trên Linux (futex) thường <b>quay chờ</b> (spin) một chút trước khi ngủ, vì nếu chủ khóa sắp nhả thì spin rẻ hơn một lần ngủ và
        thức dậy. Khóa giữ càng ngắn càng tốt: đừng bao giờ gọi mạng, DB hay ghi file khi đang giữ mutex.
      </p>

      <h2>Thread pool và cái giá của context switch</h2>
      <p>
        Mỗi thread có stack riêng (mặc định 8 MB bộ nhớ ảo trên Linux, Java ~1 MB), tạo mới tốn cỡ chục micro giây. Một lần context switch
        trực tiếp tốn cỡ 1–5 µs, nhưng cái giá thật lớn hơn: cache L1/L2 và TLB của thread mới bị “nguội”. Server tạo một thread cho mỗi request
        với hàng nghìn kết nối sẽ tốn nhiều CPU cho việc chuyển qua lại và bộ nhớ cho stack.
      </p>
      <p>
        Vì vậy server dùng <b>thread pool</b>: một số thread cố định lấy việc từ hàng đợi. Cỡ pool gợi ý:
      </p>
      <ul>
        <li>
          Việc nặng CPU: ≈ số lõi. Thêm thread chỉ thêm context switch.
        </li>
        <li>
          Việc chờ I/O (gọi DB, HTTP): ≈ số lõi × (1 + thời gian chờ / thời gian tính). Ví dụ 8 lõi, mỗi request chờ 90 ms và tính 10 ms →
          khoảng 80 thread.
        </li>
        <li>
          Pool không được lớn hơn tài nguyên phía sau: 200 thread Tomcat dùng chung pool 10 kết nối DB thì 190 thread chỉ đứng chờ (bài{' '}
          <a href="#/lesson/connection-pool">Connection pool</a>). Hàng đợi của pool nên có giới hạn để quá tải thì từ chối sớm thay vì
          latency tăng vô hạn.
        </li>
      </ul>
      <p>
        Thread đang chờ I/O (read socket, chờ khóa) ở trạng thái BLOCKED: không tốn CPU. Đó là lý do event loop (một thread +{' '}
        <code>epoll</code>) phục vụ được hàng nghìn kết nối mà không cần hàng nghìn thread (bài <a href="#/lesson/event-loop">Event loop</a>).
      </p>

      <h2>Deadlock</h2>
      <p>Deadlock cần đồng thời bốn điều kiện sau. Với tài nguyên có nhiều bản sao, riêng việc thấy các điều kiện này chưa đủ kết luận đã deadlock:</p>
      <ol>
        <li>Loại trừ lẫn nhau: khóa chỉ một thread giữ.</li>
        <li>Giữ và chờ: đang giữ khóa này vẫn đi xin khóa khác.</li>
        <li>Không giành lại: không ai ép được chủ khóa nhả ra.</li>
        <li>Chờ vòng tròn: T1 chờ T2, T2 chờ T1.</li>
      </ol>
      <p>
        Cách sửa thực tế: <b>khóa theo thứ tự cố định</b> (phá điều kiện 4), dùng <code>trylock</code>/timeout rồi nhả hết và thử lại (phá
        điều kiện 2), hoặc thiết kế để mỗi thao tác chỉ cần một khóa.
      </p>

      <h2>Liên hệ backend</h2>
      <ul>
        <li>
          Node.js chạy JavaScript trên một thread nên không có race kiểu LOAD/ADD/STORE, nhưng vẫn có race ở mức <code>await</code>: đọc số dư,{' '}
          <code>await</code> gọi DB, rồi ghi lại. Hai request xen kẽ đúng như hai thread ở đây (bài{' '}
          <a href="#/lesson/event-loop">JS event loop</a>).
        </li>
        <li>
          Trong database, cùng hiện tượng gọi là lost update; cách chữa là <code>UPDATE … SET n = n + 1</code> (nguyên tử),{' '}
          <code>SELECT … FOR UPDATE</code> (khóa dòng) hoặc mức cô lập cao hơn (bài <a href="#/lesson/mvcc">MVCC</a>,{' '}
          <a href="#/lesson/write-skew">Write skew</a>). Database cũng gặp deadlock và tự phát hiện vòng chờ rồi huỷ một giao dịch (PostgreSQL
          kiểm tra sau <code>deadlock_timeout</code> = 1 s, báo <code>deadlock detected</code>); app phải bắt lỗi đó và thử lại. Cách phòng giống
          hệt ở đây: cập nhật các dòng theo cùng thứ tự (ví dụ theo id tăng dần).
        </li>
        <li>
          Khi nhiều instance của service cùng sửa một tài nguyên, mutex trong bộ nhớ không còn tác dụng: cần khóa ở DB hoặc khóa phân tán (bài{' '}
          <a href="#/lesson/distributed-lock">Distributed lock</a>).
        </li>
      </ul>
      <pre>
        <code>{`# Bắt race condition trong C/C++/Go
gcc -fsanitize=thread -g counter.c -o counter && ./counter
go run -race main.go

# Tiến trình có bao nhiêu thread, thread nào đang ăn CPU
ps -eLf | grep <tên>              # mỗi dòng một thread (cột LWP)
top -H -p <pid>                   # hoặc htop, nhấn H để hiện thread
grep -E 'Threads|ctxt_switches' /proc/<pid>/status

# Context switch toàn máy (cột cs) và theo từng thread
vmstat 1
pidstat -w -t -p <pid> 1          # cswch/s (tự nhường: chờ I/O, khóa), nvcswch/s (bị giành CPU)
perf stat -e context-switches,cpu-migrations -p <pid> sleep 10

# Thread tranh khóa: thấy futex(FUTEX_WAIT) liên tục
strace -f -e trace=futex -p <pid>

# Chương trình bị treo? Xem mỗi thread đang chờ gì
gdb -p <pid> -batch -ex "thread apply all bt"
jstack <pid>          # Java: in ra "Found one Java-level deadlock"`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'threads-sync',
  section: 'os',
  order: 204,
  level: 'Fresher',
  title: 'Thread, race condition & mutex',
  short: 'Thread & đồng bộ',
  summary: 'Hai thread cùng tăng một biến đếm và mất cập nhật. Xem vì sao, rồi sửa bằng mutex.',
  code: [
    { name: 'counter', lang: 'go', source: '', variants: COUNTER, caption: 'Hai thread cùng tăng counter' },
    { name: 'counter.s', lang: 'text', source: COUNTER_S, caption: 'counter++ thật ra là 3 lệnh máy' },
    { name: 'transfer', lang: 'go', source: '', variants: TRANSFER, caption: 'Kịch bản deadlock: hai khóa' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'race', label: 'counter++: OS ngắt giữa chừng' },
        { value: 'lucky', label: 'counter++: chạy lần lượt (may mắn)' },
        { value: 'deadlock', label: 'Hai khóa: deadlock' },
      ],
    },
    { key: 'mutex', label: 'Dùng mutex', type: 'toggle', hint: 'Cho kịch bản counter++' },
    { key: 'order', label: 'Khóa theo cùng thứ tự', type: 'toggle', hint: 'Cho kịch bản deadlock: cách sửa' },
  ],
  defaults: { scenario: 'race', mutex: false, order: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Thread T1' },
    { tone: 'net', label: 'Thread T2' },
    { tone: 'hw', label: 'RAM dùng chung' },
    { tone: 'dns', label: 'Mutex / khóa' },
    { tone: 'danger', label: 'Bị chặn / mất cập nhật' },
  ],
};

export default lesson;
