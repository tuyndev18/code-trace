import type { ReactNode } from 'react';
import type { CodeFile, Lesson, LogEntry, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Label, Pill, Mover, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Policy = 'lru' | 'lfu' | 'fifo';
type Pattern = 'hot' | 'scan' | 'shift';
type Res = 'hit' | 'miss' | 'update';

interface CNode {
  k: string;
  /** Phiên bản giá trị (tăng khi put ghi đè). */
  v: number;
  freq: number;
  last: number;
  ins: number;
}

interface Op {
  kind: 'get' | 'put';
  k: string;
}

interface Snap {
  list: CNode[];
  res: Res;
  evicted: CNode | null;
  hits: number;
  gets: number;
}

interface S {
  pos: number;
  list: CNode[];
  op: { kind: 'get' | 'put'; k: string; res: Res } | null;
  evicted: CNode | null;
  marks: Res[];
  stats: Record<Policy, { hits: number; gets: number }>;
  phase: 'intro' | 'run' | 'compare' | 'redis' | 'done';
  /** Node vừa được chuyển lên đầu. */
  moved: string | null;
  /** Redis: các key được lấy mẫu và key bị chọn. */
  sample: string[];
  victim: string | null;
  now: number;
  ptr: number;
  db: number;
}

const POLICIES: Policy[] = ['lru', 'lfu', 'fifo'];
const POLICY_NAME: Record<Policy, string> = { lru: 'LRU', lfu: 'LFU', fifo: 'FIFO' };
const POLICY_TONE: Record<Policy, Tone> = { lru: 'net', lfu: 'dns', fifo: 'kernel' };

const g = (s: string): Op[] => s.split(' ').map((k) => ({ kind: 'get' as const, k }));
const PATTERNS: Record<Pattern, Op[]> = {
  hot: (() => {
    const ops = g('A B C A D A B E A C B A F A B C');
    ops[10] = { kind: 'put', k: 'B' };
    return ops;
  })(),
  scan: g('A B C A B C A B S1 S2 S3 S4 S5 S6 A B C A B'),
  shift: g('X Y X Y X Y Z X A B C A B C D A B C'),
};
const PATTERN_NAME: Record<Pattern, string> = {
  hot: 'tập nóng A, B, C',
  scan: 'nóng + một lượt quét',
  shift: 'đổi xu hướng',
};

/** Thứ tự hiển thị đầu → cuối: phần tử cuối (trước TAIL) là nạn nhân kế tiếp. */
function ordered(list: CNode[], p: Policy): CNode[] {
  const a = [...list];
  if (p === 'lru') a.sort((x, y) => y.last - x.last);
  else if (p === 'fifo') a.sort((x, y) => y.ins - x.ins);
  else a.sort((x, y) => y.freq - x.freq || y.last - x.last);
  return a;
}

function simulate(ops: Op[], p: Policy, cap: number): Snap[] {
  let list: CNode[] = [];
  let hits = 0;
  let gets = 0;
  const out: Snap[] = [];
  ops.forEach((op, t) => {
    const n = list.find((x) => x.k === op.k);
    let res: Res;
    let evicted: CNode | null = null;
    if (op.kind === 'get') gets++;
    if (n) {
      if (op.kind === 'get') hits++;
      res = op.kind === 'get' ? 'hit' : 'update';
      if (op.kind === 'put') n.v++;
      n.freq++;
      n.last = t;
    } else {
      res = 'miss';
      if (list.length >= cap) {
        const victim = ordered(list, p)[list.length - 1];
        evicted = { ...victim };
        list = list.filter((x) => x !== victim);
      }
      list.push({ k: op.k, v: 1, freq: 1, last: t, ins: t });
    }
    out.push({ list: ordered(list, p).map((x) => ({ ...x })), res, evicted, hits, gets });
  });
  return out;
}

/* ---------------- Code ---------------- */

const LRU: CodeFile['variants'] = {
  go: {
    file: 'lru.go',
    source: `// lru.go: map (key → node) + container/list (Front = mới dùng nhất, Back = lâu nhất)
type entry struct {
	key string // node phải nhớ key để xoá khỏi map khi bị đuổi
	val []byte
}

type LRU struct {
	mu    sync.Mutex // Get cũng sửa danh sách → không dùng RLock được
	cap   int
	ll    *list.List               // danh sách liên kết đôi «struct»
	items map[string]*list.Element // key → con trỏ tới node trong ll «struct»
}

func (c *LRU) Get(key string) ([]byte, bool) {
	c.mu.Lock() «lock»
	defer c.mu.Unlock() «lock»
	el, ok := c.items[key] // tra map: O(1) «get»
	if !ok { «miss»
		return nil, false // miss: caller đọc DB rồi gọi Put «miss»
	}
	c.ll.MoveToFront(el) // tháo node, nối lên đầu: O(1) «hit»
	return el.Value.(*entry).val, true «hit»
}

func (c *LRU) Put(key string, val []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.items[key]; ok { // đã có: ghi đè + coi như vừa dùng «update»
		el.Value.(*entry).val = val «update»
		c.ll.MoveToFront(el) «update»
		return
	}
	if c.ll.Len() >= c.cap { // đầy: đuổi node cuối «evict»
		old := c.ll.Remove(c.ll.Back()).(*entry) «evict»
		delete(c.items, old.key) «evict»
	}
	c.items[key] = c.ll.PushFront(&entry{key, val}) // node mới ở đầu «insert»
}
`,
  },
  node: {
    file: 'lru.ts',
    source: `// lru.ts: Map của JS nhớ thứ tự chèn → đầu Map = lâu nhất, cuối Map = mới dùng nhất
export class LruCache<K, V> {
  private map = new Map<K, V>(); // bảng băm có thứ tự chèn, mọi thao tác O(1) trung bình «struct»
  constructor(private capacity: number) {}

  get(key: K): V | undefined {
    const v = this.map.get(key); // tra bảng băm: O(1) «get»
    if (v === undefined) return undefined; // miss: caller đọc DB rồi gọi set «miss»
    this.map.delete(key); // tháo ra... «hit»
    this.map.set(key, v); // ...chèn lại ở cuối = mới dùng nhất «hit»
    return v; «hit»
  }

  set(key: K, v: V): void {
    // một thread JS: không cần khoá, miễn không await giữa get và set «lock»
    if (this.map.has(key)) { «update»
      this.map.delete(key); // ghi đè: chuyển về cuối «update»
    } else if (this.map.size >= this.capacity) { «evict»
      const oldest = this.map.keys().next().value!; // phần tử đầu = lâu nhất «evict»
      this.map.delete(oldest); «evict»
    }
    this.map.set(key, v); // thêm vào cuối «insert»
  }
}
`,
  },
  java: {
    file: 'LruCache.java',
    source: `// LruCache.java: LinkedHashMap = HashMap + danh sách liên kết đôi nối mọi entry
public class LruCache<K, V> extends LinkedHashMap<K, V> {
    private final int capacity;

    public LruCache(int capacity) {
        super(16, 0.75f, true); // accessOrder=true: get() chuyển entry về cuối (mới nhất) «struct»
        this.capacity = capacity;
    }

    @Override
    protected boolean removeEldestEntry(Map.Entry<K, V> eldest) { // gọi sau mỗi put «evict»
        return size() > capacity; // dư 1 → bỏ entry đầu danh sách (lâu nhất) «evict»
    }
}

// Dùng trong service: không thread-safe, mà get cũng sửa danh sách → khoá cả cấu trúc
private final Map<String, Product> cache = Collections.synchronizedMap(new LruCache<>(4)); «lock»

Product find(String id) {
    Product p = cache.get(id); // tra bảng băm O(1); có → chuyển về cuối «get,hit»
    if (p == null) { «miss»
        p = repo.findById(id).orElseThrow(); // miss: đọc DB «miss»
        cache.put(id, p); // thêm vào cuối; quá dung lượng → removeEldestEntry «insert»
    }
    return p;
}

void onPriceChanged(Product p) { cache.put(p.id(), p); } // đã có: ghi đè + về cuối «update»
`,
  },
  csharp: {
    file: 'LruCache.cs',
    source: `// LruCache.cs: Dictionary (key → node) + LinkedList (First = mới dùng nhất)
public sealed class LruCache<TKey, TValue>(int capacity) where TKey : notnull
{
    private readonly Dictionary<TKey, LinkedListNode<(TKey Key, TValue Val)>> _map = new(capacity); «struct»
    private readonly LinkedList<(TKey Key, TValue Val)> _list = new(); «struct»
    private readonly object _gate = new();

    public bool TryGet(TKey key, out TValue value)
    {
        lock (_gate) // TryGet cũng sửa danh sách → mọi thao tác đều khoá «lock»
        {
            if (!_map.TryGetValue(key, out var node)) // tra bảng băm: O(1) «get»
            { value = default!; return false; } // miss: caller đọc DB rồi gọi Put «miss»
            _list.Remove(node); _list.AddFirst(node); // tháo node, nối lên đầu: O(1) «hit»
            value = node.Value.Val; return true; «hit»
        }
    }

    public void Put(TKey key, TValue val)
    {
        lock (_gate)
        {
            if (_map.Remove(key, out var old)) _list.Remove(old); // đã có: bỏ node cũ, ghi lại ở đầu «update»
            else if (_map.Count >= capacity) // đầy: đuổi node cuối «evict»
            {
                var lru = _list.Last!; _list.RemoveLast(); «evict»
                _map.Remove(lru.Value.Key); // node nhớ key nên mới xoá được khỏi map «evict»
            }
            _map[key] = _list.AddFirst((key, val)); // node mới ở đầu «insert»
        }
    }
}
`,
  },
  rust: {
    file: 'cache.rs',
    source: `// cache.rs: crate lru = HashMap + danh sách liên kết đôi (đầu = mới dùng nhất)
use lru::LruCache;
use std::{num::NonZeroUsize, sync::Mutex};

pub struct ProductCache {
    inner: Mutex<LruCache<String, Product>>, // get cũng sửa danh sách → Mutex, không RwLock «struct»
}

impl ProductCache {
    pub fn new(cap: usize) -> Self {
        Self { inner: Mutex::new(LruCache::new(NonZeroUsize::new(cap).unwrap())) } «struct»
    }

    pub fn get(&self, id: &str) -> Option<Product> {
        let mut c = self.inner.lock().unwrap(); «lock»
        c.get(id).cloned() // tra map O(1); có → lên đầu (hit), không → None (miss) «get,hit,miss»
    }

    pub fn put(&self, id: String, p: Product) {
        let mut c = self.inner.lock().unwrap(); «lock»
        // đã có: ghi đè + lên đầu · đầy: push trả về entry lâu nhất vừa bị đuổi «update»
        if let Some((old, _)) = c.push(id.clone(), p) { «insert»
            if old != id { tracing::debug!(evicted = %old, "lru evict"); } «evict»
        }
    }
}
`,
  },
};

const POLICY_TXT = `# Cùng khung "hash map + danh sách liên kết đôi", chỉ khác hai quyết định:
#   khi HIT thì làm gì với node? khi ĐẦY thì đuổi node nào?

LRU   hit : moveToFront(node)               # vừa dùng → lên đầu
LRU   new : insertAfter(head, node)
LRU   full: evict(tail.prev)                # lâu nhất chưa dùng

FIFO  hit : (không làm gì)                  # chỉ nhớ thứ tự vào
FIFO  new : insertAfter(head, node)
FIFO  full: evict(tail.prev)                # vào sớm nhất, dù đang nóng

LFU   hit : node.freq++; chuyển sang list[freq]        # mỗi tần suất một danh sách
LFU   new : node.freq = 1; vào list[1]; minFreq = 1
LFU   full: evict(list[minFreq].tail.prev)  # dùng ít nhất; hoà → lâu nhất

# Redis allkeys-lru / allkeys-lfu: KHÔNG có danh sách liên kết nào
#   mỗi key giữ 24 bit: mốc thời gian dùng cuối (LRU) hoặc bộ đếm 8 bit + mốc giảm (LFU)
evict: lấy mẫu maxmemory-samples (mặc định 5) key ngẫu nhiên
       → đưa vào eviction pool 16 ứng viên → đuổi key tệ nhất trong pool
`;

/* ---------------- Mô phỏng ---------------- */

const POLICY_LINES: Record<Policy, { hit: number; neu: number; full: number }> = {
  lru: { hit: 4, neu: 5, full: 6 },
  fifo: { hit: 8, neu: 9, full: 10 },
  lfu: { hit: 12, neu: 13, full: 14 },
};

function build(inputs: Record<string, unknown>) {
  const policy: Policy = inputs.policy === 'lfu' || inputs.policy === 'fifo' ? inputs.policy : 'lru';
  const pattern: Pattern = inputs.pattern === 'scan' || inputs.pattern === 'shift' ? inputs.pattern : 'hot';
  const cap = Math.max(3, Math.min(5, Number(inputs.cap ?? 4) || 4));
  const ops = PATTERNS[pattern];
  const runs = Object.fromEntries(POLICIES.map((p) => [p, simulate(ops, p, cap)])) as Record<Policy, Snap[]>;
  const mine = runs[policy];
  const P = POLICY_NAME[policy];

  const r = recorder<S>({
    pos: -1,
    list: [],
    op: null,
    evicted: null,
    marks: [],
    stats: { lru: { hits: 0, gets: 0 }, lfu: { hits: 0, gets: 0 }, fifo: { hits: 0, gets: 0 } },
    phase: 'intro',
    moved: null,
    sample: [],
    victim: null,
    now: 0,
    ptr: 0,
    db: 0,
  });
  const s = r.state;

  r.step({
    title: `${P} cache dung lượng ${cap}, mẫu truy cập "${PATTERN_NAME[pattern]}"`,
    note: (
      <>
        <p>
          Service đọc sản phẩm theo id. Đọc PostgreSQL mất ~2 ms, đọc từ RAM của chính process chỉ ~100 ns, nên ta giữ một <b>cache trong
          process</b>. Nhưng RAM có hạn: cache chỉ chứa được <b>{cap}</b> phần tử, đầy thì phải <b>đuổi</b> (evict) bớt. Đuổi ai là câu hỏi
          của cả bài.
        </p>
        <p>
          Cấu trúc kinh điển có hai phần: <b>hash map</b> (key → con trỏ tới node) để tìm trong O(1), và <b>danh sách liên kết đôi</b> có hai
          node canh (HEAD, TAIL) để giữ thứ tự. Node ngay trước TAIL luôn là nạn nhân kế tiếp. Không thao tác nào phải duyệt danh sách.
        </p>
        <p className="muted">
          Chính sách đang xem: <b>{P}</b>. Thanh dưới cùng chạy song song cả LRU, LFU, FIFO trên cùng chuỗi để so hit rate.
        </p>
      </>
    ),
    code: policy === 'lru' ? 'lru:@struct' : 'policy:1-2',
    log: log.app(`cache: ${P}, capacity=${cap}, ${ops.length} thao tác`),
  });

  const seen = new Set<string>();
  let firstHit = true;
  let firstEvict = true;
  let firstMiss = true;
  let scanWarned = false;
  let backWarned = false;
  let staleWarned = false;

  ops.forEach((op, t) => {
    const snap = mine[t];
    const prevList = s.list;
    s.pos = t;
    s.now = t;
    s.list = snap.list;
    s.evicted = snap.evicted;
    s.op = { kind: op.kind, k: op.k, res: snap.res };
    s.marks = [...s.marks, snap.res];
    for (const p of POLICIES) s.stats[p] = { hits: runs[p][t].hits, gets: runs[p][t].gets };
    const prevIdx = prevList.findIndex((x) => x.k === op.k);
    const node = snap.list.find((x) => x.k === op.k)!;
    const atHeadAlready = prevIdx === 0;
    s.moved = null;
    s.sample = [];
    s.victim = null;
    s.phase = 'run';
    const L = POLICY_LINES[policy];
    const lines: string[] = [];
    const logs: LogEntry[] = [];
    const notes: ReactNode[] = [];
    const isScanKey = pattern === 'scan' && op.k.startsWith('S');
    let code: string;
    let title: string;

    if (snap.res === 'hit' || snap.res === 'update') {
      const moved = policy !== 'fifo' && !(policy === 'lru' && atHeadAlready) && snap.list[0].k === op.k && prevIdx !== 0;
      s.moved = moved ? op.k : null;
      s.ptr = policy === 'fifo' ? 0 : policy === 'lfu' ? 6 : moved ? 6 : 0;
      s.db = 0;
      if (snap.res === 'update') {
        title = `put(${op.k}) ghi đè: giá vừa đổi trong DB`;
        notes.push(
          <p key="u">
            Admin vừa sửa giá {op.k}. {op.k} đã có trong cache nên chỉ ghi đè giá trị (v{node.v}) và coi như vừa được dùng
            {policy === 'lru' ? ': chuyển lên đầu' : policy === 'lfu' ? `: freq tăng lên ${node.freq}` : '; FIFO giữ nguyên chỗ'}. Không ai bị
            đuổi.
          </p>,
        );
        notes.push(
          <p key="u2" className="muted">
            Thực tế nhiều team chọn <b>xoá</b> key thay vì ghi đè khi dữ liệu đổi (cache-aside): lần đọc sau tự nạp bản mới, tránh ghi nhầm
            bản cũ khi hai request chạy đua. Xem bài Cache-aside.
          </p>,
        );
        code = policy === 'lru' ? 'lru:@update' : `policy:${L.hit}`;
        logs.push(log.app(`PUT ${op.k} (v${node.v}) → overwrite, size=${snap.list.length}/${cap}`));
      } else {
        title = `get(${op.k}) → HIT${policy === 'lru' ? (moved ? ', chuyển lên đầu' : ', đã ở đầu') : policy === 'lfu' ? `, freq = ${node.freq}` : ', giữ nguyên chỗ'}`;
        if (policy === 'lru') {
          notes.push(
            moved ? (
              <p key="h">
                Map trả ngay con trỏ tới node {op.k}: không duyệt danh sách. {op.k} vừa được dùng nên chuyển lên đầu: nối prev và next của nó
                với nhau để tháo ra (2 phép gán con trỏ), rồi chèn ngay sau HEAD (4 phép gán). Tổng cộng 1 lần tra map + 6 phép gán, dù cache có
                4 hay 4 triệu phần tử.
              </p>
            ) : (
              <p key="h">
                Map trả ngay node {op.k}, và nó đang đứng ngay sau HEAD (vừa dùng gần nhất), nên không cần chuyển. Vẫn O(1).
              </p>
            ),
          );
          if (firstHit)
            notes.push(
              <p key="h2" className="muted">
                Vì sao danh sách phải là liên kết <b>đôi</b>? Để tháo một node ở giữa trong O(1) cần biết node đứng trước nó. Danh sách đơn
                phải đi từ đầu để tìm, thành O(n).
              </p>,
            );
          code = 'lru:@get,@hit';
        } else if (policy === 'fifo') {
          notes.push(
            <p key="h">
              Map tìm thấy {op.k}: hit. Nhưng FIFO <b>không đổi thứ tự khi đọc</b>: {op.k} vẫn đứng ở vị trí {prevIdx + 1}, xếp theo lúc nó vào
              cache. Ưu điểm: đọc không phải ghi gì, nhiều thread đọc song song được. Nhược điểm: key nóng tới lượt vẫn bị đuổi như thường.
            </p>,
          );
          code = `policy:${L.hit}`;
        } else {
          notes.push(
            <p key="h">
              Map tìm thấy {op.k}: hit, freq {node.freq - 1} → <b>{node.freq}</b>. Danh sách xếp theo tần suất: freq càng cao càng xa TAIL, càng
              khó bị đuổi. Bản LFU O(1) thật giữ một danh sách cho mỗi mức freq và biến <code>minFreq</code>, ở đây vẽ gộp cho dễ nhìn.
            </p>,
          );
          code = `policy:${L.hit}`;
        }
        logs.push(log.ok(`GET ${op.k} → HIT (${snap.hits}/${snap.gets})`));
        firstHit = false;
      }
      if (pattern === 'scan' && !isScanKey && t >= 14 && !backWarned) {
        backWarned = true;
        notes.push(
          <p key="sb">
            Lượt quét đã qua mà {op.k} vẫn còn trong cache: {P} đã <b>chống được quét</b>. Các key S chỉ có freq 1 nên đuổi lẫn nhau, không đụng
            được tới key nóng.
          </p>,
        );
      }
      if (pattern === 'shift' && policy === 'lfu' && !staleWarned && t >= 8) {
        staleWarned = true;
        notes.push(<p key="st">Hit hiếm hoi: các key mới chỉ còn ít chỗ vì X, Y vẫn chiếm phần lớn cache.</p>);
      }
    } else {
      s.db = 1;
      const ev = snap.evicted;
      s.ptr = ev ? 6 : 4;
      title = ev ? `get(${op.k}) → MISS, đầy: đuổi ${ev.k}` : `get(${op.k}) → MISS, đọc DB rồi thêm vào`;
      notes.push(
        <p key="m">
          Map không có {op.k}: <b>miss</b>. Service đọc PostgreSQL (~2 ms, gấp ~20.000 lần một lần hit) rồi gọi put. Node mới vào{' '}
          {policy === 'lfu' ? 'nhóm freq 1' : 'ngay sau HEAD'}
          {ev ? '.' : `; cache còn chỗ (${snap.list.length}/${cap}) nên chưa ai bị đuổi.`}
          {firstMiss && !ev && seen.size === 0 && ' Lúc mới khởi động cache rỗng, miss là đương nhiên (cold start).'}
        </p>,
      );
      if (ev) {
        const why =
          policy === 'lru'
            ? `lâu nhất chưa được dùng (lần cuối ở thao tác #${ev.last + 1})`
            : policy === 'fifo'
              ? `vào cache sớm nhất (thao tác #${ev.ins + 1}), bất kể nó vừa được dùng hay chưa`
              : `freq nhỏ nhất (${ev.freq})${snap.list.length && ev.freq === 1 ? ', hoà thì chọn cái lâu nhất chưa dùng' : ''}`;
        notes.push(
          <p key="e">
            Cache đầy {cap}/{cap}: đuổi node ngay trước TAIL là <b>{ev.k}</b>, vì {why}. Gỡ node khỏi danh sách và xoá <code>map[{ev.k}]</code>
            {firstEvict && ': vì vậy node phải lưu cả key, không thì không biết xoá entry nào trong map'}.
          </p>,
        );
        firstEvict = false;
        lines.push('@miss', '@evict', '@insert');
        logs.push(log.warn(`GET ${op.k} → MISS · evict ${ev.k}`));
      } else {
        lines.push('@miss', '@insert');
        logs.push(log.app(`GET ${op.k} → MISS · db 2ms · size=${snap.list.length}/${cap}`));
      }
      code = policy === 'lru' ? `lru:${lines.join(',')}` : ev ? `policy:${L.neu}-${L.full}` : `policy:${L.neu}`;
      firstMiss = false;

      if (isScanKey && !scanWarned) {
        scanWarned = true;
        notes.push(
          <p key="sc" className={policy === 'lfu' ? 'muted' : undefined}>
            Job xuất báo cáo bắt đầu <b>quét</b> S1…S6, mỗi key chỉ đọc đúng một lần.{' '}
            {policy === 'lfu'
              ? 'Với LFU, key quét vào với freq 1 nên là nạn nhân đầu tiên của lần đuổi kế tiếp: chúng tự đuổi lẫn nhau.'
              : `Với ${P}, mỗi key quét được coi là "mới nhất" và đẩy dần key nóng A, B, C ra ngoài: đó là cache pollution.`}
          </p>,
        );
      }
      if (pattern === 'scan' && !isScanKey && t >= 14 && !backWarned) {
        backWarned = true;
        notes.push(
          <p key="sb">
            Quét xong, người dùng thật quay lại đọc {op.k}, nhưng {op.k} đã bị key quét đẩy ra: miss. Lượt quét không mang lại hit nào mà còn
            phá hit của key nóng.
          </p>,
        );
      }
      if (pattern === 'shift' && !staleWarned && t >= 8) {
        staleWarned = true;
        notes.push(
          policy === 'lfu' ? (
            <p key="st">
              Xu hướng đã đổi: X, Y (hàng flash sale) không còn ai đọc, nhưng freq của chúng đã cao nên LFU giữ lì. Key mới vào với freq 1
              và bị đuổi ngay lượt sau. LFU thuần <b>không biết quên</b>; Redis LFU vì thế giảm dần bộ đếm theo thời gian.
            </p>
          ) : (
            <p key="st">
              Xu hướng đã đổi: X, Y không còn ai đọc. {P} không quan tâm quá khứ dài, nên X, Y trôi dần về TAIL và nhường chỗ cho A, B, C.
            </p>
          ),
        );
      }
    }
    seen.add(op.k);
    r.step({ title: `#${t + 1} ${title}`, note: <>{notes}</>, code, log: logs });
  });

  // So sánh
  const last = Object.fromEntries(POLICIES.map((p) => [p, runs[p][ops.length - 1]])) as Record<Policy, Snap>;
  const rate = (p: Policy) => (last[p].gets ? last[p].hits / last[p].gets : 0);
  const best = [...POLICIES].sort((a, b) => rate(b) - rate(a))[0];
  const pct = (p: Policy) => `${Math.round(rate(p) * 100)}%`;
  const avgMs = (p: Policy) => ((1 - rate(p)) * 2 + rate(p) * 0.0001).toFixed(2);
  s.op = null;
  s.evicted = null;
  s.moved = null;
  s.phase = 'compare';
  s.ptr = 0;
  s.db = 0;
  r.step({
    title: `So sánh: LRU ${pct('lru')} · LFU ${pct('lfu')} · FIFO ${pct('fifo')}`,
    note: (
      <>
        <p>
          Cùng {last.lru.gets} lần đọc, cùng dung lượng {cap}: LRU {last.lru.hits} hit, LFU {last.lfu.hits} hit, FIFO {last.fifo.hits} hit. Với
          miss = 2 ms và hit ≈ 0, độ trễ đọc trung bình là LRU {avgMs('lru')} ms, LFU {avgMs('lfu')} ms, FIFO {avgMs('fifo')} ms. Tốt nhất ở mẫu
          này: <b>{POLICY_NAME[best]}</b>
          {rate('lru') === rate(best) && best !== 'lru' ? ' (hoà với LRU)' : ''}.
        </p>
        <p>
          {pattern === 'hot' &&
            'Tập nóng nhỏ và ổn định: LRU và LFU đều giữ A, B, C khá tốt. FIFO thua vì cứ tới lượt là đuổi, kể cả A đang nóng nhất.'}
          {pattern === 'scan' &&
            'Lượt quét là điểm yếu kinh điển của LRU (và FIFO): mọi key quét đều "mới nhất" nên đẩy hết key nóng ra. LFU, 2Q, W-TinyLFU (Caffeine) chống được vì cần thấy một key nhiều lần mới cho nó chỗ tốt.'}
          {pattern === 'shift' &&
            'Đổi xu hướng là điểm yếu của LFU thuần: tần suất cũ không bao giờ giảm, key hết thời chiếm chỗ mãi. LRU thích nghi ngay vì chỉ nhìn quá khứ gần.'}{' '}
          Không chính sách nào thắng mọi mẫu: hãy đo hit rate trên traffic thật.
        </p>
      </>
    ),
    code: 'policy:1-2',
    log: log.ok(`hit rate: LRU ${pct('lru')}, LFU ${pct('lfu')}, FIFO ${pct('fifo')}`),
  });

  // Redis: lấy mẫu
  const lst = s.list;
  const t0 = ops.length - 1;
  const cand = lst.length > 3 ? lst.slice(0, lst.length - 1) : lst;
  const sample = cand.slice(Math.max(0, cand.length - 3)).map((x) => x.k);
  const victim = [...lst].filter((x) => sample.includes(x.k)).sort((a, b) => a.last - b.last)[0];
  const trueLru = [...lst].sort((a, b) => a.last - b.last)[0];
  s.phase = 'redis';
  s.sample = sample;
  s.victim = victim?.k ?? null;
  s.now = t0;
  r.step({
    title: 'Redis làm khác: không có danh sách, đuổi theo mẫu ngẫu nhiên',
    note: (
      <>
        <p>
          Redis có thể giữ hàng chục triệu key. Hai con trỏ prev/next cho mỗi key là 16 byte, nhân lên thành hàng trăm MB, lại phải sửa danh
          sách ở mọi lệnh đọc. Nên Redis <b>không có danh sách</b>: mỗi key chỉ giữ 24 bit "lần dùng cuối". Khi vượt <code>maxmemory</code>, nó
          lấy mẫu ngẫu nhiên <code>maxmemory-samples</code> key (mặc định 5) và đuổi key lâu nhất <i>trong mẫu</i>.
        </p>
        <p>
          Hình: giả sử mẫu chỉ có 3 key ({sample.join(', ')}). Key bị đuổi là <b>{victim?.k}</b> (idle {t0 - (victim?.last ?? t0)}), trong khi
          LRU chính xác sẽ đuổi <b>{trueLru?.k}</b>. Đó là <b>LRU xấp xỉ</b>: rẻ hơn nhiều, sai lệch nhỏ. Redis còn giữ một "eviction pool" 16
          ứng viên qua các lần lấy mẫu, và với mẫu 10 thì gần như trùng LRU thật.
        </p>
      </>
    ),
    code: 'policy:16-19',
    log: [log.os('maxmemory-policy allkeys-lru · maxmemory-samples 5'), log.warn(`sample=[${sample.join(',')}] → evict ${victim?.k}`)],
  });

  s.phase = 'done';
  s.sample = [];
  s.victim = null;
  r.step({
    title: 'Tổng kết: map + danh sách đôi cho O(1); chính sách quyết định hit rate',
    note: (
      <>
        <p>
          Hash map trả lời "có không, ở đâu" trong O(1); danh sách liên kết đôi trả lời "ai bị đuổi" và cho phép chuyển node trong O(1). Ghép
          hai thứ thành LRU cache. Khi viết thật nhớ: <b>một khoá cho cả cấu trúc</b> (get cũng ghi), giới hạn theo <b>byte</b> chứ không chỉ
          số phần tử (một value 5 MB bằng 50.000 value 100 byte), thêm <b>TTL</b> để dữ liệu cũ tự hết hạn. Ở production, dùng thư viện đã kiểm
          chứng: Caffeine, hashicorp/golang-lru, lru-cache (npm), moka.
        </p>
        <p>
          Thử đổi <b>Mẫu truy cập</b> sang "quét" rồi chuyển chính sách giữa LRU và LFU, sau đó "đổi xu hướng" để thấy LFU thua ngược. Đổi{' '}
          <b>Dung lượng</b> 3 → 5 để thấy hit rate nhạy với kích thước cache thế nào.
        </p>
      </>
    ),
    code: policy === 'lru' ? 'lru:@lock' : 'policy:1-2',
    log: log.ok(`${P}: ${last[policy].hits}/${last[policy].gets} hit (${pct(policy)})`),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const NX0 = 128;
const NW = 118;
const NGAP = 32;
const NY = 168;
const NH = 62;
const nx = (i: number) => NX0 + i * (NW + NGAP);

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const policy: Policy = inputs.policy === 'lfu' || inputs.policy === 'fifo' ? (inputs.policy as Policy) : 'lru';
  const pattern: Pattern = inputs.pattern === 'scan' || inputs.pattern === 'shift' ? (inputs.pattern as Pattern) : 'hot';
  const cap = Math.max(3, Math.min(5, Number(inputs.cap ?? 4) || 4));
  const ops = PATTERNS[pattern];
  const tone = POLICY_TONE[policy];
  const redis = s.phase === 'redis';
  const tailX = nx(cap) - 2;
  const list = s.list;
  const keysSorted = [...list].map((x) => x.k).sort();

  const sub = (n: CNode) =>
    redis ? `idle ${s.now - n.last}` : policy === 'lru' ? `dùng lúc #${n.last + 1}` : policy === 'fifo' ? `vào lúc #${n.ins + 1}` : `freq ${n.freq}`;

  const badge = s.op
    ? `${s.op.kind}(${s.op.k}) → ${s.op.res === 'hit' ? 'HIT' : s.op.res === 'update' ? 'ghi đè' : s.evicted ? `MISS, đuổi ${s.evicted.k}` : 'MISS'}`
    : redis
      ? 'Redis: đuổi theo mẫu'
      : s.phase === 'intro'
        ? 'cache rỗng'
        : 'so sánh hit rate';
  const badgeTone: Tone = s.op ? (s.op.res === 'miss' ? 'danger' : s.op.res === 'update' ? 'net' : 'ok') : 'app';

  const cw = Math.min(46, Math.floor(900 / ops.length));
  const stats = s.stats;
  const barMax = 250;

  return (
    <Stage label="Mô phỏng LRU cache">
      <Label x={20} y={30} size={18} weight={700}>
        {POLICY_NAME[policy]} cache · dung lượng {cap} · {list.length}/{cap}
      </Label>
      <Pill x={940 - (badge.length * 6.7 + 14)} y={14} text={badge} tone={badgeTone} solid />

      {/* Hash map */}
      <Box x={20} y={44} w={920} h={62} title="Hash map" sub="key → con trỏ node" tone="app" dim={redis} />
      {keysSorted.map((k, j) => {
        const x = 200 + j * 145;
        const hot = s.op?.k === k;
        return (
          <g key={`m-${k}`} className={`tone-${hot ? 'kernel' : 'app'}`}>
            <rect x={x} y={60} width={120} height={30} rx={6} style={{ fill: 'var(--tone-bg)', stroke: 'var(--tone)', strokeWidth: hot ? 2.4 : 1.2 }} />
            <text x={x + 14} y={80} fontSize={14} fontWeight={700} className="mono">
              {k}
            </text>
            <text x={x + 44} y={80} fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
              → node
            </text>
            <circle cx={x + 104} cy={75} r={4} style={{ fill: 'var(--tone)' }} />
          </g>
        );
      })}
      {!redis &&
        keysSorted.map((k, j) => {
          const i = list.findIndex((x) => x.k === k);
          if (i < 0) return null;
          const hot = s.op?.k === k;
          return (
            <line
              key={`p-${k}`}
              x1={200 + j * 145 + 104}
              y1={79}
              x2={nx(i) + NW / 2}
              y2={NY - 2}
              className={`tone-${hot ? 'kernel' : 'app'}`}
              style={{ stroke: 'var(--tone)', strokeWidth: hot ? 2 : 1, opacity: hot ? 0.9 : 0.35, strokeDasharray: '3 3' }}
            />
          );
        })}

      {/* Sentinel */}
      <g opacity={redis ? 0.3 : 1}>
        <Box x={20} y={NY} w={84} h={NH} title="HEAD" sub={policy === 'lfu' ? 'dùng nhiều' : policy === 'fifo' ? 'vào sau' : 'mới nhất'} tone="muted" />
        <Box x={tailX} y={NY} w={84} h={NH} title="TAIL" sub="sắp bị đuổi" tone="danger" />
      </g>

      {/* Mũi tên next / prev */}
      {!redis &&
        Array.from({ length: list.length + 1 }).map((_, i) => {
          const xa = i === 0 ? 104 : nx(i - 1) + NW;
          const xb = i === list.length ? tailX : nx(i);
          if (xb - xa < 8) return null;
          return (
            <g key={`ar${i}`} className="tone-muted">
              <line x1={xa + 2} y1={NY + 20} x2={xb - 3} y2={NY + 20} markerEnd="url(#arrow-muted)" style={{ stroke: 'var(--tone)', strokeWidth: 1.4 }} />
              <line x1={xb - 2} y1={NY + 42} x2={xa + 3} y2={NY + 42} markerEnd="url(#arrow-muted)" style={{ stroke: 'var(--tone)', strokeWidth: 1.4 }} />
            </g>
          );
        })}

      {/* Node */}
      {[...list, ...(s.evicted ? [s.evicted] : [])].map((n) => {
        const isEv = s.evicted?.k === n.k && !list.some((x) => x.k === n.k);
        const i = list.findIndex((x) => x.k === n.k);
        const x = isEv ? tailX - 40 : nx(i);
        const y = isEv ? 262 : NY;
        const cur = s.op?.k === n.k;
        const inSample = s.sample.includes(n.k);
        const t: Tone = isEv ? 'danger' : redis ? (s.victim === n.k ? 'danger' : inSample ? 'dns' : 'muted') : cur ? 'kernel' : tone;
        return (
          <Mover key={`n-${n.k}`} x={x} y={y}>
            <g className={`tone-${t}`} opacity={isEv ? 0.85 : 1}>
              <rect
                width={NW}
                height={NH}
                rx={8}
                style={{
                  fill: 'var(--tone-bg)',
                  stroke: 'var(--tone)',
                  strokeWidth: cur || inSample || isEv ? 2.8 : 1.5,
                  strokeDasharray: isEv ? '5 3' : undefined,
                }}
              />
              <text x={14} y={28} fontSize={20} fontWeight={700} className="mono">
                {n.k}
              </text>
              <text x={NW - 10} y={26} fontSize={11} textAnchor="end" className="mono" style={{ fill: 'var(--muted)' }}>
                v{n.v}
              </text>
              <text x={14} y={50} fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
                {sub(n)}
              </text>
            </g>
          </Mover>
        );
      })}
      {s.evicted && !list.some((x) => x.k === s.evicted!.k) && (
        <Label x={tailX - 50} y={300} size={13} tone="danger" anchor="end">
          bị đuổi, xoá map[{s.evicted.k}]
        </Label>
      )}
      {s.moved && (
        <Label x={NX0} y={NY + NH + 22} size={13} tone="kernel">
          ↑ {s.moved} vừa được chuyển lên đầu: 6 phép gán con trỏ
        </Label>
      )}
      {redis && (
        <Label x={NX0} y={NY + NH + 22} size={13} tone="dns">
          mẫu ngẫu nhiên: {s.sample.join(', ')} → đuổi {s.victim} (idle lớn nhất trong mẫu)
        </Label>
      )}
      {s.phase === 'intro' && (
        <Label x={480} y={NY + 36} size={15} anchor="middle" tone="muted">
          (danh sách rỗng: HEAD.next = TAIL)
        </Label>
      )}

      {/* Chuỗi truy cập */}
      <Label x={24} y={334} size={13} weight={600}>
        Chuỗi truy cập ({PATTERN_NAME[pattern]}) · màu theo {POLICY_NAME[policy]}
      </Label>
      {ops.map((op, t) => {
        const m = s.marks[t];
        const cur = t === s.pos && s.phase === 'run';
        const tt: Tone = m === 'hit' ? 'ok' : m === 'miss' ? 'danger' : m === 'update' ? 'net' : 'muted';
        const x = 24 + t * cw;
        return (
          <g key={`t${t}`} className={`tone-${tt}`}>
            <rect
              x={x}
              y={344}
              width={cw - 4}
              height={28}
              rx={5}
              style={{ fill: m ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeWidth: cur ? 2.8 : 1, opacity: m ? 1 : 0.6 }}
            />
            <text x={x + (cw - 4) / 2} y={363} textAnchor="middle" fontSize={op.k.length > 1 ? 11.5 : 13} fontWeight={700} className="mono">
              {op.kind === 'put' ? `✎${op.k}` : op.k}
            </text>
            <text x={x + (cw - 4) / 2} y={386} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
              {m === 'hit' ? 'H' : m === 'miss' ? 'M' : m === 'update' ? 'P' : '·'}
            </text>
          </g>
        );
      })}

      {/* Hit rate 3 chính sách */}
      <Box x={20} y={400} w={560} h={130} title="Hit rate trên cùng chuỗi (chạy song song)" tone="muted" />
      {POLICIES.map((p, j) => {
        const st = stats[p];
        const rt = st.gets ? st.hits / st.gets : 0;
        const y = 440 + j * 28;
        const sel = p === policy;
        return (
          <g key={p} className={`tone-${POLICY_TONE[p]}`}>
            <text x={36} y={y + 13} fontSize={13} fontWeight={sel ? 700 : 500} className="mono">
              {POLICY_NAME[p]}
            </text>
            <rect x={90} y={y} width={barMax} height={18} rx={4} style={{ fill: 'none', stroke: 'var(--line-2)' }} />
            <rect
              x={90}
              y={y}
              width={Math.max(0, rt * barMax)}
              height={18}
              rx={4}
              style={{ fill: 'var(--tone)', opacity: sel ? 0.85 : 0.4, transition: 'width var(--dur)' }}
            />
            <text x={90 + barMax + 12} y={y + 13} fontSize={12} fontWeight={sel ? 700 : 400} className="mono">
              {st.hits}/{st.gets} hit · {st.gets ? Math.round(rt * 100) : 0}%
            </text>
          </g>
        );
      })}

      {/* Chi phí thao tác */}
      <Box x={600} y={400} w={340} h={130} title="Chi phí thao tác vừa rồi" tone={s.db ? 'danger' : 'ok'}>
        <text x={14} y={56} fontSize={12.5} className="mono">
          tra map: {s.op ? 1 : 0} · gán con trỏ: {s.op ? s.ptr : 0}
        </text>
        <text x={14} y={78} fontSize={12.5} className="mono">
          đọc DB: {s.db ? '1 lần ≈ 2 ms' : '0'}
        </text>
        <text x={14} y={100} fontSize={11.5} className="mono" style={{ fill: 'var(--muted)' }}>
          {s.db ? 'miss đắt gấp ~20.000 lần hit' : 'hit trong RAM ≈ 100 ns'}
        </text>
        <text x={14} y={118} fontSize={11.5} className="mono" style={{ fill: 'var(--muted)' }}>
          không vòng lặp nào → O(1)
        </text>
      </Box>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  const pats: Pattern[] = ['hot', 'scan', 'shift'];
  const rows = pats.map((pt) => {
    const cells = POLICIES.map((p) => {
      const sn = simulate(PATTERNS[pt], p, 4);
      const l = sn[sn.length - 1];
      return `${l.hits}/${l.gets} (${Math.round((l.hits / l.gets) * 100)}%)`;
    });
    return { pt, cells };
  });
  return (
    <>
      <h2>Vì sao cần cache có giới hạn?</h2>
      <p>
        Cache trong process (một <code>map</code> giữ kết quả đọc DB) là cách rẻ nhất để giảm độ trễ: đọc RAM ~100 ns, đọc PostgreSQL qua mạng
        ~1–5 ms. Nhưng một <code>map</code> không giới hạn chỉ là <b>memory leak có tên đẹp</b>: key mới cứ thêm vào, không ai xoá, tới lúc
        container bị OOM kill (xem <a href="#/lesson/oom-incident">Sự cố OOM</a>). Cache thật phải có dung lượng và một <b>chính sách đuổi</b>{' '}
        (eviction policy): đầy rồi thì bỏ ai để lấy chỗ?
      </p>

      <h2>Cách hoạt động: hash map + danh sách liên kết đôi</h2>
      <ul>
        <li>
          <b>Hash map</b> key → con trỏ tới node: biết ngay key có trong cache không và node nằm đâu, O(1). Xem{' '}
          <a href="#/lesson/hash-table">Hash table</a>.
        </li>
        <li>
          <b>Danh sách liên kết đôi</b> giữ thứ tự sử dụng: đầu là mới dùng nhất, cuối là lâu nhất. Hai node canh HEAD/TAIL giúp chèn, tháo
          không phải xét trường hợp rỗng.
        </li>
        <li>
          <b>get(k)</b>: tra map; có thì tháo node (nối prev ↔ next) và chèn sau HEAD. 1 lần tra + 6 phép gán con trỏ.
        </li>
        <li>
          <b>put(k, v)</b>: có rồi thì ghi đè và chuyển lên đầu; chưa có và đầy thì đuổi node trước TAIL, xoá key của nó khỏi map, rồi chèn
          node mới sau HEAD.
        </li>
        <li>
          Phải là liên kết <b>đôi</b> vì tháo một node ở giữa cần biết node đứng trước. Node phải lưu <b>key</b> vì lúc đuổi ta đi từ node
          ngược về map.
        </li>
      </ul>
      <p>
        Thư viện chuẩn đã có sẵn khung này: Java <code>LinkedHashMap(cap, 0.75f, true)</code> + <code>removeEldestEntry</code>; Go{' '}
        <code>container/list</code> + <code>map</code>; JavaScript <code>Map</code> nhớ thứ tự chèn nên <code>delete</code> rồi{' '}
        <code>set</code> lại là "chuyển về cuối".
      </p>

      <h2>So sánh chính sách trên ba mẫu của bài (dung lượng 4)</h2>
      <table>
        <thead>
          <tr>
            <th>Mẫu truy cập</th>
            <th>LRU</th>
            <th>LFU</th>
            <th>FIFO</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.pt}>
              <td>{PATTERN_NAME[row.pt]}</td>
              {row.cells.map((c, i) => (
                <td key={i}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <table>
        <thead>
          <tr>
            <th>Chính sách</th>
            <th>Đuổi ai</th>
            <th>Mạnh</th>
            <th>Yếu</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>LRU</td>
            <td>Lâu nhất chưa dùng</td>
            <td>Thích nghi nhanh, đơn giản, hợp với tính cục bộ thời gian</td>
            <td>Một lượt quét đẩy hết key nóng ra (cache pollution)</td>
          </tr>
          <tr>
            <td>LFU</td>
            <td>Dùng ít lần nhất</td>
            <td>Giữ key nóng bền vững, chống quét</td>
            <td>Không biết quên key từng nóng; key mới khó trụ lại</td>
          </tr>
          <tr>
            <td>FIFO</td>
            <td>Vào sớm nhất</td>
            <td>Đọc không phải ghi gì, dễ làm đồng thời</td>
            <td>Đuổi cả key đang nóng</td>
          </tr>
          <tr>
            <td>W-TinyLFU (Caffeine, Ristretto, moka)</td>
            <td>Cửa sổ LRU nhỏ + vùng chính, chỉ nhận key mới nếu tần suất ước lượng cao hơn nạn nhân</td>
            <td>Hit rate gần tối ưu trên nhiều loại traffic</td>
            <td>Phức tạp, nên dùng thư viện</td>
          </tr>
        </tbody>
      </table>
      <p>
        Các hệ thống thật đều tự chống quét: InnoDB chèn trang mới vào giữa danh sách (vùng "old") và chỉ đưa lên vùng "young" nếu được đọc lại
        sau <code>innodb_old_blocks_time</code> = 1000 ms; PostgreSQL dùng clock-sweep với bộ đếm usage; Linux page cache có hai danh sách
        active/inactive (xem <a href="#/lesson/page-replacement">Thay trang</a>).
      </p>

      <h2>Redis: LRU xấp xỉ</h2>
      <p>
        Redis không giữ danh sách liên kết. Mỗi object có 24 bit lưu mốc thời gian truy cập cuối (với LFU: bộ đếm logarit 8 bit + 16 bit mốc
        giảm). Khi vượt <code>maxmemory</code>, Redis lấy mẫu <code>maxmemory-samples</code> key (mặc định 5), đưa vào một pool 16 ứng viên tốt
        nhất và đuổi key tệ nhất. Tiết kiệm bộ nhớ và không phải ghi gì vào cấu trúc chung khi đọc; đổi lại kết quả chỉ gần đúng. Với{' '}
        <code>allkeys-lfu</code>, bộ đếm giảm dần theo <code>lfu-decay-time</code> (phút) nên key hết thời tự nguội. Xem{' '}
        <a href="#/lesson/redis-cache">Redis cache</a>.
      </p>

      <h2>Lỗi hay gặp và hiểu nhầm</h2>
      <ul>
        <li>
          <b>Dùng RLock cho get.</b> get của LRU <i>ghi</i> vào danh sách (chuyển node lên đầu), nên hai get song song dưới RLock là data race,
          có thể làm đứt danh sách. Phải khoá ghi, hoặc chia cache thành nhiều shard theo hash của key để giảm tranh chấp.
        </li>
        <li>
          <b>Quên <code>accessOrder=true</code></b> với <code>LinkedHashMap</code>: mặc định nó giữ thứ tự chèn, tức là FIFO, không phải LRU.
        </li>
        <li>
          <b>Giới hạn theo số phần tử thay vì byte.</b> 10.000 phần tử có thể là 1 MB hay 10 GB tuỳ value. Dùng <code>maxSize</code> +{' '}
          <code>sizeCalculation</code> (lru-cache), <code>maximumWeight</code> + <code>weigher</code> (Caffeine), <code>SizeLimit</code>{' '}
          (MemoryCache).
        </li>
        <li>
          <b>Không có TTL.</b> LRU chỉ đuổi khi đầy; key nóng có thể giữ dữ liệu cũ hàng giờ. Thêm TTL, và xoá key khi dữ liệu đổi (xem{' '}
          <a href="#/lesson/cache-aside">Cache-aside</a>).
        </li>
        <li>
          <b>Cache cục bộ ở N instance</b> = N bản sao, mỗi bản tự đuổi theo traffic riêng, và có thể lệch nhau. Cần nhất quán giữa các
          instance thì dùng Redis hoặc gửi sự kiện xoá.
        </li>
        <li>
          <b>Tưởng hit rate cao là xong.</b> 95% → 90% nghe nhỏ nhưng số lần chạm DB tăng gấp đôi.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <pre>
        <code>{`# Redis: chính sách đuổi và số liệu thật
redis-cli CONFIG GET maxmemory-policy        # allkeys-lru, allkeys-lfu, volatile-ttl...
redis-cli CONFIG GET maxmemory-samples       # mặc định 5
redis-cli INFO stats | grep -E 'keyspace_(hits|misses)|evicted_keys'
redis-cli OBJECT IDLETIME product:42          # giây kể từ lần dùng cuối
redis-cli --hotkeys                           # cần maxmemory-policy *-lfu

# Java Caffeine: hit rate có sẵn
Caffeine.newBuilder().maximumWeight(256 << 20).weigher(...).recordStats()
cache.stats().hitRate()`}</code>
      </pre>
      <p>
        Thư viện nên dùng: Java <b>Caffeine</b>, Go <b>hashicorp/golang-lru/v2</b> hoặc <b>ristretto</b>, Node <b>lru-cache</b>, .NET{' '}
        <b>MemoryCache</b>, Rust <b>lru</b> hoặc <b>moka</b>. Tự viết chỉ để hiểu và để trả lời phỏng vấn.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'lru-cache',
  section: 'dsa',
  order: 804,
  level: 'Junior',
  title: 'Tự xây LRU cache: hash map + danh sách liên kết đôi',
  short: 'LRU cache',
  summary:
    'Cache có giới hạn phải đuổi bớt phần tử: ghép hash map với danh sách liên kết đôi để get/put đều O(1), so sánh với LFU và vì sao Redis chỉ xấp xỉ LRU.',
  code: [
    { name: 'lru', lang: 'go', source: '', variants: LRU, caption: 'LRU cache: hash map + danh sách liên kết đôi' },
    { name: 'policy', lang: 'text', source: POLICY_TXT, caption: 'LRU, FIFO, LFU và Redis khác nhau ở đâu' },
  ],
  inputs: [
    {
      key: 'policy',
      label: 'Chính sách đuổi',
      type: 'select',
      options: [
        { value: 'lru', label: 'LRU: lâu nhất chưa dùng' },
        { value: 'lfu', label: 'LFU: dùng ít nhất' },
        { value: 'fifo', label: 'FIFO: vào sớm nhất' },
      ],
    },
    {
      key: 'pattern',
      label: 'Mẫu truy cập',
      type: 'select',
      options: [
        { value: 'hot', label: 'Tập nóng (A, B, C đọc nhiều)' },
        { value: 'scan', label: 'Nóng + một lượt quét S1…S6' },
        { value: 'shift', label: 'Đổi xu hướng (X, Y hết nóng)' },
      ],
    },
    { key: 'cap', label: 'Dung lượng', type: 'range', min: 3, max: 5 },
  ],
  defaults: { policy: 'lru', pattern: 'hot', cap: 4 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'ok', label: 'Hit' },
    { tone: 'danger', label: 'Miss / bị đuổi' },
    { tone: 'kernel', label: 'Key đang truy cập' },
    { tone: 'dns', label: 'Mẫu ngẫu nhiên của Redis' },
  ],
};

export default lesson;
