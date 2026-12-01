import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire, textWidth, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type CId = 'A' | 'B' | 'C' | 'D';
type At = CId | 'kernel' | 'nginx';

interface Row {
  key: string;
  local: string;
  remote: string;
  st: string;
  to: string;
}

interface PPill {
  id: string;
  text: string;
  tone: Tone;
  solid?: boolean;
}

interface S {
  rows: Row[];
  hl: string[];
  warn: string[];
  nginx: PPill[];
  pg: PPill[];
  pgOn: boolean;
  nginxOn: boolean;
  node: null | PPill;
  clients: Record<CId, { text: string; tone: Tone; on: boolean }>;
  tuple: null | string[];
  verdict: null | { text: string; tone: Tone };
  pkt: null | { key: string; at: At; layers: PacketLayer[]; caption?: string };
  active: string[];
}

const SRV = '10.0.0.5';
const CL: Record<CId, { ip: string; port: string; fd: number; path: string; tone: Tone }> = {
  A: { ip: '1.2.3.4', port: '51000', fd: 4, path: '/a', tone: 'app' },
  B: { ip: '1.2.3.4', port: '51001', fd: 5, path: '/b', tone: 'dns' },
  C: { ip: '5.6.7.8', port: '51000', fd: 6, path: '/c', tone: 'hw' },
  D: { ip: '9.9.9.9', port: '43210', fd: 7, path: '', tone: 'net' },
};

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'server.go',
    source: `// server.go: tiến trình web (như nginx) nghe cổng 80 «intro»
func main() {
	// net.Listen = socket() + bind(*:80) + listen(fd, somaxconn)
	ln, err := net.Listen("tcp", ":80") «socket,bind,listen»
	if errors.Is(err, syscall.EADDRINUSE) { «bindErr»
		log.Fatal("bind: ", err) // :80 đã có chủ «bindErr»
	} «bindErr»
	for {
		conn, _ := ln.Accept() // mỗi kết nối một socket mới «accept»
		go func() {
			buf := make([]byte, 4096)
			n, _ := conn.Read(buf) // kernel đã giao đúng gói vào đây «read»
			conn.Write(handle(buf[:n])) // xử lý request rồi write()
		}()
	}
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: tiến trình web (như nginx) nghe cổng 80 «intro»
import net from "node:net";

const server = net.createServer((sock) => { // mỗi accept() → một socket mới «accept»
  sock.on("data", (buf) => { // kernel đã giao đúng gói vào đây «read»
    sock.write(handle(buf)); // xử lý request rồi write()
  });
});
server.on("error", (err: NodeJS.ErrnoException) => { «bindErr»
  if (err.code === "EADDRINUSE") console.error("bind: :80 đã có chủ"); «bindErr»
  process.exit(1); «bindErr»
}); «bindErr»
// listen() = socket() + bind(*:80) + listen(fd, 511)
server.listen({ port: 80, backlog: 511 }); «socket,bind,listen»
`,
  },
  java: {
    file: 'WebServer.java',
    source: `// WebServer.java: tiến trình web (như nginx) nghe cổng 80 «intro»
public class WebServer {
  public static void main(String[] args) throws IOException {
    var lfd = ServerSocketChannel.open(); // socket() «socket»
    try {
      lfd.bind(new InetSocketAddress(80), 511); // bind(*:80) rồi listen(fd, 511) «bind,listen»
    } catch (BindException e) { // EADDRINUSE: :80 đã có chủ «bindErr»
      System.err.println("bind: " + e.getMessage()); «bindErr»
      System.exit(1); «bindErr»
    }
    while (true) {
      SocketChannel ch = lfd.accept(); // mỗi kết nối một socket mới «accept»
      var buf = ByteBuffer.allocate(4096);
      ch.read(buf); // kernel đã giao đúng gói vào đây «read»
      ch.write(handle(buf.flip())); // xử lý request rồi write()
    }
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: tiến trình web (như nginx) nghe cổng 80 «intro»
using System.Net;
using System.Net.Sockets;

var lfd = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp); // socket() «socket»
try {
    lfd.Bind(new IPEndPoint(IPAddress.Any, 80)); // bind(*:80) «bind»
} catch (SocketException e) when (e.SocketErrorCode == SocketError.AddressAlreadyInUse) { «bindErr»
    Console.Error.WriteLine($"bind: {e.Message}"); // EADDRINUSE: :80 đã có chủ «bindErr»
    return 1; «bindErr»
}
lfd.Listen(511); // listen(fd, 511) «listen»
while (true) {
    Socket c = lfd.Accept(); // mỗi kết nối một socket mới «accept»
    var buf = new byte[4096];
    int n = c.Receive(buf); // kernel đã giao đúng gói vào đây «read»
    c.Send(Handle(buf, n)); // xử lý request rồi write()
}
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: tiến trình web (như nginx) nghe cổng 80 «intro»
use std::io::{ErrorKind, Read, Write};
use std::net::TcpListener;

fn main() {
    // TcpListener::bind = socket() + bind(*:80) + listen()
    let lfd = match TcpListener::bind("0.0.0.0:80") { «socket,bind,listen»
        Ok(l) => l,
        Err(e) if e.kind() == ErrorKind::AddrInUse => { «bindErr»
            eprintln!("bind: {e}"); // EADDRINUSE: :80 đã có chủ «bindErr»
            std::process::exit(1); «bindErr»
        }
        Err(e) => panic!("{e}"),
    };
    for c in lfd.incoming() { // mỗi kết nối một socket mới «accept»
        let mut c = c.unwrap();
        let mut buf = [0u8; 4096];
        let n = c.read(&mut buf).unwrap(); // kernel đã giao đúng gói vào đây «read»
        c.write_all(&handle(&buf[..n])).unwrap(); // xử lý request rồi write()
    }
}
`,
  },
};

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'client.go',
    source: `// client.go: chạy trên máy 1.2.3.4 (A và B là hai kết nối)
func main() {
	// Không chỉ định cổng nguồn → kernel tự chọn cổng tạm (ephemeral)
	a, _ := net.Dial("tcp", "10.0.0.5:80") «a»
	b, _ := net.Dial("tcp", "10.0.0.5:80") «b»
	fmt.Println("A:", a.LocalAddr()) // 1.2.3.4:51000
	fmt.Println("B:", b.LocalAddr()) // 1.2.3.4:51001
	fmt.Fprint(a, "GET /a HTTP/1.1\\r\\nHost: shop.vn\\r\\n\\r\\n") «writeA»
	fmt.Fprint(b, "GET /b HTTP/1.1\\r\\nHost: shop.vn\\r\\n\\r\\n") «writeB»
}
`,
  },
  node: {
    file: 'client.ts',
    source: `// client.ts: chạy trên máy 1.2.3.4 (A và B là hai kết nối)
import net from "node:net";

// Không chỉ định cổng nguồn → kernel tự chọn cổng tạm (ephemeral)
const a = net.connect({ host: "10.0.0.5", port: 80 }); «a»
const b = net.connect({ host: "10.0.0.5", port: 80 }); «b»
a.on("connect", () => console.log("A:", a.localPort)); // 51000
b.on("connect", () => console.log("B:", b.localPort)); // 51001
a.write("GET /a HTTP/1.1\\r\\nHost: shop.vn\\r\\n\\r\\n"); «writeA»
b.write("GET /b HTTP/1.1\\r\\nHost: shop.vn\\r\\n\\r\\n"); «writeB»
`,
  },
  java: {
    file: 'Client.java',
    source: `// Client.java: chạy trên máy 1.2.3.4 (A và B là hai kết nối)
public class Client {
    public static void main(String[] args) throws IOException {
        // Không chỉ định cổng nguồn → kernel tự chọn cổng tạm (ephemeral)
        var a = new Socket("10.0.0.5", 80); «a»
        var b = new Socket("10.0.0.5", 80); «b»
        System.out.println("A: " + a.getLocalPort()); // 51000
        System.out.println("B: " + b.getLocalPort()); // 51001
        a.getOutputStream().write("GET /a HTTP/1.1\\r\\nHost: shop.vn\\r\\n\\r\\n".getBytes()); «writeA»
        b.getOutputStream().write("GET /b HTTP/1.1\\r\\nHost: shop.vn\\r\\n\\r\\n".getBytes()); «writeB»
    }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: chạy trên máy 1.2.3.4 (A và B là hai kết nối)
using System.Net.Sockets;
using System.Text;

// Không chỉ định cổng nguồn → kernel tự chọn cổng tạm (ephemeral)
using var a = new TcpClient("10.0.0.5", 80); «a»
using var b = new TcpClient("10.0.0.5", 80); «b»
Console.WriteLine($"A: {a.Client.LocalEndPoint}"); // 1.2.3.4:51000
Console.WriteLine($"B: {b.Client.LocalEndPoint}"); // 1.2.3.4:51001
a.GetStream().Write(Encoding.ASCII.GetBytes("GET /a HTTP/1.1\\r\\nHost: shop.vn\\r\\n\\r\\n")); «writeA»
b.GetStream().Write(Encoding.ASCII.GetBytes("GET /b HTTP/1.1\\r\\nHost: shop.vn\\r\\n\\r\\n")); «writeB»
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: chạy trên máy 1.2.3.4 (A và B là hai kết nối)
use std::{io::Write, net::TcpStream};

fn main() -> std::io::Result<()> {
    // Không chỉ định cổng nguồn → kernel tự chọn cổng tạm (ephemeral)
    let mut a = TcpStream::connect("10.0.0.5:80")?; «a»
    let mut b = TcpStream::connect("10.0.0.5:80")?; «b»
    println!("A: {}", a.local_addr()?); // 1.2.3.4:51000
    println!("B: {}", b.local_addr()?); // 1.2.3.4:51001
    a.write_all(b"GET /a HTTP/1.1\\r\\nHost: shop.vn\\r\\n\\r\\n")?; «writeA»
    b.write_all(b"GET /b HTTP/1.1\\r\\nHost: shop.vn\\r\\n\\r\\n")?; «writeB»
    Ok(())
}
`,
  },
};

const DEMUX = `# Kernel nhận một segment TCP (giả mã, đơn giản hoá)
key = (TCP, src_ip, src_port, dst_ip, dst_port)
sk = established.lookup(key)          # 1. khớp đủ cả 5 trường
if sk:
    sk.recv_buffer.append(payload)    #    đúng socket của kết nối
    wake_up(sk.waiters)               #    đánh thức read()/epoll
    return
sk = listening.lookup(TCP, dst_ip, dst_port)   # 2. có ai LISTEN?
if sk and segment.SYN:
    sk.syn_queue.add(key); send(SYN_ACK)       #    kết nối mới
    return
send(RST)                             # 3. không ai nhận → RST
`;

const PICK_LABEL: Record<string, string> = {
  A: 'client A',
  B: 'client B',
  C: 'client C',
  new: 'SYN mới từ D',
  closed: 'D gọi cổng 8081',
};

function build(inputs: Record<string, unknown>) {
  const pick = String(inputs.packet ?? 'C');

  const r = recorder<S>({
    rows: [],
    hl: [],
    warn: [],
    nginx: [],
    pg: [],
    pgOn: false,
    nginxOn: false,
    node: null,
    clients: {
      A: { text: 'A · chưa kết nối', tone: 'muted', on: false },
      B: { text: 'B · chưa kết nối', tone: 'muted', on: false },
      C: { text: 'C · chưa kết nối', tone: 'muted', on: false },
      D: { text: 'D · chưa làm gì', tone: 'muted', on: false },
    },
    tuple: null,
    verdict: null,
    pkt: null,
    active: [],
  });
  const s = r.state;
  const tupleOf = (id: CId, dport = '80') => ['TCP', CL[id].ip, CL[id].port, SRV, dport];

  /* ---------- 1. Một IP, nhiều tiến trình ---------- */
  r.step({
    title: 'Một máy, một IP, nhiều tiến trình',
    note: (
      <>
        <p>
          Máy server <code>{SRV}</code> chỉ có <b>một</b> địa chỉ IP, nhưng chạy nhiều chương trình mạng: web server, database… Gói tin tới
          chỉ ghi "gửi cho {SRV}". Vậy kernel giao gói đó cho tiến trình nào?
        </p>
        <p>
          Câu trả lời là <b>cổng</b> (port): một số 16 bit (0–65535) trong header TCP/UDP. IP chỉ ra <i>máy</i>, cổng chỉ ra{' '}
          <i>chương trình</i> trên máy đó. Nhưng như bạn sẽ thấy, chỉ cổng thôi vẫn chưa đủ.
        </p>
      </>
    ),
    code: 'server:@intro',
    log: log.os(`server ${SRV}: chưa có socket nào`),
  });

  r.step(
    {
      title: 'nginx: bind(:80) + listen()',
      note: (
        <>
          <p>
            nginx tạo socket, <code>bind()</code> vào cổng 80 trên mọi IP (<code>*:80</code>) rồi <code>listen()</code>. Kernel thêm một
            dòng vào <b>bảng socket</b>: TCP, địa chỉ cục bộ <code>*:80</code>, phía xa <code>*:*</code> (chưa biết ai), trạng thái
            LISTEN.
          </p>
          <p className="muted">
            Cổng dưới 1024 (80, 443, 22…) là cổng "đặc quyền": cần root hoặc quyền CAP_NET_BIND_SERVICE mới bind được.
          </p>
        </>
      ),
      code: 'server:@socket,@bind,@listen',
      log: log.os('nginx: bind(3, *:80) = 0, listen(3, 511)'),
    },
    () => {
      s.nginxOn = true;
      s.nginx = [{ id: 'n3', text: 'fd 3 · LISTEN', tone: 'kernel' }];
      s.rows.push({ key: 'L80', local: '*:80', remote: '*:*', st: 'LISTEN', to: 'nginx fd 3' });
      s.hl = ['L80'];
      s.active = ['nginx', 'kernel'];
    },
  );

  r.step(
    {
      title: 'postgres: nghe cổng 5432',
      note: (
        <p>
          PostgreSQL làm y hệt với cổng <b>5432</b>. Giờ kernel biết: gói TCP tới cổng 80 thuộc về nginx, tới 5432 thuộc về postgres.
          Postgres cũng có fd 3 riêng của nó: số fd chỉ có nghĩa trong từng tiến trình (bài{' '}
          <a href="#/lesson/socket-api">Socket API & fd</a>).
        </p>
      ),
      code: 'server:@listen',
      log: log.os('postgres: bind(3, *:5432) = 0, listen(3, 200)'),
    },
    () => {
      s.pgOn = true;
      s.pg = [{ id: 'p3', text: 'fd 3 · LISTEN', tone: 'kernel' }];
      s.rows.push({ key: 'L5432', local: '*:5432', remote: '*:*', st: 'LISTEN', to: 'postgres fd 3' });
      s.hl = ['L5432'];
      s.active = ['pg', 'kernel'];
    },
  );

  r.step(
    {
      title: 'Tiến trình thứ ba cũng muốn :80 → EADDRINUSE',
      note: (
        <>
          <p>
            Bạn chạy thêm <code>node app.js</code> cũng nghe cổng 80. <code>bind()</code> thất bại:{' '}
            <code>EADDRINUSE: address already in use :::80</code>. Kernel từ chối vì nếu hai socket cùng LISTEN <code>*:80</code>, nó
            không biết gói SYN mới phải giao cho ai.
          </p>
          <p>
            Hai ngoại lệ hay gặp: <code>SO_REUSEPORT</code> cho phép nhiều socket <i>cố ý</i> cùng nghe một cổng (cùng user, cùng bật cờ)
            và kernel chia kết nối mới cho chúng theo băm 4-tuple; <code>SO_REUSEADDR</code> cho phép bind lại cổng khi còn kết nối cũ ở
            TIME_WAIT, để server khởi động lại ngay được. SO_REUSEADDR trên Linux <b>không</b> cho hai socket cùng LISTEN một cổng.
          </p>
        </>
      ),
      code: 'server:@bindErr',
      log: log.warn('node: bind(3, *:80) = -1 EADDRINUSE'),
    },
    () => {
      s.node = { id: 'x', text: 'EADDRINUSE', tone: 'danger', solid: true };
      s.hl = ['L80'];
      s.warn = ['L80'];
      s.active = ['node'];
    },
  );

  /* ---------- 2. Các client kết nối ---------- */
  r.step(
    {
      title: 'Client A kết nối: kernel chọn cổng tạm 51000',
      note: (
        <>
          <p>
            Máy <code>1.2.3.4</code> gọi <code>connect(10.0.0.5:80)</code>. Client không bind cổng nào, nên kernel phía client chọn một{' '}
            <b>cổng tạm</b> (ephemeral port) còn trống trong dải <code>32768–60999</code> (Linux, xem{' '}
            <code>ip_local_port_range</code>). Ở đây là <b>51000</b>.
          </p>
          <p>
            Gói SYN tới server được tra bảng: chưa có kết nối nào khớp, nhưng có <code>*:80 LISTEN</code>. Kernel bắt tay, rồi nginx{' '}
            <code>accept()</code> nhận socket mới <b>fd 4</b>. Bảng có thêm dòng với <b>đủ 4 thông tin địa chỉ</b>.
          </p>
        </>
      ),
      code: 'client:@a',
      log: [log.net('A: SYN 1.2.3.4:51000 → 10.0.0.5:80'), log.os('nginx: accept(3) = 4')],
    },
    () => {
      s.node = { id: 'x', text: 'đã thoát', tone: 'muted' };
      s.warn = [];
      s.clients.A = { text: 'A · :51000', tone: 'app', on: true };
      s.pkt = { key: 'A-syn', at: 'kernel', layers: ['IP', 'TCP SYN'], caption: '1.2.3.4:51000 → :80' };
      s.tuple = tupleOf('A');
      s.verdict = { text: 'LISTEN :80 → mới', tone: 'kernel' };
      s.rows.push({ key: 'A', local: `${SRV}:80`, remote: '1.2.3.4:51000', st: 'ESTABLISHED', to: 'nginx fd 4' });
      s.nginx.push({ id: 'n4', text: 'fd 4 · A', tone: 'app' });
      s.hl = ['A'];
      s.active = ['A', 'kernel', 'nginx'];
    },
  );

  r.step(
    {
      title: 'Client B, cùng máy với A: cổng 51001',
      note: (
        <>
          <p>
            Máy <code>1.2.3.4</code> mở <b>kết nối thứ hai</b> tới cùng <code>10.0.0.5:80</code> (trình duyệt hay làm vậy để tải song
            song). Kernel client chọn cổng tạm khác: <b>51001</b>. nginx nhận fd 5.
          </p>
          <p>
            Dòng A và dòng B giống nhau ở IP nguồn, IP đích, cổng đích; chỉ khác <b>cổng nguồn</b>. Vậy là đủ để phân biệt.
          </p>
        </>
      ),
      code: 'client:@b',
      log: [log.net('B: SYN 1.2.3.4:51001 → 10.0.0.5:80'), log.os('nginx: accept(3) = 5')],
    },
    () => {
      s.clients.B = { text: 'B · :51001', tone: 'dns', on: true };
      s.pkt = { key: 'B-syn', at: 'kernel', layers: ['IP', 'TCP SYN'], caption: '1.2.3.4:51001 → :80' };
      s.tuple = tupleOf('B');
      s.rows.push({ key: 'B', local: `${SRV}:80`, remote: '1.2.3.4:51001', st: 'ESTABLISHED', to: 'nginx fd 5' });
      s.nginx.push({ id: 'n5', text: 'fd 5 · B', tone: 'dns' });
      s.hl = ['B'];
      s.active = ['B', 'kernel', 'nginx'];
    },
  );

  r.step(
    {
      title: 'Client C ở máy khác, tình cờ cũng dùng cổng 51000',
      note: (
        <>
          <p>
            Máy <code>5.6.7.8</code> cũng kết nối, và kernel của nó tình cờ chọn đúng cổng <b>51000</b> như A. Không sao cả: hai máy chọn
            cổng độc lập với nhau.
          </p>
          <p>
            Dòng A và dòng C chỉ khác <b>IP nguồn</b>. Bộ năm thông tin <b>(giao thức, IP nguồn, cổng nguồn, IP đích, cổng đích)</b> gọi là{' '}
            <b>5-tuple</b>; mỗi kết nối TCP có 5-tuple duy nhất. Chỉ cần khác một trường là hai kết nối khác nhau.
          </p>
        </>
      ),
      code: 'server:@accept',
      log: [log.net('C: SYN 5.6.7.8:51000 → 10.0.0.5:80'), log.os('nginx: accept(3) = 6')],
    },
    () => {
      s.clients.C = { text: 'C · :51000', tone: 'hw', on: true };
      s.pkt = { key: 'C-syn', at: 'kernel', layers: ['IP', 'TCP SYN'], caption: '5.6.7.8:51000 → :80' };
      s.tuple = tupleOf('C');
      s.rows.push({ key: 'C', local: `${SRV}:80`, remote: '5.6.7.8:51000', st: 'ESTABLISHED', to: 'nginx fd 6' });
      s.nginx.push({ id: 'n6', text: 'fd 6 · C', tone: 'hw' });
      s.hl = ['C'];
      s.active = ['C', 'kernel', 'nginx'];
    },
  );

  r.step(
    {
      title: 'Ba kết nối, cùng một cổng 80',
      note: (
        <>
          <p>
            Cả ba kết nối đều có địa chỉ cục bộ <code>{SRV}:80</code>. Server <b>không</b> tốn thêm cổng cho mỗi client; "cổng 80" không
            bao giờ "hết". Giới hạn thật là số fd (<code>ulimit -n</code>) và bộ nhớ cho buffer của mỗi socket.
          </p>
          <p>
            Phía client thì khác: mỗi kết nối tới cùng một đích tốn một cổng tạm, nên một máy (một IP nguồn) chỉ mở được khoảng 28 nghìn kết
            nối đồng thời tới cùng <code>IP:cổng</code>. Proxy hay service gọi một backend liên tục có thể cạn cổng tạm (lỗi{' '}
            <code>EADDRNOTAVAIL</code>); đó là lý do nên dùng lại kết nối (keep-alive, connection pool).
          </p>
        </>
      ),
      code: 'demux.txt:2',
      log: log.os('ss -tn: 3 ESTAB cùng Local 10.0.0.5:80'),
    },
    () => {
      s.pkt = null;
      s.tuple = null;
      s.verdict = null;
      s.hl = ['A', 'B', 'C'];
      s.active = ['kernel'];
    },
  );

  /* ---------- 3. Một gói tin tới ---------- */
  const isConn = pick === 'A' || pick === 'B' || pick === 'C';
  const src: CId = isConn ? (pick as CId) : 'D';
  const dport = pick === 'closed' ? '8081' : '80';
  const data: PacketLayer[] = isConn ? ['IP', 'TCP', `GET ${CL[src].path}`] : ['IP', 'TCP SYN'];
  const cap = `${CL[src].ip}:${CL[src].port} → :${dport}`;

  r.step(
    {
      title: isConn ? `Client ${src} gửi "GET ${CL[src].path}"` : pick === 'new' ? 'Client D mở kết nối mới tới :80' : 'Client D thử kết nối cổng 8081',
      note: isConn ? (
        <p>
          Client {src} ghi request vào socket của nó. Kernel máy <code>{CL[src].ip}</code> đóng gói với cổng nguồn{' '}
          <code>{CL[src].port}</code>, cổng đích <code>80</code>. Ta theo gói này tới server để xem kernel giao nó cho ai.
        </p>
      ) : pick === 'new' ? (
        <p>
          Một máy mới <code>9.9.9.9</code> gọi <code>connect(10.0.0.5:80)</code>, kernel của nó chọn cổng tạm <code>43210</code> và gửi{' '}
          <b>SYN</b>. Gói này không thuộc kết nối nào đang có.
        </p>
      ) : (
        <p>
          Máy <code>9.9.9.9</code> gọi <code>connect(10.0.0.5:8081)</code>, có lẽ nhầm cổng hoặc service chưa chạy. Gói SYN đi tới server
          như bình thường.
        </p>
      ),
      code: isConn ? (src === 'B' ? 'client:@writeB' : 'client:@writeA') : 'client:@a',
      log: log.net(`${src}: ${isConn ? `GET ${CL[src].path}` : 'SYN'} ${cap}`),
    },
    () => {
      s.hl = [];
      s.clients[src] = { text: `${src} · :${CL[src].port}`, tone: CL[src].tone, on: true };
      s.pkt = { key: 'probe', at: src, layers: data, caption: cap };
      s.active = [src];
    },
  );

  r.step(
    {
      title: 'Kernel đọc header, rút ra 5-tuple',
      note: (
        <p>
          NIC nhận frame, gây ngắt, kernel bóc header IP (lấy IP nguồn/đích và giao thức = TCP) và header TCP (lấy cổng nguồn/đích). Năm
          giá trị đó ghép thành <b>khoá tra cứu</b>. Kernel không nhìn vào nội dung HTTP; nó không biết và không cần biết.
        </p>
      ),
      code: 'demux.txt:2',
      log: log.os(`5-tuple = (TCP, ${CL[src].ip}, ${CL[src].port}, ${SRV}, ${dport})`),
    },
    () => {
      s.pkt = { key: 'probe', at: 'kernel', layers: data, caption: cap };
      s.tuple = tupleOf(src, dport);
      s.verdict = null;
      s.active = ['kernel'];
    },
  );

  const sameDport = s.rows.filter((x) => x.local.endsWith(`:${dport}`)).map((x) => x.key);
  r.step(
    {
      title: `Nếu chỉ nhìn cổng đích ${dport}: ${sameDport.length} dòng khớp`,
      note:
        sameDport.length > 1 ? (
          <p>
            Thử tra bằng <b>cổng đích</b> thôi: {sameDport.length} dòng có cổng {dport}. Nếu kernel chỉ dựa vào cổng, nó không biết gói
            này thuộc kết nối nào; dữ liệu của A có thể rơi vào socket của C. Đó là lý do cần cả 5-tuple.
          </p>
        ) : (
          <p>
            Thử tra bằng <b>cổng đích</b> thôi: không dòng nào có cổng {dport}. Không socket nào LISTEN ở đó, cũng không có kết nối nào.
          </p>
        ),
      code: 'demux.txt:2',
      log: log.warn(`chỉ theo cổng ${dport}: ${sameDport.length} ứng viên`),
    },
    () => {
      s.hl = [];
      s.warn = sameDport;
    },
  );

  const nearA = src === 'A' ? 'B (khác cổng nguồn) và C (khác IP nguồn)' : src === 'B' ? 'A (khác cổng nguồn 51000)' : 'A (cùng cổng 51000 nhưng khác IP 1.2.3.4)';
  r.step(
    {
      title: isConn ? `Tra đủ 5 trường: khớp đúng dòng ${src}` : 'Tra đủ 5 trường: không có kết nối nào khớp',
      note: isConn ? (
        <>
          <p>
            Kernel tra bảng <b>established</b> (thực tế là bảng băm theo 5-tuple, O(1)) với khoá đầy đủ. Chỉ một dòng khớp cả 5 trường:
            kết nối {src}, thuộc <b>nginx fd {CL[src].fd}</b>.
          </p>
          <p className="muted">Dòng gần giống nhưng không khớp: {nearA}.</p>
        </>
      ) : (
        <p>
          Không dòng ESTABLISHED nào có remote <code>9.9.9.9:43210</code>. Gói này không thuộc kết nối nào đang có, nên kernel chuyển sang
          bước 2: xem có socket nào <b>LISTEN</b> cổng {dport} không.
        </p>
      ),
      code: isConn ? 'demux.txt:3-4' : 'demux.txt:3,8',
      log: isConn ? log.ok(`khớp → nginx fd ${CL[src].fd}`) : log.os('established: không khớp'),
    },
    () => {
      s.warn = [];
      s.hl = isConn ? [src] : [];
      s.verdict = isConn ? { text: `✓ nginx fd ${CL[src].fd}`, tone: 'ok' } : { text: '✗ không có kết nối', tone: 'muted' };
    },
  );

  if (isConn) {
    r.step(
      {
        title: `Giao vào recv buffer của fd ${CL[src].fd}, đánh thức nginx`,
        note: (
          <p>
            Kernel chép payload <code>GET {CL[src].path}…</code> vào <b>recv buffer</b> của đúng socket đó và đánh thức tiến trình đang chờ
            nó (một <code>read()</code> đang chặn, hoặc <code>epoll_wait</code> sẽ báo fd {CL[src].fd} sẵn sàng; bài{' '}
            <a href="#/lesson/event-loop">epoll</a>). Các kết nối khác không bị đụng tới.
          </p>
        ),
        code: 'demux.txt:5-6',
        log: log.os(`recv buffer fd ${CL[src].fd} += payload, wake nginx`),
      },
      () => {
        s.pkt = { key: 'probe', at: 'nginx', layers: ['TCP', `GET ${CL[src].path}`] };
        s.nginx = s.nginx.map((p) => ({ ...p, solid: p.id === `n${CL[src].fd}` }));
        s.active = ['kernel', 'nginx'];
      },
    );
    r.step(
      {
        title: `nginx read(${CL[src].fd}) nhận đúng request của ${src}`,
        note: (
          <p>
            Code của nginx gọi <code>read({CL[src].fd})</code> và nhận <code>GET {CL[src].path}</code>. Nó trả lời bằng{' '}
            <code>write({CL[src].fd}, …)</code>; kernel dùng chính 5-tuple của socket fd {CL[src].fd} để điền địa chỉ đích, nên phản hồi về
            đúng <code>
              {CL[src].ip}:{CL[src].port}
            </code>
            .
          </p>
        ),
        code: 'server:@read',
        log: log.app(`nginx: read(${CL[src].fd}) = "GET ${CL[src].path} HTTP/1.1…"`),
      },
      () => {
        s.pkt = null;
        s.active = ['nginx'];
      },
    );
  } else if (pick === 'new') {
    r.step(
      {
        title: 'Bước 2: khớp *:80 LISTEN, đây là kết nối mới',
        note: (
          <p>
            Bảng <b>listening</b> chỉ tra theo (giao thức, IP đích, cổng đích) vì phía xa chưa biết. <code>*:80</code> khớp và gói có cờ
            SYN, nên kernel thêm kết nối nửa mở vào <b>SYN queue</b> của nginx và gửi SYN-ACK về <code>9.9.9.9:43210</code>.
          </p>
        ),
        code: 'demux.txt:8-10',
        log: log.os('listening *:80 khớp → SYN queue, gửi SYN-ACK'),
      },
      () => {
        s.hl = ['L80'];
        s.verdict = { text: 'LISTEN :80 → mới', tone: 'kernel' };
        s.pkt = { key: 'probe', at: 'D', layers: ['IP', 'TCP SYN-ACK'], caption: `:80 → 9.9.9.9:43210` };
        s.active = ['kernel', 'D'];
      },
    );
    r.step(
      {
        title: 'Bắt tay xong: nginx accept() = 7',
        note: (
          <p>
            D gửi ACK, bắt tay hoàn tất. nginx gọi <code>accept()</code> và nhận <b>fd 7</b>. Bảng có thêm dòng thứ tư với cổng cục bộ 80.
            Từ giờ mọi gói của D sẽ khớp ở bước 1 (established), không qua socket LISTEN nữa.
          </p>
        ),
        code: 'server:@accept',
        log: log.os('nginx: accept(3) = 7  ← 9.9.9.9:43210'),
      },
      () => {
        s.rows.push({ key: 'D', local: `${SRV}:80`, remote: '9.9.9.9:43210', st: 'ESTABLISHED', to: 'nginx fd 7' });
        s.nginx.push({ id: 'n7', text: 'fd 7 · D', tone: 'net', solid: true });
        s.hl = ['D'];
        s.pkt = null;
        s.verdict = { text: '✓ nginx fd 7', tone: 'ok' };
        s.active = ['nginx'];
      },
    );
  } else {
    r.step(
      {
        title: 'Bước 2: không ai LISTEN :8081 → kernel trả RST',
        note: (
          <p>
            Không có socket LISTEN nào ở cổng 8081. Kernel không có ai để giao, nên trả về gói <b>RST</b> (reset) báo "ở đây không có
            dịch vụ nào". Không tiến trình nào trên server biết chuyện này.
          </p>
        ),
        code: 'demux.txt:12',
        log: log.warn('không ai nghe :8081 → gửi RST'),
      },
      () => {
        s.verdict = { text: '✗ gửi RST', tone: 'danger' };
        s.pkt = { key: 'probe', at: 'D', layers: ['IP', 'TCP RST'], caption: ':8081 → 9.9.9.9:43210' };
        s.active = ['kernel', 'D'];
      },
    );
    r.step(
      {
        title: 'Client D: connect() lỗi ECONNREFUSED',
        note: (
          <>
            <p>
              Kernel máy D nhận RST, <code>connect()</code> thất bại ngay với <code>ECONNREFUSED</code>. Ứng dụng nhận lỗi kiểu{' '}
              <code>dial tcp 10.0.0.5:8081: connect: connection refused</code> (Go) hay <code>ConnectException: Connection refused</code> (Java).
            </p>
            <p>
              Mẹo chẩn đoán: <b>refused</b> nghĩa là máy đích sống nhưng không ai nghe cổng đó (service chưa chạy, sai cổng, chỉ bind{' '}
              <code>127.0.0.1</code>). <b>Timeout</b> nghĩa là gói không tới nơi hoặc bị firewall lặng lẽ bỏ.
            </p>
          </>
        ),
        code: 'client:@a',
        log: log.warn('D: connect() = -1 ECONNREFUSED'),
      },
      () => {
        s.clients.D = { text: 'D · ECONNREFUSED', tone: 'danger', on: true };
        s.pkt = null;
        s.active = ['D'];
      },
    );
  }

  r.step(
    {
      title: 'Tổng kết: cổng chọn chương trình, 5-tuple chọn kết nối',
      note: (
        <>
          <p>
            Cổng đích cho biết <b>chương trình</b> nào (80 → nginx, 5432 → postgres). Nhưng một chương trình có thể có hàng nghìn kết nối
            cùng cổng, nên kernel dùng đủ <b>5-tuple</b> để chọn đúng <b>socket</b>. Gói chưa thuộc kết nối nào thì đi tới socket LISTEN
            (nếu là SYN), không thì bị trả RST.
          </p>
          <p>
            Thử đổi <b>Gói tin</b> trong Inputs: gửi từ A, B, C để so dòng gần giống; chọn "SYN mới" để thấy socket LISTEN sinh kết nối
            mới; chọn "cổng 8081" để thấy RST.
          </p>
        </>
      ),
      code: 'demux.txt:3-12',
      log: log.ok(`gói từ ${PICK_LABEL[pick] ?? pick}: xong`),
    },
    () => {
      s.pkt = null;
      s.hl = s.rows.filter((x) => x.st === 'LISTEN').map((x) => x.key);
      s.active = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CLIENT_BOX: Record<CId, { y: number; pill: number }> = {
  A: { y: 40, pill: 92 },
  B: { y: 40, pill: 124 },
  C: { y: 200, pill: 252 },
  D: { y: 320, pill: 372 },
};

/** Xếp pill thành dòng, xuống dòng khi vượt bề rộng. */
function flow(texts: string[], maxW: number): [number, number][] {
  let x = 0;
  let y = 0;
  return texts.map((t) => {
    const w = textWidth(t) + 14;
    if (x > 0 && x + w > maxW) {
      x = 0;
      y += 28;
    }
    const at: [number, number] = [x, y];
    x += w + 6;
    return at;
  });
}

const CELL_W = [58, 96, 84, 96, 84];
const CELL_NAME = ['giao thức', 'IP nguồn', 'cổng nguồn', 'IP đích', 'cổng đích'];

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const a = s.active;
  const p = s.pkt;

  const pos = (at: At): [number, number] => {
    if (at === 'kernel') return [700, 212];
    if (at === 'nginx') return [540, 94];
    return [248, CLIENT_BOX[at].pill + 10];
  };

  let cx = 332;
  const cells = CELL_W.map((w, i) => {
    const x = cx;
    cx += w + 6;
    return { x, w, i };
  });

  return (
    <Stage label="Port và 5-tuple">
      {/* Clients */}
      <Box x={16} y={40} w={180} h={140} title="Máy 1.2.3.4" sub="2 kết nối" tone="muted" active={a.includes('A') || a.includes('B')} />
      <Box x={16} y={200} w={180} h={100} title="Máy 5.6.7.8" tone="muted" active={a.includes('C')} />
      <Box x={16} y={320} w={180} h={100} title="Máy 9.9.9.9" tone="muted" active={a.includes('D')} dashed={!s.clients.D.on} />
      {(['A', 'B', 'C', 'D'] as CId[]).map((id) => {
        const c = s.clients[id];
        return (
          <g key={id} opacity={c.on ? 1 : 0.5}>
            <Pill x={28} y={CLIENT_BOX[id].pill} text={c.text} tone={c.tone} solid={a.includes(id)} />
            <Wire from={[196, CLIENT_BOX[id].pill + 10]} to={[316, 212]} tone="net" dashed active={a.includes(id)} />
          </g>
        );
      })}
      <Label x={20} y={452} size={11} tone="muted" mono>
        cổng tạm: 32768–60999
      </Label>
      <Label x={20} y={470} size={11} tone="muted" mono>
        (kernel client tự chọn)
      </Label>

      {/* Server */}
      <Box x={300} y={20} w={644} h={500} title={`Server ${SRV}`} sub="1 IP · nhiều tiến trình" tone="hw" />
      <Box x={316} y={70} w={296} h={108} title="nginx" sub="pid 100 · web" tone="app" active={a.includes('nginx')} dim={!s.nginxOn}>
        {flow(s.nginx.map((pp) => pp.text), 272).map(([px, py], i) => {
          const pp = s.nginx[i];
          return <Pill key={pp.id} x={12 + px} y={50 + py} text={pp.text} tone={pp.tone} solid={pp.solid} />;
        })}
      </Box>
      <Box x={624} y={70} w={148} h={108} title="postgres" sub="pid 200" tone="dns" active={a.includes('pg')} dim={!s.pgOn}>
        {s.pg.map((pp) => (
          <Pill key={pp.id} x={12} y={50} text={pp.text} tone={pp.tone} />
        ))}
        {s.pgOn && (
          <text x={12} y={92} className="box-sub">
            cổng 5432
          </text>
        )}
      </Box>
      <Box x={784} y={70} w={144} h={108} title="node app.js" sub="pid 300" tone="app" dashed active={a.includes('node')} dim={!s.node}>
        {s.node && <Pill x={12} y={50} text={s.node.text} tone={s.node.tone} solid={s.node.solid} />}
      </Box>

      <Box x={316} y={190} w={612} h={318} title="Kernel" sub="tra bảng socket theo 5-tuple" tone="kernel" active={a.includes('kernel')} />
      {cells.map((c) => (
        <g key={c.i} className={`tone-${s.tuple ? 'kernel' : 'muted'}`}>
          <rect
            x={c.x}
            y={238}
            width={c.w}
            height={40}
            rx={6}
            style={{ fill: s.tuple ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeDasharray: s.tuple ? undefined : '4 3' }}
          />
          <text x={c.x + c.w / 2} y={251} textAnchor="middle" fontSize={10} style={{ fill: 'var(--muted)' }}>
            {CELL_NAME[c.i]}
          </text>
          <text x={c.x + c.w / 2} y={270} textAnchor="middle" fontSize={12} fontWeight={700} className="mono">
            {s.tuple ? s.tuple[c.i] : '?'}
          </text>
        </g>
      ))}
      {s.verdict && <Pill x={794} y={248} text={s.verdict.text} tone={s.verdict.tone} solid={s.verdict.tone === 'ok'} />}

      <Html x={330} y={290} w={586} h={210}>
        <MiniTable
          title="Bảng socket TCP của kernel (như ss -tan)"
          tone="kernel"
          head={['local', 'remote', 'trạng thái', 'giao cho']}
          rows={s.rows.map((x) => [
            x.local,
            x.remote,
            x.st,
            <span key="to" style={{ color: s.warn.includes(x.key) ? 'var(--c-danger)' : undefined, fontWeight: s.hl.includes(x.key) ? 700 : 400 }}>
              {x.to}
            </span>,
          ])}
          highlight={s.rows.map((x, i) => (s.hl.includes(x.key) || s.warn.includes(x.key) ? i : -1)).filter((i) => i >= 0)}
        />
      </Html>

      {p && <Packet key={p.key} x={pos(p.at)[0]} y={pos(p.at)[1]} layers={p.layers} caption={p.at === 'kernel' || p.at === 'nginx' ? undefined : p.caption} />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần cổng?</h2>
      <p>
        IP đưa gói tới đúng <b>máy</b>. Trên máy đó có hàng chục chương trình mạng, và một chương trình như nginx có thể giữ hàng chục nghìn
        kết nối. Kernel phải giao từng gói cho đúng <b>socket</b>, nếu không request của người này sẽ lẫn vào phản hồi của người khác. Việc
        này gọi là <b>demultiplexing</b> (tách luồng).
      </p>

      <h2>5-tuple</h2>
      <p>
        Mỗi kết nối TCP được định danh duy nhất bởi <b>(giao thức, IP nguồn, cổng nguồn, IP đích, cổng đích)</b>. Hai kết nối chỉ cần khác
        nhau một trường là kernel phân biệt được. Vì vậy:
      </p>
      <ul>
        <li>Một server nghe :80 nhận được rất nhiều kết nối mà không tốn thêm cổng nào.</li>
        <li>Một máy client có thể mở nhiều kết nối tới cùng server, mỗi kết nối một cổng tạm khác nhau.</li>
        <li>Hai client khác máy dùng trùng cổng nguồn cũng không sao, vì IP nguồn khác.</li>
      </ul>

      <h2>Kernel tra theo thứ tự nào?</h2>
      <table>
        <thead>
          <tr>
            <th>Bước</th>
            <th>Tra bằng</th>
            <th>Kết quả</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>1. Established</td>
            <td>Đủ 5-tuple (bảng băm)</td>
            <td>Giao payload vào recv buffer của socket kết nối</td>
          </tr>
          <tr>
            <td>2. Listening</td>
            <td>(giao thức, IP đích, cổng đích)</td>
            <td>Nếu là SYN: tạo kết nối mới trong SYN queue</td>
          </tr>
          <tr>
            <td>3. Không có gì</td>
            <td>-</td>
            <td>TCP: gửi RST → client thấy ECONNREFUSED. UDP: gửi ICMP port unreachable</td>
          </tr>
        </tbody>
      </table>

      <h2>Cổng tạm (ephemeral port)</h2>
      <p>
        Client hiếm khi <code>bind()</code>. Khi <code>connect()</code>, kernel tự chọn một cổng trống trong dải{' '}
        <code>net.ipv4.ip_local_port_range</code> (mặc định 32768–60999 trên Linux, khoảng 28 nghìn cổng). Một máy gọi liên tục tới{' '}
        <b>cùng</b> một <code>IP:cổng</code> mà không dùng lại kết nối có thể cạn cổng tạm, nhất là khi các kết nối cũ còn nằm ở TIME_WAIT.
        Connection pool và keep-alive giải quyết chuyện này.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <code>EADDRINUSE</code>: đã có socket khác giữ cổng đó (một bản server cũ chưa tắt?). Tìm thủ phạm bằng{' '}
          <code>ss -ltnp | grep :80</code>.
        </li>
        <li>
          <code>ECONNREFUSED</code>: máy đích trả RST vì không ai nghe. Kiểm tra service có chạy không, và có bind <code>0.0.0.0</code>{' '}
          hay chỉ <code>127.0.0.1</code> (chỉ nhận kết nối từ chính máy đó, lỗi rất hay gặp khi chạy trong Docker).
        </li>
        <li>
          <code>ETIMEDOUT</code>: không có phản hồi nào, thường do firewall bỏ gói hoặc sai IP.
        </li>
        <li>
          <code>EADDRNOTAVAIL</code> phía client: hết cổng tạm.
        </li>
        <li>TCP :80 và UDP :80 là hai thứ khác nhau; giao thức cũng là một phần của tuple (HTTP/3 chạy trên UDP 443).</li>
      </ul>

      <h2>Góc senior: cạn cổng tạm, NAT và load balancer</h2>
      <ul>
        <li>
          Giới hạn ~28 000 cổng tạm áp dụng cho <b>mỗi bộ (IP nguồn, IP đích, cổng đích)</b>. Cùng một cổng tạm vẫn dùng lại được cho đích
          khác. Vì vậy server nhận vào không bao giờ cạn cổng; service gọi <b>một</b> upstream (DB, Redis, API nội bộ) thì có thể.
        </li>
        <li>
          Cộng thêm TIME_WAIT 60 s, tốc độ mở kết nối mới tối đa tới một đích chỉ khoảng 28 000 / 60 ≈ <b>470 kết nối/giây</b> (bài{' '}
          <a href="#/lesson/tcp-teardown">TCP teardown</a>). Chữa: connection pool, keep-alive; chữa cháy: nới{' '}
          <code>ip_local_port_range</code>, <code>tcp_tw_reuse</code>, thêm IP nguồn.
        </li>
        <li>
          <b>NAT / SNAT cũng là một bảng 5-tuple</b>: NAT gateway của cloud, kube-proxy, Docker đều đổi IP:cổng nguồn và phải nhớ ánh xạ
          trong bảng <code>conntrack</code>. Nhiều pod sau một IP NAT gọi cùng một API ngoài sẽ chia nhau một dải cổng; cạn thì kết nối mới bị drop
          hoặc timeout. Theo dõi <code>nf_conntrack_count</code> / <code>nf_conntrack_max</code>.
        </li>
        <li>
          <b>Load balancer L4</b> chọn backend bằng băm 5-tuple: mọi gói của cùng một kết nối luôn tới cùng một backend. Đây cũng là cách{' '}
          <code>SO_REUSEPORT</code> chia kết nối giữa các worker.
        </li>
        <li>
          Client bind một IP nguồn cụ thể để nhân số cổng: đặt <code>IP_BIND_ADDRESS_NO_PORT</code> trước <code>bind()</code> để kernel chỉ
          chọn cổng lúc <code>connect()</code> (khi đã biết đích), tránh cạn cổng sớm.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Server nghe cổng 80 có bị giới hạn 65 535 kết nối không?</b> Không. Mỗi kết nối khác nhau ở IP/cổng client; giới hạn thật là fd,
          bộ nhớ, CPU.
        </li>
        <li>
          <b>ECONNREFUSED và ETIMEDOUT khác nhau thế nào?</b> Refused: máy đích trả RST, không ai nghe cổng. Timeout: không có phản hồi, gói bị
          drop (firewall, sai IP, máy chết).
        </li>
        <li>
          <b>Vì sao app trong Docker nghe 127.0.0.1 thì không truy cập được từ ngoài?</b> 127.0.0.1 trong container là loopback của chính
          container; phải bind <code>0.0.0.0</code>.
        </li>
        <li>
          <b>SO_REUSEADDR và SO_REUSEPORT khác nhau thế nào?</b> REUSEADDR: bind lại khi còn TIME_WAIT. REUSEPORT: nhiều socket cùng LISTEN một
          cổng để chia tải.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Socket đang LISTEN và tiến trình sở hữu
ss -ltnp

# Mọi kết nối TCP với đủ 4 địa chỉ (cộng giao thức = 5-tuple)
ss -tan

# Đếm số kết nối tới cổng 80 theo trạng thái
ss -tan 'sport = :80' | awk '{print $1}' | sort | uniq -c

# Dải cổng tạm, và số kết nối đang dùng cổng tạm tới một upstream
sysctl net.ipv4.ip_local_port_range
ss -tan dst 10.0.0.5:5432 | wc -l

# Bảng NAT/conntrack (trên host chạy Docker/K8s)
sudo conntrack -C; sysctl net.netfilter.nf_conntrack_max

# Xem RST khi gọi cổng không ai nghe
sudo tcpdump -ni any 'tcp port 8081'`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'socket-port',
  section: 'net',
  order: 152,
  stage: 5,
  level: 'Junior',
  title: 'Port & 5-tuple: kernel giao gói cho đúng socket',
  short: 'Port & 5-tuple',
  summary: 'Một máy có hàng trăm kết nối. Kernel dựa vào 5-tuple để giao từng gói tin cho đúng socket, đúng tiến trình.',
  code: [
    { name: 'demux.txt', lang: 'text', source: DEMUX, caption: 'Kernel làm gì khi một segment TCP tới (giả mã)' },
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Server nghe cổng 80' },
    { name: 'client', lang: 'go', source: '', variants: CLIENT, caption: 'Client: kernel tự chọn cổng nguồn' },
  ],
  inputs: [
    {
      key: 'packet',
      label: 'Gói tin gửi tới server',
      type: 'select',
      options: [
        { value: 'A', label: 'Từ client A (1.2.3.4:51000)' },
        { value: 'B', label: 'Từ client B (1.2.3.4:51001)' },
        { value: 'C', label: 'Từ client C (5.6.7.8:51000)' },
        { value: 'new', label: 'SYN mới từ D tới :80' },
        { value: 'closed', label: 'D gọi cổng 8081 (không ai nghe) → RST' },
      ],
    },
  ],
  defaults: { packet: 'C' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'kernel', label: 'Kernel / bảng socket' },
    { tone: 'app', label: 'Tiến trình (user space)' },
    { tone: 'net', label: 'Mạng / IP' },
    { tone: 'danger', label: 'Lỗi / mơ hồ' },
    { tone: 'ok', label: 'Khớp' },
  ],
};

export default lesson;
