import type { ReactNode } from 'react';
import type { CodeFile, InputValues, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import type { LogEntry } from '../engine/types';
import { Box, Html, Label, Packet, Pill, Slots, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface Pkt {
  key: string;
  layers: PacketLayer[];
  dir: 'fwd' | 'back';
  t0: number;
  t1: number;
  lostAt?: number;
  detour?: boolean;
}

interface S {
  t: number;
  pkts: Pkt[];
  toSend: string[];
  unacked: string[];
  ooo: string[];
  delivered: string[];
  expect: number;
  dup: number;
  cState: string;
  sState: string;
  sent: number;
  retx: number;
  lost: number;
  timer: string;
  hl: string[];
  done: boolean;
}

const OW = 50; // trễ một chiều (ms)
const GAP = 12; // khoảng cách giữa hai lần gửi (ms)
const X0 = 275;
const X1 = 685;
const FWD_Y = 150;
const BACK_Y = 300;
const LOST_Y = 225;
const DETOUR_C: [number, number] = [480, 40];

const UDP: CodeFile['variants'] = {
  go: {
    file: 'udp.go',
    source: `// udp.go: gửi 5 tin nhắn bằng UDP «head»
s, _ := net.ListenUDP("udp", nil) // socket SOCK_DGRAM, không có connect «socket»
dst := &net.UDPAddr{IP: net.ParseIP("203.0.113.10"), Port: 9000}
for i := 1; i <= 5; i++ { «sendloop»
	s.WriteToUDP([]byte(fmt.Sprintf("M%d", i)), dst) // sendto(): gửi ngay «send»
}

// --- bên nhận ---
r, _ := net.ListenUDP("udp", &net.UDPAddr{Port: 9000})
buf := make([]byte, 2048)
for { «loop»
	n, addr, _ := r.ReadFromUDP(buf) // recvfrom(): mỗi lần đúng 1 datagram «recv»
	handle(buf[:n], addr)            // có thể thiếu, có thể lộn thứ tự «handle»
}
`,
  },
  node: {
    file: 'udp.ts',
    source: `// udp.ts: gửi 5 tin nhắn bằng UDP «head»
import dgram from "node:dgram";
const s = dgram.createSocket("udp4"); // SOCK_DGRAM, không có connect «socket»
for (let i = 1; i <= 5; i++) { «sendloop»
  s.send("M" + i, 9000, "203.0.113.10"); // sendto(): gửi ngay «send»
}

// --- bên nhận ---
const r = dgram.createSocket("udp4");
r.bind(9000);
r.on("message", (data, rinfo) => { // recvfrom(): mỗi lần đúng 1 datagram «loop,recv»
  handle(data, rinfo);             // có thể thiếu, có thể lộn thứ tự «handle»
});
`,
  },
  java: {
    file: 'Udp.java',
    source: `// Udp.java: gửi 5 tin nhắn bằng UDP «head»
var s = new DatagramSocket(); // SOCK_DGRAM, không có connect «socket»
var dst = new InetSocketAddress("203.0.113.10", 9000);
for (int i = 1; i <= 5; i++) { «sendloop»
    byte[] msg = ("M" + i).getBytes();
    s.send(new DatagramPacket(msg, msg.length, dst)); // sendto(): gửi ngay «send»
}

// --- bên nhận ---
var r = new DatagramSocket(9000);
var pkt = new DatagramPacket(new byte[2048], 2048);
while (true) { «loop»
    r.receive(pkt); // recvfrom(): mỗi lần đúng 1 datagram «recv»
    handle(pkt);    // có thể thiếu, có thể lộn thứ tự «handle»
}
`,
  },
  csharp: {
    file: 'Udp.cs',
    source: `// Udp.cs: gửi 5 tin nhắn bằng UDP «head»
using var s = new UdpClient(); // SOCK_DGRAM, không có connect «socket»
for (int i = 1; i <= 5; i++) «sendloop»
{
    var msg = Encoding.UTF8.GetBytes($"M{i}");
    await s.SendAsync(msg, msg.Length, "203.0.113.10", 9000); // sendto(): gửi ngay «send»
}

// --- bên nhận ---
using var r = new UdpClient(9000);
while (true) «loop»
{
    var res = await r.ReceiveAsync(); // recvfrom(): mỗi lần đúng 1 datagram «recv»
    Handle(res.Buffer);               // có thể thiếu, có thể lộn thứ tự «handle»
}
`,
  },
  rust: {
    file: 'udp.rs',
    source: `// udp.rs: gửi 5 tin nhắn bằng UDP (tokio) «head»
let s = UdpSocket::bind("0.0.0.0:0").await?; // SOCK_DGRAM, không có connect «socket»
for i in 1..=5 { «sendloop»
    s.send_to(format!("M{i}").as_bytes(), "203.0.113.10:9000").await?; // sendto(): gửi ngay «send»
}

// --- bên nhận ---
let r = UdpSocket::bind("0.0.0.0:9000").await?;
let mut buf = [0u8; 2048];
loop { «loop»
    let (n, addr) = r.recv_from(&mut buf).await?; // recvfrom(): mỗi lần đúng 1 datagram «recv»
    handle(&buf[..n], addr);                      // có thể thiếu, có thể lộn thứ tự «handle»
}
`,
  },
};

const TCP: CodeFile['variants'] = {
  go: {
    file: 'tcp.go',
    source: `// tcp.go: gửi 5 tin nhắn bằng TCP «head»
conn, _ := net.Dial("tcp", "203.0.113.10:9000") // socket() + connect(): bắt tay 3 bước, tốn 1 RTT «socket,connect»
for i := 1; i <= 5; i++ { «sendloop»
	fmt.Fprintf(conn, "M%d", i) // vào send buffer, kernel lo phần còn lại «send»
}

// --- bên nhận ---
ln, _ := net.Listen("tcp", ":9000") // socket + bind + listen «listen»
c, _ := ln.Accept()
buf := make([]byte, 4096)
for n, err := c.Read(buf); err == nil; n, err = c.Read(buf) { // dòng byte: không có ranh giới tin nhắn «recv»
	handle(buf[:n]) // luôn đủ và đúng thứ tự «handle»
}
`,
  },
  node: {
    file: 'tcp.ts',
    source: `// tcp.ts: gửi 5 tin nhắn bằng TCP «head»
import net from "node:net";
const s = new net.Socket(); // SOCK_STREAM «socket»
s.connect(9000, "203.0.113.10"); // bắt tay 3 bước: tốn 1 RTT «connect»
for (let i = 1; i <= 5; i++) { «sendloop»
  s.write("M" + i); // vào send buffer, kernel lo phần còn lại «send»
}

// --- bên nhận ---
net.createServer((conn) => {   // accept()
  conn.on("data", (data) => {  // dòng byte: không có ranh giới tin nhắn «recv»
    handle(data);              // luôn đủ và đúng thứ tự «handle»
  });
}).listen(9000); // socket + bind + listen «listen»
`,
  },
  java: {
    file: 'Tcp.java',
    source: `// Tcp.java: gửi 5 tin nhắn bằng TCP «head»
var s = new Socket(); // SOCK_STREAM «socket»
s.connect(new InetSocketAddress("203.0.113.10", 9000)); // bắt tay 3 bước: tốn 1 RTT «connect»
var out = s.getOutputStream();
for (int i = 1; i <= 5; i++) { «sendloop»
    out.write(("M" + i).getBytes()); // vào send buffer, kernel lo phần còn lại «send»
}

// --- bên nhận ---
var srv = new ServerSocket(9000); // socket + bind + listen «listen»
var conn = srv.accept();
byte[] buf = new byte[4096];
for (int n; (n = conn.getInputStream().read(buf)) != -1; ) { // dòng byte: không có ranh giới «recv»
    handle(buf, n); // luôn đủ và đúng thứ tự «handle»
}
`,
  },
  csharp: {
    file: 'Tcp.cs',
    source: `// Tcp.cs: gửi 5 tin nhắn bằng TCP «head»
using var s = new TcpClient(); // SOCK_STREAM «socket»
await s.ConnectAsync("203.0.113.10", 9000); // bắt tay 3 bước: tốn 1 RTT «connect»
var stream = s.GetStream();
for (int i = 1; i <= 5; i++) «sendloop»
    await stream.WriteAsync(Encoding.UTF8.GetBytes($"M{i}")); // vào send buffer, kernel lo phần còn lại «send»

// --- bên nhận ---
var srv = new TcpListener(IPAddress.Any, 9000);
srv.Start(); // socket + bind + listen «listen»
using var conn = await srv.AcceptTcpClientAsync();
var buf = new byte[4096];
int n;
while ((n = await conn.GetStream().ReadAsync(buf)) > 0) // dòng byte: không có ranh giới tin nhắn «recv»
    Handle(buf.AsSpan(0, n)); // luôn đủ và đúng thứ tự «handle»
`,
  },
  rust: {
    file: 'tcp.rs',
    source: `// tcp.rs: gửi 5 tin nhắn bằng TCP (tokio) «head»
let sock = TcpSocket::new_v4()?; // SOCK_STREAM «socket»
let mut s = sock.connect("203.0.113.10:9000".parse()?).await?; // bắt tay 3 bước: tốn 1 RTT «connect»
for i in 1..=5 { «sendloop»
    s.write_all(format!("M{i}").as_bytes()).await?; // vào send buffer, kernel lo phần còn lại «send»
}

// --- bên nhận ---
let srv = TcpListener::bind("0.0.0.0:9000").await?; // socket + bind + listen «listen»
let (mut conn, _) = srv.accept().await?;
let mut buf = [0u8; 4096];
while let n @ 1.. = conn.read(&mut buf).await? { // dòng byte: không có ranh giới tin nhắn «recv»
    handle(&buf[..n]); // luôn đủ và đúng thứ tự «handle»
}
`,
  },
};

const MSGS = ['M1', 'M2', 'M3', 'M4', 'M5'];

function build(inputs: InputValues) {
  const tcp = String(inputs.proto ?? 'udp') === 'tcp';
  const bad = Boolean(inputs.loss ?? true);
  const r = recorder<S>({
    t: 0,
    pkts: [],
    toSend: [...MSGS],
    unacked: [],
    ooo: [],
    delivered: [],
    expect: 1,
    dup: 0,
    cState: tcp ? 'CLOSED' : 'không kết nối',
    sState: tcp ? 'LISTEN' : 'bind :9000',
    sent: 0,
    retx: 0,
    lost: 0,
    timer: '',
    hl: [],
    done: false,
  });
  const s = r.state;
  const at = (
    t: number,
    opts: { title: string; note: ReactNode; code?: string; log?: LogEntry | LogEntry[] },
    mutate?: (s: S) => void,
  ) =>
    r.step(opts, (st) => {
      st.t = t;
      mutate?.(st);
    });
  const F = tcp ? 'tcp' : 'udp';

  /* ---------- Mở đầu ---------- */
  r.step({
    title: `Gửi 5 tin nhắn bằng ${tcp ? 'TCP' : 'UDP'} qua mạng ${bad ? 'chập chờn' : 'ổn định'}`,
    note: (
      <>
        <p>
          App bên trái muốn gửi 5 tin nhắn <code>M1…M5</code> cho app bên phải. Trễ một chiều là {OW} ms, nghĩa là RTT (đi và về) là{' '}
          {OW * 2} ms.{' '}
          {bad ? (
            <>
              Mạng đang <b>chập chờn</b>: một router quá tải sẽ <b>vứt</b> một gói, và một gói khác bị đẩy sang đường vòng nên tới{' '}
              <b>muộn</b>.
            </>
          ) : (
            <>Mạng đang ổn định: không mất, không lộn thứ tự.</>
          )}
        </p>
        <p>
          Cả TCP và UDP đều chạy trên IP, mà IP chỉ "cố gắng hết sức" (best effort): không hứa giao tới, không hứa đúng thứ tự. Khác
          biệt nằm ở chỗ tầng Transport có <b>bù lại</b> cho IP hay không.
        </p>
      </>
    ),
    code: `${F}:@head`,
  });

  if (!tcp) {
    r.step(
      {
        title: 'Header UDP: chỉ 8 byte',
        note: (
          <>
            <p>
              UDP thêm đúng 4 trường: cổng nguồn, cổng đích, độ dài, checksum. Không có số thứ tự, không có ACK, không có cửa sổ. UDP chỉ
              làm hai việc: <b>đưa tới đúng cổng</b> và <b>phát hiện dữ liệu hỏng</b> (hỏng thì vứt).
            </p>
            <p>
              Không cần <code>connect()</code>: tạo socket <code>SOCK_DGRAM</code> rồi <code>sendto()</code> ngay. Kernel không giữ trạng thái
              kết nối nào.
            </p>
          </>
        ),
        code: 'udp:@socket',
        log: log.os('socket(AF_INET, SOCK_DGRAM) = 3'),
      },
      () => {
        s.hl = ['u-sport', 'u-dport', 'u-len', 'u-sum'];
      },
    );

    // Gửi
    const sendUdp = (i: number) => {
      const t0 = i * GAP;
      const m = MSGS[i];
      const detour = bad && i === 3;
      const lost = bad && i === 1;
      const p: Pkt = { key: `u${i}`, layers: ['UDP', m], dir: 'fwd', t0, t1: t0 + (detour ? OW + 40 : OW), detour };
      if (lost) p.lostAt = t0 + OW / 2;
      at(
        t0,
        {
          title: `sendto(${m}): gói đi ngay`,
          note:
            i === 0 ? (
              <p>
                <code>sendto()</code> trả về ngay khi kernel đẩy datagram xuống IP. Không chờ ai trả lời, không giữ bản sao. Gói đầu tiên đã lên
                đường sau <b>0 ms</b> chuẩn bị: đây là điểm mạnh lớn nhất của UDP.
              </p>
            ) : detour ? (
              <p>
                {m} rời máy. Router ở giữa đẩy nó sang một <b>đường vòng</b> dài hơn (cân bằng tải, đổi tuyến…). Nó sẽ tới muộn hơn các gói
                gửi sau nó. IP cho phép chuyện này xảy ra.
              </p>
            ) : (
              <p>
                {m} rời máy {i * GAP} ms sau {MSGS[0]}. Các gói nối đuôi nhau trên đường truyền, không gói nào phải chờ gói trước được xác
                nhận.
              </p>
            ),
          code: 'udp:@sendloop,@send',
          log: log.os(`sendto(${m}) = 2`),
        },
        (st) => {
          st.pkts.push(p);
          st.toSend = st.toSend.filter((x) => x !== m);
          st.sent += 1;
          st.hl = [];
        },
      );
    };
    sendUdp(0);
    sendUdp(1);
    sendUdp(2);
    sendUdp(3);
    if (bad)
      at(
        GAP + OW / 2,
        {
          title: 'Router quá tải: M2 bị vứt',
          note: (
            <>
              <p>
                Hàng đợi của router đầy, gói M2 bị <b>bỏ</b>. Router không báo cho ai. Với UDP, sẽ <b>không ai</b> phát hiện ra: bên gửi đã quên
                M2 từ lâu, bên nhận thì không biết là có M2.
              </p>
            </>
          ),
          log: log.warn('router: queue full → drop M2'),
        },
        (st) => {
          st.lost += 1;
        },
      );
    sendUdp(4);

    // Nhận
    const order = bad ? [0, 2, 4, 3] : [0, 1, 2, 3, 4];
    for (const i of order) {
      const m = MSGS[i];
      const t1 = s.pkts.find((p) => p.key === `u${i}`)!.t1;
      const pos = order.indexOf(i);
      const outOfOrder = bad && (i === 2 || i === 4 || i === 3);
      at(
        t1,
        {
          title: `${m} tới: app nhận ngay${outOfOrder && i !== 2 ? ' (sai thứ tự)' : ''}`,
          note:
            pos === 0 ? (
              <p>
                {m} tới sau {OW} ms. Kernel kiểm tra checksum, thấy cổng 9000 có socket đang chờ, đưa datagram vào hàng đợi.{' '}
                <code>recvfrom()</code> trả về <b>đúng một datagram</b>: ranh giới tin nhắn được giữ nguyên, gửi 5 lần thì nhận 5 lần.
              </p>
            ) : bad && i === 2 ? (
              <p>
                M3 tới. UDP không có số thứ tự nên kernel <b>không hề biết</b> M2 đang thiếu. M3 được giao cho app ngay. Nếu app cần biết thứ tự,
                app phải tự đánh số trong dữ liệu.
              </p>
            ) : bad && i === 4 ? (
              <p>
                M5 tới <b>trước</b> M4, vì M4 đang đi đường vòng. App nhận M5 ngay. Với âm thanh, video hay vị trí nhân vật trong game, đây
                thường là điều <b>tốt</b>: dữ liệu mới nhất tới sớm nhất.
              </p>
            ) : bad && i === 3 ? (
              <p>
                M4 tới muộn ({t1} ms), sau cả M5. App nhận được <b>M1, M3, M5, M4</b>: thiếu M2 và lộn thứ tự. Với game, M4 là vị trí cũ nên app
                thường bỏ qua luôn.
              </p>
            ) : (
              <p>
                {m} tới đúng thứ tự vì mạng ổn định. Mỗi gói tới cách nhau {GAP} ms, đúng như lúc gửi. Không có bước chờ, không có ACK nào quay
                lại.
              </p>
            ),
          code: 'udp:@loop,@recv,@handle',
          log: log.net(`recvfrom → ${m}`),
        },
        (st) => {
          st.delivered.push(m);
        },
      );
    }

    at(
      s.t,
      {
        title: 'Bên gửi không biết gì cả',
        note: (
          <>
            <p>
              Nhìn sang trái: không có buffer chờ, không có ACK, không có bộ hẹn giờ. Bên gửi <b>không thể biết</b> {bad ? 'M2 đã mất' : 'các gói đã tới'}.
              Đó vừa là điểm yếu (không tin cậy), vừa là điểm mạnh: kernel gần như không tốn tài nguyên cho mỗi "kết nối", một server UDP
              có thể phục vụ rất nhiều client.
            </p>
            <p className="muted">UDP cũng không có congestion control: gửi bao nhiêu tuỳ app, kể cả khi mạng đang nghẽn.</p>
          </>
        ),
        code: 'udp:@sendloop,@send',
      },
      (st) => {
        st.hl = [];
      },
    );
    at(
      s.t,
      {
        title: 'Muốn tin cậy trên UDP? Tự làm',
        note: (
          <p>
            Nếu app cần đủ và đúng thứ tự, app phải tự thêm số thứ tự, tự gửi ACK, tự đặt hẹn giờ và gửi lại. Nói cách khác là tự viết lại
            một phần TCP. Đó chính là điều <b>QUIC</b> (nền của HTTP/3) làm: chạy trên UDP, nhưng tự xây tin cậy, mã hoá và nhiều stream độc
            lập trong user space.
          </p>
        ),
        code: 'udp:@recv,@handle',
      },
    );
    at(
      s.t,
      {
        title: `Tổng kết UDP: ${bad ? '4/5 tin, lộn thứ tự' : '5/5 tin, nhờ mạng tốt'}, xong sau ${s.t} ms`,
        note: (
          <>
            <p>
              UDP: không bắt tay, header 8 byte, gói đầu đi ngay ở 0 ms, tin cuối tới ở {s.t} ms.{' '}
              {bad ? 'Nhưng M2 mất vĩnh viễn và M4/M5 lộn thứ tự.' : 'Mạng tốt nên mọi tin tới đủ, nhưng đó là may mắn, không phải lời hứa.'}
            </p>
            <p>
              Thử đổi Inputs: chọn <b>TCP</b> với cùng điều kiện mạng để so sánh, hoặc {bad ? 'tắt' : 'bật'} <b>mạng chập chờn</b>.
            </p>
          </>
        ),
        code: 'udp:@head',
        log: bad ? log.warn(`UDP: app nhận ${s.delivered.join(' ')} · mất 1`) : log.ok(`UDP: app nhận ${s.delivered.join(' ')}`),
      },
      (st) => {
        st.done = true;
      },
    );
    return r.frames;
  }

  /* ================= TCP ================= */
  r.step(
    {
      title: 'Header TCP: 20 byte',
      note: (
        <>
          <p>
            Ngoài cổng và checksum như UDP, TCP thêm: <b>seq</b> (byte này nằm ở đâu trong dòng dữ liệu), <b>ack</b> (tôi đã nhận liên tục
            tới đâu), <b>flags</b> (SYN, ACK, FIN, RST…), <b>window</b> (tôi còn nhận được bao nhiêu). Mỗi trường là một công cụ để bù lại
            cho IP.
          </p>
          <p className="muted">
            Để dễ nhìn, bài này đánh số theo segment (#1…#5). TCP thật đánh số theo <b>byte</b>; xem bài{' '}
            <a href="#/lesson/tcp-handshake">Bắt tay, SEQ & ACK</a>.
          </p>
        </>
      ),
      code: 'tcp:@socket',
      log: log.os('socket(AF_INET, SOCK_STREAM) = 3'),
    },
    () => {
      s.hl = ['t-seq', 't-ack', 't-flags', 't-win'];
    },
  );

  at(
    0,
    {
      title: 'connect(): gửi SYN, chưa gửi được dữ liệu',
      note: (
        <p>
          TCP phải <b>thiết lập kết nối</b> trước: hai bên thống nhất số thứ tự ban đầu và cấp bộ nhớ cho buffer. Kernel gửi gói{' '}
          <b>SYN</b>. Các tin nhắn vẫn nằm chờ trong app.
        </p>
      ),
      code: 'tcp:@connect',
      log: log.net('SYN →'),
    },
    (st) => {
      st.hl = ['t-flags'];
      st.cState = 'SYN_SENT';
      st.pkts.push({ key: 'syn', layers: ['SYN'], dir: 'fwd', t0: 0, t1: OW });
    },
  );
  at(
    OW,
    {
      title: 'Server trả SYN-ACK',
      note: (
        <p>
          Kernel server thấy SYN tới cổng 9000 đang <code>LISTEN</code>, trả về <b>SYN-ACK</b>: "tôi đồng ý, và đây là số thứ tự của tôi".
          Đã {OW} ms trôi qua mà chưa có byte dữ liệu nào được gửi.
        </p>
      ),
      code: 'tcp:@listen',
      log: log.net('← SYN-ACK'),
    },
    (st) => {
      st.sState = 'SYN_RCVD';
      st.pkts.push({ key: 'synack', layers: ['SYN-ACK'], dir: 'back', t0: OW, t1: OW * 2 });
    },
  );
  at(
    OW * 2,
    {
      title: 'ACK: kết nối mở sau 1 RTT, dữ liệu vào send buffer',
      note: (
        <>
          <p>
            Client nhận SYN-ACK, gửi <b>ACK</b>, chuyển sang <code>ESTABLISHED</code>. <code>connect()</code> trả về sau <b>{OW * 2} ms</b>{' '}
            (1 RTT). Với UDP, lúc này cả 5 gói đã tới nơi.
          </p>
          <p>
            Vòng lặp gọi lệnh ghi socket (<code>write()</code>) 5 lần. Kernel <b>chép</b> dữ liệu vào <b>send buffer</b> và gán số thứ tự #1…#5. Bản sao được
            giữ lại cho tới khi có ACK, để còn gửi lại nếu mất.
          </p>
        </>
      ),
      code: 'tcp:@sendloop,@send',
      log: [log.net('ACK →'), log.os('ESTABLISHED; write ×5 → send buffer')],
    },
    (st) => {
      st.cState = 'ESTABLISHED';
      st.pkts.push({ key: 'ack0', layers: ['ACK'], dir: 'fwd', t0: OW * 2, t1: OW * 3 });
      st.toSend = [];
      st.unacked = ['#1', '#2', '#3', '#4', '#5'];
      st.hl = [];
    },
  );

  const T0 = OW * 2 + 10; // 110
  const sendT = (i: number) => T0 + i * GAP;
  const arriveT = (i: number) => sendT(i) + (bad && i === 3 ? OW + 40 : OW);
  for (let i = 0; i < 5; i++) {
    const t0 = sendT(i);
    const lost = bad && i === 1;
    const detour = bad && i === 3;
    const p: Pkt = { key: `d${i}`, layers: [`TCP #${i + 1}`, MSGS[i]], dir: 'fwd', t0, t1: arriveT(i), detour };
    if (lost) p.lostAt = t0 + OW / 2;
    at(
      t0,
      {
        title: `Gửi segment #${i + 1}${i === 4 ? ', server ESTABLISHED' : ''}`,
        note:
          i === 0 ? (
            <p>
              Kernel gửi segment #1 và <b>bật bộ hẹn giờ gửi lại</b> (RTO). Nếu hết giờ mà chưa có ACK, nó sẽ gửi lại. TCP không chờ ACK của #1
              rồi mới gửi #2: nó được gửi liên tiếp nhiều segment, miễn là nằm trong <b>cửa sổ</b> (bài{' '}
              <a href="#/lesson/congestion-control">Flow & congestion control</a>).
            </p>
          ) : detour ? (
            <p>
              #4 bị đẩy sang <b>đường vòng</b>, sẽ tới muộn. Mạng bên dưới vẫn y hệt như với UDP: TCP không làm mạng tốt hơn, nó chỉ{' '}
              <b>che</b> lỗi của mạng.
            </p>
          ) : i === 4 ? (
            <p>
              #5 rời máy. ACK của bắt tay đã tới server: server cũng <code>ESTABLISHED</code>, và <code>accept()</code> trả về socket
              mới.
            </p>
          ) : (
            <p>Segment #{i + 1} lên đường ngay sau #{i}. Bản gốc vẫn nằm trong send buffer.</p>
          ),
        code: 'tcp:@send',
        log: log.net(`TCP #${i + 1} →`),
      },
      (st) => {
        st.pkts.push(p);
        st.sent += 1;
        if (i === 0) st.timer = 'RTO đang chạy';
        if (i === 4) st.sState = 'ESTABLISHED';
      },
    );
    if (bad && i === 3) {
      at(
        sendT(1) + OW / 2,
        {
          title: 'Router quá tải: #2 bị vứt',
          note: (
            <p>
              Giống hệt kịch bản UDP: router vứt segment #2 và không báo ai. Khác biệt là bên gửi <b>vẫn giữ bản sao</b> của #2 trong send
              buffer, và bên nhận sẽ <b>nhận ra lỗ hổng</b> nhờ số thứ tự.
            </p>
          ),
          log: log.warn('router: queue full → drop #2'),
        },
        (st) => {
          st.lost += 1;
        },
      );
    }
  }

  // Phía nhận + ACK
  const ackPkt = (key: string, n: number, t0: number): Pkt => ({ key, layers: [`ACK ${n}`], dir: 'back', t0, t1: t0 + OW });

  if (!bad) {
    for (let i = 0; i < 5; i++) {
      const t1 = arriveT(i);
      at(
        t1,
        {
          title: `#${i + 1} tới đúng thứ tự → giao cho app, gửi ACK ${i + 2}`,
          note:
            i === 0 ? (
              <p>
                #1 tới. Đúng số đang chờ nên kernel đưa {MSGS[0]} vào recv buffer cho app đọc, rồi gửi <b>ACK 2</b>: "tôi đã nhận đủ tới #1,
                tiếp theo hãy gửi #2". ACK của TCP luôn nói <b>số tiếp theo cần nhận</b>.
              </p>
            ) : (
              <p>
                #{i + 1} tới đúng thứ tự, giao ngay cho app. ACK {i + 2} quay về. {i === 4 && 'Cả 5 tin đã tới đủ.'}
              </p>
            ),
          code: 'tcp:@recv,@handle',
          log: [log.net(`#${i + 1} → app`), log.net(`← ACK ${i + 2}`)],
        },
        (st) => {
          st.delivered.push(MSGS[i]);
          st.expect = i + 2;
          st.pkts.push(ackPkt(`a${i}`, i + 2, t1));
          st.hl = ['t-ack'];
        },
      );
    }
    at(
      arriveT(0) + OW,
      {
        title: 'ACK 2 về: xoá #1 khỏi send buffer',
        note: (
          <p>
            Bên gửi nhận ACK 2, biết chắc #1 đã tới, nên <b>xoá bản sao #1</b> khỏi send buffer và đặt lại bộ hẹn giờ cho segment cũ nhất
            còn chờ. Bộ nhớ của send buffer chỉ được giải phóng khi có ACK.
          </p>
        ),
        code: 'tcp:@send',
        log: log.net('ACK 2: #1 xong'),
      },
      (st) => {
        st.unacked = ['#2', '#3', '#4', '#5'];
      },
    );
    at(
      arriveT(4) + OW,
      {
        title: 'ACK 6 về: send buffer trống',
        note: (
          <p>
            Các ACK 3, 4, 5, 6 lần lượt về. Send buffer trống, bộ hẹn giờ tắt. Tổng cộng: <b>1 RTT</b> bắt tay, rồi 5 segment, rồi chờ ACK cuối.
            Bên gửi giờ <b>biết chắc</b> mọi thứ đã tới, điều UDP không bao giờ cho bạn biết.
          </p>
        ),
        code: 'tcp:@sendloop,@send',
        log: log.ok('send buffer trống'),
      },
      (st) => {
        st.unacked = [];
        st.timer = '';
      },
    );
  } else {
    // #1 tới
    at(
      arriveT(0),
      {
        title: '#1 tới → giao cho app, gửi ACK 2',
        note: (
          <p>
            #1 đúng số đang chờ. Kernel giao M1 cho app và gửi <b>ACK 2</b>: "đã nhận đủ tới #1, tôi đang chờ #2". ACK của TCP luôn nói{' '}
            <b>số tiếp theo cần nhận</b>.
          </p>
        ),
        code: 'tcp:@recv,@handle',
        log: [log.net('#1 → app'), log.net('← ACK 2')],
      },
      (st) => {
        st.delivered.push('M1');
        st.expect = 2;
        st.pkts.push(ackPkt('a1', 2, arriveT(0)));
        st.hl = ['t-ack'];
      },
    );
    at(
      arriveT(2),
      {
        title: '#3 tới nhưng đang chờ #2: giữ lại, gửi lại ACK 2',
        note: (
          <>
            <p>
              Nhờ số thứ tự, kernel biết ngay <b>có lỗ hổng</b>: chờ #2 mà #3 tới. Nó <b>không</b> giao M3 cho app (vì TCP hứa đúng thứ tự)
              mà cất #3 vào buffer "đến sớm". Rồi nó gửi ngay một ACK 2 <b>lặp lại</b> (duplicate ACK).
            </p>
            <p className="muted">ACK lặp lại là cách bên nhận nói: "tôi vẫn đang kẹt ở #2".</p>
          </>
        ),
        code: 'tcp:@recv',
        log: [log.warn('#3 đến sớm → giữ lại'), log.net('← ACK 2 (dup)')],
      },
      (st) => {
        st.ooo = ['#3'];
        st.pkts.push(ackPkt('a3', 2, arriveT(2)));
      },
    );
    at(
      arriveT(4),
      {
        title: '#5 tới (vượt #4): giữ lại, ACK 2 lần nữa',
        note: (
          <p>
            #5 tới trước #4. Vẫn kẹt ở #2 nên #5 cũng vào buffer chờ. App <b>không đọc được gì</b> dù dữ liệu M3, M5 đã nằm trong máy. Đây gọi
            là <b>head-of-line blocking</b>: một gói mất chặn mọi gói phía sau.
          </p>
        ),
        code: 'tcp:@recv',
        log: [log.warn('#5 đến sớm → giữ lại'), log.net('← ACK 2 (dup)')],
      },
      (st) => {
        st.ooo = ['#3', '#5'];
        st.pkts.push(ackPkt('a5', 2, arriveT(4)));
      },
    );
    at(
      arriveT(0) + OW,
      {
        title: 'Bên gửi nhận ACK 2: xoá #1',
        note: (
          <p>
            ACK 2 đầu tiên về tới. Bên gửi xoá bản sao #1 khỏi send buffer. #2…#5 vẫn chờ xác nhận, bộ hẹn giờ vẫn chạy cho #2.
          </p>
        ),
        code: 'tcp:@send',
        log: log.net('ACK 2: #1 xong'),
      },
      (st) => {
        st.unacked = ['#2', '#3', '#4', '#5'];
      },
    );
    at(
      arriveT(3),
      {
        title: '#4 tới muộn; bên gửi nhận ACK 2 lặp lần 1',
        note: (
          <>
            <p>
              #4 (đi đường vòng) cuối cùng cũng tới, cũng vào buffer chờ: giờ có #3, #4, #5, chỉ thiếu #2. Bên nhận gửi thêm một ACK 2.
            </p>
            <p>
              Cùng lúc, bên gửi nhận ACK 2 <b>lặp lại</b> lần đầu. Một ACK lặp có thể chỉ do lộn thứ tự, nên TCP chưa vội kết luận.
            </p>
          </>
        ),
        code: 'tcp:@recv',
        log: [log.warn('#4 đến sớm → giữ lại'), log.net('← ACK 2 (dup)'), log.os('dup ACK = 1')],
      },
      (st) => {
        st.ooo = ['#3', '#4', '#5'];
        st.pkts.push(ackPkt('a4', 2, arriveT(3)));
        st.dup = 1;
      },
    );
    at(
      arriveT(4) + OW,
      {
        title: 'ACK 2 lặp lần 2',
        note: <p>Thêm một ACK 2 nữa. Bên gửi đếm: 2 lần lặp. Có vẻ #2 thật sự gặp chuyện, nhưng vẫn chờ thêm cho chắc.</p>,
        log: log.os('dup ACK = 2'),
      },
      (st) => {
        st.dup = 2;
      },
    );
    const tRetx = arriveT(3) + OW;
    at(
      tRetx,
      {
        title: '3 ACK lặp → fast retransmit #2',
        note: (
          <>
            <p>
              ACK 2 lặp lần <b>thứ 3</b>. Quy tắc của TCP: 3 ACK lặp lại nghĩa là các segment phía sau vẫn tới được, chỉ riêng #2 mất. Bên gửi{' '}
              <b>gửi lại #2 ngay</b>, không chờ bộ hẹn giờ hết hạn. Đây là <b>fast retransmit</b>.
            </p>
            <p className="muted">
              Nếu không có đủ 3 ACK lặp (ví dụ mất gói cuối cùng), TCP phải chờ <b>RTO</b> hết hạn, chậm hơn nhiều (Linux: tối thiểu 200 ms).
              Thực tế Linux còn dùng <b>SACK</b> để biết chính xác đoạn nào thiếu, nên gửi lại đúng phần mất.
            </p>
          </>
        ),
        code: 'tcp:@send',
        log: [log.os('dup ACK = 3'), log.warn('fast retransmit #2')],
      },
      (st) => {
        st.dup = 3;
        st.retx += 1;
        st.sent += 1;
        st.pkts.push({ key: 'd1r', layers: ['TCP #2', 'M2'], dir: 'fwd', t0: tRetx, t1: tRetx + OW });
        st.hl = ['t-seq'];
      },
    );
    const tFill = tRetx + OW;
    at(
      tFill,
      {
        title: '#2 tới: lấp lỗ hổng, giao M2…M5 một lượt, ACK 6',
        note: (
          <>
            <p>
              #2 lấp đúng lỗ hổng. Kernel giờ có #2, #3, #4, #5 liên tục, nên giao <b>cả bốn</b> cho app một lượt, theo đúng thứ tự. Rồi gửi{' '}
              <b>ACK 6</b>: một ACK duy nhất xác nhận tất cả (cumulative ACK).
            </p>
            <p>
              Để ý: TCP là <b>dòng byte</b>, không có ranh giới tin nhắn. <code>recv()</code> lúc này có thể trả về "M2M3M4M5" dính liền. App
              phải tự đặt ranh giới (độ dài ở đầu, ký tự xuống dòng…).
            </p>
          </>
        ),
        code: 'tcp:@recv,@handle',
        log: [log.ok('#2 tới → giao M2 M3 M4 M5'), log.net('← ACK 6')],
      },
      (st) => {
        st.ooo = [];
        st.delivered.push('M2', 'M3', 'M4', 'M5');
        st.expect = 6;
        st.pkts.push(ackPkt('a6', 6, tFill));
        st.hl = ['t-ack'];
      },
    );
    at(
      tFill + OW,
      {
        title: 'ACK 6 về: send buffer trống',
        note: (
          <p>
            Bên gửi nhận ACK 6, xoá #2…#5 khỏi send buffer, tắt bộ hẹn giờ, đặt lại bộ đếm ACK lặp. Kết nối sẵn sàng cho dữ liệu tiếp theo.
          </p>
        ),
        code: 'tcp:@sendloop,@send',
        log: log.ok('send buffer trống'),
      },
      (st) => {
        st.unacked = [];
        st.timer = '';
        st.dup = 0;
        st.hl = [];
      },
    );
  }

  at(
    s.t,
    {
      title: `Tổng kết TCP: 5/5 tin, đúng thứ tự, xong sau ${s.t} ms`,
      note: (
        <>
          <p>
            TCP giao <b>đủ và đúng thứ tự</b>
            {bad ? ' dù mạng mất gói và lộn thứ tự' : ''}. Cái giá: 1 RTT bắt tay, header 20 byte, bộ nhớ cho send/recv buffer
            {bad ? ', thêm thời gian gửi lại, và app phải chờ (head-of-line blocking) trong lúc lỗ hổng chưa được lấp' : ''}.
          </p>
          <p>
            Thử đổi Inputs: chọn <b>UDP</b> với cùng điều kiện mạng để so sánh, hoặc {bad ? 'tắt' : 'bật'} <b>mạng chập chờn</b>. Bài tiếp
            theo đi vào chi tiết seq/ack: <a href="#/lesson/tcp-handshake">Bắt tay, SEQ & ACK</a>.
          </p>
        </>
      ),
      code: 'tcp:@head',
      log: log.ok(`TCP: app nhận ${s.delivered.join(' ')}`),
    },
    (st) => {
      st.done = true;
      st.hl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function quad(u: number): [number, number] {
  const [cx, cy] = DETOUR_C;
  const x = (1 - u) * (1 - u) * X0 + 2 * u * (1 - u) * cx + u * u * X1;
  const y = (1 - u) * (1 - u) * FWD_Y + 2 * u * (1 - u) * cy + u * u * FWD_Y;
  return [x, y];
}

function pktPos(p: Pkt, t: number) {
  const end = p.lostAt ?? p.t1;
  const tt = Math.min(Math.max(t, p.t0), end);
  const u = (tt - p.t0) / (p.t1 - p.t0);
  const lost = p.lostAt !== undefined && t >= p.lostAt;
  const arrived = p.lostAt === undefined && t >= p.t1;
  let x: number;
  let y: number;
  if (p.dir === 'back') {
    x = X1 - u * (X1 - X0);
    y = BACK_Y;
  } else if (p.detour) {
    [x, y] = quad(u);
  } else {
    x = X0 + u * (X1 - X0);
    y = FWD_Y;
  }
  if (lost) y = LOST_Y;
  return { x, y, lost, arrived };
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const tcp = String(inputs.proto ?? 'udp') === 'tcp';
  const bad = Boolean(inputs.loss ?? true);
  const slot = (arr: string[], tone: Tone) => arr.map((x) => ({ id: x, text: x, tone }));
  const lostPkt = s.pkts.find((p) => p.lostAt !== undefined && s.t >= p.lostAt);

  return (
    <Stage label="TCP và UDP trên cùng một đường truyền">
      <Label x={20} y={30} size={19} weight={700}>
        {tcp ? 'TCP' : 'UDP'} · mạng {bad ? 'chập chờn' : 'ổn định'}
      </Label>
      <Label x={940} y={30} size={19} weight={700} anchor="end" mono>
        t = {s.t} ms
      </Label>

      {/* Bên gửi */}
      <Box x={20} y={50} w={210} h={310} title="Máy gửi" sub="app + kernel" tone="app" />
      <Pill x={32} y={98} text={s.cState} tone={tcp ? (s.cState === 'ESTABLISHED' ? 'ok' : 'kernel') : 'muted'} />
      <Slots x={32} y={150} items={slot(s.toSend, 'app')} capacity={5} slotW={32} label="App chờ gửi" tone="app" />
      {tcp ? (
        <>
          <Slots x={32} y={222} items={slot(s.unacked, 'kernel')} capacity={5} slotW={32} label="Send buffer · chờ ACK" tone="kernel" />
          {s.timer && <Pill x={32} y={266} text={`⏱ ${s.timer}`} tone="kernel" />}
          <Pill x={32} y={296} text={`ACK lặp: ${s.dup}`} tone={s.dup >= 3 ? 'danger' : s.dup ? 'kernel' : 'muted'} solid={s.dup >= 3} />
        </>
      ) : (
        <>
          <Label x={32} y={214} size={14} tone="muted">
            Kernel không giữ bản sao,
          </Label>
          <Label x={32} y={234} size={14} tone="muted">
            không chờ ACK, không hẹn giờ.
          </Label>
          <Label x={32} y={254} size={14} tone="muted">
            Gửi xong là quên.
          </Label>
        </>
      )}

      {/* Bên nhận */}
      <Box x={730} y={50} w={210} h={310} title="Máy nhận" sub=":9000" tone="app" />
      <Pill x={742} y={98} text={s.sState} tone={tcp ? (s.sState === 'ESTABLISHED' ? 'ok' : 'kernel') : 'muted'} />
      {tcp && s.cState === 'ESTABLISHED' && !s.done && <Pill x={850} y={98} text={`chờ #${s.expect}`} tone="kernel" />}
      {tcp ? (
        <Slots x={742} y={150} items={slot(s.ooo, 'kernel')} capacity={5} slotW={32} label="Đến sớm, chờ ráp" tone="kernel" />
      ) : (
        <Label x={742} y={160} size={14} tone="muted">
          Không có số thứ tự: tới gì
        </Label>
      )}
      {!tcp && (
        <Label x={742} y={180} size={14} tone="muted">
          giao nấy cho app.
        </Label>
      )}
      <Slots x={742} y={232} items={slot(s.delivered, 'app')} capacity={5} slotW={32} label="App đã nhận (theo thứ tự)" tone="app" />
      {s.done && (
        <Label x={835} y={300} size={15} anchor="middle" tone={s.delivered.length === 5 && s.delivered.join() === MSGS.join() ? 'ok' : 'danger'}>
          {s.delivered.length === 5 && s.delivered.join() === MSGS.join()
            ? '✓ đủ 5, đúng thứ tự'
            : `✕ ${5 - s.delivered.length} mất · lộn thứ tự`}
        </Label>
      )}

      {/* Mạng */}
      <Box x={245} y={50} w={470} h={310} title="Mạng (Internet)" tone="net" dashed />
      <Pill x={560} y={58} text={bad ? 'mất gói + đường vòng' : 'ổn định'} tone={bad ? 'danger' : 'ok'} />
      <Wire from={[X0 - 25, FWD_Y]} to={[X1 + 25, FWD_Y]} tone="net" arrow="end" dashed />
      {bad && <path d={`M${X0},${FWD_Y} Q${DETOUR_C[0]},${DETOUR_C[1]} ${X1},${FWD_Y}`} style={{ fill: 'none', stroke: 'var(--c-net)', strokeDasharray: '3 6', opacity: 0.6 }} />}
      <Label x={X1} y={184} anchor="end" size={13} tone="muted">
        dữ liệu →
      </Label>
      {tcp ? (
        <>
          <Wire from={[X1 + 25, BACK_Y]} to={[X0 - 25, BACK_Y]} tone="kernel" arrow="end" dashed />
          <Label x={X0} y={334} size={13} tone="muted">
            ← ACK
          </Label>
        </>
      ) : (
        <Label x={480} y={BACK_Y + 4} anchor="middle" size={14} tone="muted">
          (UDP: không có gì quay về)
        </Label>
      )}

      {lostPkt && (
        <>
          <Label x={pktPos(lostPkt, s.t).x} y={LOST_Y - 22} anchor="middle" size={14} tone="danger">
            ✕ router vứt gói
          </Label>
        </>
      )}

      {s.pkts.map((p) => {
        const { x, y, lost, arrived } = pktPos(p, s.t);
        return (
          <g key={p.key} opacity={lost ? 0.45 : 1}>
            <Packet
              x={x}
              y={y}
              visible={!arrived}
              layers={lost ? p.layers.map((l) => ({ text: typeof l === 'string' ? l : l.text, tone: 'danger' as Tone })) : p.layers}
            />
          </g>
        );
      })}

      <Html x={20} y={372} w={600} h={160}>
        <HeaderCompare tcp={tcp} hl={s.hl} />
      </Html>
      <Html x={635} y={372} w={305} h={160}>
        <div className="minitable tone-muted" style={{ padding: '6px 12px', lineHeight: 1.55 }}>
          <div style={{ fontSize: 16, marginBottom: 2 }}>Thống kê</div>
          <div>
            Gói dữ liệu đã gửi: <b className="mono">{s.sent}</b>
            {tcp && (
              <>
                {' '}
                · gửi lại: <b className="mono">{s.retx}</b>
              </>
            )}
          </div>
          <div>
            Bị mạng vứt: <b className="mono">{s.lost}</b>
          </div>
          <div>
            App nhận: <b className="mono">{s.delivered.join(' ') || '(chưa có)'}</b>
          </div>
          <div style={{ color: 'var(--muted)' }}>
            {tcp ? 'Chi phí: bắt tay 1 RTT + header 20 B' : 'Chi phí: không bắt tay + header 8 B'}
          </div>
        </div>
      </Html>
    </Stage>
  );
}

const UDP_FIELDS: [string, string, number][] = [
  ['u-sport', 'cổng nguồn', 1],
  ['u-dport', 'cổng đích', 1],
  ['u-len', 'độ dài', 1],
  ['u-sum', 'checksum', 1],
];
const TCP_FIELDS: [string, string, number][] = [
  ['t-sport', 'cổng nguồn', 1],
  ['t-dport', 'cổng đích', 1],
  ['t-seq', 'seq (số thứ tự)', 2],
  ['t-ack', 'ack (đã nhận tới)', 2],
  ['t-flags', 'offset · flags', 1],
  ['t-win', 'window', 1],
  ['t-sum', 'checksum', 1],
  ['t-urg', 'urgent', 1],
];

function HeaderGrid({ fields, tone, hl, on }: { fields: [string, string, number][]; tone: Tone; hl: string[]; on: boolean }) {
  return (
    <div
      className={`tone-${tone}`}
      style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gridAutoRows: 19, border: '1.5px solid var(--tone)', borderRadius: 4, opacity: on ? 1 : 0.5 }}
    >
      {fields.map(([k, name, span]) => {
        const h = hl.includes(k);
        return (
          <div
            key={k}
            style={{
              gridColumn: `span ${span}`,
              fontSize: 13,
              lineHeight: '18px',
              textAlign: 'center',
              borderRight: '1px solid color-mix(in srgb, var(--tone) 40%, transparent)',
              borderBottom: '1px solid color-mix(in srgb, var(--tone) 40%, transparent)',
              background: h ? 'var(--tone)' : 'var(--tone-bg)',
              color: h ? 'var(--bg)' : 'var(--text)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
            }}
          >
            {name}
          </div>
        );
      })}
    </div>
  );
}

function HeaderCompare({ tcp, hl }: { tcp: boolean; hl: string[] }) {
  return (
    <div className="minitable tone-muted" style={{ padding: '6px 12px' }}>
      <div style={{ fontSize: 16, marginBottom: 4 }}>So sánh header (mỗi hàng 32 bit)</div>
      <div style={{ display: 'flex', gap: 16 }}>
        <div style={{ flex: '0 0 230px' }}>
          <div style={{ fontSize: 13.5, color: 'var(--muted)', fontWeight: tcp ? 400 : 700 }}>UDP · 8 byte</div>
          <HeaderGrid fields={UDP_FIELDS} tone="net" hl={hl} on={!tcp} />
        </div>
        <div style={{ flex: '1 1 auto' }}>
          <div style={{ fontSize: 13.5, color: 'var(--muted)', fontWeight: tcp ? 700 : 400 }}>TCP · 20 byte (+ option)</div>
          <HeaderGrid fields={TCP_FIELDS} tone="kernel" hl={hl} on={tcp} />
        </div>
      </div>
    </div>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao có hai giao thức?</h2>
      <p>
        IP chỉ hứa "cố gắng": gói có thể mất, trùng, hỏng, tới sai thứ tự. Tầng Transport quyết định có <b>bù lại</b> hay không. TCP bù hết,
        đổi lại phải trả bằng độ trễ và trạng thái. UDP gần như không bù gì, để app tự quyết. Không có giao thức nào "tốt hơn": chỉ có
        giao thức hợp với bài toán hơn.
      </p>

      <h2>So sánh</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>TCP</th>
            <th>UDP</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Kết nối</td>
            <td>Có, bắt tay 3 bước (1 RTT)</td>
            <td>Không, gửi ngay</td>
          </tr>
          <tr>
            <td>Tin cậy</td>
            <td>ACK + gửi lại khi mất</td>
            <td>Không; mất là mất</td>
          </tr>
          <tr>
            <td>Thứ tự</td>
            <td>Luôn đúng thứ tự (có thể gây head-of-line blocking)</td>
            <td>Tới gì giao nấy</td>
          </tr>
          <tr>
            <td>Ranh giới tin nhắn</td>
            <td>Không, là dòng byte</td>
            <td>Có, mỗi datagram là một đơn vị</td>
          </tr>
          <tr>
            <td>Điều khiển luồng / nghẽn</td>
            <td>Có (rwnd, cwnd)</td>
            <td>Không, app tự lo</td>
          </tr>
          <tr>
            <td>Header</td>
            <td>20–60 byte</td>
            <td>8 byte</td>
          </tr>
          <tr>
            <td>Dùng cho</td>
            <td>HTTP/1.1, HTTP/2, SSH, database, email</td>
            <td>DNS, video call, game, VoIP, QUIC (HTTP/3)</td>
          </tr>
        </tbody>
      </table>

      <h2>Cách TCP che lỗi của mạng</h2>
      <ul>
        <li>
          <b>Số thứ tự (seq)</b>: bên nhận biết thiếu gì, sắp xếp lại gói tới sai thứ tự.
        </li>
        <li>
          <b>ACK tích luỹ</b>: "tôi đã nhận liên tục tới đây". Một ACK có thể xác nhận nhiều segment.
        </li>
        <li>
          <b>Gửi lại</b>: khi hết giờ (RTO) hoặc khi nhận 3 ACK lặp (fast retransmit).
        </li>
        <li>
          <b>Send buffer</b>: giữ bản sao tới khi có ACK. <b>Recv buffer</b>: giữ dữ liệu đến sớm chờ lấp lỗ.
        </li>
        <li>
          <b>SACK</b> (selective ACK, bật mặc định trên Linux): ngoài ACK tích luỹ, bên nhận báo thêm "tôi đã có khối 3–5", để bên gửi chỉ
          gửi lại đúng phần thiếu.
        </li>
        <li>
          <b>Checksum</b>: phát hiện byte hỏng; segment hỏng bị vứt và được gửi lại như segment mất.
        </li>
      </ul>

      <h2>Chọn giao thức trong thực tế backend</h2>
      <ul>
        <li>
          <b>Gần như mọi API, DB, cache, message queue dùng TCP</b>: bạn cần đủ và đúng thứ tự, và kernel làm tốt hơn code tự viết.
        </li>
        <li>
          <b>DNS</b> mặc định dùng UDP cổng 53 (một hỏi một đáp, không cần bắt tay). Câu trả lời quá lớn thì server bật cờ <i>TC</i>{' '}
          (truncated) và client hỏi lại qua TCP. Firewall chặn TCP/53 là nguồn gốc của nhiều lỗi DNS "lúc được lúc không".
        </li>
        <li>
          <b>Kích thước datagram UDP</b>: giữ dưới MTU (khoảng 1200–1400 byte payload). Datagram lớn hơn bị IP phân mảnh; mất một mảnh là mất
          cả datagram.
        </li>
        <li>
          <b>UDP không có congestion control</b>: app gửi UDP (metrics StatsD, log, video) phải tự giới hạn tốc độ, nếu không sẽ làm nghẽn
          chính mạng của mình. UDP cũng dễ bị lợi dụng để tấn công khuếch đại (amplification) vì không xác thực địa chỉ nguồn.
        </li>
        <li>
          <b>QUIC/HTTP/3</b> chọn UDP để tự cài tin cậy trong user space: các stream giữ thứ tự riêng, nên stream không thiếu byte có thể tiếp tục.
          Một gói có thể chứa dữ liệu của nhiều stream; congestion control vẫn dùng chung cho kết nối.
        </li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"UDP luôn nhanh hơn."</b> UDP bắt đầu nhanh hơn và không bị head-of-line blocking. Nhưng nếu app cần tin cậy, nó phải tự làm và
          thường không tốt bằng TCP trong kernel.
        </li>
        <li>
          <b>"TCP đảm bảo dữ liệu tới nơi."</b> TCP đảm bảo <i>hoặc</i> tới đủ và đúng thứ tự, <i>hoặc</i> báo lỗi (kết nối bị reset, timeout).
          Nó không thể làm mạng hỏng chạy được.
        </li>
        <li>
          <b>"Gửi 1 lần send() thì nhận 1 lần recv()."</b> Sai với TCP: dữ liệu có thể bị gộp hoặc cắt. Phải tự đánh dấu ranh giới (độ dài,
          dấu xuống dòng). UDP giữ ranh giới datagram, nhưng datagram vẫn có thể mất hoặc trùng; buffer nhận quá nhỏ còn làm mất phần đuôi
          (trên Linux, <code>recvmsg()</code> báo <code>MSG_TRUNC</code>).
        </li>
        <li>
          <b>"UDP không có checksum."</b> Có (bắt buộc với IPv6). UDP vẫn vứt gói hỏng, chỉ là không gửi lại.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Các socket TCP và UDP đang mở
ss -tuanp

# Thống kê gửi lại của TCP trên toàn máy
nstat -az | grep -i retrans
ss -ti            # xem retrans, rtt từng kết nối

# Giả lập mạng xấu trên Linux để thử app của bạn
sudo tc qdisc add dev eth0 root netem loss 5% delay 50ms reorder 10%
sudo tc qdisc del dev eth0 root

# Thử gửi UDP bằng tay
nc -u 127.0.0.1 9000

# Xem DNS đi bằng UDP, và gửi lại TCP khi bị cắt
sudo tcpdump -ni any port 53`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>TCP đảm bảo thứ tự và không mất dữ liệu bằng cách nào?</b> Đánh số từng byte (seq), bên nhận trả ACK tích luỹ (và SACK), bên gửi
          giữ bản sao trong send buffer và gửi lại khi hết RTO hoặc khi có 3 ACK lặp; bên nhận sắp xếp lại gói đến sớm trước khi giao cho app.
        </li>
        <li>
          <b>Gửi hai message liên tiếp qua TCP, bên nhận có chắc đọc được hai lần?</b> Không. TCP là dòng byte: hai message có thể đến trong
          một <code>recv()</code>, hoặc một message bị cắt làm nhiều lần. Phải tự đóng khung (bài{' '}
          <a href="#/lesson/socket-buffer">Buffer & framing</a>).
        </li>
        <li>
          <b>Khi nào chọn UDP?</b> Khi dữ liệu cũ mất giá trị nhanh (voice, game, vị trí), khi một hỏi một đáp ngắn (DNS), hoặc khi muốn tự xây
          giao thức riêng trong user space (QUIC).
        </li>
        <li>
          <b>Head-of-line blocking của TCP là gì?</b> Một segment mất làm mọi byte phía sau phải chờ trong kernel dù đã tới, vì TCP hứa đúng
          thứ tự.
        </li>
      </ul>
      <p>
        Xem tiếp: <a href="#/lesson/tcp-handshake">Bắt tay, SEQ & ACK</a>, <a href="#/lesson/congestion-control">Flow & congestion control</a>,{' '}
        <a href="#/lesson/http-versions">HTTP/1.1 → 3</a> (vì sao HTTP/3 chuyển sang UDP).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'tcp-udp',
  section: 'net',
  order: 141,
  stage: 4,
  level: 'Fresher',
  title: 'TCP vs UDP',
  short: 'TCP vs UDP',
  summary:
    'Cùng gửi 5 gói qua một đường truyền hay mất gói: UDP nhanh nhưng mất và lộn thứ tự, TCP chậm hơn nhưng đủ và đúng thứ tự.',
  code: [
    { name: 'udp', lang: 'go', source: '', variants: UDP, caption: 'UDP: sendto / recvfrom, không kết nối' },
    { name: 'tcp', lang: 'go', source: '', variants: TCP, caption: 'TCP: connect / write / read' },
  ],
  inputs: [
    {
      key: 'proto',
      label: 'Giao thức',
      type: 'select',
      options: [
        { value: 'udp', label: 'UDP' },
        { value: 'tcp', label: 'TCP' },
      ],
    },
    { key: 'loss', label: 'Mạng chập chờn (mất gói + lộn thứ tự)', type: 'toggle', hint: 'Bật: M2 bị vứt, M4 đi đường vòng nên tới sau M5' },
  ],
  defaults: { proto: 'udp', loss: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Dữ liệu ứng dụng' },
    { tone: 'kernel', label: 'TCP (segment, ACK, buffer)' },
    { tone: 'net', label: 'Mạng / UDP' },
    { tone: 'danger', label: 'Gói bị mất' },
  ],
};

export default lesson;
