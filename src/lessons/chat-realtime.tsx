import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire, type PacketLayer } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Where = 'a' | 'natA' | 'inet' | 'natB' | 'b' | 'chat' | 'stun' | 'turn';

interface Stat {
  text: string;
  tone: Tone;
}

interface S {
  natA: string[][];
  natB: string[][];
  natAHl: number;
  natBHl: number;
  pkt: null | { key: string; at: Where; layers: PacketLayer[]; caption?: string };
  hl: string[];
  aStat: Stat;
  bStat: Stat;
  aMsg: string;
  bMsg: string;
  online: string[];
  phase: number;
  path: string;
  link: 'none' | 'direct' | 'turn';
}

const A_PRIV = '192.168.1.10';
const A_PUB = '113.22.5.7';
const B_PRIV = '192.168.0.5';
const B_PUB = '14.232.8.9';

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'server.go',
    source: `// server.go: chat relay + signaling (coder/websocket)
var online sync.Map // userId -> *websocket.Conn

func handleWS(w http.ResponseWriter, r *http.Request) { «conn»
	user := auth(r) // token trong URL/cookie «conn»
	c, err := websocket.Accept(w, r, nil) // TLS (wss) kết thúc ở LB
	if err != nil {
		return
	}
	online.Store(user, c) «conn»
	defer online.CompareAndDelete(user, c) // đừng xoá socket mới «close»
	defer c.CloseNow()
	ctx := r.Context()
	go heartbeat(ctx, c)
	for { «onmsg»
		var msg Msg
		if err := wsjson.Read(ctx, c, &msg); err != nil { «parse»
			return
		}
		if msg.Type == "chat" {
			db.Upsert(ctx, msg.ID, msg) // lưu trước; id trùng → không lưu lại «save»
		}
		if peer, ok := online.Load(msg.To); ok { «peer»
			msg.From = user
			wsjson.Write(ctx, peer.(*websocket.Conn), msg) «fwd»
		} else {
			push.Notify(ctx, msg.To, msg) // offline → push «push»
		}
	}
}

func heartbeat(ctx context.Context, c *websocket.Conn) { // heartbeat mỗi 25s «hb»
	for range time.Tick(25 * time.Second) { «hb»
		pctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		err := c.Ping(pctx) // gửi ping, chờ pong «hb»
		cancel()
		if err != nil {
			c.CloseNow() // không pong → terminate «hb»
			return
		}
	}
}
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts: chat relay + signaling (thư viện ws)
import { WebSocketServer, WebSocket } from "ws";
const wss = new WebSocketServer({ port: 8080 }); // TLS (wss) kết thúc ở LB
const online = new Map<string, WebSocket>(); // userId -> socket
const alive = new WeakMap<WebSocket, boolean>();

wss.on("connection", (ws, req) => { «conn»
  const user = auth(req); // token trong URL/cookie «conn»
  online.set(user, ws); «conn»
  alive.set(ws, true);
  ws.on("pong", () => alive.set(ws, true)); «hb»
  ws.on("message", async (raw) => { «onmsg»
    const msg = JSON.parse(raw.toString()); «parse»
    if (msg.type === "chat") await db.upsert(msg.id, msg); // lưu trước; id trùng → không lưu lại «save»
    const peer = online.get(msg.to); «peer»
    if (peer) peer.send(JSON.stringify({ ...msg, from: user })); «fwd»
    else await push.notify(msg.to, msg); // offline → push «push»
  });
  ws.on("close", () => { if (online.get(user) === ws) online.delete(user); }); // đừng xoá socket mới «close»
});

setInterval(() => { // heartbeat mỗi 25s «hb»
  for (const ws of wss.clients) { «hb»
    if (!alive.get(ws)) { ws.terminate(); continue; } // không pong → terminate «hb»
    alive.set(ws, false); «hb»
    ws.ping(); «hb»
  }
}, 25_000);
`,
  },
  java: {
    file: 'ChatHandler.java',
    source: `// ChatHandler.java: chat relay + signaling (Spring WebSocket)
@Component
@RequiredArgsConstructor
class ChatHandler extends TextWebSocketHandler {
  private final Map<String, WebSocketSession> online = new ConcurrentHashMap<>(); // userId -> session
  private final MessageRepo db;
  private final PushService push;
  private final ObjectMapper json;

  @Override
  public void afterConnectionEstablished(WebSocketSession ws) { «conn»
    String user = ws.getPrincipal().getName(); // token kiểm tra lúc handshake «conn»
    ws.getAttributes().put("alive", true);
    online.put(user, ws); «conn»
  }

  @Override
  protected void handleTextMessage(WebSocketSession ws, TextMessage raw) throws Exception { «onmsg»
    ChatMsg msg = json.readValue(raw.getPayload(), ChatMsg.class); «parse»
    if (msg.type().equals("chat")) db.upsert(msg.id(), msg); // lưu trước; id trùng → không lưu lại «save»
    WebSocketSession peer = online.get(msg.to()); «peer»
    if (peer != null) peer.sendMessage(new TextMessage(json.writeValueAsString(msg.withFrom(ws.getPrincipal().getName())))); «fwd»
    else push.notify(msg.to(), msg); // offline → push «push»
  }

  @Override
  public void afterConnectionClosed(WebSocketSession ws, CloseStatus status) {
    online.remove(ws.getPrincipal().getName(), ws); // đừng xoá socket mới «close»
  }

  @Override
  protected void handlePongMessage(WebSocketSession ws, PongMessage pong) { ws.getAttributes().put("alive", true); } «hb»

  @Scheduled(fixedRate = 25_000) // heartbeat mỗi 25s «hb»
  void heartbeat() throws IOException { «hb»
    for (WebSocketSession ws : online.values()) { «hb»
      if (ws.getAttributes().put("alive", false) == Boolean.FALSE) { ws.close(CloseStatus.SESSION_NOT_RELIABLE); continue; } // không pong «hb»
      ws.sendMessage(new PingMessage()); «hb»
    }
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: chat relay + signaling (ASP.NET Core WebSockets, .NET 9)
var app = builder.Build();
var online = new ConcurrentDictionary<string, WebSocket>(); // userId -> socket
app.UseWebSockets(new WebSocketOptions {
    KeepAliveInterval = TimeSpan.FromSeconds(25), // heartbeat: ping mỗi 25s «hb»
    KeepAliveTimeout = TimeSpan.FromSeconds(25),  // không pong → abort socket «hb»
});

app.Map("/", async (HttpContext ctx, IMessageRepo db, IPushService push) => { «conn»
    var user = Auth(ctx); // token trong URL/cookie «conn»
    using var ws = await ctx.WebSockets.AcceptWebSocketAsync(); // TLS (wss) kết thúc ở LB
    online[user] = ws; «conn»
    var buf = new byte[64 * 1024];
    try {
        while (true) { «onmsg»
            var r = await ws.ReceiveAsync(buf.AsMemory(), ctx.RequestAborted);
            if (r.MessageType == WebSocketMessageType.Close) break;
            var msg = JsonSerializer.Deserialize<ChatMsg>(buf.AsSpan(0, r.Count))!; «parse»
            if (msg.Type == "chat") await db.UpsertAsync(msg.Id, msg); // lưu trước; id trùng → không lưu lại «save»
            if (online.TryGetValue(msg.To, out var peer)) «peer»
                await peer.SendAsync(JsonSerializer.SerializeToUtf8Bytes(msg with { From = user }), «fwd»
                    WebSocketMessageType.Text, true, CancellationToken.None);
            else await push.NotifyAsync(msg.To, msg); // offline → push «push»
        }
    } finally {
        online.TryRemove(KeyValuePair.Create(user, ws)); // đừng xoá socket mới «close»
    }
});
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: chat relay + signaling (axum ws + tokio)
async fn ws_handler(ws: WebSocketUpgrade, AuthUser(user): AuthUser, State(app): State<App>) -> Response { «conn»
    ws.on_upgrade(move |socket| client(socket, user, app)) // token kiểm tra lúc handshake «conn»
}

async fn client(socket: WebSocket, user: String, app: App) {
    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<Message>(); // hàng đợi gửi của socket này
    app.online.insert(user.clone(), tx.clone()); // userId -> tx «conn»
    let mut tick = tokio::time::interval(Duration::from_secs(25)); // heartbeat mỗi 25s «hb»
    let mut alive = true;
    loop {
        tokio::select! {
            _ = tick.tick() => { «hb»
                if !alive { break; } // không pong → terminate «hb»
                alive = false;
                if sink.send(Message::Ping(Bytes::new())).await.is_err() { break; } «hb»
            }
            Some(out) = rx.recv() => if sink.send(out).await.is_err() { break; },
            frame = stream.next() => match frame { «onmsg»
                Some(Ok(Message::Pong(_))) => alive = true, «hb»
                Some(Ok(Message::Text(raw))) => on_message(&app, &user, raw.as_str()).await,
                _ => break,
            },
        }
    }
    app.online.remove_if(&user, |_, t| t.same_channel(&tx)); // đừng xoá socket mới «close»
}

async fn on_message(app: &App, user: &str, raw: &str) {
    let Ok(mut msg) = serde_json::from_str::<ChatMsg>(raw) else { return }; «parse»
    if msg.kind == "chat" { app.db.upsert(&msg.id, &msg).await.ok(); } // lưu trước; id trùng → không lưu lại «save»
    if let Some(peer) = app.online.get(&msg.to) { «peer»
        msg.from = user.to_string();
        peer.send(Message::Text(serde_json::to_string(&msg).unwrap().into())).ok(); «fwd»
    } else {
        app.push.notify(&msg.to, &msg).await; // offline → push «push»
    }
}
`,
  },
};

const CLIENT_WS = `// client-ws.js: chạy trên máy A và máy B
const ws = new WebSocket("wss://chat.vn/?token=" + token);
ws.onopen = () => setStatus("online");
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  if (msg.type === "chat") render(msg);
  if (msg.type === "signal") onSignal(msg);   // dùng cho P2P
};
ws.onclose = () => setTimeout(reconnect, 1000 + Math.random() * 2000);

function send(to, text) {
  ws.send(JSON.stringify({ type: "chat", id: crypto.randomUUID(), to, text }));
}
`;

const CLIENT_P2P = `// client-p2p.js: WebRTC data channel, máy A gọi máy B
const pc = new RTCPeerConnection({
  iceServers: [
    { urls: "stun:stun.chat.vn:3478" },
    { urls: "turn:turn.chat.vn:3478", username: "u", credential: "p" },
  ],
});
const chan = pc.createDataChannel("chat");

// 1. Mỗi candidate tìm được (host, srflx nhờ STUN, relay nhờ TURN)
pc.onicecandidate = (e) => e.candidate &&
  ws.send(JSON.stringify({ type: "signal", to: "B", candidate: e.candidate }));

// 2. Offer/answer đi qua server signaling (chính là WebSocket)
const offer = await pc.createOffer();
await pc.setLocalDescription(offer);
ws.send(JSON.stringify({ type: "signal", to: "B", sdp: offer }));

// 3. ICE thử từng cặp: host → srflx (hole punching) → relay (TURN)
pc.oniceconnectionstatechange = () => console.log(pc.iceConnectionState);
chan.onopen = () => chan.send("Chào B!");   // đi thẳng hoặc qua TURN
`;

const PH_RELAY = ['Mở WebSocket', 'Heartbeat', 'A gửi tin', 'Server chuyển tiếp', 'B xác nhận'];
const PH_P2P_OK = ['Signaling (WS)', 'STUN', 'Trao đổi candidate', 'Hole punching', 'P2P trực tiếp'];
const PH_P2P_TURN = ['Signaling (WS)', 'STUN', 'Trao đổi candidate', 'Hole punching', 'TURN relay'];

function build(inputs: Record<string, unknown>) {
  const p2p = String(inputs.mode ?? 'relay') === 'p2p';
  const symmetric = String(inputs.nat ?? 'cone') === 'symmetric';

  const r = recorder<S>({
    natA: [],
    natB: [],
    natAHl: -1,
    natBHl: -1,
    pkt: null,
    hl: [],
    aStat: { text: 'chưa kết nối', tone: 'muted' },
    bStat: { text: 'chưa kết nối', tone: 'muted' },
    aMsg: '',
    bMsg: '',
    online: [],
    phase: -1,
    path: '',
    link: 'none',
  });
  const s = r.state;
  const go = (at: Where, key: string, layers: PacketLayer[], caption?: string) => {
    s.pkt = { key, at, layers, caption };
  };
  const noHl = () => {
    s.natAHl = -1;
    s.natBHl = -1;
  };

  /* ---------- Phần chung ---------- */
  r.step({
    title: 'A muốn nhắn "Chào B!" cho B',
    note: (
      <>
        <p>
          A ở nhà dùng Wi-Fi (<code>{A_PRIV}</code>), B ở quán cà phê (<code>{B_PRIV}</code>). Cả hai đều nằm sau <b>NAT</b>: router của
          mỗi bên có một IP public duy nhất (<code>{A_PUB}</code>, <code>{B_PUB}</code>) dùng chung cho mọi thiết bị bên trong.
        </p>
        <p>
          Bài này ghép lại nhiều bài trước (<a href="#/lesson/nat">NAT</a>, <a href="#/lesson/websocket">WebSocket</a>,{' '}
          <a href="#/lesson/heartbeat">Heartbeat</a>, <a href="#/lesson/tcp-udp">TCP & UDP</a>) để trả lời: tin nhắn đi đường nào?{' '}
          {p2p ? (
            <>
              Ở đây ta xem cách <b>P2P</b> kiểu WebRTC
              {symmetric ? ', với B nằm sau một NAT "symmetric" khó tính' : ', với NAT loại thông thường (cone)'}.
            </>
          ) : (
            <>
              Ở đây ta xem cách phổ biến nhất: <b>chuyển tiếp qua server</b> bằng WebSocket.
            </>
          )}
        </p>
      </>
    ),
    log: log.app('A: send("B", "Chào B!")'),
  });

  r.step(
    {
      title: 'Thử gửi thẳng cho B: bị NAT B chặn',
      note: (
        <>
          <p>
            A không có cách nào gửi thẳng. <code>{B_PRIV}</code> là IP riêng, chỉ có nghĩa trong mạng của quán cà phê. Kể cả nếu A biết IP
            public <code>{B_PUB}</code>, gói tới NAT B sẽ không khớp dòng nào trong bảng NAT (B chưa từng gửi gì cho A), nên NAT B{' '}
            <b>bỏ gói</b>. Với router, đó là một gói lạ từ Internet.
          </p>
          <p>
            NAT chỉ cho phép <b>kết nối đi ra</b> và các gói trả lời của chúng. Muốn hai máy sau NAT nói chuyện, phải có một điểm hẹn có IP
            public mà cả hai cùng chủ động kết nối tới.
          </p>
        </>
      ),
      log: log.warn(`NAT B: gói từ ${A_PUB} không khớp dòng nào → DROP`),
    },
    () => {
      go('natB', 'probe', [{ text: 'IP', tone: 'net' }, { text: 'UDP', tone: 'kernel' }, { text: 'Chào B!', tone: 'danger' }], 'không khớp NAT → bỏ');
      s.hl = ['natB'];
    },
  );

  if (!p2p) {
    /* ================= Chế độ 1: relay qua WebSocket ================= */
    r.step(
      {
        title: 'Điểm hẹn: server có IP public. Nhưng hỏi bằng gì?',
        note: (
          <>
            <p>
              Cả A và B đều kết nối được tới chat server, vì đó là kết nối đi ra. Khó khăn là chiều ngược lại: khi có tin cho B, server làm sao
              báo cho B? Server không mở kết nối tới B được (NAT B chặn).
            </p>
            <ul>
              <li>
                <b>Polling</b>: B hỏi "có tin mới không?" mỗi 2 giây. Đơn giản nhưng trễ tới 2 giây và tốn hàng nghìn request rỗng.
              </li>
              <li>
                <b>Long polling</b>: B hỏi, server giữ request tới khi có tin mới trả lời. Đỡ hơn, nhưng mỗi tin là một request HTTP mới.
              </li>
              <li>
                <b>WebSocket</b>: B mở <i>một</i> kết nối và giữ nó. Server đẩy tin xuống bất cứ lúc nào, gần như tức thì.
              </li>
            </ul>
          </>
        ),
        code: 'client-ws.js:2',
      },
      () => {
        s.pkt = null;
        s.hl = ['chat'];
      },
    );
    r.step(
      {
        title: 'A mở WebSocket tới chat server',
        note: (
          <>
            <p>
              App của A kết nối <code>wss://chat.vn</code>: bắt tay TCP, TLS, rồi một request HTTP có <code>Upgrade: websocket</code>. Đây là
              kết nối <b>đi ra</b>, nên NAT A vui vẻ cho qua và ghi một dòng ánh xạ <code>:51000 ⇄ :40001</code>.
            </p>
            <p>Server trả <code>101 Switching Protocols</code>; từ giờ đây là một ống hai chiều, ai cũng gửi được bất cứ lúc nào.</p>
          </>
        ),
        code: 'client-ws.js:2-3',
        log: [log.net(`NAT A: ${A_PRIV}:51000 ⇄ ${A_PUB}:40001 (TCP → chat)`), log.app('A: WebSocket OPEN')],
      },
      () => {
        s.phase = 0;
        s.natA.push([':51000', ':40001', 'chat']);
        s.natAHl = 0;
        go('chat', 'wsA', [{ text: 'GET /?token=…', tone: 'app' }, { text: 'Upgrade: websocket', tone: 'dns' }], 'từ ' + A_PUB + ':40001');
        s.aStat = { text: 'WS: OPEN', tone: 'ok' };
        s.online = ['A'];
        s.hl = ['a', 'natA', 'chat'];
      },
    );
    r.step(
      {
        title: 'B cũng mở WebSocket tới server',
        note: (
          <p>
            B làm y hệt. Server giữ một bảng <code>online</code>: <code>userId → socket</code>. Lúc này server có hai kết nối đang mở, mỗi
            kết nối "xuyên" qua NAT của một bên. Đây là mấu chốt: vì chính B mở kết nối, NAT B có sẵn dòng ánh xạ, nên server{' '}
            <b>đẩy dữ liệu xuống B được bất cứ lúc nào</b>, không cần B hỏi.
          </p>
        ),
        code: 'server:@conn',
        log: [log.net(`NAT B: ${B_PRIV}:52000 ⇄ ${B_PUB}:41000 (TCP → chat)`), log.app('server: online = {A, B}')],
      },
      () => {
        s.natB.push([':52000', ':41000', 'chat']);
        s.natBHl = 0;
        s.natAHl = -1;
        go('chat', 'wsB', [{ text: 'GET /?token=…', tone: 'app' }, { text: 'Upgrade: websocket', tone: 'dns' }], 'từ ' + B_PUB + ':41000');
        s.bStat = { text: 'WS: OPEN', tone: 'ok' };
        s.online = ['A', 'B'];
        s.hl = ['b', 'natB', 'chat'];
      },
    );
    r.step(
      {
        title: 'Heartbeat: giữ cho đường ống không bị "quên"',
        note: (
          <>
            <p>
              Một kết nối im lặng lâu có thể chết âm thầm: router NAT xoá dòng ánh xạ sau vài phút không có gói nào (mạng di động còn nhanh
              hơn), load balancer cắt kết nối idle sau 60 giây. Hai đầu không ai hay biết.
            </p>
            <p>
              Vì vậy cứ 25 giây server gửi <b>ping</b>, client tự động trả <b>pong</b>. Gói nhỏ này làm mới dòng NAT, và nếu không nhận được
              pong, server biết kết nối đã chết và dọn khỏi bảng <code>online</code>. Xem bài <a href="#/lesson/heartbeat">Heartbeat</a>.
            </p>
          </>
        ),
        code: 'server:@hb',
        log: [log.net('server → B: ping'), log.net('B → server: pong')],
      },
      () => {
        s.phase = 1;
        noHl();
        s.natBHl = 0;
        go('natB', 'ping', [{ text: 'WS ping', tone: 'ok' }], 'làm mới dòng NAT');
        s.hl = ['natB', 'chat'];
      },
    );
    r.step(
      {
        title: 'A gửi tin: một WebSocket frame',
        note: (
          <p>
            A gõ "Chào B!". App gọi <code>ws.send()</code> với JSON <code>{'{type:"chat", to:"B", text:"Chào B!"}'}</code>. Nó được bọc
            trong một WebSocket frame, mã hoá TLS, rồi đi trên kết nối TCP sẵn có. Không cần bắt tay lại, nên rất nhanh.
          </p>
        ),
        code: 'client-ws.js:11-12',
        log: log.app('A: ws.send({to:"B", text:"Chào B!"})'),
      },
      () => {
        s.phase = 2;
        s.aMsg = 'Chào B!';
        noHl();
        s.natAHl = 0;
        go('natA', 'msg', [{ text: 'TLS', tone: 'kernel' }, { text: 'WS', tone: 'dns' }, { text: '"Chào B!"', tone: 'app' }], `→ chat, qua :40001`);
        s.hl = ['a', 'natA'];
      },
    );
    r.step(
      {
        title: 'Server nhận, lưu, tìm kết nối của B',
        note: (
          <>
            <p>
              Server giải mã, đọc JSON. Việc đầu tiên là <b>lưu vào DB</b>: nếu server sập ngay sau đó, tin nhắn không mất, và B xem lại được
              lịch sử. Sau đó nó tra bảng <code>online</code> theo khoá <code>"B"</code> để lấy socket của B.
            </p>
            <p className="muted">
              Server <b>đọc được nội dung</b> tin nhắn. Muốn server không đọc được, app phải tự mã hoá đầu-cuối (như Signal, WhatsApp).
            </p>
          </>
        ),
        code: 'server:@onmsg,@parse,@save,@peer',
        log: [log.app('server: db.save(msg)'), log.app('server: online["B"] → socket')],
      },
      () => {
        s.phase = 3;
        noHl();
        go('chat', 'msg', [{ text: '{to:"B", text:"Chào B!"}', tone: 'app' }]);
        s.hl = ['chat'];
      },
    );
    r.step(
      {
        title: 'Mạng chập chờn: A gửi lại, server không lưu hai lần',
        note: (
          <>
          <p>
            Giả sử A gửi xong thì mất sóng, không nhận được xác nhận "server đã lưu". Khi kết nối lại, app A gửi lại tin đó. Nếu server lưu
            mù quáng, B sẽ thấy "Chào B!" hai lần. Cách chữa: client gắn cho mỗi tin một <b>id duy nhất</b> (UUID) ngay lúc tạo; server bỏ qua
            tin có id đã thấy (khoá chính hoặc unique index trên id). Gửi lại bao nhiêu lần cũng chỉ có một bản (idempotent).
          </p>
          <p className="muted">
            Đây là <b>at-least-once + khử trùng</b>: thực tế không có "exactly-once" qua mạng. Server vẫn có thể đẩy xuống B hai lần (vd
            gửi lại sau khi B reconnect), nên app B cũng bỏ tin trùng id.
          </p>
        </>
        ),
        code: 'server:@save',
        log: log.app('server: msg.id đã tồn tại? → bỏ qua bản trùng'),
      },
      () => {
        go('chat', 'msg', [{ text: '{id:"7f3a…", to:"B"}', tone: 'app' }], 'id duy nhất do client tạo');
      },
    );
    r.step(
      {
        title: 'Server đẩy tin xuống B qua kết nối của B',
        note: (
          <p>
            Server ghi frame vào kết nối (socket) của B. Gói tới <code>{B_PUB}:41000</code>, NAT B tra bảng, thấy dòng do chính B tạo
            lúc mở WebSocket, nên chuyển vào cho B. Không có "gói lạ" nào cả: với NAT B, đây chỉ là dữ liệu trả lời trên một kết nối B đã mở.
          </p>
        ),
        code: 'server:@fwd',
        log: log.net(`chat → ${B_PUB}:41000 → NAT B → ${B_PRIV}:52000`),
      },
      () => {
        noHl();
        s.natBHl = 0;
        go('natB', 'msg', [{ text: 'TLS', tone: 'kernel' }, { text: 'WS', tone: 'dns' }, { text: '"Chào B!" from A', tone: 'app' }], 'khớp dòng NAT :41000');
        s.hl = ['chat', 'natB'];
      },
    );
    r.step(
      {
        title: 'B nhận và hiện tin nhắn',
        note: (
          <p>
            <code>ws.onmessage</code> chạy, app vẽ tin nhắn lên màn hình. Tổng đường đi: A → NAT A → server → NAT B → B, tức <b>hai chặng</b>{' '}
            Internet. Nếu server ở Singapore còn A và B cùng ở Hà Nội, tin nhắn vẫn phải đi Singapore rồi quay về. Với chat chữ, vài chục ms
            không ai để ý.
          </p>
        ),
        code: 'client-ws.js:4-6',
        log: log.ok('B: render "Chào B!"'),
      },
      () => {
        s.bMsg = 'Chào B!';
        noHl();
        go('b', 'msg', [{ text: '"Chào B!"', tone: 'app' }]);
        s.hl = ['b'];
        s.path = 'A → NAT A → chat server → NAT B → B (2 chặng, server đọc được nội dung)';
      },
    );
    r.step(
      {
        title: 'B gửi xác nhận "đã nhận" về A',
        note: (
          <p>
            B gửi một frame nhỏ <code>{'{type:"ack"}'}</code> ngược lại theo đúng con đường đó. Server chuyển cho A, và app A hiện hai dấu
            tích. Lưu ý: "đã gửi" (server đã lưu) và "đã nhận" (máy B đã nhận) là hai sự kiện khác nhau, cần hai thông báo khác nhau.
          </p>
        ),
        code: 'server:@peer,@fwd',
        log: log.ok('A: ✓✓ đã nhận'),
      },
      () => {
        s.phase = 4;
        s.aMsg = 'Chào B! ✓✓';
        noHl();
        s.natAHl = 0;
        go('natA', 'ack', [{ text: 'WS', tone: 'dns' }, { text: 'ack', tone: 'ok' }], 'về A qua :40001');
        s.hl = ['natA', 'a'];
      },
    );
    r.step(
      {
        title: 'Nếu B mất mạng thì sao?',
        note: (
          <>
            <p>
              B đi vào thang máy, Wi-Fi mất. Kết nối TCP không tự báo gì: server vẫn tưởng B online. Sau một chu kỳ heartbeat không có pong,
              server đóng hẳn (terminate) socket và xoá B khỏi <code>online</code>. Tin nhắn đến sau đó đã được lưu DB và server gửi{' '}
              <b>push notification</b> (qua APNs/FCM) để đánh thức app B.
            </p>
            <p>
              Khi có mạng lại, B tự kết nối lại (chờ ngẫu nhiên 1–3 giây để hàng nghìn client không cùng lúc dồn vào server) và tải các tin
              còn thiếu từ DB.
            </p>
          </>
        ),
        code: 'server:@push',
        log: [log.warn('B: không pong → terminate'), log.app('server: push.notify(B)')],
      },
      () => {
        noHl();
        s.pkt = null;
        s.hl = ['chat'];
      },
    );
    r.step(
      {
        title: 'Khi có nhiều chat server',
        note: (
          <p>
            Một server giữ được vài chục nghìn tới vài trăm nghìn WebSocket. Khi có nhiều server sau load balancer, A có thể nối vào server 1
            còn B nối vào server 2, và tra <code>online["B"]</code> ở server 1 không thấy gì. Giải pháp: các server đăng ký với một kênh{' '}
            <b>pub/sub</b> chung (Redis, NATS, Kafka): server 1 publish "tin cho B", server đang giữ kết nối của B nhận và đẩy xuống. Xem bài{' '}
            <a href="#/lesson/load-balancing">Load balancing</a> và <a href="#/lesson/message-queue">Message queue</a>.
          </p>
        ),
        code: 'server:@peer,@fwd,@push',
      },
      () => {
        s.hl = ['chat'];
      },
    );
    r.step({
      title: 'Tổng kết: relay qua server',
      note: (
        <>
          <p>
            Hai máy sau NAT không kết nối thẳng được, nên cả hai <b>chủ động</b> mở kết nối tới một server có IP public và giữ nó sống bằng
            heartbeat. Server nhận tin của A và đẩy xuống B qua kết nối của B. Đơn giản, chạy với mọi loại NAT và tường lửa (chỉ cần cổng 443),
            lưu được lịch sử, gửi được push.
          </p>
          <p>
            Cái giá: mọi byte đều đi qua server. Với video call 2 Mbps cho hàng nghìn cuộc gọi, hoá đơn băng thông rất lớn và độ trễ cao hơn.
            Đổi Inputs sang <b>P2P</b> để xem cách hai máy nói chuyện trực tiếp.
          </p>
        </>
      ),
      log: log.ok('relay: 2 chặng, chạy với mọi NAT'),
    }, () => {
      noHl();
      s.pkt = null;
      s.hl = [];
    });
    return r.frames;
  }

  /* ================= Chế độ 2: P2P (WebRTC) ================= */
  r.step(
    {
      title: 'Vẫn cần server: kênh signaling',
      note: (
        <>
          <p>
            P2P không có nghĩa là không cần server. A và B vẫn phải trao đổi "danh thiếp" (địa chỉ, khoá mã hoá, codec) trước khi nói chuyện
            trực tiếp được. Kênh trao đổi đó gọi là <b>signaling</b>, và thường chính là WebSocket tới chat server như ở chế độ 1.
          </p>
          <p>Cả hai đã mở WebSocket (NAT mỗi bên có một dòng TCP tới chat server).</p>
        </>
      ),
      code: 'client-ws.js:2-7',
      log: log.app('A, B: WebSocket OPEN (signaling)'),
    },
    () => {
      s.phase = 0;
      s.natA.push([':51000', ':40001', 'chat']);
      s.natB.push([':52000', ':41000', 'chat']);
      s.aStat = { text: 'WS: OPEN', tone: 'ok' };
      s.bStat = { text: 'WS: OPEN', tone: 'ok' };
      s.online = ['A', 'B'];
      s.pkt = null;
      s.hl = ['chat', 'natA', 'natB'];
    },
  );
  r.step(
    {
      title: 'STUN: "Từ ngoài nhìn vào, tôi là ai?"',
      note: (
        <>
          <p>
            A chỉ biết IP riêng của mình. Nó mở một socket UDP (cổng 6000) và gửi <b>STUN Binding Request</b> tới STUN server. Gói đi qua NAT
            A, NAT A tạo dòng ánh xạ mới <code>:6000 ⇄ :50000</code>.
          </p>
          <p>STUN server rất đơn giản: nó nhìn địa chỉ nguồn của gói (sau NAT) và gửi lại cho A.</p>
        </>
      ),
      code: 'client-p2p.js:2-4',
      log: log.net(`NAT A: ${A_PRIV}:6000 ⇄ ${A_PUB}:50000 (UDP → STUN)`),
    },
    () => {
      s.phase = 1;
      s.natA.push([':6000', ':50000', 'STUN']);
      noHl();
      s.natAHl = 1;
      go('stun', 'stunA', [{ text: 'UDP', tone: 'kernel' }, { text: 'STUN Binding?', tone: 'dns' }], `từ ${A_PUB}:50000`);
      s.hl = ['a', 'natA', 'stun'];
    },
  );
  r.step(
    {
      title: `STUN trả lời: "bạn là ${A_PUB}:50000"`,
      note: (
        <p>
          Phản hồi quay về qua dòng NAT vừa tạo. Giờ A biết địa chỉ public của socket UDP của mình: <code>{A_PUB}:50000</code>. WebRTC gọi
          đây là candidate loại <b>srflx</b> (server reflexive). Bên cạnh đó A còn có candidate <b>host</b> <code>{A_PRIV}:6000</code> (chỉ
          dùng được nếu B cùng mạng LAN).
        </p>
      ),
      code: 'client-p2p.js:10-12',
      log: log.ok(`A: srflx candidate ${A_PUB}:50000`),
    },
    () => {
      go('a', 'stunA', [{ text: 'STUN', tone: 'dns' }, { text: `${A_PUB}:50000`, tone: 'ok' }]);
      s.aStat = { text: 'biết :50000', tone: 'dns' };
      s.hl = ['a', 'natA'];
    },
  );
  r.step(
    {
      title: 'B cũng hỏi STUN',
      note: (
        <>
          <p>
            B làm tương tự từ socket UDP cổng 7000. NAT B tạo dòng <code>:7000 ⇄ :62000</code>, STUN trả lời "bạn là{' '}
            <code>{B_PUB}:62000</code>".
          </p>
          {symmetric && (
            <p>
              Điểm cần nhớ: NAT B là loại <b>symmetric</b>. Cổng 62000 chỉ dành riêng cho cặp (socket 7000, STUN server). Nếu B gửi tới một
              đích khác, NAT B sẽ cấp <i>một cổng khác</i>. STUN không thể biết điều đó.
            </p>
          )}
        </>
      ),
      code: 'client-p2p.js:10-12',
      log: log.net(`NAT B: ${B_PRIV}:7000 ⇄ ${B_PUB}:62000 (UDP → STUN)`),
    },
    () => {
      s.natB.push([':7000', ':62000', 'STUN']);
      noHl();
      s.natBHl = 1;
      go('stun', 'stunB', [{ text: 'STUN', tone: 'dns' }, { text: `${B_PUB}:62000`, tone: 'ok' }], 'trả về cho B');
      s.bStat = { text: 'biết :62000', tone: 'dns' };
      s.hl = ['b', 'natB', 'stun'];
    },
  );
  r.step(
    {
      title: 'Signaling: A gửi offer và candidate cho B',
      note: (
        <p>
          A tạo <b>offer</b> (SDP: codec, fingerprint chứng chỉ DTLS…) kèm các candidate, gửi qua WebSocket tới server với <code>to: "B"</code>. Server không
          hiểu nội dung, chỉ chuyển tiếp nguyên văn xuống B như một tin nhắn chat. Đây là lý do signaling dùng được bất kỳ kênh nào: WebSocket,
          HTTP polling, thậm chí copy-paste.
        </p>
      ),
      code: 'client-p2p.js:15-17',
      log: log.app(`A → server → B: offer, cand ${A_PUB}:50000`),
    },
    () => {
      s.phase = 2;
      noHl();
      s.natAHl = 0;
      go('chat', 'sig', [{ text: 'WS', tone: 'dns' }, { text: `offer + ${A_PUB}:50000`, tone: 'app' }], 'chuyển tiếp cho B');
      s.hl = ['chat', 'natA', 'natB'];
    },
  );
  r.step(
    {
      title: 'B trả answer và candidate của mình',
      note: (
        <p>
          B nhận offer, tạo <b>answer</b> và gửi candidate <code>{B_PUB}:62000</code> ngược về A, cũng qua server. Giờ mỗi bên đều biết địa
          chỉ public "được nhìn thấy" của bên kia. Đã tới lúc thử nối thẳng.
        </p>
      ),
      code: 'client-p2p.js:11-12',
      log: log.app(`B → server → A: answer, cand ${B_PUB}:62000`),
    },
    () => {
      noHl();
      s.natBHl = 0;
      go('chat', 'sig', [{ text: 'WS', tone: 'dns' }, { text: `answer + ${B_PUB}:62000`, tone: 'app' }], 'chuyển tiếp cho A');
      s.aStat = { text: 'ICE: đang thử', tone: 'kernel' };
      s.bStat = { text: 'ICE: đang thử', tone: 'kernel' };
    },
  );
  r.step(
    {
      title: 'ICE thử cặp host trước: không thông',
      note: (
        <p>
          ICE thử các cặp candidate theo độ ưu tiên. Cặp rẻ nhất là <b>host ⇄ host</b>: A gửi thẳng tới <code>{B_PRIV}:7000</code>. Nếu hai
          máy cùng một mạng LAN, cách này thành công và gói không cần ra Internet. Ở đây A và B ở hai mạng khác nhau, nên địa chỉ{' '}
          <code>{B_PRIV}</code> trong mạng nhà A trỏ tới một máy khác hoặc không ai cả. Hết thời gian chờ, ICE chuyển sang cặp srflx.
        </p>
      ),
      code: 'client-p2p.js:19-20',
      log: log.warn(`ICE: host ${A_PRIV}:6000 → ${B_PRIV}:7000 timeout`),
    },
    () => {
      noHl();
      go('a', 'host', [{ text: 'UDP', tone: 'kernel' }, { text: `→ ${B_PRIV}`, tone: 'danger' }], 'không ai trả lời');
      s.hl = ['a'];
    },
  );
  r.step(
    {
      title: 'Hole punching: A bắn gói UDP tới B',
      note: (
        <>
          <p>
            A gửi gói kiểm tra (STUN connectivity check) từ cổng 6000 tới <code>{B_PUB}:62000</code>. Qua NAT A, nó dùng lại đúng cổng ngoài{' '}
            <code>:50000</code> (NAT A là loại cone) và quan trọng hơn: NAT A <b>ghi nhớ rằng A đã gửi tới B</b>. Một "lỗ" đã được đục trên NAT
            A: gói từ B tới <code>:50000</code> từ giờ sẽ được cho vào.
          </p>
          <p>
            Gói này tới NAT B và <b>bị bỏ</b>
            {symmetric
              ? ': cổng 62000 chỉ dành cho STUN server.'
              : ', vì B chưa từng gửi gì tới A. Không sao, đây là điều được dự đoán trước. Mục đích chính của gói đầu tiên là mở lỗ ở phía A.'}
          </p>
        </>
      ),
      code: 'client-p2p.js:19-20',
      log: [log.net(`NAT A: :50000 cho phép ${B_PUB}:62000`), log.warn('NAT B: DROP gói từ A')],
    },
    () => {
      s.phase = 3;
      s.natA.push([':6000', ':50000', 'B']);
      noHl();
      s.natAHl = 2;
      go('natB', 'punchA', [{ text: 'UDP', tone: 'kernel' }, { text: 'check A→B', tone: 'danger' }], 'NAT B bỏ gói');
      s.hl = ['natA', 'natB'];
    },
  );

  if (!symmetric) {
    r.step(
      {
        title: 'B bắn gói tới A: lọt qua lỗ đã đục',
        note: (
          <>
            <p>
              Cùng lúc, B gửi gói kiểm tra từ cổng 7000 tới <code>{A_PUB}:50000</code>. NAT B (cone) dùng lại cổng <code>:62000</code> và ghi
              nhớ B đã gửi tới A: lỗ thứ hai được đục.
            </p>
            <p>
              Gói tới NAT A từ <code>{B_PUB}:62000</code>. NAT A tra bảng: dòng <code>:50000</code> đã từng gửi tới đúng địa chỉ này, nên{' '}
              <b>cho vào</b>. A nhận được gói đầu tiên trực tiếp từ B!
            </p>
          </>
        ),
        code: 'client-p2p.js:19-20',
        log: [log.net(`NAT B: :62000 cho phép ${A_PUB}:50000`), log.ok('NAT A: khớp → chuyển cho A')],
      },
      () => {
        s.natB.push([':7000', ':62000', 'A']);
        noHl();
        s.natBHl = 2;
        s.natAHl = 2;
        go('a', 'punchB', [{ text: 'UDP', tone: 'kernel' }, { text: 'check B→A', tone: 'ok' }], `từ ${B_PUB}:62000`);
        s.hl = ['natA', 'natB', 'a'];
      },
    );
    r.step(
      {
        title: 'Cả hai lỗ đã mở: kết nối P2P thành công',
        note: (
          <p>
            A trả lời gói của B, và lần này NAT B cũng cho qua (B đã gửi tới A). Hai bên xác nhận được nhau: ICE chuyển sang{' '}
            <code>connected</code>. Từ đây là một đường UDP thẳng giữa hai NAT. DTLS bắt tay để trao khoá, mọi dữ liệu sau đó được mã hoá
            đầu-cuối.
          </p>
        ),
        code: 'client-p2p.js:20',
        log: log.ok('ICE: connected (srflx ⇄ srflx)'),
      },
      () => {
        s.phase = 4;
        s.link = 'direct';
        s.aStat = { text: 'P2P: OK', tone: 'ok' };
        s.bStat = { text: 'P2P: OK', tone: 'ok' };
        go('natB', 'punchA2', [{ text: 'UDP', tone: 'kernel' }, { text: 'check A→B', tone: 'ok' }], 'lần này được qua');
        s.hl = ['natA', 'natB'];
      },
    );
    r.step(
      {
        title: '"Chào B!" đi thẳng, không qua server',
        note: (
          <p>
            <code>chan.send("Chào B!")</code>. Gói đi A → NAT A → Internet → NAT B → B. Server không thấy, không chở, không trả tiền băng
            thông. Độ trễ là đường ngắn nhất giữa hai người: nếu cả hai ở Hà Nội, gói không phải bay qua Singapore. Đó là lý do gọi video
            thường dùng P2P.
          </p>
        ),
        code: 'client-p2p.js:21',
        log: log.ok('A → B trực tiếp: "Chào B!"'),
      },
      () => {
        s.aMsg = 'Chào B!';
        s.bMsg = 'Chào B!';
        noHl();
        go('b', 'msg', [{ text: 'DTLS', tone: 'kernel' }, { text: '"Chào B!"', tone: 'app' }], 'đi thẳng từ A');
        s.hl = ['a', 'b', 'natA', 'natB'];
        s.path = 'A → NAT A → NAT B → B (trực tiếp, server không thấy nội dung)';
      },
    );
    r.step(
      {
        title: 'Giữ lỗ luôn mở',
        note: (
          <p>
            Dòng NAT cho UDP hết hạn rất nhanh, thường chỉ 30 giây tới vài phút không có gói. Vì thế WebRTC gửi gói STUN nhỏ định kỳ vài giây
            một lần (consent freshness), vừa giữ lỗ mở vừa phát hiện bên kia đã biến mất. Lại là heartbeat, chỉ ở tầng khác.
          </p>
        ),
        log: log.net('STUN keepalive mỗi ~5s'),
      },
      () => {
        go('natA', 'ka', [{ text: 'STUN keepalive', tone: 'ok' }]);
        s.natAHl = 2;
        s.natBHl = 2;
      },
    );
  } else {
    r.step(
      {
        title: 'B bắn gói tới A: NAT B đổi sang cổng khác',
        note: (
          <>
            <p>
              B gửi gói kiểm tra từ cổng 7000 tới <code>{A_PUB}:50000</code>. Nhưng NAT B là <b>symmetric</b>: đích mới (A) thì ánh xạ mới.
              Nó cấp cổng ngoài <code>:62517</code>, không phải <code>:62000</code> như STUN đã thấy.
            </p>
            <p>
              Gói tới NAT A từ <code>{B_PUB}:62517</code>. NAT A chỉ mở lỗ cho <code>{B_PUB}:62000</code> (địa chỉ A đã gửi tới), nên{' '}
              <b>bỏ gói</b>. Hai bên cứ bắn vào hai cái lỗ không khớp nhau.
            </p>
          </>
        ),
        code: 'client-p2p.js:19-20',
        log: [log.net(`NAT B: ${B_PRIV}:7000 ⇄ ${B_PUB}:62517 (UDP → A) mới!`), log.warn('NAT A: :62517 không được phép → DROP')],
      },
      () => {
        s.natB.push([':7000', ':62517', 'A']);
        noHl();
        s.natBHl = 2;
        s.natAHl = 2;
        go('natA', 'punchB', [{ text: 'UDP', tone: 'kernel' }, { text: 'check B→A', tone: 'danger' }], `từ :62517 → bỏ`);
        s.hl = ['natA', 'natB'];
      },
    );
    r.step(
      {
        title: 'Hole punching thất bại',
        note: (
          <>
            <p>
              ICE thử mọi cặp candidate trong vài giây và không cặp nào thông: trạng thái <code>failed</code> cho đường trực tiếp. Có thể đoán
              cổng tiếp theo NAT B sẽ cấp (62518? 62519?), nhưng nhiều NAT cấp cổng ngẫu nhiên nên đoán gần như không bao giờ trúng.
            </p>
            <p>
              Thất bại ở đây còn vì NAT A lọc theo <b>cả IP lẫn cổng</b> (port-restricted cone). Nếu NAT A chỉ lọc theo IP, gói từ{' '}
              <code>:62517</code> sẽ lọt vào, ICE học được candidate mới (peer-reflexive) và vẫn nối thẳng được. Symmetric gặp
              port-restricted hoặc gặp symmetric thì hết cách.
            </p>
            <p className="muted">
              NAT symmetric hay gặp ở mạng di động 4G/5G (carrier-grade NAT), mạng công ty, một số router doanh nghiệp. Ngoài đời khoảng 10–20%
              cuộc gọi WebRTC không nối thẳng được.
            </p>
          </>
        ),
        code: 'client-p2p.js:20',
        log: log.warn('ICE: srflx ⇄ srflx failed'),
      },
      () => {
        s.aStat = { text: 'P2P: thất bại', tone: 'danger' };
        s.bStat = { text: 'P2P: thất bại', tone: 'danger' };
        s.pkt = null;
        s.hl = ['natB'];
      },
    );
    r.step(
      {
        title: 'Phương án dự phòng: xin địa chỉ relay trên TURN',
        note: (
          <>
            <p>
              <b>TURN</b> là một server có IP public sẵn sàng chuyển tiếp gói hộ. A gửi <b>Allocate</b> (có xác thực, vì băng thông TURN tốn
              tiền) và được cấp một địa chỉ relay: <code>203.0.113.50:49152</code>. A tạo thêm <b>permission</b> cho IP của B (TURN chỉ
              chuyển gói từ những peer đã được phép, để không thành "cửa mở" cho cả Internet). Gói từ B gửi tới địa chỉ relay sẽ được TURN
              chuyển cho A qua dòng NAT A đã mở tới TURN.
            </p>
            <p className="muted">
              Thực tế trình duyệt xin địa chỉ TURN ngay từ đầu (candidate loại <b>relay</b>), song song với STUN, để không mất thêm thời gian
              khi P2P thất bại.
            </p>
          </>
        ),
        code: 'client-p2p.js:5',
        log: log.net('TURN Allocate → relay 203.0.113.50:49152'),
      },
      () => {
        s.phase = 4;
        s.natA.push([':6000', ':50000', 'TURN']);
        noHl();
        s.natAHl = 3;
        go('turn', 'alloc', [{ text: 'TURN Allocate', tone: 'kernel' }, { text: ':49152', tone: 'ok' }], 'relay cho A');
        s.hl = ['natA', 'turn'];
      },
    );
    r.step(
      {
        title: 'B gửi tới địa chỉ relay: kết nối qua TURN',
        note: (
          <p>
            A gửi candidate relay cho B qua signaling. B gửi gói tới <code>203.0.113.50:49152</code>. Đây là kết nối <b>đi ra</b> từ B, nên
            NAT B (dù symmetric) vẫn cho qua, cấp thêm một cổng mới <code>:62900</code>. TURN nhận và chuyển cho A. ICE chuyển sang{' '}
            <code>connected</code> với cặp candidate relay.
          </p>
        ),
        code: 'client-p2p.js:19-20',
        log: [log.net(`NAT B: ${B_PRIV}:7000 ⇄ ${B_PUB}:62900 (UDP → TURN)`), log.ok('ICE: connected (relay)')],
      },
      () => {
        s.natB.push([':7000', ':62900', 'TURN']);
        noHl();
        s.natBHl = 3;
        s.link = 'turn';
        s.aStat = { text: 'qua TURN', tone: 'kernel' };
        s.bStat = { text: 'qua TURN', tone: 'kernel' };
        go('turn', 'relayB', [{ text: 'UDP', tone: 'kernel' }, { text: 'B → :49152', tone: 'app' }], 'TURN chuyển cho A');
        s.hl = ['natB', 'turn'];
      },
    );
    r.step(
      {
        title: '"Chào B!" đi qua TURN',
        note: (
          <>
            <p>
              <code>chan.send("Chào B!")</code>. Gói đi A → NAT A → TURN → NAT B → B. Giống relay qua chat server ở chế độ 1, nhưng TURN chỉ
              chuyển các gói UDP đã mã hoá DTLS: nó <b>không đọc được</b> nội dung, và không cần hiểu ứng dụng.
            </p>
            <p>
              Cái giá: toàn bộ băng thông (cả video) đi qua TURN server của bạn. Đó là lý do TURN cần mật khẩu, thường là thông tin đăng nhập
              tạm thời do server cấp cho từng cuộc gọi.
            </p>
          </>
        ),
        code: 'client-p2p.js:21',
        log: log.ok('A → TURN → B: "Chào B!"'),
      },
      () => {
        s.aMsg = 'Chào B!';
        s.bMsg = 'Chào B!';
        noHl();
        go('b', 'msg', [{ text: 'DTLS', tone: 'kernel' }, { text: '"Chào B!"', tone: 'app' }], 'qua TURN');
        s.hl = ['a', 'b', 'turn'];
        s.path = 'A → NAT A → TURN → NAT B → B (relay, TURN không đọc được nội dung)';
      },
    );
  }

  r.step(
    {
      title: symmetric ? 'Tổng kết: STUN trước, TURN khi bắt buộc' : 'Tổng kết: P2P nhờ STUN và hole punching',
      note: (
        <>
          <p>
            Thứ tự WebRTC (ICE) thử: <b>host</b> (cùng LAN) → <b>srflx</b> (địa chỉ public nhờ STUN + hole punching) → <b>relay</b> (TURN).
            Server signaling luôn cần để trao đổi địa chỉ; STUN rẻ (vài byte mỗi cuộc gọi); TURN đắt (chở toàn bộ dữ liệu) nên chỉ dùng khi
            bắt buộc.
          </p>
          <p>
            {symmetric
              ? 'Ở đây NAT B là symmetric nên hole punching thất bại và phải đi qua TURN. Đổi Inputs sang NAT "cone" để xem kết nối thẳng thành công, hoặc sang chế độ "Qua server" để so sánh.'
              : 'Ở đây cả hai NAT là loại cone nên hole punching thành công. Đổi Inputs sang NAT "symmetric" để xem khi nào phải dùng TURN, hoặc sang chế độ "Qua server" để so sánh.'}
          </p>
        </>
      ),
      log: log.ok(symmetric ? 'P2P thất bại → TURN relay' : 'P2P trực tiếp thành công'),
    },
    () => {
      noHl();
      s.pkt = null;
      s.hl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const AT: Record<Where, [number, number]> = {
  a: [90, 330],
  natA: [280, 418],
  inet: [480, 300],
  natB: [680, 418],
  b: [870, 330],
  chat: [480, 112],
  stun: [265, 112],
  turn: [695, 112],
};

function NatTable({ rows, hl, tone }: { rows: string[][]; hl: number; tone: Tone }) {
  return <MiniTable tone={tone} head={['trong', 'ngoài', 'gửi tới']} rows={rows} highlight={hl >= 0 ? [hl] : []} />;
}

function Bubble({ text, who }: { text: string; who: string }) {
  if (!text) return null;
  return (
    <div
      style={{
        border: '1.5px solid var(--c-app)',
        borderRadius: 10,
        padding: '3px 8px',
        background: 'var(--bg)',
        fontSize: 14,
        lineHeight: 1.3,
      }}
    >
      <span style={{ color: 'var(--muted)' }}>{who}: </span>
      {text}
    </div>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const p2p = String(inputs.mode ?? 'relay') === 'p2p';
  const symmetric = String(inputs.nat ?? 'cone') === 'symmetric';
  const h = (k: string) => s.hl.includes(k);
  const p = s.pkt;
  const phases = !p2p ? PH_RELAY : symmetric ? PH_P2P_TURN : PH_P2P_OK;
  const at = p?.at;

  return (
    <Stage label="Chat giữa hai người dùng sau NAT">
      {/* Hàng server */}
      <Box x={170} y={30} w={190} h={110} title="STUN server" sub="198.51.100.5:3478" tone="dns" active={h('stun')} dim={!p2p} />
      <Box
        x={375}
        y={30}
        w={210}
        h={110}
        title="Chat server"
        sub={`wss · online: ${s.online.length ? s.online.join(', ') : '-'}`}
        tone="app"
        active={h('chat')}
      />
      <Box x={600} y={30} w={190} h={110} title="TURN server" sub="203.0.113.50:3478" tone="kernel" active={h('turn')} dim={!p2p || !symmetric} />

      {/* Dây */}
      <Wire from={[160, 285]} to={[175, 285]} tone="hw" active={at === 'a' || at === 'natA'} />
      <Wire from={[385, 300]} to={[400, 300]} tone="net" active={!!at && at !== 'a' && at !== 'b'} />
      <Wire from={[560, 300]} to={[575, 300]} tone="net" active={!!at && at !== 'a' && at !== 'b'} />
      <Wire from={[785, 285]} to={[800, 285]} tone="hw" active={at === 'b' || at === 'natB'} />
      <Wire from={[440, 240]} to={[265, 140]} tone="dns" active={at === 'stun'} dashed={!p2p} />
      <Wire from={[480, 240]} to={[480, 140]} tone="app" active={at === 'chat'} />
      <Wire from={[520, 240]} to={[695, 140]} tone="kernel" active={at === 'turn' || s.link === 'turn'} dashed={!p2p || !symmetric} />

      <Box x={400} y={240} w={160} h={120} title="Internet" tone="net" dashed active={at === 'inet'} />
      {s.link === 'direct' && <Wire from={[385, 360]} to={[575, 360]} tone="ok" active arrow="both" label="UDP P2P" bend={-30} />}
      {s.link === 'turn' && (
        <>
          <Wire from={[370, 170]} to={[630, 140]} tone="kernel" active bend={30} />
          <Label x={480} y={196} anchor="middle" size={13} tone="kernel">
            đường relay qua TURN
          </Label>
        </>
      )}

      {/* Máy A */}
      <Box x={20} y={200} w={140} h={170} title="Máy A" sub={A_PRIV} tone="app" active={h('a')} />
      <Pill x={32} y={248} text={s.aStat.text} tone={s.aStat.tone} solid />
      <Html x={20} y={380} w={140} h={70}>
        <Bubble who="A gửi" text={s.aMsg} />
      </Html>

      {/* NAT A */}
      <Box x={175} y={170} w={210} h={280} title="NAT A" sub={`public ${A_PUB}`} tone="net" active={h('natA')} />
      <Pill x={290} y={178} text="cone" tone="net" />
      <Html x={183} y={222} w={194} h={160}>
        <NatTable rows={s.natA} hl={s.natAHl} tone="net" />
      </Html>

      {/* NAT B */}
      <Box x={575} y={170} w={210} h={280} title="NAT B" sub={`public ${B_PUB}`} tone={symmetric && p2p ? 'danger' : 'net'} active={h('natB')} />
      <Pill x={690} y={178} text={symmetric ? 'symmetric' : 'cone'} tone={symmetric ? 'danger' : 'net'} />
      <Html x={583} y={222} w={194} h={160}>
        <NatTable rows={s.natB} hl={s.natBHl} tone={symmetric && p2p ? 'danger' : 'net'} />
      </Html>

      {/* Máy B */}
      <Box x={800} y={200} w={140} h={170} title="Máy B" sub={B_PRIV} tone="app" active={h('b')} />
      <Pill x={812} y={248} text={s.bStat.text} tone={s.bStat.tone} solid />
      <Html x={800} y={380} w={140} h={70}>
        <Bubble who="B nhận" text={s.bMsg} />
      </Html>

      {p && <Packet key={p.key} x={AT[p.at][0]} y={AT[p.at][1]} layers={p.layers} caption={p.caption} />}

      {/* Thanh giai đoạn */}
      <Html x={20} y={462} w={920} h={74}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
          <span style={{ color: 'var(--muted)', marginRight: 4 }}>{p2p ? 'P2P (WebRTC):' : 'Qua server (WebSocket):'}</span>
          {phases.map((ph, i) => {
            const done = i < s.phase;
            const now = i === s.phase;
            return (
              <span
                key={ph}
                style={{
                  padding: '1px 9px',
                  borderRadius: 999,
                  fontSize: 13,
                  border: `1.5px solid ${now ? 'var(--c-app)' : done ? 'var(--c-ok)' : 'var(--line-2)'}`,
                  background: now ? 'var(--c-app)' : 'transparent',
                  color: now ? 'var(--bg)' : done ? 'var(--c-ok)' : 'var(--muted)',
                }}
              >
                {done ? '✓ ' : ''}
                {i + 1}. {ph}
              </span>
            );
          })}
        </div>
        <div style={{ marginTop: 6, fontSize: 14 }}>
          <span style={{ color: 'var(--muted)' }}>Đường đi tin nhắn: </span>
          <b>{s.path || '(chưa gửi)'}</b>
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Bài toán</h2>
      <p>
        Hầu hết thiết bị ngày nay nằm sau NAT: router nhà, Wi-Fi quán cà phê, mạng di động. NAT cho phép kết nối <b>đi ra</b> nhưng chặn
        kết nối <b>đi vào</b> mà nó chưa từng thấy (bài <a href="#/lesson/nat">NAT</a>). Vậy hai máy đều sau NAT thì nói chuyện với nhau
        thế nào? Có hai hướng: nhờ một server ở giữa chuyển tiếp, hoặc tìm cách "đục lỗ" để nối thẳng.
      </p>

      <h2>So sánh hai cách</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Relay qua server (WebSocket)</th>
            <th>P2P (WebRTC)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Đường đi</td>
            <td>A → server → B</td>
            <td>A → B (hoặc A → TURN → B khi thất bại)</td>
          </tr>
          <tr>
            <td>Chạy với mọi NAT</td>
            <td>Có (chỉ cần ra được cổng 443)</td>
            <td>Không: NAT symmetric phải dùng TURN</td>
          </tr>
          <tr>
            <td>Băng thông server</td>
            <td>Mọi byte</td>
            <td>Gần như 0 (trừ khi qua TURN)</td>
          </tr>
          <tr>
            <td>Độ trễ</td>
            <td>Hai chặng qua server</td>
            <td>Đường ngắn nhất giữa hai người</td>
          </tr>
          <tr>
            <td>Lịch sử, offline, nhóm đông</td>
            <td>Dễ (server lưu và phát lại)</td>
            <td>Khó (hai bên phải cùng online)</td>
          </tr>
          <tr>
            <td>Dùng cho</td>
            <td>Chat, thông báo, cập nhật realtime</td>
            <td>Gọi thoại/video, chia sẻ màn hình, truyền file lớn</td>
          </tr>
        </tbody>
      </table>
      <p>
        Các app thật kết hợp cả hai: tin nhắn chữ đi qua server (WebSocket), cuộc gọi video đi P2P và dùng chính WebSocket đó làm kênh
        signaling.
      </p>

      <h2>Các loại NAT (theo cách ánh xạ)</h2>
      <ul>
        <li>
          <b>Cone (endpoint-independent mapping)</b>: một socket bên trong luôn dùng <i>cùng một</i> cổng ngoài, bất kể gửi tới đâu. Địa chỉ
          STUN thấy cũng là địa chỉ peer sẽ thấy, nên hole punching thành công. Phần lớn router gia đình.
        </li>
        <li>
          <b>Symmetric (endpoint-dependent mapping)</b>: mỗi đích một cổng ngoài khác. Địa chỉ STUN thấy vô dụng với peer. Hay gặp ở
          carrier-grade NAT của mạng di động và mạng doanh nghiệp.
        </li>
      </ul>
      <p>
        Ngoài cách ánh xạ còn cách <i>lọc</i> gói vào (chỉ cho IP đã gửi tới, hay cả IP lẫn cổng). Đó là lý do <b>cả hai</b> bên phải cùng gửi
        trước để đục lỗ ở NAT của mình.
      </p>

      <h2>STUN, TURN, ICE, signaling</h2>
      <ul>
        <li>
          <b>Signaling</b>: kênh bất kỳ để trao đổi offer/answer và candidate. WebRTC không quy định; thường là WebSocket.
        </li>
        <li>
          <b>STUN</b>: hỏi "từ ngoài nhìn vào, địa chỉ của tôi là gì". Rẻ, server không chở dữ liệu.
        </li>
        <li>
          <b>TURN</b>: server chuyển tiếp gói khi không nối thẳng được. Đắt, cần xác thực.
        </li>
        <li>
          <b>ICE</b>: thuật toán gom mọi candidate (host, srflx, relay), thử từng cặp và chọn cặp tốt nhất thông được. Với{' '}
          <i>trickle ICE</i>, candidate được gửi dần ngay khi tìm thấy thay vì chờ đủ.
        </li>
      </ul>
      <p>
        Chi tiết thực tế: trình duyệt giấu IP LAN trong candidate host bằng tên mDNS ngẫu nhiên (<code>xxxx.local</code>). Mạng công ty
        chặn UDP thì TURN phải chạy cả trên TCP/TLS cổng 443 (<code>turns:</code>), lúc đó trông giống HTTPS và đi qua được hầu hết tường
        lửa. Thông tin đăng nhập TURN nên là loại tạm thời (HMAC theo thời gian, cơ chế "REST API" của coturn), không nhúng cứng trong app.
      </p>

      <h2>Thiết kế chat ở quy mô lớn</h2>
      <p>Ví dụ ước lượng: 10 triệu người dùng hoạt động/ngày, 2 triệu online cùng lúc, mỗi người gửi 40 tin/ngày.</p>
      <ul>
        <li>
          <b>Tin nhắn</b>: 400 triệu tin/ngày ≈ 4.600 tin/giây trung bình, đỉnh gấp 3–5 lần. Mỗi tin ~200 byte → ~80 GB/ngày chưa tính
          replica và index.
        </li>
        <li>
          <b>Kết nối</b>: 2 triệu WebSocket, mỗi gateway giữ ~100.000 kết nối → khoảng 20 gateway, cộng dư cho deploy và sự cố.
        </li>
        <li>
          <b>Heartbeat</b>: ping mỗi 30 s → ~67.000 ping/giây chỉ để giữ kết nối. Interval là một con số có giá.
        </li>
      </ul>
      <table>
        <thead>
          <tr>
            <th>Thành phần</th>
            <th>Lựa chọn thường gặp</th>
            <th>Vì sao</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Gateway WebSocket</td>
            <td>Chỉ giữ kết nối, không chứa logic; stateless ngoài socket</td>
            <td>Deploy logic không làm rớt kết nối; scale theo số kết nối</td>
          </tr>
          <tr>
            <td>Định tuyến tin</td>
            <td>
              Redis/registry lưu <code>user → gateway</code>; pub/sub hoặc gọi thẳng gateway
            </td>
            <td>Người nhận có thể ở gateway khác</td>
          </tr>
          <tr>
            <td>Lưu tin</td>
            <td>Bảng phân vùng theo <code>conversation_id</code>, sắp theo seq (Cassandra/ScyllaDB, hoặc Postgres shard)</td>
            <td>Đọc lịch sử một cuộc trò chuyện là một lần quét liên tục</td>
          </tr>
          <tr>
            <td>Thứ tự</td>
            <td>Số thứ tự tăng dần theo từng cuộc trò chuyện (không dùng đồng hồ client)</td>
            <td>Đồng hồ các máy lệch nhau; cần thứ tự giống nhau trên mọi thiết bị</td>
          </tr>
          <tr>
            <td>Đồng bộ nhiều thiết bị</td>
            <td>
              Mỗi thiết bị nhớ <code>last_seq</code>; reconnect thì kéo phần còn thiếu
            </td>
            <td>Không cần server nhớ "đã giao cho thiết bị nào" theo từng tin</td>
          </tr>
          <tr>
            <td>Presence (online)</td>
            <td>Key Redis có TTL, gia hạn theo heartbeat</td>
            <td>Mất heartbeat thì tự hết hạn, không cần dọn</td>
          </tr>
          <tr>
            <td>Nhóm đông</td>
            <td>Fan-out khi ghi cho nhóm nhỏ; nhóm rất lớn (kênh) thì client kéo</td>
            <td>Giống bài toán news feed</td>
          </tr>
        </tbody>
      </table>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Vì sao máy sau NAT không nhận được kết nối từ ngoài vào, và WebSocket lách thế nào?</b> NAT chỉ có dòng ánh xạ cho luồng đi ra;
          WebSocket là luồng đi ra do client mở, server đẩy dữ liệu "trả lời" trên chính luồng đó.
        </li>
        <li>
          <b>Đảm bảo không mất, không trùng tin nhắn?</b> Lưu trước rồi mới ack; client gửi lại tới khi có ack (at-least-once); id do
          client tạo để server và các thiết bị khử trùng; seq theo cuộc trò chuyện để phát hiện lỗ hổng và kéo lại.
        </li>
        <li>
          <b>Khi nào cần TURN?</b> Khi một bên sau NAT symmetric (mapping phụ thuộc đích) và bên kia lọc chặt, hoặc UDP bị chặn. TURN chở
          toàn bộ dữ liệu nên là chi phí băng thông lớn nhất của hệ thống gọi video.
        </li>
        <li>
          <b>Gọi nhóm 10 người có nên P2P?</b> Mesh P2P cần mỗi máy gửi 9 luồng video, không chịu nổi. Dùng SFU: mỗi người gửi một luồng
          lên server, server chuyển cho những người còn lại.
        </li>
      </ul>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"P2P thì không cần server."</b> Vẫn cần signaling, STUN, và TURN cho số cuộc gọi không nối thẳng được.
        </li>
        <li>
          <b>"Mở WebSocket xong là xong."</b> Kết nối im lặng sẽ bị NAT hoặc load balancer cắt âm thầm. Cần heartbeat và tự kết nối lại.
        </li>
        <li>
          <b>"Server gửi được cho client vì biết IP của client."</b> Không. Server gửi được vì client đã mở kết nối trước, và NAT có dòng ánh xạ
          cho kết nối đó.
        </li>
        <li>
          <b>"Nhiều server WebSocket chạy độc lập là đủ."</b> A và B có thể nối vào hai server khác nhau. Cần pub/sub chung (bài{' '}
          <a href="#/lesson/load-balancing">Load balancing</a>).
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Chrome: xem candidate, cặp được chọn, có qua TURN không
chrome://webrtc-internals

# Trên server chat: đếm kết nối WebSocket đang mở
ss -tn state established '( sport = :443 )' | wc -l

# Xem gói STUN/TURN (UDP 3478) đi ra từ máy bạn
tcpdump -n -i any udp port 3478

# Thử STUN bằng tay (gói stuntman-client): in ra địa chỉ public được thấy
stunclient stun.l.google.com 19302`}</code>
      </pre>
      <p>
        Toàn cảnh một request bình thường qua NAT và Internet: <a href="#/lesson/request-journey">Hành trình request</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'chat-realtime',
  section: 'capstone',
  order: 902,
  level: 'Senior',
  title: 'Hai người dùng nói chuyện với nhau: qua server & P2P',
  short: 'Chat & gọi P2P',
  summary:
    'A gửi tin cho B thế nào khi cả hai đều sau NAT? So sánh relay qua server (WebSocket) và kết nối P2P (STUN/WebRTC).',
  code: [
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Chat server: relay tin nhắn, signaling, heartbeat' },
    { name: 'client-ws.js', lang: 'text', source: CLIENT_WS, caption: 'Code chạy trên trình duyệt (JavaScript): WebSocket tới server' },
    { name: 'client-p2p.js', lang: 'text', source: CLIENT_P2P, caption: 'Code chạy trên trình duyệt (JavaScript): WebRTC P2P với STUN/TURN' },
  ],
  inputs: [
    {
      key: 'mode',
      label: 'Cách gửi',
      type: 'select',
      options: [
        { value: 'relay', label: 'Qua server (WebSocket relay)' },
        { value: 'p2p', label: 'P2P (WebRTC: STUN + hole punching)' },
      ],
    },
    {
      key: 'nat',
      label: 'Loại NAT phía B',
      type: 'select',
      options: [
        { value: 'cone', label: 'Cone (router gia đình)' },
        { value: 'symmetric', label: 'Symmetric (mạng di động, công ty)' },
      ],
      hint: 'Chỉ ảnh hưởng chế độ P2P',
    },
  ],
  defaults: { mode: 'relay', nat: 'cone' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Thiết bị / chat server / tin nhắn' },
    { tone: 'net', label: 'NAT / Internet' },
    { tone: 'dns', label: 'STUN / WebSocket' },
    { tone: 'kernel', label: 'TURN / UDP' },
    { tone: 'ok', label: 'Thành công / heartbeat' },
    { tone: 'danger', label: 'Bị chặn / symmetric NAT' },
  ],
};

export default lesson;
