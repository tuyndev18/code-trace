import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Mover, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Mode = 'chain' | 'probe';
type HashKind = 'good' | 'bad';

interface S {
  phase: 'intro' | 'hash' | 'insert' | 'resize' | 'lookup' | 'wrap';
  cap: number;
  /** Mỗi bucket: chuỗi khoá (chaining) hoặc 0–1 khoá (probing). */
  table: string[][];
  /** Ô đã xoá bằng tombstone (chỉ probing). */
  tomb: number[];
  pending: string[];
  size: number;
  /** Khoá đang xử lý (chèn hoặc tra). */
  cur: string | null;
  curH: number | null;
  curIdx: number | null;
  /** Các bucket/ô đã đi qua trong thao tác hiện tại. */
  visit: number[];
  /** Các khoá đã so sánh (không khớp) và khoá khớp. */
  cmpKeys: string[];
  found: string | null;
  lastCmp: number;
  costs: number[];
  resizeAt: number;
  table2: { title: string; head: string[]; rows: string[][]; hl: number[] } | null;
}

const KEYS = ['u1024', 'u2041', 'u1240', 'u4120', 'u1204', 'u2104', 'u4210', 'u2401', 'u1402', 'u4012', 'u2140', 'u1420'];
const MISS = 'u4021';

function fnvMix(k: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < k.length; i++) {
    h ^= k.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h ^ (h >>> 16)) >>> 0;
}
function sumHash(k: string): number {
  let h = 0;
  for (let i = 0; i < k.length; i++) h += k.charCodeAt(i);
  return h;
}
const hashOf = (k: string, kind: HashKind) => (kind === 'good' ? fnvMix(k) : sumHash(k));
const hex = (h: number) => '0x' + h.toString(16).padStart(8, '0');
const dec1 = (v: number) => v.toFixed(2).replace('.', ',');

/** Chèn khoá vào bảng (đột biến), trả về số so sánh, các ô đi qua, vị trí cuối. */
function put(table: string[][], cap: number, key: string, mode: Mode, kind: HashKind) {
  const h = hashOf(key, kind);
  const home = h & (cap - 1);
  if (mode === 'chain') {
    const cmpKeys = [...table[home]];
    table[home].push(key);
    return { h, home, slot: home, cmp: cmpKeys.length, visit: [home], cmpKeys };
  }
  let i = home;
  const visit = [i];
  const cmpKeys: string[] = [];
  while (table[i].length) {
    cmpKeys.push(table[i][0]);
    i = (i + 1) & (cap - 1);
    visit.push(i);
  }
  table[i] = [key];
  return { h, home, slot: i, cmp: cmpKeys.length, visit, cmpKeys };
}

/** Tra khoá: số so sánh khoá, các ô đi qua, có tìm thấy không. Tombstone: đi tiếp, không so. */
function get(table: string[][], tomb: number[], cap: number, key: string, mode: Mode, kind: HashKind) {
  const h = hashOf(key, kind);
  const home = h & (cap - 1);
  const cmpKeys: string[] = [];
  if (mode === 'chain') {
    for (const k of table[home]) {
      cmpKeys.push(k);
      if (k === key) return { h, home, found: true, cmp: cmpKeys.length, visit: [home], cmpKeys };
    }
    return { h, home, found: false, cmp: cmpKeys.length, visit: [home], cmpKeys };
  }
  let i = home;
  const visit = [i];
  let guard = 0;
  while ((table[i].length || tomb.includes(i)) && guard++ < cap) {
    if (table[i].length) {
      cmpKeys.push(table[i][0]);
      if (table[i][0] === key) return { h, home, found: true, cmp: cmpKeys.length, visit, cmpKeys };
    }
    i = (i + 1) & (cap - 1);
    visit.push(i);
  }
  return { h, home, found: false, cmp: cmpKeys.length, visit, cmpKeys };
}

function longest(table: string[][], cap: number, mode: Mode, kind: HashKind): number {
  if (mode === 'chain') return Math.max(0, ...table.map((b) => b.length));
  // probing: khoảng cách xa nhất từ "nhà" tới ô thật (+1 = số so sánh khi tra)
  let m = 0;
  table.forEach((b, i) => {
    if (!b.length) return;
    const home = hashOf(b[0], kind) & (cap - 1);
    m = Math.max(m, ((i - home + cap) % cap) + 1);
  });
  return m;
}

/** Chạy toàn bộ chèn (kể cả resize) để lấy thống kê cho một hàm băm (dùng để so sánh tốt/tồi). */
function simulate(count: number, mode: Mode, kind: HashKind) {
  let cap = 8;
  let table: string[][] = Array.from({ length: cap }, () => []);
  let size = 0;
  for (const k of KEYS.slice(0, count)) {
    put(table, cap, k, mode, kind);
    size++;
    if (size > cap * 0.75) {
      const old = table;
      cap *= 2;
      table = Array.from({ length: cap }, () => []);
      for (const b of old) for (const x of b) put(table, cap, x, mode, kind);
    }
  }
  return { cap, table, longest: longest(table, cap, mode, kind) };
}

/* ---------------- Code ---------------- */

const HASH: CodeFile['variants'] = {
  go: {
    file: 'hash.go',
    source: `// hash.go: biến khoá thành số 32-bit. hash(k) = hashGood(k) hoặc hashBad(k)
// Tốt: FNV-1a, rồi trộn 16 bit cao xuống bit thấp (giống Java HashMap.hash)
func hashGood(key string) uint32 { «good»
	h := uint32(2166136261) // offset basis «good»
	for i := 0; i < len(key); i++ { «good»
		h ^= uint32(key[i]) «good»
		h *= 16777619 // FNV prime, tràn số là cố ý «good»
	}
	return h ^ (h >> 16) // bit cao cũng ảnh hưởng tới chỉ số «mix»
}

// Tồi: cộng mã ký tự. "u1024" và "u4210" cùng tổng → cùng bucket
func hashBad(key string) uint32 { «bad»
	var h uint32 «bad»
	for i := 0; i < len(key); i++ { h += uint32(key[i]) } «bad»
	return h «bad»
}

// capacity là lũy thừa của 2 nên h & (cap-1) == h % cap, nhưng rẻ hơn
func index(h uint32, capacity int) int { return int(h & uint32(capacity-1)) } «index»
`,
  },
  node: {
    file: 'hash.ts',
    source: `// hash.ts: biến khoá thành số 32-bit. hash(k) = hashGood(k) hoặc hashBad(k)
// Tốt: FNV-1a, rồi trộn 16 bit cao xuống bit thấp (giống Java HashMap.hash)
function hashGood(key: string): number { «good»
  let h = 0x811c9dc5; // offset basis «good»
  for (let i = 0; i < key.length; i++) { «good»
    h ^= key.charCodeAt(i); «good»
    h = Math.imul(h, 16777619) >>> 0; // FNV prime, nhân 32-bit «good»
  }
  return (h ^ (h >>> 16)) >>> 0; // bit cao cũng ảnh hưởng tới chỉ số «mix»
}

// Tồi: cộng mã ký tự. "u1024" và "u4210" cùng tổng → cùng bucket
function hashBad(key: string): number { «bad»
  let h = 0; «bad»
  for (let i = 0; i < key.length; i++) h += key.charCodeAt(i); «bad»
  return h; «bad»
}

// capacity là lũy thừa của 2 nên h & (cap-1) === h % cap, nhưng rẻ hơn
const index = (h: number, capacity: number) => h & (capacity - 1); «index»
`,
  },
  java: {
    file: 'Hashing.java',
    source: `// Hashing.java: biến khoá thành số 32-bit. hash(k) = hashGood(k) hoặc hashBad(k)
// Tốt: FNV-1a, rồi trộn 16 bit cao xuống bit thấp (giống HashMap.hash)
static int hashGood(String key) { «good»
    int h = 0x811c9dc5; // offset basis «good»
    for (int i = 0; i < key.length(); i++) { «good»
        h ^= key.charAt(i); «good»
        h *= 16777619; // FNV prime, tràn số int là cố ý «good»
    }
    return h ^ (h >>> 16); // bit cao cũng ảnh hưởng tới chỉ số «mix»
}

// Tồi: cộng mã ký tự. "u1024" và "u4210" cùng tổng → cùng bucket
static int hashBad(String key) { «bad»
    int h = 0; «bad»
    for (char c : key.toCharArray()) h += c; «bad»
    return h; «bad»
}

// capacity là lũy thừa của 2 nên h & (cap-1) == h % cap (kể cả khi h âm)
static int index(int h, int capacity) { return h & (capacity - 1); } «index»
`,
  },
  csharp: {
    file: 'Hashing.cs',
    source: `// Hashing.cs: biến khoá thành số 32-bit. Hash(k) = HashGood(k) hoặc HashBad(k)
// Tốt: FNV-1a, rồi trộn 16 bit cao xuống bit thấp
static uint HashGood(string key) «good»
{
    uint h = 2166136261; // offset basis «good»
    foreach (char c in key) «good»
    {
        h ^= c; «good»
        h = unchecked(h * 16777619); // FNV prime, tràn số là cố ý «good»
    }
    return h ^ (h >> 16); // bit cao cũng ảnh hưởng tới chỉ số «mix»
}

// Tồi: cộng mã ký tự. "u1024" và "u4210" cùng tổng → cùng bucket
static uint HashBad(string key) «bad»
{
    uint h = 0; «bad»
    foreach (char c in key) h += c; «bad»
    return h; «bad»
}

// capacity là lũy thừa của 2 nên h & (cap-1) == h % cap, nhưng rẻ hơn
static int Index(uint h, int capacity) => (int)(h & (uint)(capacity - 1)); «index»
`,
  },
  rust: {
    file: 'hash.rs',
    source: `// hash.rs: biến khoá thành số 32-bit. hash(k) = hash_good(k) hoặc hash_bad(k)
// Tốt: FNV-1a, rồi trộn 16 bit cao xuống bit thấp
fn hash_good(key: &str) -> u32 { «good»
    let mut h: u32 = 2166136261; // offset basis «good»
    for b in key.bytes() { «good»
        h ^= b as u32; «good»
        h = h.wrapping_mul(16777619); // FNV prime, tràn số là cố ý «good»
    }
    h ^ (h >> 16) // bit cao cũng ảnh hưởng tới chỉ số «mix»
}

// Tồi: cộng mã ký tự. "u1024" và "u4210" cùng tổng → cùng bucket
fn hash_bad(key: &str) -> u32 { «bad»
    key.bytes().map(|b| b as u32).sum() «bad»
}

// capacity là lũy thừa của 2 nên h & (cap-1) == h % cap, nhưng rẻ hơn
fn index(h: u32, capacity: usize) -> usize { (h as usize) & (capacity - 1) } «index»
`,
  },
};

const CHAIN: CodeFile['variants'] = {
  go: {
    file: 'chain.go',
    source: `// chain.go: separate chaining, mỗi bucket là đầu một danh sách liên kết
type node struct { key string; val *User; next *node }
type Map struct { buckets []*node; size int } // bắt đầu với 8 bucket «struct»

func (m *Map) Put(key string, val *User) {
	p := &m.buckets[index(hash(key), len(m.buckets))] «index»
	for *p != nil { // đi dọc chuỗi, so từng khoá «walk»
		if (*p).key == key { (*p).val = val; return } // đã có → ghi đè «walk»
		p = &(*p).next «walk»
	}
	*p = &node{key: key, val: val} // nối vào cuối chuỗi «append»
	m.size++ «append»
	if m.size > len(m.buckets)*3/4 { m.grow() } // load factor > 0.75 «grow»
}

func (m *Map) Get(key string) (*User, bool) {
	for n := m.buckets[index(hash(key), len(m.buckets))]; n != nil; n = n.next { «get»
		if n.key == key { return n.val, true } «get»
	}
	return nil, false // hết chuỗi: không có «miss»
}

func (m *Map) grow() { // gấp đôi số bucket, băm lại MỌI khoá «rehash»
	old := m.buckets «rehash»
	m.buckets, m.size = make([]*node, 2*len(old)), 0 «rehash»
	for _, n := range old { «rehash»
		for ; n != nil; n = n.next { m.Put(n.key, n.val) } «rehash»
	}
}
`,
  },
  node: {
    file: 'chain.ts',
    source: `// chain.ts: separate chaining, mỗi bucket là đầu một danh sách liên kết
type Node = { key: string; val: User; next: Node | null };

class ChainMap {
  private buckets: (Node | null)[] = new Array(8).fill(null); «struct»
  private size = 0; «struct»

  put(key: string, val: User): void {
    const i = index(hash(key), this.buckets.length); «index»
    let n = this.buckets[i], last: Node | null = null; «walk»
    for (; n; last = n, n = n.next) // đi dọc chuỗi, so từng khoá «walk»
      if (n.key === key) { n.val = val; return; } // đã có → ghi đè «walk»
    const fresh: Node = { key, val, next: null }; «append»
    if (last) last.next = fresh; else this.buckets[i] = fresh; // nối vào cuối «append»
    if (++this.size > this.buckets.length * 0.75) this.grow(); // load factor > 0.75 «grow»
  }

  get(key: string): User | undefined {
    for (let n = this.buckets[index(hash(key), this.buckets.length)]; n; n = n.next) «get»
      if (n.key === key) return n.val; «get»
    return undefined; // hết chuỗi: không có «miss»
  }

  private grow(): void { // gấp đôi số bucket, băm lại MỌI khoá «rehash»
    const old = this.buckets; «rehash»
    this.buckets = new Array(old.length * 2).fill(null); «rehash»
    this.size = 0; «rehash»
    for (let n of old) for (; n; n = n.next) this.put(n.key, n.val); «rehash»
  }
}
`,
  },
  java: {
    file: 'ChainMap.java',
    source: `// ChainMap.java: separate chaining, mỗi bucket là đầu một danh sách liên kết
class ChainMap<V> {
    static final class Node<V> { final String key; V val; Node<V> next; Node(String k, V v) { key = k; val = v; } }
    private Node<V>[] buckets = table(8); «struct»
    private int size; «struct»

    void put(String key, V val) {
        int i = index(hash(key), buckets.length); «index»
        Node<V> n = buckets[i], last = null; «walk»
        for (; n != null; last = n, n = n.next) // đi dọc chuỗi, so từng khoá «walk»
            if (n.key.equals(key)) { n.val = val; return; } // đã có → ghi đè «walk»
        Node<V> fresh = new Node<>(key, val); «append»
        if (last == null) buckets[i] = fresh; else last.next = fresh; // nối vào cuối «append»
        if (++size > buckets.length * 3 / 4) grow(); // load factor > 0.75 «grow»
    }

    V get(String key) {
        for (Node<V> n = buckets[index(hash(key), buckets.length)]; n != null; n = n.next) «get»
            if (n.key.equals(key)) return n.val; «get»
        return null; // hết chuỗi: không có «miss»
    }

    private void grow() { // gấp đôi số bucket, băm lại MỌI khoá «rehash»
        Node<V>[] old = buckets; «rehash»
        buckets = table(old.length * 2); «rehash»
        size = 0; «rehash»
        for (Node<V> n : old) for (; n != null; n = n.next) put(n.key, n.val); «rehash»
    }

    @SuppressWarnings("unchecked")
    private static <V> Node<V>[] table(int n) { return (Node<V>[]) new Node[n]; }
}
`,
  },
  csharp: {
    file: 'ChainMap.cs',
    source: `// ChainMap.cs: separate chaining, mỗi bucket là đầu một danh sách liên kết
class ChainMap<V>
{
    sealed class Node(string key, V val) { public string Key = key; public V Val = val; public Node? Next; }
    Node?[] buckets = new Node?[8]; «struct»
    int size; «struct»

    public void Put(string key, V val)
    {
        int i = Index(Hash(key), buckets.Length); «index»
        Node? n = buckets[i], last = null; «walk»
        for (; n != null; last = n, n = n.Next) // đi dọc chuỗi, so từng khoá «walk»
            if (n.Key == key) { n.Val = val; return; } // đã có → ghi đè «walk»
        var fresh = new Node(key, val); «append»
        if (last == null) buckets[i] = fresh; else last.Next = fresh; // nối vào cuối «append»
        if (++size > buckets.Length * 3 / 4) Grow(); // load factor > 0.75 «grow»
    }

    public V? Get(string key)
    {
        for (var n = buckets[Index(Hash(key), buckets.Length)]; n != null; n = n.Next) «get»
            if (n.Key == key) return n.Val; «get»
        return default; // hết chuỗi: không có «miss»
    }

    void Grow() // gấp đôi số bucket, băm lại MỌI khoá «rehash»
    {
        var old = buckets; «rehash»
        buckets = new Node?[old.Length * 2]; «rehash»
        size = 0; «rehash»
        foreach (var head in old) for (var n = head; n != null; n = n.Next) Put(n.Key, n.Val); «rehash»
    }
}
`,
  },
  rust: {
    file: 'chain.rs',
    source: `// chain.rs: separate chaining, mỗi bucket là một Vec (chuỗi) các cặp khoá–giá trị
struct ChainMap<V> { buckets: Vec<Vec<(String, V)>>, size: usize } // bắt đầu với 8 bucket «struct»

impl<V> ChainMap<V> {
    fn put(&mut self, key: String, val: V) {
        let i = index(hash(&key), self.buckets.len()); «index»
        for (k, v) in self.buckets[i].iter_mut() { // đi dọc chuỗi, so từng khoá «walk»
            if *k == key { *v = val; return; } // đã có → ghi đè «walk»
        }
        self.buckets[i].push((key, val)); // nối vào cuối chuỗi «append»
        self.size += 1; «append»
        if self.size > self.buckets.len() * 3 / 4 { self.grow(); } // load factor > 0.75 «grow»
    }

    fn get(&self, key: &str) -> Option<&V> {
        self.buckets[index(hash(key), self.buckets.len())] «get»
            .iter().find(|(k, _)| k == key).map(|(_, v)| v) «get»
        // None nghĩa là đã đi hết chuỗi: không có «miss»
    }

    fn grow(&mut self) { // gấp đôi số bucket, băm lại MỌI khoá «rehash»
        let n = self.buckets.len() * 2; «rehash»
        let old = std::mem::replace(&mut self.buckets, (0..n).map(|_| Vec::new()).collect()); «rehash»
        self.size = 0; «rehash»
        for (k, v) in old.into_iter().flatten() { self.put(k, v); } «rehash»
    }
}
`,
  },
};

const PROBE: CodeFile['variants'] = {
  go: {
    file: 'probe.go',
    source: `// probe.go: open addressing + linear probing, mỗi ô chứa tối đa 1 khoá
type OpenMap struct { keys []string; vals []*User; used []bool; size int } // 8 ô «struct»

func (m *OpenMap) Put(key string, val *User) {
	mask := len(m.keys) - 1
	i := index(hash(key), len(m.keys)) «index»
	for m.used[i] { // ô có người: so khoá «walk»
		if m.keys[i] == key { m.vals[i] = val; return } // đã có → ghi đè «walk»
		i = (i + 1) & mask // thử ô kế tiếp, hết mảng thì vòng về 0 «walk»
	}
	m.keys[i], m.vals[i], m.used[i] = key, val, true // ô trống đầu tiên «append»
	m.size++ «append»
	if m.size > len(m.keys)*3/4 { m.grow() } // load factor > 0.75 «grow»
}

func (m *OpenMap) Get(key string) (*User, bool) {
	mask := len(m.keys) - 1
	for i := index(hash(key), len(m.keys)); m.used[i]; i = (i + 1) & mask { «get»
		if m.keys[i] == key { return m.vals[i], true } «get»
	}
	return nil, false // gặp ô trống: chắc chắn không có «miss»
}

func (m *OpenMap) grow() { // gấp đôi, chèn lại MỌI khoá theo thứ tự ô cũ «rehash»
	old, n := *m, 2*len(m.keys) «rehash»
	*m = OpenMap{keys: make([]string, n), vals: make([]*User, n), used: make([]bool, n)} «rehash»
	for i, u := range old.used { «rehash»
		if u { m.Put(old.keys[i], old.vals[i]) } «rehash»
	}
}
`,
  },
  node: {
    file: 'probe.ts',
    source: `// probe.ts: open addressing + linear probing, mỗi ô chứa tối đa 1 khoá
class OpenMap {
  private keys: (string | undefined)[] = new Array(8); «struct»
  private vals: (User | undefined)[] = new Array(8); «struct»
  private size = 0; «struct»

  put(key: string, val: User): void {
    const mask = this.keys.length - 1;
    let i = index(hash(key), this.keys.length); «index»
    while (this.keys[i] !== undefined) { // ô có người: so khoá «walk»
      if (this.keys[i] === key) { this.vals[i] = val; return; } // đã có → ghi đè «walk»
      i = (i + 1) & mask; // thử ô kế tiếp, hết mảng thì vòng về 0 «walk»
    }
    this.keys[i] = key; this.vals[i] = val; // ô trống đầu tiên «append»
    this.size++; «append»
    if (this.size > this.keys.length * 0.75) this.grow(); // load factor > 0.75 «grow»
  }

  get(key: string): User | undefined {
    const mask = this.keys.length - 1;
    for (let i = index(hash(key), this.keys.length); this.keys[i] !== undefined; i = (i + 1) & mask) «get»
      if (this.keys[i] === key) return this.vals[i]; «get»
    return undefined; // gặp ô trống: chắc chắn không có «miss»
  }

  private grow(): void { // gấp đôi, chèn lại MỌI khoá theo thứ tự ô cũ «rehash»
    const [oldK, oldV] = [this.keys, this.vals]; «rehash»
    this.keys = new Array(oldK.length * 2); this.vals = new Array(oldK.length * 2); this.size = 0; «rehash»
    oldK.forEach((k, i) => { if (k !== undefined) this.put(k, oldV[i]!); }); «rehash»
  }
}
`,
  },
  java: {
    file: 'OpenMap.java',
    source: `// OpenMap.java: open addressing + linear probing, mỗi ô chứa tối đa 1 khoá
class OpenMap<V> {
    private String[] keys = new String[8]; «struct»
    private Object[] vals = new Object[8]; «struct»
    private int size; «struct»

    void put(String key, V val) {
        int mask = keys.length - 1;
        int i = index(hash(key), keys.length); «index»
        while (keys[i] != null) { // ô có người: so khoá «walk»
            if (keys[i].equals(key)) { vals[i] = val; return; } // đã có → ghi đè «walk»
            i = (i + 1) & mask; // thử ô kế tiếp, hết mảng thì vòng về 0 «walk»
        }
        keys[i] = key; vals[i] = val; // ô trống đầu tiên «append»
        size++; «append»
        if (size > keys.length * 3 / 4) grow(); // load factor > 0.75 «grow»
    }

    @SuppressWarnings("unchecked")
    V get(String key) {
        int mask = keys.length - 1;
        for (int i = index(hash(key), keys.length); keys[i] != null; i = (i + 1) & mask) «get»
            if (keys[i].equals(key)) return (V) vals[i]; «get»
        return null; // gặp ô trống: chắc chắn không có «miss»
    }

    @SuppressWarnings("unchecked")
    private void grow() { // gấp đôi, chèn lại MỌI khoá theo thứ tự ô cũ «rehash»
        String[] oldK = keys; Object[] oldV = vals; «rehash»
        keys = new String[oldK.length * 2]; vals = new Object[oldK.length * 2]; size = 0; «rehash»
        for (int i = 0; i < oldK.length; i++) if (oldK[i] != null) put(oldK[i], (V) oldV[i]); «rehash»
    }
}
`,
  },
  csharp: {
    file: 'OpenMap.cs',
    source: `// OpenMap.cs: open addressing + linear probing, mỗi ô chứa tối đa 1 khoá
class OpenMap<V>
{
    string?[] keys = new string?[8]; «struct»
    V?[] vals = new V?[8]; «struct»
    int size; «struct»

    public void Put(string key, V val)
    {
        int mask = keys.Length - 1;
        int i = Index(Hash(key), keys.Length); «index»
        while (keys[i] != null) // ô có người: so khoá «walk»
        {
            if (keys[i] == key) { vals[i] = val; return; } // đã có → ghi đè «walk»
            i = (i + 1) & mask; // thử ô kế tiếp, hết mảng thì vòng về 0 «walk»
        }
        keys[i] = key; vals[i] = val; // ô trống đầu tiên «append»
        size++; «append»
        if (size > keys.Length * 3 / 4) Grow(); // load factor > 0.75 «grow»
    }

    public V? Get(string key)
    {
        int mask = keys.Length - 1;
        for (int i = Index(Hash(key), keys.Length); keys[i] != null; i = (i + 1) & mask) «get»
            if (keys[i] == key) return vals[i]; «get»
        return default; // gặp ô trống: chắc chắn không có «miss»
    }

    void Grow() // gấp đôi, chèn lại MỌI khoá theo thứ tự ô cũ «rehash»
    {
        var (oldK, oldV) = (keys, vals); «rehash»
        (keys, vals, size) = (new string?[oldK.Length * 2], new V?[oldK.Length * 2], 0); «rehash»
        for (int i = 0; i < oldK.Length; i++) if (oldK[i] is { } k) Put(k, oldV[i]!); «rehash»
    }
}
`,
  },
  rust: {
    file: 'probe.rs',
    source: `// probe.rs: open addressing + linear probing, mỗi ô chứa tối đa 1 khoá
struct OpenMap<V> { slots: Vec<Option<(String, V)>>, size: usize } // 8 ô «struct»

impl<V> OpenMap<V> {
    fn put(&mut self, key: String, val: V) {
        let mask = self.slots.len() - 1;
        let mut i = index(hash(&key), self.slots.len()); «index»
        while let Some((k, v)) = &mut self.slots[i] { // ô có người: so khoá «walk»
            if *k == key { *v = val; return; } // đã có → ghi đè «walk»
            i = (i + 1) & mask; // thử ô kế tiếp, hết mảng thì vòng về 0 «walk»
        }
        self.slots[i] = Some((key, val)); // ô trống đầu tiên «append»
        self.size += 1; «append»
        if self.size > self.slots.len() * 3 / 4 { self.grow(); } // load factor > 0.75 «grow»
    }

    fn get(&self, key: &str) -> Option<&V> {
        let (mask, mut i) = (self.slots.len() - 1, index(hash(key), self.slots.len())); «get»
        while let Some((k, v)) = &self.slots[i] { «get»
            if k == key { return Some(v); } «get»
            i = (i + 1) & mask; «get»
        }
        None // gặp ô trống: chắc chắn không có «miss»
    }

    fn grow(&mut self) { // gấp đôi, chèn lại MỌI khoá theo thứ tự ô cũ «rehash»
        let n = self.slots.len() * 2; «rehash»
        let old = std::mem::replace(&mut self.slots, (0..n).map(|_| None).collect()); «rehash»
        self.size = 0; «rehash»
        for (k, v) in old.into_iter().flatten() { self.put(k, v); } «rehash»
    }
}
`,
  },
};

/* ---------------- Build ---------------- */

function build(inputs: Record<string, unknown>) {
  const mode: Mode = inputs.mode === 'probe' ? 'probe' : 'chain';
  const kind: HashKind = inputs.hash === 'bad' ? 'bad' : 'good';
  const count = Math.max(4, Math.min(12, Number(inputs.count ?? 9)));
  const keys = KEYS.slice(0, count);
  const F = mode === 'chain' ? 'chain' : 'probe';
  const HF = kind === 'good' ? 'hash:@good,@mix' : 'hash:@bad';
  const cmpWord = mode === 'chain' ? 'bucket' : 'ô';
  const other = simulate(count, mode, kind === 'good' ? 'bad' : 'good');

  const r = recorder<S>({
    phase: 'intro',
    cap: 8,
    table: Array.from({ length: 8 }, () => []),
    tomb: [],
    pending: [...keys],
    size: 0,
    cur: null,
    curH: null,
    curIdx: null,
    visit: [],
    cmpKeys: [],
    found: null,
    lastCmp: 0,
    costs: [],
    resizeAt: -1,
    table2: null,
  });
  const s = r.state;
  const clearOp = () => {
    s.visit = [];
    s.cmpKeys = [];
    s.found = null;
  };

  /* 1. Giới thiệu */
  r.step({
    title: 'map[userID]User: mảng 8 bucket rỗng',
    note: (
      <>
        <p>
          Server giữ cache user trong RAM: <code>map[string]*User</code> (Go), <code>Map</code> (Node), <code>HashMap</code> (Java),{' '}
          <code>Dictionary</code> (C#), <code>HashMap</code> (Rust). Bên trong chỉ là một <b>mảng</b> có 8 ô (bucket). Mảng cho phép nhảy thẳng tới
          ô thứ i trong O(1); việc của hash table là biến khoá <code>"u1024"</code> thành con số i đó.
        </p>
        <p>
          Sắp chèn {count} khoá. Xử lý va chạm bằng <b>{mode === 'chain' ? 'chaining (mỗi bucket là một chuỗi)' : 'linear probing (đụng thì thử ô kế tiếp)'}</b>
          , hàm băm <b>{kind === 'good' ? 'tốt (FNV-1a)' : 'tồi (cộng mã ký tự)'}</b>. Ngưỡng load factor 0,75: tối đa 6 khoá trên 8 bucket.
        </p>
      </>
    ),
    code: `${F}:@struct`,
    log: log.app(`new map: cap=8, loadFactor=0.75, mode=${mode}, hash=${kind}`),
  });

  /* 2. Băm */
  const k0 = keys[0];
  const h0 = hashOf(k0, kind);
  r.step(
    {
      title: `Băm "${k0}" ra một số`,
      note:
        kind === 'good' ? (
          <>
            <p>
              Hàm băm FNV-1a đi qua từng byte: XOR byte vào h rồi nhân với số nguyên tố 16777619. Mỗi ký tự làm xáo trộn toàn bộ 32 bit, nên hai
              khoá chỉ khác nhau một ký tự (<code>u1024</code>, <code>u1042</code>) cho ra hai số khác hẳn nhau.
            </p>
            <p>
              Kết quả: h = <code>{hex(h0)}</code>. Cùng khoá luôn ra cùng h (bắt buộc, không thì tra không thấy), khác khoá thì nên ra h "trông
              như ngẫu nhiên".
            </p>
          </>
        ) : (
          <>
            <p>
              Hàm băm tồi: cộng mã ASCII các ký tự. <code>{k0}</code> → {k0
                .split('')
                .map((c) => c.charCodeAt(0))
                .join(' + ')}{' '}
              = <b>{h0}</b>. Nó vẫn "đúng" (cùng khoá luôn ra cùng số), nhưng mọi khoá có cùng tập ký tự đều ra cùng tổng.
            </p>
            <p>12 user ID trong bài là hoán vị của các chữ số 1, 0, 2, 4: chuyện rất hay gặp với mã số tuần tự. Hãy xem chuyện gì xảy ra.</p>
          </>
        ),
      code: HF,
      log: log.app(`hash("${k0}") = ${kind === 'good' ? hex(h0) : h0}`),
    },
    (st) => {
      st.phase = 'hash';
      st.cur = k0;
      st.curH = h0;
    },
  );

  /* 3. Chỉ số */
  r.step(
    {
      title: `Số → chỉ số bucket: h & 7 = ${h0 & 7}`,
      note: (
        <>
          <p>
            h là số 32-bit (tới ~4 tỉ), mảng chỉ có 8 ô. Lấy phần dư: h mod 8. Vì số bucket là lũy thừa của 2, phép mod bằng phép AND với 7
            (0b111), tức lấy <b>3 bit thấp</b> của h: rẻ hơn phép chia nhiều lần.
          </p>
          <p className="muted">
            Lấy bit thấp nên bit cao của h phải được trộn xuống trước (<code>h ^ (h &gt;&gt; 16)</code>), nếu không hai khoá chỉ khác ở bit cao sẽ
            luôn va chạm. Java HashMap làm đúng bước này.
          </p>
        </>
      ),
      code: kind === 'good' ? 'hash:@mix,@index' : 'hash:@index',
      log: log.app(`index = ${kind === 'good' ? hex(h0) : h0} & 7 = ${h0 & 7}`),
    },
    (st) => {
      st.curIdx = h0 & 7;
      st.visit = [h0 & 7];
    },
  );

  /* 4. Chèn từng khoá */
  let firstCollision = true;
  keys.forEach((k, idx) => {
    const res = put(s.table, s.cap, k, mode, kind);
    s.phase = 'insert';
    s.pending = s.pending.filter((x) => x !== k);
    s.size += 1;
    s.cur = k;
    s.curH = res.h;
    s.curIdx = res.home;
    s.visit = res.visit;
    s.cmpKeys = res.cmpKeys;
    s.found = null;
    s.lastCmp = res.cmp;
    s.costs.push(1 + res.cmp);
    const lf = s.size / s.cap;
    const willGrow = s.size > s.cap * 0.75;
    const collide = res.cmp > 0;
    const isFirstCol = collide && firstCollision;
    if (collide) firstCollision = false;
    const chainLen = s.table[res.home].length;
    r.step({
      title: collide
        ? mode === 'chain'
          ? `Chèn ${k} → bucket ${res.home}: va chạm, chuỗi dài ${chainLen}`
          : `Chèn ${k} → ô ${res.home} có người, dò tới ô ${res.slot}`
        : `Chèn ${k} → ${cmpWord} ${res.home} trống`,
      note: (
        <>
          <p>
            {kind === 'good' ? (
              <>
                h = <code>{hex(res.h)}</code>, h &amp; {s.cap - 1} = <b>{res.home}</b>.{' '}
              </>
            ) : (
              <>
                h = {res.h} (lại {res.h}!), {res.h} &amp; {s.cap - 1} = <b>{res.home}</b>.{' '}
              </>
            )}
            {!collide ? (
              <>Ô trống: đặt vào luôn, không phải so sánh khoá nào. Đây là trường hợp O(1) lý tưởng.</>
            ) : mode === 'chain' ? (
              <>
                Bucket {res.home} đã có {res.cmpKeys.join(', ')}. Phải so <b>{res.cmp}</b> khoá để chắc {k} chưa có (nếu có thì ghi đè), rồi nối vào
                cuối chuỗi.
              </>
            ) : (
              <>
                Ô {res.home} đã có người. Linear probing thử ô kế tiếp: {res.visit.slice(1).join(' → ')}; so <b>{res.cmp}</b> khoá trên đường, đặt
                vào ô {res.slot}, cách "nhà" {(res.slot - res.home + s.cap) % s.cap} ô.
              </>
            )}
          </p>
          {isFirstCol && (
            <p className="muted">
              {kind === 'bad'
                ? 'Va chạm đầu tiên, và sẽ không phải cuối cùng: mọi khoá còn lại đều cho cùng tổng, nên tất cả đổ vào cùng một chỗ.'
                : `Va chạm là bình thường: ${s.size} khoá vào 8 ô thì gần như chắc chắn có hai khoá trùng ô (nghịch lý ngày sinh). Hàm băm tốt không tránh được va chạm, chỉ làm chúng rải đều.`}
              {mode === 'probe' && ' Với probing, các khoá dồn lại thành cụm liền nhau (primary clustering): cụm càng dài, khoá sau càng phải dò xa.'}
            </p>
          )}
          <p className="muted">
            size {s.size}/{s.cap}, load factor = {dec1(lf)}
            {willGrow ? ` > 0,75: phải resize.` : '.'}
          </p>
        </>
      ),
      code: collide ? `${F}:@index,@walk,@append` : `${F}:@index,@append`,
      log: collide
        ? log.warn(`put("${k}") idx=${res.home} collision, ${res.cmp} cmp${mode === 'probe' ? ` → slot ${res.slot}` : ''}`)
        : log.app(`put("${k}") idx=${res.home}`),
    });

    if (willGrow) {
      const old = s.table;
      const oldCap = s.cap;
      const oldIdx: Record<string, number> = {};
      old.forEach((b, i) => b.forEach((x) => (oldIdx[x] = i)));
      s.cap = oldCap * 2;
      s.table = Array.from({ length: s.cap }, () => []);
      for (const b of old) for (const x of b) put(s.table, s.cap, x, mode, kind);
      const newIdx: Record<string, number> = {};
      s.table.forEach((b, i) => b.forEach((x) => (newIdx[x] = i)));
      const moved = Object.keys(newIdx).filter((x) => newIdx[x] !== oldIdx[x]).length;
      s.costs[s.costs.length - 1] += s.size;
      s.resizeAt = idx;
      s.phase = 'resize';
      s.visit = [];
      s.cmpKeys = [];
      s.cur = null;
      s.curH = null;
      s.curIdx = null;
      r.step({
        title: `Resize: 8 → 16 bucket, băm lại cả ${s.size} khoá`,
        note: (
          <>
            <p>
              {s.size} &gt; 0,75 × 8 = 6. Cấp mảng mới 16 ô rồi <b>đưa lại từng khoá</b> vào: chỉ số giờ là h &amp; 15 (4 bit thấp) thay vì h
              &amp; 7, nên không thể chép nguyên mảng cũ. {moved}/{s.size} khoá đổi chỗ; với bảng lũy thừa 2, mỗi khoá chỉ ở lại ô i hoặc sang ô
              i + 8, tuỳ bit thứ 4 của h.
            </p>
            <p>
              Lần chèn thứ {idx + 1} vì thế tốn 1 + {s.size} thao tác: một <b>đột biến</b> (xem cột cao ở biểu đồ chi phí). Trong lúc rehash,
              request đang gọi <code>put</code> phải chờ: với map 10 triệu khoá đó là hàng trăm ms.
            </p>
            {kind === 'bad' && (
              <p>
                Và resize <b>không cứu được</b> hàm băm tồi: {sumHash(KEYS[0])} &amp; 15 = {sumHash(KEYS[0]) & 15}, mọi khoá lại chung một chỗ.
              </p>
            )}
          </>
        ),
        code: `${F}:@grow,@rehash`,
        log: log.warn(`resize ${oldCap}→${s.cap}: rehash ${s.size} keys (${moved} moved)`),
      });
    }
  });

  /* 5. Load factor */
  clearOp();
  const grew = s.resizeAt >= 0;
  r.step(
    {
      title: grew ? 'Vì sao ngưỡng 0,75?' : `Chưa tới ngưỡng: ${s.size}/8 = ${dec1(s.size / 8)}`,
      note: (
        <>
          <p>
            Load factor α = số khoá / số bucket. α thấp: ít va chạm nhưng phí ô trống. α cao: tiết kiệm RAM nhưng chuỗi dài, dò xa.{' '}
            {grew
              ? `Hiện tại ${s.size}/${s.cap} = ${dec1(s.size / s.cap)}.`
              : `Chèn thêm khoá thứ 7 (7/8 = 0,88) sẽ kích hoạt resize; thử tăng "Số khoá" lên 7 trở lên.`}
          </p>
          <p>
            Với hàm băm đều, ở α = 0,75: chaining tra trúng trung bình ~1,4 lần so sánh; linear probing tra trúng ~2,5 ô, tra trượt ~8,5 ô. Vì vậy
            bảng probing thường giữ α thấp hơn (Python dict: 2/3) hoặc dò thông minh hơn (Swiss table của Go 1.24+ và Rust: nhóm 8–16 ô kiểm tra
            cùng lúc bằng SIMD, α tới 7/8).
          </p>
        </>
      ),
      code: `${F}:@grow`,
      log: log.app(`size=${s.size} cap=${s.cap} α=${(s.size / s.cap).toFixed(2)}`),
    },
    (st) => {
      st.phase = 'lookup';
      st.cur = null;
      st.curH = null;
      st.curIdx = null;
    },
  );

  /* 6. Tra cứu */
  const inserted = keys;
  const costs = inserted.map((k) => ({ k, c: get(s.table, s.tomb, s.cap, k, mode, kind).cmp }));
  const deep = costs.reduce((a, b) => (b.c >= a.c ? b : a));
  const lookups: { key: string; label: string }[] = [
    { key: inserted[0], label: 'shallow' },
    { key: deep.k === inserted[0] && inserted.length > 1 ? inserted[inserted.length - 1] : deep.k, label: 'deep' },
    { key: MISS, label: 'miss' },
  ];
  for (const L of lookups) {
    const g = get(s.table, s.tomb, s.cap, L.key, mode, kind);
    s.cur = L.key;
    s.curH = g.h;
    s.curIdx = g.home;
    s.visit = g.visit;
    s.cmpKeys = g.found ? g.cmpKeys.slice(0, -1) : g.cmpKeys;
    s.found = g.found ? L.key : null;
    s.lastCmp = g.cmp;
    const maxC = deep.c;
    r.step({
      title: g.found ? `Get("${L.key}"): thấy sau ${g.cmp} lần so sánh` : `Get("${L.key}"): không có, tốn ${g.cmp} lần so sánh`,
      note: g.found ? (
        L.label === 'shallow' ? (
          <p>
            Băm "{L.key}" → {cmpWord} {g.home}, khoá đầu tiên ở đó khớp luôn: <b>{g.cmp}</b> lần so sánh. Không cần biết bảng có 12 hay 12 triệu
            khoá: đây là lý do tra hash table được gọi là O(1).
          </p>
        ) : (
          <p>
            {maxC <= 1 ? (
              <>Bảng đang rất đều: mọi khoá đều tra trúng sau 1 lần so sánh. "{L.key}" cũng vậy.</>
            ) : (
              <>
                Khoá "xa nhà" nhất: băm ra {cmpWord} {g.home}, {mode === 'chain' ? 'nằm ở vị trí ' + g.cmp + ' trong chuỗi' : 'phải dò ' + g.visit.length + ' ô'}
                , tốn <b>{g.cmp}</b> lần so sánh chuỗi.{' '}
                {kind === 'bad'
                  ? `Với hàm băm tồi, số này tăng thẳng theo số khoá: n khoá → n lần so sánh, tra cứu thành O(n), không khác gì quét mảng.`
                  : 'Vẫn là một hằng số nhỏ; trung bình trên mọi khoá còn thấp hơn.'}
              </>
            )}
          </p>
        )
      ) : (
        <>
          <p>
            "{L.key}" không có trong bảng. Băm ra {cmpWord} {g.home},{' '}
            {mode === 'chain'
              ? `so ${g.cmp} khoá trong chuỗi rồi hết chuỗi mới dám trả "không có".`
              : `dò ${g.visit.length} ô, so ${g.cmp} khoá, tới ô trống thứ nhất mới dám trả "không có" (khoá đó mà có thì đã nằm trước ô trống).`}
          </p>
          <p className="muted">
            Tra trượt thường đắt hơn tra trúng vì phải đi hết đường. Trong backend đây là trường hợp rất hay gặp: kiểm tra token đã thu hồi chưa,
            email đã đăng ký chưa, cache miss.
          </p>
        </>
      ),
      code: g.found ? `${F}:@get` : `${F}:@get,@miss`,
      log: g.found ? log.ok(`get("${L.key}") hit idx=${g.home} cmp=${g.cmp}`) : log.app(`get("${L.key}") miss idx=${g.home} cmp=${g.cmp}`),
    });
  }

  /* 7. Amortized */
  clearOp();
  s.cur = null;
  s.curH = null;
  s.curIdx = null;
  const total = s.costs.reduce((a, b) => a + b, 0);
  r.step({
    title: `Chi phí trung bình: ${dec1(total / count)} thao tác mỗi lần chèn`,
    note: (
      <>
        <p>
          {count} lần chèn tốn tổng <b>{total}</b> thao tác (đặt khoá + so sánh khi va chạm{grew ? ' + rehash' : ''}), trung bình{' '}
          <b>{dec1(total / count)}</b>/lần.{' '}
          {grew
            ? `Lần chèn thứ ${s.resizeAt + 1} là cột cao vọt do rehash, các lần khác gần như 1.`
            : 'Chưa có resize nên các cột đều thấp.'}
        </p>
        <p>
          Nhờ <b>gấp đôi</b> mỗi lần resize, tổng công rehash từ đầu luôn &lt; 2n (8 + 16 + 32 + … ≤ 2n), nên chia đều ra mỗi lần chèn chỉ còn hằng
          số: <b>O(1) amortized</b>. Nếu mỗi lần chỉ thêm 8 bucket, lần resize thứ k phải rehash ~8k khoá, tổng thành O(n²).
        </p>
        <p className="muted">
          Biết trước số khoá thì cấp sẵn: <code>make(map[string]*User, n)</code>, <code>new HashMap&lt;&gt;(n * 4 / 3 + 1)</code> (Java 19+:{' '}
          <code>HashMap.newHashMap(n)</code>), <code>new Dictionary&lt;,&gt;(n)</code>, <code>HashMap::with_capacity(n)</code>: không resize lần nào.
        </p>
      </>
    ),
    code: `${F}:@grow,@rehash`,
    log: log.app(`inserts=${count} total_ops=${total} amortized=${(total / count).toFixed(2)}`),
  });

  /* 8. Phân bố: tốt vs tồi */
  const myLongest = longest(s.table, s.cap, mode, kind);
  s.table2 = {
    title: `${count} khoá: tra xấu nhất`,
    head: ['hàm băm', 'so sánh', 'tra'],
    rows: [
      [kind === 'good' ? 'tốt ◀' : 'tốt', String(kind === 'good' ? myLongest : other.longest), 'O(1)'],
      [kind === 'bad' ? 'tồi ◀' : 'tồi', String(kind === 'bad' ? myLongest : other.longest), 'O(n)'],
    ],
    hl: [kind === 'good' ? 0 : 1],
  };
  const goodL = kind === 'good' ? myLongest : other.longest;
  const badL = kind === 'bad' ? myLongest : other.longest;
  r.step({
    title: `Hàm băm quyết định tất cả: xấu nhất ${goodL} vs ${badL} lần so sánh`,
    note: (
      <>
        <p>
          Cùng {count} khoá, cùng cách xử lý va chạm: hàm băm tốt cho trường hợp xấu nhất <b>{goodL}</b> lần so sánh, hàm cộng mã ký tự cho{' '}
          <b>{badL}</b>. {kind === 'good' ? 'Đổi Inputs sang "hàm băm tồi" để tự xem.' : 'Mọi khoá dồn vào một chỗ: bảng băm thành danh sách.'}
        </p>
        <p>
          Hash table chỉ O(1) <i>trung bình, khi hàm băm rải đều</i>. Xấu nhất vẫn là O(n). Thêm bucket, đổi load factor không giúp gì nếu mọi
          khoá cho cùng h.
        </p>
      </>
    ),
    code: HF,
    log: log.app(`worst lookup: good=${goodL} bad=${badL}`),
  });

  /* 9. HashDoS */
  r.step(
    {
      title: 'HashDoS: kẻ tấn công cố tình tạo va chạm',
      note: (
        <>
          <p>
            Nếu hàm băm cố định và công khai, kẻ xấu tính trước hàng chục nghìn khoá có cùng h (như 12 ID ở đây với hàm cộng). Gửi một request
            JSON/form có 50.000 khoá như vậy: server parse vào map, mỗi lần chèn so với cả chuỗi, tổng ~n²/2 ≈ 1,25 tỉ phép so sánh, một lõi CPU
            bận nhiều giây cho <b>một</b> request. Năm 2011 lỗi này đánh gục PHP, Java, Python, Ruby, ASP.NET cùng lúc.
          </p>
          <p>
            Cách chống: <b>hash có seed ngẫu nhiên</b> mỗi tiến trình hoặc mỗi map (Go: seed riêng cho từng map; Rust: SipHash-1-3 với{' '}
            <code>RandomState</code>; Python: SipHash, <code>PYTHONHASHSEED</code>; .NET: string hash Marvin ngẫu nhiên theo tiến trình). Java giữ{' '}
            <code>String.hashCode</code> cố định nên chọn cách khác: bucket dài ≥ 8 (khi bảng ≥ 64 ô) đổi thành <b>cây đỏ đen</b>, xấu nhất còn O(log
            n). Cộng thêm giới hạn số tham số mỗi request (PHP <code>max_input_vars</code>).
          </p>
        </>
      ),
      code: HF,
      log: log.warn('HashDoS: 50k colliding keys → ~1.25e9 comparisons per request'),
    },
    (st) => {
      st.table2 = null;
    },
  );

  /* 10. Xoá */
  let delKey = keys[0];
  let probeKey: string | null = null;
  if (mode === 'probe') {
    // tìm khoá bị đẩy xa nhà mà đường dò đi qua một ô có khoá khác
    for (let i = 0; i < s.cap; i++) {
      const b = s.table[i];
      if (!b.length) continue;
      const home = hashOf(b[0], kind) & (s.cap - 1);
      if (home !== i) {
        const blocker = s.table[home][0];
        if (blocker && (!probeKey || get(s.table, s.tomb, s.cap, b[0], mode, kind).cmp > get(s.table, s.tomb, s.cap, probeKey, mode, kind).cmp)) {
          probeKey = b[0];
          delKey = blocker;
        }
      }
    }
  } else {
    const longestB = s.table.reduce((a, b) => (b.length > a.length ? b : a), s.table[0]);
    if (longestB.length) delKey = longestB[0];
  }
  {
    const delIdx = s.table.findIndex((b) => b.includes(delKey));
    if (mode === 'chain') {
      s.table[delIdx] = s.table[delIdx].filter((x) => x !== delKey);
      s.size -= 1;
      s.visit = [delIdx];
      s.cmpKeys = [];
      s.found = null;
      s.cur = delKey;
      s.curH = hashOf(delKey, kind);
      s.curIdx = delIdx;
      r.step({
        title: `Delete("${delKey}"): gỡ node khỏi chuỗi`,
        note: (
          <>
            <p>
              Với chaining, xoá đơn giản: băm ra bucket {delIdx}, tìm node trong chuỗi rồi nối node trước với node sau. Các khoá khác không bị ảnh
              hưởng, tra cứu vẫn đúng.
            </p>
            <p className="muted">
              Cái giá của chaining nằm chỗ khác: mỗi node là một object riêng trên heap (con trỏ next, header), đi dọc chuỗi là nhảy lung tung trong
              RAM, dễ trượt cache. Vì vậy các map hiện đại (Go 1.24+, Rust, C++ absl) chuyển sang open addressing.
            </p>
          </>
        ),
        code: `${F}:@index,@walk`,
        log: log.app(`delete("${delKey}") idx=${delIdx} unlink`),
      });
    } else {
      s.table[delIdx] = [];
      s.tomb.push(delIdx);
      s.size -= 1;
      const pk = probeKey;
      const g = pk ? get(s.table, s.tomb, s.cap, pk, mode, kind) : null;
      s.cur = pk ?? delKey;
      s.curH = hashOf(s.cur, kind);
      s.curIdx = g ? g.home : delIdx;
      s.visit = g ? g.visit : [delIdx];
      s.cmpKeys = g ? g.cmpKeys.slice(0, -1) : [];
      s.found = g && g.found ? pk : null;
      r.step({
        title: `Delete("${delKey}"): để lại tombstone ở ô ${delIdx}`,
        note: (
          <>
            <p>
              Với probing, <b>không được</b> xoá trắng ô {delIdx}.{' '}
              {pk ? (
                <>
                  "{pk}" có nhà ở ô {delIdx} nhưng bị đẩy sang ô sau. Nếu ô {delIdx} trống, <code>Get("{pk}")</code> dừng ngay ở đó và trả sai
                  "không có".
                </>
              ) : (
                <>Nếu có khoá nào từng dò qua ô {delIdx} để tới chỗ của nó, ô trống sẽ làm Get dừng sớm và trả sai "không có".</>
              )}{' '}
              Vì thế ô được đánh dấu <b>tombstone</b>: Get đi tiếp qua nó, Put có thể tái dùng nó.
            </p>
            <p className="muted">
              Xoá nhiều thì tombstone chồng chất, tra trượt phải đi rất xa dù bảng gần rỗng: bảng phải định kỳ rehash để dọn. Đây là lý do cache
              có tỉ lệ xoá/hết hạn cao cần theo dõi chứ không chỉ nhìn số khoá.
            </p>
          </>
        ),
        code: `${F}:@get`,
        log: log.app(`delete("${delKey}") slot=${delIdx} → tombstone${pk ? `; get("${pk}") still found` : ''}`),
      });
    }
  }

  /* 11. Redis */
  clearOp();
  r.step(
    {
      title: 'Redis: cả keyspace là một hash table, rehash từ từ',
      note: (
        <>
          <p>
            Mỗi database Redis là một hash table khổng lồ (chaining, hàm băm SipHash có seed). Resize kiểu "dừng mọi thứ, chép 50 triệu khoá" sẽ
            treo server đơn luồng hàng giây. Redis giữ <b>hai bảng</b> cùng lúc và <b>rehash tiệm tiến</b>: mỗi lệnh đọc/ghi chuyển giúp vài bucket
            từ bảng cũ sang bảng mới, cộng thêm khoảng 1 ms mỗi chu kỳ cron khi rảnh. Trong lúc đó, tra cứu xem cả hai bảng.
          </p>
          <p className="muted">
            Go map (trước 1.24) cũng di chuyển dần như vậy khi ghi; Go 1.24+ chia map lớn thành nhiều bảng con tối đa 1024 ô, mỗi bảng con resize
            riêng, nên không có cú rehash nào quá to.
          </p>
        </>
      ),
      code: `${F}:@grow,@rehash`,
      log: log.os('redis: dict rehashing ht[0]→ht[1], 1 bucket per op + 1ms/cron'),
    },
    (st) => {
      st.cur = null;
      st.curH = null;
      st.curIdx = null;
    },
  );

  /* 12. Hash join & consistent hashing */
  r.step({
    title: 'Hash join trong DB, và vì sao cụm cache cần consistent hashing',
    note: (
      <>
        <p>
          <b>Hash join</b>: PostgreSQL dựng hash table từ bảng nhỏ (vd 10.000 user) trong <code>work_mem</code>, rồi quét bảng lớn (10 triệu đơn),
          mỗi dòng tra O(1): tổng O(n + m) thay vì O(n × m). <code>EXPLAIN ANALYZE</code> in ra <code>Hash Join</code>, <code>Buckets</code>,{' '}
          <code>Batches</code>; Batches &gt; 1 nghĩa là không vừa RAM, phải tràn ra đĩa.
        </p>
        <p>
          Resize vừa rồi cho thấy: đổi số bucket thì chỉ số của rất nhiều khoá đổi theo. Với 4 server cache chia khoá bằng <code>hash % 4</code>,
          thêm server thứ 5 làm ~80% khoá đổi chỗ: cache miss hàng loạt, DB sập. <a href="#/lesson/consistent-hashing">Consistent hashing</a> chỉ
          di chuyển ~1/5 số khoá.
        </p>
      </>
    ),
    code: `${F}:@index`,
    log: log.app('hash join: build(small) O(n) + probe(big) O(m)'),
  });

  /* 13. Tổng kết */
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Hash table = mảng + hàm băm. Băm khoá ra số, lấy bit thấp làm chỉ số, xử lý va chạm bằng chuỗi hoặc dò ô kế; giữ load factor dưới ngưỡng
          bằng cách gấp đôi rồi rehash. Kết quả: tra/chèn O(1) trung bình, O(1) amortized cho chèn, nhưng O(n) xấu nhất khi hàm băm tồi hoặc bị
          tấn công.
        </p>
        <p>
          Thử đổi <b>Inputs</b>: "hàm băm tồi" để thấy bảng thành danh sách; "linear probing" để thấy cụm khoá và tombstone; "Số khoá" từ 6 lên 7 để
          thấy cú resize.
        </p>
      </>
    ),
    code: `${F}:@get`,
    log: log.ok(`done: ${count} keys, cap=${s.cap}, worst lookup=${myLongest} cmp`),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const ROW_Y0 = 92;
const ROW_AREA = 430;
const BX = 252;
const NX = 296;
const NW = 46;
const NSTEP = 54;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const mode: Mode = inputs.mode === 'probe' ? 'probe' : 'chain';
  const kind: HashKind = inputs.hash === 'bad' ? 'bad' : 'good';
  const rowH = ROW_AREA / s.cap;
  const nh = Math.min(26, rowH - 6);
  const rowY = (i: number) => ROW_Y0 + i * rowH;
  const nodeY = (i: number) => rowY(i) + (rowH - nh) / 2;

  /** Vị trí từng khoá (pending hoặc trong bảng). */
  const pos: Record<string, { x: number; y: number; bucket: number; j: number }> = {};
  s.pending.forEach((k, j) => (pos[k] = { x: NX + j * NSTEP, y: 50, bucket: -1, j }));
  s.table.forEach((b, i) => b.forEach((k, j) => (pos[k] = { x: NX + j * NSTEP, y: nodeY(i), bucket: i, j })));
  const allKeys = KEYS.filter((k) => pos[k]);

  const lf = s.size / s.cap;
  const maxCost = Math.max(8, ...s.costs);
  const total = s.costs.reduce((a, b) => a + b, 0);
  const fs = s.cap > 8 ? 11 : 12;
  const maxLen = Math.max(0, ...s.table.map((b) => b.length));
  const placed = KEYS.filter((k) => pos[k] && pos[k].bucket >= 0);
  const showKeys = (mode === 'probe' || maxLen <= 3) && placed.length > 0;
  const keyRows = placed.map((k) => {
    const h = hashOf(k, kind);
    const g = get(s.table, s.tomb, s.cap, k, mode, kind);
    return [k, kind === 'good' ? hex(h) : String(h), String(h & (s.cap - 1)), String(pos[k].bucket), String(g.cmp)];
  });

  return (
    <Stage label="Hash table: băm, va chạm và resize">
      <Label x={20} y={30} size={18} weight={700}>
        {mode === 'chain' ? 'Chaining' : 'Linear probing'} · hàm băm {kind === 'good' ? 'tốt' : 'tồi'}
      </Label>
      <Label x={940} y={30} size={14} anchor="end" tone="muted">
        {s.cap} bucket · ngưỡng load factor 0,75
      </Label>

      {/* Hàm băm */}
      {s.table2 && (
        <Html x={20} y={48} w={220} h={142}>
          <MiniTable title={s.table2.title} head={s.table2.head} rows={s.table2.rows} highlight={s.table2.hl} tone="dns" />
        </Html>
      )}
      {!s.table2 && <Box x={20} y={48} w={220} h={142} title="Hàm băm" sub={kind === 'good' ? 'FNV-1a + trộn bit cao' : 'cộng mã ASCII'} tone="dns" active={s.cur != null} />}
      {s.cur != null && (
        <g>
          <Label x={32} y={106} size={12} mono>
            key = "{s.cur}"
          </Label>
          {s.curH != null && (
            <Label x={32} y={128} size={12} mono tone="dns">
              h = {kind === 'good' ? hex(s.curH) : s.curH}
            </Label>
          )}
          {s.curIdx != null && s.curH != null && (
            <Label x={32} y={150} size={12} mono tone="app">
              h & {s.cap - 1} = {s.curIdx}
            </Label>
          )}
          {kind === 'bad' && s.curH != null && (
            <Label x={32} y={172} size={11} mono tone="muted">
              {s.cur
                .split('')
                .map((c) => c.charCodeAt(0))
                .join('+')}
            </Label>
          )}
        </g>
      )}

      {/* Thống kê */}
      <Box x={20} y={202} w={220} h={130} title="Bảng" tone="app" />
      <Label x={32} y={258} size={13} mono>
        size {s.size} / cap {s.cap}
      </Label>
      <rect x={32} y={268} width={196} height={12} rx={4} style={{ fill: 'transparent', stroke: 'var(--line-2)' }} />
      <rect
        x={32}
        y={268}
        width={196 * Math.min(1, lf)}
        height={12}
        rx={4}
        className={`tone-${lf > 0.75 ? 'danger' : 'app'}`}
        style={{ fill: 'var(--tone)', opacity: 0.75, transition: 'width var(--dur)' }}
      />
      <line x1={32 + 196 * 0.75} x2={32 + 196 * 0.75} y1={263} y2={285} className="tone-danger" style={{ stroke: 'var(--tone)', strokeWidth: 2 }} />
      <Label x={32} y={300} size={12} tone={lf > 0.75 ? 'danger' : 'muted'}>
        load factor {dec1(lf)} (ngưỡng 0,75)
      </Label>
      <Label x={32} y={320} size={12} tone={s.lastCmp > 2 ? 'kernel' : 'muted'}>
        so sánh lần gần nhất: {s.lastCmp}
      </Label>

      {/* Chi phí chèn */}
      <Box x={20} y={344} w={220} h={178} title="Chi phí từng lần chèn" sub={s.costs.length ? `trung bình ${dec1(total / s.costs.length)}/lần` : 'chưa chèn'} tone="kernel" />
      <line x1={30} x2={230} y1={506} y2={506} style={{ stroke: 'var(--line-2)' }} />
      {s.costs.map((c, i) => {
        const h = (c / maxCost) * 100;
        const spike = i === s.resizeAt;
        return (
          <g key={i} className={`tone-${spike ? 'danger' : c > 1 ? 'kernel' : 'app'}`}>
            <rect x={34 + i * 16} y={506 - h} width={12} height={h} rx={2} style={{ fill: 'var(--tone)', opacity: 0.8 }} />
            {c > 1 && (
              <text x={40 + i * 16} y={502 - h} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--tone)' }}>
                {c}
              </text>
            )}
          </g>
        );
      })}

      {/* Mảng bucket */}
      {s.pending.length > 0 && (
        <Label x={BX} y={66} size={12} tone="muted">
          chờ
        </Label>
      )}
      {Array.from({ length: s.cap }).map((_, i) => {
        const vis = s.visit.includes(i);
        const home = s.curIdx === i;
        return (
          <g key={`b${s.cap}-${i}`}>
            {vis && (
              <rect
                x={BX - 4}
                y={rowY(i) + 1}
                width={mode === 'chain' ? NX - BX + 8 + Math.max(1, s.table[i].length) * NSTEP : 200}
                height={rowH - 2}
                rx={6}
                className={`tone-${home ? 'app' : 'kernel'}`}
                style={{ fill: 'var(--tone-bg)', stroke: 'none', opacity: 0.8 }}
              />
            )}
            <g className={`tone-${home ? 'app' : 'muted'}`}>
              <rect x={BX} y={nodeY(i)} width={34} height={nh} rx={4} style={{ fill: 'var(--bg)', stroke: 'var(--tone)', strokeWidth: home ? 2 : 1 }} />
              <text x={BX + 17} y={nodeY(i) + nh / 2 + 4} textAnchor="middle" fontSize={fs} className="mono" style={{ fill: 'var(--tone)' }}>
                {i}
              </text>
            </g>
            {mode === 'chain' && s.table[i].length > 0 && (
              <line x1={BX + 34} x2={NX} y1={nodeY(i) + nh / 2} y2={nodeY(i) + nh / 2} style={{ stroke: 'var(--line-2)' }} />
            )}
            {mode === 'chain' &&
              s.table[i].slice(1).map((_, j) => (
                <line
                  key={j}
                  x1={NX + j * NSTEP + NW}
                  x2={NX + (j + 1) * NSTEP}
                  y1={nodeY(i) + nh / 2}
                  y2={nodeY(i) + nh / 2}
                  style={{ stroke: 'var(--line-2)' }}
                />
              ))}
            {mode === 'probe' && s.tomb.includes(i) && (
              <g className="tone-muted">
                <rect x={NX} y={nodeY(i)} width={NW} height={nh} rx={5} style={{ fill: 'transparent', stroke: 'var(--tone)', strokeDasharray: '3 3' }} />
                <text x={NX + NW / 2} y={nodeY(i) + nh / 2 + 4} textAnchor="middle" fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
                  tomb
                </text>
              </g>
            )}
            {mode === 'probe' &&
              s.table[i].length > 0 &&
              (() => {
                const k = s.table[i][0];
                const hm = hashOf(k, kind) & (s.cap - 1);
                return hm !== i ? (
                  <text x={NX + NW + 8} y={nodeY(i) + nh / 2 + 4} fontSize={10} className="mono" style={{ fill: 'var(--muted)' }}>
                    nhà {hm}
                  </text>
                ) : null;
              })()}
          </g>
        );
      })}

      {showKeys && (
        <Html x={480} y={84} w={460} h={440}>
          <MiniTable
            title={`Các khoá trong bảng (${placed.length})`}
            head={['khoá', 'h', `h & ${s.cap - 1}`, mode === 'chain' ? 'bucket' : 'ô thật', 'tra: so sánh']}
            rows={keyRows}
            highlight={placed.map((k, i) => (k === s.cur || k === s.found ? i : -1)).filter((i) => i >= 0)}
            tone="app"
          />
        </Html>
      )}

      {allKeys.map((k) => {
        const p = pos[k];
        const isCur = s.cur === k;
        const isFound = s.found === k;
        const isCmp = s.cmpKeys.includes(k);
        const pend = p.bucket < 0;
        const t: Tone = isFound ? 'ok' : isCur && s.phase === 'insert' ? 'app' : isCmp ? 'kernel' : pend ? 'muted' : 'app';
        const h = pend ? 22 : nh;
        return (
          <Mover key={k} x={p.x} y={p.y}>
            <g className={`tone-${t}`}>
              <rect
                width={NW}
                height={h}
                rx={5}
                style={{
                  fill: pend ? 'transparent' : 'var(--tone-bg)',
                  stroke: 'var(--tone)',
                  strokeWidth: isCur || isFound || isCmp ? 2.4 : 1.2,
                  strokeDasharray: pend ? '3 3' : undefined,
                }}
              />
              <text x={NW / 2} y={h / 2 + 4} textAnchor="middle" fontSize={pend ? 11 : fs} className="mono" style={{ fill: 'var(--text)' }}>
                {k}
              </text>
            </g>
          </Mover>
        );
      })}

    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần hash table?</h2>
      <p>
        Backend tra cứu theo khoá liên tục: session theo token, user theo ID, giỏ hàng theo cart ID, đếm request theo IP để rate limit. Quét danh
        sách là O(n) (xem <a href="#/lesson/big-o">Big-O</a>); cây tìm kiếm là O(log n). Hash table cho O(1) trung bình: số bước tra gần như không
        đổi dù có 100 hay 100 triệu khoá. Nó có mặt ở khắp nơi: <code>map</code> của Go, <code>Map</code>/object của JS, <code>HashMap</code> của
        Java/Rust, <code>Dictionary</code> của C#, <code>dict</code> của Python, keyspace của Redis, hash join và hash index của PostgreSQL.
      </p>

      <h2>Cách hoạt động</h2>
      <ol>
        <li>
          <b>Băm</b>: hàm băm biến khoá (chuỗi, số, struct) thành số nguyên cố định 32/64-bit. Cùng khoá → cùng số; khác khoá → số "trông như ngẫu
          nhiên".
        </li>
        <li>
          <b>Chỉ số</b>: <code>h mod capacity</code>. Capacity lũy thừa của 2 thì dùng <code>h &amp; (cap − 1)</code>, nhưng phải trộn bit cao xuống
          trước.
        </li>
        <li>
          <b>Va chạm</b> là chắc chắn xảy ra. <i>Chaining</i>: mỗi bucket là một danh sách. <i>Open addressing</i>: mọi khoá nằm ngay trong mảng,
          đụng thì dò ô khác (linear probing: ô kế tiếp).
        </li>
        <li>
          <b>Resize</b>: load factor vượt ngưỡng thì cấp mảng gấp đôi và rehash mọi khoá. Một lần chèn đắt O(n), nhưng trung bình mỗi lần vẫn O(1)
          (amortized).
        </li>
      </ol>

      <h2>So sánh</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>Chaining</th>
            <th>Open addressing</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Va chạm</td>
            <td>nối vào chuỗi của bucket</td>
            <td>dò ô khác trong cùng mảng</td>
          </tr>
          <tr>
            <td>Load factor thường dùng</td>
            <td>0,75 (Java), 1 (Redis, .NET)</td>
            <td>2/3 (Python), 7/8 (Swiss table: Go 1.24+, Rust)</td>
          </tr>
          <tr>
            <td>Bộ nhớ, cache</td>
            <td>mỗi node một object, nhiều con trỏ, nhảy lung tung trong RAM</td>
            <td>liền mạch, thân thiện cache CPU</td>
          </tr>
          <tr>
            <td>Xoá</td>
            <td>gỡ node, đơn giản</td>
            <td>cần tombstone hoặc dịch khoá lùi lại</td>
          </tr>
          <tr>
            <td>Khi bị dồn va chạm</td>
            <td>chuỗi dài (Java: chuyển thành cây khi ≥ 8)</td>
            <td>cụm dài, ảnh hưởng cả khoá hàng xóm</td>
          </tr>
        </tbody>
      </table>

      <h2>Lỗi hay gặp & hiểu nhầm</h2>
      <ul>
        <li>
          <b>"Hash map luôn O(1)".</b> Đó là trung bình với hàm băm tốt. Hàm băm tồi hoặc input bị cố ý tạo va chạm (HashDoS) đưa về O(n) mỗi thao
          tác, O(n²) cho cả lô.
        </li>
        <li>
          <b>Tự viết hashCode/GetHashCode tồi.</b> Trả về hằng số, chỉ băm một trường ít giá trị (vd <code>status</code>), hoặc không nhất quán với{' '}
          <code>equals</code>: hai object bằng nhau phải có cùng hash, không thì tra không thấy.
        </li>
        <li>
          <b>Dùng object có thể đổi làm khoá.</b> Sửa trường tham gia hash sau khi đã put: khoá vẫn nằm ở bucket cũ, get theo hash mới không tìm thấy.
        </li>
        <li>
          <b>Dựa vào thứ tự duyệt.</b> Thứ tự phụ thuộc hash và capacity; Go còn cố tình xáo ngẫu nhiên mỗi lần duyệt. Cần thứ tự thì sắp xếp hoặc
          dùng <code>LinkedHashMap</code>/cây.
        </li>
        <li>
          <b>Map dùng chung giữa nhiều thread không khoá.</b> Resize giữa chừng làm hỏng cấu trúc (Go panic "concurrent map writes"; HashMap Java 7
          từng tạo vòng lặp vô tận). Dùng <code>sync.Map</code>/mutex, <code>ConcurrentHashMap</code>, <code>ConcurrentDictionary</code>.
        </li>
        <li>
          <b>Nhầm hash table với consistent hashing.</b> Hash table chia khoá vào bucket trong một tiến trình; khi số bucket đổi thì rehash toàn bộ.
          Consistent hashing chia khoá cho nhiều <i>máy</i> sao cho thêm/bớt máy chỉ di chuyển ~1/N khoá.
        </li>
      </ul>

      <h2>Liên hệ thực tế</h2>
      <ul>
        <li>
          <b>Redis</b>: mỗi database là một dict chaining, rehash tiệm tiến hai bảng; <code>INFO keyspace</code>, <code>DEBUG HTSTATS 0</code> cho
          xem kích thước bảng và độ dài chuỗi. Xem <a href="#/lesson/redis-cache">Redis cache</a>.
        </li>
        <li>
          <b>PostgreSQL</b>: <code>Hash Join</code>, <code>HashAggregate</code> cho <code>GROUP BY</code>, hash index. <code>EXPLAIN (ANALYZE)</code>{' '}
          in <code>Buckets: 16384 Batches: 1 Memory Usage: …</code>. Xem <a href="#/lesson/join-algorithms">thuật toán join</a>.
        </li>
        <li>
          <b>Phân tán</b>: chia khoá cho nhiều node bằng <a href="#/lesson/consistent-hashing">consistent hashing</a>, không phải <code>hash % N</code>.
        </li>
        <li>
          <b>Xác suất</b>: Bloom filter và HyperLogLog cũng dựa trên hàm băm, đổi độ chính xác lấy bộ nhớ: <a href="#/lesson/bloom-hll">Bloom & HLL</a>.
        </li>
      </ul>
      <pre>
        <code>{`# Redis: kích thước bảng băm của db 0
redis-cli DEBUG HTSTATS 0
# PostgreSQL: xem hash join dùng bao nhiêu bucket, có tràn đĩa không
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM orders o JOIN users u ON u.id = o.user_id;
# Go: cấp sẵn capacity, tránh resize
users := make(map[string]*User, len(rows))
# Java: tạo HashMap đủ chỗ cho n phần tử (Java 19+)
var users = HashMap.<String, User>newHashMap(rows.size());`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'hash-table',
  section: 'dsa',
  order: 802,
  level: 'Fresher',
  title: 'Hash table: hàm băm, va chạm & resize',
  short: 'Hash table',
  summary:
    'Bên trong map/dict/HashMap: băm khoá ra chỉ số bucket, xử lý va chạm bằng chaining hoặc probing, resize khi đầy, và vì sao tra cứu O(1) có lúc thành O(n).',
  code: [
    { name: 'hash', lang: 'go', source: '', variants: HASH, caption: 'Hàm băm tốt (FNV-1a) và tồi (cộng mã ký tự), khoá → chỉ số' },
    { name: 'chain', lang: 'go', source: '', variants: CHAIN, caption: 'Hash table chaining: put, get, resize' },
    { name: 'probe', lang: 'go', source: '', variants: PROBE, caption: 'Hash table open addressing, linear probing: put, get, resize' },
  ],
  inputs: [
    {
      key: 'mode',
      label: 'Xử lý va chạm',
      type: 'select',
      options: [
        { value: 'chain', label: 'Chaining: chuỗi trong bucket' },
        { value: 'probe', label: 'Linear probing: dò ô kế tiếp' },
      ],
    },
    {
      key: 'hash',
      label: 'Hàm băm',
      type: 'select',
      options: [
        { value: 'good', label: 'Tốt: FNV-1a' },
        { value: 'bad', label: 'Tồi: cộng mã ký tự' },
      ],
    },
    { key: 'count', label: 'Số khoá chèn (≥ 7 thì resize)', type: 'range', min: 4, max: 12 },
  ],
  defaults: { mode: 'chain', hash: 'good', count: 9 },
  build,
  View,
  Explain,
  legend: [
    { tone: 'dns', label: 'Hàm băm' },
    { tone: 'app', label: 'Khoá / bucket đang xét' },
    { tone: 'kernel', label: 'Khoá phải so sánh (va chạm)' },
    { tone: 'ok', label: 'Tìm thấy' },
    { tone: 'danger', label: 'Vượt ngưỡng / resize' },
  ],
};

export default lesson;
