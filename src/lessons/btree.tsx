import type { CodeFile, Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Html, Label, Mover, Pill, Slots, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

interface BNode {
  id: string;
  leaf: boolean;
  keys: number[];
  children: string[];
  next: string | null;
}

type Phase = 'insert' | 'built' | 'lookup' | 'range' | 'done';

interface S {
  nodes: Record<string, BNode>;
  root: string;
  /** Số khóa đã chèn xong (theo thứ tự trong dãy). */
  done: number;
  /** Chỉ số khóa đang chèn. */
  cur: number | null;
  path: string[];
  /** Node đang tràn. */
  hot: string | null;
  /** Node vừa được tạo do tách. */
  fresh: string[];
  token: { text: string; at: string; tone: Tone } | null;
  /** Khóa được tô sáng trong từng node (kết quả tìm kiếm). */
  hl: Record<string, number[]>;
  scan: string[];
  reads: number;
  phase: Phase;
  trail: string[];
  result: string;
}

interface Preset {
  keys: number[];
  find: number;
  range: [number, number];
}

const PRESETS: Record<string, Preset> = {
  shuffled: { keys: [50, 20, 80, 10, 30, 60, 90, 40, 70], find: 40, range: [35, 75] },
  ascending: { keys: [10, 20, 30, 40, 50, 60, 70, 80], find: 60, range: [25, 55] },
  random: { keys: [27, 4, 63, 15, 48, 9, 36, 71, 52], find: 36, range: [10, 50] },
};

const BTREE: CodeFile['variants'] = {
  go: {
    file: 'btree.go',
    source: `// btree.go: B+ tree rút gọn: chèn, tìm, quét khoảng
const (
	Order   = 3         // tối đa Order con / node «order»
	MaxKeys = Order - 1 // tối đa 2 khóa / node «order»
)

// upperBound(keys, k) = số khóa <= k (bisect_right), cũng là chỉ số con để đi xuống
func (t *Tree) Insert(key int) {
	var path []*Node
	node := t.root
	for !node.Leaf { // 1. đi xuống tới leaf «descend»
		path = append(path, node) «descend»
		node = node.Children[upperBound(node.Keys, key)] «descend»
	} «descend»
	node.Keys = slices.Insert(node.Keys, upperBound(node.Keys, key), key) // 2. chèn giữ thứ tự «insort»
	if len(node.Keys) <= MaxKeys { «fits»
		return // còn chỗ: xong «fits»
	} «fits»
	// 3. leaf tràn: tách đôi, COPY khóa đầu bên phải lên cha «split-leaf»
	right := node.SplitHalf() «split-leaf»
	right.Next, node.Next = node.Next, right «split-leaf»
	sep, left := right.Keys[0], node «split-leaf»
	for { // 4. lan ngược lên cha «up»
		if len(path) == 0 { // tách tới gốc → gốc mới «new-root»
			t.root = &Node{Keys: []int{sep}, Children: []*Node{left, right}} «new-root»
			return «new-root»
		} «new-root»
		parent := path[len(path)-1] «parent-add»
		path = path[:len(path)-1] «parent-add»
		parent.Add(sep, right) // thêm khóa + con trỏ mới «parent-add»
		if len(parent.Keys) <= MaxKeys {
			return
		}
		// node trong tràn: khóa giữa được ĐẨY lên (không giữ lại) «push-up»
		left, sep, right = parent.SplitPushUp() «push-up»
	}
}

func (t *Tree) Search(key int) bool {
	node := t.root
	for !node.Leaf { // mỗi node = 1 trang đĩa «search-descend»
		node = node.Children[upperBound(node.Keys, key)] «search-descend»
	} «search-descend»
	_, found := slices.BinarySearch(node.Keys, key) «search-hit»
	return found «search-hit»
}

func (t *Tree) RangeScan(lo, hi int, emit func(int)) {
	node := t.findLeaf(lo) // đi xuống như Search «find-leaf»
	for node != nil { «scan-leaf»
		for _, k := range node.Keys { «scan-leaf»
			if k > hi { «stop»
				return // vượt hi: dừng «stop»
			} «stop»
			if k >= lo { «scan-leaf»
				emit(k) «scan-leaf»
			} «scan-leaf»
		} «scan-leaf»
		node = node.Next // đi ngang sang leaf kế «scan-leaf»
	} «scan-leaf»
}
`,
  },
  node: {
    file: 'btree.ts',
    source: `// btree.ts: B+ tree rút gọn: chèn, tìm, quét khoảng
const ORDER = 3; // tối đa ORDER con / node «order»
const MAX_KEYS = ORDER - 1; // tối đa 2 khóa / node «order»

// upperBound(keys, k) = số khóa <= k (bisect_right), cũng là chỉ số con để đi xuống
function insert(tree: Tree, key: number) {
  const path: Node[] = [];
  let node = tree.root;
  while (!node.isLeaf) { // 1. đi xuống tới leaf «descend»
    path.push(node); «descend»
    node = node.children[upperBound(node.keys, key)]; «descend»
  } «descend»
  node.keys.splice(upperBound(node.keys, key), 0, key); // 2. chèn giữ thứ tự «insort»
  if (node.keys.length <= MAX_KEYS) return; // còn chỗ: xong «fits»
  // 3. leaf tràn: tách đôi, COPY khóa đầu bên phải lên cha «split-leaf»
  let right = node.splitHalf(); «split-leaf»
  [right.next, node.next] = [node.next, right]; «split-leaf»
  let sep = right.keys[0], left = node; «split-leaf»
  for (;;) { // 4. lan ngược lên cha «up»
    const parent = path.pop(); «parent-add»
    if (!parent) { // tách tới gốc → gốc mới «new-root»
      tree.root = new Internal([sep], [left, right]); «new-root»
      return; «new-root»
    } «new-root»
    parent.add(sep, right); // thêm khóa + con trỏ mới «parent-add»
    if (parent.keys.length <= MAX_KEYS) return;
    // node trong tràn: khóa giữa được ĐẨY lên (không giữ lại) «push-up»
    [left, sep, right] = parent.splitPushUp(); «push-up»
  }
}

function search(tree: Tree, key: number): boolean {
  let node = tree.root;
  while (!node.isLeaf) // mỗi node = 1 trang đĩa «search-descend»
    node = node.children[upperBound(node.keys, key)]; «search-descend»
  return node.keys.includes(key); «search-hit»
}

function* rangeScan(tree: Tree, lo: number, hi: number) {
  let node: Leaf | null = findLeaf(tree, lo); // đi xuống như search «find-leaf»
  while (node) { «scan-leaf»
    for (const k of node.keys) { «scan-leaf»
      if (k > hi) return; // vượt hi: dừng «stop»
      if (k >= lo) yield k; «scan-leaf»
    } «scan-leaf»
    node = node.next; // đi ngang sang leaf kế «scan-leaf»
  } «scan-leaf»
}
`,
  },
  java: {
    file: 'BPlusTree.java',
    source: `// BPlusTree.java: B+ tree rút gọn: chèn, tìm, quét khoảng
static final int ORDER = 3; // tối đa ORDER con / node «order»
static final int MAX_KEYS = ORDER - 1; // tối đa 2 khóa / node «order»

// upperBound(keys, k) = số khóa <= k (bisect_right), cũng là chỉ số con để đi xuống
void insert(int key) {
  Deque<Node> path = new ArrayDeque<>();
  Node node = root;
  while (!node.isLeaf()) { // 1. đi xuống tới leaf «descend»
    path.push(node); «descend»
    node = node.children.get(upperBound(node.keys, key)); «descend»
  } «descend»
  node.keys.add(upperBound(node.keys, key), key); // 2. chèn giữ thứ tự «insort»
  if (node.keys.size() <= MAX_KEYS) return; // còn chỗ: xong «fits»
  // 3. leaf tràn: tách đôi, COPY khóa đầu bên phải lên cha «split-leaf»
  Node right = node.splitHalf(); «split-leaf»
  right.next = node.next; node.next = right; «split-leaf»
  int sep = right.keys.get(0); Node left = node; «split-leaf»
  while (true) { // 4. lan ngược lên cha «up»
    if (path.isEmpty()) { // tách tới gốc → gốc mới «new-root»
      root = new Internal(sep, left, right); «new-root»
      return; «new-root»
    } «new-root»
    Node parent = path.pop(); «parent-add»
    parent.add(sep, right); // thêm khóa + con trỏ mới «parent-add»
    if (parent.keys.size() <= MAX_KEYS) return;
    // node trong tràn: khóa giữa được ĐẨY lên (không giữ lại) «push-up»
    Split s = parent.splitPushUp(); «push-up»
    left = s.left(); sep = s.sep(); right = s.right(); «push-up»
  }
}

boolean search(int key) {
  Node node = root;
  while (!node.isLeaf()) // mỗi node = 1 trang đĩa «search-descend»
    node = node.children.get(upperBound(node.keys, key)); «search-descend»
  return Collections.binarySearch(node.keys, key) >= 0; «search-hit»
}

void rangeScan(int lo, int hi, IntConsumer emit) {
  Node node = findLeaf(lo); // đi xuống như search «find-leaf»
  while (node != null) { «scan-leaf»
    for (int k : node.keys) { «scan-leaf»
      if (k > hi) return; // vượt hi: dừng «stop»
      if (k >= lo) emit.accept(k); «scan-leaf»
    } «scan-leaf»
    node = node.next; // đi ngang sang leaf kế «scan-leaf»
  } «scan-leaf»
}
`,
  },
  csharp: {
    file: 'BPlusTree.cs',
    source: `// BPlusTree.cs: B+ tree rút gọn: chèn, tìm, quét khoảng
const int Order = 3; // tối đa Order con / node «order»
const int MaxKeys = Order - 1; // tối đa 2 khóa / node «order»

// UpperBound(keys, k) = số khóa <= k (bisect_right), cũng là chỉ số con để đi xuống
void Insert(int key) {
    var path = new Stack<Node>();
    var node = root;
    while (!node.IsLeaf) { // 1. đi xuống tới leaf «descend»
        path.Push(node); «descend»
        node = node.Children[UpperBound(node.Keys, key)]; «descend»
    } «descend»
    node.Keys.Insert(UpperBound(node.Keys, key), key); // 2. chèn giữ thứ tự «insort»
    if (node.Keys.Count <= MaxKeys) return; // còn chỗ: xong «fits»
    // 3. leaf tràn: tách đôi, COPY khóa đầu bên phải lên cha «split-leaf»
    var right = node.SplitHalf(); «split-leaf»
    (right.Next, node.Next) = (node.Next, right); «split-leaf»
    var (sep, left) = (right.Keys[0], node); «split-leaf»
    while (true) { // 4. lan ngược lên cha «up»
        if (!path.TryPop(out var parent)) { // tách tới gốc → gốc mới «new-root»
            root = new Internal([sep], [left, right]); «new-root»
            return; «new-root»
        } «new-root»
        parent.Add(sep, right); // thêm khóa + con trỏ mới «parent-add»
        if (parent.Keys.Count <= MaxKeys) return;
        // node trong tràn: khóa giữa được ĐẨY lên (không giữ lại) «push-up»
        (left, sep, right) = parent.SplitPushUp(); «push-up»
    }
}

bool Search(int key) {
    var node = root;
    while (!node.IsLeaf) // mỗi node = 1 trang đĩa «search-descend»
        node = node.Children[UpperBound(node.Keys, key)]; «search-descend»
    return node.Keys.BinarySearch(key) >= 0; «search-hit»
}

IEnumerable<int> RangeScan(int lo, int hi) {
    var node = FindLeaf(lo); // đi xuống như Search «find-leaf»
    while (node != null) { «scan-leaf»
        foreach (var k in node.Keys) { «scan-leaf»
            if (k > hi) yield break; // vượt hi: dừng «stop»
            if (k >= lo) yield return k; «scan-leaf»
        } «scan-leaf»
        node = node.Next; // đi ngang sang leaf kế «scan-leaf»
    } «scan-leaf»
}
`,
  },
  rust: {
    file: 'btree.rs',
    source: `// btree.rs: B+ tree rút gọn: chèn, tìm, quét khoảng (node nằm trong arena, trỏ bằng id)
const ORDER: usize = 3; // tối đa ORDER con / node «order»
const MAX_KEYS: usize = ORDER - 1; // tối đa 2 khóa / node «order»

impl Tree {
    fn insert(&mut self, key: i64) {
        let (mut path, mut node) = (Vec::new(), self.root);
        while !self[node].is_leaf { // 1. đi xuống tới leaf «descend»
            path.push(node); «descend»
            let i = self[node].keys.partition_point(|&k| k <= key); // bisect_right «descend»
            node = self[node].children[i]; «descend»
        } «descend»
        let keys = &mut self[node].keys; «insort»
        keys.insert(keys.partition_point(|&k| k <= key), key); // 2. chèn giữ thứ tự «insort»
        if self[node].keys.len() <= MAX_KEYS { «fits»
            return; // còn chỗ: xong «fits»
        } «fits»
        // 3. leaf tràn: tách đôi, COPY khóa đầu bên phải lên cha «split-leaf»
        let mut right = self.split_half(node); «split-leaf»
        self[right].next = self[node].next.replace(right); // node → right → next cũ «split-leaf»
        let (mut sep, mut left) = (self[right].keys[0], node); «split-leaf»
        loop { // 4. lan ngược lên cha «up»
            let Some(parent) = path.pop() else { // tách tới gốc → gốc mới «new-root»
                self.root = self.new_internal(vec![sep], vec![left, right]); «new-root»
                return; «new-root»
            }; «new-root»
            self.add(parent, sep, right); // thêm khóa + con trỏ mới «parent-add»
            if self[parent].keys.len() <= MAX_KEYS {
                return;
            }
            // node trong tràn: khóa giữa được ĐẨY lên (không giữ lại) «push-up»
            (left, sep, right) = self.split_push_up(parent); «push-up»
        }
    }

    fn search(&self, key: i64) -> bool {
        let mut node = self.root;
        while !self[node].is_leaf { // mỗi node = 1 trang đĩa «search-descend»
            node = self[node].children[self[node].keys.partition_point(|&k| k <= key)]; «search-descend»
        } «search-descend»
        self[node].keys.binary_search(&key).is_ok() «search-hit»
    }

    fn range_scan(&self, lo: i64, hi: i64, mut emit: impl FnMut(i64)) {
        let mut node = Some(self.find_leaf(lo)); // đi xuống như search «find-leaf»
        while let Some(id) = node { «scan-leaf»
            for &k in &self[id].keys { «scan-leaf»
                if k > hi { «stop»
                    return; // vượt hi: dừng «stop»
                } «stop»
                if k >= lo { emit(k); } «scan-leaf»
            } «scan-leaf»
            node = self[id].next; // đi ngang sang leaf kế «scan-leaf»
        } «scan-leaf»
    }
}
`,
  },
};

function route(keys: number[], k: number, ci: number): string {
  const lo = ci > 0 ? keys[ci - 1] : null;
  const hi = ci < keys.length ? keys[ci] : null;
  const cond = lo !== null && hi !== null ? `${lo} ≤ ${k} < ${hi}` : lo !== null ? `${k} ≥ ${lo}` : `${k} < ${hi}`;
  return `[${keys.join('|')}]: ${cond} → con #${ci + 1}`;
}

function leafOrder(s: S): string[] {
  const out: string[] = [];
  const walk = (id: string) => {
    const n = s.nodes[id];
    if (n.leaf) out.push(id);
    else n.children.forEach(walk);
  };
  walk(s.root);
  return out;
}

function height(s: S): number {
  let h = 1;
  let n = s.nodes[s.root];
  while (!n.leaf) {
    h++;
    n = s.nodes[n.children[0]];
  }
  return h;
}

function build(inputs: Record<string, unknown>) {
  const order = Number(inputs.order ?? 3) === 4 ? 4 : 3;
  const MAX = order - 1;
  const presetKey = String(inputs.keys ?? 'shuffled');
  const preset = PRESETS[presetKey] ?? PRESETS.shuffled;
  const seq = preset.keys;
  let counter = 1;
  const newId = () => `n${++counter}`;

  const r = recorder<S>({
    nodes: { n1: { id: 'n1', leaf: true, keys: [], children: [], next: null } },
    root: 'n1',
    done: 0,
    cur: null,
    path: [],
    hot: null,
    fresh: [],
    token: null,
    hl: {},
    scan: [],
    reads: 0,
    phase: 'insert',
    trail: [],
    result: '',
  });
  const s = r.state;

  r.step({
    title: `Cây rỗng: order ${order}, mỗi node tối đa ${MAX} khóa`,
    note: (
      <>
        <p>
          B+ tree lưu khóa <b>đã sắp xếp</b> trong các node. Mỗi node tương ứng với <b>một trang đĩa</b> (vd 8 KB), nên điều quan
          trọng nhất là <i>đọc ít node nhất</i> cho mỗi lần tra cứu. Ở đây ta cho mỗi node chỉ chứa {MAX} khóa để thấy cây tách và
          mọc cao; trang thật chứa vài trăm khóa.
        </p>
        <p>
          Hai loại node: <b>node trong</b> (internal) chỉ chứa khóa phân cách để chỉ đường; <b>leaf</b> chứa toàn bộ khóa (và con trỏ
          tới hàng dữ liệu), được nối với nhau thành danh sách liên kết. Bắt đầu chèn {seq.length} khóa: {seq.join(', ')}.
        </p>
      </>
    ),
    code: 'btree:@order',
    log: log.app(`order=${order}, MAX_KEYS=${MAX}, keys=[${seq.join(',')}]`),
  });

  for (let i = 0; i < seq.length; i++) {
    const k = seq[i];
    s.cur = i;
    s.hot = null;
    s.fresh = [];
    s.hl = {};
    const path: string[] = [];
    const trail: string[] = [];
    let node = s.nodes[s.root];
    while (!node.leaf) {
      path.push(node.id);
      const ci = node.keys.filter((x) => x <= k).length;
      trail.push(route(node.keys, k, ci));
      node = s.nodes[node.children[ci]];
    }
    const leaf = node;
    leaf.keys.push(k);
    leaf.keys.sort((a, b) => a - b);
    s.path = [...path, leaf.id];
    s.token = { text: `+${k}`, at: leaf.id, tone: 'dns' };
    trail.push(`leaf → [${leaf.keys.join('|')}]`);
    s.trail = trail;
    const overflow = leaf.keys.length > MAX;
    if (overflow) s.hot = leaf.id;

    r.step({
      title: overflow ? `Chèn ${k}: leaf tràn (${leaf.keys.length}/${MAX} khóa)` : `Chèn ${k}`,
      note: (
        <>
          {path.length > 0 ? (
            <p>
              Đi từ gốc xuống: ở mỗi node trong, so {k} với các khóa phân cách để chọn nhánh (đi phải khi {k} ≥ khóa). Mất{' '}
              <b>{path.length + 1}</b> lần đọc trang để tới leaf.
            </p>
          ) : (
            <p>Cây mới có một node, vừa là gốc vừa là leaf, nên chèn thẳng vào đó.</p>
          )}
          {overflow ? (
            <p>
              Chèn {k} giữ thứ tự thì leaf có {leaf.keys.length} khóa, vượt giới hạn {MAX}. Một trang đĩa không chứa nổi nữa, nên leaf
              phải <b>tách đôi</b>.
            </p>
          ) : (
            <p>
              Leaf còn chỗ: chỉ cần chèn {k} vào đúng vị trí để các khóa vẫn tăng dần. Không node nào khác phải sửa, nên phần lớn các
              lần chèn rẻ như vậy.
            </p>
          )}
        </>
      ),
      code: overflow ? 'btree:@descend,@insort' : 'btree:@insort,@fits',
      log: overflow ? log.warn(`insert ${k}: leaf tràn → split`) : log.app(`insert ${k} → leaf [${leaf.keys.join(',')}]`),
    });

    if (overflow) {
      // tách leaf
      const n = leaf.keys.length;
      const mid = Math.ceil(n / 2);
      const right: BNode = { id: newId(), leaf: true, keys: leaf.keys.slice(mid), children: [], next: leaf.next };
      leaf.keys = leaf.keys.slice(0, mid);
      leaf.next = right.id;
      s.nodes[right.id] = right;
      let sep = right.keys[0];
      let leftId = leaf.id;
      let rightId = right.id;
      let isLeafSplit = true;
      const parents = [...path];
      s.trail = [];

      for (let guard = 0; guard < 10; guard++) {
        const leftN = s.nodes[leftId];
        const rightN = s.nodes[rightId];
        const halves = `[${leftN.keys.join('|')}] và [${rightN.keys.join('|')}]`;
        const how = isLeafSplit ? (
          <p>
            Leaf tách thành {halves}. Khóa đầu tiên của nửa phải, <b>{sep}</b>, được <b>copy</b> lên cha làm khóa phân cách: nó vẫn
            nằm ở leaf vì mọi khóa thật phải có mặt ở tầng leaf. Con trỏ <code>next</code> được nối lại để các leaf vẫn thành một chuỗi
            tăng dần.
          </p>
        ) : (
          <p>
            Node trong tách thành {halves}. Khóa giữa <b>{sep}</b> được <b>đẩy</b> hẳn lên trên (không giữ lại ở node nào bên dưới), vì
            node trong chỉ cần khóa để chỉ đường, không cần lưu lại mọi khóa.
          </p>
        );
        s.fresh = [rightId];
        s.hot = null;
        s.token = null;

        if (parents.length === 0) {
          const root: BNode = { id: newId(), leaf: false, keys: [sep], children: [leftId, rightId], next: null };
          s.nodes[root.id] = root;
          s.root = root.id;
          s.fresh = [rightId, root.id];
          s.path = [root.id];
          s.trail = [`tách → ${halves}`, `gốc mới [${sep}]`];
          r.step({
            title: `Tách ${isLeafSplit ? 'leaf' : 'node trong'}, tạo gốc mới [${sep}]`,
            note: (
              <>
                {how}
                <p>
                  Node vừa tách chính là gốc nên không có cha để nhận khóa {sep}. Cây tạo <b>gốc mới</b> và cao thêm một tầng. Đây là
                  cách duy nhất B+ tree mọc cao: <i>từ dưới lên ở gốc</i>, nhờ vậy mọi leaf luôn cùng độ sâu (cây luôn cân bằng).
                </p>
              </>
            ),
            code: 'btree:@new-root',
            log: log.os(`split → new root [${sep}], height=${height(s)}`),
          });
          break;
        }

        const parent = s.nodes[parents.pop()!];
        const idx = parent.children.indexOf(leftId);
        parent.keys.splice(idx, 0, sep);
        parent.children.splice(idx + 1, 0, rightId);
        const pOverflow = parent.keys.length > MAX;
        s.path = [parent.id];
        s.hot = pOverflow ? parent.id : null;
        s.trail = [`tách → ${halves}`, `cha nhận ${sep} → [${parent.keys.join('|')}]`];
        r.step({
          title: pOverflow
            ? `Tách ${isLeafSplit ? 'leaf' : 'node trong'}, cha nhận ${sep} và tràn tiếp`
            : `Tách ${isLeafSplit ? 'leaf' : 'node trong'}, cha nhận khóa ${sep}`,
          note: (
            <>
              {how}
              {pOverflow ? (
                <p>
                  Cha giờ có {parent.keys.length} khóa, vượt {MAX}. Việc tách <b>lan ngược lên</b> một tầng nữa.
                </p>
              ) : (
                <p>
                  Cha còn chỗ nên chỉ thêm khóa {sep} và một con trỏ mới. Xong. Chỉ có các node trên đường đi bị sửa, số trang phải ghi
                  tỉ lệ với chiều cao cây.
                </p>
              )}
            </>
          ),
          code: isLeafSplit
            ? 'btree:@split-leaf,@up,@parent-add'
            : 'btree:@push-up',
          log: pOverflow ? log.warn(`parent [${parent.keys.join(',')}] tràn → split`) : log.os(`split ok, parent=[${parent.keys.join(',')}]`),
        });
        if (!pOverflow) break;

        // tách node trong
        const m = Math.floor(parent.keys.length / 2);
        const up = parent.keys[m];
        const rnode: BNode = {
          id: newId(),
          leaf: false,
          keys: parent.keys.slice(m + 1),
          children: parent.children.slice(m + 1),
          next: null,
        };
        parent.keys = parent.keys.slice(0, m);
        parent.children = parent.children.slice(0, m + 1);
        s.nodes[rnode.id] = rnode;
        sep = up;
        leftId = parent.id;
        rightId = rnode.id;
        isLeafSplit = false;
      }
    }
    s.done = i + 1;
  }

  s.cur = null;
  s.hot = null;
  s.fresh = [];
  s.token = null;
  s.path = [];
  s.phase = 'built';
  const leaves = leafOrder(s);
  const h = height(s);
  s.trail = [`chiều cao: ${h}`, `số leaf: ${leaves.length}`, `số node: ${Object.keys(s.nodes).length}`];
  r.step({
    title: `Chèn xong: cây cao ${h} tầng, ${leaves.length} leaf`,
    note: (
      <>
        <p>
          Mọi leaf nằm cùng một tầng và nối với nhau theo thứ tự tăng dần (mũi tên ngang). Nhờ luôn tách từ dưới lên, cây{' '}
          <b>tự cân bằng</b>: không có nhánh nào dài hơn nhánh nào.
        </p>
        <p>
          Với trang thật chứa ~300 khóa, cây 3 tầng đã chứa được 300³ ≈ 27 triệu khóa. Tầng gốc và tầng giữa thường nằm sẵn trong
          buffer pool (RAM), nên một lần tra cứu thường chỉ tốn 1 lần đọc đĩa thật.
        </p>
      </>
    ),
    log: log.ok(`tree built: height=${h}, leaves=${leaves.length}`),
  });

  /* ---------- Tra cứu điểm ---------- */
  const k = preset.find;
  s.phase = 'lookup';
  s.reads = 0;
  s.trail = [];
  s.path = [];
  let node = s.nodes[s.root];
  for (;;) {
    s.reads++;
    s.path.push(node.id);
    s.token = { text: `? ${k}`, at: node.id, tone: 'kernel' };
    if (!node.leaf) {
      const ci = node.keys.filter((x) => x <= k).length;
      const line = route(node.keys, k, ci);
      s.trail.push(line);
      r.step({
        title: `Tìm ${k}: đọc ${node.id === s.root ? 'gốc' : 'node trong'} [${node.keys.join('|')}]`,
        note: (
          <p>
            Đọc trang này (lần đọc thứ {s.reads}). So {k} với các khóa phân cách: {line.split(': ')[1]}. Ta bỏ qua hoàn toàn các nhánh
            còn lại, giống tìm kiếm nhị phân nhưng mỗi bước loại được nhiều nhánh cùng lúc.
          </p>
        ),
        code: 'btree:@search-descend',
        log: log.os(`read page ${node.id}: ${line}`),
      });
      node = s.nodes[node.children[ci]];
    } else {
      const found = node.keys.includes(k);
      s.hl = found ? { [node.id]: [k] } : {};
      s.trail.push(`leaf [${node.keys.join('|')}]: ${found ? 'thấy' : 'không có'} ${k}`);
      s.result = found ? `Tìm thấy ${k} sau ${s.reads} lần đọc trang` : `Không có ${k}`;
      s.token = { text: `? ${k}`, at: node.id, tone: found ? 'ok' : 'danger' };
      r.step({
        title: `Tìm ${k}: tới leaf, ${found ? 'tìm thấy' : 'không có'} sau ${s.reads} lần đọc`,
        note: (
          <>
            <p>
              Leaf chứa khóa thật. {found ? `Thấy ${k}` : `Không có ${k}`} sau đúng <b>{s.reads}</b> lần đọc trang, bằng chiều cao cây.
              Số lần đọc này không phụ thuộc khóa nằm ở đâu.
            </p>
            <p className="muted">
              Trong index thật, cạnh khóa ở leaf là con trỏ tới hàng (Postgres: ctid) hoặc chính hàng dữ liệu (InnoDB clustered index).
            </p>
          </>
        ),
        code: 'btree:@search-hit',
        log: found ? log.ok(`found ${k}, reads=${s.reads}`) : log.warn(`${k} not found, reads=${s.reads}`),
      });
      break;
    }
  }

  /* ---------- Quét khoảng ---------- */
  const [lo, hi] = preset.range;
  s.phase = 'range';
  s.reads = 0;
  s.hl = {};
  s.path = [];
  s.trail = [];
  node = s.nodes[s.root];
  while (!node.leaf) {
    s.reads++;
    s.path.push(node.id);
    const ci = node.keys.filter((x) => x <= lo).length;
    s.trail.push(route(node.keys, lo, ci));
    node = s.nodes[node.children[ci]];
  }
  s.reads++;
  s.path.push(node.id);
  s.token = { text: `${lo}..${hi}`, at: node.id, tone: 'net' };
  s.result = '';
  r.step({
    title: `Quét khoảng ${lo} ≤ k ≤ ${hi}: đi xuống tìm leaf chứa ${lo}`,
    note: (
      <>
        <p>
          <code>
            WHERE k BETWEEN {lo} AND {hi}
          </code>
          : bước đầu giống hệt tra cứu điểm, đi từ gốc xuống leaf nơi {lo} <i>sẽ</i> nằm ({s.reads} lần đọc). {lo} không nhất thiết có
          trong cây; ta chỉ cần vị trí bắt đầu.
        </p>
      </>
    ),
    code: 'btree:@find-leaf',
    log: log.os(`range [${lo},${hi}]: descend ${s.reads} pages`),
  });

  const got: number[] = [];
  let leafId: string | null = node.id;
  let first = true;
  while (leafId) {
    const lf: BNode = s.nodes[leafId];
    if (!first) {
      s.reads++;
      s.path.push(lf.id);
    }
    first = false;
    s.scan.push(lf.id);
    const inRange = lf.keys.filter((x) => x >= lo && x <= hi);
    const stop = lf.keys.some((x) => x > hi) || lf.next === null;
    got.push(...inRange);
    s.hl[lf.id] = inRange;
    s.token = { text: `${lo}..${hi}`, at: lf.id, tone: 'net' };
    s.trail.push(`leaf [${lf.keys.join('|')}] → lấy ${inRange.length ? inRange.join(', ') : '(không)'}`);
    s.result = `Kết quả: ${got.join(', ') || '(rỗng)'}`;
    r.step({
      title: stop
        ? `Leaf [${lf.keys.join('|')}]: ${lf.keys.some((x) => x > hi) ? `gặp khóa > ${hi}, dừng` : 'hết leaf, dừng'}`
        : `Leaf [${lf.keys.join('|')}]: lấy ${inRange.join(', ') || 'không khóa nào'}, đi sang leaf kế`,
      note: stop ? (
        <p>
          {lf.keys.some((x) => x > hi)
            ? `Leaf này có khóa lớn hơn ${hi}. Vì khóa tăng dần nên mọi thứ phía sau đều ngoài khoảng: dừng ngay.`
            : 'Đã tới leaf cuối cùng (next = null).'}{' '}
          Tổng cộng <b>{s.reads}</b> lần đọc trang cho {got.length} kết quả: chiều cao cây + số leaf đã quét.
        </p>
      ) : (
        <p>
          Lấy các khóa trong khoảng rồi đi theo con trỏ <code>next</code> sang leaf bên phải, <b>không cần quay lại gốc</b>. Đây là lý
          do B+ tree (chứ không phải B-tree thường) được dùng cho index: quét khoảng và <code>ORDER BY</code> chỉ là đi tuần tự qua
          các leaf.
        </p>
      ),
      code: stop ? 'btree:@stop' : 'btree:@scan-leaf,@stop',
      log: log.os(`scan leaf [${lf.keys.join(',')}] → +${inRange.length}`),
    });
    if (stop) break;
    leafId = lf.next;
  }

  s.phase = 'done';
  s.token = null;
  s.path = [];
  r.step({
    title: 'Tổng kết',
    note: (
      <>
        <p>
          Chèn: đi xuống leaf, chèn có thứ tự, tràn thì tách và đẩy khóa lên cha; gốc tách thì cây cao thêm. Tra cứu: số lần đọc trang
          bằng chiều cao cây. Quét khoảng: đi xuống một lần rồi chạy ngang theo chuỗi leaf.
        </p>
        <p>
          Thử đổi <b>order</b> trong tab Inputs: order 4 cho cây thấp hơn với cùng số khóa. Thử dãy <i>tăng dần</i> để thấy chèn tuần
          tự luôn dồn vào leaf ngoài cùng bên phải (giống cột id tự tăng).
        </p>
        <p className="muted">
          Đơn giản hoá: mô phỏng đếm số khóa và luôn tách đôi 50/50, nên với dãy tăng dần các leaf bên trái chỉ đầy một nửa. Trang thật tách
          theo số byte; PostgreSQL và InnoDB nhận ra kiểu chèn tăng dần và tách lệch (trang trái gần đầy) để không lãng phí chỗ.
        </p>
      </>
    ),
    log: log.ok(`range result: ${got.join(',')}`),
  });

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const CW = 42;
const NH = 36;
const GAP = 30;

interface Pos {
  x: number;
  y: number;
  w: number;
}

function layout(s: S, maxKeys: number): Record<string, Pos> {
  const pos: Record<string, Pos> = {};
  const h = height(s);
  const top = 72;
  const bottom = 318;
  const dy = h > 1 ? Math.min(92, (bottom - top) / (h - 1)) : 0;
  const leaves = leafOrder(s);
  const width = (n: BNode) => Math.max(maxKeys, n.keys.length) * CW;
  const total = leaves.reduce((a, id) => a + width(s.nodes[id]), 0) + GAP * (leaves.length - 1);
  let x = 480 - total / 2;
  const leafY = top + dy * (h - 1);
  for (const id of leaves) {
    const w = width(s.nodes[id]);
    pos[id] = { x, y: leafY, w };
    x += w + GAP;
  }
  const place = (id: string, depth: number): number => {
    const n = s.nodes[id];
    if (n.leaf) return pos[id].x + pos[id].w / 2;
    const cs = n.children.map((c) => place(c, depth + 1));
    const cx = (cs[0] + cs[cs.length - 1]) / 2;
    const w = width(n);
    pos[id] = { x: cx - w / 2, y: top + dy * depth, w };
    return cx;
  };
  place(s.root, 0);
  return pos;
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const order = Number(inputs.order ?? 3) === 4 ? 4 : 3;
  const MAX = order - 1;
  const preset = PRESETS[String(inputs.keys ?? 'shuffled')] ?? PRESETS.shuffled;
  const pos = layout(s, MAX);
  const ids = Object.keys(s.nodes).filter((id) => pos[id]);
  const empty = s.nodes[s.root].keys.length === 0;

  const phaseText: Record<Phase, string> = {
    insert: 'đang chèn',
    built: 'cây đã dựng xong',
    lookup: `tra cứu ${preset.find}`,
    range: `quét ${preset.range[0]}..${preset.range[1]}`,
    done: 'tổng kết',
  };

  return (
    <Stage label="Mô phỏng B+ tree">
      <Label x={20} y={30} size={18} weight={700}>
        B+ tree · order {order} (tối đa {MAX} khóa / node)
      </Label>
      <Pill x={940 - (phaseText[s.phase].length * 6.7 + 14)} y={14} text={phaseText[s.phase]} tone="app" solid />

      {/* Cạnh cha → con */}
      {ids.map((id) => {
        const n = s.nodes[id];
        if (n.leaf) return null;
        const p = pos[id];
        return n.children.map((c, i) => {
          const cp = pos[c];
          if (!cp) return null;
          const px = p.x + (n.children.length === 1 ? p.w / 2 : 4 + (i * (p.w - 8)) / (n.children.length - 1));
          const on = s.path.includes(id) && s.path.includes(c);
          return (
            <line
              key={`${id}-${c}`}
              x1={px}
              y1={p.y + NH}
              x2={cp.x + cp.w / 2}
              y2={cp.y}
              className={`tone-${on ? 'kernel' : 'muted'}`}
              style={{ stroke: 'var(--tone)', strokeWidth: on ? 2.6 : 1.3, opacity: on ? 1 : 0.6 }}
            />
          );
        });
      })}

      {/* Liên kết leaf → leaf */}
      {ids.map((id) => {
        const n = s.nodes[id];
        if (!n.leaf || !n.next || !pos[n.next]) return null;
        const a = pos[id];
        const b = pos[n.next];
        const on = s.scan.includes(id) && s.scan.includes(n.next);
        return (
          <line
            key={`nx-${id}`}
            x1={a.x + a.w + 2}
            y1={a.y + NH / 2}
            x2={b.x - 3}
            y2={b.y + NH / 2}
            markerEnd={`url(#arrow-${on ? 'net' : 'muted'})`}
            className={`tone-${on ? 'net' : 'muted'}`}
            style={{ stroke: 'var(--tone)', strokeWidth: on ? 2.4 : 1.4 }}
          />
        );
      })}

      {/* Node */}
      {ids.map((id) => {
        const n = s.nodes[id];
        const p = pos[id];
        const hot = s.hot === id;
        const tone: Tone = hot ? 'danger' : n.leaf ? 'app' : 'kernel';
        const onPath = s.path.includes(id);
        const fresh = s.fresh.includes(id);
        const cells = Math.max(MAX, n.keys.length);
        const hl = s.hl[id] ?? [];
        return (
          <Mover key={id} x={p.x} y={p.y}>
            <g className={`tone-${tone}`}>
              <rect
                width={p.w}
                height={NH}
                rx={6}
                style={{
                  fill: 'var(--tone-bg)',
                  stroke: 'var(--tone)',
                  strokeWidth: onPath || hot || fresh ? 3 : 1.5,
                  strokeDasharray: fresh && !onPath ? '5 3' : undefined,
                }}
              />
              {Array.from({ length: cells - 1 }).map((_, i) => (
                <line
                  key={i}
                  x1={(i + 1) * CW}
                  x2={(i + 1) * CW}
                  y1={4}
                  y2={NH - 4}
                  style={{ stroke: 'var(--tone)', strokeWidth: 1, opacity: 0.5 }}
                />
              ))}
              {Array.from({ length: cells }).map((_, i) => {
                const key = n.keys[i];
                const isHl = key !== undefined && hl.includes(key);
                return (
                  <g key={`c${i}`}>
                    {isHl && (
                      <rect
                        x={3 + i * CW}
                        y={4}
                        width={CW - 6}
                        height={NH - 8}
                        rx={4}
                        className="tone-ok"
                        style={{ fill: 'var(--tone)', opacity: 0.85 }}
                      />
                    )}
                    <text
                      x={i * CW + CW / 2}
                      y={NH / 2 + 5}
                      textAnchor="middle"
                      fontSize={15}
                      fontWeight={700}
                      className="mono"
                      style={{ fill: isHl ? 'var(--bg)' : key === undefined ? 'var(--muted)' : 'var(--text)' }}
                    >
                      {key ?? '·'}
                    </text>
                  </g>
                );
              })}
            </g>
          </Mover>
        );
      })}

      {empty && (
        <Label x={480} y={200} anchor="middle" size={14} tone="muted">
          (cây rỗng: một leaf trống, cũng là gốc)
        </Label>
      )}

      {/* Token */}
      {s.token && pos[s.token.at] && (
        <Mover key="tok" x={pos[s.token.at].x + pos[s.token.at].w / 2} y={pos[s.token.at].y - 15}>
          <g className={`tone-${s.token.tone}`}>
            <rect
              x={-(s.token.text.length * 7.4 + 16) / 2}
              y={-11}
              width={s.token.text.length * 7.4 + 16}
              height={20}
              rx={10}
              style={{ fill: 'var(--tone)', stroke: 'var(--tone)' }}
            />
            <text x={0} y={4} textAnchor="middle" fontSize={12} fontWeight={700} className="mono" style={{ fill: 'var(--bg)' }}>
              {s.token.text}
            </text>
          </g>
        </Mover>
      )}

      {/* Dãy khóa */}
      <Slots
        x={24}
        y={392}
        slotW={44}
        slotH={28}
        label="Dãy khóa sẽ chèn (theo thứ tự)"
        items={preset.keys.map((k, i) => ({
          id: `k${i}`,
          text: String(k),
          tone: (i === s.cur ? 'dns' : i < s.done ? 'app' : 'muted') as Tone,
        }))}
      />
      <Label x={24} y={450} size={13} tone="muted">
        Sau khi chèn: tra cứu {preset.find}, rồi quét khoảng {preset.range[0]}..{preset.range[1]}
      </Label>
      {(s.phase === 'lookup' || s.phase === 'range' || s.phase === 'done') && (
        <Label x={24} y={478} size={15} weight={700} tone="kernel">
          Số trang đã đọc: {s.reads}
        </Label>
      )}
      {s.result && (
        <Label x={24} y={504} size={14} weight={600} tone="ok">
          {s.result}
        </Label>
      )}

      <Html x={500} y={368} w={440} h={160}>
        <div className="minitable tone-muted" style={{ padding: '6px 10px', height: '100%', boxSizing: 'border-box' }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Đường đi / so sánh</div>
          {s.trail.length === 0 ? (
            <div style={{ color: 'var(--muted)' }}>(chưa có)</div>
          ) : (
            s.trail.slice(-5).map((t, i) => (
              <div key={i} style={{ fontFamily: 'var(--mono)', fontSize: 12, lineHeight: 1.7, whiteSpace: 'nowrap' }}>
                {t}
              </div>
            ))
          )}
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần B+ tree?</h2>
      <p>
        Bảng có 10 triệu hàng. Không có index, <code>WHERE id = 42</code> phải đọc cả bảng (full scan). Cây nhị phân cân bằng thì cao
        ~24 tầng, nghĩa là ~24 lần đọc đĩa ngẫu nhiên: quá chậm. B+ tree giải quyết bằng cách cho mỗi node là <b>một trang đĩa</b> chứa
        hàng trăm khóa. Fanout lớn làm cây rất thấp: 3–4 tầng cho hàng chục triệu hàng. Đó là lý do gần như mọi index trong Postgres,
        MySQL/InnoDB, SQLite đều là B+ tree (xem bài <a href="#/lesson/indexing">Index</a>).
      </p>

      <h2>Cách hoạt động</h2>
      <ul>
        <li>
          <b>Tìm kiếm</b>: từ gốc, ở mỗi node chọn nhánh theo khóa phân cách, xuống tới leaf. Số trang đọc = chiều cao cây.
        </li>
        <li>
          <b>Chèn</b>: tìm leaf, chèn có thứ tự. Nếu leaf tràn thì tách đôi, <b>copy</b> khóa đầu nửa phải lên cha. Nếu cha tràn thì
          tách cha, <b>đẩy</b> khóa giữa lên. Nếu gốc tách thì tạo gốc mới, cây cao thêm 1.
        </li>
        <li>
          <b>Quét khoảng</b>: tìm leaf đầu tiên rồi đi theo con trỏ <code>next</code>. Không cần quay lại các tầng trên.
        </li>
        <li>
          <b>Xoá</b> (không mô phỏng ở đây): sách giáo khoa nói xoá khỏi leaf, nếu leaf quá vơi thì mượn khóa từ hàng xóm hoặc gộp hai
          leaf. Thực tế lười hơn: PostgreSQL chỉ gỡ trang đã <i>rỗng hẳn</i> (khi VACUUM), không gộp trang vơi; InnoDB gộp khi trang dưới
          ngưỡng <code>MERGE_THRESHOLD</code> (mặc định 50%). Index bị xoá/sửa nhiều sẽ "phình" (bloat) và cần <code>REINDEX</code>.
        </li>
      </ul>

      <h2>Index tổng hợp cũng là một B+ tree</h2>
      <p>
        Index <code>(city, age)</code> là B+ tree có khóa là <b>cặp</b> (city, age), so sánh theo kiểu từ điển: city trước, hoà thì age. Vì
        vậy mọi khóa cùng city nằm liền nhau ở tầng leaf và trong đó sắp theo age, còn các khóa age = 30 thì rải rác dưới mỗi city. Đây chính là
        lý do của quy tắc tiền tố trái nhất (bài <a href="#/lesson/indexing">Index</a>).
      </p>

      <h2>PostgreSQL và InnoDB khác nhau thế nào</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>PostgreSQL</th>
            <th>MySQL InnoDB</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Dữ liệu bảng</td>
            <td>Heap riêng, không theo thứ tự nào</td>
            <td>Chính là B+ tree của khoá chính (clustered index): leaf chứa cả hàng</td>
          </tr>
          <tr>
            <td>Leaf của index phụ chứa</td>
            <td>ctid (trang, vị trí) của hàng</td>
            <td>Giá trị khoá chính, nên tra index phụ = 2 lần đi cây</td>
          </tr>
          <tr>
            <td>Hệ quả</td>
            <td>UPDATE tạo phiên bản mới, có thể phải thêm mục vào mọi index (trừ HOT update)</td>
            <td>Khoá chính dài (UUID dạng chuỗi) làm phình <i>mọi</i> index phụ</td>
          </tr>
          <tr>
            <td>Trang mặc định</td>
            <td>8 KB</td>
            <td>16 KB</td>
          </tr>
        </tbody>
      </table>

      <h2>So sánh</h2>
      <table>
        <thead>
          <tr>
            <th>Cấu trúc</th>
            <th>Tra cứu điểm</th>
            <th>Quét khoảng / ORDER BY</th>
            <th>Ghi</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>B+ tree</td>
            <td>O(log n), 3–4 trang</td>
            <td>Rất tốt (leaf nối nhau)</td>
            <td>Ghi tại chỗ, có thể tách trang</td>
          </tr>
          <tr>
            <td>B-tree (khóa ở mọi tầng)</td>
            <td>Đôi khi dừng sớm ở node trong</td>
            <td>Phải đi lên đi xuống cây</td>
            <td>Tương tự</td>
          </tr>
          <tr>
            <td>Hash index</td>
            <td>O(1)</td>
            <td>Không hỗ trợ</td>
            <td>Nhanh</td>
          </tr>
          <tr>
            <td>
              <a href="#/lesson/lsm-tree">LSM tree</a>
            </td>
            <td>Phải xem nhiều tầng</td>
            <td>Merge nhiều file</td>
            <td>Rất nhanh (chỉ ghi tuần tự)</td>
          </tr>
        </tbody>
      </table>

      <h2>Hiểu nhầm hay gặp</h2>
      <ul>
        <li>
          <b>"Order là số khóa."</b> Order thường là số con tối đa; số khóa tối đa = order − 1. Các tài liệu định nghĩa hơi khác nhau,
          hãy kiểm tra quy ước.
        </li>
        <li>
          <b>"Khóa ở node trong là dữ liệu."</b> Không, nó chỉ là biển chỉ đường. Một khóa phân cách có thể vẫn tồn tại ở node trong
          dù hàng tương ứng đã bị xoá.
        </li>
        <li>
          <b>"Khóa UUID ngẫu nhiên cũng tốt như id tăng dần."</b> Khóa ngẫu nhiên (UUIDv4) chèn rải khắp cây, gây tách trang khắp nơi,
          trang chỉ đầy ~50–70%, và mỗi lần chèn cần một trang leaf khác nhau trong cache: khi index lớn hơn RAM, ghi chậm hẳn. Khóa tăng dần
          luôn chèn vào leaf phải cùng (thử dãy "tăng dần"). Cần ID khó đoán thì dùng UUIDv7 / ULID (tăng theo thời gian).
        </li>
        <li>
          <b>"Khóa tăng dần thì không có nhược điểm."</b> Khi hàng nghìn kết nối cùng chèn, tất cả tranh nhau một leaf phải cùng (hot
          page). Thường vẫn ổn, nhưng ở tải ghi rất cao đây là điểm nghẽn thật.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`-- PostgreSQL: index có bao nhiêu tầng, bao nhiêu trang?
CREATE EXTENSION pageinspect;
SELECT * FROM bt_metap('users_pkey');        -- level của gốc = chiều cao - 1
SELECT * FROM bt_page_stats('users_pkey', 1);

-- Độ đầy leaf và phân mảnh (extension pgstattuple)
CREATE EXTENSION pgstattuple;
SELECT tree_level, leaf_pages, avg_leaf_density, leaf_fragmentation
FROM pgstatindex('users_pkey');

-- Truy vấn có dùng index không, đọc bao nhiêu trang?
EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM users WHERE id BETWEEN 100 AND 200;
--  Index Scan using users_pkey on users (actual rows=101 loops=1)
--    Index Cond: ((id >= 100) AND (id <= 200))
--    Buffers: shared hit=5     -- vài trang index + vài trang heap

-- Index phình to: dựng lại mà không khoá ghi (PostgreSQL 12+)
REINDEX INDEX CONCURRENTLY users_pkey;`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'btree',
  section: 'db',
  order: 506,
  level: 'Junior',
  title: 'B+ tree',
  short: 'B+ tree',
  summary: 'Cấu trúc đứng sau hầu hết index. Xem chèn, tách node và tìm kiếm theo khoảng.',
  code: [{ name: 'btree', lang: 'go', source: '', variants: BTREE, caption: 'B+ tree rút gọn: chèn, tìm, quét khoảng' }],
  inputs: [
    {
      key: 'order',
      label: 'Order (số con tối đa)',
      type: 'select',
      options: [
        { value: '3', label: 'Order 3: tối đa 2 khóa / node' },
        { value: '4', label: 'Order 4: tối đa 3 khóa / node' },
      ],
    },
    {
      key: 'keys',
      label: 'Dãy khóa',
      type: 'select',
      options: [
        { value: 'shuffled', label: 'Xáo trộn: 50 20 80 10 30 60 90 40 70' },
        { value: 'ascending', label: 'Tăng dần: 10 20 … 80 (như id tự tăng)' },
        { value: 'random', label: 'Ngẫu nhiên: 27 4 63 15 48 9 36 71 52' },
      ],
    },
  ],
  defaults: { order: '3', keys: 'shuffled' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'kernel', label: 'Node trong (chỉ đường)' },
    { tone: 'app', label: 'Leaf (chứa khóa thật)' },
    { tone: 'danger', label: 'Node tràn, sắp tách' },
    { tone: 'net', label: 'Con trỏ next giữa các leaf' },
    { tone: 'ok', label: 'Khóa tìm thấy' },
  ],
};

export default lesson;
