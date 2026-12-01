import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x08). */
export const ITEMS_X08: PracticeItem[] = [
  /* ================= craft: unit-testing ================= */
  {
    id: 'craft.ut-flaky-happy-hour',
    phase: 'craft',
    lesson: 'unit-testing',
    kind: 'debug',
    prompt:
      'Test dưới đây xanh trên laptop của bạn (Hà Nội, chạy lúc 21:10) nhưng đỏ trên GitHub Actions dù được chạy cùng lúc. Nguyên nhân gốc là gì?',
    code: `func (s *PriceService) Quote(cart Cart, u User) int64 {
    total := subtotal(cart) * int64(100-s.repo.PercentFor(u.ID)) / 100
    if h := time.Now().Hour(); h >= 20 && h < 22 { total = total * 80 / 100 }
    return total
}
// test: want 360000
--- FAIL: TestQuote (0.00s)  Quote = 450000, want 360000`,
    options: [
      {
        text: 'Runner CI chậm hơn laptop nên phép tính bị lệch',
        why: 'Tốc độ máy không đổi kết quả phép nhân số nguyên. 450.000 là đúng giá ngoài giờ vàng, nghĩa là service đã "thấy" một giờ khác.',
      },
      {
        text: 'Stub của repo trả giá trị khác trên CI',
        why: 'Stub là code trong test, trả cùng một số ở mọi máy. 500.000 × 0,9 = 450.000 cho thấy mức VIP 10% vẫn được áp đúng; chỉ phần giờ vàng không được áp.',
      },
      {
        text: 'Service đọc giờ hệ thống: runner dùng UTC nên 21:10 giờ Việt Nam là 14:10, ngoài giờ vàng. Cần tiêm Clock và dùng giờ cố định trong test',
        correct: true,
        why: 'time.Now() là một đầu vào không tất định nằm ngầm trong code. Khác múi giờ hay khác giờ chạy đều làm kết quả đổi. Tiêm Clock (FixedClock trong test) và đặt múi giờ tường minh trong production.',
      },
      {
        text: 'Đặt biến môi trường TZ=Asia/Ho_Chi_Minh cho runner là đủ',
        why: 'Chỉ dời lỗi đi chỗ khác: test vẫn xanh lúc 21h và đỏ lúc 9h sáng. Test chỉ tất định khi chính test quyết định giờ.',
      },
    ],
  },
  {
    id: 'craft.ut-which-double',
    phase: 'craft',
    lesson: 'unit-testing',
    kind: 'tradeoff',
    prompt:
      'OrderService.place(cart) đọc tỷ giá từ RateRepo để đổi USD sang VND, rồi gọi PaymentGateway.charge(userId, amount) để trừ tiền (hàm này không trả gì hữu ích). Bạn viết unit test cho place() thế nào?',
    options: [
      {
        text: 'Stub RateRepo trả tỷ giá cố định; mock PaymentGateway và verify charge được gọi đúng 1 lần với số tiền đã tính',
        correct: true,
        why: 'RateRepo là câu hỏi: chỉ cần một giá trị đầu vào, stub là đủ. charge() là mệnh lệnh có tác dụng phụ, không trả gì để assert: kiểm "đã gọi đúng tham số" chính là kiểm hành vi.',
      },
      {
        text: 'Mock cả hai và verify thứ tự: getRate() phải được gọi trước charge()',
        why: 'Verify lời gọi getRate() và thứ tự là khoá chặt cách cài đặt. Refactor (cache tỷ giá, đọc tỷ giá sớm hơn) không đổi hành vi mà test vẫn vỡ.',
      },
      {
        text: 'Stub cả hai; assert place() không ném lỗi',
        why: 'Stub PaymentGateway không ghi lại lời gọi, nên test không biết có trừ tiền hay không, trừ bao nhiêu. Code quên gọi charge() vẫn xanh.',
      },
      {
        text: 'Dùng PaymentGateway thật ở môi trường sandbox để chắc chắn',
        why: 'Đó là integration/contract test, chậm và phụ thuộc mạng. Unit test cần nhanh, tất định; kiểm tích hợp với cổng thanh toán là một loại test khác, ít hơn.',
      },
    ],
  },
  {
    id: 'craft.ut-overmock-refactor',
    phase: 'craft',
    lesson: 'unit-testing',
    kind: 'predict',
    prompt:
      'Suite có 12 test cho PriceService, mỗi test đều có đoạn verify bên dưới. Đồng nghiệp refactor quote(): hỏi giờ trước, gọi repo sau. Giá trả về không đổi với mọi đầu vào. Chạy lại suite thì sao?',
    code: `InOrder o = inOrder(repo, clock);
o.verify(repo).percentFor(7L);
o.verify(clock).instant();
verifyNoMoreInteractions(repo);`,
    options: [
      {
        text: '12 test xanh, vì giá vẫn đúng',
        why: 'Các test này không chỉ kiểm giá, chúng kiểm cả thứ tự gọi. Thứ tự đã đổi nên verify inOrder thất bại.',
      },
      {
        text: 'Chỉ test nào có giờ vàng mới đỏ',
        why: 'Thứ tự gọi repo rồi clock đổi ở mọi đầu vào, không chỉ giờ vàng. Mọi test có inOrder đều đỏ.',
      },
      {
        text: 'Đỏ ngẫu nhiên tuỳ lần chạy',
        why: 'Không có gì ngẫu nhiên ở đây: code tuần tự, thứ tự gọi cố định. Kết quả đỏ là tất định.',
      },
      {
        text: 'Cả 12 test đỏ dù không có bug: test khoá chặt cách cài đặt (over-specification), cần chuyển sang assert kết quả',
        correct: true,
        why: 'Đây là false positive điển hình của mock quá chi tiết. Test tốt đỏ khi hành vi sai, xanh khi refactor. Bỏ inOrder và verifyNoMoreInteractions, assert giá trả về.',
      },
    ],
  },
  {
    id: 'craft.ut-coverage-mutation',
    phase: 'craft',
    lesson: 'unit-testing',
    kind: 'multi',
    prompt: 'Gói pricing có line coverage 92%, mutation score 0%. Những nhận định nào đúng?',
    options: [
      {
        text: 'Phần lớn test chạy qua code nhưng không assert được kết quả cụ thể',
        correct: true,
        why: 'Coverage đếm dòng được thực thi. Mutation score 0% nghĩa là sửa code thành sai mà không test nào đỏ: test chạy qua nhưng không kiểm.',
      },
      {
        text: 'Đổi h >= 20 thành h > 20 mà suite vẫn xanh là dấu hiệu thiếu case biên 20:00',
        correct: true,
        why: 'Mutant sống sót chỉ ra chính xác loại bug suite không bắt được. Thêm case 20:00 → 360.000 là giết được nó.',
      },
      {
        text: 'Coverage 92% chứng tỏ suite tốt, mutation testing là thừa',
        why: 'Coverage cao chỉ nói code đã chạy, không nói kết quả đã được kiểm. Test không assert vẫn cho coverage cao.',
      },
      {
        text: 'Mutation testing chạy lại suite cho từng mutant nên chậm; thường chỉ chạy cho module quan trọng hoặc file thay đổi trong PR',
        correct: true,
        why: 'Với hàng nghìn mutant, mỗi mutant một lần chạy suite, chi phí lớn. Stryker, PIT, cargo-mutants đều hỗ trợ chạy tăng dần.',
      },
      {
        text: 'Nên đặt chỉ tiêu cứng coverage 100% để đội viết test kỹ hơn',
        why: 'Chỉ tiêu cứng khuyến khích đúng loại test vô nghĩa (gọi rồi không assert) để đủ số. Coverage là đèn báo vùng chưa test, không phải điểm chất lượng.',
      },
    ],
  },
  {
    id: 'craft.ut-review-quote-test',
    phase: 'craft',
    lesson: 'unit-testing',
    kind: 'review',
    prompt: 'Review file test Vitest cho PriceService. Đánh dấu các dòng làm test không tất định hoặc không kiểm được gì.',
    lines: [
      "const repo = { percentFor: async () => 10 };",
      "let svc: PriceService;",
      "",
      "beforeEach(() => {",
      "  svc = new PriceService(repo, { now: () => new Date() });",
      "});",
      "",
      "it('VIP mua lúc 21h', async () => {",
      "  const got = await svc.quote(cart500k, vip7);",
      "  const want = Math.round(500_000 * (100 - 10) / 100 * 0.8);",
      "  expect(got).toBe(want);",
      "});",
      "",
      "it('VIP mua buổi sáng', async () => {",
      "  const got = await svc.quote(cart500k, vip7);",
      "  expect(got).toBeDefined();",
      "});",
    ],
    bugs: [
      {
        line: 5,
        why: 'Clock trả giờ thật: test "21h" chỉ xanh khi chạy trong khoảng 20:00–21:59. Phải là FixedClock với giờ cố định cho từng test.',
      },
      {
        line: 10,
        why: 'Kỳ vọng được tính bằng chính công thức trong code. Công thức sai thì kỳ vọng sai theo, test vẫn xanh. Viết thẳng con số tính tay: 360000.',
      },
      {
        line: 16,
        why: 'toBeDefined() đúng với mọi con số: test không kiểm gì, chỉ góp coverage. Phải là expect(got).toBe(450000) với giờ cố định 9:00.',
      },
    ],
    explain:
      'Tiêm clock cố định riêng cho từng test (fixedClock(21), fixedClock(9)), viết kỳ vọng là hằng số tính từ đặc tả (360.000, 450.000), thêm case biên 20:00 và 22:00. Stub repo dùng chung ở dòng 1 thì không sao vì nó không có trạng thái.',
  },
  {
    id: 'craft.ut-tdd-order',
    phase: 'craft',
    lesson: 'unit-testing',
    kind: 'order',
    prompt: 'Bạn thêm luật "giờ vàng từ 20:00 tới trước 22:00 giảm thêm 20%" theo nhịp TDD. Sắp xếp các bước theo đúng thứ tự.',
    steps: [
      'Viết test case biên: FixedClock 20:00, mong 360.000',
      'Chạy test, thấy đỏ với thông báo Quote = 450000, want 360000',
      'Viết đoạn code tối thiểu: if h >= 20 && h < 22 thì giảm 20%',
      'Chạy lại, test xanh',
      'Refactor (đặt tên hằng số, tách hàm isHappyHour) trong khi test vẫn xanh',
    ],
    explain:
      'Red → green → refactor. Thấy test đỏ trước khi viết code chứng tỏ test thật sự kiểm được luật mới (test chưa từng đỏ có thể không kiểm gì). Code chỉ viết vừa đủ cho xanh, rồi mới dọn dẹp, có test canh chừng.',
  },
  {
    id: 'craft.ut-stub-vs-db-time',
    phase: 'craft',
    lesson: 'unit-testing',
    kind: 'estimate',
    prompt:
      'Suite có 1.800 test cho tầng service, hiện mỗi test gọi PostgreSQL thật: chèn dữ liệu, truy vấn, dọn, tổng ~25 ms/test. Chuyển sang stub/fake trong RAM thì ~0,5 ms/test. Chạy tuần tự, mỗi lần chạy suite tiết kiệm khoảng bao nhiêu giây?',
    answer: 44,
    unit: 'giây',
    solution:
      'Trước: 1.800 × 25 ms = 45 s. Sau: 1.800 × 0,5 ms = 0,9 s. Tiết kiệm ≈ 44 s mỗi lần. Chạy 30 lần/ngày/người là hơn 20 phút chờ mỗi người mỗi ngày. Phần SQL vẫn cần integration test, nhưng chỉ cho tầng repository (vài chục test), không phải mọi test logic.',
  },
  {
    id: 'craft.ut-doubles-open',
    phase: 'craft',
    lesson: 'unit-testing',
    kind: 'open',
    prompt: 'Phân biệt stub, fake và mock. Khi nào dùng mỗi loại, và vì sao một suite unit test toàn xanh vẫn có thể để lọt bug?',
    answer:
      'Stub trả giá trị cố định, không logic, dùng khi SUT chỉ cần một đầu vào từ phụ thuộc (giá, giờ, cấu hình). Fake là bản cài đặt gọn chạy được thật, như repo trong RAM, hợp khi nhiều test cần hành vi gần thật. Mock ghi lại lời gọi để verify, chỉ nên dùng cho mệnh lệnh có tác dụng phụ như trừ tiền, gửi email; mock cả thứ tự gọi nội bộ làm test vỡ khi refactor. Suite xanh vẫn lọt bug vì double không chạy SQL thật, fake có thể lệch khỏi DB, test có thể thiếu assert hay thiếu case biên, và đồng hồ thật làm test flaky. Vì vậy cần integration test cho tầng DB và đo chất lượng test bằng mutation testing thay vì chỉ nhìn coverage.',
    points: [
      'Stub: giá trị cố định cho câu hỏi; fake: bản cài đặt gọn chạy được',
      'Mock: verify lời gọi, chỉ cho mệnh lệnh có tác dụng phụ, không verify thứ tự nội bộ',
      'Double không chạy SQL thật, fake có thể lệch: cần integration test với DB thật',
      'Thứ không tất định (giờ, ngẫu nhiên) phải tiêm vào',
      'Coverage không chứng minh có assert; dùng case biên và mutation testing',
    ],
  },

  /* ================= craft: integration-testing ================= */
  {
    id: 'craft.it-like-sqlite',
    phase: 'craft',
    lesson: 'integration-testing',
    kind: 'debug',
    prompt:
      'Integration test dùng SQLite in-memory, test tìm kiếm xanh. Lên production (PostgreSQL 16), khách gõ "iphone" thì ra 0 sản phẩm dù có "iPhone 15". Vì sao test không bắt được?',
    code: `SELECT id, name FROM products WHERE name LIKE '%' || $1 || '%';
-- test: search("iphone") → mong 1 kết quả`,
    options: [
      {
        text: 'Thiếu index trên cột name nên Postgres bỏ qua dòng',
        why: 'Index chỉ ảnh hưởng tốc độ, không bao giờ đổi kết quả của một truy vấn đúng. LIKE "%…%" còn không dùng được B-tree.',
      },
      {
        text: 'LIKE của SQLite không phân biệt hoa thường với chữ ASCII, còn LIKE của PostgreSQL thì có; cùng câu SQL, hai DB cho hai kết quả. Cần chạy test trên Postgres và dùng ILIKE',
        correct: true,
        why: 'DB giả lập "gần giống" khác ở đúng những chỗ tinh tế: so sánh chuỗi, mã lỗi, kiểu thời gian, khoá. Chỉ test trên cùng loại DB mới bắt được.',
      },
      {
        text: 'Dữ liệu production có khoảng trắng thừa',
        why: '"%iphone%" vẫn khớp khi có khoảng trắng hai bên. Vấn đề là chữ hoa "P" trong "iPhone".',
      },
      {
        text: 'Postgres cần ép kiểu $1 sang text',
        why: 'Tham số đã là text; nếu sai kiểu Postgres sẽ báo lỗi chứ không lặng lẽ trả 0 dòng.',
      },
    ],
  },
  {
    id: 'craft.it-rollback-other-connection',
    phase: 'craft',
    lesson: 'integration-testing',
    kind: 'predict',
    prompt:
      'Mỗi test được bọc trong một transaction và ROLLBACK khi xong. Test gọi OrderService.place() trong transaction đó, sau đó chờ worker gửi email (dùng một kết nối khác từ pool) đọc đơn và đánh dấu "đã gửi". Điều gì xảy ra?',
    options: [
      {
        text: 'Worker không thấy đơn vì nó chưa được commit; test đỏ hoặc chờ tới timeout',
        correct: true,
        why: 'Dữ liệu chưa commit chỉ nhìn thấy được trong chính transaction đó. Rollback chỉ hợp với code dùng đúng một kết nối do test truyền vào; code nhiều kết nối, job nền cần TRUNCATE hoặc DB riêng.',
      },
      {
        text: 'Test xanh, vì cùng một database thì mọi kết nối thấy nhau',
        why: 'Ở READ COMMITTED (mặc định của Postgres) và mọi mức cao hơn, kết nối khác không thấy dữ liệu chưa commit. Postgres không có dirty read.',
      },
      {
        text: 'Postgres tự commit transaction của test khi kết nối khác cần đọc',
        why: 'Không DB nào tự commit hộ một transaction đang mở. Kết nối kia chỉ thấy trạng thái đã commit trước đó.',
      },
      {
        text: 'Worker đọc được nhưng dữ liệu sẽ bị rollback cả ở kết nối của worker',
        why: 'Worker không đọc được ngay từ đầu. Và mỗi kết nối có transaction riêng; rollback của test không ảnh hưởng thay đổi worker đã commit.',
      },
    ],
  },
  {
    id: 'craft.it-parallel-isolation',
    phase: 'craft',
    lesson: 'integration-testing',
    kind: 'tradeoff',
    prompt:
      'Suite 400 integration test chạy 9 phút, đội muốn chạy 4 worker song song. Nhiều test kiểm code tự commit và job nền đọc qua kết nối khác. Chọn cách cô lập dữ liệu nào?',
    options: [
      {
        text: 'Giữ một database chung, TRUNCATE mọi bảng sau mỗi test',
        why: 'TRUNCATE xoá cả dữ liệu của test đang chạy ở worker khác và cần khoá ACCESS EXCLUSIVE, làm các worker chờ nhau: flaky và gần như tuần tự.',
      },
      {
        text: 'Bọc mỗi test trong transaction rồi rollback',
        why: 'Nhanh và an toàn khi song song, nhưng không test được code tự commit và job nền dùng kết nối khác: đúng loại test đội đang có.',
      },
      {
        text: 'Mỗi worker một database tạo từ template đã migrate (CREATE DATABASE … TEMPLATE), trong worker TRUNCATE sau mỗi test',
        correct: true,
        why: 'Worker không bao giờ đụng dữ liệu của nhau, dữ liệu được commit thật nên test được mọi loại code. Chi phí ~150 ms tạo DB mỗi worker là không đáng kể.',
      },
      {
        text: 'Không dọn gì, sinh email/ID ngẫu nhiên cho mỗi test là đủ',
        why: 'Giúp tránh trùng UNIQUE, nhưng các test đếm hay liệt kê (count, danh sách, báo cáo) vẫn thấy dữ liệu của test khác. Kết quả phụ thuộc thứ tự chạy.',
      },
    ],
  },
  {
    id: 'craft.it-postgres-only-bugs',
    phase: 'craft',
    lesson: 'integration-testing',
    kind: 'multi',
    prompt: 'Code đang test với SQLite in-memory, production chạy PostgreSQL. Những bug nào có thể lọt qua test mà chỉ lộ ra trên Postgres?',
    options: [
      {
        text: 'Bắt lỗi email trùng bằng cách so chuỗi "UNIQUE constraint failed"',
        correct: true,
        why: 'Postgres báo "duplicate key value violates unique constraint", mã SQLSTATE 23505. Code không nhận ra, trả 500 thay vì 409.',
      },
      {
        text: 'Đọc stock rồi mới trừ, không SELECT … FOR UPDATE',
        correct: true,
        why: 'Pool SQLite :memory: chỉ có 1 kết nối nên các lời gọi bị tuần tự hoá, race không bao giờ xảy ra. Postgres với pool nhiều kết nối thì bán quá số lượng.',
      },
      {
        text: 'GROUP BY created_at::date trên cột timestamptz khi session TimeZone là UTC',
        correct: true,
        why: 'Đơn lúc 00:30 giờ Việt Nam là 17:30 hôm trước theo UTC, bị tính sang ngày hôm trước. SQLite lưu chuỗi giờ địa phương nên không lộ.',
      },
      {
        text: 'Hàm Go tính tổng tiền bị tràn int32',
        why: 'Đây là bug trong code ứng dụng, unit test với số lớn bắt được, không phụ thuộc DB nào.',
      },
      {
        text: 'Thiếu dấu phẩy trong danh sách cột của câu INSERT',
        why: 'Lỗi cú pháp như vậy SQLite cũng báo ngay. Bug nguy hiểm là những câu chạy được trên cả hai nhưng cho kết quả khác.',
      },
    ],
  },
  {
    id: 'craft.it-review-setup',
    phase: 'craft',
    lesson: 'integration-testing',
    kind: 'review',
    prompt: 'Review file setup integration test (Vitest + Testcontainers). Production chạy PostgreSQL 16 với các file migration trong thư mục migrations/. Đánh dấu các dòng có vấn đề.',
    lines: [
      'let container: StartedPostgreSqlContainer;',
      'let pool: Pool;',
      '',
      'beforeEach(async () => {',
      "  container = await new PostgreSqlContainer('postgres:latest').start();",
      "  pool = new Pool({ connectionString: 'postgres://test:test@localhost:5432/test' });",
      "  await pool.query(fs.readFileSync('schema-from-orm.sql', 'utf8'));",
      '});',
      '',
      'afterEach(async () => {',
      '  await pool.end();',
      '  await container.stop();',
      '});',
    ],
    bugs: [
      {
        line: 4,
        why: 'beforeEach dựng và huỷ container cho từng test: 2–5 s mỗi test. Dựng một lần trong beforeAll cho cả file (hoặc globalSetup cho cả suite).',
      },
      {
        line: 5,
        why: 'postgres:latest trôi theo phiên bản mới nhất, khác production (16): hàm, cú pháp, planner có thể khác, và kết quả test đổi theo ngày. Ghim postgres:16-alpine.',
      },
      {
        line: 6,
        why: 'Viết cứng localhost:5432 trong khi container được ánh xạ ra cổng ngẫu nhiên: test kết nối nhầm Postgres có sẵn trên máy, hoặc không kết nối được. Dùng container.getConnectionUri().',
      },
      {
        line: 7,
        why: 'Schema sinh từ ORM khác schema thật (thiếu index biểu thức, CHECK, extension). Phải chạy đúng các file trong migrations/ như production.',
      },
    ],
    explain:
      'beforeAll: start container postgres:16-alpine một lần, tạo Pool từ getConnectionUri(), chạy migration thật. Cô lập từng test bằng BEGIN/ROLLBACK hoặc TRUNCATE trong beforeEach/afterEach. afterAll: pool.end() và container.stop().',
  },
  {
    id: 'craft.it-pipeline-order',
    phase: 'craft',
    lesson: 'integration-testing',
    kind: 'order',
    prompt: 'Sắp xếp các bước của một lần chạy integration test với Testcontainers trong CI.',
    steps: [
      'Khởi động container postgres:16-alpine',
      'Chờ Postgres sẵn sàng nhận kết nối (wait strategy / pg_isready)',
      'Lấy chuỗi kết nối với cổng ngẫu nhiên từ container',
      'Chạy các file migration của production',
      'Từng test chèn dữ liệu nó cần, gọi repository, assert, rồi dọn',
      'Dừng và xoá container (Ryuk dọn nếu tiến trình chết)',
    ],
    explain:
      'Container phải chạy và sẵn sàng thật (Postgres in "ready to accept connections" hai lần) trước khi kết nối; cổng chỉ biết sau khi container chạy; schema phải có trước khi test chèn dữ liệu; container chỉ dừng khi cả suite xong, không phải sau từng test.',
  },
  {
    id: 'craft.it-container-per-class',
    phase: 'craft',
    lesson: 'integration-testing',
    kind: 'estimate',
    prompt:
      'Dự án có 150 class integration test, mỗi class tự dựng một container Postgres mới (~3 s khởi động, chạy tuần tự). Riêng thời gian khởi động container mất bao nhiêu phút mỗi lần chạy CI? (So với dùng chung 1 container cho cả suite: ~3 s.)',
    answer: 7.5,
    unit: 'phút',
    solution:
      '150 × 3 s = 450 s = 7,5 phút chỉ để chờ container. Dùng một container cho cả suite (static container + context cache của Spring, globalSetup của Vitest, TestMain của Go, collection fixture của xUnit, OnceCell trong Rust) còn 3 s, tiết kiệm hơn 7 phút mỗi lần chạy.',
  },
  {
    id: 'craft.it-isolation-open',
    phase: 'craft',
    lesson: 'integration-testing',
    kind: 'open',
    prompt:
      'Vì sao nên chạy integration test với PostgreSQL thật thay vì H2/SQLite in-memory, và bạn cô lập dữ liệu giữa các test thế nào? Nêu đánh đổi của từng cách.',
    answer:
      'DB in-memory là một DB khác: LIKE, collation, mã lỗi ràng buộc, kiểu timestamptz và múi giờ, khoá và đồng thời, jsonb đều khác, nên test xanh trên nó không chứng minh code đúng trên Postgres. Dùng Testcontainers hoặc service container của CI để chạy đúng phiên bản Postgres với đúng migration của production, một container cho cả suite vì khởi động mất 2–5 s. Cô lập dữ liệu: rollback transaction nhanh nhất nhưng không test được code tự commit, nhiều kết nối hay job nền; TRUNCATE sau mỗi test đúng với mọi code nhưng tốn 10–30 ms và không chạy song song được; mỗi worker một database tạo từ template vừa đúng vừa song song. Không dọn thì test phụ thuộc thứ tự và flaky.',
    points: [
      'In-memory khác Postgres ở so sánh chuỗi, mã lỗi, múi giờ, khoá',
      'Cùng phiên bản DB và cùng migration với production; một container cho cả suite',
      'Rollback: nhanh nhưng không test được code tự commit hay nhiều kết nối',
      'TRUNCATE: đúng nhưng chậm hơn và không an toàn khi song song',
      'DB riêng mỗi worker (template) để chạy song song an toàn',
    ],
  },
];
