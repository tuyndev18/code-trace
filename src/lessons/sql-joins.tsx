import type { ReactNode } from 'react';
import type { CodeFile, Lesson, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Html, Label, MiniTable, Pill, Stage, Wire } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Kind = 'inner' | 'left' | 'right' | 'full';

interface User {
  id: number;
  name: string;
}
interface Order {
  id: number;
  uid: number;
  total: number;
}

const USERS: User[] = [
  { id: 1, name: 'An' },
  { id: 2, name: 'Bình' },
  { id: 3, name: 'Chi' },
  { id: 4, name: 'Dũng' },
];

const ORDERS: Order[] = [
  { id: 101, uid: 1, total: 50 },
  { id: 102, uid: 3, total: 70 },
  { id: 103, uid: 1, total: 30 },
  { id: 104, uid: 5, total: 20 },
];

interface ResRow {
  uid: number | null;
  name: string | null;
  oid: number | null;
  total: number | null;
}

interface S {
  /** 0 giới thiệu, 1 duyệt users, 2 lượt 2 tìm order mồ côi, 3 xong */
  phase: number;
  curU: number | null;
  /** Kết quả so sánh ON của hàng users đang xét với từng order: '' chưa so, 'y' khớp, 'n' không khớp */
  cmp: string[];
  /** Order đang xét ở lượt 2 */
  curO: number | null;
  /** Mỗi order đã từng khớp chưa */
  matched: boolean[];
  /** Số cặp tìm được của từng user (null = chưa xét) */
  pairs: (number | null)[];
  /** User bị loại khỏi kết quả (INNER/RIGHT) */
  dropped: number[];
  result: ResRow[];
  fresh: number[];
}

const KIND_SQL: Record<Kind, string> = { inner: 'INNER', left: 'LEFT', right: 'RIGHT', full: 'FULL' };

const SQL = `SELECT u.id, u.name, o.id AS order_id, o.total
FROM users AS u
LEFT JOIN orders AS o     -- thử đổi: INNER / RIGHT / FULL
  ON u.id = o.user_id;
`;

const JOIN: CodeFile['variants'] = {
  go: {
    file: 'join.go',
    source: `func join(users []User, orders []Order, kind string) []Row {
	var result []Row
	matched := map[int]bool{}         // order nào đã có cặp
	for _, u := range users {         // duyệt bảng trái «outer»
		found := false «found»
		for _, o := range orders {    // so với mọi hàng bảng phải «inner»
			if u.ID == o.UserID {     // điều kiện ON «cond»
				result = append(result, Row{U: &u, O: &o}) «match»
				matched[o.ID] = true «match»
				found = true «match»
			}
		}
		if !found && (kind == "LEFT" || kind == "FULL") { «keep-left»
			result = append(result, Row{U: &u}) // giữ u, cột orders = NULL «null-left»
		}
	}
	if kind == "RIGHT" || kind == "FULL" { «right»
		for _, o := range orders {    // lượt 2: order chưa có cặp «right-loop»
			if !matched[o.ID] { «right-loop»
				result = append(result, Row{O: &o}) // cột users = NULL «null-right»
			}
		}
	}
	return result «ret»
}
`,
  },
  node: {
    file: 'join.ts',
    source: `function join(users: User[], orders: Order[], kind: JoinKind): Row[] {
  const result: Row[] = [];
  const matched = new Set<number>();     // order nào đã có cặp
  for (const u of users) {               // duyệt bảng trái «outer»
    let found = false; «found»
    for (const o of orders) {            // so với mọi hàng bảng phải «inner»
      if (u.id === o.userId) {           // điều kiện ON «cond»
        result.push({ u, o }); «match»
        matched.add(o.id); «match»
        found = true; «match»
      }
    }
    if (!found && (kind === "LEFT" || kind === "FULL")) «keep-left»
      result.push({ u, o: null });       // giữ u, cột orders = NULL «null-left»
  }
  if (kind === "RIGHT" || kind === "FULL") { «right»
    for (const o of orders)              // lượt 2: order chưa có cặp «right-loop»
      if (!matched.has(o.id)) «right-loop»
        result.push({ u: null, o });     // cột users = NULL «null-right»
  }
  return result; «ret»
}
`,
  },
  java: {
    file: 'Join.java',
    source: `static List<Row> join(List<User> users, List<Order> orders, Kind kind) {
  List<Row> result = new ArrayList<>();
  Set<Integer> matched = new HashSet<>();     // order nào đã có cặp
  for (User u : users) {                      // duyệt bảng trái «outer»
    boolean found = false; «found»
    for (Order o : orders) {                  // so với mọi hàng bảng phải «inner»
      if (u.id() == o.userId()) {             // điều kiện ON «cond»
        result.add(new Row(u, o)); «match»
        matched.add(o.id()); «match»
        found = true; «match»
      }
    }
    if (!found && (kind == LEFT || kind == FULL)) «keep-left»
      result.add(new Row(u, null));           // giữ u, cột orders = NULL «null-left»
  }
  if (kind == RIGHT || kind == FULL) { «right»
    for (Order o : orders)                    // lượt 2: order chưa có cặp «right-loop»
      if (!matched.contains(o.id())) «right-loop»
        result.add(new Row(null, o));         // cột users = NULL «null-right»
  }
  return result; «ret»
}
`,
  },
  csharp: {
    file: 'Join.cs',
    source: `static List<Row> Join(List<User> users, List<Order> orders, JoinKind kind) {
    var result = new List<Row>();
    var matched = new HashSet<int>();         // order nào đã có cặp
    foreach (var u in users) {                // duyệt bảng trái «outer»
        var found = false; «found»
        foreach (var o in orders) {           // so với mọi hàng bảng phải «inner»
            if (u.Id == o.UserId) {           // điều kiện ON «cond»
                result.Add(new Row(u, o)); «match»
                matched.Add(o.Id); «match»
                found = true; «match»
            }
        }
        if (!found && kind is JoinKind.Left or JoinKind.Full) «keep-left»
            result.Add(new Row(u, null));     // giữ u, cột orders = NULL «null-left»
    }
    if (kind is JoinKind.Right or JoinKind.Full) { «right»
        foreach (var o in orders)             // lượt 2: order chưa có cặp «right-loop»
            if (!matched.Contains(o.Id)) «right-loop»
                result.Add(new Row(null, o)); // cột users = NULL «null-right»
    }
    return result; «ret»
}
`,
  },
  rust: {
    file: 'join.rs',
    source: `fn join<'a>(users: &'a [User], orders: &'a [Order], kind: Kind) -> Vec<Row<'a>> {
    let mut result = Vec::new();
    let mut matched = HashSet::new();         // order nào đã có cặp
    for u in users {                          // duyệt bảng trái «outer»
        let mut found = false; «found»
        for o in orders {                     // so với mọi hàng bảng phải «inner»
            if u.id == o.user_id {            // điều kiện ON «cond»
                result.push(Row(Some(u), Some(o))); «match»
                matched.insert(o.id); «match»
                found = true; «match»
            }
        }
        if !found && matches!(kind, Kind::Left | Kind::Full) { «keep-left»
            result.push(Row(Some(u), None));  // giữ u, cột orders = NULL «null-left»
        }
    }
    if matches!(kind, Kind::Right | Kind::Full) { «right»
        for o in orders {                     // lượt 2: order chưa có cặp «right-loop»
            if !matched.contains(&o.id) { «right-loop»
                result.push(Row(None, Some(o))); // cột users = NULL «null-right»
            }
        }
    }
    result «ret»
}
`,
  },
};

const keepLeft = (k: Kind) => k === 'left' || k === 'full';
const keepRight = (k: Kind) => k === 'right' || k === 'full';

function expectedCount(k: Kind) {
  let n = 0;
  const matched = new Set<number>();
  for (const u of USERS) {
    const m = ORDERS.filter((o) => o.uid === u.id);
    m.forEach((o) => matched.add(o.id));
    n += m.length ? m.length : keepLeft(k) ? 1 : 0;
  }
  if (keepRight(k)) n += ORDERS.filter((o) => !matched.has(o.id)).length;
  return n;
}

function build(inputs: Record<string, unknown>) {
  const kind = (String(inputs.kind ?? 'left') as Kind) in KIND_SQL ? (String(inputs.kind ?? 'left') as Kind) : 'left';
  const K = KIND_SQL[kind];

  const r = recorder<S>({
    phase: 0,
    curU: null,
    cmp: ORDERS.map(() => ''),
    curO: null,
    matched: ORDERS.map(() => false),
    pairs: USERS.map(() => null),
    dropped: [],
    result: [],
    fresh: [],
  });
  const s = r.state;

  r.step({
    title: 'Hai bảng: users và orders',
    note: (
      <>
        <p>
          Bảng <code>users</code> có 4 người. Bảng <code>orders</code> có 4 đơn hàng, mỗi đơn ghi <code>user_id</code> của người mua. Dữ liệu
          của một đơn hàng hoàn chỉnh nằm ở <b>hai nơi</b>: tên người ở bảng này, số tiền ở bảng kia. JOIN là cách ghép chúng lại.
        </p>
        <p className="muted">
          Để ý hai chỗ "lệch": Bình (id 2) và Dũng (id 4) chưa mua gì; đơn 104 lại ghi user_id = 5, một người không có trong users. Bốn
          kiểu JOIN khác nhau chính ở cách xử lý những hàng lệch này.
        </p>
      </>
    ),
    code: 'query.sql:1-2',
    log: log.app(`users: 4 hàng · orders: 4 hàng`),
  });

  r.step({
    title: `${K} JOIN: điều kiện ON quyết định ai ghép với ai`,
    note: (
      <>
        <p>
          <code>ON u.id = o.user_id</code> là một phép thử cho <b>từng cặp</b> (user, order). Cặp nào cho kết quả đúng thì thành một hàng
          trong kết quả. Một user có thể khớp nhiều order, nên kết quả có thể <b>nhiều hàng hơn</b> bảng gốc.
        </p>
        <p>
          {kind === 'inner' && 'INNER JOIN chỉ giữ các cặp khớp. Hàng nào không tìm được cặp sẽ biến mất khỏi kết quả.'}
          {kind === 'left' && 'LEFT JOIN giữ mọi hàng của bảng trái (users). Người không có đơn nào vẫn có mặt, cột của orders được điền NULL.'}
          {kind === 'right' &&
            'RIGHT JOIN giữ mọi hàng của bảng phải (orders). Đơn không tìm được người mua vẫn có mặt, cột của users được điền NULL.'}
          {kind === 'full' && 'FULL OUTER JOIN giữ tất cả: cặp khớp, user không có đơn, và đơn không có user. Phía thiếu được điền NULL.'}{' '}
          Hình Venn phía trên cho thấy vùng được giữ.
        </p>
      </>
    ),
    code: 'query.sql:3-4',
    log: log.app(`${K} JOIN orders ON u.id = o.user_id`),
  });

  USERS.forEach((u, ui) => {
    const matches = ORDERS.map((o, oi) => (o.uid === u.id ? oi : -1)).filter((i) => i >= 0);

    if (ui === 0) {
      // Hàng đầu tiên: đi chậm, từng phép so sánh
      r.step(
        {
          title: `Lấy hàng đầu tiên của users: ${u.name} (id = ${u.id})`,
          note: (
            <p>
              Database (ở dạng đơn giản nhất) duyệt bảng trái từng hàng. Với mỗi hàng, nó đi qua <b>toàn bộ</b> bảng phải để thử điều kiện
              ON. Xem cách nó làm với {u.name} trước, từng phép so sánh một.
            </p>
          ),
          code: 'join:@outer,@found',
          log: log.os(`scan users → id=${u.id}`),
        },
        () => {
          s.phase = 1;
          s.curU = ui;
          s.cmp = ORDERS.map(() => '');
          s.fresh = [];
        },
      );
      ORDERS.forEach((o, oi) => {
        const ok = o.uid === u.id;
        r.step(
          {
            title: `${u.id} = ${o.uid}? ${ok ? 'Khớp → thêm 1 hàng' : 'Không khớp'}`,
            note: ok ? (
              <p>
                Đơn {o.id} có <code>user_id = {o.uid}</code>, bằng <code>u.id = {u.id}</code>. Điều kiện ON đúng, nên database ghép hàng của{' '}
                {u.name} với hàng của đơn {o.id} thành <b>một hàng mới</b> trong kết quả.
              </p>
            ) : (
              <p>
                Đơn {o.id} thuộc user {o.uid}, không phải {u.id}. Điều kiện ON sai, cặp này bị bỏ qua. Chưa có gì được thêm vào kết quả.
              </p>
            ),
            code: ok ? 'join:@inner,@cond,@match' : 'join:@inner,@cond',
            log: ok ? log.ok(`(${u.id}, ${o.id}) khớp → +1 hàng`) : log.os(`(${u.id}, ${o.id}) bỏ qua`),
          },
          () => {
            s.cmp[oi] = ok ? 'y' : 'n';
            s.fresh = [];
            if (ok) {
              s.matched[oi] = true;
              s.result.push({ uid: u.id, name: u.name, oid: o.id, total: o.total });
              s.fresh = [s.result.length - 1];
            }
          },
        );
      });
      r.step(
        {
          title: `${u.name} xong: ${matches.length} cặp, mất ${ORDERS.length} phép so sánh`,
          note: (
            <p>
              {u.name} có {matches.length} đơn nên sinh ra {matches.length} hàng kết quả. Tên "{u.name}" bị <b>lặp lại</b> ở cả hai hàng: đó là
              hành vi bình thường của JOIN, không phải lỗi. Từ đây ta tua nhanh: mỗi bước xử lý trọn một user.
            </p>
          ),
          code: 'join:@outer',
        },
        () => {
          s.pairs[ui] = matches.length;
          s.fresh = [];
        },
      );
      return;
    }

    // Các hàng sau: một bước cho mỗi user
    const added: number[] = [];
    r.step(
      {
        title: `${u.name} (id = ${u.id}): ${matches.length ? `khớp ${matches.map((i) => ORDERS[i].id).join(', ')}` : 'không khớp đơn nào'}`,
        note: matches.length ? (
          <p>
            So <code>{u.id}</code> với user_id của cả 4 đơn. Chỉ đơn {matches.map((i) => ORDERS[i].id).join(', ')} khớp, nên thêm{' '}
            {matches.length} hàng vào kết quả.
          </p>
        ) : (
          <p>
            Cả 4 phép so sánh đều sai: {u.name} chưa mua gì. Bây giờ kiểu JOIN mới bắt đầu quan trọng. Bước sau cho thấy {K} JOIN xử lý{' '}
            {u.name} thế nào.
          </p>
        ),
        code: 'join:@outer,@found,@inner,@cond,@match',
        log: matches.length ? log.ok(`id=${u.id}: ${matches.length} cặp`) : log.warn(`id=${u.id}: 0 cặp`),
      },
      () => {
        s.curU = ui;
        s.cmp = ORDERS.map((o) => (o.uid === u.id ? 'y' : 'n'));
        for (const oi of matches) {
          s.matched[oi] = true;
          s.result.push({ uid: u.id, name: u.name, oid: ORDERS[oi].id, total: ORDERS[oi].total });
          added.push(s.result.length - 1);
        }
        s.fresh = added;
        s.pairs[ui] = matches.length;
      },
    );

    if (!matches.length) {
      if (keepLeft(kind)) {
        r.step(
          {
            title: `Giữ ${u.name}, điền NULL cho các cột của orders`,
            note: (
              <p>
                {K} JOIN hứa giữ <b>mọi</b> hàng bên trái. Không có đơn nào để ghép, nên database tạo một hàng chứa dữ liệu của {u.name} và{' '}
                <b>NULL</b> ở mọi cột lấy từ orders. NULL ở đây nghĩa là "không có cặp", không phải số 0.
              </p>
            ),
            code: 'join:@keep-left,@null-left',
            log: log.app(`(${u.id}, NULL) ← đệm NULL`),
          },
          () => {
            s.result.push({ uid: u.id, name: u.name, oid: null, total: null });
            s.fresh = [s.result.length - 1];
          },
        );
      } else {
        r.step(
          {
            title: `${K} JOIN bỏ ${u.name}`,
            note: (
              <p>
                {kind === 'inner'
                  ? `INNER JOIN chỉ giữ cặp khớp. ${u.name} không có cặp nên không xuất hiện trong kết quả. Nếu bạn đang đếm "mỗi user mua bao nhiêu đơn", ${u.name} sẽ âm thầm biến mất thay vì hiện số 0.`
                  : `RIGHT JOIN chỉ bảo vệ bảng phải (orders). ${u.name} thuộc bảng trái và không có cặp, nên bị bỏ.`}
              </p>
            ),
            code: 'join:@keep-left',
            log: log.warn(`id=${u.id} bị loại khỏi kết quả`),
          },
          () => {
            s.dropped.push(ui);
            s.fresh = [];
          },
        );
      }
    }
  });

  // Lượt 2: order chưa có cặp
  const orphans = ORDERS.map((o, i) => (s.matched[i] ? -1 : i)).filter((i) => i >= 0);
  if (keepRight(kind)) {
    r.step(
      {
        title: 'Lượt 2: đơn nào chưa từng khớp?',
        note: (
          <p>
            Duyệt xong users, nhưng {K} JOIN còn hứa giữ mọi hàng của <b>orders</b>. Database xem lại tập <code>matched</code>: đơn{' '}
            {ORDERS.filter((_, i) => s.matched[i])
              .map((o) => o.id)
              .join(', ')}{' '}
            đã có mặt trong kết quả. Còn lại đơn {orphans.map((i) => ORDERS[i].id).join(', ')} chưa từng khớp với ai.
          </p>
        ),
        code: 'join:@right,@right-loop',
        log: log.os(`matched = {${ORDERS.filter((_, i) => s.matched[i]).map((o) => o.id).join(', ')}}`),
      },
      () => {
        s.phase = 2;
        s.curU = null;
        s.cmp = ORDERS.map(() => '');
        s.curO = orphans[0] ?? null;
        s.fresh = [];
      },
    );
    for (const oi of orphans) {
      const o = ORDERS[oi];
      r.step(
        {
          title: `Giữ đơn ${o.id}, điền NULL cho các cột của users`,
          note: (
            <p>
              Đơn {o.id} ghi <code>user_id = {o.uid}</code> nhưng bảng users không có id {o.uid} (có thể user đã bị xoá, hoặc thiếu khoá
              ngoại). Kết quả có một hàng với <b>u.id, u.name = NULL</b> và dữ liệu của đơn. Lưu ý: cột <code>u.id</code> là NULL, không phải{' '}
              {o.uid}, vì nó lấy từ bảng users.
            </p>
          ),
          code: 'join:@null-right',
          log: log.app(`(NULL, ${o.id}) ← đệm NULL`),
        },
        () => {
          s.curO = oi;
          s.result.push({ uid: null, name: null, oid: o.id, total: o.total });
          s.fresh = [s.result.length - 1];
        },
      );
    }
  } else {
    r.step(
      {
        title: `Đơn ${orphans.map((i) => ORDERS[i].id).join(', ')} không có chủ, ${K} JOIN bỏ qua`,
        note: (
          <p>
            Đơn {orphans.map((i) => ORDERS[i].id).join(', ')} chưa bao giờ khớp với user nào. {K} JOIN không có lượt 2 để cứu nó, nên nó không
            xuất hiện. Muốn tìm các đơn "mồ côi" như vậy, dùng RIGHT hoặc FULL JOIN rồi lọc <code>WHERE u.id IS NULL</code>.
          </p>
        ),
        code: 'join:@right',
        log: log.warn(`đơn ${orphans.map((i) => ORDERS[i].id).join(', ')} không xuất hiện`),
      },
      () => {
        s.phase = 2;
        s.curU = null;
        s.cmp = ORDERS.map(() => '');
        s.curO = orphans[0] ?? null;
        s.fresh = [];
      },
    );
  }

  const n = s.result.length;
  r.step(
    {
      title: `Kết quả: ${n} hàng`,
      note: (
        <>
          <p>
            Cùng hai bảng 4 hàng, bốn kiểu JOIN cho số hàng khác nhau: INNER {expectedCount('inner')}, LEFT {expectedCount('left')}, RIGHT{' '}
            {expectedCount('right')}, FULL {expectedCount('full')}. Phần chung luôn là 3 cặp khớp; khác nhau chỉ ở việc giữ hay bỏ hàng lệch.
          </p>
          <p>
            Thử đổi <b>Kiểu JOIN</b> trong tab Inputs và để ý các hàng NULL xuất hiện/biến mất. Bài{' '}
            <a href="#/lesson/join-algorithms">Thuật toán JOIN</a> cho thấy database thật không so từng cặp như ở đây mà dùng hash hoặc
            sort-merge để nhanh hơn.
          </p>
        </>
      ),
      code: 'join:@ret',
      log: log.ok(`${K} JOIN → ${n} hàng`),
    },
    () => {
      s.phase = 3;
      s.curU = null;
      s.curO = null;
      s.cmp = ORDERS.map(() => '');
      s.fresh = [];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const Null = () => <span style={{ color: 'var(--c-danger)', fontStyle: 'italic' }}>NULL</span>;
const v = (x: string | number | null): ReactNode => (x === null ? <Null /> : x);

function Venn({ kind }: { kind: Kind }) {
  const cx1 = 380;
  const cx2 = 455;
  const cy = 120;
  const rr = 58;
  const on = (b: boolean) => ({ fill: b ? 'var(--tone-bg)' : 'transparent', stroke: 'var(--tone)', strokeWidth: 1.8 });
  return (
    <g>
      <defs>
        <clipPath id="sqlj-clip-left">
          <circle cx={cx1} cy={cy} r={rr} />
        </clipPath>
      </defs>
      <circle cx={cx1} cy={cy} r={rr} className="tone-app" style={on(keepLeft(kind))} />
      <circle cx={cx2} cy={cy} r={rr} className="tone-net" style={on(keepRight(kind))} />
      <circle cx={cx2} cy={cy} r={rr} clipPath="url(#sqlj-clip-left)" className="tone-ok" style={{ fill: 'var(--tone)', opacity: 0.45 }} />
      <circle cx={cx1} cy={cy} r={rr} className="tone-app" style={{ fill: 'none', stroke: 'var(--tone)', strokeWidth: 1.8 }} />
      <Label x={cx1 - 66} y={52} size={14} tone="app">
        users
      </Label>
      <Label x={cx2 + 66} y={52} size={14} tone="net" anchor="end">
        orders
      </Label>
      <Label x={cx1 - 28} y={cy + 5} size={15} anchor="middle" tone={keepLeft(kind) ? 'app' : 'muted'}>
        {keepLeft(kind) ? 'giữ' : 'bỏ'}
      </Label>
      <Label x={(cx1 + cx2) / 2} y={cy + 5} size={15} anchor="middle" weight={700}>
        khớp
      </Label>
      <Label x={cx2 + 28} y={cy + 5} size={15} anchor="middle" tone={keepRight(kind) ? 'net' : 'muted'}>
        {keepRight(kind) ? 'giữ' : 'bỏ'}
      </Label>
    </g>
  );
}

function View({ frame, inputs }: ViewProps<S>) {
  const s = frame.state;
  const kind = (String(inputs.kind ?? 'left') as Kind) in KIND_SQL ? (String(inputs.kind ?? 'left') as Kind) : 'left';
  const K = KIND_SQL[kind];
  const cu = s.curU !== null ? USERS[s.curU] : null;

  const cmpCell = (o: Order, i: number): ReactNode => {
    if (s.phase === 2 && s.curO === i) return <b style={{ color: 'var(--c-danger)' }}>không ai khớp</b>;
    if (s.phase >= 2) return s.matched[i] ? <span style={{ color: 'var(--c-ok)' }}>đã khớp</span> : <span style={{ color: 'var(--muted)' }}>chưa</span>;
    if (!cu || !s.cmp[i]) return <span style={{ color: 'var(--muted)' }}>·</span>;
    return s.cmp[i] === 'y' ? (
      <b style={{ color: 'var(--c-ok)' }}>
        {cu.id} = {o.uid} ✓
      </b>
    ) : (
      <span style={{ color: 'var(--muted)' }}>
        {cu.id} ≠ {o.uid} ✗
      </span>
    );
  };

  const userState = (i: number): ReactNode => {
    if (s.curU === i && s.pairs[i] === null) return <b style={{ color: 'var(--c-app)' }}>đang xét</b>;
    if (s.pairs[i] === null) return <span style={{ color: 'var(--muted)' }}>·</span>;
    if (s.pairs[i] === 0)
      return s.dropped.includes(i) ? <span style={{ color: 'var(--c-danger)' }}>0 cặp → bỏ</span> : <span>0 cặp → NULL</span>;
    return <span style={{ color: 'var(--c-ok)' }}>{s.pairs[i]} cặp</span>;
  };

  const hlOrders =
    s.phase === 2 && s.curO !== null ? [s.curO] : s.cmp.map((c, i) => (c === 'y' ? i : -1)).filter((i) => i >= 0);

  return (
    <Stage label={`Mô phỏng ${K} JOIN`}>
      <Label x={20} y={32} size={20} weight={700}>
        {K} JOIN
      </Label>
      <Label x={132} y={31} size={14} tone="muted" mono>
        ON u.id = o.user_id
      </Label>

      <Html x={20} y={48} w={268} h={170}>
        <MiniTable
          title="users (bảng trái)"
          tone="app"
          head={['id', 'name', 'ON']}
          rows={USERS.map((u, i) => [u.id, u.name, userState(i)])}
          highlight={s.curU !== null ? [s.curU] : []}
        />
      </Html>

      <Html x={20} y={256} w={300} h={170}>
        <MiniTable
          title="orders (bảng phải)"
          tone="net"
          head={['id', 'user_id', 'total', 'so khớp']}
          rows={ORDERS.map((o, i) => [o.id, o.uid, o.total, cmpCell(o, i)])}
          highlight={hlOrders}
        />
      </Html>

      <Venn kind={kind} />

      <Html x={540} y={48} w={400} h={180}>
        <div className="minitable tone-dns" style={{ padding: '8px 12px' }}>
          <div style={{ marginBottom: 4, fontSize: 16 }}>
            <b>Đang làm gì?</b>
          </div>
          <div style={{ fontSize: 16, lineHeight: 1.45 }}>
            {s.phase === 0 && 'Chuẩn bị: thử điều kiện ON cho từng cặp (user, order).'}
            {s.phase === 1 && cu && (
              <>
                Lượt 1: lấy <b>{cu.name}</b> (id {cu.id}), so với user_id của cả 4 đơn.
              </>
            )}
            {s.phase === 2 &&
              (keepRight(kind)
                ? 'Lượt 2: tìm đơn chưa từng khớp để giữ lại (đệm NULL bên users).'
                : `${K} JOIN không có lượt 2: đơn không khớp bị bỏ.`)}
            {s.phase === 3 && `Xong. ${K} JOIN cho ${s.result.length} hàng.`}
          </div>
          <div style={{ marginTop: 8, fontSize: 14.5, color: 'var(--muted)' }}>
            Giữ hàng trái không khớp: <b style={{ color: 'var(--text)' }}>{keepLeft(kind) ? 'có' : 'không'}</b>
            <br />
            Giữ hàng phải không khớp: <b style={{ color: 'var(--text)' }}>{keepRight(kind) ? 'có' : 'không'}</b>
          </div>
        </div>
      </Html>

      <Wire from={[322, 345]} to={[372, 345]} arrow="end" tone="ok" active={s.fresh.length > 0} />

      <Html x={380} y={256} w={400} h={230}>
        <MiniTable
          title={`Kết quả ${K} JOIN (${s.result.length} hàng)`}
          tone="ok"
          head={['u.id', 'u.name', 'order_id', 'o.total']}
          rows={s.result.map((rw) => [v(rw.uid), v(rw.name), v(rw.oid), v(rw.total)])}
          highlight={s.fresh}
          empty="(chưa có hàng nào)"
        />
      </Html>

      <g>
        <Label x={800} y={276} size={15} weight={600}>
          Số hàng theo kiểu
        </Label>
        {(['inner', 'left', 'right', 'full'] as Kind[]).map((k, i) => (
          <Pill
            key={k}
            x={800}
            y={290 + i * 32}
            text={`${KIND_SQL[k].padEnd(5, ' ')} → ${expectedCount(k)}`}
            tone={k === kind ? 'ok' : 'muted'}
            solid={k === kind && s.phase === 3}
          />
        ))}
      </g>

      <Label x={20} y={518} size={15} tone="muted">
        <tspan style={{ fill: 'var(--c-danger)' }}>NULL</tspan> = "không có cặp". Nó khác 0 và khác chuỗi rỗng: NULL = NULL cũng không đúng.
      </Label>
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần JOIN?</h2>
      <p>
        Database quan hệ tách dữ liệu ra nhiều bảng để không lặp lại thông tin: tên người dùng nằm ở <code>users</code>, đơn hàng nằm ở{' '}
        <code>orders</code> và chỉ giữ <code>user_id</code>. Khi cần "đơn hàng kèm tên người mua", ta phải ghép lại. JOIN làm việc đó: nó
        xét các cặp hàng từ hai bảng và giữ những cặp thoả điều kiện <code>ON</code>.
      </p>

      <h2>Cách hoạt động (về mặt ý nghĩa)</h2>
      <ol>
        <li>Xét mọi cặp (hàng trái, hàng phải). Cặp nào thoả ON thì thành một hàng kết quả.</li>
        <li>LEFT/FULL: hàng trái không có cặp nào vẫn được giữ, các cột bên phải là NULL.</li>
        <li>RIGHT/FULL: hàng phải không có cặp nào vẫn được giữ, các cột bên trái là NULL.</li>
      </ol>
      <p>
        Đó là <i>định nghĩa</i> kết quả. Database thật không nhất thiết duyệt từng cặp; nó chọn thuật toán nhanh hơn nhưng cho cùng kết quả
        (bài <a href="#/lesson/join-algorithms">Thuật toán JOIN</a>).
      </p>

      <h2>So sánh bốn kiểu</h2>
      <table>
        <thead>
          <tr>
            <th>Kiểu</th>
            <th>Giữ cặp khớp</th>
            <th>Giữ trái lẻ</th>
            <th>Giữ phải lẻ</th>
            <th>Ví dụ bài này</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>INNER</td>
            <td>có</td>
            <td>không</td>
            <td>không</td>
            <td>3 hàng</td>
          </tr>
          <tr>
            <td>LEFT</td>
            <td>có</td>
            <td>có</td>
            <td>không</td>
            <td>5 hàng</td>
          </tr>
          <tr>
            <td>RIGHT</td>
            <td>có</td>
            <td>không</td>
            <td>có</td>
            <td>4 hàng</td>
          </tr>
          <tr>
            <td>FULL</td>
            <td>có</td>
            <td>có</td>
            <td>có</td>
            <td>6 hàng</td>
          </tr>
        </tbody>
      </table>
      <p>
        <code>A RIGHT JOIN B</code> giống hệt <code>B LEFT JOIN A</code> (chỉ khác thứ tự cột), nên nhiều team chỉ dùng LEFT cho dễ đọc.
        MySQL không có FULL JOIN; cách ghép đúng là <code>LEFT JOIN … UNION ALL</code> phần <code>RIGHT JOIN … WHERE u.id IS NULL</code>.
        Dùng <code>UNION</code> (không ALL) thì gọn nhưng sẽ gộp mất các hàng trùng hợp lệ.
      </p>

      <h2>Semi-join và anti-join: EXISTS, NOT EXISTS</h2>
      <p>
        Nhiều khi bạn không cần cột của bảng kia, chỉ cần biết "có hay không". Đừng JOIN rồi <code>DISTINCT</code> (nhân bản rồi lại gộp),
        hãy dùng <b>semi-join</b>:
      </p>
      <pre>
        <code>{`-- User đã từng mua (mỗi user đúng 1 hàng)
SELECT u.* FROM users u
WHERE EXISTS (SELECT 1 FROM orders o WHERE o.user_id = u.id);

-- User chưa mua gì: NOT EXISTS an toàn hơn NOT IN
SELECT u.* FROM users u
WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.user_id = u.id);`}</code>
      </pre>
      <p>
        Bẫy kinh điển: <code>WHERE u.id NOT IN (SELECT user_id FROM orders)</code> trả về <b>rỗng</b> nếu chỉ cần một <code>user_id</code> là
        NULL, vì <code>x NOT IN (…, NULL)</code> không bao giờ đúng. PostgreSQL chạy <code>NOT EXISTS</code> bằng <i>Hash Anti Join</i>; còn{' '}
        <code>NOT IN (subquery)</code> thường bị lập kế hoạch kém hơn nhiều.
      </p>

      <h2>JOIN trong production</h2>
      <ul>
        <li>
          <b>Index cho cột khoá ngoại.</b> PostgreSQL <b>không</b> tự tạo index cho <code>orders.user_id</code> khi khai báo FOREIGN KEY (MySQL
          InnoDB thì tự tạo). Thiếu index, lấy đơn của một user và cả <code>DELETE FROM users</code> (phải kiểm tra orders) đều quét cả bảng.
        </li>
        <li>
          <b>Gộp trước, JOIN sau.</b> JOIN một-nhiều rồi mới <code>SUM</code> dễ cộng lặp và tốn công. Tính tổng theo <code>user_id</code>{' '}
          trong subquery rồi mới JOIN với users: ít hàng hơn, đúng hơn.
        </li>
        <li>
          <b>Danh sách kèm dữ liệu liên quan.</b> Một câu JOIN (hoặc <code>WHERE user_id IN (…)</code>) tốt hơn 1 + N câu truy vấn lẻ (bài{' '}
          <a href="#/lesson/n-plus-one">N+1 query</a>).
        </li>
      </ul>

      <h2>Lỗi hay gặp</h2>
      <ul>
        <li>
          <b>Lọc bảng phải trong WHERE làm LEFT JOIN thành INNER.</b> <code>LEFT JOIN orders o ON … WHERE o.total &gt; 40</code>: các hàng
          NULL có <code>o.total</code> là NULL, so sánh với 40 không đúng, nên bị WHERE loại. Muốn giữ user không có đơn, đưa điều kiện vào{' '}
          <code>ON … AND o.total &gt; 40</code>.
        </li>
        <li>
          <b>Đếm sai vì hàng nhân bản.</b> An có 2 đơn nên xuất hiện 2 lần. <code>SUM</code> trên cột của users sau JOIN sẽ bị cộng lặp. Xem
          bài <a href="#/lesson/group-by">GROUP BY</a>.
        </li>
        <li>
          <b>COUNT(*) với LEFT JOIN.</b> Bình có 0 đơn nhưng <code>COUNT(*)</code> theo user vẫn ra 1 (hàng NULL). Dùng{' '}
          <code>COUNT(o.id)</code> để chỉ đếm giá trị khác NULL.
        </li>
        <li>
          <b>Quên điều kiện ON.</b> ON luôn đúng, <code>CROSS JOIN</code>, hoặc <code>JOIN</code> không có ON (MySQL cho phép, PostgreSQL báo
          lỗi cú pháp) cho ra tích Descartes: 4 × 4 = 16 hàng, với bảng thật là hàng tỉ.
        </li>
      </ul>

      <h2>Tự thử</h2>
      <pre>
        <code>{`-- Tìm user chưa mua gì (anti-join)
SELECT u.* FROM users u
LEFT JOIN orders o ON o.user_id = u.id
WHERE o.id IS NULL;

-- Kế hoạch thật, số hàng thật, số trang đọc (PostgreSQL)
EXPLAIN (ANALYZE, BUFFERS)
SELECT u.id, u.name, o.id, o.total
FROM users u LEFT JOIN orders o ON o.user_id = u.id;
--  Hash Right Join  (actual rows=5 loops=1)
--    Hash Cond: (o.user_id = u.id)
--    Buffers: shared hit=2
--    ->  Seq Scan on orders o  (actual rows=4 loops=1)
--    ->  Hash  (actual rows=4 loops=1)
--          ->  Seq Scan on users u  (actual rows=4 loops=1)`}</code>
      </pre>
      <p>
        Đừng ngạc nhiên khi LEFT JOIN hiện thành <i>Hash Right Join</i>: planner được đổi bên dựng hash table, kết quả vẫn y hệt. Tùy số hàng
        và index, kế hoạch có thể là <i>Hash Join</i>, <i>Nested Loop</i> hay <i>Merge Join</i> (bài{' '}
        <a href="#/lesson/join-algorithms">Thuật toán JOIN</a>). So <code>rows=</code> ước lượng với <code>actual rows</code>: lệch nhiều lần
        nghĩa là thống kê cũ, chạy <code>ANALYZE</code>. Nếu <code>orders.user_id</code> có index, JOIN cho một vài user sẽ nhanh hơn nhiều
        (bài <a href="#/lesson/indexing">Index</a>).
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'sql-joins',
  section: 'db',
  order: 501,
  level: 'Fresher',
  title: 'SQL JOIN: inner, left, right, full',
  short: 'SQL JOIN',
  summary: 'Ghép hai bảng theo điều kiện. Xem từng hàng khớp và không khớp đi đâu.',
  code: [
    { name: 'query.sql', lang: 'sql', source: SQL, caption: 'Câu truy vấn' },
    { name: 'join', lang: 'go', source: '', variants: JOIN, caption: 'Ý nghĩa của JOIN viết thành vòng lặp (không phải cách DB tối ưu)' },
  ],
  inputs: [
    {
      key: 'kind',
      label: 'Kiểu JOIN',
      type: 'select',
      options: [
        { value: 'inner', label: 'INNER JOIN: chỉ cặp khớp' },
        { value: 'left', label: 'LEFT JOIN: giữ mọi user' },
        { value: 'right', label: 'RIGHT JOIN: giữ mọi order' },
        { value: 'full', label: 'FULL JOIN: giữ tất cả' },
      ],
    },
  ],
  defaults: { kind: 'left' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Bảng trái (users)' },
    { tone: 'net', label: 'Bảng phải (orders)' },
    { tone: 'ok', label: 'Hàng kết quả / cặp khớp' },
    { tone: 'danger', label: 'NULL / bị loại' },
  ],
};

export default lesson;
