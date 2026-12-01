import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Slots, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type CId = 'A' | 'B' | 'C';
type Phase = '' | 'wait' | 'scan' | 'cb';

interface S {
  phase: Phase;
  loop: { text: string; tone: Tone };
  evs: string[];
  hasEp: boolean;
  interest: { fd: number; ev: string }[];
  idle: boolean;
  ready: number[];
  bufs: { fd: number; text: string; hot: boolean }[];
  clients: Record<CId, { text: string; tone: Tone; on: boolean }>;
  pkt: null | { key: string; layers: PacketLayer[]; caption?: string };
  nic: boolean;
  waits: number;
  returned: number;
  active: string[];
}

const FD: Record<CId, number> = { A: 5, B: 6, C: 7 };
const WHO: Record<number, string> = { 3: 'listen', 5: 'A', 6: 'B', 7: 'C' };
const IDLE = 9997;
const TOTAL = 10000;

const REACTOR: CodeFile['variants'] = {
  go: {
    file: 'reactor.go',
    source: `// reactor.go: tự viết event loop bằng golang.org/x/sys/unix (như gnet, evio). «intro»
// Thường bạn không cần: netpoller của runtime Go làm đúng việc này bằng epoll.
func main() {
	lfd := listenSocket(8080) // socket+bind+listen, SOCK_NONBLOCK → fd 3 «listen»
	ep, _ := unix.EpollCreate1(0) // → fd 4 «create»
	unix.EpollCtl(ep, unix.EPOLL_CTL_ADD, lfd, &unix.EpollEvent{Events: unix.EPOLLIN, Fd: int32(lfd)}) «addListen»
	evs := make([]unix.EpollEvent, 64)
	for { // ===== EVENT LOOP ===== «loop»
		n, _ := unix.EpollWait(ep, evs, -1) // ngủ tới khi có fd sẵn sàng «wait»
		for _, ev := range evs[:n] { // chỉ duyệt n fd sẵn sàng «iter»
			if int(ev.Fd) == lfd { onAccept(ep, lfd) } else { onData(int(ev.Fd)) } // dispatch «dispatch»
		}
	}
}

func onAccept(ep, lfd int) { «accept»
	for { «accept»
		c, _, err := unix.Accept4(lfd, unix.SOCK_NONBLOCK) «accept»
		if err != nil { return } // EAGAIN: accept queue rỗng «accept»
		ev := unix.EpollEvent{Events: unix.EPOLLIN | mode, Fd: int32(c)} // mode = 0 (LT) hoặc EPOLLET «accept»
		unix.EpollCtl(ep, unix.EPOLL_CTL_ADD, c, &ev) «accept»
	} «accept»
} «accept»

func onData(fd int) { «onData»
	buf := make([]byte, 4096) «onData»
	for { «onData,read»
		n, err := unix.Read(fd, buf) // tối đa 4 KB mỗi lần «onData,read»
		if n > 0 { conns[fd].Append(buf[:n]) } «onData,read»
		if !drain || n <= 0 || err != nil { break } // drain: đọc tới EAGAIN «onData,drain»
	} «onData»
	if conns[fd].Complete() { reply(fd) } «onData,reply»
} «onData»
`,
  },
  node: {
    file: 'reactor.ts',
    source: `// reactor.ts: JS không gọi epoll được. libuv (C) chạy vòng lặp này với epoll «intro»
// level-triggered rồi gọi callback của bạn; mọi thứ chạy trên MỘT thread.
import net from "node:net";

// libuv: uv_default_loop() → epoll_create1 khi Node khởi động «create»
const server = net.createServer();
server.listen(8080);          // socket + bind + listen, non-blocking «listen»
// libuv: epoll_ctl(ADD, fd nghe) «addListen»
// uv_run(): for (;;) { «loop»
//   epoll_wait(...)          // "poll phase": ngủ tới khi có fd sẵn sàng «wait»
//   với mỗi fd sẵn sàng: «iter»
//     gọi callback JS tương ứng, lần lượt từng cái «dispatch»
// }

server.on("connection", (sock) => {  // libuv đã accept4 tới EAGAIN + epoll_ctl ADD «accept»
  const chunks: Buffer[] = []; «accept»
  sock.on("readable", () => {        // ≈ on_data: fd này đọc được «onData»
    let chunk: Buffer | null; «onData»
    while ((chunk = sock.read()) !== null) // libuv đã read(fd) vào buffer của stream «onData,read»
      chunks.push(chunk);            // vòng while = đọc tới khi hết ("EAGAIN") «onData,read,drain»
    if (requestComplete(chunks)) sock.write(reply(chunks)); «onData,reply»
  }); «onData»
});
`,
  },
  java: {
    file: 'Reactor.java',
    source: `// Reactor.java: NIO Selector, trên Linux là EPollSelectorImpl (epoll level-triggered). «intro»
// Netty dùng cùng mô hình; transport epoll native của nó mặc định EPOLLET.
var lfd = ServerSocketChannel.open().bind(new InetSocketAddress(8080)); «listen»
lfd.configureBlocking(false);                          // socket+bind+listen, non-blocking «listen»
Selector ep = Selector.open();                         // epoll_create1 «create»
lfd.register(ep, SelectionKey.OP_ACCEPT);              // epoll_ctl ADD «addListen»
while (true) {                                         // ===== EVENT LOOP ===== «loop»
    ep.select();                                       // epoll_wait: ngủ tới khi có fd sẵn sàng «wait»
    for (var it = ep.selectedKeys().iterator(); it.hasNext(); ) { // chỉ duyệt fd sẵn sàng «iter»
        SelectionKey k = it.next(); it.remove();
        if (k.isAcceptable()) onAccept(ep, lfd); else onData(k); // dispatch «dispatch»
    }
}

void onAccept(Selector ep, ServerSocketChannel lfd) throws IOException { «accept»
    SocketChannel c;
    while ((c = lfd.accept()) != null)                 // null = EAGAIN «accept»
        c.configureBlocking(false).register(ep, SelectionKey.OP_READ, new Conn()); // epoll_ctl ADD «accept»
} «accept»

void onData(SelectionKey k) throws IOException { «onData»
    var ch = (SocketChannel) k.channel(); var conn = (Conn) k.attachment(); «onData»
    ByteBuffer buf = ByteBuffer.allocate(4096); int n; «onData»
    do { «onData,read»
        n = ch.read(buf.clear());                      // tối đa 4 KB; 0 = EAGAIN «onData,read»
        if (n > 0) conn.append(buf.flip()); «onData,read»
    } while (DRAIN && n > 0); «onData,drain»
    if (conn.requestComplete()) reply(ch, conn); «onData,reply»
} «onData»
`,
  },
  csharp: {
    file: 'Reactor.cs',
    source: `// Reactor.cs: .NET không cho gọi epoll trực tiếp. SocketAsyncEngine của runtime chạy «intro»
// vòng epoll_wait (EPOLLET) trên một thread riêng, rồi tiếp tục các await của bạn.
using var lfd = new Socket(SocketType.Stream, ProtocolType.Tcp);
lfd.Bind(new IPEndPoint(IPAddress.Any, 8080)); lfd.Listen(); // socket+bind+listen «listen»
// runtime: epoll_create1 một lần cho cả process «create»
// runtime: epoll_ctl ADD fd khi socket lần đầu chạy async «addListen»
// runtime: for (;;) { «loop»
//   n = epoll_wait(...);   // thread của engine ngủ ở đây «wait»
//   với mỗi fd sẵn sàng: «iter»
//     chạy tiếp đoạn code sau await của fd đó trên ThreadPool «dispatch»
// }
while (true)
{
    var c = await lfd.AcceptAsync(); // ≈ on_accept: accept4; gặp EAGAIN thì chờ epoll «accept»
    _ = OnData(c); «accept»
}

async Task OnData(Socket c) «onData»
{ «onData»
    var buf = new byte[4096]; var conn = new Conn(); int n; «onData»
    do { «onData,read»
        n = await c.ReceiveAsync(buf.AsMemory()); // tối đa 4 KB; hết dữ liệu → chờ epoll «onData,read»
        conn.Append(buf, n); «onData,read»
    } while (n > 0 && !conn.RequestComplete());   // runtime tự đọc tới EAGAIN nên ET an toàn «onData,drain»
    await c.SendAsync(Reply(conn)); «onData,reply»
} «onData»
`,
  },
  rust: {
    file: 'reactor.rs',
    source: `// reactor.rs: mio, lớp mỏng trên epoll (tokio xây trên nó). mio luôn đăng ký EPOLLET. «intro»
const LISTEN: Token = Token(0);
fn main() -> io::Result<()> {
    let mut lfd = TcpListener::bind("0.0.0.0:8080".parse().unwrap())?; // non-blocking «listen»
    let mut ep = Poll::new()?;                                     // epoll_create1 «create»
    ep.registry().register(&mut lfd, LISTEN, Interest::READABLE)?; // epoll_ctl ADD «addListen»
    let (mut evs, mut conns) = (Events::with_capacity(64), HashMap::new());
    loop {                                                         // ===== EVENT LOOP ===== «loop»
        ep.poll(&mut evs, None)?;                                  // epoll_wait: ngủ «wait»
        for ev in evs.iter() {                                     // chỉ duyệt fd sẵn sàng «iter»
            if ev.token() == LISTEN { on_accept(&ep, &lfd, &mut conns) } else { on_data(&mut conns, ev.token()) } // dispatch «dispatch»
        }
    }
}

fn on_accept(ep: &Poll, lfd: &TcpListener, conns: &mut HashMap<Token, Conn>) { «accept»
    while let Ok((mut sock, _)) = lfd.accept() {                   // Err(WouldBlock) = EAGAIN «accept»
        let tok = next_token(); «accept»
        ep.registry().register(&mut sock, tok, Interest::READABLE).unwrap(); // epoll_ctl ADD «accept»
        conns.insert(tok, Conn::new(sock)); «accept»
    } «accept»
} «accept»

fn on_data(conns: &mut HashMap<Token, Conn>, tok: Token) { «onData»
    let c = conns.get_mut(&tok).unwrap(); let mut buf = [0u8; 4096]; «onData»
    loop { «onData,read»
        match c.sock.read(&mut buf) {                              // tối đa 4 KB mỗi lần «onData,read»
            Ok(n) if n > 0 => c.append(&buf[..n]), «onData,read»
            _ => break,                                            // 0 = đóng; WouldBlock = EAGAIN «onData,drain»
        }
        if !DRAIN { break; }                                       // ET mà không đọc tới WouldBlock → treo «onData,drain»
    }
    if c.request_complete() { reply(c); } «onData,reply»
} «onData»
`,
  },
};

const KERNEL_TXT = `# Bên trong epoll (giả mã, đơn giản hoá)
epoll_create:  tạo eventpoll { interest: cây đỏ-đen, ready: danh sách }
epoll_ctl ADD: chèn fd vào interest (O(log n)),
               móc callback vào hàng chờ của socket
# Khi gói tin tới (ngắt NIC → TCP → recv buffer của socket):
callback(sk):  nếu sk chưa có trong ready → nối vào ready; đánh thức epoll_wait
epoll_wait:    nếu ready rỗng → ngủ
               lấy các fd trong ready, chép ra evs, trả về n (O(số fd sẵn sàng))
               LT: fd vẫn còn dữ liệu → đặt lại vào ready
               ET: không đặt lại; chỉ báo khi có dữ liệu MỚI tới
`;

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'server.go',
    source: `// server.go: Go runtime (netpoller) dùng epoll trên Linux
package main

import "net"

func main() {
	ln, _ := net.Listen("tcp", ":8080") // socket + bind + listen; fd được đăng ký vào epoll «listen»
	for {
		conn, _ := ln.Accept() // ≈ on_accept: goroutine ngủ, netpoller đánh thức khi có kết nối «accept»
		go func(c net.Conn) {
			defer c.Close()
			buf := make([]byte, 4096)
			for {
				n, err := c.Read(buf) // ≈ on_data: trông như chặn, thật ra là epoll_wait «data»
				if err != nil {
					return
				}
				c.Write(handle(buf[:n])) // hàng nghìn goroutine, chỉ vài thread OS «write»
			}
		}(conn)
	}
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: Node.js làm những việc trên cho bạn (libuv dùng epoll trên Linux)
import net from "node:net";

net.createServer((sock) => {      // ≈ on_accept: libuv đã accept() + epoll_ctl ADD «accept»
  sock.on("data", (chunk) => {    // ≈ on_data: libuv đã read() rồi mới gọi bạn «data»
    sock.write(handle(chunk));    // callback chạy trên THREAD DUY NHẤT của event loop «write»
  });
}).listen(8080);                  // epoll_wait nằm trong vòng lặp của libuv «listen»
`,
  },
  java: {
    file: 'EchoServer.java',
    source: `// EchoServer.java: Reactor Netty (nền của Spring WebFlux), Netty dùng epoll trên Linux
import reactor.netty.tcp.TcpServer;

public class EchoServer {
  public static void main(String[] args) {
    TcpServer.create()
        .port(8080) // socket + bind + listen, event loop gọi epoll_wait «listen»
        .handle((in, out) -> // ≈ on_accept: Netty đã accept() + epoll_ctl ADD «accept»
            out.sendByteArray( // ghi trả lời, cũng trên event loop thread «write»
                in.receive().asByteArray() // ≈ on_data: Netty đã read() rồi mới gọi bạn «data»
                    .map(EchoServer::handle))) // đừng chặn ở đây: cả event loop đứng theo
        .bindNow()
        .onDispose()
        .block();
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: .NET Sockets; trên Linux runtime dùng epoll (SocketAsyncEngine)
using System.Net;
using System.Net.Sockets;

var listener = new TcpListener(IPAddress.Any, 8080);
listener.Start(); // socket + bind + listen «listen»
while (true)
{
    var client = await listener.AcceptTcpClientAsync(); // ≈ on_accept «accept»
    _ = Task.Run(async () =>
    {
        var stream = client.GetStream();
        var buf = new byte[4096];
        int n;
        while ((n = await stream.ReadAsync(buf)) > 0) // ≈ on_data: epoll báo rồi mới chạy tiếp «data»
            await stream.WriteAsync(Handle(buf.AsMemory(0, n))); «write»
    });
}
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: tokio (thư viện mio dùng epoll trên Linux)
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let listener = TcpListener::bind("0.0.0.0:8080").await?; «listen»
    loop {
        let (mut sock, _) = listener.accept().await?; // ≈ on_accept: mio đã epoll_ctl ADD «accept»
        tokio::spawn(async move {
            let mut buf = [0u8; 4096];
            while let Ok(n) = sock.read(&mut buf).await { // ≈ on_data «data»
                if n == 0 { break; }
                let _ = sock.write_all(&handle(&buf[..n])).await; «write»
            }
        });
    }
}
`,
  },
};

function build(inputs: Record<string, unknown>) {
  const edge = String(inputs.trigger ?? 'level') === 'edge';
  const drain = Boolean(inputs.drain ?? false);
  const evName = edge ? 'IN | ET' : 'IN';
  const modeName = edge ? 'edge-triggered (EPOLLET)' : 'level-triggered (mặc định)';

  const r = recorder<S>({
    phase: '',
    loop: { text: 'main · khởi động', tone: 'ok' },
    evs: [],
    hasEp: false,
    interest: [],
    idle: false,
    ready: [],
    bufs: [],
    clients: {
      A: { text: 'chưa kết nối', tone: 'muted', on: false },
      B: { text: 'chưa kết nối', tone: 'muted', on: false },
      C: { text: 'chưa kết nối', tone: 'muted', on: false },
    },
    pkt: null,
    nic: false,
    waits: 0,
    returned: 0,
    active: [],
  });
  const s = r.state;
  const setBuf = (fd: number, text: string, hot = true) => {
    const b = s.bufs.find((x) => x.fd === fd);
    if (b) {
      b.text = text;
      b.hot = hot;
    } else s.bufs.push({ fd, text, hot });
    s.bufs.sort((a, b2) => a.fd - b2.fd);
  };
  const cool = () => s.bufs.forEach((b) => (b.hot = false));
  const sleep = () => {
    s.phase = 'wait';
    s.loop = { text: 'main · epoll_wait() ngủ', tone: 'danger' };
    s.evs = [];
  };

  /* ---------- 1. Dựng epoll ---------- */
  r.step({
    title: 'Mục tiêu: 1 thread, 10.000 kết nối',
    note: (
      <>
        <p>
          Ở bài <a href="#/lesson/io-models">Blocking vs select/poll</a> ta thấy: thread/kết nối tốn bộ nhớ, busy loop đốt CPU, còn poll
          phải quét <b>mọi</b> fd mỗi lần gọi. Node.js, nginx, Redis đều phục vụ hàng chục nghìn kết nối bằng <b>một</b> thread. Bí quyết
          trên Linux là <b>epoll</b>.
        </p>
        <p>
          Ý tưởng: thay vì mỗi lần hỏi lại "trong 10.000 fd này, fd nào sẵn sàng?", ta đăng ký danh sách <b>một lần</b>; kernel tự ghi lại
          fd nào vừa có sự kiện, và chỉ trả về đúng những fd đó.
        </p>
      </>
    ),
    code: 'reactor:@intro',
    log: log.app(`chế độ: ${modeName}${drain ? ', đọc tới EAGAIN' : ''}`),
  });

  r.step(
    {
      title: 'Socket nghe cổng 8080: fd 3, non-blocking',
      note: (
        <p>
          Như mọi server: <code>socket → bind → listen</code> (bài <a href="#/lesson/socket-api">Socket API</a>), được fd 3. Socket được đặt{' '}
          <b>non-blocking</b>: trong event loop, không lời gọi nào được phép chặn, vì chặn một chỗ là cả server đứng.
        </p>
      ),
      code: 'reactor:@listen',
      log: log.os('socket/bind/listen → fd 3 (O_NONBLOCK)'),
    },
    () => {
      s.active = ['user'];
    },
  );

  r.step(
    {
      title: 'epoll_create1(): kernel tạo đối tượng epoll, fd 4',
      note: (
        <>
          <p>Kernel tạo một đối tượng <b>eventpoll</b> và trả về fd 4 để tham chiếu tới nó. Bên trong có hai cấu trúc:</p>
          <ul>
            <li>
              <b>Interest list</b>: các fd ta muốn canh, lưu trong cây đỏ-đen. Danh sách này <b>nằm lại trong kernel</b> giữa các lần
              gọi, khác hẳn poll phải gửi lại mảng mỗi lần.
            </li>
            <li>
              <b>Ready list</b>: các fd vừa có sự kiện, do kernel tự điền.
            </li>
          </ul>
        </>
      ),
      code: 'reactor:@create',
      log: log.os('epoll_create1(0) = 4'),
    },
    () => {
      s.hasEp = true;
      s.active = ['kernel'];
    },
  );

  r.step(
    {
      title: 'epoll_ctl(ADD, fd 3): bắt đầu canh socket nghe',
      note: (
        <p>
          <code>epoll_ctl(ep, EPOLL_CTL_ADD, 3, EPOLLIN)</code> chèn fd 3 vào interest list (O(log n)) và <b>móc một callback</b> vào hàng
          chờ của socket fd 3. Từ giờ mỗi khi socket này có sự kiện, kernel tự gọi callback để ghi nó vào ready list. Mỗi fd chỉ cần
          đăng ký <b>một lần</b>.
        </p>
      ),
      code: 'reactor:@addListen',
      log: log.os('epoll_ctl(4, ADD, 3, EPOLLIN) = 0'),
    },
    () => {
      s.interest = [{ fd: 3, ev: 'IN' }];
      s.active = ['kernel', 'interest'];
    },
  );

  r.step(
    {
      title: 'epoll_wait(): ready list rỗng → thread ngủ',
      note: (
        <p>
          Bắt đầu event loop. <code>epoll_wait</code> nhìn ready list: rỗng, nên thread ngủ. Khác poll, kernel <b>không quét</b> interest
          list; nó chỉ cần nhìn ready list có gì không. Thread ngủ không tốn CPU.
        </p>
      ),
      code: 'reactor:@wait',
      log: log.os('epoll_wait(4, evs, 64, -1) → ngủ'),
    },
    () => {
      sleep();
      s.waits += 1;
      s.active = ['user', 'ready'];
    },
  );

  /* ---------- 2. Kết nối mới ---------- */
  r.step(
    {
      title: 'Ba client kết nối: ngắt NIC → callback → fd 3 vào ready list',
      note: (
        <>
          <p>
            A, B, C gửi SYN. NIC nhận gói, gây <b>ngắt</b>; kernel xử lý TCP, bắt tay xong và xếp kết nối vào accept queue của fd 3 (bài{' '}
            <a href="#/lesson/socket-api">Socket API</a>). Socket fd 3 giờ "đọc được", nên callback đã móc ở bước trước chạy: nó nối{' '}
            <b>fd 3</b> vào ready list và đánh thức thread đang ngủ trong <code>epoll_wait</code>.
          </p>
          <p>
            Đây là điểm mấu chốt: công việc xảy ra <b>khi có sự kiện</b>, ở chỗ có sự kiện. Không ai đi quét cả danh sách.
          </p>
        </>
      ),
      code: 'kernel.txt:5-6',
      log: [log.net('NIC: SYN × 3 → interrupt'), log.os('accept queue fd 3: 3 kết nối → callback → ready = [3]')],
    },
    () => {
      s.nic = true;
      s.pkt = { key: 'syn', layers: ['TCP SYN ×3'] };
      for (const c of ['A', 'B', 'C'] as CId[]) s.clients[c] = { text: 'đã kết nối', tone: 'ok', on: true };
      s.ready = [3];
      s.loop = { text: 'main · thức dậy', tone: 'kernel' };
      s.active = ['A', 'B', 'C', 'nic', 'ready'];
    },
  );

  r.step(
    {
      title: 'epoll_wait trả về 1 sự kiện: fd 3',
      note: (
        <p>
          <code>epoll_wait</code> lấy các fd trong ready list, chép vào mảng <code>evs</code> và trả về <code>n = 1</code>. Vòng{' '}
          <code>for</code> chỉ duyệt <b>n</b> phần tử, thấy fd 3 là socket nghe nên gọi <code>on_accept</code>. Việc chọn callback theo
          loại sự kiện này gọi là <b>dispatch</b>.
        </p>
      ),
      code: 'reactor:@wait,@iter,@dispatch',
      log: log.os('epoll_wait = 1 → [fd 3 EPOLLIN]'),
    },
    () => {
      s.nic = false;
      s.pkt = null;
      s.ready = [];
      s.phase = 'scan';
      s.evs = ['fd 3 · IN'];
      s.returned += 1;
      s.loop = { text: 'main · dispatch', tone: 'ok' };
      s.active = ['user'];
    },
  );

  r.step(
    {
      title: 'on_accept: accept 3 kết nối, epoll_ctl ADD từng fd',
      note: (
        <>
          <p>
            <code>on_accept</code> gọi <code>accept4</code> liên tục tới khi <code>EAGAIN</code> (accept queue rỗng): nhận fd 5 (A), 6 (B),
            7 (C), đều non-blocking. Mỗi fd được <code>epoll_ctl ADD</code> với sự kiện <code>EPOLLIN{edge ? ' | EPOLLET' : ''}</code>.
          </p>
          <p>
            Giả sử server đã có sẵn {IDLE.toLocaleString('vi-VN')} kết nối khác đang im lặng (chat, websocket chờ tin…). Interest list giờ
            có {TOTAL.toLocaleString('vi-VN')} fd. Chi phí để chúng nằm đó: <b>không có gì</b> ngoài bộ nhớ.
          </p>
        </>
      ),
      code: 'reactor:@accept',
      log: [log.os('accept4 = 5, 6, 7, rồi EAGAIN'), log.os(`epoll_ctl ADD 5, 6, 7 (EPOLLIN${edge ? '|EPOLLET' : ''})`)],
    },
    () => {
      s.phase = 'cb';
      s.loop = { text: 'main · on_accept()', tone: 'ok' };
      s.interest.push({ fd: 5, ev: evName }, { fd: 6, ev: evName }, { fd: 7, ev: evName });
      s.idle = true;
      setBuf(5, 'trống', false);
      setBuf(6, 'trống', false);
      setBuf(7, 'trống', false);
      s.active = ['user', 'interest'];
    },
  );

  r.step(
    {
      title: 'Quay lại epoll_wait: 10.000 kết nối, CPU 0%',
      note: (
        <p>
          Event loop quay về <code>epoll_wait</code>. Ready list rỗng, thread ngủ. Mười nghìn kết nối mở, không ai gửi gì: không system call
          nào, không vòng quét nào, CPU 0%.
        </p>
      ),
      code: 'reactor:@loop,@wait',
      log: log.os('epoll_wait → ngủ'),
    },
    () => {
      sleep();
      s.waits += 1;
      s.active = ['user', 'ready'];
    },
  );

  /* ---------- 3. Dữ liệu tới ---------- */
  r.step(
    {
      title: 'B gửi request: ngắt → recv buffer fd 6 → ready = [6]',
      note: (
        <p>
          Gói của B tới. NIC ngắt, kernel đưa 200 byte vào recv buffer của socket fd 6 (tra theo 5-tuple, bài{' '}
          <a href="#/lesson/socket-port">Port & 5-tuple</a>). Callback của epoll nối fd 6 vào ready list và đánh thức thread.
        </p>
      ),
      code: 'kernel.txt:6',
      log: [log.net('NIC: B → fd 6, 200 B → interrupt'), log.os('callback: ready = [6]')],
    },
    () => {
      s.nic = true;
      s.pkt = { key: 'b', layers: ['TCP', 'B 200 B'] };
      s.clients.B = { text: 'gửi request', tone: 'app', on: true };
      setBuf(6, '200 B');
      s.ready = [6];
      s.loop = { text: 'main · thức dậy', tone: 'kernel' };
      s.active = ['B', 'nic', 'ready'];
    },
  );

  r.step(
    {
      title: 'Ngay sau đó C cũng gửi: ready = [6, 7]',
      note: (
        <p>
          Trước khi thread kịp lên CPU, gói của C tới. Callback nối fd 7 vào ready list. Thread đã được đánh thức rồi nên không cần đánh
          thức thêm. Các sự kiện tự <b>gom lại</b> trong ready list.
        </p>
      ),
      code: 'kernel.txt:6',
      log: [log.net('NIC: C → fd 7, 180 B'), log.os('callback: ready = [6, 7]')],
    },
    () => {
      s.pkt = { key: 'c', layers: ['TCP', 'C 180 B'] };
      s.clients.C = { text: 'gửi request', tone: 'app', on: true };
      cool();
      setBuf(7, '180 B');
      s.ready = [6, 7];
      s.active = ['C', 'nic', 'ready'];
    },
  );

  r.step(
    {
      title: `epoll_wait trả về 2 trên ${TOTAL.toLocaleString('vi-VN')} fd`,
      note: (
        <>
          <p>
            <code>epoll_wait</code> trả về <code>n = 2</code>: <code>evs = [fd 6, fd 7]</code>. Chi phí tỉ lệ với <b>số fd sẵn sàng</b> (2),
            không phải số fd đang canh (10.000). Kernel không chạm vào 9.998 fd còn lại; app cũng không phải duyệt chúng.
          </p>
          <p>
            Với <code>poll</code>, cùng lần thức dậy này phải chép 10.000 phần tử vào kernel, kiểm tra 10.000 socket, rồi app duyệt lại
            10.000 phần tử. Xem bảng chi phí bên phải.
          </p>
        </>
      ),
      code: 'reactor:@wait,@iter',
      log: log.os('epoll_wait = 2 → [fd 6 IN, fd 7 IN]'),
    },
    () => {
      s.nic = false;
      s.pkt = null;
      cool();
      s.phase = 'scan';
      s.evs = ['fd 6 · IN', 'fd 7 · IN'];
      s.ready = [];
      s.returned += 2;
      s.loop = { text: 'main · dispatch', tone: 'ok' };
      s.active = ['user', 'cost'];
    },
  );

  r.step(
    {
      title: 'Dispatch: on_data(6) đọc, xử lý, trả lời B',
      note: (
        <p>
          Callback của fd 6 chạy: <code>read(6)</code> lấy 200 byte (cả request), xử lý, <code>reply()</code> ghi phản hồi vào send buffer
          (không chặn, bài <a href="#/lesson/socket-buffer">Buffer & framing</a>). Toàn bộ diễn ra trên <b>một thread</b>.
        </p>
      ),
      code: 'reactor:@onData',
      log: [log.os('read(6) = 200, read(6) = -1 EAGAIN'), log.app('reply(B)')],
    },
    () => {
      s.phase = 'cb';
      s.loop = { text: 'main · on_data(6)', tone: 'ok' };
      setBuf(6, 'trống', false);
      s.clients.B = { text: 'nhận phản hồi', tone: 'ok', on: true };
      s.active = ['user', 'B'];
    },
  );

  r.step(
    {
      title: 'on_data(7): xử lý C, lần lượt từng callback',
      note: (
        <>
          <p>Callback của fd 7 chạy <b>sau</b> callback của fd 6, không bao giờ song song. C nhận phản hồi.</p>
          <p>
            Hệ quả quan trọng cho backend: nếu một callback chạy lâu (vòng lặp nặng, <code>JSON.parse</code> 50 MB, hàm crypto đồng bộ,{' '}
            <code>fs.readFileSync</code>), <b>mọi</b> kết nối khác phải chờ, kể cả health check. Trong Node, đó là "chặn event loop" (bài{' '}
            <a href="#/lesson/event-loop">JS event loop</a>).
          </p>
        </>
      ),
      code: 'reactor:@onData',
      log: [log.os('read(7) = 180'), log.app('reply(C)')],
    },
    () => {
      s.loop = { text: 'main · on_data(7)', tone: 'ok' };
      setBuf(7, 'trống', false);
      s.clients.C = { text: 'nhận phản hồi', tone: 'ok', on: true };
      s.active = ['user', 'C'];
    },
  );

  r.step(
    {
      title: 'Hết evs: quay lại epoll_wait, ngủ',
      note: <p>Một vòng event loop: chờ → lấy sự kiện → chạy callback → chờ tiếp. Lặp mãi mãi.</p>,
      code: 'reactor:@loop,@wait',
      log: log.os('epoll_wait → ngủ'),
    },
    () => {
      sleep();
      s.waits += 1;
      s.active = ['user', 'ready'];
    },
  );

  /* ---------- 4. LT vs ET ---------- */
  r.step(
    {
      title: 'A gửi request lớn 6 KB: ready = [5]',
      note: (
        <p>
          A gửi một request 6 KB (ví dụ body JSON). Kernel đưa cả 6 KB vào recv buffer fd 5, callback nối fd 5 vào ready list. Buffer đọc
          của ta chỉ 4 KB, nên một lần <code>read()</code> không lấy hết. Đây là chỗ khác biệt giữa level-triggered và edge-triggered lộ
          ra.
        </p>
      ),
      code: 'kernel.txt:6',
      log: [log.net('NIC: A → fd 5, 6 KB'), log.os('callback: ready = [5]')],
    },
    () => {
      s.nic = true;
      s.pkt = { key: 'a', layers: ['TCP', 'A 6 KB'] };
      s.clients.A = { text: 'gửi 6 KB', tone: 'app', on: true };
      setBuf(5, '6 KB');
      s.ready = [5];
      s.loop = { text: 'main · thức dậy', tone: 'kernel' };
      s.active = ['A', 'nic', 'ready'];
    },
  );

  r.step(
    {
      title: drain ? 'on_data(5): đọc tới khi EAGAIN, lấy đủ 6 KB' : 'on_data(5): read() lấy 4 KB, còn 2 KB',
      note: drain ? (
        <p>
          <code>epoll_wait</code> trả về fd 5. Callback đọc trong vòng lặp: 4 KB, rồi 2 KB, rồi <code>EAGAIN</code> (buffer đã cạn). Request
          đủ 6 KB, trả lời A. Đây là cách viết đúng cho cả LT và ET.
        </p>
      ) : (
        <p>
          <code>epoll_wait</code> trả về fd 5. Callback gọi <code>read()</code> <b>một lần</b>: được 4 KB. Request chưa đủ nên chưa trả lời.
          Callback kết thúc, <b>2 KB vẫn nằm trong recv buffer</b>.
        </p>
      ),
      code: 'reactor:@read,@drain,@reply',
      log: drain
        ? [log.os('epoll_wait = 1 → [fd 5]'), log.os('read(5) = 4096, read(5) = 2048, read(5) = -1 EAGAIN'), log.app('reply(A)')]
        : [log.os('epoll_wait = 1 → [fd 5]'), log.os('read(5) = 4096'), log.warn('request chưa đủ, còn 2 KB trong kernel')],
    },
    () => {
      s.nic = false;
      s.pkt = null;
      s.ready = [];
      s.returned += 1;
      s.evs = ['fd 5 · IN'];
      s.phase = 'cb';
      s.loop = { text: 'main · on_data(5)', tone: 'ok' };
      if (drain) {
        setBuf(5, 'trống', false);
        s.clients.A = { text: 'nhận phản hồi', tone: 'ok', on: true };
      } else {
        setBuf(5, 'còn 2 KB', false);
        s.clients.A = { text: 'chờ phản hồi…', tone: 'kernel', on: true };
      }
      s.active = ['user'];
    },
  );

  if (drain) {
    r.step(
      {
        title: `epoll_wait lần sau: không còn gì, ngủ (${edge ? 'ET' : 'LT'})`,
        note: (
          <p>
            Buffer đã cạn nên dù là {edge ? 'edge' : 'level'}-triggered, fd 5 không còn sẵn sàng. Thread ngủ, A đã có phản hồi. Khi bạn luôn
            đọc tới <code>EAGAIN</code>, LT và ET cho kết quả giống nhau; ET chỉ đỡ được vài lần thức dậy thừa.
          </p>
        ),
        code: 'reactor:@wait',
        log: log.ok('A xong; epoll_wait → ngủ'),
      },
      () => {
        sleep();
        s.waits += 1;
        s.active = ['ready'];
      },
    );
    r.step(
      {
        title: edge ? 'ET + đọc tới EAGAIN: cách nginx làm' : 'LT + đọc tới EAGAIN: an toàn và phổ biến',
        note: edge ? (
          <p>
            Edge-triggered chỉ báo khi trạng thái <b>chuyển</b> từ "không có" sang "có" dữ liệu. Nó hiệu quả nhất (mỗi đợt dữ liệu chỉ báo
            một lần) nhưng <b>bắt buộc</b> socket non-blocking và đọc tới <code>EAGAIN</code>. nginx dùng đúng cặp này. Thử tắt "đọc tới
            EAGAIN" để thấy chuyện gì xảy ra nếu quên.
          </p>
        ) : (
          <p>
            Level-triggered báo <b>chừng nào</b> fd còn dữ liệu. Kết hợp với đọc tới <code>EAGAIN</code> là cách an toàn, dễ đúng. Thử đổi
            sang edge-triggered và tắt "đọc tới EAGAIN" để thấy cái bẫy kinh điển.
          </p>
        ),
        code: 'kernel.txt:9-10',
        log: log.ok(edge ? 'ET + drain: đúng' : 'LT + drain: đúng'),
      },
      () => {
        s.active = ['user'];
      },
    );
  } else if (!edge) {
    r.step(
      {
        title: 'LT: fd 5 vẫn còn dữ liệu → kernel đặt lại vào ready',
        note: (
          <p>
            Level-triggered nghĩa là "báo <b>chừng nào</b> fd còn đọc được". Sau khi trả fd 5 ra, kernel thấy recv buffer vẫn còn 2 KB nên
            đặt fd 5 <b>trở lại</b> ready list. <code>epoll_wait</code> tiếp theo trả về fd 5 ngay, không ngủ.
          </p>
        ),
        code: 'kernel.txt:9',
        log: log.os('LT: fd 5 còn 2 KB → ready = [5]'),
      },
      () => {
        s.ready = [5];
        s.phase = 'wait';
        s.waits += 1;
        s.loop = { text: 'main · epoll_wait()', tone: 'ok' };
        s.evs = [];
        s.active = ['ready'];
      },
    );
    r.step(
      {
        title: 'on_data(5) lần 2: đọc nốt 2 KB, trả lời A',
        note: (
          <p>
            Callback chạy lại, đọc 2 KB còn lại, request đủ, trả lời A. LT <b>tha thứ</b> cho code chỉ đọc một lần: cái giá chỉ là thêm một
            vòng <code>epoll_wait</code>. Đó là lý do LT là mặc định và dễ dùng hơn.
          </p>
        ),
        code: 'reactor:@read,@drain,@reply',
        log: [log.os('epoll_wait = 1 → [fd 5]'), log.os('read(5) = 2048'), log.app('reply(A)')],
      },
      () => {
        s.ready = [];
        s.returned += 1;
        s.evs = ['fd 5 · IN'];
        s.phase = 'cb';
        s.loop = { text: 'main · on_data(5)', tone: 'ok' };
        setBuf(5, 'trống', false);
        s.clients.A = { text: 'nhận phản hồi', tone: 'ok', on: true };
        s.active = ['user', 'A'];
      },
    );
  } else {
    r.step(
      {
        title: 'ET: không có dữ liệu MỚI → không báo, thread ngủ',
        note: (
          <p>
            Edge-triggered chỉ báo khi có <b>dữ liệu mới tới</b> (một "cạnh" từ không có sang có). Sau lần báo trước, không có byte mới nào
            tới fd 5, nên kernel <b>không</b> đặt nó lại vào ready list. <code>epoll_wait</code> ngủ, dù 2 KB vẫn nằm chờ trong buffer.
          </p>
        ),
        code: 'kernel.txt:10',
        log: log.warn('ET: không có cạnh mới, fd 5 không được báo'),
      },
      () => {
        sleep();
        s.waits += 1;
        s.active = ['ready'];
      },
    );
    r.step(
      {
        title: 'Bug: request của A bị treo',
        note: (
          <>
            <p>
              A đã gửi đủ 6 KB và đang chờ phản hồi. Server có đủ dữ liệu trong kernel nhưng không biết, vì sẽ không có sự kiện nào nữa. A chờ
              tới khi timeout, hoặc tới khi tình cờ gửi thêm byte mới. Lỗi kiểu này chỉ hiện ra với request lớn, nên rất hay lọt qua test.
            </p>
            <p>
              Cách sửa: với ET, <b>luôn đọc (và ghi) tới khi gặp EAGAIN</b>. Bật "Đọc tới EAGAIN" trong Inputs để xem.
            </p>
          </>
        ),
        code: 'reactor:@drain',
        log: log.warn('A treo: 2 KB kẹt trong recv buffer fd 5'),
      },
      () => {
        s.clients.A = { text: 'treo… timeout', tone: 'danger', on: true };
        s.active = ['A'];
      },
    );
  }

  /* ---------- 5. Chi phí & tổng kết ---------- */
  r.step(
    {
      title: `So sánh chi phí: poll vs epoll với ${TOTAL.toLocaleString('vi-VN')} kết nối`,
      note: (
        <>
          <p>
            Trong bài này thread thức dậy <b>{r.state.waits}</b> lần (lần cuối có thể đang ngủ) và epoll trả về tổng cộng{' '}
            <b>{r.state.returned}</b> fd. Nếu dùng poll, mỗi lần gọi kernel phải kiểm tra đủ {TOTAL.toLocaleString('vi-VN')} fd.
          </p>
          <p>
            Khi phần lớn kết nối im lặng (điển hình với websocket, keep-alive, long polling), epoll nhanh hơn hàng nghìn lần. Khi gần như
            mọi kết nối đều bận liên tục, khoảng cách thu hẹp lại.
          </p>
        </>
      ),
      code: 'kernel.txt:8',
      log: log.ok(`epoll: ${r.state.returned} fd · poll: ${(r.state.waits * TOTAL).toLocaleString('vi-VN')} lần kiểm tra`),
    },
    () => {
      s.active = ['cost'];
    },
  );

  r.step(
    {
      title: 'Ngôn ngữ thật: bạn chỉ viết phần xử lý',
      note: (
        <p>
          Runtime giữ vòng <code>for(;;) epoll_wait</code>, tự <code>accept</code>, tự <code>epoll_ctl</code>, tự <code>read</code>:
          libuv trong Node (bạn viết callback <code>"data"</code>), netpoller trong Go (goroutine trông như chặn ở <code>Read</code>),
          Netty trong Java, SocketAsyncEngine trong .NET, mio trong tokio (Rust). nginx, Redis cũng xây trên cùng cơ chế. Trên macOS/BSD
          là <code>kqueue</code>, Windows là IOCP.
        </p>
      ),
      code: 'server:@accept,@data,@write,@listen',
      log: log.app('runtime (libuv/netpoller/Netty/tokio) → epoll'),
    },
    () => {
      s.active = ['user'];
    },
  );

  r.step(
    {
      title: 'Tổng kết: đăng ký một lần, kernel gom sự kiện, một thread xử lý',
      note: (
        <>
          <p>
            <b>epoll_ctl</b> đăng ký fd một lần vào interest list. <b>Ngắt NIC</b> → kernel → callback điền ready list. <b>epoll_wait</b>{' '}
            chỉ trả về các fd sẵn sàng. Event loop một thread lần lượt chạy callback, nên callback phải ngắn và không bao giờ chặn.
          </p>
          <p>
            Thử đổi <b>Chế độ kích hoạt</b> và <b>Đọc tới EAGAIN</b> trong Inputs: tổ hợp edge-triggered + không đọc hết sẽ làm request của A
            treo.
          </p>
        </>
      ),
      code: 'reactor:@loop,@wait,@iter,@dispatch',
      log: log.ok(`${modeName}${drain ? ' + đọc tới EAGAIN' : ''}`),
    },
    () => {
      s.active = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CLIENT_Y: Record<CId, number> = { A: 160, B: 222, C: 284 };
const CLIENT_TONE: Record<CId, Tone> = { A: 'app', B: 'dns', C: 'hw' };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const a = s.active;
  const edge = String(inputs.trigger ?? 'level') === 'edge';
  const drain = Boolean(inputs.drain ?? false);
  const phases: { key: Phase; text: string; x: number }[] = [
    { key: 'wait', text: 'epoll_wait', x: 330 },
    { key: 'scan', text: 'lấy evs', x: 428 },
    { key: 'cb', text: 'callback', x: 516 },
  ];
  const pollChecks = s.waits * TOTAL;
  const epollFd = Math.max(s.returned, 0);

  return (
    <Stage label="epoll và event loop">
      {/* User space */}
      <Box x={20} y={16} w={600} h={130} title="User space · 1 thread" sub="event loop" tone="app" active={a.includes('user')}>
        <Pill x={12} y={52} text={s.loop.text} tone={s.loop.tone} />
        <text x={12} y={104} className="box-sub">
          evs:
        </text>
        {s.evs.length === 0 && (
          <text x={48} y={104} className="box-sub">
            (trống)
          </text>
        )}
        {s.evs.map((e, i) => (
          <Pill key={e} x={48 + i * 96} y={90} text={e} tone="ok" />
        ))}
      </Box>
      {phases.map((p) => {
        const on = s.phase === p.key;
        return (
          <g key={p.key} className={`tone-${on ? 'app' : 'muted'}`}>
            <rect
              x={p.x}
              y={50}
              width={80}
              height={30}
              rx={8}
              style={{ fill: on ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeWidth: on ? 2.5 : 1.2 }}
            />
            <text x={p.x + 40} y={70} textAnchor="middle" fontSize={11} fontWeight={on ? 700 : 400} className="mono">
              {p.text}
            </text>
          </g>
        );
      })}
      <Wire from={[410, 65]} to={[428, 65]} arrow="end" tone="app" />
      <Wire from={[508, 65]} to={[516, 65]} arrow="end" tone="app" />
      <Wire from={[556, 82]} to={[370, 82]} arrow="end" tone="app" bend={-22} />

      {/* Kernel */}
      <Box x={190} y={160} w={430} h={364} title="Kernel" sub={s.hasEp ? 'eventpoll · epfd 4' : '(chưa có epoll)'} tone="kernel" />
      {s.hasEp && (
        <>
          <Html x={204} y={210} w={204} h={200}>
            <MiniTable
              title="Interest list"
              tone="kernel"
              head={['fd', 'canh']}
              rows={[
                ...s.interest.map((x) => [`${x.fd} (${WHO[x.fd]})`, x.ev]),
                ...(s.idle ? [[`+ ${IDLE.toLocaleString('vi-VN')} fd`, 'im lặng']] : []),
              ]}
              highlight={a.includes('interest') ? s.interest.map((_, i) => i) : []}
              empty="(chưa canh fd nào)"
            />
          </Html>
          <Slots
            x={424}
            y={232}
            label="Ready list"
            capacity={3}
            slotW={56}
            tone={a.includes('ready') ? 'ok' : 'kernel'}
            items={s.ready.map((fd) => ({ id: `r${fd}`, text: `fd ${fd}`, tone: 'ok' }))}
          />
          <Html x={420} y={282} w={188} h={130}>
            <div className="minitable tone-kernel" style={{ padding: '4px 8px' }}>
              <div style={{ fontSize: 12.5, marginBottom: 2 }}>recv buffer</div>
              {s.bufs.length === 0 && <div style={{ color: 'var(--muted)', fontSize: 12 }}>(chưa có kết nối)</div>}
              {s.bufs.map((b) => (
                <div key={b.fd} style={{ display: 'flex', gap: 8, fontSize: 12, fontFamily: 'var(--mono)', lineHeight: 1.7 }}>
                  <span style={{ minWidth: 34 }}>fd {b.fd}</span>
                  <span style={{ color: b.hot ? 'var(--c-ok)' : b.text === 'trống' ? 'var(--muted)' : 'var(--c-danger)', fontWeight: b.hot ? 700 : 400 }}>
                    {b.text}
                  </span>
                </div>
              ))}
            </div>
          </Html>
        </>
      )}
      <Label x={204} y={440} size={11} tone="muted" mono>
        NIC ngắt → TCP → recv buffer → callback
      </Label>
      <Label x={204} y={458} size={11} tone="muted" mono>
        → nối fd vào ready list → đánh thức epoll_wait
      </Label>
      <Label x={204} y={494} size={12} tone={edge ? 'danger' : 'kernel'} mono>
        {edge ? 'EPOLLET: chỉ báo khi có dữ liệu MỚI' : 'LT: báo chừng nào fd còn dữ liệu'}
      </Label>
      <Label x={204} y={512} size={12} tone="muted" mono>
        {drain ? 'callback đọc tới EAGAIN' : 'callback chỉ read() 1 lần (4 KB)'}
      </Label>

      {/* Clients + NIC */}
      {(['A', 'B', 'C'] as CId[]).map((c) => {
        const y = CLIENT_Y[c];
        const st = s.clients[c];
        return (
          <g key={c} opacity={st.on ? 1 : 0.55}>
            <Box x={20} y={y} w={150} h={54} title={`Client ${c} · fd ${FD[c]}`} tone={CLIENT_TONE[c]} active={a.includes(c)} />
            <Pill x={32} y={y + 28} text={st.text} tone={st.tone} />
            <Wire from={[170, y + 27]} to={[181, y + 27]} tone="net" active={a.includes(c)} />
          </g>
        );
      })}
      <Box x={20} y={346} w={150} h={54} title={`+ ${IDLE.toLocaleString('vi-VN')} client`} sub="im lặng" tone="muted" dashed />
      <Box x={20} y={414} w={150} h={106} title="NIC" sub="ngắt (interrupt)" tone="hw" active={s.nic} />
      <Wire from={[181, 187]} to={[181, 440]} tone="net" active={s.nic} />
      <Wire from={[181, 440]} to={[170, 440]} tone="net" arrow="end" active={s.nic} />
      <Wire from={[170, 500]} to={[190, 500]} tone="hw" arrow="end" active={s.nic} />
      {s.pkt && <Packet key={s.pkt.key} x={95} y={488} layers={s.pkt.layers} />}

      {/* Chi phí */}
      <Html x={636} y={16} w={304} h={508}>
        <div className="minitable tone-app" style={{ padding: '8px 12px', outline: a.includes('cost') ? '2px solid var(--c-app)' : 'none' }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>Chi phí khi có {TOTAL.toLocaleString('vi-VN')} kết nối</div>
          <Row k="Lần gọi epoll_wait" v={String(s.waits)} />
          <Row k="fd epoll trả về (tổng)" v={String(epollFd)} />
          <div style={{ margin: '12px 0 4px', fontSize: 12.5 }}>Số fd kernel phải xem xét</div>
          <Bar label="poll" value={pollChecks} max={Math.max(pollChecks, 1)} tone="danger" />
          <Bar label="epoll" value={epollFd} max={Math.max(pollChecks, 1)} tone="ok" />
          <div style={{ color: 'var(--muted)', fontSize: 12, marginTop: 8, lineHeight: 1.5 }}>
            poll: mỗi lần gọi chép và quét đủ {TOTAL.toLocaleString('vi-VN')} fd.
            <br />
            epoll: chỉ chạm các fd trong ready list.
          </div>
          <div style={{ fontWeight: 600, margin: '14px 0 4px' }}>Cấu hình</div>
          <Row k="Chế độ" v={edge ? 'edge (ET)' : 'level (LT)'} />
          <Row k="Đọc tới EAGAIN" v={drain ? 'có' : 'không'} />
          <div style={{ fontWeight: 600, margin: '14px 0 4px' }}>Độ phức tạp mỗi lần chờ</div>
          <Row k="select / poll" v="O(số kết nối)" />
          <Row k="epoll_wait" v="O(số sẵn sàng)" />
          <Row k="epoll_ctl" v="O(log n), 1 lần" />
        </div>
      </Html>
    </Stage>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, lineHeight: 1.7 }}>
      <span style={{ color: 'var(--muted)' }}>{k}</span>
      <b style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>{v}</b>
    </div>
  );
}

function Bar({ label, value, max, tone }: { label: string; value: number; max: number; tone: Tone }) {
  const pct = value === 0 ? 0 : Math.max(1.5, (value / max) * 100);
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '3px 0' }}>
      <span style={{ width: 40, fontSize: 12, fontFamily: 'var(--mono)' }}>{label}</span>
      <div style={{ flex: 1, height: 12, borderRadius: 4, background: 'var(--panel-2)' }}>
        <div style={{ width: `${pct}%`, height: '100%', borderRadius: 4, background: `var(--c-${tone})`, transition: 'width .4s' }} />
      </div>
      <b style={{ width: 62, textAlign: 'right', fontSize: 12, fontFamily: 'var(--mono)' }}>{value.toLocaleString('vi-VN')}</b>
    </div>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần epoll?</h2>
      <p>
        Một server realtime có thể giữ 10.000–1.000.000 kết nối, phần lớn im lặng. <code>select</code>/<code>poll</code> bắt kernel quét
        toàn bộ danh sách mỗi lần gọi: chi phí tỉ lệ với số kết nối, kể cả khi chỉ một kết nối có dữ liệu. epoll (Linux 2.6, 2002) đổi
        cách làm: đăng ký một lần, kernel tự ghi lại sự kiện khi nó xảy ra, và <code>epoll_wait</code> chỉ trả về những fd sẵn sàng.
      </p>

      <h2>Cách hoạt động</h2>
      <table>
        <thead>
          <tr>
            <th>Lời gọi</th>
            <th>Việc của kernel</th>
            <th>Chi phí</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>epoll_create1</code>
            </td>
            <td>Tạo eventpoll: interest list (cây đỏ-đen) + ready list</td>
            <td>1 lần</td>
          </tr>
          <tr>
            <td>
              <code>epoll_ctl(ADD/MOD/DEL)</code>
            </td>
            <td>Thêm/sửa/xoá fd trong interest list, móc callback vào socket</td>
            <td>O(log n), mỗi fd 1 lần</td>
          </tr>
          <tr>
            <td>(gói tin tới)</td>
            <td>Ngắt NIC → TCP → recv buffer → callback nối fd vào ready list</td>
            <td>O(1) mỗi sự kiện</td>
          </tr>
          <tr>
            <td>
              <code>epoll_wait</code>
            </td>
            <td>Ready list rỗng thì ngủ; có thì chép ra mảng và trả về</td>
            <td>O(số fd sẵn sàng)</td>
          </tr>
        </tbody>
      </table>

      <h2>Event loop</h2>
      <pre>
        <code>{`for (;;) {
  n = epoll_wait(...)           // 1. chờ sự kiện
  for each event in evs[0..n]:  // 2. lấy sự kiện
    callback_of(event.fd)()     // 3. dispatch: chạy callback, KHÔNG được chặn
}`}</code>
      </pre>
      <p>
        Một thread, không khoá, không context switch giữa các kết nối. Đổi lại: callback nào chạy lâu thì mọi kết nối khác đứng chờ. Việc
        nặng CPU phải đẩy sang worker thread / tiến trình khác (Node: <code>worker_threads</code>; nginx: nhiều worker process, mỗi
        process một event loop).
      </p>

      <h2>Level-triggered vs edge-triggered</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Level-triggered (mặc định)</th>
            <th>Edge-triggered (EPOLLET)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Báo khi nào</td>
            <td>Chừng nào fd còn đọc được</td>
            <td>Khi có dữ liệu mới tới (chuyển trạng thái)</td>
          </tr>
          <tr>
            <td>Đọc thiếu thì sao</td>
            <td>Lần epoll_wait sau báo lại</td>
            <td>Không báo lại → kết nối treo</td>
          </tr>
          <tr>
            <td>Yêu cầu</td>
            <td>Không bắt buộc gì</td>
            <td>Socket non-blocking, đọc/ghi tới EAGAIN</td>
          </tr>
          <tr>
            <td>Ai dùng</td>
            <td>Phần lớn thư viện, Redis, libuv (Node.js)</td>
            <td>nginx, nhiều server hiệu năng cao</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>ET mà chỉ đọc một lần: request lớn bị treo (thử trong mô phỏng).</li>
        <li>
          Đăng ký <code>EPOLLOUT</code> ở chế độ LT và quên gỡ khi đã ghi xong: send buffer luôn trống nên epoll_wait trả về liên tục, CPU
          100%.
        </li>
        <li>Gọi hàm đồng bộ chặn (đọc file, DNS đồng bộ, query DB driver blocking) trong callback: cả server đứng.</li>
        <li>
          <code>close(fd)</code> tự gỡ fd khỏi epoll, nhưng chỉ khi không còn bản sao nào của fd (sau <code>dup</code>/<code>fork</code>).
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Node.js đang chờ trong epoll (libuv có thể gọi epoll_pwait)
strace -f -e trace=epoll_wait,epoll_pwait,epoll_ctl,accept4,read,write node server.js

# Đếm syscall: thread event loop nên gần như chỉ có epoll + read/write
strace -c -f -p <pid>

# Các fd mà một epoll instance đang canh
cat /proc/<pid>/fdinfo/<epfd>

# Đo độ trễ event loop trong Node (bị chặn bao lâu)
node -e "const {monitorEventLoopDelay}=require('perf_hooks');const h=monitorEventLoopDelay();h.enable();setTimeout(()=>console.log(h.max/1e6,'ms'),5000)"

# Số kết nối mà một tiến trình đang giữ
ss -tnp | grep -c 'pid=<pid>,'`}</code>
      </pre>

      <h2>Góc senior: những chỗ event loop hay gãy</h2>
      <ul>
        <li>
          <b>Thread pool ẩn của libuv</b>: epoll không dùng được cho file thường (luôn "sẵn sàng"), nên Node chạy <code>fs.*</code>,{' '}
          <code>dns.lookup</code> (getaddrinfo), <code>crypto.pbkdf2</code>, <code>zlib</code> trên một pool mặc định <b>4 thread</b>, chỉnh bằng
          biến môi trường <code>UV_THREADPOOL_SIZE</code>. Nhiều request cùng hash mật khẩu hoặc tra DNS sẽ xếp hàng ở pool này dù event loop rảnh.
        </li>
        <li>
          <b>Thundering herd</b>: nhiều tiến trình cùng <code>epoll_wait</code> trên một socket LISTEN thì một kết nối mới có thể đánh thức
          tất cả, chỉ một accept được. Chữa: <code>EPOLLEXCLUSIVE</code> (Linux 4.5), mỗi worker một socket với <code>SO_REUSEPORT</code>{' '}
          (nginx <code>listen … reuseport</code>), hoặc một tiến trình accept rồi chia (Node <code>cluster</code> mặc định round-robin, trừ
          Windows).
        </li>
        <li>
          <b>Ghi cũng cần backpressure</b>: chỉ đăng ký <code>EPOLLOUT</code> khi <code>write()</code> trả <code>EAGAIN</code> (send buffer
          đầy), ghi nốt khi được báo, rồi gỡ đi. Không thì dữ liệu dồn trong RAM của app khi client đọc chậm.
        </li>
        <li>
          <b>Công bằng</b>: ET + "đọc tới EAGAIN" với một client gửi liên tục có thể giữ vòng lặp mãi ở một fd. Server có thể giới hạn số byte
          mỗi lượt, nhưng phải giữ fd chưa đọc hết trong ready queue của ứng dụng và tự xử lý tiếp ở lượt sau. Chỉ chờ sự kiện mới sau khi
          đã gặp EAGAIN; bỏ fd khỏi lịch xử lý sớm có thể làm kết nối treo dù buffer còn dữ liệu.
        </li>
        <li>
          <b>Nhiều thread cùng một epoll</b>: dùng <code>EPOLLONESHOT</code> để một fd chỉ được giao cho một thread tại một thời điểm, xử lý
          xong mới <code>epoll_ctl(MOD)</code> bật lại. <code>EPOLLRDHUP</code> báo bên kia đã đóng hướng gửi.
        </li>
        <li>
          <b>Bước tiếp theo: io_uring</b> (Linux 5.1+): mô hình <i>hoàn tất</i> (kernel làm xong I/O rồi báo) thay vì <i>sẵn sàng</i> (báo rồi
          bạn tự gọi read), giảm số system call. IOCP của Windows cũng theo kiểu hoàn tất.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Vì sao epoll cho phép một thread phục vụ hàng nghìn kết nối?</b> Interest list nằm sẵn trong kernel, callback trên mỗi socket tự
          đưa fd vào ready list khi có dữ liệu, và <code>epoll_wait</code> chỉ trả về các fd sẵn sàng: chi phí theo số sự kiện, không theo số
          kết nối. Kết nối im lặng chỉ tốn bộ nhớ.
        </li>
        <li>
          <b>LT và ET khác nhau thế nào? Khi nào dùng ET?</b> LT báo lại chừng nào còn dữ liệu, dễ đúng. ET chỉ báo khi có dữ liệu mới, ít lần
          thức dậy hơn nhưng bắt buộc non-blocking và đọc/ghi tới <code>EAGAIN</code>.
        </li>
        <li>
          <b>Vì sao một vòng lặp CPU nặng trong handler Node làm mọi request chậm?</b> Callback chạy tuần tự trên một thread; trong lúc nó chạy,
          không ai gọi <code>epoll_wait</code>. Đẩy việc nặng sang <code>worker_threads</code> hoặc service khác.
        </li>
        <li>
          <b>Redis chạy một thread sao vẫn nhanh?</b> Mọi lệnh làm việc trên RAM và rất ngắn, event loop epoll lo I/O mạng, không có khoá. Lệnh
          chậm (<code>KEYS *</code>) chặn mọi client.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'event-loop',
  section: 'net',
  order: 162,
  stage: 6,
  level: 'Junior',
  title: 'epoll & event loop',
  short: 'epoll & event loop',
  summary: 'Một thread phục vụ hàng nghìn kết nối: epoll chỉ trả về những socket đã sẵn sàng, event loop lần lượt xử lý callback.',
  code: [
    { name: 'reactor', lang: 'go', source: '', variants: REACTOR, caption: 'Event loop với epoll: đây là thứ nằm dưới Node, nginx, Redis' },
    { name: 'kernel.txt', lang: 'text', source: KERNEL_TXT, caption: 'Kernel làm gì bên trong epoll (giả mã)' },
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Ngôn ngữ thật: runtime lo epoll, bạn chỉ viết phần xử lý' },
  ],
  inputs: [
    {
      key: 'trigger',
      label: 'Chế độ kích hoạt',
      type: 'select',
      options: [
        { value: 'level', label: 'Level-triggered (mặc định)' },
        { value: 'edge', label: 'Edge-triggered (EPOLLET)' },
      ],
    },
    { key: 'drain', label: 'Callback đọc tới EAGAIN', type: 'toggle', hint: 'Tắt: mỗi callback chỉ read() 1 lần (4 KB)' },
  ],
  defaults: { trigger: 'level', drain: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Event loop (user space)' },
    { tone: 'kernel', label: 'Kernel / epoll' },
    { tone: 'ok', label: 'fd sẵn sàng' },
    { tone: 'hw', label: 'NIC / ngắt' },
    { tone: 'danger', label: 'Đang ngủ / lỗi' },
  ],
};

export default lesson;
