import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Packet, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Method = 'lww' | 'lamport' | 'vector' | 'hlc';
type NodeId = 'A' | 'B';

interface Ev {
  id: string;
  node: NodeId;
  t: number;
  caption: string;
  stamp: string;
  tone: Tone;
}

interface Arrow {
  key: string;
  from: [NodeId, number];
  to: [NodeId, number];
  text: string;
  /** Gói tin đang bay (vẽ packet ở giữa). */
  flying: boolean;
}

interface Val {
  v: string;
  stamp: string;
  tone: Tone;
}

interface Rep {
  vals: Val[];
  clock: string;
  wall: string;
}

interface S {
  now: number;
  evs: Ev[];
  arrows: Arrow[];
  A: Rep;
  B: Rep;
  items: { name: string; state: 'chưa' | 'còn' | 'mất' }[];
  note: { text: string; tone: Tone } | null;
  hl: string[];
}

const CODE: CodeFile['variants'] = {
  go: {
    file: 'clocks.go',
    source: `// clocks.go: mỗi replica gắn "dấu thời gian" cho mỗi lần ghi
// ---- 1. Last-write-wins theo đồng hồ treo tường
func lwwStamp() int64 { return time.Now().UnixMilli() } // đồng hồ máy này, có thể lệch «lwwStamp»
func lwwMerge(a, b Rec) Rec { «lwwMerge»
	if a.TS >= b.TS { «lwwMerge»
		return a // lớn hơn thắng, bên kia mất «lwwMerge»
	}
	return b «lwwMerge»
}

// ---- 2. Lamport clock
var L uint64
func lamportLocal() Stamp { L++; return Stamp{L, NodeID} } // ghi cục bộ / gửi đi «lamportLocal»
func lamportRecv(msgL uint64) { L = max(L, msgL) + 1 }   // nhận: nhảy qua bên gửi «lamportRecv»
func lamportMerge(a, b Rec) Rec { // so cặp (L, nodeID): vẫn là LWW «lamportMerge»
	if a.Stamp.Less(b.Stamp) { «lamportMerge»
		return b «lamportMerge»
	}
	return a «lamportMerge»
}

// ---- 3. Vector clock (version vector theo replica)
func vcLocal(vc VC) VC { vc[NodeID]++; return vc } «vcLocal»
func vcCompare(a, b VC) string { «vcCompare»
	le, ge := true, true «vcCompare»
	for _, k := range Keys { «vcCompare»
		le, ge = le && a[k] <= b[k], ge && a[k] >= b[k] «vcCompare»
	}
	switch { «vcCompare»
	case le && ge: return "equal" «vcCompare»
	case le: return "before" «vcCompare»
	case ge: return "after" «vcCompare»
	}
	return "concurrent" «vcCompare»
}
func vcMerge(a, b Rec) []Rec { «vcMerge»
	switch vcCompare(a.VC, b.VC) { «vcMerge»
	case "concurrent": return []Rec{a, b} // siblings: để ứng dụng tự gộp «vcMerge»
	case "before": return []Rec{b} «vcMerge»
	}
	return []Rec{a} «vcMerge»
}

// ---- 4. Hybrid logical clock: (giờ vật lý l, bộ đếm c)
var l, c int64 «hlcState»
func hlcLocal() (int64, int64) { «hlcLocal»
	if pt := time.Now().UnixMilli(); pt > l { l, c = pt, 0 } else { c++ } «hlcLocal»
	return l, c «hlcLocal»
}
func hlcRecv(ml, mc int64) { «hlcRecv»
	old := l «hlcRecv»
	l = max(old, ml, time.Now().UnixMilli()) «hlcRecv»
	switch { «hlcRecv»
	case l == old && l == ml: c = max(c, mc) + 1 «hlcRecv»
	case l == old: c++ «hlcRecv»
	case l == ml: c = mc + 1 «hlcRecv»
	default: c = 0 «hlcRecv»
	}
}
`,
  },
  node: {
    file: 'clocks.ts',
    source: `// clocks.ts: mỗi replica gắn "dấu thời gian" cho mỗi lần ghi
// ---- 1. Last-write-wins theo đồng hồ treo tường
const lwwStamp = (): number => Date.now();                    // đồng hồ máy này, có thể lệch «lwwStamp»
const lwwMerge = (a: Rec, b: Rec) => (a.ts >= b.ts ? a : b);  // lớn hơn thắng, bên kia mất «lwwMerge»

// ---- 2. Lamport clock
let L = 0;
function lamportLocal(): [number, string] { L += 1; return [L, NODE_ID]; } // ghi cục bộ / gửi đi «lamportLocal»
function lamportRecv(msgL: number) { L = Math.max(L, msgL) + 1; }          // nhận: nhảy qua bên gửi «lamportRecv»
const lamportMerge = (a: Rec, b: Rec) => (cmp(a.stamp, b.stamp) > 0 ? a : b); // vẫn là LWW «lamportMerge»

// ---- 3. Vector clock (version vector theo replica)
type VC = Record<string, number>;
function vcLocal(vc: VC) { vc[NODE_ID] += 1; return vc; } «vcLocal»
function vcCompare(a: VC, b: VC) { «vcCompare»
  const le = KEYS.every((k) => a[k] <= b[k]), ge = KEYS.every((k) => a[k] >= b[k]); «vcCompare»
  if (le && ge) return "equal"; «vcCompare»
  return le ? "before" : ge ? "after" : "concurrent"; «vcCompare»
}
function vcMerge(a: Rec, b: Rec): Rec[] { «vcMerge»
  const r = vcCompare(a.vc, b.vc); «vcMerge»
  if (r === "concurrent") return [a, b]; // siblings: để ứng dụng tự gộp «vcMerge»
  return r === "before" ? [b] : [a]; «vcMerge»
}

// ---- 4. Hybrid logical clock: (giờ vật lý l, bộ đếm c)
let l = 0, c = 0; «hlcState»
function hlcLocal(): [number, number] { «hlcLocal»
  const pt = Date.now(); «hlcLocal»
  if (pt > l) { l = pt; c = 0; } else c += 1; «hlcLocal»
  return [l, c]; «hlcLocal»
}
function hlcRecv(ml: number, mc: number) { «hlcRecv»
  const pt = Date.now(), old = l; «hlcRecv»
  l = Math.max(old, ml, pt); «hlcRecv»
  c = l === old && l === ml ? Math.max(c, mc) + 1 «hlcRecv»
    : l === old ? c + 1 : l === ml ? mc + 1 : 0; «hlcRecv»
}
`,
  },
  java: {
    file: 'Clocks.java',
    source: `// Clocks.java: mỗi replica gắn "dấu thời gian" cho mỗi lần ghi
final class Clocks {
  // ---- 1. Last-write-wins theo đồng hồ treo tường
  static long lwwStamp() { return System.currentTimeMillis(); } // đồng hồ máy này, có thể lệch «lwwStamp»
  static Rec lwwMerge(Rec a, Rec b) { return a.ts() >= b.ts() ? a : b; } // lớn hơn thắng, bên kia mất «lwwMerge»

  // ---- 2. Lamport clock
  long L = 0;
  Stamp lamportLocal() { L += 1; return new Stamp(L, NODE_ID); } // ghi cục bộ / gửi đi «lamportLocal»
  void lamportRecv(long msgL) { L = Math.max(L, msgL) + 1; }     // nhận: nhảy qua bên gửi «lamportRecv»
  static Rec lamportMerge(Rec a, Rec b) { return a.stamp().compareTo(b.stamp()) > 0 ? a : b; } // vẫn là LWW «lamportMerge»

  // ---- 3. Vector clock (version vector theo replica)
  static Map<String, Long> vcLocal(Map<String, Long> vc) { vc.merge(NODE_ID, 1L, Long::sum); return vc; } «vcLocal»
  static Order vcCompare(Map<String, Long> a, Map<String, Long> b) { «vcCompare»
    boolean le = KEYS.stream().allMatch(k -> a.get(k) <= b.get(k)); «vcCompare»
    boolean ge = KEYS.stream().allMatch(k -> a.get(k) >= b.get(k)); «vcCompare»
    if (le && ge) return Order.EQUAL; «vcCompare»
    return le ? Order.BEFORE : ge ? Order.AFTER : Order.CONCURRENT; «vcCompare»
  }
  static List<Rec> vcMerge(Rec a, Rec b) { «vcMerge»
    Order r = vcCompare(a.vc(), b.vc()); «vcMerge»
    if (r == Order.CONCURRENT) return List.of(a, b); // siblings: để ứng dụng tự gộp «vcMerge»
    return r == Order.BEFORE ? List.of(b) : List.of(a); «vcMerge»
  }

  // ---- 4. Hybrid logical clock: (giờ vật lý l, bộ đếm c)
  long l = 0, c = 0; «hlcState»
  synchronized long[] hlcLocal() { «hlcLocal»
    long pt = System.currentTimeMillis(); «hlcLocal»
    if (pt > l) { l = pt; c = 0; } else c += 1; «hlcLocal»
    return new long[] { l, c }; «hlcLocal»
  }
  synchronized void hlcRecv(long ml, long mc) { «hlcRecv»
    long pt = System.currentTimeMillis(), old = l; «hlcRecv»
    l = Math.max(old, Math.max(ml, pt)); «hlcRecv»
    c = l == old && l == ml ? Math.max(c, mc) + 1 «hlcRecv»
      : l == old ? c + 1 : l == ml ? mc + 1 : 0; «hlcRecv»
  }
}
`,
  },
  csharp: {
    file: 'Clocks.cs',
    source: `// Clocks.cs: mỗi replica gắn "dấu thời gian" cho mỗi lần ghi
class Clocks
{
    // ---- 1. Last-write-wins theo đồng hồ treo tường
    static long LwwStamp() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); // đồng hồ máy này, có thể lệch «lwwStamp»
    static Rec LwwMerge(Rec a, Rec b) => a.Ts >= b.Ts ? a : b; // lớn hơn thắng, bên kia mất «lwwMerge»

    // ---- 2. Lamport clock
    long L = 0;
    (long, string) LamportLocal() { L += 1; return (L, NodeId); } // ghi cục bộ / gửi đi «lamportLocal»
    void LamportRecv(long msgL) => L = Math.Max(L, msgL) + 1;     // nhận: nhảy qua bên gửi «lamportRecv»
    static Rec LamportMerge(Rec a, Rec b) => a.Stamp.CompareTo(b.Stamp) > 0 ? a : b; // vẫn là LWW «lamportMerge»

    // ---- 3. Vector clock (version vector theo replica)
    static Dictionary<string, long> VcLocal(Dictionary<string, long> vc) { vc[NodeId]++; return vc; } «vcLocal»
    static Order VcCompare(Dictionary<string, long> a, Dictionary<string, long> b) «vcCompare»
    {
        bool le = Keys.All(k => a[k] <= b[k]), ge = Keys.All(k => a[k] >= b[k]); «vcCompare»
        if (le && ge) return Order.Equal; «vcCompare»
        return le ? Order.Before : ge ? Order.After : Order.Concurrent; «vcCompare»
    }
    static Rec[] VcMerge(Rec a, Rec b) => VcCompare(a.Vc, b.Vc) switch «vcMerge»
    {
        Order.Concurrent => [a, b], // siblings: để ứng dụng tự gộp «vcMerge»
        Order.Before => [b], «vcMerge»
        _ => [a], «vcMerge»
    };

    // ---- 4. Hybrid logical clock: (giờ vật lý l, bộ đếm c)
    long l = 0, c = 0; «hlcState»
    (long, long) HlcLocal() «hlcLocal»
    {
        long pt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); «hlcLocal»
        if (pt > l) { l = pt; c = 0; } else c += 1; «hlcLocal»
        return (l, c); «hlcLocal»
    }
    void HlcRecv(long ml, long mc) «hlcRecv»
    {
        long pt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), old = l; «hlcRecv»
        l = Math.Max(old, Math.Max(ml, pt)); «hlcRecv»
        c = l == old && l == ml ? Math.Max(c, mc) + 1 «hlcRecv»
          : l == old ? c + 1 : l == ml ? mc + 1 : 0; «hlcRecv»
    }
}
`,
  },
  rust: {
    file: 'clocks.rs',
    source: `// clocks.rs: mỗi replica gắn "dấu thời gian" cho mỗi lần ghi
// ---- 1. Last-write-wins theo đồng hồ treo tường
fn lww_stamp() -> u128 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() } // có thể lệch «lwwStamp»
fn lww_merge(a: Rec, b: Rec) -> Rec { if a.ts >= b.ts { a } else { b } } // lớn hơn thắng, bên kia mất «lwwMerge»

// ---- 2. Lamport clock
impl Lamport {
    fn local(&mut self) -> (u64, NodeId) { self.l += 1; (self.l, NODE_ID) } // ghi cục bộ / gửi đi «lamportLocal»
    fn recv(&mut self, msg_l: u64) { self.l = self.l.max(msg_l) + 1; }      // nhận: nhảy qua bên gửi «lamportRecv»
}
fn lamport_merge(a: Rec, b: Rec) -> Rec { if a.stamp > b.stamp { a } else { b } } // vẫn là LWW «lamportMerge»

// ---- 3. Vector clock (version vector theo replica)
fn vc_local(vc: &mut HashMap<NodeId, u64>) { *vc.entry(NODE_ID).or_default() += 1; } «vcLocal»
fn vc_compare(a: &Vc, b: &Vc) -> Order { «vcCompare»
    let le = KEYS.iter().all(|k| a[k] <= b[k]); «vcCompare»
    let ge = KEYS.iter().all(|k| a[k] >= b[k]); «vcCompare»
    match (le, ge) { (true, true) => Order::Equal, (true, _) => Order::Before, «vcCompare»
                     (_, true) => Order::After, _ => Order::Concurrent } «vcCompare»
}
fn vc_merge(a: Rec, b: Rec) -> Vec<Rec> { «vcMerge»
    match vc_compare(&a.vc, &b.vc) { «vcMerge»
        Order::Concurrent => vec![a, b], // siblings: để ứng dụng tự gộp «vcMerge»
        Order::Before => vec![b], «vcMerge»
        _ => vec![a], «vcMerge»
    }
}

// ---- 4. Hybrid logical clock: (giờ vật lý l, bộ đếm c)
struct Hlc { l: u64, c: u64 } «hlcState»
impl Hlc {
    fn local(&mut self) -> (u64, u64) { «hlcLocal»
        let pt = now_ms(); «hlcLocal»
        if pt > self.l { self.l = pt; self.c = 0; } else { self.c += 1; } «hlcLocal»
        (self.l, self.c) «hlcLocal»
    }
    fn recv(&mut self, ml: u64, mc: u64) { «hlcRecv»
        let old = self.l; «hlcRecv»
        self.l = old.max(ml).max(now_ms()); «hlcRecv»
        self.c = if self.l == old && self.l == ml { self.c.max(mc) + 1 } «hlcRecv»
            else if self.l == old { self.c + 1 } else if self.l == ml { mc + 1 } else { 0 }; «hlcRecv»
    }
}
`,
  },
};
const RULES: Record<Method, { local: string; recv: string; merge: string }> = {
  lww: { local: 'clocks:@lwwStamp', recv: 'clocks:@lwwMerge', merge: 'clocks:@lwwMerge' },
  lamport: { local: 'clocks:@lamportLocal', recv: 'clocks:@lamportRecv', merge: 'clocks:@lamportMerge' },
  vector: { local: 'clocks:@vcLocal', recv: 'clocks:@vcCompare', merge: 'clocks:@vcMerge' },
  hlc: { local: 'clocks:@hlcLocal', recv: 'clocks:@hlcRecv', merge: 'clocks:@lamportMerge' },
};

const NAME: Record<Method, string> = {
  lww: 'Last-write-wins (đồng hồ máy)',
  lamport: 'Lamport clock',
  vector: 'Vector clock',
  hlc: 'Hybrid logical clock',
};

/** Đồng hồ treo tường: A nhanh 2 giây, B đúng. Giờ thật bắt đầu 10:00:00.000. */
const wall = (n: NodeId, t: number) => (t + (n === 'A' ? 2 : 0)).toFixed(3).padStart(6, '0');

/** Dấu thời gian của từng sự kiện theo từng phương pháp. */
const STAMP: Record<Method, Record<string, string>> = {
  lww: { e1: '02.000', e2: 'lưu @02.000', e3: '01.000', e4: 'giữ @02.000', e5: '05.000', e6: '03.100', e7: 'giữ @05.000', e8: 'giữ @05.000' },
  lamport: { e1: 'L=1', e2: 'L=2', e3: 'L=3', e4: 'L=4', e5: 'L=5', e6: 'L=4', e7: 'L=6', e8: 'L=6' },
  vector: { e1: '[1,0]', e2: '[1,0]', e3: '[1,1]', e4: '[1,1]', e5: '[2,1]', e6: '[1,2]', e7: '2 bản', e8: '2 bản' },
  hlc: { e1: '02.000,0', e2: '02.000,1', e3: '02.000,2', e4: '03.500,0', e5: '05.000,0', e6: '03.100,0', e7: '05.000,1', e8: '05.500,0' },
};

const CLOCK: Record<Method, Record<string, string>> = {
  lww: {},
  lamport: { A0: 'L = 0', B0: 'L = 0', e1: 'L = 1', e2: 'L = 2', e3: 'L = 3', e4: 'L = 4', e5: 'L = 5', e6: 'L = 4', e7: 'L = 6', e8: 'L = 6' },
  vector: { A0: '[0,0]', B0: '[0,0]', e1: '[1,0]', e2: '[1,0]', e3: '[1,1]', e4: '[1,1]', e5: '[2,1]', e6: '[1,2]', e7: '[2,2]', e8: '[2,2]' },
  hlc: {
    A0: '(0, 0)',
    B0: '(0, 0)',
    e1: '(02.000, 0)',
    e2: '(02.000, 1)',
    e3: '(02.000, 2)',
    e4: '(03.500, 0)',
    e5: '(05.000, 0)',
    e6: '(03.100, 0)',
    e7: '(05.000, 1)',
    e8: '(05.500, 0)',
  },
};

function build(inputs: Record<string, unknown>) {
  const m = (['lww', 'lamport', 'vector', 'hlc'].includes(String(inputs.method)) ? String(inputs.method) : 'lww') as Method;
  const st = STAMP[m];
  const clk = (id: string) => (m === 'lww' ? '' : CLOCK[m][id]);
  const R = RULES[m];

  const r = recorder<S>({
    now: 0,
    evs: [],
    arrows: [],
    A: { vals: [{ v: '{}', stamp: '', tone: 'muted' }], clock: clk('A0'), wall: wall('A', 0) },
    B: { vals: [{ v: '{}', stamp: '', tone: 'muted' }], clock: clk('B0'), wall: wall('B', 0) },
    items: ['sách', 'bút', 'áo', 'mũ'].map((name) => ({ name, state: 'chưa' as const })),
    note: null,
    hl: [],
  });
  const s = r.state;
  const ev = (id: string, node: NodeId, t: number, caption: string, tone: Tone) => {
    s.now = t;
    s.evs.push({ id, node, t, caption, stamp: st[id], tone });
    s[node].wall = wall(node, t);
    if (m !== 'lww') s[node].clock = clk(id);
  };
  const item = (name: string, state: 'còn' | 'mất') => {
    const it = s.items.find((i) => i.name === name);
    if (it) it.state = state;
  };
  const land = () => {
    for (const a of s.arrows) a.flying = false;
  };

  /* ---------- 1. Bối cảnh ---------- */
  r.step({
    title: 'Hai replica cùng nhận ghi',
    note: (
      <>
        <p>
          Giỏ hàng <code>cart:42</code> được lưu ở hai replica, <b>A</b> (Singapore) và <b>B</b> (Hà Nội). Cả hai đều nhận ghi (multi-leader
          hoặc leaderless kiểu Dynamo/Cassandra) và sao chép cho nhau <b>bất đồng bộ</b>. Laptop của người dùng nói chuyện với A, điện thoại
          nói chuyện với B.
        </p>
        <p>
          Khi hai bản ghi của cùng một key gặp nhau, replica phải quyết định <b>bản nào mới hơn</b>. Phương pháp đang xem:{' '}
          <b>{NAME[m]}</b>. Trục ngang của biểu đồ là <b>giờ thật</b>, thứ mà không máy nào đo được chính xác.
        </p>
      </>
    ),
    log: log.os(`method=${m}`),
  });

  r.step(
    {
      title: 'Đồng hồ của A nhanh 2 giây',
      note: (
        <>
          <p>
            Mỗi máy có đồng hồ thạch anh riêng, chạy lệch vài chục ppm (vài giây mỗi ngày) nếu không được chỉnh. <b>NTP</b> kéo chúng về gần
            giờ chuẩn, thường lệch vài ms trong cùng datacenter, vài chục ms qua Internet. Nhưng NTP có thể hỏng, bị chặn firewall, VM bị
            tạm dừng rồi chạy tiếp, hoặc đồng hồ bị <b>nhảy lùi</b> khi NTP chỉnh mạnh tay.
          </p>
          <p>
            Ở đây NTP của A lỗi từ hôm qua: khi giờ thật là 10:00:00.000, A đọc <code>10:00:02.000</code>, B đọc <code>10:00:00.000</code>.
            Không ai biết điều đó, kể cả A.
          </p>
        </>
      ),
      log: log.warn('A: ntpd không đồng bộ được, lệch +2.000 s'),
    },
    () => {
      s.hl = ['A', 'B'];
    },
  );

  r.step(
    {
      title: `Quy tắc của ${NAME[m]}`,
      note:
        m === 'lww' ? (
          <p>
            Mỗi lần ghi được gắn giờ hệ thống (wall clock, kiểu <code>time.Now()</code> / <code>Date.now()</code>) của máy nhận ghi. Khi hai bản gặp nhau, bản có timestamp <b>lớn hơn</b> thắng, bản kia
            bị bỏ <b>âm thầm</b>. Cassandra, DynamoDB global tables, Redis CRDT cho string... đều dùng một biến thể của LWW. Đơn giản, hội tụ,
            nhưng đúng hay sai phụ thuộc hoàn toàn vào đồng hồ.
          </p>
        ) : m === 'lamport' ? (
          <p>
            Mỗi node giữ một bộ đếm <code>L</code>. Ghi hoặc gửi: <code>L += 1</code>. Nhận message mang <code>L'</code>:{' '}
            <code>L = max(L, L') + 1</code>. So hai bản bằng cặp <code>(L, nodeId)</code>. Không dùng đồng hồ máy nào cả, nên đồng hồ lệch không
            ảnh hưởng.
          </p>
        ) : m === 'vector' ? (
          <p>
            Mỗi bản ghi mang một vector <code>[a, b]</code>: số lần ghi mà bản này "đã biết" từ A và từ B. Ghi ở A thì tăng phần tử của A. So
            hai vector: nếu mọi phần tử ≤ thì bản kia mới hơn; nếu mỗi bên lớn hơn ở một chỗ thì hai bản <b>đồng thời (concurrent)</b>: giữ
            cả hai làm <b>siblings</b>.
          </p>
        ) : (
          <p>
            HLC là cặp <code>(l, c)</code>: <code>l</code> bám theo giờ vật lý lớn nhất từng thấy (của mình hoặc trong message), <code>c</code>{' '}
            là bộ đếm phân biệt các sự kiện cùng <code>l</code>. Nhận message có <code>l</code> lớn hơn thì nhảy theo. Kết quả: gần giờ thật
            như timestamp, nhưng tôn trọng quan hệ nhân quả như Lamport.
          </p>
        ),
      code: m === 'vector' ? 'clocks:@vcLocal,@vcCompare,@vcMerge' : m === 'hlc' ? 'clocks:@hlcState,@hlcLocal,@hlcRecv' : R.merge,
      log: log.os(`rule: ${NAME[m]}`),
    },
    () => {
      s.hl = [];
    },
  );

  /* ---------- 2. Cập nhật có quan hệ nhân quả ---------- */
  r.step(
    {
      title: 'Laptop → A: thêm "sách" vào giỏ',
      note: (
        <p>
          Giờ thật 10:00:00.000. A nhận lệnh, gắn dấu <code>{st.e1}</code>
          {m === 'lww' ? ' (đồng hồ của A, đã nhanh 2 s)' : ''} và lưu <code>{'{sách}'}</code>.
        </p>
      ),
      code: R.local,
      log: log.app(`A: cart={sách} @ ${st.e1}`),
    },
    () => {
      ev('e1', 'A', 0, '+sách', 'app');
      s.A.vals = [{ v: '{sách}', stamp: st.e1, tone: 'app' }];
      item('sách', 'còn');
      s.hl = ['A'];
    },
  );

  r.step(
    {
      title: 'A sao chép sang B',
      note: (
        <p>
          Bản ghi tới B sau 0,5 s (mạng liên lục địa, hàng đợi sao chép).{' '}
          {m === 'lamport' && (
            <>
              B đang có <code>L = 0</code>, nhận <code>L = 1</code> nên đặt <code>L = max(0, 1) + 1 = 2</code>.
            </>
          )}
          {m === 'hlc' && (
            <>
              Đồng hồ vật lý của B mới là 00.500, nhưng message mang <code>l = 02.000</code>, lớn hơn. B nhảy theo:{' '}
              <code>(02.000, 1)</code>. Từ giờ mọi thứ B làm đều "sau" lần ghi của A.
            </>
          )}
          {m === 'vector' && (
            <>
              B lưu bản <code>{'{sách}'}</code> cùng vector <code>[1,0]</code>: "đã biết 1 lần ghi của A, 0 của B".
            </>
          )}
          {m === 'lww' && <>B lưu {'{sách}'} kèm timestamp 02.000 của A, dù đồng hồ của B mới chỉ 00.500.</>}
        </p>
      ),
      code: R.recv,
      log: log.net(`A → B: {sách} @ ${st.e1}`),
    },
    () => {
      s.arrows.push({ key: 'm1', from: ['A', 0], to: ['B', 0.5], text: '{sách}', flying: true });
      ev('e2', 'B', 0.5, 'nhận', 'net');
      s.B.vals = [{ v: '{sách}', stamp: st.e1, tone: 'app' }];
      s.hl = ['B'];
    },
  );

  const lost = m === 'lww';
  r.step(
    {
      title: 'Điện thoại → B: thấy {sách}, thêm "bút"',
      note: (
        <>
          <p>
            Giờ thật 10:00:01.000, <b>một giây sau</b> lần ghi của A. Người dùng mở app trên điện thoại, <b>thấy</b> giỏ có sách, rồi thêm bút.
            Lần ghi này <b>phụ thuộc</b> lần ghi trước: nó xảy ra sau, và người ghi đã biết lần trước.
          </p>
          {lost ? (
            <p>
              B gắn timestamp theo đồng hồ của mình: <code>01.000</code>. Nhưng bản đang có mang <code>02.000</code> (đồng hồ nhanh của A). Theo
              LWW, <code>01.000 &lt; 02.000</code> nên bản mới <b>thua</b> ngay tại B. Server vẫn trả <code>200 OK</code>.
            </p>
          ) : (
            <p>
              B gắn dấu <code>{st.e3}</code>, lớn hơn dấu của bản cũ <code>{st.e1}</code>. Bản mới thắng, B lưu <code>{'{sách, bút}'}</code>.
            </p>
          )}
        </>
      ),
      code: R.local,
      log: lost ? log.warn('B: ghi {sách,bút}@01.000 < 02.000 → bị bỏ') : log.app(`B: cart={sách,bút} @ ${st.e3}`),
    },
    () => {
      land();
      ev('e3', 'B', 1, '+bút', lost ? 'danger' : 'app');
      if (lost) {
        s.B.vals = [{ v: '{sách}', stamp: st.e1, tone: 'app' }];
        item('bút', 'mất');
        s.note = { text: 'ghi OK nhưng đọc lại không thấy bút', tone: 'danger' };
      } else {
        s.B.vals = [{ v: '{sách, bút}', stamp: st.e3, tone: 'app' }];
        item('bút', 'còn');
      }
      s.hl = ['B'];
    },
  );

  r.step(
    {
      title: 'B sao chép sang A, A so sánh',
      note: lost ? (
        <p>
          A nhận <code>{'{sách, bút}'}@01.000</code>, so với bản của mình <code>{'{sách}'}@02.000</code>: bản của mình lớn hơn, giữ nguyên. Cả
          hai replica <b>hội tụ</b> về cùng giá trị... nhưng là giá trị sai. Lần ghi xảy ra sau theo giờ thật lại bị coi là cũ hơn, chỉ vì đồng
          hồ của A chạy nhanh.
        </p>
      ) : (
        <p>
          A nhận bản <code>{'{sách, bút}'}</code> mang <code>{st.e3}</code>, so với bản của mình <code>{st.e1}</code>.{' '}
          {m === 'vector' ? (
            <>
              <code>[1,0] ≤ [1,1]</code> ở mọi vị trí: bản của B <b>biết</b> bản của A, nên mới hơn hẳn.
            </>
          ) : (
            <>Dấu của B lớn hơn.</>
          )}{' '}
          A thay bằng <code>{'{sách, bút}'}</code>.{' '}
          {m === 'hlc' && (
            <>
              Đồng hồ HLC của A nhảy lên <code>(03.500, 0)</code> theo giờ vật lý của chính A.
            </>
          )}
        </p>
      ),
      code: R.recv,
      log: lost ? log.warn('A: 02.000 > 01.000 → giữ {sách}') : log.net(`B → A: {sách,bút} @ ${st.e3} thắng`),
    },
    () => {
      s.arrows.push({ key: 'm2', from: ['B', 1], to: ['A', 1.5], text: lost ? '{sách,bút} 01.000' : '{sách,bút}', flying: true });
      ev('e4', 'A', 1.5, 'nhận', lost ? 'danger' : 'net');
      if (!lost) s.A.vals = [{ v: '{sách, bút}', stamp: st.e3, tone: 'app' }];
      s.hl = ['A'];
    },
  );

  r.step(
    {
      title: lost ? 'Kết quả: lần ghi "bút" biến mất' : 'Kết quả: thứ tự nhân quả được giữ',
      note: lost ? (
        <>
          <p>
            Người dùng mở lại giỏ, chỉ thấy sách. Không lỗi, không log, không cảnh báo: dữ liệu <b>mất trong im lặng</b>. Đây là lý do câu
            "timestamp lớn hơn thì mới hơn" chỉ đúng khi mọi đồng hồ đúng, mà trong hệ phân tán không có gì đảm bảo điều đó.
          </p>
          <p className="muted">Thử chọn Lamport, vector clock hoặc HLC trong Inputs: cả ba đều giữ được bút ở bước này.</p>
        </>
      ) : (
        <p>
          Cả hai replica đều có <code>{'{sách, bút}'}</code>, dù đồng hồ của A lệch 2 s.{' '}
          {m === 'hlc'
            ? 'HLC vẫn mang giờ vật lý (gần đúng), nhưng không bao giờ cho sự kiện sau mang dấu nhỏ hơn sự kiện trước mà nó đã thấy.'
            : 'Phương pháp này không dùng đồng hồ máy để so, nên đồng hồ lệch không làm sai thứ tự.'}
        </p>
      ),
      log: lost ? log.warn('đọc cart:42 → {sách} (mất "bút")') : log.ok('đọc cart:42 → {sách, bút}'),
    },
    () => {
      land();
      s.hl = ['A', 'B'];
    },
  );

  r.step(
    {
      title: 'Sửa NTP cho chuẩn là xong?',
      note: (
        <>
          <p>
            Sửa NTP giảm độ lệch từ giây xuống mili giây, nhưng <b>không về 0</b>. Hai lần ghi cách nhau ít hơn độ lệch vẫn có thể bị đảo thứ
            tự, và với hàng nghìn lần ghi mỗi giây thì chuyện đó xảy ra hằng ngày. Ngoài ra đồng hồ còn có thể nhảy lùi khi NTP chỉnh bước.
          </p>
          <p>
            Câu hỏi đúng không phải "lần ghi nào có giờ lớn hơn" mà là "lần ghi nào <b>đã biết</b> lần kia". Đó là thông tin về{' '}
            <b>nhân quả</b>, và ta có thể theo dõi nó mà không cần đồng hồ.
          </p>
        </>
      ),
      log: log.os('NTP: lệch ms, không phải 0'),
    },
    () => {
      s.hl = [];
    },
  );

  r.step(
    {
      title: 'Happened-before: thứ tự duy nhất ta tin được',
      note: (
        <>
          <p>
            Lamport (1978) định nghĩa quan hệ <b>xảy ra trước</b> <code>a → b</code>: a và b cùng một node và a trước b; hoặc a là gửi, b là
            nhận message đó; hoặc bắc cầu. Ở đây <code>+sách → nhận → +bút</code>. Nếu không có chuỗi nào nối a với b theo cả hai chiều, a và b{' '}
            <b>đồng thời</b>: không ai "đúng" trước.
          </p>
          <p>
            Lamport clock đảm bảo: <code>a → b ⇒ L(a) &lt; L(b)</code>. Chiều ngược lại <b>không</b> đúng: <code>L(a) &lt; L(b)</code> không nói a
            xảy ra trước b. Vector clock đảm bảo cả hai chiều: <code>a → b ⇔ VC(a) &lt; VC(b)</code>, nên nó phát hiện được đồng thời.
          </p>
        </>
      ),
      code: m === 'vector' ? 'clocks:@vcCompare' : 'clocks:@lamportLocal,@lamportRecv',
      log: log.os('a → b  ⇒  L(a) < L(b);  VC(a) < VC(b)  ⇔  a → b'),
    },
    () => {
      s.hl = [];
      s.note = lost ? s.note : null;
    },
  );

  /* ---------- 3. Ghi đồng thời ---------- */
  r.step(
    {
      title: 'Hai lần ghi đồng thời: laptop +áo, điện thoại +mũ',
      note: (
        <>
          <p>
            Giờ thật 10:00:03.000 và 03.100. Laptop thêm áo vào A, điện thoại thêm mũ vào B. Hai lần ghi cách nhau 0,1 s, chưa bên nào kịp
            nhận bản sao của bên kia: chúng <b>đồng thời</b>. Không có thứ tự "đúng" nào giữa chúng; câu trả lời đúng là giỏ có <b>cả hai</b>.
          </p>
          <p>
            A gắn <code>{st.e5}</code>, B gắn <code>{st.e6}</code>.
            {m === 'lamport' && ' Lamport của A lớn hơn chỉ vì A đã "đếm" nhiều sự kiện hơn, không phải vì áo xảy ra sau.'}
            {m === 'vector' && ' Vector của A lớn hơn ở vị trí A, vector của B lớn hơn ở vị trí B.'}
          </p>
        </>
      ),
      code: R.local,
      log: [log.app(`A: +áo @ ${st.e5}`), log.app(`B: +mũ @ ${st.e6}`)],
    },
    () => {
      ev('e5', 'A', 3, '+áo', 'app');
      ev('e6', 'B', 3.1, '+mũ', 'app');
      s.A.vals = [{ v: lost ? '{sách, áo}' : '{sách, bút, áo}', stamp: st.e5, tone: 'app' }];
      s.B.vals = [{ v: lost ? '{sách, mũ}' : '{sách, bút, mũ}', stamp: st.e6, tone: 'app' }];
      item('áo', 'còn');
      item('mũ', 'còn');
      s.note = null;
      s.hl = ['A', 'B'];
    },
  );

  const vec = m === 'vector';
  const winText = lost ? '{sách, áo}' : '{sách, bút, áo}';
  r.step(
    {
      title: 'Sao chép chéo: hai bản gặp nhau',
      note: vec ? (
        <>
          <p>
            A nhận <code>[1,2]</code>, so với <code>[2,1]</code> của mình: A lớn hơn ở vị trí A, B lớn hơn ở vị trí B.{' '}
            Hàm so sánh vector trả về <b>concurrent</b>. Replica không tự chọn mà giữ <b>cả hai bản</b> (siblings), mỗi bản kèm vector
            của nó. B làm y hệt.
          </p>
          <p className="muted">Riak gọi đây là siblings; Dynamo (bài báo 2007) trả cả hai cho client lúc đọc.</p>
        </>
      ) : (
        <>
          <p>
            Mỗi bên so dấu: <code>{st.e5}</code> với <code>{st.e6}</code>. Bản của A lớn hơn nên <b>thắng ở cả hai replica</b>. Hội tụ, nhưng{' '}
            <code>mũ</code> biến mất.
          </p>
          <p>
            {m === 'lww'
              ? 'Ngay cả khi đồng hồ chuẩn tuyệt đối, LWW vẫn bỏ một trong hai lần ghi đồng thời: nó được thiết kế như vậy.'
              : m === 'lamport'
                ? 'Lamport không phân biệt được "xảy ra sau" với "đồng thời", nên nó vẫn chọn một bản và bỏ bản kia, giống LWW.'
                : 'HLC cũng vậy: nó cho thứ tự toàn phần nhất quán với nhân quả, nhưng không phát hiện xung đột. Gặp đồng thời thì vẫn LWW.'}
          </p>
        </>
      ),
      code: R.merge,
      log: vec ? log.warn('A, B: [2,1] ∥ [1,2] → concurrent, giữ 2 siblings') : log.warn(`A, B: ${st.e5} > ${st.e6} → giữ ${winText}, mất "mũ"`),
    },
    () => {
      s.arrows.push({ key: 'm3', from: ['A', 3], to: ['B', 3.6], text: '+áo', flying: true });
      s.arrows.push({ key: 'm4', from: ['B', 3.1], to: ['A', 3.5], text: '+mũ', flying: true });
      ev('e8', 'A', 3.5, vec ? 'xung đột' : 'nhận', vec ? 'dns' : 'danger');
      ev('e7', 'B', 3.6, vec ? 'xung đột' : 'nhận', vec ? 'dns' : 'danger');
      if (vec) {
        const sib: Val[] = [
          { v: '{sách, bút, áo}', stamp: '[2,1]', tone: 'dns' },
          { v: '{sách, bút, mũ}', stamp: '[1,2]', tone: 'dns' },
        ];
        s.A.vals = sib.map((x) => ({ ...x }));
        s.B.vals = sib.map((x) => ({ ...x }));
        s.note = { text: 'phát hiện xung đột: 2 siblings', tone: 'dns' };
      } else {
        s.A.vals = [{ v: winText, stamp: st.e5, tone: 'app' }];
        s.B.vals = [{ v: winText, stamp: st.e5, tone: 'app' }];
        item('mũ', 'mất');
        s.note = { text: 'mất "mũ" trong im lặng', tone: 'danger' };
      }
      s.hl = ['A', 'B'];
    },
  );

  if (vec) {
    r.step(
      {
        title: 'Client đọc siblings và tự gộp',
        note: (
          <>
            <p>
              Lần đọc tiếp theo trả <b>cả hai</b> bản cùng "context" (vector đã gộp <code>[2,2]</code>). Chỉ ứng dụng mới biết gộp thế nào:
              giỏ hàng thì lấy <b>hợp</b> hai tập hợp: <code>{'{sách, bút, áo, mũ}'}</code>.
            </p>
            <p>
              Client ghi bản đã gộp kèm context <code>[2,2]</code>. A tăng phần của mình: <code>[3,2]</code>, lớn hơn cả hai sibling nên thay
              thế chúng. Không mất lần ghi nào.
            </p>
          </>
        ),
        code: 'clocks:@vcMerge',
        log: log.ok('client: merge → {sách,bút,áo,mũ} @ [3,2]'),
      },
      () => {
        land();
        s.now = 3.9;
        const merged: Val = { v: '{sách, bút, áo, mũ}', stamp: '[3,2]', tone: 'ok' };
        s.A.vals = [{ ...merged }];
        s.B.vals = [{ ...merged }];
        s.A.clock = '[3,2]';
        s.B.clock = '[3,2]';
        s.note = { text: 'gộp xong: không mất gì', tone: 'ok' };
        s.hl = ['A', 'B'];
      },
    );
    r.step(
      {
        title: 'Cái giá của vector clock',
        note: (
          <ul>
            <li>
              Vector to theo số replica (hoặc số client nếu đánh theo client). Riak dùng <b>dotted version vectors</b> và cắt tỉa để giới hạn
              kích thước.
            </li>
            <li>
              Ứng dụng phải viết <b>hàm gộp</b>. Hợp tập hợp nghe dễ, nhưng làm "xoá mũ" sống lại nếu một bên đã xoá. Muốn gộp tự động và đúng
              thì dùng <b>CRDT</b> (OR-Set, counter), thứ Redis Enterprise, Riak, Automerge dùng.
            </li>
            <li>Nó chỉ phát hiện xung đột, không ngăn. Cần ngăn hẳn (số dư tài khoản) thì phải đi qua một leader hoặc đồng thuận.</li>
          </ul>
        ),
        log: log.os('vector clock = phát hiện, không giải quyết'),
      },
      () => {
        s.hl = [];
      },
    );
  } else {
    r.step(
      {
        title: m === 'hlc' ? 'HLC: tốt cho thứ tự, không cho xung đột' : 'Phát hiện được không? Không.',
        note:
          m === 'hlc' ? (
            <>
              <p>
                HLC giữ được nhân quả (bút không mất) và vẫn gần giờ thật (lệch tối đa bằng độ lệch đồng hồ lớn nhất), nên dùng làm timestamp
                cho MVCC và đọc snapshot: CockroachDB, YugabyteDB, MongoDB (cluster time) dùng các biến thể. HLC có thể đóng gói trong 64 bit,
                nhưng kích thước tuỳ implementation; CockroachDB dùng wall time 64 bit và logical counter 32 bit.
              </p>
              <p>
                Nhưng như mọi thứ tự toàn phần, nó không cho biết hai lần ghi là đồng thời. Muốn không mất <code>mũ</code>, cần vector clock,
                CRDT, hoặc không cho ghi đồng thời ngay từ đầu (một leader cho mỗi key).
              </p>
            </>
          ) : (
            <>
              <p>
                {m === 'lww'
                  ? 'LWW mất hai lần ghi: "bút" vì đồng hồ lệch, "mũ" vì ghi đồng thời.'
                  : 'Lamport cứu được "bút" nhưng vẫn mất "mũ".'}{' '}
                Phương pháp cho <b>thứ tự toàn phần</b> (mọi cặp đều so được) thì luôn phải chọn một bên khi đồng thời.
              </p>
              <p>
                LWW chấp nhận được khi lần ghi sau <b>thay thế hoàn toàn</b> lần trước và mất một bản là vô hại: vị trí GPS mới nhất, trạng
                thái online, cache. Không chấp nhận được cho giỏ hàng, số dư, bộ đếm.
              </p>
            </>
          ),
        code: R.merge,
        log: log.warn('thứ tự toàn phần ⇒ không phát hiện đồng thời'),
      },
      () => {
        land();
        s.now = 3.9;
        s.hl = [];
      },
    );
  }

  r.step(
    {
      title: 'Chọn gì trong thực tế?',
      note: (
        <ul>
          <li>
            Dữ liệu "bản mới thay bản cũ" (vị trí GPS, trạng thái online): LWW là đủ, nhưng nên dùng HLC hoặc dấu do một nơi cấp thay cho
            đồng hồ của từng máy.
          </li>
          <li>Bộ đếm, tập hợp, giỏ hàng: CRDT, hoặc vector clock + hàm gộp.</li>
          <li>
            Số dư, tồn kho, thứ không được phép xung đột: đừng cho ghi đồng thời. Một leader cho mỗi key (Raft, primary DB, partition Kafka
            theo key) tự sắp thứ tự giùm bạn.
          </li>
        </ul>
      ),
      log: log.os('tránh xung đột > phát hiện xung đột > LWW'),
    },
    () => {
      s.hl = [];
    },
  );

  r.step(
    {
      title: 'Tổng kết',
      note: (
        <>
          <p>
            Đồng hồ máy <b>không</b> sắp được thứ tự sự kiện giữa các máy. <b>Lamport</b> cho thứ tự tôn trọng nhân quả nhưng không phân biệt
            đồng thời. <b>Vector clock</b> phát hiện đồng thời, đổi lại kích thước và hàm gộp. <b>HLC</b> là Lamport mang giờ vật lý, rất hợp
            làm timestamp của database phân tán.
          </p>
          <p>
            Thử đổi <b>Cách sắp thứ tự</b> trong Inputs và đếm xem mỗi phương pháp giữ được món nào trong giỏ.
          </p>
        </>
      ),
      log: log.ok(`kết quả (${m}): ${s.items.filter((i) => i.state === 'còn').map((i) => i.name).join(', ')}`),
    },
    () => {
      s.hl = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const X0 = 130;
const PX = 190;
const YA = 112;
const YB = 222;
const xOf = (t: number) => X0 + t * PX;
const yOf = (n: NodeId) => (n === 'A' ? YA : YB);

function ReplicaBox({ x, id, rep, method, active }: { x: number; id: NodeId; rep: Rep; method: Method; active: boolean }) {
  return (
    <Box x={x} y={300} w={300} h={222} title={`Replica ${id}`} sub={id === 'A' ? 'đồng hồ nhanh +2 s' : 'đồng hồ đúng'} tone={id === 'A' ? 'kernel' : 'net'} active={active}>
      <text x={12} y={64} className="mono" fontSize={12}>
        đồng hồ máy: 10:00:{rep.wall}
      </text>
      {method !== 'lww' && (
        <text x={12} y={84} className="mono" fontSize={12}>
          {method === 'lamport' ? 'Lamport' : method === 'vector' ? 'vector' : 'HLC'}: {rep.clock}
        </text>
      )}
      <text x={12} y={114} className="label" fontSize={14} fontWeight={600}>
        cart:42
      </text>
      {rep.vals.map((v, i) => (
        <g key={i} className={`tone-${v.tone}`}>
          <rect x={12} y={124 + i * 40} width={276} height={32} rx={7} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 1.4 }} />
          <text x={22} y={145 + i * 40} className="mono" fontSize={12} fontWeight={600}>
            {v.v}
          </text>
          <text x={280} y={145 + i * 40} className="mono" fontSize={11} textAnchor="end" style={{ fill: 'var(--muted)' }}>
            {v.stamp ? `@${v.stamp}` : ''}
          </text>
        </g>
      ))}
    </Box>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const m = (String(inputs.method ?? 'lww') as Method) || 'lww';
  const h = (k: string) => s.hl.includes(k);
  return (
    <Stage label="Đồng hồ và thứ tự sự kiện giữa hai replica">
      <Label x={20} y={28} size={16} weight={700}>
        {NAME[m] ?? NAME.lww} · biểu đồ không–thời gian
      </Label>

      {/* Trục giờ thật */}
      {[0, 1, 2, 3, 4].map((t) => (
        <g key={t}>
          <line x1={xOf(t)} y1={YA - 6} x2={xOf(t)} y2={YB + 50} style={{ stroke: 'var(--line-2)', strokeDasharray: '2 5' }} />
          <text x={xOf(t)} y={290} textAnchor="middle" className="mono" fontSize={11} style={{ fill: 'var(--muted)' }}>
            {`${t}s`}
          </text>
        </g>
      ))}
      <Label x={20} y={290} size={13} tone="muted">
        giờ thật →
      </Label>
      <line x1={xOf(s.now)} y1={YA - 40} x2={xOf(s.now)} y2={YB + 50} className="tone-danger" style={{ stroke: 'var(--tone)', strokeWidth: 1.5, opacity: 0.55, transition: 'all var(--dur)' }} />

      {(['A', 'B'] as NodeId[]).map((n) => (
        <g key={n} className={`tone-${n === 'A' ? 'kernel' : 'net'}`}>
          <line x1={X0 - 30} y1={yOf(n)} x2={910} y2={yOf(n)} style={{ stroke: 'var(--tone)', strokeWidth: h(n) ? 3 : 2 }} />
          <circle cx={56} cy={yOf(n)} r={20} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: 2 }} />
          <text x={56} y={yOf(n) + 6} textAnchor="middle" fontSize={17} fontWeight={700} className="label">
            {n}
          </text>
        </g>
      ))}

      {/* Message sao chép */}
      {s.arrows.map((a) => (
        <Wire
          key={a.key}
          from={[xOf(a.from[1]), yOf(a.from[0])]}
          to={[xOf(a.to[1]), yOf(a.to[0]) + (a.to[0] === 'A' ? 8 : -8)]}
          tone="dns"
          arrow="end"
          active={a.flying}
        />
      ))}

      {/* Sự kiện */}
      {s.evs.map((e) => {
        const x = xOf(e.t);
        const y = yOf(e.node);
        const up = e.node === 'A';
        return (
          <g key={e.id} className={`tone-${e.tone}`}>
            <circle cx={x} cy={y} r={7} style={{ fill: 'var(--tone)', stroke: 'var(--bg)', strokeWidth: 1.5 }} />
            <text x={x} y={up ? y - 34 : y + 30} textAnchor="middle" fontSize={13} fontWeight={700} className="label tone-text">
              {e.caption}
            </text>
            <text x={x} y={up ? y - 16 : y + 47} textAnchor="middle" fontSize={11} className="mono">
              {e.stamp}
            </text>
          </g>
        );
      })}
      {s.arrows
        .filter((a) => a.flying)
        .map((a) => {
          const f = 0.38;
          const x = xOf(a.from[1]) + (xOf(a.to[1]) - xOf(a.from[1])) * f;
          const y = yOf(a.from[0]) + (yOf(a.to[0]) - yOf(a.from[0])) * f;
          return <Packet key={`p-${a.key}`} x={x} y={y} layers={[{ text: a.text, tone: 'dns' }]} />;
        })}

      <ReplicaBox x={20} id="A" rep={s.A} method={m} active={h('A')} />
      <ReplicaBox x={336} id="B" rep={s.B} method={m} active={h('B')} />

      {/* Kết quả */}
      <Box x={652} y={300} w={288} h={222} title="Giỏ thật sự phải có" tone={s.note?.tone ?? 'muted'} dashed={!s.note}>
        {s.items.map((it, i) => (
          <g key={it.name}>
            <text x={14} y={66 + i * 26} className="label" fontSize={14}>
              {it.name}
            </text>
            <text
              x={274}
              y={66 + i * 26}
              textAnchor="end"
              fontSize={14}
              fontWeight={700}
              className={`label tone-text tone-${it.state === 'còn' ? 'ok' : it.state === 'mất' ? 'danger' : 'muted'}`}
            >
              {it.state === 'còn' ? '✓ còn' : it.state === 'mất' ? '✗ mất' : '· chưa ghi'}
            </text>
          </g>
        ))}
        {s.note && <Pill x={14} y={180} text={s.note.text} tone={s.note.tone} solid />}
      </Box>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao không dùng timestamp để sắp thứ tự?</h2>
      <p>
        Trên một máy, "sự kiện nào trước" là câu hỏi dễ: có một đồng hồ, một luồng lệnh. Trên nhiều máy, mỗi máy có đồng hồ riêng và chúng{' '}
        <b>không bao giờ khớp hoàn toàn</b>. Hai lần ghi cách nhau 1 giây ở hai máy có thể mang timestamp ngược thứ tự nếu một đồng hồ lệch hơn
        1 giây. Hệ quả là các lỗi khó tìm nhất: cập nhật biến mất, log sắp sai thứ tự, "đơn bị huỷ trước khi được tạo".
      </p>
      <h3>Đồng hồ máy sai theo những cách nào</h3>
      <ul>
        <li>
          <b>Trôi (drift)</b>: thạch anh lệch 10–100 ppm, tức 1–9 giây mỗi ngày nếu không chỉnh.
        </li>
        <li>
          <b>NTP chỉ giảm lệch, không xoá</b>: trong datacenter cỡ ms, qua Internet cỡ chục ms, mạng bất đối xứng làm sai hơn. NTP hỏng thì
          không ai báo.
        </li>
        <li>
          <b>Nhảy</b>: NTP chỉnh bước (step) làm đồng hồ nhảy tới hoặc <b>lùi</b>; VM bị tạm dừng (live migration, GC dài) rồi chạy tiếp;
          giây nhuận.
        </li>
        <li>
          Vì vậy đo khoảng thời gian (timeout, latency) phải dùng <b>đồng hồ đơn điệu</b> (<code>process.hrtime</code>,{' '}
          <code>clock_gettime(CLOCK_MONOTONIC)</code>, <code>time.monotonic()</code>), không dùng <code>Date.now()</code>.
        </li>
      </ul>

      <h2>Cách hoạt động</h2>
      <h3>Lamport clock</h3>
      <ol>
        <li>Mỗi node giữ bộ đếm L, bắt đầu từ 0.</li>
        <li>Trước mỗi sự kiện cục bộ hoặc gửi message: L = L + 1, gắn L vào message.</li>
        <li>Nhận message mang L': L = max(L, L') + 1.</li>
        <li>Thứ tự toàn phần: so (L, nodeId).</li>
      </ol>
      <p>
        Đảm bảo: nếu a <b>xảy ra trước</b> b thì L(a) &lt; L(b). Không đảm bảo chiều ngược lại, nên không phát hiện được đồng thời. Dùng khi
        cần một thứ tự nhất quán với nhân quả, ví dụ sắp thứ tự yêu cầu khoá trong thuật toán mutual exclusion, hoặc gán số thứ tự cho sự kiện.
      </p>
      <h3>Vector clock / version vector</h3>
      <p>
        Mỗi node giữ một vector, mỗi phần tử ứng với một node. Ghi cục bộ tăng phần tử của mình; nhận thì lấy max từng phần tử. So sánh: V ≤ W
        nếu mọi phần tử ≤. Nếu không bên nào ≤ bên nào: <b>đồng thời</b>. Đảm bảo hai chiều: a → b ⇔ V(a) &lt; V(b).
      </p>
      <p className="muted">
        Phân biệt nhỏ: <i>vector clock</i> gốc theo dõi mọi sự kiện của tiến trình (cả gửi, nhận); <i>version vector</i> gắn với từng phiên
        bản dữ liệu và chỉ tăng khi ghi. Bài mô phỏng dùng version vector theo replica, giống Dynamo/Riak; nhiều tài liệu gọi chung là vector
        clock.
      </p>
      <h3>Hybrid logical clock (HLC)</h3>
      <p>
        Cặp (l, c): <code>l</code> là giờ vật lý lớn nhất từng thấy, <code>c</code> là bộ đếm khi <code>l</code> không tăng. Giữ được tính chất
        của Lamport (nhân quả), lại luôn gần giờ thật trong phạm vi độ lệch đồng hồ, nên đọc được như timestamp và dùng cho MVCC/snapshot.
        CockroachDB còn từ chối node có đồng hồ lệch quá <code>--max-offset</code> (mặc định 500 ms) để giữ đảm bảo của nó.
      </p>

      <h2>So sánh</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Timestamp + LWW</th>
            <th>Lamport</th>
            <th>Vector</th>
            <th>HLC</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Đúng nhân quả khi đồng hồ lệch</td>
            <td>Không</td>
            <td>Có</td>
            <td>Có</td>
            <td>Có</td>
          </tr>
          <tr>
            <td>Phát hiện ghi đồng thời</td>
            <td>Không</td>
            <td>Không</td>
            <td>Có</td>
            <td>Không</td>
          </tr>
          <tr>
            <td>Kích thước</td>
            <td>8 byte</td>
            <td>8 byte</td>
            <td>O(số node)</td>
            <td>Tuỳ cách mã hoá (vd 64 + 32 bit)</td>
          </tr>
          <tr>
            <td>Gần giờ thật</td>
            <td>Có (nếu đồng hồ đúng)</td>
            <td>Không</td>
            <td>Không</td>
            <td>Có</td>
          </tr>
          <tr>
            <td>Dùng ở</td>
            <td>Cassandra, DynamoDB global tables</td>
            <td>Thuật toán phân tán, số thứ tự</td>
            <td>Dynamo, Riak, Voldemort</td>
            <td>CockroachDB, YugabyteDB, MongoDB</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>
            <code>ORDER BY created_at</code> từ nhiều server
          </b>
          : created_at do app server gắn, mỗi server một đồng hồ. Cần thứ tự thật thì để một nơi cấp số (sequence của DB, offset của Kafka
          partition).
        </li>
        <li>
          <b>Cập nhật có điều kiện bằng timestamp</b>: <code>UPDATE … WHERE updated_at &lt; :ts</code> giữa nhiều writer là LWW trá hình. Dùng
          cột version tăng dần (optimistic locking) do chính DB quyết định.
        </li>
        <li>
          <b>Tin rằng NTP đủ tốt</b>: đủ cho log và dashboard, không đủ cho tính đúng đắn. Google Spanner phải dùng GPS + đồng hồ nguyên tử và
          TrueTime (khoảng sai số) để dùng giờ thật cho thứ tự, và vẫn phải <i>chờ</i> hết khoảng sai số khi commit.
        </li>
        <li>
          <b>LWW ở Cassandra</b>: client tự gắn timestamp (<code>USING TIMESTAMP</code>) hoặc app server lệch giờ làm lần ghi mới "thua" lần
          ghi cũ, hoặc DELETE bị "hồi sinh". Đồng bộ NTP chặt và tránh đọc–sửa–ghi trên cùng cell.
        </li>
        <li>
          <b>Hàm gộp siblings làm dữ liệu đã xoá sống lại</b>: hợp hai tập hợp không biết món nào đã bị xoá. Dùng CRDT (OR-Set) hoặc lưu
          tombstone.
        </li>
      </ul>

      <h2>Góc senior</h2>
      <ul>
        <li>
          Cách đơn giản nhất để khỏi phải giải quyết xung đột: <b>đừng để xảy ra ghi đồng thời</b>. Mỗi key một leader (single-leader
          replication, <a href="#/lesson/raft">Raft</a>, partition Kafka theo key). Chỉ chọn multi-leader/leaderless khi thật sự cần ghi ở
          nhiều vùng hoặc chịu được mất mạng.
        </li>
        <li>
          Khi phải nhận ghi ở nhiều nơi, chọn theo dữ liệu: LWW cho dữ liệu "bản mới thay bản cũ" (vị trí, trạng thái), CRDT cho bộ đếm/tập
          hợp, vector clock + gộp tay cho dữ liệu nghiệp vụ phức tạp.
        </li>
        <li>
          Fencing token trong <a href="#/lesson/distributed-lock">khoá phân tán</a> chính là một dạng đồng hồ logic: số tăng dần do một nơi cấp,
          không phụ thuộc đồng hồ máy.
        </li>
        <li>
          Trace phân tán cũng bị lệch giờ: span con có thể "bắt đầu trước" span cha. Công cụ tracing thường hiệu chỉnh hoặc cảnh báo clock skew;
          đừng đọc thứ tự sự kiện giữa các máy chỉ dựa vào timestamp của log.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`# Đồng hồ máy đang lệch bao nhiêu so với nguồn NTP?
chronyc tracking        # "System time : 0.000012 seconds fast of NTP time"
chronyc sources -v
timedatectl status      # System clock synchronized: yes/no

# So giờ hai máy (thô)
for h in app1 app2; do ssh $h 'date +%s.%N'; done

# Prometheus: node_exporter có sẵn
node_timex_offset_seconds          # cảnh báo khi |offset| > 0.05
node_timex_sync_status             # 0 = không đồng bộ`}</code>
      </pre>

      <h2>Câu hỏi phỏng vấn</h2>
      <ul>
        <li>
          <b>Vì sao không dùng timestamp của server để quyết định bản ghi nào mới hơn?</b> Đồng hồ các máy lệch nhau và có thể nhảy; lần ghi
          xảy ra sau có thể mang timestamp nhỏ hơn và bị bỏ âm thầm.
        </li>
        <li>
          <b>Lamport clock đảm bảo gì, không đảm bảo gì?</b> a → b ⇒ L(a) &lt; L(b). Không đảm bảo chiều ngược, nên không phân biệt được hai
          sự kiện đồng thời.
        </li>
        <li>
          <b>Vector clock phát hiện xung đột thế nào?</b> Hai vector không so được (mỗi bên lớn hơn ở một vị trí) nghĩa là hai lần ghi không
          biết nhau: đồng thời. Hệ thống giữ cả hai (siblings) cho ứng dụng gộp.
        </li>
        <li>
          <b>HLC là gì, ai dùng?</b> Lamport kết hợp giờ vật lý: tôn trọng nhân quả, gần giờ thật; kích thước phụ thuộc cách mã hoá.
          CockroachDB, YugabyteDB, MongoDB dùng các biến thể, không có bảo đảm mọi implementation đều vừa 64 bit.
        </li>
      </ul>
      <p>
        Xem thêm: <a href="#/lesson/cap-consistency">CAP & các mô hình nhất quán</a>, <a href="#/lesson/replication">Replication</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'clocks-ordering',
  section: 'dist',
  order: 610,
  level: 'Senior',
  title: 'Đồng hồ & thứ tự sự kiện: Lamport, vector clock',
  short: 'Clocks & ordering',
  summary: 'Đồng hồ các máy lệch nhau nên không dùng timestamp để sắp thứ tự. Lamport clock, vector clock và phát hiện xung đột.',
  code: [{ name: 'clocks', lang: 'go', source: '', variants: CODE, caption: 'Bốn cách gắn dấu thời gian và chọn bản thắng' }],
  inputs: [
    {
      key: 'method',
      label: 'Cách sắp thứ tự',
      type: 'select',
      options: [
        { value: 'lww', label: 'Timestamp đồng hồ máy + last-write-wins' },
        { value: 'lamport', label: 'Lamport clock' },
        { value: 'vector', label: 'Vector clock (phát hiện xung đột)' },
        { value: 'hlc', label: 'Hybrid logical clock (HLC)' },
      ],
    },
  ],
  defaults: { method: 'lww' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'kernel', label: 'Replica A (đồng hồ nhanh)' },
    { tone: 'net', label: 'Replica B · sự kiện nhận' },
    { tone: 'app', label: 'Lần ghi' },
    { tone: 'dns', label: 'Message sao chép · siblings' },
    { tone: 'ok', label: 'Đã gộp · còn giữ' },
    { tone: 'danger', label: 'Lần ghi bị mất · giờ thật hiện tại' },
  ],
};

export default lesson;
