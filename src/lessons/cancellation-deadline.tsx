import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log, type StepOpts } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Pill, Stage, Wire, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Mode = 'none' | 'local' | 'propagate';
type Trigger = 'close' | 'timeout';
type Actor = 'client' | 'gw' | 'svc' | 'db' | 'pr';

interface S {
  /** Thời điểm hiện tại (ms). */
  now: number;
  hot: Actor[];
  pills: Partial<Record<Actor, { text: string; tone: Tone }[]>>;
  tok: { key: string; at: Actor; text: string; tone: Tone } | null;
  /** Đường dọc "client bỏ đi" đã hiện chưa. */
  showLeave: boolean;
  showDeadline: boolean;
  pool: number;
  panel: 'timeline' | 'compare';
}

const T_GW = 20;
const T_SVC = 40;
const T_FAN = 70;
const POOL = 10;

interface Scn {
  leave: number;
  clientEnd: number;
  gwEnd: number;
  svcEnd: number;
  dbEnd: number;
  prEnd: number;
  poolEnd: number;
  /** Từ thời điểm này không còn ai chờ kết quả. */
  wasteFrom: number;
  label: Record<Actor | 'pool', string>;
  got: string;
}

function scenario(mode: Mode, trigger: Trigger): Scn {
  const leave = trigger === 'close' ? 1200 : 3000;
  if (mode === 'propagate') {
    if (trigger === 'close')
      return {
        leave,
        clientEnd: 1200,
        gwEnd: 1205,
        svcEnd: 1220,
        dbEnd: 1215,
        prEnd: 1212,
        poolEnd: 1220,
        wasteFrom: 1200,
        label: { client: 'đóng tab', gw: '499', svc: 'ctx canceled', db: '57014 cancel', pr: 'abort', pool: 'trả 1.22s' },
        got: '(đã đóng tab)',
      };
    return {
      leave,
      clientEnd: 2980,
      gwEnd: 2980,
      svcEnd: 2960,
      dbEnd: 2950,
      prEnd: 2950,
      poolEnd: 2955,
      wasteFrom: 2980,
      label: { client: 'nhận 504', gw: '504', svc: '504', db: '57014 cancel', pr: 'abort', pool: 'trả 2.96s' },
      got: '504 sau 2.98s',
    };
  }
  if (mode === 'local')
    return {
      leave,
      clientEnd: leave,
      gwEnd: leave + 5,
      svcEnd: 10075,
      dbEnd: 10070,
      prEnd: 4070,
      poolEnd: 10075,
      wasteFrom: leave,
      label: {
        client: trigger === 'close' ? 'đóng tab' : 'timeout 3s',
        gw: '499',
        svc: 'ghi vào socket đóng',
        db: 'timeout 10s',
        pr: 'timeout 4s',
        pool: 'trả 10.1s',
      },
      got: trigger === 'close' ? '(đã đóng tab)' : 'lỗi timeout ở 3s',
    };
  return {
    leave,
    clientEnd: leave,
    gwEnd: leave + 5,
    svcEnd: 12075,
    dbEnd: 12070,
    prEnd: 4570,
    poolEnd: 12075,
    wasteFrom: leave,
    label: {
      client: trigger === 'close' ? 'đóng tab' : 'timeout 3s',
      gw: '499',
      svc: 'broken pipe',
      db: 'xong 12.07s',
      pr: 'xong 4.57s',
      pool: 'trả 12.1s',
    },
    got: trigger === 'close' ? '(đã đóng tab)' : 'lỗi timeout ở 3s',
  };
}

const MODE_LABEL: Record<Mode, string> = {
  none: 'không truyền huỷ/deadline',
  local: 'mỗi tầng timeout riêng',
  propagate: 'truyền context + deadline',
};
const TRIGGER_LABEL: Record<Trigger, string> = { close: 'user đóng tab ở 1.2s', timeout: 'client timeout 3s' };

const sec = (ms: number) => `${(ms / 1000).toFixed(ms % 1000 === 0 ? 0 : ms % 100 === 0 ? 1 : ms % 10 === 0 ? 2 : 3)}s`;

/* ---------------- Code ---------------- */

const HANDLER: CodeFile['variants'] = {
  go: {
    file: 'report.go',
    source: `func (h *Handler) SalesReport(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context() // tự bị huỷ khi client đóng kết nối «ctx»
	if d, ok := deadlineFrom(r.Header.Get("X-Request-Deadline")); ok { «deadline»
		var cancel context.CancelFunc «deadline»
		ctx, cancel = context.WithDeadline(ctx, d.Add(-50*time.Millisecond)) // chừa 50ms để kịp trả lỗi «deadline»
		defer cancel() «deadline»
	}
	// SAI: h.db.QueryContext(context.Background(), …) → chạy đủ 12s dù client đã đi «bad»
	g, ctx := errgroup.WithContext(ctx) // một task lỗi/bị huỷ → ctx chung huỷ các task còn lại «fanout»
	var rows []Row
	var prices map[string]int64
	g.Go(func() error { «query»
		tx, err := h.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true}) «query»
		if err != nil { return err }
		defer tx.Rollback() // bị huỷ giữa chừng → rollback, connection về pool «cleanup»
		rows, err = queryReport(ctx, tx, r.URL.Query().Get("month")) // ctx huỷ → pgx gửi cancel tới Postgres «query»
		return err
	})
	g.Go(func() (err error) { prices, err = h.pricing.Get(ctx); return }) // http.NewRequestWithContext «child»
	if err := g.Wait(); err != nil { «wait»
		if errors.Is(err, context.DeadlineExceeded) { http.Error(w, "report too slow", 504); return } «respond»
		if errors.Is(err, context.Canceled) { return } // client đã đi, không ai đọc response «respond»
		http.Error(w, "internal", 500)
		return
	}
	writeJSON(w, 200, merge(rows, prices))
}
`,
  },
  node: {
    file: 'report.ts',
    source: `app.get('/reports/sales', async (req, res) => {
  const ac = new AbortController(); «ctx»
  res.on('close', () => { if (!res.writableFinished) ac.abort(); }); // client đóng kết nối «ctx»
  const deadline = Number(req.get('x-request-deadline') ?? Date.now() + 10_000); «deadline»
  const signal = AbortSignal.any([ac.signal, AbortSignal.timeout(Math.max(deadline - Date.now() - 50, 0))]); «deadline»
  // SAI: không truyền signal → query và fetch chạy tiếp dù client đã đi «bad»
  const db = await pool.connect(); «query»
  // node-postgres chưa nhận AbortSignal: tự gửi pg_cancel_backend khi bị huỷ «query»
  const cancelQuery = () => pool.query('SELECT pg_cancel_backend($1)', [(db as any).processID]); «query»
  signal.addEventListener('abort', cancelQuery, { once: true }); «query»
  try {
    await db.query('BEGIN READ ONLY');
    const [rows, prices] = await Promise.all([ «fanout»
      db.query(REPORT_SQL, [req.query.month]), «fanout,query»
      fetch(PRICING_URL, { signal }).then((r) => r.json()), // fetch huỷ theo signal «child»
    ]); «wait»
    res.json(merge(rows.rows, prices));
  } catch (e) { «respond»
    if (signal.aborted && !ac.signal.aborted) res.status(504).json({ code: 'DEADLINE_EXCEEDED' }); «respond»
    // ac.signal.aborted: client đã đi, không cần trả gì «respond»
  } finally {
    signal.removeEventListener('abort', cancelQuery); «cleanup»
    await db.query('ROLLBACK').catch(() => {}); «cleanup»
    db.release(); // trả connection về pool «cleanup»
  }
});
`,
  },
  java: {
    file: 'ReportController.java',
    source: `@GetMapping("/reports/sales")
ResponseEntity<Report> sales(@RequestParam int month, @RequestHeader("X-Request-Deadline") Optional<Long> dl) {
  long budget = dl.map(d -> d - System.currentTimeMillis() - 50).orElse(10_000L); «deadline»
  if (budget <= 0) return ResponseEntity.status(504).build(); // hết giờ trước khi bắt đầu «deadline»
  // Servlet (Spring MVC) không báo khi client đóng tab: dựa vào deadline; WebFlux thì Mono bị cancel «ctx»
  // SAI: jdbc.query(...) không queryTimeout, không deadline → chạy đủ 12s «bad»
  var rowsF = CompletableFuture.supplyAsync(() -> tx.execute(s -> // TransactionTemplate «fanout,query»
      jdbc.query(con -> { «query»
        var ps = con.prepareStatement(REPORT_SQL); ps.setInt(1, month); «query»
        ps.setQueryTimeout((int) Math.ceil(budget / 1000.0)); // driver gửi cancel tới Postgres khi hết giờ «query»
        return ps;
      }, ROW)), executor); // exception → TransactionTemplate rollback, trả connection «cleanup»
  var pricesF = CompletableFuture.supplyAsync(() -> pricing.get(Duration.ofMillis(budget)), executor); «fanout,child»
  try {
    CompletableFuture.allOf(rowsF, pricesF).get(budget, TimeUnit.MILLISECONDS); «wait»
    return ResponseEntity.ok(merge(rowsF.join(), pricesF.join()));
  } catch (TimeoutException e) { «respond»
    rowsF.cancel(true); pricesF.cancel(true); // không ngắt thread đang chạy: vẫn cần queryTimeout ở trên «respond,child»
    return ResponseEntity.status(504).build(); «respond»
  } catch (InterruptedException | ExecutionException e) {
    throw new IllegalStateException(e);
  }
}
`,
  },
  csharp: {
    file: 'Report.cs',
    source: `app.MapGet("/reports/sales", async (int month, HttpContext http, NpgsqlDataSource db, PricingClient pricing) => {
    var aborted = http.RequestAborted; // bị huỷ khi client đóng kết nối «ctx»
    using var cts = CancellationTokenSource.CreateLinkedTokenSource(aborted); «deadline»
    if (long.TryParse(http.Request.Headers["X-Request-Deadline"], out var dl)) «deadline»
        cts.CancelAfter(TimeSpan.FromMilliseconds(Math.Max(0, dl - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - 50))); «deadline»
    // SAI: ExecuteReaderAsync() không truyền token → query chạy đủ 12s «bad»
    try {
        await using var conn = await db.OpenConnectionAsync(cts.Token); «query»
        await using var tx = await conn.BeginTransactionAsync(cts.Token); // dispose khi chưa commit → rollback «cleanup»
        var rowsT = QueryReportAsync(conn, tx, month, cts.Token); // token huỷ → Npgsql gửi CancelRequest «fanout,query»
        var pricesT = pricing.GetAsync(cts.Token); // HttpClient huỷ theo token «fanout,child»
        await Task.WhenAll(rowsT, pricesT); «wait»
        return Results.Ok(Merge(rowsT.Result, pricesT.Result));
    } catch (OperationCanceledException) when (!aborted.IsCancellationRequested) { «respond»
        return Results.StatusCode(504); // hết deadline, client vẫn đang chờ «respond»
    } catch (OperationCanceledException) { «respond»
        return Results.Empty; // client đã đi «respond»
    }
});
`,
  },
  rust: {
    file: 'report.rs',
    source: `async fn sales_report(State(app): State<App>, headers: HeaderMap, Query(q): Query<Month>)
    -> Result<Json<Report>, StatusCode> {
    // hyper/axum drop future của handler khi client đóng kết nối: mọi .await bên trong dừng theo «ctx»
    let budget = deadline_from(&headers) «deadline»
        .map(|d| d.saturating_duration_since(Instant::now()).saturating_sub(Duration::from_millis(50))) «deadline»
        .unwrap_or(Duration::from_secs(10)); «deadline»
    // SAI: tokio::spawn(work) rồi bỏ JoinHandle → task sống tiếp sau khi client đi «bad»
    let work = async {
        let mut tx = app.db.begin().await?; // tx bị drop khi chưa commit → rollback «cleanup»
        sqlx::query(&format!("SET LOCAL statement_timeout = {}", budget.as_millis())).execute(&mut *tx).await?; «query»
        let (rows, prices) = tokio::try_join!( // một nhánh lỗi → nhánh kia bị drop «fanout»
            sqlx::query_as::<_, Row>(REPORT_SQL).bind(q.month).fetch_all(&mut *tx), «query»
            app.pricing.get(), // reqwest: drop future là huỷ request «child»
        )?;
        Ok::<_, AppError>(merge(rows, prices))
    };
    match tokio::time::timeout(budget, work).await { «wait»
        Ok(Ok(r)) => Ok(Json(r)),
        Ok(Err(_)) => Err(StatusCode::INTERNAL_SERVER_ERROR),
        Err(_) => Err(StatusCode::GATEWAY_TIMEOUT), // hết budget: future bị drop «respond»
    }
}
`,
  },
};

const GATEWAY = `# nginx đứng trước report service
location /reports/ {
    proxy_pass http://report_svc;
    proxy_connect_timeout 1s;
    proxy_read_timeout 5s;           # chờ service tối đa 5s rồi trả 504
    proxy_ignore_client_abort off;   # client đóng → nginx đóng kết nối upstream, log 499
    proxy_set_header X-Request-Id $request_id;
    proxy_set_header X-Request-Deadline $http_x_request_deadline;   # chuyển tiếp deadline
}
# gRPC/Envoy: header grpc-timeout (vd "2980m") được mỗi hop trừ đi thời gian đã dùng;
# Envoy: route.timeout: 5s, max_stream_duration.grpc_timeout_header_max: 5s
log_format timing '$status $request_time $upstream_response_time';   # 499 = client đóng trước
`;

const OBSERVE = `-- Query nào đang chạy, bao lâu rồi?
SELECT pid, now() - query_start AS running, state, wait_event, left(query, 60)
FROM pg_stat_activity
WHERE datname = 'shop' AND state <> 'idle'
ORDER BY running DESC;

-- Lưới an toàn phía DB: không query nào của role app chạy quá 10s
ALTER ROLE app SET statement_timeout = '10s';
-- Trong transaction: đặt theo budget còn lại của request
SET LOCAL statement_timeout = '2900ms';

-- Huỷ tay một query (driver làm việc này khi context bị huỷ)
SELECT pg_cancel_backend(48213);
-- ERROR:  canceling statement due to user request        (SQLSTATE 57014)
-- ERROR:  canceling statement due to statement timeout   (SQLSTATE 57014)
`;

/* ---------------- Mô phỏng ---------------- */

const MODES: Mode[] = ['none', 'local', 'propagate'];
const TRIGGERS: Trigger[] = ['close', 'timeout'];

function readInputs(inputs: Record<string, unknown>) {
  const mode: Mode = MODES.includes(inputs.mode as Mode) ? (inputs.mode as Mode) : 'propagate';
  const trigger: Trigger = TRIGGERS.includes(inputs.trigger as Trigger) ? (inputs.trigger as Trigger) : 'close';
  return { mode, trigger };
}

function build(inputs: Record<string, unknown>) {
  const { mode, trigger } = readInputs(inputs);
  const sc = scenario(mode, trigger);
  const prop = mode === 'propagate';

  const r = recorder<S>({
    now: 0,
    hot: ['client'],
    pills: {},
    tok: null,
    showLeave: false,
    showDeadline: false,
    pool: 0,
    panel: 'timeline',
  });
  const step = (o: StepOpts, m?: (s: S) => void) => r.step(o, m);
  const pill = (s: S, a: Actor, text: string, tone: Tone, slot = 0) => {
    const arr = s.pills[a] ?? [];
    arr[slot] = { text, tone };
    s.pills[a] = arr;
  };

  /* ----- Mở đầu ----- */
  step(
    {
      title: 'Bối cảnh: báo cáo doanh thu mất 12 giây',
      note: (
        <>
          <p>
            Trang quản trị gọi <code>GET /reports/sales?month=11</code>. Service chạy song song hai việc: một query tổng hợp trên 40 triệu dòng{' '}
            <code>orders</code> (khoảng <b>12 giây</b> vì chưa có bảng tổng hợp sẵn) và một lời gọi tới Pricing API (khoảng <b>4,5 giây</b>{' '}
            lúc cao điểm).
          </p>
          <p>
            Timeout của từng tầng: trình duyệt <b>3s</b>, gateway nginx <b>5s</b>. Kịch bản: <b>{TRIGGER_LABEL[trigger]}</b>, service{' '}
            <b>{MODE_LABEL[mode]}</b>. Câu hỏi: khi không còn ai chờ kết quả, server có dừng lại không?
          </p>
        </>
      ),
      code: 'handler:@ctx',
    },
    (s) => {
      pill(s, 'client', 'timeout 3s', 'muted');
      pill(s, 'gw', 'upstream 5s', 'muted');
      pill(s, 'svc', mode === 'none' ? 'ctx: Background' : mode === 'local' ? 'timeout cố định' : 'ctx của request', mode === 'propagate' ? 'ok' : 'muted');
      pill(s, 'db', 'query 12s', 'muted');
      pill(s, 'pr', 'gọi HTTP 4.5s', 'muted');
    },
  );

  step(
    {
      title: 't = 0: client gửi request',
      note: prop ? (
        <>
          <p>
            Trình duyệt dùng <code>fetch(url, {'{'} signal: AbortSignal.timeout(3000) {'}'})</code> và gửi kèm header{' '}
            <code>X-Request-Deadline: 1764840003000</code> (epoch ms = bây giờ + 3000). Server không cần đoán: nó biết người gọi sẽ chờ tới
            lúc nào.
          </p>
          <p className="muted">
            gRPC làm sẵn việc này với header <code>grpc-timeout: 3S</code> dạng tương đối; mỗi hop tự trừ thời gian đã dùng nên không phụ thuộc
            đồng hồ các máy có lệch nhau hay không.
          </p>
        </>
      ) : (
        <p>
          Trình duyệt dùng <code>fetch(url, {'{'} signal: AbortSignal.timeout(3000) {'}'})</code>. Request đi đi kèm không thông tin gì về
          việc client sẽ chờ bao lâu. Mỗi tầng phía sau tự đoán.
        </p>
      ),
      code: 'gateway:2-3',
      log: log.net(`GET /reports/sales?month=11${prop ? ' X-Request-Deadline=+3000ms' : ''}`),
    },
    (s) => {
      s.tok = { key: 'req', at: 'client', text: prop ? 'GET · hạn 3s' : 'GET /reports', tone: 'app' };
      s.hot = ['client', 'gw'];
      pill(s, 'client', 'đang chờ', 'app', 1);
    },
  );

  step(
    {
      title: 't = 20ms: gateway nhận và đặt timeout upstream',
      note: prop ? (
        <p>
          nginx chờ upstream tối đa <code>proxy_read_timeout 5s</code>, nhưng client chỉ còn 3000 − 20 = <b>2980ms</b>. Ngân sách thật là{' '}
          <code>min(5000, 2980)</code>. Gateway chuyển tiếp deadline xuống service; với Envoy + gRPC, <code>grpc-timeout</code> được ghi
          lại thành <code>2980m</code>.
        </p>
      ) : (
        <p>
          nginx mở kết nối tới service và chờ tối đa <b>5 giây</b> (<code>proxy_read_timeout</code>). Lưu ý: 5s dài hơn 3s của client.
          Trong kịch bản client timeout, phần chờ từ 3s tới 5s của gateway là chờ cho không ai.
        </p>
      ),
      code: prop ? 'gateway:5,8' : 'gateway:5',
    },
    (s) => {
      s.now = T_GW;
      s.tok = { key: 'req', at: 'gw', text: prop ? 'hạn còn 2.98s' : 'GET /reports', tone: 'app' };
      s.hot = ['gw', 'svc'];
      if (prop) pill(s, 'gw', 'budget 2.98s', 'ok');
    },
  );

  step(
    {
      title: 't = 40ms: service nhận, tạo context',
      note:
        mode === 'propagate' ? (
          <>
            <p>
              Service lấy <b>context của request</b> (Go <code>r.Context()</code>, C# <code>HttpContext.RequestAborted</code>, Node{' '}
              <code>AbortController</code> nối với <code>res.on('close')</code>) và gắn thêm deadline: 2960ms còn lại trừ 50ms dự phòng để
              kịp trả lỗi. Từ đây mọi lời gọi I/O đều nhận context này.
            </p>
            <p className="muted">
              Rust/axum: khi client đóng kết nối, hyper drop future của handler; mọi <code>.await</code> bên trong dừng theo. Spring MVC
              trên Servlet không báo client đóng tab, nên Java dựa chủ yếu vào deadline.
            </p>
          </>
        ) : mode === 'local' ? (
          <p>
            Service không đọc deadline và không theo dõi kết nối của client. Nó chỉ có timeout cố định của riêng mình: query có{' '}
            <code>statement_timeout = 10s</code>, HTTP client gọi Pricing timeout <b>4s</b>. Các con số này được chọn từng nơi, không ai
            nhìn tổng thể.
          </p>
        ) : (
          <p>
            Code gọi DB bằng <code>context.Background()</code> (Go) hoặc không truyền token/signal. Request context có bị huỷ thì cũng không
            ai nghe. Đây là lỗi rất phổ biến: code chạy đúng khi test, chỉ lộ ra khi tải cao.
          </p>
        ),
      code: mode === 'none' ? 'handler:@bad' : mode === 'local' ? 'observe:7-8' : 'handler:@ctx,@deadline',
    },
    (s) => {
      s.now = T_SVC;
      s.tok = { key: 'req', at: 'svc', text: prop ? 'deadline 2.95s' : 'GET /reports', tone: 'app' };
      s.hot = ['svc'];
      if (prop) pill(s, 'svc', 'deadline 2.95s', 'ok');
    },
  );

  step(
    {
      title: 't = 70ms: chạy song song DB query và Pricing',
      note: (
        <>
          <p>
            Hai việc chạy song song: Go <code>errgroup</code>, Node <code>Promise.all</code>, Java <code>CompletableFuture</code>, C#{' '}
            <code>Task.WhenAll</code>, Rust <code>tokio::try_join!</code>. Query lấy 1 connection từ pool (10 connection) và mở transaction
            read-only.
          </p>
          {prop && (
            <p className="muted">
              Task con nhận context <b>con</b> của request: huỷ cha thì con bị huỷ theo; một nhánh lỗi thì <code>errgroup</code> huỷ nhánh
              còn lại.
            </p>
          )}
        </>
      ),
      code: 'handler:@fanout,@query,@child',
      log: log.app('pool acquire conn #3 (1/10 busy)'),
    },
    (s) => {
      s.now = T_FAN;
      s.tok = null;
      s.hot = ['svc', 'db', 'pr'];
      s.pool = 1;
      pill(s, 'db', 'conn #3 active', 'app', 1);
      pill(s, 'pr', 'đang chờ', 'app', 1);
      pill(s, 'svc', 'đang chạy', 'app', 1);
    },
  );

  step(
    {
      title: 't = 0.6s: nhìn vào Postgres',
      note: (
        <>
          <p>
            <code>pg_stat_activity</code> cho thấy pid 48213 <code>state = active</code>, <code>running = 00:00:00.53</code>, đang quét{' '}
            <code>orders</code>. Connection #3 bị giữ suốt thời gian query chạy; pool còn 9.
          </p>
          <p className="muted">Đây là cách tự kiểm tra trên máy thật: chạy query này trong lúc gọi API rồi đóng tab, xem dòng đó còn không.</p>
        </>
      ),
      code: 'observe:2-5',
      log: log.os('pg_stat_activity: pid=48213 active 0.53s'),
    },
    (s) => {
      s.now = 600;
      pill(s, 'db', 'active 0.53s', 'app', 1);
    },
  );

  /* ----- Nhánh ----- */
  if (prop && trigger === 'timeout') {
    step(
      {
        title: 't = 2.95s: deadline của service tới',
        note: (
          <>
            <p>
              Timer của context nổ: <code>ctx.Done()</code> đóng, <code>ctx.Err() = context.DeadlineExceeded</code> (Go),{' '}
              <code>signal.aborted</code> với <code>TimeoutError</code> (Node), <code>OperationCanceledException</code> (C#),{' '}
              <code>tokio::time::timeout</code> trả <code>Err(Elapsed)</code> (Rust), <code>TimeoutException</code> (Java).
            </p>
            <p>
              Service bỏ cuộc <b>trước</b> client 50ms. Nhờ vậy nó còn kịp trả một câu trả lời rõ ràng thay vì để client tự timeout mà không
              biết vì sao.
            </p>
          </>
        ),
        code: 'handler:@deadline,@wait',
        log: log.warn('context deadline exceeded after 2910ms'),
      },
      (s) => {
        s.now = 2950;
        s.showDeadline = true;
        s.hot = ['svc'];
        pill(s, 'svc', 'DeadlineExceeded', 'danger', 1);
      },
    );
    step(
      {
        title: 'Huỷ dây chuyền: DB query và Pricing cùng dừng',
        note: (
          <>
            <p>
              Driver thấy context bị huỷ: pgx/Npgsql/JDBC mở một kết nối phụ gửi <b>CancelRequest</b> tới Postgres; Postgres dừng query với{' '}
              <code>ERROR: canceling statement due to user request (57014)</code>. HTTP client gọi Pricing đóng kết nối. Không còn ai làm
              việc cho request này.
            </p>
            <p className="muted">
              Rust: drop future của sqlx đóng kết nối nhưng không gửi cancel, nên code đặt thêm <code>SET LOCAL statement_timeout</code> theo
              budget để Postgres tự dừng.
            </p>
          </>
        ),
        code: 'handler:@query,@child',
        log: [log.os('postgres: ERROR 57014 canceling statement due to user request'), log.app('pricing: request aborted')],
      },
      (s) => {
        s.tok = { key: 'cancel', at: 'db', text: 'cancel', tone: 'danger' };
        s.hot = ['db', 'pr'];
        pill(s, 'db', '57014 cancel', 'danger', 1);
        pill(s, 'pr', 'aborted', 'danger', 1);
      },
    );
    step(
      {
        title: 'Rollback và trả connection về pool',
        note: (
          <p>
            <code>defer tx.Rollback()</code> / <code>finally</code> / <code>await using</code> / drop của Rust chạy cả khi bị huỷ. Transaction
            được rollback, connection #3 về pool sau <b>2,9 giây</b> thay vì 12 giây. Việc dọn dẹp phải không phụ thuộc vào context đã bị huỷ
            (Go: <code>context.WithoutCancel</code> nếu cần ghi log audit).
          </p>
        ),
        code: 'handler:@cleanup',
        log: log.ok('ROLLBACK, conn #3 released (0/10 busy)'),
      },
      (s) => {
        s.now = 2955;
        s.pool = 0;
        s.tok = null;
        pill(s, 'db', 'rollback', 'ok', 1);
      },
    );
    step(
      {
        title: 't = 2.96s: service trả 504',
        note: (
          <p>
            Lỗi là <code>DeadlineExceeded</code> chứ không phải <code>Canceled</code>, nên client vẫn đang chờ: trả <b>504</b> với{' '}
            <code>{'{"code":"DEADLINE_EXCEEDED"}'}</code>. Nếu lỗi là <code>Canceled</code> (client đã đi) thì không cần viết gì, và không nên
            log ở mức ERROR.
          </p>
        ),
        code: 'handler:@respond',
        log: log.warn('HTTP 504 report too slow (2960ms)'),
      },
      (s) => {
        s.now = 2960;
        s.tok = { key: 'resp', at: 'gw', text: '504', tone: 'kernel' };
        s.hot = ['svc', 'gw'];
        pill(s, 'svc', '504', 'kernel', 1);
      },
    );
    step(
      {
        title: 't = 2.98s: client nhận 504 trước khi tự timeout',
        note: (
          <p>
            Trình duyệt nhận câu trả lời ở 2,98s, trước mốc 3s của chính nó. Trang hiện "Báo cáo quá nặng, hãy thu hẹp khoảng thời gian hoặc
            xuất file chạy nền". Cả ba tầng dừng cùng lúc; không có giây nào làm việc cho người đã đi.
          </p>
        ),
        code: 'gateway:5',
        log: log.ok('client: 504 in 2980ms'),
      },
      (s) => {
        s.now = 2980;
        s.tok = { key: 'resp', at: 'client', text: '504', tone: 'kernel' };
        s.hot = ['client'];
        pill(s, 'client', 'nhận 504', 'kernel', 1);
        pill(s, 'gw', '504', 'kernel', 1);
      },
    );
  } else {
    const L = sc.leave;
    step(
      {
        title: trigger === 'close' ? 't = 1.2s: user đóng tab' : 't = 3s: client hết kiên nhẫn',
        note:
          trigger === 'close' ? (
            <p>
              Người dùng thấy lâu, đóng tab. Trình duyệt đóng kết nối TCP (FIN, với HTTP/2 là RST_STREAM). Từ giây này{' '}
              <b>không ai còn chờ kết quả</b>. Mọi việc server làm tiếp cho request này là lãng phí: vùng đỏ trên timeline.
            </p>
          ) : (
            <p>
              <code>AbortSignal.timeout(3000)</code> nổ: fetch bị huỷ, trình duyệt đóng kết nối, trang báo "Không tải được báo cáo". Từ giây
              này <b>không ai còn chờ kết quả</b>. Mọi việc server làm tiếp là lãng phí: vùng đỏ trên timeline.
            </p>
          ),
        code: 'gateway:6',
        log: log.net(trigger === 'close' ? 'client: tab closed, TCP FIN' : 'client: AbortError after 3000ms'),
      },
      (s) => {
        s.now = L;
        s.showLeave = true;
        s.tok = { key: 'cancel', at: 'client', text: trigger === 'close' ? 'FIN' : 'abort', tone: 'danger' };
        s.hot = ['client'];
        pill(s, 'client', sc.label.client, 'danger', 1);
        if (L >= 3000) pill(s, 'db', 'active 2.93s', 'app', 1);
        else pill(s, 'db', 'active 1.13s', 'app', 1);
      },
    );
    step(
      {
        title: `t = ${sec(L + 5)}: gateway thấy client đi, log 499`,
        note: (
          <p>
            nginx thấy client đóng, ghi access log status <b>499</b> (Client Closed Request) và, vì <code>proxy_ignore_client_abort off</code>,
            đóng luôn kết nối tới service. Đây là tín hiệu huỷ đầu tiên chạm tới service. Nó có được nghe hay không là việc của code service.
          </p>
        ),
        code: 'gateway:6,12',
        log: log.net(`nginx: 499 GET /reports/sales rt=${(L / 1000).toFixed(3)}`),
      },
      (s) => {
        s.now = L + 5;
        s.tok = { key: 'cancel', at: 'gw', text: 'đóng upstream', tone: 'danger' };
        s.hot = ['gw', 'svc'];
        pill(s, 'gw', '499', 'danger', 1);
      },
    );

    if (prop) {
      step(
        {
          title: 't = 1.21s: context của request bị huỷ',
          note: (
            <>
              <p>
                Server HTTP thấy kết nối đóng và huỷ context: Go đóng <code>r.Context().Done()</code>, Node phát <code>res 'close'</code> →{' '}
                <code>ac.abort()</code>, C# kích hoạt <code>RequestAborted</code>, Rust drop future của handler. Lỗi lúc này là{' '}
                <code>context.Canceled</code>, khác với <code>DeadlineExceeded</code>.
              </p>
              <p className="muted">Spring MVC trên Servlet không làm bước này; phải dựa vào deadline/queryTimeout hoặc dùng WebFlux.</p>
            </>
          ),
          code: 'handler:@ctx',
          log: log.warn('ctx: context canceled (client closed)'),
        },
        (s) => {
          s.now = 1210;
          s.tok = { key: 'cancel', at: 'svc', text: 'ctx canceled', tone: 'danger' };
          s.hot = ['svc'];
          pill(s, 'svc', 'ctx.Done()', 'danger', 1);
        },
      );
      step(
        {
          title: 'Huỷ dây chuyền xuống task con',
          note: (
            <p>
              Context con của <code>errgroup</code> / <code>AbortSignal.any</code> / linked token bị huỷ theo cha. HTTP client gọi Pricing đóng
              kết nối ngay (Pricing cũng nên nghe huỷ để dừng việc của nó). Driver Postgres gửi <b>CancelRequest</b> cho pid 48213.
            </p>
          ),
          code: 'handler:@fanout,@child',
          log: log.app('pricing: request aborted'),
        },
        (s) => {
          s.now = 1212;
          s.tok = { key: 'cancel', at: 'pr', text: 'cancel', tone: 'danger' };
          s.hot = ['pr', 'db'];
          pill(s, 'pr', 'aborted', 'danger', 1);
        },
      );
      step(
        {
          title: 't = 1.215s: Postgres dừng query (57014)',
          note: (
            <p>
              Postgres log: <code>ERROR: canceling statement due to user request</code>, SQLSTATE <b>57014</b>. CPU và I/O của query được giải
              phóng ngay, không quét nốt 39 triệu dòng còn lại.
            </p>
          ),
          code: 'observe:13-14',
          log: log.os('postgres: ERROR 57014 canceling statement due to user request'),
        },
        (s) => {
          s.now = 1215;
          s.tok = { key: 'cancel', at: 'db', text: '57014', tone: 'danger' };
          s.hot = ['db'];
          pill(s, 'db', '57014 cancel', 'danger', 1);
        },
      );
      step(
        {
          title: 'Rollback và trả connection về pool',
          note: (
            <p>
              Khối dọn dẹp chạy cả khi bị huỷ: rollback transaction, trả connection #3 về pool sau <b>1,15 giây</b> thay vì 12 giây. Service
              không viết response (không ai đọc) và log ở mức INFO/WARN chứ không phải ERROR, vì client tự đi không phải sự cố.
            </p>
          ),
          code: 'handler:@cleanup,@respond',
          log: log.ok('ROLLBACK, conn #3 released (0/10 busy)'),
        },
        (s) => {
          s.now = 1220;
          s.pool = 0;
          s.tok = null;
          s.hot = ['svc', 'db'];
          pill(s, 'db', 'rollback', 'ok', 1);
          pill(s, 'svc', 'dừng', 'ok', 1);
        },
      );
    } else {
      step(
        {
          title: 'Service không nghe tín hiệu huỷ',
          note:
            mode === 'none' ? (
              <p>
                Thật ra context của request <b>đã</b> bị huỷ ở {sec(L + 10)}. Nhưng query được gọi với <code>context.Background()</code> /
                không có token, nên driver không biết. Goroutine vẫn chờ kết quả, connection #3 vẫn bị giữ, Postgres vẫn quét đĩa.
              </p>
            ) : (
              <p>
                Service chỉ biết timeout của riêng nó (query 10s, Pricing 4s). Kết nối từ gateway đã đóng nhưng code không nối tín hiệu đó vào
                đâu cả. Hai timeout cục bộ đều <b>dài hơn</b> thời gian client chờ, nên chúng không cứu được gì cho request này.
              </p>
            ),
          code: mode === 'none' ? 'handler:@bad' : 'observe:8',
        },
        (s) => {
          s.now = L + 10;
          s.tok = { key: 'cancel', at: 'svc', text: 'không ai nghe', tone: 'muted' };
          s.hot = ['svc'];
          pill(s, 'svc', 'vẫn chạy', 'danger', 1);
        },
      );
      step(
        {
          title: mode === 'none' ? 't = 4.57s: Pricing trả kết quả cho không ai' : 't = 4.07s: Pricing timeout 4s',
          note:
            mode === 'none' ? (
              <p>
                Pricing API làm xong 4,5 giây việc và trả JSON. Service nhận, giữ trong bộ nhớ, chờ query. Pricing cũng là một hệ thống đang
                quá tải; mỗi request "mồ côi" như vậy làm nó chậm thêm cho người khác.
              </p>
            ) : (
              <p>
                HTTP client gọi Pricing có timeout 4s nên dừng ở 4,07s. Đúng là có timeout, nhưng timeout này không biết client đã đi từ{' '}
                {sec(L)}. Nó chỉ bảo vệ khỏi treo vô hạn.
              </p>
            ),
          code: 'handler:@child',
          log: mode === 'none' ? log.app('pricing: 200 OK in 4500ms') : log.warn('pricing: timeout after 4000ms'),
        },
        (s) => {
          s.now = sc.prEnd;
          s.tok = null;
          s.hot = ['pr'];
          pill(s, 'pr', sc.label.pr, mode === 'none' ? 'muted' : 'danger', 1);
        },
      );
      step(
        {
          title: 't = 7s: user bấm F5 hai lần',
          note: (
            <>
              <p>
                Không thấy báo cáo, người dùng tải lại trang hai lần. Mỗi lần là một query 12 giây mới; cái cũ vẫn chạy. Giờ có <b>3 query
                giống hệt nhau</b> trên Postgres và 3/10 connection bị giữ cho một người dùng.
              </p>
              <p className="muted">
                Năm người quản lý cùng mở báo cáo đầu tháng là đủ hết pool: các API khác (đặt hàng, đăng nhập) phải chờ connection, timeout
                lan ra cả hệ thống. Xem <a href="#/lesson/connection-pool">Connection pool</a> và{' '}
                <a href="#/lesson/tail-latency">Tail latency</a>.
              </p>
            </>
          ),
          code: 'observe:2-5',
          log: log.warn('pool: 3/10 busy, 3 identical report queries active'),
        },
        (s) => {
          s.now = 7000;
          s.pool = 3;
          s.hot = ['db'];
          pill(s, 'db', '3 query giống nhau', 'danger', 1);
        },
      );
      if (mode === 'local') {
        step(
          {
            title: 'Timeout lệch nhau: tầng trong dài hơn tầng ngoài',
            note: (
              <p>
                Client 3s, gateway 5s, query 10s. Ngay cả khi client chịu chờ lâu, gateway sẽ trả 504 ở 5s trong khi service còn chạy tới 10s.
                Quy tắc: timeout tầng trong phải <b>ngắn hơn</b> tầng ngoài (client &gt; gateway &gt; service &gt; DB), hoặc tốt hơn là truyền
                deadline để mọi tầng dùng chung một mốc.
              </p>
            ),
            code: 'gateway:5',
          },
          (s) => {
            s.now = 8000;
            s.hot = ['gw', 'svc', 'db'];
          },
        );
      }
      step(
        {
          title:
            mode === 'none' ? 't = 12.07s: query xong, ghi vào socket đã đóng' : 't = 10.07s: statement_timeout cắt query',
          note:
            mode === 'none' ? (
              <p>
                Query xong sau 12 giây. Service ghi response vào kết nối đã đóng: Go <code>write: broken pipe</code>, Java{' '}
                <code>ClientAbortException</code>, Node <code>ERR_STREAM_DESTROYED</code>. Log có thêm một dòng lỗi khó hiểu, connection #3 về
                pool sau <b>12 giây</b>, trong đó <b>{((sc.svcEnd - L) / 1000).toFixed(1)} giây</b> làm cho không ai.
              </p>
            ) : (
              <p>
                Postgres tự cắt query: <code>canceling statement due to statement timeout</code> (57014). Service nhận lỗi, trả 500 vào kết nối
                đã đóng. Lưới an toàn phía DB có tác dụng, nhưng muộn: connection bị giữ <b>10 giây</b>, trong đó{' '}
                <b>{((sc.svcEnd - L) / 1000).toFixed(1)} giây</b> là lãng phí.
              </p>
            ),
          code: mode === 'none' ? 'handler:@respond' : 'observe:15',
          log:
            mode === 'none'
              ? [log.app('report rows=1.2M in 12000ms'), log.warn('write tcp: broken pipe')]
              : log.warn('postgres: ERROR 57014 canceling statement due to statement timeout'),
        },
        (s) => {
          s.now = sc.svcEnd;
          s.pool = 2;
          s.hot = ['svc', 'db'];
          pill(s, 'db', sc.label.db, mode === 'none' ? 'muted' : 'danger', 1);
          pill(s, 'svc', sc.label.svc, 'danger', 1);
        },
      );
      step(
        {
          title: 'Lẽ ra phải dọn dẹp thế nào khi bị huỷ',
          note: (
            <p>
              Với context được truyền, cùng code đó sẽ: huỷ query (Postgres 57014), huỷ lời gọi Pricing, <b>rollback</b> transaction trong{' '}
              <code>defer</code>/<code>finally</code>/<code>using</code>, trả connection, và không viết response. Việc cần làm "dù thế nào
              cũng phải xong" (ghi audit, đánh dấu job) chạy bằng context tách khỏi request: Go <code>context.WithoutCancel</code>, hoặc đẩy vào
              hàng đợi.
            </p>
          ),
          code: 'handler:@cleanup',
        },
        (s) => {
          s.hot = ['svc'];
        },
      );
    }
  }

  /* ----- Phần chung ----- */
  step({
    title: 'Ngân sách thời gian giảm dần qua từng hop',
    note: (
      <>
        <p>
          Client 3000ms → gateway còn 2980ms → service còn 2960ms, trừ 50ms dự phòng → DB <code>statement_timeout</code> ~2900ms. Mỗi hop
          trừ thời gian đã dùng (mạng, hàng đợi, xử lý) và truyền <b>phần còn lại</b> xuống, không phải một con số cố định.
        </p>
        <p className="muted">
          Nếu budget còn lại đã ≤ 0 khi request tới, trả 504 ngay, đừng bắt đầu việc nặng. Nếu có <a href="#/lesson/retry-backoff">retry</a>,
          lần thử lại phải nằm trong cùng budget, không được reset đồng hồ.
        </p>
      </>
    ),
    code: 'handler:@deadline',
  });

  step({
    title: 'Tự quan sát trên hệ thống thật',
    note: (
      <ul>
        <li>
          Postgres: <code>pg_stat_activity</code> lọc <code>state = 'active'</code> sắp theo <code>now() - query_start</code>; query chạy lâu
          hơn timeout của client là dấu hiệu không truyền huỷ.
        </li>
        <li>
          nginx: tỉ lệ status <b>499</b> theo route; 499 nhiều mà DB vẫn bận là việc mồ côi.
        </li>
        <li>
          Pool: HikariCP <code>hikaricp_connections_active</code>/<code>pending</code>, pgxpool <code>AcquireCount</code>,{' '}
          <code>EmptyAcquireCount</code>. Pending tăng khi DB không chậm hơn = connection bị giữ vô ích.
        </li>
        <li>
          Log: đếm <code>context canceled</code> vs <code>deadline exceeded</code>, và <code>broken pipe</code> /{' '}
          <code>ClientAbortException</code> (dấu hiệu ghi response quá muộn).
        </li>
      </ul>
    ),
    code: 'observe:2-5',
  });

  step(
    {
      title: 'So sánh ba cách cho cùng kịch bản',
      note: (
        <p>
          Bảng chạy lại "{TRIGGER_LABEL[trigger]}" với cả ba cách. Chỉ khi truyền context + deadline, công việc dừng gần như ngay khi không còn
          ai chờ, và connection được trả sớm. Timeout cục bộ chỉ chặn được trường hợp treo vô hạn.
        </p>
      ),
    },
    (s) => {
      s.panel = 'compare';
      s.hot = [];
      s.tok = null;
    },
  );

  step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Truyền <b>context/tín hiệu huỷ</b> vào mọi lời gọi I/O, gắn <b>deadline</b> từ người gọi và chuyển phần còn lại xuống từng hop, để
          task con <b>huỷ dây chuyền</b>, và luôn <b>dọn dẹp</b> (rollback, trả connection) khi bị huỷ. Đặt <code>statement_timeout</code> làm
          lưới an toàn cuối cùng ở DB.
        </p>
        <p>
          Thử đổi <b>Cách xử lý</b> và <b>Ai bỏ đi</b> trong Inputs, nhìn vùng đỏ trên timeline: đó là thời gian máy chủ làm việc cho người đã
          đi. Liên quan: <a href="#/lesson/graceful-shutdown">Graceful shutdown</a> (huỷ khi server tắt),{' '}
          <a href="#/lesson/circuit-breaker">Circuit breaker</a>, <a href="#/lesson/green-threads">Green threads</a>.
        </p>
      </>
    ),
    code: 'handler:@ctx,@deadline,@cleanup',
    log: log.ok(`kết quả: connection giữ ${sec(sc.poolEnd - T_FAN)}, client: ${sc.got}`),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const BOX: Record<Actor, { x: number; y: number; w: number; h: number; title: string; sub?: string; tone: Tone }> = {
  client: { x: 20, y: 50, w: 140, h: 140, title: 'Trình duyệt', sub: 'admin, fetch()', tone: 'net' },
  gw: { x: 185, y: 50, w: 165, h: 140, title: 'Gateway nginx', sub: 'proxy', tone: 'kernel' },
  svc: { x: 375, y: 50, w: 200, h: 140, title: 'Report service', sub: 'GET /reports/sales', tone: 'app' },
  db: { x: 600, y: 50, w: 340, h: 62, title: 'PostgreSQL', tone: 'hw' },
  pr: { x: 600, y: 128, w: 340, h: 62, title: 'Pricing API', tone: 'dns' },
};
const TOK_AT: Record<Actor, number> = { client: 90, gw: 267, svc: 475, db: 700, pr: 840 };
const TOK_Y = 205;

const TX0 = 130;
const TX1 = 930;
const TMAX = 12500;
const tx = (ms: number) => TX0 + (Math.min(ms, TMAX) / TMAX) * (TX1 - TX0);
const ROW0 = 240;
const ROW_H = 38;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const { mode, trigger } = readInputs(inputs);
  const sc = scenario(mode, trigger);
  const rows: { key: Actor | 'pool'; label: string; start: number; end: number; tone: Tone }[] = [
    { key: 'client', label: 'Client chờ', start: 0, end: sc.clientEnd, tone: 'net' },
    { key: 'gw', label: 'Gateway', start: T_GW, end: sc.gwEnd, tone: 'kernel' },
    { key: 'svc', label: 'Service', start: T_SVC, end: sc.svcEnd, tone: 'app' },
    { key: 'db', label: 'DB query', start: T_FAN, end: sc.dbEnd, tone: 'hw' },
    { key: 'pr', label: 'Pricing', start: T_FAN, end: sc.prEnd, tone: 'dns' },
    { key: 'pool', label: 'Connection', start: T_FAN, end: sc.poolEnd, tone: 'hw' },
  ];
  const held = s.now < T_FAN ? 0 : Math.min(s.now, sc.poolEnd) - T_FAN;
  const wasted = Math.max(0, Math.min(s.now, sc.svcEnd) - sc.wasteFrom);
  const tok = s.tok;
  const tokW = tok ? textWidth(tok.text) + 18 : 0;

  return (
    <Stage label="Huỷ và deadline lan truyền qua các tầng">
      <Label x={20} y={32} size={17} weight={700}>
        {TRIGGER_LABEL[trigger]} · {MODE_LABEL[mode]}
      </Label>
      <Label x={940} y={32} size={15} anchor="end" mono weight={700}>
        t = {(s.now / 1000).toFixed(2)}s
      </Label>

      {(Object.keys(BOX) as Actor[]).map((a) => {
        const b = BOX[a];
        const small = a === 'db' || a === 'pr';
        const ps = s.pills[a] ?? [];
        return (
          <Box key={a} x={b.x} y={b.y} w={b.w} h={b.h} title={b.title} sub={b.sub} tone={b.tone} active={s.hot.includes(a)}>
            {small ? (
              <>
                {ps[0] && <Pill x={120} y={8} text={ps[0].text} tone={ps[0].tone} />}
                {ps[1] && <Pill x={12} y={34} text={ps[1].text} tone={ps[1].tone} solid={ps[1].tone === 'danger'} />}
              </>
            ) : (
              <>
                {ps[0] && <Pill x={12} y={52} text={ps[0].text} tone={ps[0].tone} />}
                {ps[1] && <Pill x={12} y={82} text={ps[1].text} tone={ps[1].tone} solid={ps[1].tone === 'danger'} />}
              </>
            )}
          </Box>
        );
      })}
      <Wire from={[161, 120]} to={[184, 120]} arrow="end" />
      <Wire from={[351, 120]} to={[374, 120]} arrow="end" />
      <Wire from={[576, 81]} to={[599, 81]} arrow="end" />
      <Wire from={[576, 159]} to={[599, 159]} arrow="end" />

      {tok && (
        <Mover key={tok.key} x={TOK_AT[tok.at]} y={TOK_Y}>
          <g className={`tone-${tok.tone}`}>
            <rect x={-tokW / 2} y={-11} width={tokW} height={22} rx={11} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 2 }} />
            <text x={0} y={4} textAnchor="middle" fontSize={11} className="mono">
              {tok.text}
            </text>
          </g>
        </Mover>
      )}

      {s.panel === 'compare' ? (
        <Html x={20} y={226} w={920} h={250}>
          <MiniTable
            title={`Cùng kịch bản "${TRIGGER_LABEL[trigger]}", ba cách xử lý`}
            tone="app"
            head={['Cách', 'Client nhận', 'DB query dừng lúc', 'Connection bị giữ', 'Làm cho không ai']}
            rows={MODES.map((m) => {
              const o = scenario(m, trigger);
              return [MODE_LABEL[m], o.got, sec(o.dbEnd), sec(o.poolEnd - T_FAN), sec(Math.max(0, o.svcEnd - o.wasteFrom))];
            })}
            highlight={[MODES.indexOf(mode)]}
          />
        </Html>
      ) : (
        <g>
          {rows.map((row, i) => {
            const y = ROW0 + i * ROW_H;
            const visEnd = Math.min(row.end, s.now);
            const show = s.now > row.start;
            const okEnd = Math.min(visEnd, sc.wasteFrom);
            const wasteStart = Math.max(row.start, sc.wasteFrom);
            const done = s.now >= row.end;
            const endLabel = row.key === 'pool' ? sc.label.pool : sc.label[row.key];
            const ex = tx(row.end);
            const lw = textWidth(endLabel) + 6;
            const outside = ex + lw < 948;
            return (
              <g key={row.key}>
                <text x={20} y={y + 23} fontSize={13} className="label">
                  {row.label}
                </text>
                <rect x={TX0} y={y + 6} width={TX1 - TX0} height={26} rx={4} style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '2 5' }} />
                {show && okEnd > row.start && (
                  <rect
                    className={`tone-${row.tone}`}
                    x={tx(row.start)}
                    y={y + 9}
                    width={Math.max(2, tx(okEnd) - tx(row.start))}
                    height={20}
                    rx={3}
                    style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.5 }}
                  />
                )}
                {show && visEnd > wasteStart && (
                  <rect
                    className="tone-danger"
                    x={tx(wasteStart)}
                    y={y + 9}
                    width={Math.max(2, tx(visEnd) - tx(wasteStart))}
                    height={20}
                    rx={3}
                    style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.5 }}
                  />
                )}
                {done && (
                  <text
                    x={outside ? ex + 5 : ex - 5}
                    y={y + 23}
                    fontSize={11}
                    textAnchor={outside ? 'start' : 'end'}
                    className="mono"
                    style={{ fill: 'var(--text)' }}
                  >
                    {endLabel}
                  </text>
                )}
              </g>
            );
          })}
          {Array.from({ length: 13 }).map((_, i) => (
            <text key={i} x={tx(i * 1000)} y={480} fontSize={10.5} textAnchor="middle" className="mono" style={{ fill: 'var(--muted)' }}>
              {i}s
            </text>
          ))}
          {s.showLeave && (
            <g className="tone-danger">
              <line x1={tx(sc.leave)} x2={tx(sc.leave)} y1={226} y2={468} style={{ stroke: 'var(--tone)', strokeWidth: 2, strokeDasharray: '5 4' }} />
            </g>
          )}
          {s.showDeadline && (
            <g className="tone-kernel">
              <line x1={tx(2950)} x2={tx(2950)} y1={226} y2={468} style={{ stroke: 'var(--tone)', strokeWidth: 2, strokeDasharray: '5 4' }} />
            </g>
          )}
          <Mover x={tx(s.now)} y={0}>
            <line x1={0} x2={0} y1={234} y2={470} style={{ stroke: 'var(--c-danger)', strokeWidth: 1.5, opacity: 0.6 }} />
          </Mover>
        </g>
      )}

      <Html x={20} y={492} w={920} h={44}>
        <div style={{ display: 'flex', gap: 10, fontSize: 13.5 }}>
          <Kpi label="Connection DB bị giữ" value={sec(held)} tone={held > 3000 ? 'danger' : 'app'} />
          <Kpi label="Làm sau khi client đi" value={sec(wasted)} tone={wasted > 0 ? 'danger' : 'ok'} />
          <Kpi label="Pool đang bận" value={`${s.pool}/${POOL}`} tone={s.pool >= 3 ? 'danger' : 'app'} />
          <Kpi label="Vạch đứt" value={mode === 'propagate' && trigger === 'timeout' ? 'deadline 2.95s' : 'client bỏ đi'} tone="muted" />
        </div>
      </Html>
    </Stage>
  );
}

function Kpi({ label, value, tone }: { label: string; value: string; tone: Tone }) {
  return (
    <div className={`minitable tone-${tone}`} style={{ flex: 1, padding: '3px 8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
      <span style={{ color: 'var(--muted)' }}>{label}</span>
      <b className="mono" style={{ fontSize: 12.5 }}>
        {value}
      </b>
    </div>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần huỷ và deadline?</h2>
      <p>
        Mỗi request chiếm tài nguyên: một goroutine/thread/task, một connection DB, CPU và I/O của Postgres, một slot ở dịch vụ phía sau. Khi
        người gọi đã bỏ đi (đóng tab, timeout, retry), mọi việc server làm tiếp là <b>lãng phí</b>, và tệ hơn là nó chiếm chỗ của request
        khác. Lúc hệ thống chậm, người dùng bấm F5, việc mồ côi nhân lên, pool cạn, và một API chậm kéo sập cả hệ thống. Huỷ đúng lúc biến
        "chậm" thành "từ chối nhanh".
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>Tín hiệu huỷ</b> đi từ ngoài vào trong: client đóng kết nối → server HTTP huỷ context của request → mọi lời gọi I/O nhận context
          đó dừng lại → driver gửi cancel tới DB, HTTP client đóng kết nối tới dịch vụ sau.
        </li>
        <li>
          <b>Deadline</b> là một mốc thời gian tuyệt đối ("phải xong trước 10:00:03.000"), khác với timeout ("chờ 5 giây"). Deadline được truyền
          xuống, mỗi hop tính phần còn lại; nhờ vậy cả chuỗi dùng chung một đồng hồ.
        </li>
        <li>
          <b>Cây context</b>: context con kế thừa huỷ từ cha. <code>errgroup.WithContext</code>, <code>AbortSignal.any</code>,{' '}
          <code>CreateLinkedTokenSource</code>, <code>try_join!</code> giúp một nhánh lỗi huỷ các nhánh anh em.
        </li>
        <li>
          <b>Dọn dẹp</b> luôn chạy: rollback, trả connection, xoá file tạm. Việc bắt buộc phải xong (audit) dùng context tách khỏi request.
        </li>
      </ul>

      <h2>Theo từng ngôn ngữ</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Tín hiệu huỷ của request</th>
            <th>Deadline</th>
            <th>Truyền xuống DB / HTTP</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Go</td>
            <td>
              <code>r.Context()</code>
            </td>
            <td>
              <code>context.WithTimeout/WithDeadline</code>
            </td>
            <td>
              <code>QueryContext(ctx)</code>, <code>NewRequestWithContext</code>
            </td>
          </tr>
          <tr>
            <td>Node</td>
            <td>
              <code>res.on('close')</code> → <code>AbortController</code>
            </td>
            <td>
              <code>AbortSignal.timeout</code>, <code>AbortSignal.any</code>
            </td>
            <td>
              <code>fetch({'{ signal }'})</code>; node-postgres: <code>pg_cancel_backend</code> / <code>statement_timeout</code>
            </td>
          </tr>
          <tr>
            <td>Java Spring</td>
            <td>MVC: không có sẵn; WebFlux: cancel của Mono</td>
            <td>
              <code>Future.get(timeout)</code>, <code>@Transactional(timeout)</code>
            </td>
            <td>
              <code>Statement.setQueryTimeout</code>, RestClient read timeout
            </td>
          </tr>
          <tr>
            <td>C#</td>
            <td>
              <code>HttpContext.RequestAborted</code>
            </td>
            <td>
              <code>CancellationTokenSource.CancelAfter</code>
            </td>
            <td>mọi API <code>…Async(ct)</code> của Npgsql, HttpClient</td>
          </tr>
          <tr>
            <td>Rust</td>
            <td>hyper drop future khi kết nối đóng</td>
            <td>
              <code>tokio::time::timeout</code>
            </td>
            <td>drop future; thêm <code>statement_timeout</code> vì sqlx không gửi cancel</td>
          </tr>
        </tbody>
      </table>

      <h2>Ví dụ ngân sách qua từng hop</h2>
      <table>
        <thead>
          <tr>
            <th>Hop</th>
            <th>Timeout cố định (sai)</th>
            <th>Deadline lan truyền</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Trình duyệt</td>
            <td>3s</td>
            <td>hạn = t0 + 3000ms</td>
          </tr>
          <tr>
            <td>Gateway</td>
            <td>5s (dài hơn client)</td>
            <td>còn 2980ms</td>
          </tr>
          <tr>
            <td>Service</td>
            <td>không có</td>
            <td>còn 2960ms − 50ms dự phòng</td>
          </tr>
          <tr>
            <td>Postgres</td>
            <td>statement_timeout 10s</td>
            <td>SET LOCAL statement_timeout ≈ 2900ms</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          Dùng <code>context.Background()</code> / <code>CancellationToken.None</code> / không truyền <code>signal</code> giữa đường: chuỗi huỷ đứt
          ở đó.
        </li>
        <li>Timeout tầng trong dài hơn tầng ngoài: gateway 5s nhưng service chờ DB 30s.</li>
        <li>
          Retry không tôn trọng deadline: mỗi lần thử reset đồng hồ, tổng thời gian vượt xa thứ client chịu chờ. Xem{' '}
          <a href="#/lesson/retry-backoff">Retry & backoff</a>.
        </li>
        <li>
          Coi <code>context.Canceled</code> là lỗi hệ thống, log ERROR và alert: client tự đi không phải sự cố. Phân biệt với{' '}
          <code>DeadlineExceeded</code>.
        </li>
        <li>Quên dọn dẹp khi bị huỷ: transaction treo "idle in transaction", connection rò khỏi pool.</li>
        <li>
          Spawn task nền (<code>go func()</code>, <code>tokio::spawn</code>, <code>Task.Run</code>) không gắn context: task mồ côi sống mãi, kể cả
          lúc <a href="#/lesson/graceful-shutdown">graceful shutdown</a>.
        </li>
        <li>
          Tưởng <code>CompletableFuture.cancel(true)</code> ngắt được query đang chạy: nó không ngắt thread; phải dùng{' '}
          <code>setQueryTimeout</code> hoặc cancel ở driver.
        </li>
      </ul>

      <h2>Liên hệ thực tế và tự quan sát</h2>
      <ul>
        <li>
          Thử nghiệm: gọi API chậm bằng <code>curl -m 2 …</code> (timeout 2s), cùng lúc chạy query <code>pg_stat_activity</code> ở tab{' '}
          <code>observe.sql</code>. Query còn chạy sau khi curl đã thoát = chưa truyền huỷ.
        </li>
        <li>
          nginx: theo dõi tỉ lệ <b>499</b> trên từng route; Envoy: <code>downstream_rq_rx_reset</code>, <code>upstream_rq_timeout</code>.
        </li>
        <li>
          Pool: <code>hikaricp_connections_pending</code>, pgxpool <code>EmptyAcquireCount</code>, Npgsql <code>busy-connections</code>. Xem{' '}
          <a href="#/lesson/connection-pool">Connection pool</a>.
        </li>
        <li>
          Postgres: đặt <code>ALTER ROLE app SET statement_timeout</code> và <code>idle_in_transaction_session_timeout</code> làm lưới an toàn;
          đếm lỗi 57014 trong log.
        </li>
        <li>
          Tracing: span bị huỷ nên có thuộc tính <code>error.type=canceled</code>; thấy span DB dài hơn span HTTP cha là dấu hiệu rõ nhất. Xem{' '}
          <a href="#/lesson/logging-tracing">Logging & tracing</a>, <a href="#/lesson/tail-latency">Tail latency</a>.
        </li>
        <li>
          Nền tảng: trong Go, mỗi goroutine chờ I/O rất rẻ, nhưng connection DB thì không; xem <a href="#/lesson/green-threads">Green threads</a>{' '}
          và <a href="#/lesson/async-await">Async/await</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'cancellation-deadline',
  section: 'runtime',
  order: 408,
  level: 'Middle',
  title: 'Huỷ & deadline lan truyền',
  short: 'Context, AbortSignal, timeout',
  summary:
    'Client bỏ đi nhưng server vẫn chạy query: truyền deadline và tín hiệu huỷ qua mọi tầng (Go context, AbortSignal, CancellationToken).',
  code: [
    { name: 'handler', lang: 'go', source: '', variants: HANDLER, caption: 'Handler báo cáo: context, deadline, task con, dọn dẹp' },
    { name: 'gateway', lang: 'text', source: GATEWAY, caption: 'Cấu hình nginx: timeout upstream, 499, chuyển tiếp deadline' },
    { name: 'observe', lang: 'sql', source: OBSERVE, caption: 'Quan sát và lưới an toàn phía Postgres' },
  ],
  inputs: [
    {
      key: 'mode',
      label: 'Cách xử lý',
      type: 'select',
      options: [
        { value: 'none', label: 'Không truyền huỷ/deadline' },
        { value: 'local', label: 'Mỗi tầng timeout cố định riêng' },
        { value: 'propagate', label: 'Truyền context + deadline' },
      ],
    },
    {
      key: 'trigger',
      label: 'Ai bỏ đi',
      type: 'select',
      options: [
        { value: 'close', label: 'User đóng tab ở 1.2s' },
        { value: 'timeout', label: 'Client timeout 3s' },
      ],
    },
  ],
  defaults: { mode: 'none', trigger: 'close' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Service đang làm việc' },
    { tone: 'danger', label: 'Làm sau khi client đã đi / tín hiệu huỷ' },
    { tone: 'hw', label: 'PostgreSQL, connection' },
    { tone: 'kernel', label: 'Gateway / deadline' },
  ],
};

export default lesson;
