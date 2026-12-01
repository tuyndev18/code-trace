import type { ReactNode } from 'react';
import type { CodeFile, LogEntry, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Change = 'add_field' | 'rename' | 'type' | 'required' | 'enum' | 'semantic';
type Strat = 'inplace' | 'additive' | 'newversion';
type Res = 'ok' | 'crash' | 'r400' | 'blank' | 'wrong';
type Mark = ' ' | '+' | '-';

interface Outcome {
  kind: Res;
  pill: string;
  log: string;
}

type Bottom =
  | { kind: 'readers' }
  | { kind: 'classify' }
  | { kind: 'impact' }
  | { kind: 'decay'; upto: number; force: boolean; sunset: boolean }
  | { kind: 'schemes' }
  | { kind: 'pact' };

interface S {
  deployed: boolean;
  called: boolean[];
  pkt: { c: number; text: string; tone: Tone; x: number } | null;
  dto1: 'normal' | 'changed' | 'expanded' | 'frozen';
  v2: boolean;
  deprec: boolean;
  gone: boolean;
  v33: boolean;
  json: { title: string; tone: Tone; lines: [string, Mark][] };
  bottom: Bottom;
}

const CLIENTS = [
  { name: 'App 3.2', sub: 'tolerant reader', tone: 'app' as Tone },
  { name: 'App 3.0', sub: 'ignoreUnknownKeys', tone: 'net' as Tone },
  { name: 'App 2.8', sub: 'Json {} mặc định', tone: 'kernel' as Tone },
];
const MIX: Record<string, number[]> = { normal: [55, 30, 15], tail: [30, 25, 45] };
const RPM = 12000; // request/phút vào GET /v1/orders/{id}
const RATE = [0.3, 0.15, 0.02]; // tỉ lệ người dùng tự cập nhật mỗi tuần
const FORCE_W = 8;
const SUNSET_W = 12;

const CH_LABEL: Record<Change, string> = {
  add_field: 'Thêm trường discount vào response',
  rename: 'Đổi tên name → fullName',
  type: 'Đổi kiểu price: số → chuỗi',
  required: 'Request: addressId thành bắt buộc',
  enum: 'Thêm giá trị enum status = REFUNDING',
  semantic: 'Đổi nghĩa price: gồm VAT → chưa VAT',
};
const NEW_KEY: Record<Change, string> = {
  add_field: 'discount',
  rename: 'fullName',
  type: 'priceDecimal',
  required: 'addressId',
  enum: 'refundState',
  semantic: 'priceExVat',
};

function outcome(ch: Change, st: Strat, c: number): Outcome {
  const ok: Outcome = { kind: 'ok', pill: '✓ 200, hiển thị đúng', log: '200 → parse OK' };
  if (st === 'newversion') return { ...ok, log: '200 /v1 (đóng băng) → parse OK' };
  if (ch === 'required') {
    if (st === 'additive') return { kind: 'ok', pill: '✓ 201, địa chỉ mặc định', log: '201 Created (addressId vắng → địa chỉ mặc định)' };
    return c === 0
      ? { kind: 'ok', pill: '✓ 201 (đã gửi addressId)', log: '201 Created' }
      : { kind: 'r400', pill: '✗ 400: thiếu addressId', log: '← 400 {"error":"addressId is required"}' };
  }
  const unknownKey = (k: string): Outcome => ({
    kind: 'crash',
    pill: `✗ key lạ '${k}'`,
    log: `JsonDecodingException: Encountered an unknown key '${k}'`,
  });
  if (st === 'additive') return c === 2 ? unknownKey(NEW_KEY[ch]) : ok;
  // sửa tại chỗ
  switch (ch) {
    case 'add_field':
      return c === 2 ? unknownKey('discount') : ok;
    case 'rename':
      return c === 0
        ? { kind: 'blank', pill: '⚠ tên người nhận trống', log: 'thiếu name → dùng mặc định "" (không lỗi nào)' }
        : c === 1
          ? { kind: 'crash', pill: "✗ crash: thiếu 'name'", log: "MissingFieldException: Field 'name' is required" }
          : unknownKey('fullName');
    case 'type':
      return { kind: 'crash', pill: '✗ crash: price sai kiểu', log: 'JsonDecodingException tại $.price: chuỗi "129600.00", cần Long' };
    case 'enum':
      return c === 0
        ? { kind: 'ok', pill: '✓ REFUNDING → UNKNOWN', log: 'enum lạ → UNKNOWN, hiện "Đang xử lý"' }
        : { kind: 'crash', pill: '✗ crash: enum lạ', log: "Status does not contain element with name 'REFUNDING'" };
    default:
      return { kind: 'wrong', pill: '⚠ giá hiện 120.000 ₫', log: '200 OK, không lỗi; giá hiện 120.000 ₫ thay vì 129.600 ₫' };
  }
}
const RES_TONE: Record<Res, Tone> = { ok: 'ok', crash: 'danger', r400: 'danger', blank: 'kernel', wrong: 'kernel' };

/** Phần trăm lưu lượng /v1 (so với tuần 0) theo từng nhóm phiên bản. */
function v1Share(mix: number[], w: number, force: boolean, sunset: boolean) {
  if (sunset && w >= SUNSET_W) return [0, 0, 0];
  return mix.map((sh, i) => sh * Math.pow(1 - RATE[i], w) * (force && w > FORCE_W ? Math.pow(0.3, w - FORCE_W) : 1));
}
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const pct = (x: number) => (x >= 10 ? x.toFixed(0) : x >= 1 ? x.toFixed(1) : x.toFixed(2));

/* ---------------- JSON ---------------- */

const J = (t: string, m: Mark = ' '): [string, Mark] => [t, m];
const BASE_JSON: [string, Mark][] = [J('{'), J('  "id": 1042,'), J('  "name": "Lan Phạm",'), J('  "price": 129600,'), J('  "status": "PAID"'), J('}')];

function changedJson(ch: Change, st: Strat): { title: string; lines: [string, Mark][] } {
  const inplace = st !== 'additive';
  const head = J('  "id": 1042,');
  switch (ch) {
    case 'add_field':
      return {
        title: 'GET /v1/orders/1042',
        lines: [J('{'), head, J('  "name": "Lan Phạm",'), J('  "price": 129600,'), J('  "status": "PAID",'), J('  "discount": 10000', '+'), J('}')],
      };
    case 'rename':
      return inplace
        ? { title: 'GET /v1/orders/1042', lines: [J('{'), head, J('  "name": "Lan Phạm",', '-'), J('  "fullName": "Lan Phạm",', '+'), J('  "price": 129600,'), J('  "status": "PAID"'), J('}')] }
        : { title: 'GET /v1/orders/1042 (expand)', lines: [J('{'), head, J('  "name": "Lan Phạm",'), J('  "fullName": "Lan Phạm",', '+'), J('  "price": 129600,'), J('  "status": "PAID"'), J('}')] };
    case 'type':
      return inplace
        ? { title: 'GET /v1/orders/1042', lines: [J('{'), head, J('  "name": "Lan Phạm",'), J('  "price": 129600,', '-'), J('  "price": "129600.00",', '+'), J('  "status": "PAID"'), J('}')] }
        : { title: 'GET /v1/orders/1042 (expand)', lines: [J('{'), head, J('  "name": "Lan Phạm",'), J('  "price": 129600,'), J('  "priceDecimal": "129600.00",', '+'), J('  "status": "PAID"'), J('}')] };
    case 'required':
      return inplace
        ? {
            title: 'POST /v1/orders (App 3.0, 2.8)',
            lines: [J('{ "items": [{"sku":"A12","qty":1}] }'), J(''), J('← 400 Bad Request', '-'), J('{ "error": "addressId is required" }', '-')],
          }
        : {
            title: 'POST /v1/orders (App 3.0, 2.8)',
            lines: [J('{ "items": [{"sku":"A12","qty":1}] }'), J(''), J('← 201 Created', '+'), J('addressId vắng → địa chỉ mặc định', '+'), J('của tài khoản (đọc khoan dung)', '+')],
          };
    case 'enum':
      return inplace
        ? { title: 'GET /v1/orders/1042 (đang hoàn tiền)', lines: [J('{'), head, J('  "name": "Lan Phạm",'), J('  "price": 129600,'), J('  "status": "PAID"', '-'), J('  "status": "REFUNDING"', '+'), J('}')] }
        : {
            title: 'GET /v1/orders/1042 (expand)',
            lines: [J('{'), head, J('  "name": "Lan Phạm",'), J('  "price": 129600,'), J('  "status": "CANCELLED",'), J('  "refundState": "REFUNDING"', '+'), J('}')],
          };
    default:
      return inplace
        ? { title: 'GET /v1/orders/1042', lines: [J('{'), head, J('  "name": "Lan Phạm",'), J('  "price": 129600,  ← gồm VAT', '-'), J('  "price": 120000,  ← chưa VAT', '+'), J('  "status": "PAID"'), J('}')] }
        : { title: 'GET /v1/orders/1042 (expand)', lines: [J('{'), head, J('  "name": "Lan Phạm",'), J('  "price": 129600,'), J('  "priceExVat": 120000,', '+'), J('  "status": "PAID"'), J('}')] };
  }
}

function v2Json(ch: Change): [string, Mark][] {
  if (ch === 'required') return [J('POST /v2/orders'), J('{ "items": [...], "addressId": 77 }'), J(''), J('thiếu addressId → 400 (chỉ ở v2)', '+')];
  const name = ch === 'rename' ? J('  "fullName": "Lan Phạm",', '+') : J('  "name": "Lan Phạm",');
  const price =
    ch === 'type' ? J('  "price": "129600.00",', '+') : ch === 'semantic' ? J('  "price": 120000,  ← chưa VAT', '+') : J('  "price": 129600,');
  const status = ch === 'enum' ? J('  "status": "REFUNDING"', '+') : J('  "status": "PAID"');
  const extra = ch === 'add_field' ? [J('  "discount": 10000,', '+')] : [];
  return [J('{'), J('  "id": 1042,'), name, price, ...extra, status, J('}')];
}

/* ---------------- Code ---------------- */

const SERVER: CodeFile['variants'] = {
  go: {
    file: 'orders.go',
    source: `// orders.go: một OrderService, hai DTO cho /v1 và /v2 (net/http, Go 1.22+)
type OrderV1 struct { «v1dto»
	ID     int64  \`json:"id"\`
	Name   string \`json:"name"\`   // v1 đóng băng: tên, kiểu, nghĩa cũ «v1dto»
	Price  int64  \`json:"price"\`  // VND, đã gồm VAT «v1dto»
	Status string \`json:"status"\` // chỉ PAID | SHIPPED | CANCELLED «v1dto»
}
type OrderV2 struct { «v2dto»
	ID       int64  \`json:"id"\`
	FullName string \`json:"fullName"\` «v2dto»
	Price    string \`json:"price"\`  // "129600.00": số thập phân dạng chuỗi «v2dto»
	Status   string \`json:"status"\` // có thêm REFUNDING «v2dto»
}
func toV1(o Order) OrderV1 { «v1dto»
	st := o.Status
	if st == "REFUNDING" { st = "CANCELLED" } // client v1 không biết giá trị mới «enum»
	return OrderV1{o.ID, o.Recipient, o.Price.IntPart(), st} «v1dto»
}
mux.HandleFunc("GET /v1/orders/{id}", func(w http.ResponseWriter, r *http.Request) { «route1»
	w.Header().Set("Deprecation", "@1796083200")              // từ 2026-12-01 «deprec»
	w.Header().Set("Sunset", "Mon, 01 Mar 2027 00:00:00 GMT") // ngày tắt v1 «deprec»
	v1Calls.WithLabelValues(r.Header.Get("X-App-Version")).Inc() // ai còn gọi v1? «metric»
	o, _ := orders.Get(r.Context(), r.PathValue("id")) // một service cho cả hai bản «svc»
	json.NewEncoder(w).Encode(toV1(o)) «route1»
})
mux.HandleFunc("GET /v2/orders/{id}", func(w http.ResponseWriter, r *http.Request) { «route2»
	o, _ := orders.Get(r.Context(), r.PathValue("id")) «route2,svc»
	json.NewEncoder(w).Encode(OrderV2{o.ID, o.Recipient, o.Price.StringFixed(2), o.Status}) «route2,v2dto»
})
mux.HandleFunc("POST /v1/orders", func(w http.ResponseWriter, r *http.Request) { «tolerant»
	var in struct { Items []Item; AddressID *int64 \`json:"addressId"\` } // trường lạ: encoding/json bỏ qua «tolerant»
	json.NewDecoder(r.Body).Decode(&in) «tolerant»
	if in.AddressID == nil { in.AddressID = defaultAddress(r) } // v1: không bắt buộc «tolerant»
	json.NewEncoder(w).Encode(toV1(orders.Create(r.Context(), in.Items, *in.AddressID))) «tolerant»
})
`,
  },
  node: {
    file: 'orders.ts',
    source: `// orders.ts: một OrderService, hai DTO cho /v1 và /v2 (express)
const toV1 = (o: Order) => ({ «v1dto»
  id: o.id,
  name: o.recipient,                  // v1 đóng băng: tên, kiểu, nghĩa cũ «v1dto»
  price: Math.trunc(o.priceInclVat),  // số, VND đã gồm VAT «v1dto»
  status: o.status === "REFUNDING" ? "CANCELLED" : o.status, // v1 không biết giá trị mới «enum»
});
const toV2 = (o: Order) => ({ «v2dto»
  id: o.id,
  fullName: o.recipient, «v2dto»
  price: o.priceInclVat.toFixed(2),   // "129600.00": số thập phân dạng chuỗi «v2dto»
  status: o.status,                   // có thêm REFUNDING «v2dto»
});
const deprecated: RequestHandler = (req, res, next) => { «deprec»
  res.set("Deprecation", "@1796083200");               // từ 2026-12-01 «deprec»
  res.set("Sunset", "Mon, 01 Mar 2027 00:00:00 GMT");  // ngày tắt v1 «deprec»
  v1Calls.inc({ app: req.get("X-App-Version") ?? "unknown" }); // ai còn gọi v1? «metric»
  next();
};
app.get("/v1/orders/:id", deprecated, async (req, res) => { «route1»
  res.json(toV1(await orders.get(req.params.id))); // một service cho cả hai bản «route1,svc»
});
app.get("/v2/orders/:id", async (req, res) => { «route2»
  res.json(toV2(await orders.get(req.params.id))); «route2,svc»
});
app.post("/v1/orders", deprecated, async (req, res) => { «tolerant»
  const { items, addressId } = req.body;   // chỉ lấy trường cần, trường lạ bỏ qua «tolerant»
  const addr = addressId ?? (await addresses.defaultFor(req.user.id)); // v1: không bắt buộc «tolerant»
  res.status(201).json(toV1(await orders.create(req.user.id, items, addr))); «tolerant»
});
`,
  },
  java: {
    file: 'OrderController.java',
    source: `// OrderController.java: một OrderService, hai DTO cho /v1 và /v2 (Spring Boot)
record OrderV1(long id, String name, long price, String status) { «v1dto»
    static OrderV1 of(Order o) { «v1dto»
        var st = o.status() == Status.REFUNDING ? "CANCELLED" : o.status().name(); // v1 không biết giá trị mới «enum»
        return new OrderV1(o.id(), o.recipient(), o.price().longValue(), st); // tên, kiểu, nghĩa cũ «v1dto»
    }
}
record OrderV2(long id, String fullName, String price, Status status) { «v2dto»
    static OrderV2 of(Order o) { «v2dto»
        return new OrderV2(o.id(), o.recipient(), o.price().setScale(2, RoundingMode.HALF_UP).toPlainString(), o.status()); «v2dto»
    }
}
record CreateOrderV1(List<Item> items, Long addressId) {} // Spring Boot: trường lạ bị bỏ qua «tolerant»

@GetMapping("/v1/orders/{id}") «route1»
ResponseEntity<OrderV1> getV1(@PathVariable long id, «route1»
                              @RequestHeader(value = "X-App-Version", defaultValue = "unknown") String app) {
    registry.counter("api.v1.calls", "app", app).increment(); // ai còn gọi v1? «metric»
    return ResponseEntity.ok() «route1»
        .header("Deprecation", "@1796083200")              // từ 2026-12-01 «deprec»
        .header("Sunset", "Mon, 01 Mar 2027 00:00:00 GMT") // ngày tắt v1 «deprec»
        .body(OrderV1.of(orders.get(id))); // một service cho cả hai bản «svc»
}
@GetMapping("/v2/orders/{id}") «route2»
OrderV2 getV2(@PathVariable long id) { return OrderV2.of(orders.get(id)); } «route2,svc»

@PostMapping("/v1/orders") «tolerant»
OrderV1 createV1(@RequestBody CreateOrderV1 in, @AuthenticationPrincipal User u) { «tolerant»
    long addr = in.addressId() != null ? in.addressId() : addresses.defaultFor(u); // v1: không bắt buộc «tolerant»
    return OrderV1.of(orders.create(u, in.items(), addr)); «tolerant»
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: một OrderService, hai DTO cho /v1 và /v2 (ASP.NET Core minimal API)
record OrderV1(long Id, string Name, long Price, string Status) «v1dto»
{
    public static OrderV1 From(Order o) => new(o.Id, o.Recipient, (long)o.Price, // tên, kiểu, nghĩa cũ «v1dto»
        o.Status == "REFUNDING" ? "CANCELLED" : o.Status); // v1 không biết giá trị mới «enum»
}
record OrderV2(long Id, string FullName, string Price, string Status) «v2dto»
{
    public static OrderV2 From(Order o) => «v2dto»
        new(o.Id, o.Recipient, o.Price.ToString("F2", CultureInfo.InvariantCulture), o.Status); «v2dto»
}
record CreateOrderV1(List<Item> Items, long? AddressId); // System.Text.Json bỏ qua trường lạ «tolerant»

var v1 = app.MapGroup("/v1").AddEndpointFilter(async (ctx, next) => «deprec»
{
    var http = ctx.HttpContext;
    http.Response.Headers["Deprecation"] = "@1796083200";              // từ 2026-12-01 «deprec»
    http.Response.Headers["Sunset"] = "Mon, 01 Mar 2027 00:00:00 GMT"; // ngày tắt v1 «deprec»
    v1Calls.Add(1, new KeyValuePair<string, object?>("app", http.Request.Headers["X-App-Version"].ToString())); // ai còn gọi v1? «metric»
    return await next(ctx);
});
v1.MapGet("/orders/{id}", async (long id, OrderService orders) => «route1»
    OrderV1.From(await orders.GetAsync(id))); // một service cho cả hai bản «route1,svc»
app.MapGet("/v2/orders/{id}", async (long id, OrderService orders) => «route2»
    OrderV2.From(await orders.GetAsync(id))); «route2,svc»
v1.MapPost("/orders", async (CreateOrderV1 input, ClaimsPrincipal user, OrderService orders) => «tolerant»
{
    var addr = input.AddressId ?? await addresses.DefaultForAsync(user); // v1: không bắt buộc «tolerant»
    return OrderV1.From(await orders.CreateAsync(user, input.Items, addr)); «tolerant»
});
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: một OrderService, hai DTO cho /v1 và /v2 (axum + serde)
#[derive(Serialize)] «v1dto»
struct OrderV1 { id: i64, name: String, price: i64, status: String } // tên, kiểu, nghĩa cũ «v1dto»
#[derive(Serialize)] #[serde(rename_all = "camelCase")] «v2dto»
struct OrderV2 { id: i64, full_name: String, price: String, status: String } // price: "129600.00" «v2dto»
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] // serde mặc định bỏ qua trường lạ «tolerant»
struct CreateOrderV1 { items: Vec<Item>, address_id: Option<i64> } «tolerant»

fn to_v1(o: Order) -> OrderV1 { «v1dto»
    let status = if o.status == "REFUNDING" { "CANCELLED".into() } else { o.status }; // v1 không biết giá trị mới «enum»
    OrderV1 { id: o.id, name: o.recipient, price: o.price.trunc().to_i64().unwrap(), status } «v1dto»
}
async fn get_v1(State(st): State<App>, Path(id): Path<i64>, headers: HeaderMap) -> impl IntoResponse { «route1»
    let app = headers.get("x-app-version").and_then(|v| v.to_str().ok()).unwrap_or("unknown");
    counter!("api_v1_calls", "app" => app.to_string()).increment(1); // ai còn gọi v1? «metric»
    let o = st.orders.get(id).await; // một service cho cả hai bản «svc»
    ([("deprecation", "@1796083200"), // từ 2026-12-01 «deprec»
      ("sunset", "Mon, 01 Mar 2027 00:00:00 GMT")], Json(to_v1(o))) // ngày tắt v1 «deprec,route1»
}
async fn get_v2(State(st): State<App>, Path(id): Path<i64>) -> Json<OrderV2> { «route2»
    let o = st.orders.get(id).await; «route2,svc»
    Json(OrderV2 { id: o.id, full_name: o.recipient, price: format!("{:.2}", o.price), status: o.status }) «v2dto»
}
async fn create_v1(State(st): State<App>, user: User, Json(input): Json<CreateOrderV1>) -> Json<OrderV1> { «tolerant»
    let addr = match input.address_id { Some(a) => a, None => st.addresses.default_for(&user).await }; // không bắt buộc «tolerant»
    Json(to_v1(st.orders.create(&user, input.items, addr).await)) «tolerant»
}
`,
  },
};

const CONTRACT = `# Đề xuất sửa openapi.yaml, schema Order của GET /v1/orders/{id}
# (1) thêm trường
+   discount:   { type: integer }
# (2) đổi tên
-   name:       { type: string }
+   fullName:   { type: string }
# (3) đổi kiểu
-   price:      { type: integer }
+   price:      { type: string, format: decimal }
# (4) request POST /v1/orders: thêm trường bắt buộc
-   required: [items]
+   required: [items, addressId]
# (5) thêm giá trị enum
-   status: { enum: [PAID, SHIPPED, CANCELLED] }
+   status: { enum: [PAID, SHIPPED, CANCELLED, REFUNDING] }
# (6) đổi ngữ nghĩa: schema y hệt, chỉ mô tả đổi
-   price: { type: integer, description: "VND, đã gồm VAT" }
+   price: { type: integer, description: "VND, chưa gồm VAT" }

$ oasdiff breaking old.yaml new.yaml        (tóm tắt)
  (2) lỗi: xoá thuộc tính response 'name'
  (3) lỗi: đổi kiểu 'price' integer → string
  (4) lỗi: thêm thuộc tính request bắt buộc 'addressId'
  (5) cảnh báo: thêm giá trị enum 'REFUNDING' vào response
  (1), (6): không báo gì
`;

const CLIENTS_SRC = `// Ba bản app đang chạy, cùng Kotlin + kotlinx.serialization
// App 2.8 (2024): Json mặc định, nghiêm ngặt
val json = Json { }                          // key lạ → lỗi
data class Order(val id: Long, val name: String,
                 val price: Long, val status: Status)
enum class Status { PAID, SHIPPED, CANCELLED } // giá trị lạ → lỗi

// App 3.0 (2025): bỏ qua key lạ
val json = Json { ignoreUnknownKeys = true }
// Order và Status như 2.8: thiếu trường, enum lạ, sai kiểu → lỗi

// App 3.2 (2026): tolerant reader
val json = Json { ignoreUnknownKeys = true; coerceInputValues = true }
enum class Status { PAID, SHIPPED, CANCELLED, UNKNOWN }
data class Order(val id: Long, val name: String = "",
                 val price: Long, val status: Status = Status.UNKNOWN)
// enum lạ → UNKNOWN; thiếu name → "" (không lỗi, nhưng hiện trống)
`;

function ln(src: string, needle: string) {
  const i = src.split('\n').findIndex((l) => l.includes(needle));
  return i < 0 ? 1 : i + 1;
}
const CT: Record<Change, string> = (() => {
  const a = (n: number) => ln(CONTRACT, `# (${n})`);
  return {
    add_field: `${a(1)}-${a(1) + 1}`,
    rename: `${a(2)}-${a(2) + 2}`,
    type: `${a(3)}-${a(3) + 2}`,
    required: `${a(4)}-${a(4) + 2}`,
    enum: `${a(5)}-${a(5) + 2}`,
    semantic: `${a(6)}-${a(6) + 2}`,
  };
})();
const CT_DIFF = `${ln(CONTRACT, '$ oasdiff')}-${ln(CONTRACT, '(1), (6)')}`;
const CL = {
  v28: `${ln(CLIENTS_SRC, 'App 2.8')}-${ln(CLIENTS_SRC, 'enum class Status { PAID, SHIPPED, CANCELLED }')}`,
  v30: `${ln(CLIENTS_SRC, 'App 3.0')}-${ln(CLIENTS_SRC, 'Order và Status như 2.8')}`,
  v32: `${ln(CLIENTS_SRC, 'App 3.2')}-${ln(CLIENTS_SRC, 'enum lạ → UNKNOWN')}`,
};
const CL_C = [CL.v32, CL.v30, CL.v28];

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const ch = (Object.keys(CH_LABEL).includes(String(inputs.change)) ? String(inputs.change) : 'enum') as Change;
  const st = (['inplace', 'additive', 'newversion'].includes(String(inputs.strategy)) ? String(inputs.strategy) : 'inplace') as Strat;
  const mixKey = inputs.mix === 'tail' ? 'tail' : 'normal';
  const mix = MIX[mixKey];
  const outs = [0, 1, 2].map((c) => outcome(ch, st, c));
  const brokenPct = sum(mix.filter((_, i) => outs[i].kind !== 'ok'));
  const loudPct = sum(mix.filter((_, i) => outs[i].kind === 'crash' || outs[i].kind === 'r400'));
  const silentPct = brokenPct - loudPct;
  const isReq = ch === 'required';
  const shares = `${mix[0]}% / ${mix[1]}% / ${mix[2]}%`;

  const r = recorder<S>({
    deployed: false,
    called: [false, false, false],
    pkt: null,
    dto1: 'normal',
    v2: false,
    deprec: false,
    gone: false,
    v33: false,
    json: { title: 'GET /v1/orders/1042', tone: 'muted', lines: BASE_JSON },
    bottom: { kind: 'readers' },
  });
  const step = (title: string, note: ReactNode, code: string, lg: LogEntry | LogEntry[], patch: Partial<S> = {}) =>
    r.step({ title, note, code, log: lg }, (s) => Object.assign(s, patch));

  /* ---------- Mở đầu ---------- */
  step(
    'Ba bản app cùng gọi một API',
    <>
      <p>
        API <code>shop.vn</code> đang phục vụ app mobile ở ba phiên bản: <b>3.2</b> ({mix[0]}% người dùng), <b>3.0</b> ({mix[1]}%) và{' '}
        <b>2.8</b> ({mix[2]}%, những máy tắt tự cập nhật). Khác với web, bạn <b>không thể</b> thay code đang chạy trên điện thoại khách:
        bản app nào đã cài thì cứ thế gọi API, có khi nhiều năm.
      </p>
      <p>
        Mỗi thay đổi ở response hoặc request là một lời hứa bị sửa với cả ba bản cùng lúc. Bài này thử một thay đổi (chọn trong Inputs:{' '}
        <b>{CH_LABEL[ch]}</b>) với một chiến lược (<b>{st === 'inplace' ? 'sửa tại chỗ' : st === 'additive' ? 'chỉ cộng thêm' : 'tạo version mới'}</b>) và xem bản nào vỡ.
      </p>
    </>,
    'server:@route1,@v1dto',
    log.app(`traffic GET /v1/orders/{id}: ${RPM.toLocaleString('vi-VN')}/phút · ${shares}`),
  );
  step(
    'Mỗi bản app đọc JSON một kiểu',
    <>
      <p>
        Cả ba bản dùng Kotlin + kotlinx.serialization, nhưng cấu hình khác nhau theo năm. <b>2.8</b> dùng <code>Json {'{ }'}</code> mặc
        định: gặp <b>key lạ là ném lỗi</b>. <b>3.0</b> bật <code>ignoreUnknownKeys</code>. <b>3.2</b> là <b>tolerant reader</b> đúng nghĩa:
        bỏ qua key lạ, enum lạ thành <code>UNKNOWN</code>, thiếu trường thì dùng giá trị mặc định.
      </p>
      <p className="muted">
        Bảng dưới là "hợp đồng ngầm" mà server phải tôn trọng. Đội backend thường không biết bảng này tồn tại, cho tới khi một thay đổi
        "vô hại" làm crash 15% người dùng.
      </p>
    </>,
    `clients:${CL.v28.split('-')[0]}-${CL.v32.split('-')[1]}`,
    log.app('2.8: strict · 3.0: ignoreUnknownKeys · 3.2: tolerant'),
  );
  step(
    'Hợp đồng hiện tại: mọi bản đều đọc được',
    <>
      <p>
        <code>GET /v1/orders/1042</code> trả về 4 trường. Cả ba bản đã được build và test với đúng hình dạng này nên đều hiển thị đúng.
        Server dựng response từ <b>DTO</b> (<code>OrderV1</code>) chứ không serialize thẳng entity DB: nhờ vậy đổi bảng hay đổi model
        bên trong không tự động đổi hợp đồng bên ngoài.
      </p>
    </>,
    'server:@route1,@v1dto,@svc',
    log.ok('3.2 ✓ · 3.0 ✓ · 2.8 ✓'),
    { called: [true, true, true], pkt: { c: 2, text: '200', tone: 'ok', x: 285 }, bottom: { kind: 'readers' } },
  );
  step(
    `Đề xuất: ${CH_LABEL[ch]}`,
    <>
      <p>
        {ch === 'add_field' && 'Marketing muốn app hiện số tiền được giảm. Thêm một trường discount vào response, có vẻ là thay đổi an toàn nhất có thể.'}
        {ch === 'rename' && 'Đội product muốn thống nhất thuật ngữ: name mơ hồ, fullName rõ hơn. Chỉ là đổi một cái tên.'}
        {ch === 'type' && 'Chuẩn bị bán hàng bằng USD có xu lẻ: price kiểu số nguyên không đủ, và số thực thì sai số. Chuyển sang chuỗi thập phân "129600.00".'}
        {ch === 'required' && 'Giao hàng cần địa chỉ cụ thể ngay lúc đặt. Đội backend muốn POST /v1/orders bắt buộc có addressId (App 3.2 đã gửi trường này).'}
        {ch === 'enum' && 'Thêm luồng hoàn tiền: đơn đang hoàn tiền có trạng thái mới REFUNDING. Chỉ là thêm một giá trị, không xoá gì.'}
        {ch === 'semantic' && 'Kế toán yêu cầu API trả giá chưa VAT để khớp hoá đơn. Trường price giữ nguyên tên và kiểu, chỉ đổi con số bên trong.'}
      </p>
      <p className="muted">Bên phải là response (hoặc request) sau khi sửa tại chỗ. Code bên trái là đoạn OpenAPI tương ứng.</p>
    </>,
    `contract:${CT[ch]}`,
    log.app(`PR #4821: ${CH_LABEL[ch]}`),
    { called: [false, false, false], pkt: null, json: { ...changedJson(ch, 'inplace'), tone: 'kernel' } },
  );
  step(
    'Thay đổi này có phá vỡ không?',
    <>
      <p>
        Quy tắc: với <b>response</b>, xoá/đổi tên/đổi kiểu một trường là phá vỡ; thêm trường chỉ an toàn nếu client <b>đọc khoan dung</b>.
        Với <b>request</b>, thêm trường bắt buộc là phá vỡ; thêm trường tuỳ chọn thì không. Thêm giá trị enum trông như "cộng thêm" nhưng
        phá mọi client coi enum là tập đóng.
      </p>
      <p>
        Công cụ so OpenAPI như <code>oasdiff</code> bắt được (2), (3), (4), cảnh báo (5). Nó <b>không thể</b> thấy (1) phá App 2.8 (vì
        spec không mô tả client đọc thế nào) và hoàn toàn mù với (6): schema y hệt, chỉ có ý nghĩa đổi.
      </p>
    </>,
    `contract:${CT_DIFF}`,
    ch === 'semantic' || ch === 'add_field' ? log.warn('oasdiff: không phát hiện thay đổi phá vỡ') : log.warn('oasdiff: có thay đổi cần xem xét'),
    { bottom: { kind: 'classify' } },
  );

  /* ---------- Gọi thử từ ba bản ---------- */
  const callSteps = (titlePrefix: string) => {
    [0, 1, 2].forEach((c) => {
      const o = outs[c];
      const called = [0, 1, 2].map((i) => i <= c);
      const notes: Record<Res, ReactNode> = {
        ok:
          st === 'newversion' ? (
            <p>
              {CLIENTS[c].name} vẫn gọi <code>/v1</code>. Response của v1 không đổi một byte nào, nên dù client đọc kiểu gì cũng chạy.
            </p>
          ) : ch === 'enum' && st === 'inplace' ? (
            <p>
              App 3.2 nhận <code>"REFUNDING"</code>, không có trong enum của nó. Nhờ <code>coerceInputValues</code> và giá trị mặc định{' '}
              <code>UNKNOWN</code>, nó hiện "Đang xử lý" chung chung. Không crash, không đẹp, nhưng chấp nhận được. Đây là lý do mọi enum
              phía client nên có nhánh <code>UNKNOWN</code>.
            </p>
          ) : isReq ? (
            <p>
              {st === 'additive'
                ? `${CLIENTS[c].name} không gửi addressId (hoặc có gửi). Server đọc khoan dung: thiếu thì lấy địa chỉ mặc định của tài khoản, nên đơn vẫn tạo được.`
                : 'App 3.2 đã gửi addressId từ trước, nên với nó trường này bắt buộc hay không cũng không sao.'}
            </p>
          ) : (
            <p>
              {CLIENTS[c].name} {c === 2 ? '' : 'có ignoreUnknownKeys nên '}bỏ qua{' '}
              {st === 'additive' ? (
                <>
                  trường mới <code>{NEW_KEY[ch]}</code>
                </>
              ) : (
                <>
                  trường <code>discount</code>
                </>
              )}{' '}
              và đọc đúng những gì nó cần.
            </p>
          ),
        crash: (
          <>
            <p>
              {CLIENTS[c].name} ném lỗi khi parse: <code>{o.log}</code>. Kotlin coroutine ném lỗi lên tầng gọi; tuỳ app viết thế nào mà màn
              hình đơn hàng hiện lỗi chung chung hoặc app văng hẳn.
            </p>
            {c === 2 && st === 'additive' && (
              <p className="muted">
                Chỉ một trường mới thôi, nhưng <code>Json {'{ }'}</code> mặc định của kotlinx coi key lạ là lỗi. Với App 2.8, "cộng thêm"
                cũng là phá vỡ.
              </p>
            )}
            {ch === 'enum' && <p className="muted">Một đơn REFUNDING trong danh sách đơn hàng làm hỏng cả danh sách: khách không xem được đơn nào.</p>}
          </>
        ),
        r400: (
          <p>
            {CLIENTS[c].name} được build trước khi có addressId nên không gửi trường này. Server trả <b>400</b>: khách không đặt được
            hàng, tức là mất doanh thu trực tiếp.
          </p>
        ),
        blank: (
          <p>
            App 3.2 không thấy <code>name</code>, dùng giá trị mặc định <code>""</code>: màn hình hiện "Giao cho: " trống trơn. Tolerant
            reader đã che lỗi đi: <b>không crash, không log lỗi</b>, chỉ có dữ liệu sai lặng lẽ.
          </p>
        ),
        wrong: (
          <p>
            {CLIENTS[c].name} parse hoàn toàn bình thường: vẫn là số, vẫn tên <code>price</code>. Nhưng con số giờ là giá chưa VAT, app
            vẫn ghi "Tổng cộng" như cũ: khách thấy <b>120.000 ₫</b>, đến lúc thanh toán bị tính 129.600 ₫.
          </p>
        ),
      };
      step(
        `${titlePrefix}${CLIENTS[c].name} gọi → ${o.kind === 'ok' ? 'OK' : o.kind === 'crash' ? 'crash' : o.kind === 'r400' ? '400' : 'sai âm thầm'}`,
        notes[o.kind],
        st === 'newversion' ? 'server:@route1,@v1dto' : isReq ? 'server:@tolerant' : `clients:${CL_C[c]}`,
        o.kind === 'ok' ? log.ok(`${CLIENTS[c].name}: ${o.log}`) : log.warn(`${CLIENTS[c].name}: ${o.log}`),
        {
          called,
          pkt: { c, text: isReq ? (o.kind === 'r400' ? '400' : '201') : '200', tone: RES_TONE[o.kind], x: 285 },
        },
      );
    });
  };

  const impactNote = (
    <>
      <p>
        {brokenPct === 0 ? (
          <>Không bản app nào bị ảnh hưởng.</>
        ) : (
          <>
            <b>{brokenPct}%</b> người dùng bị ảnh hưởng
            {loudPct > 0 && (
              <>
                , trong đó {loudPct}% gặp lỗi thấy được: ~<b>{Math.round((loudPct / 100) * RPM).toLocaleString('vi-VN')} request lỗi mỗi phút</b>
              </>
            )}
            {silentPct > 0 && (
              <>
                {loudPct > 0 ? ' và ' : ', '}
                <b>{silentPct}%</b> nhận dữ liệu sai mà không có lỗi nào
              </>
            )}
            .
          </>
        )}
      </p>
      {silentPct > 0 && loudPct === 0 && (
        <p>
          Dashboard 5xx và crash-free sessions đều xanh. Người phát hiện đầu tiên là bộ phận chăm sóc khách hàng, sau vài giờ đến vài ngày.
          Đây là lý do thay đổi ngữ nghĩa là loại nguy hiểm nhất.
        </p>
      )}
      {mixKey === 'tail' && <p className="muted">Với phân bố "đuôi dài", App 2.8 chiếm 45%: mọi thay đổi đụng tới nó đều thành sự cố lớn.</p>}
    </>
  );

  /* ---------- Sửa tại chỗ ---------- */
  if (st === 'inplace') {
    step(
      '14:00 deploy: sửa thẳng /v1',
      <>
        <p>
          PR được merge, CI xanh (unit test của backend dùng chính DTO mới nên tất nhiên khớp), deploy lúc 14:00. Từ giây này mọi bản app
          nhận response mới, không ai được hỏi ý kiến.
        </p>
      </>,
      isReq ? 'server:@tolerant' : 'server:@v1dto',
      log.app('deploy api v2026.11.30-1 → 100% pod'),
      { deployed: true, dto1: 'changed', called: [false, false, false], pkt: null, bottom: { kind: 'readers' } },
    );
    callSteps('');
    step(
      brokenPct ? `14:05: ${brokenPct}% người dùng bị ảnh hưởng` : '14:05: không ai bị ảnh hưởng',
      impactNote,
      `contract:${CT[ch]}`,
      brokenPct ? log.warn(`impact: ${brokenPct}% users (${loudPct}% lỗi thấy được)`) : log.ok('impact: 0%'),
      { bottom: { kind: 'impact' }, pkt: null },
    );
    step(
      'Phát hiện thế nào? Chia số liệu theo phiên bản app',
      <>
        <p>
          Tỉ lệ lỗi tổng có thể chỉ nhích nhẹ: {loudPct}% request lỗi lẫn trong traffic web và các endpoint khác. Muốn thấy rõ phải{' '}
          <b>chia theo phiên bản app</b>: client gửi <code>X-App-Version</code> (hoặc nằm trong <code>User-Agent</code>), server gắn nó
          làm label của metric. Lỗi parse không sinh ra 4xx/5xx nào ở server, nên cần cả crash report phía app (Crashlytics, Sentry) gắn
          với phiên bản.
        </p>
        <p className="muted">
          Một alert hữu ích: "tỉ lệ lỗi của bất kỳ phiên bản app nào tăng gấp 3 trong 10 phút sau deploy". Nó bắt được App 2.8 dù 2.8
          chỉ chiếm 15% traffic.
        </p>
      </>,
      'server:@metric',
      log.warn('api_errors{app="2.8"} tăng sau deploy 14:00'),
    );
    step(
      'Rollback được server, không rollback được app',
      <>
        <p>
          14:12 rollback server: mọi thứ trở lại như cũ. Nếu muốn giữ thay đổi bằng cách "sửa app", phải: sửa code, build, chờ duyệt
          store (iOS thường 1–2 ngày), phát hành dần trên Google Play (vd. 7 ngày), rồi chờ người dùng cập nhật (vài tuần mới được đa số,
          và luôn còn đuôi dài không bao giờ cập nhật).
        </p>
        <p>
          Kết luận: với client bạn không kiểm soát, <b>server phải thích nghi với client</b>, không phải ngược lại. Mọi thay đổi phá vỡ
          phải đi kèm cách cho client cũ tiếp tục chạy.
        </p>
      </>,
      'server:@v1dto',
      log.ok('14:12 rollback → lỗi về 0'),
      { deployed: false, dto1: 'normal', called: [true, true, true], json: { title: 'GET /v1/orders/1042 (sau rollback)', tone: 'muted', lines: BASE_JSON } },
    );
    step(
      'Cách làm đúng cho thay đổi này',
      <>
        <p>
          {ch === 'add_field' &&
            'Thêm trường là cộng thêm, nhưng App 2.8 không đọc khoan dung. Chọn: tạo /v2 cho trường mới, hoặc chỉ trả discount cho App ≥ 3.0 (dựa vào X-App-Version), hoặc ép 2.8 cập nhật trước.'}
          {ch === 'rename' && 'Expand–contract: trả cả name lẫn fullName, app mới đọc fullName, chỉ xoá name khi không còn bản app nào đọc nó. Nếu có client nghiêm ngặt như 2.8, phải tạo /v2.'}
          {ch === 'type' && 'Không bao giờ đổi kiểu tại chỗ. Thêm trường mới (priceDecimal hoặc price object {amount, currency}) hoặc tạo /v2.'}
          {ch === 'required' && 'Giữ addressId tuỳ chọn ở /v1 và điền mặc định phía server; chỉ bắt buộc ở /v2 hoặc khi không còn client cũ.'}
          {ch === 'enum' &&
            'Giữ tập enum cũ cho client cũ (ánh xạ REFUNDING → CANCELLED ở /v1) và thêm trường chi tiết, hoặc chỉ trả giá trị mới ở /v2. Về lâu dài: mọi enum phía client phải có UNKNOWN.'}
          {ch === 'semantic' && 'Không bao giờ đổi nghĩa của một trường đang tồn tại. Thêm trường mới có tên nói rõ nghĩa (priceExVat), giữ price như cũ.'}
        </p>
        <p className="muted">Đổi "Chiến lược" trong Inputs sang "Chỉ cộng thêm" hoặc "Tạo version mới" để xem diễn biến.</p>
      </>,
      `contract:${CT[ch]}`,
      log.app('→ thử chiến lược khác trong Inputs'),
      { bottom: { kind: 'readers' } },
    );
  }

  /* ---------- Chỉ cộng thêm ---------- */
  if (st === 'additive') {
    step(
      isReq ? 'Đọc khoan dung phía server: addressId vẫn tuỳ chọn' : 'Expand: giữ cái cũ, thêm cái mới bên cạnh',
      isReq ? (
        <>
          <p>
            Không bắt buộc <code>addressId</code> ở <code>/v1</code>. Client gửi thì dùng, không gửi thì server lấy địa chỉ mặc định của
            tài khoản. Request có trường lạ cũng không bị từ chối. Đây là nửa còn lại của tolerant reader: server cũng phải dễ tính với
            những gì client gửi lên.
          </p>
          <p className="muted">
            Mặc định Go <code>encoding/json</code>, serde, System.Text.Json và Jackson trong Spring Boot đều bỏ qua trường lạ. Đừng bật{' '}
            <code>DisallowUnknownFields</code> / <code>deny_unknown_fields</code> cho API công khai.
          </p>
        </>
      ) : (
        <>
          <p>
            Không sửa trường cũ. Thêm trường mới <code>{NEW_KEY[ch]}</code> bên cạnh
            {ch === 'enum' && (
              <>
                , và ở <code>/v1</code> ánh xạ đơn đang hoàn tiền về giá trị cũ gần nhất <code>CANCELLED</code>
              </>
            )}
            . Client cũ đọc trường cũ như trước, app mới đọc trường mới. Đây là pha <b>expand</b> của expand–contract, cùng ý tưởng với{' '}
            <a href="#/lesson/zero-downtime-migration">đổi schema DB không downtime</a>.
          </p>
        </>
      ),
      isReq ? 'server:@tolerant' : `contract:${CT[ch]}`,
      log.app(isReq ? 'POST /v1/orders: addressId optional, mặc định từ tài khoản' : `deploy: v1 + trường ${NEW_KEY[ch]}`),
      { deployed: true, dto1: 'expanded', json: { ...changedJson(ch, 'additive'), tone: 'ok' }, called: [false, false, false], pkt: null },
    );
    callSteps('');
    step(
      brokenPct ? `Kết quả: vẫn ${brokenPct}% người dùng lỗi` : 'Kết quả: không ai bị ảnh hưởng',
      impactNote,
      isReq ? 'server:@tolerant' : `clients:${CL.v28}`,
      brokenPct ? log.warn(`impact: ${brokenPct}% (App 2.8)`) : log.ok('impact: 0%'),
      { bottom: { kind: 'impact' }, pkt: null },
    );
    step(
      isReq ? 'Thêm trường tuỳ chọn thì an toàn với mọi client' : 'Tolerant reader là một giả định, không phải sự thật',
      isReq ? (
        <p>
          Phía request, quy tắc đơn giản hơn phía response: server kiểm soát cách đọc, nên chỉ cần không bắt buộc thêm gì. Phía response
          thì ngược lại: server <b>không</b> kiểm soát client đọc thế nào.
        </p>
      ) : (
        <>
          <p>
            "Thêm trường là an toàn" chỉ đúng khi <b>mọi</b> client bỏ qua key lạ. App 2.8 không làm vậy, nên với nó mọi thay đổi cộng
            thêm ở response đều là phá vỡ. Lựa chọn còn lại: đóng băng hình dạng mà 2.8 thấy (tạo <code>/v2</code>, hoặc chọn DTO theo{' '}
            <code>X-App-Version</code>), hoặc ép 2.8 cập nhật trước.
          </p>
          <p className="muted">
            Contract test kiểu Pact cũng không cứu được: Pact mặc định coi trường thừa là hợp lệ, vì chính nó giả định client đọc khoan
            dung.
          </p>
        </>
      ),
      isReq ? 'server:@tolerant' : `clients:${CL.v28}`,
      log.app(isReq ? 'request: thêm trường tuỳ chọn = an toàn' : 'App 2.8: ignoreUnknownKeys = false'),
      { bottom: { kind: 'readers' } },
    );
    step(
      'App 3.3 ra mắt: đọc trường mới',
      <p>
        {isReq
          ? 'App 3.3 luôn gửi addressId và cho khách chọn địa chỉ. Từ giờ trường này "gần như bắt buộc" trên thực tế, chỉ chưa bắt buộc trên hợp đồng.'
          : `App 3.3 đọc ${NEW_KEY[ch]} thay cho trường cũ. Trường cũ vẫn phải ở đó cho tới khi không còn bản app nào cần nó.`}
      </p>,
      `contract:${CT[ch]}`,
      log.app('release App 3.3 (Play: rollout 7 ngày, iOS: phát hành theo giai đoạn)'),
      { v33: true },
    );
    const w8 = sum(v1Share(mix, 8, false, false));
    step(
      'Contract: bao giờ được xoá trường cũ?',
      <>
        <p>
          Không có cách nào biết client "đọc" trường nào; server chỉ biết <b>ai gọi</b>. Vì vậy đo lưu lượng theo phiên bản app, và chỉ xoá
          trường cũ (hoặc bắt buộc addressId) khi các bản trước 3.3 xuống dưới ngưỡng đã thống nhất (vd. 0.5%). Biểu đồ: sau 8 tuần vẫn còn{' '}
          <b>{pct(w8)}%</b> lưu lượng từ bản cũ, phần lớn là App 2.8.
        </p>
        <p className="muted">Phần lớn đội làm đúng pha expand nhưng không bao giờ làm pha contract: API phình mãi với các trường "deprecated".</p>
      </>,
      'server:@metric',
      log.app(`tuần 8: bản < 3.3 còn ${pct(w8)}% lưu lượng`),
      { bottom: { kind: 'decay', upto: 8, force: false, sunset: false } },
    );
  }

  /* ---------- Version mới ---------- */
  if (st === 'newversion') {
    step(
      'Tạo /v2, đóng băng /v1',
      <>
        <p>
          Thay đổi phá vỡ đi vào <code>/v2</code>. <code>/v1</code> được <b>đóng băng</b>: không thêm, không bớt, không đổi nghĩa một trường
          nào. Cả hai route gọi <b>chung một</b> <code>OrderService</code>; khác nhau chỉ ở lớp DTO ánh xạ model ra JSON.
        </p>
        <p className="muted">
          Đừng copy cả codebase thành v1/v2: logic nghiệp vụ, DB, cache vẫn chỉ có một bản. Mỗi version chỉ là một "lăng kính" mỏng.
        </p>
      </>,
      'server:@route2,@v2dto,@svc',
      log.app('deploy: thêm GET /v2/orders/{id}'),
      { deployed: true, v2: true, dto1: 'frozen', json: { title: 'GET /v2/orders/1042', tone: 'ok', lines: v2Json(ch) }, called: [false, false, false], pkt: null },
    );
    step(
      'Ánh xạ /v1 từ model mới',
      <>
        <p>
          {ch === 'enum' && (
            <>
              Model bên trong đã có <code>REFUNDING</code>. DTO v1 ánh xạ nó về <code>CANCELLED</code>, giá trị cũ gần nghĩa nhất, để client
              cũ không gặp giá trị lạ.
            </>
          )}
          {ch === 'rename' && (
            <>
              Model bên trong có thể đổi tên thành <code>recipient</code> thoải mái; DTO v1 vẫn xuất ra <code>name</code>, DTO v2 xuất{' '}
              <code>fullName</code>.
            </>
          )}
          {ch === 'type' && (
            <>
              Model dùng kiểu decimal. DTO v1 xuất số nguyên VND như cũ, DTO v2 xuất chuỗi <code>"129600.00"</code>.
            </>
          )}
          {ch === 'semantic' && (
            <>
              Model lưu cả giá gồm và chưa VAT. DTO v1 vẫn xuất giá <b>gồm VAT</b> vào <code>price</code>, chỉ v2 mới đổi nghĩa.
            </>
          )}
          {ch === 'add_field' && (
            <>
              DTO v1 không có <code>discount</code>, nên App 2.8 không bao giờ thấy key lạ. Tạo hẳn version cho một trường mới là hơi nặng tay;
              ở đây nó cần chỉ vì có client nghiêm ngặt.
            </>
          )}
          {ch === 'required' && (
            <>
              <code>POST /v1/orders</code> vẫn nhận request thiếu <code>addressId</code> và điền địa chỉ mặc định; <code>/v2</code> mới bắt
              buộc.
            </>
          )}{' '}
          Nguyên tắc: <b>ánh xạ ngược</b> từ model mới về hình dạng cũ, không giữ model cũ song song.
        </p>
      </>,
      isReq ? 'server:@tolerant' : ch === 'enum' ? 'server:@v1dto,@enum' : 'server:@v1dto',
      log.app('toV1(order): model mới → hình dạng cũ'),
      { json: { title: 'GET /v1/orders/1042 (đóng băng)', tone: 'muted', lines: BASE_JSON } },
    );
    callSteps('');
    step(
      'App 3.3 ra mắt, gọi /v2',
      <p>
        Bản app mới dùng <code>/v2</code> và có tolerant reader đầy đủ. Từ đây lưu lượng <code>/v1</code> chỉ còn đến từ các bản cũ, và
        sẽ giảm dần khi người dùng cập nhật.
      </p>,
      'server:@route2,@v2dto',
      log.app('release App 3.3 → /v2'),
      { v33: true, pkt: null, json: { title: 'App 3.3: GET /v2/orders/1042', tone: 'ok', lines: v2Json(ch) } },
    );
    step(
      'Gắn Deprecation và Sunset cho /v1',
      <>
        <p>
          Mọi response của <code>/v1</code> có thêm header <code>Deprecation</code> (RFC 9745, giá trị là thời điểm dạng{' '}
          <code>@epoch</code>) và <code>Sunset</code> (RFC 8594, ngày sẽ tắt). Thêm <code>Link: &lt;…/v2&gt;; rel="successor-version"</code>{' '}
          chỉ đường. Client hay SDK của đối tác có thể log cảnh báo khi thấy các header này.
        </p>
        <p className="muted">Header là kênh máy đọc. Kênh người đọc vẫn cần: changelog, email cho đối tác, thông báo trong app.</p>
      </>,
      'server:@deprec',
      log.app('Deprecation: @1796083200 · Sunset: Mon, 01 Mar 2027'),
      {
        deprec: true,
        json: {
          title: 'Header mới của mọi response /v1',
          tone: 'kernel',
          lines: [
            J('HTTP/1.1 200 OK'),
            J('Deprecation: @1796083200', '+'),
            J('Sunset: Mon, 01 Mar 2027 00:00:00 GMT', '+'),
            J('Link: <https://api.shop.vn/v2>;', '+'),
            J('      rel="successor-version"', '+'),
            J('Content-Type: application/json'),
            J(''),
            J('{"id":1042,"name":"Lan Phạm",…}'),
          ],
        },
      },
    );
    const w8 = v1Share(mix, 8, false, false);
    step(
      'Đo ai còn gọi /v1, theo phiên bản app',
      <>
        <p>
          Metric <code>api_v1_calls{'{app="…"}'}</code> cho biết từng phiên bản còn gọi bao nhiêu. Người dùng 3.2 cập nhật nhanh (~30%/tuần),
          3.0 chậm hơn (~15%), còn 2.8 gần như đứng yên (~2%/tuần: máy tắt tự cập nhật, Android cũ). Sau 8 tuần /v1 vẫn còn{' '}
          <b>{pct(sum(w8))}%</b> lưu lượng ban đầu, trong đó App 2.8 chiếm <b>{pct(w8[2])}%</b>.
        </p>
      </>,
      'server:@metric',
      log.app(`tuần 8: /v1 còn ${pct(sum(w8))}% (2.8: ${pct(w8[2])}%)`),
      { bottom: { kind: 'decay', upto: 8, force: false, sunset: false }, json: { title: 'GET /v1/orders/1042 (đóng băng)', tone: 'muted', lines: BASE_JSON } },
    );
    const w26 = sum(v1Share(mix, 26, false, false));
    const w52 = sum(v1Share(mix, 52, false, false));
    step(
      'Đuôi dài: chờ tự nhiên thì không bao giờ xong',
      <p>
        Cứ để tự nhiên: tuần 16 còn {pct(sum(v1Share(mix, 16, false, false)))}%, tuần 26 còn <b>{pct(w26)}%</b>, sau một năm vẫn{' '}
        <b>{pct(w52)}%</b>. Giữ <code>/v1</code> mãi nghĩa là mọi thay đổi model về sau đều phải nghĩ cách ánh xạ về v1, test cả hai, và
        mang theo nợ kỹ thuật. Cần một quyết định chủ động.
      </p>,
      'server:@metric',
      log.warn(`không ép: tuần 26 còn ${pct(w26)}%, tuần 52 còn ${pct(w52)}%`),
      { bottom: { kind: 'decay', upto: 16, force: false, sunset: false } },
    );
    const w12 = sum(v1Share(mix, 11, true, false));
    step(
      `Tuần ${FORCE_W}: ép cập nhật (minimum supported version)`,
      <>
        <p>
          App mỗi lần mở đọc <code>GET /config</code> có <code>minSupportedVersion: "3.3"</code>. Bản thấp hơn hiện màn hình bắt buộc cập
          nhật, không dùng tiếp được. Lưu lượng cũ giảm ~70% mỗi tuần sau đó: tuần 11 chỉ còn <b>{pct(w12)}%</b>.
        </p>
        <p className="muted">
          Cơ chế này phải có <b>từ bản đầu tiên</b> của app. App 2.8 nào không biết đọc <code>minSupportedVersion</code> thì chỉ còn cách
          trả lỗi có thông điệp rõ ràng ở ngày Sunset.
        </p>
      </>,
      'server:@metric',
      log.app('config: minSupportedVersion=3.3'),
      { bottom: { kind: 'decay', upto: 11, force: true, sunset: false } },
    );
    step(
      `Tuần ${SUNSET_W}: Sunset, /v1 trả 410 Gone`,
      <>
        <p>
          Ngày Sunset: <code>/v1</code> trả <b>410 Gone</b> với thông điệp hướng dẫn cập nhật, thay vì 404 khó hiểu. Trước đó vài tuần nên có{' '}
          <b>brownout</b>: tắt v1 thử vài giờ để những ai còn gọi lộ diện trong log, khi vẫn còn đường lui.
        </p>
        <p>Sau khi tắt, xoá DTO v1 và code ánh xạ: phần thưởng của cả quá trình là một codebase chỉ còn một hình dạng.</p>
      </>,
      'server:@route1,@deprec',
      log.ok('GET /v1/orders/1042 → 410 Gone'),
      {
        gone: true,
        bottom: { kind: 'decay', upto: 16, force: true, sunset: true },
        json: {
          title: 'GET /v1/orders/1042 sau Sunset',
          tone: 'danger',
          lines: [J('HTTP/1.1 410 Gone'), J('Link: <https://api.shop.vn/v2>;'), J('      rel="successor-version"'), J('Content-Type: application/problem+json'), J(''), J('{"title":"API v1 đã ngừng",'), J(' "detail":"Hãy cập nhật app"}')],
        },
      },
    );
  }

  /* ---------- Phần chung cuối ---------- */
  step(
    'Canary: thu nhỏ vùng nổ trước khi tin vào phân tích',
    <>
      <p>
        Dù đã phân loại kỹ, vẫn deploy thay đổi API theo <b>canary</b>: 5% pod trong 30 phút, alert so sánh tỉ lệ lỗi và crash{' '}
        <b>theo từng phiên bản app</b> giữa canary và bản cũ. Với thay đổi đang xét, nếu deploy thẳng 100% thì{' '}
        {brokenPct ? `${brokenPct}% người dùng bị ảnh hưởng` : 'không ai bị ảnh hưởng'}; qua canary 5% thì vùng ảnh hưởng chỉ còn khoảng{' '}
        <b>{pct((brokenPct * 5) / 100)}%</b> và rollback tự động trước khi lan rộng.
      </p>
      <p className="muted">
        Canary không cứu được thay đổi ngữ nghĩa: không có lỗi nào để so. Với loại đó chỉ có review hợp đồng và kiểm tra số liệu nghiệp vụ
        (giá trung bình hiển thị, tỉ lệ bỏ giỏ hàng) mới thấy.
      </p>
    </>,
    'server:@metric',
    log.app(`canary 5%: vùng ảnh hưởng tối đa ~${pct((brokenPct * 5) / 100)}% người dùng`),
    { pkt: null },
  );
  step(
    'Đặt version ở đâu: URL, header hay ngày?',
    <>
      <p>
        <b>URL</b> (<code>/v2/orders</code>): dễ thấy, dễ định tuyến ở gateway, log và cache không cần cấu hình gì; nhưng cả cây URL đổi
        theo. <b>Header / media type</b> (<code>Accept: application/vnd.shop.v2+json</code>): URL ổn định, nhưng khó thử bằng trình duyệt
        và cache phải có <code>Vary: Accept</code>.
      </p>
      <p>
        <b>Theo ngày</b> kiểu Stripe (<code>Stripe-Version: 2024-06-20</code>): mỗi tài khoản được ghim vào ngày bắt đầu dùng, server giữ
        một chuỗi "bộ chuyển đổi" để biến response mới nhất về hình dạng của từng ngày. Thay đổi nhỏ, liên tục, nhưng tốn công duy trì.
        Với app mobile của chính mình, URL version + DTO là lựa chọn phổ biến và đủ dùng.
      </p>
    </>,
    'server:@route1,@route2',
    log.app('URL · header · theo ngày'),
    { bottom: { kind: 'schemes' }, pkt: null },
  );
  step(
    'Contract test (Pact) trong CI: bắt được gì?',
    <>
      <p>
        Mỗi app (consumer) ghi lại các request nó gửi và những trường nó <b>thực sự dùng</b> thành một pact. CI của API (provider) chạy lại
        các pact đó trước khi deploy; <code>can-i-deploy</code> chặn deploy nếu có pact thất bại. Với thay đổi đang xét, bảng dưới cho
        thấy Pact bắt được gì.
      </p>
      <p className="muted">
        Pact giả định client đọc khoan dung (trường thừa không làm thất bại), và chỉ kiểm tra hình dạng với các provider state có sẵn. Nó
        không thay được việc chia metric theo phiên bản app sau deploy.
      </p>
    </>,
    `contract:${CT[ch]}`,
    ch === 'rename' || ch === 'type' || ch === 'required' ? log.ok('pact verify: FAILED → chặn deploy') : log.warn('pact verify: passed (nhưng chưa chắc an toàn)'),
    { bottom: { kind: 'pact' } },
  );
  step(
    'Thay đổi nguy hiểm nhất không đổi schema',
    <>
      <p>
        Đổi đơn vị (đồng → nghìn đồng), đổi múi giờ của một timestamp, đổi <code>price</code> từ gồm VAT sang chưa VAT, đổi thứ tự sắp xếp
        mặc định, đổi "đã giao" từ lúc shipper bấm sang lúc khách xác nhận... Schema y hệt, mọi test hình dạng đều xanh, client không lỗi,
        nhưng hiển thị và tính toán sai.
      </p>
      <p>
        Quy tắc: <b>một trường không bao giờ đổi nghĩa</b>. Nghĩa mới thì tên mới (<code>priceExVat</code>), và nghĩa của mỗi trường được
        viết vào mô tả OpenAPI, kèm ví dụ.
      </p>
    </>,
    `contract:${CT.semantic}`,
    log.warn('semantic change: 0 lỗi, 100% sai'),
    { bottom: { kind: 'classify' } },
  );
  step(
    'Tổng kết',
    <>
      <p>
        Với <b>{CH_LABEL[ch].toLowerCase()}</b> và chiến lược{' '}
        <b>{st === 'inplace' ? 'sửa tại chỗ' : st === 'additive' ? 'chỉ cộng thêm' : 'tạo version mới'}</b>:{' '}
        {brokenPct === 0 ? 'không bản app nào vỡ.' : `${brokenPct}% người dùng bị ảnh hưởng (${loudPct}% thấy lỗi, ${silentPct}% sai âm thầm).`}{' '}
        Thứ tự ưu tiên: thay đổi cộng thêm → expand–contract → version mới, và luôn đo lưu lượng theo phiên bản app trước khi xoá bất cứ thứ
        gì.
      </p>
      <p className="muted">
        Thử trong Inputs: "Thêm giá trị enum" với ba chiến lược để thấy App 3.2 sống sót nhờ UNKNOWN; "Đổi nghĩa price" để thấy lỗi không
        ai báo; phân bố "đuôi dài" để thấy vì sao không thể chờ App 2.8 tự biến mất.
      </p>
    </>,
    st === 'newversion' ? 'server:@route1,@route2,@svc' : `contract:${CT[ch]}`,
    brokenPct ? log.warn(`kết quả: ${brokenPct}% người dùng bị ảnh hưởng`) : log.ok('kết quả: 0% người dùng bị ảnh hưởng'),
    { bottom: { kind: 'impact' } },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CY = [20, 112, 204];
const CH_H = 84;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const ch = (Object.keys(CH_LABEL).includes(String(inputs.change)) ? String(inputs.change) : 'enum') as Change;
  const st = (['inplace', 'additive', 'newversion'].includes(String(inputs.strategy)) ? String(inputs.strategy) : 'inplace') as Strat;
  const mix = MIX[inputs.mix === 'tail' ? 'tail' : 'normal'];
  const outs = [0, 1, 2].map((c) => (s.deployed ? outcome(ch, st, c) : ({ kind: 'ok', pill: '✓ 200, hiển thị đúng', log: '' } as Outcome)));

  return (
    <Stage label="Versioning API và tương thích ngược">
      {/* Client */}
      {CLIENTS.map((c, i) => {
        const o = outs[i];
        const called = s.called[i];
        return (
          <g key={c.name}>
            <Box x={20} y={CY[i]} w={220} h={CH_H} title={`${c.name} · ${mix[i]}%`} sub={c.sub} tone={called && o.kind !== 'ok' ? RES_TONE[o.kind] : c.tone} active={called && s.pkt?.c === i} />
            {called ? (
              <Pill x={32} y={CY[i] + 52} text={o.pill} tone={RES_TONE[o.kind]} solid={o.kind !== 'ok'} />
            ) : (
              <text x={32} y={CY[i] + 66} fontSize={12} className="mono" style={{ fill: 'var(--muted)' }}>
                chưa gọi
              </text>
            )}
            <Wire from={[242, CY[i] + CH_H / 2]} to={[328, Math.min(Math.max(CY[i] + CH_H / 2, 90), 250)]} tone={called ? RES_TONE[o.kind] : 'muted'} dashed={!called} />
          </g>
        );
      })}
      {s.v33 && <Pill x={20} y={302} text={st === 'newversion' ? 'App 3.3 (mới) → /v2 ✓' : 'App 3.3 (mới) đọc trường mới ✓'} tone="ok" />}
      {s.pkt && (
        <Packet
          key="pkt"
          x={s.pkt.x}
          y={CY[s.pkt.c] + CH_H / 2 - 14}
          layers={[
            { text: 'HTTP', tone: 'app' },
            { text: s.pkt.text, tone: s.pkt.tone },
          ]}
        />
      )}

      {/* API */}
      <Box x={330} y={20} w={290} h={300} title="API shop.vn" sub="một service, nhiều lăng kính DTO" tone="kernel" />
      <Pill x={346} y={70} text="GET /v1/orders/{id}" tone={s.gone ? 'danger' : 'app'} solid={s.gone} />
      {s.gone && (
        <text x={604} y={84} textAnchor="end" fontSize={12} className="mono" style={{ fill: 'var(--c-danger)' }}>
          410
        </text>
      )}
      {s.deprec && <Pill x={346} y={96} text="Deprecation · Sunset" tone="kernel" />}
      <g opacity={s.v2 ? 1 : 0.3}>
        <Pill x={346} y={126} text="GET /v2/orders/{id}" tone={s.v2 ? 'ok' : 'muted'} />
      </g>
      <Box
        x={346}
        y={160}
        w={125}
        h={62}
        title="OrderV1Dto"
        sub={s.dto1 === 'changed' ? 'đã sửa tại chỗ!' : s.dto1 === 'expanded' ? `+ ${NEW_KEY[ch]}` : s.dto1 === 'frozen' ? 'đóng băng' : 'hợp đồng v1'}
        tone={s.dto1 === 'changed' ? 'danger' : s.dto1 === 'expanded' ? 'ok' : 'app'}
        active={s.dto1 === 'changed'}
        dim={s.gone}
      />
      <Box x={481} y={160} w={125} h={62} title="OrderV2Dto" sub={s.v2 ? 'hình dạng mới' : 'chưa có'} tone={s.v2 ? 'ok' : 'muted'} dim={!s.v2} dashed={!s.v2} />
      <Box x={346} y={244} w={260} h={62} title="OrderService" sub="nghiệp vụ + DB: chỉ một bản" tone="kernel" />
      <Wire from={[408, 222]} to={[408, 242]} tone="kernel" arrow="start" />
      <Wire from={[543, 222]} to={[543, 242]} tone={s.v2 ? 'kernel' : 'muted'} arrow="start" dashed={!s.v2} />

      {/* JSON */}
      <Html x={640} y={20} w={300} h={300}>
        <div className={`minitable tone-${s.json.tone}`} style={{ height: '100%', boxSizing: 'border-box' }}>
          <div className="minitable-title">{s.json.title}</div>
          <div style={{ padding: '6px 8px', fontFamily: 'var(--mono)', fontSize: 11.5, lineHeight: '19px', whiteSpace: 'pre', overflow: 'hidden' }}>
            {s.json.lines.map(([t, m], i) => (
              <div
                key={i}
                style={{
                  color: m === '+' ? 'var(--c-ok)' : m === '-' ? 'var(--c-danger)' : undefined,
                  background: m === '+' ? 'color-mix(in srgb, var(--c-ok) 14%, transparent)' : m === '-' ? 'color-mix(in srgb, var(--c-danger) 12%, transparent)' : undefined,
                  textDecoration: m === '-' ? 'line-through' : undefined,
                }}
              >
                {m === ' ' ? '  ' : `${m} `}
                {t || ' '}
              </div>
            ))}
          </div>
        </div>
      </Html>

      <BottomPanel s={s} ch={ch} st={st} mix={mix} />
    </Stage>
  );
}

const CLASSIFY: { ch: Change; kind: string; who: string }[] = [
  { ch: 'add_field', kind: 'cộng thêm', who: 'client nghiêm ngặt (2.8)' },
  { ch: 'rename', kind: 'phá vỡ', who: 'mọi client đọc tên cũ' },
  { ch: 'type', kind: 'phá vỡ', who: 'mọi client' },
  { ch: 'required', kind: 'phá vỡ (request)', who: 'client chưa gửi trường (3.0, 2.8)' },
  { ch: 'enum', kind: '"cộng thêm" nhưng phá vỡ', who: 'client có enum đóng (3.0, 2.8)' },
  { ch: 'semantic', kind: 'schema không đổi', who: 'mọi client, không ai báo lỗi' },
];

function pactRows(ch: Change): [string, ReactNode, string][] {
  const caught = (t: string): ReactNode => <b style={{ color: 'var(--c-ok)' }}>{t}</b>;
  const miss = (t: string): ReactNode => <b style={{ color: 'var(--c-danger)' }}>{t}</b>;
  switch (ch) {
    case 'add_field':
      return [
        ['3.2, 3.0', 'pass', 'không cần dùng discount, đúng'],
        ['2.8', miss('pass (sai!)'), 'Pact cho phép trường thừa; 2.8 thì không'],
      ];
    case 'rename':
      return [['3.2, 3.0, 2.8', caught('FAIL → chặn'), "pact cần 'name', response không còn"]];
    case 'type':
      return [['3.2, 3.0, 2.8', caught('FAIL → chặn'), "matcher kiểu số, nhận chuỗi"]];
    case 'required':
      return [
        ['3.2', 'pass', 'pact của 3.2 có gửi addressId'],
        ['3.0, 2.8', caught('FAIL → chặn'), 'request không addressId → 400'],
      ];
    case 'enum':
      return [['3.0, 2.8', miss('pass (thường sót)'), 'chỉ fail nếu có provider state trả REFUNDING']];
    default:
      return [['3.2, 3.0, 2.8', miss('pass'), 'vẫn số, vẫn tên price: Pact mù với ngữ nghĩa']];
  }
}

function BottomPanel({ s, ch, st, mix }: { s: S; ch: Change; st: Strat; mix: number[] }) {
  const b = s.bottom;
  if (b.kind === 'readers')
    return (
      <Html x={20} y={330} w={920} h={200}>
        <MiniTable
          tone="muted"
          head={['Client đọc JSON thế nào', 'App 3.2', 'App 3.0', 'App 2.8']}
          rows={[
            ['Thị phần', `${mix[0]}%`, `${mix[1]}%`, `${mix[2]}%`],
            ['Gặp key lạ', 'bỏ qua', 'bỏ qua', '✗ lỗi'],
            ['Gặp enum lạ', '→ UNKNOWN', '✗ lỗi', '✗ lỗi'],
            ['Thiếu trường', '→ mặc định ""', '✗ lỗi', '✗ lỗi'],
            ['Sai kiểu', '✗ lỗi', '✗ lỗi', '✗ lỗi'],
          ]}
          highlight={ch === 'add_field' ? [1] : ch === 'enum' ? [2] : ch === 'rename' ? [1, 3] : ch === 'type' ? [4] : []}
        />
      </Html>
    );
  if (b.kind === 'classify')
    return (
      <Html x={20} y={330} w={920} h={200}>
        <MiniTable
          tone="kernel"
          head={['Thay đổi', 'Loại', 'Phá client nào?']}
          rows={CLASSIFY.map((c) => [CH_LABEL[c.ch], c.kind, c.who])}
          highlight={[CLASSIFY.findIndex((c) => c.ch === ch)]}
        />
      </Html>
    );
  if (b.kind === 'schemes')
    return (
      <Html x={20} y={330} w={920} h={200}>
        <MiniTable
          tone="app"
          head={['Cách', 'Ví dụ', 'Ưu', 'Nhược']}
          rows={[
            ['URL', '/v2/orders/1042', 'dễ thấy, dễ định tuyến, cache/log sẵn', 'đổi cả cây URL'],
            ['Header', 'Accept: application/vnd.shop.v2+json', 'URL ổn định', 'khó thử bằng trình duyệt, cần Vary'],
            ['Theo ngày', 'Stripe-Version: 2024-06-20', 'thay đổi nhỏ, liên tục', 'giữ chuỗi bộ chuyển đổi'],
          ]}
          highlight={st === 'newversion' ? [0] : []}
        />
      </Html>
    );
  if (b.kind === 'pact')
    return (
      <Html x={20} y={330} w={920} h={200}>
        <MiniTable tone="dns" title={`Pact verify với thay đổi: ${CH_LABEL[ch]}`} head={['Consumer', 'Kết quả', 'Vì sao']} rows={pactRows(ch)} />
      </Html>
    );
  if (b.kind === 'impact') {
    const outs = [0, 1, 2].map((c) => outcome(ch, st, c));
    const broken = sum(mix.filter((_, i) => outs[i].kind !== 'ok'));
    const loud = sum(mix.filter((_, i) => outs[i].kind === 'crash' || outs[i].kind === 'r400'));
    let x = 40;
    const W = 880;
    return (
      <g>
        <Label x={40} y={358} size={16} weight={700} tone={broken ? 'danger' : 'ok'}>
          {broken ? `${broken}% người dùng bị ảnh hưởng` : 'Không ai bị ảnh hưởng'}
        </Label>
        <Label x={920} y={358} size={13} anchor="end" mono tone="muted">
          {`~${Math.round((loud / 100) * RPM).toLocaleString('vi-VN')} request lỗi/phút · ${broken - loud}% sai âm thầm`}
        </Label>
        {CLIENTS.map((c, i) => {
          const w = (mix[i] / 100) * W;
          const x0 = x;
          x += w;
          const t = RES_TONE[outs[i].kind];
          return (
            <g key={c.name} className={`tone-${t}`}>
              <rect x={x0} y={374} width={w - 4} height={44} rx={8} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.5 }} />
              {w > 90 && (
                <text x={x0 + 10} y={401} fontSize={13} fontWeight={700} style={{ fill: 'var(--tone)' }}>
                  {c.name} · {mix[i]}%
                </text>
              )}
            </g>
          );
        })}
        <Html x={40} y={430} w={880} h={100}>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 12, lineHeight: '20px' }}>
            {CLIENTS.map((c, i) => (
              <div key={c.name} style={{ color: `var(--c-${RES_TONE[outs[i].kind]})` }}>
                {c.name}: {outs[i].log}
              </div>
            ))}
          </div>
        </Html>
      </g>
    );
  }
  // decay
  const weeks = Array.from({ length: 17 }, (_, w) => w);
  const X = 70;
  const BW = 50;
  const base = 508;
  const Hh = 128;
  const tones: Tone[] = ['app', 'net', 'kernel'];
  return (
    <g>
      <Label x={40} y={348} size={14} weight={700}>
        Lưu lượng /v1 theo phiên bản app (% so với tuần 0)
      </Label>
      {CLIENTS.map((c, i) => (
        <g key={c.name} className={`tone-${tones[i]}`}>
          <rect x={640 + i * 100} y={338} width={12} height={12} rx={3} style={{ fill: 'var(--tone)' }} />
          <text x={656 + i * 100} y={349} fontSize={12} style={{ fill: 'var(--text)' }}>
            {c.name}
          </text>
        </g>
      ))}
      <line x1={X - 6} x2={X + 17 * BW} y1={base} y2={base} style={{ stroke: 'var(--line-2)' }} />
      {weeks.map((w) => {
        const shown = w <= b.upto;
        const sh = v1Share(mix, w, b.force, b.sunset);
        let y = base;
        const total = sum(sh);
        return (
          <g key={w} opacity={shown ? 1 : 0.12}>
            {sh.map((v, i) => {
              const h = (v / 100) * Hh;
              y -= h;
              return <rect key={i} x={X + w * BW + 8} y={y} width={BW - 16} height={Math.max(0, h)} className={`tone-${tones[i]}`} style={{ fill: 'var(--tone)', opacity: 0.85 }} />;
            })}
            <text x={X + w * BW + BW / 2} y={base + 14} textAnchor="middle" fontSize={10.5} className="mono" style={{ fill: 'var(--muted)' }}>
              {w}
            </text>
            {shown && (w % 2 === 0 || w === b.upto) && (
              <text x={X + w * BW + BW / 2} y={Math.min(y, base) - 4} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--text)' }}>
                {pct(total)}
              </text>
            )}
          </g>
        );
      })}
      {b.force && (
        <g>
          <line x1={X + (FORCE_W + 1) * BW} x2={X + (FORCE_W + 1) * BW} y1={368} y2={base} style={{ stroke: 'var(--c-dns)', strokeDasharray: '5 4', strokeWidth: 1.5 }} />
          <text x={X + (FORCE_W + 1) * BW + 6} y={380} fontSize={12} style={{ fill: 'var(--c-dns)' }}>
            ép cập nhật
          </text>
        </g>
      )}
      {b.sunset && (
        <g>
          <line x1={X + SUNSET_W * BW} x2={X + SUNSET_W * BW} y1={368} y2={base} style={{ stroke: 'var(--c-danger)', strokeDasharray: '5 4', strokeWidth: 1.5 }} />
          <text x={X + SUNSET_W * BW + 6} y={398} fontSize={12} style={{ fill: 'var(--c-danger)' }}>
            Sunset: 410
          </text>
        </g>
      )}
      <text x={X - 10} y={base + 14} textAnchor="end" fontSize={10.5} style={{ fill: 'var(--muted)' }}>
        tuần
      </text>
    </g>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần?</h2>
      <p>
        Server deploy lại trong vài phút, nhưng app mobile đã cài thì sống trên máy người dùng hàng tháng, hàng năm. Đối tác tích hợp API
        của bạn còn chậm hơn: họ có roadmap riêng. Mỗi lần bạn đổi hình dạng hay ý nghĩa của request/response, bạn đang đơn phương sửa một
        hợp đồng mà phía bên kia không ký lại được. <b>Versioning</b> và <b>tương thích ngược</b> là kỷ luật để tiến hoá API mà không làm vỡ
        những client bạn không kiểm soát. Nền tảng thiết kế API xem ở <a href="#/lesson/rest-api-design">Thiết kế REST API</a>.
      </p>

      <h2>Cách hoạt động</h2>
      <h3>1. Phân loại thay đổi</h3>
      <table>
        <thead>
          <tr>
            <th>Thay đổi</th>
            <th>Response</th>
            <th>Request</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Thêm trường</td>
            <td>an toàn nếu client bỏ qua key lạ</td>
            <td>an toàn nếu tuỳ chọn; phá vỡ nếu bắt buộc</td>
          </tr>
          <tr>
            <td>Xoá / đổi tên trường</td>
            <td>phá vỡ</td>
            <td>phá vỡ nếu server bắt đầu từ chối trường cũ</td>
          </tr>
          <tr>
            <td>Đổi kiểu</td>
            <td>phá vỡ</td>
            <td>phá vỡ</td>
          </tr>
          <tr>
            <td>Thêm giá trị enum</td>
            <td>phá vỡ client có enum đóng</td>
            <td>an toàn (server nhận thêm giá trị)</td>
          </tr>
          <tr>
            <td>Đổi ngữ nghĩa, đơn vị, mặc định</td>
            <td colSpan={2}>luôn phá vỡ, và không công cụ nào phát hiện</td>
          </tr>
        </tbody>
      </table>
      <h3>2. Ưu tiên thay đổi cộng thêm + tolerant reader</h3>
      <p>
        Client bỏ qua key lạ, enum có nhánh <code>UNKNOWN</code>, trường tuỳ chọn có mặc định. Server bỏ qua trường lạ trong request và
        không bắt buộc thêm gì. Với kotlinx.serialization: <code>ignoreUnknownKeys</code> + <code>coerceInputValues</code>; Jackson thuần:{' '}
        <code>FAIL_ON_UNKNOWN_PROPERTIES=false</code> (Spring Boot đã tắt sẵn); Swift <code>Codable</code> bỏ qua key lạ nhưng enum lạ vẫn
        ném lỗi nếu không tự viết <code>init(from:)</code>.
      </p>
      <h3>3. Expand–contract cho API</h3>
      <p>
        Thêm cái mới bên cạnh cái cũ (expand), chuyển client sang cái mới, đo tới khi không ai dùng cái cũ, rồi mới xoá (contract). Giống
        hệt <a href="#/lesson/zero-downtime-migration">đổi schema DB không downtime</a>, chỉ là "client" ở đây sống lâu hơn nhiều.
      </p>
      <h3>4. Version mới khi buộc phải phá vỡ</h3>
      <p>
        Một service, nhiều DTO: <code>/v1</code> đóng băng, ánh xạ ngược từ model mới; <code>/v2</code> mang hình dạng mới. Khai tử có lộ
        trình: header <code>Deprecation</code> (RFC 9745) và <code>Sunset</code> (RFC 8594), <code>Link rel="successor-version"</code>, đo
        lưu lượng theo phiên bản app, ép cập nhật bằng <code>minSupportedVersion</code>, brownout thử, rồi trả <code>410 Gone</code>.
      </p>

      <h2>So sánh ba chiến lược trên các thay đổi của bài (phân bố 55/30/15)</h2>
      <table>
        <thead>
          <tr>
            <th>Thay đổi</th>
            <th>Sửa tại chỗ</th>
            <th>Chỉ cộng thêm</th>
            <th>Version mới</th>
          </tr>
        </thead>
        <tbody>
          {(Object.keys(CH_LABEL) as Change[]).map((c) => (
            <tr key={c}>
              <td>{CH_LABEL[c]}</td>
              {(['inplace', 'additive', 'newversion'] as Strat[]).map((s) => {
                const o = [0, 1, 2].map((i) => outcome(c, s, i));
                const bad = sum(MIX.normal.filter((_, i) => o[i].kind !== 'ok'));
                const silent = o.some((x) => x.kind === 'wrong' || x.kind === 'blank');
                return <td key={s}>{bad === 0 ? '0%' : `${bad}%${silent ? ' (có lỗi âm thầm)' : ''}`}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        "Chỉ cộng thêm" thất bại ở hầu hết các dòng chỉ vì một bản app nghiêm ngặt chiếm 15%. Đó là lý do tolerant reader phải có từ bản
        app đầu tiên, cùng với cơ chế <code>minSupportedVersion</code>.
      </p>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Thêm trường luôn an toàn."</b> Chỉ khi mọi client bỏ qua key lạ. kotlinx.serialization mặc định ném lỗi, Jackson thuần (ngoài
          Spring Boot) cũng vậy.
        </li>
        <li>
          <b>"Thêm giá trị enum không phá ai."</b> Client có <code>switch</code>/<code>when</code> đầy đủ mà không có nhánh mặc định sẽ
          crash hoặc rơi vào trạng thái lạ. Một đơn REFUNDING có thể làm hỏng cả danh sách đơn.
        </li>
        <li>
          <b>Serialize thẳng entity ORM ra JSON.</b> Đổi tên cột là đổi API mà không ai nhận ra. Luôn có DTO riêng cho từng version.
        </li>
        <li>
          <b>Copy cả codebase cho v2.</b> Hai bản logic sẽ trôi dần khỏi nhau. Chỉ nhân bản lớp DTO/route.
        </li>
        <li>
          <b>Chỉ làm expand, không bao giờ contract.</b> API phình mãi với các trường deprecated không ai dám xoá vì không đo ai còn dùng.
        </li>
        <li>
          <b>Tắt v1 theo lịch mà không đo.</b> Ngày Sunset là quyết định dựa trên số liệu lưu lượng theo phiên bản/đối tác, không phải ngày
          trên lịch.
        </li>
        <li>
          <b>Tin rằng contract test bắt được mọi thứ.</b> Pact không thấy client nghiêm ngặt với trường thừa, không thấy giá trị enum mới nếu
          không có provider state tương ứng, và mù hoàn toàn với ngữ nghĩa.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`# so hai bản OpenAPI, liệt kê thay đổi phá vỡ (chạy trong CI)
oasdiff breaking openapi-main.yaml openapi-pr.yaml --fail-on ERR

# ai còn gọi /v1, chia theo phiên bản app (PromQL)
sum by (app) (rate(api_v1_calls_total[1h]))

# xem header khai tử
curl -sI https://api.shop.vn/v1/orders/1042 | grep -iE 'deprecation|sunset|link'

# Pact: provider kiểm tra mọi pact, rồi hỏi có được deploy không
pact-broker can-i-deploy --pacticipant shop-api --version $GIT_SHA --to-environment production`}</code>
      </pre>
      <ul>
        <li>
          Định dạng dữ liệu và chuyện số thập phân, kiểu số lớn khi serialize: <a href="#/lesson/serialization">Serialization</a>.
        </li>
        <li>
          GraphQL tránh version bằng cách cho client chọn trường và đánh dấu <code>@deprecated</code> từng trường; xem{' '}
          <a href="#/lesson/graphql">GraphQL</a>. gRPC/Protobuf có luật tương thích riêng (không đổi số hiệu field, không tái dùng số đã
          xoá); xem <a href="#/lesson/grpc">gRPC</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'api-versioning',
  section: 'api',
  order: 715,
  level: 'Middle',
  title: 'Versioning API & tương thích ngược',
  short: 'API versioning',
  summary:
    'App mobile bản cũ vẫn chạy trên máy người dùng: thay đổi nào phá vỡ client, version qua URL hay header, thêm trường an toàn, deprecate có lộ trình và đo ai còn gọi API cũ.',
  code: [
    { name: 'server', lang: 'go', source: '', variants: SERVER, caption: 'Một service, DTO riêng cho /v1 và /v2, header khai tử, đọc khoan dung' },
    { name: 'contract', lang: 'text', source: CONTRACT, caption: 'Diff OpenAPI của 6 thay đổi và kết quả kiểm tra' },
    { name: 'clients', lang: 'text', source: CLIENTS_SRC, caption: 'Ba bản app đọc JSON thế nào (Kotlin)' },
  ],
  inputs: [
    {
      key: 'change',
      label: 'Thay đổi muốn làm',
      type: 'select',
      options: [
        { value: 'add_field', label: 'Thêm trường vào response' },
        { value: 'rename', label: 'Đổi tên name → fullName' },
        { value: 'type', label: 'Đổi kiểu price số → chuỗi' },
        { value: 'required', label: 'Thêm trường bắt buộc vào request' },
        { value: 'enum', label: 'Thêm giá trị enum REFUNDING' },
        { value: 'semantic', label: 'Đổi nghĩa price (không đổi hình dạng)' },
      ],
    },
    {
      key: 'strategy',
      label: 'Chiến lược',
      type: 'select',
      options: [
        { value: 'inplace', label: 'Sửa tại chỗ' },
        { value: 'additive', label: 'Chỉ cộng thêm (expand)' },
        { value: 'newversion', label: 'Tạo version mới /v2' },
      ],
    },
    {
      key: 'mix',
      label: 'Phân bố phiên bản app',
      type: 'select',
      options: [
        { value: 'normal', label: '3.2: 55% · 3.0: 30% · 2.8: 15%' },
        { value: 'tail', label: 'Đuôi dài: 30% · 25% · 45%' },
      ],
    },
  ],
  defaults: { change: 'enum', strategy: 'inplace', mix: 'normal' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'ok', label: 'Hoạt động đúng / phần thêm mới' },
    { tone: 'danger', label: 'Lỗi thấy được (crash, 400)' },
    { tone: 'kernel', label: 'Sai âm thầm / server' },
    { tone: 'app', label: 'App 3.2' },
    { tone: 'net', label: 'App 3.0' },
  ],
};

export default lesson;
