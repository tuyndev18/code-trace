import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Method = 'rw' | 'mmap' | 'sendfile' | 'tls' | 'ktls';
type Place = 'disk' | 'pc' | 'ubuf' | 'ubuf2' | 'sock' | 'nic';
type EKind = 'cpu' | 'dma' | 'desc' | 'map' | 'enc';

interface Edge {
  from: Place;
  to: Place;
  kind: EKind;
  label: string;
}

interface S {
  mode: 'user' | 'kernel';
  call: string;
  pkt: null | { key: string; at: Place; layers: PacketLayer[]; caption?: string };
  edges: Edge[];
  cpu: number;
  dma: number;
  sw: number;
  sys: number;
  hold: Place[];
  mapped: boolean;
  keys: boolean;
}

const COPY: CodeFile['variants'] = {
  go: {
    file: 'send.go',
    source: `// send.go: ba cách gửi file ra conn (*net.TCPConn) «top»
// Cách 1: Read + Write qua buffer của app
buf := make([]byte, 64<<10)
for {
	n, err := file.Read(buf) // read(): đĩa → page cache → buf «read»
	if n > 0 {
		conn.Write(buf[:n]) // write(): buf → socket buffer → NIC «write»
	}
	if err != nil { // io.EOF: hết file «read»
		break
	}
}

// Cách 2: mmap + Write
p, _ := syscall.Mmap(int(file.Fd()), 0, size, syscall.PROT_READ, syscall.MAP_SHARED) «mmap»
conn.Write(p) // write(): page cache → socket buffer «mwrite»
syscall.Munmap(p) «munmap»

// Cách 3: io.Copy(*net.TCPConn, *os.File): Go tự gọi sendfile() «sendfile»
io.Copy(conn, file) // TCPConn.ReadFrom → sendfile(sock, file, &off, n) tới hết «sendfile»
`,
  },
  node: {
    file: 'send.ts',
    source: `// send.ts: ba cách gửi file ra sock (net.Socket) «top»
// Cách 1: read + write qua Buffer của app
const buf = Buffer.allocUnsafe(64 * 1024);
for (;;) {
  const { bytesRead } = await fh.read(buf, 0, buf.length); // read(): đĩa → page cache → buf «read»
  if (bytesRead === 0) break; «read»
  await new Promise((ok) => sock.write(buf.subarray(0, bytesRead), ok)); // write(): buf → socket buffer «write»
}

// Cách 2: mmap: Node không có sẵn, cần native addon (vd. mmap-io)
const p = mmap.map(size, mmap.PROT_READ, mmap.MAP_SHARED, fh.fd, 0); «mmap»
sock.write(p); // write(): page cache → socket buffer «mwrite»
// không có munmap tường minh: vùng được gỡ khi Buffer p bị GC thu hồi «munmap»

// Cách 3: Node KHÔNG có sendfile(): pipeline vẫn là read + write qua Buffer «sendfile»
await pipeline(createReadStream(path), sock); «sendfile»
// file tĩnh lớn: để nginx (sendfile on) đứng trước «sendfile»
`,
  },
  java: {
    file: 'Send.java',
    source: `// Send.java: ba cách gửi file (FileChannel file) ra SocketChannel sock «top»
// Cách 1: read + write qua buffer của app (direct, để JDK khỏi chép thêm)
ByteBuffer buf = ByteBuffer.allocateDirect(64 * 1024);
while (file.read(buf) > 0) { // read(): đĩa → page cache → buf «read»
    buf.flip();
    while (buf.hasRemaining()) sock.write(buf); // write(): buf → socket buffer «write»
    buf.clear();
}

// Cách 2: mmap + write (Java 22+: Arena gỡ ánh xạ khi đóng)
try (Arena arena = Arena.ofConfined()) {
    MemorySegment p = file.map(READ_ONLY, 0, size, arena); // mmap() «mmap»
    sock.write(p.asByteBuffer()); // write(): page cache → socket buffer «mwrite»
} // arena.close() → munmap() «munmap»

// Cách 3: transferTo: JDK gọi sendfile() trên Linux (Kafka dùng cách này) «sendfile»
for (long off = 0; off < size; ) «sendfile»
    off += file.transferTo(off, size - off, sock); // sendfile(sock, file, &off, n) «sendfile»
`,
  },
  csharp: {
    file: 'Send.cs',
    source: `// Send.cs: ba cách gửi file ra Socket sock «top»
// Cách 1: Read + Send qua buffer của app
var buf = new byte[64 * 1024];
int n;
while ((n = await file.ReadAsync(buf)) > 0) // read(): đĩa → page cache → buf «read»
    await sock.SendAsync(buf.AsMemory(0, n)); // write(): buf → socket buffer «write»

// Cách 2: mmap + Send
using var mmf = MemoryMappedFile.CreateFromFile(path, FileMode.Open, null, 0, MemoryMappedFileAccess.Read); «mmap»
using var view = mmf.CreateViewAccessor(0, size, MemoryMappedFileAccess.Read); // mmap() «mmap»
unsafe {
    byte* p = null;
    view.SafeMemoryMappedViewHandle.AcquirePointer(ref p);
    sock.Send(new ReadOnlySpan<byte>(p, (int)size)); // write(): page cache → socket buffer «mwrite»
    view.SafeMemoryMappedViewHandle.ReleasePointer();
} // Dispose view → munmap() «munmap»

// Cách 3: Socket.SendFile: .NET gọi sendfile() trên Linux «sendfile»
sock.SendFile(path); // sendfile(sock, file, &off, n) tới hết «sendfile»
`,
  },
  rust: {
    file: 'send.rs',
    source: `// send.rs: ba cách gửi file (File) ra sock (TcpStream) «top»
// Cách 1: read + write qua buffer của app
let mut buf = vec![0u8; 64 * 1024];
loop {
    let n = file.read(&mut buf)?; // read(): đĩa → page cache → buf «read»
    if n == 0 { break; } «read»
    sock.write_all(&buf[..n])?; // write(): buf → socket buffer → NIC «write»
}

// Cách 2: mmap + write (crate memmap2)
let p = unsafe { Mmap::map(&file)? }; // mmap(PROT_READ, MAP_SHARED) «mmap»
sock.write_all(&p)?; // write(): page cache → socket buffer «mwrite»
drop(p); // munmap() «munmap»

// Cách 3: io::copy File → TcpStream: std tự chọn sendfile() trên Linux «sendfile»
io::copy(&mut file, &mut sock)?; // sendfile(sock, file, &off, n) tới hết «sendfile»
`,
  },
};

const TLS: CodeFile['variants'] = {
  go: {
    file: 'tls.go',
    source: `// tls.go: TLS trong user space (crypto/tls): phải mang dữ liệu lên để mã hoá «top»
tlsConn := tls.Server(conn, cfg)
for {
	n, err := file.Read(buf) // read(): page cache → buf «read»
	if n > 0 {
		tlsConn.Write(buf[:n]) // mã hoá sang buffer khác rồi write() «sslwrite»
	}
	if err != nil {
		break
	}
}

// kTLS: crypto/tls chưa hỗ trợ; cần bản fork có kTLS hoặc tự làm như sau
tlsConn.Handshake() // handshake vẫn ở user space → có khoá phiên «handshake»
unix.SetsockoptString(fd, unix.SOL_TCP, unix.TCP_ULP, "tls") // bật ULP "tls" «ktls»
setTLSTx(fd, keys) // setsockopt(SOL_TLS, TLS_TX, &crypto_info): giao khoá cho kernel «ktls»
io.Copy(conn, file) // TCPConn thường → sendfile(); kernel mã hoá lúc gửi «ksendfile»
`,
  },
  node: {
    file: 'tls.ts',
    source: `// tls.ts: TLS trong user space (node:tls, OpenSSL): phải mang dữ liệu lên để mã hoá «top»
const tlsSock = new TLSSocket(sock, { isServer: true, secureContext });
for await (const chunk of createReadStream(path, { highWaterMark: 64 * 1024 })) { // read() «read»
  // OpenSSL mã hoá sang buffer khác rồi write() «sslwrite»
  if (!tlsSock.write(chunk)) await once(tlsSock, "drain"); «sslwrite»
}

// kTLS: node:tls chưa hỗ trợ (OpenSSL 3 có SSL_sendfile nhưng Node không dùng)
// handshake ở user space, khoá phiên nằm trong OpenSSL của Node «handshake»
// không có API JS cho setsockopt(TCP_ULP "tls") / setsockopt(SOL_TLS, TLS_TX) «ktls»
// → HTTPS file lớn: để nginx bật kTLS rồi sendfile(), kernel mã hoá lúc gửi «ksendfile»
`,
  },
  java: {
    file: 'Tls.java',
    source: `// Tls.java: TLS trong user space (JSSE): phải mang dữ liệu lên để mã hoá «top»
OutputStream out = sslSocket.getOutputStream();
try (InputStream in = Files.newInputStream(path)) {
    byte[] buf = new byte[64 * 1024];
    for (int n; (n = in.read(buf)) > 0; ) // read(): page cache → buf «read»
        out.write(buf, 0, n); // JSSE mã hoá sang buffer khác rồi write() «sslwrite»
}

// kTLS: JSSE chưa hỗ trợ; transferTo() lên SSLSocket không thành sendfile()
// handshake ở user space, khoá phiên nằm trong heap JVM «handshake»
// JDK không có API cho setsockopt(TCP_ULP "tls") / setsockopt(SOL_TLS, TLS_TX) «ktls»
// → HTTPS file lớn: để nginx bật kTLS rồi sendfile(), kernel mã hoá lúc gửi «ksendfile»
`,
  },
  csharp: {
    file: 'Tls.cs',
    source: `// Tls.cs: TLS trong user space (SslStream, OpenSSL): phải mang dữ liệu lên để mã hoá «top»
await using var ssl = new SslStream(new NetworkStream(sock));
await ssl.AuthenticateAsServerAsync(cert);
var buf = new byte[64 * 1024];
int n;
while ((n = await file.ReadAsync(buf)) > 0) // read(): page cache → buf «read»
    await ssl.WriteAsync(buf.AsMemory(0, n)); // mã hoá sang buffer khác rồi write() «sslwrite»

// kTLS: SslStream chưa hỗ trợ; Socket.SendFile qua SslStream không có
// handshake ở user space, khoá phiên nằm trong OpenSSL của .NET «handshake»
// .NET không có API cho setsockopt(TCP_ULP "tls") / setsockopt(SOL_TLS, TLS_TX) «ktls»
// → HTTPS file lớn: để nginx bật kTLS rồi sendfile(), kernel mã hoá lúc gửi «ksendfile»
`,
  },
  rust: {
    file: 'tls.rs',
    source: `// tls.rs: TLS trong user space (tokio-rustls): phải mang dữ liệu lên để mã hoá «top»
let mut tls = acceptor.accept(tcp).await?;
let mut buf = vec![0u8; 64 * 1024];
loop {
    let n = file.read(&mut buf).await?; // read(): page cache → buf «read»
    if n == 0 { break; }
    tls.write_all(&buf[..n]).await?; // rustls mã hoá sang buffer khác rồi write() «sslwrite»
}

// kTLS (crate ktls): handshake ở user space, sau đó giao khoá phiên cho kernel
let tls = acceptor.accept(ktls::CorkStream::new(tcp)).await?; // handshake → khoá phiên «handshake»
// setsockopt(TCP_ULP "tls") + setsockopt(SOL_TLS, TLS_TX, khoá) «ktls»
let sock = ktls::config_ktls_server(tls).await?; «ktls»
// socket giờ tự mã hoá: sendfile() thẳng từ file, kernel mã hoá lúc gửi «ksendfile»
unsafe { libc::sendfile(sock.as_raw_fd(), file.as_raw_fd(), ptr::null_mut(), size) }; «ksendfile»
`,
  },
};

const REAL_TXT = `# nginx.conf
http {
    sendfile           on;   # file tĩnh: dùng sendfile()
    tcp_nopush         on;   # gom header + đầu file thành gói đầy
    sendfile_max_chunk 2m;   # không để 1 kết nối chiếm worker quá lâu
    # HTTPS: sendfile chỉ thật sự zero-copy khi bật kTLS
    # ssl_conf_command Options KTLS;
}

// Kafka broker (Java): gửi log segment cho consumer
fileChannel.transferTo(position, count, socketChannel);  // → sendfile()
`;

/* ---------------- Mô phỏng ---------------- */

const DATA: PacketLayer = { text: '64 KB', tone: 'app' };
const CIPHER: PacketLayer = { text: '64 KB 🔒', tone: 'dns' };

function build(inputs: Record<string, unknown>) {
  const v = String(inputs.method ?? 'rw');
  const m: Method = (['rw', 'mmap', 'sendfile', 'tls', 'ktls'] as const).includes(v as Method) ? (v as Method) : 'rw';
  const r = recorder<S>({
    mode: 'user',
    call: 'chưa gọi gì',
    pkt: null,
    edges: [],
    cpu: 0,
    dma: 0,
    sw: 0,
    sys: 0,
    hold: ['disk'],
    mapped: false,
    keys: false,
  });
  const s = r.state;
  const edge = (from: Place, to: Place, kind: EKind) => {
    const n = s.edges.filter((e) => e.kind === 'cpu' || e.kind === 'dma' || e.kind === 'enc').length + 1;
    const circ = '①②③④⑤⑥'[n - 1] ?? String(n);
    const label = kind === 'dma' ? `${circ} DMA` : kind === 'cpu' ? `${circ} CPU chép` : kind === 'enc' ? `${circ} CPU mã hoá` : kind === 'desc' ? 'chỉ mô tả' : 'ánh xạ';
    s.edges.push({ from, to, kind, label });
    if (kind === 'cpu' || kind === 'enc') s.cpu += 1;
    if (kind === 'dma') s.dma += 1;
  };
  const enter = (call: string) => {
    s.mode = 'kernel';
    s.call = call;
    s.sw += 1;
    s.sys += 1;
  };
  const leave = (call: string) => {
    s.mode = 'user';
    s.call = call;
    s.sw += 1;
  };
  const at = (p: Place, layers: PacketLayer[] = [DATA], caption?: string) => {
    s.pkt = { key: 'data', at: p, layers, caption };
  };

  /* ---------- Phần chung ---------- */
  r.step({
    title: 'Gửi một file từ đĩa ra socket',
    note: (
      <>
        <p>
          Server cần gửi một file cho client: nginx trả ảnh tĩnh, Kafka broker trả một đoạn log cho consumer, server video trả một đoạn phim. App{' '}
          <b>không cần sửa</b> một byte nào, chỉ cần chuyển từ file sang socket. Mô phỏng theo dõi <b>một khối 64 KB</b>.
        </p>
        <p>
          Câu hỏi: dữ liệu bị <b>chép</b> bao nhiêu lần, CPU phải tự tay chép bao nhiêu lần, và CPU chuyển qua lại giữa user mode và kernel mode
          bao nhiêu lần?
        </p>
      </>
    ),
    code: m === 'tls' || m === 'ktls' ? 'tls:@top' : 'copy:@top',
    log: log.app('gửi file.mp4 (khối 64 KB) qua socket'),
  });

  r.step(
    {
      title: 'Ba tầng: user space, kernel, phần cứng',
      note: (
        <>
          <p>
            <b>Page cache</b>: kernel đọc file luôn qua một vùng RAM đệm này (trừ khi dùng <code>O_DIRECT</code>). File đọc lần hai thường đã nằm sẵn
            ở đây. <b>Socket buffer</b>: hàng chờ gửi của TCP (bài <a href="#/lesson/socket-buffer">Socket buffer</a>).
          </p>
          <p>
            <b>DMA</b> (Direct Memory Access): bộ điều khiển đĩa và card mạng tự chép giữa thiết bị và RAM, CPU chỉ ra lệnh và nhận ngắt khi xong. Bản
            chép DMA gần như không tốn CPU. Bản chép do <b>CPU</b> làm (<code>memcpy</code>, <code>copy_to_user</code>) thì tốn chu kỳ, băng thông bộ
            nhớ, và đẩy dữ liệu hữu ích ra khỏi cache.
          </p>
        </>
      ),
    },
    () => {
      at('disk');
    },
  );

  /* ---------- read + write (và TLS user space) ---------- */
  const readPart = (code: string) => {
    r.step(
      {
        title: 'read(): chuyển sang kernel mode (lần 1)',
        note: (
          <p>
            App gọi <code>read(file_fd, buf, 65536)</code>. Lệnh <code>syscall</code> đưa CPU vào kernel mode: một lần chuyển user → kernel (cất
            thanh ghi, đổi stack, các biện pháp chống Spectre/Meltdown). Xem bài <a href="#/lesson/syscall">System call</a>.
          </p>
        ),
        code,
        log: log.os('read(file_fd) → kernel mode'),
      },
      () => enter('read()'),
    );
    r.step(
      {
        title: '① DMA: đĩa → page cache',
        note: (
          <>
            <p>
              Khối này chưa có trong page cache, nên kernel ra lệnh cho bộ điều khiển đĩa. Đĩa dùng <b>DMA</b> ghi thẳng vào trang của page cache.
              Trong lúc chờ, thread ngủ (Blocked); xong thì có ngắt đánh thức.
            </p>
            <p className="muted">Nếu file đã nằm trong page cache (file nóng), bước này biến mất hoàn toàn.</p>
          </>
        ),
        code,
        log: log.os('page cache miss → DMA đĩa → page cache'),
      },
      () => {
        edge('disk', 'pc', 'dma');
        at('pc');
        s.hold = ['pc'];
      },
    );
    r.step(
      {
        title: '② CPU chép: page cache → buf của app',
        note: (
          <p>
            <code>copy_to_user</code>: <b>CPU</b> đọc từng cache line của trang page cache và ghi vào <code>buf</code> trong bộ nhớ của tiến trình. 64
            KB dữ liệu đi qua thanh ghi của CPU. Đây là bản chép tốn kém đầu tiên.
          </p>
        ),
        code,
        log: log.warn('copy_to_user: 64 KB (CPU)'),
      },
      () => {
        edge('pc', 'ubuf', 'cpu');
        at('ubuf');
        s.hold = ['pc', 'ubuf'];
      },
    );
    r.step(
      {
        title: 'read() trả về: về user mode (lần 2)',
        note: (
          <p>
            <code>read</code> trả 65536 và CPU về user mode. Giờ có <b>hai</b> bản của cùng một dữ liệu trong RAM: một trong page cache, một trong{' '}
            <code>buf</code>.
          </p>
        ),
        code,
        log: log.os('read = 65536 → user mode'),
      },
      () => leave('read() = 65536'),
    );
  };

  if (m === 'rw' || m === 'tls') {
    readPart(m === 'tls' ? 'tls:@read' : 'copy:@read');

    if (m === 'rw') {
      r.step(
        {
          title: 'App không làm gì với dữ liệu',
          note: (
            <p>
              Dữ liệu lên tới user space chỉ để <b>quay xuống ngay</b>. App không đọc, không sửa. Chuyến đi lên rồi xuống tồn tại chỉ vì API{' '}
              <code>read</code>/<code>write</code> làm việc với buffer của user.
            </p>
          ),
          code: 'copy:@read,@write',
        },
        () => {},
      );
    } else {
      r.step(
        {
          title: '③ CPU mã hoá: buf → buffer ciphertext',
          note: (
            <>
              <p>
                Thư viện TLS (OpenSSL, crypto/tls, JSSE, SslStream, rustls) mã hoá AES-GCM: CPU đọc 64 KB plaintext và ghi ra 64 KB ciphertext (cộng header và tag của bản ghi TLS, mỗi bản
                ghi tối đa 16 KB). Đây là một lượt CPU nữa qua toàn bộ dữ liệu. Với AES-NI, mã hoá nhanh (vài GB/s mỗi lõi) nhưng không miễn phí.
              </p>
              <p>
                Bước này <b>buộc</b> dữ liệu phải lên user space: khoá phiên TLS nằm trong bộ nhớ của thư viện TLS (trong tiến trình), kernel không biết.
              </p>
            </>
          ),
          code: 'tls:@sslwrite',
          log: log.warn('TLS lib: mã hoá 64 KB (CPU)'),
        },
        () => {
          edge('ubuf', 'ubuf2', 'enc');
          at('ubuf2', [CIPHER]);
          s.hold = ['pc', 'ubuf', 'ubuf2'];
        },
      );
    }

    r.step(
      {
        title: 'write(): lại vào kernel mode (lần 3)',
        note: (
          <p>
            App gọi <code>write(sock_fd, buf, n)</code>{m === 'tls' ? ' (bên trong thư viện TLS)' : ''}. Lại một lần chuyển user → kernel.
          </p>
        ),
        code: m === 'tls' ? 'tls:@sslwrite' : 'copy:@write',
        log: log.os('write(sock_fd) → kernel mode'),
      },
      () => enter('write()'),
    );
    r.step(
      {
        title: `${m === 'tls' ? '④' : '③'} CPU chép: buf → socket buffer`,
        note: (
          <p>
            <code>copy_from_user</code>: CPU chép {m === 'tls' ? 'ciphertext' : '64 KB'} từ bộ nhớ của app vào socket buffer của TCP. Kernel phải chép
            vì sau khi <code>write</code> trả về, app được phép ghi đè <code>buf</code> ngay, trong khi TCP còn cần giữ dữ liệu tới khi được ACK (để
            gửi lại nếu mất gói).
          </p>
        ),
        code: m === 'tls' ? 'tls:@sslwrite' : 'copy:@write',
        log: log.warn('copy_from_user: 64 KB (CPU)'),
      },
      () => {
        edge(m === 'tls' ? 'ubuf2' : 'ubuf', 'sock', 'cpu');
        at('sock', m === 'tls' ? [CIPHER] : [DATA]);
        s.hold = m === 'tls' ? ['pc', 'ubuf', 'ubuf2', 'sock'] : ['pc', 'ubuf', 'sock'];
      },
    );
    r.step(
      {
        title: 'write() trả về: về user mode (lần 4)',
        note: (
          <p>
            <code>write</code> trả về ngay khi dữ liệu đã nằm trong socket buffer, chưa cần ra tới dây mạng. App quay lại vòng lặp đọc khối tiếp theo.
          </p>
        ),
        code: m === 'tls' ? 'tls:@read,@sslwrite' : 'copy:@read,@write',
        log: log.os('write = 65536 → user mode'),
      },
      () => leave('write() = 65536'),
    );
    r.step(
      {
        title: `${m === 'tls' ? '⑤' : '④'} DMA: socket buffer → card mạng`,
        note: (
          <p>
            TCP cắt dữ liệu thành segment, gắn header, và driver đưa cho NIC. NIC dùng DMA đọc dữ liệu từ socket buffer và đẩy ra dây.{' '}
            {m === 'tls'
              ? 'Tổng cộng: 3 lượt CPU đi qua toàn bộ dữ liệu (chép lên, mã hoá, chép xuống) và 2 lượt DMA.'
              : 'Tổng cộng: 4 bản chép, trong đó 2 do CPU, và 4 lần chuyển user ⇄ kernel cho mỗi khối.'}
          </p>
        ),
        log: log.net('NIC: DMA từ socket buffer → dây mạng'),
      },
      () => {
        edge('sock', 'nic', 'dma');
        at('nic', m === 'tls' ? [CIPHER] : [DATA], 'ra mạng');
        s.hold = m === 'tls' ? ['pc', 'ubuf', 'ubuf2', 'nic'] : ['pc', 'ubuf', 'nic'];
      },
    );

    if (m === 'rw') {
      r.step(
        {
          title: 'Lặp lại cho mỗi khối 64 KB',
          note: (
            <p>
              File 1 GB = 16.384 vòng lặp = 32.768 syscall và 2 GB dữ liệu đi qua CPU. Buffer lớn hơn giảm số syscall, nhưng không giảm số byte CPU
              phải chép.
            </p>
          ),
          code: 'copy:@read,@write',
          log: log.app('1 GB: 32.768 syscall, CPU chép 2 GB'),
        },
        () => {},
      );
      r.step(
        {
          title: 'strace và perf nhìn thấy gì',
          note: (
            <>
              <pre>
                <code>{`$ strace -c -e trace=read,write ./server
 calls  syscall
 16384  read
 16384  write

$ perf top
  23%  [kernel] copy_user_enhanced_fast_string`}</code>
              </pre>
              <p>
                Hàm chép bộ nhớ của kernel đứng đầu <code>perf top</code> là dấu hiệu kinh điển của server đang tốn CPU cho việc chuyển dữ liệu, không
                phải xử lý nó.
              </p>
            </>
          ),
          code: 'copy:@read,@write',
        },
        () => {},
      );
      r.step(
        {
          title: 'Vì sao đáng lo: CPU, băng thông bộ nhớ, cache',
          note: (
            <p>
              Ở 10–100 Gbps, CPU chép dữ liệu thành nút cổ chai trước khi đĩa hay mạng đầy. Mỗi byte đi qua bus bộ nhớ nhiều lần (đọc page cache, ghi{' '}
              <code>buf</code>, đọc <code>buf</code>, ghi socket buffer), và dữ liệu "chảy qua" này đẩy những thứ thật sự hữu ích (code, dữ liệu của
              request khác) ra khỏi cache L1/L2/L3.
            </p>
          ),
        },
        () => {},
      );
    } else {
      r.step(
        {
          title: 'Vì sao TLS phá zero-copy',
          note: (
            <>
              <p>
                Muốn dùng <code>sendfile</code>, kernel phải tự gửi được dữ liệu mà không cần app. Nhưng dữ liệu trên dây phải là ciphertext, và{' '}
                <b>chỉ user space có khoá</b>. Vì vậy mọi server HTTPS cổ điển phải đưa dữ liệu lên user space, mã hoá, rồi đưa xuống: nginx với SSL
                mặc định bỏ qua <code>sendfile</code> và dùng read + SSL_write.
              </p>
              <p>
                Đây là lý do chi phí HTTPS cho file lớn từng được tính bằng số lõi CPU. Lối thoát là <b>kTLS</b>: chọn method kTLS trong Inputs.
              </p>
            </>
          ),
          code: 'tls:@top,@read,@sslwrite',
        },
        () => {},
      );
      r.step(
        {
          title: 'Mã hoá cũng là một lần "đọc + ghi" toàn bộ dữ liệu',
          note: (
            <p>
              Bất kỳ biến đổi nào trên dữ liệu (nén gzip, thêm watermark, render template, đổi định dạng) đều cần CPU đọc mọi byte. Zero-copy chỉ áp
              dụng khi dữ liệu đi <b>nguyên vẹn</b> từ file ra socket. Đó cũng là lý do CDN và nginx thích nén trước (<code>gzip_static</code>) thay vì
              nén mỗi request.
            </p>
          ),
        },
        () => {},
      );
    }
  }

  /* ---------- mmap + write ---------- */
  if (m === 'mmap') {
    r.step(
      {
        title: 'mmap(): ánh xạ page cache vào không gian địa chỉ của app',
        note: (
          <p>
            <code>mmap(…, MAP_SHARED, file_fd, 0)</code> không đọc gì cả. Kernel chỉ tạo một vùng địa chỉ ảo trong tiến trình và ghi nhớ: "vùng này
            tương ứng với file đó". Hai lần chuyển mode (vào và ra), không chép byte nào. Xem <a href="#/lesson/virtual-memory">Bộ nhớ ảo</a>.{' '}
            <span className="muted">
              Go <code>syscall.Mmap</code>, Java <code>FileChannel.map</code>, C# <code>MemoryMappedFile</code>, Rust <code>memmap2</code> đều gọi
              đúng syscall này; Node cần native addon.
            </span>
          </p>
        ),
        code: 'copy:@mmap',
        log: log.os('mmap(file) → vùng ảo, chưa nạp gì'),
      },
      () => {
        enter('mmap()');
        leave('mmap() = 0x7f…');
        s.mapped = true;
        s.edges.push({ from: 'ubuf', to: 'pc', kind: 'map', label: 'ánh xạ' });
      },
    );
    r.step(
      {
        title: 'write(sock, p, size): vào kernel (lần 3)',
        note: (
          <p>
            App đưa thẳng con trỏ <code>p</code> (vùng mmap) cho <code>write</code>. Không có <code>buf</code> riêng nào: app chưa từng chạm vào dữ
            liệu.
          </p>
        ),
        code: 'copy:@mwrite',
        log: log.os('write(sock_fd, p) → kernel mode'),
      },
      () => enter('write()'),
    );
    r.step(
      {
        title: 'Page fault → ① DMA: đĩa → page cache',
        note: (
          <p>
            Kernel bắt đầu chép từ địa chỉ <code>p</code> và chạm vào một trang chưa có trong RAM: <b>page fault</b>. Trình xử lý fault thấy đây là
            trang của file, nạp nó bằng DMA vào page cache rồi gắn vào bảng trang của app. Trang đó giờ vừa thuộc page cache, vừa hiện ra trong không
            gian địa chỉ của app: <b>cùng một trang vật lý</b>, không chép.
          </p>
        ),
        code: 'copy:@mwrite',
        log: log.os('page fault → DMA đĩa → page cache (dùng chung)'),
      },
      () => {
        edge('disk', 'pc', 'dma');
        at('pc');
        s.hold = ['pc'];
      },
    );
    r.step(
      {
        title: '② CPU chép: page cache → socket buffer',
        note: (
          <p>
            Bản chép lên user space đã biến mất, nhưng bản chép vào socket buffer thì <b>vẫn còn</b>: <code>write</code> có ngữ nghĩa "chép buffer
            của bạn", và TCP cần dữ liệu của riêng nó để gửi lại khi mất gói.
          </p>
        ),
        code: 'copy:@mwrite',
        log: log.warn('copy: page cache → socket buffer (CPU)'),
      },
      () => {
        edge('pc', 'sock', 'cpu');
        at('sock');
        s.hold = ['pc', 'sock'];
      },
    );
    r.step(
      {
        title: 'write() trả về (lần 4)',
        note: <p>Về user mode. Vẫn 4 lần chuyển mode như read + write (2 cho mmap, 2 cho write), nhưng chỉ còn 1 bản chép bằng CPU.</p>,
        code: 'copy:@mwrite',
        log: log.os('write → user mode'),
      },
      () => leave('write() = size'),
    );
    r.step(
      {
        title: '③ DMA: socket buffer → card mạng',
        note: <p>Như mọi cách khác, NIC tự lấy dữ liệu bằng DMA. Tổng: 3 bản chép (1 CPU, 2 DMA), 4 lần chuyển mode.</p>,
        log: log.net('NIC: DMA → dây mạng'),
      },
      () => {
        edge('sock', 'nic', 'dma');
        at('nic', [DATA], 'ra mạng');
        s.hold = ['pc', 'nic'];
      },
    );
    r.step(
      {
        title: 'Lợi thế thật của mmap: đọc ngẫu nhiên, không buffer riêng',
        note: (
          <p>
            Cái lợi lớn của mmap không phải là gửi file tuần tự, mà là app <b>đọc trực tiếp</b> file như một mảng trong RAM: không syscall cho mỗi lần
            đọc, không buffer riêng, nhiều tiến trình dùng chung một bản. Database và index hay dùng: LMDB, file index của Kafka (<code>.index</code>,{' '}
            <code>.timeindex</code>), SQLite (tuỳ chọn), Lucene/Elasticsearch.
          </p>
        ),
        code: 'copy:@mmap',
      },
      () => {},
    );
    r.step(
      {
        title: 'Cái giá của mmap',
        note: (
          <ul>
            <li>
              Mỗi trang chạm lần đầu là một page fault (vài µs). Đọc tuần tự file lớn qua mmap có thể <b>chậm hơn</b> read với buffer lớn.
            </li>
            <li>
              <code>munmap</code> phải xoá mục TLB trên mọi lõi đang chạy thread của tiến trình (TLB shootdown).
            </li>
            <li>
              Tiến trình khác cắt ngắn file (<code>truncate</code>) trong lúc bạn đang đọc: chạm vào trang không còn tồn tại → <b>SIGBUS</b>, tiến trình
              chết.
            </li>
            <li>Lỗi I/O biến thành signal thay vì mã lỗi trả về, khó xử lý gọn.</li>
          </ul>
        ),
        code: 'copy:@munmap',
      },
      () => {},
    );
    r.step(
      {
        title: 'munmap(): gỡ ánh xạ',
        note: <p>Gỡ vùng ảo khỏi tiến trình. Trang vẫn ở lại page cache cho lần đọc sau (của bất kỳ tiến trình nào).</p>,
        code: 'copy:@munmap',
        log: log.os('munmap'),
      },
      () => {
        s.mapped = false;
        s.edges = s.edges.filter((e) => e.kind !== 'map');
        enter('munmap()');
        leave('munmap() = 0');
      },
    );
  }

  /* ---------- sendfile ---------- */
  if (m === 'sendfile') {
    r.step(
      {
        title: 'sendfile(): một syscall, vào kernel (lần 1)',
        note: (
          <p>
            <code>sendfile(sock_fd, file_fd, &amp;off, n)</code> nói với kernel: "gửi n byte của file này ra socket kia". Không có buffer nào của app
            tham gia. Một lần vào kernel cho cả khối (có thể rất lớn).{' '}
            <span className="muted">
              Bạn không gọi thẳng: Go <code>io.Copy</code>, Java <code>transferTo</code>, C# <code>SendFile</code>, Rust <code>io::copy</code> gọi
              hộ. Node không có sendfile, <code>pipeline</code> vẫn đi đường read + write.
            </span>
          </p>
        ),
        code: 'copy:@sendfile',
        log: log.os('sendfile(sock_fd, file_fd) → kernel mode'),
      },
      () => enter('sendfile()'),
    );
    r.step(
      {
        title: '① DMA: đĩa → page cache',
        note: <p>Giống mọi cách khác: nếu chưa có trong page cache, đĩa nạp bằng DMA. File nóng thì bỏ qua bước này.</p>,
        code: 'copy:@sendfile',
        log: log.os('DMA đĩa → page cache'),
      },
      () => {
        edge('disk', 'pc', 'dma');
        at('pc');
        s.hold = ['pc'];
      },
    );
    r.step(
      {
        title: 'Socket buffer chỉ nhận "mô tả", không nhận dữ liệu',
        note: (
          <>
            <p>
              Với card mạng hỗ trợ <b>scatter-gather DMA</b> (gần như mọi NIC hiện đại), kernel không chép dữ liệu vào socket buffer. Nó chỉ thêm vào
              hàng gửi các <b>mô tả</b>: "trang số X của page cache, từ offset Y, dài Z", và tăng số tham chiếu của trang để nó không bị giải phóng
              khi còn chờ gửi.
            </p>
            <p className="muted">
              Linux cài đặt sendfile bằng splice qua một pipe nội bộ; header TCP vẫn được tạo riêng. Không có hỗ trợ scatter-gather hoặc checksum
              offload thì kernel quay về chép bằng CPU như mmap.
            </p>
          </>
        ),
        code: 'copy:@sendfile',
        log: log.os('socket buffer += {page, offset, len}'),
      },
      () => {
        s.edges.push({ from: 'pc', to: 'sock', kind: 'desc', label: 'chỉ mô tả' });
        at('pc', [DATA], 'vẫn ở page cache');
      },
    );
    r.step(
      {
        title: '② DMA gather: card mạng đọc thẳng từ page cache',
        note: (
          <p>
            NIC đọc header từ socket buffer và payload <b>trực tiếp từ các trang page cache</b>, ghép lại thành gói tin ngay trên card. Dữ liệu không
            bao giờ đi qua thanh ghi của CPU.
          </p>
        ),
        log: log.net('NIC: DMA gather từ page cache → dây mạng'),
      },
      () => {
        edge('pc', 'nic', 'dma');
        at('nic', [DATA], 'ra mạng');
        s.hold = ['pc', 'nic'];
      },
    );
    r.step(
      {
        title: 'sendfile() trả về (lần 2)',
        note: (
          <p>
            Tổng: <b>0 bản chép bằng CPU</b>, 2 bản DMA, <b>2</b> lần chuyển mode. "Zero-copy" nghĩa là <i>CPU không chép</i>; DMA thì vẫn phải có, vì
            dữ liệu đúng là phải đi từ đĩa vào RAM rồi ra card mạng.
          </p>
        ),
        code: 'copy:@sendfile',
        log: log.ok('sendfile = n: 0 CPU copy'),
      },
      () => leave('sendfile() = 65536'),
    );
    r.step(
      {
        title: 'File nóng: không cả DMA từ đĩa',
        note: (
          <p>
            Consumer Kafka đọc gần đuôi log, thứ vừa được producer ghi: dữ liệu vẫn nằm trong page cache. Khi đó broker gửi dữ liệu mà{' '}
            <b>không đụng tới đĩa</b> và <b>không chép bằng CPU</b>. Đó là lý do Kafka không tự làm cache trong heap JVM mà dựa vào page cache của OS.
          </p>
        ),
      },
      () => {},
    );
    r.step(
      {
        title: 'Cái giá: app không thấy dữ liệu',
        note: (
          <p>
            Vì dữ liệu không lên user space, app <b>không sửa được gì</b>: không nén, không mã hoá, không chèn nội dung. Kafka thiết kế định dạng trên
            đĩa giống hệt định dạng trên dây (batch đã nén sẵn từ producer) chính để broker có thể dùng sendfile. Muốn TLS thì cần kTLS.
          </p>
        ),
      },
      () => {},
    );
    r.step(
      {
        title: 'Trong thực tế: nginx, Kafka, Java, Node',
        note: (
          <ul>
            <li>
              nginx: <code>sendfile on;</code> cho file tĩnh, kèm <code>tcp_nopush on;</code>.
            </li>
            <li>
              Java: <code>FileChannel.transferTo()</code> gọi sendfile trên Linux. Kafka broker dùng nó để phục vụ consumer.
            </li>
            <li>
              Go: <code>io.Copy(tcpConn, file)</code> tự dùng sendfile (qua <code>ReaderFrom</code>).
            </li>
            <li>
              .NET: <code>Socket.SendFile()</code> gọi sendfile. Rust: <code>std::io::copy</code> từ <code>File</code> sang socket tự chọn
              sendfile/splice trên Linux.
            </li>
            <li>
              Node.js: <code>fs.createReadStream().pipe(res)</code> <b>không</b> dùng sendfile; dữ liệu đi qua buffer của JS. Phục vụ file tĩnh lớn
              nên để nginx/CDN đứng trước.
            </li>
          </ul>
        ),
        code: 'real.txt:1-11',
      },
      () => {},
    );
    r.step(
      {
        title: 'strace nhìn thấy gì',
        note: (
          <>
            <pre>
              <code>{`$ strace -e trace=sendfile,read,write -p <nginx worker>
sendfile(12, 15, [0] => [1048576], 1048576) = 1048576
sendfile(12, 15, [1048576] => [2097152], 1048576) = 1048576`}</code>
            </pre>
            <p>Hai syscall cho 2 MB, so với 64 cặp read/write khi dùng buffer 32 KB.</p>
          </>
        ),
        code: 'real.txt:3',
      },
      () => {},
    );
  }

  /* ---------- kTLS ---------- */
  if (m === 'ktls') {
    r.step(
      {
        title: 'Handshake TLS vẫn ở user space',
        note: (
          <p>
            Phần phức tạp của TLS (chứng chỉ, trao đổi khoá, bài <a href="#/lesson/tls-handshake">TLS handshake</a>) vẫn do thư viện TLS làm ở user space
            (OpenSSL trong nginx, rustls…). Kết quả là một bộ <b>khoá phiên</b> đối xứng (AES-GCM) cùng số thứ tự bản ghi.
          </p>
        ),
        code: 'tls:@handshake',
        log: log.app('TLS lib: handshake xong, có khoá phiên'),
      },
      () => {},
    );
    r.step(
      {
        title: 'setsockopt(TLS_TX): giao khoá cho kernel',
        note: (
          <>
            <p>
              App bật ULP "tls" trên socket và đưa khoá phiên cho kernel. Từ giờ, mọi byte ghi vào socket này sẽ được <b>kernel</b> đóng gói thành
              bản ghi TLS và mã hoá. Với OpenSSL 3 + Linux 4.13+, chỉ cần bật tuỳ chọn KTLS; <code>SSL_sendfile</code> lo phần còn lại.
            </p>
            <p className="muted">
              Trong năm runtime ở đây, chỉ Rust làm gọn được (crate <code>ktls</code> + rustls). Thư viện TLS chuẩn của Go, Node, Java, .NET chưa
              hỗ trợ kTLS, nên HTTPS cho file lớn thường để nginx (bật kTLS) phục vụ.
            </p>
          </>
        ),
        code: 'tls:@ktls',
        log: log.os('setsockopt(SOL_TLS, TLS_TX, khoá)'),
      },
      () => {
        enter('setsockopt()');
        leave('setsockopt() = 0');
        s.keys = true;
      },
    );
    r.step(
      {
        title: 'sendfile(): vào kernel (lần 3)',
        note: <p>Giờ sendfile dùng được trên kết nối TLS. Một syscall cho cả khối.</p>,
        code: 'tls:@ksendfile',
        log: log.os('sendfile → kernel mode'),
      },
      () => enter('sendfile()'),
    );
    r.step(
      {
        title: '① DMA: đĩa → page cache',
        note: <p>Như mọi khi: nạp vào page cache nếu chưa có.</p>,
        code: 'tls:@ksendfile',
        log: log.os('DMA đĩa → page cache'),
      },
      () => {
        edge('disk', 'pc', 'dma');
        at('pc');
        s.hold = ['pc'];
      },
    );
    r.step(
      {
        title: '② Kernel mã hoá: page cache → socket buffer',
        note: (
          <>
            <p>
              Kernel đọc plaintext từ page cache, mã hoá bằng khoá phiên, ghi ciphertext vào socket buffer. Vẫn có <b>một lượt CPU</b> qua dữ liệu (mã
              hoá thì không tránh được), nhưng không còn chuyến lên user space và xuống lại.
            </p>
            <p className="muted">
              Card mạng có <b>TLS offload</b> (ví dụ NVIDIA/Mellanox ConnectX-6 Dx) còn làm được việc mã hoá ngay trên card: khi đó CPU không chạm vào
              dữ liệu lần nào.
            </p>
          </>
        ),
        code: 'tls:@ksendfile',
        log: log.warn('kTLS: mã hoá 64 KB trong kernel (CPU)'),
      },
      () => {
        edge('pc', 'sock', 'enc');
        at('sock', [CIPHER]);
        s.hold = ['pc', 'sock'];
      },
    );
    r.step(
      {
        title: '③ DMA: socket buffer → card mạng',
        note: <p>NIC gửi ciphertext đi bằng DMA.</p>,
        log: log.net('NIC: DMA → dây mạng'),
      },
      () => {
        edge('sock', 'nic', 'dma');
        at('nic', [CIPHER], 'ra mạng');
        s.hold = ['pc', 'nic'];
      },
    );
    r.step(
      {
        title: 'sendfile() trả về (lần 4)',
        note: (
          <p>
            Mỗi khối sau chỉ tốn 1 syscall và 1 lượt CPU (mã hoá), so với 2 syscall và 3 lượt CPU của TLS ở user space. Netflix công bố phục vụ hàng
            trăm Gbps video HTTPS trên một máy nhờ sendfile + kTLS (trên FreeBSD).
          </p>
        ),
        code: 'tls:@ksendfile',
        log: log.ok('sendfile = n qua TLS'),
      },
      () => leave('sendfile() = 65536'),
    );
    r.step(
      {
        title: 'Giới hạn của kTLS',
        note: (
          <ul>
            <li>Chỉ một số cipher (AES-GCM 128/256, ChaCha20-Poly1305 trên kernel mới), TLS 1.2/1.3.</li>
            <li>Cần kernel có module tls, OpenSSL build với ktls, nginx 1.21.4+ với <code>ssl_conf_command Options KTLS;</code>.</li>
            <li>Lỗi hoặc thông điệp điều khiển TLS (alert, key update) phải được xử lý cẩn thận giữa kernel và thư viện.</li>
          </ul>
        ),
        code: 'real.txt:6-7',
      },
      () => {},
    );
    r.step(
      {
        title: 'Khi nào đáng bật',
        note: (
          <p>
            Khi server gửi nhiều file lớn qua HTTPS và CPU là giới hạn: CDN, video, tải file, object storage. Với API JSON nhỏ, chi phí chủ yếu nằm ở
            logic và serialize, kTLS gần như không đổi gì.
          </p>
        ),
      },
      () => {},
    );
  }

  /* ---------- So sánh chung ---------- */
  if (m === 'mmap' || m === 'ktls') {
    r.step({
      title: 'Lần gửi thứ hai: file đã nằm trong page cache',
      note: (
        <p>
          Client khác xin cùng file. Lần này trang đã có trong page cache nên không có DMA từ đĩa: {m === 'mmap' ? 'không page fault nạp từ đĩa (chỉ fault nhẹ để gắn trang vào bảng trang), còn lại 1 lượt CPU chép vào socket buffer' : 'chỉ còn lượt mã hoá của kernel và DMA ra card mạng'}. Page cache dùng chung cho mọi
          tiến trình, nên file "nóng" được phục vụ gần như hoàn toàn từ RAM.
        </p>
      ),
    });
  }
  if (m === 'sendfile') {
    r.step({
      title: 'Họ hàng: splice() cho proxy socket → socket',
      note: (
        <p>
          sendfile cần đầu vào là file. Proxy chuyển dữ liệu giữa hai socket dùng <code>splice</code>: socket vào → pipe → socket ra, kernel chỉ chuyển
          tham chiếu trang qua pipe chứ không chép vào user space. HAProxy dùng cách này cho kết nối TCP thuần.
        </p>
      ),
    });
  }
  if (m !== 'rw') {
    const vs: Record<Exclude<Method, 'rw'>, string> = {
      mmap: 'bớt 1 bản chép bằng CPU (không còn buffer của app), số lần chuyển mode như cũ',
      sendfile: 'bớt cả 2 bản chép bằng CPU và một nửa số lần chuyển mode',
      tls: 'thêm 1 lượt CPU để mã hoá, còn lại giống hệt read + write',
      ktls: 'so với TLS ở user space: bớt 2 bản chép bằng CPU và một nửa số lần chuyển mode; chỉ còn lượt mã hoá',
    };
    r.step({
      title: 'So với read() + write()',
      note: (
        <p>
          Với mỗi khối, cách này {vs[m]}. Bảng bên phải tóm tắt cả năm cách. Lợi ích chỉ thấy rõ khi dữ liệu lớn và CPU là giới hạn: với một file 4
          KB, chi phí của syscall, TCP và mạng lấn át hết.
        </p>
      ),
    });
  }
  if (m !== 'rw' && m !== 'tls') {
    r.step({
      title: 'Cả file 1 GB',
      note: (
        <p>
          {m === 'mmap'
            ? 'Một mmap, một (hoặc vài) write lớn, 262.144 page fault (trang 4 KB) và 1 GB CPU chép. Ít syscall hơn read/write, nhưng page fault không miễn phí: huge page hoặc madvise(MADV_SEQUENTIAL) giúp giảm.'
            : 'Vài sendfile lớn (nginx chia theo sendfile_max_chunk để một kết nối không chiếm worker quá lâu), 0 byte đi qua CPU' +
              (m === 'ktls' ? ' ngoài lượt mã hoá.' : '. CPU gần như chỉ lo TCP và ngắt.')}
        </p>
      ),
    });
  }

  /* ---------- Kết ---------- */
  const summary: Record<Method, string> = {
    rw: '4 bản chép (2 CPU, 2 DMA), 4 lần chuyển mode mỗi khối.',
    mmap: '3 bản chép (1 CPU, 2 DMA), 4 lần chuyển mode; lợi thật nằm ở truy cập ngẫu nhiên.',
    sendfile: '2 bản chép đều bằng DMA, 0 CPU, 2 lần chuyển mode; dữ liệu không rời kernel.',
    tls: '3 lượt CPU (chép lên, mã hoá, chép xuống), 2 DMA, 4 lần chuyển mode: TLS buộc dữ liệu lên user space.',
    ktls: '1 lượt CPU (mã hoá trong kernel), 2 DMA, 2 lần chuyển mode mỗi khối sau handshake.',
  };
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            <b>{summary[m]}</b>
          </p>
          <p>
            Zero-copy = để dữ liệu đi từ page cache ra card mạng mà CPU không phải chép, nhờ <code>sendfile</code>/<code>splice</code> và DMA
            scatter-gather. Điều kiện: app không cần thay đổi dữ liệu, và nếu có TLS thì kernel (kTLS) hoặc NIC phải là nơi mã hoá.
          </p>
          <p>Đổi Inputs để so sánh các cách: bảng bên phải tóm tắt cả năm.</p>
        </>
      ),
      log: log.ok(`CPU chép: ${s.cpu} · DMA: ${s.dma} · chuyển mode: ${s.sw}`),
    },
    () => {
      s.call = 'xong';
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const BOX: Record<Place, { x: number; y: number; w: number; h: number }> = {
  ubuf: { x: 150, y: 84, w: 170, h: 72 },
  ubuf2: { x: 400, y: 84, w: 170, h: 72 },
  pc: { x: 40, y: 224, w: 220, h: 128 },
  sock: { x: 440, y: 224, w: 220, h: 128 },
  disk: { x: 40, y: 418, w: 220, h: 96 },
  nic: { x: 440, y: 418, w: 220, h: 96 },
};

function pktPos(p: Place): [number, number] {
  const b = BOX[p];
  return [b.x + b.w / 2, b.y + b.h - 22];
}

const EDGE_PTS: Record<string, [[number, number], [number, number], number]> = {
  'disk-pc': [[150, 418], [150, 352], 0],
  'pc-ubuf': [[200, 224], [235, 156], 0],
  'ubuf-ubuf2': [[320, 120], [400, 120], 0],
  'ubuf-sock': [[320, 150], [520, 224], 0],
  'ubuf2-sock': [[485, 156], [550, 224], 0],
  'sock-nic': [[550, 352], [550, 418], 0],
  'pc-sock': [[260, 288], [440, 288], 0],
  'pc-nic': [[240, 352], [470, 418], 0],
  'ubuf-pc': [[180, 156], [120, 224], 0],
};

const EDGE_TONE: Record<EKind, Tone> = { cpu: 'danger', dma: 'hw', desc: 'kernel', map: 'dns', enc: 'danger' };

const TABLE: { m: Method; name: string; cpu: string; dma: string; sw: string }[] = [
  { m: 'rw', name: 'read+write', cpu: '2', dma: '2', sw: '4' },
  { m: 'mmap', name: 'mmap+write', cpu: '1', dma: '2', sw: '4' },
  { m: 'sendfile', name: 'sendfile', cpu: '0', dma: '2', sw: '2' },
  { m: 'tls', name: 'TLS user', cpu: '3', dma: '2', sw: '4' },
  { m: 'ktls', name: 'sendfile+kTLS', cpu: '1', dma: '2', sw: '2' },
];

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const m = String(inputs.method ?? 'rw') as Method;
  const userOn = s.mode === 'user';
  const showU2 = m === 'tls';
  const usesUbuf = m === 'rw' || m === 'tls' || m === 'mmap';
  const has = (p: Place) => s.hold.includes(p);

  return (
    <Stage label="Zero-copy: read/write, mmap, sendfile, kTLS">
      {/* User space */}
      <Box x={20} y={40} w={660} h={124} title="User space" sub="tiến trình server" tone="app" active={userOn && s.call !== 'chưa gọi gì'} dim={!userOn} />
      {usesUbuf ? (
        <Box
          x={BOX.ubuf.x}
          y={BOX.ubuf.y}
          w={BOX.ubuf.w}
          h={BOX.ubuf.h}
          title={m === 'mmap' ? 'vùng mmap' : 'buf (plaintext)'}
          sub={m === 'mmap' ? (s.mapped ? 'trỏ vào page cache' : 'chưa ánh xạ') : '64 KB của app'}
          tone="app"
          active={has('ubuf')}
          dashed={m === 'mmap'}
        />
      ) : (
        <Label x={160} y={126} size={14} tone="muted">
          (không có buffer nào của app tham gia)
        </Label>
      )}
      {showU2 && (
        <Box x={BOX.ubuf2.x} y={BOX.ubuf2.y} w={BOX.ubuf2.w} h={BOX.ubuf2.h} title="buf TLS" sub="ciphertext" tone="dns" active={has('ubuf2')} />
      )}
      {m === 'ktls' && (
        <Pill x={470} y={60} text={s.keys ? 'khoá phiên → kernel' : 'app giữ khoá'} tone="dns" solid={s.keys} />
      )}

      <line x1={20} x2={680} y1={176} y2={176} style={{ stroke: 'var(--c-danger)', strokeWidth: 1.5, strokeDasharray: '7 5' }} />
      <Label x={676} y={194} anchor="end" size={12} tone="danger">
        ▲ user · ▼ kernel
      </Label>

      {/* Kernel */}
      <Box x={20} y={184} w={660} h={180} title="Kernel" tone="kernel" active={!userOn} dim={userOn && s.call === 'chưa gọi gì'} />
      <Box x={BOX.pc.x} y={BOX.pc.y} w={BOX.pc.w} h={BOX.pc.h} title="Page cache" sub="trang của file trong RAM" tone="kernel" active={has('pc')} />
      <Box
        x={BOX.sock.x}
        y={BOX.sock.y}
        w={BOX.sock.w}
        h={BOX.sock.h}
        title="Socket buffer"
        sub={m === 'sendfile' ? 'header + mô tả trang' : 'hàng chờ gửi TCP'}
        tone="kernel"
        active={has('sock')}
      />
      {m === 'ktls' && s.keys && (
        <Label x={350} y={330} anchor="middle" size={12} tone="dns">
          kTLS: kernel có khoá
        </Label>
      )}

      {/* Phần cứng */}
      <Box x={20} y={378} w={660} h={146} title="Phần cứng" tone="hw" />
      <Box x={BOX.disk.x} y={BOX.disk.y} w={BOX.disk.w} h={BOX.disk.h} title="Đĩa (SSD)" sub="file.mp4" tone="hw" active={has('disk')} />
      <Box x={BOX.nic.x} y={BOX.nic.y} w={BOX.nic.w} h={BOX.nic.h} title="Card mạng" sub="scatter-gather DMA" tone="net" active={has('nic')} />

      {/* Các lần chép */}
      {s.edges.map((e, i) => {
        const pts = EDGE_PTS[`${e.from}-${e.to}`];
        if (!pts) return null;
        return (
          <Wire
            key={i}
            from={pts[0]}
            to={pts[1]}
            tone={EDGE_TONE[e.kind]}
            arrow="end"
            dashed={e.kind === 'desc' || e.kind === 'map'}
            active={i === s.edges.length - 1}
            label={e.label}
            bend={pts[2]}
          />
        );
      })}

      {s.pkt && <Packet key={s.pkt.key} x={pktPos(s.pkt.at)[0]} y={pktPos(s.pkt.at)[1]} layers={s.pkt.layers} caption={s.pkt.caption} />}

      {/* Bộ đếm */}
      <Box x={700} y={40} w={240} h={184} title="Bộ đếm (1 khối)" sub={`đang: ${s.call}`} tone="muted" />
      <Pill x={924} y={48} anchor="middle" text={userOn ? 'USER' : 'KERNEL'} tone={userOn ? 'app' : 'kernel'} solid />
      <Label x={714} y={124} size={15} tone="danger" weight={700}>
        CPU chép / mã hoá: {s.cpu}
      </Label>
      <Label x={714} y={152} size={15} tone="hw" weight={700}>
        DMA chép: {s.dma}
      </Label>
      <Label x={714} y={180} size={15} tone="kernel" weight={700}>
        chuyển user ⇄ kernel: {s.sw}
      </Label>
      <Label x={714} y={206} size={13} tone="muted">
        syscall: {s.sys}
      </Label>

      <Html x={700} y={238} w={240} h={286}>
        <MiniTable
          title="Mỗi khối: CPU chép · DMA · ⇄ chuyển mode"
          tone="muted"
          head={['cách', 'CPU', 'DMA', '⇄']}
          rows={TABLE.map((t) => [t.name, t.cpu, t.dma, t.sw])}
          highlight={[TABLE.findIndex((t) => t.m === m)]}
        />
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vấn đề: chép dữ liệu mà không dùng tới nó</h2>
      <p>
        Rất nhiều server dành phần lớn thời gian để <b>chuyển</b> dữ liệu chứ không xử lý nó: web server trả file tĩnh, CDN, Kafka broker, object
        storage, proxy. Với cách viết tự nhiên (<code>read</code> rồi <code>write</code>), mỗi byte đi lên user space rồi quay xuống kernel, CPU chép
        hai lần, và có bốn lần chuyển giữa user mode và kernel mode cho mỗi khối. Ở tốc độ 10–100 Gbps, chừng đó việc chép đủ để CPU thành nút cổ chai.
      </p>

      <h2>So sánh các cách</h2>
      <table>
        <thead>
          <tr>
            <th>Cách</th>
            <th>CPU chép</th>
            <th>DMA</th>
            <th>Chuyển mode</th>
            <th>Ghi chú</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>read + write</td>
            <td>2</td>
            <td>2</td>
            <td>4</td>
            <td>Đơn giản, app thấy và sửa được dữ liệu</td>
          </tr>
          <tr>
            <td>mmap + write</td>
            <td>1</td>
            <td>2</td>
            <td>4 (+ page fault)</td>
            <td>Hợp với đọc ngẫu nhiên; rủi ro SIGBUS</td>
          </tr>
          <tr>
            <td>sendfile / splice</td>
            <td>0 (cần NIC scatter-gather)</td>
            <td>2</td>
            <td>2</td>
            <td>App không chạm được dữ liệu</td>
          </tr>
          <tr>
            <td>TLS ở user space</td>
            <td>3 lượt (chép, mã hoá, chép)</td>
            <td>2</td>
            <td>4</td>
            <td>Mặc định của HTTPS cổ điển</td>
          </tr>
          <tr>
            <td>sendfile + kTLS</td>
            <td>1 lượt (mã hoá) hoặc 0 với NIC offload</td>
            <td>2</td>
            <td>2</td>
            <td>Cần kernel, OpenSSL, nginx hỗ trợ</td>
          </tr>
        </tbody>
      </table>
      <p className="muted">
        Số liệu tính cho một khối và giả sử file chưa nằm trong page cache. "Chuyển mode" ở đây là chuyển user ⇄ kernel (thường được gọi gộp là
        context switch trong tài liệu về zero-copy), không phải đổi sang tiến trình khác.
      </p>

      <h2>Các syscall liên quan</h2>
      <ul>
        <li>
          <code>sendfile(out_fd, in_fd, &amp;off, n)</code>: file → socket (Linux cho phép out_fd là file bất kỳ từ 2.6.33).
        </li>
        <li>
          <code>splice(fd_in, …, fd_out, …)</code>: chuyển giữa fd và pipe mà không chép (dùng tham chiếu trang). Dùng để làm proxy socket → socket:
          socket → pipe → socket. HAProxy dùng splice.
        </li>
        <li>
          <code>copy_file_range</code>: file → file trong kernel; trên filesystem hỗ trợ (Btrfs, XFS reflink, NFS) có thể không chép block nào.
        </li>
        <li>
          <code>MSG_ZEROCOPY</code> (send) và io_uring zero-copy send: gửi buffer của app mà không chép vào socket buffer, đổi lại app phải chờ thông báo
          hoàn tất trước khi dùng lại buffer. Chỉ đáng với buffer lớn (khoảng từ 10 KB trở lên).
        </li>
      </ul>

      <h2>Vì sao Kafka và nginx nhanh</h2>
      <ul>
        <li>
          <b>Kafka</b>: log segment trên đĩa có đúng định dạng gửi qua mạng (batch đã nén từ producer), nên broker trả dữ liệu cho consumer bằng{' '}
          <code>FileChannel.transferTo</code> → sendfile, không giải nén, không chép vào heap JVM. Consumer đọc gần đuôi log thì dữ liệu còn nóng trong
          page cache. Hệ quả: bật TLS giữa client và broker làm mất phần lợi này (trừ khi JVM/OS dùng kTLS), CPU của broker tăng rõ rệt. Xem{' '}
          <a href="#/lesson/kafka">Kafka</a>.
        </li>
        <li>
          <b>nginx</b>: <code>sendfile on;</code> cho file tĩnh, <code>tcp_nopush on;</code> để gói đầu tiên mang cả header lẫn dữ liệu,{' '}
          <code>aio threads</code> khi file không có trong page cache để worker không bị chặn bởi đĩa. Xem <a href="#/lesson/nginx">nginx</a>.
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Đo trước khi tối ưu.</b> Nếu <code>perf top</code> không cho thấy <code>copy_user_*</code>, <code>memcpy</code> hay hàm mã hoá ở đầu bảng,
          zero-copy sẽ không đổi được gì đáng kể. API trả JSON nhỏ gần như không bao giờ bị giới hạn bởi chép bộ nhớ.
        </li>
        <li>
          <b>Kiến trúc quyết định chứ không phải syscall.</b> Đặt nginx/CDN trước app Node/Python để phục vụ file tĩnh; dùng presigned URL để client tải
          thẳng từ object storage thay vì proxy qua service.
        </li>
        <li>
          <b>Page cache là tài nguyên chung</b>: trong container, page cache tính vào memory cgroup. Service đọc nhiều file lớn có thể thấy memory usage
          cao dù heap nhỏ; phần lớn là cache có thể thu hồi, nhưng dashboard cần phân biệt <code>working_set</code> và cache.
        </li>
        <li>
          <b>Mã hoá ở đâu</b> là câu hỏi thiết kế: kết thúc TLS ở load balancer (backend nói plaintext, dùng được sendfile) hay mã hoá đầu-cuối (an toàn
          hơn, tốn CPU hơn, cần kTLS nếu muốn zero-copy). Xem <a href="#/lesson/tls-handshake">TLS handshake</a>.
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Tưởng "zero-copy" nghĩa là không có bản chép nào: DMA vẫn chép, chỉ CPU là không.</li>
        <li>Bật sendfile rồi tưởng HTTPS cũng được hưởng: không có kTLS thì nginx vẫn read + SSL_write.</li>
        <li>Dùng mmap để đọc tuần tự file rất lớn rồi thấy chậm hơn read: page fault từng trang, TLB shootdown khi munmap.</li>
        <li>mmap file mà tiến trình khác có thể truncate: SIGBUS làm chết service.</li>
        <li>Pipe file lớn qua Node.js/Python để trả cho client rồi thắc mắc vì sao CPU cao.</li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>
          <b>Gửi file qua socket bằng read/write tốn mấy lần chép?</b> 4 (2 DMA, 2 CPU) và 4 lần chuyển user ⇄ kernel.
        </li>
        <li>
          <b>sendfile cải thiện gì?</b> Dữ liệu ở lại kernel; với scatter-gather, CPU không chép; chỉ 2 lần chuyển mode.
        </li>
        <li>
          <b>Vì sao Kafka dùng page cache thay vì cache trong JVM?</b> Tránh GC, tránh chép đôi, sống sót qua restart broker, dùng được sendfile.
        </li>
        <li>
          <b>Vì sao TLS làm mất zero-copy, có cách nào khắc phục?</b> Khoá nằm ở user space; kTLS hoặc NIC TLS offload.
        </li>
        <li>
          <b>mmap khác read thế nào, khi nào nên dùng?</b> Ánh xạ trang page cache vào không gian địa chỉ; hợp với truy cập ngẫu nhiên, chia sẻ giữa
          tiến trình.
        </li>
      </ol>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Server đang dùng syscall nào để gửi file?
strace -f -e trace=read,write,sendfile,splice,mmap,munmap -p <pid>
strace -c -p <pid>                 # đếm theo loại syscall

# CPU tốn vào chép bộ nhớ?
perf top -p <pid>                  # copy_user_enhanced_fast_string, memcpy, aes_gcm_*
perf stat -e cycles,instructions,cache-misses -p <pid> sleep 10

# Byte đọc từ đĩa thật sự vs từ page cache
cat /proc/<pid>/io                 # rchar (mọi read) vs read_bytes (từ đĩa)
vmstat 1                           # bi/bo: block I/O; cache: dung lượng page cache
free -h                            # cột buff/cache

# kTLS có đang chạy không?
lsmod | grep tls
cat /proc/net/tls_stat             # TlsTxSw, TlsTxDevice tăng khi gửi qua kTLS

# nginx
nginx -T | grep -E 'sendfile|tcp_nopush|ktls'`}</code>
      </pre>
      <p>
        Nền tảng: <a href="#/lesson/syscall">System call</a>, <a href="#/lesson/file-system">File system &amp; page cache</a>,{' '}
        <a href="#/lesson/virtual-memory">Bộ nhớ ảo</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'zero-copy',
  section: 'os',
  order: 212,
  level: 'Middle',
  title: 'mmap, sendfile & zero-copy',
  short: 'Zero-copy',
  summary: 'Gửi file qua socket mà không chép qua user space. Vì sao Kafka và Nginx nhanh nhờ sendfile.',
  code: [
    { name: 'copy', lang: 'go', source: '', variants: COPY, caption: 'Ba cách gửi file: read/write, mmap, sendfile' },
    { name: 'tls', lang: 'go', source: '', variants: TLS, caption: 'TLS ở user space và kTLS' },
    { name: 'real.txt', lang: 'text', source: REAL_TXT, caption: 'nginx và Kafka trong thực tế' },
  ],
  inputs: [
    {
      key: 'method',
      label: 'Cách gửi',
      type: 'select',
      options: [
        { value: 'rw', label: 'read() + write()' },
        { value: 'mmap', label: 'mmap() + write()' },
        { value: 'sendfile', label: 'sendfile()' },
        { value: 'tls', label: 'HTTPS: TLS ở user space' },
        { value: 'ktls', label: 'HTTPS: sendfile + kTLS' },
      ],
    },
  ],
  defaults: { method: 'rw' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'danger', label: 'CPU chép / mã hoá (tốn)' },
    { tone: 'hw', label: 'DMA (thiết bị tự chép)' },
    { tone: 'kernel', label: 'Kernel / chỉ mô tả' },
    { tone: 'app', label: 'User space' },
    { tone: 'dns', label: 'Ánh xạ mmap / ciphertext' },
  ],
};

export default lesson;
