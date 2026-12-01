import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Mover, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Scenario = 'normal' | 'exception' | 'recursion';
type Depth = 'shallow' | 'deep' | 'cycle';
type StackKind = 'jvm' | 'native' | 'go';

interface Row {
  k: string;
  v: string;
  /** id đối tượng trên heap mà biến này trỏ tới. */
  ref?: string;
  hl?: boolean;
}
interface Fr {
  key: string;
  fn: string;
  rows: Row[];
  ret: string;
  size: number;
  base?: boolean;
  mark?: 'active' | 'throw' | 'unwind' | 'ret';
}
interface Obj {
  id: string;
  text: string;
  tone: Tone;
  dead?: boolean;
  /** id đối tượng cha (vẽ mũi tên parent). */
  link?: string;
}
interface S {
  frames: Fr[];
  /** Số frame bị thu gọn (đệ quy sâu), vẽ thành một dải trước frames[gapAt]. */
  gap: number;
  gapAt: number;
  depth: number;
  used: number;
  heap: Obj[];
  panel: 'calls' | 'trace' | 'fatal';
  lines: { t: string; tone?: Tone }[];
  cur: string;
  rax: string;
  crashed: boolean;
}

const KB = 1024;
const MB = 1024 * KB;
const STACK: Record<StackKind, { name: string; cap: number; label: string }> = {
  jvm: { name: 'Thread Java 1 MB', cap: 1 * MB, label: 'giới hạn 1 MB (-Xss1m)' },
  native: { name: 'Thread native 8 MB', cap: 8 * MB, label: 'giới hạn 8 MB (ulimit -s)' },
  go: { name: 'Goroutine Go', cap: 1_000_000_000, label: 'bắt đầu 2 KB, tự lớn tới 1 GB' },
};
const BASE_USED = 3 * KB;
const PATH_FRAME = 128;

const fmtN = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const fmtB = (b: number) =>
  b >= 1e9 * 0.999 && b <= 1e9 * 1.001
    ? '1 GB'
    : b >= MB
      ? `${(b / MB).toFixed(b >= 100 * MB ? 0 : 1)} MB`
      : b >= KB
        ? `${(b / KB).toFixed(1)} KB`
        : `${b} B`;
const hex = (n: number) => {
  const h = n.toString(16).padStart(12, '0');
  return `0x${h.slice(0, 4)}_${h.slice(4, 8)}_${h.slice(8)}`;
};
/** Stack goroutine hiện có: lũy thừa của 2 nhỏ nhất ≥ đã dùng, tối thiểu 2 KB. */
const goCap = (used: number) => {
  let c = 2 * KB;
  while (c < used) c *= 2;
  return c;
};

const readInputs = (inputs: Record<string, unknown>) => {
  const scenario = (['normal', 'exception', 'recursion'].includes(String(inputs.scenario)) ? String(inputs.scenario) : 'normal') as Scenario;
  const depth = (['shallow', 'deep', 'cycle'].includes(String(inputs.depth)) ? String(inputs.depth) : 'shallow') as Depth;
  const stack = (['jvm', 'native', 'go'].includes(String(inputs.stack)) ? String(inputs.stack) : 'jvm') as StackKind;
  return { scenario, depth, stack };
};

/* ---------------- Code ---------------- */

const ORDER: CodeFile['variants'] = {
  go: {
    file: 'order.go',
    source: `// order.go: mỗi lời gọi hàm đẩy một stack frame
func handleOrder(w http.ResponseWriter, r *http.Request) { «handle»
	o := new(Order) // o: con trỏ nằm trong frame, Order nằm trên heap «local,heap»
	json.NewDecoder(r.Body).Decode(o) «heap»
	if err := validate(o); err != nil { «callValidate»
		http.Error(w, err.Error(), http.StatusBadRequest) «callValidate»
		return
	}
	total := calcTotal(o) «callCalc»
	fmt.Fprintf(w, \`{"total":%d}\`, total) «respond»
}

func validate(o *Order) error { «validate»
	if len(o.Items) == 0 { «validate»
		return errors.New("giỏ hàng trống") «validate»
	}
	return nil «validate»
}

func calcTotal(o *Order) int64 { «calc»
	var total int64 «calcLocal»
	for _, it := range o.Items { «calcLoop»
		total += it.Price * it.Qty «calcLoop»
	}
	return applyDiscount(total, o.Voucher) «callDiscount»
}

func applyDiscount(total int64, v *Voucher) int64 { «discount»
	pct := v.Percent // v == nil → panic: nil pointer dereference «throw»
	return total * (100 - pct) / 100 «discountRet»
}
`,
  },
  node: {
    file: 'orders.ts',
    source: `// orders.ts: mỗi lời gọi hàm đẩy một stack frame
app.post("/orders", (req, res) => { «handle»
  const o: Order = req.body; // o: tham chiếu, object nằm trên heap «local,heap»
  if (!validate(o)) return res.status(400).send("giỏ hàng trống"); «callValidate»
  const total = calcTotal(o); «callCalc»
  res.json({ total }); «respond»
});

function validate(o: Order): boolean { «validate»
  return o.items.length > 0; «validate»
}

function calcTotal(o: Order): number { «calc»
  let total = 0; «calcLocal»
  for (const it of o.items) total += it.price * it.qty; «calcLoop»
  return applyDiscount(total, o.voucher); «callDiscount»
}

function applyDiscount(total: number, v?: Voucher): number { «discount»
  const pct = v!.percent; // v undefined → TypeError «throw»
  return Math.round((total * (100 - pct)) / 100); «discountRet»
}
`,
  },
  java: {
    file: 'OrderController.java',
    source: `// OrderController.java: mỗi lời gọi hàm đẩy một stack frame
@PostMapping("/orders")
Map<String, Long> handleOrder(@RequestBody Order o) { // o: tham chiếu, Order trên heap «handle,local,heap»
    if (!validate(o)) throw new ResponseStatusException(BAD_REQUEST, "giỏ hàng trống"); «callValidate»
    long total = calcTotal(o); «callCalc»
    return Map.of("total", total); «respond»
}

boolean validate(Order o) { «validate»
    return !o.items().isEmpty(); «validate»
}

long calcTotal(Order o) { «calc»
    long total = 0; «calcLocal»
    for (Item it : o.items()) total += it.price() * it.qty(); «calcLoop»
    return applyDiscount(total, o.voucher()); «callDiscount»
}

long applyDiscount(long total, Voucher v) { «discount»
    long pct = v.percent(); // v == null → NullPointerException «throw»
    return total * (100 - pct) / 100; «discountRet»
}
`,
  },
  csharp: {
    file: 'Orders.cs',
    source: `// Orders.cs: mỗi lời gọi hàm đẩy một stack frame
app.MapPost("/orders", (Order o) => OrderService.HandleOrder(o));

static class OrderService
{
    public static IResult HandleOrder(Order o) // o: tham chiếu, Order trên heap «handle,local,heap»
    {
        if (!Validate(o)) return Results.BadRequest("giỏ hàng trống"); «callValidate»
        long total = CalcTotal(o); «callCalc»
        return Results.Ok(new { total }); «respond»
    }

    static bool Validate(Order o) => o.Items.Count > 0; «validate»

    static long CalcTotal(Order o) «calc»
    {
        long total = 0; «calcLocal»
        foreach (var it in o.Items) total += it.Price * it.Qty; «calcLoop»
        return ApplyDiscount(total, o.Voucher); «callDiscount»
    }

    static long ApplyDiscount(long total, Voucher? v) «discount»
    {
        long pct = v!.Percent; // v null → NullReferenceException «throw»
        return total * (100 - pct) / 100; «discountRet»
    }
}
`,
  },
  rust: {
    file: 'orders.rs',
    source: `// orders.rs: mỗi lời gọi hàm đẩy một stack frame
async fn handle_order(Json(o): Json<Order>) -> Result<Json<Value>, StatusCode> { «handle»
    // o: struct nằm trong frame; o.items là Vec, phần tử nằm trên heap «local,heap»
    validate(&o)?; «callValidate»
    let total = calc_total(&o); «callCalc»
    Ok(Json(json!({ "total": total }))) «respond»
}

fn validate(o: &Order) -> Result<(), StatusCode> { «validate»
    if o.items.is_empty() { Err(StatusCode::BAD_REQUEST) } else { Ok(()) } «validate»
}

fn calc_total(o: &Order) -> i64 { «calc»
    let mut total = 0; «calcLocal»
    for it in &o.items { total += it.price * it.qty; } «calcLoop»
    apply_discount(total, o.voucher.as_ref()) «callDiscount»
}

fn apply_discount(total: i64, v: Option<&Voucher>) -> i64 { «discount»
    let pct = v.unwrap().percent; // None → panic «throw»
    total * (100 - pct) / 100 «discountRet»
}
`,
  },
};

const CATEGORY: CodeFile['variants'] = {
  go: {
    file: 'category.go',
    source: `// category.go: GET /categories/{id}/path → "Điện tử > Điện thoại > Ốp lưng"
func handlePath(w http.ResponseWriter, r *http.Request) { «handlePath»
	c := repo.Find(r.PathValue("id")) // cây danh mục đã nạp sẵn trong RAM «find»
	fmt.Fprint(w, path(c)) «callPath»
}

// Đệ quy: mỗi tầng danh mục thêm một frame
func path(c *Category) string { «fn»
	if c.Parent == nil { «base»
		return c.Name // điểm dừng (base case) «base»
	}
	return path(c.Parent) + " > " + c.Name // gọi chính nó, chờ kết quả rồi nối «recurse»
}
`,
  },
  node: {
    file: 'category.ts',
    source: `// category.ts: GET /categories/:id/path → "Điện tử > Điện thoại > Ốp lưng"
app.get("/categories/:id/path", (req, res) => { «handlePath»
  const c = repo.find(req.params.id); // cây danh mục đã nạp sẵn trong RAM «find»
  res.send(path(c)); «callPath»
});

// Đệ quy: mỗi tầng danh mục thêm một frame
function path(c: Category): string { «fn»
  if (!c.parent) return c.name; // điểm dừng (base case) «base»
  return path(c.parent) + " > " + c.name; // gọi chính nó, chờ kết quả rồi nối «recurse»
}
`,
  },
  java: {
    file: 'CategoryController.java',
    source: `// CategoryController.java: GET /categories/{id}/path
@GetMapping("/categories/{id}/path")
String handlePath(@PathVariable long id) { «handlePath»
    Category c = repo.find(id); // cây danh mục đã nạp sẵn trong RAM «find»
    return path(c); «callPath»
}

String path(Category c) { «fn»
    if (c.parent() == null) return c.name(); // điểm dừng (base case) «base»
    return path(c.parent()) + " > " + c.name(); // gọi chính nó, chờ kết quả rồi nối «recurse»
}
`,
  },
  csharp: {
    file: 'Category.cs',
    source: `// Category.cs: GET /categories/{id}/path
app.MapGet("/categories/{id}/path", (long id, CategoryRepo repo) => «handlePath»
{
    var c = repo.Find(id); // cây danh mục đã nạp sẵn trong RAM «find»
    return CategoryPath.Of(c); «callPath»
});

static class CategoryPath
{
    public static string Of(Category c) «fn»
    {
        if (c.Parent is null) return c.Name; // điểm dừng (base case) «base»
        return Of(c.Parent) + " > " + c.Name; // gọi chính nó, chờ kết quả rồi nối «recurse»
    }
}
`,
  },
  rust: {
    file: 'category.rs',
    source: `// category.rs: GET /categories/{id}/path
async fn handle_path(Path(id): Path<i64>, State(repo): State<Repo>) -> String { «handlePath»
    let c = repo.find(id); // cây danh mục đã nạp sẵn trong RAM «find»
    path(&c) «callPath»
}

fn path(c: &Category) -> String { «fn»
    match &c.parent { «base»
        None => c.name.clone(), // điểm dừng (base case) «base»
        Some(p) => format!("{} > {}", path(p), c.name), // gọi chính nó, chờ kết quả rồi nối «recurse»
    }
}
`,
  },
};

/* ---------------- Build ---------------- */

const BASE_FRAMES: Fr[] = [
  { key: 'start', fn: 'điểm bắt đầu của thread', rows: [], ret: '', size: 512, base: true },
  { key: 'fw', fn: 'framework HTTP (~30 frame)', rows: [], ret: '', size: BASE_USED - 512, base: true },
];

function build(inputs: Record<string, unknown>) {
  const { scenario, depth, stack } = readInputs(inputs);
  const st = STACK[stack];
  const r = recorder<S>({
    frames: BASE_FRAMES.map((f) => ({ ...f, rows: [] })),
    gap: 0,
    gapAt: 0,
    depth: 2,
    used: BASE_USED,
    heap: [],
    panel: 'calls',
    lines: [],
    cur: 'framework HTTP',
    rax: '—',
    crashed: false,
  });

  const push = (s: S, f: Fr) => {
    s.frames.forEach((x) => (x.mark = undefined));
    s.frames.push({ ...f, mark: 'active' });
    s.depth += 1;
    s.used += f.size;
    s.cur = f.fn;
  };
  const pop = (s: S) => {
    const f = s.frames.pop();
    if (f) {
      s.depth -= 1;
      s.used -= f.size;
    }
    const top = s.frames[s.frames.length - 1];
    if (top && !top.base) top.mark = 'active';
    s.cur = top ? top.fn : '';
  };
  const say = (s: S, t: string, tone?: Tone) => {
    s.lines.push({ t, tone });
    if (s.lines.length > 11) s.lines.splice(0, s.lines.length - 11);
  };
  const capText = (used: number) => (stack === 'go' ? `goroutine đang có ${fmtB(goCap(used))}, tối đa 1 GB` : st.label);

  /* 1. Giới thiệu chung */
  const intro = (title: string, extra: ReactNode) =>
    r.step(
      {
        title,
        note: (
          <>
            <p>
              Mỗi thread (hoặc goroutine) có một vùng nhớ riêng gọi là <b>stack</b> (ngăn xếp). Mỗi khi gọi hàm, một <b>stack frame</b> được
              đẩy lên đỉnh; hàm return thì frame đó bị gỡ ra. Vào sau ra trước (LIFO), đúng như chồng đĩa. Thanh ghi <b>SP</b> (stack pointer)
              của CPU luôn trỏ vào đỉnh.
            </p>
            {extra}
          </>
        ),
        code: scenario === 'recursion' ? 'category:@handlePath' : 'order:@handle',
        log: log.os(`${st.name}: ${capText(BASE_USED)}`),
      },
      (s) => {
        say(s, '… framework nhận request, chuẩn bị gọi handler', 'muted');
      },
    );

  const frameInside = (fnName: string, codeRef: string) =>
    r.step({
      title: 'Bên trong một stack frame',
      note: (
        <>
          <p>
            Frame của <code>{fnName}</code> chứa: <b>tham số</b>, <b>biến cục bộ</b>, <b>địa chỉ trả về</b> (lệnh nào chạy tiếp khi hàm return,
            nằm ở hàm gọi nó) và vài thanh ghi cần khôi phục (frame pointer cũ). Kích thước frame do compiler tính sẵn, nên "cấp phát" frame chỉ
            là <b>một phép trừ</b>: <code>SP -= kích thước</code>. Return là <code>SP += kích thước</code> rồi nhảy về địa chỉ trả về.
          </p>
          <p>
            Không có <code>malloc</code>, không có GC, không có khoá: đó là lý do biến cục bộ rẻ hơn hẳn object trên heap. Đổi lại, frame chỉ sống
            đến khi hàm return.
          </p>
        </>
      ),
      code: codeRef,
      log: log.os('push frame: SP -= size (1 lệnh), lưu địa chỉ trả về'),
    });

  /* ================= Đơn hàng: bình thường / ngoại lệ ================= */
  if (scenario !== 'recursion') {
    const bad = scenario === 'exception';
    intro('Stack: vùng nhớ riêng của mỗi thread', (
      <p>
        Hiện stack đang có frame của thread và framework HTTP (~3 KB). Request <code>POST /orders</code> vừa tới; framework sắp gọi{' '}
        <code>handleOrder</code>. Đơn có 3 món: 2 × 450 000 + 1 × 300 000{bad ? <>, và khách <b>không nhập mã giảm giá</b>.</> : <>, mã giảm giá SALE10 (−10%).</>}
      </p>
    ));
    r.step(
      {
        title: 'Gọi handleOrder: đẩy frame đầu tiên của bạn',
        note: (
          <>
            <p>
              Framework gọi <code>handleOrder(req)</code>. CPU đẩy <b>địa chỉ trả về</b> (chỗ trong framework cần quay lại) rồi nhảy vào hàm; hàm
              lùi SP xuống để dành chỗ cho biến cục bộ. Frame mới nằm trên đỉnh, frame cũ của framework vẫn nằm nguyên bên dưới, chờ.
            </p>
            <p>
              Trên hình stack mọc lên trên, nhưng trong bộ nhớ thật nó lớn dần về phía <b>địa chỉ thấp</b>: SP giảm từ{' '}
              <code>{hex(0x7fffffffe000 - BASE_USED)}</code> xuống <code>{hex(0x7fffffffe000 - BASE_USED - 192)}</code>.
            </p>
          </>
        ),
        code: 'order:@handle',
        log: log.app('→ handleOrder(req)'),
      },
      (s) => {
        push(s, {
          key: 'handle',
          fn: 'handleOrder(req)',
          rows: [
            { k: 'req', v: '→ Request', ref: 'req' },
            { k: 'o', v: '(chưa gán)' },
            { k: 'total', v: '(chưa gán)' },
          ],
          ret: '↩ về framework HTTP',
          size: 192,
        });
        s.heap.push({ id: 'req', text: 'Request (body JSON)', tone: 'net' });
        s.cur = 'handleOrder';
        say(s, '→ handleOrder(req)');
      },
    );
    frameInside('handleOrder', 'order:@handle,@local');
    r.step(
      {
        title: 'Biến cục bộ trên stack, object trên heap',
        note: (
          <>
            <p>
              Body JSON được đọc thành object <code>Order</code>. Bản thân object (danh sách món{bad ? '' : ', voucher'}) nằm trên <b>heap</b> vì nó
              có thể sống lâu hơn hàm này và kích thước chỉ biết lúc chạy. Trong frame chỉ có <b>biến</b> <code>o</code>: một tham chiếu (con trỏ 8
              byte) chỉ tới object.
            </p>
            <p>
              Go quyết định chỗ đặt bằng escape analysis, Rust đặt struct <code>Order</code> ngay trong frame còn mảng món nằm trên heap; nhưng ý chính
              giống nhau ở mọi ngôn ngữ. Bài <a href="#/lesson/memory-leak">Memory leak</a> đi sâu vào heap.
            </p>
          </>
        ),
        code: 'order:@local,@heap',
        log: log.app(`decode body → Order{items: 3${bad ? ', voucher: null' : ', voucher: SALE10'}}`),
      },
      (s) => {
        const top = s.frames[s.frames.length - 1];
        top.rows[1] = { k: 'o', v: '→ Order', ref: 'order', hl: true };
        s.heap.push({ id: 'order', text: 'Order #A17', tone: 'app' });
        s.heap.push({ id: 'items', text: 'items: 3 món', tone: 'app', link: 'order' });
        if (!bad) s.heap.push({ id: 'voucher', text: 'Voucher SALE10 · 10%', tone: 'dns', link: 'order' });
        say(s, '  o = decode(body)');
      },
    );
    r.step(
      {
        title: 'Gọi validate(o): frame thứ hai',
        note: (
          <p>
            Tham số <code>o</code> của <code>validate</code> là <b>bản sao của tham chiếu</b>, không phải bản sao của cả đơn hàng: 8 byte, cùng trỏ
            tới một object <code>Order</code>. Địa chỉ trả về ghi lại "quay về <code>handleOrder</code>, ngay sau lời gọi validate".
          </p>
        ),
        code: 'order:@callValidate,@validate',
        log: log.app('  → validate(o)'),
      },
      (s) => {
        push(s, { key: 'validate', fn: 'validate(o)', rows: [{ k: 'o', v: '→ Order', ref: 'order' }], ret: '↩ về handleOrder, sau validate(o)', size: 64 });
        s.frames[s.frames.length - 2].rows[1].hl = false;
        say(s, '  → validate(o)');
      },
    );
    r.step(
      {
        title: 'validate return: frame bị gỡ',
        note: (
          <>
            <p>
              Giỏ có 3 món nên hợp lệ. <code>validate</code> đặt kết quả vào một thanh ghi (x86-64: <code>RAX</code>), SP tăng lại, CPU nhảy về địa
              chỉ trả về. Frame của validate "biến mất".
            </p>
            <p>
              Thực ra byte cũ vẫn nằm đó, chỉ là phía trên SP nên được coi là trống, lần gọi sau sẽ ghi đè. Đây là lý do trả về con trỏ tới biến
              cục bộ (trong C) là lỗi nghiêm trọng: vùng nhớ đó sắp bị ghi đè.
            </p>
          </>
        ),
        code: 'order:@validate,@callValidate',
        log: log.ok('  ← validate: ok'),
      },
      (s) => {
        pop(s);
        s.rax = 'true (hợp lệ)';
        say(s, '  ← validate: ok', 'ok');
      },
    );
    r.step(
      {
        title: 'Gọi calcTotal(o): dùng lại đúng chỗ validate vừa trả',
        note: (
          <p>
            Frame <code>calcTotal</code> nằm đúng vùng nhớ validate vừa dùng. Stack giống một tờ nháp được dùng đi dùng lại: dữ liệu luôn nóng trong
            cache CPU, không phân mảnh, không cần dọn dẹp.
          </p>
        ),
        code: 'order:@callCalc,@calc,@calcLocal',
        log: log.app('  → calcTotal(o)'),
      },
      (s) => {
        push(s, {
          key: 'calc',
          fn: 'calcTotal(o)',
          rows: [
            { k: 'o', v: '→ Order', ref: 'order' },
            { k: 'total', v: '0' },
          ],
          ret: '↩ về handleOrder, gán vào total',
          size: 96,
        });
        say(s, '  → calcTotal(o)');
      },
    );
    r.step(
      {
        title: 'Vòng lặp cộng dồn: total = 1 200 000',
        note: (
          <p>
            <code>total</code> là biến cục bộ của frame này: 2 × 450 000 + 1 × 300 000 = <b>1 200 000</b>. Compiler tối ưu thường giữ nó luôn trong
            thanh ghi suốt vòng lặp, nhưng về ngữ nghĩa nó thuộc về frame <code>calcTotal</code>: không hàm nào khác thấy hay sửa được.
          </p>
        ),
        code: 'order:@calcLoop',
        log: log.app('    total = 1 200 000'),
      },
      (s) => {
        const top = s.frames[s.frames.length - 1];
        top.rows[1] = { k: 'total', v: '1 200 000', hl: true };
      },
    );
    r.step(
      {
        title: `Gọi applyDiscount(total, ${bad ? 'null' : 'voucher'}): frame thứ ba`,
        note: (
          <p>
            Stack giờ có 5 frame. Mỗi frame đang <b>dở dang</b>: <code>handleOrder</code> chờ <code>calcTotal</code>, <code>calcTotal</code> chờ{' '}
            <code>applyDiscount</code>. {bad ? <>Lưu ý <code>v</code> = <b>null</b>: đơn không có mã giảm giá.</> : <>Tham số <code>v</code> trỏ tới voucher SALE10.</>}
          </p>
        ),
        code: 'order:@callDiscount,@discount',
        log: log.app(`    → applyDiscount(1200000, ${bad ? 'null' : 'SALE10'})`),
      },
      (s) => {
        s.frames[s.frames.length - 1].rows[1].hl = false;
        push(s, {
          key: 'disc',
          fn: 'applyDiscount(total, v)',
          rows: [
            { k: 'total', v: '1 200 000' },
            bad ? { k: 'v', v: 'null', hl: true } : { k: 'v', v: '→ Voucher', ref: 'voucher' },
            { k: 'pct', v: '(chưa gán)' },
          ],
          ret: '↩ về calcTotal, dòng return',
          size: 80,
        });
        say(s, `    → applyDiscount(total, ${bad ? 'null' : 'SALE10'})`);
      },
    );

    if (!bad) {
      r.step(
        {
          title: 'Ảnh chụp stack lúc này chính là stack trace',
          note: (
            <>
              <p>
                Đọc stack từ đỉnh xuống: <code>applyDiscount</code> ← được gọi bởi <code>calcTotal</code> ← bởi <code>handleOrder</code> ← bởi
                framework. Danh sách đó (kèm tên file, số dòng lấy từ địa chỉ trả về) là <b>stack trace</b>.
              </p>
              <p>
                Debugger hiện đúng danh sách này ở ô "Call Stack". Profiler lấy mẫu stack hàng trăm lần mỗi giây để vẽ flame graph (bài{' '}
                <a href="#/lesson/profiling">Profiling</a>). <code>jstack &lt;pid&gt;</code>, <code>kill -QUIT</code> với Java, hay{' '}
                <code>/debug/pprof/goroutine?debug=2</code> với Go in stack của mọi thread đang chạy.
              </p>
            </>
          ),
          code: 'order:@discount',
          log: log.os('jstack: "http-nio-8080-exec-3" at applyDiscount ← calcTotal ← handleOrder'),
        },
        (s) => {
          s.panel = 'trace';
          s.lines = [
            { t: 'stack của thread http-exec-3 (đỉnh ở trên):', tone: 'muted' },
            { t: '  at applyDiscount(total, v)   ← đang chạy', tone: 'app' },
            { t: '  at calcTotal(o)' },
            { t: '  at handleOrder(req)' },
            { t: '  at framework HTTP (~30 dòng)', tone: 'muted' },
            { t: '  at điểm bắt đầu thread', tone: 'muted' },
          ];
        },
      );
      r.step(
        {
          title: 'applyDiscount return 1 080 000',
          note: (
            <p>
              <code>pct</code> = 10, kết quả 1 200 000 × 90 / 100 = <b>1 080 000</b> được đặt vào thanh ghi trả về. Frame bị gỡ: <code>pct</code>{' '}
              không còn tồn tại. CPU nhảy về địa chỉ trả về trong <code>calcTotal</code>.
            </p>
          ),
          code: 'order:@discountRet',
          log: log.ok('    ← applyDiscount: 1 080 000'),
        },
        (s) => {
          s.panel = 'calls';
          s.lines = [
            { t: '→ handleOrder(req)' },
            { t: '  o = decode(body)' },
            { t: '  → validate(o)' },
            { t: '  ← validate: ok', tone: 'ok' },
            { t: '  → calcTotal(o)' },
            { t: '    → applyDiscount(total, SALE10)' },
          ];
          s.frames[s.frames.length - 1].rows[2] = { k: 'pct', v: '10', hl: true };
          pop(s);
          s.rax = '1 080 000';
          say(s, '    ← applyDiscount: 1 080 000', 'ok');
        },
      );
      r.step(
        {
          title: 'calcTotal return: giá trị đi xuống từng tầng',
          note: (
            <p>
              <code>calcTotal</code> trả luôn giá trị nhận được. Frame gỡ, biến <code>total</code> = 1 200 000 của nó cũng mất. Trong{' '}
              <code>handleOrder</code>, kết quả được gán vào biến <code>total</code> của frame đó: hai biến cùng tên nhưng ở hai frame khác nhau, không
              liên quan gì đến nhau.
            </p>
          ),
          code: 'order:@callDiscount,@callCalc',
          log: log.ok('  ← calcTotal: 1 080 000'),
        },
        (s) => {
          pop(s);
          const top = s.frames[s.frames.length - 1];
          top.rows[2] = { k: 'total', v: '1 080 000', hl: true };
          say(s, '  ← calcTotal: 1 080 000', 'ok');
        },
      );
      r.step(
        {
          title: 'handleOrder trả response, stack về như cũ',
          note: (
            <p>
              Response <code>{'{"total":1080000}'}</code> được ghi ra, <code>handleOrder</code> return, framework tiếp tục từ địa chỉ trả về. Stack
              trở lại đúng ~3 KB như trước request: không rò rỉ, không cần ai dọn. Thread sẵn sàng nhận request tiếp theo.
            </p>
          ),
          code: 'order:@respond',
          log: log.ok('← handleOrder: 200 {"total":1080000}'),
        },
        (s) => {
          pop(s);
          s.rax = '200 OK';
          s.cur = 'framework HTTP';
          say(s, '← handleOrder: 200 OK', 'ok');
        },
      );
      r.step({
        title: 'Vì sao stack nhanh, và vì sao nó có giới hạn',
        note: (
          <>
            <p>
              Gọi hàm và return luôn đúng thứ tự LIFO, nên chỉ cần một con trỏ SP: cấp phát và giải phóng đều là một phép cộng/trừ, vùng nhớ luôn
              nóng trong cache. Heap thì phải tìm chỗ trống, chống phân mảnh, và cần GC hoặc <code>free</code>.
            </p>
            <p>
              Cái giá: stack phải được <b>đặt trước kích thước</b> khi tạo thread ({STACK[stack].label}), và mọi frame phải vừa trong đó. Mảng 10 MB
              khai báo cục bộ, hay đệ quy quá sâu, sẽ vượt giới hạn. Thử kịch bản "đệ quy sâu" trong Inputs.
            </p>
          </>
        ),
        code: 'order:@handle,@calc,@discount',
        log: log.os(`stack used: ${fmtB(BASE_USED)} / ${stack === 'go' ? '1 GB (tối đa)' : fmtB(st.cap)}`),
      });
      r.step({
        title: 'Request thật sâu hơn nhiều',
        note: (
          <>
            <p>
              Trong app Spring Boot, giữa Tomcat và controller của bạn có filter, interceptor, proxy AOP, transaction... nên một request thường sâu{' '}
              <b>80–150 frame</b>. Đó là lý do stack trace Java dài cả trăm dòng mà code của bạn chỉ chiếm vài dòng. Express, ASP.NET Core cũng có
              chuỗi middleware tương tự, chỉ ngắn hơn.
            </p>
            <p>Dù vậy, một request bình thường chỉ dùng vài chục KB stack: còn rất xa giới hạn 1 MB.</p>
          </>
        ),
        code: 'order:@handle',
        log: log.os('Spring Boot: ~100 frame từ Thread.run tới controller'),
      });
    } else {
      r.step(
        {
          title: 'v là null: lỗi bị ném ra ở đỉnh stack',
          note: (
            <>
              <p>
                <code>v.percent</code> với <code>v</code> = null: Java ném <code>NullPointerException</code>, Node ném{' '}
                <code>TypeError: Cannot read properties of undefined</code>, C# <code>NullReferenceException</code>, Go <code>panic: invalid memory
                address or nil pointer dereference</code>, Rust panic ở <code>unwrap()</code>.
              </p>
              <p>
                Ngay khi tạo lỗi, runtime <b>chụp lại stack lúc đó</b>: duyệt từ đỉnh xuống, ghi tên hàm + file + số dòng của từng frame. Đó là
                stack trace bạn sẽ thấy trong log.
              </p>
            </>
          ),
          code: 'order:@throw',
          log: log.warn('NullPointerException: Cannot invoke "Voucher.percent()" because "v" is null'),
        },
        (s) => {
          const top = s.frames[s.frames.length - 1];
          top.mark = 'throw';
          top.rows[1] = { k: 'v', v: 'null  ← đọc v.percent', hl: true };
          s.panel = 'trace';
          s.lines = [
            { t: '✗ lỗi: v là null, không đọc được v.percent', tone: 'danger' },
            { t: '  at applyDiscount(total, v)   ← lỗi xảy ra ở đây', tone: 'danger' },
            { t: '  at calcTotal(o)' },
            { t: '  at handleOrder(req)' },
            { t: '  at framework HTTP (~30 dòng)', tone: 'muted' },
            { t: '  at điểm bắt đầu thread', tone: 'muted' },
          ];
        },
      );
      r.step(
        {
          title: 'Unwind: applyDiscount không bắt lỗi, frame bị gỡ',
          note: (
            <p>
              Runtime tìm khối <code>catch</code> (hoặc <code>defer</code>/<code>recover</code> trong Go) trong hàm hiện tại. Không có, nên frame{' '}
              <code>applyDiscount</code> bị gỡ, giống return nhưng <b>không có giá trị trả về</b>. Quá trình gỡ dần từng frame để tìm chỗ xử lý gọi
              là <b>stack unwinding</b>. Trong lúc gỡ, các khối <code>finally</code>, <code>using</code>, <code>defer</code>, destructor (Rust{' '}
              <code>Drop</code>) vẫn được chạy.
            </p>
          ),
          code: 'order:@discount',
          log: log.warn('  unwind applyDiscount: không có catch'),
        },
        (s) => {
          s.frames[s.frames.length - 1].mark = 'unwind';
          pop(s);
          s.frames[s.frames.length - 1].mark = 'unwind';
          s.rax = '(không có)';
        },
      );
      r.step(
        {
          title: 'Unwind: calcTotal cũng không bắt, total mất',
          note: (
            <p>
              <code>calcTotal</code> không có <code>try/catch</code>: frame bị gỡ, <code>total</code> = 1 200 000 mất theo. Đây là lý do{' '}
              <b>không nên bắt lỗi ở mọi tầng</b>: chỉ bắt ở nơi thật sự xử lý được (trả 400, thử lại, dùng giá trị mặc định có ý nghĩa).
            </p>
          ),
          code: 'order:@calc,@callDiscount',
          log: log.warn('  unwind calcTotal: không có catch'),
        },
        (s) => {
          pop(s);
          s.frames[s.frames.length - 1].mark = 'unwind';
        },
      );
      r.step(
        {
          title: 'Unwind: handleOrder cũng không bắt',
          note: (
            <p>
              Lỗi lọt qua cả handler. Biến <code>o</code> mất, nhưng object <code>Order</code> trên heap vẫn còn đó cho tới khi GC thấy không ai trỏ
              tới nó nữa. Stack chỉ còn frame của framework.
            </p>
          ),
          code: 'order:@handle,@callCalc',
          log: log.warn('  unwind handleOrder: không có catch'),
        },
        (s) => {
          pop(s);
          const fw = s.frames[s.frames.length - 1];
          fw.mark = 'active';
          s.cur = 'framework HTTP (bắt lỗi)';
        },
      );
      r.step(
        {
          title: 'Framework bắt lỗi: 500 và ghi stack trace vào log',
          note: (
            <>
              <p>
                Framework luôn bọc lời gọi handler trong một khối bắt lỗi: Spring trả <b>500</b> và log stack trace; Express chuyển lỗi tới error
                handler (mặc định trả 500); ASP.NET Core trả 500 qua exception middleware. Go <code>net/http</code> có <code>recover</code> riêng
                cho mỗi kết nối: nó log <code>http: panic serving …</code> kèm stack của goroutine rồi <b>đóng kết nối</b> (client nhận lỗi mạng, không
                phải 500). Rust/axum: panic làm hỏng task đó, cần <code>CatchPanicLayer</code> để trả 500.
              </p>
              <p>Process vẫn sống, thread quay lại phục vụ request khác. Chỉ request này hỏng.</p>
            </>
          ),
          code: 'order:@throw',
          log: [log.warn('ERROR o.a.c.c.C.[dispatcherServlet] Servlet.service() threw exception'), log.app('POST /orders → 500 (12 ms)')],
        },
        (s) => {
          s.rax = '500';
          s.frames[s.frames.length - 1].mark = undefined;
        },
      );
      r.step(
        {
          title: 'Đọc stack trace: trên cùng là nơi lỗi, dưới là ai gọi',
          note: (
            <>
              <p>
                Dòng đầu: <b>loại lỗi + thông điệp</b>. Dòng <code>at</code> đầu tiên: <b>nơi lỗi xảy ra</b> (<code>applyDiscount</code>, kèm file:dòng).
                Các dòng dưới: <b>ai đã gọi</b>, theo thứ tự ngược. Cách đọc nhanh: tìm dòng đầu tiên thuộc package của bạn, bỏ qua các dòng của
                framework.
              </p>
              <p>
                Java có thêm phần <code>Caused by:</code> khi lỗi bị bọc trong lỗi khác: lỗi gốc nằm ở phần <code>Caused by</code> <b>cuối cùng</b>.
                Go in <code>goroutine 42 [running]:</code> rồi từng cặp dòng "hàm(tham số)" và "file:dòng +offset".
              </p>
            </>
          ),
          code: 'order:@throw,@callDiscount,@callCalc',
          log: log.os('at com.shop.OrderController.applyDiscount(OrderController.java:20)'),
        },
        (s) => {
          s.lines[1] = { t: '  at applyDiscount(total, v)   ← 1. lỗi ở đây', tone: 'danger' };
          s.lines[2] = { t: '  at calcTotal(o)              ← 2. ai truyền v?', tone: 'app' };
          s.lines[3] = { t: '  at handleOrder(req)          ← 3. dữ liệu từ đâu?', tone: 'app' };
        },
      );
      r.step(
        {
          title: 'Sửa đúng chỗ, không chỉ chỗ nổ',
          note: (
            <>
              <p>
                Nơi lỗi xảy ra chưa chắc là nơi có lỗi. Đi xuống stack trace: <code>calcTotal</code> truyền <code>o.voucher</code> mà không kiểm tra;
                gốc là <b>voucher là tuỳ chọn</b> nhưng <code>applyDiscount</code> lại giả định luôn có. Sửa: <code>applyDiscount</code> nhận voucher
                có thể null và trả nguyên <code>total</code> khi không có mã (Java <code>Optional</code>, Kotlin/C# kiểu nullable, Rust{' '}
                <code>Option</code> buộc xử lý).
              </p>
              <p>
                Cách sửa sai hay gặp: bọc <code>try/catch</code> rỗng quanh <code>calcTotal</code>. Lỗi biến mất khỏi log nhưng khách bị tính tiền sai
                hoặc đơn hàng bị kẹt, khó tìm gấp bội.
              </p>
            </>
          ),
          code: 'order:@discount,@throw',
          log: log.ok('fix: v == null → return total'),
        },
        () => {},
      );
      r.step({
        title: 'Chi phí của stack trace',
        note: (
          <>
            <p>
              Chụp stack trace tốn công: duyệt 100+ frame, tra bảng số dòng. Một exception Java có thể tốn vài µs tới hàng chục µs. Ném exception
              cho luồng nghiệp vụ bình thường (vd "không tìm thấy" xảy ra hàng nghìn lần/giây) làm tốn CPU đáng kể.
            </p>
            <p>
              Bẫy production: HotSpot có <code>-XX:+OmitStackTraceInFastThrow</code> (bật mặc định). Khi cùng một NPE bị ném lặp lại nhiều lần ở code đã
              JIT, JVM tái dùng một exception <b>không có stack trace</b>: log chỉ còn <code>java.lang.NullPointerException</code> trơn. Gặp vậy thì
              tìm lần xuất hiện <i>đầu tiên</i> trong log, hoặc tắt cờ đó.
            </p>
          </>
        ),
        code: 'order:@throw',
        log: log.warn('java.lang.NullPointerException  (không có dòng at nào)'),
      });
    }

    /* Kết thúc chung cho đơn hàng */
    r.step(
      {
        title: 'Stack đã sạch, heap thì chưa',
        note: (
          <>
            <p>
              Mọi frame của request đã bị gỡ, nên mọi biến cục bộ đã "biến mất" mà không tốn gì. Các object trên heap (Request, Order, items
              {bad ? '' : ', Voucher'}) vẫn còn đó nhưng <b>không ai trỏ tới</b>: chúng là rác, chờ GC thu hồi (Go, Java, C#, Node) hoặc đã được giải
              phóng khi biến sở hữu ra khỏi scope (Rust).
            </p>
            <p>
              Nếu lỡ cất tham chiếu vào một biến toàn cục hay cache, object sẽ không bao giờ thành rác: đó là memory leak. Xem bài{' '}
              <a href="#/lesson/memory-leak">Memory leak</a> và <a href="#/lesson/garbage-collection">Garbage collection</a>.
            </p>
          </>
        ),
        code: 'order:@local,@heap',
        log: log.os('heap: 3–4 object không còn tham chiếu → chờ GC'),
      },
      (s) => {
        s.heap.forEach((h) => (h.dead = true));
        s.frames.forEach((f) => (f.mark = undefined));
      },
    );
  } else {
    /* ================= Đệ quy: đường dẫn danh mục ================= */
    const chain =
      depth === 'shallow'
        ? ['Ốp lưng', 'Phụ kiện', 'Điện thoại', 'Điện tử']
        : depth === 'deep'
          ? ['#20000', '#19999', '#19998']
          : ['Ốp lưng', 'Phụ kiện', 'Ốp lưng'];
    const total = depth === 'shallow' ? 4 : depth === 'deep' ? 20000 : Infinity;
    /** Go: stack gấp đôi mỗi lần lớn; 512 MB → 1 GB vượt giới hạn 1 000 000 000 byte nên thực tế dừng ở 512 MB. */
    const effCap = stack === 'go' ? 512 * MB : st.cap;
    const maxFrames = Math.floor((effCap - BASE_USED - 128) / PATH_FRAME);
    const overflow = total > maxFrames;
    const catId = (name: string, i: number) => (depth === 'deep' ? (i === 0 ? 'leaf' : 'mid') : name === 'Ốp lưng' ? 'c0' : name === 'Phụ kiện' ? 'c1' : name === 'Điện thoại' ? 'c2' : 'c3');
    const pathFrame = (i: number, name: string): Fr => ({
      key: `p${i}`,
      fn: `path(c = ${name})`,
      rows: [
        { k: 'c', v: `→ ${name}`, ref: catId(name, i) },
        { k: 'đang chờ', v: 'path(c.parent)' },
      ],
      ret: i === 0 ? '↩ về handlePath' : '↩ về path(), chỗ nối " > "',
      size: PATH_FRAME,
    });

    intro(`Stack của ${st.name}: ${capText(BASE_USED)}`, (
      <p>
        Request <code>GET /categories/{depth === 'deep' ? '20000' : '17'}/path</code> cần trả về đường dẫn danh mục kiểu{' '}
        <code>Điện tử &gt; Điện thoại &gt; Ốp lưng</code>. Cách viết tự nhiên nhất là <b>đệ quy</b>: đường dẫn của một danh mục = đường dẫn của cha
        nó + tên nó. Dữ liệu lần này:{' '}
        {depth === 'shallow' ? (
          <b>cây bình thường, sâu 4 tầng.</b>
        ) : depth === 'deep' ? (
          <b>một script import lỗi đã tạo chuỗi 20 000 danh mục, cái sau là con cái trước.</b>
        ) : (
          <b>
            ai đó "chuyển" Phụ kiện vào trong Ốp lưng, trong khi Ốp lưng vốn là con của Phụ kiện: hai danh mục là cha của nhau (vòng lặp).
          </b>
        )}
      </p>
    ));
    r.step(
      {
        title: 'Gọi handlePath: đẩy frame của handler',
        note: (
          <p>
            Framework gọi <code>handlePath</code>. Frame của nó giữ tham số <code>id</code> và biến <code>c</code>. Mọi thứ y hệt một lời gọi hàm thông
            thường.
          </p>
        ),
        code: 'category:@handlePath',
        log: log.app('→ handlePath(id)'),
      },
      (s) => {
        push(s, {
          key: 'hp',
          fn: 'handlePath(id)',
          rows: [
            { k: 'id', v: depth === 'deep' ? '20000' : '17' },
            { k: 'c', v: '(chưa gán)' },
          ],
          ret: '↩ về framework HTTP',
          size: 128,
        });
        say(s, '→ handlePath(id)');
      },
    );
    frameInside('handlePath', 'category:@handlePath');
    r.step(
      {
        title: 'Danh mục nằm trên heap, nối với nhau qua parent',
        note: (
          <p>
            Cây danh mục đã được nạp vào RAM (heap). Mỗi <code>Category</code> có con trỏ <code>parent</code>.{' '}
            {depth === 'cycle' ? (
              <>
                Ở đây <code>Ốp lưng.parent = Phụ kiện</code> và <code>Phụ kiện.parent = Ốp lưng</code>: đi theo parent sẽ <b>không bao giờ</b> tới
                gốc.
              </>
            ) : depth === 'deep' ? (
              <>Đi từ #20000 theo parent phải qua 20 000 bước mới tới gốc #1.</>
            ) : (
              <>Đi từ Ốp lưng theo parent: Phụ kiện → Điện thoại → Điện tử (gốc, parent = null).</>
            )}
          </p>
        ),
        code: 'category:@find',
        log: log.app(`  c = repo.find(${depth === 'deep' ? '20000' : '17'})`),
      },
      (s) => {
        if (depth === 'shallow') {
          s.heap.push({ id: 'c0', text: 'Ốp lưng', tone: 'app', link: 'c1' });
          s.heap.push({ id: 'c1', text: 'Phụ kiện', tone: 'app', link: 'c2' });
          s.heap.push({ id: 'c2', text: 'Điện thoại', tone: 'app', link: 'c3' });
          s.heap.push({ id: 'c3', text: 'Điện tử (gốc)', tone: 'ok' });
        } else if (depth === 'deep') {
          s.heap.push({ id: 'leaf', text: 'Category #20000', tone: 'app', link: 'mid' });
          s.heap.push({ id: 'mid', text: '… 19 998 danh mục …', tone: 'app', link: 'root' });
          s.heap.push({ id: 'root', text: 'Category #1 (gốc)', tone: 'ok' });
        } else {
          s.heap.push({ id: 'c0', text: 'Ốp lưng', tone: 'danger', link: 'c1' });
          s.heap.push({ id: 'c1', text: 'Phụ kiện', tone: 'danger', link: 'c0' });
        }
        const top = s.frames[s.frames.length - 1];
        top.rows[1] = { k: 'c', v: `→ ${chain[0]}`, ref: catId(chain[0], 0), hl: true };
        say(s, '  c = repo.find(id)');
      },
    );

    const need = depth === 'shallow' ? 4 * PATH_FRAME : depth === 'deep' ? 20000 * PATH_FRAME : Infinity;
    r.step(
      {
        title: `Ước lượng trước: cần ${Number.isFinite(need) ? fmtB(need) : 'vô hạn'}, có chỗ cho ~${fmtN(maxFrames)} frame`,
        note: (
          <>
            <p>
              Giả sử mỗi frame <code>path</code> tốn khoảng {PATH_FRAME} byte (tham số, địa chỉ trả về, thanh ghi lưu tạm, chỗ cho chuỗi tạm). Cần:{' '}
              {depth === 'shallow' ? (
                <>4 tầng × {PATH_FRAME} B = <b>512 B</b>.</>
              ) : depth === 'deep' ? (
                <>20 000 tầng × {PATH_FRAME} B ≈ <b>2,4 MB</b>.</>
              ) : (
                <><b>vô hạn</b>: vòng lặp cha ↔ con không bao giờ tới gốc.</>
              )}
            </p>
            <p>
              Có: {stack === 'go' ? (
                <>goroutine lớn dần tới 512 MB (lần gấp đôi tiếp theo vượt giới hạn 1 GB)</>
              ) : (
                <>{fmtB(st.cap)}</>
              )}{' '}
              trừ ~3 KB framework → khoảng <b>{fmtN(maxFrames)} frame</b>.{' '}
              {overflow ? <b>Không đủ: sẽ tràn stack.</b> : <>Đủ{depth === 'deep' ? ', nhưng phải xem kỹ cái giá' : ' thừa'}.</>} Phép nhân đơn giản
              này nên làm mỗi khi viết đệ quy theo dữ liệu.
            </p>
          </>
        ),
        code: 'category:@fn,@recurse',
        log: log.os(`need ≈ ${Number.isFinite(need) ? fmtB(need) : '∞'} · max ≈ ${fmtN(maxFrames)} frame`),
      },
      () => {},
    );

    // 3 lần gọi đầu, đi chậm
    chain.slice(0, 3).forEach((name, i) => {
      r.step(
        {
          title: `path(c = ${name}): frame đệ quy #${i + 1}`,
          note:
            i === 0 ? (
              <>
                <p>
                  <code>{name}</code> có cha, nên chưa phải điểm dừng: hàm gọi <code>path(c.parent)</code>, tức là <b>gọi chính nó</b>. Mỗi lần gọi có{' '}
                  <b>frame riêng</b> với biến <code>c</code> riêng: không có chuyện lần gọi sau ghi đè <code>c</code> của lần gọi trước.
                </p>
                <p>Frame này chưa xong: nó còn phải chờ kết quả của lời gọi con rồi mới nối thêm <code>" &gt; {name}"</code>.</p>
              </>
            ) : i === 1 ? (
              <p>
                Thêm một frame, thêm {PATH_FRAME} byte. Frame #1 vẫn nằm bên dưới, đang dở dang ở đúng dòng <code>path(c.parent) + …</code>. Đệ quy
                không phải phép màu: nó chỉ là nhiều frame của cùng một hàm chồng lên nhau.
              </p>
            ) : depth === 'cycle' ? (
              <p>
                Để ý: <code>c</code> lại là <b>Ốp lưng</b>, giống frame #1. Hàm không nhớ mình đã đi qua đâu, nên nó sẽ đi vòng Ốp lưng → Phụ kiện →
                Ốp lưng mãi mãi. Không bao giờ chạm điểm dừng.
              </p>
            ) : (
              <p>
                Frame #3. Mỗi frame có <code>c</code> riêng: {chain.slice(0, 3).join(', ')}. {depth === 'shallow' ? 'Còn một tầng nữa là tới gốc.' : 'Còn 19 997 tầng nữa.'}
              </p>
            ),
          code: i === 0 ? 'category:@callPath,@fn' : 'category:@recurse,@fn',
          log: log.app(`${'  '.repeat(Math.min(i + 1, 4))}→ path(${name})`),
        },
        (s) => {
          const top = s.frames[s.frames.length - 1];
          if (top.rows[1]) top.rows[1].hl = false;
          push(s, pathFrame(i, name));
          say(s, `${'  '.repeat(Math.min(i + 1, 4))}→ path(${name})`);
        },
      );
    });

    let savedLines: S['lines'] = [];
    r.step(
      {
        title: 'Ảnh chụp stack lúc này: cùng một hàm, nhiều frame',
        note: (
          <>
            <p>
              Nếu có lỗi xảy ra đúng lúc này, stack trace sẽ liệt kê <code>path</code> ba lần, mỗi dòng một frame, đỉnh ở trên. Với đệ quy, stack
              trace là danh sách các lần gọi lồng nhau của cùng một hàm, kèm cùng một số dòng.
            </p>
            <p>
              Nhớ hình dạng này: khi một dòng lặp lại hàng trăm lần trong log, gần như chắc chắn là đệ quy không dừng hoặc quá sâu.
            </p>
          </>
        ),
        code: 'category:@recurse',
        log: log.os('stack: path ← path ← path ← handlePath ← framework'),
      },
      (s) => {
        savedLines = s.lines.slice();
        s.panel = 'trace';
        s.lines = [
          { t: 'stack lúc này (đỉnh ở trên):', tone: 'muted' },
          { t: `  at path(c = ${chain[2]})   ← đang chạy`, tone: 'app' },
          { t: `  at path(c = ${chain[1]})` },
          { t: `  at path(c = ${chain[0]})` },
          { t: '  at handlePath(id)' },
          { t: '  at framework HTTP (~30 dòng)', tone: 'muted' },
        ];
      },
    );
    const restore = (s: S) => {
      s.panel = 'calls';
      s.lines = savedLines.slice();
    };

    if (depth === 'shallow') {
      r.step(
        {
          title: 'path(c = Điện tử): điểm dừng, trả về "Điện tử"',
          note: (
            <>
              <p>
                <code>Điện tử</code> không có cha: <b>base case</b>. Hàm return ngay <code>"Điện tử"</code> mà không gọi tiếp. Mọi hàm đệ quy đúng
                đều cần điểm dừng chắc chắn đạt được; thiếu nó, hoặc dữ liệu làm nó không bao giờ tới, là stack overflow.
              </p>
              <p>Stack đang sâu nhất: 7 frame. Từ giờ các frame lần lượt được gỡ, mang kết quả đi xuống.</p>
            </>
          ),
          code: 'category:@base',
          log: log.ok('        path(Điện tử) = "Điện tử"  (base case)'),
        },
        (s) => {
          restore(s);
          push(s, {
            key: 'p3',
            fn: 'path(c = Điện tử)',
            rows: [
              { k: 'c', v: '→ Điện tử', ref: 'c3' },
              { k: 'parent', v: 'null → dừng', hl: true },
            ],
            ret: '↩ về path(), chỗ nối " > "',
            size: PATH_FRAME,
          });
          s.rax = '"Điện tử"';
          say(s, '        → path(Điện tử) = "Điện tử"', 'ok');
        },
      );
      const results = ['Điện tử > Điện thoại', 'Điện tử > Điện thoại > Phụ kiện', 'Điện tử > Điện thoại > Phụ kiện > Ốp lưng'];
      results.forEach((res, j) => {
        const fi = 2 - j; // frame path #3, #2, #1
        r.step(
          {
            title: `Gỡ frame, path(${chain[fi]}) nối thành "${res.length > 28 ? '…' + res.slice(-24) : res}"`,
            note:
              j === 0 ? (
                <p>
                  Frame trên cùng bị gỡ. Frame <code>path({chain[fi]})</code> nhận <code>"Điện tử"</code> qua thanh ghi trả về, chạy nốt phần còn dở:
                  nối <code>" &gt; {chain[fi]}"</code>, rồi tự return. Đây là pha <b>"đi về"</b> của đệ quy: công việc thật (nối chuỗi) xảy ra lúc gỡ
                  frame, theo thứ tự ngược với lúc gọi.
                </p>
              ) : j === 1 ? (
                <p>
                  Tiếp tục gỡ: <code>path({chain[fi]})</code> nhận <code>"{results[0]}"</code> và nối thêm. Mỗi frame chỉ biết một tầng, kết quả cuối
                  được ghép dần qua từng lần return.
                </p>
              ) : (
                <p>
                  Frame đệ quy đầu tiên (<code>path(Ốp lưng)</code>) hoàn tất và return về <code>handlePath</code>: <code>"{res}"</code>.
                </p>
              ),
            code: 'category:@recurse',
            log: log.ok(`${'  '.repeat(fi + 1)}← path(${chain[fi]}) = "${res}"`),
          },
          (s) => {
            pop(s);
            const top = s.frames[s.frames.length - 1];
            top.rows[1] = { k: 'trả về', v: res.length > 30 ? '"…' + res.slice(-26) + '"' : `"${res}"`, hl: true };
            s.rax = `"${res.length > 18 ? '…' + res.slice(-16) : res}"`;
            say(s, `${'  '.repeat(fi + 1)}← "${res.length > 30 ? '…' + res.slice(-28) : res}"`, 'ok');
          },
        );
      });
      r.step(
        {
          title: 'handlePath trả response, stack về như cũ',
          note: (
            <p>
              Frame <code>path(Ốp lưng)</code> bị gỡ, <code>handlePath</code> ghi response rồi cũng return. Tổng cộng 4 frame đệ quy × {PATH_FRAME} B ={' '}
              {4 * PATH_FRAME} B: không đáng kể so với {stack === 'go' ? '1 GB tối đa' : fmtB(st.cap)}.
            </p>
          ),
          code: 'category:@callPath',
          log: log.ok('← handlePath: 200 "Điện tử > Điện thoại > Phụ kiện > Ốp lưng"'),
        },
        (s) => {
          pop(s);
          pop(s);
          s.rax = '200 OK';
          s.cur = 'framework HTTP';
          say(s, '← handlePath: 200 OK', 'ok');
        },
      );
      r.step({
        title: `Giới hạn: tối đa khoảng ${fmtN(maxFrames)} tầng`,
        note: (
          <>
            <p>
              Giả sử mỗi frame <code>path</code> ~{PATH_FRAME} byte. {stack === 'go' ? 'Goroutine' : 'Stack'} {stack === 'go' ? 'tối đa 1 GB' : fmtB(st.cap)}{' '}
              trừ phần framework đang dùng → chứa được khoảng <b>{fmtN(maxFrames)} frame</b>. Cây danh mục thật sâu 4–6 tầng nên thừa sức.
            </p>
            <p>
              Nhưng độ sâu đệ quy ở đây do <b>dữ liệu</b> quyết định, không do code. Dữ liệu lỗi hoặc dữ liệu từ người dùng (JSON lồng 100 000 tầng gửi
              lên API) có thể đẩy độ sâu vượt giới hạn. Thử "Độ sâu dữ liệu" = 20 000 hoặc vòng lặp trong Inputs.
            </p>
          </>
        ),
        code: 'category:@recurse',
        log: log.os(`max depth ≈ ${fmtN(maxFrames)} frame × ${PATH_FRAME} B`),
      });
    } else {
      // Sâu hoặc vòng lặp: nhảy cóc
      const reach = overflow ? maxFrames : total;
      const mid = Math.round(reach / 2);
      const midUsed = BASE_USED + 128 + mid * PATH_FRAME;
      const nameAt = (k: number) => (depth === 'deep' ? `#${20001 - k}` : k % 2 === 1 ? 'Ốp lưng' : 'Phụ kiện');
      r.step(
        {
          title: `… frame #${fmtN(mid)}: đã dùng ${fmtB(midUsed)}`,
          note: (
            <>
              <p>
                Mô phỏng tua nhanh: {fmtN(mid)} frame <code>path</code> đã chồng lên nhau, mỗi frame {PATH_FRAME} B, tổng {fmtB(midUsed)}.
                {stack === 'go' ? (
                  <>
                    {' '}
                    Goroutine bắt đầu chỉ 2 KB; mỗi lần sắp hết chỗ, runtime Go (<code>morestack</code>) cấp vùng mới <b>gấp đôi</b>, <b>chép</b> toàn bộ
                    stack sang và sửa mọi con trỏ trỏ vào stack. Tới giờ đã chép {Math.round(Math.log2(goCap(midUsed) / (2 * KB)))} lần, stack hiện{' '}
                    {fmtB(goCap(midUsed))}.
                  </>
                ) : (
                  <>
                    {' '}
                    Stack thread được hệ điều hành dành sẵn {fmtB(st.cap)} địa chỉ ảo; trang RAM thật chỉ được cấp khi frame chạm tới (page fault), xem bài{' '}
                    <a href="#/lesson/virtual-memory">Bộ nhớ ảo</a>.
                  </>
                )}
              </p>
              {depth === 'cycle' && <p>Mọi frame chỉ xen kẽ giữa Ốp lưng và Phụ kiện: không frame nào tiến gần gốc hơn.</p>}
            </>
          ),
          code: 'category:@recurse',
          log: log.os(`depth=${fmtN(mid)} stack=${fmtB(midUsed)}${stack === 'go' ? ` (goroutine stack ${fmtB(goCap(midUsed))})` : ''}`),
        },
        (s) => {
          restore(s);
          s.frames.forEach((f) => (f.mark = undefined));
          s.gapAt = s.frames.length;
          s.gap = mid - 3 - 1;
          s.frames.push({ ...pathFrame(mid - 1, nameAt(mid)), mark: 'active' });
          s.depth = 3 + mid;
          s.used = midUsed;
          s.cur = `path(${nameAt(mid)})`;
          say(s, `  … ${fmtN(mid)} frame path() …`, 'muted');
        },
      );

      if (!overflow) {
        r.step(
          {
            title: `Frame #20 000: tới gốc, đã dùng ${fmtB(BASE_USED + 128 + 20000 * PATH_FRAME)}`,
            note: (
              <p>
                Danh mục #1 không có cha: điểm dừng. Stack đang sâu 20 003 frame, {fmtB(BASE_USED + 128 + 20000 * PATH_FRAME)}.{' '}
                {stack === 'go' ? (
                  <>Goroutine đã tự lớn tới {fmtB(goCap(BASE_USED + 128 + 20000 * PATH_FRAME))}: an toàn, nhưng tốn ~11 lần chép stack và vài MB RAM cho một request.</>
                ) : (
                  <>
                    Vừa đủ trong 8 MB. Nhưng nếu cùng code chạy trên thread worker của tokio (mặc định 2 MB) hay thread Java (1 MB) thì đã sập. An toàn ở
                    đây là may mắn, không phải thiết kế.
                  </>
                )}
              </p>
            ),
            code: 'category:@base',
            log: log.ok('path(#1) = "#1" (base case) · depth=20 000'),
          },
          (s) => {
            s.frames[s.frames.length - 1].mark = undefined;
            s.gap = 20000 - 3 - 1;
            s.frames.push({
              key: 'pl',
              fn: 'path(c = #1)',
              rows: [
                { k: 'c', v: '→ #1 (gốc)', ref: 'root' },
                { k: 'parent', v: 'null → dừng', hl: true },
              ],
              ret: '↩ về path(), chỗ nối " > "',
              size: PATH_FRAME,
              mark: 'active',
            });
            s.frames.splice(s.frames.length - 2, 1);
            s.depth = 3 + 20000;
            s.used = BASE_USED + 128 + 20000 * PATH_FRAME;
            s.rax = '"#1"';
            s.cur = 'path(#1)';
            say(s, '  path(#1) = "#1" (base case)', 'ok');
          },
        );
        r.step(
          {
            title: 'Gỡ dần 20 000 frame, chuỗi kết quả dài ra',
            note: (
              <p>
                20 000 lần return, mỗi lần nối thêm <code>" &gt; #k"</code> vào chuỗi nhận được từ tầng trên. Giữa chừng stack vẫn sâu hàng nghìn
                frame; frame nào được gỡ thì phần stack đó lập tức trống, không cần dọn.
              </p>
            ),
            code: 'category:@recurse',
            log: log.app('  ← path(#2) … ← path(#10000) …'),
          },
          (s) => {
            s.frames = s.frames.filter((f) => f.base || ['hp', 'p0', 'p1', 'p2'].includes(f.key));
            s.frames.push({
              key: 'pmid',
              fn: 'path(c = #10000)',
              rows: [
                { k: 'c', v: '→ #10000', ref: 'mid' },
                { k: 'trả về', v: '"#1 > #2 > … > #10000"', hl: true },
              ],
              ret: '↩ về path(), chỗ nối " > "',
              size: PATH_FRAME,
              mark: 'active',
            });
            s.gap = 10000 - 4;
            s.depth = 3 + 10000;
            s.used = BASE_USED + 128 + 10000 * PATH_FRAME;
            s.rax = '"#1 > … > #9999"';
            s.cur = 'path(#10000)';
            say(s, '  ← path(#9999) … đang gỡ', 'muted');
          },
        );
        r.step(
          {
            title: 'Trả response: được, nhưng chậm và tốn',
            note: (
              <p>
                Chuỗi kết quả ~170 KB. Mỗi lần nối tạo một chuỗi mới, nên tổng số byte bị chép là O(n²): cỡ 1–2 GB cho một request, hàng trăm ms CPU.
                Stack trở lại ~3 KB.{' '}
                {stack === 'go'
                  ? 'Go sẽ thu nhỏ stack goroutine ở lần GC sau (khi nó chỉ dùng dưới 1/4).'
                  : 'Các trang RAM stack đã chạm tới vẫn thuộc tiến trình cho tới khi thread kết thúc.'}
              </p>
            ),
            code: 'category:@callPath',
            log: log.ok('← handlePath: 200 (170 KB, 380 ms)'),
          },
          (s) => {
            s.frames = s.frames.filter((f) => f.base);
            s.gap = 0;
            s.depth = 2;
            s.used = BASE_USED;
            s.rax = '200 OK';
            s.cur = 'framework HTTP';
            say(s, '← handlePath: 200 OK (chậm)', 'ok');
          },
        );
        r.step({
          title: 'Chạy được hôm nay, sập ngày mai',
          note: (
            <p>
              Lần này không sập vì {stack === 'go' ? 'goroutine tự lớn được' : 'stack 8 MB'}. Nhưng độ sâu do dữ liệu quyết định: thêm vài chục nghìn
              danh mục nữa, hoặc chuyển service sang runtime có stack nhỏ hơn, là sập. Thử "Kích thước stack" = Thread Java 1 MB để thấy cùng dữ liệu này
              gây StackOverflowError.
            </p>
          ),
          code: 'category:@recurse',
          log: log.warn(`margin: ${fmtN(maxFrames)} frame tối đa vs 20 000 cần`),
        });
      } else {
        // Tràn stack
        const fatal = stack !== 'jvm';
        r.step(
          {
            title: `Frame #${fmtN(maxFrames)}: hết stack → stack overflow`,
            note: (
              <>
                <p>
                  {stack === 'jvm' ? (
                    <>
                      Frame tiếp theo không còn chỗ trong 1 MB. Phía trên stack có một <b>guard page</b> (trang cấm truy cập); chạm vào là CPU báo lỗi
                      trang, JVM bắt được và ném <code>java.lang.StackOverflowError</code>. Node báo{' '}
                      <code>RangeError: Maximum call stack size exceeded</code> (V8 mặc định ~1 MB).
                    </>
                  ) : stack === 'native' ? (
                    <>
                      Hết 8 MB, frame tiếp theo chạm <b>guard page</b>: kernel gửi <code>SIGSEGV</code>. Rust bắt tín hiệu này chỉ để in thông báo rồi{' '}
                      <code>abort</code>; chương trình C thì chết luôn với "Segmentation fault".
                    </>
                  ) : (
                    <>
                      Goroutine đã lớn tới <b>512 MB</b> qua 18 lần gấp đôi và chép. Lần gấp đôi tiếp theo (1 GB) vượt giới hạn mặc định 1 000 000 000
                      byte (đổi bằng <code>debug.SetMaxStack</code>), runtime dừng với <code>fatal error: stack overflow</code>. Trong container giới hạn
                      512 MB, pod thường bị <b>OOMKilled</b> từ trước đó: chép 256 MB sang vùng 512 MB mới cần cùng lúc 768 MB.
                    </>
                  )}
                </p>
                <p>
                  {depth === 'cycle'
                    ? 'Với dữ liệu vòng lặp, tăng kích thước stack bao nhiêu cũng vô ích: đệ quy vô hạn sẽ ăn hết mọi giới hạn.'
                    : 'Cùng dữ liệu này, stack 8 MB hay goroutine Go vẫn chạy được: giới hạn stack là một tham số cấu hình, đệ quy theo dữ liệu thì không có giới hạn tự nhiên.'}
                </p>
              </>
            ),
            code: 'category:@recurse,@fn',
            log:
              stack === 'jvm'
                ? log.warn('java.lang.StackOverflowError')
                : stack === 'native'
                  ? log.warn("thread 'main' has overflowed its stack")
                  : log.warn('runtime: goroutine stack exceeds 1000000000-byte limit'),
          },
          (s) => {
            s.frames[s.frames.length - 1].mark = undefined;
            s.gap = maxFrames - 3 - 1;
            s.frames.push({ ...pathFrame(maxFrames - 1, nameAt(maxFrames)), mark: 'throw' });
            s.frames.splice(s.frames.length - 2, 1);
            s.depth = 3 + maxFrames;
            s.used = effCap;
            s.crashed = true;
            s.cur = `path(${nameAt(maxFrames)}) ✗`;
            s.panel = fatal ? 'fatal' : 'trace';
            s.lines =
              stack === 'jvm'
                ? [
                    { t: 'java.lang.StackOverflowError: null', tone: 'danger' },
                    { t: '  at CategoryController.path(CategoryController.java:10)', tone: 'danger' },
                    { t: '  at CategoryController.path(CategoryController.java:10)' },
                    { t: '  at CategoryController.path(CategoryController.java:10)' },
                    { t: '  at CategoryController.path(CategoryController.java:10)' },
                    { t: '  … (cùng một dòng, JVM chỉ giữ 1 024 frame đầu)', tone: 'muted' },
                  ]
                : stack === 'native'
                  ? [
                      { t: "thread 'main' has overflowed its stack", tone: 'danger' },
                      { t: 'fatal runtime error: stack overflow', tone: 'danger' },
                      { t: 'Aborted (core dumped)        # SIGABRT, exit 134', tone: 'danger' },
                      { t: '' },
                      { t: '# chương trình C: Segmentation fault (SIGSEGV)', tone: 'muted' },
                    ]
                  : [
                      { t: 'runtime: goroutine stack exceeds 1000000000-byte limit', tone: 'danger' },
                      { t: 'fatal error: stack overflow', tone: 'danger' },
                      { t: '' },
                      { t: 'goroutine 42 [running]:' },
                      { t: 'main.path(0xc0001a2f00)' },
                      { t: '        /app/category.go:12 +0x9c' },
                      { t: 'main.path(0xc0001a2f30)' },
                      { t: '        /app/category.go:12 +0x5a' },
                      { t: '...additional frames elided...', tone: 'muted' },
                      { t: 'exit status 2', tone: 'danger' },
                    ];
          },
        );
        r.step(
          {
            title: fatal ? 'Cả tiến trình chết, không chỉ request này' : 'Unwind toàn bộ, framework trả 500, thread sống tiếp',
            note: fatal ? (
              <>
                <p>
                  Đây là khác biệt quan trọng nhất: {stack === 'go' ? <>Go <b>không cho</b> <code>recover()</code> lỗi này</> : <>Rust/C không có cách
                  bắt</>}. Tiến trình thoát, <b>mọi request đang xử lý trên mọi goroutine/thread khác cũng mất</b>. Kubernetes khởi động lại container;
                  nếu client cứ gửi lại đúng request đó, pod rơi vào <code>CrashLoopBackOff</code>, và một request độc có thể hạ cả cụm.
                </p>
                <p>
                  .NET cũng vậy: <code>StackOverflowException</code> không bắt được, tiến trình bị kết thúc.
                </p>
              </>
            ) : (
              <>
                <p>
                  <code>StackOverflowError</code> được unwind như exception thường: {fmtN(maxFrames)} frame bị gỡ, framework bắt ở tầng dưới cùng, trả{' '}
                  <b>500</b>. Thread sống tiếp, các request khác không bị ảnh hưởng. Node cũng thế với <code>RangeError</code>.
                </p>
                <p>
                  Nhưng đừng dựa vào nó: lỗi có thể nổ giữa chừng ở chỗ đang giữ khoá hay đang khởi tạo class, để lại trạng thái dở dang. Và log bị ngập
                  bởi 1 024 dòng giống hệt nhau.
                </p>
              </>
            ),
            code: 'category:@callPath',
            log: fatal ? log.warn('container exited (code 134/2) → restart, CrashLoopBackOff') : log.app('GET /categories/17/path → 500'),
          },
          (s) => {
            s.frames = s.frames.filter((f) => f.base);
            s.gap = 0;
            s.depth = fatal ? 0 : 2;
            s.used = fatal ? 0 : BASE_USED;
            s.rax = fatal ? '—' : '500';
            s.cur = fatal ? 'tiến trình đã thoát' : 'framework HTTP';
            if (fatal) {
              s.frames = [];
              s.heap.forEach((h) => (h.dead = true));
            }
          },
        );
        r.step(
          {
            title: 'Đọc stack trace của một lần tràn stack',
            note: (
              <>
                <p>
                  Dấu hiệu nhận ra: <b>cùng một dòng lặp lại</b> hàng trăm lần (<code>path … :10</code>). Phần hữu ích nằm ở <b>đáy</b> trace (ai gọi
                  vào vòng đệ quy đầu tiên) và ở <b>dữ liệu</b>: request nào, id nào. Java cắt trace ở 1 024 frame (<code>-XX:MaxJavaStackTraceDepth</code>),
                  Go 1.21+ chỉ in 50 frame đầu và 50 frame cuối rồi ghi <code>...additional frames elided...</code>. Với Java, phần đáy (nơi vòng đệ quy bắt đầu) có thể bị cắt mất.
                </p>
                <p>Cách sửa đúng không phải tăng giới hạn stack mà là thay đổi thuật toán (bước tiếp).</p>
              </>
            ),
            code: 'category:@recurse',
            log: log.os(`grep -c "CategoryController.path" app.log → 1024`),
          },
          () => {},
        );
        r.step({
          title: 'Tăng -Xss / ulimit -s có phải cách sửa?',
          note: (
            <p>
              {depth === 'cycle' ? 'Với dữ liệu vòng lặp: hoàn toàn không, đệ quy vô hạn ăn hết mọi giới hạn.' : 'Chỉ là băng dán:'} tăng{' '}
              <code>-Xss</code> áp dụng cho <b>mọi thread</b> (200 thread Tomcat × 8 MB = 1,6 GB địa chỉ ảo dành sẵn), còn dữ liệu sâu hơn lần sau vẫn
              vượt. Cách bền: viết lại bằng vòng lặp, giới hạn độ sâu, và chặn dữ liệu xấu ngay từ lúc ghi.
            </p>
          ),
          code: 'category:@fn',
          log: log.os('java -Xss1m (mặc định) · ulimit -s 8192 · debug.SetMaxStack(1<<30)'),
        });
      }
    }

    /* Cách sửa chung cho đệ quy */
    r.step(
      {
        title: 'Viết lại bằng vòng lặp + chặn vòng',
        note: (
          <>
            <p>
              Đi theo <code>parent</code> là đệ quy "một nhánh", viết lại bằng vòng lặp rất dễ: dùng một biến chạy và một danh sách (stack tự quản trên
              heap) thay cho call stack. Thêm tập <code>visited</code> để phát hiện vòng lặp và giới hạn độ sâu:
            </p>
            <pre>
              <code>{`names = []; seen = {}
for c != null:
    if c.id in seen or len(names) > 50: return error("dữ liệu danh mục lỗi")
    seen.add(c.id); names.append(c.name); c = c.parent
return join(reverse(names), " > ")`}</code>
            </pre>
            <p>
              Với cây nhiều nhánh (duyệt toàn bộ cây con), dùng stack tự quản: <code>stack = [root]; while stack: node = stack.pop(); push các con</code>.
              Bộ nhớ khi đó nằm trên heap, chỉ bị giới hạn bởi RAM, và lỗi trả về là 400/422 chứ không làm sập tiến trình.
            </p>
          </>
        ),
        code: 'category:@fn,@recurse',
        log: log.ok('iterative: O(depth) heap, phát hiện vòng lặp, giới hạn 50 tầng'),
      },
      () => {},
    );
    r.step({
      title: 'Chặn dữ liệu xấu ngay từ database',
      note: (
        <>
          <p>
            Lúc "chuyển danh mục", kiểm tra danh mục cha mới không nằm trong cây con của chính nó. PostgreSQL có thể đi theo parent bằng{' '}
            <code>WITH RECURSIVE</code>; từ bản 14 có mệnh đề <code>CYCLE id SET is_cycle USING path</code> để tự dừng khi gặp vòng. Thêm cột{' '}
            <code>depth</code> hoặc <code>ltree</code> để giới hạn và truy vấn đường dẫn trong một câu SQL.
          </p>
          <p>
            Với dữ liệu từ người dùng (JSON, XML lồng nhau), dùng parser có giới hạn độ sâu: Jackson 2.15+ mặc định chặn 1 000 tầng lồng, nhiều thư viện
            khác cũng có tham số <code>maxDepth</code>.
          </p>
        </>
      ),
      code: 'category:@find',
      log: log.os('WITH RECURSIVE … CYCLE id SET is_cycle USING path'),
    });
  }

  /* ================= Kết thúc chung ================= */
  r.step({
    title: 'Mỗi thread một stack: tốn bao nhiêu bộ nhớ?',
    note: (
      <>
        <p>
          Server Java với 200 thread Tomcat × 1 MB = 200 MB <b>địa chỉ ảo</b> dành sẵn cho stack, nhưng RAM thật (RSS) chỉ tính những trang đã chạm
          tới, thường vài chục KB mỗi thread. Goroutine Go bắt đầu chỉ 2 KB và tự lớn, nên chạy được hàng trăm nghìn goroutine. Java 21 virtual
          thread cũng vậy: stack nằm trên heap, lớn nhỏ theo nhu cầu.
        </p>
        <p>
          Lệnh để xem: <code>ulimit -s</code> (KB), <code>java -XX:+PrintFlagsFinal -version | grep ThreadStackSize</code>,{' '}
          <code>cat /proc/&lt;pid&gt;/status | grep Threads</code>. Bài <a href="#/lesson/threads-sync">Thread & đồng bộ</a> nói thêm về thread.
        </p>
      </>
    ),
    code: scenario === 'recursion' ? 'category:@handlePath' : 'order:@handle',
    log: log.os('ulimit -s → 8192 · ThreadStackSize = 1024 (KB)'),
  });
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Mỗi lời gọi hàm đẩy một <b>stack frame</b> (tham số, biến cục bộ, địa chỉ trả về); return thì gỡ ra. Cấp phát trên stack chỉ là dịch SP nên
          rất rẻ, nhưng kích thước stack có hạn. Object sống lâu nằm trên heap, frame chỉ giữ tham chiếu. Lỗi ném ra thì <b>unwind</b> từng frame tới
          chỗ có catch; stack trace là ảnh chụp stack lúc lỗi: dòng trên cùng là nơi lỗi, các dòng dưới là ai đã gọi. Đệ quy theo dữ liệu thì độ sâu do
          dữ liệu quyết định: thêm điểm dừng chắc chắn, chặn vòng, hoặc viết lại bằng vòng lặp.
        </p>
        <p>
          Thử trong <b>Inputs</b>: kịch bản "ngoại lệ" để xem unwind và đọc stack trace; "đệ quy" với độ sâu 20 000 trên Thread Java 1 MB rồi đổi sang
          goroutine Go; dữ liệu vòng lặp để thấy vì sao Go và Rust chết cả tiến trình còn Java chỉ hỏng một request.
        </p>
      </>
    ),
    code: scenario === 'recursion' ? 'category:@fn,@base,@recurse' : 'order:@handle,@calc,@discount',
    log: log.ok('push khi gọi · pop khi return · unwind khi lỗi'),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const SX = 34;
const SW = 372;
const Y_TOP = 104;
const Y_BOT = 518;
const HEAD = 26;
const ROW = 17;
const frameH = (f: Fr, expanded: boolean) => (f.base || !expanded ? HEAD : HEAD + ROW * (f.rows.length + 1) + 6);

function layoutFrames(s: S) {
  const avail = Y_BOT - Y_TOP;
  const n = s.frames.length;
  const exp = s.frames.map((f) => !f.base);
  const total = () =>
    s.frames.reduce((a, f, i) => a + frameH(f, exp[i]) + 4, 0) + (s.gap > 0 ? HEAD + 4 : 0);
  // Thu gọn từ dưới lên cho tới khi vừa
  for (let i = 0; i < n && total() > avail; i++) if (exp[i] && i < n - 1) exp[i] = false;
  const pos: { y: number; h: number; exp: boolean }[] = [];
  let y = Y_BOT;
  let gapY = -1;
  s.frames.forEach((f, i) => {
    if (s.gap > 0 && i === s.gapAt) {
      y -= HEAD;
      gapY = y;
      y -= 4;
    }
    const h = frameH(f, exp[i]);
    y -= h;
    pos.push({ y, h, exp: exp[i] });
    y -= 4;
  });
  return { pos, gapY };
}

const OBJ_X = 474;
const OBJ_W = 202;
const objY = (i: number, n: number) => (n > 4 ? 98 + i * 34 : 100 + i * 40);

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const { scenario, stack } = readInputs(inputs);
  const st = STACK[stack];
  const { pos, gapY } = layoutFrames(s);
  const heapIdx = new Map(s.heap.map((h, i) => [h.id, i]));
  const cap = stack === 'go' ? goCap(s.used) : st.cap;
  const frac = cap ? Math.min(1, s.used / cap) : 0;
  const sp = 0x7fffffffe000 - s.used;

  const refs: { from: [number, number]; to: [number, number]; key: string }[] = [];
  s.frames.forEach((f, i) => {
    const p = pos[i];
    if (!p.exp) return;
    f.rows.forEach((row, j) => {
      if (!row.ref || !heapIdx.has(row.ref)) return;
      const oi = heapIdx.get(row.ref)!;
      refs.push({ key: `${f.key}-${j}`, from: [SX + SW - 4, p.y + HEAD + ROW * j + 12], to: [OBJ_X - 2, objY(oi, s.heap.length) + 15] });
    });
  });

  const panelTitle = s.panel === 'calls' ? 'Nhật ký gọi hàm' : s.panel === 'trace' ? (scenario === 'normal' ? 'Ảnh chụp stack (= stack trace)' : 'Stack trace trong log') : 'Runtime báo lỗi, tiến trình thoát';

  return (
    <Stage label="Call stack và stack frame">
      <Box
        x={20}
        y={46}
        w={400}
        h={484}
        title={stack === 'go' ? 'Stack của goroutine' : 'Stack của thread xử lý request'}
        sub={`${stack === 'go' ? `đang có ${fmtB(cap)}, tối đa 1 GB` : st.label} · đỉnh ở trên`}
        tone={s.crashed ? 'danger' : 'kernel'}
      />
      <line x1={SX} x2={SX + SW} y1={Y_TOP - 6} y2={Y_TOP - 6} className="tone-danger" style={{ stroke: 'var(--tone)', strokeDasharray: '6 5', opacity: s.crashed ? 1 : 0.5 }} />
      <text x={SX + SW} y={Y_TOP - 10} textAnchor="end" fontSize={11} className="mono" style={{ fill: 'var(--c-danger)', opacity: s.crashed ? 1 : 0.7 }}>
        giới hạn
      </text>

      {s.gap > 0 && gapY >= 0 && (
        <g className="tone-muted">
          <rect x={SX} y={gapY} width={SW} height={HEAD} rx={6} style={{ fill: 'transparent', stroke: 'var(--line-2)', strokeDasharray: '4 4' }} />
          <text x={SX + SW / 2} y={gapY + 17} textAnchor="middle" fontSize={12} className="mono" style={{ fill: 'var(--muted)' }}>
            ⋮ {fmtN(s.gap)} frame path() nữa ⋮
          </text>
        </g>
      )}

      {s.frames.map((f, i) => {
        const p = pos[i];
        const tone: Tone = f.mark === 'throw' ? 'danger' : f.mark === 'unwind' ? 'danger' : f.base ? 'muted' : f.mark === 'active' ? 'app' : 'kernel';
        return (
          <Mover key={f.key} x={SX} y={p.y}>
            <g className={`fit-box tone-${tone}`}>
              <rect
                className="fit-frame"
                x={0}
                y={0}
                width={SW}
                height={p.h}
                rx={6}
                style={{
                  fill: f.base ? 'transparent' : 'var(--tone-bg)',
                  stroke: 'var(--tone)',
                  strokeWidth: f.mark === 'active' || f.mark === 'throw' ? 2.5 : 1.2,
                  strokeDasharray: f.mark === 'unwind' ? '6 4' : undefined,
                }}
              />
              <text x={10} y={18} fontSize={14} fontWeight={700} style={{ fill: f.base ? 'var(--muted)' : undefined }}>
                {f.fn}
              </text>
              <text x={SW - 8} y={18} textAnchor="end" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
                {fmtB(f.size)}
              </text>
              {p.exp &&
                f.rows.map((row, j) => (
                  <g key={j}>
                    <text x={14} y={HEAD + ROW * j + 13} fontSize={11.5} className="mono" style={{ fill: 'var(--muted)' }}>
                      {row.k}
                    </text>
                    <text
                      x={96}
                      y={HEAD + ROW * j + 13}
                      fontSize={11.5}
                      className="mono"
                      fontWeight={row.hl ? 700 : 400}
                      style={{ fill: row.v.startsWith('null') ? 'var(--c-danger)' : row.hl ? 'var(--tone)' : undefined }}
                    >
                      = {row.v}
                    </text>
                  </g>
                ))}
              {p.exp && (
                <text x={14} y={HEAD + ROW * f.rows.length + 13} fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
                  {f.ret}
                </text>
              )}
            </g>
          </Mover>
        );
      })}
      {s.frames.length === 0 && (
        <Label x={220} y={300} anchor="middle" size={16} tone="danger">
          tiến trình đã thoát
        </Label>
      )}

      {/* Heap */}
      <Box x={460} y={46} w={230} h={230} title="Heap" sub="object sống lâu hơn frame" tone="app" />
      {s.heap.map((h, i) => {
        const y = objY(i, s.heap.length);
        return (
          <g key={h.id} className={`fit-box tone-${h.dead ? 'muted' : h.tone}`} opacity={h.dead ? 0.55 : 1}>
            <rect className="fit-frame" x={OBJ_X} y={y} width={OBJ_W} height={30} rx={6} style={{ fill: h.dead ? 'transparent' : 'var(--tone-bg)', stroke: 'var(--tone)', strokeDasharray: h.dead ? '4 4' : undefined }} />
            <text x={OBJ_X + 10} y={y + 20} fontSize={12} className="mono">
              {h.text}
              {h.dead ? ' (rác)' : ''}
            </text>
          </g>
        );
      })}
      {s.heap.map((h) => {
        if (!h.link || !heapIdx.has(h.link)) return null;
        const a = heapIdx.get(h.id)!;
        const b = heapIdx.get(h.link)!;
        const n = s.heap.length;
        const down = b > a;
        const y1 = objY(a, n) + (down ? 30 : 0);
        const y2 = objY(b, n) + (down ? 0 : 30);
        return (
          <Wire
            key={`l-${h.id}`}
            from={[OBJ_X + OBJ_W - 30 + (down ? 0 : 14), y1]}
            to={[OBJ_X + OBJ_W - 30 + (down ? 0 : 14), y2]}
            arrow="end"
            tone={h.tone === 'danger' ? 'danger' : 'muted'}
            bend={down ? 0 : 0}
          />
        );
      })}
      {refs.map((w) => (
        <Wire key={w.key} from={w.from} to={w.to} arrow="end" tone="app" bend={-12} />
      ))}

      {/* CPU */}
      <Box x={710} y={46} w={230} h={230} title="CPU & thanh ghi" tone="hw" />
      {[
        ['đang chạy', s.cur],
        ['SP', s.crashed && s.frames.length === 0 ? '—' : hex(sp)],
        ['trả về', s.rax],
        ['độ sâu', `${fmtN(s.depth)} frame`],
      ].map(([k, v], i) => (
        <g key={k}>
          <text x={724} y={100 + i * 34} fontSize={12} style={{ fill: 'var(--muted)' }}>
            {k}
          </text>
          <text x={724} y={116 + i * 34} fontSize={12.5} className="mono" fontWeight={600}>
            {v.length > 30 ? v.slice(0, 29) + '…' : v}
          </text>
        </g>
      ))}
      <text x={724} y={248} fontSize={12} style={{ fill: 'var(--muted)' }}>
        stack đã dùng: {fmtB(s.used)} / {fmtB(cap)}
      </text>
      <rect x={724} y={256} width={200} height={10} rx={4} style={{ fill: 'transparent', stroke: 'var(--line-2)' }} />
      <rect
        x={724}
        y={256}
        width={Math.max(2, frac * 200)}
        height={10}
        rx={4}
        className={`tone-${frac > 0.9 ? 'danger' : frac > 0.5 ? 'hw' : 'ok'}`}
        style={{ fill: 'var(--tone)', transition: 'width var(--dur)' }}
      />

      {/* Panel dưới */}
      <Box x={460} y={290} w={480} h={240} title={panelTitle} tone={s.panel === 'calls' ? 'muted' : s.panel === 'trace' && scenario === 'normal' ? 'app' : 'danger'} />
      {s.lines.map((l, i) => (
        <text
          key={i}
          x={474}
          y={338 + i * 17}
          fontSize={11.5}
          className="mono"
          xmlSpace="preserve"
          style={{ whiteSpace: 'pre', fill: l.tone ? (l.tone === 'muted' ? 'var(--muted)' : `var(--c-${l.tone})`) : undefined }}
        >
          {l.t}
        </text>
      ))}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần hiểu call stack?</h2>
      <p>
        Mỗi khi đọc log lỗi production, bạn đang đọc một <b>stack trace</b>: ảnh chụp call stack tại thời điểm lỗi. Hiểu stack giúp bạn đọc trace
        nhanh, hiểu vì sao biến cục bộ "tự biến mất", vì sao đệ quy có thể làm sập cả server, và vì sao 10 000 thread tốn bộ nhớ khác 10 000 goroutine.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          Mỗi thread có một vùng <b>stack</b> riêng, kích thước cố định lúc tạo (Linux main thread 8 MB theo <code>ulimit -s</code>, thread Java 1
          MB theo <code>-Xss</code>, thread .NET trên Linux 1,5 MB, goroutine bắt đầu 2 KB và tự lớn tới 1 GB).
        </li>
        <li>
          Gọi hàm: đẩy <b>địa chỉ trả về</b>, rồi hàm lùi SP để có chỗ cho <b>tham số và biến cục bộ</b>. Toàn bộ khối đó là một{' '}
          <b>stack frame</b>. Return: SP tăng lại, nhảy về địa chỉ trả về. Giá trị trả về đi qua thanh ghi (x86-64: <code>RAX</code>).
        </li>
        <li>
          Object có kích thước động hoặc sống lâu hơn hàm nằm trên <b>heap</b>; frame chỉ giữ tham chiếu. Go dùng escape analysis để quyết định,
          Java/C#/Node đặt object lên heap (JIT có thể tối ưu bớt).
        </li>
        <li>
          Exception/panic: runtime chụp stack trace, rồi <b>unwind</b> từng frame (chạy <code>finally</code>/<code>defer</code>/<code>Drop</code>)
          cho tới khi gặp chỗ bắt lỗi.
        </li>
        <li>
          Phía trên stack có <b>guard page</b>; chạm vào là stack overflow.
        </li>
      </ul>

      <h2>Tràn stack ở từng runtime</h2>
      <table>
        <thead>
          <tr>
            <th>Runtime</th>
            <th>Giới hạn mặc định</th>
            <th>Khi tràn</th>
            <th>Hậu quả</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Java</td>
            <td>1 MB/thread (-Xss)</td>
            <td>StackOverflowError</td>
            <td>bắt được, request đó 500</td>
          </tr>
          <tr>
            <td>Node.js</td>
            <td>~1 MB (--stack-size)</td>
            <td>RangeError: Maximum call stack size exceeded</td>
            <td>bắt được</td>
          </tr>
          <tr>
            <td>.NET</td>
            <td>1,5 MB (Linux), 1 MB (Windows)</td>
            <td>StackOverflowException</td>
            <td>không bắt được, tiến trình chết</td>
          </tr>
          <tr>
            <td>Go</td>
            <td>goroutine 2 KB → tối đa 1 GB</td>
            <td>fatal error: stack overflow</td>
            <td>tiến trình chết (thường OOM trước)</td>
          </tr>
          <tr>
            <td>Rust / C</td>
            <td>main 8 MB, thread phụ 2 MB</td>
            <td>SIGSEGV ở guard page</td>
            <td>tiến trình chết</td>
          </tr>
        </tbody>
      </table>

      <h2>Đọc stack trace</h2>
      <ol>
        <li>Dòng đầu: loại lỗi và thông điệp.</li>
        <li>Dòng "at" đầu tiên: nơi lỗi xảy ra (đỉnh stack).</li>
        <li>Các dòng dưới: ai đã gọi, theo thứ tự ngược. Tìm dòng đầu tiên thuộc code của bạn.</li>
        <li>
          Java: đọc <code>Caused by:</code> cuối cùng để thấy lỗi gốc. Go: mỗi goroutine một khối <code>goroutine N [trạng thái]:</code>.
        </li>
        <li>Cùng một dòng lặp lại hàng trăm lần: đệ quy không dừng.</li>
      </ol>

      <h2>Lỗi hay gặp và hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Biến kiểu object nằm trên stack".</b> Thường chỉ tham chiếu nằm trên stack; object nằm trên heap.
        </li>
        <li>
          <b>Bắt lỗi ở mọi tầng</b> hoặc <code>catch</code> rỗng: mất stack trace, lỗi bị nuốt. Chỉ bắt nơi xử lý được; khi bọc lại thì giữ nguyên lỗi
          gốc (<code>new XException("...", e)</code>, Go <code>fmt.Errorf("...: %w", err)</code>).
        </li>
        <li>
          <b>Tăng -Xss để "sửa" StackOverflowError.</b> Áp cho mọi thread và chỉ đẩy giới hạn ra xa hơn; dữ liệu lỗi vẫn làm tràn.
        </li>
        <li>
          <b>Tin rằng compiler sẽ tối ưu đệ quy đuôi.</b> Java, Go, Python, C# (JIT) không đảm bảo tail-call optimization. Đừng dựa vào nó.
        </li>
        <li>
          <b>Log thiếu stack trace.</b> Log <code>e.getMessage()</code> thay vì cả exception; hoặc JVM bỏ trace do <code>OmitStackTraceInFastThrow</code>.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`ulimit -s                                  # kích thước stack main thread (KB)
java -XX:+PrintFlagsFinal -version | grep ThreadStackSize
jstack <pid>                            # in stack mọi thread Java
# Hoặc: kill -QUIT <pid>                # JVM ghi thread dump ra console/log
curl localhost:6060/debug/pprof/goroutine?debug=2   # stack mọi goroutine (Go)
dotnet-stack report -p <pid>               # stack thread .NET
gdb -p <pid> -ex "thread apply all bt" -batch      # native
RUST_BACKTRACE=1 ./app                     # Rust in backtrace khi panic
node --stack-size=2000 app.js              # đổi giới hạn stack V8 (KB)`}</code>
      </pre>
      <p>
        Bài liên quan: <a href="#/lesson/virtual-memory">Bộ nhớ ảo</a> (stack nằm ở đâu trong không gian địa chỉ),{' '}
        <a href="#/lesson/memory-leak">Memory leak</a> (heap), <a href="#/lesson/threads-sync">Thread & đồng bộ</a>,{' '}
        <a href="#/lesson/logging-tracing">Logging & tracing</a> (ghi stack trace và trace id vào log).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'call-stack',
  section: 'runtime',
  order: 402,
  level: 'Fresher',
  title: 'Call stack, stack frame & đệ quy',
  short: 'Call stack',
  summary:
    'Mỗi lời gọi hàm đẩy một stack frame chứa tham số, biến cục bộ và địa chỉ trả về; đệ quy quá sâu thì stack overflow, và stack trace trong log chính là ảnh chụp ngăn xếp này.',
  code: [
    { name: 'order', lang: 'go', source: '', variants: ORDER, caption: 'Xử lý đơn hàng: handleOrder → validate → calcTotal → applyDiscount' },
    { name: 'category', lang: 'go', source: '', variants: CATEGORY, caption: 'Đường dẫn danh mục viết bằng đệ quy' },
  ],
  inputs: [
    {
      key: 'scenario',
      label: 'Kịch bản',
      type: 'select',
      options: [
        { value: 'normal', label: 'Bình thường: gọi và return' },
        { value: 'exception', label: 'Ngoại lệ: voucher null, unwind' },
        { value: 'recursion', label: 'Đệ quy: đường dẫn danh mục' },
      ],
    },
    {
      key: 'depth',
      label: 'Độ sâu dữ liệu (kịch bản đệ quy)',
      type: 'select',
      options: [
        { value: 'shallow', label: '4 tầng (bình thường)' },
        { value: 'deep', label: '20 000 tầng (import lỗi)' },
        { value: 'cycle', label: 'Vòng lặp cha ↔ con' },
      ],
    },
    {
      key: 'stack',
      label: 'Kích thước stack',
      type: 'select',
      options: [
        { value: 'jvm', label: 'Thread Java: 1 MB (-Xss1m)' },
        { value: 'native', label: 'Thread native: 8 MB (ulimit -s)' },
        { value: 'go', label: 'Goroutine Go: 2 KB, tự lớn tới 1 GB' },
      ],
    },
  ],
  defaults: { scenario: 'normal', depth: 'shallow', stack: 'jvm' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Frame đang chạy / tham chiếu tới heap' },
    { tone: 'kernel', label: 'Frame đang chờ hàm con' },
    { tone: 'danger', label: 'Lỗi, unwind, tràn stack' },
    { tone: 'muted', label: 'Frame của framework / runtime' },
  ],
};

export default lesson;
