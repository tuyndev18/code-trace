import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Slots, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type CId = 'A' | 'B' | 'C';

interface Client {
  id: CId;
  on: boolean;
  port: string;
  call: string;
  callTone: Tone;
  sock: string;
}

interface FdRow {
  fd: number;
  obj: string;
  st: string;
}

interface Pkt {
  key: string;
  at: CId | 'srv';
  slot: number;
  layers: PacketLayer[];
  caption?: string;
}

interface S {
  fds: FdRow[];
  hl: number[];
  queues: boolean;
  synQ: CId[];
  accQ: CId[];
  main: { text: string; tone: Tone };
  threads: { id: string; text: string; tone: Tone }[];
  clients: Client[];
  pkts: Pkt[];
  active: string[];
}

const SRV_IP = '10.0.0.5';
const INFO: Record<CId, { ip: string; port: string; msg: string; tone: Tone }> = {
  A: { ip: '10.0.0.21', port: '51234', msg: 'hi', tone: 'app' },
  B: { ip: '10.0.0.22', port: '40112', msg: 'yo', tone: 'dns' },
  C: { ip: '10.0.0.23', port: '59870', msg: 'ok', tone: 'hw' },
};

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'server.go',
    source: `// server.go: echo server, mỗi kết nối một goroutine (bỏ qua kiểm tra lỗi)
package main

import "net"

func handle(conn net.Conn) {
	defer conn.Close() // close(): trả số fd về bảng «close»
	buf := make([]byte, 1024)
	n, _ := conn.Read(buf) // read(): chờ tới khi có dữ liệu «read»
	conn.Write(buf[:n])    // write(): gửi trả y nguyên «write»
}

func main() { «main»
	// net.Listen gói cả 3 system call: socket() = 3, bind(:8080), listen(fd, somaxconn)
	ln, _ := net.Listen("tcp", ":8080") «socket,bind,listen»
	for {
		conn, _ := ln.Accept() // accept(): chờ tới khi có kết nối «accept»
		go handle(conn)        // goroutine rẻ, runtime ghép lên vài OS thread «spawn»
	}
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: echo server. Node chỉ có 1 thread + event loop (libuv, epoll),
// nên "mỗi kết nối" là một callback chứ không phải một thread.
import net from "node:net";

function handle(sock: net.Socket) { // libuv gọi hàm này cho mỗi kết nối «spawn»
  sock.once("data", (buf) => { // read(): libuv đọc khi epoll báo có dữ liệu «read»
    sock.write(buf);           // write(): gửi trả y nguyên «write»
    sock.end();                // gửi FIN rồi close(): trả fd về bảng «close»
  });
}

const server = net.createServer(handle); // mỗi accept() → handle(sock) «main,accept»
// listen() gói cả 3 system call: socket() = 3, bind(0.0.0.0:8080), listen(fd, 128)
server.listen(8080, "0.0.0.0", 128); «socket,bind,listen»
`,
  },
  java: {
    file: 'EchoServer.java',
    source: `// EchoServer.java: echo server, mỗi kết nối một thread (bỏ qua xử lý lỗi)
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.ByteBuffer;
import java.nio.channels.*;

public class EchoServer {
  static void handle(SocketChannel ch) {
    try (ch) { // ra khỏi khối → close(): trả số fd về bảng «close»
      var buf = ByteBuffer.allocate(1024);
      ch.read(buf);          // read(): ngủ tới khi có dữ liệu «read»
      ch.write(buf.flip());  // write(): gửi trả y nguyên «write»
    } catch (IOException e) {}
  }

  public static void main(String[] args) throws IOException { «main»
    var lfd = ServerSocketChannel.open();          // socket() = 3 «socket»
    lfd.bind(new InetSocketAddress(8080), 128);    // bind(:8080) rồi listen(fd, 128) «bind,listen»
    while (true) {
      SocketChannel ch = lfd.accept();             // accept(): ngủ tới khi có kết nối «accept»
      new Thread(() -> handle(ch)).start();        // pthread_create → clone() «spawn»
    }
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: echo server, mỗi kết nối một thread (bỏ qua xử lý lỗi)
using System.Net;
using System.Net.Sockets;

var lfd = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp); // socket() = 3 «main,socket»
lfd.Bind(new IPEndPoint(IPAddress.Any, 8080)); // bind(:8080) «bind»
lfd.Listen(128);                               // listen(fd, 128) «listen»
while (true)
{
    Socket c = lfd.Accept();             // accept(): ngủ tới khi có kết nối «accept»
    new Thread(() => Handle(c)).Start(); // pthread_create → clone() «spawn»
}

static void Handle(Socket c)
{
    using (c) // ra khỏi khối → close(): trả số fd về bảng «close»
    {
        var buf = new byte[1024];
        int n = c.Receive(buf);           // read(): ngủ tới khi có dữ liệu «read»
        c.Send(buf, n, SocketFlags.None); // write(): gửi trả y nguyên «write»
    }
}
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: echo server, mỗi kết nối một thread (socket2 để thấy từng system call)
use socket2::{Domain, Socket, Type};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::thread;

fn handle(mut c: TcpStream) {
    let mut buf = [0u8; 1024];
    let n = c.read(&mut buf).unwrap_or(0); // read(): ngủ tới khi có dữ liệu «read»
    let _ = c.write_all(&buf[..n]);        // write(): gửi trả y nguyên «write»
} // c bị drop → close(): trả số fd về bảng «close»

fn main() -> std::io::Result<()> { «main»
    let lfd = Socket::new(Domain::IPV4, Type::STREAM, None)?; // socket() = 3 «socket»
    let addr: SocketAddr = "0.0.0.0:8080".parse().unwrap();
    lfd.bind(&addr.into())?; // bind(:8080) «bind»
    lfd.listen(128)?;        // listen(fd, 128) «listen»
    let listener: TcpListener = lfd.into();
    for c in listener.incoming() { // accept(): ngủ tới khi có kết nối «accept»
        let c = c?;
        thread::spawn(move || handle(c)); // pthread_create → clone() «spawn»
    }
    Ok(())
}
`,
  },
};

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'client.go',
    source: `// client.go: chạy trên máy client, mỗi client là một tiến trình
package main

import "net"

func main() {
	// Dial = socket() = 3 rồi connect(): bắt tay 3 bước
	conn, _ := net.Dial("tcp", "10.0.0.5:8080") «socket,connect»
	conn.Write([]byte("hi")) // write() «write»
	buf := make([]byte, 64)
	n, _ := conn.Read(buf) // read(): nhận lại "hi" «read»
	println(string(buf[:n]))
	conn.Close() // close() «close»
}
`,
  },
  node: {
    file: 'client.ts',
    source: `// client.ts: chạy trên máy client, mỗi client là một tiến trình
import net from "node:net";

// connect = socket() = 3 rồi connect(): bắt tay 3 bước
const sock = net.connect(8080, "10.0.0.5"); «socket,connect»
sock.write("hi");            // write() ngay khi kết nối xong «write»
sock.once("data", (buf) => { // read(): nhận lại "hi" «read»
  console.log(buf.toString());
  sock.end();                // close() «close»
});
`,
  },
  java: {
    file: 'Client.java',
    source: `// Client.java: chạy trên máy client, mỗi client là một tiến trình
import java.net.InetSocketAddress;
import java.nio.ByteBuffer;
import java.nio.channels.SocketChannel;

public class Client {
  public static void main(String[] args) throws Exception {
    try (var ch = SocketChannel.open()) {                 // socket() = 3 «socket»
      ch.connect(new InetSocketAddress("10.0.0.5", 8080)); // bắt tay 3 bước «connect»
      ch.write(ByteBuffer.wrap("hi".getBytes()));         // write() «write»
      var buf = ByteBuffer.allocate(64);
      ch.read(buf);                                       // read(): nhận lại "hi" «read»
    } // ra khỏi khối → close() «close»
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: chạy trên máy client, mỗi client là một tiến trình
using System.Net.Sockets;
using System.Text;

using var s = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp); // socket() = 3 «socket»
s.Connect("10.0.0.5", 8080);           // bắt tay 3 bước «connect»
s.Send(Encoding.ASCII.GetBytes("hi")); // write() «write»
var buf = new byte[64];
int n = s.Receive(buf);                // read(): nhận lại "hi" «read»
Console.WriteLine(Encoding.ASCII.GetString(buf, 0, n));
// hết chương trình: using → close() «close»
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: chạy trên máy client, mỗi client là một tiến trình
use std::io::{Read, Write};
use std::net::TcpStream;

fn main() -> std::io::Result<()> {
    // connect = socket() = 3 rồi connect(): bắt tay 3 bước
    let mut s = TcpStream::connect("10.0.0.5:8080")?; «socket,connect»
    s.write_all(b"hi")?;       // write() «write»
    let mut buf = [0u8; 64];
    let n = s.read(&mut buf)?; // read(): nhận lại "hi" «read»
    println!("{}", String::from_utf8_lossy(&buf[..n]));
    Ok(())
} // s bị drop → close() «close»
`,
  },
};

const short = (id: CId) => `.${INFO[id].ip.split('.')[3]}:${INFO[id].port}`;

function build(inputs: Record<string, unknown>) {
  const n = Math.min(3, Math.max(1, Number(inputs.clients ?? 2)));
  const ids = (['A', 'B', 'C'] as CId[]).slice(0, n);
  const others = ids.slice(1);

  const r = recorder<S>({
    fds: [
      { fd: 0, obj: 'terminal (stdin)', st: '' },
      { fd: 1, obj: 'terminal (stdout)', st: '' },
      { fd: 2, obj: 'terminal (stderr)', st: '' },
    ],
    hl: [],
    queues: false,
    synQ: [],
    accQ: [],
    main: { text: 'main · đang chạy', tone: 'ok' },
    threads: [],
    clients: ids.map((id) => ({ id, on: false, port: '', call: 'chưa chạy', callTone: 'muted', sock: '(chưa có)' })),
    pkts: [],
    active: ['user'],
  });
  const s = r.state;
  const cl = (id: CId) => s.clients.find((c) => c.id === id)!;
  const setFd = (fd: number, obj: string, st: string) => {
    const row = s.fds.find((f) => f.fd === fd);
    if (row) {
      row.obj = obj;
      row.st = st;
    } else {
      s.fds.push({ fd, obj, st });
      s.fds.sort((a, b) => a.fd - b.fd);
    }
  };
  const fdOf: Partial<Record<CId, number>> = {};
  const list = (xs: CId[]) => xs.join(' và ');

  /* ---------- 1. Server chuẩn bị ---------- */
  r.step({
    title: 'Tiến trình server vừa khởi động',
    note: (
      <>
        <p>
          Bạn chạy <code>./server</code>. Kernel tạo tiến trình (pid 812) và kèm theo một <b>bảng file descriptor</b> riêng cho nó. Bảng
          này nằm trong kernel, code của bạn chỉ thấy các <b>con số</b>: 0, 1, 2…
        </p>
        <p>
          Mọi tiến trình sinh ra đều đã có sẵn 3 fd: <code>0</code> stdin, <code>1</code> stdout, <code>2</code> stderr. Trong Unix,
          "mọi thứ là file": terminal, file trên đĩa, pipe, và lát nữa là <b>socket</b>, đều được truy cập qua fd và cùng dùng{' '}
          <code>read()</code>/<code>write()</code>.
        </p>
      </>
    ),
    code: 'server:@main',
    log: log.os('execve("./server") → pid 812, fd 0,1,2 có sẵn'),
  });

  r.step(
    {
      title: 'socket(): xin kernel một socket, nhận về fd 3',
      note: (
        <>
          <p>
            <code>socket(AF_INET, SOCK_STREAM, 0)</code> là system call: CPU vào kernel, kernel tạo một <b>đối tượng socket</b> (có
            trạng thái TCP, send buffer, recv buffer…) rồi gắn nó vào ô trống <b>nhỏ nhất</b> trong bảng fd. 0, 1, 2 đã có chủ nên nó là{' '}
            <code>3</code>.
          </p>
          <p>
            Socket lúc này chưa có địa chỉ, chưa nghe ai, chưa kết nối với ai. Nó chỉ là một "ống" rỗng mà kernel giữ hộ bạn.
          </p>
        </>
      ),
      code: 'server:@socket',
      log: log.os('socket(AF_INET, SOCK_STREAM, 0) = 3'),
    },
    () => {
      s.active = ['kernel'];
      setFd(3, 'socket (chưa gắn địa chỉ)', 'CLOSED');
      s.hl = [3];
      s.main = { text: 'main · socket() = 3', tone: 'ok' };
    },
  );

  r.step(
    {
      title: 'bind(): gắn socket vào cổng 8080',
      note: (
        <>
          <p>
            <code>bind()</code> nói với kernel: "gói TCP nào tới cổng <b>8080</b> trên bất kỳ IP nào của máy này (
            <code>INADDR_ANY</code>, viết tắt <code>*</code>) thì thuộc về socket fd 3".
          </p>
          <p>
            Nếu đã có socket khác giữ <code>:8080</code>, <code>bind()</code> thất bại với <code>EADDRINUSE</code>. Đó là lỗi "Address
            already in use" quen thuộc khi bạn chạy server hai lần. Xem bài <a href="#/lesson/socket-port">Port & 5-tuple</a>.
          </p>
        </>
      ),
      code: 'server:@bind',
      log: log.os('bind(3, 0.0.0.0:8080) = 0'),
    },
    () => {
      setFd(3, 'socket *:8080', 'CLOSED');
      s.main = { text: 'main · bind() = 0', tone: 'ok' };
    },
  );

  r.step(
    {
      title: 'listen(): bật chế độ nghe, tạo 2 hàng đợi',
      note: (
        <>
          <p>
            <code>listen(lfd, 128)</code> chuyển socket sang <code>LISTEN</code>. Từ giờ kernel sẽ <b>tự</b> trả lời bắt tay TCP cho cổng
            8080, kể cả khi code của bạn đang bận việc khác. Kernel chuẩn bị hai hàng đợi:
          </p>
          <ul>
            <li>
              <b>SYN queue</b>: kết nối "nửa mở", đã nhận SYN, đã gửi SYN-ACK, đang chờ ACK cuối.
            </li>
            <li>
              <b>accept queue</b>: kết nối đã bắt tay xong, chờ code gọi <code>accept()</code> để nhận.
            </li>
          </ul>
          <p>
            Số <code>128</code> là <b>backlog</b>: độ dài tối đa của accept queue, bị cắt xuống <code>net.core.somaxconn</code> nếu lớn hơn
            (mặc định 4096 từ Linux 5.4, trước đó 128). SYN queue có giới hạn riêng (<code>tcp_max_syn_backlog</code>). Socket đang LISTEN
            không bao giờ dùng để gửi dữ liệu; nó chỉ là cửa đón khách.
          </p>
        </>
      ),
      code: 'server:@listen',
      log: log.os('listen(3, 128) = 0 → LISTEN *:8080'),
    },
    () => {
      setFd(3, 'socket *:8080', 'LISTEN');
      s.queues = true;
      s.main = { text: 'main · listen() = 0', tone: 'ok' };
    },
  );

  r.step(
    {
      title: 'accept(): chưa có ai, thread main đi ngủ',
      note: (
        <>
          <p>
            <code>accept(3)</code> lấy một kết nối từ <b>accept queue</b>. Hàng đợi đang rỗng nên kernel đặt thread main vào danh sách chờ
            của socket fd 3 và chuyển nó sang trạng thái <b>BLOCKED</b>. Nó không tốn chút CPU nào trong lúc chờ.
          </p>
          <p className="muted">
            Đây là "blocking I/O": lời gọi chỉ trả về khi có kết quả. Java, C#, Rust ở đây chặn thật. Go và Node để socket ở chế độ
            non-blocking: chỉ goroutine/callback chờ, còn runtime ngủ trong <code>epoll_wait</code> (bài{' '}
            <a href="#/lesson/io-models">Blocking vs select/poll</a>).
          </p>
        </>
      ),
      code: 'server:@accept',
      log: log.os('accept(3, …) → accept queue rỗng, thread main ngủ'),
    },
    () => {
      s.hl = [];
      s.main = { text: 'main · accept(3) ngủ', tone: 'danger' };
      s.active = ['user'];
    },
  );

  /* ---------- 2. Client A kết nối ---------- */
  r.step(
    {
      title: 'Client A: socket() cũng trả về fd 3',
      note: (
        <>
          <p>
            Trên máy <code>{INFO.A.ip}</code>, tiến trình client gọi <code>socket()</code> và cũng nhận được <code>3</code>. Không trùng gì
            cả: <b>mỗi tiến trình có bảng fd riêng</b>. Số 3 của client chỉ có nghĩa trong tiến trình client, giống như "phòng số 3" ở hai
            khách sạn khác nhau.
          </p>
        </>
      ),
      code: 'client:@socket',
      log: log.os('client A: socket() = 3'),
    },
    () => {
      const a = cl('A');
      a.on = true;
      a.call = 'socket() = 3';
      a.callTone = 'ok';
      a.sock = 'socket · CLOSED';
      s.active = ['A'];
    },
  );

  const handshake = (who: CId[], together: boolean) => {
    const pl = who.length > 1;
    r.step(
      {
        title: together ? `Client ${list(who)} gọi connect() gần như cùng lúc` : `Client ${who[0]}: connect() gửi SYN`,
        note: together ? (
          <>
            <p>
              {list(who)} chạy <code>socket()</code> rồi <code>connect()</code> gần như đồng thời. Kernel mỗi máy tự chọn một{' '}
              <b>cổng nguồn tạm</b> (ephemeral port) và gửi <b>SYN</b> tới <code>{SRV_IP}:8080</code>. Mỗi client có fd 3 của riêng nó.
            </p>
            <p>Mỗi tiến trình client bị chặn trong <code>connect()</code> cho tới khi bắt tay xong.</p>
          </>
        ) : (
          <>
            <p>
              <code>connect()</code> nhờ kernel máy A bắt tay với <code>{SRV_IP}:8080</code>. Kernel tự chọn một <b>cổng nguồn tạm</b>{' '}
              (ephemeral port) <code>{INFO.A.port}</code>, gửi gói <b>SYN</b> và socket chuyển sang <code>SYN_SENT</code>.
            </p>
            <p>
              Client không cần <code>bind()</code>: cổng phía client không quan trọng, chỉ cần không trùng, nên kernel chọn hộ.
            </p>
          </>
        ),
        code: 'client:@connect',
        log: who.map((id) => log.net(`client ${id}: SYN ${INFO[id].ip}:${INFO[id].port} → ${SRV_IP}:8080`)),
      },
      () => {
        s.pkts = who.map((id, i) => ({
          key: `${id}-hs`,
          at: id,
          slot: i,
          layers: ['TCP SYN'],
          caption: `:${INFO[id].port} → :8080`,
        }));
        for (const id of who) {
          const c = cl(id);
          c.on = true;
          c.port = INFO[id].port;
          c.call = 'connect() ngủ';
          c.callTone = 'danger';
          c.sock = 'socket · SYN_SENT';
        }
        s.active = [...who];
      },
    );

    r.step(
      {
        title: `SYN tới server: kernel ghi vào SYN queue`,
        note: (
          <>
            <p>
              Kernel server thấy SYN tới cổng 8080, nơi có socket đang <code>LISTEN</code>. Nó tạo {pl ? 'các' : 'một'} mục "nửa mở"
              trong <b>SYN queue</b> và tự gửi lại <b>SYN-ACK</b>.
            </p>
            <p>
              Thread main <b>vẫn đang ngủ</b>. Toàn bộ bắt tay là việc của kernel; code server không hề chạy dòng nào. (Chi tiết ở bài{' '}
              <a href="#/lesson/tcp-handshake">TCP handshake</a>.)
            </p>
          </>
        ),
        code: 'server:@accept',
        log: who.map((id) => log.os(`server kernel: SYN từ ${short(id)} → SYN queue, gửi SYN-ACK`)),
      },
      () => {
        s.pkts = who.map((id, i) => ({ key: `${id}-hs`, at: 'srv' as const, slot: i, layers: ['TCP SYN'] }));
        s.synQ.push(...who);
        s.active = ['kernel'];
      },
    );

    r.step(
      {
        title: `SYN-ACK về client: connect() trả về`,
        note: (
          <>
            <p>
              Kernel phía client nhận SYN-ACK, gửi <b>ACK</b> cuối cùng, socket thành <code>ESTABLISHED</code> và <code>connect()</code>{' '}
              trả về 0.
            </p>
            <p>
              Để ý: với client, kết nối <b>đã xong</b> dù server <b>chưa hề gọi accept()</b> cho nó. Nếu server bận, client vẫn kết nối
              được và có thể <code>write()</code> luôn; dữ liệu nằm chờ trong kernel server.
            </p>
          </>
        ),
        code: 'client:@connect',
        log: who.map((id) => log.net(`client ${id}: SYN-ACK → gửi ACK, ESTABLISHED`)),
      },
      () => {
        s.pkts = who.map((id, i) => ({ key: `${id}-hs`, at: id, slot: i, layers: ['TCP SYN-ACK'], caption: 'gửi lại ACK' }));
        for (const id of who) {
          const c = cl(id);
          c.call = 'connect() = 0';
          c.callTone = 'ok';
          c.sock = 'socket · ESTABLISHED';
        }
        s.active = [...who];
      },
    );

    r.step(
      {
        title: pl ? 'ACK tới: cả hai chuyển sang accept queue' : 'ACK tới: kết nối chuyển sang accept queue',
        note: (
          <>
            <p>
              ACK cuối cùng tới server. Bắt tay hoàn tất, kernel tạo <b>một socket mới</b> cho {pl ? 'mỗi' : ''} kết nối và chuyển nó từ
              SYN queue sang <b>accept queue</b>. Kernel đánh thức thread main đang ngủ trong <code>accept()</code>.
            </p>
            {pl ? (
              <p>
                Có <b>{who.length}</b> kết nối xếp hàng cùng lúc vì cả {who.length} bắt tay xong trước khi thread main kịp được lên CPU.
                Nếu hàng đợi chạm backlog (128), kernel bỏ SYN mới và bỏ cả ACK cuối của các kết nối đang bắt tay; client phải gửi lại nên
                thấy kết nối chậm thêm 1 s, 3 s… (xem tab Giải thích).
              </p>
            ) : (
              <p className="muted">accept queue chính là thứ mà tham số backlog giới hạn.</p>
            )}
          </>
        ),
        code: 'server:@accept',
        log: log.os(`server kernel: ${list(who)} → accept queue (${who.length}/128), đánh thức main`),
      },
      () => {
        s.pkts = who.map((id, i) => ({ key: `${id}-hs`, at: 'srv' as const, slot: i, layers: ['TCP ACK'] }));
        s.synQ = s.synQ.filter((x) => !who.includes(x));
        s.accQ.push(...who);
        s.main = { text: 'main · thức dậy (READY)', tone: 'kernel' };
        s.active = ['kernel'];
      },
    );
  };

  const acceptOne = (id: CId, fd: number, tid: string, last: boolean) => {
    r.step(
      {
        title: `accept() trả về fd ${fd}: socket mới cho client ${id}`,
        note: (
          <>
            <p>
              <code>accept(3)</code> lấy client {id} ra khỏi accept queue và gắn socket của kết nối này vào ô trống nhỏ nhất:{' '}
              <b>fd {fd}</b>. Đây là điểm hay nhầm nhất:
            </p>
            <ul>
              <li>
                <b>fd 3</b> (LISTEN) vẫn ở đó, tiếp tục đón khách mới.
              </li>
              <li>
                <b>fd {fd}</b> là một socket <i>khác</i>, chỉ dành cho cuộc nói chuyện với{' '}
                <code>
                  {INFO[id].ip}:{INFO[id].port}
                </code>
                . Mọi <code>read</code>/<code>write</code> với client {id} đi qua fd này.
              </li>
            </ul>
            <p>
              Ngay sau đó main tạo một thread mới (system call <code>clone</code>; Go là goroutine, Node là callback) giao fd {fd} cho{' '}
              <b>{tid}</b>. {tid} gọi <code>read({fd})</code>,
              chưa có dữ liệu nên {tid} ngủ.{' '}
              {last ? (
                <>
                  Main quay lại <code>accept()</code>; hàng đợi rỗng nên main ngủ tiếp.
                </>
              ) : (
                <>Main quay lại vòng lặp, accept queue vẫn còn người nên gọi accept() lần nữa ngay.</>
              )}
            </p>
          </>
        ),
        code: 'server:@accept,@spawn',
        log: [log.os(`accept(3) = ${fd}  ← ${INFO[id].ip}:${INFO[id].port}`), log.app(`thread mới → ${tid} lo fd ${fd}`)],
      },
      () => {
        s.accQ = s.accQ.filter((x) => x !== id);
        setFd(fd, `socket ⇄ ${short(id)}`, 'ESTABLISHED');
        s.hl = [fd];
        fdOf[id] = fd;
        s.threads.push({ id: tid, text: `${tid} · read(${fd}) ngủ`, tone: 'danger' });
        s.main = last ? { text: 'main · accept(3) ngủ', tone: 'danger' } : { text: 'main · accept(3) lần nữa', tone: 'ok' };
        s.pkts = s.pkts.filter((p) => !p.key.startsWith(id));
        s.active = ['user'];
      },
    );
  };

  handshake(['A'], false);
  acceptOne('A', 4, 'T1', true);

  if (others.length) {
    handshake(others, true);
    others.forEach((id, i) => acceptOne(id, 5 + i, `T${2 + i}`, i === others.length - 1));
  }

  /* ---------- 3. Trao đổi dữ liệu ---------- */
  const exchange = (who: CId[]) => {
    const pl = who.length > 1;
    const fds = who.map((id) => fdOf[id]!);
    const tids = who.map((id) => `T${fdOf[id]! - 3}`);
    r.step(
      {
        title: `Client ${list(who)}: write() gửi dữ liệu`,
        note: pl ? (
          <p>
            {list(who)} gửi <code>"{INFO[who[0]].msg}"</code> và <code>"{INFO[who[1]].msg}"</code>. Mỗi gói đi trên kết nối riêng của nó.
            <code> write()</code> trả về ngay khi kernel client đã chép dữ liệu vào send buffer, không chờ server nhận (bài{' '}
            <a href="#/lesson/socket-buffer">Buffer & framing</a>).
          </p>
        ) : (
          <p>
            Client A gọi <code>write(3, "hi", 2)</code>. Kernel client chép 2 byte vào <b>send buffer</b> rồi <code>write()</code> trả về
            2 ngay. Trả về thành công chỉ có nghĩa "kernel đã giữ dữ liệu", không có nghĩa server đã nhận. Kernel lo gửi đi và gửi lại nếu
            mất (bài <a href="#/lesson/socket-buffer">Buffer & framing</a>).
          </p>
        ),
        code: 'client:@write',
        log: who.map((id) => log.os(`client ${id}: write(3, "${INFO[id].msg}", 2) = 2`)),
      },
      () => {
        s.hl = [];
        s.pkts = who.map((id, i) => ({
          key: `${id}-data`,
          at: id,
          slot: i,
          layers: ['TCP', `"${INFO[id].msg}"`],
          caption: `:${INFO[id].port} → :8080`,
        }));
        for (const id of who) {
          const c = cl(id);
          c.call = 'write() = 2';
          c.callTone = 'ok';
        }
        s.active = [...who];
      },
    );

    r.step(
      {
        title: pl ? `Dữ liệu tới: kernel đánh thức ${tids.join(', ')}` : 'Dữ liệu tới: kernel đánh thức T1, read() trả về 2',
        note: pl ? (
          <>
            <p>
              Kernel server nhìn cổng và địa chỉ của từng gói để biết nó thuộc socket fd {fds.join(' hay fd ')}, chép vào recv buffer tương
              ứng và đánh thức <b>đúng</b> thread đang ngủ trên fd đó.
            </p>
            <p>
              {tids.join(' và ')} chạy <b>song song</b>, không ai phải chờ ai. Đó là lợi ích của mô hình một thread cho mỗi kết nối. Cái
              giá: mỗi thread tốn bộ nhớ stack và thời gian context switch (bài{' '}
              <a href="#/lesson/io-models">Blocking vs select/poll</a>).
            </p>
          </>
        ) : (
          <>
            <p>
              Gói tới máy server. Kernel dựa vào địa chỉ và cổng nguồn/đích để biết nó thuộc socket <b>fd 4</b> (không phải fd 3 đang
              LISTEN), chép 2 byte vào recv buffer của fd 4 và đánh thức T1.
            </p>
            <p>
              <code>read(4, buf, 1024)</code> trả về <b>2</b>: số byte thực sự đọc được, không phải 1024. Luôn dùng giá trị trả về này.
            </p>
          </>
        ),
        code: 'server:@read',
        log: who.map((id) => log.os(`read(${fdOf[id]}) = 2  "${INFO[id].msg}"`)),
      },
      () => {
        s.pkts = who.map((id, i) => ({ key: `${id}-data`, at: 'srv' as const, slot: i, layers: ['TCP', `"${INFO[id].msg}"`] }));
        s.hl = fds;
        for (const t of s.threads) {
          const k = tids.indexOf(t.id);
          if (k >= 0) {
            t.text = `${t.id} · read(${fds[k]}) = 2`;
            t.tone = 'ok';
          }
        }
        s.active = ['kernel', 'user'];
      },
    );

    r.step(
      {
        title: pl ? 'Echo: các thread write() trả lại' : 'T1 write(4): gửi trả "hi"',
        note: (
          <p>
            {pl ? tids.join(', ') : 'T1'} gọi <code>write(fd, buf, n)</code> trên <b>chính fd của kết nối</b>, không phải fd 3. Dữ liệu đi
            ngược về client, nơi <code>read()</code> trả về đúng chuỗi đã gửi.
          </p>
        ),
        code: 'server:@write',
        log: who.map((id) => log.os(`write(${fdOf[id]}, "${INFO[id].msg}", 2) = 2 → client ${id}: read(3) = 2`)),
      },
      () => {
        s.pkts = who.map((id, i) => ({
          key: `${id}-data`,
          at: id,
          slot: i,
          layers: ['TCP', `"${INFO[id].msg}" echo`],
          caption: `:8080 → :${INFO[id].port}`,
        }));
        for (const t of s.threads) {
          const k = tids.indexOf(t.id);
          if (k >= 0) t.text = `${t.id} · write(${fds[k]})`;
        }
        for (const id of who) {
          const c = cl(id);
          c.call = `read() = 2 "${INFO[id].msg}"`;
          c.callTone = 'ok';
        }
        s.active = [...who];
      },
    );

    r.step(
      {
        title: pl ? `close(): trả fd ${fds.join(', ')} về bảng` : 'close(4): trả số 4 về bảng',
        note: (
          <>
            <p>
              <code>close({pl ? 'fd' : '4'})</code> làm kernel gửi <b>FIN</b> và gỡ socket khỏi bảng fd của tiến trình. Số{' '}
              {fds.join(', ')} trở thành ô trống. Client cũng <code>close(3)</code> phía nó. (Các bước FIN/ACK và TIME_WAIT ở bài{' '}
              <a href="#/lesson/tcp-teardown">TCP teardown</a>.)
            </p>
            <p>
              Quên <code>close()</code> là lỗi kinh điển: fd bị <b>rò rỉ</b>, bảng fd đầy dần tới giới hạn <code>ulimit -n</code> (thường
              1024), và <code>accept()</code> bắt đầu lỗi <code>EMFILE: Too many open files</code>.
            </p>
          </>
        ),
        code: 'server:@close',
        log: [...who.map((id) => log.os(`close(${fdOf[id]}) → FIN tới client ${id}`)), ...who.map((id) => log.os(`client ${id}: close(3)`))],
      },
      () => {
        s.fds = s.fds.filter((f) => !fds.includes(f.fd));
        s.threads = s.threads.filter((t) => !tids.includes(t.id));
        s.hl = [];
        s.pkts = who.map((id, i) => ({ key: `${id}-fin`, at: id, slot: i, layers: ['TCP FIN'] }));
        for (const id of who) {
          const c = cl(id);
          c.call = 'close(3) = 0';
          c.callTone = 'muted';
          c.sock = '(đã đóng)';
        }
        s.active = ['kernel'];
      },
    );
  };

  exchange(['A']);
  if (others.length) exchange(others);

  r.step(
    {
      title: `Tổng kết: 1 socket LISTEN, ${n} socket kết nối, toàn là fd`,
      note: (
        <>
          <p>
            Server chỉ có <b>một</b> socket LISTEN (fd 3) nhưng đã phục vụ {n} client, mỗi client một socket riêng do <code>accept()</code>{' '}
            tạo ra. Bảng fd giờ trở lại 0–3; nếu có kết nối mới, <code>accept()</code> sẽ trả về <b>4</b>, số trống nhỏ nhất.
          </p>
          <p>
            Thứ tự cần nhớ. Server: <code>socket → bind → listen → accept (lặp) → read/write → close</code>. Client:{' '}
            <code>socket → connect → write/read → close</code>. Go, Node.js, Java, C#, Rust… đều gọi đúng chuỗi system call này bên dưới, kể
            cả khi một hàm như <code>net.Listen</code> hay <code>listen()</code> gói nhiều lời gọi làm một (đổi ngôn ngữ ở thanh trên panel
            code để so sánh).
          </p>
          <p>
            Thử đổi <b>Số client</b> trong Inputs để thấy accept queue chứa nhiều kết nối và bảng fd mọc thêm fd 5, 6.
          </p>
        </>
      ),
      code: 'server:@listen,@accept,@read,@write',
      log: log.ok(`Xong: ${n} kết nối, fd 3 vẫn LISTEN`),
    },
    () => {
      s.pkts = [];
      s.active = [];
      s.main = { text: 'main · accept(3) ngủ', tone: 'danger' };
      s.hl = [3];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CX = 700;
const CW = 240;
const cy = (i: number) => 24 + i * 168;

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const a = s.active;
  const idx = (id: CId) => s.clients.findIndex((c) => c.id === id);

  const pos = (p: Pkt): [number, number] => {
    if (p.at === 'srv') return [458, 250 + p.slot * 32];
    return [640, cy(idx(p.at)) + 70];
  };

  return (
    <Stage label="Socket API và bảng file descriptor">
      {/* Server */}
      <Box x={20} y={24} w={560} h={496} title={`Server ${SRV_IP}`} sub="./server · pid 812" tone="hw" />
      <Box x={36} y={74} w={528} h={116} title="User space" sub="các thread của pid 812" tone="app" active={a.includes('user')}>
        <Pill x={12} y={50} text={s.main.text} tone={s.main.tone} />
        {s.threads.map((t, i) => (
          <Pill key={t.id} x={12 + i * 170} y={82} text={t.text} tone={t.tone} />
        ))}
      </Box>
      <Box x={36} y={202} w={528} h={304} title="Kernel" sub="bảng fd · socket · hàng đợi" tone="kernel" active={a.includes('kernel')} />
      <Html x={48} y={250} w={302} h={250}>
        <MiniTable
          title="Bảng fd của pid 812"
          tone="kernel"
          head={['fd', 'trỏ tới', 'trạng thái']}
          rows={s.fds.map((f) => [<b key="fd">{f.fd}</b>, f.obj, f.st])}
          highlight={s.fds.map((f, i) => (s.hl.includes(f.fd) ? i : -1)).filter((i) => i >= 0)}
        />
      </Html>

      {s.queues ? (
        <>
          <Slots
            x={368}
            y={340}
            label="SYN queue (nửa mở)"
            capacity={3}
            slotW={56}
            tone="kernel"
            items={s.synQ.map((id) => ({ id, text: id, tone: INFO[id].tone }))}
          />
          <Slots
            x={368}
            y={410}
            label="accept queue (chờ accept)"
            capacity={3}
            slotW={56}
            tone="kernel"
            items={s.accQ.map((id) => ({ id: `q${id}`, text: id, tone: INFO[id].tone }))}
          />
          <Label x={368} y={466} size={11} tone="muted" mono>
            backlog tối đa = 128
          </Label>
          <Label x={368} y={484} size={11} tone="muted" mono>
            fd 3 · LISTEN *:8080
          </Label>
        </>
      ) : (
        <Label x={458} y={400} size={12} tone="muted" anchor="middle">
          (chưa listen: chưa có hàng đợi)
        </Label>
      )}

      {/* Clients */}
      {s.clients.map((c, i) => {
        const y = cy(i);
        return (
          <g key={c.id} opacity={c.on ? 1 : 0.4}>
            <Wire from={[CX, y + 70]} to={[566, 262]} tone="net" dashed active={a.includes(c.id)} />
            <Box
              x={CX}
              y={y}
              w={CW}
              h={152}
              title={`Client ${c.id}`}
              sub={c.port ? `${INFO[c.id].ip} · :${c.port}` : INFO[c.id].ip}
              tone={INFO[c.id].tone}
              active={a.includes(c.id)}
              dashed={!c.on}
            >
              <Pill x={12} y={50} text={c.call} tone={c.callTone} />
            </Box>
            <Html x={CX + 12} y={y + 80} w={CW - 24} h={64}>
              <div className="minitable tone-muted" style={{ padding: '3px 8px' }}>
                <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>bảng fd của client {c.id}</div>
                <div style={{ display: 'flex', gap: 8, fontSize: 11, fontFamily: 'var(--mono)' }}>
                  <span style={{ minWidth: 40 }}>0–2</span>
                  <span>terminal</span>
                </div>
                <div style={{ display: 'flex', gap: 8, fontSize: 11, fontFamily: 'var(--mono)' }}>
                  <span style={{ minWidth: 40 }}>3</span>
                  <span>{c.sock}</span>
                </div>
              </div>
            </Html>
          </g>
        );
      })}

      {s.pkts.map((p) => {
        const [x, y] = pos(p);
        return <Packet key={p.key} x={x} y={y} layers={p.layers} caption={p.at === 'srv' ? undefined : p.caption} />;
      })}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần Socket API?</h2>
      <p>
        Code của bạn không được chạm vào card mạng, cũng không tự chạy TCP. Kernel làm hết những việc đó và đưa cho bạn một "tay cầm" là{' '}
        <b>socket</b>. Socket API (có từ BSD Unix 1983) là bộ system call để tạo, cấu hình và dùng tay cầm này. Mọi ngôn ngữ backend, từ
        Node.js <code>net</code>, Python <code>socket</code>, Go <code>net.Listen</code> tới Java <code>ServerSocket</code>, đều gọi tới
        nó.
      </p>

      <h2>File descriptor là gì?</h2>
      <p>
        Mỗi tiến trình có một <b>bảng file descriptor</b> trong kernel. fd chỉ là chỉ số (0, 1, 2, 3…) vào bảng đó; mỗi ô trỏ tới một đối
        tượng trong kernel: file, pipe, terminal hay socket. Nhờ vậy <code>read()</code>/<code>write()</code>/<code>close()</code> dùng
        chung cho mọi loại. Kernel luôn cấp <b>số trống nhỏ nhất</b>, nên server mới khởi động thường có socket LISTEN là fd 3.
      </p>

      <h2>Từng system call làm gì</h2>
      <table>
        <thead>
          <tr>
            <th>Lời gọi</th>
            <th>Bên</th>
            <th>Kernel làm gì</th>
            <th>Có thể chặn?</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>socket()</code>
            </td>
            <td>cả hai</td>
            <td>Tạo đối tượng socket, trả về fd mới</td>
            <td>Không</td>
          </tr>
          <tr>
            <td>
              <code>bind()</code>
            </td>
            <td>server</td>
            <td>Gắn socket với IP:port. Lỗi EADDRINUSE nếu đã có chủ</td>
            <td>Không</td>
          </tr>
          <tr>
            <td>
              <code>listen()</code>
            </td>
            <td>server</td>
            <td>Chuyển sang LISTEN, tạo SYN queue và accept queue</td>
            <td>Không</td>
          </tr>
          <tr>
            <td>
              <code>accept()</code>
            </td>
            <td>server</td>
            <td>Lấy một kết nối đã bắt tay xong, trả về fd <b>mới</b></td>
            <td>Có, nếu accept queue rỗng</td>
          </tr>
          <tr>
            <td>
              <code>connect()</code>
            </td>
            <td>client</td>
            <td>Chọn cổng tạm, bắt tay 3 bước</td>
            <td>Có, tới khi bắt tay xong</td>
          </tr>
          <tr>
            <td>
              <code>read()</code> / <code>write()</code>
            </td>
            <td>cả hai</td>
            <td>Chép byte giữa bộ nhớ của bạn và buffer của socket</td>
            <td>read: khi chưa có dữ liệu; write: khi send buffer đầy</td>
          </tr>
          <tr>
            <td>
              <code>close()</code>
            </td>
            <td>cả hai</td>
            <td>Gỡ fd khỏi bảng, gửi FIN</td>
            <td>Không (thường)</td>
          </tr>
        </tbody>
      </table>

      <h2>Backlog: SYN queue và accept queue</h2>
      <p>
        Sau <code>listen()</code>, kernel tự bắt tay với client <b>mà không cần code của bạn</b>. Kết nối nửa mở nằm ở SYN queue; kết nối
        đã xong nằm ở accept queue chờ <code>accept()</code>. Nếu code accept quá chậm (event loop bị chặn, thiếu thread…), accept queue đầy
        tới backlog và kernel bắt đầu bỏ kết nối mới.
      </p>
      <ul>
        <li>
          Độ dài thật = <code>min(backlog, net.core.somaxconn)</code>. Node.js mặc định backlog 511, nginx 511 (Linux), Java{' '}
          <code>ServerSocket</code> 50.
        </li>
        <li>
          Khi accept queue đầy, Linux <b>âm thầm bỏ</b> SYN mới và cả ACK cuối (trừ khi bật <code>tcp_abort_on_overflow</code> để trả RST).
          Client có thể đã thấy <code>connect()</code> thành công, gửi request rồi treo, vì server chưa có socket. Request chỉ chạy tiếp khi
          gói được gửi lại: p99 nhảy bậc 1 s, 3 s, 7 s.
        </li>
        <li>
          Với socket LISTEN, <code>ss -lnt</code> dùng cột khác nghĩa: <b>Recv-Q</b> = số kết nối đang nằm trong accept queue,{' '}
          <b>Send-Q</b> = backlog tối đa. Recv-Q chạm Send-Q là app accept không kịp.
        </li>
        <li>
          Bộ đếm toàn máy: <code>nstat -az TcpExtListenOverflows TcpExtListenDrops</code>. Số tăng đều = đang mất kết nối.
        </li>
        <li>
          Tăng backlog chỉ mua thêm thời gian; gốc rễ thường là event loop bị chặn hoặc thiếu worker.
        </li>
      </ul>

      <h2>Góc senior: các tuỳ chọn socket hay gặp</h2>
      <ul>
        <li>
          <code>SO_REUSEADDR</code> (đặt <b>trước</b> <code>bind()</code>): cho phép server khởi động lại ngay khi cổng còn kết nối cũ ở
          TIME_WAIT. Gần như mọi server nên bật; Node, nginx, Go đã bật sẵn.
        </li>
        <li>
          <code>SO_REUSEPORT</code>: nhiều tiến trình cùng bind một cổng, mỗi tiến trình có accept queue riêng, kernel chia kết nối theo băm
          4-tuple. Dùng cho nginx <code>reuseport</code>, Envoy, để tránh nhiều worker tranh nhau một hàng đợi.
        </li>
        <li>
          <b>Thundering herd</b>: nhiều thread cùng chặn trong <code>accept()</code> trên một socket thì kernel chỉ đánh thức một; nhưng nhiều
          tiến trình cùng <code>epoll_wait</code> trên một socket LISTEN thì có thể bị đánh thức hết (xem bài{' '}
          <a href="#/lesson/event-loop">epoll</a>: <code>EPOLLEXCLUSIVE</code>, SO_REUSEPORT).
        </li>
        <li>
          <code>accept4(fd, …, SOCK_NONBLOCK | SOCK_CLOEXEC)</code>: nhận socket non-blocking ngay, không cần thêm <code>fcntl</code>; CLOEXEC
          để fd không rò sang tiến trình con khi <code>exec</code>.
        </li>
        <li>
          <b>EMFILE trong vòng accept</b>: hết fd thì <code>accept()</code> lỗi nhưng kết nối vẫn nằm trong hàng đợi; với epoll LT, socket
          LISTEN báo sẵn sàng mãi và vòng lặp quay 100% CPU. Hãy log, tạm ngừng accept hoặc nâng <code>ulimit -n</code>.
        </li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Socket LISTEN dùng để nói chuyện với client."</b> Không. Nó chỉ đón khách. Mỗi kết nối có socket riêng từ <code>accept()</code>.
        </li>
        <li>
          <b>"connect() thành công nghĩa là server đã accept."</b> Không. Kernel server bắt tay xong là connect() trả về, kể cả khi server
          chưa gọi accept.
        </li>
        <li>
          <b>"fd 3 của client và fd 3 của server là một."</b> Không. Mỗi tiến trình có bảng fd riêng.
        </li>
        <li>
          <b>"read(fd, buf, 1024) đọc đủ 1024 byte."</b> Không. Nó trả về số byte đang có, có thể ít hơn nhiều.
        </li>
        <li>
          Quên <code>close()</code> → rò rỉ fd → <code>EMFILE: Too many open files</code>.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Socket LISTEN: Recv-Q = đang chờ accept, Send-Q = backlog
ss -ltn

# Accept queue có từng tràn không?
nstat -az TcpExtListenOverflows TcpExtListenDrops

# Bảng fd của một tiến trình
ls -l /proc/<pid>/fd        # hoặc: lsof -p <pid>

# Xem đúng chuỗi system call của server
strace -f -e trace=socket,bind,listen,accept4,read,write,close node server.js

# Giới hạn fd mỗi tiến trình và backlog tối đa
ulimit -n
sysctl net.core.somaxconn net.ipv4.tcp_max_syn_backlog`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Điều gì xảy ra khi gọi read() trên socket chưa có dữ liệu?</b> Socket blocking: thread vào hàng chờ của socket, trạng thái
          BLOCKED, không tốn CPU, được đánh thức khi dữ liệu tới. Socket non-blocking: trả -1 với <code>EAGAIN</code>/
          <code>EWOULDBLOCK</code> ngay.
        </li>
        <li>
          <b>Backlog trong listen() là gì?</b> Giới hạn accept queue (kết nối đã bắt tay xong, chờ accept), bị chặn trên bởi somaxconn. Không
          phải số kết nối tối đa server phục vụ được.
        </li>
        <li>
          <b>Một server có bao nhiêu socket khi phục vụ 1 000 client?</b> 1 001: một socket LISTEN và 1 000 socket kết nối, mỗi cái một fd.
        </li>
        <li>
          <b>read() trả về 0 nghĩa là gì?</b> Bên kia đã gửi FIN (EOF). Không phải "chưa có dữ liệu".
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'socket-api',
  section: 'net',
  order: 151,
  stage: 5,
  level: 'Junior',
  title: 'Socket API & file descriptor',
  short: 'Socket API & fd',
  summary: 'socket, bind, listen, accept, read, write. Mỗi kết nối là một file descriptor trong bảng fd của tiến trình.',
  code: [
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Echo server: main accept, mỗi kết nối một thread' },
    { name: 'client', lang: 'go', source: '', variants: CLIENT, caption: 'Client: socket → connect → write → read → close' },
  ],
  inputs: [{ key: 'clients', label: 'Số client kết nối', type: 'range', min: 1, max: 3, hint: 'Nhiều client: accept queue có hàng, bảng fd có thêm fd 5, 6' }],
  defaults: { clients: 2 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'User space / thread' },
    { tone: 'kernel', label: 'Kernel: bảng fd, hàng đợi' },
    { tone: 'hw', label: 'Máy chủ' },
    { tone: 'danger', label: 'Thread đang ngủ (BLOCKED)' },
  ],
};

export default lesson;
