/**
 * Lộ trình chính: Backend Developer từ Fresher → Senior.
 * Các khoá theo môn (courses.ts) là thư viện; lộ trình này chọn bài từ nhiều khoá và xếp theo thứ tự học,
 * kèm mục tiêu đầu ra, câu hỏi tự kiểm tra (kiểu phỏng vấn) và mini project cho từng chặng.
 *
 * QUAN TRỌNG: tự đánh giá của người học được lưu theo (key của chặng, vị trí câu hỏi trong `checkpoint`).
 *  - Không đổi `key` của chặng đã có.
 *  - Chỉ thêm câu hỏi vào CUỐI `checkpoint`, không chèn giữa, không xoá, không đổi thứ tự.
 *  - Nếu buộc phải sắp xếp lại, thêm migration ánh xạ (key, vị trí) cũ → mới trong server/db.mjs (xem migration v4).
 *
 * Bài cốt lõi của chặng phải có cùng cấp độ với chặng (`npm run check:track` kiểm tra).
 */
import type { Lesson, Level } from '../engine/types';
import { LEVELS } from '../engine/types';
import { lessonById } from './index';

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
  /** Câu hỏi tự kiểm tra, kiểu phỏng vấn backend. Chỉ thêm vào cuối (xem chú thích đầu file). */
  checkpoint: string[];
  /** Bài tập thực hành cuối chặng. */
  project: string;
}

export const TRACK = {
  title: 'Lộ trình Backend Developer: Fresher → Senior',
  description:
    'Đi qua bốn cấp độ: Fresher hiểu máy tính, mạng, web và SQL; Junior tự xây và deploy được API; Middle tối ưu, mở rộng và vận hành sản phẩm thật; Senior thiết kế hệ thống lớn và phân tán. Mỗi chặng có mục tiêu đầu ra, câu hỏi tự kiểm tra và một mini project.',
};

export const PHASES: Phase[] = [
  /* ---------------- Fresher ---------------- */
  {
    n: 1,
    key: 'foundation',
    title: 'Máy tính chạy code thế nào',
    level: 'Fresher',
    outcome: 'Giải thích được số được biểu diễn trong máy, CPU chạy một lệnh ra sao, tiến trình, thread, system call và bộ nhớ ảo.',
    core: ['binary-numbers', 'twos-complement', 'logic-gates', 'instruction-cycle', 'syscall', 'process-scheduling', 'threads-sync', 'virtual-memory', 'file-system'],
    extra: ['ieee754'],
    checkpoint: [
      'Tiến trình và thread khác nhau thế nào? Khi nào dùng cái nào?',
      'Vì sao counter++ trên hai thread có thể mất cập nhật? Sửa thế nào?',
      'write() trả về thành công thì dữ liệu đã nằm trên đĩa chưa?',
      'Số -1 được lưu trong 8 bit thế nào? Vì sao 0.1 + 0.2 không bằng 0.3?',
      'Bộ nhớ ảo là gì? Hai tiến trình cùng dùng địa chỉ 0x1000 có đụng nhau không?',
    ],
    project: 'Viết chương trình đếm từ trong file lớn bằng nhiều thread, có mutex; dùng strace để quan sát các system call.',
  },
  {
    n: 2,
    key: 'net-basics',
    title: 'Mạng: máy tính tìm thấy nhau',
    level: 'Fresher',
    outcome: 'Giải thích được một gói tin đi từ máy bạn qua switch, router, NAT tới server, và DNS biến tên miền thành IP.',
    core: ['lan-mac-ip', 'subnet', 'switch-arp', 'dhcp', 'routing', 'nat', 'dns', 'encapsulation'],
    extra: ['ipv6'],
    checkpoint: [
      'MAC và IP khác nhau thế nào? Khi gói tin đi qua router cái nào thay đổi?',
      '192.168.1.10/26 và 192.168.1.70/26 có cùng mạng không?',
      'Vì sao máy sau NAT không nhận được kết nối từ ngoài vào?',
      'Gõ một tên miền vào trình duyệt, DNS hỏi những ai theo thứ tự nào?',
    ],
    project: 'Dùng ping, traceroute, dig, arp -a trên máy bạn và giải thích từng dòng kết quả.',
  },
  {
    n: 3,
    key: 'web-basics',
    title: 'Web & SQL đầu tiên',
    level: 'Fresher',
    outcome: 'Giải thích được TCP và UDP, bắt tay ba bước, một HTTP request trông thế nào, và viết được truy vấn SQL có JOIN, GROUP BY.',
    core: ['tcp-udp', 'tcp-handshake', 'http-basics', 'sql-joins', 'group-by'],
    checkpoint: [
      'TCP và UDP khác nhau thế nào? Kể một ứng dụng hợp với mỗi loại.',
      'TCP đảm bảo thứ tự và không mất dữ liệu bằng cách nào?',
      'Một HTTP request gồm những phần nào? Mã 200, 301, 404, 500 nghĩa là gì?',
      'INNER JOIN và LEFT JOIN khác nhau thế nào? WHERE và HAVING khác nhau ra sao?',
    ],
    project: 'Viết một HTTP server nhỏ (không dùng framework) trả JSON từ một bảng SQLite; gọi thử bằng curl -v và đọc từng dòng header.',
  },

  /* ---------------- Junior ---------------- */
  {
    n: 4,
    key: 'net-transport',
    title: 'Socket & xử lý nhiều kết nối',
    level: 'Junior',
    outcome: 'Viết được server TCP, hiểu buffer, framing message, đóng kết nối, và vì sao event loop cho phép một thread phục vụ hàng nghìn kết nối.',
    core: ['tcp-teardown', 'socket-api', 'socket-port', 'socket-buffer', 'io-models', 'event-loop', 'thread-pool', 'fork-exec-signals'],
    extra: ['producer-consumer'],
    checkpoint: [
      'Vì sao server nhiều kết nối ngắn thường thấy nhiều TIME_WAIT?',
      'Gửi hai message liên tiếp qua TCP, bên nhận có chắc đọc được hai lần không?',
      'So sánh thread-per-connection, select/poll và epoll.',
      'Điều gì xảy ra khi code gọi read() trên socket chưa có dữ liệu?',
      'Vì sao chờ I/O không tốn CPU, còn một vòng lặp tính toán nặng lại làm chậm mọi request khác trên cùng thread?',
    ],
    project: 'Viết một chat server TCP nhỏ dùng epoll (hoặc Node.js net), có length-prefix framing.',
  },
  {
    n: 5,
    key: 'api',
    title: 'HTTP & xây dựng API',
    level: 'Junior',
    outcome: 'Thiết kế REST API đúng chuẩn, có xác thực, lưu mật khẩu an toàn, chống các lỗ hổng phổ biến và giới hạn tần suất gọi.',
    core: ['http-caching', 'tls-handshake', 'rest-api-design', 'auth-session-jwt', 'password-hashing', 'web-security', 'rate-limiting', 'file-upload'],
    extra: ['graphql'],
    checkpoint: [
      'PUT và PATCH khác nhau thế nào? Cái nào idempotent?',
      'Lưu session trên server hay dùng JWT? Thu hồi JWT thế nào?',
      'Vì sao parameterized query chặn được SQL injection?',
      'Cache-Control: no-cache và no-store khác nhau thế nào? ETag dùng để làm gì?',
      'Vì sao phải hash mật khẩu bằng bcrypt hoặc argon2 mà không dùng SHA-256?',
    ],
    project: 'Xây API quản lý đơn hàng: đăng nhập bằng session hoặc JWT, mật khẩu hash bằng argon2, phân trang cursor, rate limit theo user, upload ảnh qua presigned URL.',
  },
  {
    n: 6,
    key: 'data',
    title: 'Database cho ứng dụng',
    level: 'Junior',
    outcome: 'Đặt index đúng, hiểu transaction và các mức cô lập cơ bản, dùng connection pool và tránh N+1 query.',
    core: ['indexing', 'btree', 'isolation-levels', 'connection-pool', 'n-plus-one'],
    extra: ['window-functions'],
    checkpoint: [
      'Index (city, age) có giúp truy vấn WHERE age = 30 không?',
      'Pool 10 kết nối, 100 request đồng thời mỗi request giữ kết nối 50 ms: chuyện gì xảy ra?',
      'Nhận ra N+1 query từ log thế nào và sửa ra sao?',
      'Read Committed và Repeatable Read khác nhau thế nào? Mặc định của Postgres và MySQL là mức nào?',
    ],
    project: 'Đo một API chậm bằng EXPLAIN ANALYZE, thêm index phù hợp, sửa N+1, cấu hình connection pool.',
  },
  {
    n: 7,
    key: 'docker',
    title: 'Docker & deploy đầu tiên',
    level: 'Junior',
    outcome: 'Đóng gói app bằng Docker, chạy cùng database bằng Compose sau Nginx, và tự động test, build bằng CI.',
    core: ['nginx', 'docker-image', 'docker-container', 'docker-compose', 'cicd-deploy'],
    checkpoint: [
      'Container khác máy ảo thế nào? Namespace và cgroup làm gì?',
      'Vì sao nên COPY package.json và cài dependency trước khi COPY toàn bộ source?',
      'Trong docker-compose, service api gọi database bằng địa chỉ nào? Vì sao không dùng localhost?',
      'Nginx reverse proxy làm những việc gì trước app của bạn?',
      'Pipeline CI/CD tối thiểu cho một API gồm những bước nào?',
    ],
    project: 'Đóng gói API ở chặng 5 bằng multi-stage Dockerfile, chạy cùng Postgres bằng Compose sau Nginx, viết GitHub Actions chạy test và build image mỗi lần push.',
  },

  {
    n: 8,
    key: 'junior-cases',
    title: 'Bài toán thực chiến: dữ liệu đúng',
    level: 'Junior',
    outcome:
      'Giữ dữ liệu đúng khi nhiều request cùng lúc chỉ với một API và PostgreSQL: không đặt trùng ghế, không dùng mã giảm giá hai lần, không trừ tiền hai lần, OTP không bị dò.',
    core: ['voucher-redeem', 'ticket-booking', 'wallet-transfer', 'otp-login'],
    checkpoint: [
      'Vì sao "SELECT kiểm tra rồi INSERT/UPDATE" hỏng khi hai request chạy cùng lúc? Viết lại thành một câu SQL an toàn.',
      'UNIQUE constraint + ON CONFLICT chặn được những lỗi nào mà code kiểm tra trong app không chặn được?',
      'Người dùng bấm "Thanh toán" hai lần: những lớp nào chặn trừ tiền hai lần?',
      'Hai giao dịch chuyển tiền A→B và B→A cùng lúc bị deadlock. Vì sao, và sửa thế nào?',
      'Giữ ghế 10 phút: lưu hạn giữ ở đâu, ai nhả ghế khi hết hạn, khách trả tiền sau khi hết hạn thì xử lý ra sao?',
      'OTP 6 số: những giới hạn nào cần có để không bị dò mã và không bị spam SMS?',
    ],
    project:
      'Làm API mã giảm giá: tổng 1.000 lượt, mỗi người một lần. Dùng k6 bắn 2.000 request đồng thời, chứng minh code ngây thơ vượt quota, rồi sửa bằng UNIQUE + UPDATE có điều kiện và Idempotency-Key.',
  },

  /* ---------------- Middle ---------------- */
  {
    n: 9,
    key: 'api-advanced',
    title: 'API nâng cao & tích hợp',
    level: 'Middle',
    outcome: 'Tích hợp an toàn với hệ thống bên ngoài: OAuth2/OIDC, webhook, idempotency key; realtime bằng WebSocket và gọi nội bộ bằng gRPC.',
    core: ['http-versions', 'oauth2-oidc', 'idempotency-key', 'webhooks', 'websocket', 'grpc'],
    extra: ['congestion-control', 'nagle-delayed-ack'],
    checkpoint: [
      'Client timeout rồi gửi lại request thanh toán, server làm sao để không trừ tiền hai lần?',
      'Khi nào nên dùng WebSocket thay cho polling?',
      'OAuth2 Authorization Code + PKCE chống được tấn công nào? Access token và ID token khác nhau ra sao?',
      'HTTP/2 giải quyết head-of-line blocking ở tầng nào, còn HTTP/3 giải quyết ở tầng nào?',
      'Nhận webhook thế nào cho an toàn: xác thực chữ ký, chống gửi lại, xử lý trùng?',
    ],
    project: 'Thêm đăng nhập Google (OIDC + PKCE) cho API, endpoint nhận webhook có kiểm tra chữ ký HMAC và idempotency key, và kênh WebSocket đẩy trạng thái đơn hàng.',
  },
  {
    n: 10,
    key: 'data-advanced',
    title: 'Transaction & tối ưu database',
    level: 'Middle',
    outcome: 'Đọc được query plan, hiểu MVCC và các bất thường đồng thời, xử lý deadlock và đổi schema bảng lớn không downtime.',
    core: ['query-planner', 'mvcc', 'write-skew', 'db-deadlock', 'wal-recovery', 'zero-downtime-migration'],
    extra: ['join-algorithms', 'full-text-search'],
    checkpoint: [
      'Repeatable Read có chặn được write skew không?',
      'MVCC cho đọc không chặn ghi thế nào? Vì sao bảng Postgres phình ra nếu có transaction mở quá lâu?',
      'Hai transaction deadlock với nhau: database phát hiện và xử lý ra sao? Code nên làm gì?',
      'Đổi tên một cột trên bảng 100 triệu dòng mà không downtime thế nào?',
    ],
    project: 'Tái hiện write skew và deadlock bằng hai phiên psql; sửa bằng SELECT … FOR UPDATE hoặc Serializable; viết migration đổi cột theo kiểu expand–contract.',
  },
  {
    n: 11,
    key: 'container',
    title: 'Kubernetes & triển khai production',
    level: 'Middle',
    outcome: 'Chạy ứng dụng trên Kubernetes: Deployment, Service, Ingress, tự co giãn, quản lý cấu hình và deploy không rớt request.',
    core: ['container-networking', 'k8s-architecture', 'k8s-deployment', 'k8s-ingress-hpa', 'k8s-config-helm', 'graceful-shutdown'],
    extra: ['terraform'],
    checkpoint: [
      'Readiness probe và liveness probe khác nhau thế nào?',
      'Rolling update, blue-green, canary: chọn cái nào khi nào?',
      'Pod gọi service khác bằng tên DNS thế nào? Service và Ingress khác nhau ra sao?',
      'Deploy bản mới mà không làm rớt request đang xử lý thế nào?',
    ],
    project: 'Đưa stack Compose ở chặng 7 lên Kubernetes: Deployment có readiness/liveness probe, Ingress, HPA, cấu hình bằng ConfigMap/Secret hoặc Helm.',
  },
  {
    n: 12,
    key: 'scale',
    title: 'Cache & mở rộng ngang',
    level: 'Middle',
    outcome: 'Đưa ứng dụng từ một server lên nhiều server: cache nhiều tầng, cân bằng tải, server stateless và read replica.',
    core: ['redis-cache', 'cache-aside', 'write-strategies', 'cdn', 'load-balancing', 'stateless-scaling', 'replication'],
    checkpoint: [
      'Cache-aside xoá cache hay cập nhật cache khi ghi? Vì sao?',
      'Cache stampede là gì và chống thế nào?',
      'Đọc từ replica ngay sau khi ghi vào primary có thể thấy gì? Xử lý ra sao?',
      'Vì sao muốn scale ngang thì server phải stateless? Session để ở đâu?',
    ],
    project: 'Thêm Redis cache và read replica cho API, chạy load test (k6) trước và sau để so sánh p99.',
  },
  {
    n: 13,
    key: 'reliability',
    title: 'Độ tin cậy & hàng đợi',
    level: 'Middle',
    outcome: 'Một service lỗi không kéo sập cả hệ thống: timeout, retry có backoff, circuit breaker, heartbeat; đẩy việc nặng vào queue để chịu đột biến tải.',
    core: ['retry-backoff', 'circuit-breaker', 'heartbeat', 'message-queue', 'rabbitmq', 'load-leveling'],
    checkpoint: [
      'Vì sao retry không có jitter có thể làm sập service phía sau?',
      'Circuit breaker có những trạng thái nào và chuyển đổi khi nào?',
      'Kết nối TCP "half-open" là gì và phát hiện bằng cách nào?',
      'At-most-once, at-least-once, exactly-once khác nhau thế nào? Thực tế làm được cái nào?',
      'Vì sao đẩy việc nặng (gửi email, resize ảnh) vào queue giúp API chịu được đột biến tải?',
    ],
    project: 'Bọc lời gọi sang service thanh toán bằng timeout + retry có jitter + circuit breaker; chuyển việc gửi email sang RabbitMQ có retry và dead-letter queue.',
  },
  {
    n: 14,
    key: 'observability',
    title: 'Quan sát & hiệu năng',
    level: 'Middle',
    outcome: 'Biết hệ thống đang khoẻ hay ốm qua metrics, log, trace; tìm điểm nghẽn CPU và rò rỉ bộ nhớ bằng profiling.',
    core: ['logging-tracing', 'prometheus-grafana', 'profiling', 'memory-leak', 'garbage-collection'],
    extra: ['cache-hierarchy', 'cas-lockfree', 'zero-copy', 'mlfq', 'page-replacement', 'cpu-pipeline', 'branch-prediction'],
    checkpoint: [
      'Vì sao theo dõi p99 latency quan trọng hơn latency trung bình?',
      'Metrics, logs, traces mỗi loại trả lời câu hỏi gì?',
      'Một request chậm đi qua 5 service: tìm service gây chậm thế nào?',
      'Bộ nhớ của service tăng dần rồi bị OOM kill sau vài ngày: điều tra thế nào?',
    ],
    project: 'Gắn Prometheus metrics và OpenTelemetry trace cho API, dựng dashboard Grafana với RED metrics; chụp heap snapshot để tìm một rò rỉ bộ nhớ cố ý.',
  },

  {
    n: 15,
    key: 'middle-cases',
    title: 'Bài toán thực chiến: chịu tải & sự cố',
    level: 'Middle',
    outcome:
      'Giải các bài toán của sản phẩm đang chạy thật với nhiều instance, Redis và hàng đợi: flash sale, cache stampede, bảng xếp hạng, đếm like, job định kỳ, ghép trận, xuất dữ liệu lớn, pipeline ảnh, checkout nhiều service và điều tra một sự cố chậm.',
    core: ['slow-api-incident', 'flash-sale', 'cache-stampede', 'like-counter', 'leaderboard', 'deep-pagination', 'data-export', 'scheduled-jobs', 'image-pipeline', 'matchmaking', 'order-checkout'],
    checkpoint: [
      'API p99 tăng từ 80 ms lên 3 giây. Bạn nhìn những metric nào, theo thứ tự nào, để khoanh vùng nguyên nhân?',
      'Flash sale 100 sản phẩm: so sánh UPDATE có điều kiện, FOR UPDATE và Redis Lua về độ đúng, thông lượng và cái giá phải trả.',
      'Key cache hot hết hạn lúc cao điểm: chuyện gì xảy ra với database, và có những cách nào chặn?',
      'Một dòng đếm like bị 20.000 request/phút cập nhật: vì sao chậm, và đổi thiết kế thế nào?',
      'Vì sao OFFSET 1.000.000 chậm? Keyset pagination giải quyết thế nào, và đánh đổi là gì?',
      'Cron chạy trên 3 server gửi nhắc lịch 3 lần. Sửa bằng SKIP LOCKED thế nào? Worker chết giữa chừng thì sao?',
      'Một message làm worker crash mỗi lần xử lý: hệ thống của bạn phát hiện và cô lập nó thế nào?',
      'Checkout gọi service thanh toán bị timeout: làm sao biết đã trừ tiền chưa, và đơn hàng ở trạng thái nào?',
    ],
    project:
      'Dựng flash sale chạy 3 instance sau Nginx với PostgreSQL + Redis: k6 bắn 20.000 request, giữ đúng tồn kho, có phòng chờ đơn giản, dashboard Grafana cho p99 và lock wait, và một postmortem ngắn cho sự cố bạn tự gây ra.',
  },

  /* ---------------- Senior ---------------- */
  {
    n: 16,
    key: 'async',
    title: 'Messaging & nhất quán dữ liệu',
    level: 'Senior',
    outcome: 'Chọn đúng Kafka hay RabbitMQ, không mất và không xử lý trùng sự kiện, giữ dữ liệu nhất quán giữa nhiều service bằng outbox, CDC và saga.',
    core: ['kafka', 'transactional-outbox', 'cdc', 'saga', 'backpressure', 'cqrs-event-sourcing'],
    checkpoint: [
      'RabbitMQ và Kafka khác nhau ở đâu? Khi nào chọn cái nào?',
      'Consumer group trong Kafka chia partition thế nào? Thêm consumer nhiều hơn partition thì sao?',
      'Vì sao ghi DB rồi publish message (dual write) có thể mất sự kiện?',
      'Saga khác two-phase commit thế nào? Bước thứ 3 lỗi thì các bước trước được bù trừ ra sao?',
    ],
    project: 'Tạo đơn hàng ghi kèm outbox; một relay đẩy sự kiện lên Kafka; service gửi email tiêu thụ idempotent.',
  },
  {
    n: 17,
    key: 'data-scale',
    title: 'Dữ liệu quy mô lớn',
    level: 'Senior',
    outcome: 'Chia dữ liệu ra nhiều node: chọn shard key, dùng consistent hashing, hiểu vì sao kho NoSQL ghi nhanh (LSM-tree) và mô hình hoá dữ liệu theo truy vấn.',
    core: ['sharding', 'consistent-hashing', 'lsm-tree', 'nosql-modeling'],
    checkpoint: [
      'Chọn shard key cho bảng đơn hàng thế nào để tránh hot shard?',
      'Thêm một node vào cụm cache: hash mod N và consistent hashing khác nhau bao nhiêu key phải di chuyển?',
      'LSM-tree và B-tree đánh đổi gì giữa tốc độ ghi, tốc độ đọc và dung lượng?',
      'Thiết kế bảng Cassandra/DynamoDB "theo truy vấn" nghĩa là gì? Khác thiết kế chuẩn hoá ở đâu?',
    ],
    project: 'Chia bảng đơn hàng thành 4 shard theo user_id, viết lớp định tuyến truy vấn và kịch bản thêm shard thứ 5 bằng consistent hashing.',
  },
  {
    n: 18,
    key: 'distributed',
    title: 'Hệ phân tán',
    level: 'Senior',
    outcome: 'Hiểu các đánh đổi của hệ phân tán: CAP, đồng thuận, khoá phân tán và giao dịch xuyên node.',
    core: ['cap-consistency', 'clocks-ordering', 'two-phase-commit', 'raft', 'distributed-lock', 'gossip'],
    checkpoint: [
      'Khi mạng bị chia cắt, hệ thống của bạn chọn nhất quán hay sẵn sàng? Vì sao?',
      'Two-phase commit bị kẹt khi nào?',
      'Raft đảm bảo chỉ có một leader trong một term bằng cách nào?',
      'Vì sao khoá Redis có TTL vẫn có thể bị hai tiến trình cùng giữ? Fencing token giải quyết ra sao?',
    ],
    project: 'Chạy cụm etcd 3 node, tắt leader và quan sát bầu lại; viết job chỉ chạy trên một instance nhờ distributed lock.',
  },
  {
    n: 19,
    key: 'platform',
    title: 'Nền tảng & SLO',
    level: 'Senior',
    outcome: 'Đặt mục tiêu độ tin cậy bằng con số (SLO), cảnh báo đúng lúc, và chuẩn hoá giao tiếp, bảo mật giữa nhiều service.',
    core: ['slo-alerting', 'api-gateway', 'service-mesh', 'mtls'],
    checkpoint: [
      'Đặt cảnh báo thế nào để không bị báo động giả liên tục?',
      'SLO 99.9% cho phép bao nhiêu phút lỗi mỗi tháng? Error budget dùng để quyết định việc gì?',
      'API gateway và service mesh khác nhau thế nào? Mỗi cái lo việc gì?',
      'mTLS giữa các service giải quyết vấn đề gì mà TLS thông thường không giải quyết?',
    ],
    project: 'Đặt SLO cho API (availability và p99 latency), viết cảnh báo burn-rate nhiều cửa sổ, cấu hình mTLS giữa hai service bằng service mesh.',
  },
  {
    n: 20,
    key: 'design',
    title: 'System design',
    level: 'Senior',
    outcome: 'Đi từ yêu cầu tới kiến trúc: ước lượng tải, chọn lưu trữ, cache, queue và trình bày đánh đổi như một senior.',
    core: ['request-journey', 'chat-realtime', 'url-shortener', 'rate-limiter-design', 'notification-system', 'news-feed', 'payment-system', 'search-autocomplete', 'file-storage', 'proximity-service'],
    checkpoint: [
      'Ước lượng QPS và dung lượng lưu trữ cho dịch vụ rút gọn link 100 triệu link/tháng.',
      'News feed: fan-out khi ghi hay khi đọc? Người có 10 triệu follower thì sao?',
      'Hệ thống thông báo đảm bảo không gửi trùng và không spam người dùng thế nào?',
      'Trình bày lại toàn bộ hành trình một request từ trình duyệt tới DB và quay về.',
    ],
    project: 'Viết tài liệu thiết kế (design doc) cho một hệ thống bạn chọn: yêu cầu, ước lượng, kiến trúc, đánh đổi, rủi ro.',
  },
  {
    n: 21,
    key: 'senior-cases',
    title: 'Bài toán thực chiến: quy mô lớn',
    level: 'Senior',
    outcome:
      'Thiết kế và bảo vệ được các hệ thống quy mô triệu người dùng: mở bán vé tăng đột biến, điều phối xe, bình luận livestream, đếm click tính tiền, bộ lập lịch 100 triệu job và chạy nhiều region.',
    core: ['ticket-surge', 'ride-dispatch', 'live-comments', 'ad-click-aggregation', 'distributed-scheduler', 'multi-region-failover'],
    checkpoint: [
      '2 triệu người vào mua vé cùng một phút, backend chịu 20.000: thiết kế phòng chờ và cấp token thế nào cho công bằng và không sập?',
      'Điều phối xe: lưu và truy vấn 1 triệu cập nhật vị trí mỗi giây thế nào? Gửi lời mời tuần tự hay song song cho tài xế?',
      'Một bình luận phải tới 1 triệu người xem: chia tầng fan-out thế nào, và khi quá tải thì bỏ bớt cái gì?',
      'Đếm click để tính tiền: làm sao không đếm thiếu, không đếm trùng khi có sự kiện đến muộn và consumer chạy lại?',
      'Lập lịch 100 triệu job: vì sao không quét một bảng jobs được nữa, và chia việc cho worker thế nào để đúng giờ khi node chết?',
      'Region chính mất điện: RPO và RTO của bạn là bao nhiêu, ai quyết định failover, và tránh split-brain thế nào?',
    ],
    project:
      'Viết design doc cho hệ thống mở bán vé 2 triệu người: ước lượng tải, kiến trúc, luồng giữ ghế, kịch bản lỗi, kế hoạch load test và chi phí. Bảo vệ nó trước một người review như buổi phỏng vấn system design.',
  },
];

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
