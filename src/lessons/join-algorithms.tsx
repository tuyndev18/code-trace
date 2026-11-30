import type { ReactNode } from 'react';
import type { CodeFile, Lesson, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Html, Label, MiniTable, Stage } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Algo = 'nested' | 'hash' | 'merge';

interface User {
  id: number;
  name: string;
}
interface Order {
  id: number;
  uid: number;
}

/** Thứ tự lưu trên đĩa: không sắp xếp. */
const USERS: User[] = [
  { id: 3, name: 'Chi' },
  { id: 1, name: 'An' },
  { id: 4, name: 'Dũng' },
  { id: 2, name: 'Bình' },
];
const ORDERS: Order[] = [
  { id: 101, uid: 2 },
  { id: 102, uid: 1 },
  { id: 103, uid: 3 },
  { id: 104, uid: 1 },
  { id: 105, uid: 5 },
  { id: 106, uid: 3 },
];

const NB = 3; // số bucket
const h = (x: number) => x % NB;

const ALGO_NAME: Record<Algo, string> = { nested: 'Nested loop join', hash: 'Hash join', merge: 'Sort-merge join' };

interface S {
  /** Thứ tự hiển thị (chỉ số vào USERS / ORDERS) */
  uOrder: number[];
  oOrder: number[];
  uMark: Record<number, string>;
  oMark: Record<number, string>;
  uHl: number[];
  oHl: number[];
  /** Ô đã so trong ma trận: key `${userIdx}-${orderIdx}` → 'y' | 'n' */
  cells: Record<string, string>;
  curCell: string | null;
  buckets: number[][] | null;
  bucketHl: number | null;
  result: [number, number][];
  fresh: number[];
  cmp: number;
  /** Chi phí phụ: số lần chèn hash (build) hoặc số phép so sánh khi sắp xếp */
  extra: number;
  msg: string;
  msgTone: 'ok' | 'muted' | 'kernel';
  done: boolean;
}

const JOIN: CodeFile['variants'] = {
  go: {
    file: 'join.go',
    source: `// join.go: ba cách thực thi cùng một INNER JOIN
func nestedLoop(users []User, orders []Order) { «nl»
	for _, u := range users { // vòng ngoài «nl,nl-loop»
		for _, o := range orders { // vòng trong: quét lại toàn bộ «nl,nl-loop,nl-inner»
			if u.ID == o.UserID { «nl,nl-loop,nl-inner»
				emit(u, o) «nl,nl-loop,nl-emit»
			} «nl»
		} «nl»
	} «nl»
} «nl»

func hashJoin(users []User, orders []Order) { «hash,build-init»
	table := map[int][]User{} // BUILD trên bảng nhỏ hơn «hash,build-init»
	for _, u := range users { «hash,build»
		table[h(u.ID)] = append(table[h(u.ID)], u) // h(x) = x % 3 «hash,build»
	} «hash,build»
	for _, o := range orders { // PROBE «hash,probe»
		for _, u := range table[h(o.UserID)] { «hash,probe»
			if u.ID == o.UserID { «hash,probe»
				emit(u, o) «hash,probe-emit»
			} «hash»
		} «hash»
	} «hash»
} «hash»

func mergeJoin(users []User, orders []Order) { «merge,sort»
	sort.Slice(users, func(a, b int) bool { return users[a].ID < users[b].ID }) // SORT «merge,sort,sort-call»
	sort.Slice(orders, func(a, b int) bool { return orders[a].UserID < orders[b].UserID }) «merge,sort,sort-call»
	i, j := 0, 0 «merge»
	for i < len(users) && j < len(orders) { // MERGE «merge,loop»
		switch u, o := users[i], orders[j]; { «merge,loop»
		case u.ID == o.UserID: «merge,eq»
			emit(u, o) «merge,eq»
			j++ «merge,eq»
		case u.ID < o.UserID: «merge,lt»
			i++ «merge,lt»
		default: «merge,gt»
			j++ «merge,gt»
		} «merge»
	} «merge»
} «merge»
`,
  },
  node: {
    file: 'join.ts',
    source: `// join.ts: ba cách thực thi cùng một INNER JOIN
function nestedLoop(users: User[], orders: Order[]) { «nl»
  for (const u of users) { // vòng ngoài «nl,nl-loop»
    for (const o of orders) { // vòng trong: quét lại toàn bộ «nl,nl-loop,nl-inner»
      if (u.id === o.userId) «nl,nl-loop,nl-inner»
        emit(u, o); «nl,nl-loop,nl-emit»
    } «nl»
  } «nl»
} «nl»

function hashJoin(users: User[], orders: Order[]) { «hash,build-init»
  const table = new Map<number, User[]>(); // BUILD trên bảng nhỏ hơn «hash,build-init»
  for (const u of users) «hash,build»
    table.set(h(u.id), [...(table.get(h(u.id)) ?? []), u]); // h(x) = x % 3 «hash,build»
  for (const o of orders) // PROBE «hash,probe»
    for (const u of table.get(h(o.userId)) ?? []) «hash,probe»
      if (u.id === o.userId) «hash,probe»
        emit(u, o); «hash,probe-emit»
} «hash»

function mergeJoin(users: User[], orders: Order[]) { «merge,sort»
  users.sort((a, b) => a.id - b.id); // SORT «merge,sort,sort-call»
  orders.sort((a, b) => a.userId - b.userId); «merge,sort,sort-call»
  let i = 0, j = 0; «merge»
  while (i < users.length && j < orders.length) { // MERGE «merge,loop»
    if (users[i].id === orders[j].userId) { emit(users[i], orders[j]); j++; } «merge,eq»
    else if (users[i].id < orders[j].userId) i++; «merge,lt»
    else j++; «merge,gt»
  } «merge»
} «merge»
`,
  },
  java: {
    file: 'JoinExecutor.java',
    source: `// JoinExecutor.java: ba cách thực thi cùng một INNER JOIN
void nestedLoop(List<User> users, List<Order> orders) { «nl»
  for (User u : users) // vòng ngoài «nl,nl-loop»
    for (Order o : orders) // vòng trong: quét lại toàn bộ «nl,nl-loop,nl-inner»
      if (u.id() == o.userId()) «nl,nl-loop,nl-inner»
        emit(u, o); «nl,nl-loop,nl-emit»
} «nl»

void hashJoin(List<User> users, List<Order> orders) { «hash,build-init»
  Map<Integer, List<User>> table = new HashMap<>(); // BUILD trên bảng nhỏ hơn «hash,build-init»
  for (User u : users) «hash,build»
    table.computeIfAbsent(h(u.id()), k -> new ArrayList<>()).add(u); // h(x) = x % 3 «hash,build»
  for (Order o : orders) // PROBE «hash,probe»
    for (User u : table.getOrDefault(h(o.userId()), List.of())) «hash,probe»
      if (u.id() == o.userId()) «hash,probe»
        emit(u, o); «hash,probe-emit»
} «hash»

void mergeJoin(List<User> users, List<Order> orders) { «merge,sort»
  users.sort(Comparator.comparingInt(User::id)); // SORT «merge,sort,sort-call»
  orders.sort(Comparator.comparingInt(Order::userId)); «merge,sort,sort-call»
  int i = 0, j = 0; «merge»
  while (i < users.size() && j < orders.size()) { // MERGE «merge,loop»
    int a = users.get(i).id(), b = orders.get(j).userId(); «merge,loop»
    if (a == b) { emit(users.get(i), orders.get(j)); j++; } «merge,eq»
    else if (a < b) i++; «merge,lt»
    else j++; «merge,gt»
  } «merge»
} «merge»
`,
  },
  csharp: {
    file: 'JoinExecutor.cs',
    source: `// JoinExecutor.cs: ba cách thực thi cùng một INNER JOIN
void NestedLoop(List<User> users, List<Order> orders) { «nl»
    foreach (var u in users) // vòng ngoài «nl,nl-loop»
        foreach (var o in orders) // vòng trong: quét lại toàn bộ «nl,nl-loop,nl-inner»
            if (u.Id == o.UserId) «nl,nl-loop,nl-inner»
                Emit(u, o); «nl,nl-loop,nl-emit»
} «nl»

void HashJoin(List<User> users, List<Order> orders) { «hash,build-init»
    var table = new Dictionary<int, List<User>>(); // BUILD trên bảng nhỏ hơn «hash,build-init»
    foreach (var u in users) { «hash,build»
        if (!table.TryGetValue(H(u.Id), out var bucket)) table[H(u.Id)] = bucket = []; «hash,build»
        bucket.Add(u); // H(x) = x % 3 «hash,build»
    } «hash,build»
    foreach (var o in orders) // PROBE «hash,probe»
        foreach (var u in table.GetValueOrDefault(H(o.UserId), [])) «hash,probe»
            if (u.Id == o.UserId) «hash,probe»
                Emit(u, o); «hash,probe-emit»
} «hash»

void MergeJoin(List<User> users, List<Order> orders) { «merge,sort»
    users.Sort((a, b) => a.Id.CompareTo(b.Id)); // SORT «merge,sort,sort-call»
    orders.Sort((a, b) => a.UserId.CompareTo(b.UserId)); «merge,sort,sort-call»
    int i = 0, j = 0; «merge»
    while (i < users.Count && j < orders.Count) { // MERGE «merge,loop»
        if (users[i].Id == orders[j].UserId) { Emit(users[i], orders[j]); j++; } «merge,eq»
        else if (users[i].Id < orders[j].UserId) i++; «merge,lt»
        else j++; «merge,gt»
    } «merge»
} «merge»
`,
  },
  rust: {
    file: 'join.rs',
    source: `// join.rs: ba cách thực thi cùng một INNER JOIN
fn nested_loop(users: &[User], orders: &[Order]) { «nl»
    for u in users { // vòng ngoài «nl,nl-loop»
        for o in orders { // vòng trong: quét lại toàn bộ «nl,nl-loop,nl-inner»
            if u.id == o.user_id { «nl,nl-loop,nl-inner»
                emit(u, o); «nl,nl-loop,nl-emit»
            } «nl»
        } «nl»
    } «nl»
} «nl»

fn hash_join(users: &[User], orders: &[Order]) { «hash,build-init»
    let mut table: HashMap<i64, Vec<&User>> = HashMap::new(); // BUILD trên bảng nhỏ hơn «hash,build-init»
    for u in users { «hash,build»
        table.entry(h(u.id)).or_default().push(u); // h(x) = x % 3 «hash,build»
    } «hash,build»
    for o in orders { // PROBE «hash,probe»
        for u in table.get(&h(o.user_id)).into_iter().flatten() { «hash,probe»
            if u.id == o.user_id { «hash,probe»
                emit(u, o); «hash,probe-emit»
            } «hash»
        } «hash»
    } «hash»
} «hash»

fn merge_join(users: &mut [User], orders: &mut [Order]) { «merge,sort»
    users.sort_by_key(|u| u.id); // SORT «merge,sort,sort-call»
    orders.sort_by_key(|o| o.user_id); «merge,sort,sort-call»
    let (mut i, mut j) = (0, 0); «merge»
    while i < users.len() && j < orders.len() { // MERGE «merge,loop»
        match users[i].id.cmp(&orders[j].user_id) { «merge,loop»
            Ordering::Equal => { emit(&users[i], &orders[j]); j += 1; } «merge,eq»
            Ordering::Less => i += 1, «merge,lt»
            Ordering::Greater => j += 1, «merge,gt»
        } «merge»
    } «merge»
} «merge»
`,
  },
};

/* Đếm số phép so sánh của sắp xếp chèn (ổn định) để chi phí sort là số thật, không bịa. */
function insertionSort(idx: number[], key: (i: number) => number) {
  const a = [...idx];
  let cmp = 0;
  for (let k = 1; k < a.length; k++) {
    const x = a[k];
    let m = k - 1;
    while (m >= 0) {
      cmp++;
      if (key(a[m]) > key(x)) {
        a[m + 1] = a[m];
        m--;
      } else break;
    }
    a[m + 1] = x;
  }
  return { order: a, cmp };
}

/** Tổng chi phí của cả ba thuật toán (để vẽ thanh so sánh). */
function costs() {
  const nested = USERS.length * ORDERS.length;
  let probe = 0;
  const bk: number[][] = Array.from({ length: NB }, () => []);
  USERS.forEach((u, i) => bk[h(u.id)].push(i));
  ORDERS.forEach((o) => (probe += bk[h(o.uid)].length));
  const su = insertionSort(
    USERS.map((_, i) => i),
    (i) => USERS[i].id,
  );
  const so = insertionSort(
    ORDERS.map((_, i) => i),
    (i) => ORDERS[i].uid,
  );
  let i = 0;
  let j = 0;
  let merge = 0;
  while (i < su.order.length && j < so.order.length) {
    merge++;
    const a = USERS[su.order[i]].id;
    const b = ORDERS[so.order[j]].uid;
    if (a === b) j++;
    else if (a < b) i++;
    else j++;
  }
  return {
    nested: { cmp: nested, extra: 0 },
    hash: { cmp: probe, extra: USERS.length },
    merge: { cmp: merge, extra: su.cmp + so.cmp },
  };
}
const COSTS = costs();

const parseAlgo = (inputs: Record<string, unknown>): Algo => {
  const a = String(inputs.algo ?? 'hash');
  return a === 'nested' || a === 'merge' ? a : 'hash';
};

function build(inputs: Record<string, unknown>) {
  const algo = parseAlgo(inputs);
  const r = recorder<S>({
    uOrder: USERS.map((_, i) => i),
    oOrder: ORDERS.map((_, i) => i),
    uMark: {},
    oMark: {},
    uHl: [],
    oHl: [],
    cells: {},
    curCell: null,
    buckets: null,
    bucketHl: null,
    result: [],
    fresh: [],
    cmp: 0,
    extra: 0,
    msg: '',
    msgTone: 'muted',
    done: false,
  });
  const s = r.state;

  /** Ghi một phép so sánh u.id = o.user_id vào state. */
  const compare = (ui: number, oi: number) => {
    const ok = USERS[ui].id === ORDERS[oi].uid;
    s.cmp++;
    s.cells[`${ui}-${oi}`] = ok ? 'y' : 'n';
    s.curCell = `${ui}-${oi}`;
    s.fresh = [];
    if (ok) {
      s.result.push([ui, oi]);
      s.fresh = [s.result.length - 1];
    }
    s.msg = `#${s.cmp}: u.id ${USERS[ui].id} ${ok ? '=' : '≠'} user_id ${ORDERS[oi].uid}${ok ? `  → xuất (${USERS[ui].name}, ${ORDERS[oi].id})` : ''}`;
    s.msgTone = ok ? 'ok' : 'muted';
    return ok;
  };
  const uPos = (ui: number) => s.uOrder.indexOf(ui);
  const oPos = (oi: number) => s.oOrder.indexOf(oi);

  r.step({
    title: 'Cùng một JOIN, nhiều cách thực thi',
    note: (
      <>
        <p>
          Câu <code>SELECT … FROM users u JOIN orders o ON u.id = o.user_id</code> chỉ nói <b>muốn gì</b>. Database tự chọn <b>làm thế nào</b>.
          Bài <a href="#/lesson/sql-joins">SQL JOIN</a> đã cho thấy ý nghĩa; bài này xem chi phí thật.
        </p>
        <p>
          Ma trận ở giữa có 4 × 6 = 24 ô: mỗi ô là một cặp (user, order) <i>có thể</i> phải so sánh. Chỉ 5 ô là cặp khớp. Thuật toán giỏi là
          thuật toán tìm ra 5 ô đó mà chạm vào ít ô nhất.
        </p>
      </>
    ),
    log: log.app('users: 4 hàng · orders: 6 hàng · 5 cặp khớp'),
  });

  /* ---------- Nested loop ---------- */
  if (algo === 'nested') {
    r.step(
      {
        title: 'Nested loop: hai vòng for lồng nhau',
        note: (
          <p>
            Cách hiển nhiên nhất: với <b>mỗi</b> user (vòng ngoài), quét <b>toàn bộ</b> orders (vòng trong). Không cần bộ nhớ phụ, không cần dữ
            liệu sắp xếp, chạy được với mọi điều kiện (kể cả <code>&lt;</code>, <code>LIKE</code>). Cái giá: số phép so sánh = N × M.
          </p>
        ),
        code: 'join:@nl',
        log: log.os('plan: Nested Loop (users × orders)'),
      },
      () => {
        s.msg = 'Chưa so sánh gì.';
      },
    );
    USERS.forEach((u, ui) => {
      const slow = ui < 2;
      if (slow) {
        ORDERS.forEach((o, oi) => {
          r.step(
            {
              title: `${u.name} (id ${u.id}) × đơn ${o.id}: ${u.id === o.uid ? 'khớp' : 'không khớp'}`,
              note:
                oi === 0 ? (
                  <p>
                    Vòng ngoài lấy {u.name}. Vòng trong bắt đầu lại từ đầu bảng orders. Phép so sánh đầu tiên: {u.id} với {o.uid}.
                    {ui === 1 && ' Để ý: bảng orders lại được đọc từ đầu, lần thứ hai. Với bảng lớn không vừa bộ nhớ, đó là đọc đĩa lặp lại.'}
                  </p>
                ) : (
                  <p>
                    {u.id === o.uid
                      ? `user_id của đơn ${o.id} là ${o.uid}, khớp ${u.name}: xuất một hàng kết quả.`
                      : `Đơn ${o.id} thuộc user ${o.uid}. Không khớp, nhưng vẫn tốn một phép so sánh.`}
                  </p>
                ),
              code: u.id === o.uid ? 'join:@nl-inner,@nl-emit' : 'join:@nl-inner',
              log: u.id === o.uid ? log.ok(`(${u.id}, ${o.id}) khớp`) : undefined,
            },
            () => {
              s.uMark = { [ui]: '▶' };
              s.oMark = { [oi]: '▶' };
              s.uHl = [uPos(ui)];
              s.oHl = [oPos(oi)];
              compare(ui, oi);
            },
          );
        });
      } else {
        r.step(
          {
            title: `Tua nhanh: ${u.name} (id ${u.id}) × cả 6 đơn`,
            note: (
              <p>
                Cùng một kiểu: 6 phép so sánh nữa cho {u.name}
                {ORDERS.some((o) => o.uid === u.id) ? '' : ', và lần này không tìm được cặp nào. Công sức bỏ ra như nhau dù kết quả rỗng'}.
                Bộ đếm đã lên {(ui + 1) * ORDERS.length}.
              </p>
            ),
            code: 'join:@nl-loop',
            log: log.os(`id=${u.id}: +6 so sánh`),
          },
          () => {
            s.uMark = { [ui]: '▶' };
            s.oMark = {};
            s.uHl = [uPos(ui)];
            const before = s.result.length;
            ORDERS.forEach((_, oi) => compare(ui, oi));
            s.fresh = s.result.map((_, k) => k).filter((k) => k >= before);
            s.oHl = ORDERS.map((o, oi) => (o.uid === u.id ? oPos(oi) : -1)).filter((x) => x >= 0);
            s.curCell = null;
            s.msg = `${u.name}: 6 phép so sánh, ${s.result.length - before} cặp khớp`;
            s.msgTone = 'kernel';
          },
        );
      }
    });
  }

  /* ---------- Hash join ---------- */
  if (algo === 'hash') {
    r.step(
      {
        title: 'Hash join, pha 1 (BUILD): dựng hash table từ users',
        note: (
          <>
            <p>
              Ý tưởng: thay vì quét lại orders cho mỗi user, đưa bảng <b>nhỏ hơn</b> (users) vào một hash table trong bộ nhớ, khoá là cột JOIN.
              Sau đó mỗi order chỉ cần tra đúng một ngăn (bucket).
            </p>
            <p className="muted">Hàm băm ở đây là h(x) = x % 3, nên có 3 bucket. Database thật dùng hàm băm tốt hơn và nhiều bucket hơn.</p>
          </>
        ),
        code: 'join:@build-init',
        log: log.os('plan: Hash Join, build = users'),
      },
      () => {
        s.buckets = Array.from({ length: NB }, () => []);
        s.msg = 'Đang dựng hash table.';
      },
    );
    USERS.forEach((u, ui) => {
      const b = h(u.id);
      const collide = s.buckets![b].length > 0;
      r.step(
        {
          title: `BUILD: ${u.name} (id ${u.id}) → bucket ${b}`,
          note: (
            <p>
              h({u.id}) = {u.id} % 3 = {b}. {u.name} được thêm vào bucket {b}.
              {collide
                ? ` Bucket ${b} đã có id ${USERS[s.buckets![b][0]].id}: đây là va chạm (collision). Hai khoá khác nhau chung một bucket, nên lúc tra vẫn phải so sánh từng phần tử trong bucket.`
                : ' Chèn vào hash table tốn O(1), không so sánh với ai.'}
            </p>
          ),
          code: 'join:@build',
          log: log.os(`h(${u.id}) = ${b}`),
        },
        () => {
          s.buckets![b].push(ui);
          s.bucketHl = b;
          s.uMark[ui] = `b${b}`;
          s.uHl = [uPos(ui)];
          s.extra++;
          s.msg = `chèn id ${u.id} vào bucket ${b}`;
          s.msgTone = 'kernel';
        },
      );
    });
    ORDERS.forEach((o, oi) => {
      const b = h(o.uid);
      const inBucket = [...s.buckets![b]];
      const hits = inBucket.filter((ui) => USERS[ui].id === o.uid);
      r.step(
        {
          title: `PROBE: đơn ${o.id} (user_id ${o.uid}) → bucket ${b}, ${inBucket.length} phép so sánh`,
          note:
            oi === 0 ? (
              <>
                <p>
                  Pha 2 (PROBE): đọc orders <b>một lượt duy nhất</b>. Với đơn {o.id}: h({o.uid}) = {b}, nhảy thẳng tới bucket {b} và chỉ so với{' '}
                  {inBucket.length} user trong đó. Ba user còn lại không bao giờ bị đụng tới.
                </p>
              </>
            ) : (
              <p>
                h({o.uid}) = {b}. Bucket {b} có {inBucket.length ? inBucket.map((ui) => `id ${USERS[ui].id}`).join(', ') : 'không ai'}.{' '}
                {inBucket.length > 1 && 'Do va chạm nên phải so cả hai. '}
                {hits.length
                  ? `Khớp ${USERS[hits[0]].name}: xuất một hàng.`
                  : `Không ai khớp: user ${o.uid} không tồn tại. Đơn này bị bỏ (INNER JOIN).`}
              </p>
            ),
          code: hits.length ? 'join:@probe,@probe-emit' : 'join:@probe',
          log: hits.length ? log.ok(`đơn ${o.id} → b${b} → khớp id ${o.uid}`) : log.warn(`đơn ${o.id} → b${b} → không khớp`),
        },
        () => {
          s.oMark = { [oi]: `h=${b}` };
          s.oHl = [oPos(oi)];
          s.uMark = Object.fromEntries(USERS.map((u2, k) => [k, `b${h(u2.id)}`]));
          s.uHl = inBucket.map(uPos);
          s.bucketHl = b;
          const before = s.result.length;
          inBucket.forEach((ui) => compare(ui, oi));
          s.fresh = s.result.map((_, k) => k).filter((k) => k >= before);
          if (inBucket.length > 1) s.msg = `bucket ${b}: so ${inBucket.length} lần, ${hits.length} khớp`;
        },
      );
    });
  }

  /* ---------- Sort-merge ---------- */
  if (algo === 'merge') {
    const su = insertionSort(s.uOrder, (i) => USERS[i].id);
    const so = insertionSort(s.oOrder, (i) => ORDERS[i].uid);
    r.step(
      {
        title: `SORT users theo id (${su.cmp} phép so sánh)`,
        note: (
          <>
            <p>
              Sort-merge join cần cả hai bảng <b>đã sắp xếp theo cột JOIN</b>. Bảng users đang ở thứ tự chèn (3, 1, 4, 2) nên phải sắp lại.
              Mô phỏng dùng sắp xếp chèn và đếm thật: {su.cmp} phép so sánh. Database thật dùng quicksort trong RAM hoặc external merge
              sort ra đĩa, khoảng N·log N.
            </p>
            <p className="muted">
              Nếu cột đã có index B-tree, dữ liệu đọc qua index đã có thứ tự sẵn và bước sắp xếp này miễn phí (bài{' '}
              <a href="#/lesson/indexing">Index</a>).
            </p>
          </>
        ),
        code: 'join:@sort',
        log: log.os(`sort users: ${su.cmp} so sánh`),
      },
      () => {
        s.uOrder = su.order;
        s.uHl = [];
        s.extra += su.cmp;
        s.msg = `users sau khi sắp: ${su.order.map((i) => USERS[i].id).join(', ')}`;
        s.msgTone = 'kernel';
      },
    );
    r.step(
      {
        title: `SORT orders theo user_id (${so.cmp} phép so sánh)`,
        note: (
          <p>
            Tương tự với orders. Sau bước này, các đơn cùng user_id nằm <b>liền nhau</b> (102 và 104 cùng là user 1). Tổng chi phí sắp xếp:{' '}
            {su.cmp + so.cmp} phép so sánh, nhiều hơn cả phần merge sắp tới. Với bảng nhỏ, sắp xếp chiếm phần lớn công sức.
          </p>
        ),
        code: 'join:@sort-call',
        log: log.os(`sort orders: ${so.cmp} so sánh`),
      },
      () => {
        s.oOrder = so.order;
        s.extra += so.cmp;
        s.msg = `orders sau khi sắp: ${so.order.map((i) => ORDERS[i].uid).join(', ')}`;
      },
    );
    let i = 0;
    let j = 0;
    let first = true;
    while (i < su.order.length && j < so.order.length) {
      const ui = su.order[i];
      const oi = so.order[j];
      const a = USERS[ui].id;
      const b = ORDERS[oi].uid;
      const rel = a === b ? 'eq' : a < b ? 'lt' : 'gt';
      const ci = i;
      const cj = j;
      let note: ReactNode;
      if (first)
        note = (
          <>
            <p>
              MERGE: hai con trỏ <b>i</b> (users) và <b>j</b> (orders) đều bắt đầu ở đầu bảng. So {a} với {b}: bằng nhau nên xuất một hàng,
              rồi tăng <b>j</b> (vì có thể còn đơn khác của cùng user này). Con trỏ chỉ đi tới, không bao giờ lùi.
            </p>
            <p className="muted">
              Đơn giản hoá: cách tăng j như vậy chỉ đúng vì <code>users.id</code> là duy nhất. Khi cả hai bên đều có khoá trùng, merge join
              thật phải "đánh dấu" đầu nhóm bên trong và quay lại đó cho từng hàng trùng bên ngoài (mark/restore).
            </p>
          </>
        );
      else if (rel === 'eq') note = <p>{a} = {b}: xuất hàng ({USERS[ui].name}, {ORDERS[oi].id}), tăng j.</p>;
      else if (rel === 'lt')
        note = (
          <p>
            {a} &lt; {b}: user {a} không thể khớp đơn nào phía sau (vì orders đã sắp tăng dần), nên tăng <b>i</b> sang user kế tiếp.
            {USERS[ui].id === 4 && ' Dũng (id 4) không có đơn nào; ta biết điều đó chỉ sau 1 phép so sánh.'}
          </p>
        );
      else
        note = (
          <p>
            {a} &gt; {b}: đơn này nhỏ hơn mọi user còn lại, không ai khớp, tăng <b>j</b>.
          </p>
        );
      r.step(
        {
          title: `MERGE i→${a}, j→${b}: ${rel === 'eq' ? 'bằng → xuất, j++' : rel === 'lt' ? `${a} < ${b} → i++` : `${a} > ${b} → j++`}`,
          note,
          code: rel === 'eq' ? 'join:@eq' : rel === 'lt' ? 'join:@lt' : 'join:@gt',
          log: rel === 'eq' ? log.ok(`(${a}, ${ORDERS[oi].id}) khớp`) : undefined,
        },
        () => {
          s.uMark = { [ui]: 'i▶' };
          s.oMark = { [oi]: 'j▶' };
          s.uHl = [ci];
          s.oHl = [cj];
          compare(ui, oi);
        },
      );
      first = false;
      if (rel === 'eq') j++;
      else if (rel === 'lt') i++;
      else j++;
    }
    const iEnd = i >= su.order.length;
    r.step(
      {
        title: `${iEnd ? 'i' : 'j'} chạy hết bảng: dừng`,
        note: (
          <p>
            {iEnd
              ? `Con trỏ i đã đi qua hết users. Các đơn còn lại (đơn ${so.order
                  .slice(j)
                  .map((k) => ORDERS[k].id)
                  .join(', ')}) không thể khớp ai, nên dừng luôn mà không cần so.`
              : 'Con trỏ j đã đi qua hết orders, các user còn lại không có đơn. Dừng.'}{' '}
            Mỗi bảng chỉ được đọc đúng một lượt.
          </p>
        ),
        code: 'join:@loop',
      },
      () => {
        s.uMark = {};
        s.oMark = {};
        s.uHl = [];
        s.oHl = [];
        s.curCell = null;
        s.fresh = [];
        s.msg = 'Hết vòng while.';
        s.msgTone = 'kernel';
      },
    );
  }

  const c = COSTS[algo];
  r.step(
    {
      title: `Xong: ${s.result.length} hàng, ${c.cmp} phép so sánh${c.extra ? ` + ${c.extra} ${algo === 'hash' ? 'lần chèn' : 'so sánh khi sort'}` : ''}`,
      note: (
        <>
          <p>
            Cả ba thuật toán đều ra đúng 5 hàng. Khác nhau ở chi phí: nested loop {COSTS.nested.cmp} so sánh; hash join {COSTS.hash.extra} lần
            chèn + {COSTS.hash.cmp} so sánh; sort-merge {COSTS.merge.extra} (sort) + {COSTS.merge.cmp} (merge).
          </p>
          <p>
            Với 4 và 6 hàng, chênh lệch nhỏ. Với hai bảng <b>1 triệu</b> hàng: nested loop ≈ 10<sup>12</sup> phép so sánh (hàng giờ), hash
            join ≈ 2 triệu thao tác, sort-merge ≈ 40 triệu (sort) hoặc ≈ 2 triệu nếu dữ liệu đã có thứ tự. Thử đổi <b>Thuật toán</b> ở tab Thử
            nghiệm và nhìn hình dạng các ô được chạm trong ma trận.
          </p>
        </>
      ),
      code:
        algo === 'nested' ? 'join:@nl' : algo === 'hash' ? 'join:@hash' : 'join:@merge',
      log: log.ok(`${ALGO_NAME[algo]}: ${s.result.length} hàng, ${c.cmp + c.extra} thao tác`),
    },
    () => {
      s.uMark = {};
      s.oMark = {};
      s.uHl = [];
      s.oHl = [];
      s.curCell = null;
      s.fresh = [];
      s.bucketHl = null;
      s.done = true;
      s.msg = `Hoàn tất: ${s.cmp} phép so sánh trong ma trận.`;
      s.msgTone = 'ok';
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

/** Trục ma trận: user theo id tăng dần, order theo user_id tăng dần → cặp khớp nằm trên một "đường chéo" */
const ROW_U = USERS.map((_, i) => i).sort((a, b) => USERS[a].id - USERS[b].id);
const COL_O = ORDERS.map((_, i) => i).sort((a, b) => ORDERS[a].uid - ORDERS[b].uid || ORDERS[a].id - ORDERS[b].id);

const MX = 318;
const MY = 108;
const CW = 46;
const CH = 30;

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const algo = parseAlgo(inputs);
  const maxCost = Math.max(...Object.values(COSTS).map((c) => c.cmp + c.extra));
  const ink = (t: string) => `var(--c-${t})`;

  return (
    <Stage label={`Mô phỏng ${ALGO_NAME[algo]}`}>
      <Label x={20} y={30} size={20} weight={700}>
        {ALGO_NAME[algo]}
      </Label>
      <Label x={940} y={30} size={14} tone="muted" anchor="end" mono>
        users ⋈ orders ON u.id = o.user_id
      </Label>

      <Html x={20} y={44} w={230} h={160}>
        <MiniTable
          title="users"
          tone="app"
          head={['', 'id', 'name']}
          rows={s.uOrder.map((ui) => [<b key="m">{s.uMark[ui] ?? ''}</b>, USERS[ui].id, USERS[ui].name])}
          highlight={s.uHl}
        />
      </Html>
      <Html x={20} y={214} w={230} h={210}>
        <MiniTable
          title="orders"
          tone="net"
          head={['', 'id', 'user_id']}
          rows={s.oOrder.map((oi) => [<b key="m">{s.oMark[oi] ?? ''}</b>, ORDERS[oi].id, ORDERS[oi].uid])}
          highlight={s.oHl}
        />
      </Html>

      {/* Ma trận so sánh */}
      <Label x={268} y={62} size={15} weight={600}>
        Ma trận cặp (user, order): ô được tô = đã so sánh
      </Label>
      {COL_O.map((oi, c) => (
        <g key={oi}>
          <text x={MX + c * (CW + 4) + CW / 2} y={MY - 22} textAnchor="middle" fontSize={11.5} className="mono">
            {ORDERS[oi].id}
          </text>
          <text x={MX + c * (CW + 4) + CW / 2} y={MY - 8} textAnchor="middle" fontSize={11} className="mono" style={{ fill: 'var(--muted)' }}>
            uid {ORDERS[oi].uid}
          </text>
        </g>
      ))}
      {ROW_U.map((ui, rr) => (
        <g key={ui}>
          <text x={MX - 8} y={MY + rr * (CH + 4) + 20} textAnchor="end" fontSize={11.5} className="mono">
            id {USERS[ui].id}
          </text>
          {COL_O.map((oi, c) => {
            const key = `${ui}-${oi}`;
            const st = s.cells[key];
            const cur = s.curCell === key;
            const match = USERS[ui].id === ORDERS[oi].uid;
            const tone = st === 'y' ? 'ok' : st === 'n' ? 'kernel' : 'muted';
            return (
              <g key={oi} className={`tone-${tone}`}>
                <rect
                  x={MX + c * (CW + 4)}
                  y={MY + rr * (CH + 4)}
                  width={CW}
                  height={CH}
                  rx={5}
                  style={{
                    fill: st ? 'var(--tone-bg)' : 'transparent',
                    stroke: cur ? 'var(--c-danger)' : st ? 'var(--tone)' : 'var(--line-2)',
                    strokeWidth: cur ? 3 : 1.2,
                    strokeDasharray: st ? undefined : '3 3',
                    transition: 'fill .3s',
                  }}
                />
                <text
                  x={MX + c * (CW + 4) + CW / 2}
                  y={MY + rr * (CH + 4) + 20}
                  textAnchor="middle"
                  fontSize={14}
                  style={{ fill: st ? 'var(--tone)' : 'var(--line-2)' }}
                >
                  {st === 'y' ? '✓' : st === 'n' ? '✗' : match && s.done ? '○' : '·'}
                </text>
              </g>
            );
          })}
        </g>
      ))}

      {/* Bảng phụ theo thuật toán */}
      <Html x={268} y={250} w={372} h={176}>
        {algo === 'hash' && s.buckets ? (
          <MiniTable
            title="Hash table trong RAM (build từ users)"
            tone="dns"
            head={['bucket', 'khoá rơi vào', 'các user']}
            rows={s.buckets.map((b, i) => [
              `b${i}`,
              `id % 3 = ${i}`,
              b.length ? b.map((ui) => `${USERS[ui].id} ${USERS[ui].name}`).join(' → ') : '(trống)',
            ])}
            highlight={s.bucketHl !== null ? [s.bucketHl] : []}
          />
        ) : (
          <div className="minitable tone-dns" style={{ padding: '6px 12px', fontSize: 14.5, lineHeight: 1.5 }}>
            {algo === 'nested' && (
              <>
                <div style={{ marginBottom: 4 }}>
                  <b>Vòng lặp lồng nhau</b>
                </div>
                <div className="mono" style={{ fontFamily: 'var(--mono)', fontSize: 12.5 }}>
                  for u in users: &nbsp;&nbsp;# 4 lần
                  <br />
                  &nbsp;&nbsp;for o in orders: # 6 lần mỗi u
                </div>
                <div style={{ marginTop: 6 }}>
                  Tổng = 4 × 6 = <b>24</b> ô, chạm <b>mọi</b> ô.
                </div>
                <div style={{ color: 'var(--muted)', fontSize: 13.5 }}>Bảng trong (orders) bị đọc lại 4 lần.</div>
              </>
            )}
            {algo === 'hash' && (
              <>
                <div>
                  <b>Hash table</b> sẽ được dựng ở bước sau.
                </div>
              </>
            )}
            {algo === 'merge' && (
              <>
                <div style={{ marginBottom: 4 }}>
                  <b>Luật của merge</b> (hai bảng đã sắp xếp)
                </div>
                <div style={{ fontSize: 14 }}>
                  u.id = user_id → xuất, j++
                  <br />
                  u.id &lt; user_id → i++
                  <br />
                  u.id &gt; user_id → j++
                </div>
                <div style={{ color: 'var(--muted)', fontSize: 13.5, marginTop: 4 }}>
                  i, j chỉ tiến, nên tối đa N + M bước. Ô được chạm tạo thành "bậc thang".
                </div>
              </>
            )}
          </div>
        )}
      </Html>

      <Html x={660} y={44} w={280} h={196}>
        <MiniTable
          title={`Kết quả (${s.result.length} hàng)`}
          tone="ok"
          head={['u.id', 'name', 'order']}
          rows={s.result.map(([ui, oi]) => [USERS[ui].id, USERS[ui].name, ORDERS[oi].id])}
          highlight={s.fresh}
          empty="(chưa có)"
        />
      </Html>

      {/* Thanh chi phí */}
      <Html x={660} y={250} w={280} h={176}>
        <div className="minitable tone-muted" style={{ padding: '6px 12px' }}>
          <div style={{ fontSize: 15, marginBottom: 4 }}>Chi phí (thao tác)</div>
          {(['nested', 'hash', 'merge'] as Algo[]).map((a) => {
            const total = COSTS[a].cmp + COSTS[a].extra;
            const now = a === algo ? s.cmp + s.extra : total;
            return (
              <div key={a} style={{ marginBottom: 6, opacity: a === algo ? 1 : 0.6 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13.5 }}>
                  <span>{ALGO_NAME[a]}</span>
                  <span className="mono" style={{ fontFamily: 'var(--mono)', fontSize: 12 }}>
                    {a === algo ? `${now} / ${total}` : total}
                  </span>
                </div>
                <div style={{ height: 8, borderRadius: 4, background: 'var(--line-2)', position: 'relative', overflow: 'hidden' }}>
                  <div
                    style={{
                      position: 'absolute',
                      inset: 0,
                      width: `${(now / maxCost) * 100}%`,
                      background: a === algo ? ink('app') : ink('muted'),
                      transition: 'width .4s',
                    }}
                  />
                </div>
              </div>
            );
          })}
          <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
            hash: chèn + so · merge: sort + so
          </div>
        </div>
      </Html>

      <Html x={20} y={440} w={920} h={80}>
        <div
          className={`minitable tone-${s.msgTone}`}
          style={{ padding: '8px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}
        >
          <span className="mono" style={{ fontFamily: 'var(--mono)', fontSize: 14 }}>
            {s.msg || 'Chọn thuật toán ở tab Thử nghiệm.'}
          </span>
          <span style={{ fontSize: 15, whiteSpace: 'nowrap' }}>
            so sánh: <b className="mono">{s.cmp}</b>
            {s.extra ? (
              <>
                {' '}
                · {algo === 'hash' ? 'chèn' : 'sort'}: <b className="mono">{s.extra}</b>
              </>
            ) : null}
          </span>
        </div>
      </Html>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần nhiều thuật toán JOIN?</h2>
      <p>
        SQL là ngôn ngữ khai báo: bạn mô tả kết quả, planner chọn cách tính. Với JOIN, lựa chọn đó có thể là khác biệt giữa vài mili giây và
        vài giờ. Không thuật toán nào thắng mọi trường hợp; planner ước lượng số hàng mỗi bảng, có index hay không, bộ nhớ còn bao nhiêu, rồi
        chọn cái rẻ nhất.
      </p>

      <h2>Ba thuật toán</h2>
      <table>
        <thead>
          <tr>
            <th>Thuật toán</th>
            <th>Chi phí</th>
            <th>Cần gì</th>
            <th>Thắng khi</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Nested loop</td>
            <td>N × M (hoặc N × log M nếu bảng trong có index)</td>
            <td>Không cần gì</td>
            <td>Bảng ngoài rất nhỏ, bảng trong có index trên cột JOIN; điều kiện không phải dấu bằng</td>
          </tr>
          <tr>
            <td>Hash join</td>
            <td>N + M</td>
            <td>Bộ nhớ chứa hash table của bảng nhỏ; điều kiện phải là dấu bằng</td>
            <td>Hai bảng lớn, không có thứ tự sẵn, JOIN bằng =</td>
          </tr>
          <tr>
            <td>Sort-merge</td>
            <td>N log N + M log M + (N + M)</td>
            <td>Dữ liệu sắp xếp (hoặc sắp tại chỗ); trong PostgreSQL điều kiện cũng phải là dấu bằng</td>
            <td>Cả hai đã có thứ tự (index, hoặc kết quả bước trước đã sort); dữ liệu quá lớn cho hash</td>
          </tr>
        </tbody>
      </table>
      <p>
        <b>MySQL khác PostgreSQL:</b> MySQL chỉ có nested loop (kèm block nested loop) cho tới 8.0.18 mới có hash join, và không có merge
        join. Vì vậy với MySQL, index trên cột JOIN gần như là bắt buộc.
      </p>

      <h2>Nested loop không phải lúc nào cũng tệ</h2>
      <p>
        <b>Index nested loop</b>: nếu <code>orders.user_id</code> có index B-tree, vòng trong không quét cả bảng mà tra index, tốn khoảng log M.
        Với <code>WHERE u.id = 42</code> (vòng ngoài chỉ 1 hàng), đây là kế hoạch nhanh nhất. Đó là lý do nên đánh index cho cột khoá ngoại
        (bài <a href="#/lesson/indexing">Index</a>, <a href="#/lesson/btree">B-tree</a>).
      </p>
      <pre>
        <code>{`EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM users u JOIN orders o ON o.user_id = u.id
WHERE u.id = 42;
--  Nested Loop  (actual rows=7 loops=1)
--    ->  Index Scan using users_pkey on users u  (actual rows=1 loops=1)
--          Index Cond: (id = 42)
--    ->  Index Scan using idx_orders_user on orders o  (actual rows=7 loops=1)
--          Index Cond: (user_id = 42)
--  Buffers: shared hit=12`}</code>
      </pre>
      <p>
        Đọc nested loop thì nhìn <code>loops=</code> của nhánh trong: số lần nó chạy = số hàng của nhánh ngoài. Thời gian và số hàng hiển thị
        là <i>trung bình mỗi lần</i>, nhân với loops mới ra tổng.
      </p>

      <h2>Hash join khi không đủ bộ nhớ</h2>
      <p>
        Hash table được phép dùng tới <code>work_mem</code> × <code>hash_mem_multiplier</code> (mặc định 2.0 từ PostgreSQL 15). Không vừa thì
        database chia cả hai bảng thành nhiều phần theo hash, ghi tạm ra đĩa, rồi join từng cặp phần (grace hash join). Vẫn đúng, nhưng chậm
        đi nhiều. Trong <code>EXPLAIN ANALYZE</code>, để ý dòng <code>Batches: 4</code> thay vì <code>Batches: 1</code>. Đừng tăng{' '}
        <code>work_mem</code> toàn cục quá tay: mỗi node sort/hash của <i>mỗi</i> kết nối đều có thể dùng ngần ấy.
      </p>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Thống kê sai.</b> Planner ước lượng 10 hàng nên chọn nested loop, thực tế 10 triệu (trong EXPLAIN ANALYZE: <code>rows=10</code>{' '}
          so với <code>actual rows=10000000</code>). Chạy <code>ANALYZE</code>; với cột tương quan nhau, cân nhắc{' '}
          <code>CREATE STATISTICS</code>.
        </li>
        <li>
          <b>JOIN trên biểu thức.</b> <code>ON lower(a.email) = b.email</code> làm mất khả năng dùng index trên cột gốc; cần index trên biểu
          thức.
        </li>
        <li>
          <b>Kiểu dữ liệu lệch.</b> PostgreSQL báo lỗi khi so <code>int</code> với <code>text</code> nếu không ép kiểu; ép kiểu phía cột
          có index thì index thành vô dụng. MySQL thì lặng lẽ ép kiểu từng hàng (ví dụ <code>varchar</code> so với số), index cũng không dùng
          được. Giữ cột khoá ngoại cùng kiểu với khoá chính.
        </li>
        <li>
          <b>Ép thuật toán bằng tay ở production.</b> <code>SET enable_hashjoin = off</code> chỉ để thử nghiệm. Sửa gốc rễ: index, thống
          kê, hoặc viết lại truy vấn.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`EXPLAIN ANALYZE
SELECT * FROM users u JOIN orders o ON o.user_id = u.id;
--  Hash Join  (actual rows=...)
--    Hash Cond: (o.user_id = u.id)
--    -> Seq Scan on orders o
--    -> Hash  (Buckets: 1024  Batches: 1)
--         -> Seq Scan on users u

-- Ép thử thuật toán khác (chỉ để học, đừng dùng ở production)
SET enable_hashjoin = off;   -- rồi chạy lại EXPLAIN`}</code>
      </pre>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'join-algorithms',
  section: 'db',
  order: 503,
  level: 'Middle',
  title: 'Thuật toán JOIN: nested loop, hash, merge',
  short: 'Thuật toán JOIN',
  summary: 'Database thực sự ghép bảng thế nào bên dưới, và khi nào mỗi thuật toán thắng.',
  code: [{ name: 'join', lang: 'go', source: '', variants: JOIN, caption: 'Ba cách thực thi cùng một INNER JOIN' }],
  inputs: [
    {
      key: 'algo',
      label: 'Thuật toán',
      type: 'select',
      options: [
        { value: 'nested', label: 'Nested loop: so mọi cặp' },
        { value: 'hash', label: 'Hash join: build + probe' },
        { value: 'merge', label: 'Sort-merge: sắp xếp rồi trộn' },
      ],
    },
  ],
  defaults: { algo: 'hash' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'users' },
    { tone: 'net', label: 'orders' },
    { tone: 'ok', label: 'Cặp khớp' },
    { tone: 'kernel', label: 'Đã so, không khớp' },
    { tone: 'dns', label: 'Cấu trúc phụ (hash table, luật merge)' },
  ],
};

export default lesson;
