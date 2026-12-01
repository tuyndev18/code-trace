import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, Wire, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface F {
  k: string;
  v: string;
  t: string;
  tone?: Tone;
}
interface Cell {
  b: string;
  tone: Tone;
}
type WireData =
  | { kind: 'none' }
  | { kind: 'json'; lines: string[] }
  | { kind: 'hex'; cells: Cell[]; more: number };

interface S {
  serverSub: string;
  server: F[];
  wireSub: string;
  wire: WireData;
  clientSub: string;
  client: F[];
  active: '' | 'server' | 'wire' | 'client';
  table: null | { title: string; head: string[]; rows: string[][]; hl: number[] };
  pills: { text: string; tone: Tone }[];
}

type Fmt = 'json' | 'proto';
type R = ReturnType<typeof recorder<S>>;

/* ---------- Mã hoá protobuf thật (để hiện byte đúng) ---------- */

interface Seg {
  label: string;
  wt: number;
  tone: Tone;
  tag: number[];
  len: number[];
  val: number[];
}
function varint(n: bigint | number): number[] {
  let v = BigInt.asUintN(64, BigInt(n));
  const out: number[] = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
  return out;
}
const utf8 = (s: string) => [...new TextEncoder().encode(s)];
function f64(x: number): number[] {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setFloat64(0, x, true);
  return [...new Uint8Array(dv.buffer)];
}
function seg(label: string, no: number, wt: number, tone: Tone, val: number[]): Seg {
  return { label, wt, tone, tag: varint((no << 3) | wt), len: wt === 2 ? varint(val.length) : [], val };
}
const bytesOf = (segs: Seg[]) => segs.flatMap((g) => [...g.tag, ...g.len, ...g.val]);
const hx = (b: number) => b.toString(16).padStart(2, '0');
const WT = ['0 varint', '1 i64', '2 LEN', '', '', '5 i32'];

function pbCells(segs: Seg[]): Cell[] {
  return segs.flatMap((g) => [
    ...g.tag.map((b) => ({ b: hx(b), tone: 'dns' as Tone })),
    ...g.len.map((b) => ({ b: hx(b), tone: 'muted' as Tone })),
    ...g.val.map((b) => ({ b: hx(b), tone: g.tone })),
  ]);
}
function pbRows(segs: Seg[]): string[][] {
  return segs.map((g) => {
    const rest = [...g.len, ...g.val].map(hx);
    const txt = rest.length > 10 ? `${rest.slice(0, 9).join(' ')} …(+${rest.length - 9})` : rest.join(' ');
    return [g.label, g.tag.map(hx).join(' '), WT[g.wt], txt];
  });
}

/* ---------- JSON ---------- */

type Entry = [string, string];
const compact = (es: Entry[]) => `{${es.map(([k, v]) => `"${k}":${v}`).join(',')}}`;
const jsonSize = (es: Entry[]) => utf8(compact(es)).length;
const pretty = (es: Entry[]) => ['{', ...es.map(([k, v], i) => `  "${k}": ${v.replace(/,"/g, ', "').replace(/":/g, '": ')}${i < es.length - 1 ? ',' : ''}`), '}'];
function jsonCells(es: Entry[], max = 64): { cells: Cell[]; more: number } {
  const parts: [string, Tone][] = [['{', 'muted']];
  es.forEach(([k, v], i) => {
    parts.push([`"${k}"`, 'dns'], [':', 'muted'], [v, 'app']);
    if (i < es.length - 1) parts.push([',', 'muted']);
  });
  parts.push(['}', 'muted']);
  const cells = parts.flatMap(([t, tone]) => utf8(t).map((b) => ({ b: hx(b), tone })));
  return { cells: cells.slice(0, max), more: Math.max(0, cells.length - max) };
}

/* ---------------- Dữ liệu từng tình huống ---------------- */

const BIG = '9007199254740993';
const BIG_JS = '9007199254740992';
const TS = 1796030100; // 2026-11-30T09:15:00Z

const ITEM = seg('items[0]', 8, 2, 'hw', bytesOf([seg('sku', 1, 2, 'hw', utf8('TSHIRT')), seg('qty', 2, 0, 'hw', varint(2))]));

const PB = {
  bigint: [seg('id = 1', 1, 0, 'app', varint(BigInt(BIG))), seg('status = 6', 6, 0, 'net', varint(1)), ITEM],
  moneyBad: [seg('id = 1', 1, 0, 'app', varint(1042)), seg('total = 2 (double)', 2, 1, 'danger', f64(10.1 + 20.2)), seg('currency = 3', 3, 2, 'net', utf8('USD'))],
  moneyFix: [seg('id = 1', 1, 0, 'app', varint(1042)), seg('currency = 3', 3, 2, 'net', utf8('USD')), seg('total_minor = 10', 10, 0, 'ok', varint(3030))],
  timeBad: [seg('id = 1', 1, 0, 'app', varint(1042)), seg('created_at = 5 (string)', 5, 2, 'danger', utf8('2026-11-30T09:15:00'))],
  timeFix: [seg('id = 1', 1, 0, 'app', varint(1042)), seg('created_at = 5 (Timestamp)', 5, 2, 'ok', bytesOf([seg('seconds', 1, 0, 'ok', varint(TS))]))],
  v1: [
    seg('id = 1', 1, 0, 'app', varint(1042)),
    seg('currency = 3', 3, 2, 'net', utf8('USD')),
    seg('discount = 4', 4, 0, 'hw', varint(500)),
    seg('status = 6', 6, 0, 'net', varint(1)),
    seg('total_minor = 10', 10, 0, 'app', varint(3030)),
  ],
  v2: [
    seg('id = 1', 1, 0, 'app', varint(1042)),
    seg('currency = 3', 3, 2, 'net', utf8('USD')),
    seg('status = 6', 6, 0, 'danger', varint(3)),
    seg('coupon = 9 (mới)', 9, 2, 'ok', utf8('BF2026')),
    seg('total_minor = 10', 10, 0, 'app', varint(3030)),
  ],
  v3: [
    seg('id = 1', 1, 0, 'app', varint(1042)),
    seg('currency = 3', 3, 2, 'net', utf8('USD')),
    seg('points = 4 (dùng lại số!)', 4, 0, 'danger', varint(12000)),
    seg('status = 6', 6, 0, 'net', varint(1)),
    seg('total_minor = 10', 10, 0, 'app', varint(3030)),
  ],
};

const JS = {
  bigint: [
    ['id', BIG],
    ['status', '"PAID"'],
    ['items', '[{"sku":"TSHIRT","qty":2}]'],
  ] as Entry[],
  bigintFix: [
    ['id', `"${BIG}"`],
    ['status', '"PAID"'],
    ['items', '[{"sku":"TSHIRT","qty":2}]'],
  ] as Entry[],
  moneyBad: [
    ['id', '1042'],
    ['subtotal', '10.1'],
    ['fee', '20.2'],
    ['total', '30.299999999999997'],
    ['currency', '"USD"'],
  ] as Entry[],
  moneyFix: [
    ['id', '1042'],
    ['subtotal_minor', '1010'],
    ['fee_minor', '2020'],
    ['total_minor', '3030'],
    ['currency', '"USD"'],
  ] as Entry[],
  timeBad: [
    ['id', '1042'],
    ['created_at', '"2026-11-30T09:15:00"'],
    ['deliver_on', '"2026-12-01"'],
  ] as Entry[],
  timeFix: [
    ['id', '1042'],
    ['created_at', '"2026-11-30T09:15:00Z"'],
    ['deliver_on', '"2026-12-01"'],
  ] as Entry[],
  v1: [
    ['id', '1042'],
    ['status', '"PAID"'],
    ['total_minor', '3030'],
    ['currency', '"USD"'],
    ['note', 'null'],
  ] as Entry[],
  v2: [
    ['id', '1042'],
    ['status', '"PARTIALLY_REFUNDED"'],
    ['total_minor', '3030'],
    ['currency', '"USD"'],
    ['note', 'null'],
    ['coupon', '"BF2026"'],
  ] as Entry[],
};

const SERVER: Record<string, F[]> = {
  bigint: [
    { k: 'id', v: BIG, t: 'int64 = 2^53 + 1', tone: 'app' },
    { k: 'status', v: 'PAID', t: 'enum Status' },
    { k: 'items', v: '[{TSHIRT, qty 2}]', t: '[]Item' },
  ],
  money: [
    { k: 'id', v: '1042', t: 'int64' },
    { k: 'subtotal', v: '10.1', t: 'float64' },
    { k: 'fee', v: '20.2', t: 'float64' },
    { k: 'total', v: '30.299999999999997', t: 'float64 = subtotal + fee', tone: 'danger' },
    { k: 'currency', v: 'USD', t: 'string' },
  ],
  time: [
    { k: 'id', v: '1042', t: 'int64' },
    { k: 'created_at', v: '2026-11-30 09:15:00', t: 'timestamp KHÔNG múi giờ (là UTC)', tone: 'danger' },
    { k: 'deliver_on', v: '2026-12-01', t: 'date (ngày thuần)' },
  ],
  evolve: [
    { k: 'id', v: '1042', t: 'int64' },
    { k: 'status', v: 'PAID', t: 'enum Status' },
    { k: 'total_minor', v: '3030', t: 'int64 (cent)' },
    { k: 'currency', v: 'USD', t: 'string' },
    { k: 'note', v: 'null', t: '*string (chưa có ghi chú)' },
  ],
};

/* ---------------- Code ---------------- */

const ORDER: CodeFile['variants'] = {
  go: {
    file: 'order.go',
    source: `// order.go: model gửi ra API (encoding/json + protobuf)
type Status string // "PAID", "SHIPPED"…: gửi tên, không gửi số thứ tự «status»

type Order struct { «struct»
	// SAI: ID int64 \`json:"id"\` → số > 2^53 bị JavaScript làm tròn «idBad»
	ID int64 \`json:"id,string"\` // ghi "9007199254740993" (có nháy) «id»
	// SAI: Total float64 \`json:"total"\` → 10.1 + 20.2 = 30.299999999999997 «moneyBad»
	TotalMinor int64  \`json:"total_minor"\` // 3030 = 30,30 USD «money»
	Currency   string \`json:"currency"\`    // ISO 4217: USD 2 số lẻ, VND 0 «money»
	// SAI: CreatedAt string = t.Format("2006-01-02T15:04:05") → mất múi giờ «timeBad»
	CreatedAt time.Time \`json:"created_at"\` // RFC 3339: "2026-11-30T09:15:00Z" «time»
	DeliverOn string    \`json:"deliver_on"\` // ngày thuần "2026-12-01" «time»
	Status    Status    \`json:"status"\` «status»
	Note      *string   \`json:"note"\`             // nil → null, không omitempty «note»
	Coupon    string    \`json:"coupon,omitempty"\` // v2 thêm: client cũ bỏ qua «evolve»
}

func writeJSON(w http.ResponseWriter, o *Order) error { «encode»
	w.Header().Set("Content-Type", "application/json") «encode»
	return json.NewEncoder(w).Encode(o) // reflection đọc tag từng field «encode»
}

func writeProto(w http.ResponseWriter, o *pb.Order) error { «encodePb»
	b, err := proto.Marshal(o) // theo số field trong order.proto «encodePb»
	if err != nil { return err }
	_, err = w.Write(b) «encodePb»
	return err
}
`,
  },
  node: {
    file: 'order.ts',
    source: `// order.ts: model gửi ra API (Express + @bufbuild/protobuf)
type Order = { «struct»
  // SAI: id: number → không giữ nổi 9007199254740993 «idBad»
  id: bigint; // pg trả bigint dạng chuỗi; giữ bằng BigInt «id»
  // SAI: total: number = 10.1 + 20.2 → 30.299999999999997 «moneyBad»
  totalMinor: number; // 3030 = 30,30 USD (số nguyên nhỏ, an toàn) «money»
  currency: "USD" | "VND"; «money»
  // SAI: createdAt: dayjs(d).format("YYYY-MM-DDTHH:mm:ss") → mất múi giờ «timeBad»
  createdAt: Date; // toJSON() → "2026-11-30T09:15:00.000Z" «time»
  deliverOn: string; // ngày thuần "2026-12-01", không đổi sang Date «time»
  status: "PAID" | "SHIPPED" | "PARTIALLY_REFUNDED"; «status»
  note: string | null; // null khác với vắng mặt «note»
  coupon?: string; // v2 thêm: client cũ bỏ qua «evolve»
};

app.get("/orders/:id", async (req, res) => { «encode»
  const o = await repo.find(req.params.id);
  res.type("application/json").send(JSON.stringify(o, (k, v) => «encode»
    typeof v === "bigint" ? v.toString() : v)); // BigInt → "900…993" «encode,id»
});

app.get("/orders/:id.pb", async (req, res) => { «encodePb»
  const msg = toProto(await repo.find(req.params.id)); «encodePb»
  res.type("application/x-protobuf").send(Buffer.from(toBinary(OrderSchema, msg))); «encodePb»
});
`,
  },
  java: {
    file: 'Order.java',
    source: `// Order.java: record gửi ra API (Spring Boot + Jackson)
public record Order( «struct»
    // SAI: long id → Jackson ghi số, JavaScript làm tròn «idBad»
    @JsonSerialize(using = ToStringSerializer.class) long id, // "9007199254740993" «id»
    // SAI: double total → 10.1 + 20.2 = 30.299999999999997 «moneyBad»
    long totalMinor, // 3030 = 30,30 USD «money»
    String currency, // hoặc BigDecimal + @JsonFormat(shape = STRING) → "30.30" «money»
    // SAI: LocalDateTime createdAt → "2026-11-30T09:15:00", không múi giờ «timeBad»
    Instant createdAt, // "2026-11-30T09:15:00Z" «time»
    LocalDate deliverOn, // ngày thuần "2026-12-01" «time»
    Status status, // enum: Jackson ghi tên "PAID" «status»
    @JsonInclude(JsonInclude.Include.ALWAYS) String note, // null vẫn ghi ra «note»
    @JsonInclude(JsonInclude.Include.NON_NULL) String coupon // v2 thêm «evolve»
) {}

@GetMapping("/orders/{id}") «encode»
Order get(@PathVariable long id) { return repo.find(id); } // Jackson serialize «encode»

@GetMapping(value = "/orders/{id}", produces = "application/x-protobuf") «encodePb»
byte[] getPb(@PathVariable long id) { «encodePb»
    return OrderMapper.toProto(repo.find(id)).toByteArray(); // theo order.proto «encodePb»
}
`,
  },
  csharp: {
    file: 'Order.cs',
    source: `// Order.cs: record gửi ra API (ASP.NET Core + System.Text.Json)
public record Order( «struct»
    // SAI: long Id → ghi số, JavaScript làm tròn «idBad»
    [property: JsonNumberHandling(JsonNumberHandling.WriteAsString)] long Id, // "9007…993" «id»
    // SAI: double Total → 10.1 + 20.2 = 30.299999999999997 «moneyBad»
    long TotalMinor, // 3030 = 30,30 USD; hoặc decimal (cơ số 10, 128 bit) «money»
    string Currency, «money»
    // SAI: DateTime (Kind = Unspecified) → "2026-11-30T09:15:00", không múi giờ «timeBad»
    DateTimeOffset CreatedAt, // "2026-11-30T09:15:00+00:00" «time»
    DateOnly DeliverOn, // "2026-12-01" «time»
    [property: JsonConverter(typeof(JsonStringEnumConverter<Status>))] Status Status, // mặc định enum ra SỐ «status»
    string? Note, // null ghi ra "note": null «note»
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Coupon // v2 «evolve»
);

app.MapGet("/orders/{id:long}", async (long id, OrderRepo repo) => «encode»
    Results.Json(await repo.FindAsync(id))); // System.Text.Json serialize «encode»

app.MapGet("/orders/{id:long}.pb", async (long id, OrderRepo repo) => «encodePb»
    Results.Bytes((await repo.FindAsync(id)).ToProto().ToByteArray(), «encodePb»
                  "application/x-protobuf")); // Google.Protobuf «encodePb»
`,
  },
  rust: {
    file: 'order.rs',
    source: `// order.rs: struct gửi ra API (serde + serde_with + chrono + prost)
#[serde_as]
#[derive(Serialize, Deserialize)]
pub struct Order { «struct»
    // SAI: pub id: i64 → serde ghi số, JavaScript làm tròn «idBad»
    #[serde_as(as = "DisplayFromStr")] pub id: i64, // "9007199254740993" «id»
    // SAI: pub total: f64 → 10.1 + 20.2 = 30.299999999999997 «moneyBad»
    pub total_minor: i64, // 3030 = 30,30 USD; hoặc rust_decimal::Decimal «money»
    pub currency: String, «money»
    // SAI: pub created_at: NaiveDateTime → "2026-11-30T09:15:00", không múi giờ «timeBad»
    pub created_at: DateTime<Utc>, // "2026-11-30T09:15:00Z" «time»
    pub deliver_on: NaiveDate, // "2026-12-01" «time»
    pub status: Status, // #[serde(rename_all = "SCREAMING_SNAKE_CASE")] → "PAID" «status»
    pub note: Option<String>, // None → null «note»
    #[serde(skip_serializing_if = "Option::is_none")] pub coupon: Option<String>, // v2 «evolve»
}

async fn get_order(Path(id): Path<i64>, State(st): State<AppState>) -> Json<Order> { «encode»
    Json(st.repo.find(id).await) // serde_json serialize «encode»
}

async fn get_order_pb(Path(id): Path<i64>, State(st): State<AppState>) -> Vec<u8> { «encodePb»
    pb::Order::from(st.repo.find(id).await).encode_to_vec() // prost, theo order.proto «encodePb»
}
`,
  },
};

const PROTO = `// order.proto: hợp đồng giữa server và client
syntax = "proto3";
package shop.v1;
import "google/protobuf/timestamp.proto";

enum Status {
  STATUS_UNSPECIFIED = 0;            // 0 là mặc định: để dành cho "không rõ"
  STATUS_PAID = 1;
  STATUS_SHIPPED = 2;
  STATUS_PARTIALLY_REFUNDED = 3;     // v2 thêm: client cũ chỉ thấy số 3
}

message Order {
  int64 id = 1 [jstype = JS_STRING];   // varint chính xác; code JS sinh ra string
  reserved 2, 4;                       // 2: double total (đã bỏ), 4: int32 discount
  reserved "total", "discount";        // cấm dùng lại cả số lẫn tên
  string currency = 3;                 // ISO 4217: "USD", "VND"
  google.protobuf.Timestamp created_at = 5;   // giây + nano từ epoch, luôn UTC
  Status status = 6;
  optional string note = 7;            // optional: biết "chưa đặt" khác ""
  repeated Item items = 8;
  string coupon = 9;                   // v2 thêm field mới: an toàn
  int64 total_minor = 10;              // 3030 = 30,30 USD (số mới, không dùng lại 2)
}
message Item { string sku = 1; int32 qty = 2; }
`;

const CLIENT = `// client.ts: trình duyệt / React Native đọc đơn hàng
const res = await fetch(\`/orders/\${id}\`);
const o = await res.json();             // = JSON.parse: mọi number thành float64

// (1) Số lớn: nếu id là number thì đã bị làm tròn
const detailUrl = \`/orders/\${o.id}\`;    // id sai → trỏ sang đơn khác
// (2) Tiền: không làm toán tiền bằng number, server là nguồn sự thật
const label = money.format(o.total_minor / 10 ** DIGITS[o.currency]);
// (3) Ngày giờ: chuỗi không có offset bị hiểu là giờ ĐỊA PHƯƠNG
const created = new Date(o.created_at);
const deliver = o.deliver_on;            // ngày thuần: giữ nguyên chuỗi
// (4) Enum: luôn có nhánh cho giá trị chưa biết
const STATUS: Record<string, string> = { PAID: "Đã thanh toán", SHIPPED: "Đang giao" };
const text = STATUS[o.status] ?? "Đang cập nhật";
// (5) Protobuf: cần đúng schema mới giải mã được
const msg = fromBinary(OrderSchema, new Uint8Array(await res.arrayBuffer()));
// msg.id: string (jstype = JS_STRING) · msg.createdAt: Timestamp
`;

/* ---------------- Dựng các bước ---------------- */

const blank: S = {
  serverSub: '',
  server: [],
  wireSub: '',
  wire: { kind: 'none' },
  clientSub: 'chưa nhận',
  client: [],
  active: '',
  table: null,
  pills: [],
};

const KASE_NAME: Record<string, string> = { bigint: 'số lớn', money: 'tiền', time: 'ngày giờ', evolve: 'thêm/đổi trường' };

function build(inputs: Record<string, unknown>) {
  const fmt: Fmt = inputs.format === 'proto' ? 'proto' : 'json';
  const kase = ['bigint', 'money', 'time', 'evolve'].includes(String(inputs.kase)) ? String(inputs.kase) : 'bigint';
  const r = recorder<S>(structuredClone(blank));
  const s = r.state;

  const jsonStart = kase === 'bigint' ? JS.bigint : kase === 'money' ? JS.moneyBad : kase === 'time' ? JS.timeBad : JS.v1;
  const pbStart = kase === 'bigint' ? PB.bigint : kase === 'money' ? PB.moneyBad : kase === 'time' ? PB.timeBad : PB.v1;

  /* ---- Phần chung 1: Order trong bộ nhớ ---- */
  s.server = SERVER[kase];
  s.serverSub = 'Order trong RAM (Go struct)';
  s.active = 'server';
  r.step({
    title: `Order trong bộ nhớ server · tình huống: ${KASE_NAME[kase]}`,
    note: (
      <>
        <p>
          Server vừa đọc đơn hàng từ PostgreSQL thành một object trong RAM. Mỗi field có <b>kiểu</b> của ngôn ngữ: <code>int64</code> chiếm 8
          byte nhị phân, <code>float64</code> theo chuẩn IEEE 754, thời gian là một struct, enum thực chất là một số nguyên, danh sách là con
          trỏ tới vùng nhớ khác.
        </p>
        <p>
          Client (trình duyệt, app mobile, service khác) cần nhận đúng object này. Bài theo dõi một đơn hàng đi qua ba chặng:{' '}
          <b>bộ nhớ server → byte trên dây → bộ nhớ client</b>, với định dạng <b>{fmt === 'json' ? 'JSON' : 'Protobuf'}</b>.
        </p>
      </>
    ),
    code: 'order:@struct',
    log: log.app(`format=${fmt}, tình huống=${KASE_NAME[kase]}`),
  });

  s.table = {
    title: 'Vì sao không gửi thẳng vùng nhớ?',
    head: ['Trong RAM', 'Vấn đề nếu chép nguyên byte'],
    rows: [
      ['con trỏ (items, chuỗi)', 'địa chỉ chỉ có nghĩa trong process này'],
      ['thứ tự byte (endianness)', 'x86 little-endian, máy khác có thể ngược'],
      ['bố cục struct, padding', 'mỗi ngôn ngữ, compiler, phiên bản một kiểu'],
      ['kiểu riêng của ngôn ngữ', 'JS không có int64, Go không có BigDecimal'],
    ],
    hl: [],
  };
  r.step({
    title: 'Vì sao không gửi thẳng vùng nhớ đi?',
    note: (
      <>
        <p>
          Byte của object trong RAM vô nghĩa với máy khác: con trỏ <code>items</code> là một địa chỉ chỉ tồn tại trong process này, struct có
          padding tuỳ compiler, và client có thể viết bằng ngôn ngữ không có kiểu tương ứng (JavaScript không có <code>int64</code>).
        </p>
        <p>
          <b>Serialization</b> (mã hoá) là biến object thành một dãy byte theo một quy ước mà hai bên cùng hiểu; <b>deserialization</b> là chiều
          ngược lại. Mọi bẫy trong bài đều nằm ở chỗ <i>quy ước</i> đó không chở được hết ý nghĩa của kiểu dữ liệu.
        </p>
      </>
    ),
    code: 'order:@struct',
  });

  if (fmt === 'json') {
    /* ---- JSON: encode ---- */
    s.active = 'wire';
    s.wire = { kind: 'json', lines: pretty(jsonStart) };
    s.wireSub = `JSON · ${jsonSize(jsonStart)} byte`;
    s.table = null;
    r.step({
      title: 'Encode JSON: duyệt từng field, ghi ra văn bản',
      note: (
        <>
          <p>
            Thư viện JSON dùng reflection (Go <code>encoding/json</code>, Jackson) hoặc code sinh sẵn (serde, source generator của .NET) để đi qua
            từng field, đọc tên trong tag/annotation, và ghi ra <b>văn bản</b>. Tên field có mặt trong từng message, nên JSON tự mô tả: đọc
            bằng mắt được, không cần schema.
          </p>
          <p>Đây là toàn bộ "hợp đồng": cái gì không nằm trong văn bản này thì client không biết.</p>
        </>
      ),
      code: 'order:@encode',
      log: log.app(`json: ${jsonSize(jsonStart)} bytes`),
    });

    s.table = {
      title: 'JSON chỉ có 6 kiểu: mọi kiểu khác phải "giả" bằng chúng',
      head: ['Kiểu trong server', 'Thành gì trong JSON', 'Mất gì'],
      rows: [
        ['int64, float64, decimal', 'number', 'không phân biệt nguyên/thực, không giới hạn độ chính xác'],
        ['time, date', 'string (tự quy ước)', 'múi giờ, độ chính xác nếu định dạng tự chế'],
        ['enum', 'string hoặc number', 'danh sách giá trị hợp lệ'],
        ['bytes', 'string base64', 'tăng ~33% kích thước'],
        ['null / thiếu field', 'null hoặc không ghi', 'hai trạng thái dễ bị gộp làm một'],
      ],
      hl: kase === 'bigint' || kase === 'money' ? [0] : kase === 'time' ? [1] : [2, 4],
    };
    r.step({
      title: 'JSON chỉ có 6 kiểu dữ liệu',
      note: (
        <>
          <p>
            JSON có đúng 6 kiểu: string, number, boolean, null, object, array. Không có số nguyên riêng, không có decimal, không có ngày giờ, không
            có enum, không có bytes. Mọi kiểu phong phú hơn phải được "giả" bằng 6 kiểu này, và mỗi lần giả là một lần có thể mất thông tin.
          </p>
          <p>
            Spec JSON (RFC 8259) không giới hạn độ dài của <code>number</code>, nhưng cảnh báo: chỉ số nằm trong khoảng của IEEE 754 double mới
            chắc chắn được hiểu giống nhau ở mọi nơi. Dòng tô sáng là thứ sẽ gây chuyện trong tình huống này.
          </p>
        </>
      ),
      code: 'order:@struct',
    });

    const jc = jsonCells(jsonStart);
    s.wire = { kind: 'hex', cells: jc.cells, more: jc.more };
    s.table = null;
    r.step({
      title: 'Trên dây chỉ là byte UTF-8',
      note: (
        <>
          <p>
            Văn bản JSON được mã hoá UTF-8 rồi gửi qua TCP. Byte <code>7b</code> là <code>{'{'}</code>, <code>22</code> là dấu nháy kép. Tên
            field (tím) chiếm phần lớn: với API trả mảng 1.000 đơn hàng, chuỗi <code>"created_at"</code> lặp lại 1.000 lần. Nén gzip/brotli giải
            quyết phần lớn chuyện này.
          </p>
          <p>
            Số cũng được gửi dưới dạng <b>chữ số</b>: <code>{jsonStart[0][1]}</code> là {jsonStart[0][1].length} byte ký tự, không phải 8 byte nhị
            phân.
          </p>
        </>
      ),
      code: 'order:@encode',
      log: log.net(`HTTP/1.1 200 · Content-Type: application/json · ${jsonSize(jsonStart)} B`),
    });
    s.wire = { kind: 'json', lines: pretty(jsonStart) };
  } else {
    /* ---- Protobuf: encode ---- */
    s.table = null;
    s.serverSub = 'Order trong RAM (pb.Order sinh từ .proto)';
    r.step({
      title: 'Protobuf: schema trước, code sinh ra sau',
      note: (
        <>
          <p>
            Với Protobuf, hai bên viết chung một file <code>order.proto</code>, rồi <code>protoc</code>/<code>buf generate</code> sinh class cho
            từng ngôn ngữ. Mỗi field có một <b>số</b> (field number). Trên dây chỉ có số này, <b>không có tên field</b>.
          </p>
          <p>
            Hệ quả: message nhỏ và parse nhanh, nhưng muốn đọc phải có schema, và <b>số field là hợp đồng vĩnh viễn</b>: tên đổi được, số thì
            không.
          </p>
        </>
      ),
      code: 'proto:13-25',
      log: log.app('buf generate → order.pb.go, order_pb.ts, Order.java…'),
    });

    s.active = 'wire';
    s.wire = { kind: 'hex', cells: pbCells(pbStart), more: 0 };
    s.wireSub = `Protobuf · ${bytesOf(pbStart).length} byte`;
    s.table = { title: 'Từng field trên dây: tag (tím) + [độ dài] + giá trị', head: ['Field', 'Tag', 'Wire type', 'Độ dài + giá trị'], rows: pbRows(pbStart), hl: [] };
    r.step({
      title: 'Encode: tag = (số field << 3) | wire type',
      note: (
        <>
          <p>
            Mỗi field được ghi thành <b>tag</b> rồi giá trị. Tag là một varint chứa số field và <b>wire type</b>: 0 = varint (int, bool, enum), 1 =
            8 byte cố định (double, fixed64), 2 = LEN (chuỗi, bytes, message lồng, mảng). Ví dụ <code>{pbRows(pbStart)[0][1]}</code> ={' '}
            <code>(1 &lt;&lt; 3) | 0</code>: field 1, varint.
          </p>
          <p>
            Field có giá trị mặc định (0, chuỗi rỗng, false) <b>không được ghi</b> trong proto3. Cơ bản của định dạng này có ở bài{' '}
            <a href="#/lesson/grpc">gRPC</a>; ở đây ta tập trung vào chuyện kiểu dữ liệu.
          </p>
        </>
      ),
      code: 'order:@encodePb',
      log: log.app(`proto.Marshal → ${bytesOf(pbStart).length} bytes`),
    });

    const first = pbStart[0];
    s.table = {
      title: `Varint của ${kase === 'bigint' ? BIG : '1042'}: 7 bit mỗi byte, bit cao = "còn tiếp"`,
      head: ['Byte', 'Nhị phân', '7 bit dữ liệu'],
      rows: first.val.slice(0, 5).map((b) => [hx(b), b.toString(2).padStart(8, '0'), (b & 0x7f).toString(2).padStart(7, '0') + (b & 0x80 ? ' (còn)' : ' (hết)')]),
      hl: [first.val.length - 1],
    };
    if (first.val.length > 5) s.table.rows.push(['…', `+${first.val.length - 5} byte`, '']);
    r.step({
      title: 'Varint: số nhỏ tốn ít byte',
      note: (
        <>
          <p>
            Varint cắt số thành nhóm 7 bit, nhóm thấp trước; bit cao nhất của mỗi byte báo "còn byte sau". Số 1042 chỉ cần 2 byte (
            <code>92 08</code>), số {BIG} cần 8 byte, số âm kiểu <code>int64</code> luôn tốn 10 byte (dùng <code>sint64</code> nếu hay âm).
          </p>
          <p>
            Quan trọng hơn: varint chở số nguyên <b>chính xác tới từng bit</b>, tối đa 64 bit. Không có chuyện làm tròn trên dây.
          </p>
        </>
      ),
      code: 'proto:14',
    });

    const jsonEq = jsonSize(jsonStart);
    s.table = null;
    s.pills = [
      { text: `Protobuf: ${bytesOf(pbStart).length} byte`, tone: 'ok' },
      { text: `JSON cùng dữ liệu: ${jsonEq} byte`, tone: 'muted' },
    ];
    r.step({
      title: `Kích thước: ${bytesOf(pbStart).length} byte so với ${jsonEq} byte JSON`,
      note: (
        <>
          <p>
            Cùng dữ liệu, JSON (không khoảng trắng) tốn {jsonEq} byte, Protobuf {bytesOf(pbStart).length} byte, khoảng{' '}
            {Math.round((jsonEq / bytesOf(pbStart).length) * 10) / 10} lần ít hơn: không tên field, không dấu nháy, số ở dạng nhị phân. Sau khi gzip
            khoảng cách thu hẹp còn cỡ 1.5–2 lần; lợi thế lớn hơn thường là CPU parse ít hơn và schema chặt chẽ.
          </p>
          <p>
            Cái giá: không đọc được bằng mắt. Debug phải dùng <code>protoc --decode_raw</code> hoặc <code>buf curl</code>.
          </p>
        </>
      ),
      code: 'order:@encodePb',
      log: log.net(`HTTP/2 200 · application/x-protobuf · ${bytesOf(pbStart).length} B`),
    });
    s.pills = [];
  }

  /* ---- Phần riêng từng tình huống ---- */
  if (kase === 'bigint') caseBigint(r, fmt);
  else if (kase === 'money') caseMoney(r, fmt);
  else if (kase === 'time') caseTime(r, fmt);
  else caseEvolve(r, fmt);

  /* ---- Phần chung cuối ---- */
  s.active = 'wire';
  s.table = {
    title: 'Test hợp đồng serialization (chạy trong CI)',
    head: ['Test', 'Bắt được'],
    rows: [
      ['golden file: serialize Order mẫu, so với JSON/bytes đã duyệt', 'đổi tên, đổi kiểu, mất offset'],
      ['dữ liệu biên: id = 2^53 + 1, tiền 10.1 + 20.2, giờ 23:30 VN', 'làm tròn, float, lệch ngày'],
      ['round-trip qua client thật (JS): parse rồi so từng field', 'mất chính xác phía nhận'],
      ['buf breaking / oasdiff so với nhánh main', 'thay đổi phá vỡ hợp đồng'],
    ],
    hl: [1],
  };
  s.pills = [];
  r.step({
    title: 'Test bắt các bẫy này thế nào',
    note: (
      <>
        <p>
          Các lỗi trong bài đều "xanh" với dữ liệu test thông thường (id = 1, tiền 100, giờ 10:00). Test serialization phải dùng{' '}
          <b>dữ liệu biên</b> và so <b>văn bản/byte thật</b> trên dây, không chỉ so object sau khi round-trip trong cùng ngôn ngữ (Go encode rồi Go
          decode thì int64 lúc nào cũng đúng).
        </p>
        <p>
          Golden file (snapshot) làm mọi thay đổi hợp đồng hiện ra trong code review: muốn đổi thì phải cập nhật file và người review sẽ thấy.
        </p>
      </>
    ),
    code: 'order:@encode',
    log: log.ok('go test ./api -run TestOrderJSONGolden: PASS'),
  });

  s.active = 'server';
  s.pills = [{ text: 'ObjectInputStream · pickle · BinaryFormatter → RCE', tone: 'danger' }];
  s.table = {
    title: 'Định dạng nguy hiểm khi đọc dữ liệu không tin cậy',
    head: ['Nền tảng', 'API nguy hiểm', 'Vì sao'],
    rows: [
      ['Java', 'ObjectInputStream.readObject', 'dữ liệu tự chọn class; gadget chain → chạy lệnh'],
      ['Python', 'pickle.loads, yaml.load (không SafeLoader)', 'pickle gọi hàm tuỳ ý khi load'],
      ['.NET', 'BinaryFormatter (đã bị gỡ ở .NET 9)', 'như Java'],
      ['Jackson / Json.NET', 'default typing, TypeNameHandling.All', '"@class" trong JSON chọn kiểu'],
    ],
    hl: [0, 1],
  };
  r.step({
    title: 'An ninh: không deserialize kiểu tuỳ ý',
    note: (
      <>
        <p>
          JSON và Protobuf chỉ chở <b>dữ liệu</b>; kiểu do code của bạn quyết định. Các định dạng "serialize object" như Java native
          serialization, Python <code>pickle</code>, .NET <code>BinaryFormatter</code> để <b>dữ liệu tự chọn class</b> cần tạo. Kẻ tấn công gửi
          một chuỗi byte dựng sẵn (gadget chain, ví dụ qua commons-collections) và server chạy lệnh của họ khi đọc: <b>RCE</b>.
        </p>
        <p>
          Quy tắc: không bao giờ dùng các API này với input từ ngoài (request, cookie, message queue); tắt polymorphic typing theo tên class;
          giới hạn kích thước body (vd 1 MB) và độ sâu lồng nhau để chống JSON bomb.
        </p>
      </>
    ),
    code: 'order:@encode',
    log: log.warn('CVE-2015-4852: Java deserialization → RCE (WebLogic)'),
  });

  s.active = '';
  s.table = null;
  s.pills = [{ text: 'byte trên dây đúng ≠ giá trị client đọc ra đúng', tone: 'kernel' }];
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Serialization là một hợp đồng giữa hai chương trình có hệ thống kiểu khác nhau. Byte đúng trên dây chưa đủ: client phải đọc ra đúng
          kiểu (int64 → chuỗi, tiền → số nguyên/decimal, thời gian → có offset), và hợp đồng phải tiến hoá được mà không làm vỡ bản cũ.
        </p>
        <p>
          Thử đổi <b>Định dạng</b> (JSON ↔ Protobuf) và <b>Tình huống</b> trong tab Thử nghiệm: mỗi định dạng giải quyết một số bẫy và giữ
          nguyên những bẫy khác.
        </p>
      </>
    ),
    code: 'order:@struct',
    log: log.ok('xong'),
  });

  return r.frames;
}

/* ---------- Tình huống: số lớn ---------- */
function caseBigint(r: R, fmt: Fmt) {
  const s = r.state;
  const table = {
    title: 'float64 có 53 bit để chứa phần số: trên 2^53 bắt đầu có lỗ hổng',
    head: ['Số nguyên', 'float64 lưu được?', 'JS đọc ra'],
    rows: [
      ['2^53 − 1 = …991 (MAX_SAFE_INTEGER)', 'chính xác', '…991'],
      ['2^53 = …992', 'chính xác', '…992'],
      ['2^53 + 1 = …993 (id của ta)', 'không: làm tròn về số chẵn', '…992'],
      ['2^53 + 2 = …994', 'chính xác', '…994'],
      ['2^53 + 3 = …995', 'không', '…996'],
      ['ID Snowflake ≈ 2.1 × 10^18', 'bước nhảy 256', 'sai tới ±128'],
    ],
    hl: [2],
  };

  if (fmt === 'json') {
    s.active = 'client';
    s.clientSub = 'JSON.parse (JavaScript)';
    s.client = [
      { k: 'id', v: BIG_JS, t: 'number (float64)', tone: 'danger' },
      { k: 'status', v: '"PAID"', t: 'string' },
      { k: 'items', v: '[{sku, qty: 2}]', t: 'Array' },
    ];
    r.step({
      title: `Client JSON.parse: id thành ${BIG_JS}`,
      note: (
        <>
          <p>
            Chữ số trên dây hoàn toàn đúng: <code>{BIG}</code>. Nhưng <code>JSON.parse</code> biến mọi <code>number</code> thành kiểu{' '}
            <code>Number</code> duy nhất của JavaScript: <b>float64</b>. Kết quả: <code>{BIG_JS}</code>. Lệch 1.
          </p>
          <p>
            Không exception, không cảnh báo, không log. <code>o.id === {BIG_JS}</code> là <code>true</code>.
          </p>
        </>
      ),
      code: 'client:2-3',
      log: log.warn(`JSON.parse: id ${BIG} → ${BIG_JS}`),
    });

    s.table = table;
    r.step({
      title: 'Vì sao: float64 chỉ có 53 bit cho phần số',
      note: (
        <>
          <p>
            float64 = 1 bit dấu + 11 bit mũ + 52 bit phần định trị (cộng 1 bit ẩn = 53 bit). Mọi số nguyên tới 2^53 đều biểu diễn chính xác. Qua
            2^53, khoảng cách giữa hai số float liền nhau là 2, nên số lẻ như 2^53 + 1 không tồn tại; parser chọn số gần nhất (làm tròn về số
            chẵn). Qua 2^54 khoảng cách là 4, cứ thế. Chi tiết ở bài <a href="#/lesson/ieee754">IEEE 754</a>.
          </p>
          <p>
            <code>Number.MAX_SAFE_INTEGER</code> = 2^53 − 1 = 9007199254740991: số nguyên lớn nhất mà JS bảo đảm chính xác.
          </p>
        </>
      ),
      code: 'client:3',
    });

    s.pills = [{ text: `GET /orders/${BIG_JS} → 404 (hoặc đơn của người khác)`, tone: 'danger' }];
    r.step({
      title: 'Hậu quả: client gọi sai đơn hàng',
      note: (
        <>
          <p>
            Người dùng bấm "Xem chi tiết": client gọi <code>GET /orders/{BIG_JS}</code>. Nếu không có đơn đó: 404, người dùng thấy "đơn không tồn
            tại" với đơn vừa đặt. Nếu có (ID liền kề rất phổ biến): client hiện <b>đơn của người khác</b>, và nếu server quên kiểm tra quyền sở
            hữu thì đó là rò rỉ dữ liệu.
          </p>
          <p>Lỗi chỉ xảy ra với một số ID, nên test với ID nhỏ (1, 2, 3) luôn xanh.</p>
        </>
      ),
      code: 'client:5-6',
      log: log.warn(`GET /orders/${BIG_JS} 404`),
    });

    s.pills = [{ text: 'Snowflake 2026 ≈ 2^61 > 2^53', tone: 'danger' }];
    r.step({
      title: 'ID nào lớn hơn 2^53?',
      note: (
        <>
          <p>
            Auto-increment <code>bigint</code> của PostgreSQL hiếm khi tới 9 triệu tỷ. Nhưng ID kiểu <b>Snowflake</b> (mili giây × 2^22 + máy +
            sequence) năm 2026 đã cỡ 2.1 × 10^18, tức khoảng 2^61: <b>luôn</b> vượt 2^53, sai số tới ±128. ID ngẫu nhiên 64 bit, ID từ hệ thống
            khác, số tài khoản ngân hàng 19 chữ số cũng vậy.
          </p>
          <p>
            Twitter gặp đúng lỗi này khi chuyển sang Snowflake năm 2010 và phải thêm field <code>id_str</code> bên cạnh <code>id</code>. Discord
            trả mọi ID dạng chuỗi ngay từ đầu.
          </p>
        </>
      ),
      code: 'order:@idBad',
    });

    s.pills = [{ text: 'Go map[string]any cũng float64', tone: 'danger' }];
    r.step({
      title: 'Không chỉ JavaScript',
      note: (
        <>
          <p>
            Backend cũng dính: Go <code>json.Unmarshal</code> vào <code>map[string]any</code> hay <code>interface{'{}'}</code> biến mọi số thành{' '}
            <code>float64</code> (phải dùng <code>decoder.UseNumber()</code> hoặc struct có kiểu <code>int64</code>). jq trước bản 1.7 cũng đọc số
            thành double. Excel chỉ giữ 15 chữ số có nghĩa khi mở file CSV.
          </p>
          <p>
            Chỗ nguy hiểm nhất thường là tầng giữa: một API gateway, một service log, một job ETL parse JSON "cho tiện" rồi ghi lại.
          </p>
        </>
      ),
      code: 'order:@idBad',
    });

    s.active = 'wire';
    s.wire = { kind: 'json', lines: pretty(JS.bigintFix) };
    s.wireSub = `JSON · ${jsonSize(JS.bigintFix)} byte`;
    s.server = SERVER.bigint.map((f) => (f.k === 'id' ? { ...f, tone: 'ok' as Tone, t: 'int64 → ghi ra chuỗi' } : f));
    s.table = null;
    s.pills = [];
    r.step({
      title: 'Sửa: gửi id dạng chuỗi',
      note: (
        <>
          <p>
            Server vẫn giữ <code>int64</code> trong bộ nhớ và trong DB, chỉ đổi cách <b>ghi ra JSON</b>: <code>"id": "{BIG}"</code> (có dấu
            nháy). Chuỗi thì JavaScript giữ nguyên từng ký tự.
          </p>
          <p>
            Mỗi ngôn ngữ một cách: Go tag <code>json:"id,string"</code>; Jackson <code>@JsonSerialize(using = ToStringSerializer.class)</code>; C#{' '}
            <code>JsonNumberHandling.WriteAsString</code>; Rust <code>serde_with::DisplayFromStr</code>; Node giữ <code>BigInt</code> và đổi sang chuỗi
            khi stringify.
          </p>
        </>
      ),
      code: 'order:@id',
      log: log.app(`json: "id":"${BIG}"`),
    });

    s.active = 'client';
    s.client = [
      { k: 'id', v: `"${BIG}"`, t: 'string', tone: 'ok' },
      { k: 'status', v: '"PAID"', t: 'string' },
      { k: 'items', v: '[{sku, qty: 2}]', t: 'Array' },
    ];
    s.pills = [{ text: `GET /orders/${BIG} → 200`, tone: 'ok' }];
    r.step({
      title: 'Client nhận chuỗi: đúng từng chữ số',
      note: (
        <p>
          <code>o.id</code> giờ là chuỗi <code>"{BIG}"</code>. Client dùng nó để dựng URL, làm key trong cache, so sánh bằng <code>===</code>: tất
          cả đều đúng. Client không cần (và không nên) làm toán với ID.
        </p>
      ),
      code: 'client:5-6',
      log: log.ok(`GET /orders/${BIG} 200`),
    });

    s.pills = [{ text: 'JSON.stringify(10n) → TypeError', tone: 'danger' }];
    r.step({
      title: 'Chiều ngược lại: client gửi id lên',
      note: (
        <>
          <p>
            Nếu client giữ ID bằng <code>BigInt</code> rồi gửi lên: <code>JSON.stringify({'{'} id: 10n {'}'})</code> ném{' '}
            <code>TypeError: Do not know how to serialize a BigInt</code>. Giữ ID là chuỗi ở client thì không gặp chuyện này.
          </p>
          <p>
            Server phải <b>chấp nhận</b> chuỗi khi đọc: Go tag <code>,string</code> đọc được <code>"123"</code>; C# cần thêm{' '}
            <code>AllowReadingFromString</code>; Jackson mặc định đã nhận chuỗi số cho <code>long</code>.
          </p>
        </>
      ),
      code: 'order:@id',
    });

    s.pills = [{ text: 'ID là định danh, không phải số lượng', tone: 'kernel' }];
    r.step({
      title: 'ID là định danh, không phải con số',
      note: (
        <>
          <p>
            Không ai cộng hai ID với nhau. Kiểu đúng cho ID trên API là <b>chuỗi mờ</b> (opaque string): client chỉ lưu, so sánh, gửi lại. Nhờ vậy
            sau này đổi sang UUID hay ULID cũng không vỡ client.
          </p>
          <p>
            Chính chuẩn proto3 JSON mapping (dùng bởi grpc-gateway, Envoy) cũng ghi <code>int64</code>/<code>uint64</code> thành chuỗi vì lý do
            này. Lưu ý: sắp xếp chuỗi khác sắp xếp số (<code>"10" &lt; "9"</code>), muốn phân trang theo ID thì sắp xếp ở server.
          </p>
        </>
      ),
      code: 'order:@id',
    });

    s.pills = [{ text: 'không sửa được server → lossless-json ở client', tone: 'kernel' }];
    r.step({
      title: 'Khi không sửa được server: parser riêng ở client',
      note: (
        <>
          <p>
            API của đối tác trả <code>id</code> dạng số và bạn không đổi được? <code>JSON.parse</code> với reviver không cứu được: reviver nhận
            giá trị <i>đã bị làm tròn</i>. Phải dùng parser khác đọc thẳng từ văn bản, như <code>lossless-json</code> hoặc <code>json-bigint</code>,
            cho riêng response đó.
          </p>
          <p>Chậm hơn <code>JSON.parse</code> nhiều lần, nên chỉ dùng ở chỗ cần, và báo đối tác thêm field dạng chuỗi.</p>
        </>
      ),
      code: 'client:2-3',
    });
  } else {
    s.active = 'client';
    s.clientSub = 'fromBinary (protobuf-es)';
    s.client = [
      { k: 'id', v: `${BIG}n`, t: 'bigint (mặc định của protobuf-es)', tone: 'ok' },
      { k: 'status', v: 'Status.PAID (1)', t: 'enum số' },
      { k: 'items', v: '[{sku, qty: 2}]', t: 'Item[]' },
    ];
    r.step({
      title: 'Client decode: id là bigint, chính xác',
      note: (
        <>
          <p>
            Varint chở đủ 54 bit của {BIG}. Thư viện <code>@bufbuild/protobuf</code> (protobuf-es) sinh kiểu <code>bigint</code> cho{' '}
            <code>int64</code>, nên client nhận <code>{BIG}n</code>: đúng từng chữ số.
          </p>
          <p>Protobuf không có vấn đề làm tròn trên dây. Vấn đề, nếu có, nằm ở thư viện và code phía client.</p>
        </>
      ),
      code: 'client:15-16',
      log: log.ok(`decode: id=${BIG}n`),
    });

    s.table = table;
    r.step({
      title: 'Nhưng JavaScript vẫn chỉ có float64 cho number',
      note: (
        <>
          <p>
            Bảng bên dưới là lý do: số nguyên vượt 2^53 không nằm vừa float64. Thư viện cũ <code>protobufjs</code> trả <code>int64</code> dưới dạng
            object <code>Long</code>; nếu project thiếu gói <code>long</code>, nó rơi về <code>number</code> và làm tròn lặng lẽ y như JSON. Chi
            tiết float ở bài <a href="#/lesson/ieee754">IEEE 754</a>.
          </p>
        </>
      ),
      code: 'client:15-16',
    });

    s.client = s.client.map((f) => (f.k === 'id' ? { ...f, v: BIG_JS, t: 'Number(msg.id): đã làm tròn', tone: 'danger' as Tone } : f));
    s.pills = [{ text: 'Number(id) · JSON.stringify(bigint) → hỏng', tone: 'danger' }];
    r.step({
      title: 'Code client tự làm hỏng: Number(id), JSON.stringify',
      note: (
        <>
          <p>
            Dữ liệu đúng rồi vẫn có thể hỏng ở bước sau: <code>Number(msg.id)</code> để "cho tiện" thành <code>{BIG_JS}</code>. Lưu vào Redux store
            hay localStorage bằng <code>JSON.stringify</code> thì ném <code>TypeError: Do not know how to serialize a BigInt</code>.
          </p>
          <p>Byte đúng trên dây chỉ là điều kiện cần.</p>
        </>
      ),
      code: 'client:5-6',
      log: log.warn('TypeError: Do not know how to serialize a BigInt'),
    });

    s.client = s.client.map((f) => (f.k === 'id' ? { ...f, v: `"${BIG}"`, t: 'string (jstype = JS_STRING)', tone: 'ok' as Tone } : f));
    s.pills = [{ text: 'int64 id = 1 [jstype = JS_STRING]', tone: 'ok' }];
    r.step({
      title: 'Sửa: [jstype = JS_STRING] cho ID',
      note: (
        <>
          <p>
            Option <code>[jstype = JS_STRING]</code> trên field bảo trình sinh code JavaScript dùng <b>string</b> cho <code>int64</code> đó. Trên dây
            vẫn là varint 8 byte, Go/Java/Rust vẫn thấy <code>int64</code>, chỉ phía JS là chuỗi. Với ID, đó đúng là kiểu mong muốn.
          </p>
        </>
      ),
      code: 'proto:14',
      log: log.ok(`msg.id = "${BIG}"`),
    });

    s.active = 'wire';
    s.wire = { kind: 'json', lines: pretty(JS.bigintFix) };
    s.wireSub = `proto3 JSON mapping · ${jsonSize(JS.bigintFix)} byte`;
    s.pills = [{ text: 'grpc-gateway: int64 → "chuỗi"', tone: 'kernel' }];
    s.table = null;
    r.step({
      title: 'Khi Protobuf đi qua JSON: int64 thành chuỗi',
      note: (
        <>
          <p>
            Nhiều hệ thống dùng Protobuf bên trong nhưng mở REST/JSON cho trình duyệt (grpc-gateway, Envoy gRPC-JSON transcoder, Connect). Chuẩn{' '}
            <b>proto3 JSON mapping</b> quy định <code>int64</code>, <code>uint64</code>, <code>fixed64</code> được ghi thành <b>chuỗi</b>:{' '}
            <code>"id": "{BIG}"</code>. Đó chính là cách sửa ở tình huống JSON, được chuẩn hoá sẵn.
          </p>
        </>
      ),
      code: 'proto:14',
      log: log.net(`GET /v1/orders/… → {"id":"${BIG}"}`),
    });

    s.wire = { kind: 'hex', cells: pbCells(PB.bigint), more: 0 };
    s.wireSub = `Protobuf · ${bytesOf(PB.bigint).length} byte`;
    s.table = {
      title: 'Chọn kiểu số nguyên 64 bit trong .proto',
      head: ['Kiểu', 'Trên dây', 'Hợp với'],
      rows: [
        ['int64', 'varint 1–10 byte; số âm luôn 10 byte', 'số dương, thường nhỏ'],
        ['sint64', 'zigzag + varint', 'số hay âm (chênh lệch, toạ độ)'],
        ['fixed64', 'luôn 8 byte', 'số lớn ngẫu nhiên: hash, Snowflake'],
        ['string', 'LEN + ký tự', 'ID mờ (UUID, ULID)'],
      ],
      hl: [2],
    };
    s.pills = [];
    r.step({
      title: 'Chọn đúng kiểu số nguyên trên dây',
      note: (
        <>
          <p>
            Varint tiết kiệm cho số nhỏ nhưng tốn cho số lớn: ID Snowflake ~2^61 cần 9 byte varint, trong khi <code>fixed64</code> luôn 8 byte và
            encode nhanh hơn. Số âm với <code>int64</code> tốn 10 byte vì bị coi như số không dấu rất lớn; <code>sint64</code> dùng zigzag (−1 → 1, 1
            → 2) để số âm nhỏ vẫn ngắn.
          </p>
        </>
      ),
      code: 'proto:14',
    });

    s.table = null;
    s.pills = [{ text: 'Go int64 · Java long · C# long · Rust i64: đều chính xác', tone: 'ok' }];
    r.step({
      title: 'Backend nhận int64 tự nhiên, chỉ JS là ngoại lệ',
      note: (
        <p>
          Service Go, Java, C#, Rust decode field này thành <code>int64</code>/<code>long</code>/<code>i64</code>: chính xác, không cần làm gì. Rủi
          ro tập trung ở chỗ có JavaScript (trình duyệt, Node, React Native) và ở mọi chỗ dữ liệu bị chuyển qua <code>double</code>.
        </p>
      ),
      code: 'order:@encodePb',
    });

    s.pills = [{ text: 'Kibana hiển thị long đã bị làm tròn', tone: 'danger' }];
    r.step({
      title: 'Đường vòng qua JSON: log, ETL, dashboard',
      note: (
        <>
          <p>
            Message Protobuf hay được đổi sang JSON để ghi log, đẩy vào Elasticsearch, hay xuất cho đội dữ liệu. Elasticsearch lưu{' '}
            <code>long</code> chính xác, nhưng Kibana là ứng dụng JavaScript: ID hiện trên màn hình đã bị làm tròn, người trực sự cố copy ID đó đi
            tra cứu và không tìm thấy gì.
          </p>
          <p>Khi đổi sang JSON, dùng hàm chuẩn (<code>protojson</code>, <code>JsonFormat</code>) để int64 thành chuỗi theo proto3 JSON mapping.</p>
        </>
      ),
      code: 'proto:14',
    });

    s.pills = [{ text: 'đúng trên dây ≠ đúng trong app', tone: 'kernel' }];
    s.table = null;
    r.step({
      title: 'Bài học: định dạng nhị phân không cứu được code client',
      note: (
        <p>
          Protobuf chở int64 chính xác, nhưng điểm đến là JavaScript thì vẫn phải chọn kiểu đích cẩn thận (bigint hoặc string), cấm{' '}
          <code>Number()</code> trên ID, và nhớ rằng mọi lần đi qua JSON (log, cache, gateway) đều là một lần có thể làm tròn.
        </p>
      ),
      code: 'client:16-17',
    });
  }
}

/* ---------- Tình huống: tiền ---------- */
function caseMoney(r: R, fmt: Fmt) {
  const s = r.state;
  const table = {
    title: 'Số thập phân "đẹp" trong hệ 10 thường không có dạng nhị phân hữu hạn',
    head: ['Biểu thức', 'float64 thật sự lưu', 'In ra'],
    rows: [
      ['10.1', '10.09999999999999964…', '10.1'],
      ['20.2', '20.19999999999999928…', '20.2'],
      ['10.1 + 20.2', '30.29999999999999715…', '30.299999999999997'],
      ['30.3', '30.30000000000000071…', '30.3'],
      ['0.1 cộng 1 triệu lần', '', '100000.00000133288'],
      ['199000 × 1.1 (VAT 10%)', '', '218900.00000000003'],
    ],
    hl: [2],
  };
  const isJson = fmt === 'json';

  s.active = 'client';
  s.clientSub = isJson ? 'JSON.parse (JavaScript)' : 'fromBinary (protobuf-es)';
  s.client = [
    { k: 'id', v: '1042', t: 'number' },
    ...(isJson
      ? [
          { k: 'subtotal', v: '10.1', t: 'number' },
          { k: 'fee', v: '20.2', t: 'number' },
        ]
      : []),
    { k: 'total', v: '30.299999999999997', t: 'number (float64)', tone: 'danger' as Tone },
    { k: 'hiển thị', v: '$30.299999999999997', t: '`$${o.total}`', tone: 'danger' as Tone },
  ];
  r.step({
    title: 'Client nhận total = 30.299999999999997',
    note: (
      <>
        <p>
          Server tính <code>total = subtotal + fee</code> bằng <code>float64</code>: 10.1 + 20.2 ra <b>30.299999999999997</b>, không phải 30.3.{' '}
          {isJson
            ? 'Go json.Marshal ghi số ngắn nhất tái tạo đúng float đó, nên dây chở nguyên 30.299999999999997.'
            : 'Field double chở nguyên 8 byte IEEE 754 của số đó: chính xác tuyệt đối, chính xác cái số sai.'}
        </p>
        <p>
          Client in thẳng ra: khách thấy <b>$30.299999999999997</b>. Ai cẩn thận thì <code>toFixed(2)</code> che được lỗi hiển thị, nhưng số sai
          vẫn nằm đó.
        </p>
      </>
    ),
    code: isJson ? 'client:2-3' : 'client:15-16',
    log: log.warn('total=30.299999999999997'),
  });

  s.table = table;
  r.step({
    title: 'Vì sao: 0.1 không có dạng nhị phân hữu hạn',
    note: (
      <>
        <p>
          Như 1/3 = 0.333… trong hệ 10, số 0.1 trong hệ 2 là 0.000110011001100… lặp vô hạn. float64 phải cắt ở 53 bit nên 10.1 thật ra là
          10.0999999999999996…, 20.2 là 20.1999999999999992…; cộng lại sai số dồn thành 30.2999999999999971…, và số float gần nhất với nó{' '}
          <b>không phải</b> số float gần nhất với 30.3. Xem bài <a href="#/lesson/ieee754">IEEE 754</a>.
        </p>
        <p>Không phải lỗi của JSON hay Protobuf: số đã sai từ lúc server cộng.</p>
      </>
    ),
    code: 'order:@moneyBad',
  });

  s.pills = [{ text: 'total === 30.3 → false · cổng thanh toán: amount mismatch', tone: 'danger' }];
  r.step({
    title: 'Hậu quả 1: so sánh bằng thất bại',
    note: (
      <>
        <p>
          Client gửi số tiền sang cổng thanh toán, cổng thanh toán so với số tiền đơn hàng đã đăng ký: <code>30.299999999999997 !== 30.3</code>,
          giao dịch bị từ chối "amount mismatch". Hoặc code khuyến mãi kiểm tra <code>total &gt;= 30.3</code> để tặng quà: sai ngay ngưỡng.
        </p>
        <p>
          Với float, phép <code>==</code> gần như không bao giờ đúng nghĩa. Với tiền, ta lại cần <code>==</code> tuyệt đối.
        </p>
      </>
    ),
    code: 'order:@moneyBad',
    log: log.warn('payment: 400 amount mismatch (30.299999999999997 ≠ 30.30)'),
  });

  s.table = { ...table, hl: [4, 5] };
  s.pills = [{ text: '1 triệu giao dịch × 0.1 = 100000.00000133288', tone: 'danger' }];
  r.step({
    title: 'Hậu quả 2: sai số cộng dồn khi đối soát',
    note: (
      <>
        <p>
          Cộng 0.1 một triệu lần bằng float64 ra 100000.00000133288. Tổng doanh thu theo ngày cộng bằng float sẽ lệch với tổng tính bằng{' '}
          <code>numeric</code> trong PostgreSQL, và bộ phận kế toán sẽ hỏi vì sao lệch.
        </p>
        <p>
          Với VND, nhiều người nghĩ "tiền Việt không có số lẻ nên an toàn". Nhưng 199.000 × 1.1 (thuế VAT 10%) ra <b>218900.00000000003</b>; làm
          tròn từng dòng hay làm tròn tổng cho ra hoá đơn chênh nhau 1 đồng.
        </p>
      </>
    ),
    code: 'order:@moneyBad',
  });

  if (isJson) {
    s.active = 'wire';
    s.wire = { kind: 'json', lines: pretty(JS.moneyFix) };
    s.wireSub = `JSON · ${jsonSize(JS.moneyFix)} byte`;
    s.server = [
      { k: 'id', v: '1042', t: 'int64' },
      { k: 'subtotal_minor', v: '1010', t: 'int64 (cent)' },
      { k: 'fee_minor', v: '2020', t: 'int64 (cent)' },
      { k: 'total_minor', v: '3030', t: 'int64 = 1010 + 2020', tone: 'ok' },
      { k: 'currency', v: 'USD', t: 'string, ISO 4217' },
    ];
  } else {
    s.active = 'wire';
    s.wire = { kind: 'hex', cells: pbCells(PB.moneyFix), more: 0 };
    s.wireSub = `Protobuf · ${bytesOf(PB.moneyFix).length} byte`;
    s.server = [
      { k: 'id', v: '1042', t: 'int64' },
      { k: 'currency', v: 'USD', t: 'string, ISO 4217' },
      { k: 'total_minor', v: '3030', t: 'int64 (cent)', tone: 'ok' },
    ];
  }
  s.table = isJson
    ? null
    : { title: 'total_minor = 10: varint, chính xác', head: ['Field', 'Tag', 'Wire type', 'Độ dài + giá trị'], rows: pbRows(PB.moneyFix), hl: [2] };
  s.pills = [];
  r.step({
    title: 'Sửa 1: số nguyên theo đơn vị nhỏ nhất',
    note: (
      <>
        <p>
          Lưu và gửi tiền bằng <b>số nguyên</b> theo đơn vị nhỏ nhất của loại tiền: 30,30 USD = <code>3030</code> cent. Cộng trừ số nguyên luôn
          chính xác: 1010 + 2020 = 3030. Luôn đi kèm <code>currency</code>, vì con số không có đơn vị là vô nghĩa.
        </p>
        <p>
          {isJson
            ? 'Số nguyên tới 2^53 (90 nghìn tỷ USD tính bằng cent) vẫn an toàn trong JavaScript.'
            : 'Trong .proto: int64 total_minor = 10. Varint d6 17, 2 byte, so với 8 byte của double.'}{' '}
          Stripe, Adyen đều dùng cách này (<code>amount: 3030, currency: "usd"</code>).
        </p>
      </>
    ),
    code: isJson ? 'order:@money' : 'proto:23',
    log: log.app('total_minor=3030 currency=USD'),
  });

  s.active = 'client';
  s.client = [
    { k: 'id', v: '1042', t: 'number' },
    { k: 'total_minor', v: '3030', t: 'number (số nguyên, chính xác)', tone: 'ok' },
    { k: 'currency', v: 'USD', t: 'string' },
    { k: 'hiển thị', v: '$30.30', t: 'Intl.NumberFormat', tone: 'ok' },
  ];
  s.table = {
    title: 'Số chữ số thập phân khác nhau theo loại tiền (ISO 4217)',
    head: ['Loại tiền', 'Số lẻ', '30 đơn vị chính =', 'Ví dụ'],
    rows: [
      ['USD, EUR', '2', '3000', '3030 = $30.30'],
      ['VND, JPY, KRW', '0', '30', '30000 = 30.000 ₫'],
      ['BHD, KWD', '3', '30000', '30300 = 30.300 BD'],
    ],
    hl: [1],
  };
  r.step({
    title: 'Client hiển thị: chia theo số lẻ của loại tiền',
    note: (
      <>
        <p>
          Client chỉ đổi sang số thập phân ở bước cuối cùng, để hiển thị: <code>Intl.NumberFormat</code> với <code>currency: "USD"</code> ra{' '}
          <b>$30.30</b>. Không cộng trừ tiền bằng <code>number</code> ở client; tổng tiền do server tính.
        </p>
        <p>
          Đừng viết cứng <code>/ 100</code>: VND và JPY có 0 số lẻ, dinar Bahrain có 3. Lấy số lẻ theo bảng ISO 4217.
        </p>
      </>
    ),
    code: 'client:7-8',
    log: log.ok('render: $30.30'),
  });

  s.table = {
    title: 'Sửa 2: decimal (cơ số 10) ở server, gửi dạng chuỗi',
    head: ['Nơi', 'Kiểu decimal'],
    rows: [
      ['PostgreSQL', 'numeric(12,2), không dùng float8 hay money'],
      ['Java / C#', 'BigDecimal / decimal'],
      ['Go / Rust', 'shopspring/decimal / rust_decimal'],
      ['JSON', '"total": "30.30" (chuỗi)'],
    ],
    hl: [3],
  };
  s.pills = [];
  r.step({
    title: 'Sửa 2: decimal ở server, chuỗi trên JSON',
    note: (
      <>
        <p>
          Khi cần phần lẻ nhỏ hơn đơn vị tiền (giá xăng 23.456,7 đ/lít, tỷ giá, lãi suất), dùng kiểu <b>decimal</b> cơ số 10:{' '}
          <code>BigDecimal</code>, C# <code>decimal</code>, <code>shopspring/decimal</code>, <code>rust_decimal</code>, PostgreSQL{' '}
          <code>numeric</code>. Chúng biểu diễn 30.30 chính xác.
        </p>
        <p>
          Trên JSON ghi decimal thành <b>chuỗi</b> <code>"30.30"</code>. Nếu ghi số <code>30.30</code>, chữ số trên dây vẫn đúng, nhưng mọi client
          dùng <code>JSON.parse</code> (và Go <code>map[string]any</code>) lại đọc thành float.
        </p>
      </>
    ),
    code: 'order:@money',
  });

  if (!isJson) {
    s.active = 'wire';
    s.wire = { kind: 'hex', cells: pbCells(PB.moneyBad), more: 0 };
    s.wireSub = `Protobuf v1 · ${bytesOf(PB.moneyBad).length} byte`;
    s.table = { title: 'Bản cũ: total = 2 là double (wire type 1, 8 byte)', head: ['Field', 'Tag', 'Wire type', 'Độ dài + giá trị'], rows: pbRows(PB.moneyBad), hl: [1] };
    s.pills = [{ text: 'đổi kiểu field 2: double → int64 = client cũ đọc ra 0', tone: 'danger' }];
    r.step({
      title: 'Bẫy riêng của Protobuf: đừng đổi kiểu field 2',
      note: (
        <>
          <p>
            Cách sửa "nhanh" là đổi <code>double total = 2</code> thành <code>int64 total = 2</code>. Sai: client cũ vẫn chờ field 2 với wire type 1
            (8 byte), nay nhận wire type 0 (varint). Hầu hết thư viện coi đó là field lạ, bỏ qua, và <code>total</code> của client cũ thành{' '}
            <b>0</b>. Không lỗi, chỉ là đơn 30 USD hiện giá $0.
          </p>
          <p>
            Cách đúng (như trong <code>order.proto</code>): field mới số mới <code>total_minor = 10</code>, đánh dấu <code>reserved 2</code>, gửi cả
            hai trong thời gian chuyển tiếp.
          </p>
        </>
      ),
      code: 'proto:15-16',
      log: log.warn('client v1: total=0 (wire type mismatch, field bỏ qua)'),
    });

    s.pills = [{ text: 'google.type.Money { currency_code, units, nanos }', tone: 'ok' }];
    s.table = {
      title: 'google.type.Money cho 30,30 USD',
      head: ['Field', 'Giá trị', 'Ý nghĩa'],
      rows: [
        ['currency_code', '"USD"', 'ISO 4217'],
        ['units', '30', 'phần nguyên'],
        ['nanos', '300000000', 'phần lẻ × 10^9'],
      ],
      hl: [],
    };
    r.step({
      title: 'Kiểu tiền chuẩn của Google',
      note: (
        <p>
          Protobuf không có kiểu decimal. Google cung cấp <code>google.type.Money</code>: phần nguyên <code>units</code> (int64) và phần lẻ{' '}
          <code>nanos</code> (int32, đơn vị 10^-9). Đủ chính xác cho mọi loại tiền, nhưng cộng trừ hơi vất vả. Nhiều team chọn{' '}
          <code>int64</code> theo đơn vị nhỏ nhất cho đơn giản, hoặc <code>string</code> chứa decimal.
        </p>
      ),
      code: 'proto:23',
    });
  } else {
    s.pills = [{ text: '"30.30" + 1 = "30.301" trong JS', tone: 'danger' }];
    s.table = null;
    r.step({
      title: 'Bẫy của chuỗi: cộng chuỗi',
      note: (
        <>
          <p>
            Khi tiền là chuỗi, client lỡ tay viết <code>o.total + shipping</code> sẽ ra <code>"30.30" + 2 = "30.302"</code>: nối chuỗi, không phải
            cộng. TypeScript bắt được nếu kiểu khai báo đúng là <code>string</code>.
          </p>
          <p>
            Vì vậy nhiều API chọn số nguyên cent (cộng được, không bị nối chuỗi) cho số tiền, và chỉ dùng chuỗi decimal khi thật sự cần phần lẻ
            nhỏ.
          </p>
        </>
      ),
      code: 'client:7-8',
    });

    s.pills = [{ text: 'Go: Total float64 · Jackson: double · C#: double', tone: 'danger' }];
    r.step({
      title: 'Ở server, lỗi thường bắt đầu từ một kiểu khai báo',
      note: (
        <p>
          Lỗi hiếm khi do ai đó cố ý dùng float: nó đến từ <code>Total float64</code> trong struct, cột <code>double precision</code> trong
          migration, hay <code>amount: number</code> trong TypeScript. Thêm quy tắc review: mọi field có chữ amount, price, total, fee phải là
          số nguyên đơn vị nhỏ nhất hoặc decimal.
        </p>
      ),
      code: 'order:@moneyBad,@money',
    });
  }

  s.pills = [{ text: 'làm tròn ở đâu, theo quy tắc nào: ghi vào spec', tone: 'kernel' }];
  s.table = {
    title: 'Làm tròn 2.5 và 3.5 về số nguyên',
    head: ['Quy tắc', '2.5 →', '3.5 →', 'Dùng ở'],
    rows: [
      ['half-up', '3', '4', 'hoá đơn bán lẻ thường gặp'],
      ['half-even (banker)', '2', '4', 'Java RoundingMode.HALF_EVEN, C# Math.Round mặc định'],
      ['cắt bỏ (truncate)', '2', '3', 'một số quy định thuế'],
    ],
    hl: [1],
  };
  r.step({
    title: 'Làm tròn: quy tắc nào, ở bước nào',
    note: (
      <>
        <p>
          Chia tiền (giảm 15%, chia đều 3 kỳ) luôn phải làm tròn. Hai câu hỏi phải trả lời trong spec: <b>quy tắc</b> (half-up hay banker's
          rounding; <code>Math.Round</code> của C# mặc định là banker's) và <b>vị trí</b> (làm tròn từng dòng rồi cộng, hay cộng rồi làm tròn).
        </p>
        <p>Chia 100.000 đ cho 3 kỳ: 33.333 + 33.333 + 33.334. Phần dư phải được dồn vào một kỳ, không được biến mất.</p>
      </>
    ),
    code: isJson ? 'order:@money' : 'proto:23',
  });
}

/* ---------- Tình huống: ngày giờ ---------- */
function caseTime(r: R, fmt: Fmt) {
  const s = r.state;
  const isJson = fmt === 'json';
  const table = {
    title: 'new Date(chuỗi) trong trình duyệt ở Việt Nam (UTC+7)',
    head: ['Chuỗi nhận được', 'JS hiểu là', 'Hiển thị'],
    rows: [
      ['"2026-11-30T09:15:00"', 'giờ ĐỊA PHƯƠNG', '09:15 ✗ (đúng: 16:15)'],
      ['"2026-11-30T09:15:00Z"', 'UTC', '16:15 ✓'],
      ['"2026-11-30T16:15:00+07:00"', 'có offset', '16:15 ✓'],
      ['"2026-12-01" (ngày thuần)', 'UTC 00:00', 'ở New York: 30/11 ✗'],
      ['"30/11/2026 09:15"', 'không chuẩn', 'Invalid Date ✗'],
      ['1796030100 (giây)', 'mili giây!', '21/01/1970 ✗'],
    ],
    hl: [0],
  };

  s.active = 'client';
  s.clientSub = isJson ? 'JSON.parse + new Date()' : 'fromBinary + new Date()';
  s.client = [
    { k: 'id', v: '1042', t: 'number' },
    { k: 'created_at', v: '30/11 09:15 (giờ VN)', t: 'Date: hiểu là giờ địa phương', tone: 'danger' },
    ...(isJson ? [{ k: 'deliver_on', v: '"2026-12-01"', t: 'string' }] : []),
  ];
  r.step({
    title: 'Client hiển thị "tạo lúc 09:15", thật ra là 16:15',
    note: (
      <>
        <p>
          Cột <code>created_at</code> trong PostgreSQL là <code>timestamp</code> <b>without time zone</b>, server ghi giờ UTC vào đó. Khi serialize,
          chuỗi ra là <code>"2026-11-30T09:15:00"</code>: không có <code>Z</code>, không có <code>+07:00</code>.
          {isJson ? '' : ' Dùng Protobuf nhưng khai báo field là string thì cũng vậy: Protobuf chở nguyên chuỗi mơ hồ đó.'}
        </p>
        <p>
          Khách đặt hàng lúc <b>16:15</b> giờ Việt Nam. Ứng dụng hiện "Đặt lúc <b>09:15</b>". Lệch đúng 7 tiếng.
        </p>
      </>
    ),
    code: 'client:9-10',
    log: log.warn('created_at "2026-11-30T09:15:00" → hiển thị 09:15 (UTC+7)'),
  });

  s.table = table;
  r.step({
    title: 'Quy tắc ngầm của new Date()',
    note: (
      <>
        <p>
          Theo ECMAScript: chuỗi ngày-giờ ISO <b>không có offset</b> được hiểu là <b>giờ địa phương</b> của máy đang chạy; nhưng chuỗi{' '}
          <b>chỉ có ngày</b> (<code>"2026-12-01"</code>) lại được hiểu là <b>UTC</b>. Cùng một hàm, hai quy tắc ngược nhau.
        </p>
        <p>
          Nghĩa là cùng một response, người dùng ở Hà Nội, Tokyo, Berlin thấy ba giờ khác nhau, và không ai trong số đó đúng. Chuỗi thiếu offset
          là chuỗi <b>mơ hồ</b>: không còn cách nào biết nó là UTC hay giờ địa phương của server.
        </p>
      </>
    ),
    code: 'client:9-10',
  });

  s.pills = [{ text: 'SLA "giao trong 4 giờ" tính lệch 7 giờ', tone: 'danger' }];
  r.step({
    title: 'Hậu quả: SLA, báo cáo theo ngày, thông báo',
    note: (
      <>
        <p>
          Đồng hồ đếm ngược "giao trong 4 giờ" đã quá hạn từ lúc tạo. Báo cáo "đơn hàng ngày 30/11" gộp sai các đơn đặt sau 17:00 giờ VN (sau
          nửa đêm UTC là đã sang ngày khác). Email nhắc lịch gửi lệch giờ.
        </p>
        <p>
          Lỗi thường không thấy khi dev: máy dev, server và DB cùng một múi giờ thì mọi thứ khớp. Nó lộ ra khi server chạy UTC trên cloud còn
          người dùng ở UTC+7.
        </p>
      </>
    ),
    code: 'client:9-10',
  });

  s.table = {
    title: 'Kiểu "không múi giờ" phổ biến ở server',
    head: ['Nền tảng', 'Kiểu mơ hồ', 'Kiểu nên dùng'],
    rows: [
      ['PostgreSQL', 'timestamp', 'timestamptz'],
      ['Java', 'LocalDateTime', 'Instant / OffsetDateTime'],
      ['C#', 'DateTime (Kind=Unspecified)', 'DateTimeOffset'],
      ['Rust chrono', 'NaiveDateTime', 'DateTime<Utc>'],
      ['Go', 't.Format("2006-01-02T15:04:05")', 'time.Time (RFC 3339)'],
    ],
    hl: [1, 2],
  };
  s.pills = [];
  r.step({
    title: 'Nguồn gốc: kiểu "ngày giờ không múi giờ" ở server',
    note: (
      <>
        <p>
          Chuỗi mơ hồ sinh ra từ kiểu mơ hồ: <code>LocalDateTime</code> của Java, <code>DateTime</code> với <code>Kind = Unspecified</code> của C#,{' '}
          <code>NaiveDateTime</code> của Rust, cột <code>timestamp</code> của PostgreSQL. Chúng chỉ là "ngày + giờ trên mặt đồng hồ", không phải
          một thời điểm. Bài <a href="#/lesson/timestamps-timezone">Timestamp & múi giờ</a> nói kỹ phía database.
        </p>
      </>
    ),
    code: 'order:@timeBad',
  });

  if (isJson) {
    s.active = 'wire';
    s.wire = { kind: 'json', lines: pretty(JS.timeFix) };
    s.wireSub = `JSON · ${jsonSize(JS.timeFix)} byte`;
    s.table = null;
  } else {
    s.active = 'wire';
    s.wire = { kind: 'hex', cells: pbCells(PB.timeFix), more: 0 };
    s.wireSub = `Protobuf · ${bytesOf(PB.timeFix).length} byte`;
    s.table = { title: 'created_at = 5: message Timestamp lồng bên trong', head: ['Field', 'Tag', 'Wire type', 'Độ dài + giá trị'], rows: pbRows(PB.timeFix), hl: [1] };
  }
  s.server = [
    { k: 'id', v: '1042', t: 'int64' },
    { k: 'created_at', v: isJson ? '2026-11-30T09:15:00Z' : `seconds = ${TS}`, t: isJson ? 'time.Time / Instant (UTC)' : 'google.protobuf.Timestamp', tone: 'ok' },
    ...(isJson ? [{ k: 'deliver_on', v: '2026-12-01', t: 'date (ngày thuần)' }] : []),
  ];
  r.step({
    title: isJson ? 'Sửa: ISO 8601 / RFC 3339 có offset' : 'Sửa: google.protobuf.Timestamp',
    note: isJson ? (
      <>
        <p>
          Gửi <b>thời điểm</b> kèm offset: <code>"2026-11-30T09:15:00Z"</code> (Z = UTC) hoặc <code>"2026-11-30T16:15:00+07:00"</code>. Cả hai cùng
          chỉ một khoảnh khắc. Đây là định dạng RFC 3339, tập con chặt chẽ của ISO 8601.
        </p>
        <p>
          Go <code>time.Time</code> mặc định đã ghi đúng như vậy; Java dùng <code>Instant</code>; C# <code>DateTimeOffset</code>; Rust{' '}
          <code>DateTime&lt;Utc&gt;</code>; Node <code>Date.prototype.toJSON()</code> luôn ra dạng <code>…Z</code>.
        </p>
      </>
    ) : (
      <>
        <p>
          <code>Timestamp</code> là một message có <code>seconds</code> (int64, giây kể từ 1970-01-01 UTC) và <code>nanos</code>. Không có chuỗi,
          không có múi giờ để hiểu nhầm: nó luôn là một <b>thời điểm</b>. Ở đây {TS} giây, <code>nanos = 0</code> nên không được ghi.
        </p>
        <p>
          Nếu API cũ đã phát hành <code>string created_at = 5</code>, không đổi kiểu tại chỗ được: thêm field mới với số mới, rồi{' '}
          <code>reserved</code> số cũ.
        </p>
      </>
    ),
    code: isJson ? 'order:@time' : 'proto:18',
    log: log.app(isJson ? 'created_at="2026-11-30T09:15:00Z"' : `created_at{seconds:${TS}}`),
  });

  s.active = 'client';
  s.client = [
    { k: 'id', v: '1042', t: 'number' },
    { k: 'created_at', v: '30/11 16:15 (giờ VN)', t: 'Date: đúng thời điểm', tone: 'ok' },
    ...(isJson ? [{ k: 'deliver_on', v: '"2026-12-01"', t: 'string (giữ nguyên)' }] : []),
  ];
  s.table = { ...table, hl: [1, 2] };
  r.step({
    title: 'Client: đúng 16:15 ở Việt Nam, đúng 03:15 ở New York',
    note: (
      <p>
        Client nhận thời điểm rõ ràng và tự đổi sang múi giờ của người xem (<code>Intl.DateTimeFormat</code> với{' '}
        <code>timeZone: "Asia/Ho_Chi_Minh"</code> hoặc múi giờ của trình duyệt). Quy tắc: <b>lưu và truyền UTC (hoặc có offset), chỉ đổi sang giờ
        địa phương ở bước hiển thị</b>.
      </p>
    ),
    code: isJson ? 'client:9-10' : 'client:16-17',
    log: log.ok('render: 30/11/2026 16:15 (Asia/Ho_Chi_Minh)'),
  });

  s.table = { ...table, hl: [3] };
  s.pills = [{ text: '"2026-12-01" → new Date → 30/11 ở New York', tone: 'danger' }];
  r.step({
    title: 'Ngày thuần: đừng biến nó thành Date',
    note: (
      <>
        <p>
          "Ngày giao dự kiến 01/12" không phải một thời điểm, nó là một ngày trên lịch. {isJson ? 'Gửi dạng "2026-12-01" là đúng.' : 'Protobuf có google.type.Date { year, month, day } cho trường hợp này.'}{' '}
          Lỗi nằm ở client: <code>new Date("2026-12-01")</code> là 00:00 UTC, người dùng ở New York (UTC−5) thấy <b>30/11</b>.
        </p>
        <p>
          Giữ ngày thuần là chuỗi, hoặc dùng kiểu ngày thuần: Java <code>LocalDate</code>, C# <code>DateOnly</code>, Rust <code>NaiveDate</code>,
          JS <code>Temporal.PlainDate</code>.
        </p>
      </>
    ),
    code: 'client:11',
  });

  s.table = { ...table, hl: [4, 5] };
  s.pills = [{ text: '03/04 là 3 tháng 4 hay 4 tháng 3?', tone: 'danger' }];
  r.step({
    title: 'Định dạng tự chế và epoch: giây hay mili giây?',
    note: (
      <>
        <p>
          <code>"30/11/2026 09:15"</code>: <code>new Date</code> không đọc được, và <code>03/04/2026</code> là ngày 3 tháng 4 (Việt Nam) hay 4
          tháng 3 (Mỹ)? Chuỗi kiểu này còn không sắp xếp được theo thứ tự chữ.
        </p>
        <p>
          Epoch dạng số tránh được múi giờ nhưng mơ hồ về đơn vị: <code>{TS}</code> là <b>giây</b>; đưa vào <code>new Date()</code> (nhận mili
          giây) ra ngày 21/01/1970. Nếu dùng số, đặt tên rõ: <code>created_at_unix_ms</code>.
        </p>
      </>
    ),
    code: 'client:9-10',
  });

  s.pills = [{ text: 'lịch hẹn 10/03/2027 09:00 New York: lưu "America/New_York"', tone: 'kernel' }];
  s.table = null;
  r.step({
    title: 'Giờ trong tương lai cần tên múi giờ, không chỉ offset',
    note: (
      <>
        <p>
          Với sự kiện <b>đã xảy ra</b>, UTC là đủ. Với lịch hẹn <b>tương lai</b> theo giờ địa phương ("họp 09:00 thứ Tư hằng tuần ở New York"),
          offset −05:00 sẽ thành −04:00 khi New York chuyển giờ mùa hè, và luật giờ mùa hè có thể đổi. Lưu giờ địa phương + tên múi giờ IANA{' '}
          <code>America/New_York</code>, tính ra UTC lúc cần.
        </p>
        <p>
          {isJson
            ? 'RFC 9557 (2024) mở rộng chuỗi ISO cho phép ghi kèm tên múi giờ: 2027-03-10T09:00-05:00[America/New_York].'
            : 'Timestamp chỉ chở thời điểm. Cần múi giờ thì thêm field string time_zone = "America/New_York".'}
        </p>
      </>
    ),
    code: isJson ? 'order:@time' : 'proto:18',
  });

  s.pills = [{ text: 'Go: nano · PostgreSQL: micro · JS Date: mili', tone: 'danger' }];
  r.step({
    title: 'Độ chính xác bị cắt khi đi qua client',
    note: (
      <>
        <p>
          PostgreSQL lưu tới micro giây (<code>…09:15:00.123456Z</code>), Go ghi được tới nano giây, nhưng <code>Date</code> của JS chỉ giữ mili
          giây. Client đọc rồi gửi lại <code>updated_at</code> để làm khoá lạc quan (optimistic locking): <code>…00.123Z ≠ …00.123456Z</code>, mọi
          lần cập nhật đều bị báo "dữ liệu đã thay đổi".
        </p>
        <p>
          Dùng cột <code>version</code> số nguyên cho khoá lạc quan, hoặc cắt thời gian về mili giây ngay ở server.
        </p>
      </>
    ),
    code: isJson ? 'order:@time' : 'proto:18',
  });
}

/* ---------- Tình huống: thêm / đổi trường ---------- */
function caseEvolve(r: R, fmt: Fmt) {
  const s = r.state;
  const isJson = fmt === 'json';

  s.active = 'client';
  s.clientSub = isJson ? 'app v1 · JSON.parse' : 'app v1 · fromBinary (schema v1)';
  s.client = [
    { k: 'id', v: '1042', t: 'number' },
    { k: 'status', v: 'Đã thanh toán', t: 'STATUS[o.status]' },
    { k: 'total_minor', v: '3030', t: 'number' },
    ...(isJson ? [{ k: 'note', v: 'null', t: 'chưa có ghi chú' }] : [{ k: 'discount', v: '500', t: 'int32 (field 4)' }]),
  ];
  r.step({
    title: 'Phiên bản 1: server và app khớp nhau',
    note: (
      <>
        <p>
          Hôm nay mọi thứ ổn: server v1 gửi đơn hàng, app v1 hiển thị. Nhưng API là hợp đồng với <b>mọi</b> client đang chạy: app mobile cũ trên
          điện thoại người dùng có thể sống thêm 6–12 tháng, vì không phải ai cũng cập nhật app.
        </p>
        <p>Câu hỏi: server đổi gì thì app cũ vẫn chạy, đổi gì thì vỡ?</p>
      </>
    ),
    code: isJson ? 'client:2-3' : 'client:15-16',
    log: log.ok('app v1 render OK'),
  });

  // v2
  if (isJson) {
    s.wire = { kind: 'json', lines: pretty(JS.v2) };
    s.wireSub = `JSON v2 · ${jsonSize(JS.v2)} byte`;
  } else {
    s.wire = { kind: 'hex', cells: pbCells(PB.v2), more: 0 };
    s.wireSub = `Protobuf v2 · ${bytesOf(PB.v2).length} byte`;
    s.table = { title: 'v2: thêm coupon = 9, status = 3 (giá trị mới)', head: ['Field', 'Tag', 'Wire type', 'Độ dài + giá trị'], rows: pbRows(PB.v2), hl: [3] };
  }
  s.active = 'wire';
  s.server = [
    { k: 'id', v: '1042', t: 'int64' },
    { k: 'status', v: 'PARTIALLY_REFUNDED', t: 'enum: giá trị MỚI', tone: 'danger' },
    { k: 'total_minor', v: '3030', t: 'int64' },
    { k: 'currency', v: 'USD', t: 'string' },
    { k: 'note', v: 'null', t: '*string' },
    { k: 'coupon', v: 'BF2026', t: 'string: field MỚI', tone: 'ok' },
  ];
  s.serverSub = 'Order v2 (server đã deploy)';
  r.step({
    title: 'Server v2: thêm field coupon',
    note: isJson ? (
      <>
        <p>
          Server v2 thêm <code>"coupon": "BF2026"</code>. App v1 (JavaScript) không biết field này và <b>bỏ qua</b> nó: thêm field là thay đổi an
          toàn với client "dễ tính" (tolerant reader).
        </p>
        <p>
          Nhưng không phải client nào cũng dễ tính: Jackson dùng <code>ObjectMapper</code> tự tạo (ngoài Spring Boot) có{' '}
          <code>FAIL_ON_UNKNOWN_PROPERTIES = true</code>; Rust <code>#[serde(deny_unknown_fields)]</code> cũng từ chối. Service Java gọi API của bạn
          sẽ ném exception ngay.
        </p>
      </>
    ) : (
      <>
        <p>
          Server v2 thêm <code>string coupon = 9</code>. App v1 gặp tag <code>4a</code> (field 9, LEN) không có trong schema của nó: đọc độ dài,{' '}
          <b>bỏ qua</b> đúng số byte đó, và giữ lại trong "unknown fields" (khi app ghi lại message, field 9 vẫn được giữ nguyên).
        </p>
        <p>Thêm field với số mới là thay đổi an toàn nhất trong Protobuf. Đây là lý do định dạng này được thiết kế với số field.</p>
      </>
    ),
    code: isJson ? 'order:@evolve' : 'proto:22',
    log: log.app('deploy server v2'),
  });

  s.active = 'client';
  s.client = s.client.map((f) =>
    f.k === 'status'
      ? isJson
        ? { ...f, v: 'undefined', t: 'STATUS["PARTIALLY_REFUNDED"]', tone: 'danger' as Tone }
        : { ...f, v: '3', t: 'enum lạ: giữ số 3', tone: 'danger' as Tone }
      : f,
  );
  s.pills = [{ text: isJson ? 'iOS/Android decode chặt → cả danh sách đơn lỗi' : 'Java: UNRECOGNIZED · Go: Status(3)', tone: 'danger' }];
  r.step({
    title: 'Giá trị enum mới: app cũ không biết "PARTIALLY_REFUNDED"',
    note: isJson ? (
      <>
        <p>
          App web v1 tra bảng nhãn: <code>STATUS["PARTIALLY_REFUNDED"]</code> là <code>undefined</code>, giao diện hiện ô trống; nếu code gọi{' '}
          <code>.toUpperCase()</code> trên nó thì crash cả trang.
        </p>
        <p>
          App mobile tệ hơn: Swift <code>Codable</code> và Kotlin <code>kotlinx.serialization</code> mặc định <b>ném lỗi</b> khi enum gặp giá trị
          lạ, làm hỏng việc decode <i>cả danh sách</i> đơn hàng. Người dùng app cũ mở màn "Đơn của tôi" và thấy trống trơn, chỉ vì một đơn có
          trạng thái mới.
        </p>
      </>
    ) : (
      <>
        <p>
          Enum của proto3 là "mở": giá trị lạ vẫn được giữ dưới dạng số. Go thấy <code>Status(3)</code>, TypeScript thấy số <code>3</code>, Java
          trả <code>UNRECOGNIZED</code> (và <code>getStatusValue() == 3</code>). Không crash khi decode.
        </p>
        <p>
          Nhưng code xử lý vẫn phải có nhánh mặc định: một <code>switch</code> không có <code>default</code> sẽ bỏ sót, còn Kotlin{' '}
          <code>when</code> exhaustive sẽ ném lỗi.
        </p>
      </>
    ),
    code: 'client:12-14',
    log: log.warn(isJson ? 'DecodingError: Cannot initialize Status from invalid String value' : 'status=UNRECOGNIZED(3)'),
  });

  s.client = s.client.map((f) => (f.k === 'status' ? { ...f, v: 'Đang cập nhật', t: 'nhánh mặc định', tone: 'ok' as Tone } : f));
  s.pills = [{ text: 'client: luôn có nhánh "không biết"', tone: 'ok' }];
  r.step({
    title: 'Sửa: client chừa chỗ cho giá trị chưa biết',
    note: (
      <>
        <p>
          Phía client: mọi enum đến từ mạng phải có nhánh <b>unknown</b> (<code>?? "Đang cập nhật"</code>, Swift <code>case unknown</code> với init
          tự viết, Kotlin <code>@JsonNames</code> + giá trị mặc định). Đây là việc phải làm <i>trước</i> khi cần, vì app cũ đã phát hành thì không
          sửa được nữa.
        </p>
        <p>
          Phía server: coi việc thêm giá trị enum là thay đổi có rủi ro. Với client đã biết là "chặt", chỉ trả giá trị mới khi client báo hỗ trợ
          (header phiên bản app) hoặc ánh xạ về giá trị cũ gần nhất.
        </p>
      </>
    ),
    code: 'client:12-14',
  });

  if (isJson) {
    s.table = {
      title: 'Thay đổi trong JSON API: client cũ thấy gì?',
      head: ['Thay đổi ở v2', 'Web cũ (JS)', 'Mobile cũ (decode chặt)'],
      rows: [
        ['thêm field coupon', 'bỏ qua ✓', 'thường ✓ (Jackson thuần ✗)'],
        ['enum thêm giá trị', 'undefined', 'lỗi cả danh sách ✗'],
        ['đổi tên total_minor → amount', 'undefined → NaN ✗', 'thiếu field ✗'],
        ['đổi kiểu số → chuỗi', '"3030" + 500 = "3030500" ✗', 'lỗi kiểu ✗'],
        ['null ↔ không gửi', 'khác nghĩa khi PATCH', 'tuỳ thư viện'],
      ],
      hl: [2],
    };
    s.pills = [{ text: 'NaN ₫', tone: 'danger' }];
    r.step({
      title: 'Đổi tên field: app cũ thấy NaN',
      note: (
        <>
          <p>
            Ai đó thấy <code>total_minor</code> xấu, đổi thành <code>amount</code>. App cũ đọc <code>o.total_minor</code> ra <code>undefined</code>,
            chia cho 100 ra <code>NaN</code>, màn hình thanh toán hiện "NaN ₫".
          </p>
          <p>
            Với JSON, <b>tên field chính là hợp đồng</b>. Không đổi tên; muốn tên mới thì gửi <i>cả hai</i> trong một thời gian, theo dõi tới khi
            không còn client nào đọc tên cũ, rồi mới bỏ. Xem <a href="#/lesson/api-versioning">API versioning</a>.
          </p>
        </>
      ),
      code: 'client:7-8',
      log: log.warn('render: total = NaN'),
    });

    s.table = { ...s.table, hl: [3] };
    s.pills = [{ text: '"3030" + 500 = "3030500"', tone: 'danger' }];
    r.step({
      title: 'Đổi kiểu số → chuỗi: phép cộng thành nối chuỗi',
      note: (
        <p>
          Đổi <code>total_minor</code> từ số sang chuỗi (để "nhất quán với id"): app cũ tính <code>o.total_minor + shipping</code> ra{' '}
          <code>"3030500"</code> thay vì 3530. Không lỗi, chỉ sai. Đổi kiểu một field đã phát hành luôn là thay đổi phá vỡ (breaking change), dù
          trông vô hại.
        </p>
      ),
      code: 'client:7-8',
    });

    s.active = 'wire';
    s.table = {
      title: 'null và "không gửi" là hai ý khác nhau',
      head: ['Body của PATCH /orders/1042', 'Ý nghĩa đúng'],
      rows: [
        ['{ }', 'không đổi gì'],
        ['{ "note": null }', 'xoá ghi chú'],
        ['{ "note": "" }', 'ghi chú rỗng (tuỳ quy ước)'],
        ['{ "discount": 0 }', 'đặt giảm giá về 0'],
      ],
      hl: [1, 3],
    };
    s.pills = [{ text: 'Go omitempty: discount 0 không được gửi', tone: 'danger' }];
    r.step({
      title: 'null và vắng mặt: hai trạng thái khác nhau',
      note: (
        <>
          <p>
            Trong PATCH, <code>{'{ "note": null }'}</code> nghĩa là "xoá ghi chú", còn không gửi <code>note</code> nghĩa là "giữ nguyên". Nếu server
            đọc vào <code>string</code> thường (Go, Java), cả hai thành chuỗi rỗng hoặc null: không còn phân biệt được.
          </p>
          <p>
            Chiều ra cũng có bẫy: Go <code>omitempty</code> bỏ qua giá trị 0, nên <code>"discount": 0</code> biến mất, client hiểu là "không biết".
            Dùng con trỏ (<code>*string</code>), <code>Optional</code>, hoặc kiểu ba trạng thái (vd <code>JsonNullable</code>) cho field cần phân
            biệt.
          </p>
        </>
      ),
      code: 'order:@note',
    });

    s.table = null;
    s.pills = [{ text: 'deploy đọc trước, ghi sau (expand → contract)', tone: 'ok' }];
    r.step({
      title: 'Quy trình đổi an toàn: mở rộng rồi thu hẹp',
      note: (
        <>
          <p>
            Đổi hợp đồng theo ba bước: (1) <b>expand</b>: thêm field/giá trị mới, giữ nguyên cái cũ; client mới đọc được cả hai. (2) Chờ client cũ
            biến mất, đo bằng log theo header phiên bản app. (3) <b>contract</b>: bỏ cái cũ.
          </p>
          <p>
            Tự động hoá: mô tả API bằng OpenAPI và chạy <code>oasdiff breaking</code> trong CI; hoặc contract test (Pact) để client khai báo mình
            dùng field nào.
          </p>
        </>
      ),
      code: 'order:@evolve',
    });

    s.pills = [{ text: 'Postel: chặt khi gửi, dễ tính khi nhận', tone: 'kernel' }];
    r.step({
      title: 'Tolerant reader ở client, hợp đồng chặt ở server',
      note: (
        <p>
          Client nên đọc "dễ tính": bỏ qua field lạ, có giá trị mặc định cho field thiếu, có nhánh unknown cho enum, chỉ đọc những field mình
          dùng. Server nên gửi "chặt": không đổi tên, không đổi kiểu, không đổi nghĩa của field đã phát hành. Thay đổi nghĩa (vd{' '}
          <code>total</code> từ "chưa thuế" thành "đã thuế") là loại nguy hiểm nhất vì không công cụ nào phát hiện được.
        </p>
      ),
      code: 'client:12-14',
    });

    s.pills = [{ text: 'POST thiếu field bắt buộc mới → 400 cho app cũ', tone: 'danger' }];
    r.step({
      title: 'Chiều request: field bắt buộc mới làm hỏng app cũ',
      note: (
        <>
          <p>
            Tiến hoá không chỉ ở response. Server v2 bắt buộc <code>"delivery_slot"</code> trong body của <code>POST /orders</code>: mọi app cũ
            không biết field này nhận <b>400 Bad Request</b>, người dùng không đặt hàng được nữa.
          </p>
          <p>
            Field mới trong request phải là <b>tuỳ chọn</b> và có giá trị mặc định ở server (vd khung giờ sớm nhất). Chỉ bắt buộc khi đã chắc
            không còn client cũ, đo bằng log theo phiên bản app.
          </p>
        </>
      ),
      code: 'order:@evolve',
      log: log.warn('POST /orders 400 missing delivery_slot (app 3.2.0)'),
    });
  } else {
    s.table = {
      title: 'Thay đổi trong .proto: client cũ thấy gì?',
      head: ['Thay đổi', 'Trên dây', 'Client cũ'],
      rows: [
        ['thêm coupon = 9', 'tag 4a + LEN', 'bỏ qua, giữ trong unknown ✓'],
        ['enum thêm giá trị 3', 'varint 03', 'số 3 / UNRECOGNIZED: cần default'],
        ['đổi tên field', 'không đổi', 'binary ✓, JSON mapping ✗'],
        ['đổi kiểu int64 → string', 'wire type 0 → 2', 'coi là field lạ → 0 ✗'],
        ['dùng lại số 4', 'tag 20 giữ nguyên', 'đọc nhầm sang field cũ ✗'],
      ],
      hl: [2],
    };
    s.pills = [];
    r.step({
      title: 'Đổi tên field: binary không sao, JSON thì có',
      note: (
        <>
          <p>
            Tên field không lên dây, nên đổi <code>total_minor</code> thành <code>amount_minor</code> không ảnh hưởng client đọc binary. Nhưng nó phá
            code sinh ra (client build lại sẽ lỗi biên dịch) và phá <b>proto3 JSON mapping</b>, nơi tên field chính là key JSON.
          </p>
          <p>Với Protobuf, số field là hợp đồng trên dây; tên field là hợp đồng trong code và trong JSON.</p>
        </>
      ),
      code: 'proto:23',
    });

    s.table = { ...s.table, hl: [3] };
    s.client = s.client.map((f) => (f.k === 'total_minor' ? { ...f, v: '0', t: 'wire type lạ → bỏ qua', tone: 'danger' as Tone } : f));
    s.pills = [{ text: 'total_minor: int64 → string = client cũ thấy 0', tone: 'danger' }];
    r.step({
      title: 'Đổi kiểu field: client cũ đọc ra 0, không lỗi',
      note: (
        <>
          <p>
            Đổi <code>int64 total_minor = 10</code> thành <code>string total_minor = 10</code>: tag đổi từ <code>50</code> (wire type 0) sang{' '}
            <code>52</code> (wire type 2). Client cũ chờ varint, gặp LEN: thư viện coi là field lạ, bỏ qua; <code>total_minor</code> giữ giá trị mặc
            định <b>0</b>.
          </p>
          <p>
            Một số cặp kiểu còn "tương thích" trên dây (int32 ↔ int64 ↔ bool cùng là varint) nên đổi xong không ai thấy lỗi, cho tới khi số vượt 2^31
            bị cắt.
          </p>
        </>
      ),
      code: 'proto:23',
      log: log.warn('client v1: total_minor=0'),
    });

    s.active = 'wire';
    s.wire = { kind: 'hex', cells: pbCells(PB.v3), more: 0 };
    s.wireSub = `Protobuf v3 · ${bytesOf(PB.v3).length} byte`;
    s.table = { title: 'v3: field 4 bị dùng lại cho points', head: ['Field', 'Tag', 'Wire type', 'Độ dài + giá trị'], rows: pbRows(PB.v3), hl: [2] };
    s.client = [
      { k: 'id', v: '1042', t: 'number' },
      { k: 'status', v: 'Đã thanh toán', t: 'STATUS[o.status]' },
      { k: 'total_minor', v: '3030', t: 'number' },
      { k: 'discount', v: '12000', t: 'đọc points thành discount!', tone: 'danger' },
    ];
    s.pills = [{ text: 'app cũ: giảm giá $120 cho đơn $30.30', tone: 'danger' }];
    r.step({
      title: 'Thảm hoạ: dùng lại số field đã xoá',
      note: (
        <>
          <p>
            v2 xoá <code>int32 discount = 4</code>. Tháng sau, một người khác thêm <code>int32 points = 4</code> (điểm thưởng, 12000 điểm) vì "số 4
            đang trống". Trên dây: tag <code>20</code>, varint, giống hệt discount. App cũ đọc nó thành <b>discount = 12000 cent = $120</b>.
          </p>
          <p>
            Không lỗi decode, không cảnh báo: dữ liệu sai <b>lặng lẽ</b>, đúng kiểu, đúng số byte. Có thể là giảm giá sai, có thể là gửi nhầm số tiền
            hoàn.
          </p>
        </>
      ),
      code: 'proto:15-16',
      log: log.warn('app v1: discount=12000 (thật ra là points)'),
    });

    s.table = null;
    s.pills = [{ text: 'reserved 2, 4; reserved "total", "discount";', tone: 'ok' }];
    r.step({
      title: 'Sửa: reserved để compiler cấm dùng lại',
      note: (
        <>
          <p>
            Khi xoá field, thêm <code>reserved 4;</code> và <code>reserved "discount";</code>. Từ đó <code>protoc</code> từ chối biên dịch nếu ai
            khai báo lại số 4 hoặc tên discount. Một dòng trong schema chặn được loại lỗi khó tìm nhất.
          </p>
          <p>
            Thêm <code>buf breaking --against '.git#branch=main'</code> vào CI: nó báo lỗi khi xoá field mà không reserve, đổi kiểu, đổi số, hay đổi
            tên (với JSON mapping).
          </p>
        </>
      ),
      code: 'proto:15-16',
      log: log.ok('buf breaking: 0 issues'),
    });

    s.pills = [{ text: 'proto3: 0 không lên dây · optional → has_note()', tone: 'kernel' }];
    r.step({
      title: 'Không gửi 0: proto3 không phân biệt "0" với "chưa đặt"',
      note: (
        <>
          <p>
            Proto3 không ghi giá trị mặc định lên dây, nên client không biết <code>discount = 0</code> là "không giảm giá" hay "server không gửi". Với
            field cần phân biệt, khai báo <code>optional</code> (như <code>note = 7</code>): code sinh ra có <code>hasNote()</code>, và chuỗi rỗng
            được gửi khi đã đặt.
          </p>
          <p>Đây là phiên bản Protobuf của chuyện "null hay vắng mặt" trong JSON.</p>
        </>
      ),
      code: 'proto:20',
    });
  }
}

/* ---------------- Hiển thị ---------------- */

const COL = [
  { x: 20, w: 285 },
  { x: 330, w: 300 },
  { x: 655, w: 285 },
];

function Fields({ x, rows }: { x: number; rows: F[] }) {
  return (
    <>
      {rows.slice(0, 6).map((f, i) => {
        const y = 94 + i * 31;
        return (
          <g key={`${x}-${f.k}`} className={`tone-${f.tone ?? 'muted'}`}>
            <text x={x + 12} y={y + 12} fontSize={11} fontWeight={600} className="mono">
              {f.k}
            </text>
            <text x={x + 108} y={y + 12} fontSize={11} className="mono" style={{ fill: f.tone ? 'var(--tone)' : undefined }}>
              {f.v}
            </text>
            <text x={x + 108} y={y + 25} fontSize={9.5} className="mono" style={{ fill: 'var(--muted)' }}>
              {f.t}
            </text>
          </g>
        );
      })}
    </>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const [a, b, c] = COL;
  let px = 20;
  const pills = s.pills.map((p) => {
    const w = textWidth(p.text) + 14;
    const x = px;
    px += w + 12;
    return { ...p, x };
  });
  return (
    <Stage label="Serialization: bộ nhớ server, byte trên dây, bộ nhớ client">
      <Box x={a.x} y={30} w={a.w} h={250} title="Server" sub={s.serverSub || 'bộ nhớ'} tone="app" active={s.active === 'server'} />
      <Fields x={a.x} rows={s.server} />

      <Box x={b.x} y={30} w={b.w} h={250} title="Trên dây" sub={s.wireSub || 'chưa gửi'} tone="kernel" active={s.active === 'wire'} />
      {s.wire.kind === 'none' && (
        <Label x={b.x + b.w / 2} y={170} anchor="middle" size={13} tone="muted">
          (chưa có byte nào)
        </Label>
      )}
      {s.wire.kind === 'json' &&
        s.wire.lines.slice(0, 11).map((ln, i) => (
          <text key={`j-${i}`} x={b.x + 12} y={94 + i * 16} fontSize={10.5} className="mono" style={{ fill: 'var(--text)', whiteSpace: 'pre' }}>
            {ln}
          </text>
        ))}
      {s.wire.kind === 'hex' && (
        <>
          {s.wire.cells.map((cell, i) => {
            const x = b.x + 12 + (i % 16) * 17.2;
            const y = 82 + Math.floor(i / 16) * 22;
            return (
              <g key={`h-${i}`} className={`tone-${cell.tone}`}>
                <rect x={x} y={y} width={16} height={18} rx={3} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 0.8 }} />
                <text x={x + 8} y={y + 13} textAnchor="middle" fontSize={9.5} className="mono" style={{ fill: 'var(--tone)' }}>
                  {cell.b}
                </text>
              </g>
            );
          })}
          {s.wire.more > 0 && (
            <Label x={b.x + 12} y={262} size={11} tone="muted" mono>
              … còn {s.wire.more} byte nữa
            </Label>
          )}
        </>
      )}

      <Box x={c.x} y={30} w={c.w} h={250} title="Client" sub={s.clientSub} tone="net" active={s.active === 'client'} />
      {s.client.length === 0 && (
        <Label x={c.x + c.w / 2} y={170} anchor="middle" size={13} tone="muted">
          (chưa nhận)
        </Label>
      )}
      <Fields x={c.x} rows={s.client} />

      <Wire from={[a.x + a.w + 2, 155]} to={[b.x - 3, 155]} arrow="end" tone="app" active={s.active === 'wire'} />
      <Wire from={[b.x + b.w + 2, 155]} to={[c.x - 3, 155]} arrow="end" tone="net" active={s.active === 'client'} />

      {s.table && (
        <Html x={20} y={294} w={920} h={204}>
          <MiniTable
            title={s.table.title}
            head={s.table.head}
            rows={s.table.rows}
            highlight={s.table.hl}
            tone={s.table.hl.length ? 'kernel' : 'muted'}
          />
        </Html>
      )}

      {pills.map((p, i) => (
        <Pill key={`p-${i}-${p.text}`} x={p.x} y={510} text={p.text} tone={p.tone} solid={p.tone === 'danger'} />
      ))}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần serialization</h2>
      <p>
        Mỗi khi dữ liệu rời khỏi một process (trả response, gửi message vào Kafka, ghi cache Redis, lưu file), object trong bộ nhớ phải thành
        một dãy byte, và bên kia phải dựng lại được object từ dãy byte đó. Con trỏ, padding, thứ tự byte và hệ thống kiểu của mỗi ngôn ngữ khác
        nhau nên không thể chép nguyên vùng nhớ. Định dạng serialization là <b>hợp đồng</b> giữa hai chương trình, thường viết bằng hai ngôn ngữ
        khác nhau, deploy vào hai thời điểm khác nhau.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>JSON</b>: văn bản UTF-8, tự mô tả (có tên field), chỉ 6 kiểu (string, number, boolean, null, object, array). Thư viện duyệt field
          bằng reflection hoặc code sinh sẵn và ghi ra theo tag/annotation.
        </li>
        <li>
          <b>Protobuf</b>: nhị phân, cần schema <code>.proto</code>. Mỗi field = tag (varint chứa <code>số field &lt;&lt; 3 | wire type</code>) + giá
          trị. Số nguyên dạng varint, số thực 4/8 byte cố định, chuỗi/message lồng dạng LEN. Giá trị mặc định không được ghi. Chi tiết wire format
          ở bài <a href="#/lesson/grpc">gRPC</a>.
        </li>
        <li>
          Phía nhận: JSON parser chọn kiểu theo cú pháp (JS: mọi number là float64); Protobuf decoder chọn kiểu theo schema mà <i>nó</i> được biên
          dịch, không phải schema của bên gửi.
        </li>
      </ul>

      <h2>Bảng bẫy và cách sửa</h2>
      <table>
        <thead>
          <tr>
            <th>Bẫy</th>
            <th>JSON</th>
            <th>Protobuf</th>
            <th>Cách sửa</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>int64 &gt; 2^53</td>
            <td>JS làm tròn lặng lẽ (…993 → …992)</td>
            <td>chính xác trên dây; JS cần bigint/string</td>
            <td>ID dạng chuỗi; <code>[jstype = JS_STRING]</code></td>
          </tr>
          <tr>
            <td>Tiền bằng float</td>
            <td>30.299999999999997</td>
            <td>double chở nguyên số sai</td>
            <td>số nguyên đơn vị nhỏ nhất + currency; decimal dạng chuỗi</td>
          </tr>
          <tr>
            <td>Thời gian thiếu múi giờ</td>
            <td>"…T09:15:00" bị hiểu là giờ địa phương</td>
            <td>chỉ khi dùng string</td>
            <td>RFC 3339 có offset; <code>google.protobuf.Timestamp</code></td>
          </tr>
          <tr>
            <td>Enum thêm giá trị</td>
            <td>client chặt ném lỗi</td>
            <td>giữ số lạ, cần default</td>
            <td>nhánh unknown ở client</td>
          </tr>
          <tr>
            <td>Đổi tên field</td>
            <td>vỡ</td>
            <td>binary ổn, JSON mapping vỡ</td>
            <td>thêm mới, giữ cũ, bỏ sau</td>
          </tr>
          <tr>
            <td>Đổi kiểu / dùng lại số field</td>
            <td>vỡ (nối chuỗi, NaN)</td>
            <td>sai lặng lẽ</td>
            <td><code>reserved</code>, <code>buf breaking</code>, số mới</td>
          </tr>
          <tr>
            <td>null vs vắng mặt</td>
            <td>hai ý nghĩa khác nhau</td>
            <td>proto3 không ghi 0</td>
            <td>con trỏ/Optional; <code>optional</code> trong proto3</td>
          </tr>
        </tbody>
      </table>

      <h2>JSON hay Protobuf?</h2>
      <ul>
        <li>
          <b>JSON</b> cho API công khai, trình duyệt, webhook, cấu hình: ai cũng đọc được, debug bằng <code>curl</code>, không cần chia sẻ schema
          (nhưng nên có OpenAPI).
        </li>
        <li>
          <b>Protobuf</b> cho giao tiếp nội bộ giữa service, dữ liệu lớn, mobile cần tiết kiệm băng thông: nhỏ hơn 2–5 lần trước nén, parse nhanh,
          schema chặt và có công cụ kiểm tra tương thích.
        </li>
        <li>
          Các lựa chọn khác: Avro (schema đi kèm registry, phổ biến với Kafka), MessagePack/CBOR (JSON nhị phân, không schema).
        </li>
      </ul>

      <h2>Lỗi hay gặp và hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Chữ số trên dây đúng là đủ"</b>. Số đúng trên dây vẫn sai sau <code>JSON.parse</code>. Phải nghĩ tới kiểu của <i>bên nhận</i>.
        </li>
        <li>
          <b>"Tiền VND không có số lẻ nên dùng float được"</b>. Thuế, chiết khấu phần trăm, chia kỳ đều sinh số lẻ.
        </li>
        <li>
          <b>"Protobuf tự xử lý tương thích"</b>. Chỉ khi bạn tuân thủ luật: không đổi kiểu, không dùng lại số, có default cho enum.
        </li>
        <li>
          <b>C# serialize enum ra số</b> theo mặc định (System.Text.Json): thêm giá trị vào giữa enum làm đổi nghĩa mọi số phía sau. Luôn dùng{' '}
          <code>JsonStringEnumConverter</code>.
        </li>
        <li>
          <b>Deserialize kiểu tuỳ ý</b> (Java ObjectInputStream, pickle, BinaryFormatter, Jackson default typing) với input không tin cậy: RCE.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# JavaScript làm tròn số lớn
node -e 'console.log(JSON.parse("{\\"id\\":9007199254740993}").id)'   # 9007199254740992
node -e 'console.log(10.1 + 20.2, new Date("2026-11-30T09:15:00").toISOString())'

# Go: map[string]any biến số thành float64
#   var m map[string]any; json.Unmarshal(b, &m)  → m["id"] là float64
#   dec := json.NewDecoder(r); dec.UseNumber()     → json.Number (chuỗi)

# Xem byte Protobuf không cần schema
printf '\\x08\\x92\\x08\\x50\\xd6\\x17' | protoc --decode_raw
# 1: 1042
# 10: 3030

# Kiểm tra thay đổi phá vỡ
buf breaking --against '.git#branch=main'
oasdiff breaking old-openapi.yaml new-openapi.yaml`}</code>
      </pre>
      <p>
        Liên quan: <a href="#/lesson/ieee754">IEEE 754</a> (vì sao float sai), <a href="#/lesson/timestamps-timezone">Timestamp & múi giờ</a>,{' '}
        <a href="#/lesson/rest-api-design">thiết kế REST API</a>, <a href="#/lesson/api-versioning">API versioning</a>, <a href="#/lesson/grpc">gRPC</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'serialization',
  section: 'runtime',
  order: 404,
  level: 'Junior',
  title: 'Serialization: JSON, Protobuf & bẫy kiểu dữ liệu',
  short: 'Serialization',
  summary:
    'Đối tượng trong bộ nhớ thành byte trên dây và ngược lại: int64 bị JavaScript làm tròn, tiền lưu bằng float, ngày giờ thiếu múi giờ, thêm bớt trường mà không làm vỡ client cũ.',
  code: [
    { name: 'order', lang: 'go', source: '', variants: ORDER, caption: 'Model đơn hàng phía server: cách khai báo để serialize đúng' },
    { name: 'proto', lang: 'text', source: PROTO, caption: 'order.proto: hợp đồng Protobuf' },
    { name: 'client', lang: 'text', source: CLIENT, caption: 'client.ts: trình duyệt / app đọc đơn hàng' },
  ],
  inputs: [
    {
      key: 'format',
      label: 'Định dạng',
      type: 'select',
      options: [
        { value: 'json', label: 'JSON' },
        { value: 'proto', label: 'Protobuf' },
      ],
    },
    {
      key: 'kase',
      label: 'Tình huống',
      type: 'select',
      options: [
        { value: 'bigint', label: 'Số lớn (int64 > 2^53)' },
        { value: 'money', label: 'Tiền (float)' },
        { value: 'time', label: 'Ngày giờ (múi giờ)' },
        { value: 'evolve', label: 'Thêm / đổi trường' },
      ],
    },
  ],
  defaults: { format: 'json', kase: 'bigint' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Server / giá trị' },
    { tone: 'dns', label: 'Tên field (JSON) / tag (Protobuf)' },
    { tone: 'net', label: 'Client' },
    { tone: 'danger', label: 'Giá trị sai' },
    { tone: 'ok', label: 'Đã sửa đúng' },
  ],
};

export default lesson;
