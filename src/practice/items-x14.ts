import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x14). */
export const ITEMS_X14: PracticeItem[] = [
  /* ================= optimistic-locking ================= */
  {
    id: 'data.optlock-form-serializable',
    phase: 'data',
    lesson: 'optimistic-locking',
    kind: 'predict',
    prompt:
      'Trang quản trị: An và Bình cùng mở sản phẩm 42 (GET lúc 09:00:00 và 09:00:05). An sửa giá, Bình sửa tồn kho, cả hai bấm Lưu lúc 09:00:30. Handler PUT chạy trong transaction SERIALIZABLE và ghi lại toàn bộ form. Chuyện gì xảy ra?',
    code: `-- PUT /products/42 (mỗi request một transaction)
BEGIN ISOLATION LEVEL SERIALIZABLE;
UPDATE products SET price = $form_price, stock = $form_stock WHERE id = 42;
COMMIT;`,
    options: [
      {
        text: 'Request của Bình nhận lỗi 40001 could not serialize access, không mất dữ liệu',
        why: 'Lỗi serialization chỉ xảy ra khi hai transaction chồng nhau và đọc–ghi dữ liệu của nhau. Lần đọc của Bình nằm ở request GET 25 giây trước, đã commit từ lâu; transaction PUT chỉ có một câu UPDATE, không có gì để xung đột.',
      },
      {
        text: 'Cả hai nhận 200 OK; người lưu sau ghi đè thay đổi của người lưu trước (lost update)',
        correct: true,
        why: 'Đọc (GET) và ghi (PUT) là hai transaction khác nhau. Mức cô lập chỉ bảo vệ bên trong một transaction, nên UPDATE của người sau ghi nguyên giá trị cũ từ form. Cần version/If-Match hoặc PATCH chỉ phần đổi.',
      },
      {
        text: 'UPDATE của Bình chờ khoá, rồi đọc lại giá mới của An và giữ nguyên nó',
        why: 'UPDATE có chờ khoá hàng nếu An chưa commit, nhưng nó ghi hằng số $form_price mà client gửi lên, không "giữ nguyên" cột nào. PostgreSQL không tự gộp thay đổi theo cột.',
      },
      {
        text: 'PostgreSQL tự gộp: giá của An và tồn kho của Bình đều được giữ',
        why: 'Câu UPDATE của Bình gán cả price và stock. Database làm đúng lệnh đó; không có cơ chế gộp theo cột nào.',
      },
    ],
  },
  {
    id: 'data.optlock-version-reloaded',
    phase: 'data',
    lesson: 'optimistic-locking',
    kind: 'debug',
    prompt:
      'Entity Product đã có @Version, nhưng QA vẫn tái hiện được lost update bằng hai tab trình duyệt: tab lưu sau ghi đè tab lưu trước, không có lỗi nào. Nguyên nhân?',
    code: `@PutMapping("/products/{id}") @Transactional
public void update(@PathVariable long id, @RequestBody ProductForm f) {
    Product p = repo.findById(id).orElseThrow();   // version = 8 (mới nhất)
    p.setPrice(f.price());
    p.setStock(f.stock());
}   // flush: UPDATE … WHERE id = ? AND version = 8`,
    options: [
      {
        text: 'Thiếu @Transactional(isolation = SERIALIZABLE) nên @Version không có tác dụng',
        why: 'Khoá lạc quan của Hibernate hoạt động ở mọi mức cô lập; nó dựa vào điều kiện "AND version = ?" trong câu UPDATE. Mức cô lập không phải vấn đề ở đây.',
      },
      {
        text: 'Hibernate chỉ kiểm tra version khi gọi repo.save() tường minh',
        why: 'Entity được quản lý trong transaction sẽ được flush lúc commit, có kiểm tra version. Gọi save() hay không không thay đổi điều đó.',
      },
      {
        text: 'Cột version kiểu long quá nhỏ nên bị tràn và quay về giá trị cũ',
        why: 'long tới 9,2 × 10^18; không thể tràn khi tăng mỗi lần sửa. Đây là đáp án đánh lạc hướng.',
      },
      {
        text: 'Version được so là version vừa đọc trong chính request PUT, không phải version người dùng thấy lúc mở form; phải nhận version từ client (If-Match / trường ẩn) và so với nó',
        correct: true,
        why: 'findById đọc bản mới nhất (v8) ngay trước khi lưu, nên điều kiện "version = 8" gần như luôn đúng. Version của tab cũ (v7) không bao giờ được dùng. Sửa: so p.version với If-Match, hoặc gán version client gửi làm giá trị gốc rồi để Hibernate/EF kiểm tra.',
      },
    ],
  },
  {
    id: 'data.optlock-flash-sale-choice',
    phase: 'data',
    lesson: 'optimistic-locking',
    kind: 'tradeoff',
    prompt:
      'Flash sale: một sản phẩm có 500 cái, khoảng 3.000 request "mua 1 cái" đến trong 2 giây. Logic chỉ là: còn hàng thì trừ 1 và tạo đơn, hết thì báo hết hàng. Chọn cách trừ kho nào?',
    options: [
      {
        text: 'UPDATE products SET stock = stock - 1 WHERE id = $1 AND stock > 0, 0 dòng thì báo hết hàng',
        correct: true,
        why: 'Một câu lệnh, khoá hàng chỉ giữ trong thời gian chạy câu + commit, điều kiện được đánh giá lại trên bản mới nhất nên không bán lố. Không ai phải thử lại.',
      },
      {
        text: 'Khoá lạc quan: đọc stock + version, UPDATE … AND version = ?, thử lại tối đa 5 lần',
        why: 'Hàng cực nóng: mỗi đợt chỉ một request thắng, số còn lại thử lại. Rất nhiều câu thừa và nhiều khách nhận lỗi "thử lại sau" dù kho còn hàng.',
      },
      {
        text: 'Đặt SERIALIZABLE cho transaction đọc–kiểm tra–ghi để database tự lo',
        why: 'Đúng dữ liệu, nhưng trên một hàng nóng phần lớn transaction sẽ bị huỷ với 40001 và phải thử lại, y như khoá lạc quan do database làm hộ.',
      },
      {
        text: 'Mỗi request lấy distributed lock trên Redis theo product id rồi đọc–ghi như bình thường',
        why: 'Vẫn xếp hàng một cửa như khoá bi quan nhưng thêm round trip tới Redis và rủi ro khoá hết hạn giữa chừng. Database đã có sẵn khoá hàng rẻ hơn và đúng hơn.',
      },
    ],
  },
  {
    id: 'data.optlock-form-fixes',
    phase: 'data',
    lesson: 'optimistic-locking',
    kind: 'multi',
    prompt:
      'Màn hình sửa sản phẩm: GET mở form, người dùng sửa 30 giây, PUT gửi lại cả form. Những thay đổi nào thật sự chặn được lost update khi hai người sửa cùng lúc?',
    options: [
      {
        text: 'Thêm cột version; GET trả ETag, PUT gửi If-Match, UPDATE … WHERE id = ? AND version = ?, 0 dòng thì trả 412',
        correct: true,
        why: 'Compare-and-set trên version phát hiện mọi lần ghi xen giữa lúc đọc và lúc ghi của người dùng.',
      },
      {
        text: 'Client chỉ gửi các trường đã đổi (PATCH), cột số lượng gửi dạng delta: stock = stock + $delta',
        correct: true,
        why: 'Khi hai người sửa hai cột khác nhau, mỗi câu UPDATE chỉ chạm cột của mình và phép cộng được làm trên giá trị mới nhất. (Hai người cùng đặt một cột thì vẫn cần version để phát hiện.)',
      },
      {
        text: 'Giữ nguyên giá trị gốc lúc mở form và ghi WHERE id = ? AND price = $giá_gốc AND stock = $tồn_gốc',
        correct: true,
        why: 'Cũng là compare-and-set, chỉ là so cả các cột thay vì một cột version. Dài dòng và phải nhớ đủ cột, nhưng đúng.',
      },
      {
        text: 'Trong handler PUT: BEGIN; SELECT … FOR UPDATE; UPDATE cả form; COMMIT',
        why: 'Khoá lấy lúc lưu chỉ xếp hàng vài mili giây; người sau vẫn ghi giá trị form đã đọc từ 30 giây trước.',
      },
      {
        text: 'Đặt REPEATABLE READ cho transaction của PUT',
        why: 'Lần đọc nằm ở request GET, ngoài transaction này. Mức cô lập không thấy được nó.',
      },
      {
        text: 'Khi nhận 412, client tự gửi lại đúng request PUT đó với ETag mới',
        why: 'Gửi lại form cũ với version mới là quay về "ai ghi sau thắng". Phải cho người dùng xem và gộp thay đổi.',
      },
    ],
  },
  {
    id: 'data.optlock-review-retry',
    phase: 'data',
    lesson: 'optimistic-locking',
    kind: 'review',
    prompt: 'Hàm trừ kho dùng khoá lạc quan có thử lại. Đánh dấu các dòng gây lỗi khi nhiều request cùng mua.',
    lines: [
      'async function buy(id: number) {',
      '  const { rows: [p] } = await pool.query(',
      '    "SELECT stock, version FROM products WHERE id = $1", [id]);',
      '  for (let attempt = 1; attempt <= 3; attempt++) {',
      '    if (p.stock < 1) throw new SoldOut();',
      '    const r = await pool.query(',
      '      "UPDATE products SET stock = $2, version = version + 1 WHERE id = $1 AND version = $3",',
      '      [id, p.stock - 1, p.version]);',
      '    if (r.rowCount === 1) return;',
      '  }',
      '  await pool.query("UPDATE products SET stock = stock - 1 WHERE id = $1", [id]);',
      '}',
    ],
    bugs: [
      {
        line: 2,
        why: 'Đọc stock/version nằm ngoài vòng lặp: lần thử 2 và 3 dùng lại đúng version cũ đã thua, nên chắc chắn lại nhận 0 dòng. Thử lại mà không đọc lại là vô nghĩa.',
      },
      {
        line: 11,
        why: 'Hết lượt thử thì trừ kho "cho chắc" mà không kiểm tra stock > 0 và không tăng version: có thể trừ khi đã hết hàng (lỗi CHECK hoặc bán lố), và làm các request khác không biết hàng đã đổi.',
      },
    ],
    explain:
      'Đưa SELECT vào trong vòng lặp để mỗi lần thử đọc bản mới nhất; hết lượt thì trả 409 thay vì ghi bừa. Với thao tác chỉ trừ 1 như thế này, gọn nhất là một câu UPDATE … SET stock = stock - 1 WHERE id = $1 AND stock > 0.',
  },
  {
    id: 'data.optlock-http-flow',
    phase: 'data',
    lesson: 'optimistic-locking',
    kind: 'order',
    prompt: 'Sắp xếp luồng khoá lạc quan qua HTTP khi người dùng lưu một bản đã cũ.',
    steps: [
      'Client gọi GET /products/42 và nhận header ETag: "7"',
      'Người dùng sửa form trên trình duyệt',
      'Client gửi PUT kèm If-Match: "7"',
      'Server chạy UPDATE … WHERE id = 42 AND version = 7 và nhận UPDATE 0',
      'Server trả 412 Precondition Failed',
      'Client GET lại (ETag: "8"), hiện khác biệt để người dùng gộp',
      'Client gửi PUT với If-Match: "8" và nhận 200 kèm ETag: "9"',
    ],
    explain:
      'ETag mang version từ lúc đọc; If-Match gửi nó trở lại lúc ghi. UPDATE 0 nghĩa là ai đó đã ghi sau lúc đọc (version đã là 8), nên server từ chối bằng 412 thay vì ghi đè. Client phải đọc lại bản mới và để người dùng quyết định trước khi gửi lại với version mới.',
  },
  {
    id: 'data.optlock-hot-row-throughput',
    phase: 'data',
    lesson: 'optimistic-locking',
    kind: 'estimate',
    prompt:
      'Trừ kho bằng khoá bi quan: BEGIN, SELECT … FOR UPDATE, UPDATE, COMMIT. Mỗi transaction giữ khoá hàng khoảng 4 ms (3 round trip tới DB cộng commit). Một sản phẩm hot nhận rất nhiều request. Tối đa khoảng bao nhiêu đơn mỗi giây có thể trừ kho thành công cho sản phẩm đó?',
    answer: 250,
    unit: 'đơn/giây',
    solution:
      'Mọi transaction trên cùng một hàng phải xếp hàng qua một khoá, nên thông lượng ≈ 1 / thời gian giữ khoá = 1000 ms / 4 ms = 250 đơn/giây, bất kể server có bao nhiêu CPU hay connection. Muốn tăng phải giảm thời gian giữ khoá: một câu UPDATE nguyên tử (~0,5 ms) cho khoảng 2.000 đơn/giây; xa hơn nữa thì chia kho thành nhiều hàng.',
  },
  {
    id: 'data.optlock-explain-choice',
    phase: 'data',
    lesson: 'optimistic-locking',
    kind: 'open',
    prompt: 'Lost update là gì? So sánh khoá lạc quan, khoá bi quan và cập nhật nguyên tử, và nói khi nào bạn chọn từng cách.',
    answer:
      'Lost update xảy ra khi hai luồng cùng đọc một bản ghi, tính giá trị mới trong ứng dụng rồi ghi lại: luồng ghi sau xoá kết quả của luồng trước mà không ai được báo. Khoá bi quan (SELECT … FOR UPDATE trong transaction) bắt người đến sau chờ ngay từ lúc đọc; hợp với thao tác ngắn phía server có tranh chấp cao, nhưng tuyệt đối không giữ khoá qua thao tác của người dùng. Khoá lạc quan thêm cột version và ghi có điều kiện "AND version = ?", 0 dòng thì báo 409/412 và đọc lại; hợp với form có ít người sửa trùng, nhưng tốn công thử lại khi hàng bị tranh nhiều. Cập nhật nguyên tử để database làm phép tính trong một câu (stock = stock - 1 WHERE stock > 0), khoá ngắn nhất, nhanh nhất, nhưng chỉ dùng được khi logic viết gọn bằng SQL và không phát hiện được hai người cùng đặt một cột thành hai giá trị khác nhau.',
    points: [
      'Lost update: đọc–sửa–ghi xen nhau, người ghi sau xoá thay đổi của người trước trong im lặng',
      'Bi quan: FOR UPDATE, người sau chờ; hợp thao tác ngắn tranh chấp cao; không giữ khoá qua UI',
      'Lạc quan: version + UPDATE có điều kiện, 0 dòng → 409/412; hợp xung đột hiếm, tốn khi hàng nóng',
      'Nguyên tử: database tự đọc–tính–ghi trong một câu; nhanh nhất nhưng chỉ cho phép tính viết được bằng SQL',
      'Mức cô lập không cứu được khi lần đọc và lần ghi ở hai request khác nhau',
    ],
  },

  /* ================= timestamps-timezone ================= */
  {
    id: 'data.tz-date-utc-session',
    phase: 'data',
    lesson: 'timestamps-timezone',
    kind: 'predict',
    prompt:
      'Cột created_at là timestamptz. Một đơn được đặt lúc 06:15 ngày 01/04 giờ Việt Nam. Báo cáo chạy từ Metabase, phiên có TimeZone = UTC. Đơn này rơi vào ngày nào?',
    code: `SELECT date(created_at) AS d, sum(total)
  FROM orders GROUP BY 1 ORDER BY 1;`,
    options: [
      {
        text: '01/04, vì timestamptz lưu kèm múi giờ VN lúc ghi',
        why: 'timestamptz không lưu múi giờ nào; nó lưu thời điểm (UTC bên trong). Thông tin "ghi từ VN" không còn.',
      },
      {
        text: 'Câu lệnh lỗi vì date() không nhận timestamptz',
        why: 'date(timestamptz) hợp lệ; nó đổi thời điểm thành ngày theo múi của phiên.',
      },
      {
        text: '31/03, vì 06:15 giờ VN là 23:15 UTC ngày 31/03 và date() cắt ngày theo TimeZone của phiên',
        correct: true,
        why: 'Dữ liệu đúng nhưng câu truy vấn không nói "theo giờ VN". Viết rõ (created_at AT TIME ZONE \'Asia/Ho_Chi_Minh\')::date để kết quả không phụ thuộc phiên.',
      },
      {
        text: 'Tuỳ múi giờ của máy chủ PostgreSQL lúc cài đặt, không phụ thuộc phiên',
        why: 'postgresql.conf chỉ cho giá trị mặc định; client (Metabase, JDBC, psql) có thể đặt TimeZone khác cho phiên, và phiên mới là thứ quyết định.',
      },
    ],
  },
  {
    id: 'data.tz-json-no-offset',
    phase: 'data',
    lesson: 'timestamps-timezone',
    kind: 'debug',
    prompt:
      'Đơn đặt lúc 23:30 giờ VN, nhưng trang quản trị (người dùng ở VN) hiện 16:30. Database và server đều đặt UTC; cột created_at kiểu timestamp. API trả JSON như dưới, frontend dùng new Date(s).toLocaleString(). Nguyên nhân?',
    code: `{ "id": 981, "created_at": "2026-03-31T16:30:00" }`,
    options: [
      {
        text: 'Chuỗi không có offset nên trình duyệt hiểu là giờ địa phương (VN) chứ không phải UTC; phải lưu timestamptz và trả chuỗi có "Z" hoặc "+07:00"',
        correct: true,
        why: 'Theo đặc tả JavaScript, dạng ngày-giờ không offset là giờ địa phương. Con số 16:30 (giờ UTC) bị đọc thành 16:30 giờ VN, lệch 7 tiếng. Gốc rễ là cột timestamp làm mất thông tin "đây là UTC".',
      },
      {
        text: 'toLocaleString() không hỗ trợ tiếng Việt nên rơi về giờ UTC',
        why: 'Ngôn ngữ chỉ ảnh hưởng định dạng hiển thị, không ảnh hưởng múi giờ dùng để đổi.',
      },
      {
        text: 'Việt Nam đang áp dụng giờ mùa hè nên lệch',
        why: 'Việt Nam không đổi giờ mùa hè từ 1975. Và giờ mùa hè chỉ gây lệch 1 tiếng, không phải 7.',
      },
      {
        text: 'Database ghi sai giờ vì đồng hồ server chưa đồng bộ NTP',
        why: 'Đồng hồ lệch NTP thường là vài giây tới vài phút. Lệch đúng 7 tiếng là dấu hiệu nhầm múi giờ.',
      },
    ],
  },
  {
    id: 'data.tz-recurring-meeting',
    phase: 'data',
    lesson: 'timestamps-timezone',
    kind: 'tradeoff',
    prompt:
      'Một nhóm ở Berlin đặt lịch họp "09:00 thứ Hai hằng tuần" (Berlin đổi giờ mùa hè vào Chủ nhật cuối tháng 3 và cuối tháng 10). Server chạy UTC. Bạn lưu lịch này thế nào?',
    options: [
      {
        text: 'Lưu next_run_at timestamptz của lần đầu, mỗi lần chạy xong cộng interval \'7 days\'',
        why: 'Ở phiên UTC, cộng 7 ngày là cộng đúng 168 giờ. Qua ngày đổi giờ cuộc họp lệch 1 tiếng so với 09:00 Berlin.',
      },
      {
        text: 'Lưu giờ 09:00 kèm offset \'+01:00\' của Berlin',
        why: 'Offset chỉ đúng một mùa: Berlin là +01:00 mùa đông, +02:00 mùa hè.',
      },
      {
        text: 'Lưu cột timestamp (không múi) với giờ đồng hồ của server',
        why: 'Giờ đồng hồ UTC của server không biết lịch đổi giờ của Berlin; lỗi y như cộng 168 giờ, còn mất luôn thông tin múi.',
      },
      {
        text: 'Lưu local_time = 09:00, thứ trong tuần, tz = \'Europe/Berlin\'; tính next_run_at (timestamptz) bằng thư viện múi giờ sau mỗi lần chạy',
        correct: true,
        why: 'Giữ đúng ý định của người dùng (09:00 giờ Berlin) và để tzdata quyết định offset từng tuần. next_run_at chỉ là giá trị tính ra cho scheduler truy vấn nhanh bằng index.',
      },
    ],
  },
  {
    id: 'data.tz-good-practices',
    phase: 'data',
    lesson: 'timestamps-timezone',
    kind: 'multi',
    prompt: 'Ứng dụng có người dùng ở nhiều nước. Những lựa chọn nào đúng?',
    options: [
      {
        text: 'created_at timestamptz NOT NULL DEFAULT now()',
        correct: true,
        why: 'Thời điểm đã xảy ra lưu bằng timestamptz, lấy giờ của database thay vì giờ client.',
      },
      {
        text: 'Ngày sinh lưu bằng kiểu date',
        correct: true,
        why: 'Ngày sinh không phải thời điểm. Lưu thành nửa đêm timestamptz sẽ lùi một ngày khi xem ở múi khác.',
      },
      {
        text: 'Báo cáo theo ngày viết (created_at AT TIME ZONE \'Asia/Ho_Chi_Minh\')::date',
        correct: true,
        why: 'Ghi rõ múi giờ của nghiệp vụ, kết quả không phụ thuộc phiên chạy truy vấn.',
      },
      {
        text: 'Lưu múi giờ người dùng dạng offset \'+07:00\' trong hồ sơ',
        why: 'Offset của nhiều nơi đổi theo mùa. Lưu tên IANA như \'Asia/Ho_Chi_Minh\', \'America/New_York\'.',
      },
      {
        text: 'Lấy created_at từ giờ thiết bị client gửi lên cho chính xác',
        why: 'Đồng hồ client có thể sai hoặc bị chỉnh tay. Dùng giờ server/DB đã đồng bộ NTP; giờ client nếu cần thì lưu riêng để phân tích.',
      },
      {
        text: 'Lọc một ngày bằng WHERE created_at::date = \'2026-03-31\' để dùng index trên created_at',
        why: 'Bọc cột trong phép ép kiểu làm index thường không dùng được, và ::date cắt theo múi của phiên. Dùng khoảng: created_at >= \'2026-03-31 00:00+07\' AND created_at < \'2026-04-01 00:00+07\'.',
      },
    ],
  },
  {
    id: 'data.tz-review-report',
    phase: 'data',
    lesson: 'timestamps-timezone',
    kind: 'review',
    prompt: 'Schema, báo cáo doanh thu tháng 3 theo giờ Việt Nam, và API trả đơn hàng. Đánh dấu các dòng sai.',
    lines: [
      'CREATE TABLE orders (',
      '  id         bigserial PRIMARY KEY,',
      '  total      bigint NOT NULL,',
      '  created_at timestamp NOT NULL DEFAULT now()',
      ');',
      "SELECT (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS d, sum(total)",
      '  FROM orders',
      " WHERE created_at::date BETWEEN '2026-03-01' AND '2026-03-31'",
      ' GROUP BY 1 ORDER BY 1;',
      '// API (Node + pg)',
      'const r = await pool.query("SELECT id, created_at FROM orders WHERE id = $1", [id]);',
      'res.json({ id, created_at: r.rows[0].created_at.toISOString().slice(0, 19) });',
    ],
    bugs: [
      {
        line: 4,
        why: 'timestamp không múi giờ: giá trị lưu là giờ đồng hồ theo múi của phiên lúc ghi, đổi server/container là dữ liệu lẫn lộn. Với kiểu này, AT TIME ZONE ở dòng 6 còn mang nghĩa ngược lại (hiểu con số là giờ VN).',
      },
      {
        line: 8,
        why: 'created_at::date chặn dùng index và cắt ngày theo giờ đã lưu/múi phiên chứ không theo giờ VN. Lọc bằng khoảng thời điểm: >= \'2026-03-01 00:00+07\' AND < \'2026-04-01 00:00+07\'.',
      },
      {
        line: 12,
        why: 'slice(0, 19) cắt mất chữ "Z": client nhận chuỗi không offset và hiểu theo giờ địa phương của nó. Trả nguyên toISOString() (hoặc để res.json tự serialize Date).',
      },
    ],
    explain:
      'Đổi cột sang timestamptz; báo cáo giữ AT TIME ZONE \'Asia/Ho_Chi_Minh\' ở SELECT nhưng lọc bằng khoảng thời điểm có offset; API trả chuỗi ISO-8601 đầy đủ có "Z" để mỗi client tự đổi sang múi của người xem.',
  },
  {
    id: 'data.tz-instant-pipeline',
    phase: 'data',
    lesson: 'timestamps-timezone',
    kind: 'order',
    prompt: 'Sắp xếp đường đi đúng của thời điểm tạo đơn, từ lúc tạo tới lúc hiển thị cho người xem ở Tokyo.',
    steps: [
      'Database lấy now() làm created_at khi INSERT',
      'Cột timestamptz lưu thời điểm (UTC bên trong)',
      'Driver đọc ra kiểu thời điểm (Instant, DateTime<Utc>, DateTimeOffset…)',
      'API serialize thành chuỗi ISO-8601 có offset, vd "2026-03-31T16:30:00Z"',
      'Trình duyệt parse chuỗi thành Date (cùng thời điểm đó)',
      'Intl.DateTimeFormat đổi sang múi Asia/Tokyo: 01/04 01:30',
    ],
    explain:
      'Suốt từ database tới API, giá trị luôn là một thời điểm có nghĩa rõ ràng. Chỉ ở bước cuối, sát người dùng, mới đổi sang giờ đồng hồ của múi người xem. Đổi múi sớm hơn (ở server, ở SQL) là mất thông tin hoặc chọn nhầm múi.',
  },
  {
    id: 'data.tz-dst-wrong-days',
    phase: 'data',
    lesson: 'timestamps-timezone',
    kind: 'estimate',
    prompt:
      'Lời nhắc "09:00 mỗi ngày" cho người dùng ở New York được tạo tháng 1/2026 với lần chạy 14:00 UTC, sau đó cứ cộng 24 giờ. New York dùng giờ mùa hè từ 08/03/2026 tới hết 31/10/2026 (đổi lại vào 01/11). Trong năm 2026 có khoảng bao nhiêu ngày lời nhắc kêu sai giờ địa phương?',
    answer: 238,
    unit: 'ngày',
    tolerance: 1.5,
    solution:
      '14:00 UTC = 09:00 EST (UTC−5) nhưng = 10:00 EDT (UTC−4). Sai từ 08/03 tới 31/10: tháng 3 còn 24 ngày (8–31), tháng 4 30, tháng 5 31, tháng 6 30, tháng 7 31, tháng 8 31, tháng 9 30, tháng 10 31 → 24 + 30 + 31 + 30 + 31 + 31 + 30 + 31 = 238 ngày, tức khoảng 2/3 năm.',
  },
  {
    id: 'data.tz-explain-storage',
    phase: 'data',
    lesson: 'timestamps-timezone',
    kind: 'open',
    prompt:
      'Khác biệt giữa TIMESTAMP và TIMESTAMPTZ trong PostgreSQL là gì? Nêu cách bạn lưu, truy vấn và hiển thị thời gian trong một hệ thống có người dùng ở nhiều múi giờ.',
    answer:
      'timestamp lưu giờ đồng hồ không kèm múi, ý nghĩa phụ thuộc người ghi; timestamptz lưu một thời điểm (UTC bên trong), không lưu tên múi giờ mà chỉ dùng TimeZone của phiên để đổi khi ghi chuỗi không offset và khi hiển thị. Thời điểm đã xảy ra như created_at tôi lưu timestamptz, lấy từ now() của database chứ không lấy giờ client. Báo cáo theo ngày ghi rõ múi nghiệp vụ bằng AT TIME ZONE \'Asia/Ho_Chi_Minh\', lọc bằng khoảng thời điểm có offset để dùng index. API trả ISO-8601 có offset, frontend đổi sang múi của người xem; email/PDF dùng múi IANA lưu trong hồ sơ. Lịch lặp lại theo giờ con người lưu giờ địa phương + tên múi IANA và tính thời điểm bằng tzdata, không cộng 24 giờ; ngày sinh, ngày hết hạn dùng kiểu date. Server và log để UTC, đồng hồ đồng bộ NTP.',
    points: [
      'timestamp = giờ đồng hồ không múi; timestamptz = thời điểm, không lưu tên múi giờ',
      'Thời điểm đã xảy ra: timestamptz, lấy giờ server/DB, không tin giờ client',
      'Báo cáo theo ngày: AT TIME ZONE múi nghiệp vụ, lọc bằng khoảng có offset',
      'API trả ISO-8601 có offset; đổi sang múi người xem ở bước hiển thị',
      'Lịch lặp lại: giờ địa phương + tên IANA, không cộng 24h; ngày sinh dùng date',
    ],
  },
];
