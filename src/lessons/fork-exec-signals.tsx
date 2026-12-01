import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Scn = 'normal' | 'zombie' | 'orphan' | 'signals' | 'container';
type Stat = 'R' | 'S' | 'Z';

interface Proc {
  pid: number;
  ppid: number;
  name: string;
  cmd: string;
  stat: Stat;
  tone: Tone;
}

interface Frame4 {
  id: string;
  label: string;
  tone: Tone;
}

interface Mem {
  parent: string[];
  child: string[] | null;
  frames: Frame4[];
  note: string;
}

interface Sig {
  key: string;
  x: number;
  y: number;
  text: string;
  tone: Tone;
}

interface S {
  procs: Proc[];
  hl: number[];
  term: string[];
  kern: [string, string][];
  kernHl: number[];
  mem: Mem | null;
  sig: Sig | null;
  fixed: boolean;
}

const SHELL: CodeFile['variants'] = {
  go: {
    file: 'shell.go',
    source: `// shell.go: chạy một lệnh giống bash: fork → exec → wait
func run(argv []string) int { «run»
	cmd := exec.Command(argv[0], argv[1:]...) // tra $PATH ngay ở cha «run»
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr // con dùng fd 0,1,2 «setup»
	// Start(): clone() ra con (≈ fork, PID mới); trong con: dup2 fd 0,1,2 «spawn,setup»
	// rồi execve(argv[0]): thay image, PID giữ nguyên «exec»
	if err := cmd.Start(); err != nil { «spawn,exec»
		return 127 // không thấy lệnh trong $PATH (ENOENT): Go báo lỗi, không fork «notfound»
	}
	_ = cmd.Wait() // wait4(pid): ngủ tới khi con kết thúc, reap zombie «wait»
	ws := cmd.ProcessState.Sys().(syscall.WaitStatus) «status»
	if ws.Signaled() { «signaled»
		return 128 + int(ws.Signal()) // bị signal N giết: 128+N «signaled»
	}
	return ws.ExitStatus() // $? = mã thoát 0..255 «status»
}
`,
  },
  node: {
    file: 'shell.ts',
    source: `// shell.ts: chạy một lệnh giống bash: fork → exec → wait
import { spawn } from "node:child_process";
import { constants } from "node:os";

export function run(argv: string[]): Promise<number> { «run»
  return new Promise((resolve) => {
    // libuv uv_spawn: fork() ra con; trong con: dup2 fd 0,1,2 «spawn,setup»
    // rồi execvp(argv[0]): thay image, PID giữ nguyên «exec»
    const child = spawn(argv[0], argv.slice(1), { «spawn,exec»
      stdio: "inherit", // con dùng chung fd 0,1,2 của cha «setup»
    });
    // execvp lỗi trong con: báo errno về cha qua pipe → 'error' «notfound»
    child.on("error", () => resolve(127)); // ENOENT: không tìm thấy lệnh «notfound»
    // SIGCHLD → libuv gọi waitpid(pid) (reap) → phát 'exit' «wait»
    child.on("exit", (code, signal) => { «wait»
      if (signal) resolve(128 + constants.signals[signal]); // bị signal N giết: 128+N «signaled»
      else resolve(code!); // $? = mã thoát 0..255 «status»
    });
  });
}
`,
  },
  java: {
    file: 'Shell.java',
    source: `// Shell.java: chạy một lệnh giống bash: fork → exec → wait
int run(List<String> argv) throws InterruptedException { «run»
    var pb = new ProcessBuilder(argv).inheritIO(); // con dùng chung fd 0,1,2 «run,setup»
    Process p;
    try {
        // JDK: posix_spawn (jspawnhelper) ≈ fork ra con; trong con: dup2 fd «spawn,setup»
        // rồi execve(argv[0]): thay image, PID giữ nguyên «exec»
        p = pb.start(); «spawn,exec»
    } catch (IOException e) { // "error=2, No such file or directory" «notfound»
        return 127; // exec lỗi trong con, báo về cha → IOException «notfound»
    }
    // thread "process reaper" của JDK gọi waitpid(pid): reap zombie «wait»
    int code = p.waitFor(); // ngủ tới khi con kết thúc «wait»
    // bị signal N giết: JDK trả sẵn 128+N, giống shell «signaled»
    return code; // $? = mã thoát 0..255 «status»
}
`,
  },
  csharp: {
    file: 'Shell.cs',
    source: `// Shell.cs: chạy một lệnh giống bash: fork → exec → wait
int Run(string file, string[] args) «run»
{
    Process p;
    try
    {
        // .NET (System.Native): vfork() ra con; stdio không redirect thì «spawn,setup»
        // con dùng chung fd 0,1,2; rồi execve(file): thay image, PID giữ nguyên «setup,exec»
        p = Process.Start(file, args); «spawn,exec»
    }
    catch (Win32Exception) // không thấy file trong PATH: .NET báo lỗi, không fork «notfound»
    {
        return 127; «notfound»
    }
    // SIGCHLD → runtime gọi waitpid(pid): reap zombie, lấy status «wait»
    p.WaitForExit(); // ngủ tới khi con kết thúc «wait»
    // bị signal N giết: .NET trả sẵn ExitCode = 128+N «signaled»
    return p.ExitCode; // $? = mã thoát 0..255 «status»
}
`,
  },
  rust: {
    file: 'shell.rs',
    source: `// shell.rs: chạy một lệnh giống bash: fork → exec → wait
use std::os::unix::process::ExitStatusExt;
use std::process::Command;

fn run(argv: &[&str]) -> i32 { «run»
    let mut cmd = Command::new(argv[0]); «run»
    cmd.args(&argv[1..]); // stdio mặc định: con dùng chung fd 0,1,2 «setup»
    // std: posix_spawnp (≈ fork + execvp) hoặc fork(); trong con: dup2 fd «spawn,setup»
    // rồi execvp(argv[0]): thay image, PID giữ nguyên «exec»
    let mut child = match cmd.spawn() { «spawn,exec»
        Ok(c) => c,
        Err(_) => return 127, // NotFound: không tìm thấy lệnh trong PATH «notfound»
    };
    let status = child.wait().unwrap(); // waitpid(pid): ngủ tới khi con xong, reap «wait»
    if let Some(sig) = status.signal() { «signaled»
        return 128 + sig; // bị signal N giết: 128+N «signaled»
    }
    status.code().unwrap() // $? = mã thoát 0..255 «status»
}
`,
  },
};

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'server.go',
    source: `// server.go: cha nhận job, giao mỗi job cho một tiến trình con
func main() {
	if len(os.Args) > 2 && os.Args[1] == "job" { // con: chạy lại chính binary này
		doJob(os.Args[2]) «exit»
		os.Exit(0) // xong → zombie tới khi cha wait «exit»
	}
	// runtime đã cài handler C (rt_sigaction); Notify chỉ chuyển signal vào channel «sigterm»
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM) «sigterm,onterm»
	defer stop()
	ln, _ := net.Listen("tcp", ":8080") «listen»
	lnFile, _ := ln.(*net.TCPListener).File() // bản dup của socket :8080 «listen»
	for ctx.Err() == nil { // tới khi nhận SIGTERM «loop»
		j := nextJob(ctx, ln) «loop»
		cmd := exec.Command(os.Args[0], "job", j.ID) «spawn»
		cmd.ExtraFiles = []*os.File{lnFile} // con giữ socket :8080 ở fd 3 «spawn»
		cmd.Start() // clone + execve, như shell.go «spawn»
		// bản lỗi: dừng ở đây, không ai Wait → con thoát xong thành zombie «nowait»
		go cmd.Wait() // bản sửa: wait4(pid) reap con khi nó thoát «reap»
	}
	drainAndClose(ln) // graceful: xong việc dở rồi đóng «drain»
} // main return → exit(0) «ret»
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: cha nhận job, giao mỗi job cho một tiến trình con
import { fork } from "node:child_process";
import net from "node:net";

if (process.argv[2] === "job") { // con: chạy lại chính file này
  await doJob(process.argv[3]); «exit»
  process.exit(0); // xong → zombie tới khi cha wait «exit»
}
let stop = false;
// libuv cài handler C (rt_sigaction) ghi vào pipe; event loop gọi callback «sigterm»
process.on("SIGTERM", () => { stop = true; }); // có listener → không chết mặc định «sigterm,onterm»
const server = net.createServer(onConn).listen(8080); «listen»

while (!stop) { «loop»
  const j = await nextJob(); «loop»
  const child = fork(process.argv[1], ["job", j.id]); // fork() + execve(node) «spawn»
  child.send("listener", server); // gửi socket :8080 qua IPC: con giữ một bản «spawn»
  // không có bản lỗi: libuv có handler SIGCHLD, tự waitpid() mọi con «nowait,reap»
  child.on("exit", (code) => console.log("job exit", code)); «reap»
}
await drainAndClose(server); // server.close(): ngừng nhận mới, chờ request dở «drain»
// event loop rỗng → node tự thoát, mã 0 «ret»
`,
  },
  java: {
    file: 'Server.java',
    source: `// Server.java: cha nhận job, giao mỗi job cho một tiến trình con
static volatile boolean stop = false;

public static void main(String[] args) throws Exception {
    var server = new ServerSocket(8080); «listen»
    // JVM đã cài handler C cho SIGTERM; hook chạy trên một thread riêng «sigterm»
    Runtime.getRuntime().addShutdownHook(new Thread(() -> { «sigterm,onterm»
        stop = true; // báo vòng lặp dừng «onterm»
        drainAndClose(server); // graceful (Spring: server.shutdown=graceful) «drain»
    })); // hook xong → JVM thoát với mã 143 (128+15) «ret»
    while (!stop) { «loop»
        Job j = nextJob(server); «loop»
        // posix_spawn + execve(java); JDK đóng mọi fd > 2 trong con «spawn»
        Process p = new ProcessBuilder("java", "Job", j.id()).inheritIO().start(); «spawn»
        // không có bản lỗi: thread "process reaper" của JDK luôn waitpid() con «nowait,reap»
        p.onExit().thenAccept(c -> log("job exit " + c.exitValue())); «reap»
    }
}
// Job.java (con): doJob(args[0]); System.exit(0); → zombie tới khi cha wait «exit»
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: cha nhận job, giao mỗi job cho một tiến trình con
if (args is ["job", var id]) { DoJob(id); return 0; } // con: xong → zombie tới khi cha wait «exit»

var cts = new CancellationTokenSource();
// .NET cài handler C (rt_sigaction), chuyển signal sang một thread riêng «sigterm»
using var reg = PosixSignalRegistration.Create(PosixSignal.SIGTERM, ctx => «sigterm,onterm»
{
    ctx.Cancel = true; // đừng để runtime thoát ngay «onterm»
    cts.Cancel();      // báo vòng lặp dừng «onterm»
});
var listener = new TcpListener(IPAddress.Any, 8080); «listen»
listener.Start(); «listen»
while (!cts.IsCancellationRequested) «loop»
{
    var j = await NextJob(listener, cts.Token); «loop»
    // vfork + execve; socket có SOCK_CLOEXEC nên con không giữ :8080 «spawn»
    var p = Process.Start(Environment.ProcessPath!, ["job", j.Id]); «spawn»
    // không có bản lỗi: handler SIGCHLD của .NET tự waitpid() con «nowait,reap»
    p.EnableRaisingEvents = true; p.Exited += (_, _) => Log(p.ExitCode); «reap»
}
await DrainAndClose(listener); // graceful (ASP.NET: IHostApplicationLifetime) «drain»
return 0; «ret»
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: cha nhận job, giao mỗi job cho một tiến trình con
fn main() -> io::Result<()> {
    let args: Vec<String> = env::args().collect();
    if args.len() > 2 && args[1] == "job" { // con: chạy lại chính binary này
        do_job(&args[2]); «exit»
        process::exit(0); // xong → zombie tới khi cha wait «exit»
    }
    let stop = Arc::new(AtomicBool::new(false));
    // signal-hook cài handler C (rt_sigaction), handler chỉ bật cờ «sigterm»
    signal_hook::flag::register(SIGTERM, Arc::clone(&stop))?; // async: tokio::signal «sigterm,onterm»
    let ln = TcpListener::bind("0.0.0.0:8080")?; «listen»
    while !stop.load(Ordering::Relaxed) { «loop»
        let j = next_job(&ln)?; «loop»
        // fork/posix_spawn + execve; socket có CLOEXEC nên con không giữ :8080 «spawn»
        let mut child = Command::new(env::current_exe()?).args(["job", &j.id]).spawn()?; «spawn»
        // bản lỗi: bỏ child ở đây (drop không wait) → con thoát xong thành zombie «nowait»
        thread::spawn(move || child.wait()); // bản sửa: waitpid(pid) reap con «reap»
    }
    drain_and_close(ln); // graceful: xong việc dở rồi đóng «drain»
    Ok(()) // exit(0) «ret»
}
`,
  },
};

const DOCKERFILE = `# ❌ Bản lỗi: shell script làm PID 1
FROM node:20-slim
COPY . /app
CMD ["/app/start.sh"]
#   start.sh: node migrate.js
#             node server.js        <- thiếu exec

# ✅ Bản sửa
FROM node:20-slim
RUN apt-get update && apt-get install -y tini
COPY . /app
ENTRYPOINT ["/usr/bin/tini", "--"]   # hoặc: docker run --init
CMD ["/app/start.sh"]
#   start.sh: node migrate.js
#             exec node server.js   <- node thay chỗ sh
# server.js: process.on('SIGTERM', () => server.close(...))
`;

const BW = 160;
const BH = 58;

const POS: Record<Scn, Record<number, [number, number]>> = {
  normal: { 1: [40, 84], 100: [150, 160], 101: [260, 236] },
  zombie: { 1: [40, 84], 200: [110, 160], 300: [110, 160], 201: [40, 236], 202: [215, 236], 203: [390, 236], 301: [40, 236] },
  orphan: { 1: [40, 84], 100: [250, 84], 200: [250, 160], 300: [250, 160], 201: [250, 236] },
  signals: { 1: [40, 84], 100: [210, 84], 200: [110, 160], 300: [300, 160] },
  container: { [-1]: [40, 84], 1: [50, 214], 7: [290, 214], 8: [290, 214] },
};

const TERM_PT: [number, number] = [330, 322];
const KERN_PT: [number, number] = [860, 290];

function center(scn: Scn, pid: number): [number, number] {
  const p = POS[scn][pid] ?? [300, 160];
  return [p[0] + BW / 2, p[1] - 6];
}

/* ---------------- Mô phỏng ---------------- */

type Rec = ReturnType<typeof recorder<S>>;

interface Ctx {
  r: Rec;
  s: S;
  scn: Scn;
}

function helpers({ s, scn }: Ctx) {
  const find = (pid: number) => s.procs.find((p) => p.pid === pid);
  return {
    add: (p: Proc) => {
      s.procs.push(p);
    },
    set: (pid: number, patch: Partial<Proc>) => {
      const p = find(pid);
      if (p) Object.assign(p, patch);
    },
    rm: (pid: number) => {
      s.procs = s.procs.filter((p) => p.pid !== pid);
    },
    term: (...lines: string[]) => {
      s.term.push(...lines);
    },
    sigAt: (key: string, pt: [number, number] | number, text: string, tone: Tone) => {
      const [x, y] = typeof pt === 'number' ? center(scn, pt) : pt;
      s.sig = { key, x, y, text, tone };
    },
  };
}

/* ---------- Kịch bản 1: shell chạy ls ---------- */
function scnNormal(c: Ctx) {
  const { r, s } = c;
  const h = helpers(c);
  s.procs = [
    { pid: 1, ppid: 0, name: 'systemd', cmd: '/sbin/init', stat: 'S', tone: 'muted' },
    { pid: 100, ppid: 1, name: 'bash', cmd: '-bash', stat: 'R', tone: 'app' },
  ];
  s.term = ['$ ls -l'];
  s.mem = {
    parent: ['F1', 'F2', 'F3', 'F4'],
    child: null,
    frames: [
      { id: 'F1', label: 'F1 bash code', tone: 'app' },
      { id: 'F2', label: 'F2 bash data', tone: 'app' },
      { id: 'F3', label: 'F3 bash heap', tone: 'app' },
      { id: 'F4', label: 'F4 bash stack', tone: 'app' },
    ],
    note: 'mỗi đoạn vẽ thành 1 trang (rút gọn)',
  };
  s.hl = [100];

  r.step({
    title: 'Bạn gõ ls -l, bash cần một tiến trình mới',
    note: (
      <>
        <p>
          bash (PID 100) đọc được dòng lệnh <code>ls -l</code>. Nó không tự liệt kê file: <code>ls</code> là một chương trình riêng nằm ở{' '}
          <code>/bin/ls</code>. bash phải tạo một <b>tiến trình mới</b> để chạy chương trình đó.
        </p>
        <p>
          Unix không có syscall kiểu "tạo tiến trình chạy chương trình X" trong một bước. Nó tách làm hai: <code>fork()</code> nhân đôi tiến
          trình hiện tại, <code>exec()</code> thay ruột của bản sao bằng chương trình mới. Cha thì <code>waitpid()</code> chờ con xong.
        </p>
        <p>
          Code bên cạnh làm đúng việc của bash bằng API chạy lệnh con của từng ngôn ngữ (<code>os/exec</code>, <code>child_process</code>,{' '}
          <code>ProcessBuilder</code>, <code>Process.Start</code>, <code>std::process::Command</code>). Bạn chỉ gọi một hàm, runtime gọi
          fork/exec/wait bên dưới.
        </p>
        <p className="muted">
          Bảng bên phải chỉ vẽ 4 đoạn bộ nhớ của bash (code, data, heap, stack), mỗi đoạn coi như 1 trang 4 KB. bash thật có hàng trăm trang.
        </p>
      </>
    ),
    code: 'shell:@run',
    log: log.app('bash: đọc lệnh "ls -l"'),
  });

  r.step(
    {
      title: 'fork(): kernel nhân đôi bash thành PID 101',
      note: (
        <>
          <p>
            bash gọi <code>fork()</code> (trên Linux là syscall <code>clone</code>). Kernel tạo một <code>task_struct</code> mới với PID 101,
            PPID 100, và chép gần như mọi thứ của cha: bảng file descriptor (nên con cũng có fd 0, 1, 2 trỏ tới terminal), thư mục hiện tại,
            biến môi trường, cách xử lý signal.
          </p>
          <p>
            Con vẫn đang chạy <b>code của bash</b>, tại đúng dòng sau <code>fork()</code>. Lúc này có hai bash giống hệt nhau.
          </p>
          <p className="muted">
            Runtime trong code bên cạnh thường dùng biến thể nhẹ hơn (<code>vfork</code>, <code>clone(CLONE_VM|CLONE_VFORK)</code>,{' '}
            <code>posix_spawn</code>): con mượn tạm bộ nhớ của cha tới lúc exec, khỏi chép bảng trang. Kết quả vẫn là một PID mới, cùng bảng fd.
          </p>
        </>
      ),
      code: 'shell:@spawn',
      log: log.os('clone() → task mới PID 101 (PPID 100)'),
    },
    () => {
      h.add({ pid: 101, ppid: 100, name: 'bash', cmd: '-bash', stat: 'R', tone: 'ok' });
      s.hl = [100, 101];
      s.mem = {
        ...s.mem!,
        child: ['F1', 'F2', 'F3', 'F4'],
        frames: s.mem!.frames.map((f) => ({ ...f, tone: 'dns' as Tone })),
        note: '4 trang dùng chung, chỉ đọc · 0 byte bị chép',
      };
    },
  );

  r.step(
    {
      title: 'Copy-on-write: chưa chép byte nào',
      note: (
        <>
          <p>
            Nếu chép thật toàn bộ bộ nhớ của cha, fork một tiến trình 2 GB sẽ mất cả giây. Kernel làm khôn hơn: nó chỉ chép{' '}
            <b>bảng trang</b>, để trang ảo của con trỏ vào <b>cùng các trang vật lý</b> của cha, rồi đánh dấu tất cả là <b>chỉ đọc</b>.
          </p>
          <p>
            Chừng nào cả hai chỉ đọc, họ dùng chung. Ai ghi trước vào một trang thì trang đó mới bị chép. Đó là <b>copy-on-write</b> (COW). Nhìn
            bảng: các khung F1–F4 đổi màu tím, nghĩa là đang được cả cha lẫn con tham chiếu.
          </p>
        </>
      ),
      code: 'shell:@spawn',
      log: log.os('COW: chép page table, đánh dấu read-only'),
    },
    () => {
      s.hl = [101];
    },
  );

  r.step(
    {
      title: 'fork() trả về hai lần, với hai giá trị',
      note: (
        <>
          <p>
            Một lời gọi, hai lần trả về: ở <b>cha</b>, <code>fork()</code> trả PID của con (101); ở <b>con</b>, nó trả <b>0</b>. Đó là cách
            duy nhất để code biết mình đang là bên nào, nên ngay sau fork luôn có một câu <code>if (pid == 0)</code>.
          </p>
          <p>
            Câu <code>if</code> đó nằm sẵn trong runtime: nhánh con chuẩn bị fd rồi exec, nhánh cha trả về cho code của bạn một đối tượng
            tiến trình con (mang PID 101) để sau này <code>Wait</code>.
          </p>
          <p className="muted">Nếu kernel không tạo được (hết PID, chạm giới hạn số tiến trình), fork trả −1 với errno = EAGAIN.</p>
        </>
      ),
      code: 'shell:@spawn,@wait',
      log: [log.app('cha (100): fork() = 101'), log.app('con (101): fork() = 0')],
    },
    () => {
      s.hl = [100, 101];
    },
  );

  r.step(
    {
      title: 'Con ghi vào stack: page fault, chép đúng 1 trang',
      note: (
        <>
          <p>
            Con (bash) chuẩn bị gọi <code>execvp</code>: việc gọi hàm đẩy địa chỉ quay về lên <b>stack</b>, tức là một lệnh <b>ghi</b>. Trang stack
            đang chỉ đọc nên CPU báo <b>page fault</b>. Kernel thấy đây là trang COW: cấp khung mới F5, chép 4 KB sang, cho con trỏ vào F5 với
            quyền ghi, rồi chạy tiếp lệnh vừa lỗi.
          </p>
          <p>Cả quá trình chỉ tốn đúng một trang. Ba trang còn lại vẫn dùng chung.</p>
        </>
      ),
      code: 'shell:@exec',
      log: log.os('page fault (COW) → chép trang stack sang F5'),
    },
    () => {
      s.hl = [101];
      s.mem = {
        ...s.mem!,
        child: ['F1', 'F2', 'F3', 'F5'],
        frames: [
          { id: 'F1', label: 'F1 bash code', tone: 'dns' },
          { id: 'F2', label: 'F2 bash data', tone: 'dns' },
          { id: 'F3', label: 'F3 bash heap', tone: 'dns' },
          { id: 'F4', label: 'F4 bash stack', tone: 'app' },
          { id: 'F5', label: 'F5 stack (con)', tone: 'ok' },
        ],
        note: '1 page fault → chép 1 trang (4 KB)',
      };
    },
  );

  r.step(
    {
      title: 'execvp("ls"): vứt image bash, nạp /bin/ls',
      note: (
        <>
          <p>
            <code>execve</code> là syscall "thay ruột". Kernel đọc file ELF <code>/bin/ls</code>, <b>bỏ toàn bộ</b> không gian địa chỉ cũ của
            101 (các trang dùng chung chỉ bị bớt một người tham chiếu, F5 được giải phóng), dựng bảng trang mới cho code, data, heap, stack của
            ls, rồi nhảy tới điểm bắt đầu của ls.
          </p>
          <p>
            Thứ đáng chú ý: <b>PID vẫn là 101</b>, PPID vẫn là 100. exec không tạo tiến trình mới, nó đổi chương trình đang chạy trong tiến trình
            cũ. Nếu exec thành công, nó <b>không bao giờ trả về</b>.
          </p>
          <p className="muted">
            Thực tế code của ls nạp theo kiểu lười (chỉ khi chạm tới mới đọc từ page cache) và được dùng chung với mọi tiến trình ls khác.
          </p>
        </>
      ),
      code: 'shell:@exec',
      log: log.os('execve("/bin/ls") → image mới, PID vẫn 101'),
    },
    () => {
      h.set(101, { name: 'ls', cmd: 'ls -l' });
      s.mem = {
        parent: ['F1', 'F2', 'F3', 'F4'],
        child: ['F6', 'F7', 'F8', 'F9'],
        frames: [
          { id: 'F1', label: 'F1 bash code', tone: 'app' },
          { id: 'F2', label: 'F2 bash data', tone: 'app' },
          { id: 'F3', label: 'F3 bash heap', tone: 'app' },
          { id: 'F4', label: 'F4 bash stack', tone: 'app' },
          { id: 'F6', label: 'F6 ls code', tone: 'ok' },
          { id: 'F7', label: 'F7 ls data', tone: 'ok' },
          { id: 'F8', label: 'F8 ls heap', tone: 'ok' },
          { id: 'F9', label: 'F9 ls stack', tone: 'ok' },
        ],
        note: 'exec: bảng trang mới, PID vẫn là 101',
      };
    },
  );

  r.step(
    {
      title: 'exec giữ lại những gì?',
      note: (
        <>
          <p>
            Bộ nhớ thì thay hết, nhưng nhiều thứ của tiến trình được <b>giữ nguyên</b>: PID, PPID, thư mục hiện tại, các fd đang mở (trừ fd có cờ{' '}
            <code>O_CLOEXEC</code>), giới hạn tài nguyên. Nhờ vậy ls ghi ra fd 1 là tự động ra đúng terminal của bạn.
          </p>
          <p>
            Signal: signal nào đang bị <b>bỏ qua</b> thì vẫn bị bỏ qua, còn signal có <b>handler</b> thì về mặc định, vì code của handler đã bị
            xoá cùng image cũ.
          </p>
        </>
      ),
      code: 'shell:@exec',
      log: log.os('giữ: PID, PPID, fd 0/1/2, cwd · reset: signal handler'),
    },
    () => {},
  );

  r.step(
    {
      title: 'bash gọi waitpid() và đi ngủ',
      note: (
        <>
          <p>
            Trong lúc đó, cha (bash) chạy nhánh còn lại: <code>waitpid(101, …)</code>. Con chưa xong nên bash chuyển sang trạng thái <b>S</b>{' '}
            (ngủ), không tốn CPU. Đây là lý do terminal "đứng" cho tới khi lệnh chạy xong.
          </p>
          <p className="muted">
            Thêm <code>&amp;</code> sau lệnh (<code>ls -l &amp;</code>) thì bash không chờ ngay mà quay lại hỏi lệnh tiếp; nó sẽ nhặt kết quả
            sau, khi nhận SIGCHLD.
          </p>
        </>
      ),
      code: 'shell:@wait',
      log: log.os('bash: waitpid(101) → ngủ (S)'),
    },
    () => {
      h.set(100, { stat: 'S' });
      s.hl = [100];
    },
  );

  r.step(
    {
      title: 'ls chạy và in ra terminal',
      note: (
        <p>
          ls dùng các syscall <code>openat</code>, <code>getdents64</code> để đọc thư mục, <code>statx</code> cho từng file, rồi{' '}
          <code>write(1, …)</code>. fd 1 kế thừa từ bash, nên chữ hiện ra ngay trên terminal của bạn.
        </p>
      ),
      log: log.app('ls: write(1, "-rw-r--r-- …")'),
    },
    () => {
      s.hl = [101];
      h.term('-rw-r--r-- 1 dev dev  812 app.js', '-rw-r--r-- 1 dev dev 1204 package.json');
    },
  );

  r.step(
    {
      title: 'ls gọi exit(0): thành zombie trong chớp mắt',
      note: (
        <>
          <p>
            Xong việc, ls gọi <code>exit(0)</code>. Kernel thu hồi gần như mọi thứ: bộ nhớ (F6–F9), fd, các mapping. Nhưng nó{' '}
            <b>giữ lại một mẩu nhỏ</b>: <code>task_struct</code> chứa PID và <b>mã thoát</b>, vì cha có quyền hỏi "con của tôi kết thúc thế
            nào?". Tiến trình ở trạng thái này gọi là <b>zombie</b> (<code>Z</code>).
          </p>
          <p>
            Kernel gửi <b>SIGCHLD</b> cho cha và đánh thức nó khỏi <code>waitpid</code>. Mọi tiến trình đều đi qua trạng thái zombie, thường chỉ
            vài micro giây.
          </p>
        </>
      ),
      log: [log.os('exit(0): giải phóng bộ nhớ, fd'), log.os('101 → Z, SIGCHLD → 100')],
    },
    () => {
      h.set(101, { stat: 'Z' });
      s.mem = {
        parent: ['F1', 'F2', 'F3', 'F4'],
        child: null,
        frames: s.mem!.frames.filter((f) => !['F6', 'F7', 'F8', 'F9'].includes(f.id)),
        note: '101 thoát: kernel thu hồi bộ nhớ của con',
      };
      s.hl = [101, 100];
      h.sigAt('chld', 100, 'SIGCHLD', 'kernel');
    },
  );

  r.step(
    {
      title: 'waitpid trả về: bash "nhặt xác" (reap) con',
      note: (
        <>
          <p>
            bash thức dậy, <code>waitpid</code> trả về 101 và điền <code>status</code>. Lúc này kernel mới xoá hẳn <code>task_struct</code>{' '}
            của 101, và PID 101 được phép tái sử dụng. Thao tác này gọi là <b>reap</b>.
          </p>
          <p className="muted">
            Nếu cha không bao giờ gọi wait, mẩu zombie đó nằm mãi trong bảng tiến trình. Chọn kịch bản <b>Zombie</b> để xem.
          </p>
        </>
      ),
      code: 'shell:@wait',
      log: log.ok('waitpid() = 101, status: exited(0)'),
    },
    () => {
      h.rm(101);
      h.set(100, { stat: 'R' });
      s.sig = null;
      s.hl = [100];
    },
  );

  r.step(
    {
      title: '$? = 0: mã thoát nói lên kết quả',
      note: (
        <>
          <p>
            <code>WEXITSTATUS(status)</code> lấy ra con số con đã truyền cho <code>exit()</code> (chỉ 8 bit thấp, 0–255). Quy ước:{' '}
            <b>0 là thành công</b>, khác 0 là lỗi. bash cất nó vào biến <code>$?</code>; CI, <code>set -e</code>, <code>&amp;&amp;</code>,
            healthcheck của Docker đều dựa vào con số này. Trong code bên cạnh, runtime đọc giúp bạn: <code>ExitStatus()</code>,{' '}
            <code>code</code>, <code>waitFor()</code>, <code>ExitCode</code>, <code>status.code()</code>.
          </p>
          <p>Nếu con bị signal giết (không tự exit), shell báo 128 + số hiệu signal: 137 = 128 + 9 (SIGKILL), 143 = 128 + 15 (SIGTERM).</p>
        </>
      ),
      code: 'shell:@status,@signaled',
      log: log.app('$? = 0'),
    },
    () => {
      h.term('$ echo $?', '0');
    },
  );

  r.step(
    {
      title: 'Gõ sai tên lệnh: exec thất bại, mã 127',
      note: (
        <>
          <p>
            Thử <code>lss</code>. fork vẫn thành công, nhưng trong con, <code>execvp</code> không tìm thấy file nào tên <code>lss</code> trong{' '}
            <code>$PATH</code> nên <b>trả về</b> (exec chỉ trả về khi lỗi). Con chạy tiếp dòng <code>_exit(127)</code>. 127 là quy ước "không
            tìm thấy lệnh"; 126 là "có file nhưng không chạy được".
          </p>
          <p>
            Runtime làm tương tự: con ghi mã lỗi vào một pipe báo về cha rồi <code>_exit</code>, và lời gọi spawn của bạn nhận lỗi{' '}
            <code>ENOENT</code> (Node: sự kiện <code>error</code>, Java: <code>IOException</code>, Rust: <code>NotFound</code>). Go và .NET
            còn tra <code>$PATH</code> ngay ở cha nên báo lỗi trước khi fork.
          </p>
          <p className="muted">
            Con dùng <code>_exit</code> chứ không phải <code>exit</code>: nó đang mang bản sao buffer stdio của cha, gọi <code>exit</code> có
            thể in trùng dữ liệu cha chưa kịp flush.
          </p>
        </>
      ),
      code: 'shell:@notfound',
      log: log.warn('execvp("lss") = -1 ENOENT → _exit(127)'),
    },
    () => {
      h.term('$ lss', 'bash: lss: command not found', '$ echo $?', '127');
    },
  );

  r.step(
    {
      title: 'Vì sao tách fork và exec?',
      note: (
        <>
          <p>
            Khoảng trống giữa fork và exec chính là chỗ shell <b>chuẩn bị môi trường cho con</b> mà không đụng tới chính nó.{' '}
            <code>ls &gt; out.txt</code>: con mở <code>out.txt</code> rồi <code>dup2</code> vào fd 1 trước khi exec. <code>a | b</code>: tạo pipe,
            fork hai lần, mỗi con nối một đầu pipe vào fd 0 hoặc 1. Đổi user, đổi thư mục, đặt giới hạn tài nguyên cũng làm ở đây.
          </p>
          <p>
            Các tuỳ chọn của API chạy lệnh con (<code>Stdout</code>, <code>Dir</code>, <code>Env</code>, <code>stdio</code>,{' '}
            <code>redirectOutput</code>…) chính là danh sách việc runtime sẽ làm trong khoảng trống đó.
          </p>
          <p className="muted">
            Các runtime hiện đại thường dùng <code>posix_spawn</code> hoặc <code>clone(CLONE_VM|CLONE_VFORK)</code> để gộp hai bước khi không
            cần chuẩn bị gì, tránh cả chi phí chép bảng trang của một tiến trình lớn.
          </p>
        </>
      ),
      code: 'shell:@setup,@exec',
    },
    () => {
      s.hl = [];
    },
  );

  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Chạy một lệnh = <b>fork</b> (nhân đôi, copy-on-write) → <b>exec</b> trong con (thay chương trình, giữ PID và fd) →{' '}
          <b>waitpid</b> trong cha (ngủ, rồi nhặt mã thoát). Giữa exit và wait, con là zombie.
        </p>
        <p>
          Đổi Inputs: <b>Zombie</b> (cha quên wait), <b>Mồ côi</b> (cha chết trước), <b>SIGTERM vs SIGKILL</b>, hoặc <b>PID 1 trong container</b>.
        </p>
      </>
    ),
    log: log.ok('fork → exec → exit → wait'),
  });
}

/* ---------- Kịch bản 2: zombie ---------- */
function scnZombie(c: Ctx) {
  const { r, s } = c;
  const h = helpers(c);
  s.procs = [
    { pid: 1, ppid: 0, name: 'systemd', cmd: '/sbin/init', stat: 'S', tone: 'muted' },
    { pid: 200, ppid: 1, name: 'server', cmd: './server', stat: 'R', tone: 'app' },
  ];
  s.term = ['$ ./server   # chạy bằng systemd'];
  s.kern = [
    ['SIGCHLD của 200', 'mặc định (bỏ qua)'],
    ['zombie', '0'],
    ['pid_max', '32768'],
  ];
  s.hl = [200];

  r.step({
    title: 'Server giao mỗi job cho một tiến trình con',
    note: (
      <>
        <p>
          <code>server</code> (PID 200) nhận job, rồi với mỗi job nó tạo một tiến trình con (chạy lại chính binary với tham số{' '}
          <code>job</code>) để xử lý: mô hình process-per-task, còn gặp ở nhiều worker, script và tool nội bộ. Con xong việc thì{' '}
          <code>exit(0)</code>.
        </p>
        <p>
          Có một lỗi nhỏ: cha <b>không bao giờ wait</b> con. Go (<code>Start</code> mà không <code>Wait</code>) và Rust (bỏ{' '}
          <code>Child</code> mà không <code>wait</code>) dính đúng lỗi này. Node, JDK và .NET thì runtime tự reap mọi con nó tạo, nên bản
          lỗi chỉ xảy ra khi bạn tự gọi fork/spawn ở tầng thấp. Mô phỏng chạy bản lỗi.
        </p>
      </>
    ),
    code: 'server:@loop,@spawn,@nowait',
    log: log.app('server: vòng lặp nhận job'),
  });

  r.step(
    {
      title: 'Job 1: fork() ra PID 201',
      note: (
        <p>
          Runtime fork rồi exec chính binary của server với tham số <code>job</code>: con 201 chạy nhánh làm job. Cha nhận về tiến trình
          con 201 và quay lại vòng lặp chờ job tiếp.
        </p>
      ),
      code: 'server:@spawn',
      log: log.os('fork() → 201'),
    },
    () => {
      h.add({ pid: 201, ppid: 200, name: 'server', cmd: './server', stat: 'R', tone: 'ok' });
      s.hl = [201];
    },
  );

  r.step(
    {
      title: '201 xong việc, gọi exit(0)',
      note: (
        <>
          <p>
            Kernel giải phóng bộ nhớ, đóng fd của 201, giữ lại <code>task_struct</code> với mã thoát 0, đặt trạng thái <b>Z</b>, rồi gửi{' '}
            <b>SIGCHLD</b> cho cha.
          </p>
          <p>
            Hành động mặc định của SIGCHLD là <b>bỏ qua</b>. Bản lỗi không có ai xử lý nó (không handler, không thread nào wait), nên signal
            này rơi vào im lặng. Không ai đọc mã thoát của 201.
          </p>
        </>
      ),
      code: 'server:@exit',
      log: [log.os('201: exit(0) → Z'), log.os('SIGCHLD → 200: mặc định, bỏ qua')],
    },
    () => {
      h.set(201, { stat: 'Z', cmd: '[server] <defunct>' });
      h.sigAt('chld1', 200, 'SIGCHLD', 'kernel');
      s.kern[1] = ['zombie', '1 (201)'];
      s.kernHl = [0, 1];
    },
  );

  r.step(
    {
      title: 'ps thấy <defunct>: một zombie',
      note: (
        <>
          <p>
            Zombie <b>không chạy</b>, không giữ bộ nhớ, không giữ file. Nó chỉ chiếm <b>một PID</b> và một <code>task_struct</code> (vài KB
            trong kernel). Trong <code>ps</code> nó có cột STAT = <code>Z</code> và tên kèm <code>&lt;defunct&gt;</code>.
          </p>
          <p>Một vài zombie không hại gì. Vấn đề là chúng chỉ biến mất khi cha wait hoặc khi cha chết.</p>
        </>
      ),
      log: log.warn('201 Z <defunct>, chờ cha wait()'),
    },
    () => {
      s.sig = null;
      s.kernHl = [1];
      h.term('$ ps -o pid,ppid,stat,cmd --ppid 200', '  201   200 Z    [server] <defunct>');
    },
  );

  r.step(
    {
      title: 'kill -9 zombie? Vô ích',
      note: (
        <>
          <p>
            Phản xạ đầu tiên: <code>kill -9 201</code>. Không có gì xảy ra. Zombie <b>đã chết rồi</b>; signal chỉ có tác dụng với tiến trình còn
            chạy code. Thứ duy nhất dọn được zombie là cha của nó gọi <code>wait</code>, hoặc cha chết để zombie được chuyển cho PID 1.
          </p>
        </>
      ),
      log: log.warn('kill -9 201: không hiệu lực với zombie'),
    },
    () => {
      h.term('$ kill -9 201; ps -o stat= -p 201', 'Z');
      h.sigAt('kill9', TERM_PT, 'SIGKILL', 'danger');
    },
  );

  r.step(
    {
      title: 'Thêm job: 202, 203 cũng thành zombie',
      note: (
        <p>
          Cứ mỗi job lại thêm một zombie. Với server xử lý hàng nghìn job mỗi giờ, sau vài ngày bảng tiến trình đầy những dòng{' '}
          <code>&lt;defunct&gt;</code>.
        </p>
      ),
      code: 'server:@spawn,@nowait',
      log: log.warn('zombie: 201, 202, 203'),
    },
    () => {
      s.sig = null;
      h.add({ pid: 202, ppid: 200, name: 'server', cmd: '[server] <defunct>', stat: 'Z', tone: 'ok' });
      h.add({ pid: 203, ppid: 200, name: 'server', cmd: '[server] <defunct>', stat: 'Z', tone: 'ok' });
      s.kern[1] = ['zombie', '3 (201, 202, 203)'];
      s.hl = [201, 202, 203];
    },
  );

  r.step(
    {
      title: 'Hậu quả: hết PID, fork() thất bại',
      note: (
        <>
          <p>
            PID là tài nguyên có hạn: <code>/proc/sys/kernel/pid_max</code> mặc định 32768 (nhiều distro mới nâng lên 4194304), và container
            thường bị giới hạn chặt hơn nhiều (<code>--pids-limit</code>, <code>pids.max</code> của cgroup, ví dụ 1024).
          </p>
          <p>
            Khi zombie chiếm hết, <code>fork()</code> trả <code>EAGAIN</code>: server không tạo được con, shell báo{' '}
            <i>"fork: Resource temporarily unavailable"</i>, thậm chí không SSH vào được để sửa.
          </p>
        </>
      ),
      log: log.warn('fork() = -1 EAGAIN khi hết PID'),
    },
    () => {
      s.kern.push(['pids.max (container)', '1024']);
      s.kernHl = [1, 2, 3];
      s.hl = [200];
    },
  );

  r.step(
    {
      title: 'Dừng server cũ: zombie bị chuyển cho PID 1',
      note: (
        <>
          <p>
            Ta deploy bản sửa, nên server cũ nhận SIGTERM, thoát gọn, và systemd (cha của nó) reap nó. Ngay khi 200 chết, kernel nhìn danh sách
            con của 200 và <b>chuyển chúng cho cha mới</b>: PID 1 (hoặc tiến trình "subreaper" gần nhất phía trên).
          </p>
          <p>Ba zombie giờ có PPID = 1. Nhìn cây bên trái: dây nối đổi từ 200 sang systemd.</p>
        </>
      ),
      code: 'server:@drain,@ret',
      log: [log.os('200 thoát, systemd reap'), log.os('reparent 201, 202, 203 → PID 1')],
    },
    () => {
      h.rm(200);
      for (const p of [201, 202, 203]) h.set(p, { ppid: 1 });
      s.hl = [1, 201, 202, 203];
    },
  );

  r.step(
    {
      title: 'PID 1 làm đúng nghĩa vụ: wait() mọi con mồ côi',
      note: (
        <>
          <p>
            init thật (systemd, tini…) luôn có handler SIGCHLD và gọi <code>wait</code> cho <b>mọi</b> con, kể cả con nhận nuôi. Ba zombie biến
            mất ngay lập tức.
          </p>
          <p className="muted">
            Đây là lý do chỉ cần restart cha là hết zombie. Nhưng nếu PID 1 là một chương trình không biết làm việc này (ví dụ app của bạn trong
            container), zombie sẽ ở lại mãi. Xem kịch bản <b>PID 1 trong container</b>.
          </p>
        </>
      ),
      log: log.ok('systemd: waitpid → 201, 202, 203 đã reap'),
    },
    () => {
      for (const p of [201, 202, 203]) h.rm(p);
      s.kern[1] = ['zombie', '0'];
      s.kernHl = [1];
      s.hl = [1];
    },
  );

  r.step(
    {
      title: 'Bản sửa: luôn có người wait con',
      note: (
        <>
          <p>
            Server mới (PID 300) đảm bảo mỗi con đều được wait. Go: <code>go cmd.Wait()</code>; Rust: một thread gọi{' '}
            <code>child.wait()</code>. Node, .NET có sẵn handler SIGCHLD gọi <code>waitpid</code>; JDK có thread "process reaper". Bạn chỉ
            cần nghe sự kiện thoát nếu muốn biết mã thoát.
          </p>
          <p className="muted">
            Viết tay bằng C thì cài handler SIGCHLD qua <code>sigaction()</code> (cờ <code>SA_RESTART</code>, <code>SA_NOCLDSTOP</code>), trong
            đó gọi <code>waitpid</code>.
          </p>
        </>
      ),
      code: 'server:@reap',
      log: log.app('server 300: mỗi con đều có người wait'),
    },
    () => {
      s.fixed = true;
      h.add({ pid: 300, ppid: 1, name: 'server', cmd: './server (fixed)', stat: 'R', tone: 'app' });
      s.kern[0] = ['SIGCHLD của 300', 'có người reap'];
      s.kernHl = [0];
      s.hl = [300];
    },
  );

  r.step(
    {
      title: 'Job mới: fork() ra 301, 301 làm xong và exit',
      note: (
        <p>
          Giống hệt trước: 301 làm job rồi <code>exit(0)</code>, thành zombie. Kernel gửi SIGCHLD cho 300. Lần này signal có người nghe.
        </p>
      ),
      code: 'server:@spawn,@exit',
      log: [log.os('fork() → 301'), log.os('301 exit(0) → Z, SIGCHLD → 300')],
    },
    () => {
      h.add({ pid: 301, ppid: 300, name: 'server', cmd: '[server] <defunct>', stat: 'Z', tone: 'ok' });
      h.sigAt('chld2', KERN_PT, 'SIGCHLD', 'kernel');
      s.kern[1] = ['zombie', '1 (301)'];
      s.kernHl = [1];
      s.hl = [301];
    },
  );

  r.step(
    {
      title: 'Có người wait: 301 được reap ngay',
      note: (
        <>
          <p>
            Go và Rust: goroutine/thread đang ngủ trong <code>wait4(301)</code> được kernel đánh thức ngay khi 301 thoát. Node và .NET: handler
            SIGCHLD của runtime chạy và gọi <code>waitpid(301, WNOHANG)</code>; JDK: thread reaper làm việc đó. 301 được reap, zombie biến mất
            sau vài micro giây.
          </p>
          <p className="muted">
            Handler C viết tay thường gọi <code>waitpid(-1, NULL, WNOHANG)</code>: "-1" là con bất kỳ, <code>WNOHANG</code> là "đừng ngủ nếu
            chưa có ai chết".
          </p>
        </>
      ),
      code: 'server:@reap',
      log: log.ok('waitpid → 301 reaped'),
    },
    () => {
      h.sigAt('chld2', 300, 'SIGCHLD', 'kernel');
      h.rm(301);
      s.kern[1] = ['zombie', '0'];
      s.hl = [300];
    },
  );

  r.step(
    {
      title: 'Handler SIGCHLD: vì sao phải lặp waitpid?',
      note: (
        <>
          <p>
            Signal thường <b>không xếp hàng</b>: kernel chỉ giữ một bit "SIGCHLD đang chờ". Nếu 5 con chết gần như cùng lúc trước khi handler
            kịp chạy, cha chỉ nhận <b>một</b> SIGCHLD. Gọi waitpid một lần thì chỉ reap được 1, bốn con còn lại thành zombie. Vì vậy handler
            (C viết tay, libuv, .NET) phải lặp <code>waitpid(…, WNOHANG)</code>: với <code>-1</code> tới khi hết, hoặc lần lượt với từng
            con đã biết.
          </p>
          <p className="muted">
            Cách "mỗi con một goroutine/thread chặn trong wait" (Go, Rust, JDK) không phụ thuộc signal nên không gặp vấn đề này.
          </p>
        </>
      ),
      code: 'server:@reap',
      log: log.os('5 lần exit có thể chỉ sinh 1 SIGCHLD'),
    },
    () => {
      s.sig = null;
    },
  );

  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Zombie = con đã chết nhưng cha chưa đọc mã thoát. Không giết được bằng kill; chỉ biến mất khi cha <code>wait</code> hoặc cha chết (PID 1
          nhận nuôi rồi reap). Cách sửa: handler SIGCHLD với vòng <code>waitpid(-1, WNOHANG)</code>, hoặc đặt SIGCHLD = <code>SIG_IGN</code>{' '}
          để kernel tự reap, hoặc dùng thư viện tiến trình của runtime và luôn wait (Go <code>cmd.Wait()</code>, Rust{' '}
          <code>child.wait()</code>; Node <code>child_process</code>, JDK, .NET tự reap).
        </p>
        <p>
          Thử kịch bản <b>Mồ côi</b> để thấy trường hợp ngược lại: cha chết trước con.
        </p>
      </>
    ),
    log: log.ok('zombie: 0'),
  });
}

/* ---------- Kịch bản 3: mồ côi ---------- */
function scnOrphan(c: Ctx) {
  const { r, s } = c;
  const h = helpers(c);
  s.procs = [
    { pid: 1, ppid: 0, name: 'systemd', cmd: '/sbin/init', stat: 'S', tone: 'muted' },
    { pid: 100, ppid: 1, name: 'bash', cmd: '-bash', stat: 'S', tone: 'muted' },
    { pid: 200, ppid: 100, name: 'app', cmd: './app', stat: 'R', tone: 'app' },
  ];
  s.term = ['$ ./app &', '[1] 200'];
  s.kern = [
    ['fd 3 của 200', 'socket :8080 LISTEN'],
    ['tham chiếu socket', '1'],
  ];
  s.hl = [200];

  r.step({
    title: 'Mọi tiến trình đều có cha',
    note: (
      <>
        <p>
          Cây tiến trình bắt đầu từ <b>PID 1</b> (systemd trên đa số Linux), là tiến trình đầu tiên kernel chạy khi khởi động. Mọi tiến trình
          khác đều được fork ra từ một cha nào đó. Ở đây bạn chạy <code>./app &amp;</code> từ bash: cha của app (200) là bash (100).
        </p>
        <p>
          app mở socket lắng nghe cổng 8080 (fd 3). Lệnh <code>pstree -p</code> vẽ đúng cái cây bên trái.
        </p>
      </>
    ),
    code: 'server:@listen',
    log: log.app('app 200: listen :8080 (fd 3)'),
  });

  r.step(
    {
      title: 'app fork() ra 201 để chạy job backup dài',
      note: (
        <>
          <p>
            app tạo con 201 để chạy một job backup mất vài phút. Con <b>kế thừa bảng fd</b> của cha: fd 3 của 201 trỏ tới <b>cùng</b> socket
            đang lắng nghe 8080. Socket đó giờ có 2 tham chiếu.
          </p>
          <p className="muted">
            Fork không exec (C, Python <code>multiprocessing</code>, prefork) thì con giữ mọi fd. Có exec thì fd mang cờ{' '}
            <code>CLOEXEC</code> tự đóng, trừ khi bạn truyền cho con: Go <code>ExtraFiles</code>, Node <code>child.send(…, server)</code> như
            code bên cạnh. JDK, .NET và Rust std để socket CLOEXEC nên con của chúng không giữ cổng, nhưng vẫn có thể giữ file lock, file tạm,
            kết nối DB.
          </p>
        </>
      ),
      code: 'server:@spawn',
      log: log.os('fork() → 201 (kế thừa fd 3)'),
    },
    () => {
      h.add({ pid: 201, ppid: 200, name: 'app', cmd: './app (backup)', stat: 'R', tone: 'ok' });
      s.kern = [
        ['fd 3 của 200', 'socket :8080 LISTEN'],
        ['fd 3 của 201', 'cùng socket đó'],
        ['tham chiếu socket', '2'],
      ];
      s.kernHl = [1, 2];
      s.hl = [201];
    },
  );

  r.step(
    {
      title: 'Cha bị kill -9',
      note: (
        <>
          <p>
            Ai đó (hoặc OOM killer) giết app bằng <code>kill -9 200</code>. SIGKILL không cho app cơ hội chạy dòng code nào: không handler, không
            dọn dẹp, không báo cho con.
          </p>
        </>
      ),
      log: log.warn('kill -9 200'),
    },
    () => {
      h.term('$ kill -9 200');
      h.sigAt('k9', TERM_PT, 'SIGKILL', 'danger');
      s.kernHl = [];
      s.hl = [200];
    },
  );

  r.step(
    {
      title: 'Kernel dọn 200: đóng fd, nhưng socket chưa đóng',
      note: (
        <>
          <p>
            Kernel kết thúc 200: giải phóng bộ nhớ, đóng mọi fd của nó. Nhưng "đóng fd" chỉ giảm số tham chiếu của socket từ 2 xuống 1. Socket
            chỉ thật sự đóng khi tham chiếu về 0, và 201 vẫn đang giữ. Cổng 8080 vẫn bị chiếm.
          </p>
          <p>200 thành zombie, kernel gửi SIGCHLD cho bash.</p>
        </>
      ),
      log: [log.os('200 chết: đóng fd 3 (refcount 2 → 1)'), log.os('200 → Z, SIGCHLD → bash')],
    },
    () => {
      h.sigAt('k9', 200, 'SIGKILL', 'danger');
      h.set(200, { stat: 'Z', cmd: '[app] <defunct>' });
      s.kern = [
        ['fd 3 của 201', 'socket :8080 LISTEN'],
        ['tham chiếu socket', '1'],
      ];
      s.kernHl = [1];
    },
  );

  r.step(
    {
      title: 'bash reap 200: "Killed", mã 137',
      note: (
        <p>
          bash có handler SIGCHLD (job control), nên nó gọi wait và in thông báo. Status cho biết 200 <b>bị signal 9 giết</b>, không tự exit, nên
          mã thoát quy ước là 128 + 9 = <b>137</b>.
        </p>
      ),
      code: 'shell:@wait,@status,@signaled',
      log: log.ok('bash: waitpid → 200 killed by signal 9'),
    },
    () => {
      s.sig = null;
      h.rm(200);
      h.term('[1]+  Killed                  ./app');
      s.hl = [100];
    },
  );

  r.step(
    {
      title: '201 thành mồ côi: kernel gán cho PID 1',
      note: (
        <>
          <p>
            Khi một tiến trình chết, kernel duyệt danh sách con của nó. Con nào còn sống trở thành <b>mồ côi</b> (orphan) và được{' '}
            <b>gán cha mới</b>: tiến trình "subreaper" gần nhất phía trên (đánh dấu bằng <code>prctl(PR_SET_CHILD_SUBREAPER)</code>), nếu không có
            thì là PID 1 của namespace. Nó không về tay ông (bash).
          </p>
          <p>Nhìn cây: 201 giờ nối thẳng vào systemd, PPID = 1.</p>
        </>
      ),
      log: log.os('reparent 201 → PID 1'),
    },
    () => {
      h.set(201, { ppid: 1 });
      s.hl = [1, 201];
    },
  );

  r.step(
    {
      title: 'Mồ côi vẫn chạy bình thường',
      note: (
        <>
          <p>
            Mồ côi <b>không phải lỗi</b> tự thân: 201 vẫn chạy backup như chưa có gì xảy ra. Daemon cổ điển còn cố tình fork hai lần để thành mồ
            côi, tách khỏi terminal.
          </p>
          <p>
            Rắc rối nằm ở những gì nó <b>còn giữ</b>: socket kế thừa, file lock, kết nối DB, file tạm. Và chẳng ai còn quản lý nó.
          </p>
        </>
      ),
      log: log.app('201: backup vẫn chạy, giữ fd 3'),
    },
    () => {
      s.hl = [201];
      s.kernHl = [0];
    },
  );

  r.step(
    {
      title: 'Khởi động lại app: EADDRINUSE',
      note: (
        <>
          <p>
            Bạn chạy lại <code>./app</code>. Nó gọi <code>bind()</code> cổng 8080 và thất bại: cổng vẫn đang bị một socket LISTEN chiếm, socket
            mà 201 kế thừa. Ứng dụng mới thoát ngay với lỗi.
          </p>
          <p className="muted">
            Đây là một lỗi thật hay gặp khi app fork worker mà không exec: mọi fd không có cờ <code>CLOEXEC</code> đều đi theo con. (Với
            fork + exec, fd có <code>O_CLOEXEC</code>/<code>SOCK_CLOEXEC</code> tự đóng lúc exec.)
          </p>
        </>
      ),
      log: log.warn('bind(:8080) = -1 EADDRINUSE'),
    },
    () => {
      h.term('$ ./app', 'listen: Address already in use (:8080)');
    },
  );

  r.step(
    {
      title: 'Tìm thủ phạm: ai đang giữ cổng?',
      note: (
        <p>
          <code>ss -ltnp</code> (hoặc <code>lsof -i :8080</code>) cho biết tiến trình nào giữ socket. Kết quả trỏ tới 201, một tiến trình mà bạn
          tưởng đã chết cùng app. <code>ps -o ppid= -p 201</code> ra 1: dấu hiệu của mồ côi.
        </p>
      ),
      log: log.app('ss: :8080 users:(("app",pid=201,fd=3))'),
    },
    () => {
      h.term('$ ss -ltnp "sport = :8080"', 'LISTEN 0 511 *:8080 users:(("app",pid=201,fd=3))');
      s.hl = [201];
    },
  );

  r.step(
    {
      title: '201 làm xong, exit: SIGCHLD gửi tới PID 1',
      note: (
        <p>
          Backup xong, 201 gọi <code>exit(0)</code>. Kernel đóng fd 3: tham chiếu socket về 0, socket đóng, cổng 8080 được giải phóng. 201
          thành zombie, và lần này SIGCHLD gửi tới cha mới của nó: <b>PID 1</b>.
        </p>
      ),
      code: 'server:@exit',
      log: [log.os('201 exit(0): socket refcount → 0, đóng :8080'), log.os('SIGCHLD → PID 1')],
    },
    () => {
      h.set(201, { stat: 'Z', cmd: '[app] <defunct>' });
      h.sigAt('chld', 1, 'SIGCHLD', 'kernel');
      s.kern = [
        ['socket :8080', 'đã đóng'],
        ['tham chiếu socket', '0'],
      ];
      s.kernHl = [0, 1];
    },
  );

  r.step(
    {
      title: 'PID 1 reap 201',
      note: (
        <p>
          systemd gọi <code>waitpid</code> và 201 biến mất. Đó là <b>nghĩa vụ đặc biệt của PID 1</b>: nhận nuôi và reap mọi mồ côi trên hệ thống.
          Một PID 1 không làm việc này (ví dụ app Node chạy trực tiếp làm PID 1 trong container) sẽ để lại zombie.
        </p>
      ),
      log: log.ok('systemd: reap 201'),
    },
    () => {
      s.sig = null;
      h.rm(201);
      s.hl = [1];
    },
  );

  r.step(
    {
      title: 'Giờ app mới khởi động được',
      note: <p>Cổng đã trống, app mới (PID 300) bind thành công. Sự cố kéo dài đúng bằng thời gian job backup mồ côi còn chạy.</p>,
      code: 'server:@listen',
      log: log.ok('app 300: listen :8080'),
    },
    () => {
      h.add({ pid: 300, ppid: 100, name: 'app', cmd: './app', stat: 'R', tone: 'app' });
      h.term('$ ./app &', '[1] 300');
      s.kern = [['fd 3 của 300', 'socket :8080 LISTEN']];
      s.kernHl = [0];
      s.hl = [300];
    },
  );

  r.step(
    {
      title: 'Làm sao để con chết theo cha?',
      note: (
        <>
          <ul>
            <li>
              <b>Giết cả nhóm</b>: con nằm cùng process group với cha, <code>kill -TERM -- -200</code> (PID âm) gửi signal cho cả nhóm.
            </li>
            <li>
              <b>PR_SET_PDEATHSIG</b>: con gọi <code>prctl(PR_SET_PDEATHSIG, SIGTERM)</code>, kernel tự gửi SIGTERM cho con khi cha chết.
            </li>
            <li>
              <b>cgroup</b>: systemd (mặc định <code>KillMode=control-group</code>) và container giết mọi tiến trình trong cgroup/namespace khi
              dừng service.
            </li>
            <li>
              Dùng <code>SOCK_CLOEXEC</code> và đóng fd không cần thiết trong con.
            </li>
          </ul>
        </>
      ),
      log: log.app('kill -- -PGID, PDEATHSIG, cgroup'),
    },
    () => {
      s.hl = [];
    },
  );

  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          <b>Zombie</b>: con chết, cha còn sống nhưng chưa wait. <b>Mồ côi</b>: cha chết, con còn sống, được gán cho subreaper hoặc PID 1, và
          PID 1 sẽ reap nó khi nó chết. Mồ côi không hại gì, trừ khi nó giữ tài nguyên mà bạn nghĩ đã được giải phóng.
        </p>
        <p>
          Thử kịch bản <b>PID 1 trong container</b> để thấy điều gì xảy ra khi PID 1 không làm tròn vai.
        </p>
      </>
    ),
    log: log.ok('orphan → PID 1 → reaped'),
  });
}

/* ---------- Kịch bản 4: SIGTERM vs SIGKILL ---------- */
function scnSignals(c: Ctx) {
  const { r, s } = c;
  const h = helpers(c);
  s.procs = [
    { pid: 1, ppid: 0, name: 'systemd', cmd: '/sbin/init', stat: 'S', tone: 'muted' },
    { pid: 100, ppid: 1, name: 'bash', cmd: '-bash', stat: 'S', tone: 'muted' },
    { pid: 200, ppid: 100, name: 'api', cmd: './server', stat: 'S', tone: 'app' },
    { pid: 300, ppid: 100, name: 'worker', cmd: './server', stat: 'S', tone: 'dns' },
  ];
  s.term = ['$ ./server &   # [1] 200', '$ ./server &   # [2] 300'];
  s.kern = [
    ['SIGTERM (15)', 'mặc định: kết thúc'],
    ['SIGKILL (9)', 'luôn: kết thúc'],
    ['pending của 200', '(trống)'],
  ];
  s.hl = [200, 300];

  r.step({
    title: 'Signal: kernel gõ cửa tiến trình',
    note: (
      <>
        <p>
          <b>Signal</b> là một thông báo nhỏ (chỉ là một con số) mà kernel chuyển tới tiến trình, bất kể nó đang làm gì. Nguồn có thể là tiến
          trình khác (syscall <code>kill</code>), terminal (Ctrl+C gửi SIGINT), hoặc chính kernel (SIGSEGV khi truy cập sai bộ nhớ, SIGCHLD khi
          con chết, SIGPIPE khi ghi vào socket đã đóng).
        </p>
        <p>
          Mỗi signal có một <b>hành động mặc định</b> (kết thúc, bỏ qua, dừng…). Tiến trình được phép thay bằng handler của nó, trừ hai ngoại lệ:{' '}
          <b>SIGKILL</b> và <b>SIGSTOP</b>.
        </p>
      </>
    ),
    log: log.os('2 instance server: 200 (api), 300 (worker)'),
  });

  r.step(
    {
      title: 'Server đăng ký handler cho SIGTERM',
      note: (
        <>
          <p>
            Lúc khởi động, cả hai tiến trình đăng ký nhận SIGTERM (<code>signal.NotifyContext</code>, <code>process.on('SIGTERM')</code>,{' '}
            <code>addShutdownHook</code>, <code>PosixSignalRegistration</code>, <code>signal_hook</code>). Bên dưới, runtime gọi syscall{' '}
            <code>rt_sigaction</code>: kernel ghi vào bảng xử lý signal của tiến trình, gặp SIGTERM thì nhảy vào handler đó thay vì kết thúc.
          </p>
          <p>
            Handler thật (viết bằng C trong runtime) chỉ bật cờ hoặc ghi một byte vào pipe, rồi code của bạn chạy trên goroutine, event loop
            hay thread riêng. Lý do: handler chen ngang code chính ở một thời điểm bất kỳ, nên trong đó chỉ được gọi các hàm{' '}
            <b>async-signal-safe</b>: không <code>malloc</code>, không <code>printf</code>, không lấy mutex.
          </p>
        </>
      ),
      code: 'server:@sigterm,@onterm',
      log: log.app('rt_sigaction(SIGTERM, handler)'),
    },
    () => {
      s.kern[0] = ['SIGTERM (15)', 'handler của runtime'];
      s.kernHl = [0];
    },
  );

  r.step(
    {
      title: 'kill 200: gửi SIGTERM',
      note: (
        <>
          <p>
            <code>kill 200</code> không có cờ nghĩa là gửi <b>SIGTERM</b> (15), lời đề nghị lịch sự "hãy dừng lại". Lệnh kill chỉ là vỏ của
            syscall <code>kill(200, SIGTERM)</code>. Kernel kiểm tra quyền (cùng user hoặc root), rồi <b>bật bit pending</b> SIGTERM trong{' '}
            <code>task_struct</code> của 200. Chưa có gì chạy cả.
          </p>
        </>
      ),
      log: log.os('kill(200, SIGTERM) → pending'),
    },
    () => {
      h.term('$ kill 200');
      h.sigAt('term200', TERM_PT, 'SIGTERM (15)', 'kernel');
      s.kern[2] = ['pending của 200', 'SIGTERM'];
      s.kernHl = [2];
      s.hl = [200];
    },
  );

  r.step(
    {
      title: 'Kernel chuyển 200 vào handler',
      note: (
        <>
          <p>
            200 đang ngủ (S) chờ kết nối (trong <code>accept()</code>, hoặc <code>epoll_wait</code> nếu runtime có event loop). Signal đánh
            thức nó. Ngay trước khi quay về user mode, kernel kiểm tra pending: thấy SIGTERM có handler, nó dựng một "khung signal" trên stack
            của 200 rồi cho CPU nhảy vào handler. Handler chuyển tin cho code của bạn: channel <code>ctx.Done()</code>, callback, shutdown hook,
            cờ <code>AtomicBool</code>.
          </p>
          <p className="muted">
            Syscall bị cắt ngang sẽ trả <code>EINTR</code>, hoặc được kernel tự gọi lại nếu handler đăng ký với <code>SA_RESTART</code>.
          </p>
        </>
      ),
      code: 'server:@onterm',
      log: log.os('deliver SIGTERM → handler'),
    },
    () => {
      h.sigAt('term200', 200, 'SIGTERM (15)', 'kernel');
      h.set(200, { stat: 'R' });
      s.kern[2] = ['pending của 200', '(trống)'];
    },
  );

  r.step(
    {
      title: 'Graceful shutdown: thoát vòng lặp, làm nốt việc dở',
      note: (
        <>
          <p>
            Handler trả về (qua syscall <code>rt_sigreturn</code>), code chính chạy tiếp, thấy cờ dừng nên ra khỏi vòng lặp và gọi{' '}
            <code>drainAndClose</code>: ngừng nhận kết nối mới, chờ các request đang xử lý xong, flush log, đóng kết nối DB.
          </p>
          <p className="muted">
            Framework làm sẵn phần này: Go <code>http.Server.Shutdown</code>, Node <code>server.close()</code>, Spring{' '}
            <code>server.shutdown=graceful</code>, ASP.NET Core <code>IHostApplicationLifetime</code>, axum{' '}
            <code>with_graceful_shutdown</code>.
          </p>
          <p>Đây là lý do SIGTERM tồn tại: cho app cơ hội dừng sạch.</p>
        </>
      ),
      code: 'server:@loop,@drain',
      log: log.app('200: drainAndClose()'),
    },
    () => {
      s.sig = null;
    },
  );

  r.step(
    {
      title: '200 exit(0), bash báo Done',
      note: (
        <p>
          200 trả về từ <code>main</code> với 0. Nó thành zombie thoáng qua, bash nhận SIGCHLD, reap, và in <code>Done</code>. Mã thoát 0: dừng
          thành công.
          <span className="muted">
            {' '}
            Riêng JVM: chạy xong shutdown hook thì thoát với mã 143 (128 + 15), bash in <code>Exit 143</code>; Docker, Kubernetes vẫn coi đó là
            dừng bình thường sau SIGTERM.
          </span>
        </p>
      ),
      code: 'server:@ret',
      log: log.ok('200 exited(0)'),
    },
    () => {
      h.rm(200);
      h.term('[1]-  Done                    ./server');
      s.hl = [300];
    },
  );

  r.step(
    {
      title: 'kill 300: handler chạy, nhưng tiến trình không dừng',
      note: (
        <>
          <p>
            Worker 300 cũng nhận SIGTERM và handler cũng bật cờ. Nhưng nó đang kẹt trong <code>drainAndClose</code>: một request chờ một câu
            query DB bị treo, không bao giờ xong. Graceful shutdown không có timeout, nên 300 cứ chờ.
          </p>
        </>
      ),
      code: 'server:@drain',
      log: log.warn('300: SIGTERM nhận, nhưng kẹt trong drain'),
    },
    () => {
      h.term('$ kill 300');
      h.sigAt('term300', 300, 'SIGTERM (15)', 'kernel');
      h.set(300, { stat: 'S' });
      s.kern[2] = ['300', 'kẹt ở drainAndClose'];
      s.kernHl = [2];
    },
  );

  r.step(
    {
      title: '10 giây trôi qua, 300 vẫn sống',
      note: (
        <p>
          SIGTERM chỉ là lời đề nghị: tiến trình bắt được nó thì có thể làm gì cũng được, kể cả không dừng. Mọi hệ thống quản lý tiến trình đều
          có <b>thời hạn</b>: Docker chờ 10 s, Kubernetes 30 s (<code>terminationGracePeriodSeconds</code>), systemd 90 s (
          <code>TimeoutStopSec</code>). Hết hạn là dùng biện pháp mạnh.
        </p>
      ),
      log: log.warn('t+10s: 300 vẫn chạy'),
    },
    () => {
      s.sig = null;
      s.kern[2] = ['300 sau 10 s', 'vẫn kẹt'];
    },
  );

  r.step(
    {
      title: 'kill -9 300: SIGKILL',
      note: (
        <>
          <p>
            <b>SIGKILL</b> (9) không bắt được, không chặn được, không bỏ qua được. Kernel thậm chí không chạy dòng code nào của 300: nó đánh dấu
            tiến trình phải chết và dọn ngay khi tiến trình rời kernel hoặc bị đánh thức.
          </p>
        </>
      ),
      log: log.warn('kill(300, SIGKILL)'),
    },
    () => {
      h.term('$ kill -9 300');
      h.sigAt('kill300', TERM_PT, 'SIGKILL (9)', 'danger');
      s.kernHl = [1];
    },
  );

  r.step(
    {
      title: '300 chết ngay, không kịp dọn dẹp',
      note: (
        <>
          <p>
            Không handler, không <code>drain</code>, không flush. Kernel tự đóng fd (nên kết nối TCP với client và DB bị đóng ngang), giải phóng
            bộ nhớ. bash reap và báo <code>Killed</code>: mã <b>137</b> = 128 + 9.
          </p>
          <p>
            Hậu quả: request đang dở trả lỗi cho client, log còn trong buffer bị mất, file tạm và lock file còn nằm lại, giao dịch DB dở bị DB
            rollback khi thấy kết nối đứt.
          </p>
        </>
      ),
      code: 'shell:@signaled',
      log: log.warn('300 killed by signal 9 → $? = 137'),
    },
    () => {
      h.sigAt('kill300', 300, 'SIGKILL (9)', 'danger');
      h.set(300, { stat: 'Z', cmd: '[server] <defunct>' });
      s.kern[2] = ['300', 'chết bởi signal 9'];
    },
  );

  r.step(
    {
      title: 'bash reap 300',
      note: <p>Như mọi tiến trình khác, kể cả bị SIGKILL, 300 vẫn qua giai đoạn zombie cho tới khi cha (bash) wait.</p>,
      code: 'shell:@wait,@signaled',
      log: log.ok('bash: reap 300, status = signal 9'),
    },
    () => {
      s.sig = null;
      h.rm(300);
      h.term('[2]+  Killed                  ./server', '$ echo $?', '137');
      s.hl = [100];
    },
  );

  r.step(
    {
      title: 'Ngoại lệ: tiến trình ở trạng thái D',
      note: (
        <>
          <p>
            Nếu tiến trình đang ngủ <b>không ngắt được</b> (<code>D</code>, thường là chờ đĩa hoặc NFS bị treo), kể cả SIGKILL cũng phải đợi tới
            khi I/O đó trả về. Đó là lý do đôi khi <code>kill -9</code> "không ăn": xem cột STAT trong <code>ps</code> và{' '}
            <code>/proc/&lt;pid&gt;/stack</code>.
          </p>
        </>
      ),
      log: log.os('D state: SIGKILL chờ I/O xong'),
    },
    () => {
      s.kernHl = [];
    },
  );

  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          <b>SIGTERM</b> = xin dừng, app bắt được và dọn dẹp (graceful shutdown). <b>SIGKILL</b> = kernel giết ngay, không ai cản được. Quy trình
          chuẩn ở mọi nơi: gửi SIGTERM, chờ một khoảng, rồi SIGKILL. App của bạn phải dừng xong <b>trong</b> khoảng đó, nên shutdown cũng cần
          timeout.
        </p>
        <p>
          Thử kịch bản <b>PID 1 trong container</b>: SIGTERM được gửi nhưng app không bao giờ nhận được.
        </p>
      </>
    ),
    log: log.ok('SIGTERM → chờ → SIGKILL'),
  });
}

/* ---------- Kịch bản 5: PID 1 trong container ---------- */
function scnContainer(c: Ctx) {
  const { r, s } = c;
  const h = helpers(c);
  s.procs = [
    { pid: -1, ppid: 0, name: 'containerd-shim', cmd: 'containerd-shim', stat: 'S', tone: 'muted' },
    { pid: 1, ppid: -1, name: 'sh', cmd: '/bin/sh /app/start.sh', stat: 'S', tone: 'kernel' },
  ];
  s.term = ['$ docker run -d --name api my-api:bad'];
  s.kern = [
    ['PID 1', 'sh (không trap SIGTERM)'],
    ['quy tắc PID 1', 'chỉ nhận signal có handler'],
  ];
  s.hl = [1];

  r.step({
    title: 'Container: một PID namespace mới, bắt đầu từ PID 1',
    note: (
      <>
        <p>
          <code>docker run</code> nhờ runc tạo một <b>PID namespace</b> mới. Tiến trình đầu tiên trong đó thấy mình là <b>PID 1</b>, dù trên
          host nó có PID khác (ví dụ 4123). Ở đây image dùng <code>CMD ["/app/start.sh"]</code>, nên PID 1 là <b>sh</b> đang chạy script.
        </p>
        <p>
          PID 1 trong namespace đóng vai init: nhận nuôi mồ côi, và được kernel <b>bảo vệ</b> theo một cách đặc biệt mà ta sắp thấy.
        </p>
      </>
    ),
    code: 'Dockerfile:1-4',
    log: log.os('runc: PID namespace mới, PID 1 = sh start.sh'),
  });

  r.step(
    {
      title: 'start.sh chạy migrate (PID 7) rồi chờ',
      note: (
        <p>
          Dòng đầu của script: sh fork + exec <code>node migrate.js</code> thành PID 7 và wait. Migrate xong, exit 0, sh reap. Chính là cơ chế
          fork → exec → wait của kịch bản đầu.
        </p>
      ),
      code: 'Dockerfile:5',
      log: [log.os('sh: fork+exec node migrate.js → 7'), log.ok('7 exited(0), reaped')],
    },
    () => {
      h.add({ pid: 7, ppid: 1, name: 'node', cmd: 'node migrate.js', stat: 'R', tone: 'ok' });
      s.hl = [7];
    },
  );

  r.step(
    {
      title: 'Dòng 2: node server.js là CON của sh (PID 8)',
      note: (
        <>
          <p>
            Dòng thứ hai không có <code>exec</code>, nên sh lại fork ra con PID 8 chạy <code>node server.js</code>, rồi sh <b>ngủ trong wait</b>.
            Server phục vụ request bình thường.
          </p>
          <p>Chú ý: app thật của bạn không phải PID 1. PID 1 là một cái shell đang ngủ.</p>
        </>
      ),
      code: 'Dockerfile:6',
      log: log.os('sh: fork+exec node server.js → 8, sh wait'),
    },
    () => {
      h.rm(7);
      h.add({ pid: 8, ppid: 1, name: 'node', cmd: 'node server.js', stat: 'R', tone: 'app' });
      s.hl = [8];
    },
  );

  r.step(
    {
      title: 'docker stop: SIGTERM gửi tới PID 1',
      note: (
        <p>
          Khi deploy phiên bản mới, <code>docker stop api</code> (hoặc Kubernetes xoá pod) gửi <b>SIGTERM</b> tới <b>đúng một</b> tiến trình: PID
          1 của container. Docker không tự gửi cho các tiến trình khác.
        </p>
      ),
      log: log.os('docker stop → SIGTERM → PID 1 (sh)'),
    },
    () => {
      h.term('$ docker stop api');
      h.sigAt('t1', center('container', -1), 'SIGTERM', 'kernel');
      s.hl = [-1];
    },
  );

  r.step(
    {
      title: 'Kernel vứt SIGTERM: PID 1 không có handler',
      note: (
        <>
          <p>
            Quy tắc của kernel: PID 1 của một namespace chỉ nhận những signal mà nó <b>đã đăng ký handler</b>. Signal mang hành động mặc định
            (như SIGTERM → kết thúc) bị <b>bỏ đi</b>, để init không thể bị giết nhầm. sh không có <code>trap … TERM</code>, nên SIGTERM biến mất
            không dấu vết.
          </p>
          <p className="muted">Ngoại lệ duy nhất: SIGKILL và SIGSTOP gửi từ namespace cha (host) luôn được thực thi.</p>
        </>
      ),
      log: log.warn('PID 1 không có handler SIGTERM → bỏ qua'),
    },
    () => {
      h.sigAt('t1', 1, 'SIGTERM', 'kernel');
      s.kernHl = [0, 1];
      s.hl = [1];
    },
  );

  r.step(
    {
      title: 'Kể cả nhận được, sh cũng không chuyển tiếp cho node',
      note: (
        <p>
          Shell không có thói quen <b>chuyển tiếp</b> signal cho tiến trình con. Ngay cả khi sh có trap, trap chỉ chạy sau khi lệnh foreground
          (node) kết thúc. Node (PID 8) không hề biết container sắp bị dừng, vẫn nhận request mới.
        </p>
      ),
      log: log.warn('node 8: không nhận được gì'),
    },
    () => {
      s.sig = null;
      s.hl = [8];
      s.kern.push(['node (8)', 'vẫn phục vụ request']);
      s.kernHl = [2];
    },
  );

  r.step(
    {
      title: 'Chờ hết 10 giây grace period',
      note: (
        <p>
          Docker chờ mặc định 10 s (<code>--time</code>), Kubernetes 30 s. Mỗi lần deploy, mỗi container mất trọn khoảng này dù app có thể dừng
          trong 1 giây. Rolling update 20 pod là thêm nhiều phút vô ích.
        </p>
      ),
      log: log.warn('t = 10 s: container vẫn chạy'),
    },
    () => {
      s.kern.push(['đồng hồ', 't = 10 s']);
      s.kernHl = [3];
    },
  );

  r.step(
    {
      title: 'Hết hạn: SIGKILL tới PID 1',
      note: (
        <p>
          Docker gửi <b>SIGKILL</b>. Từ namespace cha, SIGKILL luôn được thực thi kể cả với PID 1. sh chết ngay.
        </p>
      ),
      log: log.warn('SIGKILL → PID 1'),
    },
    () => {
      h.sigAt('k1', 1, 'SIGKILL', 'danger');
      s.hl = [1];
    },
  );

  r.step(
    {
      title: 'PID 1 chết: kernel giết mọi thứ trong namespace',
      note: (
        <>
          <p>
            Khi init của namespace chết, kernel gửi <b>SIGKILL</b> cho mọi tiến trình còn lại trong namespace. Node (8) chết giữa chừng: request
            đang xử lý bị cắt, kết nối DB đứt, không có graceful shutdown nào. Container dừng với mã <b>137</b>.
          </p>
          <p>Trên Kubernetes bạn thấy lỗi 502/connection reset rải rác mỗi lần deploy.</p>
        </>
      ),
      log: [log.warn('PID 1 chết → SIGKILL mọi tiến trình trong ns'), log.warn('api exited (137) sau 10 s')],
    },
    () => {
      h.sigAt('k8', 8, 'SIGKILL', 'danger');
      h.rm(1);
      h.set(8, { stat: 'Z' });
      h.term('api   # docker stop mất 10.2 s', '$ docker inspect -f "{{.State.ExitCode}}" api', '137');
      s.kern = [
        ['PID 1', 'đã chết (SIGKILL)'],
        ['mã thoát container', '137 = 128 + 9'],
      ];
      s.kernHl = [0, 1];
      s.hl = [8];
    },
  );

  r.step(
    {
      title: 'Vấn đề thứ hai: PID 1 phải reap mồ côi',
      note: (
        <>
          <p>
            Nếu app sinh tiến trình con (ImageMagick, Chrome headless, git…) và cha của chúng chết trước, chúng thành mồ côi và được gán cho PID
            1. Nếu PID 1 là <code>node server.js</code> (exec form không có init), node không wait cho những con không phải của nó: zombie tích
            lũy tới khi hết <code>pids.max</code>.
          </p>
        </>
      ),
      log: log.warn('PID 1 không reap → zombie trong container'),
    },
    () => {
      s.sig = null;
      h.rm(8);
      s.hl = [];
    },
  );

  r.step(
    {
      title: 'Bản sửa: tini làm PID 1, exec node',
      note: (
        <>
          <p>Ba thay đổi:</p>
          <ol>
            <li>
              <code>ENTRYPOINT ["/usr/bin/tini", "--"]</code> (hoặc <code>docker run --init</code>): một init tí hon làm PID 1. tini có handler
              cho mọi signal, <b>chuyển tiếp</b> cho con, và reap mọi zombie.
            </li>
            <li>
              <code>exec node server.js</code> trong start.sh: shell thay mình bằng node thay vì fork.
            </li>
            <li>
              server.js bắt SIGTERM: <code>process.on('SIGTERM', …)</code>.
            </li>
          </ol>
        </>
      ),
      code: 'Dockerfile:8-16',
      log: log.app('ENTRYPOINT tini · exec node · handler SIGTERM'),
    },
    () => {
      s.fixed = true;
      s.procs = [
        { pid: -1, ppid: 0, name: 'containerd-shim', cmd: 'containerd-shim', stat: 'S', tone: 'muted' },
        { pid: 1, ppid: -1, name: 'tini', cmd: '/usr/bin/tini -- /app/start.sh', stat: 'S', tone: 'kernel' },
        { pid: 7, ppid: 1, name: 'sh', cmd: '/bin/sh /app/start.sh', stat: 'R', tone: 'ok' },
      ];
      s.term = ['$ docker run -d --name api my-api:fixed'];
      s.kern = [
        ['PID 1', 'tini (handler mọi signal)'],
        ['tini', 'chuyển tiếp signal, reap zombie'],
      ];
      s.kernHl = [0, 1];
      s.hl = [1, 7];
    },
  );

  r.step(
    {
      title: 'exec: sh biến thành node, PID 7 giữ nguyên',
      note: (
        <>
          <p>
            Sau migrate, dòng <code>exec node server.js</code> gọi <code>execve</code> ngay trong tiến trình sh. Không fork: PID 7 bỏ image sh,
            nạp node. Giờ tini có đúng một con là node, không còn shell trung gian nào nuốt signal.
          </p>
          <p className="muted">
            Đây cũng là lý do nên dùng <b>exec form</b> <code>CMD ["node", "server.js"]</code> thay cho shell form{' '}
            <code>CMD node server.js</code> (shell form chạy qua <code>/bin/sh -c</code>).
          </p>
        </>
      ),
      code: 'Dockerfile:14-15',
      log: log.os('execve("node") trong PID 7'),
    },
    () => {
      h.set(7, { name: 'node', cmd: 'node server.js', tone: 'app' });
      s.hl = [7];
    },
  );

  r.step(
    {
      title: 'docker stop: tini nhận SIGTERM',
      note: (
        <p>
          SIGTERM lại tới PID 1. Lần này PID 1 là tini, có handler, nên kernel giao signal bình thường.
        </p>
      ),
      log: log.os('SIGTERM → PID 1 (tini): có handler'),
    },
    () => {
      h.term('$ docker stop api');
      h.sigAt('t2', center('container', -1), 'SIGTERM', 'kernel');
      s.hl = [-1, 1];
    },
  );

  r.step(
    {
      title: 'tini chuyển tiếp SIGTERM cho node',
      note: (
        <p>
          tini nhận SIGTERM và gọi <code>kill(7, SIGTERM)</code>. node là tiến trình bình thường (không phải PID 1) nên nhận được, và vì có{' '}
          <code>process.on('SIGTERM')</code>, handler JS chạy.
        </p>
      ),
      log: log.os('tini: kill(7, SIGTERM)'),
    },
    () => {
      h.sigAt('t2', 1, 'SIGTERM', 'kernel');
      s.hl = [1];
    },
  );

  r.step(
    {
      title: 'node graceful shutdown',
      note: (
        <>
          <p>
            Handler gọi <code>server.close()</code> (ngừng nhận kết nối mới, chờ request dở xong), đóng pool DB, flush log, rồi{' '}
            <code>process.exit(0)</code>. Thêm một <code>setTimeout(…, 8000).unref()</code> gọi <code>process.exit(1)</code> để chắc chắn dừng
            trước khi bị SIGKILL.
          </p>
          <p className="muted">
            Trên Kubernetes còn một chi tiết: pod bị gỡ khỏi Service gần như song song với SIGTERM, nên vài request vẫn tới sau SIGTERM. Thêm{' '}
            <code>preStop: sleep 5</code> hoặc chờ vài giây trước khi close. Xem bài <a href="#/lesson/graceful-shutdown">Graceful shutdown</a>.
          </p>
        </>
      ),
      code: 'Dockerfile:16',
      log: log.app('node: server.close() → exit(0)'),
    },
    () => {
      h.sigAt('t2', 7, 'SIGTERM', 'kernel');
      s.hl = [7];
    },
  );

  r.step(
    {
      title: 'node exit 0, tini reap rồi thoát với cùng mã',
      note: (
        <p>
          node thoát với mã 0. tini (cha của nó) nhận SIGCHLD, reap, rồi tự thoát với <b>đúng mã thoát của con</b>. PID 1 chết, container dừng
          sau khoảng 1 giây thay vì 10, mã <b>0</b>.
        </p>
      ),
      log: log.ok('api exited (0) sau 0.9 s'),
    },
    () => {
      s.sig = null;
      h.rm(7);
      h.rm(1);
      h.term('api   # docker stop mất 0.9 s', '$ docker inspect -f "{{.State.ExitCode}}" api', '0');
      s.kern = [
        ['node', 'exit(0), tini reap'],
        ['mã thoát container', '0'],
      ];
      s.kernHl = [1];
      s.hl = [-1];
    },
  );

  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Trong container, <b>PID 1 phải</b>: (1) có handler cho SIGTERM, (2) chuyển tiếp signal cho app nếu app không phải PID 1, (3) reap mồ
          côi. Shell script và phần lớn app không làm được cả ba. Công thức an toàn: <code>tini</code>/<code>dumb-init</code> (hoặc{' '}
          <code>--init</code>) + exec form + <code>exec</code> trong script + app tự bắt SIGTERM có timeout.
        </p>
        <p>
          Quay lại kịch bản <b>SIGTERM vs SIGKILL</b> để ôn lại hành vi của signal bên ngoài container.
        </p>
      </>
    ),
    log: log.ok('tini + exec + handler: dừng sạch'),
  });
}

function build(inputs: Record<string, unknown>) {
  const scn = (String(inputs.scenario ?? 'normal') as Scn) in POS ? (String(inputs.scenario ?? 'normal') as Scn) : 'normal';
  const r = recorder<S>({ procs: [], hl: [], term: [], kern: [], kernHl: [], mem: null, sig: null, fixed: false });
  const c: Ctx = { r, s: r.state, scn };
  if (scn === 'normal') scnNormal(c);
  else if (scn === 'zombie') scnZombie(c);
  else if (scn === 'orphan') scnOrphan(c);
  else if (scn === 'signals') scnSignals(c);
  else scnContainer(c);
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const STAT_TXT: Record<Stat, string> = { R: 'R chạy', S: 'S ngủ', Z: 'Z zombie' };
const STAT_TONE: Record<Stat, Tone> = { R: 'ok', S: 'kernel', Z: 'danger' };

function ProcBox({ p, scn, active }: { p: Proc; scn: Scn; active: boolean }) {
  const pos = POS[scn][p.pid];
  if (!pos) return null;
  const [x, y] = pos;
  const shim = p.pid < 0;
  const tone: Tone = p.stat === 'Z' ? 'danger' : p.tone;
  const pillTxt = STAT_TXT[p.stat];
  const pw = pillTxt.length * 6.7 + 14;
  return (
    <>
      <Box
        x={x}
        y={y}
        w={BW}
        h={BH}
        title={shim ? 'containerd-shim' : `PID ${p.pid} · ${p.name}`}
        sub={shim ? '(host)' : `PPID ${Math.max(0, p.ppid)}`}
        tone={tone}
        active={active}
        dashed={p.stat === 'Z'}
      />
      {!shim && <Pill x={x + BW - pw - 8} y={y + 30} text={pillTxt} tone={STAT_TONE[p.stat]} solid={p.stat !== 'S'} />}
    </>
  );
}

function Edge({ from, to }: { from: [number, number]; to: [number, number] }) {
  const [px, py] = from;
  const [cx, cy] = to;
  let d: string;
  if (py === cy) d = `M${px + BW},${py + BH / 2} L${cx},${cy + BH / 2}`;
  else {
    const bx = px + 24;
    const by = cy - 10;
    d = `M${bx},${py + BH} L${bx},${by} L${cx + 24},${by} L${cx + 24},${cy}`;
  }
  return (
    <g className="wire tone-muted">
      <path d={d} markerEnd="url(#arrow-muted)" />
    </g>
  );
}

function MemPanel({ mem }: { mem: Mem }) {
  const PX = 594;
  const FX = 712;
  const CX = 842;
  const Y0 = 334;
  const ROW = 23;
  const segs = ['code', 'data', 'heap', 'stack'];
  const fy = (id: string) => Y0 + mem.frames.findIndex((f) => f.id === id) * ROW;
  return (
    <>
      <Label x={PX} y={326} size={12} tone="app">
        trang ảo cha
      </Label>
      <Label x={FX} y={326} size={12} tone="muted">
        RAM vật lý
      </Label>
      <Label x={CX} y={326} size={12} tone="ok">
        trang ảo con
      </Label>
      {segs.map((sg, i) => {
        const y = Y0 + i * ROW;
        return (
          <g key={'p' + sg} className="tone-app">
            <rect x={PX} y={y} width={84} height={19} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
            <text x={PX + 8} y={y + 14} fontSize={11} className="mono">
              {sg}
            </text>
            <line x1={PX + 84} y1={y + 9.5} x2={FX} y2={fy(mem.parent[i]) + 9.5} style={{ stroke: 'var(--c-app)', strokeWidth: 1.2, opacity: 0.7 }} />
          </g>
        );
      })}
      {mem.child &&
        segs.map((sg, i) => {
          const y = Y0 + i * ROW;
          return (
            <g key={'c' + sg} className="tone-ok">
              <rect x={CX} y={y} width={86} height={19} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
              <text x={CX + 8} y={y + 14} fontSize={11} className="mono">
                {sg}
              </text>
              <line
                x1={CX}
                y1={y + 9.5}
                x2={FX + 106}
                y2={fy(mem.child![i]) + 9.5}
                style={{ stroke: 'var(--c-ok)', strokeWidth: 1.2, opacity: 0.8 }}
              />
            </g>
          );
        })}
      {mem.frames.map((f, i) => {
        const y = Y0 + i * ROW;
        return (
          <g key={f.id} className={`tone-${f.tone}`}>
            <rect x={FX} y={y} width={106} height={19} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
            <text x={FX + 6} y={y + 14} fontSize={11} className="mono">
              {f.label}
            </text>
          </g>
        );
      })}
    </>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const scn = (String(inputs.scenario ?? 'normal') as Scn) in POS ? (String(inputs.scenario ?? 'normal') as Scn) : 'normal';
  const byPid = new Map(s.procs.map((p) => [p.pid, p]));
  const psRows = s.procs.filter((p) => p.pid > 0);
  const termLines = s.term.slice(-8);

  return (
    <Stage label="fork, exec, signal và zombie">
      <Box x={20} y={40} w={540} h={262} title="Cây tiến trình (pstree -p)" tone="muted" dashed />
      {scn === 'container' && (
        <>
          <rect x={30} y={150} width={520} height={146} rx={10} style={{ fill: 'none', stroke: 'var(--c-net)', strokeDasharray: '6 5' }} />
          <Label x={540} y={171} anchor="end" size={14} tone="net">
            container · PID namespace riêng
          </Label>
        </>
      )}
      {s.procs.map((p) => {
        const par = byPid.get(p.ppid);
        const a = POS[scn][p.ppid];
        const b = POS[scn][p.pid];
        if (!par || !a || !b) return null;
        return <Edge key={`e${p.pid}-${p.ppid}`} from={a} to={b} />;
      })}
      {s.procs.map((p) => (
        <ProcBox key={p.pid} p={p} scn={scn} active={s.hl.includes(p.pid)} />
      ))}

      {/* Terminal */}
      <Box x={20} y={318} w={540} h={207} title="Terminal" tone="muted" />
      {termLines.map((t, i) => (
        <text
          key={i}
          x={36}
          y={364 + i * 19}
          fontSize={12}
          className="mono"
          style={{ fill: t.startsWith('$') ? 'var(--c-app)' : 'var(--text)', whiteSpace: 'pre' }}
        >
          {t}
        </text>
      ))}

      {/* ps */}
      <Html x={580} y={40} w={360} h={214}>
        <MiniTable
          title={scn === 'container' ? 'ps -eo pid,ppid,stat,cmd (trong container)' : 'ps -eo pid,ppid,stat,cmd'}
          tone="kernel"
          head={['PID', 'PPID', 'STAT', 'CMD']}
          rows={psRows.map((p) => [String(p.pid), String(Math.max(0, p.ppid)), p.stat, p.cmd])}
          highlight={psRows.map((p, i) => (s.hl.includes(p.pid) ? i : -1)).filter((i) => i >= 0)}
        />
      </Html>

      {/* Kernel / bộ nhớ */}
      {s.mem ? (
        <>
          <Box x={580} y={266} w={360} h={259} title="Bộ nhớ: copy-on-write" sub={s.mem.note} tone="hw" />
          <MemPanel mem={s.mem} />
        </>
      ) : (
        <>
          <Box x={580} y={266} w={360} h={259} title="Kernel ghi nhận" sub={s.fixed ? 'bản đã sửa' : undefined} tone="kernel" />
          <Html x={592} y={312} w={336} h={204}>
            <MiniTable head={['mục', 'giá trị']} rows={s.kern} highlight={s.kernHl} tone="kernel" />
          </Html>
        </>
      )}

      {s.sig && (
        <Packet key={s.sig.key} x={s.sig.x} y={s.sig.y} layers={[{ text: s.sig.text, tone: s.sig.tone }]} />
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Code({ children }: { children: ReactNode }) {
  return (
    <pre>
      <code>{children}</code>
    </pre>
  );
}

function Explain() {
  return (
    <>
      <h2>Vì sao cần hiểu fork, exec và signal?</h2>
      <p>
        Mọi thứ bạn chạy trên server (node, java, nginx, cron job, lệnh trong CI, container) đều là một tiến trình sinh ra bằng cùng một cơ
        chế, và dừng lại bằng cùng một cơ chế. Hiểu nó giúp bạn trả lời những câu hỏi rất thực tế: vì sao <code>docker stop</code> mất đúng 10
        giây, vì sao container báo mã 137, vì sao <code>ps</code> đầy <code>&lt;defunct&gt;</code>, vì sao restart app báo "port đang dùng".
      </p>

      <h2>Vòng đời một tiến trình</h2>
      <table>
        <thead>
          <tr>
            <th>Syscall</th>
            <th>Ai gọi</th>
            <th>Làm gì</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>fork()</code> / <code>clone()</code>
            </td>
            <td>cha</td>
            <td>Tạo bản sao: PID mới, bảng trang chép (COW), fd chép. Trả PID con cho cha, 0 cho con.</td>
          </tr>
          <tr>
            <td>
              <code>execve()</code>
            </td>
            <td>con</td>
            <td>Thay toàn bộ image bằng chương trình mới. Giữ PID, PPID, fd (trừ CLOEXEC), cwd. Thành công thì không trả về.</td>
          </tr>
          <tr>
            <td>
              <code>exit()</code>
            </td>
            <td>con</td>
            <td>Giải phóng tài nguyên, giữ mã thoát, thành zombie, kernel gửi SIGCHLD cho cha.</td>
          </tr>
          <tr>
            <td>
              <code>waitpid()</code>
            </td>
            <td>cha</td>
            <td>Lấy mã thoát, xoá zombie (reap). Không có con nào xong thì ngủ, trừ khi dùng WNOHANG.</td>
          </tr>
        </tbody>
      </table>
      <p>
        Thread trên Linux cũng được tạo bằng <code>clone()</code>, chỉ khác cờ: <code>CLONE_VM | CLONE_FILES | CLONE_SIGHAND | CLONE_THREAD</code>{' '}
        nghĩa là dùng chung bộ nhớ, fd, signal handler với cha thay vì chép. Đó là toàn bộ khác biệt giữa "tiến trình" và "thread" nhìn từ kernel
        (bài <a href="#/lesson/threads-sync">Thread &amp; đồng bộ</a>).
      </p>

      <h2>Copy-on-write: fork rẻ nhưng không miễn phí</h2>
      <ul>
        <li>fork chỉ chép bảng trang, không chép dữ liệu. Nhưng với tiến trình dùng 20 GB RAM, chỉ bảng trang cũng là hàng chục MB, fork tốn vài chục ms.</li>
        <li>
          Sau fork, mỗi lần cha hoặc con ghi vào một trang dùng chung là một page fault + chép 4 KB. <b>Redis</b> dùng fork để chụp snapshot
          (BGSAVE): nếu trong lúc đó app ghi nhiều, gần như mọi trang bị chép và RAM có thể tăng gấp đôi. Transparent Huge Pages có thể tăng chi phí
          copy-on-write; kernel có thể chép huge page hoặc tách thành trang nhỏ tuỳ trường hợp.
        </li>
        <li>
          Linux mặc định cho phép <i>overcommit</i>: fork thành công dù RAM không đủ cho một bản sao đầy đủ. Nếu sau đó cả hai cùng ghi, OOM
          killer sẽ ra tay.
        </li>
        <li>
          Thread mà gọi fork thì chỉ thread đó được chép sang con; mutex do thread khác giữ sẽ kẹt mãi trong con. Quy tắc: sau fork trong chương
          trình đa luồng, chỉ gọi exec ngay.
        </li>
      </ul>

      <h2>Mã thoát</h2>
      <table>
        <thead>
          <tr>
            <th>Mã</th>
            <th>Ý nghĩa</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>0</td>
            <td>Thành công</td>
          </tr>
          <tr>
            <td>1, 2, …</td>
            <td>Lỗi do chương trình tự định nghĩa (2 thường là sai cú pháp lệnh)</td>
          </tr>
          <tr>
            <td>126</td>
            <td>Có file nhưng không chạy được (thiếu quyền x)</td>
          </tr>
          <tr>
            <td>127</td>
            <td>Không tìm thấy lệnh (exec thất bại)</td>
          </tr>
          <tr>
            <td>128 + N</td>
            <td>Bị signal N giết: 130 = Ctrl+C (SIGINT), 137 = SIGKILL (kill -9 hoặc OOM killer), 143 = SIGTERM, 139 = SIGSEGV</td>
          </tr>
        </tbody>
      </table>
      <p>
        Thấy pod <code>OOMKilled</code> với exit code 137 nghĩa là cgroup vượt <code>memory.max</code> và kernel gửi SIGKILL (bài{' '}
        <a href="#/lesson/memory-leak">Memory leak</a>). Exit 137 mà không OOM thì thường là hết grace period.
      </p>

      <h2>Zombie và mồ côi</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Zombie</th>
            <th>Mồ côi (orphan)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Chuyện gì</td>
            <td>Con đã chết, cha còn sống nhưng chưa wait</td>
            <td>Cha chết trước, con còn sống</td>
          </tr>
          <tr>
            <td>Tốn gì</td>
            <td>Giữ PID và ít bộ nhớ kernel; đã nhả không gian địa chỉ, không chạy CPU</td>
            <td>Mọi tài nguyên con đang giữ (fd, socket, lock, RAM)</td>
          </tr>
          <tr>
            <td>Kết cục</td>
            <td>Cha wait, hoặc cha chết thì PID 1 nhận và reap</td>
            <td>Được gán cho subreaper hoặc PID 1; PID 1 reap khi nó chết</td>
          </tr>
          <tr>
            <td>kill -9 có tác dụng?</td>
            <td>Không (đã chết)</td>
            <td>Có</td>
          </tr>
        </tbody>
      </table>
      <p>Ba cách tránh zombie trong code tự fork:</p>
      <ul>
        <li>
          Handler SIGCHLD với vòng <code>while (waitpid(-1, NULL, WNOHANG) &gt; 0)</code>.
        </li>
        <li>
          <code>signal(SIGCHLD, SIG_IGN)</code>: kernel tự reap, đổi lại không biết mã thoát. Chú ý: đặt <i>tường minh</i> SIG_IGN khác với để
          mặc định (mặc định cũng "bỏ qua" nhưng vẫn để lại zombie).
        </li>
        <li>
          Dùng thư viện của runtime: Node <code>child_process</code> (libuv tự reap), Python <code>subprocess.run</code> hoặc nhớ gọi{' '}
          <code>Popen.wait()</code>, Go <code>cmd.Wait()</code>. Quên <code>Wait()</code> là cách phổ biến nhất để sinh zombie trong Go và Python.
        </li>
      </ul>

      <h2>Signal</h2>
      <table>
        <thead>
          <tr>
            <th>Signal</th>
            <th>Số</th>
            <th>Mặc định</th>
            <th>Dùng khi</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>SIGTERM</td>
            <td>15</td>
            <td>kết thúc</td>
            <td>Xin dừng lịch sự: kill, docker stop, k8s, systemd. Bắt được.</td>
          </tr>
          <tr>
            <td>SIGKILL</td>
            <td>9</td>
            <td>kết thúc</td>
            <td>Giết ngay. Không bắt, không chặn, không bỏ qua được.</td>
          </tr>
          <tr>
            <td>SIGINT</td>
            <td>2</td>
            <td>kết thúc</td>
            <td>Ctrl+C, gửi cho cả foreground process group.</td>
          </tr>
          <tr>
            <td>SIGHUP</td>
            <td>1</td>
            <td>kết thúc</td>
            <td>Terminal đóng; daemon thường dùng để nạp lại cấu hình (nginx -s reload).</td>
          </tr>
          <tr>
            <td>SIGCHLD</td>
            <td>17</td>
            <td>bỏ qua</td>
            <td>Con dừng hoặc chết.</td>
          </tr>
          <tr>
            <td>SIGPIPE</td>
            <td>13</td>
            <td>kết thúc</td>
            <td>Ghi vào pipe/socket bên kia đã đóng. Server mạng thường bỏ qua và xử lý EPIPE.</td>
          </tr>
          <tr>
            <td>SIGSTOP / SIGCONT</td>
            <td>19 / 18</td>
            <td>dừng / chạy tiếp</td>
            <td>Tạm dừng tiến trình (Ctrl+Z gửi SIGTSTP, bắt được). SIGSTOP không bắt được.</td>
          </tr>
          <tr>
            <td>SIGUSR1 / SIGUSR2</td>
            <td>10 / 12</td>
            <td>kết thúc</td>
            <td>Tự định nghĩa: Node dùng SIGUSR1 để bật inspector, nhiều app dùng để xoay log hoặc dump heap.</td>
          </tr>
        </tbody>
      </table>
      <p>
        Cách giao: <code>kill()</code> chỉ bật bit pending. Kernel kiểm tra pending mỗi khi tiến trình sắp quay về user mode (sau syscall, sau ngắt)
        và khi đánh thức tiến trình đang ngủ ở trạng thái S. Nếu có handler, kernel dựng khung trên user stack và nhảy vào handler. Signal thường
        không xếp hàng: 5 lần SIGCHLD liên tiếp có thể thành 1.
      </p>
      <p>
        Quy tắc viết handler: chỉ làm việc tối thiểu (bật cờ <code>volatile sig_atomic_t</code>, ghi 1 byte vào self-pipe, hoặc dùng{' '}
        <code>signalfd</code> để biến signal thành sự kiện đọc được qua epoll). Dùng <code>sigaction</code> thay <code>signal</code> để hành vi
        rõ ràng. Trong Node, <code>process.on('SIGTERM')</code> đã làm sẵn việc này: handler JS chạy trên event loop, không chen ngang code đang
        chạy.
      </p>

      <h2>PID 1 trong container</h2>
      <table>
        <thead>
          <tr>
            <th>Cách viết</th>
            <th>PID 1 là</th>
            <th>docker stop</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>CMD node server.js</code> (shell form)
            </td>
            <td>
              <code>/bin/sh -c</code> (tuỳ shell có thể tự exec lệnh cuối, đừng trông cậy)
            </td>
            <td>Có thể mất 10 s rồi SIGKILL</td>
          </tr>
          <tr>
            <td>
              <code>CMD ["/app/start.sh"]</code>, script không exec
            </td>
            <td>sh, node là con</td>
            <td>10 s rồi SIGKILL, mã 137</td>
          </tr>
          <tr>
            <td>
              <code>CMD ["node", "server.js"]</code> (exec form)
            </td>
            <td>node</td>
            <td>Chỉ dừng nhanh nếu app có handler SIGTERM; node không reap mồ côi</td>
          </tr>
          <tr>
            <td>
              tini/dumb-init + exec form + handler
            </td>
            <td>tini, node là con</td>
            <td>Dừng sạch, mã 0, zombie được reap</td>
          </tr>
        </tbody>
      </table>
      <p>
        Kubernetes: thêm <code>shareProcessNamespace: true</code> thì PID 1 là tiến trình <code>pause</code> của pod (có reap). Grace period đặt
        bằng <code>terminationGracePeriodSeconds</code>, và hook <code>preStop</code> chạy <b>trước</b> SIGTERM. Xem{' '}
        <a href="#/lesson/docker-container">Docker container</a> và <a href="#/lesson/graceful-shutdown">Graceful shutdown</a>.
      </p>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Shutdown là một tính năng, cần test.</b> Đo thời gian từ SIGTERM tới exit trong CI. App phải: ngừng nhận việc mới, báo readiness
          fail, chờ việc dở có timeout, đóng tài nguyên, exit. Tổng thời gian phải nhỏ hơn grace period.
        </li>
        <li>
          <b>Worker queue và SIGTERM:</b> consumer Kafka/RabbitMQ nên commit offset hoặc nack message đang xử lý trước khi thoát. Bị SIGKILL thì
          message sẽ được giao lại: xử lý phải idempotent.
        </li>
        <li>
          <b>Giới hạn số tiến trình:</b> đặt <code>pids.max</code> cho container để một fork bomb hoặc zombie leak không kéo sập cả node.
        </li>
        <li>
          <b>Fork trong runtime đa luồng</b> (Java, Go, Node worker) gần như luôn sai, trừ khi exec ngay. Python <code>multiprocessing</code> trên
          Linux mặc định fork (Python 3.14 đổi sang forkserver) nên từng gây deadlock khi thread khác đang giữ lock của logging.
        </li>
        <li>
          <b>Mã 137 có hai nghĩa</b>: OOM hoặc bị kill sau grace period. Phân biệt bằng <code>kubectl describe pod</code> (Reason: OOMKilled) hoặc{' '}
          <code>dmesg</code>.
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Dùng shell form hoặc script không có exec trong Dockerfile: mọi lần deploy chậm 10–30 s và cắt request.</li>
        <li>App không có handler SIGTERM, hoặc có nhưng shutdown không timeout nên vẫn bị SIGKILL.</li>
        <li>Handler signal trong C gọi printf/malloc/logging: deadlock ngẫu nhiên.</li>
        <li>
          <code>kill -9</code> làm phản xạ đầu tiên: mất log, để lại lock file, file tạm, socket ở trạng thái lạ. Luôn thử SIGTERM trước.
        </li>
        <li>Quên wait tiến trình con trong Python/Go: zombie tích luỹ tới khi hết PID.</li>
        <li>Fork worker mà không đóng socket lắng nghe: worker mồ côi giữ cổng, app mới báo EADDRINUSE.</li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>
          <b>Shell chạy một lệnh như thế nào?</b> fork tạo bản sao (COW), con exec chương trình mới, cha waitpid lấy mã thoát.
        </li>
        <li>
          <b>fork một tiến trình 4 GB có tốn 4 GB không?</b> Không, chỉ chép bảng trang; trang chỉ bị chép khi một bên ghi.
        </li>
        <li>
          <b>Zombie là gì, giết bằng kill -9 được không?</b> Không; phải để cha wait hoặc cha chết để PID 1 reap.
        </li>
        <li>
          <b>SIGTERM khác SIGKILL?</b> SIGTERM bắt được để dọn dẹp; SIGKILL kernel thực thi ngay, không code nào của app chạy.
        </li>
        <li>
          <b>Container mất 10 giây mới dừng và exit 137, vì sao?</b> PID 1 không xử lý hoặc không chuyển tiếp SIGTERM; sửa bằng tini + exec form +
          handler.
        </li>
        <li>
          <b>Tiến trình và thread khác nhau thế nào?</b> Cùng là task tạo bằng clone; thread chia sẻ bộ nhớ, fd và signal handler, tiến trình
          có bản riêng (COW).
        </li>
      </ol>

      <h2>Tự quan sát trên Linux</h2>
      <Code>{`# Cây tiến trình và trạng thái
pstree -p                         # cây với PID
ps -eo pid,ppid,pgid,stat,cmd     # STAT: R chạy, S ngủ, D chờ I/O, Z zombie
ps -eo stat,ppid,pid,cmd | awk '$1 ~ /^Z/'   # liệt kê zombie và cha của chúng

# Xem bash fork/exec/wait thế nào
strace -f -e trace=clone,clone3,execve,wait4,exit_group bash -c 'ls > /dev/null'

# Thông tin của một tiến trình
cat /proc/<pid>/status | grep -E 'State|PPid|Threads|SigCgt|SigIgn'
                                  # SigCgt: mask các signal có handler
ls -l /proc/<pid>/fd              # fd đang giữ (socket, file)
cat /proc/sys/kernel/pid_max

# Signal
kill -l                           # danh sách signal
kill -TERM <pid>; kill -9 <pid>
kill -TERM -- -<pgid>             # cả process group
timeout -s TERM -k 5 30 ./job.sh  # TERM sau 30 s, KILL thêm 5 s nữa

# Ai giữ cổng?
ss -ltnp 'sport = :8080'
lsof -i :8080

# Container
docker inspect -f '{{.Config.Entrypoint}} {{.Config.Cmd}}' <ctr>
docker exec <ctr> ps -o pid,ppid,stat,args     # PID 1 là gì?
docker run --init ...                          # tini có sẵn
time docker stop <ctr>                         # 10 s = PID 1 bỏ qua SIGTERM
kubectl describe pod <pod> | grep -A3 'Last State'   # Reason, Exit Code`}</Code>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'fork-exec-signals',
  section: 'os',
  order: 208,
  level: 'Junior',
  title: 'Tiến trình Linux: fork, exec, signal & zombie',
  short: 'fork, exec & signal',
  summary:
    'Shell chạy một lệnh thế nào: fork, exec, wait. Signal SIGTERM/SIGKILL, tiến trình zombie và PID 1 trong container.',
  code: [
    { name: 'shell', lang: 'go', source: '', variants: SHELL, caption: 'Chạy một lệnh con: fork → exec → wait' },
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Server tạo con cho mỗi job, bắt SIGTERM' },
    { name: 'Dockerfile', lang: 'shell', source: DOCKERFILE, caption: 'PID 1 trong container: bản lỗi và bản sửa' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'normal', label: 'Shell chạy ls: fork → exec → wait' },
        { value: 'zombie', label: 'Zombie: cha quên wait' },
        { value: 'orphan', label: 'Mồ côi: cha chết trước con' },
        { value: 'signals', label: 'SIGTERM vs SIGKILL' },
        { value: 'container', label: 'PID 1 trong container' },
      ],
    },
  ],
  defaults: { scenario: 'normal' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Tiến trình cha / app' },
    { tone: 'ok', label: 'Tiến trình con / đang chạy' },
    { tone: 'kernel', label: 'Kernel, signal, ngủ (S)' },
    { tone: 'danger', label: 'Zombie / SIGKILL' },
    { tone: 'dns', label: 'Trang dùng chung (COW)' },
  ],
};

export default lesson;
