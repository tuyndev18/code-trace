import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Packet, Pill, Slots, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Br = 'CLOSED' | 'OPEN' | 'HALF_OPEN';
type Kind = 'ok' | 'fail' | 'fast' | 'trialOk' | 'trialFail';
type Trans = 'trip' | 'cool' | 'trialOk' | 'trialFail' | null;

interface Req {
  t: number;
  kind: Kind;
  state: Br;
  depUp: boolean;
}

interface S {
  t: number;
  br: Br;
  window: boolean[];
  openedAt: number | null;
  depUp: boolean;
  reqs: Req[];
  /** Gói đang đi: tới service phía sau hay quay về bằng fallback. */
  flow: null | { at: 'svc' | 'api' | 'client'; text: string; tone: Tone };
  trans: Trans;
  resp: { text: string; tone: Tone } | null;
  threads: number;
}

const WINDOW = 6;
const OPEN_S = 5;
const DOWN_AT = 3;
const TIMEOUT_MS = 2000;

const BREAKER: CodeFile['variants'] = {
  go: {
    file: 'breaker.go',
    source: `// breaker.go: circuit breaker rút gọn (sony/gobreaker làm tương tự bên trong)
type State int

const (Closed State = iota; Open; HalfOpen)

type Breaker struct {
	mu                    sync.Mutex
	state                 State «init»
	window                []bool    // kết quả các lần gọi gần nhất «init»
	openedAt              time.Time «init»
	Threshold, WindowSize int
	OpenFor               time.Duration
}

func (b *Breaker) Call(ctx context.Context, fn func(context.Context) (any, error), fallback func() any) any { «call»
	b.mu.Lock()
	if b.state == Open { «open»
		if time.Since(b.openedAt) < b.OpenFor {
			b.mu.Unlock()
			return fallback() // fail fast: không gọi xuống dưới «fast»
		}
		b.state = HalfOpen // hết thời gian chờ: cho 1 request thử «half»
	}
	b.mu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	res, err := fn(ctx) «timeout»
	if err != nil {
		b.onFailure() «onfail»
		return fallback()
	}
	b.onSuccess()
	return res «ret»
}

func (b *Breaker) onSuccess() {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.state == HalfOpen { // thử thành công: đóng mạch «trialok»
		b.state, b.window = Closed, nil «trialok»
	} else {
		b.record(true) «recok»
	}
}

func (b *Breaker) onFailure() {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.state == HalfOpen { // thử lỗi: mở lại «trialfail»
		b.trip() «trialfail»
		return
	}
	b.record(false)
	fails := 0
	for _, ok := range b.window { if !ok { fails++ } } «count»
	if fails >= b.Threshold { b.trip() } «threshold»
}

func (b *Breaker) record(ok bool) {
	b.window = append(b.window, ok)
	if len(b.window) > b.WindowSize { b.window = b.window[1:] }
}

func (b *Breaker) trip() { b.state, b.openedAt = Open, time.Now() } «trip»
`,
  },
  node: {
    file: 'breaker.ts',
    source: `// breaker.ts: circuit breaker rút gọn (opossum làm tương tự bên trong)
type State = "CLOSED" | "OPEN" | "HALF_OPEN";

export class CircuitBreaker {
  state: State = "CLOSED"; «init»
  private window: boolean[] = [];        // kết quả các lần gọi gần nhất «init»
  private openedAt = 0; «init»
  constructor(private threshold: number, private windowSize = 6, private openMs = 5000) {}

  async call<T>(fn: (signal: AbortSignal) => Promise<T>, fallback: () => Promise<T>): Promise<T> { «call»
    if (this.state === "OPEN") { «open»
      if (Date.now() - this.openedAt < this.openMs) {
        return fallback();               // fail fast: không gọi xuống dưới «fast»
      }
      this.state = "HALF_OPEN";          // hết thời gian chờ: cho 1 request thử «half»
    }
    try {
      const res = await fn(AbortSignal.timeout(2000)); «timeout»
      this.onSuccess();
      return res; «ret»
    } catch {
      this.onFailure(); «onfail»
      return fallback();
    }
  }

  private onSuccess() {
    if (this.state === "HALF_OPEN") {    // thử thành công: đóng mạch «trialok»
      this.state = "CLOSED"; «trialok»
      this.window = []; «trialok»
    } else this.record(true); «recok»
  }

  private onFailure() {
    if (this.state === "HALF_OPEN") return this.trip(); // thử lỗi: mở lại «trialfail»
    this.record(false);
    const fails = this.window.filter((ok) => !ok).length; «count»
    if (fails >= this.threshold) this.trip(); «threshold»
  }

  private record(ok: boolean) {
    this.window.push(ok);
    if (this.window.length > this.windowSize) this.window.shift();
  }

  private trip() { this.state = "OPEN"; this.openedAt = Date.now(); } «trip»
}
`,
  },
  java: {
    file: 'CircuitBreaker.java',
    source: `// CircuitBreaker.java: circuit breaker rút gọn (Resilience4j làm tương tự bên trong)
public class CircuitBreaker {
  public enum State { CLOSED, OPEN, HALF_OPEN }

  private final int threshold, windowSize;
  private final Duration openFor;
  private volatile State state = State.CLOSED; «init»
  private final Deque<Boolean> window = new ArrayDeque<>(); // kết quả các lần gọi gần nhất «init»
  private Instant openedAt = Instant.EPOCH; «init»

  public CircuitBreaker(int threshold, int windowSize, Duration openFor) {
    this.threshold = threshold; this.windowSize = windowSize; this.openFor = openFor;
  }

  public <T> T call(Supplier<CompletableFuture<T>> fn, Supplier<T> fallback) { «call»
    synchronized (this) {
      if (state == State.OPEN) { «open»
        if (Instant.now().isBefore(openedAt.plus(openFor))) {
          return fallback.get();         // fail fast: không gọi xuống dưới «fast»
        }
        state = State.HALF_OPEN;         // hết thời gian chờ: cho 1 request thử «half»
      }
    }
    try {
      T res = fn.get().orTimeout(2, TimeUnit.SECONDS).join(); «timeout»
      onSuccess();
      return res; «ret»
    } catch (CompletionException e) {
      onFailure(); «onfail»
      return fallback.get();
    }
  }

  private synchronized void onSuccess() {
    if (state == State.HALF_OPEN) {      // thử thành công: đóng mạch «trialok»
      state = State.CLOSED; «trialok»
      window.clear(); «trialok»
    } else record(true); «recok»
  }

  private synchronized void onFailure() {
    if (state == State.HALF_OPEN) { trip(); return; } // thử lỗi: mở lại «trialfail»
    record(false);
    long fails = window.stream().filter(ok -> !ok).count(); «count»
    if (fails >= threshold) trip(); «threshold»
  }

  private void record(boolean ok) {
    window.addLast(ok);
    if (window.size() > windowSize) window.removeFirst();
  }

  private void trip() { state = State.OPEN; openedAt = Instant.now(); } «trip»
}
`,
  },
  csharp: {
    file: 'CircuitBreaker.cs',
    source: `// CircuitBreaker.cs: circuit breaker rút gọn (Polly làm tương tự bên trong)
public enum BreakerState { Closed, Open, HalfOpen }

public class CircuitBreaker(int threshold, int windowSize = 6, int openMs = 5000)
{
    public BreakerState State { get; private set; } = BreakerState.Closed; «init»
    private readonly Queue<bool> _window = new();   // kết quả các lần gọi gần nhất «init»
    private DateTime _openedAt = DateTime.MinValue; «init»

    public async Task<T> CallAsync<T>(Func<CancellationToken, Task<T>> fn, Func<Task<T>> fallback) «call»
    {
        if (State == BreakerState.Open) «open»
        {
            if ((DateTime.UtcNow - _openedAt).TotalMilliseconds < openMs)
                return await fallback();       // fail fast: không gọi xuống dưới «fast»
            State = BreakerState.HalfOpen;     // hết thời gian chờ: cho 1 request thử «half»
        }
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(2));
            var res = await fn(cts.Token); «timeout»
            OnSuccess();
            return res; «ret»
        }
        catch (Exception)
        {
            OnFailure(); «onfail»
            return await fallback();
        }
    }

    private void OnSuccess()
    {
        if (State == BreakerState.HalfOpen)    // thử thành công: đóng mạch «trialok»
        {
            State = BreakerState.Closed; «trialok»
            _window.Clear(); «trialok»
        }
        else Record(true); «recok»
    }

    private void OnFailure()
    {
        if (State == BreakerState.HalfOpen) { Trip(); return; } // thử lỗi: mở lại «trialfail»
        Record(false);
        var fails = _window.Count(ok => !ok); «count»
        if (fails >= threshold) Trip(); «threshold»
    }

    private void Record(bool ok)
    {
        _window.Enqueue(ok);
        if (_window.Count > windowSize) _window.Dequeue();
    }

    private void Trip() { State = BreakerState.Open; _openedAt = DateTime.UtcNow; } «trip»
}
`,
  },
  rust: {
    file: 'breaker.rs',
    source: `// breaker.rs: circuit breaker rút gọn (crate failsafe làm tương tự bên trong)
use std::{collections::VecDeque, future::Future, time::{Duration, Instant}};

#[derive(Clone, Copy, PartialEq)]
pub enum State { Closed, Open, HalfOpen }

pub struct CircuitBreaker {
    pub state: State, «init»
    window: VecDeque<bool>, // kết quả các lần gọi gần nhất «init»
    opened_at: Instant, «init»
    threshold: usize,
    window_size: usize,
    open_for: Duration,
}

impl CircuitBreaker {
    // dùng chung giữa các task thì bọc trong Mutex
    pub async fn call<T, E>(&mut self, fut: impl Future<Output = Result<T, E>>, fallback: impl FnOnce() -> T) -> T { «call»
        if self.state == State::Open { «open»
            if self.opened_at.elapsed() < self.open_for {
                return fallback(); // fail fast: không gọi xuống dưới «fast»
            }
            self.state = State::HalfOpen; // hết thời gian chờ: cho 1 request thử «half»
        }
        match tokio::time::timeout(Duration::from_secs(2), fut).await { «timeout»
            Ok(Ok(res)) => { self.on_success(); res } «ret»
            _ => { self.on_failure(); fallback() } // lỗi hoặc quá 2s «onfail»
        }
    }

    fn on_success(&mut self) {
        if self.state == State::HalfOpen { // thử thành công: đóng mạch «trialok»
            self.state = State::Closed; «trialok»
            self.window.clear(); «trialok»
        } else { self.record(true); } «recok»
    }

    fn on_failure(&mut self) {
        if self.state == State::HalfOpen { return self.trip(); } // thử lỗi: mở lại «trialfail»
        self.record(false);
        let fails = self.window.iter().filter(|ok| !**ok).count(); «count»
        if fails >= self.threshold { self.trip(); } «threshold»
    }

    fn record(&mut self, ok: bool) {
        self.window.push_back(ok);
        if self.window.len() > self.window_size { self.window.pop_front(); }
    }

    fn trip(&mut self) { self.state = State::Open; self.opened_at = Instant::now(); } «trip»
}
`,
  },
};

const HOME: CodeFile['variants'] = {
  go: {
    file: 'home.go',
    source: `// home.go: trang chủ gọi recommendation-svc qua breaker (sony/gobreaker)
var reco = gobreaker.NewCircuitBreaker(gobreaker.Settings{ «config»
	Name:        "reco",
	MaxRequests: 1,                // HALF-OPEN: cho 1 request thử
	Timeout:     5 * time.Second,  // OPEN 5s rồi sang HALF-OPEN
	ReadyToTrip: func(c gobreaker.Counts) bool { return c.TotalFailures >= 3 }, «config»
})
var client = &http.Client{Timeout: 2 * time.Second} // timeout mỗi lần gọi

func home(w http.ResponseWriter, r *http.Request) {
	items, err := reco.Execute(func() (any, error) { «call»
		return fetchReco(r.Context(), client, userID(r)) «call»
	})
	if err != nil { // lỗi, timeout, hoặc gobreaker.ErrOpenState khi mạch hở
		items, _ = rdb.Get(r.Context(), "popular-products").Result() // fallback: hàng bán chạy chung «fallback»
	}
	json.NewEncoder(w).Encode(map[string]any{
		"items": items, "personalized": reco.State() == gobreaker.StateClosed,
	})
}

// Metrics nên xuất ra Prometheus:
//   breaker_state{name="reco"} 0=closed 1=open 2=half_open
//   breaker_calls_total{name="reco", result="ok|fail|rejected"}
`,
  },
  node: {
    file: 'home.ts',
    source: `// home.ts: trang chủ gọi recommendation-svc qua breaker (opossum)
import CircuitBreaker from "opossum";

const fetchReco = (userId: string) =>
  fetch("http://recommendation-svc/for/" + userId).then((r) => r.json());

const breaker = new CircuitBreaker(fetchReco, { «config»
  timeout: 2000,                 // quá 2s tính là lỗi
  resetTimeout: 5000,            // OPEN 5s rồi sang HALF-OPEN
  volumeThreshold: 6,
  errorThresholdPercentage: 50,  // 3/6 lần gọi lỗi thì mở mạch «config»
});
breaker.fallback(() => redis.get("popular-products")); // fallback: hàng bán chạy chung «fallback»

app.get("/home", async (req, res) => {
  const items = await breaker.fire(req.user.id); «call»
  res.json({ items, personalized: breaker.closed });
});

// Metrics nên xuất ra Prometheus:
//   breaker_state{name="reco"} 0=closed 1=open 2=half_open
//   breaker_calls_total{name="reco", result="ok|fail|rejected"}
`,
  },
  java: {
    file: 'HomeController.java',
    source: `// HomeController.java: trang chủ gọi recommendation-svc qua breaker (Resilience4j)
@RestController
class HomeController {
  private final CircuitBreaker breaker = CircuitBreaker.of("reco", CircuitBreakerConfig.custom() «config»
      .slidingWindowSize(6).minimumNumberOfCalls(6)
      .failureRateThreshold(50)                           // 3/6 lần gọi lỗi thì mở mạch
      .waitDurationInOpenState(Duration.ofSeconds(5))     // OPEN 5s rồi HALF-OPEN
      .permittedNumberOfCallsInHalfOpenState(1).build()); «config»
  private final RestClient reco;            // read timeout = 2s (cấu hình ở request factory)
  private final StringRedisTemplate redis;

  HomeController(RestClient reco, StringRedisTemplate redis) { this.reco = reco; this.redis = redis; }

  @GetMapping("/home")
  Map<String, Object> home(Principal user) {
    Object items;
    try {
      items = breaker.executeSupplier(() -> «call»
          reco.get().uri("http://recommendation-svc/for/{id}", user.getName()).retrieve().body(List.class)); «call»
    } catch (Exception e) {   // lỗi, timeout, hoặc CallNotPermittedException khi mạch hở
      items = redis.opsForValue().get("popular-products"); // fallback: hàng bán chạy chung «fallback»
    }
    return Map.of("items", items, "personalized", breaker.getState() == CircuitBreaker.State.CLOSED);
  }
}
// Metrics: resilience4j-micrometer xuất resilience4j_circuitbreaker_state, _calls_seconds
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: trang chủ gọi recommendation-svc qua breaker (Polly v8)
var state = new CircuitBreakerStateProvider();
var pipeline = new ResiliencePipelineBuilder() «config»
    .AddCircuitBreaker(new CircuitBreakerStrategyOptions
    {
        FailureRatio = 0.5, MinimumThroughput = 6,     // 3/6 lần gọi lỗi thì mở mạch
        SamplingDuration = TimeSpan.FromSeconds(30),
        BreakDuration = TimeSpan.FromSeconds(5),       // OPEN 5s rồi HALF-OPEN
        StateProvider = state,
    })
    .AddTimeout(TimeSpan.FromSeconds(2)) «config»
    .Build();

app.MapGet("/home", async (ClaimsPrincipal user, HttpClient http, IDatabase redis) =>
{
    object? items;
    try
    {
        items = await pipeline.ExecuteAsync(async ct => «call»
            await http.GetFromJsonAsync<string[]>("http://recommendation-svc/for/" + user.Identity!.Name, ct)); «call»
    }
    catch (Exception) // lỗi, TimeoutRejectedException, hoặc BrokenCircuitException khi mạch hở
    {
        items = (string?)await redis.StringGetAsync("popular-products"); // fallback: hàng bán chạy chung «fallback»
    }
    return Results.Json(new { items, personalized = state.CircuitState == CircuitState.Closed });
});
// Metrics: Polly v8 có telemetry qua OpenTelemetry (polly.circuit_breaker.*)
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: trang chủ gọi recommendation-svc qua breaker (crate failsafe + axum)
use failsafe::{backoff, failure_policy, futures::CircuitBreaker, Config};

fn reco_breaker() -> Breaker { «config»
    // failsafe đếm lỗi liên tiếp: 3 lỗi thì mở mạch 5s rồi cho request thử
    let policy = failure_policy::consecutive_failures(3, backoff::constant(Duration::from_secs(5)));
    Config::new().failure_policy(policy).build() «config»
}

async fn home(State(app): State<AppState>, user: User) -> Json<Value> {
    let req = app.http.get(format!("http://recommendation-svc/for/{}", user.id))
        .timeout(Duration::from_secs(2)).send(); // timeout mỗi lần gọi
    let items: Vec<String> = match app.breaker.call(req).await { «call»
        Ok(resp) => resp.json().await.unwrap_or_default(), «call»
        // lỗi, timeout, hoặc Error::Rejected khi mạch hở
        Err(_) => app.redis.clone().lrange("popular-products", 0, -1).await.unwrap_or_default(), // fallback: hàng bán chạy chung «fallback»
    };
    Json(json!({ "items": items, "personalized": app.breaker.is_call_permitted() }))
}

// Metrics nên xuất ra Prometheus:
//   breaker_state{name="reco"} 0=closed 1=open 2=half_open
//   breaker_calls_total{name="reco", result="ok|fail|rejected"}
`,
  },
};

function simulate(th: number, rec: number) {
  const upAt = DOWN_AT + rec;
  let br: Br = 'CLOSED';
  let window: boolean[] = [];
  let openedAt = 0;
  const out: { req: Req; after: { br: Br; window: boolean[]; openedAt: number | null }; trans: Trans; fails: number }[] = [];
  let closedAgainAt = -1;
  for (let t = 0; t < 26; t++) {
    const depUp = t < DOWN_AT || t >= upAt;
    const before = br;
    let kind: Kind;
    let trans: Trans = null;
    if (br === 'OPEN' && t - openedAt < OPEN_S) {
      kind = 'fast';
    } else {
      if (br === 'OPEN') {
        br = 'HALF_OPEN';
      }
      const isTrial = br === 'HALF_OPEN';
      if (depUp) {
        if (isTrial) {
          kind = 'trialOk';
          br = 'CLOSED';
          window = [];
          trans = 'trialOk';
          closedAgainAt = t;
        } else {
          kind = 'ok';
          window.push(true);
        }
      } else if (isTrial) {
        kind = 'trialFail';
        br = 'OPEN';
        openedAt = t;
        trans = 'trialFail';
      } else {
        kind = 'fail';
        window.push(false);
      }
      if (window.length > WINDOW) window.shift();
      if (br === 'CLOSED' && window.filter((x) => !x).length >= th) {
        br = 'OPEN';
        openedAt = t;
        trans = 'trip';
      }
    }
    out.push({
      req: { t, kind, state: kind === 'trialOk' || kind === 'trialFail' ? 'HALF_OPEN' : before, depUp },
      after: { br, window: window.slice(), openedAt: br === 'OPEN' ? openedAt : null },
      trans,
      fails: window.filter((x) => !x).length,
    });
    if (closedAgainAt >= 0 && t >= closedAgainAt + 2) break;
  }
  return { out, upAt };
}

function build(inputs: Record<string, unknown>) {
  const th = Math.max(2, Math.min(5, Number(inputs.threshold ?? 3)));
  const rec = Math.max(3, Math.min(12, Number(inputs.recovery ?? 8)));
  const { out, upAt } = simulate(th, rec);

  const r = recorder<S>({
    t: -1,
    br: 'CLOSED',
    window: [],
    openedAt: null,
    depUp: true,
    reqs: [],
    flow: null,
    trans: null,
    resp: null,
    threads: 0,
  });
  const s = r.state;

  r.step({
    title: 'Trang chủ cần gợi ý sản phẩm từ recommendation-svc',
    note: (
      <>
        <p>
          Mỗi lần user mở trang chủ, <b>order-api</b> gọi <b>recommendation-svc</b> để lấy danh sách gợi ý cá nhân hoá. Gợi ý là "có thì tốt",
          không phải bắt buộc: nếu thiếu, ta vẫn hiển thị được danh sách <b>hàng bán chạy</b> lấy từ cache. Đó là <b>fallback</b>.
        </p>
        <p>
          Lời gọi được bọc trong một <b>circuit breaker</b>, giống cầu dao điện: nó theo dõi các lần gọi gần đây, và khi thấy service phía sau
          đang hỏng thì "ngắt mạch", ngừng gọi một lúc. Cấu hình: ngưỡng <b>{th} lỗi trong {WINDOW} lần gọi gần nhất</b>, mở mạch{' '}
          <b>{OPEN_S} giây</b>, timeout mỗi lần gọi 2 giây.
        </p>
      </>
    ),
    code: 'home:@config,@call,@fallback',
    log: log.app(`breaker reco: threshold=${th}/${WINDOW}, openMs=${OPEN_S * 1000}`),
  });

  r.step(
    {
      title: 'Ba trạng thái: CLOSED, OPEN, HALF-OPEN',
      note: (
        <>
          <p>
            <b>CLOSED</b> (mạch đóng, điện chạy): mọi request đi qua bình thường, breaker chỉ đếm kết quả. <b>OPEN</b> (mạch hở): không gọi
            xuống nữa, trả fallback ngay lập tức. <b>HALF-OPEN</b>: hết thời gian chờ, cho <b>một</b> request đi thử để xem service đã hồi phục
            chưa.
          </p>
          <p className="muted">
            Dễ nhầm: "open" ở đây là mạch <i>hở</i> (chặn), không phải "mở cửa cho đi". Sơ đồ bên phải tô đậm trạng thái hiện tại.
          </p>
        </>
      ),
      code: 'breaker:@init',
    },
  );

  const kindDesc = (k: Kind) =>
    k === 'ok'
      ? 'OK'
      : k === 'fail'
        ? 'lỗi (timeout 2s)'
        : k === 'fast'
          ? 'fail fast → fallback'
          : k === 'trialOk'
            ? 'thử OK'
            : 'thử lỗi';
  let seenFail = false;
  let seenFast = false;
  let fastCount = 0;

  out.forEach((o, i) => {
    const { req, after, trans, fails } = o;
    const t = req.t;
    const depChange = i > 0 && out[i - 1].req.depUp !== req.depUp;
    let title = `t=${t}s: ${kindDesc(req.kind)}`;
    let note: ReactNode;
    let code = '';
    const logs = [];
    if (depChange && !req.depUp) logs.push(log.warn('recommendation-svc: DB failover, treo mọi request'));
    if (depChange && req.depUp) logs.push(log.ok('recommendation-svc: hồi phục'));

    if (req.kind === 'ok') {
      code = 'breaker:@timeout,@ret,@recok';
      note = (
        <p>
          Breaker đang CLOSED nên request đi thẳng tới recommendation-svc, trả về sau ~40 ms. Kết quả <b>✓</b> được ghi vào cửa sổ{' '}
          {WINDOW} lần gọi gần nhất. {i >= out.length - 2 && t > upAt ? 'Mọi thứ đã trở lại bình thường.' : ''}
        </p>
      );
      logs.push(log.net(`GET reco → 200 (40ms) · window ${after.window.map((x) => (x ? '✓' : '✗')).join('')}`));
    } else if (req.kind === 'fail') {
      code = 'breaker:@timeout,@onfail,@count,@threshold';
      if (trans === 'trip') title = `t=${t}s: lỗi thứ ${fails} → breaker MỞ`;
      note = (
        <>
          {!seenFail ? (
            <p>
              recommendation-svc gặp sự cố (DB failover) và <b>treo</b>. Request chờ đủ <b>2 giây</b> timeout rồi mới lỗi. User phải chờ 2 giây
              mới thấy trang chủ (với fallback). Trong 2 giây đó một thread của order-api bị giữ.
            </p>
          ) : (
            <p>
              Lại treo 2 giây. Cửa sổ giờ có <b>{fails}</b> lỗi, ngưỡng là {th}.
            </p>
          )}
          {trans === 'trip' && (
            <p>
              Đủ <b>{th}/{WINDOW}</b> lỗi: breaker chuyển sang <b>OPEN</b> và ghi lại thời điểm mở (<code>openedAt = {t}s</code>). Từ giờ, trong{' '}
              {OPEN_S} giây, không request nào được gọi xuống recommendation-svc nữa.
            </p>
          )}
        </>
      );
      seenFail = true;
      logs.push(log.warn(`GET reco → timeout 2000ms · lỗi ${fails}/${th}`));
      if (trans === 'trip') logs.push(log.warn(`breaker: CLOSED → OPEN (openedAt=${t}s)`));
    } else if (req.kind === 'fast') {
      fastCount++;
      const left = OPEN_S - (t - (after.openedAt ?? t));
      code = 'breaker:@open,@fast';
      note = !seenFast ? (
        <>
          <p>
            Breaker đang OPEN và mới mở {t - (after.openedAt ?? t)} giây (&lt; {OPEN_S}). Không gọi xuống dưới, gọi <code>fallback()</code>{' '}
            ngay: trả hàng bán chạy từ cache trong <b>~1 ms</b> thay vì bắt user chờ 2 giây cho một kết quả chắc chắn lỗi.
          </p>
          <p>
            Hai lợi ích: user nhận trang nhanh, và recommendation-svc <b>được nghỉ</b>, không bị dồn thêm request trong lúc đang cố hồi phục.
          </p>
        </>
      ) : (
        <p>
          Vẫn OPEN, còn <b>{left}s</b> nữa mới thử lại. Fail fast + fallback trong ~1 ms.{' '}
          {fastCount === 3 ? 'Nhìn biểu đồ: cột độ trễ gần như bằng 0 so với các cột 2 giây trước đó.' : ''}
        </p>
      );
      seenFast = true;
      logs.push(log.app(`breaker OPEN → fallback (1ms), còn ${left}s`));
    } else if (req.kind === 'trialFail') {
      title = `t=${t}s: HALF-OPEN thử → vẫn lỗi, mở lại`;
      code = 'breaker:@half,@trialfail,@trip';
      note = (
        <>
          <p>
            Đã đủ {OPEN_S} giây. Breaker chuyển sang <b>HALF-OPEN</b> và cho đúng <b>một</b> request đi thử. recommendation-svc vẫn chưa hồi
            phục (còn {upAt - t}s nữa), request thử timeout.
          </p>
          <p>
            Một lần thử lỗi là đủ để quay lại <b>OPEN</b> và đếm lại {OPEN_S} giây. Không cần chờ đủ {th} lỗi như lúc CLOSED: ta đã biết service
            đang hỏng, chỉ đang dò xem nó lành chưa.
          </p>
        </>
      );
      logs.push(log.warn('breaker: OPEN → HALF_OPEN, trial → timeout'), log.warn(`breaker: HALF_OPEN → OPEN (openedAt=${t}s)`));
    } else {
      title = `t=${t}s: HALF-OPEN thử → OK, đóng mạch`;
      code = 'breaker:@half,@trialok';
      note = (
        <>
          <p>
            Hết {OPEN_S} giây chờ, breaker sang <b>HALF-OPEN</b>, cho một request thử. recommendation-svc đã hồi phục từ t={upAt}s nên trả lời
            ngay. Breaker chuyển về <b>CLOSED</b>, xoá cửa sổ cũ, user lại thấy gợi ý cá nhân hoá.
          </p>
          <p className="muted">
            Trong lúc HALF-OPEN, các request khác đến cùng lúc vẫn bị fail fast. Nếu thả hết vào, một service vừa đứng dậy có thể ngã lại ngay.
          </p>
        </>
      );
      logs.push(log.app('breaker: OPEN → HALF_OPEN, trial request'), log.ok('trial → 200 · breaker: HALF_OPEN → CLOSED'));
    }

    r.step({ title, note, code, log: logs }, () => {
      s.t = t;
      s.br = after.br;
      s.window = after.window.slice();
      s.openedAt = after.openedAt;
      s.depUp = req.depUp;
      s.reqs.push({ ...req });
      s.trans = trans === null && req.kind === 'fast' ? null : trans;
      if (req.kind === 'trialFail' || req.kind === 'trialOk') s.trans = req.kind;
      const good = req.kind === 'ok' || req.kind === 'trialOk';
      s.flow =
        req.kind === 'fast'
          ? { at: 'api', text: 'fallback 1ms', tone: 'dns' }
          : good
            ? { at: 'client', text: 'gợi ý 40ms', tone: 'ok' }
            : { at: 'svc', text: '⌛ timeout 2s', tone: 'danger' };
      s.resp = good
        ? { text: 'gợi ý riêng cho bạn', tone: 'ok' }
        : { text: `hàng bán chạy (fallback) · ${req.kind === 'fast' ? '1 ms' : '2 s'}`, tone: req.kind === 'fast' ? 'dns' : 'danger' };
      s.threads = req.kind === 'fail' || req.kind === 'trialFail' ? 1 : 0;
    });
  });

  const nFail = out.filter((o) => o.req.kind === 'fail' || o.req.kind === 'trialFail').length;
  const nFast = out.filter((o) => o.req.kind === 'fast').length;

  r.step(
    {
      title: 'So sánh: nếu không có breaker',
      note: (
        <>
          <p>
            Trong {rec} giây recommendation-svc chết, breaker cho {nFail} request chịu timeout 2 giây và {nFast} request được fail fast. Không có
            breaker, <b>mọi</b> request trong khoảng đó đều phải chờ 2 giây. Với 500 request/giây, mỗi request giữ một thread 2 giây nghĩa là cần
            1000 thread chỉ để <b>chờ lỗi</b>: pool cạn và order-api sập theo.
          </p>
          <p>
            Tổng thời gian chờ của user trong mô phỏng: <b>{(nFail * TIMEOUT_MS) / 1000}s</b> với breaker, so với{' '}
            <b>{((nFail + nFast) * TIMEOUT_MS) / 1000}s</b> nếu không có.
          </p>
        </>
      ),
      code: 'home:@call,@fallback',
      log: log.app(`timeout=${nFail}, fail-fast=${nFast}`),
    },
    (st) => {
      st.flow = null;
      st.trans = null;
      st.resp = null;
    },
  );

  r.step(
    {
      title: 'Bulkhead: cách ly để một dependency không ăn hết tài nguyên',
      note: (
        <>
          <p>
            Breaker chỉ mở sau khi đã có {th} lỗi; trong lúc chờ những lỗi đầu tiên đó, thread vẫn bị giữ. <b>Bulkhead</b> bổ sung cho breaker:
            mỗi dependency có pool riêng (vd tối đa 10 lời gọi đồng thời tới recommendation-svc). Pool đó đầy thì lời gọi mới bị từ chối ngay,
            còn các phần khác của order-api (thanh toán, giỏ hàng) không bị ảnh hưởng.
          </p>
          <p>
            Bộ ba thường đi cùng nhau: <b>timeout</b> (giới hạn thời gian), <b>bulkhead</b> (giới hạn số lượng đồng thời), <b>circuit breaker</b>{' '}
            (ngừng hẳn khi tỉ lệ lỗi cao), cộng thêm <a href="#/lesson/retry-backoff">retry có backoff</a> cho lỗi lẻ tẻ.
          </p>
        </>
      ),
      log: log.app('bulkhead reco: maxConcurrent=10'),
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            CLOSED → (đủ {th} lỗi trong {WINDOW} lần gọi) → OPEN → (hết {OPEN_S}s) → HALF-OPEN → thử OK thì CLOSED, thử lỗi thì OPEN lại. Khi mạch
            hở, request <b>fail fast</b> và nhận <b>fallback</b>, service phía sau có thời gian hồi phục.
          </p>
          <p>
            Thử đổi Inputs: ngưỡng thấp mở mạch sớm (ít request phải chờ 2s nhưng dễ mở nhầm khi chỉ lỗi lẻ tẻ), thời gian hồi phục dài thì
            HALF-OPEN phải thử nhiều lần.
          </p>
        </>
      ),
      code: 'breaker:@call',
      log: log.ok('breaker CLOSED, service khoẻ'),
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const BR_TONE: Record<Br, Tone> = { CLOSED: 'ok', OPEN: 'danger', HALF_OPEN: 'kernel' };
const KIND_TONE: Record<Kind, Tone> = { ok: 'ok', fail: 'danger', fast: 'dns', trialOk: 'ok', trialFail: 'danger' };

const SM: Record<Br, [number, number]> = { CLOSED: [722, 78], OPEN: [892, 78], HALF_OPEN: [807, 196] };
const SR = 40;

function edge(a: Br, b: Br, off = 0): { from: [number, number]; to: [number, number] } {
  const [x1, y1] = SM[a];
  const [x2, y2] = SM[b];
  const d = Math.hypot(x2 - x1, y2 - y1);
  const ux = (x2 - x1) / d;
  const uy = (y2 - y1) / d;
  const px = -uy * off;
  const py = ux * off;
  return { from: [x1 + ux * (SR + 3) + px, y1 + uy * (SR + 3) + py], to: [x2 - ux * (SR + 6) + px, y2 - uy * (SR + 6) + py] };
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const th = Number(inputs.threshold ?? 3);
  const rec = Number(inputs.recovery ?? 8);
  const upAt = DOWN_AT + rec;
  const brTone = BR_TONE[s.br];
  const flowPos: Record<'svc' | 'api' | 'client', [number, number]> = { svc: [570, 150], api: [76, 150], client: [76, 150] };
  const tMax = 24;
  const X0 = 62;
  const TW = 868 / tMax;
  const BASE = 452;
  const latH = (k: Kind) => (k === 'fail' || k === 'trialFail' ? 112 : k === 'fast' ? 3 : 10);
  const openLeft = s.br === 'OPEN' && s.openedAt != null ? Math.max(0, OPEN_S - (s.t - s.openedAt)) : null;

  const transEdges: { key: Trans; a: Br; b: Br; label: string; off: number; lx: number; ly: number; anchor?: 'start' | 'end' }[] = [
    { key: 'trip', a: 'CLOSED', b: 'OPEN', label: `≥${th} lỗi / ${WINDOW}`, off: 0, lx: 807, ly: 64 },
    { key: 'cool', a: 'OPEN', b: 'HALF_OPEN', label: `hết ${OPEN_S}s`, off: -8, lx: 868, ly: 160, anchor: 'start' },
    { key: 'trialFail', a: 'HALF_OPEN', b: 'OPEN', label: 'thử lỗi', off: -8, lx: 842, ly: 118, anchor: 'end' },
    { key: 'trialOk', a: 'HALF_OPEN', b: 'CLOSED', label: 'thử OK', off: 8, lx: 752, ly: 150, anchor: 'end' },
  ];

  return (
    <Stage label="Circuit breaker">
      {/* Luồng request */}
      <Box x={16} y={30} w={120} h={96} title="User" sub="GET /home" tone="app" />
      <Box x={180} y={14} w={250} h={200} title="order-api" sub="breaker.call(…)" tone="app" active={!!s.flow}>
        <Pill x={12} y={50} text={`breaker: ${s.br.replace('_', '-')}`} tone={brTone} solid />
        <Label x={12} y={96} size={13}>
          trả về cho user:
        </Label>
        <Label x={12} y={116} size={13} tone={s.resp?.tone ?? 'muted'}>
          {s.resp?.text ?? '(chưa có request)'}
        </Label>
        <Label x={12} y={146} size={12} tone="muted">
          fallback = cache "popular-products"
        </Label>
        <Label x={12} y={168} size={12} tone={s.threads ? 'danger' : 'muted'}>
          thread đang chờ reco: {s.threads ? '1 (giữ 2 giây)' : '0'}
        </Label>
        {openLeft != null && (
          <Label x={12} y={190} size={12} tone="danger">
            mạch hở, còn {openLeft}s mới thử lại
          </Label>
        )}
      </Box>
      <Box
        x={490}
        y={30}
        w={160}
        h={96}
        title="reco-svc"
        sub="recommendation"
        tone={s.depUp ? 'ok' : 'danger'}
        active={!!s.flow && s.flow.at !== 'api'}
        dim={s.br === 'OPEN' && s.flow?.at === 'api'}
      >
        <Pill x={12} y={60} text={s.depUp ? 'khoẻ · 40ms' : 'treo (DB failover)'} tone={s.depUp ? 'ok' : 'danger'} />
      </Box>
      <Wire from={[136, 78]} to={[180, 78]} tone="app" active={!!s.flow} arrow="end" />
      <Wire
        from={[430, 78]}
        to={[490, 78]}
        tone={s.br === 'OPEN' ? 'danger' : 'app'}
        dashed={s.br === 'OPEN'}
        active={!!s.flow && s.flow.at !== 'api'}
        arrow="end"
      />
      {s.br === 'OPEN' && (
        <Label x={460} y={104} size={18} anchor="middle" tone="danger" weight={700}>
          ✂
        </Label>
      )}

      {/* Sơ đồ trạng thái */}
      <Label x={672} y={24} size={14} weight={700}>
        Máy trạng thái
      </Label>
      {transEdges.map((e) => {
        const g = edge(e.a, e.b, e.off);
        const on =
          s.trans === e.key ||
          (e.key === 'cool' && (s.trans === 'trialFail' || s.trans === 'trialOk'));
        return (
          <g key={e.key}>
            <Wire from={g.from} to={g.to} tone={on ? BR_TONE[e.b] : 'muted'} active={on} arrow="end" />
            <Label x={e.lx} y={e.ly} size={12} anchor={e.anchor ?? 'middle'} tone={on ? BR_TONE[e.b] : 'muted'}>
              {e.label}
            </Label>
          </g>
        );
      })}
      {(['CLOSED', 'OPEN', 'HALF_OPEN'] as Br[]).map((b) => {
        const [x, y] = SM[b];
        const on = s.br === b;
        return (
          <g key={b} className={`tone-${BR_TONE[b]}`}>
            <circle
              cx={x}
              cy={y}
              r={SR}
              style={{
                fill: on ? 'var(--tone)' : 'var(--tone-bg)',
                stroke: 'var(--tone)',
                strokeWidth: on ? 3 : 1.5,
                opacity: on ? 1 : 0.75,
                transition: 'fill var(--dur)',
              }}
            />
            <text x={x} y={y + 5} textAnchor="middle" fontSize={b === 'HALF_OPEN' ? 12 : 13} fontWeight={700} className="mono" style={{ fill: on ? 'var(--bg)' : 'var(--tone)' }}>
              {b === 'HALF_OPEN' ? 'HALF-OPEN' : b}
            </text>
          </g>
        );
      })}

      {/* Cửa sổ lỗi */}
      <Slots
        x={180}
        y={252}
        slotW={34}
        slotH={28}
        capacity={WINDOW}
        label={`${WINDOW} lần gọi gần nhất (cửa sổ)`}
        items={s.window.map((ok, i) => ({ id: `w${s.reqs.length}-${i}`, text: ok ? '✓' : '✗', tone: (ok ? 'ok' : 'danger') as Tone }))}
      />
      <Label x={420} y={272} size={14} tone={s.window.filter((x) => !x).length >= th ? 'danger' : undefined}>
        lỗi: {s.window.filter((x) => !x).length} / ngưỡng {th}
      </Label>
      <Label x={560} y={272} size={12} tone="muted">
        tỉ lệ lỗi: {s.window.length ? Math.round((100 * s.window.filter((x) => !x).length) / s.window.length) : 0}%
      </Label>

      {/* Dòng thời gian độ trễ */}
      <Label x={20} y={318} size={15} weight={700}>
        Độ trễ user thấy, mỗi giây một request
      </Label>
      {(
        [
          ['ok', 'OK ~40ms'],
          ['danger', 'timeout 2s'],
          ['dns', 'fail fast ~1ms'],
          ['kernel', 'request thử'],
        ] as [Tone, string][]
      ).map(([tone, text], i) => (
        <g key={tone}>
          <rect x={560 + i * 98} y={307} width={12} height={12} rx={3} className={`tone-${tone}`} style={{ fill: 'var(--tone)' }} />
          <Label x={576 + i * 98} y={318} size={12}>
            {text}
          </Label>
        </g>
      ))}
      <line x1={X0} x2={X0 + tMax * TW} y1={BASE} y2={BASE} style={{ stroke: 'var(--line-2)', strokeWidth: 1.5 }} />
      <line x1={X0} x2={X0 + tMax * TW} y1={BASE - 112} y2={BASE - 112} style={{ stroke: 'var(--line)', strokeDasharray: '4 4' }} />
      <Label x={X0 - 4} y={BASE - 108} size={11} anchor="end" mono tone="muted">
        2s
      </Label>
      <Label x={X0 - 4} y={BASE + 4} size={11} anchor="end" mono tone="muted">
        0
      </Label>
      {s.reqs.map((q) => {
        const cx = X0 + q.t * TW + TW / 2;
        const h = latH(q.kind);
        const trial = q.kind === 'trialOk' || q.kind === 'trialFail';
        return (
          <g key={q.t}>
            <rect
              x={cx - 10}
              y={BASE - h}
              width={20}
              height={h}
              rx={3}
              className={`tone-${KIND_TONE[q.kind]}`}
              style={{ fill: 'var(--tone)', opacity: 0.85 }}
            />
            {trial && (
              <rect x={cx - 13} y={BASE - h - 3} width={26} height={h + 6} rx={4} className="tone-kernel" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2 }} />
            )}
          </g>
        );
      })}
      {Array.from({ length: tMax }).map((_, t) => {
        const x = X0 + t * TW;
        const q = s.reqs.find((r) => r.t === t);
        const depUp = t < DOWN_AT || t >= upAt;
        return (
          <g key={t}>
            {t % 2 === 0 && (
              <Label x={x + TW / 2} y={BASE + 15} size={10.5} anchor="middle" mono tone={t === s.t ? 'app' : 'muted'}>
                {t}s
              </Label>
            )}
            <rect x={x + 1} y={BASE + 22} width={TW - 2} height={8} rx={2} className={`tone-${depUp ? 'ok' : 'danger'}`} style={{ fill: 'var(--tone)', opacity: 0.45 }} />
            {q && (
              <rect x={x + 1} y={BASE + 36} width={TW - 2} height={8} rx={2} className={`tone-${BR_TONE[q.state]}`} style={{ fill: 'var(--tone)', opacity: 0.8 }} />
            )}
          </g>
        );
      })}
      <Label x={X0 - 4} y={BASE + 30} size={11} anchor="end" tone="muted">
        svc
      </Label>
      <Label x={X0 - 4} y={BASE + 44} size={11} anchor="end" tone="muted">
        breaker
      </Label>
      {s.t >= 0 && (
        <line
          x1={X0 + s.t * TW + TW / 2}
          x2={X0 + s.t * TW + TW / 2}
          y1={BASE - 124}
          y2={BASE + 46}
          className="tone-app"
          style={{ stroke: 'var(--tone)', strokeWidth: 1.2, strokeDasharray: '3 3', opacity: 0.7 }}
        />
      )}

      {s.flow && (
        <Packet key="req" x={flowPos[s.flow.at][0]} y={flowPos[s.flow.at][1]} layers={[{ text: s.flow.text, tone: s.flow.tone }]} />
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần circuit breaker?</h2>
      <p>
        Timeout và retry xử lý tốt lỗi <b>lẻ tẻ</b>. Nhưng khi service phía sau chết hẳn vài phút, mỗi request vẫn phải chờ đủ timeout rồi mới
        lỗi, retry còn nhân thêm tải lên một service đang cố đứng dậy. Kết quả: user chờ lâu, thread của bạn bị giữ, và lỗi lan ngược lên trên
        (cascading failure).
      </p>
      <p>
        Circuit breaker nhận ra "service này đang hỏng" dựa trên các lần gọi gần đây, rồi <b>ngừng gọi</b> trong một khoảng thời gian: request
        thất bại ngay (fail fast) và dùng phương án dự phòng (fallback). Định kỳ nó thả một request thử để biết khi nào service lành lại.
      </p>

      <h2>Các trạng thái và điều kiện chuyển</h2>
      <table>
        <thead>
          <tr>
            <th>Trạng thái</th>
            <th>Request được xử lý thế nào</th>
            <th>Chuyển sang</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>CLOSED</td>
            <td>Gọi bình thường, ghi kết quả vào cửa sổ</td>
            <td>OPEN khi tỉ lệ/số lỗi trong cửa sổ vượt ngưỡng</td>
          </tr>
          <tr>
            <td>OPEN</td>
            <td>Không gọi, trả fallback hoặc lỗi ngay</td>
            <td>HALF-OPEN sau khoảng chờ (vd 5–60 s)</td>
          </tr>
          <tr>
            <td>HALF-OPEN</td>
            <td>Cho một số ít request thử, còn lại fail fast</td>
            <td>CLOSED nếu thử thành công, OPEN nếu thử lỗi</td>
          </tr>
        </tbody>
      </table>

      <h2>Cửa sổ đo lỗi</h2>
      <ul>
        <li>
          <b>Count-based</b>: N lần gọi gần nhất (bài này dùng 6). Đơn giản, nhưng lúc ít traffic thì cửa sổ cũ rất lâu.
        </li>
        <li>
          <b>Time-based</b>: các lần gọi trong 10–60 giây gần nhất, thường chia thành bucket 1 giây.
        </li>
        <li>
          Luôn có <b>số lần gọi tối thiểu</b> (<code>minimumNumberOfCalls</code>): 1 lỗi trên 1 lần gọi là 100% lỗi, nhưng không nên mở mạch.
        </li>
        <li>
          Đếm cả <b>gọi chậm</b> là lỗi (<code>slowCallRateThreshold</code>): service trả lời sau 5 giây cũng tệ như không trả lời.
        </li>
        <li>
          Chỉ đếm lỗi của <b>dependency</b> (timeout, 5xx, connection refused), không đếm 4xx do request sai.
        </li>
      </ul>

      <h2>Fallback nên là gì?</h2>
      <ul>
        <li>Dữ liệu cache cũ (gợi ý chung, giá lần cuối, cấu hình mặc định).</li>
        <li>Tính năng giảm cấp: ẩn khối gợi ý, tắt ước tính phí vận chuyển.</li>
        <li>Đưa vào hàng đợi để xử lý sau (gửi email, ghi log phân tích).</li>
        <li>
          Không có fallback hợp lý (vd thanh toán)? Trả lỗi rõ ràng ngay (503 + <code>Retry-After</code>) vẫn tốt hơn bắt user chờ timeout.
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Một breaker cho cả service lớn.</b> Endpoint <code>/search</code> lỗi làm mở mạch luôn <code>/profile</code>. Nên có breaker theo
          dependency hoặc theo endpoint.
        </li>
        <li>
          <b>Breaker riêng ở mỗi instance</b> là bình thường, nhưng nhớ: 50 pod sẽ mỗi pod tự thả request thử, service vừa hồi phục nhận 50
          request thử cùng lúc. Thêm jitter cho thời gian chờ.
        </li>
        <li>
          <b>Retry bên trong breaker và breaker bên trong retry</b> cho kết quả khác nhau. Thường đặt retry ở ngoài, breaker ở trong: khi mạch
          hở, retry nhận lỗi "circuit open" và không nên retry lỗi đó.
        </li>
        <li>
          <b>Không có metric/cảnh báo</b> cho trạng thái breaker: mạch hở cả ngày mà không ai biết vì fallback che hết.
        </li>
      </ul>

      <h2>Trong thực tế</h2>
      <pre>
        <code>{`# Java: resilience4j (application.yml)
resilience4j.circuitbreaker.instances.reco:
  slidingWindowType: COUNT_BASED
  slidingWindowSize: 20
  minimumNumberOfCalls: 10
  failureRateThreshold: 50          # % lỗi để mở mạch
  slowCallDurationThreshold: 2s
  waitDurationInOpenState: 5s
  permittedNumberOfCallsInHalfOpenState: 3

# Envoy/Istio: "outlier detection" loại host lỗi khỏi pool (breaker theo host)
outlierDetection:
  consecutive5xxErrors: 5
  interval: 10s
  baseEjectionTime: 30s

# Node.js: opossum
const breaker = new CircuitBreaker(callReco, { timeout: 2000, errorThresholdPercentage: 50, resetTimeout: 5000 });
breaker.fallback(() => cache.get("popular-products"));`}</code>
      </pre>
      <p>
        Xem thêm: <a href="#/lesson/retry-backoff">Retry & backoff</a>, <a href="#/lesson/heartbeat">Heartbeat & phát hiện lỗi</a>,{' '}
        <a href="#/lesson/rate-limiting">Rate limiting</a>, <a href="#/lesson/load-balancing">Load balancing</a> (health check loại server
        lỗi), <a href="#/lesson/prometheus-grafana">Prometheus & Grafana</a> (theo dõi trạng thái breaker).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'circuit-breaker',
  section: 'scale',
  order: 725,
  level: 'Middle',
  title: 'Circuit breaker',
  short: 'Circuit breaker',
  summary:
    'Service phía sau đang chết thì ngừng gọi: trạng thái closed, open, half-open, và fallback cho người dùng.',
  code: [
    { name: 'breaker', lang: 'go', source: '', variants: BREAKER, caption: 'Máy trạng thái của circuit breaker (tự viết, rút gọn)' },
    { name: 'home', lang: 'go', source: '', variants: HOME, caption: 'Dùng thư viện breaker cho lời gọi recommendation-svc' },
  ],
  inputs: [
    { key: 'threshold', label: 'Ngưỡng lỗi (trong 6 lần gọi)', type: 'range', min: 2, max: 5, step: 1, hint: 'Đủ số lỗi này thì mở mạch' },
    {
      key: 'recovery',
      label: 'recommendation-svc hồi phục sau (giây)',
      type: 'range',
      min: 3,
      max: 12,
      step: 1,
      hint: 'Service chết từ t=3s, sống lại sau bấy nhiêu giây',
    },
  ],
  defaults: { threshold: 3, recovery: 8 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'ok', label: 'CLOSED · gọi thành công' },
    { tone: 'danger', label: 'OPEN · timeout · service chết' },
    { tone: 'kernel', label: 'HALF-OPEN · request thử' },
    { tone: 'dns', label: 'Fail fast + fallback' },
    { tone: 'app', label: 'Request của user' },
  ],
};

export default lesson;
