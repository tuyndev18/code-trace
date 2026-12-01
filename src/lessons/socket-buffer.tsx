import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Mover, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Mode = 'none' | 'length' | 'newline';

interface B {
  id: string;
  ch: string;
  m: number;
  /** byte đóng khung (độ dài hoặc \n) */
  f: boolean;
}

interface S {
  writes: { text: string; m: number }[];
  send: (B & { sent: boolean })[];
  seg: null | { n: number; bytes: B[] };
  recv: B[];
  app: B[];
  appLabel: string;
  reads: string[];
  handled: { text: string; ok: boolean }[];
  notes: { send: string; net: string; recv: string; app: string };
  active: string[];
}

const MSGS = ['BUY 10', 'SELL 5', 'CANCEL 7'];
const MSG_TONE: Tone[] = ['app', 'dns', 'hw'];
const MODE_NAME: Record<Mode, string> = { none: 'không đóng khung', length: 'length-prefix', newline: 'delimiter "\\n"' };

function encode(mode: Mode, m: number): B[] {
  const text = MSGS[m];
  const body: B[] = [...text].map((ch, i) => ({ id: `m${m}-${i}`, ch, m, f: false }));
  if (mode === 'length') return [{ id: `m${m}-h`, ch: String(text.length), m, f: true }, ...body];
  if (mode === 'newline') return [...body, { id: `m${m}-n`, ch: '\n', m, f: true }];
  return body;
}

const show = (bs: B[]) =>
  bs
    .map((b) => (b.f ? (b.ch === '\n' ? '\\n' : `[${b.ch}]`) : b.ch))
    .join('');
const plain = (bs: B[]) => bs.filter((b) => !b.f).map((b) => b.ch).join('');

/** Ứng dụng tách message từ bộ đệm theo chiến lược. Trả về [các message, phần còn lại]. */
function parse(mode: Mode, acc: B[]): [B[][], B[]] {
  const out: B[][] = [];
  let rest = acc;
  if (mode === 'length') {
    while (rest.length >= 1 && rest.length >= 1 + Number(rest[0].ch)) {
      const n = Number(rest[0].ch);
      out.push(rest.slice(0, 1 + n));
      rest = rest.slice(1 + n);
    }
  } else if (mode === 'newline') {
    let i: number;
    while ((i = rest.findIndex((b) => b.ch === '\n')) !== -1) {
      out.push(rest.slice(0, i + 1));
      rest = rest.slice(i + 1);
    }
  } else {
    out.push(rest);
    rest = [];
  }
  return [out, rest];
}

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'client.go',
    source: `// client.go: gửi 3 lệnh qua cùng một kết nối TCP
func main() {
	conn, _ := net.Dial("tcp", "10.0.0.5:9000") «connect»
	send := func(cmd string) {
		body := []byte(cmd)
		switch MODE {
		case "none":
			conn.Write(body) «none»
		case "length":
			conn.Write(append([]byte{byte(len(body))}, body...)) «length»
		case "newline":
			conn.Write([]byte(cmd + "\\n")) «newline»
		}
	}
	send("BUY 10") «send1»
	send("SELL 5") «send2»
	time.Sleep(100 * time.Millisecond) // gửi sau 100 ms
	send("CANCEL 7") «send3»
}
`,
  },
  node: {
    file: 'client.ts',
    source: `// client.ts: gửi 3 lệnh qua cùng một kết nối TCP
import net from "node:net";

const sock = net.connect(9000, "10.0.0.5"); «connect»
function send(cmd: string) {
  const body = Buffer.from(cmd);
  if (MODE === "none") sock.write(body); «none»
  if (MODE === "length") sock.write(Buffer.concat([Buffer.of(body.length), body])); «length»
  if (MODE === "newline") sock.write(cmd + "\\n"); «newline»
}
send("BUY 10"); «send1»
send("SELL 5"); «send2»
setTimeout(() => send("CANCEL 7"), 100); // gửi sau 100 ms «send3»
`,
  },
  java: {
    file: 'Client.java',
    source: `// Client.java: gửi 3 lệnh qua cùng một kết nối TCP
public class Client {
    static OutputStream out; // không bọc Buffered: mỗi write() là một system call

    static void send(String cmd) throws IOException {
        byte[] body = cmd.getBytes(UTF_8);
        switch (MODE) {
            case "none" -> out.write(body); «none»
            case "length" -> out.write(ByteBuffer.allocate(1 + body.length).put((byte) body.length).put(body).array()); «length»
            case "newline" -> out.write((cmd + "\\n").getBytes(UTF_8)); «newline»
        }
    }

    public static void main(String[] args) throws Exception {
        var sock = new Socket("10.0.0.5", 9000); «connect»
        out = sock.getOutputStream();
        send("BUY 10"); «send1»
        send("SELL 5"); «send2»
        Thread.sleep(100); // gửi sau 100 ms
        send("CANCEL 7"); «send3»
    }
}
`,
  },
  csharp: {
    file: 'Client.cs',
    source: `// Client.cs: gửi 3 lệnh qua cùng một kết nối TCP
using System.Net.Sockets;
using System.Text;

using var client = new TcpClient("10.0.0.5", 9000); «connect»
var stream = client.GetStream();

void Send(string cmd)
{
    var body = Encoding.UTF8.GetBytes(cmd);
    if (MODE == "none") stream.Write(body); «none»
    if (MODE == "length") stream.Write([(byte)body.Length, .. body]); «length»
    if (MODE == "newline") stream.Write(Encoding.UTF8.GetBytes(cmd + "\\n")); «newline»
}
Send("BUY 10"); «send1»
Send("SELL 5"); «send2»
await Task.Delay(100); // gửi sau 100 ms
Send("CANCEL 7"); «send3»
`,
  },
  rust: {
    file: 'client.rs',
    source: `// client.rs: gửi 3 lệnh qua cùng một kết nối TCP
use std::{io::Write, net::TcpStream, thread, time::Duration};

fn send(sock: &mut TcpStream, cmd: &str) -> std::io::Result<()> {
    match MODE {
        "none" => sock.write_all(cmd.as_bytes()), «none»
        "length" => sock.write_all(&[&[cmd.len() as u8], cmd.as_bytes()].concat()), «length»
        _ => sock.write_all(format!("{cmd}\\n").as_bytes()), // "newline" «newline»
    }
}

fn main() -> std::io::Result<()> {
    let mut sock = TcpStream::connect("10.0.0.5:9000")?; «connect»
    send(&mut sock, "BUY 10")?; «send1»
    send(&mut sock, "SELL 5")?; «send2»
    thread::sleep(Duration::from_millis(100)); // gửi sau 100 ms
    send(&mut sock, "CANCEL 7")?; «send3»
    Ok(())
}
`,
  },
};

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'server.go',
    source: `// server.go: nhận lệnh từ client qua TCP (mỗi kết nối một goroutine)
func serve(conn net.Conn) {
	var acc []byte // bộ đệm do app tự quản
	buf := make([]byte, 65536)
	for {
		n, err := conn.Read(buf) // mỗi lần read() trả về «data»
		if err != nil {
			return
		}
		// (a) KHÔNG đóng khung: coi mỗi chunk là 1 lệnh → SAI
		if MODE == "none" {
			handle(string(buf[:n])) «none»
			continue
		}
		acc = append(acc, buf[:n]...) «acc»
		// (b) length-prefix: 1 byte độ dài + nội dung
		for MODE == "length" && len(acc) >= 1 && len(acc) >= 1+int(acc[0]) { «length»
			k := 1 + int(acc[0]) «length»
			handle(string(acc[1:k])) «length»
			acc = acc[k:] «length»
		}
		// (c) delimiter: mỗi lệnh kết thúc bằng "\\n"
		for MODE == "newline" && bytes.IndexByte(acc, '\\n') >= 0 { «newline»
			i := bytes.IndexByte(acc, '\\n') «newline»
			handle(string(acc[:i])) «newline»
			acc = acc[i+1:] «newline»
		}
	}
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: nhận lệnh từ client qua TCP
import net from "node:net";

net.createServer((sock) => {
  let acc = Buffer.alloc(0);                // bộ đệm do app tự quản
  sock.on("data", (chunk: Buffer) => {      // mỗi lần read() trả về «data»
    // (a) KHÔNG đóng khung: coi mỗi chunk là 1 lệnh → SAI
    if (MODE === "none") return handle(chunk.toString()); «none»
    acc = Buffer.concat([acc, chunk]); «acc»
    // (b) length-prefix: 1 byte độ dài + nội dung
    while (MODE === "length" && acc.length >= 1 && acc.length >= 1 + acc[0]) { «length»
      handle(acc.subarray(1, 1 + acc[0]).toString()); «length»
      acc = acc.subarray(1 + acc[0]); «length»
    }
    // (c) delimiter: mỗi lệnh kết thúc bằng "\\n"
    let i: number;
    while (MODE === "newline" && (i = acc.indexOf(10)) !== -1) { // 10 = mã của '\\n' «newline»
      handle(acc.subarray(0, i).toString()); «newline»
      acc = acc.subarray(i + 1); «newline»
    }
  });
}).listen(9000);
`,
  },
  java: {
    file: 'Server.java',
    source: `// Server.java: nhận lệnh từ client qua TCP (mỗi kết nối một thread)
void serve(Socket sock) throws IOException {
    var in = sock.getInputStream();
    var acc = new ByteArrayOutputStream(); // bộ đệm do app tự quản
    byte[] buf = new byte[65536];
    int n;
    while ((n = in.read(buf)) != -1) { // mỗi lần read() trả về «data»
        // (a) KHÔNG đóng khung: coi mỗi chunk là 1 lệnh → SAI
        if (MODE.equals("none")) { handle(new String(buf, 0, n, UTF_8)); continue; } «none»
        acc.write(buf, 0, n); «acc»
        byte[] a = acc.toByteArray();
        int pos = 0;
        // (b) length-prefix: 1 byte độ dài + nội dung
        while (MODE.equals("length") && a.length - pos >= 1 && a.length - pos >= 1 + a[pos]) { «length»
            handle(new String(a, pos + 1, a[pos], UTF_8)); «length»
            pos += 1 + a[pos]; «length»
        }
        // (c) delimiter: mỗi lệnh kết thúc bằng "\\n"
        for (int i = pos; MODE.equals("newline") && i < a.length; i++) «newline»
            if (a[i] == '\\n') { handle(new String(a, pos, i - pos, UTF_8)); pos = i + 1; } «newline»
        acc.reset();
        acc.write(a, pos, a.length - pos); // giữ lại phần chưa đủ một lệnh «length,newline»
    }
}
`,
  },
  csharp: {
    file: 'Server.cs',
    source: `// Server.cs: nhận lệnh từ client qua TCP
async Task ServeAsync(NetworkStream stream)
{
    var acc = new List<byte>(); // bộ đệm do app tự quản
    var buf = new byte[65536];
    int n;
    while ((n = await stream.ReadAsync(buf)) > 0) // mỗi lần read() trả về «data»
    {
        // (a) KHÔNG đóng khung: coi mỗi chunk là 1 lệnh → SAI
        if (MODE == "none") { Handle(Encoding.UTF8.GetString(buf, 0, n)); continue; } «none»
        acc.AddRange(buf[..n]); «acc»
        // (b) length-prefix: 1 byte độ dài + nội dung
        while (MODE == "length" && acc.Count >= 1 && acc.Count >= 1 + acc[0]) «length»
        {
            Handle(Encoding.UTF8.GetString(acc.GetRange(1, acc[0]).ToArray())); «length»
            acc.RemoveRange(0, 1 + acc[0]); «length»
        }
        // (c) delimiter: mỗi lệnh kết thúc bằng "\\n"
        int i;
        while (MODE == "newline" && (i = acc.IndexOf((byte)'\\n')) != -1) «newline»
        {
            Handle(Encoding.UTF8.GetString(acc.GetRange(0, i).ToArray())); «newline»
            acc.RemoveRange(0, i + 1); «newline»
        }
    }
}
`,
  },
  rust: {
    file: 'server.rs',
    source: `// server.rs: nhận lệnh từ client qua TCP (tokio + bytes)
async fn serve(mut sock: TcpStream) -> io::Result<()> {
    let mut acc = BytesMut::new(); // bộ đệm do app tự quản
    let mut buf = [0u8; 65536];
    loop {
        let n = sock.read(&mut buf).await?; // mỗi lần read() trả về «data»
        if n == 0 { return Ok(()); }
        // (a) KHÔNG đóng khung: coi mỗi chunk là 1 lệnh → SAI
        if MODE == "none" { handle(&buf[..n]); continue; } «none»
        acc.extend_from_slice(&buf[..n]); «acc»
        // (b) length-prefix: 1 byte độ dài + nội dung
        while MODE == "length" && acc.len() >= 1 && acc.len() >= 1 + acc[0] as usize { «length»
            let msg = acc.split_to(1 + acc[0] as usize); «length»
            handle(&msg[1..]); «length»
        }
        // (c) delimiter: mỗi lệnh kết thúc bằng "\\n"
        if MODE == "newline" { «newline»
            while let Some(i) = acc.iter().position(|&b| b == b'\\n') { «newline»
                let line = acc.split_to(i + 1); «newline»
                handle(&line[..i]); «newline»
            }
        }
    }
}
`,
  },
};

function build(inputs: Record<string, unknown>) {
  const raw = String(inputs.framing ?? 'none');
  const mode: Mode = raw === 'length' || raw === 'newline' ? raw : 'none';
  const wl = mode;
  const parseLines = mode === 'none' ? 'server:@none' : mode === 'length' ? 'server:@acc,@length' : 'server:@acc,@newline';
  const enc = [0, 1, 2].map((m) => encode(mode, m));

  const r = recorder<S>({
    writes: [],
    send: [],
    seg: null,
    recv: [],
    app: [],
    appLabel: '',
    reads: [],
    handled: [],
    notes: { send: '', net: '', recv: '', app: '' },
    active: ['client'],
  });
  const s = r.state;
  let segN = 0;
  let readN = 0;

  const fmtWrite = (m: number) =>
    mode === 'none' ? `write("${MSGS[m]}")` : mode === 'length' ? `write([${MSGS[m].length}]${MSGS[m]})` : `write("${MSGS[m]}\\n")`;

  const doWrite = (m: number, title: string, note: ReactNode, line: 1 | 2 | 3) => {
    r.step(
      {
        title,
        note,
        code: `client:@send${line},@${wl}`,
        log: log.os(`${fmtWrite(m)} = ${enc[m].length}  (chép vào send buffer)`),
      },
      () => {
        s.writes.push({ text: `${fmtWrite(m)} = ${enc[m].length}`, m });
        s.send.push(...enc[m].map((b) => ({ ...b, sent: false })));
        s.notes.send = `${s.send.length} B trong buffer`;
        s.active = ['client', 'send'];
      },
    );
  };

  const sendSeg = (count: number, title: string, note: ReactNode) => {
    r.step({ title, note, log: log.net(`TCP segment #${segN + 1}: ${count} B`) }, () => {
      segN += 1;
      const unsent = s.send.filter((b) => !b.sent).slice(0, count);
      for (const b of unsent) b.sent = true;
      s.seg = { n: segN, bytes: unsent.map((b) => ({ id: b.id, ch: b.ch, m: b.m, f: b.f })) };
      s.notes.send = `${s.send.length} B (giữ lại tới khi có ACK)`;
      s.notes.net = `segment #${segN} · ${count} B`;
      s.active = ['send', 'net'];
    });
  };

  const arrive = (title: string, note: ReactNode) => {
    r.step({ title, note, log: [log.net(`server nhận ${s.seg?.bytes.length ?? 0} B → recv buffer`), log.net('ACK → client')] }, () => {
      const got = s.seg?.bytes ?? [];
      s.recv.push(...got);
      const ids = new Set(got.map((b) => b.id));
      s.send = s.send.filter((b) => !ids.has(b.id));
      s.seg = null;
      s.notes.send = s.send.length ? `${s.send.length} B chưa gửi` : 'trống (đã được ACK)';
      s.notes.net = '';
      s.notes.recv = `${s.recv.length} B chờ app đọc`;
      s.active = ['net', 'recv'];
    });
  };

  const doRead = (title: string, note: ReactNode) => {
    readN += 1;
    const n = r.state.recv.length;
    r.step(
      { title, note, code: 'server:@data', log: log.os(`read(fd, buf, 65536) = ${n}`) },
      () => {
        const chunk = s.recv;
        s.recv = [];
        s.reads.push(`#${readN} → ${chunk.length} B`);
        if (mode === 'none') {
          s.app = chunk;
          s.appLabel = `chunk #${readN}: ${chunk.length} B`;
        } else {
          s.app = [...s.app, ...chunk];
          s.appLabel = `acc: ${s.app.length} B`;
        }
        s.notes.recv = 'trống';
        s.notes.app = '';
        s.active = ['recv', 'app'];
      },
    );
  };

  /** Bước app tách message; trả về số message lấy được. */
  const doParse = (titleFor: (msgs: B[][], rest: B[]) => string, noteFor: (msgs: B[][], rest: B[]) => ReactNode) => {
    const [msgs, rest] = parse(mode, r.state.app);
    const okList = msgs.map((bs) => MSGS.includes(plain(bs)));
    r.step(
      {
        title: titleFor(msgs, rest),
        note: noteFor(msgs, rest),
        code: parseLines,
        log: msgs.length
          ? msgs.map((bs, i) => (okList[i] ? log.ok(`handle("${plain(bs)}") ✓`) : log.warn(`handle("${plain(bs)}") ✗ lệnh sai`)))
          : log.os(`chưa đủ 1 message, giữ ${rest.length} B trong acc`),
      },
      () => {
        msgs.forEach((bs, i) => s.handled.push({ text: `"${plain(bs)}" ${okList[i] ? '✓' : '✗'}`, ok: okList[i] }));
        s.app = rest;
        s.appLabel = mode === 'none' ? '' : `acc: ${rest.length} B`;
        s.notes.app = rest.length ? (mode === 'length' ? `cần ${Number(rest[0].ch) + 1} B, mới có ${rest.length}` : 'chưa thấy \\n, chờ thêm') : '';
        s.active = ['app'];
      },
    );
  };

  /* ---------- Mở đầu ---------- */
  r.step({
    title: `Một kết nối TCP, 3 lệnh, chiến lược: ${MODE_NAME[mode]}`,
    note: (
      <>
        <p>
          Client đã kết nối tới server (bài <a href="#/lesson/socket-api">Socket API</a>) và sẽ gửi 3 lệnh:{' '}
          <code>BUY 10</code>, <code>SELL 5</code>, <code>CANCEL 7</code>. Mỗi đầu kết nối có hai vùng nhớ do <b>kernel</b> giữ: <b>send
          buffer</b> (byte chờ gửi hoặc chờ ACK) và <b>recv buffer</b> (byte đã tới, chờ app đọc).
        </p>
        <p>
          {mode === 'none' && (
            <>
              Ở chế độ <b>không đóng khung</b>, client chỉ gửi nội dung lệnh và server coi mỗi lần <code>read()</code> là một lệnh. Hãy
              xem điều gì xảy ra.
            </>
          )}
          {mode === 'length' && (
            <>
              Ở chế độ <b>length-prefix</b>, trước mỗi lệnh client gửi 1 byte cho biết độ dài nội dung (ô xanh lá). Server đọc byte này
              để biết phải chờ bao nhiêu byte.
            </>
          )}
          {mode === 'newline' && (
            <>
              Ở chế độ <b>delimiter</b>, mỗi lệnh kết thúc bằng ký tự <code>\n</code> (ô xanh lá ↵). Server cắt dòng ở mỗi{' '}
              <code>\n</code>, giống các giao thức dạng dòng như SMTP, header HTTP/1.1 hay NDJSON.
            </>
          )}
        </p>
        <p className="muted">Màu của các ô byte chỉ giúp bạn nhận ra byte thuộc lệnh nào. Kernel và server chỉ thấy một dãy byte trơn.</p>
      </>
    ),
    code: 'client:@connect',
    log: log.net('kết nối 10.0.0.21:50122 ⇄ 10.0.0.5:9000 ESTABLISHED'),
  });

  /* ---------- 2 lệnh đầu ---------- */
  doWrite(
    0,
    'write() lệnh 1: chép vào send buffer rồi trả về ngay',
    <>
      <p>
        Lệnh ghi socket của app (<code>conn.Write</code>, <code>sock.write</code>, <code>stream.Write</code>…) → system call <code>write(fd, …)</code>. Kernel <b>chép</b> {enc[0].length} byte từ bộ nhớ của tiến trình
        vào <b>send buffer</b> và trả về <code>{enc[0].length}</code> ngay lập tức.
      </p>
      <p>
        Trả về thành công <b>không</b> có nghĩa server đã nhận, thậm chí chưa chắc gói đã rời máy. Nó chỉ có nghĩa "kernel đã nhận giữ
        hộ". Chỉ khi send buffer <b>đầy</b> (bên kia đọc chậm) thì <code>write()</code> mới chặn, hoặc trả <code>EAGAIN</code> nếu socket
        non-blocking.
      </p>
    </>,
    1,
  );
  doWrite(
    1,
    'write() lệnh 2: nối đuôi, ranh giới biến mất',
    <>
      <p>
        Lệnh 2 được chép vào <b>ngay sau</b> lệnh 1. Send buffer không lưu "lệnh 1 kết thúc ở đây"; nó chỉ là một dãy byte liên tục. TCP
        là giao thức <b>dòng byte</b> (byte stream): nó hứa giao đủ byte, đúng thứ tự, nhưng <b>không</b> hứa giữ ranh giới giữa các lần{' '}
        <code>write()</code>.
      </p>
      {mode === 'none' && <p>Ở chế độ không đóng khung, giờ không còn cách nào biết "BUY 10" dừng ở đâu.</p>}
      {mode !== 'none' && <p>Ranh giới vẫn còn, nhưng nằm trong chính dữ liệu (ô xanh lá) chứ không phải do TCP giữ.</p>}
    </>,
    2,
  );

  sendSeg(
    enc[0].length + enc[1].length,
    'Kernel gộp cả hai vào một segment',
    <>
      <p>
        Kernel tự quyết định khi nào gửi và gửi bao nhiêu. Hai lần <code>write()</code> sát nhau thường bị gộp vào <b>một segment</b>:
        thuật toán Nagle giữ các mẩu nhỏ lại khi còn dữ liệu chưa được ACK, hoặc đơn giản là lúc kernel gửi thì cả hai đã nằm trong buffer
        (một số runtime như Node.js còn gom các <code>write()</code> gọi trước khi kết nối xong thành một <code>writev()</code>).
      </p>
      <p>
        Các byte vẫn nằm trong send buffer (mờ đi): kernel phải giữ bản sao để <b>gửi lại</b> nếu segment bị mất, cho tới khi nhận được
        ACK.
      </p>
    </>,
  );
  arrive(
    'Segment tới server: vào recv buffer, ACK quay về',
    <>
      <p>
        Kernel server chép payload vào <b>recv buffer</b> của socket và gửi ACK. Kernel client nhận ACK nên xoá các byte đó khỏi send
        buffer. App server chưa chạy dòng nào: dữ liệu nằm chờ trong kernel.
      </p>
      <p className="muted">
        Nếu app không đọc, recv buffer đầy dần; kernel báo cửa sổ nhận (window) = 0 và bên gửi phải dừng. Đây là flow control (bài{' '}
        <a href="#/lesson/backpressure">Backpressure</a>).
      </p>
    </>,
  );
  doRead(
    `read() trả về ${enc[0].length + enc[1].length} byte trong một lần`,
    <>
      <p>
        Mỗi lần app nhận một chunk (một vòng <code>Read</code> ở Go/Java/C#/Rust, một sự kiện <code>"data"</code> ở Node) là một lần <code>read()</code>. Nó trả về <b>mọi byte đang có</b> trong recv buffer
        (tối đa bằng kích thước buffer của bạn): {enc[0].length + enc[1].length} byte, tức cả hai lệnh dính liền.
      </p>
      <p>
        Client gọi <code>write()</code> 2 lần, server <code>read()</code> 1 lần. Số lần write và số lần read <b>không liên quan gì</b> tới
        nhau.
      </p>
    </>,
  );
  doParse(
    (msgs) => (mode === 'none' ? `Bug: handle("${plain(msgs[0])}")` : `Tách được ${msgs.length} lệnh từ một chunk`),
    (msgs) =>
      mode === 'none' ? (
        <>
          <p>
            Code coi mỗi chunk là một lệnh, nên gọi <code>handle("{plain(msgs[0])}")</code>. Lệnh này không hợp lệ: số lượng là{' '}
            <code>"10SELL 5"</code>. Kết quả là lệnh SELL <b>biến mất</b> và lệnh BUY bị hỏng.
          </p>
          <p>
            Bug kiểu này rất khó bắt: khi test trên máy local, hai lệnh thường gửi cách nhau đủ lâu nên mỗi lần read một lệnh, mọi thứ
            "chạy đúng". Lên production có tải, chúng bắt đầu dính nhau.
          </p>
        </>
      ) : mode === 'length' ? (
        <p>
          Code gom chunk vào <code>acc</code>, đọc byte đầu (<code>6</code>) rồi kiểm tra đã có đủ 1 + 6 byte chưa. Đủ, nên cắt ra{' '}
          <code>BUY 10</code>. Lặp lại với phần còn lại: byte độ dài <code>6</code>, đủ, cắt ra <code>SELL 5</code>. <code>acc</code> rỗng.
        </p>
      ) : (
        <p>
          Code gom chunk vào <code>acc</code>, tìm <code>\n</code> đầu tiên và cắt ra <code>BUY 10</code>, rồi tìm tiếp và cắt ra{' '}
          <code>SELL 5</code>. Không còn <code>\n</code> nào, <code>acc</code> rỗng.
        </p>
      ),
  );

  /* ---------- Lệnh 3 bị cắt đôi ---------- */
  doWrite(
    2,
    '100 ms sau: write() lệnh 3',
    <p>
      Lệnh 3 dài {enc[2].length} byte được chép vào send buffer. Lần này kernel sẽ không gửi nó trong một segment.
    </p>,
    3,
  );
  sendSeg(
    4,
    'Kernel chỉ gửi 4 byte đầu',
    <>
      <p>
        Vì sao lại cắt? Có nhiều lý do thật: cửa sổ nhận bên kia đang hẹp, cửa sổ tắc nghẽn (congestion window) chỉ cho gửi chừng đó, hoặc
        message dài hơn <b>MSS</b> (~1460 byte trên Ethernet). Ở đây ta giả sử chỉ được gửi 4 byte cho dễ nhìn.
      </p>
      <p>
        Với dữ liệu thật như JSON vài KB hay file upload, việc một message bị chia ra nhiều segment là <b>chắc chắn</b> xảy ra.
      </p>
    </>,
  );
  arrive(
    'Nửa đầu tới server',
    <p>4 byte vào recv buffer. Phần còn lại vẫn nằm trong send buffer phía client, chờ được gửi.</p>,
  );
  doRead(
    'read() trả về 4 byte: chỉ là một mẩu lệnh',
    <p>
      Recv buffer có 4 byte nên <code>read()</code> trả về 4 ngay; nó <b>không chờ</b> đủ "một lệnh", vì kernel không biết lệnh là gì.
      App nhận được <code>{show(enc[2].slice(0, 4))}</code>.
    </p>,
  );
  doParse(
    (msgs, rest) => (mode === 'none' ? `Bug: handle("${plain(msgs[0])}")` : `Chưa đủ một lệnh: giữ ${rest.length} byte, chờ tiếp`),
    (msgs, rest) =>
      mode === 'none' ? (
        <p>
          Code lại coi chunk là một lệnh: <code>handle("{plain(msgs[0])}")</code>, lệnh vô nghĩa. Server có thể trả lỗi, đóng kết nối,
          hoặc tệ hơn: hiểu sai.
        </p>
      ) : mode === 'length' ? (
        <p>
          Byte đầu của <code>acc</code> là <code>8</code>: cần 1 + 8 = 9 byte, mới có {rest.length}. Vòng <code>while</code> không chạy;
          code <b>giữ nguyên</b> {rest.length} byte trong <code>acc</code> và chờ lần <code>read()</code> sau. Đây là phần quan trọng nhất
          của framing: chịu được message bị cắt.
        </p>
      ) : (
        <p>
          Không có <code>\n</code> nào trong <code>acc</code>, nên chưa có dòng hoàn chỉnh. Code giữ {rest.length} byte và chờ tiếp.
        </p>
      ),
  );

  sendSeg(
    enc[2].length - 4,
    'Kernel gửi phần còn lại',
    <p>
      Cửa sổ đã mở lại, kernel gửi {enc[2].length - 4} byte còn lại trong segment thứ ba.
    </p>,
  );
  arrive('Nửa sau tới server', <p>Recv buffer có {enc[2].length - 4} byte mới. Send buffer phía client giờ trống hoàn toàn.</p>);
  doRead(
    `read() trả về ${enc[2].length - 4} byte`,
    <p>
      {mode === 'none' ? (
        <>
          Chunk mới là <code>{show(enc[2].slice(4))}</code>, đứng một mình.
        </>
      ) : (
        <>
          Chunk mới được nối vào sau phần đang giữ: <code>acc</code> giờ có {enc[2].length} byte.
        </>
      )}
    </p>,
  );
  doParse(
    (msgs) => (mode === 'none' ? `Bug: handle("${plain(msgs[0])}")` : 'Đủ rồi: tách ra "CANCEL 7"'),
    () =>
      mode === 'none' ? (
        <p>
          Thêm một lệnh rác. Tổng kết chế độ không đóng khung: client gửi 3 lệnh, server nhận <b>3 lệnh sai</b>, không lệnh nào đúng.
        </p>
      ) : mode === 'length' ? (
        <p>
          <code>acc</code> có 9 byte, đủ 1 + 8. Cắt ra <code>CANCEL 7</code>, <code>acc</code> rỗng. Ba lệnh đến nguyên vẹn dù TCP đã gộp
          và cắt chúng tuỳ ý.
        </p>
      ) : (
        <p>
          Đã thấy <code>\n</code>: cắt ra <code>CANCEL 7</code>, <code>acc</code> rỗng. Ba lệnh đến nguyên vẹn dù TCP đã gộp và cắt chúng
          tuỳ ý.
        </p>
      ),
  );

  const correct = r.state.handled.filter((h) => h.ok).length;
  r.step(
    {
      title: '3 lần write() ≠ 3 lần read()',
      note: (
        <>
          <p>
            Client: 3 lần <code>write()</code> với {enc.map((e) => e.length).join(', ')} byte. Server: 3 lần <code>read()</code> nhưng với{' '}
            {enc[0].length + enc[1].length}, 4 và {enc[2].length - 4} byte. Cách TCP chia byte phụ thuộc thời điểm, tải mạng, kích thước
            cửa sổ… nên mỗi lần chạy có thể khác.
          </p>
          <p>
            Kết quả với chiến lược <b>{MODE_NAME[mode]}</b>: <b>{correct}/3</b> lệnh đúng.
          </p>
        </>
      ),
      code: 'server:@data',
      log: correct === 3 ? log.ok('3/3 lệnh đúng') : log.warn(`${correct}/3 lệnh đúng`),
    },
    () => {
      s.active = ['client', 'app'];
      s.notes.app = '';
    },
  );

  r.step(
    {
      title: 'Tổng kết: ranh giới message là việc của bạn',
      note: (
        <>
          <p>
            TCP chỉ chuyển một <b>dòng byte</b>. Muốn gửi "message", ứng dụng phải tự <b>đóng khung</b> (framing): ghi kèm độ dài
            (HTTP <code>Content-Length</code>, gRPC, Kafka, Postgres wire protocol) hoặc dùng ký tự phân cách (header HTTP/1.1, SMTP,
            NDJSON). Redis RESP kết hợp cả hai: dòng kết thúc bằng <code>\r\n</code>, chuỗi dài thì ghi độ dài trước. Và phía nhận phải gom dữ liệu vào bộ đệm, chỉ xử lý khi đủ một message.
          </p>
          <p>
            Thử đổi <b>Chiến lược đóng khung</b> trong Inputs và so sánh ô "handle()" ở cuối.
          </p>
        </>
      ),
      code: parseLines,
      log: log.ok(`framing: ${MODE_NAME[mode]}`),
    },
    () => {
      s.active = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const X0 = 200;
const CELL = 20;
const ROW_Y = { send: 124, net: 210, recv: 296, app: 404 };

function ByteCell({ b, dim }: { b: B; dim?: boolean }) {
  const tone: Tone = b.f ? 'ok' : MSG_TONE[b.m];
  const ch = b.ch === '\n' ? '↵' : b.ch === ' ' ? '·' : b.ch;
  return (
    <g className={`tone-${tone}`} opacity={dim ? 0.4 : 1}>
      <rect width={18} height={26} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: b.f ? 2 : 1.2 }} />
      <text x={9} y={17} textAnchor="middle" fontSize={12} fontWeight={700} className="mono">
        {ch}
      </text>
    </g>
  );
}

function Outline({ n, y, label }: { n: number; y: number; label: string }) {
  if (!n) return null;
  return (
    <>
      <rect x={X0 - 4} y={y - 4} width={n * CELL + 6} height={34} rx={7} style={{ fill: 'none', stroke: 'var(--muted)', strokeDasharray: '4 3' }} />
      <Label x={X0 + n * CELL + 12} y={y + 18} size={12} tone="muted" mono>
        {label}
      </Label>
    </>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const a = s.active;

  return (
    <Stage label="Send buffer, receive buffer và framing">
      <Box x={20} y={12} w={920} h={78} title="Client app" sub="client.js · user space" tone="app" active={a.includes('client')} />
      {(() => {
        let x = 220;
        return s.writes.map((w, i) => {
          const el = <Pill key={i} x={x} y={30} text={w.text} tone={MSG_TONE[w.m]} />;
          x += w.text.length * 6.7 + 14 + 10;
          return el;
        });
      })()}
      <Box x={20} y={100} w={920} h={76} title="Kernel client" sub="send buffer" tone="kernel" active={a.includes('send')} />
      <Box x={20} y={186} w={920} h={76} title="Mạng" sub="segment TCP" tone="net" dashed active={a.includes('net')} />
      <Box x={20} y={272} w={920} h={76} title="Kernel server" sub="recv buffer" tone="kernel" active={a.includes('recv')} />
      <Box x={20} y={358} w={920} h={170} title="Server app" sub="server.js · user space" tone="app" active={a.includes('app')} />


      {/* Ghi chú bên phải mỗi hàng */}
      <Label x={924} y={142} size={12} tone="muted" anchor="end" mono>
        {s.notes.send}
      </Label>
      <Label x={924} y={314} size={12} tone="muted" anchor="end" mono>
        {s.notes.recv}
      </Label>
      {s.notes.app && (
        <Label x={924} y={422} size={12} tone="danger" anchor="end" mono>
          {s.notes.app}
        </Label>
      )}

      {/* Byte */}
      {s.send.map((b, i) => (
        <Mover key={`s-${b.id}`} x={X0 + i * CELL} y={ROW_Y.send}>
          <ByteCell b={b} dim={b.sent} />
        </Mover>
      ))}
      {s.seg && <Outline n={s.seg.bytes.length} y={ROW_Y.net} label={s.notes.net} />}
      {s.seg?.bytes.map((b, i) => (
        <Mover key={b.id} x={X0 + i * CELL} y={ROW_Y.net}>
          <ByteCell b={b} />
        </Mover>
      ))}
      {s.recv.map((b, i) => (
        <Mover key={b.id} x={X0 + i * CELL} y={ROW_Y.recv}>
          <ByteCell b={b} />
        </Mover>
      ))}
      {s.app.length > 0 && <Outline n={s.app.length} y={ROW_Y.app} label={s.appLabel} />}
      {s.app.map((b, i) => (
        <Mover key={b.id} x={X0 + i * CELL} y={ROW_Y.app}>
          <ByteCell b={b} />
        </Mover>
      ))}

      <Label x={36} y={468} size={13} mono>
        read():
      </Label>
      {s.reads.map((t, i) => (
        <Pill key={i} x={120 + i * 100} y={454} text={t} tone="kernel" />
      ))}
      <Label x={36} y={502} size={13} mono>
        handle():
      </Label>
      {(() => {
        let x = 120;
        return s.handled.map((h, i) => {
          const el = <Pill key={i} x={x} y={488} text={h.text} tone={h.ok ? 'ok' : 'danger'} solid={h.ok} />;
          x += h.text.length * 6.7 + 14 + 10;
          return el;
        });
      })()}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần hiểu buffer?</h2>
      <p>
        Mỗi socket TCP có hai buffer trong kernel. <code>write()</code> chỉ chép dữ liệu vào <b>send buffer</b>; kernel tự gửi, tự gửi lại
        khi mất, và chỉ xoá khi nhận ACK. Phía bên kia, dữ liệu tới nằm trong <b>recv buffer</b> cho tới khi app gọi <code>read()</code>.
        Hai buffer này giải thích nhiều hiện tượng khó hiểu: write "thành công" mà bên kia không nhận được gì (kết nối chết sau đó), app
        chậm làm bên gửi bị chặn, hay request bị "dính" nhau.
      </p>

      <h2>TCP là dòng byte, không phải dòng message</h2>
      <p>
        TCP đảm bảo byte tới <b>đủ và đúng thứ tự</b>. Nó không giữ ranh giới giữa các lần <code>write()</code>. Kết quả:
      </p>
      <ul>
        <li>
          Hai lần <code>write()</code> có thể tới trong <b>một</b> lần <code>read()</code> (gộp).
        </li>
        <li>
          Một lần <code>write()</code> có thể cần <b>nhiều</b> lần <code>read()</code> mới đọc hết (cắt).
        </li>
        <li>Cách gộp/cắt thay đổi theo tải, độ trễ, cửa sổ, MSS: chạy local thấy đúng chưa chắc production đúng.</li>
      </ul>
      <p>
        UDP giữ ranh giới datagram: một lần nhận lấy tối đa một datagram. Datagram có thể mất hoặc trùng, và buffer nhận quá nhỏ làm mất
        phần đuôi thay vì để dành cho lần đọc sau (Linux báo <code>MSG_TRUNC</code> qua <code>recvmsg()</code>). Xem{' '}
        <a href="#/lesson/tcp-udp">TCP vs UDP</a>.
      </p>

      <h2>Ba chiến lược đóng khung</h2>
      <table>
        <thead>
          <tr>
            <th>Chiến lược</th>
            <th>Cách làm</th>
            <th>Ưu</th>
            <th>Nhược</th>
            <th>Ví dụ thật</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Không đóng khung</td>
            <td>Coi mỗi read() là một message</td>
            <td>Không có</td>
            <td>Sai ngẫu nhiên khi có tải</td>
            <td>Bug phổ biến của người mới</td>
          </tr>
          <tr>
            <td>Length-prefix</td>
            <td>Gửi độ dài trước, rồi nội dung</td>
            <td>Biết trước cần bao nhiêu byte, nội dung nhị phân tuỳ ý</td>
            <td>Phải biết độ dài trước khi gửi</td>
            <td>HTTP Content-Length, HTTP/2 frame, gRPC, Kafka, Postgres, WebSocket frame</td>
          </tr>
          <tr>
            <td>Delimiter</td>
            <td>Kết thúc bằng ký tự đặc biệt</td>
            <td>Đơn giản, đọc được bằng mắt, gửi dạng stream</td>
            <td>Nội dung không được chứa ký tự đó (phải escape); phải quét từng byte</td>
            <td>Header HTTP/1.1 (\r\n\r\n), SMTP, NDJSON; Redis RESP (dòng \r\n + độ dài cho chuỗi dài)</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <code>socket.on("data", d =&gt; JSON.parse(d))</code>: hỏng ngay khi một JSON dài hơn vài KB hoặc hai JSON tới cùng lúc.
        </li>
        <li>Quên giữ phần dư sau khi cắt message: mất nửa message tiếp theo.</li>
        <li>
          Length-prefix nhưng không giới hạn độ dài: kẻ xấu gửi độ dài 4 GB, server cấp phát bộ nhớ theo và chết. Luôn đặt giới hạn tối đa.
        </li>
        <li>
          Nghĩ <code>write()</code> trả về là đã gửi xong. Bình thường <code>close()</code> vẫn để kernel gửi nốt send buffer, nhưng dữ liệu
          mất nếu dùng <code>SO_LINGER = 0</code>, nếu kết nối bị reset, hoặc nếu bạn close() khi recv buffer còn byte chưa đọc (kernel gửi
          RST thay vì FIN). Muốn chắc bên kia đã nhận, cần ACK ở tầng ứng dụng.
        </li>
        <li>
          Với socket non-blocking (C, epoll): <code>write()</code> có thể chỉ ghi <b>một phần</b> rồi trả về số nhỏ hơn, hoặc -1{' '}
          <code>EAGAIN</code> khi send buffer đầy. Phải giữ phần còn lại trong buffer của app và chờ <code>EPOLLOUT</code> để ghi tiếp.
        </li>
        <li>
          Trong Node, <code>sock.write()</code> trả về <code>false</code> nghĩa là buffer nội bộ đã vượt <code>writableHighWaterMark</code>.
          Bỏ qua tín hiệu này và cứ ghi tiếp, dữ liệu dồn trong RAM của tiến trình tới khi hết bộ nhớ. Hãy chờ sự kiện{' '}
          <code>"drain"</code> hoặc dùng <code>stream.pipeline()</code> (bài <a href="#/lesson/backpressure">Backpressure</a>).
        </li>
      </ul>

      <h2>Góc senior: Nagle, delayed ACK và kích thước buffer</h2>
      <ul>
        <li>
          <b>Nagle</b>: khi còn dữ liệu chưa được ACK, kernel giữ các mẩu nhỏ lại để gom thành segment đầy. <b>Delayed ACK</b>: bên nhận chờ
          tối đa khoảng 40 ms (Linux) để gộp ACK với dữ liệu trả lời. Gộp lại thành bẫy kinh điển: client{' '}
          <code>write(header); write(body)</code> rồi chờ đọc, phần body bị Nagle giữ lại chờ ACK, còn server lại đang chờ đủ request nên trì
          hoãn ACK. Kết quả: mỗi request chậm thêm khoảng 40 ms dù mạng rất nhanh.
        </li>
        <li>
          Cách chữa: gom dữ liệu thành <b>một</b> lần ghi (<code>writev</code>, buffer trong app), hoặc bật <code>TCP_NODELAY</code> (Node:{' '}
          <code>socket.setNoDelay(true)</code>). Hầu hết client DB, Redis, gRPC và nhiều HTTP server đã bật sẵn NODELAY.
        </li>
        <li>
          <b>Kích thước buffer</b> quyết định thông lượng tối đa: cần khoảng băng thông × RTT (bài{' '}
          <a href="#/lesson/congestion-control">Flow & congestion control</a>). Linux tự điều chỉnh trong <code>tcp_rmem</code>/
          <code>tcp_wmem</code>; <code>setsockopt(SO_SNDBUF, x)</code> thực tế đặt 2x (phần thêm cho metadata) và tắt autotuning.
        </li>
        <li>
          <b>Recv-Q lớn kéo dài</b> trên <code>ss -tn</code> = app đọc chậm (event loop bị chặn, consumer quá tải). <b>Send-Q lớn kéo dài</b> =
          bên kia đọc chậm hoặc mạng nghẽn.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Gửi hai message liên tiếp qua TCP, bên nhận có chắc đọc được hai lần không?</b> Không. TCP là dòng byte: có thể đọc một lần (gộp),
          hoặc ba lần (cắt). Bên nhận phải gom vào buffer và tách theo độ dài hoặc ký tự phân cách.
        </li>
        <li>
          <b>write() trả về thành công thì bên kia đã nhận chưa?</b> Chưa chắc. Chỉ nghĩa là kernel đã chép vào send buffer.
        </li>
        <li>
          <b>Vì sao một request nhỏ đều đặn chậm thêm ~40 ms?</b> Nghĩ ngay tới Nagle + delayed ACK; thử TCP_NODELAY hoặc gom thành một lần
          ghi.
        </li>
        <li>
          <b>Thiết kế framing cho giao thức nhị phân?</b> Header cố định có độ dài (ví dụ 4 byte big-endian), giới hạn độ dài tối đa, có version
          và loại message.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Recv-Q / Send-Q: số byte đang nằm trong recv/send buffer của mỗi kết nối
ss -tn
ss -tmi            # thêm kích thước buffer (skmem), cwnd, rtt

# Kích thước buffer mặc định / tối đa (min default max, byte)
sysctl net.ipv4.tcp_rmem net.ipv4.tcp_wmem

# Xem các lần write/read thật sự trả về bao nhiêu byte
strace -f -e trace=write,writev,read -p <pid>

# Xem dữ liệu bị gộp/cắt thành segment thế nào trên dây
sudo tcpdump -ni any -A 'tcp port 9000'

# Tắt Nagle trong Node (gửi ngay các mẩu nhỏ)
socket.setNoDelay(true)`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'socket-buffer',
  section: 'net',
  order: 153,
  stage: 5,
  level: 'Junior',
  title: 'Send/receive buffer & ranh giới message',
  short: 'Buffer & framing',
  summary: 'write() chỉ chép vào buffer của kernel. TCP là dòng byte, không có ranh giới message, nên ứng dụng phải tự đóng khung (framing).',
  code: [
    { name: 'client', lang: 'go', source: '', variants: CLIENT, caption: 'Client gửi 3 lệnh, theo chiến lược MODE' },
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Server: mỗi lần nhận một chunk là một lần read()' },
  ],
  inputs: [
    {
      key: 'framing',
      label: 'Chiến lược đóng khung',
      type: 'select',
      options: [
        { value: 'none', label: 'Không đóng khung (mỗi read = 1 lệnh)' },
        { value: 'length', label: 'Length-prefix (1 byte độ dài)' },
        { value: 'newline', label: 'Delimiter: kết thúc bằng \\n' },
      ],
    },
  ],
  defaults: { framing: 'none' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Lệnh 1 / user space' },
    { tone: 'dns', label: 'Lệnh 2' },
    { tone: 'hw', label: 'Lệnh 3' },
    { tone: 'ok', label: 'Byte đóng khung (độ dài hoặc \\n)' },
    { tone: 'kernel', label: 'Kernel buffer' },
  ],
};

export default lesson;
