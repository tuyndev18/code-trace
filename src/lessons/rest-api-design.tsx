import type { CSSProperties } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Pager = 'offset' | 'cursor';

interface Line {
  t: string;
  tone?: Tone;
}
interface Card {
  title: string;
  tone: Tone;
  lines: Line[];
}
interface Row {
  id: number;
  status: string;
  total: string;
  note: string | null;
  at: string;
  mark?: 'new' | 'gone' | 'edit' | 'err';
}
interface PageGot {
  label: string;
  ids: number[];
}
interface S {
  rows: Row[];
  /** id các dòng đang được trả về (tô sáng). */
  hl: number[];
  /** id các dòng OFFSET phải đọc rồi bỏ qua. */
  skip: number[];
  req: Card | null;
  res: Card | null;
  panel: Card | null;
  pages: PageGot[] | null;
  code: number | null;
  method: Method | null;
  wire: string;
}

const ROUTES: CodeFile['variants'] = {
  go: {
    file: 'routes.go',
    source: `// routes.go: API đơn hàng (chi), mount tại /v1 (rút gọn lỗi DB)
r.Route("/v1", func(v1 chi.Router) { «router»
	v1.Use(requireAuth)                          // thiếu/sai token → 401 «auth»
	v1.Use(httprate.LimitByIP(100, time.Minute)) // vượt → 429 «rate»

	v1.Get("/orders", h(func(w http.ResponseWriter, r *http.Request) error { «list»
		q := r.URL.Query() «list»
		limit := min(intOr(q.Get("limit"), 20), 100) «list»
		var page Page «list»
		if c := q.Get("cursor"); c != "" { «list»
			page = db.OrdersBefore(r.Context(), decodeCursor(c), limit) «list,cursor»
		} else { «list»
			page = db.OrdersOffset(r.Context(), intOr(q.Get("offset"), 0), limit) «list,offset»
		} «list»
		return writeJSON(w, 200, M{"data": page.Rows, "next_cursor": page.Next}) «list»
	}))

	v1.Get("/orders/{id}", h(func(w http.ResponseWriter, r *http.Request) error { «get»
		order := db.FindOrder(r.Context(), chi.URLParam(r, "id")) «get»
		if order == nil { «get»
			return &ApiError{Status: 404, Code: "order_not_found"} «get»
		} «get»
		if order.UserID != userOf(r).ID { «get,forbid»
			return &ApiError{Status: 403, Code: "forbidden"} «get,forbid»
		} «get»
		return writeJSON(w, 200, order) «get»
	}))

	v1.Post("/orders", h(func(w http.ResponseWriter, r *http.Request) error { «post»
		var in OrderInput
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil { // JSON hỏng «problem»
			return &ApiError{Status: 400, Code: "malformed_json"} «problem»
		}
		if errs := validateOrder(in); len(errs) > 0 { // qty > 0, sku tồn tại... «post,validate»
			return &ApiError{Status: 422, Code: "validation_failed", Errors: errs} «post,validate»
		} «post»
		order := db.InsertOrder(r.Context(), userOf(r).ID, in) «post,insert»
		w.Header().Set("Location", fmt.Sprintf("/v1/orders/%d", order.ID)) «post»
		return writeJSON(w, 201, order) «post»
	}))

	v1.Put("/orders/{id}", h(func(w http.ResponseWriter, r *http.Request) error { // thay TOÀN BỘ «put»
		in, err := decode[OrderInput](r) «put»
		if err != nil {
			return err
		}
		return writeJSON(w, 200, db.ReplaceOrder(r.Context(), chi.URLParam(r, "id"), in)) «put»
	}))

	v1.Patch("/orders/{id}", h(func(w http.ResponseWriter, r *http.Request) error { // sửa MỘT PHẦN «patch»
		in, err := decode[OrderPatch](r) «patch»
		if err != nil {
			return err
		}
		order := db.FindOrder(r.Context(), chi.URLParam(r, "id")) «patch»
		if order.Status == "shipped" && in.Status == "cancelled" { «patch,conflict»
			return &ApiError{Status: 409, Code: "already_shipped"} «patch,conflict»
		} «patch»
		return writeJSON(w, 200, db.UpdateOrder(r.Context(), order.ID, in)) «patch»
	}))

	v1.Delete("/orders/{id}", h(func(w http.ResponseWriter, r *http.Request) error { «del»
		if db.DeleteOrder(r.Context(), chi.URLParam(r, "id")) == 0 { «del,del404»
			return &ApiError{Status: 404, Code: "order_not_found"} «del,del404»
		} «del»
		w.WriteHeader(http.StatusNoContent) // 204, không có body «del»
		return nil
	}))
})

// Mọi lỗi đi qua một chỗ → body lỗi cùng một hình dạng (RFC 9457)
func h(fn func(http.ResponseWriter, *http.Request) error) http.HandlerFunc { «problem»
	return func(w http.ResponseWriter, r *http.Request) { «problem»
		err := fn(w, r) «problem»
		if err == nil {
			return
		}
		e, ok := err.(*ApiError) «problem»
		if !ok {
			e = &ApiError{Status: 500, Code: "internal"}
		}
		w.Header().Set("Content-Type", "application/problem+json") «problem»
		w.WriteHeader(e.Status) «problem»
		json.NewEncoder(w).Encode(M{"type": "https://api.shop.vn/errors/" + e.Code, "title": e.Code, «problem»
			"status": e.Status, "errors": e.Errors}) «problem»
	}
}
`,
  },
  node: {
    file: 'routes.ts',
    source: `// routes.ts: API đơn hàng (Express), mount tại app.use("/v1", router)
const router = express.Router(); «router»
router.use(requireAuth);                     // thiếu/sai token → 401 «auth»
router.use(rateLimit({ windowMs: 60_000, limit: 100 })); // vượt → 429 «rate»

router.get("/orders", async (req, res) => { «list»
  const limit = Math.min(Number(req.query.limit) || 20, 100); «list»
  const page = req.query.cursor «list»
    ? await db.ordersBefore(decodeCursor(String(req.query.cursor)), limit) «list,cursor»
    : await db.ordersOffset(Number(req.query.offset) || 0, limit); «list,offset»
  res.json({ data: page.rows, next_cursor: page.next });   // 200 «list»
});

router.get("/orders/:id", async (req, res) => { «get»
  const order = await db.findOrder(req.params.id); «get»
  if (!order) throw new ApiError(404, "order_not_found"); «get»
  if (order.userId !== req.user.id) throw new ApiError(403, "forbidden"); «get,forbid»
  res.json(order);                                         // 200 «get»
});

router.post("/orders", async (req, res) => { «post»
  const errors = validateOrder(req.body);       // qty > 0, sku tồn tại... «post,validate»
  if (errors.length) throw new ApiError(422, "validation_failed", errors); «post,validate»
  const order = await db.insertOrder(req.user.id, req.body); «post,insert»
  res.status(201).location(\`/v1/orders/\${order.id}\`).json(order); «post»
});

router.put("/orders/:id", async (req, res) => {           // thay TOÀN BỘ «put»
  res.json(await db.replaceOrder(req.params.id, req.body)); «put»
});

router.patch("/orders/:id", async (req, res) => {         // sửa MỘT PHẦN «patch»
  const order = await db.findOrder(req.params.id); «patch»
  if (order.status === "shipped" && req.body.status === "cancelled") «patch,conflict»
    throw new ApiError(409, "already_shipped"); «patch,conflict»
  res.json(await db.updateOrder(order.id, req.body)); «patch»
});

router.delete("/orders/:id", async (req, res) => { «del»
  const deleted = await db.deleteOrder(req.params.id); «del»
  if (deleted === 0) throw new ApiError(404, "order_not_found"); «del,del404»
  res.status(204).end();                                   // không có body «del»
});

// Mọi lỗi đi qua một chỗ → body lỗi cùng một hình dạng (RFC 9457)
app.use((err: any, req: Request, res: Response, next: NextFunction) => { «problem»
  const status = err.type === "entity.parse.failed" ? 400 : err.status ?? 500; // JSON hỏng → 400 «problem»
  res.status(status).type("application/problem+json").json({ «problem»
    type: \`https://api.shop.vn/errors/\${err.code}\`, title: err.message, «problem»
    status, detail: err.detail, errors: err.errors, «problem»
  });
});
`,
  },
  java: {
    file: 'OrderController.java',
    source: `// OrderController.java: API đơn hàng (Spring Boot), mọi route dưới /v1
// SecurityFilterChain: oauth2ResourceServer(jwt) → thiếu/sai token → 401 «auth»
// RateLimitFilter (Bucket4j, 100 req/phút) → vượt → 429 «rate»
@RestController
@RequestMapping("/v1/orders") «router»
@RequiredArgsConstructor
class OrderController {
  private final OrderRepo db;

  @GetMapping «list»
  PageResponse list(@RequestParam(defaultValue = "20") int limit, @RequestParam(required = false) String cursor, «list»
                    @RequestParam(defaultValue = "0") int offset) { «list»
    int n = Math.min(limit, 100); «list»
    Page page = cursor != null ? db.ordersBefore(decodeCursor(cursor), n) «list,cursor»
                               : db.ordersOffset(offset, n); «list,offset»
    return new PageResponse(page.rows(), page.next()); // 200 {data, next_cursor} «list»
  }

  @GetMapping("/{id}") «get»
  Order get(@PathVariable long id, @AuthenticationPrincipal Jwt user) { «get»
    Order order = db.findOrder(id).orElseThrow(() -> new ApiError(404, "order_not_found")); «get»
    if (order.userId() != Long.parseLong(user.getSubject())) throw new ApiError(403, "forbidden"); «get,forbid»
    return order; // 200 «get»
  }

  @PostMapping «post»
  ResponseEntity<Order> create(@RequestBody OrderInput in, @AuthenticationPrincipal Jwt user) { «post»
    var errors = validateOrder(in);  // qty > 0, sku tồn tại... «post,validate»
    if (!errors.isEmpty()) throw new ApiError(422, "validation_failed", errors); «post,validate»
    Order order = db.insertOrder(Long.parseLong(user.getSubject()), in); «post,insert»
    return ResponseEntity.created(URI.create("/v1/orders/" + order.id())).body(order); // 201 + Location «post»
  }

  @PutMapping("/{id}") // thay TOÀN BỘ «put»
  Order replace(@PathVariable long id, @RequestBody OrderInput in) { return db.replaceOrder(id, in); } «put»

  @PatchMapping("/{id}") // sửa MỘT PHẦN «patch»
  Order patch(@PathVariable long id, @RequestBody OrderPatch in) { «patch»
    Order order = db.findOrder(id).orElseThrow(() -> new ApiError(404, "order_not_found")); «patch»
    if ("shipped".equals(order.status()) && "cancelled".equals(in.status())) «patch,conflict»
      throw new ApiError(409, "already_shipped"); «patch,conflict»
    return db.updateOrder(id, in); «patch»
  }

  @DeleteMapping("/{id}") «del»
  ResponseEntity<Void> delete(@PathVariable long id) { «del»
    if (db.deleteOrder(id) == 0) throw new ApiError(404, "order_not_found"); «del,del404»
    return ResponseEntity.noContent().build(); // 204, không có body «del»
  }
}

// Mọi lỗi đi qua một chỗ → body lỗi cùng một hình dạng (RFC 9457)
@RestControllerAdvice «problem»
class Problems {
  @ExceptionHandler(ApiError.class) «problem»
  ProblemDetail api(ApiError e) { «problem»
    var p = ProblemDetail.forStatusAndDetail(HttpStatusCode.valueOf(e.status), e.getMessage()); «problem»
    p.setType(URI.create("https://api.shop.vn/errors/" + e.code)); «problem»
    p.setProperty("errors", e.errors); // Content-Type: application/problem+json «problem»
    return p;
  }
  @ExceptionHandler(HttpMessageNotReadableException.class) // JSON hỏng → 400 «problem»
  ProblemDetail malformed() { return ProblemDetail.forStatusAndDetail(HttpStatus.BAD_REQUEST, "malformed_json"); } «problem»
}
`,
  },
  csharp: {
    file: 'Orders.cs',
    source: `// Orders.cs: API đơn hàng (ASP.NET Core minimal API), mọi route dưới /v1
var v1 = app.MapGroup("/v1/orders") «router»
    .RequireAuthorization()              // thiếu/sai token → 401 «auth»
    .RequireRateLimiting("100-per-min"); // vượt → 429 «rate»

v1.MapGet("/", async (int? limit, string? cursor, int? offset, OrderRepo db) => «list»
{
    var n = Math.Min(limit ?? 20, 100); «list»
    var page = cursor is not null ? await db.OrdersBefore(DecodeCursor(cursor), n) «list,cursor»
                                  : await db.OrdersOffset(offset ?? 0, n); «list,offset»
    return Results.Ok(new { data = page.Rows, next_cursor = page.Next }); // 200 «list»
});

v1.MapGet("/{id:long}", async (long id, ClaimsPrincipal user, OrderRepo db) => «get»
{
    var order = await db.FindOrder(id) ?? throw new ApiError(404, "order_not_found"); «get»
    if (order.UserId != user.UserId()) throw new ApiError(403, "forbidden"); «get,forbid»
    return Results.Ok(order); // 200 «get»
});

v1.MapPost("/", async (OrderInput input, ClaimsPrincipal user, OrderRepo db) => «post»
{
    var errors = ValidateOrder(input);   // qty > 0, sku tồn tại... «post,validate»
    if (errors.Count > 0) throw new ApiError(422, "validation_failed", errors); «post,validate»
    var order = await db.InsertOrder(user.UserId(), input); «post,insert»
    return Results.Created($"/v1/orders/{order.Id}", order); // 201 + Location «post»
});

v1.MapPut("/{id:long}", async (long id, OrderInput input, OrderRepo db) => // thay TOÀN BỘ «put»
    Results.Ok(await db.ReplaceOrder(id, input))); «put»

v1.MapPatch("/{id:long}", async (long id, OrderPatch patch, OrderRepo db) => // sửa MỘT PHẦN «patch»
{
    var order = await db.FindOrder(id) ?? throw new ApiError(404, "order_not_found"); «patch»
    if (order.Status == "shipped" && patch.Status == "cancelled") «patch,conflict»
        throw new ApiError(409, "already_shipped"); «patch,conflict»
    return Results.Ok(await db.UpdateOrder(id, patch)); «patch»
});

v1.MapDelete("/{id:long}", async (long id, OrderRepo db) => «del»
{
    if (await db.DeleteOrder(id) == 0) throw new ApiError(404, "order_not_found"); «del,del404»
    return Results.NoContent(); // 204, không có body «del»
});

// Mọi lỗi đi qua một chỗ → body lỗi cùng một hình dạng (RFC 9457)
app.UseExceptionHandler(e => e.Run(async ctx => «problem»
{
    var ex = ctx.Features.Get<IExceptionHandlerFeature>()!.Error; «problem»
    var api = ex as ApiError ?? (ex is BadHttpRequestException «problem»
        ? new ApiError(400, "malformed_json") : new ApiError(500, "internal")); // JSON hỏng → 400 «problem»
    ctx.Response.StatusCode = api.Status; «problem»
    await ctx.Response.WriteAsJsonAsync(new { type = $"https://api.shop.vn/errors/{api.Code}", title = api.Code, «problem»
        status = api.Status, errors = api.Errors }, (JsonSerializerOptions?)null, "application/problem+json"); «problem»
}));
`,
  },
  rust: {
    file: 'routes.rs',
    source: `// routes.rs: API đơn hàng (axum), mount tại /v1
let v1 = Router::new() «router»
    .route("/orders", get(list).post(create))
    .route("/orders/{id}", get(get_one).put(replace).patch(patch).delete(remove))
    .layer(GovernorLayer { config: per_minute(100) })        // vượt → 429 «rate»
    .layer(from_fn_with_state(auth.clone(), require_auth)); // thiếu/sai token → 401 «auth»
let app = Router::new().nest("/v1", v1); «router»

async fn list(State(db): State<Db>, Query(q): Query<ListQuery>) -> ApiResult<Json<Value>> { «list»
    let limit = q.limit.unwrap_or(20).min(100); «list»
    let page = match q.cursor { «list»
        Some(c) => db.orders_before(decode_cursor(&c)?, limit).await?, «list,cursor»
        None => db.orders_offset(q.offset.unwrap_or(0), limit).await?, «list,offset»
    }; «list»
    Ok(Json(json!({ "data": page.rows, "next_cursor": page.next }))) // 200 «list»
}

async fn get_one(State(db): State<Db>, Extension(user): Extension<User>, Path(id): Path<i64>) -> ApiResult<Json<Order>> { «get»
    let order = db.find_order(id).await?.ok_or(ApiError::new(404, "order_not_found"))?; «get»
    if order.user_id != user.id { return Err(ApiError::new(403, "forbidden")); } «get,forbid»
    Ok(Json(order)) // 200 «get»
}

async fn create(State(db): State<Db>, Extension(user): Extension<User>, «post»
                WithRejection(Json(input), _): WithRejection<Json<OrderInput>, ApiError>) -> ApiResult<impl IntoResponse> { «post»
    let errors = validate_order(&input); // qty > 0, sku tồn tại... «post,validate»
    if !errors.is_empty() { return Err(ApiError::new(422, "validation_failed").with(errors)); } «post,validate»
    let order = db.insert_order(user.id, input).await?; «post,insert»
    Ok((StatusCode::CREATED, [(LOCATION, format!("/v1/orders/{}", order.id))], Json(order))) // 201 «post»
}

async fn replace(State(db): State<Db>, Path(id): Path<i64>, Json(input): Json<OrderInput>) -> ApiResult<Json<Order>> { // thay TOÀN BỘ «put»
    Ok(Json(db.replace_order(id, input).await?)) «put»
}

async fn patch(State(db): State<Db>, Path(id): Path<i64>, Json(p): Json<OrderPatch>) -> ApiResult<Json<Order>> { // sửa MỘT PHẦN «patch»
    let order = db.find_order(id).await?.ok_or(ApiError::new(404, "order_not_found"))?; «patch»
    if order.status == "shipped" && p.status.as_deref() == Some("cancelled") { «patch,conflict»
        return Err(ApiError::new(409, "already_shipped")); «patch,conflict»
    } «patch»
    Ok(Json(db.update_order(id, p).await?)) «patch»
}

async fn remove(State(db): State<Db>, Path(id): Path<i64>) -> ApiResult<StatusCode> { «del»
    if db.delete_order(id).await? == 0 { return Err(ApiError::new(404, "order_not_found")); } «del,del404»
    Ok(StatusCode::NO_CONTENT) // 204, không có body «del»
}

// Mọi lỗi đi qua một chỗ → body lỗi cùng một hình dạng (RFC 9457)
impl IntoResponse for ApiError { «problem»
    fn into_response(self) -> Response { «problem»
        let body = json!({ "type": format!("https://api.shop.vn/errors/{}", self.code), "title": self.code, «problem»
                           "status": self.status, "errors": self.errors }); «problem»
        let status = StatusCode::from_u16(self.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        (status, [(CONTENT_TYPE, "application/problem+json")], body.to_string()).into_response() «problem»
    }
}
impl From<JsonRejection> for ApiError { // JSON hỏng → 400 «problem»
    fn from(_: JsonRejection) -> Self { ApiError::new(400, "malformed_json") } «problem»
}
`,
  },
};

const SQL = `-- pagination.sql: hai cách lấy "trang tiếp theo"

-- (1) OFFSET: bỏ qua N dòng đầu, lấy limit dòng
SELECT id, status, total FROM orders
WHERE user_id = 7
ORDER BY id DESC
LIMIT 3 OFFSET 3;              -- trang 2 = bỏ 3 dòng đầu

-- (2) CURSOR (keyset): lấy các dòng NGAY SAU dòng cuối đã thấy
SELECT id, status, total FROM orders
WHERE user_id = 7 AND id < 105 -- 105 = id cuối của trang trước
ORDER BY id DESC
LIMIT 4;                       -- lấy dư 1 dòng để biết còn trang sau

-- Index cho cả WHERE lẫn ORDER BY: nhảy thẳng tới id < 105
CREATE INDEX orders_user_id_id ON orders (user_id, id DESC);

-- EXPLAIN của OFFSET sâu: vẫn phải đọc rồi vứt 100000 dòng
-- Limit  (rows=20)
--   ->  Index Scan using orders_user_id_id  (rows=100020)
`;

const SRC: Record<string, string> = { 'pagination.sql': SQL };
function at(file: string, ...needles: string[]): string {
  const lines = SRC[file].split('\n');
  const nums = needles.map((n) => {
    const i = lines.findIndex((l) => l.includes(n));
    if (i < 0) throw new Error(`không thấy "${n}" trong ${file}`);
    return i + 1;
  });
  return `${file}:${nums.join(',')}`;
}
function span(file: string, a: string, b: string): string {
  const lines = SRC[file].split('\n');
  const i = lines.findIndex((l) => l.includes(a));
  const j = lines.findIndex((l, k) => k >= i && l.includes(b));
  if (i < 0 || j < 0) throw new Error(`không thấy "${a}".."${b}" trong ${file}`);
  return `${file}:${i + 1}-${j + 1}`;
}

const L = (t: string, tone?: Tone): Line => ({ t, tone });
const TOKEN = 'Authorization: Bearer eyJhbGciOiJIUzI1NiIs…';

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const pager: Pager = inputs.pager === 'cursor' ? 'cursor' : 'offset';
  const insert = inputs.insert !== false;

  const r = recorder<S>({
    rows: [
      { id: 106, status: 'pending', total: '120k', note: 'gọi trước', at: '09:40' },
      { id: 105, status: 'paid', total: '85k', note: null, at: '09:31' },
      { id: 104, status: 'paid', total: '350k', note: 'để ở bảo vệ', at: '09:12' },
      { id: 103, status: 'cancelled', total: '40k', note: null, at: '08:55' },
      { id: 102, status: 'shipped', total: '210k', note: null, at: '08:30' },
      { id: 101, status: 'shipped', total: '99k', note: null, at: '08:02' },
    ],
    hl: [],
    skip: [],
    req: null,
    res: null,
    panel: null,
    pages: null,
    code: null,
    method: null,
    wire: '',
  });
  const s = r.state;
  const row = (id: number) => s.rows.find((x) => x.id === id)!;
  const clearMarks = () => {
    s.rows = s.rows.filter((x) => x.mark !== 'gone');
    s.rows.forEach((x) => delete x.mark);
    s.hl = [];
    s.skip = [];
  };
  const http = (method: Method, path: string, code: number) => {
    clearMarks();
    s.method = method;
    s.code = code;
    s.wire = `${method} ${path}`;
  };

  /* ---------- 1. Resource ---------- */
  r.step(
    {
      title: 'Resource là danh từ, method là động từ',
      note: (
        <>
          <p>
            Ta thiết kế API cho app bán hàng: user 7 xem, tạo, sửa, huỷ đơn. REST xoay quanh <b>resource</b> (tài nguyên): mỗi thứ có một
            URL ổn định, là <b>danh từ</b> (<code>/orders</code>, <code>/orders/104</code>). Còn hành động thì đã có sẵn trong HTTP:{' '}
            <b>method</b> GET, POST, PUT, PATCH, DELETE.
          </p>
          <p>
            Kiểu "RPC trá hình" như <code>POST /getOrders</code> hay <code>GET /deleteOrder?id=103</code> làm mất hết những gì HTTP cho
            không: cache, retry an toàn, log dễ đọc, công cụ hiểu được. Tệ nhất là GET mà lại xoá dữ liệu.
          </p>
        </>
      ),
      code: 'routes:@router,@auth,@rate',
      log: log.app('thiết kế: /v1/orders, /v1/orders/{id}'),
    },
    (st) => {
      st.req = {
        title: 'Kiểu RPC trá hình (nên tránh)',
        tone: 'danger',
        lines: [
          L('POST /getOrders'),
          L('POST /createOrder'),
          L('GET  /deleteOrder?id=103   ← GET mà xoá!', 'danger'),
          L('POST /orders/104/updateNote'),
        ],
      };
      st.res = {
        title: 'Kiểu REST: URL là resource, method là hành động',
        tone: 'ok',
        lines: [
          L('GET    /v1/orders           danh sách đơn'),
          L('POST   /v1/orders           tạo đơn mới'),
          L('GET    /v1/orders/104       xem một đơn'),
          L('PUT    /v1/orders/104       thay toàn bộ đơn'),
          L('PATCH  /v1/orders/104       sửa một phần'),
          L('DELETE /v1/orders/104       xoá đơn'),
          L('GET    /v1/users/7/orders   lồng tối đa 1 cấp'),
        ],
      };
      st.panel = {
        title: 'Quy ước đặt URL',
        tone: 'app',
        lines: [
          L('• danh từ số nhiều: /orders, không /order hay /getOrder'),
          L('• id nằm trong path: /orders/104'),
          L('• lọc, sắp xếp, phân trang nằm trong query: ?status=paid&limit=20'),
          L('• chữ thường, gạch nối: /order-items; có version: /v1'),
        ],
      };
    },
  );

  /* ---------- 2. GET ---------- */
  r.step(
    {
      title: 'GET /v1/orders/104 → 200 OK',
      note: (
        <>
          <p>
            GET chỉ <b>đọc</b>. HTTP gọi nó là method <b>safe</b>: gọi bao nhiêu lần cũng không đổi dữ liệu trên server. Nhờ vậy trình
            duyệt, CDN, proxy được phép cache nó; client được phép tự retry khi timeout; crawler được phép đi qua.
          </p>
          <p>
            Response <b>200</b> kèm body JSON. Header <code>ETag</code> là "phiên bản" của đơn: lần sau client gửi{' '}
            <code>If-None-Match: "v3"</code>, nếu chưa đổi server trả <code>304</code> không body, đỡ băng thông (bài <a href="#/lesson/http-caching">HTTP caching</a>).
          </p>
        </>
      ),
      code: 'routes:@get',
      log: [log.net('→ GET /v1/orders/104'), log.ok('← 200 OK (ETag "v3")')],
    },
    (st) => {
      http('GET', '/v1/orders/104', 200);
      st.hl = [104];
      st.req = {
        title: 'Request',
        tone: 'app',
        lines: [L('GET /v1/orders/104 HTTP/1.1', 'app'), L('Host: api.shop.vn'), L(TOKEN), L('Accept: application/json')],
      };
      st.res = {
        title: 'Response',
        tone: 'ok',
        lines: [
          L('HTTP/1.1 200 OK', 'ok'),
          L('Content-Type: application/json'),
          L('ETag: "v3"'),
          L(''),
          L('{"id":104,"status":"paid","total":350000,'),
          L(' "note":"để ở bảo vệ",'),
          L(' "created_at":"2026-11-29T09:12:00Z"}'),
        ],
      };
      st.panel = {
        title: 'GET: safe + idempotent',
        tone: 'ok',
        lines: [
          L('• không đổi dữ liệu → cache, prefetch, retry thoải mái'),
          L('• không có body trong request; tham số nằm ở path/query'),
          L('• thời gian trả về theo chuẩn ISO 8601, có múi giờ (Z)'),
        ],
      };
    },
  );

  /* ---------- 3. POST ---------- */
  r.step(
    {
      title: 'POST /v1/orders → 201 Created + Location',
      note: (
        <>
          <p>
            POST tạo resource <b>con</b> mới trong collection <code>/orders</code>. Server tự chọn id (107), nên response là <b>201</b>{' '}
            kèm header <code>Location: /v1/orders/107</code> chỉ chỗ của đơn mới, và trả luôn body để client khỏi phải GET lại.
          </p>
          <p>
            POST <b>không idempotent</b>: gửi 2 lần là 2 đơn. Nếu client timeout rồi gửi lại, khách bị tạo đơn trùng. Cách chữa là header{' '}
            <code>Idempotency-Key</code> (bài <a href="#/lesson/idempotency-key">Idempotency key</a>).
          </p>
        </>
      ),
      code: 'routes:@post',
      log: [log.net('→ POST /v1/orders'), log.app('INSERT orders → id=107'), log.ok('← 201 Created, Location: /v1/orders/107')],
    },
    (st) => {
      http('POST', '/v1/orders', 201);
      st.rows.unshift({ id: 107, status: 'pending', total: '150k', note: null, at: '10:05', mark: 'new' });
      st.hl = [107];
      st.req = {
        title: 'Request',
        tone: 'app',
        lines: [
          L('POST /v1/orders HTTP/1.1', 'app'),
          L('Content-Type: application/json'),
          L('Idempotency-Key: 9c1e5f0a-…'),
          L(''),
          L('{"items":[{"sku":"AO-01","qty":2}]}'),
        ],
      };
      st.res = {
        title: 'Response',
        tone: 'ok',
        lines: [
          L('HTTP/1.1 201 Created', 'ok'),
          L('Location: /v1/orders/107', 'ok'),
          L('Content-Type: application/json'),
          L(''),
          L('{"id":107,"status":"pending","total":150000,'),
          L(' "note":null,"created_at":"2026-11-29T10:05:00Z"}'),
        ],
      };
      st.panel = {
        title: 'POST: không safe, không idempotent',
        tone: 'kernel',
        lines: [
          L('• 201 + Location khi tạo xong ngay'),
          L('• 202 Accepted nếu chỉ mới nhận việc, xử lý sau (job)'),
          L('• gửi lại = tạo thêm → cần Idempotency-Key'),
        ],
      };
    },
  );

  /* ---------- 4. PUT ---------- */
  r.step(
    {
      title: 'PUT thay TOÀN BỘ: quên field là mất field',
      note: (
        <>
          <p>
            PUT nghĩa là "đây là <b>toàn bộ</b> trạng thái mới của <code>/orders/104</code>, hãy thay hết". Client chỉ gửi{' '}
            <code>status</code> và <code>total</code>, quên <code>note</code>, nên server ghi <code>note = null</code>. Ghi chú "để ở bảo
            vệ" biến mất.
          </p>
          <p>
            Đổi lại, PUT <b>idempotent</b>: gửi cùng body 1 lần hay 10 lần, đơn 104 cuối cùng vẫn y hệt. Vì vậy retry PUT khi timeout là
            an toàn.
          </p>
        </>
      ),
      code: 'routes:@put',
      log: [log.net('→ PUT /v1/orders/104'), log.warn('note không có trong body → ghi null'), log.ok('← 200 OK')],
    },
    (st) => {
      http('PUT', '/v1/orders/104', 200);
      const o = row(104);
      o.note = null;
      o.mark = 'edit';
      st.hl = [104];
      st.req = {
        title: 'Request',
        tone: 'app',
        lines: [
          L('PUT /v1/orders/104 HTTP/1.1', 'app'),
          L('Content-Type: application/json'),
          L('If-Match: "v3"'),
          L(''),
          L('{"status":"paid","total":350000}  ← thiếu note', 'danger'),
        ],
      };
      st.res = {
        title: 'Response',
        tone: 'ok',
        lines: [
          L('HTTP/1.1 200 OK', 'ok'),
          L('ETag: "v4"'),
          L(''),
          L('{"id":104,"status":"paid","total":350000,'),
          L(' "note":null}', 'danger'),
        ],
      };
      st.panel = {
        title: 'PUT: thay thế, idempotent',
        tone: 'kernel',
        lines: [
          L('• body phải là bản đầy đủ của resource'),
          L('• gửi lại cùng body → cùng kết quả (idempotent)'),
          L('• If-Match: "v3" chặn ghi đè nếu người khác vừa sửa (412)'),
        ],
      };
    },
  );

  /* ---------- 5. PATCH ---------- */
  r.step(
    {
      title: 'PATCH sửa MỘT PHẦN',
      note: (
        <>
          <p>
            PATCH chỉ gửi những field cần đổi: <code>{'{"note":"để ở bảo vệ"}'}</code>. Các field khác giữ nguyên. Kiểu body phổ biến nhất
            là <b>JSON Merge Patch</b> (RFC 7396): field có giá trị thì ghi đè, field <code>null</code> thì xoá.
          </p>
          <p>
            PATCH <b>không được HTTP đảm bảo idempotent</b>. "Đặt note = X" thì gọi mấy lần cũng như nhau, nhưng "thêm 1 món vào items"
            hay "tăng qty thêm 1" thì mỗi lần gọi lại đổi thêm. Đây chính là câu hỏi kinh điển: PUT idempotent, PATCH thì tuỳ cách bạn
            thiết kế.
          </p>
        </>
      ),
      code: 'routes:@patch',
      log: [log.net('→ PATCH /v1/orders/104 {note}'), log.ok('← 200 OK, chỉ note đổi')],
    },
    (st) => {
      http('PATCH', '/v1/orders/104', 200);
      const o = row(104);
      o.note = 'để ở bảo vệ';
      o.mark = 'edit';
      st.hl = [104];
      st.req = {
        title: 'Request',
        tone: 'app',
        lines: [
          L('PATCH /v1/orders/104 HTTP/1.1', 'app'),
          L('Content-Type: application/merge-patch+json'),
          L(''),
          L('{"note":"để ở bảo vệ"}'),
        ],
      };
      st.res = {
        title: 'Response',
        tone: 'ok',
        lines: [
          L('HTTP/1.1 200 OK', 'ok'),
          L('ETag: "v5"'),
          L(''),
          L('{"id":104,"status":"paid","total":350000,'),
          L(' "note":"để ở bảo vệ"}', 'ok'),
        ],
      };
      st.panel = {
        title: 'PUT vs PATCH',
        tone: 'kernel',
        lines: [
          L('• PUT: gửi cả resource, thay hết, idempotent'),
          L('• PATCH: gửi phần thay đổi, idempotent hay không tuỳ thao tác'),
          L('• PATCH {"qty": "+1"} gọi 2 lần = cộng 2 → không idempotent'),
        ],
      };
    },
  );

  /* ---------- 6-7. DELETE ---------- */
  r.step(
    {
      title: 'DELETE /v1/orders/103 → 204 No Content',
      note: (
        <p>
          Xoá đơn đã huỷ 103. Không có gì để trả về nên dùng <b>204</b>: thành công, <b>không body</b>. (Trả 200 kèm body cũng được, miễn
          là nhất quán trong toàn API.) Thực tế nhiều hệ thống "xoá mềm" (<code>deleted_at</code>) chứ không xoá dòng, nhưng với client
          thì resource đã biến mất.
        </p>
      ),
      code: 'routes:@del',
      log: [log.net('→ DELETE /v1/orders/103'), log.ok('← 204 No Content')],
    },
    (st) => {
      http('DELETE', '/v1/orders/103', 204);
      row(103).mark = 'gone';
      st.req = { title: 'Request', tone: 'app', lines: [L('DELETE /v1/orders/103 HTTP/1.1', 'app'), L('Host: api.shop.vn'), L(TOKEN)] };
      st.res = { title: 'Response', tone: 'ok', lines: [L('HTTP/1.1 204 No Content', 'ok'), L(''), L('(không có body)')] };
      st.panel = {
        title: 'DELETE: idempotent',
        tone: 'kernel',
        lines: [L('• 204: xong, không body'), L('• 202: đã nhận, sẽ xoá sau (vd. xoá dữ liệu lớn)')],
      };
    },
  );
  r.step(
    {
      title: 'Gửi lại DELETE 103 → 404, mà vẫn idempotent',
      note: (
        <>
          <p>
            Mạng chập chờn, client không nhận được 204 nên gửi lại. Lần này đơn 103 không còn, server trả <b>404 Not Found</b>.
          </p>
          <p>
            Vẫn gọi là <b>idempotent</b>, vì idempotent nói về <b>trạng thái trên server</b> sau N lần gọi (đơn 103 không tồn tại), không
            nói response phải giống nhau. Client có thể coi 404 khi DELETE là "đã xoá rồi", retry không gây hại.
          </p>
        </>
      ),
      code: 'routes:@del404',
      log: [log.net('→ DELETE /v1/orders/103 (retry)'), log.warn('← 404 Not Found')],
    },
    (st) => {
      http('DELETE', '/v1/orders/103', 404);
      st.req = { title: 'Request (gửi lại)', tone: 'app', lines: [L('DELETE /v1/orders/103 HTTP/1.1', 'app'), L('Host: api.shop.vn'), L(TOKEN)] };
      st.res = {
        title: 'Response',
        tone: 'danger',
        lines: [
          L('HTTP/1.1 404 Not Found', 'danger'),
          L('Content-Type: application/problem+json'),
          L(''),
          L('{"type":"https://api.shop.vn/errors/order_not_found",'),
          L(' "title":"Order not found","status":404}'),
        ],
      };
      st.panel = {
        title: 'Idempotent ≠ response giống nhau',
        tone: 'kernel',
        lines: [
          L('• gọi 1 lần: 204, đơn 103 mất'),
          L('• gọi 2 lần: 404, đơn 103 vẫn mất → cùng trạng thái'),
          L('• safe: GET, HEAD, OPTIONS · idempotent: + PUT, DELETE'),
        ],
      };
    },
  );

  /* ---------- 8. 400 ---------- */
  r.step(
    {
      title: 'JSON hỏng → 400 Bad Request',
      note: (
        <>
          <p>
            Body bị cắt giữa chừng, thiếu dấu <code>{'}'}</code>. Server không hiểu được request ở mức <b>cú pháp</b>, nên trả <b>400</b>.
            Bộ đọc JSON của framework báo lỗi parse (Express: <code>entity.parse.failed</code>, Spring: <code>HttpMessageNotReadableException</code>,
            axum: <code>JsonRejection</code>…); error handler chung biến nó thành 400.
          </p>
          <p>
            Để ý body lỗi: không phải chuỗi tự do mà là JSON có cấu trúc cố định, <code>Content-Type: application/problem+json</code>{' '}
            (RFC 9457 "Problem Details"). Client chỉ cần một đoạn code để xử lý mọi lỗi.
          </p>
        </>
      ),
      code: 'routes:@problem',
      log: [log.net('→ POST /v1/orders (body hỏng)'), log.warn('← 400 malformed_json')],
    },
    (st) => {
      http('POST', '/v1/orders', 400);
      st.req = {
        title: 'Request',
        tone: 'app',
        lines: [L('POST /v1/orders HTTP/1.1', 'app'), L('Content-Type: application/json'), L(''), L('{"items":[{"sku":"AO-01","qty":2}   ← thiếu ]}', 'danger')],
      };
      st.res = {
        title: 'Response',
        tone: 'danger',
        lines: [
          L('HTTP/1.1 400 Bad Request', 'danger'),
          L('Content-Type: application/problem+json'),
          L(''),
          L('{"type":"https://api.shop.vn/errors/malformed_json",'),
          L(' "title":"Body is not valid JSON",'),
          L(' "status":400,'),
          L(' "detail":"Unexpected end of JSON input at 34"}'),
        ],
      };
      st.panel = {
        title: 'Hình dạng body lỗi (Problem Details)',
        tone: 'app',
        lines: [
          L('• type: URL định danh loại lỗi, client switch theo nó'),
          L('• title: mô tả ngắn, cố định theo type'),
          L('• status, detail: chi tiết lần này; errors: lỗi từng field'),
          L('• KHÔNG đưa stack trace, câu SQL ra ngoài'),
        ],
      };
    },
  );

  /* ---------- 9. 422 ---------- */
  r.step(
    {
      title: 'Đúng cú pháp, sai nghiệp vụ → 422',
      note: (
        <>
          <p>
            Lần này JSON hợp lệ, nhưng <code>qty = -2</code> và thiếu <code>sku</code>. Server hiểu request, chỉ là dữ liệu vi phạm quy tắc.
            Nhiều API dùng <b>422 Unprocessable Content</b> cho trường hợp này để tách bạch với 400 (không đọc được). Dùng 400 cho cả hai
            cũng phổ biến; quan trọng là chọn một và ghi vào tài liệu.
          </p>
          <p>
            Trả về <b>tất cả</b> lỗi cùng lúc trong mảng <code>errors</code>, mỗi lỗi chỉ rõ field. Đừng bắt người dùng sửa từng lỗi một
            rồi gửi lại.
          </p>
        </>
      ),
      code: 'routes:@validate',
      log: [log.net('→ POST /v1/orders {qty:-2}'), log.warn('← 422 validation_failed (2 lỗi)')],
    },
    (st) => {
      http('POST', '/v1/orders', 422);
      st.req = {
        title: 'Request',
        tone: 'app',
        lines: [L('POST /v1/orders HTTP/1.1', 'app'), L('Content-Type: application/json'), L(''), L('{"items":[{"qty":-2}]}', 'danger')],
      };
      st.res = {
        title: 'Response',
        tone: 'danger',
        lines: [
          L('HTTP/1.1 422 Unprocessable Content', 'danger'),
          L('Content-Type: application/problem+json'),
          L(''),
          L('{"type":"https://api.shop.vn/errors/validation_failed",'),
          L(' "title":"Invalid order","status":422,'),
          L(' "errors":[{"field":"items[0].qty","msg":"must be > 0"},'),
          L('           {"field":"items[0].sku","msg":"required"}]}'),
        ],
      };
      st.panel = {
        title: '400 hay 422?',
        tone: 'app',
        lines: [
          L('• 400: không parse được (JSON hỏng, kiểu sai, thiếu param bắt buộc)'),
          L('• 422: parse được nhưng vi phạm quy tắc (qty âm, email sai định dạng)'),
          L('• luôn trả đủ danh sách lỗi theo field'),
        ],
      };
    },
  );

  /* ---------- 10. 401 ---------- */
  r.step(
    {
      title: 'Thiếu token → 401 Unauthorized',
      note: (
        <>
          <p>
            Request không có header <code>Authorization</code>. Middleware <code>requireAuth</code> chặn ngay trước khi tới handler và trả{' '}
            <b>401</b> kèm <code>WWW-Authenticate</code> cho biết cách xác thực. Tên "Unauthorized" gây hiểu nhầm: ý nghĩa thật là{' '}
            <b>chưa xác thực</b> (không biết bạn là ai).
          </p>
          <p>
            Client nhận 401 thì làm mới token hoặc đưa người dùng về màn đăng nhập (bài{' '}
            <a href="#/lesson/auth-session-jwt">Session vs JWT</a>).
          </p>
        </>
      ),
      code: 'routes:@auth',
      log: [log.net('→ GET /v1/orders (không token)'), log.warn('← 401 Unauthorized')],
    },
    (st) => {
      http('GET', '/v1/orders', 401);
      st.req = { title: 'Request', tone: 'app', lines: [L('GET /v1/orders HTTP/1.1', 'app'), L('Host: api.shop.vn'), L('(không có Authorization)', 'danger')] };
      st.res = {
        title: 'Response',
        tone: 'danger',
        lines: [
          L('HTTP/1.1 401 Unauthorized', 'danger'),
          L('WWW-Authenticate: Bearer error="invalid_token"'),
          L('Content-Type: application/problem+json'),
          L(''),
          L('{"type":"https://api.shop.vn/errors/unauthenticated",'),
          L(' "title":"Missing or invalid token","status":401}'),
        ],
      };
      st.panel = {
        title: '401 vs 403',
        tone: 'app',
        lines: [L('• 401: "bạn là ai?" (chưa đăng nhập, token sai, hết hạn)'), L('• 403: "tôi biết bạn là ai, nhưng bạn không được làm việc này"')],
      };
    },
  );

  /* ---------- 11. 403 ---------- */
  r.step(
    {
      title: 'Xem đơn của người khác → 403 Forbidden',
      note: (
        <>
          <p>
            User 7 thử <code>GET /v1/orders/55</code>, nhưng đơn 55 thuộc user 9. Token hợp lệ (đã xác thực) nhưng không có quyền: <b>403</b>.
            Kiểm tra quyền sở hữu ở <b>từng</b> resource là bắt buộc; quên dòng này là lỗ hổng IDOR, lỗi số 1 của API theo OWASP.
          </p>
          <p>
            Nhiều API chọn trả <b>404</b> thay cho 403 trong trường hợp này để kẻ dò không biết đơn 55 có tồn tại hay không. Cả hai đều chấp
            nhận được; GitHub làm vậy với repo private.
          </p>
        </>
      ),
      code: 'routes:@forbid',
      log: [log.net('→ GET /v1/orders/55'), log.app('order 55: user_id=9 ≠ 7'), log.warn('← 403 Forbidden')],
    },
    (st) => {
      http('GET', '/v1/orders/55', 403);
      st.req = { title: 'Request', tone: 'app', lines: [L('GET /v1/orders/55 HTTP/1.1', 'app'), L('Host: api.shop.vn'), L(TOKEN + '  (user 7)')] };
      st.res = {
        title: 'Response',
        tone: 'danger',
        lines: [
          L('HTTP/1.1 403 Forbidden', 'danger'),
          L('Content-Type: application/problem+json'),
          L(''),
          L('{"type":"https://api.shop.vn/errors/forbidden",'),
          L(' "title":"Not allowed","status":403}'),
        ],
      };
      st.panel = {
        title: 'Đơn 55 (không nằm trong bảng của user 7)',
        tone: 'danger',
        lines: [L('• id=55, user_id=9, status=paid'), L('• đổi id trên URL là cách tấn công rẻ nhất: luôn kiểm tra chủ sở hữu')],
      };
    },
  );

  /* ---------- 12. 409 ---------- */
  r.step(
    {
      title: 'Huỷ đơn đã giao → 409 Conflict',
      note: (
        <>
          <p>
            <code>PATCH /v1/orders/102 {'{"status":"cancelled"}'}</code>. Request hoàn toàn hợp lệ, nhưng đơn 102 đang ở trạng thái{' '}
            <code>shipped</code>: không thể chuyển sang <code>cancelled</code>. Lỗi nằm ở <b>xung đột với trạng thái hiện tại</b> của
            resource, nên dùng <b>409</b>.
          </p>
          <p>
            409 cũng dùng khi tạo trùng thứ phải duy nhất (email đã đăng ký). Còn khi client gửi <code>If-Match</code> với phiên bản cũ thì
            dùng <b>412 Precondition Failed</b>.
          </p>
        </>
      ),
      code: 'routes:@conflict',
      log: [log.net('→ PATCH /v1/orders/102 {cancelled}'), log.warn('← 409 already_shipped')],
    },
    (st) => {
      http('PATCH', '/v1/orders/102', 409);
      row(102).mark = 'err';
      st.hl = [102];
      st.req = {
        title: 'Request',
        tone: 'app',
        lines: [L('PATCH /v1/orders/102 HTTP/1.1', 'app'), L('Content-Type: application/merge-patch+json'), L(''), L('{"status":"cancelled"}')],
      };
      st.res = {
        title: 'Response',
        tone: 'danger',
        lines: [
          L('HTTP/1.1 409 Conflict', 'danger'),
          L('Content-Type: application/problem+json'),
          L(''),
          L('{"type":"https://api.shop.vn/errors/already_shipped",'),
          L(' "title":"Order already shipped","status":409,'),
          L(' "detail":"Order 102 shipped at 08:45, cannot cancel"}'),
        ],
      };
      st.panel = {
        title: '422 vs 409',
        tone: 'app',
        lines: [
          L('• 422: dữ liệu gửi lên sai, dù resource ở trạng thái nào'),
          L('• 409: dữ liệu đúng, nhưng đụng trạng thái hiện tại'),
          L('• 412: If-Match phiên bản cũ (người khác vừa sửa)'),
        ],
      };
    },
  );

  /* ---------- 13. 429 ---------- */
  r.step(
    {
      title: 'Gọi quá nhanh → 429 Too Many Requests',
      note: (
        <>
          <p>
            App có bug, gọi <code>GET /v1/orders</code> trong vòng lặp. Request thứ 101 trong một phút bị middleware rate limit chặn: <b>429</b>{' '}
            kèm <code>Retry-After: 30</code> (giây). Client tử tế phải đợi rồi mới thử lại, không retry ngay.
          </p>
          <p>
            Header <code>RateLimit-*</code> cho client biết còn bao nhiêu lượt, để nó tự giảm tốc trước khi bị chặn. Cơ chế đếm (token
            bucket, sliding window) có ở bài <a href="#/lesson/rate-limiting">Rate limiting</a>.
          </p>
        </>
      ),
      code: 'routes:@rate',
      log: [log.net('→ GET /v1/orders (#101 trong 1 phút)'), log.warn('← 429, Retry-After: 30')],
    },
    (st) => {
      http('GET', '/v1/orders', 429);
      st.req = { title: 'Request #101', tone: 'app', lines: [L('GET /v1/orders HTTP/1.1', 'app'), L('Host: api.shop.vn'), L(TOKEN)] };
      st.res = {
        title: 'Response',
        tone: 'danger',
        lines: [
          L('HTTP/1.1 429 Too Many Requests', 'danger'),
          L('Retry-After: 30', 'danger'),
          L('RateLimit-Limit: 100'),
          L('RateLimit-Remaining: 0'),
          L('RateLimit-Reset: 30'),
          L(''),
          L('{"type":".../errors/rate_limited","status":429}'),
        ],
      };
      st.panel = {
        title: '4xx vs 5xx',
        tone: 'app',
        lines: [
          L('• 4xx: lỗi phía client, gửi lại y hệt vẫn lỗi (trừ 429, 408)'),
          L('• 5xx: lỗi server; 502/503/504 thường thử lại được (có backoff)'),
          L('• đừng trả 200 kèm {"error": ...}: phá vỡ monitor và retry'),
        ],
      };
    },
  );

  /* ---------- 14+. Phân trang ---------- */
  const cursorOf = (id: number) => (id === 105 ? 'eyJpZCI6MTA1fQ' : id === 102 ? 'eyJpZCI6MTAyfQ' : 'eyJpZCI6MTAxfQ');
  const listLines = (ids: number[], next: string) => {
    const out: Line[] = [L('HTTP/1.1 200 OK', 'ok'), L('Content-Type: application/json'), L('')];
    out.push(L(`{"data":[${ids.map((i) => `{"id":${i},…}`).join(',')}],`));
    out.push(L(` ${next}}`, 'ok'));
    return out;
  };
  const order = () => s.rows.map((x) => x.id);

  r.step(
    {
      title: `Phân trang ${pager === 'offset' ? 'offset' : 'cursor'}: trang 1`,
      note: (
        <>
          <p>
            <code>GET /v1/orders</code> không bao giờ được trả "tất cả": user có thể có 50 000 đơn. Ta trả từng trang, <code>limit=3</code>{' '}
            cho dễ nhìn, đơn mới nhất trước (<code>ORDER BY id DESC</code>). Server luôn đặt trần cho limit (ở đây 100).
          </p>
          <p>
            {pager === 'offset' ? (
              <>
                Cách <b>offset</b>: client nói "bỏ qua <code>offset</code> dòng đầu". Trang 1 là <code>offset=0</code>; response gợi ý{' '}
                <code>next_offset: 3</code>.
              </>
            ) : (
              <>
                Cách <b>cursor</b>: server trả về một chuỗi <code>next_cursor</code> mờ (base64 của <code>{'{"id":105}'}</code>), nghĩa là
                "đã đọc tới đơn 105". Client không cần hiểu nó, chỉ gửi lại nguyên văn.
              </>
            )}
          </p>
        </>
      ),
      code: pager === 'offset' ? span('pagination.sql', '-- (1) OFFSET', 'LIMIT 3 OFFSET 3') : 'routes:@list',
      log: [log.net(`→ GET /v1/orders?limit=3${pager === 'offset' ? '&offset=0' : ''}`), log.ok('← 200: 107, 106, 105')],
    },
    (st) => {
      http('GET', '/v1/orders?limit=3', 200);
      st.hl = [107, 106, 105];
      st.req = {
        title: 'Request: trang 1',
        tone: 'app',
        lines: [L(`GET /v1/orders?limit=3${pager === 'offset' ? '&offset=0' : ''} HTTP/1.1`, 'app'), L('Host: api.shop.vn'), L(TOKEN)],
      };
      st.res = {
        title: 'Response',
        tone: 'ok',
        lines: listLines([107, 106, 105], pager === 'offset' ? '"next_offset":3' : `"next_cursor":"${cursorOf(105)}"`),
      };
      st.panel = null;
      st.pages = [{ label: 'Trang 1', ids: [107, 106, 105] }];
    },
  );

  if (insert) {
    r.step(
      {
        title: 'Trong lúc user đọc trang 1, có đơn 108 mới',
        note: (
          <>
            <p>
              User đang lướt trang 1 thì một thiết bị khác (hoặc hệ thống) tạo đơn <b>108</b>. Vì sắp xếp mới nhất trước, đơn 108 chen lên{' '}
              <b>đầu</b> danh sách: mọi đơn cũ bị đẩy xuống một vị trí.
            </p>
            <p>Với bảng đơn hàng, feed, log, chat... chuyện chèn giữa hai lần gọi xảy ra liên tục. Giờ xem trang 2 bị ảnh hưởng thế nào.</p>
          </>
        ),
        code: 'routes:@insert',
        log: [log.app('client khác: POST /v1/orders → 108'), log.warn('mọi dòng cũ tụt xuống 1 vị trí')],
      },
      (st) => {
        clearMarks();
        st.method = 'POST';
        st.code = 201;
        st.wire = 'POST /v1/orders (máy khác)';
        st.rows.unshift({ id: 108, status: 'pending', total: '60k', note: null, at: '10:12', mark: 'new' });
        st.req = {
          title: 'Request từ thiết bị khác',
          tone: 'app',
          lines: [L('POST /v1/orders HTTP/1.1', 'app'), L(''), L('{"items":[{"sku":"MU-02","qty":1}]}')],
        };
        st.res = { title: 'Response', tone: 'ok', lines: [L('HTTP/1.1 201 Created', 'ok'), L('Location: /v1/orders/108', 'ok')] };
      },
    );
  }

  // Trang 2
  const all = order();
  const page2 = pager === 'offset' ? all.slice(3, 6) : all.filter((i) => i < 105).slice(0, 3);
  const skipped = pager === 'offset' ? all.slice(0, 3) : [];
  const dup = page2.filter((i) => [107, 106, 105].includes(i));
  const offsetHasMore = all.length > 6;
  r.step(
    {
      title:
        pager === 'offset'
          ? `Trang 2: OFFSET 3 → ${page2.join(', ')}${dup.length ? ' (trùng 105!)' : ''}`
          : `Trang 2: id < 105 → ${page2.join(', ')}`,
      note:
        pager === 'offset' ? (
          <>
            <p>
              Client gửi <code>offset=3</code>. Database sắp xếp lại <b>toàn bộ</b> theo id giảm dần, đếm và bỏ qua 3 dòng đầu (
              {skipped.join(', ')}), rồi lấy 3 dòng tiếp: <b>{page2.join(', ')}</b>.
            </p>
            {dup.length ? (
              <p>
                Đơn <b>105</b> đã có ở trang 1, giờ lại xuất hiện ở trang 2. App sẽ hiện 105 <b>hai lần</b>. Offset là "vị trí thứ mấy",
                mà vị trí của mọi dòng vừa bị đơn 108 đẩy lệch đi 1.
              </p>
            ) : (
              <p>Không có gì chen vào nên trang 2 nối tiếp trang 1 hoàn hảo. Offset chỉ đúng khi dữ liệu đứng yên giữa hai lần gọi.</p>
            )}
          </>
        ) : (
          <>
            <p>
              Client gửi lại <code>cursor={cursorOf(105)}</code>. Server giải mã ra <code>id = 105</code> và chạy{' '}
              <code>WHERE id &lt; 105 ORDER BY id DESC LIMIT 4</code>. Database dùng index nhảy thẳng tới vị trí ngay sau 105, không cần
              đếm gì cả: <b>{page2.join(', ')}</b>.
            </p>
            <p>
              {insert
                ? 'Đơn 108 chen vào đầu danh sách không ảnh hưởng gì: điều kiện "id < 105" dựa trên giá trị của dòng cuối đã thấy, không dựa trên vị trí. Không trùng, không sót.'
                : 'Lấy dư 1 dòng (LIMIT 4) mà chỉ được 3, nên server biết đây là trang cuối: next_cursor = null.'}
            </p>
          </>
        ),
      code: pager === 'offset' ? at('pagination.sql', 'LIMIT 3 OFFSET 3') : span('pagination.sql', '-- (2) CURSOR', 'LIMIT 4;'),
      log: [
        log.net(`→ GET /v1/orders?limit=3&${pager === 'offset' ? 'offset=3' : `cursor=${cursorOf(105)}`}`),
        dup.length ? log.warn(`← 200: ${page2.join(', ')} → 105 bị trùng`) : log.ok(`← 200: ${page2.join(', ')}`),
      ],
    },
    (st) => {
      http('GET', `/v1/orders?limit=3&${pager === 'offset' ? 'offset=3' : 'cursor=…'}`, 200);
      st.hl = page2;
      st.skip = skipped;
      st.req = {
        title: 'Request: trang 2',
        tone: 'app',
        lines: [
          L(`GET /v1/orders?limit=3&${pager === 'offset' ? 'offset=3' : `cursor=${cursorOf(105)}`}`, 'app'),
          L('Host: api.shop.vn'),
          L(TOKEN),
        ],
      };
      st.res = {
        title: 'Response',
        tone: dup.length ? 'danger' : 'ok',
        lines: listLines(page2, pager === 'offset' ? (offsetHasMore ? '"next_offset":6' : '"next_offset":null') : '"next_cursor":null'),
      };
      st.pages = [...(st.pages ?? []), { label: 'Trang 2', ids: page2 }];
    },
  );

  if (pager === 'offset' && insert) {
    r.step(
      {
        title: 'Vì sao offset lệch: nó đếm vị trí, không nhớ đã đọc tới đâu',
        note: (
          <>
            <p>
              Trang 1 được tính lúc bảng có 6 dòng, trang 2 lúc bảng có 7 dòng. Hai lần gọi nhìn hai "phiên bản" khác nhau của danh sách,
              và offset không biết điều đó.
            </p>
            <p>
              Chiều ngược lại còn tệ hơn: nếu giữa hai lần gọi có một đơn ở trang 1 <b>bị xoá</b>, mọi dòng dịch <b>lên</b> 1 vị trí và một
              đơn sẽ <b>bị bỏ sót</b> hoàn toàn, user không bao giờ thấy nó. Với job đồng bộ dữ liệu (export, sync sang hệ thống khác),
              sót dữ liệu là bug nghiêm trọng.
            </p>
          </>
        ),
        code: at('pagination.sql', 'LIMIT 3 OFFSET 3'),
        log: log.warn('offset: chèn → trùng, xoá → sót'),
      },
      (st) => {
        st.panel = null;
      },
    );
  }

  if (pager === 'offset') {
    const page3 = all.slice(6, 9);
    r.step(
      {
        title: page3.length ? `Trang 3: OFFSET 6 → ${page3.join(', ')}` : 'Trang 3: OFFSET 6 → rỗng',
        note: (
          <p>
            {page3.length ? (
              <>
                Phải gọi thêm một trang nữa mới lấy được đơn <b>101</b>. Tổng cộng client nhận 7 phần tử cho 6 đơn cũ: một đơn trùng. Đơn
                108 mới thì không thấy (nó ở trước trang 1), cái đó chấp nhận được: user kéo để làm mới.
              </>
            ) : (
              <>Hết dữ liệu. Không có thay đổi giữa các lần gọi nên kết quả đúng: 6 đơn, không trùng, không sót.</>
            )}
          </p>
        ),
        code: 'routes:@offset',
        log: [log.net('→ GET /v1/orders?limit=3&offset=6'), log.ok(`← 200: ${page3.length ? page3.join(', ') : '[]'}`)],
      },
      (st) => {
        http('GET', '/v1/orders?limit=3&offset=6', 200);
        st.hl = page3;
        st.skip = all.slice(0, 6);
        st.req = { title: 'Request: trang 3', tone: 'app', lines: [L('GET /v1/orders?limit=3&offset=6 HTTP/1.1', 'app'), L('Host: api.shop.vn'), L(TOKEN)] };
        st.res = { title: 'Response', tone: 'ok', lines: listLines(page3, '"next_offset":null') };
        st.pages = [...(st.pages ?? []), { label: 'Trang 3', ids: page3 }];
      },
    );
  } else if (insert) {
    r.step(
      {
        title: 'Đơn 108 mới thì sao? Hỏi theo chiều ngược lại',
        note: (
          <>
            <p>
              Trang 2 lấy dư 1 dòng (LIMIT 4) nhưng chỉ được 3, nên <code>next_cursor = null</code>: hết. Client đã thấy đủ 6 đơn cũ, không
              trùng, không sót.
            </p>
            <p>
              Đơn 108 mới nằm <b>trước</b> trang 1. Khi user kéo để làm mới, app gọi lại trang đầu, hoặc hỏi riêng phần mới:{' '}
              <code>?after=107</code> (<code>WHERE id &gt; 107</code>). Cursor hoạt động được theo cả hai chiều.
            </p>
          </>
        ),
        code: 'routes:@cursor',
        log: [log.net('→ GET /v1/orders?after=107'), log.ok('← 200: 108')],
      },
      (st) => {
        http('GET', '/v1/orders?after=107', 200);
        st.hl = [108];
        st.req = { title: 'Request: kéo để làm mới', tone: 'app', lines: [L('GET /v1/orders?after=107 HTTP/1.1', 'app'), L('Host: api.shop.vn'), L(TOKEN)] };
        st.res = { title: 'Response', tone: 'ok', lines: listLines([108], '"next_cursor":null') };
        st.pages = [...(st.pages ?? []), { label: 'Làm mới', ids: [108] }];
      },
    );
  }

  r.step(
    {
      title: pager === 'offset' ? 'Offset sâu thì chậm: OFFSET 100000' : 'Cursor nhanh đều ở mọi trang',
      note: (
        <>
          <p>
            {pager === 'offset' ? (
              <>
                Còn một vấn đề nữa: <code>OFFSET 100000 LIMIT 20</code> <b>không</b> nhảy thẳng tới dòng 100 001. Database phải đọc 100 020
                dòng theo thứ tự rồi vứt 100 000 dòng đầu. Trang càng sâu càng chậm, tuyến tính theo offset.
              </>
            ) : (
              <>
                Với index <code>(user_id, id DESC)</code>, <code>WHERE id &lt; X</code> là một lần tìm trên B-tree (O(log n)) rồi đọc tiếp đúng
                20 dòng. Trang 1 và trang 5000 tốn như nhau.
              </>
            )}
          </p>
          <p>
            Đổi lại, cursor <b>không nhảy được</b> tới "trang 37", và cột sắp xếp phải duy nhất (nếu sắp theo <code>created_at</code> thì
            cursor là cặp <code>(created_at, id)</code> để phá hoà). Phù hợp với feed, cuộn vô hạn, API đồng bộ. Offset hợp với trang quản trị
            ít dữ liệu cần số trang. Xem thêm bài <a href="#/lesson/indexing">Index</a>.
          </p>
        </>
      ),
      code: pager === 'offset' ? span('pagination.sql', '-- EXPLAIN của OFFSET sâu', 'Index Scan using') : at('pagination.sql', 'CREATE INDEX orders_user_id_id'),
      log: pager === 'offset' ? log.warn('OFFSET 100000: đọc 100020 dòng, trả 20') : log.ok('keyset: đọc 21 dòng, trả 20'),
    },
    (st) => {
      clearMarks();
      st.method = 'GET';
      st.code = 200;
      st.wire = pager === 'offset' ? 'GET ?offset=100000' : 'GET ?cursor=…';
      st.req = {
        title: 'Truy vấn trang rất sâu',
        tone: 'app',
        lines:
          pager === 'offset'
            ? [L('SELECT … ORDER BY id DESC', 'app'), L('LIMIT 20 OFFSET 100000;', 'app')]
            : [L('SELECT … WHERE user_id = 7 AND id < 4211', 'app'), L('ORDER BY id DESC LIMIT 21;', 'app')],
      };
      st.res = {
        title: 'EXPLAIN ANALYZE (rút gọn)',
        tone: pager === 'offset' ? 'danger' : 'ok',
        lines:
          pager === 'offset'
            ? [L('Limit (actual rows=20)'), L('  -> Index Scan Backward on orders_pkey'), L('       (actual rows=100020)', 'danger'), L('Execution Time: 182.4 ms', 'danger')]
            : [L('Limit (actual rows=21)'), L('  -> Index Scan using orders_user_id_id'), L('       Index Cond: (id < 4211)'), L('       (actual rows=21)', 'ok'), L('Execution Time: 0.09 ms', 'ok')],
      };
    },
  );

  /* ---------- Versioning ---------- */
  r.step(
    {
      title: 'Versioning: thêm field thì không phá client cũ',
      note: (
        <>
          <p>
            Team muốn trả thêm <code>currency</code>. Thêm field mới vào response là thay đổi <b>tương thích ngược</b>: client cũ chỉ đọc
            field nó biết và bỏ qua phần lạ (tolerant reader). Không cần version mới.
          </p>
          <p>
            Những thay đổi an toàn: thêm field, thêm endpoint, thêm giá trị query tuỳ chọn. Những thay đổi <b>phá vỡ</b>: đổi tên/xoá field,
            đổi kiểu (<code>total</code> từ số thành object), đổi ý nghĩa status code, thêm field bắt buộc trong request.
          </p>
        </>
      ),
      code: 'routes:@router',
      log: log.ok('v1 + field currency: client cũ không ảnh hưởng'),
    },
    (st) => {
      http('GET', '/v1/orders/104', 200);
      st.hl = [104];
      st.pages = null;
      st.req = { title: 'Request (client cũ)', tone: 'app', lines: [L('GET /v1/orders/104 HTTP/1.1', 'app'), L('Host: api.shop.vn'), L(TOKEN)] };
      st.res = {
        title: 'Response v1 (đã thêm field)',
        tone: 'ok',
        lines: [L('HTTP/1.1 200 OK', 'ok'), L(''), L('{"id":104,"status":"paid","total":350000,'), L(' "currency":"VND",   ← mới, client cũ bỏ qua', 'ok'), L(' "note":"để ở bảo vệ"}')],
      };
      st.panel = {
        title: 'Thay đổi nào cần version mới?',
        tone: 'app',
        lines: [
          L('• an toàn: thêm field, thêm endpoint, thêm query tuỳ chọn'),
          L('• phá vỡ: đổi tên/xoá field, đổi kiểu, đổi ý nghĩa'),
          L('• phá vỡ: thêm field BẮT BUỘC vào request'),
        ],
      };
    },
  );
  r.step(
    {
      title: 'Đổi kiểu total → amount: ra /v2, giữ /v1 chạy song song',
      note: (
        <>
          <p>
            Hỗ trợ đa tiền tệ, <code>total</code> phải thành object <code>amount</code>. Đây là thay đổi phá vỡ, nên ra <b>/v2</b>. Bản v1
            vẫn chạy, nhưng gắn header <code>Deprecation</code> và <code>Sunset</code> (ngày tắt) để client biết đường chuyển.
          </p>
          <p>
            Version đặt trong URL (<code>/v2</code>) dễ thấy, dễ định tuyến, dễ cache; đặt trong header (<code>Accept:
            application/vnd.shop.v2+json</code>) thì URL sạch hơn nhưng khó thử bằng trình duyệt. Chọn cái nào cũng được, nhưng phải có{' '}
            <b>từ ngày đầu</b>, và đo xem còn ai gọi v1 trước khi tắt.
          </p>
        </>
      ),
      code: 'routes:@router',
      log: [log.net('→ GET /v2/orders/104'), log.ok('← 200 (amount object)'), log.warn('v1: Sunset 2027-06-30')],
    },
    (st) => {
      http('GET', '/v2/orders/104', 200);
      st.hl = [104];
      st.req = { title: 'Request (client mới)', tone: 'app', lines: [L('GET /v2/orders/104 HTTP/1.1', 'app'), L('Host: api.shop.vn'), L(TOKEN)] };
      st.res = {
        title: 'Response v2',
        tone: 'ok',
        lines: [
          L('HTTP/1.1 200 OK', 'ok'),
          L(''),
          L('{"id":104,"status":"paid",'),
          L(' "amount":{"value":350000,"currency":"VND"}}', 'ok'),
        ],
      };
      st.panel = {
        title: 'Response của /v1 từ hôm nay có thêm',
        tone: 'kernel',
        lines: [L('Deprecation: true'), L('Sunset: Wed, 30 Jun 2027 00:00:00 GMT'), L('Link: </v2/orders/104>; rel="successor-version"')],
      };
    },
  );

  /* ---------- Tổng kết ---------- */
  r.step(
    {
      title: 'Tổng kết: API dễ đoán là API tốt',
      note: (
        <>
          <p>
            URL là danh từ, method mang ngữ nghĩa (GET safe; PUT, DELETE idempotent; POST và thường cả PATCH thì không), status code nói đúng
            chuyện gì xảy ra, mọi lỗi có cùng một hình dạng, danh sách luôn phân trang, có version từ đầu.
          </p>
          <p>
            Với phân trang, {pager === 'offset' ? 'offset vừa cho thấy nó trùng dữ liệu khi có chèn và chậm khi trang sâu' : 'cursor vừa cho thấy nó ổn định khi dữ liệu thay đổi và nhanh ở mọi trang'}.
            Thử đổi kiểu phân trang và bật/tắt "đơn mới chen vào" trong Inputs để so sánh.
          </p>
        </>
      ),
      log: log.ok('xong: resource, method, status, phân trang, version'),
    },
    (st) => {
      clearMarks();
      st.method = null;
      st.code = null;
      st.wire = '';
      st.req = {
        title: 'Checklist trước khi public một endpoint',
        tone: 'app',
        lines: [L('□ URL danh từ, method đúng nghĩa'), L('□ status code đúng; lỗi dạng problem+json'), L('□ kiểm tra quyền sở hữu từng resource'), L('□ list có limit tối đa + cursor')],
      };
      st.res = {
        title: '',
        tone: 'ok',
        lines: [L('□ POST có Idempotency-Key'), L('□ có rate limit + Retry-After'), L('□ có version, có kế hoạch Deprecation'), L('□ tài liệu OpenAPI sinh từ code')],
      };
      st.panel = null;
      st.pages = null;
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const METHODS: { m: Method; safe: boolean; idem: boolean | 'tuỳ' }[] = [
  { m: 'GET', safe: true, idem: true },
  { m: 'POST', safe: false, idem: false },
  { m: 'PUT', safe: false, idem: true },
  { m: 'PATCH', safe: false, idem: 'tuỳ' },
  { m: 'DELETE', safe: false, idem: true },
];
const CODES: { c: number; t: string }[] = [
  { c: 200, t: 'OK: thành công, có body' },
  { c: 201, t: 'Created: đã tạo, kèm Location' },
  { c: 204, t: 'No Content: thành công, không body' },
  { c: 400, t: 'Bad Request: không đọc được request' },
  { c: 401, t: 'Unauthorized: chưa xác thực (bạn là ai?)' },
  { c: 403, t: 'Forbidden: biết bạn là ai nhưng không cho' },
  { c: 404, t: 'Not Found: không có resource này' },
  { c: 409, t: 'Conflict: đụng trạng thái hiện tại' },
  { c: 422, t: 'Unprocessable: đúng cú pháp, sai quy tắc' },
  { c: 429, t: 'Too Many Requests: chờ Retry-After' },
];

const mono: CSSProperties = { fontFamily: 'var(--mono)', fontSize: 12, lineHeight: 1.45, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };
const toneColor = (t?: Tone) => (t ? `var(--c-${t})` : undefined);

function CardView({ card, h, monoLines = true }: { card: Card | null; h: number; monoLines?: boolean }) {
  if (!card) return null;
  return (
    <div className={`minitable tone-${card.tone}`} style={{ height: h, boxSizing: 'border-box' }}>
      {card.title && <div className="minitable-title">{card.title}</div>}
      <div style={{ padding: '4px 8px' }}>
        {card.lines.map((l, i) => (
          <div key={i} style={monoLines ? { ...mono, color: toneColor(l.tone), minHeight: 17 } : { color: toneColor(l.tone), lineHeight: 1.35 }}>
            {l.t}
          </div>
        ))}
      </div>
    </div>
  );
}

function OrdersTable({ s }: { s: S }) {
  const cell: CSSProperties = { padding: '3px 7px', whiteSpace: 'nowrap' };
  return (
    <div className="minitable tone-hw" style={{ height: '100%', boxSizing: 'border-box' }}>
      <div className="minitable-title">Bảng orders của user 7 · ORDER BY id DESC</div>
      <table>
        <thead>
          <tr>
            <th style={cell}>id</th>
            <th style={cell}>status</th>
            <th style={cell}>total</th>
            <th style={cell}>note</th>
            <th style={cell}>tạo lúc</th>
            <th style={cell}></th>
          </tr>
        </thead>
        <tbody>
          {s.rows.map((o) => {
            const hl = s.hl.includes(o.id);
            const sk = s.skip.indexOf(o.id);
            const bg =
              o.mark === 'gone'
                ? 'color-mix(in srgb, var(--c-danger) 14%, transparent)'
                : o.mark === 'err'
                  ? 'color-mix(in srgb, var(--c-danger) 22%, transparent)'
                  : hl
                    ? 'color-mix(in srgb, var(--c-ok) 26%, transparent)'
                    : o.mark === 'new'
                      ? 'color-mix(in srgb, var(--c-app) 18%, transparent)'
                      : sk >= 0
                        ? 'color-mix(in srgb, var(--muted) 14%, transparent)'
                        : undefined;
            const tag =
              o.mark === 'gone'
                ? 'đã xoá'
                : o.mark === 'new'
                  ? 'mới'
                  : sk >= 0
                    ? `OFFSET bỏ #${sk + 1}`
                    : hl
                      ? '→ trả về'
                      : o.mark === 'edit'
                        ? 'vừa sửa'
                        : '';
            return (
              <tr key={o.id} style={{ background: bg, textDecoration: o.mark === 'gone' ? 'line-through' : undefined, opacity: sk >= 0 ? 0.75 : 1 }}>
                <td style={{ ...cell, fontWeight: 700 }}>{o.id}</td>
                <td style={cell}>{o.status}</td>
                <td style={cell}>{o.total}</td>
                <td style={{ ...cell, color: o.note == null ? 'var(--muted)' : o.mark === 'edit' ? 'var(--c-kernel)' : undefined }}>
                  {o.note ?? 'null'}
                </td>
                <td style={cell}>{o.at}</td>
                <td style={{ ...cell, fontFamily: 'var(--hand)', fontSize: 13.5, color: sk >= 0 ? 'var(--muted)' : o.mark === 'gone' || o.mark === 'err' ? 'var(--c-danger)' : 'var(--c-ok)' }}>
                  {tag}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function PagesView({ pages }: { pages: PageGot[] }) {
  const seen = new Map<number, number>();
  pages.forEach((p) => p.ids.forEach((id) => seen.set(id, (seen.get(id) ?? 0) + 1)));
  const total = pages.reduce((a, p) => a + p.ids.length, 0);
  const dups = [...seen].filter(([, n]) => n > 1).map(([id]) => id);
  return (
    <div className={`minitable tone-${dups.length ? 'danger' : 'ok'}`} style={{ height: '100%', boxSizing: 'border-box' }}>
      <div className="minitable-title">Client đã nhận (app đang hiển thị)</div>
      <div style={{ padding: '4px 8px', display: 'flex', flexDirection: 'column', gap: 5 }}>
        {pages.map((p, i) => {
          const before = new Set(pages.slice(0, i).flatMap((q) => q.ids));
          return (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ width: 76, color: 'var(--muted)' }}>{p.label}</span>
              {p.ids.length === 0 && <span style={{ color: 'var(--muted)' }}>(rỗng)</span>}
              {p.ids.map((id) => {
                const d = before.has(id);
                return (
                  <span
                    key={id}
                    style={{
                      fontFamily: 'var(--mono)',
                      fontSize: 12,
                      padding: '1px 7px',
                      borderRadius: 8,
                      border: `1.5px solid ${d ? 'var(--c-danger)' : 'var(--c-ok)'}`,
                      background: d ? 'color-mix(in srgb, var(--c-danger) 25%, transparent)' : 'transparent',
                    }}
                  >
                    {id}
                    {d ? ' trùng' : ''}
                  </span>
                );
              })}
            </div>
          );
        })}
        <div style={{ color: dups.length ? 'var(--c-danger)' : 'var(--muted)' }}>
          {total} phần tử, {seen.size} đơn khác nhau{dups.length ? ` → trùng ${dups.join(', ')}` : ', không trùng'}
        </div>
      </div>
    </div>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const cur = CODES.find((c) => c.c === s.code);
  const codeTone = (c: number) => (c < 300 ? 'ok' : 'danger');
  const th: CSSProperties = { padding: '3px 6px', textAlign: 'center' };
  const wireText = s.wire.split('?')[0];
  return (
    <Stage label="Thiết kế REST API">
      <Box x={20} y={14} w={124} h={52} title="Client" sub="app · user 7" tone="app" active={!!s.method} />
      <Box x={346} y={14} w={124} h={52} title="orders-api" sub="HTTP API /v1" tone="kernel" />
      <Wire from={[146, 50]} to={[344, 50]} arrow="both" tone={s.code ? codeTone(s.code) : 'muted'} active={!!s.method} />
      <text x={245} y={38} textAnchor="middle" className="label mono" fontSize={11}>
        {wireText.length > 27 ? wireText.slice(0, 26) + '…' : wireText}
      </text>

      <Html x={20} y={76} w={450} h={152}>
        <CardView card={s.req} h={152} />
      </Html>
      <Html x={20} y={236} w={450} h={184}>
        <CardView card={s.res} h={184} />
      </Html>

      <Html x={490} y={14} w={450} h={262}>
        <OrdersTable s={s} />
      </Html>
      <Html x={490} y={284} w={450} h={136}>
        {s.pages ? <PagesView pages={s.pages} /> : <CardView card={s.panel} h={136} monoLines={false} />}
      </Html>

      {/* Method: safe / idempotent */}
      <Html x={20} y={430} w={450} h={102}>
        <div className="minitable tone-kernel" style={{ height: '100%', boxSizing: 'border-box' }}>
          <table>
            <thead>
              <tr>
                <th style={{ padding: '3px 8px' }}>method</th>
                {METHODS.map((m) => (
                  <th
                    key={m.m}
                    style={{
                      ...th,
                      fontFamily: 'var(--mono)',
                      fontSize: 12,
                      color: s.method === m.m ? 'var(--text)' : undefined,
                      fontWeight: s.method === m.m ? 700 : 400,
                      background: s.method === m.m ? 'color-mix(in srgb, var(--c-kernel) 30%, transparent)' : undefined,
                    }}
                  >
                    {m.m}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(['safe', 'idem'] as const).map((k) => (
                <tr key={k}>
                  <td style={{ fontFamily: 'var(--hand)', fontSize: 14 }}>{k === 'safe' ? 'safe (không đổi dữ liệu)' : 'idempotent (N lần = 1 lần)'}</td>
                  {METHODS.map((m) => {
                    const v = m[k];
                    return (
                      <td
                        key={m.m}
                        style={{
                          textAlign: 'center',
                          color: v === true ? 'var(--c-ok)' : v === false ? 'var(--c-danger)' : 'var(--c-kernel)',
                          background: s.method === m.m ? 'color-mix(in srgb, var(--c-kernel) 18%, transparent)' : undefined,
                        }}
                      >
                        {v === true ? '✓' : v === false ? '✗' : v}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Html>

      {/* Status code */}
      <Html x={490} y={430} w={450} h={102}>
        <div className={`minitable tone-${cur ? codeTone(cur.c) : 'muted'}`} style={{ height: '100%', boxSizing: 'border-box', padding: '6px 8px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
            {CODES.map((c) => {
              const on = c.c === s.code;
              const col = c.c < 300 ? 'var(--c-ok)' : 'var(--c-danger)';
              return (
                <span
                  key={c.c}
                  style={{
                    fontFamily: 'var(--mono)',
                    fontSize: 12,
                    padding: '1px 8px',
                    borderRadius: 9,
                    border: `1.5px solid ${col}`,
                    background: on ? col : 'transparent',
                    color: on ? 'var(--bg)' : col,
                    fontWeight: on ? 700 : 400,
                  }}
                >
                  {c.c}
                </span>
              );
            })}
          </div>
          <div style={{ marginTop: 6, fontSize: 15 }}>
            {cur ? (
              <>
                <b>{cur.c}</b> {cur.t}
              </>
            ) : (
              <span style={{ color: 'var(--muted)' }}>2xx thành công · 4xx lỗi do client · 5xx lỗi do server</span>
            )}
          </div>
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao phải "thiết kế" API?</h2>
      <p>
        API là hợp đồng giữa bạn và mọi client: app mobile đã phát hành không sửa lại được, đối tác tích hợp xong là không muốn đụng vào. Một
        API dễ đoán (URL nhất quán, method đúng nghĩa, status code đúng, lỗi cùng một hình dạng) giúp client viết ít code xử lý đặc biệt, giúp
        proxy/CDN/thư viện HTTP làm đúng việc của chúng (cache, retry), và giúp bạn đổi bên trong mà không làm vỡ bên ngoài.
      </p>

      <h2>Resource và URL</h2>
      <ul>
        <li>
          URL chỉ <b>thứ gì</b> (danh từ số nhiều): <code>/orders</code>, <code>/orders/104</code>, <code>/orders/104/items</code>. Method
          nói <b>làm gì</b>.
        </li>
        <li>
          Lọc, sắp xếp, phân trang, chọn field nằm trong query: <code>/orders?status=paid&amp;sort=-created_at&amp;limit=20</code>.
        </li>
        <li>
          Hành động không vừa CRUD (huỷ đơn, gửi lại email) thì có hai lựa chọn: coi nó là thay đổi trạng thái (<code>PATCH {'{"status":"cancelled"}'}</code>)
          hoặc tạo một resource con: <code>POST /orders/104/cancellation</code>. Tránh <code>/cancelOrder</code>.
        </li>
        <li>Lồng tối đa 1-2 cấp. <code>/users/7/orders/104/items/3</code> là quá sâu: đơn 104 đã có id riêng.</li>
      </ul>

      <h2>Method: safe và idempotent</h2>
      <table>
        <thead>
          <tr>
            <th>Method</th>
            <th>Ý nghĩa</th>
            <th>Safe</th>
            <th>Idempotent</th>
            <th>Thành công thường trả</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>GET</td>
            <td>đọc</td>
            <td>✓</td>
            <td>✓</td>
            <td>200 (304 nếu dùng ETag)</td>
          </tr>
          <tr>
            <td>POST</td>
            <td>tạo resource con / chạy hành động</td>
            <td>✗</td>
            <td>✗</td>
            <td>201 + Location, 202</td>
          </tr>
          <tr>
            <td>PUT</td>
            <td>thay toàn bộ (hoặc tạo tại URL cho trước)</td>
            <td>✗</td>
            <td>✓</td>
            <td>200, 204, 201</td>
          </tr>
          <tr>
            <td>PATCH</td>
            <td>sửa một phần</td>
            <td>✗</td>
            <td>không đảm bảo</td>
            <td>200, 204</td>
          </tr>
          <tr>
            <td>DELETE</td>
            <td>xoá</td>
            <td>✗</td>
            <td>✓</td>
            <td>204, 202</td>
          </tr>
        </tbody>
      </table>
      <p>
        <b>Safe</b>: không đổi trạng thái server, nên được cache, prefetch, gọi bởi crawler. <b>Idempotent</b>: gọi N lần để lại{' '}
        <b>trạng thái</b> giống gọi 1 lần (response có thể khác, như DELETE lần 2 trả 404). Tính chất này quyết định client, proxy, load
        balancer có được <b>tự retry</b> khi mất kết nối hay không. POST không idempotent nên cần{' '}
        <a href="#/lesson/idempotency-key">Idempotency-Key</a> cho thanh toán, tạo đơn.
      </p>

      <h2>Status code hay dùng</h2>
      <table>
        <thead>
          <tr>
            <th>Code</th>
            <th>Khi nào</th>
            <th>Hay nhầm với</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>200 / 201 / 204</td>
            <td>thành công / đã tạo (kèm Location) / thành công không body</td>
            <td>trả 200 cho mọi thứ kể cả lỗi</td>
          </tr>
          <tr>
            <td>400</td>
            <td>request không đọc được: JSON hỏng, kiểu sai, thiếu param</td>
            <td>422</td>
          </tr>
          <tr>
            <td>401</td>
            <td>chưa xác thực: thiếu token, token sai hoặc hết hạn</td>
            <td>403</td>
          </tr>
          <tr>
            <td>403</td>
            <td>đã xác thực nhưng không có quyền</td>
            <td>404 (dùng 404 để giấu sự tồn tại cũng được)</td>
          </tr>
          <tr>
            <td>404</td>
            <td>resource không tồn tại</td>
            <td>trả 200 với body rỗng</td>
          </tr>
          <tr>
            <td>409</td>
            <td>xung đột trạng thái: huỷ đơn đã giao, email đã tồn tại</td>
            <td>412 (If-Match sai phiên bản), 422</td>
          </tr>
          <tr>
            <td>422</td>
            <td>đọc được nhưng vi phạm quy tắc nghiệp vụ</td>
            <td>400</td>
          </tr>
          <tr>
            <td>429</td>
            <td>vượt rate limit, kèm Retry-After</td>
            <td>503</td>
          </tr>
          <tr>
            <td>500 / 502 / 503 / 504</td>
            <td>lỗi server / upstream hỏng / quá tải, bảo trì / upstream timeout</td>
            <td>trả 500 cho lỗi validate</td>
          </tr>
        </tbody>
      </table>

      <h2>Body lỗi: một hình dạng cho mọi lỗi</h2>
      <pre>
        <code>{`HTTP/1.1 422 Unprocessable Content
Content-Type: application/problem+json

{
  "type": "https://api.shop.vn/errors/validation_failed",
  "title": "Invalid order",
  "status": 422,
  "detail": "2 fields are invalid",
  "instance": "/v1/orders",
  "trace_id": "4bf92f3577b34da6",
  "errors": [{ "field": "items[0].qty", "msg": "must be > 0" }]
}`}</code>
      </pre>
      <p>
        <code>type</code> là mã máy đọc (client <code>switch</code> theo nó, không parse <code>title</code>). <code>trace_id</code> để người
        dùng báo lỗi và bạn tìm log (bài <a href="#/lesson/logging-tracing">Logging & tracing</a>). Không bao giờ trả stack trace hay câu SQL
        ra ngoài.
      </p>

      <h2>Phân trang: offset vs cursor</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Offset (<code>?offset=40&amp;limit=20</code>)</th>
            <th>Cursor / keyset (<code>?cursor=eyJpZCI6…</code>)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>SQL</td>
            <td>
              <code>ORDER BY id DESC LIMIT 20 OFFSET 40</code>
            </td>
            <td>
              <code>WHERE id &lt; :last ORDER BY id DESC LIMIT 21</code>
            </td>
          </tr>
          <tr>
            <td>Có chèn/xoá giữa hai lần gọi</td>
            <td>trùng hoặc sót dòng</td>
            <td>ổn định</td>
          </tr>
          <tr>
            <td>Trang sâu</td>
            <td>chậm dần (đọc rồi vứt N dòng)</td>
            <td>nhanh đều (một lần tìm trên index)</td>
          </tr>
          <tr>
            <td>Nhảy tới trang 37, hiện tổng số trang</td>
            <td>được</td>
            <td>không (chỉ trước/sau)</td>
          </tr>
          <tr>
            <td>Hợp với</td>
            <td>trang admin nhỏ, báo cáo có số trang</td>
            <td>feed, cuộn vô hạn, API công khai, đồng bộ dữ liệu</td>
          </tr>
        </tbody>
      </table>
      <p>
        Cursor phải dựa trên cột (hoặc bộ cột) <b>duy nhất và có thứ tự</b>. Sắp theo <code>created_at</code> thì dùng cặp{' '}
        <code>(created_at, id)</code>: <code>WHERE (created_at, id) &lt; (:ts, :id)</code>, kèm index <code>(user_id, created_at DESC, id DESC)</code>.
        Mã hoá cursor (base64 JSON, có thể ký HMAC) để client coi nó là chuỗi mờ, bạn đổi bên trong mà không phá client.
      </p>

      <h2>Versioning</h2>
      <ul>
        <li>
          Đặt version từ ngày đầu: <code>/v1/...</code> (phổ biến, dễ định tuyến ở gateway) hoặc header <code>Accept</code> / tham số ngày
          kiểu Stripe (<code>Stripe-Version: 2024-06-20</code>).
        </li>
        <li>Chỉ tăng version khi có thay đổi phá vỡ. Thêm field, thêm endpoint thì không cần.</li>
        <li>
          Khi khai tử: header <code>Deprecation</code>, <code>Sunset</code>, đo traffic theo version, báo trước, rồi mới tắt.
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>Trả 200 kèm <code>{'{"success": false}'}</code>: monitor đếm 5xx/4xx không thấy lỗi, client và proxy retry sai.</li>
        <li>GET có tác dụng phụ (GET /logout, GET /delete): bị prefetch, crawler hoặc thẻ &lt;img&gt; kích hoạt.</li>
        <li>Endpoint list không có limit tối đa: một client gọi <code>?limit=1000000</code> là sập database.</li>
        <li>Dùng PUT nhưng client chỉ gửi vài field: các field còn lại bị xoá về null.</li>
        <li>Quên kiểm tra chủ sở hữu từng resource (IDOR): đổi id trên URL là xem được đơn người khác.</li>
        <li>Lộ id tự tăng ra ngoài làm đối thủ đếm được số đơn mỗi ngày; cân nhắc UUIDv7 hoặc ULID cho id công khai.</li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Xem status, header (Location, ETag, Retry-After...)
curl -i -X POST https://api.example.com/v1/orders \\
     -H 'Content-Type: application/json' -d '{"items":[{"sku":"AO-01","qty":2}]}'

# Kiểm tra ETag / 304
curl -i https://api.example.com/v1/orders/104 -H 'If-None-Match: "v3"'

# So sánh offset sâu và keyset trong Postgres
EXPLAIN ANALYZE SELECT * FROM orders ORDER BY id DESC LIMIT 20 OFFSET 100000;
EXPLAIN ANALYZE SELECT * FROM orders WHERE id < 4211 ORDER BY id DESC LIMIT 21;`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/http-basics">HTTP cơ bản</a>, <a href="#/lesson/auth-session-jwt">Session vs JWT</a>,{' '}
        <a href="#/lesson/idempotency-key">Idempotency key</a>, <a href="#/lesson/rate-limiting">Rate limiting</a>,{' '}
        <a href="#/lesson/indexing">Index</a>, <a href="#/lesson/web-security">Bảo mật web</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'rest-api-design',
  section: 'api',
  order: 701,
  level: 'Junior',
  title: 'Thiết kế REST API: resource, status code, phân trang',
  short: 'Thiết kế REST API',
  summary:
    'Đặt tên resource, chọn method và status code, phân trang bằng cursor, versioning, và vì sao GET phải an toàn còn PUT phải idempotent.',
  code: [
    { name: 'routes', lang: 'go', source: '', variants: ROUTES, caption: 'Các route của orders-api' },
    { name: 'pagination.sql', lang: 'sql', source: SQL, caption: 'Offset vs cursor trong SQL' },
  ],
  inputs: [
    {
      key: 'pager',
      label: 'Kiểu phân trang',
      type: 'select',
      options: [
        { value: 'offset', label: 'Offset (?offset=3)' },
        { value: 'cursor', label: 'Cursor / keyset (?cursor=…)' },
      ],
    },
    { key: 'insert', label: 'Có đơn mới chen vào giữa hai trang', type: 'toggle', hint: 'Mô phỏng dữ liệu thay đổi trong lúc user đang lướt' },
  ],
  defaults: { pager: 'offset', insert: true },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Request / client' },
    { tone: 'ok', label: '2xx, dòng được trả về' },
    { tone: 'danger', label: '4xx, dữ liệu trùng / lỗi' },
    { tone: 'kernel', label: 'Method, dòng vừa sửa' },
    { tone: 'hw', label: 'Bảng trong database' },
  ],
};

export default lesson;
