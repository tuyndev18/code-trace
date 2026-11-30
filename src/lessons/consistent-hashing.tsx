import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, Mover, Stage } from '../viz/primitives';

/* ---------------- Hash & dữ liệu ---------------- */

/** FNV-1a 32-bit + bước trộn (fmix32) cho phân bố đều hơn. */
function hash(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

const deg = (s: string) => hash(s) % 360;
const hv = (s: string) => hash(s) % 10000;

/** Chọn 12 key có vị trí trên vòng cách nhau đủ xa để nhãn không đè nhau. */
const KEYS: string[] = (() => {
  const out: string[] = [];
  for (let n = 1; n < 3000 && out.length < 12; n++) {
    const k = `user:${n}`;
    const a = deg(k);
    if (out.every((o) => {
      const d = Math.abs(deg(o) - a);
      return Math.min(d, 360 - d) >= 22;
    }))
      out.push(k);
  }
  return out;
})();

const ALL_NODES = ['A', 'B', 'C', 'D'];
const NODE_TONE: Record<string, Tone> = { A: 'app', B: 'dns', C: 'kernel', D: 'net' };

interface Pt {
  pos: number;
  node: string;
}

function ringPoints(nodes: string[], vn: number): Pt[] {
  const pts: Pt[] = [];
  for (const n of nodes) for (let i = 0; i < vn; i++) pts.push({ pos: deg(`cache-${n}-${i}`), node: n });
  return pts.sort((a, b) => a.pos - b.pos);
}

function ringOwner(key: string, pts: Pt[]): Pt {
  const h = deg(key);
  return pts.find((p) => p.pos >= h) ?? pts[0];
}

function assign(scheme: 'ring' | 'mod', nodes: string[], vn: number): Record<string, string> {
  const out: Record<string, string> = {};
  const pts = ringPoints(nodes, vn);
  for (const k of KEYS) out[k] = scheme === 'ring' ? ringOwner(k, pts).node : nodes[hv(k) % nodes.length];
  return out;
}

/** Vị trí trên vòng: 'deg' = vòng 0..359 đang vẽ; 'full' = vòng thật 0..2^32−1 (dùng cho số liệu thống kê). */
type Space = 'deg' | 'full';
const posOf = (s: string, sp: Space) => (sp === 'deg' ? deg(s) : hash(s));

function ringPts(nodes: string[], vn: number, sp: Space): Pt[] {
  const pts: Pt[] = [];
  for (const n of nodes) for (let i = 0; i < vn; i++) pts.push({ pos: posOf(`cache-${n}-${i}`, sp), node: n });
  return pts.sort((a, b) => a.pos - b.pos);
}

/** Binary search: điểm đầu tiên có pos >= h, quá cuối thì vòng về đầu. */
function ownerAt(h: number, pts: Pt[]): string {
  let lo = 0;
  let hi = pts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].pos >= h) hi = mid;
    else lo = mid + 1;
  }
  return (pts[lo] ?? pts[0]).node;
}

const SIM_N = 10000;

/** Độ lệch tải: node nặng nhất / trung bình, tính trên 10.000 key giả lập. */
function imbalance(nodes: string[], vn: number, sp: Space = 'deg') {
  const pts = ringPts(nodes, vn, sp);
  const cnt: Record<string, number> = Object.fromEntries(nodes.map((n) => [n, 0]));
  for (let i = 0; i < SIM_N; i++) cnt[ownerAt(posOf(`sim-${i}`, sp), pts)] += 1;
  const max = Math.max(...Object.values(cnt));
  return { max: max / (SIM_N / nodes.length), share: nodes.map((n) => Math.round((cnt[n] / SIM_N) * 100)) };
}

/** Thêm D vào {A,B,C}: % key phải chuyển và lấy từ những server nào (trên vòng 32-bit thật). */
function moveOnAdd(vn: number) {
  const p3 = ringPts(['A', 'B', 'C'], vn, 'full');
  const p4 = ringPts(['A', 'B', 'C', 'D'], vn, 'full');
  const from: Record<string, number> = {};
  let moved = 0;
  for (let i = 0; i < SIM_N; i++) {
    const h = hash(`sim-${i}`);
    const a = ownerAt(h, p3);
    if (a !== ownerAt(h, p4)) {
      moved += 1;
      from[a] = (from[a] ?? 0) + 1;
    }
  }
  const src = ['A', 'B', 'C']
    .filter((n) => from[n])
    .map((n) => `${n} ${Math.round((from[n] / SIM_N) * 100)}%`)
    .join(', ');
  return { pct: Math.round((moved / SIM_N) * 100), src: src || '(không có)' };
}

/* ---------------- Mô hình ---------------- */

interface S {
  nodes: string[];
  /** Node sẽ thêm (vẽ mờ). */
  pending: string[];
  removed: string[];
  showPoints: boolean;
  showKeys: boolean;
  owner: Record<string, string>;
  moved: string[];
  focus: string | null;
  modCols: { label: string; nodes: string[] }[];
}

const RING: CodeFile['variants'] = {
  go: {
    file: 'ring.go',
    source: `// ring.go: vòng hash 0..359 (thực tế 0..2^32-1), hash() = FNV-1a 32-bit «ring»
type point struct {
	pos  uint32
	node string
}
type Ring struct{ points []point } // đã sắp xếp theo pos «ring»

func (r *Ring) AddNode(node string, vnodes int) { «add»
	for i := 0; i < vnodes; i++ { «add»
		pos := hash(fmt.Sprintf("cache-%s-%d", node, i)) % 360 «add»
		r.points = append(r.points, point{pos, node}) «add»
	} «add»
	sort.Slice(r.points, func(i, j int) bool { return r.points[i].pos < r.points[j].pos }) «add»
}

func (r *Ring) RemoveNode(node string) { «remove»
	r.points = slices.DeleteFunc(r.points, func(p point) bool { return p.node == node }) «remove»
} «remove»

func (r *Ring) NodeFor(key string) string { «lookup»
	h := hash(key) % 360 «lookup,hashkey»
	// đi chiều kim đồng hồ: điểm đầu tiên có pos >= h (binary search) «lookup»
	i := sort.Search(len(r.points), func(i int) bool { return r.points[i].pos >= h }) «lookup»
	if i == len(r.points) { «lookup»
		i = 0 // quá 359 thì vòng về đầu «lookup»
	} «lookup»
	return r.points[i].node «lookup»
}
`,
  },
  node: {
    file: 'ring.ts',
    source: `// ring.ts: vòng hash 0..359 (thực tế 0..2^32-1), hash() = FNV-1a 32-bit «ring»
type Point = { pos: number; node: string };
let ring: Point[] = [];                          // đã sắp xếp theo pos «ring»

function addNode(node: string, vnodes: number) { «add»
  for (let i = 0; i < vnodes; i++) «add»
    ring.push({ pos: hash("cache-" + node + "-" + i) % 360, node }); «add»
  ring.sort((a, b) => a.pos - b.pos); «add»
}

function removeNode(node: string) { «remove»
  ring = ring.filter((p) => p.node !== node); «remove»
} «remove»

function nodeFor(key: string): string { «lookup»
  const h = hash(key) % 360; «lookup,hashkey»
  const p = ring.find((p) => p.pos >= h);        // đi chiều kim đồng hồ (thực tế: binary search) «lookup»
  return (p ?? ring[0]).node;                    // quá 359 thì vòng về đầu «lookup»
}
`,
  },
  java: {
    file: 'HashRing.java',
    source: `// HashRing.java: vòng hash 0..359 (thực tế 0..2^32-1), hash() = FNV-1a 32-bit «ring»
class HashRing {
  private final TreeMap<Integer, String> ring = new TreeMap<>(); // pos → node, luôn sắp xếp «ring»

  void addNode(String node, int vnodes) { «add»
    for (int i = 0; i < vnodes; i++) «add»
      ring.put(Math.floorMod(hash("cache-" + node + "-" + i), 360), node); «add»
  } «add»

  void removeNode(String node) { «remove»
    ring.values().removeIf(n -> n.equals(node)); «remove»
  } «remove»

  String nodeFor(String key) { «lookup»
    int h = Math.floorMod(hash(key), 360); «lookup,hashkey»
    var e = ring.ceilingEntry(h);                // điểm đầu tiên >= h, O(log n) «lookup»
    if (e == null) e = ring.firstEntry();        // quá 359 thì vòng về đầu «lookup»
    return e.getValue(); «lookup»
  } «lookup»
}
`,
  },
  csharp: {
    file: 'HashRing.cs',
    source: `// HashRing.cs: vòng hash 0..359 (thực tế 0..2^32-1), Hash() = FNV-1a 32-bit «ring»
class HashRing
{
    readonly List<(uint Pos, string Node)> ring = new(); // đã sắp xếp theo Pos «ring»

    public void AddNode(string node, int vnodes) «add»
    { «add»
        for (int i = 0; i < vnodes; i++) «add»
            ring.Add((Hash("cache-" + node + "-" + i) % 360, node)); «add»
        ring.Sort((a, b) => a.Pos.CompareTo(b.Pos)); «add»
    } «add»

    public void RemoveNode(string node) => ring.RemoveAll(p => p.Node == node); «remove»

    public string NodeFor(string key) «lookup»
    { «lookup»
        uint h = Hash(key) % 360; «lookup,hashkey»
        int i = ring.FindIndex(p => p.Pos >= h);  // đi chiều kim đồng hồ (thực tế: binary search) «lookup»
        return ring[i >= 0 ? i : 0].Node;         // quá 359 thì vòng về đầu «lookup»
    } «lookup»
}
`,
  },
  rust: {
    file: 'ring.rs',
    source: `// ring.rs: vòng hash 0..359 (thực tế 0..2^32-1), hash() = FNV-1a 32-bit «ring»
use std::collections::BTreeMap;

struct HashRing { ring: BTreeMap<u32, String> }  // pos → node, luôn sắp xếp «ring»

impl HashRing {
    fn add_node(&mut self, node: &str, vnodes: u32) { «add»
        for i in 0..vnodes { «add»
            self.ring.insert(hash(&format!("cache-{node}-{i}")) % 360, node.to_string()); «add»
        } «add»
    } «add»

    fn remove_node(&mut self, node: &str) { «remove»
        self.ring.retain(|_, n| n.as_str() != node); «remove»
    } «remove»

    fn node_for(&self, key: &str) -> &str { «lookup»
        let h = hash(key) % 360; «lookup,hashkey»
        let (_, node) = self.ring.range(h..).next()  // điểm đầu tiên >= h, O(log n) «lookup»
            .or_else(|| self.ring.iter().next())     // quá 359 thì vòng về đầu «lookup»
            .unwrap(); «lookup»
        node «lookup»
    } «lookup»
}
`,
  },
};

const MOD: CodeFile['variants'] = {
  go: {
    file: 'mod.go',
    source: `// mod.go: cách ngây thơ: chia lấy dư «nodes»
var nodes = []string{"A", "B", "C"} «nodes»

func nodeFor(key string) string { «nodefor»
	return nodes[hash(key)%uint32(len(nodes))] «nodefor,mod»
} «nodefor»

func scale() {
	nodes = append(nodes, "D")         // thêm node: len(nodes) đổi 3 → 4 «addD»
	nodes = slices.Delete(nodes, 1, 2) // gỡ B: vị trí của C, D bị dịch lên «removeB»
}
`,
  },
  node: {
    file: 'mod.ts',
    source: `// mod.ts: cách ngây thơ: chia lấy dư «nodes»
const nodes = ["A", "B", "C"]; «nodes»

function nodeFor(key: string): string { «nodefor»
  return nodes[hash(key) % nodes.length]; «nodefor,mod»
} «nodefor»

nodes.push("D");          // thêm node: nodes.length đổi 3 → 4 «addD»
nodes.splice(1, 1);       // gỡ B: vị trí của C, D bị dịch lên «removeB»
`,
  },
  java: {
    file: 'ModSharding.java',
    source: `// ModSharding.java: cách ngây thơ: chia lấy dư «nodes»
List<String> nodes = new ArrayList<>(List.of("A", "B", "C")); «nodes»

String nodeFor(String key) { «nodefor»
  return nodes.get(Math.floorMod(hash(key), nodes.size())); «nodefor,mod»
} «nodefor»

void scale() {
  nodes.add("D");         // thêm node: nodes.size() đổi 3 → 4 «addD»
  nodes.remove(1);        // gỡ B: vị trí của C, D bị dịch lên «removeB»
}
`,
  },
  csharp: {
    file: 'ModSharding.cs',
    source: `// ModSharding.cs: cách ngây thơ: chia lấy dư «nodes»
var nodes = new List<string> { "A", "B", "C" }; «nodes»

string NodeFor(string key) => «nodefor»
    nodes[(int)(Hash(key) % (uint)nodes.Count)]; «nodefor,mod»

nodes.Add("D");           // thêm node: nodes.Count đổi 3 → 4 «addD»
nodes.RemoveAt(1);        // gỡ B: vị trí của C, D bị dịch lên «removeB»
`,
  },
  rust: {
    file: 'mod.rs',
    source: `// mod.rs: cách ngây thơ: chia lấy dư «nodes»
fn node_for<'a>(nodes: &[&'a str], key: &str) -> &'a str { «nodefor»
    nodes[hash(key) as usize % nodes.len()] «nodefor,mod»
} «nodefor»

fn main() {
    let mut nodes = vec!["A", "B", "C"]; «nodes»
    nodes.push("D");      // thêm node: nodes.len() đổi 3 → 4 «addD»
    nodes.remove(1);      // gỡ B: vị trí của C, D bị dịch lên «removeB»
}
`,
  },
};

function build(inputs: Record<string, unknown>) {
  const scheme = String(inputs.scheme ?? 'ring') === 'mod' ? 'mod' : 'ring';
  const vn = Math.max(1, Math.min(8, Number(inputs.vnodes ?? 1)));
  const ring = scheme === 'ring';

  const r = recorder<S>({
    nodes: ['A', 'B', 'C'],
    pending: ['D'],
    removed: [],
    showPoints: false,
    showKeys: false,
    owner: {},
    moved: [],
    focus: null,
    modCols: [],
  });
  const s = r.state;
  const count = (o: Record<string, string>, n: string) => KEYS.filter((k) => o[k] === n).length;
  const countsText = (o: Record<string, string>, nodes: string[]) => nodes.map((n) => `${n}=${count(o, n)}`).join(', ');

  r.step({
    title: '12 key, 3 server cache: key nào nằm ở đâu?',
    note: (
      <>
        <p>
          Ta có 3 server Redis (A, B, C) và hàng triệu key; ở đây lấy 12 key làm mẫu. Mỗi key phải nằm trên đúng <b>một</b> server, và{' '}
          <b>mọi client</b> phải tự tính ra được server đó mà không cần hỏi một bảng tra cứu trung tâm.
        </p>
        <p>
          Đang xem cách <b>{ring ? `vòng hash (consistent hashing), ${vn} virtual node mỗi server` : 'hash(key) % N (chia lấy dư)'}</b>.
          Điều quan trọng không phải lúc chia lần đầu, mà là chuyện gì xảy ra khi <b>thêm hoặc bớt</b> một server.
        </p>
      </>
    ),
    code: ring ? 'ring:@ring' : 'mod:@nodes',
    log: log.os(`scheme=${scheme}${ring ? `, vnodes=${vn}` : ''}, nodes=A,B,C`),
  });

  if (!ring) {
    /* ================= MOD ================= */
    r.step(
      {
        title: 'Tính hash của từng key',
        note: (
          <p>
            Hàm hash biến chuỗi <code>user:…</code> thành một con số trông như ngẫu nhiên nhưng <b>luôn giống nhau</b> cho cùng một key. Ở đây
            lấy 4 chữ số cuối cho dễ nhìn.
          </p>
        ),
        code: 'mod:@mod',
        log: log.app('hash(user:…) → 0..9999'),
      },
      () => {
        s.showKeys = true;
      },
    );
    const o3 = assign('mod', ['A', 'B', 'C'], 1);
    const fk = KEYS[0];
    r.step(
      {
        title: `Ví dụ: ${fk} → ${hv(fk)} % 3 = ${hv(fk) % 3} → server ${o3[fk]}`,
        note: (
          <p>
            Lấy hash chia cho số server (3) và lấy phần dư: 0 → A, 1 → B, 2 → C. Đơn giản, nhanh, client nào tính cũng ra cùng kết quả.
          </p>
        ),
        code: 'mod:@nodefor',
        log: log.app(`${fk}: ${hv(fk)} % 3 = ${hv(fk) % 3} → ${o3[fk]}`),
      },
      () => {
        s.focus = fk;
        s.modCols = [{ label: '%3', nodes: ['A', 'B', 'C'] }];
        s.owner = { [fk]: o3[fk] };
      },
    );
    r.step(
      {
        title: 'Chia cả 12 key',
        note: (
          <p>
            Áp dụng cho mọi key: {countsText(o3, ['A', 'B', 'C'])}. Với hash tốt và nhiều key, chia lấy dư cho tải khá đều. Đến đây chưa có gì
            sai.
          </p>
        ),
        code: 'mod:@mod',
        log: log.ok(`phân bố: ${countsText(o3, ['A', 'B', 'C'])}`),
      },
      () => {
        s.focus = null;
        s.owner = o3;
      },
    );
    const o4 = assign('mod', ['A', 'B', 'C', 'D'], 1);
    const moved4 = KEYS.filter((k) => o4[k] !== o3[k]);
    r.step(
      {
        title: 'Thêm server D: N đổi từ 3 thành 4',
        note: (
          <p>
            Tải tăng, ta thêm server D. Công thức giờ là <code>hash % 4</code>. Cột mới cho thấy kết quả: hầu hết các dòng đổi server, kể cả
            những key chẳng liên quan gì tới D.
          </p>
        ),
        code: 'mod:@addD',
        log: log.app('nodes = [A, B, C, D]'),
      },
      () => {
        s.nodes = ['A', 'B', 'C', 'D'];
        s.pending = [];
        s.modCols.push({ label: '%4', nodes: ['A', 'B', 'C', 'D'] });
      },
    );
    r.step(
      {
        title: `${moved4.length}/12 key phải chuyển chỗ`,
        note: (
          <>
            <p>
              <b>{moved4.length} trên 12</b> key giờ được tìm ở server khác. Server mới chỉ nên nhận khoảng 1/4 số key, nhưng chia lấy dư xáo
              trộn gần như tất cả: key chỉ đứng yên khi <code>h % 3 === h % 4</code>, tức <code>h % 12</code> ∈ {'{0, 1, 2}'}: 3/12 = 25%. Vậy{' '}
              <b>75%</b> key đổi chỗ. Tổng quát, đi từ N lên N+1 server thì khoảng <b>N/(N+1)</b> key đổi chỗ.
            </p>
            <p>
              Với cache, "đổi chỗ" nghĩa là <b>miss</b>: client hỏi server mới, không có, chạy xuống DB. Thêm server để giảm tải lại làm DB
              bị dội một trận cache miss khổng lồ.
            </p>
          </>
        ),
        code: 'mod:@mod',
        log: log.warn(`${moved4.length}/12 key đổi server → cache miss hàng loạt`),
      },
      () => {
        s.owner = o4;
        s.moved = moved4;
      },
    );
    r.step(
      {
        title: `Tra lại ${fk}: ${hv(fk)} % 4 = ${hv(fk) % 4} → server ${o4[fk]}`,
        note: (
          <p>
            Hash của <code>{fk}</code> vẫn là {hv(fk)}, không đổi. Chỉ mẫu số đổi: trước là % 3 = {hv(fk) % 3} ({o3[fk]}), giờ là % 4 ={' '}
            {hv(fk) % 4} ({o4[fk]}).{' '}
            {o3[fk] === o4[fk]
              ? 'Key này may mắn ở yên, nhưng đó là trùng hợp.'
              : 'Dữ liệu của nó vẫn nằm trên server cũ, còn client thì đi hỏi server mới: miss.'}
          </p>
        ),
        code: 'mod:@nodefor',
        log: log.app(`${fk}: ${hv(fk)} % 4 = ${hv(fk) % 4} → ${o4[fk]}`),
      },
      () => {
        s.focus = fk;
      },
    );
    const o3b = assign('mod', ['A', 'C', 'D'], 1);
    const movedB = KEYS.filter((k) => o3b[k] !== o4[k]);
    r.step(
      {
        title: 'Server B chết: N về 3, nhưng danh sách đã khác',
        note: (
          <p>
            B hỏng ổ cứng, bị gỡ khỏi danh sách: <code>[A, C, D]</code>. Không chỉ key của B phải đi: C và D bị dịch vị trí trong mảng, nên key
            của họ cũng bị tính lại. Thêm <b>{movedB.length}/12</b> key đổi chỗ, trong khi B chỉ giữ {count(o4, 'B')} key.
          </p>
        ),
        code: 'mod:@removeB',
        log: log.warn(`gỡ B: ${movedB.length}/12 key đổi server`),
      },
      () => {
        s.nodes = ['A', 'C', 'D'];
        s.removed = ['B'];
        s.modCols.push({ label: '%3 (A,C,D)', nodes: ['A', 'C', 'D'] });
        s.focus = null;
        s.owner = o3b;
        s.moved = movedB;
      },
    );
    r.step(
      {
        title: 'Tổng kết: chia lấy dư không chịu được thay đổi',
        note: (
          <>
            <p>
              <code>hash % N</code> phân bố đều nhưng gắn chặt mọi key vào N. Đổi N là đổi gần hết. Với cache, sharding DB hay load balancer có
              sticky session, đó là thảm hoạ mỗi lần scale hoặc có server chết.
            </p>
            <p>
              Đổi Inputs → <b>Vòng hash</b> để xem consistent hashing chỉ di chuyển những key nằm cạnh server bị thêm/bớt.
            </p>
          </>
        ),
        log: log.ok(`kết thúc: ${countsText(o3b, ['A', 'C', 'D'])}`),
      },
      () => {
        s.moved = [];
      },
    );
    return r.frames;
  }

  /* ================= RING ================= */
  r.step(
    {
      title: 'Vòng hash: không gian 0..359 uốn thành vòng tròn',
      note: (
        <p>
          Thay vì chia cho N, ta tưởng tượng mọi giá trị hash nằm trên một <b>vòng tròn</b> (thực tế là 0 … 2³²−1, ở đây rút gọn thành 0 … 359
          độ). Cả <b>server</b> lẫn <b>key</b> đều được hash lên cùng vòng này.
        </p>
      ),
      code: 'ring:@ring',
      log: log.os('ring: 0..359'),
    },
    () => {},
  );
  r.step(
    {
      title: vn === 1 ? 'Đặt 3 server lên vòng' : `Đặt 3 server lên vòng, mỗi server ${vn} virtual node`,
      note:
        vn === 1 ? (
          <p>
            Mỗi server được hash theo tên để có <b>một</b> vị trí trên vòng. Vị trí này do hàm hash quyết định, không phải do ta chọn, nên khoảng
            cách giữa các server có thể rất không đều.
          </p>
        ) : (
          <p>
            Mỗi server được hash <b>{vn} lần</b> (<code>cache-A-0</code>, <code>cache-A-1</code>, …) để có {vn} điểm rải khắp vòng. Mỗi điểm gọi là một{' '}
            <b>virtual node</b>. Nhiều điểm nhỏ thay vì một điểm lớn giúp mỗi server nhận phần vòng gần với 1/N hơn.
          </p>
        ),
      code: 'ring:@add',
      log: log.app(`addNode(A|B|C, vnodes=${vn}) → ${3 * vn} điểm`),
    },
    () => {
      s.showPoints = true;
    },
  );
  r.step(
    {
      title: 'Đặt 12 key lên vòng',
      note: <p>Mỗi key cũng được hash ra một vị trí trên cùng vòng. Key và server dùng chung một hàm hash, chung một không gian.</p>,
      code: 'ring:@hashkey',
      log: log.app('hash(user:…) % 360'),
    },
    () => {
      s.showKeys = true;
    },
  );
  const o3 = assign('ring', ['A', 'B', 'C'], vn);
  const pts3 = ringPoints(['A', 'B', 'C'], vn);
  const fk = KEYS[0];
  const fp = ringOwner(fk, pts3);
  r.step(
    {
      title: `Tra ${fk}: đi chiều kim đồng hồ tới server đầu tiên`,
      note: (
        <p>
          <code>{fk}</code> nằm ở {deg(fk)}°. Đi theo chiều kim đồng hồ, điểm server đầu tiên gặp là {fp.node} (ở {fp.pos}°), nên {fk} thuộc
          server <b>{fp.node}</b>. Nói cách khác: mỗi server sở hữu cung tròn từ điểm server liền trước tới chính nó.
        </p>
      ),
      code: 'ring:@lookup',
      log: log.app(`nodeFor(${fk}): ${deg(fk)}° → ${fp.pos}° → ${fp.node}`),
    },
    () => {
      s.focus = fk;
      s.owner = { [fk]: o3[fk] };
    },
  );
  const imb3 = imbalance(['A', 'B', 'C'], vn);
  r.step(
    {
      title: 'Chia cả 12 key theo cung tròn',
      note: (
        <>
          <p>
            Mỗi cung tô theo màu server sở hữu nó. Kết quả với 12 key mẫu: {countsText(o3, ['A', 'B', 'C'])}.
          </p>
          <p>
            Với 10.000 key giả lập trên vòng trong hình, server nặng nhất nhận <b>{imb3.max.toFixed(2)}×</b> mức trung bình (phần vòng: A {imb3.share[0]}%, B{' '}
            {imb3.share[1]}%, C {imb3.share[2]}%).{' '}
            {vn === 1
              ? 'Chỉ 1 điểm mỗi server thì độ dài các cung phụ thuộc may rủi: lệch tải là bình thường.'
              : `Với ${vn} virtual node, các cung nhỏ cộng lại gần với 1/3 hơn.`}
          </p>
        </>
      ),
      code: 'ring:@lookup',
      log: log.ok(`phân bố: ${countsText(o3, ['A', 'B', 'C'])} · max/avg=${imb3.max.toFixed(2)}`),
    },
    () => {
      s.focus = null;
      s.owner = o3;
    },
  );

  const o4 = assign('ring', ['A', 'B', 'C', 'D'], vn);
  const moved4 = KEYS.filter((k) => o4[k] !== o3[k]);
  const donors = [...new Set(moved4.map((k) => o3[k]))];
  const mv = moveOnAdd(vn);
  r.step(
    {
      title: 'Thêm server D: chỉ thêm điểm mới lên vòng',
      note: (
        <p>
          D được hash lên vòng ({vn} điểm). Các điểm của A, B, C <b>không hề dịch chuyển</b>: vị trí của chúng chỉ phụ thuộc tên của chúng, không
          phụ thuộc có bao nhiêu server.
        </p>
      ),
      code: 'ring:@add',
      log: log.app(`addNode(D, vnodes=${vn})`),
    },
    () => {
      s.nodes = ['A', 'B', 'C', 'D'];
      s.pending = [];
    },
  );
  r.step(
    {
      title: `Chỉ ${moved4.length}/12 key chuyển, tất cả sang D`,
      note: (
        <>
          <p>
            Key chỉ đổi chủ nếu điểm server đầu tiên theo chiều kim đồng hồ của nó thay đổi, tức là nếu một điểm của D chen vào giữa. Những key
            đó <b>đều chuyển sang D</b>; không có key nào chuyển giữa A, B, C với nhau. Ở 12 key mẫu, chúng được lấy từ{' '}
            {donors.join(', ') || '(không ai)'}.
          </p>
          <p>
            Kỳ vọng: khoảng <b>1/(số server mới) = 1/4 = 25%</b> key di chuyển, đúng bằng phần D cần nhận, so với 75% của chia lấy dư. Nhưng đó
            là <i>trung bình</i>. Mô phỏng 10.000 key trên vòng 32-bit với {vn} virtual node: thêm D làm <b>{mv.pct}%</b> key chuyển, lấy từ{' '}
            {mv.src}.{' '}
            {vn === 1
              ? 'Chỉ 1 điểm thì D có thể nhận cung quá nhỏ hoặc quá lớn, và chỉ lấy key của đúng một hàng xóm.'
              : 'Càng nhiều virtual node, con số càng sát 25% và D lấy đều từ mọi server.'}
          </p>
        </>
      ),
      code: 'ring:@lookup',
      log: log.ok(`${moved4.length}/12 key → D; ${countsText(o4, ['A', 'B', 'C', 'D'])}`),
    },
    () => {
      s.owner = o4;
      s.moved = moved4;
    },
  );

  const o3b = assign('ring', ['A', 'C', 'D'], vn);
  const movedB = KEYS.filter((k) => o3b[k] !== o4[k]);
  const heirs = [...new Set(movedB.map((k) => o3b[k]))];
  r.step(
    {
      title: 'Server B chết: gỡ các điểm của B',
      note: (
        <p>
          B bị gỡ khỏi vòng. Các cung B từng sở hữu giờ thuộc về điểm kế tiếp theo chiều kim đồng hồ. Các key khác không bị ảnh hưởng.
        </p>
      ),
      code: 'ring:@remove',
      log: log.warn('removeNode(B)'),
    },
    () => {
      s.nodes = ['A', 'C', 'D'];
      s.removed = ['B'];
      s.moved = [];
    },
  );
  const bk = movedB[0];
  if (bk) {
    const bp = ringOwner(bk, ringPoints(['A', 'C', 'D'], vn));
    r.step(
      {
        title: `Tra lại ${bk}: đi tiếp qua chỗ B từng đứng`,
        note: (
          <p>
            <code>{bk}</code> vẫn ở {deg(bk)}° như cũ. Đi theo chiều kim đồng hồ, điểm của B không còn nữa, nên lần này gặp {bp.node} (ở{' '}
            {bp.pos}°). Client không cần biết lịch sử gì: chỉ cần danh sách server hiện tại là tính ra được.
          </p>
        ),
        code: 'ring:@lookup',
        log: log.app(`nodeFor(${bk}): ${deg(bk)}° → ${bp.pos}° → ${bp.node}`),
      },
      () => {
        s.focus = bk;
      },
    );
  }
  r.step(
    {
      title: `Chỉ ${movedB.length} key của B chuyển đi`,
      note: (
        <>
          <p>
            Đúng {movedB.length} key, toàn bộ là key của B, được chuyển sang {heirs.join(', ') || '(không ai)'}. Key của A, C, D đứng yên: không
            có cache miss thừa.
          </p>
          <p>
            {vn === 1
              ? 'Nhưng để ý: phần việc của B dồn hết cho một hàng xóm. Server đó đột nhiên có thể gánh gần gấp đôi, quá tải và sập theo (sập dây chuyền).'
              : heirs.length <= 1
                ? `Với 12 key mẫu, chúng tình cờ chỉ rơi vào ${heirs.join(', ') || 'một server'}. Trên hàng triệu key, ${vn} điểm của B nằm rải rác nên phần của B được chia cho nhiều server.`
                : `Nhờ ${vn} virtual node rải khắp vòng, phần của B được chia cho nhiều server (${heirs.join(', ')}), không dồn vào một hàng xóm.`}
          </p>
        </>
      ),
      code: 'ring:@lookup',
      log: log.ok(`${movedB.length} key của B → ${heirs.join(', ')}; ${countsText(o3b, ['A', 'C', 'D'])}`),
    },
    () => {
      s.owner = o3b;
      s.moved = movedB;
      s.focus = null;
    },
  );

  const table = [1, 4, 16, 64, 256].map((k) => ({ k, ...imbalance(['A', 'B', 'C'], k, 'full'), mv: moveOnAdd(k).pct }));
  r.step(
    {
      title: 'Virtual node làm tải đều hơn',
      note: (
        <>
          <p>Mô phỏng 10.000 key trên vòng 32-bit thật (không phải vòng 360° trong hình), 3 server, số virtual node khác nhau:</p>
          <table>
            <thead>
              <tr>
                <th>vnodes</th>
                <th>Phần vòng A / B / C</th>
                <th>Nặng nhất / trung bình</th>
                <th>Thêm D: % key chuyển</th>
              </tr>
            </thead>
            <tbody>
              {table.map((t) => (
                <tr key={t.k}>
                  <td>{t.k}</td>
                  <td>
                    {t.share[0]}% / {t.share[1]}% / {t.share[2]}%
                  </td>
                  <td>{t.max.toFixed(2)}×</td>
                  <td>{t.mv}%</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            Càng nhiều điểm, các cung càng nhỏ và tổng của chúng càng gần 1/3; độ lệch giảm cỡ 1/√vnodes nên không giảm đều từng hàng (một số
            lần gieo vẫn xui). Số key phải chuyển khi thêm server luôn có kỳ vọng 1/4; vnode chỉ làm nó <b>ổn định</b> quanh 25%. Cassandra 4.0+
            mặc định 16 token mỗi node (trước đây 256) kèm thuật toán chọn token thông minh thay vì ngẫu nhiên. Cái giá: bảng vòng lớn hơn, tra
            cứu tốn log₂(N·vnodes) bước.
          </p>
        </>
      ),
      log: log.os(`max/avg: ${table.map((t) => `${t.k}→${t.max.toFixed(2)}`).join(', ')}`),
    },
    () => {
      s.moved = [];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Consistent hashing đặt server và key lên cùng một vòng; key thuộc về server gặp đầu tiên theo chiều kim đồng hồ. Thêm/bớt một server
            chỉ ảnh hưởng tới các cung cạnh nó, trung bình <b>K/N</b> key thay vì gần hết. Virtual node giúp chia tải đều và chia đều phần việc
            khi một server chết.
          </p>
          <p>
            Thử kéo <b>Virtual nodes</b> từ 1 lên 8, và đổi sang <b>hash % N</b> trong Inputs để so sánh số key bị chuyển.
          </p>
        </>
      ),
      log: log.ok(`kết thúc: ${countsText(o3b, ['A', 'C', 'D'])}`),
    },
    () => {
      s.moved = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CX = 250;
const CY = 292;
const R = 168;

const polar = (a: number, rad: number): [number, number] => {
  const t = (a * Math.PI) / 180;
  return [CX + rad * Math.sin(t), CY - rad * Math.cos(t)];
};

function arcPath(a1: number, a2: number, rad: number) {
  // cung theo chiều kim đồng hồ từ a1 tới a2 (độ)
  let span = a2 - a1;
  if (span <= 0) span += 360;
  const [x1, y1] = polar(a1, rad);
  const [x2, y2] = polar(a1 + span, rad);
  return `M${x1},${y1} A${rad},${rad} 0 ${span > 180 ? 1 : 0} 1 ${x2},${y2}`;
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const ring = String(inputs.scheme ?? 'ring') !== 'mod';
  const vn = Math.max(1, Math.min(8, Number(inputs.vnodes ?? 1)));
  return (
    <Stage label="Consistent hashing">
      <Label x={20} y={30} size={16} weight={700}>
        {ring ? `Vòng hash · ${vn} virtual node / server` : 'hash(key) % N'}
      </Label>
      {ring ? <RingView s={s} vn={vn} /> : <ModTable s={s} />}
      <Buckets s={s} />
    </Stage>
  );
}

function RingView({ s, vn }: { s: S; vn: number }) {
  const pts = s.showPoints ? ringPoints(s.nodes, vn) : [];
  const assigned = Object.keys(s.owner).length === KEYS.length;
  const labeled: number[] = [];
  const focusPt = s.focus ? ringOwner(s.focus, pts) : null;
  return (
    <g>
      <circle cx={CX} cy={CY} r={R} style={{ fill: 'none', stroke: 'var(--line-2)', strokeWidth: 10, opacity: 0.5 }} />
      {/* Các cung sở hữu */}
      {assigned &&
        pts.map((p, i) => {
          const prev = pts[(i - 1 + pts.length) % pts.length];
          return (
            <path
              key={`arc-${p.node}-${p.pos}-${i}`}
              d={pts.length === 1 ? arcPath(p.pos, p.pos + 359.9, R) : arcPath(prev.pos, p.pos, R)}
              className={`tone-${NODE_TONE[p.node]}`}
              style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 10, opacity: 0.45 }}
            />
          );
        })}
      {/* Vạch chia độ */}
      {[0, 90, 180, 270].map((a) => {
        const [x, y] = polar(a, R - 26);
        return (
          <text key={a} x={x} y={y + 4} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
            {a}°
          </text>
        );
      })}
      {/* Đường đi chiều kim đồng hồ khi tra cứu */}
      {s.focus && focusPt && (
        <path
          d={arcPath(deg(s.focus), focusPt.pos, R - 16)}
          className="tone-danger"
          style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 2.5, strokeDasharray: '6 4' }}
          markerEnd="url(#arrow-danger)"
        />
      )}
      {/* Key */}
      {s.showKeys &&
        KEYS.map((k) => {
          const a = deg(k);
          const [x, y] = polar(a, R);
          const [lx, ly] = polar(a, R + 22);
          const own = s.owner[k];
          const tone: Tone = own ? NODE_TONE[own] : 'muted';
          const moved = s.moved.includes(k);
          const anchor = a < 10 || a > 350 || (a > 170 && a < 190) ? 'middle' : a < 180 ? 'start' : 'end';
          return (
            <g key={k} className={`tone-${tone}`}>
              <circle cx={x} cy={y} r={5} style={{ fill: 'var(--tone)', stroke: 'var(--bg)', strokeWidth: 1.5 }} />
              <text
                x={lx}
                y={ly + 4}
                textAnchor={anchor}
                fontSize={11.5}
                fontWeight={moved || s.focus === k ? 700 : 500}
                className="mono"
                style={{ fill: moved ? 'var(--c-danger)' : 'var(--text)' }}
              >
                {k}
              </text>
            </g>
          );
        })}
      {/* Điểm server */}
      {pts.map((p, i) => {
        const [x, y] = polar(p.pos, R);
        const half = vn > 2 ? 7 : 9;
        const showText = labeled.every((a) => Math.min(Math.abs(a - p.pos), 360 - Math.abs(a - p.pos)) >= (vn > 2 ? 6 : 8));
        if (showText) labeled.push(p.pos);
        return (
          <g key={`pt-${p.node}-${i}`} className={`tone-${NODE_TONE[p.node]}`}>
            <rect
              x={x - half}
              y={y - half}
              width={half * 2}
              height={half * 2}
              rx={3}
              style={{ fill: 'var(--tone)', stroke: 'var(--bg)', strokeWidth: 1.5 }}
            />
            {showText && (
              <text x={x} y={y + (vn > 2 ? 3 : 4)} textAnchor="middle" fontSize={vn > 2 ? 9 : 11} fontWeight={700} style={{ fill: 'var(--bg)' }} className="mono">
                {p.node}
              </text>
            )}
          </g>
        );
      })}
      <text x={CX} y={CY - 6} textAnchor="middle" fontSize={14} className="label" style={{ fill: 'var(--muted)' }}>
        {s.showPoints ? `${pts.length} điểm server` : 'vòng 0..359'}
      </text>
      <text x={CX} y={CY + 14} textAnchor="middle" fontSize={12} className="label" style={{ fill: 'var(--muted)' }}>
        key → điểm kế tiếp theo chiều ↻
      </text>
    </g>
  );
}

function ModTable({ s }: { s: S }) {
  if (!s.showKeys) {
    return (
      <Label x={250} y={290} anchor="middle" size={14} tone="muted">
        (chưa tính hash)
      </Label>
    );
  }
  return (
    <Html x={20} y={50} w={470} h={480}>
      <div className="minitable tone-muted">
        <table>
          <thead>
            <tr>
              <th>key</th>
              <th>hash</th>
              {s.modCols.map((c) => (
                <th key={c.label}>{c.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {KEYS.map((k) => {
              const h = hv(k);
              let prev: string | null = null;
              return (
                <tr key={k} className={s.focus === k ? 'is-hl' : undefined}>
                  <td>{k}</td>
                  <td>{h}</td>
                  {s.modCols.map((c) => {
                    const node = c.nodes[h % c.nodes.length];
                    const changed = prev !== null && prev !== node;
                    prev = node;
                    return (
                      <td key={c.label} style={{ color: changed ? 'var(--c-danger)' : undefined, fontWeight: changed ? 700 : 400 }}>
                        {h % c.nodes.length} → {node}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Html>
  );
}

const BX = 520;
const BW = 420;
const BH = 108;
const BY = (i: number) => 56 + i * 120;
const CHIP_W = 60;

function Buckets({ s }: { s: S }) {
  return (
    <g>
      {ALL_NODES.map((n, i) => {
        const active = s.nodes.includes(n);
        const removed = s.removed.includes(n);
        const cnt = KEYS.filter((k) => s.owner[k] === n).length;
        const sub = removed ? 'đã gỡ (chết)' : !active ? 'chưa thêm' : `${cnt} key`;
        return (
          <Box
            key={n}
            x={BX}
            y={BY(i)}
            w={BW}
            h={BH}
            title={`Server ${n}`}
            sub={sub}
            tone={removed ? 'danger' : NODE_TONE[n]}
            dashed={!active}
            dim={!active}
          />
        );
      })}
      {KEYS.map((k) => {
        const own = s.owner[k];
        if (!own) return null;
        const i = ALL_NODES.indexOf(own);
        const idx = KEYS.filter((x) => s.owner[x] === own).indexOf(k);
        const col = idx % 6;
        const row = Math.floor(idx / 6);
        const x = BX + 12 + col * (CHIP_W + 4) + (row === 0 ? 0 : 0);
        const y = BY(i) + 48 + row * 28;
        const moved = s.moved.includes(k);
        const tone: Tone = moved ? 'danger' : NODE_TONE[own];
        return (
          <Mover key={k} x={x} y={y}>
            <g className={`tone-${tone}`}>
              <rect
                width={CHIP_W}
                height={24}
                rx={6}
                style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: moved ? 2.2 : 1.3 }}
              />
              <text x={CHIP_W / 2} y={16} textAnchor="middle" fontSize={11} fontWeight={600} className="mono">
                {k}
              </text>
            </g>
          </Mover>
        );
      })}
      {s.moved.length > 0 && (
        <Label x={940} y={30} anchor="end" size={14} tone="danger" weight={700}>
          {s.moved.length}/12 key vừa đổi server
        </Label>
      )}
    </g>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần consistent hashing?</h2>
      <p>
        Khi dữ liệu nhiều hơn sức một máy, ta chia nó cho nhiều server (sharding): cache Redis, Memcached, các partition của Cassandra/DynamoDB,
        hay chọn backend cho một user trong load balancer. Ai cũng cần trả lời nhanh câu hỏi "key này ở server nào?" mà không phải hỏi một
        dịch vụ trung tâm. Cách hiển nhiên là <code>hash(key) % N</code>, và nó vỡ ngay khi N thay đổi.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>Hash cả server và key lên cùng một vòng giá trị (0 … 2³²−1).</li>
        <li>Key thuộc về server đầu tiên gặp được khi đi theo chiều kim đồng hồ từ vị trí của key.</li>
        <li>Thêm server: nó chỉ "cắt" lấy một phần cung của hàng xóm. Bớt server: cung của nó nhập vào hàng xóm.</li>
        <li>
          Mỗi server có nhiều <b>virtual node</b> để các cung nhỏ, đều, và khi một server chết thì phần việc rải cho nhiều server thay vì một.
        </li>
      </ol>

      <h2>So sánh</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>hash % N</th>
            <th>Vòng hash + vnodes</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Tra cứu</td>
            <td>O(1)</td>
            <td>O(log(N·v)) bằng binary search</td>
          </tr>
          <tr>
            <td>Thêm 1 server (N → N+1)</td>
            <td>~N/(N+1) key di chuyển (3→4: 75%)</td>
            <td>~1/(N+1) key di chuyển (3→4: 25%), lấy đều từ mọi server nếu đủ vnodes</td>
          </tr>
          <tr>
            <td>Bớt 1 server</td>
            <td>Gần hết key di chuyển (khi danh sách bị dịch)</td>
            <td>Chỉ key của server đó (~1/N)</td>
          </tr>
          <tr>
            <td>Cân bằng tải</td>
            <td>Tốt</td>
            <td>Tốt nếu đủ vnodes; kém nếu 1 điểm/server</td>
          </tr>
        </tbody>
      </table>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Consistent hashing làm tải đều."</b> Không tự động. Với 1 điểm mỗi server, server nặng nhất gánh gấp rưỡi tới gấp đôi mức trung
          bình là chuyện thường (và càng nhiều server càng lệch); cần virtual node, cỡ 100–200 điểm mỗi server (ketama dùng 160).
        </li>
        <li>
          <b>"Chỉ 1/N key di chuyển nên thêm node là miễn phí."</b> Với cache, 1/N key đó thành miss và đổ xuống DB: nên thêm node lúc thấp
          điểm, từng node một. Với database/storage, 1/N dữ liệu phải được <b>copy thật</b> sang node mới (streaming) trước khi chuyển quyền sở
          hữu, tốn băng thông và I/O hàng giờ.
        </li>
        <li>
          <b>"Key nóng sẽ được chia ra."</b> Không. Một key cực nóng vẫn nằm trên một server. Cần cache cục bộ, nhân bản key, hoặc tách key.
        </li>
        <li>
          <b>"Mọi client đều phải thấy cùng danh sách server."</b> Đúng, và đó là phần khó: client có danh sách cũ sẽ đi sai chỗ. Hệ thống thật
          dùng dịch vụ cấu hình (ZooKeeper, etcd qua <a href="#/lesson/raft">Raft</a>) hoặc gossip để đồng bộ vòng.
        </li>
      </ul>

      <h2>Nhân bản trên vòng</h2>
      <p>
        Database kiểu Dynamo/Cassandra không chỉ lưu key ở một node: với replication factor 3, key được lưu ở <b>3 node vật lý khác nhau</b>{' '}
        đầu tiên gặp được theo chiều kim đồng hồ (bỏ qua vnode trùng node vật lý, và thường chọn khác rack/zone). Khi một node chết, hai bản
        còn lại vẫn phục vụ đọc/ghi; vnode giúp việc dựng lại bản sao thứ ba được chia cho nhiều node cùng làm.
      </p>

      <h2>Chọn shard key, tránh hot shard</h2>
      <p>
        Consistent hashing chỉ quyết định "key nào về node nào". Tải có đều hay không còn phụ thuộc <b>bạn hash cái gì</b>:
      </p>
      <ul>
        <li>
          Bảng đơn hàng: hash theo <code>order_id</code> thì đều nhất, nhưng xem "mọi đơn của user X" phải hỏi mọi shard. Hash theo{' '}
          <code>user_id</code> thì đơn của một user nằm chung một chỗ (truy vấn nhanh), đổi lại một khách sỉ cực lớn có thể làm nóng một shard.
        </li>
        <li>
          Tránh key tăng dần theo thời gian kiểu <code>created_at</code> nếu dùng <i>range</i> sharding: mọi ghi mới dồn vào shard cuối. Với hash
          sharding thì key tăng dần lại được rải đều.
        </li>
        <li>
          Key quá nóng (một sản phẩm flash sale, một người nổi tiếng): thêm hậu tố ngẫu nhiên (<code>product:42#0..7</code>) để rải ra 8 node rồi
          gộp khi đọc, hoặc cache cục bộ trong process.
        </li>
      </ul>

      <h2>Các biến thể khác</h2>
      <ul>
        <li>
          <b>Rendezvous hashing (HRW)</b>: với mỗi key, tính <code>hash(key, server)</code> cho mọi server và chọn điểm cao nhất. Không cần vòng,
          tải đều tự nhiên, O(N) mỗi lần tra, hợp khi N nhỏ.
        </li>
        <li>
          <b>Jump consistent hash</b> (Google): vài dòng code, không tốn bộ nhớ, tải rất đều, nhưng server chỉ được đánh số 0..N−1 và chỉ thêm/bớt
          ở cuối danh sách. Hợp cho shard đánh số, không hợp cho cache có server chết bất kỳ.
        </li>
        <li>
          <b>Bảng slot cố định</b> (Redis Cluster 16384 slot, Kafka partition, Elasticsearch shard): số slot không đổi, chỉ gán lại slot cho
          node. Có thêm một tầng gián tiếp nhưng điều khiển được chính xác cái gì di chuyển.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          <b>Memcached clients</b> (libmemcached, spymemcached…): chế độ ketama là consistent hashing phía client, mỗi server 160 điểm.
        </li>
        <li>
          <b>Cassandra / ScyllaDB</b>: mỗi node có nhiều token trên vòng (<code>num_tokens</code>), <code>nodetool ring</code> in ra vòng.
        </li>
        <li>
          <b>Nginx</b>: <code>hash $request_uri consistent;</code> trong upstream dùng ketama (consistent hashing) để chọn backend cache.
        </li>
        <li>
          <b>Redis Cluster</b> dùng biến thể khác: 16384 <i>hash slot</i> cố định, gán slot cho node. Thêm node = chuyển một số slot. Cùng mục
          tiêu: chỉ di chuyển phần cần thiết. Slot = <code>CRC16(key) % 16384</code>; dùng hash tag <code>{'{user:42}'}:cart</code> để ép các key
          liên quan về cùng slot (cần cho MULTI/Lua nhiều key).
        </li>
      </ul>
      <pre>
        <code>{`# Cassandra: token của từng node, và key nằm ở replica nào
nodetool ring
nodetool getendpoints shop orders 1001
# cassandra.yaml: num_tokens: 16

# Redis Cluster: slot nào thuộc node nào
redis-cli cluster shards          # Redis 7+ (cluster slots ở bản cũ)
redis-cli cluster keyslot user:42
redis-cli cluster keyslot "{user:42}:cart"   # cùng slot với {user:42}:orders

# Nginx: chọn backend cache theo URI, thêm/bớt backend chỉ xáo ~1/N
upstream cache_pool {
  hash $request_uri consistent;
  server 10.0.0.1; server 10.0.0.2; server 10.0.0.3;
}`}</code>
      </pre>
      <p>
        Xem thêm: <a href="#/lesson/load-balancing">Load balancing</a>, <a href="#/lesson/cache-aside">Cache-aside</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'consistent-hashing',
  section: 'dist',
  order: 606,
  level: 'Senior',
  title: 'Consistent hashing',
  short: 'Consistent hashing',
  summary: 'Thêm bớt server mà chỉ một phần nhỏ key phải di chuyển, nhờ vòng hash và virtual node.',
  code: [
    { name: 'ring', lang: 'go', source: '', variants: RING, caption: 'Vòng hash với virtual node' },
    { name: 'mod', lang: 'go', source: '', variants: MOD, caption: 'Cách ngây thơ để so sánh' },
  ],
  inputs: [
    {
      key: 'scheme',
      label: 'Cách chia key',
      type: 'select',
      options: [
        { value: 'ring', label: 'Vòng hash (consistent hashing)' },
        { value: 'mod', label: 'hash(key) % N' },
      ],
    },
    { key: 'vnodes', label: 'Virtual nodes mỗi server (vòng hash)', type: 'range', min: 1, max: 8 },
  ],
  defaults: { scheme: 'ring', vnodes: 1 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Server A' },
    { tone: 'dns', label: 'Server B' },
    { tone: 'kernel', label: 'Server C' },
    { tone: 'net', label: 'Server D' },
    { tone: 'danger', label: 'Key vừa đổi server · server đã gỡ' },
  ],
};

export default lesson;
