import type { CodeFile, InputValues, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import type { ReactNode } from 'react';
import { Html, Label, Slots, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface Arrow {
  key: string;
  from: 'c' | 's';
  t0: number;
  t1: number;
  label: string;
  tone: Tone;
  lf: number;
}
interface Bar {
  key: string;
  side: 'c' | 's';
  t0: number;
  /** null = vẫn đang kéo dài tới "bây giờ". */
  t1: number | null;
  label: string;
  tone: Tone;
}
interface Item {
  id: string;
  text: string;
  tone: Tone;
}
interface S {
  t: number;
  tmax: number;
  arrows: Arrow[];
  bars: Bar[];
  cVars: [string, string][];
  sVars: [string, string][];
  cHl: string[];
  sHl: string[];
  sendBuf: Item[];
  recvBuf: Item[];
  done: number | null;
  compare: boolean;
}

const OW = 5; // một chiều 5 ms → RTT 10 ms
const DACK = 40; // delayed ACK tối thiểu của Linux
const HDR = 8;
const BODY = 40;
const RESP = 16;

const CX = 300;
const SX = 660;
const Y0 = 82;
const Y1 = 432;

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'client.go',
    source: `// client.go: 1 request = header 8 B + body 40 B, rồi chờ response
conn, _ := net.Dial("tcp", "10.0.0.2:7000")
conn.(*net.TCPConn).SetNoDelay(NODELAY) // Go mặc định đã bật TCP_NODELAY; false = bật lại Nagle «nodelay»

func sendRequest(conn net.Conn, hdr, body []byte) { «send»
	switch PATTERN {
	case "write-write":
		conn.Write(hdr)  // 8 B  → write() #1 «w1»
		conn.Write(body) // 40 B → write() #2 «w2»
	case "concat":
		conn.Write(append(hdr, body...)) // 48 B, một lần write() «concat»
	case "cork": // gom các mảnh ở app, xả một lần
		bufs := net.Buffers{}          // bắt đầu gom «cork»
		bufs = append(bufs, hdr, body) // chưa có system call nào «corkWrites»
		bufs.WriteTo(conn)             // xả một lần bằng writev() «uncork»
	}
}
io.ReadFull(conn, resp[:16]) // read(): chờ response 16 B «read»
`,
  },
  node: {
    file: 'client.ts',
    source: `// client.ts: 1 request = header 8 B + body 40 B, rồi chờ response
import net from "node:net";
const sock = net.connect(7000, "10.0.0.2");
sock.setNoDelay(NODELAY);          // true = bật TCP_NODELAY (tắt Nagle) «nodelay»

function sendRequest(hdr: Buffer, body: Buffer) { «send»
  if (PATTERN === "write-write") {
    sock.write(hdr);               // 8 B  → write() #1 «w1»
    sock.write(body);              // 40 B → write() #2 «w2»
  } else if (PATTERN === "concat") {
    sock.write(Buffer.concat([hdr, body])); // 48 B, một lần write() «concat»
  } else {                         // PATTERN === "cork"
    sock.cork();                   // Node gom các write lại «cork»
    sock.write(hdr); «corkWrites»
    sock.write(body); «corkWrites»
    sock.uncork();                 // xả một lần bằng writev() «uncork»
  }
}
sock.on("data", (resp) => done(resp)); // read(): chờ response 16 B «read»
`,
  },
  java: {
    file: 'Client.java',
    source: `// Client.java: 1 request = header 8 B + body 40 B, rồi chờ response
SocketChannel ch = SocketChannel.open(new InetSocketAddress("10.0.0.2", 7000));
ch.setOption(StandardSocketOptions.TCP_NODELAY, NODELAY); // true = tắt Nagle «nodelay»

void sendRequest(ByteBuffer hdr, ByteBuffer body) throws IOException { «send»
  switch (PATTERN) {
    case "write-write" -> {
      ch.write(hdr);  // 8 B  → write() #1 «w1»
      ch.write(body); // 40 B → write() #2 «w2»
    }
    case "concat" -> ch.write(ByteBuffer.allocate(48).put(hdr).put(body).flip()); // 48 B, một lần write() «concat»
    default -> { // "cork": gom các mảnh ở app, xả một lần
      ByteBuffer[] parts = { hdr, «cork»
                             body }; // chưa có system call nào «corkWrites»
      ch.write(parts); // gathering write: xả một lần bằng writev() «uncork»
    }
  }
}
ch.read(resp); // read(): chờ response 16 B «read»
`,
  },
  csharp: {
    file: 'Client.cs',
    source: `// Client.cs: 1 request = header 8 B + body 40 B, rồi chờ response
var sock = new Socket(SocketType.Stream, ProtocolType.Tcp);
sock.NoDelay = NODELAY; // true = bật TCP_NODELAY (tắt Nagle) «nodelay»
sock.Connect("10.0.0.2", 7000);

void SendRequest(byte[] hdr, byte[] body) { «send»
    if (PATTERN == "write-write") {
        sock.Send(hdr);  // 8 B  → write() #1 «w1»
        sock.Send(body); // 40 B → write() #2 «w2»
    } else if (PATTERN == "concat") {
        sock.Send([.. hdr, .. body]); // 48 B, một lần write() «concat»
    } else { // "cork": gom các mảnh ở app, xả một lần
        var parts = new List<ArraySegment<byte>>(); «cork»
        parts.Add(hdr); parts.Add(body); // chưa có system call nào «corkWrites»
        sock.Send(parts); // gather: xả một lần (sendmsg/writev) «uncork»
    }
}
sock.Receive(resp); // read(): chờ response 16 B «read»
`,
  },
  rust: {
    file: 'client.rs',
    source: `// client.rs: 1 request = header 8 B + body 40 B, rồi chờ response
let mut sock = TcpStream::connect("10.0.0.2:7000")?;
sock.set_nodelay(NODELAY)?; // true = bật TCP_NODELAY (tắt Nagle) «nodelay»

fn send_request(sock: &mut TcpStream, hdr: &[u8], body: &[u8]) -> io::Result<()> { «send»
    match PATTERN {
        "write-write" => {
            sock.write_all(hdr)?;  // 8 B  → write() #1 «w1»
            sock.write_all(body)?; // 40 B → write() #2 «w2»
        }
        "concat" => sock.write_all(&[hdr, body].concat())?, // 48 B, một lần write() «concat»
        _ => { // "cork": gom các mảnh ở app, xả một lần
            let parts = [IoSlice::new(hdr), «cork»
                         IoSlice::new(body)]; // chưa có system call nào «corkWrites»
            sock.write_vectored(&parts)?; // xả một lần bằng writev() «uncork»
        }
    }
    Ok(())
}
sock.read_exact(&mut resp)?; // read(): chờ response 16 B «read»
`,
  },
};

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'server.go',
    source: `// server.go: chỉ trả lời khi đã đủ 48 B
ln, _ := net.Listen("tcp", ":7000")
for {
	conn, _ := ln.Accept()
	go func() {
		buf, chunk := make([]byte, 0, 48), make([]byte, 1500)
		for {
			n, err := conn.Read(chunk) // có thể nhận 8 B trước, 40 B sau «recv»
			if err != nil {
				return
			}
			buf = append(buf, chunk[:n]...)
			if len(buf) < 48 { // chưa đủ request → chưa có gì để gửi «short»
				continue
			}
			conn.Write(handle(buf)) // response 16 B, ACK đi nhờ «reply»
			buf = buf[:0]
		}
	}()
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: chỉ trả lời khi đã đủ 48 B
let buf = Buffer.alloc(0);
net.createServer((conn) => {
  conn.on("data", (chunk) => {      // có thể nhận 8 B trước, 40 B sau «recv»
    buf = Buffer.concat([buf, chunk]);
    if (buf.length < 48) return;     // chưa đủ request → chưa có gì để gửi «short»
    conn.write(handle(buf));         // response 16 B, ACK đi nhờ «reply»
    buf = Buffer.alloc(0);
  });
}).listen(7000);
`,
  },
  java: {
    file: 'Server.java',
    source: `// Server.java: chỉ trả lời khi đã đủ 48 B
try (var server = new ServerSocket(7000)) {
  while (true) {
    try (var conn = server.accept()) {
      var in = conn.getInputStream();
      var buf = new ByteArrayOutputStream();
      byte[] chunk = new byte[1500];
      for (int n; (n = in.read(chunk)) > 0; ) { // có thể nhận 8 B trước, 40 B sau «recv»
        buf.write(chunk, 0, n);
        if (buf.size() < 48) continue; // chưa đủ request → chưa có gì để gửi «short»
        conn.getOutputStream().write(handle(buf.toByteArray())); // response 16 B, ACK đi nhờ «reply»
        buf.reset();
      }
    }
  }
}
`,
  },
  csharp: {
    file: 'Server.cs',
    source: `// Server.cs: chỉ trả lời khi đã đủ 48 B
var listener = new TcpListener(IPAddress.Any, 7000);
listener.Start();
while (true)
{
    using var conn = await listener.AcceptSocketAsync();
    var buf = new List<byte>();
    var chunk = new byte[1500];
    int n;
    while ((n = await conn.ReceiveAsync(chunk)) > 0) // có thể nhận 8 B trước, 40 B sau «recv»
    {
        buf.AddRange(chunk[..n]);
        if (buf.Count < 48) continue; // chưa đủ request → chưa có gì để gửi «short»
        await conn.SendAsync(Handle(buf.ToArray())); // response 16 B, ACK đi nhờ «reply»
        buf.Clear();
    }
}
`,
  },
  rust: {
    file: 'server.rs',
    source: `// server.rs: chỉ trả lời khi đã đủ 48 B (tokio)
let listener = TcpListener::bind("0.0.0.0:7000").await?;
loop {
    let (mut conn, _) = listener.accept().await?;
    tokio::spawn(async move {
        let (mut buf, mut chunk) = (Vec::with_capacity(48), [0u8; 1500]);
        while let Ok(n @ 1..) = conn.read(&mut chunk).await { // có thể nhận 8 B trước, 40 B sau «recv»
            buf.extend_from_slice(&chunk[..n]);
            if buf.len() < 48 { continue; } // chưa đủ request → chưa có gì để gửi «short»
            conn.write_all(&handle(&buf)).await.ok(); // response 16 B, ACK đi nhờ «reply»
            buf.clear();
        }
    });
}
`,
  },
};

const RULES = `# Kernel TCP (giản lược)
# --- Bên gửi: thuật toán Nagle (bị tắt bởi TCP_NODELAY) ---
on write(data):
  if NODELAY or dữ liệu chờ >= MSS: gửi ngay
  elif không còn byte nào đã gửi mà chưa ACK: gửi ngay
  else: GIỮ LẠI, chờ ACK hoặc chờ gom đủ MSS
on ACK:
  xoá phần đã ACK; nếu đang giữ dữ liệu → gửi ngay
# --- Bên nhận: delayed ACK ---
on DATA:
  if app sắp gửi gì về: để ACK đi nhờ gói đó
  elif đã có >= 2 segment đầy chưa ACK: ACK ngay
  else: hẹn giờ delayed ACK (Linux ≥ 40 ms, Windows 200 ms)
on hết giờ: gửi ACK trống
on app write(resp): gửi resp kèm ACK (piggyback), huỷ hẹn giờ
`;

const SRC: Record<string, string> = { 'tcp_rules.txt': RULES };
function at(file: string, ...needles: string[]): string {
  const lines = SRC[file].split('\n');
  const nums = needles.map((n) => {
    const i = lines.findIndex((l) => l.includes(n));
    if (i < 0) throw new Error(`không thấy "${n}" trong ${file}`);
    return i + 1;
  });
  return `${file}:${nums.join(',')}`;
}
function range(file: string, a: string, b: string): string {
  const lines = SRC[file].split('\n');
  const i = lines.findIndex((l) => l.includes(a)) + 1;
  const j = lines.findIndex((l) => l.includes(b)) + 1;
  return `${file}:${i}-${j}`;
}
type Pattern = 'write-write' | 'concat' | 'cork';
const PATTERN_LABEL: Record<Pattern, string> = {
  'write-write': 'write + write + read',
  concat: 'gộp buffer, 1 lần write',
  cork: 'cork() / uncork() (writev)',
};

/** Thời gian request→response của mỗi cấu hình (để so sánh ở cuối). */
function totalOf(p: Pattern, nodelay: boolean) {
  if (p === 'write-write' && !nodelay) return OW + DACK + OW + OW + OW;
  if (p === 'write-write') return 0.5 + OW + OW;
  return OW + OW;
}

/* ---------------- Kịch bản ---------------- */

function build(inputs: InputValues) {
  const nodelay = inputs.nodelay === true;
  const raw = String(inputs.pattern ?? 'write-write');
  const p: Pattern = raw === 'concat' || raw === 'cork' ? raw : 'write-write';
  const stall = p === 'write-write' && !nodelay;
  const total = totalOf(p, nodelay);

  const cVars = (o: { app: string; unacked: number; held: number; node?: number; got?: number }): [string, string][] => [
    ['app', o.app],
    ['TCP_NODELAY', nodelay ? 'bật' : 'tắt (Nagle chạy)'],
    ...(p === 'cork' ? ([['app đang gom', `${o.node ?? 0} B`]] as [string, string][]) : []),
    ['đã gửi, chưa ACK', `${o.unacked} B`],
    ['Nagle đang giữ', `${o.held} B`],
    ['đã nhận', `${o.got ?? 0} B`],
  ];
  const sVars = (o: { app: string; recv: number; timer: string }): [string, string][] => [
    ['app', o.app],
    ['đã nhận', `${o.recv} B`],
    ['delayed ACK', o.timer],
  ];

  const r = recorder<S>({
    t: 0,
    tmax: total + 2,
    arrows: [],
    bars: [],
    cVars: cVars({ app: 'chuẩn bị request', unacked: 0, held: 0 }),
    sVars: sVars({ app: 'chờ "data"', recv: 0, timer: 'không chạy' }),
    cHl: [],
    sHl: [],
    sendBuf: [],
    recvBuf: [],
    done: null,
    compare: false,
  });

  const step = (o: { title: string; note: ReactNode; code?: string; log?: LogEntry | LogEntry[] }, m?: (s: S) => void) => r.step(o, m);
  const hdrSent: Item = { id: 'h', text: 'hdr 8B', tone: 'kernel' };
  const bodyHeld: Item = { id: 'b', text: 'body 40B', tone: 'danger' };

  /* ---- Mở đầu chung ---- */
  step(
    {
      title: `Bài toán: 1 request nhỏ · ${PATTERN_LABEL[p]} · NODELAY ${nodelay ? 'bật' : 'tắt'}`,
      note: (
        <>
          <p>
            Client gửi một request gồm <b>header 8 byte</b> và <b>body 40 byte</b>, rồi chờ response 16 byte. Server chỉ trả lời khi đã đủ 48 byte. Mạng LAN, RTT
            = {2 * OW} ms. Lý tưởng: request đi {OW} ms, response về {OW} ms, tổng ≈ <b>{2 * OW} ms</b>.
          </p>
          <p>
            Hình giữa là <b>sơ đồ thang</b>: thời gian chạy từ trên xuống. Hai bên là trạng thái kernel của client và server. Kết nối đã mở và đã chạy một lúc
            (xem ghi chú về quickack ở tab Giải thích).
          </p>
        </>
      ),
      code: 'client:@send,@read',
      log: log.app(`pattern=${p}, TCP_NODELAY=${nodelay}`),
    },
    () => {},
  );
  step(
    {
      title: 'Luật 1 (bên gửi): thuật toán Nagle',
      note: (
        <>
          <p>
            Năm 1984, John Nagle gặp vấn đề: telnet gửi <b>mỗi phím gõ</b> thành một gói: 1 byte dữ liệu kèm 40 byte header. Mạng ngập gói tí hon. Giải pháp: nếu
            vẫn còn dữ liệu <b>đã gửi mà chưa được ACK</b>, thì đừng gửi thêm gói nhỏ; gom lại, chờ ACK về (hoặc gom đủ một MSS) rồi gửi một lần.
          </p>
          <p>Nagle bật mặc định trên mọi socket TCP. Tắt bằng tuỳ chọn TCP_NODELAY.</p>
        </>
      ),
      code: range('tcp_rules.txt', 'on write(data)', 'else: GIỮ LẠI'),
    },
    () => {},
  );
  step(
    {
      title: 'Luật 2 (bên nhận): delayed ACK',
      note: (
        <>
          <p>
            Bên nhận cũng muốn bớt gói: nhận dữ liệu xong <b>đừng ACK ngay</b>. Chờ một chút, nếu app sắp gửi gì về (như response) thì ACK <b>đi nhờ</b> luôn
            trong gói đó (piggyback): một gói làm hai việc. Nếu hết giờ mà không có gì để đi nhờ thì mới gửi ACK trống.
          </p>
          <p>
            Thời gian chờ: Linux tối thiểu <b>40 ms</b> (tăng dần theo RTT, tối đa 200 ms), Windows mặc định <b>200 ms</b>. Hai luật đều hợp lý khi đứng riêng.
            Xem chúng gặp nhau…
          </p>
        </>
      ),
      code: range('tcp_rules.txt', 'on DATA', 'on app write(resp)'),
    },
    () => {},
  );

  /* ---- Gửi request ---- */
  if (p === 'write-write') {
    step(
      {
        title: 't=0: write(hdr) → gửi ngay',
        note: (
          <p>
            Lần <code>write()</code> đầu tiên: 8 byte. Chưa có byte nào đang chờ ACK, nên {nodelay ? 'kernel gửi ngay (TCP_NODELAY bật, càng không chờ)' : 'Nagle cho gửi ngay'}:
            một segment chỉ chứa 8 byte dữ liệu.
          </p>
        ),
        code: 'client:@w1',
        log: log.net('→ seg #1: hdr 8 B'),
      },
      (s) => {
        s.arrows.push({ key: 'h', from: 'c', t0: 0, t1: OW, label: 'hdr 8 B', tone: 'app', lf: 0.3 });
        s.cVars = cVars({ app: 'write(hdr)', unacked: HDR, held: 0 });
        s.cHl = ['đã gửi, chưa ACK'];
        s.sendBuf = [hdrSent];
      },
    );
    if (!nodelay) {
      step(
        {
          title: 't=0,5: write(body) → Nagle GIỮ LẠI',
          note: (
            <>
              <p>
                Lần <code>write()</code> thứ hai: 40 byte. Nhưng 8 byte header <b>vẫn chưa được ACK</b>, và 40 byte nhỏ hơn MSS (1460). Đúng luật Nagle: giữ body
                trong send buffer, chờ ACK của header.
              </p>
              <p>
                <code>write()</code> vẫn trả về ngay, code của bạn tưởng đã "gửi xong". Thật ra 40 byte đang nằm im trong kernel.
              </p>
            </>
          ),
          code: at('tcp_rules.txt', 'else: GIỮ LẠI'),
          log: log.warn('Nagle: 8 B chưa ACK → giữ body 40 B'),
        },
        (s) => {
          s.t = 0.5;
          s.bars.push({ key: 'nagle', side: 'c', t0: 0.5, t1: null, label: 'Nagle giữ body 40 B', tone: 'danger' });
          s.cVars = cVars({ app: 'write(body) đã trả về', unacked: HDR, held: BODY });
          s.cHl = ['Nagle đang giữ'];
          s.sendBuf = [hdrSent, bodyHeld];
        },
      );
      step(
        {
          title: 'Client gọi read(), chờ response',
          note: (
            <p>
              App client đã "gửi" xong request và chờ response (<code>read()</code>; Node: sự kiện <code>"data"</code>). Nó không thể biết server mới chỉ nhận được một nửa. Đây là mẫu{' '}
              <b>write-write-read</b>: hai lần write nhỏ liên tiếp rồi đọc.
            </p>
          ),
          code: 'client:@read',
          log: log.app('client: chờ response…'),
        },
        (s) => {
          s.t = 1;
          s.cVars = cVars({ app: 'chờ response', unacked: HDR, held: BODY });
          s.cHl = [];
        },
      );
    } else {
      step(
        {
          title: 't=0,5: write(body) → gửi ngay (NODELAY)',
          note: (
            <>
              <p>
                Header chưa được ACK, nhưng <b>TCP_NODELAY</b> tắt Nagle: kernel gửi body ngay thành segment thứ hai. Hai segment đi nối đuôi nhau.
              </p>
              <p className="muted">Cái giá: 2 gói thay vì 1, mỗi gói tốn thêm ~54 byte header Ethernet/IP/TCP cho vài chục byte dữ liệu.</p>
            </>
          ),
          code: 'client:@w2',
          log: log.net('→ seg #2: body 40 B (không chờ ACK)'),
        },
        (s) => {
          s.t = 0.5;
          s.arrows.push({ key: 'b', from: 'c', t0: 0.5, t1: 0.5 + OW, label: 'body 40 B', tone: 'app', lf: 0.72 });
          s.cVars = cVars({ app: 'chờ response', unacked: HDR + BODY, held: 0 });
          s.cHl = ['đã gửi, chưa ACK'];
          s.sendBuf = [hdrSent, { ...bodyHeld, tone: 'kernel' }];
        },
      );
    }
  } else if (p === 'concat') {
    step(
      {
        title: 't=0: gộp 48 B, một lần write()',
        note: (
          <>
            <p>
              App tự ghép header và body thành <b>một buffer</b> rồi gọi <code>write()</code> một lần. Kernel nhận đủ 48 byte cùng lúc. Chưa có gì chờ ACK, nên Nagle
              cho gửi ngay: <b>một segment duy nhất</b>.
            </p>
            <p className="muted">
              Cùng ý tưởng: <code>writev()</code> gửi nhiều mảnh bộ nhớ trong một system call, không cần chép vào buffer mới.
            </p>
          </>
        ),
        code: 'client:@concat',
        log: log.net('→ seg #1: hdr+body 48 B'),
      },
      (s) => {
        s.arrows.push({ key: 'hb', from: 'c', t0: 0, t1: OW, label: 'hdr+body 48 B', tone: 'app', lf: 0.35 });
        s.cVars = cVars({ app: 'write(48 B) → chờ response', unacked: HDR + BODY, held: 0 });
        s.cHl = ['đã gửi, chưa ACK'];
        s.sendBuf = [hdrSent, { ...bodyHeld, tone: 'kernel' }];
      },
    );
  } else {
    step(
      {
        title: 't=0: cork: app bắt đầu gom',
        note: (
          <p>
            Gom ở tầng app (Node: <code>sock.cork()</code>; Go: <code>net.Buffers</code>; Java: mảng <code>ByteBuffer[]</code>; .NET: danh sách <code>ArraySegment</code>; Rust: <code>IoSlice</code>): các mảnh ghi sau đó <b>chưa</b> xuống kernel mà nằm trong bộ nhớ của app. Kernel chưa thấy byte
            nào, nên Nagle chưa có gì để làm.
          </p>
        ),
        code: 'client:@cork',
        log: log.app('cork()'),
      },
      (s) => {
        s.cVars = cVars({ app: 'cork()', unacked: 0, held: 0, node: 0 });
        s.cHl = ['app đang gom'];
      },
    );
    step(
      {
        title: 'write(hdr), write(body): nằm trong app',
        note: (
          <p>
            Hai lần write giống hệt mẫu write-write, nhưng không có system call nào. 48 byte nằm trong bộ nhớ app, chờ được xả.
          </p>
        ),
        code: 'client:@corkWrites',
        log: log.app('app gom: 8 B + 40 B'),
      },
      (s) => {
        s.cVars = cVars({ app: 'write ×2 (gom)', unacked: 0, held: 0, node: HDR + BODY });
        s.sendBuf = [
          { id: 'h', text: 'hdr 8B', tone: 'app' },
          { id: 'b', text: 'body 40B', tone: 'app' },
        ];
      },
    );
    step(
      {
        title: 'uncork() → một writev() → một segment',
        note: (
          <>
            <p>
              Xả cả hai mảnh bằng <b>một</b> lời gọi <code>writev()</code> (Node: <code>uncork()</code>; Go: <code>Buffers.WriteTo</code>; Java: gathering <code>write(ByteBuffer[])</code>; Rust: <code>write_vectored</code>). Kernel nhận 48 byte cùng lúc, chưa có gì chờ ACK, gửi ngay thành
              một segment.
            </p>
            <p className="muted">
              Linux còn có <code>TCP_CORK</code> ở mức kernel (và cờ <code>MSG_MORE</code>): kernel giữ segment chưa đầy cho tới khi bỏ cork, tối đa khoảng 200 ms.
              nginx dùng nó qua <code>tcp_nopush on</code> để gửi header và đầu file trong cùng gói.
            </p>
          </>
        ),
        code: 'client:@uncork',
        log: [log.os('writev([hdr, body]) = 48'), log.net('→ seg #1: hdr+body 48 B')],
      },
      (s) => {
        s.arrows.push({ key: 'hb', from: 'c', t0: 0, t1: OW, label: 'hdr+body 48 B', tone: 'app', lf: 0.35 });
        s.cVars = cVars({ app: 'uncork() → chờ response', unacked: HDR + BODY, held: 0, node: 0 });
        s.cHl = ['đã gửi, chưa ACK'];
        s.sendBuf = [hdrSent, { ...bodyHeld, tone: 'kernel' }];
      },
    );
  }

  /* ---- Server nhận ---- */
  if (p === 'write-write') {
    step(
      {
        title: `t=${OW}: server nhận header 8 B`,
        note: (
          <>
            <p>
              Header tới. Kernel server muốn ACK, nhưng theo luật delayed ACK nó <b>chưa ACK ngay</b>: có thể app sắp trả lời và ACK đi nhờ được. Hẹn giờ {DACK} ms
              (hết lúc t={OW + DACK}).
            </p>
          </>
        ),
        code: at('tcp_rules.txt', 'else: hẹn giờ delayed ACK'),
        log: log.os(`server: nhận 8 B, delayed ACK hẹn t=${OW + DACK}`),
      },
      (s) => {
        s.t = OW;
        s.bars.push({ key: 'dack', side: 's', t0: OW, t1: null, label: `delayed ACK ${DACK} ms`, tone: 'kernel' });
        s.sVars = sVars({ app: 'nhận "data" 8 B', recv: HDR, timer: `chạy, hết lúc t=${OW + DACK}` });
        s.sHl = ['delayed ACK'];
        s.recvBuf = [{ id: 'h', text: 'hdr 8B', tone: 'app' }];
        s.cHl = [];
      },
    );
    step(
      {
        title: 'App server: chưa đủ 48 B → chưa trả lời',
        note: (
          <p>
            Handler chạy với 8 byte, thấy chưa đủ request nên <code>return</code>, chờ phần còn lại. Không có response nào để ACK đi nhờ. Kernel server chỉ còn biết
            chờ hết giờ.
          </p>
        ),
        code: 'server:@short',
        log: log.app('server: 8 < 48, chờ thêm'),
      },
      (s) => {
        s.sVars = sVars({ app: 'chờ thêm dữ liệu', recv: HDR, timer: `chạy, hết lúc t=${OW + DACK}` });
        s.sHl = ['app'];
      },
    );
    if (!nodelay) {
      step(
        {
          title: 'Hai bên chờ nhau',
          note: (
            <>
              <p>
                <b>Client</b> giữ body vì chờ ACK của header. <b>Server</b> giữ ACK vì chờ app có gì để gửi, mà app chờ body. Một vòng chờ nhau, chỉ được phá khi đồng
                hồ delayed ACK hết giờ.
              </p>
              <p>
                Mạng hoàn toàn rảnh, CPU rảnh, nhưng request đứng im. Không có lỗi nào, không có log nào: chỉ là p99 bỗng cao thêm đúng ~40 ms.
              </p>
            </>
          ),
          log: log.warn('client chờ ACK ⇄ server chờ dữ liệu'),
        },
        (s) => {
          s.t = 25;
          s.sHl = ['delayed ACK'];
          s.cHl = ['Nagle đang giữ'];
        },
      );
      step(
        {
          title: `t=${OW + DACK}: hết giờ, server gửi ACK trống`,
          note: (
            <p>
              Sau {DACK} ms, đồng hồ hết. Server gửi một <b>ACK trống</b> (không có dữ liệu) xác nhận 8 byte header.
            </p>
          ),
          code: at('tcp_rules.txt', 'on hết giờ'),
          log: log.net(`server → ACK (trễ ${DACK} ms)`),
        },
        (s) => {
          s.t = OW + DACK;
          s.bars = s.bars.map((b) => (b.key === 'dack' ? { ...b, t1: OW + DACK } : b));
          s.arrows.push({ key: 'ack', from: 's', t0: OW + DACK, t1: 2 * OW + DACK, label: 'ACK (trống)', tone: 'kernel', lf: 0.4 });
          s.sVars = sVars({ app: 'chờ thêm dữ liệu', recv: HDR, timer: 'hết giờ → đã ACK' });
          s.sHl = ['delayed ACK'];
          s.cHl = [];
        },
      );
      const tr = 2 * OW + DACK;
      step(
        {
          title: `t=${tr}: ACK về → Nagle thả body`,
          note: (
            <p>
              Header đã được ACK, không còn byte nào chờ. Luật Nagle cho phép gửi: body 40 byte rời client, sau khi nằm chờ <b>{tr - 0.5} ms</b>.
            </p>
          ),
          code: at('tcp_rules.txt', 'nếu đang giữ dữ liệu → gửi ngay'),
          log: log.net('→ seg #2: body 40 B (sau khi có ACK)'),
        },
        (s) => {
          s.t = tr;
          s.bars = s.bars.map((b) => (b.key === 'nagle' ? { ...b, t1: tr } : b));
          s.arrows.push({ key: 'b', from: 'c', t0: tr, t1: tr + OW, label: 'body 40 B', tone: 'app', lf: 0.3 });
          s.cVars = cVars({ app: 'chờ response', unacked: BODY, held: 0 });
          s.cHl = ['Nagle đang giữ', 'đã gửi, chưa ACK'];
          s.sendBuf = [{ ...hdrSent, tone: 'ok' }, { ...bodyHeld, tone: 'kernel' }];
        },
      );
    }
  }

  /* ---- Server có đủ request, trả lời ---- */
  const tFull = p === 'write-write' ? (nodelay ? 0.5 + OW : 3 * OW + DACK) : OW;
  step(
    {
      title: `t=${tFull}: server đủ 48 B → trả response (ACK đi nhờ)`,
      note: (
        <>
          <p>
            {p === 'write-write' ? 'Body tới, ghép với header đủ 48 byte.' : 'Cả 48 byte tới trong một segment.'} Handler gọi <code>conn.write()</code> ngay với
            response 16 byte. ACK cho dữ liệu của client <b>đi nhờ</b> luôn trong segment response: đúng điều delayed ACK mong đợi
            {p === 'write-write' && nodelay ? ', và đồng hồ delayed ACK bị huỷ trước khi kịp hết giờ' : ''}.
          </p>
        </>
      ),
      code: 'server:@reply',
      log: log.net(`server → response ${RESP} B + ACK`),
    },
    (s) => {
      s.t = tFull;
      s.bars = s.bars.map((b) => (b.key === 'dack' && b.t1 === null ? { ...b, t1: tFull, label: 'delayed ACK (huỷ)' } : b));
      s.arrows.push({ key: 'resp', from: 's', t0: tFull, t1: tFull + OW, label: `resp ${RESP} B + ACK`, tone: 'ok', lf: 0.5 });
      s.sVars = sVars({ app: 'write(response)', recv: HDR + BODY, timer: 'không chạy (đi nhờ)' });
      s.sHl = ['app'];
      s.recvBuf = [
        { id: 'h', text: 'hdr 8B', tone: 'app' },
        { id: 'b', text: 'body 40B', tone: 'app' },
      ];
      s.cHl = [];
    },
  );
  step(
    {
      title: `t=${total}: client nhận response · ${total} ms`,
      note: stall ? (
        <>
          <p>
            Response về sau <b>{total} ms</b>, trong khi lý tưởng là {2 * OW} ms: chậm gấp {Math.round(total / (2 * OW))} lần. Phần lớn thời gian là đồng hồ
            delayed ACK {DACK} ms: không ai làm gì, chỉ chờ.
          </p>
          <p>
            Với một service gọi DB hay cache hàng trăm lần mỗi request theo kiểu này, độ trễ cộng dồn rất nhanh. Trên Windows (delayed ACK 200 ms) còn tệ hơn
            nhiều.
          </p>
        </>
      ) : (
        <p>
          Response về sau <b>{total} ms</b>: đúng khoảng 1 RTT. {p === 'write-write' ? 'TCP_NODELAY phá vòng chờ: body đi ngay, server trả lời ngay.' : 'Request đi trong một segment, Nagle không có gì để giữ, delayed ACK có response để đi nhờ.'}
        </p>
      ),
      code: 'client:@read',
      log: stall ? log.warn(`request→response ${total} ms (lý tưởng ${2 * OW} ms)`) : log.ok(`request→response ${total} ms`),
    },
    (s) => {
      s.t = total;
      s.done = total;
      s.cVars = cVars({ app: 'nhận response', unacked: 0, held: 0, got: RESP });
      s.cHl = ['đã nhận'];
      s.sendBuf = [
        { ...hdrSent, tone: 'ok' },
        { ...bodyHeld, tone: 'ok' },
      ];
      s.sHl = [];
    },
  );
  if (p === 'write-write' && nodelay)
    step(
      {
        title: 'Cái giá của TCP_NODELAY',
        note: (
          <>
            <p>
              NODELAY sửa được độ trễ, nhưng bây giờ <b>mỗi write() là một gói</b>. Request này tốn 2 gói thay vì 1. Nếu code ghi từng dòng log, từng trường JSON
              bằng một write riêng, bạn sẽ bắn hàng nghìn gói 1–10 byte: đúng thứ Nagle được sinh ra để ngăn.
            </p>
            <p>
              Cách tốt nhất vẫn là <b>gom trong app</b> (một buffer, writev, cork), và bật NODELAY để chắc chắn mảnh cuối không bị giữ lại.
            </p>
          </>
        ),
        code: 'client:@nodelay',
        log: log.os('2 segment cho 48 B dữ liệu'),
      },
      () => {},
    );
  if (p !== 'write-write')
    step(
      {
        title: `Nagle ${nodelay ? 'đã tắt nhưng' : 'vẫn bật nhưng'} không còn quan trọng`,
        note: (
          <p>
            Nagle chỉ giữ gói nhỏ <b>khi còn dữ liệu chưa ACK</b>. Request gửi trong một lần thì không có "lần thứ hai" để bị giữ. TCP_NODELAY bật hay tắt cho kết quả
            như nhau ở đây (thử đổi Inputs). Cách sửa gốc rễ là <b>đừng chia một message thành nhiều write nhỏ</b>.
          </p>
        ),
        code: at('tcp_rules.txt', 'elif không còn byte nào'),
      },
      () => {},
    );

  /* ---- Kết ---- */
  step(
    {
      title: 'So sánh 4 cấu hình',
      note: (
        <>
          <p>
            Thanh dưới cùng so sánh thời gian request→response. Chỉ duy nhất tổ hợp <b>write-write-read + Nagle + delayed ACK</b> bị kẹt; mọi cách khác đều ≈ 1 RTT.
          </p>
          <p>
            Liên quan tới câu hỏi "gửi hai message liên tiếp, bên nhận có đọc được hai lần không?": không chắc. Ở đây khi gộp, server nhận 48 byte trong một lần{' '}
            <code>read()</code>; khi Nagle giữ lại, nó nhận 8 rồi 40. TCP là dòng byte, ranh giới write không được giữ. App phải tự đóng khung message (length
            prefix) như server này đếm đủ 48 byte.
          </p>
        </>
      ),
      code: 'server:@short',
    },
    (s) => {
      s.compare = true;
    },
  );
  step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Nagle (gom gói nhỏ khi còn dữ liệu chưa ACK) + delayed ACK (chờ để ACK đi nhờ) + mẫu write-write-read = kẹt khoảng 40 ms (Windows 200 ms) mỗi request.
            Sửa: gộp message thành một lần write/writev/cork; với giao thức request/response nhỏ, bật TCP_NODELAY (Go, nhiều driver DB và Redis đã bật sẵn).
          </p>
          <p>Đổi Inputs: bật TCP_NODELAY, hoặc chọn kiểu gửi khác, để so sánh sơ đồ thang.</p>
        </>
      ),
      log: log.ok(`${PATTERN_LABEL[p]}, NODELAY ${nodelay ? 'bật' : 'tắt'}: ${total} ms`),
    },
    (s) => {
      s.cHl = [];
      s.sHl = [];
    },
  );
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function Vars({ title, rows, hl, tone }: { title: string; rows: [string, string][]; hl: string[]; tone: Tone }) {
  return (
    <div className={`minitable tone-${tone}`} style={{ padding: '4px 8px' }}>
      <div style={{ fontSize: 15, marginBottom: 2 }}>{title}</div>
      {rows.map(([k, v]) => (
        <div
          key={k}
          style={{
            display: 'flex',
            flexDirection: 'column',
            padding: '1px 4px',
            borderRadius: 4,
            background: hl.includes(k) ? 'color-mix(in srgb, var(--tone) 30%, transparent)' : 'transparent',
          }}
        >
          <span style={{ color: 'var(--muted)', fontSize: 13, lineHeight: 1.15 }}>{k}</span>
          <span style={{ fontFamily: 'var(--mono)', fontSize: 11.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', lineHeight: 1.3 }}>{v}</span>
        </div>
      ))}
    </div>
  );
}

const CONFIGS: { p: Pattern; nd: boolean; label: string }[] = [
  { p: 'write-write', nd: false, label: 'write+write, Nagle' },
  { p: 'write-write', nd: true, label: 'write+write, NODELAY' },
  { p: 'concat', nd: false, label: 'gộp 1 write' },
  { p: 'cork', nd: false, label: 'cork / writev' },
];

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const nodelay = inputs.nodelay === true;
  const raw = String(inputs.pattern ?? 'write-write');
  const p: Pattern = raw === 'concat' || raw === 'cork' ? raw : 'write-write';
  const y = (t: number) => Y0 + (t / s.tmax) * (Y1 - Y0);
  const nowY = y(s.t);
  const tickStep = s.tmax > 30 ? 10 : 2;
  const ticks: number[] = [];
  for (let t = 0; t <= s.tmax; t += tickStep) ticks.push(t);

  return (
    <Stage label="Nagle và delayed ACK trên sơ đồ thang">
      <Label x={480} y={26} anchor="middle" size={18} weight={700}>
        {PATTERN_LABEL[p]} · TCP_NODELAY {nodelay ? 'bật' : 'tắt'}
      </Label>
      <Label x={SX + 10} y={52} size={15} mono anchor="start" tone="danger">
        t = {s.t} ms
      </Label>

      {/* Hai bên */}
      <Html x={10} y={40} w={220} h={232}>
        <Vars title="Client (kernel)" rows={s.cVars} hl={s.cHl} tone="app" />
      </Html>
      <Html x={730} y={74} w={220} h={170}>
        <Vars title="Server (kernel)" rows={s.sVars} hl={s.sHl} tone="kernel" />
      </Html>
      <Slots x={18} y={306} items={s.sendBuf} slotW={100} slotH={28} capacity={2} tone="app" label="send buffer client" />
      <Slots x={738} y={306} items={s.recvBuf} slotW={100} slotH={28} capacity={2} tone="kernel" label="recv buffer server" />
      <Label x={18} y={360} size={12.5} tone="muted">
        cam = đã gửi chờ ACK · đỏ = bị giữ
      </Label>
      <Label x={18} y={378} size={12.5} tone="muted">
        xanh lá = đã ACK
      </Label>

      {/* Trục thời gian */}
      <Label x={CX} y={66} anchor="middle" size={15} weight={600}>
        client
      </Label>
      <Label x={SX} y={66} anchor="middle" size={15} weight={600}>
        server
      </Label>
      <line x1={CX} x2={CX} y1={74} y2={Y1 + 8} style={{ stroke: 'var(--c-app)', strokeWidth: 2.5 }} />
      <line x1={SX} x2={SX} y1={74} y2={Y1 + 8} style={{ stroke: 'var(--c-kernel)', strokeWidth: 2.5 }} />
      {ticks.map((t) => (
        <g key={t}>
          <line x1={CX - 5} x2={CX} y1={y(t)} y2={y(t)} style={{ stroke: 'var(--muted)' }} />
          <Label x={CX - 9} y={y(t) + 4} size={11} anchor="end" tone="muted" mono>
            {t}
          </Label>
        </g>
      ))}

      {/* Thanh chờ trên đường đời */}
      {s.bars.map((b) => {
        const t1 = b.t1 ?? s.t;
        if (t1 <= b.t0) return null;
        const x = b.side === 'c' ? CX : SX;
        const ya = y(b.t0);
        const yb = y(t1);
        const mid = (ya + yb) / 2 + (b.side === 'c' ? -8 : 14);
        return (
          <g key={b.key} className={`tone-${b.tone}`}>
            <rect x={x - 6} y={ya} width={12} height={yb - ya} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.5, transition: 'all var(--dur)' }} />
            {yb - ya > 30 && (
              <text
                x={b.side === 'c' ? x + 14 : x - 14}
                y={mid}
                textAnchor={b.side === 'c' ? 'start' : 'end'}
                fontSize={13.5}
                style={{ fill: 'var(--tone)', fontWeight: 600 }}
              >
                {b.label}
              </text>
            )}
          </g>
        );
      })}

      <line x1={CX} x2={SX} y1={nowY} y2={nowY} style={{ stroke: 'var(--c-danger)', strokeWidth: 1, strokeDasharray: '3 5', opacity: 0.6, transition: 'all var(--dur)' }} />

      {/* Mũi tên */}
      {s.arrows.map((a) => {
        const [xa, xb] = a.from === 'c' ? [CX, SX] : [SX, CX];
        const ya = y(a.t0);
        const yb = y(a.t1);
        const u = Math.max(0, Math.min(1, (s.t - a.t0) / (a.t1 - a.t0)));
        const ex = xa + (xb - xa) * u;
        const ey = ya + (yb - ya) * u;
        const arrived = s.t >= a.t1;
        const lx = xa + (xb - xa) * a.lf;
        const ly = ya + (yb - ya) * a.lf - 5;
        const lw = a.label.length * 6.7 + 8;
        const fresh = a.t0 === s.t || a.t1 === s.t;
        return (
          <g key={a.key}>
            <Wire from={[xa, ya]} to={u > 0.001 ? [ex, ey] : [xa + (xb - xa) * 0.02, ya + (yb - ya) * 0.02]} tone={a.tone} arrow={arrived ? 'end' : 'none'} active={!arrived} />
            <rect x={lx - lw / 2} y={ly - 11} width={lw} height={15} rx={3} style={{ fill: 'var(--bg-2)', opacity: 0.92 }} />
            <text x={lx} y={ly} textAnchor="middle" fontSize={11} className={`mono tone-${a.tone}`} style={{ fill: 'var(--tone)', fontWeight: fresh ? 700 : 500 }}>
              {a.label}
            </text>
          </g>
        );
      })}

      {/* Dưới cùng: đồng hồ / so sánh */}
      {!s.compare ? (
        <g>
          <Label x={40} y={468} size={14} weight={600}>
            request → response: {s.done !== null ? `${s.done} ms` : `đang chạy (${s.t} ms)`}
          </Label>
          {(() => {
            const W = 620;
            const sc = W / 62;
            const cur = s.done ?? s.t;
            return (
              <g>
                <rect x={300} y={478} width={W} height={22} rx={5} style={{ fill: 'var(--panel-2)', stroke: 'var(--line-2)' }} />
                <rect
                  x={300}
                  y={478}
                  width={Math.max(2, cur * sc)}
                  height={22}
                  rx={5}
                  className={`tone-${cur > 2 * OW + 1 ? 'danger' : 'ok'}`}
                  style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', transition: 'all var(--dur)' }}
                />
                <line x1={300 + 2 * OW * sc} x2={300 + 2 * OW * sc} y1={472} y2={506} style={{ stroke: 'var(--c-ok)', strokeWidth: 2 }} />
                <Label x={300 + 2 * OW * sc + 6} y={522} size={12.5} tone="ok">
                  lý tưởng 1 RTT = {2 * OW} ms
                </Label>
                <Label x={40} y={494} size={12.5} tone="muted">
                  thang 0 → 62 ms
                </Label>
              </g>
            );
          })()}
        </g>
      ) : (
        <g>
          {CONFIGS.map((c, i) => {
            const v = totalOf(c.p, c.nd);
            const yy = 446 + i * 23;
            const me = c.p === p && (c.p !== 'write-write' || c.nd === nodelay);
            return (
              <g key={c.label}>
                <Label x={40} y={yy + 15} size={13} weight={me ? 700 : 400}>
                  {c.label}
                </Label>
                <rect
                  x={240}
                  y={yy + 2}
                  width={Math.max(4, v * 9)}
                  height={17}
                  rx={4}
                  className={`tone-${v > 2 * OW + 1 ? 'danger' : 'ok'}`}
                  style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: me ? 2.5 : 1 }}
                />
                <Label x={240 + Math.max(4, v * 9) + 8} y={yy + 15} size={12} mono>
                  {v} ms
                </Label>
              </g>
            );
          })}
        </g>
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Triệu chứng</h2>
      <p>
        Một service gọi Redis, Postgres hay một RPC nội bộ trong cùng data center: RTT chưa tới 1 ms, nhưng mỗi lời gọi đo được <b>40 ms</b> (trên Windows là{' '}
        <b>200 ms</b>), đều như máy đếm. CPU rảnh, mạng rảnh, không có lỗi. Bật <code>TCP_NODELAY</code> thì hết. Đây là một trong những lỗi hiệu năng nổi tiếng nhất
        của TCP, và nó đến từ hai tối ưu đều hợp lý khi đứng riêng.
      </p>

      <h2>Hai tối ưu, một vòng chờ</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Thuật toán Nagle (bên gửi)</th>
            <th>Delayed ACK (bên nhận)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Mục đích</td>
            <td>Bớt gói tí hon (1 byte dữ liệu + 40 byte header)</td>
            <td>Bớt gói ACK riêng; cho ACK đi nhờ response</td>
          </tr>
          <tr>
            <td>Luật</td>
            <td>Còn dữ liệu chưa ACK → giữ gói nhỏ lại tới khi có ACK hoặc đủ MSS</td>
            <td>Không ACK ngay; chờ có dữ liệu gửi về, hoặc 2 segment đầy, hoặc hết giờ</td>
          </tr>
          <tr>
            <td>Chờ bao lâu</td>
            <td>Tới khi ACK về</td>
            <td>Linux 40 ms (tối thiểu), Windows 200 ms</td>
          </tr>
          <tr>
            <td>Tắt bằng</td>
            <td>
              <code>TCP_NODELAY</code>
            </td>
            <td>
              <code>TCP_QUICKACK</code> (Linux, chỉ có hiệu lực tạm thời)
            </td>
          </tr>
        </tbody>
      </table>
      <p>
        Mẫu <b>write-write-read</b>: app gửi một message bằng hai write nhỏ rồi chờ trả lời. Write #1 đi ngay. Write #2 bị Nagle giữ vì #1 chưa ACK. Bên nhận có #1
        nhưng chưa đủ để trả lời, nên không có gì cho ACK đi nhờ, và nó hoãn ACK. Hai bên chờ nhau cho tới khi đồng hồ delayed ACK hết. Mẫu write-read (một write)
        hoặc write-write-write lớn hơn MSS thì không bị.
      </p>

      <h2>Cách sửa, theo thứ tự nên ưu tiên</h2>
      <ol>
        <li>
          <b>Gộp message trong app</b>: xây đủ request trong một buffer rồi write một lần; hoặc <code>writev()</code>; hoặc dùng buffered writer và chỉ flush ở cuối
          message. Ít system call hơn, ít gói hơn, Nagle không còn gì để giữ.
        </li>
        <li>
          <b>Bật TCP_NODELAY</b> cho giao thức request/response tương tác (RPC, DB, cache, HTTP). Đây là mặc định của Go (<code>net.TCPConn</code>), của server HTTP
          trong Node bản mới, của hầu hết driver Redis/Postgres phổ biến. Socket <code>net</code> thô của Node thì phải tự gọi <code>socket.setNoDelay(true)</code>.
        </li>
        <li>
          <b>Cork</b> khi muốn gom có chủ đích: Node <code>socket.cork()</code>/<code>uncork()</code> (gom ở user space rồi writev); Linux <code>TCP_CORK</code> hoặc{' '}
          <code>send(..., MSG_MORE)</code> (gom ở kernel, tự xả sau ~200 ms).
        </li>
      </ol>
      <p className="muted">
        Giản lược trong mô phỏng: Linux bắt đầu mỗi kết nối ở chế độ <b>quickack</b> (ACK ngay vài segment đầu), nên kẹt 40 ms thường thấy ở kết nối đã chạy một
        lúc (connection pool) hơn là request đầu tiên. Linux dùng biến thể Minshall của Nagle (chỉ chặn khi còn một segment <i>nhỏ</i> chưa ACK), kết quả trong ví dụ
        này như nhau. Thời gian delayed ACK thật thay đổi theo RTT; xử lý của server coi như bằng 0.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Viết protocol bằng nhiều write nhỏ</b>: ghi header, rồi từng trường, rồi body. Vừa chậm vì Nagle, vừa tốn system call. Luôn gom trước khi ghi.
        </li>
        <li>
          <b>Bật NODELAY rồi vẫn write từng byte</b>: hết trễ nhưng mạng ngập gói nhỏ, CPU tốn cho ngắt và header. NODELAY không thay thế được việc gom.
        </li>
        <li>
          <b>Benchmark trên localhost không thấy lỗi</b>: một số kernel xử lý loopback khác, RTT gần 0; lên production mới lộ. Đo trên mạng thật.
        </li>
        <li>
          <b>Nghĩ TCP giữ ranh giới message</b>: hai write có thể tới thành một lần đọc (khi gộp), một write có thể tới thành nhiều lần đọc. Luôn có framing (length
          prefix, delimiter).
        </li>
        <li>
          <b>Đặt TCP_QUICKACK một lần rồi yên tâm</b>: trên Linux cờ này không cố định, kernel có thể quay lại delayed ACK; phải đặt lại sau mỗi lần đọc.
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Nhận diện bằng phân bố độ trễ</b>: histogram có một "bậc" rõ ở +40 ms (hoặc +200 ms với client Windows) là dấu hiệu gần như chắc chắn. p50 có thể đẹp, p99
          thì không.
        </li>
        <li>
          <b>Pipelining và batching</b> ở tầng app (Redis pipeline, batch insert) giải quyết cùng gốc rễ: ít round trip, ít gói nhỏ.
        </li>
        <li>
          <b>nginx</b>: <code>tcp_nodelay on</code> (mặc định) cho keep-alive; <code>tcp_nopush on</code> + <code>sendfile on</code> để gửi file tĩnh thành gói đầy.
          Hai tuỳ chọn dùng cùng nhau: cork lúc gửi phần lớn, nodelay để xả mảnh cuối.
        </li>
        <li>
          <b>TLS</b> cũng gom dữ liệu thành record; một write TLS nhỏ = một record nhỏ = một segment nhỏ. Thư viện TLS tốt sẽ gộp; tự cài đặt thì lưu ý.
        </li>
        <li>
          <b>Throughput vs latency</b>: Nagle tốt cho luồng dữ liệu lớn gửi theo mảnh nhỏ (log, telemetry) khi không cần trả lời ngay; NODELAY tốt cho tương tác. Chọn
          theo kiểu traffic, không theo thói quen.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Xem khoảng cách thời gian giữa các gói (-ttt: chênh lệch với gói trước)
sudo tcpdump -i any -n -ttt 'tcp port 7000'
#  0.000000 IP c > s: Flags [P.], length 8      ← hdr
#  0.040121 IP s > c: Flags [.], ack 9          ← ACK trễ 40 ms
#  0.000043 IP c > s: Flags [P.], length 40     ← body bị Nagle giữ
#  0.000210 IP s > c: Flags [P.], length 16     ← response

# Mỗi write là một system call: thấy ngay mẫu write-write-read
strace -f -e trace=write,writev,sendto,setsockopt,read node client.js

# Trạng thái ACK của kết nối: ato (delayed ACK timeout), rtt
ss -tin dst :7000

# Bật NODELAY trong vài ngôn ngữ
#   Node:   socket.setNoDelay(true)
#   Python: s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
#   Java:   socket.setTcpNoDelay(true)
#   Go:     mặc định đã bật (conn.SetNoDelay(false) để tắt)`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Vì sao gọi Redis trong cùng data center mất đúng 40 ms?</b> Nagle giữ write thứ hai chờ ACK, bên kia hoãn ACK 40 ms vì không có gì để gửi kèm.
        </li>
        <li>
          <b>TCP_NODELAY làm gì? Có nên bật mọi nơi?</b> Tắt Nagle, gửi ngay mỗi write. Nên bật cho giao thức tương tác, nhưng vẫn phải gom write trong app.
        </li>
        <li>
          <b>Delayed ACK có lợi gì?</b> Giảm số gói ACK, cho ACK đi nhờ response; trong luồng dữ liệu lớn thì ACK một lần cho hai segment.
        </li>
        <li>
          <b>Gửi hai message liên tiếp, bên nhận có chắc đọc được hai lần?</b> Không. TCP là dòng byte; có thể gộp hoặc tách. Cần framing.
        </li>
      </ul>
      <p>
        Liên quan: <a href="#/lesson/tcp-handshake">Handshake, SEQ & ACK</a>, <a href="#/lesson/socket-buffer">Socket buffer</a>,{' '}
        <a href="#/lesson/congestion-control">Kiểm soát tắc nghẽn</a>, <a href="#/lesson/http-basics">HTTP cơ bản</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'nagle-delayed-ack',
  section: 'net',
  order: 145,
  stage: 4,
  level: 'Middle',
  title: 'Nagle, delayed ACK & độ trễ nhỏ giọt',
  short: 'Nagle & delayed ACK',
  summary: 'Gửi nhiều gói nhỏ liên tiếp bị trễ 40 ms vì Nagle gặp delayed ACK. Khi nào bật TCP_NODELAY.',
  code: [
    { name: 'client', lang: 'go', source: '', variants: CLIENT, caption: 'Client gửi request theo 3 cách' },
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Server chỉ trả lời khi đủ request' },
    { name: 'tcp_rules.txt', lang: 'text', source: RULES, caption: 'Luật Nagle và delayed ACK trong kernel' },
  ],
  inputs: [
    { key: 'nodelay', label: 'TCP_NODELAY (tắt Nagle)', type: 'toggle' },
    {
      key: 'pattern',
      label: 'Cách gửi request',
      type: 'select',
      options: [
        { value: 'write-write', label: 'write(hdr) + write(body) + read' },
        { value: 'concat', label: 'Gộp buffer, 1 lần write' },
        { value: 'cork', label: 'cork() → write ×2 → uncork()' },
      ],
      hint: 'Chỉ write-write với Nagle bật mới bị kẹt',
    },
  ],
  defaults: { nodelay: false, pattern: 'write-write' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Dữ liệu request' },
    { tone: 'kernel', label: 'ACK / delayed ACK' },
    { tone: 'ok', label: 'Response (kèm ACK)' },
    { tone: 'danger', label: 'Dữ liệu bị Nagle giữ' },
  ],
};

export default lesson;
