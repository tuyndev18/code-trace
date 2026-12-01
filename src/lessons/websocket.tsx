import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Tech = 'poll' | 'long' | 'ws';
interface Arrow {
  id: string;
  from: 'c' | 's';
  t0: number;
  t1: number;
  text: string;
  tone: Tone;
}
interface Ev {
  id: string;
  t: number;
  got: number | null;
}
interface S {
  now: number;
  arrows: Arrow[];
  holds: { id: string; t0: number; t1: number | null }[];
  evs: Ev[];
  raw: { title: string; lines: string[]; tone: Tone } | null;
  frame: { title: string; rows: [string, string][]; hl: number[] } | null;
  m: { req: number; bytes: number; empty: number };
  conn: { text: string; tone: Tone };
}

const OW = 0.25; // thời gian một chiều (giây)
const EVENTS = [
  { id: 'A', t: 3, body: '{"id":1,"text":"Hi"}' },
  { id: 'B', t: 4, body: '{"id":2,"text":"Ok?"}' },
  { id: 'C', t: 9, body: '{"id":3,"text":"Bye"}' },
];
const POLL_BYTES = 640; // header request + response của một lần poll (ước lượng)
const WS_KEY = 'Y29kZXRyYWNlLWRlbW8hIQ==';
const WS_ACCEPT = 'y2ZTAiEyo4+m5cDr9CubSIzO1hY=';
const MASK_KEY = [0x37, 0xfa, 0x21, 0x3d];
const hex = (n: number) => n.toString(16).padStart(2, '0');
const enc = (s: string) => Array.from(new TextEncoder().encode(s));

const POLL_REQ = (since: number) => [
  `GET /messages?since=${since} HTTP/1.1`,
  'Host: chat.shop.vn',
  'Cookie: session=8f2c…  (≈ 200 byte)',
  'Accept: application/json',
];
const POLL_RESP = (body: string) => [
  'HTTP/1.1 200 OK',
  'Content-Type: application/json',
  `Content-Length: ${enc(body).length}`,
  '',
  body,
];

function textFrame(body: string, masked: boolean): [string, string][] {
  const b = enc(body);
  const first = 0x80 | 0x1;
  const second = (masked ? 0x80 : 0) | b.length;
  const rows: [string, string][] = [
    ['FIN', '1 (frame cuối của message)'],
    ['opcode', '0x1 = text'],
    ['MASK', masked ? '1 (client → server bắt buộc)' : '0 (server không mask)'],
    ['độ dài', `${b.length} byte`],
  ];
  if (masked) {
    rows.push(['masking key', MASK_KEY.map(hex).join(' ')]);
    rows.push(['payload gốc', body]);
    rows.push(['trên dây', b.map((x, i) => hex(x ^ MASK_KEY[i % 4])).join(' ')]);
  } else rows.push(['payload', body]);
  rows.push(['header', `${hex(first)} ${hex(second)}${masked ? ' + 4 byte key' : ''}  (${masked ? 6 : 2} byte)`]);
  return rows;
}

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'client.go',
    source: `// client.go: ba cách để nhận tin nhắn mới từ server (net/http + coder/websocket)

// 1) Polling: cứ 2 giây hỏi một lần «poll»
func poll() { «poll»
	for range time.Tick(2 * time.Second) { «poll,pollint»
		show(getJSON("/messages?since=" + lastID)) // thường nhận về [] «poll,pollfetch»
	} «poll»
} «poll»

// 2) Long-polling: hỏi, server GIỮ request tới khi có tin (hoặc hết 30 s) «long»
func longPoll() { «long»
	for { «long»
		show(getJSON("/messages/wait?since=" + lastID)) // có tin thì hiện, rồi hỏi lại ngay «long,longfetch»
	} «long»
} «long»

// 3) WebSocket: một kết nối mở suốt, hai chiều «ws»
func chat(ctx context.Context) error { «ws»
	c, _, err := websocket.Dial(ctx, "wss://chat.shop.vn/ws", nil) // GET + Upgrade «ws,wsnew»
	if err != nil { «ws»
		return err «ws»
	} «ws»
	log.Println("đã nâng cấp: 101 Switching Protocols") «ws,onopen»
	go func() { // server tự đẩy xuống «ws»
		var m Msg «ws»
		for wsjson.Read(ctx, c, &m) == nil { «ws»
			show(m) «ws»
		} «ws»
	}() «ws»
	wsjson.Write(ctx, c, map[string]int{"seen": id}) // gửi lên lúc nào cũng được (khi OPEN) «ws,wssend»
	return c.Close(websocket.StatusNormalClosure, "bye") // close frame, mã 1000 = bình thường «ws,wsclose»
} «ws»
`,
  },
  node: {
    file: 'client.ts',
    source: `// client.ts: ba cách để nhận tin nhắn mới từ server (fetch, WebSocket có sẵn ở trình duyệt / Node 22)

// 1) Polling: cứ 2 giây hỏi một lần «poll»
setInterval(async () => { «poll»
  const res = await fetch("/messages?since=" + lastId); // thường nhận về [] «poll,pollfetch»
  show(await res.json()); «poll»
}, 2000); «poll,pollint»

// 2) Long-polling: hỏi, server GIỮ request tới khi có tin (hoặc hết 30 s) «long»
async function longPoll() { «long»
  while (true) { «long»
    const res = await fetch("/messages/wait?since=" + lastId); «long,longfetch»
    show(await res.json()); // có tin thì hiện, rồi hỏi lại ngay «long»
  }
}

// 3) WebSocket: một kết nối mở suốt, hai chiều «ws»
const ws = new WebSocket("wss://chat.shop.vn/ws"); «ws,wsnew»
ws.onopen = () => console.log("đã nâng cấp: 101 Switching Protocols"); «ws,onopen»
ws.onmessage = (e) => show(JSON.parse(e.data));    // server tự đẩy xuống «ws»
const markSeen = (id: number) =>                   // gửi lên lúc nào cũng được (khi OPEN) «ws»
  ws.send(JSON.stringify({ seen: id })); «ws,wssend»
const leave = () => ws.close(1000, "bye");         // close frame, mã 1000 = bình thường «ws,wsclose»
`,
  },
  java: {
    file: 'ChatClient.java',
    source: `// ChatClient.java: ba cách để nhận tin nhắn mới từ server (java.net.http)

// 1) Polling: cứ 2 giây hỏi một lần «poll»
void poll(ScheduledExecutorService scheduler) { «poll»
    scheduler.scheduleAtFixedRate(() -> «poll»
        show(getJson("/messages?since=" + lastId)), // thường nhận về [] «poll,pollfetch»
        0, 2, TimeUnit.SECONDS); «poll,pollint»
} «poll»

// 2) Long-polling: hỏi, server GIỮ request tới khi có tin (hoặc hết 30 s) «long»
void longPoll() { «long»
    while (true) «long»
        show(getJson("/messages/wait?since=" + lastId)); // có tin thì hiện, rồi hỏi lại ngay «long,longfetch»
} «long»

// 3) WebSocket: một kết nối mở suốt, hai chiều «ws»
void chat() { «ws»
    WebSocket ws = http.newWebSocketBuilder() «ws,wsnew»
        .buildAsync(URI.create("wss://chat.shop.vn/ws"), new WebSocket.Listener() { «ws,wsnew»
            public void onOpen(WebSocket w) { System.out.println("đã nâng cấp: 101 Switching Protocols"); w.request(1); } «ws,onopen»
            public CompletionStage<?> onText(WebSocket w, CharSequence data, boolean last) { «ws»
                show(data); w.request(1); return null; // server tự đẩy xuống «ws»
            } «ws»
        }).join(); «ws»
    ws.sendText("{\\"seen\\":" + id + "}", true); // gửi lên lúc nào cũng được (khi OPEN) «ws,wssend»
    ws.sendClose(WebSocket.NORMAL_CLOSURE, "bye"); // close frame, mã 1000 = bình thường «ws,wsclose»
} «ws»
`,
  },
  csharp: {
    file: 'Client.cs',
    source: `// Client.cs: ba cách để nhận tin nhắn mới từ server
var http = new HttpClient { BaseAddress = new Uri("https://chat.shop.vn") };

// 1) Polling: cứ 2 giây hỏi một lần «poll»
async Task Poll() «poll»
{ «poll»
    using var timer = new PeriodicTimer(TimeSpan.FromSeconds(2)); «poll,pollint»
    while (await timer.WaitForNextTickAsync()) «poll»
        Show(await http.GetFromJsonAsync<Msg[]>("/messages?since=" + lastId)); // thường nhận về [] «poll,pollfetch»
} «poll»

// 2) Long-polling: hỏi, server GIỮ request tới khi có tin (hoặc hết 30 s) «long»
async Task LongPoll() «long»
{ «long»
    while (true) «long»
        Show(await http.GetFromJsonAsync<Msg[]>("/messages/wait?since=" + lastId)); // có tin thì hiện, hỏi lại ngay «long,longfetch»
} «long»

// 3) WebSocket: một kết nối mở suốt, hai chiều «ws»
async Task Chat() «ws»
{ «ws»
    using var ws = new ClientWebSocket(); «ws»
    await ws.ConnectAsync(new Uri("wss://chat.shop.vn/ws"), default); // GET + Upgrade «ws,wsnew»
    Console.WriteLine("đã nâng cấp: 101 Switching Protocols"); «ws,onopen»
    _ = ReceiveLoop(ws, Show); // server tự đẩy xuống: vòng ws.ReceiveAsync() «ws»
    await ws.SendAsync(JsonSerializer.SerializeToUtf8Bytes(new { seen = id }), «ws,wssend»
        WebSocketMessageType.Text, true, default); // gửi lên lúc nào cũng được (khi OPEN) «ws,wssend»
    await ws.CloseAsync(WebSocketCloseStatus.NormalClosure, "bye", default); // close frame, mã 1000 «ws,wsclose»
} «ws»
`,
  },
  rust: {
    file: 'client.rs',
    source: `// client.rs: ba cách để nhận tin nhắn mới từ server (reqwest + tokio-tungstenite)

// 1) Polling: cứ 2 giây hỏi một lần «poll»
async fn poll() -> Result<()> { «poll»
    let mut tick = interval(Duration::from_secs(2)); «poll,pollint»
    loop { «poll»
        tick.tick().await; «poll»
        show(get_json(&format!("/messages?since={}", last_id())).await?); // thường nhận về [] «poll,pollfetch»
    } «poll»
} «poll»

// 2) Long-polling: hỏi, server GIỮ request tới khi có tin (hoặc hết 30 s) «long»
async fn long_poll() -> Result<()> { «long»
    loop { «long»
        show(get_json(&format!("/messages/wait?since={}", last_id())).await?); // có tin thì hiện «long,longfetch»
    } «long»
} «long»

// 3) WebSocket: một kết nối mở suốt, hai chiều «ws»
async fn chat() -> Result<()> { «ws»
    let (ws, _resp) = connect_async("wss://chat.shop.vn/ws").await?; // GET + Upgrade «ws,wsnew»
    println!("đã nâng cấp: 101 Switching Protocols"); «ws,onopen»
    let (mut tx, mut rx) = ws.split(); «ws»
    tokio::spawn(async move { while let Some(Ok(m)) = rx.next().await { show_ws(m) } }); // server tự đẩy xuống «ws»
    tx.send(Message::text(json!({ "seen": id() }).to_string())).await?; // gửi lên lúc nào cũng được «ws,wssend»
    tx.send(Message::Close(Some(CloseFrame { code: CloseCode::Normal, reason: "bye".into() }))).await?; // mã 1000 «ws,wsclose»
    Ok(())
} «ws»
`,
  },
};

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'server.go',
    source: `// server.go (net/http + gorilla/websocket)
http.HandleFunc("GET /messages", func(w http.ResponseWriter, r *http.Request) { // polling
	writeJSON(w, newSince(r.URL.Query().Get("since")))
})
http.HandleFunc("GET /messages/wait", func(w http.ResponseWriter, r *http.Request) { // long-polling
	if msgs := newSince(r.URL.Query().Get("since")); len(msgs) > 0 { «hold»
		writeJSON(w, msgs) // có sẵn thì trả luôn «hold»
		return
	}
	ch := waiting.Add() // chưa có: GIỮ request lại «hold»
	defer waiting.Remove(ch)
	select {
	case m := <-ch: // được đánh thức: có tin mới «wake»
		writeJSON(w, []Msg{m}) «wake»
	case <-time.After(30 * time.Second): // quá 30 s thì trả rỗng «timeout»
		writeJSON(w, []Msg{}) «timeout»
	}
})

bus.Subscribe(func(m Msg) { // có tin mới «push»
	waiting.SendAll(m) // long-poll: trả lời mọi request đang treo «wake»
	clients.Each(func(c *websocket.Conn) { c.WriteJSON(m) }) // WS: đẩy xuống «broadcast»
})

up := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool {
	return r.Header.Get("Origin") == "https://chat.shop.vn" // chặn trang lạ «upgrade»
}}
http.HandleFunc("/ws", func(w http.ResponseWriter, r *http.Request) {
	c, err := up.Upgrade(w, r, nil) // xử lý Upgrade, trả 101 «upgrade»
	if err != nil {
		return
	}
	clients.Add(c) «conn»
	defer func() { clients.Remove(c); log.Println("đóng") }() «close»
	var seen Seen
	for c.ReadJSON(&seen) == nil { // close frame → ReadJSON trả lỗi «conn,close»
		markSeen(seen) «conn»
	}
})
`,
  },
  node: {
    file: 'server.ts',
    source: `// server.ts (express + thư viện "ws")
app.get("/messages", (req, res) => res.json(newSince(req.query.since))); // polling

let waiting: Waiter[] = [];                      // long-poll đang treo
app.get("/messages/wait", (req, res) => {        // long-polling
  const msgs = newSince(req.query.since); «hold»
  if (msgs.length) return res.json(msgs);        // có sẵn thì trả luôn «hold»
  const timer = setTimeout(() => {               // quá 30 s thì trả rỗng «hold,timeout»
    waiting = waiting.filter((w) => w.res !== res); «hold,timeout»
    res.json([]); «hold,timeout»
  }, 30000); «hold,timeout»
  waiting.push({ res, timer });                  // chưa có: GIỮ res lại «hold»
});

bus.on("message", (m) => {                       // có tin mới «push»
  waiting.splice(0).forEach((w) => { clearTimeout(w.timer); w.res.json([m]); }); // long-poll «wake»
  wss.clients.forEach((c) => c.readyState === 1 && c.send(JSON.stringify(m)));   // WS: đẩy xuống «broadcast»
});

const wss = new WebSocketServer({ server, path: "/ws",   // xử lý Upgrade, trả 101 «upgrade»
  verifyClient: ({ origin }) => origin === "https://chat.shop.vn" }); // chặn trang lạ
wss.on("connection", (sock) => { «conn»
  sock.on("message", (data) => markSeen(JSON.parse(data.toString())));
  sock.on("close", (code) => console.log("đóng", code)); «close»
});
`,
  },
  java: {
    file: 'ChatController.java',
    source: `// ChatController.java (Spring Boot: DeferredResult + spring-websocket)
@GetMapping("/messages") // polling
List<Msg> poll(@RequestParam long since) { return store.newSince(since); }

@GetMapping("/messages/wait") // long-polling
DeferredResult<List<Msg>> waitFor(@RequestParam long since) {
    var res = new DeferredResult<List<Msg>>(30_000L, List.of()); // quá 30 s thì trả rỗng «hold,timeout»
    var msgs = store.newSince(since); «hold»
    if (!msgs.isEmpty()) res.setResult(msgs); // có sẵn thì trả luôn «hold»
    else waiting.add(res); // chưa có: GIỮ request lại (thread được trả về pool) «hold»
    res.onCompletion(() -> waiting.remove(res));
    return res;
}

@EventListener // có tin mới «push»
void onMessage(Msg m) {
    for (DeferredResult<List<Msg>> w; (w = waiting.poll()) != null; ) w.setResult(List.of(m)); // long-poll «wake»
    for (var s : sessions) s.sendMessage(new TextMessage(toJson(m))); // WS: đẩy xuống «broadcast»
}

// WebSocketConfig: registry.addHandler(chatHandler, "/ws") // xử lý Upgrade, trả 101 «upgrade»
//     .setAllowedOrigins("https://chat.shop.vn");             // chặn trang lạ «upgrade»
public void afterConnectionEstablished(WebSocketSession s) { sessions.add(s); } «conn»
protected void handleTextMessage(WebSocketSession s, TextMessage msg) { markSeen(parse(msg)); }
public void afterConnectionClosed(WebSocketSession s, CloseStatus status) { «close»
    sessions.remove(s); log.info("đóng {}", status.getCode()); «close»
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs (ASP.NET Core minimal API + WebSockets)
app.MapGet("/messages", (long since) => store.NewSince(since)); // polling

app.MapGet("/messages/wait", async (long since) => // long-polling
{
    var msgs = store.NewSince(since); «hold»
    if (msgs.Count > 0) return msgs; // có sẵn thì trả luôn «hold»
    var tcs = new TaskCompletionSource<Msg>(); «hold»
    waiting.Add(tcs); // chưa có: GIỮ request lại (không chiếm thread) «hold»
    var done = await Task.WhenAny(tcs.Task, Task.Delay(30_000)); // quá 30 s thì trả rỗng «timeout»
    waiting.Remove(tcs);
    return done == tcs.Task ? new List<Msg> { tcs.Task.Result } : new List<Msg>(); «timeout»
});

bus.OnMessage += m => // có tin mới «push»
{
    foreach (var w in waiting.ToArray()) w.TrySetResult(m); // long-poll «wake»
    foreach (var ws in sockets) _ = ws.SendAsync(ToJson(m), WebSocketMessageType.Text, true, default); // WS «broadcast»
};

app.UseWebSockets(new() { AllowedOrigins = { "https://chat.shop.vn" } }); // chặn trang lạ «upgrade»
app.Map("/ws", async (HttpContext ctx) =>
{
    using var ws = await ctx.WebSockets.AcceptWebSocketAsync(); // xử lý Upgrade, trả 101 «upgrade»
    sockets.Add(ws); «conn»
    var buf = new byte[4096];
    WebSocketReceiveResult r;
    while ((r = await ws.ReceiveAsync(buf, default)).MessageType != WebSocketMessageType.Close) «conn»
        MarkSeen(Parse(buf, r.Count));
    sockets.Remove(ws); «close»
    Console.WriteLine("đóng " + r.CloseStatus); «close»
});
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs (axum: long-poll bằng broadcast channel + WebSocket)
async fn poll(Query(q): Query<Since>) -> Json<Vec<Msg>> { Json(new_since(q.since)) } // polling

async fn wait(State(st): State<App>, Query(q): Query<Since>) -> Json<Vec<Msg>> { // long-polling
    let mut rx = st.bus.subscribe(); // đăng ký nghe bus trước khi kiểm tra «hold»
    let msgs = new_since(q.since); «hold»
    if !msgs.is_empty() { return Json(msgs); } // có sẵn thì trả luôn «hold»
    match timeout(Duration::from_secs(30), rx.recv()).await { // chưa có: GIỮ request, tối đa 30 s «hold,timeout»
        Ok(Ok(m)) => Json(vec![m]), // bus có tin mới → đánh thức «push,wake»
        _ => Json(vec![]), // quá 30 s thì trả rỗng «timeout»
    }
}

async fn ws(up: WebSocketUpgrade, headers: HeaderMap, State(st): State<App>) -> Response {
    if headers.get(ORIGIN).map_or(true, |o| o != "https://chat.shop.vn") { // chặn trang lạ «upgrade»
        return StatusCode::FORBIDDEN.into_response();
    }
    up.on_upgrade(move |mut sock| async move { // trả 101, rồi chạy khối này «upgrade,conn»
        let mut rx = st.bus.subscribe();
        loop {
            tokio::select! {
                Ok(m) = rx.recv() => { let _ = sock.send(Message::Text(to_json(&m).into())).await; } // WS: đẩy xuống «push,broadcast»
                Some(Ok(msg)) = sock.recv() => match msg {
                    Message::Close(frame) => { println!("đóng {:?}", frame); break; } «close»
                    other => mark_seen(other),
                },
                else => break,
            }
        }
    })
}
`,
  },
};

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const tech = (['poll', 'long', 'ws'].includes(String(inputs.technique)) ? String(inputs.technique) : 'ws') as Tech;
  const r = recorder<S>({
    now: 0,
    arrows: [],
    holds: [],
    evs: [],
    raw: null,
    frame: null,
    m: { req: 0, bytes: 0, empty: 0 },
    conn: { text: tech === 'ws' ? 'kết nối HTTP keep-alive' : 'HTTP: hỏi rồi đáp', tone: 'muted' },
  });
  const s = r.state;
  const arrow = (id: string, from: 'c' | 's', t0: number, text: string, tone: Tone) =>
    s.arrows.push({ id, from, t0, t1: t0 + OW, text, tone });
  const event = (i: number) => s.evs.push({ id: EVENTS[i].id, t: EVENTS[i].t, got: null });
  const deliver = (ids: string[], t: number) => ids.forEach((id) => (s.evs.find((e) => e.id === id)!.got = t));
  const latency = () => {
    const got = s.evs.filter((e) => e.got !== null);
    return got.length ? got.reduce((a, e) => a + (e.got! - e.t), 0) / got.length : 0;
  };

  r.step({
    title:
      tech === 'poll'
        ? 'Polling: cứ 2 giây hỏi "có gì mới không?"'
        : tech === 'long'
          ? 'Long-polling: hỏi một lần, server giữ câu hỏi'
          : 'WebSocket: một kênh hai chiều mở suốt',
    note: (
      <>
        <p>
          Ứng dụng chat: tin nhắn <b>A</b>, <b>B</b>, <b>C</b> sẽ tới server ở giây 3, 4 và 9. Client muốn thấy chúng càng sớm càng
          tốt. Vấn đề: HTTP là <b>hỏi rồi đáp</b>. Server không thể tự mở lời; nó chỉ trả lời request mà client gửi.
        </p>
        <p>
          Trục dọc bên trái là thời gian (giây). Mỗi mũi tên đi mất {OW} s một chiều. Bảng dưới phải đếm số request HTTP, số byte header
          tốn thêm và độ trễ từ lúc tin tới server tới lúc client thấy.
        </p>
      </>
    ),
    code: tech === 'poll' ? 'client:@poll' : tech === 'long' ? 'client:@long' : 'client:@ws',
    log: log.app(`technique=${tech}`),
  });

  /* ================= Polling ================= */
  if (tech === 'poll') {
    let lastId = 0;
    const polls = [0, 2, 4, 6, 8, 10, 12];
    for (const t of polls) {
      // tin tới server trước lần poll này
      for (let i = 0; i < EVENTS.length; i++) {
        const e = EVENTS[i];
        if (e.t <= t && !s.evs.find((x) => x.id === e.id)) {
          r.step(
            {
              title: `t = ${e.t}s: tin ${e.id} tới server`,
              note:
                i === 0 ? (
                  <p>
                    Tin A vừa tới server. Nhưng không có request nào đang chờ, nên server <b>không có cách nào</b> báo cho client. Tin nằm
                    trong database chờ lần hỏi tiếp theo.
                  </p>
                ) : (
                  <p>Tin {e.id} tới server, cũng phải nằm chờ. Client vẫn chưa biết gì.</p>
                ),
              code: 'server:@push',
              log: log.app(`server: tin ${e.id} @${e.t}s (chưa ai hỏi)`),
            },
            () => {
              s.now = e.t;
              event(i);
            },
          );
        }
      }
      const fresh = EVENTS.filter((e) => e.t <= t && Number(e.id.charCodeAt(0) - 64) > lastId);
      const body = fresh.length ? `[${fresh.map((e) => e.body).join(',')}]` : '[]';
      const idx = polls.indexOf(t);
      r.step(
        {
          title: `t = ${t}s: poll #${idx + 1} → ${fresh.length ? fresh.map((e) => e.id).join(', ') : '[] (rỗng)'}`,
          note:
            idx === 0 ? (
              <>
                <p>
                  Timer chạy, client gửi một request HTTP đầy đủ: request line, Host, <b>Cookie</b>, User-Agent... khoảng vài trăm byte chỉ
                  để hỏi một câu. Server chưa có tin nào nên trả <code>[]</code>.
                </p>
                <p className="muted">Response rỗng nhưng vẫn tốn trọn một vòng request/response và công xác thực session ở server.</p>
              </>
            ) : fresh.length ? (
              <p>
                Lần hỏi này mới nhận được {fresh.map((e) => e.id).join(' và ')}. Tin {fresh[0].id} đã nằm chờ ở server{' '}
                <b>{(t - fresh[0].t).toFixed(1)} giây</b>. Độ trễ trung bình của polling ≈ một nửa chu kỳ hỏi.
              </p>
            ) : (
              <p>Lại hỏi, lại rỗng. Phần lớn request của polling là vô ích khi tin nhắn thưa.</p>
            ),
          code: 'client:@pollfetch',
          log: log.net(`GET /messages?since=${lastId} → ${body.length > 2 ? fresh.map((e) => e.id).join(',') : '[]'}`),
        },
        () => {
          s.now = t + 2 * OW;
          arrow(`q${t}`, 'c', t, `GET ?since=${lastId}`, 'app');
          arrow(`a${t}`, 's', t + OW, fresh.length ? `200 [${fresh.map((e) => e.id).join(',')}]` : '200 []', fresh.length ? 'ok' : 'muted');
          deliver(
            fresh.map((e) => e.id),
            t + 2 * OW,
          );
          s.m.req += 1;
          s.m.bytes += POLL_BYTES;
          if (!fresh.length) s.m.empty += 1;
          s.raw = { title: `Poll #${idx + 1}: request + response`, lines: [...POLL_REQ(lastId), '', ...POLL_RESP(body)], tone: 'app' };
        },
      );
      if (fresh.length) lastId = fresh[fresh.length - 1].id.charCodeAt(0) - 64;
    }
    r.step(
      {
        title: 'Chu kỳ ngắn hơn thì sao?',
        note: (
          <>
            <p>
              Hỏi mỗi 0,5 s thì độ trễ giảm còn ~0,25 s, nhưng số request tăng gấp 4. Với 10.000 người dùng hỏi mỗi 2 giây, server nhận{' '}
              <b>5.000 request/giây</b>, gần như toàn bộ trả về rỗng, mỗi cái kèm cookie và xác thực.
            </p>
            <p>
              Polling vẫn có chỗ dùng: đơn giản, đi qua mọi proxy, hợp với dữ liệu thay đổi chậm (trạng thái đơn hàng, tiến độ job mỗi 10
              giây).
            </p>
          </>
        ),
        code: 'client:@pollint',
      },
      () => {
        s.raw = null;
      },
    );
  }

  /* ================= Long-polling ================= */
  if (tech === 'long') {
    const hold = (id: string, t0: number) => s.holds.push({ id, t0, t1: null });
    const release = (t1: number) => {
      const h = s.holds.find((x) => x.t1 === null);
      if (h) h.t1 = t1;
    };
    r.step(
      {
        title: 't = 0s: gửi request, server chưa có gì nên GIỮ lại',
        note: (
          <>
            <p>
              Client gửi <code>GET /messages/wait</code>. Không có tin mới, nhưng thay vì trả <code>[]</code>, server <b>chưa trả lời</b>:
              nó cất request (đối tượng response, hay một channel chờ) vào danh sách chờ. Kết nối TCP vẫn mở, request đang "treo".
            </p>
            <p className="muted">
              Với server bất đồng bộ (Node, Go, ASP.NET <code>async</code>, Spring <code>DeferredResult</code>, Rust tokio), request treo chỉ là một object (hay goroutine) nhỏ trong bộ nhớ. Với server kiểu một thread cho mỗi request, mỗi client đang chờ sẽ chiếm
              trọn một thread.
            </p>
          </>
        ),
        code: 'server:@hold',
        log: [log.net('GET /messages/wait?since=0'), log.app('server: chưa có tin → giữ res')],
      },
      () => {
        s.now = OW;
        arrow('q0', 'c', 0, 'GET /wait', 'app');
        hold('h0', OW);
        s.m.req = 1;
        s.m.bytes = POLL_BYTES / 2;
        s.raw = { title: 'Request đang treo ở server', lines: [...POLL_REQ(0).map((l) => l.replace('/messages?', '/messages/wait?')), '', '(server chưa trả lời…)'], tone: 'app' };
        s.conn = { text: '1 request đang treo', tone: 'dns' };
      },
    );
    r.step(
      {
        title: 't = 3s: tin A tới, server trả lời NGAY request đang giữ',
        note: (
          <p>
            Tin A tới. Server lấy các <code>res</code> đang chờ và trả về <code>[A]</code> ngay lập tức. Client nhận A sau đúng một lượt
            truyền một chiều ({OW} s): gần như tức thời, khác hẳn polling.
          </p>
        ),
        code: 'server:@wake',
        log: log.app('server: tin A → trả cho request đang chờ'),
      },
      () => {
        s.now = 3 + OW;
        event(0);
        release(3);
        arrow('a0', 's', 3, '200 [A]', 'ok');
        deliver(['A'], 3 + OW);
        s.m.bytes += POLL_BYTES / 2;
        s.raw = { title: 'Response cho request đã treo 2,75 s', lines: POLL_RESP(`[${EVENTS[0].body}]`), tone: 'ok' };
        s.conn = { text: 'không có request nào chờ', tone: 'danger' };
      },
    );
    r.step(
      {
        title: 'Client hỏi lại ngay lập tức',
        note: (
          <>
            <p>
              Có response, request coi như xong. Muốn nghe tiếp, client phải gửi <b>request mới</b> ngay, kèm lại toàn bộ header và cookie.
            </p>
            <p>
              Có một khe hở nhỏ: từ lúc server trả lời tới lúc request mới tới nơi, không có ai "nghe". Nhờ tham số{' '}
              <code>since=1</code>, tin tới trong khe hở sẽ được trả ở lần hỏi sau, không bị mất.
            </p>
          </>
        ),
        code: 'client:@longfetch',
        log: log.net('GET /messages/wait?since=1'),
      },
      () => {
        s.now = 3 + 2 * OW;
        arrow('q1', 'c', 3 + OW, 'GET /wait', 'app');
        hold('h1', 3 + 2 * OW);
        s.m.req += 1;
        s.m.bytes += POLL_BYTES / 2;
        s.raw = { title: 'Request mới (since=1)', lines: POLL_REQ(1).map((l) => l.replace('/messages?', '/messages/wait?')), tone: 'app' };
        s.conn = { text: '1 request đang treo', tone: 'dns' };
      },
    );
    r.step(
      {
        title: 't = 4s: tin B, lại trả lời ngay, lại hỏi lại',
        note: <p>Tin B tới, request đang treo được trả lời ngay, client lại gửi request mới. Mỗi tin nhắn tốn đủ một vòng HTTP.</p>,
        code: 'server:@wake',
        log: [log.app('server: tin B → trả'), log.net('GET /messages/wait?since=2')],
      },
      () => {
        s.now = 4 + 2 * OW;
        event(1);
        release(4);
        arrow('a1', 's', 4, '200 [B]', 'ok');
        deliver(['B'], 4 + OW);
        arrow('q2', 'c', 4 + OW, 'GET /wait', 'app');
        hold('h2', 4 + 2 * OW);
        s.m.req += 1;
        s.m.bytes += POLL_BYTES;
        s.raw = { title: 'Response [B], rồi request mới', lines: [...POLL_RESP(`[${EVENTS[1].body}]`).slice(0, 1), '…', '', ...POLL_REQ(2).slice(0, 1).map((l) => l.replace('/messages?', '/messages/wait?')), '…'], tone: 'ok' };
      },
    );
    r.step(
      {
        title: 't = 4.5 → 9s: im lặng, request vẫn treo',
        note: (
          <>
            <p>
              Không có tin nào. Request cứ treo trên server, không tốn băng thông. Nhưng có giới hạn: proxy, load balancer thường cắt
              request im lặng quá 30–60 s. Vì vậy server tự trả <code>[]</code> sau 30 s và client hỏi lại.
            </p>
            <p className="muted">Nếu muốn client gửi tin lên (ví dụ "đã xem"), phải dùng một request POST riêng: long-polling chỉ là một chiều.</p>
          </>
        ),
        code: 'server:@timeout',
      },
      () => {
        s.now = 8.5;
        s.raw = null;
      },
    );
    r.step(
      {
        title: 't = 9s: tin C, trả lời ngay',
        note: <p>Tin C tới, client nhận sau {OW} s và lại gửi request mới để tiếp tục chờ.</p>,
        code: 'server:@wake',
        log: [log.app('server: tin C → trả'), log.net('GET /messages/wait?since=3')],
      },
      () => {
        s.now = 9 + 2 * OW;
        event(2);
        release(9);
        arrow('a2', 's', 9, '200 [C]', 'ok');
        deliver(['C'], 9 + OW);
        arrow('q3', 'c', 9 + OW, 'GET /wait', 'app');
        hold('h3', 9 + 2 * OW);
        s.m.req += 1;
        s.m.bytes += POLL_BYTES;
        s.raw = { title: 'Response [C]', lines: POLL_RESP(`[${EVENTS[2].body}]`), tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'Long-polling: nhanh, nhưng mỗi tin vẫn là một request',
        note: (
          <p>
            Độ trễ ≈ {OW} s (một chiều), không có response rỗng vô ích. Nhưng mỗi tin vẫn tốn trọn một request + response HTTP với header
            đầy đủ, và chiều client → server vẫn phải dùng request riêng. Khi tin nhắn dồn dập (game, giá chứng khoán), chi phí này rất lớn.
          </p>
        ),
      },
      () => {
        s.now = 12;
        s.raw = null;
      },
    );
  }

  /* ================= WebSocket ================= */
  if (tech === 'ws') {
    r.step(
      {
        title: 't = 0s: HTTP request xin "nâng cấp" (Upgrade)',
        note: (
          <>
            <p>
              WebSocket bắt đầu bằng một request <b>HTTP bình thường</b> (nên đi qua được cổng 443, proxy, load balancer). Điểm đặc biệt là
              header <code>Upgrade: websocket</code> và <code>Connection: Upgrade</code>: "cho tôi đổi kết nối này sang giao thức khác".
            </p>
            <p>
              <code>Sec-WebSocket-Key</code> là 16 byte ngẫu nhiên mã hoá base64. Nó không phải để bảo mật, mà để kiểm tra server thật sự
              hiểu WebSocket.
            </p>
            <p className="muted">
              Trình duyệt tự gửi <code>Origin</code> và <code>Cookie</code>. WebSocket không bị CORS chặn, nên server phải tự kiểm{' '}
              <code>Origin</code> (xem dòng kiểm <code>Origin</code> trong code server), nếu không trang lạ có thể mở kết nối bằng cookie của
              người dùng (Cross-Site WebSocket Hijacking).
            </p>
          </>
        ),
        code: 'client:@wsnew',
        log: log.net('GET /ws (Upgrade: websocket)'),
      },
      () => {
        s.now = OW;
        arrow('up', 'c', 0, 'GET /ws Upgrade', 'app');
        s.m.req = 1;
        s.m.bytes = 260;
        s.raw = {
          title: 'Bắt tay WebSocket: request',
          lines: [
            'GET /ws HTTP/1.1',
            'Host: chat.shop.vn',
            'Upgrade: websocket',
            'Connection: Upgrade',
            `Sec-WebSocket-Key: ${WS_KEY}`,
            'Sec-WebSocket-Version: 13',
            'Origin: https://chat.shop.vn',
            'Cookie: session=8f2c…',
          ],
          tone: 'app',
        };
      },
    );
    r.step(
      {
        title: 'Server tính Sec-WebSocket-Accept',
        note: (
          <>
            <p>
              Server nối key với một chuỗi GUID cố định trong chuẩn (<code>258EAFA5-…</code>), băm SHA-1 rồi base64:
            </p>
            <p>
              <code>base64(sha1(key + GUID)) = {WS_ACCEPT}</code>
            </p>
            <p className="muted">
              Một server HTTP thường hay một cache không biết công thức này, nên không thể vô tình trả lời giống một server WebSocket.
            </p>
          </>
        ),
        code: 'server:@upgrade',
        log: log.app(`accept = ${WS_ACCEPT}`),
      },
      () => {
        s.raw = {
          title: 'Server tính accept',
          lines: [`key    = ${WS_KEY}`, 'GUID   = 258EAFA5-E914-47DA-95CA-C5AB0DC85B11', 'sha1(key + GUID) → base64', `accept = ${WS_ACCEPT}`],
          tone: 'dns',
        };
      },
    );
    r.step(
      {
        title: '101 Switching Protocols: hết HTTP, bắt đầu frame',
        note: (
          <p>
            Status <b>101</b>: "đồng ý đổi giao thức". Đây là response HTTP <b>cuối cùng</b> trên kết nối này. Cùng kết nối TCP đó, từ giờ
            hai bên trao đổi <b>frame WebSocket</b>, và <b>bên nào cũng được gửi bất cứ lúc nào</b>. Kết nối được giữ mở suốt phiên.
          </p>
        ),
        code: 'client:@onopen',
        log: log.ok('101 Switching Protocols, WebSocket OPEN'),
      },
      () => {
        s.now = 2 * OW;
        arrow('101', 's', OW, '101 Switching', 'ok');
        s.m.bytes += 180;
        s.raw = {
          title: 'Bắt tay WebSocket: response',
          lines: ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade', `Sec-WebSocket-Accept: ${WS_ACCEPT}`],
          tone: 'ok',
        };
        s.conn = { text: 'WebSocket OPEN (hai chiều)', tone: 'ok' };
      },
    );
    r.step(
      {
        title: 'Kết nối giờ là gì? Vẫn là socket TCP đó',
        note: (
          <>
            <p>
              Với kernel, không có gì thay đổi: vẫn là một socket TCP <code>ESTABLISHED</code> (trên TLS nếu là <code>wss://</code>). Chỉ có
              cách hai bên <b>đọc các byte</b> là đổi, từ dòng chữ HTTP sang frame nhị phân.
            </p>
            <p>
              Server phải giữ socket này mở suốt phiên: 10.000 người online là 10.000 socket, mỗi cái tốn bộ nhớ buffer. Event loop + epoll
              làm việc này rất tốt (bài <a href="#/lesson/event-loop">Event loop & epoll</a>).
            </p>
          </>
        ),
        code: 'server:@conn',
        log: log.os('ss: tcp ESTAB chat.shop.vn:443 (websocket)'),
      },
      () => {
        s.raw = null;
      },
    );
    const push = (i: number, first: boolean) =>
      r.step(
        {
          title: `t = ${EVENTS[i].t}s: server đẩy tin ${EVENTS[i].id} xuống`,
          note: first ? (
            <>
              <p>
                Tin A tới server. Server <b>tự gửi</b> một frame xuống, không cần client hỏi. Client nhận sau {OW} s, tức độ trễ chỉ bằng
                thời gian truyền.
              </p>
              <p>
                Frame có header chỉ <b>2 byte</b>: byte đầu <code>81</code> = FIN 1 + opcode 1 (text), byte sau là độ dài. So với ~600 byte
                header của một lần poll.
              </p>
            </>
          ) : (
            <p>Tin {EVENTS[i].id}: thêm một frame, thêm 2 byte header. Không request, không cookie, không chờ.</p>
          ),
          code: 'server:@broadcast',
          log: log.net(`← frame text ${enc(EVENTS[i].body).length}B: tin ${EVENTS[i].id}`),
        },
        () => {
          s.now = EVENTS[i].t + OW;
          event(i);
          arrow(`f${i}`, 's', EVENTS[i].t, `frame: tin ${EVENTS[i].id}`, 'ok');
          deliver([EVENTS[i].id], EVENTS[i].t + OW);
          s.m.bytes += 2;
          s.frame = { title: `Frame server → client: tin ${EVENTS[i].id}`, rows: textFrame(EVENTS[i].body, false), hl: first ? [0, 1, 2, 3] : [] };
          s.raw = null;
        },
      );
    push(0, true);
    push(1, false);
    const seen = '{"seen":2}';
    r.step(
      {
        title: 't = 5.5s: client gửi lên "đã xem", frame có mask',
        note: (
          <>
            <p>
              Cùng kết nối, chiều ngược lại: client gửi một message (<code>send</code>). Frame từ client <b>bắt buộc được mask</b>: client chọn 4 byte ngẫu nhiên
              (masking key) và XOR từng byte payload với nó.
            </p>
            <p>
              Mask không phải để giữ bí mật (key nằm ngay trong frame). Nó ngăn kẻ xấu dùng JavaScript trong trình duyệt tạo ra những byte
              trông giống một request HTTP, đánh lừa proxy/cache cũ ở giữa đường.
            </p>
          </>
        ),
        code: 'client:@wssend',
        log: log.net(`→ frame text (masked) ${enc(seen).length}B`),
      },
      () => {
        s.now = 5.5 + OW;
        arrow('seen', 'c', 5.5, 'frame: seen (mask)', 'app');
        s.m.bytes += 6;
        s.frame = { title: 'Frame client → server: {"seen":2}', rows: textFrame(seen, true), hl: [2, 4, 6] };
      },
    );
    r.step(
      {
        title: 't = 7s: ping / pong giữ kết nối',
        note: (
          <>
            <p>
              Ngoài text/binary còn có frame điều khiển: <b>ping</b> (opcode 0x9) và <b>pong</b> (0xA). Server ping định kỳ, trình duyệt{' '}
              <b>tự động</b> pong. Nó vừa giữ cho NAT và proxy không xoá kết nối im lặng, vừa giúp server phát hiện kết nối đã chết (bài{' '}
              <a href="#/lesson/heartbeat">Heartbeat</a>).
            </p>
            <p className="muted">
              API WebSocket của trình duyệt không cho JavaScript gửi ping. Muốn client tự kiểm tra server, app phải gửi tin ping/pong của
              riêng mình (một message text bình thường).
            </p>
          </>
        ),
        log: log.net('ping ⇄ pong'),
      },
      () => {
        s.now = 7 + 2 * OW;
        arrow('ping', 's', 7, 'ping (0x9)', 'kernel');
        arrow('pong', 'c', 7 + OW, 'pong (0xA)', 'kernel');
        s.m.bytes += 4;
        s.frame = {
          title: 'Frame điều khiển',
          rows: [
            ['ping', 'opcode 0x9, payload rỗng: 89 00'],
            ['pong', 'opcode 0xA, phải gửi lại đúng payload của ping'],
            ['close', 'opcode 0x8, payload = mã đóng + lý do'],
          ],
          hl: [0, 1],
        };
      },
    );
    push(2, false);
    r.step(
      {
        title: 'Nếu mạng đứt giữa chừng?',
        note: (
          <p>
            Không có close frame nào được gửi. Nếu may, client nhận lỗi và sự kiện <code>close</code> với mã <b>1006</b> (đóng bất thường).
            Nếu xui (rút dây, NAT xoá dòng), cả hai bên không hay biết gì cho tới khi ping không có pong. Client phải tự{' '}
            <b>kết nối lại với backoff</b> và hỏi lại các tin đã lỡ (giống <code>since=</code> của long-polling).
          </p>
        ),
        code: 'server:@close',
      },
      () => {
        s.frame = null;
      },
    );
    r.step(
      {
        title: 't = 11s: close frame, hai bên chào nhau',
        note: (
          <>
            <p>
              Lệnh đóng (<code>close(1000, "bye")</code>) gửi frame <b>close</b> (opcode 0x8) với mã <b>1000</b> (đóng bình thường). Bên kia đáp lại
              một close frame, rồi kết nối TCP mới đóng (FIN).
            </p>
            <p className="muted">
              Mã hay gặp: 1001 (đi khỏi trang / server tắt), 1006 (đứt mà không có close frame; mã này không bao giờ đi trên dây, chỉ
              được báo cục bộ), 1008 (vi phạm chính sách), 1009 (message quá lớn), 1011 (lỗi server), 1012/1013 (server khởi động lại /
              thử lại sau).
            </p>
          </>
        ),
        code: 'client:@wsclose',
        log: [log.net('→ close 1000 "bye"'), log.net('← close 1000'), log.os('TCP FIN')],
      },
      () => {
        s.now = 11 + 2 * OW;
        arrow('close1', 'c', 11, 'close 1000', 'danger');
        arrow('close2', 's', 11 + OW, 'close 1000', 'danger');
        s.m.bytes += 2 + 4 + 5 + 2 + 2;
        s.conn = { text: 'đã đóng', tone: 'danger' };
        s.frame = {
          title: 'Close frame client → server',
          rows: [
            ['opcode', '0x8 = close'],
            ['payload', '03 e8 = 1000, rồi "bye"'],
            ['trả lời', 'server gửi lại close 1000'],
          ],
          hl: [0, 1],
        };
      },
    );
  }

  const lat = latency();
  r.step(
    {
      title: `Tổng kết: ${s.m.req} request HTTP, trễ TB ${lat.toFixed(2)} s`,
      note: (
        <>
          <p>
            {tech === 'poll' && (
              <>
                Polling: {s.m.req} request, {s.m.empty} cái rỗng, ~{s.m.bytes} byte header, trễ trung bình {lat.toFixed(2)} s.
              </>
            )}
            {tech === 'long' && (
              <>
                Long-polling: {s.m.req} request (mỗi tin một cái), ~{s.m.bytes} byte header, trễ {lat.toFixed(2)} s.
              </>
            )}
            {tech === 'ws' && (
              <>
                WebSocket: 1 request (bắt tay), sau đó mỗi tin chỉ thêm 2–6 byte header, trễ {lat.toFixed(2)} s, và gửi được cả hai chiều.
              </>
            )}
          </p>
          <p>
            Cái giá của WebSocket: kết nối có <b>trạng thái</b>, sống lâu. Server phải giữ hàng nghìn socket mở, load balancer phải hỗ trợ
            Upgrade và timeout dài, client phải tự kết nối lại khi đứt, và khi có nhiều server cần pub/sub (Redis...) để đẩy tin tới đúng
            máy đang giữ socket của người nhận. Thử đổi kỹ thuật trong Inputs để so sánh.
          </p>
        </>
      ),
      log: log.ok(`req=${s.m.req}, bytes≈${s.m.bytes}, latency=${lat.toFixed(2)}s`),
    },
    () => {
      s.now = 12.5;
      s.raw = null;
    },
  );
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CX = 130;
const SX = 470;
const T0 = 92;
const PX = 33;
const ty = (t: number) => T0 + t * PX;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const tech = (['poll', 'long', 'ws'].includes(String(inputs.technique)) ? String(inputs.technique) : 'ws') as Tech;
  const lastId = s.arrows[s.arrows.length - 1]?.id;
  const got = s.evs.filter((e) => e.got !== null);
  const lat = got.length ? got.reduce((a, e) => a + (e.got! - e.t), 0) / got.length : null;
  return (
    <Stage label="Polling, long-polling và WebSocket">
      <Box x={CX - 70} y={24} w={140} h={46} title="Client" sub="trình duyệt" tone="app" />
      <Box x={SX - 70} y={24} w={140} h={46} title="Server" sub="chat.shop.vn" tone="kernel" />
      <Pill x={(CX + SX) / 2} y={36} anchor="middle" text={s.conn.text} tone={s.conn.tone} solid={s.conn.tone === 'ok'} />
      <line x1={CX} x2={CX} y1={72} y2={ty(13)} style={{ stroke: 'var(--line-2)', strokeDasharray: '4 5' }} />
      <line x1={SX} x2={SX} y1={72} y2={ty(13)} style={{ stroke: 'var(--line-2)', strokeDasharray: '4 5' }} />
      {Array.from({ length: 13 }).map((_, i) => (
        <text key={i} x={22} y={ty(i) + 4} fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
          {i}s
        </text>
      ))}

      {/* request đang treo (long-polling) */}
      {s.holds.map((h) => (
        <rect
          key={h.id}
          x={SX - 6}
          y={ty(h.t0)}
          width={12}
          height={Math.max(2, ty(h.t1 ?? s.now) - ty(h.t0))}
          rx={4}
          className="tone-dns"
          style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', transition: 'height var(--dur)' }}
        />
      ))}

      {s.arrows.map((a) => {
        const [x0, x1] = a.from === 'c' ? [CX + 3, SX - 8] : [SX - 3, CX + 8];
        const active = a.id === lastId;
        return (
          <g key={a.id}>
            <g className={`wire tone-${a.tone}${active ? ' is-active' : ''}`}>
              <path d={`M${x0},${ty(a.t0)} L${x1},${ty(a.t1)}`} markerEnd={`url(#arrow-${a.tone})`} />
            </g>
            <text
              x={a.from === 'c' ? CX + 12 : SX - 12}
              y={ty(a.t0) - 4}
              textAnchor={a.from === 'c' ? 'start' : 'end'}
              className="wire-label"
            >
              {a.text}
            </text>
          </g>
        );
      })}

      {/* tin tới server / tới client */}
      {s.evs.map((e) => (
        <g key={e.id}>
          <circle cx={SX} cy={ty(e.t)} r={5} className="tone-dns" style={{ fill: 'var(--tone)' }} />
          <text x={SX + 10} y={ty(e.t) + 4} fontSize={13} style={{ fill: 'var(--c-dns)' }}>
            tin {e.id}
          </text>
        </g>
      ))}
      {[...new Set(s.evs.filter((e) => e.got !== null).map((e) => e.got!))].map((g) => {
        const ids = s.evs.filter((e) => e.got === g);
        return (
          <text key={g} x={CX - 8} y={ty(g) + 4} fontSize={12.5} textAnchor="end" style={{ fill: 'var(--c-ok)' }}>
            ✓{ids.map((e) => e.id).join(',')} {ids.length === 1 ? `+${(g - ids[0].t).toFixed(2)}s` : ''}
          </text>
        );
      })}

      {/* đồng hồ */}
      <line x1={CX} x2={SX + 50} y1={ty(s.now)} y2={ty(s.now)} style={{ stroke: 'var(--c-danger)', strokeWidth: 1.5, strokeDasharray: '6 4', transition: 'all var(--dur)' }} />

      {/* Bảng bên phải */}
      <Html x={540} y={24} w={400} h={214}>
        <div className={`minitable tone-${s.raw?.tone ?? 'muted'}`} style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">{s.raw ? s.raw.title : 'Trên dây (HTTP)'}</div>
          <div style={{ padding: '4px 8px', fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: '17px', whiteSpace: 'pre', overflow: 'hidden' }}>
            {s.raw ? s.raw.lines.join('\n') : <span style={{ color: 'var(--muted)' }}>{tech === 'ws' ? '(sau 101: không còn HTTP)' : '(chưa có)'}</span>}
          </div>
        </div>
      </Html>
      <Html x={540} y={246} w={400} h={198}>
        {s.frame ? (
          <div className="minitable tone-ok" style={{ height: '100%', boxSizing: 'border-box' }}>
            <div className="minitable-title">{s.frame.title}</div>
            {s.frame.rows.map(([k, v], i) => (
              <div
                key={i}
                style={{
                  display: 'flex',
                  gap: 8,
                  padding: '0 8px',
                  lineHeight: '19px',
                  background: s.frame!.hl.includes(i) ? 'color-mix(in srgb, var(--tone) 28%, transparent)' : undefined,
                }}
              >
                <span style={{ minWidth: 86, color: 'var(--muted)', fontSize: 13.5 }}>{k}</span>
                <span style={{ fontFamily: 'var(--mono)', fontSize: 11.5, wordBreak: 'break-all' }}>{v}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="minitable tone-muted" style={{ padding: '6px 10px', height: '100%', boxSizing: 'border-box' }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>Frame WebSocket</div>
            <div style={{ color: 'var(--muted)' }}>
              {tech === 'ws'
                ? 'Sẽ xuất hiện sau khi nâng cấp xong.'
                : 'Kỹ thuật này không dùng frame: mỗi tin là một response HTTP trọn vẹn, kèm header đầy đủ.'}
            </div>
          </div>
        )}
      </Html>
      <Html x={540} y={452} w={400} h={80}>
        <MiniTable
          title="Chi phí cho tới giờ"
          tone="app"
          head={['request HTTP', 'byte header', 'response rỗng', 'trễ TB']}
          rows={[[s.m.req, `~${s.m.bytes}`, s.m.empty, lat === null ? '-' : `${lat.toFixed(2)} s`]]}
        />
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vấn đề: server muốn nói trước</h2>
      <p>
        HTTP là mô hình <b>hỏi rồi đáp</b>: client gửi request, server trả response. Nhưng chat, thông báo, giá cổ phiếu, trạng thái đơn
        hàng, game nhiều người chơi... cần <b>server chủ động đẩy</b> dữ liệu xuống. Có ba cách kinh điển.
      </p>

      <h2>So sánh</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Polling</th>
            <th>Long-polling</th>
            <th>WebSocket</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Độ trễ</td>
            <td>≈ nửa chu kỳ hỏi</td>
            <td>≈ 1 lượt truyền</td>
            <td>≈ 1 lượt truyền</td>
          </tr>
          <tr>
            <td>Chi phí mỗi tin</td>
            <td>cả trăm byte header, nhiều request rỗng</td>
            <td>1 request + response đầy đủ</td>
            <td>2–14 byte header frame</td>
          </tr>
          <tr>
            <td>Hai chiều</td>
            <td>không (cần request riêng)</td>
            <td>không</td>
            <td>có, trên cùng kết nối</td>
          </tr>
          <tr>
            <td>Hạ tầng</td>
            <td>gì cũng chạy</td>
            <td>cần timeout dài</td>
            <td>LB/proxy phải hỗ trợ Upgrade, kết nối sống lâu</td>
          </tr>
          <tr>
            <td>Trạng thái ở server</td>
            <td>không</td>
            <td>request đang treo</td>
            <td>socket mở suốt phiên</td>
          </tr>
        </tbody>
      </table>
      <p>
        Còn một lựa chọn nữa: <b>Server-Sent Events (SSE)</b>, một response HTTP không bao giờ kết thúc, server ghi từng dòng{' '}
        <code>data: …</code>. Chỉ một chiều (server → client), nhưng đơn giản, tự kết nối lại, chạy tốt trên HTTP/2. Rất hợp cho thông báo
        và stream kết quả.
      </p>

      <h2>Bắt tay WebSocket</h2>
      <pre>
        <code>{`GET /ws HTTP/1.1
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Key: <16 byte ngẫu nhiên, base64>
Sec-WebSocket-Version: 13

HTTP/1.1 101 Switching Protocols
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Accept: base64(sha1(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))`}</code>
      </pre>

      <h2>Cấu trúc frame</h2>
      <ul>
        <li>
          Byte 1: <b>FIN</b> (frame cuối của message) + <b>opcode</b>: 0x1 text, 0x2 binary, 0x0 phần tiếp theo, 0x8 close, 0x9 ping, 0xA
          pong.
        </li>
        <li>
          Byte 2: <b>MASK</b> + độ dài (≤125; 126 → thêm 2 byte độ dài; 127 → thêm 8 byte).
        </li>
        <li>4 byte masking key nếu MASK = 1 (bắt buộc với frame từ client).</li>
        <li>Payload.</li>
      </ul>

      <h2>Lỗi hay gặp khi đưa WebSocket lên production</h2>
      <ul>
        <li>
          Load balancer/proxy cắt kết nối im lặng sau 60 s (mặc định của nhiều LB): cần ping định kỳ ngắn hơn timeout đó. Nginx cần{' '}
          <code>proxy_set_header Upgrade $http_upgrade;</code> và <code>Connection "upgrade"</code>.
        </li>
        <li>Không có logic kết nối lại (kèm backoff) ở client: mất mạng một lần là "chết" vĩnh viễn.</li>
        <li>
          Nhiều instance server: tin cho người dùng X phải tới đúng instance đang giữ socket của X, cần pub/sub (Redis, NATS) hoặc cơ chế định tuyến tới đúng instance. Sticky
          session chỉ giữ các request của một client ở cùng nơi, không tự chuyển tin từ instance của người gửi sang người nhận.
        </li>
        <li>Quên kiểm tra header Origin khi bắt tay: trang web lạ có thể mở WebSocket tới server bạn bằng cookie của người dùng.</li>
        <li>Deploy lại server làm rớt toàn bộ kết nối cùng lúc, và mọi client cùng kết nối lại một lúc: thêm jitter vào backoff.</li>
        <li>
          Gửi token trong URL (<code>wss://…/ws?token=…</code>): URL hay bị ghi vào access log của proxy. Ưu tiên cookie, hoặc gửi token
          trong message đầu tiên rồi mới đánh dấu kết nối là đã xác thực.
        </li>
        <li>
          Gửi cho client chậm mà không nhìn <code>ws.bufferedAmount</code>: tin dồn trong RAM server y như bài{' '}
          <a href="#/lesson/backpressure">Backpressure</a>. Đặt ngưỡng, quá thì bỏ tin cũ hoặc đóng kết nối (mã 1008/1013).
        </li>
      </ul>

      <h2>Cấu hình nginx cho WebSocket</h2>
      <pre>
        <code>{`location /ws {
    proxy_pass http://chat_backend;
    proxy_http_version 1.1;                  # bắt buộc: Upgrade không có ở HTTP/1.0
    proxy_set_header Upgrade $http_upgrade;  # Upgrade/Connection là hop-by-hop,
    proxy_set_header Connection "upgrade";   # proxy không tự chuyển tiếp
    proxy_read_timeout 75s;                  # > chu kỳ ping của server
}`}</code>
      </pre>

      <h2>Khi nào chọn cái nào?</h2>
      <ul>
        <li>
          <b>Polling</b>: dữ liệu đổi chậm, độ trễ vài giây chấp nhận được, số client ít (trạng thái job, dashboard nội bộ). Rẻ nhất về
          hạ tầng, cache được.
        </li>
        <li>
          <b>SSE</b>: chỉ cần server → client (thông báo, giá, stream output của LLM). Là HTTP thường nên qua mọi proxy, tự reconnect với{' '}
          <code>Last-Event-ID</code>.
        </li>
        <li>
          <b>WebSocket</b>: cần hai chiều, tần suất cao, độ trễ thấp (chat, game, cộng tác realtime). Chấp nhận kết nối có trạng thái.
        </li>
        <li>
          <b>Push notification</b> (APNs/FCM): app di động đang tắt hoặc ở nền; không giữ được WebSocket.
        </li>
      </ul>

      <h2>Vận hành ở quy mô lớn</h2>
      <ul>
        <li>
          Mỗi kết nối là một file descriptor + buffer kernel + object trong app (vài KB tới vài chục KB). 100.000 kết nối cần nâng{' '}
          <code>ulimit -n</code>, và tính RAM cho chúng. Nén <code>permessage-deflate</code> tốn thêm RAM mỗi kết nối.
        </li>
        <li>
          Kết nối sống lâu làm <b>deploy khó hơn</b>: phải drain (gửi close 1012/1001, chờ client nối sang instance mới) thay vì cắt ngang.
        </li>
        <li>
          Nhiều instance: lưu bản đồ <code>user → instance</code> hoặc dùng pub/sub để tin tới đúng server đang giữ socket (bài{' '}
          <a href="#/lesson/chat-realtime">Chat & P2P</a>).
        </li>
        <li>
          Trên HTTP/2 có biến thể WebSocket qua extended CONNECT (RFC 8441), nhưng phần lớn hạ tầng vẫn dùng Upgrade trên HTTP/1.1.
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Khi nào nên dùng WebSocket thay cho polling?</b> Khi server cần đẩy dữ liệu thường xuyên với độ trễ thấp, hoặc cần hai chiều.
          Nếu chỉ một chiều, cân nhắc SSE; nếu thay đổi hiếm, polling đơn giản hơn.
        </li>
        <li>
          <b>Vì sao frame từ client phải mask?</b> Để JavaScript độc hại không tạo được chuỗi byte trông như request HTTP, đầu độc cache
          của proxy trung gian không hiểu WebSocket.
        </li>
        <li>
          <b>Scale WebSocket ra nhiều server thế nào?</b> LB hỗ trợ Upgrade + timeout dài, heartbeat, pub/sub giữa các instance, client
          reconnect có backoff + jitter và đồng bộ lại tin đã lỡ.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# DevTools → Network → lọc "WS" → chọn kết nối → tab Messages để xem từng frame

# Bắt tay thủ công bằng curl (in ra 101 nếu server hỗ trợ).
# --http1.1: Upgrade chỉ có trong HTTP/1.1, không ép thì curl có thể chọn HTTP/2 qua ALPN
curl -i -N --http1.1 -H "Connection: Upgrade" -H "Upgrade: websocket" \\
     -H "Sec-WebSocket-Version: 13" -H "Sec-WebSocket-Key: ${WS_KEY}" \\
     https://example.com/ws

# Đếm số kết nối WebSocket đang mở trên server
ss -tn state established '( sport = :443 )' | wc -l`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/http-basics">HTTP cơ bản</a>, <a href="#/lesson/heartbeat">Heartbeat</a>,{' '}
        <a href="#/lesson/chat-realtime">Chat & gọi P2P</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'websocket',
  section: 'net',
  order: 174,
  stage: 7,
  level: 'Middle',
  title: 'WebSocket: kênh hai chiều thời gian thực',
  short: 'WebSocket',
  summary: 'Từ HTTP Upgrade tới kết nối hai chiều. So sánh với polling và long-polling khi server cần đẩy dữ liệu xuống client.',
  code: [
    { name: 'client', lang: 'go', source: '', variants: CLIENT, caption: 'Ba cách nhận tin mới phía client' },
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Phía server tương ứng' },
  ],
  inputs: [
    {
      key: 'technique',
      label: 'Kỹ thuật',
      type: 'select',
      options: [
        { value: 'poll', label: 'Polling (hỏi mỗi 2 giây)' },
        { value: 'long', label: 'Long-polling' },
        { value: 'ws', label: 'WebSocket' },
      ],
    },
  ],
  defaults: { technique: 'ws' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Client gửi lên' },
    { tone: 'ok', label: 'Có dữ liệu / tin nhắn' },
    { tone: 'muted', label: 'Response rỗng' },
    { tone: 'dns', label: 'Tin tới server / request đang treo' },
    { tone: 'kernel', label: 'Ping / pong' },
    { tone: 'danger', label: 'Close' },
  ],
};

export default lesson;
