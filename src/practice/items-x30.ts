import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x30). */
export const ITEMS_X30: PracticeItem[] = [
  /* ================= topo-sort ================= */
  {
    id: 'craft.topo-kahn-next',
    phase: 'craft',
    lesson: 'topo-sort',
    kind: 'predict',
    prompt:
      'DAG gồm: build → test, build → lint, test → deploy, lint → deploy. Kahn đã lấy build ra và giảm in-degree. Hàng đợi lúc này chứa gì, và deploy có in-degree bao nhiêu?',
    options: [
      {
        text: 'Hàng đợi [test, lint]; deploy còn in-degree 2',
        correct: true,
        why: 'test và lint chỉ chờ build nên về 0 và vào hàng đợi. deploy chờ cả test lẫn lint, chưa ai xong nên vẫn là 2.',
      },
      {
        text: 'Hàng đợi [test, lint, deploy]; deploy có in-degree 0',
        why: 'deploy không có cạnh từ build. Giảm in-degree chỉ áp dụng cho đỉnh nhận cạnh từ job vừa lấy ra.',
      },
      {
        text: 'Hàng đợi [test]; lint phải chờ test xong',
        why: 'test và lint không phụ thuộc nhau, cả hai cùng sẵn sàng sau build và có thể chạy song song.',
      },
      {
        text: 'Hàng đợi rỗng; deploy có in-degree 1',
        why: 'Nhầm hướng cạnh hoặc chưa giảm in-degree cho test và lint.',
      },
    ],
  },
  {
    id: 'craft.topo-silent-cycle',
    phase: 'craft',
    lesson: 'topo-sort',
    kind: 'debug',
    prompt:
      'Bộ lập lịch tự viết chạy DAG mỗi đêm và báo "DAG success". Sáng ra không ai nhận email báo cáo; log không có dòng nào của join_orders, daily_revenue, report_email. Tuần trước có PR thêm phụ thuộc join_orders → cần daily_revenue. Nguyên nhân gốc là gì?',
    code: `order := topoSort(deps)      // Kahn
for _, job := range order { run(job) }
log.Println("DAG success")`,
    options: [
      {
        text: 'PR tạo vòng join_orders ⇄ daily_revenue; topoSort trả về danh sách thiếu job mà không báo lỗi vì không so len(order) với số job',
        correct: true,
        why: 'Kahn với đồ thị có vòng chỉ xếp được các job ngoài vòng (và trước vòng). Thiếu phép so độ dài, kết quả "thành công" nhưng mất job một cách im lặng.',
      },
      {
        text: 'Worker bị thiếu, các job phía sau xếp hàng mãi không tới lượt',
        why: 'Thiếu worker chỉ làm chậm, không làm job biến mất khỏi danh sách; và vòng lặp ở đây chạy tuần tự hết danh sách.',
      },
      {
        text: 'Map trong Go duyệt ngẫu nhiên nên thứ tự sai',
        why: 'Thứ tự ngẫu nhiên giữa các job độc lập vẫn là thứ tự topo hợp lệ; không làm mất job.',
      },
      {
        text: 'join_orders lỗi và các job phía sau bị huỷ',
        why: 'Nếu vậy log phải có dòng chạy join_orders và trạng thái lỗi; ở đây nó không chạy lần nào.',
      },
    ],
  },
  {
    id: 'craft.topo-valid-orders',
    phase: 'craft',
    lesson: 'topo-sort',
    kind: 'multi',
    prompt:
      'Service khởi động với phụ thuộc: config → db, config → redis, db → migrate, migrate → http, redis → http. Chọn TẤT CẢ thứ tự chạy tuần tự hợp lệ.',
    options: [
      { text: 'config, db, redis, migrate, http', correct: true, why: 'Mọi cạnh đều đi từ trước ra sau.' },
      { text: 'config, redis, db, migrate, http', correct: true, why: 'redis và db độc lập nhau, đổi chỗ vẫn đúng.' },
      { text: 'config, db, migrate, redis, http', correct: true, why: 'redis chỉ cần config; xen sau migrate vẫn trước http.' },
      { text: 'config, db, migrate, http, redis', why: 'http cần redis xong trước; ở đây redis chạy sau http.' },
      { text: 'db, config, redis, migrate, http', why: 'db cần config; config phải đứng đầu.' },
    ],
  },
  {
    id: 'craft.topo-kahn-steps',
    phase: 'craft',
    lesson: 'topo-sort',
    kind: 'order',
    prompt: 'Xếp các bước của thuật toán Kahn (có phát hiện vòng) theo đúng thứ tự.',
    steps: [
      'Đếm in-degree của mọi đỉnh và lập danh sách cạnh ra',
      'Đưa mọi đỉnh có in-degree 0 vào hàng đợi',
      'Lấy một đỉnh khỏi hàng đợi và thêm vào kết quả',
      'Giảm in-degree các đỉnh phía sau; đỉnh nào về 0 thì vào hàng đợi',
      'Khi hàng đợi rỗng, so số đỉnh trong kết quả với tổng số đỉnh để biết có vòng không',
    ],
    explain:
      'Phải có in-degree trước mới biết ai bắt đầu được. Vòng lặp lấy ra rồi giảm in-degree lặp đến khi hàng đợi rỗng. Phép so cuối cùng là bước phát hiện vòng: thiếu đỉnh nghĩa là có đỉnh không bao giờ về 0.',
  },
  {
    id: 'craft.topo-critical-path',
    phase: 'craft',
    lesson: 'topo-sort',
    kind: 'estimate',
    prompt:
      'Pipeline dữ liệu: extract_a (10 phút) và extract_b (15 phút) không phụ thuộc gì; transform (20 phút) cần cả hai; load_dw (5 phút) và train_model (25 phút) đều chỉ cần transform. Có đủ worker để mọi job sẵn sàng chạy ngay. Cả pipeline xong sau bao nhiêu phút?',
    answer: 60,
    unit: 'phút',
    tolerance: 1.2,
    solution:
      'Đủ worker thì tổng thời gian = đường găng. transform bắt đầu khi job extract chậm nhất xong: 15 phút. transform xong ở 35. train_model (25) dài hơn load_dw (5) nên xong ở 35 + 25 = 60 phút. Chạy tuần tự mất 10 + 15 + 20 + 5 + 25 = 75 phút; thêm worker không thể xuống dưới 60.',
  },
  {
    id: 'craft.topo-review-scheduler',
    phase: 'craft',
    lesson: 'topo-sort',
    kind: 'review',
    prompt:
      'Review bộ chạy job theo phụ thuộc (Node). deps[job] là danh sách job phải xong trước job. Đánh dấu các dòng có lỗi.',
    lines: [
      'async function runDag(deps: Record<string, string[]>) {',
      '  const indeg = new Map<string, number>(), next = new Map<string, string[]>();',
      '  for (const [job, ds] of Object.entries(deps)) {',
      '    indeg.set(job, (indeg.get(job) ?? 0) + ds.length);',
      '    for (const d of ds) next.set(job, [...(next.get(job) ?? []), d]);',
      '  }',
      '  const queue = [...indeg].filter(([, n]) => n === 0).map(([j]) => j);',
      '  let done = 0;',
      '  while (queue.length) {',
      '    const job = queue.shift()!;',
      '    const ok = await run(job);',
      '    done++;',
      '    for (const n of next.get(job) ?? []) {',
      '      indeg.set(n, indeg.get(n)! - 1);',
      '      if (indeg.get(n) === 0) queue.push(n);',
      '    }',
      '  }',
      '  console.log("DAG success");',
      '}',
    ],
    bugs: [
      {
        line: 5,
        why: 'Cạnh ngược hướng: phải là next[d] chứa job (khi d xong thì báo cho job). Ghi next[job] = d làm việc giảm in-degree nhắm sai đỉnh.',
      },
      {
        line: 12,
        why: 'Không kiểm tra ok: job lỗi vẫn được tính xong và mở khoá các job phía sau, báo cáo chạy trên dữ liệu thiếu. Lỗi thì phải đánh dấu upstream_failed cho các job phía sau.',
      },
      {
        line: 18,
        why: 'Báo thành công mà không so done với số job: đồ thị có vòng sẽ bỏ sót job một cách im lặng. Phải throw khi done < indeg.size.',
      },
    ],
    explain:
      'Ba lỗi kinh điển: nhầm hướng cạnh, chạy tiếp sau job lỗi, và không phát hiện vòng. Sửa: next.set(d, [..., job]); nếu !ok thì huỷ các job phía sau và không giảm in-degree; cuối hàm kiểm tra done === indeg.size trước khi báo success.',
  },
  {
    id: 'craft.topo-compose-depends-on',
    phase: 'craft',
    lesson: 'topo-sort',
    kind: 'tradeoff',
    prompt:
      'docker-compose.yml có api depends_on: [postgres]. Thỉnh thoảng lúc `docker compose up`, api chết với "connection refused 5432" ngay khi khởi động, chạy lại thì được. Cách sửa phù hợp nhất?',
    options: [
      {
        text: 'Thêm healthcheck pg_isready cho postgres và dùng depends_on: postgres: condition: service_healthy; app vẫn retry kết nối có giới hạn',
        correct: true,
        why: 'depends_on mặc định chỉ chờ container khởi động, không chờ Postgres nhận kết nối. service_healthy biến phụ thuộc thành "đã sẵn sàng"; retry trong app bảo vệ thêm khi DB restart lúc đang chạy.',
      },
      {
        text: 'Thêm sleep 10 vào lệnh khởi động api',
        why: 'Đoán giờ giống cron giờ cố định: máy chậm vẫn hỏng, máy nhanh thì phí 10 giây mỗi lần.',
      },
      {
        text: 'Đảo thứ tự hai service trong file YAML',
        why: 'Thứ tự khai báo không quyết định thứ tự khởi động; Compose dựa trên đồ thị depends_on.',
      },
      {
        text: 'Bỏ depends_on và để restart: always tự lo',
        why: 'Chạy được sau vài lần chết, nhưng log đầy lỗi giả và thời gian khởi động không xác định; mất luôn thông tin phụ thuộc.',
      },
    ],
  },

  /* ================= config-secrets ================= */
  {
    id: 'docker.config-precedence',
    phase: 'docker',
    lesson: 'config-secrets',
    kind: 'predict',
    prompt:
      'App nạp cấu hình theo thứ tự mặc định < file < env < flag. Mặc định LOG_LEVEL=info, config/prod.yaml đặt LOG_LEVEL=warn, Deployment đặt env LOG_LEVEL=debug, lệnh khởi động không có flag log. Sau đó ai đó xoá dòng LOG_LEVEL trong prod.yaml và deploy lại. LOG_LEVEL hiệu lực là gì?',
    options: [
      { text: 'debug', correct: true, why: 'Env vẫn còn và env đè file; xoá dòng trong file không ảnh hưởng gì khi lớp cao hơn đã đặt giá trị.' },
      { text: 'info', why: 'Mặc định chỉ dùng khi không lớp nào cao hơn đặt giá trị; env vẫn đang đặt debug.' },
      { text: 'warn', why: 'Dòng warn đã bị xoá khỏi file, và kể cả còn thì env vẫn đè nó.' },
      { text: 'Rỗng, app báo lỗi thiếu LOG_LEVEL', why: 'Có mặc định trong code và có env; không thể thiếu.' },
    ],
  },
  {
    id: 'docker.config-base64',
    phase: 'docker',
    lesson: 'config-secrets',
    kind: 'debug',
    prompt:
      'Đồng nghiệp commit file k8s/secret.yaml vào repo và nói "không sao, giá trị đã được mã hoá". Nhận định nào đúng?',
    code: `apiVersion: v1
kind: Secret
metadata: { name: orders-api }
data:
  PAYMENT_API_KEY: c2tfbGl2ZV81MUh4N0hkMg==`,
    options: [
      {
        text: 'Đó chỉ là base64, ai đọc repo chạy base64 -d là có khoá; phải xoay khoá và chuyển sang secret manager/External Secrets hoặc SOPS',
        correct: true,
        why: 'Trường data của K8s Secret chỉ mã hoá base64 để chứa được byte nhị phân, không có khoá bí mật nào. Đã vào Git thì coi như lộ.',
      },
      {
        text: 'An toàn, vì etcd mã hoá Secret khi lưu',
        why: 'Encryption at rest bảo vệ dữ liệu trên đĩa etcd, không bảo vệ file YAML nằm trong Git.',
      },
      {
        text: 'An toàn nếu repo là private',
        why: 'Repo private vẫn có hàng chục người, bản clone, CI và công cụ bên thứ ba đọc được.',
      },
      {
        text: 'Chỉ cần đổi sang stringData để không ai đọc được',
        why: 'stringData là bản rõ hoàn toàn, còn tệ hơn.',
      },
    ],
  },
  {
    id: 'docker.config-failfast',
    phase: 'docker',
    lesson: 'config-secrets',
    kind: 'tradeoff',
    prompt:
      'Bản phát hành mới cần thêm biến PAYMENT_WEBHOOK_SECRET. Nếu thiếu biến này trên prod, app nên làm gì lúc khởi động?',
    options: [
      {
        text: 'In "thiếu PAYMENT_WEBHOOK_SECRET" (không in giá trị nào) rồi exit 1 trước khi mở cổng',
        correct: true,
        why: 'Pod mới CrashLoopBackOff, rolling update dừng, pod cũ vẫn phục vụ. Lỗi lộ ra ngay lúc deploy thay vì khi webhook đầu tiên đến.',
      },
      {
        text: 'Chạy tiếp, ghi cảnh báo, và trả 500 khi nhận webhook',
        why: 'Rollout hoàn tất, pod cũ bị xoá, mọi webhook lỗi cho tới khi ai đó để ý. Lỗi hiện ra xa nơi gây ra.',
      },
      {
        text: 'Dùng giá trị mặc định "changeme" để không chết',
        why: 'Secret mặc định ai cũng đoán được: kẻ xấu gửi webhook giả với chữ ký hợp lệ.',
      },
      {
        text: 'Tắt kiểm tra chữ ký webhook khi thiếu secret',
        why: 'Biến lỗi cấu hình thành lỗ hổng bảo mật âm thầm.',
      },
    ],
  },
  {
    id: 'docker.config-leak-steps',
    phase: 'docker',
    lesson: 'config-secrets',
    kind: 'order',
    prompt:
      'Khoá Stripe live vừa bị push lên GitHub trong file .env. Xếp các việc theo đúng thứ tự để vừa chặn rủi ro vừa không làm hỏng thanh toán.',
    steps: [
      'Roll key trên Stripe: có khoá mới, khoá cũ hết hạn sau 1 giờ',
      'Ghi khoá mới vào Secrets Manager',
      'Rollout lại Deployment, kiểm log khởi động thấy 4 ký tự cuối của khoá mới',
      'Khoá cũ hết hạn; xem log request của Stripe theo khoá cũ để tìm lạm dụng',
      'Thêm .env vào .gitignore, bật gitleaks ở pre-commit và CI',
    ],
    explain:
      'Việc đầu tiên là làm khoá cũ sắp chết nhưng chưa chết ngay, để kịp đưa khoá mới vào (hai khoá cùng hợp lệ). Khoá mới phải nằm trong secret manager trước khi rollout thì pod mới đọc được. Chỉ sau khi khoá cũ chết mới kết luận được ai đã dùng nó. Phòng ngừa làm sau cùng vì không giảm rủi ro của lần lộ này.',
  },
  {
    id: 'docker.config-review-loader',
    phase: 'docker',
    lesson: 'config-secrets',
    kind: 'review',
    prompt: 'Review hàm nạp cấu hình (Go). Đánh dấu các dòng có lỗi.',
    lines: [
      'func Load() (*Config, error) {',
      '	c := &Config{Port: 8080, LogLevel: "info"}',
      '	c.DatabaseURL = getenv("DATABASE_URL", "postgres://app:app@localhost/orders")',
      '	c.RedisURL = getenv("REDIS_URL", "")',
      '	c.PaymentKey = os.Getenv("PAYMENT_API_KEY")',
      '	flag.StringVar(&c.PaymentKey, "payment-key", c.PaymentKey, "khoá Stripe")',
      '	flag.Parse()',
      '	if c.RedisURL == "" {',
      '		return nil, errors.New("thiếu REDIS_URL")',
      '	}',
      '	slog.Info("config loaded", "config", fmt.Sprintf("%+v", c))',
      '	return c, nil',
      '}',
    ],
    bugs: [
      {
        line: 3,
        why: 'Mặc định cho biến bắt buộc và nhạy cảm: quên cấu hình ở prod thì app âm thầm kết nối localhost thay vì báo lỗi; còn kèm mật khẩu trong code.',
      },
      {
        line: 6,
        why: 'Cho phép truyền secret qua flag: tham số dòng lệnh hiện trong ps aux và lịch sử shell.',
      },
      {
        line: 11,
        why: 'In cả struct ra log: DATABASE_URL có mật khẩu và PaymentKey lộ vào hệ thống log. Phải che từng trường secret.',
      },
    ],
    explain:
      'Biến bắt buộc không có mặc định; validate tất cả (kể cả PaymentKey, DatabaseURL) và gom lỗi bằng errors.Join; secret chỉ nhận từ env hoặc file mount; log cấu hình đã che (***, 4 ký tự cuối).',
  },
  {
    id: 'docker.config-rotation-multi',
    phase: 'docker',
    lesson: 'config-secrets',
    kind: 'multi',
    prompt:
      'Xoay mật khẩu Postgres cho orders-api (3 pod, mỗi pod một pool 10 kết nối) mà không có request nào lỗi. Chọn TẤT CẢ việc cần làm.',
    options: [
      {
        text: 'Dùng hai role cùng quyền, bật role thứ hai với mật khẩu mới trong khi role cũ vẫn hoạt động',
        correct: true,
        why: 'Có một giai đoạn hai thông tin đăng nhập cùng hợp lệ, nên pod cũ và mới cùng chạy được.',
      },
      {
        text: 'Ghi secret version mới rồi rolling restart để pod đọc env mới',
        correct: true,
        why: 'Env chỉ được đọc lúc khởi động; phải rollout thì pod mới dùng thông tin mới.',
      },
      {
        text: 'Kiểm tra pg_stat_activity tới khi role cũ không còn kết nối, rồi mới NOLOGIN role cũ',
        correct: true,
        why: 'Có thể còn cron, worker hay công cụ BI dùng role cũ; tắt sớm là làm chết chúng.',
      },
      {
        text: 'ALTER ROLE app_blue PASSWORD mới trước, rồi mới cập nhật secret',
        why: 'Kết nối mới (pool làm mới, pod mới) sẽ lỗi xác thực cho tới khi mọi pod đã đọc mật khẩu mới.',
      },
      {
        text: 'Sửa trực tiếp env trong Deployment bằng kubectl set env cho nhanh',
        why: 'Lần deploy sau sẽ ghi đè lại giá trị cũ, và mật khẩu nằm trong lịch sử lệnh, manifest.',
      },
    ],
  },
  {
    id: 'docker.config-rotation-window',
    phase: 'docker',
    lesson: 'config-secrets',
    kind: 'estimate',
    prompt:
      'Khi roll khoá API, bạn chọn thời gian khoá cũ còn hiệu lực. Giả định: External Secrets đồng bộ mỗi 60 phút (không ép đồng bộ), rollout 10 pod với maxSurge 1, mỗi pod mất 90 giây tới Ready, cộng 15 phút dự phòng để kiểm tra. Khoá cũ cần sống tối thiểu khoảng bao nhiêu phút?',
    answer: 90,
    unit: 'phút',
    tolerance: 1.5,
    solution:
      'Trường hợp xấu nhất phải chờ cả chu kỳ đồng bộ: 60 phút. Rollout tuần tự 10 pod × 90 giây = 15 phút. Cộng 15 phút dự phòng: 60 + 15 + 15 = 90 phút. Ép đồng bộ ngay (annotate ExternalSecret force-sync) cắt bỏ 60 phút chờ, còn khoảng 30 phút.',
  },
];
