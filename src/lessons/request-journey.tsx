import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Packet, Pill, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Node = 'c.app' | 'c.kernel' | 'c.nic' | 'router' | 'inet' | 'dns' | 's.nic' | 's.kernel' | 's.app';

interface Side {
  mode: 'user' | 'kernel';
  proc: string;
  procTone: Tone;
  rows: [string, string][];
}

interface S {
  c: Side;
  s: Side;
  nat: string[][];
  natHl: boolean;
  pkt: null | { key: string; at: Node; layers: PacketLayer[]; caption?: string };
  active: Node[];
  phase: number;
  rtt: number;
  dns: string;
}

const AT: Record<Node, [number, number]> = {
  'c.app': [150, 178],
  'c.kernel': [150, 382],
  'c.nic': [150, 474],
  router: [395, 474],
  inet: [605, 474],
  dns: [605, 318],
  's.nic': [825, 474],
  's.kernel': [825, 382],
  's.app': [825, 178],
};

const PHASES = ['DNS', 'Bắt tay TCP', 'Gửi request', 'Server xử lý', 'Nhận response', 'Đóng kết nối'];

const C_IP = '192.168.1.10';
const PUB_IP = '113.22.5.7';
const S_IP = '203.0.113.10';


const STRACE = `# strace -f node app.js   (rút gọn, đây là các system call thật)
socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)              = 3
sendto(3, "..shop.vn A?..", 27, 0, {8.8.8.8:53})      = 27
recvfrom(3, "..shop.vn A 203.0.113.10..", 512, ..)   = 43
close(3)                                             = 0
socket(AF_INET, SOCK_STREAM|SOCK_NONBLOCK, 0)        = 4
connect(4, {203.0.113.10:80}, 16)    = -1 EINPROGRESS
epoll_wait(5, [{EPOLLOUT, fd=4}], 1024, -1)          = 1
write(4, "GET /api/cart HTTP/1.1\\r\\nHost: shop.vn..", 78) = 78
epoll_wait(5, [{EPOLLIN, fd=4}], 1024, -1)           = 1
read(4, "HTTP/1.1 200 OK\\r\\nContent-Type: ap..", 65536) = 161
close(4)                                             = 0
`;

const APP: CodeFile['variants'] = {
  go: {
    file: 'main.go',
    source: `// main.go: code của bạn
package main

import (
	"encoding/json"
	"fmt"
	"net/http"
)

type Cart struct{ Items []string \`json:"items"\` }

func main() {
	res, err := http.Get("http://shop.vn/api/cart") «fetch»
	if err != nil {
		panic(err)
	}
	defer res.Body.Close()
	var cart Cart
	json.NewDecoder(res.Body).Decode(&cart) «json»
	fmt.Println(len(cart.Items), "món trong giỏ") «print»
}
`,
  },
  node: {
    file: 'app.ts',
    source: `// app.ts: code của bạn (Node.js)
type Cart = { items: string[] };

async function main() {
  const res = await fetch("http://shop.vn/api/cart"); «fetch»
  const cart = (await res.json()) as Cart; «json»
  console.log(cart.items.length, "món trong giỏ"); «print»
}
main();
`,
  },
  java: {
    file: 'CartClient.java',
    source: `// CartClient.java: code của bạn (Spring Boot, RestClient)
record Cart(List<String> items) {}

@Component
class CartClient implements CommandLineRunner {
  private final RestClient http = RestClient.create();

  @Override
  public void run(String... args) {
    Cart cart = http.get().uri("http://shop.vn/api/cart") «fetch»
        .retrieve().body(Cart.class); «json»
    System.out.println(cart.items().size() + " món trong giỏ"); «print»
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: code của bạn (.NET)
using System.Net.Http.Json;

record Cart(List<string> Items);

var http = new HttpClient();
var res = await http.GetAsync("http://shop.vn/api/cart"); «fetch»
var cart = await res.Content.ReadFromJsonAsync<Cart>(); «json»
Console.WriteLine($"{cart!.Items.Count} món trong giỏ"); «print»
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: code của bạn (reqwest + tokio)
use serde::Deserialize;

#[derive(Deserialize)]
struct Cart { items: Vec<String> }

#[tokio::main]
async fn main() -> Result<(), reqwest::Error> {
    let res = reqwest::get("http://shop.vn/api/cart").await?; «fetch»
    let cart: Cart = res.json().await?; «json»
    println!("{} món trong giỏ", cart.items.len()); «print»
    Ok(())
}
`,
  },
};

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'server.go',
    source: `// server.go: chạy trên máy shop.vn (203.0.113.10)
package main

import (
	"encoding/json"
	"net/http"
)

func main() {
	http.HandleFunc("/api/cart", func(w http.ResponseWriter, r *http.Request) { «handler,route»
		w.Header().Set("Content-Type", "application/json") «header»
		json.NewEncoder(w).Encode(map[string][]string{"items": {"áo", "giày"}}) «respond»
	})
	// socket + bind(:80) + listen; runtime Go chờ accept4() bằng epoll
	http.ListenAndServe(":80", nil) «listen»
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: chạy trên máy shop.vn (203.0.113.10)
import http from "node:http";

http.createServer((req, res) => { «handler»
  if (req.url === "/api/cart") { «route»
    res.setHeader("Content-Type", "application/json"); «header»
    res.end(JSON.stringify({ items: ["áo", "giày"] })); «respond»
  }
}).listen(80); // socket + bind(:80) + listen, rồi epoll chờ accept4() «listen»
`,
  },
  java: {
    file: 'CartController.java',
    source: `// CartController.java: chạy trên máy shop.vn (Spring Boot, server.port=80)
// Tomcat nhúng làm socket + bind(:80) + listen và accept() kết nối mới «listen»
@RestController
class CartController {

  @GetMapping(value = "/api/cart", produces = "application/json") «handler,route,header»
  Map<String, List<String>> cart() {
    return Map.of("items", List.of("áo", "giày")); «respond»
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: chạy trên máy shop.vn (ASP.NET Core minimal API)
var app = WebApplication.CreateBuilder(args).Build();

app.MapGet("/api/cart", () => «handler,route»
    Results.Json(new { items = new[] { "áo", "giày" } })); «header,respond»

// Kestrel làm socket + bind(:80) + listen và accept() kết nối mới
app.Run("http://0.0.0.0:80"); «listen»
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: chạy trên máy shop.vn (axum + tokio)
use axum::{routing::get, Json, Router};
use serde_json::{json, Value};

async fn cart() -> Json<Value> { «handler»
    Json(json!({ "items": ["áo", "giày"] })) «header,respond»
}

#[tokio::main]
async fn main() {
    let app = Router::new().route("/api/cart", get(cart)); «route»
    // socket + bind(:80) + listen; tokio chờ accept() bằng epoll
    let listener = tokio::net::TcpListener::bind("0.0.0.0:80").await.unwrap(); «listen»
    axum::serve(listener, app).await.unwrap();
}
`,
  },
};


function build() {
  const r = recorder<S>({
    c: {
      mode: 'user',
      proc: 'RUNNING',
      procTone: 'ok',
      rows: [
        ['socket', '(chưa có)'],
        ['send buf', '(trống)'],
        ['recv buf', '(trống)'],
      ],
    },
    s: {
      mode: 'kernel',
      proc: 'BLOCKED · epoll_wait',
      procTone: 'danger',
      rows: [
        ['fd 3', 'LISTEN :80'],
        ['conn', '(chưa có)'],
        ['recv buf', '(trống)'],
      ],
    },
    nat: [],
    natHl: false,
    pkt: null,
    active: ['c.app'],
    phase: -1,
    rtt: 0,
    dns: '',
  });
  const s = r.state;
  const setRow = (side: Side, key: string, val: string) => {
    const row = side.rows.find((x) => x[0] === key);
    if (row) row[1] = val;
    else side.rows.push([key, val]);
  };
  const go = (at: Node, key: string, layers: PacketLayer[], caption?: string) => {
    s.pkt = { key, at, layers, caption };
    s.active = [at];
  };

  /* ---------- 0. Code ---------- */
  r.step({
    title: 'Code của bạn gọi fetch()',
    note: (
      <>
        <p>
          Tiến trình <code>node app.js</code> đang chạy ở <b>user mode</b>. Nó chỉ được dùng CPU và vùng nhớ của riêng nó,{' '}
          <b>không được phép</b> tự chạm vào card mạng. Muốn gửi thứ gì ra ngoài, nó phải nhờ kernel qua <b>system call</b>.
        </p>
        <p>
          Nhưng trước hết <code>fetch</code> cần biết <code>shop.vn</code> là máy nào, tức là cần một địa chỉ IP.
        </p>
      </>
    ),
    code: 'app:@fetch',
    log: log.app('fetch("http://shop.vn/api/cart")'),
  });

  /* ---------- 1. DNS ---------- */
  r.step(
    {
      title: 'DNS: hỏi "shop.vn là IP nào?"',
      note: (
        <>
          <p>
            Thư viện resolver tạo một socket UDP rồi gọi <code>sendto()</code>. CPU chuyển sang <b>kernel mode</b>. Kernel bọc câu
            hỏi DNS trong header <b>UDP</b> (cổng đích 53) và header <b>IP</b> (đích 8.8.8.8).
          </p>
          <p className="muted">
            Chi tiết thật: Node gọi <code>getaddrinfo()</code> của libc trên một thread trong threadpool của libuv (nên DNS chậm có thể
            làm nghẽn cả <code>fs</code>, crypto). libc đọc /etc/hosts, rồi hỏi nameserver trong /etc/resolv.conf (thường là router hoặc
            stub 127.0.0.53, ở đây giả sử 8.8.8.8), và thường hỏi song song cả A lẫn AAAA. Node không tự cache DNS.
          </p>
        </>
      ),
      code: 'syscalls.txt:2-3',
      log: [log.os('socket(UDP) = 3'), log.os('sendto(3, DNS query → 8.8.8.8:53)')],
    },
    () => {
      s.phase = 0;
      s.c.mode = 'kernel';
      go('c.kernel', 'dnsq', ['IP', 'UDP :53', 'DNS shop.vn?'], `${C_IP} → 8.8.8.8`);
    },
  );
  r.step(
    {
      title: 'Gói DNS rời máy qua card mạng',
      note: (
        <p>
          Kernel thêm header <b>Ethernet</b> (MAC của router nhà) và đưa frame cho driver. Card mạng (NIC) đẩy các bit ra dây/Wi-Fi.
          Gói tin đi tới router nhà, nơi duy nhất trong LAN có đường ra Internet.
        </p>
      ),
      code: 'syscalls.txt:3',
      log: log.net('NIC tx: frame → router'),
    },
    () => go('c.nic', 'dnsq', ['ETH', 'IP', 'UDP :53', 'DNS shop.vn?'], `${C_IP} → 8.8.8.8`),
  );
  r.step(
    {
      title: 'Router NAT đổi địa chỉ nguồn',
      note: (
        <p>
          <code>192.168.x.x</code> là địa chỉ <b>riêng</b>, Internet không định tuyến được. Router NAT thay IP nguồn bằng IP public{' '}
          <code>{PUB_IP}</code> và ghi nhớ ánh xạ trong bảng NAT để lát nữa biết trả phản hồi về máy nào. (Chi tiết ở bài{' '}
          <a href="#/lesson/nat">NAT</a>.)
        </p>
      ),
      log: log.net(`NAT ${C_IP}:41000 ⇄ ${PUB_IP}:30001 (UDP)`),
    },
    () => {
      go('router', 'dnsq', ['ETH', 'IP', 'UDP :53', 'DNS shop.vn?'], `${PUB_IP} → 8.8.8.8`);
      s.nat = [[`${C_IP}:41000`, `${PUB_IP}:30001`, 'UDP']];
      s.natHl = true;
    },
  );
  r.step(
    {
      title: 'Recursive resolver tìm câu trả lời',
      note: (
        <p>
          Resolver 8.8.8.8 hỏi lần lượt root server → máy chủ <code>.vn</code> → máy chủ authoritative của <code>shop.vn</code>, rồi
          cache kết quả theo TTL. Xem bài <a href="#/lesson/dns">DNS</a> để thấy từng bước.
        </p>
      ),
      log: log.net('resolver: root → .vn → ns.shop.vn'),
    },
    () => {
      go('dns', 'dnsq', ['DNS shop.vn?'], 'đang hỏi root → .vn → shop.vn');
      s.natHl = false;
    },
  );
  r.step(
    {
      title: `Trả lời: shop.vn = ${S_IP}`,
      note: (
        <p>
          Phản hồi DNS quay về <code>{PUB_IP}:30001</code>. Router tra bảng NAT, thấy cổng 30001 thuộc <code>{C_IP}:41000</code>, đổi
          địa chỉ đích rồi chuyển vào LAN. Kernel máy bạn nhận gói, giao cho socket UDP fd 3, và <code>recvfrom()</code> trả về.
        </p>
      ),
      code: 'syscalls.txt:4-5',
      log: [log.net(`DNS A shop.vn = ${S_IP} (TTL 300)`), log.os('recvfrom(3) → 43 bytes; close(3)')],
    },
    () => {
      go('c.kernel', 'dnsr', ['IP', 'UDP', `DNS A ${S_IP}`], `8.8.8.8 → ${C_IP}`);
      s.dns = `shop.vn → ${S_IP}`;
      s.rtt += 1;
      s.natHl = true;
    },
  );

  /* ---------- 2. TCP handshake ---------- */
  r.step(
    {
      title: 'socket(): xin kernel một "ống" TCP',
      note: (
        <p>
          Bây giờ mới tới kết nối thật. <code>socket()</code> là system call: CPU vào kernel mode, kernel tạo cấu trúc socket và trả
          về một <b>file descriptor</b>, ở đây là số <code>4</code>. Code của bạn chỉ cầm con số đó; mọi trạng thái TCP nằm trong
          kernel.
        </p>
      ),
      code: 'syscalls.txt:6',
      log: log.os('socket(AF_INET, SOCK_STREAM) = 4'),
    },
    () => {
      s.pkt = null;
      s.natHl = false;
      s.phase = 1;
      s.active = ['c.kernel'];
      s.c.mode = 'kernel';
      setRow(s.c, 'socket', 'fd 4 · CLOSED');
    },
  );
  r.step(
    {
      title: 'connect(): kernel gửi SYN',
      note: (
        <>
          <p>
            Kernel chọn một <b>cổng nguồn tạm</b> (ephemeral port), ví dụ <code>52344</code>, rồi tạo gói <b>SYN</b> gửi tới{' '}
            <code>{S_IP}:80</code>. Socket chuyển sang trạng thái <code>SYN_SENT</code>.
          </p>
          <p>
            Node dùng socket non-blocking nên <code>connect()</code> trả về ngay <code>EINPROGRESS</code>. Không còn việc gì làm, event
            loop gọi <code>epoll_wait()</code> và thread <b>ngủ (BLOCKED)</b>. Nó không tốn CPU trong lúc chờ mạng.
          </p>
        </>
      ),
      code: 'syscalls.txt:7-8',
      log: [log.os('connect(4, 203.0.113.10:80) = EINPROGRESS'), log.os('epoll_wait() … tiến trình ngủ')],
    },
    () => {
      go('c.kernel', 'syn', ['IP', 'TCP SYN'], `${C_IP}:52344 → ${S_IP}:80`);
      setRow(s.c, 'socket', 'fd 4 · SYN_SENT');
      s.c.proc = 'BLOCKED · epoll_wait';
      s.c.procTone = 'danger';
    },
  );
  r.step(
    {
      title: 'SYN qua router: NAT thêm một dòng mới',
      note: (
        <p>
          Mỗi kết nối có ánh xạ NAT riêng: <code>{C_IP}:52344</code> ⇄ <code>{PUB_IP}:40001</code>. Từ Internet nhìn vào, chỉ thấy{' '}
          <code>{PUB_IP}</code>; server không bao giờ biết IP <code>192.168…</code> của bạn.
        </p>
      ),
      log: log.net(`NAT ${C_IP}:52344 ⇄ ${PUB_IP}:40001 (TCP)`),
    },
    () => {
      go('router', 'syn', ['ETH', 'IP', 'TCP SYN'], `${PUB_IP}:40001 → ${S_IP}:80`);
      s.c.mode = 'user';
      s.nat.push([`${C_IP}:52344`, `${PUB_IP}:40001`, 'TCP']);
      s.natHl = true;
    },
  );
  r.step(
    {
      title: 'Qua Internet: từng router chuyển tiếp',
      note: (
        <p>
          Gói tin đi qua khoảng 10–20 router của ISP và các mạng trung chuyển. Mỗi router chỉ đọc <b>IP đích</b>, tra{' '}
          <b>bảng định tuyến</b>, giảm TTL đi 1 rồi đẩy ra cổng phù hợp. Header Ethernet (MAC) được thay mới ở mỗi chặng; địa chỉ IP
          và header TCP giữ nguyên (chỉ TTL và checksum IP đổi). (Bài <a href="#/lesson/routing">Định tuyến</a>.)
        </p>
      ),
      log: log.net('hop 1..14: forward theo IP đích'),
    },
    () => {
      go('inet', 'syn', ['ETH', 'IP', 'TCP SYN'], `${PUB_IP}:40001 → ${S_IP}:80`);
      s.natHl = false;
    },
  );
  r.step(
    {
      title: 'Server nhận SYN, trả SYN-ACK',
      note: (
        <p>
          Kernel của server thấy gói TCP tới cổng 80. Có socket đang <code>LISTEN :80</code> nên kernel tạo một kết nối "nửa mở" và{' '}
          <b>tự động</b> trả lời <b>SYN-ACK</b>. Tiến trình server không hề bị đánh thức: bắt tay hoàn toàn do kernel xử lý.
        </p>
      ),
      code: 'server:@listen',
      log: log.net('server kernel: SYN → SYN-ACK'),
    },
    () => {
      go('s.kernel', 'synack', ['IP', 'TCP SYN-ACK'], `${S_IP}:80 → ${PUB_IP}:40001`);
      setRow(s.s, 'conn', 'SYN_RECEIVED');
      s.active = ['s.kernel', 's.nic'];
    },
  );
  r.step(
    {
      title: 'SYN-ACK quay về, NAT dịch ngược',
      note: (
        <p>
          Router nhận gói gửi tới <code>{PUB_IP}:40001</code>, tra bảng NAT và đổi đích thành <code>{C_IP}:52344</code>. Nếu không có
          dòng NAT tương ứng (ví dụ một máy lạ chủ động kết nối vào), gói sẽ bị <b>bỏ</b>. Vì vậy máy sau NAT không nhận được kết nối
          từ ngoài vào (bài <a href="#/lesson/chat-realtime">Chat & P2P</a>).
        </p>
      ),
      log: log.net(`NAT ngược :40001 → ${C_IP}:52344`),
    },
    () => {
      go('router', 'synack', ['ETH', 'IP', 'TCP SYN-ACK'], `${S_IP}:80 → ${C_IP}:52344`);
      s.natHl = true;
    },
  );
  r.step(
    {
      title: 'Client gửi ACK: kết nối ESTABLISHED',
      note: (
        <p>
          Kernel máy bạn nhận SYN-ACK, gửi <b>ACK</b>, và socket thành <code>ESTABLISHED</code>. Socket ghi được, nên{' '}
          <code>epoll_wait</code> trả về và thread của Node được <b>đánh thức</b>: từ BLOCKED → READY → RUNNING khi bộ lập lịch cho nó
          CPU. Đã tốn <b>1 RTT</b> (round-trip time) cho bắt tay.
        </p>
      ),
      code: 'syscalls.txt:8',
      log: [log.net('TCP ESTABLISHED'), log.os('epoll_wait → EPOLLOUT fd=4, tiến trình thức dậy')],
    },
    () => {
      go('c.kernel', 'ack', ['IP', 'TCP ACK'], `${C_IP}:52344 → ${S_IP}:80`);
      s.natHl = false;
      setRow(s.c, 'socket', 'fd 4 · ESTABLISHED');
      s.c.proc = 'RUNNING';
      s.c.procTone = 'ok';
      s.rtt += 1;
    },
  );
  r.step(
    {
      title: 'Server: accept4() trả về socket mới',
      note: (
        <p>
          ACK tới server, kết nối hoàn tất và được xếp vào <b>accept queue</b>. Server Node cũng dùng event loop: nó đang ngủ trong{' '}
          <code>epoll_wait</code>, epoll báo fd 3 (socket LISTEN) "có kết nối", Node gọi <code>accept4()</code> và nhận một fd{' '}
          <b>mới</b> (fd 5) dành riêng cho kết nối này. fd 3 vẫn tiếp tục LISTEN cho client khác. Node đăng ký fd 5 vào epoll rồi lại ngủ
          chờ dữ liệu.
        </p>
      ),
      code: 'server:@handler',
      log: log.os('server: epoll → accept4(3) = 5'),
    },
    () => {
      go('s.kernel', 'ack', ['IP', 'TCP ACK'], `${PUB_IP}:40001 → ${S_IP}:80`);
      setRow(s.s, 'conn', 'fd 5 · ESTABLISHED');
      s.s.proc = 'BLOCKED · epoll_wait';
    },
  );

  /* ---------- 3. Request ---------- */
  r.step(
    {
      title: 'write(): HTTP request vào send buffer',
      note: (
        <>
          <p>
            <code>fetch</code> dựng chuỗi HTTP rồi gọi <code>write(4, …)</code>. Kernel <b>copy</b> các byte từ bộ nhớ của tiến trình vào{' '}
            <b>send buffer</b> của socket, và <code>write</code> trả về ngay. Trả về thành công <i>không</i> có nghĩa server đã nhận;
            chỉ có nghĩa kernel đã giữ dữ liệu.
          </p>
          <p>
            Kernel cắt dữ liệu thành <b>segment</b>, gắn header TCP (cổng, số thứ tự seq), header IP, header Ethernet. Đó là{' '}
            <b>đóng gói</b> (bài <a href="#/lesson/encapsulation">Đóng gói TCP/IP</a>).
          </p>
        </>
      ),
      code: 'syscalls.txt:9',
      log: [log.os('write(4, 78 bytes) = 78'), log.net('TCP seq=1 len=78')],
    },
    () => {
      s.phase = 2;
      s.c.mode = 'kernel';
      setRow(s.c, 'send buf', 'GET /api/cart … (78B)');
      go('c.kernel', 'req', ['ETH', 'IP', 'TCP', 'GET /api/cart'], `${C_IP}:52344 → ${S_IP}:80`);
    },
  );
  r.step(
    {
      title: 'Client chờ phản hồi',
      note: (
        <p>
          <code>await fetch(…)</code> chưa xong vì còn phải chờ phản hồi. Event loop lại gọi <code>epoll_wait</code> và tiến trình{' '}
          <b>ngủ</b>. Trong lúc đó gói tin đi qua router và NAT dùng lại dòng ánh xạ <code>:52344 ⇄ :40001</code>.
        </p>
      ),
      code: 'syscalls.txt:10',
      log: log.os('epoll_wait() … ngủ chờ EPOLLIN'),
    },
    () => {
      s.c.mode = 'user';
      s.c.proc = 'BLOCKED · epoll_wait';
      s.c.procTone = 'danger';
      go('router', 'req', ['ETH', 'IP', 'TCP', 'GET /api/cart'], `${PUB_IP}:40001 → ${S_IP}:80`);
      s.natHl = true;
    },
  );
  r.step(
    {
      title: 'Request đi qua Internet',
      note: (
        <p>
          Nếu một gói bị rơi giữa đường, router không báo lại. Kernel máy bạn sẽ nhận ra vì <b>không nhận được ACK</b> và tự gửi lại.
          Code của bạn không phải lo việc này. (Bài <a href="#/lesson/tcp-handshake">TCP</a>.)
        </p>
      ),
    },
    () => {
      s.natHl = false;
      go('inet', 'req', ['ETH', 'IP', 'TCP', 'GET /api/cart'], `${PUB_IP}:40001 → ${S_IP}:80`);
    },
  );
  r.step(
    {
      title: 'NIC server nhận frame, gây ngắt (interrupt)',
      note: (
        <p>
          Card mạng của server ghi frame thẳng vào RAM (DMA) rồi phát <b>interrupt</b>. CPU tạm dừng việc đang làm để chạy driver và
          ngăn xếp mạng của kernel.
        </p>
      ),
      log: log.net('server NIC rx → interrupt'),
    },
    () => go('s.nic', 'req', ['ETH', 'IP', 'TCP', 'GET /api/cart'], `${PUB_IP}:40001 → ${S_IP}:80`),
  );
  r.step(
    {
      title: 'Kernel bóc từng lớp, tìm đúng socket',
      note: (
        <p>
          Kernel bỏ header Ethernet, kiểm tra IP đích có phải mình không, rồi đọc header TCP. Nó dùng bộ <b>5-tuple</b> (TCP,{' '}
          <code>{PUB_IP}:40001</code>, <code>{S_IP}:80</code>) để tìm ra socket fd 5, chép payload vào <b>recv buffer</b> và đánh thức
          tiến trình: epoll_wait trả về EPOLLIN cho fd 5, Node gọi <code>read(5)</code>. (Bài <a href="#/lesson/socket-port">Socket & port</a>.)
        </p>
      ),
      log: log.os('server: 5-tuple → fd 5, wake read()'),
    },
    () => {
      go('s.kernel', 'req', ['TCP', 'GET /api/cart'], 'đã bỏ ETH, IP');
      setRow(s.s, 'recv buf', 'GET /api/cart … (78B)');
    },
  );

  /* ---------- 4. Server xử lý ---------- */
  r.step(
    {
      title: 'Code server chạy handler',
      note: (
        <p>
          <code>read()</code> trả về 78 byte. Thư viện <code>http</code> parse thành <code>req</code> và gọi hàm của bạn. Lúc này mới là
          "code backend" chạy, ở user mode như bình thường. Mọi thứ trước đó là việc của OS và mạng.
        </p>
      ),
      code: 'server:@route,@header,@respond',
      log: log.app('server: GET /api/cart → handler'),
    },
    () => {
      s.phase = 3;
      go('s.app', 'req', ['GET /api/cart'], 'req.url = "/api/cart"');
      s.s.proc = 'RUNNING';
      s.s.procTone = 'ok';
      s.s.mode = 'user';
      setRow(s.s, 'recv buf', '(trống)');
    },
  );
  r.step(
    {
      title: 'res.end(): phản hồi vào send buffer của server',
      note: (
        <p>
          <code>res.end()</code> → <code>write(5, …)</code>. Kernel server đóng gói phản hồi và gửi về đúng địa chỉ nó thấy là nguồn:{' '}
          <code>{PUB_IP}:40001</code>, tức router nhà bạn.
        </p>
      ),
      code: 'server:@respond',
      log: [log.os('server: write(5, 161 bytes)'), log.net('TCP → 113.22.5.7:40001')],
    },
    () => {
      s.s.mode = 'kernel';
      go('s.kernel', 'resp', ['ETH', 'IP', 'TCP', 'HTTP 200 OK'], `${S_IP}:80 → ${PUB_IP}:40001`);
    },
  );

  /* ---------- 5. Response ---------- */
  r.step(
    {
      title: 'Phản hồi đi ngược về',
      note: <p>Cùng con đường, theo chiều ngược lại. Đường đi lượt về có thể khác lượt đi; Internet không đảm bảo đối xứng.</p>,
    },
    () => {
      s.phase = 4;
      s.s.proc = 'BLOCKED · epoll_wait';
      s.s.procTone = 'danger';
      go('inet', 'resp', ['ETH', 'IP', 'TCP', 'HTTP 200 OK'], `${S_IP}:80 → ${PUB_IP}:40001`);
    },
  );
  r.step(
    {
      title: 'NAT dịch ngược lần nữa',
      note: (
        <p>
          <code>:40001</code> → <code>{C_IP}:52344</code>. Bảng NAT còn giữ dòng này chừng nào kết nối còn sống. Nếu kết nối im lặng quá
          lâu, router có thể xoá dòng NAT và kết nối "chết" âm thầm. Vì thế các app chat gửi <b>heartbeat</b> định kỳ.
        </p>
      ),
      log: log.net(`NAT ngược :40001 → ${C_IP}:52344`),
    },
    () => {
      go('router', 'resp', ['ETH', 'IP', 'TCP', 'HTTP 200 OK'], `${S_IP}:80 → ${C_IP}:52344`);
      s.natHl = true;
    },
  );
  r.step(
    {
      title: 'Kernel client nhận, đánh thức tiến trình',
      note: (
        <p>
          NIC → interrupt → kernel bóc header → 5-tuple khớp socket fd 4 → dữ liệu vào <b>recv buffer</b>. Socket có dữ liệu để đọc,
          nên <code>epoll_wait</code> trả về <code>EPOLLIN</code> và thread của Node thức dậy.
        </p>
      ),
      code: 'syscalls.txt:10',
      log: [log.net('rx 161 bytes → fd 4'), log.os('epoll_wait → EPOLLIN fd=4')],
    },
    () => {
      s.natHl = false;
      go('c.kernel', 'resp', ['TCP', 'HTTP 200 OK'], 'đã bỏ ETH, IP');
      setRow(s.c, 'send buf', '(trống, đã được ACK)');
      setRow(s.c, 'recv buf', 'HTTP/1.1 200 OK … (161B)');
      s.c.proc = 'RUNNING';
      s.c.procTone = 'ok';
      s.rtt += 1;
    },
  );
  r.step(
    {
      title: 'read(): dữ liệu quay về code của bạn',
      note: (
        <p>
          <code>read(4)</code> copy byte từ recv buffer của kernel sang bộ nhớ của tiến trình. <code>await fetch</code> resolve,{' '}
          <code>res.json()</code> parse JSON, <code>console.log</code> in ra màn hình. Mà <code>console.log</code> cũng là một system call:{' '}
          <code>write(1, …)</code> ra stdout.
        </p>
      ),
      code: 'app:@json,@print',
      log: [log.os('read(4) = 161'), log.app('2 món trong giỏ')],
    },
    () => {
      s.c.mode = 'user';
      go('c.app', 'resp', ['{"items":[…]}'], 'res.json()');
      setRow(s.c, 'recv buf', '(trống)');
    },
  );

  /* ---------- 6. Close ---------- */
  r.step(
    {
      title: 'close(): đóng kết nối',
      note: (
        <p>
          Khi không còn dùng (hoặc hết thời gian keep-alive), <code>close(4)</code> làm kernel gửi <b>FIN</b>. Hai bên trao đổi FIN/ACK,
          rồi kernel bên đóng trước giữ trạng thái <code>TIME_WAIT</code> thêm một lúc. (Bài{' '}
          <a href="#/lesson/tcp-teardown">TCP teardown</a>.) Dòng NAT sau đó hết hạn.
        </p>
      ),
      code: 'syscalls.txt:12',
      log: [log.os('close(4)'), log.net('FIN → … ACK, TIME_WAIT')],
    },
    () => {
      s.phase = 5;
      s.c.mode = 'kernel';
      go('c.kernel', 'fin', ['IP', 'TCP FIN'], `${C_IP}:52344 → ${S_IP}:80`);
      setRow(s.c, 'socket', 'fd 4 · TIME_WAIT');
    },
  );
  r.step(
    {
      title: 'Ngoài đời: thêm TLS, load balancer và database',
      note: (
        <>
          <p>
            Hệ thống thật có thêm nhiều chặng, và <b>mỗi chặng lặp lại đúng những gì bạn vừa xem</b> (socket, kết nối, buffer, timeout):
          </p>
          <ol>
            <li>
              Trình duyệt → <b>CDN/edge</b> gần nhất (DNS trả IP của PoP): TLS kết thúc ở đây, file tĩnh trả luôn từ cache.
            </li>
            <li>
              CDN → <b>load balancer</b> → một instance app (bài <a href="#/lesson/load-balancing">Load balancing</a>). LB thêm{' '}
              <code>X-Forwarded-For</code>, server thấy IP của LB chứ không phải của router nhà bạn.
            </li>
            <li>
              App lấy một kết nối có sẵn từ <b>connection pool</b> (không bắt tay lại), hỏi <b>Redis</b> trước, trượt thì hỏi{' '}
              <b>Postgres</b>. Tới đây app là "client", DB là "server": lại là write(), epoll_wait, read().
            </li>
          </ol>
          <p>
            Mỗi chặng có timeout riêng và mã lỗi riêng khi hỏng: LB không nối được app → <code>502</code>, app trả lời quá chậm →{' '}
            <code>504</code>, pool hết kết nối → request xếp hàng rồi <code>503</code>/timeout.
          </p>
        </>
      ),
      log: log.app('browser → CDN → LB → app → pool → Redis/DB → quay về'),
    },
    () => {
      s.pkt = null;
      s.active = [];
    },
  );
  r.step(
    {
      title: 'Tổng kết: 1 dòng code, ~3 RTT, hàng chục system call',
      note: (
        <>
          <p>
            Một lệnh <code>fetch()</code> kéo theo: DNS (1 RTT), bắt tay TCP (1 RTT), request/response (1 RTT). Nếu là HTTPS sẽ có thêm
            TLS handshake (bài <a href="#/lesson/tls-handshake">TLS</a>). Với RTT 50 ms, request tối thiểu mất ~150 ms trước cả khi server
            xử lý.
          </p>
          <p>
            Phần lớn thời gian đó tiến trình của bạn <b>ngủ</b>. Kernel, card mạng và các router làm hết. Đây là lý do một server Node
            một thread vẫn phục vụ được hàng nghìn kết nối (bài <a href="#/lesson/event-loop">Event loop & epoll</a>).
          </p>
        </>
      ),
      code: 'app:@fetch,@json,@print',
      log: log.ok('Xong: DNS + TCP + HTTP ≈ 3 RTT'),
    },
    () => {
      s.c.mode = 'user';
      s.pkt = null;
      s.active = [];
      s.phase = 6;
      setRow(s.c, 'socket', '(đã đóng)');
      setRow(s.s, 'conn', '(đã đóng)');
      s.nat = s.nat.filter((n) => n[2] !== 'TCP');
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

function SideBox({ x, side, label, ip, procName, which, active }: { x: number; side: Side; label: string; ip: string; procName: string; which: 'c' | 's'; active: Node[] }) {
  const userOn = side.mode === 'user';
  return (
    <>
      <Box x={x} y={40} w={240} h={470} title={label} sub={ip} tone="hw" />
      <Pill x={x + 160} y={62} anchor="middle" text={userOn ? 'CPU: user' : 'CPU: kernel'} tone={userOn ? 'app' : 'kernel'} solid />
      <Box
        x={x + 12}
        y={86}
        w={216}
        h={114}
        title="User space"
        sub={procName}
        tone="app"
        active={active.includes(`${which}.app` as Node)}
        dim={!userOn && !active.includes(`${which}.app` as Node)}
      >
        <Pill x={12} y={50} text={side.proc} tone={side.procTone} />
      </Box>
      <Box
        x={x + 12}
        y={212}
        w={216}
        h={206}
        title="Kernel"
        sub="TCP/IP stack · socket"
        tone="kernel"
        active={active.includes(`${which}.kernel` as Node)}
      />
      <Html x={x + 22} y={256} w={196} h={110}>
        <div className="minitable tone-kernel" style={{ padding: '4px 8px' }}>
          {side.rows.map(([k, v]) => (
            <div key={k} style={{ display: 'flex', gap: 6, fontSize: 11, lineHeight: 1.7 }}>
              <span style={{ color: 'var(--muted)', minWidth: 52 }}>{k}</span>
              <span className="mono" style={{ fontFamily: 'var(--mono)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {v}
              </span>
            </div>
          ))}
        </div>
      </Html>
      <Box x={x + 12} y={430} w={216} h={66} title="NIC (card mạng)" tone="hw" active={active.includes(`${which}.nic` as Node)} />
    </>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const a = s.active;
  const p = s.pkt;
  const wireOn = (n1: Node, n2: Node) => a.includes(n1) || a.includes(n2);
  return (
    <Stage label="Hành trình của một HTTP request">
      <SideBox x={20} side={s.c} label="Máy bạn" ip={C_IP} procName="node app.js" which="c" active={a} />
      <SideBox x={700} side={s.s} label="Server shop.vn" ip={S_IP} procName="node server.js :80" which="s" active={a} />

      <Wire from={[248, 474]} to={[310, 460]} tone="net" active={p?.at === 'router' || p?.at === 'c.nic'} />
      <Wire from={[480, 460]} to={[520, 460]} tone="net" active={p?.at === 'inet' || (p?.at === 'router' && p.key !== 'dnsq')} />
      <Wire from={[690, 460]} to={[712, 474]} tone="net" active={p?.at === 'inet' || p?.at === 's.nic'} />
      <Wire from={[605, 400]} to={[605, 340]} tone="dns" active={p?.key === 'dnsq' || p?.key === 'dnsr'} dashed />

      <Box x={310} y={400} w={170} h={92} title="Router nhà (NAT)" sub={PUB_IP} tone="net" active={wireOn('router', 'router')} />
      <Box x={520} y={400} w={170} h={92} title="Internet" sub="router ISP · nhiều hop" tone="net" dashed active={a.includes('inet')} />
      <Box x={520} y={250} w={170} h={90} title="DNS resolver" sub="8.8.8.8" tone="dns" active={a.includes('dns')} />

      <Html x={290} y={250} w={210} h={140}>
        <div className={`minitable tone-net`} style={{ outline: s.natHl ? '2px solid var(--c-net)' : 'none' }}>
          <div className="minitable-title">Bảng NAT (router)</div>
          <table>
            <thead>
              <tr>
                <th>bên trong</th>
                <th>bên ngoài</th>
              </tr>
            </thead>
            <tbody>
              {s.nat.length === 0 ? (
                <tr>
                  <td colSpan={2} className="minitable-empty">
                    (trống)
                  </td>
                </tr>
              ) : (
                s.nat.map((n, i) => (
                  <tr key={i} className={s.natHl && i === s.nat.length - 1 ? 'is-hl' : undefined}>
                    <td>{n[0].replace('192.168.1.10', '.1.10')}</td>
                    <td>{n[1].replace(PUB_IP, 'pub')}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Html>

      <Html x={290} y={44} w={390} h={196}>
        <div className="minitable tone-app" style={{ padding: '8px 10px' }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>Các giai đoạn của fetch()</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {PHASES.map((ph, i) => {
              const done = i < s.phase;
              const now = i === s.phase;
              return (
                <span
                  key={ph}
                  style={{
                    padding: '3px 9px',
                    borderRadius: 999,
                    fontSize: 11.5,
                    border: `1.5px solid ${now ? 'var(--c-app)' : done ? 'var(--c-ok)' : 'var(--line-2)'}`,
                    background: now ? 'var(--c-app)' : 'transparent',
                    color: now ? 'var(--bg)' : done ? 'var(--c-ok)' : 'var(--muted)',
                    fontWeight: now ? 700 : 500,
                  }}
                >
                  {done ? '✓ ' : ''}
                  {i + 1}. {ph}
                </span>
              );
            })}
          </div>
          <div style={{ marginTop: 10, fontSize: 12, lineHeight: 1.8 }}>
            <div>
              DNS: <b style={{ fontFamily: 'var(--mono)' }}>{s.dns || '(chưa biết IP)'}</b>
            </div>
            <div>
              Số round-trip đã tốn: <b style={{ fontFamily: 'var(--mono)' }}>{s.rtt}</b>
              <span style={{ color: 'var(--muted)' }}> · ~{s.rtt * 50} ms nếu RTT = 50 ms</span>
            </div>
          </div>
        </div>
      </Html>

      {p && <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} caption={p.caption} />}

      <Label x={480} y={530} anchor="middle" size={11} tone="muted">
        Gói tin hiện từng lớp header: ETH (chặng hiện tại) · IP (máy nguồn → máy đích) · TCP/UDP (cổng) · dữ liệu
      </Label>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Bức tranh tổng thể</h2>
      <p>
        Bài này ghép mọi thứ lại. Theo dõi một dòng <code>await fetch("http://shop.vn/api/cart")</code> từ lúc code chạy tới khi dữ liệu
        quay về. Mỗi giai đoạn có một bài riêng đi sâu hơn.
      </p>
      <table>
        <thead>
          <tr>
            <th>Giai đoạn</th>
            <th>Ai làm</th>
            <th>Bài liên quan</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Gọi system call (socket, connect, write, read)</td>
            <td>Code của bạn → kernel</td>
            <td>
              <a href="#/lesson/syscall">System call</a>
            </td>
          </tr>
          <tr>
            <td>Tìm IP của tên miền</td>
            <td>Resolver + DNS server</td>
            <td>
              <a href="#/lesson/dns">DNS</a>
            </td>
          </tr>
          <tr>
            <td>Thiết lập kết nối tin cậy</td>
            <td>Kernel hai đầu</td>
            <td>
              <a href="#/lesson/tcp-handshake">TCP handshake</a>
            </td>
          </tr>
          <tr>
            <td>Bọc dữ liệu thành gói tin</td>
            <td>Kernel</td>
            <td>
              <a href="#/lesson/encapsulation">Đóng gói</a>
            </td>
          </tr>
          <tr>
            <td>Đổi địa chỉ riêng ⇄ public</td>
            <td>Router nhà</td>
            <td>
              <a href="#/lesson/nat">NAT</a>
            </td>
          </tr>
          <tr>
            <td>Chuyển gói qua Internet</td>
            <td>Router của ISP</td>
            <td>
              <a href="#/lesson/routing">Định tuyến</a>
            </td>
          </tr>
          <tr>
            <td>Giao gói cho đúng tiến trình</td>
            <td>Kernel server</td>
            <td>
              <a href="#/lesson/socket-port">Socket & port</a>
            </td>
          </tr>
          <tr>
            <td>Chờ mà không tốn CPU</td>
            <td>Kernel + event loop</td>
            <td>
              <a href="#/lesson/event-loop">Event loop & epoll</a>
            </td>
          </tr>
        </tbody>
      </table>

      <h2>Ba ranh giới quan trọng</h2>
      <h3>1. User space ⇄ Kernel</h3>
      <p>
        Code của bạn không bao giờ chạm trực tiếp vào phần cứng. Mọi thao tác mạng đều là system call: CPU chuyển sang kernel mode, kernel
        làm việc, rồi trả kết quả. Số <code>4</code> mà <code>socket()</code> trả về chỉ là chỉ số vào bảng file descriptor của tiến trình.
        Socket thật nằm trong kernel.
      </p>
      <h3>2. Máy bạn ⇄ Router</h3>
      <p>
        Địa chỉ <code>192.168.x.x</code> chỉ có nghĩa trong mạng nhà bạn. Router NAT là cửa ngõ duy nhất: nó viết lại địa chỉ nguồn khi gói đi
        ra và tra bảng để dịch ngược khi gói quay về.
      </p>
      <h3>3. Kernel server ⇄ Tiến trình server</h3>
      <p>
        Bắt tay TCP do kernel server tự làm. Tiến trình server chỉ được đánh thức khi <code>accept()</code> có kết nối mới hoặc{' '}
        <code>read()</code> có dữ liệu.
      </p>

      <h2>Thử tự quan sát trên máy bạn</h2>
      <pre>
        <code>{`# Linux: xem system call của một chương trình
strace -f -e trace=network,read,write node app.js

# Xem các kết nối TCP và trạng thái (ESTABLISHED, TIME_WAIT...)
ss -tanp

# Xem đường đi qua các router
traceroute shop.vn        # Windows: tracert shop.vn

# Xem phân giải DNS
dig shop.vn               # Windows: nslookup shop.vn`}</code>
      </pre>

      <h2>Đo từng giai đoạn bằng curl</h2>
      <pre>
        <code>{`curl -o /dev/null -s -w '
  dns      %{time_namelookup}s
  tcp      %{time_connect}s
  tls      %{time_appconnect}s
  ttfb     %{time_starttransfer}s   # byte đầu tiên của response
  total    %{time_total}s
' https://example.com/api/cart`}</code>
      </pre>
      <p>
        Các mốc là cộng dồn. <code>ttfb − tls</code> ≈ 1 RTT + thời gian server xử lý: nếu số này lớn mà RTT nhỏ, nút thắt nằm ở backend
        (DB, lock, GC), không phải mạng.
      </p>

      <h2>Hành trình trong production (trình bày kiểu system design)</h2>
      <table>
        <thead>
          <tr>
            <th>Chặng</th>
            <th>Việc chính</th>
            <th>Thời gian điển hình</th>
            <th>Hỏng thì</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>DNS</td>
            <td>Resolver, cache theo TTL; GeoDNS chọn vùng gần</td>
            <td>0 (cache) tới 50–100 ms</td>
            <td>Không phân giải được, hoặc TTL dài làm failover chậm</td>
          </tr>
          <tr>
            <td>TCP + TLS tới edge</td>
            <td>1 + 1 RTT (TLS 1.3); keep-alive/HTTP2 bỏ qua lần sau</td>
            <td>RTT tới PoP gần: 5–30 ms</td>
            <td>Lỗi chứng chỉ, chặn UDP (HTTP/3 lùi về HTTP/2)</td>
          </tr>
          <tr>
            <td>CDN / WAF</td>
            <td>Cache tĩnh, chặn tấn công, rate limit</td>
            <td>~1 ms nếu cache hit</td>
            <td>403/429</td>
          </tr>
          <tr>
            <td>Load balancer</td>
            <td>Chọn instance khoẻ, retry, kết nối sẵn tới backend</td>
            <td>&lt; 1 ms</td>
            <td>502 (không nối được), 504 (backend chậm)</td>
          </tr>
          <tr>
            <td>App</td>
            <td>Parse, auth, logic; ngủ trong epoll khi chờ I/O</td>
            <td>vài ms CPU</td>
            <td>500; event loop bị chặn làm chậm mọi request</td>
          </tr>
          <tr>
            <td>Cache / DB</td>
            <td>Lấy kết nối từ pool, truy vấn qua index</td>
            <td>Redis ~0,5 ms; SQL 1–50 ms</td>
            <td>Pool cạn → xếp hàng; query chậm → timeout dây chuyền</td>
          </tr>
        </tbody>
      </table>
      <p>
        Khi trình bày trong phỏng vấn, đi theo một mạch: <b>tên miền → IP</b> (DNS), <b>kết nối</b> (TCP, TLS, NAT), <b>vào hệ thống</b>{' '}
        (CDN, LB), <b>xử lý</b> (app, cache, DB), <b>quay về</b>. Ở mỗi chặng nói thêm một câu về cache, timeout và chuyện gì xảy ra khi nó
        hỏng: đó là phần làm câu trả lời "senior".
      </p>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Trình bày hành trình một request từ trình duyệt tới DB và quay về.</b> Dùng bảng trên; nhấn vào chỗ mất thời gian (RTT, TLS,
          truy vấn DB) và chỗ có thể dùng lại (DNS cache, keep-alive, connection pool, cache).
        </li>
        <li>
          <b>API p99 tăng đột ngột, bạn khoanh vùng thế nào?</b> curl <code>-w</code> hoặc trace phân tán để tách DNS/connect/TLS/TTFB;
          xem RED metrics của LB, app, DB; kiểm tra pool đang chờ và query chậm.
        </li>
        <li>
          <b>Vì sao server Node một thread phục vụ được hàng nghìn kết nối?</b> Vì phần lớn thời gian mỗi request chỉ là chờ mạng/DB, và
          chờ qua epoll không tốn CPU.
        </li>
      </ul>

      <h2>Những điều hay hiểu nhầm</h2>
      <ul>
        <li>
          <b>"write() thành công nghĩa là server đã nhận."</b> Sai. Nó chỉ có nghĩa kernel đã chép dữ liệu vào send buffer.
        </li>
        <li>
          <b>"Tiến trình bận suốt lúc chờ mạng."</b> Sai. Nó ngủ (BLOCKED) và không chiếm CPU.
        </li>
        <li>
          <b>"Server thấy IP 192.168… của tôi."</b> Không. Server chỉ thấy IP public của router.
        </li>
        <li>
          <b>"Mỗi request HTTP là một kết nối TCP mới."</b> Không nhất thiết. HTTP keep-alive và HTTP/2 dùng lại kết nối, tiết kiệm 1 RTT bắt
          tay (bài <a href="#/lesson/http-versions">HTTP/1.1 → 3</a>).
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'request-journey',
  section: 'capstone',
  order: 901,
  level: 'Senior',
  title: 'Hành trình của một request: từ dòng code tới server và quay về',
  short: 'Hành trình request',
  summary:
    'Theo một lệnh fetch() từ code của bạn: system call, DNS, TCP, NAT, router, server, rồi phản hồi quay về.',
  code: [
    { name: 'app', lang: 'go', source: '', variants: APP, caption: 'Code của bạn: chỉ một lời gọi HTTP' },
    { name: 'syscalls.txt', lang: 'text', source: STRACE, caption: 'Những gì thực sự xảy ra bên dưới (strace)' },
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Code chạy trên server' },
  ],
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'User space / dữ liệu ứng dụng' },
    { tone: 'kernel', label: 'Kernel / TCP' },
    { tone: 'net', label: 'Mạng / IP' },
    { tone: 'dns', label: 'DNS' },
    { tone: 'hw', label: 'Phần cứng / Ethernet' },
  ],
};

export default lesson;
