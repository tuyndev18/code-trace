import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x24). */
export const ITEMS_X24: PracticeItem[] = [
  /* ================= senior-ops: retry-storm ================= */
  {
    id: 'senior-ops.retry-storm-fanout-estimate',
    phase: 'senior-ops',
    lesson: 'retry-storm',
    kind: 'estimate',
    prompt:
      'App gửi 1.200 request/giây vào gateway. Gateway retry tối đa 2 lần (3 lần thử), order-service gọi payment-service retry tối đa 3 lần (4 lần thử), payment-service gọi Postgres không retry. Postgres đứng hẳn vì khoá bảng, mọi lần gọi đều timeout. Ở trạng thái ổn định (người dùng vẫn gửi đều), Postgres nhận bao nhiêu truy vấn mỗi giây?',
    answer: 14400,
    unit: 'truy vấn/s',
    tolerance: 1.5,
    solution:
      'Hệ mở: người dùng mới đến đều 1.200/s bất kể hệ thống ra sao. Khi 100% lần gọi thất bại, mỗi request sinh đủ số lần thử ở mọi tầng: 3 (gateway) × 4 (order-service) × 1 (payment-service) = 12 truy vấn. Theo định luật Little, tốc độ ở trạng thái ổn định = tốc độ đến × số lần thử mỗi request = 1.200 × 12 = 14.400 truy vấn/s, bất kể timeout và backoff dài bao nhiêu (chúng chỉ dời các lần thử, không bỏ bớt). Chưa tính người dùng bấm lại.',
  },
  {
    id: 'senior-ops.retry-storm-stuck-debug',
    phase: 'senior-ops',
    lesson: 'retry-storm',
    kind: 'debug',
    prompt:
      'Migration giữ khoá bảng orders 40 giây lúc 10:00 và đã xong từ lâu. Lúc 10:25 dashboard vẫn như dưới. Điều gì đang giữ hệ thống ở trạng thái lỗi?',
    code: `pg CPU                       100%
pg_stat_statements mean_exec 1.9 ms   (bình thường)
pg_locks waiting             0
pool waiting (payment-svc)   30000 / 30000
oldest waiter                19.8 s
db queries / user request    ×61
user error rate              100%`,
    options: [
      {
        text: 'Migration còn để lại khoá trên bảng orders, cần tìm và kill tiến trình giữ khoá',
        why: 'pg_locks không còn ai chờ khoá và thời gian chạy truy vấn bình thường. Ngòi nổ đã tắt; thứ còn lại không phải khoá.',
      },
      {
        text: 'Postgres thiếu CPU, cần nâng instance lên gấp đôi',
        why: 'Tải gửi xuống gấp 61 lần nhu cầu thật. Gấp đôi sức chứa không thấm vào đâu, và failover còn gây thêm lỗi, thêm retry.',
      },
      {
        text: 'Quá tải tự duy trì: retry nhân tải ×61, hàng đợi dài 20 s vượt timeout của gateway nên mọi truy vấn chạy xong đều vô ích (goodput ≈ 0), lỗi lại sinh thêm retry',
        correct: true,
        why: 'Đây là metastable failure: chạy truy vấn nhanh, nhưng việc ở đầu hàng đã chờ 19,8 s, lâu hơn mọi deadline. Phải tắt retry và xả tải ở cửa vào để hàng đợi rút, rồi mở lại từng nấc.',
      },
      {
        text: 'Một truy vấn mới thiếu index làm Postgres chậm',
        why: 'Thời gian chạy trung bình 1,9 ms như mọi ngày. Truy vấn thiếu index sẽ làm mean_exec_time tăng vọt, ở đây không có.',
      },
    ],
  },
  {
    id: 'senior-ops.retry-storm-backoff-not-enough',
    phase: 'senior-ops',
    lesson: 'retry-storm',
    kind: 'tradeoff',
    prompt:
      'payment-service là tầng duy nhất được retry: 3 lần thử, exponential backoff + full jitter. Bình thường Postgres chạy ở 60% sức chứa. Bạn cần chắc chắn hệ thống tự về khi Postgres lỗi 100% trong 2 phút rồi hết lỗi. Nên thêm gì?',
    options: [
      {
        text: 'Tăng trần backoff từ 1 s lên 30 s để các lần retry thưa ra',
        why: 'Hệ mở: request mới đến đều, backoff chỉ dời lần thử về sau. Ở trạng thái 100% lỗi vẫn là 3 lần thử mỗi request: 60% × 3 = 180% sức chứa, vẫn vượt.',
      },
      {
        text: 'Tăng kích thước pool và hàng đợi chờ connection gấp 3 để không phải từ chối',
        why: 'Hàng đợi dài hơn deadline chỉ làm mọi request đều trễ quá hạn: DB bận làm việc cho người đã bỏ đi, goodput về 0.',
      },
      {
        text: 'Tăng lên 5 lần thử với jitter rộng hơn cho chắc',
        why: 'Càng nhiều lần thử, hệ số nhân lúc lỗi càng lớn, điểm tới hạn càng thấp.',
      },
      {
        text: 'Retry budget (retry ≤ 10% số request) cộng load shedding theo số request đang xử lý',
        correct: true,
        why: 'Budget giới hạn tổng tải lúc 100% lỗi ở 1,1 lần (66% sức chứa) nên không có trạng thái kẹt; shedding giữ hàng đợi ngắn để mọi việc được chạy đều còn người chờ kết quả.',
      },
    ],
  },
  {
    id: 'senior-ops.retry-storm-escape-order',
    phase: 'senior-ops',
    lesson: 'retry-storm',
    kind: 'order',
    prompt: 'Hệ thống đang kẹt trong quá tải dù nguyên nhân ban đầu đã hết. Sắp xếp các bước của runbook theo đúng thứ tự.',
    steps: [
      'Xác nhận ngòi nổ đã hết nhưng số truy vấn DB / request người dùng tăng vọt và lỗi gần 100%',
      'Bật kill-switch tắt retry ở các tầng giữa (runtime flag, không deploy)',
      'Gateway trả 503 + Retry-After cho gần như toàn bộ request trong một phút để hàng đợi rút về 0',
      'Mở lại 10% lưu lượng, theo dõi thời gian chờ ở hàng đợi và tỉ lệ lỗi',
      'Tăng dần 25% → 50% → 100%, chỉ lên nấc khi chờ < 200 ms và lỗi < 1%',
      'Sau khi ổn định, bật lại retry với cấu hình mới (một tầng, có budget)',
    ],
    explain:
      'Chẩn đoán trước để không sửa nhầm thứ đã hết (rollback migration, nâng DB). Tắt retry trước khi xả, nếu không lúc mở lại retry sẽ dựng lại bão ngay. Xả 100% vì chỉ cần tải còn trên sức chứa là hàng đợi không rút. Mở từng nấc vì người dùng tích tụ sẽ đổ về cùng lúc. Retry bật lại cuối cùng, đã có budget.',
  },
  {
    id: 'senior-ops.retry-storm-config-review',
    phase: 'senior-ops',
    lesson: 'retry-storm',
    kind: 'review',
    prompt: 'Cấu hình sau khi "sửa" sự cố retry storm. Đánh dấu những dòng vẫn có thể biến một đợt DB chậm vài giây thành sự cố kéo dài.',
    lines: [
      'gateway:',
      '  route: { timeout: 3s }',
      '  retry_policy:',
      '    retry_on: "connect-failure,refused-stream"',
      '    num_retries: 1',
      '    retry_back_off: { base_interval: 0.1s, max_interval: 1s }',
      '  retry_budget: { budget_percent: 10, min_retry_concurrency: 3 }',
      'order-service:',
      '  http_client: { timeout: 8s, max_retries: 3 }',
      '  propagate_deadline: false',
      'payment-service:',
      '  db: { statement_timeout: 0, max_retries: 0 }',
      '  pool: { max: 40, max_waiting: 10000 }',
      '  shedding: { max_inflight: 200 }',
    ],
    bugs: [
      { line: 9, why: 'Timeout 8 s dài hơn deadline 3 s của gateway, lại retry 3 lần: order-service tiếp tục làm việc "mồ côi" và nhân tải ×4 khi payment chậm.' },
      { line: 10, why: 'Không truyền deadline: tầng dưới không biết gateway đã bỏ cuộc, không bỏ được việc quá hạn.' },
      { line: 12, why: 'statement_timeout = 0 là không giới hạn: truy vấn của request đã bị bỏ vẫn chạy tới cùng trên Postgres.' },
      { line: 13, why: '10.000 việc chờ ở ~1.000 truy vấn/s là ~10 s chờ, gấp 3 lần deadline: hàng đợi dài hơn deadline làm mọi việc đều vô ích.' },
    ],
    explain:
      'Gateway đã đúng (retry ít, chỉ lỗi chưa xử lý, có budget). Sửa phần dưới: order-service max_retries 0 và timeout lấy từ deadline còn lại; bật propagate_deadline; statement_timeout theo deadline (vd 2,5 s); giới hạn hàng đợi theo thời gian chờ (vài trăm ms) chứ không theo số phần tử.',
  },
  {
    id: 'senior-ops.retry-storm-escape-multi',
    phase: 'senior-ops',
    lesson: 'retry-storm',
    kind: 'multi',
    prompt:
      'DB đã hết chậm 30 phút nhưng hệ thống vẫn lỗi 100%, tải xuống DB gấp 40 lần tải người dùng. Chọn TẤT CẢ hành động giúp thoát ra.',
    options: [
      {
        text: 'Tắt retry ở order-service và payment-service bằng runtime flag',
        correct: true,
        why: 'Cắt đúng cơ chế duy trì: hệ số nhân về 1, tải xuống DB về đúng tải người dùng.',
      },
      {
        text: 'Cho gateway từ chối gần hết request trong một lúc để hàng đợi rút về 0',
        correct: true,
        why: 'Chỉ khi tải xuống dưới sức chứa đủ lâu hàng đợi mới rút; xả mạnh một lần nhanh hơn chờ người dùng tự bỏ đi.',
      },
      {
        text: 'Tăng max_waiting của pool để không phải từ chối request nào',
        why: 'Hàng đợi dài hơn làm mỗi việc chờ lâu hơn deadline: càng nhiều việc vô ích, goodput vẫn 0.',
      },
      {
        text: 'Rolling restart toàn bộ service',
        why: 'Mỗi pod mới nhận ngay đúng cơn bão đó; hàng đợi đầy lại trong vài giây. Restart chỉ chữa lỗi nằm trong process.',
      },
      {
        text: 'Tăng timeout của gateway lên 30 s cho request kịp xong',
        why: 'Người dùng chờ lâu hơn rồi vẫn lỗi (họ bấm lại), và timeout dài hơn cho phép hàng đợi còn dài hơn.',
      },
      {
        text: 'Mở lại lưu lượng từng nấc với tiêu chí đo được',
        correct: true,
        why: 'Người dùng tích tụ sẽ đổ về cùng lúc; mở từng nấc tránh đẩy hệ thống quay lại qua điểm tới hạn.',
      },
    ],
  },
  {
    id: 'senior-ops.retry-storm-metastable-open',
    phase: 'senior-ops',
    lesson: 'retry-storm',
    kind: 'open',
    prompt: 'Metastable failure là gì? Vì sao một đợt DB chậm 30 giây có thể làm hệ thống sập 2 tiếng, và bạn thiết kế thế nào để điều đó không xảy ra?',
    answer:
      'Metastable failure là khi hệ thống có hai trạng thái ổn định: trạng thái tốt (tải dưới sức chứa) và trạng thái xấu (quá tải) mà chính quá tải tự duy trì nó. Ngòi nổ (DB chậm 30 s) đẩy hệ thống qua điểm tới hạn; sau đó retry ở nhiều tầng nhân tải (3 tầng × 4 lần thử = 64), timeout ngược làm tầng dưới làm việc cho request đã bị bỏ, hàng đợi dài hơn deadline khiến mọi việc đều vô ích, người dùng bấm lại: tải vẫn vượt sức chứa dù ngòi nổ đã tắt. Thoát ra bằng cách tắt retry, xả tải ở cửa vào cho hàng đợi rút, rồi mở lại từng nấc. Phòng bằng: retry ở một tầng, retry budget ~10%, backoff + jitter, truyền deadline và bỏ việc quá hạn, load shedding theo in-flight/thời gian chờ có ưu tiên, circuit breaker/adaptive throttling; và chứng minh bằng game day.',
    points: [
      'Hai trạng thái ổn định; trạng thái xấu tự duy trì sau khi ngòi nổ đã hết',
      'Cơ chế khuếch đại: retry nhân qua các tầng, timeout ngược, hàng đợi dài hơn deadline, người dùng bấm lại',
      'Thoát: tắt retry, xả tải ở cửa vào, mở lại từng nấc',
      'Phòng: retry một tầng + retry budget + deadline propagation + load shedding',
      'Kiểm chứng bằng game day và đo goodput, retry/s theo tầng',
    ],
  },

  /* ================= senior-ops: multi-tenant-saas ================= */
  {
    id: 'senior-ops.tenant-rls-review',
    phase: 'senior-ops',
    lesson: 'multi-tenant-saas',
    kind: 'review',
    prompt: 'Một đội bật Row-Level Security cho bảng hoá đơn. Đánh dấu những dòng khiến tenant vẫn có thể thấy dữ liệu của tenant khác.',
    lines: [
      'CREATE TABLE invoices (tenant_id bigint NOT NULL, id bigint NOT NULL, total numeric, PRIMARY KEY (tenant_id, id));',
      'ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;',
      "CREATE POLICY t ON invoices USING (tenant_id = current_setting('app.tenant_id')::bigint);",
      '-- app kết nối Postgres bằng role shop_owner (role đã tạo mọi bảng)',
      'CREATE VIEW invoice_totals AS SELECT tenant_id, sum(total) FROM invoices GROUP BY 1;',
      'GRANT SELECT ON invoices, invoice_totals TO shop_owner;',
      '-- middleware, mỗi request:',
      'conn = pool.acquire()',
      'conn.exec("SET app.tenant_id = \'" + req.query.tenant + "\'")',
      'conn.exec("BEGIN")',
      'rows = conn.query("SELECT * FROM invoices WHERE id = $1", [id])',
      'conn.exec("COMMIT"); pool.release(conn)',
    ],
    bugs: [
      { line: 4, why: 'Owner của bảng mặc định bỏ qua RLS. Cần FORCE ROW LEVEL SECURITY hoặc (tốt hơn) app dùng role riêng không sở hữu bảng.' },
      { line: 5, why: 'View mặc định chạy với quyền của người tạo view, nên đọc invoices bỏ qua RLS của người gọi: trả tổng của mọi tenant. Dùng WITH (security_invoker = on) (PostgreSQL 15+).' },
      { line: 9, why: 'Tenant lấy từ query string (ai cũng đổi được, lại nối chuỗi SQL) và SET cấp session ngoài transaction: rò sang request sau dùng lại connection.' },
    ],
    explain:
      "Lấy tenant từ claim đã ký; trong transaction gọi SELECT set_config('app.tenant_id', $1, true); app đăng nhập bằng role thường (không owner, không BYPASSRLS), bảng bật cả ENABLE lẫn FORCE RLS; view dùng security_invoker. Policy chỉ có USING vẫn được dùng làm WITH CHECK nên dòng 3 không lộ dữ liệu.",
  },
  {
    id: 'senior-ops.tenant-move-wal-estimate',
    phase: 'senior-ops',
    lesson: 'multi-tenant-saas',
    kind: 'estimate',
    prompt:
      'Chuyển tenant lớn ra shard riêng bằng logical replication có lọc WHERE (tenant_id = 42). Bước copy snapshot ban đầu mất 2 giờ 40 phút. Cả cụm (2.000 tenant) sinh 12 MB WAL mỗi giây. Replication slot trên primary giữ lại khoảng bao nhiêu GB WAL vào cuối bước copy?',
    answer: 115,
    unit: 'GB',
    tolerance: 1.5,
    solution:
      'WAL là của cả cụm, không lọc theo tenant: bộ lọc WHERE chỉ áp khi giải mã, còn slot giữ mọi WAL từ lúc tạo cho tới khi subscriber xác nhận. 2 giờ 40 phút = 9.600 s; 12 MB/s × 9.600 s = 115.200 MB ≈ 115 GB. Phải tính dung lượng đĩa cho primary trước khi bắt đầu và theo dõi pg_replication_slots, đặt max_slot_wal_keep_size để slot không làm đầy đĩa.',
  },
  {
    id: 'senior-ops.tenant-move-order',
    phase: 'senior-ops',
    lesson: 'multi-tenant-saas',
    kind: 'order',
    prompt: 'Sắp xếp các bước chuyển một tenant lớn từ DB chung sang shard riêng mà không dừng hệ thống.',
    steps: [
      'Tạo schema giống hệt trên shard mới, đảm bảo ID không đụng nhau',
      'Tạo publication lọc theo tenant và subscription: copy snapshot rồi stream thay đổi',
      'Theo dõi tới khi độ trễ CDC còn dưới 1 giây',
      "Đặt trạng thái tenant = 'moving': tạm giữ lệnh ghi của riêng tenant đó",
      'Chờ subscriber bắt kịp LSN cuối, đổi bảng định tuyến sang shard mới, mở ghi',
      'So số dòng và checksum hai bên, giữ dữ liệu cũ làm đường lui',
      'Sau vài ngày, xoá dữ liệu cũ trên DB chung theo lô nhỏ',
    ],
    explain:
      'Copy và CDC chạy khi tenant vẫn đọc ghi bình thường; chỉ khoá ghi khi lag đã gần 0 để thời gian khoá vài giây. Đổi định tuyến sau khi bắt kịp LSN thì không mất lệnh ghi nào. Kiểm tra rồi mới xoá, và xoá theo lô để không tạo bão WAL/khoá.',
  },
  {
    id: 'senior-ops.tenant-rls-facts',
    phase: 'senior-ops',
    lesson: 'multi-tenant-saas',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ phát biểu đúng về Row-Level Security trong PostgreSQL khi dùng cho SaaS chung bảng.',
    options: [
      {
        text: 'Owner của bảng bỏ qua RLS trừ khi bảng bật FORCE ROW LEVEL SECURITY',
        correct: true,
        why: 'Đúng: ENABLE chỉ áp cho role khác owner. App chạy bằng role owner là bẫy rất hay gặp.',
      },
      {
        text: 'Superuser và role có thuộc tính BYPASSRLS luôn bỏ qua RLS',
        correct: true,
        why: 'Đúng, kể cả khi bảng có FORCE. Role của app không bao giờ được có các quyền này.',
      },
      {
        text: "Nên đặt tenant bằng set_config('app.tenant_id', $1, true) bên trong transaction",
        correct: true,
        why: 'Đúng: is_local = true giống SET LOCAL, hết transaction là mất nên không rò qua pool; khác SET, nó nhận được tham số bind.',
      },
      {
        text: 'Có RLS thì nên bỏ WHERE tenant_id trong code cho gọn',
        why: 'Sai: điều kiện trong code giúp planner chọn index (tenant_id, …) và làm rõ ý đồ; RLS là lưới an toàn, không phải lớp chính.',
      },
      {
        text: 'Policy chỉ khai báo USING thì INSERT dòng của tenant khác vẫn lọt',
        why: 'Sai: khi không có WITH CHECK, Postgres dùng biểu thức USING để kiểm tra dòng mới cho INSERT/UPDATE.',
      },
      {
        text: 'View tạo bởi owner mặc định đọc bảng với quyền owner, nên có thể bỏ qua RLS của người gọi',
        correct: true,
        why: 'Đúng: cần security_invoker = on (PostgreSQL 15+) để view áp RLS theo người gọi.',
      },
    ],
  },
  {
    id: 'senior-ops.tenant-model-choice',
    phase: 'senior-ops',
    lesson: 'multi-tenant-saas',
    kind: 'tradeoff',
    prompt:
      'SaaS có 5.000 tenant, tenant lớn nhất chỉ chiếm 3% tài nguyên, không hợp đồng nào đòi cô lập vật lý, đội backend 4 người. Mỗi tenant cần ~40 bảng. Chọn mô hình lưu trữ?',
    options: [
      {
        text: 'Chung bảng có tenant_id, RLS, quota theo tenant; để sẵn bảng định tuyến tenant → shard để tách tenant khi cần',
        correct: true,
        why: 'Tenant nhỏ và đều: chung bảng rẻ nhất, một migration, báo cáo dễ. RLS chặn lỗi quên WHERE, quota chặn noisy neighbor, bảng định tuyến chừa đường tách tenant lớn sau này.',
      },
      {
        text: 'Schema riêng cho mỗi tenant để cô lập tốt hơn',
        why: '5.000 × 40 = 200.000 bảng: catalog phình, relcache mỗi connection lớn, migration chạy 5.000 lần với đội 4 người. Vẫn chung CPU nên không giải quyết noisy neighbor.',
      },
      {
        text: 'Mỗi tenant một database instance',
        why: 'Cô lập tốt nhất nhưng 5.000 instance gần như ngồi chơi, 5.000 bộ backup/monitor/migration: chi phí và vận hành vượt xa nhu cầu khi không ai yêu cầu.',
      },
      {
        text: 'Chung bảng, không cần RLS vì code review đã kiểm tra WHERE tenant_id',
        why: 'Một lần review sót là lộ dữ liệu của mọi tenant; lỗi này không lộ ra trong test một tenant. Cần lớp chặn ở DB và test cô lập tự động.',
      },
    ],
  },
  {
    id: 'senior-ops.tenant-pgbouncer-debug',
    phase: 'senior-ops',
    lesson: 'multi-tenant-saas',
    kind: 'debug',
    prompt:
      'Sau khi đặt PgBouncer pool_mode = transaction trước Postgres, thỉnh thoảng một tenant thấy hoá đơn của tenant khác. Bảng đã bật ENABLE + FORCE RLS, app dùng role thường. Code mỗi request như dưới. Nguyên nhân?',
    code: `await db.query("SET app.tenant_id = '" + tid + "'");   // tid từ JWT
await db.query("BEGIN");
const rows = await db.query("SELECT * FROM invoices WHERE id = $1", [id]);
await db.query("COMMIT");`,
    options: [
      {
        text: 'RLS của Postgres không hoạt động khi đi qua PgBouncer',
        why: 'RLS chạy trong Postgres, không phụ thuộc pooler. Vấn đề là giá trị tenant nào đang có trên server connection lúc SELECT chạy.',
      },
      {
        text: 'JWT bị cache nhầm giữa các người dùng ở gateway',
        why: 'Có thể xảy ra ở hệ thống khác, nhưng triệu chứng xuất hiện đúng sau khi đổi pool_mode và chỉ lác đác: dấu hiệu của server connection mang trạng thái session.',
      },
      {
        text: 'SET cấp session chạy như một transaction riêng: PgBouncer có thể chạy SET trên một server connection và BEGIN…SELECT trên connection khác, đang mang tenant của client trước',
        correct: true,
        why: "Ở chế độ transaction, mỗi transaction có thể nhận một server connection khác, và trạng thái session (SET) nằm lại trên connection đó cho client sau. Sửa: sau BEGIN gọi SELECT set_config('app.tenant_id', $1, true) trong cùng transaction.",
      },
      {
        text: 'Replica đọc bị trễ nên trả dữ liệu cũ của tenant khác',
        why: 'Replica trễ trả dữ liệu cũ của chính bảng đó, không đổi tenant được phép thấy; RLS vẫn áp trên replica.',
      },
    ],
  },
  {
    id: 'senior-ops.tenant-noisy-neighbor-open',
    phase: 'senior-ops',
    lesson: 'multi-tenant-saas',
    kind: 'open',
    prompt:
      'SaaS của bạn có 2.000 tenant trên một Postgres chung; một tenant chiếm 40% dữ liệu và mỗi sáng chạy báo cáo nặng làm p99 của mọi tenant khác vượt SLO. Trình bày cách bạn xử lý, từ ngắn hạn tới dài hạn.',
    answer:
      'Trước hết đo được theo tenant: application_name hoặc comment trong truy vấn, metric có nhãn tenant, để thấy ai dùng bao nhiêu CPU-giây. Ngắn hạn: quota theo tenant ở gateway (token bucket theo gói), đưa việc nặng vào hàng đợi công bằng (mỗi tenant 1 job nặng, toàn cụm có trần), role báo cáo với max_parallel_workers_per_gather thấp và statement_timeout. Trung hạn: tách đường báo cáo sang replica riêng (chấp nhận trễ, tránh hot_standby_feedback làm phình primary) hoặc kho cột qua CDC. Dài hạn: mô hình lai, tenant vượt ngưỡng tài nguyên chuyển ra shard riêng qua bảng định tuyến tenant → shard, di chuyển online bằng logical replication lọc tenant + khoá ghi vài giây. Mọi biện pháp đều có giá: tenant lớn chờ báo cáo lâu hơn, thêm máy, báo cáo tổng phải gộp nhiều nơi.',
    points: [
      'Đo tài nguyên theo tenant trước khi giới hạn',
      'Quota theo request và theo chi phí (job nặng, worker, timeout), hàng đợi công bằng',
      'Tách đường báo cáo: replica riêng / kho cột qua CDC, biết bẫy xung đột trên standby',
      'Tách tenant lớn ra shard riêng bằng bảng định tuyến, di chuyển online',
      'Nêu được đánh đổi của từng biện pháp',
    ],
  },
];
