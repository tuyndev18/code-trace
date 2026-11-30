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

149 bài mô phỏng trong 10 khoá, theo một lộ trình Backend từ nền tảng tới senior:

| Khoá | Số bài | Chủ đề chính |
|---|---:|---|
| Networking cho Backend Developer | 29 | LAN, IP, TCP/UDP, socket, network I/O, HTTP, TLS, WebSocket, realtime |
| Hệ điều hành | 14 | System call, tiến trình, lập lịch CPU, thread, bộ nhớ ảo, file system |
| Kiến trúc máy tính | 8 | Số nhị phân, CPU pipeline, cache, branch prediction |
| API & bảo mật | 11 | REST, session/JWT/OAuth2, SQL injection/XSS/CSRF, rate limiting, idempotency |
| Database | 20 | JOIN, index, B+ tree, LSM tree, transaction, isolation, deadlock, replication |
| Hạ tầng & DevOps | 18 | Nginx, Docker, Kubernetes, CI/CD, Terraform, Prometheus/Grafana, Kafka, RabbitMQ |
| Mở rộng & độ tin cậy | 10 | Cache, CDN, scale ngang, retry/backoff, circuit breaker, backpressure |
| Hệ phân tán | 11 | CAP, consistent hashing, đồng hồ & thứ tự sự kiện, distributed lock, CDC |
| System design | 8 | URL shortener, news feed, notification, payment, proximity service |
| Tổng hợp & bài toán thực chiến | 20 | Flash sale, đặt vé, ví điện tử, bảng xếp hạng, OTP, job định kỳ |

### Tính năng

- **Player từng bước**: tiến/lùi/tua, phím tắt, đổi tham số để thử các kịch bản khác nhau.
- **Luyện tập & ôn tập ngắt quãng**: câu trắc nghiệm, câu tự luận kiểu phỏng vấn; lịch ôn tự giãn theo kết quả.
- **Hồ sơ học tập**: tiến độ, streak, lịch học, bookmark, ghi chú, thời gian học thực tế.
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
| `npm run check:code` | Kiểm tra code mẫu của bài: đủ 5 ngôn ngữ, neo dòng hợp lệ |
| `npm run check:track` | Kiểm tra cấu trúc lộ trình và khoá học |
| `npm run check:practice` | Kiểm tra nội dung câu luyện tập |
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
