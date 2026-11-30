import type { PracticeItem } from './types';

export const ITEMS_B: PracticeItem[] = [
  /* ================= data: Database cho ứng dụng ================= */
  {
    id: 'data.composite-index-skip-first',
    phase: 'data',
    lesson: 'indexing',
    kind: 'open',
    prompt: 'Index (city, age) có giúp truy vấn WHERE age = 30 không?',
    answer:
      'Về cơ bản là không. B+ tree của index (city, age) sắp theo city trước, hoà thì mới xét age, nên các mục age = 30 nằm rải rác dưới mỗi city và không tìm nhị phân theo age được (quy tắc tiền tố trái nhất). Planner thường chọn Seq Scan, hoặc quét toàn bộ index nếu chỉ cần COUNT(*) vì index nhỏ hơn bảng. Ngoại lệ là skip scan (PostgreSQL 18, MySQL 8.0.13+) khi city có rất ít giá trị khác nhau. Nếu lọc theo age là truy vấn nóng thì tạo index (age) hoặc (age, city), rồi kiểm lại bằng EXPLAIN ANALYZE.',
    points: [
      'Index tổng hợp sắp theo city trước, age sau',
      'Thiếu cột đầu nên không tìm nhị phân theo age được',
      'Planner thường chọn Seq Scan',
      'Ngoại lệ: skip scan khi city có rất ít giá trị',
      'Truy vấn nóng theo age thì tạo index (age) hoặc (age, city)',
    ],
  },
  {
    id: 'data.pool-queueing',
    phase: 'data',
    lesson: 'connection-pool',
    kind: 'open',
    prompt: 'Pool 10 kết nối, 100 request đồng thời mỗi request giữ kết nối 50 ms: chuyện gì xảy ra?',
    answer:
      '10 request đầu lấy được kết nối ngay, 90 request còn lại xếp hàng chờ acquire. Cứ mỗi 50 ms pool giải phóng 10 kết nối, nên cần 10 lượt: request cuối chờ khoảng 450 ms mới bắt đầu query và xong ở khoảng 500 ms. Nếu acquire timeout là 100 ms thì chỉ khoảng 20–30 request thành công, phần còn lại nhận lỗi. Tăng pool lên 100 chưa chắc giúp: DB 8 core phải chạy 100 query tranh CPU, mỗi query chậm đi, điểm nghẽn chỉ dời sang DB. Cách đúng là giảm thời gian giữ kết nối (sửa query chậm, không gọi HTTP trong transaction), giới hạn đồng thời ở tầng trên, và định cỡ pool theo Little\'s law: số kết nối bận = tốc độ request × thời gian giữ.',
    points: [
      '10 request chạy ngay, 90 request xếp hàng chờ kết nối',
      'Khoảng 10 lượt, request cuối chờ ~450 ms',
      'Acquire timeout ngắn thì phần lớn request nhận lỗi',
      'Pool quá lớn dời nghẽn sang CPU của DB',
      "Giảm thời gian giữ kết nối; Little's law để định cỡ",
    ],
  },
  {
    id: 'data.n-plus-one-detect',
    phase: 'data',
    lesson: 'n-plus-one',
    kind: 'open',
    prompt: 'Nhận ra N+1 query từ log thế nào và sửa ra sao?',
    answer:
      'Trong log thấy một câu SELECT lấy danh sách, theo sau là hàng chục, hàng trăm câu giống hệt nhau chỉ khác tham số (WHERE author_id = $1). Mỗi câu dưới 1 ms nên slow query log không bắt được; phải nhìn số query mỗi request, số calls rất cao trong pg_stat_statements, hoặc "cầu thang" span DB nối đuôi trong trace. Tổng latency xấp xỉ (N+1) × RTT và tăng theo dữ liệu, nên dev thì nhanh còn production thì timeout. Sửa bằng JOIN/eager loading cho quan hệ nhiều-1, batch WHERE id IN (...) hoặc = ANY($1) cho quan hệ 1-nhiều, DataLoader với GraphQL. Thêm cảnh báo khi số query mỗi request vượt ngưỡng (vd 20) để bắt sớm.',
    points: [
      'Một query danh sách rồi N query giống nhau khác tham số',
      'Mỗi query nhanh; chậm vì (N+1) lần round-trip',
      'Đo số query mỗi request, calls trong pg_stat_statements',
      'Sửa bằng JOIN/eager loading hoặc batch IN / ANY',
      'Cảnh báo khi số query mỗi request vượt ngưỡng',
    ],
  },
  {
    id: 'data.rc-vs-rr',
    phase: 'data',
    lesson: 'isolation-levels',
    kind: 'open',
    prompt: 'Read Committed và Repeatable Read khác nhau thế nào? Mặc định của Postgres và MySQL là mức nào?',
    answer:
      'Read Committed chụp snapshot cho từng câu lệnh: đọc cùng một hàng hai lần trong một transaction có thể ra hai giá trị (non-repeatable read), chạy lại cùng WHERE có thể thấy hàng mới (phantom). Repeatable Read giữ một snapshot từ câu lệnh đầu tới hết transaction nên đọc lại luôn giống nhau. Ở Postgres, RR là snapshot isolation: ghi vào hàng đã bị transaction khác sửa và commit sẽ nhận lỗi 40001, app phải retry; nhưng nó vẫn không chặn write skew. Mặc định: Postgres là READ COMMITTED, MySQL InnoDB là REPEATABLE READ; ở InnoDB, UPDATE và FOR UPDATE đọc bản mới nhất và không báo 40001, nên lost update kiểu SELECT rồi UPDATE vẫn lọt.',
    points: [
      'RC: snapshot mỗi câu lệnh, có non-repeatable read',
      'RR: một snapshot cho cả transaction',
      'Postgres RR: ghi xung đột nhận lỗi 40001, phải retry',
      'Mặc định: Postgres READ COMMITTED, MySQL InnoDB REPEATABLE READ',
      'RR vẫn không chặn write skew',
    ],
  },
  {
    id: 'data.lost-update-rc',
    phase: 'data',
    lesson: 'isolation-levels',
    kind: 'predict',
    prompt: 'Postgres, READ COMMITTED, balance ban đầu = 100. App đọc số dư, tự cộng rồi ghi lại. Sau khi cả hai commit, balance bằng bao nhiêu?',
    code: `T1: BEGIN; SELECT balance FROM acc WHERE id = 1;   -- 100
T2: BEGIN; SELECT balance FROM acc WHERE id = 1;   -- 100
T1: UPDATE acc SET balance = 130 WHERE id = 1;     -- app tính 100 + 30
T2: UPDATE acc SET balance = 150 WHERE id = 1;     -- app tính 100 + 50, (chờ T1)
T1: COMMIT;
T2: COMMIT;`,
    options: [
      {
        text: '180, vì T2 chờ khoá rồi đọc lại bản mới nhất trước khi ghi',
        why: 'Postgres chỉ kiểm lại điều kiện WHERE trên bản mới nhất; giá trị SET là hằng 150 app đã tính từ số cũ, nên không có gì được cộng lại.',
      },
      {
        correct: true,
        text: '150, mất 30 đồng của T1 mà không có lỗi nào (lost update)',
        why: 'Cả hai tính từ cùng số cũ 100, T2 ghi đè kết quả của T1. Sửa bằng SET balance = balance + 50, hoặc SELECT ... FOR UPDATE.',
      },
      {
        text: 'T2 nhận lỗi 40001 could not serialize access',
        why: 'Lỗi 40001 khi ghi hàng đã bị sửa chỉ có ở REPEATABLE READ/SERIALIZABLE; READ COMMITTED lặng lẽ cho ghi đè.',
      },
      {
        text: 'Deadlock, một trong hai bị huỷ với 40P01',
        why: 'Cả hai chỉ khoá đúng một hàng nên T2 chỉ chờ T1, không có vòng chờ.',
      },
    ],
  },
  {
    id: 'data.function-on-column',
    phase: 'data',
    lesson: 'indexing',
    kind: 'debug',
    prompt: 'Bảng orders có 5 triệu hàng và index trên created_at, nhưng truy vấn báo cáo theo ngày vẫn Seq Scan. Nguyên nhân và cách sửa?',
    code: `CREATE INDEX idx_orders_created ON orders (created_at);

EXPLAIN SELECT * FROM orders WHERE date(created_at) = '2026-11-01';
 Seq Scan on orders  (cost=0.00..215000.00 rows=25000 width=64)
   Filter: (date(created_at) = '2026-11-01'::date)`,
    options: [
      {
        text: 'Thống kê cũ, chạy ANALYZE orders là planner sẽ dùng index',
        why: 'Thống kê mới cũng không giúp: index lưu giá trị created_at, còn điều kiện là trên biểu thức date(created_at), index không khớp được.',
      },
      {
        text: 'Khớp quá nhiều hàng nên Seq Scan rẻ hơn, không cần sửa gì',
        why: 'rows=25000 chỉ là 0,5% bảng (ước lượng mặc định cho biểu thức không có thống kê); lý do thật là index không dùng được với biểu thức này.',
      },
      {
        text: 'Đổi sang hash index cho tra cứu bằng nhanh hơn',
        why: 'Hash index cũng chỉ index giá trị cột gốc, không phải date(created_at), và không hỗ trợ truy vấn khoảng.',
      },
      {
        correct: true,
        text: "Bọc cột trong hàm làm index vô dụng; viết lại thành created_at >= '2026-11-01' AND created_at < '2026-11-02'",
        why: 'Điều kiện khoảng trên cột gốc cho phép Index Scan. Cách khác là tạo index trên biểu thức date(created_at).',
      },
    ],
  },
  {
    id: 'data.index-column-order',
    phase: 'data',
    lesson: 'indexing',
    kind: 'tradeoff',
    prompt: 'Trang "Đơn đã thanh toán của tôi" chạy truy vấn dưới đây hàng nghìn lần mỗi phút. Index nào tốt nhất?',
    code: `SELECT * FROM orders
WHERE user_id = $1 AND status = 'paid'
ORDER BY created_at DESC
LIMIT 20;`,
    options: [
      {
        text: '(created_at, user_id, status)',
        why: 'Cột so khoảng/sắp xếp đứng đầu thì user_id và status không còn giới hạn vùng quét: phải duyệt index theo thời gian và lọc từng mục.',
      },
      {
        text: '(status, user_id)',
        why: 'Thu hẹp đúng tập đơn paid của user nhưng thiếu created_at, nên phải Sort toàn bộ tập đó rồi mới lấy 20.',
      },
      {
        correct: true,
        text: '(user_id, status, created_at)',
        why: 'Hai cột so bằng đứng trước, cột ORDER BY đứng sau: đi thẳng tới vùng (user, paid), đọc ngược 20 mục là dừng, không cần Sort.',
      },
      {
        text: 'Ba index riêng (user_id), (status), (created_at)',
        why: 'Planner chỉ kết hợp được bằng BitmapAnd, mất thứ tự nên vẫn phải Sort, mà mỗi lần ghi phải cập nhật ba index.',
      },
    ],
  },
  {
    id: 'data.promise-all-n-plus-one',
    phase: 'data',
    lesson: 'n-plus-one',
    kind: 'predict',
    prompt: 'Một bạn đổi vòng for tuần tự thành Promise.all như dưới để "sửa N+1". Pool có max = 10. Điều gì xảy ra?',
    code: `const posts = await db.query('SELECT * FROM posts ORDER BY id DESC LIMIT 50');
await Promise.all(posts.rows.map((p) =>
  db.query('SELECT * FROM users WHERE id = $1', [p.author_id])
));`,
    options: [
      {
        correct: true,
        text: 'Latency giảm, nhưng DB vẫn nhận 51 query và 50 query chiếm cả 10 kết nối, request khác phải xếp hàng',
        why: 'Song song chỉ che bớt RTT, không bớt số query; pool bị một request vét sạch. Gom thành một câu WHERE id = ANY($1) mới là sửa N+1.',
      },
      {
        text: 'Hết N+1, driver tự gộp thành một query',
        why: 'pg/mysql driver không gộp câu lệnh; vẫn là 50 query riêng, mỗi câu tốn parse, plan và một round-trip.',
      },
      {
        text: 'Lỗi ngay vì 50 query vượt pool 10 kết nối',
        why: 'Pool không ném lỗi khi đầy mà xếp hàng; chỉ lỗi nếu chờ quá acquire timeout.',
      },
      {
        text: 'Nhanh ngang JOIN vì mọi query chạy cùng lúc',
        why: 'Với 10 kết nối, 50 query vẫn chạy thành 5 lượt nối tiếp, cộng chi phí 50 lần parse/plan; JOIN hoặc batch chỉ cần 1–2 round-trip.',
      },
    ],
  },

  /* ================= docker: Docker & deploy đầu tiên ================= */
  {
    id: 'docker.container-vs-vm',
    phase: 'docker',
    lesson: 'docker-container',
    kind: 'open',
    prompt: 'Container khác máy ảo thế nào? Namespace và cgroup làm gì?',
    answer:
      'Máy ảo chạy kernel riêng trên hypervisor, phải boot hệ điều hành khách, tốn hàng GB RAM và cách ly ở mức phần cứng ảo. Container chỉ là tiến trình bình thường dùng chung kernel của host (uname -r trong container ra kernel host), khởi động trong mili giây. Namespace giới hạn những gì tiến trình nhìn thấy: PID, NET, MNT, UTS, IPC, USER, nên app là PID 1, có interface mạng và cây thư mục riêng. cgroup giới hạn những gì nó được dùng: vượt --cpus thì bị throttle (chậm), vượt -m thì bị OOM kill bằng SIGKILL (exit 137). Vì chung kernel nên cách ly yếu hơn VM: lỗ hổng kernel ảnh hưởng mọi container, môi trường nhiều khách hàng cần thêm gVisor, Kata hoặc Firecracker.',
    points: [
      'VM có kernel riêng; container dùng chung kernel host',
      'Container là tiến trình thường, khởi động nhanh, nhẹ',
      'Namespace giới hạn cái nhìn thấy: PID, NET, MNT...',
      'cgroup giới hạn tài nguyên: CPU bị throttle, vượt RAM bị OOM kill',
      'Cách ly yếu hơn VM vì chung kernel',
    ],
  },
  {
    id: 'docker.layer-cache-order',
    phase: 'docker',
    lesson: 'docker-image',
    kind: 'open',
    prompt: 'Vì sao nên COPY package.json và cài dependency trước khi COPY toàn bộ source?',
    answer:
      'Mỗi lệnh trong Dockerfile tạo một layer; cache key của COPY là layer cha cộng checksum nội dung các file được chép, và trật cache ở một bước thì mọi bước sau trong stage đều chạy lại. Nếu COPY . . trước npm ci, sửa một file .ts cũng đổi checksum nên npm ci chạy lại từ đầu (cỡ một phút). COPY package.json và package-lock.json, chạy npm ci, rồi mới COPY source thì layer node_modules chỉ build lại khi dependency đổi: sửa code chỉ mất vài giây và push vài MB thay vì hàng trăm MB. Kèm .dockerignore loại node_modules, .git, .env, và có thể dùng RUN --mount=type=cache cho cache của npm.',
    points: [
      'Mỗi lệnh tạo layer, cache theo layer cha + nội dung file',
      'Trật cache một bước thì mọi bước sau chạy lại',
      'Thứ tự: COPY manifest → npm ci → COPY source',
      'Sửa code không cài lại dependency, push ít MB',
      '.dockerignore loại node_modules, .git, .env',
    ],
  },
  {
    id: 'docker.compose-service-dns',
    phase: 'docker',
    lesson: 'docker-compose',
    kind: 'open',
    prompt: 'Trong docker-compose, service api gọi database bằng địa chỉ nào? Vì sao không dùng localhost?',
    answer:
      'Gọi bằng tên service và cổng container, ví dụ postgres://app:pw@db:5432/shop. Compose tạo một network riêng (Linux bridge + veth cho mỗi container) và DNS nhúng của Docker ở 127.0.0.11 phân giải tên service ra IP hiện tại của container. localhost trong container api là chính container api (network namespace riêng), ở đó không có Postgres nào lắng nghe. Không dùng IP container vì IP đổi khi container được tạo lại, và không dùng cổng publish (vd 5433 trong "5433:5432") vì đó là cổng trên host. depends_on chỉ chờ container start, nên cần healthcheck với condition: service_healthy và retry kết nối trong code.',
    points: [
      'Dùng tên service và cổng container: db:5432',
      'DNS nhúng 127.0.0.11 phân giải tên service ra IP',
      'localhost là chính container api (network namespace riêng)',
      'Không dùng cổng publish trên host hay IP container',
    ],
  },
  {
    id: 'docker.nginx-reverse-proxy',
    phase: 'docker',
    lesson: 'nginx',
    kind: 'open',
    prompt: 'Nginx reverse proxy làm những việc gì trước app của bạn?',
    answer:
      'Nginx gom những việc app nào cũng cần nhưng không nên tự làm: TLS termination (giữ và gia hạn chứng chỉ, bật HTTP/2), routing theo Host và location (/api/ về app, /static/ phục vụ thẳng từ đĩa bằng sendfile), load balancing giữa nhiều instance và tạm loại instance lỗi. Nó che chắn app: buffering hấp thụ client chậm (slowloris), giới hạn client_max_body_size, rate limit, timeout. Nhờ worker chạy event loop trên epoll, hàng nghìn kết nối rảnh chỉ tốn vài chục MB. Nó thêm X-Forwarded-For, X-Forwarded-Proto để app biết IP và giao thức thật, và nginx -s reload đổi cấu hình không rớt request.',
    points: [
      'TLS termination',
      'Routing theo Host/location, phục vụ file tĩnh',
      'Load balancing, loại instance lỗi',
      'Che chắn: buffering client chậm, giới hạn body, rate limit',
      'Chuyển IP thật qua X-Forwarded-For',
    ],
  },
  {
    id: 'docker.minimal-cicd',
    phase: 'docker',
    lesson: 'cicd-deploy',
    kind: 'open',
    prompt: 'Pipeline CI/CD tối thiểu cho một API gồm những bước nào?',
    answer:
      'Mỗi push/PR: checkout, cài dependency có cache, lint và type-check trước vì rẻ (fail fast), rồi unit test và integration test với DB thật (service container Postgres). Build image một lần, tag theo git SHA (không dùng latest), push lên registry kèm cache layer (--cache-from/--cache-to). Deploy đúng image đó lên staging, chạy migration tương thích ngược, smoke test, rồi lên production bằng rolling update có readiness probe; rollback là deploy lại SHA trước. Secret và cấu hình lấy từ secret của CI/environment, truyền qua biến môi trường, không nằm trong image.',
    points: [
      'Lint, type-check, test chạy trước (fail fast)',
      'Build image một lần, tag theo git SHA',
      'Deploy cùng image đó lên staging rồi production',
      'Rollback được về SHA trước',
      'Secret và cấu hình không nằm trong image',
    ],
  },
  {
    id: 'docker.rm-does-not-shrink',
    phase: 'docker',
    lesson: 'docker-image',
    kind: 'debug',
    prompt: 'Image nặng 1,4 GB. Bạn thêm dòng rm cuối để dọn source và cache, build lại nhưng kích thước gần như không đổi. Vì sao?',
    code: `FROM node:22
WORKDIR /app
COPY . .
RUN npm ci
RUN npm run build
RUN rm -rf src node_modules/.cache
CMD ["node", "dist/server.js"]`,
    options: [
      {
        correct: true,
        text: 'Layer đã ghi không xoá bớt được; rm chỉ thêm whiteout ở layer mới. Phải dọn trong cùng RUN hoặc dùng multi-stage',
        why: 'Dữ liệu vẫn nằm ở các layer dưới và vẫn được push/pull. Multi-stage chỉ chép dist và dependency production sang image chạy (vd node:22-slim), còn khoảng 200 MB.',
      },
      {
        text: 'Docker dùng cache nên lệnh rm không thực sự chạy',
        why: 'Lệnh rm là chuỗi mới nên không có cache; và kể cả có chạy, nó cũng không làm các layer phía dưới nhỏ đi.',
      },
      {
        text: 'Phải chạy docker image prune thì dung lượng mới giảm',
        why: 'prune xoá image/layer không còn được dùng trên máy, không thay đổi nội dung các layer của image này.',
      },
      {
        text: 'Do base node:22 vốn đã 1 GB nên không thể nhỏ hơn',
        why: 'Base lớn là một phần, nhưng không giải thích vì sao rm vô tác dụng; đổi sang multi-stage với base slim giảm được rất nhiều.',
      },
    ],
  },
  {
    id: 'docker.compose-wrong-host',
    phase: 'docker',
    lesson: 'docker-compose',
    kind: 'predict',
    prompt: 'Chạy docker compose up, api báo ECONNREFUSED khi kết nối DB. Sửa DATABASE_URL thế nào?',
    code: `services:
  api:
    build: .
    ports: ["8080:3000"]
    environment:
      DATABASE_URL: postgres://app:pw@localhost:5433/shop
  db:
    image: postgres:16
    ports: ["5433:5432"]`,
    options: [
      {
        text: 'Đổi thành localhost:5432',
        why: 'localhost trong container api vẫn là chính container api; đổi cổng không đưa kết nối sang container db.',
      },
      {
        text: 'Đổi thành db:5433',
        why: '5433 là cổng publish trên host; trong network của compose, Postgres lắng nghe ở cổng container 5432.',
      },
      {
        correct: true,
        text: 'Đổi thành db:5432; bỏ ports của db nếu không cần truy cập từ host',
        why: 'DNS nhúng phân giải tên service db, container gọi nhau bằng cổng container. Không publish DB thì không lộ ra ngoài.',
      },
      {
        text: 'Thêm depends_on: [db] để api khởi động sau db',
        why: 'Thứ tự khởi động không sửa được địa chỉ sai; vả lại depends_on chỉ chờ container start, không chờ Postgres sẵn sàng.',
      },
    ],
  },
  {
    id: 'docker.oom-exit-137',
    phase: 'docker',
    lesson: 'docker-container',
    kind: 'debug',
    prompt: 'Container api (chạy với -m 512m) thỉnh thoảng chết khi xuất báo cáo lớn, log không có dòng lỗi nào. Chuyện gì đã xảy ra?',
    code: `$ docker inspect -f '{{.State.ExitCode}} {{.State.OOMKilled}}' api
137 true
$ docker logs api --tail 2
[info] GET /reports/export 200 1830ms
[info] GET /reports/export 200 2104ms`,
    options: [
      {
        text: 'Exception chưa được bắt làm Node thoát với mã 137',
        why: 'Exception chưa bắt cho exit code 1 và in stack trace; 137 = 128 + 9, tức bị SIGKILL.',
      },
      {
        correct: true,
        text: 'Vượt memory.max của cgroup, kernel OOM kill bằng SIGKILL nên app không kịp ghi log',
        why: 'SIGKILL không bắt được. Đặt --max-old-space-size dưới limit (vd 384 với 512m) và xử lý export theo stream thay vì dồn vào RAM.',
      },
      {
        text: 'Healthcheck fail nên Docker tự kill container',
        why: 'Docker chỉ đánh dấu unhealthy chứ không kill, và healthcheck không bao giờ đặt OOMKilled = true.',
      },
      {
        text: 'Request export dùng hết CPU nên bị kill',
        why: 'Vượt giới hạn CPU chỉ bị throttle (chậm, latency tăng), không bị giết.',
      },
    ],
  },
  {
    id: 'docker.immutable-tag-rollback',
    phase: 'docker',
    lesson: 'cicd-deploy',
    kind: 'tradeoff',
    prompt: 'Team đang deploy bằng api:latest. Bản vừa lên production bị lỗi và cần rollback ngay. Cách tag image nào giúp rollback xác định?',
    options: [
      {
        text: 'Giữ latest nhưng build lại ở mỗi môi trường cho chắc là mới nhất',
        why: 'Build lại có thể ra image khác (dependency, base image trôi), staging đã test không phải thứ chạy ở production.',
      },
      {
        text: 'Tag theo ngày, ví dụ api:2026-11-30',
        why: 'Một ngày có nhiều build, tag bị ghi đè và không gắn với commit nào, rollback vẫn mơ hồ.',
      },
      {
        text: 'Vẫn dùng latest, khi lỗi thì docker pull lại để lấy bản trước',
        why: 'latest đã bị ghi đè bởi bản lỗi; pull lại vẫn ra đúng bản lỗi.',
      },
      {
        correct: true,
        text: 'Tag theo git SHA (api:a91f3c2), build một lần ở CI, rollback bằng cách deploy lại SHA trước',
        why: 'Tag bất biến cho biết chính xác commit đang chạy; staging và production dùng cùng digest, rollback chỉ là trỏ về tag cũ.',
      },
    ],
  },

  /* ================= junior-cases: Bài toán thực chiến: dữ liệu đúng ================= */
  {
    id: 'junior-cases.check-then-act',
    phase: 'junior-cases',
    lesson: 'voucher-redeem',
    kind: 'open',
    prompt: 'Vì sao "SELECT kiểm tra rồi INSERT/UPDATE" hỏng khi hai request chạy cùng lúc? Viết lại thành một câu SQL an toàn.',
    answer:
      'Đây là check-then-act: hai request cùng đọc trạng thái cũ (used = 999, hoặc chưa có dòng usage) trước khi bên nào kịp ghi, nên cả hai cùng qua phép kiểm và cùng ghi. Bọc trong transaction READ COMMITTED không giúp vì SELECT thường không khoá. Cách an toàn là gộp kiểm tra vào chính câu ghi: UPDATE vouchers SET used = used + 1 WHERE id = $1 AND used < quota RETURNING used; 0 dòng nghĩa là hết lượt. Khi phải chờ khoá hàng, Postgres kiểm lại WHERE trên bản mới nhất sau khi bên kia commit, nên không thể vượt quota. Luật mỗi người một lần thì dùng UNIQUE (user_id, voucher_id) + INSERT ... ON CONFLICT DO NOTHING.',
    points: [
      'Hai request cùng đọc giá trị cũ trước khi ai ghi',
      'Transaction READ COMMITTED: SELECT thường không khoá',
      'Gộp điều kiện vào WHERE của UPDATE, kiểm số dòng bị ảnh hưởng',
      'Bên chờ khoá kiểm lại WHERE trên bản mới nhất',
      'UNIQUE + ON CONFLICT cho luật một lần mỗi người',
    ],
  },
  {
    id: 'junior-cases.unique-on-conflict',
    phase: 'junior-cases',
    lesson: 'voucher-redeem',
    kind: 'open',
    prompt: 'UNIQUE constraint + ON CONFLICT chặn được những lỗi nào mà code kiểm tra trong app không chặn được?',
    answer:
      'Kiểm tra trong app (findByUserAndVoucher rồi insert) luôn có khe hở giữa đọc và ghi, nên hai tab, bấm đúp, retry tự động, nhiều instance API hay một job batch chạy song song đều có thể chèn trùng. UNIQUE được database kiểm ngay lúc ghi, trên mọi đường ghi (API, worker, script sửa tay). Với hai INSERT cùng khoá, bên sau chờ bên trước: bên trước commit thì bên sau nhận conflict, rollback thì bên sau chèn được, nên không bao giờ cả hai cùng thắng. ON CONFLICT DO NOTHING biến lỗi 23505 thành INSERT 0 0 để app trả 409 gọn gàng. Nó không thay được Idempotency-Key: retry của chính đơn đó cũng bị chặn và người dùng thấy "đã dùng mã" thay vì kết quả cũ.',
    points: [
      'Kiểm tra trong app có khe hở giữa đọc và ghi',
      'UNIQUE chặn trên mọi đường ghi, kể cả nhiều instance',
      'INSERT trùng khoá: bên sau chờ bên trước commit hoặc rollback',
      'ON CONFLICT DO NOTHING trả 0 dòng → app trả 409',
      'Không thay Idempotency-Key cho retry của cùng đơn',
    ],
  },
  {
    id: 'junior-cases.double-pay-layers',
    phase: 'junior-cases',
    lesson: 'wallet-transfer',
    kind: 'open',
    prompt: 'Người dùng bấm "Thanh toán" hai lần: những lớp nào chặn trừ tiền hai lần?',
    answer:
      'Lớp client: khoá nút sau khi bấm và sinh Idempotency-Key một lần cho thao tác, gửi lại đúng key đó khi retry. Lớp API: INSERT key vào bảng có UNIQUE (user_id, key); request trùng đang chạy nhận 409, đã xong thì nhận lại response đã lưu, và response được lưu cùng transaction với kết quả nghiệp vụ. Lớp DB: trừ tiền bằng UPDATE wallets SET balance = balance - $amt WHERE id = $1 AND balance >= $amt trong cùng transaction với ghi sổ cái, kèm CHECK (balance >= 0) làm lưới an toàn. Lớp phía sau: truyền key sang cổng thanh toán và đặt UNIQUE trên payment_id để webhook gửi lại không tạo giao dịch thứ hai. Cuối cùng là đối soát định kỳ để bắt những gì lọt.',
    points: [
      'Client sinh Idempotency-Key một lần cho mỗi thao tác',
      'Server UNIQUE trên key: trùng thì replay hoặc 409',
      'UPDATE có điều kiện + CHECK (balance >= 0)',
      'Truyền key sang PSP, UNIQUE payment_id',
      'Response lưu cùng transaction với kết quả',
    ],
  },
  {
    id: 'junior-cases.transfer-deadlock',
    phase: 'junior-cases',
    lesson: 'wallet-transfer',
    kind: 'open',
    prompt: 'Hai giao dịch chuyển tiền A→B và B→A cùng lúc bị deadlock. Vì sao, và sửa thế nào?',
    answer:
      'T1 (A→B) trừ A nên khoá dòng A, rồi xin khoá B để cộng; cùng lúc T2 (B→A) đã khoá B và xin khoá A. Hai bên chờ nhau thành vòng, không ai nhả vì khoá giữ tới COMMIT. Postgres chờ deadlock_timeout (1 giây) rồi chạy detector, thấy chu trình và huỷ một bên với lỗi 40P01. Sửa gốc là khoá theo thứ tự cố định: đầu transaction chạy SELECT ... FROM wallets WHERE id IN ($a, $b) ORDER BY id FOR UPDATE (hoặc luôn UPDATE id nhỏ trước), khi đó không thể có vòng chờ. Vẫn bọc cả transaction trong retry có backoff cho 40P01/40001, và retry từ BEGIN chứ không chỉ câu lệnh lỗi.',
    points: [
      'Hai transaction khoá hai dòng theo thứ tự ngược nhau',
      'Postgres phát hiện sau deadlock_timeout ~1 s, huỷ một bên (40P01)',
      'Khoá theo thứ tự id cố định: ORDER BY id FOR UPDATE',
      'Retry cả transaction từ BEGIN, có backoff',
    ],
  },
  {
    id: 'junior-cases.seat-hold-expiry',
    phase: 'junior-cases',
    lesson: 'ticket-booking',
    kind: 'open',
    prompt: 'Giữ ghế 10 phút: lưu hạn giữ ở đâu, ai nhả ghế khi hết hạn, khách trả tiền sau khi hết hạn thì xử lý ra sao?',
    answer:
      'Lưu hạn giữ trong dữ liệu, không giữ bằng khoá DB: bảng seat_holds với PRIMARY KEY (show_id, seat_id) và expires_at, giữ ghế bằng một câu INSERT ... ON CONFLICT DO UPDATE ... WHERE seat_holds.expires_at < now(); 0 dòng nghĩa là ghế đang có người giữ (409). Không ai cần "nhả": mọi câu đọc và câu giữ đều so expires_at với now() của DB (không dùng giờ app server), nên hold hết hạn tự coi như trống; job dọn chỉ để xoá rác. Khi webhook thanh toán về, xác nhận có điều kiện: hold còn thuộc user này hoặc ghế còn trống, INSERT vé với UNIQUE (show_id, seat_id) và UNIQUE payment_id. Nếu ghế đã thuộc người khác thì tự động hoàn tiền, idempotent theo payment_id.',
    points: [
      'Lưu expires_at trong DB (hoặc TTL Redis), không giữ khoá DB',
      'Giữ ghế bằng ON CONFLICT DO UPDATE WHERE hold đã hết hạn',
      'Hết hạn tự trống nhờ so với now() của DB, không cần job',
      'Xác nhận có điều kiện, UNIQUE ghế và payment_id',
      'Tiền về trễ mà ghế đã mất: tự hoàn tiền idempotent',
    ],
  },
  {
    id: 'junior-cases.otp-limits',
    phase: 'junior-cases',
    lesson: 'otp-login',
    kind: 'open',
    prompt: 'OTP 6 số: những giới hạn nào cần có để không bị dò mã và không bị spam SMS?',
    answer:
      'Mã sinh bằng CSPRNG, lưu HMAC thay vì mã rõ, TTL khoảng 5 phút, xoá ngay khi dùng đúng. Mỗi mã tối đa 5 lần thử, tăng attempts nguyên tử TRƯỚC khi so (HINCRBY hoặc UPDATE ... RETURNING), không đọc rồi tăng; khi đó xác suất trúng mỗi mã là 5/10^6. Ở cửa gửi: cooldown 60 giây mỗi số (SET NX EX), tối đa khoảng 5 mã/ngày/số, giới hạn theo IP và một ngân sách SMS toàn cục có cảnh báo để chặn SMS pumping. Đếm lần thử theo số điện thoại chứ không chỉ theo IP vì botnet đổi IP liên tục, và gửi lại mã không được thành cách reset bộ đếm vô hạn. Trả cùng một thông báo cho số đã và chưa đăng ký để không lộ danh sách khách hàng.',
    points: [
      'CSPRNG, lưu HMAC, TTL ~5 phút, dùng một lần',
      'Tối đa ~5 lần thử/mã, tăng attempts nguyên tử trước khi so',
      'Cooldown gửi lại ~60 s và giới hạn số mã/ngày/số',
      'Giới hạn theo IP và ngân sách SMS toàn cục',
      'Đếm lần thử theo số điện thoại, không chỉ theo IP',
    ],
  },
  {
    id: 'junior-cases.conditional-update-recheck',
    phase: 'junior-cases',
    lesson: 'voucher-redeem',
    kind: 'predict',
    prompt: 'Postgres, READ COMMITTED. Voucher đang có used = 999, quota = 1000. Sau khi T1 commit, câu UPDATE của T2 trả về gì?',
    code: `T1: BEGIN;
T1: UPDATE vouchers SET used = used + 1
      WHERE id = 7 AND used < quota;   -- UPDATE 1
T2: BEGIN;
T2: UPDATE vouchers SET used = used + 1
      WHERE id = 7 AND used < quota;   -- (chờ khoá hàng)
T1: COMMIT;`,
    options: [
      {
        text: 'UPDATE 1 và used = 1001, vì lúc T2 bắt đầu nó thấy used = 999',
        why: 'Ở READ COMMITTED, bên phải chờ khoá sẽ kiểm lại WHERE trên phiên bản mới nhất sau khi bên kia commit, không dùng ảnh cũ.',
      },
      {
        text: 'Lỗi 40001 could not serialize access',
        why: 'Lỗi này chỉ có ở REPEATABLE READ/SERIALIZABLE; READ COMMITTED kiểm lại điều kiện rồi đi tiếp.',
      },
      {
        correct: true,
        text: 'UPDATE 0: kiểm lại trên bản mới nhất thấy used = 1000, không còn khớp WHERE',
        why: 'Đây là lý do UPDATE có điều kiện an toàn mà không cần FOR UPDATE: app thấy 0 dòng thì trả "hết lượt".',
      },
      {
        text: 'UPDATE 1 nhưng used vẫn là 1000 vì T2 ghi đè kết quả của T1',
        why: 'used = used + 1 tính trên bản mới nhất nên không có ghi đè; và nếu WHERE khớp thì used phải thành 1001, không phải 1000.',
      },
    ],
  },
  {
    id: 'junior-cases.otp-attempts-race',
    phase: 'junior-cases',
    lesson: 'otp-login',
    kind: 'debug',
    prompt: 'Load test: 50 request verify với mã sai bắn cùng lúc vào một số điện thoại, kết quả 50 × 401 và 0 × 429 dù giới hạn là 5 lần. Vì sao?',
    code: `async function verify(phone, code) {
  const row = await db.one(
    'SELECT code_hmac, attempts FROM otp WHERE phone = $1', [phone]);
  if (row.attempts >= 5) return 429;
  if (!safeEqual(hmac(code), row.code_hmac)) {
    await db.none(
      'UPDATE otp SET attempts = attempts + 1 WHERE phone = $1', [phone]);
    return 401;
  }
  // ... đăng nhập
}`,
    options: [
      {
        text: 'attempts = attempts + 1 không nguyên tử nên bị đếm thiếu',
        why: 'Phép cộng trong SQL là nguyên tử, sau test attempts đúng bằng 50; lỗi nằm ở chỗ kiểm tra diễn ra trước khi tăng.',
      },
      {
        correct: true,
        text: 'Check-then-act: cả 50 cùng đọc attempts = 0 trước khi ai tăng. Phải tăng nguyên tử trước khi so: UPDATE ... SET attempts = attempts + 1 WHERE phone = $1 AND attempts < 5 RETURNING code_hmac',
        why: 'Câu UPDATE vừa khoá dòng vừa kiểm vừa tăng; request thứ 6 trở đi nhận 0 dòng và trả 429.',
      },
      {
        text: 'Thiếu transaction; bọc BEGIN ... COMMIT quanh hàm là đủ',
        why: 'Ở READ COMMITTED, SELECT trong transaction không khoá dòng, 50 transaction vẫn cùng đọc 0.',
      },
      {
        text: 'Thiếu giới hạn theo IP; thêm rate limit theo IP là chặn được',
        why: 'Botnet đổi IP liên tục; giới hạn phải đếm trên chính mã của số điện thoại, và race vẫn còn nguyên.',
      },
    ],
  },
  {
    id: 'junior-cases.hold-while-paying',
    phase: 'junior-cases',
    lesson: 'ticket-booking',
    kind: 'tradeoff',
    prompt: 'Khách chọn ghế rồi mất 30 giây tới vài phút để thanh toán qua cổng PSP. Cách giữ ghế nào phù hợp nhất cho rạp 96 ghế với 3.000 người tranh?',
    options: [
      {
        text: 'BEGIN; SELECT ... FOR UPDATE ghế; gọi PSP; COMMIT',
        why: 'Giữ khoá và kết nối DB hàng phút: pool cạn, người khác treo chờ khoá thay vì nhận 409 ngay.',
      },
      {
        text: "UPDATE seats SET status = 'held'; cron mỗi 10 phút trả các ghế held quá hạn",
        why: 'Ghế có thể kẹt tới 20 phút và phụ thuộc vào job; job chết là ghế ma tích dần.',
      },
      {
        text: 'Chỉ dùng Redis SET hold:ghế user NX PX 600000, không cần ràng buộc ở Postgres',
        why: 'Redis failover có thể mất key và hai người cùng giữ một ghế; phải có UNIQUE ở bảng bookings làm chốt cuối.',
      },
      {
        correct: true,
        text: 'Bảng seat_holds có expires_at, giữ bằng một câu ON CONFLICT DO UPDATE ... WHERE hold đã hết hạn; webhook xác nhận có điều kiện',
        why: 'Không giữ khoá trong lúc chờ mạng, hết hạn tự trống mà không cần job, người đến sau biết ngay bằng 409.',
      },
    ],
  },
  {
    id: 'junior-cases.pool-query-transaction',
    phase: 'junior-cases',
    lesson: 'wallet-transfer',
    kind: 'debug',
    prompt: 'Code chuyển tiền Node.js dưới đây có FOR UPDATE nhưng load test vẫn ra số dư âm, và pg_stat_activity có nhiều phiên "idle in transaction". Nguyên nhân?',
    code: `await pool.query('BEGIN');
const { rows } = await pool.query(
  'SELECT balance FROM wallets WHERE id = $1 FOR UPDATE', [from]);
if (rows[0].balance < amt) {
  await pool.query('ROLLBACK'); return 400;
}
await pool.query('UPDATE wallets SET balance = balance - $2 WHERE id = $1', [from, amt]);
await pool.query('UPDATE wallets SET balance = balance + $2 WHERE id = $1', [to, amt]);
await pool.query('COMMIT');`,
    options: [
      {
        correct: true,
        text: 'Mỗi pool.query có thể chạy trên một kết nối khác: SELECT FOR UPDATE chạy autocommit nên khoá nhả ngay, còn BEGIN bị bỏ lại trên kết nối khác',
        why: 'Phải lấy const client = await pool.connect(), chạy mọi câu trên cùng client đó và release trong finally.',
      },
      {
        text: 'FOR UPDATE không có tác dụng ở READ COMMITTED',
        why: 'FOR UPDATE khoá dòng ở mọi mức cô lập; vấn đề là các câu không cùng một phiên nên không cùng một transaction.',
      },
      {
        text: 'Thiếu CHECK (balance >= 0) trên bảng wallets',
        why: 'CHECK là lưới an toàn nên có, nó sẽ biến số dư âm thành lỗi, nhưng không giải thích "idle in transaction" và không sửa gốc.',
      },
      {
        text: 'Deadlock giữa các request làm số dư sai',
        why: 'Deadlock làm một transaction bị huỷ với 40P01, không làm số dư âm.',
      },
    ],
  },

  /* ================= api-advanced: API nâng cao & tích hợp ================= */
  {
    id: 'api-advanced.payment-retry-idempotency',
    phase: 'api-advanced',
    lesson: 'idempotency-key',
    kind: 'open',
    prompt: 'Client timeout rồi gửi lại request thanh toán, server làm sao để không trừ tiền hai lần?',
    answer:
      'Client sinh Idempotency-Key (UUID) một lần cho thao tác thanh toán, lưu lại và gửi cùng key ở mọi lần retry. Server INSERT key với trạng thái processing vào bảng có UNIQUE (user_id, key) (hoặc SET NX trên Redis), nên chỉ một request giành được quyền dù có nhiều instance. Người thắng trừ tiền và lưu response (status + body) trong cùng transaction với kết quả nghiệp vụ; request lặp thấy completed thì nhận lại response đã lưu, thấy processing thì nhận 409 kèm Retry-After, body khác hash thì 422. Key được truyền tiếp xuống cổng thanh toán, lỗi 5xx tạm thời không được lưu để lần sau làm lại, và key hết hạn sau khoảng 24 giờ.',
    points: [
      'Client gửi cùng một key cho mọi lần retry của một thao tác',
      'Dựa vào UNIQUE/SET NX, không SELECT rồi INSERT',
      'Lưu response cùng transaction, request lặp được replay',
      'Đang xử lý trả 409; body khác trả 422',
      'Truyền key xuống PSP; không lưu lỗi 5xx tạm thời',
    ],
  },
  {
    id: 'api-advanced.websocket-vs-polling',
    phase: 'api-advanced',
    lesson: 'websocket',
    kind: 'open',
    prompt: 'Khi nào nên dùng WebSocket thay cho polling?',
    answer:
      'WebSocket hợp khi cần hai chiều, tần suất cao và độ trễ thấp: chat, game, soạn thảo cộng tác; mỗi tin chỉ tốn 2–14 byte header frame thay vì hàng trăm byte header HTTP và không có request rỗng. Polling hợp khi dữ liệu đổi chậm, trễ vài giây chấp nhận được và số client ít (trạng thái job, dashboard nội bộ): rẻ hạ tầng, cache được, không giữ kết nối. Nếu chỉ cần server đẩy xuống (thông báo, stream kết quả) thì SSE đơn giản hơn: là HTTP thường, tự reconnect với Last-Event-ID. Chọn WebSocket là chấp nhận kết nối có trạng thái: LB phải hỗ trợ Upgrade và timeout dài, cần ping định kỳ, client reconnect có backoff + jitter, và pub/sub (Redis) hoặc sticky session khi có nhiều instance.',
    points: [
      'WebSocket: hai chiều, tần suất cao, độ trễ thấp',
      'Polling: dữ liệu đổi chậm, ít client, cache được',
      'Chỉ cần server → client thì cân nhắc SSE',
      'Cái giá: kết nối có trạng thái, LB hỗ trợ Upgrade, ping',
      'Nhiều instance cần pub/sub hoặc sticky session',
    ],
  },
  {
    id: 'api-advanced.pkce-and-tokens',
    phase: 'api-advanced',
    lesson: 'oauth2-oidc',
    kind: 'open',
    prompt: 'OAuth2 Authorization Code + PKCE chống được tấn công nào? Access token và ID token khác nhau ra sao?',
    answer:
      'PKCE chống việc authorization code bị lộ (qua log proxy, Referer, app độc đăng ký cùng custom scheme trên mobile) rồi bị đem đổi lấy token: client gửi code_challenge = BASE64URL(SHA256(code_verifier)) lúc /authorize và phải trình code_verifier lúc /token, kẻ có code mà không có verifier thì không đổi được. Cùng với state, nó còn chặn login CSRF và code injection. Access token dành cho resource server (API): client coi là chuỗi mờ, có scope, hạn ngắn. ID token luôn là JWT dành cho client, cho biết ai vừa đăng nhập (iss, sub, aud = client_id, nonce, exp); client phải kiểm chữ ký qua JWKS và không dùng nó để gọi API. Định danh user bằng cặp (iss, sub), không bằng email.',
    points: [
      'PKCE: code bị lộ không đổi được token vì thiếu verifier',
      'code_challenge = SHA256(code_verifier), gửi lúc /authorize',
      'Access token cho API: có scope, hạn ngắn, client coi là mờ',
      'ID token là JWT cho client: ai đăng nhập, kiểm aud và nonce',
      'Không dùng ID token để gọi API',
    ],
  },
  {
    id: 'api-advanced.hol-blocking-layers',
    phase: 'api-advanced',
    lesson: 'http-versions',
    kind: 'open',
    prompt: 'HTTP/2 giải quyết head-of-line blocking ở tầng nào, còn HTTP/3 giải quyết ở tầng nào?',
    answer:
      'HTTP/1.1 có HOL ở tầng HTTP: trên một kết nối các response trả lần lượt, response chậm chặn mọi request sau, nên trình duyệt mở khoảng 6 kết nối mỗi origin. HTTP/2 giải quyết ở tầng ứng dụng bằng multiplexing: frame nhị phân gắn stream id, nhiều stream xen kẽ trên một kết nối TCP. Nhưng TCP không biết stream: mất một gói thì mọi stream phải chờ gói đó được gửi lại, nên HOL vẫn còn ở tầng truyền tải; trên mạng mất 1–2% gói, HTTP/2 có thể chậm hơn HTTP/1.1 với 6 kết nối. HTTP/3 chạy trên QUIC (UDP) với stream độc lập ở tầng truyền tải, mất gói chỉ chặn stream chứa nó; kèm bắt tay 1 RTT (0-RTT khi nối lại) và connection ID giữ kết nối khi đổi mạng.',
    points: [
      'HTTP/2 giải HOL ở tầng HTTP bằng multiplexing stream',
      'HTTP/2 vẫn HOL ở TCP: mất 1 gói chặn mọi stream',
      'HTTP/3 dùng QUIC trên UDP, stream độc lập ở tầng truyền tải',
      'Mạng mất gói nhiều, HTTP/2 có thể chậm hơn HTTP/1.1',
    ],
  },
  {
    id: 'api-advanced.webhook-safety',
    phase: 'api-advanced',
    lesson: 'webhooks',
    kind: 'open',
    prompt: 'Nhận webhook thế nào cho an toàn: xác thực chữ ký, chống gửi lại, xử lý trùng?',
    answer:
      'Kiểm chữ ký HMAC-SHA256 trên raw body (không parse rồi stringify lại), chữ ký phủ cả timestamp, so bằng hàm thời gian hằng (timingSafeEqual); sai thì trả 400 và không làm gì thêm. Chống phát lại bằng cách từ chối timestamp lệch quá khoảng 5 phút, vì kẻ tấn công không sửa được t mà không làm hỏng chữ ký. Provider gửi at-least-once nên phải xử lý trùng: ghi sự kiện vào bảng inbox có PRIMARY KEY event_id (ON CONFLICT DO NOTHING), trả 2xx ngay, worker xử lý bất đồng bộ và idempotent. Sự kiện có thể đến sai thứ tự, nên cập nhật có điều kiện theo version hoặc gọi API provider lấy trạng thái mới nhất, và chạy cron đối soát để bù sự kiện bị lỡ.',
    points: [
      'HMAC trên raw body, so sánh thời gian hằng',
      'Timestamp nằm trong chữ ký, từ chối nếu lệch quá ~5 phút',
      'UNIQUE event_id để bỏ sự kiện trùng',
      'Lưu inbox rồi trả 2xx nhanh, xử lý bất đồng bộ',
      'Không tin thứ tự: so version, đối soát định kỳ',
    ],
  },
  {
    id: 'api-advanced.grpc-l4-imbalance',
    phase: 'api-advanced',
    lesson: 'grpc',
    kind: 'debug',
    prompt: 'Service gRPC chạy sau một K8s Service thường (ClusterIP). Bạn scale từ 3 lên 6 pod nhưng tải không chia đều. Vì sao?',
    code: `order-svc (vài kết nối HTTP/2 sống lâu)
   └─► Service inventory (ClusterIP, L4) ─► inventory-0..5

CPU sau 10 phút:
inventory-0 92%   inventory-1 88%   inventory-2 3%
inventory-3 0%    inventory-4 0%    inventory-5 0%`,
    options: [
      {
        correct: true,
        text: 'L4 chỉ chia theo kết nối; gRPC multiplex mọi call trên vài kết nối HTTP/2 sống lâu nên pod mới không nhận call nào',
        why: 'Cần cân bằng theo từng call: L7 LB/service mesh, hoặc client-side load balancing với headless Service.',
      },
      {
        text: 'Ba pod mới chưa qua readiness probe',
        why: 'Readiness không kéo dài 10 phút, và inventory-2 là pod cũ cũng gần như không có tải.',
      },
      {
        text: 'HPA chưa được bật nên tải không được chia',
        why: 'HPA chỉ quyết định số pod; số pod đã là 6, vấn đề là cách phân phối request.',
      },
      {
        text: 'gRPC cần bật sticky session ở Service',
        why: 'Ngược lại: tải đang "dính" sẵn vào vài kết nối; sticky session còn làm lệch hơn.',
      },
    ],
  },
  {
    id: 'api-advanced.retry-new-key-each-time',
    phase: 'api-advanced',
    lesson: 'idempotency-key',
    kind: 'predict',
    prompt: 'Server thanh toán đang chậm khoảng 3 giây mỗi request nhưng vẫn trừ tiền thành công. Hàm pay() dưới đây được gọi một lần. Khách có thể bị trừ bao nhiêu lần?',
    code: `async function pay(order) {
  for (let i = 0; i < 3; i++) {
    try {
      return await http.post('/payments', order, {
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        timeout: 2000,
      });
    } catch (e) { await sleep(500 * 2 ** i); }
  }
}`,
    options: [
      {
        text: 'Một lần: server thấy header Idempotency-Key nên replay kết quả',
        why: 'Server chỉ replay khi cùng key; ở đây mỗi lần thử một key mới nên server coi là ba thao tác khác nhau.',
      },
      {
        correct: true,
        text: 'Tới 3 lần, vì key được sinh mới ở mỗi lần thử',
        why: 'Key phải gắn với thao tác (sinh một lần cho order, ngoài vòng lặp, lưu lại), không gắn với từng HTTP request.',
      },
      {
        text: 'Lần 2 và 3 nhận 409 vì lần 1 vẫn đang processing',
        why: 'Trả 409 cho request đang xử lý chỉ áp dụng khi các request mang cùng key.',
      },
      {
        text: 'Một lần, vì backoff 500 ms, 1 s đủ để lần 1 hoàn tất',
        why: 'Backoff chỉ giãn thời điểm gửi; lần 1 xong không làm server biết lần 2 là cùng một thao tác.',
      },
    ],
  },
  {
    id: 'api-advanced.webhook-parsed-body',
    phase: 'api-advanced',
    lesson: 'webhooks',
    kind: 'debug',
    prompt: 'Webhook từ cổng thanh toán phần lớn qua, nhưng một số sự kiện thật (tên khách có dấu, số tiền dạng 1.0) bị trả 400 vì sai chữ ký. Nguyên nhân?',
    code: `app.use(express.json());

app.post('/webhooks/pay', (req, res) => {
  const { t, v1 } = parseSigHeader(req.get('PayGate-Signature'));
  const payload = t + '.' + JSON.stringify(req.body);
  const expected = hmacSha256Hex(SECRET, payload);
  if (expected !== v1) return res.sendStatus(400);
  // ...
});`,
    options: [
      {
        text: 'Secret cấu hình sai',
        why: 'Sai secret thì mọi webhook đều fail, không chỉ những sự kiện có nội dung đặc biệt.',
      },
      {
        text: 'Đồng hồ server lệch nên timestamp không khớp',
        why: 'Code này chưa kiểm dung sai timestamp; và lệch giờ ảnh hưởng đều mọi request chứ không phụ thuộc nội dung body.',
      },
      {
        correct: true,
        text: 'Chữ ký được tính trên JSON đã parse rồi stringify lại, byte khác với raw body provider đã ký',
        why: 'Escape unicode, khoảng trắng, 1.0 thành 1 đều đổi byte. Dùng express.raw cho route này và ký trên raw bytes (kèm so thời gian hằng thay cho !==).',
      },
      {
        text: 'Phải dùng SHA-256 trực tiếp thay cho HMAC',
        why: 'SHA-256 trần không có khoá, ai cũng tính được; HMAC mới xác thực nguồn gửi. Vấn đề không nằm ở thuật toán.',
      },
    ],
  },
  {
    id: 'api-advanced.order-status-push',
    phase: 'api-advanced',
    lesson: 'websocket',
    kind: 'tradeoff',
    prompt: 'Trang theo dõi đơn hàng: 50.000 người mở cùng lúc, mỗi đơn đổi trạng thái khoảng 5 lần trong 30 phút, chỉ server đẩy xuống, nhiều người dùng sau proxy công ty. Chọn cơ chế nào?',
    options: [
      {
        text: 'Polling mỗi giây',
        why: 'Khoảng 50.000 request/giây mà gần như tất cả trả về "không có gì mới".',
      },
      {
        text: 'WebSocket',
        why: 'Chạy được nhưng thừa: không cần chiều client → server, lại phải lo Upgrade qua proxy, kết nối có trạng thái và tự viết reconnect.',
      },
      {
        text: 'gRPC bidi streaming gọi thẳng từ trình duyệt',
        why: 'Trình duyệt không gọi được gRPC thuần; gRPC-Web không hỗ trợ bidi streaming.',
      },
      {
        correct: true,
        text: 'Server-Sent Events (SSE)',
        why: 'Một chiều đúng nhu cầu, là HTTP thường nên qua proxy dễ, tự reconnect với Last-Event-ID, chạy tốt trên HTTP/2.',
      },
    ],
  },

  /* ================= data-advanced: Transaction & tối ưu database ================= */
  {
    id: 'data-advanced.rr-write-skew',
    phase: 'data-advanced',
    lesson: 'write-skew',
    kind: 'open',
    prompt: 'Repeatable Read có chặn được write skew không?',
    answer:
      'Không. Ở Postgres, REPEATABLE READ là snapshot isolation: nó chỉ phát hiện hai transaction cùng sửa một hàng (lỗi 40001). Write skew là hai transaction cùng đọc một tiền đề (ca 1234 đang có 2 bác sĩ trực), rồi mỗi bên sửa một hàng khác nhau, nên không có xung đột ghi-ghi, cả hai commit và ca trực không còn ai. Muốn chặn: SERIALIZABLE (SSI) kèm vòng retry 40001; hoặc khoá đúng tiền đề bằng SELECT ... FOR UPDATE, khoá một hàng cha (SELECT ... FROM shifts WHERE id = 1234 FOR UPDATE) hay pg_advisory_xact_lock khi tiền đề là "chưa có hàng nào"; hoặc biến luật thành ràng buộc DB (UNIQUE, EXCLUDE USING gist). MySQL RR cũng không chặn; SERIALIZABLE của InnoDB dùng khoá đọc nên kịch bản này thành deadlock.',
    points: [
      'Không: RR là snapshot isolation, chỉ bắt ghi cùng một hàng',
      'Write skew: cùng tiền đề, mỗi bên ghi một hàng khác',
      'SERIALIZABLE (SSI) kèm retry 40001',
      'Khoá tiền đề hoặc hàng cha bằng FOR UPDATE / advisory lock',
      'Hoặc ràng buộc DB: UNIQUE, exclusion constraint',
    ],
  },
  {
    id: 'data-advanced.mvcc-long-transaction',
    phase: 'data-advanced',
    lesson: 'mvcc',
    kind: 'open',
    prompt: 'MVCC cho đọc không chặn ghi thế nào? Vì sao bảng Postgres phình ra nếu có transaction mở quá lâu?',
    answer:
      'Mỗi UPDATE trong Postgres tạo một phiên bản hàng mới: đặt xmax cho bản cũ và chèn bản mới với xmin của mình. Người đọc dùng snapshot để chọn phiên bản phù hợp, nên tiếp tục thấy bản cũ mà không cần khoá; người ghi chỉ phải chờ người ghi khác trên cùng hàng. VACUUM chỉ được dọn các phiên bản mà không snapshot nào còn có thể thấy. Một transaction mở lâu (báo cáo chạy hàng giờ, hay "idle in transaction" do code mở transaction rồi đi gọi API) giữ horizon lại, nên dead tuple sinh ra sau đó trên các bảng đều không dọn được: bảng và index phình, query chậm dần. Phòng bằng idle_in_transaction_session_timeout, statement_timeout, theo dõi xact_start trong pg_stat_activity, và kiểm tra replication slot bỏ quên.',
    points: [
      'UPDATE tạo phiên bản mới (xmin/xmax), không sửa tại chỗ',
      'Người đọc chọn bản theo snapshot, không khoá người ghi',
      'VACUUM chỉ dọn bản không snapshot nào còn thấy',
      'Transaction dài giữ horizon: dead tuple tích tụ, bảng phình',
      'idle_in_transaction_session_timeout, theo dõi pg_stat_activity',
    ],
  },
  {
    id: 'data-advanced.deadlock-detection',
    phase: 'data-advanced',
    lesson: 'db-deadlock',
    kind: 'open',
    prompt: 'Hai transaction deadlock với nhau: database phát hiện và xử lý ra sao? Code nên làm gì?',
    answer:
      'Database giữ wait-for graph (transaction nào chờ khoá của transaction nào); deadlock là một chu trình trong đồ thị. Postgres chỉ đi tìm chu trình khi một transaction đã chờ quá deadlock_timeout (mặc định 1 giây), rồi huỷ một bên với lỗi 40P01; transaction đó ở trạng thái aborted, phải ROLLBACK. InnoDB kiểm ngay khi bắt đầu chờ, huỷ transaction "nhỏ" hơn với lỗi 1213 và rollback cả transaction. Code nên khoá theo thứ tự cố định (sắp id, ORDER BY id FOR UPDATE), giữ transaction ngắn, không gọi mạng khi đang giữ khoá, và bọc cả transaction trong retry có backoff (2–5 lần) khi gặp 40P01/1213, chạy lại từ BEGIN. Bật log_lock_waits hoặc innodb_print_all_deadlocks để biết cặp câu nào gây kẹt.',
    points: [
      'Wait-for graph; deadlock là chu trình',
      'Postgres kiểm sau deadlock_timeout 1 s, huỷ một bên (40P01)',
      'InnoDB phát hiện ngay, huỷ bên nhỏ hơn (1213)',
      'Khoá theo thứ tự cố định, transaction ngắn',
      'Retry cả transaction từ BEGIN, có backoff',
    ],
  },
  {
    id: 'data-advanced.rename-column-online',
    phase: 'data-advanced',
    lesson: 'zero-downtime-migration',
    kind: 'open',
    prompt: 'Đổi tên một cột trên bảng 100 triệu dòng mà không downtime thế nào?',
    answer:
      'Không chạy RENAME COLUMN trực tiếp: lệnh chỉ khoá vài ms nhưng làm vỡ ngay code đang chạy, vì trong rolling deploy có cả bản cũ lẫn bản mới. Làm theo expand/contract: (1) ADD COLUMN mới nullable, đặt SET lock_timeout = \'3s\' và retry; (2) deploy code ghi cả hai cột, vẫn đọc cột cũ; (3) backfill theo lô vài nghìn hàng mỗi transaction, có nghỉ để replica không trễ; (4) chuyển đọc sang cột mới; (5) ngừng ghi cột cũ, thêm NOT NULL qua CHECK ... NOT VALID rồi VALIDATE CONSTRAINT; (6) release riêng mới DROP COLUMN cũ. Index cho cột mới tạo bằng CREATE INDEX CONCURRENTLY. Mỗi bước đều rollback được về bước trước.',
    points: [
      'Không RENAME trực tiếp vì phá code đang chạy',
      'Expand: thêm cột mới, ghi kép, backfill theo lô',
      'Chuyển đọc sang cột mới, DROP cột cũ ở release riêng',
      'lock_timeout ngắn, CREATE INDEX CONCURRENTLY',
      'NOT NULL qua CHECK NOT VALID rồi VALIDATE',
    ],
  },
  {
    id: 'data-advanced.write-skew-on-call',
    phase: 'data-advanced',
    lesson: 'write-skew',
    kind: 'predict',
    prompt: 'Postgres, cả hai phiên chạy BEGIN ISOLATION LEVEL REPEATABLE READ. Ca 1234 có Alice và Bob đang trực, luật là luôn có ít nhất 1 người trực. Kết quả?',
    code: `A: SELECT count(*) FROM doctors WHERE shift_id = 1234 AND on_call;  -- 2
B: SELECT count(*) FROM doctors WHERE shift_id = 1234 AND on_call;  -- 2
A: UPDATE doctors SET on_call = false WHERE name = 'Alice';
B: UPDATE doctors SET on_call = false WHERE name = 'Bob';
A: COMMIT;
B: COMMIT;`,
    options: [
      {
        text: 'B nhận lỗi 40001 khi COMMIT, chỉ Alice được nghỉ',
        why: 'Đó là hành vi của SERIALIZABLE (SSI). REPEATABLE READ chỉ báo 40001 khi hai bên sửa cùng một hàng.',
      },
      {
        text: 'UPDATE của B bị chặn chờ A commit',
        why: 'Hai câu UPDATE sửa hai hàng khác nhau nên không tranh khoá hàng nào.',
      },
      {
        correct: true,
        text: 'Cả hai commit thành công, ca 1234 không còn ai trực',
        why: 'Write skew: cùng đọc tiền đề "còn 2 người", mỗi bên ghi một hàng khác. Sửa bằng SERIALIZABLE + retry hoặc FOR UPDATE trên hàng ca trực.',
      },
      {
        text: 'Deadlock, Postgres huỷ một bên với 40P01',
        why: 'Không ai chờ khoá của ai nên không có vòng chờ.',
      },
    ],
  },
  {
    id: 'data-advanced.correlated-columns-estimate',
    phase: 'data-advanced',
    lesson: 'query-planner',
    kind: 'debug',
    prompt: 'Truy vấn dưới mất 4 giây. Đọc EXPLAIN ANALYZE, nguyên nhân gốc và cách sửa phù hợp nhất là gì?',
    code: `EXPLAIN ANALYZE SELECT * FROM addresses a JOIN orders o ON o.address_id = a.id
WHERE a.city = 'Hà Nội' AND a.district = 'Cầu Giấy';

Nested Loop  (rows=12) (actual rows=48210 loops=1)
  -> Seq Scan on addresses a  (rows=12) (actual rows=9640 loops=1)
       Filter: ((city = 'Hà Nội') AND (district = 'Cầu Giấy'))
  -> Index Scan using orders_address_id_idx on orders o
       (rows=1) (actual rows=5 loops=9640)`,
    options: [
      {
        text: 'Thiếu index trên addresses(city); thêm index là xong',
        why: 'Index có thể bớt Seq Scan nhưng không sửa ước lượng 12 hàng, planner vẫn chọn kế hoạch dựa trên con số sai.',
      },
      {
        text: 'SET enable_nestloop = off cho toàn database',
        why: 'Ép tắt cả một thuật toán join cho mọi truy vấn là chữa triệu chứng, dễ làm hỏng những truy vấn đang chạy tốt.',
      },
      {
        text: 'Tăng random_page_cost để planner bớt thích Index Scan',
        why: 'Tham số chi phí không đụng tới ước lượng số hàng; gốc rễ là 12 so với 9.640.',
      },
      {
        correct: true,
        text: 'Planner nhân selectivity của city và district như thể độc lập nên ước lượng 12 hàng thay vì 9.640; tạo extended statistics (CREATE STATISTICS ... ON city, district) rồi ANALYZE',
        why: 'Biết district là biết city, giả định độc lập làm ước lượng thấp gần 1.000 lần. Có thống kê phụ thuộc, planner ước lượng đúng và chọn Hash Join.',
      },
    ],
  },
  {
    id: 'data-advanced.durability-tradeoff',
    phase: 'data-advanced',
    lesson: 'wal-recovery',
    kind: 'tradeoff',
    prompt: 'Bảng events nhận 20.000 dòng/giây, fsync của WAL là nút cổ chai. Chấp nhận mất vài trăm ms dữ liệu cuối khi crash, nhưng không chấp nhận database hỏng. Chọn cấu hình nào?',
    options: [
      {
        text: 'fsync = off',
        why: 'Mất điện có thể để lại trang và WAL không khớp, hỏng cả database chứ không chỉ mất vài giao dịch cuối.',
      },
      {
        correct: true,
        text: 'synchronous_commit = off cho các transaction ghi events',
        why: 'COMMIT trả về trước khi WAL được fsync; crash chỉ mất vài transaction cuối, dữ liệu vẫn nhất quán. Đặt được theo từng session/transaction.',
      },
      {
        text: 'full_page_writes = off',
        why: 'Bỏ bảo vệ torn page: trang ghi dở khi mất điện không khôi phục được, và không giảm số lần fsync lúc commit.',
      },
      {
        text: 'Tăng checkpoint_timeout lên 1 giờ',
        why: 'Giảm I/O checkpoint nhưng mỗi COMMIT vẫn chờ fsync WAL; đổi lại khôi phục sau crash lâu hơn.',
      },
    ],
  },
  {
    id: 'data-advanced.ddl-lock-queue',
    phase: 'data-advanced',
    lesson: 'zero-downtime-migration',
    kind: 'debug',
    prompt: 'Migration chỉ thêm một cột nullable ("vài ms"), nhưng ngay sau đó mọi truy vấn vào orders treo, pool cạn và 5xx tăng vọt. Vì sao?',
    code: `-- 10:00:00 phiên báo cáo (quên commit, idle in transaction)
BEGIN; SELECT sum(total) FROM orders WHERE created_at >= '2026-11-01';

-- 10:05:00 migration
ALTER TABLE orders ADD COLUMN note text;

-- 10:05:01 API: SELECT/INSERT vào orders đều treo`,
    options: [
      {
        correct: true,
        text: 'ALTER cần ACCESS EXCLUSIVE nên chờ phiên báo cáo; hàng đợi khoá là FIFO nên mọi query đến sau, kể cả SELECT, xếp hàng sau ALTER',
        why: 'Đặt SET lock_timeout = \'3s\' trước DDL và retry, để ALTER bỏ cuộc thay vì chặn cả bảng; đồng thời xử lý phiên idle in transaction.',
      },
      {
        text: 'ADD COLUMN phải viết lại toàn bộ 100 triệu dòng',
        why: 'Cột nullable không default (hoặc default hằng từ PG 11) chỉ sửa catalog, không viết lại bảng.',
      },
      {
        text: 'Autovacuum đang chạy trên orders và chặn ALTER',
        why: 'Autovacuum thường tự huỷ khi có DDL cần khoá (trừ vacuum chống wraparound); kẻ giữ khoá ở đây là transaction báo cáo.',
      },
      {
        text: 'Cột note mới chưa có index nên query chậm',
        why: 'Chưa có truy vấn nào dùng cột note; các query treo vì chờ khoá, không phải vì thiếu index.',
      },
    ],
  },
];
