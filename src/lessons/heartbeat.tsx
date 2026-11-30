import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Fail = 'cable' | 'nat';
type MarkKind = 'ping-ok' | 'ping-lost' | 'retry-fail' | 'retry-ok' | 'msg-ok' | 'msg-lost' | 'send' | 'detect';
interface Pill2 {
  text: string;
  tone: Tone;
}
interface S {
  t: number;
  link: boolean;
  nat: { inside: string; outside: string; last: number; dead: boolean }[];
  client: Pill2;
  server: Pill2;
  truth: Pill2;
  pkt: { key: string; x: number; text: string; tone: Tone } | null;
  marks: { id: string; t: number; kind: MarkKind }[];
  outage: [number, number] | null;
  hb: { last: number | null; wait: number | null; next: number | null; backoff: number | null; tries: number };
  inbox: string[];
  conn: number;
}

const NAT_TO = 30;
const P = 5;
const END = 90;
const CUT = 23;
const RESTORE = 55;
const MSG = 38;
const USER_SEND = 70;
const C_IP = '192.168.1.10';
const PUB = '113.22.5.7';
const X_C = 305; // giữa dây client ↔ router
const X_R = 480; // router
const X_CUT = 655; // giữa dây router ↔ server
const X_S = 830; // server

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'client.go',
    source: `// client.go: heartbeat ở tầng ứng dụng + kết nối lại có backoff (gorilla/websocket)
const (
	Interval    = 10 * time.Second // bao lâu ping một lần (Inputs) «config»
	PongTimeout = 5 * time.Second  // chờ pong tối đa bao lâu «config»
)

func main() {
	backoff := time.Second
	for {
		ws, _, err := websocket.DefaultDialer.Dial("wss://chat.shop.vn/ws", nil) «connect»
		if err == nil { «open»
			backoff = time.Second // nối được: reset backoff «reset»
			ws.WriteJSON(Msg{Type: "sync", Since: lastID}) // lấy tin đã lỡ «sync»
			err = serve(ws) // chỉ trả về khi kết nối chết «onclose»
			ws.Close() // bỏ socket cũ, KHÔNG chờ TCP «close»
		}
		log.Println("mất kết nối:", err)
		wait := min(backoff, 30*time.Second) // thực tế: nhân thêm jitter ngẫu nhiên «reconnect»
		time.Sleep(wait) «reconnect»
		backoff *= 2 // 1 s, 2 s, 4 s, 8 s, 16 s... «reconnect»
	}
}

func serve(ws *websocket.Conn) error {
	done := make(chan struct{})
	defer close(done)
	go func() {
		t := time.NewTicker(Interval)
		defer t.Stop()
		for {
			select {
			case <-done:
				return
			case <-t.C:
				ws.WriteJSON(Msg{Type: "ping"}) «ping»
				ws.SetReadDeadline(time.Now().Add(PongTimeout)) // hạn chót cho pong «pongwait»
			}
		}
	}()
	for {
		var msg Msg
		if err := ws.ReadJSON(&msg); err != nil { // quá hạn chót → lỗi timeout
			return fmt.Errorf("không có pong: coi như kết nối đã chết: %w", err) «dead»
		}
		if msg.Type == "pong" { «pong»
			ws.SetReadDeadline(time.Time{}) // còn sống! bỏ hạn chót «pong»
			continue
		}
		show(msg) «show»
	}
}
`,
  },
  node: {
    file: 'client.ts',
    source: `// client.ts: heartbeat ở tầng ứng dụng + kết nối lại có backoff (WebSocket có sẵn từ Node 22)
const INTERVAL = 10_000; // bao lâu ping một lần (Inputs) «config»
const PONG_TIMEOUT = 5_000; // chờ pong tối đa bao lâu «config»
let ws: WebSocket, pingTimer: NodeJS.Timeout, pongTimer: NodeJS.Timeout, backoff = 1000;

function connect() { «connect»
  ws = new WebSocket("wss://chat.shop.vn/ws");
  ws.onopen = () => { «open»
    backoff = 1000; // nối được: reset backoff «reset»
    ws.send(JSON.stringify({ type: "sync", since: lastId })); // lấy tin đã lỡ «sync»
    pingTimer = setInterval(sendPing, INTERVAL);
  };
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === "pong") return clearTimeout(pongTimer); // còn sống! «pong»
    show(msg); «show»
  };
  ws.onclose = () => { clearInterval(pingTimer); scheduleReconnect(); }; «onclose»
}

function sendPing() { «ping»
  ws.send(JSON.stringify({ type: "ping" })); «ping»
  pongTimer = setTimeout(() => { // hết giờ mà không có pong «pongwait»
    console.warn("không có pong: coi như kết nối đã chết"); «dead»
    ws.onclose = null; «close»
    ws.close(); // bỏ socket cũ, KHÔNG chờ TCP «close»
    clearInterval(pingTimer);
    scheduleReconnect();
  }, PONG_TIMEOUT);
}

function scheduleReconnect() { «reconnect»
  const wait = Math.min(backoff, 30_000); // thực tế: nhân thêm jitter ngẫu nhiên «reconnect»
  setTimeout(connect, wait); «reconnect»
  backoff *= 2; // 1 s, 2 s, 4 s, 8 s, 16 s... «reconnect»
}
connect();
`,
  },
  java: {
    file: 'ChatClient.java',
    source: `// ChatClient.java: heartbeat ở tầng ứng dụng + kết nối lại có backoff (Spring WebSocket)
@Component
class ChatClient extends TextWebSocketHandler {
  static final long INTERVAL = 10_000;    // bao lâu ping một lần (Inputs) «config»
  static final long PONG_TIMEOUT = 5_000; // chờ pong tối đa bao lâu «config»
  private final ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor();
  private final ObjectMapper json = new ObjectMapper();
  private WebSocketSession ws;
  private ScheduledFuture<?> pingTask, pongTimer;
  private long backoff = 1000;

  @PostConstruct
  void connect() { «connect»
    new StandardWebSocketClient().execute(this, "wss://chat.shop.vn/ws")
        .exceptionally(err -> { scheduleReconnect(); return null; });
  }

  @Override
  public void afterConnectionEstablished(WebSocketSession s) { «open»
    ws = s;
    backoff = 1000; // nối được: reset backoff «reset»
    send(Map.of("type", "sync", "since", lastId)); // lấy tin đã lỡ «sync»
    pingTask = timer.scheduleAtFixedRate(this::sendPing, INTERVAL, INTERVAL, MILLISECONDS);
  }

  @Override
  protected void handleTextMessage(WebSocketSession s, TextMessage m) throws IOException {
    var msg = json.readTree(m.getPayload());
    if (msg.path("type").asText().equals("pong")) { pongTimer.cancel(false); return; } // còn sống! «pong»
    show(msg); «show»
  }

  @Override
  public void afterConnectionClosed(WebSocketSession s, CloseStatus status) { «onclose»
    pingTask.cancel(false); «onclose»
    scheduleReconnect(); «onclose»
  }

  void sendPing() {
    send(Map.of("type", "ping")); «ping»
    pongTimer = timer.schedule(() -> { // hết giờ mà không có pong «pongwait»
      log.warn("không có pong: coi như kết nối đã chết"); «dead»
      ws.close(); // bỏ socket cũ → afterConnectionClosed → kết nối lại «close»
      return null;
    }, PONG_TIMEOUT, MILLISECONDS);
  }

  void scheduleReconnect() { «reconnect»
    long wait = Math.min(backoff, 30_000); // thực tế: nhân thêm jitter ngẫu nhiên «reconnect»
    timer.schedule(this::connect, wait, MILLISECONDS); «reconnect»
    backoff *= 2; // 1 s, 2 s, 4 s, 8 s, 16 s... «reconnect»
  }

  private void send(Object o) {
    try { ws.sendMessage(new TextMessage(json.writeValueAsString(o))); } catch (IOException e) { log.warn("gửi lỗi", e); }
  }
}
`,
  },
  csharp: {
    file: 'ChatClient.cs',
    source: `// ChatClient.cs: heartbeat ở tầng ứng dụng + kết nối lại có backoff (ClientWebSocket)
var interval = TimeSpan.FromSeconds(10);   // bao lâu ping một lần (Inputs) «config»
var pongTimeout = TimeSpan.FromSeconds(5); // chờ pong tối đa bao lâu «config»
var backoff = TimeSpan.FromSeconds(1);

while (true)
{
    using var ws = new ClientWebSocket();
    try
    {
        await ws.ConnectAsync(new Uri("wss://chat.shop.vn/ws"), default); «connect,open»
        backoff = TimeSpan.FromSeconds(1); // nối được: reset backoff «reset»
        await SendJson(ws, new { type = "sync", since = lastId }); // lấy tin đã lỡ «sync»
        await Serve(ws); // chỉ trả về khi kết nối chết «onclose»
    }
    catch (OperationCanceledException)
    {
        Console.WriteLine("không có pong: coi như kết nối đã chết"); «dead»
        ws.Abort(); // bỏ socket cũ, KHÔNG chờ TCP «close»
    }
    catch (WebSocketException e) { Console.WriteLine($"mất kết nối: {e.Message}"); }
    var wait = backoff > TimeSpan.FromSeconds(30) ? TimeSpan.FromSeconds(30) : backoff; «reconnect»
    await Task.Delay(wait); // thực tế: nhân thêm jitter ngẫu nhiên «reconnect»
    backoff *= 2; // 1 s, 2 s, 4 s, 8 s, 16 s... «reconnect»
}

async Task Serve(ClientWebSocket ws)
{
    using var pongTimer = new CancellationTokenSource();
    using var ticker = new PeriodicTimer(interval);
    _ = Task.Run(async () =>
    {
        while (await ticker.WaitForNextTickAsync())
        {
            await SendJson(ws, new { type = "ping" }); «ping»
            pongTimer.CancelAfter(pongTimeout); // hết giờ mà không có pong → huỷ lệnh đọc «pongwait»
        }
    });
    while (true)
    {
        // SendJson / ReceiveJson: helper nhỏ dùng System.Text.Json
        var msg = await ReceiveJson(ws, pongTimer.Token);
        if (msg.GetProperty("type").GetString() == "pong") «pong»
            pongTimer.CancelAfter(Timeout.Infinite); // còn sống! «pong»
        else
            Show(msg); «show»
    }
}
`,
  },
  rust: {
    file: 'client.rs',
    source: `// client.rs: heartbeat ở tầng ứng dụng + kết nối lại có backoff (tokio-tungstenite)
const INTERVAL: Duration = Duration::from_secs(10); // bao lâu ping một lần (Inputs) «config»
const PONG_TIMEOUT: Duration = Duration::from_secs(5); // chờ pong tối đa bao lâu «config»
type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

#[tokio::main]
async fn main() {
    let mut backoff = Duration::from_secs(1);
    loop {
        if let Ok((mut ws, _)) = connect_async("wss://chat.shop.vn/ws").await { «connect,open»
            backoff = Duration::from_secs(1); // nối được: reset backoff «reset»
            if let Err(e) = serve(&mut ws).await { // chỉ trả về khi kết nối chết «onclose»
                eprintln!("{e}");
            }
        } // ws bị drop ở đây: bỏ socket cũ, KHÔNG chờ TCP «close»
        let wait = backoff.min(Duration::from_secs(30)); // thực tế: nhân thêm jitter ngẫu nhiên «reconnect»
        sleep(wait).await; «reconnect»
        backoff *= 2; // 1 s, 2 s, 4 s, 8 s, 16 s... «reconnect»
    }
}

async fn serve(ws: &mut Ws) -> anyhow::Result<()> {
    let sync = json!({ "type": "sync", "since": last_id() }).to_string();
    ws.send(Message::text(sync)).await?; // lấy tin đã lỡ «sync»
    let mut ping = interval_at(Instant::now() + INTERVAL, INTERVAL);
    let mut pong_deadline: Option<Instant> = None;
    loop {
        tokio::select! {
            _ = ping.tick() => {
                ws.send(Message::text(r#"{"type":"ping"}"#)).await?; «ping»
                pong_deadline = Some(Instant::now() + PONG_TIMEOUT); // hạn chót cho pong «pongwait»
            }
            _ = sleep_until(pong_deadline.unwrap_or_else(Instant::now)), if pong_deadline.is_some() => {
                bail!("không có pong: coi như kết nối đã chết"); «dead»
            }
            msg = ws.next() => {
                let msg: Msg = serde_json::from_str(msg.context("server đóng kết nối")??.to_text()?)?;
                if msg.kind == "pong" { «pong»
                    pong_deadline = None; // còn sống! «pong»
                } else {
                    show(msg); «show»
                }
            }
        }
    }
}
`,
  },
};

const KEEPALIVE_SH = `# TCP keepalive: có sẵn trong kernel, nhưng mặc định rất chậm
sysctl net.ipv4.tcp_keepalive_time    # 7200 → im lặng 2 GIỜ mới bắt đầu dò
sysctl net.ipv4.tcp_keepalive_intvl   # 75   → các lần dò cách nhau 75 giây
sysctl net.ipv4.tcp_keepalive_probes  # 9    → 9 lần không trả lời mới bỏ
# → ~2 giờ 11 phút mới phát hiện, và phải bật SO_KEEPALIVE cho từng socket
# Trong app: SO_KEEPALIVE + TCP_KEEPIDLE=30 → dò sau 30 s im lặng
#   (Go: net.Dialer.KeepAlive, Node: socket.setKeepAlive(true, 30_000))

# Đang gửi dữ liệu mà không có ACK: kernel gửi lại, lâu dần
sysctl net.ipv4.tcp_retries2          # 15 → ~15 phút mới báo ETIMEDOUT
# Rút ngắn cho từng socket: TCP_USER_TIMEOUT (ms) = dữ liệu chưa được
# ACK quá lâu thì báo lỗi. Ví dụ 30000 → ~30 s thay vì ~15 phút

# Xem timer của từng socket (keepalive / retransmit đang đếm)
ss -tno state established
`;

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'server.go',
    source: `// server.go: server cũng phải dọn kết nối "ma" (gorilla/websocket)
var clients sync.Map // *websocket.Conn → *atomic.Bool (isAlive)

func handle(w http.ResponseWriter, r *http.Request) {
	ws, _ := upgrader.Upgrade(w, r, nil) // net/http bật sẵn TCP keepalive ở kernel
	alive := new(atomic.Bool)
	alive.Store(true)
	clients.Store(ws, alive)
	ws.SetPongHandler(func(string) error { alive.Store(true); return nil }) // trình duyệt tự trả pong
	for {
		var msg Msg
		if ws.ReadJSON(&msg) != nil {
			clients.Delete(ws) // → đánh dấu offline
			return
		}
		alive.Store(true) // có tin cũng là còn sống
		if msg.Type == "ping" {
			ws.WriteJSON(Msg{Type: "pong"}) // ping của app
		}
	}
}

func sweep() { «sweep»
	for range time.Tick(30 * time.Second) { // mỗi 30 s một vòng «sweep»
		clients.Range(func(k, v any) bool { «sweep»
			ws, alive := k.(*websocket.Conn), v.(*atomic.Bool) «sweep»
			if !alive.Load() { // vòng trước không có pong «sweep»
				ws.NetConn().Close() // huỷ TCP ngay, không chờ close frame «sweep»
				return true «sweep»
			} «sweep»
			alive.Store(false) «sweep»
			ws.WriteControl(websocket.PingMessage, nil, time.Now().Add(time.Second)) «sweep»
			return true «sweep»
		}) «sweep»
	} «sweep»
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: server cũng phải dọn kết nối "ma" (thư viện ws)
import { WebSocketServer, type WebSocket } from "ws";

const wss = new WebSocketServer({ server });
const alive = new Map<WebSocket, boolean>();
wss.on("connection", (ws, req) => {
  alive.set(ws, true);
  ws.on("pong", () => alive.set(ws, true)); // trình duyệt tự trả pong
  ws.on("message", (raw) => {
    alive.set(ws, true); // có tin cũng là còn sống
    if (JSON.parse(String(raw)).type === "ping") ws.send('{"type":"pong"}'); // ping của app
  });
  ws.on("close", () => alive.delete(ws)); // → đánh dấu offline
  req.socket.setKeepAlive(true, 60_000); // lớp bảo vệ thêm ở kernel
});

setInterval(() => { // mỗi 30 s một vòng «sweep»
  for (const ws of wss.clients) { «sweep»
    if (!alive.get(ws)) { // vòng trước không có pong «sweep»
      ws.terminate(); // huỷ TCP ngay, không chờ close frame «sweep»
      continue; «sweep»
    } «sweep»
    alive.set(ws, false); «sweep»
    ws.ping(); «sweep»
  } «sweep»
}, 30_000); «sweep»
`,
  },
  java: {
    file: 'ChatHandler.java',
    source: `// ChatHandler.java: server cũng phải dọn kết nối "ma" (Spring WebSocket + @Scheduled)
@Component
class ChatHandler extends TextWebSocketHandler {
  private final Map<WebSocketSession, Boolean> alive = new ConcurrentHashMap<>();

  @Override
  public void afterConnectionEstablished(WebSocketSession s) { alive.put(s, true); }

  @Override
  protected void handlePongMessage(WebSocketSession s, PongMessage m) { alive.put(s, true); } // trình duyệt tự trả pong

  @Override
  protected void handleTextMessage(WebSocketSession s, TextMessage m) throws IOException {
    alive.put(s, true); // có tin cũng là còn sống
    if (m.getPayload().contains("\\"ping\\"")) s.sendMessage(new TextMessage("{\\"type\\":\\"pong\\"}")); // ping của app
  }

  @Override
  public void afterConnectionClosed(WebSocketSession s, CloseStatus st) { alive.remove(s); } // → đánh dấu offline

  @Scheduled(fixedRate = 30_000) // mỗi 30 s một vòng «sweep»
  void sweep() throws IOException { «sweep»
    for (var e : alive.entrySet()) { «sweep»
      if (!e.getValue()) { // vòng trước không có pong «sweep»
        e.getKey().close(CloseStatus.SESSION_NOT_RELIABLE); // huỷ phiên ngay «sweep»
        continue; «sweep»
      } «sweep»
      e.setValue(false); «sweep»
      e.getKey().sendMessage(new PingMessage()); «sweep»
    } «sweep»
  } «sweep»
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: server cũng phải dọn kết nối "ma" (ASP.NET Core WebSockets, .NET 9)
var app = WebApplication.CreateBuilder(args).Build();
app.UseWebSockets(new WebSocketOptions «sweep»
{
    KeepAliveInterval = TimeSpan.FromSeconds(30), // mỗi 30 s một vòng: gửi ping «sweep»
    KeepAliveTimeout = TimeSpan.FromSeconds(30),  // không có pong trước vòng sau → Abort(): huỷ TCP ngay «sweep»
}); «sweep»

app.Map("/ws", async ctx =>
{
    using var ws = await ctx.WebSockets.AcceptWebSocketAsync(); // trình duyệt tự trả pong
    var buf = new byte[4096];
    while (true)
    {
        var r = await ws.ReceiveAsync(buf, ctx.RequestAborted); // bị Abort() → ném lỗi, thoát vòng
        if (r.MessageType == WebSocketMessageType.Close) break;
        var msg = JsonSerializer.Deserialize<Msg>(buf.AsSpan(0, r.Count));
        if (msg?.Type == "ping") // ping của app
            await ws.SendAsync("""{"type":"pong"}"""u8.ToArray(), WebSocketMessageType.Text, true, default);
    }
    // → đánh dấu offline
});
app.Run();
`,
  },
  rust: {
    file: 'server.rs',
    source: `// server.rs: server cũng phải dọn kết nối "ma" (axum WebSocket)
async fn handle(mut ws: WebSocket) {
    let mut sweep = interval(Duration::from_secs(30)); // mỗi 30 s một vòng «sweep»
    let mut alive = true;
    loop {
        tokio::select! {
            _ = sweep.tick() => { «sweep»
                if !alive { break; } // vòng trước không có pong → drop ws: huỷ TCP ngay «sweep»
                alive = false; «sweep»
                if ws.send(Message::Ping(Bytes::new())).await.is_err() { break; } «sweep»
            } «sweep»
            msg = ws.recv() => match msg {
                Some(Ok(Message::Pong(_))) => alive = true, // trình duyệt tự trả pong
                Some(Ok(Message::Text(t))) => {
                    alive = true; // có tin cũng là còn sống
                    if t.contains(r#""type":"ping""#) { // ping của app
                        let _ = ws.send(Message::text(r#"{"type":"pong"}"#)).await;
                    }
                }
                Some(Ok(_)) => {}
                _ => break, // lỗi hoặc client đóng
            },
        }
    }
    // → đánh dấu offline
}
`,
  },
};

/* ---------------- Mô phỏng ---------------- */

function build(inputs: Record<string, unknown>) {
  const hbOn = inputs.heartbeat !== false;
  const I = Math.max(5, Math.min(40, Number(inputs.interval ?? 10)));
  const fail: Fail = inputs.failure === 'nat' ? 'nat' : 'cable';

  let port = 40001;
  const r = recorder<S>({
    t: 0,
    link: true,
    nat: [],
    client: { text: 'chưa kết nối', tone: 'muted' },
    server: { text: 'LISTEN :443', tone: 'muted' },
    truth: { text: '-', tone: 'muted' },
    pkt: null,
    marks: [],
    outage: null,
    hb: { last: null, wait: null, next: null, backoff: null, tries: 0 },
    inbox: [],
    conn: 0,
  });
  const s = r.state;

  // biến mô phỏng
  let lastAct = 0;
  let natOk = true;
  let link = true;
  let connected = false; // client tin rằng đang kết nối
  let detected = false;
  let nextPing: number | null = null;
  let pongDeadline: number | null = null;
  let retryAt: number | null = null;
  let backoff = 1;
  let msgDone = false;
  let msgPending = false; // tin đang nằm ở server chờ client sync
  let cutDone = fail !== 'cable';
  let restoreDone = fail !== 'cable';
  let sendDone = false;
  let natExpDone = false;
  let mid = 0;

  const pathOk = () => link && natOk;
  const mark = (t: number, kind: MarkKind) => s.marks.push({ id: `k${mid++}`, t, kind });
  const setTruth = () => {
    if (!connected) s.truth = detected ? { text: 'đang kết nối lại', tone: 'kernel' } : { text: '-', tone: 'muted' };
    else s.truth = pathOk() ? { text: 'kết nối thông', tone: 'ok' } : { text: 'đã chết (half-open)', tone: 'danger' };
  };
  const natRow = () => s.nat[s.nat.length - 1];
  const openConn = (t: number) => {
    s.conn += 1;
    port += 1;
    s.nat.forEach((n) => (n.dead = true));
    s.nat.push({ inside: `.1.10:${52300 + s.conn}`, outside: `pub:${port}`, last: t, dead: false });
    if (s.nat.length > 3) s.nat.shift();
    lastAct = t;
    natOk = true;
    connected = true;
    detected = false;
    s.client = { text: `ESTABLISHED #${s.conn}`, tone: 'ok' };
    s.server = { text: `ESTABLISHED #${s.conn}`, tone: 'ok' };
    natExpDone = false;
    nextPing = hbOn ? t + I : null;
    s.hb.next = nextPing;
    s.hb.wait = null;
  };
  const touch = (t: number) => {
    lastAct = t;
    if (natRow() && !natRow().dead) natRow().last = t;
  };

  /* ---------- Mở đầu ---------- */
  r.step({
    title: 'Một kết nối chat đang rảnh',
    note: (
      <>
        <p>
          App chat mở một kết nối (WebSocket trên TCP) tới server và để đó chờ tin. Phần lớn thời gian <b>không ai gửi gì</b>. Giữa hai
          đầu là router NAT nhà bạn: nó xoá dòng ánh xạ nếu kết nối im lặng quá <b>{NAT_TO} giây</b> (con số thật thường 30 s – vài phút,
          tuỳ router và nhà mạng).
        </p>
        <p>
          Kịch bản: {fail === 'cable' ? <>ở giây {CUT}, <b>dây mạng bị rút</b> (cắm lại ở giây {RESTORE})</> : <>không ai rút dây, nhưng <b>NAT có thể hết hạn</b> nếu kết nối im lặng</>}
          ; ở giây {MSG} một người bạn gửi tin cho bạn; ở giây {USER_SEND} bạn gõ một tin. Heartbeat:{' '}
          <b>{hbOn ? `BẬT, ping mỗi ${I} s, chờ pong ${P} s` : 'TẮT'}</b>.
        </p>
      </>
    ),
    code: hbOn ? 'client:@config' : 'client:@connect',
    log: log.app(`heartbeat=${hbOn ? `${I}s` : 'off'}, failure=${fail}`),
  });

  r.step(
    {
      title: 't = 0 s: kết nối thành công',
      note: (
        <p>
          Bắt tay TCP + TLS + WebSocket xong. Router ghi một dòng NAT: <code>{C_IP}:52301 ⇄ {PUB}:{port + 1}</code>. Hai kernel đều giữ
          trạng thái <code>ESTABLISHED</code>. Nhớ rằng TCP không có "dây" nào nối hai đầu: kết nối chỉ là <b>trạng thái trong bộ nhớ</b>{' '}
          ở hai máy (và ở router NAT).
        </p>
      ),
      code: 'client:@open',
      log: [log.net('TCP + TLS + WS: ESTABLISHED'), log.net(`NAT +${C_IP}:52301 ⇄ ${PUB}:${port + 1}`)],
    },
    () => {
      openConn(0);
      setTruth();
      s.pkt = { key: 'open', x: X_C, text: 'kết nối mới', tone: 'kernel' };
    },
  );

  /* ---------- Vòng sự kiện ---------- */
  type Ev = { t: number; kind: string; pr: number };
  let guard = 0;
  let pingNo = 0;
  while (guard++ < 80) {
    const evs: Ev[] = [];
    if (nextPing !== null && connected && pongDeadline === null) evs.push({ t: nextPing, kind: 'ping', pr: 1 });
    if (pongDeadline !== null) evs.push({ t: pongDeadline, kind: 'timeout', pr: 2 });
    if (retryAt !== null) evs.push({ t: retryAt, kind: 'retry', pr: 6 });
    if (natOk && !natExpDone && connected) evs.push({ t: lastAct + NAT_TO, kind: 'natexp', pr: 3 });
    if (!cutDone) evs.push({ t: CUT, kind: 'cut', pr: 0 });
    if (!restoreDone) evs.push({ t: RESTORE, kind: 'restore', pr: 0 });
    if (!msgDone) evs.push({ t: MSG, kind: 'msg', pr: 4 });
    if (!sendDone) evs.push({ t: USER_SEND, kind: 'send', pr: 5 });
    const live = evs.filter((e) => e.t <= END).sort((a, b) => a.t - b.t || a.pr - b.pr);
    if (!live.length) break;
    const e = live[0];
    const t = e.t;
    s.t = t;

    if (e.kind === 'ping') {
      pingNo += 1;
      s.hb.wait = null;
      if (pathOk()) {
        touch(t);
        mark(t, 'ping-ok');
        nextPing = t + I;
        s.hb.last = t;
        s.hb.next = nextPing;
        const first = pingNo === 1;
        r.step(
          {
            title: `t = ${t} s: ping → pong (${pingNo})`,
            note: first ? (
              <>
                <p>
                  Hết {I} s, client gửi một tin nhỏ <code>{'{"type":"ping"}'}</code> và bật đồng hồ {P} s chờ pong. Server trả{' '}
                  <code>pong</code> ngay, client huỷ đồng hồ: kết nối <b>chắc chắn</b> còn sống tới lúc này.
                </p>
                <p>
                  Tác dụng phụ quan trọng: gói ping đi qua router nên <b>làm mới dòng NAT</b> (đếm lại {NAT_TO} s). Vì {I} s{' '}
                  {I <= NAT_TO ? '≤' : '>'} {NAT_TO} s,{' '}
                  {I <= NAT_TO ? 'dòng NAT sẽ không bao giờ hết hạn khi kết nối còn thông.' : 'dòng NAT vẫn có thể hết hạn giữa hai lần ping!'}
                </p>
              </>
            ) : (
              <p>
                Ping, pong. Dòng NAT được làm mới. Mỗi ping chỉ vài chục byte, đổi lại biết chắc kết nối còn sống.
              </p>
            ),
            code: first ? 'client:@ping,@pongwait' : 'client:@pong',
            log: [log.app(`→ ping #${pingNo}`), log.ok('← pong')],
          },
          () => {
            s.pkt = { key: `p${pingNo}`, x: X_C, text: 'pong ✓', tone: 'ok' };
            setTruth();
          },
        );
      } else {
        const natDrop = link && !natOk;
        if (natDrop) {
          // gói đi ra tạo dòng NAT mới với cổng khác, server không nhận ra
          port += 1;
          s.nat.forEach((n) => (n.dead = true));
          s.nat.push({ inside: `.1.10:${52300 + s.conn}`, outside: `pub:${port}`, last: t, dead: false });
          if (s.nat.length > 3) s.nat.shift();
          // dòng mới có cổng khác: server không biết, nên đường về vẫn hỏng (natOk giữ false)
        }
        mark(t, 'ping-lost');
        pongDeadline = t + P;
        s.hb.wait = pongDeadline;
        s.hb.next = null;
        r.step(
          {
            title: `t = ${t} s: ping ${pingNo} không có hồi âm`,
            note: natDrop ? (
              <>
                <p>
                  Dòng NAT cũ đã bị xoá. Gói ping đi ra, router coi như một luồng <b>mới</b> và cấp cổng public khác (<code>:{port}</code>).
                  Server nhận gói từ <code>{PUB}:{port}</code>, cổng mà nó không có kết nối nào. Ở đây firewall phía server bỏ gói
                  "lạ" này (conntrack INVALID), nên pong không bao giờ về. (Nếu kernel server trả RST, client còn biết sớm hơn, nhưng
                  không nên trông vào may mắn đó.)
                </p>
                <p>Client chưa kết luận gì vội: nó đợi tối đa {P} s.</p>
              </>
            ) : (
              <>
                <p>
                  Gói ping đi ra router rồi rơi ở chỗ dây bị rút. Kernel client nhận ra không có ACK và sẽ tự gửi lại, nhưng kernel{' '}
                  <b>không báo gì cho app</b>: với TCP, mất gói là chuyện thường, nó sẽ kiên nhẫn thử lại trong ~15 phút.
                </p>
                <p>App thì có đồng hồ riêng: {P} s không có pong là đủ để nghi ngờ.</p>
              </>
            ),
            code: 'client:@pongwait',
            log: log.warn(`ping #${pingNo}: chưa có pong, chờ ${P}s`),
          },
          () => {
            s.pkt = natDrop ? { key: `p${pingNo}`, x: X_S - 40, text: 'ping ✗ cổng lạ', tone: 'danger' } : { key: `p${pingNo}`, x: X_CUT, text: 'ping ✗', tone: 'danger' };
          },
        );
      }
    } else if (e.kind === 'timeout') {
      pongDeadline = null;
      detected = true;
      connected = false;
      nextPing = null;
      backoff = 1;
      retryAt = t + backoff;
      mark(t, 'detect');
      s.hb.wait = null;
      s.hb.backoff = backoff;
      r.step(
        {
          title: `t = ${t} s: hết ${P} s không pong → coi như chết`,
          note: (
            <>
              <p>
                Đồng hồ pong hết giờ. App <b>tự quyết định</b> kết nối đã chết: đóng socket cũ (không chờ TCP) và lên lịch kết nối lại. Giao
                diện có thể hiện "Đang kết nối lại…" thay vì giả vờ online. Thời gian phát hiện: <b>{t - (fail === 'cable' ? CUT : NAT_TO)} s</b>{' '}
                sau sự cố, tối đa là interval + timeout = {I + P} s.
              </p>
              <p className="muted">Phía server cũng nên làm tương tự: không nhận ping của client trong 2–3 interval thì đóng socket, đánh dấu offline.</p>
            </>
          ),
          code: 'client:@dead,@close',
          log: [log.warn('pong timeout → close()'), log.app(`reconnect sau ${backoff}s`)],
        },
        () => {
          s.client = { text: 'CLOSED, chờ nối lại', tone: 'kernel' };
          s.pkt = null;
          setTruth();
        },
      );
    } else if (e.kind === 'retry') {
      s.hb.tries += 1;
      if (link) {
        retryAt = null;
        s.hb.backoff = null;
        const late = msgPending;
        if (late) {
          msgPending = false;
          s.inbox.push(`tin bạn gửi @${MSG}s (trễ ${t - MSG}s)`);
          mark(t, 'msg-ok');
        }
        openConn(t);
        mark(t, 'retry-ok');
        r.step(
          {
            title: `t = ${t} s: kết nối lại thành công (lần thử ${s.hb.tries})`,
            note: (
              <>
                <p>
                  Mạng đã thông, kết nối mới #{s.conn} được tạo (dòng NAT mới, cổng mới). Backoff được reset về 1 s. Việc đầu tiên client
                  làm: gửi <code>sync since=lastId</code> để lấy những tin đã lỡ.
                </p>
                {late && (
                  <p>
                    Tin nhắn lúc {MSG} s giờ mới tới, trễ <b>{t - MSG} s</b>, nhưng <b>không bị mất</b>.
                  </p>
                )}
              </>
            ),
            code: 'client:@reset,@sync',
            log: [log.ok(`reconnect OK → kết nối #${s.conn}`), ...(late ? [log.app('sync: nhận tin đã lỡ')] : [])],
          },
          () => {
            s.pkt = { key: `re${s.conn}`, x: X_C, text: 'kết nối mới', tone: 'ok' };
            setTruth();
          },
        );
      } else {
        mark(t, 'retry-fail');
        backoff = Math.min(backoff * 2, 30);
        retryAt = t + backoff;
        s.hb.backoff = backoff;
        const firstFail = s.hb.tries === 1;
        r.step(
          {
            title: `t = ${t} s: thử nối lại thất bại, chờ ${backoff} s`,
            note: firstFail ? (
              <>
                <p>
                  Mạng vẫn đứt nên SYN không tới đâu. Client <b>không</b> thử lại liên tục: nó chờ lâu gấp đôi sau mỗi lần thất bại (
                  <b>exponential backoff</b>: 1, 2, 4, 8, 16 s… tối đa 30 s).
                </p>
                <p className="muted">
                  Lý do: khi server sập, hàng chục nghìn client cùng thử lại dồn dập sẽ đánh sập nó lần nữa. Thực tế còn cộng thêm{' '}
                  <b>jitter</b> (ngẫu nhiên) để các client không thử cùng một giây.
                </p>
              </>
            ) : (
              <p>Vẫn chưa có mạng. Thời gian chờ tăng gấp đôi: {backoff} s.</p>
            ),
            code: 'client:@reconnect',
            log: log.warn(`connect thất bại, thử lại sau ${backoff}s`),
          },
          () => {
            s.pkt = { key: `try${s.hb.tries}`, x: X_CUT, text: 'SYN ✗', tone: 'danger' };
            setTruth();
          },
        );
      }
    } else if (e.kind === 'natexp') {
      natExpDone = true;
      natOk = false;
      if (natRow()) natRow().dead = true;
      if (detected || !connected) continue;
      r.step(
        {
          title: `t = ${t} s: router xoá dòng NAT (im lặng ${NAT_TO} s)`,
          note: (
            <>
              <p>
                {t - NAT_TO === 0 ? 'Từ lúc kết nối' : `Từ giây ${t - NAT_TO}`} tới giờ không có gói nào đi qua. Router không biết kết nối
                còn dùng hay không, và bảng NAT có giới hạn, nên nó <b>xoá dòng ánh xạ</b>. Nó không báo cho ai cả.
              </p>
              <p>
                Hai kernel vẫn ghi <code>ESTABLISHED</code>. Nhưng đường về đã mất: gói từ server tới <code>{PUB}</code> sẽ không biết đi đâu.
                Đây là <b>kết nối half-open</b>: một hoặc cả hai bên tưởng còn sống trong khi thực tế đã chết.
              </p>
            </>
          ),
          log: log.warn('NAT: xoá dòng ánh xạ (idle timeout)'),
        },
        () => {
          s.pkt = null;
          setTruth();
        },
      );
    } else if (e.kind === 'cut') {
      cutDone = true;
      link = false;
      r.step(
        {
          title: `t = ${t} s: rút dây mạng!`,
          note: (
            <>
              <p>
                Dây giữa router và Internet bị rút. Và rồi... <b>không có gì xảy ra</b>. Không gói nào được gửi nên không ai phát hiện. Kernel
                client và kernel server vẫn ghi <code>ESTABLISHED</code>; app chat vẫn hiện "online".
              </p>
              <p>
                TCP chỉ biết có vấn đề khi nó <b>gửi dữ liệu mà không nhận được ACK</b>. Một kết nối im lặng có thể "chết" hàng giờ mà không
                ai hay: <b>half-open</b>.
              </p>
            </>
          ),
          log: log.warn('link down (không ai được báo)'),
        },
        () => {
          s.link = false;
          s.outage = [CUT, END];
          s.pkt = null;
          setTruth();
        },
      );
    } else if (e.kind === 'restore') {
      restoreDone = true;
      link = true;
      r.step(
        {
          title: `t = ${t} s: cắm dây lại`,
          note: connected ? (
            <p>
              Mạng thông trở lại. Nhưng kết nối cũ có sống lại không? Dòng NAT của nó {natOk ? 'vẫn còn' : 'đã bị xoá lúc im lặng'}, nên{' '}
              {natOk ? 'may mắn là còn dùng được.' : <b>kết nối cũ vẫn chết</b>}. Client vẫn không biết gì, vẫn hiện "online".
            </p>
          ) : (
            <p>Mạng thông trở lại. Client đang trong thời gian chờ backoff; lần thử tới sẽ thành công.</p>
          ),
          log: log.ok('link up'),
        },
        () => {
          s.link = true;
          s.outage = [CUT, RESTORE];
          s.pkt = null;
          setTruth();
        },
      );
    } else if (e.kind === 'msg') {
      msgDone = true;
      if (connected && pathOk()) {
        touch(t);
        mark(t, 'msg-ok');
        r.step(
          {
            title: `t = ${t} s: bạn bè gửi tin, nhận ngay`,
            note: <p>Server đẩy tin xuống qua kết nối đang thông, client hiện ngay. Gói tin cũng làm mới dòng NAT.</p>,
            code: 'client:@show',
            log: log.ok('← tin mới (nhận ngay)'),
          },
          () => {
            s.inbox.push(`tin bạn gửi @${MSG}s (nhận ngay)`);
            s.pkt = { key: 'msg', x: X_C, text: 'tin mới', tone: 'ok' };
          },
        );
      } else {
        msgPending = true;
        mark(t, 'msg-lost');
        r.step(
          {
            title: `t = ${t} s: bạn bè gửi tin... nhưng không tới`,
            note: connected ? (
              <>
                <p>
                  Server ghi tin vào socket. Kernel server gửi đi, gói tin rơi {link ? 'ở router (không còn dòng NAT)' : 'ở chỗ dây bị rút'}.
                  Không có ACK, kernel server <b>âm thầm gửi lại</b> với khoảng cách tăng dần, và chỉ báo lỗi cho app sau ~15 phút
                  (tcp_retries2).
                </p>
                <p>
                  Phía client: app vẫn hiện "online" và <b>không có tin nào</b>. Người dùng tưởng bạn mình im lặng.
                </p>
              </>
            ) : (
              <p>
                Client đang mất kết nối. Server lưu tin vào database; khi client nối lại và gửi <code>sync</code>, nó sẽ nhận được.
              </p>
            ),
            log: log.warn(connected ? '→ tin mới: rơi giữa đường, server TCP gửi lại âm thầm' : 'tin mới: lưu chờ client sync'),
          },
          () => {
            s.pkt = { key: 'msg', x: link ? X_R + 60 : X_CUT, text: 'tin ✗', tone: 'danger' };
            if (connected) s.server = { text: 'ESTAB · gửi lại', tone: 'kernel' };
          },
        );
      }
    } else if (e.kind === 'send') {
      sendDone = true;
      if (connected && pathOk()) {
        touch(t);
        mark(t, 'send');
        r.step(
          {
            title: `t = ${t} s: bạn gửi tin, mọi thứ bình thường`,
            note: <p>Kết nối đang thông nên tin đi ngay. Nhờ heartbeat, client luôn biết chắc mình đang online thật.</p>,
            log: log.ok('→ tin của bạn: đã gửi'),
          },
          () => {
            s.pkt = { key: 'send', x: X_CUT, text: 'tin của bạn', tone: 'app' };
          },
        );
      } else if (connected) {
        // không heartbeat: gửi dữ liệu mới lộ ra
        mark(t, 'send');
        mark(t, 'detect');
        connected = false;
        detected = true;
        const late = msgPending;
        msgPending = false;
        r.step(
          {
            title: `t = ${t} s: bạn gõ tin, giờ mới lộ ra kết nối đã chết`,
            note: (
              <>
                <p>
                  Gói tin của bạn đi ra; router không còn dòng NAT cũ nên cấp cổng mới. Server nhận segment từ một cổng lạ, không thuộc kết
                  nối nào, và trả <b>RST</b>. Kernel client nhận RST, socket báo lỗi <code>ECONNRESET</code>: app giờ mới biết.
                </p>
                <p>
                  Nếu bạn không gõ gì, có thể <b>hàng giờ</b> không ai phát hiện. (Nếu server bỏ gói thay vì trả RST, client còn phải chờ
                  thêm ~15 phút gửi lại.) {late && <>Tin nhắn lúc {MSG} s đã trễ ít nhất {t - MSG} s.</>}
                </p>
              </>
            ),
            code: 'client:@onclose',
            log: [log.warn('← RST: ECONNRESET'), log.app('kết nối đóng → reconnect')],
          },
          () => {
            s.client = { text: 'ECONNRESET', tone: 'danger' };
            s.pkt = { key: 'send', x: X_C, text: 'RST', tone: 'danger' };
            port += 1;
            s.nat.push({ inside: `.1.10:${52300 + s.conn}`, outside: `pub:${port}`, last: t, dead: true });
            if (s.nat.length > 3) s.nat.shift();
            setTruth();
          },
        );
        // tự nối lại ngay (mạng đang thông)
        r.step(
          {
            title: `t = ${t} s: nối lại và lấy tin đã lỡ`,
            note: (
              <p>
                App kết nối lại ngay và <code>sync</code>.{' '}
                {late ? (
                  <>
                    Tin lúc {MSG} s cuối cùng cũng hiện, <b>trễ {t - MSG} s</b>.
                  </>
                ) : null}{' '}
                Có heartbeat thì việc này đã xảy ra sớm hơn nhiều, trước cả khi người dùng phải gõ gì.
              </p>
            ),
            code: 'client:@sync',
            log: log.ok('reconnect OK'),
          },
          () => {
            openConn(t + 1);
            s.t = t + 1;
            if (late) {
              s.inbox.push(`tin bạn gửi @${MSG}s (trễ ${t + 1 - MSG}s)`);
              mark(t + 1, 'msg-ok');
            }
            mark(t + 1, 'retry-ok');
            s.pkt = { key: 'reopen', x: X_C, text: 'kết nối mới', tone: 'ok' };
            setTruth();
          },
        );
        nextPing = null;
        natExpDone = true;
      } else {
        // đang trong lúc nối lại
        mark(t, 'send');
        r.step(
          {
            title: `t = ${t} s: bạn gõ tin khi đang mất kết nối`,
            note: <p>App biết mình đang offline nên giữ tin trong hàng đợi gửi, hiện "đang chờ gửi", và gửi ngay khi nối lại được.</p>,
          },
          () => {
            s.pkt = null;
          },
        );
      }
    }
  }

  /* ---------- Keepalive vs heartbeat ---------- */
  r.step(
    {
      title: 'Còn TCP keepalive thì sao?',
      note: (
        <>
          <p>
            Kernel có sẵn <b>TCP keepalive</b>: khi socket im lặng, kernel gửi gói dò rỗng. Nhưng mặc định trên Linux nó chỉ bắt đầu sau{' '}
            <b>2 giờ</b> im lặng, dò 9 lần cách 75 s, tức ~2 giờ 11 phút mới phát hiện. Router NAT đã xoá dòng từ lâu.
          </p>
          <p>
            Có thể chỉnh nhỏ lại cho từng socket (<code>SO_KEEPALIVE</code> + <code>TCP_KEEPIDLE</code>), và nó giữ được NAT. Nhưng nó chỉ
            chứng minh <b>kernel</b> bên kia còn sống: một server bị treo (deadlock, GC dài) vẫn trả lời keepalive. Ping/pong ở tầng app chứng
            minh <b>chính tiến trình</b> còn xử lý được tin, và đi qua được cả proxy/load balancer (keepalive chỉ có hiệu lực từng chặng TCP).
          </p>
        </>
      ),
      code: 'keepalive.sh:2-7',
    },
    () => {
      s.pkt = null;
      s.t = END;
    },
  );

  r.step(
    {
      title: 'Phía server: dọn socket "ma"',
      note: (
        <>
          <p>
            Half-open ở phía server còn tệ hơn: mỗi socket "ma" giữ một file descriptor, buffer kernel và bộ nhớ app; người dùng vẫn hiện
            "online"; tin gửi cho họ rơi vào hố đen trong ~15 phút. Với một triệu client di động, số socket ma có thể chiếm phần lớn.
          </p>
          <p>
            Mẫu phổ biến: mỗi 30 s đánh dấu <code>isAlive = false</code> rồi gửi ping; pong về thì đặt lại <code>true</code>. Tới vòng
            sau mà vẫn <code>false</code> thì huỷ kết nối ngay (<code>terminate()</code> của <code>ws</code>, đóng <code>NetConn()</code>{' '}
            trong Go, <code>Abort()</code> trong .NET), không chờ close frame vì đầu kia có thể không còn để trả lời. ASP.NET Core 9 có sẵn{' '}
            <code>KeepAliveTimeout</code> làm đúng việc này. Phát hiện trong 30–60 s.
          </p>
          {s.server.text.includes('gửi lại') && (
            <p className="muted">
              Trong mô phỏng này server vẫn đang "{s.server.text}": không có vòng kiểm tra như trên, nó sẽ ôm socket đó tới khi kernel bỏ
              cuộc.
            </p>
          )}
        </>
      ),
      code: 'server:@sweep',
      log: log.app('server: không pong sau 1 vòng → huỷ kết nối'),
    },
    () => {
      s.pkt = null;
    },
  );

  const got = s.inbox.join('; ') || 'không nhận được';
  r.step(
    {
      title: hbOn ? `Tổng kết: heartbeat ${I} s` : 'Tổng kết: không heartbeat',
      note: (
        <>
          <p>
            Tin nhắn của bạn bè: <b>{got}</b>.{' '}
            {hbOn
              ? `Heartbeat phát hiện sự cố trong tối đa ${I + P} s, rồi tự nối lại với backoff.`
              : 'Không heartbeat: kết nối chết mà không ai biết cho tới khi người dùng tự gửi gì đó.'}
          </p>
          <p>
            Chọn interval: ngắn hơn timeout NAT/load balancer (thường 15–30 s là an toàn), đủ dài để không tốn pin và băng thông. Thử trong
            Inputs: tắt heartbeat, đổi sang "NAT hết hạn", hoặc đặt interval 35–40 s (lớn hơn {NAT_TO} s) để thấy heartbeat thưa quá cũng
            không giữ được NAT.
          </p>
        </>
      ),
      log: log.ok(hbOn ? `heartbeat ${I}s: ${got}` : `không heartbeat: ${got}`),
    },
    () => {
      s.pkt = null;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TX0 = 70;
const TX1 = 920;
const tx = (t: number) => TX0 + (t / END) * (TX1 - TX0);

function MarkIcon({ kind, x }: { kind: MarkKind; x: number }): ReactNode {
  switch (kind) {
    case 'ping-ok':
      return <circle cx={x} cy={252} r={5} className="tone-ok" style={{ fill: 'var(--tone)' }} />;
    case 'ping-lost':
      return (
        <text x={x} y={257} textAnchor="middle" fontSize={15} style={{ fill: 'var(--c-danger)' }}>
          ✗
        </text>
      );
    case 'retry-fail':
      return <rect x={x - 4} y={248} width={8} height={8} className="tone-danger" style={{ fill: 'transparent', stroke: 'var(--tone)', strokeWidth: 1.5 }} />;
    case 'retry-ok':
      return <rect x={x - 5} y={247} width={10} height={10} rx={2} className="tone-ok" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 2 }} />;
    case 'msg-ok':
      return <path d={`M${x},${300} l6,6 l-6,6 l-6,-6 z`} className="tone-ok" style={{ fill: 'var(--tone)' }} />;
    case 'msg-lost':
      return <path d={`M${x},${300} l6,6 l-6,6 l-6,-6 z`} className="tone-danger" style={{ fill: 'var(--tone)' }} />;
    case 'send':
      return <path d={`M${x},${300} l6,6 l-6,6 l-6,-6 z`} className="tone-app" style={{ fill: 'var(--tone)' }} />;
    case 'detect':
      return <line x1={x} x2={x} y1={240} y2={322} style={{ stroke: 'var(--c-kernel)', strokeWidth: 2, strokeDasharray: '3 3' }} />;
  }
  return null;
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const hbOn = inputs.heartbeat !== false;
  const I = Math.max(5, Math.min(40, Number(inputs.interval ?? 10)));
  const row = (k: string, v: ReactNode, tone?: string) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, lineHeight: '20px' }}>
      <span style={{ color: 'var(--muted)' }}>{k}</span>
      <b style={{ fontFamily: 'var(--mono)', fontSize: 12, fontWeight: 600, color: tone }}>{v}</b>
    </div>
  );
  return (
    <Stage label="Heartbeat và kết nối half-open">
      {/* Ba máy */}
      <Box x={20} y={30} w={210} h={170} title="Client (app chat)" sub={`${C_IP}`} tone="app" />
      <Pill x={34} y={80} text={`TCP: ${s.client.text}`} tone={s.client.tone} />
      <Label x={34} y={124} size={14}>
        UI hiện:{' '}
        {s.client.text.startsWith('CLOSED') ? 'đang kết nối lại…' : s.client.text === 'ECONNRESET' ? 'mất kết nối' : s.conn ? '● online' : '-'}
      </Label>
      <Box x={385} y={30} w={190} h={170} title="Router NAT" sub={`${PUB} · xoá sau ${NAT_TO}s`} tone="net" />
      <Pill x={399} y={80} text={s.link ? 'dây: đang cắm' : 'dây: BỊ RÚT'} tone={s.link ? 'ok' : 'danger'} solid={!s.link} />
      <Box x={730} y={30} w={210} h={170} title="Server" sub="203.0.113.10:443" tone="kernel" />
      <Pill x={744} y={80} text={`TCP: ${s.server.text}`} tone={s.server.tone} />
      <Wire from={[230, 160]} to={[385, 160]} tone="net" />
      <Wire from={[575, 160]} to={[730, 160]} tone={s.link ? 'net' : 'danger'} dashed={!s.link} />
      {!s.link && (
        <text x={X_CUT} y={150} textAnchor="middle" fontSize={20} style={{ fill: 'var(--c-danger)' }}>
          ✂
        </text>
      )}
      {s.pkt && <Packet key={s.pkt.key} x={s.pkt.x} y={182} layers={[{ text: s.pkt.text, tone: s.pkt.tone }]} />}
      <Label x={480} y={20} anchor="middle" size={15} weight={700}>
        t = {s.t} s · thực tế: {s.truth.text}
      </Label>

      {/* Dòng thời gian */}
      <Label x={20} y={256} size={13} tone="muted">
        ping
      </Label>
      <Label x={20} y={310} size={13} tone="muted">
        tin
      </Label>
      <Label x={20} y={284} size={13} tone="muted">
        mạng
      </Label>
      <line x1={TX0} x2={TX1} y1={280} y2={280} style={{ stroke: 'var(--c-ok)', strokeWidth: 3, opacity: 0.5 }} />
      {s.outage && (
        <line x1={tx(s.outage[0])} x2={tx(s.outage[1])} y1={280} y2={280} style={{ stroke: 'var(--c-danger)', strokeWidth: 5 }} />
      )}
      {s.marks.map((m) => (
        <g key={m.id}>{MarkIcon({ kind: m.kind, x: tx(m.t) })}</g>
      ))}
      <line x1={TX0} x2={TX1} y1={326} y2={326} style={{ stroke: 'var(--line-2)' }} />
      {Array.from({ length: END / 10 + 1 }).map((_, i) => (
        <text key={i} x={tx(i * 10)} y={342} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
          {i * 10}s
        </text>
      ))}
      <line x1={tx(s.t)} x2={tx(s.t)} y1={238} y2={328} style={{ stroke: 'var(--c-danger)', strokeWidth: 1.5, transition: 'all var(--dur)' }} />

      {/* Bảng */}
      <Html x={20} y={358} w={290} h={172}>
        <div className="minitable tone-net" style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">Bảng NAT (router)</div>
          <table>
            <thead>
              <tr>
                <th>bên trong</th>
                <th>bên ngoài</th>
                <th>gói cuối</th>
              </tr>
            </thead>
            <tbody>
              {s.nat.length === 0 ? (
                <tr>
                  <td colSpan={3} className="minitable-empty">
                    (trống)
                  </td>
                </tr>
              ) : (
                s.nat.map((n, i) => (
                  <tr key={i} style={{ opacity: n.dead ? 0.45 : 1, textDecoration: n.dead ? 'line-through' : 'none' }}>
                    <td>{n.inside}</td>
                    <td>{n.outside}</td>
                    <td>{n.last}s</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Html>
      <Html x={325} y={358} w={300} h={172}>
        <div className="minitable tone-app" style={{ height: '100%', boxSizing: 'border-box', padding: '4px 10px' }}>
          <div style={{ fontWeight: 600, marginBottom: 2 }}>Heartbeat {hbOn ? `· mỗi ${I}s, chờ pong ${P}s` : '· TẮT'}</div>
          {row('pong gần nhất', s.hb.last === null ? '-' : `${s.hb.last}s`)}
          {row('ping kế tiếp', s.hb.next === null ? '-' : `${s.hb.next}s`)}
          {row('đang chờ pong tới', s.hb.wait === null ? '-' : `${s.hb.wait}s`, s.hb.wait !== null ? 'var(--c-danger)' : undefined)}
          {row('backoff nối lại', s.hb.backoff === null ? '-' : `${s.hb.backoff}s`)}
          {row('số lần thử nối lại', s.hb.tries)}
          {row('kết nối số', s.conn)}
        </div>
      </Html>
      <Html x={640} y={358} w={300} h={172}>
        <div className={`minitable tone-${s.truth.tone}`} style={{ height: '100%', boxSizing: 'border-box', padding: '4px 10px' }}>
          <div style={{ fontWeight: 600, marginBottom: 2 }}>Ai nghĩ gì?</div>
          {row('client nghĩ', s.client.text)}
          {row('server nghĩ', s.server.text)}
          {row('thực tế', s.truth.text, `var(--c-${s.truth.tone})`)}
          <div style={{ color: 'var(--muted)', marginTop: 4 }}>Tin nhắn đã nhận:</div>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: '17px' }}>{s.inbox.length ? s.inbox.join(', ') : '(chưa có)'}</div>
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao TCP không tự biết kết nối đã chết?</h2>
      <p>
        Kết nối TCP không phải một sợi dây. Nó chỉ là <b>trạng thái trong bộ nhớ</b> ở hai đầu (và ở các thiết bị giữa đường như NAT,
        firewall, load balancer). Khi không có gói nào được gửi, không có gì để "đứt". TCP chỉ phát hiện sự cố khi nó gửi dữ liệu mà{' '}
        <b>không nhận được ACK</b>, và kể cả khi đó nó vẫn kiên nhẫn gửi lại khoảng 15 phút mới báo lỗi.
      </p>
      <p>
        Kết quả là <b>kết nối half-open</b>: một hoặc cả hai bên tưởng kết nối còn sống. Server giữ socket "ma", vẫn đánh dấu người dùng
        online; client không nhận được tin mà cũng không biết để kết nối lại.
      </p>

      <h2>Những thứ "giết" kết nối im lặng</h2>
      <ul>
        <li>Rút dây, Wi-Fi rớt, điện thoại chuyển từ Wi-Fi sang 4G (đổi IP).</li>
        <li>Router NAT / firewall xoá dòng trạng thái sau thời gian im lặng (thường 30 s – 5 phút với UDP, vài phút tới vài giờ với TCP).</li>
        <li>
          Load balancer cắt kết nối rảnh (AWS ALB mặc định 60 s, AWS NLB 350 s, nginx <code>proxy_read_timeout</code> 60 s). Hết idle
          timeout, NLB lặng lẽ xoá luồng mà không báo hai đầu; chỉ gói gửi sau đó mới nhận RST.
        </li>
        <li>Máy bên kia mất điện hoặc kernel panic: không kịp gửi FIN hay RST.</li>
      </ul>

      <h2>TCP keepalive vs heartbeat ở tầng ứng dụng</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>TCP keepalive</th>
            <th>App heartbeat (ping/pong)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Ai làm</td>
            <td>Kernel, phải bật SO_KEEPALIVE</td>
            <td>Code của bạn hoặc thư viện (WebSocket ping, gRPC keepalive, MQTT PINGREQ)</td>
          </tr>
          <tr>
            <td>Mặc định Linux</td>
            <td>2 giờ im lặng + 9 × 75 s</td>
            <td>Bạn chọn, thường 10–30 s</td>
          </tr>
          <tr>
            <td>Chứng minh</td>
            <td>Kernel bên kia còn sống</td>
            <td>Tiến trình bên kia còn xử lý được tin</td>
          </tr>
          <tr>
            <td>Qua proxy / LB</td>
            <td>Chỉ chặng TCP đầu tiên</td>
            <td>Đi xuyên tới server ứng dụng thật</td>
          </tr>
        </tbody>
      </table>

      <h2>Một heartbeat tốt</h2>
      <ul>
        <li>
          <b>Interval</b> ngắn hơn timeout nhỏ nhất trên đường (NAT, LB), ví dụ 20–25 s nếu LB cắt ở 60 s.
        </li>
        <li>
          <b>Timeout</b> chờ pong: vài giây, hoặc "lỡ 2–3 pong liên tiếp" để tránh báo nhầm khi mạng chỉ chậm thoáng qua.
        </li>
        <li>Cả hai phía cùng kiểm tra: server đóng socket của client im lặng quá 2–3 interval, giải phóng tài nguyên và cập nhật trạng thái online.</li>
        <li>
          Kết nối lại với <b>exponential backoff + jitter</b>, có giới hạn trên; sau khi nối lại phải <b>đồng bộ</b> dữ liệu đã lỡ (since=lastId).
        </li>
        <li>Trên di động: interval dài hơn để tiết kiệm pin, hoặc dựa vào push notification của hệ điều hành.</li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Socket còn ESTABLISHED nghĩa là kết nối còn sống."</b> Không: đó chỉ là trạng thái kernel ghi nhớ.
        </li>
        <li>
          <b>"Đã bật TCP keepalive là đủ."</b> Với giá trị mặc định thì gần như vô dụng cho NAT và LB.
        </li>
        <li>
          <b>"Server crash thì client sẽ nhận lỗi ngay."</b> Chỉ khi tiến trình chết mà kernel còn (kernel gửi FIN/RST). Mất điện cả máy thì
          không ai gửi gì.
        </li>
      </ul>

      <h2>Đánh đổi: phát hiện nhanh hay báo nhầm?</h2>
      <p>
        Mọi bộ phát hiện lỗi qua mạng đều chỉ <b>đoán</b>: "không nghe thấy" có thể là chết, cũng có thể là mạng chậm, GC dừng 3 giây, CPU
        bị throttle. Thời gian phát hiện ≈ <code>interval + timeout</code>. Giảm nó thì tăng báo nhầm (false positive) và tăng tải; tăng nó
        thì người dùng chờ lâu hơn. Cách giảm báo nhầm: đòi lỡ 2–3 nhịp liên tiếp, hoặc dùng bộ phát hiện thích nghi (phi accrual của
        Cassandra/Akka đo phân bố khoảng cách giữa các heartbeat).
      </p>
      <p>
        Báo nhầm nguy hiểm nhất khi heartbeat quyết định <b>quyền</b>: leader bị tưởng là chết (vì GC dài), cụm bầu leader mới, leader cũ
        tỉnh dậy vẫn tưởng mình là leader: hai leader cùng ghi. Lời giải là lease có hạn + fencing token (bài{' '}
        <a href="#/lesson/distributed-lock">Distributed lock</a>, <a href="#/lesson/raft">Raft</a>).
      </p>

      <h2>Heartbeat ở khắp nơi trong backend</h2>
      <table>
        <thead>
          <tr>
            <th>Hệ thống</th>
            <th>Heartbeat</th>
            <th>Hết hạn thì</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Kafka consumer group</td>
            <td>
              <code>heartbeat.interval.ms</code> (3 s), <code>session.timeout.ms</code> (45 s)
            </td>
            <td>Bị loại khỏi group, rebalance chia lại partition</td>
          </tr>
          <tr>
            <td>Kafka: xử lý quá chậm</td>
            <td>
              <code>max.poll.interval.ms</code> (5 phút)
            </td>
            <td>Thread vẫn heartbeat nhưng không poll: vẫn bị coi là chết</td>
          </tr>
          <tr>
            <td>Raft / etcd</td>
            <td>Leader gửi AppendEntries rỗng; lease của client</td>
            <td>Follower hết election timeout → bầu leader mới; lease hết → key bị xoá</td>
          </tr>
          <tr>
            <td>Kubernetes</td>
            <td>Kubelet cập nhật Lease của node; liveness probe</td>
            <td>Node NotReady → pod bị dời; liveness fail → container bị restart</td>
          </tr>
          <tr>
            <td>gRPC</td>
            <td>
              HTTP/2 PING: <code>keepalive_time_ms</code>, <code>keepalive_timeout_ms</code>
            </td>
            <td>Đóng kết nối, client chọn kết nối khác</td>
          </tr>
        </tbody>
      </table>
      <p className="muted">
        Bài học chung: heartbeat nên chứng minh đúng thứ bạn cần biết. Kafka tách <code>max.poll.interval.ms</code> chính vì "thread
        heartbeat còn sống" không có nghĩa là "consumer còn xử lý được".
      </p>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Kết nối TCP half-open là gì, phát hiện bằng cách nào?</b> Một bên tưởng kết nối còn sống trong khi bên kia đã chết hoặc
          đường đi đã mất (NAT xoá dòng, mất điện). Phát hiện bằng app heartbeat có timeout, TCP keepalive đã chỉnh nhỏ, hoặc{' '}
          <code>TCP_USER_TIMEOUT</code> khi đang có dữ liệu chờ ACK.
        </li>
        <li>
          <b>Vì sao không chỉ dựa vào TCP keepalive?</b> Mặc định 2 giờ; chỉ chứng minh kernel bên kia sống; chỉ có hiệu lực từng chặng
          qua proxy.
        </li>
        <li>
          <b>Chọn interval thế nào?</b> Nhỏ hơn idle timeout nhỏ nhất trên đường (NAT, LB), cộng biên an toàn; cân với pin/băng thông và
          số kết nối × tần suất ở server.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Timer của từng socket: keepalive, on (retransmit), off
ss -tno state established

# Thử half-open: mở kết nối, rồi chặn gói (thay cho rút dây)
nc example.com 80                        # cửa sổ 1, để im
sudo iptables -A OUTPUT -d <ip> -j DROP  # cửa sổ 2
ss -tno dst <ip>                         # vẫn ESTAB!

# Bảng conntrack (NAT/firewall của Linux) và thời gian còn lại của mỗi dòng
sudo conntrack -L -p tcp | head
sysctl net.netfilter.nf_conntrack_tcp_timeout_established`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/nat">NAT</a>, <a href="#/lesson/websocket">WebSocket</a>, <a href="#/lesson/tcp-teardown">TCP teardown</a>,{' '}
        <a href="#/lesson/chat-realtime">Chat & gọi P2P</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'heartbeat',
  section: 'net',
  order: 181,
  stage: 8,
  level: 'Middle',
  title: 'Heartbeat & phát hiện kết nối chết',
  short: 'Heartbeat',
  summary: 'Rút dây mạng thì TCP không báo gì. Heartbeat (ping/pong) giúp phát hiện kết nối chết và giữ dòng NAT còn sống.',
  code: [
    { name: 'client', lang: 'go', source: '', variants: CLIENT, caption: 'Heartbeat + kết nối lại có backoff' },
    { name: 'keepalive.sh', lang: 'shell', source: KEEPALIVE_SH, caption: 'TCP keepalive và các timer của kernel' },
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Server dọn kết nối chết' },
  ],
  inputs: [
    { key: 'heartbeat', label: 'Heartbeat (ping/pong)', type: 'toggle' },
    { key: 'interval', label: 'Interval ping (giây)', type: 'range', min: 5, max: 40, step: 5 },
    {
      key: 'failure',
      label: 'Sự cố',
      type: 'select',
      options: [
        { value: 'cable', label: `Rút dây mạng (giây ${CUT} → ${RESTORE})` },
        { value: 'nat', label: `NAT xoá dòng sau ${NAT_TO} s im lặng` },
      ],
    },
  ],
  defaults: { heartbeat: true, interval: 10, failure: 'cable' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'ok', label: 'Ping/pong thành công, kết nối thông' },
    { tone: 'danger', label: 'Mất gói / mất mạng' },
    { tone: 'kernel', label: 'Phát hiện chết, đang nối lại' },
    { tone: 'app', label: 'Tin bạn gửi' },
    { tone: 'net', label: 'NAT / mạng' },
  ],
};

export default lesson;
