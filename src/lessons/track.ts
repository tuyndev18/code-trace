/**
 * Lộ trình chính: Backend Developer từ Fresher → Senior.
 * Các khoá theo môn (courses.ts) là thư viện; lộ trình này chọn bài từ nhiều khoá và xếp theo thứ tự học,
 * kèm mục tiêu đầu ra và mini project cho từng chặng. Câu hỏi kiểm tra nằm ở ngân hàng luyện tập (src/practice).
 *
 * QUAN TRỌNG: kết quả luyện tập được lưu theo id câu, có tiền tố là `key` của chặng: không đổi `key` của chặng đã có.
 *
 * Bài cốt lõi của chặng phải có cùng cấp độ với chặng (`npm run check:track` kiểm tra).
 */
import type { Lesson, Level } from '../engine/types';
import { LEVELS } from '../engine/types';
import { lessonById } from './index';
import { APPLIED_CASES, APPLIED_GROUPS, appliedPhaseKey } from './applied';

export type { Level };

export interface Phase {
  n: number;
  key: string;
  title: string;
  level: Level;
  /** Sau chặng này bạn làm được gì. */
  outcome: string;
  /** Bài cốt lõi, theo thứ tự học. */
  core: string[];
  /** Bài đọc thêm (không bắt buộc). */
  extra?: string[];
  /** Bài tập thực hành cuối chặng. */
  project: string;
}

export const TRACK = {
  title: 'Lộ trình Backend Developer: Fresher → Senior',
  description:
    'Đi qua bốn cấp độ: Fresher hiểu máy tính, mạng, web và SQL; Junior tự xây và deploy được API; Middle tối ưu, mở rộng và vận hành sản phẩm thật; Senior thiết kế hệ thống lớn và phân tán. Mỗi chặng có mục tiêu đầu ra, câu luyện tập có đáp án và một mini project.',
};

const BASE_PHASES: Phase[] = [
  /* ---------------- Fresher ---------------- */
  {
    n: 1,
    key: 'foundation',
    title: 'Máy tính chạy code thế nào',
    level: 'Fresher',
    outcome: 'Giải thích được số và chữ được biểu diễn trong máy, CPU chạy một lệnh ra sao, tiến trình, thread, system call và bộ nhớ ảo.',
    core: ['binary-numbers', 'twos-complement', 'text-encoding', 'logic-gates', 'instruction-cycle', 'syscall', 'process-scheduling', 'threads-sync', 'virtual-memory', 'file-system'],
    extra: ['ieee754', 'endianness'],
    project: 'Viết chương trình đếm từ trong file lớn bằng nhiều thread, có mutex; dùng strace để quan sát các system call.',
  },
  {
    n: 2,
    key: 'dev-tools',
    title: 'Công cụ & tư duy lập trình',
    level: 'Fresher',
    outcome:
      'Làm việc được trên terminal Linux và với Git, hiểu code được dịch và chạy thế nào, đọc được stack trace, ước lượng được độ phức tạp và biết vì sao hash table tra cứu nhanh.',
    core: ['linux-shell', 'git-basics', 'compile-interpret', 'call-stack', 'big-o', 'hash-table', 'binary-search'],
    project:
      'Tạo repo Git cho một CLI nhỏ đếm tần suất từ (dùng hash map) đọc từ stdin; viết hai phiên bản O(n²) và O(n), đo thời gian với file 10 KB, 1 MB, 100 MB; mở nhánh, gây conflict rồi tự giải quyết.',
  },
  {
    n: 3,
    key: 'net-basics',
    title: 'Mạng: máy tính tìm thấy nhau',
    level: 'Fresher',
    outcome: 'Giải thích được một gói tin đi từ máy bạn qua switch, router, NAT tới server, và DNS biến tên miền thành IP.',
    core: ['lan-mac-ip', 'subnet', 'switch-arp', 'dhcp', 'routing', 'nat', 'dns', 'encapsulation'],
    extra: ['ipv6'],
    project: 'Dùng ping, traceroute, dig, arp -a trên máy bạn và giải thích từng dòng kết quả.',
  },
  {
    n: 4,
    key: 'web-basics',
    title: 'Web & SQL đầu tiên',
    level: 'Fresher',
    outcome: 'Giải thích được TCP và UDP, bắt tay ba bước, một HTTP request trông thế nào; thiết kế được bảng có khoá và ràng buộc, dùng transaction, viết truy vấn SQL có JOIN, GROUP BY.',
    core: ['tcp-udp', 'tcp-handshake', 'http-basics', 'schema-design', 'transactions-acid', 'sql-joins', 'group-by'],
    project: 'Viết một HTTP server nhỏ (không dùng framework) trả JSON từ một bảng SQLite; gọi thử bằng curl -v và đọc từng dòng header.',
  },

  /* ---------------- Junior ---------------- */
  {
    n: 5,
    key: 'net-transport',
    title: 'Socket & xử lý nhiều kết nối',
    level: 'Junior',
    outcome: 'Viết được server TCP, hiểu buffer, framing message, đóng kết nối, và vì sao event loop cho phép một thread phục vụ hàng nghìn kết nối.',
    core: ['tcp-teardown', 'socket-api', 'socket-port', 'socket-buffer', 'io-models', 'event-loop', 'thread-pool', 'fork-exec-signals', 'network-troubleshooting'],
    extra: ['producer-consumer'],
    project: 'Viết một chat server TCP nhỏ dùng epoll (hoặc Node.js net), có length-prefix framing.',
  },
  {
    n: 6,
    key: 'api',
    title: 'HTTP & xây dựng API',
    level: 'Junior',
    outcome: 'Thiết kế REST API đúng chuẩn, có xác thực và phân quyền đúng, hiểu CORS và cookie, dùng đúng hash/HMAC/mã hoá, lưu mật khẩu an toàn, chống các lỗ hổng phổ biến và giới hạn tần suất gọi.',
    core: ['http-caching', 'tls-handshake', 'crypto-basics', 'rest-api-design', 'auth-session-jwt', 'authorization-rbac', 'cors-cookies', 'password-hashing', 'web-security', 'rate-limiting', 'file-upload', 'sse-long-polling', 'proxy-headers'],
    extra: ['graphql'],
    project: 'Xây API quản lý đơn hàng: đăng nhập bằng session hoặc JWT, mật khẩu hash bằng argon2, phân trang cursor, rate limit theo user, upload ảnh qua presigned URL.',
  },
  {
    n: 7,
    key: 'craft',
    title: 'Code backend có cấu trúc & có test',
    level: 'Junior',
    outcome:
      'Tổ chức code theo controller–service–repository với dependency injection, viết unit test và integration test có ý nghĩa, dùng async/await không chặn, serialize dữ liệu không mất chính xác, và chọn đúng heap hay LRU cho bài toán.',
    core: ['layered-architecture', 'unit-testing', 'integration-testing', 'async-await', 'serialization', 'heap-topk', 'lru-cache', 'error-handling', 'topo-sort'],
    extra: ['struct-alignment'],
    project:
      'Tách API đơn hàng thành 3 tầng có interface; viết unit test cho phần tính giá bằng fake repository, integration test chạy PostgreSQL thật bằng Testcontainers trong CI; thêm endpoint top 10 sản phẩm bán chạy dùng heap.',
  },
  {
    n: 8,
    key: 'data',
    title: 'Database cho ứng dụng',
    level: 'Junior',
    outcome: 'Đặt index đúng, hiểu mức cô lập và chọn khoá lạc quan hay bi quan, lưu thời gian đúng múi giờ, dùng connection pool, tránh N+1 query, dùng Redis đúng kiểu dữ liệu và đẩy việc chậm ra job nền.',
    core: ['indexing', 'btree', 'isolation-levels', 'optimistic-locking', 'timestamps-timezone', 'connection-pool', 'n-plus-one', 'redis-data-structures', 'job-queue-db'],
    extra: ['window-functions', 'cohort-retention'],
    project: 'Đo một API chậm bằng EXPLAIN ANALYZE, thêm index phù hợp, sửa N+1, cấu hình connection pool.',
  },
  {
    n: 9,
    key: 'docker',
    title: 'Docker & deploy đầu tiên',
    level: 'Junior',
    outcome: 'Đóng gói app bằng Docker, chạy cùng database bằng Compose sau Nginx, và tự động test, build bằng CI.',
    core: ['nginx', 'docker-image', 'docker-container', 'docker-compose', 'cicd-deploy', 'config-secrets', 'disk-full-incident', 'systemd-service'],
    project: 'Đóng gói API ở chặng 5 bằng multi-stage Dockerfile, chạy cùng Postgres bằng Compose sau Nginx, viết GitHub Actions chạy test và build image mỗi lần push.',
  },

  {
    n: 10,
    key: 'junior-cases',
    title: 'Bài toán thực chiến: dữ liệu đúng',
    level: 'Junior',
    outcome:
      'Giữ dữ liệu đúng khi nhiều request cùng lúc chỉ với một API và PostgreSQL: không đặt trùng ghế, không dùng mã giảm giá hai lần, không trừ tiền hai lần, OTP không bị dò.',
    core: ['voucher-redeem', 'ticket-booking', 'wallet-transfer', 'otp-login', 'password-reset'],
    project:
      'Làm API mã giảm giá: tổng 1.000 lượt, mỗi người một lần. Dùng k6 bắn 2.000 request đồng thời, chứng minh code ngây thơ vượt quota, rồi sửa bằng UNIQUE + UPDATE có điều kiện và Idempotency-Key.',
  },

  /* ---------------- Middle ---------------- */
  {
    n: 11,
    key: 'api-advanced',
    title: 'API nâng cao & tích hợp',
    level: 'Middle',
    outcome: 'Tích hợp an toàn với hệ thống bên ngoài: OAuth2/OIDC, webhook, idempotency key; realtime bằng WebSocket và gọi nội bộ bằng gRPC.',
    core: ['http-versions', 'api-versioning', 'oauth2-oidc', 'idempotency-key', 'webhooks', 'websocket', 'grpc', 'contract-testing', 'tcp-keepalive-timeouts'],
    extra: ['congestion-control', 'nagle-delayed-ack', 'mtu-fragmentation'],
    project: 'Thêm đăng nhập Google (OIDC + PKCE) cho API, endpoint nhận webhook có kiểm tra chữ ký HMAC và idempotency key, và kênh WebSocket đẩy trạng thái đơn hàng.',
  },
  {
    n: 12,
    key: 'data-advanced',
    title: 'Transaction & tối ưu database',
    level: 'Middle',
    outcome: 'Đọc được query plan, hiểu MVCC và các bất thường đồng thời, xử lý deadlock, khôi phục dữ liệu về một thời điểm, đổi schema và partition bảng lớn không downtime.',
    core: ['query-planner', 'mvcc', 'write-skew', 'db-deadlock', 'wal-recovery', 'backup-pitr', 'zero-downtime-migration', 'table-partitioning'],
    extra: ['join-algorithms', 'full-text-search'],
    project: 'Tái hiện write skew và deadlock bằng hai phiên psql; sửa bằng SELECT … FOR UPDATE hoặc Serializable; viết migration đổi cột theo kiểu expand–contract.',
  },
  {
    n: 13,
    key: 'container',
    title: 'Kubernetes & triển khai production',
    level: 'Middle',
    outcome: 'Chạy ứng dụng trên Kubernetes: Deployment, Service, Ingress, tự co giãn, quản lý cấu hình và deploy không rớt request.',
    core: ['container-networking', 'k8s-architecture', 'k8s-deployment', 'k8s-ingress-hpa', 'k8s-config-helm', 'graceful-shutdown', 'feature-flags', 'gitops-argocd', 'cloud-vpc', 'dns-in-production', 'k8s-troubleshooting', 'container-security'],
    extra: ['terraform'],
    project: 'Đưa stack Compose ở chặng 7 lên Kubernetes: Deployment có readiness/liveness probe, Ingress, HPA, cấu hình bằng ConfigMap/Secret hoặc Helm.',
  },
  {
    n: 14,
    key: 'scale',
    title: 'Cache & mở rộng ngang',
    level: 'Middle',
    outcome: 'Đưa ứng dụng từ một server lên nhiều server: cache nhiều tầng, cân bằng tải, server stateless và read replica.',
    core: ['redis-cache', 'cache-aside', 'write-strategies', 'cdn', 'load-balancing', 'stateless-scaling', 'replication', 'id-generation'],
    project: 'Thêm Redis cache và read replica cho API, chạy load test (k6) trước và sau để so sánh p99.',
  },
  {
    n: 15,
    key: 'reliability',
    title: 'Độ tin cậy & hàng đợi',
    level: 'Middle',
    outcome: 'Một service lỗi không kéo sập cả hệ thống: timeout, retry có backoff, circuit breaker, heartbeat; đẩy việc nặng vào queue để chịu đột biến tải.',
    core: ['retry-backoff', 'circuit-breaker', 'heartbeat', 'message-queue', 'rabbitmq', 'load-leveling'],
    project: 'Bọc lời gọi sang service thanh toán bằng timeout + retry có jitter + circuit breaker; chuyển việc gửi email sang RabbitMQ có retry và dead-letter queue.',
  },
  {
    n: 16,
    key: 'observability',
    title: 'Quan sát & hiệu năng',
    level: 'Middle',
    outcome: 'Biết hệ thống đang khoẻ hay ốm qua metrics, log, trace; load test và đọc percentile đúng cách; tìm điểm nghẽn CPU và rò rỉ bộ nhớ bằng profiling.',
    core: ['logging-tracing', 'prometheus-grafana', 'load-testing', 'profiling', 'memory-leak', 'garbage-collection', 'log-pipeline', 'false-sharing', 'linux-perf-triage', 'incident-postmortem'],
    extra: ['cache-hierarchy', 'cas-lockfree', 'zero-copy', 'mlfq', 'page-replacement', 'cpu-pipeline', 'branch-prediction'],
    project: 'Gắn Prometheus metrics và OpenTelemetry trace cho API, dựng dashboard Grafana với RED metrics; chụp heap snapshot để tìm một rò rỉ bộ nhớ cố ý.',
  },
  {
    n: 17,
    key: 'runtime-deep',
    title: 'Runtime & cấu trúc dữ liệu nâng cao',
    level: 'Middle',
    outcome:
      'Giải thích được goroutine/virtual thread được lập lịch ra sao, vì sao code đa luồng đọc thấy giá trị cũ, và dùng skip list, Bloom filter, HyperLogLog đúng chỗ.',
    core: ['green-threads', 'memory-model', 'skip-list', 'bloom-hll', 'cancellation-deadline', 'regex-redos', 'merkle-tree'],
    project:
      'Viết benchmark 100.000 goroutine/virtual thread gọi I/O giả lập; tái hiện lỗi đọc cờ không atomic rồi sửa; thêm Bloom filter chặn tra cứu mã giảm giá không tồn tại trước khi chạm DB và đo tỉ lệ dương tính giả.',
  },
  {
    n: 18,
    key: 'analytics',
    title: 'Dữ liệu phân tích',
    level: 'Middle',
    outcome: 'Tách báo cáo nặng khỏi DB giao dịch, hiểu vì sao column store nhanh với truy vấn tổng hợp, và chạy được job xử lý lô trên nhiều máy mà không bị data skew.',
    core: ['olap-columnar', 'batch-mapreduce', 'etl-incremental', 'parquet-data-lake'],
    project:
      'Đổ 50 triệu dòng đơn hàng sang ClickHouse hoặc DuckDB, so thời gian cùng câu báo cáo với PostgreSQL; viết job đếm sự kiện theo khoá bằng Spark hoặc tự chia map/reduce, rồi tạo một khoá nóng và sửa skew bằng salting.',
  },

  {
    n: 19,
    key: 'middle-cases',
    title: 'Bài toán thực chiến: chịu tải & sự cố',
    level: 'Middle',
    outcome:
      'Giải các bài toán của sản phẩm đang chạy thật với nhiều instance, Redis và hàng đợi: flash sale, cache stampede, bảng xếp hạng, đếm like, job định kỳ, ghép trận, xuất dữ liệu lớn, pipeline ảnh, checkout nhiều service và điều tra một sự cố chậm.',
    core: ['slow-api-incident', 'flash-sale', 'cache-stampede', 'like-counter', 'leaderboard', 'deep-pagination', 'data-export', 'scheduled-jobs', 'image-pipeline', 'matchmaking', 'order-checkout'],
    project:
      'Dựng flash sale chạy 3 instance sau Nginx với PostgreSQL + Redis: k6 bắn 20.000 request, giữ đúng tồn kho, có phòng chờ đơn giản, dashboard Grafana cho p99 và lock wait, và một postmortem ngắn cho sự cố bạn tự gây ra.',
  },
  {
    n: 20,
    key: 'middle-ops',
    title: 'Bài toán thực chiến: tích hợp, dữ liệu & sự cố',
    level: 'Middle',
    outcome:
      'Giữ hai hệ thống khớp nhau (DB với search, sổ của mình với cổng thanh toán), nhập dữ liệu lớn an toàn, và điều tra một sự cố bộ nhớ trên Kubernetes tới tận nguyên nhân gốc.',
    core: ['search-sync', 'payment-reconciliation', 'bulk-import', 'oom-incident', 'refactoring-legacy'],
    project:
      'Đồng bộ bảng sản phẩm sang Elasticsearch qua outbox; viết job đối soát so file CSV giả lập của cổng thanh toán; import 2 triệu dòng bằng COPY theo lô có báo lỗi từng dòng; cố tình gây OOMKilled rồi viết postmortem.',
  },

  /* ---------------- Senior ---------------- */
  {
    n: 21,
    key: 'async',
    title: 'Messaging & nhất quán dữ liệu',
    level: 'Senior',
    outcome: 'Chọn đúng Kafka hay RabbitMQ, không mất và không xử lý trùng sự kiện, giữ dữ liệu nhất quán giữa nhiều service bằng outbox, CDC và saga.',
    core: ['kafka', 'transactional-outbox', 'cdc', 'saga', 'backpressure', 'cqrs-event-sourcing', 'stream-processing'],
    project: 'Tạo đơn hàng ghi kèm outbox; một relay đẩy sự kiện lên Kafka; service gửi email tiêu thụ idempotent.',
  },
  {
    n: 22,
    key: 'data-scale',
    title: 'Dữ liệu quy mô lớn',
    level: 'Senior',
    outcome: 'Chia dữ liệu ra nhiều node: chọn shard key, dùng consistent hashing, hiểu vì sao kho NoSQL ghi nhanh (LSM-tree) và mô hình hoá dữ liệu theo truy vấn.',
    core: ['sharding', 'consistent-hashing', 'redis-cluster-slots', 'redis-cluster-resharding', 'redis-cluster-failover', 'redis-cluster-hotkey', 'lsm-tree', 'nosql-modeling'],
    project: 'Chia bảng đơn hàng thành 4 shard theo user_id, viết lớp định tuyến truy vấn và kịch bản thêm shard thứ 5 bằng consistent hashing.',
  },
  {
    n: 23,
    key: 'distributed',
    title: 'Hệ phân tán',
    level: 'Senior',
    outcome: 'Hiểu các đánh đổi của hệ phân tán: CAP, đồng thuận, khoá phân tán và giao dịch xuyên node.',
    core: ['cap-consistency', 'clocks-ordering', 'quorum-replication', 'two-phase-commit', 'raft', 'distributed-lock', 'gossip'],
    project: 'Chạy cụm etcd 3 node, tắt leader và quan sát bầu lại; viết job chỉ chạy trên một instance nhờ distributed lock.',
  },
  {
    n: 24,
    key: 'platform',
    title: 'Nền tảng & SLO',
    level: 'Senior',
    outcome: 'Đặt mục tiêu độ tin cậy bằng con số (SLO), cảnh báo đúng lúc, và chuẩn hoá giao tiếp, bảo mật giữa nhiều service.',
    core: ['slo-alerting', 'tail-latency', 'api-gateway', 'service-mesh', 'mtls'],
    project: 'Đặt SLO cho API (availability và p99 latency), viết cảnh báo burn-rate nhiều cửa sổ, cấu hình mTLS giữa hai service bằng service mesh.',
  },
  {
    n: 25,
    key: 'design',
    title: 'System design',
    level: 'Senior',
    outcome: 'Đi từ yêu cầu tới kiến trúc: ước lượng tải, chọn lưu trữ, cache, queue và trình bày đánh đổi như một senior.',
    core: ['capacity-estimation', 'monolith-microservices', 'request-journey', 'chat-realtime', 'url-shortener', 'rate-limiter-design', 'notification-system', 'news-feed', 'payment-system', 'search-autocomplete', 'file-storage', 'proximity-service', 'video-streaming', 'web-crawler', 'metrics-tsdb'],
    project: 'Viết tài liệu thiết kế (design doc) cho một hệ thống bạn chọn: yêu cầu, ước lượng, kiến trúc, đánh đổi, rủi ro.',
  },
  {
    n: 26,
    key: 'senior-cases',
    title: 'Bài toán thực chiến: quy mô lớn',
    level: 'Senior',
    outcome:
      'Thiết kế và bảo vệ được các hệ thống quy mô triệu người dùng: mở bán vé tăng đột biến, điều phối xe, bình luận livestream, đếm click tính tiền, bộ lập lịch 100 triệu job và chạy nhiều region.',
    core: ['ticket-surge', 'ride-dispatch', 'live-comments', 'ad-click-aggregation', 'distributed-scheduler', 'multi-region-failover'],
    project:
      'Viết design doc cho hệ thống mở bán vé 2 triệu người: ước lượng tải, kiến trúc, luồng giữ ghế, kịch bản lỗi, kế hoạch load test và chi phí. Bảo vệ nó trước một người review như buổi phỏng vấn system design.',
  },
  {
    n: 27,
    key: 'senior-ops',
    title: 'Bài toán thực chiến: vận hành & tiến hoá hệ thống',
    level: 'Senior',
    outcome:
      'Ngăn và thoát khỏi quá tải dây chuyền, thiết kế SaaS nhiều tenant cô lập được nhau, hợp nhất chỉnh sửa đồng thời, và thay database của một hệ thống đang chạy mà không mất dữ liệu.',
    core: ['retry-storm', 'multi-tenant-saas', 'collab-editing', 'live-data-migration'],
    project:
      'Viết runbook và design doc cho việc chuyển bảng orders 2 TB sang database mới: backfill, CDC, shadow read, tiêu chí chuyển từng nấc lưu lượng, đường lui; kèm game day mô phỏng retry storm và chứng minh retry budget + load shedding đưa hệ thống về trạng thái ổn định.',
  },
];

const appliedPhases = (level: 'Middle' | 'Senior'): Phase[] => APPLIED_GROUPS.map(group => ({
  n: 0,
  key: appliedPhaseKey(level, group.id),
  title: `Thực chiến nâng cao: ${group.title.toLowerCase()}`,
  level,
  outcome: group.goal,
  core: APPLIED_CASES.filter(c => c.level === level && c.group === group.id).map(c => c.id),
  project: `Chọn hai ca ${group.title.toLowerCase()}, dựng lab tái hiện bằng chứng, so sánh các phương án dưới tải và khi có lỗi; nộp runbook, tiêu chí quay lui và kết quả kiểm chứng bất biến.`,
})).filter(p => p.core.length > 0);

export const PHASES: Phase[] = [
  ...BASE_PHASES.filter(p => p.level !== 'Senior'),
  ...appliedPhases('Middle'),
  ...BASE_PHASES.filter(p => p.level === 'Senior'),
  ...appliedPhases('Senior'),
].map((p, i) => ({ ...p, n: i + 1 }));

/** Mô tả ngắn từng cấp độ (dùng ở trang Lộ trình). */
export const LEVEL_DESC: Record<Level, string> = Object.fromEntries(LEVELS.map((l) => [l.id, l.desc])) as Record<Level, string>;

/** Màu của từng cấp độ (giá trị CSS). */
export const LEVEL_COLOR: Record<Level, string> = {
  Fresher: 'var(--c-net)',
  Junior: 'var(--c-app)',
  Middle: 'var(--c-kernel)',
  Senior: 'var(--c-senior)',
};

export const phaseLessons = (p: Phase, which: 'core' | 'extra' = 'core'): Lesson[] =>
  ((which === 'core' ? p.core : p.extra) ?? []).map(lessonById).filter(Boolean) as Lesson[];

/** Chặng chứa bài (theo danh sách cốt lõi, rồi đọc thêm). */
export function phaseOfLesson(id: string): Phase | undefined {
  return PHASES.find((p) => p.core.includes(id)) ?? PHASES.find((p) => p.extra?.includes(id));
}

/** Toàn bộ bài cốt lõi theo thứ tự lộ trình (một bài có thể xuất hiện ở nhiều chặng, chỉ lấy lần đầu). */
export function trackLessons(): Lesson[] {
  const seen = new Set<string>();
  const out: Lesson[] = [];
  for (const p of PHASES)
    for (const l of phaseLessons(p))
      if (!seen.has(l.id)) {
        seen.add(l.id);
        out.push(l);
      }
  return out;
}
