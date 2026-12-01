import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Pill, Slots, Stage, Wire, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface QItem {
  id: string;
  text: string;
  tone: Tone;
}
interface Io {
  id: string;
  text: string;
  tone: Tone;
  s: number;
  e: number;
  err?: boolean;
}
interface Bar {
  lane: number;
  s: number;
  e: number;
  tone: Tone;
  text?: string;
  dash?: boolean;
}
interface S {
  t: number;
  tmax: number;
  title: string;
  stack: string[];
  thread: { text: string; tone: Tone };
  micro: QItem[];
  macro: QItem[];
  io: Io[];
  lanes: { label: string; tone: Tone }[];
  bars: Bar[];
  /** Kịch bản vòng lặp: trạng thái từng sản phẩm 0 chưa gọi, 1 đang bay, 2 xong. */
  grid: number[] | null;
  pills: { text: string; tone: Tone }[];
}

const DB = 50;
const API = 80;
const CACHE = 10;

/* ---------------- Code ---------------- */

const DASH: CodeFile['variants'] = {
  go: {
    file: 'dashboard.go',
    source: `// dashboard.go: goroutine viết tuần tự, runtime nhả thread khi chờ I/O
func loadSeq(ctx context.Context, uid string) (*Dash, error) { «seqFn»
	orders, err := repo.Orders(ctx, uid) // 50 ms: goroutine ngủ, thread làm việc khác «seqDb»
	if err != nil { return nil, err }
	offers, err := partner.Offers(ctx, uid) // 80 ms «seqApi»
	if err != nil { return nil, err }
	badge, _ := rdb.Get(ctx, "badge:"+uid).Result() // 10 ms «seqCache»
	return &Dash{orders, offers, badge}, nil «seqRet»
}

func loadPar(ctx context.Context, uid string) (*Dash, error) { «parFn»
	var d Dash
	g, ctx := errgroup.WithContext(ctx) // lỗi đầu tiên huỷ ctx của các việc còn lại «all»
	g.Go(func() (err error) { d.Orders, err = repo.Orders(ctx, uid); return }) «startDb»
	g.Go(func() (err error) { d.Offers, err = partner.Offers(ctx, uid); return }) «startApi»
	g.Go(func() error { d.Badge, _ = rdb.Get(ctx, "badge:"+uid).Result(); return nil }) «startCache»
	if err := g.Wait(); err != nil { return nil, err } // chờ cái chậm nhất «all»
	return &d, nil «parRet»
}

func dashboard(w http.ResponseWriter, r *http.Request) { «handler»
	d, err := loadPar(r.Context(), userID(r)) «handler»
	if err != nil { http.Error(w, "upstream", http.StatusBadGateway); return }
	json.NewEncoder(w).Encode(d) «respond»
}
`,
  },
  node: {
    file: 'dashboard.ts',
    source: `// dashboard.ts: Express + pg + ioredis
// (1) Tuần tự: 50 + 80 + 10 = 140 ms
async function loadSeq(uid: string) { «seqFn»
  const orders = await db.query(ORDERS_SQL, [uid]); // 50 ms «seqDb»
  const offers = await partner.getOffers(uid);      // 80 ms «seqApi»
  const badge = await redis.get(\`badge:\${uid}\`);    // 10 ms «seqCache»
  return { orders: orders.rows, offers, badge }; «seqRet»
}

// (2) Song song: max(50, 80, 10) = 80 ms
async function loadPar(uid: string) { «parFn»
  const [orders, offers, badge] = await Promise.all([ «all»
    db.query(ORDERS_SQL, [uid]),     // Promise bắt đầu chạy ngay khi tạo «startDb»
    partner.getOffers(uid), «startApi»
    redis.get(\`badge:\${uid}\`), «startCache»
  ]); «all»
  return { orders: orders.rows, offers, badge }; «parRet»
}

app.get("/dashboard", async (req, res) => { «handler»
  res.json(await loadPar(req.user.id)); «respond»
});
`,
  },
  java: {
    file: 'DashboardService.java',
    source: `// DashboardService.java: Spring Boot 3.2+, spring.threads.virtual.enabled=true
Dash loadSeq(String uid) { «seqFn»
    var orders = repo.orders(uid);    // 50 ms: virtual thread "đậu", carrier thread rảnh «seqDb»
    var offers = partner.offers(uid); // 80 ms «seqApi»
    var badge = redis.opsForValue().get("badge:" + uid); // 10 ms «seqCache»
    return new Dash(orders, offers, badge); «seqRet»
}

Dash loadPar(String uid) { «parFn»
    var o = CompletableFuture.supplyAsync(() -> repo.orders(uid), vexec); «startDb»
    var f = CompletableFuture.supplyAsync(() -> partner.offers(uid), vexec); «startApi»
    var b = CompletableFuture.supplyAsync(() -> redis.opsForValue().get("badge:" + uid), vexec); «startCache»
    CompletableFuture.allOf(o, f, b).join(); // chờ cái chậm nhất «all»
    return new Dash(o.join(), f.join(), b.join()); «parRet»
}

// vexec = Executors.newVirtualThreadPerTaskExecutor()
@GetMapping("/dashboard") «handler»
Dash dashboard(@AuthenticationPrincipal AppUser u) { «handler»
    return loadPar(u.id()); // Jackson ghi JSON «respond»
}
`,
  },
  csharp: {
    file: 'Dashboard.cs',
    source: `// Dashboard.cs: ASP.NET Core minimal API
async Task<Dash> LoadSeq(string uid) «seqFn»
{
    var orders = await repo.OrdersAsync(uid);   // 50 ms: thread trả về ThreadPool «seqDb»
    var offers = await partner.OffersAsync(uid); // 80 ms «seqApi»
    var badge = await redis.StringGetAsync($"badge:{uid}"); // 10 ms «seqCache»
    return new Dash(orders, offers, badge); «seqRet»
}

async Task<Dash> LoadPar(string uid) «parFn»
{
    var o = repo.OrdersAsync(uid);  // Task "nóng": đã chạy ngay khi gọi «startDb»
    var f = partner.OffersAsync(uid); «startApi»
    var b = redis.StringGetAsync($"badge:{uid}"); «startCache»
    await Task.WhenAll(o, f, b);    // chờ cái chậm nhất «all»
    return new Dash(o.Result, f.Result, b.Result); // đã xong nên .Result không chặn «parRet»
}

app.MapGet("/dashboard", async (ClaimsPrincipal u) => «handler»
    Results.Ok(await LoadPar(u.FindFirstValue("sub")!))); «respond»
`,
  },
  rust: {
    file: 'dashboard.rs',
    source: `// dashboard.rs: axum + tokio + sqlx + redis
async fn load_seq(st: &AppState, uid: &str) -> anyhow::Result<Dash> { «seqFn»
    let orders = st.repo.orders(uid).await?;    // 50 ms: task nhả worker thread «seqDb»
    let offers = st.partner.offers(uid).await?; // 80 ms «seqApi»
    let badge = st.cache.badge(uid).await?;     // 10 ms «seqCache»
    Ok(Dash { orders, offers, badge }) «seqRet»
}

async fn load_par(st: &AppState, uid: &str) -> anyhow::Result<Dash> { «parFn»
    let (orders, offers, badge) = tokio::try_join!( «all»
        st.repo.orders(uid),    // future lười: chỉ chạy khi được poll «startDb»
        st.partner.offers(uid), «startApi»
        st.cache.badge(uid), «startCache»
    )?; // poll cả 3 xen kẽ trong cùng một task «all»
    Ok(Dash { orders, offers, badge }) «parRet»
}

async fn dashboard(State(st): State<AppState>, user: User) -> Result<Json<Dash>, AppError> { «handler»
    Ok(Json(load_par(&st, &user.id).await?)) «respond»
}
`,
  },
};

const PIT: CodeFile['variants'] = {
  go: {
    file: 'pitfalls.go',
    source: `// pitfalls.go: ba lỗi hay gặp, phiên bản Go
// (3) Vòng lặp tuần tự: N sản phẩm × 80 ms
for _, p := range products { «loopNaive»
	if p.Price, err = partner.Price(ctx, p.SKU); err != nil { return err } «loopNaive»
} «loopNaive»
// Sửa: errgroup giới hạn tối đa LIMIT goroutine chạy cùng lúc
g, ctx := errgroup.WithContext(ctx) «limit»
g.SetLimit(LIMIT) «limit»
for _, p := range products { «limitRun»
	g.Go(func() (err error) { p.Price, err = partner.Price(ctx, p.SKU); return }) «limitRun»
} «limitRun»
err = g.Wait() «limitRun»

// (4) "Quên await" kiểu Go: bắn goroutine rồi bỏ mặc
func checkout(w http.ResponseWriter, r *http.Request) { «noAwait»
	if err := orders.Save(r.Context(), o); err != nil { fail(w, err); return } // 30 ms «noAwait»
	go audit.Save(r.Context(), o) // lỗi bị bỏ; ctx bị huỷ ngay khi handler return «forgot»
	w.WriteHeader(http.StatusOK) «earlyRet»
} // Sửa: if err := audit.Save(ctx, o); err != nil {...}, hoặc ghi outbox «fixAwait»

// (5) Việc CPU nặng: Go preempt được, nhưng mỗi việc chiếm trọn một P
func importRows(w http.ResponseWriter, r *http.Request) { «cpuHandler»
	var rows []Row
	err := json.Unmarshal(body, &rows) // 50 MB: ~300 ms CPU liền «block»
	// Sửa: cpuSem <- struct{}{}; defer func() { <-cpuSem }() // giới hạn việc nặng «offload»
	writeJSON(w, len(rows), err) «cpuHandler»
}
`,
  },
  node: {
    file: 'pitfalls.ts',
    source: `// pitfalls.ts: ba lỗi hay gặp (Express + p-limit + piscina)
// (3) await trong vòng lặp: N sản phẩm × 80 ms
for (const p of products) { «loopNaive»
  p.price = await partner.price(p.sku); // xong cái này mới gọi cái sau «loopNaive»
} «loopNaive»
// Sửa: song song nhưng tối đa LIMIT request cùng lúc
const limit = pLimit(LIMIT); «limit»
await Promise.all(products.map((p) => limit(async () => { «limitRun»
  p.price = await partner.price(p.sku); «limitRun»
}))); «limitRun»

// (4) Quên await: trả lời trước khi ghi xong
async function checkout(order: Order) { «noAwait»
  await orders.save(order); // 30 ms «noAwait»
  audit.save(order); // Promise lơ lửng: lỗi thành unhandledRejection «forgot»
  return { ok: true }; «earlyRet»
} // Sửa: await audit.save(order), hoặc ghi outbox trong cùng transaction «fixAwait»

// (5) Việc CPU đồng bộ chặn cả event loop
app.post("/import", async (req, res) => { «cpuHandler»
  const rows = JSON.parse(req.body); // 50 MB: ~300 ms không nhả thread «block»
  // Sửa: const rows = await pool.run(req.body); // piscina → worker thread «offload»
  res.json({ imported: rows.length }); «cpuHandler»
});
`,
  },
  java: {
    file: 'Pitfalls.java',
    source: `// Pitfalls.java: Spring Boot 3, virtual threads bật
// (3) Vòng lặp tuần tự: N sản phẩm × 80 ms
for (var p : products) «loopNaive»
    p.setPrice(partner.price(p.sku())); // chờ xong mới sang cái sau «loopNaive»
// Sửa: mỗi sản phẩm một virtual thread, Semaphore giữ tối đa LIMIT cùng lúc
var limit = new Semaphore(LIMIT); «limit»
try (var ex = Executors.newVirtualThreadPerTaskExecutor()) { «limitRun»
    var fs = products.stream().map(p -> ex.submit(() -> { «limitRun»
        limit.acquire(); «limitRun»
        try { p.setPrice(partner.price(p.sku())); return p; } finally { limit.release(); } «limitRun»
    })).toList(); «limitRun»
    for (var f : fs) f.get(); // ném lỗi nếu có sản phẩm hỏng «limitRun»
}

// (4) "Quên await": future không ai đọc
void checkout(Order o) { «noAwait»
    orders.save(o); // 30 ms «noAwait»
    CompletableFuture.runAsync(() -> audit.save(o)); // lỗi nằm im trong future «forgot»
} // trả 200 ngay «earlyRet»
// Sửa: gọi audit.save(o) thẳng (virtual thread rẻ), hoặc ghi outbox «fixAwait»

// (5) Việc CPU nặng trên virtual thread: không bị chia lượt, giữ carrier thread
@PostMapping("/import") int importRows(@RequestBody byte[] body) throws IOException { «cpuHandler»
    var rows = mapper.readValue(body, Row[].class); // 50 MB: ~300 ms CPU liền «block»
    // Sửa: supplyAsync(() -> parse(body), cpuPool).join() với cpuPool cỡ số lõi «offload»
    return rows.length; «cpuHandler»
}
`,
  },
  csharp: {
    file: 'Pitfalls.cs',
    source: `// Pitfalls.cs: ASP.NET Core
// (3) Vòng lặp tuần tự: N sản phẩm × 80 ms
foreach (var p in products) «loopNaive»
    p.Price = await partner.PriceAsync(p.Sku); // chờ xong mới sang cái sau «loopNaive»
// Sửa: song song, tối đa LIMIT cùng lúc
var opts = new ParallelOptions { MaxDegreeOfParallelism = LIMIT }; «limit»
await Parallel.ForEachAsync(products, opts, async (p, ct) => «limitRun»
    { p.Price = await partner.PriceAsync(p.Sku, ct); }); «limitRun»

// (4) Quên await: cảnh báo CS4014, lỗi bị nuốt
async Task<IResult> Checkout(Order o) «noAwait»
{
    await orders.SaveAsync(o); // 30 ms «noAwait»
    audit.SaveAsync(o); // Task bị bỏ rơi: exception không ai quan sát «forgot»
    return Results.Ok(); «earlyRet»
} // Sửa: await audit.SaveAsync(o), hoặc ghi outbox «fixAwait»

// (5) Việc CPU đồng bộ giữ chặt một thread của ThreadPool
app.MapPost("/import", async (HttpRequest req) => «cpuHandler»
{
    var json = await new StreamReader(req.Body).ReadToEndAsync(); // chuỗi 50 MB
    var rows = JsonSerializer.Deserialize<Row[]>(json)!; // ~300 ms CPU liền «block»
    // Sửa: await cpuGate.WaitAsync() để giới hạn số việc nặng chạy cùng lúc «offload»
    return Results.Ok(rows.Length); «cpuHandler»
});
`,
  },
  rust: {
    file: 'pitfalls.rs',
    source: `// pitfalls.rs: tokio + futures
// (3) Vòng lặp tuần tự: N sản phẩm × 80 ms
for p in products.iter_mut() { «loopNaive»
    p.price = partner.price(&p.sku).await?; // chờ xong mới sang cái sau «loopNaive»
} «loopNaive»
// Sửa: stream giữ tối đa LIMIT future chạy cùng lúc
let prices: Vec<Price> = stream::iter(products.iter()) «limit»
    .map(|p| partner.price(&p.sku)) «limitRun»
    .buffered(LIMIT) // giữ thứ tự; buffer_unordered nếu không cần «limit,limitRun»
    .try_collect().await?; «limitRun»

// (4) Quên .await: future lười nên KHÔNG BAO GIỜ chạy
async fn checkout(st: &AppState, o: &Order) -> Result<(), AppError> { «noAwait»
    st.orders.save(o).await?; // 30 ms «noAwait»
    st.audit.save(o); // warning: unused future; câu INSERT không được gửi «forgot»
    Ok(()) «earlyRet»
} // Sửa: st.audit.save(o).await?, hoặc ghi outbox «fixAwait»

// (5) Việc CPU nặng trong async fn: chặn worker thread của tokio
async fn import(body: Bytes) -> Result<Json<usize>, AppError> { «cpuHandler»
    let rows: Vec<Row> = serde_json::from_slice(&body)?; // ~300 ms không có .await «block»
    // Sửa: tokio::task::spawn_blocking(move || parse(&body)).await?? «offload»
    Ok(Json(rows.len())) «cpuHandler»
}
`,
  },
};

const MACHINE = `// Trình biên dịch "cắt" loadSeq tại mỗi await (giả mã)
function loadSeq(uid) {
  const sm = { pc: 0, uid }          // khung hàm sống trên heap, không trên stack
  return new Promise((resolve) => step(sm, resolve))
}
function step(sm, resolve, v) {      // mỗi lần gọi = chạy MỘT khúc rồi return
  switch (sm.pc) {
    case 0: sm.pc = 1
      db.query(SQL, [sm.uid]).then((v) => step(sm, resolve, v)); return   // nhả thread
    case 1: sm.orders = v; sm.pc = 2
      partner.getOffers(sm.uid).then((v) => step(sm, resolve, v)); return
    case 2: sm.offers = v; sm.pc = 3
      redis.get("badge:" + sm.uid).then((v) => step(sm, resolve, v)); return
    case 3: sm.badge = v
      resolve({ orders: sm.orders, offers: sm.offers, badge: sm.badge })
  }
}
// Promise xong → callback của .then được xếp vào MICROTASK queue.
// C#: struct IAsyncStateMachine · Rust: enum Future · V8: khung hàm lưu trên heap.
`;

/* ---------------- Dựng các bước ---------------- */

const RUN: S['thread'] = { text: 'đang chạy JS', tone: 'app' };
const FREE: S['thread'] = { text: 'rảnh: stack trống', tone: 'ok' };

function init(title: string, lanes: S['lanes'], tmax: number): S {
  return {
    t: 0,
    tmax,
    title,
    stack: [],
    thread: { text: 'rảnh, chờ việc', tone: 'muted' },
    micro: [],
    macro: [],
    io: [],
    lanes,
    bars: [],
    grid: null,
    pills: [],
  };
}

type R = ReturnType<typeof recorder<S>>;

function build(inputs: Record<string, unknown>) {
  const scn = String(inputs.scenario ?? 'seq');
  if (scn === 'par') return buildPar();
  if (scn === 'loop') return buildLoop(Number(inputs.items ?? 30), String(inputs.limit ?? '5'));
  if (scn === 'noawait') return buildNoAwait();
  if (scn === 'cpu') return buildCpu();
  return buildSeq();
}

const DASH_LANES: S['lanes'] = [
  { label: 'Thread JS', tone: 'app' },
  { label: 'PostgreSQL', tone: 'dns' },
  { label: 'API đối tác', tone: 'net' },
  { label: 'Redis', tone: 'hw' },
];

/** Hai bước mở đầu chung của kịch bản tuần tự / song song. */
function intro(r: R, kind: 'seq' | 'par') {
  const s = r.state;
  r.step({
    title: 'GET /dashboard cần 3 nguồn dữ liệu',
    note: (
      <>
        <p>
          Trang dashboard của người dùng cần: đơn hàng gần đây từ <b>PostgreSQL</b> (50 ms), ưu đãi từ <b>API đối tác</b> (80 ms) và số
          thông báo từ <b>Redis</b> (10 ms). Ba nguồn này độc lập: không cái nào cần kết quả của cái kia.
        </p>
        <p>
          Phần lớn thời gian của request là <b>chờ</b> mạng, CPU chỉ bận vài trăm micro giây. Câu hỏi của bài: viết bằng async/await thì
          request mất bao lâu, và trong lúc chờ thì thread đang làm gì? Kịch bản này: {kind === 'seq' ? <b>await lần lượt từng cái</b> : <b>bắt đầu cả ba rồi mới chờ</b>}.
        </p>
      </>
    ),
    code: 'dashboard:@handler',
    log: log.app(`kịch bản: ${kind === 'seq' ? 'await tuần tự' : 'Promise.all song song'}`),
  });

  s.macro = [{ id: 'req1', text: 'req #1', tone: 'kernel' }];
  r.step({
    title: 'Request tới: callback vào hàng đợi macrotask',
    note: (
      <>
        <p>
          Kernel báo socket có dữ liệu (cơ chế epoll ở bài <a href="#/lesson/event-loop">Event loop & epoll</a>), libuv đọc và parse HTTP, rồi
          xếp "gọi handler cho req #1" vào <b>hàng đợi macrotask</b>. Macrotask là việc event loop lấy ra từng cái một: callback I/O,
          timer, request mới.
        </p>
        <p>
          Node.js chạy JavaScript trên <b>một thread duy nhất</b>. Thread đó chỉ làm được một việc tại một thời điểm: lấy một việc khỏi
          hàng đợi, chạy tới khi call stack trống, rồi lấy việc tiếp theo.
        </p>
      </>
    ),
    code: 'dashboard:@handler',
    log: log.net('GET /dashboard uid=42'),
  });

  s.macro = [];
  s.stack = ['handler(req, res)', kind === 'seq' ? 'loadSeq("42")' : 'loadPar("42")'];
  s.thread = RUN;
  s.bars.push({ lane: 0, s: 0, e: 1, tone: 'app' });
  r.step({
    title: `Handler lên call stack, gọi ${kind === 'seq' ? 'loadSeq' : 'loadPar'}()`,
    note: (
      <p>
        Event loop lấy req #1, gọi handler. Handler gọi <code>{kind === 'seq' ? 'loadSeq' : 'loadPar'}(uid)</code>, một{' '}
        <code>async function</code>. Gọi hàm async giống hệt gọi hàm thường: nó lên call stack và chạy <b>đồng bộ</b> từ dòng đầu tiên cho
        tới khi gặp <code>await</code> đầu tiên. Không có thread mới nào được tạo ra.
      </p>
    ),
    code: `dashboard:@handler,@${kind === 'seq' ? 'seqFn' : 'parFn'}`,
  });
}

/* ---------- (1) Tuần tự ---------- */
function buildSeq() {
  const r = recorder<S>(init('GET /dashboard · await tuần tự', DASH_LANES, 160));
  const s = r.state;
  intro(r, 'seq');

  s.stack.push('db.query(ORDERS_SQL)');
  s.io = [{ id: 'db', text: 'DB SELECT orders', tone: 'dns', s: 0, e: DB }];
  s.bars.push({ lane: 1, s: 0, e: DB, tone: 'dns', text: 'SELECT orders' });
  r.step({
    title: 'db.query(): gửi SQL đi, nhận ngay một Promise',
    note: (
      <>
        <p>
          Driver <code>pg</code> ghi câu SQL vào socket TCP tới PostgreSQL (một lời gọi <code>write</code>, vài micro giây) rồi{' '}
          <b>trả về ngay</b> một <b>Promise</b> ở trạng thái <i>pending</i>. Promise là "phiếu hẹn": kết quả chưa có, khi có sẽ báo.
        </p>
        <p>
          Câu SQL giờ nằm ở phía PostgreSQL. Việc chờ 50 ms do kernel và libuv giữ (ô <b>Đang chờ I/O</b>), không tốn thread nào.
        </p>
      </>
    ),
    code: 'dashboard:@seqDb',
    log: log.os('write(fd=21, "SELECT … FROM orders") = 118'),
  });

  s.stack = [];
  s.thread = FREE;
  r.step({
    title: 'await: cắt hàm, nhả thread',
    note: (
      <>
        <p>
          <code>await</code> thấy Promise còn pending nên: (1) ghi nhớ "đang dừng ở await số 1" cùng các biến cục bộ vào một đối tượng trên
          heap, (2) đăng ký "khi Promise xong thì chạy tiếp từ đây", (3) <b>return</b>. <code>loadSeq</code> trả cho handler một Promise
          pending; handler cũng đang <code>await</code> nên cũng return.
        </p>
        <p>
          Call stack trống: thread JS được tự do. Đây là ý chính của bài: <b>await không chặn thread, nó cắt hàm thành nhiều khúc</b>. Hàm
          "đang chạy" lúc này chỉ còn là một đối tượng nằm trên heap, chờ được gọi lại.
        </p>
      </>
    ),
    code: 'machine:8-9',
    log: log.app('loadSeq: tạm dừng ở await #1'),
  });

  r.step({
    title: 'Bên dưới await là một máy trạng thái',
    note: (
      <>
        <p>
          Xem file <b>machine</b>: trình biên dịch (hoặc engine V8) biến <code>loadSeq</code> thành hàm <code>step</code> có biến{' '}
          <code>pc</code> ghi "đang ở khúc nào". Mỗi lần được gọi, <code>step</code> chạy đúng một khúc tới await kế tiếp, đăng ký{' '}
          <code>.then</code> rồi return. Ba await chia hàm thành <b>bốn khúc</b>.
        </p>
        <p>
          Vì biến cục bộ như <code>orders</code> phải sống qua nhiều lần return, chúng nằm trong <code>sm</code> trên heap chứ không trên stack.
          Một request đang chờ chỉ tốn vài trăm byte heap, nên một process giữ được hàng chục nghìn request đang dở.
        </p>
      </>
    ),
    code: 'machine:2-17',
  });

  s.t = 25;
  s.thread = { text: 'rảnh: ngủ trong epoll_wait', tone: 'ok' };
  s.bars.push({ lane: 0, s: 12, e: 13, tone: 'muted' }, { lane: 0, s: 25, e: 26, tone: 'muted' });
  r.step({
    title: '0–50 ms: thread phục vụ request khác',
    note: (
      <>
        <p>
          Trong 50 ms chờ DB, event loop không ngồi không: lúc t=12 và t=25 nó xử lý hai request <code>GET /health</code> khác (vạch xám
          trên làn Thread JS), lúc rảnh thì ngủ trong <code>epoll_wait</code>.
        </p>
        <p>
          So với mô hình <b>chặn</b> (thread-per-request kiểu Java Servlet cổ điển): một thread bị giữ suốt 140 ms chỉ để chờ, 1.000 request
          đồng thời cần 1.000 thread, mỗi thread ~1 MB stack ảo. Xem <a href="#/lesson/thread-pool">Thread pool</a> và{' '}
          <a href="#/lesson/io-models">các mô hình I/O</a>.
        </p>
      </>
    ),
    code: 'machine:8-9',
    log: [log.net('GET /health 200 0.4ms'), log.net('GET /health 200 0.3ms')],
  });

  s.t = DB;
  s.stack = ['pg: onData(socket 21)'];
  s.thread = RUN;
  s.micro = [{ id: 'k1', text: 'tiếp loadSeq', tone: 'app' }];
  s.macro = [{ id: 'tm', text: 'timer 50ms', tone: 'kernel' }];
  s.bars.push({ lane: 0, s: DB, e: DB + 1, tone: 'dns' });
  r.step({
    title: 't = 50: DB trả kết quả, phần còn lại vào microtask',
    note: (
      <>
        <p>
          epoll báo socket DB đọc được. Callback của driver <code>pg</code> (một macrotask) parse 3 dòng kết quả rồi gọi{' '}
          <code>resolve(rows)</code>. Đúng lúc đó một <code>setTimeout(…, 50)</code> cũng hết hạn và chờ trong hàng macrotask.
        </p>
        <p>
          <code>resolve</code> <b>không</b> chạy tiếp <code>loadSeq</code> ngay. Nó xếp "khúc 2 của loadSeq" vào <b>hàng đợi microtask</b>.
          Microtask là việc phải làm ngay sau khi đoạn JS hiện tại chạy xong: callback của Promise, <code>queueMicrotask</code>.
        </p>
      </>
    ),
    code: 'machine:18',
    log: [log.os('epoll_wait → fd 21 EPOLLIN'), log.app('pg: 3 rows → resolve()')],
  });

  s.stack = ['loadSeq · khúc 2', 'partner.getOffers()'];
  s.micro = [];
  s.io = [
    { id: 'db', text: 'DB SELECT orders', tone: 'dns', s: 0, e: DB },
    { id: 'api', text: 'API getOffers', tone: 'net', s: DB, e: DB + API },
  ];
  s.bars.push({ lane: 2, s: DB, e: DB + API, tone: 'net', text: 'GET /offers' });
  r.step({
    title: 'Microtask chạy trước timer: khúc 2 gọi API đối tác',
    note: (
      <>
        <p>
          Luật của event loop: chạy xong một macrotask thì <b>rút cạn hàng microtask</b> rồi mới lấy macrotask kế tiếp. Vì vậy khúc 2 của{' '}
          <code>loadSeq</code> chạy trước cái timer dù timer hết hạn cùng lúc. Đây là lý do <code>Promise.resolve().then(f)</code> luôn chạy
          trước <code>setTimeout(f, 0)</code>.
        </p>
        <p>
          Khúc 2 nhận <code>orders</code>, gọi <code>partner.getOffers()</code>: gửi HTTP request đi, nhận Promise pending, gặp await thứ hai.
        </p>
      </>
    ),
    code: 'machine:10-11',
    log: log.net('→ GET partner/offers?uid=42'),
  });

  s.t = 90;
  s.stack = [];
  s.thread = FREE;
  s.macro = [];
  s.bars.push({ lane: 0, s: DB + 1, e: DB + 2, tone: 'muted' });
  s.pills = [{ text: 'API có thể đã bắt đầu từ t=0', tone: 'danger' }];
  r.step({
    title: '50–130 ms: chờ 80 ms lẽ ra không cần chờ',
    note: (
      <>
        <p>
          Khúc 2 return, timer được chạy, thread lại rảnh. API đối tác mất 80 ms nữa. Nhìn timeline: hai thanh DB và API{' '}
          <b>nối đuôi nhau</b>, dù offers không hề cần <code>orders</code>.
        </p>
        <p>
          Đó là cái giá của việc viết <code>await</code> từng dòng: mỗi await bắt request chờ xong việc trước mới <b>bắt đầu</b> việc sau.
          Code async nhưng hành vi vẫn tuần tự.
        </p>
      </>
    ),
    code: 'dashboard:@seqApi',
  });

  s.t = DB + API;
  s.stack = ['loadSeq · khúc 3', 'redis.get(badge)'];
  s.thread = RUN;
  s.io = [
    { id: 'db', text: 'DB SELECT orders', tone: 'dns', s: 0, e: DB },
    { id: 'api', text: 'API getOffers', tone: 'net', s: DB, e: DB + API },
    { id: 'cache', text: 'Redis GET badge', tone: 'hw', s: DB + API, e: DB + API + CACHE },
  ];
  s.pills = [];
  s.bars.push({ lane: 0, s: DB + API, e: DB + API + 1, tone: 'net' }, { lane: 3, s: DB + API, e: DB + API + CACHE, tone: 'hw', text: 'GET' });
  r.step({
    title: 't = 130: API xong, khúc 3 gọi Redis',
    note: (
      <p>
        Lặp lại đúng chu trình: callback HTTP (macrotask) → <code>resolve</code> → khúc 3 vào microtask → chạy: nhận <code>offers</code>, gửi{' '}
        <code>GET badge:42</code> tới Redis, await lần ba, return. Mỗi khúc chỉ chiếm thread vài chục micro giây.
      </p>
    ),
    code: 'machine:12-13',
    log: [log.net('← 200 partner/offers (80ms)'), log.net('→ redis GET badge:42')],
  });

  s.t = DB + API + CACHE;
  s.stack = ['loadSeq · khúc 4'];
  s.micro = [{ id: 'k2', text: 'tiếp handler', tone: 'app' }];
  r.step({
    title: 't = 140: Redis xong, loadSeq return',
    note: (
      <p>
        Khúc 4 nhận <code>badge</code>, dựng object kết quả và <code>resolve</code> Promise của chính <code>loadSeq</code>. Handler đang await
        Promise đó, nên "phần sau await của handler" lại vào hàng microtask. Await lồng nhau tạo thành một <b>chuỗi</b> continuation.
      </p>
    ),
    code: 'dashboard:@seqRet',
    log: log.app('loadSeq resolved'),
  });

  s.t = 141;
  s.stack = ['handler · khúc 2', 'res.json(dash)'];
  s.micro = [];
  s.bars.push({ lane: 0, s: 140, e: 141, tone: 'app' });
  s.pills = [{ text: '200 OK sau 141 ms', tone: 'ok' }];
  r.step({
    title: 'Handler chạy tiếp: res.json() → 141 ms',
    note: (
      <p>
        Handler nhận kết quả, serialize JSON và ghi ra socket. Client nhận phản hồi sau khoảng <b>141 ms</b>: 50 + 80 + 10 ms chờ cộng ~1 ms
        CPU.
      </p>
    ),
    code: 'dashboard:@respond',
    log: log.ok('200 GET /dashboard 141ms'),
  });

  s.stack = [];
  s.thread = FREE;
  s.pills = [
    { text: 'chờ: 140 ms', tone: 'danger' },
    { text: 'CPU: ~1 ms', tone: 'app' },
  ];
  r.step({
    title: 'Tổng kết thời gian: 99% là chờ',
    note: (
      <>
        <p>
          Thread JS bận tổng cộng khoảng 1 ms trong 141 ms. Nhờ await, 140 ms còn lại thread phục vụ request khác. Nên async/await{' '}
          <b>tăng throughput</b> của server (một thread chịu được nhiều request).
        </p>
        <p>
          Nhưng async/await <b>không tự làm một request nhanh hơn</b>. Độ trễ của request này vẫn là tổng ba lần chờ, vì ta chờ từng cái một.
        </p>
      </>
    ),
    code: 'dashboard:@seqFn',
  });

  r.step({
    title: 'Go, Java, C#, Rust: viết tuần tự cũng 140 ms',
    note: (
      <>
        <p>
          <b>Go</b> không có await: <code>repo.Orders()</code> trông như hàm chặn, nhưng runtime "đậu" goroutine vào netpoller và cho thread OS
          chạy goroutine khác. <b>Java 21 virtual thread</b> làm y như vậy. <b>C#</b> giống JS: <code>await</code> nhả thread về ThreadPool, phần
          sau chạy tiếp trên một thread bất kỳ của pool.
        </p>
        <p>
          <b>Rust</b> có future <i>lười</i>: <code>repo.orders(uid)</code> chỉ tạo future, chưa gửi gì cả; <code>.await</code> mới bắt đầu poll
          nó. Dù cơ chế khác nhau, cả năm bản viết tuần tự đều mất <b>140 ms</b>: cách viết quyết định độ trễ, không phải ngôn ngữ.
        </p>
      </>
    ),
    code: 'dashboard:@seqFn,@seqDb,@seqApi,@seqCache',
  });

  s.pills = [{ text: 'DB reject → ném lỗi tại đúng dòng await', tone: 'danger' }];
  r.step({
    title: 'Lỗi đi theo chuỗi await',
    note: (
      <>
        <p>
          Nếu PostgreSQL trả lỗi ở t = 50, Promise của <code>db.query</code> bị <b>reject</b>. Khi khúc 2 được gọi lại, thay vì nhận{' '}
          <code>orders</code>, nó nhận exception, ném ra <b>đúng tại dòng await</b>. Một <code>try/catch</code> bọc quanh các await bắt được lỗi
          này như code đồng bộ, dù giữa lúc gửi và lúc lỗi, hàm đã return và thread đã đi làm việc khác.
        </p>
        <p>
          Lỗi lan tiếp: Promise của <code>loadSeq</code> reject, await trong handler ném lỗi, Express 5 (hoặc middleware) trả 500. Chuỗi này
          chỉ nối liền khi <b>mọi tầng đều await</b>. Kịch bản <i>Quên await</i> cho thấy chuyện gì xảy ra khi đứt một mắt xích.
        </p>
      </>
    ),
    code: 'dashboard:@seqDb,@handler',
    log: log.warn('nếu lỗi: Error: connection terminated → 500'),
  });

  s.pills = [{ text: '200 req/s × 0.14 s = 28 request đang dở', tone: 'kernel' }];
  r.step({
    title: 'Một process giữ bao nhiêu request cùng lúc?',
    note: (
      <>
        <p>
          Định luật Little: số request đang dở = tốc độ đến × thời gian mỗi request. Ở 200 req/s và 0.14 s, trung bình có <b>28 request</b>{' '}
          đang treo giữa các await. Với event loop, mỗi cái chỉ là một vài object trên heap, không cần 28 thread.
        </p>
        <p>
          Giảm độ trễ xuống 80 ms thì con số này còn 16: request xong nhanh hơn cũng giải phóng bộ nhớ, kết nối DB và socket sớm hơn.
        </p>
      </>
    ),
    code: 'dashboard:@handler',
  });

  s.pills = [{ text: 'tuần tự: 141 ms', tone: 'danger' }];
  r.step({
    title: 'Tổng kết: await tuần tự',
    note: (
      <>
        <p>
          await = cắt hàm thành khúc, nhả thread trong lúc chờ, chạy tiếp qua microtask. Thread không bị chặn, nhưng các await nối nhau
          cộng dồn độ trễ: 50 + 80 + 10 = 140 ms.
        </p>
        <p>
          Đổi <b>Kịch bản</b> trong tab Thử nghiệm sang <i>Song song</i> để xem request còn 80 ms, hoặc thử <i>await trong vòng lặp</i>,{' '}
          <i>quên await</i>, <i>hàm CPU nặng</i> để thấy ba lỗi async hay gặp nhất.
        </p>
      </>
    ),
    code: 'dashboard:@seqFn',
    log: log.ok('tuần tự: 141 ms'),
  });
  return r.frames;
}

/* ---------- (2) Song song ---------- */
function buildPar() {
  const r = recorder<S>(init('GET /dashboard · Promise.all song song', DASH_LANES, 160));
  const s = r.state;
  intro(r, 'par');

  s.stack.push('db.query(ORDERS_SQL)');
  s.io = [{ id: 'db', text: 'DB SELECT orders', tone: 'dns', s: 0, e: DB }];
  s.bars.push({ lane: 1, s: 0, e: DB, tone: 'dns', text: 'SELECT orders' });
  r.step({
    title: 'db.query(): tạo Promise, CHƯA await',
    note: (
      <p>
        Khác bản tuần tự: ta gọi <code>db.query()</code> nhưng <b>không await ngay</b>. Promise trong JS (và Task trong C#) là "nóng": câu SQL đã
        được gửi đi ngay khi hàm được gọi, Promise chỉ là phiếu hẹn để lấy kết quả sau.
      </p>
    ),
    code: 'dashboard:@startDb',
    log: log.os('write(fd=21, "SELECT … FROM orders")'),
  });

  s.stack = ['handler(req, res)', 'loadPar("42")', 'partner.getOffers()'];
  s.io.push({ id: 'api', text: 'API getOffers', tone: 'net', s: 0, e: API });
  s.bars.push({ lane: 2, s: 0, e: API, tone: 'net', text: 'GET /offers' });
  r.step({
    title: 'partner.getOffers(): request thứ hai cũng bay',
    note: (
      <p>
        Vẫn ở t = 0, request HTTP tới đối tác được gửi đi. Giờ có hai việc I/O cùng đang chờ, mà vẫn chỉ có một thread JS.
      </p>
    ),
    code: 'dashboard:@startApi',
    log: log.net('→ GET partner/offers?uid=42'),
  });

  s.stack = ['handler(req, res)', 'loadPar("42")', 'redis.get(badge)'];
  s.io.push({ id: 'cache', text: 'Redis GET badge', tone: 'hw', s: 0, e: CACHE });
  s.bars.push({ lane: 3, s: 0, e: CACHE, tone: 'hw' });
  r.step({
    title: 'redis.get(): cả ba đã đi trên dây',
    note: (
      <p>
        Chưa tới 1 ms, cả ba yêu cầu đã được gửi. Đây là <b>đồng thời</b> (concurrency): nhiều việc cùng <i>đang chờ</i>. Không cần nhiều
        thread, vì phần chờ do PostgreSQL, đối tác và Redis làm, không phải CPU của ta.
      </p>
    ),
    code: 'dashboard:@startCache',
    log: log.net('→ redis GET badge:42'),
  });

  s.stack = [];
  s.thread = FREE;
  s.pills = [{ text: 'Promise.all: 0/3', tone: 'app' }];
  r.step({
    title: 'await Promise.all([...]): một lần nhả thread',
    note: (
      <>
        <p>
          <code>Promise.all</code> gộp ba Promise thành một, kèm bộ đếm "đã xong 0/3". <code>await</code> trên Promise gộp đó cắt hàm đúng{' '}
          <b>một lần</b>. Call stack trống, thread rảnh.
        </p>
        <p>
          <code>loadPar</code> chỉ còn hai khúc: trước await (bắt đầu ba việc) và sau await (gom kết quả).
        </p>
      </>
    ),
    code: 'dashboard:@all',
    log: log.app('loadPar: tạm dừng ở Promise.all'),
  });

  s.t = CACHE;
  s.stack = ['redis: onData', 'resolve(badge)'];
  s.thread = RUN;
  s.micro = [{ id: 'a1', text: 'all: đếm 1/3', tone: 'app' }];
  s.bars.push({ lane: 0, s: CACHE, e: CACHE + 1, tone: 'hw' });
  r.step({
    title: 't = 10: Redis xong trước, bộ đếm 1/3',
    note: (
      <p>
        Redis trả lời. Callback của Promise.all (một microtask) ghi kết quả vào ô số 3 và tăng bộ đếm lên 1/3. Chưa đủ, nên <b>không</b> chạy tiếp{' '}
        <code>loadPar</code>. Thứ tự kết quả trong mảng vẫn theo thứ tự truyền vào, không theo thứ tự xong.
      </p>
    ),
    code: 'dashboard:@startCache',
    log: log.net('← redis badge:42 = 3 (10ms)'),
  });

  s.t = DB;
  s.stack = [];
  s.thread = FREE;
  s.micro = [];
  s.pills = [{ text: 'Promise.all: 2/3', tone: 'app' }];
  s.bars.push({ lane: 0, s: DB, e: DB + 1, tone: 'dns' });
  r.step({
    title: 't = 50: DB xong, 2/3',
    note: (
      <p>
        PostgreSQL trả 3 dòng. Bộ đếm lên 2/3. Ở bản tuần tự, đến lúc này API đối tác <i>mới bắt đầu</i>; ở đây nó đã chạy được 50 ms.
      </p>
    ),
    code: 'dashboard:@startDb',
    log: log.app('pg: 3 rows'),
  });

  s.t = API;
  s.stack = ['http: onData', 'resolve(offers)'];
  s.thread = RUN;
  s.micro = [{ id: 'k1', text: 'tiếp loadPar', tone: 'app' }];
  s.pills = [{ text: 'Promise.all: 3/3', tone: 'ok' }];
  s.bars.push({ lane: 0, s: API, e: API + 1, tone: 'net' });
  r.step({
    title: 't = 80: API xong, 3/3 → Promise gộp resolve',
    note: (
      <p>
        Việc chậm nhất xong. Bộ đếm đủ 3/3, Promise gộp resolve với mảng <code>[orders, offers, badge]</code>, và "phần sau await của
        loadPar" vào hàng microtask.
      </p>
    ),
    code: 'dashboard:@all',
    log: log.net('← 200 partner/offers (80ms)'),
  });

  s.t = API + 1;
  s.stack = ['handler · khúc 2', 'res.json(dash)'];
  s.micro = [];
  s.pills = [{ text: '200 OK sau 81 ms', tone: 'ok' }];
  r.step({
    title: 'loadPar chạy tiếp, handler trả lời: 81 ms',
    note: (
      <p>
        loadPar dựng kết quả và return, handler chạy tiếp và gửi JSON. Tổng: <b>81 ms</b> = max(50, 80, 10) + ~1 ms CPU, thay vì 141 ms.
      </p>
    ),
    code: 'dashboard:@parRet,@respond',
    log: log.ok('200 GET /dashboard 81ms'),
  });

  s.stack = [];
  s.thread = FREE;
  s.lanes = [...DASH_LANES, { label: 'Tuần tự (so)', tone: 'muted' }];
  s.bars.push(
    { lane: 4, s: 0, e: DB, tone: 'dns', dash: true },
    { lane: 4, s: DB, e: DB + API, tone: 'net', dash: true },
    { lane: 4, s: DB + API, e: DB + API + CACHE, tone: 'hw', dash: true },
  );
  s.pills = [
    { text: 'song song: 81 ms', tone: 'ok' },
    { text: 'tuần tự: 141 ms', tone: 'danger' },
  ];
  r.step({
    title: 'So sánh: tổng các lần chờ → lần chờ dài nhất',
    note: (
      <>
        <p>
          Làn cuối là bản tuần tự để so: ba thanh nối đuôi. Bản song song cho ba thanh chồng lên nhau, độ trễ chỉ bằng thanh dài nhất.
        </p>
        <p>
          Tổng công việc không đổi: DB vẫn bận 50 ms, đối tác vẫn bận 80 ms. Song song chỉ giảm <b>độ trễ</b> của một request, đổi lại tại một
          thời điểm request này giữ 3 kết nối thay vì 1.
        </p>
      </>
    ),
    code: 'dashboard:@all',
  });

  s.pills = [{ text: 'DB lỗi t=50 → reject ngay, API vẫn chạy tới 80', tone: 'danger' }];
  r.step({
    title: 'Nếu DB lỗi ở t = 50?',
    note: (
      <>
        <p>
          <code>Promise.all</code> là <b>fail-fast</b>: Promise đầu tiên reject thì Promise gộp reject ngay ở t = 50, handler trả 502. Nhưng
          JavaScript <b>không huỷ</b> hai việc còn lại: request tới đối tác vẫn chạy tới t = 80, kết quả bị vứt đi.
        </p>
        <p>
          Muốn huỷ thật phải truyền <code>AbortSignal</code> vào <code>fetch</code>. Go làm điều này tự nhiên: <code>errgroup.WithContext</code>{' '}
          huỷ <code>ctx</code> khi có lỗi đầu tiên, mọi lời gọi nhận <code>ctx</code> đều dừng. Rust <code>try_join!</code> drop các future còn lại.
        </p>
      </>
    ),
    code: 'dashboard:@all',
    log: log.warn('Promise.all rejected: ECONNRESET (db)'),
  });

  s.pills = [{ text: 'badge là phụ → allSettled, thiếu thì hiện 0', tone: 'app' }];
  r.step({
    title: 'Nguồn phụ không được làm hỏng cả trang',
    note: (
      <>
        <p>
          Số thông báo chỉ là trang trí. Nếu Redis chết mà cả dashboard trả 502 thì quá đắt. Dùng <code>Promise.allSettled</code> (hoặc{' '}
          <code>.catch(() =&gt; null)</code> cho riêng nguồn đó) để nhận cả kết quả lẫn lỗi, rồi hiển thị bản rút gọn.
        </p>
        <p>
          Trong bản Go ở panel code, Redis lỗi bị bỏ qua có chủ ý (<code>return nil</code>) vì cùng lý do.
        </p>
      </>
    ),
    code: 'dashboard:@startCache',
  });

  s.pills = [{ text: 'đối tác p99 = 1.2 s → dashboard p99 ≥ 1.2 s', tone: 'danger' }];
  r.step({
    title: 'Độ trễ = nguồn chậm nhất: cần timeout',
    note: (
      <>
        <p>
          Song song nghĩa là request chờ <b>nguồn chậm nhất</b>. Nếu đối tác có p99 = 1.2 giây thì dashboard cũng có p99 ít nhất 1.2 giây, dù
          DB và Redis rất nhanh.
        </p>
        <p>
          Đặt timeout riêng cho nguồn không kiểm soát được, ví dụ <code>AbortSignal.timeout(300)</code>, Go <code>context.WithTimeout</code>,
          C# <code>CancellationTokenSource(300)</code>; hết giờ thì hiện trang không có ưu đãi.
        </p>
      </>
    ),
    code: 'dashboard:@startApi',
  });

  s.pills = [{ text: 'Rust: a.await; b.await = tuần tự', tone: 'danger' }];
  r.step({
    title: 'Bẫy: future lười của Rust',
    note: (
      <>
        <p>
          Trong JS/C#, <code>const a = f(); const b = g(); await a; await b;</code> là song song, vì cả hai đã chạy khi được gọi. Trong{' '}
          <b>Rust</b>, <code>let a = f(); let b = g(); a.await; b.await;</code> lại là <b>tuần tự</b>: future chưa được poll thì không làm gì,{' '}
          <code>b</code> chỉ bắt đầu khi <code>a</code> xong. Phải dùng <code>join!</code>/<code>try_join!</code> hoặc <code>tokio::spawn</code>.
        </p>
        <p>
          Bản JS kia cũng có bẫy: nếu <code>b</code> reject trong lúc đang chờ <code>a</code>, chưa ai gắn handler cho <code>b</code> nên Node có
          thể báo <i>unhandled rejection</i>. Dùng <code>Promise.all</code> cho an toàn.
        </p>
      </>
    ),
    code: 'dashboard:@all,@startDb,@startApi,@startCache',
  });

  s.pills = [{ text: 'errgroup · allOf · WhenAll · try_join!', tone: 'app' }];
  r.step({
    title: 'Mỗi ngôn ngữ một cách gộp',
    note: (
      <>
        <p>
          <b>Go</b>: <code>errgroup</code>, mỗi việc một goroutine thật, chạy song song trên nhiều lõi. <b>Java</b>:{' '}
          <code>CompletableFuture.supplyAsync</code> trên executor virtual thread rồi <code>allOf().join()</code>. <b>C#</b>:{' '}
          <code>Task.WhenAll</code>. <b>Rust</b>: <code>tokio::try_join!</code> poll ba future xen kẽ trong <i>cùng một task</i>.
        </p>
        <p>
          Lưu ý C# với EF Core: một <code>DbContext</code> không cho chạy hai truy vấn cùng lúc (lỗi "A second operation was started on this
          context"). Truy vấn song song cần context hoặc kết nối riêng.
        </p>
      </>
    ),
    code: 'dashboard:@parFn,@all',
  });

  s.pills = [{ text: 'cần orders mới gọi được offers → không song song được', tone: 'muted' }];
  r.step({
    title: 'Khi nào không song song được',
    note: (
      <p>
        Chỉ song song được các việc <b>độc lập</b>. Nếu đối tác cần danh mục lấy từ <code>orders</code> thì API phải chờ DB. Khi đó vẫn gộp được
        phần còn lại: chạy (DB → API) song song với Redis, được max(50 + 80, 10) = 130 ms. Vẽ đồ thị phụ thuộc trước khi viết await.
      </p>
    ),
    code: 'dashboard:@parFn',
  });

  s.pills = [
    { text: 'song song: 81 ms', tone: 'ok' },
    { text: 'tuần tự: 141 ms', tone: 'danger' },
  ];
  r.step({
    title: 'Tổng kết: song song',
    note: (
      <>
        <p>
          Bắt đầu mọi việc độc lập trước, await một lần ở cuối: độ trễ = việc chậm nhất (80 ms) thay vì tổng (140 ms). Nhớ xử lý lỗi
          (fail-fast, huỷ việc thừa), nguồn phụ (allSettled) và timeout cho nguồn chậm.
        </p>
        <p>
          Thử kịch bản <i>await trong vòng lặp</i>: khi số việc là 50 chứ không phải 3, "bắt đầu tất cả" lại sinh ra vấn đề mới.
        </p>
      </>
    ),
    code: 'dashboard:@parFn',
    log: log.ok('song song: 81 ms (tuần tự: 141 ms)'),
  });
  return r.frames;
}

/* ---------- (3) Vòng lặp ---------- */
function buildLoop(nIn: number, limitIn: string) {
  const N = Math.max(1, Math.min(50, Math.round(nIn) || 30));
  const unlimited = limitIn === 'all';
  const K = unlimited ? N : Math.max(1, Math.min(N, Number(limitIn) || 5));
  const kLabel = unlimited ? 'không giới hạn' : String(K);
  const rounds = Math.ceil(N / K);
  const naive = N * API;
  const fixed = rounds * API;
  const limLane = unlimited ? 'không giới hạn' : `p-limit(${K})`;
  const r = recorder<S>(
    init(`Giá ${N} sản phẩm · giới hạn ${kLabel}`, [
      { label: 'for + await', tone: 'net' },
      { label: 'Promise.all', tone: 'danger' },
      { label: limLane, tone: 'ok' },
    ], naive),
  );
  const s = r.state;
  s.grid = Array(N).fill(0);
  const fly = (from: number, to: number, t0: number) => {
    const ids: string[] = [];
    for (let i = from; i < to; i++) {
      s.grid![i] = 1;
      ids.push(String(i + 1));
    }
    const n = to - from;
    s.io =
      n <= 4
        ? ids.map((id) => ({ id: `p${id}`, text: `price #${id}`, tone: 'net' as Tone, s: t0, e: t0 + API }))
        : [{ id: 'many', text: `price × ${n}`, tone: 'net', s: t0, e: t0 + API }];
  };
  const done = (from: number, to: number) => {
    for (let i = from; i < to; i++) s.grid![i] = 2;
  };
  const reset = () => {
    s.grid = Array(N).fill(0);
    s.io = [];
  };

  r.step({
    title: `${N} sản phẩm, mỗi cái cần giá từ đối tác`,
    note: (
      <>
        <p>
          Trang giỏ hàng có <b>{N} sản phẩm</b>. Giá được lấy realtime từ API đối tác: <code>partner.price(sku)</code>, mỗi lần 80 ms. Cách viết tự
          nhiên nhất: một vòng <code>for</code>, trong đó <code>await</code> từng lời gọi.
        </p>
        <p>
          Lưới ô vuông là {N} sản phẩm (xám: chưa gọi, xanh dương: đang chờ, xanh lá: xong). Ba làn timeline sẽ so ba cách viết.
        </p>
      </>
    ),
    code: 'pitfalls:@loopNaive',
    log: log.app(`items=${N}, limit=${kLabel}`),
  });

  fly(0, 1, 0);
  s.stack = [];
  s.thread = FREE;
  s.bars.push({ lane: 0, s: 0, e: API, tone: 'net' });
  r.step({
    title: 'Vòng 1: gọi sản phẩm #1 rồi await',
    note: (
      <p>
        Vòng lặp gọi <code>partner.price(sku1)</code>, gặp await, cả hàm (kể cả vòng lặp) bị cắt ở đây. Sản phẩm #2 chưa được gọi: vòng lặp{' '}
        <b>không thể</b> chạy sang vòng 2 khi vòng 1 chưa xong, vì "vòng 2" nằm ở khúc sau await.
      </p>
    ),
    code: 'pitfalls:@loopNaive',
    log: log.net('→ GET partner/price?sku=1'),
  });

  if (N >= 2) {
    s.t = API;
    done(0, 1);
    fly(1, 2, API);
    s.bars.push({ lane: 0, s: API, e: 2 * API, tone: 'net' });
    r.step({
      title: 't = 80: #1 xong, lúc này mới gọi #2',
      note: (
        <p>
          Kết quả #1 về, khúc sau await chạy: gán giá, sang vòng 2, gọi <code>price(sku2)</code>, lại await. Tại mỗi thời điểm chỉ có{' '}
          <b>một</b> request tới đối tác đang bay. Thread JS gần như rảnh suốt; chính request này mới là thứ phải chờ.
        </p>
      ),
      code: 'pitfalls:@loopNaive',
      log: log.net('→ GET partner/price?sku=2'),
    });
  }

  s.t = 2 * API;
  done(0, 2);
  fly(2, 3, 2 * API);
  s.bars.push({ lane: 0, s: 2 * API, e: 3 * API, tone: 'net' });
  r.step({
    title: 't = 160: #3 bắt đầu, bậc thang hình thành',
    note: (
      <>
        <p>
          Cứ thế: mỗi sản phẩm phải chờ sản phẩm trước xong. Trên làn <i>for + await</i>, các thanh nối đuôi nhau thành một hàng dài. Nhìn
          trên trace phân tán (Jaeger, Tempo), endpoint này hiện thành {N} span con xếp <b>bậc thang</b>, dấu hiệu nhận ra ngay.
        </p>
        <p>Còn {N - 3} sản phẩm nữa, mỗi cái 80 ms. Tua nhanh tới cuối.</p>
      </>
    ),
    code: 'pitfalls:@loopNaive',
    log: log.net('→ GET partner/price?sku=3'),
  });

  s.t = naive;
  s.grid = Array(N).fill(2);
  s.io = [];
  s.bars = s.bars.filter((b) => b.lane !== 0);
  for (let i = 0; i < N; i++) s.bars.push({ lane: 0, s: i * API, e: (i + 1) * API, tone: 'net' });
  s.pills = [{ text: `for + await: ${N} × 80 = ${naive} ms`, tone: 'danger' }];
  r.step({
    title: `Tua tới cuối: ${N} × 80 ms = ${naive} ms`,
    note: (
      <>
        <p>
          {N} lời gọi nối đuôi: <b>{naive} ms</b>{naive >= 1000 ? ` (${(naive / 1000).toFixed(1)} giây)` : ''} cho một trang. Người dùng thấy
          trang quay mãi, trong khi đối tác trả mỗi lời gọi trong 80 ms và thread JS gần như không làm gì.
        </p>
        <p>
          Hiểu nhầm phổ biến: "hàm là async nên các vòng lặp chạy song song". Sai. <code>for</code> + <code>await</code> là tuần tự theo định
          nghĩa. Go <code>for</code>, Java <code>for</code>, C# <code>foreach await</code>, Rust <code>for … .await</code> cũng vậy.
        </p>
      </>
    ),
    code: 'pitfalls:@loopNaive',
    log: log.warn(`GET /cart ${naive}ms (${N} lời gọi tuần tự)`),
  });

  s.pills = [
    { text: `for + await: ${naive} ms`, tone: 'danger' },
    { text: 'server vẫn phục vụ request khác', tone: 'ok' },
  ];
  r.step({
    title: 'Server không treo, chỉ request này chậm',
    note: (
      <p>
        Đây không phải lỗi chặn event loop: trong {naive} ms đó server vẫn trả lời người khác bình thường, CPU thấp. Vì vậy lỗi này khó thấy
        trên dashboard CPU; nó chỉ hiện ở <b>độ trễ của đúng endpoint đó</b>, tăng tuyến tính theo số sản phẩm trong giỏ. Trace phân tán (một
        span cha với {N} span con xếp bậc thang) là cách nhìn ra nhanh nhất.
      </p>
    ),
    code: 'pitfalls:@loopNaive',
  });

  reset();
  s.t = 0;
  fly(0, N, 0);
  s.bars.push({ lane: 1, s: 0, e: API, tone: 'danger', text: N >= 3 ? `${N} req` : undefined });
  s.pills = [{ text: `đang bay: ${N} request / 1 người dùng`, tone: 'danger' }];
  r.step({
    title: `Sửa ngây thơ: Promise.all(map) bắn ${N} request cùng lúc`,
    note: (
      <>
        <p>
          <code>await Promise.all(products.map(p =&gt; partner.price(p.sku)))</code>: tạo {N} Promise cùng lúc, mọi request bay trong cùng
          một mili giây. Trang xong sau <b>80 ms</b>.
        </p>
        <p>Nhanh nhất có thể, nhưng hãy nhìn số request đang bay cùng lúc.</p>
      </>
    ),
    code: 'pitfalls:@loopNaive',
    log: log.net(`→ ${N} × GET partner/price trong 1 ms`),
  });

  s.t = API;
  done(0, N);
  s.io = [];
  s.pills = [{ text: `100 người dùng × ${N} = ${100 * N} request đồng thời`, tone: 'danger' }];
  r.step({
    title: `Cái giá: 100 người cùng mở giỏ = ${100 * N} request`,
    note: (
      <>
        <p>
          Một người dùng là {N} request đồng thời. Giờ cao điểm có 100 người mở giỏ trong cùng 80 ms: <b>{100 * N} request</b> cùng lúc đổ vào
          đối tác (50 sản phẩm → 5.000). Đối tác thường giới hạn kiểu "tối đa 200 request đồng thời mỗi API key": phần vượt nhận{' '}
          <b>429 Too Many Requests</b>, hoặc tệ hơn là làm sập họ.
        </p>
      </>
    ),
    code: 'pitfalls:@loopNaive',
    log: log.warn(`partner: 429 Too Many Requests × ${Math.max(0, 100 * N - 200)}`),
  });

  s.pills = [{ text: `${100 * N} socket · ${100 * N} fd · pool cạn`, tone: 'danger' }];
  r.step({
    title: 'Phía ta cũng chịu: socket, fd, connection pool',
    note: (
      <>
        <p>
          Node mặc định không giới hạn số socket tới một host (<code>http.Agent</code> có <code>maxSockets = Infinity</code>): {100 * N} request
          đồng thời là tới {100 * N} socket TCP, mỗi cái một file descriptor và một cổng nguồn. Chạm <code>ulimit -n</code> (thường 1024 hoặc
          65535) thì mọi kết nối mới, kể cả tới DB, lỗi <code>EMFILE</code>.
        </p>
        <p>
          Nếu thay đối tác bằng truy vấn DB, {N} truy vấn một lúc từ một request sẽ vét sạch <a href="#/lesson/connection-pool">connection pool</a>{' '}
          (thường 10–20 kết nối), mọi request khác xếp hàng chờ pool.
        </p>
      </>
    ),
    code: 'pitfalls:@loopNaive',
    log: log.warn('Error: connect EMFILE (too many open files)'),
  });

  // p-limit
  reset();
  s.t = 0;
  s.pills = [];
  fly(0, K, 0);
  s.pills = [{ text: `đang bay: ${K} / ${N}`, tone: 'ok' }];
  s.bars.push({ lane: 2, s: 0, e: API, tone: 'ok', text: K >= 3 ? `${K} req` : undefined });
  r.step({
    title: unlimited ? 'Không giới hạn = Promise.all' : `p-limit(${K}): tối đa ${K} request cùng lúc`,
    note: unlimited ? (
      <p>
        Bạn chọn giới hạn <b>không giới hạn</b>: hàng đợi của p-limit cho chạy cả {N} ngay, y hệt Promise.all ở trên. Thử đặt giới hạn 5 hoặc 10
        để thấy hàng đợi hoạt động.
      </p>
    ) : (
      <>
        <p>
          <code>pLimit({K})</code> là một semaphore: hàm bọc trong <code>limit(...)</code> chỉ được chạy khi số việc đang chạy nhỏ hơn {K};
          các việc khác xếp hàng. Vẫn <code>Promise.all</code> để chờ tất cả, nhưng tại mỗi thời điểm chỉ có <b>{K}</b> request bay.
        </p>
        {K === 1 && <p>Với giới hạn 1, đây chính là vòng lặp tuần tự: không nhanh hơn chút nào.</p>}
      </>
    ),
    code: 'pitfalls:@limit,@limitRun',
    log: log.net(`→ ${K} × GET partner/price`),
  });

  if (rounds >= 2) {
    s.t = API;
    done(0, K);
    const to2 = Math.min(N, 2 * K);
    fly(K, to2, API);
    s.bars.push({ lane: 2, s: API, e: 2 * API, tone: 'ok', text: to2 - K >= 3 ? `${to2 - K} req` : undefined });
    s.pills = [{ text: `đang bay: ${to2 - K} / ${N} · xong ${K}`, tone: 'ok' }];
    r.step({
      title: `t = 80: ${K} cái đầu xong, ${to2 - K} cái tiếp theo vào`,
      note: (
        <p>
          Mỗi khi một việc xong, p-limit lấy việc kế tiếp trong hàng. Ở đây mọi lời gọi cùng mất 80 ms nên chúng đi theo từng đợt {K}. Ngoài
          đời thời gian không đều, p-limit lấp chỗ trống ngay khi có một việc xong, nên luôn giữ đúng {K} việc đang bay.
        </p>
      ),
      code: 'pitfalls:@limitRun',
      log: log.net(`← ${K} giá · → ${to2 - K} lời gọi mới`),
    });
  } else {
    s.t = API;
    done(0, N);
    s.io = [];
    s.pills = [{ text: `1 đợt: cả ${N} bay cùng lúc`, tone: 'danger' }];
    r.step({
      title: 't = 80: chỉ một đợt, giới hạn không có tác dụng',
      note: (
        <p>
          Giới hạn ({kLabel}) không nhỏ hơn số sản phẩm ({N}), nên hàng đợi không bao giờ phải giữ ai lại: mọi lời gọi bay cùng lúc, xong sau một
          đợt 80 ms. Nhanh, nhưng mang đủ mọi rủi ro của Promise.all không giới hạn ở trên.
        </p>
      ),
      code: 'pitfalls:@limitRun',
      log: log.net(`← ${N} giá trong một đợt`),
    });
  }

  s.t = fixed;
  s.grid = Array(N).fill(2);
  s.io = [];
  s.bars = s.bars.filter((b) => b.lane !== 2);
  for (let i = 0; i < rounds; i++) {
    const cnt = Math.min(K, N - i * K);
    const wPx = (API / naive) * 800;
    s.bars.push({ lane: 2, s: i * API, e: (i + 1) * API, tone: 'ok', text: wPx > 50 && cnt >= 3 ? `${cnt} req` : undefined });
  }
  s.pills = [
    { text: `tuần tự ${naive} ms`, tone: 'danger' },
    { text: `tất cả 80 ms, ${N} bay`, tone: 'danger' },
    { text: `limit ${kLabel}: ${fixed} ms`, tone: 'ok' },
  ];
  r.step({
    title: `Xong sau ${rounds} đợt × 80 = ${fixed} ms`,
    note: (
      <>
        <p>
          Ba cách viết: tuần tự <b>{naive} ms</b> (1 request bay); Promise.all <b>80 ms</b> ({N} request bay); giới hạn {kLabel}:{' '}
          <b>{fixed} ms</b> (tối đa {K} request bay). Công thức: ⌈N / k⌉ × 80 ms.
        </p>
        <p>
          Giới hạn song song là núm vặn giữa <b>độ trễ của bạn</b> và <b>tải lên hệ thống phía sau</b>. Đổi <i>Giới hạn song song</i> và{' '}
          <i>Số sản phẩm</i> trong tab Thử nghiệm để thấy đánh đổi này.
        </p>
      </>
    ),
    code: 'pitfalls:@limitRun',
    log: log.ok(`GET /cart ${fixed}ms (limit=${kLabel})`),
  });

  s.pills = [{ text: '200 đồng thời / (10 instance × 4 giỏ) = 5', tone: 'kernel' }];
  r.step({
    title: 'Chọn giới hạn bao nhiêu?',
    note: (
      <>
        <p>
          Tính ngược từ giới hạn của bên nhận. Đối tác cho tối đa 200 request đồng thời. Ta có 10 instance, mỗi instance lúc cao điểm xử lý
          khoảng 4 giỏ cùng lúc. Vậy mỗi giỏ được 200 / (10 × 4) = <b>5</b>: giỏ 50 sản phẩm mất 10 đợt = 800 ms.
        </p>
        <p>
          Nếu 800 ms là quá chậm thì vấn đề không nằm ở con số k, mà ở chỗ phải gọi 50 lần (xem hai bước sau).
        </p>
      </>
    ),
    code: 'pitfalls:@limit',
  });

  s.pills = [{ text: 'giới hạn/request + giới hạn/process', tone: 'kernel' }];
  r.step({
    title: 'Giới hạn trong request chưa đủ: thêm giới hạn chung',
    note: (
      <>
        <p>
          <code>pLimit(5)</code> tạo trong handler chỉ giới hạn <i>một</i> request. 40 giỏ cùng lúc vẫn là 200 request đang bay. Cần thêm một
          giới hạn chung cho cả process: một <code>pLimit</code> dùng chung tạo ở module, hoặc agent HTTP có <code>maxSockets</code> (undici{' '}
          <code>connections</code>). Request vượt giới hạn xếp hàng ở phía ta, nơi ta kiểm soát được timeout, thay vì bị đối tác trả 429.
        </p>
        <p>
          Kiểm tra bằng định luật Little: 200 request đồng thời ÷ 0.08 s = tối đa 2.500 lời gọi/giây cho toàn hệ thống. Cần nhiều hơn thì phải
          thương lượng với đối tác hoặc thêm cache.
        </p>
      </>
    ),
    code: 'pitfalls:@limit',
  });

  s.pills = [{ text: '1 request: GET /prices?sku=1,2,…', tone: 'ok' }];
  r.step({
    title: 'Tốt hơn nữa: một request cho cả lô',
    note: (
      <p>
        Gọi {N} lần cho {N} sản phẩm chính là bệnh <a href="#/lesson/n-plus-one">N+1 query</a>, chỉ khác là qua HTTP. Nếu đối tác có API theo
        lô (<code>/prices?sku=…</code>, tối đa 100 SKU) thì một request là xong, khoảng 80–120 ms, không cần semaphore. Song song có giới hạn là
        phương án khi không đổi được API.
      </p>
    ),
    code: 'pitfalls:@limit',
  });

  s.pills = [{ text: 'SetLimit · Semaphore · ForEachAsync · buffered', tone: 'app' }];
  r.step({
    title: 'Song song có giới hạn trong 5 ngôn ngữ',
    note: (
      <>
        <p>
          <b>Go</b>: <code>errgroup.SetLimit(k)</code>. <b>Java</b>: virtual thread cho mỗi việc + <code>Semaphore(k)</code> (virtual thread rẻ,
          nhưng không làm đối tác chịu được nhiều hơn). <b>C#</b>: <code>Parallel.ForEachAsync</code> với{' '}
          <code>MaxDegreeOfParallelism</code>. <b>Rust</b>: <code>stream::iter(..).buffered(k)</code> (giữ thứ tự) hoặc{' '}
          <code>buffer_unordered(k)</code>.
        </p>
      </>
    ),
    code: 'pitfalls:@limit,@limitRun',
  });

  s.pills = [{ text: '1 sản phẩm lỗi → cả trang lỗi?', tone: 'danger' }];
  r.step({
    title: 'Một sản phẩm lỗi thì sao?',
    note: (
      <>
        <p>
          Với <code>Promise.all</code>, sản phẩm #7 lỗi là Promise gộp reject ngay, cả trang 502, trong khi các việc đã bắt đầu vẫn chạy tiếp
          (và các việc còn trong hàng p-limit vẫn được chạy, vì không ai huỷ hàng đợi). Go <code>errgroup.WithContext</code> huỷ ctx nên các lời
          gọi sau dừng sớm.
        </p>
        <p>
          Hãy quyết định rõ: hỏng cả trang, hay hiện "chưa có giá" cho đúng sản phẩm đó (<code>Promise.allSettled</code>, Go gom lỗi theo từng phần
          tử). Với giỏ hàng, phương án sau thường tốt hơn, miễn là bước thanh toán kiểm lại giá.
        </p>
      </>
    ),
    code: 'pitfalls:@limitRun',
    log: log.warn('price sku=7: 503 → hiển thị "chưa có giá"'),
  });

  s.pills = [
    { text: `tuần tự ${naive} ms`, tone: 'danger' },
    { text: `limit ${kLabel}: ${fixed} ms`, tone: 'ok' },
  ];
  r.step({
    title: 'Tổng kết: await trong vòng lặp',
    note: (
      <>
        <p>
          <code>for</code> + <code>await</code> = N lần chờ nối đuôi. <code>Promise.all</code> không giới hạn = N request cùng lúc, nhân với số
          người dùng. Song song có giới hạn (hoặc API theo lô) mới là cách đúng.
        </p>
        <p>
          Thử đặt <i>Số sản phẩm</i> = 50 với giới hạn 1, 5, 10 và không giới hạn để so thời gian và số request đang bay.
        </p>
      </>
    ),
    code: 'pitfalls:@limitRun',
    log: log.ok(`N=${N}: ${naive} ms → ${fixed} ms`),
  });
  return r.frames;
}

/* ---------- (4) Quên await ---------- */
function buildNoAwait() {
  const r = recorder<S>(
    init('POST /checkout · quên await audit.save()', [
      { label: 'Thread JS', tone: 'app' },
      { label: 'DB: orders', tone: 'dns' },
      { label: 'DB: audit', tone: 'kernel' },
      { label: 'Client', tone: 'net' },
    ], 100),
  );
  const s = r.state;
  const SAVE = 30;
  const AUD = 40;

  r.step({
    title: 'Checkout: lưu đơn rồi ghi audit log',
    note: (
      <>
        <p>
          <code>checkout</code> lưu đơn hàng (30 ms), ghi một dòng audit log bắt buộc cho kế toán (40 ms), rồi trả <code>{'{ ok: true }'}</code>.
          Lập trình viên quên chữ <code>await</code> trước <code>audit.save(order)</code>. TypeScript không báo lỗi, test vẫn xanh.
        </p>
      </>
    ),
    code: 'pitfalls:@noAwait,@forgot',
    log: log.app('kịch bản: quên await'),
  });

  s.stack = ['handler', 'checkout(order)', 'orders.save()'];
  s.thread = RUN;
  s.io = [{ id: 'o', text: 'INSERT orders', tone: 'dns', s: 0, e: SAVE }];
  s.bars.push({ lane: 0, s: 0, e: 1, tone: 'app' }, { lane: 1, s: 0, e: SAVE, tone: 'dns', text: 'INSERT' }, { lane: 3, s: 0, e: SAVE + 1, tone: 'net', dash: true });
  r.step({
    title: 'await orders.save(): bước này đúng',
    note: (
      <p>
        <code>await orders.save(order)</code> gửi INSERT đi, hàm bị cắt ở đây, thread rảnh trong 30 ms. Đây là await đúng: dòng sau chỉ chạy
        khi đơn đã lưu xong, và nếu INSERT lỗi thì exception ném ra ngay tại dòng này.
      </p>
    ),
    code: 'pitfalls:@noAwait',
    log: log.os('INSERT INTO orders … (pending)'),
  });

  s.t = SAVE;
  s.stack = ['checkout · khúc 2', 'audit.save(order)'];
  s.io = [
    { id: 'o', text: 'INSERT orders', tone: 'dns', s: 0, e: SAVE },
    { id: 'a', text: 'INSERT audit_log', tone: 'kernel', s: SAVE, e: SAVE + AUD },
  ];
  s.bars.push({ lane: 0, s: SAVE, e: SAVE + 1, tone: 'app' }, { lane: 2, s: SAVE, e: SAVE + AUD, tone: 'kernel', text: 'INSERT audit' });
  r.step({
    title: 't = 30: gọi audit.save() mà không await',
    note: (
      <>
        <p>
          Khúc 2 gọi <code>audit.save(order)</code>: câu INSERT được gửi đi và hàm trả về một Promise pending. Vì không có <code>await</code>,
          không ai giữ Promise đó, không có <code>.then</code>, không có <code>.catch</code>. Nó thành <b>floating promise</b> (Promise lơ lửng).
        </p>
        <p>Dòng kế tiếp chạy ngay lập tức, không chờ gì cả.</p>
      </>
    ),
    code: 'pitfalls:@forgot',
    log: log.os('INSERT INTO audit_log … (pending)'),
  });

  s.t = SAVE + 1;
  s.stack = ['handler · khúc 2', 'res.json({ ok: true })'];
  s.pills = [{ text: '200 OK sau 31 ms', tone: 'ok' }];
  r.step({
    title: 'Trả 200 khi audit còn đang ghi',
    note: (
      <p>
        <code>return {'{ ok: true }'}</code>, handler gửi <b>200 OK</b> sau 31 ms. Client tin rằng mọi thứ đã xong. Thật ra audit log còn 39 ms
        nữa mới tới đích, và chưa chắc tới được. Bản có await sẽ trả lời ở 71 ms: nhanh hơn 40 ms là "lợi" duy nhất của lỗi này.
      </p>
    ),
    code: 'pitfalls:@earlyRet',
    log: log.ok('200 POST /checkout 31ms'),
  });

  s.t = 50;
  s.stack = [];
  s.thread = FREE;
  s.pills = [];
  s.io = [
    { id: 'a', text: 'INSERT audit_log', tone: 'kernel', s: SAVE, e: SAVE + AUD },
    { id: 'r7', text: 'req #7 chờ DB', tone: 'dns', s: 40, e: 90 },
    { id: 'r8', text: 'req #8 chờ API', tone: 'net', s: 45, e: 125 },
    { id: 'r9', text: 'req #9 chờ DB', tone: 'dns', s: 48, e: 98 },
  ];
  s.bars.push({ lane: 0, s: 40, e: 41, tone: 'muted' }, { lane: 0, s: 45, e: 46, tone: 'muted' }, { lane: 0, s: 48, e: 49, tone: 'muted' });
  r.step({
    title: 'Trong lúc đó, process đang giữ 3 request khác',
    note: (
      <p>
        Server vẫn chạy bình thường: req #7, #8, #9 của người dùng khác đang chờ DB và API giữa các await của chúng. Ghi nhớ ba request này,
        chúng sắp bị vạ lây.
      </p>
    ),
    code: 'pitfalls:@earlyRet',
  });

  s.t = SAVE + AUD;
  s.io = s.io.map((x) => (x.id === 'a' ? { ...x, err: true } : x));
  s.bars = s.bars.map((b) => (b.lane === 2 ? { ...b, tone: 'danger', text: 'lỗi!' } : b));
  s.stack = ['pg: onData', 'reject(err)'];
  s.thread = RUN;
  r.step({
    title: 't = 70: INSERT audit lỗi, Promise bị reject',
    note: (
      <p>
        PostgreSQL trả lỗi, ví dụ <code>value too long for type character varying(64)</code> vì địa chỉ giao hàng dài bất thường. Driver gọi{' '}
        <code>reject(err)</code>. Bình thường lỗi này sẽ ném ra tại dòng <code>await</code> và handler trả 500. Nhưng không có await nào đang
        chờ Promise này.
      </p>
    ),
    code: 'pitfalls:@forgot',
    log: log.warn('pg: ERROR 22001 value too long for type character varying(64)'),
  });

  s.stack = ['pg: onData'];
  r.step({
    title: 'try/catch bọc ngoài cũng không cứu được',
    note: (
      <>
        <p>
          Giả sử code là <code>try {'{'} audit.save(order) {'}'} catch (e) {'{'} … {'}'}</code>. Vô ích: <code>audit.save()</code> chỉ gửi câu
          lệnh rồi return Promise ngay ở t = 30, khối try kết thúc không lỗi. Lỗi xuất hiện ở t = 70, khi <code>checkout</code> và handler đã
          return từ lâu, call stack của chúng không còn nữa.
        </p>
        <p>
          Lỗi bất đồng bộ chỉ đi theo đường của Promise: <code>await</code> (biến reject thành throw tại chỗ) hoặc <code>.catch()</code>. Không
          có hai thứ đó, lỗi không thuộc về ai.
        </p>
      </>
    ),
    code: 'pitfalls:@forgot',
  });

  s.stack = [];
  s.thread = { text: 'process exit 1', tone: 'danger' };
  s.io = s.io.map((x) => ({ ...x, err: true }));
  s.pills = [
    { text: 'unhandledRejection → crash', tone: 'danger' },
    { text: '#7 #8 #9: 502', tone: 'danger' },
  ];
  r.step({
    title: 'unhandledRejection: Node ≥ 15 tắt luôn process',
    note: (
      <>
        <p>
          Sau khi rút cạn microtask, Node thấy một Promise bị reject mà không có handler: sự kiện <code>unhandledRejection</code>. Từ Node 15,
          chế độ mặc định là <code>--unhandled-rejections=throw</code>: lỗi được ném như exception không bắt và <b>process thoát với mã 1</b>.
        </p>
        <p>
          Ba request #7, #8, #9 của người khác chết theo, load balancer trả 502. Kubernetes khởi động lại pod. Một dòng thiếu <code>await</code>{' '}
          vừa làm sập cả instance.
        </p>
      </>
    ),
    code: 'pitfalls:@forgot',
    log: [log.warn('[UnhandledPromiseRejection] error: value too long…'), log.warn('process exited with code 1')],
  });

  s.thread = { text: 'sống, nhưng lỗi bị nuốt', tone: 'danger' };
  s.io = [{ id: 'a', text: 'INSERT audit_log', tone: 'kernel', s: SAVE, e: SAVE + AUD, err: true }];
  s.pills = [
    { text: 'client: 200 OK', tone: 'ok' },
    { text: 'audit_log: mất 1 dòng', tone: 'danger' },
  ];
  r.step({
    title: '"Sửa" bằng handler toàn cục: lỗi bị nuốt',
    note: (
      <>
        <p>
          Nhiều team "chữa cháy" bằng <code>process.on('unhandledRejection', e =&gt; logger.warn(e))</code>. Process không chết nữa, nhưng giờ
          lỗi chỉ là một dòng log lẫn trong hàng triệu dòng: client nhận 200, đơn đã lưu, còn audit log <b>thiếu một dòng</b>, không ai biết.
          Tới kỳ đối soát cuối tháng mới lộ ra.
        </p>
        <p>
          Đây là kiểu lỗi tệ nhất: dữ liệu sai lặng lẽ. Crash ít ra còn làm người ta chú ý.
        </p>
      </>
    ),
    code: 'pitfalls:@forgot',
    log: log.warn('WARN unhandled rejection (đã log, bỏ qua)'),
  });

  s.pills = [{ text: 'items.forEach(async …) cũng không await', tone: 'danger' }];
  r.step({
    title: 'Cùng họ: forEach(async …) và map không Promise.all',
    note: (
      <>
        <p>
          <code>items.forEach(async (i) =&gt; await save(i))</code> trông như có await, nhưng <code>forEach</code> bỏ qua giá trị trả về của
          callback: N Promise lơ lửng, hàm bên ngoài return ngay. Tương tự <code>items.map(save)</code> mà không bọc <code>Promise.all</code>.
        </p>
      </>
    ),
    code: 'pitfalls:@forgot',
  });

  s.pills = [{ text: 'save() chưa xong → count() đọc thiếu', tone: 'danger' }];
  r.step({
    title: 'Còn làm sai thứ tự đọc sau ghi',
    note: (
      <>
        <p>
          <code>audit.save(o); const n = await audit.countToday();</code> có hai câu SQL bay cùng lúc trên hai kết nối khác nhau của pool. Không
          ai đảm bảo INSERT tới trước SELECT: lúc thì <code>n</code> đã tính đơn mới, lúc thì chưa. Đây là một{' '}
          <b>race condition</b> trên một thread duy nhất: đơn thread không có nghĩa là không có tranh chấp.
        </p>
      </>
    ),
    code: 'pitfalls:@forgot',
  });

  s.pills = [{ text: 'test kết thúc trước khi INSERT lỗi', tone: 'danger' }];
  r.step({
    title: 'Vì sao test không bắt được',
    note: (
      <>
        <p>
          Test gọi <code>await checkout(order)</code>, kiểm <code>ok === true</code>, xanh. Nó kết thúc ở t = 31, trước khi audit kịp lỗi. Lỗi
          nếu có sẽ rơi vào <i>test kế tiếp</i>, làm một test không liên quan đỏ ngẫu nhiên (flaky), hoặc Jest báo "Cannot log after tests are
          done".
        </p>
        <p>
          Test đúng phải kiểm <b>hiệu ứng</b>: sau checkout, bảng audit_log có đúng một dòng. Với integration test chạy DB thật, test đó sẽ đỏ
          ngay vì lúc kiểm, dòng chưa có.
        </p>
      </>
    ),
    code: 'pitfalls:@noAwait,@forgot',
  });

  s.thread = FREE;
  s.lanes = [...s.lanes, { label: 'Sửa: có await', tone: 'ok' }];
  s.bars.push({ lane: 4, s: 0, e: SAVE + AUD + 1, tone: 'ok', text: '200 hoặc 500 sau 71 ms' });
  s.pills = [{ text: 'await → lỗi về đúng handler → 500, client thử lại', tone: 'ok' }];
  r.step({
    title: 'Sửa 1: await, chấp nhận thêm 40 ms',
    note: (
      <p>
        <code>await audit.save(order)</code>: phản hồi chậm hơn 40 ms (71 ms), nhưng lỗi ném ra đúng chỗ, handler trả 500, client biết để thử
        lại. Tốt hơn nữa là ghi orders và audit_log trong <b>cùng một transaction</b>: hoặc cả hai, hoặc không gì cả.
      </p>
    ),
    code: 'pitfalls:@fixAwait',
  });

  s.pills = [{ text: 'outbox trong transaction → worker ghi sau', tone: 'ok' }];
  r.step({
    title: 'Sửa 2: muốn "bắn rồi quên" thì phải có chỗ chứa bền',
    note: (
      <>
        <p>
          Nếu việc phụ (gửi email, đẩy analytics) không nên làm chậm request, đừng thả Promise lơ lửng. Ghi một dòng vào bảng outbox trong
          cùng transaction với đơn hàng, để worker nền xử lý và retry (bài <a href="#/lesson/transactional-outbox">Transactional outbox</a>,{' '}
          <a href="#/lesson/job-queue-db">Job queue</a>).
        </p>
        <p>
          Ít nhất cũng phải <code>audit.save(o).catch(err =&gt; {'{'} log.error(err); metrics.inc('audit_fail') {'}'})</code> để lỗi có chỗ
          đi. Nhưng process restart giữa chừng thì việc đó vẫn mất.
        </p>
      </>
    ),
    code: 'pitfalls:@fixAwait',
  });

  s.pills = [{ text: 'Go: context canceled · Java: lỗi nằm im', tone: 'danger' }];
  r.step({
    title: 'Go và Java: "bắn rồi quên" cũng mất lỗi',
    note: (
      <>
        <p>
          <b>Go</b> không có await, nhưng có bản tương đương: <code>go audit.Save(r.Context(), o)</code>. Error trả về bị bỏ, và{' '}
          <code>r.Context()</code> bị huỷ ngay khi handler return, nên INSERT thường chết với <code>context canceled</code>. Muốn chạy nền thật
          thì cần <code>context.WithoutCancel</code> (Go 1.21), xử lý lỗi, và chờ goroutine khi tắt server.
        </p>
        <p>
          <b>Java</b>: <code>CompletableFuture.runAsync(...)</code> mà không ai <code>join</code> hay gắn <code>exceptionally</code>: exception
          nằm im trong future, không log, không crash.
        </p>
      </>
    ),
    code: 'pitfalls:@forgot',
  });

  s.pills = [{ text: 'C#: unobserved · Rust: không bao giờ chạy', tone: 'danger' }];
  r.step({
    title: 'C# nuốt lỗi, Rust thậm chí không chạy',
    note: (
      <>
        <p>
          <b>C#</b>: gọi <code>SaveAsync()</code> không await chỉ sinh cảnh báo CS4014. Exception thành <i>unobserved task exception</i>, bị nuốt
          lặng lẽ (từ .NET 4.5 không còn làm sập process). Giống handler toàn cục của Node: sống, nhưng mất dữ liệu.
        </p>
        <p>
          <b>Rust</b> khác hẳn: future lười nên <code>st.audit.save(o);</code> không <code>.await</code> thì <b>câu INSERT không bao giờ được
          gửi</b>, future bị drop ở cuối câu lệnh. Compiler cảnh báo "futures do nothing unless you .await or poll them".
        </p>
      </>
    ),
    code: 'pitfalls:@forgot',
  });

  s.pills = [{ text: 'no-floating-promises · CS4014 · unused_must_use', tone: 'app' }];
  r.step({
    title: 'Để máy bắt lỗi này giúp bạn',
    note: (
      <p>
        Bật lint thành <b>lỗi</b>, không phải cảnh báo: <code>@typescript-eslint/no-floating-promises</code> và <code>no-misused-promises</code>{' '}
        (bắt cả forEach async); C# <code>&lt;WarningsAsErrors&gt;CS4014&lt;/WarningsAsErrors&gt;</code>; Rust{' '}
        <code>#![deny(unused_must_use)]</code>; Go <code>errcheck</code>; Java Error Prone <code>FutureReturnValueIgnored</code>. Lỗi này gần
        như không bao giờ bị bắt bởi review bằng mắt.
      </p>
    ),
    code: 'pitfalls:@forgot,@fixAwait',
  });

  s.pills = [
    { text: 'thiếu await: 200 sau 31 ms, mất dữ liệu', tone: 'danger' },
    { text: 'có await: 71 ms, đúng', tone: 'ok' },
  ];
  r.step({
    title: 'Tổng kết: quên await',
    note: (
      <>
        <p>
          Không await = không chờ và <b>không nhận lỗi</b>. Hàm trả lời trước khi việc xong; lỗi rơi ra ngoài mọi try/catch: Node crash cả
          process, C#/Java nuốt lặng lẽ, Rust thậm chí không chạy. Mọi Promise/Task/Future phải có người nhận: await, gộp vào Promise.all,
          hoặc giao cho hàng đợi bền.
        </p>
        <p>Thử kịch bản <i>Hàm CPU nặng</i> để xem lỗi còn lại: thread không nhả vì không có await nào cả.</p>
      </>
    ),
    code: 'pitfalls:@noAwait,@forgot,@fixAwait',
    log: log.ok('quên await: tìm bằng lint, sửa bằng await hoặc outbox'),
  });
  return r.frames;
}

/* ---------- (5) Hàm CPU nặng ---------- */
function buildCpu() {
  const P = 300;
  const r = recorder<S>(
    init('POST /import · JSON.parse 50 MB trên event loop', [
      { label: 'Thread JS', tone: 'app' },
      { label: 'R2 /dashboard', tone: 'dns' },
      { label: 'R3 /health', tone: 'kernel' },
      { label: 'R4 /dashboard', tone: 'dns' },
    ], 380),
  );
  const s = r.state;

  r.step({
    title: 'Import 50 MB JSON trong handler',
    note: (
      <>
        <p>
          <code>POST /import</code> nhận file JSON 50 MB rồi gọi <code>JSON.parse(req.body)</code>. Parse là việc thuần CPU, <b>đồng bộ</b>: cỡ
          300 ms trên một lõi (tuỳ dữ liệu), không có một <code>await</code> nào ở giữa.
        </p>
        <p>
          Cùng lúc, các request bình thường vẫn đến: hai <code>GET /dashboard</code> (mỗi cái cần 1 truy vấn DB 50 ms) và một{' '}
          <code>GET /health</code> của Kubernetes.
        </p>
      </>
    ),
    code: 'pitfalls:@cpuHandler',
    log: log.app('kịch bản: hàm CPU nặng'),
  });

  s.stack = ['handler /import', 'JSON.parse(50 MB)'];
  s.thread = { text: 'BẬN: JSON.parse', tone: 'danger' };
  s.bars.push({ lane: 0, s: 0, e: P, tone: 'danger', text: 'JSON.parse 50 MB' });
  r.step({
    title: 't = 0: JSON.parse bắt đầu, giữ thread 300 ms',
    note: (
      <p>
        Hàm parse lên call stack và chạy liền một mạch. Không có điểm nào để nhả thread: await chỉ nhả thread khi gặp nó, và JS không bị ngắt
        giữa chừng (không có preemption). Trong 300 ms tới, <b>call stack không trống</b>, nên event loop không lấy được việc gì khác.
      </p>
    ),
    code: 'pitfalls:@block',
    log: log.app('import: parsing 52 428 800 bytes…'),
  });

  s.t = 20;
  s.macro = [{ id: 'r2', text: 'R2 dashboard', tone: 'dns' }];
  s.bars.push({ lane: 1, s: 20, e: P, tone: 'danger', dash: true, text: 'chờ event loop' });
  r.step({
    title: 't = 20: R2 tới và phải đứng chờ',
    note: (
      <>
        <p>
          Gói tin của R2 đã tới kernel. Chính xác hơn, nó nằm trong buffer socket: event loop đang kẹt trong JSON.parse nên chưa gọi{' '}
          <code>epoll_wait</code>, chưa ai đọc nó. Hình vẽ để R2 trong hàng macrotask cho dễ nhìn.
        </p>
        <p>R2 chỉ cần 0.2 ms CPU và 50 ms chờ DB, nhưng giờ nó phải đợi parse xong đã.</p>
      </>
    ),
    code: 'pitfalls:@block',
    log: log.net('GET /dashboard (R2) → kernel buffer'),
  });

  s.t = 60;
  s.macro = [
    { id: 'r2', text: 'R2 dashboard', tone: 'dns' },
    { id: 'r3', text: 'R3 health', tone: 'kernel' },
  ];
  s.bars.push({ lane: 2, s: 60, e: P, tone: 'danger', dash: true, text: 'chờ' });
  r.step({
    title: 't = 60: health check cũng kẹt',
    note: (
      <>
        <p>
          Kubernetes gọi <code>GET /health</code>. Liveness probe mặc định <code>timeoutSeconds: 1</code>, <code>failureThreshold: 3</code>. Ở
          đây parse 300 ms nên probe chỉ chậm. Nhưng nếu file 200 MB (parse ~1.2 s) và vài import liên tiếp, probe trượt 3 lần → kubelet{' '}
          <b>giết pod</b> đang làm dở cả import lẫn mọi request khác.
        </p>
      </>
    ),
    code: 'pitfalls:@block',
    log: log.net('GET /health (R3) → kernel buffer'),
  });

  s.t = 150;
  s.macro = [
    { id: 'r2', text: 'R2 dashboard', tone: 'dns' },
    { id: 'r3', text: 'R3 health', tone: 'kernel' },
    { id: 'r4', text: 'R4 dashboard', tone: 'dns' },
  ];
  s.bars.push({ lane: 3, s: 150, e: P, tone: 'danger', dash: true, text: 'chờ' });
  s.pills = [{ text: 'event loop lag: 150 ms và đang tăng', tone: 'danger' }];
  r.step({
    title: 't = 150: hàng đợi dài thêm, CPU 100% một lõi',
    note: (
      <p>
        R4 tới. Thước đo quan trọng ở đây là <b>event loop lag</b>: một timer đặt 10 ms giờ trễ 150 ms. Trên dashboard giám sát, CPU của process
        chỉ là 100% <i>một lõi</i> (12% của máy 8 lõi), trông "rất khoẻ", trong khi mọi request đều đang treo.
      </p>
    ),
    code: 'pitfalls:@block',
    log: log.warn('eventLoopDelay p99=150ms'),
  });

  s.t = P;
  s.stack = ['handler /import', 'res.json()'];
  s.thread = RUN;
  s.bars.push({ lane: 0, s: P, e: P + 1, tone: 'app' });
  s.pills = [{ text: 'import xong: 301 ms', tone: 'ok' }];
  r.step({
    title: 't = 300: parse xong, import trả lời',
    note: (
      <p>
        JSON.parse return, handler trả <code>{'{ imported: 412000 }'}</code>. Bản thân request import không có gì sai: nó cần 300 ms CPU thì
        mất 300 ms. Vấn đề là nó đã lấy 300 ms đó <b>của tất cả mọi người</b>.
      </p>
    ),
    code: 'pitfalls:@cpuHandler',
    log: log.ok('200 POST /import 301ms'),
  });

  s.t = P + 3;
  s.stack = [];
  s.thread = FREE;
  s.macro = [];
  s.io = [
    { id: 'r2db', text: 'R2 SELECT', tone: 'dns', s: P + 1, e: P + 1 + DB },
    { id: 'r4db', text: 'R4 SELECT', tone: 'dns', s: P + 3, e: P + 3 + DB },
  ];
  s.bars.push(
    { lane: 0, s: P + 1, e: P + 2, tone: 'dns' },
    { lane: 0, s: P + 2, e: P + 3, tone: 'kernel' },
    { lane: 1, s: P + 1, e: P + 1 + DB, tone: 'dns' },
    { lane: 2, s: P + 2, e: P + 3, tone: 'kernel' },
    { lane: 3, s: P + 3, e: P + 3 + DB, tone: 'dns' },
  );
  s.pills = [
    { text: 'R2: 331 ms (bình thường 50)', tone: 'danger' },
    { text: 'R3: 243 ms (bình thường 1)', tone: 'danger' },
  ];
  r.step({
    title: 'Event loop thoát kẹt: R2, R3, R4 lần lượt chạy',
    note: (
      <>
        <p>
          Stack trống, event loop gọi <code>epoll_wait</code>, thấy ba socket chờ sẵn, chạy lần lượt. R2 lúc này mới gửi truy vấn DB: nó xong ở
          t = 351, tức <b>331 ms</b> thay vì 50 ms. Health check mất 243 ms thay vì 1 ms. R4: 203 ms thay vì 50.
        </p>
        <p>
          Mọi request chạm vào process trong khoảng 300 ms đó đều bị cộng thêm phần chờ. Nếu import chạy 5 lần mỗi phút, p99 của toàn service
          xấu đi rõ rệt dù không endpoint nào "chậm".
        </p>
      </>
    ),
    code: 'pitfalls:@block',
    log: [log.warn('GET /dashboard (R2) 331ms'), log.warn('GET /health (R3) 243ms')],
  });

  s.pills = [{ text: '1 thread / 0.3 s = tối đa 3.3 import/giây, và lúc đó không gì khác chạy', tone: 'danger' }];
  r.step({
    title: 'Trần thông lượng: 3 import mỗi giây cho cả process',
    note: (
      <>
        <p>
          Một thread, mỗi import giữ nó 0.3 s: process chỉ làm được tối đa 1 / 0.3 ≈ <b>3.3 import/giây</b>, và nếu thật sự có 3 import mỗi giây
          thì event loop bận 100%, mọi request khác chờ vô hạn. Thêm RAM hay tăng pool kết nối DB không giúp gì: nút thắt là một lõi CPU.
        </p>
        <p>
          Với I/O thì ngược lại: request /dashboard chỉ giữ thread ~1 ms, cùng thread đó phục vụ được cỡ 1.000 request/giây. Event loop mạnh với
          việc <i>chờ</i>, yếu với việc <i>tính</i>.
        </p>
      </>
    ),
    code: 'pitfalls:@block',
  });

  s.t = 360;
  s.io = [];
  s.pills = [{ text: 'monitorEventLoopDelay p99 = 300 ms', tone: 'danger' }];
  r.step({
    title: 'Đo: event loop delay và CPU profile',
    note: (
      <>
        <p>
          Node có sẵn <code>perf_hooks.monitorEventLoopDelay()</code>: histogram độ trễ event loop. Xuất p99 ra metrics, cảnh báo khi vượt
          50–100 ms. Muốn biết <i>hàm nào</i> chặn: <code>node --cpu-prof</code> hoặc <code>clinic flame</code>, tìm khung rộng nhất trên flame
          graph.
        </p>
        <p>
          Quy tắc: mọi đoạn code giữa hai await chạy liền một mạch, nên mỗi đoạn như vậy phải ngắn, cỡ dưới vài ms.
        </p>
      </>
    ),
    code: 'pitfalls:@block',
  });

  // Bản sửa: worker thread
  s.t = 0;
  s.lanes = [...s.lanes, { label: 'Worker thread', tone: 'ok' }];
  s.bars = [
    { lane: 0, s: 0, e: 2, tone: 'app' },
    { lane: 4, s: 2, e: P + 2, tone: 'ok', text: 'JSON.parse 50 MB' },
  ];
  s.stack = [];
  s.thread = FREE;
  s.macro = [];
  s.io = [{ id: 'w', text: 'worker: parse', tone: 'ok', s: 2, e: P + 2 }];
  s.pills = [{ text: 'sửa: pool.run(body) → worker', tone: 'ok' }];
  r.step({
    title: 'Sửa: đẩy việc nặng sang worker thread',
    note: (
      <>
        <p>
          Phát lại từ đầu với bản sửa: <code>await pool.run(req.body)</code> (thư viện piscina, dựa trên <code>worker_threads</code>). Thread
          chính chỉ gửi buffer sang worker (2 ms), gặp <code>await</code> và nhả thread như mọi I/O khác.
        </p>
        <p>
          Worker là một V8 isolate riêng chạy trên <b>lõi CPU khác</b>, nên parse 300 ms vẫn tốn 300 ms, nhưng không còn tranh thread với ai.
        </p>
      </>
    ),
    code: 'pitfalls:@offload',
    log: log.app('piscina: task → worker #1'),
  });

  s.t = 160;
  s.bars.push(
    { lane: 0, s: 20, e: 21, tone: 'dns' },
    { lane: 1, s: 20, e: 21 + DB, tone: 'dns' },
    { lane: 0, s: 60, e: 61, tone: 'kernel' },
    { lane: 2, s: 60, e: 61, tone: 'kernel' },
    { lane: 0, s: 150, e: 151, tone: 'dns' },
    { lane: 3, s: 150, e: 151 + DB, tone: 'dns' },
  );
  s.io = [
    { id: 'w', text: 'worker: parse', tone: 'ok', s: 2, e: P + 2 },
    { id: 'r4db', text: 'R4 SELECT', tone: 'dns', s: 151, e: 151 + DB },
  ];
  s.pills = [
    { text: 'R2: 51 ms', tone: 'ok' },
    { text: 'R3: 1 ms', tone: 'ok' },
  ];
  r.step({
    title: 'Trong lúc worker parse, request khác chạy bình thường',
    note: (
      <p>
        R2 tới lúc t = 20 được xử lý ngay, xong sau 51 ms. Health check trả trong 1 ms. R4 cũng vậy. Event loop lag gần 0. Làn Worker vẫn bận
        300 ms, nhưng đó là lõi khác.
      </p>
    ),
    code: 'pitfalls:@offload',
    log: [log.ok('GET /dashboard (R2) 51ms'), log.ok('GET /health (R3) 1ms')],
  });

  s.t = P + 3;
  s.stack = ['handler /import · khúc 2', 'res.json()'];
  s.thread = RUN;
  s.micro = [];
  s.io = [];
  s.bars.push({ lane: 0, s: P + 2, e: P + 3, tone: 'ok' });
  s.pills = [{ text: 'import: 303 ms · không ai bị vạ lây', tone: 'ok' }];
  r.step({
    title: 't = 302: worker gửi kết quả về, handler chạy tiếp',
    note: (
      <p>
        Worker gửi kết quả qua <code>postMessage</code>: với event loop, đó chỉ là một sự kiện I/O nữa, Promise của <code>pool.run</code> resolve
        và khúc sau await của handler chạy. Import mất 303 ms (thêm chút chi phí chuyển dữ liệu), mọi request khác giữ nguyên độ trễ.
      </p>
    ),
    code: 'pitfalls:@offload,@cpuHandler',
    log: log.ok('200 POST /import 303ms'),
  });

  s.stack = [];
  s.thread = FREE;
  s.pills = [{ text: 'worker: chuyển ArrayBuffer, pool = số lõi − 1', tone: 'kernel' }];
  r.step({
    title: 'Chi phí và lựa chọn khác',
    note: (
      <>
        <p>
          Worker không miễn phí: dữ liệu gửi qua <code>postMessage</code> bị sao chép (structured clone), trừ khi chuyển quyền sở hữu{' '}
          <code>ArrayBuffer</code> (transfer). Kết quả 412.000 object khi gửi về cũng bị sao chép. Pool nên cỡ số lõi − 1, và cần giới hạn
          hàng đợi để 100 lần import cùng lúc không ăn hết RAM.
        </p>
        <p>
          Cách khác: parse <b>dạng stream</b> (<code>stream-json</code>), xử lý từng phần tử và <code>await</code> xen giữa; hoặc đẩy việc import ra
          job nền hẳn, trả 202 Accepted.
        </p>
      </>
    ),
    code: 'pitfalls:@offload',
  });

  s.pills = [{ text: 'await setImmediate() mỗi 1.000 dòng', tone: 'app' }];
  r.step({
    title: 'Cách thứ ba: chia nhỏ và nhường lượt',
    note: (
      <>
        <p>
          Nếu việc nặng là một vòng lặp do ta viết (xử lý 412.000 dòng đã parse), có thể chia lô: cứ 1.000 dòng thì{' '}
          <code>await new Promise(r =&gt; setImmediate(r))</code>. Mỗi lần như vậy hàm bị cắt, event loop được phục vụ các request đang chờ rồi
          mới quay lại. Mỗi lô ~1 ms thì độ trễ của người khác chỉ tăng ~1 ms.
        </p>
        <p>
          Cách này không áp dụng được cho <code>JSON.parse</code> (một lời gọi native không chia được) và làm việc nặng chậm hơn chút. Tổng CPU
          không đổi: vẫn chỉ một lõi.
        </p>
      </>
    ),
    code: 'pitfalls:@offload',
  });

  s.pills = [{ text: 'Go: preempt được · Java virtual thread: không chia lượt', tone: 'app' }];
  r.step({
    title: 'Go và Java có bị không?',
    note: (
      <>
        <p>
          <b>Go</b>: từ 1.14 runtime ngắt được goroutine chạy vòng lặp dài (async preemption), và có GOMAXPROCS thread chạy Go song song, nên một
          việc nặng chỉ chiếm một P. Nhưng nếu container giới hạn 1 CPU thì GOMAXPROCS là 1 (từ Go 1.25 runtime tự đọc giới hạn cgroup), mọi
          goroutine lại chia nhau một làn.
        </p>
        <p>
          <b>Java virtual thread</b> <i>không</i> bị chia lượt theo thời gian: việc CPU nặng giữ carrier thread (mặc định bằng số lõi) tới khi gặp
          điểm chặn hoặc xong. 8 import cùng lúc trên máy 8 lõi là mọi virtual thread khác đứng. Việc tính toán nên chạy trên pool platform
          thread riêng cỡ số lõi.
        </p>
      </>
    ),
    code: 'pitfalls:@block,@offload',
  });

  s.pills = [{ text: 'C#: thread pool starvation · Rust: spawn_blocking', tone: 'app' }];
  r.step({
    title: 'C# và Rust có bị không?',
    note: (
      <>
        <p>
          <b>C#</b>: việc nặng giữ một thread của ThreadPool. Vài chục việc như vậy (hoặc gọi <code>.Result</code> trên Task để "đợi cho chắc")
          gây <i>thread pool starvation</i>: pool chỉ thêm khoảng 1–2 thread mỗi giây, các continuation sau await phải xếp hàng chờ thread.
        </p>
        <p>
          <b>Rust tokio</b>: mỗi worker thread chạy nhiều task; một task tính 300 ms không có <code>.await</code> thì mọi task trong hàng đợi của
          worker đó đứng (work stealing chỉ cứu được phần nào). Dùng <code>tokio::task::spawn_blocking</code> hoặc rayon cho việc nặng.
        </p>
      </>
    ),
    code: 'pitfalls:@block,@offload',
  });

  s.pills = [{ text: 'readFileSync · bcrypt sync · ReDoS · sort 1M', tone: 'danger' }];
  r.step({
    title: 'Những thứ hay chặn event loop',
    note: (
      <p>
        Các hàm <code>*Sync</code> (<code>fs.readFileSync</code>, <code>crypto.pbkdf2Sync</code>, <code>zlib.gzipSync</code>), bcrypt bản sync
        với cost 12 (~250 ms), regex bị backtracking thảm hoạ (ReDoS) trên input của người dùng, <code>JSON.stringify</code> một response vài chục
        MB, sắp xếp mảng triệu phần tử, vòng lặp tính toán trong handler. Tất cả đều trông vô hại trong môi trường dev với dữ liệu nhỏ.
      </p>
    ),
    code: 'pitfalls:@block',
  });

  s.pills = [
    { text: 'trên event loop: R2 331 ms', tone: 'danger' },
    { text: 'qua worker: R2 51 ms', tone: 'ok' },
  ];
  r.step({
    title: 'Tổng kết: hàm CPU nặng',
    note: (
      <>
        <p>
          await chỉ nhả thread <b>khi gặp await</b>. Việc CPU đồng bộ không có await nào, nên trên event loop nó chặn mọi request của cả
          process. Đo bằng event loop delay, sửa bằng worker thread, stream, hoặc job nền.
        </p>
        <p>Thử lại các kịch bản khác trong tab Thử nghiệm để so: chờ I/O thì await giúp được, tính toán thì không.</p>
      </>
    ),
    code: 'pitfalls:@cpuHandler,@offload',
    log: log.ok('CPU nặng: tách khỏi event loop'),
  });
  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const GX = 135;
const GW = 795;

function niceStep(tmax: number) {
  const raw = tmax / 6;
  for (const c of [10, 20, 25, 50, 100, 200, 250, 500, 1000]) if (c >= raw) return c;
  return 1000;
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const unit = GW / s.tmax;
  const hasGrid = !!s.grid;
  const y0 = hasGrid ? 374 : 284;
  const laneY = (i: number) => y0 + i * 32;
  const lanesBottom = laneY(s.lanes.length) - 6;
  const step = niceStep(s.tmax);
  const ticks: number[] = [];
  for (let v = 0; v <= s.tmax + 0.1; v += step) ticks.push(v);

  // vị trí pill
  let px = 20;
  const pills = s.pills.map((p) => {
    const w = textWidth(p.text) + 14;
    const x = px;
    px += w + 12;
    return { ...p, x };
  });

  const flying = s.grid ? s.grid.filter((g) => g === 1).length : 0;
  const doneN = s.grid ? s.grid.filter((g) => g === 2).length : 0;

  return (
    <Stage label="async/await: call stack, hàng đợi và timeline">
      <Label x={20} y={30} size={18} weight={700}>
        {s.title}
      </Label>
      <Label x={940} y={30} size={18} weight={700} anchor="end" mono>
        t = {s.t} ms
      </Label>

      {/* Call stack */}
      <Box x={20} y={46} w={230} h={202} title="Call stack" sub={s.thread.text} tone={s.thread.tone} active={s.stack.length > 0} />
      {s.stack.length === 0 && (
        <Label x={135} y={200} anchor="middle" size={13} tone="muted">
          (trống)
        </Label>
      )}
      {s.stack.slice(0, 4).map((f, i) => {
        const y = 236 - (i + 1) * 30 + 4;
        const top = i === s.stack.length - 1;
        return (
          <g key={`${i}-${f}`} className={`tone-${top ? 'app' : 'muted'}`}>
            <rect x={32} y={y} width={206} height={26} rx={5} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: top ? 2 : 1.2 }} />
            <text x={135} y={y + 17} textAnchor="middle" fontSize={11.5} className="mono">
              {f}
            </text>
          </g>
        );
      })}

      {/* Hàng đợi */}
      <Box x={270} y={46} w={330} h={94} title="Microtask queue" sub="Promise xong → chạy tiếp sau await" tone="app" active={s.micro.length > 0} />
      <Slots x={282} y={100} items={s.micro} slotW={100} slotH={28} capacity={3} tone="app" />
      <Box x={270} y={154} w={330} h={94} title="Macrotask queue" sub="I/O callback, timer, request mới" tone="kernel" active={s.macro.length > 0} />
      <Slots x={282} y={208} items={s.macro} slotW={100} slotH={28} capacity={3} tone="kernel" />
      <Wire from={[268, 114]} to={[252, 114]} arrow="end" tone="app" />
      <Wire from={[268, 222]} to={[252, 222]} arrow="end" tone="kernel" />

      {/* I/O đang chờ */}
      <Box x={620} y={46} w={320} h={202} title="Đang chờ I/O" sub="kernel/libuv giữ, không tốn thread" tone="net" active={s.io.length > 0} />
      {s.io.length === 0 && (
        <Label x={780} y={170} anchor="middle" size={13} tone="muted">
          (không có)
        </Label>
      )}
      {s.io.slice(0, 5).map((io, i) => {
        const y = 98 + i * 28;
        const frac = Math.max(0, Math.min(1, (s.t - io.s) / Math.max(1, io.e - io.s)));
        const tone: Tone = io.err ? 'danger' : frac >= 1 ? 'ok' : io.tone;
        return (
          <g key={io.id} className={`tone-${tone}`}>
            <text x={632} y={y + 12} fontSize={11} className="mono" style={{ fill: 'var(--tone)' }}>
              {io.text}
            </text>
            <rect x={770} y={y + 2} width={156} height={12} rx={4} style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 1.2 }} />
            <rect x={770} y={y + 2} width={156 * (io.err ? 1 : frac)} height={12} rx={4} style={{ fill: 'var(--tone)', opacity: 0.55, transition: 'width var(--dur)' }} />
          </g>
        );
      })}

      {/* Lưới sản phẩm (kịch bản vòng lặp) */}
      {s.grid && (
        <>
          <Label x={20} y={272} size={13} weight={600}>
            {s.grid.length} sản phẩm · đang chờ {flying} · xong {doneN}
          </Label>
          {s.grid.map((g, i) => {
            const tone: Tone = g === 2 ? 'ok' : g === 1 ? 'net' : 'muted';
            const x = 20 + (i % 25) * 36.6;
            const y = 282 + Math.floor(i / 25) * 36;
            return (
              <g key={i} className={`tone-${tone}`}>
                <rect x={x} y={y} width={32} height={30} rx={5} style={{ fill: g ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeWidth: g === 1 ? 2.2 : 1.2 }} />
                <text x={x + 16} y={y + 19} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--tone)' }}>
                  {i + 1}
                </text>
              </g>
            );
          })}
        </>
      )}

      {/* Timeline */}
      <Label x={20} y={y0 - 10} size={13} weight={600}>
        Timeline (ms)
      </Label>
      {s.lanes.map((ln, i) => (
        <g key={`lane-${i}`}>
          <Label x={20} y={laneY(i) + 17} size={13} tone={ln.tone}>
            {ln.label}
          </Label>
          <rect x={GX} y={laneY(i)} width={GW} height={24} rx={4} style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '3 4' }} />
        </g>
      ))}
      {s.bars.map((b, i) => {
        const x = GX + b.s * unit;
        const w = Math.max(3, (b.e - b.s) * unit);
        const fits = b.text && textWidth(b.text, 10.5) + 8 < w;
        return (
          <g key={`bar-${i}`} className={`tone-${b.tone}`}>
            <rect
              x={x}
              y={laneY(b.lane) + 2}
              width={w}
              height={20}
              rx={3}
              style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.3, strokeDasharray: b.dash ? '4 3' : undefined }}
            />
            {fits && (
              <text x={x + w / 2} y={laneY(b.lane) + 16} textAnchor="middle" fontSize={10.5} className="mono" style={{ fill: 'var(--tone)' }}>
                {b.text}
              </text>
            )}
          </g>
        );
      })}
      {ticks.map((v) => (
        <text key={`tk-${v}`} x={GX + v * unit} y={lanesBottom + 16} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
          {v}
        </text>
      ))}
      {s.t <= s.tmax && (
        <line
          x1={GX + s.t * unit}
          x2={GX + s.t * unit}
          y1={y0 - 4}
          y2={lanesBottom + 2}
          style={{ stroke: 'var(--c-danger)', strokeWidth: 2, transition: 'all var(--dur)' }}
        />
      )}

      {pills.map((p, i) => (
        <Pill key={`p-${i}-${p.text}`} x={p.x} y={Math.min(510, lanesBottom + 40)} text={p.text} tone={p.tone} solid={p.tone === 'danger'} />
      ))}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần async/await?</h2>
      <p>
        Một request backend điển hình dành 95–99% thời gian để <b>chờ</b>: chờ database, chờ Redis, chờ API khác. Nếu mỗi request giữ một
        thread trong lúc chờ (mô hình chặn), 10.000 request đồng thời cần 10.000 thread, mỗi thread tốn stack và chi phí chuyển ngữ cảnh. Async
        cho phép một thread (Node.js) hoặc vài thread (C#, Rust tokio) phục vụ hàng chục nghìn request, vì <b>không ai giữ thread khi đang chờ</b>.
      </p>
      <p>
        Trước async/await là callback lồng nhau ("callback hell") và chuỗi <code>.then()</code>. async/await cho phép viết code trông tuần tự
        nhưng chạy không chặn. Cơ chế epoll bên dưới xem ở bài <a href="#/lesson/event-loop">Event loop & epoll</a>; bài này nói về tầng ngôn
        ngữ: chuyện gì xảy ra với <i>hàm của bạn</i> khi gặp <code>await</code>.
      </p>

      <h2>await hoạt động thế nào</h2>
      <ul>
        <li>
          <b>Trong JavaScript/C#</b>, gọi hàm async chạy ngay tới khi gặp await cần chờ, rồi trả Promise/Task. Rust khác: gọi hàm chỉ tạo
          Future, thân hàm bắt đầu khi executor poll. Java không có từ khoá async/await.
        </li>
        <li>
          <b>await trên một Promise chưa xong</b>: lưu vị trí và biến cục bộ vào một đối tượng trên heap, đăng ký continuation, rồi{' '}
          <b>return</b>. Không có thread mới, thread hiện tại được trả về cho event loop.
        </li>
        <li>
          <b>Trong JavaScript, khi Promise xong</b>: continuation được xếp vào hàng <b>microtask</b>. Event loop chạy một macrotask (callback I/O, timer), rồi rút
          cạn mọi microtask, rồi mới tới macrotask kế tiếp.
        </li>
        <li>
          Trình biên dịch biến hàm thành <b>máy trạng thái</b>: C# sinh struct <code>IAsyncStateMachine</code>, Rust sinh một <code>enum</code>{' '}
          có mỗi biến thể cho mỗi điểm await, V8 lưu khung hàm như generator.
        </li>
      </ul>

      <h2>Năm runtime, cùng một ý tưởng</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Node.js</th>
            <th>Go</th>
            <th>Java 21+</th>
            <th>C#</th>
            <th>Rust (tokio)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Đơn vị chờ</td>
            <td>Promise</td>
            <td>goroutine</td>
            <td>virtual thread / CompletableFuture</td>
            <td>Task</td>
            <td>Future</td>
          </tr>
          <tr>
            <td>Có từ khoá await?</td>
            <td>có</td>
            <td>không, code trông chặn</td>
            <td>không (virtual thread)</td>
            <td>có</td>
            <td>có (.await)</td>
          </tr>
          <tr>
            <td>Bắt đầu chạy khi</td>
            <td>gọi hàm (nóng)</td>
            <td>lệnh go</td>
            <td>submit / start</td>
            <td>gọi hàm (nóng)</td>
            <td>được poll (lười)</td>
          </tr>
          <tr>
            <td>Chạy JS/code trên</td>
            <td>1 thread</td>
            <td>GOMAXPROCS thread</td>
            <td>carrier = số lõi</td>
            <td>ThreadPool tự điều chỉnh</td>
            <td>worker = số lõi</td>
          </tr>
          <tr>
            <td>Chờ nhiều việc</td>
            <td>Promise.all</td>
            <td>errgroup</td>
            <td>allOf / StructuredTaskScope</td>
            <td>Task.WhenAll</td>
            <td>join! / try_join!</td>
          </tr>
          <tr>
            <td>Việc CPU nặng</td>
            <td>chặn cả process</td>
            <td>bị preempt, chiếm 1 P</td>
            <td>giữ carrier, không chia lượt</td>
            <td>giữ thread pool</td>
            <td>chặn worker → spawn_blocking</td>
          </tr>
          <tr>
            <td>Quên await</td>
            <td>unhandledRejection → crash</td>
            <td>lỗi bị bỏ, ctx bị huỷ</td>
            <td>exception nằm im trong future</td>
            <td>unobserved, nuốt lặng lẽ</td>
            <td>future không bao giờ chạy</td>
          </tr>
        </tbody>
      </table>
      <p>
        Mô hình M:N của Go và Java được phân tích kỹ ở bài <a href="#/lesson/green-threads">Goroutine & virtual thread</a>.
      </p>

      <h2>Ba con số của dashboard</h2>
      <table>
        <thead>
          <tr>
            <th>Cách viết</th>
            <th>Độ trễ</th>
            <th>Request đang bay / người dùng</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>await tuần tự (3 nguồn)</td>
            <td>50 + 80 + 10 = 140 ms</td>
            <td>1</td>
          </tr>
          <tr>
            <td>Promise.all (3 nguồn)</td>
            <td>max = 80 ms</td>
            <td>3</td>
          </tr>
          <tr>
            <td>for + await (50 sản phẩm)</td>
            <td>50 × 80 = 4.000 ms</td>
            <td>1</td>
          </tr>
          <tr>
            <td>Promise.all (50 sản phẩm)</td>
            <td>80 ms</td>
            <td>50 (× số người dùng)</td>
          </tr>
          <tr>
            <td>p-limit(10) (50 sản phẩm)</td>
            <td>5 × 80 = 400 ms</td>
            <td>10</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp và hiểu nhầm</h2>
      <ul>
        <li>
          <b>"async là chạy song song"</b>. Không: async là <i>không chặn thread</i>. Hai await liên tiếp vẫn tuần tự. Muốn song song phải bắt đầu
          các việc trước rồi mới chờ.
        </li>
        <li>
          <b>"await tạo thread mới"</b>. Không. Trong Node mọi thứ vẫn trên một thread; trong C# phần sau await có thể chạy trên thread khác của pool,
          nhưng không có thread nào được tạo ra để <i>chờ</i>.
        </li>
        <li>
          <b>Song song không giới hạn</b>: <code>Promise.all(items.map(call))</code> với danh sách do người dùng kiểm soát là cách tự DDoS đối tác
          hoặc vét cạn <a href="#/lesson/connection-pool">connection pool</a>.
        </li>
        <li>
          <b>Floating promise</b>: quên await, <code>forEach(async …)</code>, <code>map</code> không <code>Promise.all</code>. Lỗi mất dấu, dữ liệu
          ghi thiếu, test flaky.
        </li>
        <li>
          <b>Việc CPU trên event loop</b>: không có await nào nghĩa là không nhả thread. Async không biến tính toán thành không chặn.
        </li>
        <li>
          <b>Sync-over-async</b> trong C#/Java: gọi <code>.Result</code>, <code>.Wait()</code>, <code>.join()</code> trên thread của pool để "đợi
          cho chắc" chặn chính thread đó; nhiều request làm vậy cùng lúc gây thread pool starvation.
        </li>
        <li>
          <b>Rust: tạo future rồi không poll</b>. <code>let a = f(); let b = g();</code> chưa làm gì cả; await lần lượt thì tuần tự.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Node: thứ tự microtask vs macrotask
node -e "setTimeout(()=>console.log('timer'));Promise.resolve().then(()=>console.log('micro'));console.log('sync')"
# → sync, micro, timer

# Node: đo event loop lag
node -e "const h=require('perf_hooks').monitorEventLoopDelay();h.enable();setTimeout(()=>console.log(h.percentile(99)/1e6,'ms'),2000)"
node --cpu-prof app.js          # flame graph: tìm hàm đồng bộ chiếm thread lâu
npx eslint --rule '@typescript-eslint/no-floating-promises: error' src/

# Go: goroutine đang ở đâu, profile CPU
curl localhost:6060/debug/pprof/goroutine?debug=1
# Java 21–23: virtual thread bị ghim carrier (JDK mới dùng JFR)
java -Djdk.tracePinnedThreads=full ...   (hoặc JFR event jdk.VirtualThreadPinned)
# .NET: hàng đợi thread pool dài = starvation
dotnet-counters monitor -n MyApi System.Runtime   # ThreadPool Queue Length
# Rust: task nào chiếm worker lâu
tokio-console`}</code>
      </pre>
      <p>
        Trên trace phân tán (OpenTelemetry), await tuần tự hiện thành các span con xếp bậc thang; song song hiện thành các span chồng nhau. Đó
        là cách nhanh nhất để tìm "await thừa" trong một endpoint chậm. Liên quan: <a href="#/lesson/io-models">các mô hình I/O</a>,{' '}
        <a href="#/lesson/thread-pool">thread pool</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'async-await',
  section: 'runtime',
  order: 403,
  level: 'Junior',
  title: 'Promise, async/await & coroutine',
  short: 'async/await',
  summary:
    'await không chặn thread mà cắt hàm thành nhiều khúc nối tiếp: vì sao await tuần tự trong vòng lặp chậm gấp N lần, quên await làm mất lỗi, và một hàm đồng bộ nặng làm đứng cả server.',
  code: [
    { name: 'dashboard', lang: 'go', source: '', variants: DASH, caption: 'Handler GET /dashboard: tuần tự và song song' },
    { name: 'pitfalls', lang: 'go', source: '', variants: PIT, caption: 'Ba lỗi hay gặp: vòng lặp, quên await, việc CPU nặng' },
    { name: 'machine', lang: 'text', source: MACHINE, caption: 'Bên dưới await: máy trạng thái (giả mã)' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'seq', label: '1. await tuần tự (140 ms)' },
        { value: 'par', label: '2. Song song: Promise.all' },
        { value: 'loop', label: '3. await trong vòng lặp' },
        { value: 'noawait', label: '4. Quên await' },
        { value: 'cpu', label: '5. Hàm CPU nặng chặn event loop' },
      ],
    },
    { key: 'items', label: 'Số sản phẩm (kịch bản 3)', type: 'range', min: 10, max: 50, step: 10 },
    {
      key: 'limit',
      label: 'Giới hạn song song (kịch bản 3)',
      type: 'select',
      options: [
        { value: '1', label: '1 (= tuần tự)' },
        { value: '5', label: '5' },
        { value: '10', label: '10' },
        { value: 'all', label: 'Không giới hạn' },
      ],
    },
  ],
  defaults: { scenario: 'seq', items: 30, limit: '5' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Code JS đang chạy / microtask' },
    { tone: 'kernel', label: 'Macrotask, callback I/O' },
    { tone: 'dns', label: 'PostgreSQL' },
    { tone: 'net', label: 'API đối tác' },
    { tone: 'hw', label: 'Redis' },
    { tone: 'danger', label: 'Chờ vô ích / lỗi' },
  ],
};

export default lesson;
