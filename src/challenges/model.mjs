import { extraChallenges, scenarioSpec } from './scenarios.mjs';
import { runSimulation } from './playback.mjs';
export { approachesFor } from './scenarios.mjs';
// Shared deterministic teaching model. These are steady-load estimates, not production benchmarks.
const select = (key, label, options, hint) => ({ key, label, options: options.map(([value, text]) => ({ value, label: text })), hint });
const ORIGINAL_CHALLENGES = [
  {
    id: 'n-plus-one', title: 'API danh sách đơn hàng chậm', topic: 'Database', level: 'Junior', minutes: 12,
    description: 'GET /orders trả 20 đơn hàng. CPU ứng dụng còn rảnh nhưng database nhận rất nhiều truy vấn nhỏ.',
    lessonIds: ['n-plus-one', 'indexing'], load: 60, transferLoad: 90, budget: 75, target: 250,
    defaults: { query: 'n1', index: 'off', replicas: '1' },
    controls: [
      select('query', 'Cách lấy dữ liệu', [['n1', 'Một query phụ / đơn hàng'], ['batch', 'Gom query bằng IN']], 'Giữ nguyên dữ liệu và số đơn hàng trả về.'),
      select('index', 'Index trên order_id', [['off', 'Chưa có'], ['on', 'Có index']], 'Index tăng tốc tra cứu; cần tính cả chi phí duy trì.'),
      select('replicas', 'Số máy ứng dụng', [['1', '1 máy'], ['2', '2 máy'], ['4', '4 máy']], 'Thêm máy ứng dụng có làm giảm số query / request?'),
    ],
    hints: ['So sánh số request HTTP và số query database mỗi giây.', '20 query phụ lặp lại cho cùng một request là dấu hiệu N+1.', 'Gom truy vấn giảm số lượt đi DB; index giải quyết chi phí tra cứu còn lại.'],
    takeaway: 'Tối ưu số lần truy cập dữ liệu trước khi tăng máy. Gom query và index giải quyết hai chi phí khác nhau.',
  },
  {
    id: 'pool-saturation', title: 'Thêm connection mà API vẫn lỗi', topic: 'Concurrency', level: 'Middle', minutes: 15,
    description: 'API thanh toán chờ connection. Đội vận hành định tăng pool lên tối đa, trong khi DB chỉ xử lý hiệu quả khoảng 12 query đồng thời.',
    lessonIds: ['connection-pool', 'backpressure'], load: 140, transferLoad: 180, budget: 80, target: 250,
    defaults: { pool: '4', query: 'slow', replicas: '1' },
    controls: [
      select('pool', 'Connection / máy', [['4', '4'], ['8', '8'], ['12', '12'], ['24', '24']], 'Tổng connection = pool × số máy; DB dùng chung.'),
      select('query', 'Thời gian giữ connection', [['slow', '80 ms / request'], ['fast', '35 ms / request']], 'Đưa xử lý ngoài DB ra khỏi transaction, giữ nguyên tính đúng.'),
      select('replicas', 'Số máy ứng dụng', [['1', '1 máy'], ['2', '2 máy']], 'Các máy cùng truy cập một database.'),
    ],
    hints: ['Kiểm tra thời gian giữ connection và tổng pool của tất cả máy.', 'Pool quá nhỏ tạo hàng chờ; quá lớn làm query tranh tài nguyên DB.', 'Giảm thời gian giữ connection, rồi chọn pool vừa đủ ở mức tải này.'],
    takeaway: 'Pool là giới hạn đồng thời, không phải năng lực xử lý. Giảm thời gian giữ connection và tránh tổng pool vượt năng lực DB.',
  },
  {
    id: 'cache-stampede', title: 'Cache hết hạn, database quá tải', topic: 'Caching', level: 'Middle', minutes: 15,
    description: 'Trang sản phẩm bình thường rất nhanh. Khi một hot key hết TTL, nhiều request cùng truy cập database để dựng lại cache.',
    lessonIds: ['cache-stampede', 'cache-aside'], load: 500, transferLoad: 750, budget: 75, target: 250,
    defaults: { coalesce: 'off', ttl: 'same', replicas: '1' },
    controls: [
      select('coalesce', 'Gộp request dựng cache', [['off', 'Mỗi request tự dựng'], ['on', 'Single-flight theo key']], 'Một request dựng cache, các request còn lại chờ cùng kết quả.'),
      select('ttl', 'Thời điểm hết hạn', [['same', 'Các key hết hạn đồng loạt'], ['jitter', 'TTL có jitter']], 'Jitter rải thời điểm hết hạn của nhiều key; không tự gộp request của một hot key.'),
      select('replicas', 'Số máy database', [['1', '1 máy'], ['2', '2 máy'], ['4', '4 máy']], 'Mỗi máy có chi phí và giới hạn query riêng.'),
    ],
    hints: ['Đọc số lượt dựng lại cache và tải DB đúng lúc TTL hết hạn.', 'TTL jitter giúp nhiều key; một hot key vẫn có thể bị nhiều request dựng đồng thời.', 'Gộp request theo key xử lý nguồn tải trùng lặp. Kiểm tra thêm độ trễ của đợt hết hạn đồng loạt.'],
    takeaway: 'Single-flight chặn công việc trùng lặp trên cùng key; TTL jitter rải tải giữa các key. Hai cơ chế bổ sung cho nhau.',
  },
  {
    id: 'queue-backlog', title: 'Hàng đợi email càng chạy càng dài', topic: 'Queues', level: 'Middle', minutes: 15,
    description: 'Worker gửi email đang tụt lại. Nhà cung cấp nhận tối đa 200 email/s; gửi vượt giới hạn tạo retry và làm backlog tăng thêm.',
    lessonIds: ['message-queue', 'backpressure', 'retry-backoff'], load: 120, transferLoad: 170, budget: 90, target: 400,
    defaults: { workers: '2', batch: 'off', limiter: 'off' },
    controls: [
      select('workers', 'Số worker', [['2', '2 worker'], ['4', '4 worker'], ['8', '8 worker']], 'Nhiều worker tốn thêm ngân sách và có thể vượt quota downstream.'),
      select('batch', 'Cách gửi', [['off', 'Gửi từng email'], ['on', 'Gửi batch']], 'Giữ nguyên email cần gửi; batch giảm chi phí mỗi email.'),
      select('limiter', 'Giới hạn tốc độ toàn cụm', [['off', 'Không giới hạn'], ['on', 'Tối đa 190 email/s']], 'Giữ khoảng dự phòng dưới quota 200 email/s của nhà cung cấp.'),
    ],
    hints: ['So sánh tốc độ nhận job, năng lực worker và quota nhà cung cấp.', 'Thêm worker có thể đổi nút thắt từ worker sang downstream rồi tạo retry.', 'Batch tăng năng suất mỗi worker; rate limit toàn cụm giữ tải dưới quota.'],
    takeaway: 'Throughput bị giới hạn bởi công đoạn chậm nhất. Tăng worker cần đi cùng tối ưu mỗi job và bảo vệ downstream.',
  },
];

export const CHALLENGES = [...ORIGINAL_CHALLENGES, ...extraChallenges];
export const challengeById = (id) => CHALLENGES.find((c) => c.id === id);

export function validConfig(challenge, config) {
  return config !== null && typeof config === 'object' && !Array.isArray(config)
    && Object.keys(config).length === challenge.controls.length
    && challenge.controls.every((c) => c.options.some((o) => o.value === config[c.key]));
}

export function simulate(challenge, config, variant = 'base') {
  if (!['base', 'transfer'].includes(variant) || !validConfig(challenge, config)) throw new Error('Invalid experiment');
  const load = variant === 'transfer' ? challenge.transferLoad : challenge.load;
  const spec = scenarioSpec(challenge, config);
  const r = runSimulation(spec, load);
  const checks = [
    { label: 'p95 ≤ ' + challenge.target + ' ms', ok: r.p95 <= challenge.target },
    { label: 'Lỗi ≤ 1%', ok: r.errors <= 1 },
    { label: 'Chi phí ≤ ' + challenge.budget + ' điểm', ok: spec.cost <= challenge.budget },
    { label: 'Còn ít nhất 10% năng lực dự phòng', ok: r.stages.every((s) => s.utilization <= .9) },
  ];
  return { ...r, load, cost: spec.cost, detail: [spec.benefit, spec.tradeoff], checks,
    passed: checks.every((c) => c.ok), tradeoff: spec.tradeoff, benefit: spec.benefit,
    assumptions: spec.resources.map(({ id, label, lanes, ms, repeat, chance, afterMs, lateMs, heavyEvery, heavyMs, retry, maxQueue }) => ({ id, label, lanes, ms, repeat, chance, afterMs, lateMs, heavyEvery, heavyMs, retry, maxQueue })) };
}
