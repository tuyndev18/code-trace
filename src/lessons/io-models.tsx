import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import type { LogEntry } from '../engine/types';
import { Box, Html, Label, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type CId = 'A' | 'B' | 'C';
type Model = 'block1' | 'threads' | 'nonblock' | 'poll';
type Cpu = 'work' | 'spin' | 'idle';

interface Sock {
  fd: number;
  who: CId;
  data: boolean;
  served: boolean;
  waiter: string;
  scan: boolean;
}

interface Th {
  id: string;
  text: string;
  tone: Tone;
}

interface S {
  t: number;
  threads: Th[];
  socks: Sock[];
  cpu: (Cpu | null)[];
  sys: number;
  eagain: number;
  checks: number;
  lat: Record<CId, number | null>;
  sent: CId[];
  op: string;
  compare: boolean;
  active: string[];
}

const ARR: Record<CId, number> = { A: 6, B: 1, C: 3 };
const FD: Record<CId, number> = { A: 4, B: 5, C: 6 };
const T_END = 9;
const CLIENT_TONE: Record<CId, Tone> = { A: 'app', B: 'dns', C: 'hw' };

const MODEL_NAME: Record<Model, string> = {
  block1: 'Blocking, 1 thread',
  threads: 'Blocking + thread/kết nối',
  nonblock: 'Non-blocking, vòng lặp bận',
  poll: 'select / poll',
};

const BLOCKING: CodeFile['variants'] = {
  go: {
    file: 'blocking.go',
    source: `// Go: conn.Read() trông như blocking nhưng chỉ goroutine ngủ;
// bên dưới fd là non-blocking + netpoller (epoll). Ý tưởng vẫn y hệt.

// (1) Blocking, 1 goroutine: phục vụ lần lượt từng kết nối
buf := make([]byte, 4096)
for _, c := range conns { // A, B, C đã Accept() xong «seq»
	n, _ := c.Read(buf) // chờ tới khi c có dữ liệu «seq,read»
	c.Write(handle(buf[:n])) «seq,reply»
} «seq»

// (2) Mỗi kết nối một goroutine
func worker(c net.Conn) {
	buf := make([]byte, 4096)
	n, _ := c.Read(buf) // chỉ goroutine này chờ «wread»
	c.Write(handle(buf[:n])) «wreply»
} // goroutine kết thúc «wdone»

for _, c := range conns {
	go worker(c) // goroutine vài KB, không phải 1 OS thread (clone) mỗi kết nối «spawn»
} «spawn»
`,
  },
  node: {
    file: 'blocking.ts',
    source: `// Node không có read() chặn thread: libuv luôn bật O_NONBLOCK.
// Nhưng "chờ nhầm kết nối" vẫn viết được bằng await tuần tự.

// (1) Lần lượt từng kết nối: xong kết nối này mới tới kết nối sau
for (const sock of socks) { // A, B, C đã accept xong «seq»
  const [buf] = await once(sock, "data"); // chỉ chờ đúng sock này «seq,read»
  sock.write(handle(buf)); «seq,reply»
} «seq»

// (2) Mỗi kết nối một tiến trình con (socket không gửi sang worker_threads được)
// worker.ts
process.on("message", async (_msg, sock: Socket) => {
  const [buf] = await once(sock, "data"); // chỉ tiến trình này chờ «wread»
  sock.end(handle(buf)); «wreply»
  process.exit(0); // tiến trình kết thúc «wdone»
});
// server.ts
for (const sock of socks)
  fork("./worker.js").send("conn", sock); // fork(): clone + execve, fd chuyển qua IPC «spawn»
`,
  },
  java: {
    file: 'Blocking.java',
    source: `// (1) Blocking, 1 thread: phục vụ lần lượt từng kết nối
byte[] buf = new byte[4096];
for (Socket s : socks) { // A, B, C đã accept() xong «seq»
  int n = s.getInputStream().read(buf); // ngủ tới khi s có dữ liệu «seq,read»
  s.getOutputStream().write(handle(buf, n)); «seq,reply»
} «seq»

// (2) Blocking + mỗi kết nối một thread
void worker(Socket s) {
  try (s) {
    byte[] buf = new byte[4096];
    int n = s.getInputStream().read(buf); // chỉ thread này ngủ «wread»
    s.getOutputStream().write(handle(buf, n)); «wreply»
  } catch (IOException e) { /* bỏ qua */ }
} // thread kết thúc «wdone»

for (Socket s : socks)
  new Thread(() -> worker(s)).start(); // platform thread: pthread_create → clone() «spawn»
// Java 21: Thread.ofVirtual() rẻ như goroutine (bên dưới cũng là epoll)
`,
  },
  csharp: {
    file: 'Blocking.cs',
    source: `// (1) Blocking, 1 thread: phục vụ lần lượt từng kết nối
var buf = new byte[4096];
foreach (var s in socks) { // A, B, C đã Accept() xong «seq»
    int n = s.Receive(buf); // ngủ tới khi s có dữ liệu «seq,read»
    s.Send(Handle(buf, n)); «seq,reply»
} «seq»

// (2) Blocking + mỗi kết nối một thread
void Worker(Socket s) {
    var buf = new byte[4096];
    int n = s.Receive(buf); // chỉ thread này ngủ «wread»
    s.Send(Handle(buf, n)); «wreply»
} // thread kết thúc «wdone»

foreach (var s in socks)
    new Thread(() => Worker(s)).Start(); // pthread_create → clone() «spawn»
`,
  },
  rust: {
    file: 'blocking.rs',
    source: `// (1) Blocking, 1 thread: phục vụ lần lượt từng kết nối
let mut buf = [0u8; 4096];
for s in streams.iter_mut() { // A, B, C đã accept() xong «seq»
    let n = s.read(&mut buf)?; // ngủ tới khi s có dữ liệu «seq,read»
    s.write_all(&handle(&buf[..n]))?; «seq,reply»
} «seq»

// (2) Blocking + mỗi kết nối một thread
fn worker(mut s: TcpStream) -> io::Result<()> {
    let mut buf = [0u8; 4096];
    let n = s.read(&mut buf)?; // chỉ thread này ngủ «wread»
    s.write_all(&handle(&buf[..n])) «wreply»
} // thread kết thúc «wdone»

for s in streams {
    thread::spawn(move || worker(s)); // pthread_create → clone() «spawn»
} «spawn»
`,
  },
};

const NONBLOCK: CodeFile['variants'] = {
  go: {
    file: 'nonblock.go',
    source: `// (3) Non-blocking + vòng lặp bận: tự gọi syscall, bỏ qua netpoller của Go
files := make([]*os.File, len(conns))
for i, c := range conns {
	files[i], _ = c.(*net.TCPConn).File() // dup() ra fd riêng
	syscall.SetNonblock(int(files[i].Fd()), true) // fcntl(F_SETFL, O_NONBLOCK) «setnb»
}
buf := make([]byte, 4096)
for { // không bao giờ ngủ «loop»
	for _, f := range files { «scan»
		n, err := syscall.Read(int(f.Fd()), buf) «read»
		if err == syscall.EAGAIN { // chưa có gì «eagain»
			continue «eagain»
		}
		syscall.Write(int(f.Fd()), handle(buf[:n])) «reply»
	}
}
`,
  },
  node: {
    file: 'nonblock.ts',
    source: `// (3) Non-blocking + vòng lặp bận
// libuv đã bật O_NONBLOCK cho mọi socket; ta tự hỏi thay vì chờ sự kiện
import { setImmediate } from "node:timers/promises";
for (const s of socks) s.pause(); // tắt 'data', tự gọi read() «setnb»
for (;;) { // không bao giờ ngủ «loop»
  for (const s of socks) { «scan»
    const buf = s.read(); «read»
    if (buf === null) continue; // chưa có gì ≈ EAGAIN «eagain»
    s.write(handle(buf)); «reply»
  }
  await setImmediate(); // nhường event loop 1 nhịp rồi hỏi lại ngay: vẫn đốt CPU «loop»
}
`,
  },
  java: {
    file: 'NonBlock.java',
    source: `// (3) Non-blocking + vòng lặp bận
for (SocketChannel ch : chans)
  ch.configureBlocking(false); // fcntl(F_SETFL, O_NONBLOCK) «setnb»
ByteBuffer buf = ByteBuffer.allocate(4096);
for (;;) { // không bao giờ ngủ «loop»
  for (SocketChannel ch : chans) { «scan»
    int n = ch.read(buf.clear()); «read»
    if (n == 0) continue; // kernel trả EAGAIN, Java báo 0 byte «eagain»
    ch.write(handle(buf.flip())); «reply»
  }
}
`,
  },
  csharp: {
    file: 'NonBlock.cs',
    source: `// (3) Non-blocking + vòng lặp bận
foreach (var s in socks)
    s.Blocking = false; // fcntl(F_SETFL, O_NONBLOCK) «setnb»
var buf = new byte[4096];
while (true) { // không bao giờ ngủ «loop»
    foreach (var s in socks) { «scan»
        int n = s.Receive(buf, 0, buf.Length, SocketFlags.None, out SocketError err); «read»
        if (err == SocketError.WouldBlock) continue; // EAGAIN: chưa có gì «eagain»
        s.Send(Handle(buf, n)); «reply»
    }
}
`,
  },
  rust: {
    file: 'nonblock.rs',
    source: `// (3) Non-blocking + vòng lặp bận
for s in &streams {
    s.set_nonblocking(true)?; // fcntl(F_SETFL, O_NONBLOCK) «setnb»
}
let mut buf = [0u8; 4096];
loop { // không bao giờ ngủ «loop»
    for s in streams.iter_mut() { «scan»
        let n = match s.read(&mut buf) { «read»
            Err(e) if e.kind() == ErrorKind::WouldBlock => continue, // EAGAIN «eagain»
            r => r?,
        };
        s.write_all(&handle(&buf[..n]))?; «reply»
    }
}
`,
  },
};

const POLL: CodeFile['variants'] = {
  go: {
    file: 'poll.go',
    source: `// (4) Go thường không viết thế này: mỗi kết nối 1 goroutine, netpoller (epoll)
// canh hộ. Muốn thấy poll() thật thì gọi qua golang.org/x/sys/unix:
pfd := make([]unix.PollFd, len(fds)) «register»
for i, fd := range fds { «register»
	pfd[i] = unix.PollFd{Fd: int32(fd), Events: unix.POLLIN} «register»
} «register»
buf := make([]byte, 4096)
for {
	unix.Poll(pfd, -1) // ngủ tới khi có fd sẵn sàng; kernel quét cả n fd: O(n) «wait»
	for _, p := range pfd { // app cũng quét cả n: O(n) «scan»
		if p.Revents&unix.POLLIN == 0 { «scan»
			continue «scan»
		}
		n, _ := unix.Read(int(p.Fd), buf) // chắc chắn không chặn «read»
		unix.Write(int(p.Fd), handle(buf[:n])) «reply»
	}
}
`,
  },
  node: {
    file: 'poll.ts',
    source: `// (4) Node không gọi poll() trực tiếp: đăng ký callback, libuv canh hộ.
// libuv dùng epoll trên Linux (không phải poll), nhưng cùng ý tưởng:
// 1 thread, kernel báo fd nào sẵn sàng thì mới đọc.
for (const s of socks) { «register»
  s.on("data", (buf) => { // libuv thấy fd này đọc được → read() → gọi callback «scan,read»
    s.write(handle(buf)); «reply»
  }); «register»
} «register»
// Hết code đồng bộ: event loop ngủ trong epoll_wait() tới khi có fd sẵn sàng «wait»
`,
  },
  java: {
    file: 'PollLoop.java',
    source: `// (4) Java NIO Selector: trên Linux là epoll (JDK rất cũ: poll)
Selector sel = Selector.open();
for (SocketChannel ch : chans) { «register»
  ch.configureBlocking(false); «register»
  ch.register(sel, SelectionKey.OP_READ); // ≈ { fd, POLLIN } «register»
} «register»
ByteBuffer buf = ByteBuffer.allocate(4096);
for (;;) {
  sel.select(); // ngủ tới khi có kênh sẵn sàng «wait»
  var it = sel.selectedKeys().iterator(); // chỉ chứa kênh sẵn sàng (nhờ epoll) «scan»
  while (it.hasNext()) { «scan»
    var ch = (SocketChannel) it.next().channel(); «scan»
    it.remove(); «scan»
    ch.read(buf.clear()); // chắc chắn không chặn «read»
    ch.write(handle(buf.flip())); «reply»
  }
}
`,
  },
  csharp: {
    file: 'PollLoop.cs',
    source: `// (4) Socket.Select: .NET trên Linux gọi đúng poll() bên dưới
var ready = new List<Socket>();
var buf = new byte[4096];
while (true) {
    ready.Clear(); «register»
    ready.AddRange(socks); // dựng lại danh sách mỗi lần, như mảng pollfd «register»
    Socket.Select(ready, null, null, -1); // ngủ tới khi có socket đọc được «wait»
    foreach (var s in ready) { // Select đã lọc (bên trong vẫn quét O(n)) «scan»
        int n = s.Receive(buf); // chắc chắn không chặn «read»
        s.Send(Handle(buf, n)); «reply»
    }
}
`,
  },
  rust: {
    file: 'poll.rs',
    source: `// (4) mio::Poll: một thread canh nhiều socket (Linux: epoll, không phải poll)
let mut poll = Poll::new()?;
let mut events = Events::with_capacity(16);
for (i, s) in streams.iter_mut().enumerate() { «register»
    poll.registry().register(s, Token(i), Interest::READABLE)?; // ≈ { fd, POLLIN } «register»
} «register»
let mut buf = [0u8; 4096];
loop {
    poll.poll(&mut events, None)?; // ngủ tới khi có socket sẵn sàng «wait»
    for ev in events.iter() { // chỉ các socket sẵn sàng «scan»
        let s = &mut streams[ev.token().0]; «scan»
        let n = s.read(&mut buf)?; // chắc chắn không chặn «read»
        s.write_all(&handle(&buf[..n]))?; «reply»
    }
}
`,
  },
};

/** Số liệu cuối cùng của từng mô hình (khớp với mô phỏng). */
const COMPARE: { m: Model; th: string; sys: string; spin: string; wait: string }[] = [
  { m: 'block1', th: '1', sys: '6', spin: '0', wait: '6 tick' },
  { m: 'threads', th: '4', sys: '9', spin: '0', wait: '0' },
  { m: 'nonblock', th: '1', sys: '36', spin: '6 tick', wait: '0' },
  { m: 'poll', th: '1', sys: '10', spin: '0', wait: '0' },
];

function build(inputs: Record<string, unknown>) {
  const raw = String(inputs.model ?? 'poll');
  const model: Model = raw === 'block1' || raw === 'threads' || raw === 'nonblock' ? raw : 'poll';

  const r = recorder<S>({
    t: -1,
    threads: [],
    socks: (['A', 'B', 'C'] as CId[]).map((who) => ({ fd: FD[who], who, data: false, served: false, waiter: '', scan: false })),
    cpu: Array(T_END).fill(null),
    sys: 0,
    eagain: 0,
    checks: 0,
    lat: { A: null, B: null, C: null },
    sent: [],
    op: '',
    compare: false,
    active: [],
  });
  const s = r.state;
  const sock = (fd: number) => s.socks.find((k) => k.fd === fd)!;
  const whoAt = (t: number) => (['A', 'B', 'C'] as CId[]).filter((w) => ARR[w] === t);
  const arrive = (t: number) => {
    for (const w of whoAt(t)) {
      sock(FD[w]).data = true;
      s.sent.push(w);
    }
  };
  const serve = (w: CId, t: number) => {
    const k = sock(FD[w]);
    k.data = false;
    k.served = true;
    s.lat[w] = t - ARR[w];
  };
  const setTh = (id: string, text: string, tone: Tone) => {
    const th = s.threads.find((x) => x.id === id);
    if (th) {
      th.text = text;
      th.tone = tone;
    } else s.threads.push({ id, text, tone });
  };
  const clearScan = () => s.socks.forEach((k) => (k.scan = false));

  /* ---------- Phần chung ---------- */
  r.step({
    title: 'Một server, ba kết nối đang mở',
    note: (
      <>
        <p>
          Server đã <code>accept()</code> ba kết nối: <b>fd 4</b> (client A), <b>fd 5</b> (B), <b>fd 6</b> (C). Mỗi socket có recv buffer
          trong kernel. Câu hỏi của bài: <i>một tiến trình phục vụ nhiều kết nối cùng lúc bằng cách nào?</i>
        </p>
        <p>
          Khó ở chỗ ta không biết client nào sẽ gửi trước. Nếu đứng chờ nhầm kết nối, những kết nối khác phải đợi. Nếu liên tục hỏi thăm
          tất cả, CPU bị đốt vô ích.
        </p>
      </>
    ),
    log: log.os('3 kết nối ESTABLISHED: fd 4 (A), fd 5 (B), fd 6 (C)'),
  });
  r.step({
    title: 'Kịch bản: B gửi lúc t=1, C lúc t=3, A lúc t=6',
    note: (
      <>
        <p>
          Thời gian chia thành các <b>tick</b>. Client B gửi request ở t=1, C ở t=3, còn A (mạng chậm, ví dụ điện thoại 3G) tới t=6 mới
          gửi. Xử lý một request mất trọn 1 tick CPU.
        </p>
        <p>
          Ta đo: số <b>system call</b>, số tick CPU <b>quay vòng vô ích</b>, số <b>thread</b>, và mỗi client phải <b>chờ</b> bao lâu từ lúc
          gửi tới lúc được xử lý. Thanh CPU dưới cùng tô màu từng tick.
        </p>
      </>
    ),
    log: log.app(`mô hình: ${MODEL_NAME[model]}`),
  });

  type StepFn = (s: S) => void;
  const tick = (t: number, title: string, note: ReactNode, code: string | undefined, logs: LogEntry[], mut: StepFn) => {
    r.step({ title: `t = ${t}: ${title}`, note, code, log: logs }, (st) => {
      st.t = t;
      mut(st);
    });
  };


  /* ---------- Mô hình 1: blocking, 1 thread ---------- */
  if (model === 'block1') {
    r.step(
      {
        title: 'Mô hình 1: blocking, 1 thread, lần lượt từng fd',
        note: (
          <p>
            Cách viết tự nhiên nhất: một vòng <code>for</code>, gọi <code>read()</code> trên từng fd theo thứ tự 4 → 5 → 6. Socket mặc định
            là <b>blocking</b>: nếu chưa có dữ liệu, <code>read()</code> không trả về mà cho thread ngủ.
          </p>
        ),
        code: 'blocking:@seq',
        log: log.app('for i in [4,5,6]: read(fds[i])'),
      },
      () => {
        setTh('loop', 'thread · sẵn sàng', 'ok');
        s.active = ['user'];
      },
    );
    tick(
      0,
      'read(4): vào kernel',
      <p>
        Thread gọi <code>read(4, buf, …)</code>. CPU chuyển sang kernel mode. Kernel nhìn recv buffer của fd 4: <b>rỗng</b>, A chưa gửi
        gì.
      </p>,
      'blocking:@read',
      [log.os('read(4, …) → recv buffer rỗng')],
      (st) => {
        st.sys += 1;
        st.op = 'read(4) …';
        st.active = ['user', 'fd4'];
      },
    );
    tick(
      0,
      'recv buffer rỗng → thread ngủ',
      <>
        <p>
          Kernel ghi thread vào <b>hàng chờ</b> (wait queue) của socket fd 4, đổi trạng thái thành BLOCKED và cho thread khác lên CPU. Thread
          ngủ không tốn CPU; nó chỉ được đánh thức khi fd 4 có dữ liệu.
        </p>
        <p>Vấn đề: nó chỉ chờ <b>fd 4</b>. Nó không thể đồng thời chờ fd 5 hay fd 6.</p>
      </>,
      'blocking:@read',
      [log.os('thread BLOCKED trên fd 4')],
      (st) => {
        sock(4).waiter = 'thread ngủ ở đây';
        setTh('loop', 'thread · read(4) ngủ', 'danger');
        st.cpu[0] = 'idle';
        st.op = 'ngủ trong read(4)';
        st.active = ['fd4'];
      },
    );
    tick(
      1,
      'B gửi, nhưng không ai đọc fd 5',
      <>
        <p>
          Request của B tới, kernel chép vào recv buffer của <b>fd 5</b>. Nhưng thread đang ngủ trên fd 4; kernel chỉ đánh thức nó khi{' '}
          <i>fd 4</i> có dữ liệu. B phải đứng chờ dù server rảnh rỗi.
        </p>
        <p>
          Hiện tượng này gọi là <b>head-of-line blocking</b>: một kết nối chậm chặn mọi kết nối phía sau.
        </p>
      </>,
      'blocking:@read',
      [log.net('B → fd 5: request tới (không ai đọc)')],
      (st) => {
        arrive(1);
        st.cpu[1] = 'idle';
        st.active = ['fd5', 'B'];
      },
    );
    tick(2, 'CPU rảnh, B vẫn chờ', <p>Không có gì xảy ra. CPU nhàn rỗi, B đã chờ thêm một tick.</p>, 'blocking:@read', [], (st) => {
      st.cpu[2] = 'idle';
      st.active = ['fd5'];
    });
    tick(
      3,
      'C gửi, cũng phải xếp hàng',
      <p>Request của C vào recv buffer fd 6. Giờ có hai request đã sẵn sàng mà server không phục vụ, vì nó đang chờ A.</p>,
      'blocking:@read',
      [log.net('C → fd 6: request tới (không ai đọc)')],
      (st) => {
        arrive(3);
        st.cpu[3] = 'idle';
        st.active = ['fd6', 'C'];
      },
    );
    r.step(
      {
        title: 't = 4–5: vẫn chờ A',
        note: <p>Hai tick nữa trôi qua. CPU gần như 0%, nhưng B và C cứ chờ. Server "rảnh" mà chậm.</p>,
        code: 'blocking:@read',
      },
      () => {
        s.t = 5;
        s.cpu[4] = 'idle';
        s.cpu[5] = 'idle';
        s.active = ['fd5', 'fd6'];
      },
    );
    tick(
      6,
      'A gửi: kernel đánh thức thread',
      <p>
        Dữ liệu của A tới fd 4. Kernel thấy có thread trong hàng chờ của fd 4, đánh thức nó (BLOCKED → READY → RUNNING).
      </p>,
      'blocking:@read',
      [log.net('A → fd 4: request tới'), log.os('wake thread (fd 4)')],
      (st) => {
        arrive(6);
        sock(4).waiter = '';
        setTh('loop', 'thread · chạy', 'ok');
        st.active = ['fd4', 'A', 'user'];
      },
    );
    tick(
      6,
      'read(4) trả về, xử lý A',
      <p>
        <code>read(4)</code> trả về request. Thread xử lý và <code>write(4, …)</code> trả lời. A không phải chờ chút nào (nó chính là kết nối đang được chờ).
      </p>,
      'blocking:@read,@reply',
      [log.os('read(4) = 78, write(4) = 120'), log.ok('A xong')],
      (st) => {
        st.sys += 1;
        serve('A', 6);
        st.cpu[6] = 'work';
        st.op = 'handle(A), write(4)';
        st.active = ['user', 'fd4'];
      },
    );
    tick(
      7,
      'read(5) trả về ngay: xử lý B (trễ 6 tick)',
      <p>
        Dữ liệu B đã nằm sẵn từ t=1, nên <code>read(5)</code> trả về ngay. B được xử lý ở t=7: trễ <b>6 tick</b> vì phải chờ A.
      </p>,
      'blocking:@read,@reply',
      [log.os('read(5) = 78, write(5) = 120'), log.warn('B xong, trễ 6 tick')],
      (st) => {
        st.sys += 2;
        serve('B', 7);
        st.cpu[7] = 'work';
        st.op = 'handle(B), write(5)';
        st.active = ['user', 'fd5'];
      },
    );
    tick(
      8,
      'read(6): xử lý C (trễ 5 tick)',
      <p>
        Tương tự, C được xử lý ở t=8, trễ <b>5 tick</b>. Tổng cộng chỉ 6 system call, không lãng phí CPU, nhưng độ trễ tệ.
      </p>,
      'blocking:@read,@reply',
      [log.os('read(6) = 78, write(6) = 120'), log.warn('C xong, trễ 5 tick')],
      (st) => {
        st.sys += 2;
        serve('C', 8);
        st.cpu[8] = 'work';
        st.op = 'xong vòng for';
        setTh('loop', 'thread · xong', 'ok');
        st.active = ['user', 'fd6'];
      },
    );
    r.step(
      {
        title: 'Với 10.000 kết nối thì sao?',
        note: (
          <p>
            Một client chậm (hoặc cố tình gửi chậm, như tấn công Slowloris) làm <b>toàn bộ</b> server đứng im. Mô hình này chỉ dùng được cho
            chương trình phục vụ một kết nối tại một thời điểm, như script hay tool dòng lệnh.
          </p>
        ),
        code: 'blocking:@seq',
        log: log.warn('1 kết nối chậm chặn tất cả'),
      },
      () => {
        s.active = [];
        s.op = '';
      },
    );
  }

  /* ---------- Mô hình 2: thread-per-connection ---------- */
  if (model === 'threads') {
    r.step(
      {
        title: 'Mô hình 2: mỗi kết nối một thread',
        note: (
          <>
            <p>
              Sửa lỗi của mô hình 1 bằng cách cho mỗi kết nối một thread riêng. Code tạo ba thread (<code>new Thread</code>,{' '}
              <code>thread::spawn</code>…; bên dưới mỗi lần là system call <code>clone</code>). Mỗi worker chỉ lo một fd và được phép chặn
              thoải mái.
            </p>
            <p className="muted">
              Go tạo goroutine thay cho thread: rẻ hơn nhiều, runtime ghép chúng lên vài OS thread và dùng epoll bên dưới. Node không chia
              socket cho thread được nên dùng tiến trình con.
            </p>
            <p className="muted">
              Đây là mô hình kinh điển của Apache MPM worker (prefork thì dùng tiến trình thay cho thread), Tomcat/Java Servlet cổ điển,
              Ruby/Python WSGI nhiều thread.
            </p>
          </>
        ),
        code: 'blocking:@spawn',
        log: log.os('clone() × 3 → T1, T2, T3'),
      },
      () => {
        s.sys += 3;
        setTh('main', 'main · đã tạo 3 thread', 'ok');
        setTh('T1', 'T1 · fd 4', 'ok');
        setTh('T2', 'T2 · fd 5', 'ok');
        setTh('T3', 'T3 · fd 6', 'ok');
        s.active = ['user'];
      },
    );
    tick(
      0,
      'Ba thread cùng read(), cùng ngủ',
      <p>
        T1, T2, T3 lần lượt gọi <code>read()</code> trên fd của mình. Cả ba recv buffer đều rỗng, nên kernel cho cả ba ngủ, mỗi thread trong
        hàng chờ của <b>socket riêng</b>. CPU rảnh.
      </p>,
      'blocking:@wread',
      [log.os('T1 read(4), T2 read(5), T3 read(6) → cả ba BLOCKED')],
      (st) => {
        st.sys += 3;
        sock(4).waiter = 'T1 ngủ ở đây';
        sock(5).waiter = 'T2 ngủ ở đây';
        sock(6).waiter = 'T3 ngủ ở đây';
        setTh('T1', 'T1 · read(4) ngủ', 'danger');
        setTh('T2', 'T2 · read(5) ngủ', 'danger');
        setTh('T3', 'T3 · read(6) ngủ', 'danger');
        st.cpu[0] = 'idle';
        st.op = 'mọi thread đang ngủ';
        st.active = ['fd4', 'fd5', 'fd6'];
      },
    );
    const wake = (w: CId, tid: string, t: number, notes: [string, string]) => {
      tick(
        t,
        `${w} gửi: kernel đánh thức đúng ${tid}`,
        <p>{notes[0]}</p>,
        'blocking:@wread',
        [log.net(`${w} → fd ${FD[w]}: request tới`), log.os(`wake ${tid}`)],
        (st) => {
          arrive(t);
          sock(FD[w]).waiter = '';
          setTh(tid, `${tid} · chạy`, 'ok');
          st.active = [`fd${FD[w]}`, w, 'user'];
          st.op = `${tid} được đánh thức`;
        },
      );
      tick(
        t,
        `${tid} xử lý ${w} ngay`,
        <p>{notes[1]}</p>,
        'blocking:@wread,@wreply',
        [log.os(`${tid}: read(${FD[w]}) = 78, write(${FD[w]}) = 120`), log.ok(`${w} xong, không phải chờ`)],
        (st) => {
          st.sys += 1;
          serve(w, t);
          st.cpu[t] = 'work';
          sock(FD[w]).waiter = '';
          setTh(tid, `${tid} · xong`, 'muted');
          st.op = `${tid}: handle(${w}), write(${FD[w]})`;
          st.active = ['user', `fd${FD[w]}`];
        },
      );
    };
    wake('B', 'T2', 1, [
      'Request của B vào recv buffer fd 5. Trong hàng chờ của fd 5 có T2, nên kernel đánh thức T2 và chỉ T2. T1, T3 vẫn ngủ yên.',
      'T2 đọc, xử lý, trả lời. B không phải chờ ai. Scheduler của OS lo việc chia CPU giữa các thread (bài Lập lịch CPU).',
    ]);
    tick(2, 'Yên lặng', <p>Hai thread còn lại ngủ. CPU rảnh, không lãng phí gì.</p>, 'blocking:@wread', [], (st) => {
      st.cpu[2] = 'idle';
      st.active = [];
      st.op = 'T1, T3 đang ngủ';
    });
    wake('C', 'T3', 3, [
      'C gửi, kernel đánh thức T3. Mỗi kết nối có "người trực" riêng nên không ai bị chặn bởi ai.',
      'T3 xử lý C ngay lập tức.',
    ]);
    r.step(
      {
        title: 't = 4–5: chỉ còn T1 chờ A',
        note: <p>T1 vẫn ngủ chờ A. Không sao: nó chỉ chặn chính nó.</p>,
        code: 'blocking:@wread',
      },
      () => {
        s.t = 5;
        s.cpu[4] = 'idle';
        s.cpu[5] = 'idle';
        s.active = ['fd4'];
        s.op = 'T1 đang ngủ';
      },
    );
    wake('A', 'T1', 6, ['A gửi, kernel đánh thức T1.', 'T1 xử lý A. Cả ba client đều được phục vụ ngay khi dữ liệu tới.']);
    r.step(
      {
        title: 't = 7–8: các worker kết thúc',
        note: <p>Độ trễ tuyệt vời, CPU không phí. Tổng 9 system call (gồm 3 lần clone). Vậy giá phải trả nằm ở đâu?</p>,
        code: 'blocking:@wdone',
      },
      () => {
        s.t = 8;
        s.cpu[7] = 'idle';
        s.cpu[8] = 'idle';
        s.active = [];
        s.op = '';
      },
    );
    r.step(
      {
        title: 'Với 10.000 kết nối: 10.000 thread',
        note: (
          <>
            <p>
              Mỗi thread cần một <b>stack</b> riêng (mặc định 8 MB bộ nhớ ảo trên Linux, ít nhất vài chục KB thật), một mục trong scheduler,
              và mỗi lần đổi thread là một <b>context switch</b> (lưu/nạp thanh ghi, làm nguội cache CPU). 10.000 kết nối nghĩa là 10.000
              thread, phần lớn chỉ ngủ chờ mạng. Đây là "C10K problem" nổi tiếng cuối những năm 1990.
            </p>
            <p>
              Thread pool giới hạn số thread, nhưng khi mọi thread đều bận chờ client chậm thì kết nối mới lại phải xếp hàng.
            </p>
          </>
        ),
        code: 'blocking:@spawn',
        log: log.warn('10k kết nối → 10k thread, ~10k stack'),
      },
      () => {
        s.active = ['user'];
      },
    );
  }

  /* ---------- Mô hình 3: non-blocking busy loop ---------- */
  if (model === 'nonblock') {
    r.step(
      {
        title: 'Mô hình 3: non-blocking, một thread hỏi liên tục',
        note: (
          <p>
            Bật cờ <code>O_NONBLOCK</code> cho cả ba socket. Từ giờ <code>read()</code> <b>không bao giờ ngủ</b>: có dữ liệu thì trả về, chưa
            có thì kernel trả <code>EAGAIN</code> ("thử lại sau"; Java báo 0 byte, C#/Rust báo <code>WouldBlock</code>, Node trả{' '}
            <code>null</code>). Một thread duy nhất đi vòng quanh hỏi từng fd.
          </p>
        ),
        code: 'nonblock:@setnb',
        log: log.os('fcntl(F_GETFL) + fcntl(F_SETFL, O_NONBLOCK) × 3 fd'),
      },
      () => {
        s.sys += 6;
        setTh('loop', 'thread · vòng lặp', 'ok');
        s.active = ['user'];
      },
    );
    for (let t = 0; t < T_END; t++) {
      const news = whoAt(t);
      const ready = news;
      if (t === 0) {
        tick(
          0,
          'read(4) → EAGAIN',
          <p>
            <code>read(4)</code> vào kernel, thấy recv buffer rỗng và trả về ngay <code>EAGAIN</code>. Một system call đi vào kernel và đi ra
            tay không. Code <code>continue</code> sang fd tiếp theo.
          </p>,
          'nonblock:@read,@eagain',
          [log.os('read(4) = -1 EAGAIN')],
          (st) => {
            st.sys += 1;
            st.eagain += 1;
            st.op = 'read(4) → EAGAIN';
            st.active = ['user', 'fd4'];
          },
        );
        tick(
          0,
          'read(5), read(6) cũng EAGAIN, quay lại từ đầu',
          <p>
            Cả ba đều chưa có gì: 3 system call vô ích. Vòng <code>for(;;)</code> lặp lại ngay, không nghỉ. Thread luôn ở trạng thái
            RUNNING, chiếm trọn một lõi CPU.
          </p>,
          'nonblock:@loop,@scan,@read,@eagain',
          [log.os('read(5) = -1 EAGAIN'), log.os('read(6) = -1 EAGAIN')],
          (st) => {
            st.sys += 2;
            st.eagain += 2;
            st.cpu[0] = 'spin';
            st.op = 'quay vòng…';
            setTh('loop', 'thread · quay vòng', 'danger');
            st.active = ['user', 'fd5', 'fd6'];
          },
        );
        continue;
      }
      if (ready.length === 0) {
        tick(
          t,
          'thêm 3 lần EAGAIN',
          t === 2 ? (
            <p>
              Không ai gửi gì, nhưng thread vẫn hỏi đủ ba fd. Thực tế một vòng chỉ mất cỡ micro giây, nên trong 1 tick thật nó hỏi{' '}
              <b>hàng trăm nghìn</b> lần. Ở đây ta chỉ đếm 1 vòng mỗi tick cho dễ theo dõi.
            </p>
          ) : t >= 7 ? (
            <p>Mọi client đã được phục vụ, nhưng vòng lặp không biết điều đó. Nó vẫn hỏi, vẫn đốt CPU, mãi mãi.</p>
          ) : (
            <p>Lại một vòng hỏi thăm vô ích. CPU 100%, công việc có ích: 0.</p>
          ),
          'nonblock:@scan,@read,@eagain',
          [log.os('read(4,5,6) = -1 EAGAIN × 3')],
          (st) => {
            st.sys += 3;
            st.eagain += 3;
            st.cpu[t] = 'spin';
            st.op = 'quay vòng…';
            setTh('loop', 'thread · quay vòng', 'danger');
            st.active = ['user', 'fd4', 'fd5', 'fd6'];
          },
        );
      } else {
        const w = ready[0];
        tick(
          t,
          `${w} gửi: vòng hỏi bắt được ngay`,
          <p>
            Request của {w} vào fd {FD[w]}. Ở vòng hỏi tiếp theo, <code>read({FD[w]})</code> trả về dữ liệu; thread xử lý và{' '}
            <code>write()</code> trả lời. Độ trễ gần 0, nhưng hai fd còn lại vẫn bị hỏi và trả EAGAIN.
          </p>,
          'nonblock:@read,@eagain,@reply',
          [log.net(`${w} → fd ${FD[w]}`), log.os(`read(${FD[w]}) = 78, write(${FD[w]}) = 120`), log.os('2 lần EAGAIN')],
          (st) => {
            arrive(t);
            st.sys += 4;
            st.eagain += 2;
            serve(w, t);
            st.cpu[t] = 'work';
            st.op = `handle(${w}) giữa vòng lặp`;
            setTh('loop', 'thread · xử lý', 'ok');
            st.active = ['user', `fd${FD[w]}`, w];
          },
        );
      }
    }
    r.step(
      {
        title: 'Với 10.000 kết nối: CPU 100% mà vẫn chậm',
        note: (
          <>
            <p>
              Độ trễ tốt, chỉ một thread, nhưng <b>{r.state.eagain}/{r.state.sys}</b> system call là vô ích và CPU không bao giờ nghỉ. Với
              10.000 kết nối, mỗi vòng là 10.000 lần <code>read()</code>; một request tới phải đợi vòng hỏi đi tới fd của nó, nên càng nhiều
              kết nối càng chậm.
            </p>
            <p>
              Non-blocking vẫn rất quan trọng, nhưng phải đi kèm cơ chế <b>hỏi kernel "fd nào sẵn sàng?"</b> thay vì đoán mò. Đó là
              select/poll/epoll.
            </p>
          </>
        ),
        code: 'nonblock:@loop,@scan,@read,@eagain,@reply',
        log: log.warn(`${r.state.eagain} EAGAIN, CPU quay vòng`),
      },
      () => {
        s.active = ['user'];
      },
    );
  }

  /* ---------- Mô hình 4: select/poll ---------- */
  if (model === 'poll') {
    r.step(
      {
        title: 'Mô hình 4: poll(), một thread nhờ kernel canh',
        note: (
          <>
            <p>
              Thay vì tự hỏi từng fd, ta đưa cho kernel <b>danh sách</b> fd cần canh (mảng <code>pollfd</code>) và nói: "cho tôi ngủ, khi nào
              có fd nào đọc được thì gọi dậy, và cho biết là fd nào". Một system call canh được nhiều fd.
            </p>
            <p className="muted">
              <code>select()</code> (1983) và <code>poll()</code> (1986) cùng ý tưởng; select chỉ nhận fd có số nhỏ hơn 1024 (FD_SETSIZE),
              poll bỏ giới hạn đó. .NET <code>Socket.Select</code> gọi đúng poll(); Java Selector, mio và libuv cùng ý tưởng nhưng dùng epoll.
            </p>
          </>
        ),
        code: 'poll:@register',
        log: log.app('pfd = [{4,POLLIN},{5,POLLIN},{6,POLLIN}]'),
      },
      () => {
        setTh('loop', 'thread · sẵn sàng', 'ok');
        s.active = ['user'];
      },
    );
    tick(
      0,
      'poll(): kernel quét cả 3 fd, không ai sẵn sàng → ngủ',
      <>
        <p>
          <code>poll(pfd, 3, -1)</code> chép cả mảng vào kernel. Kernel <b>kiểm tra từng fd</b>: 4 rỗng, 5 rỗng, 6 rỗng. Không có gì, nên
          kernel đăng ký thread vào hàng chờ của <b>cả 3</b> socket rồi cho nó ngủ.
        </p>
        <p>Thread ngủ thật sự: CPU không bị đốt như mô hình 3.</p>
      </>,
      'poll:@wait',
      [log.os('poll([4,5,6]) → quét 3 fd, 0 sẵn sàng → ngủ')],
      (st) => {
        st.sys += 1;
        st.checks += 3;
        st.socks.forEach((k) => {
          k.scan = true;
          k.waiter = 'poll() chờ';
        });
        setTh('loop', 'thread · poll() ngủ', 'danger');
        st.cpu[0] = 'idle';
        st.op = 'ngủ trong poll()';
        st.active = ['fd4', 'fd5', 'fd6'];
      },
    );
    const wake = (w: CId, t: number, first: boolean) => {
      tick(
        t,
        `${w} gửi: thread thức, kernel quét lại cả 3 fd`,
        first ? (
          <>
            <p>
              Request của B vào fd 5, kernel đánh thức thread. Nhưng poll() không nhớ "ai vừa gọi dậy mình"; nó <b>quét lại cả 3 fd</b>{' '}
              để điền <code>revents</code>: fd 4 không, fd 5 có, fd 6 không. <code>poll()</code> trả về 1.
            </p>
            <p>Đó là chi phí O(n): mỗi lần thức dậy phải kiểm tra mọi fd, kể cả khi chỉ một fd có việc.</p>
          </>
        ) : (
          <p>
            Request của {w} vào fd {FD[w]}. Thread thức, kernel lại quét đủ 3 fd để biết là fd {FD[w]}.
          </p>
        ),
        'poll:@wait',
        [log.net(`${w} → fd ${FD[w]}`), log.os(`poll() thức → quét 3 fd → ready = 1 (fd ${FD[w]})`)],
        (st) => {
          arrive(t);
          st.checks += 3;
          st.socks.forEach((k) => {
            k.scan = true;
            k.waiter = '';
          });
          setTh('loop', 'thread · poll() = 1', 'ok');
          st.op = `revents: fd ${FD[w]} POLLIN`;
          st.active = ['user', `fd${FD[w]}`, w];
        },
      );
      tick(
        t,
        `App duyệt mảng, xử lý ${w}, rồi poll() lại`,
        first ? (
          <>
            <p>
              Thread lại duyệt cả mảng <code>pfd</code> để tìm phần tử có <code>revents</code> (O(n) lần nữa, lần này ở user space), gặp fd
              5: <code>read(5)</code> chắc chắn không chặn, xử lý, <code>write(5)</code>. B không phải chờ.
            </p>
            <p>
              Hết vòng, gọi <code>poll()</code> lần nữa: lại chép mảng vào kernel, kernel lại quét 3 fd, lại ngủ.
            </p>
          </>
        ) : (
          <p>
            Duyệt mảng, gặp fd {FD[w]}, read/handle/write, rồi <code>poll()</code> lại (thêm 3 lần kiểm tra).
          </p>
        ),
        'poll:@scan,@read,@reply',
        [log.os(`read(${FD[w]}) = 78, write(${FD[w]}) = 120`), log.ok(`${w} xong`), log.os('poll() → quét 3 fd → ngủ')],
        (st) => {
          st.sys += 3;
          st.checks += 3;
          serve(w, t);
          st.cpu[t] = 'work';
          st.socks.forEach((k) => (k.waiter = 'poll() chờ'));
          setTh('loop', 'thread · poll() ngủ', 'danger');
          st.op = `handle(${w}) → poll() lại`;
          st.active = ['user', `fd${FD[w]}`];
        },
      );
    };
    wake('B', 1, true);
    tick(2, 'Ngủ yên', <p>Thread ngủ trong poll(). CPU rảnh.</p>, 'poll:@wait', [], (st) => {
      clearScan();
      st.cpu[2] = 'idle';
      st.op = 'ngủ trong poll()';
      st.active = [];
    });
    wake('C', 3, false);
    r.step(
      { title: 't = 4–5: ngủ chờ', note: <p>Không có việc, không tốn CPU, không tốn system call.</p>, code: 'poll:@wait' },
      () => {
        clearScan();
        s.t = 5;
        s.cpu[4] = 'idle';
        s.cpu[5] = 'idle';
        s.active = [];
      },
    );
    wake('A', 6, false);
    r.step(
      {
        title: 't = 7–8: ngủ chờ',
        note: (
          <p>
            Một thread, không quay vòng, không ai phải chờ. Tổng {r.state.sys} system call. Nhưng kernel đã kiểm tra fd{' '}
            <b>{r.state.checks}</b> lần để tìm ra đúng 3 sự kiện.
          </p>
        ),
        code: 'poll:@wait',
      },
      () => {
        clearScan();
        s.t = 8;
        s.cpu[7] = 'idle';
        s.cpu[8] = 'idle';
        s.active = [];
      },
    );
    r.step(
      {
        title: 'Với 10.000 kết nối: mỗi lần thức dậy quét 10.000 fd',
        note: (
          <>
            <p>
              Với 3 fd thì quét là rẻ. Với 10.000 kết nối mà mỗi lúc chỉ vài kết nối có dữ liệu, <b>mỗi</b> lần gọi <code>poll()</code>{' '}
              phải: chép 10.000 phần tử (80 KB) vào kernel, kernel kiểm tra 10.000 socket, đăng ký vào 10.000 hàng chờ, rồi app lại duyệt
              10.000 phần tử để tìm vài fd có việc. Chi phí tỉ lệ với <b>số kết nối</b>, không phải số sự kiện.
            </p>
            <p>
              Lời giải là để kernel <b>nhớ</b> danh sách fd giữa các lần gọi và tự gom sẵn những fd sẵn sàng: <b>epoll</b> (Linux), kqueue
              (BSD/macOS), IOCP (Windows). Xem bài <a href="#/lesson/event-loop">epoll & event loop</a>.
            </p>
          </>
        ),
        code: 'poll:@wait,@scan',
        log: log.warn('poll: O(số fd) mỗi lần gọi'),
      },
      () => {
        s.active = ['user'];
      },
    );
  }

  r.step(
    {
      title: 'So sánh bốn mô hình',
      note: (
        <>
          <p>
            Bảng bên phải là kết quả của cả bốn mô hình với cùng kịch bản. Không có mô hình "miễn phí": blocking 1 thread chậm,
            thread/kết nối tốn bộ nhớ và context switch, busy loop đốt CPU, poll tốn O(n) mỗi lần gọi.
          </p>
          <p>
            Thử đổi <b>Mô hình I/O</b> trong Inputs để xem từng mô hình chạy, rồi sang bài <a href="#/lesson/event-loop">epoll</a> để thấy
            cách Node.js, nginx, Redis giải bài toán này.
          </p>
        </>
      ),
      log: log.ok(`${MODEL_NAME[model]}: ${r.state.sys} syscall, ${r.state.eagain} EAGAIN`),
    },
    () => {
      s.compare = true;
      s.active = [];
      s.op = '';
      clearScan();
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const ROW_Y: Record<CId, number> = { A: 226, B: 294, C: 362 };
const CPU_LABEL: Record<Cpu, string> = { work: 'làm việc', spin: 'quay vòng', idle: 'ngủ' };
const CPU_TONE: Record<Cpu, Tone> = { work: 'ok', spin: 'danger', idle: 'muted' };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const a = s.active;
  const raw = String(inputs.model ?? 'poll');
  const model: Model = raw === 'block1' || raw === 'threads' || raw === 'nonblock' ? raw : 'poll';
  const nThreads = Math.max(1, s.threads.length);

  const waitText = (w: CId) => {
    const l = s.lat[w];
    if (l !== null) return l === 0 ? 'xử lý ngay' : `chờ ${l} tick`;
    if (s.sent.includes(w)) return `đang chờ ${Math.max(0, s.t - ARR[w])} tick`;
    return 'chưa gửi';
  };

  return (
    <Stage label="Các mô hình I/O">
      <Box x={20} y={16} w={600} h={150} title="User space" sub={`server · ${MODEL_NAME[model]}`} tone="app" active={a.includes('user')}>
        {s.threads.map((t, i) => {
          const multi = s.threads.length > 1;
          const x = multi ? (i === 0 ? 12 : 12 + (i - 1) * 190) : 12;
          const y = multi ? (i === 0 ? 50 : 80) : 50;
          return <Pill key={t.id} x={x} y={y} text={t.text} tone={t.tone} />;
        })}
        {s.op && (
          <text x={12} y={134} className="box-sub">
            đang làm: {s.op}
          </text>
        )}
      </Box>

      <Box x={190} y={180} w={430} h={262} title="Kernel" sub="3 socket đã accept · recv buffer" tone="kernel" />
      {(['A', 'B', 'C'] as CId[]).map((w) => {
        const k = s.socks.find((x) => x.who === w)!;
        const y = ROW_Y[w];
        const on = a.includes(`fd${k.fd}`);
        return (
          <g key={w}>
            <Box x={20} y={y} w={150} h={58} title={`Client ${w}`} sub={`gửi lúc t=${ARR[w]}`} tone={CLIENT_TONE[w]} active={a.includes(w)} />
            <Wire from={[170, y + 29]} to={[204, y + 29]} tone="net" active={a.includes(w)} arrow="end" />
            <Box x={204} y={y} w={402} h={58} title={`fd ${k.fd}`} tone={k.scan ? 'dns' : 'kernel'} active={on}>
              <Pill
                x={66}
                y={8}
                text={k.data ? 'recv: có request' : k.served ? 'recv: đã đọc' : 'recv: trống'}
                tone={k.data ? 'ok' : 'muted'}
                solid={k.data}
              />
              {k.waiter && <Pill x={232} y={8} text={k.waiter} tone="danger" />}
              {k.scan && (
                <text x={66} y={48} className="box-sub">
                  kernel đang kiểm tra fd này
                </text>
              )}
            </Box>
          </g>
        );
      })}

      <Html x={636} y={16} w={304} h={426}>
        {s.compare ? (
          <div className="minitable tone-app" style={{ padding: '8px 10px' }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>Cùng kịch bản, bốn mô hình</div>
            {COMPARE.map((c) => (
              <div
                key={c.m}
                style={{
                  margin: '6px 0',
                  padding: '4px 8px',
                  borderRadius: 6,
                  border: `1.5px solid ${c.m === model ? 'var(--c-app)' : 'var(--line-2)'}`,
                  background: c.m === model ? 'color-mix(in srgb, var(--c-app) 18%, transparent)' : 'transparent',
                }}
              >
                <div style={{ fontWeight: 600 }}>{MODEL_NAME[c.m]}</div>
                <div style={{ fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: 1.6 }}>
                  thread {c.th} · syscall {c.sys}
                  <br />
                  quay vòng {c.spin} · chờ max {c.wait}
                </div>
              </div>
            ))}
            <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.4, marginTop: 6 }}>
              poll còn bắt kernel kiểm tra fd 21 lần để tìm 3 sự kiện; với 10k kết nối là hàng chục nghìn lần mỗi lần gọi.
            </div>
          </div>
        ) : (
          <div className="minitable tone-app" style={{ padding: '8px 12px' }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>Đồng hồ đo</div>
            <Metric k="Thread" v={String(nThreads)} />
            <Metric k="System call" v={String(s.sys)} />
            <Metric k="  trong đó EAGAIN" v={String(s.eagain)} warn={s.eagain > 0} />
            <Metric k="Kernel kiểm tra fd" v={model === 'poll' ? String(s.checks) : '-'} />
            <Metric k="Tick quay vòng" v={String(s.cpu.filter((c) => c === 'spin').length)} warn={s.cpu.includes('spin')} />
            <div style={{ fontWeight: 600, margin: '10px 0 4px' }}>Client phải chờ</div>
            {(['B', 'C', 'A'] as CId[]).map((w) => (
              <Metric key={w} k={`${w} (gửi t=${ARR[w]})`} v={waitText(w)} warn={(s.lat[w] ?? 0) > 0 || (s.lat[w] === null && s.sent.includes(w) && s.t > ARR[w])} />
            ))}
          </div>
        )}
      </Html>

      {/* Thanh CPU */}
      <Label x={20} y={488} size={14} weight={700}>
        CPU
      </Label>
      {s.cpu.map((c, i) => {
        const x = 80 + i * 96;
        const tone: Tone = c ? CPU_TONE[c] : 'muted';
        const now = i === s.t || (s.t === 5 && i === 4) || (s.t === 8 && i === 7 && !c);
        return (
          <g key={i} className={`tone-${tone}`}>
            <rect
              x={x}
              y={462}
              width={92}
              height={44}
              rx={6}
              style={{
                fill: c ? 'var(--tone-bg)' : 'transparent',
                stroke: 'var(--tone)',
                strokeWidth: now ? 2.5 : 1.2,
                strokeDasharray: c ? undefined : '4 3',
              }}
            />
            <text x={x + 46} y={479} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
              t={i}
            </text>
            {c && (
              <text x={x + 46} y={498} textAnchor="middle" fontSize={12} fontWeight={700} className="tone-text" style={{ fill: 'var(--tone)' }}>
                {CPU_LABEL[c]}
              </text>
            )}
          </g>
        );
      })}
      <Label x={80} y={530} size={11} tone="muted">
        xanh = xử lý request · đỏ = quay vòng vô ích · xám = ngủ, CPU rảnh cho việc khác
      </Label>
    </Stage>
  );
}

function Metric({ k, v, warn }: { k: string; v: string; warn?: boolean }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, lineHeight: 1.75 }}>
      <span style={{ color: 'var(--muted)', whiteSpace: 'pre' }}>{k}</span>
      <b style={{ fontFamily: 'var(--mono)', fontSize: 12.5, color: warn ? 'var(--c-danger)' : undefined }}>{v}</b>
    </div>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Bài toán: một server, nhiều kết nối</h2>
      <p>
        <code>read()</code> trên socket có thể phải chờ rất lâu: client gõ phím chậm, mạng 3G, hay đơn giản là client đang nghĩ. Server phải
        phục vụ hàng nghìn kết nối như vậy cùng lúc. Có bốn cách cơ bản, và mọi framework backend đều chọn một trong số đó (hoặc kết hợp).
      </p>

      <h2>Bốn mô hình</h2>
      <table>
        <thead>
          <tr>
            <th>Mô hình</th>
            <th>Cách chờ</th>
            <th>Điểm mạnh</th>
            <th>Điểm yếu</th>
            <th>Ở đâu</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Blocking, 1 thread</td>
            <td>Ngủ trên một fd</td>
            <td>Đơn giản nhất</td>
            <td>Một kết nối chậm chặn tất cả</td>
            <td>Script, CLI</td>
          </tr>
          <tr>
            <td>Thread/kết nối</td>
            <td>Mỗi thread ngủ trên fd của nó</td>
            <td>Code tuần tự dễ đọc, độ trễ tốt</td>
            <td>Bộ nhớ stack, context switch, khó vượt vài nghìn kết nối</td>
            <td>Apache, Tomcat cổ điển, JDBC</td>
          </tr>
          <tr>
            <td>Non-blocking busy loop</td>
            <td>Không chờ, hỏi liên tục</td>
            <td>Một thread, độ trễ thấp</td>
            <td>CPU 100%, phần lớn syscall vô ích</td>
            <td>Gần như không dùng (trừ hệ thống siêu độ trễ thấp, kernel bypass)</td>
          </tr>
          <tr>
            <td>select / poll</td>
            <td>Ngủ trên cả danh sách fd</td>
            <td>Một thread, không phí CPU</td>
            <td>O(n) mỗi lần gọi; select chỉ nhận fd &lt; 1024</td>
            <td>Code cũ, công cụ đa nền tảng</td>
          </tr>
          <tr>
            <td>epoll / kqueue (bài sau)</td>
            <td>Đăng ký một lần, ngủ tới khi có sự kiện</td>
            <td>O(số fd sẵn sàng), hàng trăm nghìn kết nối / thread</td>
            <td>Code dạng callback; callback chậm chặn mọi kết nối</td>
            <td>Node.js, nginx, Redis, Netty, Go runtime</td>
          </tr>
        </tbody>
      </table>
      <p>
        Chi tiết epoll ở bài <a href="#/lesson/event-loop">epoll & event loop</a>.
      </p>

      <h2>Góc senior: chọn mô hình thế nào</h2>
      <ul>
        <li>
          <b>Số thread cần cho mô hình thread/kết nối</b> ước lượng bằng định luật Little: số việc đồng thời = tốc độ đến × thời gian mỗi việc.
          1 000 request/giây, mỗi request chờ DB 200 ms → khoảng <b>200 thread</b> bận cùng lúc. Pool nhỏ hơn thì request xếp hàng; client
          chậm (upload trên 3G) giữ thread rất lâu.
        </li>
        <li>
          <b>Thread rẻ trở lại</b>: goroutine của Go và virtual thread của Java 21 cho bạn viết code blocking tuần tự, còn runtime tự chuyển
          sang non-blocking + epoll bên dưới. Đây là lý do mô hình "một luồng cho mỗi kết nối" vẫn sống tốt.
        </li>
        <li>
          <b>Luôn dùng socket non-blocking với select/poll/epoll</b>: "sẵn sàng" chỉ là gợi ý. Giữa lúc poll trả về và lúc bạn read, thread
          khác có thể đã đọc mất, hoặc gói bị bỏ do sai checksum; read blocking lúc đó sẽ treo cả vòng lặp.
        </li>
        <li>
          <b>File thường luôn "sẵn sàng"</b> với select/poll (và epoll từ chối file thường), dù đọc đĩa vẫn có thể chậm. Vì vậy Node đẩy thao
          tác file sang thread pool của libuv.
        </li>
        <li>
          <b>EINTR</b>: lời gọi blocking có thể bị tín hiệu cắt ngang và trả -1 với <code>errno = EINTR</code>; code phải gọi lại.
        </li>
      </ul>

      <h2>Blocking vs non-blocking vs đồng bộ hoá I/O</h2>
      <ul>
        <li>
          <b>Blocking</b>: lời gọi chờ tới khi có kết quả (thread ngủ).
        </li>
        <li>
          <b>Non-blocking</b>: lời gọi trả về ngay; chưa có kết quả thì <code>EAGAIN</code>/<code>EWOULDBLOCK</code>.
        </li>
        <li>
          <b>I/O multiplexing</b> (select/poll/epoll): chờ trên <i>nhiều</i> fd cùng lúc, thức dậy khi có fd sẵn sàng. Thường dùng chung
          với socket non-blocking để <code>read()</code> không bao giờ chặn nhầm.
        </li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Thread ngủ tốn CPU."</b> Không. Thread BLOCKED không nằm trong ready queue. Cái tốn là bộ nhớ và context switch khi có hàng
          nghìn thread.
        </li>
        <li>
          <b>"Non-blocking nhanh hơn blocking."</b> Bản thân non-blocking không nhanh hơn; nó chỉ cho phép một thread không bị kẹt. Thiếu
          multiplexing thì nó thành busy loop.
        </li>
        <li>
          <b>"poll báo fd sẵn sàng nên read chắc chắn được hết dữ liệu."</b> Không. read có thể trả ít hơn bạn cần (bài{' '}
          <a href="#/lesson/socket-buffer">Buffer & framing</a>).
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Đếm system call theo loại của một tiến trình trong vài giây
strace -c -f -p <pid>

# Một server busy loop sẽ hiện hàng triệu read() = -1 EAGAIN
strace -f -e trace=read -p <pid> 2>&1 | head

# Số thread của một tiến trình
ps -o nlwp= -p <pid>

# Số context switch (tự nguyện / bị ép)
grep ctxt /proc/<pid>/status
pidstat -w -p <pid> 1          # context switch mỗi giây

# Thread đang ngủ ở đâu trong kernel (cột WCHAN)
ps -L -o tid,stat,wchan:20,comm -p <pid>

# Stack mặc định cho mỗi thread (KB)
ulimit -s`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>So sánh thread-per-connection, select/poll và epoll.</b> Thread/kết nối: code đơn giản, nhưng mỗi kết nối tốn một stack và context
          switch, khó vượt vài nghìn. select/poll: một thread, nhưng mỗi lần gọi chép và quét toàn bộ danh sách fd, O(số kết nối); select chỉ nhận
          fd &lt; 1024. epoll: đăng ký một lần, kernel gom sẵn fd sẵn sàng, O(số sự kiện), phù hợp hàng chục nghìn kết nối phần lớn im lặng.
        </li>
        <li>
          <b>Điều gì xảy ra khi read() trên socket chưa có dữ liệu?</b> Blocking: thread vào wait queue của socket, không tốn CPU. Non-blocking:
          trả -1, <code>errno = EAGAIN</code> (trên Linux EWOULDBLOCK là cùng giá trị).
        </li>
        <li>
          <b>Vì sao chờ I/O không tốn CPU?</b> Thread BLOCKED bị gỡ khỏi hàng đợi chạy; ngắt từ card mạng làm kernel đánh thức nó khi có dữ liệu.
        </li>
        <li>
          <b>Non-blocking có làm I/O nhanh hơn không?</b> Không. Nó chỉ cho một thread làm việc khác thay vì đứng chờ; thiếu multiplexing thì
          thành busy loop.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'io-models',
  section: 'net',
  order: 161,
  stage: 6,
  level: 'Junior',
  title: 'Blocking, non-blocking, select & poll',
  short: 'Blocking vs select/poll',
  summary:
    'Phục vụ nhiều kết nối: mỗi kết nối một thread, vòng lặp non-blocking, hay hỏi kernel bằng select/poll. So sánh chi phí từng cách.',
  code: [
    { name: 'blocking', lang: 'go', source: '', variants: BLOCKING, caption: 'Mô hình 1 và 2: socket blocking' },
    { name: 'nonblock', lang: 'go', source: '', variants: NONBLOCK, caption: 'Mô hình 3: O_NONBLOCK + vòng lặp bận' },
    { name: 'poll', lang: 'go', source: '', variants: POLL, caption: 'Mô hình 4: poll (select tương tự)' },
  ],
  inputs: [
    {
      key: 'model',
      label: 'Mô hình I/O',
      type: 'select',
      options: [
        { value: 'block1', label: 'Blocking, 1 thread (lần lượt)' },
        { value: 'threads', label: 'Blocking + mỗi kết nối 1 thread' },
        { value: 'nonblock', label: 'Non-blocking + vòng lặp bận (EAGAIN)' },
        { value: 'poll', label: 'select / poll' },
      ],
    },
  ],
  defaults: { model: 'poll' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'User space / thread' },
    { tone: 'kernel', label: 'Socket trong kernel' },
    { tone: 'dns', label: 'Kernel đang quét fd (poll)' },
    { tone: 'ok', label: 'Có dữ liệu / làm việc có ích' },
    { tone: 'danger', label: 'Thread ngủ / CPU phí' },
  ],
};

export default lesson;
