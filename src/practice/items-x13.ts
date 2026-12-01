import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x13). */
export const ITEMS_X13: PracticeItem[] = [
  /* ================= web-basics: schema-design ================= */
  {
    id: 'web-basics.schema-duplicate-phone-count',
    phase: 'web-basics',
    lesson: 'schema-design',
    kind: 'debug',
    prompt:
      'Shop lưu đơn trong một bảng phẳng: mỗi dòng đơn chép tên, SĐT, email của khách. Báo cáo "số khách" đếm theo SĐT ra 5.212, nhưng đội CSKH chắc chắn chỉ có khoảng 4.980 người. Màn hình "sửa thông tin khách" của app cập nhật như dưới. Nguyên nhân chính là gì?',
    code: `-- màn hình chi tiết đơn → nút "Sửa SĐT"
UPDATE orders_flat SET phone = $1 WHERE order_id = $2;

-- báo cáo
SELECT count(DISTINCT phone) FROM orders_flat;   -- 5212`,
    options: [
      {
        text: 'count(DISTINCT) không chính xác với bảng lớn, cần dùng GROUP BY',
        why: 'count(DISTINCT phone) đếm chính xác. Con số sai vì dữ liệu sai, không phải vì cách đếm.',
      },
      {
        text: 'Khách đổi SĐT chỉ được sửa ở đơn đang mở; các đơn cũ giữ số cũ, nên một người bị đếm thành hai',
        correct: true,
        why: 'Update anomaly: cùng một sự thật (SĐT của khách) nằm ở nhiều dòng, sửa một dòng là lệch. Khoảng 230 khách đổi số là đủ tạo ra chênh lệch này. Cách sửa gốc: bảng customers riêng, đơn chỉ giữ customer_id.',
      },
      {
        text: 'Thiếu index trên cột phone nên truy vấn đọc sót dòng',
        why: 'Index chỉ ảnh hưởng tốc độ, không bao giờ làm kết quả nhiều hay ít hơn.',
      },
      {
        text: 'Có khách nhập SĐT có dấu cách, cần chuẩn hoá chuỗi trước khi đếm',
        why: 'Có thể góp một phần nhỏ, nhưng không giải thích được việc code chỉ cập nhật một đơn. Dù chuẩn hoá chuỗi, số cũ và số mới của cùng một người vẫn bị đếm hai lần.',
      },
    ],
  },
  {
    id: 'web-basics.schema-pk-public-id',
    phase: 'web-basics',
    lesson: 'schema-design',
    kind: 'tradeoff',
    prompt:
      'Bảng orders trên một PostgreSQL, khoảng 50 đơn/giây. id hiện trong URL công khai /orders/{id}. Yêu cầu: đối thủ không đoán được shop có bao nhiêu đơn mỗi ngày, và chèn vẫn nhanh khi bảng lên hàng trăm triệu dòng. Bạn chọn khoá chính nào?',
    options: [
      {
        text: 'bigint GENERATED ALWAYS AS IDENTITY, hiển thị thẳng trong URL',
        why: 'Chèn rất nhanh, nhưng id tăng dần: đặt hai đơn cách nhau một ngày rồi trừ id là biết số đơn/ngày. Không đạt yêu cầu thứ nhất.',
      },
      {
        text: 'UUID v4 (gen_random_uuid())',
        why: 'Không lộ số lượng, nhưng giá trị ngẫu nhiên làm mỗi lần chèn rơi vào một trang index bất kỳ: nhiều page split, index phình, cache kém khi bảng lớn.',
      },
      {
        text: 'Email khách + thời điểm đặt làm khoá chính ghép',
        why: 'Khoá tự nhiên có thể đổi (khách đổi email), dài, lộ thông tin cá nhân trong URL, và có thể trùng nếu đặt hai đơn cùng mili giây.',
      },
      {
        text: 'UUID v7: 16 byte, phần đầu là thời gian nên chèn gần cuối index, không lộ số thứ tự',
        correct: true,
        why: 'UUID v7 có thứ tự theo thời gian nên chèn gần như tuần tự như bigint, phần ngẫu nhiên che số lượng. Đổi lại lộ thời điểm tạo và tốn 16 byte. Một cách khác cũng hợp lệ: bigint nội bộ + cột public_id ngẫu nhiên UNIQUE dùng cho URL.',
      },
    ],
  },
  {
    id: 'web-basics.schema-set-null-not-null',
    phase: 'web-basics',
    lesson: 'schema-design',
    kind: 'predict',
    prompt: 'Khách id = 1 có 2 đơn hàng. Chạy câu DELETE dưới đây. Điều gì xảy ra?',
    code: `CREATE TABLE orders (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id bigint NOT NULL REFERENCES customers (id)
              ON DELETE SET NULL
);

DELETE FROM customers WHERE id = 1;`,
    options: [
      {
        text: 'Khách bị xoá, 2 đơn còn lại với customer_id = NULL',
        why: 'Đó là ý định của SET NULL, nhưng cột đang NOT NULL. Hành động SET NULL không được miễn ràng buộc NOT NULL.',
      },
      {
        text: 'Lỗi 23502 (null value in column "customer_id" violates not-null constraint), không dòng nào bị xoá',
        correct: true,
        why: 'Hành động ON DELETE SET NULL cập nhật customer_id thành NULL, đụng NOT NULL, nên cả câu DELETE thất bại và được huỷ trọn. Muốn SET NULL thì cột phải cho phép NULL.',
      },
      {
        text: 'Khách và 2 đơn đều bị xoá vì không đặt được NULL thì database chuyển sang CASCADE',
        why: 'PostgreSQL không bao giờ tự đổi hành động khoá ngoại. Ràng buộc mâu thuẫn thì báo lỗi.',
      },
      {
        text: 'Khách bị xoá, 2 đơn vẫn giữ customer_id = 1 trỏ vào dòng không tồn tại',
        why: 'Khoá ngoại tồn tại chính là để không bao giờ có tham chiếu treo như vậy.',
      },
    ],
  },
  {
    id: 'web-basics.schema-constraint-facts',
    phase: 'web-basics',
    lesson: 'schema-design',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ phát biểu đúng về ràng buộc và kiểu dữ liệu trong PostgreSQL.',
    options: [
      {
        text: 'PRIMARY KEY và UNIQUE đều tự tạo một B-tree index',
        correct: true,
        why: 'Database cần index để kiểm tra trùng nhanh, nên tạo sẵn (vd customers_pkey, customers_email_key).',
      },
      {
        text: 'Khai báo FOREIGN KEY thì PostgreSQL tự tạo index cho cột khoá ngoại ở bảng con',
        why: 'Sai: chỉ phía được tham chiếu (khoá chính của bảng cha) có index. Cột orders.customer_id phải tự CREATE INDEX, nếu không JOIN và DELETE khách sẽ quét cả bảng orders. MySQL InnoDB thì tự tạo.',
      },
      {
        text: 'CHECK (quantity > 0) được kiểm tra ở cả INSERT và UPDATE',
        correct: true,
        why: 'Mọi dòng mới hoặc dòng bị sửa đều phải thoả CHECK; vi phạm thì lỗi 23514 và câu lệnh bị huỷ.',
      },
      {
        text: 'Kiểm tra email trùng bằng SELECT trong code trước khi INSERT là đủ, không cần UNIQUE',
        why: 'Hai request đồng thời cùng SELECT thấy "chưa có" rồi cùng INSERT. Chỉ UNIQUE trong database chặn được race này; app bắt lỗi 23505 để trả 409.',
      },
      {
        text: 'numeric(12,2) lưu 0.1 chính xác, còn double precision thì không',
        correct: true,
        why: 'double là số thực nhị phân: 0.1 + 0.2 ra 0.30000000000000004. Tiền phải dùng numeric hoặc số nguyên đơn vị nhỏ nhất.',
      },
    ],
  },
  {
    id: 'web-basics.schema-review-orders',
    phase: 'web-basics',
    lesson: 'schema-design',
    kind: 'review',
    prompt:
      'Yêu cầu: mỗi email chỉ một tài khoản; đơn hàng là chứng từ, phải giữ lại kể cả khi khách xoá tài khoản; tiền chính xác tới đồng; số lượng luôn dương. Đánh dấu các dòng không đáp ứng yêu cầu.',
    lines: [
      'CREATE TABLE customers (',
      '  id     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,',
      '  email  text NOT NULL,',
      '  phone  text',
      ');',
      'CREATE TABLE orders (',
      '  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,',
      '  customer_id bigint NOT NULL REFERENCES customers (id) ON DELETE CASCADE,',
      '  total       double precision NOT NULL,',
      '  created_at  timestamptz NOT NULL DEFAULT now()',
      ');',
      'CREATE TABLE order_items (',
      '  order_id   bigint REFERENCES orders (id) ON DELETE CASCADE,',
      '  product_id bigint REFERENCES products (id),',
      '  quantity   int NOT NULL,',
      '  unit_price numeric(12,2) NOT NULL,',
      '  PRIMARY KEY (order_id, product_id)',
      ');',
    ],
    bugs: [
      { line: 3, why: 'Thiếu UNIQUE: hai tài khoản có thể dùng chung một email. Kiểm tra trong code không chặn được khi hai request đến cùng lúc.' },
      {
        line: 8,
        why: 'ON DELETE CASCADE: xoá khách là xoá luôn mọi đơn (và qua dòng 13, mọi order_items). Chứng từ phải giữ thì dùng RESTRICT, kèm soft delete hoặc ẩn danh hoá khách.',
      },
      { line: 9, why: 'double precision cho tiền: sai số nhị phân, cộng nhiều đơn sẽ lệch khi đối soát. Dùng numeric(12,2) hoặc bigint đơn vị nhỏ nhất.' },
      { line: 15, why: 'Thiếu CHECK (quantity > 0): số lượng 0 hoặc âm vẫn ghi được.' },
    ],
    explain:
      'Sửa: email text NOT NULL UNIQUE; customer_id … ON DELETE RESTRICT (xoá khách = ẩn danh hoá, không xoá dòng); total numeric(12,2) (hoặc bỏ hẳn, tính bằng SUM từ order_items); quantity int NOT NULL CHECK (quantity > 0). Dòng 13 CASCADE là đúng: dòng đơn thuộc về đơn. Thêm CREATE INDEX ON orders (customer_id).',
  },
  {
    id: 'web-basics.schema-normalize-order',
    phase: 'web-basics',
    lesson: 'schema-design',
    kind: 'order',
    prompt: 'Bạn nhận một bảng tính đơn hàng phẳng (tên, SĐT khách lặp mỗi dòng, ô "Áo, Quần"). Sắp xếp các bước để chuyển nó thành schema chuẩn hoá.',
    steps: [
      'Tách ô nhiều giá trị: mỗi món một dòng, mỗi ô một giá trị (1NF)',
      'Với từng cột, xác định nó phụ thuộc vào cái gì: khách, sản phẩm, đơn hay cặp (đơn, sản phẩm)',
      'Mỗi nhóm thành một bảng có khoá chính riêng: customers, products, orders, order_items',
      'Nối bằng khoá ngoại: orders.customer_id (1-n), order_items là bảng nối (n-n)',
      'Thêm NOT NULL, UNIQUE, CHECK và index cho các cột khoá ngoại',
      'Chuyển dữ liệu cũ sang, rồi JOIN lại để đối chiếu với bảng tính ban đầu',
    ],
    explain:
      '1NF trước để mỗi ô có nghĩa rõ ràng; sau đó mới phân tích phụ thuộc (tinh thần 2NF/3NF) để tách bảng. Khoá ngoại chỉ đặt được khi các bảng đích đã có khoá chính. Ràng buộc nên có trước khi nạp dữ liệu thật để dữ liệu bẩn bị phát hiện ngay lúc chuyển; cuối cùng JOIN lại để chứng minh không mất thông tin.',
  },
  {
    id: 'web-basics.schema-unit-price-snapshot',
    phase: 'web-basics',
    lesson: 'schema-design',
    kind: 'open',
    prompt:
      'Bảng products đã có cột price. Vì sao order_items vẫn nên lưu unit_price? Việc này có vi phạm chuẩn hoá không, và khi nào lưu dữ liệu "trùng" là chấp nhận được?',
    answer:
      'unit_price là giá khách đã trả tại thời điểm mua, còn products.price là giá niêm yết hiện tại: hai sự thật khác nhau, nên lưu riêng không phải trùng lặp thật. Nếu tính tiền đơn cũ bằng JOIN sang products, mỗi lần shop đổi giá thì hoá đơn và doanh thu quá khứ thay đổi theo, sai về kế toán. Đây là phi chuẩn hoá có chủ đích (snapshot), cùng loại với địa chỉ giao hàng hay tên sản phẩm lúc mua. Lưu dữ liệu dẫn xuất để đọc nhanh (vd orders.total) cũng chấp nhận được, miễn có cơ chế giữ đồng bộ như cập nhật trong cùng transaction và đối soát định kỳ.',
    points: [
      'Giá lúc mua và giá hiện tại là hai sự thật khác nhau',
      'JOIN sang products.price làm hoá đơn cũ đổi khi đổi giá',
      'Đây là phi chuẩn hoá có chủ đích (snapshot)',
      'Lưu dữ liệu dẫn xuất được nếu có cơ chế giữ đồng bộ',
      'Tiền lưu bằng numeric, không dùng float',
    ],
  },

  /* ================= web-basics: transactions-acid ================= */
  {
    id: 'web-basics.tx-autocommit-crash',
    phase: 'web-basics',
    lesson: 'transactions-acid',
    kind: 'predict',
    prompt:
      'Hàm chuyển tiền dưới đây chạy trên PostgreSQL. Ngay sau khi câu trừ tiền chạy xong, pod bị OOM kill trong lúc chờ API chống gian lận. Sau khi pod khởi động lại, dữ liệu sẽ thế nào?',
    code: `await pool.query("INSERT INTO transfers (from_id, to_id, amount) VALUES ($1,$2,$3)", [a, b, amt]);
await pool.query("UPDATE accounts SET balance = balance - $1 WHERE id = $2", [amt, a]);
await fraud.check(a, amt);            // ← pod bị kill ở đây
await pool.query("UPDATE accounts SET balance = balance + $1 WHERE id = $2", [amt, b]);`,
    options: [
      {
        text: 'PostgreSQL thấy connection đứt nên ROLLBACK, mọi thứ như cũ',
        why: 'Không có BEGIN nên mỗi pool.query là một transaction riêng đã COMMIT xong. Lúc connection đứt không còn transaction dở dang nào để huỷ.',
      },
      {
        text: 'Không có gì thay đổi vì hàm chưa chạy hết',
        why: 'Database không biết "hàm" là gì. Nó chỉ biết từng câu lệnh, và hai câu đầu đã COMMIT.',
      },
      {
        text: 'Crash recovery đọc WAL, phát hiện nghiệp vụ dở dang và hoàn tác câu trừ tiền',
        why: 'WAL recovery chỉ khôi phục đúng những gì đã COMMIT. Câu trừ tiền đã COMMIT, nên nó được giữ lại, không bị hoàn tác.',
      },
      {
        text: 'Có dòng transfers, tài khoản a đã bị trừ, b chưa được cộng: tiền mất khỏi hệ thống',
        correct: true,
        why: 'Autocommit: hai câu đầu đã COMMIT và nằm trên đĩa. Câu cộng tiền không bao giờ chạy. Cần gói cả ba câu trong một transaction (và đưa API ra trước BEGIN).',
      },
    ],
  },
  {
    id: 'web-basics.tx-aborted-connection-leak',
    phase: 'web-basics',
    lesson: 'transactions-acid',
    kind: 'debug',
    prompt:
      'Sau một lần chuyển tiền lỗi vì vi phạm CHECK, các endpoint không liên quan (GET /products) thỉnh thoảng trả 500 với log dưới đây, rồi tự hết sau một lúc. Nguyên nhân?',
    code: `// transfer.ts
const client = await pool.connect();
try {
  await client.query("BEGIN");
  await client.query("UPDATE accounts SET balance = balance - $1 WHERE id = $2", [amt, from]);
  await client.query("UPDATE accounts SET balance = balance + $1 WHERE id = $2", [amt, to]);
  await client.query("COMMIT");
} catch (e) {
  logger.warn("transfer failed", e);
} finally {
  client.release();
}

// log của GET /products
error: current transaction is aborted, commands ignored until end of transaction block (25P02)`,
    options: [
      {
        text: 'Mức isolation Read Committed quá thấp, cần chuyển sang Serializable',
        why: 'Mức isolation không liên quan. 25P02 nghĩa là connection đang ở trong một transaction đã hỏng mà chưa ai ROLLBACK.',
      },
      {
        text: 'Khối catch không ROLLBACK, connection về pool vẫn ở trạng thái aborted; request khác mượn đúng connection đó thì mọi câu đều bị từ chối',
        correct: true,
        why: 'Sau lỗi, transaction bị đánh dấu aborted cho tới khi có ROLLBACK. pg không tự reset khi release(). Sửa: await client.query("ROLLBACK") trong catch (hoặc client.release(err) để huỷ connection) và ném lại lỗi.',
      },
      {
        text: 'Database quá tải nên từ chối các câu lệnh mới',
        why: 'Quá tải cho lỗi timeout hoặc "too many connections", không phải 25P02.',
      },
    ],
  },
  {
    id: 'web-basics.tx-api-placement',
    phase: 'web-basics',
    lesson: 'transactions-acid',
    kind: 'tradeoff',
    prompt:
      'Chuyển tiền cần gọi API chống gian lận (p99 = 3 s, có lúc 10 s). Kết quả API quyết định có được chuyển hay không. Hiện API được gọi giữa hai câu UPDATE trong transaction, và giờ cao điểm pool 20 connection bị cạn. Cách sửa tốt nhất?',
    options: [
      {
        text: 'Tăng pool lên 300 connection',
        why: 'Chỉ đẩy nghẽn sang PostgreSQL: mỗi connection là một process, hàng trăm phiên idle in transaction vẫn giữ khoá dòng, chặn VACUUM. Gốc rễ là transaction kéo dài vì chờ mạng.',
      },
      {
        text: 'Gọi API trước, có kết quả rồi mới BEGIN và chạy các câu SQL trong vài ms',
        correct: true,
        why: 'Transaction chỉ chứa việc của database nên giữ khoá và connection rất ngắn. Số dư vẫn được bảo vệ bởi UPDATE có điều kiện hoặc CHECK bên trong transaction.',
      },
      {
        text: 'Bỏ transaction, chạy autocommit cho nhanh',
        why: 'Hết nghẽn nhưng mất tính nguyên tử: sập hay lỗi giữa chừng là tiền đã trừ mà chưa cộng.',
      },
      {
        text: 'Gọi API sau COMMIT, nếu API báo gian lận thì chuyển tiền ngược lại',
        why: 'Tiền đã tới người nhận và có thể đã bị rút; giao dịch bù cũng có thể thất bại. Kiểm tra mang tính chặn phải chạy trước khi ghi.',
      },
    ],
  },
  {
    id: 'web-basics.tx-commit-facts',
    phase: 'web-basics',
    lesson: 'transactions-acid',
    kind: 'multi',
    prompt: 'Với PostgreSQL ở cấu hình mặc định (Read Committed, synchronous_commit = on), chọn TẤT CẢ phát biểu đúng.',
    options: [
      {
        text: 'COMMIT chỉ trả về sau khi bản ghi COMMIT trong WAL đã được fsync xuống đĩa',
        correct: true,
        why: 'Đó là nền của Durability: đã báo thành công thì sống qua crash.',
      },
      {
        text: 'COMMIT phải ghi xong các trang dữ liệu (heap, index) xuống đĩa rồi mới trả về',
        why: 'Không cần: trang dữ liệu có thể ở lại shared buffers và được ghi sau (checkpoint). WAL đủ để dựng lại chúng khi crash.',
      },
      {
        text: 'Database sập trước COMMIT: sau khi khởi động lại, thay đổi của transaction đó vô hình, kể cả khi bản ghi WAL của nó đã nằm trên đĩa',
        correct: true,
        why: 'Không có bản ghi COMMIT thì transaction bị coi là đã huỷ; các phiên bản dòng của nó không bao giờ được thấy.',
      },
      {
        text: 'Phiên khác SELECT một dòng đang bị transaction chưa COMMIT sửa sẽ phải chờ khoá',
        why: 'Nhờ MVCC, người đọc không chờ người ghi: nó đọc phiên bản đã COMMIT gần nhất.',
      },
      {
        text: 'Phiên khác UPDATE cùng dòng đó sẽ phải chờ tới khi transaction kia COMMIT hoặc ROLLBACK',
        correct: true,
        why: 'Khoá ghi trên dòng được giữ tới cuối transaction. Vì vậy transaction dài làm các ghi khác xếp hàng.',
      },
    ],
  },
  {
    id: 'web-basics.tx-commit-order',
    phase: 'web-basics',
    lesson: 'transactions-acid',
    kind: 'order',
    prompt: 'Một lần chuyển tiền thành công trong transaction. Sắp xếp các sự kiện theo đúng thứ tự.',
    steps: [
      'Mượn một connection từ pool và gửi BEGIN',
      'INSERT transfers: dòng mới gắn xid, phiên khác chưa thấy',
      'UPDATE trừ tiền An: tạo phiên bản dòng mới, khoá dòng An',
      'UPDATE cộng tiền Bình: khoá dòng Bình',
      'Ghi bản ghi COMMIT vào WAL và fsync xuống đĩa',
      'Trả "COMMIT" cho app, nhả khoá; phiên khác thấy cả ba thay đổi cùng lúc',
      'Trả connection về pool',
    ],
    explain:
      'Mọi câu phải chạy trên cùng một connection đã BEGIN. Các thay đổi là bản tạm gắn xid cho tới khi bản ghi COMMIT được fsync; chỉ sau đó database mới trả lời app và cả nhóm thay đổi cùng hiện ra. Connection về pool sau cùng, khi transaction đã kết thúc sạch.',
  },
  {
    id: 'web-basics.tx-pool-estimate',
    phase: 'web-basics',
    lesson: 'transactions-acid',
    kind: 'estimate',
    prompt:
      'Giờ cao điểm có 40 lượt chuyển tiền/giây. Mỗi lượt mở transaction, chạy SQL hết khoảng 10 ms, nhưng gọi API chống gian lận 3 giây bên trong transaction. Trung bình cần bao nhiêu connection đang bị giữ cùng lúc chỉ cho luồng chuyển tiền?',
    answer: 120,
    unit: 'connection',
    tolerance: 1.5,
    solution:
      'Định luật Little: số đang bận = tốc độ đến × thời gian giữ = 40/s × 3,01 s ≈ 120 connection. Pool 20 sẽ cạn sau nửa giây. Nếu gọi API trước BEGIN, thời gian giữ chỉ còn 0,01 s: 40 × 0,01 = 0,4 connection.',
  },
  {
    id: 'web-basics.tx-review-place-order',
    phase: 'web-basics',
    lesson: 'transactions-acid',
    kind: 'review',
    prompt: 'Hàm đặt hàng dưới đây (Node.js, pg) có ý định ghi orders và order_items trong một transaction. Đánh dấu các dòng có lỗi.',
    lines: [
      'export async function placeOrder(pool: Pool, userId: number, items: Item[]) {',
      '  const client = await pool.connect();',
      '  await pool.query("BEGIN");',
      '  try {',
      '    const { rows } = await client.query(',
      '      "INSERT INTO orders (customer_id) VALUES ($1) RETURNING id", [userId]);',
      '    for (const it of items) {',
      '      await client.query("INSERT INTO order_items VALUES ($1, $2, $3, $4)",',
      '        [rows[0].id, it.productId, it.qty, it.price]);',
      '    }',
      '    await mailer.send(userId, "Đơn " + rows[0].id + " đã đặt thành công");',
      '    await client.query("COMMIT");',
      '  } catch (e) {',
      '    console.error("placeOrder failed", e);',
      '  } finally {',
      '    client.release();',
      '  }',
      '}',
    ],
    bugs: [
      {
        line: 3,
        why: 'BEGIN gửi qua pool.query, tức là trên một connection khác client. Các INSERT ở client chạy autocommit, không nguyên tử; connection nhận BEGIN bị bỏ lại ở trạng thái idle in transaction.',
      },
      {
        line: 11,
        why: 'Gửi email trước COMMIT và bên trong transaction: nếu COMMIT lỗi, khách đã nhận email cho một đơn không tồn tại; trong lúc chờ mail server, transaction giữ khoá và connection.',
      },
      {
        line: 14,
        why: 'Không ROLLBACK và nuốt lỗi: connection về pool ở trạng thái aborted (25P02 cho request sau), còn caller tưởng đặt hàng thành công.',
      },
    ],
    explain:
      'Sửa: await client.query("BEGIN"); trong catch gọi await client.query("ROLLBACK") rồi throw e; chuyển việc gửi email ra sau COMMIT (tốt hơn: ghi một dòng outbox trong cùng transaction để worker gửi, xem bài transactional-outbox).',
  },
  {
    id: 'web-basics.tx-acid-explain',
    phase: 'web-basics',
    lesson: 'transactions-acid',
    kind: 'open',
    prompt:
      'Giải thích bốn tính chất ACID bằng ví dụ chuyển tiền giữa hai tài khoản. Tính chất nào database tự đảm bảo, tính chất nào cần lập trình viên góp phần?',
    answer:
      'Chuyển tiền gồm ghi lịch sử, trừ A, cộng B. Atomicity: cả ba cùng thành công hoặc không câu nào để lại dấu vết; sập hay lỗi giữa chừng thì ROLLBACK. Consistency: từ trạng thái hợp lệ sang hợp lệ; database giữ ràng buộc như CHECK (balance >= 0), còn bất biến "tổng tiền không đổi" chỉ giữ được nếu lập trình viên gói đúng các câu vào cùng một transaction. Isolation: phiên khác không thấy trạng thái đã trừ A mà chưa cộng B; mặc định Read Committed vẫn để lọt lost update nên cần UPDATE có điều kiện hoặc khoá dòng. Durability: COMMIT trả về sau khi WAL đã fsync, nên mất điện cũng không mất. Database lo cơ chế; lập trình viên phải mở transaction đúng phạm vi, giữ nó ngắn và luôn ROLLBACK khi lỗi.',
    points: [
      'Atomicity: tất cả hoặc không gì cả, ROLLBACK khi lỗi/sập',
      'Consistency: ràng buộc do database giữ, bất biến nghiệp vụ do app gói đúng transaction',
      'Isolation: phiên khác không thấy trạng thái nửa vời; mức mặc định có giới hạn',
      'Durability: COMMIT chờ WAL fsync',
      'Lập trình viên: phạm vi transaction đúng, ngắn, luôn ROLLBACK khi lỗi',
    ],
  },
];
