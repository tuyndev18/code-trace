import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x23). */
export const ITEMS_X23: PracticeItem[] = [
  /* ---------- bulk-import ---------- */
  {
    id: 'middle-ops.bulk-upsert-same-key',
    phase: 'middle-ops',
    lesson: 'bulk-import',
    kind: 'predict',
    prompt:
      'Worker gom 1.000 dòng CSV vào một câu INSERT nhiều dòng có ON CONFLICT DO UPDATE. File có SKU TS-0002 xuất hiện ở dòng 3 và dòng 870, cả hai rơi vào cùng một câu lệnh. Chuyện gì xảy ra?',
    code: `INSERT INTO products (seller_id, sku, name, price)
VALUES (1842,'TS-0001',…), (1842,'TS-0002',…), … (1842,'TS-0002',…)
ON CONFLICT (seller_id, sku) DO UPDATE
  SET name = EXCLUDED.name, price = EXCLUDED.price;`,
    options: [
      {
        text: 'Dòng sau ghi đè dòng trước, kết quả giữ giá của dòng 870',
        why: 'Ngộ nhận phổ biến: nghĩ upsert là “ghi đè lần lượt”. Postgres không cho một câu lệnh cập nhật cùng một dòng hai lần.',
      },
      {
        text: 'Cả câu lệnh lỗi “ON CONFLICT DO UPDATE command cannot affect row a second time”, 1.000 dòng của câu đó không vào',
        correct: true,
        why: 'Trong một câu lệnh, hai bộ giá trị cùng khoá xung đột với nhau là lỗi. Phải khử trùng trước khi gom lô: validate SKU trùng trong file, hoặc SELECT DISTINCT ON (sku) từ staging.',
      },
      {
        text: 'Dòng 870 bị bỏ qua lặng lẽ vì trùng khoá',
        why: 'Đó là hành vi của ON CONFLICT DO NOTHING với dòng đã có sẵn trong bảng, không phải của DO UPDATE với hai dòng trùng trong cùng câu.',
      },
      {
        text: 'Câu lệnh chờ khoá do chính nó giữ, gây deadlock',
        why: 'Không có deadlock: Postgres phát hiện ngay việc cập nhật cùng dòng hai lần và báo lỗi cardinality.',
      },
    ],
  },
  {
    id: 'middle-ops.bulk-copy-job-time',
    phase: 'middle-ops',
    lesson: 'bulk-import',
    kind: 'estimate',
    prompt:
      'Job import 3 triệu dòng, lô 10.000 dòng. Mỗi lô: COPY vào staging 60 ms, upsert 160 ms, ghi lỗi + checkpoint + COMMIT 10 ms. Worker chết ngay sau khi commit lô 200; lease 60 s mới hết hạn, worker mới đọc lại và bỏ qua 2 triệu dòng đầu mất 4 s. Tổng thời gian từ lúc worker đầu tiên bắt đầu tới khi xong là bao nhiêu giây?',
    answer: 133,
    unit: 'giây',
    tolerance: 1.5,
    solution:
      'Số lô: 3.000.000 / 10.000 = 300. Mỗi lô 60 + 160 + 10 = 230 ms → 300 × 0,23 = 69 s. Sự cố: chờ lease 60 s + bỏ qua phần đã commit 4 s = 64 s. Tổng ≈ 69 + 64 = 133 s. Không lô nào phải làm lại vì lô 200 đã commit cùng checkpoint. Để ý: thời gian chờ lease còn gần bằng toàn bộ thời gian nạp; lease ngắn hơn thì phục hồi nhanh hơn nhưng dễ bị hai worker giành nhau nếu một lô chạy lâu.',
  },
  {
    id: 'middle-ops.bulk-worker-review',
    phase: 'middle-ops',
    lesson: 'bulk-import',
    kind: 'review',
    prompt: 'Worker import file CSV 2 triệu dòng từ S3 vào bảng products đang phục vụ traffic. Đánh dấu các dòng sai.',
    lines: [
      'func importJob(ctx context.Context, job Job) error {',
      '    body, _ := s3c.GetObject(ctx, job.Key)',
      '    data, _ := io.ReadAll(body)',
      '    rows, _ := csv.NewReader(bytes.NewReader(data)).ReadAll()',
      '    tx, _ := pool.Begin(ctx)',
      '    var batch [][]any',
      '    for i, row := range rows[1:] {',
      '        if err := validate(row); err != nil {',
      '            return fmt.Errorf("dòng %d: %w", i+2, err)',
      '        }',
      '        batch = append(batch, toValues(job, row))',
      '        if len(batch) == 10_000 {',
      '            tx.CopyFrom(ctx, pgx.Identifier{"products"}, cols, pgx.CopyFromRows(batch))',
      '            batch = batch[:0]',
      '        }',
      '    }',
      '    return tx.Commit(ctx)',
      '}',
    ],
    bugs: [
      { line: 3, why: 'Đọc cả 300 MB vào RAM (rồi dòng 4 parse thành hàng triệu object): bộ nhớ tỉ lệ với kích thước file. Phải đọc dạng stream, giữ tối đa một lô.' },
      { line: 5, why: 'Một transaction cho cả file: giữ connection và xmin cả giờ, chết ở đâu cũng mất hết, không có checkpoint. Mỗi lô phải là một transaction riêng.' },
      { line: 9, why: 'Một dòng lỗi làm dừng cả job. Dòng lỗi phải được ghi vào bảng/báo cáo lỗi kèm số dòng rồi đi tiếp.' },
      { line: 13, why: 'COPY thẳng vào bảng chính: không có ON CONFLICT nên chạy lại thì vi phạm UNIQUE (hoặc sinh trùng nếu thiếu ràng buộc), và một dòng hỏng làm hỏng cả lệnh COPY. COPY vào staging rồi INSERT … SELECT … ON CONFLICT.' },
    ],
    explain:
      'Viết lại: stream từ S3 + csv.Reader; validate từng dòng, lỗi đưa vào danh sách lỗi của lô; mỗi lô 10.000 dòng: BEGIN → COPY vào staging → upsert vào products → ghi lỗi → cập nhật checkpoint → COMMIT. Bỏ qua các dòng ≤ checkpoint khi chạy lại.',
  },
  {
    id: 'middle-ops.bulk-protect-live-traffic',
    phase: 'middle-ops',
    lesson: 'bulk-import',
    kind: 'multi',
    prompt:
      'Bảng products đang phục vụ 1.500 req/s đọc, có một replica cho trang sản phẩm. Bạn cần import 2 triệu dòng mà người dùng không nhận ra. Chọn tất cả biện pháp phù hợp.',
    options: [
      { text: 'Commit theo lô 5.000–10.000 dòng thay vì một transaction', correct: true, why: 'Khoá trên mỗi dòng chỉ giữ trong một lô (< 0,5 s), xmin không bị giữ cả giờ, dữ liệu xuất hiện dần.' },
      { text: 'Trước mỗi lô đọc replay_lag của replica, quá 2 s thì tạm dừng', correct: true, why: 'Replica replay WAL một luồng; nạp hết tốc lực có thể làm nó trễ hàng chục giây, người dùng đọc replica thấy dữ liệu cũ.' },
      { text: 'Giới hạn số worker import chạy đồng thời trên cả cụm', correct: true, why: 'Mười người bán cùng import mà không giới hạn thì mười luồng ghi dồn vào primary. Hàng đợi job với số worker cố định là van an toàn rẻ nhất.' },
      { text: 'Staging là bảng UNLOGGED, không index', correct: true, why: 'COPY vào staging không ghi WAL và không phải cập nhật index; chỉ phần upsert vào bảng chính mới sinh WAL gửi sang replica.' },
      { text: 'LOCK TABLE products IN EXCLUSIVE MODE trong lúc import cho nhanh', why: 'EXCLUSIVE chặn mọi câu ghi khác và cả SELECT … FOR UPDATE; với bảng đang phục vụ, đây là cách chắc chắn nhất để người dùng nhận ra.' },
      { text: 'Xoá index của products trước khi nạp, tạo lại sau', why: 'Mẹo này chỉ dành cho lần nạp đầu vào bảng trống. Với bảng đang phục vụ, xoá index làm mọi truy vấn đọc thành quét toàn bảng ngay lập tức.' },
    ],
  },
  {
    id: 'middle-ops.bulk-duplicate-error-lines',
    phase: 'middle-ops',
    lesson: 'bulk-import',
    kind: 'debug',
    prompt:
      'Sau một lần worker bị kill giữa chừng và chạy lại từ checkpoint, dữ liệu trong products đúng, không trùng. Nhưng errors.csv gửi cho người bán có 312 dòng lỗi bị lặp hai lần, tất cả nằm sau checkpoint. Nguyên nhân khả dĩ nhất?',
    code: `for each row:
    if err := validate(row); err != nil {
        errFile.WriteString(fmt.Sprintf("%d,%s\\n", line, err))   // file trên S3/đĩa
        continue
    }
    ... lô đủ 10.000 → BEGIN; COPY; upsert; UPDATE checkpoint; COMMIT`,
    options: [
      {
        text: 'Upsert ON CONFLICT không hoạt động với dòng lỗi',
        why: 'Dòng lỗi không bao giờ vào products; ON CONFLICT không liên quan. Dữ liệu đúng là bằng chứng phần upsert ổn.',
      },
      {
        text: 'Lỗi được ghi ra file ngay lúc gặp, ngoài transaction của lô; lô chưa commit bị chạy lại nên lỗi của nó được ghi thêm lần nữa',
        correct: true,
        why: 'Checkpoint chỉ bảo vệ những gì được commit cùng nó. Ghi lỗi vào bảng import_errors (khoá chính job_id, line_no) trong cùng transaction của lô, rồi xuất errors.csv khi job xong.',
      },
      {
        text: 'csv.Reader đọc lại một số dòng hai lần khi stream từ S3',
        why: 'Reader không tự lặp dòng. Việc lặp xảy ra đúng ở vùng sau checkpoint, tức là phần được xử lý hai lần do chạy lại.',
      },
      {
        text: 'Hai worker cùng chạy job vì SKIP LOCKED không khoá được',
        why: 'Nếu hai worker chạy song song thì lỗi lặp sẽ rải khắp file và lô dữ liệu cũng chạy đôi. Ở đây chỉ vùng sau checkpoint bị lặp, đúng dấu hiệu của chạy lại.',
      },
    ],
  },
  {
    id: 'middle-ops.bulk-atomic-price-list',
    phase: 'middle-ops',
    lesson: 'bulk-import',
    kind: 'tradeoff',
    prompt:
      'Người bán import bảng giá khuyến mãi 2 triệu dòng và yêu cầu: khách không bao giờ thấy nửa giá cũ nửa giá mới, mọi giá đổi cùng lúc 00:00. Bảng products đang phục vụ traffic. Bạn chọn cách nào?',
    options: [
      {
        text: 'Một transaction cho cả 2 triệu dòng, COMMIT lúc 00:00',
        why: 'Đúng ngữ nghĩa nhưng giữ transaction và khoá trên 2 triệu dòng hàng chục phút, chặn vacuum, hỏng một dòng là mất hết. Đổi giá nguyên tử không cần ghi nguyên tử.',
      },
      {
        text: 'Nạp theo lô vào bảng price_versions (khoá: version_id, sku) với version mới; validate xong thì một transaction nhỏ đổi active_version của người bán lúc 00:00',
        correct: true,
        why: 'Phần nặng (nạp, kiểm tra) chia lô, không ảnh hưởng ai vì chưa được đọc. Thời điểm “bật” là một UPDATE một dòng: nguyên tử, tức thời, và quay lại bản cũ cũng chỉ là một UPDATE.',
      },
      {
        text: 'Tắt trang sản phẩm của người bán trong lúc import',
        why: 'Hy sinh doanh thu để né một bài toán đã có lời giải chuẩn (nạp trước, chuyển con trỏ sau).',
      },
      {
        text: 'Nạp theo lô thẳng vào products từ 23:30 cho kịp 00:00',
        why: 'Trong 30 phút đó khách thấy giá trộn lẫn cũ/mới, đúng điều người bán cấm. Commit theo lô cho an toàn vận hành, không cho tính nguyên tử ở mức cả file.',
      },
    ],
  },
  {
    id: 'middle-ops.bulk-flow-order',
    phase: 'middle-ops',
    lesson: 'bulk-import',
    kind: 'order',
    prompt: 'Sắp xếp luồng import file 300 MB từ lúc người bán chọn file tới khi nhận báo cáo lỗi.',
    steps: [
      'API cấp presigned URL cho đúng một object, hết hạn sau 15 phút',
      'Trình duyệt PUT file thẳng lên S3 (multipart)',
      'POST /imports tạo dòng import_jobs, trả 202 + job id',
      'Worker nhận job bằng FOR UPDATE SKIP LOCKED và đặt lease',
      'Worker stream file, validate từng dòng, nạp từng lô kèm checkpoint trong một transaction',
      'Job chuyển done, xuất errors.csv từ import_errors và gửi link cho người bán',
    ],
    explain:
      'File phải nằm trên S3 trước khi có job (job trỏ tới object_key). Job phải tồn tại bền vững trước khi worker nhận. Báo cáo lỗi chỉ đầy đủ khi lô cuối đã commit, vì lỗi được ghi cùng transaction với từng lô.',
  },
  {
    id: 'middle-ops.bulk-import-design-open',
    phase: 'middle-ops',
    lesson: 'bulk-import',
    kind: 'open',
    prompt: 'Thiết kế tính năng “nhập sản phẩm từ CSV” cho file tới 2 triệu dòng. Trình bày luồng, cách nạp, và cách đảm bảo chạy lại không sinh trùng.',
    answer:
      'Không làm trong request: trình duyệt PUT file lên S3 bằng presigned URL, API tạo import_jobs (idempotent theo seller_id + object_key) và trả 202 + job id. Một số ít worker nhận job bằng SKIP LOCKED + lease, đọc file dạng stream, validate từng dòng và ghi dòng lỗi vào import_errors kèm số dòng. Mỗi lô 5.000–10.000 dòng là một transaction: COPY vào staging UNLOGGED, INSERT … SELECT … ON CONFLICT (seller_id, sku) DO UPDATE vào bảng chính, ghi lỗi, cập nhật checkpoint, COMMIT. Chết giữa chừng thì chạy tiếp từ checkpoint; ràng buộc UNIQUE + upsert làm mọi lần chạy lại vô hại. Tiến độ đọc từ import_jobs qua polling/SSE; trước mỗi lô kiểm tra replica lag để không làm trễ replica.',
    points: [
      'Upload thẳng lên object storage, API trả 202 + job id',
      'Đọc stream, validate từng dòng, báo lỗi kèm số dòng thay vì từ chối cả file',
      'Lô nhỏ: COPY vào staging rồi upsert, mỗi lô một transaction ngắn',
      'Checkpoint commit cùng lô; UNIQUE + ON CONFLICT để chạy lại không trùng',
      'Giới hạn worker đồng thời, theo dõi replica lag, báo tiến độ',
    ],
  },

  /* ---------- oom-incident ---------- */
  {
    id: 'middle-ops.oom-heap-above-limit',
    phase: 'middle-ops',
    lesson: 'oom-incident',
    kind: 'predict',
    prompt:
      'Container limit 512Mi chạy Spring Boot với -Xmx450m. Phần ngoài heap (metaspace, code cache, thread stack, GC) đo được ~180Mi. Code có một Map tích luỹ dần trên heap. Khi bộ nhớ đầy, điều gì xảy ra?',
    options: [
      {
        text: 'JVM ném java.lang.OutOfMemoryError: Java heap space, log có stack trace',
        why: 'Chỉ xảy ra nếu heap chạm 450m trước khi container chạm 512Mi. Ở đây heap mới ~330m thì tổng đã chạm limit, nên JVM không bao giờ tới được trần của nó.',
      },
      {
        text: 'Kernel giết tiến trình bằng SIGKILL: exit 137, Reason OOMKilled, log dừng đột ngột không lỗi',
        correct: true,
        why: '450 + 180 = 630Mi > 512Mi: cgroup chạm memory.max trước. Muốn có OutOfMemoryError kèm heap dump thì trần heap + ngoài heap phải nhỏ hơn limit (heap ≈ 60% limit).',
      },
      {
        text: 'JVM tự thu nhỏ heap vì nhận biết được giới hạn của container',
        why: 'JVM đọc cgroup để tính heap mặc định khi dùng MaxRAMPercentage; khi đặt -Xmx cứng thì nó tin con số đó và không tự co lại theo limit.',
      },
      {
        text: 'Pod bị kubelet evict với trạng thái Evicted',
        why: 'Evicted là khi node thiếu bộ nhớ và kubelet chủ động đuổi pod. Ở đây là container vượt limit của chính nó: kernel OOM kill trong cgroup.',
      },
    ],
  },
  {
    id: 'middle-ops.oom-restart-rate',
    phase: 'middle-ops',
    lesson: 'oom-incident',
    kind: 'estimate',
    prompt:
      'Deployment 10 pod, limit 512Mi. Sau mỗi lần khởi động, pod mất 3 phút để lên 310Mi, sau đó working set tăng đều 12Mi mỗi phút cho tới khi bị OOMKilled. Giả sử tải chia đều và không có CrashLoopBackOff, cả deployment có khoảng bao nhiêu lần restart mỗi giờ?',
    answer: 30,
    unit: 'restart/giờ',
    solution:
      'Một vòng đời: 3 phút khởi động + (512 − 310) / 12 ≈ 17 phút leo = ~20 phút. Mỗi pod chết ~60 / 20 = 3 lần/giờ; 10 pod → ~30 restart/giờ. Thực tế còn tệ hơn: pod đang khởi động không Ready nên các pod còn lại gánh thêm tải, leo nhanh hơn, vòng đời ngắn lại và rơi vào CrashLoopBackOff khi dưới 10 phút.',
  },
  {
    id: 'middle-ops.oom-deploy-review',
    phase: 'middle-ops',
    lesson: 'oom-incident',
    kind: 'review',
    prompt: 'Manifest “đã sửa” sau sự cố OOMKilled của một dịch vụ JVM. Đánh dấu các dòng vẫn sai.',
    lines: [
      'containers:',
      '  - name: catalog',
      '    image: registry.local/catalog:1.8.1',
      '    resources:',
      '      requests: { cpu: 500m, memory: 256Mi }',
      '      limits:   { cpu: "1",  memory: 1Gi }',
      '    env:',
      '      - name: JAVA_TOOL_OPTIONS',
      '        value: "-Xmx1g -XX:+HeapDumpOnOutOfMemoryError -XX:HeapDumpPath=/dumps"',
      '    volumeMounts:',
      '      - { name: dumps, mountPath: /dumps }',
      '    livenessProbe:',
      '      httpGet: { path: /actuator/health/liveness, port: 8080 }',
      '      periodSeconds: 10',
      '      failureThreshold: 3',
      'volumes:',
      '  - { name: dumps, emptyDir: { medium: Memory } }',
    ],
    bugs: [
      { line: 5, why: 'Request 256Mi trong khi limit 1Gi: scheduler xếp pod theo 256Mi, node bị overcommit; khi node thiếu bộ nhớ, pod dùng vượt request bị evict trước. Với bộ nhớ nên đặt request = limit.' },
      { line: 9, why: '-Xmx1g bằng đúng limit: cộng thêm ~150–250Mi ngoài heap là vượt 1Gi, kernel giết trước khi JVM kịp ném OutOfMemoryError nên HeapDumpOnOutOfMemoryError không bao giờ chạy. Dùng -XX:MaxRAMPercentage=60.' },
      { line: 17, why: 'emptyDir medium: Memory là tmpfs, tính vào bộ nhớ của pod. Ghi heap dump hàng trăm MB vào đó đúng lúc bộ nhớ đang cạn là tự kích hoạt OOM kill. Dùng emptyDir trên đĩa (có sizeLimit).' },
    ],
    explain:
      'Sửa: requests.memory = limits.memory; JAVA_TOOL_OPTIONS dùng MaxRAMPercentage=60 cùng ExitOnOutOfMemoryError + HeapDumpOnOutOfMemoryError; thư mục dump là emptyDir trên đĩa với sizeLimit. Liveness probe trong manifest này không sai.',
  },
  {
    id: 'middle-ops.oom-lasting-fixes',
    phase: 'middle-ops',
    lesson: 'oom-incident',
    kind: 'multi',
    prompt:
      'Đã rollback và heap dump cho thấy một ConcurrentHashMap cache theo query string giữ 86% heap. Chọn tất cả việc nên làm trước khi đưa tính năng trở lại.',
    options: [
      { text: 'Thay Map bằng cache có kích thước tối đa và TTL, chuẩn hoá khoá (bỏ utm_*, giới hạn page)', correct: true, why: 'Đây là sửa gốc: bộ nhớ cache trở thành con số cố định, và khoá chuẩn hoá còn làm hit rate tăng.' },
      { text: 'Đặt heap ≈ 60% limit, bật ExitOnOutOfMemoryError + HeapDumpOnOutOfMemoryError', correct: true, why: 'Lần sau heap rò, JVM báo lỗi và để lại dump trước khi kernel giết im lặng.' },
      { text: 'Cảnh báo working set > 85% limit và predict_linear sắp chạm limit', correct: true, why: 'Hôm sự cố, đường đi lên tuyến tính lộ ra từ 14:05, sớm hơn cảnh báo restart 30 phút.' },
      { text: 'Soak test 2 giờ với phân phối khoá thật (đuôi dài)', correct: true, why: 'Test 20 query lặp lại không bao giờ làm lộ lỗi phụ thuộc số khoá khác nhau.' },
      { text: 'Tăng limit lên 2Gi cho dư dả', why: 'Bộ nhớ đang đi lên không dừng; limit lớn chỉ làm chết chậm hơn, GC pause dài hơn và node bị overcommit.' },
      { text: 'CronJob khởi động lại pod mỗi 15 phút', why: 'Che triệu chứng, làm mất request đang chạy và xoá dấu vết điều tra; lỗi vẫn còn nguyên khi tải thay đổi.' },
    ],
  },
  {
    id: 'middle-ops.oom-after-limit-raise',
    phase: 'middle-ops',
    lesson: 'oom-incident',
    kind: 'debug',
    prompt:
      'Pod JVM bị OOMKilled liên tục ở limit 512Mi (MaxRAMPercentage=75). Team tăng limit lên 1Gi. 50 phút sau: không còn OOMKilled, nhưng p99 4 s, lỗi 18%, và describe ghi Reason: Error, Exit Code: 137 sau liveness probe thất bại. Giải thích nào đúng?',
    code: `[Full GC (Allocation Failure) 767M->766M(768M) 2.9s]
java.lang.OutOfMemoryError: Java heap space
Liveness probe failed: context deadline exceeded`,
    options: [
      {
        text: 'Limit 1Gi vẫn thiếu, cần tăng tiếp lên 2Gi',
        why: 'Heap đầy 766M/768M sau full GC: thứ đang tích luỹ đã lấp kín heap mới. Limit 2Gi chỉ lặp lại cảnh này muộn hơn với GC pause còn dài hơn.',
      },
      {
        text: 'Heap rò rỉ vẫn còn; với limit mới, heap tối đa 768Mi + ngoài heap < 1Gi nên JVM chạm trần heap trước kernel: GC chạy liên tục, liveness timeout, kubelet giết container',
        correct: true,
        why: 'Tăng limit đổi kiểu chết: từ OOMKilled nhanh sang “GC death spiral” chậm, và Reason đổi thành Error làm mất dấu vết ban đầu. Gốc vẫn là bộ nhớ tích luỹ; phải rollback và tìm nó bằng heap dump.',
      },
      {
        text: 'Liveness probe quá nhạy, chỉ cần tăng timeoutSeconds',
        why: 'Probe timeout là hệ quả của full GC 2,9 s, không phải nguyên nhân. Nới probe chỉ để một JVM gần chết tiếp tục nhận request và trả lỗi.',
      },
      {
        text: 'Kernel vẫn OOM kill nhưng Kubernetes ghi nhầm lý do',
        why: 'Ở đây có OutOfMemoryError của JVM và log liveness fail: đúng là kubelet giết sau khi probe hỏng, nên Reason: Error là chính xác.',
      },
    ],
  },
  {
    id: 'middle-ops.oom-node-heap-flag',
    phase: 'middle-ops',
    lesson: 'oom-incident',
    kind: 'tradeoff',
    prompt:
      'Dịch vụ Node.js trong container limit 1Gi, dùng Buffer khá nhiều khi xử lý ảnh nhỏ. Bạn đặt --max-old-space-size thế nào?',
    options: [
      {
        text: '1024, cho bằng limit để tận dụng hết',
        why: 'Buffer, code, stack và bộ nhớ native của libuv/V8 nằm ngoài old space. Heap bằng limit thì kernel giết trước khi V8 kịp báo lỗi.',
      },
      {
        text: 'Khoảng 600–700, chừa phần còn lại cho Buffer và bộ nhớ native, rồi đo lại RSS thực tế dưới tải',
        correct: true,
        why: 'Trần heap ~60–70% limit để heap rò thì V8 báo “JavaScript heap out of memory” (có thể kèm heap snapshot) thay vì bị SIGKILL im lặng. Dịch vụ dùng nhiều Buffer có thể cần hạ thêm.',
      },
      {
        text: '256 cho an toàn tuyệt đối',
        why: 'Quá thấp so với limit: GC chạy dày, độ trễ tăng, và tải hợp lệ cũng có thể làm hết heap. An toàn nhưng phí 3/4 bộ nhớ đã trả tiền.',
      },
      {
        text: '4096, để không bao giờ gặp heap out of memory',
        why: 'Heap được phép lớn hơn limit thì V8 không gom rác sớm, bộ nhớ cứ lên tới khi kernel OOM kill: đúng kịch bản “heap đặt lớn hơn limit” trong bài.',
      },
    ],
  },
  {
    id: 'middle-ops.oom-incident-order',
    phase: 'middle-ops',
    lesson: 'oom-incident',
    kind: 'order',
    prompt: 'Pod restart liên tục ngay sau deploy. Sắp xếp trình tự xử lý hợp lý.',
    steps: [
      'kubectl describe pod: đọc Last State, Reason OOMKilled, Exit Code 137',
      'kubectl logs --previous và log kernel: xác nhận bị kernel giết, không phải runtime báo lỗi',
      'Xem dạng working set theo thời gian: đi lên tuyến tính ở mọi pod của bản mới',
      'Rollback về bản trước để ngừng ảnh hưởng người dùng',
      'Tái hiện trên pod canary, chụp heap dump và đọc dominator tree',
      'Sửa gốc, soak test với khoá đuôi dài, rồi canary bản sửa',
    ],
    explain:
      'Ba bước đầu chỉ mất vài phút và đủ để biết “chết vì gì, từ khi nào”. Rollback trước khi tìm gốc vì sự cố trùng thời điểm deploy và bản cũ đã ổn định. Heap dump làm trên canary, không làm trên production đang cháy. Sửa xong phải chứng minh bằng test tải đủ lâu với dữ liệu giống thật trước khi rollout.',
  },
  {
    id: 'middle-ops.oom-investigation-open',
    phase: 'middle-ops',
    lesson: 'oom-incident',
    kind: 'open',
    prompt: 'Sau một bản deploy, pod Java bị OOMKilled khoảng 30 lần mỗi giờ. Bạn xử lý và điều tra thế nào, từ lúc nhận cảnh báo tới postmortem?',
    answer:
      'Đầu tiên xác nhận loại lỗi: describe cho Reason OOMKilled, exit 137 (128 + SIGKILL), log --previous dừng đột ngột không có OutOfMemoryError, journalctl -k có “Memory cgroup out of memory”: kernel giết vì cgroup vượt limit. Xem working set theo thời gian: đi lên tuyến tính ở mọi pod bản mới là có thứ tích luỹ. Vì sự cố trùng deploy, rollback ngay thay vì tăng limit. Sau đó so diff hai bản, tính ngân sách heap + ngoài heap so với limit, dựng pod canary với heap thấp hơn và HeapDumpOnOutOfMemoryError hoặc jcmd GC.heap_dump, đọc dominator tree (hoặc NMT so với RSS nếu heap sạch). Sửa gốc (ví dụ cache có giới hạn + TTL), đặt heap ~60% limit, request = limit, cảnh báo 85% và predict_linear, soak test với khoá đuôi dài, canary rồi rollout. Postmortem không đổ lỗi, có hành động và người chịu trách nhiệm.',
    points: [
      'Phân biệt kernel OOM kill (137, không log lỗi) với OOM của runtime (stack trace)',
      'Đọc hình dạng bộ nhớ theo thời gian để biết có tích luỹ',
      'Giảm thiểu bằng rollback, không bằng tăng limit',
      'Tìm gốc bằng heap dump/dominator tree trên canary, so trần heap + ngoài heap với limit',
      'Sửa gốc + cấu hình (heap % limit, request = limit), cảnh báo sớm, soak test',
    ],
  },
];
