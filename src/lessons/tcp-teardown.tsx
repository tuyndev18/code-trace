import type { ReactNode } from 'react';
import type { CodeFile, InputValues, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Side = 'c' | 's';

interface Arrow {
  key: string;
  from: Side;
  t0: number;
  t1: number;
  lostAt?: number;
  label: string;
  tone: Tone;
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
  st: Record<Side, string>;
  vars: Record<Side, [string, string][]>;
  hl: Record<Side, string[]>;
  tw: Partial<Record<Side, [number, number]>>;
  axis: { tmax: number; gaps: Gap[] };
}

const OW = 50;
const MSL2 = 60000; // Linux: TIME_WAIT cố định 60 s
const RTO = 200;
const CX = 240;
const SX = 720;
const Y0 = 82;
const Y1 = 515;

const SEQ: Record<Side, number> = { c: 5001, s: 9001 };
const NAME: Record<Side, string> = { c: 'Client', s: 'Server' };

const ACTIVE = ['ESTABLISHED', 'FIN_WAIT_1', 'FIN_WAIT_2', 'TIME_WAIT', 'CLOSED'];
const ACTIVE_T = ['close() / gửi FIN', 'nhận ACK', 'nhận FIN / gửi ACK', 'chờ 2MSL'];
const PASSIVE = ['ESTABLISHED', 'CLOSE_WAIT', 'LAST_ACK', 'CLOSED'];
const PASSIVE_T = ['nhận FIN / gửi ACK', 'close() / gửi FIN', 'nhận ACK'];
const SIMUL = ['ESTABLISHED', 'FIN_WAIT_1', 'CLOSING', 'TIME_WAIT', 'CLOSED'];
const SIMUL_T = ['close() / gửi FIN', 'nhận FIN / gửi ACK', 'nhận ACK', 'chờ 2MSL'];

const CLOSE: CodeFile['variants'] = {
  go: {
    file: 'close.go',
    source: `// Bên đóng trước (active close)
func activeClose(c *net.TCPConn, req []byte) {
	c.Write(req) «send»
	c.CloseWrite() // shutdown(fd, SHUT_WR): gửi FIN, "tôi gửi xong rồi" «shutdown»
	buf := make([]byte, 4096)
	for {
		n, err := c.Read(buf) // vẫn đọc được (half-close) «drain»
		if err != nil { // io.EOF = read() trả 0 «drain»
			break «drain»
		}
		handle(buf[:n]) «drain»
	}
	c.Close() // bên kia cũng đã FIN → close(fd) «close»
}

// Bên đóng sau (passive close)
func passiveClose(c *net.TCPConn) {
	data, _ := io.ReadAll(c) // đọc tới io.EOF: đã nhận FIN «eof»
	handle(data) «eof»
	c.Write(rest) // vẫn gửi được khi đang CLOSE_WAIT «pwrite»
	c.Close()     // gửi FIN → LAST_ACK. Quên dòng này = kẹt CLOSE_WAIT «pclose»
}

// Đóng thô bạo: c.SetLinger(0) rồi c.Close() → SO_LINGER = 0, gửi RST «rst»
`,
  },
  node: {
    file: 'close.ts',
    source: `// Bên đóng trước (active close)
sock.write(req); «send»
sock.end(); // shutdown(fd, SHUT_WR): gửi FIN, "tôi gửi xong rồi" «shutdown»
sock.on("data", (buf) => handle(buf)); // vẫn đọc được (half-close) «drain»
sock.on("end", () => sock.destroy()); // read() trả 0: bên kia cũng đã FIN → close(fd) «close»

// Bên đóng sau (passive close). allowHalfOpen: nếu không,
// Node tự end() ngay khi nhận FIN và không gửi thêm được gì
net.createServer({ allowHalfOpen: true }, (sock) => {
  sock.on("data", (buf) => handle(buf)); «eof»
  sock.on("end", () => { // read() trả 0: đã nhận FIN, tức EOF «eof»
    sock.write(rest);    // vẫn gửi được khi đang CLOSE_WAIT «pwrite»
    sock.end();          // gửi FIN → LAST_ACK. Quên dòng này = kẹt CLOSE_WAIT «pclose»
  });
});

// Đóng thô bạo: sock.resetAndDestroy() → SO_LINGER = 0 + close(), gửi RST «rst»
`,
  },
  java: {
    file: 'Close.java',
    source: `// Bên đóng trước (active close)
void activeClose(Socket s, byte[] req) throws IOException {
  s.getOutputStream().write(req); «send»
  s.shutdownOutput(); // shutdown(fd, SHUT_WR): gửi FIN, "tôi gửi xong rồi" «shutdown»
  var in = s.getInputStream();
  byte[] buf = new byte[4096];
  for (int n; (n = in.read(buf)) != -1; ) // vẫn đọc được (half-close) «drain»
    handle(buf, n); «drain»
  s.close(); // read() = -1 (kernel trả 0): bên kia cũng đã FIN «close»
}

// Bên đóng sau (passive close)
void passiveClose(Socket s) throws IOException {
  byte[] all = s.getInputStream().readAllBytes(); // đọc tới -1: đã nhận FIN, tức EOF «eof»
  handle(all, all.length); «eof»
  s.getOutputStream().write(rest); // vẫn gửi được khi đang CLOSE_WAIT «pwrite»
  s.close(); // gửi FIN → LAST_ACK. Quên dòng này = kẹt CLOSE_WAIT «pclose»
}

// Đóng thô bạo: s.setSoLinger(true, 0); s.close(); → gửi RST «rst»
`,
  },
  csharp: {
    file: 'Close.cs',
    source: `// Bên đóng trước (active close)
void ActiveClose(Socket s, byte[] req) {
    s.Send(req); «send»
    s.Shutdown(SocketShutdown.Send); // shutdown(fd, SHUT_WR): gửi FIN «shutdown»
    var buf = new byte[4096];
    int n;
    while ((n = s.Receive(buf)) > 0) // vẫn đọc được (half-close) «drain»
        Handle(buf, n); «drain»
    s.Close(); // Receive() trả 0: bên kia cũng đã FIN «close»
}

// Bên đóng sau (passive close)
void PassiveClose(Socket s) {
    var buf = new byte[4096];
    int n;
    while ((n = s.Receive(buf)) > 0) «eof»
        Handle(buf, n); // n == 0: đã nhận FIN, tức EOF «eof»
    s.Send(rest);  // vẫn gửi được khi đang CLOSE_WAIT «pwrite»
    s.Close();     // gửi FIN → LAST_ACK. Quên dòng này = kẹt CLOSE_WAIT «pclose»
}

// Đóng thô bạo: s.LingerState = new LingerOption(true, 0); s.Close(); → gửi RST «rst»
`,
  },
  rust: {
    file: 'close.rs',
    source: `// Bên đóng trước (active close)
fn active_close(mut s: TcpStream, req: &[u8]) -> io::Result<()> {
    s.write_all(req)?; «send»
    s.shutdown(Shutdown::Write)?; // shutdown(fd, SHUT_WR): gửi FIN «shutdown»
    let mut buf = [0u8; 4096];
    loop {
        let n = s.read(&mut buf)?; // vẫn đọc được (half-close) «drain»
        if n == 0 { «drain»
            break; «drain»
        }
        handle(&buf[..n]); «drain»
    }
    Ok(())
} // read() trả 0: bên kia cũng đã FIN; s bị drop → close(fd) «close»

// Bên đóng sau (passive close)
fn passive_close(mut s: TcpStream) -> io::Result<()> {
    let mut data = Vec::new();
    s.read_to_end(&mut data)?; // đọc tới khi read() trả 0: đã nhận FIN «eof»
    handle(&data); «eof»
    s.write_all(REST)?; // vẫn gửi được khi đang CLOSE_WAIT «pwrite»
    drop(s); // close(): gửi FIN → LAST_ACK. Giữ s mãi = kẹt CLOSE_WAIT «pclose»
    Ok(())
}

// Đóng thô bạo: SockRef::from(&s).set_linger(Some(Duration::ZERO)) (socket2) rồi drop → RST «rst»
`,
  },
};

const SS_TXT = `$ ss -tan state time-wait | head -3
Recv-Q Send-Q  Local Address:Port    Peer Address:Port
0      0       198.51.100.7:52344    203.0.113.10:80
0      0       198.51.100.7:52346    203.0.113.10:80

$ ss -tan state close-wait          # nhiều dòng ở đây = app quên close()
$ sysctl net.ipv4.tcp_fin_timeout   # thời gian tối đa ở FIN_WAIT_2
net.ipv4.tcp_fin_timeout = 60
# TIME_WAIT trên Linux cố định 60 s (TCP_TIMEWAIT_LEN), không chỉnh bằng sysctl
`;

interface Opts {
  title: string;
  note: ReactNode;
  code?: string;
  log?: LogEntry | LogEntry[];
}

function build(inputs: InputValues) {
  const who = String(inputs.who ?? 'client');
  const lostAck = Boolean(inputs.lostAck ?? false);
  const simul = who === 'simul';
  const A: Side = who === 'server' ? 's' : 'c';
  const P: Side = A === 'c' ? 's' : 'c';

  const v = (app: string, send: string, recv: string, timer: string, res: string): [string, string][] => [
    ['app thấy', app],
    ['gửi được?', send],
    ['nhận được?', recv],
    ['hẹn giờ', timer],
    ['tài nguyên', res],
  ];
  const r = recorder<S>({
    t: 0,
    arrows: [],
    st: { c: 'ESTABLISHED', s: 'ESTABLISHED' },
    vars: {
      c: v('đang dùng', 'có', 'có', '-', 'socket + buffer'),
      s: v('đang dùng', 'có', 'có', '-', 'socket + buffer'),
    },
    hl: { c: [], s: [] },
    tw: {},
    axis: { tmax: 1, gaps: [] },
  });

  const at = (t: number, o: Opts, m?: (s: S) => void) =>
    r.step(o, (st) => {
      st.t = t;
      st.hl = { c: [], s: [] };
      m?.(st);
    });
  const arrow = (from: Side, t0: number, label: string, tone: Tone, extra: Partial<Arrow> = {}): Arrow => ({
    key: `${from}${t0}${label}`,
    from,
    t0,
    t1: t0 + OW,
    label,
    tone,
    lf: 0.28,
    ...extra,
  });
  const setVar = (st: S, side: Side, k: string, val: string) => {
    const row = st.vars[side].find((x) => x[0] === k);
    if (row) row[1] = val;
    st.hl[side].push(k);
  };

  /* ---------- Mở đầu ---------- */
  r.step({
    title: simul ? 'Hai bên cùng muốn đóng kết nối' : `${NAME[A]} xong việc và muốn đóng kết nối`,
    note: (
      <>
        <p>
          Kết nối đang <code>ESTABLISHED</code>, dữ liệu chảy theo <b>hai hướng độc lập</b>. Vì vậy đóng kết nối cũng phải đóng{' '}
          <b>từng hướng một</b>: mỗi bên gửi <b>FIN</b> ("tôi không gửi thêm gì nữa") và bên kia phải <b>ACK</b> cái FIN đó. Hai hướng × (FIN +
          ACK) = 4 gói.
        </p>
        <p>
          {simul
            ? 'Trong kịch bản này cả hai bên gọi close() gần như cùng lúc. Hiếm, nhưng TCP có trạng thái riêng cho nó.'
            : `Bên gọi close() trước gọi là bên đóng chủ động (active close), ở đây là ${NAME[A].toLowerCase()}. Bên kia là bên đóng bị động.`}
        </p>
      </>
    ),
    code: 'close:@send',
  });

  // tính trục thời gian sau; ghi lại thời điểm sự kiện
  let lastEvent = 0;
  let twSide: Side[] = [];
  let twStart: Partial<Record<Side, number>> = {};

  if (!simul) {
    const u = SEQ[A];
    const w = SEQ[P];
    const half = A === 'c';
    // t=0: A gửi FIN
    at(
      0,
      {
        title: `${NAME[A]}: close() → FIN seq=${u}`,
        note: (
          <>
            <p>
              {half ? (
                <>
                  Client đã gửi xong request và gọi <code>shutdown(SHUT_WR)</code> (hoặc <code>close()</code>). Kernel gửi <b>FIN</b> seq={u}.
                  FIN chiếm 1 số thứ tự như SYN.
                </>
              ) : (
                <>
                  Server thấy kết nối keep-alive nhàn rỗi quá lâu và gọi <code>close()</code>. Kernel gửi <b>FIN</b> seq={u}. FIN chiếm 1 số thứ
                  tự như SYN.
                </>
              )}
            </p>
            <p>
              {NAME[A]} chuyển sang <code>FIN_WAIT_1</code>: đã gửi FIN, đang chờ ACK. Từ giờ {NAME[A].toLowerCase()} <b>không gửi dữ liệu</b>{' '}
              được nữa, nhưng vẫn có thể <b>nhận</b>.
            </p>
          </>
        ),
        code: 'close:@shutdown',
        log: log.os(`${NAME[A].toLowerCase()}: FIN seq=${u} → FIN_WAIT_1`),
      },
      (st) => {
        st.st[A] = 'FIN_WAIT_1';
        st.arrows.push(arrow(A, 0, `FIN seq=${u}`, 'danger'));
        setVar(st, A, 'gửi được?', 'không (đã FIN)');
        setVar(st, A, 'app thấy', half ? 'shutdown(WR)' : 'đã close()');
      },
    );
    at(
      OW,
      {
        title: `${NAME[P]} nhận FIN → ACK, vào CLOSE_WAIT`,
        note: (
          <>
            <p>
              Kernel {NAME[P].toLowerCase()} ACK ngay cái FIN (ack={u + 1}) và chuyển sang <code>CLOSE_WAIT</code>. App bên này thấy{' '}
              <code>read()</code> trả về <b>0</b>: đó là tín hiệu <b>EOF</b>, "bên kia không gửi gì nữa".
            </p>
            <p>
              CLOSE_WAIT nghĩa là: <b>kernel đang chờ app của bạn gọi close()</b>. Kernel không tự đóng thay app được, vì app có thể vẫn còn dữ
              liệu muốn gửi.
            </p>
          </>
        ),
        code: 'close:@eof',
        log: [log.net(`${NAME[P].toLowerCase()} → ACK ack=${u + 1}`), log.os(`${NAME[P].toLowerCase()}: CLOSE_WAIT, read() = 0`)],
      },
      (st) => {
        st.st[P] = 'CLOSE_WAIT';
        st.arrows.push(arrow(P, OW, `ACK ack=${u + 1}`, 'kernel'));
        setVar(st, P, 'app thấy', 'read() → 0 (EOF)');
        setVar(st, P, 'nhận được?', 'không (đã có FIN)');
      },
    );
    let tFin: number;
    if (half) {
      at(
        OW + 20,
        {
          title: 'Half-close: server vẫn gửi nốt dữ liệu',
          note: (
            <>
              <p>
                Đây là <b>half-close</b>: hướng client→server đã đóng, nhưng hướng server→client <b>vẫn mở</b>. Server gửi nốt phần phản hồi
                còn lại (200 byte, seq={w}). Giống như nói "tôi hỏi xong rồi", nhưng vẫn nghe câu trả lời.
              </p>
              <p className="muted">
                Một số giao thức dựa vào đây: client gửi hết dữ liệu rồi shutdown(SHUT_WR) để báo "hết", server xử lý xong mới trả kết quả.
              </p>
            </>
          ),
          code: 'close:@pwrite',
          log: log.net(`server → seq=${w} len=200`),
        },
        (st) => {
          st.arrows.push(arrow(P, OW + 20, `seq=${w} len=200`, 'app'));
        },
      );
    }
    at(
      OW * 2,
      {
        title: `${NAME[A]} nhận ACK → FIN_WAIT_2`,
        note: (
          <p>
            ACK cho FIN tới. {NAME[A]} chuyển sang <code>FIN_WAIT_2</code>: hướng gửi của mình đã đóng xong, giờ chỉ <b>chờ FIN của bên kia</b>.
            Nếu bên kia không bao giờ gửi FIN (app quên close), Linux chỉ chờ tối đa <code>tcp_fin_timeout</code> (mặc định 60 s) với socket
            đã close().{' '}
            {half && (
              <>
                Ở đây client mới <code>shutdown(SHUT_WR)</code>, fd vẫn mở để đọc, nên <b>không có</b> giới hạn này: nó chờ FIN bao lâu cũng
                được.
              </>
            )}
          </p>
        ),
        code: 'ss.txt:7-8',
        log: log.os(`${NAME[A].toLowerCase()}: FIN_WAIT_2`),
      },
      (st) => {
        st.st[A] = 'FIN_WAIT_2';
        setVar(st, A, 'hẹn giờ', half ? 'không (shutdown)' : 'fin_timeout 60 s');
      },
    );
    if (half) {
      at(
        OW * 2 + 20,
        {
          title: 'Client vẫn nhận được dữ liệu và ACK',
          note: (
            <p>
              200 byte tới client đang ở FIN_WAIT_2. Client <b>vẫn nhận</b> bình thường: <code>read()</code> trả về dữ liệu, kernel trả ACK
              ack={w + 200}. Chỉ hướng gửi của client là đóng.
            </p>
          ),
          code: 'close:@drain',
          log: [log.os('client: read() = 200'), log.net(`client → ACK ack=${w + 200}`)],
        },
        (st) => {
          st.arrows.push(arrow(A, OW * 2 + 20, `ACK ack=${w + 200}`, 'kernel'));
          setVar(st, A, 'app thấy', 'read() = 200 B');
        },
      );
      tFin = OW * 3 + 30;
    } else {
      at(
        OW * 2 + 30,
        {
          title: 'Bóng đang ở phía app client',
          note: (
            <>
              <p>
                Client đang <code>CLOSE_WAIT</code>. Kernel đã làm xong phần của nó; giờ <b>chỉ app</b> mới quyết định khi nào đóng. Thư viện
                HTTP tốt sẽ thấy EOF, bỏ kết nối này khỏi pool và gọi <code>close()</code>.
              </p>
              <p>
                Nếu app không làm vậy (bug: quên close, kẹt trong vòng lặp…), socket nằm ở CLOSE_WAIT <b>mãi mãi</b>, giữ file descriptor và
                bộ nhớ. Nhiều CLOSE_WAIT trong <code>ss</code> gần như luôn là lỗi của code bạn.
              </p>
            </>
          ),
          code: 'close:@pclose',
          log: log.warn('client: CLOSE_WAIT chờ app close()'),
        },
        (st) => {
          setVar(st, P, 'hẹn giờ', 'không có!');
        },
      );
      tFin = OW * 3;
    }
    const tA = tFin + OW; // A nhận FIN
    at(
      tFin,
      {
        title: `${NAME[P]}: close() → FIN seq=${half ? w + 200 : w}, LAST_ACK`,
        note: (
          <p>
            App {NAME[P].toLowerCase()} gọi <code>close()</code>. Kernel gửi FIN của hướng còn lại và chuyển sang <code>LAST_ACK</code>: chờ ACK
            cuối cùng. Kernel bật bộ hẹn giờ gửi lại cho FIN này, như với mọi dữ liệu.
          </p>
        ),
        code: 'close:@pclose',
        log: log.os(`${NAME[P].toLowerCase()}: FIN → LAST_ACK`),
      },
      (st) => {
        st.st[P] = 'LAST_ACK';
        st.arrows.push(arrow(P, tFin, `FIN seq=${half ? w + 200 : w}`, 'danger'));
        setVar(st, P, 'app thấy', 'đã close()');
        setVar(st, P, 'gửi được?', 'không (đã FIN)');
        setVar(st, P, 'hẹn giờ', `RTO ${RTO} ms`);
      },
    );
    const finAck = half ? w + 201 : w + 1;
    at(
      tA,
      {
        title: `${NAME[A]} nhận FIN → ACK, vào TIME_WAIT`,
        note: (
          <>
            <p>
              {NAME[A]} nhận FIN, gửi <b>ACK cuối cùng</b> (ack={finAck}) và chuyển sang <code>TIME_WAIT</code>. App bên này đã xong từ lâu (
              <code>read()</code> trả 0), nhưng <b>kernel</b> vẫn giữ một mẩu trạng thái nhỏ của kết nối thêm <b>2MSL</b>.
            </p>
            <p>
              MSL (Maximum Segment Lifetime) là thời gian sống tối đa giả định của một gói trên mạng. RFC 793 đề xuất MSL = 2 phút (2MSL = 4
              phút); Linux dùng TIME_WAIT cố định 60 giây.
            </p>
          </>
        ),
        code: 'close:@close',
        log: [log.net(`${NAME[A].toLowerCase()} → ACK ack=${finAck}`), log.os(`${NAME[A].toLowerCase()}: TIME_WAIT 60 s`)],
      },
      (st) => {
        st.st[A] = 'TIME_WAIT';
        st.arrows.push(arrow(A, tA, `ACK ack=${finAck}`, 'kernel', lostAck ? { lostAt: tA + OW / 2, lf: 0.2 } : {}));
        st.tw[A] = [tA, tA + MSL2];
        setVar(st, A, 'app thấy', 'read() → 0, close()');
        setVar(st, A, 'nhận được?', 'không');
        setVar(st, A, 'hẹn giờ', '2MSL = 60 s');
        setVar(st, A, 'tài nguyên', 'chỉ còn 4-tuple');
      },
    );
    twSide = [A];
    twStart = { [A]: tA };
    if (lostAck) {
      at(
        tA + OW / 2,
        {
          title: 'ACK cuối cùng bị mất',
          note: (
            <p>
              ACK cuối bị mất trên đường. {NAME[P]} vẫn ở <code>LAST_ACK</code> và không biết FIN của mình đã tới chưa. Nếu {NAME[A].toLowerCase()}{' '}
              đã xoá sạch kết nối thì sao? Xem bước tiếp theo.
            </p>
          ),
          log: log.warn('ACK cuối bị mất'),
        },
        () => {},
      );
      const tRe = tFin + RTO;
      at(
        tRe,
        {
          title: `${NAME[P]} hết RTO: gửi lại FIN`,
          note: (
            <p>
              Hết {RTO} ms không có ACK, {NAME[P].toLowerCase()} gửi lại FIN. Đây chính là lý do thứ nhất cần TIME_WAIT: {NAME[A].toLowerCase()}{' '}
              <b>phải còn nhớ</b> kết nối này để trả lời đúng. Nếu nó đã quên, kernel sẽ coi FIN là gói lạ và trả <b>RST</b>, và{' '}
              {NAME[P].toLowerCase()} sẽ báo lỗi "connection reset" cho một kết nối vốn đóng bình thường.
            </p>
          ),
          code: 'close:@pclose',
          log: log.warn(`${NAME[P].toLowerCase()}: RTO → gửi lại FIN`),
        },
        (st) => {
          st.arrows.push(arrow(P, tRe, `FIN seq=${finAck - 1} (gửi lại)`, 'danger', { key: 'fin-re' }));
          setVar(st, P, 'hẹn giờ', `RTO ${RTO * 2} ms`);
        },
      );
      const tRa = tRe + OW;
      at(
        tRa,
        {
          title: `${NAME[A]} đang TIME_WAIT: ACK lại, đếm lại 2MSL`,
          note: (
            <p>
              Nhờ còn ở TIME_WAIT, {NAME[A].toLowerCase()} nhận ra FIN gửi lại thuộc kết nối nào, trả lại ACK và <b>khởi động lại</b> bộ đếm 2MSL.
              Kết nối được đóng sạch ở cả hai phía.
            </p>
          ),
          code: 'close:@close',
          log: [log.net(`${NAME[A].toLowerCase()} → ACK ack=${finAck} (lại)`), log.os('TIME_WAIT: đếm lại 60 s')],
        },
        (st) => {
          st.arrows.push(arrow(A, tRa, `ACK ack=${finAck}`, 'kernel', { key: 'ack-re' }));
          st.tw[A] = [st.tw[A]![0], tRa + MSL2];
          setVar(st, A, 'hẹn giờ', '2MSL (đếm lại)');
        },
      );
      twStart = { [A]: tRa };
      lastEvent = tRa + OW;
    } else {
      lastEvent = tA + OW;
    }
    at(
      lastEvent,
      {
        title: `${NAME[P]} nhận ACK → CLOSED`,
        note: (
          <p>
            ACK cuối tới, {NAME[P].toLowerCase()} chuyển thẳng sang <code>CLOSED</code> và giải phóng mọi thứ. Bên đóng <b>bị động không có
            TIME_WAIT</b>: gánh nặng đó luôn rơi vào bên đóng trước.
          </p>
        ),
        log: log.ok(`${NAME[P].toLowerCase()}: CLOSED`),
      },
      (st) => {
        st.st[P] = 'CLOSED';
        setVar(st, P, 'hẹn giờ', '-');
        setVar(st, P, 'tài nguyên', 'đã giải phóng');
        setVar(st, P, 'nhận được?', 'không');
      },
    );
  } else {
    // Đóng đồng thời
    at(
      0,
      {
        title: 'Cả hai cùng close(): hai FIN bắt chéo',
        note: (
          <p>
            Hai app gọi <code>close()</code> gần như cùng lúc. Mỗi kernel gửi FIN của mình (client seq={SEQ.c}, server seq={SEQ.s}) và chuyển
            sang <code>FIN_WAIT_1</code>. Hai FIN bắt chéo nhau trên đường.
          </p>
        ),
        code: 'close:@shutdown',
        log: [log.os('client: FIN → FIN_WAIT_1'), log.os('server: FIN → FIN_WAIT_1')],
      },
      (st) => {
        for (const x of ['c', 's'] as Side[]) {
          st.st[x] = 'FIN_WAIT_1';
          st.arrows.push(arrow(x, 0, `FIN seq=${SEQ[x]}`, 'danger', { lf: 0.25 }));
          setVar(st, x, 'gửi được?', 'không (đã FIN)');
          setVar(st, x, 'app thấy', 'đã close()');
        }
      },
    );
    at(
      OW,
      {
        title: 'Client nhận FIN khi đang FIN_WAIT_1 → CLOSING',
        note: (
          <>
            <p>
              Client đang chờ ACK cho FIN của mình, nhưng lại nhận được <b>FIN</b> của server. Nó ACK cái FIN đó (ack={SEQ.s + 1}) và chuyển sang{' '}
              <code>CLOSING</code>: "cả hai đều đã muốn đóng, tôi chỉ còn chờ ACK cho FIN của tôi".
            </p>
            <p className="muted">CLOSING là trạng thái hiếm gặp; bạn gần như chỉ thấy nó khi hai bên đóng cùng lúc.</p>
          </>
        ),
        code: 'close:@close',
        log: log.os(`client: CLOSING, → ACK ack=${SEQ.s + 1}`),
      },
      (st) => {
        st.st.c = 'CLOSING';
        st.arrows.push(arrow('c', OW, `ACK ack=${SEQ.s + 1}`, 'kernel', lostAck ? { lostAt: OW + OW / 2, lf: 0.2 } : { lf: 0.25 }));
        setVar(st, 'c', 'nhận được?', 'không (đã có FIN)');
      },
    );
    at(
      OW,
      {
        title: 'Server cũng vậy → CLOSING',
        note: <p>Đối xứng hoàn toàn: server nhận FIN của client, ACK (ack={SEQ.c + 1}), chuyển sang CLOSING.</p>,
        log: log.os(`server: CLOSING, → ACK ack=${SEQ.c + 1}`),
      },
      (st) => {
        st.st.s = 'CLOSING';
        st.arrows.push(arrow('s', OW, `ACK ack=${SEQ.c + 1}`, 'kernel', { lf: 0.25 }));
        setVar(st, 's', 'nhận được?', 'không (đã có FIN)');
      },
    );
    if (lostAck)
      at(
        OW + OW / 2,
        {
          title: 'ACK của client bị mất',
          note: <p>ACK client gửi cho FIN của server bị mất. Server vẫn kẹt ở CLOSING, chờ ACK.</p>,
          log: log.warn('ACK của client bị mất'),
        },
        () => {},
      );
    at(
      OW * 2,
      {
        title: 'Client nhận ACK → TIME_WAIT',
        note: (
          <p>
            ACK cho FIN của client tới. Hướng nào cũng đã có FIN và ACK, nhưng client vẫn vào <code>TIME_WAIT</code>: nó đã gửi ACK cho FIN của bên
            kia mà không biết ACK đó có tới không.
          </p>
        ),
        log: log.os('client: TIME_WAIT 60 s'),
      },
      (st) => {
        st.st.c = 'TIME_WAIT';
        st.tw.c = [OW * 2, OW * 2 + MSL2];
        setVar(st, 'c', 'hẹn giờ', '2MSL = 60 s');
        setVar(st, 'c', 'tài nguyên', 'chỉ còn 4-tuple');
      },
    );
    twSide = ['c'];
    twStart = { c: OW * 2 };
    if (!lostAck) {
      at(
        OW * 2,
        {
          title: 'Server cũng vào TIME_WAIT',
          note: (
            <p>
              Server cũng nhận ACK và vào <code>TIME_WAIT</code>. Khi đóng đồng thời, <b>cả hai bên</b> cùng phải chờ 2MSL, vì cả hai đều là bên
              "đóng chủ động".
            </p>
          ),
          log: log.os('server: TIME_WAIT 60 s'),
        },
        (st) => {
          st.st.s = 'TIME_WAIT';
          st.tw.s = [OW * 2, OW * 2 + MSL2];
          setVar(st, 's', 'hẹn giờ', '2MSL = 60 s');
          setVar(st, 's', 'tài nguyên', 'chỉ còn 4-tuple');
        },
      );
      twSide = ['c', 's'];
      twStart = { c: OW * 2, s: OW * 2 };
      lastEvent = OW * 2;
    } else {
      const tRe = RTO;
      at(
        tRe,
        {
          title: 'Server hết RTO: gửi lại FIN',
          note: (
            <p>
              Server gửi lại FIN. Client đang TIME_WAIT nên <b>còn nhớ</b> kết nối và sẽ trả lời đúng. Không có TIME_WAIT, client sẽ trả RST.
            </p>
          ),
          log: log.warn('server: RTO → gửi lại FIN'),
        },
        (st) => {
          st.arrows.push(arrow('s', tRe, `FIN seq=${SEQ.s} (gửi lại)`, 'danger', { key: 'fin-re' }));
          setVar(st, 's', 'hẹn giờ', `RTO ${RTO * 2} ms`);
        },
      );
      at(
        tRe + OW,
        {
          title: 'Client (TIME_WAIT) ACK lại, đếm lại 2MSL',
          note: <p>Client trả lại ACK và khởi động lại bộ đếm 2MSL.</p>,
          log: log.net(`client → ACK ack=${SEQ.s + 1} (lại)`),
        },
        (st) => {
          st.arrows.push(arrow('c', tRe + OW, `ACK ack=${SEQ.s + 1}`, 'kernel', { key: 'ack-re' }));
          st.tw.c = [st.tw.c![0], tRe + OW + MSL2];
          setVar(st, 'c', 'hẹn giờ', '2MSL (đếm lại)');
        },
      );
      at(
        tRe + OW * 2,
        {
          title: 'Server nhận ACK → TIME_WAIT',
          note: <p>Server cuối cùng cũng nhận được ACK và vào TIME_WAIT như client.</p>,
          log: log.os('server: TIME_WAIT 60 s'),
        },
        (st) => {
          st.st.s = 'TIME_WAIT';
          st.tw.s = [tRe + OW * 2, tRe + OW * 2 + MSL2];
          setVar(st, 's', 'hẹn giờ', '2MSL = 60 s');
          setVar(st, 's', 'tài nguyên', 'chỉ còn 4-tuple');
        },
      );
      twSide = ['c', 's'];
      twStart = { c: tRe + OW, s: tRe + OW * 2 };
      lastEvent = tRe + OW * 2;
    }
  }

  /* ---------- Vì sao TIME_WAIT ---------- */
  const tw0 = Math.max(...twSide.map((x) => twStart[x]!));
  const who1 = twSide.map((x) => NAME[x].toLowerCase()).join(' và ');
  at(
    lastEvent,
    {
      title: 'Vì sao phải chờ? Lý do 1: ACK cuối có thể mất',
      note: lostAck ? (
        <p>
          Bạn vừa thấy tận mắt: ACK cuối mất, bên kia gửi lại FIN, và {who1} còn ở TIME_WAIT nên trả lời được. Thời gian chờ phải đủ dài để FIN
          gửi lại kịp tới: một lượt ACK đi (≤ MSL) cộng một lượt FIN về (≤ MSL), tức <b>2MSL</b>.
        </p>
      ) : (
        <p>
          Bên gửi ACK cuối không bao giờ biết ACK đó có tới không (không ai ACK một ACK). Nếu nó mất, bên kia sẽ gửi lại FIN. {who1} phải{' '}
          <b>còn nhớ</b> kết nối để ACK lại, nếu không sẽ trả RST. Thời gian chờ: ACK đi (≤ MSL) + FIN về (≤ MSL) = <b>2MSL</b>. Bật input{' '}
          <i>"Làm mất ACK cuối"</i> để xem.
        </p>
      ),
      code: 'ss.txt:9',
    },
    () => {},
  );
  at(
    lastEvent,
    {
      title: 'Lý do 2: gói cũ còn lạc trên mạng',
      note: (
        <>
          <p>
            Một gói của kết nối này có thể đang <b>lạc</b> đâu đó (kẹt ở router, đi đường vòng). Nếu ngay lập tức có kết nối <b>mới</b> dùng đúng
            4-tuple (cùng IP, cùng cổng hai đầu), gói cũ tới muộn có thể bị hiểu nhầm là dữ liệu của kết nối mới, và làm hỏng nó âm thầm.
          </p>
          <p>
            Chờ 2MSL đảm bảo mọi gói cũ của cả hai hướng đã "chết" (hết TTL) trước khi 4-tuple này được dùng lại.
          </p>
        </>
      ),
      code: 'ss.txt:1-4',
    },
  );
  const tEnd = tw0 + MSL2;
  at(
    tEnd,
    {
      title: `Hết 2MSL (60 s): ${who1} → CLOSED`,
      note: (
        <p>
          Sau 60 giây, kernel xoá nốt mẩu trạng thái cuối cùng. 4-tuple được tự do. Trong 60 giây đó, socket TIME_WAIT <b>không</b> giữ buffer
          dữ liệu hay file descriptor của app: chỉ khoảng vài trăm byte trong kernel, và "giữ chỗ" đúng 4-tuple đó. Với bên đóng là client,
          điều này nghĩa là một <b>cổng nguồn tạm</b> không dùng lại được cho cùng đích trong 60 giây.
        </p>
      ),
      code: 'ss.txt:9',
      log: log.ok(`${who1}: CLOSED`),
    },
    (st) => {
      for (const x of twSide) {
        st.st[x] = 'CLOSED';
        setVar(st, x, 'hẹn giờ', '-');
        setVar(st, x, 'tài nguyên', 'đã giải phóng');
      }
    },
  );
  at(
    tEnd,
    {
      title: simul ? 'Thực tế: đóng đồng thời hiếm, TIME_WAIT thì không' : A === 'c' ? 'Thực tế: TIME_WAIT nằm ở client' : 'Thực tế: TIME_WAIT nằm ở server',
      note: simul ? (
        <p>
          Đóng đồng thời hiếm gặp, nhưng cho thấy quy tắc chung: <b>ai gửi ACK cho FIN cuối cùng thì phải TIME_WAIT</b>. Với server, quan trọng hơn là
          để ý <b>CLOSE_WAIT</b>: nó chỉ ra app không đóng socket.
        </p>
      ) : A === 'c' ? (
        <p>
          Khi client đóng trước, TIME_WAIT nằm ở client. Một client gọi API liên tục mà <b>không dùng lại kết nối</b> (không keep-alive, không
          pool) sẽ tích tụ hàng nghìn TIME_WAIT tới cùng một đích, và có thể <b>cạn cổng nguồn</b> (khoảng 28 000 cổng ephemeral mặc định): lỗi{' '}
          <code>EADDRNOTAVAIL</code>. Cách chữa đúng: connection pool / keep-alive. <code>net.ipv4.tcp_tw_reuse</code> (chỉ cho kết nối đi
          ra, cần TCP timestamps) và nới <code>ip_local_port_range</code> chỉ là chữa cháy.
        </p>
      ) : (
        <p>
          Khi server đóng trước (ví dụ đóng kết nối keep-alive nhàn rỗi), TIME_WAIT nằm ở <b>server</b>. Với server nhiều kết nối ngắn, điều này tạo
          ra rất nhiều dòng TIME_WAIT. Chúng rẻ (không giữ fd), nhưng là lý do nhiều giao thức thiết kế để <b>client đóng trước</b>. Còn{' '}
          <code>SO_REUSEADDR</code> cho phép server khởi động lại và <code>bind()</code> cổng 80 dù còn TIME_WAIT cũ.
        </p>
      ),
      code: simul ? 'ss.txt:6' : 'ss.txt:1-4',
    },
  );
  at(
    tEnd,
    {
      title: 'Cách đóng thô bạo: RST',
      note: (
        <>
          <p>
            Ngoài FIN còn một cách kết thúc nữa: gói <b>RST</b> (reset). Không bắt tay, không TIME_WAIT: kết nối biến mất ngay ở cả hai phía, dữ
            liệu còn trong buffer bị <b>vứt</b>, và bên kia nhận lỗi <code>ECONNRESET</code> ("connection reset by peer").
          </p>
          <p>
            RST xuất hiện khi: gửi tới cổng không ai nghe, app <code>close()</code> (hoặc bị kill) khi recv buffer còn dữ liệu chưa đọc, app
            đặt <code>SO_LINGER</code> = 0 rồi close(), gửi dữ liệu vào kết nối mà bên kia đã đóng hẳn, hoặc load balancer / firewall /
            NAT cắt kết nối nhàn rỗi. Thấy nhiều "connection reset" trong log thì hãy nghĩ tới mấy nguyên nhân
            này trước.
          </p>
        </>
      ),
      code: 'close:@rst',
    },
  );
  r.step(
    {
      title: 'Tổng kết: 4 gói, half-close, và ai phải chờ',
      note: (
        <>
          <p>
            Đóng TCP là đóng <b>từng hướng</b>: FIN → ACK, rồi FIN → ACK. Giữa hai lần là <b>half-close</b> (bên đóng sau vẫn gửi được, đang
            CLOSE_WAIT). Bên gửi ACK cho FIN cuối cùng giữ <b>TIME_WAIT 2MSL</b> để trả lời FIN gửi lại và để gói cũ hết hạn.
          </p>
          <p>
            Thử đổi Inputs: cho <b>{simul ? 'client đóng trước' : A === 'c' ? 'server đóng trước' : 'hai bên đóng cùng lúc'}</b>, hoặc{' '}
            {lostAck ? 'tắt' : 'bật'} <b>làm mất ACK cuối</b>.
          </p>
        </>
      ),
      code: 'close:@close,@pclose',
    },
    (st) => {
      st.hl = { c: [], s: [] };
    },
  );

  // Trục thời gian: nén khoảng 2MSL
  const gaps: Gap[] = [{ from: Math.max(lastEvent, tw0) + 30, to: tEnd - 20, eq: 60, label: 'TIME_WAIT: chờ 60 giây' }];
  const axis = { tmax: tEnd + 40, gaps };
  for (const f of r.frames) f.state.axis = axis;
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
        const y = 110 + i * 50;
        return (
          <g key={st}>
            <Pill x={x + 14} y={y} text={st} tone={i === ci ? (st === 'TIME_WAIT' || st === 'CLOSE_WAIT' ? 'danger' : 'ok') : i < ci ? 'kernel' : 'muted'} solid={i === ci} />
            {i < states.length - 1 && (
              <>
                <line x1={x + 28} x2={x + 28} y1={y + 22} y2={y + 47} style={{ stroke: 'var(--line-2)', strokeWidth: 1.5 }} markerEnd="url(#arrow-muted)" />
                <Label x={x + 38} y={y + 39} size={12.5} tone="muted">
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
      {rows.map(([k, v]) => (
        <div
          key={k}
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            gap: 4,
            padding: '0 4px',
            borderRadius: 4,
            background: hl.includes(k) ? 'color-mix(in srgb, var(--tone) 30%, transparent)' : 'transparent',
          }}
        >
          <span style={{ color: 'var(--muted)', fontSize: 13, whiteSpace: 'nowrap' }}>{k}</span>
          <span style={{ fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{v}</span>
        </div>
      ))}
    </div>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const y = mkY(s.axis);
  const who = String(inputs.who ?? 'client');
  const simul = who === 'simul';
  const A: Side = who === 'server' ? 's' : 'c';
  const roles = (x: Side) => (simul ? [SIMUL, SIMUL_T] : x === A ? [ACTIVE, ACTIVE_T] : [PASSIVE, PASSIVE_T]);
  const [cs, ct] = roles('c');
  const [ss, sst] = roles('s');
  const nowY = y(s.t);
  const xOf = (x: Side) => (x === 'c' ? CX : SX);

  return (
    <Stage label="Sơ đồ thang: đóng kết nối TCP">
      <Label x={480} y={26} anchor="middle" size={18} weight={700}>
        {simul ? 'Hai bên đóng cùng lúc' : `${NAME[A]} đóng trước`}
      </Label>
      <Label x={SX} y={26} anchor="end" size={16} mono>
        {s.t >= 10000 ? `t = ${(s.t / 1000).toFixed(2)} s` : `t = ${s.t} ms`}
      </Label>

      <StateCol x={10} states={cs} trans={ct} cur={s.st.c} title="Client" sub={simul ? 'đóng cùng lúc' : A === 'c' ? 'đóng chủ động' : 'đóng bị động'} />
      <StateCol x={760} states={ss} trans={sst} cur={s.st.s} title="Server" sub={simul ? 'đóng cùng lúc' : A === 's' ? 'đóng chủ động' : 'đóng bị động'} />
      <Html x={18} y={368} w={174} h={144}>
        <Vars rows={s.vars.c} hl={s.hl.c} tone="app" />
      </Html>
      <Html x={768} y={368} w={174} h={144}>
        <Vars rows={s.vars.s} hl={s.hl.s} tone="kernel" />
      </Html>

      <Label x={CX} y={56} anchor="middle" size={15} weight={600}>
        client
      </Label>
      <Label x={SX} y={56} anchor="middle" size={15} weight={600}>
        server
      </Label>
      <line x1={CX} x2={CX} y1={66} y2={Y1 + 10} style={{ stroke: 'var(--c-app)', strokeWidth: 2.5 }} />
      <line x1={SX} x2={SX} y1={66} y2={Y1 + 10} style={{ stroke: 'var(--c-kernel)', strokeWidth: 2.5 }} />

      {/* Dải TIME_WAIT */}
      {(['c', 's'] as Side[]).map((x) => {
        const tw = s.tw[x];
        if (!tw) return null;
        const ya = y(tw[0]);
        const yb = y(Math.min(s.t, tw[1]));
        const xx = xOf(x);
        const h = Math.max(yb - ya, 4);
        return (
          <g key={`tw${x}`} className="tone-danger">
            <rect x={xx - 6} y={ya} width={12} height={h} rx={3} style={{ fill: 'var(--tone)', opacity: 0.55, transition: 'height var(--dur)' }} />
            <Label x={x === 'c' ? xx + 12 : xx - 12} y={ya + 42} anchor={x === 'c' ? 'start' : 'end'} size={13} tone="danger">
              TIME_WAIT
            </Label>
          </g>
        );
      })}

      {s.axis.gaps
        .filter((g) => s.t >= g.from)
        .map((g) => {
          const ya = y(g.from);
          const yb = y(g.to);
          return (
            <g key={g.from}>
              {[CX, SX].map((x) => (
                <path
                  key={`z${x}`}
                  d={`M${x + 9},${ya} l-5,${(yb - ya) / 4} l10,${(yb - ya) / 4} l-10,${(yb - ya) / 4} l5,${(yb - ya) / 4}`}
                  style={{ fill: 'none', stroke: 'var(--muted)', strokeWidth: 1.5 }}
                />
              ))}
              <Label x={480} y={(ya + yb) / 2 + 5} anchor="middle" size={14} tone="muted">
                ⋯ {g.label} ⋯
              </Label>
            </g>
          );
        })}

      <line x1={CX} x2={SX} y1={nowY} y2={nowY} style={{ stroke: 'var(--c-danger)', strokeWidth: 1, strokeDasharray: '3 5', opacity: 0.6, transition: 'all var(--dur)' }} />

      {s.arrows.map((a) => {
        const xa = xOf(a.from);
        const xb = a.from === 'c' ? SX : CX;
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
        const fresh = a.t0 === s.t || a.t1 === s.t;
        return (
          <g key={a.key}>
            {u > 0.001 && <Wire from={[xa, ya]} to={[ex, ey]} tone={tone} arrow={arrived ? 'end' : 'none'} active={!arrived && !lost} />}
            {lost && (
              <Label x={ex} y={ey + 6} anchor="middle" size={20} tone="danger" weight={700}>
                ✕
              </Label>
            )}
            <rect x={lx - lw / 2} y={ly - 11} width={lw} height={15} rx={3} style={{ fill: 'var(--bg-2)', opacity: 0.92 }} />
            <text x={lx} y={ly} textAnchor="middle" fontSize={11} className={`mono tone-${tone}`} style={{ fill: 'var(--tone)', fontWeight: fresh ? 700 : 500 }}>
              {a.label}
            </text>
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
      <h2>Vì sao đóng kết nối cần 4 gói?</h2>
      <p>
        Kết nối TCP là <b>hai dòng byte độc lập</b>, mỗi hướng một dòng. FIN nghĩa là "hướng của tôi đã hết dữ liệu", không phải "tôi cúp máy".
        Mỗi FIN cần được ACK như dữ liệu thường. Hai hướng × (FIN + ACK) = 4 gói. Đôi khi bên đóng sau gộp ACK và FIN vào một gói (khi app đóng
        ngay), thành 3 gói.
      </p>

      <h2>Các trạng thái</h2>
      <table>
        <thead>
          <tr>
            <th>Trạng thái</th>
            <th>Ở bên</th>
            <th>Ý nghĩa</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>FIN_WAIT_1</td>
            <td>đóng trước</td>
            <td>Đã gửi FIN, chờ ACK</td>
          </tr>
          <tr>
            <td>FIN_WAIT_2</td>
            <td>đóng trước</td>
            <td>FIN đã được ACK, chờ FIN của bên kia (vẫn nhận được dữ liệu)</td>
          </tr>
          <tr>
            <td>CLOSE_WAIT</td>
            <td>đóng sau</td>
            <td>Đã nhận FIN (read() trả 0), chờ <b>app</b> gọi close()</td>
          </tr>
          <tr>
            <td>LAST_ACK</td>
            <td>đóng sau</td>
            <td>Đã gửi FIN, chờ ACK cuối</td>
          </tr>
          <tr>
            <td>CLOSING</td>
            <td>cả hai</td>
            <td>Đóng đồng thời: nhận FIN trước khi FIN của mình được ACK</td>
          </tr>
          <tr>
            <td>TIME_WAIT</td>
            <td>bên gửi ACK cuối</td>
            <td>Chờ 2MSL (60 s trên Linux) rồi mới xoá hẳn</td>
          </tr>
        </tbody>
      </table>

      <h2>Hai lý do của TIME_WAIT</h2>
      <ol>
        <li>
          <b>ACK cuối có thể mất.</b> Bên kia sẽ gửi lại FIN; bên đóng trước phải còn nhớ kết nối để ACK lại thay vì trả RST.
        </li>
        <li>
          <b>Gói cũ còn lạc trên mạng.</b> Chờ đủ lâu để mọi gói của kết nối cũ hết hạn, trước khi một kết nối mới dùng lại đúng 4-tuple.
        </li>
      </ol>

      <h2>Lỗi hay gặp ở backend</h2>
      <ul>
        <li>
          <b>Hàng nghìn CLOSE_WAIT.</b> Gần như luôn là bug của app: nhận EOF nhưng không close() (quên giải phóng kết nối trong pool, exception
          bỏ qua finally…). Kernel không thể tự dọn. Tìm bằng <code>ss -tanp state close-wait</code> để biết tiến trình nào.
        </li>
        <li>
          <b>Hàng nghìn TIME_WAIT ở client.</b> Do mở kết nối mới cho mỗi request. Dùng keep-alive / connection pool. Nếu cạn cổng nguồn sẽ gặp{' '}
          <code>EADDRNOTAVAIL</code> (cannot assign requested address).
        </li>
        <li>
          <b>Restart server báo "address already in use".</b> Còn socket cũ ở TIME_WAIT trên cổng nghe. Đặt <code>SO_REUSEADDR</code> (hầu hết
          framework đã làm sẵn).
        </li>
        <li>
          <b>Dùng RST để "đóng nhanh"</b> (SO_LINGER = 0): bỏ qua TIME_WAIT nhưng dữ liệu chưa gửi bị vứt và bên kia thấy lỗi "connection reset".
          Chỉ dùng khi thật sự hiểu hệ quả.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Đếm socket theo trạng thái
ss -tan | awk 'NR>1 {print $1}' | sort | uniq -c

# Ai đang giữ CLOSE_WAIT?
ss -tanp state close-wait

# Xem FIN/ACK thật
sudo tcpdump -i any -n 'tcp[tcpflags] & (tcp-fin|tcp-rst) != 0'

# Tóm tắt nhanh: bao nhiêu socket ở mỗi trạng thái (có dòng timewait)
ss -s

# TIME_WAIT tới một upstream cụ thể (client cạn cổng?)
ss -tan state time-wait dst 10.0.0.5:5432 | wc -l
sysctl net.ipv4.ip_local_port_range net.ipv4.tcp_tw_reuse net.ipv4.tcp_max_tw_buckets

# Tiến trình đang làm gì quanh close()/shutdown()
strace -f -e trace=shutdown,close -p <pid>`}</code>
      </pre>

      <h2>Góc senior: TIME_WAIT làm cạn cổng thế nào</h2>
      <p>
        Mỗi kết nối đi ra tới cùng một đích (IP đích, cổng đích) từ một IP nguồn cần một cổng tạm khác nhau. Dải mặc định 32768–60999 có khoảng{' '}
        <b>28 000</b> cổng, và mỗi cổng bị TIME_WAIT giữ <b>60 giây</b> sau khi client đóng. Vậy giới hạn là khoảng{' '}
        <b>28 000 / 60 ≈ 470 kết nối mới mỗi giây</b> tới một đích. Một service gọi DB hoặc API khác 1 000 lần/giây, mỗi lần mở kết nối
        mới, sẽ gặp <code>EADDRNOTAVAIL</code> sau chưa đầy một phút.
      </p>
      <ul>
        <li>
          <b>Chữa tận gốc</b>: dùng lại kết nối (HTTP keep-alive, connection pool cho DB/Redis, gRPC một kết nối nhiều stream).
        </li>
        <li>
          <b>Reverse proxy cũng là client</b>: nginx gọi upstream mà không bật <code>keepalive</code> trong khối <code>upstream</code> (kèm{' '}
          <code>proxy_http_version 1.1</code> và xoá header <code>Connection</code>) là nguồn TIME_WAIT kinh điển.
        </li>
        <li>
          <b>Chữa cháy</b>: nới <code>ip_local_port_range</code>, bật <code>tcp_tw_reuse</code> (cho phép kết nối đi ra dùng lại socket
          TIME_WAIT khi timestamps chứng minh an toàn), thêm IP nguồn hoặc IP đích.
        </li>
        <li>
          <b>Đừng</b> tìm <code>tcp_tw_recycle</code>: nó làm hỏng kết nối từ sau NAT và đã bị xoá khỏi Linux 4.12. Cũng đừng dùng{' '}
          <code>SO_LINGER = 0</code> để né TIME_WAIT trừ khi chấp nhận RST.
        </li>
        <li>
          <b>TIME_WAIT phía server</b> (server đóng trước) không làm cạn cổng, vì mỗi kết nối khác nhau ở IP/cổng của client. Nó chỉ tốn
          chút bộ nhớ; <code>tcp_max_tw_buckets</code> giới hạn tổng số.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Vì sao server nhiều kết nối ngắn thường thấy nhiều TIME_WAIT?</b> Vì bên nào đóng trước thì giữ TIME_WAIT 2MSL. Server đóng kết
          nối (HTTP/1.0, <code>Connection: close</code>, đóng keep-alive nhàn rỗi) thì mỗi request để lại một socket TIME_WAIT 60 s; 1 000
          req/s tương đương khoảng 60 000 dòng TIME_WAIT. Đó là trạng thái bình thường, chỉ đáng lo ở phía client vì cạn cổng.
        </li>
        <li>
          <b>Nhiều CLOSE_WAIT nghĩa là gì?</b> Bên kia đã đóng nhưng app của bạn chưa gọi <code>close()</code>: rò rỉ kết nối trong code.
        </li>
        <li>
          <b>Vì sao TIME_WAIT là 2MSL?</b> Đủ cho ACK cuối đi (≤ MSL) và FIN gửi lại quay về (≤ MSL), đồng thời để mọi gói cũ của 4-tuple hết
          hạn.
        </li>
        <li>
          <b>FIN và RST khác nhau thế nào?</b> FIN: "tôi gửi xong", đóng êm từng hướng, dữ liệu đã gửi vẫn tới. RST: huỷ ngay, dữ liệu trong
          buffer bị vứt, bên kia thấy <code>ECONNRESET</code>.
        </li>
      </ul>
      <p>
        Xem lại: <a href="#/lesson/tcp-handshake">Bắt tay, SEQ & ACK</a>, <a href="#/lesson/socket-api">Socket API</a>,{' '}
        <a href="#/lesson/http-versions">HTTP keep-alive</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'tcp-teardown',
  section: 'net',
  order: 143,
  stage: 4,
  level: 'Junior',
  title: 'TCP: đóng kết nối & TIME_WAIT',
  short: 'Đóng kết nối TCP',
  summary: 'FIN/ACK bốn bước, half-close, và vì sao bên đóng trước phải chờ TIME_WAIT.',
  code: [
    { name: 'close', lang: 'go', source: '', variants: CLOSE, caption: 'shutdown, read() = 0, close() ở hai phía' },
    { name: 'ss.txt', lang: 'shell', source: SS_TXT, caption: 'Quan sát TIME_WAIT và CLOSE_WAIT' },
  ],
  inputs: [
    {
      key: 'who',
      label: 'Ai đóng trước?',
      type: 'select',
      options: [
        { value: 'client', label: 'Client đóng trước (có half-close)' },
        { value: 'server', label: 'Server đóng trước' },
        { value: 'simul', label: 'Hai bên đóng cùng lúc' },
      ],
    },
    { key: 'lostAck', label: 'Làm mất ACK cuối', type: 'toggle', hint: 'Xem vì sao bên đóng trước phải còn nhớ kết nối' },
  ],
  defaults: { who: 'client', lostAck: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'danger', label: 'FIN · TIME_WAIT' },
    { tone: 'kernel', label: 'ACK' },
    { tone: 'app', label: 'Dữ liệu (half-close)' },
  ],
};

export default lesson;
