import type { ReactNode } from 'react';
import type { CodeFile, InputValues, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface Arrow {
  key: string;
  from: 'c' | 's';
  t0: number;
  t1: number;
  lostAt?: number;
  label: string;
  tone: Tone;
  /** Vị trí nhãn dọc theo mũi tên (0..1). */
  lf: number;
}

interface Gap {
  from: number;
  to: number;
  eq: number;
  label: string;
}

interface S {
  t: number;
  arrows: Arrow[];
  cState: string;
  sState: string;
  cVars: [string, string][];
  sVars: [string, string][];
  cHl: string[];
  sHl: string[];
  axis: { tmax: number; gaps: Gap[] };
}

const OW = 50;
const GAP = 20;
const MSS = 100;
const RTO0 = 200;
const C_ISN = 3200;
const S_ISN = 7100;
const N = 5;

const CX = 240;
const SX = 720;
const Y0 = 82;
const Y1 = 515;

const C_STATES = ['CLOSED', 'SYN_SENT', 'ESTABLISHED'];
const C_TRANS = ['connect() / gửi SYN', 'nhận SYN-ACK / gửi ACK'];
const S_STATES = ['CLOSED', 'LISTEN', 'SYN_RCVD', 'ESTABLISHED'];
const S_TRANS = ['listen()', 'nhận SYN / gửi SYN-ACK', 'nhận ACK'];

const APP: CodeFile['variants'] = {
  go: {
    file: 'app.go',
    source: `// client
conn, _ := net.Dial("tcp", "203.0.113.10:80") // SYN … ESTABLISHED «connect»
conn.Write(bytes.Repeat([]byte("x"), 500))      // 500 byte → 5 segment × 100 B «write»

// server
ln, _ := net.Listen("tcp", ":80") // socket + bind + listen «listen»
for {
	c, _ := ln.Accept() // accept(): kết nối đã ESTABLISHED «accept»
	go func() {
		buf := make([]byte, 4096)
		n, _ := c.Read(buf) «read»
		fmt.Println(n)
	}()
}
`,
  },
  node: {
    file: 'app.ts',
    source: `// client
import net from "node:net";
const sock = net.connect(80, "203.0.113.10", () => { // SYN … ESTABLISHED «connect»
  sock.write(Buffer.alloc(500, "x")); // 500 byte → 5 segment × 100 B «write»
});

// server
net.createServer((conn) => {          // accept(): kết nối đã ESTABLISHED «accept»
  conn.on("data", (buf) => console.log(buf.length)); «read»
}).listen(80);                         // socket + bind + listen «listen»
`,
  },
  java: {
    file: 'App.java',
    source: `// client
try (var sock = new Socket("203.0.113.10", 80)) { // SYN … ESTABLISHED «connect»
    sock.getOutputStream().write("x".repeat(500).getBytes()); // 500 byte → 5 segment × 100 B «write»
}

// server
try (var server = new ServerSocket(80)) { // socket + bind + listen «listen»
    while (true) {
        Socket conn = server.accept(); // accept(): kết nối đã ESTABLISHED «accept»
        Thread.startVirtualThread(() -> {
            try { System.out.println(conn.getInputStream().read(new byte[4096])); } «read»
            catch (IOException e) { }
        });
    }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// client
using var client = new TcpClient();
await client.ConnectAsync("203.0.113.10", 80); // SYN … ESTABLISHED «connect»
await client.GetStream().WriteAsync(new byte[500]); // 500 byte → 5 segment × 100 B «write»

// server
var listener = new TcpListener(IPAddress.Any, 80);
listener.Start(); // socket + bind + listen «listen»
while (true)
{
    var conn = await listener.AcceptTcpClientAsync(); // accept(): kết nối đã ESTABLISHED «accept»
    _ = Task.Run(async () => Console.WriteLine(await conn.GetStream().ReadAsync(new byte[4096]))); «read»
}
`,
  },
  rust: {
    file: 'main.rs',
    source: `// client (tokio)
let mut sock = TcpStream::connect("203.0.113.10:80").await?; // SYN … ESTABLISHED «connect»
sock.write_all(&[b'x'; 500]).await?; // 500 byte → 5 segment × 100 B «write»

// server
let listener = TcpListener::bind("0.0.0.0:80").await?; // socket + bind + listen «listen»
loop {
    let (mut conn, _) = listener.accept().await?; // accept(): kết nối đã ESTABLISHED «accept»
    tokio::spawn(async move {
        let mut buf = vec![0u8; 4096];
        println!("{}", conn.read(&mut buf).await.unwrap_or(0)); «read»
    });
}
`,
  },
};

const RULES = `# Kernel TCP (giản lược) · bên gửi
connect():   ISN = random32(); send SYN(seq=ISN); state = SYN_SENT
on SYN-ACK:  rcv_nxt = seq + 1; send ACK; state = ESTABLISHED
send(data):  seg.seq = snd_nxt; snd_nxt += len; start RTO timer
on ACK(a):   if a > snd_una: snd_una = a; dup = 0; restart timer
             elif a == snd_una: dup += 1
             if dup == 3: retransmit(snd_una)    # fast retransmit
on RTO:      retransmit(snd_una); RTO *= 2      # hết giờ

# Bên nhận
listen():    state = LISTEN
on SYN:      ISN = random32(); send SYN-ACK(seq=ISN, ack=seq+1)
on ACK:      state = ESTABLISHED; đưa vào accept queue
on DATA:     if seq == rcv_nxt: rcv_nxt += len (+ phần đệm liền sau)
             else: cất vào out-of-order buffer
             send ACK(rcv_nxt)                   # ACK tích luỹ
`;

interface Part {
  title: string;
  note: ReactNode;
  code?: string;
  log?: LogEntry[];
  mut: (s: S) => void;
}

const seqOf = (i: number) => C_ISN + 1 + (i - 1) * MSS;

function build(inputs: InputValues) {
  const drop = String(inputs.drop ?? 'mid');
  const lostIdx = drop === 'mid' ? 2 : drop === 'last' ? N : 0;

  /* ----- Mô phỏng theo sự kiện ----- */
  const parts = new Map<number, Part[]>();
  const add = (t: number, p: Part) => {
    if (!parts.has(t)) parts.set(t, []);
    parts.get(t)!.push(p);
  };
  const queue: { t: number; n: number; fn: () => void }[] = [];
  let qn = 0;
  const at = (t: number, fn: () => void) => queue.push({ t, n: qn++, fn });

  // biến của bên gửi
  let una = 1; // segment cũ nhất chưa ACK (1-based)
  let nxt = 1;
  let dup = 0;
  let rto = RTO0;
  let timerGen = 0;
  let timerAt = -1;
  // biến của bên nhận
  let rcvNext = 1;
  const ooo = new Set<number>();
  let sawOoo = false;
  let firstAck = true;

  const ackNum = (k: number) => seqOf(k); // ACK cho "segment tiếp theo cần là k"
  const cVars = (): [string, string][] => [
    ['ISN', String(C_ISN)],
    ['snd_una', una > N ? `${seqOf(N) + MSS} (hết)` : String(seqOf(una))],
    ['snd_nxt', String(seqOf(nxt))],
    ['RTO', timerAt >= 0 ? `${rto} ms` : 'tắt'],
    ['hết giờ lúc', timerAt >= 0 ? `t=${timerAt}` : '-'],
    ['ACK lặp', String(dup)],
  ];
  const sVars = (): [string, string][] => [
    ['ISN', String(S_ISN)],
    ['rcv_nxt', String(ackNum(rcvNext))],
    ['đến sớm', ooo.size ? [...ooo].sort().map((i) => `#${i}`).join(' ') : '(trống)'],
    ['app đã đọc', `${(rcvNext - 1) * MSS} B`],
  ];

  const startTimer = (t: number) => {
    timerGen += 1;
    const g = timerGen;
    timerAt = t + rto;
    at(timerAt, () => onTimeout(g));
  };
  const stopTimer = () => {
    timerGen += 1;
    timerAt = -1;
  };

  const sendSeg = (t: number, i: number, retx: boolean) => {
    const lost = !retx && i === lostIdx;
    const arrow: Arrow = {
      key: `d${i}${retx ? 'r' : ''}`,
      from: 'c',
      t0: t,
      t1: t + OW,
      label: `seq=${seqOf(i)} len=${MSS}${retx ? ' (gửi lại)' : ''}`,
      tone: 'app',
      lf: 0.28,
    };
    if (lost) {
      arrow.lostAt = t + OW / 2;
      arrow.lf = 0.22;
    }
    if (!retx) nxt = Math.max(nxt, i + 1);
    if (timerAt < 0) startTimer(t);
    const vars = cVars();
    if (retx)
      add(t, {
        title: '',
        note: null,
        mut: (s) => {
          s.arrows.push(arrow);
          s.cVars = vars;
        },
      });
    else
      add(t, {
        title: `Gửi segment #${i}: seq=${seqOf(i)}`,
        note:
          i === 1 ? (
            <>
              <p>
                <code>write()</code> đưa 500 byte vào send buffer. Kernel cắt thành 5 segment, mỗi segment {MSS} byte (MSS thật thường là
                1460; ở đây để số nhỏ cho dễ đọc). Segment #1 mang <b>seq={seqOf(1)}</b>: số thứ tự của <b>byte đầu tiên</b> trong segment.
              </p>
              <p>
                Kernel bật <b>bộ hẹn giờ RTO</b> ({rto} ms): nếu hết giờ mà chưa có ACK thì gửi lại. Nó không chờ ACK mới gửi tiếp: các segment
                sau đi liền theo.
              </p>
            </>
          ) : (
            <p>
              Segment #{i} mang seq={seqOf(i)} = {seqOf(i - 1)} + {MSS}. Seq tăng đúng bằng số byte đã gửi, nên bên nhận biết chính xác mỗi byte
              nằm ở đâu trong dòng dữ liệu. snd_nxt tiến lên {seqOf(i) + MSS}.
            </p>
          ),
        code: 'tcp_rules.txt:4',
        log: [log.net(`→ seq=${seqOf(i)} len=${MSS}`)],
        mut: (s) => {
          s.arrows.push(arrow);
          s.cVars = vars;
          s.cHl = ['snd_nxt'];
          s.sHl = [];
        },
      });
    if (lost)
      add(t + OW / 2, {
        title: `Segment #${i} bị mất giữa đường`,
        note: (
          <p>
            Một router trên đường vứt segment #{i} (seq={seqOf(i)}). Không ai được báo. Bên gửi chỉ có thể <b>suy ra</b> chuyện này từ những ACK
            (hoặc sự im lặng) quay về.{' '}
            {i === N ? 'Vì đây là segment cuối, phía sau không còn segment nào để kích hoạt ACK lặp.' : 'Các segment phía sau vẫn tới bình thường.'}
          </p>
        ),
        log: [log.warn(`router drop seq=${seqOf(i)}`)],
        mut: () => {},
      });
    else at(t + OW, () => onArrive(t + OW, i, retx));
    return arrow;
  };

  const onArrive = (t: number, i: number, retx: boolean) => {
    let note: ReactNode;
    let title: string;
    const lg: LogEntry[] = [];
    const isDup = i !== rcvNext;
    if (!isDup) {
      const before = rcvNext;
      rcvNext += 1;
      while (ooo.has(rcvNext)) {
        ooo.delete(rcvNext);
        rcvNext += 1;
      }
      const jumped = rcvNext - before;
      if (retx) {
        title = `#${i} gửi lại tới: lấp lỗ, ACK ${ackNum(rcvNext)}`;
        note = (
          <p>
            Segment gửi lại lấp đúng lỗ hổng.{' '}
            {jumped > 1 ? (
              <>
                Bên nhận giờ có liên tục {jumped} segment (#{before}…#{rcvNext - 1}), giao hết cho app và gửi <b>một</b> ACK{' '}
                {ackNum(rcvNext)}: ACK <b>tích luỹ</b> xác nhận tất cả byte trước {ackNum(rcvNext)}.
              </>
            ) : (
              <>
                Bên nhận giao cho app và gửi ACK {ackNum(rcvNext)}.
              </>
            )}
          </p>
        );
      } else {
        title = `Server nhận #${i}, trả ACK ${ackNum(rcvNext)}`;
        note =
          firstAck ? (
            <p>
              Segment #1 đúng byte đang chờ (rcv_nxt={seqOf(1)}). Kernel server chép vào recv buffer rồi trả <b>ACK {ackNum(rcvNext)}</b>. Con
              số ACK nghĩa là: "tôi đã nhận <b>đủ mọi byte trước {ackNum(rcvNext)}</b>, hãy gửi tiếp từ byte {ackNum(rcvNext)}".
            </p>
          ) : (
            <p>
              #{i} đúng thứ tự. rcv_nxt tiến lên {ackNum(rcvNext)}, server trả ACK {ackNum(rcvNext)}.
            </p>
          );
        firstAck = false;
      }
      lg.push(log.net(`server ← seq=${seqOf(i)}; → ACK ${ackNum(rcvNext)}`));
    } else {
      ooo.add(i);
      title = `#${i} tới sớm (đang chờ ${ackNum(rcvNext)}): ACK ${ackNum(rcvNext)} lặp`;
      note = !sawOoo ? (
        <>
          <p>
            Segment #{i} (seq={seqOf(i)}) tới, nhưng bên nhận đang chờ byte <b>{ackNum(rcvNext)}</b>. Có lỗ hổng! Kernel cất #{i} vào{' '}
            <b>out-of-order buffer</b> (không đưa cho app, vì TCP hứa đúng thứ tự).
          </p>
          <p>
            Rồi nó gửi <b>ngay</b> một ACK {ackNum(rcvNext)} nữa: ACK <b>lặp</b> (duplicate ACK). ACK không thể nói "tôi có #{i}", nó chỉ nói
            được "tôi vẫn kẹt ở {ackNum(rcvNext)}".
          </p>
        </>
      ) : (
        <p>
          #{i} cũng vào out-of-order buffer. Thêm một ACK {ackNum(rcvNext)} lặp nữa được gửi đi.
        </p>
      );
      sawOoo = true;
      lg.push(log.warn(`server: seq=${seqOf(i)} đến sớm → ACK ${ackNum(rcvNext)} (dup)`));
    }
    const a = ackNum(rcvNext);
    const arrow: Arrow = {
      key: `a${t}`,
      from: 's',
      t0: t,
      t1: t + OW,
      label: `ACK ${a}${isDup ? ' (lặp)' : ''}`,
      tone: 'kernel',
      lf: 0.28,
    };
    const sv = sVars();
    add(t, {
      title,
      note,
      code: isDup ? 'tcp_rules.txt:15-16' : 'tcp_rules.txt:14,16',
      log: lg,
      mut: (s) => {
        s.arrows.push(arrow);
        s.sVars = sv;
        s.sHl = isDup ? ['đến sớm'] : ['rcv_nxt'];
        s.cHl = [];
      },
    });
    const k = rcvNext;
    at(t + OW, () => onAck(t + OW, k));
  };

  const onAck = (t: number, k: number) => {
    const a = ackNum(k);
    if (k > una) {
      const acked = k - una;
      una = k;
      dup = 0;
      if (una > N) stopTimer();
      else startTimer(t);
      const vars = cVars();
      add(t, {
        title: una > N ? `Client nhận ACK ${a}: mọi byte đã tới` : `Client nhận ACK ${a}`,
        note:
          una > N ? (
            <p>
              ACK {a} xác nhận toàn bộ 500 byte{acked > 1 ? ` (một lúc ${acked} segment, nhờ ACK tích luỹ)` : ''}. Send buffer trống, bộ hẹn giờ
              tắt. Kernel bây giờ mới <b>chắc chắn</b> dữ liệu đã tới nơi.
            </p>
          ) : (
            <p>
              ACK {a} &gt; snd_una nên đây là ACK <b>mới</b>: các byte trước {a} đã tới, kernel xoá chúng khỏi send buffer, đặt lại bộ đếm ACK
              lặp và <b>khởi động lại</b> bộ hẹn giờ cho dữ liệu còn chờ.
            </p>
          ),
        code: 'tcp_rules.txt:5',
        log: [log.net(`client ← ACK ${a}`)],
        mut: (s) => {
          s.cVars = vars;
          s.cHl = ['snd_una', 'hết giờ lúc'];
        },
      });
    } else {
      dup += 1;
      const d = dup;
      if (d === 3) {
        const vars0 = cVars();
        add(t, {
          title: `ACK ${a} lặp lần 3 → fast retransmit #${una}`,
          note: (
            <>
              <p>
                Ba ACK lặp liên tiếp. Lập luận của TCP: nếu các segment <b>phía sau</b> vẫn tới được (nên mới sinh ra ACK lặp), thì mạng chưa
                hỏng hẳn, chỉ riêng byte {a} bị mất. Gửi lại segment #{una} <b>ngay</b>, không chờ RTO (hết ở {timerAt} ms).
              </p>
              <p className="muted">Vì sao là 3 mà không phải 1? Một hai ACK lặp có thể chỉ do gói tới lộn thứ tự, chưa chắc là mất.</p>
            </>
          ),
          code: 'tcp_rules.txt:6-7',
          log: [log.os('dup ACK = 3'), log.warn(`fast retransmit seq=${seqOf(una)}`)],
          mut: (s) => {
            s.cVars = vars0;
            s.cHl = ['ACK lặp'];
          },
        });
        sendSeg(t, una, true);
      } else {
        const vars = cVars();
        add(t, {
          title: `Client nhận ACK ${a} lặp (lần ${d})`,
          note:
            d === 1 ? (
              <p>
                ACK {a} bằng snd_una: không xác nhận thêm byte nào. Đây là ACK <b>lặp</b>. Bên gửi bắt đầu đếm: 1. Có thể chỉ là gói tới sai
                thứ tự, nên chưa làm gì.
              </p>
            ) : (
              <p>ACK {a} lặp lần {d}. Thêm một dấu hiệu byte {a} đang gặp chuyện.</p>
            ),
          code: 'tcp_rules.txt:6',
          log: [log.os(`dup ACK = ${d}`)],
          mut: (s) => {
            s.cVars = vars;
            s.cHl = ['ACK lặp'];
          },
        });
      }
    }
  };

  const onTimeout = (gen: number) => {
    if (gen !== timerGen || una > N) return;
    const t = timerAt;
    const old = rto;
    rto *= 2;
    timerAt = -1;
    add(t, {
      title: `Hết RTO: gửi lại #${una}`,
      note: (
        <>
          <p>
            Bộ hẹn giờ {old} ms hết hạn mà byte {seqOf(una)} vẫn chưa được ACK. Không có ACK lặp nào để dựa vào (segment cuối mất thì phía sau
            không còn gì để sinh ra ACK lặp), nên TCP chỉ còn cách <b>chờ hết giờ</b>. Đó là trường hợp chậm nhất.
          </p>
          <p>
            Gửi lại segment #{una} và <b>gấp đôi RTO</b> ({rto} ms): nếu mạng đang tắc, gửi dồn dập chỉ làm tệ hơn (exponential backoff).
          </p>
          <p className="muted">
            Linux thật tính RTO = SRTT + 4·RTTVAR (tối thiểu 200 ms) từ RTT đo được. Với mất gói ở đuôi, Linux còn có <b>TLP</b> (tail loss
            probe): sau khoảng 2 RTT im lặng nó chủ động gửi lại segment cuối để kích ACK, thường nhanh hơn chờ hết RTO.
          </p>
        </>
      ),
      code: 'tcp_rules.txt:8',
      log: [log.warn(`RTO ${old}ms hết → retransmit seq=${seqOf(una)}`)],
      mut: () => {},
    });
    sendSeg(t, una, true);
  };

  /* ----- Bắt tay ----- */
  const s0 = drop === 'syn' ? 1000 : 0;
  if (drop === 'syn') {
    add(0, {
      title: 'connect(): gửi SYN seq=3200',
      note: (
        <p>
          Kernel client chọn <b>ISN</b> (số thứ tự ban đầu) = {C_ISN}, gửi SYN và chuyển sang <code>SYN_SENT</code>. Đồng thời bật bộ hẹn giờ
          cho chính gói SYN: SYN cũng có thể mất.
        </p>
      ),
      code: 'tcp_rules.txt:2',
      log: [log.os('connect() → SYN seq=3200')],
      mut: (s) => {
        s.cState = 'SYN_SENT';
        s.arrows.push({ key: 'syn0', from: 'c', t0: 0, t1: OW, lostAt: OW / 2, label: `SYN seq=${C_ISN}`, tone: 'dns', lf: 0.22 });
        s.cVars = [
          ['ISN', String(C_ISN)],
          ['snd_una', String(C_ISN)],
          ['snd_nxt', String(C_ISN + 1)],
          ['RTO SYN', '1000 ms'],
          ['hết giờ lúc', 't=1000'],
          ['ACK lặp', '0'],
        ];
        s.cHl = ['ISN'];
      },
    });
    add(OW / 2, {
      title: 'SYN bị mất',
      note: (
        <p>
          Gói SYN bị vứt (firewall, router quá tải…). Server không biết có ai đang muốn kết nối. Client không nhận được gì, cũng không có ACK
          lặp nào: chỉ còn cách <b>chờ hết giờ</b>.
        </p>
      ),
      log: [log.warn('SYN lost')],
      mut: () => {},
    });
    add(1000, {
      title: 'Hết 1 giây: gửi lại SYN',
      note: (
        <>
          <p>
            RTO ban đầu cho SYN là <b>1 giây</b> (theo RFC 6298; nhiều hệ thống dùng đúng con số này). Hết giờ, client gửi lại SYN với{' '}
            <b>cùng ISN</b>. Nếu lại mất, lần sau chờ 2 s, rồi 4 s… Linux mặc định thử 6 lần (khoảng 2 phút) rồi mới báo{' '}
            <code>ETIMEDOUT</code>.
          </p>
          <p className="muted">
            Đây là lý do một server "chết im" (firewall DROP) làm client treo rất lâu, còn server "từ chối" (RST) thì báo lỗi ngay.
          </p>
        </>
      ),
      code: 'tcp_rules.txt:2',
      log: [log.warn('SYN timeout 1s → retransmit SYN')],
      mut: (s) => {
        s.arrows.push({ key: 'syn', from: 'c', t0: 1000, t1: 1000 + OW, label: `SYN seq=${C_ISN} (gửi lại)`, tone: 'dns', lf: 0.5 });
        s.cVars = s.cVars.map(([k, v]) => (k === 'RTO SYN' ? [k, '2000 ms'] : k === 'hết giờ lúc' ? [k, 't=3000'] : [k, v]));
        s.cHl = ['RTO SYN'];
      },
    });
  } else {
    add(0, {
      title: `connect(): gửi SYN seq=${C_ISN}`,
      note: (
        <>
          <p>
            Kernel client chọn <b>ISN</b> (Initial Sequence Number) = {C_ISN} rồi gửi gói <b>SYN</b> (synchronize): "tôi muốn kết nối, byte
            của tôi sẽ đánh số bắt đầu sau {C_ISN}". Trạng thái chuyển sang <code>SYN_SENT</code>.
          </p>
          <p className="muted">
            ISN thật là một số 32-bit gần như ngẫu nhiên. Nếu bắt đầu từ 0, kẻ tấn công dễ đoán số thứ tự để chèn gói giả, và gói cũ của một kết
            nối trước có thể bị nhầm là của kết nối mới.
          </p>
        </>
      ),
      code: 'tcp_rules.txt:2',
      log: [log.os(`connect() → SYN seq=${C_ISN}`)],
      mut: (s) => {
        s.cState = 'SYN_SENT';
        s.arrows.push({ key: 'syn', from: 'c', t0: 0, t1: OW, label: `SYN seq=${C_ISN}`, tone: 'dns', lf: 0.5 });
        s.cVars = [
          ['ISN', String(C_ISN)],
          ['snd_una', String(C_ISN)],
          ['snd_nxt', String(C_ISN + 1)],
          ['RTO SYN', '1000 ms'],
          ['hết giờ lúc', 't=1000'],
          ['ACK lặp', '0'],
        ];
        s.cHl = ['ISN'];
      },
    });
  }

  add(s0 + OW, {
    title: `Server: SYN-ACK seq=${S_ISN} ack=${C_ISN + 1}`,
    note: (
      <>
        <p>
          Kernel server thấy SYN tới cổng đang <code>LISTEN</code>. Nó chọn ISN của riêng mình = {S_ISN} và trả <b>SYN-ACK</b>: một gói vừa
          SYN (đánh số phía server) vừa ACK. <b>ack={C_ISN + 1}</b> nghĩa là "đã nhận SYN của bạn, chờ byte {C_ISN + 1}".
        </p>
        <p>
          SYN chiếm <b>1 số thứ tự</b> dù không mang byte dữ liệu nào, nên ack = ISN + 1. Trạng thái server: <code>SYN_RCVD</code>, kết nối nửa
          mở nằm trong <b>SYN queue</b>.
        </p>
      </>
    ),
    code: 'tcp_rules.txt:12',
    log: [log.net(`server → SYN-ACK seq=${S_ISN} ack=${C_ISN + 1}`)],
    mut: (s) => {
      s.sState = 'SYN_RCVD';
      s.arrows.push({ key: 'synack', from: 's', t0: s0 + OW, t1: s0 + OW * 2, label: `SYN-ACK seq=${S_ISN} ack=${C_ISN + 1}`, tone: 'dns', lf: 0.5 });
      s.sVars = [
        ['ISN', String(S_ISN)],
        ['rcv_nxt', String(C_ISN + 1)],
        ['đến sớm', '(trống)'],
        ['app đã đọc', '0 B'],
      ];
      s.sHl = ['ISN', 'rcv_nxt'];
      s.cHl = [];
    },
  });

  const h = s0 + OW * 2;
  add(h, {
    title: `Client: ACK ack=${S_ISN + 1} → ESTABLISHED`,
    note: (
      <>
        <p>
          Client nhận SYN-ACK, ghi nhớ ISN của server, trả <b>ACK</b> với ack={S_ISN + 1}. Với client, kết nối đã <code>ESTABLISHED</code>,{' '}
          <code>connect()</code> trả về và callback chạy: tốn đúng <b>1 RTT</b> ({OW * 2} ms){drop === 'syn' ? ', cộng 1 giây chờ SYN' : ''}.
        </p>
        <p>
          Vì sao cần bước thứ 3? Để server biết client <b>thật sự</b> nhận được số thứ tự của server. Cả hai hướng đều phải được xác nhận: SYN
          → ACK cho hướng client→server, SYN → ACK cho hướng ngược lại. SYN-ACK gộp hai việc vào một gói nên chỉ cần 3 bước thay vì 4.
        </p>
      </>
    ),
    code: 'tcp_rules.txt:3',
    log: [log.os('client ESTABLISHED'), log.net(`→ ACK ack=${S_ISN + 1}`)],
    mut: (s) => {
      s.cState = 'ESTABLISHED';
      s.arrows.push({ key: 'ack0', from: 'c', t0: h, t1: h + OW, label: `ACK seq=${C_ISN + 1} ack=${S_ISN + 1}`, tone: 'dns', lf: 0.62 });
      s.cVars = [
        ['ISN', String(C_ISN)],
        ['snd_una', String(C_ISN + 1)],
        ['snd_nxt', String(C_ISN + 1)],
        ['RTO', 'tắt'],
        ['hết giờ lúc', '-'],
        ['ACK lặp', '0'],
      ];
      s.cHl = ['snd_una', 'snd_nxt'];
      s.sHl = [];
    },
  });
  add(h + OW, {
    title: 'Server nhận ACK → ESTABLISHED, accept() trả về',
    note: (
      <p>
        ACK tới, server chuyển sang <code>ESTABLISHED</code>, kết nối chuyển từ SYN queue sang <b>accept queue</b>, và <code>accept()</code> trả
        về một socket mới. Để ý: client đã bắt đầu gửi dữ liệu <b>trước</b> lúc này. Client được phép gửi ngay sau khi gửi ACK.
      </p>
    ),
    code: 'tcp_rules.txt:13',
    log: [log.os('server ESTABLISHED; accept() → fd')],
    mut: (s) => {
      s.sState = 'ESTABLISHED';
      s.sHl = [];
    },
  });

  for (let i = 1; i <= N; i++) {
    const ti = h + 25 + (i - 1) * GAP;
    at(ti, () => sendSeg(ti, i, false));
  }

  // Chạy hàng đợi sự kiện
  let guard = 0;
  while (queue.length && guard++ < 500) {
    queue.sort((a, b) => a.t - b.t || a.n - b.n);
    const e = queue.shift()!;
    e.fn();
  }

  /* ----- Trục thời gian ----- */
  const times = [...parts.keys()].sort((a, b) => a - b);
  const tEnd = times[times.length - 1];
  const gaps: Gap[] = [];
  if (drop === 'syn') gaps.push({ from: 40, to: 990, eq: 40, label: 'chờ RTO 1 s' });
  if (drop === 'last') {
    const lastAck = times.filter((t) => t < tEnd - 100).pop() ?? 0;
    gaps.push({ from: lastAck + 15, to: tEnd - 110, eq: 40, label: `chờ RTO ${RTO0} ms` });
  }
  const axis = { tmax: tEnd + OW + 10, gaps };

  const scenario: Record<string, string> = {
    none: 'không mất gói',
    syn: 'mất SYN',
    mid: 'mất segment #2',
    last: 'mất segment cuối',
  };

  const r = recorder<S>({
    t: 0,
    arrows: [],
    cState: 'CLOSED',
    sState: 'CLOSED',
    cVars: [
      ['ISN', '(chưa chọn)'],
      ['snd_una', '-'],
      ['snd_nxt', '-'],
      ['RTO', 'tắt'],
      ['hết giờ lúc', '-'],
      ['ACK lặp', '0'],
    ],
    sVars: [
      ['ISN', '(chưa chọn)'],
      ['rcv_nxt', '-'],
      ['đến sớm', '(trống)'],
      ['app đã đọc', '0 B'],
    ],
    cHl: [],
    sHl: [],
    axis,
  });

  r.step({
    title: `Bắt tay 3 bước rồi gửi 500 byte · ${scenario[drop]}`,
    note: (
      <>
        <p>
          Hình bên là <b>sơ đồ thang</b> (ladder diagram): hai đường dọc là client và server, <b>thời gian chạy từ trên xuống</b>. Mỗi gói tin là
          một mũi tên chéo, vì đi từ bên này sang bên kia mất {OW} ms. Hai bên trái/phải là <b>máy trạng thái</b> và các biến TCP trong kernel.
        </p>
        <p>
          TCP phải giải quyết: hai bên thống nhất số thứ tự bắt đầu, rồi đánh số từng byte để phát hiện mất, trùng, lộn thứ tự.
        </p>
      </>
    ),
    code: 'app:@connect',
  });
  r.step(
    {
      title: 'Server: listen() → LISTEN',
      note: (
        <p>
          Server gọi <code>listen()</code>. Kernel chuyển socket sang <code>LISTEN</code>: sẵn sàng nhận SYN trên cổng 80. Chưa có kết nối
          nào, chưa có số thứ tự nào.
        </p>
      ),
      code: 'app:@listen',
      log: log.os('server: listen(:80)'),
    },
    (s) => {
      s.sState = 'LISTEN';
    },
  );

  for (const t of times) {
    const ps = parts.get(t)!;
    const visible = ps.filter((p) => p.title);
    r.step(
      {
        title: visible.map((p) => p.title).join(' · '),
        note: (
          <>
            {visible.map((p, i) => (
              <div key={i}>{p.note}</div>
            ))}
          </>
        ),
        code: visible.find((p) => p.code)?.code,
        log: ps.flatMap((p) => p.log ?? []),
      },
      (s) => {
        s.t = t;
        for (const p of ps) p.mut(s);
      },
    );
  }

  const total = tEnd;
  r.step(
    {
      title: `Tổng kết: xong sau ${total} ms`,
      note: (
        <>
          <p>
            Bắt tay tốn 1 RTT, rồi 500 byte được gửi liên tiếp, mỗi byte có số thứ tự riêng. Bên nhận trả ACK tích luỹ "đã đủ tới đây".{' '}
            {drop === 'mid' &&
              'Khi #2 mất, các segment sau sinh ra 3 ACK lặp và bên gửi gửi lại ngay (fast retransmit): chỉ chậm thêm khoảng 1 RTT.'}
            {drop === 'last' &&
              `Khi segment cuối mất, không có ACK lặp nào, nên phải chờ hết RTO (${RTO0} ms): chậm hơn hẳn fast retransmit.`}
            {drop === 'syn' && 'SYN mất thì phải chờ RTO ban đầu 1 giây: lý do kết nối tới server bị firewall chặn thường "treo" lâu.'}
            {drop === 'none' && 'Mạng tốt nên không cần gửi lại gì.'}
          </p>
          <p>
            Thử đổi Inputs sang các kiểu mất gói khác để so sánh thời gian. Bài tiếp: <a href="#/lesson/tcp-teardown">Đóng kết nối & TIME_WAIT</a>.
          </p>
        </>
      ),
      code: 'tcp_rules.txt:5-8',
      log: log.ok(`hoàn tất sau ${total} ms`),
    },
    (s) => {
      s.cHl = [];
      s.sHl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function mkY(axis: { tmax: number; gaps: Gap[] }) {
  const comp = (t: number) => {
    let c = t;
    for (const g of axis.gaps) {
      const inside = Math.min(Math.max(t - g.from, 0), g.to - g.from);
      c -= inside - inside * (g.eq / (g.to - g.from));
    }
    return c;
  };
  const cmax = comp(axis.tmax);
  return (t: number) => Y0 + (comp(t) / cmax) * (Y1 - Y0);
}

function StateCol({ x, states, trans, cur, title, sub }: { x: number; states: string[]; trans: string[]; cur: string; title: string; sub: string }) {
  const ci = states.indexOf(cur);
  return (
    <>
      <Box x={x} y={62} w={190} h={458} title={title} sub={sub} tone="kernel" />
      {states.map((st, i) => {
        const y = 112 + i * 52;
        return (
          <g key={st}>
            <Pill x={x + 14} y={y} text={st} tone={i === ci ? 'ok' : i < ci ? 'kernel' : 'muted'} solid={i === ci} />
            {i < states.length - 1 && (
              <>
                <line x1={x + 28} x2={x + 28} y1={y + 22} y2={y + 49} style={{ stroke: 'var(--line-2)', strokeWidth: 1.5 }} markerEnd="url(#arrow-muted)" />
                <Label x={x + 38} y={y + 40} size={12.5} tone="muted">
                  {trans[i]}
                </Label>
              </>
            )}
          </g>
        );
      })}
    </>
  );
}

function Vars({ rows, hl, tone }: { rows: [string, string][]; hl: string[]; tone: Tone }) {
  return (
    <div className={`minitable tone-${tone}`} style={{ padding: '4px 8px' }}>
      <div style={{ fontSize: 14, marginBottom: 2 }}>Biến trong kernel</div>
      {rows.map(([k, v]) => (
        <div
          key={k}
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            gap: 6,
            padding: '1px 4px',
            borderRadius: 4,
            background: hl.includes(k) ? 'color-mix(in srgb, var(--tone) 30%, transparent)' : 'transparent',
          }}
        >
          <span style={{ color: 'var(--muted)', fontSize: 13, whiteSpace: 'nowrap' }}>{k}</span>
          <span style={{ fontFamily: 'var(--mono)', fontSize: 11, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{v}</span>
        </div>
      ))}
    </div>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const y = mkY(s.axis);
  const drop = String(inputs.drop ?? 'mid');
  const ax = (from: 'c' | 's') => (from === 'c' ? [CX, SX] : [SX, CX]);
  const nowY = y(s.t);

  return (
    <Stage label="Sơ đồ thang: bắt tay TCP, seq và ACK">
      <Label x={480} y={26} anchor="middle" size={18} weight={700}>
        {drop === 'none' ? 'Không mất gói' : drop === 'syn' ? 'Mất gói SYN' : drop === 'mid' ? 'Mất segment #2' : 'Mất segment cuối (#5)'}
      </Label>
      <Label x={SX} y={26} anchor="end" size={16} mono>
        t = {s.t} ms
      </Label>

      <StateCol x={10} states={C_STATES} trans={C_TRANS} cur={s.cState} title="Client" sub="198.51.100.7:52344" />
      <StateCol x={760} states={S_STATES} trans={S_TRANS} cur={s.sState} title="Server" sub="203.0.113.10:80" />
      <Html x={18} y={330} w={174} h={182}>
        <Vars rows={s.cVars} hl={s.cHl} tone="app" />
      </Html>
      <Html x={768} y={330} w={174} h={182}>
        <Vars rows={s.sVars} hl={s.sHl} tone="kernel" />
      </Html>

      {/* Trục thời gian */}
      <Label x={CX} y={56} anchor="middle" size={15} weight={600}>
        client
      </Label>
      <Label x={SX} y={56} anchor="middle" size={15} weight={600}>
        server
      </Label>
      <line x1={CX} x2={CX} y1={66} y2={Y1 + 10} style={{ stroke: 'var(--c-app)', strokeWidth: 2.5 }} />
      <line x1={SX} x2={SX} y1={66} y2={Y1 + 10} style={{ stroke: 'var(--c-kernel)', strokeWidth: 2.5 }} />
      {s.axis.gaps.filter((g) => s.t >= g.from).map((g) => {
        const ya = y(g.from);
        const yb = y(g.to);
        return (
          <g key={g.from}>
            {[CX, SX].map((x) => (
              <rect key={x} x={x - 6} y={ya} width={12} height={yb - ya} style={{ fill: 'var(--bg-2)', stroke: 'none' }} />
            ))}
            {[CX, SX].map((x) => (
              <path
                key={`z${x}`}
                d={`M${x},${ya} l-5,${(yb - ya) / 4} l10,${(yb - ya) / 4} l-10,${(yb - ya) / 4} l5,${(yb - ya) / 4}`}
                style={{ fill: 'none', stroke: 'var(--muted)', strokeWidth: 1.5 }}
              />
            ))}
            <Label x={480} y={(ya + yb) / 2 + 5} anchor="middle" size={14} tone="muted">
              ⋯ {g.label} ⋯
            </Label>
          </g>
        );
      })}

      {/* Đường "bây giờ" */}
      <line x1={CX} x2={SX} y1={nowY} y2={nowY} style={{ stroke: 'var(--c-danger)', strokeWidth: 1, strokeDasharray: '3 5', opacity: 0.6, transition: 'all var(--dur)' }} />

      {/* Mũi tên */}
      {s.arrows.map((a) => {
        const [xa, xb] = ax(a.from);
        const ya = y(a.t0);
        const yb = y(a.t1);
        const tEnd = a.lostAt !== undefined ? Math.min(s.t, a.lostAt) : Math.min(s.t, a.t1);
        const u = Math.max(0, Math.min(1, (tEnd - a.t0) / (a.t1 - a.t0)));
        const ex = xa + (xb - xa) * u;
        const ey = ya + (yb - ya) * u;
        const arrived = a.lostAt === undefined && s.t >= a.t1;
        const lost = a.lostAt !== undefined && s.t >= a.lostAt;
        const tone: Tone = lost ? 'danger' : a.tone;
        const lx = xa + (xb - xa) * a.lf;
        const ly = ya + (yb - ya) * a.lf - 5;
        const lw = a.label.length * 6.7 + 8;
        const fresh = a.t0 === s.t || a.t1 === s.t || (a.lostAt !== undefined && a.lostAt === s.t);
        return (
          <g key={a.key}>
            {u > 0.001 && <Wire from={[xa, ya]} to={[ex, ey]} tone={tone} arrow={arrived ? 'end' : 'none'} active={!arrived && !lost} />}
            {lost && (
              <Label x={ex} y={ey + 6} anchor="middle" size={20} tone="danger" weight={700}>
                ✕
              </Label>
            )}
            <g opacity={fresh ? 1 : 0.85}>
              <rect x={lx - lw / 2} y={ly - 11} width={lw} height={15} rx={3} style={{ fill: 'var(--bg-2)', opacity: 0.92 }} />
              <text x={lx} y={ly} textAnchor="middle" fontSize={11} className={`mono tone-${tone}`} style={{ fill: 'var(--tone)', fontWeight: fresh ? 700 : 500 }}>
                {a.label}
              </text>
            </g>
          </g>
        );
      })}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao phải bắt tay?</h2>
      <p>
        TCP đánh số <b>từng byte</b> để phát hiện mất, trùng và lộn thứ tự. Nhưng số bắt đầu không phải 0: mỗi bên chọn một{' '}
        <b>ISN</b> (Initial Sequence Number) gần như ngẫu nhiên, và phải <b>báo cho bên kia</b> rồi <b>được xác nhận</b>. Hai hướng, mỗi hướng
        cần một SYN và một ACK. SYN-ACK gộp ACK của hướng này với SYN của hướng kia, nên tổng cộng là 3 gói.
      </p>
      <p>
        ISN ngẫu nhiên vì hai lý do: chống kẻ tấn công đoán số thứ tự để chèn gói giả, và tránh gói "lạc" của một kết nối cũ (cùng IP, cùng
        cổng) bị hiểu nhầm là thuộc kết nối mới.
      </p>

      <h2>Đọc seq và ack</h2>
      <table>
        <thead>
          <tr>
            <th>Gói</th>
            <th>seq</th>
            <th>ack</th>
            <th>Ý nghĩa</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>SYN</td>
            <td>3200</td>
            <td>-</td>
            <td>Byte của client đánh số từ 3201</td>
          </tr>
          <tr>
            <td>SYN-ACK</td>
            <td>7100</td>
            <td>3201</td>
            <td>Đã nhận SYN (SYN chiếm 1 số); byte của server từ 7101</td>
          </tr>
          <tr>
            <td>ACK</td>
            <td>3201</td>
            <td>7101</td>
            <td>Đã nhận SYN của server</td>
          </tr>
          <tr>
            <td>Dữ liệu #1</td>
            <td>3201</td>
            <td>7101</td>
            <td>Byte 3201…3300</td>
          </tr>
          <tr>
            <td>ACK</td>
            <td>7101</td>
            <td>3301</td>
            <td>Đã nhận đủ mọi byte trước 3301</td>
          </tr>
        </tbody>
      </table>
      <p>
        <b>ACK là tích luỹ</b>: nó luôn nói "byte tiếp theo tôi cần". Nhờ vậy một ACK bị mất không sao, ACK sau sẽ xác nhận luôn phần trước.
        Nhưng ACK tích luỹ không thể nói "tôi có #3, #4, #5 nhưng thiếu #2". Phần mở rộng <b>SACK</b> (bật mặc định trên Linux) bổ sung đúng
        thông tin đó.
      </p>

      <h2>Hai cách phát hiện mất gói</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Hết RTO (timeout)</th>
            <th>3 ACK lặp (fast retransmit)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Khi nào</td>
            <td>Không có ACK nào về trong thời gian RTO</td>
            <td>Các segment phía sau vẫn tới, sinh ra ACK lặp</td>
          </tr>
          <tr>
            <td>Tốc độ</td>
            <td>Chậm: RTO ≥ 200 ms (Linux), SYN là 1 s; mỗi lần thất bại gấp đôi</td>
            <td>Nhanh: khoảng 1 RTT</td>
          </tr>
          <tr>
            <td>Hay gặp khi</td>
            <td>Mất gói cuối, mất SYN, mạng chết hẳn</td>
            <td>Mất một gói giữa dòng dữ liệu dài</td>
          </tr>
          <tr>
            <td>Phản ứng nghẽn</td>
            <td>Mạnh (cwnd về 1)</td>
            <td>Nhẹ hơn (Reno: cwnd giảm nửa; CUBIC: còn 70%)</td>
          </tr>
        </tbody>
      </table>
      <p>
        Xem <a href="#/lesson/congestion-control">Flow & congestion control</a> để thấy hai kiểu mất gói ảnh hưởng tốc độ gửi thế nào.
      </p>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Seq đếm số gói."</b> Seq đếm <b>byte</b>. Gói 100 byte làm seq tăng 100. Chỉ SYN và FIN là chiếm 1 số dù không có dữ liệu.
        </li>
        <li>
          <b>"Server app xử lý bắt tay."</b> Kernel làm hết. App chỉ thấy <code>accept()</code> trả về khi kết nối đã ESTABLISHED. Nếu app chậm
          gọi <code>accept()</code>, kết nối chờ trong accept queue (kích thước theo <code>backlog</code>).
        </li>
        <li>
          <b>"Kết nối không được thì báo lỗi ngay."</b> Chỉ khi bên kia trả RST (cổng đóng). Nếu gói bị vứt im lặng, client thử lại SYN trong
          khoảng 2 phút. Hãy đặt connect timeout trong code.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Xem bắt tay thật (-S: in seq tuyệt đối thay vì tương đối)
sudo tcpdump -i any -n -S 'tcp port 80 and host example.com'
curl -s http://example.com > /dev/null

# Trạng thái các socket: SYN-SENT, SYN-RECV, ESTAB...
ss -tan

# RTO, rtt, số lần gửi lại của từng kết nối
ss -ti

# Số lần thử lại SYN trước khi bỏ cuộc
sysctl net.ipv4.tcp_syn_retries

# LISTEN: Recv-Q = số kết nối đang chờ accept(), Send-Q = backlog
ss -lnt

# Accept queue tràn, SYN bị bỏ, SYN cookie đã gửi
nstat -az TcpExtListenOverflows TcpExtListenDrops TcpExtSyncookiesSent
sysctl net.core.somaxconn net.ipv4.tcp_max_syn_backlog net.ipv4.tcp_syncookies`}</code>
      </pre>

      <h2>Góc senior: hai hàng đợi và SYN flood</h2>
      <ul>
        <li>
          <b>SYN queue</b> giữ kết nối <code>SYN_RECV</code> (đã gửi SYN-ACK, chờ ACK). <b>Accept queue</b> giữ kết nối đã ESTABLISHED, chờ
          app gọi <code>accept()</code>; độ dài tối đa là <code>min(backlog, net.core.somaxconn)</code>.
        </li>
        <li>
          <b>SYN flood</b>: kẻ tấn công gửi hàng loạt SYN giả mạo IP, không bao giờ gửi ACK, làm đầy SYN queue. Linux chống bằng{' '}
          <b>SYN cookie</b> (<code>tcp_syncookies=1</code>): khi hàng đợi đầy, ISN của SYN-ACK mã hoá thông tin kết nối, server không cần nhớ
          gì cho tới khi ACK hợp lệ quay về.
        </li>
        <li>
          <b>Accept queue tràn</b> (app accept chậm): Linux mặc định <b>bỏ</b> ACK cuối thay vì trả RST. Client tưởng đã ESTABLISHED và gửi
          request, nhưng server chưa có socket; request treo tới khi SYN-ACK được gửi lại. Dấu hiệu: <code>ListenOverflows</code> tăng, p99
          nhảy bậc 1 s, 3 s.
        </li>
        <li>
          <b>ISN</b> trên Linux theo RFC 6528: băm (4-tuple, khoá bí mật) cộng một đồng hồ tăng dần, vừa khó đoán vừa tăng đều theo thời gian.
        </li>
        <li>
          <b>Chi phí 1 RTT</b> cộng thêm TLS (1–2 RTT) là lý do phải tái dùng kết nối (keep-alive, pool). TCP Fast Open và TLS 1.3 0-RTT cố gắng
          gửi dữ liệu ngay trong gói đầu nhưng ít được bật rộng rãi.
        </li>
        <li>
          Luôn đặt <b>connect timeout</b> ngắn (vài trăm ms tới vài giây) trong HTTP client và DB driver; mặc định của OS là khoảng 2 phút.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Vì sao bắt tay 3 bước mà không phải 2?</b> Mỗi hướng cần SYN và ACK cho ISN của mình; bước 3 xác nhận ISN của server và giúp loại
          bỏ SYN cũ bị trễ từ kết nối trước.
        </li>
        <li>
          <b>SYN và FIN có mang dữ liệu không, sao vẫn tăng seq?</b> Mỗi cái chiếm 1 số thứ tự để có thể được ACK riêng.
        </li>
        <li>
          <b>Fast retransmit khác timeout thế nào?</b> 3 ACK lặp: gửi lại sau khoảng 1 RTT, cwnd giảm vừa phải. Timeout: chờ ≥ RTO, cwnd về 1.
        </li>
        <li>
          <b>connect() thành công có nghĩa là server app đã nhận kết nối?</b> Không, chỉ nghĩa là kernel server đã bắt tay xong.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'tcp-handshake',
  section: 'net',
  order: 142,
  stage: 4,
  level: 'Fresher',
  title: 'TCP: bắt tay 3 bước, sequence number & ACK',
  short: 'Handshake, SEQ & ACK',
  summary: 'SYN, SYN-ACK, ACK rồi gửi dữ liệu với seq/ack. Bật mất gói để xem TCP phát hiện và gửi lại.',
  code: [
    { name: 'app', lang: 'go', source: '', variants: APP, caption: 'Code của bạn: chỉ connect và write' },
    { name: 'tcp_rules.txt', lang: 'text', source: RULES, caption: 'Kernel làm gì với seq, ack, RTO' },
  ],
  inputs: [
    {
      key: 'drop',
      label: 'Làm mất gói',
      type: 'select',
      options: [
        { value: 'none', label: 'Không mất gói' },
        { value: 'mid', label: 'Mất segment #2 → 3 ACK lặp' },
        { value: 'last', label: 'Mất segment cuối → hết RTO' },
        { value: 'syn', label: 'Mất SYN → chờ 1 giây' },
      ],
      hint: 'Mỗi kiểu mất gói được phát hiện theo một cách khác nhau',
    },
  ],
  defaults: { drop: 'mid' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'dns', label: 'Bắt tay (SYN, SYN-ACK, ACK)' },
    { tone: 'app', label: 'Segment dữ liệu' },
    { tone: 'kernel', label: 'ACK của server' },
    { tone: 'danger', label: 'Gói bị mất' },
  ],
};

export default lesson;
