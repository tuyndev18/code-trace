import type { ReactNode } from 'react';
import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log, type StepOpts } from '../engine/recorder';
import { Box, Html, Label, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface ObjDef {
  id: string;
  name: string;
  short: string;
  x: number;
  y: number;
  size: number;
}

/** Thứ tự trong mảng = thứ tự địa chỉ trong heap (thứ tự cấp phát). */
const DEFS: ObjDef[] = [
  { id: 'A', name: 'app', short: 'app', x: 290, y: 120, size: 64 },
  { id: 'B', name: 'config', short: 'cfg', x: 450, y: 90, size: 32 },
  { id: 'C', name: 'list', short: 'list', x: 450, y: 170, size: 48 },
  { id: 'D', name: 'item1', short: 'it1', x: 630, y: 225, size: 32 },
  { id: 'E', name: 'item2', short: 'it2', x: 630, y: 130, size: 32 },
  { id: 'U', name: 'user', short: 'user', x: 290, y: 240, size: 40 },
  { id: 'P', name: 'profile', short: 'prof', x: 450, y: 260, size: 32 },
  { id: 'H', name: 'buffer', short: 'buf', x: 290, y: 330, size: 24 },
  { id: 'I', name: 'chunk 1MB', short: 'chunk', x: 450, y: 330, size: 1 << 20 },
  { id: 'F', name: 'nodeA', short: 'nA', x: 290, y: 410, size: 32 },
  { id: 'G', name: 'nodeB', short: 'nB', x: 450, y: 410, size: 32 },
];
const DEF = Object.fromEntries(DEFS.map((d) => [d.id, d])) as Record<string, ObjDef>;
const NAME = (id: string) => DEF[id].name;

type Color = 'white' | 'gray' | 'black';
interface Obj {
  refs: string[];
  alloc: boolean;
  freed: boolean;
  color: Color;
  leak: boolean;
}
interface Root {
  name: string;
  target: string | null;
  y: number;
}
interface S {
  objs: Record<string, Obj>;
  roots: Root[];
  work: string[];
  phase: 'run' | 'mark' | 'sweep' | 'done';
  sweepAt: number;
  hl: string[];
  hlEdges: string[];
  freedBytes: number;
}

const APP: CodeFile['variants'] = {
  go: {
    file: 'main.go',
    source: `// main.go: tạo object rồi bỏ tham chiếu (Go: GC tracing, đồng thời)
type Node struct {
	Name       string
	Next, Prev *Node
}

var app = &App{Config: &Config{}, List: []*Item{item1, item2}} // biến global «app»

func main() {
	user := &User{Profile: &Profile{Fav: app.List[0]}} «user»
	buf := &Buffer{Chunk: make([]byte, 1<<20)}         // 1 MB «buf»
	tmp := makeCycle()                                  // nodeA ⇄ nodeB «tmp»
	use(user, buf, tmp) // … dùng xong mấy object này …
	buf = nil «bufNull»
	app.List = slices.Delete(app.List, 1, 2) // bỏ item2 (Go 1.22+ xoá luôn con trỏ cũ trong mảng) «pop»
	tmp = nil                                // nodeA, nodeB chỉ còn trỏ lẫn nhau «tmpNull»
	allocateMore()                           // heap đầy → cần thu gom «more»
} «end»

func makeCycle() *Node {
	a, b := &Node{Name: "nodeA"}, &Node{Name: "nodeB"}
	a.Next, b.Prev = b, a // vòng tham chiếu «cyc»
	return a
}
`,
  },
  node: {
    file: 'app.ts',
    source: `// app.ts: tạo object rồi bỏ tham chiếu (V8: GC tracing, phân thế hệ)
interface Node { name: string; next?: Node; prev?: Node }

const app = { config: { /* … */ }, list: [item1, item2] }; // biến global «app»

function main() {
  let user: User | null = { profile: { fav: app.list[0] } }; «user»
  let buf: { chunk: Buffer } | null = { chunk: Buffer.alloc(1 << 20) }; // 1 MB «buf»
  let tmp: Node | null = makeCycle();                        // nodeA ⇄ nodeB «tmp»
  // … dùng xong mấy object này …
  buf = null; «bufNull»
  app.list.pop();  // bỏ item2 khỏi list «pop»
  tmp = null;      // nodeA, nodeB chỉ còn trỏ lẫn nhau «tmpNull»
  allocateMore();  // heap đầy → cần thu gom «more»
} «end»

function makeCycle(): Node {
  const a: Node = { name: "nodeA" }, b: Node = { name: "nodeB" };
  a.next = b; b.prev = a; // vòng tham chiếu «cyc»
  return a;
}
`,
  },
  java: {
    file: 'App.java',
    source: `// App.java: tạo object rồi bỏ tham chiếu (JVM: G1 GC mặc định, tracing, phân thế hệ)
class Node {
  final String name; Node next, prev;
  Node(String name) { this.name = name; }
}

public class App {
  static final AppState app = new AppState(new Config(), new ArrayList<>(List.of(item1, item2))); // biến static «app»

  public static void main(String[] args) {
    User user = new User(new Profile(app.list().get(0))); «user»
    Buffer buf = new Buffer(new byte[1 << 20]); // 1 MB «buf»
    Node tmp = makeCycle();                     // nodeA ⇄ nodeB «tmp»
    // … dùng xong mấy object này …
    buf = null; «bufNull»
    app.list().removeLast(); // bỏ item2 khỏi list (Java 21) «pop»
    tmp = null;              // nodeA, nodeB chỉ còn trỏ lẫn nhau «tmpNull»
    allocateMore();          // heap đầy → cần thu gom «more»
  } «end»

  static Node makeCycle() {
    Node a = new Node("nodeA"), b = new Node("nodeB");
    a.next = b; b.prev = a; // vòng tham chiếu «cyc»
    return a;
  }
}
`,
  },
  csharp: {
    file: 'Program.cs',
    source: `// Program.cs: tạo object rồi bỏ tham chiếu (.NET: GC tracing, 3 thế hệ + LOH)
class Node(string name) { public string Name = name; public Node? Next, Prev; }

static class Program
{
    static readonly AppState App = new(new Config(), [item1, item2]); // biến static «app»

    static void Main()
    {
        User? user = new(new Profile(App.List[0])); «user»
        ByteBuffer? buf = new(new byte[1 << 20]); // 1 MB (≥ 85 KB nên vào Large Object Heap) «buf»
        Node? tmp = MakeCycle();              // nodeA ⇄ nodeB «tmp»
        // … dùng xong mấy object này …
        buf = null; «bufNull»
        App.List.RemoveAt(App.List.Count - 1); // bỏ item2 khỏi list «pop»
        tmp = null;                            // nodeA, nodeB chỉ còn trỏ lẫn nhau «tmpNull»
        AllocateMore();                        // heap đầy → cần thu gom «more»
    } «end»

    static Node MakeCycle()
    {
        Node a = new("nodeA"), b = new("nodeB");
        a.Next = b; b.Prev = a; // vòng tham chiếu «cyc»
        return a;
    }
}
`,
  },
  rust: {
    file: 'main.rs',
    source: `// main.rs: Rust KHÔNG có GC. Giá trị được free ngay khi owner ra khỏi scope (drop).
// Rc<T> chính là reference counting: vòng Rc rò rỉ y như chế độ "Reference counting".
use std::{cell::RefCell, rc::Rc};

struct Node { name: &'static str, next: Option<Rc<RefCell<Node>>>, prev: Option<Rc<RefCell<Node>>> }

fn main() {
    let mut app = App { config: Config::default(), list: vec![item1, item2] }; // sống tới hết main «app»
    let user = User { profile: Profile { fav: Rc::clone(&app.list[0]) } }; «user»
    let buf = Buffer { chunk: vec![0u8; 1 << 20] }; // 1 MB «buf»
    let tmp = make_cycle();         // nodeA ⇄ nodeB «tmp»
    // … dùng xong mấy object này …
    drop(buf);                      // free NGAY tại đây, không chờ GC «bufNull»
    app.list.pop();                 // Rc của item2 về 0 → drop «pop»
    drop(tmp);                      // rc(nodeA) 2 → 1: hai node giữ nhau, rò rỉ «tmpNull»
    allocate_more(); «more»
} // user, app ra khỏi scope → drop «end»

fn make_cycle() -> Rc<RefCell<Node>> {
    let a = Rc::new(RefCell::new(Node { name: "nodeA", next: None, prev: None }));
    let b = Rc::new(RefCell::new(Node { name: "nodeB", next: None, prev: Some(Rc::clone(&a)) })); «cyc»
    a.borrow_mut().next = Some(Rc::clone(&b)); // vòng tham chiếu (sửa: một chiều dùng Weak) «cyc»
    a
}
`,
  },
};

const MARK_SWEEP: CodeFile['variants'] = {
  go: {
    file: 'gc.go',
    source: `// gc.go: mark & sweep trên một heap mô phỏng
type Obj struct {
	Marked bool
	Refs   []*Obj
}

func GC(roots, heap []*Obj) {
	// Pha 1: MARK, duyệt đồ thị bắt đầu từ các root
	work := slices.DeleteFunc(slices.Clone(roots), func(o *Obj) bool { return o == nil }) «roots»
	for len(work) > 0 { «loop»
		obj := work[len(work)-1] «pop»
		work = work[:len(work)-1] «pop»
		if obj.Marked {
			continue // đã thăm: bỏ qua (nhờ vậy vòng không lặp vô tận) «skip»
		}
		obj.Marked = true «mark»
		work = append(work, obj.Refs...) «mark»
	}
	// Pha 2: SWEEP, quét tuần tự toàn bộ heap theo địa chỉ
	for _, obj := range heap { «sweep»
		if obj.Marked {
			obj.Marked = false // sống: xoá dấu cho lần GC sau «keep»
		} else {
			free(obj) // không ai với tới được: thu hồi «free»
		}
	}
}
`,
  },
  node: {
    file: 'gc.ts',
    source: `// gc.ts: mark & sweep trên một heap mô phỏng
interface Obj { marked: boolean; refs: Obj[] }

export function gc(roots: (Obj | null)[], heap: Obj[]): void {
  // Pha 1: MARK, duyệt đồ thị bắt đầu từ các root
  const work = roots.filter((r): r is Obj => r !== null); «roots»
  while (work.length > 0) { «loop»
    const obj = work.pop()!; «pop»
    if (obj.marked) continue;           // đã thăm: bỏ qua (nhờ vậy vòng không lặp vô tận) «skip»
    obj.marked = true; «mark»
    work.push(...obj.refs); «mark»
  }
  // Pha 2: SWEEP, quét tuần tự toàn bộ heap theo địa chỉ
  for (const obj of heap) { «sweep»
    if (obj.marked) obj.marked = false; // sống: xoá dấu cho lần GC sau «keep»
    else free(obj);                     // không ai với tới được: thu hồi «free»
  }
}
`,
  },
  java: {
    file: 'MarkSweep.java',
    source: `// MarkSweep.java: mark & sweep trên một heap mô phỏng
final class Obj { boolean marked; final List<Obj> refs = new ArrayList<>(); }

final class MarkSweep {
  static void gc(List<Obj> roots, List<Obj> heap) {
    // Pha 1: MARK, duyệt đồ thị bắt đầu từ các root
    Deque<Obj> work = new ArrayDeque<>(); «roots»
    roots.stream().filter(Objects::nonNull).forEach(work::push); «roots»
    while (!work.isEmpty()) { «loop»
      Obj obj = work.pop(); «pop»
      if (obj.marked) continue;            // đã thăm: bỏ qua (nhờ vậy vòng không lặp vô tận) «skip»
      obj.marked = true; «mark»
      obj.refs.forEach(work::push); «mark»
    }
    // Pha 2: SWEEP, quét tuần tự toàn bộ heap theo địa chỉ
    for (Obj obj : heap) { «sweep»
      if (obj.marked) obj.marked = false;  // sống: xoá dấu cho lần GC sau «keep»
      else free(obj);                      // không ai với tới được: thu hồi «free»
    }
  }
}
`,
  },
  csharp: {
    file: 'MarkSweep.cs',
    source: `// MarkSweep.cs: mark & sweep trên một heap mô phỏng
public sealed class Obj { public bool Marked; public List<Obj> Refs = []; }

public static class MarkSweep
{
    public static void Gc(IEnumerable<Obj?> roots, List<Obj> heap)
    {
        // Pha 1: MARK, duyệt đồ thị bắt đầu từ các root
        var work = new Stack<Obj>(roots.OfType<Obj>()); // bỏ root null «roots»
        while (work.Count > 0) «loop»
        {
            var obj = work.Pop(); «pop»
            if (obj.Marked) continue;            // đã thăm: bỏ qua (nhờ vậy vòng không lặp vô tận) «skip»
            obj.Marked = true; «mark»
            foreach (var r in obj.Refs) work.Push(r); «mark»
        }
        // Pha 2: SWEEP, quét tuần tự toàn bộ heap theo địa chỉ
        foreach (var obj in heap) «sweep»
        {
            if (obj.Marked) obj.Marked = false;  // sống: xoá dấu cho lần GC sau «keep»
            else Free(obj);                      // không ai với tới được: thu hồi «free»
        }
    }
}
`,
  },
  rust: {
    file: 'gc.rs',
    source: `// gc.rs: mark & sweep trên một heap mô phỏng (object = chỉ số trong Vec)
struct Obj { marked: bool, refs: Vec<usize> }

fn gc(roots: &[Option<usize>], heap: &mut [Obj]) {
    // Pha 1: MARK, duyệt đồ thị bắt đầu từ các root
    let mut work: Vec<usize> = roots.iter().flatten().copied().collect(); «roots»
    while let Some(id) = work.pop() { «loop,pop»
        let obj = &mut heap[id];
        if obj.marked { continue; }     // đã thăm: bỏ qua (nhờ vậy vòng không lặp vô tận) «skip»
        obj.marked = true; «mark»
        work.extend(&obj.refs); «mark»
    }
    // Pha 2: SWEEP, quét tuần tự toàn bộ heap theo địa chỉ
    for obj in heap.iter_mut() { «sweep»
        if obj.marked {
            obj.marked = false;         // sống: xoá dấu cho lần GC sau «keep»
        } else {
            free(obj);                  // không ai với tới được: thu hồi «free»
        }
    }
}
`,
  },
};

const REFCOUNT: CodeFile['variants'] = {
  go: {
    file: 'refcount.go',
    source: `// refcount.go: mỗi object có thêm trường RC = số con trỏ đang trỏ tới nó
type Obj struct {
	RC   int
	Refs []*Obj
}

func Assign(slot **Obj, target *Obj) { // slot: biến hoặc trường giữ con trỏ
	old := *slot
	if target != nil {
		target.RC++ // thêm một người trỏ tới «inc»
	}
	*slot = target
	if old != nil {
		Release(old) // bớt một người trỏ tới «rel»
	}
}

func Release(obj *Obj) {
	obj.RC-- «dec»
	if obj.RC == 0 { // không còn ai trỏ tới: rác «zero»
		for _, ref := range obj.Refs {
			Release(ref) // nhả các con (dây chuyền) «kids»
		}
		free(obj) «free»
	}
}
`,
  },
  node: {
    file: 'refcount.ts',
    source: `// refcount.ts: mỗi object có thêm trường rc = số con trỏ đang trỏ tới nó
interface Obj { rc: number; refs: Obj[] }

export function assign(holder: Record<string, Obj | null>, field: string, target: Obj | null) {
  const old = holder[field];
  if (target) target.rc++;               // thêm một người trỏ tới «inc»
  holder[field] = target;
  if (old) release(old);                 // bớt một người trỏ tới «rel»
}

function release(obj: Obj) {
  obj.rc--; «dec»
  if (obj.rc === 0) {                    // không còn ai trỏ tới: rác «zero»
    for (const ref of obj.refs) release(ref); // nhả các con (dây chuyền) «kids»
    free(obj); «free»
  }
}
`,
  },
  java: {
    file: 'RefCount.java',
    source: `// RefCount.java: mỗi object có thêm trường rc = số con trỏ đang trỏ tới nó
final class Obj { int rc; final Map<String, Obj> fields = new HashMap<>(); }

final class RefCount {
  static void assign(Obj holder, String field, Obj target) {
    Obj old = holder.fields.get(field);
    if (target != null) target.rc++;     // thêm một người trỏ tới «inc»
    holder.fields.put(field, target);
    if (old != null) release(old);       // bớt một người trỏ tới «rel»
  }

  static void release(Obj obj) {
    obj.rc--; «dec»
    if (obj.rc == 0) {                   // không còn ai trỏ tới: rác «zero»
      for (Obj ref : obj.fields.values()) if (ref != null) release(ref); // nhả các con (dây chuyền) «kids»
      free(obj); «free»
    }
  }
}
`,
  },
  csharp: {
    file: 'RefCount.cs',
    source: `// RefCount.cs: mỗi object có thêm trường Rc = số con trỏ đang trỏ tới nó
public sealed class Obj { public int Rc; public Dictionary<string, Obj?> Fields = []; }

public static class RefCount
{
    public static void Assign(Obj holder, string field, Obj? target)
    {
        holder.Fields.TryGetValue(field, out var old);
        if (target is not null) target.Rc++;    // thêm một người trỏ tới «inc»
        holder.Fields[field] = target;
        if (old is not null) Release(old);      // bớt một người trỏ tới «rel»
    }

    static void Release(Obj obj)
    {
        obj.Rc--; «dec»
        if (obj.Rc == 0)                        // không còn ai trỏ tới: rác «zero»
        {
            foreach (var r in obj.Fields.Values) if (r is not null) Release(r); // nhả các con (dây chuyền) «kids»
            Free(obj); «free»
        }
    }
}
`,
  },
  rust: {
    file: 'refcount.rs',
    source: `// refcount.rs: tự cài reference counting (Rc<T> làm đúng việc này: clone = rc++, drop = rc--)
struct Obj { rc: u32, refs: Vec<usize> } // object = chỉ số trong heap

fn assign(heap: &mut [Obj], slot: &mut Option<usize>, target: Option<usize>) {
    let old = slot.take();
    if let Some(t) = target { heap[t].rc += 1; }  // thêm một người trỏ tới «inc»
    *slot = target;
    if let Some(o) = old { release(heap, o); }    // bớt một người trỏ tới «rel»
}

fn release(heap: &mut [Obj], id: usize) {
    heap[id].rc -= 1; «dec»
    if heap[id].rc == 0 {                         // không còn ai trỏ tới: rác «zero»
        for r in std::mem::take(&mut heap[id].refs) { release(heap, r); } // nhả các con (dây chuyền) «kids»
        free(heap, id); «free»
    }
}
`,
  },
};


function rcOf(s: S, id: string) {
  let n = s.roots.filter((r) => r.target === id).length;
  for (const [k, o] of Object.entries(s.objs)) if (k !== id && o.alloc && !o.freed && o.refs.includes(id)) n++;
  return n;
}

function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1 << 20) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1 << 20)).toFixed(2)} MB`;
}

function build(inputs: Record<string, unknown>) {
  const rc = String(inputs.algo ?? 'mark') === 'refcount';
  const r = recorder<S>({
    objs: Object.fromEntries(DEFS.map((d) => [d.id, { refs: [], alloc: false, freed: false, color: 'white' as Color, leak: false }])),
    roots: [
      { name: 'app', target: null, y: 120 },
      { name: 'user', target: null, y: 240 },
      { name: 'buf', target: null, y: 330 },
      { name: 'tmp', target: null, y: 410 },
    ],
    work: [],
    phase: 'run',
    sweepAt: -1,
    hl: [],
    hlEdges: [],
    freedBytes: 0,
  });
  const s = r.state;
  const step = (o: StepOpts) => {
    r.step(o);
    s.hl = [];
    s.hlEdges = [];
  };
  const alloc = (id: string, refs: string[]) => {
    s.objs[id].alloc = true;
    s.objs[id].refs = refs;
    s.hl.push(id);
  };
  const root = (name: string) => s.roots.find((x) => x.name === name)!;
  const free = (id: string) => {
    const o = s.objs[id];
    o.freed = true;
    o.refs = [];
    o.color = 'white';
    s.freedBytes += DEF[id].size;
    s.hl.push(id);
  };
  const algoName = rc ? 'reference counting' : 'mark & sweep';

  r.step({
    title: `Heap trống, thuật toán: ${algoName}`,
    note: (
      <>
        <p>
          Chương trình sẽ tạo vài object trên <b>heap</b>. Object trỏ tới nhau bằng con trỏ (tham chiếu). Bên trái là các <b>root</b>: biến
          global và biến cục bộ trên stack. Đó là những chỗ code có thể dùng trực tiếp.
        </p>
        <p>
          Câu hỏi của garbage collector: object nào <b>không bao giờ</b> được dùng nữa để thu hồi bộ nhớ? Định nghĩa thực dụng: object không
          thể đi tới từ root nào là <b>rác</b>.
        </p>
        <p className="muted">
          Go, Node.js (V8), Java (JVM) và C# (.NET) đều dùng GC kiểu <i>tracing</i> (đánh dấu từ root). Rust không có GC: giá trị được giải
          phóng ngay khi owner ra khỏi scope (<code>drop</code>), còn <code>Rc&lt;T&gt;</code> chính là reference counting nên vòng{' '}
          <code>Rc</code> rò rỉ y như chế độ Reference counting ở đây.
        </p>
      </>
    ),
    code: 'app:@app',
  });

  /* ---------- Cấp phát ---------- */
  alloc('A', ['B', 'C']);
  alloc('B', []);
  alloc('C', ['D', 'E']);
  alloc('D', []);
  alloc('E', []);
  root('app').target = 'A';
  step({
    title: 'Cấp phát app, config, list, item1, item2',
    note: rc ? (
      <p>
        Mỗi object có thêm một bộ đếm <b>rc</b> (reference count) = số con trỏ đang trỏ tới nó. Biến global <code>app</code> trỏ tới object
        app nên app có rc = 1; app trỏ tới config và list; list trỏ tới hai item.
      </p>
    ) : (
      <p>
        Bộ cấp phát lấy các ô liên tiếp trong heap (dải "bộ nhớ theo địa chỉ" ở dưới). Với mark &amp; sweep, object <b>không</b> mang bộ đếm
        nào: gán con trỏ hoàn toàn miễn phí, mọi việc dồn về lúc GC chạy.
      </p>
    ),
    code: 'app:@app',
    log: log.app('new app, config, list, item1, item2'),
  });
  alloc('U', ['P']);
  alloc('P', ['D']);
  root('user').target = 'U';
  step({
    title: 'Cấp phát user → profile → item1',
    note: rc ? (
      <p>
        <code>profile.fav</code> trỏ tới <b>item1</b>, nên giờ item1 có hai người trỏ tới (list và profile): <b>rc = 2</b>. Mỗi phép gán con
        trỏ đều phải chạy <code>rc++</code> (trong hàm <code>assign</code> của file refcount).
      </p>
    ) : (
      <p>
        item1 giờ có hai đường đi từ root: app → list → item1 và user → profile → item1. Object dùng chung như vậy rất phổ biến; GC phải xử lý
        mà không thăm nó hai lần.
      </p>
    ),
    code: 'app:@user',
    log: log.app('new user, profile (fav → item1)'),
  });
  alloc('H', ['I']);
  alloc('I', []);
  root('buf').target = 'H';
  step({
    title: 'Cấp phát buffer với chunk 1 MB',
    note: (
      <p>
        Một object nhỏ giữ một khối lớn 1 MB. Khi buffer thành rác, khối 1 MB cũng phải được thu hồi theo: rác kéo theo rác.
      </p>
    ),
    code: 'app:@buf',
    log: log.app('new buffer, chunk (1 MB)'),
  });
  alloc('F', ['G']);
  alloc('G', ['F']);
  root('tmp').target = 'F';
  step({
    title: 'makeCycle(): nodeA ⇄ nodeB',
    note: rc ? (
      <p>
        nodeA trỏ tới nodeB và nodeB trỏ ngược lại nodeA: một <b>vòng tham chiếu</b>. Cộng thêm biến <code>tmp</code>, nodeA có <b>rc = 2</b>,
        nodeB có rc = 1. Danh sách liên kết hai chiều, cây có con trỏ về cha, cache tham chiếu ngược… đều tạo vòng kiểu này.
      </p>
    ) : (
      <p>
        nodeA và nodeB trỏ lẫn nhau tạo thành <b>vòng tham chiếu</b>, và <code>tmp</code> trỏ vào vòng. Vòng như thế rất phổ biến: danh sách
        liên kết hai chiều, cây có con trỏ về cha, DOM node với event listener.
      </p>
    ),
    code: 'app:@tmp,@cyc',
    log: log.app('new nodeA, nodeB (vòng)'),
  });

  /* ---------- Bỏ tham chiếu ---------- */
  root('buf').target = null;
  s.hl.push('H');
  if (rc) {
    free('H');
    step({
      title: 'buf = null: rc(buffer) 1 → 0, thu hồi ngay',
      note: (
        <p>
          Gán <code>buf = null</code> gọi <code>release(buffer)</code>: rc giảm còn <b>0</b>. Không còn ai trỏ tới, nên buffer được giải phóng{' '}
          <b>ngay lập tức</b>, ngay trong câu lệnh gán. Trước khi giải phóng, nó nhả các con của nó: rc của chunk giảm theo, còn 0.
        </p>
      ),
      code: 'refcount:@dec,@zero,@kids,@free',
      log: [log.os('rc(buffer) = 0 → free'), log.ok('thu hồi 24 B')],
    });
    free('I');
    step({
      title: 'Dây chuyền: chunk 1 MB cũng về 0',
      note: (
        <p>
          <code>release(chunk)</code> được gọi đệ quy: rc = 0, thu hồi thêm <b>1 MB</b>. Ưu điểm lớn của reference counting: bộ nhớ trả lại{' '}
          <b>đúng lúc</b> hết dùng, không có lúc nào chương trình phải dừng chờ GC. (Nhưng nếu chuỗi rất dài, dây chuyền này cũng gây khựng.)
        </p>
      ),
      code: 'refcount:@kids,@free',
      log: log.ok('thu hồi chunk 1 MB'),
    });
  } else {
    step({
      title: 'buf = null: buffer thành rác, nhưng vẫn nằm đó',
      note: (
        <p>
          Không còn đường nào từ root tới buffer và chunk: chúng là rác. Nhưng mark &amp; sweep <b>không làm gì</b> lúc này. 1 MB vẫn bị
          chiếm cho tới lần GC tiếp theo. Đổi lại, phép gán rẻ như một lệnh <code>mov</code>.
        </p>
      ),
      code: 'app:@bufNull',
      log: log.app('buf = null'),
    });
  }

  s.objs.C.refs = ['D'];
  s.hl.push('C', 'E');
  if (rc) {
    free('E');
    step({
      title: 'list.pop(): rc(item2) 1 → 0, thu hồi',
      note: <p>list bỏ con trỏ tới item2. rc của item2 về 0, giải phóng ngay. item1 không bị ảnh hưởng: rc vẫn là 2.</p>,
      code: 'refcount:@rel,@dec,@zero',
      log: log.ok('rc(item2) = 0 → free 32 B'),
    });
  } else {
    step({
      title: 'list.pop(): item2 thành rác',
      note: <p>list không còn trỏ tới item2. item2 thành rác thứ ba, cũng chờ GC.</p>,
      code: 'app:@pop',
      log: log.app('app.list.pop()'),
    });
  }

  root('tmp').target = null;
  s.hl.push('F');
  if (rc) {
    step({
      title: 'tmp = null: rc(nodeA) 2 → 1. Không về 0!',
      note: (
        <p>
          Biến <code>tmp</code> bỏ con trỏ, rc của nodeA giảm từ 2 xuống <b>1</b>. Con trỏ còn lại đến từ <b>nodeB</b>. rc khác 0 nên{' '}
          <code>release</code> dừng ở đây, không giải phóng gì.
        </p>
      ),
      code: 'refcount:@dec,@zero',
      log: log.warn('rc(nodeA) = 1, rc(nodeB) = 1'),
    });
    s.objs.F.leak = true;
    s.objs.G.leak = true;
    s.hl.push('F', 'G');
    s.hlEdges.push('F-G', 'G-F');
    step({
      title: 'Vòng tham chiếu: rò rỉ bộ nhớ',
      note: (
        <>
          <p>
            nodeA và nodeB giữ rc = 1 <b>cho nhau</b>. Không root nào với tới chúng, nên chúng là rác, nhưng rc không bao giờ về 0. Reference
            counting chỉ nhìn <i>số lượng</i> con trỏ, không hỏi con trỏ đến từ đâu.
          </p>
          <p>Kết quả: 64 B này bị giữ đến khi tiến trình kết thúc. Nếu makeCycle chạy trong vòng lặp mỗi request, heap phình mãi.</p>
        </>
      ),
      code: 'app:@tmpNull',
      log: log.warn('LEAK: nodeA ⇄ nodeB không bao giờ được thu hồi'),
    });
    step({
      title: 'allocateMore(): không có pha thu gom nào để cứu',
      note: (
        <p>
          Với reference counting thuần, không có bước nào duyệt lại heap. Đây là lý do CPython (dùng refcount làm chính) phải kèm thêm một{' '}
          <b>cycle collector</b> (module <code>gc</code>) chạy định kỳ để tìm các vòng như này; Swift/Objective-C và Rust (<code>Rc</code>/<code>Arc</code>)
          thì bắt lập trình viên đánh dấu một chiều là <code>weak</code> (<code>Weak&lt;T&gt;</code>).
        </p>
      ),
      code: 'app:@more',
      log: log.os('heap gần đầy, rò rỉ 64 B'),
    });
    root('user').target = null;
    free('U');
    step({
      title: 'main() return: user ra khỏi scope, rc 1 → 0',
      note: (
        <p>
          Hàm <code>main</code> kết thúc, các biến cục bộ trên stack biến mất. <code>user</code> mất con trỏ duy nhất nên được giải phóng, và
          nhả con trỏ tới profile.
        </p>
      ),
      code: 'app:@end',
      log: log.ok('free user'),
    });
    free('P');
    s.hl.push('D');
    step({
      title: 'Dây chuyền: profile về 0, item1 còn 1',
      note: (
        <p>
          profile bị giải phóng, rc của item1 giảm từ 2 xuống <b>1</b>. item1 vẫn sống vì <code>app.list</code> còn giữ nó. Refcount xử lý
          đúng object dùng chung, chỉ thất bại với vòng.
        </p>
      ),
      code: 'refcount:@kids,@free',
      log: log.ok('free profile; rc(item1) = 1'),
    });
    s.phase = 'done';
    step({
      title: 'So sánh: reference counting',
      note: (
        <>
          <ul>
            <li>
              <b>Ưu</b>: thu hồi tức thì, không có khoảng dừng lớn, dễ dự đoán (hợp với file/socket cần đóng đúng lúc).
            </li>
            <li>
              <b>Nhược</b>: mỗi phép gán con trỏ phải sửa bộ đếm (đa luồng còn phải dùng lệnh atomic, rất đắt); và <b>rò rỉ vòng</b>.
            </li>
          </ul>
          <p>
            Đổi Input sang <b>Mark &amp; sweep</b> để xem cùng chương trình đó: vòng nodeA ⇄ nodeB sẽ bị thu hồi.
          </p>
        </>
      ),
      log: log.warn('kết thúc: nodeA, nodeB vẫn chiếm heap'),
    });
    return r.frames;
  }

  step({
    title: 'tmp = null: cả vòng nodeA ⇄ nodeB thành rác',
    note: (
      <p>
        Hai node vẫn trỏ lẫn nhau, nhưng không còn đường nào từ root tới chúng. Với mark &amp; sweep, chỉ điều đó mới quan trọng.
      </p>
    ),
    code: 'app:@tmpNull',
    log: log.app('tmp = null'),
  });

  /* ---------- MARK ---------- */
  s.phase = 'mark';
  s.work = s.roots.filter((x) => x.target).map((x) => x.target!);
  for (const id of s.work) s.objs[id].color = 'gray';
  s.hl.push(...s.work);
  step({
    title: 'Heap đầy → GC chạy. Bắt đầu MARK từ root',
    note: (
      <>
        <p>
          <code>allocateMore()</code> không tìm được chỗ trống nên gọi GC. Chương trình bị <b>dừng lại</b> (stop-the-world) để đồ thị không thay
          đổi trong lúc duyệt.
        </p>
        <p className="muted">
          Mô phỏng dùng mark &amp; sweep dừng hẳn cho dễ theo dõi. Go, V8 (Node), JVM (G1, ZGC) và .NET (background GC) làm phần lớn việc mark{' '}
          <b>đồng thời</b> với chương trình trên thread phụ, chỉ dừng ngắn ở đầu và cuối.
        </p>
        <p>
          Danh sách công việc khởi đầu bằng các object mà root trỏ tới: <b>{s.work.map(NAME).join(', ')}</b>. Object trong danh sách tô màu{' '}
          <b>xám</b> (đã thấy, chưa duyệt con); đã duyệt xong tô <b>xanh lá</b> (sống).
        </p>
      </>
    ),
    code: 'gc:@roots',
    log: log.warn('GC: stop-the-world, mark từ 2 root'),
  });

  let guard = 0;
  while (s.work.length && guard++ < 50) {
    const id = s.work.pop()!;
    const o = s.objs[id];
    s.hl.push(id);
    if (o.color === 'black') {
      step({
        title: `pop ${NAME(id)}: đã đánh dấu rồi, bỏ qua`,
        note: (
          <p>
            {NAME(id)} được đẩy vào danh sách hai lần (từ hai đường khác nhau) nhưng đã có dấu. Dòng kiểm tra <code>marked</code> giúp mỗi
            object chỉ được duyệt <b>một lần</b>. Cũng nhờ dòng này mà vòng tham chiếu không làm GC lặp vô tận.
          </p>
        ),
        code: 'gc:@pop,@skip',
        log: log.os(`skip ${NAME(id)}`),
      });
      continue;
    }
    o.color = 'black';
    for (const k of o.refs) {
      s.work.push(k);
      if (s.objs[k].color !== 'black') s.objs[k].color = 'gray';
      s.hlEdges.push(`${id}-${k}`);
    }
    step({
      title: `Đánh dấu ${NAME(id)}${o.refs.length ? `, thêm ${o.refs.map(NAME).join(', ')}` : ''}`,
      note: o.refs.length ? (
        <p>
          Lấy {NAME(id)} ra khỏi danh sách, đánh dấu <b>sống</b>, rồi đẩy mọi object nó trỏ tới ({o.refs.map(NAME).join(', ')}) vào danh sách.
          Đi theo con trỏ như vậy, GC lần lượt chạm tới mọi thứ còn dùng được.
        </p>
      ) : (
        <p>
          {NAME(id)} được đánh dấu <b>sống</b>. Nó không trỏ tới object nào khác nên không thêm việc gì.
        </p>
      ),
      code: 'gc:@pop,@mark',
      log: log.os(`mark ${NAME(id)}`),
    });
  }
  const garbage = DEFS.filter((d) => s.objs[d.id].alloc && !s.objs[d.id].freed && s.objs[d.id].color !== 'black').map((d) => d.id);
  s.hl.push(...garbage);
  step({
    title: `MARK xong: ${garbage.length} object không được đánh dấu`,
    note: (
      <p>
        Danh sách công việc rỗng. Mọi object còn <b>không màu</b> ({garbage.map(NAME).join(', ')}) không thể đi tới từ root nào. Kể cả nodeA và
        nodeB: chúng trỏ lẫn nhau, nhưng mark không bao giờ bắt đầu từ chúng nên không bao giờ chạm tới.
      </p>
    ),
    code: 'gc:@loop',
    log: log.os(`mark xong: ${garbage.map(NAME).join(', ')} là rác`),
  });

  /* ---------- SWEEP ---------- */
  s.phase = 'sweep';
  DEFS.forEach((d, i) => {
    const o = s.objs[d.id];
    if (!o.alloc || o.freed) return;
    if (o.color === 'black') {
      o.color = 'white';
      return;
    }
    s.sweepAt = i;
    free(d.id);
    const notes: Record<string, ReactNode> = {
      E: (
        <p>
          SWEEP đi tuần tự qua heap theo địa chỉ. Các object sống đi qua được <b>xoá dấu</b> để chuẩn bị cho lần GC sau. item2 không có dấu:
          trả {d.size} B về danh sách ô trống (free list).
        </p>
      ),
      H: <p>buffer không có dấu: thu hồi. Chú ý sweep phải đi qua cả heap, kể cả phần toàn object sống, nên chi phí tỉ lệ với kích thước heap.</p>,
      I: <p>chunk 1 MB không có dấu: thu hồi. Đây là phần bộ nhớ lớn nhất được trả lại trong lần GC này.</p>,
      F: (
        <p>
          nodeA không có dấu: thu hồi, dù nó vẫn đang được nodeB trỏ tới. Mark &amp; sweep không quan tâm có <i>bao nhiêu</i> con trỏ, chỉ quan
          tâm có <i>đường đi từ root</i> hay không. Vòng tham chiếu không làm khó được nó.
        </p>
      ),
      G: <p>nodeB cũng không có dấu: thu hồi nốt. Cả vòng đã biến mất.</p>,
    };
    step({
      title: `SWEEP: thu hồi ${d.name} (${fmtBytes(d.size)})`,
      note: notes[d.id] ?? <p>{d.name} không có dấu: thu hồi.</p>,
      code: 'gc:@sweep,@free',
      log: log.ok(`free ${d.name} ${fmtBytes(d.size)}`),
    });
  });
  for (const d of DEFS) if (s.objs[d.id].color === 'black') s.objs[d.id].color = 'white';
  s.sweepAt = DEFS.length;
  s.phase = 'done';
  step({
    title: `GC xong: thu hồi ${fmtBytes(s.freedBytes)}, chương trình chạy tiếp`,
    note: (
      <>
        <p>
          Heap giờ có các "lỗ" trống xen giữa object sống (xem dải bộ nhớ). Lần cấp phát sau sẽ tìm lỗ đủ lớn. Lâu dần heap bị <b>phân mảnh</b>:
          nhiều lỗ nhỏ, không lỗ nào đủ cho object lớn. GC hiện đại vì vậy thường <b>nén</b> (compact): dời object sống về một phía (JVM, .NET, V8). Go thì không dời object mà chia heap
          theo cỡ object để hạn chế phân mảnh.
        </p>
        <p>
          Đổi Input sang <b>Reference counting</b> để thấy cùng chương trình đó rò rỉ vòng nodeA ⇄ nodeB.
        </p>
      </>
    ),
    code: 'gc:@sweep,@keep,@free',
    log: log.ok(`GC xong: freed ${fmtBytes(s.freedBytes)}; tiếp tục allocateMore()`),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const HW = 52;
const HH = 21;
function clip(cx: number, cy: number, tx: number, ty: number, pad = 0): [number, number] {
  const dx = tx - cx;
  const dy = ty - cy;
  const t = Math.min((HW + pad) / Math.max(Math.abs(dx), 1e-6), (HH + pad) / Math.max(Math.abs(dy), 1e-6));
  return [cx + dx * t, cy + dy * t];
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const rc = String(inputs.algo ?? 'mark') === 'refcount';
  const live = DEFS.filter((d) => s.objs[d.id].alloc && !s.objs[d.id].freed);
  const used = live.reduce((a, d) => a + d.size, 0);
  const allocated = DEFS.filter((d) => s.objs[d.id].alloc);
  const leaked = DEFS.filter((d) => s.objs[d.id].leak && !s.objs[d.id].freed);

  const toneOf = (id: string): Tone => {
    const o = s.objs[id];
    if (o.freed) return 'muted';
    if (o.leak) return 'danger';
    if (rc && rcOf(s, id) === 0) return 'danger';
    if (o.color === 'gray') return 'dns';
    if (o.color === 'black') return 'ok';
    return 'app';
  };
  const subOf = (id: string) => {
    const o = s.objs[id];
    if (o.freed) return 'đã thu hồi';
    if (rc) return `rc = ${rcOf(s, id)}`;
    if (o.color === 'black') return 'sống ✓';
    if (o.color === 'gray') return 'chờ duyệt';
    return fmtBytes(DEF[id].size);
  };
  const phaseText = { run: 'chương trình chạy', mark: 'MARK (dừng app)', sweep: 'SWEEP (dừng app)', done: 'xong' }[s.phase];

  return (
    <Stage label="Garbage collection">
      {/* Roots */}
      <Box x={20} y={40} w={150} h={420} title="Roots" sub="global + stack" tone="kernel" />
      {s.roots.map((rt) => (
        <g key={rt.name} className={rt.target ? 'tone-kernel' : 'tone-muted'}>
          <rect
            x={30}
            y={rt.y - 20}
            width={128}
            height={40}
            rx={7}
            style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.4, strokeDasharray: rt.target ? undefined : '4 3' }}
          />
          <text x={40} y={rt.y - 3} fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
            {rt.name === 'app' ? 'global' : 'main()'}
          </text>
          <text x={40} y={rt.y + 13} fontSize={12} fontWeight={700} className="mono">
            {rt.name} = {rt.target ? '•' : 'null'}
          </text>
        </g>
      ))}

      {/* Heap */}
      <Box x={180} y={40} w={540} h={420} title="Heap" sub="object + con trỏ" tone="muted" />
      {s.roots
        .filter((rt) => rt.target)
        .map((rt) => {
          const d = DEF[rt.target!];
          return <Wire key={rt.name} from={[158, rt.y]} to={[d.x - HW - 3, d.y]} tone="kernel" arrow="end" />;
        })}
      {allocated.flatMap((d) =>
        s.objs[d.id].freed
          ? []
          : s.objs[d.id].refs.map((k) => {
              const t = DEF[k];
              const cyc = s.objs[k].refs.includes(d.id);
              const [x1, y1] = clip(d.x, d.y, t.x, t.y);
              const [x2, y2] = clip(t.x, t.y, d.x, d.y, 3);
              const hl = s.hlEdges.includes(`${d.id}-${k}`);
              const tone: Tone = s.objs[d.id].leak ? 'danger' : hl ? (s.phase === 'mark' ? 'ok' : 'app') : 'muted';
              return (
                <Wire
                  key={`${d.id}-${k}`}
                  from={cyc ? [x1, y1 + (d.x < t.x ? -8 : 8)] : [x1, y1]}
                  to={cyc ? [x2, y2 + (d.x < t.x ? -8 : 8)] : [x2, y2]}
                  tone={tone}
                  active={hl}
                  arrow="end"
                  bend={cyc ? 10 : 0}
                />
              );
            }),
      )}
      {allocated.map((d) => {
        const o = s.objs[d.id];
        const tone = toneOf(d.id);
        const hl = s.hl.includes(d.id);
        return (
          <g key={d.id} className={`tone-${tone}`} opacity={o.freed ? 0.45 : 1}>
            <rect
              x={d.x - HW}
              y={d.y - HH}
              width={HW * 2}
              height={HH * 2}
              rx={9}
              style={{
                fill: o.freed ? 'transparent' : 'var(--tone-bg)',
                stroke: 'var(--tone)',
                strokeWidth: hl ? 3 : 1.5,
                strokeDasharray: o.freed ? '5 4' : undefined,
                transition: 'fill .3s, stroke .3s',
              }}
            />
            <text x={d.x} y={d.y - 3} textAnchor="middle" fontSize={13} fontWeight={700} className="mono">
              {d.name}
            </text>
            <text x={d.x} y={d.y + 13} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
              {subOf(d.id)}
            </text>
          </g>
        );
      })}

      {/* Dải bộ nhớ theo địa chỉ */}
      <Label x={20} y={500} size={13} tone="muted">
        Bộ nhớ (theo địa chỉ)
      </Label>
      {DEFS.map((d, i) => {
        const o = s.objs[d.id];
        const x = 180 + i * 48;
        const tone: Tone = !o.alloc || o.freed ? 'muted' : toneOf(d.id);
        return (
          <g key={d.id} className={`tone-${tone}`}>
            <rect
              x={x}
              y={482}
              width={44}
              height={30}
              rx={4}
              style={{
                fill: !o.alloc || o.freed ? 'transparent' : 'var(--tone-bg)',
                stroke: !o.alloc || o.freed ? 'var(--line-2)' : 'var(--tone)',
                strokeDasharray: !o.alloc || o.freed ? '3 3' : undefined,
              }}
            />
            <text x={x + 22} y={501} textAnchor="middle" fontSize={10} className="mono" style={{ fill: o.alloc && !o.freed ? undefined : 'var(--muted)' }}>
              {o.alloc && !o.freed ? d.short : o.freed ? 'trống' : ''}
            </text>
          </g>
        );
      })}
      {s.phase === 'sweep' && s.sweepAt >= 0 && s.sweepAt < DEFS.length && (
        <path
          d={`M${180 + s.sweepAt * 48 + 22},480 l-6,-10 l12,0 z`}
          style={{ fill: 'var(--c-danger)', transition: 'transform var(--dur)' }}
        />
      )}

      {/* Bảng trạng thái */}
      <Html x={740} y={40} w={200} h={472}>
        <div className={`minitable tone-${rc ? 'dns' : 'ok'}`} style={{ height: '100%', boxSizing: 'border-box', padding: '8px 10px' }}>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>{rc ? 'Reference counting' : 'Mark & sweep'}</div>
          <div>
            Pha: <b>{rc ? (s.phase === 'done' ? 'xong' : 'chương trình chạy') : phaseText}</b>
          </div>
          <div style={{ marginTop: 6 }}>
            Đang dùng: <b className="mono">{fmtBytes(used)}</b>
          </div>
          <div>
            Đã thu hồi: <b className="mono">{fmtBytes(s.freedBytes)}</b>
          </div>
          <div>
            Object sống: <b className="mono">{live.length}</b>
          </div>
          {!rc && (
            <div style={{ marginTop: 8 }}>
              <div>Danh sách chờ duyệt:</div>
              <div className="mono" style={{ fontSize: 12, wordBreak: 'break-word' }}>
                {s.work.length ? `[${s.work.map(NAME).join(', ')}]` : '[ ]'}
              </div>
            </div>
          )}
          {rc && (
            <div style={{ marginTop: 8 }}>
              <div>Rò rỉ:</div>
              <div className="mono" style={{ fontSize: 12, color: leaked.length ? 'var(--c-danger)' : 'var(--muted)' }}>
                {leaked.length ? leaked.map((d) => d.name).join(', ') : '(chưa thấy)'}
              </div>
            </div>
          )}
          <div style={{ marginTop: 10, fontSize: 13, color: 'var(--muted)', lineHeight: 1.35 }}>
            {rc ? (
              <>
                rc = số con trỏ trỏ tới object. rc = 0 → thu hồi ngay.
                <br />
                Đỏ: rác không thu hồi được.
              </>
            ) : (
              <>
                Xám: đã thấy, chờ duyệt.
                <br />
                Xanh lá: đã đánh dấu sống.
                <br />
                Viền đứt: ô đã thu hồi.
              </>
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
      <h2>Vì sao cần garbage collection?</h2>
      <p>
        Trong C, bạn tự gọi <code>malloc</code> và <code>free</code>. Quên <code>free</code> thì rò rỉ bộ nhớ; <code>free</code> sớm rồi vẫn
        dùng thì hỏng dữ liệu (use-after-free), một nguồn lỗ hổng bảo mật kinh điển. Java, JavaScript, Python, Go, C# giao việc này cho runtime:
        bạn chỉ cấp phát, runtime tự tìm và thu hồi object không còn dùng.
      </p>

      <h2>"Không còn dùng" nghĩa là gì?</h2>
      <p>
        Runtime không đoán được tương lai, nên dùng một xấp xỉ an toàn: object <b>không thể đi tới</b> từ root (biến global, biến cục bộ trên
        các stack, thanh ghi) thì chắc chắn không bao giờ được dùng nữa. Object còn đi tới được thì được giữ lại, kể cả khi code thực ra không
        đụng tới nữa. Đó là nguồn gốc của "rò rỉ" trong ngôn ngữ có GC: một Map cache cứ lớn mãi, một event listener quên gỡ.
      </p>

      <h2>Hai họ thuật toán</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Tracing (mark &amp; sweep…)</th>
            <th>Reference counting</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Khi nào thu hồi</td>
            <td>Theo đợt, khi heap đầy hoặc theo lịch</td>
            <td>Ngay khi rc về 0</td>
          </tr>
          <tr>
            <td>Chi phí gán con trỏ</td>
            <td>Gần như 0 (có write barrier nhẹ ở GC thế hệ)</td>
            <td>rc++ / rc−− mỗi lần, atomic nếu đa luồng</td>
          </tr>
          <tr>
            <td>Vòng tham chiếu</td>
            <td>Thu hồi được</td>
            <td>Rò rỉ (cần cycle collector hoặc weak ref)</td>
          </tr>
          <tr>
            <td>Khoảng dừng</td>
            <td>Có thể dài (stop-the-world), GC hiện đại chạy song song để giảm</td>
            <td>Ngắn, nhưng chuỗi giải phóng dây chuyền vẫn có thể khựng</td>
          </tr>
          <tr>
            <td>Ví dụ</td>
            <td>JVM, V8, Go, .NET</td>
            <td>CPython (+ cycle GC), Swift/ObjC (ARC), Rust Rc/Arc, shared_ptr C++</td>
          </tr>
        </tbody>
      </table>

      <h2>GC thật tinh vi hơn thế nào?</h2>
      <ul>
        <li>
          <b>Thế hệ (generational)</b>: hầu hết object chết trẻ. V8 và JVM chia heap thành vùng trẻ (thu gom thường xuyên, rất nhanh) và vùng
          già (thu gom thưa). Chi phí thu gom vùng trẻ tỉ lệ với số object <i>sống</i>, không phải số rác, nên tạo nhiều object ngắn hạn khá rẻ.
        </li>
        <li>
          <b>Nén (compacting/copying)</b>: dời object sống lại gần nhau để hết phân mảnh và cấp phát chỉ cần tăng một con trỏ.
        </li>
        <li>
          <b>Song song và đồng thời</b>: mark chạy cùng lúc với chương trình (tri-color marking + write barrier) để khoảng dừng chỉ còn vài
          mili giây. Go, ZGC, Shenandoah, V8 Orinoco đều làm vậy.
        </li>
      </ul>

      <h2>V8 (Node.js) cụ thể làm gì?</h2>
      <table>
        <thead>
          <tr>
            <th>Vùng</th>
            <th>Thuật toán</th>
            <th>Đặc điểm</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Young generation (vài MB tới vài chục MB)</td>
            <td>
              <b>Scavenger</b>: copy object sống từ nửa này sang nửa kia (semi-space), song song trên nhiều thread
            </td>
            <td>Rất thường xuyên, dừng ngắn (thường dưới 1–2 ms). Sống qua 2 lần thì được đưa lên vùng già</td>
          </tr>
          <tr>
            <td>Old generation (tới <code>--max-old-space-size</code>)</td>
            <td>
              <b>Mark-Compact</b>: mark đồng thời + incremental, sweep song song, compact khi phân mảnh
            </td>
            <td>Thưa hơn; phần dừng hẳn thường vài ms, heap lớn và nhiều object sống thì lâu hơn nhiều</td>
          </tr>
        </tbody>
      </table>
      <p>
        <code>Buffer</code>/<code>ArrayBuffer</code> lớn (như chunk 1 MB trong ví dụ) nằm <i>ngoài</i> heap JS (external memory): object nhỏ
        trên heap giữ một khối lớn bên ngoài, nên <code>heapUsed</code> nhỏ mà RSS lại lớn. Go thì khác: GC đồng thời, không phân thế hệ và
        không dời object; chỉnh bằng <code>GOGC</code> và <code>GOMEMLIMIT</code>.
      </p>

      <h2>GC của từng runtime trong panel code</h2>
      <table>
        <thead>
          <tr>
            <th>Runtime</th>
            <th>Bộ thu gom</th>
            <th>Công cụ xem heap</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Go</td>
            <td>Mark &amp; sweep đồng thời (tri-color), không phân thế hệ, không dời object</td>
            <td>
              <code>GODEBUG=gctrace=1</code>, <code>net/http/pprof</code> + <code>go tool pprof</code> (heap profile)
            </td>
          </tr>
          <tr>
            <td>Node.js (V8)</td>
            <td>Scavenger cho vùng trẻ + Mark-Compact cho vùng già</td>
            <td>
              <code>--trace-gc</code>, heap snapshot (DevTools, <code>v8.writeHeapSnapshot()</code>)
            </td>
          </tr>
          <tr>
            <td>Java (JVM)</td>
            <td>G1 mặc định (phân vùng, phân thế hệ, compact); ZGC cho pause dưới 1 ms</td>
            <td>
              <code>-Xlog:gc*</code>, <code>jcmd GC.heap_dump</code>, JFR, Eclipse MAT
            </td>
          </tr>
          <tr>
            <td>C# (.NET)</td>
            <td>3 thế hệ (gen0/1/2) + Large Object Heap, background GC, compact</td>
            <td>
              <code>dotnet-counters</code>, <code>dotnet-gcdump</code>, <code>dotnet-dump</code>
            </td>
          </tr>
          <tr>
            <td>Rust</td>
            <td>Không có GC: ownership, free tại <code>drop</code>; <code>Rc</code>/<code>Arc</code> là reference counting</td>
            <td>
              heaptrack, valgrind massif, jemalloc profiling (<code>jemalloc_pprof</code>)
            </td>
          </tr>
        </tbody>
      </table>

      <h2>Liên hệ backend</h2>
      <ul>
        <li>
          Độ trễ p99 của API tăng vọt định kỳ? Rất có thể là GC pause. Hãy xem log GC trước khi tối ưu code. Pause dài còn gây lỗi dây chuyền:
          heartbeat trễ làm consumer Kafka bị đá khỏi group, lease/khoá phân tán hết hạn trong lúc tiến trình "đứng hình" (bài{' '}
          <a href="#/lesson/distributed-lock">Khoá phân tán</a>).
        </li>
        <li>
          Bộ nhớ tăng mãi không giảm (rò rỉ trong ngôn ngữ có GC): cache <code>Map</code> không giới hạn, mảng/biến toàn cục, event listener
          quên <code>removeListener</code>, <code>setInterval</code> không <code>clear</code>, closure hoặc promise treo còn được root giữ.
          Promise chưa resolve tự nó không ngăn GC nếu đã hết đường tham chiếu. Dùng LRU có giới hạn; dữ liệu gắn kèm object thì dùng tham chiếu
          yếu (<code>WeakMap</code> ở JS, <code>WeakHashMap</code> ở Java, <code>ConditionalWeakTable</code> ở .NET, <code>weak.Pointer</code>{' '}
          ở Go 1.24+).
        </li>
        <li>
          Container bị <code>OOMKilled</code>: Node hiện đại có tính giới hạn cgroup khi chọn heap mặc định, nhưng heap không bao gồm mọi RAM
          của tiến trình. Đặt <code>--max-old-space-size</code> theo số đo, chừa chỗ cho stack, Buffer và native; 70–80% chỉ là điểm bắt đầu.
          Với JVM: <code>-Xmx</code> hoặc <code>-XX:MaxRAMPercentage=75</code>; Go:{' '}
          <code>GOMEMLIMIT</code>; .NET: <code>DOTNET_GCHeapHardLimitPercent</code>.
        </li>
        <li>
          Giảm áp lực GC: bớt cấp phát trong vòng lặp nóng, stream dữ liệu lớn thay vì đọc cả vào bộ nhớ, phân trang kết quả DB. Cách tìm rò
          rỉ: chụp 2–3 heap snapshot cách nhau vài phút dưới tải, so sánh (Comparison view) xem loại object nào tăng mãi và ai đang giữ nó
          (Retainers).
        </li>
        <li>
          Liên quan: <a href="#/lesson/virtual-memory">Bộ nhớ ảo</a> (GC xin heap từ OS bằng <code>mmap</code>),{' '}
          Máy ảo bytecode.
        </li>
      </ul>
      <pre>
        <code>{`# Node/V8: in mỗi lần GC chạy và thời gian dừng
node --trace-gc server.js
node --inspect server.js      # Chrome DevTools → Memory → Heap snapshot
node --max-old-space-size=1536 server.js            # giới hạn heap già (MB)
node --heapsnapshot-near-heap-limit=2 server.js     # tự chụp snapshot trước khi OOM
node -e "console.log(process.memoryUsage())"        # rss, heapUsed, external

# Java: log GC, thống kê, heap dump
java -Xlog:gc* -XX:MaxRAMPercentage=75 -jar app.jar
jstat -gcutil <pid> 1000
jcmd <pid> GC.heap_info
jcmd <pid> GC.heap_dump heap.hprof               # mở bằng Eclipse MAT

# RSS của tiến trình theo thời gian
pidstat -r -p <pid> 5

# Python: refcount và cycle collector
python -c "import sys; a = []; print(sys.getrefcount(a))"
python -c "import gc; print(gc.get_count(), gc.collect())"

# Go: log GC, heap profile (cần import _ "net/http/pprof")
GODEBUG=gctrace=1 ./server
go tool pprof -top http://localhost:6060/debug/pprof/heap

# .NET: số liệu GC trực tiếp, heap dump nhẹ
dotnet-counters monitor -p <pid> --counters System.Runtime
dotnet-gcdump collect -p <pid>`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'garbage-collection',
  section: 'os',
  order: 214,
  level: 'Middle',
  title: 'Garbage collection: mark & sweep',
  short: 'Garbage collection',
  summary: 'Bộ thu gom rác đánh dấu các object còn tham chiếu được từ root, rồi quét dọn phần còn lại.',
  code: [
    { name: 'app', lang: 'go', source: '', variants: APP, caption: 'Chương trình tạo object rồi bỏ tham chiếu' },
    { name: 'gc', lang: 'go', source: '', variants: MARK_SWEEP, caption: 'Mark & sweep' },
    { name: 'refcount', lang: 'go', source: '', variants: REFCOUNT, caption: 'Reference counting' },
  ],
  inputs: [
    {
      key: 'algo',
      label: 'Thuật toán',
      type: 'select',
      options: [
        { value: 'mark', label: 'Mark & sweep (tracing)' },
        { value: 'refcount', label: 'Reference counting' },
      ],
      hint: 'Cùng một chương trình, hai cách thu gom.',
    },
  ],
  defaults: { algo: 'mark' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'kernel', label: 'Root' },
    { tone: 'app', label: 'Object' },
    { tone: 'dns', label: 'Xám: chờ duyệt' },
    { tone: 'ok', label: 'Đã đánh dấu sống' },
    { tone: 'danger', label: 'Rác không thu hồi được (rc)' },
  ],
};

export default lesson;
