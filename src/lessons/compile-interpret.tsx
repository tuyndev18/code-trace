import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, Wire, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Mode = 'aot' | 'interp' | 'jit';
type Tier = '' | 'native' | 'eval' | 'evalGeneric' | 't0' | 'c1' | 'c2' | 'c2poly' | 'deopt';
type Focus =
  | 'source'
  | 'tokens'
  | 'ast'
  | 'typecheck'
  | 'bytecode'
  | 'jbytecode'
  | 'asm'
  | 'tiers'
  | 'image'
  | 'startup'
  | 'engine'
  | 'compare'
  | 'coldstart'
  | 'readiness'
  | 'native'
  | 'observe';

interface S {
  /** Các ô pipeline đang sáng. */
  active: number[];
  /** Ô pipeline đã đi qua (chỉ số lớn nhất). */
  done: number;
  focus: Focus;
  /** Lần gọi hiện tại (0 = chưa gọi). */
  call: number;
  tier: Tier;
  /** Luồng biên dịch nền của JIT đang làm gì. */
  compiling: '' | 'C1' | 'C2';
  profile: string;
  deopted: boolean;
  started: boolean;
  /** Tô dòng bytecode BINARY_OP (bước giải thích kiểu động). */
  hlOps: boolean;
}

const MODE_NAME: Record<Mode, string> = {
  aot: 'Biên dịch trước (AOT, Go)',
  interp: 'Thông dịch (CPython 3.12)',
  jit: 'JIT (JVM HotSpot)',
};
const MODE_SHORT: Record<Mode, string> = { aot: 'Go (AOT)', interp: 'CPython', jit: 'JVM (JIT)' };
const MODE_TONE: Record<Mode, Tone> = { aot: 'hw', interp: 'dns', jit: 'app' };
const TIER_NAME: Record<Tier, string> = {
  '': '—',
  native: 'mã máy (build sẵn)',
  eval: 'eval loop (đã specialize)',
  evalGeneric: 'eval loop (lệnh generic)',
  t0: 'tầng 0: thông dịch',
  c1: 'C1: mã máy nhanh',
  c2: 'C2: mã máy tối ưu',
  c2poly: 'C2 (biên dịch lại)',
  deopt: 'deopt → tầng 0',
};

/** Chi phí mỗi lần gọi (µs) với mảng 1 000 dòng đơn hàng. Số liệu minh hoạ, đúng bậc độ lớn. */
const STARTUP_MS: Record<Mode, number> = { aot: 2, interp: 20, jit: 40 };
const C1_AT = 200;
const C1_READY = 230;
const C2_AT = 5000;
const C2_READY = 5500;

interface Seg {
  a: number;
  b: number;
  us: number;
  tier: Tier;
}

function segments(mode: Mode, deopt: boolean, D: number): Seg[] {
  const INF = Number.MAX_SAFE_INTEGER;
  if (mode === 'aot')
    return [
      { a: 1, b: 1, us: 3, tier: 'native' },
      { a: 2, b: INF, us: 1.0, tier: 'native' },
    ];
  if (mode === 'interp')
    return deopt
      ? [
          { a: 1, b: 1, us: 75, tier: 'eval' },
          { a: 2, b: D - 1, us: 60, tier: 'eval' },
          { a: D, b: INF, us: 66, tier: 'evalGeneric' },
        ]
      : [
          { a: 1, b: 1, us: 75, tier: 'eval' },
          { a: 2, b: INF, us: 60, tier: 'eval' },
        ];
  const head: Seg[] = [
    { a: 1, b: 1, us: 45, tier: 't0' },
    { a: 2, b: C1_READY - 1, us: 30, tier: 't0' },
    { a: C1_READY, b: C2_READY - 1, us: 3, tier: 'c1' },
  ];
  if (!deopt) return [...head, { a: C2_READY, b: INF, us: 1.1, tier: 'c2' }];
  // Kiểu đổi trước khi C2 biên dịch: profile đã thấy 2 kiểu nên C2 sinh mã đa hình ngay, không có deopt.
  if (D < C2_READY) return [...head, { a: C2_READY, b: INF, us: 1.4, tier: 'c2poly' }];
  return [
    ...head,
    { a: C2_READY, b: D - 1, us: 1.1, tier: 'c2' },
    { a: D, b: D, us: 60, tier: 'deopt' },
    { a: D + 1, b: D + 99, us: 30, tier: 't0' },
    { a: D + 100, b: D + 599, us: 3, tier: 'c1' },
    { a: D + 600, b: INF, us: 1.4, tier: 'c2poly' },
  ];
}

const segAt = (segs: Seg[], i: number) => segs.find((g) => i >= g.a && i <= g.b) ?? segs[segs.length - 1];
/** Tổng µs của các lần gọi 1..k. */
function sumTo(segs: Seg[], k: number) {
  let t = 0;
  for (const g of segs) {
    if (g.a > k) break;
    t += (Math.min(g.b, k) - g.a + 1) * g.us;
  }
  return t;
}
const totalMs = (mode: Mode, deopt: boolean, D: number, k: number) => STARTUP_MS[mode] + sumTo(segments(mode, deopt, D), k) / 1000;

const fmtN = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const fmtUs = (us: number) => `${us >= 10 ? us.toFixed(0) : us.toFixed(1)} µs`;
const fmtMs = (ms: number) =>
  ms >= 1000 ? `${(ms / 1000).toFixed(ms >= 10000 ? 0 : 1)} s` : ms >= 10 ? `${ms.toFixed(0)} ms` : `${ms.toFixed(1)} ms`;

const readInputs = (inputs: Record<string, unknown>) => {
  const mode = (['aot', 'interp', 'jit'].includes(String(inputs.mode)) ? String(inputs.mode) : 'jit') as Mode;
  const N = [100, 10000, 1000000].includes(Number(inputs.calls)) ? Number(inputs.calls) : 10000;
  const deopt = Boolean(inputs.deopt);
  const D = Math.round(N * 0.8);
  return { mode, N, deopt, D };
};

/* ---------------- Code ---------------- */

const CART: CodeFile['variants'] = {
  go: {
    file: 'cart.go',
    source: `// cart.go: hàm nóng, chạy ở mọi request POST /checkout
type Item struct {
	Price int64 // giá (đồng), kiểu cố định lúc biên dịch «type»
	Qty   int64 «type»
}

func CartTotal(items []Item) int64 { «sig»
	var total int64 «init»
	for _, it := range items { «loop»
		total += it.Price * it.Qty «mul»
	}
	return total «ret»
}

func checkout(w http.ResponseWriter, r *http.Request) {
	var items []Item
	if err := json.NewDecoder(r.Body).Decode(&items); err != nil { «decode»
		http.Error(w, err.Error(), http.StatusBadRequest) «decode»
		return
	}
	json.NewEncoder(w).Encode(map[string]int64{"total": CartTotal(items)}) «call»
}
`,
  },
  node: {
    file: 'cart.ts',
    source: `// cart.ts: hàm nóng, chạy ở mọi request POST /checkout
// Kiểu TypeScript bị xoá khi build; lúc chạy V8 chỉ thấy JavaScript «type»
interface Item { price: number; qty: number } «type»

export function cartTotal(items: Item[]): number { «sig»
  let total = 0; «init»
  for (const it of items) { «loop»
    total += it.price * it.qty; «mul»
  }
  return total; «ret»
}

app.post("/checkout", (req, res) => {
  const items: Item[] = req.body; // JSON không được kiểm kiểu lúc chạy «decode»
  res.json({ total: cartTotal(items) }); «call»
});
`,
  },
  java: {
    file: 'CartController.java',
    source: `// CartController.java: hàm nóng, chạy ở mọi request POST /checkout
record Item(long price, long qty) {} «type»

@RestController
class CartController {
    static long cartTotal(List<Item> items) { «sig»
        long total = 0; «init»
        for (Item it : items) { «loop»
            total += it.price() * it.qty(); «mul»
        }
        return total; «ret»
    }

    @PostMapping("/checkout")
    Map<String, Long> checkout(@RequestBody List<Item> items) { // Jackson đọc JSON «decode»
        return Map.of("total", cartTotal(items)); «call»
    }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: hàm nóng, chạy ở mọi request POST /checkout
var app = WebApplication.CreateBuilder(args).Build();

app.MapPost("/checkout", (List<Item> items) => // System.Text.Json đọc body «decode»
    Results.Ok(new { total = Cart.Total(items) })); «call»
app.Run();

record Item(long Price, long Qty); «type»

static class Cart
{
    public static long Total(List<Item> items) «sig»
    {
        long total = 0; «init»
        foreach (var it in items) «loop»
            total += it.Price * it.Qty; «mul»
        return total; «ret»
    }
}
`,
  },
  rust: {
    file: 'cart.rs',
    source: `// cart.rs: hàm nóng, chạy ở mọi request POST /checkout
#[derive(Deserialize)]
struct Item { price: i64, qty: i64 } // kiểu cố định lúc biên dịch «type»

fn cart_total(items: &[Item]) -> i64 { «sig»
    let mut total = 0; «init»
    for it in items { «loop»
        total += it.price * it.qty; «mul»
    }
    total «ret»
}

// axum: body sai kiểu → Json extractor trả 4xx trước khi vào hàm «decode»
async fn checkout(Json(items): Json<Vec<Item>>) -> Json<serde_json::Value> {
    Json(json!({ "total": cart_total(&items) })) «call»
}
`,
  },
};

const PIPE = `# Cùng một vòng lặp cartTotal qua từng giai đoạn (rút gọn)

## 1. Lexer: chuỗi ký tự → token
for it in items: total += it.price * it.qty
KW(for) ID(it) KW(in) ID(items) COLON ID(total) OP(+=)
ID(it) DOT ID(price) OP(*) ID(it) DOT ID(qty)

## 2. Parser: token → cây cú pháp (AST)
For(target=it, iter=items)
└─ AugAssign(total, +=)
   └─ BinOp(*)
      ├─ Attribute(it, price)
      └─ Attribute(it, qty)

## 3a. Bytecode CPython 3.12 (python3 -m dis), thân vòng lặp
FOR_ITER        → hết phần tử thì thoát
STORE_FAST      it
LOAD_FAST       total
LOAD_FAST       it
LOAD_ATTR       price
LOAD_FAST       it
LOAD_ATTR       qty
BINARY_OP       *        (kiểu chỉ biết lúc chạy)
BINARY_OP       +=
STORE_FAST      total
JUMP_BACKWARD   → FOR_ITER

## 3b. Bytecode JVM (javap -c), thân vòng lặp
aload_3 · invokeinterface Iterator.hasNext · ifeq END
aload_3 · invokeinterface Iterator.next · checkcast Item · astore 4
lload_1 · aload 4 · invokevirtual Item.price · aload 4 · invokevirtual Item.qty
lmul · ladd · lstore_1 · goto LOOP      (l = long: kiểu nằm sẵn trong lệnh)

## 4. Mã máy x86-64 (go build, hoặc JIT C2 lúc chạy), minh hoạ
loop: mov  rdx, [rdi]       ; price
      imul rdx, [rdi+8]     ; × qty
      add  rax, rdx         ; total +=
      add  rdi, 16          ; sang dòng kế tiếp
      dec  rsi              ; còn bao nhiêu dòng
      jnz  loop

## 5. Build và chạy
go build -o app . && ./app              # AOT: build ra mã máy, server chỉ việc chạy
python3 app.py                          # dịch ra bytecode lúc chạy rồi thông dịch
javac *.java && java -jar app.jar       # bytecode lúc build, JIT lúc chạy
node app.js                             # V8: parse, bytecode, JIT đều lúc chạy

## 6. Tự quan sát
python3 -m dis app.py                   # xem bytecode
javap -c -p Cart.class                  # bytecode JVM
java -XX:+PrintCompilation -jar app.jar # hàm nào được JIT, tầng mấy, deopt
node --trace-opt --trace-deopt app.js   # V8 tối ưu / bỏ tối ưu
go build -gcflags=-S . 2>&1 | less      # mã máy Go sinh ra
`;

const DEPLOY = `# deployment.yaml (trích): chỉ nhận traffic khi JVM đã sẵn sàng
containers:
  - name: cart-api
    image: registry.local/cart-api:1.4.2
    resources:
      requests: { cpu: "2", memory: 768Mi }   # JIT cần CPU lúc khởi động
      limits:   { memory: 1Gi }
    startupProbe:                    # chờ JVM + Spring lên, tối đa 60 s
      httpGet: { path: /actuator/health/liveness, port: 8080 }
      periodSeconds: 2
      failureThreshold: 30
    readinessProbe:                  # chỉ "ready" khi warm-up xong
      httpGet: { path: /actuator/health/readiness, port: 8080 }
      periodSeconds: 5
`;

const PIPE_LINES = PIPE.split('\n');
const pl = (needle: string) => {
  const i = PIPE_LINES.findIndex((l) => l.includes(needle));
  return i + 1;
};
/** Tham chiếu từ dòng chứa `from` tới dòng chứa `to` (bao gồm). */
const pr = (from: string, to: string) => `pipeline:${pl(from)}-${pl(to)}`;
const DL = DEPLOY.split('\n');
const dl = (needle: string) => DL.findIndex((l) => l.includes(needle)) + 1;

/* ---------------- Build ---------------- */

function build(inputs: Record<string, unknown>) {
  const { mode, N, deopt, D } = readInputs(inputs);
  const segs = segments(mode, deopt, D);
  const r = recorder<S>({
    active: [0],
    done: 0,
    focus: 'source',
    call: 0,
    tier: '',
    compiling: '',
    profile: '',
    deopted: false,
    started: false,
    hlOps: false,
  });
  const name = MODE_NAME[mode];
  const runNode = mode === 'aot' ? 5 : 4;
  const us = (i: number) => segAt(segs, i).us;

  /* 1. Giới thiệu */
  r.step({
    title: `Một hàm, ba cách chạy · đang xem: ${name}`,
    note: (
      <>
        <p>
          Hàm <code>cartTotal</code> cộng <code>price × qty</code> của <b>1 000 dòng đơn hàng</b> và được gọi {fmtN(N)} lần (mỗi request{' '}
          <code>/checkout</code> một lần). CPU chỉ hiểu <b>mã máy</b>: các lệnh như <code>imul</code>, <code>add</code>, <code>jnz</code>{' '}
          (xem bài <a href="#/lesson/instruction-cycle">Chu trình lệnh</a>). Câu hỏi của bài: chữ trong file <code>.go</code>,{' '}
          <code>.py</code>, <code>.java</code> biến thành mã máy <i>khi nào</i> và <i>bằng cách nào</i>?
        </p>
        <p>
          Ba con đường: <b>biên dịch trước</b> (AOT: Go, Rust, C# NativeAOT) dịch hết ra mã máy lúc build; <b>thông dịch</b> (CPython) dịch
          ra bytecode rồi một vòng lặp đọc và làm từng lệnh; <b>JIT</b> (JVM, V8, .NET) bắt đầu bằng thông dịch rồi tự dịch hàm hay chạy ra mã
          máy. Biểu đồ dưới sẽ vẽ thời gian của từng lần gọi.
        </p>
      </>
    ),
    code: 'cart:@sig,@loop,@mul',
    log: log.app(`mode=${mode} calls=${N} items/call=1000${deopt ? ' deopt=on' : ''}`),
  });

  /* 2. Lexer */
  r.step(
    {
      title: 'Lexer: cắt chuỗi ký tự thành token',
      note: (
        <>
          <p>
            Với máy, file nguồn chỉ là một chuỗi byte. Bước đầu tiên của <i>mọi</i> ngôn ngữ là <b>lexer</b> (tokenizer): đọc từ trái sang
            phải, bỏ khoảng trắng và chú thích, gom ký tự thành <b>token</b> có loại: từ khoá (<code>for</code>), tên (<code>items</code>),
            toán tử (<code>+=</code>, <code>*</code>).
          </p>
          <p>
            Dòng <code>total += it.price * it.qty</code> thành 9 token. Gõ thiếu dấu ngoặc hay viết <code>3abc</code> thì lỗi được báo ngay ở
            đây hoặc bước kế tiếp, trước khi chạy dòng nào.
          </p>
        </>
      ),
      code: pr('## 1.', 'ID(it) DOT ID(price)'),
      log: log.os('lexer: 14 token'),
    },
    (st) => {
      st.active = [1];
      st.done = 1;
      st.focus = 'tokens';
    },
  );

  /* 3. Parser */
  r.step(
    {
      title: 'Parser: dựng cây cú pháp (AST)',
      note: (
        <>
          <p>
            <b>Parser</b> kiểm tra token có đúng ngữ pháp không và dựng <b>AST</b> (abstract syntax tree). Cây thể hiện thứ tự tính:{' '}
            <code>*</code> nằm sâu hơn <code>+=</code> nên nhân trước rồi mới cộng dồn. Không cần dấu ngoặc nào, độ ưu tiên toán tử đã nằm
            trong hình dạng cây.
          </p>
          <p>
            Tới đây cả ba con đường giống nhau. Khác biệt bắt đầu ở câu hỏi: <b>từ AST đi tiếp thế nào, và lúc nào?</b>
          </p>
        </>
      ),
      code: pr('## 2.', 'Attribute(it, qty)'),
      log: log.os('parser: AST For → AugAssign → BinOp'),
    },
    (st) => {
      st.active = [2];
      st.done = 2;
      st.focus = 'ast';
    },
  );

  /* 4–5. Bước dịch riêng của từng con đường */
  if (mode === 'aot') {
    r.step(
      {
        title: 'Kiểm kiểu và tối ưu, ngay lúc build',
        note: (
          <>
            <p>
              Compiler Go biết chắc <code>Price</code>, <code>Qty</code> là <code>int64</code> và <code>items</code> là mảng struct liền
              nhau. Vì kiểu đã cố định, <code>it.Price * it.Qty</code> chỉ còn là <b>một lệnh nhân số nguyên</b>, không cần hỏi "đây là số hay
              chuỗi?" lúc chạy.
            </p>
            <p>
              Compiler chuyển AST sang dạng trung gian SSA rồi tối ưu: giữ <code>total</code> trong thanh ghi, bỏ kiểm tra tràn chỉ số mảng
              khi chứng minh được an toàn, inline hàm nhỏ. Sai kiểu (gán chuỗi vào <code>int64</code>) bị chặn ở đây: lỗi lúc build, không phải
              lúc 3 giờ sáng.
            </p>
          </>
        ),
        code: 'cart:@type,@mul',
        log: log.os('go build: typecheck ok, SSA passes: 50+'),
      },
      (st) => {
        st.active = [3];
        st.done = 3;
        st.focus = 'typecheck';
      },
    );
    r.step(
      {
        title: 'Sinh mã máy: ra một file binary',
        note: (
          <>
            <p>
              Bước cuối của <code>go build</code>: sinh lệnh x86-64 (hoặc ARM64) và link mọi thứ, kể cả runtime Go (GC, scheduler goroutine),
              thành <b>một file binary</b> khoảng 10 MB. Thân vòng lặp chỉ còn ~6 lệnh máy cho mỗi dòng đơn hàng.
            </p>
            <p>
              Cái giá: build mất vài giây và binary chỉ chạy trên đúng hệ điều hành + kiến trúc đã chọn (<code>GOOS=linux GOARCH=arm64</code>{' '}
              phải build riêng). Đổi lại, server không cần cài gì: không JVM, không trình thông dịch.
            </p>
          </>
        ),
        code: pr('## 4.', 'jnz  loop'),
        log: log.ok('go build -o app . → app (10.2 MB, linux/amd64)'),
      },
      (st) => {
        st.active = [4];
        st.done = 4;
        st.focus = 'asm';
      },
    );
  } else if (mode === 'interp') {
    r.step(
      {
        title: 'Compiler của CPython: AST → bytecode',
        note: (
          <>
            <p>
              Python cũng có bước biên dịch, nhưng đích không phải mã máy mà là <b>bytecode</b>: lệnh cho một "máy ảo" do chính CPython (viết
              bằng C) giả lập. Thân vòng lặp thành <b>11 lệnh bytecode</b> cho mỗi dòng đơn hàng. Bước này chạy lúc <code>import</code>, kết
              quả được cache vào <code>__pycache__/*.pyc</code> để lần sau khỏi dịch lại.
            </p>
            <p>
              Vì vậy câu "Python là ngôn ngữ thông dịch" chỉ đúng một nửa: nó <i>biên dịch ra bytecode</i> rồi <i>thông dịch bytecode</i>.
            </p>
          </>
        ),
        code: pr('## 3a.', 'JUMP_BACKWARD'),
        log: log.os('compile cart.py → __pycache__/cart.cpython-312.pyc'),
      },
      (st) => {
        st.active = [3];
        st.done = 3;
        st.focus = 'bytecode';
      },
    );
    r.step(
      {
        title: 'Bytecode không biết kiểu dữ liệu',
        note: (
          <>
            <p>
              Nhìn lệnh <code>BINARY_OP *</code>: nó không biết <code>price</code> là int, float, Decimal hay một object tự định nghĩa có{' '}
              <code>__mul__</code>. Mỗi lần chạy, CPython phải <b>xem kiểu của hai toán hạng</b> rồi mới chọn phép nhân phù hợp, cộng thêm việc
              tăng/giảm reference count của object.
            </p>
            <p>
              Đây là cái giá của kiểu động: linh hoạt khi viết, nhưng mỗi phép tính đơn giản tốn hàng chục lệnh máy thay vì một. Không có bước nào
              sinh mã máy cho hàm của bạn cả.
            </p>
          </>
        ),
        code: `pipeline:${pl('BINARY_OP       *')}-${pl('BINARY_OP       +=')}`,
        log: log.os('BINARY_OP: kiểu toán hạng chỉ biết lúc chạy'),
      },
      (st) => {
        st.hlOps = true;
      },
    );
  } else {
    r.step(
      {
        title: 'javac: AST → bytecode JVM, lúc build',
        note: (
          <>
            <p>
              <code>javac</code> dịch sang <b>bytecode JVM</b> và đóng vào file <code>.jar</code>. Khác bytecode Python, bytecode JVM đã có
              kiểu: <code>lmul</code> là "nhân hai số long", <code>ladd</code> là "cộng long", vì Java kiểm kiểu lúc biên dịch.
            </p>
            <p>
              Bytecode là định dạng trung lập: cùng một <code>.jar</code> chạy trên Linux x86, Mac ARM hay Windows, miễn có JVM. Đó là lý do
              build một lần mà deploy được mọi nơi.
            </p>
          </>
        ),
        code: pr('## 3b.', 'lmul · ladd'),
        log: log.os('javac → CartController.class (bytecode, chưa có mã máy)'),
      },
      (st) => {
        st.active = [3];
        st.done = 3;
        st.focus = 'jbytecode';
      },
    );
    r.step(
      {
        title: 'Trong .jar chưa có dòng mã máy nào',
        note: (
          <>
            <p>
              Mã máy sẽ được tạo <b>lúc chạy</b>, và chỉ cho hàm nào chạy nhiều. HotSpot có 3 tầng: <b>tầng 0</b> thông dịch bytecode và đếm số
              lần gọi; quá ~{C1_AT} lần thì <b>C1</b> dịch nhanh ra mã máy đơn giản (vẫn đếm); quá ~{fmtN(C2_AT)} lần thì <b>C2</b> dịch lại
              với tối ưu mạnh dựa trên số liệu đã đo (profile).
            </p>
            <p>
              Vì sao không dịch hết ngay từ đầu? Một app Spring có hàng chục nghìn hàm, phần lớn chỉ chạy vài lần lúc khởi động. Dịch tất cả bằng
              C2 sẽ tốn nhiều giây CPU cho code không bao giờ nóng.
            </p>
          </>
        ),
        code: pr('## 5.', 'node app.js'),
        log: log.os(`tiered: tầng 0 → C1 (~${C1_AT} lần) → C2 (~${C2_AT} lần)`),
      },
      (st) => {
        st.active = [4, 5];
        st.focus = 'tiers';
      },
    );
  }

  /* 6. Đóng gói */
  const imgLine = mode === 'aot' ? pl('go build -o app') : mode === 'interp' ? pl('python3 app.py') : pl('javac *.java');
  r.step(
    {
      title: 'Đóng gói để deploy: thứ gì phải có trên server?',
      note: (
        <>
          <p>
            {mode === 'aot' ? (
              <>
                Image chỉ cần file binary trên nền <code>distroless/static</code> hay thậm chí <code>scratch</code>: khoảng <b>15 MB</b>. Không
                có trình thông dịch, không có JVM, ít thứ để vá bảo mật.
              </>
            ) : mode === 'interp' ? (
              <>
                Server phải có <b>CPython</b> + mọi thư viện + chính mã nguồn: image <code>python:3.12-slim</code> cộng dependency thường{' '}
                <b>150–200 MB</b>. Người có quyền vào container đọc được code của bạn.
              </>
            ) : (
              <>
                Server phải có <b>JVM</b> (JRE) + file <code>.jar</code>: image <code>eclipse-temurin:21-jre</code> + Spring Boot thường{' '}
                <b>khoảng 300 MB</b>; dùng <code>jlink</code> cắt JRE còn các module cần dùng thì giảm được đáng kể.
              </>
            )}
          </p>
          <p>
            Image nhỏ nghĩa là pull nhanh hơn khi autoscale thêm pod, ít lỗ hổng hơn. Xem bài <a href="#/lesson/docker-image">Docker image</a>.
          </p>
        </>
      ),
      code: `pipeline:${imgLine}`,
      log: log.app(mode === 'aot' ? 'image cart-api: 15 MB' : mode === 'interp' ? 'image cart-api: 180 MB' : 'image cart-api: 300 MB'),
    },
    (st) => {
      st.active = [];
      st.focus = 'image';
    },
  );

  /* 7. Khởi động */
  r.step(
    {
      title: `Khởi động tiến trình: ${STARTUP_MS[mode]} ms`,
      note: (
        <>
          <p>
            {mode === 'aot' ? (
              <>
                Kernel nạp binary vào bộ nhớ, runtime Go khởi tạo heap và scheduler: khoảng <b>2 ms</b>. Ngay sau đó hàm đã ở dạng mã máy, sẵn
                sàng chạy nhanh nhất.
              </>
            ) : mode === 'interp' ? (
              <>
                Khởi động CPython (~<b>20 ms</b>) rồi <code>import</code> từng module: đọc <code>.pyc</code> hoặc dịch lại nếu file nguồn
                đổi. App Django/FastAPI có nhiều thư viện thường mất 0,5–2 giây chỉ để import.
              </>
            ) : (
              <>
                JVM khởi động (~<b>40 ms</b> cho hello world), nạp và kiểm tra (verify) từng class. App Spring Boot thật cần <b>2–6 giây</b>:
                hàng nghìn class được nạp, quét annotation, tạo bean, và toàn bộ code đó chạy ở tầng 0 (thông dịch) vì chưa kịp nóng.
              </>
            )}
          </p>
          <p>Biểu đồ tính tổng thời gian = khởi động + tổng các lần gọi. Với job chạy ngắn, phần khởi động có thể chiếm gần hết.</p>
        </>
      ),
      code: `pipeline:${imgLine}`,
      log: log.os(`process start: ${STARTUP_MS[mode]} ms`),
    },
    (st) => {
      st.started = true;
      st.focus = 'startup';
      st.active = mode === 'aot' ? [5] : mode === 'interp' ? [3, 4] : [4];
      st.done = mode === 'aot' ? 4 : 3;
    },
  );

  /* 8. Lần gọi #1 */
  const tierAt = (i: number) => segAt(segs, i).tier;
  const firstTier = tierAt(1);
  r.step(
    {
      title: `Lần gọi #1: ${fmtUs(us(1))}`,
      note: (
        <>
          <p>
            {mode === 'aot' ? (
              <>
                CPU nhảy thẳng vào mã máy của <code>CartTotal</code>. Lần đầu hơi chậm (~{fmtUs(us(1))}) vì trang chứa code và dữ liệu chưa nằm
                trong cache CPU, có thể còn page fault: <b>ngay cả AOT cũng có chút "khởi động nguội"</b>, chỉ là rất nhỏ.
              </>
            ) : mode === 'interp' ? (
              <>
                Eval loop của CPython bắt đầu đọc từng bytecode: <b>{fmtUs(us(1))}</b> cho 1 000 dòng, tức ~75 ns mỗi dòng, gấp khoảng 75 lần
                mã máy.
              </>
            ) : (
              <>
                Bộ thông dịch của JVM (tầng 0) chạy bytecode: <b>{fmtUs(us(1))}</b>. Song song nó ghi <b>profile</b>: hàm được gọi bao nhiêu
                lần, <code>items</code> là class nào, nhánh nào hay đi. Ghi chép này làm tầng 0 chậm thêm nhưng là nguyên liệu cho C2 sau này.
              </>
            )}
          </p>
        </>
      ),
      code: 'cart:@call,@sig',
      log: log.app(`call #1: ${fmtUs(us(1))} [${TIER_NAME[firstTier]}]`),
    },
    (st) => {
      st.call = 1;
      st.tier = firstTier;
      st.focus = 'engine';
      st.active = mode === 'aot' ? [5] : mode === 'interp' ? [4, 5] : [4];
      st.done = Math.max(st.done, runNode - 1);
      if (mode === 'jit') st.profile = 'items: ArrayList (1/1)';
    },
  );

  /* 9. Bên trong vòng lặp */
  r.step(
    {
      title: 'Bên trong một vòng lặp: bao nhiêu việc cho mỗi dòng?',
      note:
        mode === 'aot' ? (
          <>
            <p>
              Mỗi dòng đơn hàng: <b>~6 lệnh máy</b> (đọc price, nhân qty, cộng dồn, sang phần tử kế, đếm, nhảy). CPU hiện đại chạy vài lệnh mỗi chu
              kỳ nên 1 000 dòng mất khoảng <b>1 µs</b>.
            </p>
            <p>Không có lớp trung gian nào: không đọc bytecode, không hỏi kiểu, không tra bảng.</p>
          </>
        ) : mode === 'interp' ? (
          <>
            <p>
              Mỗi dòng đơn hàng: <b>11 bytecode</b>. Với mỗi bytecode, eval loop phải: đọc opcode, nhảy tới đoạn C xử lý opcode đó, kiểm kiểu
              object, tăng/giảm reference count, ghi kết quả lên stack của máy ảo. Mỗi bytecode tốn hàng chục lệnh máy.
            </p>
            <p>
              Cộng lại ~<b>60 ns mỗi dòng</b>, tức ~<b>60 µs</b> cho 1 000 dòng: chậm hơn mã máy khoảng 50 lần. Số này không giảm theo thời gian
              vì CPython (mặc định) không bao giờ sinh mã máy cho hàm của bạn.
            </p>
          </>
        ) : (
          <>
            <p>
              Tầng 0 của JVM là một <b>template interpreter</b>: mỗi bytecode có sẵn một đoạn mã máy nhỏ, bộ thông dịch nhảy từ đoạn này sang đoạn
              kia. Nhanh hơn CPython (bytecode đã có kiểu, không cần hỏi "đây là số gì") nhưng vẫn qua nhiều bước: gọi interface{' '}
              <code>Iterator.next</code>, <code>checkcast</code>, đọc/ghi biến qua stack của máy ảo.
            </p>
            <p>
              Kết quả: ~<b>30 µs</b> cho 1 000 dòng, gấp ~30 lần mã máy tối ưu.
            </p>
          </>
        ),
      code:
        mode === 'aot' ? pr('## 4.', 'jnz  loop') : mode === 'interp' ? pr('FOR_ITER', 'JUMP_BACKWARD') : pr('aload_3 · invokeinterface Iterator.hasNext', 'lmul · ladd'),
      log:
        mode === 'aot'
          ? log.os('1 dòng ≈ 6 lệnh máy ≈ 1 ns')
          : mode === 'interp'
            ? log.os('1 dòng ≈ 11 bytecode ≈ 60 ns')
            : log.os('tầng 0: 1 dòng ≈ 30 ns (thông dịch + profile)'),
    },
    (st) => {
      st.call = 1;
    },
  );

  /* 10. Lần gọi #10 */
  r.step(
    {
      title: `Lần gọi #10: ${fmtUs(us(10))}`,
      note: (
        <p>
          {mode === 'aot'
            ? 'Cache đã nóng, mỗi lần gọi ổn định quanh 1 µs. Đường biểu đồ của Go nằm phẳng ở đáy ngay từ lần thứ hai.'
            : mode === 'interp'
              ? 'Ổn định quanh 60 µs mỗi lần. Đường của CPython nằm phẳng, nhưng ở mức cao gấp ~60 lần Go.'
              : `Vẫn thông dịch, ~30 µs mỗi lần. Bộ đếm lần gọi: 10/${C1_AT}. JVM chưa dịch vì chưa chắc hàm này "nóng".`}
        </p>
      ),
      code: 'cart:@call',
      log: log.app(`call #10: ${fmtUs(us(10))}`),
    },
    (st) => {
      st.call = 10;
      st.tier = tierAt(10);
      if (mode === 'jit') st.profile = 'items: ArrayList (10/10)';
    },
  );

  /* 11. Lần gọi #50 */
  r.step(
    {
      title: `Lần gọi #50: ${fmtUs(us(50))}`,
      note:
        mode === 'aot' ? (
          <p>
            Không có gì để "học thêm": mã máy đã cố định từ lúc build. Phần cải thiện duy nhất sau lần đầu đến từ phần cứng: cache CPU, TLB, bộ
            dự đoán rẽ nhánh đã quen với vòng lặp. AOT cho hiệu năng <b>đoán trước được</b> ngay từ request đầu tiên.
          </p>
        ) : mode === 'interp' ? (
          <p>
            CPython 3.11+ có <b>specializing adaptive interpreter</b>: sau vài lần chạy, nó thay <code>BINARY_OP</code> bằng bản chuyên biệt như{' '}
            <code>BINARY_OP_MULTIPLY_INT</code> nếu thấy toán hạng luôn là int. Nhờ vậy 3.11 nhanh hơn 3.10 khoảng 25%, nhưng vẫn là thông dịch:
            vẫn đọc và nhảy từng bytecode.
          </p>
        ) : (
          <p>
            Profile đang tích luỹ: <code>items</code> 50/50 lần là <code>ArrayList</code>, vòng lặp chạy 1 000 vòng mỗi lần. JVM thật còn đếm
            cả số vòng lặp (back-edge) nên hàm có vòng lặp dài có thể được dịch sớm hơn ngưỡng số lần gọi, kể cả giữa chừng một lần gọi (OSR). Mô
            phỏng chỉ đếm số lần gọi cho dễ theo dõi.
          </p>
        ),
      code: mode === 'interp' ? `pipeline:${pl('BINARY_OP       *')}` : 'cart:@loop,@mul',
      log: log.app(`call #50: ${fmtUs(us(50))}`),
    },
    (st) => {
      st.call = 50;
      st.tier = tierAt(50);
      st.hlOps = false;
      if (mode === 'jit') st.profile = 'items: ArrayList (50/50)';
    },
  );

  /* Kiểu đổi sớm (chỉ khi D nhỏ, vd N = 100) */
  const deoptStep = () => {
    if (mode === 'aot') {
      r.step(
        {
          title: `Lần gọi #${fmtN(D)}: dữ liệu đổi kiểu? Go không cho phép`,
          note: (
            <>
              <p>
                Đối tác bắt đầu gửi <code>"price": 12.5</code> thay vì số nguyên. Với Go, kiểu <code>int64</code> đã chốt lúc build:{' '}
                <code>json.Decode</code> trả lỗi, request bị từ chối với 400 trước khi vào <code>CartTotal</code>. Không có "deopt" vì không có
                giả định nào lúc chạy để mà sai.
              </p>
              <p>
                Muốn nhận số lẻ thì lập trình viên phải đổi kiểu (vd dùng số nguyên theo đơn vị nhỏ nhất, hoặc kiểu decimal) và build lại. Chi phí
                linh hoạt được trả lúc viết code, không phải lúc chạy. Đường biểu đồ không đổi.
              </p>
            </>
          ),
          code: 'cart:@decode,@type',
          log: log.warn(`call #${D}: json: cannot unmarshal number 12.5 into int64 → 400`),
        },
        (st) => {
          st.call = D;
          st.tier = tierAt(D);
        },
      );
    } else if (mode === 'interp') {
      r.step(
        {
          title: `Lần gọi #${fmtN(D)}: price lúc int lúc float`,
          note: (
            <>
              <p>
                Đối tác gửi lẫn <code>12</code> và <code>12.5</code>. Python không quan tâm: kiểu động vẫn chạy đúng. Nhưng lệnh đã chuyên biệt{' '}
                <code>BINARY_OP_MULTIPLY_INT</code> liên tục đoán sai, CPython lùi về <code>BINARY_OP</code> chung (generic).
              </p>
              <p>
                Thời gian mỗi lần gọi tăng nhẹ từ 60 lên ~<b>66 µs</b> (+10%). Không có cú sập lớn, vì vốn dĩ chưa từng có mã máy tối ưu để mất.
              </p>
            </>
          ),
          code: `pipeline:${pl('BINARY_OP       *')}`,
          log: log.warn(`call #${D}: specialization miss → BINARY_OP generic`),
        },
        (st) => {
          st.call = D;
          st.tier = tierAt(D);
          st.hlOps = true;
        },
      );
    } else if (D < C2_READY) {
      r.step(
        {
          title: `Lần gọi #${fmtN(D)}: items đổi kiểu khi chưa tối ưu`,
          note: (
            <>
              <p>
                Một job đối soát bắt đầu gọi <code>cartTotal(List.of(...))</code>: <code>items</code> giờ có lúc là <code>ArrayList</code>, lúc
                là <code>ImmutableCollections.ListN</code>. Hàm vẫn đang ở tầng {tierAt(D) === 't0' ? '0 (thông dịch)' : 'C1'}, chưa có giả định
                nào để sai, nên không có deopt.
              </p>
              <p>
                Profile ghi nhận <b>hai kiểu</b>. Khi C2 dịch sau này, nó sẽ sinh mã xử lý cả hai (chậm hơn một chút so với chỉ một kiểu). Với{' '}
                {fmtN(N)} lần gọi thì hàm chưa bao giờ tới C2. Thử 10 000 lần gọi để thấy deopt thật.
              </p>
            </>
          ),
          code: 'cart:@loop',
          log: log.app(`call #${D}: profile items = {ArrayList, ListN}`),
        },
        (st) => {
          st.call = D;
          st.tier = tierAt(D);
          st.profile = 'items: ArrayList, ListN';
        },
      );
    } else {
      r.step(
        {
          title: `Lần gọi #${fmtN(D)}: giả định sai → deoptimize`,
          note: (
            <>
              <p>
                C2 đã dịch với giả định "<code>items</code> luôn là <code>ArrayList</code>" (profile nói 100%): nó inline thẳng code của{' '}
                <code>ArrayList.iterator</code> và chỉ đặt một <b>guard</b> rẻ tiền kiểm tra class. Giờ một job gọi với <code>List.of(...)</code>{' '}
                → guard sai → <b>uncommon trap</b>: JVM bỏ mã C2 (made not entrant), dựng lại frame của bộ thông dịch và chạy tiếp ở tầng 0.
              </p>
              <p>
                Lần gọi này tốn ~<b>{fmtUs(us(D))}</b> thay vì 1,1 µs. Kết quả vẫn đúng: deopt chỉ làm chậm, không làm sai. V8 có cơ chế y hệt khi{' '}
                <code>price</code> từ số nguyên nhỏ (Smi) thành số thực.
              </p>
            </>
          ),
          code: 'cart:@loop,@call',
          log: [log.warn(`call #${D}: uncommon trap class_check → deopt cartTotal`), log.os('made not entrant: CartController::cartTotal (C2)')],
        },
        (st) => {
          st.call = D;
          st.tier = 'deopt';
          st.deopted = true;
          st.compiling = '';
          st.profile = 'items: ArrayList, ListN';
        },
      );
      if (D + 600 <= N)
        r.step(
          {
            title: `Lần gọi #${fmtN(D + 600)}: biên dịch lại, xử lý cả hai kiểu`,
            note: (
              <>
                <p>
                  Sau khoảng 100 lần thông dịch để ghi profile mới, hàm lại lên C1 rồi C2. Lần này C2 sinh mã cho <b>cả hai</b> class (kiểm tra
                  kiểu rồi rẽ nhánh): ~<b>{fmtUs(us(D + 600))}</b>, chậm hơn bản đơn hình một chút nhưng ổn định.
                </p>
                <p>
                  Nguy hiểm thật sự là <b>deopt lặp đi lặp lại</b>: dữ liệu cứ đổi qua lại, JIT dịch rồi bỏ liên tục, tốn CPU cho luồng biên dịch.
                  JVM và V8 đều có giới hạn: quá nhiều lần deopt thì thôi không tối ưu hàm đó nữa. Triệu chứng: p99 nhảy vọt không rõ lý do, log{' '}
                  <code>PrintCompilation</code> đầy "made not entrant".
                </p>
              </>
            ),
            code: 'cart:@loop',
            log: log.ok(`call #${D + 600}: C2 recompiled (bimorphic) → ${fmtUs(us(D + 600))}`),
          },
          (st) => {
            st.call = D + 600;
            st.tier = tierAt(D + 600);
            st.deopted = false;
          },
        );
    }
  };
  let deoptDone = false;
  const maybeDeopt = (before: number) => {
    if (deopt && !deoptDone && D < before) {
      deoptDone = true;
      deoptStep();
    }
  };

  /* 12–15. Các mốc của JIT */
  if (N >= C1_AT) {
    maybeDeopt(C1_AT);
    r.step(
      {
        title: `Lần gọi #${C1_AT}: ${mode === 'jit' ? 'đủ nóng, gửi cho C1' : fmtUs(us(C1_AT))}`,
        note:
          mode === 'jit' ? (
            <p>
              Bộ đếm chạm {C1_AT}: JVM xếp <code>cartTotal</code> vào hàng đợi biên dịch. <b>Luồng biên dịch</b> (chạy nền, tách khỏi luồng xử lý
              request) dịch bằng C1. Trong lúc chờ, request vẫn chạy ở tầng 0: không ai phải đứng đợi compiler.
            </p>
          ) : (
            <p>
              Ở JVM, đây là lúc hàm được gửi đi biên dịch. Với {mode === 'aot' ? 'Go' : 'CPython'}, lần gọi thứ {C1_AT} y hệt lần thứ 2:{' '}
              {mode === 'aot' ? 'đã là mã máy từ đầu.' : 'không có tầng nào để leo lên.'}
            </p>
          ),
        code: mode === 'jit' ? 'cart:@sig' : 'cart:@call',
        log: mode === 'jit' ? log.os(`call #${C1_AT}: queue cartTotal → C1 (tier 3)`) : log.app(`call #${C1_AT}: ${fmtUs(us(C1_AT))}`),
      },
      (st) => {
        st.call = C1_AT;
        st.tier = tierAt(C1_AT);
        if (mode === 'jit') {
          st.compiling = 'C1';
          st.active = [4, 5];
          st.profile = deopt && D < C1_AT ? 'items: ArrayList, ListN' : `items: ArrayList (${C1_AT}/${C1_AT})`;
        }
      },
    );
    if (mode === 'jit')
      r.step(
        {
          title: `Lần gọi #${C1_READY}: mã C1 sẵn sàng, ${fmtUs(us(C1_READY))}`,
          note: (
            <>
              <p>
                Sau ~30 lần gọi (khoảng 1 ms), mã máy của C1 được cài vào <b>code cache</b> và lần gọi kế tiếp nhảy thẳng vào đó:{' '}
                <b>30 µs → 3 µs</b>. Nhìn biểu đồ: cú rơi đầu tiên.
              </p>
              <p>
                C1 dịch nhanh, tối ưu vừa phải, và vẫn chèn bộ đếm + ghi profile vào mã máy (tầng 3) để chuẩn bị cho C2.
              </p>
            </>
          ),
          code: 'cart:@loop,@mul',
          log: log.ok(`C1 installed: cartTotal (tier 3) → ${fmtUs(us(C1_READY))}`),
        },
        (st) => {
          st.call = C1_READY;
          st.tier = tierAt(C1_READY);
          st.compiling = '';
          st.active = [5];
          st.done = 4;
        },
      );
  }
  if (N >= C2_AT) {
    maybeDeopt(C2_AT);
    r.step(
      {
        title: `Lần gọi #${fmtN(C2_AT)}: ${mode === 'jit' ? 'rất nóng, gửi cho C2' : fmtUs(us(C2_AT))}`,
        note:
          mode === 'jit' ? (
            <>
              <p>
                Bộ đếm chạm {fmtN(C2_AT)}: đến lượt <b>C2</b>, compiler tối ưu mạnh. Nó dùng profile làm giả định:{' '}
                <code>items</code> {deopt && D < C2_AT ? 'có hai kiểu nên phải sinh mã cho cả hai' : <>luôn là <code>ArrayList</code> nên inline thẳng iterator</>}, vòng lặp được unroll, biến nằm trong thanh ghi.
              </p>
              <p>
                C2 dịch chậm (vài ms tới vài chục ms CPU cho một hàm). Trong container bị giới hạn CPU, luồng biên dịch tranh CPU với request: đó là
                lý do pod Java mới lên hay có p99 xấu trong vài phút đầu.
              </p>
            </>
          ) : (
            <p>
              {fmtN(C2_AT)} lần gọi, {mode === 'aot' ? 'vẫn ~1 µs mỗi lần. Không có gì thay đổi, và đó chính là ưu điểm.' : 'vẫn ~60 µs mỗi lần. Tổng thời gian tăng tuyến tính theo số lần gọi.'}
            </p>
          ),
        code: mode === 'jit' ? 'cart:@loop,@mul' : 'cart:@call',
        log: mode === 'jit' ? log.os(`call #${C2_AT}: queue cartTotal → C2 (tier 4)`) : log.app(`call #${C2_AT}: ${fmtUs(us(C2_AT))}`),
      },
      (st) => {
        st.call = C2_AT;
        st.tier = tierAt(C2_AT);
        if (mode === 'jit') {
          st.compiling = 'C2';
          if (!(deopt && D < C2_AT)) st.profile = `items: ArrayList (${fmtN(C2_AT)}/${fmtN(C2_AT)})`;
        }
      },
    );
    if (mode === 'jit')
      r.step(
        {
          title: `Lần gọi #${fmtN(C2_READY)}: mã C2 chạy, ${fmtUs(us(C2_READY))}`,
          note: (
            <>
              <p>
                Mã C2 được cài: <b>3 µs → {fmtUs(us(C2_READY))}</b>, ngang mã máy Go build sẵn. Từ đây JVM chạy hàm này nhanh như AOT; chênh lệch
                nhỏ còn lại chủ yếu do cách bố trí dữ liệu (Go để struct liền nhau trong mảng, Java có mảng tham chiếu tới từng object) chứ không do
                AOT hay JIT.
              </p>
              <p>
                Đây là đường cong <b>warm-up</b> kinh điển: chậm → nhanh dần → phẳng. JIT có một lợi thế AOT không có: nó tối ưu theo dữ liệu
                <i> thật</i> đang chạy. Cái giá là phải trả trước bằng thời gian khởi động và CPU cho luồng biên dịch.
              </p>
            </>
          ),
          code: pr('## 4.', 'jnz  loop'),
          log: log.ok(`C2 installed: cartTotal (tier 4) → ${fmtUs(us(C2_READY))}`),
        },
        (st) => {
          st.call = C2_READY;
          st.tier = tierAt(C2_READY);
          st.compiling = '';
          st.done = 5;
          st.focus = 'engine';
        },
      );
  }
  maybeDeopt(Number.MAX_SAFE_INTEGER);

  /* Lần gọi cuối */
  const totals = (['aot', 'interp', 'jit'] as Mode[]).map((m) => totalMs(m, deopt, D, N));
  const mine = totalMs(mode, deopt, D, N);
  r.step(
    {
      title: `Lần gọi #${fmtN(N)} (cuối): tổng ${fmtMs(mine)}`,
      note: (
        <>
          <p>
            Xong {fmtN(N)} lần gọi. Tổng thời gian = khởi động {STARTUP_MS[mode]} ms + các lần gọi ={' '}
            <b>{fmtMs(mine)}</b>. Trung bình {fmtUs((sumTo(segs, N) / N))} mỗi lần.
          </p>
          <p className="muted">
            {mode === 'jit'
              ? N < C1_AT
                ? `Với ${fmtN(N)} lần gọi, JIT chưa kịp dịch gì: cả chương trình chạy bằng thông dịch. Chương trình ngắn (CLI, script, function serverless) thường dừng ở đây.`
                : `Phần lớn thời gian trước C2 là "học phí" warm-up. Càng nhiều lần gọi, học phí đó càng nhỏ so với tổng.`
              : mode === 'aot'
                ? 'Đường thẳng ở đáy biểu đồ: không có warm-up, không có cú sập.'
                : 'Đường thẳng ở trên cùng: không bao giờ chậm thêm, cũng không bao giờ nhanh lên.'}
          </p>
        </>
      ),
      code: 'cart:@call,@ret',
      log: log.ok(`done: ${fmtN(N)} calls, total ${fmtMs(mine)}`),
    },
    (st) => {
      st.call = N;
      st.tier = tierAt(N);
      st.compiling = '';
      st.deopted = false;
      st.focus = 'engine';
    },
  );

  /* So sánh */
  const MODES: Mode[] = ['aot', 'interp', 'jit'];
  const ranking = MODES.slice()
    .sort((a, b) => totals[MODES.indexOf(a)] - totals[MODES.indexOf(b)])
    .map((m) => MODE_SHORT[m])
    .join(' < ');
  r.step(
    {
      title: `Tổng thời gian với N = ${fmtN(N)}: ${ranking}`,
      note: (
        <>
          <p>
            Tổng thời gian: Go <b>{fmtMs(totals[0])}</b>, CPython <b>{fmtMs(totals[1])}</b>, JVM <b>{fmtMs(totals[2])}</b>.{' '}
            {N <= 100
              ? 'Chạy ngắn: khởi động quyết định. JVM còn thua cả CPython vì khởi động lâu hơn và chưa kịp JIT.'
              : N <= 10000
                ? 'JVM đã vượt xa CPython nhưng vẫn sau Go: học phí warm-up còn chiếm phần đáng kể.'
                : 'Chạy dài: JVM bám sát Go, học phí warm-up gần như biến mất trong tổng. CPython chậm hơn khoảng 60 lần.'}
          </p>
          <p>
            Không có cách chạy nào "nhanh nhất" tuyệt đối: câu trả lời phụ thuộc <b>chương trình sống bao lâu</b>. Đổi "Số lần gọi" trong Inputs để
            thấy thứ hạng đổi chỗ.
          </p>
        </>
      ),
      code: pr('## 5.', 'node app.js'),
      log: log.app(`total: go=${fmtMs(totals[0])} py=${fmtMs(totals[1])} jvm=${fmtMs(totals[2])}`),
    },
    (st) => {
      st.focus = 'compare';
    },
  );

  /* Liên hệ backend */
  r.step(
    {
      title: 'Cold start: serverless, CLI, cron job',
      note: (
        <>
          <p>
            Function serverless (AWS Lambda, Cloud Run scale từ 0) có thể khởi động lại cho <b>mỗi</b> đợt request mới. Người dùng đầu tiên chịu{' '}
            <b>cold start</b> = khởi động runtime + nạp code + những lần gọi đầu còn chậm. Go/Rust thường ~100 ms, Python vài trăm ms, Java/Spring có
            thể vài giây.
          </p>
          <p>
            Vì thế Lambda Java hay dùng SnapStart (chụp lại bộ nhớ sau khởi tạo) hoặc native image. Với CLI và cron job chạy vài giây rồi thoát, JIT
            không có thời gian để trả lại học phí: Go/Rust hợp hơn.
          </p>
        </>
      ),
      code: pr('## 5.', 'node app.js'),
      log: log.warn('cold start: init + những request đầu chạy ở tầng thấp'),
    },
    (st) => {
      st.focus = 'coldstart';
    },
  );
  r.step(
    {
      title: 'Warm-up JVM trước khi nhận traffic',
      note: (
        <>
          <p>
            Khi HPA thêm pod Java lúc cao điểm, pod mới vừa khởi động đã nhận ngay 1/n traffic, tất cả chạy ở tầng 0 và luồng JIT đang chiếm CPU: p99
            của pod đó cao gấp nhiều lần trong 1–3 phút đầu. Cách xử lý thường gặp:
          </p>
          <ul>
            <li>
              <code>startupProbe</code> chờ app lên, <code>readinessProbe</code> chỉ báo sẵn sàng sau khi app tự gọi các endpoint nóng vài nghìn lần
              (warm-up).
            </li>
            <li>
              Cho đủ CPU lúc khởi động (<code>requests.cpu</code> đủ lớn, tránh CPU limit quá thấp làm throttle luồng biên dịch).
            </li>
            <li>Load balancer tăng dần traffic cho pod mới (slow start), xem bài <a href="#/lesson/k8s-ingress-hpa">Ingress & HPA</a>.</li>
          </ul>
        </>
      ),
      code: `deploy:${dl('requests:')},${dl('startupProbe')}-${dl('periodSeconds: 5')}`,
      log: log.os('pod cart-api-7f9c: Ready sau warm-up 2 000 request'),
    },
    (st) => {
      st.focus = 'readiness';
    },
  );
  r.step(
    {
      title: 'GraalVM native image, .NET NativeAOT: đổi đỉnh lấy khởi động',
      note: (
        <>
          <p>
            Java và C# có thể biên dịch AOT: <b>GraalVM native image</b> (Spring Boot 3, Quarkus, Micronaut hỗ trợ sẵn) và <b>.NET NativeAOT</b>. Kết
            quả: khởi động vài chục ms, RAM ít hơn nhiều, image nhỏ, giống Go.
          </p>
          <p>
            Cái giá: build mất vài phút; reflection, proxy động, nạp class lúc chạy phải khai báo trước; mất JIT nên không tối ưu theo profile thật
            (đỉnh throughput thường thấp hơn JVM đã nóng, trừ khi build kèm PGO). Chọn native khi khởi động và RAM quan trọng hơn throughput đỉnh:
            serverless, CLI, sidecar.
          </p>
        </>
      ),
      code: pr('## 5.', 'node app.js'),
      log: log.app('native-image: startup 0.05 s, RSS 70 MB'),
    },
    (st) => {
      st.focus = 'native';
    },
  );
  r.step(
    {
      title: 'Tự quan sát trên máy của bạn',
      note: (
        <>
          <p>
            Xem tận mắt từng giai đoạn: <code>python3 -m dis</code> in bytecode; <code>javap -c</code> in bytecode JVM;{' '}
            <code>-XX:+PrintCompilation</code> in mỗi lần JIT dịch (cột tầng 1–4) và dòng "made not entrant" khi deopt;{' '}
            <code>node --trace-opt --trace-deopt</code> làm điều tương tự cho V8; <code>go build -gcflags=-S</code> in mã máy Go sinh ra.
          </p>
          <p>
            Khi benchmark code chạy trên JIT, luôn <b>warm-up</b> trước khi đo (JMH cho Java, BenchmarkDotNet cho C# tự làm việc này). Đo lần gọi
            đầu tiên là đo bộ thông dịch, không phải code của bạn.
          </p>
        </>
      ),
      code: pr('## 6.', 'go build -gcflags=-S'),
      log: log.os('$ java -XX:+PrintCompilation …  4 cartTotal (24 bytes)'),
    },
    (st) => {
      st.focus = 'observe';
    },
  );

  /* Tổng kết */
  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Mọi ngôn ngữ đều đi qua <b>lexer → parser → AST</b>. Khác nhau ở chỗ mã máy được tạo <b>lúc nào</b>: AOT tạo hết lúc build (khởi động
            nhanh, hiệu năng phẳng); thông dịch không bao giờ tạo cho code của bạn (đơn giản, linh hoạt, chậm hơn hàng chục lần với code tính toán);
            JIT tạo lúc chạy cho hàm nóng (warm-up, rồi nhanh ngang AOT, có thể deopt khi giả định sai).
          </p>
          <p>
            Thử trong <b>Inputs</b>: đổi cách chạy giữa AOT/thông dịch/JIT; đổi số lần gọi 100 ↔ 1 000 000 để thấy thứ hạng đảo; bật "đổi kiểu dữ
            liệu giữa chừng" với JIT và 10 000 lần gọi để xem deopt.
          </p>
        </>
      ),
      code: 'cart:@sig,@loop,@mul,@ret',
      log: log.ok('AOT: build sẵn · thông dịch: từng lệnh · JIT: nóng thì dịch'),
    },
    (st) => {
      st.focus = 'engine';
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const PIPE_NODES: Record<Mode, [string, string][]> = {
  aot: [
    ['cart.go', 'mã nguồn'],
    ['Lexer', '→ token'],
    ['Parser', '→ AST'],
    ['Type check', '+ tối ưu SSA'],
    ['Mã máy', 'file binary'],
    ['CPU', 'chạy thẳng'],
  ],
  interp: [
    ['cart.py', 'mã nguồn'],
    ['Lexer', '→ token'],
    ['Parser', '→ AST'],
    ['Compiler', '→ bytecode'],
    ['Eval loop', 'dispatch lệnh'],
    ['CPU', 'chạy code C'],
  ],
  jit: [
    ['Cart.java', 'mã nguồn'],
    ['Lexer', '→ token'],
    ['Parser', '→ AST'],
    ['javac', '→ bytecode'],
    ['Interpreter', '+ đếm, profile'],
    ['JIT C1/C2', '→ mã máy'],
  ],
};
/** Ranh giới build | chạy: số ô thuộc phần build. */
const BUILD_COUNT: Record<Mode, number> = { aot: 5, interp: 1, jit: 4 };
const BUILD_LABEL: Record<Mode, [string, string]> = {
  aot: ['lúc build: go build (máy dev / CI)', 'lúc chạy'],
  interp: ['deploy', 'lúc chạy: python3 app.py tự dịch ra bytecode rồi thông dịch'],
  jit: ['lúc build: javac → .jar', 'lúc chạy: JVM'],
};

const NX = (i: number) => 20 + i * 156;
const NW = 138;

// Biểu đồ
const X0 = 84;
const X1 = 930;
const YT = 344;
const YB = 490;
const VMIN = 0.5;
const VMAX = 120;
const yOf = (v: number) => YB - ((Math.log10(v) - Math.log10(VMIN)) / (Math.log10(VMAX) - Math.log10(VMIN))) * (YB - YT);

function chartPath(segs: Seg[], k: number, xs: (i: number) => number) {
  let d = '';
  for (const g of segs) {
    if (g.a > k) break;
    const xa = xs(g.a);
    const xb = xs(Math.min(g.b, k) + 1);
    const y = yOf(g.us).toFixed(1);
    d += d ? ` L${xa.toFixed(1)},${y} H${xb.toFixed(1)}` : `M${xa.toFixed(1)},${y} H${xb.toFixed(1)}`;
  }
  return d;
}

const TOKENS: [string, Tone][] = [
  ['for', 'kernel'],
  ['it', 'app'],
  ['in', 'kernel'],
  ['items', 'app'],
  [':', 'dns'],
  ['total', 'app'],
  ['+=', 'dns'],
  ['it', 'app'],
  ['.', 'dns'],
  ['price', 'app'],
  ['*', 'dns'],
  ['it', 'app'],
  ['.', 'dns'],
  ['qty', 'app'],
];

const PY_BC = PIPE_LINES.slice(pl('FOR_ITER') - 1, pl('JUMP_BACKWARD')).map((l) =>
  l
    .replace(/\s+\(kiểu chỉ biết lúc chạy\)/, '')
    .replace('hết phần tử thì thoát', 'hết thì thoát')
    .replace(/\s+/g, ' ')
    .trim(),
);
const ASM = PIPE_LINES.slice(pl('loop: mov') - 1, pl('jnz  loop')).map((l) =>
  l
    .trim()
    .replace(/^loop:\s*/, '')
    .replace(/\s+/g, ' '),
);
const OBSERVE = PIPE_LINES.slice(pl('## 6.'), pl('go build -gcflags=-S')).map((l) => l.replace(/\s+#.*$/, ''));

function MonoLines({ x, y, lines, hl = [], size = 11.5, gap = 16, tone }: { x: number; y: number; lines: string[]; hl?: number[]; size?: number; gap?: number; tone?: Tone }) {
  return (
    <g>
      {lines.map((l, i) => (
        <text
          key={i}
          x={x}
          y={y + i * gap}
          fontSize={size}
          className={['mono', hl.includes(i) && tone ? `tone-${tone} tone-text` : ''].join(' ')}
          fontWeight={hl.includes(i) ? 700 : 400}
          xmlSpace="preserve"
          style={hl.includes(i) && tone ? { fill: 'var(--tone)', whiteSpace: 'pre' } : { whiteSpace: 'pre' }}
        >
          {l}
        </text>
      ))}
    </g>
  );
}

function AstNode({ x, y, text, tone }: { x: number; y: number; text: string; tone: Tone }) {
  const w = textWidth(text) + 14;
  return (
    <g className={`tone-${tone}`}>
      <rect x={x - w / 2} y={y - 11} width={w} height={20} rx={5} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)' }} />
      <text x={x} y={y + 3} textAnchor="middle" fontSize={11} className="mono">
        {text}
      </text>
    </g>
  );
}

function TierLadder({ s }: { s: S }) {
  const tiers: { id: string; t: string; sub: string; on: boolean }[] = [
    { id: 't0', t: 'Tầng 0', sub: 'thông dịch + đếm', on: s.tier === 't0' || s.tier === 'deopt' },
    { id: 'c1', t: 'C1 (tầng 3)', sub: 'mã máy nhanh', on: s.tier === 'c1' },
    { id: 'c2', t: 'C2 (tầng 4)', sub: 'mã máy tối ưu', on: s.tier === 'c2' || s.tier === 'c2poly' },
  ];
  return (
    <g>
      {tiers.map((t, i) => {
        const x = 34 + i * 168;
        const tone: Tone = t.on ? (s.tier === 'deopt' ? 'danger' : 'app') : 'muted';
        return (
          <g key={t.id} className={`fit-box tone-${tone}`}>
            <rect className="fit-frame" x={x} y={186} width={150} height={44} rx={8} style={{ fill: t.on ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeWidth: t.on ? 2.5 : 1.2 }} />
            <text x={x + 10} y={204} fontSize={14} fontWeight={700}>
              {t.t}
            </text>
            <text x={x + 10} y={221} fontSize={12} style={{ fill: 'var(--muted)' }}>
              {t.sub}
            </text>
            {i < 2 && <Wire from={[x + 152, 208]} to={[x + 166, 208]} arrow="end" tone="muted" />}
          </g>
        );
      })}
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const { mode, N, deopt, D } = readInputs(inputs);
  const nodes = PIPE_NODES[mode];
  const bc = BUILD_COUNT[mode];
  const xs = (i: number) => X0 + (Math.log10(Math.max(1, i)) / Math.log10(N + 1)) * (X1 - X0);
  const allSegs = { aot: segments('aot', deopt, D), interp: segments('interp', deopt, D), jit: segments('jit', deopt, D) };
  const segs = allSegs[mode];
  const k = s.call;
  const cur = k ? segAt(segs, k) : null;
  const boundaryX = NX(bc) - 9;

  /* ----- Bảng chỉ số bên phải ----- */
  const statRows: ReactNode[][] =
    s.focus === 'compare'
      ? (['aot', 'interp', 'jit'] as Mode[]).map((m) => [
          <b key="m" style={{ color: `var(--c-${MODE_TONE[m]})` }}>
            {MODE_SHORT[m]}
          </b>,
          `${STARTUP_MS[m]} ms`,
          fmtUs(segAt(allSegs[m], N).us),
          fmtMs(totalMs(m, deopt, D, N)),
        ])
      : [
          ['Khởi động', s.started ? `${STARTUP_MS[mode]} ms` : '—'],
          ['Lần gọi', k ? `#${fmtN(k)} / ${fmtN(N)}` : `0 / ${fmtN(N)}`],
          ['Đang chạy ở', k ? TIER_NAME[s.tier] : '—'],
          ['Lần gọi này', cur ? fmtUs(cur.us) : '—'],
          ['Tổng tới giờ', s.started ? fmtMs(STARTUP_MS[mode] + sumTo(segs, k) / 1000) : '—'],
        ];

  /* ----- Ô giữa bên trái ----- */
  let panelTitle = '';
  let panel: ReactNode = null;
  switch (s.focus) {
    case 'source':
      panelTitle = 'Mã nguồn (rút gọn)';
      panel = (
        <>
          <MonoLines x={36} y={204} lines={['for it in items:', '    total += it.price * it.qty']} size={14} gap={22} />
          <Label x={36} y={268} size={13} tone="muted">
            Với CPU, đây chỉ là một chuỗi byte. Cần dịch ra mã máy.
          </Label>
        </>
      );
      break;
    case 'tokens': {
      panelTitle = 'Token (từ khoá · tên · toán tử)';
      let x = 36;
      let y = 214;
      const pills = TOKENS.map(([t, tone], i) => {
        const w = textWidth(t) + 14;
        if (x + w > 520) {
          x = 36;
          y += 28;
        }
        const el = <Pill key={i} x={x} y={y} text={t} tone={tone} />;
        x += w + 6;
        return el;
      });
      panel = (
        <>
          <MonoLines x={36} y={202} lines={['for it in items: total += it.price * it.qty']} size={12} />
          {pills}
          <Label x={36} y={292} size={13} tone="muted">
            Khoảng trắng, chú thích bị bỏ. Mỗi token mang loại của nó.
          </Label>
        </>
      );
      break;
    }
    case 'ast': {
      panelTitle = 'AST: cây thể hiện thứ tự tính';
      const L = [198, 224, 250, 276];
      panel = (
        <>
          <line x1={260} y1={L[0] + 9} x2={110} y2={L[1] - 11} className="ast-edge" style={{ stroke: 'var(--line-2)' }} />
          <line x1={260} y1={L[0] + 9} x2={200} y2={L[1] - 11} style={{ stroke: 'var(--line-2)' }} />
          <line x1={260} y1={L[0] + 9} x2={340} y2={L[1] - 11} style={{ stroke: 'var(--line-2)' }} />
          <line x1={340} y1={L[1] + 9} x2={270} y2={L[2] - 11} style={{ stroke: 'var(--line-2)' }} />
          <line x1={340} y1={L[1] + 9} x2={410} y2={L[2] - 11} style={{ stroke: 'var(--line-2)' }} />
          <line x1={410} y1={L[2] + 9} x2={340} y2={L[3] - 11} style={{ stroke: 'var(--line-2)' }} />
          <line x1={410} y1={L[2] + 9} x2={470} y2={L[3] - 11} style={{ stroke: 'var(--line-2)' }} />
          <AstNode x={260} y={L[0]} text="For" tone="kernel" />
          <AstNode x={110} y={L[1]} text="it" tone="app" />
          <AstNode x={200} y={L[1]} text="items" tone="app" />
          <AstNode x={340} y={L[1]} text="AugAssign +=" tone="dns" />
          <AstNode x={270} y={L[2]} text="total" tone="app" />
          <AstNode x={410} y={L[2]} text="BinOp *" tone="dns" />
          <AstNode x={340} y={L[3]} text="it.price" tone="app" />
          <AstNode x={470} y={L[3]} text="it.qty" tone="app" />
          <Label x={36} y={292} size={12} tone="muted">
            nhân nằm sâu hơn → tính trước
          </Label>
        </>
      );
      break;
    }
    case 'typecheck':
      panelTitle = 'Compiler biết chắc kiểu → tối ưu được';
      panel = (
        <>
          <MonoLines x={36} y={202} lines={['items : []Item  (mảng struct liền nhau)', 'it.Price, it.Qty : int64', 'int64 × int64 → 1 lệnh IMUL']} size={12} gap={18} />
          {['total giữ trong thanh ghi', 'bỏ kiểm tra biên mảng', 'inline hàm nhỏ'].map((t, i, arr) => (
            <Pill key={t} x={36 + arr.slice(0, i).reduce((a, p) => a + textWidth(p) + 22, 0)} y={262} text={t} tone="ok" />
          ))}
        </>
      );
      break;
    case 'bytecode':
      panelTitle = '11 bytecode cho mỗi dòng đơn hàng';
      panel = (
        <>
          <MonoLines x={36} y={200} lines={PY_BC.slice(0, 6)} size={11.5} gap={16} />
          <MonoLines
            x={290}
            y={200}
            lines={PY_BC.slice(6)}
            size={11.5}
            gap={16}
            hl={s.hlOps ? [1, 2] : []}
            tone="danger"
          />
        </>
      );
      break;
    case 'jbytecode':
      panelTitle = 'Bytecode JVM: đã có kiểu (l = long)';
      panel = (
        <>
          <MonoLines
            x={36}
            y={202}
            lines={[
              'aload_3 · invokeinterface Iterator.next',
              'checkcast Item · astore 4',
              'lload_1 · aload 4 · invokevirtual Item.price',
              'aload 4 · invokevirtual Item.qty',
              'lmul · ladd · lstore_1 · goto LOOP',
            ]}
            size={11.5}
            gap={18}
            hl={[4]}
            tone="app"
          />
        </>
      );
      break;
    case 'asm':
      panelTitle = mode === 'jit' ? 'Mã máy C2 sinh ra (minh hoạ)' : 'Mã máy x86-64: ~6 lệnh mỗi dòng';
      panel = (
        <>
          <MonoLines x={36} y={204} lines={ASM.slice(0, 3)} size={11.5} gap={18} />
          <MonoLines x={280} y={204} lines={ASM.slice(3)} size={11.5} gap={18} />
          <Label x={36} y={286} size={13} tone="muted">
            CPU chạy thẳng các lệnh này, không qua lớp trung gian nào.
          </Label>
        </>
      );
      break;
    case 'tiers':
      panelTitle = 'HotSpot: ba tầng thực thi';
      panel = (
        <>
          <TierLadder s={s} />
          <Label x={36} y={258} size={13} tone="muted">
            ~{C1_AT} lần gọi → C1 · ~{fmtN(C2_AT)} lần → C2 (mặc định của HotSpot)
          </Label>
          <Label x={36} y={282} size={13} tone="muted">
            Lúc này: chưa có mã máy nào cho cartTotal
          </Label>
        </>
      );
      break;
    case 'image':
    case 'startup':
    case 'coldstart':
    case 'native':
      break;
    case 'readiness': {
      panelTitle = 'Pod Java mới: chỉ nhận traffic khi đã nóng';
      const steps: [string, Tone][] = [
        ['pod start', 'muted'],
        ['JVM lên ~3 s', 'kernel'],
        ['warm-up 2 000 req', 'app'],
        ['Ready: nhận traffic', 'ok'],
      ];
      let x = 36;
      panel = (
        <>
          {steps.map(([t, tone], i) => {
            const w = textWidth(t) + 14;
            const el = (
              <g key={t}>
                <Pill x={x} y={206} text={t} tone={tone} solid={i === 3} />
                {i < 3 && <Wire from={[x + w + 2, 216]} to={[x + w + 15, 216]} arrow="end" tone="muted" />}
              </g>
            );
            x += w + 18;
            return el;
          })}
          <Label x={36} y={258} size={13} tone="muted">
            startupProbe: chờ khởi động · readinessProbe: chờ warm-up
          </Label>
          <Label x={36} y={282} size={13} tone="muted">
            Thiếu bước warm-up: 1–3 phút đầu p99 cao gấp nhiều lần
          </Label>
        </>
      );
      break;
    }
    case 'observe':
      panelTitle = 'Lệnh để tự quan sát';
      panel = <MonoLines x={36} y={200} lines={OBSERVE} size={11.5} gap={19} />;
      break;
    case 'compare':
      panelTitle = `Ai thắng phụ thuộc chương trình sống bao lâu`;
      panel = (
        <>
          {(['aot', 'interp', 'jit'] as Mode[]).map((m, i) => {
            const t = totalMs(m, deopt, D, N);
            const maxT = Math.max(...(['aot', 'interp', 'jit'] as Mode[]).map((mm) => totalMs(mm, deopt, D, N)));
            const w = Math.max(4, (Math.log10(t + 1) / Math.log10(maxT + 1)) * 300);
            return (
              <g key={m} className={`tone-${MODE_TONE[m]}`}>
                <text x={36} y={208 + i * 30} fontSize={13} fontWeight={m === mode ? 700 : 400}>
                  {MODE_SHORT[m]}
                </text>
                <rect x={130} y={195 + i * 30} width={w} height={18} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: m === mode ? 2.5 : 1.2 }} />
                <text x={136 + w} y={208 + i * 30} fontSize={12} className="mono">
                  {fmtMs(t)}
                </text>
              </g>
            );
          })}
          <Label x={36} y={292} size={12} tone="muted">
            tổng = khởi động + {fmtN(N)} lần gọi (thanh theo thang log)
          </Label>
        </>
      );
      break;
    case 'engine':
    default:
      if (mode === 'aot') {
        panelTitle = 'CPU chạy thẳng mã máy';
        panel = (
          <>
            <MonoLines x={36} y={204} lines={ASM.slice(0, 3)} size={11.5} gap={18} />
            <MonoLines x={280} y={204} lines={ASM.slice(3)} size={11.5} gap={18} />
            <Label x={36} y={286} size={13} tone="muted">
              ~6 lệnh máy mỗi dòng · 1 000 dòng ≈ 1 µs
            </Label>
          </>
        );
      } else if (mode === 'interp') {
        panelTitle = 'Eval loop của CPython (viết bằng C)';
        panel = (
          <>
            <MonoLines
              x={36}
              y={200}
              lines={['for (;;) {', '  op = *ip++;       // lấy bytecode', '  switch (op) {     // nhảy tới handler', '    case BINARY_OP: // kiểm kiểu, refcount', '  }', '}']}
              size={11.5}
              gap={16}
              hl={s.tier === 'evalGeneric' ? [3] : []}
              tone="danger"
            />
            <Pill x={380} y={196} text={s.tier === 'evalGeneric' ? 'BINARY_OP generic' : 'đã specialize'} tone={s.tier === 'evalGeneric' ? 'danger' : 'dns'} />
            <Label x={380} y={244} size={13} tone="muted">
              11 bytecode / dòng
            </Label>
            <Label x={380} y={264} size={13} tone="muted">
              ≈ 60 ns / dòng
            </Label>
          </>
        );
      } else {
        panelTitle = s.deopted ? 'Deopt: giả định sai, bỏ mã C2' : 'JIT: leo tầng theo số lần gọi';
        const cnt = Math.min(k, C2_AT);
        const bw = 240;
        panel = (
          <>
            <TierLadder s={s} />
            <text x={36} y={254} fontSize={12} className="mono">
              đếm: {fmtN(k)}
            </text>
            <rect x={130} y={244} width={bw} height={12} rx={4} style={{ fill: 'transparent', stroke: 'var(--line-2)' }} />
            <rect x={130} y={244} width={(Math.log10(cnt + 1) / Math.log10(C2_AT + 1)) * bw} height={12} rx={4} className="tone-app" style={{ fill: 'var(--tone)', opacity: 0.55 }} />
            {[C1_AT, C2_AT].map((t) => (
              <line key={t} x1={130 + (Math.log10(t + 1) / Math.log10(C2_AT + 1)) * bw} x2={130 + (Math.log10(t + 1) / Math.log10(C2_AT + 1)) * bw} y1={240} y2={260} style={{ stroke: 'var(--c-danger)', strokeWidth: 1.5 }} />
            ))}
            <text x={380} y={254} fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
              C1 {C1_AT} · C2 {fmtN(C2_AT)}
            </text>
            <text x={36} y={278} fontSize={12} className="mono">
              {s.compiling ? `luồng biên dịch: đang dịch bằng ${s.compiling}…` : 'luồng biên dịch: rảnh'}
            </text>
            <text x={36} y={296} fontSize={12} className="mono" style={{ fill: s.profile.includes('ListN') ? 'var(--c-danger)' : 'var(--muted)' }}>
              profile: {s.profile || '—'}
            </text>
          </>
        );
      }
  }

  /* Bảng nhúng cho vài panel */
  const tablePanel: Record<string, { title: string; head: string[]; rows: ReactNode[][]; hl: number }> = {
    image: {
      title: 'Image để deploy (ước lượng)',
      head: ['Cách chạy', 'Nền image', 'Kích thước'],
      rows: [
        ['Go (AOT)', 'distroless/static + binary', '~15 MB'],
        ['CPython', 'python:3.12-slim + thư viện', '150–200 MB'],
        ['JVM (JIT)', 'temurin:21-jre + Spring jar', '~300 MB'],
      ],
      hl: ['aot', 'interp', 'jit'].indexOf(mode),
    },
    startup: {
      title: 'Khởi động (ước lượng)',
      head: ['Cách chạy', 'Hello world', 'App backend thật'],
      rows: [
        ['Go (AOT)', '~2 ms', '10–100 ms'],
        ['CPython', '~20 ms', '0,5–2 s (import)'],
        ['JVM (JIT)', '~40 ms', '2–6 s (Spring Boot)'],
      ],
      hl: ['aot', 'interp', 'jit'].indexOf(mode),
    },
    coldstart: {
      title: 'Cold start serverless (bậc độ lớn)',
      head: ['Runtime', 'Cold start', 'Cách giảm'],
      rows: [
        ['Go / Rust', '~100 ms', 'đã nhanh sẵn'],
        ['Python / Node', 'vài trăm ms', 'bớt import lúc khởi tạo'],
        ['Java (Spring)', 'vài giây', 'SnapStart, native image'],
      ],
      hl: ['aot', 'interp', 'jit'].indexOf(mode),
    },
    native: {
      title: 'Cùng app Spring Boot: JVM vs native image',
      head: ['', 'JVM + JIT', 'Native image'],
      rows: [
        ['Khởi động', '2–4 s', '50–100 ms'],
        ['RAM', '300+ MB', '~70–100 MB'],
        ['Throughput đỉnh', 'cao nhất khi đã nóng', 'thấp hơn (trừ khi có PGO)'],
      ],
      hl: -1,
    },
  };
  const tp = tablePanel[s.focus];

  /* ----- Biểu đồ ----- */
  const ticksX = N <= 100 ? [1, 10, 100] : N <= 10000 ? [1, 10, 100, 1000, 10000] : [1, 10, 100, 1000, 10000, 100000, 1000000];

  return (
    <Stage label="Biên dịch, thông dịch và JIT">
      <Label x={20} y={28} size={17} weight={700}>
        cartTotal(1 000 dòng) · {MODE_NAME[mode]}
      </Label>
      <Pill x={940 - textWidth(`lần gọi #${fmtN(k)} / ${fmtN(N)}`) - 14} y={12} text={`lần gọi #${fmtN(k)} / ${fmtN(N)}`} tone={k ? MODE_TONE[mode] : 'muted'} solid={k > 0} />

      {/* Pipeline */}
      {nodes.map(([t, sub], i) => {
        const on = s.active.includes(i);
        const tone: Tone = on ? (s.tier === 'deopt' && i === 5 ? 'danger' : i < bc ? 'kernel' : MODE_TONE[mode]) : 'muted';
        return (
          <g key={`${mode}-${i}`}>
            <Box x={NX(i)} y={42} w={NW} h={64} title={t} sub={sub} tone={tone} active={on} dim={!on && i > s.done} />
            {i < 5 && <Wire from={[NX(i) + NW + 1, 74]} to={[NX(i + 1) - 2, 74]} arrow="end" tone={i < s.done ? 'kernel' : 'muted'} />}
          </g>
        );
      })}
      {mode === 'jit' && s.deopted && <Wire from={[NX(5) + 30, 111]} to={[NX(4) + NW - 30, 111]} arrow="end" tone="danger" />}
      <line x1={20} x2={boundaryX - 6} y1={118} y2={118} className="tone-kernel" style={{ stroke: 'var(--tone)', strokeWidth: 2 }} />
      <line x1={boundaryX + 6} x2={940} y1={118} y2={118} className={`tone-${MODE_TONE[mode]}`} style={{ stroke: 'var(--tone)', strokeWidth: 2 }} />
      <Label x={20} y={134} size={13} tone="kernel">
        {BUILD_LABEL[mode][0]}
      </Label>
      <Label x={boundaryX + 6} y={134} size={13} tone={MODE_TONE[mode]}>
        {BUILD_LABEL[mode][1]}
      </Label>

      {/* Ô giữa */}
      <Box x={20} y={144} w={520} h={162} title={tp ? tp.title : panelTitle} tone={s.focus === 'compare' ? 'ok' : MODE_TONE[mode]} />
      {tp ? (
        <Html x={30} y={176} w={500} h={124}>
          <MiniTable head={tp.head} rows={tp.rows} highlight={tp.hl >= 0 ? [tp.hl] : []} tone={MODE_TONE[mode]} />
        </Html>
      ) : (
        panel
      )}
      <Html x={556} y={144} w={384} h={162}>
        <MiniTable
          title={s.focus === 'compare' ? `Sau ${fmtN(N)} lần gọi` : undefined}
          head={s.focus === 'compare' ? ['Cách chạy', 'Khởi động', 'Lần cuối', 'Tổng'] : ['Chỉ số', mode === 'aot' ? 'Go (AOT)' : mode === 'interp' ? 'CPython' : 'JVM (JIT)']}
          rows={statRows}
          highlight={s.focus === 'compare' ? [['aot', 'interp', 'jit'].indexOf(mode)] : []}
          tone={s.focus === 'compare' ? 'ok' : MODE_TONE[mode]}
        />
      </Html>

      {/* Biểu đồ warm-up */}
      <Label x={20} y={330} size={14} weight={700}>
        Thời gian mỗi lần gọi (thang log)
      </Label>
      {(['aot', 'interp', 'jit'] as Mode[]).map((m, i) => (
        <g key={m} className={`tone-${MODE_TONE[m]}`}>
          <line x1={560 + i * 128} x2={584 + i * 128} y1={325} y2={325} style={{ stroke: 'var(--tone)', strokeWidth: m === mode ? 3.5 : 1.8, strokeDasharray: m === mode ? undefined : '5 4' }} />
          <text x={590 + i * 128} y={330} fontSize={13} fontWeight={m === mode ? 700 : 400}>
            {MODE_SHORT[m]}
          </text>
        </g>
      ))}
      <line x1={X0} x2={X0} y1={YT - 4} y2={YB} style={{ stroke: 'var(--line-2)' }} />
      <line x1={X0} x2={X1} y1={YB} y2={YB} style={{ stroke: 'var(--line-2)' }} />
      {[1, 10, 100].map((v) => (
        <g key={v}>
          <line x1={X0} x2={X1} y1={yOf(v)} y2={yOf(v)} style={{ stroke: 'var(--line-2)', strokeDasharray: '2 5', opacity: 0.7 }} />
          <text x={X0 - 6} y={yOf(v) + 4} textAnchor="end" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
            {v} µs
          </text>
        </g>
      ))}
      {ticksX.map((t) => (
        <text key={t} x={xs(t)} y={YB + 16} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
          {t >= 1000000 ? '1M' : t >= 1000 ? `${t / 1000}k` : t}
        </text>
      ))}
      <Label x={X1} y={532} size={12} anchor="end" tone="muted">
        lần gọi thứ … (thang log) →
      </Label>
      {k > 0 &&
        (['interp', 'jit', 'aot'] as Mode[])
          .filter((m) => m !== mode)
          .concat([mode])
          .map((m) => (
            <path
              key={m}
              d={chartPath(allSegs[m], k, xs)}
              className={`tone-${MODE_TONE[m]}`}
              style={{
                fill: 'none',
                stroke: 'var(--tone)',
                strokeWidth: m === mode ? 3.5 : 1.8,
                strokeDasharray: m === mode ? undefined : '5 4',
                opacity: m === mode ? 1 : 0.6,
              }}
            />
          ))}
      {mode === 'jit' && k >= C1_READY && (
        <text x={xs(C1_READY)} y={yOf(30) - 8} fontSize={11} textAnchor="middle" className="mono tone-app tone-text">
          C1
        </text>
      )}
      {mode === 'jit' && k >= C2_READY && (
        <text x={xs(C2_READY)} y={yOf(3) - 8} fontSize={11} textAnchor="middle" className="mono tone-app tone-text">
          C2
        </text>
      )}
      {mode === 'jit' && deopt && D >= C2_READY && k >= D && (
        <text x={xs(D) - 6} y={yOf(60) - 6} fontSize={11} textAnchor="end" className="mono tone-danger tone-text">
          deopt
        </text>
      )}
      {cur && (
        <g className={`tone-${s.tier === 'deopt' ? 'danger' : MODE_TONE[mode]}`}>
          <circle cx={xs(Math.min(k, N) + 1)} cy={yOf(cur.us)} r={5.5} style={{ fill: 'var(--tone)' }} />
        </g>
      )}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao backend developer cần hiểu chuyện này?</h2>
      <p>
        CPU chỉ chạy được mã máy. Code Go, Python, Java, JavaScript, C# đều phải được dịch ra mã máy, nhưng <b>lúc nào</b> và <b>bằng cách nào</b>{' '}
        thì khác nhau, và khác biệt đó lộ ra trong vận hành: pod Java mới lên có p99 xấu, function serverless Java cold start vài giây, script
        Python tính toán chậm hơn Go vài chục lần, image Docker 15 MB hay 300 MB, benchmark cho kết quả "lạ" vì chưa warm-up.
      </p>

      <h2>Cách hoạt động</h2>
      <h3>Phần chung: lexer → parser → AST</h3>
      <p>
        <b>Lexer</b> cắt chuỗi ký tự thành token (từ khoá, tên, số, toán tử). <b>Parser</b> kiểm tra ngữ pháp và dựng <b>AST</b>, cây thể hiện
        cấu trúc chương trình. Lỗi cú pháp bị bắt ở hai bước này, trước khi chạy dòng nào.
      </p>
      <h3>Biên dịch trước (AOT)</h3>
      <p>
        Go, Rust, C/C++, C# NativeAOT: compiler kiểm kiểu, tối ưu (inline, giữ biến trong thanh ghi, bỏ kiểm tra thừa) rồi sinh mã máy cho đúng một
        kiến trúc, link thành file thực thi. Lúc chạy không còn compiler: khởi động nhanh, hiệu năng ổn định ngay từ request đầu.
      </p>
      <h3>Thông dịch bytecode</h3>
      <p>
        CPython dịch AST ra <b>bytecode</b> (cache trong <code>__pycache__</code>), rồi <b>eval loop</b> viết bằng C đọc từng lệnh, nhảy tới đoạn
        code xử lý tương ứng. Vì kiểu động, mỗi phép tính phải kiểm kiểu lúc chạy. Từ 3.11, CPython <i>specialize</i> lệnh theo kiểu hay gặp (nhanh
        hơn ~25%), nhưng vẫn là thông dịch. Python 3.13 có JIT thử nghiệm, mặc định tắt.
      </p>
      <h3>JIT nhiều tầng</h3>
      <ul>
        <li>
          <b>JVM HotSpot</b>: tầng 0 thông dịch + đếm; C1 (tầng 3) dịch nhanh, vẫn ghi profile; C2 (tầng 4) tối ưu mạnh theo profile. Ngưỡng mặc
          định cỡ 200 và 5 000 lần gọi, vòng lặp dài được đếm theo back-edge và dịch giữa chừng (OSR).
        </li>
        <li>
          <b>V8 (Node.js)</b>: Ignition (thông dịch bytecode) → Sparkplug (baseline) → Maglev → TurboFan (tối ưu mạnh). Dùng <i>hidden class</i> và
          inline cache để đoán hình dạng object.
        </li>
        <li>
          <b>.NET</b>: tiered compilation: Tier0 dịch nhanh không tối ưu, hàm được gọi ~30 lần thì lên Tier1; từ .NET 8 bật Dynamic PGO mặc định.
          ReadyToRun cho phép biên dịch sẵn một phần để khởi động nhanh hơn.
        </li>
      </ul>
      <h3>Deoptimization</h3>
      <p>
        Tối ưu mạnh dựa trên <b>giả định</b> từ profile ("object này luôn là class X", "số này luôn là số nguyên nhỏ"). Mã tối ưu đặt guard rẻ tiền
        để kiểm tra giả định; sai thì bỏ mã tối ưu, quay về thông dịch, ghi profile mới rồi dịch lại. Kết quả vẫn đúng, chỉ chậm một lúc.
      </p>

      <h2>So sánh</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>AOT (Go, Rust)</th>
            <th>Thông dịch (CPython)</th>
            <th>JIT (JVM, V8, .NET)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Mã máy tạo lúc</td>
            <td>build</td>
            <td>không bao giờ (cho code của bạn)</td>
            <td>lúc chạy, cho hàm nóng</td>
          </tr>
          <tr>
            <td>Khởi động</td>
            <td>ms</td>
            <td>chục ms → giây (import)</td>
            <td>chục ms → giây (Spring)</td>
          </tr>
          <tr>
            <td>Code tính toán nặng</td>
            <td>nhanh ngay</td>
            <td>chậm 20–100 lần</td>
            <td>chậm lúc đầu, rồi ngang AOT</td>
          </tr>
          <tr>
            <td>Tối ưu theo dữ liệu thật</td>
            <td>không (trừ PGO lúc build)</td>
            <td>specialize nhẹ</td>
            <td>có (profile)</td>
          </tr>
          <tr>
            <td>Image để deploy</td>
            <td>nhỏ (binary)</td>
            <td>runtime + mã nguồn</td>
            <td>runtime + bytecode</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp và hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Java chậm vì thông dịch".</b> Chỉ đúng trong vài giây đầu. Code nóng chạy bằng mã máy C2, ngang C/Go trong nhiều trường hợp.
        </li>
        <li>
          <b>"Python thuần thông dịch".</b> Nó biên dịch ra bytecode rồi thông dịch bytecode. Code gọi thư viện C (numpy, driver DB) chạy ở tốc độ
          C; chỉ vòng lặp Python thuần mới chậm.
        </li>
        <li>
          <b>Benchmark không warm-up.</b> Đo 10 lần gọi đầu của Java/Node là đo bộ thông dịch. Dùng JMH, BenchmarkDotNet, hoặc ít nhất chạy bỏ vài
          nghìn lần trước khi đo.
        </li>
        <li>
          <b>Kiểu TypeScript tồn tại lúc chạy.</b> Không: <code>tsc</code> xoá hết kiểu. JSON sai kiểu vẫn lọt vào hàm, cần validate (zod, class-validator).
        </li>
        <li>
          <b>Cấp CPU limit thấp cho pod Java.</b> Luồng JIT và GC cần CPU lúc khởi động; bị throttle thì warm-up kéo dài nhiều phút.
        </li>
        <li>
          <b>Nghĩ AOT luôn nhanh hơn JIT.</b> Lúc khởi động thì đúng. Ở trạng thái ổn định, JIT có profile thật nên đôi khi tối ưu tốt hơn; khác
          biệt lớn hơn thường đến từ cách bố trí dữ liệu và GC (xem <a href="#/lesson/garbage-collection">Garbage collection</a>).
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          Pod Java mới: <code>startupProbe</code> + <code>readinessProbe</code> sau warm-up, cho đủ CPU, slow start ở load balancer. Xem{' '}
          <a href="#/lesson/k8s-ingress-hpa">Ingress & HPA</a>.
        </li>
        <li>
          Image: Go/Rust dùng <code>distroless</code>/<code>scratch</code>; Java dùng <code>jlink</code> hoặc native image. Xem{' '}
          <a href="#/lesson/docker-image">Docker image</a>.
        </li>
        <li>
          Serverless/CLI: ưu tiên runtime khởi động nhanh, hoặc SnapStart / native image cho Java.
        </li>
        <li>
          Mã máy chạy trên CPU thế nào: <a href="#/lesson/instruction-cycle">Chu trình lệnh</a>, <a href="#/lesson/cpu-pipeline">Pipeline CPU</a>.
          Đo hàm nào tốn CPU: <a href="#/lesson/profiling">Profiling</a>.
        </li>
      </ul>
      <pre>
        <code>{`python3 -m dis app.py                      # bytecode CPython
javap -c -p Cart.class                     # bytecode JVM
java -XX:+PrintCompilation -jar app.jar    # JIT dịch hàm nào, tầng mấy, deopt
node --trace-opt --trace-deopt app.js      # V8 tối ưu / bỏ tối ưu
go build -gcflags=-S . 2>&1 | less         # mã máy Go
time ./app ; time python3 app.py ; time java -jar app.jar   # so khởi động`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'compile-interpret',
  section: 'runtime',
  order: 401,
  level: 'Fresher',
  title: 'Biên dịch, thông dịch, bytecode & JIT',
  short: 'Compile & JIT',
  summary:
    'Cùng một hàm chạy qua compiler, interpreter, bytecode JVM và JIT: vì sao Go khởi động nhanh, Java cần warm-up, còn Node.js chậm lúc đầu rồi nhanh dần.',
  code: [
    { name: 'cart', lang: 'go', source: '', variants: CART, caption: 'Hàm nóng cartTotal và handler gọi nó' },
    { name: 'pipeline', lang: 'text', source: PIPE, caption: 'Cùng vòng lặp qua token, AST, bytecode, mã máy; lệnh build/chạy' },
    { name: 'deploy', lang: 'yaml', source: DEPLOY, caption: 'Kubernetes: chờ JVM warm-up rồi mới nhận traffic' },
  ],
  inputs: [
    {
      key: 'mode',
      label: 'Cách chạy',
      type: 'select',
      options: [
        { value: 'aot', label: 'Biên dịch trước (AOT): Go' },
        { value: 'interp', label: 'Thông dịch: CPython' },
        { value: 'jit', label: 'JIT: JVM HotSpot' },
      ],
    },
    {
      key: 'calls',
      label: 'Số lần gọi hàm',
      type: 'select',
      options: [
        { value: '100', label: '100 (script, CLI, serverless)' },
        { value: '10000', label: '10 000' },
        { value: '1000000', label: '1 000 000 (server chạy lâu)' },
      ],
    },
    { key: 'deopt', label: 'Đổi kiểu dữ liệu giữa chừng (ở 80% số lần gọi)', type: 'toggle', hint: 'JIT: deopt; CPython: mất specialize; Go: lỗi lúc decode' },
  ],
  defaults: { mode: 'jit', calls: '10000', deopt: false },
  build,
  View,
  Explain,
  legend: [
    { tone: 'kernel', label: 'Lúc build' },
    { tone: 'hw', label: 'Go (AOT)' },
    { tone: 'dns', label: 'CPython (thông dịch)' },
    { tone: 'app', label: 'JVM (JIT)' },
    { tone: 'danger', label: 'Deopt / lệnh generic' },
  ],
};

export default lesson;
