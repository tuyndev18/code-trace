import type { PracticeItem } from './types';

/** Câu luyện tập cho các bài mới (nhóm x33). */
export const ITEMS_X33: PracticeItem[] = [
  /* ================= disk-full-incident ================= */
  {
    id: 'docker.disk-rm-open-file',
    phase: 'docker',
    lesson: 'disk-full-incident',
    kind: 'predict',
    prompt:
      'Ổ / đầy 100%. Bạn thấy /var/log/api/app.log nặng 40 GB và chạy `sudo rm /var/log/api/app.log` trong khi service api (Node.js) vẫn đang chạy và ghi log vào file đó. Chạy lại `df -h /` ngay sau đó sẽ thấy gì?',
    options: [
      {
        text: 'Use% giảm còn khoảng 60%, vì file 40 GB đã bị xoá',
        why: 'rm chỉ xoá tên (unlink). Block chỉ được trả khi không còn fd nào mở file; api vẫn giữ fd nên dung lượng chưa được giải phóng.',
      },
      {
        text: 'Vẫn khoảng 100%; `du` không còn đếm file đó nhưng `df` vẫn đầy cho tới khi api đóng fd (restart) hoặc file bị cắt qua /proc/PID/fd',
        correct: true,
        why: 'Inode có link count 0 nhưng còn mở. `lsof +L1` sẽ thấy "(deleted)". Restart api hoặc `: > /proc/<pid>/fd/<n>` mới trả chỗ.',
      },
      {
        text: 'rm báo lỗi "Device or resource busy" vì file đang được mở',
        why: 'Linux cho phép unlink file đang mở, không báo lỗi. Đó là hành vi của Windows, không phải Linux.',
      },
      {
        text: 'api bị crash ngay vì file log không còn tồn tại',
        why: 'api vẫn ghi vào fd hợp lệ; chỉ là file không còn tên. Log tiếp tục ghi vào file "ma" mà không ai đọc được.',
      },
    ],
  },
  {
    id: 'docker.disk-inode-exhausted',
    phase: 'docker',
    lesson: 'disk-full-incident',
    kind: 'debug',
    prompt:
      'API báo "ENOSPC: no space left on device" khi tạo file session mới, nhưng `df -h /` cho thấy mới dùng 58%, còn 41 GB trống. Lệnh nào xác nhận nguyên nhân nhanh nhất?',
    code: `$ df -h /
Filesystem      Size  Used Avail Use% Mounted on
/dev/nvme0n1p1   99G   58G   41G  58% /`,
    options: [
      {
        text: '`df -i /` để xem có hết inode không',
        correct: true,
        why: 'ENOSPC có hai nguyên nhân: hết block hoặc hết inode. Hàng triệu file nhỏ (session, cache) làm hết inode trong khi dung lượng còn nhiều.',
      },
      {
        text: '`free -m` vì ENOSPC thực ra là hết RAM',
        why: 'Hết RAM gây ENOMEM hoặc OOM kill, không phải ENOSPC khi tạo file.',
      },
      {
        text: '`lsof +L1` để tìm file đã xoá còn mở',
        why: 'File đã xoá còn mở làm df báo đầy (block). Ở đây df còn 41 GB trống nên đó không phải nguyên nhân.',
      },
      {
        text: '`ulimit -n` vì process mở quá nhiều file',
        why: 'Vượt giới hạn fd báo EMFILE ("Too many open files"), không phải ENOSPC.',
      },
    ],
  },
  {
    id: 'docker.disk-safe-actions',
    phase: 'docker',
    lesson: 'disk-full-incident',
    kind: 'multi',
    prompt: 'Server production đầy ổ, Postgres đang PANIC vì không ghi được WAL. Chọn TẤT CẢ hành động an toàn để giải phóng chỗ.',
    options: [
      {
        text: '`truncate -s 0` file log ứng dụng đang được ghi',
        correct: true,
        why: 'Trả block ngay, fd của app vẫn hợp lệ, không cần restart (app ghi với O_APPEND).',
      },
      {
        text: 'Xoá bớt các file trong thư mục pg_wal/ cho Postgres khởi động được',
        why: 'WAL chứa giao dịch đã commit chưa checkpoint. Xoá đi là mất dữ liệu hoặc Postgres không khởi động được nữa.',
      },
      {
        text: '`journalctl --vacuum-size=200M` để thu gọn journal của systemd',
        correct: true,
        why: 'journald tự dọn an toàn theo giới hạn, không xoá file đang ghi.',
      },
      {
        text: '`docker image prune -a --filter "until=168h"`',
        correct: true,
        why: 'Chỉ xoá image không container nào dùng và cũ hơn 7 ngày; image cần sẽ pull lại được.',
      },
      {
        text: '`docker volume prune` để lấy lại vài GB',
        why: 'Volume có thể chứa dữ liệu thật (DB, file upload). Không xoá khi chưa biết volume nào của ai.',
      },
      {
        text: 'Nén `gzip app.log` ngay trên ổ đang đầy',
        why: 'gzip phải ghi file .gz mới trước khi xoá file cũ: trên ổ đầy sẽ thất bại giữa chừng.',
      },
    ],
  },
  {
    id: 'docker.disk-runbook-order',
    phase: 'docker',
    lesson: 'disk-full-incident',
    kind: 'order',
    prompt: 'Xếp các bước xử lý sự cố "No space left on device" theo đúng thứ tự.',
    steps: [
      'Chạy `df -h` và `df -i` để biết đầy block hay đầy inode',
      'Dùng `du -xh --max-depth=1` đi xuống từng tầng để tìm thư mục lớn',
      'Tìm hiểu vì sao nó lớn (debug log, log container, session không dọn)',
      'Giải phóng không phá dữ liệu: truncate, find -mmin -delete, prune image cũ',
      'Chạy lại `df` và kiểm tra Postgres, tỉ lệ 5xx đã hồi phục',
      'Thêm logrotate theo kích thước và cảnh báo predict_linear để chặn tái diễn',
    ],
    explain:
      'Xác nhận loại đầy trước (du vô ích nếu hết inode), rồi khoanh vùng, hiểu nguyên nhân để chọn cách giải phóng đúng. Chỉ khi xác nhận bằng số liệu là đã hồi phục mới chuyển sang phòng ngừa.',
  },
  {
    id: 'docker.disk-fill-estimate',
    phase: 'docker',
    lesson: 'disk-full-incident',
    kind: 'estimate',
    prompt:
      'Ổ 100 GB đang dùng 64 GB. Ai đó bật LOG_LEVEL=debug, log tăng 60 MB/phút. Không có logrotate theo kích thước. Bao nhiêu giờ nữa ổ đầy?',
    answer: 10,
    unit: 'giờ',
    tolerance: 1.5,
    solution: 'Còn trống 36 GB = 36.000 MB. 60 MB/phút = 3,6 GB/giờ. 36 / 3,6 = 10 giờ. Bật lúc 17:00 thì 3 giờ sáng ổ đầy.',
  },
  {
    id: 'docker.disk-rotate-tradeoff',
    phase: 'docker',
    lesson: 'disk-full-incident',
    kind: 'tradeoff',
    prompt:
      'Một app Java cũ ghi log vào /var/log/legacy/app.log, không hỗ trợ mở lại file khi nhận tín hiệu, và không được restart trong giờ làm việc. Chọn cấu hình logrotate phù hợp.',
    options: [
      {
        text: '`copytruncate` + `maxsize 1G`',
        correct: true,
        why: 'App không cần biết gì: logrotate chép rồi cắt file gốc. Đổi lại có thể mất vài dòng ghi giữa lúc chép và cắt; chấp nhận được với app không reopen được.',
      },
      {
        text: '`create` + `postrotate systemctl kill -s HUP legacy`',
        why: 'App không xử lý HUP để mở lại file: nó tiếp tục ghi vào file đã đổi tên (app.log.1), rồi file đó bị xoá ở vòng sau mà vẫn bị giữ fd.',
      },
      {
        text: 'Cron mỗi giờ chạy `rm /var/log/legacy/app.log`',
        why: 'File đang mở: rm không trả chỗ, và từ đó không ai đọc được log.',
      },
      {
        text: 'Chỉ `daily`, `rotate 7`, không cần maxsize',
        why: 'Xoay một lần mỗi ngày không chặn được một ngày log bất thường (debug, lỗi lặp) làm đầy ổ.',
      },
    ],
  },
  {
    id: 'docker.disk-config-review',
    phase: 'docker',
    lesson: 'disk-full-incident',
    kind: 'review',
    prompt: 'Đọc cấu hình chống đầy ổ sau sự cố. Đánh dấu các dòng vẫn để lại rủi ro.',
    lines: [
      '# /etc/logrotate.d/api (logrotate.timer chạy mỗi giờ)',
      '/var/log/api/*.log {',
      '    daily',
      '    maxsize 1G',
      '    rotate 7',
      '    compress',
      '    create 0640 api api',
      '}',
      '# /etc/docker/daemon.json',
      '{ "log-driver": "json-file",',
      '  "log-opts": { "max-file": "3" } }',
      '# alerts.yaml',
      '- alert: DiskWillFillIn4h',
      '  expr: predict_linear(node_filesystem_avail_bytes[6h], 4*3600) < 0',
      '- alert: DiskAlmostFull',
      '  expr: node_filesystem_avail_bytes / node_filesystem_size_bytes < 0.10',
    ],
    bugs: [
      {
        line: 7,
        why: 'Dùng `create` mà không có `postrotate` gửi tín hiệu để app mở lại file: app ghi mãi vào file đã đổi tên, rồi file đó bị xoá ở vòng sau nhưng còn bị giữ fd.',
      },
      {
        line: 11,
        why: 'Chỉ có max-file mà không có max-size: json-file không giới hạn kích thước mỗi file, nên một container vẫn làm đầy ổ được.',
      },
    ],
    explain:
      'Thêm `postrotate systemctl kill -s HUP api.service` (hoặc dùng copytruncate); đặt `"max-size": "100m"` cùng max-file và tạo lại container. Không có cảnh báo inode (node_filesystem_files_free) cũng là một thiếu sót nên bổ sung.',
  },

  /* ================= log-pipeline ================= */
  {
    id: 'observability.logpipe-memory-buffer',
    phase: 'observability',
    lesson: 'log-pipeline',
    kind: 'predict',
    prompt:
      'Fluent Bit DaemonSet dùng input tail với `mem_buf_limit 50MB`, không bật filesystem storage. Loki chậm 10 phút. Mỗi node sinh ~780 KB/s log. Điều gì xảy ra?',
    options: [
      {
        text: 'Sau ~1 phút buffer đầy, tail bị tạm dừng; pod ghi nhiều log có thể mất phần chưa đọc khi kubelet xoay vòng file',
        correct: true,
        why: '50 MB / 780 KB/s ≈ 64 s. Fluent Bit pause input (backpressure). File container chỉ giữ 10 MiB × 5; pod ồn xoay vòng trước khi agent đọc lại.',
      },
      {
        text: 'Request của app bị chậm vì stdout bị chặn',
        why: 'App ghi vào file do container runtime quản lý, không ghi vào agent. Agent dừng đọc không làm app chậm.',
      },
      {
        text: 'Agent tiếp tục dùng thêm RAM tới khi Loki hồi phục, không mất gì',
        why: 'mem_buf_limit chính là để chặn điều này. Không có giới hạn thì agent OOMKilled và mất sạch buffer trong RAM.',
      },
      {
        text: 'Loki tự lưu tạm phía nó nên agent không cần buffer',
        why: 'Loki đang chậm/lỗi chính là lý do agent phải giữ dữ liệu. Buffer phải ở phía gửi.',
      },
    ],
  },
  {
    id: 'observability.logpipe-cardinality',
    phase: 'observability',
    lesson: 'log-pipeline',
    kind: 'debug',
    prompt:
      'Sau khi một team thêm `user_id=$user_id` vào labels của output Loki, log của mọi team trong tenant bắt đầu bị từ chối, ingester dùng RAM tăng gấp 7. Nguyên nhân và cách sửa đúng?',
    code: `level=warn msg="push failed" status=429
error="Maximum active stream limit exceeded (limit: 5000 streams)"`,
    options: [
      {
        text: 'user_id làm mỗi user một stream (hàng trăm nghìn stream); bỏ khỏi labels, để trong nội dung và lọc bằng `| json | user_id=...`',
        correct: true,
        why: 'Loki index nhãn, mỗi tổ hợp nhãn là một stream có chunk riêng trong RAM. Trường nhiều giá trị phải nằm trong nội dung (hoặc structured metadata).',
      },
      {
        text: 'Loki thiếu tài nguyên; tăng max_global_streams_per_user lên 500.000 và thêm RAM',
        why: 'Chỉ đẩy vấn đề đi xa hơn: chunk nhỏ nén kém, index phình, truy vấn chậm, chi phí tăng theo số user.',
      },
      {
        text: 'Ingestion rate quá cao; giảm flush xuống 10 giây',
        why: 'Lỗi là giới hạn số stream, không phải tốc độ. Flush chậm hơn không giảm số stream.',
      },
      {
        text: 'Agent gửi trùng log; bật db cho input tail',
        why: 'Thiếu db gây trùng khi restart agent, không gây bùng nổ stream.',
      },
    ],
  },
  {
    id: 'observability.logpipe-labels-multi',
    phase: 'observability',
    lesson: 'log-pipeline',
    kind: 'multi',
    prompt: 'Với Loki, chọn TẤT CẢ trường phù hợp làm NHÃN (label) cho cụm 300 pod, 40 app.',
    options: [
      { text: 'namespace', correct: true, why: 'Vài giá trị, dùng để chọn phạm vi truy vấn.' },
      { text: 'app', correct: true, why: 'Vài chục giá trị, gần như truy vấn nào cũng lọc theo nó.' },
      { text: 'level (info/warn/error/debug)', correct: true, why: '4 giá trị, rất hay lọc theo.' },
      { text: 'trace_id', why: 'Mỗi request một giá trị: hàng triệu stream. Để trong nội dung, nối sang trace bằng derived field.' },
      { text: 'order_id', why: 'Cardinality không giới hạn. Lọc bằng `| json | order_id=...`.' },
      { text: 'client IP', why: 'Hàng nghìn tới hàng triệu giá trị, làm nổ số stream.' },
    ],
  },
  {
    id: 'observability.logpipe-buffer-estimate',
    phase: 'observability',
    lesson: 'log-pipeline',
    kind: 'estimate',
    prompt:
      'Cụm có 300 pod trên 30 node, mỗi pod ~150 dòng/s, mỗi dòng ~520 byte. Muốn chịu được backend log ngừng 15 phút mà không mất log, buffer filesystem mỗi node cần tối thiểu bao nhiêu MB?',
    answer: 700,
    unit: 'MB',
    tolerance: 1.5,
    solution:
      'Mỗi node 10 pod × 150 dòng/s × 520 B = 780 KB/s. 15 phút = 900 s → 780 KB × 900 ≈ 702 MB. Thực tế đặt dư (1–5 GB) vì tải không đều và có pod ồn hơn trung bình.',
  },
  {
    id: 'observability.logpipe-order',
    phase: 'observability',
    lesson: 'log-pipeline',
    kind: 'order',
    prompt: 'Xếp đường đi của một dòng log từ app tới Grafana theo đúng thứ tự.',
    steps: [
      'App ghi một dòng JSON ra stdout',
      'containerd ghi dòng đó vào /var/log/pods/... theo định dạng CRI',
      'Fluent Bit tail file, parser cri tách thời gian và ghép dòng bị cắt',
      'Filter gắn metadata Kubernetes và che PII',
      'Chunk vào buffer, gom lô, nén và gửi tới Loki',
      'Loki chọn stream theo nhãn, nén nội dung vào chunk trên S3',
    ],
    explain:
      'App chỉ ghi stdout; runtime biến stdout thành file trên node; agent đọc file rồi mới biến đổi (metadata, redact), sau đó buffer và gửi lô. Loki lưu theo stream do nhãn quyết định.',
  },
  {
    id: 'observability.logpipe-config-review',
    phase: 'observability',
    lesson: 'log-pipeline',
    kind: 'review',
    prompt: 'Review cấu hình Fluent Bit cho cụm production. Đánh dấu các dòng gây mất log, quá tải backend hoặc rò dữ liệu.',
    lines: [
      'pipeline:',
      '  inputs:',
      '    - name: tail',
      '      path: /var/log/containers/*.log',
      '      multiline.parser: cri',
      '      db: /tmp/tail.db',
      '      storage.type: filesystem',
      '      tag: kube.*',
      '  filters:',
      '    - name: kubernetes',
      '      match: kube.*',
      '      merge_log: on',
      '  outputs:',
      '    - name: loki',
      '      match: kube.*',
      "      labels: namespace=$kubernetes['namespace_name'], app=$kubernetes['labels']['app'], trace_id=$trace_id",
      '      storage.total_limit_size: 5G',
      '      retry_limit: 1',
    ],
    bugs: [
      {
        line: 6,
        why: '/tmp nằm trong filesystem của container agent: pod Fluent Bit restart là mất file offset, đọc lại từ đầu (trùng log) hoặc bỏ sót. db phải ở hostPath, vd /var/fluent-bit/state.',
      },
      { line: 16, why: 'trace_id làm nhãn: mỗi request một stream, Loki sẽ từ chối với lỗi stream limit.' },
      { line: 18, why: 'retry_limit 1: backend chậm vài giây là chunk bị bỏ. Production nên retry nhiều lần hoặc no_limits, dựa vào buffer filesystem.' },
    ],
    explain:
      'Đặt `db: /var/fluent-bit/state/tail.db` (hostPath), bỏ trace_id khỏi labels (để trong nội dung, nối sang trace bằng derived field), đặt `retry_limit: no_limits`. Nên thêm filter che PII trước output.',
  },
  {
    id: 'observability.logpipe-loki-vs-es',
    phase: 'observability',
    lesson: 'log-pipeline',
    kind: 'tradeoff',
    prompt:
      'Startup có 2 TB log vận hành mỗi ngày, giữ 30 ngày, truy vấn chủ yếu theo app + khoảng thời gian rồi lọc chữ, ngân sách hạ tầng hạn chế. Chọn backend.',
    options: [
      {
        text: 'Loki với chunk trên S3, nhãn namespace/app/level',
        correct: true,
        why: 'Chỉ index nhãn, nén ~10× trên object storage: vài TB thay vì hơn 100 TB SSD. Kiểu truy vấn "chọn app rồi lọc chữ" khớp với thiết kế của Loki.',
      },
      {
        text: 'Elasticsearch index toàn văn mọi trường, 1 bản sao',
        why: 'Tìm tự do nhanh nhưng index toàn văn + bản sao trên SSD tốn gấp hàng chục lần; không cần cho kiểu truy vấn này.',
      },
      {
        text: 'Ghi log vào bảng PostgreSQL của chính ứng dụng',
        why: '23 MB/s insert liên tục làm nặng DB giao dịch, index phình, xoá dữ liệu cũ tốn kém.',
      },
      {
        text: 'Không cần kho tập trung, dùng `kubectl logs` khi có sự cố',
        why: 'Pod bị xoá là mất log; không tìm được qua 300 pod hay theo trace_id.',
      },
    ],
  },

  /* ================= gitops-argocd ================= */
  {
    id: 'container.gitops-selfheal-edit',
    phase: 'container',
    lesson: 'gitops-argocd',
    kind: 'predict',
    prompt:
      'Application của Argo CD bật `automated: { prune: true, selfHeal: true }`. Lúc 2 giờ sáng, người trực chạy `kubectl -n shop set env deploy/api LOG_LEVEL=debug`. Chuyện gì xảy ra?',
    options: [
      {
        text: 'Pod rollout với debug, rồi trong vài giây Argo áp lại manifest từ Git, LOG_LEVEL về info và pod rollout lần nữa',
        correct: true,
        why: 'Controller watch resource nên thấy drift ngay; selfHeal đưa cluster về như Git. Muốn đổi phải đổi trong Git hoặc tạm tắt auto-sync theo quy trình.',
      },
      {
        text: 'kubectl bị từ chối vì Argo CD khoá resource',
        why: 'Argo không chặn ghi vào API server (trừ khi RBAC chặn). Nó sửa lại sau khi phát hiện.',
      },
      {
        text: 'Argo cập nhật Git cho khớp với cluster',
        why: 'Hướng đồng bộ chỉ một chiều: Git → cluster. Argo không commit ngược.',
      },
      {
        text: 'Không gì xảy ra tới lần polling 3 phút tiếp theo',
        why: 'Polling 3 phút là để đọc Git. Thay đổi phía cluster được thấy qua watch, gần như tức thì.',
      },
    ],
  },
  {
    id: 'container.gitops-hpa-fight',
    phase: 'container',
    lesson: 'gitops-argocd',
    kind: 'debug',
    prompt:
      'Deployment api có HPA (min 3, max 10). Từ khi chuyển sang Argo CD với selfHeal, lúc cao điểm số pod nhảy 3 → 8 → 3 → 8 mỗi phút, request lỗi tăng. Nguyên nhân?',
    code: `# envs/prod/deployment-patch.yaml
spec:
  replicas: 3`,
    options: [
      {
        text: 'Git ghi replicas: 3, HPA đặt 8, selfHeal kéo về 3; cần bỏ replicas khỏi manifest và ignoreDifferences /spec/replicas',
        correct: true,
        why: 'Hai controller cùng quản một trường. Để HPA quản replicas, Argo bỏ qua trường đó.',
      },
      {
        text: 'HPA cấu hình sai stabilizationWindow nên dao động',
        why: 'Dao động do HPA có hình dạng khác (theo metric), và không trùng khớp với chu kỳ self-heal của Argo.',
      },
      {
        text: 'Argo CD thiếu quyền scale Deployment',
        why: 'Nếu thiếu quyền, Argo không kéo về được 3; triệu chứng sẽ là OutOfSync kéo dài chứ không phải dao động.',
      },
      {
        text: 'Readiness probe quá chặt làm pod bị xoá',
        why: 'Readiness fail không xoá pod, chỉ bỏ khỏi Service; không làm số replica thay đổi.',
      },
    ],
  },
  {
    id: 'container.gitops-git-contents',
    phase: 'container',
    lesson: 'gitops-argocd',
    kind: 'multi',
    prompt: 'Chọn TẤT CẢ thứ được phép commit vào repo cấu hình GitOps của prod.',
    options: [
      { text: 'Kustomize overlay với `newTag: "1.8.0"`', correct: true, why: 'Tag bất biến là đúng thứ Git cần lưu.' },
      { text: 'SealedSecret đã mã hoá bằng kubeseal', correct: true, why: 'Chỉ controller trong cluster giải mã được bằng private key của nó.' },
      { text: 'ExternalSecret trỏ tới tên secret trong AWS Secrets Manager', correct: true, why: 'Git chỉ có tham chiếu, giá trị thật nằm ngoài.' },
      { text: 'Secret Kubernetes với `data:` là base64 của mật khẩu', why: 'base64 không phải mã hoá; ai đọc repo cũng giải được.' },
      { text: 'Image với tag `latest`', why: 'Git không đổi khi có image mới nên Argo không biết deploy, và không rollback được về "latest cũ".' },
    ],
  },
  {
    id: 'container.gitops-deploy-order',
    phase: 'container',
    lesson: 'gitops-argocd',
    kind: 'order',
    prompt: 'Xếp quy trình đưa api 1.8.0 lên prod bằng GitOps (auto-sync bật, migration ở sync-wave -1).',
    steps: [
      'CI build và push image ghcr.io/shop/api:1.8.0',
      'Mở PR đổi newTag trong envs/prod, được review và merge',
      'Webhook báo Argo, repo-server render lại manifest, app chuyển OutOfSync',
      'Argo áp Job migration ở wave -1 và chờ Job Completed',
      'Argo áp Deployment ở wave 0, Kubernetes rolling update',
      'Pod mới sẵn sàng, Argo báo Synced + Healthy',
    ],
    explain:
      'Image phải tồn tại trước khi Git trỏ tới nó (tránh ImagePullBackOff). Merge là deploy; Argo chỉ sang wave 0 khi wave -1 Healthy, nên schema đã sẵn sàng trước khi code mới chạy.',
  },
  {
    id: 'container.gitops-manifest-review',
    phase: 'container',
    lesson: 'gitops-argocd',
    kind: 'review',
    prompt: 'Review repo cấu hình prod (cluster có HPA cho api). Đánh dấu các dòng có vấn đề.',
    lines: [
      '# envs/prod/kustomization.yaml',
      'resources: [../../base, migrate-job.yaml, db-secret.yaml]',
      'images:',
      '  - name: ghcr.io/shop/api',
      '    newTag: "latest"',
      '# envs/prod/db-secret.yaml',
      'apiVersion: v1',
      'kind: Secret',
      'metadata: { name: db-credentials }',
      'data: { DB_PASSWORD: cDRzc3cwcmQ= }',
      '# envs/prod/migrate-job.yaml',
      'kind: Job',
      'metadata:',
      '  name: migrate-1-8-0',
      '  annotations: { argocd.argoproj.io/sync-wave: "-1" }',
    ],
    bugs: [
      { line: 5, why: 'Tag latest: Git không đổi khi có bản mới, Argo không deploy, không rollback được bằng git revert.' },
      { line: 10, why: 'Secret base64 nằm trong Git = mật khẩu dạng rõ. Dùng SealedSecret hoặc ExternalSecret.' },
    ],
    explain:
      'Dùng tag bất biến (semver hoặc SHA) và thay Secret bằng SealedSecret/ExternalSecret; đổi mật khẩu đã lộ. Job migration có tên theo phiên bản và sync-wave -1 là đúng.',
  },
  {
    id: 'container.gitops-rollback-tradeoff',
    phase: 'container',
    lesson: 'gitops-argocd',
    kind: 'tradeoff',
    prompt:
      'api 1.8.0 vừa lên prod qua Argo CD (auto-sync bật) và gây 12% lỗi 5xx. Migration của 1.8.0 chỉ thêm một cột cho phép NULL. Cách quay về 1.7.2 đúng nhất?',
    options: [
      {
        text: '`git revert` commit đổi tag rồi push, để Argo sync về 1.7.2',
        correct: true,
        why: 'Rollback đi đúng đường deploy, Git và cluster vẫn khớp, lịch sử giữ nguyên. Migration chỉ thêm cột nên 1.7.2 chạy được.',
      },
      {
        text: 'Bấm Rollback trong giao diện Argo CD về revision trước',
        why: 'Bị từ chối khi auto-sync bật; nếu tắt auto-sync để dùng thì Git vẫn ghi 1.8.0 và lần sync sau đưa bản lỗi trở lại.',
      },
      {
        text: '`kubectl set image deploy/api api=ghcr.io/shop/api:1.7.2`',
        why: 'selfHeal sẽ kéo về 1.8.0 theo Git trong vài giây.',
      },
      {
        text: '`git reset --hard` về commit trước rồi force push main',
        why: 'Xoá lịch sử, làm lệch mọi bản clone và vi phạm bảo vệ nhánh; revert đạt cùng kết quả an toàn hơn.',
      },
    ],
  },
  {
    id: 'container.gitops-polling-estimate',
    phase: 'container',
    lesson: 'gitops-argocd',
    kind: 'estimate',
    prompt:
      'Argo CD quản 240 Application, mỗi Application trỏ tới repo riêng, không có webhook, chu kỳ đối chiếu mặc định 180 giây. Mỗi giờ Argo gọi khoảng bao nhiêu lần `git ls-remote` tới GitHub?',
    answer: 4800,
    unit: 'lần/giờ',
    tolerance: 1.5,
    solution:
      'Mỗi Application hỏi 3600 / 180 = 20 lần/giờ. 240 × 20 = 4.800 lần/giờ. Đủ để chạm giới hạn tốc độ của GitHub cho một token; cấu hình webhook và tăng chu kỳ polling giúp giảm tải.',
  },
];
