import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Packet, Pill, Slots, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Strategy = 'none' | 'immediate' | 'exponential' | 'jitter';

interface Bar {
  fresh: number;
  retry: number;
  ok: number;
  fail: number;
  /** Request bị order-api từ chối ngay (hết thread) hoặc bị ngân sách retry chặn. */
  drop: number;
}

interface S {
  slot: number;
  bars: Bar[];
  /** Số retry đã hẹn cho mỗi slot tương lai. */
  ghost: number[];
  cap: number;
  pay: { text: string; tone: Tone };
  load: number;
  users: number;
  okUsers: number;
  errUsers: number;
  pending: number;
  attempts: number;
  /** Chế độ "none": các thread đang bị treo. */
  hung: number;
  flow: { text: string; tone: Tone } | null;
  focus: 'none' | 'timeout' | 'retryable' | 'budget';
}

const SLOTS = 16;
const BURST = 8;
const NEW = 2;
const CAP = 4;
const MAX_RETRIES = 3;
const POOL = 8;
const BUDGET_PER_SLOT = 2;

const STRAT_LABEL: Record<Strategy, string> = {
  none: 'Không timeout, không retry',
  immediate: 'Retry ngay lập tức',
  exponential: 'Exponential backoff',
  jitter: 'Exponential + full jitter',
};

const CLIENT: CodeFile['variants'] = {
  go: {
    file: 'client.go',
    source: `// client.go: order-api gọi payment-svc (net/http, retry tự viết)
const strategy = "jitter" // none | immediate | exponential | jitter
const maxRetries, baseMs = 3, 200

var client = newClient()

func newClient() *http.Client {
	if strategy == "none" {
		return &http.Client{} // Timeout 0 = chờ mãi mãi «timeout»
	}
	return &http.Client{Timeout: 100 * time.Millisecond} «timeout»
}

func Charge(order Order) (*http.Response, error) { «charge»
	body, _ := json.Marshal(order)
	for attempt := 0; ; attempt++ { «charge»
		req, _ := http.NewRequest("POST", "http://payment-svc/charges", bytes.NewReader(body)) «post»
		req.Header.Set("Idempotency-Key", order.ID) // retry POST an toàn «idem»
		res, err := client.Do(req) «post»
		if err == nil && res.StatusCode < 400 {
			return res, nil
		}
		if strategy == "none" || !isRetryable(res, err) { «retryable»
			return res, err
		}
		if attempt >= maxRetries || !budget.TryAcquire() { // hết lượt / ngân sách retry đã cạn «max,budget»
			return res, err
		}
		if res != nil {
			res.Body.Close()
		}
		time.Sleep(backoff(attempt)) «sleep»
	}
}

func backoff(attempt int) time.Duration { // attempt = 0, 1, 2
	switch strategy {
	case "immediate":
		return 0 «immediate»
	case "exponential":
		return time.Duration(baseMs<<attempt) * time.Millisecond // 200, 400, 800 «exponential»
	}
	return time.Duration(rand.Int64N(baseMs<<attempt)) * time.Millisecond // full jitter: 0..200, 0..400… «jitter»
}

func isRetryable(res *http.Response, err error) bool { «classify»
	if os.IsTimeout(err) || errors.Is(err, syscall.ECONNRESET) { // timeout, connection reset «classify»
		return true
	}
	return err == nil && slices.Contains([]int{429, 502, 503, 504}, res.StatusCode) // 400, 401, 409, 422: không retry «classify,codes»
}
`,
  },
  node: {
    file: 'client.ts',
    source: `// client.ts: order-api gọi payment-svc (fetch, retry tự viết)
const STRATEGY: string = "jitter"; // none | immediate | exponential | jitter
const TIMEOUT_MS = 100, MAX_RETRIES = 3, BASE_MS = 200;

export async function charge(order: Order): Promise<Response> { «charge»
  for (let attempt = 0; ; attempt++) { «charge»
    try {
      const res = await fetch("http://payment-svc/charges", { «post»
        method: "POST", body: JSON.stringify(order),
        headers: { "Idempotency-Key": order.id }, // retry POST an toàn «idem»
        signal: STRATEGY === "none" ? undefined : AbortSignal.timeout(TIMEOUT_MS), // không có signal = chờ mãi mãi «timeout»
      });
      if (!res.ok) throw new HttpError(res.status);
      return res;
    } catch (err) {
      if (STRATEGY === "none" || !isRetryable(err)) throw err; «retryable»
      if (attempt >= MAX_RETRIES) throw err; // hết lượt: báo lỗi cho user «max»
      if (!retryBudget.tryAcquire()) throw err; // ngân sách retry đã cạn «budget»
      await sleep(backoff(attempt)); «sleep»
    }
  }
}

function backoff(attempt: number): number { // attempt = 0, 1, 2
  if (STRATEGY === "immediate") return 0; «immediate»
  if (STRATEGY === "exponential") return BASE_MS * 2 ** attempt; // 200, 400, 800 «exponential»
  return Math.random() * BASE_MS * 2 ** attempt; // full jitter: 0..200, 0..400… «jitter»
}

function isRetryable(err: any): boolean { «classify»
  if (err.name === "TimeoutError" || err.cause?.code === "ECONNRESET") return true; // timeout, connection reset «classify»
  return [429, 502, 503, 504].includes(err.status); // 400, 401, 409, 422: không retry «classify,codes»
}
`,
  },
  java: {
    file: 'PaymentClient.java',
    source: `// PaymentClient.java: order-api gọi payment-svc (Resilience4j Retry + RestClient)
@Component
class PaymentClient {
  static final String STRATEGY = "jitter"; // none | immediate | exponential | jitter
  static final int TIMEOUT_MS = 100, MAX_RETRIES = 3, BASE_MS = 200;
  private final RestClient http;
  private final Retry retry;

  PaymentClient(RestClient.Builder builder, RetryBudget budget) {
    var rf = new SimpleClientHttpRequestFactory();
    rf.setReadTimeout(STRATEGY.equals("none") ? 0 : TIMEOUT_MS); // 0 = chờ mãi mãi «timeout»
    http = builder.requestFactory(rf).baseUrl("http://payment-svc").build();
    retry = Retry.of("payment", RetryConfig.custom()
        .maxAttempts(MAX_RETRIES + 1) // 1 lần đầu + 3 retry, hết lượt: báo lỗi cho user «max»
        .retryOnException(e -> !STRATEGY.equals("none") && isRetryable(e) «retryable»
            && budget.tryAcquire()) // ngân sách retry đã cạn → fail ngay «budget»
        .intervalFunction(n -> backoff(n - 1)) // n = 1, 2, 3 «sleep»
        .build());
  }

  Charge charge(Order order) { «charge»
    return retry.executeSupplier(() -> http.post().uri("/charges") «charge,post»
        .header("Idempotency-Key", order.id()) // retry POST an toàn «idem»
        .body(order).retrieve().body(Charge.class)); «post»
  }

  static long backoff(int attempt) { // attempt = 0, 1, 2
    if (STRATEGY.equals("immediate")) return 0; «immediate»
    if (STRATEGY.equals("exponential")) return BASE_MS * (1L << attempt); // 200, 400, 800 «exponential»
    return (long) (ThreadLocalRandom.current().nextDouble() * BASE_MS * (1L << attempt)); // full jitter: 0..200, 0..400… «jitter»
  }

  static boolean isRetryable(Throwable e) { «classify»
    if (e instanceof ResourceAccessException) return true; // timeout, connection reset «classify»
    return e instanceof HttpStatusCodeException h «classify,codes»
        && Set.of(429, 502, 503, 504).contains(h.getStatusCode().value()); // 400, 401, 409, 422: không retry «classify,codes»
  }
}
`,
  },
  csharp: {
    file: 'PaymentClient.cs',
    source: `// PaymentClient.cs: order-api gọi payment-svc (Polly v8 + HttpClient)
public class PaymentClient(HttpClient http, RetryBudget budget)
{
    const string Strategy = "jitter"; // none | immediate | exponential | jitter
    const int TimeoutMs = 100, MaxRetries = 3, BaseMs = 200;

    readonly ResiliencePipeline<HttpResponseMessage> pipeline = new ResiliencePipelineBuilder<HttpResponseMessage>()
        .AddRetry(new RetryStrategyOptions<HttpResponseMessage> {
            MaxRetryAttempts = MaxRetries, // hết lượt: báo lỗi cho user «max»
            ShouldHandle = a => ValueTask.FromResult(Strategy != "none" && IsRetryable(a.Outcome) «retryable»
                && a.AttemptNumber < MaxRetries && budget.TryAcquire()), // ngân sách retry đã cạn → fail ngay «budget»
            DelayGenerator = a => ValueTask.FromResult<TimeSpan?>(Backoff(a.AttemptNumber)), // attempt = 0, 1, 2 «sleep»
        }).Build();

    public async Task<HttpResponseMessage> Charge(Order order) { «charge»
        var res = await pipeline.ExecuteAsync(async ct => { «charge»
            var req = new HttpRequestMessage(HttpMethod.Post, "http://payment-svc/charges") { Content = JsonContent.Create(order) }; «post»
            req.Headers.Add("Idempotency-Key", order.Id); // retry POST an toàn «idem»
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            if (Strategy != "none") cts.CancelAfter(TimeoutMs); // không đặt = chờ mãi mãi «timeout»
            return await http.SendAsync(req, cts.Token); «post»
        });
        return res.EnsureSuccessStatusCode(); // 4xx, hoặc hết lượt: báo lỗi cho user
    }

    static TimeSpan Backoff(int attempt) => Strategy switch {
        "immediate" => TimeSpan.Zero, «immediate»
        "exponential" => TimeSpan.FromMilliseconds(BaseMs << attempt), // 200, 400, 800 «exponential»
        _ => TimeSpan.FromMilliseconds(Random.Shared.NextDouble() * (BaseMs << attempt)), // full jitter: 0..200, 0..400… «jitter»
    };

    static bool IsRetryable(Outcome<HttpResponseMessage> o) => o switch { «classify»
        { Exception: HttpRequestException or OperationCanceledException } => true, // timeout, connection reset «classify»
        { Result.StatusCode: var s } => (int)s is 429 or 502 or 503 or 504, // 400, 401, 409, 422: không retry «classify,codes»
        _ => false,
    };
}
`,
  },
  rust: {
    file: 'client.rs',
    source: `// client.rs: order-api gọi payment-svc (reqwest + tokio, retry tự viết)
const STRATEGY: &str = "jitter"; // none | immediate | exponential | jitter
const TIMEOUT_MS: u64 = 100;
const MAX_RETRIES: u32 = 3;
const BASE_MS: u64 = 200;

async fn charge(http: &reqwest::Client, order: &Order) -> reqwest::Result<reqwest::Response> { «charge»
    let mut attempt = 0;
    loop { «charge»
        let mut req = http.post("http://payment-svc/charges").json(order) «post»
            .header("Idempotency-Key", &order.id); // retry POST an toàn «idem»
        if STRATEGY != "none" { req = req.timeout(Duration::from_millis(TIMEOUT_MS)); } // không đặt = chờ mãi mãi «timeout»
        let err = match req.send().await.and_then(|r| r.error_for_status()) { «post»
            Ok(res) => return Ok(res),
            Err(e) => e,
        };
        if STRATEGY == "none" || !is_retryable(&err) { return Err(err); } «retryable»
        if attempt >= MAX_RETRIES { return Err(err); } // hết lượt: báo lỗi cho user «max»
        if !RETRY_BUDGET.try_acquire() { return Err(err); } // ngân sách retry đã cạn «budget»
        tokio::time::sleep(backoff(attempt)).await; «sleep»
        attempt += 1;
    }
}

fn backoff(attempt: u32) -> Duration { // attempt = 0, 1, 2
    match STRATEGY {
        "immediate" => Duration::ZERO, «immediate»
        "exponential" => Duration::from_millis(BASE_MS << attempt), // 200, 400, 800 «exponential»
        _ => Duration::from_millis(rand::random_range(0..BASE_MS << attempt)), // full jitter: 0..200, 0..400… «jitter»
    }
}

fn is_retryable(e: &reqwest::Error) -> bool { «classify»
    if e.is_timeout() || e.is_connect() { return true; } // timeout, connection reset «classify»
    matches!(e.status().map(|s| s.as_u16()), Some(429 | 502 | 503 | 504)) // 400, 401, 409, 422: không retry «classify,codes»
}
`,
  },
};

const BUDGET: CodeFile['variants'] = {
  go: {
    file: 'budget.go',
    source: `// budget.go: retry tối đa ~2 lần mỗi 100 ms cho cả instance
type RetryBudget struct {
	mu          sync.Mutex
	perWindow   int
	window      time.Duration
	used        int
	windowStart time.Time
}

func (b *RetryBudget) TryAcquire() bool { «acquire»
	b.mu.Lock()
	defer b.mu.Unlock()
	now := time.Now() «acquire»
	if now.Sub(b.windowStart) >= b.window { «acquire»
		b.windowStart, b.used = now, 0 // sang cửa sổ mới «acquire»
	} «acquire»
	if b.used >= b.perWindow { «acquire»
		return false // hết ngân sách: fail ngay «acquire»
	} «acquire»
	b.used++ «acquire»
	return true «acquire»
}

// Thực tế hay tính theo tỉ lệ: retry <= 10–20% số request trong 10 giây.
var budget = &RetryBudget{perWindow: 2, window: 100 * time.Millisecond}
`,
  },
  node: {
    file: 'retry-budget.ts',
    source: `// retry-budget.ts: retry tối đa ~2 lần mỗi 100 ms cho cả instance
export class RetryBudget {
  private used = 0;
  private windowStart = Date.now();
  constructor(private perWindow = 2, private windowMs = 100) {}

  tryAcquire(): boolean { «acquire»
    const now = Date.now(); «acquire»
    if (now - this.windowStart >= this.windowMs) { «acquire»
      this.windowStart = now; // sang cửa sổ mới «acquire»
      this.used = 0; «acquire»
    } «acquire»
    if (this.used >= this.perWindow) return false; // hết ngân sách: fail ngay «acquire»
    this.used += 1; «acquire»
    return true; «acquire»
  }
}
// Thực tế hay tính theo tỉ lệ: retry <= 10–20% số request trong 10 giây.
export const retryBudget = new RetryBudget();
`,
  },
  java: {
    file: 'RetryBudget.java',
    source: `// RetryBudget.java: retry tối đa ~2 lần mỗi 100 ms cho cả instance
@Component
class RetryBudget {
  private final int perWindow = 2;
  private final long windowMs = 100;
  private int used = 0;
  private long windowStart = System.currentTimeMillis();

  synchronized boolean tryAcquire() { «acquire»
    long now = System.currentTimeMillis(); «acquire»
    if (now - windowStart >= windowMs) { «acquire»
      windowStart = now; // sang cửa sổ mới «acquire»
      used = 0; «acquire»
    } «acquire»
    if (used >= perWindow) return false; // hết ngân sách: fail ngay «acquire»
    used++; «acquire»
    return true; «acquire»
  }
}
// Thực tế hay tính theo tỉ lệ: retry <= 10–20% số request trong 10 giây.
`,
  },
  csharp: {
    file: 'RetryBudget.cs',
    source: `// RetryBudget.cs: retry tối đa ~2 lần mỗi 100 ms cho cả instance
public class RetryBudget(int perWindow = 2, int windowMs = 100)
{
    readonly object gate = new();
    int used;
    long windowStart = Environment.TickCount64;

    public bool TryAcquire() «acquire»
    {
        lock (gate) «acquire»
        {
            var now = Environment.TickCount64; «acquire»
            if (now - windowStart >= windowMs) { windowStart = now; used = 0; } // sang cửa sổ mới «acquire»
            if (used >= perWindow) return false; // hết ngân sách: fail ngay «acquire»
            used++; «acquire»
            return true; «acquire»
        }
    }
}
// Thực tế hay tính theo tỉ lệ: retry <= 10–20% số request trong 10 giây.
`,
  },
  rust: {
    file: 'budget.rs',
    source: `// budget.rs: retry tối đa ~2 lần mỗi 100 ms cho cả instance
pub struct RetryBudget {
    per_window: u32,
    window: Duration,
    state: Mutex<(Instant, u32)>, // (windowStart, used)
}

impl RetryBudget {
    pub fn try_acquire(&self) -> bool { «acquire»
        let mut st = self.state.lock().unwrap(); «acquire»
        let (start, used) = &mut *st;
        let now = Instant::now(); «acquire»
        if now.duration_since(*start) >= self.window { «acquire»
            *start = now; // sang cửa sổ mới «acquire»
            *used = 0; «acquire»
        } «acquire»
        if *used >= self.per_window { return false; } // hết ngân sách: fail ngay «acquire»
        *used += 1; «acquire»
        true «acquire»
    }
}
// Thực tế hay tính theo tỉ lệ: retry <= 10–20% số request trong 10 giây.
`,
  },
};

function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

interface Req {
  id: number;
  att: number;
}

/** Mô phỏng toàn bộ 16 slot (mỗi slot 100 ms) trước, rồi mới kể lại từng bước. */
function simulate(strat: Strategy, budget: boolean) {
  const rand = rng(17);
  const sched: Req[][] = Array.from({ length: SLOTS + 12 }, () => []);
  const bars: Bar[] = [];
  const snaps: { ghost: number[]; okUsers: number; errUsers: number; pending: number; attempts: number; users: number; hung: number; load: number; denied: number }[] = [];
  let id = 0;
  let okUsers = 0;
  let errUsers = 0;
  let attempts = 0;
  let users = 0;
  let hung = 0;
  for (let s = 0; s < SLOTS; s++) {
    const nNew = (s === 0 ? BURST : 0) + NEW;
    users += nNew;
    const fresh: Req[] = Array.from({ length: nNew }, () => ({ id: id++, att: 0 }));
    let denied = 0;
    if (strat === 'none') {
      const free = POOL - hung;
      const sent = Math.min(free, nNew);
      const drop = nNew - sent;
      const cap = Math.max(0, CAP - hung);
      const ok = Math.min(sent, cap);
      const stuck = sent - ok;
      hung += stuck;
      okUsers += ok;
      errUsers += drop;
      attempts += sent;
      bars.push({ fresh: sent, retry: 0, ok, fail: stuck, drop });
      snaps.push({ ghost: [], okUsers, errUsers, pending: hung, attempts, users, hung, load: sent, denied: 0 });
      continue;
    }
    const retries = sched[s];
    const all = [...retries, ...fresh].sort((a, b) => a.id - b.id);
    const load = all.length;
    const okN = load <= CAP ? load : Math.max(1, CAP - Math.floor((load - CAP) / 2));
    okUsers += okN;
    attempts += load;
    let tokens = budget ? BUDGET_PER_SLOT : Infinity;
    for (const r of all.slice(okN)) {
      if (r.att >= MAX_RETRIES) {
        errUsers++;
        continue;
      }
      if (tokens <= 0) {
        errUsers++;
        denied++;
        continue;
      }
      tokens--;
      let d: number;
      if (strat === 'immediate') d = 1;
      else if (strat === 'exponential') d = 1 + 2 * 2 ** r.att;
      else d = 1 + Math.floor(rand() * 2 * 2 ** r.att);
      r.att++;
      sched[s + d].push(r);
    }
    bars.push({ fresh: fresh.length, retry: retries.length, ok: okN, fail: load - okN, drop: denied });
    const ghost = sched.slice(0, SLOTS).map((q, i) => (i > s ? q.length : 0));
    const pending = sched.slice(s + 1).reduce((a, q) => a + q.length, 0);
    snaps.push({ ghost, okUsers, errUsers, pending, attempts, users, hung: 0, load, denied });
  }
  return { bars, snaps };
}

function build(inputs: Record<string, unknown>) {
  const strat = (['none', 'immediate', 'exponential', 'jitter'].includes(String(inputs.strategy)) ? inputs.strategy : 'immediate') as Strategy;
  const budget = inputs.budget === true && strat !== 'none';
  const { bars, snaps } = simulate(strat, budget);

  const r = recorder<S>({
    slot: -1,
    bars: [],
    ghost: [],
    cap: 20,
    pay: { text: 'khoẻ · ~20 req/100ms', tone: 'ok' },
    load: NEW,
    users: 0,
    okUsers: 0,
    errUsers: 0,
    pending: 0,
    attempts: 0,
    hung: 0,
    flow: { text: `${NEW} req / 100 ms`, tone: 'app' },
    focus: 'none',
  });
  const s = r.state;

  const applySlot = (k: number) => {
    const b = bars[k];
    const sn = snaps[k];
    s.slot = k;
    s.bars = bars.slice(0, k + 1).map((x) => ({ ...x }));
    s.ghost = sn.ghost.slice();
    s.users = sn.users;
    s.okUsers = sn.okUsers;
    s.errUsers = sn.errUsers;
    s.pending = sn.pending;
    s.attempts = sn.attempts;
    s.hung = sn.hung;
    s.load = b.fresh + b.retry;
    if (strat === 'none') {
      s.cap = Math.max(0, CAP - (k === 0 ? 0 : snaps[k - 1].hung));
      s.pay = s.hung >= CAP ? { text: 'treo · worker kẹt hết', tone: 'danger' } : { text: 'chậm · 4 req/100ms', tone: 'kernel' };
      s.flow = b.fresh ? { text: `${b.fresh} req gửi đi`, tone: 'app' } : { text: 'không còn thread để gửi', tone: 'danger' };
    } else {
      s.cap = CAP;
      s.pay = s.load > CAP ? { text: `quá tải · ${s.load} > ${CAP}`, tone: 'danger' } : { text: 'chậm · 4 req/100ms', tone: 'kernel' };
      s.flow = { text: `${b.fresh} mới + ${b.retry} retry`, tone: b.retry > b.fresh ? 'kernel' : 'app' };
    }
  };
  const amp = (k: number) => (snaps[k].attempts / Math.max(1, snaps[k].users)).toFixed(1);
  const ms = (k: number) => `${k * 100}ms`;

  /* ---------- 0. Bình thường ---------- */
  r.step({
    title: 'Bình thường: order-api gọi payment-svc',
    note: (
      <>
        <p>
          Mỗi đơn hàng, <b>order-api</b> gọi sang <b>payment-svc</b> để trừ tiền. Lúc khoẻ, payment-svc trả lời trong ~20 ms và chịu được
          khoảng 20 request mỗi 100 ms. Lưu lượng hiện tại chỉ 2 request / 100 ms, dư sức.
        </p>
        <p>
          Biểu đồ phía dưới là <b>dòng thời gian</b>: mỗi cột là 100 ms, chiều cao là số lần order-api gọi payment-svc trong khoảng đó (xanh
          dương = request mới, cam = retry). Chiến lược đang xem: <b>{STRAT_LABEL[strat]}</b>
          {budget ? ' + retry budget' : ''}.
        </p>
      </>
    ),
    code: 'client:@charge,@post',
    log: log.app(`order-api → payment-svc: ${NEW} req/100ms, p99 20ms`),
  });

  r.step(
    {
      title: 'Sự cố: DB của payment-svc chậm, sức chịu còn 4 req/100ms',
      note: (
        <>
          <p>
            Một truy vấn thiếu index làm DB của payment-svc chậm hẳn. Mỗi worker của nó giữ request lâu hơn, nên sức chịu tụt từ ~20 xuống{' '}
            <b>4 request mỗi 100 ms</b> (vạch đỏ đứt trên biểu đồ). Request vượt quá phải nằm chờ trong hàng đợi.
          </p>
          <p>
            Đúng lúc đó có đợt flash sale: <b>{BURST} đơn ập tới cùng lúc</b>, cộng {NEW} đơn đều đặn mỗi 100 ms. Đây là tình huống "service
            phụ thuộc xuống cấp" rất hay gặp. Câu hỏi: client nên làm gì khi không nhận được trả lời?
          </p>
        </>
      ),
      code: 'client:@timeout',
      log: log.warn('payment-svc: DB slow, capacity ~4 req/100ms'),
    },
    (st) => {
      st.cap = CAP;
      st.pay = { text: 'chậm · 4 req/100ms', tone: 'kernel' };
      st.focus = 'timeout';
    },
  );

  if (strat === 'none') {
    /* ---------- Không timeout: thread bị treo ---------- */
    r.step(
      {
        title: `t=0: ${BURST + NEW} request, thread pool có ${POOL} thread`,
        note: (
          <>
            <p>
              order-api xử lý mỗi request trên một thread lấy từ pool {POOL} thread (Tomcat, gunicorn sync worker, pool goroutine giới hạn…).
              {BURST + NEW} request tới, chỉ {POOL} cái có thread; {bars[0].drop} cái còn lại bị trả <code>503</code> ngay.
            </p>
            <p>
              payment-svc trả lời được {bars[0].ok}. {bars[0].fail} request còn lại bị kẹt cùng DB chậm. Vì <b>không có timeout</b>{' '}
              (<code>timeout: 0</code>), {bars[0].fail} thread của order-api cứ thế đứng chờ. Không lỗi, không log, chỉ im lặng chờ.
            </p>
          </>
        ),
        code: 'client:@post,@timeout',
        log: [log.app(`${POOL} req → payment-svc, ${bars[0].drop} bị từ chối (hết thread)`), log.warn(`${bars[0].fail} thread đang chờ, không có timeout`)],
      },
      () => {
        applySlot(0);
        s.focus = 'timeout';
      },
    );
    r.step(
      {
        title: 't=100ms: worker của payment-svc cũng kẹt hết',
        note: (
          <>
            <p>
              Các request bị treo vẫn chiếm worker bên payment-svc. Sức chịu thực tế của nó còn <b>{Math.max(0, CAP - snaps[0].hung)}</b>. Hai
              request mới tới cũng bị treo nốt. Pool của order-api: <b>{snaps[1].hung}/{POOL}</b> thread đang chờ.
            </p>
            <p className="muted">Đây là cách một service chậm "lây" sang service gọi nó: chậm không phải lỗi, nên không ai bỏ cuộc.</p>
          </>
        ),
        code: 'client:@post',
        log: log.warn(`order-api: ${snaps[1].hung}/${POOL} thread blocked on payment-svc`),
      },
      () => applySlot(1),
    );
    r.step(
      {
        title: `t=200ms: thread pool cạn (${snaps[2].hung}/${POOL})`,
        note: (
          <>
            <p>
              Thêm {bars[2].fail} thread bị treo. Toàn bộ {POOL} thread của order-api giờ đều đang chờ payment-svc. Không còn thread nào để
              phục vụ bất kỳ request nào khác.
            </p>
          </>
        ),
        code: 'client:@post',
        log: log.warn(`order-api: thread pool exhausted (${POOL}/${POOL})`),
      },
      () => applySlot(2),
    );
    r.step(
      {
        title: 't=300ms: order-api từ chối mọi thứ, kể cả /health',
        note: (
          <>
            <p>
              Request mới tới order-api bị từ chối ngay vì hết thread. Tệ hơn: các endpoint <b>không hề cần payment</b> như{' '}
              <code>GET /products</code> hay <code>/health</code> cũng chết vì dùng chung pool. Load balancer thấy health check fail và rút
              order-api khỏi vòng quay.
            </p>
            <p>
              Đây là <b>cascading failure</b>: một DB chậm ở payment-svc làm sập order-api, rồi có thể tới cả API gateway phía trước.
            </p>
          </>
        ),
        log: [log.warn('GET /products → 503 (no thread)'), log.warn('LB: order-api unhealthy')],
      },
      () => applySlot(3),
    );
    r.step(
      {
        title: 't=400–1500ms: hệ thống đứng yên',
        note: (
          <>
            <p>
              Suốt 1,2 giây sau, order-api không gửi thêm được request nào. Tổng cộng <b>{snaps[SLOTS - 1].errUsers}</b> trên{' '}
              {snaps[SLOTS - 1].users} user nhận lỗi, {snaps[SLOTS - 1].hung} request vẫn treo. Kể cả khi DB của payment-svc hồi phục, các
              kết nối bị treo có thể không bao giờ trả lời (gói tin bị mất, máy bên kia đã restart).
            </p>
          </>
        ),
        log: log.warn(`${snaps[SLOTS - 1].errUsers}/${snaps[SLOTS - 1].users} user nhận lỗi`),
      },
      () => applySlot(SLOTS - 1),
    );
    r.step(
      {
        title: 'Vì sao TCP không tự cứu?',
        note: (
          <>
            <p>
              Kết nối TCP không có dữ liệu đi qua thì không có gì để phát hiện lỗi. TCP keepalive trên Linux mặc định chỉ bắt đầu thăm dò sau{' '}
              <b>2 giờ</b> (<code>net.ipv4.tcp_keepalive_time = 7200</code>). Nhiều thư viện HTTP mặc định <b>không có read timeout</b>:{' '}
              <code>requests</code> của Python, <code>http.Client</code> của Go, <code>fetch</code> của Node đều chờ vô hạn nếu bạn không đặt.
            </p>
          </>
        ),
        code: 'client:@timeout',
        log: log.os('tcp_keepalive_time=7200s: quá chậm để cứu request'),
      },
      () => {
        s.focus = 'timeout';
      },
    );
    r.step(
      {
        title: 'Hai loại timeout: connect và read',
        note: (
          <>
            <p>
              <b>Connect timeout</b> (vd 200–500 ms): chờ bắt tay TCP. Máy đích chết hẳn thì lỗi nhanh ở đây. <b>Read timeout</b> (hay
              request timeout): chờ phản hồi sau khi đã gửi. Đặt dựa trên p99 của dịch vụ đích, ví dụ p99 = 40 ms thì timeout 100–200 ms.
            </p>
            <p>
              Có thêm <b>deadline</b>: request của user chỉ còn 800 ms thì lời gọi xuống dưới không được chờ quá 800 ms. gRPC truyền deadline
              theo request; với HTTP bạn tự truyền qua header.
            </p>
          </>
        ),
        code: 'client:@timeout',
        log: log.app('timeout: connect 300ms, read 100ms, deadline theo request'),
      },
    );
    r.step(
      {
        title: 'Thêm một lớp: pool riêng cho lời gọi payment (bulkhead)',
        note: (
          <>
            <p>
              Ngay cả có timeout, một dependency chậm vẫn có thể chiếm phần lớn thread trong lúc chờ. Cách ly bằng <b>bulkhead</b>: lời gọi
              payment chỉ được dùng tối đa, ví dụ, 4 thread riêng. Hết 4 thread đó thì lời gọi payment fail fast, còn{' '}
              <code>GET /products</code> và <code>/health</code> vẫn có thread để chạy.
            </p>
            <p className="muted">
              Tên lấy từ vách ngăn trong thân tàu: một khoang thủng không làm chìm cả tàu. Xem thêm ở bài{' '}
              <a href="#/lesson/circuit-breaker">Circuit breaker</a>.
            </p>
          </>
        ),
        log: log.app('bulkhead: payment calls ≤ 4 thread, phần còn lại cho API khác'),
      },
    );
    r.step(
      {
        title: 'Có timeout thì sao? Thread được trả lại, nhưng user nhận lỗi',
        note: (
          <>
            <p>
              Với <code>timeout: 100</code>, mỗi thread chờ tối đa 100 ms rồi được trả về pool. order-api còn sống, <code>/products</code> vẫn
              chạy. Nhưng các đơn hàng kia sẽ báo lỗi. Bước tiếp theo tự nhiên là <b>thử lại</b>, và đó là chỗ dễ làm hỏng mọi thứ hơn nữa.
            </p>
            <p>Đổi Inputs sang "Retry ngay lập tức", rồi "Exponential", rồi "Exponential + jitter" để so sánh trên cùng sự cố.</p>
          </>
        ),
        code: 'client:@timeout,@retryable',
        log: log.ok('timeout 100ms: thread không bao giờ bị giữ quá 100ms'),
      },
    );
  } else {
    /* ---------- Có timeout + retry ---------- */
    r.step(
      {
        title: `t=0: ${BURST + NEW} request, payment-svc chỉ trả lời được ${bars[0].ok}`,
        note: (
          <>
            <p>
              {BURST + NEW} request cùng tới trong 100 ms đầu. payment-svc vượt tải: nó chỉ xong {bars[0].ok}, các request còn lại vượt{' '}
              <b>timeout 100 ms</b>. order-api bỏ chờ, giải phóng thread và nhận lỗi <code>ETIMEDOUT</code>.
            </p>
            <p className="muted">
              Lưu ý: khi quá tải, sức chịu thực tế còn <b>thấp hơn</b> 4. payment-svc vẫn tốn công xử lý những request mà client đã bỏ đi
              (wasted work), cộng thêm hàng đợi dài và context switch.
            </p>
          </>
        ),
        code: 'client:@post,@timeout',
        log: [log.app(`${BURST + NEW} req → payment-svc`), log.warn(`${bars[0].fail} req ETIMEDOUT sau 100ms`)],
      },
      () => {
        applySlot(0);
        s.ghost = [];
        s.pending = 0;
        s.focus = 'timeout';
      },
    );
    const g0 = snaps[0].ghost
      .map((n, i) => (n ? `${ms(i)}: ${n}` : ''))
      .filter(Boolean)
      .join(', ');
    r.step(
      {
        title: 'Timeout có được retry không? Có, vì an toàn',
        note: (
          <>
            <p>
              <code>isRetryable</code> chỉ cho retry các lỗi <b>tạm thời</b>: timeout, connection reset, 429, 502/503/504. Lỗi 4xx như 400,
              409, 422 là lỗi của chính request, gửi lại bao nhiêu lần cũng vậy.
            </p>
            <p>
              Timeout với một lệnh <b>POST trừ tiền</b> là ca khó: có thể payment-svc đã trừ tiền xong nhưng trả lời chậm. Retry chỉ an toàn
              vì request mang <code>Idempotency-Key</code>: payment-svc thấy key cũ thì trả lại kết quả cũ thay vì trừ tiền lần nữa (bài{' '}
              <a href="#/lesson/idempotency-key">Idempotency key</a>).
            </p>
            <p>
              Lịch retry ({STRAT_LABEL[strat].toLowerCase()}): {g0 || 'không có'}. Các ô viền cam đứt trên biểu đồ là retry đã hẹn.
            </p>
          </>
        ),
        code: 'client:@idem,@retryable,@classify',
        log: log.app(`schedule ${snaps[0].pending} retries`),
      },
      () => {
        s.ghost = snaps[0].ghost.slice();
        s.pending = snaps[0].pending;
        s.focus = 'retryable';
      },
    );

    const stratLine =
      strat === 'immediate' ? '@immediate' : strat === 'exponential' ? '@exponential' : '@jitter';
    const commentary = (k: number) => {
      const b = bars[k];
      const load = b.fresh + b.retry;
      if (strat === 'immediate') {
        if (k === 1)
          return (
            <p>
              Retry <b>ngay</b> nghĩa là tất cả request vừa lỗi quay lại đúng lúc payment-svc đang ngộp nhất. Request mới cộng retry cũ: tải
              tăng chứ không giảm.
            </p>
          );
        if (k === 3)
          return (
            <p>
              Tải đã lên {load} lần gọi / 100 ms, gấp {(load / NEW).toFixed(0)} lần lưu lượng thật. Mỗi lần lỗi lại đẻ thêm một lần gọi. Đây là{' '}
              <b>retry storm</b>.
            </p>
          );
        if (k === 4)
          return (
            <p>
              Lứa đầu hết 3 lượt retry nên bỏ cuộc và báo lỗi cho user. Nhưng tải không về bình thường: request mới lỗi rồi lại retry, giữ
              payment-svc ở mức {load}/100 ms.
            </p>
          );
        if (k === 7)
          return (
            <p>
              Hệ thống kẹt trong trạng thái <b>metastable failure</b>: nguyên nhân gốc vẫn vậy, nhưng chính retry giữ payment-svc quá tải. Chỉ
              {' '}{b.ok}/{load} lần gọi thành công. Dù DB có được sửa, tải dồn từ retry vẫn có thể giữ nó ngã.
            </p>
          );
      }
      if (strat === 'exponential') {
        if (k === 1)
          return (
            <p>
              Các request lỗi đều ngủ đúng 200 ms. payment-svc được thở: chỉ còn request mới. Nhưng chú ý: chúng lỗi <b>cùng lúc</b> nên cũng
              sẽ quay lại <b>cùng lúc</b>.
            </p>
          );
        if (k === 3)
          return (
            <p>
              Đúng như dự đoán: cả đàn retry ập về một lượt, {load} lần gọi trong 100 ms. Backoff giảm <b>tổng</b> tải nhưng không phá được sự{' '}
              <b>đồng bộ</b>: các client vẫn đi thành bầy (thundering herd).
            </p>
          );
        if (k === 5)
          return (
            <p>
              Khoảng giữa các đợt, payment-svc rảnh (cột thấp, dưới vạch). Sức chịu bị lãng phí lúc rảnh, rồi bị vượt lúc đàn retry tới. Biểu đồ
              có dạng răng cưa.
            </p>
          );
        if (k === 7)
          return (
            <p>
              Lần retry thứ 3 phải chờ 800 ms. Lỗi ít hơn retry ngay, nhưng user chờ lâu: {snaps[k].pending} request vẫn đang ngủ chờ lượt sau.
            </p>
          );
      }
      if (strat === 'jitter') {
        if (k === 1)
          return (
            <p>
              Với <b>full jitter</b>, mỗi request ngủ một khoảng <b>ngẫu nhiên</b> trong [0, 200 ms]. Đàn retry bị rải ra nhiều slot thay vì
              dồn vào một chỗ.
            </p>
          );
        if (k === 3)
          return (
            <p>
              Các cột thấp và đều hơn hẳn. payment-svc nhận ~{load} lần gọi / 100 ms, sát với sức chịu {CAP}, nên phần lớn thành công thay vì
              cùng nhau thất bại.
            </p>
          );
        if (k === 6)
          return (
            <p>
              Hàng retry đang cạn dần. Mọi request đều kết thúc sớm hơn so với exponential không jitter, dù trung bình mỗi request ngủ{' '}
              <b>ít hơn</b>. Ngẫu nhiên hoá không làm chậm, nó làm <b>đều</b>.
            </p>
          );
      }
      return null;
    };

    for (let k = 1; k <= 7; k++) {
      const b = bars[k];
      const load = b.fresh + b.retry;
      const over = load > CAP;
      r.step(
        {
          title: `t=${ms(k)}: ${b.fresh} mới + ${b.retry} retry = ${load} lần gọi${over ? ' (quá tải)' : ''}`,
          note: (
            <>
              <p>
                payment-svc nhận {load} lần gọi, chịu được {CAP}: <b>{b.ok}</b> thành công, <b>{b.fail}</b> timeout
                {b.drop ? `, ${b.drop} retry bị ngân sách chặn` : ''}. Từ đầu tới giờ: {snaps[k].attempts} lần gọi cho {snaps[k].users} request
                thật (×{amp(k)}).
              </p>
              {commentary(k)}
            </>
          ),
          code: b.retry ? `client:@sleep,${stratLine}` : 'client:@post',
          log: over
            ? log.warn(`t=${ms(k)} load=${load} cap=${CAP} ok=${b.ok} fail=${b.fail}`)
            : log.net(`t=${ms(k)} load=${load} cap=${CAP} ok=${b.ok}`),
        },
        () => {
          applySlot(k);
          s.focus = b.drop ? 'budget' : 'none';
        },
      );
    }

    const last = SLOTS - 1;
    const tailLoads = bars.slice(8).map((b) => b.fresh + b.retry);
    const tailMax = Math.max(...tailLoads);
    r.step(
      {
        title: `t=800–1500ms: ${tailMax > CAP ? 'vẫn quá tải' : 'trở lại nhịp bình thường'}`,
        note: (
          <>
            <p>
              Nửa sau dòng thời gian, tải cao nhất là {tailMax} lần gọi / 100 ms (lưu lượng thật là {NEW}).{' '}
              {tailMax > CAP
                ? 'payment-svc không thoát ra được: retry tự nuôi chính nó.'
                : 'payment-svc đã xử lý xong phần dồn ứ, chỉ còn lưu lượng thật.'}
            </p>
            <p>
              Kết quả sau 1,6 s: <b>{snaps[last].okUsers}</b> request thành công, <b>{snaps[last].errUsers}</b> báo lỗi, {snaps[last].pending}{' '}
              còn chờ. Tổng {snaps[last].attempts} lần gọi cho {snaps[last].users} request (khuếch đại ×{amp(last)}).
            </p>
          </>
        ),
        code: `client:${stratLine}`,
        log: log[tailMax > CAP ? 'warn' : 'ok'](`total attempts=${snaps[last].attempts} (×${amp(last)}), errors=${snaps[last].errUsers}`),
      },
      () => {
        applySlot(last);
        s.focus = 'none';
      },
    );

    r.step(
      {
        title: 'Retry budget: chặn trần số retry',
        note: budget ? (
          <>
            <p>
              Ngân sách đang bật: mỗi 100 ms instance chỉ được retry tối đa {BUDGET_PER_SLOT} lần. Retry vượt ngân sách bị huỷ và báo lỗi ngay.
              Nhờ vậy tải lên payment-svc không bao giờ vượt quá <b>lưu lượng thật + {BUDGET_PER_SLOT}</b>, dù chiến lược backoff là gì.
            </p>
            <p>
              Đổi lại, một số user nhận lỗi sớm hơn. Đó là đánh đổi có chủ đích: hy sinh vài request để cả hệ thống không chìm. Thực tế ngân
              sách thường là tỉ lệ, ví dụ retry ≤ 10% số request (gRPC <code>retryThrottling</code>, Envoy <code>retry_budget</code>).
            </p>
          </>
        ) : (
          <>
            <p>
              Backoff chỉ quyết định <b>khi nào</b> retry, chưa giới hạn <b>bao nhiêu</b>. Với 3 retry, trường hợp xấu nhất tải nhân 4. Gọi qua
              nhiều tầng còn tệ hơn: mỗi tầng retry 3 lần, 3 tầng chồng nhau thành 4 × 4 × 4 = <b>64 lần</b>.
            </p>
            <p>
              <b>Retry budget</b> đặt trần cho cả instance: ví dụ retry không quá 10–20% số request. Hết ngân sách thì lỗi ngay. Bật "Retry
              budget" trong Inputs để thấy biểu đồ thay đổi.
            </p>
          </>
        ),
        code: 'retry-budget:@acquire',
        log: log.app(budget ? `retry budget: ${BUDGET_PER_SLOT} retry/100ms` : 'retry budget: tắt'),
      },
      (st) => {
        st.focus = 'budget';
      },
    );
    r.step(
      {
        title: 'Lỗi 4xx: không retry',
        note: (
          <>
            <p>
              Giả sử payment-svc trả <code>422 card_expired</code>. <code>isRetryable</code> trả về <code>false</code> nên order-api báo lỗi
              ngay cho user, không tốn thêm lần gọi nào. Retry lỗi do dữ liệu sai chỉ làm tăng tải và làm chậm thông báo lỗi.
            </p>
            <p>
              <code>429 Too Many Requests</code> và <code>503</code> thì được retry, nhưng nên tôn trọng header <code>Retry-After</code> nếu
              server gửi kèm.
            </p>
          </>
        ),
        code: 'client:@retryable,@codes',
        log: [log.warn('payment-svc → 422 card_expired'), log.app('isRetryable=false → trả lỗi ngay')],
      },
      (st) => {
        st.focus = 'retryable';
        st.flow = { text: '422 card_expired', tone: 'danger' };
      },
    );
  }

  const fin = snaps[SLOTS - 1];
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Ba lớp phòng thủ khi gọi service khác: <b>timeout</b> (không để thread bị giữ mãi), <b>retry có chọn lọc</b> (chỉ lỗi tạm thời, chỉ
            request idempotent) và <b>backoff có jitter + retry budget</b> (retry không biến thành bão).
          </p>
          <p>
            Với "{STRAT_LABEL[strat]}"{budget ? ' + budget' : ''}: {fin.okUsers}/{fin.users} thành công, {fin.errUsers} lỗi, {fin.attempts} lần
            gọi. Thử các chiến lược khác trong Inputs và so sánh hình dạng biểu đồ: bậc thang (retry ngay), răng cưa (exponential), đều (jitter).
          </p>
        </>
      ),
      code: 'client:@timeout,@jitter',
      log: log.ok(`${fin.okUsers}/${fin.users} ok, ${fin.errUsers} lỗi, ${fin.attempts} lần gọi`),
    },
    (st) => {
      st.focus = 'none';
      st.flow = null;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const X0 = 64;
const SW = 54.5;
const BW = 30;
const BASE_Y = 452;
const UNIT = 12;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const strat = (inputs.strategy as Strategy) ?? 'immediate';
  const budget = inputs.budget === true && strat !== 'none';
  const loadTone: Tone = s.load > s.cap ? 'danger' : s.slot < 0 ? 'ok' : 'kernel';
  const gaugeW = 250;
  const capY = BASE_Y - s.cap * UNIT;
  const formula: Record<Strategy, string> = {
    none: 'timeout: 0 (chờ mãi) · không retry',
    immediate: 'lỗi → gọi lại ngay',
    exponential: 'ngủ 200 · 400 · 800 ms',
    jitter: 'ngủ random(0, 200·2ⁿ) ms',
  };
  return (
    <Stage label="Retry, timeout và backoff">
      {/* order-api */}
      <Box x={16} y={14} w={300} h={200} title="order-api" sub="POST /orders → charge()" tone="app" active={s.slot >= 0}>
        {strat === 'none' ? (
          <>
            <Slots
              x={12}
              y={72}
              slotW={30}
              slotH={26}
              capacity={POOL}
              label={`thread pool: ${s.hung}/${POOL} đang treo`}
              items={Array.from({ length: s.hung }, (_, i) => ({ id: `t${i}`, text: '⏳', tone: 'danger' as Tone }))}
            />
            <Label x={12} y={130} size={13} mono>
              request của user: {s.users}
            </Label>
            <Label x={12} y={150} size={13} mono tone="ok">
              ✓ thành công: {s.okUsers}
            </Label>
            <Label x={12} y={170} size={13} mono tone="danger">
              ✗ bị từ chối (503): {s.errUsers}
            </Label>
            <Label x={12} y={190} size={13} mono tone="muted">
              lần gọi payment: {s.attempts}
            </Label>
          </>
        ) : (
          <>
            <Label x={12} y={64} size={13} mono>
              request của user: {s.users}
            </Label>
            <Label x={12} y={86} size={13} mono tone="ok">
              ✓ thành công: {s.okUsers}
            </Label>
            <Label x={12} y={108} size={13} mono tone="danger">
              ✗ báo lỗi cho user: {s.errUsers}
            </Label>
            <Label x={12} y={130} size={13} mono tone="kernel">
              ⏳ đang chờ retry: {s.pending}
            </Label>
            <Label x={12} y={152} size={13} mono>
              lần gọi payment: {s.attempts}
            </Label>
            <Label x={12} y={176} size={13} tone={s.users && s.attempts / s.users > 1.6 ? 'danger' : 'muted'}>
              khuếch đại: ×{s.users ? (s.attempts / s.users).toFixed(1) : '1.0'} so với tải thật
            </Label>
          </>
        )}
      </Box>

      {/* Dây nối + gói */}
      <Wire from={[316, 70]} to={[644, 70]} tone={s.flow?.tone ?? 'muted'} active={!!s.flow} arrow="end" />
      {s.flow && <Packet key="flow" x={480} y={70} layers={[{ text: s.flow.text, tone: s.flow.tone }]} />}

      {/* Chính sách */}
      <Html x={330} y={104} w={300} h={110}>
        <div className={`minitable tone-${s.focus === 'budget' ? 'dns' : 'kernel'}`} style={{ padding: '6px 10px', fontSize: 13 }}>
          <div style={{ fontWeight: 700, marginBottom: 2 }}>{STRAT_LABEL[strat]}</div>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: 1.6 }}>
            <div>{formula[strat]}</div>
            <div>
              timeout {strat === 'none' ? '∞' : '100 ms'} · retry tối đa {strat === 'none' ? 0 : MAX_RETRIES}
            </div>
            <div style={{ color: budget ? 'var(--c-dns)' : 'var(--muted)' }}>
              retry budget: {budget ? `${BUDGET_PER_SLOT} / 100 ms` : 'tắt'}
            </div>
          </div>
        </div>
      </Html>

      {/* payment-svc */}
      <Box x={644} y={14} w={300} h={200} title="payment-svc" sub="POST /charges" tone={s.pay.tone} active={s.load > s.cap}>
        <Pill x={12} y={50} text={s.pay.text} tone={s.pay.tone} solid={s.pay.tone === 'danger'} />
        <Label x={12} y={98} size={13}>
          nhận {s.load} lần gọi / 100 ms · chịu {s.cap}
        </Label>
        <rect x={12} y={108} width={gaugeW} height={14} rx={7} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
        <rect
          x={12}
          y={108}
          width={Math.min(gaugeW, (gaugeW * s.load) / 16)}
          height={14}
          rx={7}
          className={`tone-${loadTone}`}
          style={{ fill: 'var(--tone)', opacity: 0.75, transition: 'width var(--dur)' }}
        />
        <line
          x1={12 + (gaugeW * Math.min(16, s.cap)) / 16}
          x2={12 + (gaugeW * Math.min(16, s.cap)) / 16}
          y1={102}
          y2={128}
          className="tone-danger"
          style={{ stroke: 'var(--tone)', strokeWidth: 2, strokeDasharray: '3 2' }}
        />
        <Label x={12} y={150} size={12} tone="muted">
          {strat === 'none' ? 'request vượt sức chịu: treo trong hàng đợi' : 'vượt sức chịu: client timeout sau 100 ms'}
        </Label>
        <Label x={12} y={170} size={12} tone="muted">
          quá tải → còn xử lý được ít hơn {CAP}
        </Label>
      </Box>

      {/* Biểu đồ dòng thời gian */}
      <Label x={20} y={242} size={15} weight={700}>
        Số lần gọi payment-svc mỗi 100 ms
      </Label>
      <g className="tone-app">
        <rect x={560} y={231} width={12} height={12} rx={3} style={{ fill: 'var(--tone)' }} />
      </g>
      <Label x={577} y={242} size={12}>
        mới
      </Label>
      <g className="tone-kernel">
        <rect x={614} y={231} width={12} height={12} rx={3} style={{ fill: 'var(--tone)' }} />
        <rect x={680} y={231} width={12} height={12} rx={3} style={{ fill: 'none', stroke: 'var(--tone)', strokeDasharray: '3 2' }} />
      </g>
      <Label x={631} y={242} size={12}>
        retry
      </Label>
      <Label x={697} y={242} size={12}>
        retry đã hẹn
      </Label>
      <g className="tone-danger">
        <rect x={782} y={231} width={12} height={12} rx={3} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
      </g>
      <Label x={799} y={242} size={12}>
        {strat === 'none' ? 'từ chối' : 'bị budget chặn'}
      </Label>

      {/* trục */}
      <line x1={X0 - 6} x2={X0 + SLOTS * SW} y1={BASE_Y} y2={BASE_Y} style={{ stroke: 'var(--line-2)', strokeWidth: 1.5 }} />
      {[0, 4, 8, 12, 16].map((v) => (
        <g key={v}>
          <line x1={X0 - 6} x2={X0 + SLOTS * SW} y1={BASE_Y - v * UNIT} y2={BASE_Y - v * UNIT} style={{ stroke: 'var(--line)', strokeWidth: 0.6, opacity: v ? 0.6 : 0 }} />
          <Label x={X0 - 12} y={BASE_Y - v * UNIT + 4} size={11} anchor="end" tone="muted" mono>
            {v}
          </Label>
        </g>
      ))}

      {s.slot >= 0 && (
        <rect
          x={X0 + s.slot * SW + 2}
          y={BASE_Y - 16 * UNIT - 6}
          width={SW - 4}
          height={16 * UNIT + 6}
          rx={6}
          className="tone-app"
          style={{ fill: 'var(--tone)', opacity: 0.08, transition: 'x var(--dur)' }}
        />
      )}

      {Array.from({ length: SLOTS }).map((_, i) => {
        const b = s.bars[i];
        const cx = X0 + i * SW + SW / 2;
        const g = s.ghost[i] ?? 0;
        const parts: { n: number; tone: Tone; kind: 'fill' | 'ghost' }[] = b
          ? [
              { n: b.fresh, tone: 'app', kind: 'fill' },
              { n: b.retry, tone: 'kernel', kind: 'fill' },
            ]
          : [{ n: g, tone: 'kernel', kind: 'ghost' }];
        let y = BASE_Y;
        const total = parts.reduce((a, p) => a + p.n, 0);
        return (
          <g key={i}>
            {parts.map((p, j) => {
              if (!p.n) return null;
              const h = p.n * UNIT;
              y -= h;
              return (
                <rect
                  key={j}
                  x={cx - BW / 2}
                  y={y}
                  width={BW}
                  height={h - 1}
                  rx={3}
                  className={`tone-${p.tone}`}
                  style={
                    p.kind === 'fill'
                      ? { fill: 'var(--tone)', opacity: 0.85 }
                      : { fill: 'none', stroke: 'var(--tone)', strokeWidth: 1.5, strokeDasharray: '4 3' }
                  }
                />
              );
            })}
            {b && b.drop > 0 && (
              <rect
                x={cx + BW / 2 + 2}
                y={BASE_Y - Math.min(16, b.drop) * UNIT}
                width={9}
                height={Math.min(16, b.drop) * UNIT - 1}
                rx={2}
                className="tone-danger"
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.3 }}
              />
            )}
            {total > 0 && (
              <Label x={cx} y={y - 4} size={11} anchor="middle" mono tone={b ? undefined : 'kernel'}>
                {total}
              </Label>
            )}
            <Label x={cx} y={BASE_Y + 16} size={10.5} anchor="middle" mono tone={i === s.slot ? 'app' : 'muted'}>
              {i * 100}
            </Label>
            {b && (
              <>
                <Label x={cx - 2} y={BASE_Y + 32} size={10.5} anchor="end" mono tone="ok">
                  {b.ok}✓
                </Label>
                <Label x={cx + 2} y={BASE_Y + 32} size={10.5} anchor="start" mono tone={b.fail ? 'danger' : 'muted'}>
                  {b.fail}✗
                </Label>
              </>
            )}
          </g>
        );
      })}

      {s.slot >= 0 && s.cap <= 16 && (
        <g>
          <line x1={X0 - 6} x2={X0 + SLOTS * SW} y1={capY} y2={capY} className="tone-danger" style={{ stroke: 'var(--tone)', strokeWidth: 1.6, strokeDasharray: '7 5' }} />
          <Label x={X0 + SLOTS * SW} y={capY - 5} size={12} anchor="end" tone="danger">
            sức chịu {s.cap}
          </Label>
        </g>
      )}
      <Label x={X0 + SLOTS * SW} y={BASE_Y + 50} size={12} anchor="end" tone="muted">
        thời gian (ms) · hàng dưới: thành công ✓ / lỗi ✗
      </Label>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần timeout và retry đúng cách?</h2>
      <p>
        Trong hệ thống nhiều service, lỗi tạm thời là chuyện thường ngày: một pod đang restart, một gói tin bị rớt, DB bị khoá vài trăm ms.
        Retry giúp vượt qua những lỗi đó mà user không hề biết. Nhưng retry sai cách lại là một trong những nguyên nhân phổ biến nhất của sự
        cố lớn: service phía sau vừa chậm một chút, các client đồng loạt retry, tải nhân lên vài lần và nó không đứng dậy được nữa.
      </p>
      <p>
        Còn <b>không có timeout</b> thì tệ hơn: lỗi không hiện ra, thread cứ chờ, pool cạn, và service của bạn chết theo service mà nó gọi
        (cascading failure).
      </p>

      <h2>Cách làm đúng, theo thứ tự</h2>
      <ol>
        <li>
          <b>Luôn đặt timeout</b> cho mọi lời gọi mạng: connect timeout + read timeout, dựa trên p99 của service đích. Truyền <b>deadline</b>{' '}
          xuống các tầng dưới để không tầng nào chờ lâu hơn user còn chờ.
        </li>
        <li>
          <b>Chỉ retry khi hợp đồng API cho phép</b>: timeout, connection reset, 429, 502, 503, 504 là ứng viên cho thao tác idempotent. Thường không retry 400/401/403/404/422. Với 409, phân biệt xung đột nghiệp vụ cần sửa request với idempotency key đang xử lý có thể chờ rồi gửi lại cùng key; xem mã lỗi và Retry-After.
        </li>
        <li>
          <b>Chỉ retry thao tác idempotent</b>: GET, PUT, DELETE, hoặc POST có <code>Idempotency-Key</code>. Timeout không có nghĩa là thất
          bại: có thể server đã làm xong.
        </li>
        <li>
          <b>Exponential backoff + jitter</b>: chờ lâu dần và ngẫu nhiên để các client không đi thành bầy.
        </li>
        <li>
          <b>Giới hạn số lần</b> (2–3) và đặt <b>retry budget</b> cho cả instance. Chỉ retry ở <b>một tầng</b>, thường là tầng gần user nhất
          hoặc tầng gọi trực tiếp service lỗi.
        </li>
      </ol>

      <h2>So sánh các chiến lược</h2>
      <table>
        <thead>
          <tr>
            <th>Chiến lược</th>
            <th>Thời gian chờ lần n</th>
            <th>Hình dạng tải</th>
            <th>Vấn đề</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Không retry</td>
            <td>-</td>
            <td>bằng tải thật</td>
            <td>mọi lỗi tạm thời đều tới tay user</td>
          </tr>
          <tr>
            <td>Retry ngay</td>
            <td>0</td>
            <td>bậc thang, dính trên trần</td>
            <td>retry storm, metastable failure</td>
          </tr>
          <tr>
            <td>Fixed delay</td>
            <td>d</td>
            <td>đợt dồn cách đều</td>
            <td>vẫn đồng bộ</td>
          </tr>
          <tr>
            <td>Exponential</td>
            <td>base · 2ⁿ</td>
            <td>răng cưa</td>
            <td>thundering herd, phí sức chịu lúc rảnh</td>
          </tr>
          <tr>
            <td>Exponential + full jitter</td>
            <td>random(0, base · 2ⁿ)</td>
            <td>đều</td>
            <td>độ trễ từng request khó đoán (chấp nhận được)</td>
          </tr>
        </tbody>
      </table>
      <p>
        Có vài biến thể jitter: <b>full jitter</b> <code>random(0, x)</code>, <b>equal jitter</b> <code>x/2 + random(0, x/2)</code>,{' '}
        <b>decorrelated jitter</b> <code>min(cap, random(base, prev · 3))</code>. Full jitter đơn giản và thường cho tổng số lần gọi thấp nhất.
        Luôn có <code>cap</code> (vd 10–30 s) để thời gian chờ không tăng vô hạn.
      </p>

      <h2>Retry storm nhân lên qua nhiều tầng</h2>
      <p>
        Gateway → order-api → payment-svc → bank-adapter, mỗi tầng retry 3 lần (4 lần gọi). Khi bank-adapter lỗi, nó nhận tới 4 × 4 × 4 = 64
        lần gọi cho mỗi request của user. Cách chữa: retry ở một tầng duy nhất, các tầng khác fail fast; hoặc tầng dưới trả mã lỗi đặc biệt
        (vd header <code>x-no-retry</code>) để tầng trên không retry tiếp.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Dùng thư viện HTTP với timeout mặc định.</b> Python <code>requests</code>, Go <code>http.Client{'{}'}</code>, Node{' '}
          <code>fetch</code> mặc định không có read timeout.
        </li>
        <li>
          <b>Timeout tầng trên ngắn hơn tầng dưới.</b> Gateway timeout 1 s nhưng service gọi DB với timeout 5 s và retry 3 lần: tầng dưới
          vẫn làm việc vô ích rất lâu sau khi user đã nhận lỗi.
        </li>
        <li>
          <b>Retry POST không có idempotency key</b>: trừ tiền hai lần, gửi email hai lần.
        </li>
        <li>
          <b>Retry cả lỗi 4xx</b>: chậm báo lỗi và tăng tải vô ích.
        </li>
        <li>
          <b>Retry khi service đã chết hẳn</b>: lúc đó cần <a href="#/lesson/circuit-breaker">circuit breaker</a> để ngừng gọi hẳn một lúc.
        </li>
      </ul>

      <h2>Cấu hình thực tế</h2>
      <pre>
        <code>{`# Envoy v3: retry_policy nằm trong route action (RouteAction)
retry_policy:
  retry_on: "5xx,reset,connect-failure,retriable-4xx"
  num_retries: 2
  per_try_timeout: 0.2s
  retry_back_off: { base_interval: 0.1s, max_interval: 2s }   # có jitter sẵn

# Đoạn riêng trong upstream cluster: budget giới hạn retry đồng thời
circuit_breakers:
  thresholds:
  - priority: DEFAULT
    retry_budget: { budget_percent: { value: 20 }, min_retry_concurrency: 3 }

# Python: tenacity
@retry(stop=stop_after_attempt(3), wait=wait_random_exponential(multiplier=0.2, max=5),
       retry=retry_if_exception_type((Timeout, ConnectionError)))

# Java: resilience4j
resilience4j.retry.instances.payment:
  maxAttempts: 3
  waitDuration: 200ms
  enableExponentialBackoff: true
  enableRandomizedWait: true

# curl để thử
curl --max-time 2 --retry 3 --retry-delay 1 https://api.example.com/health`}</code>
      </pre>
      <p>
        Xem thêm: <a href="#/lesson/circuit-breaker">Circuit breaker</a> (ngừng gọi service đang chết),{' '}
        <a href="#/lesson/idempotency-key">Idempotency key</a> (retry POST an toàn), <a href="#/lesson/rate-limiting">Rate limiting</a> (phía
        server trả 429 + Retry-After), <a href="#/lesson/backpressure">Backpressure</a>, <a href="#/lesson/connection-pool">Connection pool</a>{' '}
        (vì sao pool cạn thì cả service đứng).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'retry-backoff',
  section: 'scale',
  order: 724,
  level: 'Middle',
  title: 'Retry, timeout & exponential backoff có jitter',
  short: 'Retry & backoff',
  summary:
    'Gọi service khác thì phải đặt timeout và retry đúng cách. Retry dồn dập làm sập service, jitter giúp dàn đều.',
  code: [
    { name: 'client', lang: 'go', source: '', variants: CLIENT, caption: 'order-api gọi payment-svc: timeout, retry, backoff' },
    { name: 'retry-budget', lang: 'go', source: '', variants: BUDGET, caption: 'Giới hạn số retry của cả instance' },
  ],
  inputs: [
    {
      key: 'strategy',
      label: 'Chiến lược',
      type: 'select',
      options: [
        { value: 'none', label: 'Không timeout, không retry' },
        { value: 'immediate', label: 'Timeout + retry ngay' },
        { value: 'exponential', label: 'Timeout + exponential backoff' },
        { value: 'jitter', label: 'Timeout + exponential + full jitter' },
      ],
      hint: 'Cùng một sự cố, khác cách client phản ứng',
    },
    { key: 'budget', label: 'Retry budget (2 retry / 100 ms)', type: 'toggle', hint: 'Chặn trần số retry của cả instance' },
  ],
  defaults: { strategy: 'immediate', budget: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Request mới · order-api' },
    { tone: 'kernel', label: 'Retry · service đang chậm' },
    { tone: 'danger', label: 'Quá tải · timeout · bị từ chối' },
    { tone: 'ok', label: 'Thành công' },
    { tone: 'dns', label: 'Retry budget' },
  ],
};

export default lesson;
