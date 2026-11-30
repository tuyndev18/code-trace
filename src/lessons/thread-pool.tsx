import type { ReactNode } from 'react';
import type { CodeFile, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Slots, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Model = 'pool' | 'per-request';
type Task = 'io' | 'cpu';
type Phase = 'idle' | 'ready' | 'run' | 'io';

interface Th {
  name: string;
  slot: number;
  req: string | null;
  phase: Phase;
  cpuLeft: number;
  ioLeft: number;
}

interface Cell {
  th: (string | null)[];
  sw: boolean[];
  starved: boolean;
}

interface S {
  t: number;
  threads: Th[];
  queue: string[];
  arrivals: string[];
  rejected: string[];
  done: number;
  latSum: number;
  latMax: number;
  switches: number;
  peak: number;
  timeline: Cell[];
  total: number;
  hl: string[];
  phaseNote: string;
}

const CORES = 2;
const QCAP = 4;
const ARRIVE_TICKS = 8; // 2 request mỗi tick, 8 tick → 16 request
const TICK_MS = 10;
const MAX_TICKS = 26;

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'server.go',
    source: `// server.go: N worker goroutine + hàng đợi (channel) có giới hạn
var jobs = make(chan *Request, 4) // hàng đợi CÓ giới hạn: 4 chỗ «pool»

func startPool(n int) { «pool»
	for range n { // N worker sống lâu, cố định «pool»
		go func() { for req := range jobs { handle(req) } }() «pool»
	}
}

func onRequest(req *Request) {
	select {
	case jobs <- req: // chỉ xếp việc, trả về ngay «submit»
	default: // hàng đợi đầy «reject»
		req.Reply(503, "Retry-After: 1") // từ chối sớm «reject»
	}
}

func handle(req *Request) { «handle»
	body := render(req)    // CPU «handle,cpu»
	db.Query("SELECT ...") // I/O: worker bị giữ (OS thread thì Go trả cho goroutine khác) «handle,io»
	req.Reply(200, body) «handle»
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: N worker_threads cố định + hàng đợi có giới hạn (piscina)
import Piscina from "piscina";

const pool = new Piscina({ «pool»
  filename: new URL("./handle.js", import.meta.url).href, «pool»
  minThreads: N, maxThreads: N,          // core = max = N thread «pool»
  maxQueue: 4,                           // hàng đợi CÓ giới hạn; đầy → run() bị reject «pool»
}); «pool»

export async function onRequest(req: IncomingMessage, res: ServerResponse) {
  try {
    const body = await pool.run({ url: req.url }); // xếp việc cho worker rồi chờ kết quả «submit»
    res.writeHead(200).end(body);
  } catch {                                       // hàng đợi đầy «reject»
    res.writeHead(503, { "Retry-After": "1" }).end(); // từ chối sớm «reject»
  }
}

// handle.ts: chạy trong worker thread (mặc định mỗi worker 1 task)
export default async function handle(job: { url: string }) { «handle»
  const body = render(job);              // CPU «handle,cpu»
  await db.query("SELECT ...");          // I/O: worker chờ nhưng vẫn bị giữ «handle,io»
  return body; «handle»
}
`,
  },
  java: {
    file: 'Server.java',
    source: `// Server.java: mỗi request là một task cho pool
ExecutorService pool = new ThreadPoolExecutor( «pool»
    N, N,                                  // core = max = N thread «pool»
    0L, TimeUnit.MILLISECONDS, «pool»
    new ArrayBlockingQueue<>(4),           // hàng đợi CÓ giới hạn «pool»
    new ThreadPoolExecutor.AbortPolicy()); // đầy → ném exception «pool»

void onRequest(Request req) {
    try {
        pool.execute(() -> handle(req));   // chỉ xếp việc, trả về ngay «submit»
    } catch (RejectedExecutionException e) { «reject»
        req.reply(503, "Retry-After: 1");  // từ chối sớm «reject»
    }
}

void handle(Request req) { «handle»
    byte[] body = render(req);             // CPU «handle,cpu»
    db.query("SELECT ...");                // I/O: thread ngủ nhưng vẫn bị giữ «handle,io»
    req.reply(200, body); «handle»
}
`,
  },
  csharp: {
    file: 'Server.cs',
    source: `// Server.cs: N worker + hàng đợi Channel<T> có giới hạn
var queue = Channel.CreateBounded<Request>(4);     // hàng đợi CÓ giới hạn: 4 chỗ «pool»
for (var i = 0; i < n; i++)                        // N worker sống lâu, cố định «pool»
    _ = Task.Run(async () => «pool»
    {
        await foreach (var req in queue.Reader.ReadAllAsync()) await Handle(req); «pool»
    });

void OnRequest(Request req)
{
    if (!queue.Writer.TryWrite(req))               // chỉ xếp việc, trả về ngay; false = đầy «submit»
        req.Reply(503, "Retry-After: 1");          // từ chối sớm «reject»
}

async Task Handle(Request req) «handle»
{
    var body = Render(req);                        // CPU «handle,cpu»
    await db.QueryAsync("SELECT ...");             // I/O: worker bị giữ (thread thì trả về ThreadPool) «handle,io»
    await req.ReplyAsync(200, body); «handle»
}
`,
  },
  rust: {
    file: 'server.rs',
    source: `// server.rs: N thread cố định + hàng đợi có giới hạn (crossbeam-channel)
fn start_pool(n: usize) -> Sender<Request> { «pool»
    let (tx, rx) = bounded::<Request>(4);         // hàng đợi CÓ giới hạn: 4 chỗ «pool»
    for _ in 0..n {                               // N thread sống lâu, cố định «pool»
        let rx = rx.clone();
        thread::spawn(move || for req in rx { handle(req) }); «pool»
    }
    tx
}

fn on_request(pool: &Sender<Request>, req: Request) {
    if let Err(TrySendError::Full(req)) = pool.try_send(req) { // chỉ xếp việc, trả về ngay «submit»
        req.reply(503, "Retry-After: 1");          // đầy → từ chối sớm «reject»
    }
}

fn handle(req: Request) { «handle»
    let body = render(&req);                      // CPU «handle,cpu»
    db.query("SELECT ...");                       // I/O: thread ngủ nhưng vẫn bị giữ «handle,io»
    req.reply(200, body); «handle»
}
`,
  },
};

const PER_REQ: CodeFile['variants'] = {
  go: {
    file: 'per_request.go',
    source: `// per_request.go: cách ngây thơ, mỗi request một goroutine mới (net/http cũng làm vậy)
func onRequest(req *Request) { «spawn»
	go handle(req) // goroutine rẻ (stack vài KB), nhưng vẫn không có trần «spawn,thread»
} // không giới hạn, không hàng đợi, không từ chối: mọi goroutine cùng đè xuống DB «spawn»
`,
  },
  node: {
    file: 'per-request.ts',
    source: `// per-request.ts: cách ngây thơ, mỗi request một worker thread mới
import { Worker } from "node:worker_threads";

export function onRequest(req: IncomingMessage) { «spawn»
  new Worker(new URL("./handle.js", import.meta.url), { workerData: { url: req.url } }); // thread + V8 isolate mới, vài MB «spawn,thread»
} // không giới hạn số thread, không hàng đợi, không từ chối «spawn»
`,
  },
  java: {
    file: 'PerRequest.java',
    source: `// PerRequest.java: cách ngây thơ, mỗi request một thread mới
void onRequest(Request req) { «spawn»
    Thread t = new Thread(() -> handle(req));  // ~1 MB stack, vài chục µs «spawn,thread»
    t.start();                                 // không giới hạn số thread «spawn»
}                                              // không hàng đợi, không từ chối
`,
  },
  csharp: {
    file: 'PerRequest.cs',
    source: `// PerRequest.cs: cách ngây thơ, mỗi request một thread mới
void OnRequest(Request req) «spawn»
{
    var t = new Thread(() => Handle(req));     // ~1 MB stack, vài chục µs «spawn,thread»
    t.Start();                                 // không giới hạn số thread «spawn»
}                                              // không hàng đợi, không từ chối
`,
  },
  rust: {
    file: 'per_request.rs',
    source: `// per_request.rs: cách ngây thơ, mỗi request một thread mới
fn on_request(req: Request) { «spawn»
    thread::spawn(move || handle(req));        // stack mặc định 2 MB, vài chục µs «spawn,thread»
}                                              // không giới hạn, không hàng đợi, không từ chối «spawn»
`,
  },
};

const EXECUTOR_TXT = `execute(task):                       # pool có giới hạn (theo ThreadPoolExecutor)
  if số worker < core:   tạo worker mới chạy task
  elif queue.offer(task): xếp hàng, worker rảnh sẽ take() ngay
  elif số worker < max:  tạo thêm worker
  else:                  reject(task)  # Abort / CallerRuns / Discard

worker (mỗi thread trong pool):
  loop:
    task = queue.take()  # hết việc → ngủ trên hàng đợi
    task.run()           # chạy CPU hoặc chờ I/O: thread bị giữ suốt
`;

/* ---------------- Mô phỏng ---------------- */

function build(inputs: Record<string, unknown>) {
  const model: Model = String(inputs.model ?? 'pool') === 'per-request' ? 'per-request' : 'pool';
  const task: Task = String(inputs.task ?? 'io') === 'cpu' ? 'cpu' : 'io';
  const N = Math.max(1, Math.min(8, Number(inputs.size ?? 4) || 4));
  const pool = model === 'pool';
  const CPU_T = task === 'cpu' ? 2 : 1;
  const IO_T = task === 'cpu' ? 0 : 3;
  const holdMs = (CPU_T + IO_T) * TICK_MS;

  const r = recorder<S>({
    t: 0,
    threads: pool
      ? Array.from({ length: N }, (_, i) => ({ name: `W${i + 1}`, slot: i, req: null, phase: 'idle' as Phase, cpuLeft: 0, ioLeft: 0 }))
      : [],
    queue: [],
    arrivals: [],
    rejected: [],
    done: 0,
    latSum: 0,
    latMax: 0,
    switches: 0,
    peak: pool ? N : 0,
    timeline: [],
    total: 1,
    hl: [],
    phaseNote: '',
  });
  const s = r.state;
  const arriveAt = new Map<string, number>();
  const rr: string[] = []; // hàng đợi round-robin của bộ lập lịch (tên thread)
  const coreLast: (string | null)[] = Array(CORES).fill(null);
  let nextReq = 1;
  let nextThread = 1;
  const seen = { queue: false, reject: false, starve: false, sw: false, many: false, done: false };

  /* ---------- Mở đầu ---------- */
  r.step({
    title: `Server 2 lõi CPU, một đợt 16 request`,
    note: (
      <>
        <p>
          Một API chạy trên máy <b>2 lõi CPU</b>. Trong 80 ms, cứ mỗi 10 ms có <b>2 request</b> tới (200 request/giây), tổng cộng 16 request. Mỗi
          bước của mô phỏng là <b>10 ms</b>.
        </p>
        <p>
          {pool ? (
            <>
              Server dùng <b>thread pool cố định N = {N}</b> worker và một <b>hàng đợi có giới hạn 4 chỗ</b>. Hàng đợi đầy thì request bị từ chối
              ngay bằng 503.
            </>
          ) : (
            <>
              Server dùng mô hình <b>thread-per-request</b>: mỗi request tới là một thread mới (<code>new Thread</code>,{' '}
              <code>thread::spawn</code>, <code>go</code>…). Không có hàng đợi, không có giới hạn,
              không bao giờ từ chối.
            </>
          )}
        </p>
      </>
    ),
    code: pool ? 'server:@pool' : 'per-request:@spawn',
    log: log.app(pool ? `pool(N=${N}, queue=4, đầy → 503)` : 'thread mới cho mỗi request'),
  });

  r.step({
    title: task === 'io' ? 'Mỗi request: 10 ms CPU + 30 ms chờ database' : 'Mỗi request: 20 ms tính toán thuần CPU',
    note: (
      <>
        {task === 'io' ? (
          <p>
            Request kiểu API thông thường: <b>10 ms CPU</b> để parse và render, rồi <b>30 ms chờ DB</b>. Trong 30 ms đó thread <b>ngủ</b> (không
            tốn CPU) nhưng vẫn <b>bị giữ</b>: nó không thể nhận request khác. Tổng cộng một request giữ một thread {holdMs} ms.
          </p>
        ) : (
          <p>
            Request kiểu tính toán (resize ảnh, nén, mã hoá, tính báo cáo): <b>20 ms CPU</b>, không chờ gì. Một thread chỉ tiến lên được khi nó
            đang thật sự chạy trên một lõi.
          </p>
        )}
        <p className="muted">
          Mô phỏng rút gọn: lát thời gian (time slice) của bộ lập lịch = 10 ms, chi phí tạo thread và chi phí context switch không được cộng vào
          thời gian, chỉ được đếm.
        </p>
      </>
    ),
    code: task === 'io' ? 'server:@handle' : 'server:@cpu',
  });

  r.step({
    title: pool ? 'Executor làm gì khi nhận một task' : 'Thread-per-request: đơn giản nhưng không có phanh',
    note: pool ? (
      <>
        <p>
          Gửi task vào pool (<code>execute()</code> ở Java, gửi vào channel ở Go/C#/Rust, <code>run()</code> của piscina) không chạy
          task, nó chỉ <b>giao việc</b>: worker nào rảnh thì nhận ngay; hết worker rảnh thì xếp vào hàng
          đợi; hàng đợi đầy thì gọi <b>rejection policy</b>. Các worker là thread sống lâu, xong việc này lại lấy việc tiếp từ hàng đợi, nên
          không tốn chi phí tạo và huỷ thread cho mỗi request.
        </p>
        <p className="muted">Mô phỏng giả sử N worker đã được tạo sẵn từ lúc khởi động (prestartAllCoreThreads).</p>
      </>
    ) : (
      <>
        <p>
          Mỗi thread mới tốn một stack (Java mặc định 1 MB không gian ảo, Linux pthread 8 MB), một <code>task_struct</code> trong kernel, và vài
          chục micro giây để tạo. Với 16 request thì không sao. Vấn đề là <b>không có giới hạn</b>: một đợt 10.000 request đồng thời nghĩa là
          10.000 thread tranh nhau 2 lõi.
        </p>
        <p className="muted">
          Goroutine (Go) và virtual thread (Java 21) rẻ hơn nhiều (stack vài KB, không cần một thread OS cho mỗi cái), nhưng không có trần thì
          vẫn đè sập DB hoặc cạn bộ nhớ.
        </p>
      </>
    ),
    code: pool ? 'executor.txt:1-5' : 'per-request:@spawn',
  });

  /* ---------- Chạy từng tick ---------- */
  const thByName = (n: string) => s.threads.find((t) => t.name === n)!;
  const freeSlot = () => {
    const used = new Set(s.threads.map((t) => t.slot));
    let i = 0;
    while (used.has(i)) i++;
    return i;
  };
  const startOn = (th: Th, req: string) => {
    th.req = req;
    th.phase = 'ready';
    th.cpuLeft = CPU_T;
    th.ioLeft = IO_T;
    rr.push(th.name);
  };

  let t = 0;
  while (t < MAX_TICKS) {
    t += 1;
    s.t = t;
    const notes: ReactNode[] = [];
    const logs: LogEntry[] = [];
    let code = pool ? 'server:@submit' : 'per-request:@thread';

    /* 1. request tới */
    const arr: string[] = [];
    if (t <= ARRIVE_TICKS)
      for (let k = 0; k < 2; k++) {
        const id = `R${nextReq++}`;
        arr.push(id);
        arriveAt.set(id, t);
      }
    s.arrivals = arr;
    const assigned: string[] = [];
    const queued: string[] = [];
    const rejected: string[] = [];
    for (const id of arr) {
      if (pool) {
        const idle = s.threads.find((w) => w.phase === 'idle');
        if (idle) {
          startOn(idle, id);
          assigned.push(`${id}→${idle.name}`);
        } else if (s.queue.length < QCAP) {
          s.queue.push(id);
          queued.push(id);
        } else {
          s.rejected.push(id);
          rejected.push(id);
        }
      } else {
        const th: Th = { name: `T${nextThread++}`, slot: freeSlot(), req: null, phase: 'idle', cpuLeft: 0, ioLeft: 0 };
        s.threads.push(th);
        startOn(th, id);
        assigned.push(`${id}→${th.name}`);
      }
    }
    s.peak = Math.max(s.peak, s.threads.length);

    /* 2. CPU: round-robin, mỗi lõi một thread */
    for (const th of s.threads) if (th.phase === 'run') th.phase = 'ready';
    const runnable = rr.filter((n) => thByName(n)?.phase === 'ready');
    const picked = runnable.slice(0, CORES);
    const cell: Cell = { th: Array(CORES).fill(null), sw: Array(CORES).fill(false), starved: false };
    // giữ thread trên lõi cũ nếu nó vẫn được chọn (giảm switch như scheduler thật)
    const order: (string | null)[] = Array(CORES).fill(null);
    const rest = [...picked];
    for (let c = 0; c < CORES; c++) {
      const i = rest.indexOf(coreLast[c] ?? '');
      if (i >= 0) {
        order[c] = rest[i];
        rest.splice(i, 1);
      }
    }
    for (let c = 0; c < CORES; c++) if (order[c] === null && rest.length) order[c] = rest.shift()!;
    let swThis = 0;
    for (let c = 0; c < CORES; c++) {
      const n = order[c];
      cell.th[c] = n;
      if (!n) continue;
      if (coreLast[c] !== null && coreLast[c] !== n) {
        cell.sw[c] = true;
        swThis++;
      }
      coreLast[c] = n;
      const th = thByName(n);
      th.phase = 'run';
      th.cpuLeft -= 1;
      rr.splice(rr.indexOf(n), 1);
      rr.push(n);
    }
    s.switches += swThis;
    const idleCores = order.filter((x) => x === null).length;
    const waitingWork = s.queue.length > 0 || rejected.length > 0;
    cell.starved = idleCores > 0 && waitingWork;
    s.timeline.push(cell);

    /* 3. I/O tiến triển (thread đã ở trạng thái io từ trước tick này) */
    for (const th of s.threads) if (th.phase === 'io') th.ioLeft -= 1;

    /* 4. Chuyển trạng thái cuối tick */
    const finished: string[] = [];
    const lat: number[] = [];
    for (const th of [...s.threads]) {
      const doneNow = (th.phase === 'run' && th.cpuLeft <= 0 && th.ioLeft <= 0) || (th.phase === 'io' && th.ioLeft <= 0);
      if (th.phase === 'run' && th.cpuLeft <= 0 && th.ioLeft > 0) {
        th.phase = 'io';
        continue;
      }
      if (!doneNow) continue;
      const req = th.req!;
      const L = (t - arriveAt.get(req)! + 1) * TICK_MS;
      finished.push(`${req} (${L} ms)`);
      lat.push(L);
      s.done += 1;
      s.latSum += L;
      s.latMax = Math.max(s.latMax, L);
      const k = rr.indexOf(th.name);
      if (k >= 0) rr.splice(k, 1);
      if (pool) {
        th.req = null;
        th.phase = 'idle';
        const next = s.queue.shift();
        if (next) startOn(th, next);
      } else {
        s.threads = s.threads.filter((x) => x !== th);
        for (let c = 0; c < CORES; c++) if (coreLast[c] === th.name) coreLast[c] = null;
      }
    }

    /* ---------- Lời giải thích của tick ---------- */
    const parts: string[] = [];
    if (arr.length) parts.push(`${arr.join(', ')} tới`);
    if (rejected.length) parts.push(`từ chối ${rejected.join(', ')}`);
    else if (queued.length) parts.push(`${queued.join(', ')} vào hàng đợi`);
    if (finished.length) parts.push(`xong ${finished.map((f) => f.split(' ')[0]).join(', ')}`);
    if (!parts.length) parts.push(picked.length ? `chạy ${picked.join(', ')}` : 'CPU rảnh');
    const title = `t = ${t * TICK_MS} ms: ${parts.join(' · ')}`;

    if (arr.length) {
      notes.push(
        <p key="arr">
          {arr.join(' và ')} tới.{' '}
          {assigned.length > 0 && (pool ? <>Worker rảnh nhận ngay: {assigned.join(', ')}. </> : <>Tạo thread mới: {assigned.join(', ')}. </>)}
          {queued.length > 0 && <>Không còn worker rảnh: {queued.join(', ')} vào hàng đợi. </>}
          {rejected.length > 0 && <>Hàng đợi đã đủ {QCAP}: {rejected.join(', ')} bị từ chối. </>}
        </p>,
      );
      if (assigned.length) logs.push(log.app(`${pool ? 'giao' : 'new Thread'}: ${assigned.join(', ')}`));
      if (queued.length) logs.push(log.os(`queue.offer: ${queued.join(', ')} (${s.queue.length}/${QCAP})`));
      if (rejected.length) logs.push(log.warn(`503: ${rejected.join(', ')}`));
    }
    notes.push(
      <p key="cpu">
        CPU: {order.map((n, c) => `lõi ${c}: ${n ?? 'rảnh'}`).join(' · ')}.
        {runnable.length > CORES && <> Có {runnable.length} thread muốn chạy nhưng chỉ có {CORES} lõi; {runnable.length - CORES} thread phải chờ tới lượt.</>}
      </p>,
    );
    if (finished.length) {
      notes.push(
        <p key="fin">
          Xong: {finished.join(', ')}. {pool ? 'Worker vừa rảnh lấy ngay việc kế tiếp trong hàng đợi (nếu có).' : 'Thread của chúng kết thúc và bị huỷ.'}
        </p>,
      );
      logs.push(log.ok(`xong ${finished.join(', ')}`));
    }

    if (queued.length && !seen.queue) {
      seen.queue = true;
      code = 'executor.txt:3';
      notes.push(
        <p key="q" className="muted">
          Hàng đợi hấp thụ đợt tăng đột biến ngắn: request chưa chạy nhưng cũng chưa bị mất. Cái giá là <b>thời gian chờ</b> cộng thẳng vào
          latency.
        </p>,
      );
    }
    if (rejected.length && !seen.reject) {
      seen.reject = true;
      code = 'server:@reject';
      notes.push(
        <p key="rj">
          <b>Rejection policy</b> chạy (Java <code>AbortPolicy</code> ném exception; Go <code>select … default</code>; C#{' '}
          <code>TryWrite</code> trả false; Rust <code>try_send</code> trả <code>Full</code>), server trả <b>503 + Retry-After</b> trong vài
          micro giây. Nghe
          có vẻ tệ, nhưng đó là <b>backpressure</b>: client biết ngay để thử lại hoặc chuyển sang instance khác, thay vì chờ 30 giây rồi timeout.
          Nếu dùng hàng đợi không giới hạn (mặc định của <code>Executors.newFixedThreadPool</code> ở Java,{' '}
          <code>Channel.CreateUnbounded</code>, <code>mpsc::channel</code>), request sẽ chất đống trong RAM, latency tăng
          mãi và cuối cùng OOM.
        </p>,
      );
    }
    if (cell.starved && !seen.starve && task === 'io') {
      seen.starve = true;
      code = 'server:@io';
      notes.push(
        <p key="st">
          ⚠ <b>Pool cạn (pool exhaustion)</b>: {idleCores === CORES ? 'cả hai lõi' : 'một lõi'} CPU đang <b>rảnh</b>, trong khi request phải xếp
          hàng hoặc bị từ chối. Mọi worker đều đang ngủ chờ DB. Thứ thiếu không phải CPU mà là <b>số thread</b> có thể đồng thời giữ request.
        </p>,
      );
      logs.push(log.warn('CPU rảnh nhưng mọi worker đang chờ DB'));
    }
    if (swThis > 0 && !seen.sw) {
      seen.sw = true;
      notes.push(
        <p key="sw" className="muted">
          Chấm đỏ trên dòng thời gian là một <b>context switch</b>: lõi phải cất thanh ghi của thread cũ, nạp của thread mới. Trực tiếp tốn cỡ
          1–5 µs; gián tiếp tệ hơn: cache L1/L2 và TLB đầy dữ liệu của thread cũ nên thread mới chạy chậm một lúc.
        </p>,
      );
      logs.push(log.os(`context switch ×${swThis}`));
    }
    if (!pool && s.threads.length > 4 * CORES && !seen.many) {
      seen.many = true;
      notes.push(
        <p key="many">
          Đang có <b>{s.threads.length} thread</b> sống trên máy 2 lõi. Mỗi thread là một stack và một mục trong bộ lập lịch. Không có gì chặn số
          này lại: nhân lên 1.000 lần với một đợt tải lớn là hàng GB stack và CPU dành cho việc chuyển qua lại.
        </p>,
      );
    }
    if (finished.length && !seen.done) {
      seen.done = true;
      notes.push(
        <p key="lat" className="muted">
          Latency = thời gian chờ (hàng đợi hoặc chờ CPU) + thời gian thật sự làm việc ({holdMs} ms).
        </p>,
      );
    }
    s.hl = [...picked, ...s.threads.filter((x) => x.phase === 'io').map((x) => x.name)];
    if (task === 'io' && s.threads.some((x) => x.phase === 'io') && code === 'server:@submit' && !arr.length) code = 'server:@io';
    if (!pool && code === 'per-request:@thread' && !arr.length) code = task === 'io' ? 'server:@cpu,@io' : 'server:@cpu';

    r.step({ title, note: <>{notes}</>, code, log: logs });

    const busy = s.threads.some((x) => x.phase !== 'idle') || s.queue.length > 0;
    if (t >= ARRIVE_TICKS && !busy) break;
  }

  /* ---------- Kết quả ---------- */
  s.arrivals = [];
  s.hl = [];
  const avg = s.done ? Math.round(s.latSum / s.done) : 0;
  const needIo = Math.round((2 / TICK_MS) * holdMs); // Little: λ (req/ms) × W (ms)
  r.step(
    {
      title: `Kết quả: ${s.done} xong, ${s.rejected.length} bị từ chối, latency TB ${avg} ms`,
      note: (
        <>
          <p>
            {s.done} request thành công, latency trung bình <b>{avg} ms</b>, chậm nhất <b>{s.latMax} ms</b> (thời gian làm việc thuần chỉ{' '}
            {holdMs} ms). {s.rejected.length > 0 ? <>{s.rejected.length} request nhận 503. </> : null}
            Tổng <b>{s.switches}</b> context switch, đỉnh <b>{s.peak}</b> thread.
          </p>
          <p>
            {pool && task === 'io' && N < needIo && (
              <>
                CPU có lúc rảnh trong khi request bị từ chối: pool <b>quá nhỏ</b> cho việc chờ I/O. Tăng N lên {needIo} để thấy khác biệt.
              </>
            )}
            {pool && task === 'io' && N >= needIo && (
              <>Pool đủ lớn: không ai phải xếp hàng, CPU bận đều, mọi request xong trong đúng {holdMs} ms.</>
            )}
            {pool && task === 'cpu' && N <= CORES && (
              <>Với việc thuần CPU, N = số lõi là đủ: mỗi lõi giữ một worker, gần như không có context switch.</>
            )}
            {pool && task === 'cpu' && N > CORES && (
              <>
                N = {N} lớn hơn số lõi: thêm thread <b>không thêm throughput</b> (vẫn chỉ 2 lõi), chỉ chia nhỏ CPU ra nên mọi request cùng chậm và
                tốn thêm context switch.
              </>
            )}
            {!pool && task === 'cpu' && (
              <>
                Mọi request đều được nhận, nhưng 2 lõi bị chia cho tất cả thread cùng lúc: request đến sớm cũng phải chờ request đến muộn. Latency
                của mọi người cùng phình ra.
              </>
            )}
            {!pool && task === 'io' && (
              <>
                Với tải nhỏ này thread-per-request chạy ổn, vì phần lớn thời gian thread ngủ chờ DB. Rủi ro nằm ở chỗ không có giới hạn: tải gấp
                100 lần là gấp 100 lần số thread, và DB phía sau cũng bị đánh với từng ấy kết nối.
              </>
            )}
          </p>
        </>
      ),
      log: log.ok(`xong ${s.done}, 503 ${s.rejected.length}, TB ${avg} ms, max ${s.latMax} ms, cs ${s.switches}`),
    },
  );

  r.step({
    title: 'Chọn N: số lõi cho CPU, định luật Little cho I/O',
    note: (
      <>
        <p>
          <b>Việc nặng CPU</b>: N ≈ số lõi (có thể +1). Nhiều hơn chỉ thêm context switch.
        </p>
        <p>
          <b>Việc chờ I/O</b>: dùng <b>định luật Little</b>: số request đang được xử lý đồng thời = tốc độ tới × thời gian mỗi request giữ thread.
          Ở đây 200 req/s × {holdMs} ms = <b>{(200 * holdMs) / 1000}</b> thread. Công thức tương đương: N ≈ số lõi × (1 + thời gian chờ / thời gian
          tính) = 2 × (1 + {IO_T * TICK_MS}/{CPU_T * TICK_MS}) = {CORES * (1 + IO_T / CPU_T)}.
        </p>
        <p className="muted">
          Hai con số này là điểm bắt đầu, không phải đáp án. Đo latency và CPU dưới tải thật rồi chỉnh. Và N không được vượt quá tài nguyên phía
          sau: 50 worker dùng chung pool 10 kết nối DB thì 40 worker chỉ đứng chờ kết nối.
        </p>
      </>
    ),
    code: 'server:@pool',
  });

  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Thread pool = số thread cố định + hàng đợi có giới hạn + chính sách từ chối. Nó giới hạn tài nguyên, tái sử dụng thread, và biến quá tải
          thành lỗi nhanh (503) thay vì latency vô hạn. Pool nhỏ quá với việc I/O thì cạn thread trong khi CPU rảnh; pool lớn quá với việc CPU thì
          chỉ thêm context switch.
        </p>
        <p>
          Thử đổi Inputs: kéo <b>kích thước pool</b> lên 8 với việc I/O, đổi <b>loại việc</b> sang CPU với N = 2 và N = 8, hoặc chọn{' '}
          <b>thread-per-request</b>.
        </p>
      </>
    ),
    log: log.ok('pool + bounded queue + rejection = backpressure'),
  });

  const total = Math.max(1, s.timeline.length);
  for (const f of r.frames) f.state.total = total;
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const PH_TONE: Record<Phase, Tone> = { run: 'ok', ready: 'kernel', io: 'dns', idle: 'muted' };

function phaseText(th: Th, compact: boolean): string {
  if (th.phase === 'run') return compact ? 'chạy CPU' : 'đang chạy trên CPU';
  if (th.phase === 'ready') return compact ? 'chờ CPU' : 'chờ tới lượt CPU';
  if (th.phase === 'io') return compact ? `chờ DB ${th.ioLeft * TICK_MS}ms` : `ngủ chờ DB, còn ${th.ioLeft * TICK_MS} ms`;
  return compact ? 'rảnh' : 'rảnh, ngủ trên queue';
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const pool = String(inputs.model ?? 'pool') !== 'per-request';
  const task = String(inputs.task ?? 'io') === 'cpu' ? 'cpu' : 'io';
  const N = Math.max(1, Math.min(8, Number(inputs.size ?? 4) || 4));
  const avg = s.done ? Math.round(s.latSum / s.done) : 0;
  const running = s.threads.filter((t) => t.phase === 'run');
  const inIo = s.threads.filter((t) => t.phase === 'io');
  const last = s.timeline[s.timeline.length - 1];
  const cellW = Math.min(34, 580 / s.total);

  return (
    <Stage label="Thread pool và context switch">
      <Label x={20} y={28} size={17} weight={700}>
        {pool ? `Thread pool N = ${N}` : 'Thread-per-request'} · {task === 'io' ? 'việc chờ I/O' : 'việc nặng CPU'} · 2 lõi
      </Label>
      <Label x={940} y={28} size={16} weight={700} anchor="end" mono>
        t = {s.t * TICK_MS} ms
      </Label>

      {/* Request tới */}
      <Box x={20} y={44} w={280} h={86} title="Request tới" sub="2 request mỗi 10 ms" tone="app" active={s.arrivals.length > 0} />
      <Slots x={34} y={96} items={s.arrivals.map((a) => ({ id: 'a' + a, text: a, tone: 'app' as Tone }))} capacity={2} slotW={60} slotH={26} tone="app" />

      {/* Hàng đợi */}
      <Box
        x={20}
        y={144}
        w={280}
        h={86}
        title={pool ? `Hàng đợi (tối đa ${QCAP})` : 'Hàng đợi'}
        sub={pool ? `${s.queue.length}/${QCAP} task đang chờ` : 'không có: tạo thread ngay'}
        tone="kernel"
        dim={!pool}
        active={pool && s.queue.length >= QCAP}
      />
      {pool && (
        <Slots x={34} y={194} items={s.queue.map((q) => ({ id: 'q' + q, text: q, tone: 'kernel' as Tone }))} capacity={QCAP} slotW={58} slotH={26} tone="kernel" />
      )}

      {/* Bị từ chối */}
      <Box
        x={20}
        y={244}
        w={280}
        h={86}
        title={`Bị từ chối (503): ${s.rejected.length}`}
        sub={pool ? 'AbortPolicy' : 'không bao giờ từ chối'}
        tone="danger"
        dim={!pool}
        active={s.rejected.length > 0}
      />
      <Label x={34} y={316} size={12} mono tone="danger">
        {s.rejected.length ? s.rejected.slice(-9).join(' ') : '—'}
      </Label>

      {/* Số liệu */}
      <Html x={20} y={344} w={280} h={180}>
        <MiniTable
          title="Số liệu"
          tone="muted"
          head={['chỉ số', 'giá trị']}
          rows={[
            ['xong / 503', `${s.done} / ${s.rejected.length}`],
            ['latency TB / max', `${avg} / ${s.latMax} ms`],
            ['context switch', String(s.switches)],
            ['thread sống / đỉnh', `${s.threads.length} / ${s.peak}`],
            ['stack (~1 MB/thread)', `~${s.peak} MB`],
          ]}
        />
      </Html>

      {/* Thread */}
      <Box
        x={316}
        y={44}
        w={440}
        h={300}
        title={pool ? `Worker thread (N = ${N})` : 'Thread (1 thread / request)'}
        sub={`${running.length} chạy · ${s.threads.filter((x) => x.phase === 'ready').length} chờ CPU · ${inIo.length} chờ DB`}
        tone="muted"
        dashed
      />
      {s.threads.map((th) => {
        const cols = pool ? 3 : 4;
        const cw = pool ? 136 : 101;
        const ch = pool ? 54 : 46;
        const col = th.slot % cols;
        const row = Math.floor(th.slot / cols);
        if (row > 3) return null;
        const x = 328 + col * (cw + 6);
        const y = 92 + row * (ch + (pool ? 8 : 6));
        const tone = PH_TONE[th.phase];
        return (
          <g key={th.name} className={`tone-${tone}`}>
            <rect
              x={x}
              y={y}
              width={cw}
              height={ch}
              rx={8}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: th.phase === 'run' ? 2.6 : 1.3 }}
            />
            <text x={x + 8} y={y + (pool ? 21 : 18)} fontSize={pool ? 15 : 13} fontWeight={700}>
              {th.name}
              {th.req ? ` · ${th.req}` : ''}
            </text>
            <text x={x + 8} y={y + (pool ? 42 : 36)} fontSize={12} style={{ fill: 'var(--muted)' }}>
              {phaseText(th, !pool)}
            </text>
          </g>
        );
      })}

      {/* CPU */}
      <Box x={770} y={44} w={170} h={150} title="CPU" sub="2 lõi" tone="ok" active={running.length > 0} />
      {[0, 1].map((c) => {
        const n = last?.th[c] ?? null;
        const y = 104 + c * 42;
        return (
          <g key={c} className={`tone-${n ? 'ok' : last?.starved ? 'danger' : 'muted'}`}>
            <rect x={782} y={y} width={146} height={32} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
            <text x={794} y={y + 21} fontSize={14}>
              lõi {c}: {n ?? 'rảnh'}
            </text>
          </g>
        );
      })}

      {/* DB */}
      <Box x={770} y={206} w={170} h={138} title="Database" sub={task === 'io' ? '30 ms mỗi query' : '(không dùng)'} tone="dns" dim={task !== 'io'} active={inIo.length > 0} />
      {task === 'io' && (
        <>
          <Label x={784} y={278} size={14}>
            đang chờ: {inIo.length} thread
          </Label>
          <Label x={784} y={302} size={12} mono tone="dns">
            {inIo.map((x) => x.name).slice(0, 5).join(' ')}
          </Label>
          {inIo.length > 5 && (
            <Label x={784} y={322} size={12} mono tone="dns">
              {inIo.map((x) => x.name).slice(5, 10).join(' ')}
            </Label>
          )}
        </>
      )}

      {/* Dòng thời gian CPU */}
      <Box x={316} y={358} w={624} h={167} title="CPU theo thời gian (mỗi ô 10 ms)" tone="muted" dashed />
      {[0, 1].map((c) => (
        <Label key={c} x={330} y={420 + c * 40} size={13} mono weight={700}>
          lõi {c}
        </Label>
      ))}
      {s.timeline.map((cell, i) =>
        [0, 1].map((c) => {
          const n = cell.th[c];
          const x = 380 + i * cellW;
          const y = 402 + c * 40;
          const tone: Tone = n ? 'ok' : cell.starved ? 'danger' : 'muted';
          return (
            <g key={`${i}-${c}`} className={`tone-${tone}`}>
              <rect
                x={x}
                y={y}
                width={cellW - 3}
                height={26}
                rx={4}
                style={{
                  fill: n || cell.starved ? 'var(--tone-bg)' : 'none',
                  stroke: 'var(--tone)',
                  strokeDasharray: n ? undefined : '3 3',
                  strokeWidth: i === s.timeline.length - 1 ? 2.4 : 1.1,
                }}
              />
              {n && (
                <text x={x + (cellW - 3) / 2} y={y + 17} textAnchor="middle" fontSize={cellW < 26 ? 9 : 10.5} fontWeight={700} className="mono">
                  {n}
                </text>
              )}
              {cell.sw[c] && <circle cx={x + cellW - 6} cy={y + 3} r={3.5} style={{ fill: 'var(--c-danger)' }} />}
            </g>
          );
        }),
      )}
      <Label x={628} y={508} anchor="middle" size={12} tone="muted">
        ● đỏ = context switch · ô đỏ nét đứt = lõi rảnh trong khi request phải chờ hoặc bị từ chối
      </Label>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao không tạo một thread cho mỗi request?</h2>
      <p>
        Thread-per-request là mô hình dễ hiểu nhất: request tới, tạo thread mới, xử lý xong thì thread chết. Nó chạy tốt ở tải thấp,
        và hỏng theo ba cách khi tải tăng:
      </p>
      <ul>
        <li>
          <b>Bộ nhớ</b>: mỗi thread có stack riêng (Java và .NET mặc định 1 MB, Rust <code>std::thread</code> 2 MB, pthread trên Linux 8 MB không gian ảo; phần thật sự
          dùng ít hơn nhưng vẫn là vài chục tới vài trăm KB). 10.000 thread là hàng GB.
        </li>
        <li>
          <b>CPU cho việc quản lý</b>: tạo và huỷ thread tốn vài chục micro giây mỗi lần; bộ lập lịch phải chọn giữa hàng nghìn thread; context
          switch liên tục làm nguội cache.
        </li>
        <li>
          <b>Không có phanh</b>: không có giới hạn nghĩa là không có chỗ nào nói "đủ rồi". Quá tải biến thành latency tăng dần, rồi OOM, rồi sập
          cả service. Tệ hơn, mọi thread cùng đè xuống DB.
        </li>
      </ul>

      <h2>Thread pool hoạt động thế nào</h2>
      <p>
        Pool có ba phần: <b>N worker thread</b> sống lâu, một <b>hàng đợi task</b>, và một <b>chính sách từ chối</b>. Worker lặp vô hạn:{' '}
        lấy một task (ngủ nếu hàng đợi trống), chạy nó, lấy task tiếp. Code xử lý request chỉ đưa task vào hàng đợi (<code>execute()</code>,
        gửi vào channel). Đây chính là bài toán producer–consumer (bài <a href="#/lesson/producer-consumer">Producer–consumer</a>).
      </p>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Thread-per-request</th>
            <th>Pool + hàng đợi có giới hạn</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Số thread</td>
            <td>Tăng theo tải, không giới hạn</td>
            <td>Cố định N</td>
          </tr>
          <tr>
            <td>Chi phí tạo thread</td>
            <td>Mỗi request</td>
            <td>Một lần lúc khởi động</td>
          </tr>
          <tr>
            <td>Khi quá tải</td>
            <td>Latency tăng cho tất cả, rồi OOM</td>
            <td>Xếp hàng tới mức giới hạn, sau đó từ chối nhanh</td>
          </tr>
          <tr>
            <td>Bảo vệ tài nguyên phía sau</td>
            <td>Không</td>
            <td>Có: tối đa N việc đồng thời</td>
          </tr>
        </tbody>
      </table>

      <h2>Context switch tốn bao nhiêu?</h2>
      <p>
        Mỗi lần lõi CPU đổi từ thread này sang thread khác, kernel cất thanh ghi và stack pointer của thread cũ, nạp của thread mới (cùng tiến
        trình nên không đổi bảng trang). Phần trực tiếp cỡ 1–5 µs. Phần gián tiếp thường lớn hơn: cache L1/L2 và branch predictor đang chứa dữ
        liệu của thread cũ, nên thread mới chạy chậm trong một lúc. Có hai loại:
      </p>
      <ul>
        <li>
          <b>Tự nguyện</b> (voluntary): thread tự ngủ vì chờ I/O, chờ khoá, chờ hàng đợi. Rẻ và bình thường.
        </li>
        <li>
          <b>Bị ép</b> (involuntary): hết time slice trong khi vẫn còn việc. Số này cao nghĩa là có nhiều thread muốn chạy hơn số lõi.
        </li>
      </ul>

      <h2>Chọn kích thước pool</h2>
      <table>
        <thead>
          <tr>
            <th>Loại việc</th>
            <th>Công thức khởi đầu</th>
            <th>Ví dụ</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Nặng CPU</td>
            <td>N ≈ số lõi (hoặc số lõi + 1)</td>
            <td>8 lõi → 8 thread</td>
          </tr>
          <tr>
            <td>Chờ I/O</td>
            <td>N ≈ số lõi × (1 + chờ / tính)</td>
            <td>8 lõi, tính 10 ms, chờ 90 ms → 80</td>
          </tr>
          <tr>
            <td>Theo tải (Little)</td>
            <td>N ≈ throughput × thời gian giữ thread</td>
            <td>500 req/s × 0,2 s → 100</td>
          </tr>
        </tbody>
      </table>
      <p>
        <b>Định luật Little</b> (L = λ × W): số việc đang nằm trong hệ thống bằng tốc độ việc tới nhân thời gian mỗi việc ở lại. Muốn phục vụ 500
        req/s mà mỗi request giữ thread 200 ms thì cần ít nhất 100 thread đang bận cùng lúc. Nếu pool chỉ có 50, hàng đợi sẽ dài ra mãi. Công thức
        cũng chỉ ra cách thứ hai để cần ít thread hơn: <b>giảm W</b> (query nhanh hơn, timeout ngắn hơn).
      </p>

      <h2>Khi hàng đợi đầy: rejection policy</h2>
      <table>
        <thead>
          <tr>
            <th>Policy (Java)</th>
            <th>Hành vi</th>
            <th>Dùng khi</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>AbortPolicy</td>
            <td>Ném exception → trả 503</td>
            <td>API: báo client thử lại sau</td>
          </tr>
          <tr>
            <td>CallerRunsPolicy</td>
            <td>Thread gọi execute() tự chạy task</td>
            <td>Làm chậm nguồn phát (tự nhiên tạo backpressure); đừng dùng nếu caller là event loop/acceptor</td>
          </tr>
          <tr>
            <td>DiscardPolicy / DiscardOldest</td>
            <td>Bỏ task mới / bỏ task cũ nhất</td>
            <td>Việc không quan trọng (metric, log mẫu)</td>
          </tr>
        </tbody>
      </table>
      <p>
        Cạm bẫy kinh điển: <code>Executors.newFixedThreadPool(n)</code> dùng <code>LinkedBlockingQueue</code> <b>không giới hạn</b>. Quá tải thì
        hàng đợi phình tới khi OOM, và mọi request trong đó đều đã quá timeout của client từ lâu. Luôn tự tạo <code>ThreadPoolExecutor</code> với
        hàng đợi có giới hạn. Tương đương ở ngôn ngữ khác: Go dùng channel có buffer và <code>select … default</code>; C#{' '}
        <code>Channel.CreateBounded</code> với <code>BoundedChannelFullMode</code> (Wait, DropOldest, DropWrite…); Rust <code>try_send</code>{' '}
        trên kênh <code>bounded</code>; Node piscina <code>maxQueue</code>. Xem <a href="#/lesson/backpressure">Backpressure</a>.
      </p>

      <h2>Pool exhaustion: khi mọi worker đều đang chờ</h2>
      <p>
        Triệu chứng: latency tăng vọt, request timeout hoặc 503, nhưng CPU lại thấp. Nguyên nhân thường là một phụ thuộc chậm (DB, API bên thứ
        ba) làm mỗi request giữ thread lâu hơn: theo Little, W tăng 10 lần thì cần gấp 10 lần thread. Thread dump (<code>jstack</code>, Go{' '}
        <code>/debug/pprof/goroutine?debug=2</code>, .NET <code>dotnet-stack report</code>) sẽ thấy hầu hết worker cùng nằm ở một chỗ (đọc
        socket, chờ kết nối DB).
      </p>
      <ul>
        <li>Đặt <b>timeout</b> cho mọi lời gọi ra ngoài: không có timeout, một phụ thuộc treo giữ thread mãi mãi.</li>
        <li>
          <b>Bulkhead</b>: mỗi phụ thuộc một pool riêng, để API chậm của bên A không ăn hết thread phục vụ bên B. Kết hợp circuit breaker (bài{' '}
          <a href="#/lesson/circuit-breaker">Circuit breaker</a>).
        </li>
        <li>
          Pool thread không được lớn hơn tài nguyên phía sau: xem <a href="#/lesson/connection-pool">Connection pool</a>.
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Đo, đừng đoán.</b> Xuất metric của pool: số thread bận, độ dài hàng đợi, số task bị từ chối, thời gian chờ trong hàng đợi. Thời gian
          chờ trong hàng đợi tăng là tín hiệu sớm nhất của quá tải.
        </li>
        <li>
          <b>Hàng đợi ngắn hơn bạn nghĩ.</b> Hàng đợi chỉ để hấp thụ đột biến vài trăm ms. Nếu một task nằm trong hàng đợi lâu hơn timeout của
          client, xử lý nó là lãng phí: hoặc giới hạn hàng đợi nhỏ, hoặc bỏ task đã quá hạn khi lấy ra.
        </li>
        <li>
          <b>Thay đổi mô hình khi I/O chiếm đa số.</b> Event loop (Node, Netty, nginx) hoặc thread ảo (Java 21 virtual threads, goroutine) cho
          phép hàng chục nghìn việc chờ I/O đồng thời mà không cần chừng ấy thread OS (bài <a href="#/lesson/event-loop">Event loop</a>). Nhưng
          giới hạn đồng thời vẫn cần, chỉ là dời sang semaphore hoặc pool kết nối.
        </li>
        <li>
          <b>Không chạy việc CPU nặng trên pool I/O</b> (hoặc trên event loop): tách pool CPU (N = số lõi) và pool I/O. Trong container, nhớ số
          lõi thật là CPU limit, không phải số lõi của máy host (JVM hiện đại đã nhận ra cgroup).
        </li>
        <li>
          <b>Deadlock do pool</b>: task A chạy trong pool rồi chờ task B cũng được gửi vào chính pool đó. Khi mọi worker đều là A, B không bao
          giờ được chạy.
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Hàng đợi không giới hạn (mặc định của nhiều factory method).</li>
        <li>Pool I/O cỡ bằng số lõi: CPU 10% mà request vẫn xếp hàng.</li>
        <li>Pool CPU vài trăm thread: throughput không tăng, latency tăng, context switch cao.</li>
        <li>Gọi API ngoài không có timeout bên trong worker.</li>
        <li>Tạo pool mới trong mỗi request (và quên shutdown): rò rỉ thread.</li>
        <li>Mất ngữ cảnh: ThreadLocal (user, transaction, MDC log) không tự chuyển sang thread của pool, hoặc còn sót lại từ task trước.</li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>
          <b>Vì sao dùng thread pool thay vì tạo thread mỗi request?</b> Tái sử dụng thread, giới hạn tài nguyên, có điểm để từ chối khi quá tải.
        </li>
        <li>
          <b>Chọn kích thước pool thế nào?</b> CPU-bound ≈ số lõi; I/O-bound theo Little hoặc lõi × (1 + chờ/tính); sau đó đo và chỉnh.
        </li>
        <li>
          <b>CPU 15% nhưng API timeout, nghi gì?</b> Pool cạn vì worker chờ một phụ thuộc chậm; lấy thread dump để xác nhận.
        </li>
        <li>
          <b>Hàng đợi đầy thì làm gì?</b> Từ chối nhanh (503), CallerRuns để giảm tốc nguồn, hoặc bỏ việc không quan trọng; không dùng hàng đợi
          vô hạn.
        </li>
        <li>
          <b>Context switch là gì, tốn gì?</b> Lõi đổi thread: cất/nạp thanh ghi (µs) và làm nguội cache; nhiều thread runnable hơn số lõi thì số
          switch bị ép tăng.
        </li>
      </ol>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Bao nhiêu thread, thread nào đang ăn CPU
ps -eLf | grep java | wc -l
grep Threads /proc/<pid>/status
top -H -p <pid>                 # mỗi dòng một thread; printf '%x' <tid> để tra trong jstack

# Context switch: tự nguyện (chờ) và bị ép (hết lượt)
grep ctxt_switches /proc/<pid>/status
pidstat -w -t -p <pid> 1        # cswch/s, nvcswch/s cho từng thread
vmstat 1                        # cột cs: toàn máy; cột r: số thread muốn chạy
perf stat -e context-switches,cpu-migrations -p <pid> sleep 10

# Mọi worker đang chờ ở đâu? (pool exhaustion)
jstack <pid> | grep -A5 'http-nio' | head -50
jcmd <pid> Thread.print
curl -s 'localhost:6060/debug/pprof/goroutine?debug=2' | head -50   # Go: goroutine đang chờ ở đâu
dotnet-counters monitor -p <pid> --counters System.Runtime        # .NET: threadpool-queue-length
# Node: worker pool của libuv mặc định 4 thread (fs, dns.lookup, crypto)
UV_THREADPOOL_SIZE=16 node server.js`}</code>
      </pre>
      <p>
        Xem thêm <a href="#/lesson/threads-sync">Thread &amp; đồng bộ</a> và <a href="#/lesson/process-scheduling">Lập lịch CPU</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'thread-pool',
  section: 'os',
  order: 209,
  level: 'Junior',
  title: 'Thread pool & chi phí context switch',
  short: 'Thread pool',
  summary:
    'Vì sao server không tạo thread cho mỗi request: pool cố định, hàng đợi công việc và cách chọn kích thước pool.',
  code: [
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Pool cố định + hàng đợi có giới hạn' },
    { name: 'per-request', lang: 'go', source: '', variants: PER_REQ, caption: 'Thread-per-request: cách ngây thơ' },
    { name: 'executor.txt', lang: 'text', source: EXECUTOR_TXT, caption: 'Executor giao việc thế nào' },
  ],
  inputs: [
    {
      key: 'model',
      label: 'Mô hình',
      type: 'select',
      options: [
        { value: 'pool', label: 'Thread pool + hàng đợi 4 chỗ' },
        { value: 'per-request', label: 'Thread-per-request' },
      ],
    },
    {
      key: 'task',
      label: 'Loại việc',
      type: 'select',
      options: [
        { value: 'io', label: 'Chờ I/O: 10 ms CPU + 30 ms DB' },
        { value: 'cpu', label: 'Nặng CPU: 20 ms tính toán' },
      ],
    },
    { key: 'size', label: 'Kích thước pool (N)', type: 'range', min: 1, max: 8, step: 1, hint: 'Chỉ dùng với mô hình thread pool' },
  ],
  defaults: { model: 'pool', task: 'io', size: 4 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'ok', label: 'Đang chạy trên CPU' },
    { tone: 'kernel', label: 'Chờ CPU / hàng đợi' },
    { tone: 'dns', label: 'Ngủ chờ DB (I/O)' },
    { tone: 'danger', label: 'Bị từ chối / CPU rảnh phí' },
    { tone: 'app', label: 'Request tới' },
  ],
};

export default lesson;
