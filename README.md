<p align="center">
  <img src="public/favicon.svg" width="80" height="80" alt="CodeTrace logo" />
</p>

<h1 align="center">CodeTrace</h1>

<p align="center">
  <b>Hiểu hệ thống bằng mắt, không bằng trí nhớ.</b><br />
  Học Backend bằng tiếng Việt qua mô phỏng, bài luyện và tình huống thực hành.
</p>

<p align="center">
  <img src="public/og-image.png" width="720" alt="CodeTrace — Học Backend bằng mô phỏng trực quan" />
</p>

## CodeTrace giúp bạn học như thế nào?

Thay vì chỉ đọc kết quả cuối cùng, bạn theo dõi cách hệ thống đi đến kết quả đó: đổi đầu vào, chạy từng bước, tua lại và đối chiếu **code, hình mô phỏng, log** tại cùng một thời điểm. Code mẫu có năm ngôn ngữ: Go, Node.js, Java, C# và Rust.

Kho Backend hiện có **338 bài trong 15 khóa**, được sắp thành **35 chặng** từ Fresher đến Senior. Nội dung đi từ mạng, hệ điều hành, kiến trúc máy tính và runtime đến API, bảo mật, database, hạ tầng, hệ phân tán và system design. Trong đó có 100 ca thực chiến dành cho Middle và Senior.

Bạn có thể bắt đầu bằng một bài mô phỏng, làm câu luyện liên quan, rồi chuyển sang thử thách hoặc lab để kiểm chứng điều vừa học. Player hỗ trợ tiến/lùi/tua; giao diện có tìm bài nhanh bằng `Ctrl/Cmd + K` hoặc `/`, cùng chế độ sáng/tối.

## Khám phá các khu vực

| Khu vực | Đường dẫn | Bạn có thể làm gì? |
|---|---|---|
| Thư viện và lộ trình | `/library`, `/path` | Chọn khóa theo chủ đề hoặc học theo 35 chặng Backend |
| Nền tảng lập trình | `/foundations` | 7 bài tương tác về biến, bộ nhớ, vòng lặp, đệ quy và độ phức tạp |
| Cấu trúc dữ liệu và thuật toán | `/algorithms` | 60 bài mô phỏng theo đầu vào, có tình huống biên và tự kiểm tra |
| Phòng luyện và ôn tập | `/practice`, `/review` | 1.914 bài trong kho chính, 16 dạng câu; quiz 10/20/40 câu, ôn câu sai và câu đến hạn |
| Thử thách vận dụng | `/challenges` | Thử thách gắn với từng bài Backend và 24 ca tối ưu; so sánh cấu hình trước/sau, ghi giả thuyết và kết luận |
| Điều tra sự cố | `/incidents` | 8 ca có log, metrics, trace và replay để thu thập bằng chứng, chẩn đoán và thử cách sửa |
| Phân tích Backend | `/analysis` | 160 tình huống với 640 bài dựng sequence, use case, state machine và activity diagram |
| Xưởng Backend | `/workshop` | 10 lab về SQL, tích hợp, benchmark, observability, tiêm lỗi, migration, recovery, ứng phó sự cố, bảo mật và thiết kế |
| Không gian cá nhân | `/learn` | Bản đồ 8 nhóm kỹ năng, 3 hành trình thực chiến, tổng kết tuần và phiên quay lại học |
| Hồ sơ học tập | `/me` | Theo dõi tiến độ, lịch học, streak, ghi chú, bookmark và quản lý tài khoản |

Foundations và Algorithms là hai kho riêng bên cạnh 338 bài Backend. Trợ giảng trong bài sử dụng nội dung biên soạn, bước mô phỏng và quy tắc theo ngữ cảnh; không cần API mô hình hội thoại bên ngoài.

### Tài khoản và dữ liệu học tập

- **Học ngay trên trình duyệt:** bài mô phỏng, Foundations, Algorithms, phòng luyện và phòng phân tích dùng được khi chưa đăng nhập. Tiến độ và bản nháp của các phần này được lưu cục bộ theo tính năng.
- **Đồng bộ qua GitHub hoặc Google:** khi chạy server và cấu hình OAuth, tài khoản lưu tiến độ Backend, ghi chú, bookmark, kết quả luyện tập và lịch ôn. Các phiên thử thách, điều tra sự cố, lab và không gian cá nhân cần đăng nhập để lưu vào SQLite.
- **Dữ liệu chỉ ở thiết bị:** tiến độ Foundations/Algorithms, bản nháp Analysis, phiên quiz đang dở và lịch sử phiên vẫn lưu trong trình duyệt, chưa đồng bộ giữa các thiết bị. Xóa dữ liệu trình duyệt sẽ làm mất các dữ liệu cục bộ này.

Các bài mô phỏng và ca tối ưu dùng mô hình có giả định để phục vụ việc học. Xưởng Backend có SQL và JavaScript thực thi trên bộ dữ liệu thử cục bộ; thời gian đo, tải và chi phí trong bài cần được hiểu theo phạm vi từng lab. Xem [cách thực thi và giới hạn](docs/WORKSHOP.md).

## Chạy trên máy

### Yêu cầu

- Git, Node.js và npm.
- **Node.js 22.13 trở lên** để chạy các lệnh server bên dưới mà không cần cờ SQLite. Từ phiên bản này, [`node:sqlite` được bật sẵn](https://nodejs.org/download/release/v22.13.0/docs/api/cli.html#--no-experimental-sqlite).
- Không cần cài database riêng, Docker hay dịch vụ bên ngoài để học và chạy bộ kiểm tra cục bộ.

### Chỉ chạy giao diện

```sh
git clone https://github.com/tuyndev18/code-trace.git
cd code-trace
npm ci
npm run dev:web
```

Mở [http://localhost:5173](http://localhost:5173). Chế độ này phù hợp để xem bài, chạy mô phỏng và luyện tập với dữ liệu lưu trên trình duyệt.

### Chạy cả giao diện và API

Từ thư mục dự án, sao chép cấu hình mẫu rồi chạy:

```sh
cp .env.example .env
npm run dev
```

Trên PowerShell có thể dùng `Copy-Item .env.example .env`. Điền cặp `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`, cặp `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`, hoặc cả hai để bật đăng nhập. API vẫn chạy khi chưa cấu hình OAuth.

- Giao diện: [http://localhost:5173](http://localhost:5173).
- API: [http://localhost:8787/api/health](http://localhost:8787/api/health).
- Vite chuyển tiếp `/api` và `/auth` sang server; SQLite mặc định nằm ở `data/codetrace.db`.
- OAuth callback dùng địa chỉ giao diện, ví dụ `http://localhost:5173/auth/github/callback` hoặc `http://localhost:5173/auth/google/callback`.

Hướng dẫn tạo ứng dụng OAuth, liên kết hai cách đăng nhập và cấu hình phiên nằm trong [tài liệu server](docs/SERVER.md).

### Biến môi trường chính

| Biến | Mặc định / mục đích |
|---|---|
| `APP_URL` | `http://localhost:5173`; URL người dùng mở, cũng dùng để tạo OAuth callback |
| `PORT` | `8787`; cổng API và server production |
| `DATABASE_PATH` | `data/codetrace.db`; đường dẫn file SQLite |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Bật đăng nhập GitHub khi có đủ hai giá trị |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Bật đăng nhập Google khi có đủ hai giá trị |
| `SITE_URL` | Domain cho sitemap, canonical và Open Graph khi build; nếu thiếu dùng `APP_URL`, rồi `http://localhost:8787` |
| `SESSION_DAYS` | `30`; thời hạn phiên đăng nhập |
| `COOKIE_SECURE` | Tự bật khi `APP_URL` dùng HTTPS; có thể đặt `true` hoặc `false` |
| `ENV_FILE` | Server đọc `.env` mặc định; có thể chọn file khác như `.env.production` |
| `API_URL` | Vite proxy tới `http://localhost:8787`; đặt trong môi trường tiến trình Vite khi đổi địa chỉ API |

Mẫu cấu hình đầy đủ nằm trong [`.env.example`](.env.example). Các file `.env` và `.env.production` đã được bỏ qua trong Git.

## Lệnh phát triển và kiểm tra

| Lệnh | Mục đích |
|---|---|
| `npm run dev` | Chạy Vite và API, tự nạp lại khi sửa mã nguồn |
| `npm run dev:web` | Chạy riêng giao diện bằng Vite |
| `npm run server` | Chạy riêng API với chế độ watch |
| `npm run build` | Sinh danh mục thử thách, kiểm tra TypeScript, build web và các file SEO vào `dist/` |
| `npm start` | Chạy server, phục vụ API và giao diện nếu có bản build |
| `npm run typecheck` | Kiểm tra kiểu TypeScript |
| `npm run check:code` | Kiểm tra code mẫu năm ngôn ngữ và liên kết dòng code |
| `npm run check:track` | Kiểm tra bài học, cấp độ và cấu trúc lộ trình |
| `npm run check:simulations` | Dựng và render frame theo các tổ hợp đầu vào được lấy mẫu |
| `npm run check:practice` | Kiểm tra nội dung và cấu trúc ngân hàng câu hỏi |
| `npm run check:applied` | Kiểm tra 100 ca Middle/Senior và 600 câu luyện liên quan |
| `npm run check:challenges` | Đối chiếu độ phủ thử thách với bài học và danh mục đã sinh |
| `npm run test:server` | Kiểm thử API với database tạm và phiên đăng nhập thử |
| `node scripts/test-curriculum.mjs` | Kiểm tra nội dung, thuật toán và frame của Foundations/Algorithms |
| `npm run test:analysis` | Kiểm tra danh mục tình huống và mô hình phân tích |
| `npm run test:learning` | Kiểm tra kỹ năng, hành trình, tổng kết tuần và trợ giảng |
| `npm run test:workshop` | Kiểm tra 10 lab, bằng chứng thực thi và lưu phiên theo tài khoản |
| `npm run audit:practice` | Tái tạo báo cáo chất lượng kho luyện tập |

Các lệnh kiểm tra riêng cho practice, challenges, incidents và giao diện nằm trong [`package.json`](package.json) cùng tài liệu từng module. Kiểm thử giao diện dùng `playwright-core` và Edge/Chrome; xem yêu cầu của từng script vì một số tự khởi động server, một số cần dev server hoặc bản build có sẵn. `npm run audit` duyệt bài học bằng trình duyệt thật và cần dev server đang chạy.

## Cấu trúc dự án

```text
src/
  App.tsx, router.ts   Trang ứng dụng và định tuyến bằng History API
  engine/             Player, code panel, tài khoản, tiến độ và trợ giảng
  viz/                Thành phần SVG/HTML dùng chung cho mô phỏng
  lessons/            Bài Backend, khóa học, chặng và các ca thực chiến
  curriculum/         Foundations, Algorithms và lưu tiến độ cục bộ
  practice/           Ngân hàng câu hỏi, chấm kết quả và phiên luyện
  challenges/         Danh mục, đề bài và mô hình thử thách
  analysis/           Tình huống, trình dựng biểu đồ và phản hồi
  learning/           Client API cho không gian cá nhân
  workshop/           Client API cho lab thực hành
  incidents/          Client API cho phòng điều tra sự cố
  pages/              Các trang và không gian học tập
server/               Express, OAuth, SQLite, API, fixture lab và SEO
scripts/              Dev runner, kiểm tra nội dung và kiểm thử giao diện
docs/                 Hướng dẫn tính năng, vận hành và viết bài
public/               Logo, icon, ảnh chia sẻ và web manifest
archive/lessons/       Bài đã gỡ khỏi web, giữ để tham khảo
```

Giao diện dùng **React 18, TypeScript và Vite**, mô phỏng vẽ bằng SVG/HTML. Backend dùng **Express 5** và `node:sqlite`; một tiến trình Node có thể phục vụ cả web lẫn API. Mỗi bài Backend cung cấp `build(inputs)` để sinh danh sách frame, giúp player tái hiện cùng cấu hình khi tiến, lùi hoặc tua.

## Triển khai

Sao chép `.env.example` thành `.env.production`, đặt `APP_URL` thành domain HTTPS thật và điền OAuth nếu cần đăng nhập. Có thể thêm `SITE_URL` và `NODE_ENV=production` vào file này. Từ thư mục dự án, chạy trên cả PowerShell lẫn shell Unix:

```sh
node --env-file=.env.production --run build
node --env-file=.env.production --run start
```

Nạp biến môi trường trước khi build để sitemap, canonical và ảnh chia sẻ dùng đúng domain. Server phục vụ `dist/` và API trên `PORT` đã cấu hình; đặt phía sau reverse proxy hoặc tunnel có HTTPS. Dữ liệu tài khoản nằm ở `DATABASE_PATH` và cần được giữ qua các lần triển khai.

Nếu dùng PM2, sao chép [`ecosystem.config.example.cjs`](ecosystem.config.example.cjs) thành `ecosystem.config.cjs`, rồi chạy `pm2 start ecosystem.config.cjs`. Mẫu này đọc `.env.production`. Khi `NODE_ENV=production`, server mặc định tự build lại frontend nếu mã nguồn mới hơn bản build hiện tại; đặt `AUTO_BUILD=false` để tắt. Xem [tài liệu server](docs/SERVER.md) để biết cách cập nhật và cấu hình chi tiết.

## Tài liệu phát triển

- [Viết bài học](docs/LESSON_AUTHORING.md): schema `Lesson`, khung mô phỏng, code mẫu, văn phong và cách kiểm tra.
- [Foundations và Algorithms](docs/CURRICULUM.md): cấu trúc nội dung, tương tác và kiểm chứng thuật toán.
- [Phòng luyện Backend](docs/PRACTICE.md): ngân hàng câu hỏi, cách chấm, phiên quiz và lưu dữ liệu.
- [Thử thách vận dụng](docs/CHALLENGES.md): thử thách theo bài, ca tối ưu và cách sinh danh mục.
- [Điều tra sự cố](docs/INCIDENTS.md): bằng chứng, replay và báo cáo điều tra.
- [Phân tích Backend](docs/ANALYSIS.md): tình huống, bốn loại biểu đồ và cách đối chiếu mô hình.
- [Không gian cá nhân](docs/LEARNING.md): cách tính kỹ năng, điều kiện mở chương và nhịp học.
- [Xưởng Backend](docs/WORKSHOP.md): thực thi lab, giới hạn fixture và bằng chứng được lưu.
- [Server và triển khai](docs/SERVER.md): OAuth, SQLite, API và vận hành production.

Khi thêm hoặc sửa bài Backend, cập nhật khóa học/lộ trình và câu luyện liên quan; chạy `npm run challenges:catalog` để sinh lại danh mục thử thách trước khi kiểm tra. Không sửa trực tiếp `src/challenges/lesson-catalog.json`. Đọc hướng dẫn viết bài để chọn các bước kiểm tra phù hợp với phần thay đổi.
