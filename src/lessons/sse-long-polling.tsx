import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Tech = 'short' | 'long' | 'sse';
type SegKind = 'empty' | 'data' | 'fail' | 'timeout' | 'conn' | 'broken';

interface Seg {
  t0: number;
  t1: number;
  kind: SegKind;
}
interface Sim {
  segs: Seg[];
  /** Thời điểm client nhận được từng sự kiện; null = mất hẳn. */
  got: (number | null)[];
  pings: number[];
  bytes: { t: number; b: number }[];
}
interface S {
  now: number;
  raw: { title: string; lines: string[]; tone: Tone } | null;
  right: 'phone' | 'path';
  path: { hl: string[]; note: string; tone: Tone };
  pill: { text: string; tone: Tone } | null;
}

const H = 600; // 10 phút
const OW = 0.05; // trễ một chiều 50 ms
const THINK = 0.2; // client xử lý response rồi gửi request kế tiếp
const POLL = 2;
const LPT = 30; // long polling giữ tối đa 30 s
const PING = 15;
const RETRY = 5;
const D0 = 300; // mất mạng từ 300 s
const D1 = 328; // tới 328 s
const REQ_B = 450; // request line + Host + Cookie + User-Agent…
const RESP_H = 200; // status line + header response
const EVB = 110; // một sự kiện JSON
const SNAP_B = 180; // ảnh chụp trạng thái đơn (polling không con trỏ)

const EV = [
  { t: 95, code: 'PACKED', name: 'Đã đóng gói' },
  { t: 241, code: 'PICKED_UP', name: 'Shipper lấy hàng' },
  { t: 241.2, code: 'ETA', name: 'Dự kiến 15:40' },
  { t: 317, code: 'NEAR', name: 'Shipper cách 1 km' },
  { t: 451, code: 'DELIVERED', name: 'Đã giao' },
];

const TECH_NAME: Record<Tech, string> = { short: 'Short polling', long: 'Long polling', sse: 'SSE' };

function simShort(drop: boolean, cursor: boolean): Sim {
  const segs: Seg[] = [];
  const bytes: Sim['bytes'] = [];
  const got: (number | null | undefined)[] = EV.map(() => undefined);
  for (let t = 0; t < H; t += POLL) {
    if (drop && t >= D0 && t < D1) {
      segs.push({ t0: t, t1: t, kind: 'fail' });
      continue;
    }
    const fresh = EV.map((_, i) => i).filter((i) => got[i] === undefined && EV[i].t <= t + OW);
    fresh.forEach((i) => (got[i] = t + 2 * OW));
    segs.push({ t0: t, t1: t + 2 * OW, kind: fresh.length ? 'data' : 'empty' });
    bytes.push({ t, b: REQ_B + RESP_H + (cursor ? 2 + EVB * fresh.length : SNAP_B) });
  }
  return { segs, got: got.map((g) => g ?? null), pings: [], bytes };
}

function simLong(drop: boolean, cursor: boolean): Sim {
  const segs: Seg[] = [];
  const bytes: Sim['bytes'] = [];
  const got: (number | null | undefined)[] = EV.map(() => undefined);
  let t = 0;
  let guard = 0;
  while (t < H && guard++ < 400) {
    if (drop && t >= D0 && t < D1) {
      segs.push({ t0: t, t1: t, kind: 'fail' });
      t += RETRY;
      continue;
    }
    const a = t + OW; // request tới server
    const ready = EV.map((_, i) => i).filter((i) => got[i] === undefined && EV[i].t <= a);
    if (ready.length) {
      if (cursor) {
        ready.forEach((i) => (got[i] = a + OW));
        segs.push({ t0: t, t1: a + OW, kind: 'data' });
        bytes.push({ t, b: REQ_B + RESP_H + EVB * ready.length });
        t = a + OW + THINK;
        continue;
      }
      ready.forEach((i) => (got[i] = null)); // không có con trỏ: sự kiện xảy ra lúc không ai chờ → mất
    }
    const nextI = EV.findIndex((e, i) => got[i] === undefined && e.t > a);
    const deadline = a + LPT;
    const wake = nextI >= 0 && EV[nextI].t < deadline ? EV[nextI].t : null;
    const close = wake ?? deadline;
    if (drop && D0 > t && D0 < close + OW) {
      segs.push({ t0: t, t1: D0, kind: 'fail' });
      bytes.push({ t, b: REQ_B });
      if (wake !== null && !cursor) got[nextI] = null;
      t = D0 + RETRY;
      continue;
    }
    if (wake !== null) {
      got[nextI] = wake + OW;
      segs.push({ t0: t, t1: wake + OW, kind: 'data' });
      bytes.push({ t, b: REQ_B + RESP_H + EVB });
      t = wake + OW + THINK;
    } else {
      segs.push({ t0: t, t1: deadline + OW, kind: 'timeout' });
      bytes.push({ t, b: REQ_B + RESP_H + 2 });
      t = deadline + OW + THINK;
    }
  }
  return { segs, got: got.map((g) => g ?? null), pings: [], bytes };
}

function simSse(drop: boolean, cursor: boolean): Sim {
  const segs: Seg[] = [];
  const bytes: Sim['bytes'] = [];
  const pings: number[] = [];
  const got: (number | null | undefined)[] = EV.map(() => undefined);
  const open = (t: number, until: number, kind: SegKind) => {
    segs.push({ t0: t, t1: until, kind });
    bytes.push({ t, b: REQ_B + RESP_H + 14 });
    for (let p = t + PING; p < until; p += PING) {
      pings.push(p);
      bytes.push({ t: p, b: 8 });
    }
    EV.forEach((e, i) => {
      if (got[i] === undefined && e.t >= t && e.t < until) {
        got[i] = e.t + OW;
        bytes.push({ t: e.t, b: EVB });
      }
    });
  };
  if (!drop) open(0, H, 'conn');
  else {
    open(0, D0, 'broken');
    let t = D0 + RETRY;
    while (t < D1) {
      segs.push({ t0: t, t1: t, kind: 'fail' });
      t += RETRY;
    }
    EV.forEach((e, i) => {
      if (got[i] === undefined && e.t < t) {
        if (cursor) {
          got[i] = t + 2 * OW;
          bytes.push({ t, b: EVB });
        } else got[i] = null;
      }
    });
    open(t, H, 'conn');
  }
  return { segs, got: got.map((g) => g ?? null), pings, bytes };
}

function simulate(tech: Tech, drop: boolean, cursor: boolean): Sim {
  return tech === 'short' ? simShort(drop, cursor) : tech === 'long' ? simLong(drop, cursor) : simSse(drop, cursor);
}

function metricsAt(sim: Sim, now: number) {
  const segs = sim.segs.filter((s) => s.t0 <= now);
  const delivered = EV.map((e, i) => ({ e, g: sim.got[i] })).filter((x) => x.g !== null && x.g <= now + 1e-9);
  const lat = delivered.length ? delivered.reduce((a, x) => a + (x.g! - x.e.t), 0) / delivered.length : null;
  return {
    req: segs.length,
    empty: segs.filter((s) => (s.kind === 'empty' || s.kind === 'timeout') && s.t1 <= now + 1e-9).length,
    fail: segs.filter((s) => s.kind === 'fail').length,
    bytes: sim.bytes.filter((b) => b.t <= now + 1e-9).reduce((a, b) => a + b.b, 0),
    pings: sim.pings.filter((p) => p <= now).length,
    got: delivered.length,
    lat,
    lost: EV.filter((e, i) => sim.got[i] === null && e.t <= now).length,
  };
}

const n2 = (x: number) => (Math.round(x * 100) / 100).toString();
const kb = (b: number) => (b / 1024).toFixed(1);
const lat2 = (x: number | null) => (x === null ? '-' : `${x.toFixed(2)} s`);

/* ---------------- Code ---------------- */

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'sse.go',
    source: `// sse.go: GET /orders/{id}/stream (net/http, Go 1.22+)
func stream(w http.ResponseWriter, r *http.Request) { «route»
	h := w.Header() «headers»
	h.Set("Content-Type", "text/event-stream") «headers»
	h.Set("Cache-Control", "no-cache") «headers»
	h.Set("X-Accel-Buffering", "no") // bảo Nginx đừng gom response «headers»
	rc := http.NewResponseController(w)
	id := r.PathValue("id")
	sub := bus.Subscribe(r.Context(), "order:"+id) // Redis pub/sub, đăng ký TRƯỚC khi phát bù «sub»
	defer sub.Close() «close»
	send := func(e Event) { «write»
		fmt.Fprintf(w, "id: %d\\nevent: status\\ndata: %s\\n\\n", e.ID, e.JSON) «write»
		rc.Flush() // đẩy ngay xuống socket, không nằm chờ trong buffer «flush»
	}
	fmt.Fprint(w, "retry: 5000\\n\\n") // mất kết nối: chờ 5 s rồi nối lại «retry»
	rc.Flush() // gửi header ngay để EventSource chuyển sang OPEN «retry»
	last, _ := strconv.ParseInt(r.Header.Get("Last-Event-ID"), 10, 64) // 0 nếu lần đầu «resume»
	for _, e := range history.Since(id, last) { send(e); last = e.ID } // phát bù phần bị lỡ «resume»
	ping := time.NewTicker(15 * time.Second) «ping»
	defer ping.Stop() «ping»
	for {
		select {
		case e := <-sub.C: «write»
			if e.ID > last { send(e); last = e.ID } // bỏ bản trùng với phần phát bù «write»
		case <-ping.C: «ping»
			fmt.Fprint(w, ": ping\\n\\n"); rc.Flush() // comment: giữ kết nối qua LB «ping»
		case <-r.Context().Done(): // client đóng tab hoặc mất mạng «close»
			return «close»
		}
	}
}
`,
  },
  node: {
    file: 'sse.ts',
    source: `// sse.ts: GET /orders/:id/stream (express + ioredis)
app.get("/orders/:id/stream", async (req, res) => { «route»
  res.writeHead(200, { «headers»
    "Content-Type": "text/event-stream", «headers»
    "Cache-Control": "no-cache", «headers»
    "X-Accel-Buffering": "no", // bảo Nginx đừng gom response «headers»
  }); «headers»
  const id = req.params.id;
  let last = Number(req.get("Last-Event-ID") ?? 0); // 0 nếu lần đầu «resume»
  const send = (e: OrderEvent) => { «write»
    if (e.id <= last) return; // bỏ bản trùng với phần phát bù «write»
    last = e.id; «write»
    res.write(\`id: \${e.id}\\nevent: status\\ndata: \${JSON.stringify(e.data)}\\n\\n\`); «write»
  }; // res.write() gửi ngay; nhớ tắt middleware compression cho route này «flush»
  const sub = redis.duplicate(); // pub/sub cần một kết nối Redis riêng «sub»
  let replaying = true;
  const pending: OrderEvent[] = []; // giữ live trong lúc đọc lịch sử
  let ping: ReturnType<typeof setInterval> | undefined;
  res.on("close", () => { clearInterval(ping); sub.disconnect(); }); // dọn cả khi phát bù lỗi «close»
  sub.on("message", (_ch, msg) => { «sub»
    const e: OrderEvent = JSON.parse(msg);
    if (!replaying) send(e);
    else if (pending.length < 1024) pending.push(e);
    else res.destroy(); // quá tải: nối lại từ id cuối, không âm thầm bỏ tin
  }); «sub»
  await sub.subscribe(\`order:\${id}\`); // đăng ký TRƯỚC khi phát bù «sub»
  res.write("retry: 5000\\n\\n"); // mất kết nối: chờ 5 s rồi nối lại «retry»
  const missed = await history.since(id, last); // ORDER BY id, subscribe đã sẵn sàng «resume»
  if (res.destroyed) return;
  for (const e of missed) send(e); // lịch sử trước, chưa cập nhật last theo live «resume»
  for (const e of pending.sort((a, b) => a.id - b.id)) send(e); // bỏ trùng với lịch sử «resume»
  pending.length = 0; replaying = false; // drain không await: callback live không xen vào
  ping = setInterval(() => res.write(": ping\\n\\n"), 15_000); // giữ kết nối qua LB «ping»
});
`,
  },
  java: {
    file: 'OrderStreamController.java',
    source: `// OrderStreamController.java (Spring MVC SseEmitter)
@GetMapping(path = "/orders/{id}/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE) «route,headers»
SseEmitter stream(@PathVariable long id, «route»
                  @RequestHeader(value = "Last-Event-ID", defaultValue = "0") long last, «resume»
                  HttpServletResponse resp) throws IOException {
    resp.setHeader("Cache-Control", "no-cache"); «headers»
    resp.setHeader("X-Accel-Buffering", "no"); // bảo Nginx đừng gom response «headers»
    var emitter = new SseEmitter(0L); // 0 = không tự hết hạn «route»
    var lastSent = new AtomicLong(last);
    var gate = new Object();
    var replaying = new AtomicBoolean(true);
    var pending = new ArrayList<OrderEvent>();
    Consumer<OrderEvent> send = e -> { synchronized (gate) { «write»
        if (e.id() <= lastSent.get()) return; // bỏ bản trùng với phần phát bù «write»
        try { «write»
            emitter.send(SseEmitter.event().id(String.valueOf(e.id())).name("status").data(e.data())); «write»
            lastSent.set(e.id()); // send() ghi và flush ngay «write,flush»
        } catch (IOException ex) { emitter.completeWithError(ex); } «close»
    }};
    var sub = bus.subscribe("order:" + id, e -> { synchronized (gate) { «sub»
        if (!replaying.get()) send.accept(e);
        else if (pending.size() < 1024) pending.add(e);
        else emitter.completeWithError(new IOException("replay buffer full"));
    }}); // đăng ký TRƯỚC khi đọc lịch sử «sub»
    emitter.send(SseEmitter.event().reconnectTime(5000)); // "retry: 5000" «retry»
    var missed = history.since(id, last); // ORDER BY id «resume»
    synchronized (gate) {
        missed.forEach(send); // lịch sử trước, live sau «resume»
        pending.sort(Comparator.comparingLong(OrderEvent::id));
        pending.forEach(send); pending.clear(); replaying.set(false); «resume»
    }
    var ping = scheduler.scheduleAtFixedRate(() -> { «ping»
        try { emitter.send(SseEmitter.event().comment("ping")); } // ": ping" giữ kết nối qua LB «ping»
        catch (IOException ex) { emitter.completeWithError(ex); } «ping»
    }, 15, 15, TimeUnit.SECONDS); «ping»
    emitter.onCompletion(() -> { sub.close(); ping.cancel(false); }); // client đóng hoặc mất mạng «close»
    return emitter; // thread xử lý request được trả về pool ngay «route»
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: GET /orders/{id}/stream (ASP.NET Core minimal API)
app.MapGet("/orders/{id}/stream", async (long id, HttpContext ctx, CancellationToken ct) => «route»
{
    var res = ctx.Response;
    res.Headers.ContentType = "text/event-stream"; «headers»
    res.Headers.CacheControl = "no-cache"; «headers»
    res.Headers["X-Accel-Buffering"] = "no"; // bảo Nginx đừng gom response «headers»
    long.TryParse(ctx.Request.Headers["Last-Event-ID"], out var last); // 0 nếu lần đầu «resume»
    var queue = Channel.CreateBounded<OrderEvent>(1024);
    await using var sub = await bus.SubscribeAsync($"order:{id}", e => {
        if (!queue.Writer.TryWrite(e)) ctx.Abort(); // quá tải: nối lại để phát bù
    }); // đăng ký TRƯỚC «sub»
    await res.WriteAsync("retry: 5000\\n\\n", ct); // mất kết nối: chờ 5 s rồi nối lại «retry»
    await res.Body.FlushAsync(ct); // gửi header ngay để EventSource chuyển sang OPEN «retry»
    async Task Send(OrderEvent e)
    {
        if (e.IsPing) await res.WriteAsync(": ping\\n\\n", ct); // comment: giữ kết nối qua LB «ping»
        else if (e.Id > last) // bỏ bản trùng với phần phát bù «write»
        {
            await res.WriteAsync($"id: {e.Id}\\nevent: status\\ndata: {e.Json}\\n\\n", ct); «write»
            last = e.Id; «write»
        }
        await res.Body.FlushAsync(ct); // đẩy ngay xuống socket «flush»
    }
    foreach (var e in await history.SinceAsync(id, last)) await Send(e); // lịch sử ORDER BY id trước «resume»
    using var ping = new Timer(_ => queue.Writer.TryWrite(OrderEvent.Ping), null, 15_000, 15_000); «ping»
    await foreach (var e in queue.Reader.ReadAllAsync(ct)) await Send(e); // live sau, bỏ trùng «close»
});
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: GET /orders/{id}/stream (axum::response::sse + Redis → broadcast)
async fn stream(Path(id): Path<i64>, headers: HeaderMap, State(st): State<App>) «route»
    -> (HeaderMap, Sse<impl Stream<Item = Result<Event, Infallible>>>) { «route»
    let last: i64 = headers.get("last-event-id") «resume»
        .and_then(|v| v.to_str().ok()?.parse().ok()).unwrap_or(0); // 0 nếu lần đầu «resume»
    let live = BroadcastStream::new(st.bus.subscribe(id)); // đăng ký TRƯỚC khi phát bù «sub»
    let missed = stream::iter(st.history.since(id, last).await); // phát bù phần bị lỡ «resume»
    let mut sent = last;
    let live = live.take_while(|r| futures_util::future::ready(r.is_ok())) // lag: đóng để client phát bù
        .filter_map(|r| async move { r.ok() });
    let events = missed.chain(live) «write»
        .filter(move |e| { let fresh = e.id > sent; if fresh { sent = e.id; } async move { fresh } }) // bỏ trùng «write»
        .map(|e| Ok(Event::default().id(e.id.to_string()).event("status").data(e.json))); «write»
    let retry = stream::once(async { Ok(Event::default().retry(Duration::from_secs(5))) }); «retry»
    let mut h = HeaderMap::new();
    h.insert("x-accel-buffering", HeaderValue::from_static("no")); // bảo Nginx đừng gom response «headers»
    // Sse tự đặt Content-Type: text/event-stream + Cache-Control: no-cache, ghi và flush từng Event «headers,flush»
    (h, Sse::new(retry.chain(events)) «route»
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)).text("ping"))) // ": ping" «ping»
} // client ngắt → axum drop stream → huỷ đăng ký broadcast «close»
`,
  },
};

const CLIENT = `// order.js: chạy trong trình duyệt (fetch và EventSource có sẵn)
let since = 0; // con trỏ: id sự kiện cuối cùng đã nhận

// (1) Short polling: 2 giây hỏi một lần
setInterval(async () => {
  const r = await fetch(\`/orders/1042/events?since=\${since}\`);
  for (const e of await r.json()) { render(e); since = e.id; }
}, 2000);

// (2) Long polling: server giữ request tới khi có sự kiện, tối đa 30 s
async function longPoll() {
  for (;;) {
    try {
      const r = await fetch(\`/orders/1042/events?since=\${since}&wait=30\`);
      for (const e of await r.json()) { render(e); since = e.id; }
    } catch {
      await sleep(5000); // mất mạng: chờ 5 s rồi thử lại
    }
  }
}

// (3) Server-Sent Events: một kết nối, server đẩy xuống
function openStream() {
  const es = new EventSource("/orders/1042/stream");
  es.addEventListener("status", (e) => render(JSON.parse(e.data)));
  es.onerror = () => {
    // mất mạng: trình duyệt TỰ nối lại sau "retry" ms, kèm Last-Event-ID
    if (es.readyState === EventSource.CLOSED) setTimeout(openStream, 10_000);
    // CLOSED: server trả 5xx hoặc sai Content-Type, trình duyệt bỏ cuộc hẳn
  };
}
`;

const NGINX = `# nginx.conf: location phục vụ SSE và long polling
location /orders/ {
    proxy_pass http://app_upstream;
    proxy_http_version 1.1;          # keep-alive tới upstream
    proxy_set_header Connection "";  # không ép "Connection: close"
    proxy_buffering off;             # mặc định on: gom response rồi mới gửi
    proxy_read_timeout 1h;           # mặc định 60 s im lặng là cắt
    gzip off;                        # nén theo khối cũng giữ sự kiện lại
}
# Hoặc để app gửi header "X-Accel-Buffering: no" cho riêng /stream.
# AWS ALB: idle timeout mặc định 60 s → app gửi ": ping" mỗi 15 s.
`;

/** Số dòng (từ 1) của dòng đầu tiên chứa needle. */
function ln(src: string, needle: string) {
  const i = src.split('\n').findIndex((l) => l.includes(needle));
  return i < 0 ? 1 : i + 1;
}
const C = {
  since: ln(CLIENT, 'let since'),
  poll0: ln(CLIENT, 'setInterval(async'),
  poll1: ln(CLIENT, '}, 2000);'),
  pollFetch: ln(CLIENT, 'events?since=\${since}`);'),
  pollFor: ln(CLIENT, 'for (const e of await r.json())'),
  long0: ln(CLIENT, 'async function longPoll'),
  longFetch: ln(CLIENT, '&wait=30'),
  longCatch: ln(CLIENT, 'await sleep(5000)'),
  es0: ln(CLIENT, 'function openStream'),
  esNew: ln(CLIENT, 'new EventSource'),
  esListen: ln(CLIENT, 'addEventListener("status"'),
  esErr: ln(CLIENT, 'es.onerror'),
  esClosed: ln(CLIENT, 'EventSource.CLOSED'),
};
const longFor = C.longFetch + 1;
const NG = {
  buf: ln(NGINX, 'proxy_buffering'),
  read: ln(NGINX, 'proxy_read_timeout'),
  gzip: ln(NGINX, 'gzip off'),
  hdr: ln(NGINX, 'X-Accel-Buffering'),
  alb: ln(NGINX, 'AWS ALB'),
  ver: ln(NGINX, 'proxy_http_version'),
};

/* ---------------- Dữ liệu trên dây ---------------- */

const evJson = (i: number) => `{"order":1042,"status":"${EV[i].code}"}`;
const sseFrame = (i: number) => [`id: ${i + 1}`, 'event: status', `data: ${evJson(i)}`, ''];

const REQ_LINES = (path: string) => [
  `GET ${path} HTTP/1.1`,
  'Host: shop.vn',
  'Cookie: sid=9f2c…            (≈200 byte)',
  'User-Agent: Mozilla/5.0 …    (≈120 byte)',
];

type Raw = NonNullable<S['raw']>;
const RAW_NGINX: Record<Tech, Raw> = {
  sse: {
    title: 'Nginx mặc định: proxy_buffering on',
    tone: 'danger',
    lines: [
      'app → nginx : id: 1 … (110 byte), đã flush',
      'nginx buffer: 110 / 4096 byte → chưa đầy, giữ lại',
      'app → nginx : ": ping" (8 byte)',
      'nginx buffer: 118 / 4096 byte → vẫn giữ',
      'client      : (chưa nhận được gì)',
      '',
      'Sửa: app gửi "X-Accel-Buffering: no"',
      '     hoặc proxy_buffering off cho location',
      '→ nginx chuyển tiếp từng sự kiện ngay',
    ],
  },
  long: {
    title: 'Long polling qua Nginx',
    tone: 'kernel',
    lines: [
      'proxy_read_timeout 60s (mặc định)',
      '',
      'app giữ 30 s rồi trả []  → an toàn',
      '',
      'nếu app giữ 90 s:',
      '  60 s: nginx → client: 504 Gateway Timeout',
      '  client hỏi lại, app vẫn giữ request cũ',
    ],
  },
  short: {
    title: 'access.log trong 1 ms',
    tone: 'muted',
    lines: [
      '"GET /orders/1042/events?since=3" 200 2 0.004',
      '"GET /orders/2211/events?since=0" 200 2 0.003',
      '"GET /orders/1876/events?since=5" 200 2 0.004',
      '"GET /orders/3301/events?since=1" 200 2 0.005',
      '"GET /orders/1042/events?since=3" 200 2 0.003',
      '…',
      '→ 10.000 dòng/giây, gần hết là body "[]"',
    ],
  },
};
const RAW_LB: Raw = {
  title: 'Load balancer: idle timeout 60 s',
  tone: 'kernel',
  lines: [
    'SSE   : ": ping" mỗi 15 s → không bao giờ im 60 s',
    '        không ping: 60 s im lặng → LB đóng,',
    '        EventSource lỗi, nối lại, cứ thế mãi',
    'Long  : giữ ≤ 30 s → trả lời trước khi bị cắt',
    'Short : mỗi request < 1 s → không liên quan',
  ],
};
const RAW_TABS: Raw = {
  title: 'Chrome → shop.vn qua HTTP/1.1 (tối đa 6)',
  tone: 'app',
  lines: [
    'kết nối #1  tab 1: /orders/1042/stream (mở mãi)',
    'kết nối #2  tab 2: /orders/1043/stream',
    'kết nối #3  tab 3: /orders/1044/stream',
    'kết nối #4  tab 4: /orders/1045/stream',
    'kết nối #5  tab 5: /orders/1046/stream',
    'kết nối #6  tab 6: /orders/1047/stream',
    'tab 7: GET /api/cart → Pending (chờ kết nối rảnh)',
    '',
    'HTTP/2: 1 kết nối TCP, ~100 stream đồng thời',
  ],
};
const RAW_REDIS: Raw = {
  title: 'Redis: phát sự kiện giữa các instance',
  tone: 'dns',
  lines: [
    '# App B (giữ kết nối của khách đơn 1042)',
    'SUBSCRIBE order:1042',
    '',
    '# App A (nhận request từ app shipper)',
    'XADD order:1042:events * id 4 status NEAR',
    `PUBLISH order:1042 '{"id":4,"status":"NEAR"}'`,
    '(integer) 1      ← số subscriber đã nhận',
    '',
    'XADD: lịch sử để phát bù; PUBLISH: không lưu',
  ],
};
const RAW_DB: Raw = {
  title: 'Mỗi poll là một truy vấn',
  tone: 'muted',
  lines: [
    'SELECT id, status FROM order_events',
    ' WHERE order_id = 1042 AND id > 3',
    ' ORDER BY id;',
    '',
    '20.000 khách / 2 s = 10.000 truy vấn/giây',
    'đặt Redis phía trước: GET order:1042:last_id',
    '→ chỉ query DB khi last_id > since',
  ],
};
const RAW_WS: Raw = {
  title: 'SSE và WebSocket',
  tone: 'muted',
  lines: [
    '            SSE               WebSocket',
    'hướng       server → client   hai chiều',
    'dữ liệu     văn bản UTF-8     văn bản + nhị phân',
    'giao thức   HTTP thường       Upgrade → frame WS',
    'nối lại     tự động           tự viết',
    'phát bù     Last-Event-ID     tự viết',
    'qua proxy   như HTTP          cần hỗ trợ Upgrade',
  ],
};

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const tech = (['short', 'long', 'sse'].includes(String(inputs.technique)) ? String(inputs.technique) : 'sse') as Tech;
  const drop = inputs.drop === true || inputs.drop === 'true';
  const cursor = !(inputs.cursor === false || inputs.cursor === 'false');
  const sim = simulate(tech, drop, cursor);
  const all = { short: simulate('short', drop, cursor), long: simulate('long', drop, cursor), sse: simulate('sse', drop, cursor) };
  const m = (now: number) => metricsAt(sim, now);
  const lat = (i: number) => (sim.got[i] === null ? null : sim.got[i]! - EV[i].t);

  const r = recorder<S>({
    now: 0,
    raw: null,
    right: 'phone',
    path: { hl: [], note: '', tone: 'muted' },
    pill: null,
  });

  const step = (
    now: number,
    title: string,
    note: ReactNode,
    code: string,
    lg: ReturnType<typeof log.app> | ReturnType<typeof log.app>[],
    patch: Partial<S> = {},
  ) =>
    r.step({ title, note, code, log: lg }, (s) => {
      s.now = now;
      Object.assign(s, patch);
    });

  /* ---------- Mở đầu chung ---------- */
  step(
    0,
    'Trang theo dõi đơn #1042: chờ server báo tin',
    <>
      <p>
        Khách đặt hàng xong, mở trang <b>theo dõi đơn #1042</b> rồi để đó 10 phút. Trong 10 phút ấy server sẽ phát sinh 5 sự kiện:
        đóng gói (95 s), shipper lấy hàng (241 s), ETA mới (241.2 s, chỉ sau 0.2 s), shipper cách 1 km (317 s) và đã giao (451 s).
        Trung bình 2 phút mới có một tin, và không ai biết trước tin đến lúc nào.
      </p>
      <p>
        Vấn đề: HTTP là <b>hỏi rồi đáp</b>. Server không thể tự mở lời với trình duyệt; nó chỉ trả lời request mà trình duyệt gửi tới.
        Muốn khách thấy tin ngay, phải chọn một cách "lách" mô hình này.
      </p>
    </>,
    `client:${C.since}`,
    log.app(`technique=${tech} drop=${drop} cursor=${cursor}`),
    { pill: { text: `đang kể chi tiết: ${TECH_NAME[tech]}`, tone: 'app' } },
  );

  step(
    0,
    'Ba cách, cùng một dòng thời gian',
    <>
      <p>
        Ba làn trên sân khấu chạy <b>song song</b> trên cùng 5 sự kiện: <b>short polling</b> (2 giây hỏi một lần), <b>long polling</b>{' '}
        (hỏi rồi để server giữ request tới khi có tin) và <b>Server-Sent Events</b> (một response HTTP không bao giờ kết thúc, server
        ghi sự kiện vào đó). Làn đang tô đậm là kỹ thuật bạn chọn trong Inputs; các bước sau kể chi tiết làn đó.
      </p>
      <p>
        Cột phải mỗi làn đếm: số request, số response rỗng, số byte, độ trễ trung bình từ lúc sự kiện xảy ra ở server tới lúc trình
        duyệt nhận được, và số sự kiện khách <b>không bao giờ thấy</b>. Bảng "Màn hình khách" ở dưới cho biết từng sự kiện đến tay khách
        lúc nào.
      </p>
      {drop && <p className="muted">Bạn đã bật "mất mạng": từ 300 s tới 328 s điện thoại mất sóng (vào thang máy).</p>}
    </>,
    tech === 'short' ? `client:${C.poll0}-${C.poll1}` : tech === 'long' ? `client:${C.long0}-${C.longCatch + 2}` : `client:${C.es0}-${C.esListen}`,
    log.app('3 làn: short polling, long polling, SSE'),
  );

  /* ---------- Short polling ---------- */
  if (tech === 'short') {
    const path = cursor ? '/orders/1042/events?since=0' : '/orders/1042';
    step(
      OW * 2,
      't = 0: poll đầu tiên, nhận về rỗng',
      <>
        <p>
          Timer bắn, trình duyệt gửi một request HTTP đầy đủ: request line, Host, <b>Cookie</b> phiên đăng nhập, User-Agent… khoảng{' '}
          <b>{REQ_B} byte</b> chỉ để hỏi "có gì mới không?". Server phải xác thực session, đọc DB, rồi trả về{' '}
          {cursor ? (
            <>
              <code>[]</code>: 2 byte nội dung kèm ~{RESP_H} byte header.
            </>
          ) : (
            <>
              ảnh chụp trạng thái đơn (~{SNAP_B} byte), y hệt lần trước.
            </>
          )}
        </p>
        <p className="muted">
          {cursor
            ? 'Con trỏ since=<id cuối đã nhận> giúp server chỉ trả sự kiện mới, không trả lại cái client đã có.'
            : 'Không dùng con trỏ: mỗi lần hỏi nhận lại toàn bộ trạng thái. Vẫn đúng, chỉ tốn byte hơn.'}
        </p>
      </>,
      `client:${C.pollFetch}`,
      log.net(`GET ${path} → 200 ${cursor ? '[]' : '{status:"PAID"}'}`),
      {
        raw: {
          title: 'Poll #1 (request và response)',
          tone: 'muted',
          lines: [...REQ_LINES(path), '', 'HTTP/1.1 200 OK', 'Content-Type: application/json', '', cursor ? '[]' : '{"order":1042,"status":"PAID","eta":null}'],
        },
        pill: { text: 'mỗi 2 s một request mới', tone: 'app' },
      },
    );
    const a = m(94);
    step(
      94,
      `0 → 94 s: ${a.req} request, ${a.empty} cái rỗng`,
      <>
        <p>
          Đã gửi <b>{a.req}</b> request, tất cả đều trả về rỗng: ~<b>{kb(a.bytes)} KB</b> đi lại chỉ để nghe "chưa có gì". Mỗi request
          rỗng vẫn tốn trọn một vòng ở server: parse header, kiểm tra session, một câu SELECT.
        </p>
        <p>
          Nhân lên: <b>20.000</b> khách cùng mở trang theo dõi thì server nhận <b>20.000 / 2 = 10.000 request/giây</b>, và gần như tất cả
          đều rỗng. Làn long polling bên dưới cùng lúc đó mới gửi {metricsAt(all.long, 94).req} request; SSE chỉ 1.
        </p>
        <p className="muted">
          Tab bị ẩn: Chrome hãm timer của tab nền (tối đa 1 lần/giây, và sau 5 phút ẩn còn khoảng 1 lần/phút), nên polling trong tab
          nền còn chậm hơn nhiều so với con số 2 s.
        </p>
      </>,
      `client:${C.poll0}-${C.poll1}`,
      log.warn(`${a.req} poll, ${a.empty} rỗng, ${kb(a.bytes)} KB`),
      { raw: null },
    );
    step(
      95,
      't = 95 s: sự kiện E1 "Đã đóng gói" xảy ra ở server',
      <>
        <p>
          Kho bấm "đóng gói xong", server ghi sự kiện vào DB. Nhưng lúc này <b>không có request nào đang chờ</b>: poll vừa rồi (94 s) đã
          xong. Server không có cách nào báo cho trình duyệt, sự kiện nằm trong DB chờ lần hỏi kế tiếp.
        </p>
      </>,
      `client:${C.poll0}-${C.poll1}`,
      log.app('server: E1 PACKED @95s (chưa ai hỏi)'),
    );
    step(
      sim.got[0]!,
      `t = 96 s: poll mang E1 về, trễ ${lat2(lat(0))}`,
      <>
        <p>
          Poll lúc 96 s nhận được E1. Sự kiện đã nằm chờ ở server 1 giây, cộng thời gian đi về của request: độ trễ{' '}
          <b>{lat2(lat(0))}</b>. Trung bình, độ trễ của polling ≈ <b>nửa chu kỳ hỏi</b> (1 s) + một vòng mạng.
        </p>
        <p>
          Muốn nhanh hơn thì hỏi dày hơn: chu kỳ 0.5 s cho trễ ~0.25 s nhưng gấp 4 lần số request. Đây là cái thế kẹt của polling: độ trễ
          và chi phí kéo nhau theo hai chiều ngược nhau.
        </p>
      </>,
      `client:${C.pollFor}`,
      log.ok(`GET …since=0 → [E1] (trễ ${lat2(lat(0))})`),
      {
        raw: {
          title: 'Poll lúc 96 s: lần đầu có nội dung',
          tone: 'ok',
          lines: [
            `GET ${cursor ? '/orders/1042/events?since=0' : '/orders/1042'} HTTP/1.1`,
            '…(header như mọi lần)',
            '',
            'HTTP/1.1 200 OK',
            'Content-Type: application/json',
            '',
            cursor ? `[{"id":1,"status":"PACKED"}]` : '{"order":1042,"status":"PACKED","eta":null}',
          ],
        },
      },
    );
    step(
      sim.got[2]!,
      't = 241 s: E2 và E3 cách nhau 0.2 s, poll 242 s lấy cả hai',
      <>
        <p>
          Shipper quét mã (E2) và hệ thống tính ETA ngay sau đó (E3). Hai sự kiện sát nhau không làm khó polling: poll lúc 242 s{' '}
          {cursor ? (
            <>
              gửi <code>since=1</code>, server trả mọi sự kiện có id &gt; 1, tức cả E2 lẫn E3.
            </>
          ) : (
            <>nhận ảnh chụp trạng thái mới nhất, đã gồm cả trạng thái PICKED_UP lẫn ETA.</>
          )}
        </p>
        <p className="muted">
          Polling đọc từ nơi lưu trữ (DB) nên không "lỡ" sự kiện. Nếu chỉ đọc ảnh chụp, trạng thái trung gian đổi hai lần giữa hai lần hỏi
          sẽ không bao giờ hiện lên màn hình, nhưng trạng thái cuối vẫn đúng.
        </p>
      </>,
      `client:${C.pollFor}`,
      log.ok(`poll 242s → E2, E3 (trễ ${lat2(lat(1))}, ${lat2(lat(2))})`),
      {
        raw: {
          title: 'Poll lúc 242 s',
          tone: 'ok',
          lines: cursor
            ? ['GET /orders/1042/events?since=1 HTTP/1.1', '…', 'HTTP/1.1 200 OK', '', '[{"id":2,"status":"PICKED_UP"},', ' {"id":3,"status":"ETA","eta":"15:40"}]']
            : ['GET /orders/1042 HTTP/1.1', '…', 'HTTP/1.1 200 OK', '', '{"order":1042,"status":"PICKED_UP",', ' "eta":"15:40"}'],
        },
      },
    );
    if (drop) {
      const b = m(310);
      step(
        310,
        't = 300 s: mất mạng, poll nào cũng lỗi',
        <>
          <p>
            Điện thoại vào thang máy. <code>fetch()</code> ném lỗi ngay (<code>net::ERR_INTERNET_DISCONNECTED</code>), nhưng{' '}
            <code>setInterval</code> vẫn chạy đều: cứ 2 s thêm một lần thất bại. Tới giờ đã có <b>{b.fail}</b> lần thử hỏng.
          </p>
          <p className="muted">
            Polling rất "lì": nó không giữ trạng thái kết nối nào, nên khi mạng có lại thì lần hỏi đầu tiên tự lấy đủ phần đã lỡ.
          </p>
        </>,
        `client:${C.pollFetch}`,
        log.warn('fetch: net::ERR_INTERNET_DISCONNECTED'),
        { raw: null, pill: { text: 'offline: poll lỗi mỗi 2 s', tone: 'danger' } },
      );
    } else {
      const b = m(300);
      step(
        300,
        `5 phút: ${b.req} request, ${b.empty} cái rỗng`,
        <>
          <p>
            Sau 5 phút làn polling đã gửi <b>{b.req}</b> request, chỉ <b>{b.req - b.empty}</b> cái có nội dung ({(((b.req - b.empty) / b.req) * 100).toFixed(1)}%).
            Tổng ~<b>{kb(b.bytes)} KB</b> cho một khách. Long polling cùng lúc: {metricsAt(all.long, 300).req} request. SSE: 1 request.
          </p>
          <p className="muted">Thử bật "mất mạng giữa chừng" trong Inputs để xem mỗi kỹ thuật xử lý khi mất sóng ra sao.</p>
        </>,
        `client:${C.poll0}-${C.poll1}`,
        log.warn(`${b.req} poll, ${b.empty} rỗng`),
        { raw: null },
      );
    }
    step(
      sim.got[3]!,
      drop ? `t = 328 s: có mạng lại, poll lấy E4 (trễ ${lat2(lat(3))})` : `t = 318 s: poll lấy E4 (trễ ${lat2(lat(3))})`,
      drop ? (
        <>
          <p>
            E4 "shipper cách 1 km" xảy ra lúc 317 s, khi khách đang mất sóng. Lúc 328 s mạng có lại, poll đầu tiên{' '}
            {cursor ? (
              <>
                gửi <code>since=3</code>
              </>
            ) : (
              'đọc ảnh chụp'
            )}{' '}
            và nhận E4 ngay. Trễ <b>{lat2(lat(3))}</b>, đúng bằng thời gian mất sóng còn lại, không mất gì.
          </p>
        </>
      ) : (
        <p>
          E4 xảy ra lúc 317 s, poll 318 s mang về. Trễ <b>{lat2(lat(3))}</b>, vẫn quanh mức 1 s.
        </p>
      ),
      `client:${C.pollFor}`,
      log.ok(`poll → E4 (trễ ${lat2(lat(3))})`),
      { pill: { text: 'mỗi 2 s một request mới', tone: 'app' } },
    );
    step(
      400,
      'Tối ưu polling được tới đâu?',
      <>
        <p>
          <b>ETag / If-None-Match → 304 Not Modified</b>: bỏ được phần body, nhưng request, header, xác thực session và câu truy vấn kiểm
          tra phiên bản vẫn còn nguyên. Số request không giảm.
        </p>
        <p>
          <b>Giãn chu kỳ theo ngữ cảnh</b>: 2 s khi shipper đang giao, 30 s khi đơn mới đặt. <b>Thêm jitter</b> (±20%) để sau mỗi lần
          deploy, hàng chục nghìn client không cùng hỏi một nhịp. Polling vẫn hợp lý khi sự kiện dày, khách ít, hoặc hạ tầng không giữ
          được kết nối lâu.
        </p>
      </>,
      `client:${C.poll0}-${C.poll1}`,
      log.app('If-None-Match: "v7" → 304 (vẫn là 1 request)'),
      {
        raw: {
          title: 'Poll có ETag',
          tone: 'muted',
          lines: ['GET /orders/1042 HTTP/1.1', 'If-None-Match: "v7"', '…(Cookie, User-Agent như cũ)', '', 'HTTP/1.1 304 Not Modified', 'ETag: "v7"', '', '(không có body, nhưng vẫn ~600 byte header)'],
        },
      },
    );
    step(
      sim.got[4]!,
      `t = 452 s: poll lấy E5 "Đã giao" (trễ ${lat2(lat(4))})`,
      <p>
        Sự kiện cuối xảy ra lúc 451 s, khách thấy ở 452 s. Trang vẫn tiếp tục hỏi đều 2 giây một lần cho tới khi khách đóng tab, kể cả
        khi đơn đã giao xong và sẽ không bao giờ đổi nữa (trừ khi client tự dừng khi thấy trạng thái cuối).
      </p>,
      `client:${C.pollFor}`,
      log.ok(`E5 DELIVERED (trễ ${lat2(lat(4))})`),
      { raw: null },
    );
    const z = m(H);
    step(
      H,
      `10 phút: ${z.req} request cho 5 sự kiện`,
      <p>
        Tổng kết làn polling: <b>{z.req}</b> request, <b>{z.empty}</b> response rỗng{z.fail ? `, ${z.fail} lần lỗi khi mất mạng` : ''},
        ~<b>{kb(z.bytes)} KB</b>, trễ trung bình <b>{lat2(z.lat)}</b>, không lỡ sự kiện nào. So sánh với hai làn dưới ở cột phải.
      </p>,
      `client:${C.poll0}-${C.poll1}`,
      log.ok(`polling: ${z.req} req, ${kb(z.bytes)} KB, trễ TB ${lat2(z.lat)}`),
    );
  }

  /* ---------- Long polling ---------- */
  if (tech === 'long') {
    const q = (n: number) => (cursor ? `/orders/1042/events?since=${n}&wait=30` : '/orders/1042/wait');
    step(
      OW,
      't = 0: gửi request, server GIỮ nó lại',
      <>
        <p>
          Request trông như polling, nhưng server <b>không trả lời ngay</b>. Chưa có sự kiện mới thì nó cất request vào danh sách "đang
          chờ" và để kết nối treo đó, tối đa 30 s. Thanh tím trên làn long polling là request đang treo.
        </p>
        <p className="muted">
          {cursor
            ? 'Request mang con trỏ since: server kiểm tra buffer sự kiện trước, có cái nào mới hơn since thì trả ngay, không cần chờ.'
            : 'Không có con trỏ: server chỉ biết "đợi sự kiện tiếp theo rồi trả". Hãy nhớ điều này, nó sẽ gây chuyện ở 241 s.'}
        </p>
      </>,
      `client:${C.longFetch}`,
      log.net(`GET ${q(0)} … (server giữ)`),
      {
        raw: { title: 'Request #1: chưa có response', tone: 'dns', lines: [...REQ_LINES(q(0)), '', '(server chưa trả lời: request đang treo…)'] },
        pill: { text: '1 request đang treo ở server', tone: 'dns' },
      },
    );
    step(
      30.1,
      't = 30 s: hết 30 s không có tin, trả rỗng, hỏi lại ngay',
      <>
        <p>
          Hết hạn 30 s, server trả <code>200 []</code> (hoặc <code>204</code>). Trình duyệt gửi request mới gần như ngay lập tức.
        </p>
        <p>
          Vì sao 30 s mà không giữ cả tiếng? Vì giữa trình duyệt và app có Nginx, load balancer, proxy công ty… và mỗi chặng có{' '}
          <b>idle timeout</b> riêng (Nginx <code>proxy_read_timeout</code> và AWS ALB đều mặc định 60 s). Giữ lâu hơn mức đó thì
          request bị cắt giữa chừng với lỗi 504.
        </p>
      </>,
      `client:${C.longFetch}-${longFor}`,
      log.net('← 200 [] sau 30 s (timeout), gửi lại'),
      { raw: { title: 'Response sau 30 s', tone: 'muted', lines: ['HTTP/1.1 200 OK', 'Content-Type: application/json', '', '[]', '', `→ ngay sau đó: GET ${q(0)}`] } },
    );
    const a = m(94);
    step(
      94,
      `0 → 94 s: ${a.req} request (polling: ${metricsAt(all.short, 94).req})`,
      <p>
        Trong 94 s đầu long polling gửi <b>{a.req}</b> request ({a.empty} lần hết hạn rỗng), so với{' '}
        <b>{metricsAt(all.short, 94).req}</b> của short polling. Số request giờ tỉ lệ với <b>số sự kiện + thời gian / 30 s</b>, không còn
        tỉ lệ với thời gian / 2 s.
      </p>,
      `client:${C.long0}-${C.longCatch + 2}`,
      log.app(`${a.req} request, ${kb(a.bytes)} KB`),
      { raw: null },
    );
    step(
      sim.got[0]!,
      `t = 95 s: E1 tới, server trả ngay request đang treo (trễ ${lat2(lat(0))})`,
      <>
        <p>
          Sự kiện E1 xảy ra. Server lấy request đang chờ của đơn 1042 ra và trả response ngay. Trình duyệt nhận sau đúng một chiều mạng:
          trễ <b>{lat2(lat(0))}</b>, gần như tức thì.
        </p>
      </>,
      `client:${longFor}`,
      log.ok(`← 200 [E1] (trễ ${lat2(lat(0))})`),
      {
        raw: {
          title: 'Request đang treo được trả lời',
          tone: 'ok',
          lines: ['HTTP/1.1 200 OK', 'Content-Type: application/json', '', '[{"id":1,"status":"PACKED"}]'],
        },
        pill: { text: 'trả lời xong, client sắp hỏi lại', tone: 'ok' },
      },
    );
    step(
      95 + OW + THINK + OW,
      'Nhận xong, hỏi lại: có một khe hở nhỏ',
      <>
        <p>
          Trình duyệt parse JSON, vẽ lại màn hình, rồi mới gửi request tiếp theo{cursor ? <> với <code>since=1</code></> : ''}. Từ lúc
          server trả lời tới lúc request mới tới server mất khoảng <b>{n2(OW + THINK + OW)} s</b> ở đây; trên 3G hoặc máy yếu có thể
          là 1–2 s.
        </p>
        <p>
          Trong khe hở đó, server <b>không có request nào của đơn 1042</b> để trả lời. Sự kiện nào rơi vào khe này sẽ ra sao? Câu trả lời
          phụ thuộc hoàn toàn vào con trỏ.
        </p>
      </>,
      `client:${C.longFetch}`,
      log.net(`GET ${q(1)} … (server giữ)`),
      { raw: null, pill: { text: '1 request đang treo ở server', tone: 'dns' } },
    );
    step(
      sim.got[1]!,
      `t = 241 s: E2 tới, trả lời request đang treo`,
      <p>
        Shipper quét mã lấy hàng (E2). Như E1: server trả ngay request đang chờ, trễ <b>{lat2(lat(1))}</b>. Trình duyệt bắt đầu xử lý
        và sẽ hỏi lại sau ~{n2(OW + THINK + OW)} s. Nhưng E3 sẽ tới chỉ 0.2 s sau E2.
      </p>,
      `client:${longFor}`,
      log.ok(`← 200 [E2] (trễ ${lat2(lat(1))})`),
      { pill: { text: 'khe hở: không request nào treo', tone: 'danger' } },
    );
    step(
      cursor ? sim.got[2]! : 241.3,
      cursor ? `t = 241.2 s: E3 rơi vào khe hở, con trỏ cứu (trễ ${lat2(lat(2))})` : 't = 241.2 s: E3 rơi vào khe hở và biến mất',
      cursor ? (
        <>
          <p>
            E3 xảy ra lúc 241.2 s, đúng lúc không có request nào đang treo. Server <b>ghi nó vào buffer</b> (bảng events hoặc Redis
            stream). 0.1 s sau, request mới tới với <code>since=2</code>: server thấy có sự kiện id 3 &gt; 2 nên trả <b>ngay</b>, không
            chờ. Trễ chỉ <b>{lat2(lat(2))}</b>.
          </p>
          <p className="muted">Con trỏ biến "nhận đúng một lần" thành việc của client: nó luôn nói "tôi đã có tới id N".</p>
        </>
      ) : (
        <>
          <p>
            E3 xảy ra lúc 241.2 s, khi không có request nào treo. Server không có ai để trả, và request mới tới lúc 241.3 s chỉ nói "đợi
            sự kiện tiếp theo". Thế là E3 <b>mất hẳn</b>: màn hình khách không bao giờ hiện ETA 15:40.
          </p>
          <p>
            Đây là lỗi kinh điển của long polling tự viết. Nó gần như không tái hiện được khi test trên máy dev (mạng nhanh, khe hở vài
            ms) nhưng xảy ra đều đặn ở production. Cách sửa: client gửi <code>since=&lt;id cuối&gt;</code>, server lưu sự kiện có id tăng
            dần và trả mọi cái mới hơn.
          </p>
        </>
      ),
      `client:${C.longFetch}`,
      cursor ? log.ok(`GET ${q(2)} → [E3] ngay`) : log.warn('E3 @241.2s: không có request chờ → mất'),
      {
        raw: {
          title: 'Phóng to 241.0 → 241.4 s',
          tone: cursor ? 'ok' : 'danger',
          lines: [
            '241.00  server: E2 → trả request đang treo',
            '241.05  client: nhận E2, parse, vẽ lại',
            '241.20  server: E3 tới, KHÔNG có request nào treo',
            ...(cursor
              ? ['        → lưu vào buffer (id 3)', '241.30  server: nhận GET …since=2', '241.30  server: có id 3 > 2 → trả ngay [E3]', '241.35  client: nhận E3 ✓']
              : ['        → không ai để trả, bỏ qua', '241.30  server: nhận GET /wait → đợi tin kế tiếp', '        E3 không bao giờ tới client ✗']),
          ],
        },
        pill: { text: '1 request đang treo ở server', tone: 'dns' },
      },
    );
    if (drop) {
      step(
        D0,
        't = 300 s: mất mạng, request đang treo bị đứt',
        <>
          <p>
            Điện thoại mất sóng. Phía trình duyệt, <code>fetch()</code> ném lỗi, code vào nhánh <code>catch</code> và chờ 5 s mới thử
            lại. Phía server thì <b>không biết gì</b>: TCP không gửi thông báo nào khi sóng mất, nên server vẫn giữ một request "ma" và
            sẽ trả lời nó vào một kết nối đã chết.
          </p>
          <p className="muted">
            Server chỉ phát hiện kết nối chết khi ghi dữ liệu xuống và TCP retransmit thất bại (có thể mất hàng phút), hoặc khi hết 30 s.
          </p>
        </>,
        `client:${C.longCatch}`,
        log.warn('fetch: network error → sleep 5s'),
        { raw: null, pill: { text: 'offline: thử lại mỗi 5 s', tone: 'danger' } },
      );
      step(
        sim.got[3] ?? 330.1,
        cursor ? `t = 330 s: có mạng lại, since=3 lấy bù E4 (trễ ${lat2(lat(3))})` : 't = 330 s: có mạng lại, nhưng E4 đã mất',
        cursor ? (
          <p>
            E4 xảy ra lúc 317 s, khi khách mất sóng. Server cất E4 vào buffer. Lần thử lại lúc 330 s mang <code>since=3</code> nên nhận E4
            ngay. Trễ <b>{lat2(lat(3))}</b>, nhưng không mất gì.
          </p>
        ) : (
          <p>
            E4 xảy ra lúc 317 s, khi không có request sống nào. Request mới lúc 330 s chỉ "đợi tin tiếp theo", nên E4 <b>mất hẳn</b>.
            Lỗi này xảy ra với mọi khách đi qua vùng sóng yếu, và chẳng log nào ghi lại.
          </p>
        ),
        `client:${C.longFetch}`,
        cursor ? log.ok(`GET ${q(3)} → [E4]`) : log.warn('E4 mất (không có con trỏ)'),
        { pill: { text: '1 request đang treo ở server', tone: 'dns' } },
      );
    } else {
      const b = m(300);
      step(
        300,
        `5 phút: ${b.req} request, ${b.empty} lần hết hạn`,
        <p>
          Sau 5 phút: <b>{b.req}</b> request (short polling: {metricsAt(all.short, 300).req}), ~<b>{kb(b.bytes)} KB</b>. Phần lớn
          request là các vòng 30 s hết hạn rỗng; thời gian còn lại, luôn có đúng một request đang treo ở server cho mỗi khách.
        </p>,
        `client:${C.long0}-${C.longCatch + 2}`,
        log.app(`${b.req} request, ${b.empty} timeout`),
      );
      step(
        sim.got[3]!,
        `t = 317 s: E4 tới (trễ ${lat2(lat(3))})`,
        <p>
          Shipper cách 1 km. Có request đang treo nên E4 tới tay khách sau <b>{lat2(lat(3))}</b>. Thử bật "mất mạng giữa chừng" để xem
          điều gì xảy ra khi E4 tới lúc khách đang mất sóng.
        </p>,
        `client:${longFor}`,
        log.ok(`← 200 [E4] (trễ ${lat2(lat(3))})`),
      );
    }
    step(
      400,
      'Giữ request rất rẻ… nếu server không chặn thread',
      <>
        <p>
          20.000 khách mở trang = <b>20.000 request treo cùng lúc</b>. Nếu server xử lý mỗi request bằng một thread chặn (Tomcat mặc
          định 200 thread), 200 khách đầu đã chiếm hết thread, mọi API khác đứng hình.
        </p>
        <p>
          Long polling (và SSE) cần server bất đồng bộ: Node.js/Go/Rust tokio/ASP.NET <code>async</code>, Spring{' '}
          <code>DeferredResult</code>/WebFlux hoặc virtual thread. Khi đó một request treo chỉ tốn một socket và vài KB bộ nhớ. Xem{' '}
          <a href="#/lesson/event-loop">Event loop</a>.
        </p>
      </>,
      `client:${C.longFetch}`,
      log.warn('Tomcat: maxThreads=200 → 200 request treo là hết thread'),
      { raw: null },
    );
    step(
      400,
      'Sự kiện dày đặc thì long polling thành polling',
      <>
        <p>
          Nếu shipper gửi vị trí GPS mỗi 1 s, long polling phải trả lời và nhận request mới <b>mỗi giây</b>: mỗi sự kiện 110 byte kèm
          ~650 byte header đi lại. Lúc đó nó tốn gần như short polling 1 s, cộng thêm khe hở giữa hai request.
        </p>
        <p className="muted">Gom nhiều sự kiện vào một response (trả hết những gì có trong buffer) giảm bớt, nhưng không bỏ được header.</p>
      </>,
      `client:${C.long0}-${C.longCatch + 2}`,
      log.app('1 sự kiện/s → 1 request/s, ~650 B header mỗi lần'),
    );
    step(
      sim.got[4] ?? EV[4].t,
      sim.got[4] === null ? 't = 451 s: E5 "Đã giao" cũng rơi vào khe hở' : `t = 451 s: E5 "Đã giao" (trễ ${lat2(lat(4))})`,
      sim.got[4] === null ? (
        <p>Request cũ vừa hết hạn; request kế tiếp chưa tới server. E5 xảy ra đúng khe hở này và không có con trỏ để phát bù, nên khách
          không thấy trạng thái đã giao. Mất sự kiện có thể xảy ra cả khi mạng đã phục hồi.</p>
      ) : (
        <p>Sự kiện cuối tới ngay qua request đang treo. Sau đó client vẫn giữ một request treo mỗi 30 s cho tới khi đóng tab.</p>
      ),
      `client:${longFor}`,
      sim.got[4] === null ? log.warn('E5 mất trong khe hở giữa hai request (không có con trỏ)') : log.ok(`← 200 [E5] (trễ ${lat2(lat(4))})`),
      { pill: { text: sim.got[4] === null ? 'khe hở: chưa có request ở server' : '1 request đang treo ở server', tone: sim.got[4] === null ? 'danger' : 'dns' } },
    );
    const z = m(H);
    step(
      H,
      `10 phút: ${z.req} request, ${z.lost ? `lỡ ${z.lost} sự kiện` : 'không lỡ sự kiện nào'}`,
      <p>
        Tổng kết làn long polling: <b>{z.req}</b> request ({z.empty} lần hết hạn rỗng{z.fail ? `, ${z.fail} lần lỗi khi mất mạng` : ''}),
        ~<b>{kb(z.bytes)} KB</b>, trễ trung bình <b>{lat2(z.lat)}</b>
        {z.lost ? (
          <>
            , <b style={{ color: 'var(--c-danger)' }}>lỡ {z.lost} sự kiện</b> vì không có con trỏ
          </>
        ) : null}
        .
      </p>,
      `client:${C.long0}-${C.longCatch + 2}`,
      z.lost ? log.warn(`long polling: lỡ ${z.lost} sự kiện`) : log.ok(`long polling: ${z.req} req, trễ TB ${lat2(z.lat)}`),
      { pill: null },
    );
  }

  /* ---------- SSE ---------- */
  if (tech === 'sse') {
    step(
      OW,
      't = 0: EventSource mở MỘT request',
      <>
        <p>
          <code>new EventSource(url)</code> gửi một GET bình thường với <code>Accept: text/event-stream</code>, kèm cookie như mọi
          request khác. Không cần thư viện, không cần nâng cấp giao thức như WebSocket: đây vẫn là HTTP thuần.
        </p>
        <p className="muted">
          Hạn chế đầu tiên: EventSource <b>không cho đặt header tuỳ ý</b> (không có <code>Authorization: Bearer</code>). Xác thực bằng
          cookie, hoặc dùng thư viện đọc stream qua <code>fetch()</code>.
        </p>
      </>,
      'server:@route',
      log.net('GET /orders/1042/stream (Accept: text/event-stream)'),
      {
        raw: {
          title: 'Request của EventSource',
          tone: 'app',
          lines: [...REQ_LINES('/orders/1042/stream'), 'Accept: text/event-stream', 'Cache-Control: no-cache'],
        },
        pill: { text: 'kết nối SSE đang mở', tone: 'ok' },
      },
    );
    step(
      OW * 2,
      'Server trả header… rồi KHÔNG kết thúc response',
      <>
        <p>
          Server trả <code>200</code> với <code>Content-Type: text/event-stream</code> và giữ response mở vô thời hạn. Mỗi sự kiện sau
          này chỉ là vài dòng chữ ghi thêm vào response đó. Trình duyệt chuyển EventSource sang trạng thái <code>OPEN</code> ngay khi nhận
          header, nên server phải <b>flush</b> header đi ngay chứ không đợi sự kiện đầu.
        </p>
        <p>
          Dòng <code>retry: 5000</code> dặn trình duyệt: nếu mất kết nối thì chờ 5 s rồi tự nối lại. <code>X-Accel-Buffering: no</code>{' '}
          bảo Nginx đừng gom response vào buffer (sẽ nói ở cuối bài).
        </p>
      </>,
      'server:@headers,@retry',
      log.net('← 200 text/event-stream (response để mở)'),
      {
        raw: {
          title: 'Response: header rồi luồng sự kiện',
          tone: 'ok',
          lines: ['HTTP/1.1 200 OK', 'Content-Type: text/event-stream', 'Cache-Control: no-cache', 'X-Accel-Buffering: no', 'Transfer-Encoding: chunked', '', 'retry: 5000', '', '(response chưa kết thúc: chờ sự kiện…)'],
        },
      },
    );
    step(
      45,
      '15, 30, 45 s: server gửi ": ping" để giữ kết nối',
      <>
        <p>
          Dòng bắt đầu bằng dấu hai chấm là <b>comment</b>: EventSource bỏ qua, không gọi handler nào. Server gửi <code>: ping</code>{' '}
          mỗi 15 s vì hai lý do:
        </p>
        <p>
          (1) Load balancer và Nginx cắt kết nối <b>im lặng</b> quá 60 s (mặc định). (2) Ghi xuống socket là cách duy nhất để server phát
          hiện client đã biến mất: lần ghi vào kết nối chết sẽ lỗi, server dọn dẹp subscription. 8 byte mỗi 15 s là rất rẻ.
        </p>
      </>,
      'server:@ping',
      log.os(': ping (8 byte)'),
      { raw: { title: 'Luồng tới giờ', tone: 'muted', lines: ['retry: 5000', '', ': ping', '', ': ping', '', ': ping', ''] } },
    );
    step(
      sim.got[0]!,
      `t = 95 s: E1 được ghi xuống luồng (trễ ${lat2(lat(0))})`,
      <>
        <p>
          Sự kiện E1 tới server qua Redis pub/sub. Handler ghi 3 dòng và một <b>dòng trống</b>, rồi <b>flush</b>: dữ liệu đi ngay xuống
          socket. Trình duyệt nhận sau một chiều mạng: trễ <b>{lat2(lat(0))}</b>.
        </p>
        <p className="muted">
          Quên flush là lỗi số một khi tự viết SSE: dữ liệu nằm trong buffer của framework (thường 4–8 KB) và chỉ ra khi buffer đầy hoặc
          response kết thúc, tức là không bao giờ.
        </p>
      </>,
      'server:@write,@flush',
      log.ok(`id: 1 event: status → client (trễ ${lat2(lat(0))})`),
      { raw: { title: 'Sự kiện E1 trên dây (110 byte)', tone: 'ok', lines: [': ping', '', ...sseFrame(0)] } },
    );
    step(
      sim.got[0]!,
      'Đọc một khung sự kiện',
      <>
        <p>
          <code>id:</code> là mã sự kiện, trình duyệt nhớ nó làm <code>lastEventId</code>. <code>event:</code> là tên, khớp với{' '}
          <code>addEventListener("status", …)</code> (không có <code>event:</code> thì đi vào <code>onmessage</code>).{' '}
          <code>data:</code> là nội dung; nhiều dòng <code>data:</code> liên tiếp được nối bằng xuống dòng. <b>Dòng trống</b> báo hết
          một sự kiện, thiếu nó thì trình duyệt cứ chờ mãi.
        </p>
        <p className="muted">
          SSE chỉ chở <b>văn bản UTF-8</b> và chỉ đi một chiều server → client. Client muốn gửi gì lên thì dùng request HTTP bình thường.
        </p>
      </>,
      `client:${C.esListen}`,
      log.app('EventSource: dispatch "status", lastEventId=1'),
    );
    step(
      sim.got[2]!,
      `t = 241 s: E2 rồi E3 nối đuôi trên cùng kết nối`,
      <p>
        E2 và E3 cách nhau 0.2 s. Với SSE không có "khe hở giữa hai request": kết nối vẫn mở, server cứ ghi tiếp. Trễ lần lượt{' '}
        <b>{lat2(lat(1))}</b> và <b>{lat2(lat(2))}</b>. Đây là lợi thế lớn so với long polling, vốn cần con trỏ mới không lỡ E3.
      </p>,
      'server:@write,@flush',
      log.ok('id: 2, id: 3 → client'),
      { raw: { title: 'E2 và E3 trên dây', tone: 'ok', lines: [...sseFrame(1), ...sseFrame(2)] } },
    );
    if (drop) {
      step(
        D0,
        't = 300 s: mất mạng, EventSource chuyển sang CONNECTING',
        <>
          <p>
            Kết nối đứt. Trình duyệt gọi <code>onerror</code>, đặt <code>readyState = CONNECTING</code> và tự hẹn nối lại sau{' '}
            <b>5 s</b> (giá trị <code>retry</code> server gửi). Bạn không phải viết vòng lặp thử lại như long polling.
          </p>
          <p className="muted">
            Phía server, kết nối vẫn "sống" cho tới khi lần ghi kế tiếp (ping hoặc sự kiện) thất bại. Ping 15 s giúp phát hiện sớm.
          </p>
        </>,
        `client:${C.esErr}`,
        log.warn('EventSource: error → CONNECTING, retry 5000 ms'),
        { raw: null, pill: { text: 'CONNECTING: thử lại mỗi 5 s', tone: 'danger' } },
      );
      step(
        317,
        't = 317 s: E4 xảy ra khi khách đang mất sóng',
        <>
          <p>
            Server ghi E4 vào kết nối cũ (đã chết) hoặc thấy lỗi ghi và dọn kết nối. Dù thế nào, E4 cũng không tới được trình duyệt lúc
            này. Câu hỏi là khi nối lại, trình duyệt có lấy bù được không.
          </p>
          <p className="muted">
            Các lần nối lại ở 305, 310, 315 s đều lỗi vì chưa có mạng. Mỗi lần là một request thất bại (đếm ở cột phải).
          </p>
        </>,
        'server:@write',
        log.warn('write E4 → kết nối đã chết'),
      );
      step(
        sim.got[3] ?? 330.1,
        cursor ? `t = 330 s: nối lại với Last-Event-ID: 3, nhận bù E4` : 't = 330 s: nối lại, nhưng E4 mất',
        cursor ? (
          <>
            <p>
              Lần nối lại 330 s thành công. Trình duyệt <b>tự gửi header</b> <code>Last-Event-ID: 3</code> (id cuối nó nhận được).
              Server đọc header, lấy từ lịch sử mọi sự kiện có id &gt; 3 và ghi xuống trước, rồi mới chuyển sang phát trực tiếp. E4 tới
              tay khách, trễ <b>{lat2(lat(3))}</b>.
            </p>
            <p className="muted">
              Thứ tự quan trọng: <b>đăng ký pub/sub trước</b>, rồi mới đọc lịch sử, và bỏ bản trùng theo id. Làm ngược lại thì sự kiện xảy
              ra giữa lúc đọc lịch sử và lúc đăng ký sẽ lọt mất.
            </p>
          </>
        ) : (
          <>
            <p>
              Nối lại thành công, nhưng các sự kiện server gửi <b>không có dòng <code>id:</code></b> nên trình duyệt chẳng có gì để gửi
              trong <code>Last-Event-ID</code>. Server không biết khách đã lỡ gì, chỉ phát tiếp từ bây giờ. E4 <b>mất hẳn</b>.
            </p>
            <p className="muted">
              Tính năng nối lại tự động của SSE chỉ đáng tiền khi server gửi <code>id:</code> và lưu lại vài phút lịch sử để phát bù.
            </p>
          </>
        ),
        'server:@resume,@sub',
        cursor ? log.ok('GET /stream, Last-Event-ID: 3 → phát bù id 4') : log.warn('GET /stream (không Last-Event-ID) → E4 mất'),
        {
          raw: {
            title: 'Nối lại',
            tone: cursor ? 'ok' : 'danger',
            lines: cursor
              ? ['GET /orders/1042/stream HTTP/1.1', 'Accept: text/event-stream', 'Last-Event-ID: 3', '', 'HTTP/1.1 200 OK', 'Content-Type: text/event-stream', '', 'retry: 5000', '', ...sseFrame(3)]
              : ['GET /orders/1042/stream HTTP/1.1', 'Accept: text/event-stream', '(không có Last-Event-ID)', '', 'HTTP/1.1 200 OK', 'Content-Type: text/event-stream', '', 'retry: 5000', '', '(E4 không được gửi lại)'],
          },
          pill: { text: 'kết nối SSE đang mở', tone: 'ok' },
        },
      );
    } else {
      const b = m(300);
      step(
        300,
        `5 phút: vẫn 1 request, ${kb(b.bytes)} KB`,
        <p>
          Sau 5 phút làn SSE vẫn chỉ có <b>1 request</b>, {b.pings} ping, tổng ~<b>{kb(b.bytes)} KB</b> (short polling:{' '}
          {kb(metricsAt(all.short, 300).bytes)} KB). Chi phí giờ tỉ lệ với <b>số sự kiện</b> chứ không với thời gian chờ.
        </p>,
        'server:@ping',
        log.app(`1 kết nối, ${b.pings} ping`),
      );
      step(
        sim.got[3]!,
        `t = 317 s: E4 tới (trễ ${lat2(lat(3))})`,
        <p>
          Shipper cách 1 km, khách thấy sau <b>{lat2(lat(3))}</b>. Thử bật "mất mạng giữa chừng" để xem EventSource tự nối lại và lấy bù
          sự kiện bằng <code>Last-Event-ID</code>.
        </p>,
        'server:@write,@flush',
        log.ok(`id: 4 → client (trễ ${lat2(lat(3))})`),
        { raw: { title: 'Sự kiện E4 trên dây', tone: 'ok', lines: sseFrame(3) } },
      );
    }
    step(
      400,
      'Deploy lại server: mọi kết nối cùng nối lại',
      <>
        <p>
          Kết nối SSE sống hàng giờ, nên mỗi lần deploy (hay một instance chết) là toàn bộ khách trên instance đó mất kết nối{' '}
          <b>cùng lúc</b> và nối lại <b>cùng lúc</b> sau đúng <code>retry</code> ms: một cơn bão request kèm truy vấn lịch sử.
        </p>
        <p>
          Cách giảm: server gửi <code>retry</code> có jitter (vd. ngẫu nhiên 3–8 s), tắt instance từ từ (graceful shutdown: đóng kết nối
          theo đợt), và giữ lịch sử sự kiện ở Redis thay vì query DB nặng. Lưu ý: nếu server trả <b>5xx</b> hoặc sai Content-Type,
          EventSource chuyển sang <code>CLOSED</code> và <b>không tự thử lại</b>; client phải tự tạo kết nối mới.
        </p>
      </>,
      `client:${C.esErr}-${C.esClosed + 1}`,
      log.warn('502 từ LB khi deploy → EventSource CLOSED'),
      { raw: null },
    );
    step(
      sim.got[4]!,
      `t = 451 s: E5 "Đã giao" (trễ ${lat2(lat(4))})`,
      <p>
        Sự kiện cuối. Server có thể gửi thêm một sự kiện "kết thúc" để client tự <code>es.close()</code>; nếu không, kết nối tiếp tục mở
        và ping cho tới khi khách đóng tab.
      </p>,
      'server:@write,@flush',
      log.ok(`id: 5 → client (trễ ${lat2(lat(4))})`),
      { raw: { title: 'Sự kiện E5 trên dây', tone: 'ok', lines: sseFrame(4) } },
    );
    const z = m(H);
    step(
      H,
      `10 phút: ${z.req} request, ${kb(z.bytes)} KB`,
      <p>
        Tổng kết làn SSE: <b>{z.req}</b> request{z.fail ? ` (gồm ${z.fail} lần nối lại thất bại khi mất sóng)` : ''}, {z.pings} ping, ~
        <b>{kb(z.bytes)} KB</b>, trễ trung bình <b>{lat2(z.lat)}</b>
        {z.lost ? (
          <>
            , <b style={{ color: 'var(--c-danger)' }}>lỡ {z.lost} sự kiện</b> vì không gửi <code>id:</code>
          </>
        ) : null}
        .
      </p>,
      'server:@route',
      z.lost ? log.warn(`SSE: lỡ ${z.lost} sự kiện`) : log.ok(`SSE: ${z.req} req, trễ TB ${lat2(z.lat)}`),
      { pill: null },
    );
  }

  /* ---------- Production: chung cho cả ba ---------- */
  step(
    H,
    'Qua Nginx: buffering và read timeout',
    tech === 'sse' ? (
      <>
        <p>
          Mặc định Nginx bật <code>proxy_buffering</code>: nó đọc response từ app vào buffer rồi mới gửi cho client. Với SSE nghĩa là
          sự kiện nằm kẹt ở Nginx, khách chẳng thấy gì dù app đã flush. Sửa: app gửi <code>X-Accel-Buffering: no</code>, hoặc{' '}
          <code>proxy_buffering off</code> cho location này. Nén (gzip) cũng gom dữ liệu theo khối, đừng nén <code>text/event-stream</code>.
        </p>
        <p className="muted">
          <code>proxy_read_timeout</code> (mặc định 60 s) đếm thời gian giữa hai lần đọc từ app: ping 15 s giữ nó không bao giờ chạm mốc.
        </p>
      </>
    ) : tech === 'long' ? (
      <p>
        Long polling trả một response trọn vẹn nên buffering không gây hại. Thứ cần chú ý là <code>proxy_read_timeout</code> mặc định
        60 s: thời gian giữ request (30 s) phải nhỏ hơn mọi timeout trên đường đi, nếu không khách nhận <b>504 Gateway Timeout</b> thay vì
        <code>[]</code>.
      </p>
    ) : (
      <p>
        Short polling là request ngắn bình thường: Nginx không cần cấu hình gì đặc biệt. Cái giá nằm ở <b>khối lượng</b>: 10.000
        request/giây nghĩa là 10.000 dòng access log mỗi giây, 10.000 lần kiểm tra session, và hoá đơn băng thông của load balancer.
      </p>
    ),
    tech === 'sse' ? `nginx:${NG.buf},${NG.gzip},${NG.hdr}` : tech === 'long' ? `nginx:${NG.read}` : `nginx:${NG.ver}`,
    tech === 'sse' ? log.warn('nginx: proxy_buffering on → sự kiện kẹt trong buffer') : log.app('nginx: proxy_read_timeout 60s'),
    { right: 'path', raw: RAW_NGINX[tech], pill: null, path: { hl: ['nginx'], note: tech === 'sse' ? 'Nginx gom response vào buffer → sự kiện bị giữ lại' : tech === 'long' ? 'Giữ request 30 s < proxy_read_timeout 60 s' : '10.000 request/s đi qua Nginx', tone: tech === 'sse' ? 'danger' : 'dns' } },
  );
  step(
    H,
    'Load balancer cắt kết nối im lặng',
    <>
      <p>
        AWS ALB có <b>idle timeout mặc định 60 s</b>; GCP, Azure, Cloudflare đều có mức tương tự. Kết nối không có byte nào đi qua quá
        thời gian đó sẽ bị cắt.{' '}
        {tech === 'sse'
          ? 'Với SSE, kết nối im lặng giữa hai sự kiện cách nhau 2 phút sẽ chết nếu không có ping. Ping 15 s là đủ an toàn.'
          : tech === 'long'
            ? 'Long polling an toàn vì mỗi request chỉ treo tối đa 30 s.'
            : 'Short polling không giữ kết nối lâu nên không bị ảnh hưởng.'}
      </p>
      <p className="muted">
        Đừng nhầm hai thứ: ping của SSE giữ kết nối sống <i>qua các thiết bị trung gian</i>; nó không phải heartbeat để client phát hiện
        server chết. Xem <a href="#/lesson/heartbeat">Heartbeat</a>.
      </p>
    </>,
    `nginx:${NG.alb}`,
    log.app('ALB idle_timeout=60s'),
    { raw: RAW_LB, path: { hl: ['nginx'], note: tech === 'sse' ? 'Im lặng > 60 s → LB cắt; ": ping" mỗi 15 s giữ sống' : 'Idle timeout 60 s của load balancer', tone: 'kernel' } },
  );
  step(
    H,
    'Trình duyệt: 6 kết nối mỗi domain với HTTP/1.1',
    <>
      <p>
        Với HTTP/1.1, trình duyệt mở tối đa <b>6 kết nối</b> tới một domain. Mỗi tab có SSE hoặc long polling giữ chặt một kết nối. Khách
        mở 6 tab theo dõi đơn thì tab thứ 7 treo: mọi request, kể cả tải ảnh và gọi API, xếp hàng chờ.
        {tech === 'short' ? ' Short polling không bị vì request kết thúc ngay.' : ''}
      </p>
      <p>
        HTTP/2 ghép nhiều stream trên một kết nối TCP (thường cho phép 100 stream đồng thời), nên giới hạn này gần như biến mất. Phục vụ SSE
        qua HTTP/2 là cấu hình nên có. Xem <a href="#/lesson/http-basics">HTTP cơ bản</a>.
      </p>
    </>,
    tech === 'sse' ? `client:${C.esNew}` : tech === 'long' ? `client:${C.longFetch}` : `client:${C.pollFetch}`,
    log.warn('HTTP/1.1: 6/6 kết nối tới shop.vn đang bận'),
    { raw: RAW_TABS, path: { hl: ['browser'], note: 'HTTP/1.1: tối đa 6 kết nối/domain; HTTP/2: một kết nối, nhiều stream', tone: 'app' } },
  );
  step(
    H,
    'Nhiều instance: sự kiện phải tới đúng kết nối',
    tech === 'short' ? (
      <p>
        Short polling đọc từ DB nên request rơi vào instance nào cũng trả đúng. Đổi lại DB (hoặc cache) phải chịu toàn bộ 10.000
        lượt đọc mỗi giây. Thường người ta đặt Redis phía trước để hấp thụ.
      </p>
    ) : (
      <>
        <p>
          Có 2 instance sau load balancer. Kết nối của khách nằm ở <b>App B</b>, nhưng app của shipper gọi vào <b>App A</b> và sự kiện
          sinh ra ở đó. App A không thể ghi vào socket của App B. Cần một kênh phát tán: App A <code>PUBLISH order:1042</code> lên Redis,
          mọi instance đều <code>SUBSCRIBE</code> và instance nào đang giữ kết nối của đơn 1042 thì ghi xuống.
        </p>
        <p className="muted">
          Redis Pub/Sub không lưu tin: instance nào chưa kịp đăng ký thì lỡ. Vì vậy vẫn cần lịch sử sự kiện (Redis Stream hoặc bảng DB)
          để phát bù theo con trỏ.
        </p>
      </>
    ),
    tech === 'short' ? `client:${C.pollFetch}` : tech === 'long' ? `client:${C.longFetch}` : 'server:@sub,@resume',
    tech === 'short' ? log.app('mỗi poll = 1 lần đọc DB/cache') : log.app('PUBLISH order:1042 → App B → client'),
    {
      raw: tech === 'short' ? RAW_DB : RAW_REDIS,
      path: {
        hl: tech === 'short' ? ['redis'] : ['appA', 'redis', 'appB'],
        note: tech === 'short' ? 'Mỗi poll là một lần đọc DB/cache' : 'Sự kiện sinh ở App A, kết nối ở App B → qua Redis',
        tone: 'dns',
      },
    },
  );
  step(
    H,
    'Khi nào chọn WebSocket thay vì SSE?',
    <>
      <p>
        <b>SSE</b> hợp khi dữ liệu chỉ đi <b>một chiều server → client</b>: trạng thái đơn, thông báo, bảng giá, log build, token do
        LLM sinh ra (API của các nhà cung cấp LLM stream bằng chính <code>text/event-stream</code>). Ưu điểm: HTTP thuần, qua proxy dễ,
        tự nối lại, có <code>Last-Event-ID</code> sẵn.
      </p>
      <p>
        <b>WebSocket</b> hợp khi client cũng gửi lên liên tục với độ trễ thấp: chat, game, cùng sửa tài liệu; hoặc cần dữ liệu nhị phân.
        Cái giá: tự viết nối lại, tự viết phát bù, khó đi qua một số proxy. Xem <a href="#/lesson/websocket">WebSocket</a> và{' '}
        <a href="#/lesson/live-comments">Bình luận trực tiếp</a>.
      </p>
    </>,
    `client:${C.es0}-${C.esListen}`,
    log.app('một chiều → SSE · hai chiều → WebSocket'),
    { right: 'phone', raw: RAW_WS, path: { hl: [], note: '', tone: 'muted' } },
  );

  /* ---------- Tổng kết ---------- */
  const T = { short: metricsAt(all.short, H), long: metricsAt(all.long, H), sse: metricsAt(all.sse, H) };
  step(
    H,
    'Tổng kết: cùng 5 sự kiện, ba cái giá khác nhau',
    <>
      <p>
        Trong 10 phút: short polling <b>{T.short.req}</b> request, trễ TB {lat2(T.short.lat)}; long polling <b>{T.long.req}</b> request,
        trễ TB {lat2(T.long.lat)}
        {T.long.lost ? `, lỡ ${T.long.lost}` : ''}; SSE <b>{T.sse.req}</b> request, trễ TB {lat2(T.sse.lat)}
        {T.sse.lost ? `, lỡ ${T.sse.lost}` : ''}. Polling tốn theo thời gian chờ, long polling và SSE tốn theo số sự kiện.
      </p>
      <p>
        Bài học quan trọng nhất không phải kỹ thuật nào nhanh hơn, mà là: <b>mọi kênh đẩy đều có lúc đứt</b>, nên sự kiện cần id tăng
        dần và client cần một con trỏ (<code>since</code> hoặc <code>Last-Event-ID</code>) để lấy bù.
      </p>
      <p className="muted">
        Thử trong Inputs: tắt "con trỏ" với long polling để thấy E3 biến mất; bật "mất mạng" với SSE rồi tắt/bật con trỏ; đổi kỹ thuật
        để nghe phần bẫy production theo góc của từng cách.
      </p>
    </>,
    tech === 'sse' ? 'server:@resume' : `client:${C.since}`,
    log.ok(`short ${T.short.req} · long ${T.long.req} · sse ${T.sse.req} request`),
    { raw: null, pill: null },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const X0 = 120;
const X1 = 750;
const xt = (t: number) => X0 + (Math.min(Math.max(t, 0), H) / H) * (X1 - X0);
const LANES: { tech: Tech; y: number; label: string }[] = [
  { tech: 'short', y: 116, label: 'Polling 2s' },
  { tech: 'long', y: 170, label: 'Long poll' },
  { tech: 'sse', y: 224, label: 'SSE' },
];

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const tech = (['short', 'long', 'sse'].includes(String(inputs.technique)) ? String(inputs.technique) : 'sse') as Tech;
  const drop = inputs.drop === true || inputs.drop === 'true';
  const cursor = !(inputs.cursor === false || inputs.cursor === 'false');
  const sims = { short: simulate('short', drop, cursor), long: simulate('long', drop, cursor), sse: simulate('sse', drop, cursor) };
  const now = s.now;
  const sel = sims[tech];

  return (
    <Stage label="Short polling, long polling và Server-Sent Events">
      <Label x={20} y={28} size={17} weight={700}>
        Đơn #1042 · theo dõi trạng thái
      </Label>
      <Label x={750} y={28} size={15} weight={700} anchor="end" mono>
        t = {now.toFixed(now < 10 && now % 1 ? 2 : 1)} s
      </Label>

      {/* Hàng sự kiện ở server */}
      <Label x={20} y={73} size={14} tone="dns">
        Sự kiện
      </Label>
      <line x1={X0} x2={X1} y1={68} y2={68} style={{ stroke: 'var(--line-2)', strokeDasharray: '3 5' }} />
      {EV.map((e, i) => {
        const happened = e.t <= now;
        return (
          <g key={i} className="tone-dns">
            <circle cx={xt(e.t)} cy={68} r={happened ? 6 : 5} style={{ fill: happened ? 'var(--tone)' : 'var(--bg)', stroke: 'var(--tone)', strokeDasharray: happened ? undefined : '2 2', opacity: happened ? 1 : 0.6 }} />
            {i !== 2 && (
              <text x={xt(e.t)} y={53} textAnchor="middle" fontSize={12} className="mono" style={{ fill: happened ? 'var(--c-dns)' : 'var(--muted)' }}>
                {i === 1 ? 'E2·E3' : `E${i + 1}`}
              </text>
            )}
          </g>
        );
      })}

      {/* Vùng mất mạng */}
      {drop && now >= D0 && (
        <g className="tone-danger">
          <rect x={xt(D0)} y={82} width={Math.max(1, xt(Math.min(now, D1)) - xt(D0))} height={168} style={{ fill: 'var(--tone-bg)', stroke: 'none', opacity: 0.9 }} />
          <text x={xt(D0) - 4} y={93} textAnchor="end" fontSize={11} style={{ fill: 'var(--c-danger)' }}>
            mất mạng
          </text>
        </g>
      )}

      {/* Các làn */}
      {LANES.map((L) => {
        const sim = sims[L.tech];
        const on = L.tech === tech;
        const mm = metricsAt(sim, now);
        return (
          <g key={L.tech}>
            {on && <rect x={12} y={L.y - 25} width={936} height={50} rx={8} className="tone-app" style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeOpacity: 0.5, opacity: 0.55 }} />}
            <Label x={20} y={L.y + 5} size={14} weight={on ? 700 : 500} tone={on ? 'app' : undefined}>
              {L.label}
            </Label>
            <line x1={X0} x2={X1} y1={L.y} y2={L.y} style={{ stroke: 'var(--line-2)', strokeWidth: 0.8 }} />
            <LaneMarks tech={L.tech} sim={sim} y={L.y} now={now} />
            <text x={765} y={L.y - 3} fontSize={11} className="mono" style={{ fill: 'var(--text)' }}>
              {L.tech === 'sse' ? `${mm.req} req · ${mm.pings} ping` : `${mm.req} req · ${mm.empty} rỗng`}
            </text>
            <text x={765} y={L.y + 13} fontSize={11} className="mono" style={{ fill: mm.lost ? 'var(--c-danger)' : 'var(--muted)' }}>
              {kb(mm.bytes)} KB · trễ {mm.lat === null ? '-' : `${mm.lat.toFixed(2)}s`}
              {mm.lost ? ` · lỡ ${mm.lost}` : ''}
            </text>
          </g>
        );
      })}

      {/* Trục thời gian */}
      <line x1={X0} x2={X1} y1={252} y2={252} style={{ stroke: 'var(--line-2)' }} />
      {Array.from({ length: 11 }).map((_, i) => (
        <g key={i}>
          <line x1={xt(i * 60)} x2={xt(i * 60)} y1={249} y2={255} style={{ stroke: 'var(--line-2)' }} />
          <text x={xt(i * 60)} y={268} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
            {i === 0 ? '0' : `${i}p`}
          </text>
        </g>
      ))}
      <line
        x1={xt(now)}
        x2={xt(now)}
        y1={42}
        y2={256}
        style={{ stroke: 'var(--c-danger)', strokeWidth: 1.5, strokeDasharray: '6 4', transition: 'all var(--dur)' }}
      />
      {s.pill && <Pill x={X0} y={280} text={s.pill.text} tone={s.pill.tone} />}
      <text x={X1} y={294} textAnchor="end" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
        {drop ? 'mất mạng 300–328 s' : 'mạng ổn định'} · {cursor ? 'có con trỏ' : 'không con trỏ'}
      </text>

      {/* Bảng dưới trái: trên dây */}
      <Html x={20} y={312} w={450} h={218}>
        <div className={`minitable tone-${s.raw?.tone ?? 'muted'}`} style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">{s.raw ? s.raw.title : 'Trên dây (HTTP)'}</div>
          <div style={{ padding: '4px 8px', fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: '15.5px', whiteSpace: 'pre', overflow: 'hidden' }}>
            {s.raw ? s.raw.lines.join('\n') : <span style={{ color: 'var(--muted)' }}>(bước này không có gói tin mới)</span>}
          </div>
        </div>
      </Html>

      {/* Dưới phải: màn hình khách hoặc đường đi */}
      {s.right === 'phone' ? (
        <Html x={486} y={312} w={454} h={218}>
          <MiniTable
            title={`Màn hình khách (${TECH_NAME[tech]})`}
            tone="app"
            head={['Sự kiện', 'Ở server', 'Khách thấy']}
            rows={EV.map((e, i) => {
              const g = sel.got[i];
              const st =
                e.t > now ? (
                  <span style={{ color: 'var(--muted)' }}>·</span>
                ) : g === null ? (
                  <b style={{ color: 'var(--c-danger)' }}>✗ không bao giờ</b>
                ) : g > now + 1e-9 ? (
                  <span style={{ color: 'var(--c-dns)' }}>… đang chờ</span>
                ) : (
                  <span style={{ color: 'var(--c-ok)' }}>✓ +{(g - e.t).toFixed(2)} s</span>
                );
              return [`E${i + 1} ${e.name}`, `${e.t} s`, st];
            })}
            highlight={EV.map((e, i) => (e.t <= now && (sel.got[i] === null || sel.got[i]! > now) ? i : -1)).filter((i) => i >= 0)}
          />
        </Html>
      ) : (
        <PathView s={s} />
      )}
    </Stage>
  );
}

function LaneMarks({ tech, sim, y, now }: { tech: Tech; sim: Sim; y: number; now: number }) {
  const vis = sim.segs.filter((sg) => sg.t0 <= now);
  const lost = EV.map((e, i) => ({ e, i })).filter(({ e, i }) => sim.got[i] === null && e.t <= now);
  return (
    <g>
      {tech === 'short' &&
        vis.map((sg, i) => {
          const col = sg.kind === 'data' ? 'var(--c-ok)' : sg.kind === 'fail' ? 'var(--c-danger)' : 'var(--c-muted)';
          const big = sg.kind !== 'empty';
          return <line key={i} x1={xt(sg.t0)} x2={xt(sg.t0)} y1={y - (big ? 16 : 11)} y2={y + (big ? 16 : 11)} style={{ stroke: col, strokeWidth: big ? 2.4 : 1, opacity: big ? 1 : 0.7 }} />;
        })}
      {tech !== 'short' &&
        vis.map((sg, i) => {
          if (sg.kind === 'fail' && sg.t1 === sg.t0)
            return <line key={i} x1={xt(sg.t0)} x2={xt(sg.t0)} y1={y - 14} y2={y + 14} style={{ stroke: 'var(--c-danger)', strokeWidth: 2.4 }} />;
          const live = sg.t1 > now;
          const t1 = Math.min(sg.t1, now);
          const tone: Tone = live
            ? sg.kind === 'conn' || sg.kind === 'broken'
              ? 'ok'
              : 'dns'
            : sg.kind === 'data' || sg.kind === 'conn' || sg.kind === 'broken'
              ? 'ok'
              : sg.kind === 'fail'
                ? 'danger'
                : 'muted';
          return (
            <g key={i}>
              <rect
                x={xt(sg.t0)}
                y={y - 9}
                width={Math.max(2, xt(t1) - xt(sg.t0))}
                height={18}
                rx={4}
                className={`tone-${tone}`}
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.2 }}
              />
              {sg.kind === 'broken' && !live && <line x1={xt(t1)} x2={xt(t1)} y1={y - 14} y2={y + 14} style={{ stroke: 'var(--c-danger)', strokeWidth: 3 }} />}
            </g>
          );
        })}
      {tech === 'sse' &&
        sim.pings
          .filter((p) => p <= now)
          .map((p) => <line key={`p${p}`} x1={xt(p)} x2={xt(p)} y1={y - 15} y2={y - 9} style={{ stroke: 'var(--c-kernel)', strokeWidth: 1.2 }} />)}
      {tech !== 'short' &&
        EV.map((e, i) => {
          const g = sim.got[i];
          return g !== null && g <= now + 1e-9 ? <circle key={`g${i}`} cx={xt(g)} cy={y} r={3.5} style={{ fill: 'var(--c-ok)' }} /> : null;
        })}
      {lost.map(({ e, i }) => (
        <text key={`x${i}`} x={xt(e.t) + (i === 2 ? 6 : 0)} y={y + 24} textAnchor="middle" fontSize={12} fontWeight={700} style={{ fill: 'var(--c-danger)' }}>
          ✗E{i + 1}
        </text>
      ))}
    </g>
  );
}

function PathView({ s }: { s: S }) {
  const hl = (k: string) => s.path.hl.includes(k);
  const tone = (k: string, base: Tone): Tone => (hl(k) ? s.path.tone : base);
  return (
    <g>
      <Box x={490} y={372} w={104} h={56} title="Trình duyệt" tone={tone('browser', 'app')} active={hl('browser')} />
      <Box x={622} y={372} w={104} h={56} title="Nginx / LB" tone={tone('nginx', 'net')} active={hl('nginx')} />
      <Box x={754} y={322} w={80} h={50} title="App A" tone={tone('appA', 'kernel')} active={hl('appA')} />
      <Box x={754} y={428} w={80} h={50} title="App B" tone={tone('appB', 'kernel')} active={hl('appB')} />
      <Box x={856} y={372} w={78} h={56} title="Redis" tone={tone('redis', 'dns')} active={hl('redis')} />
      <Wire from={[596, 400]} to={[620, 400]} tone="app" arrow="both" />
      <Wire from={[728, 392]} to={[752, 352]} tone="muted" dashed />
      <Wire from={[728, 408]} to={[752, 450]} tone="ok" arrow="start" active={hl('appB')} />
      <Wire from={[836, 348]} to={[870, 370]} tone="dns" arrow="end" active={hl('appA')} />
      <Wire from={[870, 430]} to={[836, 452]} tone="dns" arrow="end" active={hl('appB')} />
      <Html x={490} y={486} w={450} h={44}>
        <div style={{ fontSize: 14, lineHeight: '19px', color: `var(--c-${s.path.tone})` }}>{s.path.note}</div>
      </Html>
    </g>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  const T = {
    short: metricsAt(simShort(false, true), H),
    long: metricsAt(simLong(false, true), H),
    sse: metricsAt(simSse(false, true), H),
  };
  return (
    <>
      <h2>Vì sao cần?</h2>
      <p>
        HTTP là <b>hỏi rồi đáp</b>: client gửi request, server trả response, hết. Nhưng rất nhiều tính năng cần server <b>báo trước</b>:
        trạng thái đơn hàng, thông báo, tiến độ xuất file, log build, câu trả lời của chatbot đang sinh ra từng chữ. Có ba cách làm trên
        nền HTTP thuần: short polling, long polling và Server-Sent Events (SSE). Bài <a href="#/lesson/websocket">WebSocket</a> so sánh
        cách thứ tư, kênh hai chiều.
      </p>

      <h2>Cách hoạt động</h2>
      <h3>Short polling</h3>
      <p>
        Client hỏi định kỳ (<code>setInterval</code> 2 s). Đơn giản, đi qua mọi proxy, server không giữ trạng thái. Độ trễ trung bình ≈ nửa
        chu kỳ; số request tỉ lệ với <b>thời gian</b>, không với số sự kiện.
      </p>
      <h3>Long polling</h3>
      <p>
        Client hỏi, server <b>giữ request</b> tới khi có sự kiện hoặc hết hạn (20–30 s, nhỏ hơn mọi idle timeout trên đường đi), rồi
        client hỏi lại ngay. Độ trễ gần bằng một chiều mạng. Giữa hai request có một <b>khe hở</b>: sự kiện rơi vào đó chỉ được giao nếu
        client gửi con trỏ <code>since=&lt;id cuối&gt;</code> và server lưu sự kiện theo id tăng dần.
      </p>
      <h3>Server-Sent Events</h3>
      <p>
        Một GET với <code>Accept: text/event-stream</code>; server trả <code>200</code>, <code>Content-Type: text/event-stream</code> và{' '}
        <b>không bao giờ kết thúc response</b>. Mỗi sự kiện là vài dòng văn bản, kết thúc bằng một dòng trống:
      </p>
      <pre>
        <code>{`retry: 5000                 ← mất kết nối thì chờ 5 s rồi nối lại
: ping                      ← comment, client bỏ qua (giữ kết nối sống)

id: 4                       ← trình duyệt nhớ làm lastEventId
event: status               ← addEventListener("status", …)
data: {"order":1042,"status":"NEAR"}
                            ← dòng trống: phát sự kiện`}</code>
      </pre>
      <p>
        <code>EventSource</code> có sẵn trong trình duyệt: tự nối lại khi mạng đứt, và khi nối lại tự gửi header{' '}
        <code>Last-Event-ID</code> để server phát bù. Chỉ một chiều server → client, chỉ văn bản UTF-8.
      </p>

      <h2>So sánh trên kịch bản của bài (10 phút, 5 sự kiện, mạng ổn định)</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Short polling 2 s</th>
            <th>Long polling 30 s</th>
            <th>SSE</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Số request</td>
            <td>{T.short.req}</td>
            <td>{T.long.req}</td>
            <td>{T.sse.req}</td>
          </tr>
          <tr>
            <td>Byte (ước lượng)</td>
            <td>{kb(T.short.bytes)} KB</td>
            <td>{kb(T.long.bytes)} KB</td>
            <td>{kb(T.sse.bytes)} KB</td>
          </tr>
          <tr>
            <td>Trễ trung bình</td>
            <td>{lat2(T.short.lat)}</td>
            <td>{lat2(T.long.lat)}</td>
            <td>{lat2(T.sse.lat)}</td>
          </tr>
          <tr>
            <td>Chi phí tỉ lệ với</td>
            <td>thời gian mở trang</td>
            <td>số sự kiện + thời gian/30 s</td>
            <td>số sự kiện</td>
          </tr>
          <tr>
            <td>Giữ kết nối ở server</td>
            <td>không</td>
            <td>có (1 request treo)</td>
            <td>có (1 response mở)</td>
          </tr>
          <tr>
            <td>Nối lại & phát bù</td>
            <td>tự nhiên (lần hỏi sau)</td>
            <td>tự viết, cần since</td>
            <td>có sẵn, cần gửi id:</td>
          </tr>
          <tr>
            <td>Hợp khi</td>
            <td>ít khách, sự kiện dày, hạ tầng hạn chế</td>
            <td>môi trường chặn streaming</td>
            <td>đẩy một chiều: thông báo, trạng thái, LLM stream</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>Quên flush</b> hoặc để <b>middleware nén</b> (compression của Express, gzip ở Nginx) gom dữ liệu: sự kiện "đi" ở server nhưng
          client không nhận được gì.
        </li>
        <li>
          <b>Nginx buffering</b>: phải có <code>X-Accel-Buffering: no</code> hoặc <code>proxy_buffering off</code>. Chạy trên máy dev
          (không có Nginx) thì ổn, lên staging thì im lặng.
        </li>
        <li>
          <b>Không gửi <code>id:</code></b>: tự nối lại vẫn chạy nhưng sự kiện trong lúc mất sóng mất hẳn. Có id mà không lưu lịch sử
          thì cũng vô ích.
        </li>
        <li>
          <b>Đọc lịch sử trước rồi mới đăng ký pub/sub</b>: sự kiện xảy ra giữa hai bước lọt mất. Đăng ký trước, phát bù sau, bỏ trùng
          theo id. Trong lúc đọc lịch sử phải đệm live, gửi lịch sử trước rồi xả live; gửi id mới trước có thể làm high-watermark
          bỏ nhầm các sự kiện cũ chưa giao. Ví dụ giả định id và luồng live theo cùng thứ tự commit cho từng đơn, lịch sử còn đủ
          và buffer có giới hạn; khi tràn, đóng kết nối để client phát bù từ id đã nhận cuối cùng.
        </li>
        <li>
          <b>Nghĩ EventSource luôn tự nối lại</b>: chỉ khi lỗi mạng. Server trả 5xx (502 lúc deploy) hoặc sai Content-Type thì
          EventSource chuyển <code>CLOSED</code> và dừng hẳn; trả <code>204</code> là cách server bảo client đừng nối lại.
        </li>
        <li>
          <b>Muốn gửi <code>Authorization</code> header</b>: EventSource không hỗ trợ. Dùng cookie (cùng domain, hoặc{' '}
          <code>withCredentials</code>), hoặc đọc stream bằng <code>fetch()</code>. Đặt token trên query string thì nó lọt vào access log.
        </li>
        <li>
          <b>Server chặn thread</b>: mỗi kết nối SSE/long polling chiếm một thread trong mô hình thread-per-request. Dùng server bất
          đồng bộ (xem <a href="#/lesson/event-loop">Event loop</a>).
        </li>
        <li>
          <b>HTTP/1.1 và nhiều tab</b>: 6 kết nối mỗi domain; tab thứ 7 treo. Bật HTTP/2.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`# xem luồng SSE thô (-N: tắt buffer của curl)
curl -N -H 'Accept: text/event-stream' https://shop.vn/orders/1042/stream

# nối lại như trình duyệt, xin phát bù từ sau id 3
curl -N -H 'Last-Event-ID: 3' https://shop.vn/orders/1042/stream

# đếm kết nối đang mở tới app (mỗi khách xem đơn = 1 kết nối)
ss -tn state established '( sport = :8080 )' | wc -l

# Redis: ai đang nghe kênh của đơn 1042
redis-cli PUBSUB NUMSUB order:1042`}</code>
      </pre>
      <ul>
        <li>
          Chrome DevTools → Network → chọn request <code>stream</code> → tab <b>EventStream</b> liệt kê từng sự kiện với id, type, data.
        </li>
        <li>
          Cấu hình reverse proxy: xem <a href="#/lesson/nginx">Nginx</a>. Giữ kết nối sống và phát hiện bên kia chết: xem{' '}
          <a href="#/lesson/heartbeat">Heartbeat</a>. Nền tảng request/response: <a href="#/lesson/http-basics">HTTP cơ bản</a>.
        </li>
        <li>
          .NET 10 có sẵn <code>TypedResults.ServerSentEvents</code>, Spring có <code>SseEmitter</code> và WebFlux{' '}
          <code>Flux&lt;ServerSentEvent&gt;</code>, axum có <code>Sse</code>; Go và Node chỉ cần ghi chuỗi rồi flush.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'sse-long-polling',
  section: 'net',
  order: 178,
  stage: 7,
  level: 'Junior',
  title: 'Polling, long polling & Server-Sent Events',
  short: 'Long polling & SSE',
  summary:
    'Server muốn báo "đơn đã giao" cho trình duyệt: polling tốn request rỗng, long polling giữ request chờ, SSE đẩy luồng sự kiện một chiều qua HTTP và tự nối lại; so sánh với WebSocket.',
  code: [
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Endpoint SSE: header, flush từng sự kiện, ping, phát bù theo Last-Event-ID' },
    { name: 'client', lang: 'text', source: CLIENT, caption: 'Trình duyệt (JavaScript): ba cách nhận tin' },
    { name: 'nginx', lang: 'text', source: NGINX, caption: 'Reverse proxy trước app' },
  ],
  inputs: [
    {
      key: 'technique',
      label: 'Kỹ thuật kể chi tiết',
      type: 'select',
      options: [
        { value: 'short', label: 'Short polling (2 s)' },
        { value: 'long', label: 'Long polling (giữ 30 s)' },
        { value: 'sse', label: 'Server-Sent Events' },
      ],
    },
    { key: 'drop', label: 'Mất mạng giữa chừng (300–328 s)', type: 'toggle' },
    { key: 'cursor', label: 'Con trỏ since / Last-Event-ID', type: 'toggle', hint: 'Tắt để thấy sự kiện bị lỡ' },
  ],
  defaults: { technique: 'sse', drop: false, cursor: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'dns', label: 'Sự kiện ở server / request đang treo' },
    { tone: 'ok', label: 'Có dữ liệu / kết nối SSE mở' },
    { tone: 'muted', label: 'Response rỗng / hết hạn' },
    { tone: 'danger', label: 'Lỗi mạng / sự kiện bị lỡ' },
    { tone: 'kernel', label: 'Ping giữ kết nối' },
  ],
};

export default lesson;
