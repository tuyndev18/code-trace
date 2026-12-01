import type { ReactNode } from 'react';
import type { CodeFile, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Rt = 'go' | 'java21' | 'java25';
type Sc = 'io' | 'syscall' | 'cpu' | 'pin';
type PSt = 'idle' | 'run' | 'spin' | 'sys' | 'pinned';

interface Side {
  g: string;
  tag: string;
}

interface S {
  global: string[];
  local: string[][];
  run: (string | null)[];
  pst: PSt[];
  /** Tên thread OS (M của Go, worker của ForkJoinPool) đang gắn với từng P/carrier. */
  m: string[];
  net: string[];
  side: Side[];
  sideTitle: string;
  sideSub: string;
  done: string[];
  hog: string[];
  threads: number;
  /** Dòng thời gian: mỗi cột 5 ms, mỗi hàng một P. "G3#" = việc CPU dài, "G3!" = carrier bị ghim. */
  tl: (string | null)[][];
  t: number;
  sig: number[];
  steal: [number, number][];
  hl: string[];
  sysmon: string[];
  fatal: string[] | null;
}

const NP = 4;
const TICK = 5;
const GS = Array.from({ length: 12 }, (_, i) => `G${i + 1}`);
const G_TONES: Tone[] = ['app', 'net', 'dns', 'hw'];

const RT_LABEL: Record<Rt, string> = { go: 'Go 1.25', java21: 'Java 21 virtual thread', java25: 'Java 25 virtual thread' };

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'main.go',
    source: `// main.go (Go 1.25): mỗi kết nối một goroutine
var (
	db      *sql.DB                   // db.SetMaxOpenConns(20): mặc định 0 = không giới hạn! «pool»
	fileSem = make(chan struct{}, 64) // tối đa 64 lệnh đọc file chặn cùng lúc «limit»
	mu      sync.Mutex
	token   string
)

func main() {
	ln, _ := net.Listen("tcp", ":8080")
	for {
		conn, _ := ln.Accept() «spawn»
		go handle(conn) // G mới, stack 2 KB, vào runnext của P hiện tại «spawn»
	}
}

func handle(conn net.Conn) {
	defer conn.Close()
	var n int
	db.QueryRow("SELECT count(*) FROM orders").Scan(&n) // chờ mạng: G park, M rảnh «net»
	fileSem <- struct{}{} «limit»
	tpl, _ := os.ReadFile("/mnt/nfs/tpl.html") // read(2) chặn thật: M bị giữ «file»
	<-fileSem «limit»
	sum := sha256.Sum256(report(n)) // CPU dài: từ Go 1.14 bị ngắt sau ~10 ms «cpu»
	mu.Lock() «lock»
	if expired(token) { token = refreshToken() } // SAI: gọi HTTP khi đang giữ khoá «lock»
	mu.Unlock() «lock»
	fmt.Fprintf(conn, "%s %x %s", tpl, sum, token)
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: Node không có green thread, chỉ 1 thread JS + event loop (libuv)
import http from "node:http";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import pg from "pg";

const pool = new pg.Pool({ max: 20 }); // giới hạn kết nối DB «pool»
let token = "", tokenP: Promise<string> | null = null;

http.createServer(async (req, res) => { // mỗi request là một callback, không tạo thread «spawn»
  const { rows } = await pool.query("SELECT count(*) FROM orders"); // epoll: thread JS làm việc khác «net»
  // file I/O chạy trên threadpool của libuv: UV_THREADPOOL_SIZE mặc định 4 «limit»
  const tpl = await readFile("/mnt/nfs/tpl.html"); «file,limit»
  const sum = createHash("sha256").update(report(rows)).digest("hex"); // CPU: chặn cả event loop «cpu»
  if (expired(token)) { «lock»
    tokenP ??= refreshToken().finally(() => { tokenP = null; }); // 1 lần refresh dùng chung «lock»
    token = await tokenP; «lock»
  } «lock»
  res.end(\`\${tpl} \${sum} \${token}\`);
}).listen(8080);
`,
  },
  java: {
    file: 'App.java',
    source: `// App.java (Java 21+; Spring Boot 3.2+: spring.threads.virtual.enabled=true)
// HikariCP: maximumPoolSize mặc định 10, connectionTimeout 30 s «pool»
final ExecutorService vts = Executors.newVirtualThreadPerTaskExecutor(); «spawn»
final Semaphore fileSem = new Semaphore(64); «limit»
String token;

void serve(ServerSocket ss) throws IOException {
    while (true) {
        Socket s = ss.accept();
        vts.submit(() -> handle(s)); // 1 VT cho mỗi request, KHÔNG pool VT «spawn»
    }
}

Void handle(Socket s) throws Exception {
    int n = jdbc.queryForObject("SELECT count(*) FROM orders", Integer.class); // VT unmount «net»
    String tpl;
    fileSem.acquire(); «limit»
    try { tpl = Files.readString(TPL); }  // read(2) chặn carrier, FJP bù thread «file»
    finally { fileSem.release(); } «limit»
    byte[] sum = sha256(report(n));       // CPU dài: VT không bị ngắt, giữ carrier «cpu»
    synchronized (this) {                 // JDK 21–23: chặn trong đây = ghim carrier «lock»
        if (expired(token)) token = refreshToken(); // SAI: gọi HTTP khi giữ monitor «lock»
    } «lock»
    write(s, tpl, sum, token);
    return null;
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs (.NET 8/9): Task + ThreadPool, async/await thay cho green thread
var builder = WebApplication.CreateBuilder(args);
var app = builder.Build();
// Npgsql: "Maximum Pool Size" mặc định 100 «pool»
var ds = NpgsqlDataSource.Create(builder.Configuration.GetConnectionString("pg")!); «pool»
var fileSem = new SemaphoreSlim(64); «limit»

app.MapGet("/page", async () => { // mỗi request một Task chạy trên ThreadPool «spawn»
    await using var cmd = ds.CreateCommand("SELECT count(*) FROM orders");
    var n = (long)(await cmd.ExecuteScalarAsync())!; // await: trả thread về ThreadPool «net»
    string tpl;
    await fileSem.WaitAsync(); «limit»
    try { tpl = await File.ReadAllTextAsync(Tpl); } // Linux: read() chặn trên thread pool «file»
    finally { fileSem.Release(); } «limit»
    var sum = SHA256.HashData(Report(n)); // CPU: giữ thread pool tới khi xong «cpu»
    var token = tokens.RefreshAsync().Result; // SAI: .Result chặn thread → ThreadPool starvation «lock»
    return Results.Text($"{tpl} {Convert.ToHexString(sum)} {token}");
});
app.Run();
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs (tokio): task là green thread kiểu hợp tác, không bị ngắt
#[tokio::main] // runtime đa luồng: số worker = số lõi, có work stealing
async fn main() {
    let pool = PgPoolOptions::new().max_connections(20).connect(URL).await.unwrap(); «pool»
    let file_sem = Arc::new(Semaphore::new(64)); «limit»
    let ln = TcpListener::bind("0.0.0.0:8080").await.unwrap();
    loop {
        let (sock, _) = ln.accept().await.unwrap();
        tokio::spawn(handle(sock, pool.clone(), file_sem.clone())); // task vài trăm byte «spawn»
    }
}

async fn handle(mut sock: TcpStream, pool: PgPool, sem: Arc<Semaphore>) {
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM orders")
        .fetch_one(&pool).await.unwrap(); // Pending: task nhả worker «net»
    let permit = sem.acquire().await.unwrap(); «limit»
    let tpl = tokio::task::spawn_blocking(|| std::fs::read("/mnt/nfs/tpl.html")).await; // pool riêng «file»
    drop(permit); «limit»
    let sum = tokio::task::spawn_blocking(move || sha256(&report(n))).await; // CPU dài: rời worker «cpu»
    let token = TOKEN.lock().unwrap().refresh_blocking(); // SAI: khoá std + I/O chặn trên worker «lock»
    sock.write_all(&render(tpl, sum, token)).await.unwrap();
}
`,
  },
};

/* ---------------- Tiện ích ---------------- */

function fmt(n: number) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/** kb → chuỗi KB/MB/GB/TB. */
function mem(kb: number) {
  const u = ['KB', 'MB', 'GB', 'TB'];
  let v = kb;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1).replace('.', ',')} ${u[i]}`;
}

function sec(s: number) {
  if (s < 1) return `${Math.round(s * 1000)} ms`;
  if (s < 120) return `${(Math.round(s * 10) / 10).toString().replace('.', ',')} s`;
  return `${fmt(s)} s (~${Math.round(s / 60)} phút)`;
}

/* ---------------- Mô phỏng ---------------- */

function build(inputs: Record<string, unknown>) {
  const rtIn = String(inputs.runtime ?? 'go');
  const rt: Rt = rtIn === 'java21' || rtIn === 'java25' ? rtIn : 'go';
  const scIn = String(inputs.scenario ?? 'io');
  const sc: Sc = scIn === 'syscall' || scIn === 'cpu' || scIn === 'pin' ? scIn : 'io';
  const N = Math.max(1, Number(inputs.count ?? 10000) || 10000);
  const J = rt !== 'go';

  const r = recorder<S>({
    global: [],
    local: [[], [], [], []],
    run: [null, null, null, null],
    pst: ['idle', 'idle', 'idle', 'idle'],
    m: J ? ['worker-1', 'worker-2', 'worker-3', 'worker-4'] : ['M0', 'M1', 'M2', 'M3'],
    net: [],
    side: [],
    sideTitle: J ? 'Carrier bị chặn trong syscall' : 'M bị chặn trong syscall',
    sideSub: '0 thread đang bị chặn',
    done: [],
    hog: [],
    threads: J ? 4 : 5,
    tl: [],
    t: 0,
    sig: [],
    steal: [],
    hl: [],
    sysmon: J ? ['VT không có sysmon', 'và không bị ngắt theo giờ'] : ['ngủ 20 µs → 10 ms', 'theo dõi P đang chạy/syscall'],
    fatal: null,
  });
  const s = r.state;
  let mSeq = J ? 5 : 4;
  const newM = () => (J ? `worker-${mSeq++}` : `M${mSeq++}`);
  const nm = (g: string) => (J ? 'VT' + g.slice(1) : g);
  const list = (gs: (string | null)[]) => gs.filter(Boolean).map((g) => nm(g as string)).join(', ');
  const G = J ? 'VT' : 'G';
  const memG = N * 4;

  const tick = (k = 1) => {
    for (let i = 0; i < k; i++) {
      s.tl.push(s.run.map((g, p) => (g ? g + (s.hog.includes(g) ? '#' : '') + (s.pst[p] === 'pinned' || s.pst[p] === 'sys' ? '!' : '') : null)));
      s.t += TICK;
    }
  };
  const next = (p: number): string | null => {
    if (s.local[p].length) return s.local[p].shift()!;
    if (s.global.length) return s.global.shift()!;
    if (!J) {
      const v = [0, 1, 2, 3].filter((i) => i !== p && s.local[i].length).sort((a, b) => s.local[b].length - s.local[a].length)[0];
      if (v !== undefined) {
        const got = s.local[v].splice(0, Math.ceil(s.local[v].length / 2));
        s.local[p].push(...got.slice(1));
        return got[0];
      }
    }
    return null;
  };
  const fill = () => {
    for (let p = 0; p < NP; p++) {
      if (s.pst[p] === 'sys' || s.pst[p] === 'pinned') continue;
      if (!s.run[p]) s.run[p] = next(p);
      s.pst[p] = s.run[p] ? 'run' : 'idle';
    }
  };
  const step = (title: string, note: ReactNode, code: string, logs: LogEntry[], hl: string[] = []) => {
    s.hl = hl;
    r.step({ title, note, code: `server:${code}`, log: logs });
    s.steal = [];
    s.sig = [];
  };
  const sideCount = () => (s.sideSub = `${s.side.length} ${G} trong đây`);

  /* ===== Phần chung: mô hình và work stealing ===== */
  const scName: Record<Sc, string> = {
    io: 'I/O mạng',
    syscall: 'syscall chặn thật (đọc file trên NFS)',
    cpu: 'vòng lặp CPU dài',
    pin: J ? 'chặn bên trong synchronized' : 'gọi HTTP khi đang giữ mutex',
  };

  step(
    J ? '4 lõi: ForkJoinPool với 4 carrier thread' : 'GOMAXPROCS = 4: bốn P, mỗi P cần một M để chạy',
    J ? (
      <>
        <p>
          Virtual thread (VT, chính thức từ JDK 21, JEP 444) vẫn là <code>java.lang.Thread</code>, nhưng do JVM lập lịch chứ không phải
          kernel. Bộ lập lịch là một <b>ForkJoinPool</b> riêng, parallelism = <code>availableProcessors()</code> = 4. Mỗi worker thread của
          pool gọi là <b>carrier</b>. Chạy một VT = <b>mount</b> continuation của nó lên carrier.
        </p>
        <p>
          Khi VT chặn ở chỗ JDK hỗ trợ (socket, <code>ReentrantLock</code>, <code>BlockingQueue</code>, <code>sleep</code>), nó{' '}
          <b>unmount</b>: các frame stack được chép ra heap, carrier rảnh để chạy VT khác. Java không có tầng P riêng như Go: carrier vừa là
          thread OS vừa là "chỗ chạy".
        </p>
        <p>
          Kịch bản: <b>{scName[sc]}</b>, N = {fmt(N)} kết nối đồng thời. Sân khấu vẽ 12 VT đại diện.
        </p>
      </>
    ) : (
      <>
        <p>
          Go lập lịch theo mô hình <b>GMP</b>. <b>G</b> là goroutine: stack khởi đầu 2 KB (từ Go 1.19 runtime chỉnh theo mức dùng trung bình),
          thiếu thì cấp vùng gấp đôi rồi chép sang, tối đa 1 GB. <b>M</b> là thread của hệ điều hành. <b>P</b> là "giấy phép chạy code Go":
          M phải cầm một P mới được chạy G. Số P = <code>GOMAXPROCS</code>, mặc định bằng số lõi.
        </p>
        <p>
          Mỗi P có hàng đợi riêng (<b>local run queue</b> 256 chỗ, thêm một ô <code>runnext</code>), cạnh đó là <b>global run queue</b> dùng
          chung có khoá. Đổi từ G này sang G khác diễn ra hoàn toàn ở user space, cỡ 100–200 ns, không cần vào kernel.
        </p>
        <p>
          Kịch bản: <b>{scName[sc]}</b>, N = {fmt(N)} kết nối đồng thời. Sân khấu vẽ 12 G đại diện.
        </p>
      </>
    ),
    '@spawn',
    J
      ? [log.os('jdk.virtualThreadScheduler.parallelism=4'), log.os('carrier: ForkJoinPool-1-worker-1..4')]
      : [log.os('GOMAXPROCS=4 NumCPU=4'), log.os('threads=5 (4 M + sysmon)')],
    ['p0', 'p1', 'p2', 'p3'],
  );

  if (!J) {
    s.local[0] = [...GS];
    s.pst[0] = 'run';
    step(
      `Accept ${fmt(N)} kết nối: go handle(conn) đẩy G vào hàng đợi của P0`,
      <>
        <p>
          Goroutine chạy vòng <code>Accept()</code> đang nằm trên P0, nên mọi <code>go handle(conn)</code> đặt G mới vào ô{' '}
          <code>runnext</code> của P0 (G cũ trong runnext bị đẩy xuống cuối local queue). Tạo một goroutine chỉ mất cỡ 1 µs và 2 KB stack.
        </p>
        <p>
          Local queue đầy 256 chỗ thì runtime chuyển một nửa (128 G) sang global queue. Lúc này P1–P3 chưa có việc: nếu không ai chia
          bớt, cả {fmt(N)} kết nối sẽ chạy tuần tự trên một lõi.
        </p>
      </>,
      '@spawn',
      [log.app(`go handle(conn) ×${fmt(N)}`), log.os('P0.runq: 12 G (vẽ đại diện)')],
      ['p0'],
    );

    s.run[0] = s.local[0].shift()!;
    const got = s.local[0].splice(0, Math.ceil(s.local[0].length / 2));
    s.local[1] = got;
    s.pst[1] = 'spin';
    s.steal = [[0, 1]];
    step(
      'Work stealing: P1 rảnh trộm một nửa hàng đợi của P0',
      <>
        <p>
          P0 lấy {nm('G1')} ra chạy. P1 không có việc nên M1 thành <b>spinning M</b> và chạy <code>findRunnable()</code> theo thứ tự: local
          queue của mình → global queue (cứ 61 lượt lập lịch lại xem global trước, để G ở đó không bị bỏ đói) → hỏi netpoller → trộm của P
          khác.
        </p>
        <p>
          Trộm: chọn P nạn nhân theo thứ tự ngẫu nhiên, lấy <b>một nửa</b> local queue của nó (P0 còn 11 G → P1 lấy 6) bằng thao tác CAS,
          không cần khoá chung. Lấy một nửa thay vì một cái để khỏi phải trộm lại liên tục.
        </p>
      </>,
      '@spawn',
      [log.os('P1: findRunnable → steal 6 G from P0')],
      ['p0', 'p1'],
    );

    const got2 = s.local[1].splice(0, Math.ceil(s.local[1].length / 2));
    s.local[2] = got2;
    const got3 = s.local[0].splice(0, Math.ceil(s.local[0].length / 2));
    s.local[3] = got3;
    s.steal = [
      [1, 2],
      [0, 3],
    ];
    for (let p = 1; p < NP; p++) s.run[p] = s.local[p].shift()!;
    s.pst = ['run', 'run', 'run', 'run'];
    tick();
    step(
      'P2, P3 cũng trộm: 4 lõi cùng bận',
      <>
        <p>
          P2 trộm 3 G của P1, P3 trộm 3 G của P0. Sau vài micro giây tải đã chia đều, mỗi P chạy một G và còn 2 G chờ trong hàng riêng.
          Không có bộ điều phối trung tâm nào phải chia việc, và hàng đợi riêng giúp gần như không tranh khoá.
        </p>
        <p className="muted">
          Dòng thời gian ở dưới: mỗi ô là 5 ms, số trong ô là G đang chạy trên P đó.
        </p>
      </>,
      '@spawn',
      [log.os('P2: steal 3 from P1 · P3: steal 3 from P0'), log.ok('4/4 P đang chạy')],
      ['p1', 'p2', 'p3'],
    );
  } else {
    s.global = [...GS];
    step(
      'Mỗi kết nối một VT: chúng vào hàng đợi chung của ForkJoinPool',
      <>
        <p>
          Thread nhận kết nối (Tomcat acceptor) là platform thread, không phải carrier, nên <code>vts.submit(...)</code> đẩy VT vào{' '}
          <b>submission queue</b> chung của ForkJoinPool. Tạo một VT chỉ là tạo một object và một continuation: cỡ 1 µs, vài trăm byte.
        </p>
        <p>
          Quy tắc quan trọng nhất: <b>không pool virtual thread</b>. Mỗi tác vụ một VT mới. Muốn giới hạn đồng thời thì dùng{' '}
          <code>Semaphore</code>, không dùng số thread.
        </p>
      </>,
      '@spawn',
      [log.app(`newVirtualThreadPerTaskExecutor: submit ×${fmt(N)}`), log.os('submission queue: 12 VT (vẽ đại diện)')],
      ['global'],
    );
    for (let p = 0; p < NP; p++) s.run[p] = s.global.shift()!;
    s.pst = ['run', 'run', 'run', 'run'];
    step(
      'Carrier thức dậy, mỗi carrier mount một VT',
      <>
        <p>
          Bốn carrier lấy việc từ submission queue và <b>mount</b> {list(s.run)}: chép vài frame trên cùng của stack từ heap vào stack của
          carrier (chép lười, frame sâu hơn chỉ chép khi cần), rồi chạy tiếp. <code>Thread.currentThread()</code> trả về VT, carrier bị ẩn đi.
        </p>
        <p>
          ForkJoinPool cũng có <b>work stealing</b>: VT được đánh thức từ một carrier sẽ vào deque riêng của carrier đó, carrier rảnh thì
          trộm từ đầu kia của deque người khác. Khác Go ở chỗ mỗi lần trộm lấy <b>một</b> task, không lấy một nửa.
        </p>
      </>,
      '@spawn',
      [log.os('worker-1..4: mount VT1..VT4')],
      ['p0', 'p1', 'p2', 'p3', 'global'],
    );
    tick();
    step(
      'Mount/unmount rẻ vì không vào kernel',
      <>
        <p>
          Đổi VT trên một carrier là việc của JVM: lưu continuation ra heap và nạp continuation khác, tốn cỡ dưới 1 µs. So với đổi thread OS
          (1–5 µs trực tiếp, cộng cache/TLB nguội) thì rẻ hơn nhiều, nhưng lợi ích chính không phải tốc độ đổi mà là <b>số lượng</b>: hàng
          triệu VT đang chờ chỉ tốn heap.
        </p>
        <p className="muted">Dòng thời gian ở dưới: mỗi ô là 5 ms, số trong ô là VT đang chạy trên carrier đó.</p>
      </>,
      '@spawn',
      [log.ok('4/4 carrier đang chạy')],
      ['p0', 'p1', 'p2', 'p3'],
    );
  }

  /* ===== Kịch bản ===== */
  if (sc === 'io') scIo();
  else if (sc === 'syscall') scSys();
  else if (sc === 'cpu') scCpu();
  else scPin();

  /* ===== Phần kết chung ===== */
  step(
    'Cùng ý tưởng ở Node, C#, Rust',
    <>
      <p>
        <b>Node</b>: không có green thread. Một thread JS chạy event loop trên epoll, <code>await</code> trả quyền cho loop. File I/O, DNS{' '}
        <code>lookup</code>, <code>crypto.pbkdf2</code>, zlib chạy trên threadpool của libuv, mặc định chỉ 4 thread (
        <code>UV_THREADPOOL_SIZE</code>). Một vòng CPU dài chặn <i>mọi</i> request.
      </p>
      <p>
        <b>C#</b>: <code>async/await</code> biến hàm thành state machine; <code>await</code> trả thread về ThreadPool. Gọi{' '}
        <code>.Result</code>/<code>.Wait()</code> là chặn thật một thread pool; khi mọi thread đều chặn như vậy, pool chỉ thêm thread từ từ
        (cỡ 1–2 thread mỗi giây sau mức MinThreads) và cả server đứng: <b>ThreadPool starvation</b>.
      </p>
      <p>
        <b>Rust/tokio</b>: gần Go nhất (worker = số lõi, local queue 256, trộm một nửa) nhưng <b>không ngắt</b> task: vòng CPU dài hay{' '}
        <code>std::fs::read</code> chặn cả worker. Việc chặn đưa sang <code>spawn_blocking</code> (pool riêng, tối đa 512 thread).
      </p>
    </>,
    '@spawn,@net,@file,@cpu,@lock',
    [log.app('Go/Java VT: code chặn, runtime lo · Node/C#/Rust: async tường minh')],
  );

  const tip: Record<Sc, string> = {
    io: 'Thử kịch bản "syscall chặn" để thấy số thread tăng vọt, hoặc "vòng lặp CPU" để thấy preemption.',
    syscall: 'Thử N = 1 000 và N = 1 000 000 để thấy giới hạn 10 000 thread của Go, rồi đổi sang Java để so cơ chế bù carrier.',
    cpu: 'Đổi runtime giữa Go và Java: cùng 4 việc CPU dài, Go chia lượt sau 10 ms còn VT giữ carrier tới khi xong.',
    pin: 'So Java 21 với Java 25: cùng đoạn synchronized, một bản ghim cả 4 carrier, một bản thì không.',
  };
  step(
    'Tổng kết',
    <>
      <ul>
        <li>
          {J ? 'Virtual thread' : 'Goroutine'} rẻ vì <b>chờ I/O không giữ thread OS</b>: runtime park nó ở poller (epoll) và cho thread
          chạy việc khác. N lớn chỉ tốn vài KB mỗi đơn vị.
        </li>
        <li>
          Runtime không cứu được ba thứ: <b>syscall chặn thật</b> (file, cgo/JNI) vẫn giữ thread; <b>CPU</b> vẫn chỉ có số lõi;{' '}
          <b>tài nguyên phía sau</b> (pool DB, khoá, API ngoài) vẫn có giới hạn. Phải tự đặt giới hạn bằng semaphore + timeout.
        </li>
        <li>
          Go ngắt G chạy quá 10 ms bằng tín hiệu (từ 1.14); VT của Java và task của tokio không bị ngắt. Java 21–23 ghim carrier khi chặn
          trong <code>synchronized</code>; JDK 24+ đã bỏ (JEP 491), còn native frame thì vẫn ghim.
        </li>
      </ul>
      <p>{tip[sc]}</p>
    </>,
    '@spawn',
    [log.ok(`${RT_LABEL[rt]} · ${scName[sc]} · N=${fmt(N)}`)],
  );

  return r.frames;

  /* ---------------- I/O mạng ---------------- */
  function scIo() {
    const g0 = s.run[0]!;
    s.net.push(g0);
    s.run[0] = next(0);
    s.hl = [];
    tick();
    step(
      `${nm(g0)} query DB: socket chưa có dữ liệu → park ở poller`,
      J ? (
        <>
          <p>
            pgjdbc đọc socket qua API của JDK. Khi gọi từ VT, JDK để socket ở chế độ non-blocking: <code>read()</code> trả EAGAIN → JDK đăng ký
            fd với <b>Poller</b> (một thread chạy <code>epoll_wait</code>) rồi park VT. Park trên VT = <b>unmount</b>: frame của {nm(g0)} chép
            ra heap, carrier 0 mount ngay {nm(s.run[0]!)}.
          </p>
          <p>
            Code của bạn vẫn viết kiểu chặn (<code>queryForObject</code> trả về giá trị), không cần <code>CompletableFuture</code>. Driver nào
            đọc socket bằng native code (JNI) thì không được hưởng điều này.
          </p>
        </>
      ) : (
        <>
          <p>
            Mọi <code>net.Conn</code> trong Go đều non-blocking và đã được đăng ký với epoll (edge-triggered) ngay lúc tạo. <code>read()</code>{' '}
            trả <code>EAGAIN</code> → runtime gọi <code>gopark</code>: {nm(g0)} chuyển sang trạng thái chờ, gắn vào pollDesc của fd.
          </p>
          <p>
            M0 <b>không</b> bị chặn: nó quay lại <code>schedule()</code> và chạy {nm(s.run[0]!)} trên P0. Code trông như chặn (
            <code>db.QueryRow(...)</code>), nhưng bên dưới là một event loop giống Node mà runtime làm hộ.
          </p>
        </>
      ),
      '@net',
      J
        ? [log.os(`${nm(g0)}: read(fd=23) = EAGAIN → Poller.register`), log.os(`carrier 0: unmount ${nm(g0)}, mount ${nm(s.run[0]!)}`)]
        : [log.os(`read(fd=23) = -1 EAGAIN`), log.os(`${g0}: gopark (IO wait) · P0 → ${s.run[0]}`)],
      ['net', 'p0'],
    );

    const parked: string[] = [];
    for (let p = 1; p < NP; p++) {
      parked.push(s.run[p]!);
      s.net.push(s.run[p]!);
      s.run[p] = next(p);
    }
    tick();
    step(
      `Ba ${J ? 'carrier' : 'P'} còn lại cũng vậy: ${list(parked)} chờ mạng`,
      <>
        <p>
          {list(parked)} cũng gửi query rồi park. Bốn {G} đang chờ DB, nhưng <b>không thread OS nào bị chặn</b>: cả 4{' '}
          {J ? 'carrier' : 'M'} đang chạy {list(s.run)}.
        </p>
        <p>
          Với thread-per-request truyền thống, 4 request chờ DB = 4 thread nằm ngủ trong kernel, và thread thứ 5 phải được tạo hoặc request
          phải xếp hàng.
        </p>
      </>,
      '@net',
      [log.os(`${list(parked)}: park (IO wait)`), log.ok('4 đang chờ mạng · 0 thread bị chặn')],
      ['net', 'p1', 'p2', 'p3'],
    );

    const round = () => {
      const out: string[] = [];
      for (let p = 0; p < NP; p++) {
        if (s.run[p]) {
          out.push(s.run[p]!);
          s.net.push(s.run[p]!);
          s.run[p] = null;
        }
      }
      fill();
      return out;
    };
    const out1 = round();
    tick();
    step(
      `Vòng tiếp: ${list(out1)} cũng park`,
      <>
        <p>
          Mỗi {G} chạy vài chục micro giây (parse request, dựng câu SQL) rồi lại chờ mạng. Thời gian CPU thật rất nhỏ so với thời gian chờ:
          đó là lý do một máy 4 lõi giữ được hàng chục nghìn kết nối.
        </p>
        <p className="muted">
          Poller giữ {s.net.length} {G}. Đây chỉ là danh sách trong bộ nhớ, không phải thread.
        </p>
      </>,
      '@net',
      [log.os(`park: ${list(out1)}`)],
      ['net'],
    );

    const out2 = round();
    s.pst = ['idle', 'idle', 'idle', 'idle'];
    s.sysmon = J ? ['Poller: epoll_wait()', 'carrier park chờ việc'] : ['M ngủ trên futex', '1 M chặn trong epoll_wait'];
    tick();
    step(
      `Cả 12 ${G} chờ DB: ${J ? 'carrier' : 'P'} rảnh, số thread không đổi`,
      J ? (
        <>
          <p>
            {list(out2)} park nốt. Không còn VT nào chạy được: carrier park chờ việc, chỉ Poller thread nằm trong <code>epoll_wait</code>.
            CPU ≈ 0%.
          </p>
          <p>
            Với N = {fmt(N)}: {fmt(N)} VT đang chờ chỉ tốn heap cho stack chunk, cỡ vài KB mỗi VT (≈ {mem(memG)}). Số carrier vẫn là 4.
          </p>
        </>
      ) : (
        <>
          <p>
            {list(out2)} park nốt. Không còn G nào chạy được: M thả P rồi ngủ trên futex (<code>stopm</code>), một M gọi{' '}
            <code>netpoll(block)</code> tức <code>epoll_wait</code> để chờ dữ liệu. CPU ≈ 0%.
          </p>
          <p>
            Với N = {fmt(N)}: {fmt(N)} goroutine đang chờ, mỗi cái cỡ 2–8 KB stack (handler HTTP thật thường 4–8 KB) ≈ {mem(memG)}. Số thread
            vẫn là 5.
          </p>
        </>
      ),
      '@net',
      [log.os(J ? 'Poller: epoll_wait(epfd, …, -1)' : 'M0: netpoll(block) → epoll_wait'), log.ok(`threads=${s.threads}`)],
      ['net', 'sysmon'],
    );

    const ready = ['G3', 'G7'];
    s.net = s.net.filter((g) => !ready.includes(g));
    s.global.push(...ready);
    s.pst[0] = 'spin';
    s.pst[1] = 'spin';
    s.sysmon = J ? ['Poller: 2 fd sẵn sàng', '→ unpark 2 VT'] : ['netpoll: 2 G sẵn sàng', '→ injectglist + startm'];
    step(
      `DB trả kết quả: epoll báo fd của ${list(ready)} sẵn sàng`,
      J ? (
        <>
          <p>
            <code>epoll_wait</code> trả về 2 sự kiện. Poller gọi <code>unpark</code> cho {list(ready)}: continuation của chúng được submit lại
            vào ForkJoinPool (hàng đợi chung, vì Poller không phải carrier) và một carrier được đánh thức.
          </p>
        </>
      ) : (
        <>
          <p>
            <code>epoll_wait</code> trả về 2 sự kiện. Runtime tra pollDesc → ra {list(ready)}, chuyển chúng sang runnable bằng{' '}
            <code>injectglist</code>: M không cầm P thì đẩy vào global queue và đánh thức P rảnh (<code>startm</code>).
          </p>
          <p>
            Ngoài ra netpoller còn được hỏi không chặn ở mỗi lần <code>findRunnable</code>, và sysmon hỏi nếu đã hơn 10 ms chưa ai hỏi, nên G
            sẵn sàng không phải đợi lâu.
          </p>
        </>
      ),
      '@net',
      [log.net('epoll_wait → 2 events (fd=25, fd=29)'), log.os(`${list(ready)} → runnable`)],
      ['net', 'global'],
    );

    s.run[0] = s.global.shift()!;
    s.run[1] = s.global.shift()!;
    s.pst[0] = 'run';
    s.pst[1] = 'run';
    tick();
    step(
      `${list(ready)} chạy tiếp từ đúng dòng đã dừng`,
      <>
        <p>
          {list(ready)} chạy tiếp ngay sau lời gọi query, với mọi biến cục bộ còn nguyên trên stack của nó. Lúc này mới là "phép màu": hàm
          viết tuần tự, nhưng giữa hai dòng code {G} đã rời CPU hàng chục mili giây.
        </p>
        <p className="muted">
          {J ? 'VT có thể chạy tiếp trên carrier khác carrier cũ: đừng dựa vào thread hiện tại (ví dụ ThreadLocal của carrier).' : 'G có thể chạy tiếp trên P/M khác lúc trước: đừng giả định thread cố định.'}
        </p>
      </>,
      '@net',
      [log.app(`${list(ready)}: rows=1, render`)],
      ['p0', 'p1'],
    );

    s.done.push(...ready);
    s.run[0] = null;
    s.run[1] = null;
    s.pst[0] = 'idle';
    s.pst[1] = 'idle';
    s.sysmon = J ? ['Poller: epoll_wait()', ''] : ['ngủ 20 µs → 10 ms', ''];
    step(
      `${list(ready)} ghi response và kết thúc`,
      <>
        <p>
          Ghi response cũng là I/O mạng: nếu socket buffer đầy thì {G} park lần nữa cho tới khi ghi được. Xong việc, {G} kết thúc và{' '}
          {J ? 'VT trở thành rác cho GC dọn' : 'được trả về danh sách G rảnh của P để tái sử dụng (gfree)'}.
        </p>
      </>,
      '@spawn',
      [log.ok(`${list(ready)}: 200 OK`)],
      ['p0', 'p1'],
    );

    s.global.push(...s.net);
    s.net = [];
    let guard = 0;
    while ((s.global.length || s.run.some(Boolean)) && guard++ < 10) {
      fill();
      tick();
      for (let p = 0; p < NP; p++) {
        if (s.run[p]) {
          s.done.push(s.run[p]!);
          s.run[p] = null;
        }
      }
    }
    s.pst = ['idle', 'idle', 'idle', 'idle'];
    step(
      `Các phản hồi còn lại về dần: 12/12 xong, vẫn ${s.threads} thread`,
      <>
        <p>
          Các {G} còn lại lần lượt được đánh thức, chạy vài ms rồi trả lời. Suốt quá trình số thread OS không đổi: {s.threads}. Mọi việc chờ
          nằm ở poller, mọi việc chạy chia nhau 4 lõi.
        </p>
      </>,
      '@net',
      [log.ok(`12/12 done · threads=${s.threads}`)],
      [],
    );

    step(
      `Phép tính cho N = ${fmt(N)}: bộ nhớ`,
      <>
        <p>
          {J ? 'Virtual thread' : 'Goroutine'}: ~4 KB × {fmt(N)} ≈ <b>{mem(memG)}</b>, cộng {J ? 4 : 5} thread OS. Thread-per-request: mỗi
          thread đặt trước 1 MB stack (Java <code>-Xss</code> mặc định; pthread trên Linux mặc định 8 MB) ≈ <b>{mem(N * 1024)}</b> bộ nhớ
          ảo. Phần thật sự chiếm RAM nhỏ hơn (chỉ các trang đã chạm tới), nhưng mỗi thread còn là một task trong kernel.
        </p>
        <p>
          Giới hạn thường gặp trước khi hết RAM: <code>pids.max</code> của container, <code>ulimit -u</code>,{' '}
          <code>kernel.threads-max</code>, và Tomcat mặc định chỉ 200 thread (<code>maxThreads</code>): request thứ 201 phải xếp hàng.
        </p>
      </>,
      '@spawn',
      [log.app(`${J ? 'VT' : 'goroutine'}: ${mem(memG)} · thread-per-request: ${mem(N * 1024)} ảo`)],
      [],
    );

    const perReqMs = 20;
    step(
      'Phép tính: thời gian đổi ngữ cảnh',
      <>
        <p>
          Giả sử mỗi request đổi ngữ cảnh 4 lần (2 lần chờ DB, 1 lần đọc request, 1 lần ghi response) và hệ thống phục vụ 50 000 req/s: 200
          000 lần đổi mỗi giây. Thread OS 1–5 µs mỗi lần (chưa tính cache nguội) → 0,2–1 lõi CPU chỉ để đổi. {J ? 'VT' : 'Goroutine'} cỡ{' '}
          {J ? '1 µs' : '0,2 µs'} → {J ? '0,2' : '0,04'} lõi.
        </p>
        <p>
          Nhưng nếu mỗi request chỉ chờ DB {perReqMs} ms thì theo định luật Little, 50 000 req/s cần 50 000 × 0,02 = <b>1 000</b> request
          đang dở cùng lúc. 1 000 thread OS vẫn chạy được. Green thread thắng rõ khi số đơn vị chờ lên hàng chục nghìn trở lên (WebSocket,
          long polling, fan-out gọi nhiều service).
        </p>
      </>,
      '@net',
      [log.app('Little: L = λ × W = 50 000 × 0,02 s = 1 000 đang dở')],
      [],
    );

    s.net = [...GS];
    s.done = [];
    s.sysmon = J ? ['VT đang chờ: tăng mãi', 'không ai đóng'] : ['goroutine: tăng mãi', 'runtime.NumGoroutine()'];
    step(
      `Rẻ không có nghĩa là miễn phí: ${G} chờ mãi = rò rỉ`,
      <>
        <p>
          Nếu query không có timeout và DB treo (hoặc client mở kết nối rồi im lặng), {G} park ở poller <b>mãi mãi</b>. Không crash, không
          log, chỉ có bộ nhớ tăng dần: rò rỉ 1 000 000 {G} ≈ 4 GB, kèm mọi object mà stack của chúng còn trỏ tới.
        </p>
        <p>
          Luôn đặt deadline: {J ? <code>socketTimeout</code> : <code>context.WithTimeout</code>} cho query,{' '}
          {J ? <>timeout của HTTP client</> : <code>conn.SetReadDeadline</code>} cho kết nối. Theo dõi số {G}:{' '}
          {J ? <code>jcmd &lt;pid&gt; Thread.dump_to_file -format=json</code> : <code>/debug/pprof/goroutine</code>}
          {J ? ' (jstack không liệt kê virtual thread).' : '.'}
        </p>
      </>,
      '@net',
      [log.warn(J ? 'virtual threads: 12 → 48 210 → 391 554 (tăng mãi)' : 'go_goroutines 12 → 48 210 → 391 554 (tăng mãi)')],
      ['net'],
    );

    s.net = [];
    const poolN = J ? 10 : 20;
    s.side = GS.slice(0, 4).map((g, i) => ({ g, tag: `conn#${i + 1}` }));
    s.sideTitle = `Pool kết nối DB (${poolN} conn)`;
    s.sideSub = `${fmt(Math.max(0, N - poolN))} ${G} đang chờ conn`;
    s.done = GS.slice(4);
    const wait = (N / poolN) * 0.05;
    step(
      `Bẫy: ${fmt(N)} ${G} cùng gọi DB, nhưng DB không có ${fmt(N)} kết nối`,
      J ? (
        <>
          <p>
            HikariCP mặc định <code>maximumPoolSize = 10</code>. {fmt(N)} VT cùng xin conn: 10 VT có conn, phần còn lại park chờ (rẻ). Mỗi
            query 50 ms → người cuối hàng chờ ≈ {fmt(N)} / 10 × 50 ms = <b>{sec(wait)}</b>.
          </p>
          <p>
            {wait > 30 ? (
              <>
                Quá <code>connectionTimeout</code> 30 s → <code>SQLTransientConnectionException</code> hàng loạt.{' '}
              </>
            ) : (
              <>Chưa vượt <code>connectionTimeout</code> 30 s, nhưng p99 đã bằng {sec(wait)}. </>
            )}
            VT làm đồng thời rẻ đi, nhưng <b>DB không vì thế mà nhận thêm kết nối</b>. Giới hạn ở cửa vào bằng <code>Semaphore</code> và trả
            503 sớm còn hơn để hàng đợi dài vô hạn.
          </p>
        </>
      ) : (
        <>
          <p>
            <code>database/sql</code> mặc định <code>MaxOpenConns = 0</code> = <b>không giới hạn</b>: {fmt(N)} goroutine mở tới {fmt(N)} kết
            nối, PostgreSQL (<code>max_connections = 100</code>) trả <code>FATAL: sorry, too many clients already</code>.
          </p>
          <p>
            Đặt <code>SetMaxOpenConns(20)</code>: 20 G có conn, phần còn lại park chờ (rẻ). Query 50 ms → người cuối hàng chờ ≈ {fmt(N)} / 20 ×
            50 ms = <b>{sec(wait)}</b>. Phải có <code>context</code> timeout và giới hạn ở cửa vào: goroutine làm đồng thời rẻ đi, DB thì không.
          </p>
        </>
      ),
      '@pool',
      J
        ? [log.warn(`HikariPool-1 - Connection is not available, request timed out after 30000ms`), log.app(`chờ conn ≈ ${sec(wait)}`)]
        : [log.warn('pq: sorry, too many clients already'), log.app(`MaxOpenConns=20 → chờ conn ≈ ${sec(wait)}`)],
      ['side'],
    );
  }

  /* ---------------- Syscall chặn thật ---------------- */
  function scSys() {
    step(
      'Syscall ngắn không tốn thread',
      J ? (
        <>
          <p>
            Lệnh ngắn như ghi log ra stdout (một <code>write(2)</code> vài µs) chặn carrier trong vài micro giây rồi trả về. Không ai để ý, không
            ai bù thread. Vấn đề chỉ bắt đầu khi syscall <b>lâu</b>.
          </p>
        </>
      ) : (
        <>
          <p>
            Trước mỗi syscall, runtime gọi <code>entersyscall</code>: P0 vẫn gắn với M0 nhưng chuyển sang trạng thái <code>_Psyscall</code>.
            Syscall ngắn (ghi log ra stdout vài µs) trả về trước khi sysmon kịp để ý, <code>exitsyscall</code> lấy lại đúng P0 theo đường
            nhanh. Không tạo thread nào.
          </p>
        </>
      ),
      '@file',
      [log.os(`${nm(s.run[0]!)}: write(1, …) = 120 (4 µs)`)],
      ['p0'],
    );

    const g0 = s.run[0]!;
    s.pst[0] = 'sys';
    s.sysmon = J ? ['file I/O: carrier bị', 'chiếm, không unmount'] : ['P0: _Psyscall', 'đã 0 µs…'];
    tick();
    step(
      `${nm(g0)} đọc file template trên NFS chậm: syscall chặn thật`,
      J ? (
        <>
          <p>
            <code>Files.readString</code> gọi <code>read(2)</code>. File thường không dùng được epoll, nên JDK không có cách nào park VT chờ
            "file sẵn sàng": VT vẫn mount và <b>carrier bị chặn trong kernel</b> cùng nó (JDK gọi là capture).
          </p>
        </>
      ) : (
        <>
          <p>
            <code>os.ReadFile</code> gọi <code>read(2)</code>. epoll không hỗ trợ file thường (<code>epoll_ctl</code> trả <code>EPERM</code>
            ), nên file không đi qua netpoller: <b>M0 bị kernel giữ</b> cùng {nm(g0)}. NFS chậm 200 ms thì M0 kẹt 200 ms. Lời gọi cgo cũng
            đi đường này.
          </p>
          <p>
            P0 đang ở <code>_Psyscall</code>, các G trong hàng đợi của P0 ({list(s.local[0])}) tạm thời không ai chạy.
          </p>
        </>
      ),
      '@file',
      [log.os(`${nm(g0)}: read(fd=7, "/mnt/nfs/tpl.html") … đang chặn`)],
      ['p0'],
    );

    s.sysmon = J ? ['ForkJoinPool:', 'managedBlock → bù'] : ['P0 kẹt > 20 µs', '→ retake + handoffp'];
    step(
      J ? 'Thread của carrier 0 đang ở trạng thái gì?' : 'M0 đang ở đâu? Trạng thái D trong kernel',
      <>
        <p>
          Thread đang chờ đĩa/NFS nằm ở trạng thái <b>D</b> (uninterruptible sleep): <code>ps -L -o tid,stat,wchan -p &lt;pid&gt;</code> thấy{' '}
          <code>D</code> và hàm kernel đang chờ (vd <code>rpc_wait_bit_killable</code>). Kill cũng không thoát ngay, và load average của Linux
          đếm cả task D: load tăng dù CPU rảnh.
        </p>
        <p className="muted">NFS mount kiểu hard (mặc định) có thể chờ server mãi mãi. Đó là lý do đừng đọc file mạng trên đường xử lý request.</p>
      </>,
      '@file',
      [log.os(`tid 4127 ${J ? 'worker-1' : 'M0'}: stat=D wchan=rpc_wait_bit_killable`)],
      ['p0'],
    );

    s.side.push({ g: g0, tag: s.m[0] });
    s.m[0] = newM();
    s.threads++;
    s.run[0] = next(0);
    s.pst[0] = 'run';
    s.sideTitle = J ? 'Carrier bị chặn (file I/O)' : 'M bị chặn trong syscall';
    sideCount();
    tick();
    step(
      J ? `ForkJoinPool bù: thêm ${s.m[0]} để vẫn đủ 4 carrier chạy` : `sysmon tước P0, trao cho M mới (${s.m[0]})`,
      J ? (
        <>
          <p>
            Trước khi gọi thao tác file, JDK báo cho ForkJoinPool (<code>managedBlock</code>) rằng carrier sắp bị chặn. Pool <b>bù</b> bằng
            một worker mới ({s.m[0]}) để vẫn có 4 carrier chạy VT. Số thread của pool tạm thời vượt parallelism.
          </p>
          <p>
            Giới hạn bù: <code>jdk.virtualThreadScheduler.maxPoolSize</code>, mặc định <b>256</b>.
          </p>
        </>
      ) : (
        <>
          <p>
            sysmon là thread riêng không cần P, ngủ 20 µs → 10 ms giữa các vòng. Nó thấy P0 kẹt ở <code>_Psyscall</code> quá một nhịp (≥ 20
            µs) trong khi P0 còn G chờ, nên <b>tước P0</b> khỏi M0 (<code>retake</code>) và trao cho M khác (<code>handoffp</code> →{' '}
            <code>startm</code>): lấy M đang ngủ, không có thì <code>clone()</code> thread mới.
          </p>
          <p>
            {s.m[0]} cầm P0 chạy {nm(s.run[0]!)}. Số thread: 5 → {s.threads}. M0 vẫn kẹt trong kernel cùng {nm(g0)}, nhưng không còn giữ P.
          </p>
        </>
      ),
      '@file',
      J
        ? [log.os(`ForkJoinPool: compensate → start ${s.m[0]}`), log.os(`threads: 4 → ${s.threads}`)]
        : [log.os(`sysmon: retake P0 (syscall) → handoffp → startm ${s.m[0]}`), log.os(`threads: 5 → ${s.threads}`)],
      ['p0', 'side', 'sysmon'],
    );

    const moved: string[] = [];
    for (let p = 1; p < NP; p++) {
      moved.push(s.run[p]!);
      s.side.push({ g: s.run[p]!, tag: s.m[p] });
      s.m[p] = newM();
      s.threads++;
      s.run[p] = next(p);
    }
    sideCount();
    tick();
    step(
      `${list(moved)} cũng đọc file: thêm 3 thread`,
      <>
        <p>
          Mỗi {G} kẹt trong <code>read(2)</code> giữ riêng một thread OS. Ba {J ? 'carrier' : 'P'} còn lại lặp đúng quy trình: thread cũ
          kẹt, thread mới ({s.m.slice(1).join(', ')}) nhận chỗ chạy. Tổng thread: <b>{s.threads}</b>.
        </p>
        <p>Các {G} khác vẫn chạy bình thường: đó là điểm tốt của cơ chế này. Cái giá là số thread chạy theo số lệnh chặn đang dở.</p>
      </>,
      '@file',
      [log.os(`threads: ${s.threads - 3} → ${s.threads}`)],
      ['side', 'p1', 'p2', 'p3'],
    );

    const moved2: string[] = [];
    for (let p = 0; p < NP; p++) {
      if (!s.run[p]) continue;
      moved2.push(s.run[p]!);
      s.side.push({ g: s.run[p]!, tag: s.m[p] });
      s.m[p] = newM();
      s.threads++;
      s.run[p] = next(p);
      s.pst[p] = s.run[p] ? 'run' : 'idle';
    }
    sideCount();
    tick();
    step(
      `Vòng tiếp: ${list(moved2)} cũng kẹt → ${s.threads} thread`,
      <>
        <p>
          Request nào cũng đọc file template, nên vòng tiếp theo lại thêm {moved2.length} thread. Số thread tỉ lệ với{' '}
          <b>số lệnh chặn đang dở cùng lúc</b> = tốc độ request × thời gian chặn. 500 req/s × 200 ms NFS = 100 thread kẹt thường trực;
          NFS chậm lên 2 s là 1 000 thread.
        </p>
      </>,
      '@file',
      [log.os(`threads=${s.threads} (${s.side.length} ${J ? 'carrier' : 'M'} trong read)`)],
      ['side'],
    );

    const back = s.side.shift()!;
    if (J) s.done.push(back.g);
    else s.global.push(back.g);
    sideCount();
    s.sysmon = J ? ['worker thừa sẽ rảnh', 'rồi tự kết thúc'] : ['M0 không có P', '→ ngủ, chờ dùng lại'];
    tick();
    step(
      `200 ms sau: read của ${nm(back.g)} trả về`,
      J ? (
        <>
          <p>
            {nm(back.g)} chưa từng unmount nên chạy tiếp ngay trên {back.tag}, ghi response rồi kết thúc. Lúc này pool có nhiều worker hơn
            parallelism; worker thừa sẽ rảnh và tự kết thúc sau một thời gian không có việc.
          </p>
        </>
      ) : (
        <>
          <p>
            <code>exitsyscall</code>: M0 thử lấy lại P cũ (đã thuộc M4) → thử P rảnh → không còn. {nm(back.g)} được đẩy vào{' '}
            <b>global queue</b> chờ P nào đó nhặt, còn M0 vào danh sách M rảnh.
          </p>
          <p>
            Thread <b>không bị huỷ</b>: Go giữ M rảnh để dùng lại, nên số thread của tiến trình gần như chỉ tăng chứ không giảm. Một đợt NFS chậm
            để lại hàng trăm thread tới khi restart.
          </p>
        </>
      ),
      '@file',
      [log.os(J ? `${back.tag}: read xong → ${nm(back.g)} chạy tiếp` : `M0: exitsyscall → no P → ${back.g} → global runq; M0 idle`)],
      ['side', 'global'],
    );

    const cg = s.run[3]!;
    if (J) {
      s.pst[3] = 'pinned';
      s.sysmon = ['JNI: ghim carrier', 'KHÔNG được bù'];
    } else {
      s.side.push({ g: cg, tag: s.m[3] });
      s.m[3] = newM();
      s.threads++;
      s.run[3] = next(3);
      s.pst[3] = s.run[3] ? 'run' : 'idle';
      s.sysmon = ['cgo call: như syscall', '→ handoffp'];
    }
    sideCount();
    tick();
    step(
      J ? `${nm(cg)} gọi thư viện native (JNI): ghim và không được bù` : `${nm(cg)} gọi cgo: M cũng bị giữ như syscall`,
      J ? (
        <>
          <p>
            Khi VT đang chạy native code (JNI hoặc hàm ngoại qua FFM) mà native code chặn, VT bị <b>ghim</b> (pinned): không unmount được, và
            ForkJoinPool <b>không bù</b> vì không biết nó chặn. Carrier 3 mất trắng. Cơ chế bù chỉ có ở những thao tác JDK biết trước là chặn
            (file I/O; <code>Object.wait()</code> trên JDK 21–23).
          </p>
          <p>Ví dụ: driver native, thư viện nén/mã hoá qua JNI, client gọi API hệ điều hành.</p>
        </>
      ) : (
        <>
          <p>
            Lời gọi C qua cgo (SQLite <code>mattn/go-sqlite3</code>, <code>confluent-kafka-go</code> bọc librdkafka…) đi qua{' '}
            <code>entersyscall</code> giống syscall: M bị code C giữ, P được trao cho M khác. Vì thế cgo chặn lâu cũng làm số thread tăng.
          </p>
          <p>
            <code>runtime.LockOSThread()</code> còn mạnh hơn: G bị buộc vào M; khi G chờ, M đó ngủ theo chứ không chạy G khác.
          </p>
        </>
      ),
      '@file',
      [J ? log.warn(`jdk.VirtualThreadPinned: ${nm(cg)} native frame, 4.1 s`) : log.os(`${cg}: cgocall → entersyscall → handoffp (threads=${s.threads})`)],
      ['p3', 'side'],
    );
    if (J) s.pst[3] = 'run';

    const limitGo = 10000;
    if (J) {
      const blocked = Math.min(N, 256);
      s.threads = 256;
      s.pst = ['sys', 'sys', 'sys', 'sys'];
      s.sideSub = `${fmt(blocked)} carrier chặn (trần 256)`;
      s.sysmon = ['maxPoolSize = 256:', 'hết bù, VT khác đứng'];
      tick(2);
      step(
        `Phóng to: ${fmt(N)} VT cùng đọc NFS chậm`,
        <>
          <p>
            Pool bù tới trần <code>maxPoolSize = 256</code> rồi dừng. 256 carrier kẹt trong <code>read</code>, 4 "chỗ chạy" đều bị chiếm, còn{' '}
            {fmt(Math.max(0, N - 256))} VT {N > 256 ? 'đứng chờ' : ''} cùng <b>mọi request khác</b> (kể cả <code>/health</code>) không có
            carrier để chạy.
          </p>
          <p>
            Không crash, không lỗi: chỉ có latency tăng vọt rồi liveness probe thất bại và Kubernetes restart pod. Khó chẩn đoán hơn một cú crash.
          </p>
        </>,
        '@file',
        [log.warn('256/256 carrier blocked in read()'), log.warn('GET /health timeout 1s (liveness probe failed)')],
        ['side', 'p0', 'p1', 'p2', 'p3'],
      );
    } else {
      const crash = N + 5 >= limitGo;
      s.threads = crash ? limitGo : N + 5;
      s.sideSub = crash ? `≥ ${fmt(limitGo)} M chặn → vượt giới hạn` : `${fmt(N)} M đang chặn`;
      s.sysmon = crash ? ['threads = 10 000', '→ fatal error'] : [`threads = ${fmt(N + 5)}`, 'chưa chạm 10 000'];
      if (crash) s.fatal = ['runtime: program exceeds 10000-thread limit', 'fatal error: thread exhaustion', '→ tiến trình chết, mọi request đang dở mất theo'];
      tick();
      step(
        `Phóng to: ${fmt(N)} goroutine cùng đọc NFS chậm`,
        crash ? (
          <>
            <p>
              Mỗi G kẹt cần một M. {fmt(N)} G kẹt cùng lúc → runtime cần hơn {fmt(limitGo)} thread, vượt giới hạn mặc định của{' '}
              <code>debug.SetMaxThreads</code> (10 000). Go không chờ, không từ chối: nó <b>crash cả tiến trình</b>.
            </p>
            <p>Chỉ cần NFS chậm vài giây đúng giờ cao điểm là đủ. Đây là sự cố thật hay gặp với ổ mạng và cgo.</p>
          </>
        ) : (
          <>
            <p>
              {fmt(N)} G kẹt → {fmt(N + 5)} thread. Chưa chạm giới hạn 10 000 của Go, nhưng mỗi thread là một task trong kernel: nếu container có{' '}
              <code>pids.max</code> (Kubernetes đặt qua <code>podPidsLimit</code>, hay gặp 1 024 hoặc 4 096) thì <code>clone()</code> trả{' '}
              <code>EAGAIN</code> và runtime chết với <code>failed to create new OS thread</code>.
            </p>
          </>
        ),
        '@file',
        crash
          ? [log.warn('runtime: program exceeds 10000-thread limit'), log.warn('fatal error: thread exhaustion')]
          : [log.warn(`threads=${fmt(N + 5)} (cat /proc/<pid>/status | grep Threads)`)],
        ['side', 'sysmon'],
      );
    }

    step(
      'Tăng giới hạn chỉ dời vấn đề',
      <>
        <p>
          {J ? (
            <>
              Nâng <code>maxPoolSize</code> lên 2 000 thì có 2 000 thread OS chờ NFS: quay lại đúng thread-per-request mà VT muốn tránh.
            </>
          ) : (
            <>
              <code>debug.SetMaxThreads(100000)</code> chỉ đổi cú crash của Go thành cú chết ở <code>pids.max</code> hoặc hết bộ nhớ kernel.
            </>
          )}{' '}
          Gốc vấn đề: tài nguyên phía sau (NFS) chậm, và không ai giới hạn số người chờ nó.
        </p>
        <p>
          Đúng hơn: giới hạn số lệnh chặn đồng thời, cache template trong RAM thay vì đọc mỗi request, và đặt timeout (mount NFS kiểu{' '}
          <code>soft,timeo=…</code> hoặc đọc qua một goroutine/thread có deadline).
        </p>
      </>,
      '@file,@limit',
      [log.app('gốc: NFS chậm + không giới hạn đồng thời')],
      [],
    );

    s.fatal = null;
    s.pst = ['run', 'run', 'run', 'run'];
    s.run = ['G5', 'G6', 'G7', 'G8'];
    s.global = [];
    s.local = [[], [], [], []];
    s.done = GS.slice(8);
    s.side = GS.slice(0, 4).map((g) => ({ g, tag: 'đọc file' }));
    s.threads = J ? 4 + Math.min(64, N) : 5 + Math.min(64, N);
    s.sideTitle = 'Đang đọc file (tối đa 64)';
    s.sideSub = `≤ 64 thread chặn · ${fmt(Math.max(0, N - 64))} ${G} chờ sem`;
    s.sysmon = J ? ['Semaphore(64)', '→ tối đa 64 bù'] : ['fileSem: 64 chỗ', '→ ≤ 64 M chặn'];
    tick();
    step(
      'Sửa: semaphore giới hạn 64 lệnh đọc file cùng lúc',
      <>
        <p>
          {J ? (
            <>
              <code>fileSem.acquire()</code> trước khi đọc: VT thứ 65 park chờ trên <code>Semaphore</code> (j.u.c, nên unmount được, không
              giữ carrier).
            </>
          ) : (
            <>
              <code>fileSem &lt;- struct{'{}'}{'{}'}</code> trước khi đọc: G thứ 65 park trên channel (rẻ, không giữ M).
            </>
          )}{' '}
          Số thread bị chặn không bao giờ vượt 64 → tổng ~{s.threads} thread dù N = {fmt(N)}.
        </p>
        <p>
          NFS vẫn chậm, nên những request cần file vẫn chậm, nhưng phần còn lại của server sống. Tách luôn đường đọc file ra một bulkhead riêng
          với timeout là bước tiếp theo.
        </p>
      </>,
      '@limit',
      [log.ok(`threads=${s.threads} (≤ 64 chặn)`), log.app(`${fmt(Math.max(0, N - 64))} ${G} chờ semaphore`)],
      ['side'],
    );

    step(
      'Đo: thấy số thread tăng là thấy triệu chứng',
      <>
        <p>
          {J ? (
            <>
              JFR có sự kiện <code>jdk.VirtualThreadPinned</code> (mặc định ghi khi bị ghim quá 20 ms) và{' '}
              <code>jdk.VirtualThreadSubmitFailed</code>. <code>jcmd &lt;pid&gt; Thread.dump_to_file -format=json</code> cho thấy VT đang ở
              đâu.
            </>
          ) : (
            <>
              <code>GODEBUG=schedtrace=1000</code> in mỗi giây một dòng: <code>gomaxprocs</code>, <code>idleprocs</code>,{' '}
              <code>threads</code>, <code>runqueue</code>. Profile <code>/debug/pprof/threadcreate</code> cho biết thread được tạo từ đâu.
            </>
          )}
        </p>
        <p>
          Chung cho mọi ngôn ngữ: <code>grep Threads /proc/&lt;pid&gt;/status</code>, <code>ps -L</code> đếm trạng thái D, và cảnh báo
          khi số thread vượt mức bình thường vài lần.
        </p>
      </>,
      '@file',
      J
        ? [log.os('jfr print --events jdk.VirtualThreadPinned rec.jfr')]
        : [log.os(`SCHED 3004ms: gomaxprocs=4 idleprocs=0 threads=${s.threads} spinningthreads=0 runqueue=37`)],
      [],
    );
  }

  /* ---------------- Vòng lặp CPU dài ---------------- */
  function scCpu() {
    s.hog = [...(s.run as string[])];
    tick();
    step(
      `4 request xuất báo cáo: mỗi cái cần 800 ms CPU`,
      <>
        <p>
          {list(s.hog)} là request xuất báo cáo: băm và nén 200 MB, toàn CPU, không chờ I/O. Cả 4 {J ? 'carrier' : 'P'} đều bận với chúng.
          Các {G} khác trong hàng đợi là request nhẹ (đọc giỏ hàng, <code>/health</code>), mỗi cái chỉ cần 1–2 ms CPU.
        </p>
      </>,
      '@cpu',
      [log.app(`${list(s.hog)}: export report (CPU 800 ms)`)],
      ['p0', 'p1', 'p2', 'p3'],
    );

    tick();
    step(
      't = +10 ms: request nhẹ đứng sau lưng',
      <>
        <p>
          Request nhẹ đang chờ trong {J ? 'hàng đợi chung' : 'local queue'}: {list(J ? s.global.slice(0, 4) : s.local.map((q) => q[0]))}…
          Chúng chỉ cần 1 ms nhưng phải đợi ai đó nhả CPU.
        </p>
        <p className="muted">Hàng ô đỏ ở dòng thời gian = lõi đang chạy việc CPU dài.</p>
      </>,
      '@cpu',
      [log.warn('runnable chờ: 8 · p99 GET /cart đang tăng')],
      [J ? 'global' : 'p0'],
    );

    tick();
    step(
      J ? 'VT chỉ nhường khi chặn' : 'Điểm nhường hợp tác: kiểm tra ở đầu mỗi hàm',
      J ? (
        <>
          <p>
            Virtual thread nhường carrier ở đúng một kiểu chỗ: khi <b>chặn</b> (I/O, khoá j.u.c, sleep) hoặc gọi <code>Thread.yield()</code>.
            Một vòng tính toán thuần không chặn lần nào nên giữ carrier tới khi xong.
          </p>
        </>
      ) : (
        <>
          <p>
            Go có hai kiểu ngắt. Kiểu <b>hợp tác</b> (có từ lâu): mỗi hàm có đoạn mở đầu kiểm tra stack, runtime muốn ngắt G thì đặt{' '}
            <code>stackguard0 = stackPreempt</code> để lần gọi hàm kế tiếp rơi vào scheduler.
          </p>
          <p>
            Lỗ hổng: vòng <code>for</code> không gọi hàm nào (vd vòng băm được inline) không bao giờ chạm điểm kiểm tra. Trước Go 1.14, một
            vòng như vậy có thể giữ P mãi và chặn luôn GC stop-the-world.
          </p>
        </>
      ),
      '@cpu',
      [log.os(J ? 'VT1: running 15 ms, no yield point' : 'G1: running 15 ms, no function call in loop')],
      [],
    );

    if (!J) {
      s.sig = [0, 1, 2, 3];
      s.sysmon = ['G chạy liền ≥ 10 ms', '→ preemptone + SIGURG'];
      step(
        'sysmon: G chạy liền 10 ms → gửi SIGURG',
        <>
          <p>
            sysmon thấy P vẫn chạy cùng một G từ ≥ 10 ms trước (<code>forcePreemptNS</code>), gọi <code>preemptone</code>: đặt cờ ngắt hợp
            tác, và từ Go 1.14 còn gửi tín hiệu <b>SIGURG</b> tới thread M đang chạy G đó (<b>async preemption</b>).
          </p>
          <p className="muted">
            Chọn SIGURG vì chương trình thường không dùng nó. Hệ quả phụ: syscall chậm có thể bị ngắt với <code>EINTR</code> nhiều hơn, Go tự
            thử lại cho bạn.
          </p>
        </>,
        '@cpu',
        [log.os('sysmon: preemptone(P0..P3) → tgkill(SIGURG)')],
        ['sysmon', 'p0', 'p1', 'p2', 'p3'],
      );

      for (let p = 0; p < NP; p++) {
        s.global.push(s.run[p]!);
        s.run[p] = null;
      }
      fill();
      s.sysmon = ['ngủ 20 µs → 10 ms', 'theo dõi P đang chạy/syscall'];
      tick();
      step(
        'Signal handler đẩy G dài ra global queue, G nhẹ được chạy',
        <>
          <p>
            Handler kiểm tra lệnh đang chạy có ở điểm an toàn (async safe point) không; nếu có, nó giả một lời gọi <code>asyncPreempt</code>:
            lưu toàn bộ thanh ghi, đưa G về runnable và đẩy vào <b>global queue</b>. P lấy G kế tiếp trong local queue: {list(s.run)}.
          </p>
          <p>Request nhẹ chờ ≈ 10 ms thay vì 800 ms.</p>
        </>,
        '@cpu',
        [log.os(`asyncPreempt: ${list(s.hog)} → global runq`), log.ok(`P0..P3 → ${list(s.run)}`)],
        ['global', 'p0', 'p1', 'p2', 'p3'],
      );

      const light1 = [...(s.run as string[])];
      s.done.push(...light1);
      s.run = [null, null, null, null];
      fill();
      tick();
      step(
        `${list(light1)} xong sau 1–2 ms, tới lượt ${list(s.run)}`,
        <>
          <p>
            Request nhẹ chạy xong rất nhanh rồi kết thúc (hoặc park chờ DB). P lại lấy G kế tiếp trong local queue. G dài vẫn nằm ở global
            queue: P chỉ xem global khi local trống, hoặc cứ 61 lượt lập lịch một lần để khỏi bỏ đói G ở đó.
          </p>
        </>,
        '@cpu',
        [log.ok(`${list(light1)}: 200 OK (chờ ~10 ms)`)],
        ['p0', 'p1', 'p2', 'p3', 'global'],
      );

      s.done.push(...(s.run as string[]));
      s.run = [null, null, null, null];
      fill();
      tick(2);
      step(
        'Local queue trống: G dài quay lại từ global queue, chia lượt',
        <>
          <p>
            Hết G nhẹ, các P nhặt lại {list(s.run)} từ global queue. Chúng sẽ lại bị ngắt mỗi ~10 ms nếu có ai chờ. Kết quả: request nhẹ chờ{' '}
            ≤ 10–20 ms; báo cáo chậm đi chút vì nhường lượt.
          </p>
          <p>
            Đây là <b>công bằng</b>, không phải thêm CPU: 4 lõi vẫn chỉ làm được 4 giây CPU mỗi giây.
          </p>
        </>,
        '@cpu',
        [log.os(`P0..P3 ← global: ${list(s.run)}`)],
        ['global', 'p0', 'p1', 'p2', 'p3'],
      );
    } else {
      tick(3);
      step(
        't = +40 ms: không ai ngắt VT',
        <>
          <p>
            Bộ lập lịch của VT <b>không chia thời gian</b> (no time-sharing), đúng ở cả JDK 21 lẫn 25. {list(s.hog)} giữ 4 carrier, 8 VT nhẹ
            vẫn nằm trong hàng đợi. Hệ điều hành vẫn chia lõi giữa carrier và các thread khác của JVM (GC, JIT), nhưng trong thế giới VT thì
            không ai nhường ai.
          </p>
        </>,
        '@cpu',
        [log.warn('GET /cart: đang chờ 40 ms, chưa được chạy')],
        ['global', 'p0', 'p1', 'p2', 'p3'],
      );

      tick(4);
      step(
        't = +80 ms: hàng đợi vẫn đứng yên',
        <>
          <p>
            Hàng đợi có thể đã dài hơn nhiều: request mới vẫn tới mỗi mili giây. Với 4 việc CPU 800 ms, request nhẹ có thể chờ tới <b>800 ms</b>{' '}
            chỉ để được chạy 1 ms. Cũng vì vậy, VT <b>không</b> phải lựa chọn tốt cho việc nặng CPU.
          </p>
        </>,
        '@cpu',
        [log.warn('p99 GET /cart = 812 ms')],
        ['global'],
      );

      s.done.push(...s.hog);
      s.run = [null, null, null, null];
      fill();
      tick();
      step(
        '800 ms sau: báo cáo xong, VT nhẹ mới được chạy',
        <>
          <p>
            {list(s.done)} xong, carrier mới nhặt {list(s.run)}. Thêm <code>Thread.yield()</code> vào vòng lặp có tác dụng nhưng là vá víu: phải
            nhớ đặt đúng chỗ, và vẫn không giới hạn được số việc nặng chạy cùng lúc.
          </p>
        </>,
        '@cpu',
        [log.ok(`${list(s.run)}: chạy (đã chờ ~800 ms)`)],
        ['p0', 'p1', 'p2', 'p3'],
      );
    }

    if (J) {
      step(
        'Ngược đời: platform thread lại xử lý tốt hơn ở đây',
        <>
          <p>
            Nếu cùng code chạy trên Tomcat 200 platform thread, kernel (CFS/EEVDF) chia lõi theo time slice vài ms: request nhẹ vẫn chen được
            vào giữa 4 việc nặng, p99 chỉ tăng vài ms. VT bỏ đi time slice ở tầng của nó, nên với tải lẫn CPU nặng và I/O, chuyển sang VT có thể
            làm p99 <b>tệ hơn</b>.
          </p>
          <p>Trước khi bật VT cho cả service, đo xem có endpoint nào tính toán dài (export, nén ảnh, mã hoá) không.</p>
        </>,
        '@cpu',
        [log.app('platform thread: p99 /cart 14 ms · virtual thread: 812 ms')],
        [],
      );
    }

    const cpuMs = 2;
    const waitS = (N * cpuMs) / 1000 / 4;
    step(
      `CPU không nhân lên theo số ${G}`,
      <>
        <p>
          Giả sử mỗi request cần 2 ms CPU. 4 lõi → tối đa 4 / 0,002 = <b>2 000 req/s</b>, dù có bao nhiêu {G}. {fmt(N)} request tới cùng lúc
          thì người cuối chờ ≈ {fmt(N)} × 2 ms / 4 = <b>{sec(waitS)}</b>.
        </p>
        <p>
          {J ? 'Virtual thread' : 'Goroutine'} giúp khi <b>chờ</b>, không giúp khi <b>tính</b>. Việc nặng CPU cần giới hạn đồng thời ≈ số
          lõi, hàng đợi có giới hạn, và đo thời gian chờ trong hàng đợi.
        </p>
      </>,
      '@cpu',
      [log.app(`N=${fmt(N)} × 2 ms / 4 lõi ≈ ${sec(waitS)}`)],
      [],
    );

    step(
      J ? 'Thêm carrier cũng không giúp' : 'Đặt GOMAXPROCS = 64 trên máy 4 lõi cũng không giúp',
      <>
        <p>
          {J ? (
            <>
              Tăng <code>jdk.virtualThreadScheduler.parallelism</code> lên 64: có 64 carrier, kernel chia 4 lõi cho 64 thread.
            </>
          ) : (
            <>
              <code>GOMAXPROCS=64</code>: 64 P, 64 M chạy cùng lúc, kernel chia 4 lõi cho chúng.
            </>
          )}{' '}
          Request nhẹ có cơ hội chen vào sớm hơn, nhưng tổng throughput không tăng, còn context switch, cache nguội và GC (số worker GC cũng theo
          số P/lõi) làm mọi thứ chậm đi một chút.
        </p>
        <p>Số "chỗ chạy" nên bằng số lõi thật sự được cấp. Muốn cách ly việc nặng thì giới hạn nó, không phải phình bộ lập lịch.</p>
      </>,
      '@cpu',
      [log.os(J ? 'parallelism=64, 4 CPU: vmstat cs tăng, req/s không đổi' : 'GOMAXPROCS=64 NumCPU=4: vmstat cs tăng, req/s không đổi')],
      [],
    );

    step(
      J ? 'Số carrier trong container' : 'GOMAXPROCS trong container: Go 1.25 đã tự xử',
      J ? (
        <>
          <p>
            <code>availableProcessors()</code> đọc giới hạn CPU của cgroup (hỗ trợ container từ JDK 10, backport 8u191): pod{' '}
            <code>limits.cpu: 2</code> → parallelism 2. Từ JDK 19, <code>requests</code> (cpu shares) không còn được tính. Ghi đè bằng{' '}
            <code>-XX:ActiveProcessorCount</code>.
          </p>
          <p>
            Lỗi hay gặp ngược lại: không đặt limit, chạy trên node 64 lõi → 64 carrier và GC 64 thread, giành CPU với pod khác.
          </p>
        </>
      ) : (
        <>
          <p>
            Pod <code>limits.cpu: 2</code> trên node 32 lõi. Trước Go 1.25: <code>GOMAXPROCS = 32</code> → 32 thread chạy song song, tiêu hết
            quota 200 ms CPU mỗi chu kỳ 100 ms chỉ trong ~6 ms, rồi bị <b>throttle ~94 ms</b>: p99 nhảy thêm gần 100 ms dù CPU trung bình thấp.
          </p>
          <p>
            Từ <b>Go 1.25</b>: trên Linux, GOMAXPROCS mặc định theo giới hạn băng thông CPU của cgroup (làm tròn lên) và tự cập nhật khi limit đổi
            (tắt bằng <code>GODEBUG=containermaxprocs=0</code>/<code>updatemaxprocs=0</code>). Bản cũ hơn: thêm{' '}
            <code>go.uber.org/automaxprocs</code> hoặc đặt biến môi trường <code>GOMAXPROCS</code>.
          </p>
        </>
      ),
      '@cpu',
      J
        ? [log.os('availableProcessors()=2 (cgroup cpu.max 200000 100000)')]
        : [log.os('cpu.max: 200000 100000 → GOMAXPROCS=2 (Go 1.25)'), log.warn('Go ≤1.24: GOMAXPROCS=32 · nr_throttled tăng đều')],
      [],
    );

    const heavy = [...s.hog];
    s.done = [];
    s.hog = heavy;
    s.global = [];
    s.local = [[], [], [], []];
    if (J) {
      s.side = heavy.map((g) => ({ g, tag: 'cpu-pool' }));
      s.sideTitle = 'Pool platform thread (2)';
      s.sideSub = 'OS chia lõi theo time slice';
      s.run = ['G5', 'G6', 'G7', 'G8'];
    } else {
      s.side = heavy.slice(2).map((g) => ({ g, tag: 'chờ sem' }));
      s.sideTitle = 'Chờ cpuSem (2 chỗ)';
      s.sideSub = '2 việc nặng chờ tới lượt';
      s.run = [heavy[0], heavy[1], 'G6', 'G7'];
    }
    s.pst = ['run', 'run', 'run', 'run'];
    tick(2);
    step(
      J ? 'Sửa: việc nặng CPU sang pool platform thread riêng' : 'Sửa: giới hạn việc nặng ở 2 chỗ, chừa P cho request nhẹ',
      J ? (
        <>
          <p>
            Chạy báo cáo trên <code>Executors.newFixedThreadPool(2)</code> (platform thread) rồi VT chỉ <code>future.get()</code> chờ (chờ
            thì unmount). Hệ điều hành chia lõi cho thread của pool theo time slice, còn 4 carrier luôn rảnh cho request nhẹ.
          </p>
          <p>Nguyên tắc: VT cho việc chờ I/O, pool cố định cho việc tính.</p>
        </>
      ) : (
        <>
          <p>
            Một semaphore 2 chỗ cho việc nặng: tối đa 2 báo cáo chạy cùng lúc, 2 cái còn lại park chờ. Luôn còn ≥ 2 P cho request nhẹ, kể cả
            khi preemption chưa kịp ra tay.
          </p>
          <p>Việc nặng hơn nữa thì tách hẳn sang worker/hàng đợi riêng (job queue) để không ăn CPU của API.</p>
        </>
      ),
      '@cpu,@limit',
      [log.ok('p99 GET /cart: 812 ms → 9 ms')],
      ['side'],
    );

    step(
      'Đo: thời gian chờ lập lịch',
      <>
        <p>
          {J ? (
            <>
              JFR <code>jdk.ExecutionSample</code> chỉ ra carrier đang tính gì; thời gian request chờ trong hàng đợi của VT không có metric sẵn,
              nên đo khoảng từ lúc nhận request tới lúc handler bắt đầu chạy.
            </>
          ) : (
            <>
              <code>runtime/metrics</code> có <code>/sched/latencies:seconds</code>: histogram thời gian G chờ từ lúc runnable tới lúc được
              chạy. <code>go tool trace</code> cho thấy từng lần preempt và P nào rảnh.
            </>
          )}{' '}
          Trên Linux: <code>cat /sys/fs/cgroup/cpu.stat</code> (<code>nr_throttled</code>), <code>top -H</code> xem thread nào ăn CPU.
        </p>
      </>,
      '@cpu',
      [log.os(J ? 'jcmd <pid> JFR.start duration=60s filename=cpu.jfr' : 'go_sched_latencies_seconds p99 = 11.2ms')],
      [],
    );
  }

  /* ---------------- Chặn sai chỗ / pinning ---------------- */
  function scPin() {
    const g0 = s.run[0]!;
    const lockName = J ? 'monitor' : 'mu';
    if (rt === 'java21') {
      s.sideTitle = 'VT chờ monitor có unmount?';
      s.sideSub = 'JDK 21: không, chúng ghim carrier';
      s.pst[0] = 'pinned';
      s.sysmon = ['monitor: VT1 giữ', 'carrier 0 BỊ GHIM'];
      tick();
      step(
        `${nm(g0)} vào synchronized, token hết hạn → gọi HTTP (50 ms)`,
        <>
          <p>
            Trên JDK 21–23, monitor của <code>synchronized</code> gắn với <b>thread OS</b> đang chạy (carrier). VT giữ monitor nên không thể
            rời carrier: lời gọi HTTP chặn socket → carrier bị chặn cùng VT. Đây là <b>pinning</b>.
          </p>
          <p>
            JFR ghi sự kiện <code>jdk.VirtualThreadPinned</code> nếu bị ghim quá 20 ms. Trên JDK 21 còn có cờ{' '}
            <code>-Djdk.tracePinnedThreads=full</code> in stack ngay lúc bị ghim.
          </p>
        </>,
        '@lock',
        [log.warn(`${nm(g0)}: pinned (monitor held) · carrier 0 blocked in read()`)],
        ['p0'],
      );

      s.pst = ['pinned', 'pinned', 'pinned', 'pinned'];
      tick();
      step(
        `${list(s.run.slice(1))} chờ vào synchronized → cũng bị ghim`,
        <>
          <p>
            Ba VT khác cũng cần token. Trên JDK 21, VT đang chờ vào monitor (<code>monitorenter</code>) <b>cũng bị ghim</b>, và ForkJoinPool{' '}
            <b>không bù</b> carrier cho trường hợp này (chỉ bù cho file I/O và <code>Object.wait()</code>).
          </p>
          <p>Cả 4 carrier đều kẹt: 1 cái chờ HTTP, 3 cái chờ khoá.</p>
        </>,
        '@lock',
        [log.warn('carrier 0..3: pinned'), log.warn('ForkJoinPool: no compensation for monitorenter')],
        ['p0', 'p1', 'p2', 'p3'],
      );

      tick(3);
      step(
        `Cả 4 carrier bị ghim: ${fmt(N)} VT khác đứng yên`,
        <>
          <p>
            8 VT trong hàng đợi, và mọi request mới (kể cả <code>GET /health</code> chẳng cần token) không có carrier để chạy. CPU gần 0% mà
            server không trả lời ai. Với N = {fmt(N)}, {fmt(Math.max(0, N - 4))} request đứng chờ.
          </p>
          <p>
            Nếu HTTP client không có timeout và API token treo, server treo theo cho tới khi liveness probe thất bại và pod bị restart.
          </p>
        </>,
        '@lock',
        [log.warn('GET /health: no response in 1s (liveness probe failed)')],
        ['global'],
      );

      step(
        'Hàng đợi phình ra mỗi mili giây',
        <>
          <p>
            Giả sử 5 000 req/s. Trong 50 ms carrier bị ghim, 5 000 × 0,05 = <b>250</b> request mới dồn vào hàng đợi. Nếu API token chậm 2 s thì
            là 10 000 request, mỗi cái giữ socket, buffer, object request trên heap. Khi carrier được thả ra, cả đám ùa vào cùng lúc, DB và API
            phía sau nhận một cú sốc tải.
          </p>
        </>,
        '@lock',
        [log.warn('submission queue: 250 → 10 000 (API token p99 = 2 s)')],
        ['global'],
      );

      tick(3);
      s.done.push(g0);
      s.run[0] = null;
      s.pst[0] = 'run';
      const nextOwner = s.run[1]!;
      s.run[0] = next(0);
      s.pst[0] = 'pinned';
      tick();
      step(
        `50 ms sau: ${nm(g0)} nhả monitor, ${nm(nextOwner)} vào; carrier 0 lại bị ghim`,
        <>
          <p>
            {nm(g0)} xong và thoát <code>synchronized</code>. {nm(nextOwner)} vào được (token giờ còn hạn nên ra nhanh). Carrier 0 nhặt{' '}
            {nm(s.run[0]!)} từ hàng đợi; nó cũng cần token → lại chờ monitor → lại ghim.
          </p>
          <p>Trong lúc khoá bị giữ lâu, mọi VT đụng tới khoá đều biến thành một carrier bị khoá chết.</p>
        </>,
        '@lock',
        [log.ok(`${nm(g0)}: done`), log.warn(`${nm(s.run[0]!)}: pinned on monitorenter`)],
        ['p0'],
      );

      step(
        'Trường hợp xấu nhất: treo hẳn',
        <>
          <p>
            Một biến thể khác: VT-A đã giữ <code>ReentrantLock</code> và park ở ngoài monitor; các VT-B giữ monitor rồi chờ khoá đó,
            làm ghim hết carrier trên JDK 21. VT-A đã sẵn sàng nhưng không còn carrier để chạy và nhả khoá: <b>không ai tiến được</b>.
            VT đang giữ monitor trên JDK 21 không thể tự unmount chỉ vì gọi một API vốn hỗ trợ park.
          </p>
          <p>Thread dump phải được đọc cùng các VT đang park và chủ khoá: CPU thấp không tự phân biệt được I/O chậm với vòng chờ tài nguyên.</p>
        </>,
        '@lock',
        [log.warn('starvation: carriers pinned, runnable lock owner cannot resume')],
        ['p0', 'p1', 'p2', 'p3'],
      );

      step(
        'Ngược đời: 200 platform thread còn chịu được lâu hơn',
        <>
          <p>
            Cùng đoạn <code>synchronized</code> trên Tomcat 200 platform thread: phải có 200 request cùng kẹt mới hết thread. Với VT, chỉ cần{' '}
            <b>4</b> (số carrier) là cả server đứng. Bật VT cho một service cũ mà không rà <code>synchronized</code> quanh I/O có thể biến một
            điểm chậm thành một vụ treo toàn bộ.
          </p>
        </>,
        '@lock',
        [log.app('platform: cần 200 thread kẹt · VT JDK 21: chỉ cần 4 carrier kẹt')],
        [],
      );

      step(
        'Chẩn đoán: JFR chỉ thẳng dòng code',
        <>
          <p>
            Sự kiện <code>jdk.VirtualThreadPinned</code> có thời gian bị ghim và stack trace, chỉ ra đúng khối <code>synchronized</code> đang
            gọi I/O. Thread dump JSON cho thấy carrier nào đang mang VT nào.
          </p>
          <p className="muted">Chạy JFR liên tục ở production (overhead ~1%) để có bằng chứng ngay lúc sự cố, thay vì cố tái hiện sau.</p>
        </>,
        '@lock',
        [log.os('jdk.VirtualThreadPinned { duration = 50.3 ms'), log.os('  at TokenCache.get(TokenCache.java:42) }')],
        [],
      );

      step(
        'Sửa trên JDK 21: ReentrantLock, và không làm I/O trong khoá',
        <>
          <p>
            Thay <code>synchronized</code> bằng <code>ReentrantLock</code>: VT chờ khoá hoặc chờ I/O khi giữ ReentrantLock đều unmount được, carrier
            được giải phóng. Nhiều thư viện đã làm đúng việc này khi hỗ trợ VT (pgjdbc, các connection pool).
          </p>
          <p>
            Nhưng khoá vẫn tuần tự hoá: 50 ms gọi HTTP trong khoá vẫn bắt mọi request cần token đợi. Sửa thật: refresh token <b>ngoài</b> khoá,
            chỉ một VT refresh (single-flight), trao token mới bằng một biến <code>volatile</code>/<code>AtomicReference</code>.
          </p>
        </>,
        '@lock',
        [log.ok('synchronized → ReentrantLock · refresh ngoài khoá')],
        [],
      );

      step(
        'Checklist trước khi bật virtual thread',
        <>
          <ul>
            <li>JDK 24+ nếu được (hết ghim do synchronized); JDK 21 thì rà synchronized/native quanh I/O, cập nhật driver và thư viện.</li>
            <li>Giới hạn tài nguyên phía sau bằng Semaphore: pool DB, API đối tác, file.</li>
            <li>Không pool VT; không dùng ThreadLocal làm cache object đắt.</li>
            <li>Tách endpoint nặng CPU sang pool platform thread.</li>
            <li>Bật JFR, cảnh báo khi có jdk.VirtualThreadPinned dài.</li>
          </ul>
        </>,
        '@spawn,@lock',
        [log.app('spring.threads.virtual.enabled=true (Spring Boot 3.2+)')],
        [],
      );

      step(
        'JDK 24+ đã bỏ ghim do synchronized, nhưng chưa hết ghim',
        <>
          <p>
            JEP 491 (JDK 24): monitor giờ gắn với VT chứ không với carrier, nên VT chặn trong <code>synchronized</code> hay chờ vào monitor đều
            unmount được. Chọn runtime "Java 25" để xem cùng đoạn code chạy thế nào.
          </p>
          <p>
            Vẫn còn ghim: khi stack có <b>native frame</b> (JNI, upcall của FFM) và khi chặn trong <b>class initializer</b>. Cờ{' '}
            <code>jdk.tracePinnedThreads</code> bị bỏ ở JDK 24; dùng JFR <code>jdk.VirtualThreadPinned</code>.
          </p>
        </>,
        '@lock',
        [log.app('JDK 24+: JEP 491 Synchronize Virtual Threads without Pinning')],
        [],
      );
    } else {
      s.net.push(g0);
      s.run[0] = next(0);
      s.pst[0] = s.run[0] ? 'run' : 'idle';
      s.sideTitle = J ? 'Chờ vào monitor (synchronized)' : 'Chờ khoá mu (sync.Mutex)';
      s.sideSub = `${nm(g0)} đang giữ ${lockName}`;
      s.sysmon = [`${lockName}: ${nm(g0)} giữ`, 'đang chờ HTTP 50 ms'];
      tick();
      step(
        J ? `${nm(g0)} vào synchronized và gọi HTTP: JDK 24+ vẫn unmount được` : `${nm(g0)} lấy mu.Lock(), token hết hạn → gọi HTTP (50 ms)`,
        J ? (
          <>
            <p>
              Từ JDK 24 (JEP 491), monitor gắn với VT chứ không với carrier. {nm(g0)} giữ monitor nhưng vẫn park ở Poller khi chờ HTTP: carrier
              0 rảnh và chạy {nm(s.run[0]!)}.
            </p>
            <p className="muted">Trên JDK 21–23, đúng đoạn code này ghim carrier 0. Chọn runtime "Java 21" để so.</p>
          </>
        ) : (
          <>
            <p>
              {nm(g0)} park ở netpoller <b>trong khi vẫn giữ mu</b>. Runtime không quan tâm: khoá chỉ là một biến trong bộ nhớ, M0 rảnh và chạy{' '}
              {nm(s.run[0]!)}. Go không có khái niệm ghim thread vì mutex.
            </p>
            <p>
              Nhưng <code>http.Client</code> mặc định <b>không có timeout</b> (<code>Timeout: 0</code>): API token treo là khoá bị giữ mãi.
            </p>
          </>
        ),
        '@lock',
        [log.app(`${nm(g0)}: lock ${lockName} · POST /oauth/token …`)],
        ['net', 'p0'],
      );

      const waiters = s.run.slice(1) as string[];
      for (let p = 1; p < NP; p++) {
        s.side.push({ g: s.run[p]!, tag: `chờ ${lockName}` });
        s.run[p] = next(p);
      }
      tick();
      step(
        `${list(waiters)} cũng cần token → park chờ khoá`,
        J ? (
          <>
            <p>
              {list(waiters)} chờ vào monitor. Trên JDK 24+ chúng <b>unmount</b> và xếp hàng chờ monitor; carrier quay lại chạy VT khác. Monitor
              của Java không hứa công bằng: ai vào trước chưa chắc được trước.
            </p>
          </>
        ) : (
          <>
            <p>
              <code>mu.Lock()</code> bị tranh: G quay (spin) vài vòng nếu đa lõi và chủ khoá đang chạy, rồi park qua semaphore của runtime (
              <code>semacquire</code>). Không thread nào bị chặn, P chạy G khác.
            </p>
          </>
        ),
        '@lock',
        [log.os(`${list(waiters)}: park (${J ? 'monitorenter' : 'sync.Mutex'})`)],
        ['side', 'p1', 'p2', 'p3'],
      );

      const more: string[] = [];
      for (let p = 0; p < NP; p++) {
        if (!s.run[p]) continue;
        more.push(s.run[p]!);
        s.side.push({ g: s.run[p]!, tag: `chờ ${lockName}` });
        s.run[p] = next(p);
      }
      for (let p = 0; p < NP; p++) s.pst[p] = s.run[p] ? 'run' : 'idle';
      s.sideSub = `${s.side.length} ${G} chờ · ${nm(g0)} giữ ${lockName}`;
      tick();
      step(
        `Các ${G} sau cũng kẹt ở khoá`,
        <>
          <p>
            {list(more)} cũng tới đoạn lấy token và park. Runtime vẫn khoẻ: số thread {s.threads}, CPU gần như rảnh. Nhưng{' '}
            <b>ứng dụng</b> đứng: mọi request cần token đang chờ một lời gọi HTTP.
          </p>
          <p>Runtime rẻ không cứu được một vùng găng (critical section) chứa I/O.</p>
        </>,
        '@lock',
        [log.warn(`${s.side.length} ${G} chờ ${lockName} · threads=${s.threads}`)],
        ['side'],
      );

      for (let p = 0; p < NP; p++) {
        if (!s.run[p]) continue;
        s.side.push({ g: s.run[p]!, tag: `chờ ${lockName}` });
        s.run[p] = null;
        s.pst[p] = 'idle';
      }
      s.sideSub = `${s.side.length} ${G} chờ · ${nm(g0)} giữ ${lockName}`;
      tick(4);
      step(
        `t = +40 ms: 4 ${J ? 'carrier' : 'P'} rảnh mà không request nào xong`,
        <>
          <p>
            Dòng thời gian trống trơn: CPU rảnh, nhưng {s.side.length} {G} (đại diện cho {fmt(N)} request) đang xếp hàng sau {nm(g0)}. Dashboard
            sẽ thấy CPU thấp, latency cao, không có lỗi: kiểu sự cố dễ đổ nhầm cho DB hay mạng.
          </p>
        </>,
        '@lock',
        [log.warn(`p99 = 52 ms · CPU 3% · ${fmt(N)} request đang chờ`)],
        ['side'],
      );

      step(
        'Tính: mỗi lần token hết hạn, bao nhiêu request kẹt?',
        <>
          <p>
            Theo định luật Little: số request kẹt = tốc độ tới × thời gian giữ khoá. 5 000 req/s × 50 ms = <b>250</b> request. API token chậm
            lên p99 = 2 s → <b>10 000</b> request cùng kẹt, giữ 10 000 kết nối client. Vì {G} rẻ nên server không chết, nhưng mọi client thấy
            timeout, và nhiều client sẽ <b>retry</b>, làm hàng dài thêm.
          </p>
        </>,
        '@lock',
        [log.app('L = λ × W = 5 000 × 2 s = 10 000 request chờ khoá')],
        ['side'],
      );

      s.net = [];
      s.run[0] = g0;
      s.pst[0] = 'run';
      const w = s.side.shift()!;
      s.global.push(w.g);
      s.sideSub = `${s.side.length} ${G} chờ · ${nm(w.g)} được trao ${lockName}`;
      s.sysmon = [`${lockName}: ${nm(g0)} → ${nm(w.g)}`, J ? 'unpark VT chờ' : 'starvation mode: FIFO'];
      tick();
      step(
        `50 ms sau: ${nm(g0)} có token, nhả khoá, đánh thức ${nm(w.g)}`,
        J ? (
          <>
            <p>
              {nm(g0)} chạy tiếp, gán token, thoát <code>synchronized</code>. JVM đánh thức một VT đang chờ monitor ({nm(w.g)}), submit lại vào
              ForkJoinPool. Token giờ còn hạn nên các VT sau chỉ giữ khoá vài micro giây.
            </p>
          </>
        ) : (
          <>
            <p>
              {nm(g0)} chạy tiếp, gán token, <code>Unlock()</code>. Các G đã chờ quá 1 ms nên mutex đang ở <b>starvation mode</b> (Go 1.9+): khoá
              được <b>trao thẳng</b> cho G đứng đầu hàng ({nm(w.g)}) theo FIFO, G mới tới không được chen ngang. Token còn hạn nên các G sau chỉ
              giữ khoá vài micro giây.
            </p>
          </>
        ),
        '@lock',
        [log.ok(`${nm(g0)}: token refreshed · unlock → ${nm(w.g)}`)],
        ['p0', 'global', 'side'],
      );

      s.done.push(g0);
      s.global.push(...s.side.map((x) => x.g));
      s.side = [];
      s.sideSub = 'không ai chờ';
      s.run[0] = null;
      let guard = 0;
      while ((s.global.length || s.run.some(Boolean)) && guard++ < 8) {
        fill();
        tick();
        for (let p = 0; p < NP; p++) {
          if (s.run[p]) {
            s.done.push(s.run[p]!);
            s.run[p] = null;
          }
        }
      }
      s.pst = ['idle', 'idle', 'idle', 'idle'];
      step(
        'Hàng chờ tan trong vài ms: mỗi người giữ khoá vài µs',
        <>
          <p>
            Khi token còn hạn, đoạn trong khoá chỉ là một phép so sánh, nên {fmt(N)} request đi qua khoá rất nhanh. Vấn đề không phải "có khoá" mà
            là <b>giữ khoá trong lúc chờ I/O</b>: mỗi lần token hết hạn, toàn bộ traffic cần token đứng 50 ms; API token chậm 10 s là đứng 10 s.
          </p>
        </>,
        '@lock',
        [log.ok(`${s.done.length}/12 done`)],
        [],
      );

      step(
        J ? 'Đổi sang ReadWriteLock cũng không cứu' : 'Đổi sang sync.RWMutex cũng không cứu',
        <>
          <p>
            Ý tưởng hay gặp: request chỉ <i>đọc</i> token nên dùng khoá đọc, chỉ lúc refresh mới khoá ghi. Nhưng refresh vẫn gọi HTTP khi đang giữ{' '}
            <b>khoá ghi</b>, và khoá ghi chặn mọi người đọc. Hơn nữa {J ? <code>ReentrantReadWriteLock</code> : <code>RWMutex</code>} còn chặn
            người đọc mới khi đã có người chờ ghi, để người ghi không bị bỏ đói. Kết quả y hệt.
          </p>
        </>,
        '@lock',
        [log.warn(J ? 'writeLock() held during HTTP → mọi readLock() chờ' : 'RWMutex.Lock() held during HTTP → mọi RLock() chờ')],
        [],
      );

      step(
        J ? 'Chỗ vẫn còn ghim trên JDK 24+' : 'Go cũng có chỗ "ghim": cgo và LockOSThread',
        J ? (
          <>
            <p>
              JEP 491 bỏ ghim do <code>synchronized</code>, nhưng VT vẫn bị ghim khi stack có <b>native frame</b> (JNI, upcall của FFM) hoặc
              khi chặn trong <b>class initializer</b> (<code>static {'{'} … {'}'}</code>). JFR <code>jdk.VirtualThreadPinned</code> vẫn là cách
              tìm ra chúng; cờ <code>jdk.tracePinnedThreads</code> đã bị bỏ ở JDK 24.
            </p>
          </>
        ) : (
          <>
            <p>
              Lời gọi <b>cgo</b> giữ M trong suốt thời gian chạy code C (P được trao đi như syscall). <code>runtime.LockOSThread()</code> buộc G
              vào M: khi G chờ, M đó ngủ theo. Thư viện GUI, một số driver và code đổi namespace mạng (<code>setns</code>) cần LockOSThread.
            </p>
          </>
        ),
        '@lock',
        [log.app(J ? 'pinned còn lại: native frame, class init' : 'cgo · LockOSThread: G gắn chặt với M')],
        [],
      );

      step(
        'Sửa: không làm I/O khi giữ khoá',
        <>
          <p>
            Refresh token <b>ngoài</b> khoá: {J ? 'một VT refresh, các VT khác chờ cùng một CompletableFuture' : <code>golang.org/x/sync/singleflight</code>}{' '}
            để chỉ một lời gọi HTTP chạy, token mới trao bằng {J ? <code>AtomicReference</code> : <code>atomic.Pointer[Token]</code>}, và refresh{' '}
            <b>trước</b> khi hết hạn (vd còn 60 s) để request không bao giờ phải chờ.
          </p>
          <p>Khoá chỉ dùng cho đoạn thao tác bộ nhớ ngắn (micro giây). Luôn đặt timeout cho HTTP client.</p>
        </>,
        '@lock',
        [log.ok('refresh nền + atomic swap: không request nào chờ token')],
        [],
      );

      step(
        'Tái hiện trước khi lên production',
        <>
          <p>
            Dựng một API token giả trả lời chậm 2 s (toxiproxy hoặc một handler <code>sleep</code>), đặt thời hạn token 10 s, rồi bắn tải bằng k6
            hay wrk. Bản sai cho thấy p99 nhảy lên ~2 s cứ mỗi 10 s; bản sửa giữ p99 phẳng. Đây là bằng chứng tốt hơn mọi lời giải thích trong
            buổi review.
          </p>
        </>,
        '@lock',
        [log.app('k6 run --vus 500 --duration 60s token-test.js')],
        [],
      );
    }

    step(
      'Đo: khoá đang làm chậm ai?',
      <>
        <p>
          {J ? (
            <>
              JFR: <code>jdk.JavaMonitorEnter</code> (chờ vào monitor quá 20 ms), <code>jdk.VirtualThreadPinned</code>. Thread dump JSON (
              <code>jcmd &lt;pid&gt; Thread.dump_to_file -format=json</code>) cho thấy VT nào đang chờ khoá nào.
            </>
          ) : (
            <>
              <code>runtime.SetMutexProfileFraction(5)</code> rồi xem <code>/debug/pprof/mutex</code> (ai giữ khoá gây chờ) và{' '}
              <code>/debug/pprof/block</code> (ai chờ). <code>go test -race</code> không giúp ở đây: code không có data race, chỉ chậm.
            </>
          )}
        </p>
      </>,
      '@lock',
      [log.os(J ? 'jfr print --events jdk.JavaMonitorEnter rec.jfr' : 'go tool pprof http://:6060/debug/pprof/mutex')],
      [],
    );
  }
}

/* ---------------- Hiển thị ---------------- */

const TW = 58;
const TH = 26;
const PX = (i: number) => 20 + i * 152;
const PY = 148;
const TL_MAX = 21;

function gTone(g: string, s: S): Tone {
  if (s.hog.includes(g)) return 'danger';
  return G_TONES[(Number(g.slice(1)) - 1) % G_TONES.length];
}

function posOf(s: S, g: string): { x: number; y: number; vis: boolean } | null {
  for (let i = 0; i < NP; i++) {
    if (s.run[i] === g) return { x: PX(i) + 72, y: PY + 64, vis: true };
    const k = s.local[i].indexOf(g);
    if (k >= 0) return { x: PX(i) + 72, y: PY + 121 + Math.min(k, 3) * 28, vis: k < 4 };
  }
  let k = s.global.indexOf(g);
  if (k >= 0) return { x: 34 + TW / 2 + Math.min(k, 3) * 62, y: 108, vis: k < 4 };
  k = s.net.indexOf(g);
  if (k >= 0) return { x: 588 + TW / 2 + Math.min(k, 4) * 62, y: 108, vis: k < 5 };
  k = s.side.findIndex((x) => x.g === g);
  if (k >= 0) return { x: 654 + TW / 2 + Math.min(k, 3) * 70, y: 212, vis: k < 4 };
  return null;
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const rtIn = String(inputs.runtime ?? 'go');
  const rt: Rt = rtIn === 'java21' || rtIn === 'java25' ? rtIn : 'go';
  const J = rt !== 'go';
  const N = Math.max(1, Number(inputs.count ?? 10000) || 10000);
  const label = (g: string) => (J ? 'VT' + g.slice(1) : g);
  const hl = (k: string) => s.hl.includes(k);
  const queued = s.global.length + s.local.reduce((a, q) => a + q.length, 0);
  const running = s.run.filter(Boolean).length;
  const stTxt: Record<PSt, string> = {
    idle: 'rảnh',
    run: 'đang chạy',
    spin: 'tìm việc',
    sys: J ? 'chặn syscall' : 'kẹt syscall',
    pinned: 'BỊ GHIM',
  };
  const tl = s.tl.slice(-TL_MAX);

  return (
    <Stage label="Bộ lập lịch M:N của goroutine và virtual thread">
      <Label x={20} y={26} size={16} weight={700}>
        {RT_LABEL[rt]} · 4 lõi · N = {fmt(N)}
      </Label>
      <Label x={940} y={26} size={16} weight={700} anchor="end" mono>
        t = {s.t} ms
      </Label>

      {/* Hàng đợi chung */}
      <Box
        x={20}
        y={40}
        w={330}
        h={96}
        title={J ? 'Hàng đợi chung (submission)' : 'Global run queue'}
        sub={`${s.global.length} ${J ? 'VT' : 'G'} · có khoá, dùng chung`}
        tone="kernel"
        active={hl('global')}
      />
      {s.global.length > 4 && (
        <Label x={288} y={113} size={13} tone="kernel" weight={700}>
          +{s.global.length - 4}
        </Label>
      )}

      {/* sysmon / bộ lập lịch */}
      <Box x={362} y={40} w={200} h={96} title={J ? 'Bộ lập lịch VT' : 'sysmon'} tone={s.fatal ? 'danger' : 'dns'} active={hl('sysmon')} />
      {s.sysmon.map((t, i) => (
        <Label key={i} x={374} y={86 + i * 20} size={12} mono tone={s.fatal ? 'danger' : undefined}>
          {t}
        </Label>
      ))}

      {/* Netpoller */}
      <Box
        x={574}
        y={40}
        w={366}
        h={96}
        title={J ? 'Poller của JDK (epoll)' : 'Netpoller (epoll)'}
        sub={`${s.net.length} ${J ? 'VT' : 'G'} đang chờ mạng · 0 thread`}
        tone="net"
        active={hl('net')}
      />
      {s.net.length > 5 && (
        <Label x={904} y={113} size={13} tone="net" weight={700}>
          +{s.net.length - 5}
        </Label>
      )}

      {/* P / carrier */}
      {[0, 1, 2, 3].map((i) => {
        const st = s.pst[i];
        const bad = st === 'pinned' || st === 'sys';
        return (
          <g key={i}>
            <Box
              x={PX(i)}
              y={PY}
              w={144}
              h={238}
              title={J ? `Carrier ${i}` : `P${i}`}
              sub={`${s.m[i]} · ${stTxt[st]}`}
              tone={bad ? 'danger' : st === 'run' ? 'ok' : 'muted'}
              active={hl(`p${i}`)}
            />
            <rect
              x={PX(i) + 12}
              y={PY + 48}
              width={120}
              height={32}
              rx={7}
              className={`tone-${bad ? 'danger' : 'muted'}`}
              style={{ fill: 'none', stroke: 'var(--tone)', strokeDasharray: '4 3' }}
            />
            {!s.run[i] && (
              <Label x={PX(i) + 72} y={PY + 69} anchor="middle" size={12} tone="muted">
                (không chạy gì)
              </Label>
            )}
            <Label x={PX(i) + 12} y={PY + 100} size={11} tone="muted" mono>
              {J ? 'deque riêng' : 'local runq'} ({s.local[i].length})
            </Label>
            {s.local[i].length > 4 && (
              <Label x={PX(i) + 72} y={PY + 232} anchor="middle" size={11} tone="muted">
                +{s.local[i].length - 4} nữa
              </Label>
            )}
          </g>
        );
      })}

      {/* Khu bên phải: thread bị chặn / chờ khoá / pool */}
      <Box x={640} y={148} w={300} h={112} title={s.sideTitle} sub={s.sideSub} tone={s.side.length ? 'danger' : 'muted'} active={hl('side')} dashed={!s.side.length} />
      {s.side.slice(0, 4).map((x, k) => (
        <Label key={k} x={654 + TW / 2 + k * 70} y={248} anchor="middle" size={11} mono tone="muted">
          {x.tag}
        </Label>
      ))}
      {s.side.length > 4 && (
        <Label x={930} y={190} anchor="end" size={12} tone="danger" weight={700}>
          +{s.side.length - 4}
        </Label>
      )}

      {/* Số liệu */}
      <Html x={640} y={264} w={300} h={128}>
        <MiniTable
          tone="muted"
          head={['chỉ số', 'giá trị']}
          rows={[
            ['thread OS', J ? `${fmt(s.threads)} carrier` : fmt(s.threads)],
            [`${J ? 'VT' : 'G'} đang chạy`, String(running)],
            ['chờ CPU (hàng đợi)', String(queued)],
            ['chờ mạng / khu phải', `${s.net.length} / ${s.side.length}`],
          ]}
          highlight={s.fatal ? [0] : []}
        />
      </Html>

      {/* Token G/VT */}
      {GS.map((g) => {
        const p = posOf(s, g);
        const tone = gTone(g, s);
        return (
          <Mover key={g} x={p ? p.x : 480} y={p ? p.y : 300} visible={!!p && p.vis}>
            <g className={`tone-${tone}`}>
              <rect x={-TW / 2} y={-TH / 2} width={TW} height={TH} rx={7} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.6 }} />
              <text x={0} y={5} textAnchor="middle" fontSize={13} fontWeight={700} className="mono">
                {label(g)}
              </text>
            </g>
          </Mover>
        );
      })}

      {/* Mũi tên trộm việc / tín hiệu ngắt */}
      {s.steal.map(([a, b], k) => (
        <Wire key={`st${k}`} from={[PX(a) + 120, PY + 200 + k * 24]} to={[PX(b) + 24, PY + 200 + k * 24]} tone="kernel" arrow="end" bend={-30} label={k === 0 ? (J ? 'trộm 1' : 'trộm ½') : undefined} active />
      ))}
      {s.sig.map((p) => (
        <Wire key={`sg${p}`} from={[462, 136]} to={[PX(p) + 72, PY]} tone="danger" arrow="end" dashed active />
      ))}
      {s.sig.length > 0 && (
        <Label x={472} y={146} size={11} tone="danger" weight={700} mono>
          SIGURG
        </Label>
      )}

      {/* Dòng thời gian */}
      <Label x={20} y={406} size={12} weight={600}>
        Dòng thời gian (mỗi ô 5 ms) · ô đỏ = CPU dài / bị chặn
      </Label>
      {[0, 1, 2, 3].map((i) => (
        <Label key={i} x={20} y={433 + i * 28} size={12} mono weight={700}>
          {J ? `C${i}` : `P${i}`}
        </Label>
      ))}
      {!s.fatal && tl.map((col, c) =>
        col.map((cell, i) => {
          const x = 50 + c * 27;
          const y = 416 + i * 28;
          const bad = !!cell && (cell.includes('#') || cell.includes('!'));
          const id = cell ? cell.replace(/[#!]/g, '') : '';
          const tone: Tone = !cell ? 'muted' : bad ? 'danger' : G_TONES[(Number(id.slice(1)) - 1) % G_TONES.length];
          return (
            <g key={`${c}-${i}`} className={`tone-${tone}`}>
              <rect
                x={x}
                y={y}
                width={25}
                height={24}
                rx={4}
                style={{
                  fill: cell ? 'var(--tone-bg)' : 'none',
                  stroke: 'var(--tone)',
                  strokeDasharray: cell ? undefined : '3 3',
                  strokeWidth: c === tl.length - 1 ? 2.2 : 1,
                }}
              />
              {cell && (
                <text x={x + 12.5} y={y + 16} textAnchor="middle" fontSize={10} fontWeight={700} className="mono">
                  {id.slice(1)}
                </text>
              )}
            </g>
          );
        }),
      )}

      {/* Chi phí theo N */}
      <Html x={640} y={398} w={300} h={136}>
        <MiniTable
          title={`N = ${fmt(N)} đơn vị đồng thời`}
          tone="muted"
          head={['', J ? 'virtual thread' : 'goroutine', 'thread OS']}
          rows={[
            ['stack', `~${mem(N * 4)}`, `~${mem(N * 1024)} ảo`],
            ['đổi ngữ cảnh', J ? '< 1 µs' : '~0,2 µs', '1–5 µs'],
            ['tạo mới', '~1 µs', '10–50 µs'],
          ]}
        />
      </Html>

      {s.fatal && (
        <g className="tone-danger">
          <rect x={20} y={396} width={604} height={136} rx={10} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 2.5 }} />
          {s.fatal.map((t, i) => (
            <text key={i} x={40} y={430 + i * 30} fontSize={i < 2 ? 15 : 14} fontWeight={i < 2 ? 700 : 500} className={i < 2 ? 'mono' : undefined}>
              {t}
            </text>
          ))}
        </g>
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần green thread?</h2>
      <p>
        Server backend phần lớn thời gian <b>chờ</b>: chờ DB, chờ Redis, chờ API khác. Viết code kiểu "mỗi request một thread, gọi hàm chặn"
        rất dễ đọc, nhưng thread của hệ điều hành đắt: đặt trước 1–8 MB stack, đổi ngữ cảnh 1–5 µs qua kernel, và mỗi container chỉ có vài
        nghìn thread là chạm giới hạn. Async/callback thì rẻ nhưng khó viết, khó đọc stack trace.
      </p>
      <p>
        Green thread (goroutine của Go, virtual thread của Java 21+) cho cả hai: code viết kiểu chặn, runtime tự chuyển chỗ chờ thành sự kiện
        epoll và chạy hàng triệu đơn vị trên vài thread OS. Mô hình này gọi là <b>M:N</b>: M đơn vị người dùng trên N thread kernel.
      </p>

      <h2>Cách hoạt động</h2>
      <h3>Go: G, M, P</h3>
      <ul>
        <li>
          <b>G</b> (goroutine): stack khởi đầu 2 KB, lớn dần bằng cách cấp vùng gấp đôi và chép sang (tối đa 1 GB trên 64-bit).
        </li>
        <li>
          <b>M</b>: thread OS. <b>P</b>: quyền chạy code Go, số lượng = <code>GOMAXPROCS</code>. Mỗi P có local run queue 256 chỗ + ô{' '}
          <code>runnext</code>; ngoài ra có global run queue.
        </li>
        <li>
          Tìm việc: local → global (cứ 61 lượt xem global trước) → netpoller → trộm một nửa hàng đợi của P khác.
        </li>
        <li>
          I/O mạng: fd non-blocking + epoll; G chờ thì <code>gopark</code>, M chạy G khác. Syscall chặn thật: sysmon thấy P kẹt quá ~20 µs
          (khi còn việc chờ) thì tước P trao cho M khác, số thread tăng. Giới hạn 10 000 thread (<code>debug.SetMaxThreads</code>).
        </li>
        <li>
          Ngắt: hợp tác ở đầu mỗi hàm, và từ Go 1.14 ngắt bất đồng bộ bằng SIGURG khi G chạy liền ≥ 10 ms.
        </li>
        <li>
          <code>GOMAXPROCS</code> từ Go 1.25 tự theo giới hạn CPU của cgroup trên Linux; bản cũ dùng <code>automaxprocs</code>.
        </li>
      </ul>
      <h3>Java: virtual thread trên carrier</h3>
      <ul>
        <li>
          Bộ lập lịch: ForkJoinPool riêng, parallelism = số lõi, worker gọi là carrier. VT chặn ở chỗ JDK hỗ trợ (socket, j.u.c lock,{' '}
          <code>sleep</code>) thì unmount: frame chép ra heap.
        </li>
        <li>
          File I/O có thể chiếm carrier và pool bù thread mới, tối đa <code>maxPoolSize</code> = 256.
          <code>Object.wait()</code> cần bù carrier trên JDK 21–23; từ JDK 24 có thể unmount nếu không bị ghim bởi native/VM frame khác.
        </li>
        <li>
          <b>Pinning</b>: JDK 21–23 ghim carrier khi chặn trong <code>synchronized</code> hoặc chờ vào monitor; JDK 24+ (JEP 491) đã bỏ. Native
          frame (JNI/FFM) và class initializer vẫn ghim ở mọi bản.
        </li>
        <li>Không chia thời gian: VT tính toán dài giữ carrier tới khi xong hoặc tới khi chặn.</li>
      </ul>

      <h2>So sánh</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Thread OS</th>
            <th>Goroutine</th>
            <th>Java VT</th>
            <th>tokio task</th>
            <th>Node</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Bộ nhớ mỗi đơn vị</td>
            <td>1–8 MB ảo</td>
            <td>2–8 KB</td>
            <td>vài trăm B – vài KB heap</td>
            <td>vài trăm B</td>
            <td>một closure</td>
          </tr>
          <tr>
            <td>Code chặn được không</td>
            <td>được</td>
            <td>được</td>
            <td>được</td>
            <td>không (phải .await)</td>
            <td>không (phải await)</td>
          </tr>
          <tr>
            <td>Ngắt vòng CPU dài</td>
            <td>kernel time slice</td>
            <td>có (10 ms, SIGURG)</td>
            <td>không</td>
            <td>không</td>
            <td>không (chặn cả loop)</td>
          </tr>
          <tr>
            <td>Syscall chặn thật</td>
            <td>chặn thread đó</td>
            <td>handoff P, thêm M</td>
            <td>bù carrier (≤ 256)</td>
            <td>spawn_blocking</td>
            <td>threadpool libuv (4)</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Goroutine/VT rẻ nên khỏi giới hạn"</b>. Rẻ ở phía bạn, không rẻ ở DB: <code>database/sql</code> mặc định không giới hạn kết nối,
          HikariCP mặc định 10. Giới hạn bằng semaphore và timeout. Xem <a href="#/lesson/connection-pool">Connection pool</a>.
        </li>
        <li>
          <b>Pool virtual thread</b> (<code>newFixedThreadPool</code> với factory VT) để giới hạn đồng thời: sai công cụ. Dùng{' '}
          <code>Semaphore</code>.
        </li>
        <li>
          <b>ThreadLocal làm cache</b>: với 1 triệu VT là 1 triệu bản sao. Dùng <code>ScopedValue</code> (chính thức ở JDK 25) cho ngữ cảnh
          request, và cache dùng chung cho object đắt.
        </li>
        <li>
          <b>Việc nặng CPU chạy trên VT/tokio worker</b>: chặn request khác. Đưa sang pool cố định hoặc <code>spawn_blocking</code>/rayon.
        </li>
        <li>
          <b>Đọc file mạng/cgo trên đường request</b> ở Go: số thread tăng theo độ chậm của ổ đĩa, tới 10 000 là crash.
        </li>
        <li>
          <b>C#</b>: <code>.Result</code>/<code>.Wait()</code> trong code async gây ThreadPool starvation. Async từ đầu tới cuối.
        </li>
        <li>
          <b>Goroutine leak</b>: G chờ channel/kết nối không bao giờ xong. Luôn có <code>context</code> và deadline.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`# Go
GODEBUG=schedtrace=1000 ./server          # mỗi giây: gomaxprocs, threads, runqueue
curl :6060/debug/pprof/goroutine?debug=1  # đếm goroutine theo stack (tìm leak)
curl :6060/debug/pprof/threadcreate       # thread được tạo từ đâu
go tool trace trace.out                   # xem preempt, P rảnh, G chờ bao lâu

# Java
java -Djdk.virtualThreadScheduler.parallelism=4 ...
jcmd <pid> Thread.dump_to_file -format=json vt.json   # có cả virtual thread
jfr print --events jdk.VirtualThreadPinned rec.jfr

# Linux
grep Threads /proc/<pid>/status
ps -L -o tid,stat,wchan:30 -p <pid>       # thread nào đang ở trạng thái D
cat /sys/fs/cgroup/cpu.max /sys/fs/cgroup/cpu.stat   # limit CPU và nr_throttled`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/thread-pool">Thread pool</a>, <a href="#/lesson/event-loop">Event loop & epoll</a>,{' '}
        <a href="#/lesson/async-await">async/await</a>, <a href="#/lesson/process-scheduling">Lập lịch CPU</a>,{' '}
        <a href="#/lesson/mlfq">MLFQ</a>, <a href="#/lesson/connection-pool">Connection pool</a>, và tiếp theo{' '}
        <a href="#/lesson/memory-model">Memory model</a>: khi hàng nghìn goroutine chạy song song thật trên nhiều lõi, chúng nhìn thấy bộ nhớ
        của nhau thế nào.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'green-threads',
  section: 'runtime',
  order: 405,
  level: 'Middle',
  title: 'Goroutine, virtual thread & bộ lập lịch M:N',
  short: 'Goroutine & M:N',
  summary:
    'Một triệu goroutine trên 8 thread OS: runtime lập lịch thế nào, work stealing, khi syscall chặn thì sao, và vì sao vòng lặp CPU hay lệnh chặn sai chỗ vẫn làm nghẽn.',
  code: [
    {
      name: 'server',
      lang: 'go',
      source: '',
      variants: SERVER,
      caption: 'Mỗi kết nối một goroutine/virtual thread: chờ mạng, đọc file, tính CPU, giữ khoá',
    },
  ],
  inputs: [
    {
      key: 'runtime',
      label: 'Runtime',
      type: 'select',
      options: [
        { value: 'go', label: 'Go 1.25 (goroutine, GMP)' },
        { value: 'java21', label: 'Java 21 virtual thread' },
        { value: 'java25', label: 'Java 25 virtual thread (JEP 491)' },
      ],
    },
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'io', label: 'I/O mạng (query DB)' },
        { value: 'syscall', label: 'Syscall chặn thật (file NFS, cgo/JNI)' },
        { value: 'cpu', label: 'Vòng lặp CPU dài' },
        { value: 'pin', label: 'Chặn sai chỗ (giữ khoá khi gọi HTTP)' },
      ],
    },
    {
      key: 'count',
      label: 'Số kết nối đồng thời N',
      type: 'select',
      options: [
        { value: '1000', label: '1 000' },
        { value: '10000', label: '10 000' },
        { value: '1000000', label: '1 000 000' },
      ],
    },
  ],
  defaults: { runtime: 'go', scenario: 'io', count: '10000' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'ok', label: 'P/carrier đang chạy' },
    { tone: 'kernel', label: 'Hàng đợi chạy' },
    { tone: 'net', label: 'Chờ mạng ở poller' },
    { tone: 'danger', label: 'Chặn thread / ghim / CPU dài' },
    { tone: 'dns', label: 'sysmon / bộ lập lịch' },
  ],
};

export default lesson;
