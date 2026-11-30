/**
 * Cấu trúc khoá học: Khoá (section) → Chương (module) → Bài (lesson).
 * Chương của Networking lấy theo 8 giai đoạn trong stages.ts; các khoá khác khai báo danh sách id bài.
 */
import type { Lesson, Level, Section } from '../engine/types';
import { LEVEL_RANK } from '../engine/types';
import { LESSONS } from './index';
import { NET_STAGES } from './stages';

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
    id: 'api',
    order: 3,
    title: 'API & bảo mật',
    tagline: 'Thiết kế API đúng chuẩn và an toàn',
    description: 'Thiết kế REST, xác thực bằng session/JWT/OAuth2, chống SQL injection/XSS/CSRF, rate limiting và idempotency.',
  },
  {
    id: 'infra',
    order: 5,
    title: 'Hạ tầng & DevOps',
    tagline: 'Docker, Kubernetes, CI/CD, monitoring, message broker',
    description: 'Đóng gói bằng Docker, chạy trên Kubernetes, deploy bằng CI/CD, quan sát bằng Prometheus/Grafana và tracing, truyền message bằng RabbitMQ và Kafka.',
  },
  {
    id: 'scale',
    order: 6,
    title: 'Mở rộng & độ tin cậy',
    tagline: 'Hệ thống chịu tải lớn và không sập dây chuyền',
    description: 'Cache với Redis và CDN, scale ngang, retry/backoff, circuit breaker, saga và graceful shutdown.',
  },
  {
    id: 'design',
    order: 8,
    title: 'System design',
    tagline: 'Ghép mọi thứ thành một hệ thống thật',
    description: 'Thiết kế từ yêu cầu tới kiến trúc: URL shortener, news feed, hệ thống thông báo.',
  },
  {
    id: 'net',
    order: 1,
    title: 'Networking cho Backend Developer',
    tagline: 'Từ hai máy tính nối với nhau tới hệ thống realtime',
    description:
      'Lộ trình 8 giai đoạn: nền tảng mạng, hạ tầng, mô hình phân tầng, TCP/UDP, lập trình socket, network I/O, giao thức ứng dụng và các kỹ thuật cho hệ thống realtime thực tế.',
  },
  {
    id: 'os',
    order: 2,
    title: 'Hệ điều hành',
    tagline: 'Code của bạn chạy trên OS như thế nào',
    description: 'System call, tiến trình, lập lịch CPU, thread và đồng bộ, bộ nhớ ảo, file system.',
  },
  {
    id: 'capstone',
    order: 9,
    title: 'Tổng hợp & bài toán thực chiến',
    tagline: 'Ghép mọi kiến thức lại',
    description: 'Theo một request đi hết hành trình qua OS và mạng, hai người dùng kết nối với nhau, và các bài toán hay gặp khi đi làm: flash sale, đặt vé, mã giảm giá, ví điện tử, bảng xếp hạng, ghép trận, đếm like, OTP, job định kỳ.',
  },
  {
    id: 'db',
    order: 4,
    title: 'Database',
    tagline: 'Từ câu SQL tới dữ liệu trên đĩa',
    description: 'JOIN, GROUP BY, index, B+ tree, LSM tree, MVCC, mức cô lập và khôi phục sau sự cố.',
  },
  {
    id: 'dist',
    order: 7,
    title: 'Hệ phân tán',
    tagline: 'Khi một máy là không đủ',
    description: 'Message queue, cache, outbox, two-phase commit, Raft và consistent hashing.',
  },
  {
    id: 'arch',
    order: 10,
    title: 'Kiến trúc máy tính',
    tagline: 'Phần cứng thực sự chạy code thế nào',
    description: 'Nhị phân, số âm, số thực, cổng logic, chu trình lệnh, pipeline, dự đoán rẽ nhánh và cache.',
  },
];

const GROUPS: Partial<Record<Section, { title: string; ids: string[] }[]>> = {
  capstone: [
    { title: 'Một request đi khắp hệ thống', ids: ['request-journey'] },
    { title: 'Người dùng kết nối với nhau', ids: ['chat-realtime'] },
    { title: 'Bài toán Junior: dữ liệu đúng khi đồng thời', ids: ['voucher-redeem', 'ticket-booking', 'wallet-transfer', 'otp-login'] },
    { title: 'Bài toán Middle: chịu tải', ids: ['flash-sale', 'cache-stampede', 'like-counter', 'leaderboard', 'deep-pagination', 'data-export'] },
    { title: 'Bài toán Middle: tác vụ nền & sự cố', ids: ['scheduled-jobs', 'image-pipeline', 'matchmaking', 'order-checkout', 'slow-api-incident'] },
    { title: 'Bài toán Senior: quy mô lớn', ids: ['ticket-surge', 'ride-dispatch', 'live-comments', 'ad-click-aggregation', 'distributed-scheduler', 'multi-region-failover'] },
  ],
  os: [
    { title: 'Tiến trình & CPU', ids: ['syscall', 'fork-exec-signals', 'process-scheduling', 'mlfq'] },
    { title: 'Concurrency trong server', ids: ['threads-sync', 'thread-pool', 'producer-consumer', 'cas-lockfree'] },
    { title: 'Bộ nhớ & lưu trữ', ids: ['virtual-memory', 'page-replacement', 'memory-leak', 'garbage-collection', 'file-system', 'zero-copy'] },
  ],
  arch: [
    { title: 'Biểu diễn dữ liệu', ids: ['binary-numbers', 'twos-complement', 'ieee754'] },
    { title: 'Bên trong CPU', ids: ['logic-gates', 'instruction-cycle', 'cpu-pipeline', 'branch-prediction', 'cache-hierarchy'] },
  ],
  db: [
    { title: 'Truy vấn SQL', ids: ['sql-joins', 'group-by', 'window-functions'] },
    { title: 'Bên trong database', ids: ['join-algorithms', 'indexing', 'btree', 'lsm-tree'] },
    { title: 'Transaction & phục hồi', ids: ['isolation-levels', 'mvcc', 'write-skew', 'db-deadlock', 'wal-recovery'] },
    { title: 'Database trong ứng dụng thật', ids: ['query-planner', 'connection-pool', 'n-plus-one', 'zero-downtime-migration', 'replication', 'sharding'] },
    { title: 'NoSQL & tìm kiếm', ids: ['nosql-modeling', 'full-text-search'] },
  ],
  dist: [
    { title: 'Giao tiếp giữa các service', ids: ['message-queue', 'cache-aside', 'transactional-outbox'] },
    { title: 'Đồng thuận & dữ liệu phân tán', ids: ['cap-consistency', 'two-phase-commit', 'raft', 'distributed-lock', 'consistent-hashing'] },
    { title: 'Đồng bộ dữ liệu & thời gian', ids: ['cdc', 'clocks-ordering', 'gossip'] },
  ],
  api: [
    { title: 'Thiết kế API', ids: ['rest-api-design', 'idempotency-key', 'rate-limiting', 'webhooks', 'file-upload'] },
    { title: 'Kiểu API khác', ids: ['graphql', 'api-gateway'] },
    { title: 'Xác thực & bảo mật', ids: ['auth-session-jwt', 'oauth2-oidc', 'password-hashing', 'web-security'] },
  ],
  scale: [
    { title: 'Cache & mở rộng', ids: ['redis-cache', 'write-strategies', 'cdn', 'stateless-scaling', 'load-leveling'] },
    { title: 'Kiến trúc dữ liệu', ids: ['cqrs-event-sourcing'] },
    { title: 'Độ tin cậy', ids: ['retry-backoff', 'circuit-breaker', 'saga', 'graceful-shutdown'] },
  ],
  infra: [
    { title: 'Web server', ids: ['nginx'] },
    { title: 'Docker', ids: ['docker-image', 'docker-container', 'docker-compose', 'container-networking'] },
    { title: 'Kubernetes', ids: ['k8s-architecture', 'k8s-deployment', 'k8s-ingress-hpa', 'k8s-config-helm', 'service-mesh'] },
    { title: 'CI/CD & hạ tầng dạng code', ids: ['cicd-deploy', 'terraform'] },
    { title: 'Quan sát hệ thống', ids: ['prometheus-grafana', 'logging-tracing', 'slo-alerting', 'profiling'] },
    { title: 'Message broker', ids: ['rabbitmq', 'kafka'] },
  ],
  design: [
    { title: 'Case study cơ bản', ids: ['url-shortener', 'rate-limiter-design', 'notification-system', 'search-autocomplete'] },
    { title: 'Case study nâng cao', ids: ['news-feed', 'payment-system', 'file-storage', 'proximity-service'] },
  ],
};

export const courseOf = (sec: Section) => COURSES.find((c) => c.id === sec)!;

export function modulesOf(sec: Section): Module[] {
  const all = LESSONS.filter((l) => l.section === sec);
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
