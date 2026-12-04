import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log, type StepOpts } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Pill, Stage, Wire, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type L = 'client' | 'mw' | 'handler' | 'service' | 'repo' | 'db' | 'pay';
type Fault = 'validation' | 'notfound' | 'conflict' | 'upstream' | 'bug';
type Style = 'wrap' | 'logall' | 'swallow';
type Tok = 'req' | 'err' | 'ok' | 'lost' | 'resp';

interface ChainRow {
  layer: string;
  msg: string;
  /** true: còn giữ loại lỗi + lỗi gốc; false: đã mất; null: lỗi gốc (không áp dụng). */
  keep: boolean | null;
}

interface S {
  at: L;
  tok: Tok;
  tokText: string;
  hot: L[];
  marks: Partial<Record<L, { text: string; tone: Tone }>>;
  logsPer: Partial<Record<L, number>>;
  chain: ChainRow[];
  logs: { layer: string; text: string }[];
  resp: { status: number; text: string; body: string } | null;
  panel: 'logs' | 'compare';
}

const NAME: Record<L, string> = {
  client: 'Client',
  mw: 'Middleware',
  handler: 'Handler',
  service: 'Service',
  repo: 'Repo',
  db: 'PostgreSQL',
  pay: 'Payment',
};

const REQ_ID = 'r-7f3a';

interface FaultInfo {
  label: string;
  status: number;
  statusText: string;
  code: string;
  pub: string;
  /** Lỗi gốc ở nơi phát sinh. */
  root: string;
  /** Các tầng ứng dụng mà lỗi đi qua sau khi phát sinh (trước khi tới rìa). */
  hops: L[];
}

const FAULT: Record<Fault, FaultInfo> = {
  validation: {
    label: 'qty = 0 (dữ liệu sai)',
    status: 400,
    statusText: 'Bad Request',
    code: 'INVALID_INPUT',
    pub: 'qty phải ≥ 1',
    root: 'validation: qty phải >= 1 (nhận 0)',
    hops: ['handler'],
  },
  notfound: {
    label: 'sản phẩm 42 không tồn tại',
    status: 404,
    statusText: 'Not Found',
    code: 'NOT_FOUND',
    pub: 'Sản phẩm 42 không tồn tại',
    root: 'sql: no rows in result set',
    hops: ['repo', 'service', 'handler'],
  },
  conflict: {
    label: 'trùng Idempotency-Key',
    status: 409,
    statusText: 'Conflict',
    code: 'CONFLICT',
    pub: 'Đơn với key K-881 đã tồn tại',
    root: 'duplicate key value violates unique constraint "orders_idem_key_key" (23505)',
    hops: ['repo', 'service', 'handler'],
  },
  upstream: {
    label: 'Payment timeout 2s',
    status: 503,
    statusText: 'Service Unavailable',
    code: 'UPSTREAM_UNAVAILABLE',
    pub: 'Thanh toán đang gián đoạn, thử lại sau',
    root: 'POST /charges: context deadline exceeded (sau 2s)',
    hops: ['service', 'handler'],
  },
  bug: {
    label: 'bug: promo = null',
    status: 500,
    statusText: 'Internal Server Error',
    code: 'INTERNAL',
    pub: `Có lỗi, mã tra cứu ${REQ_ID}`,
    root: 'nil pointer dereference: p.Promo (NullPointerException)',
    hops: ['service', 'handler'],
  },
};

const STYLE_LABEL: Record<Style, string> = {
  wrap: 'bọc + map ở rìa',
  logall: 'log khắp nơi + so chuỗi',
  swallow: 'nuốt lỗi (catch rỗng)',
};

/** Tên thao tác mỗi tầng (dùng cho kiểu "log rồi ném lỗi mới"). */
function opOf(l: L, fault: Fault) {
  if (l === 'repo') return fault === 'conflict' ? 'insert order' : 'get product';
  if (l === 'service') return 'place order';
  return 'create order';
}

/** Hậu quả khi nuốt lỗi, theo từng loại lỗi. */
const SWALLOW: Record<
  Fault,
  { status: number; text: string; body: string; logs: number; consequence: { at: L; tok: Tok; text: string; title: string } }
> = {
  validation: {
    status: 201,
    text: 'Created',
    body: '{"id":9001,"qty":0,"total":0}',
    logs: 0,
    consequence: { at: 'db', tok: 'ok', text: 'INSERT qty=0', title: 'Code chạy tiếp: đơn qty = 0 được lưu' },
  },
  notfound: {
    status: 500,
    text: 'Internal Server Error',
    body: `{"code":"INTERNAL","request_id":"${REQ_ID}"}`,
    logs: 1,
    consequence: { at: 'service', tok: 'err', text: 'nil pointer', title: 'Service dùng Product rỗng và panic' },
  },
  conflict: {
    status: 201,
    text: 'Created',
    body: '{"id":0,"status":"paid"}',
    logs: 0,
    consequence: { at: 'pay', tok: 'ok', text: 'charge OK', title: 'Service trừ tiền cho "đơn" id = 0' },
  },
  upstream: {
    status: 201,
    text: 'Created',
    body: '{"id":9001,"status":"paid"}',
    logs: 0,
    consequence: { at: 'db', tok: 'ok', text: 'status=paid', title: 'Đơn bị đánh dấu đã thanh toán' },
  },
  bug: {
    status: 201,
    text: 'Created',
    body: '{"id":0,"total":0}',
    logs: 0,
    consequence: { at: 'handler', tok: 'ok', text: 'Order{}', title: 'Handler trả về đơn rỗng' },
  },
};

function logallChain(fault: Fault) {
  const F = FAULT[fault];
  const rows: { layer: L; msg: string }[] = [];
  let msg = F.root;
  for (const h of F.hops) {
    msg = `${opOf(h, fault)} failed: ${msg}`;
    rows.push({ layer: h, msg });
  }
  return rows;
}

function outcome(fault: Fault, style: Style) {
  const F = FAULT[fault];
  if (style === 'wrap')
    return {
      status: F.status,
      text: F.statusText,
      body: `{"code":"${F.code}","message":"${F.pub}","request_id":"${REQ_ID}"}`,
      logs: 1,
      root: 'giữ nguyên',
    };
  if (style === 'logall') {
    const rows = logallChain(fault);
    return {
      status: 500,
      text: 'Internal Server Error',
      body: rows[rows.length - 1].msg,
      logs: rows.length + 1,
      root: 'mất loại, lộ ra client',
    };
  }
  const w = SWALLOW[fault];
  return { status: w.status, text: w.text, body: w.body, logs: w.logs, root: 'mất hẳn' };
}

/* ---------------- Code ---------------- */

const EDGE: CodeFile['variants'] = {
  go: {
    file: 'middleware.go',
    source: `// Bốn nhóm lỗi nghiệp vụ; mọi lỗi khác là bug → 500
var ( «kinds»
	ErrValidation = errors.New("validation") «kinds»
	ErrNotFound   = errors.New("not found") «kinds»
	ErrConflict   = errors.New("conflict") «kinds»
	ErrUpstream   = errors.New("upstream unavailable") «kinds»
) «kinds»

// Rìa duy nhất biết HTTP: map lỗi → status, log đúng 1 lần
func WithErrors(h func(http.ResponseWriter, *http.Request) error) http.HandlerFunc { «mw»
	return func(w http.ResponseWriter, r *http.Request) {
		reqID := r.Header.Get("X-Request-Id") «reqid»
		defer func() { «panic»
			if p := recover(); p != nil { «panic»
				slog.Error("panic", "req_id", reqID, "panic", p, "stack", string(debug.Stack())) «panic»
				writeErr(w, 500, "INTERNAL", reqID) «hide»
			}
		}()
		err := h(w, r) «call»
		if err == nil { return }
		status, code := classify(err) «classify»
		slog.Error("request failed", "req_id", reqID, "status", status, "err", err) «logonce»
		writeErr(w, status, code, reqID) // body: code + câu công khai, KHÔNG có err.Error() «hide»
	}
}

func classify(err error) (int, string) { «classify»
	switch { «map»
	case errors.Is(err, ErrValidation): return 400, "INVALID_INPUT" «map»
	case errors.Is(err, ErrNotFound):   return 404, "NOT_FOUND" «map»
	case errors.Is(err, ErrConflict):   return 409, "CONFLICT" «map»
	case errors.Is(err, ErrUpstream):   return 503, "UPSTREAM_UNAVAILABLE" «map»
	} «map»
	return 500, "INTERNAL" «map»
}
`,
  },
  node: {
    file: 'errors.ts',
    source: `// Lỗi nghiệp vụ mang loại (kind) + lỗi gốc (cause); mọi lỗi khác là bug → 500
export class AppError extends Error { «kinds»
  constructor(readonly kind: 'validation' | 'not_found' | 'conflict' | 'upstream', «kinds»
              msg: string, opts?: { cause?: unknown }) { «kinds»
    super(msg, opts); // ES2022: giữ lỗi gốc trong err.cause «kinds»
  } «kinds»
} «kinds»
const STATUS = { validation: 400, not_found: 404, conflict: 409, upstream: 503 } as const; «map»

// Middleware lỗi của Express (4 tham số), đăng ký SAU mọi route: rìa duy nhất biết HTTP
app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => { «mw,call»
  const reqId = req.get('x-request-id'); «reqid»
  // TypeError, lỗi lạ, cả lỗi ném ra từ handler async (Express 5) đều rơi vào 500 «panic»
  const status = err instanceof AppError ? STATUS[err.kind] : 500; «classify,map»
  logger.error({ reqId, status, err }, 'request failed'); // pino in cả chuỗi cause + stack «logonce»
  res.status(status).json({ «hide»
    code: err instanceof AppError ? err.kind.toUpperCase() : 'INTERNAL', «hide»
    message: status < 500 ? publicMessage(err) : \`Có lỗi, mã tra cứu \${reqId}\`, «hide»
    requestId: reqId, «hide»
  }); «hide»
});
`,
  },
  java: {
    file: 'ApiErrors.java',
    source: `// Ngoại lệ nghiệp vụ: unchecked, mang loại lỗi + lỗi gốc (cause)
public class AppException extends RuntimeException { «kinds»
  public enum Kind { VALIDATION, NOT_FOUND, CONFLICT, UPSTREAM } «kinds»
  public final Kind kind; «kinds»
  public AppException(Kind kind, String msg, Throwable cause) { super(msg, cause); this.kind = kind; } «kinds»
}

@RestControllerAdvice // rìa duy nhất biết HTTP «mw,call»
class ApiErrors {
  static final Map<Kind, HttpStatus> STATUS = Map.of(VALIDATION, BAD_REQUEST, «map»
      NOT_FOUND, HttpStatus.NOT_FOUND, CONFLICT, HttpStatus.CONFLICT, UPSTREAM, SERVICE_UNAVAILABLE); «map»

  @ExceptionHandler(AppException.class)
  ResponseEntity<ProblemDetail> app(AppException e) { «classify»
    HttpStatus st = STATUS.get(e.kind); «classify»
    log.warn("request failed req_id={} status={}", MDC.get("req_id"), st.value(), e); // 1 lần, kèm cause «logonce»
    return problem(st, e.kind.name(), publicMessage(e)); «hide»
  }

  @ExceptionHandler(Exception.class) // bug: NullPointerException, IllegalStateException… «panic»
  ResponseEntity<ProblemDetail> bug(Exception e) { «panic»
    log.error("unhandled req_id={}", MDC.get("req_id"), e); // stack trace chỉ nằm trong log «panic»
    return problem(INTERNAL_SERVER_ERROR, "INTERNAL", "Có lỗi, mã tra cứu " + MDC.get("req_id")); «hide»
  }
}
// RequestIdFilter: MDC.put("req_id", header X-Request-Id) → mọi dòng log của request đều có req_id «reqid»
`,
  },
  csharp: {
    file: 'Errors.cs',
    source: `public enum ErrorKind { Validation, NotFound, Conflict, Upstream } «kinds»
public sealed class AppException(ErrorKind kind, string msg, Exception? inner = null) «kinds»
    : Exception(msg, inner) { public ErrorKind Kind { get; } = kind; } «kinds»

// Rìa duy nhất biết HTTP. Program.cs: AddExceptionHandler<ApiExceptionHandler>(); UseExceptionHandler();
sealed class ApiExceptionHandler(ILogger<ApiExceptionHandler> log) : IExceptionHandler { «mw»
  public async ValueTask<bool> TryHandleAsync(HttpContext ctx, Exception ex, CancellationToken ct) { «mw,call»
    var reqId = ctx.TraceIdentifier; // gán từ header X-Request-Id ở middleware đầu tiên «reqid»
    var status = ex switch { «classify,map»
      AppException { Kind: ErrorKind.Validation } => 400, «map»
      AppException { Kind: ErrorKind.NotFound } => 404, «map»
      AppException { Kind: ErrorKind.Conflict } => 409, «map»
      AppException { Kind: ErrorKind.Upstream } => 503, «map»
      _ => 500, // NullReferenceException… là bug «panic,map»
    };
    log.LogError(ex, "request failed req_id={ReqId} status={Status}", reqId, status); // 1 lần «logonce»
    ctx.Response.StatusCode = status; «hide»
    await ctx.Response.WriteAsJsonAsync(new { «hide»
      code = ex is AppException a ? a.Kind.ToString() : "INTERNAL", «hide»
      message = status < 500 ? PublicMessage(ex) : $"Có lỗi, mã tra cứu {reqId}", requestId = reqId }, ct); «hide»
    return true;
  }
}
`,
  },
  rust: {
    file: 'error.rs',
    source: `#[derive(Debug, thiserror::Error)] «kinds»
pub enum AppError { «kinds»
    #[error("validation: {0}")] Validation(String), «kinds»
    #[error("{0}: not found")] NotFound(String), «kinds»
    #[error("{ctx}: conflict")] Conflict { ctx: String, #[source] source: sqlx::Error }, «kinds»
    #[error("{ctx}: upstream unavailable")] Upstream { ctx: String, #[source] source: reqwest::Error }, «kinds»
    #[error(transparent)] Internal(#[from] anyhow::Error), «kinds»
}

// Rìa duy nhất: axum gọi into_response khi handler trả Err(AppError) «mw,call»
impl IntoResponse for AppError { «mw»
    fn into_response(self) -> Response { «classify»
        let (status, code) = match &self { «classify,map»
            AppError::Validation(_) => (StatusCode::BAD_REQUEST, "INVALID_INPUT"), «map»
            AppError::NotFound(_) => (StatusCode::NOT_FOUND, "NOT_FOUND"), «map»
            AppError::Conflict { .. } => (StatusCode::CONFLICT, "CONFLICT"), «map»
            AppError::Upstream { .. } => (StatusCode::SERVICE_UNAVAILABLE, "UPSTREAM_UNAVAILABLE"), «map»
            AppError::Internal(_) => (StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL"), «map»
        };
        // req_id nằm trong span do tower-http TraceLayer tạo cho từng request «reqid»
        tracing::error!(status = status.as_u16(), error = ?self, "request failed"); // 1 lần, đủ chuỗi source «logonce»
        let msg = if status.is_server_error() { "Có lỗi, xem mã tra cứu".to_string() } else { self.to_string() }; «hide»
        (status, Json(json!({ "code": code, "message": msg }))).into_response() «hide»
    }
}
// panic trong handler: tower_http::catch_panic::CatchPanicLayer trả 500, server không sập «panic»
`,
  },
};

const CORE: CodeFile['variants'] = {
  go: {
    file: 'order.go',
    source: `func (h *Handler) Create(w http.ResponseWriter, r *http.Request) error { «handler»
	var in CreateOrder
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil { «decode»
		return fmt.Errorf("%w: body: %v", ErrValidation, err) «decode»
	}
	if in.Qty < 1 { return fmt.Errorf("%w: qty phải >= 1 (nhận %d)", ErrValidation, in.Qty) } «validate»
	o, err := h.svc.PlaceOrder(r.Context(), in) «svc»
	if err != nil { return err } // không log, không viết response: để rìa lo «passup»
	return writeJSON(w, 201, o)
}

func (s *Service) PlaceOrder(ctx context.Context, in CreateOrder) (*Order, error) { «svc»
	p, err := s.repo.GetProduct(ctx, in.ProductID) «getprod»
	if err != nil { return nil, fmt.Errorf("place order: %w", err) } «wrapget»
	total := p.Price * in.Qty * (100 - p.Promo.Percent) / 100 // p.Promo có thể nil! «total»
	o, err := s.repo.InsertOrder(ctx, in.IdemKey, p.ID, in.Qty, total) «insert»
	if err != nil { return nil, fmt.Errorf("place order: %w", err) } «wrapins»
	if err := s.pay.Charge(ctx, o.ID, total); err != nil { «charge»
		_ = s.repo.MarkPaymentUnknown(context.WithoutCancel(ctx), o.ID) // timeout ≠ thất bại «cleanup»
		return nil, fmt.Errorf("place order %d: charge: %w", o.ID, err) «wrap»
	}
	return o, nil
}

func (r *Repo) GetProduct(ctx context.Context, id int64) (*Product, error) { «getprod»
	p, err := scanProduct(r.db.QueryRowContext(ctx, "SELECT id, price, promo_id FROM products WHERE id = $1", id)) «dbsel»
	if errors.Is(err, sql.ErrNoRows) { return nil, fmt.Errorf("get product %d: %w", id, ErrNotFound) } «notfound»
	if err != nil { return nil, fmt.Errorf("get product %d: %w", id, err) } «dbsel»
	return p, nil
}
// InsertOrder: vi phạm unique(idem_key) → lỗi domain, vẫn giữ lỗi gốc của pgx (Go 1.20: nhiều %w)
	var pg *pgconn.PgError «conflict»
	if errors.As(err, &pg) && pg.Code == "23505" { return nil, fmt.Errorf("insert order %s: %w: %w", key, ErrConflict, err) } «conflict»
// PayClient.Charge với http.Client{Timeout: 2 * time.Second}
	if err != nil { return fmt.Errorf("payment: %w: %w", ErrUpstream, err) } «upstream»
`,
  },
  node: {
    file: 'orders.ts',
    source: `router.post('/orders', async (req, res) => { «handler»
  const parsed = CreateOrder.safeParse(req.body); // zod «decode»
  if (!parsed.success || parsed.data.qty < 1) «validate»
    throw new AppError('validation', 'qty phải >= 1', { cause: parsed.error }); «validate»
  const order = await orders.placeOrder(parsed.data); // không try/catch: lỗi tự bay tới middleware «svc,passup»
  res.status(201).json(order);
});

async placeOrder(input: CreateOrder): Promise<Order> { «svc»
  const p = await this.repo.getProduct(input.productId); «getprod»
  // AppError('not_found') tự bay lên; stack trace đã ghi đường đi, không cần catch lại «wrapget»
  const total = p.price * input.qty * (100 - p.promo!.percent) / 100; // promo có thể null! «total»
  const o = await this.repo.insertOrder(input.idemKey, p.id, input.qty, total); // conflict tự bay lên «insert,wrapins»
  try { «charge»
    await this.pay.charge(o.id, total); // fetch + AbortSignal.timeout(2000) «charge»
  } catch (e) { «charge»
    await this.repo.markPaymentUnknown(o.id); // timeout ≠ thất bại «cleanup»
    throw new AppError('upstream', \`place order \${o.id}: charge\`, { cause: e }); «wrap,upstream»
  }
  return o;
}

async getProduct(id: number): Promise<Product> { «getprod»
  const { rows } = await pool.query('SELECT id, price, promo_id FROM products WHERE id = $1', [id]); «dbsel»
  if (rows.length === 0) throw new AppError('not_found', \`get product \${id}\`); «notfound»
  return rows[0];
}
// insertOrder: pg báo vi phạm unique bằng err.code (SQLSTATE), không phải bằng message
  } catch (e: any) { «conflict»
    if (e.code === '23505') throw new AppError('conflict', \`insert order \${key}\`, { cause: e }); «conflict»
    throw e;
  }
`,
  },
  java: {
    file: 'OrderService.java',
    source: `@PostMapping("/orders") «handler»
ResponseEntity<Order> create(@Valid @RequestBody CreateOrder in) { // JSON hỏng → HttpMessageNotReadableException «decode»
  if (in.qty() < 1) throw new AppException(VALIDATION, "qty phải >= 1", null); «validate»
  return ResponseEntity.status(201).body(service.placeOrder(in)); // không try/catch «svc,passup»
}

public Order placeOrder(CreateOrder in) { «svc»
  Product p = repo.getProduct(in.productId()); «getprod»
  // NOT_FOUND tự bay lên; stack trace đã ghi đường đi, không cần catch-rồi-ném-lại «wrapget»
  long total = p.price() * in.qty() * (100 - p.promo().percent()) / 100; // promo() có thể null! «total»
  Order o = repo.insertOrder(in.idemKey(), p.id(), in.qty(), total); // CONFLICT tự bay lên «insert,wrapins»
  try { «charge»
    pay.charge(o.id(), total); // RestClient, read timeout 2s «charge»
  } catch (ResourceAccessException e) { «charge»
    repo.markPaymentUnknown(o.id()); // timeout ≠ thất bại «cleanup»
    throw new AppException(UPSTREAM, "place order " + o.id() + ": charge", e); // giữ cause «wrap,upstream»
  }
  return o;
}

Product getProduct(long id) { «getprod»
  try { «dbsel»
    return jdbc.queryForObject("SELECT id, price, promo_id FROM products WHERE id = ?", PRODUCT, id); «dbsel»
  } catch (EmptyResultDataAccessException e) { «notfound»
    throw new AppException(NOT_FOUND, "get product " + id, e); «notfound»
  }
}
// insertOrder: Spring dịch SQLSTATE 23505 thành DuplicateKeyException
  } catch (DuplicateKeyException e) { «conflict»
    throw new AppException(CONFLICT, "insert order " + key, e); «conflict»
  }
`,
  },
  csharp: {
    file: 'Orders.cs',
    source: `app.MapPost("/orders", async (CreateOrder input, OrderService svc) => { «handler»
    // JSON hỏng → BadHttpRequestException (400) trước khi vào đây «decode»
    if (input.Qty < 1) throw new AppException(ErrorKind.Validation, "qty phải >= 1"); «validate»
    var order = await svc.PlaceOrderAsync(input); // không try/catch «svc,passup»
    return Results.Created($"/orders/{order.Id}", order);
});

public async Task<Order> PlaceOrderAsync(CreateOrder input) { «svc»
    var p = await repo.GetProductAsync(input.ProductId); «getprod»
    // NotFound tự bay lên; stack trace đã ghi đường đi «wrapget»
    var total = p.Price * input.Qty * (100 - p.Promo!.Percent) / 100; // Promo có thể null! «total»
    var o = await repo.InsertOrderAsync(input.IdemKey, p.Id, input.Qty, total); // Conflict tự bay lên «insert,wrapins»
    try { await pay.ChargeAsync(o.Id, total); } // HttpClient.Timeout = 2s «charge»
    catch (Exception e) when (e is HttpRequestException or TaskCanceledException) { «charge»
        await repo.MarkPaymentUnknownAsync(o.Id); // timeout ≠ thất bại «cleanup»
        throw new AppException(ErrorKind.Upstream, $"place order {o.Id}: charge", e); «wrap,upstream»
    }
    return o;
}

public async Task<Product> GetProductAsync(long id) { «getprod»
    var p = await db.QuerySingleOrDefaultAsync<Product>( // Dapper + Npgsql «dbsel»
        "SELECT id, price, promo_id FROM products WHERE id = @id", new { id }); «dbsel»
    return p ?? throw new AppException(ErrorKind.NotFound, $"get product {id}"); «notfound»
}
// InsertOrderAsync: Npgsql báo vi phạm unique qua SqlState
    catch (PostgresException e) when (e.SqlState == PostgresErrorCodes.UniqueViolation) { «conflict»
        throw new AppException(ErrorKind.Conflict, $"insert order {key}", e); «conflict»
    }
`,
  },
  rust: {
    file: 'orders.rs',
    source: `async fn create(State(app): State<App>, body: Result<Json<CreateOrder>, JsonRejection>) «handler»
    -> Result<(StatusCode, Json<Order>), AppError> { «handler»
    let Json(input) = body.map_err(|e| AppError::Validation(e.body_text()))?; «decode»
    if input.qty < 1 { return Err(AppError::Validation("qty phải >= 1".into())); } «validate»
    let order = app.svc.place_order(input).await?; // ? đẩy lỗi lên, không log ở đây «svc,passup»
    Ok((StatusCode::CREATED, Json(order)))
}

pub async fn place_order(&self, input: CreateOrder) -> Result<Order, AppError> { «svc»
    let p = self.repo.get_product(input.product_id).await?; «getprod»
    // ? trả nguyên AppError::NotFound lên trên, kiểu lỗi không đổi «wrapget»
    let promo = p.promo.as_ref().expect("promo"); // panic nếu sản phẩm không có promo! «total»
    let total = p.price * input.qty * (100 - promo.percent) / 100; «total»
    let o = self.repo.insert_order(&input.idem_key, p.id, input.qty, total).await?; «insert,wrapins»
    if let Err(e) = self.pay.charge(o.id, total).await { // reqwest timeout 2s «charge»
        self.repo.mark_payment_unknown(o.id).await.ok(); // timeout ≠ thất bại «cleanup»
        return Err(AppError::Upstream { ctx: format!("place order {}: charge", o.id), source: e }); «wrap,upstream»
    }
    Ok(o)
}

pub async fn get_product(&self, id: i64) -> Result<Product, AppError> { «getprod»
    sqlx::query_as::<_, Product>("SELECT id, price, promo_id FROM products WHERE id = $1") «dbsel»
        .bind(id).fetch_optional(&self.db).await.context(format!("get product {id}"))? «dbsel»
        .ok_or_else(|| AppError::NotFound(format!("get product {id}"))) «notfound»
}
// insert_order: vi phạm unique → Conflict, giữ sqlx::Error làm source
    Err(e) if e.as_database_error().is_some_and(|d| d.is_unique_violation()) => «conflict»
        Err(AppError::Conflict { ctx: format!("insert order {key}"), source: e }), «conflict»
`,
  },
};

const ANTI: CodeFile['variants'] = {
  go: {
    file: 'antipattern.go',
    source: `// Ba kiểu xử lý lỗi hay gặp khi review code (ĐỪNG làm theo)

// 1) Nuốt lỗi: lỗi biến mất, code chạy tiếp với giá trị rỗng
p, err := r.GetProduct(ctx, id)
if err != nil { «swallow»
	return &Product{}, nil // "chắc không sao" «swallow»
}

// 2) Log rồi trả tiếp ở MỌI tầng, lại đổi thành chuỗi: mất loại lỗi gốc
if err != nil {
	log.Printf("ERROR get product failed: %v", err) «logthrow»
	return nil, errors.New("get product failed: " + err.Error()) «logthrow»
}

// 3) Rìa so sánh chuỗi message rồi trả nguyên err.Error() cho client
if err.Error() == "not found" { «strcmp»
	http.Error(w, "not found", 404) «strcmp»
	return
}
http.Error(w, err.Error(), 500) // lộ tên bảng, constraint, câu SQL «leak»
`,
  },
  node: {
    file: 'antipattern.ts',
    source: `// Ba kiểu xử lý lỗi hay gặp khi review code (ĐỪNG làm theo)

// 1) Nuốt lỗi: lỗi biến mất, code chạy tiếp với giá trị rỗng
try { «swallow»
  return await this.repo.getProduct(id);
} catch { «swallow»
  return {} as Product; // "chắc không sao" «swallow»
}

// 2) Log rồi ném lại ở MỌI tầng, ném Error mới không kèm cause: mất loại lỗi gốc
} catch (e) {
  console.error('ERROR get product failed', e); «logthrow»
  throw new Error('get product failed: ' + (e as Error).message); «logthrow»
}

// 3) Rìa so sánh chuỗi message rồi trả nguyên message cho client
app.use((err, req, res, next) => {
  if (err.message === 'not found') return res.status(404).send('not found'); «strcmp»
  res.status(500).send(err.message); // lộ tên bảng, constraint, câu SQL «leak»
});
`,
  },
  java: {
    file: 'AntiPattern.java',
    source: `// Ba kiểu xử lý lỗi hay gặp khi review code (ĐỪNG làm theo)

// 1) Nuốt lỗi: lỗi biến mất, code chạy tiếp với null
try { «swallow»
  return repo.getProduct(id);
} catch (Exception e) { «swallow»
  return null; // "chắc không sao" «swallow»
}

// 2) Log rồi ném lại ở MỌI tầng, exception mới không kèm cause: mất loại lỗi gốc
} catch (Exception e) {
  log.error("get product failed", e); «logthrow»
  throw new RuntimeException("get product failed: " + e.getMessage()); «logthrow»
}

// 3) Rìa so sánh chuỗi message rồi trả nguyên message cho client
@ExceptionHandler(RuntimeException.class)
ResponseEntity<String> handle(RuntimeException e) {
  if ("not found".equals(e.getMessage())) return ResponseEntity.status(404).body("not found"); «strcmp»
  return ResponseEntity.status(500).body(e.toString()); // lộ tên bảng, constraint, câu SQL «leak»
}
`,
  },
  csharp: {
    file: 'AntiPattern.cs',
    source: `// Ba kiểu xử lý lỗi hay gặp khi review code (ĐỪNG làm theo)

// 1) Nuốt lỗi: lỗi biến mất, code chạy tiếp với null
try { «swallow»
    return await repo.GetProductAsync(id);
} catch (Exception) { «swallow»
    return null!; // "chắc không sao" «swallow»
}

// 2) Log rồi ném lại ở MỌI tầng, exception mới không kèm inner: mất loại lỗi gốc
catch (Exception e) {
    log.LogError(e, "get product failed"); «logthrow»
    throw new Exception("get product failed: " + e.Message); «logthrow»
}

// 3) Rìa so sánh chuỗi message rồi trả nguyên message cho client
app.UseExceptionHandler(a => a.Run(async ctx => {
    var ex = ctx.Features.Get<IExceptionHandlerFeature>()!.Error;
    if (ex.Message == "not found") { ctx.Response.StatusCode = 404; return; } «strcmp»
    ctx.Response.StatusCode = 500; await ctx.Response.WriteAsync(ex.ToString()); // lộ stack, SQL «leak»
}));
`,
  },
  rust: {
    file: 'antipattern.rs',
    source: `// Ba kiểu xử lý lỗi hay gặp khi review code (ĐỪNG làm theo)

// 1) Nuốt lỗi: lỗi biến mất, code chạy tiếp với giá trị mặc định
let p = match repo.get_product(id).await { «swallow»
    Ok(p) => p,
    Err(_) => Product::default(), // "chắc không sao" «swallow»
};

// 2) Log rồi trả tiếp ở MỌI tầng, đổi thành String: mất kiểu lỗi gốc
let p = repo.get_product(id).await.map_err(|e| {
    tracing::error!("get product failed: {e}"); «logthrow»
    format!("get product failed: {e}") «logthrow»
})?;

// 3) Rìa so sánh chuỗi message rồi trả nguyên message cho client
if err.to_string() == "not found" { «strcmp»
    return (StatusCode::NOT_FOUND, "not found").into_response(); «strcmp»
}
(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response() // lộ chi tiết nội bộ «leak»
`,
  },
};

/* ---------------- Mô phỏng ---------------- */

const FAULTS: Fault[] = ['validation', 'notfound', 'conflict', 'upstream', 'bug'];
const STYLES: Style[] = ['wrap', 'logall', 'swallow'];

function build(inputs: Record<string, unknown>) {
  const fault: Fault = FAULTS.includes(inputs.fault as Fault) ? (inputs.fault as Fault) : 'notfound';
  const style: Style = STYLES.includes(inputs.style as Style) ? (inputs.style as Style) : 'wrap';
  const F = FAULT[fault];
  const out = outcome(fault, style);

  const r = recorder<S>({
    at: 'client',
    tok: 'req',
    tokText: 'POST /orders',
    hot: ['client'],
    marks: {},
    logsPer: {},
    chain: [],
    logs: [],
    resp: null,
    panel: 'logs',
  });
  const step = (o: StepOpts, m?: (s: S) => void) => r.step(o, m);
  const move = (s: S, at: L, tok: Tok, text: string, hot: L[] = [at]) => {
    s.at = at;
    s.tok = tok;
    s.tokText = text;
    s.hot = hot;
  };
  const qty = fault === 'validation' ? 0 : 2;

  /* ----- Mở đầu ----- */
  step({
    title: 'POST /orders đi vào hệ thống',
    note: (
      <>
        <p>
          App bán hàng gửi <code>POST /orders</code> với body <code>{`{"product_id":42,"qty":${qty}}`}</code> và header{' '}
          <code>Idempotency-Key: K-881</code>. Request đi qua 4 tầng: middleware ở rìa, handler, service, repository; service còn gọi
          PostgreSQL và Payment API.
        </p>
        <p>
          Kịch bản: <b>{F.label}</b>, code xử lý lỗi kiểu <b>{STYLE_LABEL[style]}</b>. Câu hỏi của bài: lỗi sinh ra ở tầng sâu đi ngược
          lên thế nào, ai log, client nhận status gì, và đêm đó người trực có tìm ra nguyên nhân không.
        </p>
      </>
    ),
    code: 'core:@handler',
    log: log.net(`POST /orders qty=${qty} Idempotency-Key=K-881`),
  });

  step(
    {
      title: 'Middleware ở rìa gắn request id',
      note: (
        <>
          <p>
            Middleware đầu tiên lấy <code>X-Request-Id</code> (gateway sinh ra, không có thì tự tạo) = <code>{REQ_ID}</code>. Mọi dòng log
            của request này mang id đó, và id cũng được trả cho client để bộ phận hỗ trợ tra cứu. Xem{' '}
            <a href="#/lesson/logging-tracing">Logging & tracing</a>.
          </p>
          <p>
            Middleware này còn là <b>nơi duy nhất biết HTTP</b>: nó nhận mọi lỗi trả về từ bên trong, đổi thành status + body. Tầng service
            không biết gì về 404 hay 503.
          </p>
        </>
      ),
      code: 'edge:@mw,@reqid',
      log: log.app(`req_id=${REQ_ID}`),
    },
    (s) => move(s, 'mw', 'req', 'POST /orders'),
  );

  step({
    title: 'Hai cách báo lỗi: exception và error value',
    note: (
      <>
        <p>
          <b>Error value</b> (Go, Rust): lỗi là giá trị trả về. Go trả <code>(T, error)</code>, Rust trả <code>Result&lt;T, E&gt;</code> và
          toán tử <code>?</code> đẩy <code>Err</code> lên hàm gọi. Mỗi tầng thấy lỗi rõ ràng trong code và phải quyết định: xử lý, bọc thêm
          ngữ cảnh, hay trả lên.
        </p>
        <p>
          <b>Exception</b> (Java, C#, Node): <code>throw</code> làm stack bị "tháo" (unwind) từng frame cho tới khi gặp <code>catch</code>{' '}
          phù hợp, xem <a href="#/lesson/call-stack">Call stack</a>. Tầng giữa không cần viết gì, nhưng cũng dễ quên rằng lỗi đang bay qua.
          Cả hai cách đều cần đủ ba thứ: <b>loại lỗi</b> (để chọn status), <b>ngữ cảnh</b> (để debug), <b>lỗi gốc</b> (để biết thật sự
          hỏng gì).
        </p>
      </>
    ),
    code: 'core:@wrapget',
  });

  step({
    title: 'Phân loại trước: 4 nhóm nghiệp vụ + bug',
    note: (
      <>
        <p>
          Dữ liệu sai → <b>400</b>. Không tìm thấy → <b>404</b>. Xung đột trạng thái (trùng key, sai version) → <b>409</b>. Hệ thống phía
          sau lỗi/timeout → <b>502/503</b>. Mọi thứ còn lại là bug của mình → <b>500</b>.
        </p>
        <p>
          Ranh giới quan trọng nhất: <b>4xx là lỗi của người gọi</b> (không retry nguyên xi, không đánh thức on-call), <b>5xx là lỗi của
          mình</b> (alert khi tỉ lệ tăng). Phân loại sai thì cả client lẫn dashboard đều phản ứng sai.
        </p>
      </>
    ),
    code: 'edge:@kinds,@map',
  });

  /* ----- Đi xuống ----- */
  step(
    {
      title: 'Handler decode JSON và validate',
      note:
        fault === 'validation' ? (
          <p>
            JSON đúng cú pháp nên decode thành công. Nhưng <code>qty = 0</code>: đúng kiểu số, sai nghiệp vụ. Validate là việc của tầng đầu
            tiên nhận dữ liệu từ ngoài vào: chặn sớm, không để dữ liệu sai đi xuống DB.
          </p>
        ) : (
          <p>
            Body hợp lệ: <code>product_id = 42</code>, <code>qty = 2</code>. Handler chỉ làm việc của HTTP (decode, validate, gọi service,
            ghi response). Gọi <code>PlaceOrder</code> với <code>ctx</code> của request.
          </p>
        ),
      code: 'core:@handler,@decode',
    },
    (s) => move(s, 'handler', 'req', 'decode JSON'),
  );

  /** Lỗi gốc phát sinh ở bước này. */
  const origin = (title: string, note: ReactNode, code: string, at: L, text: string, lg: ReturnType<typeof log.warn>) =>
    step({ title, note, code, log: lg }, (s) => {
      move(s, at, 'err', text);
      s.marks[at] = { text: 'lỗi gốc', tone: 'danger' };
      s.chain = [{ layer: NAME[at], msg: F.root, keep: null }];
    });

  if (fault === 'validation') {
    origin(
      'Validate: qty = 0 → lỗi validation',
      <p>
        Handler tạo lỗi thuộc nhóm <b>validation</b>, kèm thông điệp cụ thể "qty phải &gt;= 1 (nhận 0)". Lỗi nghiệp vụ là <b>dữ liệu</b>{' '}
        bình thường, không phải sự cố: không dùng <code>panic</code> cho nó, không cần stack trace.
      </p>,
      'core:@validate',
      'handler',
      'ErrValidation',
      log.warn('validation: qty phải >= 1 (nhận 0)'),
    );
  } else {
    step(
      {
        title: 'Service.PlaceOrder: lấy sản phẩm',
        note: (
          <p>
            Service chứa nghiệp vụ: lấy sản phẩm, tính tiền, tạo đơn <code>pending</code>, gọi thanh toán. Nó không biết HTTP; cùng hàm
            này có thể được gọi từ gRPC hay một consumer Kafka. Xem <a href="#/lesson/layered-architecture">Kiến trúc phân tầng</a>.
          </p>
        ),
        code: 'core:@svc,@getprod',
      },
      (s) => move(s, 'service', 'req', 'PlaceOrder()'),
    );
    step(
      {
        title: 'Repo chạy SELECT sản phẩm 42',
        note: (
          <p>
            <code>SELECT id, price, promo_id FROM products WHERE id = $1</code>. Repo là tầng duy nhất biết SQL và driver; lỗi của driver
            (<code>sql.ErrNoRows</code>, <code>EmptyResultDataAccessException</code>, mã SQLSTATE) nên dừng lại ở đây.
          </p>
        ),
        code: 'core:@dbsel',
      },
      (s) => move(s, 'repo', 'req', 'SELECT', ['repo', 'db']),
    );
    if (fault === 'notfound') {
      origin(
        'PostgreSQL trả 0 dòng',
        <p>
          Không có sản phẩm 42 (đã bị xoá khỏi catalog nhưng app cũ vẫn còn cache). Với DB đây không phải lỗi, chỉ là 0 dòng. Driver báo
          bằng <code>sql.ErrNoRows</code> (Go), <code>EmptyResultDataAccessException</code> (Spring), <code>rows.length === 0</code>{' '}
          (node-postgres), <code>null</code> (Dapper), <code>None</code> (sqlx <code>fetch_optional</code>).
        </p>,
        'core:@dbsel',
        'db',
        'no rows',
        log.warn('products id=42: 0 rows'),
      );
    } else {
      step(
        {
          title: fault === 'bug' ? 'Sản phẩm 42 có, nhưng promo_id = NULL' : 'Sản phẩm 42: 120.000đ, giảm 10%',
          note:
            fault === 'bug' ? (
              <p>
                Có sản phẩm, giá 120.000đ, nhưng chương trình khuyến mãi vừa kết thúc nên <code>promo_id</code> là NULL. Code tính tiền
                viết từ lúc sản phẩm nào cũng có promo, chưa ai nghĩ tới trường hợp này.
              </p>
            ) : (
              <p>
                Có sản phẩm, giá 120.000đ, promo giảm 10%. Service tính tổng 2 × 120.000 × 90% = <b>216.000đ</b>.
              </p>
            ),
          code: 'core:@getprod',
          log: log.app('products id=42 → 1 row'),
        },
        (s) => move(s, 'service', 'req', 'tính tiền'),
      );
      if (fault === 'bug') {
        origin(
          'Truy cập p.Promo.Percent khi Promo = null',
          <p>
            Go: <code>panic: runtime error: invalid memory address or nil pointer dereference</code>. Java:{' '}
            <code>NullPointerException</code>. C#: <code>NullReferenceException</code>. Node: <code>TypeError: Cannot read properties of
            null</code>. Rust: <code>.expect("promo")</code> panic. Đây là <b>bug</b>, không phải lỗi nghiệp vụ: không có status "đúng" nào
            ngoài 500, và cần sửa code chứ không phải sửa input.
          </p>,
          'core:@total',
          'service',
          'panic / NPE',
          log.warn('nil pointer dereference: p.Promo'),
        );
      } else {
        step(
          {
            title: 'Repo INSERT đơn pending',
            note: (
              <p>
                <code>INSERT INTO orders(idem_key, product_id, qty, total, status) VALUES ('K-881', 42, 2, 216000, 'pending')</code>. Cột{' '}
                <code>idem_key</code> có ràng buộc UNIQUE để cùng một lần bấm "Đặt hàng" không tạo hai đơn.
              </p>
            ),
            code: 'core:@insert',
          },
          (s) => move(s, 'repo', 'req', 'INSERT', ['repo', 'db']),
        );
        if (fault === 'conflict') {
          origin(
            'PostgreSQL: vi phạm UNIQUE (23505)',
            <p>
              App mobile mất sóng, tự gửi lại request với cùng <code>Idempotency-Key</code> trong khi request đầu đã tạo đơn. Postgres từ
              chối: <code>duplicate key value violates unique constraint "orders_idem_key_key"</code>, SQLSTATE <b>23505</b>.
            </p>,
            'core:@insert',
            'db',
            'SQLSTATE 23505',
            log.warn('ERROR 23505 unique_violation orders_idem_key_key'),
          );
        } else {
          step(
            {
              title: 'Đơn 9001 đã tạo, gọi Payment API',
              note: (
                <p>
                  Đơn 9001 ở trạng thái <code>pending</code>. Service gọi <code>POST /charges</code> của cổng thanh toán, client HTTP đặt
                  timeout 2 giây (không đặt thì có thể treo vô hạn, xem <a href="#/lesson/cancellation-deadline">Huỷ & deadline</a>).
                </p>
              ),
              code: 'core:@charge',
              log: log.app('order 9001 pending'),
            },
            (s) => move(s, 'service', 'req', 'charge 9001'),
          );
          origin(
            'Payment không trả lời trong 2 giây',
            <p>
              Cổng thanh toán đang quá tải. Sau 2 giây client HTTP bỏ cuộc: <code>context deadline exceeded</code> /{' '}
              <code>ResourceAccessException</code> / <code>TaskCanceledException</code> / <code>TimeoutError</code>. Lưu ý: timeout nghĩa
              là <b>không biết</b>, chứ không phải "chưa trừ tiền". Có thể bên kia đã trừ xong mà response chưa kịp về.
            </p>,
            'core:@upstream',
            'pay',
            'timeout 2s',
            log.warn('POST /charges: timeout after 2000ms'),
          );
        }
      }
    }
  }

  /* ----- Lỗi đi ngược lên ----- */
  const hops = F.hops;

  if (style === 'wrap') {
    let msg = F.root;
    for (const h of hops) {
      if (h === 'repo') {
        msg = fault === 'notfound' ? 'get product 42: not found' : `insert order K-881: conflict: ${F.root}`;
        const m = msg;
        step(
          {
            title: fault === 'notfound' ? 'Repo dịch "0 dòng" thành ErrNotFound' : 'Repo dịch 23505 thành ErrConflict',
            note:
              fault === 'notfound' ? (
                <p>
                  Repo đổi chi tiết của driver thành <b>lỗi domain</b> <code>NotFound</code> kèm ngữ cảnh "get product 42". Tầng trên không
                  cần biết đang dùng JDBC hay pgx. Đổi DB sau này thì service không phải sửa.
                </p>
              ) : (
                <p>
                  Repo kiểm tra <b>mã SQLSTATE 23505</b> (hoặc <code>DuplicateKeyException</code>, <code>is_unique_violation()</code>), không
                  so chuỗi message vì message đổi theo phiên bản và ngôn ngữ của Postgres. Lỗi mới thuộc nhóm <b>Conflict</b>, nhưng vẫn
                  giữ lỗi gốc (<code>%w</code> thứ hai / cause / <code>#[source]</code>) để log còn thấy tên constraint.
                </p>
              ),
            code: fault === 'notfound' ? 'core:@notfound' : 'core:@conflict',
            log: log.app(m),
          },
          (s) => {
            move(s, 'repo', 'err', fault === 'notfound' ? 'ErrNotFound' : 'ErrConflict');
            s.marks.repo = { text: 'dịch lỗi', tone: 'app' };
            s.chain.push({ layer: 'Repo', msg: m, keep: true });
          },
        );
      } else if (h === 'service') {
        if (fault === 'bug') {
          step(
            {
              title: 'Panic / exception bay thẳng qua Service',
              note: (
                <p>
                  Không ai bắt NPE ở giữa, và đó là <b>đúng</b>: tầng giữa không có cách nào sửa một bug. Exception unwind qua các frame;
                  panic của Go chạy các <code>defer</code> trên đường đi. Thứ duy nhất cần là một lưới an toàn ở rìa để request này trả 500
                  và server không chết cùng nó.
                </p>
              ),
              code: 'core:@total',
            },
            (s) => move(s, 'service', 'err', 'panic / NPE'),
          );
        } else {
          msg = fault === 'upstream' ? `place order 9001: charge: upstream unavailable: ${F.root}` : `place order: ${msg}`;
          const m = msg;
          step(
            {
              title: fault === 'upstream' ? 'Service ghi nhận và bọc lỗi Payment' : 'Service bọc thêm ngữ cảnh',
              note:
                fault === 'upstream' ? (
                  <>
                    <p>
                      Service đánh dấu đơn 9001 là <code>payment_unknown</code> (không phải <code>failed</code>, vì có thể đã trừ tiền) để
                      job đối soát hỏi lại cổng thanh toán bằng idempotency key. Rồi bọc lỗi: nhóm <b>Upstream</b> + mã đơn + lỗi gốc.
                    </p>
                    <p className="muted">
                      Lệnh đánh dấu dùng context không bị huỷ theo request (Go: <code>context.WithoutCancel</code>), nếu không nó cũng chết
                      theo timeout.
                    </p>
                  </>
                ) : (
                  <p>
                    Go: <code>fmt.Errorf("place order: %w", err)</code>. <code>%w</code> giữ lỗi bên trong, nên <code>errors.Is(err,
                    ErrNotFound)</code> vẫn đúng ở rìa; dùng <code>%v</code> là mất. Rust: <code>?</code> giữ nguyên enum. Java/C#/Node: không
                    cần catch, stack trace đã ghi đường đi; chỉ bọc khi có thêm thông tin nghiệp vụ.
                  </p>
                ),
              code: fault === 'upstream' ? 'core:@cleanup,@wrap' : fault === 'notfound' ? 'core:@wrapget' : 'core:@wrapins',
              log: log.app(m),
            },
            (s) => {
              move(s, 'service', 'err', 'bọc ngữ cảnh');
              s.marks.service = { text: '+ ngữ cảnh', tone: 'app' };
              s.chain.push({ layer: 'Service', msg: m, keep: true });
            },
          );
        }
      } else {
        // handler
        step(
          {
            title: fault === 'validation' ? 'Handler trả lỗi lên, không tự viết 400' : 'Handler trả lỗi lên nguyên vẹn',
            note:
              fault === 'validation' ? (
                <p>
                  Handler có thể tự ghi 400, nhưng mỗi handler sẽ tự chế một kiểu body. Trả lỗi lên rìa thì mọi endpoint có cùng định dạng
                  (<code>code</code>, <code>message</code>, <code>request_id</code>), giống RFC 9457 Problem Details.
                </p>
              ) : (
                <p>
                  <code>if err != nil {'{'} return err {'}'}</code>, không try/catch, không log. Handler không có thêm thông tin gì hữu ích;
                  log ở đây chỉ tạo thêm một dòng trùng.
                </p>
              ),
            code: fault === 'validation' ? 'core:@validate' : 'core:@passup',
          },
          (s) => move(s, 'handler', 'err', fault === 'bug' ? 'panic / NPE' : 'return err'),
        );
      }
    }
    step(
      {
        title: `Rìa phân loại → ${F.status} ${F.statusText}`,
        note:
          fault === 'bug' ? (
            <p>
              <code>recover()</code> trong middleware (Go), <code>@ExceptionHandler(Exception.class)</code> (Spring), nhánh{' '}
              <code>_ =&gt; 500</code> (C#), error middleware (Express), <code>CatchPanicLayer</code> (axum) bắt lỗi không thuộc nhóm nào. Kết
              quả: <b>500</b>. Một request hỏng, các request khác vẫn chạy.
            </p>
          ) : (
            <p>
              Rìa đi dọc chuỗi lỗi: <code>errors.Is</code> (Go), <code>instanceof AppError</code> + <code>kind</code> (Node),{' '}
              <code>@ExceptionHandler</code> (Spring), pattern <code>switch</code> (C#), <code>match</code> enum (Rust). Tìm thấy nhóm{' '}
              <b>{F.code}</b> → <b>{F.status}</b>. Bảng map nằm ở <b>một chỗ</b>, thêm loại lỗi mới chỉ sửa một file.
            </p>
          ),
        code: fault === 'bug' ? 'edge:@panic' : 'edge:@classify,@map',
      },
      (s) => {
        move(s, 'mw', 'err', `→ ${F.status}`);
        s.marks.mw = { text: fault === 'bug' ? 'recover → 500' : `map → ${F.status}`, tone: F.status >= 500 ? 'danger' : 'kernel' };
      },
    );
    const line =
      fault === 'bug'
        ? `ERROR panic req_id=${REQ_ID} err="${F.root}" stack=service.go:14…`
        : `${F.status >= 500 ? 'ERROR' : 'WARN'} req_id=${REQ_ID} status=${F.status} err="${msg}"`;
    step(
      {
        title: 'Log đúng một lần, đủ ngữ cảnh',
        note: (
          <>
            <p>
              Một dòng duy nhất, có <code>req_id</code>, status và <b>toàn bộ chuỗi lỗi</b> từ ngoài vào trong. Đọc từ trái sang phải là thấy
              đường đi: {fault === 'bug' ? 'service.go dòng 14, p.Promo nil' : msg}.
            </p>
            <p className="muted">
              4xx ghi mức WARN (lỗi của người gọi, nhiều là bình thường); 5xx ghi ERROR kèm stack để Sentry/alert bắt.
            </p>
          </>
        ),
        code: fault === 'bug' ? 'edge:@panic' : 'edge:@logonce',
        log: F.status >= 500 ? log.warn(line) : log.app(line),
      },
      (s) => {
        s.logs.push({ layer: 'Middleware', text: line });
        s.logsPer.mw = 1;
      },
    );
  } else if (style === 'logall') {
    const rows = logallChain(fault);
    rows.forEach((row, i) => {
      const lg = `ERROR ${row.msg}`;
      step(
        {
          title: `${NAME[row.layer]} log rồi ném lỗi mới`,
          note:
            i === 0 ? (
              <p>
                {NAME[row.layer]} bắt lỗi, ghi <code>log.error</code>, rồi ném/trả một lỗi <b>mới</b> chỉ chứa chuỗi:{' '}
                <code>"{opOf(row.layer, fault)} failed: " + message</code>. Ngữ cảnh có thêm, nhưng <b>loại lỗi</b> và <b>lỗi gốc</b> đã mất:
                không còn <code>errors.Is</code>, không còn <code>cause</code>.
              </p>
            ) : (
              <p>
                {NAME[row.layer]} lặp lại đúng thói quen đó: thêm một dòng log ERROR nữa cho <b>cùng một sự cố</b>, rồi ném tiếp. Mỗi tầng
                đều nghĩ "log cho chắc". Trong log giờ đã có {i + 1} dòng ERROR, và người đọc không biết đó là 1 lỗi hay {i + 1} lỗi.
              </p>
            ),
          code: 'anti:@logthrow',
          log: log.warn(lg),
        },
        (s) => {
          move(s, row.layer, 'err', `log #${i + 1}`);
          s.marks[row.layer] = { text: 'log + ném', tone: 'danger' };
          s.logsPer[row.layer] = 1;
          s.logs.push({ layer: NAME[row.layer], text: lg });
          s.chain.push({ layer: NAME[row.layer], msg: row.msg, keep: false });
        },
      );
    });
    const last = rows[rows.length - 1].msg;
    step(
      {
        title: 'Rìa log thêm lần nữa',
        note: (
          <p>
            Error handler ở rìa cũng log, thành <b>{rows.length + 1} dòng</b> cho một request. Nhân với 300 request lỗi mỗi phút lúc sự cố,
            log tăng gấp {rows.length + 1}, chi phí lưu log tăng theo, và dashboard "số lỗi" đếm sai {rows.length + 1} lần.
          </p>
        ),
        code: 'anti:@strcmp',
        log: log.warn(`ERROR unhandled: ${last}`),
      },
      (s) => {
        move(s, 'mw', 'err', `log #${rows.length + 1}`);
        s.logsPer.mw = 1;
        s.logs.push({ layer: 'Middleware', text: `ERROR unhandled: ${last}` });
      },
    );
    step(
      {
        title: 'So chuỗi "not found" trượt → 500',
        note: (
          <>
            <p>
              Rìa chỉ có một cách nhận diện: <code>err.Error() == "not found"</code>. Nhưng message giờ là "{last}", nên phép so trượt.{' '}
              {fault === 'validation' || fault === 'notfound' || fault === 'conflict' || fault === 'upstream' ? (
                <>
                  Lẽ ra là <b>{F.status}</b>, giờ thành <b>500</b>.
                </>
              ) : (
                <>Lần này 500 là đúng, nhưng chỉ do may mắn.</>
              )}
            </p>
            <p className="muted">
              So chuỗi gãy mỗi khi ai đó sửa câu chữ, thêm ngữ cảnh, hoặc thư viện đổi message. Loại lỗi phải là kiểu dữ liệu (sentinel, class,
              enum), không phải văn bản.
            </p>
          </>
        ),
        code: 'anti:@strcmp,@leak',
      },
      (s) => {
        s.marks.mw = { text: 'strcmp → 500', tone: 'danger' };
      },
    );
  } else {
    // swallow
    const sw = hops[0];
    const C = SWALLOW[fault];
    step(
      {
        title: `${NAME[sw]} nuốt lỗi`,
        note: (
          <>
            <p>
              {sw === 'handler'
                ? 'Handler gọi validate nhưng bỏ qua kết quả lỗi'
                : sw === 'repo'
                  ? `Repo bọc truy vấn trong try/catch rỗng và trả về ${fault === 'conflict' ? 'Order{id: 0}' : 'Product rỗng'}`
                  : fault === 'upstream'
                    ? 'Service bọc lời gọi Payment trong try/catch rỗng'
                    : 'Service có catch-all "cho an toàn", trả về Order rỗng'}
              . Lỗi <b>biến mất</b>: không log, không loại lỗi, không lỗi gốc. Code phía sau tiếp tục như thể mọi thứ ổn.
            </p>
            <p className="muted">
              Go: <code>if err != nil {'{'} return x, nil {'}'}</code> hoặc <code>_ = err</code>. Java/C#: <code>catch (Exception e) {'{}'}</code>.
              Node: <code>catch {'{}'}</code>. Rust: <code>.unwrap_or_default()</code>, <code>.ok()</code>.
            </p>
          </>
        ),
        code: 'anti:@swallow',
      },
      (s) => {
        move(s, sw, 'lost', '(mất lỗi)');
        s.marks[sw] = { text: 'nuốt lỗi', tone: 'danger' };
        s.chain = [
          ...s.chain,
          { layer: NAME[sw], msg: '(lỗi bị nuốt, không còn dấu vết)', keep: false },
        ];
      },
    );
    const cq = C.consequence;
    const cqNote: Record<Fault, ReactNode> = {
      validation: (
        <p>
          Đơn <code>qty = 0, total = 0</code> được INSERT, Payment được gọi với số tiền 0đ. Kho nhận một đơn "ma". Dữ liệu sai đã nằm trong
          DB và sẽ đi tiếp vào báo cáo doanh thu, vào email xác nhận.
        </p>
      ),
      notfound: (
        <p>
          Service đọc <code>p.Promo.Percent</code> của Product rỗng → nil pointer / NPE. Lỗi <b>mới</b> này không liên quan gì tới nguyên
          nhân thật (sản phẩm không tồn tại). Người debug sẽ đi tìm "vì sao Promo nil" thay vì "vì sao app gửi id sản phẩm đã xoá".
        </p>
      ),
      conflict: (
        <p>
          Service nhận <code>Order{'{'}id: 0{'}'}</code> và gọi Payment trừ 216.000đ cho đơn 0. Request đầu tiên đã trừ tiền rồi. Khách bị{' '}
          <b>trừ tiền hai lần</b>: đúng thứ Idempotency-Key sinh ra để ngăn.
        </p>
      ),
      upstream: (
        <p>
          Không có lỗi nên service đánh dấu đơn 9001 là <code>paid</code>. Kho đóng gói, giao hàng. Nếu Payment thật ra chưa trừ tiền thì công
          ty giao hàng miễn phí; nếu đã trừ thì may mắn. Không ai biết là trường hợp nào.
        </p>
      ),
      bug: (
        <p>
          Catch-all trả về <code>Order</code> rỗng, handler vẫn ghi <b>201 Created</b> với <code>id = 0, total = 0</code>. Bug vẫn nằm đó, mọi
          sản phẩm hết khuyến mãi đều "đặt được" nhưng không có đơn thật.
        </p>
      ),
    };
    step(
      {
        title: cq.title,
        note: cqNote[fault],
        code: fault === 'notfound' ? 'core:@total' : fault === 'conflict' ? 'core:@charge' : fault === 'upstream' ? 'core:@charge' : 'core:@svc',
        log: cq.tok === 'err' ? log.warn('panic: nil pointer dereference') : log.app(cq.text),
      },
      (s) => {
        const hot: L[] = cq.at === 'db' ? ['repo', 'db'] : cq.at === 'pay' ? ['service', 'pay'] : [cq.at];
        move(s, cq.at, cq.tok, cq.text, hot);
        if (cq.tok === 'err') s.chain.push({ layer: NAME[cq.at], msg: 'nil pointer dereference (lỗi mới, khác nguyên nhân)', keep: false });
      },
    );
    if (fault === 'notfound') {
      const line = `ERROR panic req_id=${REQ_ID} err="nil pointer dereference" stack=service.go:14…`;
      step(
        {
          title: 'Rìa bắt panic → 500, log sai hướng',
          note: (
            <p>
              Lưới an toàn ở rìa bắt được panic và trả 500. Dòng log duy nhất nói "nil pointer ở service.go:14". Không có chữ "product 42",
              không có "not found". Lẽ ra là 404 kèm câu "sản phẩm không tồn tại" để app tự xoá khỏi giỏ hàng.
            </p>
          ),
          code: 'edge:@panic',
          log: log.warn(line),
        },
        (s) => {
          move(s, 'mw', 'err', '→ 500');
          s.marks.mw = { text: 'recover → 500', tone: 'danger' };
          s.logsPer.mw = 1;
          s.logs.push({ layer: 'Middleware', text: line });
        },
      );
    } else {
      step(
        {
          title: 'Rìa không thấy lỗi nào',
          note: (
            <p>
              Handler trả kết quả bình thường nên middleware không có gì để map, không có gì để log. Với hệ thống, request này{' '}
              <b>thành công</b>.
            </p>
          ),
          code: 'edge:@call',
        },
        (s) => {
          move(s, 'mw', 'ok', `${C.status} ${C.text}`);
          s.marks.mw = { text: 'không lỗi?', tone: 'muted' };
        },
      );
    }
  }

  /* ----- Phần chung: response, log, quan sát ----- */
  step(
    {
      title: `Client nhận ${out.status} ${out.text}`,
      note: (
        <>
          <p>
            Body: <code>{out.body}</code>
          </p>
          {style === 'wrap' ? (
            <p>
              Có <code>code</code> ổn định để app rẽ nhánh (không phải parse câu chữ), <code>message</code> an toàn để hiển thị, và{' '}
              <code>request_id</code> để khách gửi cho bộ phận hỗ trợ.
            </p>
          ) : style === 'logall' ? (
            <p>
              Status sai ({fault === 'bug' ? 'trùng hợp đúng' : `lẽ ra ${F.status}`}) và body là chuỗi lỗi nội bộ nguyên văn. App không có{' '}
              <code>code</code> để rẽ nhánh nên chỉ hiện được "Có lỗi xảy ra".
            </p>
          ) : out.status === 201 ? (
            <p>
              Khách thấy "Đặt hàng thành công". Mọi thứ trông bình thường, và đó là phần đáng sợ nhất.
            </p>
          ) : (
            <p>500 cho một lỗi thực ra là của người gọi: app không biết nên xoá sản phẩm khỏi giỏ hay thử lại.</p>
          )}
        </>
      ),
      code: style === 'wrap' ? 'edge:@hide' : style === 'logall' ? 'anti:@leak' : 'core:@handler',
      log: out.status >= 400 ? log.warn(`HTTP ${out.status} ${out.text}`) : log.ok(`HTTP ${out.status} ${out.text}`),
    },
    (s) => {
      move(s, 'client', 'resp', `HTTP ${out.status}`, ['client', 'mw']);
      s.resp = { status: out.status, text: out.text, body: out.body };
      s.marks.client = { text: `HTTP ${out.status}`, tone: out.status >= 500 ? 'danger' : out.status >= 400 ? 'kernel' : 'ok' };
    },
  );

  step({
    title: 'Body cho client, chi tiết cho log',
    note:
      style === 'logall' ? (
        <p>
          Body vừa lộ {fault === 'conflict' ? 'tên constraint và bảng orders' : fault === 'bug' ? 'tên field và kiểu exception' : 'chi tiết nội bộ'}{' '}
          ra ngoài. Với lỗi SQL, có khi lộ cả câu truy vấn và tên cột; với <code>e.toString()</code> hay trang lỗi mặc định là cả stack
          trace, phiên bản framework. Kẻ tấn công dùng chúng để dò schema. Nguyên tắc: <b>client nhận code + câu công khai, log nhận mọi chi
          tiết</b>, nối với nhau bằng <code>request_id</code>.
        </p>
      ) : style === 'wrap' ? (
        <p>
          Client chỉ thấy <code>{F.code}</code> và một câu viết cho người dùng. Tên bảng, constraint, câu SQL, stack trace nằm trong log; hai
          bên nối nhau bằng <code>request_id = {REQ_ID}</code>. Với 5xx, message luôn là câu chung chung, vì nội dung lỗi bug có thể chứa bất
          kỳ thứ gì.
        </p>
      ) : (
        <p>
          Nuốt lỗi thì không có gì để lộ, nhưng cũng không có gì để tra. Khách giữ <code>request_id</code>, support tra log: không thấy gì
          {fault === 'notfound' ? ' ngoài một dòng nil pointer sai hướng' : ''}.
        </p>
      ),
    code: style === 'wrap' ? 'edge:@hide' : style === 'logall' ? 'anti:@leak' : 'anti:@swallow',
  });

  step({
    title: `Log server: ${out.logs} dòng cho request ${REQ_ID}`,
    note: (
      <>
        <p>
          Tra theo request id: <code>grep {REQ_ID} app.log</code>, hoặc Loki <code>{`{app="orders"} |= "${REQ_ID}"`}</code>, hoặc Kibana{' '}
          <code>req_id:{REQ_ID}</code>.
        </p>
        <p>
          {style === 'wrap'
            ? 'Một dòng, đủ chuỗi lỗi từ rìa tới gốc. Người trực đọc là biết bắt đầu từ đâu.'
            : style === 'logall'
              ? `${out.logs} dòng ERROR cho một sự cố, mỗi dòng một phiên bản message. Không dòng nào còn loại lỗi; muốn biết lỗi gốc phải đọc dòng sâu nhất và hy vọng nó còn đủ chi tiết.`
              : out.logs === 0
                ? 'Không có dòng nào. Lỗi này không tồn tại trong mắt hệ thống.'
                : 'Một dòng, nhưng nói về hậu quả (nil pointer) chứ không phải nguyên nhân.'}
        </p>
      </>
    ),
    code: style === 'wrap' ? 'edge:@logonce' : style === 'logall' ? 'anti:@logthrow' : 'anti:@swallow',
  });

  step({
    title: 'Dashboard nhìn thấy gì?',
    note:
      style === 'wrap' ? (
        <p>
          Metric <code>http_requests_total{`{route="/orders",status="${F.status}"}`}</code> tăng đúng ô. Alert đặt trên tỉ lệ 5xx (ví dụ &gt; 1%
          trong 5 phút) chỉ kêu khi lỗi là của mình: {F.status >= 500 ? 'lần này có, và đúng.' : `${F.status} không làm ai bị đánh thức.`}{' '}
          Có thể thêm label <code>error_code</code> để biết lỗi nào tăng.
        </p>
      ) : style === 'logall' ? (
        <p>
          Mọi lỗi đều là 500: khách nhập sai, sản phẩm đã xoá, double submit, Payment chậm, bug thật. Alert 5xx kêu cả đêm vì lỗi của người
          dùng, on-call quen dần và tắt thông báo. Đến hôm có bug thật thì không ai nhìn.
        </p>
      ) : (
        <p>
          {out.status === 201
            ? 'Tỉ lệ lỗi 0%, p99 đẹp, mọi thứ xanh. Monitoring dựa trên status và log không thể bắt được lỗi đã bị nuốt.'
            : 'Thấy 500 tăng, nhưng stack trace trỏ vào chỗ tính tiền. Team mất cả buổi để lần ngược về nguyên nhân thật.'}
        </p>
      ),
  });

  if (style === 'swallow') {
    step({
      title: 'Ai phát hiện ra?',
      note: (
        <p>
          {fault === 'conflict'
            ? 'Khách gọi tổng đài vì bị trừ tiền hai lần. Kế toán đối soát cuối tháng thấy lệch. Lúc đó đã có hàng trăm ca.'
            : fault === 'upstream'
              ? 'Đối soát với cổng thanh toán cuối ngày: có đơn paid nhưng không có giao dịch tương ứng. Đã giao hàng.'
              : fault === 'validation'
                ? 'Bộ phận kho thắc mắc vì sao có đơn số lượng 0. Lần ngược lại mới thấy dòng `_ = validate(in)`.'
                : fault === 'bug'
                  ? 'Khách phàn nàn đặt hàng "thành công" mà không thấy đơn. Mất vài ngày mới tái hiện được.'
                  : 'Người trực sửa chỗ nil pointer bằng một if, lỗi im đi, còn app vẫn gửi id sản phẩm đã xoá.'}{' '}
          Bài học: nếu thật sự định bỏ qua một lỗi, phải ghi rõ vì sao bằng comment và ít nhất đếm nó bằng metric.
        </p>
      ),
      code: 'anti:@swallow',
    });
  }

  const react: Record<number, string> = {
    400: 'App hiện lỗi ngay dưới ô số lượng, không retry: gửi lại y nguyên vẫn sai.',
    404: 'App xoá sản phẩm khỏi giỏ và báo "sản phẩm không còn bán". Không retry.',
    409: 'App hiểu request trước đã thành công: GET /orders?idem_key=K-881 lấy đơn cũ và hiển thị. Không tạo đơn mới.',
    503: 'App retry có backoff với CÙNG Idempotency-Key (theo Retry-After), nên không tạo đơn trùng. Xem retry-backoff.',
    500: 'App không tự retry POST một cách mù quáng; hiện thông báo kèm mã tra cứu. On-call nhận alert nếu tỉ lệ 5xx tăng.',
    201: 'App chuyển sang màn "Đặt hàng thành công". Không có gì để phản ứng, vì lỗi đã bị giấu.',
  };
  step({
    title: 'Client phản ứng theo status',
    note: (
      <>
        <p>{react[out.status]}</p>
        {style !== 'wrap' && (
          <p className="muted">
            Với cách đúng, lỗi này là <b>{F.status}</b>: {react[F.status]}
          </p>
        )}
        <p className="muted">
          Status là hợp đồng với client: SDK, gateway, <a href="#/lesson/retry-backoff">retry</a> và{' '}
          <a href="#/lesson/circuit-breaker">circuit breaker</a> đều đọc nó để quyết định có thử lại không.
        </p>
      </>
    ),
  });

  step(
    {
      title: 'So sánh ba cách cho cùng lỗi này',
      note: (
        <p>
          Bảng bên phải chạy lại kịch bản "{F.label}" với cả ba cách. Chỉ cách bọc + map ở rìa cho đúng status, đúng một dòng log và giữ
          được lỗi gốc. Hai cách còn lại sai ở những chỗ khác nhau: log khắp nơi thì ồn và sai status; nuốt lỗi thì im lặng và sai dữ liệu.
        </p>
      ),
    },
    (s) => {
      s.panel = 'compare';
      s.hot = [];
    },
  );

  step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          <b>Tạo</b> lỗi có loại ở nơi phát sinh, <b>dịch</b> lỗi kỹ thuật sang lỗi domain ở repo, <b>bọc</b> thêm ngữ cảnh mà vẫn giữ lỗi
          gốc, <b>trả lên</b> không log, rồi <b>một chỗ ở rìa</b> map sang HTTP và log đúng một lần kèm request id. Bug để bay lên lưới an
          toàn 500.
        </p>
        <p>
          Thử đổi <b>Lỗi xảy ra ở đâu</b> để xem status của từng nhóm, và <b>Cách xử lý</b> để xem cùng một lỗi biến thành 500 ồn ào hay
          201 im lặng thế nào.
        </p>
      </>
    ),
    code: 'edge:@classify,@logonce',
    log: log.ok(`kết quả: ${out.status}, ${out.logs} dòng log`),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const POS: Record<L, { x: number; y: number; w: number; h: number }> = {
  client: { x: 20, y: 55, w: 110, h: 150 },
  mw: { x: 150, y: 55, w: 150, h: 150 },
  handler: { x: 320, y: 55, w: 130, h: 150 },
  service: { x: 470, y: 55, w: 140, h: 150 },
  repo: { x: 630, y: 55, w: 140, h: 100 },
  db: { x: 790, y: 55, w: 150, h: 80 },
  pay: { x: 790, y: 150, w: 150, h: 60 },
};
const SUB: Partial<Record<L, string>> = {
  client: 'app mobile',
  mw: 'rìa: lỗi → HTTP',
  handler: 'HTTP, validate',
  service: 'nghiệp vụ',
  repo: 'SQL, driver',
};
const LANE = 240;
const TOK_TONE: Record<Tok, Tone> = { req: 'app', err: 'danger', ok: 'ok', lost: 'muted', resp: 'net' };

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const fault: Fault = FAULTS.includes(inputs.fault as Fault) ? (inputs.fault as Fault) : 'notfound';
  const style: Style = STYLES.includes(inputs.style as Style) ? (inputs.style as Style) : 'wrap';
  const cx = (l: L) => POS[l].x + POS[l].w / 2;
  const tokW = textWidth(s.tokText) + 18;
  const tokX = Math.min(950 - tokW / 2, Math.max(10 + tokW / 2, cx(s.at)));
  const order: L[] = ['client', 'mw', 'handler', 'service', 'repo', 'db', 'pay'];

  return (
    <Stage label="Lỗi đi qua các tầng của API đặt hàng">
      <Label x={20} y={32} size={17} weight={700}>
        {FAULT[fault].label} · {STYLE_LABEL[style]}
      </Label>
      <Label x={940} y={32} size={13} anchor="end" mono tone="muted">
        req_id={REQ_ID}
      </Label>

      {order.map((l) => {
        const p = POS[l];
        const small = l === 'db' || l === 'pay';
        const mark = s.marks[l];
        const n = s.logsPer[l] ?? 0;
        const tone: Tone = l === 'db' || l === 'pay' ? 'hw' : l === 'client' ? 'net' : l === 'mw' ? 'kernel' : 'app';
        const markY = l === 'pay' ? 30 : small ? 34 : 50;
        const logY = small ? 56 : l === 'repo' ? 76 : 78;
        return (
          <Box key={l} x={p.x} y={p.y} w={p.w} h={p.h} title={NAME[l]} sub={small ? undefined : SUB[l]} tone={tone} active={s.hot.includes(l)}>
            {mark && <Pill x={12} y={markY} text={mark.text} tone={mark.tone} solid={mark.tone === 'danger'} />}
            {n > 0 && <Pill x={12} y={logY} text={`log ×${n}`} tone="dns" />}
          </Box>
        );
      })}

      <Wire from={[131, 100]} to={[149, 100]} arrow="end" tone="muted" />
      <Wire from={[301, 100]} to={[319, 100]} arrow="end" tone="muted" />
      <Wire from={[451, 100]} to={[469, 100]} arrow="end" tone="muted" />
      <Wire from={[611, 100]} to={[629, 100]} arrow="end" tone="muted" />
      <Wire from={[771, 95]} to={[789, 95]} arrow="end" tone="muted" />
      <Wire from={[611, 185]} to={[789, 185]} arrow="end" tone="muted" dashed />

      <line x1={40} x2={920} y1={LANE} y2={LANE} style={{ stroke: 'var(--line-2)', strokeDasharray: '3 6' }} />

      <Mover key="tok" x={tokX} y={LANE}>
        <g className={`tone-${TOK_TONE[s.tok]}`}>
          <rect
            x={-tokW / 2}
            y={-12}
            width={tokW}
            height={24}
            rx={12}
            style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 2, strokeDasharray: s.tok === 'lost' ? '4 3' : undefined }}
          />
          <text x={0} y={4} textAnchor="middle" fontSize={11} className="mono">
            {s.tokText}
          </text>
        </g>
      </Mover>

      <Html x={20} y={262} w={470} h={166}>
        <div style={{ fontSize: 12 }}>
          <MiniTable
            title="Chuỗi lỗi đang được mang lên"
            tone="danger"
            head={['Tầng', 'Lỗi ở tầng này', 'Gốc']}
            rows={s.chain.map((c) => [c.layer === 'PostgreSQL' ? 'DB' : c.layer, c.msg.length > 42 ? c.msg.slice(0, 41) + '…' : c.msg, c.keep === null ? '·' : c.keep ? '✓' : '✗'])}
            highlight={s.chain.length ? [s.chain.length - 1] : []}
            empty="(chưa có lỗi)"
          />
        </div>
      </Html>

      <Html x={20} y={432} w={470} h={102}>
        <div className={`minitable tone-${s.resp ? (s.resp.status >= 500 ? 'danger' : s.resp.status >= 400 ? 'kernel' : 'ok') : 'muted'}`} style={{ padding: '4px 10px' }}>
          <div style={{ fontSize: 15 }}>Response gửi client</div>
          {s.resp ? (
            <>
              <div className="mono" style={{ fontSize: 13, fontWeight: 700 }}>
                HTTP {s.resp.status} {s.resp.text}
              </div>
              <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)', overflowWrap: 'anywhere' }}>
                {s.resp.body}
              </div>
            </>
          ) : (
            <div style={{ color: 'var(--muted)', fontStyle: 'italic', fontSize: 13 }}>(chưa có)</div>
          )}
        </div>
      </Html>

      <Html x={505} y={264} w={435} h={268}>
        {s.panel === 'compare' ? (
          <MiniTable
            title={`Cùng lỗi "${FAULT[fault].label}", ba cách xử lý`}
            tone="app"
            head={['Cách', 'Status', 'Log', 'Lỗi gốc']}
            rows={STYLES.map((st) => {
              const o = outcome(fault, st);
              return [STYLE_LABEL[st], String(o.status), `${o.logs} dòng`, o.root];
            })}
            highlight={[STYLES.indexOf(style)]}
          />
        ) : (
          <div style={{ fontSize: 11.5 }}>
            <MiniTable
              title={`Log server (${s.logs.length} dòng cho 1 request)`}
              tone="dns"
              head={['Tầng', 'Dòng log']}
              rows={s.logs.map((l) => [<span key="l" style={{ whiteSpace: 'nowrap' }}>{l.layer}</span>, l.text.length > 62 ? l.text.slice(0, 61) + '…' : l.text])}
              highlight={s.logs.length ? [s.logs.length - 1] : []}
              empty="(không có dòng nào)"
            />
          </div>
        )}
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần xử lý lỗi có chủ đích?</h2>
      <p>
        Code backend thật dành phần lớn số dòng cho đường lỗi: DB không có dòng, trùng khoá, đối tác timeout, input sai, và bug. Xử lý tuỳ
        hứng thì cùng một sự cố có thể thành 500 ồn ào (đánh thức on-call vì khách nhập sai), hoặc tệ hơn, thành 201 im lặng (khách bị trừ
        tiền hai lần mà không ai biết). Mục tiêu của bài: mỗi lỗi có <b>loại</b>, có <b>ngữ cảnh</b>, giữ <b>lỗi gốc</b>, được map sang
        HTTP <b>ở một chỗ</b> và log <b>đúng một lần</b>.
      </p>

      <h2>Cách hoạt động</h2>
      <h3>Exception và error value</h3>
      <p>
        Java, C#, Node ném exception: runtime tháo từng frame của <a href="#/lesson/call-stack">call stack</a> cho tới khi gặp{' '}
        <code>catch</code>. Go và Rust trả lỗi như một giá trị: <code>(T, error)</code>, <code>Result&lt;T, E&gt;</code> với <code>?</code>.
        Exception gọn hơn ở tầng giữa nhưng dễ quên; error value dài hơn nhưng mọi điểm có thể lỗi đều hiện ra trong code. Trong code async,
        lỗi của <code>await</code> cũng được ném ra như hàm đồng bộ, xem <a href="#/lesson/async-await">Async/await</a>.
      </p>
      <h3>Bốn việc, bốn chỗ</h3>
      <ol>
        <li>
          <b>Tạo</b> lỗi có loại ở nơi phát hiện: sentinel <code>ErrNotFound</code>, class <code>AppException(kind)</code>, enum{' '}
          <code>AppError::NotFound</code>.
        </li>
        <li>
          <b>Dịch</b> lỗi kỹ thuật sang lỗi domain ở ranh giới: repo đổi <code>sql.ErrNoRows</code> / SQLSTATE 23505 thành NotFound /
          Conflict. Theo <a href="#/lesson/layered-architecture">kiến trúc phân tầng</a>, service không biết driver.
        </li>
        <li>
          <b>Bọc</b> thêm ngữ cảnh mà không mất lỗi gốc: Go <code>%w</code> (không phải <code>%v</code>), Java/C#/Node truyền{' '}
          <code>cause</code>/<code>inner</code>, Rust <code>#[source]</code> hoặc <code>anyhow::Context</code>.
        </li>
        <li>
          <b>Map + log</b> ở rìa: một middleware duy nhất đổi loại lỗi thành status, ghi một dòng log có request id, trả body an toàn.
        </li>
      </ol>

      <h2>Bảng phân loại</h2>
      <table>
        <thead>
          <tr>
            <th>Nhóm</th>
            <th>Ví dụ</th>
            <th>HTTP</th>
            <th>Client nên</th>
            <th>Log</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Validation</td>
            <td>qty = 0, email sai định dạng</td>
            <td>400 / 422</td>
            <td>sửa input, không retry</td>
            <td>WARN/INFO</td>
          </tr>
          <tr>
            <td>Not found</td>
            <td>sản phẩm đã xoá</td>
            <td>404</td>
            <td>không retry</td>
            <td>INFO</td>
          </tr>
          <tr>
            <td>Conflict</td>
            <td>trùng idempotency key, sai version (khoá lạc quan)</td>
            <td>409</td>
            <td>đọc lại trạng thái rồi quyết định</td>
            <td>WARN</td>
          </tr>
          <tr>
            <td>Upstream</td>
            <td>Payment timeout, đối tác trả 5xx</td>
            <td>503 (tạm thời) / 502 (đối tác trả bậy) / 504</td>
            <td>retry có backoff, cùng idempotency key</td>
            <td>ERROR</td>
          </tr>
          <tr>
            <td>Bug</td>
            <td>nil pointer, index out of range</td>
            <td>500</td>
            <td>hiện mã tra cứu</td>
            <td>ERROR + stack, alert</td>
          </tr>
        </tbody>
      </table>

      <h2>Theo từng ngôn ngữ</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Bọc giữ lỗi gốc</th>
            <th>Kiểm tra loại</th>
            <th>Lưới an toàn ở rìa</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Go</td>
            <td>
              <code>fmt.Errorf("ctx: %w", err)</code>
            </td>
            <td>
              <code>errors.Is</code>, <code>errors.As</code>
            </td>
            <td>middleware + <code>recover()</code></td>
          </tr>
          <tr>
            <td>Node</td>
            <td>
              <code>new AppError(kind, msg, {'{ cause }'})</code>
            </td>
            <td>
              <code>instanceof</code> + <code>kind</code>
            </td>
            <td>error middleware 4 tham số</td>
          </tr>
          <tr>
            <td>Java Spring</td>
            <td>
              <code>new AppException(kind, msg, e)</code>
            </td>
            <td>
              <code>@ExceptionHandler</code>
            </td>
            <td>
              <code>@RestControllerAdvice</code>
            </td>
          </tr>
          <tr>
            <td>C#</td>
            <td>
              <code>new AppException(kind, msg, inner)</code>
            </td>
            <td>pattern matching</td>
            <td>
              <code>IExceptionHandler</code>
            </td>
          </tr>
          <tr>
            <td>Rust</td>
            <td>
              <code>#[source]</code>, <code>.context()</code>
            </td>
            <td>
              <code>match</code> enum
            </td>
            <td>
              <code>IntoResponse</code> + <code>CatchPanicLayer</code>
            </td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Nuốt lỗi</b>: <code>catch {'{}'}</code>, <code>_ = err</code>, <code>.unwrap_or_default()</code>. Lỗi đổi thành dữ liệu sai: đơn qty
          0, trừ tiền hai lần, đơn "paid" chưa thanh toán. Monitoring không thể thấy.
        </li>
        <li>
          <b>Log rồi ném lại ở mọi tầng</b>: một sự cố thành 4 dòng ERROR, đếm lỗi sai, tốn tiền lưu log. Quy tắc: hoặc xử lý (và log nếu
          cần), hoặc trả lên; không làm cả hai.
        </li>
        <li>
          <b>Ném lỗi mới không kèm cause</b> / Go dùng <code>%v</code> thay <code>%w</code>: mất loại lỗi, rìa không còn phân loại được.
        </li>
        <li>
          <b>So sánh chuỗi message</b>: <code>err.Error() == "not found"</code>, <code>e.getMessage().contains("duplicate")</code>. Gãy khi ai đó
          thêm ngữ cảnh hoặc nâng phiên bản driver. Dùng kiểu lỗi, mã SQLSTATE.
        </li>
        <li>
          <b>Panic / exception không kiểm soát cho lỗi nghiệp vụ</b>: <code>panic("not found")</code> hoặc <code>.unwrap()</code> trên input
          của người dùng. Panic dành cho bug và trạng thái không thể tiếp tục.
        </li>
        <li>
          <b>Lộ chi tiết nội bộ</b>: trả <code>err.Error()</code>, <code>e.toString()</code>, stack trace, trang lỗi mặc định của framework ra
          client.
        </li>
        <li>
          <b>Timeout coi như thất bại</b>: đánh dấu đơn failed rồi cho khách đặt lại, trong khi cổng thanh toán đã trừ tiền. Timeout là "không
          biết", cần đối soát.
        </li>
        <li>
          <b>Mọi thứ đều 500</b> hoặc <b>mọi thứ đều 200</b> với <code>{'{"success": false}'}</code>: retry, cache, gateway và dashboard đều
          dựa vào status.
        </li>
      </ul>

      <h2>Liên hệ thực tế và tự quan sát</h2>
      <ul>
        <li>
          Đếm lỗi theo status và code: <code>sum by (status) (rate(http_requests_total{'{route="/orders"}'}[5m]))</code>. Alert trên tỉ lệ 5xx,
          không trên tổng số lỗi.
        </li>
        <li>
          Tìm log trùng: chọn một request lỗi, tra <code>req_id</code>. Nhiều hơn một dòng ERROR cho một lỗi là dấu hiệu "log khắp nơi". Xem{' '}
          <a href="#/lesson/logging-tracing">Logging & tracing</a>.
        </li>
        <li>
          Tìm lỗi bị nuốt khi review: <code>{'grep -rnE "catch *\\([^)]*\\) *\\{ *\\}|_ = err|unwrap_or_default" src/'}</code>, và bật linter:
          errcheck / <code>errorlint</code> (Go), <code>no-empty</code> (ESLint), <code>EmptyCatchBlock</code> (PMD/Sonar), CA1031 (.NET),{' '}
          <code>clippy::unwrap_used</code> (Rust).
        </li>
        <li>
          Kiểm tra body lỗi không lộ gì: gửi input xấu (<code>qty=-1</code>, JSON hỏng, id không tồn tại) và đọc response; không được thấy
          tên bảng, SQL, stack, phiên bản framework.
        </li>
        <li>
          Với Postgres, phân loại theo SQLSTATE: <code>23505</code> unique, <code>23503</code> foreign key, <code>40001</code>{' '}
          serialization failure (nên retry), <code>57014</code> query bị huỷ do <code>statement_timeout</code>.
        </li>
        <li>
          Lỗi upstream: kết hợp <a href="#/lesson/retry-backoff">retry có backoff</a>, <a href="#/lesson/circuit-breaker">circuit breaker</a>{' '}
          và deadline, xem <a href="#/lesson/cancellation-deadline">Huỷ & deadline lan truyền</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'error-handling',
  section: 'runtime',
  order: 407,
  level: 'Junior',
  title: 'Xử lý lỗi đúng cách',
  short: 'Exception, error value, wrap',
  summary:
    'Lỗi đi qua các tầng thế nào: exception và error value, bọc ngữ cảnh, phân loại lỗi để trả HTTP status đúng và không nuốt lỗi.',
  code: [
    { name: 'core', lang: 'go', source: '', variants: CORE, caption: 'Handler → Service → Repo của POST /orders' },
    { name: 'edge', lang: 'go', source: '', variants: EDGE, caption: 'Loại lỗi + middleware map lỗi → HTTP ở rìa' },
    { name: 'anti', lang: 'go', source: '', variants: ANTI, caption: 'Các kiểu xử lý lỗi hay gặp khi review (đừng làm theo)' },
  ],
  inputs: [
    {
      key: 'fault',
      label: 'Lỗi xảy ra ở đâu',
      type: 'select',
      options: [
        { value: 'validation', label: 'Handler: qty = 0 (validation)' },
        { value: 'notfound', label: 'DB: sản phẩm không tồn tại' },
        { value: 'conflict', label: 'DB: trùng Idempotency-Key' },
        { value: 'upstream', label: 'Payment API: timeout 2s' },
        { value: 'bug', label: 'Service: bug, promo = null' },
      ],
    },
    {
      key: 'style',
      label: 'Cách xử lý',
      type: 'select',
      options: [
        { value: 'wrap', label: 'Bọc ngữ cảnh + map ở rìa' },
        { value: 'logall', label: 'Log khắp nơi + so chuỗi' },
        { value: 'swallow', label: 'Nuốt lỗi (catch rỗng)' },
      ],
    },
  ],
  defaults: { fault: 'notfound', style: 'wrap' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Code của bạn / request đi xuống' },
    { tone: 'danger', label: 'Lỗi đang đi lên' },
    { tone: 'kernel', label: 'Middleware ở rìa' },
    { tone: 'hw', label: 'Hệ thống ngoài: DB, Payment' },
    { tone: 'dns', label: 'Dòng log' },
  ],
};

export default lesson;
