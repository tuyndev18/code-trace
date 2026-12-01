import type { ReactNode } from 'react';
import type { Lesson, Tone, ViewProps } from '../engine/types';
import { recorder, log } from '../engine/recorder';
import { Box, Html, Label, MiniTable, Pill, Stage, Wire, textWidth } from '../viz/primitives';

/* ---------------- Mô hình ---------------- */

type Phase = 'flat' | '1nf' | 'norm';
type Op = 'phone' | 'delete' | 'product' | 'bad';
type OnDel = 'restrict' | 'cascade' | 'setnull';
type Issue = 'upd' | 'ins' | 'del' | 'bad';
type IssueState = 'unknown' | 'bad' | 'ok';
type TermKind = 'cmd' | 'ok' | 'err' | 'out';

interface SheetRow {
  no: string;
  customer: string;
  phone: string;
  email: string;
  products: string;
  total: string;
  x?: boolean;
}
interface Row1 {
  no: string;
  customer: string;
  phone: string;
  email: string;
  product: string;
  qty: string;
  price: string;
  x?: boolean;
}
interface Cust {
  id: number;
  name: string;
  phone: string;
  email: string;
  x?: boolean;
}
interface Prod {
  id: number;
  name: string;
  price: number;
}
interface Ord {
  id: number;
  cid: number | null;
  day: string;
  x?: boolean;
}
interface Item {
  oid: number;
  pid: number;
  qty: number;
  price: number;
  x?: boolean;
}
type TableKey = 'sheet' | 'r1' | 'cust' | 'prod' | 'ord' | 'items';

interface S {
  phase: Phase;
  sheet: SheetRow[];
  rows1: Row1[];
  /** Bảng đã CREATE ở giai đoạn chuẩn hoá. */
  tables: string[];
  cust: Cust[];
  prod: Prod[];
  ord: Ord[];
  items: Item[];
  hl: Partial<Record<TableKey, number[]>>;
  /** Ô có vấn đề: "bảng:hàng:cột". */
  bad: string[];
  /** Dòng bị database từ chối (vẽ gạch đỏ dưới bảng). */
  rej: { table: TableKey; cells: string[] } | null;
  term: { k: TermKind; t: string }[];
  issues: Record<Issue, IssueState>;
  /** Ràng buộc đã giới thiệu: uq, fk, ck, snap. */
  cons: string[];
}

const SHEET0: SheetRow[] = [
  { no: '1', customer: 'An', phone: '0901 111 111', email: 'an@x.vn', products: 'Áo, Quần', total: '450.000' },
  { no: '2', customer: 'Bình', phone: '0902 222 222', email: 'binh@x.vn', products: 'Áo x2', total: '300.000' },
  { no: '3', customer: 'An', phone: '0901 111 111', email: 'an@x.vn', products: 'Giày', total: '500.000' },
  { no: '4', customer: 'Chi', phone: '0903 333 333', email: 'chi@x.vn', products: 'Quần', total: '300.000' },
];

const ROWS1: Row1[] = [
  { no: '1', customer: 'An', phone: '0901 111 111', email: 'an@x.vn', product: 'Áo', qty: '1', price: '150.000' },
  { no: '1', customer: 'An', phone: '0901 111 111', email: 'an@x.vn', product: 'Quần', qty: '1', price: '300.000' },
  { no: '2', customer: 'Bình', phone: '0902 222 222', email: 'binh@x.vn', product: 'Áo', qty: '2', price: '150.000' },
  { no: '3', customer: 'An', phone: '0901 111 111', email: 'an@x.vn', product: 'Giày', qty: '1', price: '500.000' },
  { no: '4', customer: 'Chi', phone: '0903 333 333', email: 'chi@x.vn', product: 'Quần', qty: '1', price: '300.000' },
];

const CUST: Cust[] = [
  { id: 1, name: 'An', phone: '0901 111 111', email: 'an@x.vn' },
  { id: 2, name: 'Bình', phone: '0902 222 222', email: 'binh@x.vn' },
  { id: 3, name: 'Chi', phone: '0903 333 333', email: 'chi@x.vn' },
];
const PROD: Prod[] = [
  { id: 1, name: 'Áo', price: 150000 },
  { id: 2, name: 'Quần', price: 300000 },
  { id: 3, name: 'Giày', price: 500000 },
];
const ORD: Ord[] = [
  { id: 1, cid: 1, day: '01/11' },
  { id: 2, cid: 2, day: '03/11' },
  { id: 3, cid: 1, day: '08/11' },
  { id: 4, cid: 3, day: '12/11' },
];
const ITEMS: Item[] = [
  { oid: 1, pid: 1, qty: 1, price: 150000 },
  { oid: 1, pid: 2, qty: 1, price: 300000 },
  { oid: 2, pid: 1, qty: 2, price: 150000 },
  { oid: 3, pid: 3, qty: 1, price: 500000 },
  { oid: 4, pid: 2, qty: 1, price: 300000 },
];

const fmt = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

const SHEET_SQL = `-- Giai đoạn 1: chép nguyên bảng tính vào database
CREATE TABLE orders_sheet (
  order_no int,
  customer text, phone text, email text,
  products text,          -- 'Áo, Quần': nhiều giá trị một ô
  total    text
);
-- Giai đoạn 2 (1NF): mỗi ô một giá trị, mỗi món một dòng
CREATE TABLE order_lines_1nf (
  order_no int,
  customer text, phone text, email text,
  product  text,
  qty      int,
  price    int
);
-- Thao tác thử trên bảng phẳng
UPDATE orders_sheet SET phone = '0988 888 888'
  WHERE order_no = 3;              -- chỉ sửa đơn mới nhất
INSERT INTO orders_sheet (products) VALUES ('Mũ');
DELETE FROM orders_sheet WHERE order_no = 4;
INSERT INTO orders_sheet
  VALUES (5, 'Dũng', '0904', 'an@x.vn', 'Áo x-2', '-300000');
-- Đếm số món đã bán: chỉ làm được sau 1NF
SELECT product, sum(qty) FROM order_lines_1nf GROUP BY product;
`;

const SCHEMA_SQL = `CREATE TABLE customers (
  id     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name   text NOT NULL,
  phone  text,
  email  text NOT NULL UNIQUE
);
CREATE TABLE products (
  id     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name   text NOT NULL,
  price  numeric(12,2) NOT NULL CHECK (price >= 0)
);
CREATE TABLE orders (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id bigint NOT NULL REFERENCES customers (id)
              ON DELETE RESTRICT,   -- thử: CASCADE | SET NULL
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE order_items (
  order_id    bigint REFERENCES orders (id) ON DELETE CASCADE,
  product_id  bigint REFERENCES products (id),
  quantity    int NOT NULL CHECK (quantity > 0),
  unit_price  numeric(12,2) NOT NULL,   -- giá lúc mua (snapshot)
  PRIMARY KEY (order_id, product_id)
);
CREATE INDEX ON orders (customer_id);
CREATE INDEX ON order_items (product_id);
`;

const OPS_SQL = `-- Thao tác thử trên schema đã chuẩn hoá
UPDATE customers SET phone = '0988 888 888' WHERE id = 1;
INSERT INTO products (name, price) VALUES ('Mũ', 80000);
DELETE FROM orders WHERE id = 4;
INSERT INTO customers (name, email)
  VALUES ('An Ng.', 'an@x.vn');
INSERT INTO order_items VALUES (3, 1, -2, 150000);
INSERT INTO order_items VALUES (3, 99, 1, 150000);
-- Đổi giá: đơn cũ không đổi nhờ snapshot unit_price
UPDATE products SET price = 180000 WHERE id = 1;
-- Xoá khách vẫn còn đơn
DELETE FROM customers WHERE id = 1;
-- Ghép lại đơn đầy đủ
SELECT o.id, c.name, p.name AS sp,
       oi.quantity, oi.unit_price
FROM orders o
JOIN customers c    ON c.id = o.customer_id
JOIN order_items oi ON oi.order_id = o.id
JOIN products p     ON p.id = oi.product_id;
`;

const OP_LABEL: Record<Op, string> = {
  phone: 'Sửa SĐT của An',
  delete: 'Chi huỷ đơn duy nhất',
  product: 'Thêm sản phẩm chưa ai mua',
  bad: 'Chèn dữ liệu sai',
};
const ONDEL_SQL: Record<OnDel, string> = { restrict: 'RESTRICT', cascade: 'CASCADE', setnull: 'SET NULL' };

const cmd = (t: string) => ({ k: 'cmd' as const, t });
const ok = (t: string) => ({ k: 'ok' as const, t });
const err = (t: string) => ({ k: 'err' as const, t });
const out = (t: string) => ({ k: 'out' as const, t });

function pick<T extends string>(v: unknown, all: readonly T[], d: T): T {
  return all.includes(v as T) ? (v as T) : d;
}

/* ---------------- Kịch bản ---------------- */

function build(inputs: Record<string, unknown>) {
  const op = pick<Op>(inputs.op, ['phone', 'delete', 'product', 'bad'], 'phone');
  const od = pick<OnDel>(inputs.ondelete, ['restrict', 'cascade', 'setnull'], 'restrict');

  const r = recorder<S>({
    phase: 'flat',
    sheet: structuredClone(SHEET0),
    rows1: [],
    tables: [],
    cust: [],
    prod: [],
    ord: [],
    items: [],
    hl: {},
    bad: [],
    rej: null,
    term: [],
    issues: { upd: 'unknown', ins: 'unknown', del: 'unknown', bad: 'unknown' },
    cons: [],
  });
  const s = r.state;
  const clear = () => {
    s.hl = {};
    s.bad = [];
    s.rej = null;
  };

  /* ===== Giai đoạn 1: bảng phẳng ===== */
  r.step(
    {
      title: 'Bảng tính đơn hàng của một shop nhỏ',
      note: (
        <>
          <p>
            Shop bán quần áo ghi đơn vào Excel: mỗi dòng là một đơn, có tên khách, SĐT, email, các món đã mua và tổng tiền. Rất dễ đọc,
            nên bước đầu ai cũng chép nguyên bảng này vào database thành một bảng <code>orders_sheet</code> với mọi cột là <code>text</code>.
          </p>
          <p className="muted">
            4 đơn, 3 khách, 3 loại sản phẩm. Câu hỏi của bài: thiết kế này hỏng ở đâu khi dữ liệu bắt đầu thay đổi, và các bảng có khoá,
            ràng buộc sửa nó thế nào.
          </p>
        </>
      ),
      code: 'sheet.sql:1-7',
      log: log.app('orders_sheet: 4 dòng, 6 cột text'),
    },
    (st) => {
      st.term = [cmd('SELECT count(*) FROM orders_sheet;'), out(' count'), out('     4')];
    },
  );

  r.step(
    {
      title: 'Thông tin khách lặp ở nhiều dòng',
      note: (
        <>
          <p>
            An mua 2 lần nên tên, SĐT, email của An được ghi <b>2 lần</b>. Với shop có 5.000 khách, mỗi người trung bình 8 đơn, cùng một SĐT
            nằm ở 40.000 chỗ. Đây là <b>dư thừa dữ liệu</b> (redundancy).
          </p>
          <p>
            Tốn chỗ chỉ là chuyện nhỏ. Chuyện lớn: cùng một sự thật ("SĐT của An là gì") nằm ở nhiều nơi, thì mọi lần sửa phải sửa đủ mọi
            nơi. Sót một nơi là dữ liệu tự mâu thuẫn.
          </p>
        </>
      ),
      code: 'sheet.sql:4',
      log: log.warn('An xuất hiện ở đơn 1 và đơn 3'),
    },
    () => {
      s.hl = { sheet: [0, 2] };
      s.term = [cmd("SELECT order_no, phone FROM orders_sheet WHERE customer = 'An';"), out(' order_no | phone'), out('        1 | 0901 111 111'), out('        3 | 0901 111 111')];
    },
  );

  r.step(
    {
      title: 'Một ô chứa nhiều giá trị: "Áo, Quần"',
      note: (
        <>
          <p>
            Ô <code>products</code> của đơn 1 chứa hai món trong một chuỗi. Database chỉ thấy một đoạn text, không biết đó là danh sách. Muốn
            hỏi "đã bán bao nhiêu cái Áo" phải dùng <code>LIKE '%Áo%'</code>: vừa không đếm được số lượng ("Áo x2" chỉ tính 1), vừa khớp nhầm
            "Áo khoác", và không thể đặt khoá ngoại tới bảng sản phẩm.
          </p>
          <p className="muted">
            Cột <code>total</code> là <code>text</code> nên <code>sum(total)</code> báo lỗi; phải ép kiểu, và ô nào gõ sai là cả truy vấn hỏng.
          </p>
        </>
      ),
      code: 'sheet.sql:5-6',
      log: log.warn("products = 'Áo, Quần': 2 giá trị trong 1 ô"),
    },
    () => {
      clear();
      s.bad = ['sheet:0:products', 'sheet:1:products'];
      s.term = [
        cmd("SELECT count(*) FROM orders_sheet WHERE products LIKE '%Áo%';"),
        out(' count'),
        out('     2   -- thật ra bán 3 cái'),
        cmd('SELECT sum(total) FROM orders_sheet;'),
        err('ERROR: function sum(text) does not exist'),
      ];
    },
  );

  // Thao tác trên bảng phẳng
  if (op === 'phone') {
    r.step(
      {
        title: 'An đổi số: app chỉ sửa dòng đơn mới nhất',
        note: (
          <p>
            An gọi lên báo số mới <code>0988 888 888</code>. Màn hình "chi tiết đơn" của app sửa đúng đơn đang mở (đơn 3) bằng{' '}
            <code>WHERE order_no = 3</code>. Database báo <code>UPDATE 1</code>, thành công. Không có gì nhắc rằng đơn 1 cũng chứa SĐT của An.
          </p>
        ),
        code: 'sheet.sql:17-18',
        log: log.app("UPDATE orders_sheet SET phone=... WHERE order_no=3 → UPDATE 1"),
      },
      () => {
        clear();
        s.sheet[2].phone = '0988 888 888';
        s.hl = { sheet: [2] };
        s.term = [cmd("UPDATE orders_sheet SET phone = '0988 888 888' WHERE order_no = 3;"), ok('UPDATE 1')];
      },
    );
    r.step(
      {
        title: 'Bất thường khi sửa: An có hai SĐT',
        note: (
          <>
            <p>
              Giờ đơn 1 nói An dùng số cũ, đơn 3 nói số mới. Shipper gọi theo đơn 1 sẽ gọi nhầm số. Đây là <b>update anomaly</b>: một sự thật bị
              sửa ở chỗ này nhưng không ở chỗ kia.
            </p>
            <p>
              Sửa bằng <code>WHERE customer = 'An'</code> cũng không ổn: shop có hai khách tên An thì số của người kia bị ghi đè. Bảng này
              không có cách nào nói "An ở đơn 1 và An ở đơn 3 là <i>cùng một người</i>".
            </p>
          </>
        ),
        code: 'sheet.sql:17-18',
        log: log.warn('An: 2 giá trị phone khác nhau'),
      },
      () => {
        s.hl = { sheet: [0, 2] };
        s.bad = ['sheet:0:phone', 'sheet:2:phone'];
        s.issues.upd = 'bad';
        s.term = [cmd("SELECT DISTINCT phone FROM orders_sheet WHERE customer = 'An';"), out(' phone'), out(' 0901 111 111'), out(' 0988 888 888'), err('(2 rows)  -- cùng một người!')];
      },
    );
  } else if (op === 'product') {
    r.step(
      {
        title: 'Thêm "Mũ" vào danh mục: không có chỗ để ghi',
        note: (
          <p>
            Shop nhập mẫu Mũ giá 80.000 nhưng chưa ai mua. Bảng chỉ có dòng <i>đơn hàng</i>, nên muốn lưu sản phẩm phải bịa ra một "đơn" không
            có số đơn, không có khách. Database vẫn nhận vì mọi cột đều cho phép NULL.
          </p>
        ),
        code: 'sheet.sql:19',
        log: log.app("INSERT INTO orders_sheet (products) VALUES ('Mũ') → INSERT 0 1"),
      },
      () => {
        clear();
        s.sheet.push({ no: '∅', customer: '∅', phone: '∅', email: '∅', products: 'Mũ', total: '∅' });
        s.hl = { sheet: [4] };
        s.term = [cmd("INSERT INTO orders_sheet (products) VALUES ('Mũ');"), ok('INSERT 0 1')];
      },
    );
    r.step(
      {
        title: 'Bất thường khi thêm: dòng "ma" làm sai báo cáo',
        note: (
          <>
            <p>
              Báo cáo "số đơn tháng 11" giờ đếm ra 5 thay vì 4. Mọi truy vấn về đơn đều phải nhớ lọc <code>WHERE order_no IS NOT NULL</code>.
              Đây là <b>insertion anomaly</b>: không thể ghi một sự thật (Mũ giá 80.000) mà không kèm sự thật khác (một đơn hàng).
            </p>
            <p className="muted">Và giá 80.000 để ở đâu? Cột total là "tổng đơn", không phải "giá sản phẩm". Ghi vào đó là sai nghĩa.</p>
          </>
        ),
        code: 'sheet.sql:19',
        log: log.warn('count(*) = 5 nhưng chỉ có 4 đơn thật'),
      },
      () => {
        s.bad = ['sheet:4:no', 'sheet:4:customer', 'sheet:4:total'];
        s.issues.ins = 'bad';
        s.term = [cmd('SELECT count(*) FROM orders_sheet;'), out(' count'), err('     5   -- chỉ có 4 đơn thật')];
      },
    );
  } else if (op === 'delete') {
    r.step(
      {
        title: 'Chi huỷ đơn 4: xoá dòng',
        note: (
          <p>
            Chi chỉ có một đơn duy nhất và vừa huỷ. App xoá dòng của đơn 4. Database báo <code>DELETE 1</code>, đúng như mong đợi về mặt đơn
            hàng.
          </p>
        ),
        code: 'sheet.sql:20',
        log: log.app('DELETE FROM orders_sheet WHERE order_no = 4 → DELETE 1'),
      },
      () => {
        clear();
        s.sheet[3].x = true;
        s.hl = { sheet: [3] };
        s.term = [cmd('DELETE FROM orders_sheet WHERE order_no = 4;'), ok('DELETE 1')];
      },
    );
    r.step(
      {
        title: 'Bất thường khi xoá: Chi biến mất khỏi hệ thống',
        note: (
          <>
            <p>
              Dòng đó là nơi <b>duy nhất</b> lưu SĐT và email của Chi. Xoá đơn là xoá luôn khách: tuần sau muốn gửi voucher "quay lại mua nhé"
              cho Chi thì không còn dữ liệu. Đây là <b>deletion anomaly</b>: xoá một sự thật (đơn 4) kéo theo mất một sự thật khác (Chi là ai).
            </p>
          </>
        ),
        code: 'sheet.sql:20',
        log: log.warn("SELECT ... WHERE customer = 'Chi' → 0 rows"),
      },
      () => {
        s.sheet = s.sheet.filter((x) => !x.x);
        s.hl = {};
        s.issues.del = 'bad';
        s.term = [cmd("SELECT phone, email FROM orders_sheet WHERE customer = 'Chi';"), out(' phone | email'), err('(0 rows)  -- Chi đã mất')];
      },
    );
  } else {
    r.step(
      {
        title: 'Ghi một dòng sai: database nhận hết',
        note: (
          <p>
            Form nhập đơn có bug: số lượng âm, tổng tiền âm, và khách mới Dũng lại nhập trùng email của An. Mọi cột là <code>text</code>{' '}
            không ràng buộc, nên database trả <code>INSERT 0 1</code>. Rác vào kho, ba tháng sau mới phát hiện khi đối soát doanh thu.
          </p>
        ),
        code: 'sheet.sql:21-22',
        log: log.app("INSERT ... ('Dũng', 'an@x.vn', 'Áo x-2', '-300000') → INSERT 0 1"),
      },
      () => {
        clear();
        s.sheet.push({ no: '5', customer: 'Dũng', phone: '0904', email: 'an@x.vn', products: 'Áo x-2', total: '-300.000' });
        s.hl = { sheet: [4] };
        s.bad = ['sheet:4:email', 'sheet:4:products', 'sheet:4:total'];
        s.term = [cmd("INSERT INTO orders_sheet VALUES (5, 'Dũng', '0904', 'an@x.vn', 'Áo x-2', '-300000');"), ok('INSERT 0 1')];
      },
    );
    r.step(
      {
        title: 'Muốn chặn email trùng? Không đặt được UNIQUE',
        note: (
          <>
            <p>
              Thử thêm <code>UNIQUE (email)</code> để chặn trùng thì chính database từ chối: email của An <i>hợp lệ</i> xuất hiện 2 lần (đơn 1
              và đơn 3). Trong bảng phẳng, "trùng" là chuyện bình thường nên không thể phân biệt trùng đúng và trùng sai.
            </p>
            <p className="muted">Không có kiểu số, không CHECK, không UNIQUE: bảng phẳng không có chỗ để đặt luật.</p>
          </>
        ),
        code: 'sheet.sql:4',
        log: log.warn('ADD UNIQUE (email) → ERROR 23505'),
      },
      () => {
        s.hl = { sheet: [0, 2, 4] };
        s.bad = ['sheet:0:email', 'sheet:2:email', 'sheet:4:email'];
        s.issues.bad = 'bad';
        s.term = [
          cmd('ALTER TABLE orders_sheet ADD UNIQUE (email);'),
          err('ERROR: could not create unique index "orders_sheet_email_key"'),
          out('DETAIL: Key (email)=(an@x.vn) is duplicated.'),
        ];
      },
    );
  }

  r.step(
    {
      title: 'Gốc rễ: một dòng trộn ba loại sự thật',
      note: (
        <>
          <p>
            Mỗi dòng đang chứa <b>ba thứ khác nhau</b>: thông tin khách (đổi khi khách đổi số), thông tin sản phẩm (đổi khi shop đổi giá), và
            thông tin đơn (không bao giờ đổi sau khi chốt). Ba thứ có vòng đời khác nhau bị buộc chung một dòng, nên sửa, thêm, xoá thứ này
            đều kéo theo thứ kia.
          </p>
          <p>
            <b>Chuẩn hoá</b> (normalization) là tách chúng ra để mỗi sự thật chỉ nằm đúng một chỗ. Làm từng bước: trước hết là 1NF.
          </p>
        </>
      ),
      code: 'sheet.sql:2-7',
      log: log.os('khách + sản phẩm + đơn = 3 thực thể trong 1 bảng'),
    },
    () => {
      clear();
      s.sheet = structuredClone(SHEET0);
      s.term = [out('-- dùng lại dữ liệu gốc 4 đơn'), out('-- để so sánh công bằng ở bước sau')];
    },
  );

  /* ===== Giai đoạn 2: 1NF ===== */
  r.step(
    {
      title: '1NF: mỗi ô một giá trị, mỗi món một dòng',
      note: (
        <>
          <p>
            Dạng chuẩn 1 (1NF) yêu cầu mỗi ô chứa <b>một giá trị nguyên tử</b>, không danh sách, không nhóm lặp. Đơn 1 ("Áo, Quần") tách thành
            2 dòng; "Áo x2" thành <code>product = 'Áo', qty = 2</code>. Cột số giờ có kiểu <code>int</code> thật.
          </p>
          <p className="muted">4 đơn thành 5 dòng: mỗi dòng là một món trong một đơn.</p>
        </>
      ),
      code: 'sheet.sql:8-15',
      log: log.app('order_lines_1nf: 5 dòng (đơn 1 tách đôi)'),
    },
    () => {
      clear();
      s.phase = '1nf';
      s.rows1 = structuredClone(ROWS1);
      s.hl = { r1: [0, 1] };
      s.term = [cmd('INSERT INTO order_lines_1nf ...'), ok('INSERT 0 5')];
    },
  );

  r.step(
    {
      title: 'Được: đếm và cộng theo từng món',
      note: (
        <p>
          Có cột <code>product</code> và <code>qty</code> riêng, câu hỏi "bán được bao nhiêu cái mỗi loại" thành một <code>GROUP BY</code> đơn
          giản: Áo 3, Quần 2, Giày 1. Không còn <code>LIKE</code>, không còn tách chuỗi trong code.
        </p>
      ),
      code: 'sheet.sql:24',
      log: log.ok('GROUP BY product → Áo 3, Quần 2, Giày 1'),
    },
    () => {
      s.hl = {};
      s.term = [
        cmd('SELECT product, sum(qty) FROM order_lines_1nf GROUP BY product;'),
        out(' product | sum'),
        out(' Áo      |   3'),
        out(' Quần    |   2'),
        out(' Giày    |   1'),
        ok('(3 rows)'),
      ];
    },
  );

  // Thử lại thao tác trên 1NF
  {
    let title = '';
    let note: ReactNode = null;
    let lg = log.warn('');
    if (op === 'phone') {
      title = '…nhưng sửa SĐT giờ phải sửa 3 dòng';
      note = (
        <p>
          1NF làm dư thừa <b>tăng</b>: An giờ nằm ở 3 dòng (2 món của đơn 1 và đơn 3). Sửa SĐT phải chạm đủ cả 3. Khoá của bảng này là (order_no,
          product), nhưng SĐT chỉ phụ thuộc vào <i>khách</i>, không phụ thuộc khoá. Đó chính là vi phạm 2NF/3NF mà bước sau sẽ gỡ.
        </p>
      );
      lg = log.warn("UPDATE ... WHERE customer = 'An' → UPDATE 3");
    } else if (op === 'product') {
      title = '…nhưng vẫn không thêm được Mũ';
      note = (
        <p>
          Mỗi dòng vẫn là "một món trong một đơn". Mũ chưa thuộc đơn nào thì vẫn phải bịa một dòng có <code>order_no</code> NULL. 1NF chỉ sửa
          hình dạng ô, chưa tách sản phẩm thành thứ tồn tại độc lập.
        </p>
      );
      lg = log.warn('vẫn cần dòng ma order_no = NULL');
    } else if (op === 'delete') {
      title = '…nhưng xoá đơn 4 vẫn mất Chi';
      note = (
        <p>
          Thông tin của Chi vẫn chỉ nằm trong dòng của đơn 4. Xoá đơn là mất khách, y như bảng phẳng. Muốn khách sống độc lập với đơn, khách
          phải có bảng riêng.
        </p>
      );
      lg = log.warn('DELETE đơn 4 → Chi mất');
    } else {
      title = '…kiểu int chặn được "abc", không chặn được -2';
      note = (
        <p>
          Có kiểu <code>int</code> nên <code>qty = 'abc'</code> bị từ chối ngay (lỗi 22P02). Nhưng <code>qty = -2</code> vẫn là số nguyên hợp
          lệ, và email trùng vẫn không chặn được vì An hợp lệ xuất hiện ở 3 dòng. Kiểu dữ liệu là ràng buộc đầu tiên, nhưng chưa đủ.
        </p>
      );
      lg = log.warn('qty = -2 → INSERT 0 1');
    }
    r.step({ title, note, code: op === 'bad' ? 'sheet.sql:13' : 'sheet.sql:9-15', log: lg }, () => {
      clear();
      if (op === 'phone') {
        s.rows1.forEach((x) => x.customer === 'An' && (x.phone = '0988 888 888'));
        s.hl = { r1: [0, 1, 3] };
        s.bad = ['r1:0:phone', 'r1:1:phone', 'r1:3:phone'];
        s.term = [cmd("UPDATE order_lines_1nf SET phone = '0988 888 888' WHERE customer = 'An';"), ok('UPDATE 3'), out('-- 3 dòng cho 1 sự thật')];
      } else if (op === 'product') {
        s.rows1.push({ no: '∅', customer: '∅', phone: '∅', email: '∅', product: 'Mũ', qty: '∅', price: '80.000' });
        s.hl = { r1: [5] };
        s.bad = ['r1:5:no', 'r1:5:customer'];
        s.term = [cmd("INSERT INTO order_lines_1nf (product, price) VALUES ('Mũ', 80000);"), ok('INSERT 0 1'), out('-- vẫn là một "đơn" ma')];
      } else if (op === 'delete') {
        s.rows1[4].x = true;
        s.hl = { r1: [4] };
        s.bad = ['r1:4:customer', 'r1:4:phone', 'r1:4:email'];
        s.term = [cmd('DELETE FROM order_lines_1nf WHERE order_no = 4;'), ok('DELETE 1'), out('-- SĐT, email của Chi đi theo')];
      } else {
        s.rows1.push({ no: '5', customer: 'Dũng', phone: '0904', email: 'an@x.vn', product: 'Áo', qty: '-2', price: '150.000' });
        s.hl = { r1: [5] };
        s.bad = ['r1:5:qty', 'r1:5:email'];
        s.term = [
          cmd("INSERT ... qty = 'abc'"),
          err('ERROR: invalid input syntax for type integer: "abc"'),
          cmd('INSERT ... qty = -2, email = an@x.vn'),
          ok('INSERT 0 1   -- lọt'),
        ];
      }
    });
  }

  /* ===== Giai đoạn 3: tách bảng ===== */
  r.step(
    {
      title: 'Tách theo thực thể: khách, sản phẩm, đơn, dòng đơn',
      note: (
        <>
          <p>
            Câu hỏi để tách: "cột này phụ thuộc vào cái gì?". SĐT, email phụ thuộc vào <b>khách</b>. Giá niêm yết phụ thuộc vào <b>sản phẩm</b>.
            Ngày đặt phụ thuộc vào <b>đơn</b>. Số lượng phụ thuộc vào cặp (đơn, sản phẩm). Mỗi nhóm thành một bảng: <code>customers</code>,{' '}
            <code>products</code>, <code>orders</code>, <code>order_items</code>.
          </p>
          <p className="muted">
            Đây là tinh thần của 2NF và 3NF: mọi cột không phải khoá phải phụ thuộc vào <i>toàn bộ khoá, và chỉ vào khoá</i>.
          </p>
        </>
      ),
      code: 'schema.sql:1',
      log: log.os('4 thực thể → 4 bảng'),
    },
    () => {
      clear();
      s.phase = 'norm';
      s.term = [out('-- bắt đầu từ dữ liệu gốc 4 đơn'), out('-- tạo 4 bảng, mỗi sự thật ở 1 chỗ')];
    },
  );

  r.step(
    {
      title: 'customers: mỗi khách một dòng, có khoá chính',
      note: (
        <>
          <p>
            <b>Khoá chính</b> (primary key) là cột định danh duy nhất cho mỗi dòng: không trùng, không NULL, database tự tạo B-tree index cho
            nó. An giờ là <code>id = 1</code>, dù đổi tên hay đổi số thì vẫn là id 1.
          </p>
          <p>
            Chọn <code>bigint GENERATED ALWAYS AS IDENTITY</code>: 8 byte, tăng dần nên chèn luôn vào cuối index. <code>int</code> chỉ tới 2,1
            tỉ, đổi sang bigint trên bảng lớn phải viết lại cả bảng. UUID (16 byte) hợp khi cần sinh id ở client hoặc không muốn lộ số lượng;
            UUID v4 ngẫu nhiên làm index phân mảnh, nên ưu tiên UUID v7 có thứ tự thời gian (PostgreSQL 18 có sẵn <code>uuidv7()</code>).
          </p>
          <p className="muted">Đừng dùng email hay SĐT làm khoá chính: chúng có thể đổi, như An vừa đổi số.</p>
        </>
      ),
      code: 'schema.sql:1-2',
      log: log.app('CREATE TABLE customers → INSERT 0 3'),
    },
    () => {
      s.tables.push('customers');
      s.cust = structuredClone(CUST);
      s.hl = { cust: [0] };
      s.term = [cmd('CREATE TABLE customers (...);'), ok('CREATE TABLE'), cmd('INSERT INTO customers (name, phone, email) ...'), ok('INSERT 0 3'), out('-- 4 đơn, nhưng chỉ 3 khách')];
    },
  );

  r.step(
    {
      title: 'NOT NULL và UNIQUE (email): luật nằm trong database',
      note: (
        <>
          <p>
            <code>name NOT NULL</code>: khách phải có tên. <code>email UNIQUE</code>: hai khách không thể dùng chung email. Lúc này đặt UNIQUE
            được, vì mỗi khách chỉ còn <b>một</b> dòng: trùng email nghĩa là trùng thật, không còn "trùng hợp lệ" như bảng phẳng.
          </p>
          <p>
            Vì sao không kiểm tra trong code là đủ? Code có nhiều đường ghi (API, job, script admin, người sửa tay bằng SQL), và hai request
            cùng lúc đều thấy "chưa có email này" rồi cùng chèn. Chỉ ràng buộc trong database mới chặn được mọi đường, kể cả khi đồng thời.
          </p>
        </>
      ),
      code: 'schema.sql:3-5',
      log: log.os('index customers_email_key (UNIQUE) được tạo'),
    },
    () => {
      s.cons.push('uq');
      s.hl = {};
      s.term = [cmd('\\d customers'), out('Indexes:'), out(' "customers_pkey" PRIMARY KEY (id)'), out(' "customers_email_key" UNIQUE (email)')];
    },
  );

  r.step(
    {
      title: 'products: giá là numeric, không phải float',
      note: (
        <>
          <p>
            Sản phẩm có bảng riêng, nên tồn tại được cả khi chưa ai mua. Giá dùng <code>numeric(12,2)</code>: số thập phân chính xác, tối đa 10
            chữ số phần nguyên và 2 chữ số lẻ.
          </p>
          <p>
            Không dùng <code>real</code>/<code>double precision</code> cho tiền: số thực nhị phân không biểu diễn đúng 0,1.{' '}
            <code>SELECT 0.1::float8 + 0.2::float8</code> ra <code>0.30000000000000004</code>; cộng hàng triệu dòng là lệch vài đồng khi đối
            soát. Trong code cũng phải đọc vào kiểu decimal (BigDecimal, decimal của C#…) hoặc số nguyên đơn vị nhỏ nhất.
          </p>
        </>
      ),
      code: 'schema.sql:7-11',
      log: log.app('CREATE TABLE products → INSERT 0 3'),
    },
    () => {
      s.tables.push('products');
      s.prod = structuredClone(PROD);
      s.hl = { prod: [0, 1, 2] };
      s.term = [cmd('SELECT 0.1::float8 + 0.2::float8;'), err(' 0.30000000000000004'), cmd('SELECT 0.1::numeric + 0.2::numeric;'), ok(' 0.3')];
    },
  );

  r.step(
    {
      title: 'orders: khoá ngoại customer_id, quan hệ 1-n',
      note: (
        <>
          <p>
            Đơn không chép tên, SĐT của khách nữa, chỉ giữ <code>customer_id</code>. <b>Khoá ngoại</b> (foreign key){' '}
            <code>REFERENCES customers (id)</code> hứa rằng mọi giá trị trong cột này đều trỏ tới một khách có thật. Một khách có nhiều đơn,
            mỗi đơn thuộc đúng một khách: quan hệ <b>1-n</b>, phía "n" giữ khoá ngoại.
          </p>
          <p className="muted">
            An có đơn 1 và đơn 3, cả hai trỏ về customers.id = 1. SĐT của An giờ chỉ còn một chỗ.
          </p>
        </>
      ),
      code: 'schema.sql:12-14,16-17',
      log: log.app('CREATE TABLE orders → INSERT 0 4'),
    },
    () => {
      s.tables.push('orders');
      s.cons.push('fk');
      s.ord = structuredClone(ORD);
      s.hl = { ord: [0, 2], cust: [0] };
      s.term = [cmd('CREATE TABLE orders (...);'), ok('CREATE TABLE'), cmd('INSERT INTO orders (customer_id) ...'), ok('INSERT 0 4')];
    },
  );

  r.step(
    {
      title: `ON DELETE ${ONDEL_SQL[od]}: xoá khách còn đơn thì sao?`,
      note: (
        <>
          <p>Khoá ngoại phải trả lời: nếu xoá khách mà vẫn còn đơn trỏ tới, database làm gì? Ba lựa chọn hay dùng:</p>
          <ul>
            <li>
              <code>RESTRICT</code> (hoặc mặc định <code>NO ACTION</code>): từ chối xoá. An toàn nhất cho dữ liệu tiền bạc.
            </li>
            <li>
              <code>CASCADE</code>: xoá luôn mọi đơn của khách. Hợp với dữ liệu "thuộc về" cha (dòng đơn thuộc về đơn), nguy hiểm với lịch sử.
            </li>
            <li>
              <code>SET NULL</code>: giữ đơn, đặt <code>customer_id</code> = NULL. Chỉ dùng được khi cột cho phép NULL.
            </li>
          </ul>
          <p className="muted">Bài này đang chọn {ONDEL_SQL[od]} (đổi trong Inputs). Cuối bài sẽ thử xoá An để thấy hậu quả.</p>
        </>
      ),
      code: 'schema.sql:14-15',
      log: log.os(`orders_customer_id_fkey: ON DELETE ${ONDEL_SQL[od]}`),
    },
    () => {
      s.hl = {};
      s.term = [out('customer_id bigint NOT NULL'), out('  REFERENCES customers (id)'), cmd(`  ON DELETE ${ONDEL_SQL[od]}`)];
    },
  );

  r.step(
    {
      title: 'order_items: bảng nối cho quan hệ n-n',
      note: (
        <>
          <p>
            Một đơn có nhiều sản phẩm, một sản phẩm nằm trong nhiều đơn: quan hệ <b>n-n</b>. Không thể nhét danh sách vào một cột (đó là lỗi
            của "Áo, Quần"), nên dùng <b>bảng nối</b> <code>order_items</code>: mỗi dòng là một cặp (đơn, sản phẩm) kèm số lượng.
          </p>
          <p>
            Khoá chính ghép <code>(order_id, product_id)</code>: một sản phẩm chỉ xuất hiện một lần trong mỗi đơn, mua 2 cái thì{' '}
            <code>quantity = 2</code>. <code>order_id … ON DELETE CASCADE</code> vì dòng đơn không có nghĩa khi đơn không còn.
          </p>
        </>
      ),
      code: 'schema.sql:18-20,23-24',
      log: log.app('CREATE TABLE order_items → INSERT 0 5'),
    },
    () => {
      s.tables.push('order_items');
      s.items = structuredClone(ITEMS);
      s.hl = { items: [0, 1], ord: [0] };
      s.term = [cmd('CREATE TABLE order_items (...);'), ok('CREATE TABLE'), cmd('INSERT INTO order_items ...'), ok('INSERT 0 5'), out('-- đơn 1 = 2 dòng: Áo, Quần')];
    },
  );

  r.step(
    {
      title: 'CHECK (quantity > 0): chặn số lượng vô nghĩa',
      note: (
        <p>
          <code>CHECK</code> là một điều kiện mà mọi dòng phải thoả, được kiểm tra ở mọi INSERT và UPDATE. Số lượng 0 hay âm bị chặn tại database,
          dù dữ liệu đến từ API, job import hay câu SQL gõ tay. Tương tự, <code>price &gt;= 0</code> ở bảng products.
        </p>
      ),
      code: 'schema.sql:21',
      log: log.os('order_items_quantity_check: (quantity > 0)'),
    },
    () => {
      s.cons.push('ck');
      s.hl = {};
      s.term = [cmd('\\d order_items'), out('Check constraints:'), out(' "order_items_quantity_check"'), out('   CHECK (quantity > 0)')];
    },
  );

  r.step(
    {
      title: 'unit_price: chép giá lúc mua, phi chuẩn hoá có chủ đích',
      note: (
        <>
          <p>
            Giá đã nằm ở <code>products.price</code>, sao còn lưu <code>unit_price</code> ở dòng đơn? Vì đây là <b>hai sự thật khác nhau</b>:
            "giá niêm yết hôm nay" và "giá khách đã trả lúc mua". Shop đổi giá Áo tháng sau thì hoá đơn cũ không được đổi theo.
          </p>
          <p className="muted">
            Đây là phi chuẩn hoá có chủ đích (snapshot). Cùng lý do, đơn thật thường chép cả địa chỉ giao hàng và tên sản phẩm lúc mua.
          </p>
        </>
      ),
      code: 'schema.sql:22',
      log: log.os('unit_price = products.price tại thời điểm đặt'),
    },
    () => {
      s.cons.push('snap');
      s.hl = { items: [0, 1, 2, 3, 4] };
      s.term = [cmd('INSERT INTO order_items'), cmd('SELECT $1, id, $2, price'), cmd('FROM products WHERE id = $3;'), out('-- chép giá ngay khi đặt')];
    },
  );

  r.step(
    {
      title: 'Index cho cột khoá ngoại',
      note: (
        <>
          <p>
            PostgreSQL tự tạo index cho PRIMARY KEY và UNIQUE, nhưng <b>không</b> tự tạo cho cột khoá ngoại phía tham chiếu. Thiếu index trên{' '}
            <code>orders.customer_id</code>, câu "đơn của khách 1" phải quét cả bảng, và mỗi lần xoá một khách database cũng phải quét orders để
            kiểm tra RESTRICT.
          </p>
          <p className="muted">
            <code>order_items.order_id</code> không cần index riêng: nó là cột đầu của khoá chính ghép (order_id, product_id).
          </p>
        </>
      ),
      code: 'schema.sql:25-26',
      log: log.os('CREATE INDEX orders_customer_id_idx, order_items_product_id_idx'),
    },
    () => {
      s.hl = {};
      s.term = [cmd('CREATE INDEX ON orders (customer_id);'), ok('CREATE INDEX'), cmd('CREATE INDEX ON order_items (product_id);'), ok('CREATE INDEX')];
    },
  );

  r.step(
    {
      title: 'Đọc lại đơn đầy đủ: ghép bằng JOIN',
      note: (
        <p>
          Dữ liệu tách ra thì đọc phải ghép lại. Ba JOIN theo khoá ngoại cho lại đúng thông tin của bảng tính ban đầu, nhưng giờ mỗi sự thật
          chỉ lưu một lần. Đây là cái giá của chuẩn hoá: đọc tốn thêm JOIN (nhanh nếu có index), đổi lại ghi luôn đúng. Xem bài{' '}
          <a href="#/lesson/sql-joins">SQL JOIN</a>.
        </p>
      ),
      code: 'ops.sql:14-19',
      log: log.ok('JOIN 4 bảng → 5 dòng'),
    },
    () => {
      s.hl = {};
      s.term = [
        cmd('SELECT o.id, c.name, p.name AS sp, ...'),
        out(' id|name|sp  |qty|unit_price'),
        out('  1|An  |Áo  |  1| 150000.00'),
        out('  1|An  |Quần|  1| 300000.00'),
        out('  2|Bình|Áo  |  2| 150000.00'),
        out('  3|An  |Giày|  1| 500000.00'),
        out('  4|Chi |Quần|  1| 300000.00'),
        ok('(5 rows)'),
      ];
    },
  );

  // Thao tác trên schema chuẩn hoá
  if (op === 'phone') {
    r.step(
      {
        title: 'Sửa SĐT của An: đúng 1 dòng',
        note: (
          <p>
            SĐT của An chỉ còn ở <code>customers.id = 1</code>. Một câu UPDATE, đúng một dòng, theo khoá chính nên không thể sửa nhầm "An
            khác".
          </p>
        ),
        code: 'ops.sql:2',
        log: log.app("UPDATE customers SET phone = '0988 888 888' WHERE id = 1 → UPDATE 1"),
      },
      () => {
        clear();
        s.cust[0].phone = '0988 888 888';
        s.hl = { cust: [0] };
        s.term = [cmd("UPDATE customers SET phone = '0988 888 888' WHERE id = 1;"), ok('UPDATE 1')];
      },
    );
    r.step(
      {
        title: 'Mọi đơn của An thấy số mới',
        note: (
          <p>
            Đơn 1 và đơn 3 không chứa SĐT, chỉ trỏ tới khách 1. JOIN lúc đọc luôn lấy số hiện tại. Không có chỗ thứ hai để quên sửa: update
            anomaly biến mất.
          </p>
        ),
        code: 'ops.sql:14-17',
        log: log.ok('đơn 1, đơn 3 → 0988 888 888'),
      },
      () => {
        s.issues.upd = 'ok';
        s.hl = { cust: [0], ord: [0, 2] };
        s.term = [cmd('SELECT o.id, c.phone FROM orders o JOIN customers c ...'), out(' id | phone'), out('  1 | 0988 888 888'), out('  3 | 0988 888 888'), ok('-- một sự thật, một chỗ')];
      },
    );
  } else if (op === 'product') {
    r.step(
      {
        title: 'Thêm Mũ: một dòng trong products',
        note: (
          <p>
            Sản phẩm là thực thể độc lập nên thêm Mũ chỉ là một dòng trong <code>products</code>, có giá đúng chỗ. Database tự cấp{' '}
            <code>id = 4</code> từ identity.
          </p>
        ),
        code: 'ops.sql:3',
        log: log.app("INSERT INTO products (name, price) VALUES ('Mũ', 80000) → id 4"),
      },
      () => {
        clear();
        s.prod.push({ id: 4, name: 'Mũ', price: 80000 });
        s.hl = { prod: [3] };
        s.term = [cmd("INSERT INTO products (name, price) VALUES ('Mũ', 80000) RETURNING id;"), out(' id'), out('  4'), ok('INSERT 0 1')];
      },
    );
    r.step(
      {
        title: 'Không cần đơn giả: báo cáo vẫn đúng',
        note: (
          <p>
            Bảng orders vẫn đúng 4 đơn. Mũ sẽ xuất hiện trong <code>order_items</code> khi có người mua thật. Insertion anomaly biến mất vì mỗi
            loại sự thật có chỗ riêng để sinh ra.
          </p>
        ),
        code: 'ops.sql:3',
        log: log.ok('count(orders) = 4'),
      },
      () => {
        s.issues.ins = 'ok';
        s.hl = { prod: [3] };
        s.term = [cmd('SELECT count(*) FROM orders;'), out(' count'), ok('     4   -- không có dòng ma')];
      },
    );
  } else if (op === 'delete') {
    r.step(
      {
        title: 'Chi huỷ đơn 4: dòng đơn bị xoá theo (CASCADE)',
        note: (
          <p>
            <code>DELETE FROM orders WHERE id = 4</code> xoá đơn; dòng <code>order_items (4, 2)</code> bị xoá theo nhờ{' '}
            <code>ON DELETE CASCADE</code>, vì dòng đơn không có nghĩa khi đơn không còn. Không ai phải nhớ xoá tay bảng con.
          </p>
        ),
        code: 'ops.sql:4',
        log: log.app('DELETE FROM orders WHERE id = 4 → DELETE 1 (+1 order_items cascade)'),
      },
      () => {
        clear();
        s.ord[3].x = true;
        s.items[4].x = true;
        s.hl = { ord: [3], items: [4] };
        s.term = [cmd('DELETE FROM orders WHERE id = 4;'), ok('DELETE 1'), out('-- order_items (4,2) xoá theo')];
      },
    );
    r.step(
      {
        title: 'Chi vẫn còn trong customers',
        note: (
          <p>
            Thông tin của Chi nằm ở <code>customers</code>, không phụ thuộc đơn nào. Xoá đơn không đụng tới khách: deletion anomaly biến mất.
            Tuần sau vẫn gửi được voucher cho Chi.
          </p>
        ),
        code: 'ops.sql:4',
        log: log.ok('customers id 3 (Chi) vẫn còn'),
      },
      () => {
        s.ord = s.ord.filter((x) => !x.x);
        s.items = s.items.filter((x) => !x.x);
        s.issues.del = 'ok';
        s.hl = { cust: [2] };
        s.term = [cmd('SELECT name, phone FROM customers WHERE id = 3;'), out(' name | phone'), out(' Chi  | 0903 333 333'), ok('(1 row)')];
      },
    );
  } else {
    r.step(
      {
        title: 'Email trùng: UNIQUE chặn (23505)',
        note: (
          <p>
            Khách mới đăng ký bằng email của An. Index UNIQUE phát hiện trùng và database trả lỗi <code>23505 unique_violation</code>. App bắt
            đúng mã lỗi này để trả <code>409 Email đã được dùng</code>, thay vì đọc trước rồi mới chèn (hai request cùng lúc sẽ cùng lọt).
          </p>
        ),
        code: 'ops.sql:5-6',
        log: log.warn('ERROR 23505 duplicate key customers_email_key'),
      },
      () => {
        clear();
        s.rej = { table: 'cust', cells: ['–', 'An Ng.', '', 'an@x.vn'] };
        s.hl = { cust: [0] };
        s.term = [
          cmd("INSERT INTO customers (name, email) VALUES ('An Ng.', 'an@x.vn');"),
          err('ERROR: duplicate key value violates unique constraint "customers_email_key"'),
          out('DETAIL: Key (email)=(an@x.vn) already exists.'),
        ];
      },
    );
    r.step(
      {
        title: 'Số lượng âm: CHECK chặn (23514)',
        note: (
          <p>
            Bug ở form gửi <code>quantity = -2</code>. Ràng buộc CHECK từ chối cả câu lệnh, không dòng nào được ghi. Lỗi nằm ở log ngay lúc
            xảy ra, không phải ba tháng sau khi đối soát.
          </p>
        ),
        code: 'ops.sql:7',
        log: log.warn('ERROR 23514 order_items_quantity_check'),
      },
      () => {
        clear();
        s.rej = { table: 'items', cells: ['3', '1', '-2', '150.000'] };
        s.term = [
          cmd('INSERT INTO order_items VALUES (3, 1, -2, 150000);'),
          err('ERROR: new row for relation "order_items" violates check constraint "order_items_quantity_check"'),
        ];
      },
    );
    r.step(
      {
        title: 'Sản phẩm không tồn tại: khoá ngoại chặn (23503)',
        note: (
          <p>
            Dòng đơn trỏ tới <code>product_id = 99</code>, không có trong products. Khoá ngoại từ chối, nên không thể có dòng đơn "mồ côi" trỏ
            vào hư không. Kiểu dữ liệu, NOT NULL, UNIQUE, CHECK, FOREIGN KEY: năm lớp luật mà bảng phẳng không có.
          </p>
        ),
        code: 'ops.sql:8',
        log: log.warn('ERROR 23503 order_items_product_id_fkey'),
      },
      () => {
        clear();
        s.issues.bad = 'ok';
        s.rej = { table: 'items', cells: ['3', '99', '1', '150.000'] };
        s.term = [
          cmd('INSERT INTO order_items VALUES (3, 99, 1, 150000);'),
          err('ERROR: insert or update on table "order_items" violates foreign key constraint "order_items_product_id_fkey"'),
          out('DETAIL: Key (product_id)=(99) is not present in table "products".'),
        ];
      },
    );
  }

  r.step(
    {
      title: 'Shop tăng giá Áo: hoá đơn cũ giữ nguyên',
      note: (
        <>
          <p>
            Áo tăng từ 150.000 lên 180.000. <code>products.price</code> đổi, nhưng <code>order_items.unit_price</code> của đơn 1 và đơn 2 vẫn là
            150.000: khách đã trả giá đó.
          </p>
          <p>
            Nếu tính tiền đơn bằng JOIN sang <code>products.price</code>, đơn 2 của Bình sẽ "tự" tăng từ 300.000 lên 360.000, báo cáo doanh
            thu tháng trước thay đổi mỗi lần shop đổi giá. Snapshot là phi chuẩn hoá đúng chỗ.
          </p>
        </>
      ),
      code: 'ops.sql:10',
      log: log.app('UPDATE products SET price = 180000 WHERE id = 1 → UPDATE 1'),
    },
    () => {
      clear();
      s.prod[0].price = 180000;
      s.hl = { prod: [0], items: s.items.map((x, i) => (x.pid === 1 ? i : -1)).filter((i) => i >= 0) };
      s.term = [cmd('UPDATE products SET price = 180000 WHERE id = 1;'), ok('UPDATE 1'), out('-- order_items.unit_price: 150000'), out('-- không đổi')];
    },
  );

  const anOrders = s.ord.map((o, i) => (o.cid === 1 ? i : -1)).filter((i) => i >= 0);
  const anItems = s.items.map((it, i) => (it.oid === 1 || it.oid === 3 ? i : -1)).filter((i) => i >= 0);
  const anRevenue = s.items.filter((it) => it.oid === 1 || it.oid === 3).reduce((a, it) => a + it.qty * it.price, 0);

  if (od === 'restrict') {
    r.step(
      {
        title: 'Xoá khách An khi còn đơn: RESTRICT từ chối',
        note: (
          <p>
            Admin bấm "xoá khách An". Đơn 1 và 3 vẫn trỏ tới An, nên khoá ngoại với <code>ON DELETE RESTRICT</code> từ chối:{' '}
            <code>23503 foreign_key_violation</code>. Không mất đơn nào, không có đơn mồ côi.
          </p>
        ),
        code: 'ops.sql:12',
        log: log.warn('ERROR 23503 orders_customer_id_fkey: Key (id)=(1) is still referenced'),
      },
      () => {
        clear();
        s.hl = { cust: [0], ord: anOrders };
        s.bad = anOrders.map((i) => `ord:${i}:cid`);
        s.term = [
          cmd('DELETE FROM customers WHERE id = 1;'),
          err('ERROR: update or delete on table "customers" violates foreign key constraint "orders_customer_id_fkey" on table "orders"'),
          out('DETAIL: Key (id)=(1) is still referenced from table "orders".'),
        ];
      },
    );
    r.step(
      {
        title: 'Muốn "xoá" khách có lịch sử mua? Đừng xoá dòng',
        note: (
          <p>
            Thực tế, khách có đơn hiếm khi bị xoá thật: đơn là chứng từ kế toán, phải giữ nhiều năm. Cách hay dùng là <b>soft delete</b> (cột{' '}
            <code>deleted_at</code>) hoặc <b>ẩn danh hoá</b> theo yêu cầu bảo vệ dữ liệu cá nhân: đổi tên, SĐT, email thành giá trị vô danh, giữ
            nguyên id để đơn vẫn hợp lệ.
          </p>
        ),
        code: 'ops.sql:12',
        log: log.ok("UPDATE customers SET name='(đã xoá)', phone=NULL ... → giữ đơn"),
      },
      () => {
        s.bad = [];
        s.cust[0] = { ...s.cust[0], name: '(ẩn)', phone: '', email: 'u1@deleted' };
        s.hl = { cust: [0] };
        s.term = [cmd("UPDATE customers SET name = '(ẩn)', phone = NULL, email = 'u1@deleted' WHERE id = 1;"), ok('UPDATE 1'), out('-- đơn 1, 3 vẫn hợp lệ')];
      },
    );
  } else if (od === 'cascade') {
    r.step(
      {
        title: 'Xoá khách An: CASCADE xoá luôn đơn và dòng đơn',
        note: (
          <p>
            <code>DELETE 1</code>, gọn gàng. Nhưng database lặng lẽ xoá theo {anOrders.length} đơn của An, rồi (qua CASCADE của order_items){' '}
            {anItems.length} dòng đơn. psql chỉ báo số dòng của bảng customers, không báo phần bị xoá dây chuyền.
          </p>
        ),
        code: 'ops.sql:12',
        log: log.warn(`DELETE 1 → cascade: ${anOrders.length} orders, ${anItems.length} order_items`),
      },
      () => {
        clear();
        s.cust[0].x = true;
        anOrders.forEach((i) => (s.ord[i].x = true));
        anItems.forEach((i) => (s.items[i].x = true));
        s.hl = { cust: [0], ord: anOrders, items: anItems };
        s.term = [cmd('DELETE FROM customers WHERE id = 1;'), ok('DELETE 1'), out(`-- kéo theo ${anOrders.length} orders,`), out(`-- ${anItems.length} order_items`)];
      },
    );
    r.step(
      {
        title: `Doanh thu tháng 11 vừa mất ${fmt(anRevenue)}`,
        note: (
          <p>
            Báo cáo doanh thu giảm {fmt(anRevenue)} vì lịch sử mua của An biến mất. CASCADE đúng cho quan hệ "con thuộc về cha" (order_items
            thuộc orders), nhưng sai cho dữ liệu cần giữ như đơn hàng, thanh toán. Một cú click của admin đã xoá chứng từ kế toán.
          </p>
        ),
        code: 'schema.sql:15',
        log: log.warn(`doanh thu -${fmt(anRevenue)}`),
      },
      () => {
        s.cust = s.cust.filter((x) => !x.x);
        s.ord = s.ord.filter((x) => !x.x);
        s.items = s.items.filter((x) => !x.x);
        s.hl = {};
        s.term = [cmd('SELECT sum(quantity * unit_price) FROM order_items;'), err(` ${fmt(s.items.reduce((a, it) => a + it.qty * it.price, 0))}   -- mất ${fmt(anRevenue)}`)];
      },
    );
  } else {
    r.step(
      {
        title: 'Xoá khách An: SET NULL va vào NOT NULL',
        note: (
          <p>
            SET NULL muốn chạy <code>UPDATE orders SET customer_id = NULL</code> cho đơn 1 và 3, nhưng cột đang là <code>NOT NULL</code>. Hai
            ràng buộc mâu thuẫn, database từ chối cả câu lệnh (lỗi 23502). Lỗi này hay gặp khi đổi ON DELETE mà quên xem định nghĩa cột.
          </p>
        ),
        code: 'schema.sql:14-15',
        log: log.warn('ERROR 23502 null value in column "customer_id" violates not-null constraint'),
      },
      () => {
        clear();
        s.hl = { cust: [0], ord: anOrders };
        s.bad = anOrders.map((i) => `ord:${i}:cid`);
        s.term = [
          cmd('DELETE FROM customers WHERE id = 1;'),
          err('ERROR: null value in column "customer_id" of relation "orders" violates not-null constraint'),
        ];
      },
    );
    r.step(
      {
        title: 'Bỏ NOT NULL thì được, nhưng đơn thành mồ côi',
        note: (
          <p>
            Nếu cho phép NULL, xoá An thành công và đơn 1, 3 còn lại với <code>customer_id = NULL</code>: không biết ai mua, không giao lại hàng
            hay hoàn tiền được. SET NULL hợp với quan hệ tuỳ chọn (vd <code>assigned_to</code> của một ticket), không hợp với "đơn này của ai".
          </p>
        ),
        code: 'schema.sql:14',
        log: log.warn('orders 1, 3: customer_id = NULL'),
      },
      () => {
        s.bad = anOrders.map((i) => `ord:${i}:cid`);
        s.cust[0].x = true;
        anOrders.forEach((i) => (s.ord[i].cid = null));
        s.term = [out('-- nếu customer_id cho phép NULL:'), cmd('DELETE FROM customers WHERE id = 1;'), ok('DELETE 1'), err('-- đơn 1, 3: customer_id = NULL')];
      },
    );
  }

  r.step(
    {
      title: 'Tổng kết: mỗi sự thật ở một chỗ, luật nằm trong database',
      note: (
        <>
          <p>
            Bảng phẳng: 1 bảng, 0 ràng buộc, 4 kiểu bất thường. Sau chuẩn hoá: 4 bảng, mỗi bảng có khoá chính; khoá ngoại nối 1-n và n-n; NOT
            NULL, UNIQUE, CHECK chặn dữ liệu sai ngay cửa; <code>unit_price</code> là phi chuẩn hoá có chủ đích. Đọc tốn thêm JOIN, ghi thì
            luôn đúng.
          </p>
          <p>
            Thử đổi <b>Thao tác</b> để xem từng bất thường (sửa, thêm, xoá, dữ liệu sai) ở cả ba giai đoạn, và đổi <b>ON DELETE</b> để thấy xoá
            khách còn đơn ra sao. Tiếp theo: <a href="#/lesson/transactions-acid">Transaction &amp; ACID</a> để ghi nhiều bảng cùng lúc mà không
            dở dang.
          </p>
        </>
      ),
      code: 'schema.sql:1-26',
      log: log.ok('4 bảng · PK · FK · NOT NULL · UNIQUE · CHECK'),
    },
    () => {
      s.cust = s.cust.filter((x) => !x.x);
      s.hl = {};
      s.bad = [];
      s.rej = null;
      s.issues = { upd: 'ok', ins: 'ok', del: 'ok', bad: 'ok' };
      s.term = [
        out('-- bảng phẳng: 1 bảng, 0 luật'),
        ok('-- chuẩn hoá: 4 bảng'),
        ok('--   PK, FK (1-n, n-n)'),
        ok('--   NOT NULL, UNIQUE, CHECK'),
        ok('--   snapshot unit_price'),
      ];
    },
  );

  return r.frames;
}

/* ---------------- Hiển thị ---------------- */

const TONE_OF_COL: Record<string, Tone> = {
  no: 'dns',
  customer: 'app',
  phone: 'app',
  email: 'app',
  products: 'net',
  product: 'net',
  price: 'net',
  qty: 'dns',
  total: 'dns',
};

function Cell({ s, k, v, tone, struck }: { s: S; k: string; v: ReactNode; tone?: Tone; struck?: boolean }) {
  const bad = s.bad.includes(k);
  return (
    <span
      style={{
        color: bad ? 'var(--c-danger)' : tone ? `var(--c-${tone})` : undefined,
        fontWeight: bad ? 700 : undefined,
        background: bad ? 'color-mix(in srgb, var(--c-danger) 16%, transparent)' : undefined,
        borderRadius: 3,
        padding: bad ? '0 2px' : undefined,
        textDecoration: struck ? 'line-through' : undefined,
        opacity: struck ? 0.55 : 1,
      }}
    >
      {v}
    </span>
  );
}

function Terminal({ s }: { s: S }) {
  const color: Record<TermKind, string> = {
    cmd: 'var(--text)',
    ok: 'var(--c-ok)',
    err: 'var(--c-danger)',
    out: 'var(--muted)',
  };
  return (
    <Html x={680} y={60} w={262} h={425}>
      <div
        style={{
          height: '100%',
          border: '1.5px solid var(--line-2)',
          borderRadius: 10,
          background: 'var(--panel-2)',
          padding: '6px 10px',
        }}
      >
        <div style={{ fontSize: 15, color: 'var(--muted)', marginBottom: 4 }}>psql · shop</div>
        {s.term.map((l, i) => (
          <div
            key={i}
            style={{
              fontFamily: 'var(--mono)',
              fontSize: 11,
              lineHeight: 1.35,
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              color: color[l.k],
              fontWeight: l.k === 'cmd' ? 600 : 400,
              marginTop: l.k === 'cmd' && i > 0 ? 5 : 0,
            }}
          >
            {l.k === 'cmd' ? `=> ${l.t}` : l.t}
          </div>
        ))}
      </div>
    </Html>
  );
}

function FlatView({ s }: { s: S }) {
  const flat = s.phase === 'flat';
  const rows = flat ? s.sheet : s.rows1;
  const tk: TableKey = flat ? 'sheet' : 'r1';
  const cols = flat
    ? (['no', 'customer', 'phone', 'email', 'products', 'total'] as const)
    : (['no', 'customer', 'phone', 'email', 'product', 'qty', 'price'] as const);
  const head = flat ? ['#', 'khách', 'SĐT', 'email', 'sản phẩm', 'tổng'] : ['#', 'khách', 'SĐT', 'email', 'sản phẩm', 'SL', 'giá'];
  const live = rows.filter((x) => !x.x);
  const nAn = live.filter((x) => x.customer === 'An').length;
  const nAo = flat
    ? s.sheet.filter((x) => !x.x && x.products.includes('Áo')).length
    : s.rows1.filter((x) => !x.x && x.product === 'Áo').length;
  const n1 = flat ? 1 : s.rows1.filter((x) => x.no === '1').length;

  return (
    <g>
      <Html x={20} y={60} w={640} h={225}>
        <MiniTable
          title={flat ? 'orders_sheet (bảng phẳng, mọi cột là text)' : 'order_lines_1nf (1NF: mỗi ô một giá trị)'}
          tone={flat ? 'muted' : 'kernel'}
          head={head}
          rows={rows.map((row, ri) =>
            cols.map((c) => (
              <Cell
                key={c}
                s={s}
                k={`${tk}:${ri}:${c}`}
                v={(row as unknown as Record<string, string>)[c]}
                tone={TONE_OF_COL[c]}
                struck={row.x}
              />
            )),
          )}
          highlight={s.hl[tk] ?? []}
        />
      </Html>

      <Box x={20} y={298} w={640} h={190} title="Mỗi dòng đang trộn 3 loại sự thật" sub="cùng một sự thật bị chép ở nhiều dòng" tone="muted">
        <Box x={14} y={56} w={196} h={118} title="Khách hàng" sub="tên · SĐT · email" tone="app">
          <text x={12} y={68} className="label" fontSize={14}>
            An nằm ở {nAn} dòng
          </text>
          <text x={12} y={92} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
            đổi khi khách đổi số
          </text>
        </Box>
        <Box x={222} y={56} w={196} h={118} title="Sản phẩm" sub="tên · giá" tone="net">
          <text x={12} y={68} className="label" fontSize={14}>
            Áo nằm ở {nAo} dòng
          </text>
          <text x={12} y={92} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
            đổi khi shop đổi giá
          </text>
        </Box>
        <Box x={430} y={56} w={196} h={118} title="Đơn hàng" sub="số đơn · SL · tổng" tone="dns">
          <text x={12} y={68} className="label" fontSize={14}>
            {flat ? 'đơn 1: ô "Áo, Quần"' : `đơn 1 tách ${n1} dòng`}
          </text>
          <text x={12} y={92} className="label" fontSize={13} style={{ fill: 'var(--muted)' }}>
            chốt rồi thì không đổi
          </text>
        </Box>
      </Box>
    </g>
  );
}

function TableOrPlaceholder({
  s,
  name,
  x,
  y,
  w,
  h,
  children,
}: {
  s: S;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  children: ReactNode;
}) {
  if (s.tables.includes(name)) return <Html x={x} y={y} w={w} h={h}>{children}</Html>;
  return <Box x={x} y={y} w={w} h={64} title={name} sub="chưa tạo" tone="muted" dashed />;
}

function rejRow(s: S, table: TableKey, n: number): ReactNode[][] {
  if (!s.rej || s.rej.table !== table) return [];
  return [
    s.rej.cells.slice(0, n).map((c, i) => (
      <span key={i} style={{ color: 'var(--c-danger)', textDecoration: 'line-through' }}>
        {c || '∅'}
      </span>
    )),
  ];
}

function NormView({ s }: { s: S }) {
  const has = (t: string) => s.tables.includes(t);
  const custRows: ReactNode[][] = s.cust.map((c, i) => [
    <Cell key="i" s={s} k={`cust:${i}:id`} v={c.id} struck={c.x} />,
    <Cell key="n" s={s} k={`cust:${i}:name`} v={c.name} struck={c.x} />,
    <Cell key="p" s={s} k={`cust:${i}:phone`} v={c.phone || '∅'} struck={c.x} />,
    <Cell key="e" s={s} k={`cust:${i}:email`} v={c.email} struck={c.x} />,
  ]);
  const prodRows: ReactNode[][] = s.prod.map((p, i) => [
    <Cell key="i" s={s} k={`prod:${i}:id`} v={p.id} />,
    <Cell key="n" s={s} k={`prod:${i}:name`} v={p.name} />,
    <Cell key="p" s={s} k={`prod:${i}:price`} v={fmt(p.price)} />,
  ]);
  const ordRows: ReactNode[][] = s.ord.map((o, i) => [
    <Cell key="i" s={s} k={`ord:${i}:id`} v={o.id} struck={o.x} />,
    <Cell key="c" s={s} k={`ord:${i}:cid`} v={o.cid ?? '∅'} tone="app" struck={o.x} />,
    <Cell key="d" s={s} k={`ord:${i}:day`} v={o.day} struck={o.x} />,
  ]);
  const itemRows: ReactNode[][] = s.items.map((it, i) => [
    <Cell key="o" s={s} k={`items:${i}:oid`} v={it.oid} tone="dns" struck={it.x} />,
    <Cell key="p" s={s} k={`items:${i}:pid`} v={it.pid} tone="net" struck={it.x} />,
    <Cell key="q" s={s} k={`items:${i}:qty`} v={it.qty} struck={it.x} />,
    <Cell key="u" s={s} k={`items:${i}:price`} v={fmt(it.price)} struck={it.x} />,
  ]);

  return (
    <g>
      <TableOrPlaceholder s={s} name="customers" x={20} y={60} w={330} h={170}>
        <MiniTable
          title={`customers · PK id${s.cons.includes('uq') ? ' · email UNIQUE' : ''}`}
          tone="app"
          head={['id', 'name', 'phone', 'email']}
          rows={[...custRows, ...rejRow(s, 'cust', 4)]}
          highlight={s.hl.cust ?? []}
        />
      </TableOrPlaceholder>
      <TableOrPlaceholder s={s} name="orders" x={400} y={60} w={250} h={170}>
        <MiniTable
          title="orders · FK → customers"
          tone="dns"
          head={['id', 'customer_id', 'created_at']}
          rows={ordRows}
          highlight={s.hl.ord ?? []}
        />
      </TableOrPlaceholder>
      <TableOrPlaceholder s={s} name="products" x={20} y={270} w={250} h={180}>
        <MiniTable title="products · PK id" tone="net" head={['id', 'name', 'price']} rows={prodRows} highlight={s.hl.prod ?? []} />
      </TableOrPlaceholder>
      <TableOrPlaceholder s={s} name="order_items" x={318} y={270} w={342} h={212}>
        <MiniTable
          title="order_items · PK (order_id, product_id)"
          tone="kernel"
          head={['order_id', 'product_id', 'quantity', 'unit_price']}
          rows={[...itemRows, ...rejRow(s, 'items', 4)]}
          highlight={s.hl.items ?? []}
        />
      </TableOrPlaceholder>

      {has('orders') && has('customers') && (
        <>
          <Wire from={[400, 112]} to={[354, 112]} arrow="end" tone="dns" active />
          <Label x={377} y={104} size={12} anchor="middle" tone="dns">
            n:1
          </Label>
        </>
      )}
      {has('order_items') && (
        <>
          <Wire from={[560, 270]} to={[560, 60 + 66 + s.ord.length * 22]} arrow="end" tone="kernel" active />
          <Label x={568} y={262} size={12} tone="kernel">
            n:1
          </Label>
          <Wire from={[318, 330]} to={[274, 330]} arrow="end" tone="kernel" active />
          <Label x={296} y={322} size={12} anchor="middle" tone="kernel">
            n:1
          </Label>
        </>
      )}
    </g>
  );
}

const ISSUE_TEXT: Record<Issue, string> = {
  upd: 'sửa 1 nơi',
  ins: 'thêm độc lập',
  del: 'xoá không mất khách',
  bad: 'chặn dữ liệu sai',
};

function View({ frame }: ViewProps<S>) {
  const s = frame.state;
  const stages: { id: Phase; text: string }[] = [
    { id: 'flat', text: '1 bảng phẳng' },
    { id: '1nf', text: '2 1NF' },
    { id: 'norm', text: '3 tách 4 bảng' },
  ];
  let px = 940 - stages.reduce((a, st) => a + textWidth(st.text) + 14 + 8, 0) + 8;
  const issues = Object.keys(ISSUE_TEXT) as Issue[];
  let ix = 112;
  return (
    <Stage label="Thiết kế schema: từ bảng phẳng tới bảng chuẩn hoá">
      <Label x={20} y={36} size={20} weight={700}>
        Đơn hàng của shop
      </Label>
      {stages.map((st) => {
        const x = px;
        px += textWidth(st.text) + 14 + 8;
        return <Pill key={st.id} x={x} y={22} text={st.text} tone={st.id === s.phase ? 'ok' : 'muted'} solid={st.id === s.phase} />;
      })}

      {s.phase === 'norm' ? <NormView s={s} /> : <FlatView s={s} />}
      <Terminal s={s} />

      <Label x={20} y={518} size={14} tone="muted">
        Kiểm chứng:
      </Label>
      {issues.map((k) => {
        const st = s.issues[k];
        const text = `${st === 'ok' ? '✓' : st === 'bad' ? '✗' : '?'} ${ISSUE_TEXT[k]}`;
        const x = ix;
        ix += textWidth(text) + 14 + 10;
        return <Pill key={k} x={x} y={503} text={text} tone={st === 'ok' ? 'ok' : st === 'bad' ? 'danger' : 'muted'} />;
      })}
    </Stage>
  );
}

/* ---------------- Giải thích ---------------- */

function Explain() {
  return (
    <>
      <h2>Vì sao cần thiết kế bảng cẩn thận?</h2>
      <p>
        Schema là hợp đồng dài hạn nhất của một hệ thống backend: code viết lại được trong một tuần, còn dữ liệu sai đã nằm trong bảng thì phải
        dọn bằng tay, và đổi cấu trúc bảng lớn phải chạy migration hàng giờ. Một bảng "giống Excel" dễ làm lúc đầu, nhưng sinh ra ba bất thường
        kinh điển khi dữ liệu thay đổi:
      </p>
      <ul>
        <li>
          <b>Update anomaly</b>: một sự thật nằm ở nhiều dòng, sửa sót một dòng là mâu thuẫn (An có hai SĐT).
        </li>
        <li>
          <b>Insertion anomaly</b>: không ghi được một sự thật nếu thiếu sự thật khác (sản phẩm chưa ai mua).
        </li>
        <li>
          <b>Deletion anomaly</b>: xoá một sự thật kéo theo mất sự thật khác (huỷ đơn cuối cùng làm mất khách).
        </li>
      </ul>

      <h2>Cách hoạt động: chuẩn hoá từng bước</h2>
      <ol>
        <li>
          <b>1NF</b>: mỗi ô một giá trị nguyên tử, không danh sách, không nhóm cột lặp (<code>product1, product2, product3</code> cũng là vi
          phạm).
        </li>
        <li>
          <b>2NF</b>: với khoá ghép, mọi cột phải phụ thuộc vào <i>toàn bộ</i> khoá. Trong <code>order_lines_1nf</code> khoá là (order_no,
          product) nhưng tên khách chỉ phụ thuộc order_no: vi phạm.
        </li>
        <li>
          <b>3NF</b>: không có phụ thuộc bắc cầu. SĐT phụ thuộc khách, khách phụ thuộc đơn, nên SĐT không được nằm trong bảng đơn.
        </li>
      </ol>
      <p>
        Mẹo thực hành, không cần nhớ định nghĩa: với mỗi cột, hỏi "giá trị này thuộc về <i>cái gì</i>?". Mỗi "cái gì" là một bảng, có khoá chính
        riêng. Quan hệ 1-n: bảng phía n giữ khoá ngoại. Quan hệ n-n: thêm bảng nối giữ hai khoá ngoại.
      </p>

      <h2>Các ràng buộc và khi nào dùng</h2>
      <table>
        <thead>
          <tr>
            <th>Ràng buộc</th>
            <th>Chặn gì</th>
            <th>Mã lỗi PostgreSQL</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>PRIMARY KEY</td>
            <td>trùng hoặc NULL ở khoá chính</td>
            <td>23505 / 23502</td>
          </tr>
          <tr>
            <td>NOT NULL</td>
            <td>thiếu giá trị bắt buộc</td>
            <td>23502</td>
          </tr>
          <tr>
            <td>UNIQUE</td>
            <td>trùng email, trùng mã đơn</td>
            <td>23505</td>
          </tr>
          <tr>
            <td>CHECK</td>
            <td>số lượng âm, giá âm, trạng thái lạ</td>
            <td>23514</td>
          </tr>
          <tr>
            <td>FOREIGN KEY</td>
            <td>tham chiếu tới dòng không tồn tại, xoá cha còn con</td>
            <td>23503</td>
          </tr>
        </tbody>
      </table>
      <p>
        App nên bắt mã lỗi (SQLSTATE) để trả HTTP đúng: 23505 thành 409 Conflict, 23514/23503 thành 422. Đừng "SELECT kiểm tra trước rồi mới
        INSERT": hai request đồng thời cùng thấy "chưa có" và cùng chèn; chỉ ràng buộc trong database mới chặn được.
      </p>

      <h2>Khoá chính: bigint hay UUID?</h2>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>bigint identity</th>
            <th>UUID v4</th>
            <th>UUID v7</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Kích thước</td>
            <td>8 byte</td>
            <td>16 byte</td>
            <td>16 byte</td>
          </tr>
          <tr>
            <td>Chèn vào B-tree</td>
            <td>luôn ở cuối, gọn</td>
            <td>rải ngẫu nhiên, nhiều page split</td>
            <td>gần cuối (có thứ tự thời gian)</td>
          </tr>
          <tr>
            <td>Sinh ở client / nhiều DB</td>
            <td>không</td>
            <td>có</td>
            <td>có</td>
          </tr>
          <tr>
            <td>Lộ số lượng qua URL</td>
            <td>có (/orders/1042)</td>
            <td>không</td>
            <td>lộ thời điểm tạo</td>
          </tr>
        </tbody>
      </table>
      <p>
        Mặc định hợp lý cho hầu hết bảng: <code>bigint GENERATED ALWAYS AS IDENTITY</code> (chuẩn SQL, thay cho <code>serial</code> cũ). Cần id
        sinh phân tán hoặc không muốn lộ số lượng thì dùng UUID v7 (xem bài <a href="#/lesson/id-generation">Sinh ID</a>). Khoá tự nhiên như
        email, SĐT, mã số thuế: đặt UNIQUE, đừng làm khoá chính vì chúng có thể đổi.
      </p>

      <h2>Phi chuẩn hoá có chủ đích</h2>
      <p>
        Chuẩn hoá không phải tôn giáo. Có hai lý do chính đáng để lưu dữ liệu "trùng":
      </p>
      <ul>
        <li>
          <b>Snapshot lịch sử</b>: <code>unit_price</code>, địa chỉ giao hàng, tên sản phẩm lúc mua. Đây không thật sự là trùng, vì "giá lúc
          mua" và "giá hôm nay" là hai sự thật khác nhau.
        </li>
        <li>
          <b>Tối ưu đọc</b>: cột <code>orders.total</code> tính sẵn, bảng đếm like… Khi đó phải có cơ chế giữ đồng bộ (cùng transaction, trigger,
          hoặc job đối soát), và chấp nhận rủi ro lệch.
        </li>
      </ul>
      <p>
        NoSQL đẩy lựa chọn này đi xa hơn: thiết kế theo truy vấn, nhúng dữ liệu vào nhau (bài{' '}
        <a href="#/lesson/nosql-modeling">Mô hình dữ liệu NoSQL</a>).
      </p>

      <h2>Lỗi hay gặp &amp; hiểu nhầm</h2>
      <ul>
        <li>
          <b>Lưu tiền bằng float/double.</b> Dùng <code>numeric</code> hoặc số nguyên đơn vị nhỏ nhất. Kiểu <code>money</code> của PostgreSQL
          phụ thuộc locale, cũng nên tránh.
        </li>
        <li>
          <b>Quên index cho cột khoá ngoại.</b> PostgreSQL không tự tạo (MySQL InnoDB thì có). Thiếu index, JOIN chậm và xoá cha phải quét cả
          bảng con. Xem bài <a href="#/lesson/indexing">Index</a>.
        </li>
        <li>
          <b>CASCADE ở chỗ không nên.</b> Một lệnh xoá khách lặng lẽ xoá chứng từ. Với dữ liệu tiền bạc, dùng RESTRICT và soft delete.
        </li>
        <li>
          <b>"Kiểm tra trong code là đủ".</b> Code có nhiều đường ghi và có race condition; ràng buộc trong database là tuyến phòng thủ cuối.
        </li>
        <li>
          <b>Lưu danh sách trong một cột text/JSON rồi lọc bằng LIKE.</b> Nếu cần lọc, đếm, ràng buộc theo từng phần tử, đó là một bảng con.
          (<code>jsonb</code> hợp cho thuộc tính linh hoạt ít truy vấn, không thay được quan hệ.)
        </li>
        <li>
          <b>Tách quá tay.</b> Bảng riêng cho "giới tính" hay "tỉnh thành" chỉ để đạt chuẩn: CHECK hoặc enum đơn giản hơn nhiều.
        </li>
      </ul>

      <h2>Tự quan sát</h2>
      <pre>
        <code>{`-- Xem cấu trúc, index, ràng buộc của một bảng
\\d+ orders

-- Liệt kê khoá ngoại và hành vi ON DELETE
SELECT conname, conrelid::regclass AS bang, confdeltype
FROM pg_constraint WHERE contype = 'f';
-- confdeltype: a = NO ACTION, r = RESTRICT, c = CASCADE, n = SET NULL

-- Tìm khoá ngoại chưa có index (cột đầu của index phải là cột FK)
SELECT c.conrelid::regclass, a.attname
FROM pg_constraint c
JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
WHERE c.contype = 'f'
  AND NOT EXISTS (SELECT 1 FROM pg_index i
                  WHERE i.indrelid = c.conrelid AND i.indkey[0] = c.conkey[1]);`}</code>
      </pre>
      <p>
        Bước tiếp theo: ghi vào nhiều bảng (orders + order_items) phải nằm trong một transaction, xem{' '}
        <a href="#/lesson/transactions-acid">Transaction &amp; ACID</a>. Truy vấn ghép bảng: <a href="#/lesson/sql-joins">SQL JOIN</a> và{' '}
        <a href="#/lesson/group-by">GROUP BY</a>.
      </p>
    </>
  );
}

const lesson: Lesson<S> = {
  id: 'schema-design',
  section: 'db',
  order: 521,
  level: 'Fresher',
  title: 'Thiết kế bảng: khoá chính, khoá ngoại & chuẩn hoá',
  short: 'Thiết kế schema',
  summary:
    'Từ một bảng tính lặp dữ liệu tới các bảng chuẩn hoá: khoá chính, khoá ngoại, ràng buộc NOT NULL/UNIQUE/CHECK, quan hệ 1-n và n-n, và lúc nào chấp nhận phi chuẩn hoá.',
  code: [
    { name: 'sheet.sql', lang: 'sql', source: SHEET_SQL, caption: 'Bảng phẳng và 1NF' },
    { name: 'schema.sql', lang: 'sql', source: SCHEMA_SQL, caption: 'Schema đã chuẩn hoá (PostgreSQL)' },
    { name: 'ops.sql', lang: 'sql', source: OPS_SQL, caption: 'Thao tác thử trên schema chuẩn hoá' },
  ],
  inputs: [
    {
      key: 'op',
      label: 'Thao tác',
      type: 'select',
      options: [
        { value: 'phone', label: OP_LABEL.phone },
        { value: 'delete', label: OP_LABEL.delete },
        { value: 'product', label: OP_LABEL.product },
        { value: 'bad', label: OP_LABEL.bad },
      ],
      hint: 'Chạy cùng một thao tác trên bảng phẳng, 1NF và schema chuẩn hoá',
    },
    {
      key: 'ondelete',
      label: 'ON DELETE của orders.customer_id',
      type: 'select',
      options: [
        { value: 'restrict', label: 'RESTRICT: chặn xoá' },
        { value: 'cascade', label: 'CASCADE: xoá theo' },
        { value: 'setnull', label: 'SET NULL: bỏ trống' },
      ],
      hint: 'Cuối bài thử xoá khách An khi An còn đơn',
    },
  ],
  defaults: { op: 'phone', ondelete: 'restrict' },
  build,
  View,
  Explain,
  legend: [
    { tone: 'app', label: 'Thông tin khách' },
    { tone: 'net', label: 'Thông tin sản phẩm' },
    { tone: 'dns', label: 'Thông tin đơn' },
    { tone: 'kernel', label: 'Bảng nối / 1NF' },
    { tone: 'danger', label: 'Bất thường / bị chặn' },
    { tone: 'ok', label: 'Đã kiểm chứng' },
  ],
};

export default lesson;
