import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Leak = 'cache' | 'listener' | 'closure';
type OKind = 'root' | 'live' | 'leak' | 'garbage';

interface Obj {
  id: string;
  label: string;
  kind: OKind;
  x: number;
  y: number;
  w: number;
}

interface S {
  stack: { name: string; vars: string }[];
  objs: Obj[];
  edges: [string, string][];
  stackRefs: string[];
  leakCount: string;
  pts: { t: number; heap: number; rss: number }[];
  oomAt: number | null;
  table: { title: string; head: string[]; rows: string[][]; hl: number[] } | null;
  cont: [string, string][];
  status: 'Running' | 'OOMKilled' | 'Restarted';
  restarts: number;
  path: string[];
  gcFlash: boolean;
}

const LIMIT = 512;

const LEAK: CodeFile['variants'] = {
  go: {
    file: 'leak.go',
    source: `// leak.go: ba kiểu leak trong một handler (net/http)
var (
	cache     sync.Map // ① sống suốt đời tiến trình «globals»
	configBus = NewBus() // ② cũng vậy «globals»
)

func handler(w http.ResponseWriter, r *http.Request) { // mỗi request: 1 goroutine, 1 stack «handler»
	id := r.URL.Query().Get("id") «parse»

	// ① cache không giới hạn: key mới mỗi request, không bao giờ xoá
	if _, ok := cache.Load(id); !ok {
		cache.Store(id, db.GetUser(r.Context(), id)) «cache»
	}

	// ② listener gắn theo request, không bao giờ gỡ
	configBus.Subscribe(func(cfg Config) { applyConfig(w, cfg) }) «listener»

	// ③ (/report) goroutine giữ buffer lớn, ticker không bao giờ dừng
	report := make([]byte, 1<<20) // 1 MB «timer»
	go func() { for range time.Tick(time.Minute) { poll(len(report)) } }() «timer»

	user, _ := cache.Load(id)
	json.NewEncoder(w).Encode(user) // JSON: rác sau khi trả về «respond»
}
`,
  },
  node: {
    file: 'leak.ts',
    source: `// leak.ts: ba kiểu leak trong một handler (node:http)
import http from "node:http";
import { EventEmitter } from "node:events";

const cache = new Map<string, User>();        // ① sống suốt đời tiến trình «globals»
const configBus = new EventEmitter();         // ② cũng vậy «globals»

http.createServer(async (req, res) => {      // mỗi request: 1 stack frame «handler»
  const id = new URL(req.url!, "http://x").searchParams.get("id")!; «parse»

  // ① cache không giới hạn: key mới mỗi request, không bao giờ xoá
  if (!cache.has(id)) cache.set(id, await db.getUser(id)); «cache»

  // ② listener gắn theo request, không bao giờ gỡ
  configBus.on("change", (cfg) => applyConfig(res, cfg)); «listener»

  // ③ (/report) closure giữ buffer lớn, timer không bao giờ dừng
  const report = Buffer.alloc(1024 * 1024);   // 1 MB, nằm ngoài V8 heap «timer»
  setInterval(() => poll(report.length), 60_000); «timer»

  res.end(JSON.stringify(cache.get(id)));     // chuỗi JSON: rác sau khi trả về «respond»
}).listen(8080);
`,
  },
  java: {
    file: 'UserController.java',
    source: `// UserController.java: ba kiểu leak trong một handler (Spring Boot)
@RestController
@RequiredArgsConstructor
class UserController {
  static final Map<String, User> cache = new ConcurrentHashMap<>(); // ① sống suốt đời tiến trình «globals»
  static final ScheduledExecutorService timers = Executors.newScheduledThreadPool(1);
  private final ConfigBus configBus; // bean singleton: ② cũng vậy «globals»
  private final UserRepository db;

  @GetMapping("/users") // mỗi request: 1 thread của Tomcat, 1 stack frame «handler»
  User get(@RequestParam String id, HttpServletResponse res) { «parse»
    // ① cache không giới hạn: key mới mỗi request, không bao giờ xoá
    User user = cache.computeIfAbsent(id, db::findUser); «cache»

    // ② listener gắn theo request, không bao giờ gỡ
    configBus.subscribe(cfg -> applyConfig(res, cfg)); «listener»

    // ③ (/report) lambda giữ buffer lớn, tác vụ định kỳ không bao giờ huỷ
    byte[] report = new byte[1024 * 1024]; // 1 MB «timer»
    timers.scheduleAtFixedRate(() -> poll(report.length), 1, 1, TimeUnit.MINUTES); «timer»

    return user; // Jackson ghi JSON: rác sau khi trả về «respond»
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: ba kiểu leak trong một handler (ASP.NET Core minimal API)
var app = WebApplication.CreateBuilder(args).Build();
var cache = new ConcurrentDictionary<string, User>();           // ① sống suốt đời tiến trình «globals»
var configBus = app.Services.GetRequiredService<ConfigBus>();   // ② singleton: cũng vậy «globals»

app.MapGet("/users", async (string id, HttpResponse res, UserDb db) => // mỗi request: 1 stack frame «handler,parse»
{
    // ① cache không giới hạn: key mới mỗi request, không bao giờ xoá
    if (!cache.TryGetValue(id, out var user)) cache[id] = user = await db.GetUser(id); «cache»

    // ② listener gắn theo request, không bao giờ gỡ: event += giữ closure (và res) mãi
    configBus.Changed += cfg => ApplyConfig(res, cfg); «listener»

    // ③ (/report) vòng lặp nền giữ buffer lớn, không bao giờ dừng
    var report = new byte[1024 * 1024]; // 1 MB, vào Large Object Heap «timer»
    _ = Task.Run(async () => { while (true) { await Task.Delay(TimeSpan.FromMinutes(1)); Poll(report.Length); } }); «timer»

    return Results.Json(user); // chuỗi JSON: rác sau khi trả về «respond»
});
app.Run();
`,
  },
  rust: {
    file: 'leak.rs',
    source: `// leak.rs: ba kiểu leak trong một handler (axum + tokio). Rust không có GC nhưng vẫn leak được:
// thứ gì còn owner sống lâu (static, task chạy mãi) thì không bao giờ được drop
static CACHE: LazyLock<Mutex<HashMap<String, User>>> = LazyLock::new(Default::default); // ① «globals»
static CONFIG_BUS: LazyLock<ConfigBus> = LazyLock::new(ConfigBus::new);                 // ② «globals»

async fn get_user(Query(q): Query<Params>, headers: HeaderMap, State(db): State<Db>) -> Json<User> { // 1 task «handler»
    let id = q.id; «parse»

    // ① cache không giới hạn: key mới mỗi request, không bao giờ xoá
    if !CACHE.lock().unwrap().contains_key(&id) {
        let user = db.get_user(&id).await;
        CACHE.lock().unwrap().insert(id.clone(), user); «cache»
    }

    // ② listener gắn theo request, không bao giờ gỡ
    let ctx = Arc::new(RequestCtx::from(&headers));
    CONFIG_BUS.on_change(Box::new(move |cfg| apply_config(&ctx, cfg))); «listener»

    // ③ (/report) task chạy mãi giữ buffer lớn: report không bao giờ bị drop
    let report = vec![0u8; 1024 * 1024]; // 1 MB «timer»
    tokio::spawn(async move { «timer»
        let mut tick = interval(Duration::from_secs(60));
        loop { tick.tick().await; poll(report.len()); }
    });

    Json(CACHE.lock().unwrap()[&id].clone()) // JSON: drop sau khi gửi «respond»
}
`,
  },
};

const FIX: CodeFile['variants'] = {
  go: {
    file: 'fix.go',
    source: `// fix.go: LRU có trần, huỷ đăng ký listener, goroutine dừng theo context
var cache = expirable.NewLRU[string, *User](10_000, nil, 5*time.Minute) // ① có trần + TTL «cache»

func handler(w http.ResponseWriter, r *http.Request) { «handler»
	id := r.URL.Query().Get("id") «parse»
	user, ok := cache.Get(id)
	if !ok {
		user = db.GetUser(r.Context(), id)
		cache.Add(id, user) «cache»
	}

	// ② huỷ đăng ký khi request kết thúc
	unsubscribe := configBus.Subscribe(func(cfg Config) { applyConfig(w, cfg) }) «listener»
	defer unsubscribe() «listener»

	// ③ goroutine chỉ giữ thứ nó cần, và dừng khi request xong
	n := len(buildReport()) // buffer thành rác ngay «timer»
	ctx := r.Context()      // bị huỷ khi handler trả về «timer»
	go func() { «timer»
		t := time.NewTicker(time.Minute)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				poll(n)
			}
		}
	}()

	json.NewEncoder(w).Encode(user) «respond»
}
// Dữ liệu phụ theo request: context.WithValue(r.Context(), ...), chết cùng request
`,
  },
  node: {
    file: 'fix.ts',
    source: `// fix.ts: LRU có trần, gỡ listener, dọn timer, WeakMap
import { LRUCache } from "lru-cache";
const cache = new LRUCache<string, User>({ max: 10_000, ttl: 5 * 60_000 }); // ① có trần + TTL «cache»

http.createServer(async (req, res) => { «handler»
  const id = new URL(req.url!, "http://x").searchParams.get("id")!; «parse»
  if (!cache.has(id)) cache.set(id, await db.getUser(id)); «cache»

  // ② gỡ listener khi request kết thúc
  const onChange = (cfg: Config) => applyConfig(res, cfg); «listener»
  configBus.on("change", onChange); «listener»
  res.on("close", () => configBus.off("change", onChange)); «listener»

  // ③ closure chỉ giữ thứ nó cần, và timer được dọn
  const len = buildReport().length;           // buffer thành rác ngay «timer»
  const t = setInterval(() => poll(len), 60_000); «timer»
  res.on("close", () => clearInterval(t)); «timer»

  res.end(JSON.stringify(cache.get(id))); «respond»
}).listen(8080);

// Dữ liệu phụ gắn với một object, chết theo object đó: WeakMap
const meta = new WeakMap<object, Meta>();     // meta.set(req, {...}) không giữ req sống
`,
  },
  java: {
    file: 'UserController.java',
    source: `// UserController.java: cache có trần (Caffeine), gỡ listener, huỷ tác vụ định kỳ
@RestController
@RequiredArgsConstructor
class UserController {
  static final Cache<String, User> cache = Caffeine.newBuilder() «cache»
      .maximumSize(10_000).expireAfterWrite(Duration.ofMinutes(5)).build(); // ① có trần + TTL «cache»
  private final ConfigBus configBus;
  private final ScheduledExecutorService timers;
  private final UserRepository db;

  @GetMapping("/users") «handler»
  User get(@RequestParam String id, HttpServletResponse res) { «parse»
    User user = cache.get(id, db::findUser); «cache»
    // ② và ③: đăng ký có handle để gỡ; lambda chỉ giữ thứ nó cần
    Subscription sub = configBus.subscribe(cfg -> applyConfig(res, cfg)); «listener»
    int len = buildReport().length; // buffer thành rác ngay «timer»
    ScheduledFuture<?> t = timers.scheduleAtFixedRate(() -> poll(len), 1, 1, TimeUnit.MINUTES); «timer»
    try {
      return user; «respond»
    } finally {      // request kết thúc: gỡ hết
      sub.close(); «listener»
      t.cancel(false); «timer»
    }
  }
}
// Dữ liệu phụ gắn với một object, chết theo object đó: WeakHashMap (khoá yếu)
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: cache có trần, gỡ listener, dừng vòng nền khi response xong
var cache = new MemoryCache(new MemoryCacheOptions { SizeLimit = 10_000 }); // ① có trần «cache»

app.MapGet("/users", async (string id, HttpContext ctx, UserDb db) => «handler,parse»
{
    var user = await cache.GetOrCreateAsync(id, e => «cache»
    {
        e.SetSize(1).SetAbsoluteExpiration(TimeSpan.FromMinutes(5)); // + TTL «cache»
        return db.GetUser(id);
    });

    // ② gỡ listener khi response xong
    Action<Config> onChange = cfg => ApplyConfig(ctx.Response, cfg); «listener»
    configBus.Changed += onChange; «listener»

    // ③ vòng nền chỉ giữ thứ nó cần, và bị huỷ khi response xong
    var len = BuildReport().Length; // buffer thành rác ngay «timer»
    var cts = new CancellationTokenSource(); «timer»
    _ = Task.Run(async () =>
    {
        using var t = new PeriodicTimer(TimeSpan.FromMinutes(1));
        while (await t.WaitForNextTickAsync(cts.Token)) Poll(len); «timer»
    });
    ctx.Response.OnCompleted(() => { configBus.Changed -= onChange; cts.Cancel(); return Task.CompletedTask; }); «listener,timer»

    return Results.Json(user); «respond»
});
// Dữ liệu phụ gắn với một object, chết theo object đó: ConditionalWeakTable<TKey, TValue>
`,
  },
  rust: {
    file: 'fix.rs',
    source: `// fix.rs: cache có trần (moka), guard RAII gỡ listener, task bị abort khi handler xong
static CACHE: LazyLock<Cache<String, User>> = LazyLock::new(|| «cache»
    Cache::builder().max_capacity(10_000).time_to_live(Duration::from_secs(300)).build()); // ① có trần + TTL «cache»

async fn get_user(Query(q): Query<Params>, headers: HeaderMap, State(db): State<Db>) -> Json<User> { «handler»
    let id = q.id; «parse»
    let user = CACHE.get_with(id.clone(), db.get_user(&id)).await; «cache»

    // ② subscribe trả về guard; guard bị drop khi handler xong → listener tự gỡ
    let ctx = Arc::new(RequestCtx::from(&headers));
    let _sub = CONFIG_BUS.subscribe(move |cfg| apply_config(&ctx, cfg)); «listener»

    // ③ task chỉ giữ thứ nó cần, và bị abort khi handler xong (tokio-util)
    let len = build_report().len(); // buffer bị drop ngay «timer»
    let _poller = AbortOnDropHandle::new(tokio::spawn(async move { «timer»
        let mut tick = interval(Duration::from_secs(60));
        loop { tick.tick().await; poll(len); }
    }));

    Json(user) «respond»
}
// Dữ liệu phụ theo request: req.extensions_mut().insert(meta), drop cùng request
`,
  },
};

const DEBUG_SH = `# 1. Nhìn từ ngoài: bộ nhớ tăng đều? bị OOM kill?
kubectl top pod api-7f9c --containers
kubectl describe pod api-7f9c | grep -A4 'Last State'   # OOMKilled, Exit Code 137
cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/memory.current
grep oom_kill /sys/fs/cgroup/memory.events
dmesg -T | grep -i 'killed process'

# 2. Trong tiến trình: log định kỳ process.memoryUsage()
#    rss, heapTotal, heapUsed, external, arrayBuffers

# 3. Chụp heap snapshot: lần A, cho chạy tải, lần B
node --inspect=127.0.0.1:9229 server.js       # Chrome: chrome://inspect → Memory
node --heapsnapshot-signal=SIGUSR2 server.js  # kill -USR2 <pid> → file .heapsnapshot

# 4. DevTools > Memory > mở B, chọn Comparison với A, sắp theo # Delta
#    chọn object → xem Retainers (đường từ GC root)

# 5. Runtime khác, cùng quy trình "chụp A, chạy tải, chụp B, so sánh"
go tool pprof -diff_base=heapA.pb.gz heapB.pb.gz   # Go: curl :6060/debug/pprof/heap > heapB.pb.gz
jcmd <pid> GC.heap_dump /tmp/B.hprof               # Java: mở bằng Eclipse MAT, so với A
dotnet-gcdump collect -p <pid> -o B.gcdump         # .NET: so sánh trong Visual Studio / PerfView
heaptrack ./server                                 # Rust: chỗ cấp phát chưa được free
`;

/* ---------------- Mô phỏng ---------------- */

const RATE: Record<Leak, { heap: number; rss: number }> = {
  cache: { heap: 44, rss: 46 },
  listener: { heap: 44, rss: 47 },
  closure: { heap: 4, rss: 46 },
};

function build(inputs: Record<string, unknown>) {
  const v = String(inputs.leak ?? 'cache');
  const leak: Leak = (['cache', 'listener', 'closure'] as const).includes(v as Leak) ? (v as Leak) : 'cache';
  const fixed = Boolean(inputs.fixed ?? false);
  const rate = RATE[leak];

  const r = recorder<S>({
    stack: [{ name: '(event loop)', vars: 'libuv chờ sự kiện' }],
    objs: [{ id: 'roots', label: 'GC roots', kind: 'root', x: 280, y: 100, w: 96 }],
    edges: [],
    stackRefs: [],
    leakCount: '',
    pts: [{ t: 0, heap: 55, rss: 115 }],
    oomAt: null,
    table: null,
    cont: [
      ['memory.max', `${LIMIT} MB`],
      ['memory.current', '115 MB'],
      ['oom_kill', '0'],
    ],
    status: 'Running',
    restarts: 0,
    path: [],
    gcFlash: false,
  });
  const s = r.state;

  /* đồ thị: sinh điểm theo nửa giờ */
  const value = (t: number, i: number) => {
    const zig = i % 2 === 0 ? 0 : 9;
    if (fixed) return { heap: 55 + Math.min(rate.heap * t, 40) + zig, rss: 115 + Math.min(rate.rss * t, 55) + zig / 2 };
    return { heap: 55 + rate.heap * t + zig, rss: 115 + rate.rss * t + zig / 2 };
  };
  const grow = (tEnd: number) => {
    let last = s.pts[s.pts.length - 1].t;
    let i = s.pts.length;
    while (last + 0.5 <= tEnd + 1e-9) {
      last += 0.5;
      const v = value(last, i++);
      s.pts.push({ t: last, heap: Math.round(v.heap), rss: Math.min(LIMIT, Math.round(v.rss)) });
    }
    const p = s.pts[s.pts.length - 1];
    s.cont[1] = ['memory.current', `${p.rss} MB`];
  };
  const leakName = { cache: 'Map cache', listener: 'listener', closure: 'timer + buffer' }[leak];

  /* các object trên heap */
  const chain: Record<Leak, Obj[]> = {
    cache: [
      { id: 'L0', label: 'cache: Map', kind: 'live', x: 410, y: 100, w: 150 },
      { id: 'L1', label: '"9411" → User {…}', kind: 'leak', x: 410, y: 146, w: 190 },
    ],
    listener: [
      { id: 'L0', label: 'configBus', kind: 'live', x: 410, y: 100, w: 150 },
      { id: 'L1', label: '_events.change [ ]', kind: 'live', x: 410, y: 146, w: 190 },
      { id: 'L2', label: '(cfg) => applyConfig(res)', kind: 'leak', x: 410, y: 186, w: 210 },
      { id: 'L3', label: 'res, req, socket…', kind: 'leak', x: 410, y: 226, w: 190 },
    ],
    closure: [
      { id: 'L0', label: 'timer list', kind: 'live', x: 410, y: 100, w: 150 },
      { id: 'L1', label: 'Timeout (60 s)', kind: 'leak', x: 410, y: 146, w: 190 },
      { id: 'L2', label: 'closure poll()', kind: 'leak', x: 410, y: 186, w: 190 },
      { id: 'L3', label: 'report: Buffer 1 MB', kind: 'leak', x: 410, y: 226, w: 190 },
    ],
  };
  const edgesFor: Record<Leak, [string, string][]> = {
    cache: [
      ['roots', 'L0'],
      ['L0', 'L1'],
    ],
    listener: [
      ['roots', 'L0'],
      ['L0', 'L1'],
      ['L1', 'L2'],
      ['L2', 'L3'],
    ],
    closure: [
      ['roots', 'L0'],
      ['L0', 'L1'],
      ['L1', 'L2'],
      ['L2', 'L3'],
    ],
  };
  const garbage: Obj[] = [
    { id: 'g1', label: 'URL {…}', kind: 'garbage', x: 280, y: 150, w: 110 },
    { id: 'g2', label: 'id "9411"', kind: 'garbage', x: 280, y: 190, w: 110 },
    { id: 'g3', label: 'chuỗi JSON', kind: 'garbage', x: 280, y: 230, w: 110 },
  ];

  const leakLine = { cache: 'leak:@cache', listener: 'leak:@listener', closure: 'leak:@timer' }[leak];
  const fixLine = { cache: 'fix:@cache', listener: 'fix:@listener', closure: 'fix:@timer' }[leak];

  /* ---------- 1. Mở đầu ---------- */
  r.step({
    title: fixed ? 'Service API (bản đã sửa) trong container 512 MB' : 'Một service API trong container 512 MB',
    note: (
      <>
        <p>
          Một API (mô phỏng chạy Node.js; panel code có cùng handler bằng Go, Java, C#, Rust) chạy trong container Kubernetes với giới hạn bộ nhớ <code>limits.memory: 512Mi</code>. Mới khởi động nó dùng khoảng 115 MB RSS.
          Vài giờ sau bộ nhớ {fixed ? 'vẫn phải ổn định quanh một mức' : 'cứ tăng dần, rồi pod bị kill và khởi động lại, lặp đi lặp lại'}.
        </p>
        <p>
          Kịch bản rò rỉ: <b>{leak === 'cache' ? 'cache Map không giới hạn' : leak === 'listener' ? 'event listener gắn theo request, không gỡ' : 'closure của timer giữ một buffer lớn'}</b>
          {fixed ? ', đã được sửa.' : '.'} Trước hết, cần biết dữ liệu của chương trình nằm ở đâu.
        </p>
      </>
    ),
    code: fixed ? fixLine : 'leak:@globals,@handler',
    log: log.app('server listening :8080 · RSS 115 MB'),
  });

  /* ---------- 2. Stack frame ---------- */
  r.step(
    {
      title: 'Request tới: một stack frame cho handler',
      note: (
        <>
          <p>
            Event loop (Node) hoặc thread/goroutine/task phục vụ request (Java, C#, Go, Rust) gọi handler: một <b>stack frame</b> mới được
            đẩy lên <b>stack</b>. Frame chứa tham số và biến cục bộ (
            <code>req</code>, <code>res</code>, <code>id</code>). Cấp phát trên stack gần như miễn phí: chỉ là dịch con trỏ stack.
          </p>
          <p>
            Nhưng các object mà biến trỏ tới (<code>URL</code>, chuỗi <code>id</code>, chuỗi JSON) được tạo trên <b>heap</b>. Stack chỉ giữ{' '}
            <b>tham chiếu</b>.
          </p>
        </>
      ),
      code: fixed ? 'fix:@handler,@parse' : 'leak:@handler,@parse',
      log: log.app('GET /users?id=9411 → handler()'),
    },
    () => {
      s.stack = [
        { name: '(event loop)', vars: 'libuv chờ sự kiện' },
        { name: 'handler(req, res)', vars: 'id → "9411"' },
      ];
      s.objs = [...s.objs, ...garbage];
      s.stackRefs = ['g1', 'g2', 'g3'];
    },
  );

  r.step({
    title: 'Stack và heap khác nhau thế nào',
    note: (
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Stack</th>
            <th>Heap</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Chứa gì</td>
            <td>Frame của hàm: tham số, biến cục bộ, địa chỉ trả về</td>
            <td>Object, mảng, chuỗi, closure, Map</td>
          </tr>
          <tr>
            <td>Cấp / giải phóng</td>
            <td>Tự động khi gọi / trả về hàm, cực rẻ</td>
            <td>Cấp khi tạo object; giải phóng khi GC thấy không còn ai trỏ tới (Rust: khi owner bị drop)</td>
          </tr>
          <tr>
            <td>Kích thước</td>
            <td>Nhỏ (V8, thread Java/.NET ~1 MB; goroutine bắt đầu từ vài KB và tự nới): đệ quy sâu → stack overflow</td>
            <td>Lớn, giới hạn bởi RAM và cấu hình runtime (--max-old-space-size, -Xmx, GOMEMLIMIT…)</td>
          </tr>
          <tr>
            <td>Rò rỉ?</td>
            <td>Không thể: frame luôn bị gỡ khi hàm trả về</td>
            <td>Có: object còn được tham chiếu thì không bao giờ được giải phóng</td>
          </tr>
        </tbody>
      </table>
    ),
    code: fixed ? 'fix:@parse' : 'leak:@parse',
  });

  /* ---------- 3. Dòng gây leak / bản sửa ---------- */
  r.step(
    {
      title: fixed
        ? leak === 'cache'
          ? 'cache.set vào LRU có trần 10.000 mục'
          : leak === 'listener'
            ? 'Gắn listener, và hẹn gỡ khi response đóng'
            : 'Timer chỉ giữ một con số, và được dọn'
        : leak === 'cache'
          ? 'cache.set(id, user): User được gắn vào một Map toàn cục'
          : leak === 'listener'
            ? 'configBus.on(...): closure giữ res được gắn vào emitter toàn cục'
            : 'setInterval(...): closure giữ buffer 1 MB được gắn vào danh sách timer',
      note: fixed ? (
        <p>
          {leak === 'cache' &&
            'Cache vẫn giữ User từ một object sống lâu, nhưng có trần: vượt 10.000 mục thì mục ít dùng nhất bị bỏ, quá 5 phút thì hết hạn. Bộ nhớ cache có giới hạn trên.'}
          {leak === 'listener' &&
            'Listener vẫn được gắn vào configBus, nhưng khi response đóng, nó được gỡ ra. Sau đó không còn đường nào từ configBus tới res.'}
          {leak === 'closure' &&
            'Closure của timer chỉ còn bắt biến len (một con số). Buffer 1 MB chỉ được tham chiếu trong lúc tính, xong là thành rác. Timer được huỷ khi response đóng.'}
        </p>
      ) : (
        <>
          <p>
            {leak === 'cache' && (
              <>
                <code>cache</code> là biến cấp module: nó sống suốt đời tiến trình, và được tham chiếu từ <b>GC root</b>. Mọi thứ nó trỏ tới đều được
                coi là "còn dùng". Mỗi id mới thêm một mục, và không có dòng nào xoá.
              </>
            )}
            {leak === 'listener' && (
              <>
                <code>configBus</code> sống suốt đời tiến trình. Mỗi request thêm một closure vào danh sách listener của nó, và closure đó bắt biến{' '}
                <code>res</code>, kéo theo <code>req</code>, socket, buffer. Request xong rồi nhưng tất cả vẫn được tham chiếu.
              </>
            )}
            {leak === 'closure' && (
              <>
                <code>setInterval</code> (Go: goroutine + ticker, Java: <code>scheduleAtFixedRate</code>, C#: vòng <code>Task.Delay</code>, Rust:{' '}
                <code>tokio::spawn</code>) đăng ký closure vào danh sách timer/tác vụ của runtime (một GC root). Closure bắt biến <code>report</code>, nên
                buffer 1 MB sống chừng nào timer còn, tức là mãi mãi. Mỗi lần gọi <code>/report</code> giữ lại thêm 1 MB.
              </>
            )}
          </p>
          <p className="muted">
            Không có gì "quên giải phóng" theo nghĩa C/C++: GC chạy đúng. Leak trong ngôn ngữ có GC là <b>vẫn còn tham chiếu không cần thiết</b>.
            Rust không có GC nhưng y hệt: <code>static</code> hay task chạy mãi vẫn là owner, nên dữ liệu không bao giờ bị drop.
          </p>
        </>
      ),
      code: fixed ? fixLine : leakLine,
      log: fixed ? log.ok('tham chiếu có giới hạn / được gỡ') : log.warn(`${leakName}: thêm 1 mục giữ từ GC root`),
    },
    () => {
      const ch = chain[leak].map((o) => (fixed && o.kind === 'leak' ? { ...o, kind: (leak === 'cache' ? 'live' : 'garbage') as OKind } : o));
      s.objs = [...s.objs, ...ch];
      s.edges = fixed && leak !== 'cache' ? [['roots', 'L0']] : edgesFor[leak];
      if (fixed && leak === 'listener') s.edges.push(['L0', 'L1']);
      s.leakCount = fixed ? (leak === 'cache' ? 'tối đa 10.000 mục' : '0 mục') : '1 mục';
      if (fixed && leak !== 'cache') s.stackRefs = [...s.stackRefs, ...ch.filter((o) => o.kind === 'garbage').map((o) => o.id)];
    },
  );

  /* ---------- 4. Trả về ---------- */
  r.step(
    {
      title: 'Handler trả về: frame bị gỡ khỏi stack',
      note: (
        <>
          <p>
            <code>res.end()</code> xong, hàm trả về, frame biến mất. Các object chỉ được biến cục bộ trỏ tới (<code>URL</code>, chuỗi id, chuỗi JSON)
            giờ <b>không còn ai tham chiếu</b>: chúng là rác, chờ GC dọn.
          </p>
          <p>
            {fixed
              ? leak === 'cache'
                ? 'User trong cache vẫn sống, nhưng đó là có chủ đích và có giới hạn.'
                : 'Closure của request này cũng không còn ai giữ (listener đã gỡ / timer đã dọn): nó cũng là rác.'
              : `Riêng ${leak === 'cache' ? 'User trong cache' : leak === 'listener' ? 'closure và res' : 'Timeout, closure và buffer'} vẫn có đường đi từ GC root, nên vẫn "sống".`}
          </p>
        </>
      ),
      code: fixed ? 'fix:@respond' : 'leak:@respond',
      log: log.app('res.end() → handler return'),
    },
    () => {
      s.stack = [{ name: '(event loop)', vars: 'libuv chờ sự kiện' }];
      s.stackRefs = [];
    },
  );

  /* ---------- 5. GC ---------- */
  r.step(
    {
      title: 'GC: đánh dấu từ GC roots, quét phần còn lại',
      note: (
        <>
          <p>
            GC (V8, JVM, .NET, Go) bắt đầu từ <b>GC roots</b> (biến toàn cục/static, stack đang chạy, timer, socket, goroutine/task đang sống), đi theo mọi tham chiếu và đánh
            dấu những gì tới được. Cái gì không được đánh dấu là rác và bị giải phóng.
          </p>
          <p className="muted">
            Thực tế V8 chia heap làm hai thế hệ: object mới ở young generation được dọn rất nhanh bằng Scavenge; object sống sót vài lần được chuyển
            sang old generation và dọn bằng Mark-Sweep-Compact, chậm hơn. Object bị leak luôn sống sót nên sẽ dồn về old generation. JVM (G1) và .NET (gen 0/1/2) cũng phân thế hệ, Go thì không. Rust
            không có bước này: dữ liệu được free ngay khi owner bị drop. Xem{' '}
            <a href="#/lesson/garbage-collection">Garbage collection</a>.
          </p>
        </>
      ),
      log: log.os('GC: mark từ roots, sweep rác'),
    },
    () => {
      s.objs = s.objs.filter((o) => o.kind !== 'garbage');
      s.gcFlash = true;
    },
  );

  /* ---------- 6. Thời gian trôi ---------- */
  r.step(
    {
      title: 't = 1 giờ: khoảng 30.000 request',
      note: fixed ? (
        <p>Sau 1 giờ, bộ nhớ tăng lúc đầu (cache được lấp, JIT biên dịch code nóng, các pool được tạo) rồi bắt đầu chững lại. Đó là hành vi bình thường.</p>
      ) : (
        <p>
          Sau 1 giờ, {leak === 'closure' ? 'vài chục lần gọi /report đã giữ lại vài chục buffer 1 MB' : 'hàng chục nghìn mục bị giữ lại'}. RSS tăng
          khoảng {rate.rss} MB. Nhìn riêng một giờ thì chưa đáng ngại: có thể là cache đang ấm lên.
        </p>
      ),
      log: log.app(`t=1h: RSS ${Math.round(fixed ? 115 + Math.min(rate.rss, 55) : 115 + rate.rss)} MB`),
    },
    () => {
      s.gcFlash = false;
      grow(1);
      s.leakCount = fixed
        ? leak === 'cache'
          ? '10.000 mục (đã đầy, bắt đầu loại bớt)'
          : '0 mục'
        : leak === 'cache'
          ? '≈ 30.000 mục'
          : leak === 'listener'
            ? '≈ 30.000 listener'
            : '≈ 46 timer · 46 MB buffer';
    },
  );

  r.step(
    {
      title: fixed ? 't = 3 giờ: răng cưa nằm ngang' : 't = 3 giờ: răng cưa đi lên',
      note: fixed ? (
        <p>
          Đồ thị heap có hình <b>răng cưa</b>: tăng khi request tạo object, rơi xuống khi GC dọn. Đáy của răng cưa (lượng bộ nhớ còn sống sau GC) nằm{' '}
          <b>ngang</b>. Đó là dấu hiệu không có leak.
        </p>
      ) : (
        <p>
          Vẫn hình răng cưa (GC vẫn dọn rác của từng request), nhưng <b>đáy mỗi lần GC lại cao hơn</b>. Đáy đi lên đều đặn theo thời gian, không
          chững lại khi tải ổn định: đó là chữ ký của memory leak.
        </p>
      ),
      log: fixed ? log.ok('t=3h: đáy GC ổn định') : log.warn('t=3h: đáy sau GC tiếp tục tăng'),
    },
    () => {
      grow(3);
      if (!fixed) s.leakCount = leak === 'cache' ? '≈ 90.000 mục' : leak === 'listener' ? '≈ 90.000 listener' : '≈ 138 timer · 138 MB';
    },
  );

  r.step(
    {
      title: fixed ? 't = 6 giờ: vẫn ổn định' : 't = 6 giờ: GC chạy dày hơn, latency tăng',
      note: fixed ? (
        <p>Heap dao động quanh 100 MB. GC old generation hiếm khi phải chạy, latency p99 ổn định.</p>
      ) : (
        <>
          <p>
            Old generation ngày càng lớn và gần giới hạn, nên GC phải thu gom vùng già (V8 Mark-Sweep, G1 mixed/full GC, .NET gen 2) thường xuyên hơn, mỗi lần phải duyệt nhiều object hơn mà thu hồi
            được rất ít. Thời gian dừng do GC tăng, CPU tăng, latency p99 tăng, trước cả khi có lỗi nào.
          </p>
          {leak === 'listener' && (
            <p className="muted">
              Riêng Node, log đã cảnh báo từ rất sớm: <code>MaxListenersExceededWarning: Possible EventEmitter memory leak detected. 11 change listeners
              added</code>. Đừng tắt cảnh báo này bằng <code>setMaxListeners(0)</code>.
            </p>
          )}
        </>
      ),
      log: fixed ? log.ok('t=6h: p99 ổn định') : log.warn('t=6h: GC thường xuyên, p99 tăng'),
    },
    () => {
      grow(6);
      if (!fixed) s.leakCount = leak === 'cache' ? '≈ 180.000 mục' : leak === 'listener' ? '≈ 180.000 listener' : '≈ 276 timer · 276 MB';
    },
  );

  const usage = (t: number): string[][] => {
    const p = value(t, 0);
    const rss = Math.round(p.rss);
    const heapUsed = Math.round(p.heap);
    const external = leak === 'closure' && !fixed ? Math.round(rate.rss * t) : 6;
    return [
      ['rss', `${rss} MB`, 'toàn bộ RAM thật của tiến trình'],
      ['heapTotal', `${Math.round(heapUsed * 1.07)} MB`, 'V8 đã xin cho heap'],
      ['heapUsed', `${heapUsed} MB`, 'object JS đang sống'],
      ['external', `${external} MB`, 'bộ nhớ ngoài heap (Buffer…)'],
      ['arrayBuffers', `${Math.max(1, external - 3)} MB`, 'phần của Buffer'],
    ];
  };

  r.step(
    {
      title: 'process.memoryUsage(): RSS khác heapUsed',
      note: (
        <>
          <p>
            <b>RSS</b> (resident set size) là RAM thật tiến trình đang chiếm: heap của V8, code đã JIT, stack của các thread, bộ nhớ của thư viện
            native, và <b>Buffer</b> (nằm ngoài heap V8, tính vào <code>external</code>). Container bị giới hạn theo bộ nhớ của cả cgroup, gần với RSS
            (cộng page cache), chứ không theo heapUsed.
          </p>
          <p>
            {leak === 'closure' && !fixed
              ? 'Ở kịch bản này heapUsed gần như không tăng, external thì tăng vọt: ai chỉ nhìn đồ thị heap sẽ không thấy leak. Luôn theo dõi cả RSS.'
              : 'Ở đây heapUsed tăng song song với RSS: leak nằm trong các object JS, heap snapshot sẽ thấy rõ.'}
          </p>
          <p className="muted">
            Runtime khác có số liệu tương đương: Go <code>runtime.ReadMemStats</code> (HeapAlloc, Sys), Java <code>MemoryMXBean</code> và{' '}
            <code>-XX:NativeMemoryTracking</code>, .NET <code>GC.GetGCMemoryInfo()</code>. Rust không có heap riêng của runtime: nhìn RSS và
            thống kê của allocator (jemalloc).
          </p>
        </>
      ),
      log: log.app(`memoryUsage: rss ${usage(6)[0][1]}, heapUsed ${usage(6)[2][1]}, external ${usage(6)[3][1]}`),
    },
    () => {
      s.table = { title: 'process.memoryUsage() lúc t = 6 h', head: ['trường', 'giá trị', 'nghĩa là'], rows: usage(6), hl: leak === 'closure' && !fixed ? [0, 3] : [0, 2] };
    },
  );

  if (!fixed) {
    /* ---------- OOM ---------- */
    const tOom = (LIMIT - 115) / rate.rss;
    r.step(
      {
        title: `t ≈ ${tOom.toFixed(1)} giờ: chạm memory.max, kernel giết tiến trình`,
        note: (
          <>
            <p>
              Bộ nhớ của cgroup chạm <code>memory.max</code> = 512 MB. Kernel thử thu hồi page cache, không đủ, nên <b>OOM killer</b> chọn tiến trình
              trong cgroup và gửi <b>SIGKILL</b>. Không có handler nào chạy, không log cuối cùng: tiến trình biến mất, mã thoát <b>137</b> (128 + 9).
            </p>
            <p className="muted">
              Nếu giới hạn heap của V8 (<code>--max-old-space-size</code>) thấp hơn giới hạn container, V8 sẽ chết trước với{' '}
              <code>FATAL ERROR: Reached heap limit … JavaScript heap out of memory</code> (abort, mã 134), lần này có log. Kịch bản closure không chạm
              heap limit vì buffer nằm ngoài heap. Tương tự: JVM chạm <code>-Xmx</code> ném <code>OutOfMemoryError</code>, .NET chạm{' '}
              <code>GCHeapHardLimit</code> ném <code>OutOfMemoryException</code>; <code>GOMEMLIMIT</code> của Go chỉ là giới hạn mềm (GC chạy dày hơn).
            </p>
          </>
        ),
        log: [log.warn('memory.current = memory.max → OOM killer'), log.warn('SIGKILL node (pid 1) · exit 137')],
      },
      () => {
        grow(Math.floor(tOom * 2) / 2);
        s.pts.push({ t: tOom, heap: Math.round(value(tOom, 0).heap), rss: LIMIT });
        s.oomAt = tOom;
        s.status = 'OOMKilled';
        s.cont = [
          ['memory.max', `${LIMIT} MB`],
          ['memory.current', `${LIMIT} MB`],
          ['oom_kill', '1'],
          ['Last State', 'OOMKilled, exit 137'],
        ];
        s.table = null;
      },
    );

    r.step(
      {
        title: 'Kubernetes khởi động lại: bộ nhớ về 115 MB, rồi lại tăng',
        note: (
          <>
            <p>
              kubelet thấy container chết, khởi động lại (<code>RESTARTS</code> tăng 1). Mọi request đang xử lý lúc bị kill đều thất bại. Bộ nhớ trở về
              mức ban đầu và chu kỳ bắt đầu lại: cứ khoảng 8 giờ một lần.
            </p>
            <p>
              Restart <b>che giấu</b> lỗi. Nhiều đội "sửa" bằng cách tăng limit lên 1 GB (chỉ kéo dài chu kỳ) hoặc lịch restart hằng đêm. Cách sửa thật
              là tìm xem cái gì đang bị giữ lại.
            </p>
          </>
        ),
        log: log.os('kubelet: restart container · RESTARTS=1'),
      },
      () => {
        s.status = 'Restarted';
        s.restarts = 1;
        const t0 = s.pts[s.pts.length - 1].t + 0.1;
        s.pts.push({ t: t0, heap: 55, rss: 115 });
        for (let k = 1; k <= 4; k++) {
          const t = t0 + k * 0.5;
          s.pts.push({ t, heap: Math.round(55 + rate.heap * k * 0.5 + (k % 2) * 9), rss: Math.round(115 + rate.rss * k * 0.5) });
        }
        s.cont = [
          ['memory.max', `${LIMIT} MB`],
          ['memory.current', `${s.pts[s.pts.length - 1].rss} MB`],
          ['oom_kill', '1'],
          ['RESTARTS', '1'],
        ];
        s.leakCount = 'bắt đầu lại từ 0';
      },
    );

    /* ---------- Tìm leak ---------- */
    r.step(
      {
        title: 'Chụp heap snapshot A, chạy tải, chụp snapshot B',
        note: (
          <>
            <p>
              Heap snapshot là ảnh chụp toàn bộ object trên heap V8 và các tham chiếu giữa chúng. Một ảnh đơn lẻ khó đọc; <b>hai ảnh so sánh</b> thì rõ
              ngay: chụp A sau khi service đã ấm, cho chạy tải (ví dụ 1.000 request), chụp B.
            </p>
            <p className="muted">
              Chụp snapshot dừng tiến trình vài giây tới vài chục giây và cần thêm bộ nhớ (có thể gần bằng heap hiện tại). Làm trên một replica đã rút
              khỏi load balancer, hoặc trên môi trường staging tái hiện được tải.
            </p>
            <p className="muted">
              Go: so hai heap profile bằng <code>go tool pprof -diff_base</code>; Java: <code>jcmd GC.heap_dump</code> rồi Eclipse MAT; .NET:{' '}
              <code>dotnet-gcdump</code>; Rust: heaptrack chỉ ra chỗ cấp phát chưa được free. Các bước sau dùng DevTools của Node làm ví dụ.
            </p>
          </>
        ),
        code: 'debug.sh:11-13',
        log: log.app('snapshot A (sau warmup) · 1000 request · snapshot B'),
      },
      () => {
        s.table = null;
      },
    );

    const diffRows: Record<Leak, string[][]> = {
      cache: [
        ['Object (User)', '+1 000', '+1 000', '+0,4 MB'],
        ['(string)', '+2 012', '+2 000', '+0,2 MB'],
        ['(array) Map table', '+1', '+1', '+64 KB'],
        ['IncomingMessage', '+3', '0', '+2 KB'],
      ],
      listener: [
        ['(closure) anonymous', '+1 000', '+1 000', '+64 KB'],
        ['ServerResponse', '+1 000', '+1 000', '+1,1 MB'],
        ['IncomingMessage', '+1 000', '+1 000', '+1,2 MB'],
        ['(array) _events.change', '+1', '+1', '+8 KB'],
      ],
      closure: [
        ['Timeout', '+46', '+46', '+6 KB'],
        ['(closure) anonymous', '+46', '+46', '+3 KB'],
        ['Buffer (Uint8Array)', '+46', '+46', '+46 MB*'],
        ['(string)', '+120', '+3', '+4 KB'],
      ],
    };
    r.step(
      {
        title: 'Comparison: sắp theo # Delta',
        note: (
          <>
            <p>
              DevTools &gt; Memory, mở snapshot B, chọn chế độ <b>Comparison</b> với A. Mỗi dòng là một loại object (constructor): số được tạo mới, số
              bị xoá, chênh lệch. Sau 1.000 request, loại nào tăng đúng <b>khoảng 1.000</b> (hoặc tỉ lệ với số request) mà gần như không bị xoá là nghi
              phạm số một.
            </p>
            {leak === 'closure' && (
              <p className="muted">
                * Snapshot chỉ ghi kích thước nhỏ của object Buffer trong heap; dữ liệu 1 MB nằm ở vùng nhớ ngoài (external) được tính vào retained size
                của ArrayBuffer tương ứng.
              </p>
            )}
          </>
        ),
        code: 'debug.sh:15-16',
        log: log.warn(`diff: ${diffRows[leak][0][0]} ${diffRows[leak][0][1]}`),
      },
      () => {
        s.table = { title: 'Snapshot B so với A (Comparison)', head: ['Constructor', '# New', '# Delta', 'Size Δ'], rows: diffRows[leak], hl: leak === 'closure' ? [0, 2] : [0, 1] };
      },
    );

    r.step(
      {
        title: 'Shallow size và retained size',
        note: (
          <>
            <p>
              <b>Shallow size</b>: kích thước của riêng object đó. <b>Retained size</b>: tổng bộ nhớ sẽ được giải phóng nếu object đó biến mất, tức là
              nó cộng với mọi thứ chỉ có thể tới được qua nó.
            </p>
            <p>
              {leak === 'cache' && 'Map cache có shallow size vài chục byte nhưng retained size hàng trăm MB: nó là "cửa ngõ" giữ toàn bộ User.'}
              {leak === 'listener' &&
                'Mỗi closure listener chỉ vài chục byte shallow, nhưng retained size gồm cả res, req, socket và buffer của request: vài KB mỗi cái. Mảng _events.change là thứ giữ tất cả.'}
              {leak === 'closure' && 'Closure chỉ vài chục byte, nhưng retained size của nó gồm cả buffer 1 MB mà nó bắt được.'} Trong view{' '}
              <b>Summary</b>, sắp theo Retained Size để thấy object nào đang "giữ" nhiều bộ nhớ nhất.
            </p>
          </>
        ),
      },
      () => {
        s.table = {
          title: 'Object nghi vấn',
          head: ['object', 'shallow', 'retained'],
          rows:
            leak === 'cache'
              ? [
                  ['cache (Map)', '32 B', '412 MB'],
                  ['User "9411"', '96 B', '420 B'],
                ]
              : leak === 'listener'
                ? [
                    ['_events.change (Array)', '1,4 MB', '398 MB'],
                    ['(closure) anonymous', '32 B', '2,3 KB'],
                  ]
                : [
                    ['(closure) poll', '32 B', '1 MB'],
                    ['Timeout', '128 B', '1 MB'],
                  ],
          hl: [0],
        };
      },
    );

    const paths: Record<Leak, string[]> = {
      cache: ['(GC roots)', 'module server.js', 'cache: Map', 'table["9411"]', 'User {id, name, …}'],
      listener: ['(GC roots)', 'configBus (EventEmitter)', '_events.change: Array', '[1873]: (closure)', 'context: res', 'res.socket, req, …'],
      closure: ['(GC roots)', 'timer list (libuv)', 'Timeout', '_onTimeout: (closure)', 'context: report', 'Buffer 1 MB'],
    };
    r.step(
      {
        title: 'Retainers: ai đang giữ object này?',
        note: (
          <>
            <p>
              Chọn một object nghi vấn, khung <b>Retainers</b> hiện đường đi từ GC root tới nó. Đọc từ dưới lên: object bị ai giữ, người đó lại bị ai giữ,
              cho tới một thứ sống suốt đời tiến trình. Mắt xích cần cắt thường là chỗ đầu tiên mà một thứ "sống lâu" trỏ vào một thứ "lẽ ra sống ngắn".
            </p>
            <p>
              Ở đây: <b>{paths[leak].slice(-3).join(' → ')}</b>, bị giữ bởi <b>{paths[leak][2]}</b>.
            </p>
          </>
        ),
        log: log.app(`retainers: ${paths[leak].join(' → ')}`),
      },
      () => {
        s.path = paths[leak];
        s.table = null;
      },
    );

    r.step(
      {
        title: 'Sửa: cắt tham chiếu sống lâu',
        note: (
          <ul>
            {leak === 'cache' && (
              <>
                <li>
                  Cache phải có <b>trần</b> (số mục hoặc tổng kích thước) và <b>TTL</b>: <code>lru-cache</code> (Node), golang-lru (Go), Caffeine
                  (Java), <code>MemoryCache</code> với <code>SizeLimit</code> (.NET), moka (Rust), hoặc đưa ra Redis để mọi instance dùng chung.
                </li>
                <li>
                  Muốn dữ liệu phụ chết theo một object (gắn metadata vào <code>req</code>, vào socket): <code>WeakMap</code> với key là object đó
                  (Java <code>WeakHashMap</code>, .NET <code>ConditionalWeakTable</code>). Khoá yếu không giữ key sống; key bị GC thì mục tự biến
                  mất. Go và Rust thường gắn vào context/extensions của request, chết cùng request.
                </li>
              </>
            )}
            {leak === 'listener' && (
              <>
                <li>
                  Mỗi lần đăng ký phải có lần gỡ tương ứng khi request kết thúc: <code>off()</code> trong <code>res.on('close')</code> (Node),{' '}
                  <code>defer unsubscribe()</code> (Go), <code>finally</code> (Java), <code>-=</code> trong <code>Response.OnCompleted</code> (C#),
                  guard tự gỡ khi drop (Rust). Hoặc dùng <code>once()</code> nếu chỉ cần một lần.
                </li>
                <li>
                  Với API hỗ trợ: <code>events.on(emitter, name, {'{ signal }'})</code> / <code>addEventListener(…, {'{ signal }'})</code> và huỷ bằng{' '}
                  <code>AbortController</code>.
                </li>
              </>
            )}
            {leak === 'closure' && (
              <>
                <li>
                  Timer phải được huỷ khi không còn cần: <code>clearInterval</code> (Node), <code>ctx.Done()</code> (Go),{' '}
                  <code>future.cancel()</code> (Java), <code>CancellationToken</code> (C#), abort task (Rust). Timer sống mãi là một GC root.
                </li>
                <li>Closure sống lâu chỉ nên bắt đúng thứ nó cần (một con số, một id), không bắt cả object lớn.</li>
              </>
            )}
            <li>Viết test: chạy N request, ép GC (<code>global.gc()</code> với <code>--expose-gc</code>, <code>runtime.GC()</code>, <code>System.gc()</code>,{' '}
              <code>GC.Collect()</code>), kiểm tra heapUsed không tăng theo N.</li>
          </ul>
        ),
        code: fixLine,
        log: log.ok('fix: giới hạn / gỡ tham chiếu'),
      },
      () => {
        s.path = [];
      },
    );

    r.step(
      {
        title: 'Sau khi deploy bản sửa: răng cưa nằm ngang',
        note: (
          <p>
            Bộ nhớ tăng lúc khởi động rồi chững lại; đáy sau mỗi lần GC không đổi. Không còn OOMKilled. Chọn toggle <b>Đã sửa</b> trong Inputs để xem
            trọn vòng đời của bản sửa.
          </p>
        ),
        log: log.ok('RSS ổn định ~170 MB'),
      },
      () => {
        s.status = 'Running';
        const t0 = s.pts[s.pts.length - 1].t + 0.1;
        s.pts.push({ t: t0, heap: 55, rss: 115 });
        for (let k = 1; k * 0.5 + t0 <= 12; k++) {
          const t = t0 + k * 0.5;
          s.pts.push({ t, heap: Math.round(55 + Math.min(rate.heap * k * 0.5, 40) + (k % 2) * 9), rss: Math.round(115 + Math.min(rate.rss * k * 0.5, 55)) });
        }
        s.cont = [
          ['memory.max', `${LIMIT} MB`],
          ['memory.current', `${s.pts[s.pts.length - 1].rss} MB`],
          ['oom_kill', '1 (trước khi sửa)'],
          ['RESTARTS', '1'],
        ];
        s.leakCount = 'không còn tăng';
      },
    );
  } else {
    r.step(
      {
        title: 't = 9 giờ, 12 giờ: không có OOM',
        note: (
          <p>
            Bộ nhớ dao động trong một dải hẹp, cách xa <code>memory.max</code>. Không restart, không OOMKilled. Đây là trạng thái mong muốn: bộ nhớ có
            thể lớn, miễn là nó <b>có giới hạn trên</b> và ổn định khi tải ổn định.
          </p>
        ),
        log: log.ok('t=12h: RSS ổn định, RESTARTS=0'),
      },
      () => {
        s.table = null;
        grow(12);
      },
    );

    r.step(
      {
        title: 'Kiểm chứng bằng snapshot diff: không có gì tăng theo số request',
        note: (
          <p>
            Snapshot A, 1.000 request, snapshot B: không loại object nào tăng tỉ lệ với số request. Vài trăm object mới (chuỗi, closure nội bộ) là bình
            thường; con số không lặp lại theo tải mới đáng ngại.
          </p>
        ),
        code: 'debug.sh:11-16',
        log: log.ok('diff: không có constructor tăng ~1000'),
      },
      () => {
        s.table = {
          title: 'Snapshot B so với A (Comparison)',
          head: ['Constructor', '# New', '# Delta', 'Size Δ'],
          rows: [
            ['(string)', '+3 140', '+12', '+1 KB'],
            ['(closure) anonymous', '+2 001', '+2', '+0 KB'],
            [leak === 'cache' ? 'Object (User)' : 'ServerResponse', '+1 000', leak === 'cache' ? '0 (LRU loại bớt)' : '0', '0'],
          ],
          hl: [2],
        };
      },
    );

    r.step(
      {
        title: 'Cấu hình giới hạn heap cho khớp với container',
        note: (
          <p>
            Đặt giới hạn heap V8 thấp hơn giới hạn container để chừa chỗ cho Buffer, stack, code JIT: ví dụ <code>--max-old-space-size=384</code> với
            container 512 MB (khoảng 75%). Nếu có leak trong heap, V8 sẽ báo lỗi heap out of memory có log rõ ràng thay vì bị SIGKILL im lặng. Node 20+
            đã tự tính giới hạn heap mặc định dựa trên giới hạn bộ nhớ của cgroup, nhưng đặt rõ ràng vẫn dễ đoán hơn. Tương đương: JVM{' '}
            <code>-XX:MaxRAMPercentage=75</code>, .NET <code>DOTNET_GCHeapHardLimitPercent</code>, Go <code>GOMEMLIMIT</code>.
          </p>
        ),
        log: log.app('NODE_OPTIONS=--max-old-space-size=384'),
      },
      () => {
        s.table = null;
      },
    );

    r.step(
      {
        title: 'Giám sát để bắt leak sớm',
        note: (
          <ul>
            <li>Đồ thị RSS và heapUsed theo instance, cùng với số restart và lý do (OOMKilled).</li>
            <li>Cảnh báo theo xu hướng: "bộ nhớ sau GC tăng liên tục 6 giờ" thay vì chỉ "vượt 90%".</li>
            <li>Đánh dấu thời điểm deploy trên đồ thị: leak thường bắt đầu từ một bản deploy cụ thể.</li>
            <li>
              Bật <code>--heapsnapshot-near-heap-limit=1</code> để V8 tự chụp snapshot khi sắp hết heap (JVM:{' '}
              <code>-XX:+HeapDumpOnOutOfMemoryError</code>).
            </li>
          </ul>
        ),
      },
      () => {},
    );
  }

  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Stack tự dọn khi hàm trả về; heap chỉ được dọn khi object <b>không còn ai tham chiếu từ GC root</b>. Leak trong Node, Java, C#, Go (và Rust, qua owner sống lâu) là những tham chiếu
          sống lâu không cần thiết: cache không trần, listener không gỡ, timer không dọn, closure bắt quá nhiều. Dấu hiệu: đáy răng cưa đi lên, rồi
          OOMKilled (137). Cách tìm: hai heap snapshot (hoặc heap profile/heap dump), so sánh, xem ai đang giữ.
        </p>
        <p>
          Thử Inputs: đổi <b>loại leak</b>, hoặc bật/tắt <b>Đã sửa</b>.
        </p>
      </>
    ),
    log: fixed ? log.ok('không leak') : log.ok('leak đã tìm ra và sửa'),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const OBJ_TONE: Record<OKind, Tone> = { root: 'dns', live: 'kernel', leak: 'danger', garbage: 'muted' };
const CH = { x: 690, y0: 104, y1: 272, w: 236 };
const TMAX = 12;
const MMAX = 600;
const cx = (t: number) => CH.x + (t / TMAX) * CH.w;
const cy = (mb: number) => CH.y1 - (mb / MMAX) * (CH.y1 - CH.y0);

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const leak = String(inputs.leak ?? 'cache');
  const fixed = Boolean(inputs.fixed ?? false);
  const byId = new Map(s.objs.map((o) => [o.id, o]));
  const statusTone: Tone = s.status === 'OOMKilled' ? 'danger' : s.status === 'Restarted' ? 'kernel' : 'ok';

  return (
    <Stage label="Stack, heap và memory leak">
      {/* Stack */}
      <Box x={20} y={44} w={230} h={256} title="Stack (thread JS)" sub="frame tự gỡ khi hàm trả về" tone="app" />
      {s.stack.map((f, i) => {
        const y = 246 - i * 50;
        return (
          <g key={f.name} className="tone-app">
            <rect x={34} y={y} width={202} height={42} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: i === s.stack.length - 1 ? 2.2 : 1.2 }} />
            <text x={44} y={y + 17} fontSize={13} fontWeight={700} className="mono">
              {f.name}
            </text>
            <text x={44} y={y + 34} fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
              {f.vars}
            </text>
          </g>
        );
      })}
      {s.stackRefs.map((id) => {
        const o = byId.get(id);
        if (!o) return null;
        return (
          <line
            key={'sr' + id}
            x1={236}
            y1={216}
            x2={o.x}
            y2={o.y + 14}
            style={{ stroke: 'var(--c-app)', strokeWidth: 1.1, strokeDasharray: '3 3', opacity: 0.8 }}
          />
        );
      })}

      {/* Heap */}
      <Box x={266} y={44} w={374} h={256} title="Heap (V8)" sub={s.gcFlash ? 'GC vừa dọn rác' : 'object sống tới khi không còn ai trỏ tới'} tone="kernel" active={s.gcFlash} />
      {s.edges.map(([a, b]) => {
        const p = byId.get(a);
        const c = byId.get(b);
        if (!p || !c) return null;
        const d =
          Math.abs(p.y - c.y) < 4
            ? `M${p.x + p.w},${p.y + 14} L${c.x},${c.y + 14}`
            : `M${c.x - 6},${p.y + 28} L${c.x - 6},${c.y + 14} L${c.x},${c.y + 14}`;
        const bad = c.kind === 'leak';
        return (
          <g key={a + b} className={`wire tone-${bad ? 'danger' : 'kernel'}`}>
            <path d={d} markerEnd={`url(#arrow-${bad ? 'danger' : 'kernel'})`} />
          </g>
        );
      })}
      {s.objs.map((o) => {
        const tone = OBJ_TONE[o.kind];
        return (
          <g key={o.id} className={`tone-${tone}`}>
            <rect
              x={o.x}
              y={o.y}
              width={o.w}
              height={28}
              rx={6}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeDasharray: o.kind === 'garbage' ? '4 3' : undefined }}
            />
            <text x={o.x + 8} y={o.y + 19} fontSize={11.5} className="mono">
              {o.label}
            </text>
          </g>
        );
      })}
      {s.leakCount && (
        <Label x={410} y={288} size={13} weight={700} tone={fixed ? 'ok' : 'danger'}>
          giữ lại: {s.leakCount}
        </Label>
      )}

      {/* Đồ thị */}
      <Box x={656} y={44} w={284} h={256} title="Bộ nhớ theo thời gian" tone="muted" />
      <Label x={670} y={86} size={12} tone="kernel" weight={700}>
        — RSS
      </Label>
      <Label x={726} y={86} size={12} tone="app" weight={700}>
        — heapUsed
      </Label>
      <line x1={CH.x} x2={CH.x + CH.w} y1={CH.y1} y2={CH.y1} style={{ stroke: 'var(--line-2)' }} />
      <line x1={CH.x} x2={CH.x} y1={CH.y0} y2={CH.y1} style={{ stroke: 'var(--line-2)' }} />
      <line x1={CH.x} x2={CH.x + CH.w} y1={cy(LIMIT)} y2={cy(LIMIT)} style={{ stroke: 'var(--c-danger)', strokeDasharray: '6 4' }} />
      <Label x={CH.x + CH.w} y={cy(LIMIT) - 4} anchor="end" size={11} tone="danger">
        memory.max 512 MB
      </Label>
      {[0, 4, 8, 12].map((t) => (
        <Label key={t} x={cx(t)} y={290} anchor="middle" size={11} tone="muted">
          {t}h
        </Label>
      ))}
      {[200, 400].map((mb) => (
        <Label key={mb} x={CH.x - 4} y={cy(mb) + 4} anchor="end" size={10} tone="muted">
          {mb}
        </Label>
      ))}
      {s.pts.length > 1 && (
        <>
          <polyline
            points={s.pts.map((p) => `${cx(p.t)},${cy(p.rss)}`).join(' ')}
            style={{ fill: 'none', stroke: 'var(--c-kernel)', strokeWidth: 2 }}
          />
          <polyline
            points={s.pts.map((p) => `${cx(p.t)},${cy(p.heap)}`).join(' ')}
            style={{ fill: 'none', stroke: 'var(--c-app)', strokeWidth: 2 }}
          />
        </>
      )}
      {s.oomAt !== null && (
        <>
          <circle cx={cx(s.oomAt)} cy={cy(LIMIT)} r={6} style={{ fill: 'var(--c-danger)' }} />
          <Label x={cx(s.oomAt) - 8} y={cy(LIMIT) + 18} anchor="end" size={11} tone="danger" weight={700}>
            OOM kill
          </Label>
        </>
      )}

      {/* Bảng dưới trái */}
      {s.table ? (
        <Html x={20} y={314} w={540} h={210}>
          <MiniTable title={s.table.title} head={s.table.head} rows={s.table.rows} highlight={s.table.hl} tone={fixed ? 'ok' : 'danger'} />
        </Html>
      ) : s.path.length ? (
        <>
          <Box x={20} y={314} w={540} h={210} title="Retainers (đọc từ trên xuống)" sub="đường giữ object sống" tone="danger" />
          {s.path.map((p, i) => (
            <g key={i}>
              <text x={40 + (i % 2) * 260} y={378 + Math.floor(i / 2) * 44} fontSize={13} className="mono" style={{ fill: i === s.path.length - 1 ? 'var(--c-danger)' : 'var(--text)' }}>
                {i + 1}. {p}
              </text>
            </g>
          ))}
        </>
      ) : (
        <>
          <Box x={20} y={314} w={540} h={210} title="Kịch bản" sub={fixed ? 'bản đã sửa' : 'bản có leak'} tone={fixed ? 'ok' : 'danger'} dashed />
          <Label x={40} y={384} size={15}>
            {leak === 'cache' ? '① Map cache không giới hạn' : leak === 'listener' ? '② event listener không gỡ' : '③ closure + timer giữ buffer'}
          </Label>
          <Label x={40} y={414} size={13} tone="muted">
            {leak === 'cache'
              ? fixed
                ? 'LRU: tối đa 10.000 mục, TTL 5 phút'
                : 'mỗi id mới thêm 1 mục, không bao giờ xoá'
              : leak === 'listener'
                ? fixed
                  ? "gỡ bằng configBus.off() khi res 'close'"
                  : 'mỗi request thêm 1 closure giữ res'
                : fixed
                  ? 'closure chỉ giữ một số; clearInterval khi đóng'
                  : 'mỗi /report giữ 1 MB mãi mãi'}
          </Label>
          <Label x={40} y={444} size={13} tone="muted">
            Màu: tím = GC root · cam = object sống · đỏ = bị giữ không cần thiết · xám = rác
          </Label>
        </>
      )}

      {/* Container */}
      <Box x={576} y={314} w={364} h={210} title="Container" sub="cgroup v2 · Kubernetes" tone={statusTone} active={s.status === 'OOMKilled'} />
      <Pill x={926} y={322} anchor="middle" text={s.status} tone={statusTone} solid />
      <Html x={590} y={372} w={336} h={146}>
        <MiniTable head={['mục', 'giá trị']} rows={s.cont} tone={statusTone} highlight={s.status === 'OOMKilled' ? [2, 3] : []} />
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Biến nằm ở đâu?</h2>
      <p>
        Mỗi thread có một <b>stack</b>: mỗi lần gọi hàm, một frame (tham số, biến cục bộ, địa chỉ trả về) được đẩy lên; hàm trả về thì frame bị gỡ.
        Frame tự được gỡ khi hàm trả về, nhưng thread/goroutine treo vẫn giữ stack và các tham chiếu trong đó. Nhưng stack nhỏ (V8 mặc định khoảng 1 MB, thread Java 512
        KB–1 MB) và chỉ sống bằng thời gian của hàm.
      </p>
      <p>
        Mọi thứ cần sống lâu hơn hàm tạo ra nó, hoặc có kích thước thay đổi, nằm trên <b>heap</b>. Trong JavaScript gần như mọi giá trị (object, mảng,
        chuỗi, closure) đều ở heap; biến trên stack chỉ giữ tham chiếu. (Số nguyên nhỏ được V8 lưu trực tiếp dưới dạng Smi.) Trong Java, biến kiểu
        nguyên thuỷ cục bộ ở stack, object ở heap. Trong C/Go, compiler quyết định (Go: escape analysis).
      </p>

      <h2>GC giải phóng cái gì?</h2>
      <p>
        GC không biết bạn "còn cần" object nào. Nó chỉ biết object nào còn <b>tới được</b> từ <b>GC roots</b>: biến toàn cục và biến cấp module, các
        frame đang chạy trên stack, handle mà runtime đang giữ (timer, socket, listener của emitter sống lâu). Tới được = còn sống. Vì thế, trong ngôn
        ngữ có GC, <b>memory leak là tham chiếu không cần thiết từ một thứ sống lâu tới một thứ lẽ ra sống ngắn</b>. Xem{' '}
        <a href="#/lesson/garbage-collection">Garbage collection</a>.
      </p>

      <h2>Các kiểu leak hay gặp ở backend</h2>
      <table>
        <thead>
          <tr>
            <th>Kiểu</th>
            <th>Ví dụ</th>
            <th>Sửa</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Cache / Map toàn cục không giới hạn</td>
            <td>
              <code>cache[userId] = …</code>, memoize theo input tuỳ ý, Map đếm theo IP
            </td>
            <td>LRU có trần + TTL (lru-cache, golang-lru, Caffeine, MemoryCache, moka); Redis; khoá yếu nếu key là object</td>
          </tr>
          <tr>
            <td>Listener không gỡ</td>
            <td>
              <code>emitter.on</code> trong mỗi request, <code>process.on('uncaughtException')</code> trong hàm được gọi nhiều lần
            </td>
            <td>
              <code>off</code>/<code>removeListener</code>, <code>once</code>, AbortSignal; C# <code>-=</code>; Go <code>defer unsubscribe()</code>; Rust
              guard RAII
            </td>
          </tr>
          <tr>
            <td>Timer không dọn</td>
            <td>
              <code>setInterval</code> trong request, retry timer không huỷ
            </td>
            <td>
              <code>clearInterval</code>, huỷ theo context/CancellationToken, <code>future.cancel</code>, abort task; <code>.unref()</code> không
              giúp chống leak
            </td>
          </tr>
          <tr>
            <td>Closure bắt quá nhiều</td>
            <td>Callback lưu lâu dài bắt cả <code>req</code>, buffer lớn</td>
            <td>Chỉ bắt dữ liệu cần thiết; tách hàm</td>
          </tr>
          <tr>
            <td>Hàng đợi không giới hạn</td>
            <td>Mảng job chờ xử lý, buffer log khi đích chậm, stream không tôn trọng backpressure</td>
            <td>Giới hạn và từ chối / bỏ bớt (bài <a href="#/lesson/backpressure">Backpressure</a>)</td>
          </tr>
          <tr>
            <td>Native / ngoài heap</td>
            <td>Buffer, thư viện native (sharp, canvas), ThreadLocal trong Java</td>
            <td>Theo dõi RSS và external, đóng tài nguyên</td>
          </tr>
          <tr>
            <td>Goroutine / task treo</td>
            <td>Goroutine chờ channel không ai gửi, task tokio chạy mãi; stack và mọi thứ nó bắt đều bị giữ</td>
            <td>Luôn có đường thoát (context, CancellationToken, abort); đếm goroutine/task trong metrics</td>
          </tr>
          <tr>
            <td>
              Vòng <code>Rc</code> (Rust)
            </td>
            <td>
              Cha giữ con bằng <code>Rc</code>, con giữ cha bằng <code>Rc</code>: số đếm không về 0
            </td>
            <td>
              Một chiều dùng <code>Weak</code>
            </td>
          </tr>
        </tbody>
      </table>

      <h2>Đọc số liệu bộ nhớ</h2>
      <ul>
        <li>
          <b>RSS</b>: RAM thật tiến trình đang chiếm. Đây là thứ gần nhất với cái mà container bị tính.
        </li>
        <li>
          <b>heapTotal / heapUsed</b>: vùng V8 đã xin / đang dùng cho object JS.
        </li>
        <li>
          <b>external / arrayBuffers</b>: bộ nhớ ngoài heap V8 (Buffer). Leak Buffer không làm tăng heapUsed.
        </li>
        <li>
          <b>cgroup</b>: <code>memory.current</code> gồm cả page cache của file mà container đọc ghi; kernel thu hồi phần cache trước khi OOM kill. Metric <code>working_set</code> thường
          trừ inactive file cache để ước lượng phần khó thu hồi; OOM của cgroup vẫn do kernel và <code>memory.max</code> quyết định.
        </li>
        <li>
          RSS không giảm ngay sau khi GC dọn: allocator thường giữ lại bộ nhớ để dùng tiếp. Đáy của heapUsed sau GC mới là thước đo leak.
        </li>
      </ul>

      <h2>OOMKilled và heap out of memory</h2>
      <table>
        <thead>
          <tr>
            <th>Hiện tượng</th>
            <th>Nguyên nhân</th>
            <th>Mã thoát / dấu vết</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Pod OOMKilled</td>
            <td>Bộ nhớ cgroup chạm limit, kernel OOM killer gửi SIGKILL</td>
            <td>
              137; <code>memory.events</code> oom_kill tăng; <code>dmesg</code>; không có log từ app
            </td>
          </tr>
          <tr>
            <td>JavaScript heap out of memory</td>
            <td>V8 chạm --max-old-space-size</td>
            <td>134 (abort); log FATAL ERROR kèm stack của GC</td>
          </tr>
          <tr>
            <td>java.lang.OutOfMemoryError</td>
            <td>Chạm -Xmx (hoặc metaspace, direct memory)</td>
            <td>
              Exception; bật <code>-XX:+HeapDumpOnOutOfMemoryError</code>
            </td>
          </tr>
          <tr>
            <td>System.OutOfMemoryException (.NET)</td>
            <td>Chạm GCHeapHardLimit (mặc định tự tính theo limit của container)</td>
            <td>
              Exception; <code>dotnet-dump collect</code> để phân tích
            </td>
          </tr>
          <tr>
            <td>
              Go: <code>fatal error: runtime: out of memory</code>
            </td>
            <td>
              Hết RAM thật; <code>GOMEMLIMIT</code> chỉ là giới hạn mềm
            </td>
            <td>Thường bị OOMKilled trước; xem heap profile qua pprof</td>
          </tr>
        </tbody>
      </table>
      <p>
        Mã 137 và cơ chế SIGKILL: bài <a href="#/lesson/fork-exec-signals">fork, exec &amp; signal</a>. Giới hạn bộ nhớ của container:{' '}
        <a href="#/lesson/docker-container">Docker container</a>.
      </p>

      <h2>Quy trình tìm leak</h2>
      <ol>
        <li>Xác nhận là leak: đáy sau GC tăng đều theo thời gian hoặc theo số request, không chững lại khi tải ổn định.</li>
        <li>Tái hiện: một bài tải lặp lại đúng endpoint nghi ngờ (thường là thứ mới deploy).</li>
        <li>Snapshot A sau warmup → N request → (ép GC) → snapshot B. Comparison, sắp theo # Delta hoặc Size Delta.</li>
        <li>Chọn object tăng tỉ lệ với N, xem Retainers để tìm mắt xích sống lâu.</li>
        <li>Sửa, chạy lại bài tải, xác nhận đáy phẳng.</li>
      </ol>
      <p>
        Trong DevTools còn có <b>Allocation instrumentation on timeline</b>: ghi lại object được cấp phát theo thời gian, thanh nào vẫn xanh (chưa được
        thu hồi) sau khi tải dừng là ứng viên. Với Java: <code>jcmd &lt;pid&gt; GC.heap_dump</code> rồi mở bằng Eclipse MAT (Dominator tree, Leak
        Suspects). Go: <code>go tool pprof -diff_base</code> trên hai heap profile (<code>inuse_space</code>). .NET:{' '}
        <code>dotnet-gcdump</code> hoặc <code>dotnet-dump analyze</code> (<code>dumpheap -stat</code>, <code>gcroot</code>). Rust: heaptrack, bytehound. Xem thêm <a href="#/lesson/profiling">Profiling</a>.
      </p>

      <h2>Góc senior</h2>
      <ul>
        <li>
          <b>Mọi cấu trúc dữ liệu sống lâu đều cần một câu trả lời cho "cái gì làm nó nhỏ lại?"</b>. Khi review code, tìm Map/array/Set ở cấp module, mọi{' '}
          <code>on(</code>, mọi <code>setInterval(</code>.
        </li>
        <li>
          <b>Cache trong process nhân theo số instance</b>: 20 pod × 300 MB cache = 6 GB, mỗi pod một bản khác nhau. Cân nhắc cache dùng chung (Redis)
          hoặc trần nhỏ.
        </li>
        <li>
          <b>Đặt limit và request bộ nhớ có chủ đích</b>: heap V8 / JVM khoảng 70–80% limit container, phần còn lại cho native, stack, JIT. Theo dõi
          restart với lý do OOMKilled như một chỉ số SLO.
        </li>
        <li>
          <b>Không phải tăng bộ nhớ nào cũng là leak</b>: cache ấm lên, JIT, pool kết nối, fragmentation của allocator (glibc malloc nhiều arena; một số
          đội chuyển sang jemalloc). Leak là tăng <i>không giới hạn</i>.
        </li>
        <li>Chụp heap snapshot trên production có giá: tiến trình dừng, bộ nhớ có thể tăng gấp đôi. Rút instance khỏi load balancer trước.</li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Tăng memory limit hoặc restart định kỳ thay vì tìm nguyên nhân.</li>
        <li>Chỉ nhìn heapUsed, bỏ qua RSS và external (leak Buffer, native).</li>
        <li>Chụp một snapshot rồi cố đọc, thay vì so sánh hai snapshot.</li>
        <li>
          <code>setMaxListeners(0)</code> để tắt cảnh báo MaxListenersExceededWarning.
        </li>
        <li>
          Dùng <code>WeakMap</code> sai chỗ: key là chuỗi/số thì không dùng được; WeakMap chỉ có ích khi vòng đời dữ liệu gắn với một object.
        </li>
        <li>
          Không đặt <code>--max-old-space-size</code> nên V8 tưởng có nhiều RAM hơn container cho phép (Node bản cũ).
        </li>
      </ul>

      <h2>Câu hỏi phỏng vấn</h2>
      <ol>
        <li>
          <b>Stack và heap khác nhau thế nào? Cái gì có thể leak?</b> Stack tự gỡ theo hàm; heap giữ object tới khi không còn tham chiếu.
        </li>
        <li>
          <b>Ngôn ngữ có GC vẫn bị memory leak được không?</b> Có: tham chiếu không cần thiết từ GC root (cache, listener, timer, closure).
        </li>
        <li>
          <b>Pod bị OOMKilled liên tục, điều tra thế nào?</b> Xác nhận xu hướng bộ nhớ, phân biệt heap và RSS, heap snapshot diff, retainers.
        </li>
        <li>
          <b>Shallow size và retained size?</b> Kích thước riêng object vs tổng bộ nhớ được giải phóng nếu object biến mất.
        </li>
        <li>
          <b>WeakMap dùng khi nào?</b> Gắn dữ liệu phụ vào object mà không kéo dài vòng đời của object đó.
        </li>
      </ol>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Từ ngoài tiến trình
ps -o pid,rss,vsz,cmd -p <pid>              # RSS theo KB
top -p <pid>                                # cột RES
grep -E 'VmRSS|VmHWM' /proc/<pid>/status    # RSS hiện tại và đỉnh
cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/memory.current
grep oom_kill /sys/fs/cgroup/memory.events
dmesg -T | grep -i -E 'oom|killed process'
kubectl describe pod <pod> | grep -A4 'Last State'

# Node.js
node --inspect server.js                    # chrome://inspect → Memory → Heap snapshot
node --heapsnapshot-signal=SIGUSR2 server.js && kill -USR2 <pid>
node -e "require('v8').writeHeapSnapshot()" # hoặc gọi trong code (endpoint admin)
node --max-old-space-size=384 --heapsnapshot-near-heap-limit=1 server.js
node --trace-gc server.js                   # mỗi lần GC: thời gian, heap trước/sau

# Java
jcmd <pid> GC.heap_info
jcmd <pid> GC.heap_dump /tmp/heap.hprof     # mở bằng Eclipse MAT
jmap -histo:live <pid> | head -20           # đếm object theo class

# Go (import _ "net/http/pprof")
curl -s localhost:6060/debug/pprof/heap > heapB.pb.gz
go tool pprof -diff_base=heapA.pb.gz -top heapB.pb.gz
curl -s 'localhost:6060/debug/pprof/goroutine?debug=1' | head   # goroutine treo

# .NET
dotnet-counters monitor -p <pid> --counters System.Runtime
dotnet-gcdump collect -p <pid>

# Rust (không có GC): theo dõi cấp phát
heaptrack ./server && heaptrack_print heaptrack.server.*.zst | head -40`}</code>
      </pre>
      <p>
        Nền tảng: <a href="#/lesson/virtual-memory">Bộ nhớ ảo</a> (RSS, trang, swap), <a href="#/lesson/event-loop">Event loop &amp; epoll</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'memory-leak',
  section: 'os',
  order: 213,
  level: 'Middle',
  title: 'Stack, heap & memory leak trong service',
  short: 'Memory leak',
  summary: 'Biến nằm ở đâu, vì sao bộ nhớ của service tăng dần tới khi bị OOM kill, và tìm leak bằng heap snapshot.',
  code: [
    { name: 'leak', lang: 'go', source: '', variants: LEAK, caption: 'Ba kiểu leak trong một handler' },
    { name: 'fix', lang: 'go', source: '', variants: FIX, caption: 'Bản sửa: cache có trần, gỡ listener, dọn timer' },
    { name: 'debug.sh', lang: 'shell', source: DEBUG_SH, caption: 'Điều tra: cgroup, kubectl, heap snapshot' },
  ],
  inputs: [
    {
      key: 'leak',
      label: 'Loại leak',
      type: 'select',
      options: [
        { value: 'cache', label: 'Map cache không giới hạn' },
        { value: 'listener', label: 'Event listener không gỡ' },
        { value: 'closure', label: 'Closure + timer giữ buffer' },
      ],
    },
    { key: 'fixed', label: 'Đã sửa', type: 'toggle', hint: 'Dùng bản fix' },
  ],
  defaults: { leak: 'cache', fixed: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Stack / heapUsed' },
    { tone: 'kernel', label: 'Object sống / RSS' },
    { tone: 'dns', label: 'GC roots' },
    { tone: 'danger', label: 'Bị giữ không cần thiết / OOM' },
    { tone: 'muted', label: 'Rác (chờ GC)' },
  ],
};

export default lesson;
