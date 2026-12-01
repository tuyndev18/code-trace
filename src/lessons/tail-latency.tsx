import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Stage } from '../viz/primitives';

/* ---------------- Mô hình độ trễ ---------------- */

/** Một backend: (1 − q) request nhanh, log-normal trung vị 10 ms; q request chậm: 200 ms + Exp(150 ms). */
const MED = 10;
const SIG = 0.35;
const SLOW_MIN = 200;
const SLOW_EXP = 150;
/** Ngưỡng hedge ≈ p95 của backend khi khoẻ (q = 1%). */
const HEDGE = 18;
/** Deadline của cả trang. */
const DEADLINE = 100;
/** Budget: tối đa 10% lời gọi được hedge. */
const BUDGET = 0.1;

type Strat = 'none' | 'hedge' | 'full';
const STRAT_NAME: Record<Strat, string> = {
  none: 'không giảm thiểu',
  hedge: 'hedged sau p95',
  full: 'hedge + huỷ + deadline',
};

function erf(x: number) {
  const s = Math.sign(x);
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}
const Phi = (z: number) => 0.5 * (1 + erf(z / Math.SQRT2));

/** P(một lời gọi > t ms), không giảm thiểu. */
function surv(t: number, q: number) {
  if (t <= 0) return 1;
  const fast = 1 - Phi(Math.log(t / MED) / SIG);
  const slow = t <= SLOW_MIN ? 1 : Math.exp(-(t - SLOW_MIN) / SLOW_EXP);
  return (1 - q) * fast + q * slow;
}

/** P(một lời gọi > t ms) khi hedge sau HEDGE ms tới một replica độc lập. */
function survCall(t: number, q: number, strat: Strat) {
  if (strat === 'none' || t <= HEDGE) return surv(t, q);
  return surv(t, q) * surv(t - HEDGE, q);
}

/** P(trang > t ms) khi chờ đủ N lời gọi song song. */
const survPage = (t: number, q: number, n: number, strat: Strat) => 1 - Math.pow(1 - survCall(t, q, strat), n);

/** Percentile p của trang (ms). Với deadline: không vượt DEADLINE. */
function pagePct(p: number, q: number, n: number, strat: Strat) {
  let lo = 0.5;
  let hi = 20000;
  for (let i = 0; i < 80; i++) {
    const m = Math.sqrt(lo * hi);
    if (1 - survPage(m, q, n, strat) >= p + 1e-9) hi = m;
    else lo = m;
  }
  return strat === 'full' ? Math.min(hi, DEADLINE) : hi;
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ms = (x: number) => (x >= 1000 ? `${(x / 1000).toFixed(2)} s` : `${Math.round(x)} ms`);
const pc = (x: number) => (x >= 0.995 ? `${(x * 100).toFixed(1)}%` : x >= 0.1 ? `${(x * 100).toFixed(1)}%` : x >= 0.001 ? `${(x * 100).toFixed(2)}%` : `${(x * 100).toFixed(3)}%`);

/* ---------------- Code ---------------- */

const HOME: CodeFile['variants'] = {
  go: {
    file: 'home.go',
    source: `// home.go: fan-out N backend (gRPC), hedge sau 18 ms, deadline 100 ms cho cả trang
func (s *Server) Home(w http.ResponseWriter, r *http.Request) { «home»
	ctx, cancel := context.WithTimeout(r.Context(), 100*time.Millisecond) // deadline cả trang «deadline»
	defer cancel() «deadline»
	widgets := make([]*pb.Widget, len(s.backends)) «fanout»
	var g errgroup.Group «fanout»
	for i, b := range s.backends { «fanout»
		g.Go(func() error { «fanout»
			x, err := hedged(ctx, b, 18*time.Millisecond) «call»
			if err == nil { widgets[i] = x } // lỗi/quá hạn → bỏ ô này «partial»
			return nil «partial»
		})
	}
	g.Wait() «wait»
	render(w, widgets) // thiếu ô thì trả kết quả một phần «wait,partial»
}

func hedged(ctx context.Context, b Backend, delay time.Duration) (*pb.Widget, error) { «hedge»
	ctx, cancel := context.WithCancel(ctx) // gRPC gửi kèm deadline còn lại (grpc-timeout) «deadline»
	defer cancel() // ai về trước thì huỷ bản còn lại «cancel»
	ch := make(chan result, 2) «hedge»
	call := func(c pb.WidgetClient) { x, err := c.Get(ctx, b.Req); ch <- result{x, err} } «hedge»
	go call(b.Primary) «primary»
	select {
	case r := <-ch: «primary»
		return r.w, r.err «primary»
	case <-time.After(delay): // quá ~p95 mà chưa về «trigger»
		if budget.Allow() { go call(b.Replica) } // gửi bản sao tới replica khác «backup,budget»
	}
	r := <-ch // lấy kết quả về trước «first»
	return r.w, r.err «first»
}
`,
  },
  node: {
    file: 'home.ts',
    source: `// home.ts: fan-out N backend, hedge sau 18 ms, deadline 100 ms cho cả trang
import { setTimeout as sleep } from "node:timers/promises";

app.get("/home", async (req, res) => { «home»
  const deadline = AbortSignal.timeout(100); // deadline cả trang «deadline»
  const settled = await Promise.allSettled( «fanout,wait»
    backends.map((b) => hedged(b, 18, deadline)), // song song «fanout,call»
  ); «wait»
  // quá hạn/lỗi → ô null: trả kết quả một phần «partial»
  res.json(settled.map((s) => (s.status === "fulfilled" ? s.value : null))); «partial»
});

async function hedged(b: Backend, delayMs: number, deadline: AbortSignal) { «hedge»
  const loser = new AbortController(); «cancel»
  const signal = AbortSignal.any([deadline, loser.signal]); «cancel,deadline»
  const call = (url: string) => fetch(url, { signal }).then((r) => r.json()); «hedge»
  const primary = call(b.primary); «primary»
  const backup = sleep(delayMs, undefined, { signal }).then(() => { // quá ~p95 «trigger»
    if (!budget.tryTake()) return primary; // hết budget: chờ bản gốc «budget»
    return call(b.replica); // gửi bản sao tới replica khác «backup»
  });
  try {
    return await Promise.any([primary, backup]); // về trước thắng «first»
  } finally {
    loser.abort(); // huỷ bản còn lại (fetch + timer) «cancel»
  }
}
`,
  },
  java: {
    file: 'HomeController.java',
    source: `// HomeController.java: fan-out N backend, hedge sau 18 ms, deadline 100 ms
@GetMapping("/home") «home»
List<Widget> home() { «home»
  var calls = backends.stream() «fanout»
      .map(b -> hedged(b, 18, 100).exceptionally(e -> null)) // quá hạn/lỗi → bỏ ô «call,partial»
      .toList(); «fanout»
  CompletableFuture.allOf(calls.toArray(CompletableFuture[]::new)).join(); «wait»
  return calls.stream().map(CompletableFuture::join).toList(); // kết quả một phần «wait,partial»
}

CompletableFuture<Widget> hedged(Backend b, long delayMs, long deadlineMs) { «hedge»
  var sent = new CopyOnWriteArrayList<CompletableFuture<Widget>>(); «hedge»
  var first = new CompletableFuture<Widget>().orTimeout(deadlineMs, MILLISECONDS); «deadline»
  Consumer<URI> send = uri -> { «hedge»
    var f = client.get(uri, deadlineMs); // header X-Request-Deadline cho tầng dưới «hedge,deadline»
    sent.add(f); «hedge»
    f.thenAccept(first::complete); // ai về trước thắng «first»
  };
  send.accept(b.primary()); «primary»
  scheduler.schedule(() -> { // quá ~p95 mà chưa về «trigger»
    if (!first.isDone() && budget.tryAcquire()) send.accept(b.replica()); // bản sao «backup,budget»
  }, delayMs, MILLISECONDS); «trigger»
  return first.whenComplete((w, e) -> sent.forEach(f -> f.cancel(true))); // huỷ bản thua «cancel»
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: fan-out N backend, hedge sau 18 ms, deadline 100 ms cho cả trang
app.MapGet("/home", async (HttpContext http) => { «home»
    using var deadline = CancellationTokenSource.CreateLinkedTokenSource(http.RequestAborted); «deadline»
    deadline.CancelAfter(TimeSpan.FromMilliseconds(100)); // deadline cả trang «deadline»
    var tasks = backends.Select(b => Hedged(b, 18, deadline.Token)); // song song «fanout,call»
    var widgets = await Task.WhenAll(tasks); «wait»
    return Results.Ok(widgets); // ô null = quá hạn: kết quả một phần «partial»
});

static async Task<Widget?> Hedged(Backend b, int delayMs, CancellationToken deadline) «hedge»
{
    using var loser = CancellationTokenSource.CreateLinkedTokenSource(deadline); «cancel»
    try
    {
        var primary = b.GetAsync(b.Primary, loser.Token); // token + header deadline «primary»
        var delay = Task.Delay(delayMs, loser.Token); «trigger»
        if (await Task.WhenAny(primary, delay) == primary) return await primary; «primary»
        if (!Budget.TryAcquire()) return await primary; // hết budget: chờ bản gốc «budget»
        var backup = b.GetAsync(b.Replica, loser.Token); // quá ~p95: gửi bản sao «backup»
        return await await Task.WhenAny(primary, backup); // về trước thắng «first»
    }
    catch (OperationCanceledException) { return null; } // quá deadline → bỏ ô này «partial»
    finally { loser.Cancel(); } // huỷ bản còn lại «cancel»
}
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: fan-out N backend, hedge sau 18 ms, deadline 100 ms cho cả trang
async fn home(State(app): State<App>) -> Json<Vec<Option<Widget>>> { «home»
    let deadline = Instant::now() + Duration::from_millis(100); // deadline cả trang «deadline»
    let calls = app.backends.iter().map(|b| { «fanout»
        timeout_at(deadline, hedged(b, Duration::from_millis(18), &app.budget)) // hết hạn → drop = huỷ «call,deadline»
    }); «fanout»
    let results = join_all(calls).await; «wait»
    Json(results.into_iter().map(|r| r.ok().and_then(Result::ok)).collect()) // None: kết quả một phần «partial»
}

async fn hedged(b: &Backend, delay: Duration, budget: &Budget) -> Result<Widget, Error> { «hedge»
    let primary = b.get(&b.primary); // tonic: grpc-timeout = deadline còn lại «primary»
    tokio::pin!(primary); «primary»
    tokio::select! {
        r = &mut primary => return r, «primary»
        _ = sleep(delay) => {} // quá ~p95 mà chưa về «trigger»
    }
    if !budget.try_acquire() { return primary.await; } // hết budget: chờ bản gốc «budget»
    let backup = b.get(&b.replica); // gửi bản sao tới replica khác «backup»
    tokio::select! { // về trước thắng; future thua bị drop = huỷ «first,cancel»
        r = primary => r, «first»
        r = backup => r, «first»
    }
}
`,
  },
};

const MATH = `# 1 backend: 99% nhanh (~10 ms), q = 1% chậm (≥ 200 ms)
P(1 lời gọi chậm) = q          → p50 = 10 ms, p99 = 200 ms
# Trang gọi song song N backend, chờ đủ N: độ trễ = max
P(trang nhanh) = (1 − q)^N
P(trang chậm)  = 1 − (1 − q)^N
  N = 10  → 1 − 0.99^10  =  9.6%
  N = 50  → 1 − 0.99^50  = 39.5%
  N = 100 → 1 − 0.99^100 = 63.4%
p50 trang = p99 backend khi 0.99^N = 0.5 → N ≈ 69
# Hedge sau d = p95 ≈ 18 ms, replica độc lập
P(lời gọi > t) = P(X > t) · P(X' > t − d)    (t > d)
P(lời gọi > 200 ms) ≈ q · q = 0.01%
  N = 100 → 1 − 0.9999^100 ≈ 1%
tải thêm = P(X > d) ≈ 5%       (budget: tối đa 10%)
# Deadline D = 100 ms cho cả trang
P(trang thiếu ô) = 1 − (1 − P(lời gọi > D))^N
`;
const lineOf = (needle: string) => MATH.split('\n').findIndex((l) => l.includes(needle)) + 1;
const M = (a: string, b?: string) => `tail-math.txt:${lineOf(a)}${b ? `-${lineOf(b)}` : ''}`;

/* ---------------- State ---------------- */

type Cell = 'wait' | 'fast' | 'slow' | 'hedged' | 'cut' | 'idle';

interface Row {
  id: string;
  lat: number;
  slow: boolean;
  /** Lời gọi có bị hedge không (lat > HEDGE). */
  hedge: boolean;
  hedgeLat: number;
  /** Lúc lời gọi kết thúc trong chiến lược đang xem. */
  end: number;
  won: 'primary' | 'backup';
}

interface S {
  cells: Cell[];
  rows: Row[];
  cursor: number;
  strat: Strat | 'none';
  cancel: boolean;
  markHedge: boolean;
  markDeadline: boolean;
  pageDone: number | null;
  curves: { backend: boolean; page: boolean; mitig: boolean };
  panel: 'curve' | 'table';
  table: { title: string; head: string[]; rows: string[][]; hl: number[]; tone: Tone };
  banner: { text: string; tone: Tone } | null;
}

function build(inputs: Record<string, unknown>) {
  const n = Number(inputs.n ?? 50);
  const strat = (['none', 'hedge', 'full'].includes(String(inputs.strategy)) ? String(inputs.strategy) : 'none') as Strat;
  const q = Number(inputs.slow ?? 0.01);
  const qTxt = `${Math.round(q * 100)}%`;

  /* ----- một lần tải trang "xui" để minh hoạ ----- */
  const r0 = rng(1000 + n * 7 + Math.round(q * 1000));
  const normal = () => {
    const u = Math.max(1e-9, r0());
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r0());
  };
  const fastLat = () => Math.max(3, MED * Math.exp(SIG * normal()));
  const kSlow = Math.max(1, Math.round(q * n));
  const slowIdx = new Set<number>();
  while (slowIdx.size < Math.min(kSlow, n)) slowIdx.add(Math.floor(r0() * n));
  const calls = Array.from({ length: n }, (_, i) => {
    const slow = slowIdx.has(i);
    const lat = slow ? SLOW_MIN + -Math.log(1 - r0()) * SLOW_EXP : Math.min(150, fastLat());
    const hedgeLat = fastLat();
    return { i, slow, lat, hedgeLat };
  });
  const useHedge = strat !== 'none';
  const endOf = (c: (typeof calls)[number]) => (useHedge && c.lat > HEDGE ? Math.min(c.lat, HEDGE + c.hedgeLat) : c.lat);
  const pad = (i: number) => `b${String(i + 1).padStart(n >= 100 ? 3 : 2, '0')}`;
  const top = [...calls].sort((a, b) => b.lat - a.lat).slice(0, Math.min(6, n));
  const rowsAll: Row[] = top.map((c) => ({
    id: pad(c.i),
    lat: c.lat,
    slow: c.slow,
    hedge: useHedge && c.lat > HEDGE,
    hedgeLat: c.hedgeLat,
    end: endOf(c),
    won: useHedge && c.lat > HEDGE && HEDGE + c.hedgeLat < c.lat ? 'backup' : 'primary',
  }));
  const pageNone = Math.max(...calls.map((c) => c.lat));
  const pageMit = Math.max(...calls.map(endOf));
  const pageFull = Math.min(pageMit, DEADLINE);
  const hedgedCount = calls.filter((c) => c.lat > HEDGE).length;
  const slowest = top[0];

  /* ----- số liệu giải tích ----- */
  const pSlow = (nn: number, qq: number, st: Strat) => survPage(SLOW_MIN, qq, nn, st);
  const be = { p50: pagePct(0.5, q, 1, 'none'), p90: pagePct(0.9, q, 1, 'none'), p99: pagePct(0.99, q, 1, 'none') };
  const pg = { p50: pagePct(0.5, q, n, 'none'), p90: pagePct(0.9, q, n, 'none'), p99: pagePct(0.99, q, n, 'none') };
  const mitStrat: Strat = strat === 'none' ? 'hedge' : strat;
  const pm = { p50: pagePct(0.5, q, n, mitStrat), p90: pagePct(0.9, q, n, mitStrat), p99: pagePct(0.99, q, n, mitStrat) };
  const hedgeRate = surv(HEDGE, q);
  const partial = survPage(DEADLINE, q, n, 'hedge');
  const partialNoHedge = survPage(DEADLINE, q, n, 'none');
  const nStar = Math.log(0.5) / Math.log(1 - q);

  const r = recorder<S>({
    cells: Array.from({ length: n }, () => 'idle' as Cell),
    rows: [],
    cursor: 0,
    strat: 'none',
    cancel: false,
    markHedge: false,
    markDeadline: false,
    pageDone: null,
    curves: { backend: false, page: false, mitig: false },
    panel: 'curve',
    table: { title: '', head: [], rows: [], hl: [], tone: 'muted' },
    banner: null,
  });
  const pctTable = (withMit: boolean): S['table'] => ({
    title: `Percentile · N = ${n}, q = ${qTxt}`,
    head: withMit ? ['', 'p50', 'p90', 'p99'] : ['', 'p50', 'p90', 'p99'],
    rows: [
      ['1 backend', ms(be.p50), ms(be.p90), ms(be.p99)],
      ['trang', ms(pg.p50), ms(pg.p90), ms(pg.p99)],
      ...(withMit ? [[`trang + ${mitStrat === 'full' ? 'hedge+DL' : 'hedge'}`, ms(pm.p50), ms(pm.p90), mitStrat === 'full' && pm.p99 >= DEADLINE ? '100 ms*' : ms(pm.p99)]] : []),
    ],
    hl: withMit ? [2] : [1],
    tone: withMit ? 'ok' : 'danger',
  });

  /* ---------- 1. Bài toán ---------- */
  r.step(
    {
      title: `Trang chủ gọi song song ${n} backend`,
      note: (
        <>
          <p>
            <code>GET /home</code> ghép {n === 1 ? 'dữ liệu từ 1 backend' : `${n} ô (gợi ý, giỏ hàng, khuyến mãi, tồn kho…), mỗi ô một lời gọi tới một backend khác nhau`}.
            Các lời gọi chạy <b>song song</b>, nên trang xong khi lời gọi <b>chậm nhất</b> xong. Fan-out kiểu này có ở news feed, tìm kiếm phân
            mảnh (scatter-gather), trang sản phẩm gọi nhiều microservice.
          </p>
          <p>
            Mỗi backend đều “khoẻ”: <b>p50 = 10 ms</b>, và chỉ <b>{qTxt}</b> request chậm (≥ 200 ms). Câu hỏi: trang chủ chậm bao nhiêu phần
            trăm số lần?
          </p>
        </>
      ),
      code: 'home:@home,@fanout',
      log: log.app(`GET /home → fan-out ${n} backend · backend p50=10ms, ${qTxt} ≥ 200ms`),
    },
    (st) => {
      st.table = {
        title: 'Một backend',
        head: ['', 'giá trị'],
        rows: [
          ['p50', ms(be.p50)],
          ['p90', ms(be.p90)],
          ['p99', ms(be.p99)],
          ['chậm ≥ 200 ms', qTxt],
        ],
        hl: [2],
        tone: 'muted',
      };
      st.panel = 'table';
    },
  );

  r.step(
    {
      title: `Phân phối của một backend: ${100 - q * 100}% nhanh, ${qTxt} đuôi dài`,
      note: (
        <>
          <p>
            Đường xám bên dưới là <b>P(độ trễ &gt; t)</b> của một backend, trục dọc thang log. Từ ~25 ms đến 200 ms nó nằm ngang ở {qTxt}: không
            có request “hơi chậm”, chỉ có nhanh hoặc rất chậm. Đuôi kiểu này là thường gặp: request chậm không phải vì nó nặng, mà vì nó{' '}
            <b>xui</b>, rơi đúng lúc backend gặp chuyện.
          </p>
          <p>
            Chính vì vậy cache hay tối ưu code không xoá được đuôi: request chậm là request bình thường gặp hoàn cảnh xấu (GC, hàng đợi, máy
            hàng xóm). Dashboard của từng service vẫn xanh: p99 = {ms(be.p99)}.
          </p>
        </>
      ),
      code: M('# 1 backend', 'P(1 lời gọi'),
      log: log.app(`backend: p50=${ms(be.p50)} p90=${ms(be.p90)} p99=${ms(be.p99)}`),
    },
    (st) => {
      st.curves.backend = true;
    },
  );

  /* ---------- 2. Fan-out ---------- */
  r.step(
    {
      title: `Gửi ${n} lời gọi cùng lúc`,
      note: (
        <p>
          Code tạo một deadline cho cả trang rồi bắn {n} lời gọi song song (errgroup, <code>Promise.allSettled</code>,{' '}
          <code>CompletableFuture.allOf</code>, <code>Task.WhenAll</code>, <code>join_all</code>). Ở hình: mỗi ô là một backend, đang chờ. Ta
          xem một lần tải trang <b>xui</b>: {kSlow} trong {n} lời gọi rơi vào {qTxt} chậm (trung bình mỗi trang có {(q * n).toFixed(2)} lời
          gọi chậm).
        </p>
      ),
      code: 'home:@fanout,@call',
      log: log.net(`→ ${n} RPC song song`),
    },
    (st) => {
      st.cells = st.cells.map(() => 'wait');
      st.rows = rowsAll.map((x) => ({ ...x, end: x.lat, hedge: false, won: 'primary' }));
      st.cursor = 0;
    },
  );

  r.step(
    {
      title: 't = 25 ms: gần như mọi ô đã về',
      note: (
        <p>
          Sau 25 ms, {calls.filter((c) => c.lat <= 25).length}/{n} lời gọi đã trả lời. Trang vẫn chưa render được: còn{' '}
          {calls.filter((c) => c.lat > 25).length} ô đang chờ, trong đó {kSlow} ô đang dính đuôi.
        </p>
      ),
      code: 'home:@wait',
      log: log.app(`t=25ms done=${calls.filter((c) => c.lat <= 25).length}/${n}`),
    },
    (st) => {
      st.cursor = 25;
      st.cells = calls.map((c) => (c.lat <= 25 ? 'fast' : 'wait'));
    },
  );

  r.step(
    {
      title: `Trang phải chờ ô chậm nhất: ${ms(pageNone)}`,
      note: (
        <p>
          Ô {pad(slowest.i)} về sau {ms(slowest.lat)}. Độ trễ trang = <b>max</b> của {n} lời gọi = <b>{ms(pageNone)}</b>, dù{' '}
          {n - kSlow} ô kia xong trong vài chục ms. Người dùng không thấy “99% ô nhanh”, họ thấy trang chậm.
        </p>
      ),
      code: 'home:@wait',
      log: [log.warn(`${pad(slowest.i)} ${ms(slowest.lat)}`), log.warn(`GET /home ${ms(pageNone)}`)],
    },
    (st) => {
      st.cursor = 400;
      st.cells = calls.map((c) => (c.slow ? 'slow' : 'fast'));
      st.pageDone = pageNone;
    },
  );

  /* ---------- 3. Khuếch đại đuôi ---------- */
  const tbl = [1, 10, 50, 100].map((k) => [String(k), pc(pSlow(k, 0.01, 'none')), pc(pSlow(k, 0.05, 'none'))]);
  r.step(
    {
      title: `P(trang chậm) = 1 − ${(1 - q).toFixed(2)}^${n} = ${pc(pSlow(n, q, 'none'))}`,
      note: (
        <>
          <p>
            Trang nhanh khi <b>tất cả</b> {n} lời gọi đều nhanh: (1 − q)^N. Với q = {qTxt}, N = {n}: {(1 - q).toFixed(2)}^{n} ={' '}
            {pc(1 - pSlow(n, q, 'none'))}, vậy <b>{pc(pSlow(n, q, 'none'))}</b> lần tải trang có ít nhất một ô ≥ 200 ms.
          </p>
          <p>
            Với 1%: N = 10 → 9,6%; N = 50 → 39,5%; N = 100 → 63,4%. Một sự kiện “hiếm” ở từng service trở thành chuyện{' '}
            <b>thường ngày</b> ở tầng trên. Đây là ý chính của bài “The Tail at Scale” (Dean &amp; Barroso, 2013).
          </p>
        </>
      ),
      code: M('P(trang nhanh)', 'N = 100 →'),
      log: log.warn(`P(page ≥ 200ms) = 1 − ${(1 - q).toFixed(2)}^${n} = ${pc(pSlow(n, q, 'none'))}`),
    },
    (st) => {
      st.panel = 'curve';
    },
  );

  r.step(
    {
      title: `Phân phối của trang: p50 ${ms(pg.p50)}, p99 ${ms(pg.p99)}`,
      note: (
        <>
          <p>
            Đường đỏ: P(trang &gt; t) = 1 − (1 − P(backend &gt; t))^N. Nó nằm cao hơn đường xám ở mọi điểm. Backend: p50 {ms(be.p50)}, p99{' '}
            {ms(be.p99)}. Trang (N = {n}): p50 <b>{ms(pg.p50)}</b>, p90 <b>{ms(pg.p90)}</b>, p99 <b>{ms(pg.p99)}</b>.
          </p>
          <p>
            Hệ quả cho SLO: đặt p99 = 200 ms cho từng backend <b>không</b> đảm bảo trang đạt p99 200 ms. Phải đặt mục tiêu ở tầng người dùng
            cảm nhận rồi suy ngược ra yêu cầu cho từng backend (xem <a href="#/lesson/slo-alerting">SLO &amp; cảnh báo</a>).
          </p>
        </>
      ),
      code: M('P(trang chậm)'),
      log: log.app(`page: p50=${ms(pg.p50)} p90=${ms(pg.p90)} p99=${ms(pg.p99)}`),
    },
    (st) => {
      st.curves.page = true;
      st.panel = 'table';
      st.table = pctTable(false);
    },
  );

  r.step(
    {
      title: `p99 của backend thành p50 của trang khi N ≈ ${Math.round(nStar)}`,
      note: (
        <p>
          Trung vị của trang chạm 200 ms khi (1 − q)^N = 0,5, tức N = ln 0,5 / ln(1 − q) ≈ <b>{Math.round(nStar)}</b> (q = {qTxt}). Từ đó trở
          lên, <b>một nửa</b> lượt tải trang chậm như request tệ nhất 1% của từng backend. {n >= nStar ? `Với N = ${n} ta đã ở vùng này.` : `Với N = ${n} ta chưa tới, nhưng p90 đã chịu ảnh hưởng.`}{' '}
          Bảng bên phải: P(trang ≥ 200 ms) theo N với q = 1% và 5%.
        </p>
      ),
      code: M('p50 trang'),
      log: log.app(`N* = ln(0.5)/ln(${(1 - q).toFixed(2)}) ≈ ${nStar.toFixed(1)}`),
    },
    (st) => {
      st.table = {
        title: 'P(trang ≥ 200 ms)',
        head: ['N', 'q = 1%', 'q = 5%'],
        rows: tbl,
        hl: [[1, 10, 50, 100].indexOf(n)].filter((i) => i >= 0),
        tone: 'danger',
      };
    },
  );

  r.step(
    {
      title: 'Đuôi đến từ đâu?',
      note: (
        <>
          <p>Hầu hết không do code chậm, mà do hoàn cảnh chung quanh request:</p>
          <ul>
            <li>
              <b>GC pause</b>: JVM/.NET/Go dừng hoặc giành CPU vài chục đến vài trăm ms (xem <a href="#/lesson/garbage-collection">GC</a>).
            </li>
            <li>
              <b>Hàng đợi</b>: một đợt dồn ngắn làm request xếp sau vài chục request khác (<a href="#/lesson/load-testing">Load test</a>).
            </li>
            <li>
              <b>Noisy neighbor</b>: container cùng máy ăn CPU, băng thông đĩa; CPU throttling của cgroup (chu kỳ 100 ms).
            </li>
            <li>
              <b>Page cache miss</b>: dữ liệu nguội phải đọc đĩa; compaction của RocksDB/Cassandra, vacuum.
            </li>
            <li>
              <b>Mất gói TCP</b>: retransmit chờ RTO, trên Linux tối thiểu <b>200 ms</b>: một gói mất là một request ≥ 200 ms.
            </li>
          </ul>
        </>
      ),
      log: log.os('tcp: RTO_MIN=200ms · GC pause 120ms · cpu.stat nr_throttled++'),
    },
    () => {},
  );

  r.step(
    {
      title: 'Làm từng backend tốt hơn có đủ không?',
      note: (
        <p>
          Giả sử dồn sức đưa tỉ lệ chậm từ 1% xuống 0,1% (rất đắt: phải diệt GC pause, cách ly máy, mua dư phần cứng). Với N = 100 vẫn còn{' '}
          <b>{pc(pSlow(100, 0.001, 'none'))}</b> lượt tải trang chậm, và mỗi service mới thêm vào lại đẩy con số lên. Không thể loại bỏ
          đuôi; phải thiết kế để <b>chịu được đuôi</b> (tail-tolerant), giống như ta chịu được máy chết thay vì mua máy không bao giờ chết.
        </p>
      ),
      code: M('P(trang chậm)'),
      log: log.app(`q=0.1%, N=100 → ${pc(pSlow(100, 0.001, 'none'))}`),
    },
    () => {},
  );

  /* ---------- 4. Theo chiến lược ---------- */
  if (strat === 'none') {
    r.step(
      {
        title: 'Chiến lược hiện tại: không giảm thiểu',
        note: (
          <p>
            Không làm gì thì {pc(pSlow(n, q, 'none'))} lượt tải trang ≥ 200 ms và p99 = {ms(pg.p99)}. Mọi lời gọi chờ tới khi xong, kể cả khi
            người dùng đã bỏ đi: backend vẫn tiêu CPU cho kết quả không ai đọc.
          </p>
        ),
        code: 'home:@wait',
        log: log.warn(`page p99=${ms(pg.p99)}`),
      },
      (st) => {
        st.table = pctTable(false);
      },
    );
    r.step(
      {
        title: 'Thêm timeout cứng 100 ms?',
        note: (
          <p>
            Timeout chặn được độ trễ, nhưng biến chậm thành <b>lỗi</b>: P(ít nhất một ô quá 100 ms) = {pc(partialNoHedge)}. Nếu trang báo lỗi
            khi thiếu ô thì đó là {pc(partialNoHedge)} lỗi. Timeout chỉ hợp lý khi đi kèm <b>kết quả một phần</b> (ẩn ô gợi ý thay vì sập cả
            trang) và khi giảm được số ô bị cắt.
          </p>
        ),
        code: 'home:@deadline,@partial',
        log: log.warn(`timeout 100ms → ${pc(partialNoHedge)} trang thiếu ô`),
      },
      (st) => {
        st.markDeadline = true;
        st.cells = calls.map((c) => (c.lat > DEADLINE ? 'cut' : 'fast'));
        st.pageDone = DEADLINE;
      },
    );
    r.step(
      {
        title: 'Retry sau timeout thì sao?',
        note: (
          <p>
            Retry tuần tự chỉ bắt đầu <b>sau</b> khi đã chờ hết timeout: ô chậm tốn ít nhất 100 ms + một lời gọi nữa, và mỗi lượt retry còn nhân
            tải khi hệ đang ốm (xem <a href="#/lesson/retry-backoff">Retry &amp; backoff</a>). Ý tưởng tốt hơn: đừng đợi tới timeout, gửi bản sao{' '}
            <b>sớm</b>, ngay khi lời gọi vượt mức “bình thường” (≈ p95 = {HEDGE} ms). Đó là hedged request.
          </p>
        ),
        code: 'home:@trigger,@backup',
        log: log.app('retry: ≥ 100ms + RTT · hedge: 18ms + RTT'),
      },
      (st) => {
        st.markDeadline = false;
        st.markHedge = true;
        st.cells = calls.map((c) => (c.slow ? 'slow' : 'fast'));
        st.pageDone = pageNone;
      },
    );
    r.step(
      {
        title: `Nếu bật hedge: p99 trang ${ms(pg.p99)} → ${ms(pm.p99)}`,
        note: (
          <p>
            Tính trước cho N = {n}, q = {qTxt}: hedge sau {HEDGE} ms đưa P(trang ≥ 200 ms) từ {pc(pSlow(n, q, 'none'))} xuống{' '}
            <b>{pc(pSlow(n, q, 'hedge'))}</b>, p99 từ {ms(pg.p99)} xuống <b>{ms(pm.p99)}</b>, đổi lấy ~{pc(hedgeRate)} lời gọi thêm. Đường xanh
            trên biểu đồ là kết quả đó. Chọn chiến lược khác trong Inputs để xem từng bước.
          </p>
        ),
        code: M('# Hedge', 'tải thêm'),
        log: log.ok(`hedge: P(page≥200ms) ${pc(pSlow(n, q, 'none'))} → ${pc(pSlow(n, q, 'hedge'))}`),
      },
      (st) => {
        st.curves.mitig = true;
        st.table = pctTable(true);
      },
    );
  } else {
    r.step(
      {
        title: `Ngưỡng hedge = p95 của backend ≈ ${HEDGE} ms`,
        note: (
          <>
            <p>
              Hedged request: gửi lời gọi như thường; nếu sau <b>d</b> ms chưa có kết quả thì gửi <b>bản sao</b> tới replica khác và lấy kết quả
              nào về trước. Chọn d ≈ <b>p95</b> (đo từ histogram thật, ở đây {HEDGE} ms): 95% lời gọi xong trước d nên không tốn gì thêm, chỉ ~
              {pc(hedgeRate)} lời gọi bị nhân đôi.
            </p>
            <p>
              Chỉ an toàn với request <b>idempotent</b> (đọc, hoặc ghi có idempotency key): bản gốc và bản sao có thể cùng chạy xong.
            </p>
          </>
        ),
        code: 'home:@hedge,@primary,@trigger',
        log: log.app(`hedge_delay=${HEDGE}ms (p95) · hedge rate ≈ ${pc(hedgeRate)}`),
      },
      (st) => {
        st.strat = strat;
        st.markHedge = true;
        st.cells = calls.map(() => 'wait');
        st.rows = rowsAll.map((x) => ({ ...x }));
        st.cursor = 0;
        st.pageDone = null;
      },
    );
    r.step(
      {
        title: `t = ${HEDGE} ms: ${hedgedCount} lời gọi chưa về → gửi bản sao`,
        note: (
          <p>
            Ở mốc {HEDGE} ms còn {hedgedCount}/{n} lời gọi chưa về: {kSlow} lời gọi thực sự chậm và {hedgedCount - kSlow} lời gọi chỉ hơi chậm
            hơn p95. Mỗi lời gọi được gửi thêm một bản tới replica khác (vạch tím trên Gantt). Budget kiểm tra trước: tối đa{' '}
            {Math.round(BUDGET * 100)}% lời gọi được hedge.
          </p>
        ),
        code: 'home:@trigger,@budget,@backup',
        log: log.net(`t=${HEDGE}ms hedge ×${hedgedCount} → replica B`),
      },
      (st) => {
        st.cursor = HEDGE;
        st.cells = calls.map((c) => (c.lat <= HEDGE ? 'fast' : 'wait'));
      },
    );
    r.step(
      {
        title: `Bản sao về ở ${ms(HEDGE + slowest.hedgeLat)}: lấy nó`,
        note: (
          <p>
            Replica B không dính sự cố của replica A (GC, hàng đợi, máy hàng xóm là chuyện <b>riêng từng máy</b>), nên bản sao trả lời bình
            thường sau {ms(slowest.hedgeLat)}: tổng {ms(HEDGE + slowest.hedgeLat)} thay vì {ms(slowest.lat)}. Đây là giả định then chốt: nguyên
            nhân chậm phải <b>độc lập</b> giữa các replica. Nếu cả cụm cùng chậm (quá tải, DB chung chậm) thì hedge vô dụng.
          </p>
        ),
        code: 'home:@first',
        log: log.ok(`${pad(slowest.i)}: replica B ${ms(HEDGE + slowest.hedgeLat)} < replica A ${ms(slowest.lat)}`),
      },
      (st) => {
        st.cursor = 60;
        st.cells = calls.map((c) => (endOf(c) <= 60 ? (c.lat > HEDGE && HEDGE + c.hedgeLat < c.lat ? 'hedged' : 'fast') : 'wait'));
      },
    );
    if (strat === 'hedge') {
      r.step(
        {
          title: `Bản gốc vẫn chạy tới ${ms(slowest.lat)}`,
          note: (
            <p>
              Không huỷ thì replica A vẫn xử lý lời gọi gốc tới {ms(slowest.lat)}, giữ worker, connection và có khi cả lock DB, cho một kết
              quả bị vứt đi. Tệ hơn, replica A đang ốm chính là replica cần bớt việc nhất. Ở chiến lược “hedge + huỷ + deadline”, bản thua
              bị huỷ ngay khi có kết quả.
            </p>
          ),
          code: 'home:@first',
          log: log.warn(`replica A vẫn bận tới ${ms(slowest.lat)} (vô ích)`),
        },
        (st) => {
          st.cursor = 400;
          st.cells = calls.map((c) => (c.lat > HEDGE && HEDGE + c.hedgeLat < c.lat ? 'hedged' : 'fast'));
          st.pageDone = pageMit;
        },
      );
    } else {
      r.step(
        {
          title: 'Huỷ bản thua ngay khi có kết quả',
          note: (
            <>
              <p>
                <code>defer cancel()</code> / <code>loser.abort()</code> / <code>f.cancel(true)</code> / <code>loser.Cancel()</code> / drop
                future: ngay khi một bản thắng, bản còn lại bị huỷ. Huỷ phải đi xuyên qua mạng: gRPC gửi RST_STREAM, HTTP/2 huỷ stream, HTTP/1.1
                đóng connection; server phải tôn trọng context bị huỷ thì mới thực sự dừng việc.
              </p>
              <p>
                Biến thể <b>tied request</b>: gửi cả hai bản ngay, mỗi bản biết bản kia; bản nào được lấy ra khỏi hàng đợi trước thì báo bản
                kia huỷ. Nó cắt được đuôi do <b>xếp hàng</b> mà gần như không tốn thêm việc thật.
              </p>
            </>
          ),
          code: 'home:@cancel',
          log: log.ok(`cancel replica A tại ${ms(HEDGE + slowest.hedgeLat)} (thay vì chạy tới ${ms(slowest.lat)})`),
        },
        (st) => {
          st.cancel = true;
          st.cursor = 400;
          st.cells = calls.map((c) => (c.lat > HEDGE && HEDGE + c.hedgeLat < c.lat ? 'hedged' : 'fast'));
        },
      );
      r.step(
        {
          title: `Deadline ${DEADLINE} ms lan truyền xuống tầng dưới`,
          note: (
            <>
              <p>
                Trang có hạn chót {DEADLINE} ms. Hạn này đi theo <b>context</b> (Go <code>context.WithTimeout</code>, gRPC tự gửi header{' '}
                <code>grpc-timeout</code> với thời gian <b>còn lại</b>; HTTP thì tự đặt header). Backend nhận request mà hạn đã qua (vd vừa đứng
                trong hàng đợi 120 ms) thì <b>bỏ luôn</b>, không làm việc vô ích. Tầng dưới nữa nhận phần hạn còn lại, không phải một timeout cố
                định 1 s.
              </p>
              <p>
                Không có deadline lan truyền: frontend đã bỏ cuộc từ lâu nhưng 3 tầng phía dưới vẫn chạy hết, đúng lúc hệ đang quá tải.
              </p>
            </>
          ),
          code: 'home:@deadline',
          log: log.app(`grpc-timeout: ${DEADLINE - 5}m (còn lại) → backend bỏ việc nếu đã quá hạn`),
        },
        (st) => {
          st.markDeadline = true;
        },
      );
      r.step(
        {
          title: `Quá hạn → trả kết quả một phần (${pc(partial)} lượt trang)`,
          note: (
            <p>
              Ô nào chưa xong ở {DEADLINE} ms thì bỏ: trang render thiếu ô gợi ý thay vì bắt người dùng chờ. Với hedge, xác suất một trang thiếu
              ít nhất một ô = 1 − (1 − P(lời gọi &gt; {DEADLINE} ms))^{n} = <b>{pc(partial)}</b> (không hedge thì {pc(partialNoHedge)}). Nhờ đó
              độ trễ trang có <b>trần cứng</b> {DEADLINE} ms. Ghi metric số ô bị cắt để biết tính năng nào hay thiếu.
            </p>
          ),
          code: 'home:@partial,@wait',
          log: log.ok(`page ≤ ${DEADLINE}ms · partial=${pc(partial)}`),
        },
        (st) => {
          st.pageDone = pageFull;
          st.cells = calls.map((c) => (endOf(c) > DEADLINE ? 'cut' : c.lat > HEDGE && HEDGE + c.hedgeLat < c.lat ? 'hedged' : 'fast'));
        },
      );
    }
    r.step(
      {
        title: `Kết quả: P(trang ≥ 200 ms) ${pc(pSlow(n, q, 'none'))} → ${pc(pSlow(n, q, 'hedge'))}`,
        note: (
          <>
            <p>
              Một lời gọi chỉ còn chậm khi <b>cả hai</b> replica cùng chậm: P ≈ q·q = {pc(surv(SLOW_MIN, q) * surv(SLOW_MIN - HEDGE, q))}. Với N
              = {n}: P(trang ≥ 200 ms) = <b>{pc(pSlow(n, q, 'hedge'))}</b>. Đường xanh trên biểu đồ tụt xuống dưới cả đường của một backend.
            </p>
            <p>
              Trang: p50 {ms(pg.p50)} → {ms(pm.p50)}, p90 {ms(pg.p90)} → {ms(pm.p90)}, p99 {ms(pg.p99)} →{' '}
              <b>{strat === 'full' && pm.p99 >= DEADLINE ? `${DEADLINE} ms (trần deadline)` : ms(pm.p99)}</b>.
            </p>
          </>
        ),
        code: M('P(lời gọi > t)', 'N = 100 → 1 − 0.9999'),
        log: log.ok(`page p99 ${ms(pg.p99)} → ${ms(pm.p99)}`),
      },
      (st) => {
        st.curves.mitig = true;
        st.panel = 'table';
        st.table = pctTable(true);
      },
    );
    r.step(
      {
        title: `Chi phí: +${pc(hedgeRate)} lời gọi`,
        note: (
          <p>
            Số lời gọi thêm = P(lời gọi &gt; d) = {pc(hedgeRate)}. {q > 0.02 ? `Với q = ${qTxt} con số này đã gần gấp đôi lúc khoẻ: backend càng ốm, hedge càng nhiều. ` : ''}
            Trong lần tải trang này: {hedgedCount} bản sao cho {n} lời gọi. Đổi vài phần trăm tải lấy p99 giảm cả chục lần là món hời, miễn là
            tải thêm có giới hạn.
          </p>
        ),
        code: M('tải thêm'),
        log: log.app(`hedges=${hedgedCount}/${n} · expected ${pc(hedgeRate)}`),
      },
      () => {},
    );
  }

  /* ---------- 5. Chung ---------- */
  const q30 = 0.3;
  const hr30 = surv(HEDGE, q30);
  r.step(
    {
      title: 'Cảnh báo: hedge khi cả cụm quá tải sẽ đổ thêm dầu',
      note: (
        <>
          <p>
            Giả sử cả cụm đang chạy 85% và chậm <b>vì quá tải</b>: 30% lời gọi vượt {HEDGE} ms. Hedge không chọn lọc sẽ gửi thêm{' '}
            {pc(hr30)} lời gọi → tải thành 85% × {(1 + hr30).toFixed(2)} = <b>{Math.round(85 * (1 + hr30))}%</b>: vượt năng lực, hàng đợi tăng,
            càng nhiều lời gọi chậm, càng nhiều hedge. Giống retry storm (xem <a href="#/lesson/retry-storm">Retry storm</a>).
          </p>
          <p>
            Vì vậy cần <b>budget</b>: tối đa {Math.round(BUDGET * 100)}% lời gọi được hedge (token bucket) → tải tối đa 85% × 1,1 ={' '}
            {Math.round(85 * 1.1)}%. Thêm vào đó: ngưỡng d tính theo p95 <b>động</b> nhưng có sàn, và tắt hedge khi tỉ lệ lỗi cao.
          </p>
        </>
      ),
      code: 'home:@budget',
      log: [log.warn(`load 85% · hedge rate ${pc(hr30)} → ${Math.round(85 * (1 + hr30))}%`), log.ok(`budget 10% → ≤ ${Math.round(85 * 1.1)}%`)],
    },
    (st) => {
      st.panel = 'table';
      st.table = {
        title: 'Cụm 85% tải, 30% lời gọi chậm',
        head: ['', 'hedge thêm', 'tải'],
        rows: [
          ['không hedge', '0', '85%'],
          ['hedge tự do', pc(hr30), `${Math.round(85 * (1 + hr30))}%`],
          ['budget 10%', '≤ 10%', `≤ ${Math.round(85 * 1.1)}%`],
        ],
        hl: [1],
        tone: 'danger',
      };
    },
  );

  r.step(
    {
      title: 'Giới hạn hàng đợi và ưu tiên',
      note: (
        <p>
          Request nằm trong hàng đợi lâu hơn deadline của nó là việc chắc chắn vô ích. Backend nên: giới hạn độ sâu hàng đợi (đầy thì trả
          503 ngay để client hedge sang replica khác), loại request đã quá hạn khi lấy ra khỏi hàng, ưu tiên request tương tác hơn batch. Hàng
          đợi ngắn = đuôi ngắn (xem <a href="#/lesson/backpressure">Backpressure</a>).
        </p>
      ),
      code: 'home:@deadline',
      log: log.app('queue: max_depth=64 · drop if now > deadline · priority interactive > batch'),
    },
    () => {},
  );

  r.step(
    {
      title: 'Giảm fan-out: gọi ít hơn thì ít gặp đuôi hơn',
      note: (
        <p>
          Cách rẻ nhất là giảm N: gộp nhiều ô vào một lời gọi batch, cache kết quả ít đổi ở tầng frontend, tách ô không quan trọng ra tải sau
          (lazy load), và chỉ chờ những ô bắt buộc. N = {n} → {Math.max(1, Math.round(n / 5))}: P(trang ≥ 200 ms) từ {pc(pSlow(n, q, 'none'))}{' '}
          xuống {pc(pSlow(Math.max(1, Math.round(n / 5)), q, 'none'))} mà chưa cần hedge. Xem <a href="#/lesson/news-feed">News feed</a> cho
          một hệ fan-out thật.
        </p>
      ),
      code: M('P(trang chậm)'),
      log: log.app(`N ${n} → ${Math.max(1, Math.round(n / 5))}: ${pc(pSlow(n, q, 'none'))} → ${pc(pSlow(Math.max(1, Math.round(n / 5)), q, 'none'))}`),
    },
    (st) => {
      st.panel = 'curve';
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Fan-out biến đuôi hiếm thành chuyện thường: 1 − (1 − q)^N. Đo và đặt SLO ở tầng người dùng, không chỉ từng service. Chịu đuôi bằng:
            hedged request sau ~p95 (chỉ với request idempotent, có budget), huỷ bản thua, deadline lan truyền, kết quả một phần, hàng đợi ngắn,
            và giảm fan-out.
          </p>
          <p>
            Thử trong <b>Inputs</b>: N = 1 rồi 100; đổi q sang 5% để thấy trang gần như luôn chậm và hedge tốn hơn; chuyển giữa ba chiến lược để
            so đường xanh với đường đỏ.
          </p>
        </>
      ),
      code: 'home:@hedge,@deadline,@cancel',
      log: log.ok(`${STRAT_NAME[strat]}: P(page≥200ms)=${pc(pSlow(n, q, strat === 'none' ? 'none' : 'hedge'))}`),
    },
    (st) => {
      st.panel = 'table';
      st.table = pctTable(strat !== 'none');
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CELL_TONE: Record<Cell, Tone> = { idle: 'muted', wait: 'kernel', fast: 'ok', slow: 'danger', hedged: 'dns', cut: 'danger' };

function Grid({ cells }: { cells: Cell[] }) {
  const n = cells.length;
  const cols = n === 1 ? 1 : n <= 10 ? 5 : 10;
  const rows = Math.ceil(n / cols);
  const gap = 3;
  const W = 276;
  const cw = (W - (cols - 1) * gap) / cols;
  const ch = Math.min(n === 1 ? 80 : 44, (150 - (rows - 1) * gap) / rows);
  return (
    <g transform="translate(28,62)">
      {cells.map((c, i) => {
        const t = CELL_TONE[c];
        return (
          <g key={i} className={`tone-${t}`}>
            <rect
              x={(i % cols) * (cw + gap)}
              y={Math.floor(i / cols) * (ch + gap)}
              width={cw}
              height={ch}
              rx={3}
              style={{
                fill: c === 'idle' || c === 'wait' ? 'var(--tone-bg)' : 'var(--tone)',
                stroke: 'var(--tone)',
                strokeDasharray: c === 'cut' ? '3 2' : undefined,
                opacity: c === 'cut' ? 0.45 : c === 'idle' ? 0.5 : 0.85,
                transition: 'fill var(--dur)',
              }}
            />
          </g>
        );
      })}
    </g>
  );
}

function Gantt({ s }: { s: S }) {
  const X0 = 392;
  const W = 540;
  const T = 400;
  const x = (t: number) => X0 + (W * Math.min(t, T)) / T;
  const Y0 = 58;
  const RH = 28;
  return (
    <g>
      <Label x={340} y={30} size={14} weight={700}>
        Một lần tải trang: {Math.min(6, s.rows.length)} lời gọi chậm nhất
      </Label>
      {s.pageDone != null && (
        <Label x={940} y={30} size={13} anchor="end" weight={700} tone={s.pageDone > 150 ? 'danger' : 'ok'} mono>
          trang: {ms(s.pageDone)}
        </Label>
      )}
      {[0, 100, 200, 300, 400].map((t) => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={Y0 - 6} y2={Y0 + 6 * RH} style={{ stroke: 'var(--line-2)', strokeWidth: 0.6, opacity: 0.5 }} />
          <Label x={x(t)} y={Y0 + 6 * RH + 14} size={11} anchor="middle" tone="muted" mono>
            {t === 400 ? '400ms' : t}
          </Label>
        </g>
      ))}
      {s.markHedge && (
        <g className="tone-dns">
          <line x1={x(HEDGE)} x2={x(HEDGE)} y1={Y0 - 10} y2={Y0 + 6 * RH} style={{ stroke: 'var(--tone)', strokeWidth: 1.5, strokeDasharray: '4 3' }} />
          <Label x={x(HEDGE) + 4} y={Y0 - 12} size={11} tone="dns" mono>
            hedge {HEDGE}ms
          </Label>
        </g>
      )}
      {s.markDeadline && (
        <g className="tone-danger">
          <line x1={x(DEADLINE)} x2={x(DEADLINE)} y1={Y0 - 10} y2={Y0 + 6 * RH} style={{ stroke: 'var(--tone)', strokeWidth: 1.5, strokeDasharray: '4 3' }} />
          <Label x={x(DEADLINE) + 4} y={Y0 - 12} size={11} tone="danger" mono>
            deadline {DEADLINE}ms
          </Label>
        </g>
      )}
      {s.rows.map((rw, i) => {
        const y = Y0 + i * RH;
        const cut = s.cancel && rw.hedge && rw.won === 'backup' ? rw.end : Infinity;
        const dl = s.markDeadline && s.strat === 'full' ? DEADLINE : Infinity;
        const shown = Math.min(rw.lat, s.cursor);
        const solidEnd = Math.min(shown, cut, dl);
        const tone: Tone = rw.slow ? 'danger' : 'ok';
        return (
          <g key={rw.id}>
            <Label x={340} y={y + 11} size={11} mono tone="muted">
              {rw.id}
            </Label>
            <g className={`tone-${tone}`}>
              <rect x={X0} y={y} width={Math.max(0, x(solidEnd) - X0)} height={12} rx={3} style={{ fill: 'var(--tone)', opacity: 0.75, transition: 'width var(--dur)' }} />
              {shown > solidEnd && (
                <rect x={x(solidEnd)} y={y} width={Math.max(0, x(shown) - x(solidEnd))} height={12} rx={3} style={{ fill: 'none', stroke: 'var(--tone)', strokeDasharray: '3 2', opacity: 0.6 }} />
              )}
            </g>
            {rw.hedge && s.cursor > HEDGE && (
              <g className="tone-dns">
                <rect
                  x={x(HEDGE)}
                  y={y + 14}
                  width={Math.max(0, x(Math.min(HEDGE + rw.hedgeLat, s.cursor, rw.won === 'primary' && s.cancel ? rw.lat : Infinity)) - x(HEDGE))}
                  height={7}
                  rx={2}
                  style={{ fill: 'var(--tone)', opacity: 0.85 }}
                />
              </g>
            )}
            {rw.lat > T && s.cursor >= T && (
              <Label x={x(T) - 3} y={y - 2} size={10} anchor="end" mono tone="danger">
                → {ms(rw.lat)}
              </Label>
            )}
          </g>
        );
      })}
    </g>
  );
}

function Ccdf({ s, n, q, strat }: { s: S; n: number; q: number; strat: Strat }) {
  const X0 = 86;
  const W = 370;
  const TOP = 304;
  const BOT = 488;
  const lx = (t: number) => X0 + (W * (Math.log10(t) - Math.log10(5))) / (Math.log10(1000) - Math.log10(5));
  const ly = (p: number) => TOP + ((BOT - TOP) * -Math.log10(Math.max(1e-4, Math.min(1, p)))) / 4;
  const ts = Array.from({ length: 90 }, (_, i) => 5 * Math.pow(200, i / 89));
  const path = (f: (t: number) => number) => ts.map((t, i) => `${i ? 'L' : 'M'}${lx(t).toFixed(1)},${ly(f(t)).toFixed(1)}`).join(' ');
  const mit: Strat = strat === 'none' ? 'hedge' : strat;
  const mitF = (t: number) => (mit === 'full' && t >= DEADLINE ? 1e-5 : survPage(t, q, n, 'hedge'));
  return (
    <g>
      <Label x={20} y={288} size={14} weight={700}>
        P(độ trễ &gt; t), cả hai trục thang log
      </Label>
      {[1, 0.1, 0.01, 0.001, 0.0001].map((p) => (
        <g key={p}>
          <line x1={X0} x2={X0 + W} y1={ly(p)} y2={ly(p)} style={{ stroke: 'var(--line-2)', strokeWidth: 0.6, opacity: 0.5 }} />
          <Label x={X0 - 6} y={ly(p) + 4} size={10} anchor="end" tone="muted" mono>
            {p >= 0.01 ? `${p * 100}%` : `${+(p * 100).toFixed(2)}%`}
          </Label>
        </g>
      ))}
      {[10, 20, 50, 100, 200, 500, 1000].map((t) => (
        <g key={t}>
          <line x1={lx(t)} x2={lx(t)} y1={TOP} y2={BOT} style={{ stroke: 'var(--line-2)', strokeWidth: 0.5, opacity: 0.35 }} />
          <Label x={lx(t)} y={BOT + 14} size={10} anchor="middle" tone="muted" mono>
            {t === 1000 ? '1s' : t}
          </Label>
        </g>
      ))}
      {s.curves.backend && <path d={path((t) => surv(t, q))} className="tone-muted" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.2 }} />}
      {s.curves.page && <path d={path((t) => survPage(t, q, n, 'none'))} className="tone-danger" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.5 }} />}
      {s.curves.mitig && <path d={path(mitF)} className="tone-ok" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.5 }} />}
      <g className="tone-muted">
        <line x1={40} x2={58} y1={519} y2={519} style={{ stroke: 'var(--tone)', strokeWidth: 2.5 }} />
      </g>
      <Label x={62} y={523} size={11}>
        1 backend
      </Label>
      <g className="tone-danger">
        <line x1={140} x2={158} y1={519} y2={519} style={{ stroke: 'var(--tone)', strokeWidth: 2.5 }} />
      </g>
      <Label x={162} y={523} size={11}>
        trang N={n}
      </Label>
      <g className="tone-ok">
        <line x1={250} x2={268} y1={519} y2={519} style={{ stroke: 'var(--tone)', strokeWidth: 2.5 }} />
      </g>
      <Label x={272} y={523} size={11}>
        trang + {mit === 'full' ? 'hedge + deadline' : 'hedge'}
      </Label>
    </g>
  );
}

function NCurve({ n, q }: { n: number; q: number }) {
  const X0 = 540;
  const W = 380;
  const TOP = 304;
  const BOT = 488;
  const x = (k: number) => X0 + (W * (k - 1)) / 99;
  const y = (p: number) => BOT - (BOT - TOP) * p;
  const line = (qq: number) =>
    Array.from({ length: 100 }, (_, i) => `${i ? 'L' : 'M'}${x(i + 1).toFixed(1)},${y(1 - Math.pow(1 - qq, i + 1)).toFixed(1)}`).join(' ');
  const cur = 1 - Math.pow(1 - q, n);
  return (
    <g>
      <Label x={490} y={288} size={14} weight={700}>
        P(trang ≥ 200 ms) theo số backend N
      </Label>
      {[0, 0.25, 0.5, 0.75, 1].map((p) => (
        <g key={p}>
          <line x1={X0} x2={X0 + W} y1={y(p)} y2={y(p)} style={{ stroke: 'var(--line-2)', strokeWidth: 0.6, opacity: 0.5 }} />
          <Label x={X0 - 6} y={y(p) + 4} size={10} anchor="end" tone="muted" mono>
            {p * 100}%
          </Label>
        </g>
      ))}
      {[1, 25, 50, 75, 100].map((k) => (
        <Label key={k} x={x(k)} y={BOT + 14} size={10} anchor="middle" tone="muted" mono>
          {k}
        </Label>
      ))}
      <path d={line(0.01)} className="tone-kernel" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: q === 0.01 ? 2.8 : 1.4, opacity: q === 0.01 ? 1 : 0.5 }} />
      <path d={line(0.05)} className="tone-danger" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: q === 0.05 ? 2.8 : 1.4, opacity: q === 0.05 ? 1 : 0.5 }} />
      <g className={q === 0.05 ? 'tone-danger' : 'tone-kernel'}>
        <circle cx={x(n)} cy={y(cur)} r={6} style={{ fill: 'var(--tone)' }} />
      </g>
      <Label x={Math.min(x(n) + 10, 870)} y={Math.max(y(cur) + 18, 322)} size={11} mono tone={q === 0.05 ? 'danger' : 'kernel'}>
        {pc(cur)}
      </Label>
      <Label x={560} y={523} size={11} tone="kernel">
        q = 1%
      </Label>
      <Label x={630} y={523} size={11} tone="danger">
        q = 5%
      </Label>
      <Label x={700} y={523} size={11} tone="muted">
        N trên trục ngang
      </Label>
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const n = Number(inputs.n ?? 50);
  const q = Number(inputs.slow ?? 0.01);
  const strat = (['none', 'hedge', 'full'].includes(String(inputs.strategy)) ? String(inputs.strategy) : 'none') as Strat;
  const done = s.cells.filter((c) => c === 'fast' || c === 'hedged').length;
  return (
    <Stage label="Tail latency khi fan-out">
      <Box x={16} y={14} w={300} h={236} title="web · GET /home" sub={`${n} lời gọi song song · xong ${done}/${n}`} tone="app" active={s.cursor > 0}>
        <Grid cells={s.cells} />
      </Box>
      <Gantt s={s} />
      <Ccdf s={s} n={n} q={q} strat={strat} />
      {s.panel === 'curve' ? (
        <NCurve n={n} q={q} />
      ) : (
        <Html x={490} y={272} w={450} h={250}>
          <MiniTable title={s.table.title} head={s.table.head} rows={s.table.rows} highlight={s.table.hl} tone={s.table.tone} />
        </Html>
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần quan tâm tail latency</h2>
      <p>
        Một request người dùng hiếm khi chỉ chạm một service. Trang chủ, tìm kiếm, news feed gọi song song hàng chục đến hàng trăm backend và
        phải chờ cái chậm nhất. Khi đó p99 của từng service không còn là “1% người dùng xui” mà là trải nghiệm <b>bình thường</b> của trang: với
        q = 1% chậm và N = 100, 63% lượt tải trang chậm.
      </p>

      <h2>Cách hoạt động</h2>
      <p>Các phép tính trong mô phỏng giả định nhánh độc lập và cùng phân phối độ trễ. Cùng DB, cùng host hay cùng đợt GC có thể làm chúng tương quan; khi đó phải đo phân phối chung. Hedge chỉ giúp khi replica dự phòng còn năng lực và không chịu cùng nguyên nhân chậm.</p>
      <ul>
        <li>
          Độ trễ trang = max(X₁…X_N). P(trang ≤ t) = P(X ≤ t)^N, nên P(trang chậm) = 1 − (1 − q)^N.
        </li>
        <li>p50 của trang bằng p99 của backend khi N ≈ 69 (q = 1%), hoặc N ≈ 14 (q = 5%).</li>
        <li>
          <b>Hedged request</b>: sau d ≈ p95 chưa có kết quả thì gửi bản sao tới replica khác, lấy bản về trước. Nếu nguyên nhân chậm độc lập
          giữa replica: P(lời gọi chậm) ≈ q², tải thêm ≈ 5%.
        </li>
        <li>
          <b>Tied request</b>: gửi hai bản ngay, bản nào bắt đầu chạy trước thì huỷ bản kia; cắt đuôi do xếp hàng.
        </li>
        <li>
          <b>Deadline lan truyền</b>: hạn chót đi theo context (gRPC <code>grpc-timeout</code>), tầng dưới bỏ việc đã quá hạn.
        </li>
        <li>
          <b>Kết quả một phần</b>: hết hạn thì trả trang thiếu ô không quan trọng.
        </li>
      </ul>

      <h2>So sánh (q = 1%, d = 18 ms, deadline 100 ms)</h2>
      <table>
        <thead>
          <tr>
            <th>N</th>
            <th>Không giảm thiểu</th>
            <th>Hedge sau p95</th>
            <th>Thiếu ô khi có deadline + hedge</th>
          </tr>
        </thead>
        <tbody>
          {[10, 50, 100].map((k) => (
            <tr key={k}>
              <td>{k}</td>
              <td>{pc(survPage(SLOW_MIN, 0.01, k, 'none'))} trang ≥ 200 ms</td>
              <td>{pc(survPage(SLOW_MIN, 0.01, k, 'hedge'))}</td>
              <td>{pc(survPage(DEADLINE, 0.01, k, 'hedge'))}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Lỗi hay gặp &amp; hiểu nhầm</h2>
      <ul>
        <li>Đặt SLO p99 cho từng service rồi nghĩ trang cũng đạt p99 đó.</li>
        <li>Hedge request không idempotent (thanh toán, gửi email) → chạy hai lần.</li>
        <li>Hedge không budget: khi cả cụm chậm vì quá tải, hedge làm tải tăng thêm hàng chục phần trăm và kéo sập hệ (giống retry storm).</li>
        <li>Hedge tới cùng một replica, hoặc replica chung nguyên nhân chậm (cùng DB, cùng máy) → không có tác dụng.</li>
        <li>Không huỷ bản thua, hoặc server không kiểm tra context bị huỷ → vẫn làm việc vô ích.</li>
        <li>Timeout cố định ở mọi tầng (1 s, 1 s, 1 s) thay vì truyền phần hạn còn lại.</li>
        <li>Dùng trung bình để đánh giá: trung bình gần như không đổi trong khi p99 trang tệ đi gấp nhiều lần.</li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>gRPC: hedging policy trong service config (<code>hedgingPolicy: maxAttempts, hedgingDelay</code>), deadline tự lan truyền.</li>
        <li>Envoy: <code>hedge_policy</code>, <code>per_try_timeout</code>; Finagle/Linkerd có backup request với budget.</li>
        <li>Cassandra: <code>speculative_retry = '99p'</code>; Elasticsearch/Lucene scatter-gather có <code>timeout</code> trả kết quả một phần.</li>
        <li>
          Đo: histogram ở cả tầng frontend lẫn backend; metric số hedge, số ô bị cắt, số request bị bỏ vì quá hạn. Theo dõi
          <code> nr_throttled</code> (cgroup), GC pause, <code>nstat TcpRetransSegs</code>.
        </li>
      </ul>
      <p>
        Bài liên quan: <a href="#/lesson/load-testing">Load test</a>, <a href="#/lesson/retry-backoff">Retry &amp; backoff</a>,{' '}
        <a href="#/lesson/garbage-collection">Garbage collection</a>, <a href="#/lesson/slo-alerting">SLO &amp; cảnh báo</a>,{' '}
        <a href="#/lesson/grpc">gRPC</a>, <a href="#/lesson/retry-storm">Retry storm</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'tail-latency',
  section: 'scale',
  order: 734,
  level: 'Senior',
  title: 'Tail latency: fan-out, hedged request & p99',
  short: 'Tail latency',
  summary:
    'Một trang gọi song song 50 service, mỗi cái chỉ 1% chậm, vậy mà gần 40% lượt tải trang bị chậm: khuếch đại đuôi khi fan-out, hedged request, deadline lan truyền và giới hạn hàng đợi.',
  code: [
    { name: 'home', lang: 'go', source: '', variants: HOME, caption: 'Fan-out song song có deadline, hedged request có budget và huỷ bản thua' },
    { name: 'tail-math.txt', lang: 'text', source: MATH, caption: 'Xác suất khuếch đại đuôi và hiệu quả của hedge' },
  ],
  inputs: [
    {
      key: 'n',
      label: 'Số backend trang gọi song song (N)',
      type: 'select',
      options: [
        { value: '1', label: 'N = 1' },
        { value: '10', label: 'N = 10' },
        { value: '50', label: 'N = 50' },
        { value: '100', label: 'N = 100' },
      ],
    },
    {
      key: 'strategy',
      label: 'Chiến lược',
      type: 'select',
      options: [
        { value: 'none', label: 'Không giảm thiểu' },
        { value: 'hedge', label: 'Hedged request sau p95 (18 ms)' },
        { value: 'full', label: 'Hedge + huỷ bản thua + deadline 100 ms' },
      ],
    },
    {
      key: 'slow',
      label: 'Tỉ lệ lời gọi chậm của mỗi backend (q)',
      type: 'select',
      options: [
        { value: '0.01', label: '1% (p99 = 200 ms)' },
        { value: '0.05', label: '5% (backend đang ốm)' },
      ],
    },
  ],
  defaults: { n: '50', strategy: 'none', slow: '0.01' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'ok', label: 'Lời gọi nhanh / trang có giảm thiểu' },
    { tone: 'danger', label: 'Lời gọi chậm, trang không giảm thiểu, deadline' },
    { tone: 'dns', label: 'Bản sao (hedge) tới replica khác' },
    { tone: 'kernel', label: 'Đang chờ' },
  ],
};

export default lesson;
