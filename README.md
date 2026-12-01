<p align="center">
  <img src="public/favicon.svg" width="88" height="88" alt="CodeTrace logo" />
</p>

<h1 align="center">CodeTrace</h1>

<p align="center">
  <b>Hiểu hệ thống bằng mắt, không bằng trí nhớ.</b><br />
  Học Backend qua mô phỏng trực quan: đổi tham số, tua từng bước, xem code, hình và log luôn khớp với nhau.
</p>

<p align="center">
  <img src="public/og-image.png" width="720" alt="CodeTrace — Học Backend bằng mô phỏng trực quan" />
</p>

---

## Giới thiệu

CodeTrace là trang học Backend bằng tiếng Việt. Mỗi bài là một **mô phỏng từng bước**: bạn chọn tham số đầu vào, rồi tiến, lùi hoặc tua tới bất kỳ bước nào. Ở mỗi bước, ba thứ luôn đồng bộ:

- **Code**: dòng đang chạy được tô sáng, có bản Go, Node.js, Java, C# và Rust.
- **Hình mô phỏng**: gói tin di chuyển, tiến trình đổi trạng thái, bảng dữ liệu thay đổi…
- **Log**: những gì OS, mạng hay ứng dụng ghi ra ở đúng thời điểm đó.

### Nội dung

302 bài mô phỏng trong 15 khoá, theo một lộ trình Backend 35 chặng từ nền tảng tới senior:

| Khoá | Số bài | Chủ đề chính |
|---|---:|---|
| Networking cho Backend Developer | 30 | LAN, IP, TCP/UDP, socket, network I/O, HTTP, TLS, WebSocket, SSE, realtime |
| Hệ điều hành | 15 | Shell & quyền file, system call, tiến trình, lập lịch CPU, thread, bộ nhớ ảo, file system |
| Runtime & ngôn ngữ lập trình | 6 | Biên dịch/JIT, call stack, async/await, serialization, goroutine & M:N, memory model |
| Cấu trúc dữ liệu & giải thuật | 6 | Big-O, hash table, heap & top-K, LRU cache, skip list, Bloom filter & HyperLogLog |
| Kỹ thuật phần mềm | 6 | Git, unit test, integration test, phân tầng & DI, feature flag, tách monolith |
| API & bảo mật | 15 | REST, versioning, session/JWT/OAuth2, phân quyền & IDOR, CORS, mật mã, SQLi/XSS/CSRF, rate limiting |
| Database | 26 | Schema, ACID, JOIN, index, B+ tree, LSM tree, isolation, khoá lạc quan, múi giờ, partition, backup/PITR, replication |
| Hạ tầng & DevOps | 18 | Nginx, Docker, Kubernetes, CI/CD, Terraform, Prometheus/Grafana, Kafka, RabbitMQ |
| Mở rộng & độ tin cậy | 14 | Redis, job queue, cache, CDN, load test, tail latency, retry/backoff, circuit breaker |
| Hệ phân tán | 13 | CAP, quorum, Raft, sinh ID phân tán, consistent hashing, đồng hồ logic, distributed lock, CDC |
| Dữ liệu lớn & phân tích | 3 | Column store/OLAP, MapReduce & data skew, stream processing & watermark |
| System design | 9 | Ước lượng tải, URL shortener, news feed, notification, payment, proximity service |
| Kiến trúc máy tính | 9 | Số nhị phân, Unicode/UTF-8, CPU pipeline, cache, branch prediction |
| Tổng hợp & bài toán thực chiến | 32 | Flash sale, ví điện tử, đối soát, import dữ liệu lớn, sự cố OOM & retry storm, multi-tenant, CRDT, di chuyển dữ liệu live |
| Thực chiến Middle & Senior | 100 | 50 bài Middle và 50 bài Senior: vận hành dữ liệu, bảo mật & tích hợp, hạ tầng, kiến trúc phân tán; có bằng chứng, runbook, thử tải, tiêm lỗi và tiêu chí quay lui |

Mỗi bài có câu luyện tập gắn với tình huống. Riêng 100 bài thực chiến nâng cao có thêm **600 câu**: chọn phương án, chọn nhiều nhận định, sắp mốc thực hiện, ước lượng, review code và bảo vệ thiết kế.

Đợt rà soát ngày 30/11/2026 đã kiểm tra 202 bài trước đó và sửa 73 bài. Phạm vi, phát hiện, nguồn đối chiếu và giới hạn kiểm chứng được ghi trong [báo cáo rà soát](docs/lesson-review-2026-11-30.json).

### Tính năng

- **Foundations và Algorithms tại `/foundations`, `/algorithms`**: 7 bài nền tảng và 60 bài thuật toán, có mô phỏng theo đầu vào, tua tiến/lùi, code đồng bộ, tình huống biên, giải thích và tự kiểm tra. Tìm theo chủ đề, lọc độ khó, lưu bài, tiến độ và ghi chú trên thiết bị. Nội dung và mã được biên soạn riêng. Xem [hướng dẫn và kiểm tra](docs/CURRICULUM.md).
- **Player từng bước**: tiến/lùi/tua, phím tắt, đổi tham số để thử các kịch bản khác nhau.
- **Luyện tập & ôn tập ngắt quãng**: câu trắc nghiệm, câu tự luận kiểu phỏng vấn; lịch ôn tự giãn theo kết quả.
- **Phòng luyện riêng tại `/practice`**: 1.914 bài trong kho chính, ưu tiên suy luận; bài tính tối đa 10% kho và quiz tổng hợp. Có 16 dạng, gồm điều tra bằng chứng, đọc kết quả SQL và thiết kế bộ kiểm thử. Bổ sung 208 bài từ 32 ca sự cố, 24 fixture SQL và 24 bài test design; giữ các biến thể số dư ở kho bổ trợ, không xóa ID/lịch sử. Quiz 10/20/40 câu có lọc, ôn câu sai, tạm dừng và tiếp tục; chưa đăng nhập vẫn lưu trên trình duyệt. Xem [ngân hàng và kiểm tra](docs/PRACTICE.md).
- **Hồ sơ học tập**: tiến độ, streak, lịch học, bookmark, ghi chú, thời gian học thực tế.
- **Không gian cá nhân tại `/learn`**: bản đồ 8 nhóm kỹ năng có bằng chứng, 3 hành trình theo câu chuyện với điều kiện mở chương, tổng kết tuần theo múi giờ và phiên quay lại gồm tối đa 3 câu khởi động. Lưu lựa chọn và nhịp học vào tài khoản. Xem [cách tính và kiểm tra](docs/LEARNING.md).
- **Trợ giảng theo ngữ cảnh**: mở ngay dưới bài học/mô phỏng, đọc nội dung bước hiện tại và tham số đang chọn; có giải thích, gợi ý thử nghiệm, tự kiểm tra và cân nhắc đánh đổi. Câu hỏi cá nhân dựa trên kết quả đã lưu; hướng dẫn dùng nội dung biên soạn và quy tắc.
- **Xưởng Backend tại `/workshop`**: 10 lab SQL, đối tác gửi lỗi, benchmark, observability, tiêm lỗi, migration, khôi phục dữ liệu, ứng phó sự cố, bảo mật và bảo vệ thiết kế qua nhiều vòng. Chạy trên fixture riêng, lưu cấu hình, bằng chứng, lịch sử và báo cáo Markdown theo tài khoản. Xem [cách thực thi và giới hạn từng lab](docs/WORKSHOP.md).
- **Lộ trình thử thách**: roadmap theo chặng, mở bài đang học và thu gọn các chặng khác; vận dụng từng bài bằng mô phỏng và code gốc, lưu hiện trạng, thử cấu hình, giải câu kiểm chứng và viết kết luận. Có thêm 24 ca tối ưu theo luồng nhận sự cố → chẩn đoán → khắc phục → kiểm chứng, so sánh trước/sau cùng trade-off. Xem [hướng dẫn thử thách](docs/CHALLENGES.md).
- **Phòng điều tra sự cố**: tám ca có log, metrics, trace và replay; tự thu thập bằng chứng trước khi chẩn đoán, thử cách sửa và lưu báo cáo riêng vào tài khoản. Xem [hướng dẫn điều tra](docs/INCIDENTS.md).
- **Phòng phân tích BE tại `/analysis`**: 160 tình huống, 640 bài dựng sequence, use case, state machine và activity, chia đều 80 Middle/80 Senior. Có 16 họ quy trình với 144 tình huống chính sách riêng, hướng dẫn phân tích năm bước, lọc/phân trang, kéo nối mô hình, kiểm tra nhánh lỗi và đối chiếu đáp án. Bản nháp lưu trên trình duyệt. Xem [hướng dẫn phân tích](docs/ANALYSIS.md).
- **Đăng nhập GitHub / Google** để đồng bộ tiến độ giữa các thiết bị. Không đăng nhập vẫn học được, tiến độ lưu trong trình duyệt.
- **Tìm bài nhanh** bằng `Ctrl K` hoặc `/`, giao diện sáng/tối.
- **SEO**: meta theo từng trang được chèn sẵn ở server, `sitemap.xml`, `robots.txt`, Open Graph, PWA manifest.

## Công nghệ

| Phần | Dùng |
|---|---|
| Giao diện | React 18, TypeScript, Vite; mô phỏng vẽ bằng SVG/HTML, không dùng thư viện đồ hoạ |
| Server | Express 5, SQLite qua module `node:sqlite` có sẵn trong Node (không cần cài database riêng) |
| Đăng nhập | OAuth GitHub, OpenID Connect Google (PKCE + nonce) |
| Kiểm thử tự động | `playwright-core` với Edge/Chrome có sẵn trên máy |
| Triển khai | Một tiến trình Node (tuỳ chọn PM2); server tự build lại giao diện khi mã nguồn đổi |

## Bắt đầu

Cần **Node.js 22.5 trở lên** (dùng `node:sqlite` và `process.loadEnvFile`).

```bash
git clone <repo-url> code-trace
cd code-trace
npm install

npm run dev:web     # chỉ giao diện: http://localhost:5173 (tiến độ lưu trong trình duyệt)
```

Muốn có đăng nhập và lưu tiến độ lên server:

```bash
cp .env.example .env   # điền GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET (Google là tuỳ chọn)
npm run dev            # server API :8787 + Vite :5173, Vite chuyển tiếp /api và /auth sang server
```

Cách tạo OAuth App và mô tả đầy đủ biến môi trường: xem [docs/SERVER.md](docs/SERVER.md).

## Lệnh thường dùng

| Lệnh | Việc làm |
|---|---|
| `npm run dev` | Chạy server API và Vite cùng lúc |
| `npm run dev:web` | Chỉ chạy giao diện |
| `npm run build` | Typecheck rồi build vào `dist/` (kèm `sitemap.xml`, `robots.txt`, `seo.json`) |
| `npm start` | Chạy server production, phục vụ cả web (`dist/`) lẫn API |
| `npm run typecheck` | Kiểm tra kiểu TypeScript |
| `npm run test:server` | Kiểm thử toàn bộ API với DB tạm, không cần tài khoản GitHub |
| `npm run test:learning` | Kiểm tra kỹ năng, điều kiện mở chuyện, tổng kết tuần, quay lại học và trợ giảng trên DB tạm |
| `npm run test:workshop` | Kiểm tra 10 lab, kết quả đạt/chưa đạt, cách ly tài khoản, đồng bộ và giới hạn thực thi |
| `npm run test:workspace:ui` | Kiểm tra giao diện cá nhân, SQL thực thi, khôi phục phiên, trợ giảng và mobile/dark trên bản build |
| `npm run check:code` | Kiểm tra code mẫu của bài: đủ 5 ngôn ngữ, neo dòng hợp lệ |
| `npm run check:track` | Kiểm tra cấu trúc lộ trình và khoá học |
| `npm run check:practice` | Kiểm tra nội dung câu luyện tập |
| `npm run check:simulations` | Thử các tổ hợp control, render mọi frame và kiểm tra liên kết bài; range lấy mặc định, min, mid và max |
| `npm run check:applied` | Kiểm tra đủ 100 ca thực chiến, 50 Middle/50 Senior, mô hình định lượng và 600 câu luyện tập |
| `npm run test:applied:ui` | Kiểm tra khoá 100 bài, bộ lọc cấp độ, control, tổng kết theo cấu hình và giao diện mobile (cần dev server) |
| `npm run audit` | Duyệt từng bước mọi bài trên trình duyệt thật, báo lỗi JS và chữ tràn/đè (cần dev server) |
| `node scripts/gen-icons.mjs` | Sinh lại favicon, icon PWA và ảnh chia sẻ từ `public/favicon.svg` |

## Cấu trúc thư mục

```
├── index.html              Khung HTML + meta SEO mặc định
├── public/                 Favicon, icon PWA, ảnh Open Graph, web manifest
├── src/
│   ├── main.tsx, App.tsx   Điểm vào, chọn trang theo route
│   ├── router.ts           Định tuyến bằng History API (/courses/<khoá>/<bài>)
│   ├── seo.ts              Tiêu đề / mô tả / canonical cho từng trang
│   ├── engine/             Player, khung bài học, code panel, tiến độ, đăng nhập, theme
│   ├── viz/                Thành phần vẽ dùng chung: Stage, Box, Wire, Packet, MiniTable…
│   ├── lessons/            Mỗi bài một file <id>.tsx; courses.ts xếp bài thành khoá và chương
│   │   └── applied/        100 ca thực chiến khai báo theo schema; factory dựng player và phần giải thích dùng chung
│   ├── practice/           Câu luyện tập và câu hỏi phỏng vấn
│   └── pages/              Trang chủ, lộ trình, khoá học, hồ sơ, luyện tập
├── server/                 Express: OAuth, API tiến độ, SQLite, tự build, chèn meta SEO
├── scripts/                Dev runner, kiểm tra nội dung, audit, sinh icon, plugin SEO cho Vite
├── docs/                   Hướng dẫn server và hướng dẫn viết bài
└── archive/lessons/        Bài đã gỡ khỏi web, giữ lại để tham khảo
```

## Viết bài học mới

Mỗi bài là một file `src/lessons/<id>.tsx` export một object `Lesson`. Hàm `build(inputs)` sinh trước toàn bộ danh sách frame, player chỉ hiển thị frame thứ *i*, nên lùi/tiến/tua luôn đúng.

Đọc [docs/LESSON_AUTHORING.md](docs/LESSON_AUTHORING.md) trước khi viết: cấu trúc bài, quy ước sân khấu 960 × 540, văn phong tiếng Việt và các bước kiểm tra.

## Triển khai

Một tiến trình Node phục vụ cả giao diện lẫn API:

```bash
SITE_URL=https://<domain> npm run build
APP_URL=https://<domain> npm start
```

Domain dùng trong sitemap, canonical và Open Graph lấy từ `SITE_URL`, nếu không có thì từ `APP_URL`.

Với PM2: sao chép `ecosystem.config.example.cjs` thành `ecosystem.config.cjs` (đã gitignore), đặt cấu hình production vào `.env.production`, rồi `pm2 start ecosystem.config.cjs`. Cập nhật chỉ cần `pm2 restart trace`: server lên ngay với bản `dist/` hiện có, nếu mã nguồn giao diện mới hơn thì tự typecheck + build ở tiến trình con rồi chuyển sang bản mới.

Đặt server sau reverse proxy hoặc tunnel có HTTPS (nginx, Caddy, Cloudflare Tunnel…).

Chi tiết: [docs/SERVER.md](docs/SERVER.md).
