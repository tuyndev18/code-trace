/**
 * Cấu trúc khoá học: Khoá (section) → Chương (module) → Bài (lesson).
 * Chương của Networking lấy theo 8 giai đoạn trong stages.ts; các khoá khác khai báo danh sách id bài.
 */
import type { Lesson, Level, Section } from '../engine/types';
import { LEVEL_RANK } from '../engine/types';
import { LESSONS } from './index';
import { NET_STAGES } from './stages';
import { APPLIED_CASES, APPLIED_GROUPS } from './applied';

export interface Course {
  id: Section;
  title: string;
  tagline: string;
  description: string;
  /** Thứ tự gợi ý trong lộ trình chung. */
  order: number;
}

export interface Module {
  key: string;
  title: string;
  goal?: string;
  lessons: Lesson[];
}

export const COURSES: Course[] = [
  {
    id: 'applied',
    order: 15,
    title: 'Thực chiến Middle & Senior',
    tagline: '100 tình huống: chẩn đoán, thay đổi, kiểm chứng',
    description: '50 bài Middle và 50 bài Senior về dữ liệu, API và tích hợp, vận hành hạ tầng, kiến trúc phân tán. Mỗi ca có bằng chứng, phương án đánh đổi, code hoặc cấu hình, mô hình thử tải và tình huống lỗi.',
  },
  {
    id: 'api',
    order: 6,
    title: 'API & bảo mật',
    tagline: 'Thiết kế API đúng chuẩn và an toàn',
    description: 'Thiết kế REST và versioning, xác thực bằng session/JWT/OAuth2, phân quyền và lỗi IDOR, cookie & CORS, mật mã cơ bản, chống SQL injection/XSS/CSRF, rate limiting và idempotency.',
  },
  {
    id: 'infra',
    order: 8,
    title: 'Hạ tầng & DevOps',
    tagline: 'Docker, Kubernetes, CI/CD, monitoring, message broker',
    description: 'Đóng gói và bảo mật container, chạy và gỡ lỗi trên Kubernetes, deploy bằng CI/CD và GitOps, quan sát bằng Prometheus/Grafana, tracing và pipeline log, truyền message bằng RabbitMQ và Kafka, vận hành Linux bằng systemd, chẩn đoán server chậm, sự cố đầy ổ đĩa và postmortem.',
  },
  {
    id: 'scale',
    order: 9,
    title: 'Mở rộng & độ tin cậy',
    tagline: 'Hệ thống chịu tải lớn và không sập dây chuyền',
    description: 'Redis và tác vụ nền, Redis Cluster (hash slot, reshard, failover, hot key), cache nhiều tầng và CDN, scale ngang, load test và tail latency, retry/backoff, circuit breaker, saga và graceful shutdown.',
  },
  {
    id: 'design',
    order: 12,
    title: 'System design',
    tagline: 'Ghép mọi thứ thành một hệ thống thật',
    description: 'Ước lượng tải rồi đi từ yêu cầu tới kiến trúc: URL shortener, news feed, hệ thống thông báo, thanh toán, lưu trữ file, tìm tài xế gần nhất, video streaming, web crawler, hệ thống metrics.',
  },
  {
    id: 'runtime',
    order: 3,
    title: 'Runtime & ngôn ngữ lập trình',
    tagline: 'Code của bạn được dịch và chạy thế nào',
    description: 'Biên dịch, thông dịch và JIT, call stack, async/await, serialization, goroutine và bộ lập lịch M:N, memory model và happens-before, xử lý lỗi, huỷ và deadline lan truyền, regex và ReDoS.',
  },
  {
    id: 'dsa',
    order: 4,
    title: 'Cấu trúc dữ liệu & giải thuật',
    tagline: 'Cấu trúc dữ liệu nằm sau mọi hệ thống backend',
    description: 'Big-O, hash table, heap và top-K, LRU cache, skip list, Bloom filter và HyperLogLog, tìm kiếm nhị phân, sắp xếp topo và Merkle tree: những cấu trúc nằm bên trong Redis, database, Git và pipeline.',
  },
  {
    id: 'eng',
    order: 5,
    title: 'Kỹ thuật phần mềm',
    tagline: 'Viết code để cả đội cùng sửa được',
    description: 'Git, unit test và integration test, phân tầng controller–service–repository, dependency injection, feature flag, tách monolith thành service, cấu hình và secret, contract testing, refactor code cũ an toàn.',
  },
  {
    id: 'bigdata',
    order: 11,
    title: 'Dữ liệu lớn & phân tích',
    tagline: 'Khi dữ liệu không còn vừa một máy',
    description: 'OLTP vs OLAP và column store, xử lý lô MapReduce và data skew, stream processing với window và watermark, pipeline ETL tăng dần, data lake Parquet, phân tích cohort và funnel bằng SQL.',
  },
  {
    id: 'net',
    order: 1,
    title: 'Networking cho Backend Developer',
    tagline: 'Từ hai máy tính nối với nhau tới hệ thống realtime',
    description:
      'Lộ trình 8 giai đoạn: nền tảng mạng, hạ tầng và mạng trên cloud, mô hình phân tầng và chẩn đoán sự cố, TCP/UDP, lập trình socket, network I/O, giao thức ứng dụng và reverse proxy, các kỹ thuật cho hệ thống realtime thực tế.',
  },
  {
    id: 'os',
    order: 2,
    title: 'Hệ điều hành',
    tagline: 'Code của bạn chạy trên OS như thế nào',
    description: 'Shell và quyền file, system call, tiến trình, lập lịch CPU, thread và đồng bộ, bộ nhớ ảo, file system.',
  },
  {
    id: 'capstone',
    order: 13,
    title: 'Tổng hợp & bài toán thực chiến',
    tagline: 'Ghép mọi kiến thức lại',
    description: 'Theo một request đi hết hành trình qua OS và mạng, và các bài toán hay gặp khi đi làm: flash sale, đặt vé, ví điện tử, quên mật khẩu, đối soát thanh toán, import dữ liệu lớn, sự cố OOM và retry storm, SaaS nhiều tenant, soạn thảo cộng tác, di chuyển dữ liệu không downtime.',
  },
  {
    id: 'db',
    order: 7,
    title: 'Database',
    tagline: 'Từ câu SQL tới dữ liệu trên đĩa',
    description: 'Thiết kế schema, transaction & ACID, JOIN, GROUP BY, index, B+ tree, LSM tree, MVCC, mức cô lập, khoá lạc quan, partition, backup và khôi phục sau sự cố.',
  },
  {
    id: 'dist',
    order: 10,
    title: 'Hệ phân tán',
    tagline: 'Khi một máy là không đủ',
    description: 'Message queue, outbox, two-phase commit, Raft, quorum, sinh ID phân tán, đồng hồ logic và consistent hashing.',
  },
  {
    id: 'arch',
    order: 14,
    title: 'Kiến trúc máy tính',
    tagline: 'Phần cứng thực sự chạy code thế nào',
    description: 'Nhị phân, số âm, số thực, ký tự Unicode/UTF-8, cổng logic, chu trình lệnh, pipeline, dự đoán rẽ nhánh và cache, thứ tự byte, căn lề bộ nhớ và false sharing.',
  },
];

const GROUPS: Partial<Record<Section, { title: string; ids: string[] }[]>> = {
  capstone: [
    { title: 'Một request đi khắp hệ thống', ids: ['request-journey'] },
    { title: 'Người dùng kết nối với nhau', ids: ['chat-realtime'] },
    { title: 'Bài toán Junior: dữ liệu đúng khi đồng thời', ids: ['voucher-redeem', 'ticket-booking', 'wallet-transfer', 'otp-login', 'password-reset'] },
    { title: 'Bài toán Middle: chịu tải', ids: ['flash-sale', 'cache-stampede', 'like-counter', 'leaderboard', 'deep-pagination', 'data-export'] },
    { title: 'Bài toán Middle: tác vụ nền & sự cố', ids: ['scheduled-jobs', 'image-pipeline', 'matchmaking', 'order-checkout', 'slow-api-incident'] },
    { title: 'Bài toán Middle: tích hợp, dữ liệu & sự cố', ids: ['search-sync', 'payment-reconciliation', 'bulk-import', 'oom-incident'] },
    { title: 'Bài toán Senior: quy mô lớn', ids: ['ticket-surge', 'ride-dispatch', 'live-comments', 'ad-click-aggregation', 'distributed-scheduler', 'multi-region-failover'] },
    { title: 'Bài toán Senior: vận hành & tiến hoá hệ thống', ids: ['retry-storm', 'multi-tenant-saas', 'collab-editing', 'live-data-migration'] },
  ],
  os: [
    { title: 'Dòng lệnh Linux', ids: ['linux-shell'] },
    { title: 'Tiến trình & CPU', ids: ['syscall', 'fork-exec-signals', 'process-scheduling', 'mlfq'] },
    { title: 'Concurrency trong server', ids: ['threads-sync', 'thread-pool', 'producer-consumer', 'cas-lockfree'] },
    { title: 'Bộ nhớ & lưu trữ', ids: ['virtual-memory', 'page-replacement', 'memory-leak', 'garbage-collection', 'file-system', 'zero-copy'] },
  ],
  arch: [
    { title: 'Biểu diễn dữ liệu', ids: ['binary-numbers', 'twos-complement', 'ieee754', 'text-encoding'] },
    { title: 'Bên trong CPU', ids: ['logic-gates', 'instruction-cycle', 'cpu-pipeline', 'branch-prediction', 'cache-hierarchy'] },
    { title: 'Phần cứng trong code backend', ids: ['endianness', 'struct-alignment', 'false-sharing'] },
  ],
  db: [
    { title: 'Thiết kế bảng & transaction', ids: ['schema-design', 'transactions-acid'] },
    { title: 'Truy vấn SQL', ids: ['sql-joins', 'group-by', 'window-functions'] },
    { title: 'Bên trong database', ids: ['join-algorithms', 'indexing', 'btree', 'lsm-tree'] },
    { title: 'Transaction & phục hồi', ids: ['isolation-levels', 'optimistic-locking', 'mvcc', 'write-skew', 'db-deadlock', 'wal-recovery', 'backup-pitr'] },
    { title: 'Database trong ứng dụng thật', ids: ['timestamps-timezone', 'query-planner', 'connection-pool', 'n-plus-one', 'zero-downtime-migration', 'table-partitioning', 'replication', 'sharding'] },
    { title: 'NoSQL & tìm kiếm', ids: ['nosql-modeling', 'full-text-search'] },
  ],
  dist: [
    { title: 'Giao tiếp giữa các service', ids: ['message-queue', 'cache-aside', 'transactional-outbox'] },
    { title: 'Đồng thuận & dữ liệu phân tán', ids: ['cap-consistency', 'two-phase-commit', 'raft', 'quorum-replication', 'distributed-lock', 'consistent-hashing'] },
    { title: 'Đồng bộ dữ liệu & thời gian', ids: ['id-generation', 'cdc', 'clocks-ordering', 'gossip'] },
  ],
  api: [
    { title: 'Thiết kế API', ids: ['rest-api-design', 'api-versioning', 'idempotency-key', 'rate-limiting', 'webhooks', 'file-upload'] },
    { title: 'Kiểu API khác', ids: ['graphql', 'api-gateway'] },
    { title: 'Xác thực & bảo mật', ids: ['crypto-basics', 'auth-session-jwt', 'authorization-rbac', 'cors-cookies', 'oauth2-oidc', 'password-hashing', 'web-security'] },
  ],
  scale: [
    { title: 'Redis & tác vụ nền', ids: ['redis-data-structures', 'job-queue-db'] },
    { title: 'Cache & mở rộng', ids: ['redis-cache', 'write-strategies', 'cdn', 'stateless-scaling', 'load-leveling'] },
    { title: 'Redis Cluster', ids: ['redis-cluster-slots', 'redis-cluster-resharding', 'redis-cluster-failover', 'redis-cluster-hotkey'] },
    { title: 'Kiến trúc dữ liệu', ids: ['cqrs-event-sourcing'] },
    { title: 'Hiệu năng & độ trễ', ids: ['load-testing', 'tail-latency'] },
    { title: 'Độ tin cậy', ids: ['retry-backoff', 'circuit-breaker', 'saga', 'graceful-shutdown'] },
  ],
  runtime: [
    { title: 'Code chạy thế nào', ids: ['compile-interpret', 'call-stack'] },
    { title: 'Bất đồng bộ & dữ liệu', ids: ['async-await', 'serialization'] },
    { title: 'Concurrency nâng cao', ids: ['green-threads', 'memory-model'] },
    { title: 'Runtime trong sự cố thật', ids: ['error-handling', 'cancellation-deadline', 'regex-redos'] },
  ],
  dsa: [
    { title: 'Nền tảng', ids: ['big-o', 'hash-table'] },
    { title: 'Cấu trúc dữ liệu trong backend', ids: ['heap-topk', 'lru-cache'] },
    { title: 'Cấu trúc dữ liệu xác suất & nhiều tầng', ids: ['skip-list', 'bloom-hll'] },
    { title: 'Giải thuật dùng hằng ngày', ids: ['binary-search', 'topo-sort', 'merkle-tree'] },
  ],
  eng: [
    { title: 'Làm việc nhóm với code', ids: ['git-basics'] },
    { title: 'Kiểm thử', ids: ['unit-testing', 'integration-testing'] },
    { title: 'Kiến trúc code & phát hành', ids: ['layered-architecture', 'feature-flags', 'monolith-microservices'] },
    { title: 'Giữ hệ thống dễ sửa', ids: ['config-secrets', 'contract-testing', 'refactoring-legacy'] },
  ],
  bigdata: [
    { title: 'Lưu trữ phân tích', ids: ['olap-columnar'] },
    { title: 'Xử lý lô & luồng', ids: ['batch-mapreduce', 'stream-processing'] },
    { title: 'Pipeline & phân tích hằng ngày', ids: ['etl-incremental', 'parquet-data-lake', 'cohort-retention'] },
  ],
  infra: [
    { title: 'Web server', ids: ['nginx'] },
    { title: 'Docker', ids: ['docker-image', 'docker-container', 'docker-compose', 'container-networking', 'container-security'] },
    { title: 'Kubernetes', ids: ['k8s-architecture', 'k8s-deployment', 'k8s-ingress-hpa', 'k8s-config-helm', 'service-mesh', 'k8s-troubleshooting'] },
    { title: 'CI/CD & hạ tầng dạng code', ids: ['cicd-deploy', 'terraform', 'gitops-argocd'] },
    { title: 'Quan sát hệ thống', ids: ['prometheus-grafana', 'logging-tracing', 'slo-alerting', 'profiling', 'log-pipeline'] },
    { title: 'Message broker', ids: ['rabbitmq', 'kafka'] },
    { title: 'Vận hành Linux & xử lý sự cố', ids: ['systemd-service', 'linux-perf-triage', 'disk-full-incident', 'incident-postmortem'] },
  ],
  design: [
    { title: 'Phương pháp', ids: ['capacity-estimation'] },
    { title: 'Case study cơ bản', ids: ['url-shortener', 'rate-limiter-design', 'notification-system', 'search-autocomplete'] },
    { title: 'Case study nâng cao', ids: ['news-feed', 'payment-system', 'file-storage', 'proximity-service'] },
    { title: 'Case study dữ liệu & media lớn', ids: ['video-streaming', 'web-crawler', 'metrics-tsdb'] },
  ],
};

export const courseOf = (sec: Section) => COURSES.find((c) => c.id === sec)!;

export function modulesOf(sec: Section): Module[] {
  const all = LESSONS.filter((l) => l.section === sec);
  if (sec === 'applied') {
    return (['Middle', 'Senior'] as const).flatMap(level => APPLIED_GROUPS.map(group => {
      const ids = new Set(APPLIED_CASES.filter(c => c.level === level && c.group === group.id).map(c => c.id));
      return { key: `applied-${level}-${group.id}`, title: `${level} · ${group.title}`, goal: group.goal, lessons: all.filter(l => ids.has(l.id)) };
    })).filter(m => m.lessons.length > 0);
  }
  if (sec === 'net') {
    return NET_STAGES.map((st) => ({
      key: `net-${st.n}`,
      title: `${st.n}. ${st.title}`,
      goal: st.goal,
      lessons: all.filter((l) => l.stage === st.n),
    }));
  }
  const groups = GROUPS[sec];
  if (!groups) return [{ key: `${sec}-all`, title: 'Bài học', lessons: all }];
  const used = new Set(groups.flatMap((g) => g.ids));
  const mods: Module[] = groups.map((g, i) => ({
    key: `${sec}-${i}`,
    title: `${i + 1}. ${g.title}`,
    lessons: g.ids.map((id) => all.find((l) => l.id === id)).filter(Boolean) as Lesson[],
  }));
  const rest = all.filter((l) => !used.has(l.id));
  if (rest.length) mods.push({ key: `${sec}-rest`, title: `${mods.length + 1}. Khác`, lessons: rest });
  return mods;
}

/** Thứ tự học tuyến tính trong một khoá (theo chương). */
export function courseLessons(sec: Section): Lesson[] {
  return modulesOf(sec).flatMap((m) => m.lessons);
}

/** Khoảng cấp độ của khoá, tính từ cấp độ các bài trong khoá (vd "Fresher → Middle"). */
export function courseLevelRange(sec: Section): { from: Level; to: Level; label: string } | null {
  const lv = courseLessons(sec)
    .map((l) => l.level)
    .filter((x): x is Level => Boolean(x))
    .sort((a, b) => LEVEL_RANK[a] - LEVEL_RANK[b]);
  if (!lv.length) return null;
  const from = lv[0];
  const to = lv[lv.length - 1];
  return { from, to, label: from === to ? from : `${from} → ${to}` };
}

/** Ước lượng thời gian học (phút). */
const minuteCache = new Map<string, number>();
export function minutesOf(l: Lesson): number {
  if (l.draft) return 0;
  if (!minuteCache.has(l.id)) {
    let m = 10;
    try {
      m = Math.max(5, Math.round(l.build(l.defaults ?? {}).length * 0.35 + 4));
    } catch {
      /* giữ mặc định */
    }
    minuteCache.set(l.id, m);
  }
  return minuteCache.get(l.id)!;
}
