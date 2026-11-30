import type { ReactNode } from 'react';
import type { CodeFile, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Packet, Pill, Slots, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

/** Số chunk app muốn ghi mỗi nhịp, băng thông mạng, dung lượng các buffer (đơn vị: chunk 16 KB). */
const P = 4;
const LINK = 4;
const RCAP = 6;
const SCAP = 4;
const HWM = 2;
const KB = 16;

type AppState = 'writing' | 'paused' | 'crashed' | 'idle';

interface S {
  t: number;
  user: number[];
  send: number[];
  recv: number[];
  consumed: number;
  lastRead: number[];
  win: number;
  writes: boolean[];
  app: AppState;
  sent: number;
  ack: string | null;
  hl: string[];
  /** Ghi đè dòng RAM khi tua nhanh (OOM). */
  ram: string | null;
  stalled: boolean;
}

/* Server đọc DB rất nhanh, ghi cho client qua TCP. Bản SAI: giữa DB và socket là một buffer không giới hạn. */
const PRODUCER_BAD: CodeFile['variants'] = {
  go: {
    file: 'producer_sai.go',
    source: `// producer_sai.go (cách SAI): kênh "thật to" = buffer gần như không giới hạn
func handle(conn net.Conn, db *sql.DB) {
	out := make(chan []byte, 1<<20) // 1 triệu chunk × 16 KB = 16 GB!
	go func() {
		for b := range out {
			conn.Write(b) // chậm theo TCP window
		}
	}()
	rows, _ := db.Query("SELECT line FROM logs")
	for rows.Next() { «loop»
		out <- encode(rows) // không bao giờ phải chờ, RAM cứ tăng «write»
	}
	close(out)
}
`,
  },
  node: {
    file: 'producer-sai.ts',
    source: `// producer-sai.ts (cách SAI): bỏ qua giá trị trả về của write()
import net from "node:net";

net.createServer(async (socket) => {
  for await (const row of db.streamRows("SELECT * FROM logs")) { «loop»
    socket.write(encode(row)); // false? kệ, ghi tiếp! «write»
  }
  socket.end();
}).listen(9000);
`,
  },
  java: {
    file: 'LogStreamer.java',
    source: `// LogStreamer.java (cách SAI): hàng đợi không giới hạn giữa DB và socket
@Component
class LogStreamer {
  private final JdbcTemplate jdbc;
  LogStreamer(JdbcTemplate jdbc) { this.jdbc = jdbc; }

  void serve(Socket socket) throws Exception {
    var queue = new LinkedBlockingQueue<byte[]>(); // không giới hạn!
    // thread riêng: queue.take() rồi ghi vào socket (chậm theo TCP window)
    Thread.startVirtualThread(() -> pump(queue, socket));
    try (var rows = jdbc.queryForStream("SELECT line FROM logs", (rs, i) -> encode(rs))) {
      for (var it = rows.iterator(); it.hasNext(); ) { «loop»
        queue.offer(it.next()); // luôn true, RAM cứ tăng «write»
      }
    }
  }
}
`,
  },
  csharp: {
    file: 'Producer.cs',
    source: `// Producer.cs (cách SAI): Channel không giới hạn giữa DB và socket
using System.Threading.Channels;

async Task Serve(NetworkStream stream, NpgsqlDataSource db)
{
    var queue = Channel.CreateUnbounded<byte[]>(); // không giới hạn!
    var sender = Task.Run(async () =>
    {
        await foreach (var chunk in queue.Reader.ReadAllAsync())
            await stream.WriteAsync(chunk); // chậm theo TCP window
    });
    await using var rows = await db.CreateCommand("SELECT line FROM logs").ExecuteReaderAsync();
    while (await rows.ReadAsync()) «loop»
        queue.Writer.TryWrite(Encode(rows)); // luôn true, RAM cứ tăng «write»
    queue.Writer.Complete();
    await sender;
}
`,
  },
  rust: {
    file: 'producer_sai.rs',
    source: `// producer_sai.rs (cách SAI): kênh unbounded giữa DB và socket
async fn serve(mut sock: TcpStream, pool: PgPool) -> anyhow::Result<()> {
    let (tx, mut rx) = mpsc::unbounded_channel::<Vec<u8>>(); // không giới hạn!
    tokio::spawn(async move {
        while let Some(chunk) = rx.recv().await {
            if sock.write_all(&chunk).await.is_err() { break; } // chậm theo TCP window
        }
    });
    let mut rows = sqlx::query("SELECT line FROM logs").fetch(&pool);
    while let Some(row) = rows.try_next().await? { «loop»
        tx.send(encode(&row))?; // luôn Ok, RAM cứ tăng «write»
    }
    Ok(())
}
`,
  },
};

/* Bản ĐÚNG: buffer có ngưỡng; vượt ngưỡng thì producer dừng, chờ buffer xả rồi mới đọc DB tiếp. */
const PRODUCER_GOOD: CodeFile['variants'] = {
  go: {
    file: 'producer_dung.go',
    source: `// producer_dung.go (cách ĐÚNG): kênh nhỏ, đầy thì producer ngủ
func handle(conn net.Conn, db *sql.DB) {
	out := make(chan []byte, 2) // ngưỡng: 2 chunk
	go func() {
		for b := range out {
			conn.Write(b) // send buffer đầy → Write chặn, kênh không vơi
		}
	}()
	rows, _ := db.Query("SELECT line FROM logs")
	for rows.Next() { «loop»
		out <- encode(rows) // kênh đầy? goroutine này ngủ tới khi có chỗ «write,check,wait»
	}
	close(out)
}
// Gọn hơn: io.Copy(conn, reader) tự ghi theo nhịp của socket «pipeline»
`,
  },
  node: {
    file: 'producer-dung.ts',
    source: `// producer-dung.ts (cách ĐÚNG): dừng lại khi write() trả về false
import net from "node:net";
import { once } from "node:events";

net.createServer(async (socket) => {
  for await (const row of db.streamRows("SELECT * FROM logs")) { «loop»
    const ok = socket.write(encode(row)); «write»
    if (!ok) { «check»
      await once(socket, "drain"); // chờ buffer xả bớt «wait»
    }
  }
  socket.end();
}).listen(9000);
// Gọn hơn: await pipeline(dbStream, encoder, socket) «pipeline»
`,
  },
  java: {
    file: 'LogStreamer.java',
    source: `// LogStreamer.java (cách ĐÚNG): hàng đợi có giới hạn, đầy thì put() chờ
@Component
class LogStreamer {
  private final JdbcTemplate jdbc;
  LogStreamer(JdbcTemplate jdbc) { this.jdbc = jdbc; }

  void serve(Socket socket) throws Exception {
    var queue = new ArrayBlockingQueue<byte[]>(2); // ngưỡng: 2 chunk «check»
    Thread.startVirtualThread(() -> pump(queue, socket));
    try (var rows = jdbc.queryForStream("SELECT line FROM logs", (rs, i) -> encode(rs))) {
      for (var it = rows.iterator(); it.hasNext(); ) { «loop»
        queue.put(it.next()); // đầy → thread ngủ tới khi pump lấy bớt «write,wait»
      }
    }
  }
}
// Gọn hơn: WebFlux/Reactor, Flux tự xin request(n) theo tốc độ socket «pipeline»
`,
  },
  csharp: {
    file: 'Producer.cs',
    source: `// Producer.cs (cách ĐÚNG): Channel có giới hạn, đầy thì chờ có chỗ
using System.Threading.Channels;

async Task Serve(NetworkStream stream, NpgsqlDataSource db)
{
    var queue = Channel.CreateBounded<byte[]>(2); // ngưỡng: 2 chunk
    var sender = Task.Run(async () =>
    {
        await foreach (var chunk in queue.Reader.ReadAllAsync())
            await stream.WriteAsync(chunk);
    });
    await using var rows = await db.CreateCommand("SELECT line FROM logs").ExecuteReaderAsync();
    while (await rows.ReadAsync()) «loop»
    {
        var chunk = Encode(rows); «write»
        while (!queue.Writer.TryWrite(chunk)) // false = đầy «check»
            await queue.Writer.WaitToWriteAsync(); // chờ có chỗ «wait»
    }
    queue.Writer.Complete();
    await sender;
}
// Gọn hơn: await source.CopyToAsync(stream) tự chờ từng lần ghi «pipeline»
`,
  },
  rust: {
    file: 'producer_dung.rs',
    source: `// producer_dung.rs (cách ĐÚNG): kênh có giới hạn, đầy thì send().await chờ
async fn serve(mut sock: TcpStream, pool: PgPool) -> anyhow::Result<()> {
    let (tx, mut rx) = mpsc::channel::<Vec<u8>>(2); // ngưỡng: 2 chunk «check»
    tokio::spawn(async move {
        while let Some(chunk) = rx.recv().await {
            if sock.write_all(&chunk).await.is_err() { break; }
        }
    });
    let mut rows = sqlx::query("SELECT line FROM logs").fetch(&pool);
    while let Some(row) = rows.try_next().await? { «loop»
        tx.send(encode(&row)).await?; // đầy → await tới khi có chỗ «write,wait»
    }
    Ok(())
}
// Gọn hơn: tokio::io::copy(&mut reader, &mut sock) tự chờ socket «pipeline»
`,
  },
};

/* Client đọc chậm. */
const CONSUMER: CodeFile['variants'] = {
  go: {
    file: 'consumer.go',
    source: `// consumer.go: client xử lý chậm
func main() {
	conn, err := net.Dial("tcp", "server:9000")
	if err != nil {
		log.Fatal(err)
	}
	buf := make([]byte, 16384)
	for {
		n, err := conn.Read(buf) // lấy 1 chunk từ recv buffer «recv»
		if err != nil {
			break // io.EOF: server đã đóng
		}
		process(buf[:n]) // chậm: parse, ghi đĩa... «process»
		// recv buffer đầy → kernel báo window = 0 «full»
	}
}
`,
  },
  node: {
    file: 'consumer.ts',
    source: `// consumer.ts: client xử lý chậm
import net from "node:net";

const socket = net.connect(9000, "server");
socket.on("data", async (chunk) => { «recv»
  socket.pause(); // ngừng đọc trong lúc xử lý
  await process(chunk); // chậm: parse, ghi đĩa... «process»
  socket.resume();
  // không đọc → recv buffer đầy → kernel báo window = 0 «full»
});
`,
  },
  java: {
    file: 'Consumer.java',
    source: `// Consumer.java: client xử lý chậm
public class Consumer {
  public static void main(String[] args) throws IOException {
    try (var socket = new Socket("server", 9000)) {
      var in = socket.getInputStream();
      var buf = new byte[16384];
      int n;
      while ((n = in.read(buf)) != -1) { // lấy 1 chunk từ recv buffer «recv»
        process(buf, n); // chậm: parse, ghi đĩa... «process»
        // recv buffer đầy → kernel báo window = 0 «full»
      }
    }
  }
}
`,
  },
  csharp: {
    file: 'Consumer.cs',
    source: `// Consumer.cs: client xử lý chậm
using System.Net.Sockets;

using var client = new TcpClient("server", 9000);
var stream = client.GetStream();
var buf = new byte[16384];
int n;
while ((n = await stream.ReadAsync(buf)) > 0) // lấy 1 chunk từ recv buffer «recv»
{
    await Process(buf.AsMemory(0, n)); // chậm: parse, ghi đĩa... «process»
    // recv buffer đầy → kernel báo window = 0 «full»
}
`,
  },
  rust: {
    file: 'consumer.rs',
    source: `// consumer.rs: client xử lý chậm (tokio)
#[tokio::main]
async fn main() -> std::io::Result<()> {
    let mut sock = TcpStream::connect("server:9000").await?;
    let mut buf = vec![0u8; 16384];
    loop {
        let n = sock.read(&mut buf).await?; // lấy 1 chunk từ recv buffer «recv»
        if n == 0 { break; } // server đã đóng
        process(&buf[..n]).await; // chậm: parse, ghi đĩa... «process»
        // recv buffer đầy → kernel báo window = 0 «full»
    }
    Ok(())
}
`,
  },
};

const SPEED_LABEL: Record<string, string> = { slow: 'chậm', medium: 'vừa', fast: 'nhanh' };

function build(inputs: Record<string, unknown>) {
  const respect = String(inputs.mode ?? 'ignore') === 'respect';
  const speed = String(inputs.speed ?? 'slow');
  const C = speed === 'fast' ? 4 : speed === 'medium' ? 2 : 1;
  const FILE = respect ? 'producer-dung' : 'producer-sai';
  const writeLine = `${FILE}:@write`;

  const r = recorder<S>({
    t: 0,
    user: [],
    send: [],
    recv: [],
    consumed: 0,
    lastRead: [],
    win: RCAP,
    writes: [],
    app: 'idle',
    sent: 0,
    ack: null,
    hl: [],
    ram: null,
    stalled: false,
  });
  const s = r.state;

  r.step({
    title: 'Server gửi dữ liệu lớn cho một client chậm',
    note: (
      <>
        <p>
          Server đọc hàng triệu dòng log từ database và gửi cho client qua TCP. Đọc DB rất nhanh: app muốn ghi <b>{P} chunk</b>{' '}
          (mỗi chunk 16 KB) mỗi nhịp, và mạng cũng chở được {P} chunk/nhịp. Nhưng client xử lý <b>{SPEED_LABEL[speed]}</b>: chỉ {C}{' '}
          chunk/nhịp.
        </p>
        <p>
          Câu hỏi của bài: khi bên gửi nhanh hơn bên nhận, phần dữ liệu thừa đi đâu? Ai bảo bên gửi chậm lại? Đó là{' '}
          <b>backpressure</b> (áp lực ngược).
        </p>
      </>
    ),
    code: `${FILE}:@loop,@write`,
    log: log.app(`producer ${P}/nhịp · mạng ${LINK}/nhịp · consumer ${C}/nhịp`),
  });

  r.step(
    {
      title: 'Ba chỗ dữ liệu có thể nằm chờ',
      note: (
        <>
          <p>Trên đường từ app gửi tới app nhận, dữ liệu có thể dừng ở ba chỗ:</p>
          <ul>
            <li>
              <b>Recv buffer</b> (kernel bên nhận, ở đây {RCAP} chunk): byte đã tới nhưng app nhận chưa <code>recv()</code>.
            </li>
            <li>
              <b>Send buffer</b> (kernel bên gửi, {SCAP} chunk): byte app đã <code>write()</code> nhưng chưa được gửi đi hoặc chưa được
              ACK.
            </li>
            <li>
              <b>Buffer trong app</b> (RAM của tiến trình): chỗ giữ hộ khi kernel không nhận thêm. Ở Node là buffer của stream (ngưỡng{' '}
              <code>highWaterMark</code>); ở Go, Rust, C#, Java thường là channel/queue nằm giữa DB và socket. Ngưỡng ở đây là {HWM}{' '}
              chunk.
            </li>
          </ul>
          <p>
            Hai buffer đầu có giới hạn cứng do kernel đặt. Buffer thứ ba thì <b>không có giới hạn</b> nào cả, trừ khi code của bạn tự đặt và
            tự tôn trọng nó.
          </p>
        </>
      ),
      code: `${FILE}:@write`,
    },
    () => {
      s.hl = ['user', 'send', 'recv'];
    },
  );

  let nextId = 1;
  let needDrain = false;
  const first = { zero: -1, full: -1, false_: -1, drain: -1 };
  let stopAt = C >= P ? 9 : 14;

  for (let t = 1; t <= stopAt && t <= 14; t++) {
    s.t = t;
    s.hl = [];
    const paras: ReactNode[] = [];
    const logs: LogEntry[] = [];
    const titleParts: string[] = [];

    // 1. consumer đọc
    const k = Math.min(C, s.recv.length);
    s.lastRead = s.recv.splice(0, k);
    s.consumed += k;
    if (k > 0) {
      paras.push(
        <>
          Consumer gọi <code>recv()</code> và lấy {k} chunk ra khỏi recv buffer, chỗ trống tăng lên.
        </>,
      );
      s.hl.push('cons');
    }

    // 2. app ghi
    s.writes = [];
    let toUser = 0;
    const pausedBefore = s.app === 'paused';
    if (!pausedBefore) {
      s.app = 'writing';
      for (let i = 0; i < P; i++) {
        const id = nextId++;
        if (s.user.length === 0 && s.send.length < SCAP) s.send.push(id);
        else {
          s.user.push(id);
          toUser++;
        }
        const ok = s.user.length < HWM;
        s.writes.push(ok);
        if (!ok) {
          needDrain = true;
          if (respect) {
            s.app = 'paused';
            break;
          }
        }
      }
      const nOk = s.writes.filter(Boolean).length;
      const nFalse = s.writes.length - nOk;
      if (nFalse === 0) {
        paras.push(
          toUser === 0 ? (
            <>
              App gọi <code>write()</code> {s.writes.length} lần. Send buffer còn chỗ nên kernel nhận hết ngay, mọi lần đều trả về{' '}
              <code>true</code>.
            </>
          ) : (
            <>
              App gọi <code>write()</code> {s.writes.length} lần. Send buffer chỉ còn chỗ cho {s.writes.length - toUser} chunk; {toUser}{' '}
              chunk còn lại app phải giữ trong RAM. Vẫn dưới ngưỡng nên <code>write()</code> vẫn trả <code>true</code> (buffer còn chỗ).
            </>
          ),
        );
      } else {
        paras.push(
          <>
            App gọi <code>write()</code> {s.writes.length} lần. Send buffer của kernel đã đầy nên app phải giữ chunk trong RAM của tiến
            trình. Khi buffer đó chạm ngưỡng, <code>write()</code> báo <b>false</b> ({nFalse} lần): Node trả <code>false</code>, kênh/queue
            có giới hạn thì báo đầy.{' '}
            {respect ? (
              <>
                Code đúng thấy <code>false</code> liền <b>dừng</b> và chờ buffer xả (<code>'drain'</code>).
              </>
            ) : (
              <>
                Code sai <b>không nhìn</b> tín hiệu này (hoặc buffer của nó không có ngưỡng) và ghi tiếp.
              </>
            )}
          </>,
        );
        logs.push(log.warn(`write() → ${s.writes.map((w) => (w ? 'true' : 'false')).join(', ')}`));
      }
      s.hl.push('prod');
      if (toUser) s.hl.push('user');
    } else {
      paras.push(
        <>
          App đang chờ buffer xả (Node: <code>await once(socket, "drain")</code>; Go, Rust, C#, Java: lệnh gửi vào kênh đầy đang chờ): không gọi <code>write()</code>, không đọc thêm từ DB. Tiến trình rảnh tay,
          RAM không tăng.
        </>,
      );
    }

    // 3. kernel gửi theo window
    const free = RCAP - s.recv.length;
    const n = Math.min(LINK, s.send.length, free);
    s.stalled = s.send.length > 0 && free === 0;
    s.recv.push(...s.send.splice(0, n));
    s.sent += n;
    if (n > 0) {
      paras.push(
        n < Math.min(LINK, s.send.length + n) ? (
          <>
            Kernel bên gửi muốn đẩy nhiều hơn, nhưng window bên nhận chỉ còn <b>{free}</b> chunk, nên chỉ gửi đúng {n} chunk. Phần còn lại
            nằm chờ trong send buffer.
          </>
        ) : (
          <>Kernel gửi {n} chunk qua mạng (window bên nhận cho phép {free}).</>
        ),
      );
      s.hl.push('net', 'send', 'recv');
      logs.push(log.net(`tx ${n} chunk (${n * KB} KB), rwnd=${free}`));
    } else if (s.stalled) {
      paras.push(<>Window bên nhận đang bằng 0: kernel bên gửi không được gửi byte nào, chỉ thỉnh thoảng gửi gói thăm dò (zero-window probe).</>);
    }

    // 4. Node xả buffer RAM vào send buffer
    let flushed = 0;
    while (s.user.length && s.send.length < SCAP) {
      s.send.push(s.user.shift()!);
      flushed++;
    }
    let drained = false;
    if (needDrain && s.user.length === 0) {
      needDrain = false;
      drained = true;
    }
    if (flushed) {
      paras.push(
        <>
          Send buffer vừa có chỗ, app (runtime Node hoặc goroutine/thread ghi socket) chuyển {flushed} chunk từ RAM của nó xuống kernel.
          {drained && (
            <>
              {' '}
              Buffer trong RAM đã cạn: Node phát sự kiện <b>'drain'</b>, kênh/queue có chỗ trống
              {respect ? ': app được đánh thức và sẽ ghi tiếp.' : '.'}
            </>
          )}
        </>,
      );
      if (drained) logs.push(log.ok("emit 'drain'"));
    }
    if (drained && respect) s.app = 'writing';

    s.win = RCAP - s.recv.length;
    s.ack = `ACK win=${s.win}`;
    if (s.win === 0) {
      paras.push(
        <>
          Recv buffer đầy. Kernel bên nhận gửi ACK kèm <b>window = 0</b>: "đừng gửi thêm".
        </>,
      );
      logs.push(log.warn('rwnd = 0 (zero window)'));
    } else logs.push(log.net(`ACK win=${s.win} (${s.win * KB} KB)`));

    // tiêu đề
    if (s.writes.some((w) => !w)) titleParts.push(respect ? 'write() = false → dừng' : 'write() = false, vẫn ghi tiếp');
    else if (toUser) titleParts.push('send buffer đầy, app giữ hộ trong RAM');
    if (drained) titleParts.push("'drain'");
    if (s.win === 0 && !titleParts.length) titleParts.push(first.zero < 0 ? 'recv buffer đầy, window = 0' : 'window lại về 0');
    if (pausedBefore && !drained) titleParts.push("app chờ 'drain'");
    if (!titleParts.length) titleParts.push(n > 0 ? `chảy êm, gửi ${n} chunk` : 'không có gì để gửi');

    const isFirstZero = s.win === 0 && first.zero < 0;
    const isFirstFull = toUser > 0 && first.full < 0;
    const isFirstFalse = s.writes.some((w) => !w) && first.false_ < 0;
    const isFirstDrain = drained && first.drain < 0;

    r.step({
      title: `Nhịp ${t}: ${titleParts.join(' · ')}`,
      note: (
        <>
          {paras.map((p, i) => (
            <p key={i}>{p}</p>
          ))}
          {!respect && s.user.length > HWM && (
            <p className="muted">
              Buffer trong RAM của app: {s.user.length} chunk = {s.user.length * KB} KB và tăng thêm khoảng {P - C} chunk mỗi nhịp.
            </p>
          )}
        </>
      ),
      code: pausedBefore && !drained ? `${FILE}:@wait` : writeLine,
      log: logs,
    });

    /* Các bước giải thích chèn vào khi một hiện tượng xảy ra lần đầu */
    if (isFirstZero) {
      first.zero = t;
      r.step(
        {
          title: 'Window = 0: bên nhận đang nói "khoan đã"',
          note: (
            <>
              <p>
                Mỗi ACK của TCP mang một con số <b>window</b> (rwnd): số byte bên nhận còn chỗ chứa. Đây là <b>flow control</b> của TCP, và
                nó là backpressure ở tầng kernel: bên gửi <b>không được</b> có nhiều byte chưa ACK hơn con số này.
              </p>
              <p>
                Consumer đọc được bao nhiêu thì recv buffer trống ra bấy nhiêu, kernel bên nhận báo "window update" và bên gửi đẩy đúng chừng
                đó. Kết quả: dữ liệu qua mạng chậm lại đúng bằng tốc độ <b>consumer</b>, dù mạng còn rộng.
              </p>
            </>
          ),
          code: 'consumer:@process,@full',
          log: log.os('receiver: recv buffer full → advertise win=0'),
        },
        () => {
          s.hl = ['recv', 'ack'];
        },
      );
    }
    if (isFirstFull) {
      first.full = t;
      r.step(
        {
          title: 'Send buffer đầy: write() sẽ bị chặn',
          note: (
            <>
              <p>
                Bên gửi không được gửi, nên byte app <code>write()</code> cứ dồn lại trong <b>send buffer</b>. Khi send buffer đầy, kernel
                không nhận thêm. Lúc này mỗi ngôn ngữ phản ứng khác nhau:
              </p>
              <ul>
                <li>
                  <b>Socket blocking</b> (C, Java cổ điển, Python mặc định): <code>write()</code>/<code>send()</code> <b>ngủ</b> cho tới khi
                  send buffer có chỗ. Tiến trình chuyển sang Blocked, giống <code>read()</code> chờ dữ liệu trong bài{' '}
                  <a href="#/lesson/syscall">System call</a>. Backpressure tự động lan ngược lên app.
                </li>
                <li>
                  <b>Socket non-blocking</b> (Node, mọi event loop): kernel trả <code>EAGAIN</code>. Node không thể ngủ (sẽ chặn cả event
                  loop), nên nó <b>giữ chunk trong RAM</b> của tiến trình và báo cho bạn qua giá trị trả về của <code>write()</code>.
                </li>
                <li>
                  <b>Hàng đợi tự đặt</b> (Go channel, Rust <code>mpsc</code>, C# <code>Channel</code>, Java <code>BlockingQueue</code>): luồng
                  ghi socket bị chặn nên hàng đợi đầy dần. Có giới hạn thì lệnh gửi vào hàng đợi phải chờ; không giới hạn thì RAM tăng mãi.
                </li>
              </ul>
            </>
          ),
          code: writeLine,
          log: log.os('send buffer full → write(fd) = EAGAIN'),
        },
        () => {
          s.hl = ['send', 'user'];
        },
      );
    }
    if (isFirstFalse) {
      first.false_ = t;
      r.step(
        respect
          ? {
              title: "write() trả về false: dừng và chờ 'drain'",
              note: (
                <>
                  <p>
                    <code>false</code> <i>không</i> phải lỗi: chunk vẫn được nhận và sẽ được gửi. Nó là lời nhắn "buffer đã quá{' '}
                    ngưỡng, làm ơn chờ". Code đúng dừng lại chờ (Node: <code>await once(socket, "drain")</code>; Go: <code>out &lt;- b</code> ngủ;
                    Rust: <code>send().await</code>; C#: <code>WaitToWriteAsync()</code>; Java: <code>put()</code> chặn): vòng lặp đọc DB đứng
                    yên, nên cũng <b>ngừng đọc DB</b>. Backpressure đã lan từ client chậm, qua TCP window, qua
                    send buffer, lên tới tận nguồn dữ liệu.
                  </p>
                </>
              ),
              code: `${FILE}:@write,@check,@wait`,
              log: log.app("buffer đầy → dừng, chờ 'drain' / chờ kênh có chỗ"),
            }
          : {
              title: 'write() trả về false… và bị bỏ qua',
              note: (
                <>
                  <p>
                    <code>false</code> nghĩa là "buffer đã quá ngưỡng, làm ơn chờ". Nhưng code này ghi như một lệnh "bắn rồi quên": Node bỏ qua
                    giá trị trả về của <code>socket.write()</code>; bản Go/Rust/C#/Java dùng hàng đợi không giới hạn nên chẳng bao giờ phải chờ.
                    Buffer không bao giờ từ chối chunk: nó luôn nhận và xếp vào RAM.
                  </p>
                  <p>
                    Vì vậy mọi chunk app ghi nhanh hơn consumer đọc sẽ <b>tích lại trong heap</b> của tiến trình, không có giới hạn trên.
                  </p>
                </>
              ),
              code: `${FILE}:@write`,
              log: log.warn('write() = false bị bỏ qua'),
            },
        () => {
          s.hl = ['prod', 'user'];
        },
      );
      if (!respect) stopAt = t + 3;
    }
    if (isFirstDrain) {
      first.drain = t;
      if (respect) {
        stopAt = t + 2;
        r.step(
          {
            title: "'drain': buffer đã xả, ghi tiếp",
            note: (
              <p>
                Khi buffer trong RAM cạn, Node phát <code>'drain'</code> và <code>once(socket, "drain")</code> resolve; ở bản Go/Rust/C#/Java,
                kênh có chỗ nên lệnh gửi đang chờ được đánh thức. Vòng lặp đọc dòng tiếp theo từ DB. App giờ chạy theo nhịp <b>ghi một ít, chờ, ghi tiếp</b>, và buffer trong RAM không bao giờ vượt
                quá ngưỡng ({HWM} chunk).
              </p>
            ),
            code: `${FILE}:@wait,@loop`,
            log: log.ok('drain → tiếp tục vòng lặp'),
          },
          () => {
            s.hl = ['prod', 'user'];
          },
        );
      }
    }
  }

  /* ---------- Kết thúc theo từng kịch bản ---------- */
  const ssStep = () =>
    r.step(
      {
        title: 'Nhìn tận mắt bằng ss',
        note: (
          <>
            <p>Trên Linux, lệnh sau cho thấy byte đang nằm chờ trong buffer của kernel:</p>
            <pre>
              <code>{`$ ss -tn sport = :9000      # máy gửi
State  Recv-Q  Send-Q   Local:Port   Peer:Port
ESTAB  0       ${String(s.send.length * KB * 1024).padEnd(7)}  10.0.0.5:9000  10.0.0.9:51544

$ ss -tn dport = :9000      # máy nhận
ESTAB  ${String(s.recv.length * KB * 1024).padEnd(6)}  0        10.0.0.9:51544 10.0.0.5:9000`}</code>
            </pre>
            <p>
              Send-Q cao và đứng yên ở bên gửi, Recv-Q cao ở bên nhận: dấu hiệu kinh điển của consumer chậm. Buffer trong RAM của app thì{' '}
              <b>không</b> hiện ở đây; phải xem độ dài hàng đợi (Node: <code>socket.writableLength</code>) hoặc bộ nhớ tiến trình.
            </p>
          </>
        ),
        log: log.os(`Send-Q=${s.send.length * KB} KB, Recv-Q=${s.recv.length * KB} KB`),
      },
      () => {
        s.hl = ['send', 'recv'];
      },
    );

  if (C >= P) {
    r.step(
      {
        title: 'Không có backpressure: consumer theo kịp',
        note: (
          <p>
            Consumer đọc {C} chunk/nhịp, bằng tốc độ app ghi. Recv buffer không bao giờ đầy, window luôn lớn hơn 0, send buffer xả hết mỗi
            nhịp và <code>write()</code> luôn trả <code>true</code>. Hai cách viết code (sai và đúng) cho kết quả giống hệt nhau.
          </p>
        ),
        code: `${FILE}:@write`,
        log: log.ok('rwnd > 0 suốt, write() luôn true'),
      },
      () => {
        s.hl = ['recv'];
      },
    );
    r.step(
      {
        title: 'Đừng giả định consumer luôn nhanh',
        note: (
          <>
            <p>
              Ngoài đời, consumer có thể chậm bất cứ lúc nào: điện thoại vào vùng sóng yếu, client bị GC dừng 2 giây, ổ đĩa bên nhận chậm,
              hoặc một client cố tình đọc thật chậm để làm cạn RAM server (tấn công kiểu "slow read").
            </p>
            <p>
              Code bỏ qua <code>write()</code> trả về <code>false</code> chạy tốt khi test trên localhost, rồi sập trên production. Chọn tốc
              độ consumer <b>chậm</b> trong Inputs để xem.
            </p>
          </>
        ),
        code: `${FILE}:@write`,
      },
    );
    ssStep();
  } else if (!respect) {
    const perTick = (P - C) * KB;
    r.step(
      {
        title: `RAM tăng ${perTick} KB mỗi nhịp, không có điểm dừng`,
        note: (
          <>
            <p>
              Mỗi nhịp app tạo {P} chunk nhưng chỉ {C} chunk rời đi. Chênh lệch {P - C} chunk = {perTick} KB nằm lại trong heap. Nếu một
              nhịp là 1 ms, đó là khoảng <b>{Math.round((perTick * 1000) / 1024)} MB/giây</b> cho <i>một</i> client chậm.
            </p>
            <p>
              TCP và kernel đã làm đúng việc của chúng: window về 0, send buffer có giới hạn. Chỉ có tầng app là không nghe. Backpressure bị
              "gãy" đúng ở chỗ code bỏ qua giá trị trả về.
            </p>
          </>
        ),
        code: `${FILE}:@loop,@write`,
        log: log.warn(`buffer RAM: ${s.user.length * KB} KB và đang tăng`),
      },
      () => {
        s.hl = ['user'];
      },
    );
    ssStep();
    r.step(
      {
        title: 'Vài phút sau: tiến trình chết vì hết bộ nhớ',
        note: (
          <>
            <p>
              Buffer phình tới cỡ GB, GC chạy liên tục mà không giải phóng được gì vì mọi chunk vẫn đang được tham chiếu. Cuối cùng runtime dừng
              tiến trình:
            </p>
            <pre>
              <code>{`FATAL ERROR: ... JavaScript heap out of memory   (Node)
fatal error: runtime: out of memory             (Go)
java.lang.OutOfMemoryError: Java heap space     (Java)
Out of memory: Killed process 4242              (Linux OOM killer)`}</code>
            </pre>
            <p>
              Tất cả client khác đang kết nối tới server này cũng mất kết nối, chỉ vì <b>một</b> client đọc chậm. Thêm RAM không chữa được:
              chỉ làm chậm thời điểm sập.
            </p>
          </>
        ),
        code: `${FILE}:@write`,
        log: log.warn('OOM: hết heap, tiến trình bị dừng'),
      },
      () => {
        s.app = 'crashed';
        s.ram = '≈ 4 GB / 4 GB';
        s.ack = null;
        s.hl = ['user', 'prod'];
      },
    );
    r.step(
      {
        title: 'Không phải chỉ Node: buffer không giới hạn ở đâu cũng nguy hiểm',
        note: (
          <ul>
            <li>Một hàng đợi trong bộ nhớ giữa hai worker (Go channel "thật to", Rust unbounded_channel, LinkedBlockingQueue của Java, mảng JS).</li>
            <li>
              Một proxy đọc nhanh từ upstream rồi ghi chậm cho client: nginx có <code>proxy_buffering</code> và giới hạn kích thước để tránh
              đúng chuyện này.
            </li>
            <li>
              Message queue không giới hạn độ dài: producer đẩy mãi, consumer không theo kịp, broker hết đĩa (bài{' '}
              <a href="#/lesson/message-queue">Message queue</a>).
            </li>
          </ul>
        ),
        code: `${FILE}:@loop,@write`,
      },
      () => {
        s.hl = [];
      },
    );
  } else {
    r.step(
      {
        title: `Ổn định: producer chạy đúng tốc độ consumer (${C} chunk/nhịp)`,
        note: (
          <>
            <p>
              Nhìn lại vài nhịp vừa rồi: app ghi tới khi <code>false</code>, chờ <code>'drain'</code>, ghi tiếp. Trung bình nó chỉ ghi {C}{' '}
              chunk/nhịp, đúng bằng tốc độ consumer. Bộ nhớ ổn định: tối đa {RCAP} chunk ở recv buffer, {SCAP} ở send buffer, khoảng {HWM}{' '}
              chunk trong RAM của app.
            </p>
            <p>
              Server không làm chậm client nào khác: mỗi kết nối có backpressure riêng, client chậm chỉ tự làm chậm chính nó.
            </p>
          </>
        ),
        code: `${FILE}:@loop,@write,@check,@wait`,
        log: log.ok(`ổn định: ${C} chunk/nhịp, RAM ≈ ${HWM * KB} KB`),
      },
      () => {
        s.hl = ['prod', 'cons'];
      },
    );
    r.step(
      {
        title: 'Thư viện lo việc này giúp bạn',
        note: (
          <>
            <p>
              Tự viết vòng "ghi, kiểm tra, chờ" dễ quên. Thư viện stream của Node có sẵn:{' '}
              <code>await pipeline(dbStream, encoder, socket)</code> tự dừng stream nguồn khi đích báo <code>false</code>, tự tiếp tục khi{' '}
              <code>'drain'</code>, và dọn dẹp khi có lỗi. <code>readable.pipe()</code> cũng làm vậy nhưng xử lý lỗi kém hơn.
            </p>
            <p className="muted">
              Ngôn ngữ khác: Go có <code>io.Copy</code> và channel có dung lượng, Rust có <code>tokio::io::copy</code> và{' '}
              <code>mpsc::channel(n)</code>, C# có <code>CopyToAsync</code> và <code>Channel.CreateBounded</code>, Java có Reactive Streams
              (<code>request(n)</code>). gRPC và HTTP/2 có flow control theo từng stream.
            </p>
          </>
        ),
        code: `${FILE}:@pipeline`,
      },
      () => {
        s.hl = [];
      },
    );
    ssStep();
  }

  r.step(
    {
      title: 'Cùng nguyên lý, ở tầng kiến trúc',
      note: (
        <>
          <p>
            Giữa các service, "consumer chậm" là worker đọc queue, DB đang quá tải, API bên thứ ba bị rate limit. Câu hỏi y hệt: phần chênh
            lệch nằm ở đâu, và ai bảo producer chậm lại?
          </p>
          <ul>
            <li>
              <b>Pull thay vì push</b>: Kafka consumer tự <code>poll()</code> khi rảnh, nên không bao giờ bị nhồi. RabbitMQ push thì cần{' '}
              <code>prefetch</code> (basic.qos): tối đa N message chưa ack trên mỗi consumer, y như TCP window.
            </li>
            <li>
              <b>Hàng đợi có giới hạn</b>: queue đầy thì chặn producer, từ chối (<code>x-overflow: reject-publish</code>) hoặc bỏ tin cũ.
              Không giới hạn = chuyển OOM từ app sang broker.
            </li>
            <li>
              <b>Load shedding</b> ở API: hết chỗ thì trả ngay <code>429</code>/<code>503</code> + <code>Retry-After</code>, rẻ hơn nhiều
              so với nhận rồi timeout sau 30 s.
            </li>
          </ul>
        </>
      ),
      log: log.app('bounded queue + prefetch + 429 = backpressure giữa các service'),
    },
    () => {
      s.hl = [];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Backpressure là chuỗi tín hiệu "chậm lại" truyền ngược từ consumer về producer: <b>recv buffer đầy → window = 0 → send buffer
            đầy → write() bị chặn / trả false → app phải dừng</b>. Mỗi tầng chỉ có tác dụng nếu tầng trên chịu nghe.
          </p>
          <p>
            {respect
              ? 'Ở đây app chịu nghe nên RAM ổn định. Đổi Inputs sang "Bỏ qua" để xem điều ngược lại, hoặc đổi tốc độ consumer.'
              : C >= P
                ? 'Consumer đủ nhanh nên chưa ai phải chậm lại. Chọn tốc độ "chậm" để thấy backpressure xuất hiện.'
                : 'Ở đây app bỏ qua tín hiệu nên RAM tăng tới khi sập. Bật "Tôn trọng backpressure" trong Inputs để so sánh.'}
          </p>
        </>
      ),
      log: log.ok(respect || C >= P ? 'RAM ổn định' : 'bài học: luôn kiểm tra write() và chờ drain'),
    },
    () => {
      s.hl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const APP_PILL: Record<AppState, { text: string; tone: Tone }> = {
  writing: { text: 'ĐANG GHI', tone: 'ok' },
  paused: { text: "CHỜ 'drain'", tone: 'kernel' },
  crashed: { text: 'CRASH (OOM)', tone: 'danger' },
  idle: { text: 'SẴN SÀNG', tone: 'muted' },
};

function chunkItems(ids: number[], max: number, tone: Tone) {
  if (ids.length <= max) return ids.map((id) => ({ id: `c${id}`, text: `#${id}`, tone }));
  return [
    ...ids.slice(0, max - 1).map((id) => ({ id: `c${id}`, text: `#${id}`, tone })),
    { id: 'more', text: `+${ids.length - max + 1}`, tone: 'danger' as Tone },
  ];
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const speed = String(inputs.speed ?? 'slow');
  const C = speed === 'fast' ? 4 : speed === 'medium' ? 2 : 1;
  const h = (k: string) => s.hl.includes(k);
  const ap = APP_PILL[s.app];
  const userTone: Tone = s.user.length > HWM ? 'danger' : 'app';
  const inFlight = s.t > 0 && s.app !== 'crashed';

  return (
    <Stage label="Backpressure: producer nhanh, consumer chậm">
      {/* ---- Máy gửi ---- */}
      <Box x={20} y={40} w={400} h={440} title="Máy gửi (server)" sub="app server" tone="hw" />
      <Box x={34} y={86} w={372} h={180} title="producer (app)" sub={`user space · muốn ghi ${P} chunk/nhịp`} tone="app" active={h('prod') || h('user')} />
      <Pill x={300} y={94} text={ap.text} tone={ap.tone} solid />
      <Label x={48} y={150} size={14}>
        write() trả về:
      </Label>
      {s.writes.length === 0 ? (
        <Label x={152} y={150} size={13} tone="muted">
          {s.app === 'paused' ? '(không ghi)' : '-'}
        </Label>
      ) : (
        s.writes.map((w, i) => <Pill key={i} x={150 + i * 56} y={136} text={w ? 'true' : 'false'} tone={w ? 'ok' : 'danger'} />)
      )}
      <Slots
        x={48}
        y={186}
        label="buffer của stream (RAM tiến trình)"
        items={chunkItems(s.user, 9, userTone).map((it) => (s.ram && it.id === 'more' ? { ...it, text: '262k' } : it))}
        capacity={9}
        slotW={34}
        slotH={26}
        tone="app"
      />
      <line x1={122} x2={122} y1={180} y2={218} style={{ stroke: 'var(--c-danger)', strokeWidth: 2, strokeDasharray: '4 3' }} />
      <Label x={126} y={232} size={12} tone="danger">
        ← ngưỡng, highWaterMark ({HWM} chunk)
      </Label>
      <Label x={48} y={254} size={13} tone={s.ram || s.user.length > HWM ? 'danger' : 'muted'}>
        RAM cho buffer: {s.ram ?? `${s.user.length * KB} KB`}
      </Label>

      <Box x={34} y={280} w={372} h={186} title="Kernel: socket gửi" sub={`send buffer · tối đa ${SCAP} chunk`} tone="kernel" active={h('send')} />
      <Slots x={48} y={334} items={chunkItems(s.send, SCAP, 'app')} capacity={SCAP} slotW={60} slotH={28} tone="kernel" />
      <Label x={48} y={392} size={14}>
        rwnd bên nhận báo: <tspan className="mono">{s.win}</tspan> chunk
      </Label>
      {s.t > 0 && (
        <Pill
          x={48}
          y={410}
          text={s.app === 'crashed' ? 'kết nối bị đóng' : s.win === 0 ? 'ZERO WINDOW: ngừng gửi' : s.send.length >= SCAP ? 'send buffer ĐẦY' : 'gửi được'}
          tone={s.app === 'crashed' ? 'muted' : s.win === 0 || s.send.length >= SCAP ? 'danger' : 'ok'}
          solid
        />
      )}

      {/* ---- Mạng ---- */}
      <Label x={480} y={300} anchor="middle" size={14} tone="muted">
        mạng
      </Label>
      <Wire from={[406, 360]} to={[554, 360]} tone="net" arrow="end" active={h('net')} />
      <Wire from={[554, 430]} to={[406, 430]} tone="kernel" arrow="end" active={h('ack') || h('net')} />
      {inFlight && s.ack && <Packet key={`a${s.t}`} x={480} y={410} layers={[{ text: s.ack, tone: s.win === 0 ? 'danger' : 'kernel' }]} />}
      {inFlight && h('net') && <Packet key={`d${s.t}`} x={480} y={340} layers={[{ text: 'DATA', tone: 'app' }]} />}

      {/* ---- Máy nhận ---- */}
      <Box x={540} y={40} w={400} h={440} title="Máy nhận (client)" sub="client app" tone="hw" />
      <Box x={554} y={86} w={372} h={180} title="consumer (app)" sub={`xử lý ${speed === 'fast' ? 'nhanh' : 'chậm'}: ${C} chunk/nhịp`} tone="app" active={h('cons')} />
      <Label x={568} y={150} size={14}>
        recv() vừa lấy:{' '}
        <tspan className="mono">{s.lastRead.length ? s.lastRead.map((x) => `#${x}`).join(' ') : '-'}</tspan>
      </Label>
      <Label x={568} y={180} size={14}>
        đã xử lý: <tspan className="mono">{s.consumed}</tspan> chunk ({s.consumed * KB} KB)
      </Label>
      <Label x={568} y={210} size={13} tone="muted">
        tốc độ consumer quyết định tốc độ cả đường ống
      </Label>

      <Box x={554} y={280} w={372} h={186} title="Kernel: socket nhận" sub={`recv buffer · tối đa ${RCAP} chunk`} tone="kernel" active={h('recv')} />
      <Slots x={568} y={334} items={chunkItems(s.recv, RCAP, 'app')} capacity={RCAP} slotW={50} slotH={28} tone="kernel" />
      <Label x={568} y={392} size={14}>
        window = chỗ trống = <tspan className="mono">{s.win}</tspan> chunk ({s.win * KB} KB)
      </Label>
      {s.t > 0 && (
        <Pill x={568} y={410} text={s.win === 0 ? 'ĐẦY: báo window = 0' : 'còn chỗ'} tone={s.win === 0 ? 'danger' : 'ok'} solid />
      )}

      {/* ---- Thanh trạng thái ---- */}
      <Label x={480} y={510} anchor="middle" size={14} tone="muted">
        nhịp {s.t} · app muốn {P}/nhịp · mạng {LINK}/nhịp · consumer {C}/nhịp · đã tới client: {s.sent} chunk
      </Label>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần backpressure?</h2>
      <p>
        Trong mọi hệ thống có một bên sinh dữ liệu (producer) và một bên tiêu thụ (consumer). Nếu producer nhanh hơn, phần chênh lệch phải
        nằm <i>ở đâu đó</i>. Chỉ có ba lựa chọn: <b>đệm</b> (buffer), <b>bỏ</b> (drop) hoặc <b>bảo producer chậm lại</b>. Đệm mãi thì hết bộ
        nhớ; bỏ thì mất dữ liệu (chấp nhận được với video, không được với file). Backpressure là lựa chọn thứ ba.
      </p>

      <h2>Chuỗi tín hiệu từ consumer về producer</h2>
      <table>
        <thead>
          <tr>
            <th>Tầng</th>
            <th>Khi đầy thì</th>
            <th>Tín hiệu gửi ngược</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Recv buffer (kernel bên nhận)</td>
            <td>Không nhận thêm byte</td>
            <td>ACK với window = 0 (TCP flow control)</td>
          </tr>
          <tr>
            <td>Send buffer (kernel bên gửi)</td>
            <td>Không nhận thêm từ app</td>
            <td>
              <code>write()</code> ngủ (blocking) hoặc trả <code>EAGAIN</code> (non-blocking)
            </td>
          </tr>
          <tr>
            <td>Stream của Node</td>
            <td>Vượt highWaterMark</td>
            <td>
              <code>write()</code> trả <code>false</code>, sau đó phát <code>'drain'</code>
            </td>
          </tr>
          <tr>
            <td>Code của bạn</td>
            <td>Phải dừng nguồn dữ liệu</td>
            <td>
              Ngừng đọc DB/file/request: <code>await once(s, 'drain')</code> hoặc <code>pipeline()</code>
            </td>
          </tr>
        </tbody>
      </table>
      <p>
        Chỉ cần một tầng không nghe tín hiệu, chuỗi bị gãy và dữ liệu dồn lại ngay tại tầng đó. Trong Node, chỗ gãy phổ biến nhất là bỏ qua giá
        trị trả về của <code>write()</code>.
      </p>

      <h2>Flow control khác congestion control</h2>
      <p>
        <b>Flow control</b> (rwnd, bài này) bảo vệ <i>bên nhận</i>: đừng gửi nhiều hơn chỗ trống của nó. <b>Congestion control</b> (cwnd) bảo
        vệ <i>mạng</i>: đừng gửi nhiều hơn mạng chịu được. Bên gửi dùng giá trị nhỏ hơn trong hai cửa sổ. Xem bài{' '}
        <a href="#/lesson/congestion-control">Congestion control</a> và <a href="#/lesson/socket-buffer">Socket buffer</a>.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>"write() trả false là lỗi, chunk bị mất."</b> Không. Chunk vẫn được giữ; false chỉ là lời đề nghị dừng.
        </li>
        <li>
          <b>Tự viết vòng lặp ghi mà không chờ 'drain'.</b> Chạy tốt trên localhost (consumer nhanh), sập trên production.
        </li>
        <li>
          <b>Tăng buffer cho "chắc".</b> Buffer lớn hơn chỉ trì hoãn vấn đề và tăng độ trễ (bufferbloat). Nó không làm consumer nhanh hơn.
        </li>
        <li>
          <b>Đọc toàn bộ file vào RAM rồi gửi.</b> <code>fs.readFile</code> + <code>res.end(buf)</code> với file 2 GB. Hãy stream:{' '}
          <code>pipeline(fs.createReadStream(p), res)</code>.
        </li>
        <li>
          <b>Hàng đợi không giới hạn giữa các worker.</b> Đặt giới hạn và chặn producer (hoặc trả 429/503) khi đầy.
        </li>
        <li>
          <b>
            <code>await once(socket, "drain")</code> treo mãi.
          </b>{' '}
          Nếu client ngắt kết nối khi đang chờ, <code>'drain'</code> không bao giờ tới (<code>once</code> chỉ reject khi có{' '}
          <code>'error'</code>). Kiểm tra <code>socket.destroyed</code>, nghe thêm <code>'close'</code>, hoặc dùng <code>pipeline()</code>{' '}
          vốn tự huỷ cả chuỗi.
        </li>
        <li>
          <b>
            <code>Promise.all</code> trên 100.000 việc.
          </b>{' '}
          Cũng là buffer không giới hạn, chỉ là buffer của promise. Giới hạn số việc chạy đồng thời (p-limit, worker pool, semaphore).
        </li>
      </ul>

      <h2>highWaterMark trong Node</h2>
      <ul>
        <li>
          Mặc định cho stream byte là 16 KB (từ Node 22 là 64 KB); object mode là 16 object. Đổi bằng{' '}
          <code>{'new Writable({ highWaterMark })'}</code> hoặc option tương ứng khi tạo stream.
        </li>
        <li>
          Đây là <b>ngưỡng báo hiệu</b>, không phải giới hạn cứng: <code>write()</code> vượt ngưỡng vẫn nhận chunk, chỉ trả{' '}
          <code>false</code>. Giới hạn thật là do code của bạn chịu dừng.
        </li>
        <li>
          Phía đọc cũng có backpressure: <code>readable</code> chỉ đọc thêm từ nguồn khi buffer đọc dưới highWaterMark, và{' '}
          <code>for await</code> tự dừng khi thân vòng lặp đang <code>await</code>.
        </li>
      </ul>
      <pre>
        <code>{`// HTTP: stream file lớn hoặc kết quả DB về client chậm, an toàn bộ nhớ
const { pipeline } = require("stream/promises");
app.get("/export", async (req, res) => {
  res.setHeader("Content-Type", "text/csv");
  try {
    await pipeline(db.queryStream(sql), toCsv(), res); // tự pause/resume, tự huỷ khi client bỏ đi
  } catch (err) {
    req.log.warn({ err }, "export bị ngắt");           // client đóng tab: ERR_STREAM_PREMATURE_CLOSE
  }
});`}</code>
      </pre>

      <h2>Backpressure giữa các service</h2>
      <table>
        <thead>
          <tr>
            <th>Chỗ</th>
            <th>Cơ chế</th>
            <th>Khi quá tải</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Kafka</td>
            <td>
              Consumer pull; <code>max.poll.records</code>, <code>pause()</code> partition
            </td>
            <td>Lag tăng (đo consumer lag để biết), broker vẫn ổn vì log ghi đĩa</td>
          </tr>
          <tr>
            <td>RabbitMQ</td>
            <td>
              <code>prefetch</code>, <code>x-max-length</code>, flow control khi broker thiếu RAM
            </td>
            <td>Chặn publisher (connection blocked) hoặc từ chối/bỏ message</td>
          </tr>
          <tr>
            <td>HTTP API</td>
            <td>Giới hạn concurrency, hàng đợi ngắn, rate limit</td>
            <td>
              <code>429</code>/<code>503</code> + <code>Retry-After</code> (load shedding)
            </td>
          </tr>
          <tr>
            <td>gRPC / HTTP/2</td>
            <td>Flow control theo stream (WINDOW_UPDATE)</td>
            <td>Bên gửi bị chặn ở stream đó</td>
          </tr>
          <tr>
            <td>Connection pool DB</td>
            <td>Số kết nối tối đa + thời gian chờ lấy kết nối</td>
            <td>Request chờ rồi timeout: đặt timeout ngắn để fail nhanh</td>
          </tr>
        </tbody>
      </table>
      <p>
        <b>Định luật Little</b>: số việc đang nằm trong hệ thống = tốc độ đến × thời gian xử lý. Nếu tốc độ đến lớn hơn tốc độ xử lý lâu
        dài, không buffer nào đủ lớn; chỉ có chặn, bỏ, hoặc thêm consumer.
      </p>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Producer nhanh hơn consumer thì có những lựa chọn nào?</b> Buffer có giới hạn, drop (mới hoặc cũ), chặn producer
          (backpressure), hoặc scale consumer. Chọn theo dữ liệu có được phép mất không.
        </li>
        <li>
          <b>Vì sao Kafka chịu được consumer chậm tốt hơn hàng đợi push?</b> Consumer tự kéo theo tốc độ của mình, message nằm trên đĩa
          của broker chứ không dồn trong RAM consumer; cái giá là lag.
        </li>
        <li>
          <b>Flow control và congestion control khác nhau?</b> rwnd bảo vệ bên nhận, cwnd bảo vệ mạng; bên gửi dùng min của hai.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Send-Q / Recv-Q của từng kết nối (byte đang chờ trong kernel)
ss -tnm

# Thấy gói window = 0 và zero-window probe
tcpdump -n -i any 'tcp port 9000' | grep 'win 0'

# Trong Node: byte đang chờ trong stream (RAM)
setInterval(() => console.log(socket.writableLength), 1000);`}</code>
      </pre>
      <p>
        Muốn thử: viết client đọc chậm (<code>time.sleep</code> giữa các lần <code>recv</code>), chạy server ghi không chờ{' '}
        <code>'drain'</code>, rồi xem bộ nhớ tiến trình tăng trong <code>top</code>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'backpressure',
  section: 'net',
  order: 182,
  stage: 8,
  level: 'Senior',
  title: 'Backpressure: khi bên gửi nhanh hơn bên nhận',
  short: 'Backpressure',
  summary:
    'Buffer đầy dần khi consumer chậm. Xem TCP window, write() bị chặn và cách ứng dụng phải giảm tốc thay vì ăn hết RAM.',
  code: [
    { name: 'producer-sai', lang: 'go', source: '', variants: PRODUCER_BAD, caption: 'Server bỏ qua backpressure: buffer không giới hạn' },
    { name: 'producer-dung', lang: 'go', source: '', variants: PRODUCER_GOOD, caption: 'Server dừng khi buffer quá ngưỡng, chờ xả rồi ghi tiếp' },
    { name: 'consumer', lang: 'go', source: '', variants: CONSUMER, caption: 'Client đọc chậm' },
  ],
  inputs: [
    {
      key: 'mode',
      label: 'Code phía server',
      type: 'select',
      options: [
        { value: 'ignore', label: 'Bỏ qua backpressure (ghi liên tục)' },
        { value: 'respect', label: "Tôn trọng backpressure (chờ 'drain')" },
      ],
    },
    {
      key: 'speed',
      label: 'Tốc độ consumer',
      type: 'select',
      options: [
        { value: 'slow', label: 'Chậm: 1 chunk/nhịp' },
        { value: 'medium', label: 'Vừa: 2 chunk/nhịp' },
        { value: 'fast', label: 'Nhanh: 4 chunk/nhịp (bằng producer)' },
      ],
    },
  ],
  defaults: { mode: 'ignore', speed: 'slow' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Dữ liệu / user space' },
    { tone: 'kernel', label: 'Buffer của kernel / ACK' },
    { tone: 'net', label: 'Mạng' },
    { tone: 'danger', label: 'Đầy / window = 0 / RAM tăng' },
    { tone: 'ok', label: 'Còn chỗ / write() = true' },
  ],
};

export default lesson;
