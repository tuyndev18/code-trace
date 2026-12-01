import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Packet, Pill, Slots, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type PState = 'running' | 'ready' | 'blocked';
type Place = 'p1' | 'gate' | 'kernel' | 'nic';
type Arrow = 'r2run' | 'run2r' | 'run2b' | 'b2r';

interface S {
  mode: 'user' | 'kernel';
  /** CPU đang chạy cái gì (mô tả ngắn). */
  ctx: string;
  regs: [string, string, string][];
  regHl: number[];
  st: { P1: PState; P2: PState };
  arrows: Arrow[];
  recv: string[];
  waitq: string[];
  buf: string;
  tableHl: boolean;
  pkt: null | { key: string; at: Place; layers: PacketLayer[]; caption?: string };
  active: string[];
  clock: string;
}

const AT: Record<Place, [number, number]> = {
  p1: [190, 178],
  gate: [462, 226],
  kernel: [430, 262],
  nic: [440, 484],
};

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'server.go',
    source: `// server.go: đọc request từ một kết nối đã Accept() (fd 4)
func serve(conn net.Conn) { «serve»
	buf := make([]byte, 4096) «serve»
	// runtime Go tự gọi syscall read(fd, buf, 4096), không qua libc.
	// Socket để non-blocking: EAGAIN → goroutine ngủ, netpoller (epoll) đánh thức
	n, err := conn.Read(buf) «read»
	if n > 0 { «handle»
		handleRequest(buf[:n]) «handle»
	} else if err == io.EOF { // read() = 0: client đã đóng
		conn.Close()
	}
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: đọc request từ một kết nối đã accept (fd 4)
import net from "node:net";

net.createServer((sock) => { «serve»
  // libuv: epoll báo socket đọc được → gọi read(fd, buf, 64KB) → phát 'data'
  sock.on("data", (buf: Buffer) => { «read»
    handleRequest(buf); // buf.length = số byte read() trả về «handle»
  }); «handle»
  sock.on("end", () => sock.destroy()); // read() = 0: client đã đóng
}).listen(8080);
`,
  },
  java: {
    file: 'Server.java',
    source: `// Server.java: đọc request từ một kết nối đã accept() (fd 4)
void serve(Socket sock) throws IOException { «serve»
    InputStream in = sock.getInputStream();
    byte[] buf = new byte[4096]; «serve»
    // JDK (native) gọi read(fd, buf, 4096); thread thường ngủ ngay trong kernel.
    // Virtual thread: socket non-blocking, thread park, poller (epoll) đánh thức
    int n = in.read(buf); «read»
    if (n > 0) «handle»
        handleRequest(buf, n); «handle»
    else if (n == -1)             // read() = 0: client đã đóng
        sock.close();
}
`,
  },
  csharp: {
    file: 'Server.cs',
    source: `// Server.cs: đọc request từ một kết nối đã Accept() (fd 4)
void Serve(Socket sock) «serve»
{
    var buf = new byte[4096]; «serve»
    // .NET (System.Native) gọi recv(fd, buf, 4096, 0) ≈ read; thread chặn trong kernel.
    // Bản ReceiveAsync thì non-blocking + epoll (Linux) / IOCP (Windows)
    int n = sock.Receive(buf); «read»
    if (n > 0) «handle»
        HandleRequest(buf.AsSpan(0, n)); «handle»
    else                          // n == 0: client đã đóng
        sock.Close();
}
`,
  },
  rust: {
    file: 'server.rs',
    source: `// server.rs: đọc request từ một kết nối đã accept() (fd 4)
fn serve(mut sock: TcpStream) -> io::Result<()> { «serve»
    let mut buf = [0u8; 4096]; «serve»
    // std::net gọi libc recv(fd, buf, 4096, 0) ≈ read; thread chặn trong kernel.
    // tokio thì non-blocking + mio (epoll)
    let n = sock.read(&mut buf)?; «read»
    if n > 0 { «handle»
        handle_request(&buf[..n]); «handle»
    } // n == 0: client đã đóng; sock bị drop → close(fd)
    Ok(())
}
`,
  },
};

const LIBC_S = `# read() trong glibc (x86-64, rút gọn)
read:
    mov  $0, %eax      # rax = 0: số hiệu read
    # rdi=fd, rsi=buf, rdx=count: đã có sẵn
    syscall            # vào kernel mode
    cmp  $-4095, %rax  # âm = mã lỗi
    jae  __set_errno
    ret                # rax = số byte đã đọc
`;

const KERNEL_C = `// kernel (giả mã rút gọn; Linux thật: asm → do_syscall_64)
void entry_SYSCALL_64(regs *r) {
    save_user_regs(r);      // cất ngữ cảnh user
    long nr = r->ax;        // 0 = read
    r->ax = sys_call_table[nr](r->di, r->si, r->dx);
    restore_user_regs(r);
    sysretq();              // về user mode
}

long sys_read(int fd, char *buf, size_t count) {
    socket *sk = current->files[fd];
    while (queue_empty(&sk->recv_q)) {
        current->state = BLOCKED;
        add_wait_queue(&sk->wq, current);
        schedule();         // nhường CPU
    }                       // <- thức dậy ở đây
    size_t n = min(count, sk->recv_len);
    copy_to_user(buf, sk->recv_data, n);
    return n;
}

void nic_irq(void) {        // card mạng gọi
    sk_buff *skb = nic_rx_dma();
    socket *sk = lookup_5tuple(skb);
    enqueue(&sk->recv_q, skb);
    wake_up(&sk->wq);       // BLOCKED -> READY
}
`;

const REQ = 'GET /cart…';

function build(inputs: Record<string, unknown>) {
  const ready = String(inputs.data ?? 'wait') === 'ready';
  const hasP2 = inputs.p2 === undefined ? true : Boolean(inputs.p2);

  const r = recorder<S>({
    mode: 'user',
    ctx: 'P1 (code server)',
    regs: [
      ['rax', '?', 'số syscall / kết quả'],
      ['rdi', '?', 'tham số 1: fd'],
      ['rsi', '?', 'tham số 2: buf'],
      ['rdx', '?', 'tham số 3: count'],
    ],
    regHl: [],
    st: { P1: 'running', P2: 'ready' },
    arrows: [],
    recv: ready ? [REQ] : [],
    waitq: [],
    buf: '(rỗng)',
    tableHl: false,
    pkt: null,
    active: ['p1'],
    clock: '0 ns',
  });
  const s = r.state;
  const go = (at: Place, key: string, layers: PacketLayer[], caption?: string) => {
    s.pkt = { key, at, layers, caption };
  };

  /* ---------- Phần chung ---------- */
  r.step({
    title: 'P1 sắp gọi read() trên một socket',
    note: (
      <>
        <p>
          Tiến trình <b>P1</b> là server của bạn. Nó vừa <code>accept()</code> một kết nối (kernel cấp cho nó fd 4) và muốn đọc request
          của client. {hasP2 ? 'Bên cạnh đó có P2 (gzip) đang đứng trong hàng đợi Ready, chờ tới lượt dùng CPU.' : 'Máy chỉ có một tiến trình đáng kể là P1.'}
        </p>
        <p>
          {ready
            ? 'Ở kịch bản này, request của client đã tới từ trước và đang nằm sẵn trong recv buffer của socket (trong kernel).'
            : 'Ở kịch bản này, client chưa gửi gì: recv buffer của socket đang trống.'}{' '}
          Hãy theo dõi cái gì xảy ra bên dưới một dòng đọc socket tưởng như rất bình thường.
        </p>
        <p className="muted">
          Ngôn ngữ nào thì lời gọi đọc cũng kết thúc bằng một syscall: Go và Node (libuv) gọi <code>read</code>; JDK, .NET và Rust std
          gọi <code>recv</code> (strace hiện <code>recvfrom</code>), một cửa khác nhưng đi cùng đường trong kernel. Mô phỏng theo{' '}
          <code>read</code>.
        </p>
      </>
    ),
    code: 'server:@serve,@read',
    log: log.app('serve(conn fd 4): đọc tối đa 4096 byte'),
  });

  r.step({
    title: 'User mode: P1 bị giới hạn quyền',
    note: (
      <>
        <p>
          Code của P1 đang chạy ở <b>user mode</b> (ring 3). Ở chế độ này CPU <b>từ chối</b> các lệnh đặc quyền: không được đọc ghi
          cổng I/O của card mạng, không được sửa bảng trang, không được đụng vào vùng nhớ của kernel. Thử làm vậy thì CPU sinh lỗi và
          kernel giết tiến trình (<code>SIGSEGV</code>).
        </p>
        <p>
          Đây là thiết kế cố ý: nếu mọi chương trình đều điều khiển được phần cứng, một bug nhỏ có thể làm treo cả máy hoặc đọc trộm dữ
          liệu của tiến trình khác. Muốn làm gì "ra ngoài" bản thân, P1 phải <b>nhờ kernel</b>.
        </p>
      </>
    ),
    code: 'server:@read',
  });

  r.step(
    {
      title: 'libc nạp số hiệu syscall và tham số vào thanh ghi',
      note: (
        <>
          <p>
            Lời gọi đọc của bạn đi qua vài lớp runtime rồi tới một hàm vỏ nhỏ: <code>read()</code> trong <b>libc</b> (runtime Go tự viết
            hàm vỏ tương đương, không dùng libc). Nó không đọc gì cả, chỉ chuẩn bị "phiếu yêu cầu"
            cho kernel theo đúng quy ước (ABI) của Linux x86-64: số hiệu syscall vào <code>rax</code> (read là <b>0</b>), ba tham số
            vào <code>rdi</code>, <code>rsi</code>, <code>rdx</code>.
          </p>
          <p className="muted">
            Kernel không nhận con trỏ hàm hay tên hàm. Nó chỉ nhận một <b>con số</b>, nên tiến trình không thể bảo kernel nhảy tới chỗ
            tuỳ ý.
          </p>
        </>
      ),
      code: 'libc.s:2-4',
      log: log.app('rax=0 (read), rdi=4, rsi=buf, rdx=4096'),
    },
    () => {
      s.regs[0][1] = '0';
      s.regs[1][1] = '4';
      s.regs[2][1] = '0x7ffd…a0';
      s.regs[3][1] = '4096';
      s.regHl = [0, 1, 2, 3];
      s.active = ['p1', 'cpu'];
      go('p1', 'call', [
        { text: 'syscall #0', tone: 'kernel' },
        { text: 'fd=4 · 4096B', tone: 'app' },
      ]);
    },
  );

  r.step(
    {
      title: 'Lệnh syscall: CPU nhảy qua ranh giới',
      note: (
        <>
          <p>
            Lệnh máy <code>syscall</code> làm ba việc trong một nhịp: chuyển CPU sang <b>kernel mode</b> (ring 0), cất địa chỉ lệnh kế
            tiếp của P1 để lát nữa quay về, và nhảy tới <b>một địa chỉ cố định</b> mà kernel đã đăng ký với CPU lúc khởi động.
          </p>
          <p>
            Đây là cánh cửa duy nhất. Code user không chọn được nhảy vào đâu trong kernel, nên kernel luôn bắt đầu ở điểm vào mà nó kiểm
            soát. Lưu ý: vẫn là <b>tiến trình P1</b> đang chạy, chỉ là đang chạy code của kernel thay cho nó.
          </p>
          <p className="muted">
            Chi tiết x86-64: <code>syscall</code> cất địa chỉ quay về vào <code>rcx</code> và cờ <code>RFLAGS</code> vào <code>r11</code>, nên
            tham số thứ 4 đi bằng <code>r10</code> chứ không phải <code>rcx</code> như lời gọi hàm thường. Lệnh này không đổi stack: code ở
            điểm vào kernel tự chuyển sang kernel stack của P1.
          </p>
        </>
      ),
      code: 'libc.s:5',
      log: log.os('syscall → ring 0, nhảy tới entry_SYSCALL_64'),
    },
    () => {
      s.mode = 'kernel';
      s.ctx = 'P1 · code kernel';
      s.regHl = [];
      s.active = ['cpu', 'kernel'];
      s.clock = '~50 ns';
      go('gate', 'call', [
        { text: 'syscall #0', tone: 'kernel' },
        { text: 'fd=4 · 4096B', tone: 'app' },
      ]);
    },
  );

  r.step(
    {
      title: 'Kernel cất ngữ cảnh rồi tra bảng syscall',
      note: (
        <>
          <p>
            Việc đầu tiên của kernel là <b>cất các thanh ghi user</b> của P1 lên kernel stack, để khi xong có thể trả lại y nguyên. Sau
            đó nó lấy số trong <code>rax</code> làm chỉ số vào <b>sys_call_table</b>: ô 0 là <code>sys_read</code>.
          </p>
          <p className="muted">
            Linux x86-64 có khoảng 450 syscall. Số hiệu là một phần của ABI nên không bao giờ đổi: chương trình biên dịch từ 15 năm trước
            vẫn chạy.
          </p>
        </>
      ),
      code: 'kernel.c:2-5',
      log: log.os('sys_call_table[0] = sys_read'),
    },
    () => {
      s.tableHl = true;
      s.regHl = [0];
      go('kernel', 'call', [{ text: 'sys_read(4, buf, 4096)', tone: 'kernel' }]);
    },
  );

  r.step(
    {
      title: 'sys_read: fd 4 là cái gì?',
      note: (
        <p>
          Số <code>4</code> chỉ có nghĩa trong P1: kernel tra <b>bảng file descriptor</b> của tiến trình hiện tại (<code>current</code>)
          và thấy ô 4 trỏ tới một <b>socket TCP</b>. Với file trên đĩa, pipe hay terminal thì vẫn là <code>read()</code> đó, chỉ khác đối
          tượng phía sau. Đây là ý nghĩa của câu "mọi thứ là file" trong Unix.
        </p>
      ),
      code: 'kernel.c:10-11',
      log: log.os('current->files[4] → socket TCP'),
    },
    () => {
      s.tableHl = false;
      s.regHl = [];
      s.active = ['cpu', 'sock'];
      s.pkt = null;
    },
  );

  if (ready) {
    /* ---------- Dữ liệu có sẵn ---------- */
    r.step(
      {
        title: 'recv buffer đã có dữ liệu: không cần chờ',
        note: (
          <>
            <p>
              Điều kiện <code>while (queue_empty)</code> sai ngay lần đầu, vì request đã tới từ trước. Lúc đó card mạng đã gây ngắt, kernel
              đã nhận gói và cất payload vào recv buffer của socket, trong khi P1 còn bận xử lý việc khác.
            </p>
            <p>
              Nghĩa là P1 <b>không bao giờ rời trạng thái Running</b>. Vòng lặp chờ bị bỏ qua hoàn toàn.
            </p>
          </>
        ),
        code: 'kernel.c:12',
        log: log.ok('recv_q có 78 byte → không block'),
      },
      () => {
        s.active = ['cpu', 'sock'];
      },
    );
  } else {
    /* ---------- Phải chờ ---------- */
    r.step(
      {
        title: 'recv buffer trống: P1 chuyển sang BLOCKED',
        note: (
          <>
            <p>
              Chưa có byte nào. <code>read()</code> mặc định là <b>blocking</b>: nó phải đợi tới khi có ít nhất 1 byte. Nhưng kernel không
              "đứng chờ" bằng vòng lặp quay tròn (tốn CPU vô ích). Nó đổi trạng thái P1 thành <b>BLOCKED</b> (Linux gọi là{' '}
              <code>TASK_INTERRUPTIBLE</code>, <code>ps</code> hiện chữ <code>S</code>).
            </p>
            <p>Tiến trình Blocked bị loại khỏi danh sách được lập lịch: bộ lập lịch sẽ không bao giờ chọn nó, cho tới khi có ai đánh thức.</p>
            <p className="muted">
              Đúng y như vậy với socket blocking (Java thread thường, C# <code>Receive</code>, Rust std). Go, Node, tokio, virtual thread
              đặt socket non-blocking: <code>read</code> trả <code>EAGAIN</code> ngay, và thread ngủ ở <code>epoll_wait</code> thay vì ở
              đây, nhưng vẫn bằng đúng cơ chế wait queue này.
            </p>
          </>
        ),
        code: 'kernel.c:12-13',
        log: log.warn('recv_q trống → P1: RUNNING → BLOCKED'),
      },
      () => {
        s.st.P1 = 'blocked';
        s.arrows = ['run2b'];
        s.active = ['cpu', 'sock'];
        s.ctx = 'P1 · code kernel (sắp ngủ)';
      },
    );
    r.step(
      {
        title: 'P1 ghi tên vào wait queue của socket',
        note: (
          <p>
            Kernel cần biết <b>ai</b> cần được gọi dậy khi dữ liệu tới. Nên P1 được thêm vào <b>wait queue</b> gắn với chính socket này. Mỗi
            socket, pipe, file… có wait queue riêng. Khi có sự kiện, kernel chỉ đánh thức đúng những tiến trình đang chờ đối tượng đó.
          </p>
        ),
        code: 'kernel.c:14',
        log: log.os('add_wait_queue(socket fd 4, P1)'),
      },
      () => {
        s.arrows = [];
        s.waitq = ['P1'];
      },
    );
    r.step(
      {
        title: 'schedule(): CPU rảnh, chọn ai chạy tiếp?',
        note: hasP2 ? (
          <>
            <p>
              P1 tự gọi <code>schedule()</code> để nhường CPU. Bộ lập lịch nhìn hàng đợi Ready, thấy <b>P2</b>, và thực hiện{' '}
              <b>context switch</b>: cất thanh ghi và kernel stack của P1, nạp của P2, đổi bảng trang sang không gian địa chỉ của P2.
            </p>
            <p className="muted">
              Context switch tốn cỡ 1–5 micro giây trực tiếp (cộng thêm chi phí cache và TLB bị nguội), đắt hơn nhiều so với một syscall
              đơn thuần. Nếu P1 và P2 là hai <b>thread</b> của cùng tiến trình thì không cần đổi bảng trang, nên rẻ hơn. Xem bài{' '}
              <a href="#/lesson/process-scheduling">Lập lịch CPU</a>.
            </p>
          </>
        ) : (
          <>
            <p>
              P1 tự gọi <code>schedule()</code> để nhường CPU. Nhưng hàng đợi Ready <b>trống</b>: không ai cần CPU. Kernel chạy{' '}
              <b>idle task</b>, về cơ bản là lệnh <code>hlt</code>: CPU ngủ, tiết kiệm điện, chờ ngắt tiếp theo.
            </p>
            <p className="muted">Đây là lý do một máy chủ chỉ chờ mạng có CPU gần 0% dù tiến trình vẫn "đang chạy".</p>
          </>
        ),
        code: 'kernel.c:15',
        log: log.os(hasP2 ? 'schedule(): context switch P1 → P2' : 'schedule(): ready queue trống → idle (hlt)'),
      },
      () => {
        s.ctx = 'kernel: schedule()';
        s.active = ['cpu'];
        if (hasP2) {
          s.st.P2 = 'running';
          s.arrows = ['r2run'];
        }
      },
    );
    r.step(
      {
        title: hasP2 ? 'P2 dùng CPU, P1 ngủ không tốn gì' : 'CPU ngủ, P1 ngủ',
        note: hasP2 ? (
          <>
            <p>
              P2 quay lại user mode và nén file của nó. Trong suốt thời gian này P1 <b>không chiếm một chu kỳ CPU nào</b>. Nó chỉ là một
              dòng trong wait queue. Thời gian trôi qua 2 ms, với CPU là cả triệu lệnh, toàn bộ dành cho P2.
            </p>
            <p>So sánh với "busy waiting" (lặp liên tục hỏi "có dữ liệu chưa?"): cách đó đốt 100% một lõi chỉ để chờ.</p>
          </>
        ) : (
          <p>
            Không ai cần CPU, nên CPU đứng ở lệnh <code>hlt</code>. P1 vẫn nằm trong wait queue. 2 ms trôi qua mà không tốn chu kỳ nào.
            Thứ duy nhất đánh thức CPU lúc này là một <b>ngắt</b> phần cứng.
          </p>
        ),
        log: log.app(hasP2 ? 'P2: gzip đang chạy (user mode)' : 'CPU idle'),
      },
      () => {
        s.arrows = [];
        s.clock = '2 ms';
        if (hasP2) {
          s.mode = 'user';
          s.ctx = 'P2 (gzip)';
          s.active = ['p2', 'cpu'];
        } else {
          s.ctx = 'idle (hlt)';
          s.active = [];
        }
      },
    );
    r.step(
      {
        title: 'Gói tin của client tới card mạng',
        note: (
          <p>
            Client cuối cùng cũng gửi request. Card mạng nhận frame và dùng <b>DMA</b> ghi thẳng vào một vùng RAM mà kernel đã chuẩn bị
            sẵn, không cần CPU chép từng byte. Nhưng CPU vẫn chưa biết có gói mới.
          </p>
        ),
        log: log.net('NIC rx 1 frame → DMA vào RAM'),
      },
      () => {
        s.active = hasP2 ? ['p2', 'nic'] : ['nic'];
        go('nic', 'rx', ['ETH', 'IP', 'TCP', 'GET /cart'], 'từ client → :8080');
      },
    );
    r.step(
      {
        title: 'NIC phát ngắt: CPU bỏ dở việc đang làm',
        note: (
          <>
            <p>
              Card mạng gửi tín hiệu <b>ngắt</b> (IRQ). CPU {hasP2 ? 'dừng P2 ngay giữa chừng' : 'thức dậy khỏi hlt'}, chuyển sang kernel mode
              và nhảy vào hàm xử lý ngắt của driver. Giống syscall, đây cũng là một cửa vào kernel do phần cứng điều khiển, nhưng do{' '}
              <i>thiết bị</i> gây ra chứ không phải do tiến trình yêu cầu.
            </p>
            {hasP2 && (
              <p className="muted">
                P2 không bị chuyển trạng thái: nó vẫn là "Running", chỉ là CPU bị mượn tạm để xử lý ngắt rồi trả lại.
              </p>
            )}
          </>
        ),
        code: 'kernel.c:22-23',
        log: log.os('IRQ từ NIC → nic_irq()'),
      },
      () => {
        s.mode = 'kernel';
        s.ctx = hasP2 ? 'IRQ handler (P2 bị ngắt)' : 'IRQ handler';
        s.active = ['cpu', 'nic', 'kernel'];
      },
    );
    r.step(
      {
        title: 'Kernel tìm socket theo 5-tuple, cất dữ liệu',
        note: (
          <>
            <p>
              Ngăn xếp TCP/IP bóc header, dùng bộ <b>5-tuple</b> (giao thức, IP và cổng hai đầu) để tìm ra socket fd 4 của P1, rồi xếp
              payload vào <b>recv buffer</b>. Kernel cũng gửi ACK cho client (có thể hoãn một chút: delayed ACK). Xem bài{' '}
              <a href="#/lesson/socket-buffer">Socket buffer</a>.
            </p>
            <p className="muted">
              Mô phỏng gộp làm một bước. Linux thật chia đôi: hàm xử lý ngắt (hard IRQ) chỉ ghi nhận rồi lên lịch NAPI; phần bóc TCP/IP chạy
              ngay sau đó trong <b>softirq</b> (<code>net_rx_action</code>), lúc tải cao thì do thread <code>ksoftirqd</code>. Cột{' '}
              <code>si</code> trong <code>top</code> là thời gian CPU dành cho việc này.
            </p>
          </>
        ),
        code: 'kernel.c:24-25',
        log: log.os('5-tuple → socket fd 4, recv_q += 78B'),
      },
      () => {
        go('kernel', 'rx', ['TCP', 'GET /cart'], undefined);
        s.recv = [REQ];
        s.active = ['cpu', 'sock'];
      },
    );
    r.step(
      {
        title: 'wake_up(): P1 từ BLOCKED sang READY',
        note: (
          <>
            <p>
              Kernel nhìn wait queue của socket, thấy P1, và đánh thức nó. Chú ý: P1 chuyển sang <b>READY</b>, chưa phải RUNNING. "Thức dậy"
              chỉ có nghĩa là "lại đủ điều kiện để được chọn". Ai được chạy vẫn là quyết định của bộ lập lịch.
            </p>
            <p className="muted">Khoảng cách giữa lúc được đánh thức và lúc thật sự chạy chính là một phần độ trễ bạn đo được ở server.</p>
          </>
        ),
        code: 'kernel.c:26',
        log: log.ok('wake_up: P1 BLOCKED → READY'),
      },
      () => {
        s.pkt = null;
        s.waitq = [];
        s.st.P1 = 'ready';
        s.arrows = ['b2r'];
      },
    );
    r.step(
      {
        title: hasP2 ? 'Ngắt xong, trả CPU cho P2' : 'Ngắt xong, CPU đang rảnh',
        note: hasP2 ? (
          <>
            <p>
              Hàm xử lý ngắt kết thúc và CPU quay lại chỗ P2 bị dừng. Lúc đánh thức P1, bộ lập lịch đã so P1 với P2: nếu P1 nên chạy trước,
              nó bật cờ <code>need_resched</code> và việc chuyển sang P1 xảy ra ngay trên đường thoát khỏi ngắt; nếu không, P2 chạy tiếp tới
              khi hết lượt (ngắt timer). Mô phỏng chọn trường hợp thứ hai cho dễ theo dõi.
            </p>
            <p className="muted">
              Linux thực tế dùng CFS (EEVDF từ kernel 6.6): P1 ngủ nhiều nên đã dùng ít CPU, thường được chọn ngay khi thức. Ưu tiên tiến
              trình hay chờ I/O là ý tưởng chung của mọi OS (bài <a href="#/lesson/mlfq">MLFQ</a>).
            </p>
          </>
        ) : (
          <p>
            Ngắt kết thúc. CPU không có việc gì khác, nên bộ lập lịch được gọi ngay và thấy P1 trong hàng đợi Ready. Không có ai tranh giành,
            P1 sẽ được chạy gần như tức thì.
          </p>
        ),
        log: log.os(hasP2 ? 'iret → P2 tiếp tục, need_resched' : 'iret → schedule()'),
      },
      () => {
        s.arrows = [];
        if (hasP2) {
          s.mode = 'user';
          s.ctx = 'P2 (gzip)';
          s.active = ['p2', 'cpu'];
        } else {
          s.ctx = 'kernel: schedule()';
          s.active = ['cpu'];
        }
      },
    );
    r.step(
      {
        title: 'Bộ lập lịch cho P1 chạy lại',
        note: (
          <p>
            {hasP2 ? (
              <>
                Hết lượt của P2: P2 về <b>Ready</b>, P1 lên <b>Running</b>. Context switch ngược lại: nạp thanh ghi, kernel stack và bảng
                trang của P1.{' '}
              </>
            ) : (
              <>
                P1 từ <b>Ready</b> lên <b>Running</b>.{' '}
              </>
            )}
            P1 tiếp tục <b>đúng chỗ nó đã ngủ</b>: bên trong <code>schedule()</code>, trong vòng <code>while</code> của{' '}
            <code>sys_read</code>, vẫn ở kernel mode.
          </p>
        ),
        code: 'kernel.c:15-16',
        log: log.os(hasP2 ? 'context switch P2 → P1' : 'schedule(): chạy P1'),
      },
      () => {
        s.st.P1 = 'running';
        s.mode = 'kernel';
        s.ctx = 'P1 · code kernel';
        s.active = ['cpu', 'sock'];
        if (hasP2) {
          s.st.P2 = 'ready';
          s.arrows = ['r2run', 'run2r'];
        } else s.arrows = ['r2run'];
        s.clock = '2.01 ms';
      },
    );
    r.step(
      {
        title: 'Kiểm tra lại điều kiện: lần này có dữ liệu',
        note: (
          <p>
            Vì sao là vòng <code>while</code> chứ không phải <code>if</code>? Vì bị đánh thức không đảm bảo còn dữ liệu: có thể một luồng
            khác đã đọc mất, hoặc bị đánh thức bởi tín hiệu. Kernel luôn kiểm tra lại. Lần này recv buffer có 78 byte, vòng lặp kết thúc.
          </p>
        ),
        code: 'kernel.c:12',
        log: log.ok('recv_q có 78 byte → thoát vòng chờ'),
      },
      () => {
        s.arrows = [];
      },
    );
  }

  /* ---------- Phần chung: copy và trả về ---------- */
  r.step(
    {
      title: 'Đọc bao nhiêu byte? min(count, đang có)',
      note: (
        <p>
          P1 xin tối đa 4096 byte nhưng recv buffer chỉ có 78. <code>read()</code> <b>không đợi cho đủ</b> 4096: có bao nhiêu trả bấy
          nhiêu (ít nhất 1 byte). Ngược lại, nếu buffer có 10 KB thì lần này chỉ lấy 4096, phần còn lại nằm chờ lần đọc sau. Vì vậy code
          mạng luôn phải đọc lặp và tự ghép thông điệp.
        </p>
      ),
      code: 'kernel.c:17',
      log: log.os('n = min(4096, 78) = 78'),
    },
    () => {
      s.active = ['cpu', 'sock'];
      s.arrows = [];
    },
  );
  r.step(
    {
      title: 'copy_to_user: chép dữ liệu sang buf của P1',
      note: (
        <>
          <p>
            Kernel <b>chép</b> 78 byte từ recv buffer (bộ nhớ kernel) sang <code>buf</code> (bộ nhớ của P1), rồi xoá chúng khỏi recv
            buffer. Trước khi chép, nó kiểm tra địa chỉ <code>buf</code> có thật sự thuộc vùng nhớ user của P1 không. Nếu không, kernel sẽ
            bị lừa ghi đè lên chính nó.
          </p>
          <p className="muted">
            Lần chép này là một chi phí thật. Các kỹ thuật như <code>sendfile</code>, <code>mmap</code> hay io_uring tồn tại để bớt chép.
          </p>
        </>
      ),
      code: 'kernel.c:18',
      log: log.os('copy_to_user(buf, 78 byte)'),
    },
    () => {
      s.recv = [];
      s.buf = '"GET /cart HTTP/1.1\\r\\n…" (78B)';
      s.active = ['cpu', 'sock', 'p1'];
      go('gate', 'copy', [{ text: '78 byte', tone: 'app' }]);
    },
  );
  r.step(
    {
      title: 'Kết quả 78 vào rax, sysret về user mode',
      note: (
        <p>
          <code>sys_read</code> trả về 78. Hàm entry ghi số đó vào <code>rax</code> đã cất của P1, khôi phục các thanh ghi user, rồi lệnh{' '}
          <code>sysretq</code> đưa CPU về <b>user mode</b> và nhảy lại ngay sau lệnh <code>syscall</code>. Từ phía P1, nó chỉ thấy một lệnh
          máy chạy xong và <code>rax</code> đổi giá trị.
        </p>
      ),
      code: 'kernel.c:5-7',
      log: log.os('sysretq: rax = 78, ring 3'),
    },
    () => {
      s.mode = 'user';
      s.ctx = 'P1 (code server)';
      s.regs[0][1] = '78';
      s.regHl = [0];
      s.active = ['cpu', 'p1'];
      s.clock = ready ? '~200 ns' : '2.01 ms';
      go('p1', 'copy', [{ text: 'rax = 78', tone: 'kernel' }]);
    },
  );
  r.step(
    {
      title: 'libc kiểm tra lỗi rồi trả về',
      note: (
        <p>
          Quy ước của kernel: giá trị từ −4095 tới −1 là <b>mã lỗi</b> (ví dụ −11 là <code>EAGAIN</code>, −104 là{' '}
          <code>ECONNRESET</code>). libc chuyển nó thành <code>-1</code> và đặt biến <code>errno</code>; runtime của ngôn ngữ đổi tiếp
          thành error/exception (Go <code>err</code>, Java <code>IOException</code>, C# <code>SocketException</code>, Rust{' '}
          <code>io::Error</code>). Ở đây 78 là số dương nên lời gọi đọc trả 78 byte về cho code của bạn.
        </p>
      ),
      code: 'libc.s:6-8',
      log: log.app('read() = 78'),
    },
    () => {
      s.regHl = [];
    },
  );
  r.step(
    {
      title: 'P1 xử lý request',
      note: ready ? (
        <p>
          Có 78 byte, P1 gọi <code>handleRequest</code>. Toàn bộ chuyến đi user → kernel → user chỉ mất cỡ{' '}
          <b>vài trăm nano giây</b>, và P1 chưa từng rời trạng thái Running.
        </p>
      ) : (
        <p>
          Có 78 byte, P1 gọi <code>handleRequest</code>. Từ góc nhìn của code, lời gọi đọc chỉ đơn giản là{' '}
          <b>"mất 2 ms"</b>. Nó không biết mình đã bị gỡ khỏi CPU, ngủ trong wait queue, được ngắt đánh thức rồi xếp hàng chờ lại.
        </p>
      ),
      code: 'server:@handle',
      log: log.app('handleRequest(78 byte)'),
    },
    () => {
      s.pkt = null;
      s.active = ['p1'];
    },
  );
  r.step(
    {
      title: 'strace nhìn thấy gì',
      note: (
        <>
          <p>
            Chạy server dưới <code>strace -T</code>, bạn sẽ thấy đúng một dòng cho cả hành trình trên:
          </p>
          <pre>
            <code>{`read(4, "GET /cart HTTP/1.1\\r\\n"..., 4096) = 78 <${ready ? '0.000004' : '0.002013'}>`}</code>
          </pre>
          <p>
            Số trong ngoặc nhọn là thời gian nằm trong syscall.{' '}
            {ready
              ? 'Vài micro giây (đã gồm chi phí của strace): dữ liệu có sẵn nên chỉ là chép bộ nhớ.'
              : 'Hơn 2 ms: gần như toàn bộ là thời gian ngủ chờ client, không phải thời gian CPU làm việc.'}
          </p>
        </>
      ),
      code: 'server:@read',
      log: log.os(`strace: read(4, …) = 78 <${ready ? '0.000004' : '0.002013'}>`),
    },
  );
  if (!ready) {
    r.step({
      title: 'Nếu có 10.000 kết nối thì sao?',
      note: (
        <>
          <p>
            Blocking <code>read()</code> chặn cả tiến trình (hoặc thread) đang gọi. Một kết nối thì ổn, nhưng 10.000 kết nối thì cần 10.000
            thread, mỗi thread một stack và mỗi lần chuyển là một context switch.
          </p>
          <p>
            Giải pháp hiện đại: đặt socket ở chế độ <b>non-blocking</b> (read trả <code>EAGAIN</code> thay vì ngủ) và dùng{' '}
            <code>epoll</code> để ngủ chờ <i>nhiều</i> socket cùng lúc trong một syscall. Đó là cách Node.js, nginx, Redis hoạt động. Xem{' '}
            <a href="#/lesson/io-models">Các mô hình I/O</a> và <a href="#/lesson/event-loop">Event loop & epoll</a>.
          </p>
        </>
      ),
      code: 'kernel.c:12-15',
    });
  } else {
    r.step({
      title: 'Syscall rẻ, nhưng không miễn phí',
      note: (
        <>
          <p>
            Mỗi lần qua lại user ⇄ kernel tốn cỡ 100–300 ns: cất và nạp thanh ghi, các biện pháp chống tấn công kiểu Meltdown/Spectre, cache
            bị xáo trộn. Gọi <code>read()</code> từng byte một cho file 1 MB nghĩa là một triệu syscall.
          </p>
          <p>
            Vì vậy thư viện I/O luôn đọc theo khối lớn (4–64 KB) rồi tự chia nhỏ trong user space (<code>fread</code>, <code>BufferedReader</code>,
            stream của Node). Một số syscall hay dùng như <code>gettimeofday</code> còn được kernel cho chạy hẳn trong user space (vDSO).
          </p>
        </>
      ),
      code: 'libc.s:5',
    });
  }

  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          <b>System call</b> là cách duy nhất để code user nhờ kernel: nạp số hiệu và tham số vào thanh ghi, lệnh <code>syscall</code>{' '}
          chuyển sang kernel mode, kernel tra bảng, làm việc, chép kết quả, rồi <code>sysret</code> về.
        </p>
        <p>
          {ready ? (
            <>
              Ở kịch bản này dữ liệu có sẵn nên P1 không bao giờ bị chặn. Đổi Inputs sang <b>"Phải chờ dữ liệu"</b> để xem P1 đi qua cả ba
              trạng thái Running → Blocked → Ready → Running.
            </>
          ) : (
            <>
              Khi phải chờ, P1 đi một vòng Running → Blocked → Ready → Running và không tốn CPU lúc ngủ. Đổi Inputs sang{' '}
              <b>"Dữ liệu đã có sẵn"</b> để so sánh, hoặc tắt P2 để xem CPU ngủ (idle) thay vì chạy tiến trình khác.
            </>
          )}
        </p>
      </>
    ),
    log: log.ok(ready ? 'read() không block: ~200 ns' : 'read() block: Running → Blocked → Ready → Running'),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const NODE: Record<PState, { x: number; y: number; label: string; tone: Tone }> = {
  running: { x: 685, y: 272, label: 'Running', tone: 'ok' },
  ready: { x: 592, y: 430, label: 'Ready', tone: 'kernel' },
  blocked: { x: 778, y: 430, label: 'Blocked', tone: 'danger' },
};
const NODE_W = 150;
const NODE_H = 62;

function tokenPos(s: S, id: 'P1' | 'P2', hasP2: boolean): [number, number] {
  const st = s.st[id];
  const n = NODE[st];
  const ids = (hasP2 ? (['P1', 'P2'] as const) : (['P1'] as const)).filter((p) => s.st[p] === st);
  const i = ids.indexOf(id);
  const cx = n.x + NODE_W / 2 + (ids.length > 1 ? (i === 0 ? -28 : 28) : 0);
  return [cx, n.y + 42];
}

const STATE_TXT: Record<PState, string> = { running: 'RUNNING', ready: 'READY', blocked: 'BLOCKED' };
const STATE_TONE: Record<PState, Tone> = { running: 'ok', ready: 'kernel', blocked: 'danger' };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const hasP2 = inputs.p2 === undefined ? true : Boolean(inputs.p2);
  const a = s.active;
  const p = s.pkt;
  const userOn = s.mode === 'user';
  const arrowOn = (id: Arrow) => s.arrows.includes(id);
  const nobodyRunning = s.st.P1 !== 'running' && !(hasP2 && s.st.P2 === 'running');

  return (
    <Stage label="System call và blocking I/O">
      {/* ---- User space ---- */}
      <Box x={20} y={40} w={540} h={164} title="User space" sub="mỗi tiến trình một vùng nhớ riêng" tone="app" dim={!userOn} />
      <Box x={34} y={84} w={310} h={112} title="P1 · server" sub="serve(fd = 4)" tone="app" active={a.includes('p1')} />
      <Pill x={262} y={92} text={STATE_TXT[s.st.P1]} tone={STATE_TONE[s.st.P1]} solid />
      <rect x={46} y={132} width={286} height={24} rx={5} style={{ fill: 'var(--bg)', stroke: 'var(--line-2)' }} />
      <Label x={54} y={148} size={11} mono>
        buf: {s.buf}
      </Label>
      <Box
        x={356}
        y={84}
        w={192}
        h={112}
        title="P2 · gzip"
        sub={hasP2 ? 'nén file log, cần CPU' : '(không có)'}
        tone="dns"
        active={a.includes('p2')}
        dim={!hasP2}
      />
      {hasP2 && <Pill x={368} y={140} text={STATE_TXT[s.st.P2]} tone={STATE_TONE[s.st.P2]} solid />}

      {/* ---- Ranh giới ---- */}
      <Label x={30} y={221} size={13} tone="danger">
        ▲ user · ▼ kernel: chỉ qua bằng syscall / ngắt
      </Label>
      <line x1={20} x2={560} y1={226} y2={226} style={{ stroke: 'var(--c-danger)', strokeWidth: 1.5, strokeDasharray: '7 5' }} />

      {/* ---- Kernel space ---- */}
      <Box x={20} y={240} w={540} h={190} title="Kernel space" sub="chỉ chạy được ở kernel mode" tone="kernel" active={a.includes('kernel')} dim={userOn && !a.includes('sock')} />
      <Html x={34} y={290} w={172} h={134}>
        <MiniTable
          title="sys_call_table"
          tone="kernel"
          head={['số', 'hàm']}
          rows={[
            ['0', 'sys_read'],
            ['1', 'sys_write'],
            ['41', 'sys_socket'],
          ]}
          highlight={s.tableHl ? [0] : []}
        />
      </Html>
      <Box x={220} y={290} w={328} h={130} title="socket fd 4 (TCP)" sub="recv buffer" tone="kernel" active={a.includes('sock')} />
      <Slots x={234} y={340} items={s.recv.map((t, i) => ({ id: `seg${i}`, text: t, tone: 'app' as Tone }))} capacity={3} slotW={96} slotH={28} tone="kernel" />
      <Label x={234} y={402} size={14}>
        wait queue:
      </Label>
      {s.waitq.length === 0 ? (
        <Label x={312} y={402} size={13} tone="muted">
          (không ai chờ)
        </Label>
      ) : (
        s.waitq.map((w, i) => <Pill key={w} x={312 + i * 50} y={387} text={w} tone="app" solid />)
      )}

      {/* ---- NIC ---- */}
      <Box x={20} y={448} w={540} h={72} title="NIC (card mạng)" sub="nhận gói → DMA vào RAM → ngắt" tone="hw" active={a.includes('nic')} />

      {/* ---- CPU ---- */}
      <Box x={580} y={40} w={360} h={180} title="CPU (1 lõi)" sub={`đang chạy: ${s.ctx}`} tone={userOn ? 'app' : 'kernel'} active={a.includes('cpu')} />
      <Pill x={852} y={50} anchor="middle" text={userOn ? 'USER MODE · ring 3' : 'KERNEL MODE · ring 0'} tone={userOn ? 'app' : 'kernel'} solid />
      <Html x={592} y={88} w={336} h={128}>
        <MiniTable head={['thanh ghi', 'giá trị', 'ý nghĩa']} rows={s.regs} highlight={s.regHl} tone={userOn ? 'app' : 'kernel'} />
      </Html>

      {/* ---- Sơ đồ trạng thái ---- */}
      <Box x={580} y={236} w={360} h={292} title="Trạng thái tiến trình" tone="muted" dashed />
      <Label x={928} y={257} anchor="end" size={13} mono tone="muted">
        t = {s.clock}
      </Label>
      {(Object.keys(NODE) as PState[]).map((k) => {
        const n = NODE[k];
        const occupied = s.st.P1 === k || (hasP2 && s.st.P2 === k);
        return (
          <g key={k} className={`tone-${n.tone}`}>
            <rect
              x={n.x}
              y={n.y}
              width={NODE_W}
              height={NODE_H}
              rx={22}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: occupied ? 2.5 : 1.2, filter: 'url(#sketch)' }}
            />
            <text x={n.x + NODE_W / 2} y={n.y + 19} textAnchor="middle" fontSize={15}>
              {n.label}
            </text>
          </g>
        );
      })}
      {nobodyRunning && (
        <Label x={760} y={320} anchor="middle" size={13} tone="muted">
          {s.ctx.startsWith('idle') ? 'idle (hlt)' : '(kernel)'}
        </Label>
      )}
      <Wire from={[616, 430]} to={[688, 334]} tone="ok" arrow="end" active={arrowOn('r2run')} />
      <Wire from={[706, 336]} to={[648, 430]} tone="kernel" arrow="end" active={arrowOn('run2r')} />
      <Wire from={[812, 336]} to={[852, 430]} tone="danger" arrow="end" active={arrowOn('run2b')} />
      <Wire from={[778, 470]} to={[744, 470]} tone="kernel" arrow="end" active={arrowOn('b2r')} />
      <Label x={628} y={372} anchor="end" size={12} tone="muted">
        được chọn
      </Label>
      <Label x={684} y={396} size={12} tone="muted">
        hết lượt
      </Label>
      <Label x={842} y={378} size={12} tone="muted">
        chờ I/O
      </Label>
      <Label x={761} y={512} anchor="middle" size={12} tone="muted">
        I/O xong (wake_up)
      </Label>
      {(hasP2 ? (['P1', 'P2'] as const) : (['P1'] as const)).map((id) => {
        const [x, y] = tokenPos(s, id, hasP2);
        const tone = id === 'P1' ? 'app' : 'dns';
        return (
          <Mover key={id} x={x} y={y}>
            <g className={`tone-${tone}`}>
              <rect x={-22} y={-11} width={44} height={22} rx={6} style={{ fill: 'var(--tone)', stroke: 'var(--tone)' }} />
              <text x={0} y={5} textAnchor="middle" fontSize={13} className="mono" style={{ fill: 'var(--bg)', fontWeight: 700 }}>
                {id}
              </text>
            </g>
          </Mover>
        );
      })}

      {p && <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} caption={p.caption} />}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần system call?</h2>
      <p>
        CPU hiện đại có ít nhất hai chế độ chạy. <b>Kernel mode</b> (ring 0) được làm mọi thứ: điều khiển thiết bị, sửa bảng trang, tắt ngắt.{' '}
        <b>User mode</b> (ring 3) bị cấm các lệnh đó. Code của bạn luôn chạy ở user mode, nên nó không thể tự đọc card mạng, tự mở file trên đĩa
        hay tự tạo tiến trình. Nó phải nhờ kernel, và cách nhờ duy nhất là <b>system call</b>.
      </p>
      <p>
        Nhờ ranh giới này, một chương trình lỗi chỉ làm chết chính nó, không kéo cả hệ thống theo, và không đọc được dữ liệu của tiến trình
        khác.
      </p>

      <h2>Một syscall diễn ra thế nào (Linux x86-64)</h2>
      <table>
        <thead>
          <tr>
            <th>Bước</th>
            <th>Ai làm</th>
            <th>Chi tiết</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>1. Chuẩn bị</td>
            <td>libc (user)</td>
            <td>
              Số hiệu vào <code>rax</code>, tham số vào <code>rdi, rsi, rdx, r10, r8, r9</code>.
            </td>
          </tr>
          <tr>
            <td>2. Qua cửa</td>
            <td>CPU</td>
            <td>
              Lệnh <code>syscall</code>: sang ring 0, cất địa chỉ quay về, nhảy tới điểm vào cố định của kernel.
            </td>
          </tr>
          <tr>
            <td>3. Điều phối</td>
            <td>Kernel</td>
            <td>
              Cất thanh ghi user, gọi <code>sys_call_table[rax]</code>.
            </td>
          </tr>
          <tr>
            <td>4. Làm việc</td>
            <td>Kernel</td>
            <td>Kiểm tra tham số, làm việc thật (có thể phải ngủ chờ), chép dữ liệu giữa kernel và user.</td>
          </tr>
          <tr>
            <td>5. Quay về</td>
            <td>Kernel → CPU</td>
            <td>
              Kết quả vào <code>rax</code> (âm = lỗi), <code>sysret</code> về ring 3.
            </td>
          </tr>
        </tbody>
      </table>

      <h2>Ba trạng thái của tiến trình</h2>
      <table>
        <thead>
          <tr>
            <th>Trạng thái</th>
            <th>Nghĩa là</th>
            <th>
              Trong <code>ps</code>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Running</td>
            <td>Đang giữ CPU.</td>
            <td>
              <code>R</code>
            </td>
          </tr>
          <tr>
            <td>Ready</td>
            <td>Sẵn sàng chạy, đang xếp hàng chờ CPU.</td>
            <td>
              <code>R</code> (Linux gộp chung với Running)
            </td>
          </tr>
          <tr>
            <td>Blocked</td>
            <td>Chờ một sự kiện (dữ liệu mạng, đĩa, khoá…). Bộ lập lịch bỏ qua nó.</td>
            <td>
              <code>S</code> (ngắt được) hoặc <code>D</code> (không ngắt được, thường là chờ đĩa)
            </td>
          </tr>
        </tbody>
      </table>
      <p>
        Chuyển trạng thái: Running → Blocked khi gọi I/O phải chờ; Blocked → Ready khi ngắt báo I/O xong; Ready → Running khi bộ lập lịch chọn;
        Running → Ready khi hết lượt. Không có mũi tên Blocked → Running trực tiếp. Xem thêm <a href="#/lesson/process-scheduling">Lập lịch CPU</a>.
      </p>

      <h2>Syscall và ngắt: hai cửa vào kernel</h2>
      <ul>
        <li>
          <b>Syscall</b>: tiến trình chủ động gọi, đồng bộ, CPU vẫn đang chạy "thay mặt" tiến trình đó.
        </li>
        <li>
          <b>Ngắt (interrupt)</b>: thiết bị (card mạng, đĩa, timer) báo bất cứ lúc nào. CPU bỏ dở việc đang làm, chạy handler, rồi quay lại.
          Ngắt timer là thứ giúp bộ lập lịch giành lại CPU từ một tiến trình chạy mãi không gọi syscall.
        </li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Tiến trình đang chờ mạng thì tốn CPU."</b> Không. Nó nằm trong wait queue, CPU dùng cho việc khác hoặc ngủ.
        </li>
        <li>
          <b>"Được đánh thức là chạy ngay."</b> Không. Nó vào Ready và phải chờ bộ lập lịch. Trên máy quá tải, khoảng chờ này làm tăng độ
          trễ.
        </li>
        <li>
          <b>"read(fd, buf, 4096) luôn đọc đủ 4096 byte."</b> Không. Nó trả về ngay khi có ít nhất 1 byte. Phải đọc lặp nếu cần đủ.
        </li>
        <li>
          <b>"Syscall là gọi hàm bình thường."</b> Đắt hơn nhiều (cỡ 100+ ns so với vài ns), nên hãy đọc ghi theo khối lớn.
        </li>
      </ul>

      <h2>Trả lời câu hỏi luyện tập</h2>
      <h3>Gọi read() trên socket chưa có dữ liệu thì sao?</h3>
      <table>
        <thead>
          <tr>
            <th>Chế độ</th>
            <th>Chuyện gì xảy ra</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Blocking (mặc định)</td>
            <td>
              Thread gọi vào wait queue của socket, trạng thái <code>S</code>, tốn 0 CPU. Ngắt mạng đánh thức nó → Ready → chạy lại, chép dữ
              liệu, trả về số byte.
            </td>
          </tr>
          <tr>
            <td>
              Non-blocking (<code>O_NONBLOCK</code>)
            </td>
            <td>
              Trả ngay <code>-1</code>, <code>errno = EAGAIN</code>. Code phải tự hỏi lại sau, thường qua <code>epoll</code>.
            </td>
          </tr>
          <tr>
            <td>
              Có <code>SO_RCVTIMEO</code>
            </td>
            <td>
              Ngủ tối đa tới timeout rồi trả <code>EAGAIN</code>. Đây là cách đặt read timeout cho client.
            </td>
          </tr>
        </tbody>
      </table>
      <p>
        Các giá trị trả về cần xử lý: <code>&gt; 0</code> là số byte (có thể ít hơn bạn xin), <code>0</code> là bên kia đã đóng kết nối,{' '}
        <code>-1</code> kèm <code>errno</code> (<code>EINTR</code>: bị tín hiệu cắt ngang, gọi lại; <code>ECONNRESET</code>: bên kia reset).
      </p>
      <h3>write() trả về thành công thì dữ liệu đã tới nơi chưa?</h3>
      <p>
        Chưa chắc. Với <b>socket</b>, write chỉ có nghĩa là dữ liệu đã được chép vào send buffer trong kernel; client có thể chưa nhận được
        byte nào. Với <b>file</b>, dữ liệu mới nằm trong page cache (RAM); mất điện lúc này là mất. Muốn chắc đã xuống đĩa phải gọi{' '}
        <code>fsync()</code>/<code>fdatasync()</code>, đây là thứ database làm khi commit. Xem <a href="#/lesson/file-system">File system</a>.
      </p>
      <h3>Tiến trình và thread nhìn từ kernel</h3>
      <p>
        Với Linux, cả hai đều là một <i>task</i> được lập lịch riêng. Các thread của một tiến trình dùng chung bảng trang và bảng file
        descriptor: fd 4 mở ở thread này thì thread kia dùng được, chuyển giữa chúng không phải đổi bảng trang. Hai tiến trình thì cách ly hoàn
        toàn, muốn trao đổi phải qua kernel (pipe, socket, shared memory). Xem <a href="#/lesson/threads-sync">Thread & đồng bộ</a>.
      </p>

      <h2>Syscall trong server production</h2>
      <ul>
        <li>
          <b>Đếm syscall trên mỗi request.</b> Một request HTTP điển hình cần vài chục syscall (<code>epoll_wait</code>, <code>read</code>,{' '}
          <code>write</code>, gọi DB, ghi log). Ghi log đồng bộ từng dòng là một <code>write</code> mỗi dòng; logger tốt gom buffer rồi ghi một
          lần.
        </li>
        <li>
          <b>Gom lại.</b> <code>writev</code> ghi nhiều buffer trong một syscall, <code>sendmmsg</code>/<code>recvmmsg</code> cho UDP,{' '}
          <code>io_uring</code> gửi cả lô yêu cầu qua hàng đợi dùng chung mà không cần mỗi việc một syscall.
        </li>
        <li>
          <b>Đọc chỉ số CPU.</b> Trong <code>top</code>: <code>us</code> là code của bạn, <code>sy</code> là kernel làm việc cho syscall,{' '}
          <code>si</code> là xử lý gói mạng, <code>wa</code> là CPU rảnh trong khi có tiến trình chờ đĩa. <code>sy</code> cao bất thường thường
          là gọi syscall quá vụn.
        </li>
        <li>
          <b>Load average cao mà CPU rảnh?</b> Trên Linux, load tính cả tiến trình trạng thái <code>D</code> (chờ đĩa, NFS). Nhiều tiến trình
          kẹt ở <code>D</code> là dấu hiệu nghẽn I/O, không phải thiếu CPU.
        </li>
        <li>
          <b>strace có giá.</b> Nó dùng ptrace, dừng tiến trình ở mỗi syscall, có thể làm app chậm hàng chục lần. Trên production nên chỉ gắn
          vài giây, hoặc dùng <code>perf trace</code> / bpftrace nhẹ hơn nhiều.
        </li>
      </ul>

      <h2>Tự quan sát trên Linux</h2>
      <pre>
        <code>{`# Xem mọi syscall một chương trình gọi, kèm thời gian nằm trong mỗi syscall
strace -T -e trace=read,write,epoll_wait -p <pid>
strace -f -tt -T -o trace.txt node server.js   # -f: theo cả thread con

# Đếm syscall theo loại (số lần, tổng thời gian, số lỗi)
strace -c node server.js
perf trace -s -p <pid>        # tương tự, nhẹ hơn strace

# Trạng thái hiện tại của tiến trình (R / S / D) và hàm kernel nó đang ngủ trong đó
ps -o pid,stat,wchan:20,cmd -p <pid>
cat /proc/<pid>/status | grep State
sudo cat /proc/<pid>/stack    # stack trong kernel của task đang ngủ

# fd 4 là gì? (socket, file, pipe…)
ls -l /proc/<pid>/fd

# Số context switch tự nguyện (do chờ I/O) và bị ép (do hết lượt)
grep ctxt /proc/<pid>/status
pidstat -w -p <pid> 1         # cswch/s, nvcswch/s theo thời gian

# Toàn máy: in = ngắt/s, cs = context switch/s, sy/wa = % CPU kernel / chờ I/O
vmstat 1`}</code>
      </pre>
      <p>
        Muốn biết vì sao Node không bị chặn như P1 ở đây, xem <a href="#/lesson/io-models">Các mô hình I/O</a> và{' '}
        <a href="#/lesson/event-loop">Event loop & epoll</a>. Toàn cảnh một request qua mạng: <a href="#/lesson/request-journey">Hành trình request</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'syscall',
  section: 'os',
  order: 201,
  level: 'Fresher',
  title: 'System call & Blocking I/O',
  short: 'System call',
  summary:
    'Code của bạn không tự gửi được dữ liệu: nó phải nhờ kernel qua system call. Xem CPU chuyển user mode và kernel mode, tiến trình bị chặn khi chờ I/O.',
  code: [
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Code của bạn: một lần đọc socket' },
    { name: 'libc.s', lang: 'text', source: LIBC_S, caption: 'Vỏ read() trong libc: nạp thanh ghi rồi syscall' },
    { name: 'kernel.c', lang: 'c', source: KERNEL_C, caption: 'Kernel làm gì (rút gọn)' },
  ],
  inputs: [
    {
      key: 'data',
      label: 'Khi gọi read()',
      type: 'select',
      options: [
        { value: 'wait', label: 'Phải chờ dữ liệu (recv buffer trống)' },
        { value: 'ready', label: 'Dữ liệu đã có sẵn' },
      ],
    },
    { key: 'p2', label: 'Có tiến trình khác (P2) chờ CPU', type: 'toggle', hint: 'Tắt để thấy CPU ngủ (idle) khi P1 bị chặn' },
  ],
  defaults: { data: 'wait', p2: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'User mode / code của bạn' },
    { tone: 'kernel', label: 'Kernel mode / Ready' },
    { tone: 'danger', label: 'Blocked / ranh giới đặc quyền' },
    { tone: 'ok', label: 'Running' },
    { tone: 'hw', label: 'Phần cứng' },
  ],
};

export default lesson;
