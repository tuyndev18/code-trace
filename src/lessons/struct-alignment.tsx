import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, MiniTable, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type FK = 'active' | 'id' | 'deleted' | 'qty';
interface Field {
  key: FK | 'hdr';
  name: string;
  type: string;
  size: number;
  align: number;
  tone: Tone;
  short: string;
}
const FIELDS: Record<FK | 'hdr', Field> = {
  active: { key: 'active', name: 'active', type: 'bool', size: 1, align: 1, tone: 'app', short: 'act' },
  id: { key: 'id', name: 'id', type: 'int64', size: 8, align: 8, tone: 'net', short: 'id' },
  deleted: { key: 'deleted', name: 'deleted', type: 'bool', size: 1, align: 1, tone: 'dns', short: 'del' },
  qty: { key: 'qty', name: 'qty', type: 'int32', size: 4, align: 4, tone: 'hw', short: 'qty' },
  hdr: { key: 'hdr', name: 'header', type: 'mark + klass', size: 12, align: 8, tone: 'kernel', short: 'hdr' },
};

interface Seg {
  name: string;
  short: string;
  start: number;
  len: number;
  tone: Tone;
  pad?: boolean;
}
interface Bar {
  label: string;
  mb: number;
  tone: Tone;
}
interface Line {
  text: string;
  tone?: Tone;
}
interface S {
  gridTitle: string;
  segs: Seg[];
  rows: number;
  hlSeg: string | null;
  sizeLine: Line | null;
  table: string[][];
  tableHl: number;
  calcTitle: string;
  calc: Line[];
  bars: Bar[];
  barsTitle: string;
}

const N = 10_000_000;
const mb = (bytes: number) => Math.round((bytes * N) / 1e6 * 10) / 10;
const fmtMB = (v: number) => (v >= 100 ? `${Math.round(v)} MB` : `${v} MB`);

interface Placement {
  f: Field;
  off: number;
  pad: number;
}
function sequential(order: FK[]) {
  let off = 0;
  const out: Placement[] = [];
  for (const k of order) {
    const f = FIELDS[k];
    const pad = (f.align - (off % f.align)) % f.align;
    off += pad;
    out.push({ f, off, pad });
    off += f.size;
  }
  const tail = (8 - (off % 8)) % 8;
  return { placements: out, end: off, tail, size: off + tail };
}

const ORDER: SourceOrder = {
  naive: ['active', 'id', 'deleted', 'qty'],
  sorted: ['id', 'qty', 'active', 'deleted'],
};
type SourceOrder = Record<'naive' | 'sorted', FK[]>;

const ORDERCACHE: CodeFile['variants'] = {
  go: {
    file: 'order_cache.go',
    source: `// order_cache.go: cache 10 triệu đơn hàng trong RAM
package cache

import (
	"fmt"
	"unsafe"
)

type Order struct { «struct»
	Active  bool  // 1 byte «active»
	ID      int64 // 8 byte, offset phải chia hết cho 8 «id»
	Deleted bool  // 1 byte «deleted»
	Qty     int32 // 4 byte, offset phải chia hết cho 4 «qty»
}

var orders []Order // mảng giá trị: các phần tử nằm sát nhau «cache»

func Load(n int) {
	orders = make([]Order, 0, n) «fill»
	fmt.Println("sizeof =", unsafe.Sizeof(Order{}))        // 24 «size»
	fmt.Println("offset ID =", unsafe.Offsetof(Order{}.ID)) // 8 «size»
}`,
  },
  node: {
    file: 'orderCache.ts',
    source: `// orderCache.ts: cache 10 triệu đơn hàng trong RAM
class Order { «struct»
  constructor(
    public active: boolean,  // ô tagged 4 byte (V8 pointer compression) «active»
    public id: number,       // > 2^31 → HeapNumber riêng trên heap «id»
    public deleted: boolean, «deleted»
    public qty: number,      // Smi: số nguyên nhỏ, nằm ngay trong object «qty»
  ) {}
}

// Mảng chứa con trỏ; mỗi Order là object riêng có header (map, properties, elements)
const orders: Order[] = []; «cache»

export function load(n: number) {
  for (let i = 0; i < n; i++) orders.push(new Order(true, 9e12 + i, false, 1)); «fill»
  // Đo thật: node --expose-gc, gọi gc() rồi so heapUsed trước/sau «size»
  console.log(process.memoryUsage().heapUsed); «size»
}`,
  },
  java: {
    file: 'OrderCache.java',
    source: `// OrderCache.java: cache 10 triệu đơn hàng trong RAM
import java.util.ArrayList;
import java.util.List;
import org.openjdk.jol.info.ClassLayout;

public class OrderCache {
  static final class Order { «struct»
    boolean active;  // JVM tự xếp lại field, «active»
    long id;         // không theo thứ tự khai báo «id»
    boolean deleted; «deleted»
    int qty; «qty»
  }

  // Mỗi phần tử: tham chiếu 4 byte + một object 32 byte nằm rời trên heap
  private final List<Order> orders = new ArrayList<>(); «cache»

  public void load(int n) {
    for (int i = 0; i < n; i++) orders.add(new Order()); «fill»
    // JOL in layout thật: header, offset từng field, padding
    System.out.println(ClassLayout.parseClass(Order.class).toPrintable()); «size»
  }
}`,
  },
  csharp: {
    file: 'OrderCache.cs',
    source: `// OrderCache.cs: cache 10 triệu đơn hàng trong RAM
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

[StructLayout(LayoutKind.Sequential)] // struct: giữ thứ tự khai báo «struct»
public struct Order
{
    public bool Active;   // 1 byte «active»
    public long Id;       // 8 byte, offset chia hết cho 8 «id»
    public bool Deleted;  // 1 byte «deleted»
    public int Qty;       // 4 byte «qty»
}

public static class OrderCache
{
    // Mảng struct: phần tử nằm liền nhau, không có header cho từng phần tử
    static Order[] _orders = []; «cache»

    public static void Load(int n)
    {
        _orders = new Order[n]; «fill»
        Console.WriteLine(Unsafe.SizeOf<Order>()); // 24 «size»
    }
}`,
  },
  rust: {
    file: 'order_cache.rs',
    source: `// order_cache.rs: cache 10 triệu đơn hàng trong RAM
use std::mem::{align_of, size_of};

// repr(C): giữ thứ tự như C. Bỏ dòng này thì Rust tự xếp lại field
#[repr(C)] «struct»
struct Order {
    active: bool,  // 1 byte «active»
    id: i64,       // 8 byte, align 8 «id»
    deleted: bool, // 1 byte «deleted»
    qty: i32,      // 4 byte, align 4 «qty»
}

pub fn load(n: usize) -> Vec<Order> {
    let orders: Vec<Order> = Vec::with_capacity(n); // phần tử liền nhau «cache,fill»
    println!("size={} align={}", size_of::<Order>(), align_of::<Order>()); // 24 8 «size»
    orders
}`,
  },
};

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const layout = (String(inputs.layout ?? 'naive') === 'sorted' ? 'sorted' : 'naive') as 'naive' | 'sorted';
  const rt = String(inputs.runtime ?? 'go') as 'go' | 'rust' | 'java';
  const decl = ORDER[layout];
  const declText = decl.map((k) => `${FIELDS[k].type} ${FIELDS[k].name}`).join('; ');

  // Thứ tự đặt thật trong bộ nhớ
  let placements: Placement[];
  let size: number;
  let tail: number;
  let end: number;
  if (rt === 'java') {
    placements = [
      { f: FIELDS.hdr, off: 0, pad: 0 },
      { f: FIELDS.qty, off: 12, pad: 0 },
      { f: FIELDS.id, off: 16, pad: 0 },
      { f: FIELDS.active, off: 24, pad: 0 },
      { f: FIELDS.deleted, off: 25, pad: 0 },
    ];
    end = 26;
    tail = 6;
    size = 32;
  } else {
    const order = rt === 'rust' ? [...decl].sort((a, b) => FIELDS[b].align - FIELDS[a].align) : decl;
    const L = sequential(order);
    placements = L.placements;
    size = L.size;
    tail = L.tail;
    end = L.end;
  }
  const padTotal = size - 14 - (rt === 'java' ? 12 : 0);
  const elem = rt === 'java' ? size + 4 : size; // Java: + tham chiếu 4 byte trong mảng
  const rtName = rt === 'go' ? 'Go struct' : rt === 'rust' ? 'Rust (repr mặc định)' : 'Java object';
  const other = sequential(ORDER[layout === 'naive' ? 'sorted' : 'naive']);

  const tableRows = (offs: Record<string, number>) => {
    const keys: (FK | 'hdr')[] = rt === 'java' ? ['hdr', ...decl] : decl;
    return keys.map((k) => {
      const f = FIELDS[k];
      return [f.name, f.type, String(f.size), String(f.align), offs[k] !== undefined ? String(offs[k]) : '?'];
    });
  };
  const tableIdx = (k: FK | 'hdr') => (rt === 'java' ? ['hdr', ...decl] : decl).indexOf(k);
  const offs: Record<string, number> = {};

  const r = recorder<S>({
    gridTitle: `Bộ nhớ của 1 Order (${rtName})`,
    segs: [],
    rows: Math.max(3, Math.ceil(size / 8)),
    hlSeg: null,
    sizeLine: null,
    table: tableRows({}),
    tableHl: -1,
    calcTitle: 'Phép tính',
    calc: [],
    bars: [],
    barsTitle: '10 triệu phần tử trong cache',
  });

  r.step(
    {
      title: 'Cache 10 triệu đơn hàng: ước lượng 140 MB?',
      note: (
        <>
          <p>
            Service đơn hàng giữ 10 triệu <code>Order</code> trong RAM để trả lời API trong vài micro giây. Struct có 4 field:{' '}
            <code>{declText}</code>. Cộng tay: 1 + 8 + 1 + 4 = <b>14 byte</b>, nhân 10 triệu là 140 MB. Team xin pod 512 MiB và yên tâm.
          </p>
          <p>Con số thật lại khác. Ta xếp từng field vào bộ nhớ để xem vì sao.</p>
        </>
      ),
      code: 'cache:@struct',
      log: log.app('ước lượng: 14 B × 10M = 140 MB'),
    },
    (s) => {
      s.calc = [{ text: '1 + 8 + 1 + 4 = 14 byte dữ liệu' }, { text: '14 B × 10 000 000 = 140 MB', tone: 'muted' }];
      s.bars = [{ label: 'ước lượng (cộng tay 14 B)', mb: 140, tone: 'muted' }];
    },
  );

  r.step(
    {
      title: 'Quy tắc căn lề (alignment)',
      note: (
        <>
          <p>
            CPU đọc RAM theo khối (8 byte, rồi cả cache line 64 byte). Một field <b>k byte</b> phải bắt đầu ở offset <b>chia hết cho k</b>{' '}
            (int64 ở 0, 8, 16…; int32 ở 0, 4, 8…). Nhờ vậy nó không bao giờ vắt qua hai khối và đọc được bằng một lệnh.
          </p>
          <p>
            Nếu không căn: x86 vẫn chạy nhưng chậm hơn khi vắt qua cache line, một số CPU ARM cũ báo lỗi bus, và thao tác atomic trên
            int64 lệch lề có thể panic (Go trên 32 bit: <code>atomic.AddInt64</code> yêu cầu căn 8 byte). Compiler tự chèn{' '}
            <b>padding</b> để giữ quy tắc này.
          </p>
        </>
      ),
      log: log.os('align(T) = size(T) với kiểu nguyên thuỷ'),
    },
    (s) => {
      s.calc = [
        { text: 'bool → offset bất kỳ · int32 → chia hết cho 4' },
        { text: 'int64 → chia hết cho 8 · thiếu thì chèn padding', tone: 'muted' },
      ];
    },
  );

  if (rt === 'rust') {
    r.step(
      {
        title: 'Rust tự xếp lại field',
        note: (
          <p>
            Với <code>repr(Rust)</code> mặc định, compiler được phép đổi thứ tự field trong bộ nhớ và thường xếp field căn lề lớn trước:
            id, qty, rồi hai bool. Thứ tự bạn viết trong code không quyết định layout. Chỉ khi thêm <code>#[repr(C)]</code> (để truyền qua
            FFI hay ghi ra file) thì thứ tự mới được giữ nguyên.
          </p>
        ),
        code: 'cache:@struct',
        log: log.os('repr(Rust): sắp theo alignment giảm dần'),
      },
      (s) => {
        s.calc = [{ text: 'repr(Rust): compiler chọn thứ tự' }, { text: 'id(8) → qty(4) → active(1) → deleted(1)', tone: 'muted' }];
      },
    );
  }
  if (rt === 'java') {
    r.step(
      {
        title: 'Java: mỗi object có header 12 byte',
        note: (
          <p>
            Trên HotSpot 64 bit (compressed class pointers, mặc định khi heap &lt; 32 GB), mỗi object bắt đầu bằng <b>mark word 8 byte</b>{' '}
            (hash, trạng thái khoá, tuổi GC) và <b>class pointer 4 byte</b>. 12 byte này có ở mọi object, kể cả một <code>Integer</code>{' '}
            chỉ chứa 4 byte dữ liệu.
          </p>
        ),
        code: 'cache:@struct',
        log: log.os('header = mark word 8 + klass 4 = 12 B'),
      },
      (s) => {
        offs.hdr = 0;
        s.segs.push({ name: 'header', short: 'hdr', start: 0, len: 12, tone: 'kernel' });
        s.hlSeg = 'header';
        s.table = tableRows(offs);
        s.tableHl = tableIdx('hdr');
        s.calc = [{ text: 'mark word 8 B + class pointer 4 B = 12 B' }, { text: 'mọi object đều có, dữ liệu bắt đầu từ offset 12', tone: 'muted' }];
      },
    );
    r.step(
      {
        title: 'JVM tự xếp field để lấp chỗ trống',
        note: (
          <p>
            JVM không giữ thứ tự khai báo. Nó đặt <code>qty</code> (int, 4 byte) vào đúng khe 12–15 còn trống sau header, rồi{' '}
            <code>id</code> (long) ở 16 cho đúng căn 8, sau cùng là hai boolean. Viết field theo thứ tự nào thì kết quả cũng như nhau.
          </p>
        ),
        code: 'cache:@qty,@id',
        log: log.os('qty@12 (lấp khe), id@16'),
      },
      (s) => {
        offs.qty = 12;
        offs.id = 16;
        s.segs.push({ name: 'qty', short: 'qty', start: 12, len: 4, tone: 'hw' }, { name: 'id', short: 'id', start: 16, len: 8, tone: 'net' });
        s.hlSeg = 'id';
        s.table = tableRows(offs);
        s.tableHl = tableIdx('id');
        s.calc = [{ text: 'qty → 12 (khe sau header) · id → 16 (chia hết 8)' }, { text: 'thứ tự khai báo không quan trọng', tone: 'muted' }];
      },
    );
    r.step(
      {
        title: 'Hai boolean ở 24 và 25',
        note: <p>Hai boolean, mỗi cái 1 byte, đặt liền nhau ở offset 24 và 25. Dữ liệu kết thúc ở byte 26.</p>,
        code: 'cache:@active,@deleted',
        log: log.os('active@24, deleted@25'),
      },
      (s) => {
        offs.active = 24;
        offs.deleted = 25;
        s.segs.push({ name: 'active', short: 'act', start: 24, len: 1, tone: 'app' }, { name: 'deleted', short: 'del', start: 25, len: 1, tone: 'dns' });
        s.hlSeg = 'deleted';
        s.table = tableRows(offs);
        s.tableHl = tableIdx('deleted');
        s.calc = [{ text: 'header 12 + dữ liệu 14 = 26 byte đã dùng' }];
      },
    );
  } else {
    for (const p of placements) {
      const f = p.f;
      const k = f.key as FK;
      r.step(
        {
          title: p.pad
            ? `${f.name} (${f.type}) cần offset chia hết cho ${f.align}: chèn ${p.pad} byte padding`
            : `${f.name} (${f.type}) đặt ở offset ${p.off}`,
          note: p.pad ? (
            <p>
              Con trỏ đang ở offset {p.off - p.pad}, không chia hết cho {f.align}. Compiler chèn <b>{p.pad} byte padding</b> (bỏ trống,
              không ai dùng) rồi đặt <code>{f.name}</code> ở offset {p.off}. {p.pad >= 4 ? 'Gần một nửa word bị lãng phí chỉ vì thứ tự field.' : ''}
            </p>
          ) : (
            <p>
              Offset {p.off} {f.align > 1 ? `chia hết cho ${f.align}` : '(bool căn 1 byte, đặt đâu cũng được)'}, nên{' '}
              <code>{f.name}</code> ({f.size} byte) nằm ngay tại đó, không cần padding.
            </p>
          ),
          code: `cache:@${k}`,
          log: p.pad ? log.warn(`+${p.pad} B padding, ${f.name}@${p.off}`) : log.os(`${f.name}@${p.off}`),
        },
        (s) => {
          if (p.pad) s.segs.push({ name: `pad-${f.name}`, short: 'pad', start: p.off - p.pad, len: p.pad, tone: 'danger', pad: true });
          s.segs.push({ name: f.name, short: f.short, start: p.off, len: f.size, tone: f.tone });
          offs[k] = p.off;
          s.hlSeg = f.name;
          s.table = tableRows(offs);
          s.tableHl = tableIdx(k);
          s.calc = [
            { text: `${f.name}: offset ${p.off}${p.pad ? ` (sau ${p.pad} byte padding)` : ''}, kết thúc ở ${p.off + f.size}` },
          ];
        },
      );
    }
  }

  r.step(
    {
      title: tail ? `Padding cuối: làm tròn ${end} → ${size} byte` : `Kích thước ${size} byte, đã là bội của 8`,
      note: (
        <p>
          Kích thước struct phải là bội của alignment lớn nhất trong nó (8, vì có int64{rt === 'java' ? '; JVM còn căn mọi object theo 8 byte' : ''}
          ). Lý do: trong mảng, phần tử thứ hai bắt đầu ngay sau phần tử đầu; nếu kích thước là {end}, <code>id</code> của phần tử thứ hai
          sẽ lệch lề. {tail ? `Vì vậy thêm ${tail} byte padding ở cuối.` : 'Ở đây dữ liệu kết thúc đúng ở bội của 8 nên không cần thêm.'}
        </p>
      ),
      code: 'cache:@struct',
      log: tail ? log.warn(`+${tail} B padding cuối → ${size} B`) : log.os(`size = ${size} B`),
    },
    (s) => {
      if (tail) s.segs.push({ name: 'pad-tail', short: 'pad', start: end, len: tail, tone: 'danger', pad: true });
      s.hlSeg = tail ? 'pad-tail' : null;
      s.tableHl = -1;
      s.calc = [{ text: `dữ liệu kết thúc ở ${end} → làm tròn lên bội của 8 = ${size}` }];
    },
  );

  r.step(
    {
      title: `Kết quả: ${size} byte, ${padTotal} byte padding`,
      note: (
        <>
          <p>
            Một Order chiếm <b>{size} byte</b>: 14 byte dữ liệu
            {rt === 'java' ? ', 12 byte header' : ''} và {padTotal} byte padding ({Math.round((padTotal / size) * 100)}% là lỗ trống).
          </p>
          <p>
            Đừng đoán, hãy đo: Go <code>unsafe.Sizeof</code>, Rust <code>size_of::&lt;Order&gt;()</code>, C#{' '}
            <code>Unsafe.SizeOf&lt;Order&gt;()</code>, Java dùng thư viện JOL (<code>ClassLayout.parseClass</code>) để in header, offset
            và padding.
          </p>
        </>
      ),
      code: 'cache:@size',
      log: log.app(`sizeof(Order) = ${size}`),
    },
    (s) => {
      s.hlSeg = null;
      s.sizeLine = {
        text: `${size} byte = 14 dữ liệu${rt === 'java' ? ' + 12 header' : ''} + ${padTotal} padding (${Math.round((padTotal / size) * 100)}%)`,
        tone: padTotal >= 6 ? 'danger' : 'ok',
      };
      s.calc = [
        { text: rt === 'java' ? 'JOL: OBJECT SIZE 32 BYTES (6 B gap ở cuối)' : `unsafe.Sizeof(Order{}) = ${size}` },
        { text: 'kiểm chứng bằng công cụ, không cộng tay', tone: 'muted' },
      ];
    },
  );

  r.step(
    {
      title: `10 triệu phần tử: ${fmtMB(mb(elem))}`,
      note: (
        <p>
          {rt === 'java' ? (
            <>
              <code>ArrayList&lt;Order&gt;</code> giữ 10 triệu <b>tham chiếu</b> 4 byte (40 MB), mỗi tham chiếu trỏ tới một object 32 byte
              nằm rời trên heap (320 MB). Tổng {fmtMB(mb(elem))}, gấp {(elem / 14).toFixed(1)} lần ước lượng.
            </>
          ) : (
            <>
              Mảng giá trị đặt các phần tử sát nhau, mỗi cái {size} byte: {fmtMB(mb(size))}.{' '}
              {size > 16 ? `Hơn ước lượng ${fmtMB(mb(size - 14))} chỉ vì padding.` : 'Chỉ hơn ước lượng 20 MB: padding còn rất ít.'}
            </>
          )}
        </p>
      ),
      code: 'cache:@cache,@fill',
      log: log.app(`10M × ${elem} B = ${fmtMB(mb(elem))}`),
    },
    (s) => {
      s.bars = [
        { label: 'ước lượng (cộng tay 14 B)', mb: 140, tone: 'muted' },
        { label: `thực tế: ${rtName}`, mb: mb(elem), tone: elem > 16 ? 'danger' : 'ok' },
      ];
    },
  );

  if (rt === 'go') {
    const better = layout === 'naive';
    r.step(
      {
        title: better ? `Xếp lại field: còn ${other.size} byte` : `Nếu viết ngây thơ: ${other.size} byte`,
        note: better ? (
          <>
            <p>
              Đổi thứ tự thành <code>int64 id; int32 qty; bool active; bool deleted</code> (lớn trước, nhỏ sau): id ở 0, qty ở 8, hai bool ở
              12 và 13, chỉ 2 byte padding cuối. Còn <b>{other.size} byte</b>, tiết kiệm {fmtMB(mb(size - other.size))} cho 10 triệu phần
              tử, không sửa logic nào.
            </p>
            <p>
              Linter <code>fieldalignment</code> (golang.org/x/tools) báo tự động: <i>struct of size 24 could be 16</i>. Thử Inputs{' '}
              <b>Thứ tự field</b> = đã sắp xếp để xem từng bước.
            </p>
          </>
        ) : (
          <p>
            Bạn đang xem bản đã sắp xếp. Nếu viết theo thứ tự &quot;tự nhiên&quot; <code>bool active; int64 id; bool deleted; int32 qty</code>,
            mỗi phần tử thành {other.size} byte và cache tốn thêm {fmtMB(mb(other.size - size))}. Đây là lý do các codebase Go lớn bật
            linter <code>fieldalignment</code> cho struct nằm trong mảng/cache.
          </p>
        ),
        code: 'cache:@struct',
        log: better ? log.ok(`sắp lại: ${size} → ${other.size} B`) : log.warn(`thứ tự ngây thơ: ${other.size} B`),
      },
      (s) => {
        s.gridTitle = better ? '1 Order sau khi xếp lại field' : '1 Order nếu viết thứ tự ngây thơ';
        s.segs = [];
        for (const p of other.placements) {
          if (p.pad) s.segs.push({ name: `pad-${p.f.name}`, short: 'pad', start: p.off - p.pad, len: p.pad, tone: 'danger', pad: true });
          s.segs.push({ name: p.f.name, short: p.f.short, start: p.off, len: p.f.size, tone: p.f.tone });
        }
        if (other.tail) s.segs.push({ name: 'pad-tail', short: 'pad', start: other.end, len: other.tail, tone: 'danger', pad: true });
        const pad2 = other.size - 14;
        s.sizeLine = { text: `${other.size} byte = 14 dữ liệu + ${pad2} padding`, tone: pad2 >= 6 ? 'danger' : 'ok' };
        s.bars.push({ label: better ? 'sau khi xếp lại field' : 'nếu viết thứ tự ngây thơ', mb: mb(other.size), tone: better ? 'ok' : 'danger' });
      },
    );
  } else {
    r.step(
      {
        title: 'Ở runtime này, thứ tự khai báo không đổi gì',
        note:
          rt === 'rust' ? (
            <p>
              Rust đã tự xếp lại nên dù viết thứ tự nào cũng là 16 byte. Nhưng code mẫu có <code>#[repr(C)]</code>: dòng đó ép giữ thứ tự,
              và với thứ tự ngây thơ, Order lại thành 24 byte. Chỉ dùng <code>repr(C)</code> khi thật sự cần layout cố định (FFI, ghi
              thẳng ra file/mmap).
            </p>
          ) : (
            <p>
              JVM (và CLR với <code>class</code>) tự xếp field nên đổi thứ tự trong code không tiết kiệm được byte nào. Ở Java, thứ tốn
              kém là <b>header 12 byte và tham chiếu</b> của mỗi object, không phải padding giữa field. Muốn giảm, phải đổi cách lưu
              (bước sau).
            </p>
          ),
        code: 'cache:@struct',
        log: log.os(rt === 'rust' ? 'repr(Rust): 16 B · repr(C) thứ tự ngây thơ: 24 B' : 'JVM: field order không ảnh hưởng'),
      },
      (s) => {
        s.calc = [
          rt === 'rust'
            ? { text: 'repr(Rust): 16 B · #[repr(C)] + thứ tự ngây thơ: 24 B' }
            : { text: 'Java/.NET class: runtime tự xếp field' },
          { text: rt === 'rust' ? 'repr(C) chỉ khi cần layout cố định' : 'chi phí chính: header + tham chiếu', tone: 'muted' },
        ];
      },
    );
  }

  r.step(
    {
      title: 'Cái giá của object rời và boxing',
      note: (
        <>
          <p>
            Cùng dữ liệu, cách lưu quyết định RAM nhiều hơn padding. Go <code>[]*Order</code>: con trỏ 8 byte + object 24 byte rời rạc, GC phải
            quét 10 triệu con trỏ mỗi chu kỳ. Java <code>ArrayList&lt;Order&gt;</code>: tham chiếu + object có header.
          </p>
          <p>
            Tệ nhất là <code>HashMap&lt;Long, Order&gt;</code>: mỗi entry thêm một <code>HashMap.Node</code> 32 byte, một{' '}
            <code>Long</code> boxing 24 byte (12 header + 8 dữ liệu + 4 padding) và ô bảng băm: gần <b>95 byte/entry</b>, khoảng 950 MB
            cho 10 triệu đơn. Đó là lúc &quot;cache 140 MB&quot; làm pod 512 MiB bị OOMKilled.
          </p>
        </>
      ),
      code: 'cache:@cache',
      log: log.warn('HashMap<Long,Order>: ~95 B/entry → ~950 MB'),
    },
    (s) => {
      s.barsTitle = '10 triệu phần tử: cách lưu quyết định RAM';
      s.bars = [
        { label: 'Go []Order (đã xếp lại)', mb: 160, tone: 'ok' },
        { label: 'Go []*Order (con trỏ)', mb: 320, tone: 'kernel' },
        { label: 'Java ArrayList<Order>', mb: 360, tone: 'kernel' },
        { label: 'Java HashMap<Long, Order>', mb: 950, tone: 'danger' },
      ];
      s.calc = [
        { text: 'Long boxing: 12 header + 8 + 4 pad = 24 B' },
        { text: 'HashMap.Node 32 + Long 24 + Order 32 + ô bảng ≈ 95 B', tone: 'danger' },
      ];
    },
  );

  r.step(
    {
      title: 'Struct of arrays: mảng nguyên thuỷ',
      note: (
        <>
          <p>
            Khi cần giữ hàng chục triệu bản ghi, tách thành các mảng nguyên thuỷ song song: <code>long[] ids</code>, <code>int[] qty</code>,
            và một bitset cho hai cờ. Không header, không tham chiếu, không padding: 8 + 4 byte + 2 bit ≈ <b>12,25 byte/đơn</b>.
          </p>
          <p>
            Tra cứu theo id thì giữ mảng <code>ids</code> đã sắp xếp và tìm nhị phân, hoặc dùng map nguyên thuỷ (fastutil{' '}
            <code>Long2IntOpenHashMap</code>, Go map[int64]int32) trỏ vào chỉ số. Đây là cách các thư viện như Roaring, Arrow, Parquet giữ
            dữ liệu.
          </p>
        </>
      ),
      log: log.ok('SoA: ~12,25 B/đơn → ~123 MB'),
    },
    (s) => {
      s.barsTitle = '10 triệu phần tử: object vs mảng nguyên thuỷ';
      s.bars = [
        { label: 'Java HashMap<Long, Order>', mb: 950, tone: 'danger' },
        { label: 'Java ArrayList<Order>', mb: 360, tone: 'kernel' },
        { label: 'long[] + int[] + 2 boolean[]', mb: 140, tone: 'ok' },
        { label: 'long[] + int[] + bitset', mb: 122.5, tone: 'ok' },
      ];
      s.calc = [{ text: 'ids 80 MB + qty 40 MB + bitset 2,5 MB = 122,5 MB' }, { text: 'không header, không tham chiếu, không padding', tone: 'muted' }];
    },
  );

  r.step(
    {
      title: 'Nhỏ hơn còn nhanh hơn: cache line',
      note: (
        <p>
          Cache line 64 byte chứa đúng 4 Order 16 byte, nhưng chỉ 2,67 Order 24 byte: cứ 3 phần tử thì có 1 cái vắt qua hai line. Quét 10
          triệu phần tử (tính tổng tồn kho, lọc đơn đã xoá) phải kéo 3,75 triệu line thay vì 2,5 triệu: thêm 50% lưu lượng RAM. Với object
          rời (<code>[]*Order</code>, <code>List&lt;Order&gt;</code>), mỗi phần tử còn có thể là một cache miss riêng. Xem{' '}
          <a href="#/lesson/cache-hierarchy">Cache CPU</a>.
        </p>
      ),
      log: log.os('64/16 = 4 phần tử/line · 64/24 = 2,67'),
    },
    (s) => {
      s.calc = [
        { text: '16 B: 4 phần tử/line → 2,5 triệu line' },
        { text: '24 B: 2,67 phần tử/line → 3,75 triệu line (+50%)', tone: 'danger' },
      ];
    },
  );

  const live = mb(elem);
  const peak = rt === 'rust' ? live : live * 2;
  r.step(
    {
      title: `RAM thật của pod: đỉnh ~${fmtMB(peak)}`,
      note: (
        <>
          <p>
            Dữ liệu sống chưa phải là con số để xin RAM.{' '}
            {rt === 'rust'
              ? 'Rust không có GC và đã cấp phát trước bằng with_capacity, nên đỉnh gần bằng dữ liệu sống; nếu push dần không có capacity, lúc Vec nhân đôi sẽ có cả bản cũ lẫn bản mới.'
              : rt === 'go'
                ? 'Go với GOGC=100 để heap tăng tới khoảng 2 lần dữ liệu sống trước khi GC chạy; đặt GOMEMLIMIT để GC biết trần của container.'
                : 'JVM cần khoảng trống cho GC (G1 thường cần heap gấp 1,5–2 lần dữ liệu sống), cộng metaspace, thread stack, direct buffer.'}
          </p>
          <p>
            So với giới hạn pod 512Mi (≈ 537 MB): {peak > 537 ? 'vượt, pod sẽ bị OOMKilled lúc nạp cache hoặc lúc GC.' : 'còn vừa, nhưng chừa ít chỗ cho request.'} Ước
            lượng đúng = sizeof thật × số phần tử × hệ số runtime, rồi kiểm chứng bằng heap profile.
          </p>
        </>
      ),
      log: peak > 537 ? log.warn(`đỉnh ~${fmtMB(peak)} > 512Mi → OOMKilled`) : log.ok(`đỉnh ~${fmtMB(peak)} < 512Mi`),
    },
    (s) => {
      s.barsTitle = `RAM của pod (${rtName})`;
      s.bars = [
        { label: 'ước lượng cộng tay', mb: 140, tone: 'muted' },
        { label: 'dữ liệu sống thật', mb: live, tone: 'kernel' },
        { label: rt === 'rust' ? 'đỉnh (không GC)' : 'đỉnh khi GC (~2×)', mb: peak, tone: peak > 537 ? 'danger' : 'ok' },
        { label: 'giới hạn pod 512Mi', mb: 537, tone: 'dns' },
      ];
      s.calc = [
        { text: `sống ${fmtMB(live)} × ${rt === 'rust' ? '1' : '~2'} = đỉnh ~${fmtMB(peak)}` },
        { text: 'Go: GOMEMLIMIT · Java: -Xmx ≈ 75% limit container', tone: 'muted' },
      ];
    },
  );

  r.step(
    {
      title: 'Tự kiểm chứng',
      note: (
        <ul>
          <li>
            Go: <code>fieldalignment ./...</code> liệt kê struct có thể nhỏ hơn; <code>go tool pprof -sample_index=inuse_space</code> xem heap
            thật.
          </li>
          <li>
            Java: JOL <code>ClassLayout.parseClass(Order.class).toPrintable()</code>; <code>jcmd &lt;pid&gt; GC.class_histogram</code> đếm
            byte theo class.
          </li>
          <li>
            C#: <code>Unsafe.SizeOf&lt;T&gt;()</code> cho struct; <code>dotnet-gcdump collect</code> rồi xem theo type.
          </li>
          <li>
            Rust: <code>size_of::&lt;T&gt;()</code>; <code>cargo +nightly rustc -- -Zprint-type-sizes</code> in cả padding.
          </li>
          <li>
            Node.js: heap snapshot trong Chrome DevTools, cột <i>Shallow size</i> và <i>Retained size</i>.
          </li>
        </ul>
      ),
      code: 'cache:@size',
      log: log.app('fieldalignment: struct of size 24 could be 16'),
    },
    (s) => {
      s.calcTitle = 'Lệnh kiểm chứng';
      s.calc = [
        { text: '$ fieldalignment ./...  → size 24 could be 16' },
        { text: '$ jcmd <pid> GC.class_histogram | head', tone: 'muted' },
      ];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Kích thước thật = dữ liệu + padding (căn lề) + header object + tham chiếu/con trỏ + chi phí của collection. Với struct giá trị (Go,
            C# struct, Rust repr(C)), xếp field lớn trước giảm padding. Với Java/.NET class, chi phí chính là header và boxing: dùng mảng
            nguyên thuỷ khi số phần tử lên hàng triệu.
          </p>
          <p>
            Thử đổi Inputs: <b>Runtime</b> = Java để thấy header 12 byte, <b>Thứ tự field</b> = đã sắp xếp với Go để thấy 16 byte.
          </p>
        </>
      ),
      log: log.ok(`Order = ${size} B (${rtName}), 10M = ${fmtMB(mb(elem))}`),
    },
    (s) => {
      s.calcTitle = 'Phép tính';
      s.calc = [{ text: 'thật = dữ liệu + padding + header + tham chiếu + collection' }, { text: 'đo bằng công cụ, rồi mới xin RAM', tone: 'muted' }];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const GX = 74;
const GY = 92;
const CW = 46;
const RH = 42;

function Grid({ s }: { s: S }) {
  const rows = Math.max(s.rows, Math.ceil(Math.max(0, ...s.segs.map((g) => g.start + g.len)) / 8));
  const pieces: { seg: Seg; row: number; c0: number; c1: number }[] = [];
  for (const g of s.segs) {
    let a = g.start;
    const e = g.start + g.len;
    while (a < e) {
      const row = Math.floor(a / 8);
      const rowEnd = Math.min(e, row * 8 + 8);
      pieces.push({ seg: g, row, c0: a - row * 8, c1: rowEnd - row * 8 });
      a = rowEnd;
    }
  }
  return (
    <g>
      {Array.from({ length: 8 }).map((_, c) => (
        <text key={c} x={GX + c * CW + (CW - 4) / 2} y={GY - 8} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
          {c}
        </text>
      ))}
      {Array.from({ length: rows }).map((_, r) => (
        <g key={r}>
          <text x={GX - 8} y={GY + r * RH + 24} textAnchor="end" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
            +{r * 8}
          </text>
          {Array.from({ length: 8 }).map((_, c) => (
            <rect key={c} x={GX + c * CW} y={GY + r * RH} width={CW - 4} height={RH - 6} rx={5} style={{ fill: 'none', stroke: 'var(--line-2)', strokeDasharray: '3 3' }} />
          ))}
        </g>
      ))}
      {pieces.map((p, i) => {
        const x = GX + p.c0 * CW;
        const w = (p.c1 - p.c0) * CW - 4;
        const y = GY + p.row * RH;
        const hl = s.hlSeg === p.seg.name;
        return (
          <g key={`${p.seg.name}-${p.row}-${i}`} className={`tone-${p.seg.tone}`}>
            <rect
              x={x}
              y={y}
              width={w}
              height={RH - 6}
              rx={5}
              style={{
                fill: p.seg.pad ? 'transparent' : 'var(--tone-bg)',
                stroke: 'var(--tone)',
                strokeWidth: hl ? 3 : 1.5,
                strokeDasharray: p.seg.pad ? '5 3' : undefined,
              }}
            />
            {p.seg.pad &&
              Array.from({ length: p.c1 - p.c0 }).map((_, k) => (
                <line key={k} x1={x + k * CW + 6} y1={y + RH - 12} x2={x + k * CW + CW - 14} y2={y + 6} style={{ stroke: 'var(--tone)', opacity: 0.35 }} />
              ))}
            <text x={x + w / 2} y={y + 23} textAnchor="middle" fontSize={12} fontWeight={700} className="mono" style={{ fill: 'var(--tone)' }}>
              {p.seg.short}
            </text>
          </g>
        );
      })}
    </g>
  );
}

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const maxMb = Math.max(140, ...s.bars.map((b) => b.mb)) * 1.08;
  const BX = 290;
  const BW = 520;
  return (
    <Stage label="Căn lề bộ nhớ và kích thước object">
      <Box x={20} y={12} w={440} h={346} title={s.gridTitle} sub="mỗi ô = 1 byte, mỗi hàng = 8 byte" tone="app">
        {s.sizeLine && (
          <text x={16} y={326} fontSize={14} fontWeight={700} className={`tone-${s.sizeLine.tone ?? 'muted'}`} style={{ fill: 'var(--tone)' }}>
            {s.sizeLine.text}
          </text>
        )}
      </Box>
      <Grid s={s} />

      <Html x={476} y={12} w={464} h={196}>
        <MiniTable head={['field', 'kiểu', 'size', 'align', 'offset']} rows={s.table} highlight={s.tableHl >= 0 ? [s.tableHl] : []} tone="net" />
      </Html>

      <Box x={476} y={218} w={464} h={140} title={s.calcTitle} tone="dns">
        {s.calc.map((l, i) => (
          <text
            key={i}
            x={16}
            y={62 + i * 28}
            fontSize={14}
            className={l.tone ? `tone-${l.tone}` : ''}
            style={{ fill: l.tone === 'muted' ? 'var(--muted)' : l.tone ? 'var(--tone)' : 'var(--text)' }}
          >
            {l.text}
          </text>
        ))}
      </Box>

      <Box x={20} y={372} w={920} h={158} title={s.barsTitle} sub="MB = 10⁶ byte" tone="kernel">
        {s.bars.map((b, i) => {
          const y = 52 + i * 24;
          const w = Math.max(4, (b.mb / maxMb) * BW);
          return (
            <g key={b.label} className={`tone-${b.tone}`}>
              <text x={16} y={y + 12} fontSize={13}>
                {b.label}
              </text>
              <rect x={BX - 20} y={y} width={w} height={15} rx={4} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', transition: 'width .4s' }} />
              <text x={BX - 20 + w + 8} y={y + 12} fontSize={13} fontWeight={700} className="mono" style={{ fill: 'var(--tone)' }}>
                {fmtMB(b.mb)}
              </text>
            </g>
          );
        })}
      </Box>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần biết kích thước thật của object?</h2>
      <p>
        Cache trong RAM, hàng đợi trong bộ nhớ, bảng lookup nạp lúc khởi động: đều là &quot;N triệu phần tử × kích thước mỗi phần tử&quot;.
        Nếu ước lượng sai 2–6 lần, pod bị OOMKilled, GC chạy liên tục, hoặc bạn trả tiền cho RAM gấp đôi cần thiết. Kích thước thật gồm
        nhiều thứ không thấy trong code: padding, header object, con trỏ, chi phí của collection.
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>Alignment:</b> kiểu k byte (k = 1, 2, 4, 8) phải bắt đầu ở offset chia hết cho k. Compiler chèn padding giữa các field để
          đảm bảo.
        </li>
        <li>
          <b>Padding cuối:</b> kích thước struct làm tròn lên bội của alignment lớn nhất, để phần tử kế tiếp trong mảng cũng đúng lề.
        </li>
        <li>
          <b>Ai giữ thứ tự field:</b> C, Go, C# struct (Sequential), Rust <code>#[repr(C)]</code> giữ nguyên thứ tự khai báo. Rust mặc định,
          JVM, CLR class tự xếp lại.
        </li>
        <li>
          <b>Header object:</b> JVM 64 bit 12 byte (16 nếu tắt compressed class pointers; 8 byte với compact object headers ở JDK mới), .NET
          16 byte mỗi object, V8 tối thiểu 12 byte (map + properties + elements với pointer compression).
        </li>
      </ul>

      <h2>Ví dụ: struct Order, 10 triệu phần tử</h2>
      <table>
        <thead>
          <tr>
            <th>Cách lưu</th>
            <th>Byte/phần tử</th>
            <th>10 triệu</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Go/C# struct: bool, int64, bool, int32</td>
            <td>24</td>
            <td>240 MB</td>
          </tr>
          <tr>
            <td>Xếp lại: int64, int32, bool, bool</td>
            <td>16</td>
            <td>160 MB</td>
          </tr>
          <tr>
            <td>Go []*Order (con trỏ + object 24 B)</td>
            <td>32</td>
            <td>320 MB</td>
          </tr>
          <tr>
            <td>Java ArrayList&lt;Order&gt; (4 B tham chiếu + 32 B object)</td>
            <td>36</td>
            <td>360 MB</td>
          </tr>
          <tr>
            <td>Java HashMap&lt;Long, Order&gt;</td>
            <td>~95</td>
            <td>~950 MB</td>
          </tr>
          <tr>
            <td>long[] + int[] + bitset</td>
            <td>12,25</td>
            <td>122,5 MB</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp / hiểu nhầm</h2>
      <ul>
        <li>Ước lượng RAM bằng cách cộng kích thước field: bỏ sót padding, header, con trỏ, và hệ số GC (heap Go/Java thường cần ~2 lần dữ liệu sống).</li>
        <li>
          Dùng <code>List&lt;Integer&gt;</code>, <code>Map&lt;Long, ...&gt;</code> cho hàng triệu số: mỗi <code>Integer</code> 16 byte, mỗi{' '}
          <code>Long</code> 24 byte thay vì 4/8. Dùng <code>int[]</code>, fastutil, Eclipse Collections.
        </li>
        <li>Xếp lại field của struct Java hay Rust (mặc định) để &quot;tối ưu&quot;: không có tác dụng vì runtime đã tự xếp.</li>
        <li>
          Ghi thẳng struct ra file/socket (<code>memcpy</code>, <code>binary.Write</code> với struct, <code>repr(C)</code> + transmute): padding
          và <a href="#/lesson/endianness">thứ tự byte</a> đi theo, bên đọc ở ngôn ngữ khác sẽ lệch.
        </li>
        <li>
          Go: field int64 dùng với <code>sync/atomic</code> trên nền tảng 32 bit phải nằm đầu struct để căn 8 byte (hoặc dùng{' '}
          <code>atomic.Int64</code>).
        </li>
      </ul>

      <h2>Liên hệ backend & tự quan sát</h2>
      <pre>
        <code>{`# Go: liệt kê struct có thể nhỏ hơn
go install golang.org/x/tools/go/analysis/passes/fieldalignment/cmd/fieldalignment@latest
fieldalignment ./...
# Java: layout object và byte theo class trong heap đang chạy
java -jar jol-cli.jar internals -cp app.jar com.shop.Order
jcmd <pid> GC.class_histogram | head -20
# .NET / Rust
dotnet-gcdump collect -p <pid>
cargo +nightly rustc -- -Zprint-type-sizes | grep Order`}</code>
      </pre>
      <ul>
        <li>
          Cache in-memory có giới hạn số phần tử (<a href="#/lesson/lru-cache">LRU cache</a>) nên giới hạn theo <b>byte</b> ước lượng thật,
          không theo số entry.
        </li>
        <li>
          Heap phình mà không có leak thật thường do cách lưu kém hiệu quả; xem <a href="#/lesson/memory-leak">Rò rỉ bộ nhớ</a> và{' '}
          <a href="#/lesson/garbage-collection">Garbage collection</a>.
        </li>
        <li>
          Phần tử nhỏ và liền nhau thì quét nhanh hơn (<a href="#/lesson/cache-hierarchy">Cache CPU</a>); RAM ảo và trang nhớ xem ở{' '}
          <a href="#/lesson/virtual-memory">Bộ nhớ ảo</a>.
        </li>
      </ul>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'struct-alignment',
  section: 'arch',
  order: 311,
  level: 'Junior',
  title: 'Căn lề bộ nhớ & kích thước object',
  short: 'Padding, layout, bộ nhớ thật',
  summary:
    'Vì sao struct 13 byte chiếm 24 byte và 10 triệu object ngốn RAM gấp đôi dự tính: alignment, padding, header object và cách sắp lại field.',
  code: [{ name: 'cache', lang: 'go', source: '', variants: ORDERCACHE, caption: 'Struct Order và cache 10 triệu phần tử' }],
  inputs: [
    {
      key: 'layout',
      label: 'Thứ tự field',
      type: 'select',
      options: [
        { value: 'naive', label: 'bool, int64, bool, int32 (ngây thơ)' },
        { value: 'sorted', label: 'int64, int32, bool, bool (đã xếp)' },
      ],
    },
    {
      key: 'runtime',
      label: 'Runtime',
      type: 'select',
      options: [
        { value: 'go', label: 'Go / C# struct / Rust repr(C)' },
        { value: 'rust', label: 'Rust (repr mặc định)' },
        { value: 'java', label: 'Java object (HotSpot 64 bit)' },
      ],
    },
  ],
  defaults: { layout: 'naive', runtime: 'go' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'net', label: 'int64 id' },
    { tone: 'hw', label: 'int32 qty' },
    { tone: 'app', label: 'bool active' },
    { tone: 'dns', label: 'bool deleted' },
    { tone: 'danger', label: 'Padding (lãng phí)' },
    { tone: 'kernel', label: 'Header object (Java)' },
  ],
};

export default lesson;
