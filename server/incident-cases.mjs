// Investigation answer keys and unopened evidence stay on the server.
import { challengeById, approachesFor, simulate } from '../src/challenges/model.mjs';

const choices = (correct, a, b, c) => [
  { id: 'a', label: a }, { id: 'b', label: b }, { id: 'c', label: c },
].map((x) => ({ ...x, correct: x.id === correct }));
export const INCIDENT_CASES = [
  {
    id: 'orders-timeout', title: 'Danh sách đơn hàng liên tục timeout', topic: 'Database', level: 'Cơ bản', minutes: 20, challengeId: 'n-plus-one',
    system: 'Trang quản lý đơn hàng trả 20 đơn kèm tên khách hàng. Nhân viên CSKH không mở được danh sách vào giờ cao điểm.',
    alert: '09:42 · GET /orders vi phạm SLO; mở thêm máy API chưa khôi phục được dịch vụ.',
    invariant: 'Vẫn trả đủ 20 đơn và đúng khách hàng; không bỏ dữ liệu để làm request nhanh giả tạo.',
    causes: choices('b', 'Thiếu CPU tại API', 'Một request tạo quá nhiều lượt truy vấn database', 'Lỗi phân giải DNS'), relevant: ['metrics', 'trace', 'query'],
    evidence: {
      logs: ['Log ứng dụng', '09:42:01 GET /orders 504 deadline=2000ms\n09:42:02 GET /health 200 duration=3ms\n09:42:02 db.acquire waited=184ms\n09:42:03 GET /orders 504 deadline=2000ms'],
      trace: ['Trace một request', 'GET /orders\n ├─ SELECT orders LIMIT 20          ×1\n ├─ SELECT customer WHERE id=?     ×20\n └─ serialize response             3ms\n21 DB spans cho một request; các query customer chạy nối tiếp.'],
      query: ['Code & truy vấn', 'orders = SELECT * FROM orders LIMIT 20\nfor order in orders:\n  order.customer = SELECT * FROM customers WHERE id = ?\n\nEndpoint phải trả đủ customer cho từng đơn; không cần truy vấn riêng từng khách.'],
      config: ['Thay đổi gần đây', '09:20 deploy: thêm trường customer.name vào response /orders\n09:35 tăng số máy API: 1 → 4\nKhông thay đổi giới hạn xử lý của database.'],
    },
    safety: choices('c', 'Bỏ trường customer để giảm query', 'Đọc ngẫu nhiên một customer rồi dùng chung cho 20 đơn', 'Gom customer_id, ánh xạ đúng khách hàng và giữ đủ 20 đơn'),
    conclusion: 'Nguồn công việc dư thừa là N+1: 21 lượt DB cho mỗi request. Gom truy vấn loại công việc trùng; index phù hợp giảm tiếp chi phí tra cứu. Thêm API không thay đổi số query/request.',
  },
  {
    id: 'unresponsive-api', title: 'API nhẹ cũng chậm khi có báo cáo', topic: 'Runtime', level: 'Cơ bản', minutes: 20, challengeId: 'event-loop-blocking',
    system: 'Một backend Node.js phục vụ API và xuất báo cáo. Người dùng phản ánh health check cũng bị treo trong lúc xuất báo cáo.',
    alert: '10:15 · Độ trễ tăng đồng loạt ở /report và /health; database vẫn trả lời nhanh.',
    invariant: 'Kết quả báo cáo giữ nguyên; API nhẹ không bị chặn và hàng đợi công việc không tăng vô hạn.',
    causes: choices('a', 'Tính toán CPU đồng bộ đang giữ event loop', 'Mọi query database đều bị full scan', 'Thiếu worker email'), relevant: ['metrics', 'trace', 'query'],
    evidence: {
      logs: ['Log theo thời gian', '10:15:00 start GET /report\n10:15:00 health timer scheduled\n10:15:00 heavyCalculation finished after 65ms\n10:15:00 health timer fired late\nCác timer bị trễ trong lúc callback tính toán chạy.'],
      trace: ['CPU profile', 'Phần lớn mẫu CPU nằm trong heavyCalculation()\nDatabase span < 2ms\nWorker CPU: chưa nhận công việc\nEvent loop lag tăng theo số request /report.'],
      query: ['Code handler', 'app.get("/report", async (req, res) => {\n  const result = heavyCalculation(data); // 65ms CPU\n  res.json(result);\n});\n\nTừ khóa async không tự chuyển heavyCalculation sang worker.'],
      config: ['Cấu hình runtime', 'Một event loop trong tiến trình\nCó thể dùng worker pool 4 vị trí\nHiện toàn bộ tính toán báo cáo vẫn chạy trong handler.'],
    },
    safety: choices('b', 'Tạo một worker mới cho mỗi request, không giới hạn', 'Dùng worker pool và hàng đợi có giới hạn, giữ đúng kết quả', 'Bỏ nửa dữ liệu trong báo cáo'),
    conclusion: 'Tính toán CPU đồng bộ giữ event loop, khiến cả API nhẹ và timer chậm. Worker pool tách công việc CPU; vẫn cần giới hạn concurrency, queue và cancellation.',
  },
  {
    id: 'late-emails', title: 'Email giao dịch đến muộn từng đợt', topic: 'Queue', level: 'Trung cấp', minutes: 25, challengeId: 'queue-backlog',
    system: 'Email xác nhận đơn hàng đi qua worker và nhà cung cấp có quota 200 email/s. Đơn được tạo theo các đợt ngắn.',
    alert: '11:08 · Tuổi job chờ tăng; người dùng liên tục bấm gửi lại email.',
    invariant: 'Không mất email, không ACK trước khi gửi thành công; retry không gửi trùng cùng thông điệp.',
    causes: choices('c', 'Database đọc sai email người dùng', 'Không có đủ partition Kafka', 'Worker tiêu thụ chậm hơn tốc độ nhận và cần kiểm soát burst'), relevant: ['metrics', 'trace', 'config'],
    evidence: {
      logs: ['Log worker', '11:08:01 enqueue burst=12 jobs\n11:08:01 worker-1 send elapsed=45ms\n11:08:01 worker-2 send elapsed=46ms\n11:08:02 oldest_job_age increasing\nACK chỉ xuất hiện sau khi provider xác nhận.'],
      trace: ['Phân bố lưu lượng', 'Đầu vào trung bình: 120 email/s, đến theo burst 100ms\n2 worker × 22 email/s ≈ 44 email/s\nProvider cho phép tối đa 200 email/s\nTrung bình dưới quota không bảo đảm burst không bị từ chối.'],
      query: ['Code gửi email', 'job = queue.take()\nprovider.send(job.email)\nack(job)\n\nChưa gom batch; mỗi worker giữ một job tới khi provider trả lời.'],
      config: ['Cấu hình worker & quota', 'workers=2\nbatch=off\ncluster_rate_limit=off\nprovider_quota=200/s\nProvider chỉ cho phép hàng chờ rất ngắn trong mô hình.'],
    },
    safety: choices('a', 'Giới hạn toàn cụm, ACK sau thành công và deduplicate theo message_id', 'ACK ngay khi lấy job', 'Retry mọi job bằng message_id mới'),
    conclusion: 'Worker ban đầu xử lý khoảng 44 email/s trong khi nhận 120/s. Batch và thêm worker cải thiện năng lực; rate limit toàn cụm giữ burst trong giới hạn provider. Cần xử lý ACK và chống gửi trùng.',
  },
  {
    id: 'dashboard-outage', title: 'Dashboard timeout và downstream quá tải', topic: 'Reliability', level: 'Trung cấp', minutes: 25, challengeId: 'retry-storm',
    system: 'Dashboard đọc thống kê từ một dịch vụ phụ thuộc. Sản phẩm cho phép hiển thị snapshot cũ tối đa 60 giây.',
    alert: '13:30 · Downstream chậm kéo theo lượng gọi tăng dù số người dùng không đổi.',
    invariant: 'Snapshot không quá 60 giây; thao tác có side effect phải có idempotency trước khi retry.',
    causes: choices('b', 'Thiếu máy API đầu vào', 'Retry nhân công việc đúng lúc downstream đã bão hòa', 'Kết nối TLS không xác minh chứng chỉ'), relevant: ['metrics', 'trace', 'config'],
    evidence: {
      logs: ['Log request & retry', '13:30:01 req=92 attempt=1 timeout\n13:30:01 req=92 attempt=2 timeout\n13:30:02 req=92 attempt=3 timeout\nKhông có delay hoặc retry budget giữa các lượt.'],
      trace: ['Trace qua dịch vụ', '55 request/s từ người dùng\nMỗi request sinh 3 lượt tới statistics-service\nOffered load: 165 lượt/s\n4 vị trí × 70ms/lượt ≈ 57 lượt/s\nAPI nội bộ chỉ mất 3ms/request.'],
      query: ['Code gọi downstream', 'for attempt in [1,2,3]:\n  response = stats.get()\n  if timeout: continue\n\nKhông có circuit breaker, backoff hoặc deadline tổng.'],
      config: ['Chính sách sản phẩm', 'Dashboard được phép dùng snapshot có tuổi ≤ 60s\nSnapshot đã có timestamp\nKhông được dùng cùng fallback này cho xác nhận thanh toán.'],
    },
    safety: choices('c', 'Dùng snapshot ở mọi endpoint, kể cả chuyển tiền', 'Trả snapshot bất kể tuổi dữ liệu', 'Kiểm tra tuổi snapshot, giới hạn retry và báo rõ chế độ suy giảm'),
    conclusion: '55 request/s bị nhân thành 165 lượt/s tới downstream chỉ xử lý khoảng 57 lượt/s. Circuit breaker và fallback hợp lệ giảm offered load; retry cần budget, backoff và deadline tổng.',
  },
  {
    id: 'idle-consumers', title: 'Consumer tăng thêm nhưng lag vẫn tăng', topic: 'Distributed', level: 'Trung cấp', minutes: 25, challengeId: 'kafka-partitions',
    system: 'Một consumer group xử lý sự kiện theo entity. Nhóm vận hành vừa tăng số instance để giảm lag.',
    alert: '14:05 · Lag tăng đều; đa số consumer không nhận được công việc.',
    invariant: 'Giữ thứ tự theo entity; checkpoint và sink không áp dụng trùng khi rebalance hoặc replay.',
    causes: choices('a', 'Số partition giới hạn mức song song của group', 'CPU trên tất cả consumer đều đầy', 'Health check bị tính toán báo cáo chặn'), relevant: ['metrics', 'trace', 'config'],
    evidence: {
      logs: ['Log phân công consumer', 'consumer-1 assigned=[events-0]\nconsumer-2 assigned=[]\nconsumer-3 assigned=[]\n... consumer-8 assigned=[]\nRebalance hoàn tất; không có lỗi kết nối broker.'],
      trace: ['Thông lượng theo partition', 'events-0: 110 message/s đi vào\nXử lý một message: 16ms\nMột partition được một consumer của group xử lý tại một thời điểm\nNăng lực hiện tại ≈ 62.5 message/s.'],
      query: ['Quy tắc xử lý sự kiện', 'key=entity_id\nYêu cầu: các sự kiện của cùng entity phải đúng thứ tự\nKhông yêu cầu thứ tự toàn topic\nSink có unique event_id để chống áp dụng trùng.'],
      config: ['Metadata topic & group', 'topic=events\npartitions=1\nconsumer_instances=8\nreplication_factor không quyết định số consumer hoạt động song song.'],
    },
    safety: choices('b', 'Chia ngẫu nhiên sự kiện của cùng entity lên mọi partition', 'Giữ key theo entity, có kế hoạch đổi partition và chống trùng tại sink', 'Commit offset trước khi xử lý để giảm lag'),
    conclusion: 'Một partition chỉ được giao cho một consumer trong group. Tăng partition theo entity hoặc batch đúng cách có thể cải thiện năng lực; phải kiểm soát thay đổi ánh xạ key, ordering và replay.',
  },
  {
    id: 'scaling-without-recovery', title: 'Tăng pod nhưng dịch vụ chưa hồi phục', topic: 'Infrastructure', level: 'Nâng cao', minutes: 30, challengeId: 'autoscaling-bottleneck',
    system: 'API chạy trên Kubernetes, các pod dùng chung database. HPA đã tăng pod nhưng khách hàng vẫn gặp timeout.',
    alert: '15:22 · HPA scale-out thành công; p95 và tỷ lệ lỗi chưa giảm.',
    invariant: 'Không cache dữ liệu cần nhất quán mạnh; tổng pool từ tất cả pod phải nằm trong ngân sách DB.',
    causes: choices('c', 'HPA chưa tạo được pod', 'Mọi request đều bị TLS handshake chặn', 'Tài nguyên database dùng chung vẫn là giới hạn'), relevant: ['metrics', 'trace', 'config'],
    evidence: {
      logs: ['Sự kiện triển khai', '15:18 HPA desired replicas updated\n15:19 new pods Ready\n15:20 requests distributed across pods\n15:22 database wait increasing\nKhông có pod Pending hoặc CrashLoopBackOff.'],
      trace: ['Trace đường xử lý', 'API work: 8ms/request, 4 vị trí\nDatabase work: 55ms/request, 4 vị trí dùng chung\nTraffic: 120 request/s\nThời gian chờ nằm trước công đoạn database.'],
      query: ['Công việc của query', 'Mỗi request lặp lại phần dữ liệu có thể gom truy vấn\nCác pod mới không thay đổi lượng công việc DB/request\nMột phần dữ liệu đọc được phép cũ, phần giao dịch không được.'],
      config: ['Topology & connection budget', 'new_pods → same_database\nHPA chỉ thay đổi số pod API\nDatabase không được tăng năng lực cùng lúc\nMỗi pod có pool riêng; tổng pool cần một ngân sách chung.'],
    },
    safety: choices('a', 'Giảm công việc DB, giới hạn tổng pool và tách rõ dữ liệu được stale', 'Tăng pool vô hạn trên mọi pod', 'Cache cả kết quả xác nhận số dư'),
    conclusion: 'API có năng lực khoảng 500 request/s nhưng DB khoảng 73 request/s. Scale-out API không thay đổi giới hạn chung. Giảm query và quản lý pool giải quyết nguồn công việc; cache chỉ áp dụng đúng ngữ nghĩa.',
  },
  {
    id: 'periodic-product-outage', title: 'Trang sản phẩm chậm theo từng đợt', topic: 'Cache', level: 'Nâng cao', minutes: 30, challengeId: 'cache-stampede',
    system: 'Trang sản phẩm dùng cache-aside. Lưu lượng người dùng tương đối đều nhưng database thường xuyên xuất hiện đợt tăng tải.',
    alert: '16:00 · Nhiều request chờ dữ liệu cùng lúc; dịch vụ lại nhanh sau khi cache được dựng xong.',
    invariant: 'Không trả cache chưa hoàn chỉnh; request chờ phải có timeout và đường phục hồi khi tiến trình dựng lỗi.',
    causes: choices('b', 'Traffic người dùng tăng gấp hàng chục lần', 'Nhiều request cùng dựng lại dữ liệu khi cache hết hạn', 'Kafka không đủ consumer'), relevant: ['metrics', 'trace', 'config'],
    evidence: {
      logs: ['Log cache miss', '16:00:00 key=product:42 MISS req=101\n16:00:00 key=product:42 MISS req=102\n16:00:00 key=product:42 MISS req=103\nMỗi request tự chạy expensive_query rồi SET cùng key.'],
      trace: ['Trace cửa sổ miss', '500 request/s trong cửa sổ cache miss\nMỗi request tự dựng dữ liệu từ DB, 100ms/lượt\nDatabase có 16 vị trí xử lý\nNhiều span trùng key và cùng nội dung query.'],
      query: ['Code cache-aside', 'value = cache.get(key)\nif value == null:\n  value = db.expensive_query(key)\n  cache.set(key, value, ttl)\n\nChưa có cơ chế gộp lượt dựng cho cùng key.'],
      config: ['TTL & phối hợp refresh', 'ttl=300s cho nhiều key\nTTL jitter: tắt\nSingle-flight: tắt\nNhiều request của cùng key có thể miss trong cùng thời điểm.'],
    },
    safety: choices('c', 'Giữ khóa mãi nếu leader dựng cache bị lỗi', 'Trả object đang được dựng dở', 'Gộp theo key, có timeout và phục hồi khi lượt dựng thất bại'),
    conclusion: 'Công việc dựng lại bị nhân theo số request cùng miss. Single-flight gộp công việc trên một key; TTL jitter rải thời điểm hết hạn của nhiều key. Hai cơ chế giải quyết hai phạm vi khác nhau.',
  },
  {
    id: 'customer-search', title: 'Tra cứu khách hàng chậm dần theo dữ liệu', topic: 'Database', level: 'Cơ bản', minutes: 20, challengeId: 'slow-query',
    system: 'Nhân viên CSKH tìm một tài khoản theo email. Cùng một chức năng nhưng thời gian chờ tăng khi bảng users lớn hơn.',
    alert: '09:10 · Tìm một người dùng gây đọc nhiều dòng; tải API chưa cao.',
    invariant: 'Giữ đúng ngữ nghĩa so sánh email, quy tắc unique và kết quả trả về.',
    causes: choices('a', 'Query thiếu access path phù hợp với cột lọc', 'Chỉ cần tăng số máy API', 'Email bị gửi chậm từ worker'), relevant: ['metrics', 'query', 'trace'],
    evidence: {
      logs: ['Slow query log', 'SELECT id,name,email FROM users WHERE email=$1\nquery_duration=90ms\nrows_returned=1\nrows_examined tăng theo kích thước bảng'],
      trace: ['Trace request tra cứu', 'API logic: 4ms\nDatabase work: 90ms\nChỉ trả một dòng nhưng đọc nhiều trang dữ liệu\nKhông có vòng lặp gọi DB nhiều lần trong cùng request.'],
      query: ['EXPLAIN truy vấn', 'Seq Scan on users\n  Filter: email = $1\n  Rows Removed by Filter: rất lớn\n\nKhông có index dùng được trên predicate email hiện tại.'],
      config: ['Schema & yêu cầu', 'Lookup theo email\nChỉ cần id,name,email\nDatabase: 4 vị trí xử lý\nCần cân nhắc chi phí ghi và dung lượng khi thêm index.'],
    },
    safety: choices('b', 'Đổi so sánh email sang gần đúng để query nhanh hơn', 'Giữ nguyên ngữ nghĩa so sánh và kiểm tra chi phí ghi của index', 'Chỉ trả người đầu tiên bất kể email'),
    conclusion: 'Query trả một dòng nhưng scan nhiều dữ liệu vì không có access path phù hợp. Index cột lọc hoặc covering index có thể giảm công việc đọc; đổi lại là dung lượng và chi phí ghi.',
  },
].sort((a, b) => ['Cơ bản', 'Trung cấp', 'Nâng cao'].indexOf(a.level) - ['Cơ bản', 'Trung cấp', 'Nâng cao'].indexOf(b.level));

export const incidentCase = (id) => INCIDENT_CASES.find((c) => c.id === id);
const neutral = ({ correct, ...x }) => x;
export const publicCase = (c) => {
  const model = challengeById(c.challengeId);
  return { id: c.id, title: c.title, topic: c.topic, level: c.level, minutes: c.minutes, system: c.system, alert: c.alert, invariant: c.invariant,
    target: { load: model.load, p95: model.target, budget: model.budget, errors: 1, headroom: 10 } };
};
export const caseTools = (c) => [
  { id: 'metrics', title: 'Metrics & tải hệ thống', kind: 'metrics', minutes: 1 },
  ...Object.entries(c.evidence).map(([id, [title]]) => ({ id, title, kind: id === 'query' ? 'code' : id, minutes: id === 'trace' ? 3 : 2 })),
  { id: 'replay', title: 'Tái hiện luồng request', kind: 'simulation', minutes: 2 },
];
export function probeResult(c, id, baseline) {
  if (id === 'metrics') {
    const r = baseline ?? simulate(challengeById(c.challengeId), challengeById(c.challengeId).defaults);
    return { title: 'Metrics trong cửa sổ sự cố', text: `Đầu vào: ${r.load}/s\np95: ${r.p95} ms\nLỗi / timeout: ${r.errors}%\n\n${r.stages.map((s) => `${s.label}: áp lực công việc ${Math.round(s.utilization * 100)}%`).join('\n')}\n\n100% là ngưỡng năng lực công đoạn trong mô hình; đây không phải số đo CPU.`, metrics: [{ label: 'p95', value: `${r.p95} ms` }, { label: 'Lỗi / timeout', value: `${r.errors}%` }, { label: 'Tải vào', value: `${r.load}/s` }] };
  }
  if (id === 'replay') return { title: 'Mô phỏng đường đi request', text: 'Theo dõi công việc đang xử lý và hàng chờ. Dừng/tua để chọn bằng chứng cho chẩn đoán.' };
  const [title, text] = c.evidence[id]; return { title, text };
}
export const causeOptions = (c) => c.causes.map(neutral);
export const safetyOptions = (c) => c.safety.map(neutral);
export const fixOptions = (c) => approachesFor(challengeById(c.challengeId)).map((a, i) => ({ id: String(i), label: a.label, benefit: a.benefit, tradeoff: a.tradeoff }));
