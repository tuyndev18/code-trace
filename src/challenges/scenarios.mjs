const node = (id, label, lanes, ms, extra = {}) => ({ id, label, lanes, ms, repeat: 1, ...extra });
const option = (id, label, cost, changes, benefit, tradeoff) => ({ id, label, cost, changes, benefit, tradeoff });

// Work in milliseconds, shared resource lanes, and FIFO queues. Every request performs actual work.
// The alternatives deliberately include costs, freshness, ordering, and operational trade-offs.
export const EXTRA_SCENARIOS = [
  {
    id: 'slow-query', title: 'Tìm một khách hàng mà phải quét cả bảng', topic: 'Database', level: 'Junior', load: 90, transferLoad: 130, target: 180,
    description: 'API tra cứu email quét bảng users. Database bận dù mỗi request chỉ trả một dòng.', lessonIds: ['indexing', 'query-planner', 'btree'],
    resources: [node('app', 'API', 4, 4), node('db', 'Database', 4, 90)], scalable: 'app',
    options: [option('fix', 'Index đúng cột lọc', 52, { db: { ms: 8 } }, 'Tra cứu ít dòng, giảm thời gian giữ DB.', 'Tốn dung lượng index; INSERT/UPDATE phải cập nhật thêm index.'), option('alternative', 'Covering index', 66, { db: { ms: 3 } }, 'Trả dữ liệu ngay từ index, giảm đọc bảng.', 'Index lớn hơn; cần chọn cột theo truy vấn thực sự.')],
    takeaway: 'Đọc execution plan và lượng dữ liệu quét trước khi tăng máy API.',
  },
  {
    id: 'deep-pagination', title: 'Trang thứ 10.000 tải mãi không xong', topic: 'Database', level: 'Junior', load: 45, transferLoad: 70, target: 220,
    description: 'Danh sách giao dịch dùng OFFSET rất lớn. DB phải đọc và bỏ hàng trăm nghìn dòng cho mỗi trang.', lessonIds: ['deep-pagination', 'indexing'],
    resources: [node('app', 'API', 4, 5), node('db', 'Database', 4, 180)], scalable: 'app',
    options: [option('fix', 'Keyset pagination', 48, { db: { ms: 12 } }, 'Đi tiếp từ cursor qua index, lượng đọc ổn định.', 'Không nhảy trực tiếp tới số trang bất kỳ; cần khóa sắp xếp ổn định.'), option('alternative', 'Deferred join + index', 62, { db: { ms: 38 } }, 'Bỏ qua trên index nhỏ rồi mới lấy bản ghi đầy đủ.', 'Vẫn tăng chi phí theo OFFSET; phức tạp hơn truy vấn ban đầu.')],
    takeaway: 'Cấu trúc phân trang quyết định lượng công việc DB phải làm.',
  },
  {
    id: 'hot-counter', title: 'Một lượt like làm cả hàng chờ bị khóa', topic: 'Concurrency', level: 'Junior', load: 80, transferLoad: 120, target: 200,
    description: 'Mỗi lượt like mở transaction, đọc counter, xử lý rồi ghi lại. Một dòng dữ liệu trở thành điểm tranh chấp.', lessonIds: ['like-counter', 'optimistic-locking', 'transactions-acid'],
    resources: [node('app', 'API', 4, 3), node('lock', 'Khóa counter', 1, 45)], scalable: 'app',
    options: [option('fix', 'Atomic increment', 45, { lock: { ms: 4 } }, 'Một thao tác UPDATE nguyên tử giữ khóa rất ngắn.', 'Cần kiểm soát idempotency để retry không tăng hai lần.'), option('alternative', 'Chia counter thành 8 bucket', 64, { lock: { lanes: 8, ms: 16 } }, 'Phân tán lượt ghi ra nhiều khóa.', 'Lượt đọc phải cộng các bucket; việc đối soát và snapshot phức tạp hơn.')],
    takeaway: 'Thêm máy API không loại bỏ tranh chấp trên một khóa dùng chung.',
  },
  {
    id: 'lock-contention', title: 'Gọi HTTP trong lúc đang giữ khóa', topic: 'Concurrency', level: 'Junior', load: 55, transferLoad: 90, target: 220,
    description: 'Một critical section giữ mutex cả khi xử lý độc lập, khiến nhiều request chờ dù CPU chưa đầy.', lessonIds: ['threads-sync', 'producer-consumer', 'cas-lockfree'],
    resources: [node('app', 'Xử lý request', 8, 5), node('lock', 'Critical section', 1, 65)], scalable: 'app',
    options: [option('fix', 'Thu hẹp critical section', 46, { app: { ms: 40 }, lock: { ms: 5 } }, 'Đưa phần không cần khóa ra ngoài; chỉ khóa lúc cập nhật state.', 'Phải kiểm tra lại invariant và race condition giữa hai phần.'), option('alternative', 'Khóa riêng theo key', 60, { lock: { lanes: 8, ms: 30 } }, 'Các key độc lập có thể tiến song song.', 'Quản lý vòng đời nhiều khóa; vẫn có hot key và nguy cơ deadlock khi khóa nhiều key.')],
    takeaway: 'Thời gian giữ khóa và phạm vi khóa quan trọng hơn số thread.',
  },
  {
    id: 'event-loop-blocking', title: 'Một tác vụ CPU làm mọi API đứng lại', topic: 'Runtime', level: 'Junior', load: 40, transferLoad: 65, target: 200,
    description: 'Node.js tạo báo cáo ngay trên event loop. Request nhẹ cũng bị xếp sau công việc CPU nặng.', lessonIds: ['event-loop', 'async-await', 'thread-pool'],
    resources: [node('loop', 'Event loop', 1, 65), node('worker', 'Worker CPU', 4, 0)], scalable: 'loop',
    options: [option('fix', 'Worker threads', 60, { loop: { ms: 4 }, worker: { ms: 42 } }, 'Event loop nhận và trả request; CPU chạy ở worker pool.', 'Tốn bộ nhớ worker và chi phí chuyển dữ liệu; cần giới hạn queue.'), option('alternative', 'Chia nhỏ công việc', 48, { loop: { ms: 12 } }, 'Chỉ tính phần cần thiết và nhường event loop giữa các phần.', 'Cần thay đổi thuật toán; tác vụ vẫn dùng CPU của tiến trình chính.')],
    takeaway: 'async không tự biến công việc CPU thành chạy song song.',
  },
  {
    id: 'cache-hot-key', title: 'Một hot key chiếm hết Redis', topic: 'Caching', level: 'Middle', load: 180, transferLoad: 260, target: 180,
    description: 'Một cấu hình sản phẩm được đọc liên tục qua Redis. Cache dùng chung đã trở thành nút thắt.', lessonIds: ['redis-cache', 'cache-hierarchy', 'consistent-hashing'],
    resources: [node('app', 'API', 8, 2), node('cache', 'Redis', 1, 12)], scalable: 'app',
    options: [option('fix', 'Local cache TTL 5 giây', 48, { cache: { chance: 0.08, ms: 12 } }, 'Phần lớn lượt đọc được trả ngay trong tiến trình.', 'Có thể cũ tối đa 5 giây và mỗi máy giữ thêm bộ nhớ; chỉ phù hợp dữ liệu cho phép trễ.'), option('alternative', 'Replica đọc cho cache', 76, { cache: { lanes: 4, ms: 8 } }, 'Chia tải đọc ra nhiều replica.', 'Tốn máy và có replication lag; cần xử lý khi failover.')],
    takeaway: 'Cache cũng có giới hạn. Chọn local cache cần cân nhắc độ mới dữ liệu.',
  },
  {
    id: 'cache-penetration', title: 'ID không tồn tại vẫn đánh thẳng vào DB', topic: 'Caching', level: 'Middle', load: 160, transferLoad: 230, target: 200,
    description: 'Nhiều request tìm sản phẩm không tồn tại. Cache chỉ lưu kết quả có dữ liệu, nên mọi cache miss đều truy vấn DB.', lessonIds: ['bloom-hll', 'cache-aside', 'redis-cache'],
    resources: [node('cache', 'Tra cứu cache', 4, 2), node('db', 'Database', 4, 45)], scalable: 'cache',
    options: [option('fix', 'Negative cache TTL ngắn', 48, { db: { chance: 0.1 } }, 'Lưu cả kết quả không tồn tại, giảm lookup trùng.', 'Sản phẩm vừa tạo có thể bị báo chưa tồn tại cho tới khi TTL hết hoặc được invalidation.'), option('alternative', 'Bloom filter trước DB', 60, { cache: { ms: 3 }, db: { chance: 0.04 } }, 'Loại sớm phần lớn ID chắc chắn không tồn tại.', 'Có false positive; phải cập nhật filter khi thêm sản phẩm và lên kế hoạch rebuild.')],
    takeaway: 'Cache miss không phải lúc nào cũng là dữ liệu hợp lệ cần tính lại.',
  },
  {
    id: 'retry-storm', title: 'Retry làm dịch vụ đang chậm càng chậm hơn', topic: 'Reliability', level: 'Middle', load: 55, transferLoad: 80, target: 350,
    description: 'Dashboard gọi dịch vụ thống kê. Khi chậm, mỗi request thử lại ba lần liên tiếp; có thể dùng dữ liệu cũ tối đa 60 giây.', lessonIds: ['retry-storm', 'retry-backoff', 'circuit-breaker'],
    resources: [node('app', 'API', 8, 3), node('downstream', 'Dịch vụ thống kê', 4, 70, { repeat: 3 })], scalable: 'app',
    options: [option('fix', 'Circuit breaker + cached fallback', 56, { downstream: { repeat: 1, chance: 0.2 } }, 'Ngắt bớt lời gọi tới dịch vụ lỗi, trả snapshot đã có.', 'Dữ liệu có thể cũ; cần hiển thị thời điểm snapshot và giới hạn tuổi dữ liệu.'), option('alternative', 'Retry có budget + tối ưu downstream', 74, { downstream: { repeat: 1, ms: 30 } }, 'Giảm công việc lặp và giảm thời gian xử lý ở nguồn.', 'Phải phối hợp sửa downstream; một số lỗi tạm thời được trả về sớm thay vì retry vô hạn.')],
    takeaway: 'Retry là tải mới. Fallback chỉ đúng khi yêu cầu nghiệp vụ cho phép dữ liệu cũ.',
  },
  {
    id: 'thread-pool-starvation', title: 'Thread đều bận chờ I/O', topic: 'Runtime', level: 'Middle', load: 90, transferLoad: 130, target: 250,
    description: 'Một pool nhỏ xử lý cả tác vụ CPU và chờ file. Các công việc mới bị chặn sau những thread đang chờ.', lessonIds: ['thread-pool', 'io-models', 'async-await'],
    resources: [node('pool', 'Pool dùng chung', 3, 55), node('io', 'I/O bất đồng bộ', 16, 0)], scalable: 'pool',
    options: [option('fix', 'I/O bất đồng bộ', 54, { pool: { ms: 5 }, io: { ms: 30 } }, 'Trả thread về pool khi đang chờ I/O.', 'Cần API hỗ trợ async, giới hạn concurrency và xử lý cancellation.'), option('alternative', 'Tách pool + giảm thời gian giữ thread', 72, { pool: { lanes: 10, ms: 35 } }, 'Công việc chậm ít gây ảnh hưởng nhóm còn lại.', 'Tăng thread và bộ nhớ stack; cần tuning riêng từng pool.')],
    takeaway: 'Số thread bận không đồng nghĩa CPU đang làm việc hữu ích.',
  },
  {
    id: 'head-of-line', title: 'Job nhẹ phải chờ sau job xuất báo cáo', topic: 'Queues', level: 'Middle', load: 40, transferLoad: 60, target: 300,
    description: 'Email xác nhận và báo cáo lớn chạy chung FIFO queue. Một số job nặng khiến cả nhóm tác vụ nhẹ bị trễ.', lessonIds: ['message-queue', 'load-leveling', 'backpressure'],
    resources: [node('queue', 'Worker chung', 2, 80, { heavyEvery: 8, heavyMs: 450 }), node('slow', 'Worker báo cáo', 2, 0)], scalable: 'queue',
    options: [option('fix', 'Tách queue theo loại job', 64, { queue: { lanes: 4, ms: 12, heavyMs: 12 }, slow: { ms: 160, chance: 0.125 } }, 'Job nhẹ có worker riêng; job nặng không chặn luồng đó.', 'Nhiều queue cần vận hành; phải phân bổ worker để nhóm báo cáo không bị bỏ đói.'), option('alternative', 'Chia báo cáo thành chunk', 54, { queue: { lanes: 4, ms: 24, heavyMs: 60 } }, 'Mỗi lượt giữ worker ngắn hơn.', 'Cần lưu tiến độ chunk và bảo đảm retry không tạo báo cáo trùng.')],
    takeaway: 'Tách lớp công việc và giảm thời gian chiếm worker để tránh head-of-line blocking.',
  },
  {
    id: 'kafka-partitions', title: 'Thêm consumer nhưng chỉ một máy làm việc', topic: 'Distributed', level: 'Middle', load: 110, transferLoad: 160, target: 250,
    description: 'Topic chỉ có một partition. Consumer group có nhiều máy nhưng concurrency vẫn bị giới hạn bởi số partition.', lessonIds: ['kafka', 'stream-processing', 'table-partitioning'],
    resources: [node('broker', 'Kafka partition', 1, 16), node('consumer', 'Xử lý sự kiện', 8, 4)], scalable: 'consumer',
    options: [option('fix', '4 partition theo entity key', 62, { broker: { lanes: 4, ms: 12 } }, 'Nhiều partition xử lý song song, giữ thứ tự trong mỗi entity.', 'Không còn thứ tự toàn topic; tăng partition có thể thay đổi ánh xạ key.'), option('alternative', 'Batch trên partition hiện tại', 50, { broker: { ms: 4 } }, 'Giảm overhead mỗi message mà giữ thứ tự partition.', 'Có thêm thời gian gom batch; batch lỗi cần retry và checkpoint cẩn thận.')],
    takeaway: 'Khả năng song song còn phụ thuộc cách chia dữ liệu, không chỉ số consumer.',
  },
  {
    id: 'replica-reads', title: 'Dashboard đọc làm primary database quá tải', topic: 'Database', level: 'Middle', load: 95, transferLoad: 140, target: 240,
    description: 'Báo cáo đọc dùng chung primary với giao dịch. Dashboard cho phép số liệu trễ tối đa 5 giây.', lessonIds: ['replication', 'cqrs-event-sourcing', 'cdc'],
    resources: [node('app', 'Dashboard API', 8, 4), node('primary', 'Primary database', 4, 65), node('replica', 'Read model', 4, 0)], scalable: 'app',
    options: [option('fix', 'Chuyển đọc sang replica', 66, { primary: { ms: 0 }, replica: { ms: 18 } }, 'Giảm tải primary và dành tài nguyên cho giao dịch.', 'Có replication lag; không dùng tùy tiện cho read-after-write hoặc số dư.'), option('alternative', 'Read model cập nhật qua CDC', 78, { primary: { ms: 0 }, replica: { ms: 6 } }, 'Dữ liệu đã tổng hợp sẵn nên đọc rất nhanh.', 'Thêm pipeline CDC, schema riêng, khả năng replay và giám sát độ trễ.')],
    takeaway: 'Tách tải đọc cần đi cùng yêu cầu về độ mới và tính nhất quán.',
  },
  {
    id: 'hot-shard', title: 'Một shard nóng trong khi các shard khác rảnh', topic: 'Distributed', level: 'Senior', load: 90, transferLoad: 130, target: 230,
    description: 'Phân vùng theo tenant khiến một khách hàng lớn dồn hầu hết request vào một shard.', lessonIds: ['sharding', 'consistent-hashing', 'multi-tenant-saas'],
    resources: [node('router', 'Định tuyến tenant', 8, 3), node('shard', 'Shard nóng', 2, 55)], scalable: 'router',
    options: [option('fix', 'Chia tenant lớn theo bucket', 70, { shard: { lanes: 8, ms: 35 } }, 'Trải lưu lượng tenant lớn ra nhiều bucket.', 'Truy vấn toàn tenant phải fan-out; cần kế hoạch migrate và routing metadata.'), option('alternative', 'Index + tách workload nặng', 56, { shard: { ms: 10 } }, 'Giảm công việc mỗi request trước khi reshard.', 'Không loại bỏ giới hạn tăng trưởng dài hạn của một shard.')],
    takeaway: 'Cân bằng số key không bảo đảm cân bằng lưu lượng.',
  },
  {
    id: 'autoscaling-bottleneck', title: 'Scale API nhưng database vẫn nghẽn', topic: 'Infrastructure', level: 'Middle', load: 120, transferLoad: 170, target: 230,
    description: 'HPA tăng pod dựa trên CPU. Mọi pod cùng truy cập database; tăng pod không tăng năng lực database.', lessonIds: ['k8s-ingress-hpa', 'load-balancing', 'stateless-scaling'],
    resources: [node('app', 'API pods', 4, 8), node('db', 'Database chung', 4, 55)], scalable: 'app',
    options: [option('fix', 'Giảm query + pool có giới hạn', 56, { db: { ms: 10 } }, 'Giảm công việc DB thay vì nhân thêm client.', 'Cần thay đổi truy vấn và đo pool wait; CPU không phản ánh hết tải downstream.'), option('alternative', 'Cache dữ liệu đọc được phép cũ', 64, { db: { chance: 0.15 } }, 'Hấp thụ phần lớn request đọc ở cache.', 'Thêm invalidation và giới hạn độ cũ; không phù hợp mọi endpoint.')],
    takeaway: 'Autoscaling chỉ giúp khi tăng đúng tài nguyên đang giới hạn hệ thống.',
  },
  {
    id: 'http-waterfall', title: 'Nhiều lời gọi nhỏ tạo một request rất chậm', topic: 'Networking', level: 'Junior', load: 35, transferLoad: 55, target: 230,
    description: 'Backend for Frontend gọi sáu API nhỏ nối tiếp để dựng một trang. Mỗi lượt đều có chi phí network và xử lý.', lessonIds: ['http-versions', 'api-gateway', 'grpc'],
    resources: [node('app', 'BFF', 8, 4), node('network', 'Lượt gọi downstream', 12, 45, { repeat: 6 })], scalable: 'app',
    options: [option('fix', 'Batch API theo nhu cầu trang', 58, { network: { repeat: 1, ms: 65 } }, 'Giảm số round trip và overhead lặp.', 'Tăng coupling giữa BFF và downstream; payload batch có thể lớn.'), option('alternative', 'Cache các phần ít thay đổi', 54, { network: { repeat: 2, ms: 45 } }, 'Chỉ gọi trực tiếp những phần cần dữ liệu mới.', 'Phải phân loại dữ liệu và quản lý invalidation; có thể trả nội dung cũ.')],
    takeaway: 'Tối ưu tổng số round trip thường có tác động lớn hơn tối ưu vài ms trong từng handler.',
  },
  {
    id: 'tls-keepalive', title: 'Mỗi request lại mở TCP và bắt tay TLS', topic: 'Networking', level: 'Junior', load: 100, transferLoad: 150, target: 200,
    description: 'HTTP client không tái sử dụng connection. Mỗi request tốn socket, handshake và thêm round trip trước khi gọi API.', lessonIds: ['tcp-handshake', 'tls-handshake', 'connection-pool', 'http-versions'],
    resources: [node('connect', 'TCP + TLS', 4, 60), node('api', 'Downstream API', 12, 20)], scalable: 'api',
    options: [option('fix', 'Keep-alive + connection pool', 50, { connect: { ms: 3 } }, 'Tái sử dụng connection và giảm handshake.', 'Cần giới hạn pool, idle timeout, xử lý stale connection và thay đổi DNS.'), option('alternative', 'HTTP/2 với multiplexing', 66, { connect: { lanes: 8, ms: 2 }, api: { ms: 16 } }, 'Nhiều stream trên connection, giảm socket overhead.', 'Cần hỗ trợ hai đầu; một TCP connection vẫn chịu head-of-line ở tầng transport.')],
    takeaway: 'Vòng đời connection là một phần của hiệu năng HTTP client.',
  },
  {
    id: 'response-compression', title: 'Payload lớn làm nghẽn đường truyền', topic: 'Networking', level: 'Junior', load: 60, transferLoad: 85, target: 220,
    description: 'API trả JSON dung lượng lớn. Đường truyền bão hòa trong khi CPU còn dư.', lessonIds: ['serialization', 'http-basics', 'capacity-estimation'],
    resources: [node('cpu', 'Serialize / CPU', 4, 8), node('network', 'Đường truyền', 4, 110)], scalable: 'cpu',
    options: [option('fix', 'Gzip mức vừa phải', 54, { cpu: { ms: 24 }, network: { ms: 24 } }, 'Giảm byte truyền bằng một phần CPU còn dư.', 'Tốn CPU nén; payload nhỏ hoặc đã nén có thể không có lợi.'), option('alternative', 'Chỉ trả trường cần thiết', 44, { cpu: { ms: 6 }, network: { ms: 30 } }, 'Giảm công việc serialize và truyền dữ liệu.', 'Cần thiết kế response theo client; client khác có thể cần API hoặc field selection riêng.')],
    takeaway: 'Nén chuyển chi phí từ network sang CPU; giảm payload có thể giảm cả hai.',
  },
  {
    id: 'memory-leak', title: 'API chậm dần sau vài giây chạy tải', topic: 'Runtime', level: 'Middle', load: 90, transferLoad: 130, target: 230,
    description: 'Map lưu request đã xử lý không bao giờ được xóa. Khi heap lớn, thời gian GC tăng và request bắt đầu xếp hàng.', lessonIds: ['memory-leak', 'garbage-collection', 'oom-incident', 'lru-cache'],
    resources: [node('app', 'Ứng dụng / GC', 4, 8, { afterMs: 3000, lateMs: 80 })], scalable: 'app',
    options: [option('fix', 'Cache có giới hạn + cleanup', 50, { app: { ms: 10, lateMs: 10 } }, 'Giới hạn dữ liệu giữ lại để GC không tăng mãi.', 'Có cache eviction; cần đo hit rate và chọn TTL / dung lượng.'), option('alternative', 'Không giữ dữ liệu request', 44, { app: { ms: 14, lateMs: 14 } }, 'Loại bỏ tham chiếu sống quá lâu.', 'Có thể phải tính lại hoặc đọc lại dữ liệu; cần tìm đúng nơi giữ reference.')],
    takeaway: 'Tăng heap không sửa nguyên nhân dữ liệu được giữ vô hạn.',
  },
  {
    id: 'top-k-ranking', title: 'Muốn top 10 mà lại sort toàn bộ dữ liệu', topic: 'Algorithms', level: 'Junior', load: 65, transferLoad: 95, target: 200,
    description: 'API leaderboard tải mọi bản ghi rồi sort để lấy 10 phần tử. CPU ứng dụng trở thành nút thắt.', lessonIds: ['heap-topk', 'big-o', 'leaderboard', 'redis-data-structures'],
    resources: [node('db', 'Đọc dữ liệu', 8, 6), node('cpu', 'Sắp xếp', 2, 65)], scalable: 'db',
    options: [option('fix', 'Min-heap kích thước K', 48, { cpu: { ms: 12 } }, 'Giữ K phần tử thay vì sort toàn bộ tập.', 'Vẫn phải đọc toàn bộ đầu vào; cần xử lý tie và cập nhật liên tục.'), option('alternative', 'Sorted set cập nhật khi ghi', 68, { db: { ms: 3 }, cpu: { ms: 3 } }, 'Chuyển công việc sang lúc cập nhật; đọc top K rất nhanh.', 'Tốn bộ nhớ và công việc ghi; cần đồng bộ nguồn dữ liệu và xử lý lệch bảng xếp hạng.')],
    takeaway: 'Chọn thuật toán theo kết quả cần lấy, không theo thói quen sort mọi thứ.',
  },
  {
    id: 'bulk-import', title: 'Import CSV bằng một transaction mỗi dòng', topic: 'Data processing', level: 'Middle', load: 50, transferLoad: 75, target: 300,
    description: 'Mỗi job import 20 dòng. Ứng dụng gửi từng INSERT và commit riêng, gây quá nhiều round trip và fsync.', lessonIds: ['bulk-import', 'wal-recovery', 'transactions-acid', 'backpressure'],
    resources: [node('parse', 'Đọc / parse CSV', 4, 6), node('db', 'INSERT + commit', 8, 18, { repeat: 20 })], scalable: 'parse',
    options: [option('fix', 'Batch insert trong transaction', 54, { db: { repeat: 1, ms: 45 } }, 'Gộp overhead network và commit trên nhiều dòng.', 'Transaction lớn giữ khóa lâu; cần chọn batch size và resume sau lỗi.'), option('alternative', 'Bulk load vào staging', 72, { parse: { ms: 12 }, db: { repeat: 1, ms: 20 } }, 'Đường nạp chuyên dụng giảm chi phí mỗi dòng.', 'Cần validate staging, đối soát và bước chuyển dữ liệu vào bảng chính.')],
    takeaway: 'Batch tốt phải có giới hạn và chiến lược phục hồi, không chỉ gom càng lớn càng tốt.',
  },
];

export const extraChallenges = EXTRA_SCENARIOS.map((s) => ({ ...s, minutes: s.level === 'Junior' ? 12 : 15, budget: 85,
  defaults: { strategy: 'baseline', replicas: '1' },
  controls: [
    { key: 'strategy', label: 'Phương án xử lý', hint: 'Đọc thay đổi luồng xử lý và trade-off trước khi chọn.', options: [{ value: 'baseline', label: 'Giữ cách xử lý ban đầu' }, ...s.options.map((o) => ({ value: o.id, label: o.label }))] },
    { key: 'replicas', label: 'Số máy tầng đầu vào', hint: 'Tăng máy tầng đầu vào không tự tăng năng lực tài nguyên dùng chung.', options: [{ value: '1', label: '1 máy' }, { value: '2', label: '2 máy' }, { value: '4', label: '4 máy' }] },
  ],
  hints: [s.description, s.options[0].benefit, s.options[0].tradeoff],
}));

export function scenarioSpec(c, config) {
  const s = EXTRA_SCENARIOS.find((s) => s.id === c.id);
  if (s) {
    const selected = s.options.find((o) => o.id === config.strategy);
    const n = Number(config.replicas);
    return { resources: s.resources.map((r) => ({ ...r, ...selected?.changes[r.id], lanes: (selected?.changes[r.id]?.lanes ?? r.lanes) * (r.id === s.scalable ? n : 1) })),
      cost: (selected?.cost ?? 40) + (n - 1) * 15,
      benefit: selected?.benefit ?? 'Giữ nguyên hiện trạng để quan sát nguyên nhân gây chậm.',
      tradeoff: selected?.tradeoff ?? (n > 1 ? 'Tăng chi phí máy đầu vào; tài nguyên dùng chung vẫn giữ nguyên.' : 'Chưa có biện pháp giảm công việc hoặc tăng năng lực ở nút thắt.') };
  }
  if (c.id === 'n-plus-one') {
    const q = config.query === 'batch' ? 2 : 21;
    return { resources: [node('app', 'Ứng dụng', 4 * Number(config.replicas), 3), node('db', 'Database', 8, config.index === 'on' ? 3 : 10, { repeat: q })],
      cost: 30 + 15 * Number(config.replicas) + (config.index === 'on' ? 8 : 0),
      benefit: `${q} query / request. ${config.index === 'on' ? 'Index giảm công việc của mỗi query.' : 'Mỗi query vẫn phải tra cứu theo cách ban đầu.'}`,
      tradeoff: config.query === 'batch' ? 'Query batch trả nhiều dòng; cần tránh nhân bản bản ghi khi JOIN. Index tốn thêm dung lượng và chi phí ghi.' : 'Nhiều query lặp làm DB nhận tải lớn; thêm máy API không giảm số query.' };
  }
  if (c.id === 'pool-saturation') {
    const total = Number(config.pool) * Number(config.replicas);
    const hold = config.query === 'fast' ? 35 : 80;
    return { resources: [node('app', 'Ứng dụng', 8 * Number(config.replicas), 3), node('db', 'Pool / Database', Math.min(total, 12), hold * Math.max(1, total / 12) ** 2)],
      cost: 30 + 18 * Number(config.replicas) + total * 1.5 + (config.query === 'fast' ? 5 : 0),
      benefit: `Pool tổng ${total}; mỗi request giữ connection ${hold} ms trước khi tính tranh chấp.`,
      tradeoff: total > 12 ? 'Vượt 12 connection hữu ích làm tăng tranh chấp trong mô hình; nhiều connection có thể giảm throughput.' : 'Pool nhỏ giới hạn concurrency; giảm thời gian giữ connection cần kiểm tra lại ranh giới transaction.' };
  }
  if (c.id === 'cache-stampede') {
    const coalesced = config.coalesce === 'on';
    const jitter = config.ttl === 'jitter';
    return { resources: [node('cache', 'Cache / phối hợp', 16, coalesced ? (jitter ? 4 : 12) : 2), node('db', 'Dựng lại từ DB', 16 * Number(config.replicas), 100,
      { chance: coalesced ? (jitter ? 0.008 : 0.03) : (jitter ? 0.45 : 1) })],
      cost: 25 + Number(config.replicas) * 20 + (coalesced ? 5 : 0) + (jitter ? 3 : 0),
      benefit: coalesced ? 'Single-flight gộp lượt dựng trùng; các request khác chờ cùng kết quả.' : 'Mỗi cache miss tự đi DB để dựng lại dữ liệu.',
      tradeoff: coalesced ? 'Cần timeout cho leader và xử lý leader lỗi; phối hợp trên nhiều máy cần cơ chế dùng chung. Jitter chỉ rải thời điểm hết hạn giữa các key.' : 'Tăng máy DB có chi phí và chưa loại bỏ công việc dựng cache trùng.' };
  }
  const raw = Number(config.workers) * (config.batch === 'on' ? 55 : 22);
  return { burst: true, resources: [node('worker', 'Worker email', Number(config.workers), config.batch === 'on' ? 1000 / 55 : 1000 / 22),
    node('provider', 'Nhà cung cấp', 1, config.limiter === 'on' ? 1000 / 190 : 5, { maxQueue: config.limiter === 'on' ? 10000 : 2 })],
    cost: 20 + Number(config.workers) * 12 + (config.batch === 'on' ? 8 : 0) + (config.limiter === 'on' ? 4 : 0),
    benefit: `Worker có năng lực ${raw} email/s; downstream nhận tối đa 200 email/s.`,
    tradeoff: config.limiter === 'on' ? 'Rate limit giữ khoảng dự phòng dưới quota; job phải chờ khi có burst, cần queue bền vững.' : 'Thiếu giới hạn toàn cụm có thể tạo request bị từ chối và retry làm tăng tải.' };
}

const legacyApproaches = {
  'n-plus-one': [
    ['Gom query + index', { query: 'batch', index: 'on', replicas: '1' }, 'Giảm lượt đi DB và chi phí tra cứu.', 'Thêm index tốn dung lượng và làm ghi đắt hơn.'],
    ['Chỉ gom query', { query: 'batch', index: 'off', replicas: '1' }, 'Sửa nguồn công việc trùng với ít thay đổi schema.', 'Query batch có thể còn chậm khi dữ liệu tăng.'],
    ['Chỉ thêm máy API', { query: 'n1', index: 'off', replicas: '4' }, 'Tăng năng lực tầng ứng dụng.', 'Tốn thêm máy nhưng số query gửi vào DB vẫn giữ nguyên.'],
  ],
  'pool-saturation': [
    ['Transaction ngắn + pool vừa đủ', { pool: '8', query: 'fast', replicas: '1' }, 'Giải phóng connection nhanh và tránh tranh chấp DB.', 'Cần xem lại phần công việc có thể đưa ra ngoài transaction.'],
    ['Tăng pool lên 12', { pool: '12', query: 'slow', replicas: '1' }, 'Giảm hàng chờ của pool nhỏ ở mức tải vừa.', 'Ít dự phòng khi tải tăng; query vẫn giữ connection lâu.'],
    ['Tăng pool và máy tối đa', { pool: '24', query: 'slow', replicas: '2' }, 'Cho nhiều request truy cập DB đồng thời.', 'Vượt khả năng DB, tăng tranh chấp và ngân sách.'],
  ],
  'cache-stampede': [
    ['Single-flight + TTL jitter', { coalesce: 'on', ttl: 'jitter', replicas: '1' }, 'Gộp công việc trùng và rải thời điểm hết hạn.', 'Thêm phối hợp, timeout và phục hồi khi leader lỗi.'],
    ['Chỉ single-flight', { coalesce: 'on', ttl: 'same', replicas: '1' }, 'Bảo vệ DB khi nhiều request cùng cần một key.', 'Nhiều key hết hạn cùng lúc vẫn tạo đợt chờ lớn.'],
    ['Chỉ tăng máy DB', { coalesce: 'off', ttl: 'same', replicas: '4' }, 'Tăng năng lực xử lý cache miss.', 'Đắt hơn và vẫn thực hiện nhiều lượt dựng trùng.'],
  ],
  'queue-backlog': [
    ['Batch + 4 worker + rate limit', { workers: '4', batch: 'on', limiter: 'on' }, 'Tăng năng suất, giữ tốc độ dưới quota downstream.', 'Tốn thêm worker; cần batch retry và hàng đợi bền vững.'],
    ['Batch + 4 worker', { workers: '4', batch: 'on', limiter: 'off' }, 'Tăng tốc độ thực hiện job.', 'Có thể vượt quota, gây từ chối và retry.'],
    ['Chỉ tăng lên 8 worker', { workers: '8', batch: 'off', limiter: 'off' }, 'Tăng song song mà không đổi cách gửi.', 'Chi phí cao; tăng tiếp sẽ gặp quota nhà cung cấp.'],
  ],
};
export function approachesFor(c) {
  if (legacyApproaches[c.id]) return legacyApproaches[c.id].map(([label, config, benefit, tradeoff]) => ({ label, config, benefit, tradeoff }));
  const s = EXTRA_SCENARIOS.find((s) => s.id === c.id);
  return [...s.options.map((o) => ({ label: o.label, config: { strategy: o.id, replicas: '1' }, benefit: o.benefit, tradeoff: o.tradeoff })),
    { label: 'Chỉ tăng máy đầu vào', config: { strategy: 'baseline', replicas: '4' }, benefit: 'Tăng năng lực một tầng mà không đổi luồng xử lý.', tradeoff: 'Ngân sách tăng; tầng dùng chung có thể vẫn nghẽn.' }];
}
